// dsh/src/handoff-gate.js — the semantic gate of the wallet reminders: once a reminder is pending in the session's log, one auxiliary request over the session's own history asks its model whether the end of the user's line of work is in view, or, for a reminder reached in the amber or red zone, whether the line is done, and the answer is recorded as the verdict that consumes the reminder.
// It knows no Cordis and imports no DSH package: the stream values reach it by parameter, the switch, the session's event facts and the call entry by the host.
import { callRecordOfAnswer, cancelCauseText, closeCall, streamFailureOf } from './session-call.js';
import { GATE_PURPOSE } from '../../lib/inner-seal/call-record.js';
import { autoEntryOf } from '../../lib/harness/dsh/auto-entry.js';

// The line of work the gate asks about, as both tails name it.
const LINE = 'the line of work the user\'s requests ask of this conversation';

// The tail both zones share, around the condition under which the reply is DO NOT HANDOFF.
const tailOf = condition => `Handoff checkpoint. Do not continue the work and call no tool. Reply DO NOT HANDOFF if ${condition} Otherwise reply DO HANDOFF, and nothing else.`;

/** The tail message of the gate's call for a reminder reached in the white or green zone: it asks whether the end of the line of work is in view. */
export const GATE_TAIL = tailOf(`the end of ${LINE} is in view: the stage at hand is its last, as the user, a plan or a brief says, and only its closing steps are left, such as a verification, a result still awaited or the final report.`);

/** The tail message of the gate's call for a reminder reached in the amber or red zone: it asks whether the line of work is done, with only its report left. */
export const GATE_TAIL_STRICT = tailOf(`${LINE} is done: all that is left is to report what it has established. Work whose verification, review or other result is still awaited is not done.`);

// The lamp zones of a reminder's record that take the strict tail.
const STRICT_ZONES = new Set(['amber', 'red']);

// The decision each reply word stands for, as the verdict records it.
const REPLY_DECISIONS = new Map([['DO NOT HANDOFF', 'CONTINUE'], ['DO HANDOFF', 'HANDOFF']]);

/** What a reply's text decides: `CONTINUE` for `DO NOT HANDOFF` and `HANDOFF` for `DO HANDOFF` as the whole text apart from the white space around it, undefined for any other text. */
export function gateReplyOf(text) {
  return REPLY_DECISIONS.get(text?.trim());
}

// The epoch the log has open, the newest reminder each epoch has stated (`newest`), and the verdicts, each `{ seq, alertSeq, decision }`, over the facts `index` holds.
function remindersOf(index) {
  let epoch = 0;
  const newest = new Map();
  const verdicts = [];
  for (const [seq, fact] of index) {
    if (fact.epoch) epoch += 1;
    if (fact.walletAlert !== null && !(newest.get(fact.walletAlert.epoch)?.alertSeq > seq)) newest.set(fact.walletAlert.epoch, { alertSeq: seq });
    if (fact.gateVerdict !== null) verdicts.push({ seq, ...fact.gateVerdict });
  }
  return { epoch, newest, verdicts };
}

/**
 * The wallet reminder the gate has still to judge, `{ alertSeq }`, or null, read from the facts `index` holds of the session's events (`eventFacts`: `seq → eventFactOf`): the newest reminder (`walletAlert`) of the open Context Epoch, the epoch its own record states, which no verdict (`gateVerdict`) names. The open epoch is the count of events that open one (`epoch`). A verdict names a reminder by the seq it carries, so the epoch a verdict or a reminder was written in decides nothing, and a reminder recorded late for an epoch that has ended is never the newest of the open one.
 * Nothing is kept: the index is the log's own facts, fed live and built again from the stored log, so a live read and a cold one answer alike, and a monitor that is absent or failed takes nothing from it.
 * @param {Map<number, { epoch: boolean, walletAlert: ({ epoch: number }|null), gateVerdict: ({ alertSeq: number }|null) }>} index
 */
export function pendingAlertOf(index) {
  const { epoch, newest, verdicts } = remindersOf(index);
  const alert = newest.get(epoch);
  return alert === undefined || verdicts.some(({ alertSeq }) => alertSeq === alert.alertSeq) ? null : alert;
}

/**
 * The handoff the log's newest verdict of the open epoch has under way, `{ alertSeq, verdictSeq, scored, summarized, injected }`, or null: that verdict is a `HANDOFF` naming a reminder of the open epoch (an epoch's newest verdict by seq, whatever the order of the index), and its entry is not lost or over. `verdictSeq` is the seq of the verdict's own record, `alertSeq` the reminder's.
 * `scored` holds when the call record of a calibration (`scored` fact) stands behind the verdict; `summarized` holds when an end record of a summary stands behind the verdict, one before it being another handoff's; `injected` when the surface's entry (`autoEntryOf`) stands behind it too, the surface being `nodes`. A carrier behind the verdict, the seal the quote the verdict was asked at took or any later one, ends nothing: the verdict and the summary stand, which the handoff goes on from while the entry is not in. Once an entry was added, the surface alone says whether the handoff is still its own: an entry behind the verdict that the surface no longer holds, which a seal or a payload took from it, has lost the handoff's ownership and it is over, as it is for an entry a load payload follows. An entry of an earlier verdict is none.
 * Nothing is kept: the arguments are the log's facts and the surface, so a live read and a cold one answer alike.
 * @param {Map<number, object>} index the `seq → fact` Map of the session's events
 * @param {number[]} nodes the surface's seqs in model-visible order
 * @returns {{ alertSeq: number, verdictSeq: number, scored: boolean, summarized: boolean, injected: boolean }|null}
 */
