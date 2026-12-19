// dsh/src/handoff-phase.js — the phase of a session's handoff and its start, read from the facts of the session's events and its surface: the one reading the wallet reminders' gate, the calibration clock, the seal, the handoff tools and the auxiliary call entry share.
// It knows no Cordis and imports no DSH package: its arguments are the log's facts and the surface's order.
import { autoEntryOf } from '../../lib/harness/dsh/auto-entry.js';

// The epoch the log has open, the seq of the newest event that opened one (`opened`, -1 for none), the newest reminder each epoch has stated (`newest`), and the verdicts, each `{ seq, alertSeq, decision }`, over the facts `index` holds.
function remindersOf(index) {
  let epoch = 0;
  let opened = -1;
  const newest = new Map();
  const verdicts = [];
  for (const [seq, fact] of index) {
    if (fact.epoch) {
      epoch += 1;
      if (seq > opened) opened = seq;
    }
    if (fact.walletAlert !== null && !(newest.get(fact.walletAlert.epoch)?.alertSeq > seq)) newest.set(fact.walletAlert.epoch, { alertSeq: seq });
    if (fact.gateVerdict !== null) verdicts.push({ seq, ...fact.gateVerdict });
  }
  return { epoch, opened, newest, verdicts };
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

// The seq of the first `get_turn_skeleton` call after `opened` that a succeeded result answers: the result names the call's id and cites its seq. Null where none is.
function pauseSeqOf(index, opened) {
  let pause = null;
  for (const [, fact] of index) {
    if (fact.succeeded == null) continue;
    for (const callSeq of fact.succeeded.callSeqs) {
      if (callSeq > opened && index.get(callSeq)?.skeletonCall === fact.succeeded.callId && (pause === null || callSeq < pause)) pause = callSeq;
    }
  }
  return pause;
}

// Whether a result after `pauseSeq` reads as a ready handoff and answers, by its id and the seq it cites, a logged `prepare_handoff` call.
function readyAfter(index, pauseSeq) {
  for (const [seq, fact] of index) {
    if (seq > pauseSeq && fact.ready != null && fact.succeeded?.callId === fact.ready.callId
      && fact.succeeded.callSeqs.some(callSeq => index.get(callSeq)?.prepareCall === fact.ready.callId)) return true;
  }
  return false;
}

/**
 * The phase of a handoff in the open Context Epoch, `{ phase, pauseSeq }`, read from the facts `index` holds of the session's events and the surface `nodes`; the epoch opens at the newest event that opens one (`epoch`).
 * The pause is the first `get_turn_skeleton` call of the epoch (`skeletonCall`, a logged `tool/call`) answered by a result that succeeded (`succeeded`: it cites the call's seq and names its id), `pauseSeq` that call's seq: from it on the phase is `paused`, or `ready` once a result after it reads as a ready handoff answering a logged `prepare_handoff` call (`prepareCall`), whatever the verdicts, the entry or the switches, and it lasts to the end of the epoch. A handoff the model began by hand pauses as an automatic one does.
 * Outside a pause the epoch's newest verdict decides (an epoch's newest verdict by seq, naming a reminder of the open epoch): anything but a `HANDOFF` is `none`; a `HANDOFF` whose entry (`autoEntryOf`) stands on the surface behind it is `entered`, one whose entry was added behind it and the surface no longer holds is over and `none`, and one with no entry behind it is `judged`.
 * Nothing is kept: the arguments are the log's facts and the surface, so a live read and a cold one answer alike.
 * @param {Map<number, object>} index the `seq → fact` Map of the session's events
 * @param {number[]} nodes the surface's seqs in model-visible order
 * @returns {{ phase: 'none'|'judged'|'entered'|'paused'|'ready', pauseSeq: number|null }}
 */
export function handoffPhaseOf(index, nodes) {
  const { epoch, opened, verdicts } = remindersOf(index);
  const pauseSeq = pauseSeqOf(index, opened);
  if (pauseSeq !== null) return { phase: readyAfter(index, pauseSeq) ? 'ready' : 'paused', pauseSeq };
  let latest = null;
  for (const verdict of verdicts) {
    if (index.get(verdict.alertSeq)?.walletAlert?.epoch === epoch && (latest === null || verdict.seq > latest.seq)) latest = verdict;
  }
  if (latest === null || latest.decision !== 'HANDOFF') return { phase: 'none', pauseSeq: null };
  const entry = autoEntryOf(index, nodes);
  if (entry !== null && entry.seq > latest.seq) return { phase: 'entered', pauseSeq: null };
  for (const [seq, fact] of index) {
    if (seq > latest.seq && fact.autoEntry) return { phase: 'none', pauseSeq: null };
  }
  return { phase: 'judged', pauseSeq: null };
}

// The position in `nodes` where the process of the beginning at position `at` starts: the user's own message that is the handoff's gesture alone when the beginning is the host's injection of the skill's instructions, which the host puts on the surface behind the message it read the gesture off and the other messages it injects beside it; `at` itself for any other beginning, a gesture among the user's other words included.
function beginsAt(index, nodes, at) {
  if (!index.get(nodes[at]).injection) return at;
  let from = at - 1;
  while (from >= 0 && index.get(nodes[from]).injection) from -= 1;
  return from >= 0 && index.get(nodes[from]).handoffGesture ? from : at;
}

/**
 * The start of the handoff the open Context Epoch is in the pause of: the seq of the first node of the surface that the attempt which got the pause began with, or null where no pause stands (`pauseSeqOf`), so a handoff that has only begun starts nothing.
 * A beginning is the auto handoff's entry (`autoEntryOf`) or a load of the `sw-handoff` skill (`handoffLoad`): the host's injection of its instructions after the user's gesture, which is cut from the user's own message when that is the gesture alone (`handoffGesture`) and from the instructions themselves when the gesture stands among other words, or the assistant message that holds the model's `skill` call, which goes with its calls and results. Only the beginnings behind the epoch's boundary and ahead of the pause count.
 * The attempt begins at the nearest beginning ahead of the pause. An earlier beginning joins it, and the start moves to the earlier one, only while no user's own message that is no part of a beginning stands between them: the entry the model then loads the skill behind is one attempt, and an attempt that failed before ordinary work is not.
 * Where the surface holds no beginning, the start is the assistant message of the pause's skeleton call, found by the step the logged call names: the call is no node, and cutting at its seq would keep a message that calls with no result. A message the surface no longer holds gives null, which cuts nothing.
 * Nothing is kept: the arguments are the log's facts and the surface's order, so a live read and a cold one answer alike.
 * @param {Map<number, object>} index the `seq → fact` Map of the session's events
 * @param {number[]} nodes the surface's seqs in model-visible order
 * @returns {number|null}
 */
export function handoffStartOf(index, nodes) {
  const { opened } = remindersOf(index);
  const pauseSeq = pauseSeqOf(index, opened);
  if (pauseSeq === null) return null;
  const entry = autoEntryOf(index, nodes)?.seq;
  const beginnings = [];
  nodes.forEach((seq, at) => {
    const fact = index.get(seq);
    if (seq < pauseSeq && (seq === entry || (seq > opened && fact.handoffLoad))) beginnings.push({ at, from: beginsAt(index, nodes, at) });
  });
  if (beginnings.length > 0) {
    let { from } = beginnings.at(-1);
    for (let j = beginnings.length - 2; j >= 0; j -= 1) {
      if (nodes.slice(beginnings[j].at + 1, from).some(seq => index.get(seq).userInput)) break;
      ({ from } = beginnings[j]);
    }
    return nodes[from];
  }
  const { turn, step } = index.get(pauseSeq).owner;
  return nodes.find(seq => seq < pauseSeq && index.get(seq).step?.turn === turn && index.get(seq).step?.step === step) ?? null;
}

/** The surface `nodes` ahead of `start`, a seq of the surface or null, in the surface's order: the nodes a handoff's process has not touched, all of them for no start. */
export function nodesBefore(nodes, start) {
  return start === null ? nodes : nodes.slice(0, nodes.indexOf(start));
}
