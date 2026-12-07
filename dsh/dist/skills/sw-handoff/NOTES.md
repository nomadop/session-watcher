# Turn Notes

Write continuity notes that help the next session find the parts of this conversation it needs to continue the same line of work. Reading and filling the two files is the `protocol` that `get_turn_skeleton` returns; this file governs content only.

## Reading the skeleton

The skeleton is a sequence of blocks, one per note. Each block opens with a head row, lists the user's messages and sampled assistant rows after it, and closes with an aggregate row and a labelled `NOTE[T]: ____` slot. The head row says how the block begins: `U` a user's message, `H` a message delivered from outside the conversation, such as a sub-agent's report, `A` the assistant's own opening words or calls.

Example block:

```
T  120 | U   : 计划写好了，先按 Task 1 派实现者
T  131 | A   : 先读规格与计划，再派 Sonnet high 实现 lib/cue.js…
T  152 | U   : 审查用新开的 Sol high
T  170 | A   : …审查回报两处问题，已修复并重审通过。
      | A×4 · 9 tools: cue.js,summary.js
      | NOTE[120]: ____
```

**Use the skeleton to locate each block in the available conversation.** Its assistant excerpts and tool aggregate locate the block, not replace its evidence. Write from the messages and results available in context. Record only what they state or show; do not infer missing events or reconstruct internal reasoning.

**A block runs from its head row to the row before the next block's head.** Only a head row starts a block: a tool result, a sub-agent's return or a user message listed inside belongs to the block, and the note covers everything up to the next head.

Some parts are in the conversation only as lines that start with seq numbers; a head row that reads `(summarized)` is one of them. A seq and a `T` use the same numbering: find a block's part of these lines by the seqs from its `T` up to the next block's, and use them as that block's messages and results.

## What to write in each note

The note covers what the **assistant** did in that block, at the length the block earns: a one-line span yields a one-clause note, and a block of many steps earns the bearing of what it established, not a retelling of its steps. Never restate the user's messages: the `U` rows already carry them and the user's decisions, so open on the assistant's first act.

Per block the next session decides: pull this block in full, or move on. The note carries the bearing; the block carries the evidence.

Register: a commit message body — terse, fragments correct. The note is itself the searched text, so compression drops function words and keeps the subject: copy commands, identifiers, numbers, versions and error strings EXACTLY, because they are both the record and the words a later query is made of. A number is copied from a row of the block, never recounted; a tally you cannot point at, leave out. "fix notes.md append seam — heading glued onto unterminated body line", not "I went ahead and fixed the seam".

**Write what no retrieval holds.** Retrieval is by name or by pulling this block, and the note treats each differently.

A **named artifact** the block left behind — a commit, a plan, a backlog row, an ADR, a step the skill prescribes — is reachable by its name from anywhere, so what it carries the note leaves to it: an identifier the commit message names is the commit's, and the note writes the sha. Write choices, rejected alternatives and reasons that the available conversation explicitly states and the artifact does not hold.
  "adopt W_amber=0.4; reject 0.6 — overshoot already absorbed by W coordinate"
  "reject per-episode quota — starves small classes; switch to global joint selection"

**What only this block's rows hold** — a review's return, a probe script and what it measured, a fact established or ruled out by reading, an error string, a user correction — reaches a later reader only if this note makes them pull the block. Carry its bearing: what came back, what was found, what was done with it.

**Close every note on where the block's last row left things**: committed or not, what returned before it and what was done with it, what was handed to the user.

Write each note in the dominant language of its block.

Keep every **scope word** — negation, restriction, condition: not / never / only / except / if, 不 / 没 / 只 / 若. A dropped scope word inverts the reader's decision. This overrides brevity.
