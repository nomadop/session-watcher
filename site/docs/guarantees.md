# Guarantees

Stable externally-observable behavior of the measurement system. Implementation may change; these guarantees hold across versions.

---

## Input Contract

The measurement system requires a stream of structured events. The implementation consumes Claude Code JSONL transcripts and DeepSeek Harness session event logs; the input schema below describes the logical contract both fulfill and any further adapter would.

**Usage snapshot:** Each API interaction produces a snapshot containing:

- A token breakdown with at minimum: input, output, cache-read, and cache-write counts (additional categories such as reasoning may be present depending on the provider)
- An optional primary key (for dedup); when absent, a fallback key may be used; when both are absent the snapshot is treated as unique
- An optional sidechain flag (marks sub-agent or parallel work that should not count toward main-context measurement)
- A timestamp and model identifier

**Context-reset signal:** A structural indicator that the context window has been cleared or compacted. It comes from transcript topology alone — a drop in reported token totals is not one, however steep. The measurement system uses it to trigger segment boundaries.

**Tool-event stream:** Each tool call's input and result text. To compute per-path token contributions to B, the system reads the files the call names and matches the call's text against their lines, whichever tool or command printed or wrote them. A line that matches counts toward its file, at the line where the file holds it; every other character, and the text of a file that is missing, unreadable or binary, counts toward the residual.

---

## Measurement Invariants

Given correct input, the measurement layer guarantees:

**Folding:** When multiple snapshots share the same primary key, only the revision with the highest total token count is retained. Earlier or partial revisions are silently replaced. A fold revision never triggers a segment boundary.

**Segment isolation:** On context-reset, the accumulated cost state resets: B rebuilds from zero, g returns to floor, the deferred ledger clears, the model a segment's reads resolve against is cleared for the next call to fix, and the rate lamp starts a fresh billing cycle. What survives is the turn count and an unconsumed turn boundary, so a user turn already announced still opens its turn on the far side of the reset. Cross-segment history is preserved for visualization but does not contaminate current measurements.

**Token-at-Ingestion:** Per-path token estimates are computed once at write time using a model-specific conversion ratio. Values are never retroactively recomputed — changes in calibration or file content only affect future observations.

**Settlement:** When B grows faster than L (cache-creation credited before cache-read materializes), the surplus is banked in a deferred ledger as credit L has yet to confirm, and retires as L catches up. Any balance un-retired at segment end is treated as estimation error and corrected out of the path totals.

**Sidechain exclusion:** A row marked as sidechain is a self-contained sub-agent context and is dropped before interpretation, so it yields no evidence of any kind: it contributes to L, g, segmentation triggers, turn counting and path attribution alike not at all, and its identifiers never reach topology.

---

## Output Semantics

The system publishes a status snapshot after each measurement cycle. Consumers can rely on:

**Position constraint:** The public field `B` never exceeds `totalStock`. This cap is a transient display guard during cache-creation lag; it self-releases once the provider's cache catches up. Internal decision math uses B_default (the filtered subset) as its position basis.

**Baseline validity gate:** The system requires a positive position basis (B_default) AND `cRatio > 0` to produce meaningful cost metrics. When either condition fails:

- `x` = 1 (fallback, not null)
- `u`, `pp`, `mf`, `br`, `dhat`, `xSweet` = null, and the reference skeleton is absent, which withdraws every position landmark with it
- `g` returns at least the floor value (independent of baseline)
- Lamp state reports `no_transcript` or `insufficient_data`

The system overhead floor is anchored by the first usage snapshot with a positive context stock, as that stock less the content already tracked as resident per file, skill and tool, never below zero, and is part of B_default. B_default is therefore positive from that snapshot on without any file operation, except when the whole stock was already tracked as resident and the scores count none of it.

**Left-arm silence:** Which arm the session is on is decided by normalized position, never by the position ratio against xSweet. Before the sweet spot the lamp shows white until the position reaches the mirror image of the amber boundary and green from there on; the warning and critical zones are right-arm states only, so a session that has not reached the sweet spot is never coloured as "overstaying."

**Restart reminder:** The reminder is raised by the rent ledger and by nothing else. Each measured call adds its rent increment to a wallet phase scaled by the reminder interval, and a call whose increment carries that phase across a lap boundary raises a reminder stamped with the lap count reached and wraps the phase, so a call that crosses several boundaries is announced by that stamp rather than by a reminder per lap. Rent already accumulated is settled: a revaluation — by a baseline change, a change of resource scores, or a price change — withdraws no reminder already raised and rewinds no phase already advanced. While the resource calibration is on (Automatic handoff counts as turning it on), revaluing calls the reminder has already counted, by a change of resource scores or of the pricing override, can speed up or slow down the phase from then on. The phase does not run backward and no reminder already raised changes. Turning the calibration off stops new adjustments, not one already recorded.

