// test/helpers/dsh-settlement.js — one session's settlement fixtures over `dsh-events.js`: the monitor's access over a synthetic log, a priced seal, a `/sw-continue` clear and the recall steps a segment holds, in the record shapes DSH writes.
import { createMonitorAccess, innerMonitorProjection, settlementEvidenceOf } from '../../dsh/src/inner-monitor-read.js';
import { settlementRecallOf } from '../../dsh/src/monitor-settlement-recall.js';
import { prunedRecordOf } from '../../lib/inner-seal/carrier-data.js';
import { lookupOf, recordOf } from './attribution-records.js';
import {
  assistantMessage, continueCheckpoint, innerAttempt, innerCall, innerEnd, innerSealCarrier, loadFollowUp, loadPayload, readBlockRecord, readResult, stepEnd, stepStart, toolCall, toolResult, userMessage,
} from './dsh-events.js';

export const SESSION = 's-settlement-recall';

export const kit = {
  pluginRecordOf: event => (event.ignorable === true && event.type.startsWith('plugin:')
    ? { type: event.type, seq: event.seq, time: event.time, data: event.data }
    : undefined),
  assembleAssistantStream: () => { throw new Error('the fixture records no stream'); },
  lastAssistantStreamChunk: (stream, type) => stream.findLast(record => record.type === 'chunk' && record.chunk.type === type)?.chunk,
};
const projection = innerMonitorProjection(kit);
export const fold = events => events.reduce((state, event) => projection.apply(state, event), projection.init());

/** DSH's token usage as an `assistant/message` carries it. */
export const tokens = (input, output, cacheRead = 0, cacheWrite = 0) => ({ inputTokens: input, outputTokens: output, cacheReadTokens: cacheRead, cacheWriteTokens: cacheWrite });

// The reader of the attribution store of a test: `records`, the Attribution Record of each call by its `toolUseId`, or the `attributionOf` the test gives itself; none where neither is given, as a host with no store.
const readerOf = ({ records, attributionOf }) => attributionOf ?? (records === undefined ? undefined : () => lookupOf(records));

/**
 * The access over one session's events, read as a session the host holds none of (`readStored`) or as a held one (`readSession` for the log).
 * `records` are the Attribution Records of the calls of the log by `toolUseId`, which the settlements read the recall evidence of the log by, and `attributionOf` the access's own reader where a test gives one; neither is the access of a host with no store.
 */
export function accessOver(events, { held = false, records, attributionOf } = {}) {
  return createMonitorAccess({
    sessionOf: id => (held && id === SESSION ? {} : undefined),
    readMonitor: () => fold(events),
    live: () => [],
    kit,
    readSession: async () => ({ events }),
    readStored: async id => (id === SESSION ? { state: fold(events), events } : undefined),
    nextTaskOf: () => null,
    attributionOf: readerOf({ records, attributionOf }),
  });
}

/**
 * What the access reads of one segment before it prices it, `{ epoch, attempts, tailCalls, calls, cut, recall?, activity? }`, folded as `accessOver` folds and read by `settlementEvidenceOf` directly: the latest epoch of the log unless `segment` is given, up to `through` where it is, `tailCalls` the count of the clear that cut the segment off where it is.
 * `cleared` is the seq of the payload of a `/sw-continue` clear: the segment is the one it cleared and `tailCalls` its own count, as the access's `settlement` reads them.
 * `records` and `attributionOf` give the evidence of the calls as `accessOver` does.
 */
export function evidenceOver(events, {
  cleared, segment, tailCalls, through, records, attributionOf,
} = {}) {
  const state = fold(events);
  const log = new Map(events.map(event => [event.seq, event]));
  const clearing = cleared === undefined ? undefined : state.handoffs.find(handoff => handoff.id === cleared);
  return settlementEvidenceOf(state, log, SESSION, clearing === undefined ? segment ?? state.source.epoch : clearing.epoch - 1, kit, {
    tailCalls: clearing === undefined ? tailCalls : clearing.tailCalls, through, attributionOf: readerOf({ records, attributionOf }),
  });
}

/** A committed seal over `range` (events) that its quote prices as `n` counted steps at the price ratio `cRatio`: the attempt record, the call record and the carrier, which `carrier` (`innerSealCarrier`'s `changes`, `data` and `text`) fills in. */
export function pricedSeal(range, n = range.length, { cRatio = 2, carrier: carrierFields = {} } = {}) {
  const seqs = range.map(event => event.seq);
  const start = innerAttempt({
    range: seqs,
    quote: { n, lA: 40_000, bEst: 0, cEst: 1600, sEst: 38_400, cRatio, fee: 10_000, kappa: 1.1, nRef: 0.52, N: 0.56, jRef: 4.12, q: 2.07, arm: 'right', trigger: 'quote' },
  });
  const call = innerCall({
    range: seqs, attempt: start.seq, endedAt: 1_700_000_100_000,
    stream: [{ type: 'chunk', time: range.at(-1).time, chunk: { type: 'usage', usage: tokens(20, 10, 60) } }],
  });
  const carrier = innerSealCarrier({ sourceEventSeqs: [call.seq, ...seqs], slots: [{ seqs: [seqs[0]], text: 'summary' }], ...carrierFields });
  return { start, carrier, events: [start, call, carrier] };
}

