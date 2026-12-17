// dsh/src/prepared-handoff-guard.js — the guard of a prepared auto handoff: a `tools/pre-execute` listener that refuses every tool call but `prepare_handoff` from the preparation's ready result to its load.
// It knows no Cordis and imports no DSH package: the facts and the switch reach it by parameter.
import { PREPARE_HANDOFF_TOOL } from '../../lib/harness/dsh/event-facts.js';
import { autoReadyHandoffOf } from './auto-continue.js';
import { hostDiagnostic, writeDiagnostic } from './watcher-table.js';

/** What the model is told when its call is refused: the `reason` of the decision, which the host shows as the call's error. */
export const PREPARED_HANDOFF_DENIAL = 'A handoff is prepared and not yet loaded: end the turn with one short line. To revise it, call prepare_handoff with the same load_token.';

/**
 * The `tools/pre-execute` listener `preExecute(exec, next)`. The continuation loads a ready handoff only at a stop point, which the host dispatches when the turn is ending and the agent's next-step inbox is empty, so a model that keeps calling tools after the preparation keeps the load away. While the session owns a ready handoff (`autoReadyHandoffOf`) and `active` holds, every call but `prepare_handoff` is refused with `{ kind: 'deny', reason: PREPARED_HANDOFF_DENIAL }`, so the model can only end the turn or revise the handoff, which `prepare_handoff` with the token does and which stays ready. A load of the handoff opens a new Context Epoch and a new epoch ends the ready handoff, so the guard lets every call through again.
 * `active` is the continuation's own liveness, the auto handoff switch among it: where it does not hold nothing would load the handoff, and a refusal would last until something else did. Every other call is passed to `next`, the decision of the listeners behind this one.
 * A doubt lets the call through, as the guard did not exist: a throw of the read, with one stderr line (`prepared_handoff_guard_failed`).
 * @param {{ eventFacts: (sessionId: string) => (Map<number, object>|null), active: () => boolean }} services `eventFacts` is the continuation's
 */
export function createPreparedHandoffGuard({ eventFacts, active }) {
  return async function preExecute(exec, next) {
    const session = exec.agent?.session;
    let prepared = false;
    try {
      prepared = session !== undefined && exec.name !== PREPARE_HANDOFF_TOOL && active() && autoReadyHandoffOf({ eventFacts, session }) !== null;
    } catch (error) {
      writeDiagnostic(session?.id ?? null, hostDiagnostic('prepared_handoff_guard_failed', error));
    }
    if (!prepared) return next();
    return { kind: 'deny', reason: PREPARED_HANDOFF_DENIAL };
  };
}
