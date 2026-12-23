// lib/auto-handoff/calibration.js — the shared policy of the resource calibration: when an attempt is due (the clock that paces it, which a fall in the epoch's main calls neither clears nor hastens, and the pause rule), the tail that asks the model for tiers, what a reply states, the batch a reply comes to under the anchor it was asked at, the switch and the refusal of the model's own scoring tools.
// The call, the readings around the apply, the clock's storage and the write are the host's: this module takes the clock, the watcher's readings and the reply's text as values and gives the next clock back.
import { BR_AMBER, walletIntervalFor } from '../bill-regret.js';
import { computeFullCarryBurnRate } from '../rate-lamp.js';
import { realPathOf } from '../real-path.js';
import { SCORE_TIERS } from '../resource-key.js';
import { isScoreMap, scoreBatchOf, scoreCandidatesText } from '../wire.js';
import { phaseOf } from './phase.js';

// The tiers and the resources are what `get_score_candidates` answers (`scoreCandidatesText`), and the batch is the one `apply_scores` takes.
const TAIL_TEMPLATE = `Scoring checkpoint. Do not continue the work and call no tool: decide from this conversation which tier each resource listed below needs.

When this conversation is compacted, each resource listed below stays in the compacted context at the tier you give it. Give each resource the tier that holds what the user's line of work will read of it in any of its remaining steps, its later stages included, not only the step at hand; a brief, plan or spec in this conversation names what those stages will open. N is for a resource that line of work will not open again. That line of work is the one the user's requests are on: a request reported done stays part of it until the user turns to other work, since the user's check, correction or next stage of it reads what it read. Waiting for a report, running a verification or any other passing step is part of it, never a goal of its own.

{candidates}

Reply with one JSON object, as plain text and nothing else, with no code fence, whose keys are "scores" and, optionally, "others", and no other. The list above is every resource the context holds now; one it does not show is already out and takes no tier. "scores" gives the tier of each resource you set under its key copied from its line above, once each. "others" is one of ${SCORE_TIERS.join(', ')}: every listed resource "scores" leaves out is set to it, and a resource "scores" names keeps the tier you gave it; without "others", the resources "scores" leaves out keep the tier they count at now. A skill is kept whole or not at all: any tier but A, named or taken from "others", leaves it out. To keep one file at S and one skill whole while every other resource is set to N, reply {"scores": {"lib/a.js": "S", "skill:tdd": "A"}, "others": "N"}; to move those two alone, reply {"scores": {"lib/a.js": "S", "skill:tdd": "A"}}. When you cannot tell which resources the line of work needs, reply the JSON value null and nothing is changed.`;

/** How many main calls of the open Context Epoch a session adds between two calibration attempts when it reads in nothing the calibration has not judged. */
export const BUCKET_SCORE_INTERVAL_CALLS = 20;

/** The count `BUCKET_SCORE_INTERVAL_CALLS` stands for, for a session whose inner mode is on. */
export const BUCKET_SCORE_INNER_INTERVAL_CALLS = 40;

/** The laps of the wallet's own clock that the baseline's unscored growth may misstate before it alone fills the calibration clock: each main call adds the lap-fraction it misstates over this. */
export const BUCKET_SCORE_CLOCK_TOLERANCE = 0.1;

// The rule an attempt's start record names, whichever rule triggered it.
const PAUSE_RULE = 'pause';
const CLOCK_RULE = 'clock';

/**
 * What one measured step gives the clock: the baseline `B` the calibration is judged against, the resources' share of it, the stock, the C ratio and the interval's exchange fraction. Null where the step gives none of them: no baseline stamp yet, a stock or ratio that is no number, a baseline under its dead. It is also what the watcher table reads on either side of a seal (`sealReading`).
 * @param {{ getStatus: Function, getBucketData: Function }} watcher
 * @returns {{ B: number, resources: number, L: number, cRatio: number, mfLocal: (number|null) }|null}
 */
