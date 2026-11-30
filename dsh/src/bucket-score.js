// dsh/src/bucket-score.js — the calibration of a session's resource scores at the `agent/pre-step` checkpoints: it counts the main calls of the open Context Epoch of the session's Source, and once the interval has passed asks the session's own model, over the history the step opens with, which tier each held resource still needs, and applies the answer as the formal score.
// It knows no Cordis and imports no DSH package: the stream values reach it by parameter, and the watcher and the services by the host.
import { BUCKET_SCORE_PURPOSE } from '../../lib/inner-seal/call-record.js';
import { realPathOf } from '../../lib/real-path.js';
import { FILE_TIERS, SCORE_TIERS, SKILL_TIERS } from '../../lib/resource-key.js';
import { isScoreMap, scoreBatchOf, scoreCandidatesText } from '../../lib/wire.js';
import { cancelCauseText, closeCall, streamFailureOf } from './session-call.js';
import { hostDiagnostic, writeDiagnostic } from './watcher-table.js';

/** How many main calls of the open Context Epoch a session adds between two calibration attempts. */
export const BUCKET_SCORE_INTERVAL_CALLS = 20;

// The tiers are worded as the inner seal's summary call words them, the resources are listed as `get_score_candidates` lists them, and the batch is the one `apply_scores` takes.
const TAIL_TEMPLATE = `Scoring checkpoint. Do not continue the work and call no tool: decide from this conversation which tier each resource listed below needs.

When this conversation is compacted, each resource listed below stays in the compacted context at the tier you give it. Give each resource the tier that holds what the user's line of work will read of it in any of its remaining steps, its later stages included, not only the step at hand; a brief, plan or spec in this conversation names what those stages will open. N is for a resource that line of work will not open again. That line of work is the one the user's requests are on: a request reported done stays part of it until the user turns to other work, since the user's check, correction or next stage of it reads what it read. Waiting for a report, running a verification or any other passing step is part of it, never a goal of its own.

${FILE_TIERS}
${SKILL_TIERS}

Held now, one per line: its key, then in brackets the tier it counts at now:
{candidates}

Reply with one JSON object, as plain text and nothing else, with no code fence, whose keys are "scores" and, optionally, "others", and no other. "scores" gives the tier of each resource you set under its key as written there, each at most once and no other key. "others" is one of ${SCORE_TIERS.join(', ')}: every listed resource "scores" leaves out is set to it, and a resource "scores" names keeps the tier you gave it; without "others", the resources "scores" leaves out keep the tier they count at now. A skill counts at N or A, so an R or S for it, named or taken from "others", leaves it at N. To keep one file at S and one skill whole while every other resource is set to N, reply {"scores": {"lib/a.js": "S", "skill:tdd": "A"}, "others": "N"}; to move those two alone, reply {"scores": {"lib/a.js": "S", "skill:tdd": "A"}}. When you cannot tell which resources the line of work needs, reply the JSON value null and nothing is changed.`;

/** The tail message of the call over `candidates`, as `scoreCandidates` lists them, each file written from `cwd`, the session's working directory. DSH reads `~` as a directory's name, so no home directory shortens a path here. */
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

/**
 * The listener for `agent/pre-step`.
 * After the other listeners answered (`next()`), an `enter` decision of a step not cancelled and of a session whose watcher is ready and has taken `BUCKET_SCORE_INTERVAL_CALLS` main calls of its open Source epoch since its last attempt, with the switch on (`enabled`), asks the model for the tiers of the watcher's candidates and applies a valid reply as the formal score, all within this pre-step: the decision is the one `next()` answered, whatever the attempt comes to, and nothing is written after it is returned.
 * A watcher's first observation with the switch on seeds its cursor at the calls its Source already holds, so a session read from its log is not owed them, and an attempt, a bucket with no candidate and a failed one included, counts from the calls it saw, a new epoch from zero. The cursors are the process's own; a switch that is off only gates requests and does not erase a cursor already established.
 * The host's auxiliary-call entry governs dispatch and cancellation. This listener supplies no unpublished messages and applies a reply only to the same live watcher and Source epoch. The readings around the formal apply are best effort.
 * `calibrate({ session, signal, modelSelection, claimedMessages })` is the same attempt taken on demand, the one an auto handoff takes after its verdict and before its summary and entry (`createInnerSeal`): it carries the `claimedMessages` its step took, ignores the interval and the switch and restarts the count from the calls the watcher holds, and a failure is handled as the listener handles its own, never thrown. A watcher that is not ready, or a bucket with no candidate, makes no request and leaves no record.
 * @param {{ enabled: () => boolean,
 *   progressOf: (sessionId: string) => ({ watcher: object, epoch: number, calls: number }|null),
 *   eventFacts: (sessionId: string) => (Map<number, object>|null),
 *   sessionCall: Function, kit: object, publish: (sessionId: string) => void }} services
 * @returns {{ listener: Function, calibrate: (request: { session: object, signal: AbortSignal, modelSelection: object, claimedMessages: object[] }) => Promise<void> }}
 */
