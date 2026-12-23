// dsh/src/bucket-score.js — the DSH ports of the calibration of a session's resource scores (`lib/auto-handoff/calibration.js`): at each `agent/pre-step` checkpoint the policy decides from the handoff view, the watcher's readings and the clock this module keeps for each watcher whether an attempt is due, and an attempt asks the session's own model, over the history the step opens with, which tier each held resource still needs, and applies the answer as the formal score.
// When an attempt is due, what it asks, what a reply comes to and the clock's every transition are the policy's; this module stores the clock, sends the request through the `auxCall` port, reads the tiers around the apply for the record and writes the diagnostic. It knows no Cordis and imports no DSH package: the stream values reach it by parameter, and the watcher and the services by the host.
import { calibrationAttempted, calibrationBatchOf, calibrationDue, calibrationSettle, clockReadingOf } from '../../lib/auto-handoff/calibration.js';
import { compose } from '../../lib/auto-handoff/compose.js';
import { BUCKET_SCORE_PURPOSE } from '../../lib/inner-seal/call-record.js';
import { closeCall } from './session-call.js';
import { hostDiagnostic, writeDiagnostic } from './watcher-table.js';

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

const STALE_REASON = 'the calibration no longer belongs to the open context epoch';

/**
 * The listener for `agent/pre-step`.
 * After the other listeners answered (`next()`), an `enter` decision of a step not cancelled, with the switch on (`enabled`), is judged by `calibrationDue` over the session's handoff view and the readings of the session's watcher: the decision is the one `next()` answered, whatever the attempt comes to, and nothing is written after it is returned. An attempt that is due asks the model for the tiers of the watcher's candidates and applies a valid reply as the formal score, all within this pre-step. The step does not wait for any listener outside this one: what the gate asks later in it decides nothing here.
 * The clock is kept in this process alone, one per watcher, and stored as `calibrationDue` returns it; an attempt that returns, its request skipped by the call port or never made included, leaves the clock's base at the reading after it (`calibrationAttempted`), and one that throws does not. No handoff view, no judgement: the clock is left as it is.
 * The start record of an attempt names its rule and the main calls it started after, `{ calls, rule }`; the clock rule's adds the clock as it stood at the trigger (`clock`).
 * The attempt carries the messages its step took (`payload.messages`) after the history, so the host's auxiliary-call entry cancels it, as it does a request with unpublished input, when the user stops while it is out. A reading that cannot be taken is a failed judgement: one diagnostic line, no attempt, and the step goes on. The readings around the formal apply are best effort. A candidate read that fails spends the attempt like a request that fails. A call port that skips the request (`skipped`) leaves no outcome: the attempt is spent and nothing is reported.
 * @param {{ enabled: () => boolean, innerModeOn: (sessionId: string) => boolean,
 *   progressOf: (sessionId: string) => ({ watcher: object, epoch: number, calls: number, seals: { calls: number, before: (object|null), after: (object|null) }[] }|null),
 *   handoffView: (session: object) => (object|null),
 *   auxCall: (request: object, settle: (result: object, native: (object|null)) => unknown) => Promise<unknown>, kit: object, publish: (sessionId: string) => void }} services
 * @returns {Function} the listener
 */
export function createBucketScore({ enabled, innerModeOn, progressOf, handoffView, auxCall, kit, publish }) {
  // The clock of each watcher, in this process alone.
  const clocks = new WeakMap();

  // The attempt's end, `{ outcome, reason, usage, change? }`, and the usage its call reported, or null where it made no request.
  function attempt({ due, watcher, calls, session, handoff, signal, modelSelection, claimedMessages }) {
    const { rule, figures, candidates, tail: asked, anchor } = due;
    if (asked === null) return null;
    const { cwd } = session.header;
    // The history stops where a handoff in its pause began, read from the view as the call is made.
    const { cut, tail, purpose, selection } = compose(handoff, { purpose: BUCKET_SCORE_PURPOSE, tail: asked, selection: modelSelection });
    return auxCall({
      session, selection, cut, tail, purpose,
      signal, claimedMessages, start: { score: figures === undefined ? { calls, rule } : { calls, rule, clock: figures } },
    }, (result, native) => {
      if (result.kind === 'skipped') return null;
      const { call, recording } = native;
      const usage = result.usage ?? null;
      // The attempt closes with the stream as it stood and the end its business came to; the formal apply, where there was one, came before.
      const closed = (end) => {
        closeCall({ session, recording, purpose: BUCKET_SCORE_PURPOSE, answer: call, ...end });
        return { ...end, usage };
      };
      if (result.kind === 'failed') return closed({ outcome: result.cancelled ? 'cancelled' : 'failed', reason: result.reason });
      const settled = calibrationSettle(anchor, result.text);
      if (settled.kind !== 'apply') return closed({ outcome: settled.kind });
      if (progressOf(session.id)?.watcher !== watcher) return closed({ outcome: 'failed', reason: STALE_REASON });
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
        applied = watcher.applyCalibration(calibrationBatchOf(settled.reply, { candidates, held: watcher.scoreCandidates(), cwd }), settled.anchor);
        if (applied.stale) return closed({ outcome: 'failed', reason: STALE_REASON });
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
      const handoff = handoffView(session);
      if (handoff === null) return;
      const read = progressOf(session.id);
      if (read === null) return;
      const { watcher, epoch, calls, seals } = read;
      const reading = () => clockReadingOf(watcher);
      // A failed read spends the attempt the clock has started, and is reported after it, as the failure of the attempt.
      let candidateError = null;
      const judged = calibrationDue(clocks.get(watcher), handoff, {
        epoch, calls, seals, innerMode: innerModeOn(session.id), cwd: session.header.cwd, anchor: watcher.epochAnchor(), reading, candidates: () => {
          try {
            return watcher.scoreChoices().listed;
          } catch (error) {
            candidateError = error;
            return [];
          }
        },
      });
      clocks.set(watcher, judged.clock);
      if (candidateError !== null) throw candidateError;
      if (judged.due === null) return;
      outcome = await attempt({ due: judged.due, watcher, calls, session, handoff, signal, modelSelection, claimedMessages });
      // An epoch that began while the attempt was out has its own clock, which the reading does not belong to.
      const latest = clocks.get(watcher);
      if (latest.epoch === epoch) clocks.set(watcher, calibrationAttempted(latest, reading));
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
