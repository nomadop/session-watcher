# Changelog

## 0.14.2 (2026-12-26) — Status line bars, settings saved on choice, and auxiliary calls retried

### Claude Code

- **The status line is drawn as colored bars** — the position, the reminder progress and the baseline's share of the context are bars with their numbers inside, each led by a mark, in colors for dark and light themes, and the dashboard link reads as `:port`. With `NO_COLOR` set to a non-empty value it is a plain text line. [Reading the statusline fields](https://nomadop.github.io/session-watcher/docs/cookbook/#configuration-and-operations) describes it.

### DSH plugin

- **A setting is saved as you choose it** — the settings page no longer has a Save step, and a choice that is not saved goes back to the saved value with a note under it. Each group of settings now sits on its own card, as on the host's General page.
- **An auxiliary call is sent again after a transient provider error** — the handoff check, the inner compaction summary, a paused handoff's summary and the score calibration follow the retry policy of the request's route, or DSH's default policy where that one retries without bound. Each request sent may be billed and is listed in SW Events on its own. [Retrying an auxiliary request](https://nomadop.github.io/session-watcher/docs/dsh/#retrying-an-auxiliary-request) describes it.

## 0.14.1 (2026-12-24) — README rewrite

### Documentation

- **The root READMEs open with a quick start** — install steps for Claude Code and DeepSeek Harness come first, with the requirements of each host and a note on which plugin settings make extra model calls by default. The pitch now names the trade-off between leaving a context alone and compacting it in place, and the sections on what Session Watcher never does and why the model reads evidence back follow it.
- **The Claude Code README drops its "Replay a transcript" section.**

## 0.14.0 (2026-12-23) — Claude Code hands off automatically, and DSH moves to 0.3.0

### Before upgrading

