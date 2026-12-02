# @nomadop/session-watcher-dsh

[中文](README.md) | English

> Unofficial community plugin, maintained independently of DeepSeek. DeepSeek has not reviewed or endorsed it.

[Session Watcher](https://github.com/nomadop/session-watcher) inside DeepSeek Harness (DSH): it measures whether the context a session carries is still worth carrying, shows the answer in the Web UI, and carries only what you choose across a restart.

![The composer dock's popover open on a live session](assets/dock-popover.png)

The pill below the composer is the **dock**: a lamp, the bill premium and an alert clock. Its popover places the session on the position track and splits the context stock into the rebuild baseline and the work above it.

## Install

```bash
dsh plugin --profile web add @nomadop/session-watcher-dsh
```

`dsh web` boots the `web` profile; add the plugin to the profile you run. It needs DSH 0.2.2-rc.1 or later.

The package registers its own `sw_event_read` tool, which reads one event of a session in the caller's directory back as the verbatim text of its messages, tool calls and tool results; nothing else needs mounting for it. The raw event record stays with DSH's optional native `session_event_read`.

An optional pi-ai adapter entry, `@nomadop/session-watcher-dsh/pi-ai`, marks the end of the last inner-compaction carrier for the provider's prompt cache. It is off unless a profile mounts it in place of the Harness's `llm-pi-ai` plugin. It takes no configuration of its own: it reads the turned-off original adapter row's provider dictionary, as the Loader composes it, once at startup, so the dictionary stays in one place and an edit applies at the next start; the row is found by its package, `@deepseek-ai/dsh-llm-pi-ai`, and not by its id, and has to be the one row of that package in the entry's own Loader group and say `disabled: true` itself (a `!!js` expression does not count), and Session Watcher's Settings page reports when it cannot use that row. While it is mounted the Models page can neither submit edits to its routes nor declare a custom provider; the [DSH plugin docs](https://nomadop.github.io/session-watcher/docs/dsh/) give the patch layer to use and how to manage the routes then, and `vendor/dsh-llm-pi-ai/UPSTREAM.md` records what it vendors and how to remove it. A profile that holds the activation as an installed bundle, the official `@nomadop/session-watcher-dsh-carrier-cache` (`carrier-cache/` in the repository) or a local `@local/sw-carrier-cache-web`, can switch it from Session Watcher's Settings, owner only; the switch selects a bundle on its own only when it is the official package of this host (the manager reports its name, its exact version and the spec this host installs it from) and the layout is the stock one (the original row is the root `llm-pi-ai` of the profile); a local, older, linked or substituted bundle and any other layout, a renamed row, one nested in a group or a replacement mounted by hand included, are for the owner to patch and select by hand; Settings can switch off a confirmed takeover, while a pending selection is withdrawn on the Plugins page; the official bundle carries the same adapter entry, its row naming its own package, and a local bundle's row names this package's entry. Where neither is installed, the first switching on installs the official one after a confirmation, and an official bundle installed before it carried the adapter does not update with this package: update it first on the Plugins page, then this package. A second switch sits under it for the OpenAI Responses breakpoint, which is off until chosen and which the endpoint may reject, and the monitor's call overview records what the entry did for each summary request; those docs give both.

## The idea

A session pays rent on the context it carries with every call, and pays a rebuild fee once when it restarts. The position `u` says which is cheaper: left of the sweet spot the rebuild fee dominates, right of it the rent does. The bill premium `br` indexes how far the bill sits above ideal restart timing, the lamp reads it in four zones (amber and red appear only right of the sweet spot), and the alert clock completes a lap each time enough rent has accumulated.

![Session Watcher's model: the bill, the position curve and the readings](assets/model.png)

The curve is a schematic, not a measurement. To see real curves without installing anything, the [online demo](https://nomadop.github.io/session-watcher/demo) replays an anonymized session on the standalone dashboard; it is a dashboard replay, not the DSH interface.

## The SW Meter tab

![The SW Meter tab in a conversation](assets/sw-meter-tab.png)

The **SW Meter** tab in the conversation view shows the position chart and its verdict, the carry-rent bars, the usage history and the context buckets. In the bucket panel, choose tiers for files and skills to preview where the session would sit. Click **Apply** to make those tiers take effect.

## Hand off and keep going

1. Ask the agent to use the `sw-handoff` skill. It picks only the files and skills the next task needs in hand, writes a summary and the next task, and answers with a token.
2. Type `/sw-continue` in the Web composer. It clears the session in place and loads the newest handoff this session prepared.
3. The agent carries on from the next step, unless the task left a question open. The kept files are read from disk as they are now; the summary, the latest lineage headlines and the newest turns come back with the handoff.

![A handoff prepared with sw-handoff, then /sw-continue resuming the task](assets/handoff-loop.gif)

`/sw-load [token]` loads a handoff into the session it is typed in, without clearing it, and waits for your confirmation before work resumes.

Clearing does not discard the history. Each turn stays recorded, and the agent can page, search and look up earlier sessions on demand.

![The rotation: what is carried across a restart, and what stays in the lineage](assets/lineage.png)

## Automatic handoff

**Automatic handoff** is an experimental switch, off until you turn it on and save under Settings → Session Watcher → Experimental. While it is on, the next working step that can be checked makes an extra model call over the latest wallet reminder still pending, to decide whether to hand off; if it does, it replaces the old context and resumes work in the same session, with no command from you. **Calibrate measurement periodically** stays on while it is on. The [DSH plugin docs](https://nomadop.github.io/session-watcher/docs/dsh/#automatic-handoff-experimental) give the check, the handoff and what happens when either fails.

![The SW Events tab: alerts, handoff checks and a handoff on the left, the files the segment holds on the right](assets/monitor-handoff.en.webp)

This is a session with automatic handoff on. In segment #1 the alert is followed by a handoff check that proceeds, and the session goes on as segment #2 with the files its tiers keep. In segment #2 the check after the next alert says to continue. On the right are the files the segment holds, each with its tier and the lines attributed to it.

## The SW Events tab

The **SW Events** tab in the conversation view lists the session's alerts, handoff checks, handoffs, compactions and resource calibrations in the order they happened. It filters by category, and **Warnings only** narrows it further while every alert stays listed under All. The current segment's settlement and files open from its top right.

## Inner compaction

Inner compaction is experimental. Once **Show compaction option** is on and saved under Settings → Session Watcher → Experimental, a new session's options show an **Enable compaction** switch; it is chosen per session and only before the first turn starts. With it on, once enough completed steps have accumulated in the unsealed work, Session Watcher estimates before a main step what a seal would save, and the compaction policy decides whether to seal: finished work is replaced by one summary, the replaced records stay in the session log, and the agent can read them back by event with `sw_event_read`. Automatic handoff does not depend on it.

![One compaction expanded: a line per step, a preview of the step's source on the left and the summary's record of it on the right](assets/monitor-log.en.webp)

A compaction expands into its summary: a line per step, a preview of the step's source on the left and the summary's record of it on the right. The **Context** page beside it compares the actual context with an estimate of the uncompressed one and lists what the settlement cost is made of, and the recall targets, which are the originals the model read back by event number.

![A segment's compaction settlement: the payback page's breakdown and the cumulative net curve](assets/monitor-settlement.en.webp)

The **Payback** page keeps the savings and the cost of a segment's compactions in one account, and prices recall: a pure recall request counts as cost on its own, and what recalled results leave resident is taken off the savings. In the picture segment #1 settles at a loss, and segment #2's cumulative net falls below zero before it pays back. The unit is read-price tokens, converted at the session's cache write-to-read price ratio; it is not a bill.

## Syntax outlines

A file scored R, S or B is filled by its syntax structure, which needs a grammar of its language, and the plugin itself carries none. They come as optional bundles, one each for JavaScript and JSX, TypeScript and TSX, and Python, which **Settings → Session Watcher → Syntax outlines** installs at an exact version after the owner confirms, and switches on and off. While the running host holds no validated grammar of a language, which takes its bundle installed, switched on and past its check and not the saved switch alone, R, S and B take the lines the session holds of its files in line order, from the first of them; the tier you chose is kept and Markdown still has its sections by heading. Nothing is installed for you, upgrading included. The [DSH plugin docs](https://nomadop.github.io/session-watcher/docs/dsh/#syntax-outlines) give the packages, what the row shows and what happens when a grammar file fails its check.

## Data and limits

- The plugin reads the session event log of the DSH host it loads into, and the files that log names. It writes its state under `~/.session-watcher`, which it shares with the Claude Code plugin; a handoff in preparation also keeps its turn notes as working files in the system temp directory. The plugin uploads nothing and has no telemetry; what the agent sends to its model provider is the host's usual traffic, handoff text included.
- The dock only observes. The tab applies resource tiers and saves price overrides. A price override reprices every session of the host that runs that model. Neither action changes the conversation. `/sw-continue` and `/sw-load` change the session, and both run only while the agent is idle. `/sw-continue` leaves the session untouched when it has prepared no handoff or when its newest handoff predates the latest context reset.
- A handoff summary is written by the agent and can leave things out. `/sw-load` waits for you to confirm the state it loads; `/sw-continue` carries on from the next step without waiting, so read the summary first.
- The tab and the dock are supported on `dsh web`. The DSH Desktop shell is unverified. The commands work from the Web composer only, not over ACP, in a headless run or from an SDK.
- The readings model the cost of a prompt-cached context. They are not a judgement of task quality and not a promise of savings.

## Links

- [DSH plugin docs](https://nomadop.github.io/session-watcher/docs/dsh/): the profile to add it to, what the tab and the dock show, and handoffs that cross between the two hosts.
- [Guarantees](https://nomadop.github.io/session-watcher/docs/guarantees/): the tools, and what each host supports.
- [Paper](https://doi.org/10.5281/zenodo.21236704): *Context Is Inventory: A Rent-or-Buy Model for Prompt-Cached LLM Sessions*.
- [Source and issues](https://github.com/nomadop/session-watcher).
