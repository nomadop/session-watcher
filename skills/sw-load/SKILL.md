---
name: sw-load
description: "Use when the user provides a handoff token, asks to resume or continue previous work, the host's handoff notice announces a handoff, or you are about to call load_handoff."
---

# Session Watcher Load Handoff

Restore a previous session's handoff package into context so work can resume.

## Before loading

A handoff is loaded into a session that has done no work yet. If this session has already made tool calls or changed files for a task, do not call `load_handoff`: tell the user to load the handoff in a fresh session, and stop.

## Steps

1. **Load the handoff.** Resolve a token from the skill `args`, from the user's message, or from the host's own handoff notice, which names pending handoffs by token: the Claude Code SessionStart hook's additionalContext. Then call the `load_handoff` tool, whose schema carries the three ways in.

   A token you were handed is the one path that proceeds without asking. Any other way in — a free-text match, an auto-match, or several tokens offered at once — means listing what came back with each one's age and task preview and letting the user pick before you go on. Nothing found → tell the user the token is expired or invalid, and ask for direction.

2. **Read the kept paths.** Read each range in each entry's `lines` with the host's file-reading tool, every read in one message. Relative paths resolve against CWD, then `project_dir`. An entry without `lines` or a path that does not resolve: skip it and name it in step 5; read it later only when a step needs it. Empty `paths_to_keep` → ask the user what they are working on.

3. **Take the payload as the task's state.** The summary, the kept files and the history notes in the payload are the established current state of the task, which the work builds on without checking or restating it. When a step needs a detail the payload leaves out, `history_notes` reads older notes and `lineage_headlines` the headlines of an omitted run.

4. **Load the kept skills** — invoke each name in `skills_to_keep` through the host's skill tool.

5. **Present the state.** Write:
   - Objective, one line
   - Working state, as the summary states it
   - Next task and its entry points
   - Skipped entries, if any
   - Blockers and risks
   - The kept paths now in context and the load token you used

   Then stop and wait for the user to confirm or correct it.

### Completion criterion

Done when the kept paths are in context, the state is presented in the shape step 5 gives, and the user has replied confirming or correcting it.
