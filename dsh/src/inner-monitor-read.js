// dsh/src/inner-monitor-read.js — the monitor projection and the read side of attempts, handoffs and settlements.
// The kit supplies the DSH record and stream readers; the session reader supplies the log.
import { READ_OVERLAP_SHARE } from '../../lib/constants.js';
import { callIdOf, callUsageOf, foldInputOf, isMainCall } from '../../lib/harness/dsh/transcript-observation.js';
import { callSeqOf, userSlotSeqsOf } from '../../lib/inner-seal/carrier.js';
import { attemptQuoteOf, isAttemptRecord, isScoreAttemptRecord } from '../../lib/inner-seal/attempt-record.js';
import { GATE_PURPOSE, gateVerdictOf, isCallRecord, isCarrierCache, isGateVerdict } from '../../lib/inner-seal/call-record.js';
import { SCORE_OUTCOMES, SEAL_OUTCOMES, SUMMARIZED_OUTCOME, isEndRecord } from '../../lib/inner-seal/end-record.js';
import { READ_BLOCK_RECORD_NAME, isReadBlockRecord } from '../../lib/inner-seal/read-block-record.js';
import { READ_OVERLAP_RECORD_NAME, isReadOverlapRecord } from '../../lib/inner-seal/read-overlap-record.js';
import { isQuote } from '../../lib/inner-seal/quote.js';
import { carriesEvidence, stateOperationOf } from '../../lib/harness/dsh/carrier-table.js';
import { carriedEvidence, carriedNote, isCarriedEvidenceSource, renderCarried, runsOf } from '../../lib/carried-evidence.js';
import { prunedOf } from '../../lib/inner-seal/carrier-data.js';
import { emptyTable, isTable, noteCarrier, noteRead } from '../../lib/carrier-state-table.js';
import { returnedOf } from '../../lib/tool-evidence.js';
import { callIdentityOf, carrierFactOf, isOriginalSuccess } from '../../lib/harness/dsh/recall-entries.js';
import { eventFactOf } from '../../lib/harness/dsh/event-facts.js';
import { eventReadTargetOf } from '../../lib/harness/dsh/event-read.js';
import { pluginRecordType } from '../../lib/harness/dsh/plugin-record.js';
import { LOAD_MESSAGE_KIND, isLoadPayload, loadCallsOf } from '../../lib/harness/dsh/load-message.js';
import { eventDisplayText, eventPreviewText, slotSourceOf, sourceEventView } from '../../lib/harness/dsh/inner-monitor-source.js';
import {
  foldSourceFacts, initialSourceFacts, isSourceFacts, startsEpoch,
} from '../../lib/measurement/source-facts.js';
import { stockOf, uncachedOf } from '../../lib/measurement/usage.js';
import { answerWireOf, listWireOf } from '../../lib/compaction-wire.js';
import { checkpointTokenOf } from './handoff-text.js';
import { loadedTokenOf } from '../../lib/loaded-lead.js';
import { settlementRecallOf } from './monitor-settlement-recall.js';
import { slotToolsOf, STATE_WARNING } from './inner-monitor-tools.js';
import { INNER_ATTEMPT_RECORD_TYPE, INNER_CALL_RECORD_TYPE, INNER_END_RECORD_TYPE, messageOf } from './inner-seal.js';
import { WALLET_ALERT_RECORD_TYPE, isWalletAlertRow, walletAlertRowOf } from '../../lib/harness/dsh/wallet-alert-record.js';

/** The projection key the registry keeps the attempts' summaries under. */
export const MONITOR_PROJECTION_KEY = 'session-watcher/inner-monitor';
/** The longest text a summary or a slot row keeps of a prompt, a response, a reason, a thrown message or a source; the record at the seq the summary names holds the whole. */
export const PREVIEW_SOURCE_CHARS = 500;

const RECORD_TYPES = [INNER_ATTEMPT_RECORD_TYPE, INNER_CALL_RECORD_TYPE, INNER_END_RECORD_TYPE, WALLET_ALERT_RECORD_TYPE];
const READ_BLOCK_TYPE = pluginRecordType(READ_BLOCK_RECORD_NAME);
/** The kind of slot warning a read the guard blocked raises. */
const READ_BLOCK_WARNING = 'read-block';
const READ_OVERLAP_TYPE = pluginRecordType(READ_OVERLAP_RECORD_NAME);
/** The kind of slot warning a read raises that returned mostly held lines, which the guard let through and recorded, or mostly lines a seal pruned, which the answer shows. */
const READ_OVERLAP_WARNING = 'read-overlap';
const USAGE_FIELDS = ['input', 'output', 'cacheRead', 'cacheWrite'];

const isUserMessage = event => event.type === 'user/message';
const isCarrier = event => eventFactOf(event).marker === 'carrier';

// The text of the first text block of a message's content, undefined where it has none.
const firstTextOf = message => (Array.isArray(message?.content) ? message.content.find(block => block?.type === 'text')?.text : undefined);

// The messages of a handoff load: the payload is a `load_handoff` call whose text is the JSON of the fields the model resumes from, the optional read message holds the kept text, and the follow-up opens by naming the loaded token.
const isHandoffPayload = event => isUserMessage(event) && isLoadPayload(event.data?.source);
const isHandoffReads = event => isUserMessage(event) && event.data?.source?.kind === LOAD_MESSAGE_KIND && !isLoadPayload(event.data.source) && loadCallsOf(event.data) !== null;
const isHandoffFollowUp = event => isUserMessage(event) && loadedTokenOf(firstTextOf(event.data)) !== null;
// A compact checkpoint: a handoff clear leaves one in front of the load.
const isCheckpoint = event => eventFactOf(event).marker === 'checkpoint';

/** Whether an event signals the monitor without inspecting its projected state. */
export const isMonitorInput = event => RECORD_TYPES.includes(event.type) || isCarrier(event)
  || isHandoffPayload(event) || isHandoffReads(event) || isHandoffFollowUp(event);

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const isSeq = value => Number.isSafeInteger(value) && value >= 0;
const isText = value => typeof value === 'string';
const isMessage = value => isObject(value) && Array.isArray(value.content);
const orNull = holds => value => value === null || holds(value);

const isCarrierShape = event => Array.isArray(event.sourceEventSeqs) && isSeq(callSeqOf(event.sourceEventSeqs)) && Array.isArray(event.data.source.slots);

const bounded = text => (text.length > PREVIEW_SOURCE_CHARS ? text.slice(0, PREVIEW_SOURCE_CHARS) : text);

// The text of a message's text blocks end to end, bounded.
const messageTextOf = message => bounded(message.content.filter(block => block.type === 'text').map(block => block.text).join(''));

// The whole text of a stream's assembled text blocks; null for a stream DSH's assembler does not assemble.
function responseTextOf(stream, kit) {
  try {
    return kit.assembleAssistantStream(stream).blocks().filter(block => block.type === 'text').map(block => block.text).join('');
  } catch {
    return null;
  }
}

// What a list shows of a response: the strings of a complete JSON object of strings, one to a line in its key order, or, for a reply object that has a `notes` key, those of that object alone, the scores and any other key left out; the text itself for anything else, partial or not JSON included. The flat shape is the one the logs of an earlier reply format hold. One layer only; the values are not read again.
function displayOf(text) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return text;
  }
  if (!isObject(parsed)) return text;
  const shown = Object.hasOwn(parsed, 'notes') ? parsed.notes : parsed;
  if (!isObject(shown)) return text;
  const values = Object.values(shown);
  return values.every(isText) ? values.join('\n') : text;
}

// What the page reads of one call's stream: its response text bounded and as a list shows it, bounded after the strings are decoded, the kind of its finish chunk and its usage as the reducer reads it.
function streamSummaryOf(stream, kit) {
  const text = responseTextOf(stream, kit);
  return {
    output: text === null ? null : bounded(text),
    outputDisplay: text === null ? null : bounded(displayOf(text)),
    finish: kit.lastAssistantStreamChunk(stream, 'finish')?.reason?.kind ?? null,
    usage: callUsageOf(kit.lastAssistantStreamChunk(stream, 'usage')?.usage),
  };
}

// The state with `change` made to the attempt (or, under `list` `scores`, the calibration) at `at`, the others as they were; with none at `at`, the state itself.
const amended = (state, at, change, list = 'attempts') => (at < 0 ? state : { ...state, [list]: state[list].map((each, index) => (index === at ? { ...each, ...change } : each)) });

const contextOfUsage = usage => (usage === null ? null : stockOf(usage) + usage.output);
const beforeOf = ({ lastMainUsage }) => contextOfUsage(lastMainUsage);

const isSettlementNoise = ({ data }) => data?.interrupted === true && data.usage === undefined;

// The state with `change` made to the newest handoff, the others as they were.
const amendedLast = (state, change) => ({ ...state, handoffs: state.handoffs.map((each, index) => (index === state.handoffs.length - 1 ? { ...each, ...change } : each)) });

// The monitor's own display count of main calls: each non-empty main call counts once, which `eventFactOf` shows as a `step`. It is no step of `innerSource`, whose `stepN` counts the distinct `turn:step` of the nodes in a range, and the two are not the same number.
const callsAfter = (calls, event) => (eventFactOf(event).step === null ? calls : calls + 1);

// A main call is the last one before the next attempt or continue starts, which their `before` reads. Which call is the first after a carrier is the Source facts' to say (`foldSourceFacts`), not this fold's; the first one after a continue's payload is this fold's own: it fixes that handoff's `after`, with the usage the call reported or none.
function foldMainCall(state, event) {
  const { seq, data } = event;
  const usage = callUsageOf(data?.usage);
  const next = {
    ...state, lastMainUsage: usage, openCalls: callsAfter(state.openCalls, event),
    settlementBefore: isSettlementNoise(event) ? state.settlementBefore : contextOfUsage(usage),
  };
  const last = state.handoffs.at(-1);
  if (last?.type !== 'continue' || last.after !== null) return next;
  return amendedLast(next, { after: { seq, stock: usage === null ? null : stockOf(usage), miss: usage === null ? null : uncachedOf(usage) } });
}

// The post of the carrier the committed attempt holds, as the Source facts give it: the first main call after the carrier in its epoch, with the stock and the uncached tokens of the usage the measurement reads of it; null while no main call follows, `{ seq, stock: null, miss: null }` where that call has no usage the measurement reads.
function afterOf({ carriers }, attempt) {
  if (attempt.carrier === null) return null;
  const post = carriers.find(each => each.seq === attempt.carrier.seq)?.post ?? null;
  return post === null ? null : { seq: post.seq, stock: post.usage === null ? null : stockOf(post.usage), miss: post.usage === null ? null : uncachedOf(post.usage) };
}

const withAfter = (state, attempt) => ({ ...attempt, after: afterOf(state.source, attempt) });

// A calibration's attempt: the main calls it was started after and the C tail of its request, with the epoch it began in.
function foldScoreStart(state, { seq, time, data }) {
  const { tail } = data.request.messages;
  if (!isMessage(tail)) return state;
  const score = { id: seq, startedAt: time, calls: data.score.calls, input: messageTextOf(tail), call: null, end: null, epoch: state.source.epoch };
  return { ...state, scores: [...state.scores, score] };
}

// The gate's purpose identifies the attempt; its optional `calls` is the recorded count before dispatch, not a count inferred at replay.
const isGateAttemptRecord = data => isObject(data) && data.v === 1 && isObject(data.request) && isObject(data.request.options) && data.request.options.purpose === GATE_PURPOSE;

function foldGateStart(state, { seq, time, data }) {
  const tail = data.request.messages?.tail;
  if (!isMessage(tail)) return state;
  const calls = data.gate?.calls;
  const gate = { id: seq, startedAt: time, input: messageTextOf(tail), call: null, end: null, verdict: null, epoch: state.source.epoch, ...(isSeq(calls) ? { calls } : {}) };
  return { ...state, gates: [...state.gates, gate] };
}

// The record's C tail is a DSH message, which only this adapter reads: a record whose tail is none is none of the fold's.
function foldStart(state, event) {
  const { seq, time, data } = event;
  if (isGateAttemptRecord(data)) return foldGateStart(state, event);
  if (isScoreAttemptRecord(data)) return foldScoreStart(state, event);
  if (!isAttemptRecord(data)) return state;
  const { tail } = data.request.messages;
  if (!isMessage(tail)) return state;
  const { first, last, count } = data.range;
  const before = beforeOf(state);
  const attempt = {
    id: seq, startedAt: time, range: { first, last, count }, input: messageTextOf(tail), call: null, end: null, carrier: null,
    before, quote: attemptQuoteOf(data), epoch: state.source.epoch,
    ...(before === null && state.settlementBefore !== null ? { estimatedBefore: state.settlementBefore } : {}),
  };
  return { ...state, attempts: [...state.attempts, attempt] };
}

