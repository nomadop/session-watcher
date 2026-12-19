// dsh/src/bucket-score.js — the calibration of a session's resource scores at the `agent/pre-step` checkpoints: at each step the policy decides whether a rule triggers an attempt, and an attempt asks the session's own model, over the history the step opens with, which tier each held resource still needs, and applies the answer as the formal score.
// It knows no Cordis and imports no DSH package: the stream values reach it by parameter, and the watcher and the services by the host.
import { BR_AMBER, walletIntervalFor } from '../../lib/bill-regret.js';
import { BUCKET_SCORE_PURPOSE } from '../../lib/inner-seal/call-record.js';
import { computeFullCarryBurnRate } from '../../lib/rate-lamp.js';
import { realPathOf } from '../../lib/real-path.js';
import { SCORE_TIERS } from '../../lib/resource-key.js';
import { isScoreMap, scoreBatchOf, scoreCandidatesText } from '../../lib/wire.js';
import { handoffPhaseOf } from './handoff-phase.js';
import { cancelCauseText, closeCall, streamFailureOf } from './session-call.js';
import { hostDiagnostic, writeDiagnostic } from './watcher-table.js';

/** How many main calls of the open Context Epoch a session adds between two calibration attempts when it reads in nothing the calibration has not judged. */
export const BUCKET_SCORE_INTERVAL_CALLS = 20;

/** The count `BUCKET_SCORE_INTERVAL_CALLS` stands for, for a session whose inner mode is on. */
export const BUCKET_SCORE_INNER_INTERVAL_CALLS = 40;

/** The laps of the wallet's own clock that the baseline's unscored growth may misstate before it alone fills the calibration clock: each main call adds the lap-fraction it misstates over this. */
export const BUCKET_SCORE_CLOCK_TOLERANCE = 0.1;

// The tiers and the resources are what `get_score_candidates` answers (`scoreCandidatesText`), and the batch is the one `apply_scores` takes.
const TAIL_TEMPLATE = `Scoring checkpoint. Do not continue the work and call no tool: decide from this conversation which tier each resource listed below needs.

When this conversation is compacted, each resource listed below stays in the compacted context at the tier you give it. Give each resource the tier that holds what the user's line of work will read of it in any of its remaining steps, its later stages included, not only the step at hand; a brief, plan or spec in this conversation names what those stages will open. N is for a resource that line of work will not open again. That line of work is the one the user's requests are on: a request reported done stays part of it until the user turns to other work, since the user's check, correction or next stage of it reads what it read. Waiting for a report, running a verification or any other passing step is part of it, never a goal of its own.

{candidates}

Reply with one JSON object, as plain text and nothing else, with no code fence, whose keys are "scores" and, optionally, "others", and no other. The list above is every resource the context holds now; one it does not show is already out and takes no tier. "scores" gives the tier of each resource you set under its key copied from its line above, once each. "others" is one of ${SCORE_TIERS.join(', ')}: every listed resource "scores" leaves out is set to it, and a resource "scores" names keeps the tier you gave it; without "others", the resources "scores" leaves out keep the tier they count at now. A skill is kept whole or not at all: any tier but A, named or taken from "others", leaves it out. To keep one file at S and one skill whole while every other resource is set to N, reply {"scores": {"lib/a.js": "S", "skill:tdd": "A"}, "others": "N"}; to move those two alone, reply {"scores": {"lib/a.js": "S", "skill:tdd": "A"}}. When you cannot tell which resources the line of work needs, reply the JSON value null and nothing is changed.`;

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

// Wording for reported outcomes; a refusal or a failure adds its reason.
const DIAGNOSTIC_WORDS = { unchanged: 'unchanged', unscored: 'unscored', invalid: 'invalid reply', cancelled: 'cancelled' };
const diagnosticOf = ({ outcome, reason }) => DIAGNOSTIC_WORDS[outcome] ?? `${outcome === 'rejected' ? 'refused whole' : 'failed'}: ${reason}`;

const finiteOrNull = value => (Number.isFinite(value) ? value : null);

function readingOf(watcher) {
  const { u } = watcher.getStatus();
  const { bDefault, dead } = watcher.getBucketData();
  // A step with no baseline stamp can report zero even after the dead has been anchored.
  const resources = bDefault >= dead ? finiteOrNull(bDefault - dead) : null;
  return { tiers: new Map(watcher.scoreCandidates().map(({ key, tier }) => [key, tier])), resources, u: finiteOrNull(u) };
}

const changeOf = (before, after) => ({
  tiers: [...after.tiers].filter(([key, tier]) => before.tiers.get(key) !== tier).map(([key, tier]) => ({ key, from: before.tiers.get(key), to: tier })),
  resources: { before: before.resources, after: after.resources },
  u: { before: before.u, after: after.u },
});