- **DSH 0.3.0-rc.1 or newer is required** — by the DSH plugin and the carrier cache companion (0.4.0). Stop the host, then upgrade the runtime together with the plugin and, where it is installed, the companion; a live package update does not cross the runtime boundary. [Updating an installed bundle](https://nomadop.github.io/session-watcher/docs/dsh/#updating-an-installed-bundle) describes the order.
- **Claude Code 2.1.336 or newer is required** — restart Claude Code after updating. The plugin registers no MCP server: permission rules naming `mcp__plugin_session-watcher_session-watcher__*` no longer match its tools, now `mcp__session-watcher__*`. If you added a `statusLine` command running `dist/statusline.js` to your settings, delete it. [Install](https://github.com/nomadop/session-watcher/blob/main/claude-code/README.md#install) has the steps.
- **The `load_handoff` and `rotate_session` tools are gone from the Claude Code plugin** — the plugin switches sessions by itself, and a handoff is loaded with `/sw-load` or `/sw-continue`. Both commands work in the terminal only, so a `claude -p` or SDK script cannot load a handoff through the plugin. A bare `/sw-load` lists handoffs instead of matching one by search text or by project.

### Claude Code

- **Automatic handoff** — after a reminder about the cost of carrying old context, the model decides whether to hand off, and work continues in a new session. It is off by default, works in the terminal and makes extra model calls; the first line of the status line ends with `[auto handoff off]` while it is off. Turn it on with `/config session-watcher.autoHandoff=true`.
- **`/sw-load` and `/sw-continue` are commands of the plugin** — `/sw-load <token>` adds the handoff and the kept files' text to a new session without starting a turn; a bare `/sw-load` lists the project's handoffs to pick from; `/sw-continue` switches to a new session holding the session's newest handoff and resumes the task. A session start no longer announces a pending handoff. [Claude Code sessions](https://nomadop.github.io/session-watcher/docs/guarantees/#claude-code-sessions) and [MCP tools](https://nomadop.github.io/session-watcher/docs/guarantees/#mcp-tools) describe both.
- **Settings in `/config`** — automatic handoff, periodic calibration and reminder cadence.
- **Fixes** — every compaction boundary opens a new context epoch; a parallel reply is observed whole; history follows a transcript moved to another project directory; a dashboard write names the session its data came from, and the page follows a session switch.

### DSH plugin and Claude Code

- **Periodic calibration is on by default** — it makes extra model calls to set which files and skills a handoff keeps, and the model's own scoring tools are refused while it is on. A saved off stays off; automatic handoff, when on, calibrates regardless. [MCP tools](https://nomadop.github.io/session-watcher/docs/guarantees/#mcp-tools) and, on DSH, [Scoring resources at checkpoints](https://nomadop.github.io/session-watcher/docs/dsh/#scoring-resources-at-checkpoints) describe how to turn it off.
- **`prepare_handoff` that cannot read its checkpoint is refused as retryable**, with `checkpoint_unavailable`.
- **Built-in cache pricing covers Opus and Sonnet 5.6 and the 6.3 Sol, Terra and Astra models.**

### DSH plugin

- **A delivered handoff no longer counts as ready** — after a delivery nothing loads or clears it again automatically, and tool calls are no longer refused for it.
- **A failed automatic load leaves no delivery** — the continuation reads the kept files before it commits, so a load that fails as a whole, is cancelled or finds the setting off can be loaded again. [When it stops](https://nomadop.github.io/session-watcher/docs/dsh/#when-it-stops) describes recovery.
- **Without a working directory service, automatic handoff takes no action** — no check, instructions, refusal or clear; calibration stays on.
- **Fixes** — `watcher_status` and `get_bucket_summary` take a subagent's name from `list_agents` as well as its Session ID, and seals show that name; a session that opens with a message from an agent or the host has a turn note slot that starts at that message.

## 0.13.3 (2026-12-21) — Topics settle into one table for the project

### DSH plugin and Claude Code

- **A handoff's topics are frozen when it is prepared** — `prepare_handoff` scans the segment it closes and stores the units its literals choose, as `history_grep` prints them, in a topic table of the project. Rows belong to the handoff that registered them and later handoffs no longer copy them; a topic that cannot be stored is reported and the handoff is still ready. The keywords stored on a handoff by earlier versions are no longer read, so their topics do not appear in the directory. [MCP tools](https://nomadop.github.io/session-watcher/docs/guarantees/#mcp-tools) describe the registration.
- **`history_topics` reads the whole project** — `topic` returns a topic's rows across the project, with or without a loaded handoff, and `query` ranks the project's topics as a directory whose folders open with the same query. The load page lists the topics the lineage's handoffs registered.
- **`history_grep` is bounded by size as well as by hit count** — its answer is cut, whole items at a time, before it passes a token bound, and it no longer takes `topic`.
- **Sources outside the lineage are numbered once per answer** — a topic read prints each source locator once on the header where it first appears, and its rows carry `L1`, `L2`, … instead of the full locator.

### DSH plugin

- **`/sw-load` hands the model less** — the loaded message carries the summary, load token, handoff id, lineage and history notes; the kept paths are read by the host, which names any it skipped or could not reach in the follow-up.
- **An automatic handoff takes its entry from the log** — the host continues the ready handoff the session's own `prepare_handoff` returned behind the newest entry of the context epoch, even where a seal has taken that entry out of the active context.

## 0.13.2 (2026-12-19) — Inner Mode prunes with one merged arm, and state reads count as recall

### DSH plugin

- **A seal writes new lines by the formal and summary scores together** — the merged prune arm replaces the score arm and is the default. Lines `B`, `A` or without a valid score are written up to a fixed fill threshold, and a line left out earlier is written again only where both the held Resource Score and the summary call's score keep it. [What a seal does](https://nomadop.github.io/session-watcher/docs/dsh/#what-a-seal-does) describes the selection.
- **Reading session state back counts as recall** — a read whose answer equals the current Session state block of its context epoch settles as recall, wide `git` reads included, and a system prompt section tells the model to take those values from the block while Inner Mode is on.
- **Pure recall requests are priced as ordinary calls** — estimated growth uses the expected share of recall requests. [Recalling what a seal replaced](https://nomadop.github.io/session-watcher/docs/dsh/#recalling-what-a-seal-replaced) describes the rule.
- **A handoff summary stops where the handoff began** — the pause summary covers the unsealed source ahead of the handoff's start, and an auxiliary call's surface ends there. A source with nothing ahead of that point is not summarized.
- **Handoffs keep none of their own skills** — the harness's canonical skill name decides, Claude Code's namespaced names included.
- **A revived session rebuilds its watcher entry** — a revival that drops unapplied live events says so.
- **An unreadable surface is reported once per period** — `inner_surface_unavailable` no longer repeats within one unreadable period of a session.
- **The restart reminder's budget counts a call once its step has ended or a later step has started** — [The restart reminder under the mode](https://nomadop.github.io/session-watcher/docs/dsh/#the-restart-reminder-under-the-mode) describes the budget.

## 0.13.1 (2026-12-18) — The host gates prepared handoffs, and calibration looks past seal rebounds

### DSH plugin and Claude Code

- **Scoring candidates omit resources with no held lines** — `others` in `apply_scores` changes only listed resources. A held resource that is not listed can still be scored by name. [Scoring tools](https://nomadop.github.io/session-watcher/docs/guarantees/#mcp-tools) describe the distinction.

### DSH plugin

- **The host gates tools after automatic handoff preparation** — while automatic handoff is active and the session owns a ready handoff, the host refuses tool calls other than `prepare_handoff`. The model can revise the handoff with the same token, and the host loads it at a qualifying turn stop. [Automatic handoff](https://nomadop.github.io/session-watcher/docs/dsh/#the-handoff) describes when the guard applies and how to recover from a failed load.
- **Calibration uses a longer interval in Inner Mode** — when a seal lowers the held baseline, a rebound up to the pre-seal level does not count as new growth for the calibration clock. [Scoring at checkpoints](https://nomadop.github.io/session-watcher/docs/dsh/#scoring-resources-at-checkpoints) describes the triggers.
- **Handoff size excludes files held with no lines** — a file already cut to no lines at the handoff pause no longer contributes to the kept-token estimate.

## 0.13.0 (2026-12-17) — A directory for handoff topics and recall by what tools return

### DSH plugin and Claude Code

- **Browse what your earlier sessions settled** — the handoff load page lists topic titles and folders rather than keyword literals. `history_topics` opens a folder or searches by words, and `history_grep` takes a topic to find its literals in the log and notes. [History tools](https://nomadop.github.io/session-watcher/docs/guarantees/#mcp-tools) describes the lookup.
- **Larger text files count toward the files held in context** — file attribution, structure caching and syntax outlines handle larger files. Attribution now follows the active context independently of cost measurement.

### DSH plugin

- **Recall follows what the tool returned** — after a seal, reading back a pruned skill or lines left out of the carrier can count as recall, alongside event reads and blocked repeat reads. File recall uses the tool's attribution record, not its name. A pure recall request enters measurement at the next main call. The compaction monitor distinguishes pruned material read back from direct event targets and accounts for the cache-write cost of recalled text that stays in context. [Recalling what a seal replaced](https://nomadop.github.io/session-watcher/docs/dsh/#recalling-what-a-seal-replaced) describes the rules.
- **Reads of paths with spaces are attributed to the file** — native `read` results for such paths now count toward the held lines.
- **Late input can revise a prepared automatic handoff** — after confirming preparation, the agent can update the same handoff if new input changes what the next context needs; task work waits for the load.

### Claude Code

- **The obsolete `--ratio` flag is removed** — the server no longer recognizes it. Set cache prices per model in the dashboard instead.

## 0.12.5 (2026-12-09) — A saved price per model, where the ratio comes from, and the price block in the DSH dock

### DSH plugin and Claude Code

- **A saved price applies to the model it was saved for** — the saved price is keyed by the context epoch's model, replaces the table's ratio at every cache lifetime, and is read the same way by both hosts; a call on another model mid-epoch changes nothing until the next epoch. Saving or clearing re-prices the open segment at once and leaves closed segments and the rent already integrated as they were. A Transcript Playback refuses a price write. The status carries `cRatioSource`, `table`, `default` or `saved`, so a reading built on a stand-in price can be told from one built on a looked-up or a saved price. The `--ratio` flag is still parsed and no longer prices anything. [cRatio](https://nomadop.github.io/session-watcher/docs/concepts/#cratio-cost-ratio) defines it.
- **More model prices to pick from, and DeepSeek v4 Pro repriced** — the pricing preset menu gains the Claude Opus, Sonnet, Haiku and Fable 5.x rows and the GPT 5.6 and 6.x Astra, Sol, Terra and Luna rows, and DeepSeek v4 Pro's preset carries its current prices.
- **The Claude Code pricing chip names the source plainly** — a model the table prices shows its name, a model it does not list shows `estimated`, and a saved or preset price shows `custom`.

### DSH plugin

- **The composer dock shows where the price comes from, and takes the model's price** — while the session's price is estimated, a warning triangle follows the pill's arrow and its name says the price is unknown. The popover ends with a price block: a row with the source (Estimated, Built-in or Custom), open and amber under the estimate, and below it the cache read and write price inputs, a model price menu, Save and Restore default, the built-in value for comparison and a guide to the price to look up for the model's short or long cache. The block waits for the first message while the model is unknown. [The dock](https://nomadop.github.io/session-watcher/docs/dsh/#the-composer-dock) describes it.

## 0.12.4 (2026-12-09) — Handoff keywords that outlive a segment, `history_grep` over notes, a load only in a new session, and a settings page grouped by what acts on what

### DSH plugin and Claude Code

- **A handoff carries keywords** — `prepare_handoff` takes `keywords`, an array of `{ topic, literals }` items for what the segment settled that no file holds. A literal is kept when it is one line that fits a row and the scan `history_grep` runs finds it in the lineage the new handoff will have, in its log or its notes, in no more than `KEYWORD_MAX_UNITS` places; an item that cannot be kept is named with its reason in the reply's `keywords.rejected`, the rest of the batch is kept and the handoff is prepared regardless. A handoff takes the keywords of the handoff its lineage continues from and only adds to them. The load page shows them in a section before the notes, each literal with the range of the places it was found in, which `history_grep` takes as its `range`; a topic whose literals are found only in places the page already shows is left out, and the oldest topics go first beyond `KEYWORDS_TOKEN_BUDGET`. The `sw-handoff` skill asks the agent for them. [MCP tools](https://nomadop.github.io/session-watcher/docs/guarantees/#mcp-tools) describes them.
- **`history_grep` finds notes as well as log rows** — a hit in a block's note lists the block with the note windowed around the hit and counts as one of the hits `HISTORY_GREP_ROWS` bounds. Its `q`, and the `q` of `history_locate`, may be one string, read as the one literal it is; a `range` that does not parse is answered with the single-session and the joined forms.
- **History reads end at a member's handoff and leave out what a load replayed** — a lineage member is one context epoch, read up to the first frame of its handoff (a `get_turn_skeleton` or `prepare_handoff` call, or an automatic handoff's entry): a row address that belongs to no member, such as a handoff's tail in the same log, is refused. What a handoff load put back into the context (DSH's loaded message with the files it showed, Claude Code's `load_handoff` call and its result) is not part of the conversation the history tools read. `get_turn_skeleton` and `submit_turn_notes` capture the current member to the same first handoff frame on both hosts, so the work of the turn that asks for a manual handoff, up to its skeleton call, falls into the last block.
- **The handoff prompts are retuned** — the note and summary guidance of `sw-handoff` asks for where to resume and the state the work is in rather than its history, and for what the next session cannot derive.
- **Package descriptions, keywords and READMEs lead with what the product does** — it watches a long-running session's cost and hands the session off in time; the main README gains a section on why no savings multiple is quoted, and `README.zh.md` is its Chinese counterpart.

### DSH plugin

- **`/sw-load` runs only in a new session** — a session whose turn boundary shows a turn open or begun answers that it needs a new session of the same workspace and loads nothing; the failed-load text of `/sw-continue` says the same. [Commands](https://nomadop.github.io/session-watcher/docs/dsh/#commands) describes it.
- **The Session Watcher settings page is grouped by what acts on what, and Automatic handoff is no longer experimental** — **Reminders and handoff** holds the reminder cadence, **Automatic handoff** and **Calibrate measurement periodically**, and **Compaction (experimental)** is led by **Show compaction option**; the Experimental and Measurement groups are gone. The groups whose switches save themselves follow the footer with a note saying so. Automatic handoff stays off by default, and its section of the DSH page is now `#automatic-handoff`, formerly `#automatic-handoff-experimental`. [Automatic handoff](https://nomadop.github.io/session-watcher/docs/dsh/#automatic-handoff) describes it.
- **The calibration request names its keys more plainly** — its tail states that the list holds everything the context holds and asks for each key it sets to be copied from its line, once each, in place of the abstract rule it gave.

## 0.12.3 (2026-12-08) — Turn notes cut into note slots, three history read tools, a handoff that pauses on its skeleton, and a choice of reminder cadence

### DSH plugin and Claude Code

- **Turn notes are written per note slot, and history is read with `history_notes`, `history_grep` and `history_locate`** — the rows of a context epoch are cut into slots by a cost minimum over its main calls (`SLOT_SEGMENTATION`), and a note is written, stored and read per slot rather than per user turn. The three tools replace `turn_page`, `turn_search` and `turn_locate`: `history_notes` reads blocks (a stretch of one session's log, the user's messages in it and a note) newest first, `history_grep` finds literals row by row as `grep -F -i -n` would and links a call row to its result, and `history_locate` finds the blocks that mention words the caller remembers. They share one `range` (`S{k}`, `S{k}:{n}`, `S{k}:{a}-{b}`, or two ends joined by `-`), answer in plain text and print addresses that can be passed back as `range`. The turn read HTTP routes are retired, the load page is rendered by the same code, and `sw_event_read` gives each call it reads its result's `seq`. [MCP tools](https://nomadop.github.io/session-watcher/docs/guarantees/#mcp-tools) describes them.
### DSH plugin

- **A handoff pauses on its skeleton** — the phase of a handoff is one reading of the open context epoch's log, the same for a manual and an automatic handoff and with Inner Mode on or off. The pause starts when `get_turn_skeleton` succeeds and lasts to the epoch's end: the handoff check does not ask, nothing is sealed or quoted, and a handoff prepared inside it keeps only the files and skills the context held when the pause began, each file by the lines it held then. A failed `get_turn_skeleton` holds nothing back, and a handoff whose pause log cannot be read fails with an error and stores nothing. Going on in the context a handoff was captured in is unsupported. [Automatic handoff](https://nomadop.github.io/session-watcher/docs/dsh/#automatic-handoff) describes it.
- **Periodic scoring runs on one clock** — the main calls of the epoch fill it over `BUCKET_SCORE_INTERVAL_CALLS`, and content read in that no attempt has judged fills it sooner (`BUCKET_SCORE_CLOCK_TOLERANCE`); a handoff's pause takes one attempt, and the handoff no longer calls the calibration itself. The request now carries the messages the step took that are not yet in the history, and one that included such messages is cancelled by a stop. [Scoring resources at checkpoints](https://nomadop.github.io/session-watcher/docs/dsh/#scoring-resources-at-checkpoints) describes it.
- **Reminder cadence** — Settings → Session Watcher → Reminders sets how often wallet reminders come, from most aggressive to most conservative, balanced by default. A context epoch fixes its cadence at its first reliable measurement; the Claude Code plugin runs every epoch at the default. [Reminder cadence](https://nomadop.github.io/session-watcher/docs/dsh/#reminder-cadence) describes it.
- **The reminder clock follows revalued calls** — while periodic scoring or automatic handoff is on, a change of tiers or of the pricing override that revalues calls the clock already counted changes how fast it runs afterwards, never backward and never withdrawing a reminder already raised.
- **SW Events** — a reminder that reached the sweet zone shows under **All** without warning styling, and each reminder and handoff check shows the step it was reached at. **Current segment settlement** joins **Current segment files** in the tab's toolbar.

## 0.12.2 (2026-12-02) — Files counted by their structure with a new tier B, a stricter handoff check in the amber and red zones, and a cache point that leaves the caller's request alone

### DSH plugin and Claude Code

- **A file scored R, S or B is filled by its syntax structure, and B is a new tier** — a file counts the lines the session holds of it, the heads of functions, types and multi-line literals first and then code layer by layer, up to a threshold that grows from R to B (`FILE_FILL_THRESHOLDS`), so each tier takes every line the one before does and A takes all of them. Where the host cannot read a file's structure, the fill takes its held lines in order from the first, and Markdown has its sections by heading. A skill still counts at N or A: an R, S or B for it counts as N. `apply_scores` and its `others` take `B` too, the bucket panel's control cycles through it, and `get_score_candidates` and the scoring requests list what each tier holds. [Syntax outlines](https://nomadop.github.io/session-watcher/docs/dsh/#syntax-outlines) describes the DSH grammar bundles it reads. Rows of a Tree-sitter grammar are now read as half-open, so the line a node ends before no longer counts into it.

### DSH plugin

- **`watcher_status` reports whether the prompt cache has expired** — its reply carries `cacheTtl`, `expired`, `not_expired` or `unknown`, read from the idle time since the latest measured step against the idle window configured for the model and the declared retention (`PROMPT_CACHE_IDLE_TTL_TABLE`); `unknown` where the model has no window, the retention is not declared or the step read no cache. For an expired cache, `reuse` prices the old session's next call with the cold write it would pay, so a subagent's continuation is no longer judged against a warm read.
- **The handoff check is stricter in the amber and red zones** — the tail of the check follows the lamp zone the pending reminder was reached in, stamped in the reminder's record when it is written. White and green keep the tail they had: continue when the stage at hand is the last of the line and only its closing steps are left. Amber and red continue only when the line of work is done and only reporting is left; work still awaiting verification, review or another result is not done. [The check](https://nomadop.github.io/session-watcher/docs/dsh/#the-check) describes it.
- **The carrier cache point leaves the caller's request alone** — the adapter runs the caller's own payload hook first and returns its replacement as it is, with no point, and gives the serializer's payload the point only as a copy, so a request that gets none is sent exactly as it was; a sink or observer that throws changes no request. The adapter finds the original row by its package `@deepseek-ai/dsh-llm-pi-ai` in its own Loader group, not by the id `llm-pi-ai`, and inherits its configuration only where that row says `disabled: true` itself and shares the context options of its own row; the Compaction cache point switch selects the official bundle only for the standard layout and the exact package this host installs, and its Settings row reports the rest without changing it. The carrier-cache bundle is 0.3.1. The DSH page describes the layouts and what the row shows.

## 0.12.1 (2026-11-30) — Syntax outlines on DSH come from optional bundles, and one score command for every writer

### DSH plugin

- **Symbol outlines come from three optional syntax bundles, which Settings installs and switches on after the owner confirms** — the DSH package no longer carries the tree-sitter grammars, so a file scored S counts by symbol only while the running host holds a validated grammar of its language, which takes its bundle installed, switched on and past its check, and not whatever the saved switch says: JavaScript and JSX (`.js`, `.mjs`, `.cjs`, `.jsx`), TypeScript and TSX (`.ts`, `.mts`, `.tsx`) and Python (`.py`). Without a usable grammar those files count at S as at R, the S you chose is kept, and Markdown still groups by heading. Upgrading installs nothing by itself: **Settings → Session Watcher → Syntax outlines** names each bundle and the exact version it would install, installs it only after you confirm, and switches it on and off; updating and removing stay on the Plugins page. A bundle that is switched on applies to the points a session takes afterwards, with no restart where the host applies plugin changes live, and stored points keep their value; where changes wait for the host's next start, a switch changes the running syntax in neither direction until then. A grammar file that fails its check, or one of the two files of the TypeScript and TSX bundle, leaves its language at R and says which file in the page. Each bundle is one npm package that carries the grammar files of its language itself, the ones the Claude Code plugin ships, and depends on no other package. [Syntax outlines](https://nomadop.github.io/session-watcher/docs/dsh/#syntax-outlines) describes it.

### DSH plugin and Claude Code

- **`apply_scores` takes `others` over every tier, and an R or S for a skill counts as N** — `others` is any of `N`, `R`, `S` and `A`, as `scores` already took them, and the periodic scoring's reply is decoded to the same command, with `others` optional. A skill counts at N or A: an R or S given for one, by any writer, the dashboard's routes included, is stored and previewed as its default N. An unknown key or an invalid tier still refuses the whole batch.

## 0.12.0 (2026-11-29) — Automatic handoff on DSH, resource scores that outlive a restart, and READMEs as product pages

### DSH plugin

- **Automatic handoff (experimental)** — with **Automatic handoff** on in Settings → Session Watcher → Experimental, a pending wallet reminder makes the session's own model decide, in a separate billable request over its history, whether the end of the current line of work is in view. A decision to hand off first tries a calibration of the session's resource tiers, then has the model prepare the handoff; at the turn's next normal stop point the host loads it, clears the old context in place and has the turn go on, with no command from you. A decision to continue changes nothing, a setting turned off stops new automatic actions without undoing what succeeded, and a failed or cancelled check, summary or load ends the turn. It does not depend on Inner Mode and keeps periodic calibration on while it is on. The result is an ordinary handoff that `/sw-load` takes by its token. [Automatic handoff](https://nomadop.github.io/session-watcher/docs/dsh/#automatic-handoff) describes the check, the handoff and what to do when one stops.
- **SW Events shows the handoff check and the calibration before a handoff** — a **Handoff check** row under **All** and **Handoffs**, ending as Continue session, Proceed with handoff, Failed or Cancelled, and a **Calibration** row under **All** and **Calibration**; a handoff the host loaded is a **Handoff** row of type Continue.
- **The Session Watcher settings page speaks in terms of use** — the periodic scoring switch is **Calibrate measurement periodically** under a Measurement group, the descriptions drop internal names and hedges, and a footnote names the model families the measurements are calibrated on, read from `CTP_TABLE`.
- **A carrier line says what each event it replaces is** — the model's message, a tool's result or the user's own words, so an agent that recalls a replaced step can pick the event it needs among the several one step holds. [What a seal does](https://nomadop.github.io/session-watcher/docs/dsh/#what-a-seal-does) describes the carrier. Carriers already in a log are read as before.
- **With Inner Mode on, a wallet reminder is no longer lost when the epoch's calls are read again** — the budget counts a call once its step has ended, or the next step has started where the log lost the end, so a request that a later event of its step shows to be a read of what a seal replaced is priced as one before it is counted, not after. A rewind that only lengthens the counted calls and leaves the samples the budget has read as they were no longer replaces the budget silently, so the reminder the added calls reach is raised. A recall fact the log writes behind its call's step end still reprices the call in place, silently. The restart-reminder section of the DSH page describes the counted calls.
- **A seal on a turn's first step leaves the previous turn's final answer in place** — the seal turned that answer into a note inside the carrier while the earlier user messages stood outside it, right before the new one, and the model sometimes took the answer for undelivered and answered the old question again. The final answer, a reply with text and no tool call that ends the unsealed source, is now left out of the seal: it is not counted toward the steps that start the estimate, not priced, not summarized and not replaced, and stays in the context behind the carrier for the next seal to take. A seal in the middle of a turn is unchanged, and the summary of a held-back seal and the one a decision to hand off takes still cover the whole unsealed source. The DSH page describes it.
- **The monitor warns the slot that seals a read of mostly held lines** — a `read-overlap` warning on the slot and on the read's card of its Tools page, for a read that returned mostly lines the context already holds word for word but was answered with its text. The log records the call alone, with no share, path or file text, and only the monitor reads the record.
- **SW Events shows scoring requests, alerts and the current segment's files** — each scoring request is a row under the **Calibration** filter with its request, response, usage and the tiers it changed, and a wallet alert is a row under **All** and **Warnings only** with its segment and readings, kept when the session is reopened. **Current segment files** in the tab's toolbar lists the files and skills the segment holds now at their current tiers, the lines the current scores select highlighted among the attributed lines; it is a reading of now, not a snapshot of an earlier scoring or alert.
- **Periodic scoring of a session's resources, in Settings → Session Watcher → Measurement** — off until saved on, for every DSH agent whether or not it compacts. At a step after the interval of main calls since its last attempt, the host asks the session's own model, over its active history and the list of its files and skills, for the tiers that keep what the user's current line of work will still read, its remaining stages included (no lowest tier is promised), and applies a valid reply as the formal score: a sparse `scores` with `"others": "N"`, an empty `scores` setting the bucket to N, `null` changing nothing, an unknown key or invalid tier refusing the batch whole. The request stays out of the conversation and out of the main-call and seal counts, waits at most the deadline for its reply and is cancelled with the step; a failed, late or cancelled call applies nothing and the step goes on. It costs one model request each time.
- **Periodic scoring disables the agent's scoring tools while enabled** — the tools tell the agent to skip scoring. The bucket panel remains available.
- **`watcher_status` estimates subagent reuse independently of resource scores** — for each share of the attributed bucket, the DSH reply compares the old session's next-call rent with the fresh session's minimum EOQ average cost, including the cold write and warm-up. The `reuse` shape, `reading`, and the Claude Code reply are unchanged.
- **`get_bucket_summary` can read another session** — the DSH tool takes an optional `sessionId`, as `watcher_status` does: any session the host has run or persisted, a settled one rebuilt first, and an id the host neither runs nor has persisted is reported as an error.
- **The inner seal's summary call also proposes resource tiers** — the call asks for the tier of each held file and skill beside the notes, listed one line each as `get_score_candidates` writes them, and the reply is an object `{scores, notes}`. The notes keep their rules and alone decide whether a reply is valid; a successful call records the scores it was given as an object, a key written as the tail listed it lengthened to the held file or skill it names and any other key and every value as given, and they are applied nowhere. The monitor's call detail and its attempt export show them, and its list still reads the flat notes of earlier logs. In the summary request the tier definitions, title and keys of the files or skills group appear only where that group holds something.
- **The load follow-up and the search hit sentence are reworded** — the `/sw-load` command no longer repeats in its placed sentence what the Skipped and Not reached sections say. A `turn_search` hit states each of its fields with its own verb, `transcript_path` first as the session id to pass to `sw_event_read`.
- **The turn notes tell which turn a carrier line belongs to** — the `/sw-handoff` note-writing guidance says a line of a turn that survives only as carrier lines opening with event seqs belongs to the last turn whose `T` is not above the line's first seq.

### DSH plugin and Claude Code

- **Resource scores outlive a restart of their session** — the tiers set in the bucket panel or with `apply_scores` are stored with the session while its context epoch is the open one, and restored when the host reads the session's transcript again: after a restart, on a rotation back into the session, and for a settled DSH session rebuilt on demand. A new epoch, a new session or a fork starts without them. A write the database cannot take is refused and leaves the tiers and readings unchanged. Transcript playback, the standalone dashboard and the telemetry backfill keep none.
- **`apply_scores` takes `others`** — an optional `N` or `A` that sets every resource `scores` leaves out, in the same batch, so a handoff scores what the next session keeps and sets the rest to `N` in one call. Without `others` the resources left out keep their tier, and an invalid entry still refuses the whole batch.
- **`get_bucket_summary` answers only the files and skills with their token sizes** — the reply is the session id, the segment, and each file and skill with its size. The read and edit counts and the `br` it carried before are no longer in it.
- **`get_bucket_summary` and `get_score_candidates` answer a plain text list, and `apply_scores` takes the keys as it writes them** — one line for each file or skill, with its token size or its tier after the key in square brackets, so the key is everything before the bracket. A file is written as its path from the working directory, from `~/` under the home directory (Claude Code only, since DSH reads `~` as a directory's name) or whole, a skill as `skill:<name>`. `get_bucket_summary` leads with its `session_id:` and `segment:` lines and `get_score_candidates` answers `none` where the session holds nothing. `apply_scores` takes a key so written, a file's whole path, or a path through a symlink to the one held file with the same real path, and a refused batch names each key as it was submitted. The DSH periodic scoring resolves the keys of its reply the same way. The inner seal's summary call lists its held files and skills by the same lines without a column, and the periodic scoring lists them as `get_score_candidates` does. The dashboard's HTTP routes and the DSH RPC still answer JSON.
- **A scored file counts at no more than the session holds of it** — a file counts the smaller of its tier's estimate and the resident total attributed to it, and its growth is the difference of that count; a file at `N` still adds nothing to `B`. Where an estimate stood above what the session holds, `B`, the lamp that follows it and the size a handoff keeps now read lower.
- **The `/sw-handoff` skill scores only what the next session keeps** — it lists those resources and sets every other to `N` through `others`, so each scoring decides from the next task alone, and a resource it does not list is no longer kept at the tier an earlier scoring or the default left it.
- **`/sw-load` gives one instruction to stop and wait for the user's confirmation** — on the DSH command and the Claude Code skill alike, and the older-turns clause leaves the `before` and `k` grammar to the tools' parameter descriptions.
- **A scoped `turn_search` that finds nothing says to search again without the scope** — a miss within one turn bounds that turn, not the history.
- **A GPT-family model's tool content is priced at a calibrated characters-per-token ratio** — the table gains a GPT row in place of the conservative fallback, and `CTP_VERSION` rises, so a snapshot measured under the earlier numbers stays attributable.
- **A model no `C_RATIO_TABLE` row matches takes a higher cache-write ratio** — the fallback `DEFAULT_C_RATIO` replaces the lower one, which delays the lamp's colour changes for such a model.

---

## 0.11.5 (2026-11-25) — A user's own words kept whole after the carrier's reminder

### DSH plugin

- **A user's own words follow the carrier's reminder** — a model does not take text inside the carrier's `<system-reminder>` for the user speaking: after a seal it carried out an earlier plain instruction of the user, to stop and wait for confirmation, although the user's later confirmation stood in the carrier. The carrier now writes a user's message, and the user's answer to each question a step asked, as a marker inside the reminder that says the text is below, and the text itself, whole and unescaped, as lines of one more block after the reminder's closing tag in the same message, each under the seqs of its slot. The model's own notes, the questions, the held files and the state stay inside the reminder, and a carrier with no user line is written as before. The DSH page describes it.
- **A long user message is kept whole** — the carrier no longer cuts a user's message at the turn note's storage cap with a truncation marker, which sent the model to read the original again after every seal. A slot is the user's by the first seq the seal recorded for it, not by how its note opens.
- **The carrier's address sentence and question sentence are reworded** — a carrier written by an earlier release does not open with the new carrier opening, so the carrier cache adapter gives it no cache point; the next seal writes a carrier that opens with it. The adapter asks the host what a carrier opens with at each request, so `@nomadop/session-watcher-dsh-carrier-cache` stays at 0.3.0 and needs no update.

---

## 0.11.4 (2026-11-24) — A repeat read of held lines blocked, the carrier as one system reminder, and an expected recall stock in the position

### DSH plugin

- **A read of lines the context already holds is blocked** — with inner compaction on, a top-level native `read` whose every returned line already stands in the active context at the same line number and word for word is answered with an error that says so, in place of the text. The read has run, so an edit of the file may follow it without another read. A moved line, a line a carrier left out of its body or withdrew, a result DSH's own pruner replaced, a line holding the closing tag of a system reminder and anything the check cannot establish let the read return its text. A block that reaches the model is recorded in the session log by its turn, step, call and lines, never the file text. The DSH page describes it.
- **The monitor warns the slot that seals a blocked read** — a `read-block` warning on the slot, placed on the blocked call's card of the slot's Tools page. It takes the place of the old-attribution warning that 0.11.2 introduced ("High share of old attribution in file reads"), which is removed together with the old-read cards of the Tools page and the record the seal kept for them.
- **A blocked read counts as a recall** — a request whose calls are each an event read-back or a blocked read is a recall request, for the measurement's Source and the inner monitor's settlement alike. The settlement's share of pure recall and the shared residual measurement's pricing of such requests at their own bill follow, and the movable-fraction exception on DSH after an inner compaction, stated in the `sw-explain` skill and the concept and cookbook docs, names blocked reads with the read-backs.
- **The position folds the rise of an expected recall stock** — the position's drift of the recall bill paid is replaced by the signed rise of `p · min(S, B)`, the context stock `S` capped at each scenario's rebuild baseline `B`, where `p` is an exponential average, with the half-life `RECALL_SHARE_HALF_LIFE`, of the Source's verdicts on whether a main call is a pure recall request. A session's restart reminder may now come at a different moment than under the earlier estimate. A Source that classifies no call adds no such stock.
- **The inner-seal carrier is one system reminder, reworded** — the whole carrier is written as a single `<system-reminder>` block in which a closing tag in its text is escaped (`<\/system-reminder>`), and its fixed wording is rewritten. A carrier is now told by that opening followed by its address sentence.
- **The follow-ups of `/sw-load` and `/sw-continue` are reworded** — the model takes the payload's summary, kept files and newest turns as the task's established state and builds on them without checking or restating them: `/sw-load` presents the state and waits for the user's confirmation as before, `/sw-continue` continues from the next step, within what the task was already authorized to do, and neither runs `git status` to reconcile the summary any more. `turn_page` and `lineage_headlines` read what the payload leaves out when a step needs it.

### DSH plugin and Claude Code

- **The `/sw-load` skill of Claude Code follows the same wording** — it takes the payload as the task's established state and presents the working state as the summary states it, with no git check against it and no list of turns by their notes, then holds for the user's confirmation as before. It invokes the skills named in `skills_to_keep` and no longer offers one named only in the summary.

### Carrier cache companion

- **`@nomadop/session-watcher-dsh-carrier-cache` goes to 0.3.0** — its adapter asks the host, at each request's payload hook, what a carrier opens with, and sets no cache point where the host gives none; a missing host entry is silent and an answer that is no text or a failed answer is reported with one warning. A change of the carrier's wording or framing therefore needs no new bundle release.
- **An installed bundle is updated on the Plugins page, with Session Watcher** — it does not follow Session Watcher automatically, and a carrier gets its cache point only when both are updated, whichever is updated first. A 0.2.0 bundle with this release, and the 0.3.0 bundle with an earlier Session Watcher, send every request without a cache point and without a warning. The official bundle's first install from Settings now takes 0.3.0. This package's `./pi-ai` export and peer contract are unchanged.

---

## 0.11.3 (2026-11-23) — Recall requests priced at their own bill, and a sharper compaction monitor

### DSH plugin

- **A request that only reads earlier events back is priced at its own bill** — after an inner seal, the extra read-back requests enter the shared residual measurement at what they cost and add nothing restart timing could save, so the movable fraction is no longer capped at `1/(1+√2)` there, where it is bounded by `1`. Playback keeps the unpriced fold; every other host's bound is unchanged. The `sw-explain` skill and the concept and cookbook docs state the exception.
- **The monitor warns of cold and short summary calls** — a summary call that read far less from the cache than the context before it held, or answered with very few tokens, is flagged; a step shows how many of its slots carry a warning.
- **A compaction slot shows its own call's usage** — a Usage page gives the slot's call, the call after it and the uncached input, with the original text's approximate size marked as an estimate and no bill; the slot's output and the cache writes of the successor call are highlighted.
- **The summary keys its action cues by the slots asked** — an empty slot note is filled with its cue, and the carrier's evidence and state wording drops the time anchors.

---

## 0.11.2 (2026-11-23) — The carrier cache bundle carries its own adapter, and the monitor reads old attribution and recall

### DSH plugin

- **The official carrier cache bundle carries its own adapter** — `@nomadop/session-watcher-dsh-carrier-cache` 0.2.0 ships the adapter as its `./pi-ai` export, the same compiled file this package ships under that name, and its replacement row names its own package, so a profile that holds the bundle needs no Session Watcher package for the route to be served. It declares the host packages its entry imports as required peers and depends on nothing. This package's `./pi-ai` export and its peer contract are unchanged. An installed copy of the bundle from before is not updated with Session Watcher: update it on the Plugins page first, then Session Watcher; the DSH page describes the order. The bundle's first install from Settings now takes 0.2.0.
- **A slot's Tools page shows the calls the seal's source held** — each call with its input and result, marked failed, empty or not recorded where it was, and, where the summary call saw a pruned version, with a link to that event in Source text. State queries and writes are told apart, and a direct read of a handoff payload, the compaction carrier or text the carrier quotes verbatim is shown as an attempt.
- **A slot warns of a high share of old attribution in file reads** — a read that returned mostly lines its epoch already held shows its old and new lines; "old" means attributed before the step began, not necessarily still in the model's context.
- **The settlement lists the events a session read back, and shows their original text** — each recall target with the steps that read it and where the original sits relative to the seals; its text opens on demand, owner of the host only. The settlement cost is split into compaction summaries, cache rebuild and recall requests net, with the rebuild overpay trial and the share of steps that are pure recall.

---

## 0.11.1 (2026-11-22) — The plugin's own event read, and the inner seal's settlement in the monitor

### DSH plugin

- **The plugin registers its own `sw_event_read` tool** — it reads one event of a session in the caller's directory back as the verbatim text of its messages, tool calls and tool results, a message's reasoning blocks included as recorded, and the replies of the turn tools point at it. Neighbors that carry a handoff, a seal or a checkpoint are listed by identity alone. The bundle patch no longer mounts DSH's `@deepseek-ai/dsh-tool-session-query`, so DSH's Session search can be switched on or off without the two registering the same prompt section; `@deepseek-ai/dsh-session-query` joins the peer dependencies.
- **A read of what the context already holds whole is refused** — `sw_event_read` answers `SW_EVENT_CARRIED`, whatever window it asks for, for a carrier or a handoff payload of the open epoch, the read message and follow-up of that handoff's load, and a source a carrier of that epoch quotes word for word.
- **A seal asks its summary again after a reply that is a tool call** — such a reply counts with text that is not the expected notes, asked again over the same request within the same bound, where it failed the seal at once before.
- **Post-seal state calls and recalls are marked on the slots that seal them** — a native `session_event_read` included; the compaction settlement accounts for event recall, and the SW Events monitor opens the current settlement on demand, with its payback and context pages, the formulas and the full figures.
- **The SW Events monitor filters its events and opens the lines a session holds of a file** — category and warning filters narrow the list, and a file drawer shows the lines a session holds.
- **The seal's state block carries the working directory's git state** — the output of `git status --short --branch` and `git log -1 --oneline`, read with `core.fsmonitor` off and left out where the directory is no repository.
- **The carrier states a user line and an answer line as the full text** — word for word unless a marker says where it is cut.
- **The inner quote adds the summary call's own read of the active history to its fixed load** — estimated by the token meter's request pressure at the cache-read price, with no cache hit promised, whatever the context's length; a pre-step that cannot estimate it is quoted without it, and only a quote that used one records it. A call row's cue in the monitor keeps number and boolean arguments under their keys.

### DSH plugin and Claude Code

- **A file row of the bucket panel opens the lines the session holds of it** — a click or Enter on the row opens a drawer of the lines, read from the working tree when it opens, with each stretch not held marked as a gap; Space keeps toggling the row's check. The dashboard asks for them with `POST /api/bucket/file`, which refuses a path the session never held, and the DSH tab through its RPC channel.
- **The last history point of a closed segment carries `amberStockL`** — the stock at which that segment's fit put the amber line, `null` where the fit was still on the left arm or there was none.

---

## 0.11.0 (2026-11-19) — Experimental inner compaction on DSH, and an opt-in carrier cache point

### DSH plugin

- **Experimental inner compaction** — a new session can switch on an **Inner compaction** mode before its first turn starts, once the switch is shown by Settings → Session Watcher, where it is hidden by default; the mode is off by default and locked from the first turn on, and a started session that has it on shows a read-only mark in its header. With it on, a seal runs before a main step once enough completed model steps have accumulated unsealed and the chosen compaction policy accepts the estimate: one serial auxiliary summary call over the unsealed source, asked again when its reply finishes normally but is not the expected notes, and, when the provider's content filter cuts it off, asked again on the session's model and then on the backup summary model when one is set, with the held files' text read from disk and the held skills' text taken from their logged results, replaces that source with one carrier message. A fork inherits the mode and a plain subagent is given its parent's only while subagents are set to follow the compaction choice. It is not an outer compaction, a window extension or a lossless summary, and the active context is not promised to shrink or stay bounded. A failed seal ends the turn without switching the mode, and no other failure is asked again within it; see the DSH page for recall and recovery.
- **A Session Watcher category in DSH's Settings holds the inner-compaction settings** — it offers four settings, each applied once saved without a restart: whether the new-session switch is shown (hidden by default), the compaction policy (Most aggressive, Aggressive, Balanced by default, Conservative, Most conservative), a backup summary model chosen among the host's models (none by default; without one, a summary the content filter keeps cutting off ends the turn with its failure), and whether subagents follow the compaction choice (off by default). Save writes the staged changes; Cancel and leaving the page drop them.
- **The restart reminder of an inner-compaction session counts the calls its source keeps standing** — with the mode on, the reminder's budget is the integral over the first calls of the context and the first call behind each seal, and a seal or a restart rebuilds it from them instead of adding to it. Calls since the last seal wait, so the budget no longer runs ahead of calls a seal has replaced. A session without the mode counts every call as before.
- **A handoff load shows the kept text from the Working Tree and records the read itself** — `/sw-load` and `/sw-continue` no longer run the host's `read` tool: they render the kept paths from the files on disk in the shape of its output, record each file shown as read by the session where the host maps its path and states its version, and hand the model a payload message and, when any kept text was shown, a second message with that text.
- **The package README shows the plugin** — in Chinese, with an English version linked from its top; screenshots of the dock, the SW Meter tab and the handoff loop, and the model and lineage diagrams, shipped in the package's `assets/` directory.
- **The SW Events tab monitors inner compaction** — it lists each seal attempt per summary request with call and slot drawers, the payback and cache-rebuild readings and growth warnings, and the handoff loads of the session; the call overview records what the carrier cache entry did for each summary request.
- **An opt-in pi-ai entry marks the end of the last carrier for the provider's prompt cache** — `@nomadop/session-watcher-dsh/pi-ai` is the Harness's `llm-pi-ai` plugin vendored with that one change, used only where a profile mounts it in place of the original, and it adds a cache point only where the route's own serializer already places them; the OpenAI Responses breakpoint has a switch of its own, off until saved on. The DSH page lists the routes, the positions and what it changes.
- **Settings switches and installs the carrier cache bundle** — the official companion bundle `@nomadop/session-watcher-dsh-carrier-cache` (first release 0.1.0, versioned on its own and bumped only when its patch, locale or icon change) holds the activation. For the owner of the host, a row in Settings → Session Watcher switches it on and off through the plugin manager, with the original adapter restored and checked on a failure, and where neither it nor a local `@local/sw-carrier-cache-web` bundle is installed the first switching on installs the official one after a confirmation, at the version of the bundle's own `package.json`, with no registry of its own and no package script approved.

### DSH plugin and Claude Code

- **A user's resource overrides survive a rebuild within their segment** — a rebuild of the session's reading, such as the one after a rewind, applies the last override set again when it lands in the segment where the set was applied.
- **A line move deletes the key it vacates** — when a file's lines move after a tool touched it, the resident ledger deletes the key the relocation vacates instead of keeping it at zero tokens.
- **The reminder interval is half the bill from a fresh start to the amber premium** — on an idealized static cycle the second reminder lap lands at that premium, and lap k at the amber position scaled by the square root of k/2; the interval was the whole bill before.
- **More models have a cache price ratio row** — the Fable 5.2 model shares the row of Fable 5.1, and the 6.1 and 6.2 Sol, Terra and Astra models share one row; an unmatched model still falls back to the default ratio.
- **The `sw-handoff` skill writes from the available conversation** — the summary and the turn notes record what the conversation states or shows, with choices and reasons only where they are stated, and the user-side section reads `(none)` where there is no such context; the Claude Code and DSH skills carry the same text.

---

## 0.10.2 (2026-11-05) — Handoffs load through /sw-load, on DSH 0.2.2-rc.1

### DSH plugin

- **`/sw-load [token]` loads a handoff from the Web composer** — the command delivers the handoff, which binds it to the session, records the load and renames the session after its next task, then reads the kept paths with the host's `read` tool. A token loads that handoff; a bare `/sw-load` that reaches the command loads the one handoff pending for the project, and with several pending it lists them with token, age and task preview and loads none. The model gets one harness-owned message holding the delivery's payload and the read results, plus a follow-up that names the paths skipped or not read to the end of their range; placing the summary in its lineage, invoking the kept skills and presenting the state for the user to confirm stay with the model. It runs only while the agent is idle.
- **`/sw-load` opens a handoff picker from the Web composer** — choosing `/sw-load` from the slash menu, or pressing Enter on a bare `/sw-load` with no attachment, opens a read-only popup over the handoffs the project still retains, undelivered ones first and then delivered ones, each newest first, with token, age and task; its search matches the token or the task text. Selecting a row replaces the draft with `/sw-load <token>` and loads nothing until you submit that line. A bare `/sw-load` that still reaches the command, such as a command claim submitted with no arguments, keeps the pending-handoff load above.
- **`/sw-continue` loads the handoff itself after its clear** — the command no longer has the model load the handoff through the `sw-load` skill: after the clear it delivers and reads the handoff as `/sw-load` does and hands the model the result. Its follow-up has the model resume the task in the same turn after a one-sentence note, where the follow-up of `/sw-load` has it present the loaded state and wait for confirmation. A clear whose load fails answers the reason and the token to load by hand.
- **The `sw-load` skill, the `load_handoff` tool and the start-up handoff notice leave the DSH plugin** — a DSH agent receives a handoff only through `/sw-load` and `/sw-continue`, typed in the Web composer, so on a path where a typed line is not claimed as a command, such as ACP, a headless run or an SDK, the model cannot load one for the user. The plugin ships the `sw-handoff` and `sw-explain` skills; the Claude Code skill, tool and hook are unchanged.
- **The system overhead floor no longer counts content the call carries and is already tracked** — the first step of an epoch with a positive context stock anchors `dead` as that stock less the content already tracked as resident per file, skill and tool, never below zero, while the session floor stays the whole stock. Content read before the epoch's first measured call thus enters the baseline once, as the files it came from, and does not also sit inside `dead`.
- **The DSH plugin needs DSH 0.2.2-rc.1 or later** — declared as `engines.dsh`, with the `@deepseek-ai/dsh-*` peer floors raised to match. On it `/sw-load` and `/sw-continue` read the kept files through the host's batch tool executor and stamp the load message with the model the next request will use, a pending selection included, and the `/session-watcher` channel and the events route register when Connection and a web server are both present.
- **The kept paths a load reads are measured as reads** — `/sw-load` and `/sw-continue` store the calls they ran and their results in the session as one message of the plugin's own kind, which the measurement reads back as tool calls, so the kept files land on their rows as the reads they are, as the model's own reads do. A load opens no turn and belongs to no step, and its tokens stay in the next step's usage. The message names its model by the catalog name, as the assistant messages do.
- **The 6.1 Sol and Terra models have a cache price ratio row of their own** — a model whose name matches is priced by that row, where an unmatched model falls back to the default ratio.
- **The `sw-handoff` skill runs on the skeleton's metadata and asks for the bucket data once** — after a successful `get_turn_skeleton` the run goes on with the returned metadata and the context it has, and a fact left unverified stays in the summary's Blockers / risks. `get_bucket_summary` is called once per handoff, after any runtime handoff action the user asked for, and the kept total is estimated from the returned `tokens`. The skill no longer tells the user the kept total and the paths left out before it prepares, nor notes that a light context may not need a handoff yet.

### Claude Code

- **The system overhead floor no longer counts content the call carries and is already tracked** — the first step of an epoch with a positive context stock anchors `dead` as that stock less the content already tracked as resident per file, skill and tool, never below zero, while the session floor stays the whole stock. Content read before the epoch's first measured call thus enters the baseline once, as the files it came from, and does not also sit inside `dead`.
- **The `sw-handoff` skill runs on the skeleton's metadata and asks for the bucket data once** — after a successful `get_turn_skeleton` the run goes on with the returned metadata and the context it has, and a fact left unverified stays in the summary's Blockers / risks. `get_bucket_summary` is called once per handoff, after any runtime handoff action the user asked for, and the kept total is estimated from the returned `tokens`. The skill no longer tells the user the kept total and the paths left out before it prepares, nor notes that a light context may not need a handoff yet.

---

## 0.10.1 (2026-10-29) — Lineage headlines within a budget, and the SW Meter tab

### DSH plugin

- **The tab is labelled SW Meter** — DSH 0.2.1-rc.3's view strip cuts a tab label to a fixed width, which turned "Session Watcher" into "Session Wat…". The composer dock's panel keeps the name Session Watcher, and the `sw-explain` skill points at the tab by its new label.
- **`/sw-continue` is checked against DSH 0.2.1-rc.3** — the tests that run the plugin on real DSH packages now run on rc.3, whose session loader checks the compaction lifecycle when a stored session opens and no longer when an event is appended. The peer range stays at `>=0.2.0-rc.1`.
- **The DSH page says what switching on Session search does beside the `tool-session-query` row** — the row and Session search's own copy of that package register the same prompt section, so the one that loads second fails to activate and the other keeps serving `session_event_read`.
- **A handoff load carries the newest lineage headlines within a budget, and `lineage_headlines` reads the rest** — the older sessions that the budget leaves out are collapsed into runs marked `omitted`, labelled by their first and last session, ahead of the newest sessions' headlines, so the `lineage` field no longer grows with every lineage member. The new `lineage_headlines` tool takes the positions of a run's label as `k` (`S2-S5` is `2-5`) and answers the complete headlines of those sessions; a position the lineage lacks fails the whole call. A session inside a run stays addressable by `turn_page` as `S{k}`.

### Claude Code

- **A handoff load carries the newest lineage headlines within a budget, and `lineage_headlines` reads the rest** — the older sessions that the budget leaves out are collapsed into runs marked `omitted`, labelled by their first and last session, ahead of the newest sessions' headlines, so the `lineage` field no longer grows with every lineage member. The new `lineage_headlines` tool takes the positions of a run's label as `k` (`S2-S5` is `2-5`) and answers the complete headlines of those sessions; a position the lineage lacks fails the whole call. A session inside a run stays addressable by `turn_page` as `S{k}`.

---

## 0.10.0 (2026-10-27) — Attribution by the working tree and /sw-continue

### DSH plugin

- **A tool call's text is attributed to files by matching it against the files on disk, not by the tool that made the call** — `cat`, `sed -n`, a heredoc, `grep`, a JSON-wrapped MCP read and any other tool that prints or writes file lines now land on the file they came from, keyed by the file's own line numbers, so every way of reading one file feeds one bucket row. A call's reads and edits are counted from the direction of its text: file lines in the result count a read, file lines in the input (a Write's content, a heredoc body, an edit's new text) an edit. What holds no file line stays in the call's residual group, which now also takes the line breaks, wrappers and shell text around the lines the call attributed; a listing of files (`ls`, `find`) and a path that names no readable file attribute nothing. A file reached through two spellings that are not one path, such as a symlinked package or a differently cased path on a case-insensitive file system, keeps two rows.
- **An edit that changes a file's line count updates its bucket row** — the lines already counted move to where the file now holds them.
- **A rebuild reproduces the path buckets recorded live** — each call's attribution is stored with the session when the call is first observed, and a restart, a reconnect or a rewind replays it instead of reading the files again, so the buckets match what they were even if the files changed in between. A call with no stored attribution, from a session recorded by an earlier version or from a stretch the watcher did not see, is matched against the files as they are at that moment. The store gains one table, which older binaries ignore.
- **`turn_search` takes the text of every tool call** — a file read matches too, so the fixed output budget fills earlier.
- **Archived path events carry the call's tool name and the resource key** — `tool_type` is the name of the tool that made the call, and `raw_path` holds the same value as `path`.
- **A handoff load titles the session it resumes** — each time `load_handoff` delivers a handoff, the loading session is renamed after the handoff's next task as stored, on one line and cut to the title service's length limit, over whatever title it held, one the user set by hand included. The rename pins the title, so later prompts no longer retitle the session. A handoff with no next task leaves the title alone, a host with no title service titles nothing, and a rename that fails writes a line to stderr without failing the load.
- **`/sw-continue` clears the session and resumes from its last handoff** — the command shadows the session's history behind a checkpoint that opens a new epoch, then has the model load the session's newest handoff through the `sw-load` skill, so a handoff no longer costs a new session. It takes no arguments and refuses, leaving the session untouched, when the session has prepared no handoff, when its newest handoff was prepared before the latest context reset, or while the agent is busy. It is registered only where the host provides the command and token-meter services.
- **A continued session reads as one lineage member per epoch** — a session that loads its own handoff is a member of the lineage once for each of its handoffs the lineage passes through, and each member has its own label, headline, page block and History drawer section, so the task an earlier hand-over assigned stays readable and `turn_page` can start a page at the end of any epoch. The ancestry that started the session stays, whatever the number of `/sw-continue` runs.

### Claude Code

- **A tool call's text is attributed to files by matching it against the files on disk, not by the tool that made the call** — `cat`, `sed -n`, a heredoc, `grep`, a JSON-wrapped MCP read and any other tool that prints or writes file lines now land on the file they came from, keyed by the file's own line numbers, so every way of reading one file feeds one bucket row. A call's reads and edits are counted from the direction of its text: file lines in the result count a read, file lines in the input (a Write's content, a heredoc body, an edit's new text) an edit. What holds no file line stays in the call's residual group, which now also takes the line breaks, wrappers and shell text around the lines the call attributed; a listing of files (`ls`, `find`) and a path that names no readable file attribute nothing. A file reached through two spellings that are not one path, such as a symlinked package or a differently cased path on a case-insensitive file system, keeps two rows.
- **An edit that changes a file's line count updates its bucket row** — the lines already counted move to where the file now holds them.
- **A rebuild reproduces the path buckets recorded live** — each call's attribution is stored with the session when the call is first observed, and a restart, a reconnect or a rewind replays it instead of reading the files again, so the buckets match what they were even if the files changed in between. A call with no stored attribution, from a session recorded by an earlier version or from a stretch the watcher did not see, is matched against the files as they are at that moment. The store gains one table, which older binaries ignore.
- **`turn_search` takes the text of every tool call** — a file read matches too, so the fixed output budget fills earlier.
- **Archived path events carry the call's tool name and the resource key** — `tool_type` is the name of the tool that made the call, and `raw_path` holds the same value as `path`.
- **A lineage session shows the turns up to the handoff it produced** — the history pages, searches, locates and the History drawer hold a lineage entry's turns only through the preparation of the handoff that entry stands for.

---

## 0.9.1 (2026-10-10) — The status reading and the handoff patch

### DSH plugin

- **`prepare_handoff` patches an undelivered handoff** — given the `load_token` of an undelivered handoff it changes only the parameters it is passed, and the others keep their stored values. A new handoff must pass `summary` and `paths_to_keep`; a call missing either gets an error naming the recovery action. Revising no longer clears an omitted `next_task` or `skills_to_keep`; pass `""` or `[]` to clear.
- **`watcher_status` reads a session's current reading** — it takes an optional `sessionId` naming any session the host has run or persisted, the calling session by default, and replies `{ running: true, sessionId, reading }`. `reading` carries the lamp, the wallet clock's phase, `br`, `u`, `gEma`, `L`, `B`, the model and the alert, the quantities the statusline shows; while the session is still measuring, `reliable` is false and `lamp`, `phase`, `br`, `u`, `gEma` and `alert` are null, with `model`, `L` and `B` still reported. A settled session is rebuilt first, as the tab does, and a session the host has neither running nor persisted is a tool error.

### Claude Code

- **`prepare_handoff` patches an undelivered handoff** — given the `load_token` of an undelivered handoff it changes only the parameters it is passed, and the others keep their stored values. A new handoff must pass `summary` and `paths_to_keep`; a call missing either gets an error naming the recovery action. Revising no longer clears an omitted `next_task` or `skills_to_keep`; pass `""` or `[]` to clear.
- **`watcher_status` carries the session's current reading** — the reply is `{ running: true, url, sessionId, reading }`, `sessionId` being the session the watcher currently follows and `reading` the same quantities the DSH reply carries.
- **`watcher_status`, `get_bucket_summary`, `prepare_handoff` and `load_handoff` lose their `sessionId` parameter** — a caller still sending it gets its own session's answer as before, the undeclared key being dropped.
- **The probe's `mcp` event no longer carries `session_id_arg`.**

---

## 0.9.0 (2026-10-07) — Session Watcher for DSH

### DSH plugin

- **`@nomadop/session-watcher-dsh` brings Session Watcher to DeepSeek Harness** — `dsh plugin --profile <name> add @nomadop/session-watcher-dsh` loads it into a DSH profile. It keeps one watcher per session, subagent sessions included, reads each session from the host's event log, and shares its store under `~/.session-watcher` with the Claude Code plugin.
- **The Session Watcher tab** — a view in the conversation view strip mounts the dashboard's elements for that session: the hero chart, the depth bar, the cycle and reminder bars, the history chart and drawer, the bucket panel and the pricing chip. It is refreshed by the host's change signal and pulls its readings over the plugin's `/session-watcher` RPC channel. A badge in its top row names the signal stream's state while that is not live, and otherwise the state of a read that is not live — being read, not observed, failed or unreachable — while the elements stay mounted without a reading. The tab follows the host's chat column width and paints a light palette under a light host theme. Its texts, and the dock's, come in English and Simplified Chinese and follow the host's locale.
- **The composer dock** — a pill below the composer shows a lamp ring (the alert clock's progress as its arc, the lamp's zone at its core) with the bill premium, an arrow for the arm and a corner badge counting the alert clock's laps, or one short word while the lamp has no reading; clicking it opens the position, the context stock, the alert clock and the latest alert. It reads the same readings as the tab.
- **A session is read on demand** — a settled session, or one from before a host restart, has its watcher built the first time the tab or the dock asks for it, so it reads there like a running one; a session the host has not persisted answers as not observed.
- **The tools** — the Claude Code MCP tool set minus `rotate_session`, each answering for the calling agent's own session. `watcher_status` carries no URL; the readings are in the tab and the dock.
- **The skills** — `sw-handoff`, `sw-load` and `sw-explain` ship with the package and are registered with the host.
- **Handoff across sessions** — an agent that starts or resumes receives a message listing the pending handoffs other sessions prepared for its project, the same text the Claude Code SessionStart hook shows. Turn addresses name a session and an event `seq`, and the turn tools point at `session_event_read` to read one in full.
- **The Turn Notes are written under the system temp directory** — DSH's `workspace-write` sandbox admits it, so the agent's write of the notes file asks for no approval.
- **`session-watcher replay` plays back a DSH session log** — a `session.v4.jsonl.zstd` or a plaintext `session.v4.jsonl` from the host's session store, on the dashboard it plays a Claude Code transcript on.
- **A DSH model call is measured under its catalog name** — the host resolves each call's provider and model id through the `llm` service and measures the call under the catalog `name` of that pair, under the id where none resolves. A pricing override saved under a model id has to be saved again under the name to apply to a DSH session, and a catalog name without the model family in it prices under the defaults where its id would have matched a row.

### Claude Code

- **A cache miss is a cache-read collapse alone** — a step is a miss when its cache read falls below a fixed fraction of the previous step's L, whether or not the total stock held, and a miss measures its L from the total stock. A step whose read collapsed while the stock also fell used to count as no miss and measure L from the collapsed read, so for the sessions that have one, that step's L and the position ratio built on it change, and with them the fitted reference, the landmarks and the bill progress.
- **A tool result written ahead of its call is held and charged when the call arrives** — the transcript does not order a result after its call, and a result that found no call before it charged nothing. A tool call id names one call for the epoch: it is charged once, at its first result, whether that result is written before or after the call, a revision of the call that follows its result arms nothing, and an empty id names no call. A file read whose result was written ahead of its call reaches its file's total, and B, g and the bucket panel follow for the sessions that have one.
- **`start_watcher` and `stop_watcher` are retired** — the dashboard server runs inside the MCP process for the life of the session, so `start_watcher` only reported its URL and `stop_watcher` answered that nothing was stopped; `watcher_status` reports whether the watcher is running and its URL.
- **`load_handoff` declares that it writes** — a delivery binds the handoff to the loading session and records the load, so the tool is annotated as not read-only and its description no longer says it is a pure read.
- **The history chart's threshold line follows the group the hero shows** — while a bucket selection is being previewed, the line is the preview's only when the hero shows the preview group, and selecting the default group on the hero or the depth bar moves the line back with it.
- **A failed rotation answers with JSON** — `POST /api/rotate` answers status 500 with `{"error":"internal"}` where Express's HTML error page came back, and writes the cause of a failed candidate source to stderr whatever `SW_DEBUG` says.
- **The replayed ledger's cycle count is reported** — `/api/status?debug=1` during a playback carries the playback ledger's bill cycle count as `cycleCountInSegment`, where it carried zero.
- **An application diagnostic reaches stderr once per code without `SW_DEBUG`** — the first occurrence of each code in an owner, from a live frame, the terminal close, the ratio refresh or a reconstruction sweep, is written; its repeats wait for `SW_DEBUG`.
- **`sw-load` reads a kept path without a line range from its opening** — an entry carrying neither `lines` nor resolved symbols loads the opening of its file and places the symbols it names with `grep -n`, where it read the whole file; the load summary reports where those symbols sit.
- **`turn_search` names tokens seen verbatim as the way to retry a miss** — when no transcript holds the literal, its reply tells the agent to search a shorter fragment or a token seen verbatim, an id, a path or a commit hash, or to call `turn_locate`.
- **The `prepare_handoff` reply no longer names `/clear`** — its instruction, like the skills' text, describes the context reset the host offers.
- **The bucket payload gains `residual.tool`** — `/api/buckets` carries the key, always empty under Claude Code.
- **`get_bucket_summary` answers the handoff decision's view of the buckets** — each file or skill row carries its path or name, token size, read and edit counts, default selection with its reason where one applies, the user's override and its active symbols, beside the session id, the segment and `br`; the per-touch history, spend ratios, totals, residual groups and the other metrics the dashboard panels render stay on `/api/buckets`, and sizes are whole tokens.
- **A model id is matched against the calibrated tokenizer rows by pattern** — an id the old bare-prefix test missed, for example one with a vendor prefix or different letter case, now has its file and tool token sizes estimated with the characters-per-token ratio of the tokenizer it names, rather than the conservative default.
- **A handoff load cut off by shutdown fails** — when the store closes while the load waits on symbol resolution, the reply takes the route's error path instead of a successful reply carrying `turn_page_error`.
- **The skills and the `watcher_status`, `get_bucket_summary`, `prepare_handoff` and `submit_turn_notes` tool descriptions are reworded** so they hold for both hosts, and `sw-handoff` and `sw-load` no longer fall back to the dashboard's HTTP routes with `curl` when the tools are unavailable.
- **The `session-watcher demo` page's depth bar aligns to the hero chart** — it spans the hero chart's plot area, as it does on the dashboard.
- **The status payload carries the lamp's zone** — `/api/status` and the `POST /api/user-overrides` reply carry `lamp`, the statusline lamp's zone, null while measuring.
- **A segment closed at shutdown with no live update since its last rebuild archives as a replay** — the rebuild at startup, or the one after a rewind the live poll found; the segment is recorded as `cc-replay` and stamped with its last measured step's time, where it was recorded as `cc-live` and stamped at shutdown.
- **Pricing during a playback follows the playback** — while a transcript plays back, `/api/pricing`, the pricing chip and a price saved or cleared there use the playback's epoch model, and a `--ratio` given on the command line, or a price saved or cleared during the playback, prices the playback's readings. Starting or stopping a playback re-applies the saved price to the live session, so a price saved or cleared during a playback under the live session's own model reaches it when the playback stops.
- **`session-watcher replay`'s wording covers both hosts** — the help line names a DSH session log beside a Claude Code transcript, the extension warning accepts `.jsonl`, `.jsonl.gz` and `.zstd`, and the no-usage error no longer says that only Claude Code transcripts are supported.
- **The hero chart's axis title and red-zone gutter label follow the theme** — they read the theme's `--txt-dim` and `--coral` where they read two variables no theme defines and painted fixed fallback colours.

Every other Claude Code output is unchanged.

---

## 0.8.0 (2026-09-25) — Causal position and the wallet clock

### Measurement

- **Position is read from the path the session travelled** — `u` accumulates each settled interval's share of a restart cycle at that interval's baseline and realized mean growth, so it only moves forward: loading more files changes how fast it advances from then on, not the distance already covered. `pp`, `mf` and bp are read at that position rather than from a snapshot of the current L and B.
- **Landmarks come from a reference skeleton fitted over the path** — `rateLamp.reference` relates the position ratio to `u` across the segment's stamped points, and the sweet spot, both amber boundaries and the red boundary are read off it, so they move together as the fit sharpens. `xSweet` is that skeleton at `u = 1`; `dhat` stays as a diagnostic that nothing in the lamp, verdict or reminder reads.
- **The arm is decided by `u`** — the lamp whitens on the left arm below the mirrored amber boundary and turns amber or red on the right arm only.

### Reminder

- **The restart reminder runs on the wallet clock** — the reminder bar fills with each call's rent increment over an interval set by that interval's exchange fraction, and the call that fills it raises a reminder stamped with the lap count reached. It reads accumulated rent alone, so no change of position, baseline or file selection can move or retract it. The threshold gate on bp, its dwell and the deep-water predicate are gone.

### Dashboard and statusline

- **Position preview** — `POST /api/preview` re-folds the session's history under a candidate include/exclude selection and returns the candidate path, landmarks and premium without applying anything; a transcript replay refuses it. The bucket panel previews a selection through it before applying.
- **The statusline carries the reminder bar as its only meter**, a bar and a percentage, with a reminder on a second line; the `n/N` backstop count is gone. The lamp arms by `u`.
- **The depth bar and the history chart** take their landmarks and threshold lines from the server and the same projection the hero draws on, and the hero names the premium axis on every frame, idle frames included.
- **The demo replays a current session** — `public/snapshots.json` is baked through Transcript Playback from the same routes the dashboard reads, so the demo shows the status shape this release serves.

### Attribution

- **A parallel batch's results are accepted with their calls** — a tool result that is a sibling leaf of the chain is admitted because its call is on the chain, so the file it read reaches its bucket instead of the residual, and a result admitted this way opens no epoch.
- **A Bash residual is named after its command**, not after the separator behind it.

### Pricing

- **Opus 5.5 has its own C ratio row.**

### Removed

- **`burnRate`** — absent from status together with the rent rate it carried; the rate wall `wallP` is now defined as the position where one more call's avoidable rent equals a complete rebuild.
- **The deep-water gate state** — the ledger no longer carries the dwell counters, and a ledger written by an earlier version is rebuilt from the transcript.

---

## 0.7.1 (2026-09-21) — Harness projection decoupling and Bash read attribution

### Architecture

- **The harness is now the only Claude-Code-aware layer** — transcript rows, content blocks, byte cursors and branch topology stop at a source driver that emits normalized observations. Measurement, dialogue history, turn records and handoff read those observations and carry no transcript format, row shape or native tool name, so a second agent needs a harness rather than a fork.
- **The measurement engine is portable** — it owns calls, epochs, turns, resident content, resource overrides and segment closure, and reaches no filesystem, store, HTTP or native tool name.

### Measurement

- **An epoch opens only for a root that has a call behind it** — a root carrying no measured call no longer starts a segment, and a row's call is read per row, so the root that carries the first one is the root that opens.
- **Residual candidates are credited with the stock growth of their own interval** — the residual total now follows the stock channel instead of drifting from it, so the bucket panel's unattributed remainder reflects the growth that actually arrived while those candidates were pending.

### Attribution

- **A Bash read is attributed to the file it names** — `cat`, `head`, numbered `grep` and the `sed -n` range shapes become path effects when the read is the whole command, with `cd`/`echo`/function preambles stripped first and a multi-segment `sed` spec keyed from its own segments. Reads that used to land in the residual bucket now appear against their files in B and the bucket panel.
- **A compound Bash read chain becomes one effect per locatable block** — a `&&`/`;` chain of reads credits each file it names instead of the whole chain going to residual, refusing the chain when a mid-chain read fails or a directory change is unreadable.

### Pricing

- **The C ratio is keyed by the prompt-cache lifetime the host declares** — where a provider prices cache lifetimes apart, the write-to-read ratio follows the declared lifetime rather than one constant, so the sweet spot and bp reflect what the session is actually billed.

### Handoff

- **A load carries the lineage behind it** — `load_handoff` now returns one headline per session in the lineage alongside the turn page, so a successor sees the chain of sessions it inherits rather than only the most recent summary.
- **A turn page boundary may name a lineage session** — a page can start at a session boundary instead of a turn, which is what a lineage with a session carrying no turn of its own requires.

### Changed

- **Segment boundaries come from transcript topology alone** — a drop in reported token totals no longer starts one, however steep. The absolute dust allowance that survives is the miss classifier's stock-preservation tolerance and nothing else.
- **A sidechain row is dropped before interpretation** — it yields no evidence of any kind, so it no longer contributes path attribution either, and its identifiers never reach topology.
- **Model-dependent reads follow the epoch's first measured call**, not the most recent one; a new epoch clears the binding for the next call to fix. A tool result that arrives late is priced by the policy in force when its call was issued.
- **Path spend counts tool effects only** — text and thinking emitted between tools is no longer attributed to a path.
- **An error the system cannot classify as an unreadable or malformed source is fatal to the owner** — it reports, releases what it holds without archiving the open segment, and exits nonzero, instead of dropping the offending entry and continuing with silently incomplete state. The transcript is untouched, so a fresh owner rebuilds from it.
- **A turn boundary survives a context reset** — a user turn already announced still opens its turn on the far side.
- **Rotation and shutdown settle the rate lamp** — a successful rotation reanchors the new session's ledger before any later call, and normal shutdown flushes pending billing progress before the store closes. Neither integrates restored samples.

### Fixed

- **A rewind stops observing the branch it left behind** — the live root is the one whose subtree holds the newest write, and acceptance stops there. Previously the abandoned branch stayed observed: its usage rows folded into phantom steps and the active leaf could resolve from a branch the conversation no longer reaches.
- **A root readmitted by a later write reports a stale branch** — a root rejected on the advance that carried its row is no longer silently readmitted with no advance left to open its boundary, which had let the snapshot and incremental paths disagree about an epoch boundary and could carry `dead`/B across a real reset.

### Removed

- **History Bookmarks** — the routes (`PUT /api/bookmark`, `/api/bookmark/detail`, `/api/bookmark/messages`) now return 404, store CRUD is gone, and a fresh store no longer creates the table. This supersedes 0.7.0's note that the routes behind the retired MCP tool remained callable.
- **`ctpOvershootRatio`** — absent from status, bucket data and archived profile snapshots.
- **`foldErrors`** — absent from status, together with the per-entry recovery path that produced it.

---

## 0.7.0 (2026-09-06) — Turn history

### Handoff

- **A handoff carries its turns** — `load_handoff` now returns a page of the recent turns behind the summary, each excerpt addressed by the transcript row it came from, so a successor can read the full row instead of trusting a truncated quote.
- **Turn records** — `get_turn_skeleton` renders the capture epoch one block per turn and `submit_turn_notes` takes the producing session's notes back through the slots it defines. Records persist with their own search index and retire with the handoff that keeps them alive.

### Reading the history

- **`turn_page`** — page a loaded handoff's lineage, newest first
- **`turn_search`** — find a literal that occurs verbatim in the transcripts behind it
- **`turn_locate`** — find candidate turn ranges when the remembered wording is uncertain

  All three resolve their own lineage from the handoff delivered into the calling session, so none takes a lineage identifier; a session that has loaded nothing is told so rather than offered a guess.

### Dashboard

- **History drawer** — a read-only drawer on the history chart: one collapsible section per session in the lineage with the wayfinder headline it shows in place of its rows, the stored user text and note for each turn, and client-side substring search. One snapshot per open, no write path.

### Fixes

- **Segment boundaries no longer fire on a small stock dip** — with no new root UUID in the topology, a reset now requires `totalStock` to fall past a floor relative to the stock it judges (`SEGMENT_DROP_FRACTION`) rather than past a fixed absolute one. A reset replaces the whole conversation prefix, so a shallow dip is not one. The fallback reads that single quantity and nothing else.
- **A failed segment archive no longer stops the fold** — store resolution moved inside the guarded block, so an archival failure degrades to "the segment still rotates, the sweep retries" instead of propagating out through `foldCall` and ending measurement for the session.

### Removed

- **`get_bookmark_detail`** — the MCP tool is retired. The REST routes behind it (`/api/bookmark/detail`, `/api/bookmark/messages`, `PUT /api/bookmark`) remain callable.

---

## 0.6.0 (2026-07-28) — Post-v3 feature release

### Measurement

- **Holt double-exponential smoothing** for g — 14.5% lower tracking error, 1.2 frames faster regime response (428-session corpus validated). Replaces raw EMA; no threshold recalibration needed.
- **B-L phase lag carry** — deferred settlement handles read-time B overshoot without distorting position metrics.

### Adapters & Coverage

- **Serena adapter** — 8 tool adapters (find_symbol, get_symbols_overview, find_referencing_symbols, read_memory + replace_content, replace_symbol_body, insert_before/after_symbol). Closes 31% measurement blind spot for symbol-aware editing.
- **Symbol outline** — tree-sitter extraction (JS/TS/Python) + markdown heading fast-path. Integrated into bucket data and handoff symbolRanges for precise carry-set selection.

### Handoff & Context

- **Bookmark index** — MMR-selected representative assistant turns + user intent extraction from transcript. Gives the next session "what were we discussing" context beyond file fragments.
- **bDefault override** — Apply/Reset in the bucket panel lets you adjust the position basis in real time. Sibling inference propagates decisions to new paths. Full metric chain (x/dhat/br/statusline) follows immediately.

### Documentation

- **Wiki site** — build-pages pipeline generates GitHub Pages docs: Concepts, Cookbook, How It Works, Guarantees. Machine-readable `llms-preamble.md` for LLM onboarding.

### Fixes

- Statusline `b` now shows bDefault (position basis) instead of B_full
- Empty session dashboard shows skeleton/placeholder states instead of "—" grid
- Windows path tree collapse fixed — canonicalizePath outputs posix separators

---

## 0.5.4 (2026-07-23) — Initial public Show HN release

### Highlights

- Replay an anonymized built-in Claude Code session
- Replay a local Claude Code JSONL transcript
- Live context-cost dashboard and statusline
- User-controlled context buckets
- Handoff package and reload workflow
- Local per-step and path-event telemetry groundwork

### Fixes

- Fix `isMain` detection via `realpathSync` for `npx` symlink resolution
- Fix WAL warnings on `:memory:` databases
- Dedup identical message IDs in replay indexing (Claude retries)
- Switch `demo` command to static snapshots (no fixture needed)
- Expand read buffer for long-line tolerance (512→8192)

### Current boundaries

- Claude Code transcripts only
- Restart and bucket decisions remain human-controlled
- No D/C or automated carry-set optimizer
- No transcript or telemetry upload

---

## 0.5.0 (2026-07-23)

### Plugin

- npm package `@nomadop/session-watcher` with `npx session-watcher` CLI
- MCP plugin with `SessionStart` hook auto-launch
- Demo command with built-in anonymized transcript
- Replay command for local JSONL transcripts
- GitHub Pages landing page with hosted static demo

### Core

- ALPHA_EMA tuned to 0.12 (effective window ~8 turns) via corpus sweep
- Handoff telemetry: carry-staleness tracking, loader versioning
- Context bucket tree: per-path B_rebuild attribution
- BR_default / BR_selected comparison for bucket decisions

---

## 0.4.0 (2026-07-19)

### V3 Measurement Rewrite

- **Continuous-B measurement**: real-time token budget tracking via per-path B_rebuild map, replacing latch/baseline/metrics pipeline
- **g EMA backpressure**: exponential moving average of growth rate replaces discrete stock-step calibration
- **Six built-in tool adapters**: file-read detection, MCP display-name extraction, command redaction
- **Segment detection via topology signal**: null-parent root on active path replaces heuristic stock-drop
- **Compact-fork replay**: `replayActivePath()` folds each subtree into separate segments for history paging

### Dashboard & UI

- **Bucket panel**: interactive 3-group tree (skills / paths / tools) with donut, overlay preview, compact-instruction generator
- **Dual-bar rent meter**: cycle + depth replaces single odometer
- **U-curve dual landmarks**: two curve groups with ghost-linkage activation toggle
- **History chart**: hover linkage, threshold line from bucket preview, Y-axis ratchet, segment-local mapping

### Notification & Status

- **Amber-baseline backstop**: replaces dwTurn; n/N progress in statusline
- **Rate-lamp per-call depth meter**: removes turn-boundary settle delay
- **Dwell-time notify gate**: conditions gate on API call count not cycle ticks
- **Retire Stop hook**: warn.js removed, condition-cleared stop events handled via statusline

### Robustness

- **gitignore-aware B_default**: annotation drives position basis (x/dhat/br)
- **Pure-reread detection + churn tiers**: per-path totalSpent/churn tracking
- **Miss detection on prevL**: replaces prevB-based detection (directly observed)
- **Same-path reasoning attribution**: display-only, degradable

### Specs & Design

- **Post-v3 handoff design**: segment-level archival, dual-path (live/replay), semantic token generation, FTS5 search, GC replay

## 0.3.0 (2026-07-13)

### Plugin Release

- **Plugin packaging**: marketplace manifest + esbuild bundle — installable via `claude plugin marketplace add nomadop/session-watcher` + `claude plugin install session-watcher@session-watcher`
- **Active-leaf-only filtering (M9+H2)**: fold output contains only records from the active branch path; abandoned fork/rewind branches are excluded
- **UTF-8 safety (H3)**: `StringDecoder` prevents multi-byte codepoint corruption across read boundaries
- **TTL eviction (RV-C8)**: `_ledgers` Map bounded with 7-day TTL
- **deepWaterDisplay parity guard (V22-D6)**: golden test prevents lib/public copy drift

### Internal

- Two-phase poll processing (parse batch → determine active leaf → fold)
- Unified `resetFoldState` helper for rotation/fork/rewind
- Ancestor-based fork detection (prevents false replay on linear append)
- Head-cap optimization for `"uuid"` check on large lines
- Cycle guards in `isAncestorOf`, `resolveActivePath`, `detectActiveLeaf`

## 0.2.0 (2026-07-11)

Rate-lamp billing system, statusline unified refactor, dashboard v2.

## 0.1.0 (2026-07-02)

Initial implementation: fold engine, baseline detection, MCP tools, dashboard.