function foldCall(state, { seq, data }, kit) {
  if (!isCallRecord(data)) return state;
  const call = {
    seq, endedAt: Number.isFinite(data.endedAt) ? data.endedAt : null,
    thrown: data.thrown === undefined ? null : bounded(data.thrown.message), ...streamSummaryOf(data.stream, kit),
    // The field is the call's own only in the structure the call record checks (`isCarrierCache`); a record that never held it, or holds anything else, reads as not observed.
    ...(isCarrierCache(data.carrierCache) ? { carrierCache: evidenceCopy(data.carrierCache) } : {}),
  };
  const at = state.attempts.findIndex(each => each.id === data.attempt);
  if (at >= 0) return amended(state, at, { call });
  const scoreAt = state.scores.findIndex(each => each.id === data.attempt);
  if (scoreAt >= 0) return amended(state, scoreAt, { call }, 'scores');
  return amended(state, state.gates.findIndex(each => each.id === data.attempt), { call, verdict: gateVerdictOf(data) }, 'gates');
}

const isTierChange = value => isObject(value) && isText(value.key) && isText(value.from) && isText(value.to);
const isReading = value => isObject(value) && orNull(Number.isFinite)(value.before) && orNull(Number.isFinite)(value.after);
// `resources` is optional: an older change recorded the whole baseline instead, a key this check neither reads nor keeps.
const isChange = value => isObject(value) && Array.isArray(value.tiers) && value.tiers.every(isTierChange)
  && (value.resources === undefined || isReading(value.resources)) && isReading(value.u);
const changeOf = ({ tiers, resources, u }) => ({
  tiers: tiers.map(({ key, from, to }) => ({ key, from, to })),
  ...(resources === undefined ? {} : { resources: { ...resources } }),
  u: { ...u },
});

// How an end record can end the attempt of a seal: a failure, a cancel, or the one summary of a pause. The summary's slots are in the record, which the row's readers do not open.
const ATTEMPT_END_OUTCOMES = [...SEAL_OUTCOMES, SUMMARIZED_OUTCOME];

// How an end record can end the attempt of a gate: the failure of its stream or reply or of the write of its verdict, or the host's cancel. A gate that decided has no end record.
const GATE_END_OUTCOMES = ['failed', 'cancelled'];

// An end names the attempt of a seal, which only a failure, a cancel or a pause's summary ends this way, a calibration, which every outcome ends, or a gate, which only its failures end.
function foldEnd(state, { seq, time, data }) {
  if (!isEndRecord(data)) return state;
  const end = { seq, time, outcome: data.outcome, reason: bounded(data.reason) };
  const at = state.attempts.findIndex(each => each.id === data.attempt);
  if (at >= 0) return ATTEMPT_END_OUTCOMES.includes(data.outcome) ? amended(state, at, { end }) : state;
  const scoreAt = state.scores.findIndex(each => each.id === data.attempt);
  if (scoreAt >= 0) return amended(state, scoreAt, { end: { ...end, change: isChange(data.change) ? changeOf(data.change) : null } }, 'scores');
  return GATE_END_OUTCOMES.includes(data.outcome) ? amended(state, state.gates.findIndex(each => each.id === data.attempt), { end }, 'gates') : state;
}

// The file lines a carrier's fact prunes: the rows of its seal's pruned record, none where the record holds no file line.
const prunedRowsOf = fact => (fact === null ? 0 : fact.pruned.files.reduce((rows, { lines }) => rows + lines.length, 0));

// A carrier of any shape ends the calls being counted, and one the table takes (`carrierFactOf`, the carrier the judge reads) changes the table whether or not an attempt is its own; only one of the shape the monitor reads is any attempt's.
function foldCarrier(state, event) {
  const fact = carrierFactOf(event);
  const sealed = {
    ...state, carrierTable: fact === null ? state.carrierTable : noteCarrier(state.carrierTable, { ...fact, seq: event.seq }), openCalls: 0, settlementBefore: null, postSeal: null,
  };
  if (!isCarrierShape(event)) return sealed;
  const { slots, verbatimSeqs } = event.data.source;
  if (event.surfaceOp?.op === 'replace' && Array.isArray(verbatimSeqs)) {
    sealed.verbatimSeqs = [...state.verbatimSeqs, ...verbatimSeqs.filter(isSeq)];
    sealed.userSeqs = [...state.userSeqs, ...userSlotSeqsOf(event.data.source).filter(isSeq)];
  }
  const at = sealed.attempts.findIndex(each => each.call?.seq === callSeqOf(event.sourceEventSeqs));
  if (at < 0) return sealed;
  const rows = prunedRowsOf(fact);
  const carrier = { seq: event.seq, time: event.time, slots: slots.length, ...(rows > 0 && { pruned: { rows, read: 0 } }) };
  const slotWarnings = {};
  const slotDispatches = {};
  const pending = state.postSeal?.pending ?? {};
  for (const slot of slots) {
    const seqs = slot?.seqs;
    if (!Array.isArray(seqs) || seqs.length === 0 || !seqs.every(isSeq)) continue;
    const dispatches = seqs.flatMap(seq => pending[seq] ?? []);
    const warnings = new Set(dispatches.map(({ kind }) => kind));
    if (warnings.size > 0) slotWarnings[seqs[0]] = [...warnings];
    if (dispatches.length > 0) slotDispatches[seqs[0]] = dispatches;
  }
  return amended({ ...sealed, postSeal: { first: true, request: null, pending: {} } }, at, {
    carrier, ...(Object.keys(slotWarnings).length > 0 && { slotWarnings }), ...(Object.keys(slotDispatches).length > 0 && { slotDispatches }),
  });
}

// A tool dispatch is log-only; its assistant message is the address the carrier's slot retains.
function foldPostSealRequest(state, event) {
  const { postSeal } = state;
  if (postSeal === null) return state;
  const { turn, step, message } = event.data ?? {};
  const count = Array.isArray(message?.content) ? message.content.filter(block => block?.type === 'tool-call').length : 0;
  const request = isMainCall(event) && isSeq(turn) && isSeq(step) && count > 0
    ? { seq: event.seq, turn, step, count, first: postSeal.first, calls: [] } : null;
  if (!postSeal.first && request === null && postSeal.request === null) return state;
  return { ...state, postSeal: { ...postSeal, first: false, request } };
}

// Whether the lines a call returned of files make it a read worth a warning: the pruned lines reach `READ_OVERLAP_SHARE` of the lines attributed to it, compared as the guard compares its own share, and a line has no state in any carrier or the call sent lines of a file (`wrote`). It selects on the attribution alone and does not repeat the recall judge's verdict on the call.
const isOverlap = ({ returned, pruned, none }, wrote) => pruned / returned >= READ_OVERLAP_SHARE && (none > 0 || wrote);

// The state after the original success that `awaiting` names is read: the lines its Attribution Record (`recordOf`) attributes to the call, resource by resource, each count to the seal that last pruned it (`noteRead`) and make up the share the warning is selected by (`isOverlap`), and `awaiting` is clear whether the record gave a line or none. The table is the one the answer arrived at, since this runs before the next event is folded. A call with no record, an empty one or none the reader can give counts and warns of nothing.
function settle(state, recordOf) {
  const { awaiting } = state;
  if (awaiting === null) return state;
  const { wrote, reads } = returnedOf(recordOf(state.sessionId, awaiting));
  let table = state.carrierTable;
  const share = { returned: 0, pruned: 0, none: 0 };
  const fresh = [];
  for (const { path, fingerprints } of reads) {
    const read = noteRead(table, path, fingerprints);
    table = read.table;
    fresh.push(...read.fresh);
    share.returned += read.share.returned;
    share.pruned += read.share.pruned;
    share.none += read.share.none;
  }
  const cleared = { ...(table === state.carrierTable ? state : withReadBack(state, table, fresh)), awaiting: null };
  return isOverlap(share, wrote) ? foldReadOverlap(cleared, awaiting) : cleared;
}

// The state with the table `table` and the rows `fresh` credits (`{ seal, rows }`, a seal appearing once for each resource of the call it is pruned of) added to the reading of the attempts those seals committed.
function withReadBack(state, table, fresh) {
  const gained = new Map();
  for (const { seal, rows } of fresh) gained.set(seal, (gained.get(seal) ?? 0) + rows);
  const credited = attempt => {
    const rows = gained.get(attempt.carrier?.seq);
    if (rows === undefined || attempt.carrier.pruned === undefined) return attempt;
    return { ...attempt, carrier: { ...attempt.carrier, pruned: { ...attempt.carrier.pruned, read: attempt.carrier.pruned.read + rows } } };
  };
  return { ...state, carrierTable: table, attempts: state.attempts.map(credited) };
}

// The call `toolUseId` names waits as a `read-overlap` dispatch for the slot that holds the latest request after a seal, as the guard's record of the call makes it wait. A dispatch is that call when the identity of its request's turn and step and its call id is `toolUseId`, so a call id another step reuses is none of them.
function foldReadOverlap(state, toolUseId) {
  const request = state.postSeal?.request;
  const dispatched = request?.calls.find(call => callIdOf(request.turn, request.step, call.callId) === toolUseId);
  return dispatched === undefined ? state : withWaiting(state, request, { kind: READ_OVERLAP_WARNING, seq: dispatched.seq });
}

// An original success of a call that names a valid identity is read at the next event: the watcher fixes its Attribution Record in the commit of the frame the answer is in, which the registry's fold of the answer does not wait for.
function foldResult(state, event) {
  const identity = isOriginalSuccess(event) ? callIdentityOf(event.data, event.data?.message?.toolCallId) : null;
  return identity === null ? state : { ...state, awaiting: identity.toolUseId };
}

function recallWarningOf(state, call) {
  const target = eventReadTargetOf(call.data);
  if (target === undefined || (target.sessionId !== undefined && target.sessionId !== state.sessionId) || target.seq >= call.seq) return;
  if (state.handoffs.some(handoff => handoff.id === target.seq)) return 'handoff-recall';
  if (state.source.carriers.some(carrier => carrier.seq === target.seq)) return 'carrier-recall';
  if (state.verbatimSeqs.includes(target.seq)) return 'verbatim-recall';
}

/** Whether a read of the event at `seq` of the session `state` folds is refused: the event is a carrier or a handoff payload of the open epoch, the read message or the follow-up of such a handoff's load, or the first address of a slot a carrier of the open epoch marks as user verbatim (`userSeqs`). Unlike `recallWarningOf`, which flags a read of a carrier or payload of any epoch and of any seq of `verbatimSeqs`, among them the results of questions, it keeps to the open epoch, since a clear takes the earlier ones out of the context and reading them is then the only way back. */
export function heldInContext(state, seq) {
  const { epoch } = state.source;
  return state.userSeqs.includes(seq)
    || state.source.carriers.some(carrier => carrier.seq === seq && carrier.epoch === epoch)
    || state.handoffs.some(handoff => handoff.epoch === epoch && (handoff.id === seq || handoff.readSeq === seq || handoff.followSeq === seq));
}

function stateWarningOf(request, call) {
  if (!request.first) return;
  const operation = stateOperationOf(call);
  if (operation !== undefined) return operation === 'write' ? STATE_WARNING.write : request.count === 1 ? STATE_WARNING.check : STATE_WARNING.mixed;
}

// The post-seal state with `dispatch` waiting for the slot that holds the message of `request`; a dispatch of the same kind and `tool/call` seq that already waits is the one dispatch, and the post-seal state is then the one given.
function withDispatch(postSeal, request, dispatch) {
  const waiting = postSeal.pending[request.seq] ?? [];
  if (waiting.some(({ kind, seq }) => kind === dispatch.kind && seq === dispatch.seq)) return postSeal;
  return { ...postSeal, pending: { ...postSeal.pending, [request.seq]: [...waiting, dispatch] } };
}

// The state with `dispatch` waiting after a seal (`withDispatch`), the state itself where it already waits.
function withWaiting(state, request, dispatch) {
  const postSeal = withDispatch(state.postSeal, request, dispatch);
  return postSeal === state.postSeal ? state : { ...state, postSeal };
}

// A dispatch of the latest request is remembered by its call id, which a record of the guard names later; a classified one also waits for its slot.
function foldToolCall(state, event) {
  const { postSeal } = state;
  const request = postSeal?.request;
  if (!request || request.turn !== event.data?.turn || request.step !== event.data?.step) return state;
  const warning = recallWarningOf(state, event) ?? stateWarningOf(request, event.data);
  const seen = { ...postSeal, request: { ...request, calls: [...request.calls, { callId: event.data.callId, seq: event.seq }] } };
  return { ...state, postSeal: warning === undefined ? seen : withDispatch(seen, request, { kind: warning, seq: event.seq }) };
}

// The guard's record of a read waits as a dispatch of `kind` of the call it names, found among the latest request's dispatches by turn, step and call id; `holds` is the record's own check.
function foldReadRecord(state, record, holds, kind) {
  const { postSeal } = state;
  const request = postSeal?.request;
  if (!holds(record?.data) || !request || request.turn !== record.data.turn || request.step !== record.data.step) return state;
  const dispatched = request.calls.find(({ callId }) => callId === record.data.callId);
  return dispatched === undefined ? state : withWaiting(state, request, { kind, seq: dispatched.seq });
}