// The start of an attempt a rule triggers, whichever rule: the rule's name goes in the attempt's start record.
const PAUSE_RULE = 'pause';
const CLOCK_RULE = 'clock';

/**
 * What one measured step gives the clock: the baseline `B` the calibration is judged against, the resources' share of it, the stock, the C ratio and the interval's exchange fraction. Null where the step gives none of them: no baseline stamp yet, a stock or ratio that is no number, a baseline under its dead. It is also what the watcher table reads on either side of a seal (`sealReading`).
 * @returns {{ B: number, resources: number, L: number, cRatio: number, mfLocal: (number|null) }|null}
 */
export function clockReadingOf(watcher) {
  const { L, cRatio, rateLamp } = watcher.getStatus();
  const { bDefault, dead } = watcher.getBucketData();
  const usable = [L, bDefault, dead, cRatio].every(Number.isFinite) && bDefault > 0 && bDefault >= dead && cRatio > 0;
  return usable ? { B: bDefault, resources: bDefault - dead, L, cRatio, mfLocal: rateLamp.mfLocal } : null;
}

// The state of a watcher's clock as a new epoch or a first sight begins it: `calls` the main calls it counts from, no growth unscored, no base to read growth against until a reading gives one, no pause attempted yet, `noted` the seals of the epoch it has taken in, and no seal's level to read growth above (`sealed`).
const freshState = (epoch, calls, noted) => ({ epoch, anchor: calls, judged: calls, extra: 0, unscored: 0, base: null, paused: null, noted, sealed: null });

/**
 * The listener for `agent/pre-step`.
 * After the other listeners answered (`next()`), an `enter` decision of a step not cancelled, with the switch on (`enabled`), is judged by the policy of the session's watcher, which is ready: the decision is the one `next()` answered, whatever the attempt comes to, and nothing is written after it is returned. A rule that triggers asks the model for the tiers of the watcher's candidates and applies a valid reply as the formal score, all within this pre-step. The step does not wait for any listener outside this one: what the gate asks later in it decides nothing here.
 * The policy keeps its state in this process alone, one per watcher, and judges the rules in this order, at most one attempt a step:
 * 1. The pause. While the handoff's phase (`handoffPhaseOf`) is `paused` or `ready`, the pause is attempted once, at its first step: the process keeps the seq the pause started at, so a failed attempt, a bucket with no candidate and a ready handoff are not asked again, and a process that starts over asks again. No other rule is judged in a pause.
 * 2. The clock. At each step, the latest measured step's reading (`getStatus` and `getBucketData`, `clockReadingOf`) is taken: what the resources add to `bDefault` over the base the last reading left is added to the growth no calibration has judged, `U`, and the base moves to this reading. The rise of a file the model reads again after an inner seal is no growth: a seal of the epoch (`seals` of `progressOf`) whose readings show the baseline lower after it than before it leaves the resources as they stood before it as the floor the rise is counted above, until a reading reaches that level; a second such seal before then keeps the higher level, a new epoch drops it, an attempt leaves it, and a seal with no reading on either side leaves none. A reading no main call past the latest such seal stands behind is the seal's own and moves neither `U` nor the base nor the error; its calls count in the interval. The clock adds `Δ` times a call's share of the interval and of the error, `Δ` the main calls since the last judgement: `1 / interval` of a lap for the interval, `BUCKET_SCORE_INNER_INTERVAL_CALLS` where the session's inner mode is on (`innerModeOn`, answered at each judgement) and `BUCKET_SCORE_INTERVAL_CALLS` where it is not, and for the error the phase a call misses, in laps of the wallet's own clock, by a baseline that leaves `U` out against one that holds it, over `BUCKET_SCORE_CLOCK_TOLERANCE`. That phase is the difference of `computeFullCarryBurnRate` over `B − U` and over `B` as both `B_post` and `B_rebuild`, over `walletIntervalFor(mfLocal, BR_AMBER)`: zero for a stock no higher than `B − U`. A step with no reading, or whose `B − U` is not positive, adds the interval's share alone and moves neither `U` nor the base when it has no reading. The clock triggers when it reaches a lap.
 * An attempt of either rule restarts the clock and the unscored growth from the calls the watcher holds, whatever it comes to, and the base from the reading after its settlement, or from the next reading when none can be taken. A watcher first seen starts from the calls, the seals and the reading it holds, owing neither; a new epoch counts its calls from zero and takes the reading it opens with as its base. A switch that is off judges nothing and leaves the state as it is, so the calls it let pass are counted at the first judgement after it.
 * The start record of an attempt names its rule and the main calls it started after, `{ calls, rule }`; the clock's adds the clock as it stood at the trigger, `clock: { interval, anchor, unscored, extra, B, L, watermark }`, each figure null where the step took no reading or no seal's level stands.
 * The attempt carries the messages its step took (`payload.messages`) after the history, so the host's auxiliary-call entry cancels it, as it does a request with unpublished input, when the user stops while it is out. A reading that cannot be taken is a failed judgement: one diagnostic line, no attempt, and the step goes on. The readings around the formal apply are best effort.
 * @param {{ enabled: () => boolean, innerModeOn: (sessionId: string) => boolean,
 *   progressOf: (sessionId: string) => ({ watcher: object, epoch: number, calls: number, seals: { calls: number, before: (object|null), after: (object|null) }[] }|null),
 *   eventFacts: (sessionId: string) => (Map<number, object>|null),
 *   sessionCall: Function, kit: object, publish: (sessionId: string) => void }} services
 * @returns {Function} the listener
 */
