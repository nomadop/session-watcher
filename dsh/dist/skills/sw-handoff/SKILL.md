---
name: sw-handoff
description: Use when the user runs /sw-handoff or wants to carry over context before the context reset the host offers — scores what the next session keeps, writes a structured summary and next task, and returns a load token for the next segment.
---

# Session Watcher Handoff

Prepare a handoff so the next session can resume without re-reading what its first task needs, and without carrying what that task will not open.

Send no messages to subagents that are already started while the handoff is prepared, and do not wait for their reports.

The next task is the user's stated next step if the arguments give one, otherwise the line of work the user's requests are on, not a single step of it. The scores and the summary are decided by it, and `prepare_handoff` takes it, in one line, as `next_task`.

## Steps

1. **Get turn skeleton** via `get_turn_skeleton` and follow the `protocol` it returns. If the call fails, report that the skeleton could not be captured and stop. Once it succeeds, do steps 2–6 from its metadata and the existing context alone. Unverified facts go to Blockers / risks.

2. **Produce turn notes** following [`NOTES.md`](NOTES.md) exactly. Write them inline — do not delegate to a subagent.

3. **Submit notes** via `submit_turn_notes` with `snapshot_id`.
   - `invalid_notes`: each `issues` entry names one section of `notes_path` by `t`. Fix those sections and submit again, at most three more times; if the last still rejects, report and stop.
   - Any other error: report it and stop.

4. **Score what the next session keeps.** `get_score_candidates` lists the resources; the handoff keeps from each what its tier selects. Decide each by what the next task will read of it:
   - **A**: the file the task edits, the test that guards it, the artifact under discussion.
   - **S**: a code file the task needs only some definitions of.
   - **R**: a file the task needs only the gist of.
   - **A** for a skill only when it guides the workflow or the task requires it.

   Submit those with `apply_scores` and every other resource as N by its `others`: what the next task will not open again, the instruction files the host loads itself, such as `CLAUDE.md` and `AGENTS.md`, and the `sw-handoff` and `sw-load` skills. If a corrected batch is still refused, report and stop.

5. **Write the summary** following [`SUMMARY.md`](SUMMARY.md) exactly. Redact secrets as `[REDACTED]`.

6. **Prepare** via `prepare_handoff` with `summary` and the next task as `next_task`. If it returns an error, report it to the user.

   To revise a handoff, rescore as needed and call `prepare_handoff` with its `load_token`; report whichever `load_token` comes back.

7. **Report to user:** "Handoff prepared. Kept `<kept_tokens>` tokens. Token: `<token>`. Please use the context reset the host offers when ready."

### Completion criterion

Done when: `prepare_handoff` returned a `load_token`, you relayed it to the user, and the user acknowledged.