export function advanceOf(index, nodes) {
  const { epoch, verdicts } = remindersOf(index);
  let latest = null;
  for (const verdict of verdicts) {
    if (index.get(verdict.alertSeq)?.walletAlert?.epoch === epoch && (latest === null || verdict.seq > latest.seq)) latest = verdict;
  }
  if (latest === null || latest.decision !== 'HANDOFF') return null;
  let scored = false;
  let summarized = false;
  let entered = false;
  for (const [seq, fact] of index) {
    if (seq <= latest.seq) continue;
    if (fact.scored) scored = true;
    if (fact.summarized) summarized = true;
    if (fact.autoEntry) entered = true;
  }
  const entry = autoEntryOf(index, nodes);
  const injected = entry !== null && entry.seq > latest.seq;
  if (entered && !injected) return null;
  if (injected && !entry.owned) return null;
  return { alertSeq: latest.alertSeq, verdictSeq: latest.seq, scored, summarized, injected };
}

/**
 * The gate of the pre-step: `gate({ session, signal, modelSelection, claimedMessages })` answers `null` where it asks nothing, the switch being off (`enabled`), no event index to read the session's pending reminder from and send a request over (`eventFacts`), a handoff under way (`advanceOf` over the session's surface), which a newer reminder starts nothing beside, or no pending reminder (`pendingAlertOf`), and otherwise `{ decision }` once the verdict is in the host's log.
 * The host's auxiliary-call entry takes the step's `claimedMessages` after the history, and governs whether the dispatched call may finish through a Stop. The tail is `GATE_TAIL` for a pending reminder whose own record states the white or green zone and `GATE_TAIL_STRICT` for one that states the amber or red zone.
 * The gate writes a verdict only for the reminder still pending when the reply is read. Cancellation, a failed or invalid reply, a stale reminder or a rejected write end the turn without recording a verdict from this call. The synchronous `recordCall` is the commit that consumes the reminder.
 * The verdict is written whatever became of the attempt's own start record: it names the reminder, not the attempt.
 *
 * @param {{ enabled: () => boolean,
 *   eventFacts: (sessionId: string) => (Map<number, object>|null), sessionCall: Function,
 *   kit: { errorChain: (value: unknown) => string } }} services
 */
export function createHandoffGate({ enabled, eventFacts, sessionCall, kit }) {
  return async function gate({ session, signal, modelSelection, claimedMessages }) {
    if (!enabled()) return null;
    const index = eventFacts(session.id);
    if (index === null) return null;
    if (advanceOf(index, session.surface.nodes) !== null) return null;
    const pending = pendingAlertOf(index);
    if (pending === null) return null;
    const { lamp } = index.get(pending.alertSeq).walletAlert;
    return sessionCall({
      session, index, selection: modelSelection, tailText: STRICT_ZONES.has(lamp) ? GATE_TAIL_STRICT : GATE_TAIL, purpose: GATE_PURPOSE,
      signal, claimedMessages,
    }, (call, callSignal) => {
      const { recording } = call;
      const end = (outcome, reason) => closeCall({ session, recording, purpose: GATE_PURPOSE, answer: call, outcome, reason });
      if (callSignal.aborted) {
        end('cancelled', cancelCauseText(callSignal.reason, kit.errorChain));
        throw callSignal.reason;
      }
      const failure = streamFailureOf(call);
      if (failure !== null) {
        end('failed', failure);
        throw new Error(`the handoff gate of session ${session.id} failed: ${failure}`);
      }
      const decision = gateReplyOf(call.text);
      if (decision === undefined) {
        end('failed', 'the reply is neither DO HANDOFF nor DO NOT HANDOFF');
        throw new Error(`the handoff gate of session ${session.id} failed: its reply is neither DO HANDOFF nor DO NOT HANDOFF`);
      }
      const live = eventFacts(session.id);
      if (live === null || pendingAlertOf(live)?.alertSeq !== pending.alertSeq) {
        const reason = 'the reminder is no longer pending';
        end('failed', reason);
        throw new Error(`the handoff gate of session ${session.id} failed: ${reason}`);
      }
      try {
        recording.recordCall(callRecordOfAnswer(GATE_PURPOSE, call, { gateVerdict: { alertSeq: pending.alertSeq, decision } }));
      } catch (error) {
        recording.failed(error, { cancelled: false });
        throw new Error(`the handoff gate of session ${session.id} could not record its verdict: ${kit.errorChain(error)}`, { cause: error });
      }
      recording.committed();
      return { decision };
    });
  };
}
