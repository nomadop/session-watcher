// lib/auto-handoff/phase.js — the phase of a session's automatic handoff, the wallet reminder still owed a verdict and where the handoff's process starts, read off a handoff view (`reads.js`): the one reading the wallet reminders' gate, the calibration clock, the seal, the handoff tools and the auxiliary call entry share.
// It imports no host: its argument is the view, so a host that states the neutral facts of `lib/handoff-facts.js` is read as the scenario table (`test/helpers/handoff-scenarios.js`) states them.
import { INPUT_SOURCES } from '../handoff-facts.js';
import { PREPARE_HANDOFF_TOOL, TURN_SKELETON_TOOL } from '../member-rows.js';
import { executionsAnswered, factsOf, readyTokenOf } from './reads.js';

const { ENTRY, GESTURE, USER, SKILL, SKILL_CALL, PAYLOAD, INJECTION } = INPUT_SOURCES;

const NONE = Object.freeze({ phase: 'none', pauseSeq: null });

// The newest reminder each epoch has stated, `epoch → { alertSeq, lamp }`: a reminder belongs to the epoch its own record states, so one recorded after a boundary for the epoch that ended is never the newest of the open one. `alerts` ascend by seq.
function newestAlerts(alerts) {
  const newest = new Map();
  for (const [alertSeq, { epoch, lamp }] of alerts) newest.set(epoch, { alertSeq, lamp });
  return newest;
}

/**
 * The wallet reminder the gate has still to judge, `{ alertSeq, lamp }`, or null: the newest reminder of the open Context Epoch, the epoch its own record states, which no verdict names. The open epoch is the count of the epochs the log opened. A verdict names a reminder by the seq it carries, so the epoch a verdict or a reminder was written in decides nothing, and a reminder recorded late for an epoch that has ended is never the newest of the open one.
 * Nothing is kept: the view is the log's own, so a live read and a cold one answer alike, and a monitor that is absent or failed takes nothing from it.
 *
 * @param {object} view the handoff view
 * @returns {{ alertSeq: number, lamp: string }|null}
 */
export function pendingAlertOf(view) {
  const { epochs, alerts, verdicts } = factsOf(view);
  const alert = newestAlerts(alerts).get(epochs.length);
  return alert === undefined || verdicts.some(({ alertSeq }) => alertSeq === alert.alertSeq) ? null : alert;
}

// The seq of the first `get_turn_skeleton` execution after `opened` that a succeeded answer cites: the answer cites the row's seq (`executionsAnswered`). The row, not the proposal that preceded it, is the pause: a sibling tool's result may stand between them. Null where none is.
function pauseSeqOf(facts, opened) {
  let pause = null;
  for (const answer of facts.answers) {
    if (!answer.succeeded) continue;
    for (const callSeq of executionsAnswered(facts, answer, TURN_SKELETON_TOOL)) {
      if (callSeq > opened && (pause === null || callSeq < pause)) pause = callSeq;
    }
  }
  return pause;
}

// Whether a result after `pauseSeq` answers a logged `prepare_handoff` execution (`executionsAnswered`) and reads as a ready handoff. The answer is paired before its content is read: another tool's result need not be a text.
function readyAfter(facts, pauseSeq) {
  const { answers, results } = facts;
  return answers.some(answer => answer.sourceOrdinal > pauseSeq && answer.succeeded
    && executionsAnswered(facts, answer, PREPARE_HANDOFF_TOOL).length > 0
    && results.has(answer.sourceOrdinal) && readyTokenOf(results.get(answer.sourceOrdinal)) !== null);
}

// The seq of the auto handoff's entry that stands on the surface for the open epoch, or null: the newest entry node behind the surface's newest epoch-opening node, so one a stock checkpoint kept in its tail is no entry of this epoch.
function surfaceEntryOf(nodes, { epochs, inputs }) {
  const opening = new Set(epochs);
  let openedAt = -1;
  for (const seq of nodes) if (opening.has(seq) && seq > openedAt) openedAt = seq;
  let entry = null;
  for (const seq of nodes) if (inputs.get(seq) === ENTRY && seq > openedAt && (entry === null || seq > entry)) entry = seq;
  return entry;
}

/**
 * The phase of a handoff in the open Context Epoch, `{ phase, pauseSeq }`, read off the view; the epoch opens at the last of the epochs the log opened.
 * The pause is the first `get_turn_skeleton` execution of the epoch answered by a result that succeeded (`pauseSeqOf`), `pauseSeq` that row's seq: from it on the phase is `paused`, or `ready` once a result after it reads as a ready handoff answering a logged `prepare_handoff` execution, whatever the verdicts, the entry or the switches, and it lasts to the end of the epoch. A handoff the model began by hand pauses as an automatic one does.
 * Outside a pause the epoch's newest verdict decides (the newest by seq, naming a reminder of the open epoch): anything but a `HANDOFF` is `none`; a `HANDOFF` whose entry stands on the surface behind it is `entered`, one whose entry was added behind it and the surface no longer holds is over and `none`, and one with no entry behind it is `judged`.
 * Nothing is kept: the view is the log's own and the surface's order, so a live read and a cold one answer alike.
 *
 * @param {object} view the handoff view
 * @returns {{ phase: 'none'|'judged'|'entered'|'paused'|'ready', pauseSeq: number|null }}
 */
