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

A later reader sees each note beside the user's messages of its block, word for word, and decides from the note whether to read the block in full. So the note is what the **assistant** did there, never what the user said: open on the assistant's first act. A block that opens mid-work is shown with the user message it continues; do not retell that either.

Register: a commit message body — terse, fragments correct, at the length the block earns: a one-line block yields a clause, and a block of many steps the bearing of what it established, not each step. "fix notes.md append seam — heading glued onto unterminated body line", not "I went ahead and fixed the seam".

Name what a reader would search for or act on, copied exactly as the rows print it: a commit sha, a plan or file path, a function, the decisive line of an error, a figure the block established as its finding, a sub-agent or job still to be continued. Leave out the figures and ids that only passed through — a test count beside its verdict, lists of seqs, ids nothing will use again.

**Write what no retrieval holds.** A **named artifact** the block left behind — a commit, a plan, a backlog row, an ADR — carries its own content: the note names it and adds only the choices, rejected alternatives and reasons that the available conversation explicitly states and the artifact does not hold.
  "adopt W_amber=0.4; reject 0.6 — overshoot already absorbed by W coordinate"
  "reject per-episode quota — starves small classes; switch to global joint selection"

**What only the block's rows hold** — a delivered report, a review's return, a probe and what it showed, a fact established or ruled out by reading — reaches a later reader only through this note. Carry what came back and what was done with it.

**Close on where the block left things**: whatever it left uncommitted, pending, blocked or promised, or put to the user unanswered; if it left nothing open, end on what it established and add no closing line.

Write each note in the dominant language of its block.

Keep every **scope word** — negation, restriction, condition: not / never / only / except / if, 不 / 没 / 只 / 若. A dropped scope word inverts the reader's decision. This overrides brevity.
