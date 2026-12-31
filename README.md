# dsh-session-delete

在会话菜单中加入红色“删除对话”。确认后停止运行中的会话，并删除会话日志目录、投影缓存、自动恢复标记以及工作区、归档、置顶引用。

删除由 0.4.1 的 `workspaceRegistry.deleteSession` 执行：先派发 `workspace/session-stop`，由本插件释放删除集合中的存活会话（AgentLoop的生命周期 effect），随后由注册表递归删除该会话及其 subagent、side 后代，并更新工作区归属与归档、置顶集合。删除完成后通过 `api-session/removed` 通知打开的页面移除对应行。