// What a payload message holds: the JSON of its `load_handoff` call, which has to name a token; null for a message that holds no such delivery.
function payloadOf(message) {
  let payload;
  try {
    payload = JSON.parse(loadCallsOf(message)?.[0]?.text);
  } catch {
    return null;
  }
  return isObject(payload) && isText(payload.load_token) ? payload : null;
}

// The position a lineage label names, `S{k}` as k and an omitted run `S{a}-S{b}` as b; none for any other label.
const LABEL_POSITION = /^S(\d+)(?:-S(\d+))?$/;
const positionOf = (entry) => {
  const match = isText(entry?.label) ? LABEL_POSITION.exec(entry.label) : null;
  return match === null ? [] : [Number(match[2] ?? match[1])].filter(isSeq);
};
// The number of the session a handoff is loaded into: one past the greatest position its lineage names; null where it names none.
function lineageNumberOf(lineage) {
  const positions = Array.isArray(lineage) ? lineage.flatMap(positionOf) : [];
  return positions.length === 0 ? null : Math.max(...positions) + 1;
}

// A load or continue is born at its payload message: the token and the counts it carries, and for a continue the context before it, which its first main call after fixes the context after. The read message and the follow-up that come later attach to the newest row alone.
function foldPayload(state, { seq, time, data }) {
  const payload = payloadOf(data);
  if (payload === null) return state;
  const type = state.lastCheckpointToken === payload.load_token ? 'continue' : 'load';
  const handoff = {
    id: seq, time, type, token: payload.load_token,
    handoffId: isSeq(payload.handoff_id) ? payload.handoff_id : null,
    createdAt: Number.isFinite(payload.created_at) ? payload.created_at : null,
    epoch: state.source.epoch,
    kept: Array.isArray(payload.paths_to_keep) ? payload.paths_to_keep.length : null,
    skills: Array.isArray(payload.skills_to_keep) ? payload.skills_to_keep.length : 0,
    lineage: lineageNumberOf(payload.lineage),
    read: null, readSeq: null, followSeq: null,
    before: type === 'continue' ? beforeOf(state) : null,
    after: null,
    tailCalls: type === 'continue' ? state.lastCheckpointCalls : null,
  };
  return { ...state, handoffs: [...state.handoffs, handoff] };
}

// The read message of the newest row, when it has seen neither a read message nor its follow-up yet.
function foldReads(state, { seq, data }) {
  const last = state.handoffs.at(-1);
  if (last === undefined || last.readSeq !== null || last.followSeq !== null) return state;
  return amendedLast(state, { read: loadCallsOf(data).filter(call => call.name === 'read').length, readSeq: seq });
}

// The follow-up of the newest row: a message after it that opens by naming its token, a later one replacing an earlier.
function foldFollowUp(state, { seq, data }) {
  const last = state.handoffs.at(-1);
  if (last === undefined || loadedTokenOf(firstTextOf(data)) !== last.token) return state;
  return amendedLast(state, { followSeq: seq });
}

// The nearest checkpoint's handoff token, if any, identifies the matching payload as a continue. A checkpoint ends the calls being counted whatever its text.
function foldCheckpoint(state, { data }) {
  return { ...state, lastCheckpointToken: checkpointTokenOf(firstTextOf(data)), lastCheckpointCalls: state.openCalls, openCalls: 0 };
}

// The persisted state seeds a fold only when it is the list of attempt summaries the fold builds; any other value is refused with an error.
const isRange = value => isObject(value) && isSeq(value.first) && isSeq(value.last) && isSeq(value.count);
const isUsageState = value => isObject(value) && USAGE_FIELDS.every(field => Number.isFinite(value[field]));
const isCallState = value => isObject(value) && isSeq(value.seq) && orNull(Number.isFinite)(value.endedAt) && orNull(isText)(value.thrown)
  && orNull(isText)(value.output) && orNull(isText)(value.outputDisplay) && orNull(isText)(value.finish) && orNull(isUsageState)(value.usage)
  && (value.carrierCache === undefined || isCarrierCache(value.carrierCache));
const isEndState = value => isObject(value) && isSeq(value.seq) && Number.isFinite(value.time)
  && ATTEMPT_END_OUTCOMES.includes(value.outcome) && isText(value.reason);
// The pruned file lines of a seal and how many of them were read back: at least one row, and never more read back than were pruned.
const isPrunedReading = value => isObject(value) && isSeq(value.rows) && value.rows >= 1 && isSeq(value.read) && value.read <= value.rows;
const isCarrierState = value => isObject(value) && isSeq(value.seq) && Number.isFinite(value.time) && isSeq(value.slots) && (value.pruned === undefined || isPrunedReading(value.pruned));
const isAfterState = value => isObject(value) && isSeq(value.seq) && orNull(Number.isFinite)(value.stock) && orNull(Number.isFinite)(value.miss);
const isHandoffState = value => isObject(value) && isSeq(value.id) && Number.isFinite(value.time) && (value.type === 'load' || value.type === 'continue')
  && isText(value.token) && orNull(isSeq)(value.handoffId) && orNull(Number.isFinite)(value.createdAt) && isSeq(value.epoch) && orNull(isSeq)(value.kept)
  && isSeq(value.skills) && orNull(isSeq)(value.lineage) && orNull(isSeq)(value.read) && orNull(isSeq)(value.readSeq) && orNull(isSeq)(value.followSeq)
  && orNull(Number.isFinite)(value.before) && orNull(isAfterState)(value.after) && orNull(isSeq)(value.tailCalls);
const isWarningsBySeq = value => isObject(value) && Object.entries(value).every(([seq, warnings]) => String(Number(seq)) === seq && isSeq(Number(seq))
  && Array.isArray(warnings) && warnings.length > 0 && warnings.every(isText));
const isDispatchesBySeq = value => isObject(value) && Object.entries(value).every(([seq, dispatches]) => String(Number(seq)) === seq && isSeq(Number(seq))
  && Array.isArray(dispatches) && dispatches.length > 0 && dispatches.every(dispatch => isObject(dispatch) && isText(dispatch.kind) && isSeq(dispatch.seq)));
const isAttemptState = value => isObject(value) && isSeq(value.id) && Number.isFinite(value.startedAt) && isRange(value.range)
  && isText(value.input) && orNull(isCallState)(value.call) && orNull(isEndState)(value.end) && orNull(isCarrierState)(value.carrier)
  && orNull(Number.isFinite)(value.before) && (value.estimatedBefore === undefined || Number.isFinite(value.estimatedBefore))
  && orNull(isQuote)(value.quote) && isSeq(value.epoch)
  && (value.slotWarnings === undefined || isWarningsBySeq(value.slotWarnings))
  && (value.slotDispatches === undefined || isDispatchesBySeq(value.slotDispatches));
const isScoreEndState = value => isObject(value) && isSeq(value.seq) && Number.isFinite(value.time) && SCORE_OUTCOMES.includes(value.outcome) && isText(value.reason) && orNull(isChange)(value.change);
const isScoreState = value => isObject(value) && isSeq(value.id) && Number.isFinite(value.startedAt) && isSeq(value.calls) && isText(value.input)
  && orNull(isCallState)(value.call) && orNull(isScoreEndState)(value.end) && isSeq(value.epoch);
const isGateEndState = value => isObject(value) && isSeq(value.seq) && Number.isFinite(value.time) && GATE_END_OUTCOMES.includes(value.outcome) && isText(value.reason);
const isGateState = value => isObject(value) && isSeq(value.id) && Number.isFinite(value.startedAt) && isText(value.input)
  && orNull(isCallState)(value.call) && orNull(isGateEndState)(value.end) && orNull(isGateVerdict)(value.verdict) && isSeq(value.epoch)
  && (value.calls === undefined || isSeq(value.calls));
const isDispatchedCall = value => isObject(value) && isText(value.callId) && isSeq(value.seq);
const isPostSealRequest = orNull(value => isObject(value) && isSeq(value.seq) && isSeq(value.turn) && isSeq(value.step) && isSeq(value.count) && typeof value.first === 'boolean'
  && Array.isArray(value.calls) && value.calls.every(isDispatchedCall));
const isPostSeal = orNull(value => isObject(value) && typeof value.first === 'boolean' && isPostSealRequest(value.request) && isDispatchesBySeq(value.pending));

const stateSchema = {
  parse(value) {
    if (!isObject(value) || !Array.isArray(value.attempts) || !value.attempts.every(isAttemptState) || !Array.isArray(value.scores) || !value.scores.every(isScoreState)
      || !Array.isArray(value.walletAlerts) || !value.walletAlerts.every(isWalletAlertRow)
      || !Array.isArray(value.gates) || !value.gates.every(isGateState)
      || !orNull(isUsageState)(value.lastMainUsage) || !isSourceFacts(value.source)
      || !Array.isArray(value.handoffs) || !value.handoffs.every(isHandoffState) || !orNull(isText)(value.lastCheckpointToken)
      || !isSeq(value.lastCheckpointCalls) || !isSeq(value.openCalls) || !orNull(Number.isFinite)(value.settlementBefore)
      || !isPostSeal(value.postSeal) || !orNull(isText)(value.sessionId)
      || !Array.isArray(value.verbatimSeqs) || !value.verbatimSeqs.every(isSeq)
      || !Array.isArray(value.userSeqs) || !value.userSeqs.every(isSeq)
      || !isTable(value.carrierTable) || !orNull(isText)(value.awaiting)) {
      throw new Error('invalid inner monitor state');
    }
    return value;
  },
};