export function clockReadingOf(watcher) {
  const { L, cRatio, rateLamp } = watcher.getStatus();
  const { bDefault, dead } = watcher.getBucketData();
  const usable = [L, bDefault, dead, cRatio].every(Number.isFinite) && bDefault > 0 && bDefault >= dead && cRatio > 0;
  return usable ? { B: bDefault, resources: bDefault - dead, L, cRatio, mfLocal: rateLamp.mfLocal } : null;
}

// The clock as a new epoch or a first sight begins it: `calls` the main calls it counts from, no growth unscored, no base to read growth against until a reading gives one, no pause attempted yet, `noted` the seals of the epoch it has taken in, and no seal's level to read growth above (`sealed`).
const freshClock = (epoch, calls, noted) => ({ epoch, anchor: calls, judged: calls, extra: 0, unscored: 0, base: null, paused: null, noted, sealed: null });

// The seals the table has recorded that the clock has not taken in. One that lowered the baseline leaves the level the resources stood at as it began, the higher of it and one already standing, and the main calls the epoch had taken behind it. A seal with no reading on either side shows no fall, and none stands for it.
function noteSeals(clock, seals) {
  for (const { calls, before, after } of seals.slice(clock.noted)) {
    if (before !== null && after !== null && after.B < before.B) clock.sealed = { level: Math.max(clock.sealed?.level ?? -Infinity, before.resources), calls };
  }
  clock.noted = seals.length;
}

// What a reading at `calls` main calls adds to the growth no calibration has judged. The file the model reads again after a seal is not growth: the level before the fall is the floor the rise is counted above, until a reading reaches it. A reading that no main call past the seal stands behind is the fall's own, and moves nothing.
function priced(clock, { resources }, calls) {
  const { sealed } = clock;
  if (sealed !== null && calls <= sealed.calls) return false;
  const floor = sealed === null ? clock.base : Math.max(sealed.level, clock.base ?? sealed.level);
  if (floor !== null) clock.unscored += Math.max(0, resources - floor);
  if (sealed !== null && resources >= sealed.level) clock.sealed = null;
  clock.base = resources;
  return true;
}