export function phaseOf(view) {
  const facts = factsOf(view);
  const { epochs, alerts, verdicts, inputs } = facts;
  const pauseSeq = pauseSeqOf(facts, epochs.at(-1) ?? -1);
  if (pauseSeq !== null) return { phase: readyAfter(facts, pauseSeq) ? 'ready' : 'paused', pauseSeq };
  let latest = null;
  for (const verdict of verdicts) {
    if (alerts.get(verdict.alertSeq)?.epoch === epochs.length && (latest === null || verdict.seq > latest.seq)) latest = verdict;
  }
  if (latest === null || latest.decision !== 'HANDOFF') return NONE;
  const entry = surfaceEntryOf(view.nodes, facts);
  if (entry !== null && entry > latest.seq) return { phase: 'entered', pauseSeq: null };
  for (const [seq, source] of inputs) {
    if (seq > latest.seq && source === ENTRY) return NONE;
  }
  return { phase: 'judged', pauseSeq: null };
}

const isInjection = source => source === ENTRY || source === SKILL || source === PAYLOAD || source === INJECTION;
const isHandoffLoad = source => source === SKILL || source === SKILL_CALL;
const isUserInput = source => source === USER || source === GESTURE;

// The position in `nodes` where the process of the beginning at position `at` starts: the user's own message that is the handoff's gesture alone when the beginning is the host's injection of the skill's instructions, which the host puts on the surface behind the message it read the gesture off and the other messages it injects beside it; `at` itself for any other beginning, a gesture among the user's other words included.
function beginsAt(nodes, inputs, at) {
  if (!isInjection(inputs.get(nodes[at]))) return at;
  let from = at - 1;
  while (from >= 0 && isInjection(inputs.get(nodes[from]))) from -= 1;
  return from >= 0 && inputs.get(nodes[from]) === GESTURE ? from : at;
}

// The surface node that proposed the pause's execution, the assistant message of the `get_turn_skeleton` call, or null where the surface no longer holds it.
function proposalNodeOf(view, pauseSeq, { executions }) {
  const identity = executions.get(pauseSeq).toolUseId;
  const proposals = new Set(view.observations.filter(observation => observation.type === 'tool-use' && observation.toolUseId === identity).map(observation => observation.sourceOrdinal));
  return view.nodes.find(seq => seq < pauseSeq && proposals.has(seq)) ?? null;
}

/**
 * The start of the handoff the open Context Epoch is in the pause of: the seq of the first node of the surface that the attempt which got the pause began with, or null where no pause stands, so a handoff that has only begun starts nothing.
 * A beginning is the auto handoff's entry or a load of the `sw-handoff` skill: the host's injection of its instructions after the user's gesture, which is cut from the user's own message when that is the gesture alone and from the instructions themselves when the gesture stands among other words, or the assistant message that holds the model's `skill` call, which goes with its calls and results. Only the beginnings behind the epoch's last boundary and ahead of the pause count.
 * The attempt begins at the nearest beginning ahead of the pause. An earlier beginning joins it, and the start moves to the earlier one, only while no user's own message that is no part of a beginning stands between them: the entry the model then loads the skill behind is one attempt, and an attempt that failed before ordinary work is not.
 * Where the surface holds no beginning, the start is the assistant message that proposed the pause's `get_turn_skeleton` call: the execution is no node, and cutting at its seq would keep a message that calls with no result. A message the surface no longer holds gives null, which cuts nothing.
 * Nothing is kept: the view is the log's own and the surface's order, so a live read and a cold one answer alike.
 *
 * @param {object} view the handoff view
 * @returns {number|null}
 */
export function startOf(view) {
  const facts = factsOf(view);
  const opened = facts.epochs.at(-1) ?? -1;
  const pauseSeq = pauseSeqOf(facts, opened);
  if (pauseSeq === null) return null;
  const { inputs } = facts;
  const { nodes } = view;
  const entry = surfaceEntryOf(nodes, facts);
  const beginnings = [];
  nodes.forEach((seq, at) => {
    if (seq < pauseSeq && (seq === entry || (seq > opened && isHandoffLoad(inputs.get(seq))))) beginnings.push({ at, from: beginsAt(nodes, inputs, at) });
  });
  if (beginnings.length === 0) return proposalNodeOf(view, pauseSeq, facts);
  let { from } = beginnings.at(-1);
  for (let j = beginnings.length - 2; j >= 0; j -= 1) {
    if (nodes.slice(beginnings[j].at + 1, from).some(seq => isUserInput(inputs.get(seq)))) break;
    ({ from } = beginnings[j]);
  }
  return nodes[from];
}

/** The surface `nodes` ahead of `start`, a seq of the surface or null, in the surface's order: the nodes a handoff's process has not touched, all of them for no start. */
export function nodesBefore(nodes, start) {
  return start === null ? nodes : nodes.slice(0, nodes.indexOf(start));
}