/**
 * The host-only projection of the attempts of the inner seal, the resource score calibrations, the gate calls, the handoffs a session loaded and the wallet reminders it raised.
 * `walletAlerts` keeps one row per valid reminder record. Its id and time are the native log envelope's; its segment, readings and optional `calls` are those captured when the wallet fired.
 * `gates` keeps one summary per gate call, identified by the purpose its attempt record's request shows. `calls` is the count from its start record when present, and `verdict` is the `{ alertSeq, decision }` its call record carries (`gateVerdictOf`). The monitor is a display: which reminder is pending is the gate's, read from the session's handoff view (`pendingAlertOf` of `lib/auto-handoff/phase.js`), and a gate whose start record was not written has no row here and still consumed its reminder.
 * The state keeps one summary per attempt in log order, keyed by the seq of its first record, and one per calibration in `scores`, `{ id, startedAt, calls, input, call, end, epoch }` (`calls` the main calls of the open Context Epoch it was started after, `end` the end record's `{ seq, time, outcome, reason, change }` with `change` the tiers the formal apply changed and its recorded readings, none for an outcome that applied nothing), built from the same attempt, call and end records and read as the attempts are. `lastMainUsage` is the last main call's usage as `callUsageOf` reads it; `source` is the measurement source fold over the same events. `handoffs` holds one summary per load and `lastCheckpointToken` is the token of the nearest checkpoint where `checkpointTokenOf` finds one. `openCalls` counts non-empty main calls after the latest carrier or checkpoint and `lastCheckpointCalls` is the count the nearest checkpoint ended. Neither count is the `stepN` of `innerSource`; a checkpoint's retained tail already precedes it in the log.
 * `carrierTable` is the carrier state table of the open Context Epoch (`lib/carrier-state-table.js`), the one module the recall judge reads and writes it through: each carrier the judge reads (`carrierFactOf`), whether or not an attempt of the monitor is its own, notes into it, and a real epoch boundary empties it. What a call returned of file lines is read off its Attribution Record (`returnedOf` of `lib/tool-evidence.js`), whatever the tool, and counts into the table the rows of a pruned line it returns, matched by the line's fingerprint alone, whether or not the judge reads the call as a recall; this is a reading of fact, apart from the judge's pricing.
 * `awaiting` is the identity (`callIdOf`) of the original success whose record is still to be read, null when none is: the registry folds an answer when it is published, while the watcher fixes the call's record in the commit of the frame the answer is in, and the two have no order. So the answer's own fold reads nothing and only notes `awaiting`; the next event the fold admits, an event whose `seq` and `time` the fold accepts, reads the record from `attributionOf(sessionId)`, ahead of its own fold and so against the table and the latest request after a seal as the answer found them, and clears `awaiting` whether or not the reader had a record. A record that is missing, empty, of a version the reader does not read or fails to read counts nothing, and one the reader gets later counts nothing either: the fold depends on the store's contents, and a log folded again later can give another reading. The last answer of a log is read when an event follows it.
 * An attempt's `carrier.pruned` is `{ rows, read }`, present only where the carrier the table takes holds a pruned record of file lines: `rows` the file lines of that record and `read` how many of them answers of the epoch returned, each pruned row at most once, counted to the seal that last pruned it. A carrier no attempt of the monitor pairs by its call record (`callSeqOf`) still enters the table and counts into no attempt.
 * `verbatimSeqs` holds the seqs of the original text sources and of the results of questions that the replacement carriers committed in the open epoch record, which the slot warning reads. `userSeqs` holds the first seqs of those carriers' user slots (`userSlotSeqsOf`), the results of questions not among them, and is what `heldInContext` reads. Both are cleared by a real Context Epoch boundary alone. After a carrier commits, `postSeal` tracks the main requests, with a failed settlement counting as the first request too, and the latest request keeps the call id and seq of each of its `tool/call` dispatches as `calls`. Each classified `tool/call` dispatch waits as `{ kind, seq }`, its kind and its own event seq, by the dispatching assistant message's seq until a carrier commits a slot that contains that message; so does an `inner-read-block` record of the guard that names a call of the latest request by turn, step and call id, as a `read-block` dispatch of that call's `tool/call` event, and an `inner-read-overlap` record the same way as a `read-overlap` one. The answer of any tool's call of the latest request whose Attribution Record attributes it mostly pruned lines (the share of pruned lines among the lines it attributes reaches `READ_OVERLAP_SHARE`, and a line has no state or the call sent lines of a file) waits as a `read-overlap` dispatch of its call's `tool/call` event the same way, whether or not it counted a row; the call is found by the full identity of its turn, step and call id, and its record is read when the next event is folded, as `awaiting` says; a kind and `tool/call` seq that already wait are one dispatch, however the two ways arrive. The slot then keeps its kinds as `slotWarnings` and those dispatches as `slotDispatches`, which the slot detail alone reads to place each warning on the call it names, with no classification run again. `sessionId` distinguishes local recall targets from other sessions.
 * `before` is the context of the last main call before the attempt began (its input, cache and output buckets, summed), a display apart from the measurement. A committed attempt's `after` is read from `source` and is none of this fold's choosing: null until a main call follows the carrier in its epoch, then `{ seq, stock, miss }` of the first one (its `seq` moves the row's `revision`, which `before`, a count of a call that precedes the attempt, has no need of), `stock` the sum of its input and cache buckets and `miss` its uncached input plus cache writes, each null where the measurement reads no usage of that call; neither looks past the call it names.
 * `settlementBefore` is the same context reading for the last main call after the most recent carrier or epoch boundary, skipping only interrupted calls that reported no usage. A retained call without valid usage clears it. Where `before` is missing, the attempt keeps this reading as `estimatedBefore` if available.
 * `epoch` is the count of Context Epoch boundaries the Source facts had folded when the attempt's first record arrived, so an attempt belongs to the epoch it began in, whichever epoch its later records land in.
 * `startedAt` is the event time of the attempt record, `input` the text of the C tail and `quote` the `innerQuote` snapshot the record keeps, as recorded, null where it keeps none of that shape: no later fact fills it in.
 * `call`, `end` and `carrier` stay null until their record is folded, and each holds the seq of the record that carries the whole body: `call` is `{ seq, endedAt, thrown, output, outputDisplay, finish, usage }`, `thrown` the message of an error thrown while its stream was consumed or assembled, `output` the text of the response `kit` assembles from its stream and `outputDisplay` that text as a list shows it, `finish` the kind of its finish chunk and `usage` as `callUsageOf` reads it, each null where there is none; `end` is `{ seq, time, outcome, reason }`; `carrier` keeps its seq, time and slot count.
 * A handoff summary is `{ id, time, type, token, handoffId, createdAt, epoch, kept, skills, lineage, read, readSeq, followSeq, before, after, tailCalls }`, born at a payload message (`payloadOf`: the JSON of its `load_handoff` call, which names a token; any other payload makes no row), `id` its seq and `time` its event time. `type` is `continue` when `lastCheckpointToken` equals the payload's token and `load` otherwise, the checkpoint staying in place, so a later load of the same token reads as a continue until another checkpoint comes. `handoffId`, `createdAt`, `kept`, `skills` and `lineage` are the payload's own facts (`handoffRowsOf` says which), `epoch` the count of epoch boundaries folded before the payload, and the state keeps no summary, file text, lineage or notes: the log at the payload's seq holds them whole.
 * The read message and the follow-up that come after the payload attach to the newest row alone: the first read message, while neither it nor the follow-up has come, sets `read`, the count of its `read` calls, and `readSeq`; the latest message after the payload that opens by naming the row's token (`loadedTokenOf`) sets `followSeq`. `before` and `after` belong to a continue: `before` is the context of the last main call before the payload as `beforeOf` reads it, and `after` the first main call after it, `{ seq, stock, miss }` as an attempt's, each null where there is none, a load's always. `tailCalls` is a continue's `lastCheckpointCalls` as of its payload, null for a load.
 * Every text of an attempt the state keeps is cut to `PREVIEW_SOURCE_CHARS`; `outputDisplay` is cut after its strings are decoded, from the whole text. The tokens a handoff row and the last checkpoint keep are the store's generated load tokens, kept whole.
 * The fold writes nothing and reads the attribution store only to settle `awaiting`; for an event that changes nothing it answers the state it was given. That is every event that is neither a main call, a compact checkpoint nor an input, nor an original success of a call, while nothing awaits, a dispatch outside the latest request after a seal, a block record that names no call of it, a record of any other shape, and a call or an end that names no attempt of the state; a carrier of any shape answers a new state, as it ends the calls being counted. A record the kit cannot read, as a stream holding records that are none, is left unread rather than thrown.
 *
 * @param {{ pluginRecordOf: (event: object) => ({ type: string, seq: number, time: number, data: unknown } | undefined),
 *   assembleAssistantStream: (stream: object[]) => { blocks: () => object[] },
 *   lastAssistantStreamChunk: (stream: object[], type: string) => (object|undefined) }} kit
 * @param {{ attributionOf?: (sessionId: string) => ((toolUseId: string) => (object|null)) }} [options] `attributionOf(sessionId)(toolUseId)` answers the Attribution Record of that call of that session (`attributionReaderOf` of `dsh/src/attribution-reader.js`), null where there is none. Where it is not given no call has one, so nothing is read back and no warning is derived; a state with no `sessionId` has none either, and a reader that throws gives none.
 */
export function innerMonitorProjection(kit, { attributionOf = () => () => null } = {}) {
  // The record of a call, null wherever the reader cannot give one: this is the boundary at which a failing reader becomes the absence of evidence, so the fold of the event that settles it goes on.
  const recordOf = (sessionId, toolUseId) => {
    if (sessionId === null) return null;
    try {
      return attributionOf(sessionId)(toolUseId);
    } catch {
      return null;
    }
  };
  const fold = (state, event) => {
    if (isMainCall(event)) return foldMainCall(foldPostSealRequest(state, event), event);
    if (event.type === 'assistant/attempt') return foldPostSealRequest(state, event);
    if (isCarrier(event)) return foldCarrier(state, event);
    if (isHandoffPayload(event)) return foldPayload(state, event);
    if (isHandoffReads(event)) return foldReads(state, event);
    if (isHandoffFollowUp(event)) return foldFollowUp(state, event);
    if (isCheckpoint(event)) return foldCheckpoint(state, event);
    if (event.type === 'tool/result') return foldResult(state, event);
    const record = kit.pluginRecordOf(event);
    switch (record?.type) {
      case INNER_ATTEMPT_RECORD_TYPE: return foldStart(state, record);
      case INNER_CALL_RECORD_TYPE: return foldCall(state, record, kit);
      case INNER_END_RECORD_TYPE: return foldEnd(state, record);
      case WALLET_ALERT_RECORD_TYPE: {
        const alert = walletAlertRowOf(record);
        return alert === null ? state : { ...state, walletAlerts: [...state.walletAlerts, alert] };
      }
      default: return state;
    }
  };
  return {
    key: MONITOR_PROJECTION_KEY,
    stateVersion: 27,
    stateSchema,
    init: header => ({ attempts: [], scores: [], gates: [], walletAlerts: [], lastMainUsage: null, settlementBefore: null, source: initialSourceFacts(), handoffs: [], lastCheckpointToken: null, lastCheckpointCalls: 0, openCalls: 0, postSeal: null, verbatimSeqs: [], userSeqs: [], sessionId: header?.id ?? null, carrierTable: emptyTable(), awaiting: null }),
    // An event the fold admits first reads the record of the answer `awaiting` names, ahead of its own fold, then folds itself; an event it refuses reads nothing and leaves `awaiting` for the next admitted. A fold that throws answers the state it was given, `awaiting` as it was.
    apply(prior, event) {
      if (!isSeq(event.seq) || !Number.isFinite(event.time)) return prior;
      try {
        const state = settle(prior, recordOf);
        if (event.type === 'tool/call') return foldToolCall(state, event);
        if (event.type === READ_BLOCK_TYPE) return foldReadRecord(state, kit.pluginRecordOf(event), isReadBlockRecord, READ_BLOCK_WARNING);
        if (event.type === READ_OVERLAP_TYPE) return foldReadRecord(state, kit.pluginRecordOf(event), isReadOverlapRecord, READ_OVERLAP_WARNING);
        const source = foldSourceFacts(state.source, foldInputOf(event));
        const folded = isMonitorInput(event) || isMainCall(event) || event.type === 'assistant/attempt' || isCheckpoint(event) || event.type === 'tool/result' ? fold(state, event) : state;
        if (source === state.source) return folded;
        return source.epoch === state.source.epoch ? { ...folded, source } : { ...folded, source, settlementBefore: null, postSeal: null, verbatimSeqs: [], userSeqs: [], carrierTable: emptyTable() };
      } catch {
        return prior;
      }
    },
  };
}

// A row owns its nested values: the state is the registry's, read again by every row after it.
const usageCopy = usage => (usage === null ? null : { ...usage });
const evidenceCopy = ({ results, omitted }) => ({ results: results.map(result => ({ ...result })), omitted });

// The call of a row: the recorded call, else the response of the live entry as it streams, else absent.
function callRowOf({ call, input }, entry, kit) {
  if (call !== null) {
    return {
      state: call.finish === null ? 'error' : 'received',
      endedAt: call.endedAt, finish: call.finish, thrown: call.thrown, input, output: call.output, outputDisplay: call.outputDisplay, usage: usageCopy(call.usage),
      ...(call.carrierCache === undefined ? {} : { carrierCache: evidenceCopy(call.carrierCache) }),
    };
  }
  if (entry === undefined) return { state: 'absent', endedAt: null, finish: null, thrown: null, input, output: null, outputDisplay: null, usage: null };
  const { output, outputDisplay, finish, usage } = streamSummaryOf(entry.stream(), kit);
  return {
    state: entry.phase === 'generating' ? 'generating' : finish === null ? 'error' : 'received',
    endedAt: entry.endedAt, finish, thrown: null, input, output, outputDisplay, usage,
  };
}

// The context a committed seal moved: the stock before it, the stock of the first main call after it, their difference and the tokens of that call the cache did not serve, each null where it is missing.
function contextChangeOf({ before, after }) {
  const stock = after?.stock ?? null;
  return { before, after: stock, delta: before === null || stock === null ? null : stock - before, miss: after?.miss ?? null };
}

// What the list shows of the quote an attempt triggered on: the deviation q it priced and the kappa it was compared with; null for an attempt recorded without a quote.
const triggerOf = quote => (quote === null ? null : { q: quote.q, kappa: quote.kappa });

function rowOf(attempt, entry, kit) {
  return {
    id: attempt.id,
    revision: Math.max(attempt.id, attempt.call?.seq ?? 0, attempt.end?.seq ?? 0, attempt.carrier?.seq ?? 0, attempt.after?.seq ?? 0),
    status: attempt.carrier !== null ? 'committed' : attempt.end?.outcome ?? entry?.phase ?? 'unknown',
    startedAt: attempt.startedAt,
    endedAt: (attempt.carrier ?? attempt.end)?.time ?? null,
    range: { ...attempt.range },
    reason: attempt.carrier !== null || !attempt.end?.reason ? null : attempt.end.reason,
    slots: attempt.carrier?.slots ?? null,
    call: callRowOf(attempt, entry, kit),
    contextChange: attempt.carrier === null ? null : contextChangeOf(attempt),
    trigger: triggerOf(attempt.quote),
    stepN: attempt.quote?.n ?? null,
    cRatio: attempt.quote?.cRatio ?? null,
    epoch: attempt.epoch,
  };
}

