# Session Watcher for Claude Code

[Session Watcher](../README.md) as a Claude Code plugin: it reads the session transcript as it is written, shows where the session sits on its cost curve, and carries what you choose across a restart. On Claude Code it watches, and hands off by command or, with **Automatic handoff** on, by itself; neither the dashboard nor the statusline changes the conversation.

<img src="../assets/dashboard.gif" alt="Session Watcher dashboard" width="820">

## Install

Requires Node.js ≥ 22.16 and Claude Code ≥ 2.1.336.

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
```

This registers:
- **A Mod** — the watcher's tools, the `/sw-load` and `/sw-continue` commands and the statusline. It starts a process of its own that measures the session
- **Skills** — `/sw-handoff` and `/sw-explain`

After installing or updating, restart Claude Code. Permission rules saved for the plugin's earlier tool names (`mcp__plugin_session-watcher_session-watcher__…`) do not cover its tools, now named `mcp__session-watcher__…`.

To have Session Watcher hand off by itself, run `/config session-watcher.autoHandoff=true` in Claude Code. While it is off, the statusline ends with `[auto handoff off]`.

## Statusline

The statusline is there once the plugin is installed. If an earlier version had you add a `statusLine` command running `dist/statusline.js` to `~/.claude/settings.json`, delete it.

One compact line:

<img src="../assets/statusline.png" alt="Statusline example" width="820">

## Context Buckets

The bucket panel shows exactly which files, skills, and tools are consuming your context budget. Each file shows what the restart baseline counts of it beside what the session attributes to it, and its control cycles the tier it would count at (all of it, nothing, its outline, its outline with the opening of each part, or its code without the comments); a skill is counted or not. The changes you make form a draft that the U-curve ghost line previews as you go, and nothing is scored until you apply it. A file row also opens a drawer of the lines the session holds of it, marking those the tier in force counts, read from the working tree when it opens.

<img src="../assets/preview_u.gif" alt="Context bucket selection preview" width="820">

## Handoff

When it's time to restart, handoff preserves the state you want to keep. Run `/sw-handoff` to prepare a package — the resources the tier scores in force keep, working summary, next task. Then `/clear`, and in the fresh session run `/sw-load <token>` to restore (without the token, run `/sw-load`, pick a handoff to fill the prompt, then press Enter to load it); or run `/sw-continue`, which starts a new session from the last handoff and resumes the task. Only what the scores kept is rebuilt.

With **Automatic handoff** on, the model decides after a cost reminder whether to hand off, and the work continues in a new session with no command from you. **Automatic handoff**, off by default, and **Calibrate measurement periodically**, on by default, are settings of this plugin in `/config`; each makes extra model calls. **Reminder cadence**, there too, sets how often the cost reminders come, Balanced by default; a change takes effect from the next context epoch. `/sw-load`, `/sw-continue` and the automatic handoff work in the terminal only.

<img src="../assets/handoff.gif" alt="Handoff workflow" width="820">

## Tools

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
│  Session Watcher (Mod-owned; follows session switches)│
│  ───────────────────────────────────────────────────  │
│  harness/claude-code  — read rows, emit observations  │
│  measurement/engine   — B (context belief), epochs    │
│  session-watcher      — apply frames, run operations  │
│  rate-lamp            — rent ledger + wallet clock    │
│  server.js            — Express + SSE dashboard       │
└───────────────────────────────────────────────────────┘
        │  dashboard                  │  pipe
        ▼                             ▼
   Your browser               Mod — tools, commands, statusline
```

The watcher reads the transcript and never edits it. What the plugin adds to a session (its reminder records and a handoff's notes) the Mod appends through Claude Code.

## Uninstall

```bash
claude plugin uninstall session-watcher@session-watcher
# Remove state directory (optional):
rm -rf ~/.session-watcher
```
