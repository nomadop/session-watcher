// dsh/src/handoff-gate.js — the DSH ports of the semantic gate of the wallet reminders (`lib/auto-handoff/gate.js`): the auxiliary call that asks the session's model over its own history, the verdict written as the call record that consumes the reminder, and the step ended where the policy says it fails.
// What is asked, with which tail, what a reply decides and what each result of the call comes to is the policy's; this module reads the session's handoff view for it, sends the request through the `auxCall` port and does what the policy answers. It knows no Cordis and imports no DSH package: the stream values reach it by parameter, the switch, the session's handoff view and the call entry by the host.
import { callRecordOfAnswer, closeCall } from './session-call.js';
import { gateDue, gateOutcomeOf } from '../../lib/auto-handoff/gate.js';
import { compose } from '../../lib/auto-handoff/compose.js';
import { GATE_PURPOSE } from '../../lib/inner-seal/call-record.js';

/**
 * The gate of the pre-step: `gate({ session, signal, modelSelection, claimedMessages, eligible })` answers `null` where it asks nothing, the switch being off (`enabled`), a step without the right to ask (`eligible` false, whose view is not read), the policy finding nothing due (`gateDue`: no handoff view to read, a handoff under way or no pending reminder), and where the call was `skipped` (the session's events cannot be indexed), the reminder staying pending for the next step. Otherwise it answers `{ decision }` once the verdict is in the host's log.
 * The host's auxiliary-call entry takes the step's `claimedMessages` after the history, and governs whether the dispatched call may finish through a Stop.
 * The gate writes a verdict only for the reminder still pending when the reply is read, and reads the view again for that only once the reply decides: a call that failed or was cancelled, and a reply that decides nothing, end the attempt as such whatever the view has become. Cancellation, a failed or invalid reply, a stale reminder or a rejected write end the turn without recording a verdict from this call. The synchronous `recordCall` is the commit that consumes the reminder.
 * The verdict is written whatever became of the attempt's own start record: it names the reminder, not the attempt.
 *
 * @param {{ enabled: () => boolean,
 *   handoffView: (session: object) => (object|null), sourceCalls?: (sessionId: string) => (number|undefined),
 *   auxCall: (request: object, settle: (result: object, native: object|null) => unknown) => Promise<unknown>,
 *   kit: { errorChain: (value: unknown) => string } }} services
 */
export function createHandoffGate({ enabled, handoffView, auxCall, sourceCalls, kit }) {
  return async function gate({ session, signal, modelSelection, claimedMessages, eligible }) {
    if (!enabled() || !eligible) return null;
    const handoff = handoffView(session);
    const due = gateDue(handoff, eligible);
    if (due === null) return null;
    const calls = sourceCalls?.(session.id);
    const { purpose, cut, tail, selection } = compose(handoff, { purpose: GATE_PURPOSE, tail: due.tail, selection: modelSelection });
    return auxCall({
      session, selection, cut, tail, purpose, signal, claimedMessages, start: calls === undefined ? undefined : { gate: { calls } },
    }, (result, native) => {
      const outcome = gateOutcomeOf(() => handoffView(session), due.alert, result);
      if (outcome.kind === 'skip') return null;
      const { call, recording, signal: callSignal } = native;
      const end = (ended, reason) => closeCall({ session, recording, purpose: GATE_PURPOSE, answer: call, outcome: ended, reason });
      if (outcome.kind === 'abort') {
        if (outcome.cancelled) {
          end('cancelled', outcome.failure);
          throw callSignal.reason;
        }
        end('failed', outcome.failure);
        throw new Error(`the handoff gate of session ${session.id} failed: ${outcome.failure}`);
      }
      const { purpose: recordPurpose, ...members } = outcome.record.data;
      try {
        recording.recordCall(callRecordOfAnswer(recordPurpose, call, members));
      } catch (error) {
        recording.failed(error, { cancelled: false });
        throw new Error(`the handoff gate of session ${session.id} could not record its verdict: ${kit.errorChain(error)}`, { cause: error });
      }
      recording.committed();
      return { decision: outcome.decision };
    });
  };
}
