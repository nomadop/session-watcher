// lib/harness/dsh/event-facts.js — the semantic facts of DSH events that the inner seal's trigger and slots read (`lib/inner-seal/source.js`): what one event is to them, and, over a frozen log, the original results each pruner replacement stands for.
import { isLoadPayload } from './load-message.js';
import { INNER_SEAL_KIND } from '../../inner-seal/carrier.js';
import { END_RECORD_NAME, SUMMARIZED_OUTCOME, isEndRecord } from '../../inner-seal/end-record.js';
import { CALL_RECORD_NAME, gateVerdictOf } from '../../inner-seal/call-record.js';
import { WALLET_ALERT_RECORD_TYPE, walletAlertOf } from './wallet-alert-record.js';
import { AUTO_HANDOFF_KIND } from './auto-entry.js';
import { pluginRecordType } from './plugin-record.js';
import { startsEpoch } from '../../measurement/source-facts.js';
import { reduceDshEvent } from './transcript-observation.js';
import { HANDOFF_SKILL } from '../../resource-key.js';
import { PREPARE_HANDOFF_TOOL, SKILL_TOOL, TURN_SKELETON_TOOL } from '../../member-rows.js';

/** The source kind of a compact checkpoint, a stock compaction's or a `/sw-continue` clear's, which opens a new range as an inner-seal carrier does. */
export const CHECKPOINT_KIND = 'compact-checkpoint';

// `get_turn_skeleton`, whose call answered with success pauses a handoff, and `prepare_handoff`, whose ready reply an auto handoff goes on from, are named by `lib/member-rows.js`, since the reducer marks their calls.
export { TURN_SKELETON_TOOL, PREPARE_HANDOFF_TOOL };

/** The skill whose load begins a manual handoff, and whose directory holds the auto handoff's instructions beside it (`lib/resource-key.js` names it). */
export { HANDOFF_SKILL };

const END_TYPE = pluginRecordType(END_RECORD_NAME);
const CALL_TYPE = pluginRecordType(CALL_RECORD_NAME);

/** Whether `event` is the end record of an attempt that only summarized (`SUMMARIZED_OUTCOME`), the plugin record a pause's one summary leaves, as `isEndRecord` reads it. */
export const isSummarizedEnd = event => event.type === END_TYPE && isEndRecord(event.data) && event.data.outcome === SUMMARIZED_OUTCOME;

// The marker a `user/message` source is: an inner-seal carrier, a compact checkpoint or a load payload (`isLoadPayload`: the load kind whose first call is the delivery, so the read message that follows it is none).
function markerOf(source) {
  if (source?.kind === INNER_SEAL_KIND) return 'carrier';
  if (source?.kind === CHECKPOINT_KIND) return 'checkpoint';
  return isLoadPayload(source) ? 'payload' : null;
}

// The text of a message's text blocks, in order, with nothing between; none for a content that is no list.
const textOf = message => (Array.isArray(message?.content) ? message.content : [])
  .filter(block => block?.type === 'text' && typeof block.text === 'string').map(block => block.text).join('');

// The `{ callId, token }` a `prepare_handoff` reply states when it reads as a ready handoff: the tool's reply is the JSON of an object whose `status` is `ready` and whose `load_token` is a non-empty text, and a result marked as an error or any other text states none. Only a text that opens an object is parsed, and the call id is read from a result that reads as one.
function readyOf(message) {
  if (message?.isError === true) return null;
  const text = textOf(message);
  if (!text.startsWith('{')) return null;
  try {
    const reply = JSON.parse(text);
    const ready = reply.status === 'ready' && typeof reply.load_token === 'string' && reply.load_token !== '';
    return ready && typeof message.toolCallId === 'string' ? { callId: message.toolCallId, token: reply.load_token } : null;
  } catch {
    return null;
  }
}

// Whether a request message calls the skill tool for `HANDOFF_SKILL`: the model's load of it. A call whose arguments are no JSON object loads nothing.
function callsHandoffSkill(blocks) {
  return blocks.some((block) => {
    if (block?.type !== 'tool-call' || block.name !== SKILL_TOOL) return false;
    try {
      return JSON.parse(block.arguments)?.name === HANDOFF_SKILL;
    } catch {
      return false;
    }
  });
}