/**
 * Whether a calibration attempt is due at this step, and the clock after the judgement. The clock is the host's, one per watcher and in its process alone: it starts over with the process, so the log's records read as no memory of an attempt. `held` is the clock the host stored last, null or undefined where it has stored none for the watcher; the host stores the clock returned, whatever `due` is.
 *
 * The rules, in this order, at most one attempt a step:
 * 1. The pause. While the handoff's phase (`phaseOf` of `view`) is `paused` or `ready`, the pause is attempted once, at its first step: the clock keeps the seq the pause started at, so a failed attempt, a request the call port skipped, a bucket with no candidate and a ready handoff are not asked again. No other rule is judged in a pause, and `reading` is not called.
 * 2. The clock. At each step `reading()` is taken: what the resources add to `B` over the base the last reading left is added to the growth no calibration has judged, `U`, and the base moves to this reading. The rise of a file the model reads again after an inner seal is no growth: a seal of the epoch whose readings show the baseline lower after it than before it leaves the resources as they stood before it as the floor the rise is counted above, until a reading reaches that level; a second such seal before then keeps the higher level, a new epoch drops it, an attempt leaves it, and a seal with no reading on either side leaves none. A reading no main call past the latest such seal stands behind is the seal's own and moves neither `U` nor the base nor the error; its calls count in the interval. Where the main calls fell since the last judgement, as a rewind within an epoch leaves them, `anchor` and `judged` fall by as much, so the interval's share already made and the error's stand. The clock adds `Δ` times a call's share of the interval and of the error, `Δ` the main calls since the last judgement and zero where they fell: `1 / interval` of a lap for the interval, `BUCKET_SCORE_INNER_INTERVAL_CALLS` where the session's inner mode is on and `BUCKET_SCORE_INTERVAL_CALLS` where it is not, and for the error the phase a call misses, in laps of the wallet's own clock, by a baseline that leaves `U` out against one that holds it, over `BUCKET_SCORE_CLOCK_TOLERANCE`. That phase is the difference of `computeFullCarryBurnRate` over `B − U` and over `B` as both `B_post` and `B_rebuild`, over `walletIntervalFor(mfLocal, BR_AMBER)`: zero for a stock no higher than `B − U`. A step with no reading, or whose `B − U` is not positive, adds the interval's share alone and moves neither `U` nor the base when it has no reading. The clock triggers when it reaches a lap.
 *
 * An attempt of either rule restarts the clock and the unscored growth from the calls the watcher holds, and the base from the reading after its settlement (`calibrationAttempted`). A watcher first seen starts from the calls, the seals and the reading it holds, owing neither; a new epoch counts its calls from zero and takes the reading it opens with as its base. A host that judges nothing leaves its clock as it is, so the calls it let pass are counted at the first judgement after.
 *
 * A reader that throws leaves the clock the host stored as it was: the judgement is not made, and the next step makes it over the calls since.
 *
 * @param {object|null|undefined} held
 * @param {object} view the handoff view (`phaseOf`)
 * @param {{ epoch: number, calls: number, seals: { calls: number, before: (object|null), after: (object|null) }[], innerMode: boolean, cwd: string,
 *   anchor: unknown, reading: () => ({ B: number, resources: number, L: number, cRatio: number, mfLocal: (number|null) }|null), candidates: () => object[] }} step
 *   `reading` is the clock's reading of the latest measured step, taken at the steps that need it (`clockReadingOf`); `candidates` the resources the request lists (`listed` of `scoreChoices`), taken once an attempt is due; `anchor` what the watcher gives as the Context Epoch the attempt is asked in (`epochAnchor`)
 * @returns {{ clock: object, due: null|{ rule: 'pause'|'clock', figures: (object|undefined), candidates: object[], tail: (string|null), anchor: unknown } }}
 *   `figures` is the clock as the attempt finds it, `{ interval, anchor, unscored, extra, B, L, watermark }` each null where the step took no reading or no seal's level stands, for the clock rule alone; `tail` is null where there is no candidate to ask about, and the attempt is spent without a request
 */
export function calibrationDue(held, view, { epoch, calls, seals, innerMode, cwd, anchor, reading, candidates }) {
  let clock;
  if (held === null || held === undefined) clock = freshClock(epoch, calls, seals.length);
  else if (held.epoch !== epoch) clock = freshClock(epoch, 0, 0);
  else clock = { ...held };
  noteSeals(clock, seals);
  // The attempt a rule triggers: the clock and the growth restart from the calls the watcher holds now, and the base waits for the reading after the settlement. A seal's fall is no part of the clock, so the attempt leaves it standing.
  const asked = (rule, paused, figures) => {
    const listed = candidates();
    return {
      clock: { ...clock, anchor: calls, judged: calls, extra: 0, unscored: 0, base: null, paused },
      due: { rule, figures, candidates: listed, tail: listed.length === 0 ? null : scoreTailOf(listed, cwd), anchor },
    };
  };
  const { phase, pauseSeq } = phaseOf(view);
  if (phase === 'paused' || phase === 'ready') return clock.paused === pauseSeq ? { clock, due: null } : asked(PAUSE_RULE, pauseSeq);
  // Calls that fell move the interval's start with them, so the progress the clock has made stands.
  if (calls < clock.judged) {
    clock.anchor += calls - clock.judged;
    clock.judged = calls;
  }
  const delta = calls - clock.judged;
  clock.judged = calls;
  const read = reading();
  if (read !== null && priced(clock, read, calls)) {
    const { B, L, cRatio, mfLocal } = read;
    const rest = B - clock.unscored;
    if (rest > 0) {
      const missed = computeFullCarryBurnRate({ L_read: L, B_post: rest, B_rebuild: rest, cRatio })
        - computeFullCarryBurnRate({ L_read: L, B_post: B, B_rebuild: B, cRatio });
      clock.extra += delta * missed / walletIntervalFor(mfLocal, BR_AMBER) / BUCKET_SCORE_CLOCK_TOLERANCE;
    }
  }
  // The interval's share is counted in calls, so a session that reads in nothing is due at exactly the interval whatever the float sum of its shares would be.
  const interval = innerMode ? BUCKET_SCORE_INNER_INTERVAL_CALLS : BUCKET_SCORE_INTERVAL_CALLS;
  if ((calls - clock.anchor) / interval + clock.extra < 1) return { clock, due: null };
  return asked(CLOCK_RULE, clock.paused, { interval, anchor: clock.anchor, unscored: clock.unscored, extra: clock.extra, B: read?.B ?? null, L: read?.L ?? null, watermark: clock.sealed?.level ?? null });
}