/**
 * The rows of the attempts `state` folds, ascending by id: `{ id, revision, status, startedAt, endedAt, range, reason, slots, call, contextChange, trigger, stepN, cRatio, epoch, pruned }`.
 * `live` is the registry's entries of the session, `kit` the stream readers of `innerMonitorProjection`.
 * `status` is the first that holds of: a carrier, `committed`; an end record, its outcome, `failed`, `cancelled` or `summarized`; a live entry, its phase, `generating` or `validating`; else `unknown`. `revision` is the greatest seq of the facts folded for the attempt, the main call that fixed its `after` included, so neither a live entry's stream nor the `pruned` reading, which a read of the epoch changes after the carrier, moves it.
 * `endedAt` is the event time of the carrier or end record the status rests on, `reason` the text of that end record, `slots` the count of the carrier's, each null where the status has none, an empty reason being none.
 * `trigger` is null for an attempt recorded without a quote, else `{ q, kappa }`: the quote's deviation and the tolerance it was compared with. It is read from the snapshot alone and decides no status. `stepN` is the quote's `n`, the counted steps of the range the attempt summarizes, null for an attempt recorded without a quote. `cRatio` is the quote's own, the cache write-to-read price ratio it was priced under, null where it could not be read and for an attempt recorded without a quote. `epoch` is the attempt's own, the zero-based count of epoch boundaries before its first record.
 * `pruned` is null unless the attempt's carrier pruned file lines (a carrier with no pruned record, one that pruned skills alone and one whose record fails its shape show none), else `{ rows, read }`: the file lines the seal left out of its carrier and how many of them an original success of any tool's call in the same epoch returned of the same resource, by the Attribution Record of the call (the resource key is the one the record names, which `DSH-BASH-WORKDIR-NOT-A-BASE` in `docs/2026-09-27-dsh-plugin-deferred-minors.md` says may not be the one the call's path names), matched as the recall judge matches a line (the fingerprint of its text, whatever its number), each row at most once and counted to the seal that last pruned it. The reading trails the answer by one event (`awaiting`) and stays short where the record was not there when it was read. It is a reading of fact: a call the judge does not read as a recall counts, and the judge's pricing does not read it. The list alone carries it: a read changes it with no new fact of the attempt, so the call's detail, which the page keeps per revision, has none.
 * `contextChange` is null unless the attempt committed, else `{ before, after, delta, miss }`: the context before the seal, the stock of the first main call after it, `after - before` and the tokens of that call the cache did not serve, each null where its main call is missing or reported no valid usage.
 * The list supplies `pruned` and, where a committed attempt recorded it, `estimatedBefore` separately. `slotWarnings` maps the affected committed slots' keys to their warning kinds: the post-seal ones waiting for the slot that holds the dispatching message. The list can mark a collapsed group without reading the slots.
 * `call` is `{ state, endedAt, finish, thrown, input, output, outputDisplay, usage }`: `thrown` is the message of an error thrown while the call's stream was consumed or assembled, `input` the prompt and `output` the response text, `outputDisplay` that text as a list shows it (a reply object as the strings of its `notes`, a flat complete JSON object of strings as its strings, one to a line; any other text as it is; null where `output` is), and a field with nothing to read is null, `input` apart. `state` reads the transport alone: `received` where a finish chunk was observed and `error` where none was, whatever `thrown` says. With no call recorded, a live entry's stream is read as it stands: `generating` until the stream ends, then as a recorded call is; with neither, the call is `absent`.
 * A live entry of an attempt the state does not hold makes no row.
 */
export function rowsOf(state, live, kit) {
  return state.attempts.map((attempt) => {
    const row = rowOf(withAfter(state, attempt), live.find(entry => entry.attempt === attempt.id), kit);
    row.pruned = attempt.carrier?.pruned === undefined ? null : { ...attempt.carrier.pruned };
    if (row.status === 'committed' && attempt.estimatedBefore !== undefined) row.estimatedBefore = attempt.estimatedBefore;
    if (attempt.slotWarnings !== undefined) row.slotWarnings = Object.fromEntries(Object.entries(attempt.slotWarnings).map(([key, warnings]) => [key, [...warnings]]));
    return row;
  });
}

const readingPairOf = ({ before, after } = {}) => (Number.isFinite(before) && Number.isFinite(after) ? { before, after } : null);

function scoreRowOf(score, entry, kit) {
  const { end } = score;
  return {
    id: score.id,
    revision: Math.max(score.id, score.call?.seq ?? 0, end?.seq ?? 0),
    status: end?.outcome ?? entry?.phase ?? 'unknown',
    startedAt: score.startedAt,
    endedAt: end?.time ?? null,
    calls: score.calls,
    epoch: score.epoch,
    reason: end === null || end.reason === '' ? null : end.reason,
    call: callRowOf(score, entry, kit),
    change: end?.change == null ? null : { tiers: end.change.tiers.map(tier => ({ ...tier })), resources: readingPairOf(end.change.resources), u: readingPairOf(end.change.u) },
  };
}

/**
 * The rows of the calibrations `state` folds, ascending by id: `{ id, revision, status, startedAt, endedAt, calls, epoch, reason, call, change }`.
 * `status` is the first that holds of: an end record, its outcome (`SCORE_OUTCOMES`: `applied`, `unchanged`, `unscored`, `invalid`, `rejected`, `timeout`, `failed`, `cancelled`); a live entry, its phase, `generating` or `validating`; else `unknown`. `revision` is the greatest seq of the facts folded for it, so a live entry's stream does not move it. `endedAt` is the event time of the end record, `reason` its text, null where it has none.
 * `calls` is the main calls of the open Context Epoch the calibration was started after and `epoch` the zero-based count of epoch boundaries before its first record. `call` is the attempt's call as `rowsOf` shows it. `change` is null where no apply change was recorded, else `{ tiers, resources, u }`: `tiers` the keys the apply moved, `{ key, from, to }` each, the ones the reply left to `others` among them. `resources` and `u` are each `{ before, after }` when both readings were recorded, otherwise null. A change that recorded no `resources` has none, whatever else it holds.
 * A live entry of a calibration the state does not hold makes no row.
 */
export function scoreRowsOf(state, live, kit) {
  return state.scores.map(score => scoreRowOf(score, live.find(entry => entry.attempt === score.id), kit));
}

function gateRowOf(gate, entry, kit) {
  const { end, verdict } = gate;
  return {
    id: gate.id,
    revision: Math.max(gate.id, gate.call?.seq ?? 0, end?.seq ?? 0),
    status: verdict === null ? end?.outcome ?? entry?.phase ?? 'unknown' : verdict.decision.toLowerCase(),
    startedAt: gate.startedAt,
    endedAt: end?.time ?? null,
    epoch: gate.epoch,
    ...(gate.calls === undefined ? {} : { calls: gate.calls }),
    reason: end === null || end.reason === '' ? null : end.reason,
    verdict: verdict === null ? null : { ...verdict },
    call: callRowOf(gate, entry, kit),
  };
}

/**
 * The rows of the gate calls `state` folds, ascending by id: `{ id, revision, status, startedAt, endedAt, epoch, calls?, reason, verdict, call }`. A gate call is the attempt whose request shows the gate's purpose (`GATE_PURPOSE`).
 * `verdict` is `{ alertSeq, decision }` where its call record carries one that reads as such (`gateVerdictOf`), else null. `status` is the first that holds of: a verdict, its decision, `continue` or `handoff`; an end record, its outcome (`failed` or `cancelled`); a live entry, its phase, `generating` or `validating`; else `unknown`. `endedAt` is the event time of the end record and `reason` its text, each null where there is none; a gate that decided has no end record.
 * `epoch` is the zero-based count of epoch boundaries before the attempt's first record and `call` is the attempt's call as `rowsOf` shows it. A live entry of a gate the state does not hold makes no row.
 */
export function gateRowsOf(state, live, kit) {
  return state.gates.map(gate => gateRowOf(gate, live.find(entry => entry.attempt === gate.id), kit));
}

// The row of a handoff: its bounded facts, the context change of a continue, and the next task its store row holds, read now and cut to the preview limit; none where the payload names no handoff id or the store has no such row.
function handoffRowOf(handoff, nextTaskOf) {
  const nextTask = handoff.handoffId === null ? null : nextTaskOf(handoff.handoffId);
  return {
    id: handoff.id,
    revision: Math.max(handoff.id, handoff.readSeq ?? 0, handoff.followSeq ?? 0, handoff.after?.seq ?? 0),
    type: handoff.type,
    token: handoff.token,
    time: handoff.time,
    createdAt: handoff.createdAt,
    epoch: handoff.epoch,
    kept: handoff.kept,
    read: handoff.read,
    skills: handoff.skills,
    lineage: handoff.lineage,
    contextChange: handoff.type === 'continue' ? contextChangeOf(handoff) : null,
    tailCalls: handoff.tailCalls,
    nextTask: isText(nextTask) ? bounded(nextTask) : null,
  };
}

/**
 * The rows of the handoffs `state` folds, ascending by id: `{ id, revision, type, token, time, createdAt, epoch, kept, read, skills, lineage, contextChange, tailCalls, nextTask }`.
 * `id` is the seq of the payload message, the `load_handoff` call of the load. `revision` is the greatest seq among the payload, its read message, its follow-up and, for a continue, the main call that fixed its `after`.
 * `type` is `continue` when the nearest checkpoint before the payload names the payload's token, else `load`. `token` is the payload's `load_token`, `time` the event time of the payload and `createdAt` the payload's `created_at`, epoch milliseconds, null where it has none.
 * `epoch` is the count of Context Epoch boundaries before the payload. `kept` is the count of the payload's `paths_to_keep`, null where it has none, `read` the count of the read message's `read` calls, null where the load has no read message, and `skills` the count of its `skills_to_keep`, zero where it has none.
 * `lineage` is the number of the session the handoff is loaded into: one past the greatest position the payload's lineage labels name, an omitted run `S{a}-S{b}` by `b`; null where it names none.
 * `contextChange` is null for a load, which records no context before or after, and `{ before, after, delta, miss }` for a continue, as `rowsOf` states it for a committed seal: the context of the last main call before the payload, the stock of the first main call after it, their difference and the tokens of that call the cache did not serve, each null where its call is missing or reported no valid usage.
 * `tailCalls` is null for a load, and for a continue the calls of the cleared segment after the last inner-seal carrier or compact checkpoint before the clear, zero where none follow it; the state's `openCalls` says what counts as a call.
 * `nextTask` is the text the store holds under the payload's `handoff_id` (`nextTaskOf`), cut to `PREVIEW_SOURCE_CHARS`; null where the payload carries no id or the store has none.
 */
export function handoffRowsOf(state, nextTaskOf) {
  return state.handoffs.map(handoff => handoffRowOf(handoff, nextTaskOf));
}

// The attempt of `state` that `id` names; an address the monitor holds nothing at is the caller's to convert.
function attemptOf(state, id) {
  const attempt = state.attempts.find(each => each.id === id);
  if (attempt === undefined) throw new Error(`the inner monitor holds no attempt ${id}`);
  return withAfter(state, attempt);
}

// The events of the session's log by seq.
const logOf = ({ events }) => new Map(events.map(event => [event.seq, event]));

// The event of the log at `seq`; a log that holds none there is the caller's to convert.
function loggedEvent(log, seq) {
  const event = log.get(seq);
  if (event === undefined) throw new Error(`the session log holds no event at seq ${seq}`);
  return event;
}

// The data of the record of `type` at `seq`; a log that holds none there is the caller's to convert.
function recordOf(log, seq, type, kit) {
  const record = log.has(seq) ? kit.pluginRecordOf(log.get(seq)) : undefined;
  if (record?.type !== type) throw new Error(`the session log holds no ${type} record at seq ${seq}`);
  return record.data;
}

// The definitions of the tools a request sent, from the request header at `headerSeq`, else null with the reason there are none to show.
function definitionsOf(log, headerSeq) {
  if (!isSeq(headerSeq)) return { definitions: null, reason: 'the request names no request header' };
  const event = log.get(headerSeq);
  if (event?.type !== 'request/header') return { definitions: null, reason: `the log holds no request header at seq ${headerSeq}` };
  const tools = event.data?.header?.tools;
  return Array.isArray(tools) ? { definitions: tools } : { definitions: null, reason: `the request header at seq ${headerSeq} defines no tools` };
}

// The request of an attempt is the attempt record's display, its tool count beside the definitions of those tools that `tools()` finds.
const requestOf = (display, tools) => (display.tools === undefined ? display : { ...display, tools: { ...display.tools, ...tools() } });

// The row as a call's detail carries it: every field of the list's row but the call's display, which only the list shows.
const detailRowOf = ({ call: { outputDisplay, ...call }, ...row }) => ({ ...row, call });

// The row with the whole text of the failure its preview cut: the end record's reason, which the row has only of an attempt that did not commit, and the call record's thrown message.
const wholeRow = (row, end, call) => detailRowOf({
  ...row,
  reason: end === null ? row.reason : end.reason,
  call: { ...row.call, thrown: call?.thrown === undefined ? row.call.thrown : call.thrown.message },
});

const timeOfRecord = record => (record.type === 'chunk' ? record.time : record.time0);

// What a page shows of a stream: its compact records as they are, the blocks the assembler reads from them (null with the error's text where it refuses), its finish chunk and the time of its first record.
function responseOf(stream, kit, live) {
  let blocks = null;
  let error = null;
  try {
    blocks = kit.assembleAssistantStream(stream).blocks();
  } catch (thrown) {
    error = messageOf(thrown);
  }
  const first = stream.length === 0 ? null : timeOfRecord(stream[0]);
  return { live, blocks, error, stream, finish: kit.lastAssistantStreamChunk(stream, 'finish') ?? null, firstAt: Number.isFinite(first) ? first : null };
}

