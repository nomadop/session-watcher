// dsh/src/auto-continue.js — the continuation of an auto handoff at the stop point of a turn, over the DSH ports of the delivery protocol: the load of the handoff the model prepared, the second look at its readiness, the record of its delivery, the clear of the surface it came from and the queueing of the messages the same turn goes on with.
// The protocol (`lib/auto-handoff/delivery.js`) owns the order and what each answer ends; here are the entry conditions, the five ports and how an outcome ends the stop point. It knows no Cordis: the switch, the session's handoff view, the two steps of the delivery, the read, the DSH values, the token meter and the working directory reach it by parameter.
import { continueAtStop } from '../../lib/auto-handoff/delivery.js';
import { readyOf } from '../../lib/auto-handoff/ready.js';
import { continueInto } from './continue.js';
import { commitLoaded, followupMessageOf, loadHandoffInto } from './load.js';

/**
 * The continuation the host's `agent/turn-stopping` listener runs (`continuation({ agent, signal, turn })`, `turn` being the open turn the stop point closes): it answers nothing and does nothing where the switch is off (`enabled`) or the turn is cancelled, and where the session owns no ready handoff (`readyOf` over the session's handoff view, which is none where the table holds no view of the session, where the handoff is delivered already and where the Store cannot say whether it is).
 * Otherwise `continueAtStop` runs the protocol over five ports. `load` is the read `/sw-continue` makes (`loadHandoffInto`, over `stage`, which records no delivery) under the host's `signal`, answering its messages, the revision the handoff stood at and, as the tail, the follow-up that opens the new segment's working turn (`followupMessageOf`, resuming), which a load that came through has made with it, so it exists before the cancel and the switch are read. `stillReady` asks the session's handoff view again, afresh, whether `readyOf` still names the token: the Store's delivery record is read at each ask, so a delivery another session recorded while the files were read closes it. `commit` records the delivery at that revision (`commitLoaded` over the host's `commit`, which names the session after the handoff's next task), in the segment the handoff was prepared in, ahead of the clear. `continueInto` is the clear (`continueInto` of `continue.js`), in one synchronous stretch of its appends and owned by `turn` with no command. `followup` appends the batch the protocol puts together, the load's messages and the tail behind them, to the agent's next-step inbox behind whatever the inbox holds in one splice, so the host's own admission takes them in that order in the turn's next step, on the surface the clear left, where the native context producers run once more.
 * The outcome ends the stop point as follows: a cancel observed ends the turn with the host's own reason; a load that failed, or a delivery that could not be recorded (a handoff revised since it was read among them), ends it with the reason and the token, the surface untouched; a switch found off leaves the ready handoff on the old surface for a later stop point, or for `/sw-load` by its token in a new session of the workspace; a handoff found no longer ready ends it with nothing recorded, cleared or queued; a clear that was `declined` or came `partial` ends it with the clear's own error (`ClearError`); a rejection of a port, the splice's included, ends it with its own error.
 * The delivery, the clear and that queueing are no transaction. A load that began and then failed, was cancelled or found the switch off has recorded no delivery, so the handoff is ready again at the next stop point; a delivery recorded stands whatever follows and closes the readiness, so no later stop point loads or clears again, and the token the preparation returned is no checkpoint's. A clear that did not commit its checkpoint (`declined`) leaves the delivered handoff on the surface it was prepared on, which `/sw-continue` clears and loads from, or `/sw-load` by its token in a new session loads. A committed checkpoint keeps its token; one without the continuation (the batch never queued, the batch claimed and the step then rejected by the next step's pre-step or its payload refused by the log, the claim's removal from the queue refused, or the closing `compaction/end` refused, which is `partial`) is recovered by hand the one way, whichever of these it was: `/sw-load` by the checkpoint's token in a new session of the workspace, and this session should not be woken from the moment that session is chosen, its load under way included; that is advice, not what the host ensures, and the queue is not inspected. If this session's queue still holds the batch, a later wake of this session may claim it natively, which is no redelivery of ours. A pre-step that rejects the claimed step is the host's own `reject`, which ends the turn `blocked` with no request for the step and no stopping listener, not `aborted` or `error`; it rejects the step and not the claim. A throw of the clear ends the turn.
 * @param {{ handoffView: (session: object) => (object|null), enabled: () => boolean, stage: Function, commit: Function, readFile: Function,
 *   kit: object, meter: object, cwdOf: (session: object) => string }} services `stage` and `commit` are `createHandoffStaging`'s, `stage`, `readFile`, `kit` and `cwdOf` are `loadHandoffInto`'s, `commit` `commitLoaded`'s, `kit` and `meter` `continueInto`'s
 */
export function createAutoContinuation({ handoffView, enabled, stage, commit, readFile, kit, meter, cwdOf }) {
  return async function continuation({ agent, signal, turn }) {
    if (!enabled() || signal.aborted) return;
    const { session } = agent;
    const handoff = handoffView(session);
    const ready = handoff === null ? null : readyOf(handoff);
    if (ready === null) return;
    const outcome = await continueAtStop({
      // The session the delivery is recorded to is this one, before and after the clear.
      order: 'commit-first',
      token: ready.token,
      signal,
      enabled,
      load: async ({ token, signal: loadSignal }) => {
        const loaded = await loadHandoffInto({ agent, session, readFile, deliver: stage, kit, signal: loadSignal, token, cwdOf });
        if (loaded.failed) return loaded;
        return { messages: loaded.loaded.messages, tail: followupMessageOf(loaded.loaded, { resume: true }), revision: loaded.loaded.revision };
      },
      stillReady: ({ token }) => {
        const again = handoffView(session);
        return again !== null && readyOf(again)?.token === token;
      },
      commit: ({ token, revision }) => commitLoaded({ agent, signal, commit, token, revision }),
      continueInto: ({ token }) => continueInto({ session, meter, kit, token, turn }),
      followup: (batch) => { agent.inbox.splice('next-step', agent.inbox.nextStep.length, 0, batch); },
    });
    switch (outcome.kind) {
      case 'cancelled': throw signal.reason;
      case 'failed': throw new Error(`the auto handoff ${ready.token} could not be loaded: ${outcome.reason}`);
      case 'declined':
      case 'partial': throw outcome.error;
      default: // continued; off; unready
    }
  };
}
