# dsh-session-delete

在会话菜单中加入红色“删除对话”。确认后停止运行中的会话，并删除会话日志目录、投影缓存、自动恢复标记以及工作区、归档、置顶引用。

运行中的会话先通过 AgentLoop 的 lifecycle effect 释放，再删除磁盘文件。