// The usage of a stream both as the reducer folds it and as its chunk streamed.
function usageOfStream(stream, kit) {
  const chunk = kit.lastAssistantStreamChunk(stream, 'usage') ?? null;
  return { folded: callUsageOf(chunk?.usage), raw: chunk };
}

const idsOf = attempt => ({
  start: attempt.id, call: attempt.call?.seq ?? null, end: attempt.end?.seq ?? null, carrier: attempt.carrier?.seq ?? null,
});

const timingOf = row => ({ attempt: { startedAt: row.startedAt, endedAt: row.endedAt }, call: { startedAt: row.startedAt, endedAt: row.call.endedAt } });

// The quote the attempt record kept, the row's own copy; null for an attempt recorded without one.
const quoteOf = ({ quote }) => (quote === null ? null : { ...quote });

// What a call's detail and a calibration's share, in flight: the stream is snapshotted once, the row is the caller's own over the entry holding that snapshot, and nothing reads the log.
function liveReadout(entry, rowOver, ids, kit) {
  const stream = entry.stream();
  const row = rowOver({ ...entry, stream: () => stream });
  return {
    row: detailRowOf(row), ids, request: requestOf(entry.request, () => ({ definitions: entry.tools })),
    response: responseOf(stream, kit, true), usage: usageOfStream(stream, kit), timing: timingOf(row),
  };
}

// What they share, from the records the one read of the log holds: the row the caller made whole with its end and call records, the attempt's start record and its call record, null where none was recorded.
function recordedReadout({ row, ids, start, call, log, kit }) {
  return {
    row, ids, request: requestOf(start.request, () => definitionsOf(log, start.request.headerSeq)),
    response: call === null ? null : responseOf(call.stream, kit, false), usage: call === null ? null : usageOfStream(call.stream, kit), timing: timingOf(row),
  };
}

// The call of an attempt in flight, wholly from its entry.
const liveCall = (attempt, entry, kit) => ({
  ...liveReadout(entry, held => rowOf(attempt, held, kit), idsOf(attempt), kit),
  scores: null,
  carried: null,
  carriedLines: null,
  quote: quoteOf(attempt),
});

// The call of an attempt with no entry, from the records the one read of the log holds at the seqs the folded facts name.
function recordedCall(attempt, log, kit) {
  const row = rowOf(attempt, undefined, kit);
  const start = recordOf(log, attempt.id, INNER_ATTEMPT_RECORD_TYPE, kit);
  const call = attempt.call === null ? null : recordOf(log, attempt.call.seq, INNER_CALL_RECORD_TYPE, kit);
  const end = row.reason === null ? null : recordOf(log, attempt.end.seq, INNER_END_RECORD_TYPE, kit);
  const ids = idsOf(attempt);
  const carrier = ids.carrier === null ? null : carrierAt(log, ids.carrier).data;
  return {
    ...recordedReadout({ row: wholeRow(row, end, call), ids, start, call, log, kit }),
    scores: isObject(call?.scores) ? call.scores : null,
    carried: carrier === null ? null : carriedDetailOf(carrier.source),
    carriedLines: carrier === null ? null : carriedLinesOf(carrier),
    quote: quoteOf(attempt),
  };
}

// B of a carrier's source: the text it renders, null where B renders none, that text's fixed opening paragraph and the evidence the source changes as structure, which holds what B does not print; null where the source changes none or is not in the shape of carried evidence, which the surface holds none of either.
function carriedDetailOf(source) {
  if (!isCarriedEvidenceSource(source)) return null;
  const evidence = carriedEvidence(source);
  return evidence === null ? null : { text: renderCarried(source), note: carriedNote(), ...evidence };
}

// The consecutive stretches of `texts`, a Map from line number to text, as `{ offset, lines: [{ number, text }] }` in line order.
const lineRunsOf = texts => runsOf([...texts.keys()].sort((a, b) => a - b)).map(([first, last]) => ({
  offset: first, lines: Array.from({ length: last - first + 1 }, (_, at) => ({ number: first + at, text: texts.get(first + at) })),
}));

/**
 * The line-level view of what a carrier wrote and what its seal pruned, from the carrier event's `data` alone: `{ files, skills }`, null where it names no line and no skill.
 * Each file is one resource, by its key `path`, under the seal-time `displayPath` (the key where the record has none) and `total` (null where it records none); two resources shown under one display path are two files. `runs` hold the written lines, the ones `omit` left out of B included, and the pruned lines, merged into runs of consecutive lines in line order; `selectedLines` are the written ones, an empty list where the seal wrote none. `tier` is the tier the pruned record gives the file, null where it names none.
 * `skills` are the skills the source writes, `state` `written`, then those the pruned record names, `state` `pruned`; a removed skill is neither.
 * The source is read where it is in the shape of carried evidence, the pruned record where `prunedOf` holds it; one failing its shape reads as none, the other stands. Nothing reads the disk, and the tier is the record's, not recomputed.
 * @param {unknown} data the carrier event's data
 */
export function carriedLinesOf(data) {
  const source = isCarriedEvidenceSource(data?.source) ? data.source : { paths: [] };
  const pruned = prunedOf(data) ?? { files: [], skills: [] };
  const held = new Map();
  const fileOf = (path) => {
    if (!held.has(path)) held.set(path, { path, displayPath: path, total: null, tier: null, written: new Map(), pruned: new Map() });
    return held.get(path);
  };
  for (const { path, displayPath, totalLines, write = [] } of source.paths) {
    const file = fileOf(path);
    if (typeof displayPath === 'string' && displayPath !== '') file.displayPath = displayPath;
    if (Number.isFinite(totalLines)) file.total = totalLines;
    for (const [line, text] of write) file.written.set(line, text);
  }
  for (const { path, tier, lines } of pruned.files) {
    const file = fileOf(path);
    file.tier = tier;
    for (const [line, text] of lines) file.pruned.set(line, text);
  }
  const files = [...held.values()].filter(file => file.written.size + file.pruned.size > 0).map(({ written, pruned: cut, ...file }) => ({
    ...file, runs: lineRunsOf(new Map([...cut, ...written])), selectedLines: [...written.keys()].sort((a, b) => a - b),
  }));
  const skills = [
    ...(source.skills ?? []).filter(skill => skill.removed !== true).map(({ name }) => ({ name, state: 'written' })),
    ...pruned.skills.map(({ name }) => ({ name, state: 'pruned' })),
  ];
  return files.length + skills.length === 0 ? null : { files, skills };
}

// The carrier of the log at `seq`; a log that holds none there, or an event of another shape, is the caller's to convert.
function carrierAt(log, seq) {
  const carrier = log.get(seq);
  if (carrier === undefined || !isCarrier(carrier) || !isCarrierShape(carrier)) throw new Error(`the session log holds no inner-seal carrier at seq ${seq}`);
  return carrier;
}

// What a committed attempt's slots are made of, over the log: the slots of its carrier, never of its call, the seqs of the range its call saw and the stream of that call, the summary the carrier cites.
function committedOf(attempt, log, kit) {
  const { slots } = carrierAt(log, attempt.carrier.seq).data.source;
  const call = recordOf(log, attempt.call.seq, INNER_CALL_RECORD_TYPE, kit);
  return { slots, range: new Set(call.range), summary: { seq: attempt.call.seq, stream: call.stream } };
}

// A slot's address, its first seq and seqs, the counted step among its events and the type, producer kind and category of its first event, with the events themselves.
function placeOf(slot, log) {
  const events = slot.seqs.map(seq => loggedEvent(log, seq));
  const step = events.map(event => eventFactOf(event).step).find(counted => counted !== null) ?? null;
  return { key: slot.seqs[0], seqs: slot.seqs, turn: step?.turn ?? null, step: step?.step ?? null, source: slotSourceOf(events[0]), events };
}

// The estimate a carrier slot kept of its original text: a finite non-negative number, a zero included, else none; a slot of an older carrier keeps none.
const sourceTokensOf = slot => (Number.isFinite(slot?.sourceTokens) && slot.sourceTokens >= 0 ? slot.sourceTokens : null);

// The events of a carrier slot over the log, null where the slot's seqs do not read as a list or the log lacks one of them: whether such a slot holds a main call cannot be said.
function eventsOfSlot(slot, log) {
  const events = Array.isArray(slot?.seqs) ? slot.seqs.map(seq => log.get(seq)) : null;
  return events === null || events.includes(undefined) ? null : events;
}

// The measured usage of a slot's own call and of the one after it: the next slot's main call that has any, else the summary call the carrier cites, which the committed attempt's own call record gives, last usage chunk of its stream. A slot that cannot be read before one with a main call leaves the next unconfirmed (null), never skipped or taken for the summary.
function usageOfSlot({ slots, at, events, log, summary, kit }) {
  const own = events.find(isMainCall);
  const current = own === undefined ? null : { seq: own.seq, usage: callUsageOf(own.data?.usage) };
  return { current, next: own === undefined ? null : nextCallOf(slots.slice(at + 1), log, summary, kit), sourceTokens: sourceTokensOf(slots[at]) };
}

function nextCallOf(later, log, summary, kit) {
  for (const slot of later) {
    const events = eventsOfSlot(slot, log);
    if (events === null) return null;
    const call = events.find(isMainCall);
    if (call !== undefined) return { kind: 'main', seq: call.seq, usage: callUsageOf(call.data?.usage) };
  }
  return { kind: 'summary', seq: summary.seq, usage: usageOfStream(summary.stream, kit).folded };
}

// Calibrations and handoff checks have the same readout, with their own row facts and no carrier.
async function auxiliaryDetail(facts, attempt, rowOf, kit) {
  const { start, call, end } = idsOf(attempt);
  const ids = { start, call, end };
  const entry = facts.entries.find(each => each.attempt === start);
  if (entry !== undefined) return liveReadout(entry, held => rowOf(attempt, held, kit), ids, kit);
  const log = await facts.log();
  const startRecord = recordOf(log, start, INNER_ATTEMPT_RECORD_TYPE, kit);
  const callRecord = call === null ? null : recordOf(log, call, INNER_CALL_RECORD_TYPE, kit);
  const endRecord = end === null ? null : recordOf(log, end, INNER_END_RECORD_TYPE, kit);
  const row = wholeRow(rowOf(attempt, undefined, kit), endRecord?.reason === '' ? null : endRecord, callRecord);
  return recordedReadout({ row, ids, start: startRecord, call: callRecord, log, kit });
}

const NOT_COMMITTED = Object.freeze({ kind: 'not_committed' });
const NOT_TARGET = Object.freeze({ kind: 'not_target' });

// The handoff of `state` that `id`, a payload's seq, names; an address the monitor holds nothing at is the caller's to convert.
function handoffOf(state, id) {
  const handoff = state.handoffs.find(each => each.id === id);
  if (handoff === undefined) throw new Error(`the inner monitor holds no handoff ${id}`);
  return handoff;
}

// The continue of `state` that `id` names: only a clear cuts a segment off, so a load is the caller's to convert, as an address the monitor holds nothing at is.
function clearingOf(state, id) {
  const handoff = handoffOf(state, id);
  if (handoff.type !== 'continue') throw new Error(`the handoff ${id} did not clear the context`);
  return handoff;
}

// An attempt as it stood at the cut: a record that landed after it is not yet there, so a seal that commits later is an attempt in flight, as the list had it before.
const atCut = (attempt, cut) => ({
  ...attempt,
  call: attempt.call !== null && attempt.call.seq <= cut ? attempt.call : null,
  end: attempt.end !== null && attempt.end.seq <= cut ? attempt.end : null,
  carrier: attempt.carrier !== null && attempt.carrier.seq <= cut ? attempt.carrier : null,
});

// The pricing inputs of a segment's attempts at the cut (`id, status, epoch, contextChange, estimatedBefore, call.usage, stepN, cRatio`), every attempt that had begun, so that its place among them is the list's.
const pricingOf = (state, segment, kit, cut) => rowsOf({
  ...state, attempts: state.attempts.filter(attempt => attempt.epoch === segment && attempt.id <= cut).map(attempt => atCut(attempt, cut)),
}, [], kit).map(({ id, status, epoch, contextChange, estimatedBefore, call, stepN, cRatio }) => ({ id, status, epoch, contextChange, estimatedBefore, call: { usage: call.usage }, stepN, cRatio }));

// The segment's events up to the cut `through`, a seq the log may run past.
function segmentEventsOf(log, segment, through) {
  const events = [];
  let epoch = 0;
  for (const event of log.values()) {
    if (startsEpoch(foldInputOf(event))) epoch += 1;
    if (epoch > segment || event.seq > through) break;
    if (epoch === segment) events.push(event);
  }
  return events;
}

