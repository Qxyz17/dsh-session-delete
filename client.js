window.__ModuleLoader__.load({
  id: 'dsh-session-delete',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const NS = 'sessionDelete'
    const { useEffect, useRef, useState, useSyncExternalStore } = React

    const en = {
      menu: 'Delete conversation',
      title: 'Delete conversation?',
      description: 'This permanently deletes "{title}" and its message history. It cannot be undone.',
      untitled: 'this conversation',
      cancel: 'Cancel',
      confirm: 'Delete',
      deleting: 'Deleting…',
      close: 'Close',
      deleted: 'Conversation deleted',
      failed: 'Delete failed: {message}',
      unknownError: 'unknown error',
    }
    const zh = {
      menu: '删除对话',
      title: '删除对话？',
      description: '将永久删除“{title}”及其全部消息记录，无法恢复。',
      untitled: '该对话',
      cancel: '取消',
      confirm: '删除',
      deleting: '正在删除…',
      close: '关闭',
      deleted: '对话已删除',
      failed: '删除失败：{message}',
      unknownError: '未知错误',
    }

    const STYLE = `
.dsh-sd-root {
  position: fixed;
  inset: 0;
  z-index: 1100;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  box-sizing: border-box;
}
.dsh-sd-mask {
  position: absolute;
  inset: 0;
  background: var(--dsw-alias-bg-mask-1, rgba(0, 0, 0, 0.45));
  animation: dsh-sd-fade 140ms ease-out;
}
.dsh-sd-dialog {
  position: relative;
  z-index: 1;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  width: min(400px, 100%);
  overflow: hidden;
  border-radius: var(--dsw-radius-panel, 16px);
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-primary);
  box-shadow: var(--dsw-elevation-prominent, 0 12px 40px rgba(0, 0, 0, 0.32));
  animation: dsh-sd-in 140ms ease-out;
}
.dsh-sd-dialog:focus { outline: none; }
@keyframes dsh-sd-in {
  from { opacity: 0; transform: translateY(4px) scale(0.985); }
  to { opacity: 1; transform: none; }
}
@keyframes dsh-sd-fade { from { opacity: 0; } to { opacity: 1; } }
.dsh-sd-card { display: flex; flex-direction: column; gap: 10px; padding: 20px 24px 4px; }
.dsh-sd-title { margin: 0; font-size: 16px; line-height: 24px; font-weight: 500; color: var(--dsw-alias-label-primary); }
.dsh-sd-body { margin: 0; font-size: 14px; line-height: 22px; color: var(--dsw-alias-label-secondary); overflow-wrap: anywhere; }
.dsh-sd-foot {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  padding: 14px 24px 20px;
}
.dsh-sd-btn {
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 36px;
  min-width: 72px;
  padding: 0 14px;
  border: none;
  border-radius: var(--dsw-radius-md, 8px);
  font-size: 14px;
  line-height: 22px;
  cursor: pointer;
  color: var(--dsw-alias-label-primary);
  background: transparent;
}
.dsh-sd-btn:disabled { cursor: not-allowed; opacity: 0.5; }
.dsh-sd-btn:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 2px; }
.dsh-sd-cancel { border: 1px solid var(--dsw-alias-border-l2); }
.dsh-sd-cancel:hover:not(:disabled) { background: var(--dsw-alias-bg-layer-1); }
.dsh-sd-danger {
  color: var(--dsw-alias-state-error-primary);
  border: 1px solid var(--dsw-alias-state-error-primary);
  min-width: 88px;
}
.dsh-sd-danger:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover-danger, var(--dsw-alias-bg-layer-1)); }
@media (prefers-reduced-motion: reduce) { .dsh-sd-dialog, .dsh-sd-mask { animation: none; } }
`

    const TRASH_SYMBOL = 'dsw-icon-trash-outline-regular'
    function TrashIcon() {
      return h('svg', {
        width: 16, height: 16, 'data-icon': TRASH_SYMBOL, 'aria-hidden': true,
      }, h('use', { href: '#' + TRASH_SYMBOL }))
    }

    const apiUrl = path => new URL(path.replace(/^\/+/, ''), document.baseURI).pathname

    async function postDelete(sessionId) {
      let res
      try {
        res = await fetch(apiUrl('/dsh-session-delete/delete'), {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ sessionId }),
        })
      } catch (error) {
        throw new Error(error instanceof Error ? error.message : String(error))
      }
      let payload
      try { payload = await res.json() } catch (_error) { payload = undefined }
      if (!res.ok || payload?.ok !== true) {
        throw new Error(payload?.error || `HTTP ${res.status}`)
      }
    }

    function DeleteDialog(props) {
      const { sessionId, title, t, onClose, onDone, onFailed } = props
      const [saving, setSaving] = useState(false)
      const dialogRef = useRef(null)
      const cancelRef = useRef(null)

      useEffect(() => {
        const previous = document.activeElement
        const timer = setTimeout(() => { cancelRef.current?.focus() }, 30)
        return () => {
          clearTimeout(timer)
          if (previous && typeof previous.focus === 'function') previous.focus()
        }
      }, [])

      const closeIfIdle = () => { if (!saving) onClose() }

      const confirm = async () => {
        if (saving) return
        setSaving(true)
        try {
          await postDelete(sessionId)
          onDone()
        } catch (reason) {
          onFailed(reason instanceof Error && reason.message !== '' ? reason.message : t('unknownError'))
          setSaving(false)
        }
      }

      const onKeyDown = (event) => {
        if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          closeIfIdle()
          return
        }
        if (event.key !== 'Tab') return
        const focusable = dialogRef.current?.querySelectorAll('button:not([disabled])')
        if (!focusable || focusable.length === 0) return
        const first = focusable[0]
        const last = focusable[focusable.length - 1]
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus() }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus() }
      }

      const description = String(t('description')).split('{title}').map((part, index, all) => index === all.length - 1
        ? part
        : h(React.Fragment, { key: index }, part, h('strong', { style: { color: 'var(--dsw-alias-label-primary)', fontWeight: 500 } }, title || t('untitled'))))

      return h(React.Fragment, null,
        h('style', null, STYLE),
        h('div', { className: 'dsh-sd-root' },
          h('div', { className: 'dsh-sd-mask', onClick: closeIfIdle }),
          h('div', {
            ref: dialogRef, tabIndex: -1, role: 'dialog', 'aria-modal': true,
            'aria-labelledby': 'dsh-sd-title', 'aria-describedby': 'dsh-sd-desc',
            className: 'dsh-sd-dialog', onKeyDown,
          },
            h('div', { className: 'dsh-sd-card' },
              h('h2', { id: 'dsh-sd-title', className: 'dsh-sd-title' }, t('title')),
              h('p', { id: 'dsh-sd-desc', className: 'dsh-sd-body' }, description)),
            h('div', { className: 'dsh-sd-foot' },
              h('button', {
                ref: cancelRef, type: 'button', className: 'dsh-sd-btn dsh-sd-cancel',
                disabled: saving, onClick: closeIfIdle,
              }, t('cancel')),
              h('button', {
                type: 'button', className: 'dsh-sd-btn dsh-sd-danger',
                disabled: saving, onClick: confirm,
              }, saving ? t('deleting') : t('confirm'))))))
    }

    return {
      inject: ['slots', 'locale', 'contextMenus'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { en, zh }), 'session-delete: dictionaries')
        const t = ctx.locale.bind(NS)
        const listeners = new Set()
        let current = null
        const store = {
          getSnapshot: () => current,
          subscribe: (listener) => { listeners.add(listener); return () => { listeners.delete(listener) } },
        }
        const setRequest = (request) => {
          current = request
          for (const listener of listeners) listener()
        }

        const DeleteOverlay = () => {
          const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
          if (snapshot === null) return null
          return h(DeleteDialog, {
            key: snapshot.sessionId,
            sessionId: snapshot.sessionId,
            title: snapshot.title,
            t,
            onClose: () => { setRequest(null) },
            onDone: () => {
              setRequest(null)
              try {
                const ws = ctx.get('uiWorkspace')
                if (ws?.mainReference?.sessionId === snapshot.sessionId) ws.clearMain?.()
              } catch (error) {
                console.warn('session-delete: closing the deleted conversation view failed:', error)
              }
              ctx.contextMenus.notify(t('deleted'), true)
            },
            onFailed: (message) => { ctx.contextMenus.notify(t('failed', { message }), false) },
          })
        }

        ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay', id: 'dsh-session-delete.dialog', locale: NS,
        }, DeleteOverlay))

        ctx.slots.inject('contextMenu.icon', function* () {
          yield ctx.slots.register({ name: 'contextMenu.icon', key: 'session.deleteConversation.trash' }, TrashIcon)
        })

        ctx.effect(() => ctx.contextMenus.register({
          id: 'session.deleteConversation',
          target: 'session',
          order: 700,
          resolve: (target) => [{
            id: 'delete-conversation',
            label: t('menu'),
            icon: { key: 'session.deleteConversation.trash' },
            danger: true,
            separatorBefore: true,
            run: () => {
              setRequest({ sessionId: target.sessionId, title: target.displayTitle })
            },
          }],
        }), 'session-delete: menu item')

        ctx.effect(() => () => { listeners.clear(); current = null }, 'session-delete: dialog store')
      },
    }
  },
})
