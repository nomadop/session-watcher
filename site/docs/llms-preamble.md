# Session Watcher

> Stands watch over long-running coding-agent sessions: when carrying the context costs more than rebuilding it, the session is handed off and carries on with the same task, and the context is never rewritten in place. For DeepSeek Harness (DSH) and Claude Code.

Session Watcher models the prompt cache as inventory to say when a restart is worth its rebuild fee, and hands the session off with the files the next task needs while the earlier conversation stays readable in the session log. With automatic handoff on, a session can hand itself off under either host; either can also hand off by command. The readings show in a tab and a composer dock under DSH and in a dashboard and a statusline under Claude Code. It quotes no savings multiple. It installs as a DSH plugin or as a Claude Code plugin.

Demo: https://nomadop.github.io/session-watcher/demo