// Whether the event is a load of `HANDOFF_SKILL`: the user's slash invocation, a `user/message` whose source is the skill's invocation, or the assistant message that makes the model's `skill` call for it.
const loadsHandoffSkill = (event, message, blocks) => (event.type === 'user/message'
  ? message?.source?.kind === 'skill-invocation' && message.source.name === HANDOFF_SKILL
  : callsHandoffSkill(blocks));

// Whether a user's own message is the gesture of `HANDOFF_SKILL` and nothing else: one line that is the command and its arguments, in text blocks alone. The host reads the gesture anywhere in a message, and a message that says more, or carries an image or a file, is the task's own words, so any doubt reads as no gesture and the handoff begins at the host's injection instead.
const holdsHandoffGesture = message => Array.isArray(message?.content)
  && message.content.every(block => block?.type === 'text' && typeof block.text === 'string')
  && new RegExp(`^/${HANDOFF_SKILL}([ \\t][^\\n]*)?$`, 'u').test(message.content.map(block => block.text).join('\n').trim());

// The call id of a logged `tool/call` that names `name`, null for any other event and for a call with no id.
const loggedCallOf = (event, name) => (event.type === 'tool/call' && event.data?.name === name && typeof event.data.callId === 'string' ? event.data.callId : null);

// The `{ callId, callSeqs }` of a `tool/result` that succeeded: not marked as an error, naming a call id and citing the seqs of the logged calls it answers; a pruner's replacement cites the result it replaces, not a call, and states none.
function succeededOf(event) {
  const message = event.data?.message;
  if (event.type !== 'tool/result' || isPrunedResult(event) || message?.isError === true || typeof message?.toolCallId !== 'string' || !Array.isArray(event.sourceEventSeqs)) return null;
  return { callId: message.toolCallId, callSeqs: event.sourceEventSeqs };
}

/**
 * The facts of one event: whether it is the `system` head (`system/message`) and whether it is a request `header`; the `marker` a `user/message` is, `'carrier'`, `'checkpoint'` or `'payload'`, `null` for any other message and every other type; whether it opens a Context Epoch (`epoch`: the checkpoint replacement the measurement source reads as an epoch boundary, `startsEpoch`); the `step` `{ turn, step }` it completes when it is a non-empty `assistant/message`, else `null`; its `owner`, the `turn` and `step` its data names as they are; whether it is an `assistant` message; whether it is a finished `answer`, an assistant message whose content holds a `text` block and no `tool-call` block, which only the message's own blocks decide, never the stream's finish reason; the call id of a logged `tool/call` that names `get_turn_skeleton`, as `skeletonCall`; whether it is the end record of an attempt that only summarized (`isSummarizedEnd`), as `summarized`; the `{ epoch, lap, lamp }` a wallet reminder record states, as `walletAlert`, and the `{ alertSeq, decision }` a gate call's record carries, as `gateVerdict`, each null for any other event; whether it is the auto handoff's entry (`AUTO_HANDOFF_KIND`), as `autoEntry`, which is no marker; whether it loads `HANDOFF_SKILL`, as `handoffLoad`: the user's slash invocation of it (a `user/message` whose source is a skill invocation of that name) or the assistant message whose `skill` call names it; whether it is a user's own message (`userInput`), one that is the gesture of `HANDOFF_SKILL` alone (`handoffGesture`), and whether it is a message the harness injected beside the user's (`injection`, a `user/message` of any other source); the call id of a logged `tool/call` that names `prepare_handoff`, as `prepareCall`, and the `{ callId, token }` of a `tool/result` whose reply reads as a ready handoff, as `ready`, each null for any other event, a pair meeting by `owner` and the call id (`autoReadyOf`); the `{ callId, callSeqs }` of a `tool/result` that succeeded (`succeededOf`), as `succeeded`, else null; and the call a pruner's replacement result answers, as `pruned` `{ turn, step, callId }` as its data names them, else `null`. Total over malformed events.
 * @returns {{ system: boolean, header: boolean, marker: 'carrier'|'checkpoint'|'payload'|null, epoch: boolean, step: { turn: number, step: number }|null, owner: { turn: unknown, step: unknown }, assistant: boolean, answer: boolean, skeletonCall: string|null, summarized: boolean, walletAlert: { epoch: number, lap: number, lamp: 'white'|'green'|'amber'|'red' }|null, gateVerdict: { alertSeq: number, decision: string }|null, autoEntry: boolean, handoffLoad: boolean, userInput: boolean, handoffGesture: boolean, injection: boolean, prepareCall: string|null, ready: { callId: string, token: string }|null, succeeded: { callId: string, callSeqs: number[] }|null, pruned: { turn: unknown, step: unknown, callId: unknown }|null }}
 */
