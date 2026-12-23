// lib/auto-handoff/delivery.js — the delivery of a ready handoff into a continued context at a stop point: the order the host's ports are called in and what each answer ends, and the rule that says whether the handoff a command was given belongs to the session's segment now.
// The host's ports do the work: `load` reads the handoff and the files it keeps and puts the messages together, `stillReady` says whether the handoff is still the ready one, `commit` records the delivery, `continueInto` changes the context, `bound` binds the host to the new session where only the change names it, `followup` queues the messages the model goes on from. The host states by `order` whether it knows the delivery's target before the context changes. Which failure ends the stop point, and how it is worded, is the host's: the protocol answers what it came to.

/**
 * Continue the session into the ready handoff `token` at its stop point, calling the host's ports in order and ending at the first answer that stops it. `order` says when the host knows the session the delivery is recorded to: `'commit-first'` where it is the session the stop point is in, `'switch-first'` where only the change of the context names it. A call whose `order` is neither is rejected with a `TypeError` before any port is called. Both start the same way:
 * `load({ token, signal })` answers `{ failed: { reason } }`, or `{ messages, tail, revision }`, the messages that carry the payload, the one that has the model go on and the revision of the handoff the host read; it records no delivery and runs under the host's `signal`. Then, in this order, the outcome is `{ kind: 'cancelled' }` for a `signal` that has been aborted, `{ kind: 'failed', reason }` for a load that failed, and `{ kind: 'off' }` for a switch that `enabled()` finds off; none of them has recorded a delivery, so the handoff is still ready at the next stop point, and nothing is continued.
 * Then `stillReady({ token })` reads the readiness again: the outcome is `{ kind: 'unready' }` where the handoff `token` names is no longer the session's ready one, which a delivery by another session while the files were read makes of it, with nothing recorded, changed or queued.
 * Under `'commit-first'`, `commit({ token, revision })` then records the delivery of the handoff at that revision, ahead of the change of the context, and answers `{ failed: { reason } }` where it cannot, which is the outcome `{ kind: 'failed', reason }`, with nothing changed. A delivery recorded stands whatever follows, and it closes the handoff's readiness: no later stop point continues it.
 * Then `continueInto({ token })` changes the context and answers `continued` `{ kind, sessionId }`, `declined` `{ kind, reason }` (the context is as it was) or `partial` `{ kind, sessionId, reason }` (the context has changed and what follows is not whole). A `declined` or `partial` answer is the outcome, the port's own answer with whatever else the port put on it, and nothing is queued.
 * Under `'switch-first'`, `continueInto({ token, messages })` comes ahead of the delivery's record, with the load's messages, of which the port takes those the new context is to open on, and answers as above; a `declined` or `partial` answer is the outcome with no delivery recorded. A `continued` one is followed by `bound({ token, sessionId })`, which binds the host to the new session and answers `{ bound: true }` or `{ failed: { reason } }`, and then by `commit({ token, revision, sessionId })`, which records the delivery to that session. A failure of either is the outcome `{ kind: 'partial', sessionId, reason }`: the context has changed, so nothing is rolled back or queued, and no delivery is recorded past a failed `bound`.
 * In both, `followup(batch)` is then handed the batch, the load's messages in order and the tail behind them, of which the port queues those the new context does not hold yet, and the outcome is what `continueInto` answered.
 * A port that rejects, the load and the followup included, rejects the protocol with its own error: a request the host failed to make is no outcome. The protocol rolls back nothing a port has done: a followup that fails leaves what the delivery and `continueInto` did as they were, and neither is done again.
 *
 * @param {object} call
 * @param {'commit-first'|'switch-first'} call.order
 * @param {string} call.token the ready handoff's token, the checkpoint's too
 * @param {AbortSignal} call.signal
 * @param {() => boolean} call.enabled whether the auto handoff switch is on
 * @param {(call: { token: string, signal: AbortSignal }) => Promise<{ failed: { reason: string } } | { messages: object[], tail: object, revision: unknown }>} call.load
 * @param {(call: { token: string }) => boolean} call.stillReady whether the handoff `token` names is still the session's ready one
 * @param {(call: { token: string, revision: unknown, sessionId?: string }) => ({ committed: true } | { failed: { reason: string } } | Promise<{ committed: true } | { failed: { reason: string } }>)} call.commit answers `{ committed: true }` where the delivery was recorded and `{ failed: { reason } }` where it was not or the host cannot confirm that it was, as after an answer that timed out, when the Store may hold the record
 * @param {(plan: { token: string, messages?: object[] }) => (object|Promise<object>)} call.continueInto
 * @param {(call: { token: string, sessionId: string }) => ({ bound: true } | { failed: { reason: string } } | Promise<{ bound: true } | { failed: { reason: string } }>)} [call.bound] called under `'switch-first'` alone
 * @param {(batch: object[]) => (void|Promise<void>)} call.followup
 * @returns {Promise<{ kind: 'cancelled' } | { kind: 'failed', reason: string } | { kind: 'off' } | { kind: 'unready' } | { kind: 'continued', sessionId: string } | { kind: 'declined', reason: string } | { kind: 'partial', sessionId: string, reason: string }>}
 */
