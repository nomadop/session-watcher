// lib/harness/dsh/recall-entries.js — the DSH adapter of the recall judge (`lib/recall-judge.js`) and of the seal chain (`lib/inner-seal/seal-chain.js`): the neutral entry each session event translates to. It translates and decides nothing else: the seal chain is judged by `lib/inner-seal/seal-chain.js`, the judge is driven and its judgement related to its main call by `lib/inner-seal/recall-feed.js`, and the Source's lane, which the recall projection (`lib/inner-seal/recall-projection.js`) reads, and the monitor's settlement (`dsh/src/monitor-settlement-recall.js`) feed that same module the same entries.
// An entry is `{ seq, epochStart?, attempt?, call?, commit?, carrier?, request?, dispatch?, block?, result? }`, the event as the neutral layer reads it. `attempt: true` is an attempt record that shows a message tail, `call: { attempt }` a call record naming its attempt, and `commit: { call }` a carrier of the shape a seal commits, `call` the call record it cites first; whether they make a seal is the chain's to say. `request` is `{ step, calls: [{ id, event?, skill? }] }`. `block` is `{ step, callId }` and `dispatch` the same with `state?: { key, operation, read? }`, given where the state item table (`lib/harness/dsh/carrier-table.js`) identifies the call as a read or write of one item of the state block. `result` is `{ step, callId, toolUseId, skipped?, ok?, text? }`: the call's original answer, `toolUseId` the id the call's `tool-use` and `tool-result` observations carry (`callIdOf`), by which the recall feed asks for the call's Attribution Record, `skipped` where the loop answered the call without dispatching it, `ok` where the answer is an original success (`isOriginalSuccess`), `text` the single text block of such an answer.
// The inner quote reads the same entries and feed in one pass over a log (`recallReadOf`), at the cut the log has then.
// What an event translates to is decoded by stateless functions, which keep nothing between events: `createRecallEntries` is those functions made one entry per event. Three of them are exported for a reader that folds the log by another route and must read the same facts: `carrierFactOf(event)`, `callIdentityOf(data, id)` and `isOriginalSuccess(event)`, which every reader of an answer shares, the inner monitor's fold among them.
// Four facts widen the judge's recall past the event reads, each given only where the log proves its shape and left out where it does not, so that a doubt never counts a recall:
// - A skill load: a call of the `skill` tool names its skill by the `name` argument, and the request gives `skill`; its answer gives `ok`, which the judge reads against the table of the carriers.
// - The answer of any other call: the entry gives the identity of the call, whether the answer proves anything (`ok`) and, of an original answer that is one text block, its text. What a call returned of files is its Attribution Record, which the recall feed asks for by `toolUseId` (`lib/inner-seal/recall-feed.js`); the adapter names no file, reads no window and resolves no path, whatever the tool. An event that names no valid call (a turn or step that is no index, a call id that is no text) gives no `dispatch`, `block` or `result` and so no `toolUseId`, and keeps its `seq`; a replacement of a result by the pruner is no answer and gives no `result`.
// - A carrier: a `user/message` of the inner seal that replaces the surface and is of the carried evidence shape (`isCarriedEvidenceSource`) gives the lines each path entry writes (those it leaves out of its text included), the skills it writes, and its pruned record. A pruned record that fails its shape is none. A carrier gives these whether or not it still stands on the surface; any other event gives none.
// - A state read: a call the table identifies as a read of one item of the state block names the item at its dispatch (`state`: its `key`, its `operation`, and for a read `read(text)`, the item's reading of an answer bound to the call's arguments, since the answer's event holds neither them nor the tool's name), and the carrier gives the state block it shows (`state`, as its source holds it). The adapter decodes no answer and compares no value: the feed runs `read` on the text of the answer and the judge compares what it reads with the block.
import { eventFactOf } from './event-facts.js';
import { eventReadTargetOf } from './event-read.js';
import { pluginRecordType } from './plugin-record.js';
import { callIdOf, foldInputOf, isMainCall } from './transcript-observation.js';
import { isCarriedEvidenceSource } from '../../carried-evidence.js';
import { stateCallOf, stateSameOf } from './carrier-table.js';
import { callSeqOf } from '../../inner-seal/carrier.js';
import { prunedOf } from '../../inner-seal/carrier-data.js';
import { ATTEMPT_RECORD_NAME, isAttemptRecord } from '../../inner-seal/attempt-record.js';
import { CALL_RECORD_NAME, isCallRecord } from '../../inner-seal/call-record.js';
import { createRecallFeed } from '../../inner-seal/recall-feed.js';
import { callRecallOf } from '../../recall-judge.js';
import { READ_BLOCK_RECORD_NAME, isReadBlockRecord } from '../../inner-seal/read-block-record.js';
import { startsEpoch } from '../../measurement/source-facts.js';
import { SKILL_TOOL } from '../../member-rows.js';

