# Session Watcher for Claude Code

[Session Watcher](../README.md) as a Claude Code plugin: it reads the session transcript as it is written, shows where the session sits on its cost curve, and carries what you choose across a restart. On Claude Code it watches and hands off by command; neither the dashboard nor the statusline changes the conversation.

<img src="../assets/dashboard.gif" alt="Session Watcher dashboard" width="820">

## Install

Requires Node.js ≥ 22.16.

```bash
# 1. Add the marketplace (one-time)
claude plugin marketplace add nomadop/session-watcher

# 2. Install the plugin
claude plugin install session-watcher@session-watcher
```

Or from within a Claude Code session:
```
/plugin marketplace add nomadop/session-watcher
/plugin install session-watcher@session-watcher
/reload-plugins
```

This registers:
- **MCP tools** — available in every session
- **SessionStart hook** — points the running watcher at a new session and announces pending handoffs

If you installed or updated in an already-running session, run `/reload-plugins` to activate.

## Statusline

The plugin system does not yet support declaring a statusline. Add to your `~/.claude/settings.json`:

```json
{
  "statusLine": {
    "type": "command",
    "command": "<plugin-install-path>/dist/statusline.js"
  }
}
```

Find your plugin path with:
```bash
find ~/.claude/plugins/cache -path '*/session-watcher/*/dist/statusline.js' -print
```

Or check via `claude plugin details session-watcher@session-watcher`.

**Note:** the plugin cache path changes on version update. After updating, re-run the command above and update your statusline path.

One compact line:

<img src="../assets/statusline.png" alt="Statusline example" width="820">

## Context Buckets

The bucket panel shows exactly which files, skills, and tools are consuming your context budget. Each file shows what the restart baseline counts of it beside what the session attributes to it, and its control cycles the tier it would count at (all of it, nothing, its outline, its outline with the opening of each part, or its code without the comments); a skill is counted or not. The changes you make form a draft that the U-curve ghost line previews as you go, and nothing is scored until you apply it. A file row also opens a drawer of the lines the session holds of it, marking those the tier in force counts, read from the working tree when it opens.

<img src="../assets/preview_u.gif" alt="Context bucket selection preview" width="820">

## Handoff

When it's time to restart, handoff preserves the state you want to keep. Run `/sw-handoff` to prepare a package — the resources the tier scores in force keep, working summary, next task. Then `/clear`, and in the fresh session run `/sw-load` to restore. Only what the scores kept is rebuilt.

<img src="../assets/handoff.gif" alt="Handoff workflow" width="820">

## MCP tools

The [Guarantees page](https://nomadop.github.io/session-watcher/docs/guarantees/#mcp-tools) tables the tools the plugin registers, with where the two hosts differ.

## Replay a transcript

```bash
npx -y @nomadop/session-watcher replay ~/.claude/projects/<project>/<session>.jsonl
```

Opens the dashboard on your own transcript. It is read-only: nothing is modified or uploaded.

## How it runs

```
Your coding agent (Claude Code)
        │  writes session transcript
        ▼
┌───────────────────────────────────────────────────────┐
│  Session Watcher (in-process MCP server)              │
│  ───────────────────────────────────────────────────  │
│  harness/claude-code  — read rows, emit observations  │
│  measurement/engine   — B (context belief), epochs    │
│  session-watcher      — apply frames, run operations  │
│  rate-lamp            — rent ledger + wallet clock    │
│  server.js            — Express + SSE dashboard       │
│  statusline           — one-line shell client         │
└───────────────────────────────────────────────────────┘
        │  dashboard  ·  statusline  ·  MCP
        ▼
   Your browser / terminal status bar
```

Session Watcher reads from the transcript and never writes to it.

## Uninstall

```bash
claude plugin uninstall session-watcher@session-watcher
# Remove state directory (optional):
rm -rf ~/.session-watcher
```