**Rate-lamp integration:** One rent increment per measured call, formed by trapezoidal accumulation across the call's interval, feeds two counters: a bill cycle, which is display only and triggers nothing, and the wallet phase, whose lap boundary is what raises the reminder. Reminders therefore follow accumulated cost rather than an instantaneous bp spike. The reminder interval adapts to mf — higher stakes shorten it; lower stakes lengthen it.

---

## Persistence Boundary

**Segment profiles:** On each segment boundary and at shutdown, a summary profile is archived to persistent storage. This includes exit metrics (B, L peak, g, br, mf, turns, duration) — enough to reconstruct cross-segment trends.

**Per-call time series:** The full call-by-call history lives only in process memory. On resume, the system reconstructs it by re-reading the transcript from byte zero — the same interpretation the live path applies, with each call's file attribution taken from the record stored when the call was first observed, so the rebuilt series is the one live observation produced. A call with no stored record is matched against the files as they are at that moment. If the transcript file is lost, per-call history is unrecoverable; only the archived segment profiles remain.

**Attribution records:** For each tool call observed live, the files and line numbers its text was attributed to are stored with the session, together with each line's character count and a hash of it, and the name of the tool or command that made the call (for a shell command, also its main argument), but no file content; they are deleted with the session.

**Resource scores:** The tiers you score files and skills at are stored with the session while its context epoch is the open one, so a restart, reopening the session or switching back to it restores them, for the resources the epoch still holds, once its transcript is read again. A write the database cannot take is refused and leaves the tiers and readings as they were; a read it cannot answer leaves the session at the default tiers. A new context epoch, a new session or a fork starts without them, and they are deleted with the session when it ages out. Transcript playback, the standalone dashboard and the telemetry backfill neither keep nor restore them.

**Rate-lamp ledger:** The billing ledger is persisted independently via periodic checkpoints. An unclean exit may lose recent state. On restart, the system loads the last valid checkpoint; if none is usable, it starts a fresh ledger.

---

## Claude Code Sessions

The Claude Code plugin registers no command hook. Its Mod starts a watcher process for the session and draws the statusline.

**Session switches:** After `/clear`, an in-process `/resume` or any other session load, the Mod switches its watcher to the session Claude Code then reports.

**Handoff discovery:** A session start announces no handoff. `/sw-load <token>` loads one by its token. Without a token, `/sw-load` lists the project's handoffs for you to pick from.

**Bounded best-effort:** A request to the watcher that gets no answer in time is treated as unknown: the session goes on, a call the watcher cannot judge passes, and the request is not sent again.

---

## MCP Tools

Stable commands exposed to the agent. The Claude Code plugin and the DSH plugin register the same tools, except where the table says otherwise.

