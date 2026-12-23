// lib/auto-handoff/gate.js — the semantic gate of the wallet reminders, as a policy over a handoff view: when it is due and with which tail, what a reply decides, the verdict a reply is recorded as and what each of the three results of an auxiliary call comes to.
// The call itself, its history, the record's write and the effect on the step belong to the host's ports: this module asks for none of them, takes the call's result as a value and answers the decision.
import { GATE_PURPOSE } from '../inner-seal/call-record.js';
import { pendingAlertOf, phaseOf } from './phase.js';
import { CALL_RECORD, recordOf } from './record.js';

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

/**
 * What the gate asks at this step, `{ alert, tail }`, or null where it asks nothing: `alert` is the reminder owed a verdict (`pendingAlertOf`) and `tail` the message the request ends in, the strict one for a reminder whose own record states the amber or red zone.
 * Nothing is asked of a view the host cannot read (null), at a step that has no right to ask (`eligible`, the host's fact, not a second rule), while a handoff is under way (`phaseOf` answering any phase but `none`, whatever newer reminder a later lap fired) and where no reminder is owed.
 *
 * @param {object|null} view the handoff view
 * @param {boolean} eligible whether the host lets this step ask
 * @returns {{ alert: { alertSeq: number, lamp: string }, tail: string }|null}
 */
export function gateDue(view, eligible) {
  if (!eligible || view === null) return null;
  if (phaseOf(view).phase !== 'none') return null;
  const alert = pendingAlertOf(view);
  return alert === null ? null : { alert, tail: STRICT_ZONES.has(alert.lamp) ? GATE_TAIL_STRICT : GATE_TAIL };
}

/**
 * What a reply to the gate's request comes to once the host reads the view again: `{ decision, record }`, the call record (`CALL_RECORD`) whose `gateVerdict` consumes the reminder, or `{ failure }` with its reason.
 * A reply that decides nothing is a failure before the view is read, and only a reply that decides reads it: a verdict is then given only for the reminder `alert` where it is still the one owed, in the same Context Epoch, so a view that is no longer readable, a reminder judged meanwhile, one of an epoch that ended and one a newer reminder replaced are a failure.
 *
 * @param {() => (object|null)} readView the handoff view as it stands at the settlement, null where the host cannot read it
 * @param {{ alertSeq: number }} alert what `gateDue` asked about
 * @param {string|undefined} replyText
 * @returns {{ decision: string, record: { name: string, v: number, data: object } }|{ failure: string }}
 */
export function gateSettle(readView, alert, replyText) {
  const decision = gateReplyOf(replyText);
  if (decision === undefined) return { failure: 'the reply is neither DO HANDOFF nor DO NOT HANDOFF' };
  const view = readView();
  if (view === null || pendingAlertOf(view)?.alertSeq !== alert.alertSeq) return { failure: 'the reminder is no longer pending' };
  return { decision, record: recordOf(CALL_RECORD, { purpose: GATE_PURPOSE, gateVerdict: { alertSeq: alert.alertSeq, decision } }) };
}

/**
 * What the host does with the result of the gate's auxiliary call (`answered`, `failed` or `skipped`, as the port reports it):
 * `{ kind: 'verdict', decision, record }` writes the record and lets the step go on, `{ kind: 'abort', failure, cancelled }` ends the turn with the failure and records no verdict, `cancelled` telling a settlement the host cancelled from a call that failed, and `{ kind: 'skip' }` does nothing: the reminder stays owed, the step goes on and the next step asks again.
 * A call that did not answer, and an answer that decides nothing, come to their outcome without the view being read; `readView` is read for an answer that decides, as `gateSettle` does.
 *
 * @param {() => (object|null)} readView the handoff view as it stands at the settlement
 * @param {{ alertSeq: number }} alert what `gateDue` asked about
 * @param {{ kind: string, text?: string, reason?: string, cancelled?: boolean }} result
 */
export function gateOutcomeOf(readView, alert, result) {
  if (result.kind === 'skipped') return { kind: 'skip' };
  if (result.kind === 'failed') return { kind: 'abort', failure: result.reason, cancelled: result.cancelled === true };
  const settled = gateSettle(readView, alert, result.text);
  return settled.failure === undefined ? { kind: 'verdict', ...settled } : { kind: 'abort', failure: settled.failure, cancelled: false };
}