// A segment at a cut: the calls of its main-call steps, the pricing inputs and tail its settlement needs, the report-only recall evidence and the recall activity, all of the one fold of the log up to `through`, so that a read at the segment's last event and the same segment read after its clear answer alike. `attributionOf(sessionId)` is the reader of the Attribution Records of the session's calls (`dsh/src/attribution-reader.js`), which the recall evidence reads the record the recall feed's gate asks for through; where it is not given no call has a record. Move a mark off an excluded call without moving the Source's post: a later carrier or epoch boundary ends the chart's search for a landing.
export function settlementEvidenceOf(state, log, sessionId, segment, kit, { tailCalls, through = Number.POSITIVE_INFINITY, attributionOf = () => () => null } = {}) {
  const events = segmentEventsOf(log, segment, through);
  const cut = events.at(-1)?.seq ?? -1;
  const attempts = state.attempts.filter(attempt => attempt.epoch === segment && attempt.carrier !== null && attempt.carrier.seq <= cut);
  // A call after the cut is none of its seal's.
  const postByAttempt = new Map(attempts.map((attempt) => {
    const seq = afterOf(state.source, attempt)?.seq;
    return [attempt.id, seq <= cut ? seq : undefined];
  }));
  const posts = new Set(postByAttempt.values());
  const calls = [];
  let pendingPost = false;
  let countedTail = 0;
  const lastCarrier = attempts.at(-1)?.carrier.seq ?? -1;
  for (const event of events) {
    if (isCarrier(event)) pendingPost = false;
    if (!isMainCall(event)) continue;
    if (event.seq > lastCarrier) countedTail = callsAfter(countedTail, event);
    pendingPost ||= posts.has(event.seq);
    if (isSettlementNoise(event)) continue;
    const usage = callUsageOf(event.data?.usage);
    calls.push({ seq: event.seq, stock: usage === null ? null : stockOf(usage), post: pendingPost });
    pendingPost = false;
  }
  const tail = tailCalls ?? countedTail;
  const { recall, activity } = settlementRecallOf({ events, log, attempts, postByAttempt, tailCalls: tail, sessionId, isNoise: isSettlementNoise, recordOf: attributionOf(sessionId) });
  return {
    epoch: segment + 1, attempts: pricingOf(state, segment, kit, cut), tailCalls: tail, calls, cut: { segment, through: cut },
    ...(recall === undefined ? {} : { recall }), ...(activity === undefined ? {} : { activity }),
  };
}

// The text of an original event, the text blocks of its message end to end, null where it holds none; the whole text, bounded by nothing but the log.
function plainTextOf(event) {
  const content = (event.data?.message ?? event.data)?.content;
  const text = Array.isArray(content) ? content.filter(block => block?.type === 'text' && isText(block.text)).map(block => block.text).join('') : '';
  return text === '' ? null : text;
}

// The files a read message shows. One whose source carries `paths` in the shape of carried evidence lists the files the evidence changes, each by its display path with the line count and the lines its entry records; one with none, an older log's, or with `paths` of another shape, lists the file each `read` call's logical arguments name, with no line count and no lines. Arguments that do not parse or name no file are the caller's to convert.
function filesOf(message) {
  if (carriesEvidence(message.source) && isCarriedEvidenceSource(message.source)) return (carriedEvidence(message.source)?.files ?? []).map(({ path, total, state, runs }) => ({ path, total: state === 'empty' ? 0 : total, runs }));
  return loadCallsOf(message).filter(call => call.name === 'read').map((call) => {
    const { file_path: path } = JSON.parse(call.arguments);
    if (typeof path !== 'string') throw new Error(`the read call ${call.id} of the load read message names no file`);
    return { path, total: null, runs: [] };
  });
}

// The whole text of the follow-up at `seq`; an event of another shape is the caller's to convert.
function followUpAt(log, seq) {
  const text = firstTextOf(loggedEvent(log, seq).data);
  if (!isText(text)) throw new Error(`the session log holds no follow-up text at seq ${seq}`);
  return text;
}

// A handoff's detail from the log at the seqs its folded facts name: the payload, the read message and the follow-up, whole, and the blocks the host's lookup answers for the handoff the payload names, none where the payload holds no notes.
async function handoffDetailOf(handoff, row, log, turnsOf) {
  const payload = payloadOf(loggedEvent(log, handoff.id).data);
  if (payload === null) throw new Error(`the session log holds no load payload at seq ${handoff.id}`);
  let files = [];
  if (handoff.readSeq !== null) {
    const reads = loggedEvent(log, handoff.readSeq).data;
    if (loadCallsOf(reads) === null) throw new Error(`the session log holds no load read message at seq ${handoff.readSeq}`);
    files = filesOf(reads);
  }
  const historyNotes = isText(payload.history_notes) ? payload.history_notes : null;
  return {
    row,
    summary: payload.summary,
    files,
    lineage: Array.isArray(payload.lineage) ? payload.lineage : null,
    historyNotes,
    turns: historyNotes === null ? [] : await turnsOf(handoff.handoffId),
    followUp: handoff.followSeq === null ? null : followUpAt(log, handoff.followSeq),
  };
}

// A settlement detail as it is sent: the cut and the calls the chart draws, the recall activity where the segment has it (its `pruned` rows included, which `settlementPruned` takes back) and the results the host priced from the evidence; the evidence itself (the attempts, the tail count and the recall) is not sent.
function detailOf(evidence) {
  const {
    epoch, cut, calls, activity,
  } = evidence;
  return {
    epoch, cut, calls, ...(activity === undefined ? {} : { activity }), ...answerWireOf(evidence),
  };
}

/**
 * The attempts and handoffs as the RPC channel reads them by session id.
 * `rows(sessionId)` answers `{ attempts, handoffs, scores, gates, walletAlerts, payback, settlements }`: the `rowsOf`, `scoreRowsOf` and `gateRowsOf` rows over the projection and live entries (a held session's list reads the projection's state alone, never its log, and the `pruned` reading of a seal row is that projection's own fold), the `handoffRowsOf` rows and the recorded wallet reminders, each list ascending by id, and beside them what `listWireOf` prices of the attempt and handoff rows it answers itself: `payback` the progress of each committed attempt by its id, a whole percent or null where it is not known, and `settlements` the base settlement of each cleared segment that has a priced row, by the id of the handoff that first cleared it, each `{}` where there is none. Neither is adjusted by recall evidence; they are the figures of `lib/compaction-economics.js` with the steps a compaction needs to pay back said as `neededWireOf` says them.
 * `score(sessionId, id)` and `gate(sessionId, id)` answer `{ row, ids, request, response, usage, timing }` of the calibration or handoff check whose attempt record is at seq `id`. They use the same readout as `call`, from the live entry or the log, with their own row and without carrier facts. `response` and `usage` are null when neither a live stream nor a call record exists.
 * `handoff(sessionId, id)` answers the detail of the handoff whose payload message is at seq `id`, `{ row, summary, files, lineage, historyNotes, turns, followUp }`, read from the log at the seqs the folded facts name: `row` is the row of `handoffRowsOf`; `summary` the payload's whole summary; `files` one `{ path, total, runs }` per file the read message's `paths` change, in the order of `carriedEvidence`, the path its display path, the file's line count, zero for an empty file and else the count its entry records with the lines it writes, and those lines as `runs`, each `{ offset, lines: [{ number, text }] }` a stretch of consecutive lines; a read message with no `paths` lists one file per `read` call, in call order, the path its logical arguments name, with a null line count and no runs; an empty list where the load has no read message; `lineage` the payload's lineage as sent, null where it has none; `historyNotes` the payload's `history_notes` text whole, null where it has none; `turns` what `turnsOf` answers for the handoff id the payload names, the blocks of the newest lineage member on the page a load of that handoff would inject now, `[{ address, users, note }]` in page order (`newestMemberBlocks`), empty where the payload holds no notes; `followUp` the whole text of the follow-up, null where the load has none.
 * `settlement(sessionId, id)` and `currentSettlement(sessionId)` answer one segment at one cut as `{ epoch, cut, calls, activity?, base, report, curve, status }`: the continue whose payload message is at seq `id` cleared the segment `handoff.epoch − 1`, read up to its last event; the current one is the latest epoch of one stored snapshot (`readStored`, held or not), up to the snapshot's last event. `epoch` is the segment's display number and `calls` the segment's main calls in log order, `{ seq, stock, post }`, excluding interrupted calls that reported no usage. `stock` is the input and cache stock of the call's usage as read by `callUsageOf`, or null where it reads none. `post` marks the Source's first call behind the carrier of a committed attempt of that segment (`afterOf`). If that call was excluded, the mark moves to the next retained call, if any, before the next carrier or epoch boundary; neither the movement nor the absence of a mark changes the attempt's readings. A chart can align these marks with the rows in order only when each carrier has a mark of its own. `cut` is `{ segment, through }`, the segment's index and the seq of the last event the answer read, which `settlementTarget` and `settlementPruned` take back. `activity` is the recall activity of `settlementRecallOf` from that segment's log, absent where the segment holds no committed seal: the judged and pure settlement steps after the first seal, whether those counts are proved to cover the axis, the original events the pure steps read back, each with its landing on the axis and its reads, and, where a recall call read back a file or skill a seal pruned, `pruned`, one row for each such file or skill of each seal with the step the seal stands on and the steps that read it back, whatever their requests are judged, and for a file the numbers of the pruned lines they read back; no text.
 *
 * `base`, `report`, `curve` and `status` are the segment as the host priced it at that cut (`answerWireOf`): `base` the segment's settlement and `report` that settlement adjusted by the recall evidence, in the shape `settlementWireOf` and `reportWireOf` give, `curve` the cumulative net of the report, `status` `{ sealed, priced, partial }`. `report` and `curve` are null where the segment is not priced or holds no `activity`, and `report.recall` is null where there is no recall evidence to adjust by. They are priced from the evidence `settlementEvidenceOf` reads of the log at that cut, `{ epoch, attempts, tailCalls, calls, cut, recall?, activity? }`, which the answer does not send, so the detail never takes a figure of the list. `attempts` are the pricing inputs (`id, status, epoch, contextChange, estimatedBefore, call.usage, stepN, cRatio`) of every attempt of the segment that had begun by the cut, a record that landed after it not yet there, so that a seal that commits later is an attempt in flight and one that failed keeps the place among the attempts the list gives it. `tailCalls` are the main calls after the segment's last carrier, a continue's own count for a clear and counted from the log for the current one. `recall` is the report-only evidence of `settlementRecallOf`, which reads only the attempts committed with a carrier at or before the cut; the report's `recall` is what `settlementWithRecall` makes of it, its `writes` the write premium the recall copies pay at the step that first carries them. A cleared segment is read at the cut of its own end whatever came after the clear: `through` runs to the segment's last event and the posts come from the Source facts of the segment, so events appended later change none of its answers, whether the instance is held or only the log is. A held instance's projection is read before its log, which is asynchronous; the current segment reads one snapshot of both.
 * `settlementTarget(sessionId, { segment, through, seq })` answers `{ seq, type, text }` of the original event at `seq` where the segment `segment` read up to `through` confirms it as a recall target, `text` the text blocks of the event end to end and null where it holds none, and the closed `{ kind: 'not_target' }` where it confirms none. It reads one stored snapshot and folds the same evidence at that cut, so the log running on adds nothing; it keeps nothing.
 * `settlementPruned(sessionId, { segment, through, carrier, file })` answers `{ carrier, file, path, tier, lines: [{ number, text }] }` where the segment `segment` read up to `through` shows a file row of `activity.pruned` at the carrier `carrier` and the place `file` in its pruned record, `lines` the pruned lines the row's reads read back (the row's `lines`, ascending) with the text the record holds, and the closed `{ kind: 'not_target' }` where it shows none: a cut that has not that row, a skill's row, a place the record lacks or an event that is no carrier of the segment. It reads one stored snapshot and folds the same evidence at that cut, so the log running on adds nothing; the text is the record's and no disk is read; it keeps nothing.
 * `call(sessionId, attempt)` answers `{ row, ids, request, response, usage, scores, timing, carried, carriedLines, quote }` of the attempt whose id is `attempt`, `slots(sessionId, attempt)` answers `{ slots: [{ key, turn, step, source, input, inputDisplay, output }] }` and `slot(sessionId, attempt, key)` answers `{ key, number, seqs, turn, step, source, c, events: [{ seq, type, visible, blocks, raw }], tools, usage }` of the slot that starts at the seq `key`.
 * The other reads use the held instance's projection, live entries and log when available. Otherwise they use `readStored` without live entries, so an attempt with no terminal record reads `unknown`. All reads answer `undefined` for a session that is neither held nor stored, independently of the measurement. A failed read is the caller's to convert: an attempt the monitor holds none of, a record, carrier or event the log lacks at a seq a fact names, a carrier of another shape, a slot no carrier slot starts at, a handoff the monitor holds none of and a load asked for its settlement, a payload, read message or follow-up the log lacks or holds in another shape at a seq a fact names, a read call of a read message with no `paths` whose arguments do not parse or name no file, and a rejected `readSession` all reject. A request header the log lacks is no failure, as `call` says.
 * `call` of an attempt with a live entry reads that entry alone: its request display with the tools it sent, its stream as it stands and the times of the folded facts, with no read of the log and no clock. Otherwise it reads the log once, for the attempt record, the call record, where its row shows a reason the end record and where the attempt committed its carrier, each at the seq the folded facts name; `response` and `usage` are null while no call is recorded.
 * `ids` are the seqs of the start, call, end and carrier facts, each but the start null where there is none. `row` omits the list's `pruned`, `estimatedBefore`, `slotWarnings` and the call's `outputDisplay`; its `reason` and its call's `thrown` are the whole text of the end and call records where the list cuts them.
 * `request` is the attempt record's request display with the whole C tail and, beside the count of tools it sent, `definitions`: the tools of the request header the display names, else null with a `reason`.
 * `response` is `{ live, blocks, error, stream, finish, firstAt }`: the compact stream as recorded or streamed, the blocks the assembler reads from it (null with `error` where it refuses), its finish chunk and the time of its first record. `usage` is `{ folded, raw }`: `callUsageOf` of the stream's usage chunk and the chunk. `scores` is the object the call record keeps of the reply's `scores`, a key the model wrote as the tail listed it being the held key it names, any other key and every value as the model gave it, none checked; null where the record keeps none, while the call is live and while none is recorded. `timing` is `{ attempt, call }`, each the `{ startedAt, endedAt }` of the folded facts, the call starting when the attempt does. `carried` is B of the carrier of a committed attempt: `{ text, note, files, removed, skills }`, `text` the `renderCarried` of its source, null where B renders none, `note` the fixed paragraph that text opens with and `files`, `removed` and `skills` the evidence as `carriedEvidence` states it: what the carrier changes beyond the carriers before it, the withdrawals, removals and readable states B does not print included. It is null where the carrier changes none, for an attempt with no carrier and for one with a live entry, which reads no log. `carriedLines` is the line view of the committed carrier's writes and its pruned record, `carriedLinesOf` over the carrier's data, `{ files: [{ path, displayPath, total, tier, runs, selectedLines }], skills: [{ name, state }] }`: each file a resource by its key, its `runs` the written lines (the ones B leaves out as already carried included) and the pruned lines, `selectedLines` the written ones, `tier` the pruned record's tier or null, each skill `written` or `pruned`; null where the carrier names no line and no skill, for an attempt with no carrier and for one with a live entry. It is independent of `carried`, which can be null where it is not. `quote` is the quote of the folded attempt, in flight or not, the estimate the seal triggered on before its summary and never the B its carrier committed; null where the attempt record kept none.
 * `slots` and `slot` answer the closed `{ kind: 'not_committed' }` for an attempt with no carrier, whatever its call holds: only a carrier is evidence that a seal committed. A slot is the carrier's: `key` its first seq, `turn` and `step` the counted step among its events (`eventFactOf`), else null, `source` the `{ type, kind, category }` of its first event (`slotSourceOf`, `kind` null where the message records none, `category` the class the client names it by), which says nothing of the slot's other events, `number` its place among the carrier's slots, counted from one (it is no reference to the numbering of the summary request), `c` its C string and `output` that same whole text, so an empty `output` is an empty C string, which is no failure. `input` is the cut text of its events the call saw, in the slot's order, `inputDisplay` the same with each structured tool call named by `eventDisplayText`. The list names no seqs: the detail `slot` carries the slot's seqs.
 * An event is `visible` when its seq is in the range its call record keeps, the surface the call saw; the current surface and the carrier's cited sources decide nothing. The original a pruner replaced is not, and no node between replacements is added.
 * `tools` is `slotToolsOf`'s answer over the slot's own events and the one read of the log, `{ warnings, calls }` (`dsh/src/inner-monitor-tools.js`): one card per structured tool call of the slot's assistant messages, paired with the original result by the turn- and step-qualified identity the reducer names, and the warnings the fold's facts place on the cards. It is empty for a slot with no call, no result and no warning. No attachment is read and no result text is copied beside the events that hold it.
 * `usage` is `{ current, next, sourceTokens }`, read from the same one read of the log. `current` is `{ seq, usage }` of the slot's own main call, the first `assistant/message` among its events whatever event opens the slot, null where it has none, `usage` as `callUsageOf` reads it or null. `next` is null where `current` is, else `{ kind, seq, usage }` of the call after it: the first main call among the events of the carrier's later slots, in their order (`kind` `main`, a call with no usage still the one), and where none follows, the committed attempt's own summary call, the call record the carrier cites (`kind` `summary`, `usage` the last usage chunk of its stream as `callUsageOf` reads it); a later slot whose events cannot be told from the log leaves it null, never skipped and never taken for the summary, and fails nothing of the read. `sourceTokens` is the estimate the carrier's slot kept of its original text, a zero included, null for a carrier that kept none or a value that is no finite non-negative number.
 *
 * @param {{ sessionOf: (id: string) => (object|undefined), readMonitor: (session: object) => { attempts: object[], handoffs: object[] },
 *   live: (sessionId: string) => object[], kit: object, readSession: (sessionId: string) => Promise<{ events: object[] }>,
 *   nextTaskOf: (handoffId: number) => (string|null), turnsOf: (handoffId: number) => Promise<object[]>,
 *   readStored: (sessionId: string) => Promise<{ state: { attempts: object[], handoffs: object[] }, events: object[] }|undefined>,
 *   attributionOf?: (sessionId: string) => ((toolUseId: string) => (object|null)) }} options `nextTaskOf` is the next task the store holds under a handoff id, null where it holds none, read at each `rows`; `turnsOf` the blocks of the newest lineage member on the page a load of that handoff would inject now, from the store and the logs, read at each `handoff` and empty where the store holds none; `readMonitor` is the projection's state of a held session, `live` the registry's entries of a session id, `kit` the record and stream readers of `innerMonitorProjection`, `readSession` the session service's read of a whole log, called on the service, and `readStored` one snapshot of the session log with its state folded under the projection, `undefined` where the session is neither held nor stored. `attributionOf(sessionId)` answers the reader of the Attribution Records of the session's calls (`attributionReaderOf`), which each settlement reads the recall evidence of the log by: a call whose record it answers null for, and every call where it is not given, is judged by no evidence, so none of its calls but an event read, a skill load, a state read (judged by its answer, which no record decides) or a call a Read Block took is a recall.
 */
