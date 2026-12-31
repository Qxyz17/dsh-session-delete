/**
 * Deletes one conversation together with its subagent and side-conversation
 * descendants. Live agents in the deletion set are released during the
 * official stop phase, before the workspace registry takes its write locks;
 * the registry removes stored history and bookkeeping, and open pages are
 * notified through the existing api-session/removed event.
 */
export const name = 'session-delete'
export const inject = ['webServer', 'sessionPersistence', 'sessions', 'agents', 'workspaceRegistry']

const EFFECT_META = Symbol.for('cordis.effect')
/** Root session ids with an in-flight HTTP deletion. */
const deleting = new Set()
/** Root session ids whose official deletion dispatch is running. */
const pendingRoots = new Set()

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
  let lastError
  for (let attempt = 0; attempt < 280 && alive(); attempt++) {
    // AgentLoop exposes per-agent teardown only through these Cordis effect
    // disposers. Calling them runs the same ordered teardown as factory unload:
    // cancel/dispose the driver, drain and close the writer, then leave registries.
    // Another owner (the subagent stop listener) may be tearing down the same
    // agent concurrently; an already-claimed disposer is a no-op, so wait for
    // the shared teardown to finish instead of reporting a failure.
    const disposer = findEffect(ctx, `agentLoop.lifecycle(${id})`) ?? findEffect(ctx, `agentLoop.scope(${id})`)
    if (disposer === undefined) {
      if (attempt === 0) break
    } else {
      try {
        await disposer()
      } catch (error) {
        lastError = error
      }
    }
    if (alive()) await new Promise((resolve) => setTimeout(resolve, 10))
  }
  if (alive()) throw new Error(`could not stop the live agent for session "${id}"`, lastError === undefined ? undefined : { cause: lastError })
}

async function deleteProjectionCache(ctx, ids) {
  const cache = ctx.get('sessionProjectionCache')
  const table = cache?.table
  if (table === undefined || typeof table.delete !== 'function') return
  for (const id of ids) await table.delete(id)
}

async function deleteAutoResumeMarkers(ctx, ids) {
  const auto = ctx.get('sessionAutoResume')
  if (auto === undefined) return
  for (const id of ids) {
    if (auto.domain?.table !== undefined) {
      await auto.writes
      await auto.domain.table('running').delete(id)
    }
    if (auto.items instanceof Map) auto.items.delete(id)
  }
  if (Array.isArray(auto.queue)) {
    for (let i = auto.queue.length - 1; i >= 0; i--) {
      if (ids.includes(auto.queue[i])) auto.queue.splice(i, 1)
    }
  }
  if (auto.continued instanceof Set) {
    for (const id of ids) auto.continued.delete(id)
  }
  if (typeof auto.publish === 'function') auto.publish()
}

function notifyRemoved(ctx, id) {
  try {
    ctx.emit('api-session/removed', id)
  } catch (error) {
    ctx.logger?.warn?.('session-delete: notifying removal of "%s" failed: %s', id, error)
  }
}

async function deleteSession(ctx, id) {
  const liveBefore = ctx.agents.get(id) !== undefined || ctx.sessions.get(id) !== undefined
  pendingRoots.add(id)
  try {
    // 0.4.1 official deletion: removes the root and every subagent/side
    // descendant from persistence (descendants first), updates the header index,
    // workspace accounts, archive and pin sets, and announces gone ids. It
    // dispatches workspace/session-stop first; the listener below releases the
    // live root inside that window.
    let ids
    try {
      const removed = await ctx.workspaceRegistry.deleteSession(id)
      ids = Array.isArray(removed) && removed.length > 0 ? removed : [id]
    } catch (error) {
      // A live-only root (never materialized on disk) leaves nothing to delete
      // after its release; the official registry reports it as unknown.
      const goneAfterRelease = error?.name === 'WorkspaceUnknownSessionError'
        && liveBefore
        && ctx.agents.get(id) === undefined
        && ctx.sessions.get(id) === undefined
      if (!goneAfterRelease) throw error
      ids = [id]
      notifyRemoved(ctx, id)
    }
    await deleteProjectionCache(ctx, ids)
    await deleteAutoResumeMarkers(ctx, ids)
  } finally {
    pendingRoots.delete(id)
  }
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

function statusForDeleteError(error) {
  switch (error?.name) {
    case 'WorkspaceUnknownSessionError':
    case 'SessionPersistenceNotFoundError': return 404
    case 'WorkspaceSessionDeleteOriginError':
    case 'WorkspaceSessionReleaseTimeoutError':
    case 'SessionAlreadyOwnedError': return 409
    case 'WorkspaceSessionDeleteUnsupportedError': return 501
    default: return 500
  }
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
    sendJson(response, statusForDeleteError(error), { ok: false, error: message })
    ctx.logger?.warn?.('session-delete: deleting "%s" failed: %s', id, message)
  } finally {
    deleting.delete(id)
  }
}

export function apply(ctx) {
  // The official registry announces confirmed deletions on all sessions, including
  // descendants and deletions started by other callers. Open pages use the
  // older api-session/removed notice to drop the row and its projections.
  ctx.effect(() => ctx.on('workspace/session-deleted', ({ sessionIds }) => {
    for (const id of sessionIds ?? []) notifyRemoved(ctx, id)
  }), 'session-delete: removal notices')
  // Agent handles are owned by their creating fiber, not by the registry. The
  // official stop only cancels a running turn; release every member of a
  // deletion set here. The deletion dispatch carries its root, while archive
  // stops carry only the archived session and never match an in-flight root.
  ctx.effect(() => ctx.on('workspace/session-stop', async ({ sessionIds }) => {
    if (pendingRoots.size === 0 || !Array.isArray(sessionIds)) return
    if (!sessionIds.some(id => pendingRoots.has(id))) return
    for (const id of sessionIds) await disposeLive(ctx, id)
  }), 'session-delete: stop deleted sessions')
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: '/dsh-session-delete/delete',
    handler: (request, response) => handleDelete(ctx, request, response),
  }), 'session-delete: http route')
}