export function eventFactOf(event) {
  const message = event.data?.message ?? event.data;
  const assistant = event.type === 'assistant/message';
  // A message without a content array yields no blocks.
  const blocks = assistant && Array.isArray(message?.content) ? message.content : [];
  const marker = event.type === 'user/message' ? markerOf(message?.source) : null;
  return {
    system: event.type === 'system/message',
    header: event.type === 'request/header',
    marker,
    epoch: marker === 'checkpoint' && startsEpoch(reduceDshEvent(event)),
    step: blocks.length > 0 ? { turn: event.data.turn, step: event.data.step } : null,
    owner: { turn: event.data?.turn, step: event.data?.step },
    assistant,
    answer: blocks.some(block => block?.type === 'text') && !blocks.some(block => block?.type === 'tool-call'),
    skeletonCall: loggedCallOf(event, TURN_SKELETON_TOOL),
    summarized: isSummarizedEnd(event),
    walletAlert: event.type === WALLET_ALERT_RECORD_TYPE ? walletAlertOf(event.data) : null,
    gateVerdict: event.type === CALL_TYPE ? gateVerdictOf(event.data) : null,
    autoEntry: event.type === 'user/message' && message?.source?.kind === AUTO_HANDOFF_KIND,
    handoffLoad: loadsHandoffSkill(event, message, blocks),
    userInput: event.type === 'user/message' && message?.source?.kind === 'user',
    handoffGesture: event.type === 'user/message' && message?.source?.kind === 'user' && holdsHandoffGesture(message),
    injection: event.type === 'user/message' && message?.source?.kind !== 'user',
    prepareCall: loggedCallOf(event, PREPARE_HANDOFF_TOOL),
    ready: event.type === 'tool/result' ? readyOf(event.data?.message) : null,
    succeeded: succeededOf(event),
    pruned: isPrunedResult(event) ? { turn: event.data?.turn, step: event.data?.step, callId: event.data?.message?.toolCallId } : null,
  };
}

/** Whether `event` is a tool result that replaces the result it cites: the pruner's replacement. A fork's closing result also cites an event (the call's execution record), but appends. */
export const isPrunedResult = event => event.type === 'tool/result' && event.surfaceOp?.op === 'replace';

/** The seqs of the results a pruner's replacement `event` stands for, found through `bySeq`, a `seq → event` Map: what it cites, each cited replacement followed to what it cites in turn (the pruner prunes every over-budget result of the surface, a replacement included once its budget is tightened). A log that cannot be followed, a citation it holds no event for, one that cites nothing or one that cites itself, is the caller's to convert: it throws. */
export const originalsOf = (event, bySeq) => event.sourceEventSeqs.flatMap(seq => {
  const cited = bySeq.get(seq);
  return isPrunedResult(cited) ? originalsOf(cited, bySeq) : [seq];
});

/**
 * The `seq → fact` Map of the frozen raw `events`, each fact `eventFactOf`'s with its `originals` beside it: the original results a pruner replacement stands for, each replacement it replaced followed through, and none for any other event.
 * @returns {Map<number, ReturnType<typeof eventFactOf> & { originals: number[] }>}
 */
export function eventFactsOf(events) {
  const bySeq = new Map(events.map(event => [event.seq, event]));
  return new Map(events.map(event => [event.seq, { ...eventFactOf(event), originals: isPrunedResult(event) ? originalsOf(event, bySeq) : [] }]));
}

/**
 * The seq of the latest event of the frozen raw `events` that opens a Context Epoch (`epoch` of its fact), null where none does.
 * @param {{ seq: number }[]} events
 * @param {Map<number, { epoch: boolean }>} facts `eventFactsOf(events)`
 * @returns {(number|null)}
 */
export function epochStartOf(events, facts) {
  let start = null;
  for (const { seq } of events) if (facts.get(seq)?.epoch === true) start = seq;
  return start;
}