/**
 * What the settlement of `events` after the seal `sealed` makes of recall, where `post` is the request the seal's first call behind it is and `tailCalls` the steps after the seal, reading the Attribution Records `records` (by `toolUseId`) as the store answers them, or `recordOf` where one is given; with neither it reads none.
 */
export function settledRecall(events, sealed, {
  post, tailCalls, records, recordOf: reader = records === undefined ? undefined : lookupOf(records), ...options
}) {
  const [start, call, carrier] = sealed.events;
  const attempt = { id: start.seq, carrier: { seq: carrier.seq }, call: { seq: call.seq }, quote: start.data.quote };
  return settlementRecallOf({
    events, log: new Map(events.map(event => [event.seq, event])), attempts: [attempt], postByAttempt: new Map(post === undefined ? [] : [[start.seq, post]]),
    tailCalls, sessionId: SESSION, isNoise: () => false, recordOf: reader, ...options,
  });
}

/** A seal that failed: its attempt and end records, no carrier. */
export function failedSeal(range) {
  const start = innerAttempt({ range: range.map(event => event.seq) });
  return { start, events: [start, innerEnd({ attempt: start.seq })] };
}

/** The clear `/sw-continue` leaves behind a segment: the checkpoint that opens the next epoch, the load payload naming its token and the follow-up. */
export function clear(token, { from, to, handoffId = 7 }) {
  // Built in log order, so the seqs ascend as the events are listed.
  const checkpoint = continueCheckpoint({ token, startSeq: from.seq, endSeq: to.seq });
  const payload = loadPayload({ token, handoffId });
  return { payload, events: [checkpoint, payload, loadFollowUp({ token })] };
}

/** A direct read of the event `seq`, as the model requests it, of `name` (`sw_event_read` unless given). */
export const readCall = (id, seq, { name = 'sw_event_read', sessionId } = {}) => ({
  id, name, arguments: JSON.stringify({ seq, ...(sessionId === undefined ? {} : { session_id: sessionId }) }),
});

/**
 * One step as the loop logs it: `step/start`, the user messages `admit` (texts) the step admits, the model request (an `assistant/message` of `calls`), then for each call its dispatch and its result unless `results` says otherwise.
 * `answer` is each result's text, `isError` marks every result a failure and `dispatch: false` leaves the dispatches out; `blocked` names the calls the read guard blocked, whose records stand between the dispatches and the results. `answerOf(call)`, where given, builds each call's result event itself, in step with the others.
 */
export function stepOf({
  turn, step, admit = [], calls = [], text, usage = tokens(20, 5, 600), answer = 'abcdefghijkl', isError = false, dispatch = true, results = true, error, blocked = [], answerOf,
} = {}) {
  const start = stepStart({ turn, step });
  const admitted = admit.map(each => userMessage({ text: each }));
  const request = assistantMessage({ turn, step, text, toolCalls: calls, usage });
  const dispatched = dispatch ? calls.map(({ id, name, arguments: args }) => toolCall({ turn, step, callId: id, name, arguments: args })) : [];
  const records = blocked.map(callId => readBlockRecord({ turn, step, callId }));
  const answers = results ? calls.map(call => (answerOf === undefined
    ? toolResult({ turn, step, callId: call.id, text: answer, isError, ...(error === undefined ? {} : { error }) })
    : answerOf(call))) : [];
  const end = stepEnd({ turn, step });
  return { start, admitted, request, dispatched, records, answers, end, events: [start, ...admitted, request, ...dispatched, ...records, ...answers, end] };
}

// Step 1 of turn 1 admits the task and answers it with a file read, and a seal sums that step up: the settlement's first range, `#0`. Everything a test adds comes after it. `carrier` is what the seal's carrier carries (`pricedSeal`).
export function opening({ carrier } = {}) {
  const readFile = { id: 'file', name: 'read', arguments: JSON.stringify({ file_path: 'a.js' }) };
  const head = stepOf({ turn: 1, step: 1, admit: ['please work'], calls: [readFile], text: 'working', usage: tokens(100, 30, 900), answer: 'file text' });
  const [ask] = head.admitted;
  const sealed = pricedSeal([ask, head.request], 1, { carrier });
  return { head, ask, sealed, events: [...head.events, ...sealed.events] };
}

// ── Re-reads of pruned lines ─────────────────────────────────────────────────