export function createBucketScore({ enabled, progressOf, eventFacts, sessionCall, kit, publish }) {
  // Where each watcher last attempted: its Source's epoch and the calls it had then, in this process alone.
  const cursors = new WeakMap();

  // The attempt is counted from the calls the watcher holds now, whatever the attempt comes to.
  function restart({ watcher, epoch, calls }) {
    cursors.set(watcher, { epoch, calls });
    return { watcher, epoch, calls };
  }

  // The watcher whose interval has passed at this pre-step, whose attempt is then taken, with the main calls it holds; null where it is not ready or the interval has not passed.
  function due(sessionId) {
    const read = progressOf(sessionId);
    if (read === null) return null;
    const { watcher, epoch, calls } = read;
    const cursor = cursors.get(watcher);
    if (cursor === undefined) {
      restart(read);
      return null;
    }
    if (calls - (cursor.epoch === epoch ? cursor.calls : 0) < BUCKET_SCORE_INTERVAL_CALLS) return null;
    return restart(read);
  }

  // The attempt's end, `{ outcome, reason, usage, change? }`, and the usage its call reported, or null where it made no request.
  function attempt({ watcher, epoch, calls, session, signal, modelSelection, claimedMessages }) {
    const candidates = watcher.scoreCandidates();
    if (candidates.length === 0) return null;
    const { cwd } = session.header;
    return sessionCall({
      session, index: eventFacts(session.id), selection: modelSelection, tailText: scoreTailOf(candidates, cwd), purpose: BUCKET_SCORE_PURPOSE,
      signal, claimedMessages, start: { score: { calls } },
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
        applied = watcher.applyScores(scoreBatchOf(reply.scores, reply.others, candidates, { cwd }, realPathOf).batch);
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

  // One attempt of the watcher `take` answers for the session, whichever the trigger: an outcome other than applied is one diagnostic line and nothing is thrown.
  async function run({ take, session, signal, modelSelection, claimedMessages = [] }) {
    let outcome;
    try {
      const owed = take(session.id);
      outcome = owed === null ? null : await attempt({ ...owed, session, signal, modelSelection, claimedMessages });
    } catch (error) {
      outcome = { outcome: 'failed', reason: kit.errorChain(error), usage: null };
    }
    if (outcome !== null && outcome.outcome !== 'applied') writeDiagnostic(session.id, hostDiagnostic('bucket_score', outcome.usage === null ? diagnosticOf(outcome) : `${diagnosticOf(outcome)}; usage ${JSON.stringify(outcome.usage)}`));
  }

  const listener = async (payload, next) => {
    const decision = await next();
    const { agent, signal, modelSelection } = payload;
    if (decision.kind !== 'enter' || signal.aborted || !enabled()) return decision;
    await run({ take: due, session: agent.session, signal, modelSelection });
    return decision;
  };

  // The watcher at the calls it holds now, whatever the interval; null where it is not ready.
  const current = (sessionId) => {
    const read = progressOf(sessionId);
    return read === null ? null : restart(read);
  };

  // The attempt a handoff takes before its summary and entry: asked now over the messages its step took, counted as the ordinary attempt is and applied and ended as it is, with the same failures, none thrown, so the step goes on from it. The interval counts again from it.
  const calibrate = ({ session, signal, modelSelection, claimedMessages }) => run({ take: current, session, signal, modelSelection, claimedMessages });

  return { listener, calibrate };
}
