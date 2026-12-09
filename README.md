<div align="center">

# Session Watcher

**Context is inventory.**

Stands watch over long-running agent sessions: hands off in time, never rewrites.

</div>

<p align="center">
  <a href="https://doi.org/10.5281/zenodo.21236704"><img src="https://zenodo.org/badge/DOI/10.5281/zenodo.21236704.svg" alt="DOI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-yellow.svg" alt="License: MIT"></a>
</p>

<p align="center">
  <a href="https://nomadop.github.io/session-watcher/demo"><strong>Online demo</strong></a> ·
  <a href="https://nomadop.github.io/session-watcher/docs/">Documentation</a> ·
  <a href="https://doi.org/10.5281/zenodo.21236704">Paper</a> ·
  <a href="llms.txt">llms.txt</a> ·
  <a href="README.zh.md">中文</a>
</p>

---

A model's next step depends on what is in front of it: the state it is in and the evidence it holds. So whatever is taken out of a long session, the session should end up in a state it could have reached anyway, as if it had simply read less.

Session Watcher keeps a long-running coding-agent session going on that rule. Where a compactor rewrites the context in place, Session Watcher restarts it: when carrying the context costs more than rebuilding it, the session hands itself off, clears its context and carries on with the same task in the same session, keeping the files the next step needs. The clear deletes nothing from the session log, and the agent can page, search and read earlier turns back along the handoff chain.

<img src="dsh/assets/monitor-handoff.en.webp" alt="The SW Events tab of a DSH session: alerts, handoff checks and a handoff on the left, the files the segment holds on the right" width="820">

The event log of a session with automatic handoff on. In segment #1 the alert is followed by a handoff check that proceeds, and the session goes on as segment #2 with the files its tiers keep. In segment #2 the check after the next alert says to continue. On the right are the files the segment holds, each with its tier and the lines attributed to it.

