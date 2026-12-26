# Cookbook

This page collects operational scenarios and guidance for interpreting Session Watcher output. For formal definitions of all terms below, see the Concepts page. For behavioral guarantees, see the Guarantees page.

## Scope and Limits

- Session Watcher is a **cost-timing guardrail**, not a quality evaluator. A metric says you are overpaying — it cannot say the model is degraded or the output is worse.
- All conclusions depend on the accuracy of the cache-pricing model (cRatio) for the epoch's model. If pricing changes, the sweet spot and bp shift accordingly.
- B, g, and all derived quantities (dhat, xSweet, bp, mf) are measured estimates with defined invalid states. When baseline is invalid the system reports fallback values, not guesses.
- The tool surfaces cost position. With automatic handoff off, the decision to continue or hand off is yours.

## Lamp / bp Interpretation

**Scenario: bp stuck at red or amber for many turns.**
The session has been running beyond the efficient operating zone for an extended period. bp is read from the path the session actually travelled, not from a snapshot of the current L and B: the normalized position behind it only moves forward, so loading more files no longer pulls the session back toward the sweet spot. What can still lower bp is the movable fraction shrinking as the carry grows, or a change of resource scores or of the saved price, which re-folds the open segment under the new economics. If bp stays elevated for many turns, the session is persistently in an inefficient region. Consider preparing a handoff and restarting. If the task is nearly complete, finishing may cost less than the overhead of a fresh context rebuild.

**Scenario: White lamp displays throughout the session.**
White indicates one of three states. (1) `no_transcript` — the watcher cannot locate or open the transcript file; verify the path configuration. (2) `insufficient_data` — the transcript exists but no usage rows have been ingested yet (the first API call has not been folded). The system overhead floor is anchored by the first usage row with a positive context stock, so this state resolves on the first model interaction — no file reads are required — unless that whole stock was already tracked as resident content the scores leave out. (3) Healthy low-pressure zone — measurement is reliable, but the normalized position is still short of the sweet spot and below the mirrored amber boundary, which is the pair of conditions the lamp whitens on. This is a normal, efficient state (the session has not yet grown enough for the penalty function to engage). To distinguish these causes, check the reason or reliability field in the status output rather than interpreting white solely as a data-quality problem.

**Scenario: mf seems low.**
The movable fraction is the share of the context bill that restart timing can reach. A low value means most of the cost is fixed overhead — timing optimization has limited leverage. Handoff value is reduced but not zero: the reminder still comes, only at a longer interval, because the wallet clock's unit grows as mf shrinks. A persistently low mf means the session is carry-heavy (large B relative to growth), which is normal for sessions that loaded many files early.

**Scenario: Understanding the two progress bars.**
The dashboard shows two bars. The **cycle bar** shows how far through the current billing cycle you are. It fills with the per-call rent increment; when full it wraps to zero and increments the cycle count. A fast-filling bar means rent is accruing quickly. It is purely diagnostic — it does not trigger anything.

The **reminder bar** is the decision reminder, the one of the two the statusline carries. It fills with the same rent increment, divided by the native reminder interval (which adapts to mf — shorter when restart value is high; `backstopInterval` defines it). It is running from the first measured call rather than waiting for a threshold: the call whose increment fills the bar raises a reminder stamped with the lap count reached and wraps the bar, and the magazine beside it spends one tick per completed lap up to its visible slots and then counts the rest in an overflow label — so a call that fills the bar more than once leaves the laps ahead of the reminders raised. The reminder bar tells you "you have paid enough carry rent to be worth a decision," and because it reads accumulated rent alone, adjusting the baseline or the scores cannot take back a reminder already given.

**Scenario: bp seems wrong for what you are doing.**
bp is only as good as B_default. If B_default does not reflect the files you actually need for the current task, bp will be miscalibrated. Common cases: (1) the session loaded many large files early that are no longer relevant — B_default is inflated, bp appears lower than reality. (2) Critical working files or skills are scored N (a skill counts nothing until scored A) — B_default understates the real carry, bp appears higher than warranted. Before trusting an amber/red signal (or an unexpectedly green one), sanity-check the bucket panel: does B_default match what you would actually carry into a new session? If not, adjust the scores first.