To read another session on DSH, see the `sessionId` parameter of `watcher_status` or `get_bucket_summary`. See [What gets watched](https://nomadop.github.io/session-watcher/docs/dsh/#what-gets-watched) for settled sessions.

| Tool | Purpose |
|------|---------|
| `watcher_status` | Report whether the watcher is running and one session's current reading: lamp, wallet-clock phase, `br`, `u`, `gEma`, `L`, `B`, model and alert, the quantities the statusline shows and the model; while the session is still measuring, `reliable` is false and `lamp`, `phase`, `br`, `u`, `gEma` and `alert` are null, with `model`, `L` and `B` still reported. The Claude Code reply reads its own session and also carries the dashboard URL. The DSH reply carries `reuse` beside `reading` instead of a URL: `bucketTokens`, the attributed size of all held files and skills regardless of tier, and `continueAtShare`, with an entry for each share in `REUSE_SHARES`. An entry is true when the old session's next-call rent is strictly below the fresh session's minimum EOQ average cost. The fresh session rebuilds the system overhead floor plus the share, capped at `L`; its setup includes a cold write and a linear read ramp over `REUSE_WARMUP_CALLS`. The quote uses the unscored growth estimate and the epoch's cache-write to cache-read price ratio; it does not depend on resource scores or the availability of the scored position. `reuse` is null for an empty bucket or unusable quote inputs, including stock below the overhead floor |
| `get_score_candidates` | List resources that hold at least one line, with the tier each counts at. A file an inner prune cut to no lines does not appear |
| `apply_scores` | Set the tier each resource counts at toward the context a restart rebuilds, which is also what a handoff keeps of it. `scores` is a required object, empty when only `others` is set. It can name any held resource, even one `get_score_candidates` omits. The optional `others` (`N`, `R`, `S`, `B` or `A`) applies only to listed resources that `scores` leaves out. All other tiers stay as they were. A skill is kept only at `A`. An invalid entry refuses the whole batch |
| `get_bucket_summary` | The files and skills the current context holds, each with its token size, beside the session id and the segment |
| `get_turn_skeleton` | Write the current context epoch's turn skeleton and a notes file whose `## NOTE[T]` headings are the slots a note fills; returns both paths, the snapshot id to submit against and the protocol for filling them |
| `submit_turn_notes` | Commit the notes file the latest skeleton wrote. All-or-nothing: every `NOTE` slot must be covered, by a section of the file or by a note the store already holds, and the snapshot must still be current |
| `prepare_handoff` | Persist a summary, an optional next task, optional `keywords` and what the resource tiers keep (`apply_scores`; prepared inside a handoff's pause, only of the resources, and of each file the lines, the context held when the pause began) as a handoff package; a call with only the token of an undelivered handoff takes the files and skills afresh from the tiers; returns a load token |
| `history_notes` | Read the notes of the history behind the loaded handoff: blocks, each a stretch of one session's log with the user's messages in it and a note of what the assistant did there, newest first until a text budget is spent. The optional `range` is `S{k}` (a whole session of the lineage), `S{k}:{n}` (one log row), `S{k}:{a}-{b}` (rows a through b) or two such ends joined by `-`, which may lie in different sessions; a range whose two ends are rows is read whole. A closing `older:` line gives the range that reads the next blocks |
| `history_grep` | Find rows of the log and the notes behind the loaded handoff by literal text, as `grep -F -i -n` would. `q` holds literals, or is one string for one literal; a row or a block's note holding any of them is a hit, and the optional `range` takes the rows it names and the notes of the blocks that meet it. A hit in a block prints inside it with the block's note, windowed around the hit where the note is the hit, and a row of no block stands alone. The answer holds at most `HISTORY_GREP_ROWS` hits and is cut, whole items at a time, before it passes `HISTORY_GREP_TOKENS`; a closing line says when hits were left out |
| `history_locate` | Find the blocks whose notes, user messages or touched paths mention what the caller remembers, when the exact wording is unknown. The blocks holding the most of the literals in `q`, which is one string or a list as for `history_grep`, come back, each whole; the optional `range` takes the blocks that meet it |
| `history_topics` | Find what earlier sessions of this project settled, by topic. `topic` takes a title as the load page or this tool printed it and returns the rows the topic was registered with across the project, newest first, whether or not the session loaded a handoff (given alone). `query` takes words, one string or a list as for `history_grep`, and lays out the topics of the project whose title or literals hold them as a directory, best match first, whichever lineage registered them. `folder` takes a line ending in `/` that the load page or this tool printed, its trailing `/` optional: alone it opens a folder of the loaded lineage's directory, with `query` a folder of that query's directory. A folder handle holds for the directory that printed it |
| `lineage_headlines` | Read the headlines of chosen sessions of the loaded handoff's lineage, such as an omitted run of the load reply's lineage, by their positions `k` (`S2-S5` is `2-5`) |

`prepare_handoff` takes `keywords`, an array of `{ topic, literals }` items for what the segment settled that no file holds: a topic is a name for the matter, a literal a short string copied as the conversation printed it. The call scans the segment the session closes with the search `history_grep` runs, over its log and its notes. A literal is kept when it is found there and the units it chooses, together with those of the literals of its topic kept before it, print within `TOPIC_REGISTER_TOKENS`; the literals are tried fewest places first. Each kept unit is stored as `history_grep` prints it, in a topic table of the project that only grows: the rows belong to the handoff that registered them, and later handoffs do not copy them. An item that cannot be kept is named with its reason in the reply's `keywords.rejected`, a topic that could not be stored is reported as not stored, and the handoff is prepared regardless. Calling again with the `load_token` of an undelivered handoff adds to what it holds, and nothing removes a topic. The load page shows the topics the lineage's handoffs registered before the notes as a directory, each by its title and no literal: the titles that fit `TOPIC_ROOT_TOKENS` and, where they do not all fit, folders (named for words their titles share, or `(others)` for the rest), each printed as a handle ending in `/` that `history_topics` opens, a folder's own page held to `TOPIC_PAGE_TOKENS`; a page that no layout fits in is shown over its capacity. The directory is laid out from the topic rows and the handoff's next task alone, reading neither the log nor the notes, and every topic of the lineage is on exactly one page of it; where it cannot be laid out the section says so and the rest of the page stands.

**Calibrate measurement periodically** is on by default in both plugins and makes extra model calls; turn it off in `/config` on Claude Code, or in Settings → Session Watcher → Reminders and handoff on DSH. Non-interactive Claude Code runs (`claude -p`, the SDK) calibrate too, and follow the value saved in the user settings they load. In either plugin, when it is enabled, including through Automatic handoff, `get_score_candidates` and `apply_scores` return tool errors instructing the agent to skip scoring without retrying. The bucket panel can still read and change tiers.

The history tools and `lineage_headlines` resolve their own lineage from the handoff delivered into the calling session, so none of them accepts a lineage identifier: a session that has loaded nothing is told so rather than offered a guess. The history tools answer in plain text. Pass lineage addresses such as `S{k}:{n}` or `S{k}:{a}-{b}` back as `range`. An `L{k}` address in a `history_topics` reply is local to that reply; use its header to find the source log. `history_notes` reads the note layer in order and needs no query; `history_topics` lists the topics the project's handoffs registered, by folder or by words, and reads one topic's rows by its title; `history_grep` and `history_locate` are distinguished by what the caller actually remembers: the exact words, which `history_grep` finds in the log and the notes, or fragments of the notes, user messages or paths, which `history_locate` matches against whole blocks. Where a session's log cannot be read, a hit in its notes still lists, marked `not read:`. A row prints whole up to a limit, and a longer one is read through the host's own reading of the log. Each lineage member is read from the start of its context epoch to the first frame of its handoff: a row address that belongs to no member, such as a handoff's tail in the same log, is refused, and what a handoff load put back into the context (DSH's loaded message with the files it showed; on Claude Code what `/sw-load` or a continuation appended) is not part of what the tools read.

On DSH the human command `/sw-load`, described on the [DSH page](https://nomadop.github.io/session-watcher/docs/dsh/#commands), delivers the handoff, records the load and renames the loading session after the package's next task. The human command `/sw-continue` takes no arguments and clears the session in place: it shadows the session's history behind a checkpoint that opens a new epoch, then loads the session's newest handoff itself, delivering and reading it as `/sw-load` does, and hands the model the result. The follow-up has the model continue the task from its next step in the same turn, where the follow-up of `/sw-load` has it present the loaded state and wait for confirmation, and has the model ask any question, approval or permission the task left open and wait for the user. It leaves the session untouched and says why when the session has prepared no handoff, when its newest handoff was prepared before the latest context reset, or while the agent is busy. When the clear succeeds and the load fails, the clear stands and the answer carries the reason and the token to load by hand with `/sw-load <token>` in a new session of the same workspace. The session's earlier epochs stay readable as their own lineage entries, each with the turns up to the handoff it produced.

On Claude Code `/sw-load [token]` and `/sw-continue` are commands of the plugin, listed in the terminal only. `/sw-load` adds the handoff's payload and the kept files' text to a session that has not started a turn, records the load and starts no turn. Without a token it loads nothing: it lists above the prompt the handoffs the project retains, delivered ones and this session's own included, under `Undelivered` and `Delivered`, each group newest first, with the token, the age and the task. The arrow keys move in the list and Enter puts `/sw-load <token>` of the current one in the prompt for you to submit; Esc closes the list, and any other key closes it and acts as usual. Where a survey holds the area above the prompt, you have collapsed it or it has no row free, the list says how to make room and shows once there is; a key pressed before then closes it and acts as usual. `/sw-continue` takes no arguments: it switches to a new session that holds the session's newest handoff, records the delivery and sends the prompt that resumes the task. It switches nothing and says why when the session has prepared no handoff or when its newest one was prepared before the latest context reset.

---

## Degradation

**Transcript missing:** The system reports white lamp with reason `no_transcript`. Cost-model outputs fall back to their defined invalid-state defaults. Measurement resumes automatically when the transcript becomes available.

**Transcript corrupt or unparseable:** Partially readable content is processed up to the last valid entry. Corrupt trailing bytes are skipped. Metrics reflect only the successfully parsed portion.

**Database unavailable:** Persistence failures during operation (segment archival, turn-record writes) degrade independently — each fails open without stopping measurement.

**Interpretation fails outright:** An error the system cannot classify as an unreadable or malformed source is treated as a defect rather than absorbed: measurement stops, the owner reports the error, releases what it holds without archiving the open segment, and exits nonzero. The transcript is left untouched, so a fresh owner rebuilds from it.

**Watcher process stopped (Claude Code):** The statusline draws a notice in place of the readings, which says what to do, and a call of the watcher's tools gets that notice. Measurement and automatic handoff stop, and the running Mod does not connect to a watcher process again.
