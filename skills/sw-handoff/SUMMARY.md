# Handoff Summary Template

Write a concise checkpoint so the next session can continue the same line of work after the context reset. Use the state and decisions shown in the available conversation; do not infer missing events or reconstruct internal reasoning.

Two principles govern what goes in the summary:

1. **State, not history.** The next session needs where we ARE and how to RESUME. Commits record what happened — reference them by hash, don't retell them.
2. **Underivable only.** If git log, grep, reading the code, or a note you just wrote answers it, leave it out. The summary carries user intent, choices and reasons already stated, and conversation-only state.

Use these section headers exactly. Write `(none)` for empty sections — never omit or pad.

---

## Objective

[One sentence: the goal we're working toward.]

## Working state

[Where the work stands now: the next step and where it starts, what is done but uncommitted or unverified and what shows it is done, and what that step depends on that no file or note holds — an exact input it takes, a gap between current and intended behavior that decides it. Point at kept files and notes rather than retell them; no "we did X".]

## Discussion context

[What the user settled or still has to settle that governs the work now, one line each, naming the commit, path or short phrase it rests on as the conversation printed it. Write `(none)` if there is no such context.]

- **Decisions the user made**: the direction now in force where the user redirected or rejected an approach, and what it ruled out
- **Rules the user stated**: verbal rules and authorizations not yet in code or CLAUDE.md
- **Questions put to the user**: what the user was asked and has not answered

## Active constraints

[Invariants the next session must respect, including locked interfaces. Include an already-stated reason when it affects how to apply a constraint.]

## Blockers / risks

[Only unresolved items affecting the next task.]