**Scenario: A model switch or a saved price changes bp.**
When a new epoch uses a model with a different [cRatio](https://nomadop.github.io/session-watcher/docs/concepts/#cratio-cost-ratio), bp can change: the epoch starts from a different cost geometry. Saving or clearing a price for the epoch's model re-folds the open segment at once while the segments already closed and the rent already integrated keep the ratio they had. The jump is not an error — it reflects genuine repricing of the session under new economics. If the new ratio is lower, the sweet spot moves inward and the session may enter amber sooner; if higher, the session gets more room before penalty engages.


## When to Restart

**Scenario: bp crosses amber (the first threshold).**
Amber signals that the timing-sensitive cost premium at the position travelled has reached a noticeable level. This is a suggestion, not a command. If a natural stopping point exists (task boundary, topic shift), this is a good time to prepare a handoff. If mid-task, weigh the cost of context rebuilding against the ongoing overspend.

**Scenario: bp crosses red (the higher threshold).**
Red means the overspend fraction is substantially higher. However, red does not mean "restart immediately." If the current task will complete in a few more turns, finishing is usually cheaper than the disruption cost of a handoff plus the tokens spent rebuilding context in a new session. Red is most actionable at natural task boundaries.

**Scenario: Mid-task bp is red but work is nearly done.**
Finish the task. The marginal cost of a few more turns at elevated bp is typically less than the fixed cost of preparing a handoff, starting a new session, loading context, and re-orienting. Use bp red as a signal to avoid starting additional unrelated tasks in this session.

**Scenario: The session sits in a flat valley just past sweet.**
When u (the normalized position) is only moderately above 1, the overspend grows slowly. The cost function is quadratic near the sweet spot, so a 2x deviation in u from sweet costs only about 25% additional bill on the timing-sensitive fraction. Flat valleys are efficient enough to continue working through.

**Scenario: Applying a fixed token policy ("restart at 200k tokens").**
Fixed-token restart policies ignore the session's actual economics. A session with high g (rapid growth) reaches amber at a higher L than one with low g — higher g increases dhat (the characteristic scale), which pushes the sweet spot and amber threshold further out, giving more room before the premium engages. A session with low mf (mostly dead weight) may never benefit from restart regardless of total size. Use bp directly — it already integrates L, B, g, and cRatio into a single actionable signal.


## Measurement Bias and Conservative Assumptions

**Scenario: B_default leaves out resources the session works with.**
B_default counts each resource at its score: a file scored N, or a skill left at its default N, contributes nothing. If your session heavily relies on such resources, B_default understates the true required carry. The session will appear to have a higher premium than it actually deserves. Score the critical ones at the tier the continuation needs, in the bucket panel, or with `apply_scores` where periodic calibration is off, so the measurement accounts for them.

**Scenario: Residual is large — is it all waste?**
The residual bucket (context stock minus B) captures everything not attributed to tracked file paths: reasoning history, tool output, conversation structure, and ephemeral working memory. (System prompts and tool definitions are part of the system overhead floor, which is already included in B — they do not appear in the residual.) Much of this is productive context, not waste. A large residual is normal for tool-heavy sessions. The metric does not judge the value of residual content — only that it exists and contributes to cost.

**Scenario: g is climbing but the session feels productive.**
The growth rate g measures how fast new content arrives relative to the baseline. It does not distinguish productive growth (new files being explored, code being written) from thrashing (repeated failed attempts generating tool output). A high g means cost is accumulating quickly regardless of cause. If the growth is productive, the session is efficiently using expensive context; bp still applies as the cost signal.

**Scenario: mf seems capped below 50%.**
The [movable fraction](https://nomadop.github.io/session-watcher/docs/concepts/#mf-movable-fraction) has an AM-GM ceiling in the model without recall. That ceiling does not limit the bill premium: the premium also depends on the positional penalty, which has no upper bound.

**Scenario: Detected cache miss during the session.**
When a cache miss is detected (cacheRead falls below a fixed fraction of the previous step's L), L is reconstructed as the whole context stock — it does not drop to near zero. The miss classifier recognizes this pattern and applies that reconstruction, so the metrics see a continuous L rather than a transient cliff. Segmentation is a separate question with a single answer: a topology change (a root UUID that is not the file's first, which is what /compact and /continue produce). A cache miss is not one, a falling token total is not one, and new files entering the B bucket are not one. Undetected misses (patterns that do not match the miss classifier) are not explicitly handled, but are rare in practice.

**Scenario: "Metric says amber but the session feels fine" / "Metric says green but output quality dropped."**
Session Watcher measures cost geometry, not output quality. Amber/red means you are paying more than optimal timing would require — the model may still be performing well. Conversely, green means cost is efficient — but the model could be producing poor output due to task difficulty, prompt issues, or capability limits. Never use lamp state as a quality proxy.


## Handoff Operations

Shortest path: `/sw-handoff` → `/clear` → `/sw-load <token>`.

**Scenario: Verifying carry quality after loading a handoff.**
On both hosts `/sw-load` delivers the summary and the notes and reads the kept paths for the model (each a path with the line ranges to read; an entry without line ranges is skipped and listed): the file text arrives beside the payload, and a path is read again only where the rules that come with the load list it under `Skipped, not read` or `Not reached by its read`. The automatic handoff and `/sw-continue` load the same way. B_default recovery depends on which kept files are still readable in the new session.

**Scenario: Handoff completed but new session B is lower than expected.**
Loading a handoff does not fail on missing files. A file deleted, renamed or moved since prepare time is named beside the payload under `Skipped, not read`, and the rest of the handoff loads. This is expected: B reflects actual current file state, not the historical snapshot from prepare time.

**Scenario: Choosing which paths to keep during prepare.**
A handoff keeps what the resource tiers keep. Before `prepare_handoff`, give files the continuation will edit tier A, and files it needs in part tier S or R, in the bucket panel, or with `apply_scores` where periodic calibration is off: it is on by default, and while it is on the scoring tools are refused (see [MCP Tools](https://nomadop.github.io/session-watcher/docs/guarantees/#mcp-tools)). With `apply_scores`, `others: "N"` in the same call sets the remaining listed candidates to N. A skill is kept only at A. See [Scoring tools](https://nomadop.github.io/session-watcher/docs/guarantees/#mcp-tools) for scoring a held resource that is not listed.

**Scenario: Understanding the load token.**
The load token is a human-readable semantic identifier (two content words plus a random suffix, e.g., `refactor-baseline-elk`) generated from the handoff's next_task field. Use it to retrieve a specific handoff with `/sw-load <token>`. Tokens are unique within a project's handoff store. On DSH the Web composer has a read-only lookup: choosing `/sw-load` from the slash menu, or pressing Enter on a bare `/sw-load` with no attachment, opens a picker over the handoffs the project still retains, delivered ones and this session's own included, searchable by token or task text; selecting a row only fills the composer with `/sw-load <token>`, and nothing loads until you submit it. A bare `/sw-load` that still reaches the command, such as a command claim submitted with no arguments, is a load, not a listing. With one eligible handoff it delivers it at once, binding it to the session and waking the model; with several it lists them with their tokens and loads none; with none it answers that nothing was found. Only handoffs other sessions of the project prepared and nobody has delivered are eligible, within the recent candidate window ([Commands](https://nomadop.github.io/session-watcher/docs/dsh/#commands) has the rule), so a handoff already delivered or prepared by this session is never among them. On Claude Code a bare `/sw-load` in the terminal shows the same kind of list above the prompt, the undelivered handoffs ahead of the delivered ones, moved with the arrow keys: picking a handoff with Enter puts `/sw-load <token>` in the prompt and the next Enter loads it; Esc closes the list. It has no search. A load there starts no turn: the model acts on it once you send a message. Save the token when `prepare_handoff` returns it; a token is not a guarantee that an expired or purged handoff can still be loaded.


## Configuration and Operations

**Scenario: Reading the statusline fields.**
The statusline displays (left to right):

- **u bar** (`➤`) — the normalized position, on an axis split into the white, green, amber and red zones of the lamp and lit up to where the session stands, its value written inside.
- **bp percentage**, in the lamp's colour.
- **Reminder bar** (`◷`) — progress toward the next reminder, wrapping on each one, filled in the lamp's colour.
- **+N** — how many times the reminder bar has filled in this segment, up to +9; red once the reminders have repeated enough to be highlighted.
- **L/B bar** (`≣`) — B on the left and L on the right, the lit part being B's share of L.
- **Δ** — the growth rate g.
- **:port** — a link to the dashboard.

When the rate lamp is not yet reliable, a neutral "measuring…" and the link stand in place of the readings; when measurement is reliable but no ledger has been matched to the segment, the reminder bar is drawn empty with `--%` rather than showing a stale value. A reminder appears as a second line. The colours follow the light or dark side of your Claude Code theme; with the theme on `auto`, the terminal's `COLORFGBG` decides, dark where it states no light background.

With `NO_COLOR` set to a non-empty value, the bars' colours would not show, so the statusline is plain text instead: the lamp as an emoji, the reminder bar in `▓░` with its percentage, bp, u, Δ, L and b (the baseline) as numbers, the model, and the dashboard URL.

**Scenario: Scoring specific files.**
Resource scores control how much of each resource counts toward B_default. Scoring a file N removes it from the baseline denominator — the session appears to be carrying less, and bp may increase (same L, lower B). Raising a resource to a higher tier, such as a skill from N to A, adds to the baseline — bp may decrease. R, S and B count no more of a file than A does.

**Scenario: How long until metrics become reliable after session start.**
Metrics become reliable once `B_default` and `cRatio` are both positive. The system overhead floor is anchored by the first usage row with a positive context stock — the whole stock, less the content already tracked as resident per file, skill and tool, never below zero — and is itself part of B_default, so B_default becomes positive on the first model interaction, no file reads required, unless that whole stock was already tracked as resident and the scores leave it out. The transition from white (measuring) to a computed lamp can therefore happen on the very first usage row. Before that first usage, the system shows white with reason `insufficient_data`. Sessions with no transcript at all show white with reason `no_transcript`.

**Scenario: Dashboard vs statusline — same data source?**
Yes. Both the browser dashboard (served via the built-in HTTP server) and the Claude Code statusline (drawn by the plugin in the terminal) read from the same `getStatus()` output on the watcher instance. The dashboard uses SSE for event notification (`tick` and `scan` messages), then fetches full snapshots via REST (`/api/status`, `/api/history`, `/api/buckets`) on each `scan` event; polling is the fallback trigger when SSE is unavailable. The statusline formats a compact single-line summary of the same fields. They always reflect the same underlying state, though the dashboard may show historical chart data that the statusline cannot.
