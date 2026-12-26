/**
 * Deletes one conversation: stops its live agent, removes the log directory,
 * and drops the bookkeeping that would otherwise keep showing the row.
 */
import { rm } from 'node:fs/promises'
import { basename, dirname, isAbsolute, relative, resolve } from 'node:path'

export const name = 'session-delete'
export const inject = ['webServer', 'sessionPersistence', 'sessions', 'agents', 'workspaceRegistry']

const EFFECT_META = Symbol.for('cordis.effect')
const deleting = new Set()

class NotFoundError extends Error {}

function encodeSegment(raw) {
  if (raw === '.') return '~002E'
  if (raw === '..') return '~002E~002E'
  let out = ''
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i)
    const ch = String.fromCharCode(code)
    if (ch !== '~' && /^[A-Za-z0-9._-]$/.test(ch)) out += ch
    else out += '~' + code.toString(16).toUpperCase().padStart(4, '0')
  }
  return out
}

function findEffect(ctx, label) {
  for (const runtime of ctx.registry.values()) {
    for (const fiber of runtime.fibers) {
      for (const wrapper of fiber._disposables) {
        const meta = typeof wrapper === 'function' ? wrapper[EFFECT_META] : undefined
        if (meta?.label === label) return wrapper
      }
    }
  }
  return undefined
}

async function disposeLive(ctx, id) {
  const alive = () => ctx.agents.get(id) !== undefined || ctx.sessions.get(id) !== undefined
  if (!alive()) return
  // AgentLoop only exposes per-agent teardown through these effect disposers.
  const lifecycle = findEffect(ctx, `agentLoop.lifecycle(${id})`)
  if (lifecycle !== undefined) await lifecycle()
  if (alive()) {
    const scope = findEffect(ctx, `agentLoop.scope(${id})`)
    if (scope !== undefined) await scope()
  }
  if (alive()) throw new Error(`could not stop the live agent for session "${id}"`)
}

function sessionDirectory(persistence, snapshot, id) {
  const location = snapshot?.location
  if (location?.kind !== 'jsonl' || typeof location.path !== 'string') return undefined
  const rootValue = persistence.root
  if (typeof rootValue !== 'string') throw new Error('session storage root is unavailable')
  const root = resolve(rootValue)
  const dir = resolve(dirname(location.path))
  if (basename(dir) !== encodeSegment(id)) {
    throw new Error('session directory does not match the session id')
  }
  const rel = relative(root, dir)
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) {
    throw new Error('session directory is outside the session root')
  }
  if (dirname(dirname(dir)).toLowerCase() !== root.toLowerCase()) {
    throw new Error('unexpected session directory depth')
  }
  return dir
}

async function detachFromWorkspaces(ctx, id) {
  const registry = ctx.workspaceRegistry
  if (registry.archivedSessionIds.includes(id)) await registry.unarchiveSession(id)
  if (registry.pinnedSessionIds.includes(id)) await registry.unpinSession(id)
  for (const workspace of registry.list()) {
    if (workspace.sessionIds.includes(id)) await workspace.detachSession(id)
  }
}

async function deleteProjectionCache(ctx, id) {
  const cache = ctx.get('sessionProjectionCache')
  const table = cache?.table
  if (table !== undefined && typeof table.delete === 'function') await table.delete(id)
}

async function deleteAutoResumeMarker(ctx, id) {
  const auto = ctx.get('sessionAutoResume')
  if (auto === undefined) return
  if (auto.domain?.table !== undefined) {
    await auto.writes
    await auto.domain.table('running').delete(id)
  }
  if (auto.items instanceof Map) auto.items.delete(id)
  if (Array.isArray(auto.queue)) {
    for (let i = auto.queue.length - 1; i >= 0; i--) {
      if (auto.queue[i] === id) auto.queue.splice(i, 1)
    }
  }
  if (auto.continued instanceof Set) auto.continued.delete(id)
  if (typeof auto.publish === 'function') auto.publish()
}

async function deleteSession(ctx, id) {
  const persistence = ctx.sessionPersistence
  const liveBefore = ctx.agents.get(id) !== undefined || ctx.sessions.get(id) !== undefined
  const storedBefore = await persistence.stat(id)
  if (!liveBefore && storedBefore === undefined) throw new NotFoundError(`session "${id}" was not found`)

  await disposeLive(ctx, id)

  let snapshot = await persistence.stat(id)
  if (snapshot === undefined) snapshot = storedBefore
  const dir = sessionDirectory(persistence, snapshot, id)
  if (dir !== undefined) await rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })

  await detachFromWorkspaces(ctx, id)
  await deleteProjectionCache(ctx, id)
  await deleteAutoResumeMarker(ctx, id)
  // A live session already emitted api-session/removed while leaving its agent
  // registry; a cold one needs the same notice so open pages drop the row.
  ctx.emit('api-session/removed', id)
}

function sameOrigin(request) {
  if (request.headers['sec-fetch-site'] === 'cross-site') return false
  const origin = request.headers.origin
  if (origin === undefined) return true
  const host = request.headers.host
  if (host === undefined) return false
  try {
    return new URL(origin).host === host
  } catch (_error) {
    return false
  }
}

function sendJson(response, status, payload) {
  response.writeHead(status, {
    'cache-control': 'no-store',
    'content-type': 'application/json; charset=utf-8',
  })
  response.end(JSON.stringify(payload))
}

function readBody(request, limit) {
  return new Promise((resolvePromise, reject) => {
    const chunks = []
    let size = 0
    request.on('data', (chunk) => {
      size += chunk.length
      if (size > limit) {
        reject(new Error('request body too large'))
        return
      }
      chunks.push(chunk)
    })
    request.on('end', () => { resolvePromise(Buffer.concat(chunks).toString('utf8')) })
    request.on('error', reject)
  })
}

async function handleDelete(ctx, request, response) {
  if (request.method !== 'POST') {
    response.writeHead(405, { allow: 'POST' })
    response.end()
    return
  }
  if (!sameOrigin(request)) {
    sendJson(response, 403, { ok: false, error: 'untrusted origin' })
    return
  }
  let body
  try {
    body = JSON.parse(await readBody(request, 4096))
  } catch (_error) {
    sendJson(response, 400, { ok: false, error: 'invalid request body' })
    return
  }
  const id = body?.sessionId
  if (typeof id !== 'string' || id.length === 0 || id.length > 256) {
    sendJson(response, 400, { ok: false, error: 'sessionId is required' })
    return
  }
  if (deleting.has(id)) {
    sendJson(response, 409, { ok: false, error: 'session deletion is already in progress' })
    return
  }
  deleting.add(id)
  try {
    await deleteSession(ctx, id)
    sendJson(response, 200, { ok: true })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    sendJson(response, error instanceof NotFoundError ? 404 : 500, { ok: false, error: message })
    ctx.logger?.warn?.('session-delete: deleting "%s" failed: %s', id, message)
  } finally {
    deleting.delete(id)
  }
}

export function apply(ctx) {
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: '/dsh-session-delete/delete',
    handler: (request, response) => handleDelete(ctx, request, response),
  }), 'session-delete: http route')
}