const ATTEMPT_TYPE = pluginRecordType(ATTEMPT_RECORD_NAME);
const CALL_TYPE = pluginRecordType(CALL_RECORD_NAME);
const READ_BLOCK_TYPE = pluginRecordType(READ_BLOCK_RECORD_NAME);

/** The code DSH's loop gives the result of a call it skipped after a cancellation, one it never dispatched. */
const ABORTED_BEFORE_DISPATCH = 'ABORTED_BEFORE_DISPATCH';

/** The key of the step an event's data names: its turn and step. */
export const stepKey = ({ turn, step } = {}) => `${turn}:${step}`;

const isIndex = value => Number.isSafeInteger(value) && value >= 0;
const isId = value => typeof value === 'string' && value !== '';

/**
 * The identity of the call an event of the loop names, `data` the event's data and `id` the call id it holds: `{ step, callId, toolUseId }` with the key of its step, the id, and the id qualified as the observations of the call name it (`callIdOf`); null where the turn or step is no index or the id is no text, the checks the reducer applies (`dispatchedCallIdOf` and the `tool/result` reduction in `transcript-observation.js`). The parts are judged before they are joined: two events that name no valid call do not name one call.
 * @param {object|undefined} data
 * @param {unknown} id
 * @returns {{ step: string, callId: string, toolUseId: string }|null}
 */
export const callIdentityOf = (data, id) => (isIndex(data?.turn) && isIndex(data?.step) && isId(id)
  ? { step: stepKey(data), callId: id, toolUseId: callIdOf(data.turn, data.step, id) }
  : null);

/**
 * Whether a `tool/result` event is an original success, the one answer that proves anything of what its call returned: an append of the loop, not a replacement of an earlier result, that the host did not mark as an error (`isError` of its message, an `error` of its data). A non-zero exit of a shell is no host error and is such an answer.
 * @param {object} event
 * @returns {boolean}
 */
export const isOriginalSuccess = ({ surfaceOp, data }) => surfaceOp === 'append' && data?.message?.isError !== true && (data?.error === undefined || data?.error === null);

// The text argument `name` of a tool-call block, none where the arguments are no JSON object holding one.
function textArgument(block, name) {
  try {
    const value = JSON.parse(block.arguments)[name];
    return typeof value === 'string' ? value : undefined;
  } catch {
    return undefined;
  }
}

// The name of the skill a `skill` call loads, none where the call is another tool's or names none.
function skillOf(block) {
  const name = block.name === SKILL_TOOL ? textArgument(block, 'name') : undefined;
  return name === '' ? undefined : name;
}

/**
 * The request a main call is: its step and each `tool-call` block of its message with the event an event read of its own session names or the skill a load names.
 * @param {object} event a main call (`isMainCall`)
 * @param {{ sessionId: string }} context
 * @returns {{ step: string, calls: { id: string, event?: number, skill?: string }[] }}
 */
export function requestFactOf(event, { sessionId }) {
  const content = event.data?.message?.content;
  const blocks = Array.isArray(content) ? content.filter(block => block?.type === 'tool-call') : [];
  return {
    step: stepKey(event.data),
    calls: blocks.map((block) => {
      const target = eventReadTargetOf(block);
      const skill = skillOf(block);
      return {
        id: block.id,
        ...(target !== undefined && (target.sessionId === undefined || target.sessionId === sessionId) ? { event: target.seq } : {}),
        ...(skill === undefined ? {} : { skill }),
      };
    }),
  };
}

/**
 * The carrier the event is, as the judge's table takes it, null for any other event: a committed replacement of the inner seal whose source has the carried evidence shape.
 * @param {object} event
 * @returns {{ written: { path: string, lines: string[] }[], skills: string[], pruned: { files: { path: string, lines: string[] }[], skills: string[] }, state?: { asOfSeq: number, items: object } }|null}
 */
