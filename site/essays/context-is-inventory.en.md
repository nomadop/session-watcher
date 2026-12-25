# Context Is Inventory

Most people who use a coding agent every day already clear or start a fresh session between tasks. Nobody needs to be told that long sessions get expensive. The awkward part is simply knowing when.

Without a ruler, the only number in front of you is total context size. You glance at the bar, feel it getting heavy, and guess. The trouble is that total context mixes two very different quantities together. Part of what sits in the window is the working set the next session will have to read back anyway. The rest is stale history, old test logs and abandoned turns that keep getting billed on every call without pulling their weight. Looking at a single token count, you cannot tell how much of the pile is essential working set and how much is dead weight. A lightweight session using thirty percent of the context window can already be well past its restart line, while an engineer eyeballing the progress bar still thinks there is plenty of room left.

Meanwhile, people who do worry about cost often swing the other way. In the middle of a multi-file implementation or design pass where the session is legitimately holding a heavy stack of specs and source files, the total token count looks intimidating early on. Uneasy about the number, they clear too soon, pay a steep rebuild fee to reload the exact same working set, and break their own train of thought in the process.

## Why the bill behaves like inventory

Both mistakes come from the same underlying trade-off. Modern coding agents run on prompt caching, where re-reading existing history is billed at a discounted cache-read rate, while loading a working set back into a fresh session pays a steep one-time cache-write fee. Stay in the current session, and every turn pays recurring rent on everything still in the window. Start fresh, and you shed that dead weight at the price of a rebuild fee.

Back in 1913, Ford Whitman Harris solved the exact same seesaw for factory raw materials. Order too often and fixed ordering fees eat you alive. Order too much at once and warehouse holding costs pile up. Between the two sits a U-shaped cost curve with a lowest point where recurring rent and amortized rebuild cost meet. That is the economic order quantity of inventory theory, showing up almost unchanged inside prompt-cached LLM sessions.

![The inventory cost model: recurring rent vs. one-time rebuild fee, position curve, and bill premium](https://raw.githubusercontent.com/nomadop/session-watcher/main/dsh/assets/model.png)

In real work, of course, nobody knows how many more turns a task will take. Fortunately, you do not need to forecast the end of the task to act on the model. Following the classic ski-rental framing, a [reminder](https://nomadop.github.io/session-watcher/docs/concepts/#backstopinterval) can track only the avoidable rent the session has already paid. Each time accumulated rent equals another rebuild fee, you get a receipt for money already spent, not a guess about the future.

## A flat valley, not a countdown

The most useful consequence of looking at the U-curve is not the exact location of the minimum. It is the shape around it.

Near the sweet spot, the curve is wide and flat. Restarting a little early or a little late barely changes the average cost per call. The first thing a proper ruler gives you is not a stressful countdown, it is a wide safe zone. When a task is still mid-flight, you can finish your thought and wait for a natural stopping point without losing much on the bill.

Where the curve turns ugly is far out on the right, when a debugging detour drags on and old logs and dead ends quietly pile up turn after turn. Meanwhile, the ratio between cache-write and cache-read prices varies widely across models and cache lifetimes, and pricing shifts over time. Eyeballing a single token count leaves out that price ratio altogether and cannot tell essential files apart from stale history, so gut feel often lands far from what the bill is actually doing.

## How much timing can actually save

Once you have a ruler, the next question is how much getting the timing right is actually worth.

Even at the best possible restart rhythm, the long-run cache bill splits into two parts. One is the timing share, balancing amortized rebuild fees against the rent on accumulated history. The rest is the floor. Because hitting the prefix cache requires moving along a continuous history rather than assembling a fresh minimal context on every step, a stretch of work has to keep carrying its active working set along the trajectory, while the new context the task generates along the way still has to be written into the cache once. Because both parts come from the same working set and growth rate, restart timing can never move more than [41.4%](https://nomadop.github.io/session-watcher/docs/concepts/#mf-movable-fraction) (`1 / (1 + √2)`) of the optimal cache bill. Roughly three-fifths or more sits locked inside that floor.

Combined with the flat valley, that makes the role of a restart-timing tool much narrower and more honest. Against someone who already resets at sensible task boundaries, timing is never a cost multiplier. It replaces guesswork with a ruler that travels across models and pricing changes, and acts as a guardrail when a session quietly drifts out onto the expensive right tail. Even host tools have started moving in this direction. Claude Code, for instance, recently lowered its default auto-compact window on 1M models to around 400K, triggering well below forty percent of the full window. A fixed cap like that acknowledges that waiting for a full window is far too late, yet one static number misses from both sides. For a lightweight debugging loop piling up stale logs, 400K often arrives too late; for a session legitimately carrying a heavy working set, 400K can already feel tight.

## Why savings multiples mislead

Put this split next to the dramatic savings multiples advertised around context tools, and those claims become easy to read. Against an unmanaged session that nobody ever resets, rent grows roughly quadratically with no ceiling. Let that baseline drift long enough, or fail to hold total task output constant between runs, and almost any tool that resets, prunes, or summarizes context can claim a huge multiple.

Against a user who already clears at sensible task boundaries, the picture flips. Restart timing holds the floor fixed and caps at 41.4% inside a flat valley. Lowering that floor cleanly happens upstream of any session manager, through modular code, single sources of truth, lean governance docs, reuse-first coding discipline, and quiet tool output before it ever hits the window, work that belongs to repository hygiene and upstream skills rather than a context compactor.

In-session lossy summarization and aggressive pruning take the other route, prying at the floor destructively after the fact. Because they shrink what gets carried or rebuilt, they are not bound by 41.4% in theory. In practice, most compressors trigger on token thresholds or target compression ratios without bringing cache economics or re-read costs into the decision. Stripped context ends up getting read back over and over, raw turn tokens have already been written before any compressor runs, and summarization calls plus re-reads and rework eat back much of the gain while quietly [replacing original evidence with retellings](https://nomadop.github.io/session-watcher/essays/summaries-hide-gaps/#reachable-state).

That is why I do not quote a savings multiple for my own tool. Lowering the floor cleanly belongs to upstream repository and tooling hygiene, in-session compaction trades token spend against recall overhead and information loss, and an inventory model does one job, putting a guardrail on the right tail without altering primary evidence.

## Where this landed

After working through the model and measuring it on over a thousand real coding-agent transcripts, I stopped guessing from the window progress bar. I run long tasks as chains of clean handoffs, carrying a session while rent is cheap, [handing off](https://nomadop.github.io/session-watcher/docs/how-it-works/#handoff) to a fresh context with only the files and skills the next step needs once the bill starts tilting, and keeping the full transcript untouched on disk to read back when needed. In daily work, those chains hold across dozens of hops and weeks.

The derivation and empirical measurements are written up in a preprint, [Context Is Inventory: A Rent-or-Buy Model for Prompt-Cached LLM Sessions](https://doi.org/10.5281/zenodo.21236704). The open-source tool built around it is [Session Watcher](https://github.com/nomadop/session-watcher), MIT-licensed and local-only, for Claude Code and DeepSeek Harness. If you would rather just watch an anonymized session walk across the cost curve without installing anything, there is a browser-based [online demo](https://nomadop.github.io/session-watcher/demo).

A companion essay, [Summaries Hide Gaps, Indexes Leave Them Visible](https://nomadop.github.io/session-watcher/essays/summaries-hide-gaps/), looks at the other half of the same workflow, why I stopped replacing primary evidence with summaries, what real sessions show about models reading earlier records back on their own, and how to guard the long tail across multi-hop handoff chains without pushing up the context floor.
