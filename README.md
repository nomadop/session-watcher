<div align="center">

# Session Watcher

**Context is inventory.**

Hold what pays for itself. Take the rest out. Never rewrite it.

</div>

<p align="center">
  <a href="https://doi.org/10.5281/zenodo.21236704"><img src="https://zenodo.org/badge/DOI/10.5281/zenodo.21236704.svg" alt="DOI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-yellow.svg" alt="License: MIT"></a>
</p>

<p align="center">
  <a href="https://nomadop.github.io/session-watcher/demo"><strong>Online demo</strong></a> ·
  <a href="https://nomadop.github.io/session-watcher/docs/">Documentation</a> ·
  <a href="https://doi.org/10.5281/zenodo.21236704">Paper</a> ·
  <a href="llms.txt">llms.txt</a>
</p>

---

A model's next step depends on what is in front of it: the state it is in and the evidence it holds. Two sessions with the same state and the same evidence go the same way.

Session Watcher is built on that. Whatever it takes out of a long-running session, the session should end up in a state it could have reached without taking anything out, as if it had simply read less. What stays behind is not a retelling: the summary of sealed work is a running log of what happened, and a handoff note is an index of where things are. Neither stands in for the evidence. That keeps its address, and the model decides what to read back: files from disk as they are now, earlier conversation from the session log.

It does not chase compression ratio and does not promise savings. It promises a guardrail: a cost model that measures what carrying the context costs against what a restart would.

## So a session can keep going

With automatic handoff on, a session hands itself off: after the cost model's reminder it decides whether to restart, prepares the handoff, clears its context and carries on with the same task in the same session. The clear deletes nothing from the session log: the agent can page, search and read earlier turns back along the handoff chain.

<img src="dsh/assets/monitor-handoff.en.webp" alt="The SW Events tab of a DSH session: alerts, handoff checks and a handoff on the left, the files the segment holds on the right" width="820">

The event log of a session with automatic handoff on. In segment #1 the alert is followed by a handoff check that proceeds, and the session goes on as segment #2 with the files its tiers keep. In segment #2 the check after the next alert says to continue. On the right are the files the segment holds, each with its tier and the lines attributed to it.

Handoff chains hold over distance. The longest so far ran 46 hops across 16 days (the author's own sessions, November 2026).

## How it knows when

Every call pays rent on the context it carries. A restart pays a rebuild fee once. Session Watcher models the prompt cache as inventory and tracks where the session sits between the two, so the question is never "is the window full" but "is this context still worth carrying".

<img src="dsh/assets/model.png" alt="The model: the bill, the position curve and the readings" width="820">

The model is the economic order quantity of inventory theory, mapped onto prompt caching:

| Reading | What it is |
|---------|------------|
| `L` | The context stock the session carries, which every call rents at the cache-read price. |
| `B` | The rebuild baseline: what a restart would have to read again, paid once at the cache-write price. |
| `g` | The smoothed growth per call that attributed resources do not explain. |
| `u` | The position on the restart interval. `u = 1` is the sweet spot, where the long-run cost per call is lowest: left of it the rebuild fee weighs more, right of it the rent does. |
| `pp = (u − 1)² / (2u)` | The timing premium at that position. |
| `mf` | The share of the bill that timing can move at all. |
| `br = mf × pp` | The bill premium: how far the bill sits above ideal restart timing. The lamp reads it. |

Three things follow in the paper's model, and they are why Session Watcher is a guardrail and not an optimizer:

- **There is a sweet spot.** Restart early and the rebuild fee is spread over too few calls; restart late and the rent piles up. The position says which side the session is on.
- **The valley is flat.** The premium is quadratic near the sweet spot, so hitting the exact moment is worth little. What costs money is drifting far to the right. The lamp reads the bill premium there, and the reminder counts the rent as it accumulates.
- **Timing moves only part of the bill.** At the optimal restart interval the share of cost that timing can move is 41.4%, which is why nothing here is sold as a multiple saved.

The reminder is ski-rental in style: it runs on the rent the session has actually accumulated and needs no forecast of how long the task will run.

The full derivation is in [*Context Is Inventory: A Rent-or-Buy Model for Prompt-Cached LLM Sessions*](https://doi.org/10.5281/zenodo.21236704), with measurements on 1,016 real session transcripts; the [Concepts page](https://nomadop.github.io/session-watcher/docs/concepts/) defines each reading. The [online demo](https://nomadop.github.io/session-watcher/demo) replays an anonymized session through the measurement, with nothing to install.

## Use as much of it as you want

1. **Watch.** A lamp, a bill premium and a reminder clock. Changes nothing.
2. **Hand off by command.** You decide when; it carries what the next task needs.
3. **Automatic handoff.** It decides when. Experimental, off until you switch it on.
4. **Inner compaction.** Optional: seals finished work inside a session so each stretch goes further. Experimental, off until you switch it on.

Each host's README has its install command, screenshots and limits.

| Host | Watch | Handoff | Automatic handoff | Inner compaction |
|------|-------|---------|-------------------|------------------|
| [DeepSeek Harness](dsh/README.en.md) | ✅ | ✅ | experimental | experimental |
| [Claude Code](claude-code/README.md) | ✅ | ✅ | — | — |
| pi | next | | | |

A host is added by writing a harness for it under `lib/harness/<agent>/`; [`lib/harness/claude-code/`](lib/harness/claude-code/) and [`lib/harness/dsh/`](lib/harness/dsh/) are the two that exist, and [CONTRIBUTING](CONTRIBUTING.md) has the rules a harness keeps. PRs welcome.

## Where it is going

- Summaries that are nothing but the log, and handoff notes that are nothing but the index.
- Each layer usable on its own, inner compaction included once it leaves the experimental switch.
- pi as the next host.

## Privacy

- No remote telemetry.
- What the agent sends to its model provider is the host's usual traffic; on DSH that includes handoff text and the summary and scoring requests of the features you switch on.
- Transcripts are read locally and never uploaded.
- Files a transcript names are read locally to attribute tool output to their lines; their content stays in memory and is never uploaded.
- Local aggregate usage and handoff records are stored under `~/.session-watcher`.
- No transcript prose or file contents are stored in telemetry.
- Each tool call's file attribution is stored with its session as paths, line numbers, character counts and a hash of each line, plus the name of the tool or command that made the call (for a shell command, also its main argument) — no file contents.
- Removing `~/.session-watcher` deletes all local state, except the Turn Notes a DSH session prepared and has not yet submitted successfully, which sit under the system temp directory.

## Citation

```bibtex
@unpublished{cheng2026context,
  author = {Longju Cheng},
  title  = {Context Is Inventory: A Rent-or-Buy Model for Prompt-Cached LLM Sessions},
  year   = 2026,
  doi    = {10.5281/zenodo.21236704},
  url    = {https://doi.org/10.5281/zenodo.21236704},
  note   = {Preprint}
}
```

## License

MIT