export function carrierFactOf(event) {
  if (event.type !== 'user/message' || eventFactOf(event).marker !== 'carrier' || event.surfaceOp?.op !== 'replace') return null;
  const { source } = event.data;
  if (!isCarriedEvidenceSource(source)) return null;
  const pruned = prunedOf(event.data);
  const textsOf = lines => lines.map(([, text]) => text);
  return {
    written: source.paths.map(({ path, write = [] }) => ({ path, lines: textsOf(write) })),
    skills: (source.skills ?? []).filter(skill => skill.removed !== true).map(({ name }) => name),
    pruned: { files: pruned?.files.map(({ path, lines }) => ({ path, lines: textsOf(lines) })) ?? [], skills: pruned?.skills.map(({ name }) => name) ?? [] },
    ...(source.state === undefined ? {} : { state: source.state }),
  };
}

const factOf = (key, fact) => (fact === null ? {} : { [key]: fact });

// The identity of the call an event names, as the `dispatch` or `block` of an entry holds it, none where the event names no valid call.
function callFactOf(data, id) {
  const identity = callIdentityOf(data, id);
  return identity === null ? null : { step: identity.step, callId: identity.callId };
}

// The text of an original answer that is one text block, none for any other.
function singleTextOf(message) {
  const [block, ...rest] = Array.isArray(message?.content) ? message.content : [];
  return rest.length === 0 && block?.type === 'text' && typeof block.text === 'string' ? block.text : undefined;
}

// The answer of a call: its identity, whether the loop answered it without dispatching it, whether the answer proves anything and, where it does and is one text block, that text, which the reading of a state call decodes. A replacement of an earlier result is no answer and gives none, nor does an event that names no valid call.
function answerFactOf(event) {
  const { data } = event;
  const identity = callIdentityOf(data, data?.message?.toolCallId);
  if (identity === null || event.surfaceOp !== 'append') return null;
  const ok = isOriginalSuccess(event);
  const text = ok ? singleTextOf(data.message) : undefined;
  return {
    ...identity, ...(data.error?.code === ABORTED_BEFORE_DISPATCH ? { skipped: true } : {}), ...(ok ? { ok: true } : {}), ...(text === undefined ? {} : { text }),
  };
}

// The dispatch of a call: its identity and, where the state item table identifies the call as a read or write of one item of the state block, the item (`stateCallOf`), which the answer of the call is read by.
function dispatchFactOf(data) {
  const call = callFactOf(data, data?.callId);
  if (call === null) return null;
  const state = stateCallOf(data);
  return state === undefined ? call : { ...call, state };
}

// The request, dispatch, block record or answer the event is, none for any other event. A block record is the read guard's `inner-read-block` plugin record that reads as one.
function factsOf(event, context) {
  const { type, data } = event;
  if (isMainCall(event)) return { request: requestFactOf(event, context) };
  if (type === 'tool/call') return factOf('dispatch', dispatchFactOf(data));
  if (type === READ_BLOCK_TYPE) return event.ignorable === true && isReadBlockRecord(data) ? factOf('block', callFactOf(data, data.callId)) : {};
  if (type === 'tool/result') return factOf('result', answerFactOf(event));
  return {};
}

// The attempt or call record the event is, none for any other event. An attempt whose tail is no message is no attempt the monitor shows (`isMessage` in `dsh/src/inner-monitor-read.js`), and the Source reads the chains the monitor shows (`test/dsh.source-driver.test.js` `holds no message tail`).
function recordFactsOf(event) {
  if (event.ignorable !== true) return {};
  if (event.type === ATTEMPT_TYPE) {
    const tail = event.data?.request?.messages?.tail;
    return isAttemptRecord(event.data) && Array.isArray(tail?.content) ? { attempt: true } : {};
  }
  return event.type === CALL_TYPE && isCallRecord(event.data) ? { call: { attempt: event.data.attempt } } : {};
}

// The carrier of the shape a seal commits (the call record it cites first, and slots), none for any other event.
function commitFactOf(event, input) {
  if (!Array.isArray(input.sealed) || !Array.isArray(event.data?.source?.slots)) return {};
  const call = callSeqOf(input.sealed);
  return Number.isSafeInteger(call) ? { commit: { call } } : {};
}

/**
 * The entries of one session's log, fed each event with the input the measurement source fold takes of it (`foldInputOf`), whose epoch boundary and cited seqs it reads; the input of an event that is neither a checkpoint nor a carrier may be `{ seq, observations: [] }`.
 * `push(event, input)` answers `{ entry }`, the event as the neutral layer reads it, the fields of the header of this file. Nothing of the seal chain is judged here: `entry` carries the records the chain reads (`attempt`, `call`, `commit`) and no `sealed`. An entry is made of its event alone, so the entries of one log are the same in whatever order of readers they are made.
 * @param {{ sessionId: string }} options
 * @returns {{ push: (event: object, input: { observations: object[], sealed?: number[] }) => { entry: object } }}
 */
