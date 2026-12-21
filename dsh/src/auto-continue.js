// dsh/src/auto-continue.js — the continuation of an auto handoff: the load of the handoff the model prepared, the clear of the surface it came from and the messages the same turn goes on with.
// It knows no Cordis: the switch, the session's event facts, the delivery, the read, the DSH values, the token meter and the working directory reach it by parameter.
import { autoReadyOf } from '../../lib/harness/dsh/auto-entry.js';
import { clearSurface } from './continue.js';
import { followupMessageOf, loadHandoffInto } from './load.js';

/**
 * The ready handoff `session` owns, `{ seq, token }`, or null: `autoReadyOf` over the session's event facts, its surface as it stands now and its own boundary, so a preparation a fork inherited is not its; the entry it stands behind is the log's, and a seal that took the entry off the surface leaves the handoff ready. The continuation and the guard of a prepared handoff (`dsh/src/prepared-handoff-guard.js`) both ask it, so what is ready is decided here alone.
 * @param {{ eventFacts: (sessionId: string) => (Map<number, object>|null), session: object }} source `eventFacts` answers null where the table holds no facts of the session
 * @returns {{ seq: number, token: string }|null}
 */
export function autoReadyHandoffOf({ eventFacts, session }) {
  const index = eventFacts(session.id);
  return index === null ? null : autoReadyOf(index, session.surface.nodes, seq => session.isOwnSeq(seq));
}

/**
 * The continuation the host's `agent/turn-stopping` listener runs (`continuation({ agent, signal, turn })`, `turn` being the open turn the stop point closes): it answers nothing and does nothing where the switch is off (`enabled`) or the turn is cancelled, and where the session owns no ready handoff (`autoReadyHandoffOf`).
 * Otherwise the ready handoff is loaded first (`loadHandoffInto`, the load `/sw-continue` makes, whose delivery, observed reads and title are not undone), under the host's `signal`, and settled as it comes back, in this order: a cancel observed ends the turn with the host's own reason; a load that failed ends it with the load's reason, and the surface is not touched; the switch found off leaves the ready handoff on the old surface for a later stop point or `/sw-load` by token. Only then does the clear run (`clearSurface`), in one synchronous stretch of its appends and owned by `turn` with no command, and the batch of the load's messages and, behind them, the follow-up that opens the new segment's working turn (`followupMessageOf`, resuming) is appended to the agent's next-step inbox behind whatever the inbox holds, so the host's own admission takes them in that order in the turn's next step, on the surface the clear left, where the native context producers run once more; the batch is built before the clear writes anything.
 * The clear and that queueing are no transaction. A load that began and then failed, was cancelled or found the switch off may have delivered and read already and guarantees no checkpoint; a clear that did not commit its checkpoint (`ClearError`) leaves a ready handoff still on the surface to the next stop point, and the token the preparation returned is no checkpoint's. A committed checkpoint keeps its token, and the entry it shadowed no longer owns the handoff, so no later stop point loads or clears again. A committed checkpoint without the continuation (the batch never queued, the batch claimed and the step then rejected by the next step's pre-step or its payload refused by the log, the claim's removal from the queue refused, or the closing `compaction/end` refused) is recovered by hand the one way, whichever of these it was: `/sw-load` by the checkpoint's token in a new session of the workspace, and this session should not be woken from the moment that session is chosen, its load under way included; that is advice, not what the host ensures, and the queue is not inspected. If this session's queue still holds the batch, a later wake of this session may claim it natively, which is no redelivery of ours. A pre-step that rejects the claimed step is the host's own `reject`, which ends the turn `blocked` with no request for the step and no stopping listener, not `aborted` or `error`; it rejects the step and not the claim. A throw of the clear ends the turn, and a ready handoff that is still on the surface is tried again by the next stop point.
 * @param {{ eventFacts: (sessionId: string) => (Map<number, object>|null), enabled: () => boolean, deliver: Function, readFile: Function,
 *   kit: object, meter: object, cwdOf: (session: object) => string }} services `deliver`, `readFile`, `kit` and `cwdOf` are `loadHandoffInto`'s, `kit` and `meter` `clearSurface`'s
 */
export function createAutoContinuation({ eventFacts, enabled, deliver, readFile, kit, meter, cwdOf }) {
  return async function continuation({ agent, signal, turn }) {
    if (!enabled() || signal.aborted) return;
    const { session } = agent;
    const ready = autoReadyHandoffOf({ eventFacts, session });
    if (ready === null) return;
    const outcome = await loadHandoffInto({ agent, session, readFile, deliver, kit, signal, token: ready.token, cwdOf });
    if (signal.aborted) throw signal.reason;
    if (outcome.failed) throw new Error(`the auto handoff ${ready.token} could not be loaded: ${outcome.failed.reason}`);
    if (!enabled()) return;
    const { loaded } = outcome;
    const batch = [...loaded.messages, followupMessageOf(loaded, { resume: true })];
    clearSurface({ session, meter, kit, token: ready.token, turn });
    agent.inbox.splice('next-step', agent.inbox.nextStep.length, 0, batch);
  };
}
