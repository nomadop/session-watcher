// dsh/src/prepared-handoff-guard.js — the guard of a prepared auto handoff: a `tools/pre-execute` listener that refuses every tool call but `prepare_handoff` from the preparation's ready result to its delivery.
// It knows no Cordis and imports no DSH package: the session's handoff view and the switch reach it by parameter.
import { guardOf, revisesPreparedHandoff } from '../../lib/auto-handoff/ready.js';
import { hostDiagnostic, writeDiagnostic } from './watcher-table.js';

/**
 * The `tools/pre-execute` listener `preExecute(exec, next)`. While the session owns a ready handoff and `active` holds, the decision of `guardOf` over the session's handoff view (`handoffView`) is the call's: a refusal is `{ kind: 'deny', reason }` with the shared denial text, so the model can only end the turn or revise the handoff. Every call `guardOf` allows is passed to `next`, the decision of the listeners behind this one.
 * `active` is the continuation's own liveness, the auto handoff switch among it: where it does not hold nothing would load the handoff, and a refusal would last until something else did.
 * A call that revises the handoff (`revisesPreparedHandoff`) goes on to `next` with nothing read. Any other doubt lets the call through, as the guard did not exist: a session with no handoff view to read passes silently, and a throw of the read passes with one stderr line (`prepared_handoff_guard_failed`).
 * @param {{ handoffView: (session: object) => (object|null), active: () => boolean }} services `handoffView` is the continuation's
 */
export function createPreparedHandoffGuard({ handoffView, active }) {
  return async function preExecute(exec, next) {
    const session = exec.agent?.session;
    let verdict = { allow: true };
    try {
      const handoff = session !== undefined && !revisesPreparedHandoff(exec.name) && active() ? handoffView(session) : null;
      if (handoff !== null) verdict = guardOf(handoff, exec.name);
    } catch (error) {
      writeDiagnostic(session?.id ?? null, hostDiagnostic('prepared_handoff_guard_failed', error));
    }
    return verdict.allow ? next() : { kind: 'deny', reason: verdict.text };
  };
}