export function createRecallEntries({ sessionId }) {
  function push(event, input) {
    const facts = factsOf(event, { sessionId });
    const carrier = carrierFactOf(event);
    const entry = {
      seq: event.seq, ...(startsEpoch(input) ? { epochStart: true } : {}), ...recordFactsOf(event), ...commitFactOf(event, input), ...(carrier === null ? {} : { carrier }), ...facts,
    };
    return { entry };
  }

  return { push };
}

/**
 * The input the measurement source fold takes of each event of a DSH session, `foldInputOf` with the entry the event translates to as its `lane`: the one place the Source's lane is made, for the DSH Source driver. The entry is decoded once, from the event and its input, and the fold keeps it as it came: the judgement of it is the recall projection's, behind the attribution of the frame that carries it.
 * @param {{ sessionId: string }} options as `createRecallEntries` takes them
 * @returns {(event: object) => object}
 */
export function createFoldInputs({ sessionId }) {
  const entries = createRecallEntries({ sessionId });
  return (event) => {
    const input = foldInputOf(event);
    return { ...input, lane: entries.push(event, input).entry };
  };
}

/**
 * The quote's reading of a session's log: the judge's reading of every request of the log's open Context Epoch, as `{ verdictOf(seq), omits(event), table() }`. The fold starts at the epoch's last start (`eventFactOf(event).epoch`, the event the Source's prefix reads), or at the log's first event where it holds none; an event before it, a checkpoint's kept tail among them, has no verdict and omits nothing. The log is read through the recall feed (`lib/inner-seal/recall-feed.js`) that keeps its samples; this function translates an event to the feed's seq and call keys (`callIdentityOf`) and keeps no judge state.
 * `verdictOf(seq)` answers the judge's verdict of the main call at `seq` over the whole log read, `'pure'`, `'other'` or `'unknown'`, and null for a request no seal of the epoch precedes and for a seq that is no main call of the epoch.
 * `omits(event)` answers whether the event is content the quote leaves out of A: the result of a recall call, a pruner's replacement of it included (the replacement keeps the result's turn, step and call id, which identify the call), whatever request the call is in and however that request is judged, and the assistant message of a pure request. A call a request still leaves unsettled is no recall; every other event is kept.
 * `table()` answers the carrier state table of that epoch after the last event read, the table the judge holds (`lib/carrier-state-table.js` reads it, `lineStateOf` among them); it names nothing before the epoch's first carrier.
 * `input` of an event is read only for a checkpoint and a carrier, the events whose input the adapter reads; the other events take no observations.
 * `recordOf(toolUseId)` answers the Attribution Record of the call that id names, or null where there is none (the reader of the attribution store, `dsh/src/attribution-reader.js`); where it is not given no call has one, and a call of any tool but an event read, a skill load, a state read the block of the epoch shows the value of or a call a Read Block took is no recall.
 * @param {object[]} events a session's events in log order
 * @param {{ sessionId: string, recordOf?: (toolUseId: string) => (object|null) }} options
 * @returns {{ verdictOf: (seq: number) => ('pure'|'other'|'unknown'|null), omits: (event: object) => boolean, table: () => object }}
 */
export function recallReadOf(events, { sessionId, recordOf }) {
  const entries = createRecallEntries({ sessionId });
  const feed = createRecallFeed({ retain: true, recordOf, same: stateSameOf });
  for (const event of events.slice(Math.max(events.findLastIndex(each => eventFactOf(each).epoch), 0))) {
    const { marker } = eventFactOf(event);
    const input = marker === 'checkpoint' || marker === 'carrier' ? foldInputOf(event) : { seq: event.seq, observations: [] };
    feed.push(entries.push(event, input).entry);
  }
  const { verdictOf, table } = feed;
  const omits = (event) => {
    if (event.type === 'assistant/message') return verdictOf(event.seq) === 'pure';
    const identity = event.type === 'tool/result' ? callIdentityOf(event.data, event.data?.message?.toolCallId) : null;
    return identity !== null && callRecallOf(feed.callOf(identity.step, identity.callId)) === 'recall';
  };
  return { verdictOf, omits, table };
}