/** The directory the sessions of these fixtures were created in, and the file their seal pruned two lines of. */
export const REPO = '/repo';
export const PRUNED_FILE = `${REPO}/a.js`;
export const PRUNED_LINES = [[2, 'beta'], [3, 'gamma']];
/**
 * The carrier of a seal that wrote the lines `write` of `PRUNED_FILE` and pruned `files` and `skills` (by default the lines `PRUNED_LINES` of `PRUNED_FILE`, none of the skills); `opening({ carrier })` and `pricedSeal(range, n, { carrier })` take it. A `write` with no line leaves the file out of the carrier's source.
 */
export function prunedCarrier({
  files = [{ path: PRUNED_FILE, tier: 'S', lines: PRUNED_LINES }], skills = [], write = [[1, 'alpha']],
} = {}) {
  const pruned = prunedRecordOf({ files, skills });
  return {
    changes: { paths: write.length === 0 ? [] : [{ path: PRUNED_FILE, write }] },
    data: pruned === null ? {} : { pruned },
  };
}

/** The carrier of a seal that wrote the first line of `PRUNED_FILE` and pruned its second and third. */
export const PRUNED_CARRIER = prunedCarrier();

/** A call of the native `read` tool for the text `path` of its `file_path`. */
export const fileRead = (id, path) => ({ id, name: 'read', arguments: JSON.stringify({ file_path: path }) });

/**
 * `stepOf` whose `read` calls are answered by the window `lines` of `PRUNED_FILE`, as DSH answers them, and whose other calls by the default text; `records` are the Attribution Records of the read calls, by `toolUseId`, which the watcher fixes of those answers: the lines the window holds, at the file lines it numbers them.
 * `windows` gives a call its own window by its id, `{ lines, path? }`, where the call reads another stretch or file than the rest; `replies` gives a call that is no `read` its reply text by its id.
 */
export function rereadStep({
  turn, step, calls, lines = PRUNED_LINES, windows = {}, replies = {}, ...rest
}) {
  const answerOf = ({ id, name }) => (name === 'read'
    ? readResult({ callId: id, turn, step, path: windows[id]?.path ?? PRUNED_FILE, lines: windows[id]?.lines ?? lines })
    : toolResult({ turn, step, callId: id, text: replies[id] ?? 'abcdefghijkl' }));
  const records = Object.fromEntries(calls.filter(({ name }) => name === 'read').map(({ id }) => [
    `${turn}:${step}:${id}`, recordOf({ read: [{ path: windows[id]?.path ?? PRUNED_FILE, lines: windows[id]?.lines ?? lines }] }),
  ]));
  return { ...stepOf({ turn, step, calls, answerOf, ...rest }), records };
}

/** The recall activity a settlement reports of `mixedLog`: the step that mixes the event read with the re-read of pruned lines is the one pure recall, `ask` its one target, and the seal `sealed` the one whose two pruned lines it read back. */
export const MIXED_ACTIVITY = (ask, request, sealed) => ({
  covered: true, judged: 2, pure: 1, targets: [{ seq: ask.seq, type: 'user/message', at: 1, reads: [{ at: 2, seq: request.seq }] }],
  pruned: [{
    kind: 'file', attempt: sealed.start.seq, carrier: sealed.carrier.seq, index: 0, path: PRUNED_FILE, at: 1, reads: [{ at: 2, seq: request.seq }], lines: [2, 3],
  }],
});

/**
 * The segment before a clear, with the step that mixes an event read with a re-read of `PRUNED_FILE`, and a step after it; `closed` ends in the clear whose payload is `payload`, and `records` hold the Attribution Records of the re-read by `toolUseId`. The re-read is a native `read` that names the text `path`, or with `shell` a `bash` that prints the first three lines of the file, whose reply holds them as a run of `evidenceFloor` lines and whose record attributes them (what the call returned).
 */
export function mixedLog(path, { shell = false } = {}) {
  const log = opening({ carrier: PRUNED_CARRIER });
  const reread = shell ? { id: 'f', name: 'bash', arguments: JSON.stringify({ command: `sed -n 1,3p ${path}` }) } : fileRead('f', path);
  const printed = [[1, 'alpha'], ...PRUNED_LINES];
  const mixed = rereadStep({ turn: 2, step: 1, calls: [readCall('e', log.ask.seq), reread], replies: { f: printed.map(([, text]) => text).join('\n') } });
  const work = stepOf({ turn: 2, step: 2, text: 'work' });
  const open = [...log.events, ...mixed.events, ...work.events];
  const cleared = clear('amber-falcon', { from: log.ask, to: work.request });
  const records = shell ? { '2:1:f': recordOf({ read: [{ path: PRUNED_FILE, lines: printed }] }) } : mixed.records;
  return { ask: log.ask, sealed: log.sealed, mixed, work, open, closed: [...open, ...cleared.events], payload: cleared.payload, records };
}