export async function continueAtStop({ order, token, signal, enabled, load, stillReady, commit, continueInto, bound, followup }) {
  if (order !== 'commit-first' && order !== 'switch-first') throw new TypeError(`unknown delivery order: ${order}`);
  const loaded = await load({ token, signal });
  if (signal.aborted) return { kind: 'cancelled' };
  if (loaded.failed) return { kind: 'failed', reason: loaded.failed.reason };
  if (!enabled()) return { kind: 'off' };
  if (!stillReady({ token })) return { kind: 'unready' };
  let outcome;
  if (order === 'commit-first') {
    const delivery = await commit({ token, revision: loaded.revision });
    if (delivery.failed) return { kind: 'failed', reason: delivery.failed.reason };
    outcome = await continueInto({ token });
    if (outcome.kind !== 'continued') return outcome;
  } else {
    outcome = await continueInto({ token, messages: loaded.messages });
    if (outcome.kind !== 'continued') return outcome;
    const { sessionId } = outcome;
    const binding = await bound({ token, sessionId });
    if (binding.failed) return { kind: 'partial', sessionId, reason: binding.failed.reason };
    const delivery = await commit({ token, revision: loaded.revision, sessionId });
    if (delivery.failed) return { kind: 'partial', sessionId, reason: delivery.failed.reason };
  }
  await followup([...loaded.messages, loaded.tail]);
  return outcome;
}

/** Why a session has no handoff for `/sw-continue`: it has prepared none, or the latest one it prepared was prepared in a segment the session has since left. */
export const CONTINUE_REFUSAL = Object.freeze({ NO_HANDOFF: 'no-handoff', STALE_HANDOFF: 'stale-handoff' });

/** What `/sw-continue` answers for each `CONTINUE_REFUSAL`. */
export const CONTINUE_REFUSAL_TEXT = Object.freeze({
  [CONTINUE_REFUSAL.NO_HANDOFF]: 'No handoff has been prepared in this session. Run the sw-handoff skill first.',
  [CONTINUE_REFUSAL.STALE_HANDOFF]: 'The last handoff was prepared before the session\'s latest context reset. Run the sw-handoff skill again.',
});

/**
 * Whether the handoff the Store gives as the session's latest belongs to the segment the session's live watcher reads now: `{ token }` of that handoff, or `{ refusal }` with a `CONTINUE_REFUSAL`, `NO_HANDOFF` for none and `STALE_HANDOFF` for one of another segment. Which handoff is the latest is the Store's (`loadHandoffBySession`).
 *
 * @param {{ loadToken: string, segment: number }|null} handoff the session's latest prepared handoff, as the Store keeps it
 * @param {number|null} segment the segment the session's live watcher reads now; the host reads it only where there is a handoff
 * @returns {{ token: string } | { refusal: string }}
 */
export function continuableOf(handoff, segment) {
  if (handoff === null) return { refusal: CONTINUE_REFUSAL.NO_HANDOFF };
  if (handoff.segment !== segment) return { refusal: CONTINUE_REFUSAL.STALE_HANDOFF };
  return { token: handoff.loadToken };
}
