# Session Watcher Auto Handoff

The host decided to hand off the current work. Prepare the handoff in the steps below before continuing the task or replying to the user's latest message.

Send no messages to subagents that are already started while the handoff is prepared, and do not wait for their reports.

The next task is the line of work the user's requests are on, not a single step of it. The summary is decided by it, and `prepare_handoff` takes it, in one line, as `next_task`.

## Steps

1. **Get turn skeleton** via `get_turn_skeleton` and follow the `protocol` it returns. If the call fails, report that the skeleton could not be captured and stop. Once it succeeds, do steps 2–5 from its metadata and the existing context alone. Unverified facts go to Blockers / risks.

2. **Produce turn notes** following [`NOTES.md`](NOTES.md) exactly. Write them inline — do not delegate to a subagent.

3. **Submit notes** via `submit_turn_notes` with `snapshot_id`.
   - `invalid_notes`: each `issues` entry names one section of `notes_path` by `t`. Fix those sections and submit again, at most three more times; if the last still rejects, report and stop.
   - Any other error: report it and stop.

4. **Write the summary** following [`SUMMARY.md`](SUMMARY.md) exactly. Redact secrets as `[REDACTED]`.

5. **Prepare** via `prepare_handoff` with `summary`, `keywords` and the next task as `next_task`. If it returns an error, report it and stop.

6. **End the turn** with one short line telling the user the handoff is prepared.

When a step failed and the user asks you to continue, carry on with the handoff from that step and finish its preparation before you return to the original work.