/** The clock once an attempt came back, whatever it came to but a throw, a request not made included: its base is the reading then, or none when the reading gives none, to be read by the next step. */
export const calibrationAttempted = (clock, reading) => ({ ...clock, base: reading()?.resources ?? null });

/** The tail message of the call over `candidates`, as the `listed` of `scoreChoices` lists them, each file written from `cwd`, the session's working directory. DSH reads `~` as a directory's name, so no home directory shortens a path here. */
export const scoreTailOf = (candidates, cwd) => TAIL_TEMPLATE.replace('{candidates}', () => scoreCandidatesText(candidates, { cwd }));

/**
 * What a reply's text states: `null` for the JSON value null, which scores nothing, `{ scores, others }` for an object of a `scores` map and an optional `others` of a tier of `SCORE_TIERS` and no other key, `others` undefined where it is absent, and undefined for any other text.
 * It is the whole text as JSON: no code fence, no text beside the value and no repair of a syntax that fails. An entry of `scores` is the formal score's to judge, so a key it does not hold or a value outside the vocabulary reaches it as written.
 */
export function scoreReplyOf(text) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (parsed === null) return null;
  if (typeof parsed !== 'object' || Array.isArray(parsed)) return undefined;
  const keys = Object.keys(parsed);
  const { scores, others } = parsed;
  const envelope = keys.includes('scores') && keys.every(key => key === 'scores' || key === 'others');
  return envelope && isScoreMap(scores) && (others === undefined || SCORE_TIERS.includes(others)) ? { scores, others } : undefined;
}

/**
 * What a reply to the calibration's request comes to before any resource is read: `{ kind: 'invalid' }` for a text that states no scores, `{ kind: 'unscored' }` for the JSON value null, and `{ kind: 'apply', reply, anchor }` for scores, with the `anchor` of the Context Epoch the request was asked in, which the automatic write is taken under (`applyCalibration` of the watcher). The batch of an `apply` is `calibrationBatchOf`.
 *
 * @param {unknown} anchor what the watcher gave when the request was composed (`epochAnchor`)
 * @param {string|undefined} replyText
 */
export function calibrationSettle(anchor, replyText) {
  const reply = scoreReplyOf(replyText);
  if (reply === undefined) return { kind: 'invalid' };
  if (reply === null) return { kind: 'unscored' };
  return { kind: 'apply', reply, anchor };
}

/** The batch the formal score takes for the `reply` of an `apply` (`scoreBatchOf` over the `candidates` the request listed and the resources the watcher `held` now, each file written from `cwd`). */
export const calibrationBatchOf = (reply, { candidates, held, cwd }) => scoreBatchOf(reply.scores, reply.others, { listed: candidates, held }, { cwd }, realPathOf).batch;

/** Whether the calibration is on: the user's saved switch, or the automatic handoff, which needs the tiers it keeps scored and leaves the saved value as it is. */
export const calibrationEnabled = settings => settings?.bucketScoreCalibration === true || settings?.autoHandoff === true;

/** What the model's own scoring tools (`get_score_candidates`, `apply_scores`) answer while the calibration is on (`enabled`): the refusal text, and null where they are free to run. */
export const scoringToolRefusal = enabled => (enabled
  ? 'Automatic resource scoring is enabled. Skip this scoring step and do not retry. If preparing a handoff, continue with the current resource tiers.'
  : null);