export function createBucketScore({ enabled, innerModeOn, progressOf, eventFacts, sessionCall, kit, publish }) {
  // The clock of each watcher, in this process alone.
  const states = new WeakMap();

  // The calls the clock's interval holds, read at each judgement: the session's mode may turn on or off between two of them.
  const intervalOf = sessionId => (innerModeOn(sessionId) ? BUCKET_SCORE_INNER_INTERVAL_CALLS : BUCKET_SCORE_INTERVAL_CALLS);

  // The seals the table has recorded that the state has not taken in. One that lowered the baseline leaves the level the resources stood at as it began, the higher of it and one already standing, and the main calls the epoch had taken behind it. A seal with no reading on either side shows no fall, and none stands for it.
  function noteSeals(state, seals) {
    for (const { calls, before, after } of seals.slice(state.noted)) {
      if (before !== null && after !== null && after.B < before.B) state.sealed = { level: Math.max(state.sealed?.level ?? -Infinity, before.resources), calls };
    }
    state.noted = seals.length;
  }

  // What a reading at `calls` main calls adds to the growth no calibration has judged. The file the model reads again after a seal is not growth: the level before the fall is the floor the rise is counted above, until a reading reaches it. A reading that no main call past the seal stands behind is the fall's own, and moves nothing.
  function priced(state, { resources }, calls) {
    const { sealed } = state;
    if (sealed !== null && calls <= sealed.calls) return false;
    const floor = sealed === null ? state.base : Math.max(sealed.level, state.base ?? sealed.level);
    if (floor !== null) state.unscored += Math.max(0, resources - floor);
    if (sealed !== null && resources >= sealed.level) state.sealed = null;
    state.base = resources;
    return true;
  }

  // The rule that triggers at this step with what its attempt starts from, or null; the judgement moves the state it judges by.
  function judge(session) {
    const read = progressOf(session.id);
    if (read === null) return null;
    const { watcher, epoch, calls, seals } = read;
    let state = states.get(watcher);
    if (state === undefined || state.epoch !== epoch) {
      state = state === undefined ? freshState(epoch, calls, seals.length) : freshState(epoch, 0, 0);
      states.set(watcher, state);
    }
    noteSeals(state, seals);
    const { phase, pauseSeq } = handoffPhaseOf(eventFacts(session.id), session.surface.nodes);
    if (phase === 'paused' || phase === 'ready') return state.paused === pauseSeq ? null : started(state, read, PAUSE_RULE, pauseSeq);
    const delta = calls - state.judged;
    state.judged = calls;
    const reading = clockReadingOf(watcher);
    if (reading !== null && priced(state, reading, calls)) {
      const { B, L, cRatio, mfLocal } = reading;
      const held = B - state.unscored;
      if (held > 0) {
        const missed = computeFullCarryBurnRate({ L_read: L, B_post: held, B_rebuild: held, cRatio })
          - computeFullCarryBurnRate({ L_read: L, B_post: B, B_rebuild: B, cRatio });
        state.extra += delta * missed / walletIntervalFor(mfLocal, BR_AMBER) / BUCKET_SCORE_CLOCK_TOLERANCE;
      }
    }
    // The interval's share is counted in calls, so a session that reads in nothing is due at exactly the interval whatever the float sum of its shares would be.
    const interval = intervalOf(session.id);
    if ((calls - state.anchor) / interval + state.extra < 1) return null;
    // The clock as the attempt finds it, which the restart below wipes; a reading that cannot be taken leaves its figures null.
    const clock = { interval, anchor: state.anchor, unscored: state.unscored, extra: state.extra, B: reading?.B ?? null, L: reading?.L ?? null, watermark: state.sealed?.level ?? null };
    return started(state, read, CLOCK_RULE, state.paused, clock);
  }

  // The attempt a rule triggers: the clock and the growth restart from the calls the watcher holds now, and the base waits for the reading after the settlement. A seal's fall is no part of the clock, so the attempt leaves it standing.
  function started(state, { watcher, epoch, calls }, rule, pauseSeq = state.paused, clock) {
    Object.assign(state, { anchor: calls, judged: calls, extra: 0, unscored: 0, base: null, paused: pauseSeq });
    return { state, rule, watcher, epoch, calls, clock };
  }

  // The attempt's end, `{ outcome, reason, usage, change? }`, and the usage its call reported, or null where it made no request.
  function attempt({ rule, clock, watcher, epoch, calls, session, signal, modelSelection, claimedMessages }) {
    const candidates = watcher.scoreChoices().listed;
    if (candidates.length === 0) return null;
    const { cwd } = session.header;
    return sessionCall({
      session, index: eventFacts(session.id), selection: modelSelection, tailText: scoreTailOf(candidates, cwd), purpose: BUCKET_SCORE_PURPOSE,
      signal, claimedMessages, start: { score: clock === undefined ? { calls, rule } : { calls, rule, clock } },
    }, (call, callSignal) => {
      const { usage, recording } = call;
      // The attempt closes with the stream as it stood and the end its business came to; the formal apply, where there was one, came before.
      const closed = (end) => {
        closeCall({ session, recording, purpose: BUCKET_SCORE_PURPOSE, answer: call, ...end });
        return { ...end, usage };
      };
      if (callSignal.aborted) return closed({ outcome: 'cancelled', reason: cancelCauseText(callSignal.reason, kit.errorChain) });
      const failure = streamFailureOf(call);
      if (failure !== null) return closed({ outcome: 'failed', reason: failure });
      const reply = scoreReplyOf(call.text);
      if (reply === undefined) return closed({ outcome: 'invalid' });
      if (reply === null) return closed({ outcome: 'unscored' });
      const live = progressOf(session.id);
      if (live?.watcher !== watcher || live.epoch !== epoch) return closed({ outcome: 'failed', reason: 'the calibration no longer belongs to the open context epoch' });
      // A reading is detail of the record, best effort: one that cannot be taken is one line and costs the record's change alone, never the apply or its end.
      const read = () => {
        try {
          return readingOf(watcher);
        } catch (error) {
          writeDiagnostic(session.id, hostDiagnostic('bucket_score_reading_failed', error));
          return null;
        }
      };
      let applied;
      let change;
      try {
        // One synchronous stretch: nothing writes the score between the readings and the apply.
        const before = read();
        applied = watcher.applyScores(scoreBatchOf(reply.scores, reply.others, { listed: candidates, held: watcher.scoreCandidates() }, { cwd }, realPathOf).batch);
        const after = applied.changed && before !== null ? read() : null;
        if (after !== null) change = changeOf(before, after);
      } catch (error) {
        return closed({ outcome: 'failed', reason: kit.errorChain(error) });
      }
      const { changed, rejected } = applied;
      if (rejected.length > 0) return closed({ outcome: 'rejected', reason: [...new Set(rejected.map(({ code }) => code))].join(', ') });
      if (changed) publish(session.id);
      return closed({ outcome: changed ? 'applied' : 'unchanged', ...(changed ? { change } : {}) });
    });
  }

  // The judgement and the attempt of one step: an outcome other than applied is one diagnostic line and nothing is thrown.
  async function run({ session, signal, modelSelection, claimedMessages = [] }) {
    let outcome = null;
    try {
      const owed = judge(session);
      if (owed === null) return;
      outcome = await attempt({ ...owed, session, signal, modelSelection, claimedMessages });
      owed.state.base = clockReadingOf(owed.watcher)?.resources ?? null;
    } catch (error) {
      outcome = { outcome: 'failed', reason: kit.errorChain(error), usage: null };
    }
    if (outcome !== null && outcome.outcome !== 'applied') writeDiagnostic(session.id, hostDiagnostic('bucket_score', outcome.usage === null ? diagnosticOf(outcome) : `${diagnosticOf(outcome)}; usage ${JSON.stringify(outcome.usage)}`));
  }

  const listener = async (payload, next) => {
    const decision = await next();
    const { agent, signal, modelSelection, messages } = payload;
    if (decision.kind !== 'enter' || signal.aborted || !enabled()) return decision;
    await run({ session: agent.session, signal, modelSelection, claimedMessages: messages });
    return decision;
  };

  return listener;
}