Handoff chains hold over distance. The longest so far ran 46 hops across 16 days (the author's own sessions, November 2026).

When to hand off comes from a cost model, not a threshold: an inventory model of the prompt cache, derived in a [paper](https://doi.org/10.5281/zenodo.21236704) and measured on 1,016 real session transcripts.

## Runs today on DeepSeek Harness

```bash
dsh plugin --profile web add @nomadop/session-watcher-dsh
```

Then turn on **Automatic handoff** under Settings → Session Watcher → Reminders and handoff. It is off until you do, because each check it makes is an extra model call. Once it is on, a session that has been reminded decides for itself whether to hand off, and carries on with no command from you. The [DSH README](dsh/README.en.md) has the rest: the profile to add it to, the screens and the limits.

| Host | Watch | Handoff by command | Automatic handoff | Inner compaction |
|------|-------|--------------------|-------------------|------------------|
| [DeepSeek Harness](dsh/README.en.md) | ✅ | ✅ | ✅ | experimental |
| [Claude Code](claude-code/README.md) | ✅ | ✅ | planned | — |
| pi | next | | | |

On Claude Code it watches and hands off by command today ([install](claude-code/README.md#install)); automatic handoff is planned there.

## Why it quotes no savings multiple

Left alone, a long session's overpay has no ceiling: every call rents the whole context again, and the rent keeps growing. Near the right moment to restart, the opposite holds: the cost curve is flat, and hitting the exact moment is worth little.

So a savings multiple measures the baseline, not the tool. The further the baseline session was left to drift, the larger the multiple, with no limit. And at the best possible timing, timing moves only 41.4% of the bill.

Session Watcher therefore promises a guardrail on the bill and nothing more: it watches the tail, and with automatic handoff on, the session restarts before it runs away. The next section has the model behind this.

## How it knows when

Context is stock on a shelf. Every call pays rent on what the session carries; a restart pays a rebuild fee once. So the question is never "is the window full" but "is this context still worth carrying".

<img src="dsh/assets/model.png" alt="The model: the bill, the position curve and the readings" width="820">

The model is the economic order quantity of inventory theory, mapped onto prompt caching. Restart early and the rebuild fee is spread over too few calls; restart late and the rent piles up. Between the two is a sweet spot where the long-run cost per call is lowest, and the session's position says which side of it the session is on.

The reminder is ski-rental in style: it runs on the rent the session has actually accumulated and needs no forecast of how long the task will run.

The full derivation and the measurements are in [*Context Is Inventory: A Rent-or-Buy Model for Prompt-Cached LLM Sessions*](https://doi.org/10.5281/zenodo.21236704). The [online demo](https://nomadop.github.io/session-watcher/demo) replays an anonymized session through the measurement, with nothing to install.

The readings, as the screens show them (the [Concepts page](https://nomadop.github.io/session-watcher/docs/concepts/) defines each):

| Reading | What it is |
|---------|------------|
| `L` | The context stock the session carries, which every call rents at the cache-read price. |
| `B` | The rebuild baseline: what a restart would have to read again, paid once at the cache-write price. |
| `g` | The smoothed growth per call that attributed resources do not explain. |
| `u` | The position on the restart interval. `u = 1` is the sweet spot, where the long-run cost per call is lowest: left of it the rebuild fee weighs more, right of it the rent does. |
| `pp = (u − 1)² / (2u)` | The timing premium at that position. |
| `mf` | The share of the bill that timing can move at all. |
| `br = mf × pp` | The bill premium: how far the bill sits above ideal restart timing. The lamp reads it. |

## What it never does

It never puts a retelling where the evidence was.

What stays behind after a handoff is not a substitute for what was taken out. The summary of sealed work is a running log of what happened, and a handoff note is an index of where things are. The evidence keeps its address, and the model decides what to read back: files from disk as they are now, earlier conversation from the session log.

| Approach | What stands in for the evidence |
|----------|---------------------------------|
| Summarizing compaction | A summary, read in place of the turns it replaced |
| Pruning | A stub or a pointer where the tool output was |
| Session Watcher | Nothing. A log and an index say where it is, and the model reads it back from there |

## Why the model reads it back

Everything above rests on one bet: that the model will go and read what it needs, unasked. Every tool that takes something out of a context makes this bet. What differs is what it leaves in the model's sight.

A summary that stands in for the evidence tells the model it already knows; there is nothing left to look for. A log and an index say the opposite: this happened, it is over there, and you have not read it. The gap is on the page, and a gap the model can see is one it can choose to close.

Nor is reading back a special act. A file is read from disk with the tool the model always reads files with; an earlier turn is read from the log by its address, the way a file is read by its path. There is no memory to consult, only more to read.

And it does read back by itself, in the middle of work and not as a ritual after a handoff; with inner compaction on, the DSH monitor lists what it read back as [recall targets](dsh/README.en.md#inner-compaction). What it cannot do is look for what nothing points to. That is what the index is for, and why making it a better index is the work ahead.

## Use as much of it as you want

1. **Automatic handoff.** It decides when, and the session carries on by itself. Off until you switch it on.
2. **Hand off by command.** You decide when; it carries what the next task needs.
3. **Watch.** A lamp, a bill premium and a reminder clock, for when you want the reading and your own judgment.
4. **Inner compaction.** Optional: seals finished work inside a session so each stretch goes further. What a seal replaces stays in the session log, to be read back by event. Experimental, off until you switch it on.

The table above says which host has which; each host's README has its screenshots and limits.

A host is added by writing a harness for it under `lib/harness/<agent>/`; [`lib/harness/claude-code/`](lib/harness/claude-code/) and [`lib/harness/dsh/`](lib/harness/dsh/) are the two that exist, and [CONTRIBUTING](CONTRIBUTING.md) has the rules a harness keeps. PRs welcome.

## Where it is going

- Automatic handoff on Claude Code.
- pi as the next host.
- Summaries that are nothing but the log, and handoff notes that are nothing but the index.
- Each layer usable on its own, inner compaction included once it leaves the experimental switch.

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