export function createMonitorAccess({ sessionOf, readMonitor, live, kit, readSession, readStored, nextTaskOf, turnsOf, attributionOf = () => () => null }) {
  // What one request reads of the session, all of one source. A session the host holds an instance of gives that instance's state, the registry's entries and, when the request needs it, a read of its log. One it holds none of gives the one snapshot of its stored log, which the state is folded from and the log is read from, with nothing in flight. `undefined` for a session that is neither.
  async function factsOf(sessionId) {
    const session = sessionOf(sessionId);
    if (session !== undefined) return { state: readMonitor(session), entries: live(sessionId), log: async () => logOf(await readSession(sessionId)) };
    const stored = await readStored(sessionId);
    if (stored === undefined) return undefined;
    const log = logOf(stored);
    return { state: stored.state, entries: [], log: async () => log };
  }

  async function auxiliary(sessionId, id, list, label, rowOf) {
    const facts = await factsOf(sessionId);
    if (facts === undefined) return undefined;
    const attempt = facts.state[list].find(each => each.id === id);
    if (attempt === undefined) throw new Error(`the inner monitor holds no ${label} ${id}`);
    return auxiliaryDetail(facts, attempt, rowOf, kit);
  }

  return {
    async rows(sessionId) {
      const facts = await factsOf(sessionId);
      if (facts === undefined) return undefined;
      const attempts = rowsOf(facts.state, facts.entries, kit);
      const handoffs = handoffRowsOf(facts.state, nextTaskOf);
      return {
        attempts, handoffs, scores: scoreRowsOf(facts.state, facts.entries, kit),
        gates: gateRowsOf(facts.state, facts.entries, kit), walletAlerts: facts.state.walletAlerts.map(alert => ({ ...alert })),
        ...listWireOf(attempts, handoffs),
      };
    },
    score: (sessionId, id) => auxiliary(sessionId, id, 'scores', 'calibration', scoreRowOf),
    gate: (sessionId, id) => auxiliary(sessionId, id, 'gates', 'handoff check', gateRowOf),
    async handoff(sessionId, id) {
      const facts = await factsOf(sessionId);
      if (facts === undefined) return undefined;
      const handoff = handoffOf(facts.state, id);
      return handoffDetailOf(handoff, handoffRowOf(handoff, nextTaskOf), await facts.log(), turnsOf);
    },
    async settlement(sessionId, id) {
      const facts = await factsOf(sessionId);
      if (facts === undefined) return undefined;
      const handoff = clearingOf(facts.state, id);
      const evidence = settlementEvidenceOf(facts.state, await facts.log(), sessionId, handoff.epoch - 1, kit, { tailCalls: handoff.tailCalls, attributionOf });
      return detailOf(evidence);
    },
    async currentSettlement(sessionId) {
      // Do not combine a live projection with a log taken at another cut.
      const snapshot = await readStored(sessionId);
      if (snapshot === undefined) return undefined;
      const evidence = settlementEvidenceOf(snapshot.state, logOf(snapshot), sessionId, snapshot.state.source.epoch, kit, { attributionOf });
      return detailOf(evidence);
    },
    async settlementTarget(sessionId, { segment, through, seq }) {
      const snapshot = await readStored(sessionId);
      if (snapshot === undefined) return undefined;
      const log = logOf(snapshot);
      const target = settlementEvidenceOf(snapshot.state, log, sessionId, segment, kit, { through, attributionOf }).activity?.targets.find(each => each.seq === seq);
      return target === undefined ? NOT_TARGET : { seq, type: target.type, text: plainTextOf(log.get(seq)) };
    },
    async settlementPruned(sessionId, { segment, through, carrier, file }) {
      const snapshot = await readStored(sessionId);
      if (snapshot === undefined) return undefined;
      const log = logOf(snapshot);
      const row = settlementEvidenceOf(snapshot.state, log, sessionId, segment, kit, { through, attributionOf })
        .activity?.pruned?.find(each => each.kind === 'file' && each.carrier === carrier && each.index === file);
      if (row === undefined) return NOT_TARGET;
      // A row stands only on a carrier of the log whose pruned record holds the file at its index (`settlementRecallOf`), so the record is there.
      const { path, tier, lines } = prunedOf(log.get(carrier).data).files[file];
      const read = new Map(lines);
      return { carrier, file, path, tier, lines: row.lines.map(number => ({ number, text: read.get(number) })) };
    },
    async call(sessionId, id) {
      const facts = await factsOf(sessionId);
      if (facts === undefined) return undefined;
      const attempt = attemptOf(facts.state, id);
      const entry = facts.entries.find(each => each.attempt === attempt.id);
      return entry === undefined ? recordedCall(attempt, await facts.log(), kit) : liveCall(attempt, entry, kit);
    },
    async slots(sessionId, id) {
      const facts = await factsOf(sessionId);
      if (facts === undefined) return undefined;
      const attempt = attemptOf(facts.state, id);
      if (attempt.carrier === null) return NOT_COMMITTED;
      const log = await facts.log();
      const { slots, range } = committedOf(attempt, log, kit);
      return {
        slots: slots.map((slot) => {
          const { events, seqs, ...place } = placeOf(slot, log);
          const seen = events.filter(event => range.has(event.seq));
          const joined = texts => texts.filter(text => text !== '').join('\n');
          return { ...place, input: bounded(joined(seen.map(eventPreviewText))), inputDisplay: bounded(joined(seen.map(eventDisplayText))), output: slot.text };
        }),
      };
    },
    async slot(sessionId, id, key) {
      const facts = await factsOf(sessionId);
      if (facts === undefined) return undefined;
      const attempt = attemptOf(facts.state, id);
      if (attempt.carrier === null) return NOT_COMMITTED;
      const log = await facts.log();
      const { slots, range, summary } = committedOf(attempt, log, kit);
      const at = slots.findIndex(each => each.seqs[0] === key);
      if (at < 0) throw new Error(`the carrier of attempt ${id} holds no slot ${key}`);
      const slot = slots[at];
      const { events, ...place } = placeOf(slot, log);
      const tools = slotToolsOf({
        events, range, log, kinds: attempt.slotWarnings?.[key] ?? [], dispatches: attempt.slotDispatches?.[key] ?? [],
      });
      return {
        ...place, number: at + 1, c: slot.text, events: events.map(event => sourceEventView(event, { visible: range.has(event.seq) })), tools,
        usage: usageOfSlot({ slots, at, events, log, summary, kit }),
      };
    },
  };
}
