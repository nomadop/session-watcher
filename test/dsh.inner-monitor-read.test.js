// The read side of the inner monitor (`dsh/src/inner-monitor-read.js`): the projection folded over the attempt records and carriers `test/helpers/dsh-events.js` builds, the rows derived from the folded state and the live entries of the registry, and the access the channel reads those rows through over a real registry and real sessions, and the details of an attempt through over the facts a log holds, over the real record and stream readers of the checkout `SW_DSH_CHECKOUT` names. Without the checkout every case skips.
// What a real seal writes into the projection and the details is the seal's cases (`test/dsh.inner-seal.test.js`).
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { createInnerMonitor } from '../dsh/src/inner-monitor.js';
import { innerQuote } from '../lib/inner-seal/quote.js';
import { READ_OVERLAP_SHARE } from '../lib/constants.js';
import { callIdOf } from '../lib/harness/dsh/transcript-observation.js';
import { lookupOf, recordOf, unprinted } from './helpers/attribution-records.js';

// The policy the quotes below are priced under, the one each page then names.
const PRESET = 'E2';
import { parentMetaParts, quoteFactsOf } from '../dsh/src/client/monitor-model.js';
import { exportSession } from '../dsh/src/client/monitor-export.js';
import { listWireOf } from '../lib/compaction-wire.js';
import { INNER_ATTEMPT_RECORD_TYPE, INNER_CALL_RECORD_TYPE, INNER_END_RECORD_TYPE } from '../dsh/src/inner-seal.js';
import {
  heldInContext, innerMonitorProjection, rowsOf, createMonitorAccess, PREVIEW_SOURCE_CHARS,
} from '../dsh/src/inner-monitor-read.js';
import {
  assistantMessage, attempt, compactCheckpoint, compactionPrune, header as sessionHeader, innerAttempt, innerCall, innerEnd, innerSealCarrier, loadFollowUp, loadPayload, loadReads, prunedResult, readBlockRecord, readOverlapRecord, readResult, requestHeader, toolCall, toolResult,
  userMessage,
} from './helpers/dsh-events.js';
import {
  PRUNED_FILE, REPO, fileRead, opening, prunedCarrier, stepOf,
} from './helpers/dsh-settlement.js';
import { newSession } from './helpers/dsh-mode-kit.js';

const CHECKOUT = process.env.SW_DSH_CHECKOUT;
const LIBS = {
  session: 'packages/core/session-store/lib/index.js',
  llm: 'packages/llm/llm/lib/index.js',
};
const skip = !CHECKOUT ? 'SW_DSH_CHECKOUT is unset'
  : Object.values(LIBS).find(path => !existsSync(join(CHECKOUT, path)))?.replace(/^/, 'SW_DSH_CHECKOUT names no ') ?? false;

const [sessionPackage, llmPackage] = skip ? [] : await Promise.all(Object.values(LIBS).map(path => import(pathToFileURL(join(CHECKOUT, path)).href)));

// The values the read side takes of DSH: the record reader of `dsh-session` and the stream readers of `dsh-llm`, as `innerKit` supplies them.
const kit = skip ? null : {
  pluginRecordOf: sessionPackage.pluginRecordOf,
  assembleAssistantStream: llmPackage.assembleAssistantStream,
  lastAssistantStreamChunk: llmPackage.lastAssistantStreamChunk,
};
const projection = skip ? null : innerMonitorProjection(kit);

// The state the registry's fold reaches over `events`: `init`, then `apply` per event.
const fold = (events, header) => events.reduce((state, event) => projection.apply(state, event), projection.init(header));
const rowsFor = (events, live = []) => rowsOf(fold(events), live, kit);

// The compact stream the real accumulator keeps of `chunks`, a tick apart.
function streamOf(chunks) {
  const accumulator = new llmPackage.AssistantStreamAccumulator();
  chunks.forEach((chunk, tick) => accumulator.push({ time: 1_700_000_000_000 + tick, chunk }));
  return accumulator.snapshot();
}

const textChunks = text => [
  { type: 'block-start', index: 0, blockType: 'text' },
  { type: 'text-delta', index: 0, text },
  { type: 'block-end', index: 0, block: { type: 'text', text } },
];
const USAGE_CHUNK = { type: 'usage', usage: { inputTokens: 120, outputTokens: 30, totalTokens: 950, cacheReadTokens: 800 } };
const USAGE = { input: 120, output: 30, cacheRead: 800, cacheWrite: 0 };
const STOP = { type: 'finish', reason: { kind: 'stop' } };
// A summary response that ran to its stop: the text, then the usage and the finish.
const answer = text => streamOf([...textChunks(text), USAGE_CHUNK, STOP]);

const PROMPT = 'Write concise continuity notes for the listed parts of this ongoing task.';
const SUMMARIES = '{"1":"one","2":"two","3":"three"}';
const CALL_ENDED_AT = 1_700_000_100_000;

const slotsOf = count => Array.from({ length: count }, (_, index) => ({ seqs: [index], text: `summary ${index + 1}` }));

// The facts of one seal as the seal writes them, the events it summarizes first: the start, the call that names it, the prune and the carrier that cites the call.
function sealOf({ tail = PROMPT, stream = answer(SUMMARIES), slots = 3, quote } = {}) {
  const source = [userMessage({ text: 'please work' }), assistantMessage({ text: 'reply 1' }), assistantMessage({ text: 'reply 2' })];
  const range = source.map(event => event.seq);
  const start = innerAttempt({ range, tail, quote });
  const call = innerCall({ range, tail, stream, endedAt: CALL_ENDED_AT, attempt: start.seq });
  const prune = compactionPrune(source[0]);
  const carrier = innerSealCarrier({ sourceEventSeqs: [call.seq, prune.seq, ...range], slots: slotsOf(slots) });
  return { source, range, start, call, prune, carrier };
}

// Quotes as the seal records them, the `innerQuote` snapshots of a quote left of its reference, one right of it, and one whose trigger is the retired `hard`, which is no quote the monitor reads.
const QUOTE_FIELDS = { lA: 40000, bEst: 120, cEst: 2400, sEst: 37480, cRatio: 30, fee: 5000, kappa: 1.1 };
const QUOTES = {
  inside: { n: 8, ...QUOTE_FIELDS, nRef: 15, N: 21.96, jRef: 28.87, q: 1.04, arm: 'left', trigger: 'quote' },
  beyond: { n: 20, ...QUOTE_FIELDS, nRef: 1, N: 2.16, jRef: 10.1, q: 2.19, arm: 'right', trigger: 'quote' },
  hard: { n: 24, ...QUOTE_FIELDS, cRatio: null, nRef: null, N: null, jRef: null, q: null, arm: null, trigger: 'hard' },
};

test('the quote an attempt record keeps folds with it: the row carries the deviation q and the kappa the snapshot holds, a value the quote has none of null, while an attempt recorded without a quote has none and is not reconstructed', { skip }, () => {
  const rowOf = (quote, { failed = false } = {}) => {
    const { source, start, call, prune, carrier } = sealOf({ quote });
    return rowsFor(failed ? [...source, start, innerEnd({ attempt: start.seq, outcome: 'failed', reason: 'refused' })] : [...source, start, call, prune, carrier])[0];
  };
  assert.deepEqual(rowOf(QUOTES.inside).trigger, { q: 1.04, kappa: 1.1 });
  assert.deepEqual([QUOTES.inside, QUOTES.beyond, undefined].map(quote => rowOf(quote).stepN), [8, 20, null], 'the step count is the quote\'s n, and none for an attempt recorded without a quote');
  assert.deepEqual([QUOTES.inside, QUOTES.beyond, undefined].map(quote => rowOf(quote).cRatio), [30, 30, null], 'the price ratio is the quote\'s own, none where there is no quote');
  assert.deepEqual(rowOf(QUOTES.beyond).trigger, { q: 2.19, kappa: 1.1 }, 'a q at or above kappa is carried as it is');
  const hard = rowOf(QUOTES.hard, { failed: true });
  assert.deepEqual([hard.trigger, hard.stepN, hard.cRatio], [null, null, null], 'a quote with trigger `hard` reads as no quote');
  assert.equal(hard.status, 'failed', 'the quote leaves the status as the facts give it');
  assert.deepEqual(rowOf(undefined).trigger, null, 'an attempt recorded before the quote');
});

// What the producer's quote becomes down the read chain: the quote `innerQuote` prices is recorded, folded, read as a row, worded by the model the page and the Markdown export share, and listed with its kappa and preset.
test('a quote the producer prices reaches the read side with the kappa and the preset it was priced under: the row carries its q and kappa, the shared model words them, the export lists them and the page\'s facts show that kappa and preset', { skip }, async () => {
  const t = (key, params) => (params === undefined ? key : `${key}(${Object.entries(params).map(([name, value]) => `${name}=${value}`).join(',')})`);
  const estimateOf = (n, lA) => ({ n, lA, bEst: 0, cEst: 200 * n, sEst: lA - 200 * n });
  const quotes = {
    // q is above the retired fixed 1.1 and under the kappa this quote was compared with.
    underKappa: innerQuote({ n: 8, estimate: estimateOf(8, 18000), cRatio: 40, preset: PRESET }),
    rightAbove: innerQuote({ n: 8, estimate: estimateOf(8, 200_000), cRatio: 30, preset: PRESET }),
    lowRatio: innerQuote({ n: 8, estimate: estimateOf(8, 300_000), cRatio: 12.5, preset: PRESET }),
    late: innerQuote({ n: 30, estimate: estimateOf(30, 1_000_000), cRatio: 30, preset: PRESET }),
  };
  const read = quote => {
    const { source, start, call, prune, carrier } = sealOf({ quote });
    const events = [...source, start, call, prune, carrier];
    return { row: rowsFor(events)[0], recorded: fold(events).attempts[0].quote };
  };
  const rows = Object.fromEntries(Object.entries(quotes).map(([name, quote]) => [name, read(quote)]));
  for (const [name, quote] of Object.entries(quotes)) {
    assert.equal(quote.trigger, 'quote', name);
    assert.deepEqual(rows[name].recorded, quote, `${name}: the snapshot is kept as the producer made it`);
  }
  for (const [name, quote] of Object.entries(quotes)) assert.deepEqual(rows[name].row.trigger, { q: quote.q, kappa: quote.kappa }, name);
  assert.ok(Number.isFinite(quotes.underKappa.q) && Number.isFinite(quotes.underKappa.kappa), 'the values are numbers the producer priced');

  const parts = name => parentMetaParts(rows[name].row, 9_999, t);
  assert.deepEqual(['underKappa', 'rightAbove', 'late'].map(name => parts(name)[2].text), ['monitor.meta.estimate(q=1.14)', 'monitor.meta.estimate(q=1.36)', 'monitor.meta.estimate(q=4.92)']);
  assert.deepEqual(['underKappa', 'lowRatio'].map(name => parts(name)[2].title), ['monitor.meta.estimate.kappa.title(kappa=1.15)', 'monitor.meta.estimate.kappa.title(kappa=0.95)']);
  assert.deepEqual(['underKappa', 'rightAbove', 'lowRatio', 'late'].map(name => parts(name)[2].attention), [undefined, undefined, undefined, undefined], 'no deviation is a warning');
  const factOf = (name, key) => quoteFactsOf(rows[name].recorded, t).find(([term]) => term === key)[1];
  assert.deepEqual(['underKappa', 'rightAbove', 'lowRatio'].map(name => factOf(name, 'monitor.quote.kappa')), ['1.146', '1.099', '0.952']);
  assert.deepEqual(['underKappa', 'rightAbove', 'lowRatio', 'late'].map(name => factOf(name, 'monitor.quote.preset')), Array(4).fill(`monitor.quote.preset.${PRESET}`), 'the preset the producer recorded reaches the page');

  const attempts = [rows.underKappa.row, rows.rightAbove.row].map((row, index) => ({ ...row, id: index + 1 }));
  const exported = await exportSession({ reader: { rows: async () => ({ attempts, handoffs: [], ...listWireOf(attempts, []) }) }, t, now: 9_999 });
  const [first, second] = exported.trim().split('\n');
  assert.ok(first.includes('monitor.meta.estimate(q=1.14)'), first);
  assert.ok(second.includes('monitor.meta.estimate(q=1.36)'), second);
});

// The entry the registry keeps of an attempt in flight, as `monitor.live` answers it: `stream()` is the accumulator's snapshot as it stands.
const entryOf = (start, { phase = 'generating', endedAt = null, stream = [] } = {}) => ({
  attempt: start.seq, phase, endedAt, request: start.data.request, tools: undefined, stream: () => stream,
});

test('an end record that only summarized decides a summarized status with the call it came after kept as it finished, no carrier and no context change, and the state it folds to is one the schema accepts', { skip }, () => {
  const { source, start, call } = sealOf({ stream: answer(SUMMARIES) });
  const end = innerEnd({ attempt: start.seq, outcome: 'summarized', reason: '', slots: [{ seqs: [1], text: 'a note' }], verbatimSeqs: [] });
  const events = [...source, start, call, end];

  const [row] = rowsFor(events);

  assert.equal(row?.status, 'summarized');
  assert.equal(row?.endedAt, end.time);
  assert.equal(row?.revision, end.seq);
  assert.equal(row?.slots, null, 'a summary has no carrier');
  assert.equal(row?.reason, null, 'an end record with an empty reason records none');
  assert.equal(row?.contextChange, null);
  assert.deepEqual(row?.call, { state: 'received', endedAt: CALL_ENDED_AT, finish: 'stop', thrown: null, input: PROMPT, output: SUMMARIES, outputDisplay: 'one\ntwo\nthree', usage: USAGE });
  const folded = fold(events);
  assert.deepEqual(projection.stateSchema.parse(JSON.parse(JSON.stringify(folded))), folded);
});

test('the status is the first that holds of the carrier, the end record, a live entry, else unknown: an end beats a registry that still lists the attempt, and a carrier beats both', { skip }, () => {
  const { source, start, call, prune, carrier } = sealOf();
  const end = innerEnd({ attempt: start.seq, reason: 'the log was cut' });
  const generating = entryOf(start);
  const validating = entryOf(start, { phase: 'validating', endedAt: CALL_ENDED_AT });
  const statusOf = (events, live) => rowsFor([...source, ...events], live)[0]?.status;

  assert.equal(statusOf([start], []), 'unknown');
  assert.equal(statusOf([start], [generating]), 'generating');
  assert.equal(statusOf([start, call], [validating]), 'validating');
  assert.equal(statusOf([start, call, end], [validating]), 'failed', 'an end beats a live entry');
  assert.equal(statusOf([start, call, prune, carrier], [validating]), 'committed', 'a carrier beats a live entry');
  assert.equal(statusOf([start, call, end, prune, carrier], []), 'committed', 'a carrier beats an end');
  const [both] = rowsFor([...source, start, call, end, prune, carrier]);
  assert.equal(both?.reason, null, 'the end\'s reason is not the committed row\'s');
  assert.equal(both?.endedAt, carrier.time, 'the carrier is the terminal fact');
});

const BLOCK_START = { type: 'block-start', index: 0, blockType: 'text' };
const delta = text => ({ type: 'text-delta', index: 0, text });

test('a recorded call is read as recorded whatever a live entry streams, and a live entry of an attempt the log does not hold makes no row', { skip }, () => {
  const { source, start, call } = sealOf();
  const live = entryOf(start, { phase: 'validating', endedAt: CALL_ENDED_AT + 5, stream: streamOf([BLOCK_START, delta('streaming')]) });

  const [row] = rowsFor([...source, start, call], [live]);

  assert.deepEqual(row?.call, { state: 'received', endedAt: CALL_ENDED_AT, finish: 'stop', thrown: null, input: PROMPT, output: SUMMARIES, outputDisplay: 'one\ntwo\nthree', usage: USAGE });
  assert.deepEqual(rowsFor([...source], [live]), []);
});

test('a response that does not assemble has no text but keeps its finish and usage, recorded or live', { skip }, () => {
  // An image block that never closed: the assembler of DSH refuses it.
  const unclosed = streamOf([{ type: 'block-start', index: 0, blockType: 'image' }, USAGE_CHUNK, STOP]);
  const { source, start, call } = sealOf({ stream: unclosed });

  const [recorded] = rowsFor([...source, start, call]);
  const [live] = rowsFor([...source, start], [entryOf(start, { phase: 'validating', endedAt: CALL_ENDED_AT, stream: unclosed })]);

  for (const row of [recorded, live]) {
    assert.deepEqual(row?.call, { state: 'received', endedAt: CALL_ENDED_AT, finish: 'stop', thrown: null, input: PROMPT, output: null, outputDisplay: null, usage: USAGE });
  }
});

function dispatchedStep(calls, { step = 1, text } = {}) {
  return [assistantMessage({ toolCalls: calls, step, text }), ...calls.map(({ id, ...args }) => toolCall({ ...args, callId: id, step }))];
}

const eventsOfSeal = ({ source, start, call, prune, carrier }) => [...source, start, call, prune, carrier];

function sealSteps(...steps) {
  const slots = steps.map(source => ({ seqs: source.filter(event => event.type !== 'tool/call').map(event => event.seq), text: 'step summary' }));
  const range = slots.flatMap(slot => slot.seqs);
  const start = innerAttempt({ range });
  const call = innerCall({ range, attempt: start.seq });
  const prune = compactionPrune(steps[0][0]);
  return [start, call, prune, innerSealCarrier({ sourceEventSeqs: [call.seq, prune.seq, ...range], slots })];
}

// ── A call whose Attribution Record attributes it mostly pruned lines ─────────────────────────────────────────
// A seal wrote `OVERLAP_WRITTEN` of `PRUNED_FILE` and pruned `OVERLAP_PRUNED` of it, so each line a later call's record attributes to the file is pruned, carried or in no carrier's account. The monitor warns of a call of any tool whose lines are mostly pruned and one of them has no state or the call sent lines of a file; the recall judge's verdict on the call is not read.

const OVERLAP_SESSION = 's-read-overlap';
const OVERLAP_PRUNED = Array.from({ length: 25 }, (_, at) => [100 + at, `pruned line ${at}`]);
const OVERLAP_WRITTEN = Array.from({ length: 20 }, (_, at) => [200 + at, `written line ${at}`]);
const OVERLAP_CARRIER = prunedCarrier({ files: [{ path: PRUNED_FILE, tier: 'S', lines: OVERLAP_PRUNED }], write: OVERLAP_WRITTEN });
// The Attribution Records of the calls built below by their `toolUseId`, what the store the monitor reads holds. A step number is used once, so no two tests name one call.
const overlapRecords = {};
const overlapProjection = skip ? null : innerMonitorProjection(kit, { attributionOf: () => lookupOf(overlapRecords) });
const foldOverlap = events => events.reduce((state, event) => overlapProjection.apply(state, event), overlapProjection.init(sessionHeader({ id: OVERLAP_SESSION, cwd: REPO })));

// The window of a read of `PRUNED_FILE` that returns that many lines in each state, each line once.
const windowOf = ({ pruned = 0, carried = 0, none = 0 }) => [
  ...OVERLAP_PRUNED.slice(0, pruned), ...OVERLAP_WRITTEN.slice(0, carried), ...Array.from({ length: none }, (_, at) => [300 + at, `unnamed line ${at}`]),
];

let overlapStep = 1;
// One step of turn 2 whose one call, a native `read` of `PRUNED_FILE` unless `name` or `call(callId)` says otherwise, is answered by `answerFor({ id, turn, step })`, the window `lines` as DSH answers a read unless given, and holds the Attribution Record `record` (by default the lines `lines` of `PRUNED_FILE`; none where it is null), under the id of the call and of each of `also`. `guard` puts the guard's overlap record of the call between its dispatch and its answer, `block` its block record. `sealed` is what a seal summarizes of the step: the request, the dispatch and the answers.
function overlapRead(lines, {
  guard = false, block = false, name = 'read', call, answerFor, record = recordOf({ read: [{ path: PRUNED_FILE, lines }] }), also = [],
} = {}) {
  overlapStep += 1;
  const [turn, step, callId] = [2, overlapStep, `read-${overlapStep}`];
  const answer = answerFor ?? (({ id }) => readResult({ callId: id, turn, step, path: PRUNED_FILE, lines }));
  const built = stepOf({ turn, step, calls: [call?.(callId) ?? { ...fileRead(callId, PRUNED_FILE), name }], answerOf: ({ id }) => answer({ id, turn, step }) });
  const [dispatched] = built.dispatched;
  if (record !== null) for (const id of [callId, ...also]) overlapRecords[callIdOf(turn, step, id)] = record;
  const marks = [...(guard ? [readOverlapRecord({ callId, turn, step })] : []), ...(block ? [readBlockRecord({ callId, turn, step })] : [])];
  return {
    callId, toolUseId: callIdOf(turn, step, callId), request: built.request, dispatched, answers: built.answers,
    events: [built.start, built.request, dispatched, ...marks, ...built.answers, built.end],
    sealed: [built.request, dispatched, ...built.answers],
  };
}

// The seal that wrote and pruned the lines above, the steps `reads` and the seal that sums them up, whose slots are the steps.
const overlapLog = (...reads) => [...opening({ carrier: OVERLAP_CARRIER }).events, ...reads.flatMap(read => read.events), ...sealSteps(...reads.map(read => read.sealed))];

function overlapAccess(events) {
  const held = { id: OVERLAP_SESSION };
  return createMonitorAccess({
    sessionOf: id => (id === held.id ? held : undefined),
    readMonitor: () => foldOverlap(events),
    live: () => [],
    kit,
    readSession: async sessionId => ({ session: { id: sessionId }, inheritedEventCount: 0, events: structuredClone(events) }),
    readStored: async () => undefined,
    nextTaskOf: () => null,
  });
}

// The warnings and dispatches the seal of the steps keeps, the second seal of `overlapLog`.
const sealedWarnings = events => foldOverlap(events).attempts[1].slotWarnings;
const sealedDispatches = events => foldOverlap(events).attempts[1].slotDispatches;

test('a call whose record attributes it mostly lines that seal pruned, some in no carrier\'s account, warns the slot that seals it, at the share exactly and above it, on the list, its parent row and the card of the call', { skip }, async () => {
  const exact = overlapRead(windowOf({ pruned: 9, none: 1 }));
  const above = overlapRead(windowOf({ pruned: 19, none: 1 }));
  const log = overlapLog(exact, above);
  const warnings = { [exact.request.seq]: ['read-overlap'], [above.request.seq]: ['read-overlap'] };

  const folded = foldOverlap(log);
  assert.deepEqual(folded.attempts[1].slotWarnings, warnings);
  assert.deepEqual(folded.attempts[1].slotDispatches, {
    [exact.request.seq]: [{ kind: 'read-overlap', seq: exact.dispatched.seq }],
    [above.request.seq]: [{ kind: 'read-overlap', seq: above.dispatched.seq }],
  });
  assert.equal(folded.attempts[0].slotWarnings, undefined, 'the seal that pruned the lines holds no such read');
  assert.deepEqual(overlapProjection.stateSchema.parse(structuredClone(folded)), folded);

  const access = overlapAccess(log);
  const { attempts } = await access.rows(OVERLAP_SESSION);
  assert.deepEqual(attempts.map(row => row.slotWarnings), [undefined, warnings]);
  const t = (key, params) => (params === undefined ? key : `${key}(${Object.entries(params).map(([name, value]) => `${name}=${value}`).join(',')})`);
  assert.equal(parentMetaParts(attempts[1], 9_999, t).find(({ part }) => part === 'step').badge.text, '2', 'the parent row counts both slots');
  const detail = await access.slot(OVERLAP_SESSION, attempts[1].id, exact.request.seq);
  assert.deepEqual(kindsOf(detail), [['read-overlap']], 'on the card of its call');
  assert.deepEqual(detail.tools.warnings, [], 'every occurrence is placed on a card');
});

test('the warning selects on the lines the record attributes: pruned lines at the share with a line of no state warn, so do ones at the share with a write beside them, and ones whose every line has a state, lines under the share and a file no seal pruned do not, the share taken over every attributed line of the call across its files', { skip }, () => {
  const returned = 20;
  const atShare = Math.round(returned * READ_OVERLAP_SHARE);
  const sent = { write: [{ path: `${REPO}/b.js`, lines: ['sent line'] }] };
  const warns = (lines, { sides = {}, ...options } = {}) => {
    const read = overlapRead(lines, { ...options, record: recordOf({ read: [{ path: PRUNED_FILE, lines }], ...sides }) });
    return sealedWarnings(overlapLog(read))?.[read.request.seq]?.includes('read-overlap') ?? false;
  };

  assert.equal(warns(windowOf({ pruned: atShare, none: returned - atShare })), true, 'the share, with a line of no state');
  assert.equal(warns(windowOf({ pruned: atShare, carried: returned - atShare }), { sides: sent }), true, 'the share, every line with a state, and the call sent lines of a file');
  assert.equal(warns(windowOf({ pruned: atShare, carried: returned - atShare })), false, 'the share, every line with a state, which is a recall the warning leaves to the judge');
  assert.equal(warns(windowOf({ pruned: returned })), false, 'every line pruned');
  assert.equal(warns(windowOf({ pruned: atShare - 1, none: returned - atShare + 1 })), false, 'under the share, with a line of no state');
  assert.equal(warns(windowOf({ pruned: atShare - 1, carried: returned - atShare + 1 }), { sides: sent }), false, 'under the share, with a write');
  assert.equal(warns(windowOf({ carried: 5, none: 15 })), false, 'no line pruned');

  // The share is over every line the record attributes to the call, across its files, a line with no fingerprint among them.
  const spread = (...others) => {
    const lines = windowOf({ pruned: atShare, none: returned - atShare });
    const read = overlapRead(lines, { record: recordOf({ read: [{ path: PRUNED_FILE, lines }, ...others] }) });
    const log = overlapLog(read);
    return { warned: sealedWarnings(log)?.[read.request.seq]?.includes('read-overlap') ?? false, pruned: foldOverlap(log).attempts[0].carrier.pruned };
  };
  const beside = spread();
  const widened = spread({ path: `${REPO}/b.js`, lines: [unprinted('no fingerprint')] });
  assert.equal(beside.warned, true, 'the share of the first file alone, over the lines of its own');
  assert.equal(widened.warned, false, 'one more attributed line of a second file, with no fingerprint, brings the share under');
  assert.deepEqual(widened.pruned, beside.pruned, 'the lines counted as read back are the same');
});

test('a call of any tool warns, as the read of a file does: a shell command, a search and an event read of this session whose record attributes mostly pruned lines', { skip }, () => {
  const asked = {
    shell: callId => ({ id: callId, name: 'bash', arguments: JSON.stringify({ command: 'sed -n 1,30p a.js' }) }),
    search: callId => ({ id: callId, name: 'grep', arguments: JSON.stringify({ pattern: 'line', path: PRUNED_FILE }) }),
    'an event read of this session': callId => recallOf(callId, 0),
  };
  for (const [why, call] of Object.entries(asked)) {
    const read = overlapRead(windowOf({ pruned: 9, none: 1 }), {
      call, answerFor: ({ id, turn, step }) => toolResult({ callId: id, turn, step, text: 'printed' }),
    });
    assert.deepEqual(sealedWarnings(overlapLog(read)), { [read.request.seq]: ['read-overlap'] }, why);
  }
});

test('a read that counts no new line toward the read back still warns, each time it is made', { skip }, () => {
  const lines = windowOf({ pruned: 9, none: 1 });
  const [first, again] = [overlapRead(lines), overlapRead(lines)];

  assert.deepEqual(sealedWarnings(overlapLog(first, again)), { [first.request.seq]: ['read-overlap'], [again.request.seq]: ['read-overlap'] });
  assert.deepEqual(foldOverlap(overlapLog(first, again)).attempts[0].carrier.pruned, { rows: 25, read: 9 }, 'the second read counted nothing');
});

test('a call the guard recorded and the monitor derives as well is one dispatch, and one the guard recorded whose lines fail the monitor\'s selection keeps the guard\'s warning', { skip }, () => {
  const both = overlapRead(windowOf({ pruned: 9, none: 1 }), { guard: true });
  const recall = overlapRead(windowOf({ pruned: 9, carried: 1 }), { guard: true });
  const shallow = overlapRead(windowOf({ pruned: 4, none: 6 }), { guard: true });

  assert.deepEqual(sealedDispatches(overlapLog(both, recall, shallow)), {
    [both.request.seq]: [{ kind: 'read-overlap', seq: both.dispatched.seq }],
    [recall.request.seq]: [{ kind: 'read-overlap', seq: recall.dispatched.seq }],
    [shallow.request.seq]: [{ kind: 'read-overlap', seq: shallow.dispatched.seq }],
  });
  assert.deepEqual(sealedWarnings(overlapLog(both, recall, shallow)), {
    [both.request.seq]: ['read-overlap'], [recall.request.seq]: ['read-overlap'], [shallow.request.seq]: ['read-overlap'],
  });
});

// A seal with one slot for each of its sources, each headed at its source's seq as a real seal's slots are, the sources at `userAt` holding the user's own text whole: the slots whose first seq `verbatimSeqs` names.
function sealHeadedAt(userAt = [0], seal = sealOf()) {
  seal.carrier.data.source.slots = seal.source.map(({ seq }, at) => ({ seqs: [seq], text: `summary ${at + 1}` }));
  seal.carrier.data.source.verbatimSeqs = userAt.map(at => seal.source[at].seq);
  return seal;
}

test('an event is held in context as a carrier, a handoff payload, the load’s read message and follow-up or user text a carrier of the open epoch holds whole, and not as a summarized source or anything of an earlier epoch', { skip }, () => {
  const oldHandoff = loadPayload();
  const oldReads = loadReads();
  const oldFollowUp = loadFollowUp();
  const old = sealHeadedAt();
  const checkpoint = compactCheckpoint({ startSeq: oldHandoff.seq, endSeq: old.carrier.seq });
  const handoff = loadPayload();
  const reads = loadReads();
  const followUp = loadFollowUp();
  const current = sealHeadedAt();
  const later = sealHeadedAt([1]);
  const state = fold([oldHandoff, oldReads, oldFollowUp, ...eventsOfSeal(old), checkpoint, handoff, reads, followUp, ...eventsOfSeal(current), ...eventsOfSeal(later)]);

  for (const [why, seq, held] of [
    ['the open epoch’s carrier', current.carrier.seq, true],
    ['the open epoch’s handoff payload', handoff.seq, true],
    ['the open epoch’s load read message', reads.seq, true],
    ['the open epoch’s load follow-up', followUp.seq, true],
    ['user text the open epoch’s carrier holds', current.source[0].seq, true],
    ['user text a later carrier of the open epoch holds, the earlier carrier’s staying held', later.source[1].seq, true],
    ['a source the carrier summarizes', current.source[1].seq, false],
    ['a source of the later carrier no slot holds whole', later.source[0].seq, false],
    ['an earlier epoch’s carrier', old.carrier.seq, false],
    ['an earlier epoch’s handoff payload', oldHandoff.seq, false],
    ['an earlier epoch’s load read message', oldReads.seq, false],
    ['an earlier epoch’s load follow-up', oldFollowUp.seq, false],
    ['user text of an earlier epoch', old.source[0].seq, false],
  ]) assert.equal(heldInContext(state, seq), held, why);
});

test('the result of a question a carrier names in `verbatimSeqs` is no user slot, so it is not held in context, while a read of it still warns the slot that seals the call as verbatim recall', { skip }, async () => {
  const first = sealOf();
  const [ask, asked, result] = first.source;
  first.carrier.data.source.slots = [{ seqs: [ask.seq], text: 'user: please work' }, { seqs: [asked.seq, result.seq], text: 'asked' }];
  first.carrier.data.source.verbatimSeqs = [ask.seq, result.seq];
  const recall = { id: 'result', name: 'sw_event_read', arguments: JSON.stringify({ seq: result.seq }) };
  const step = dispatchedStep([recall], { step: 2 });
  const log = [...eventsOfSeal(first), ...step, ...sealSteps(step)];

  const state = fold(log);
  assert.deepEqual(state.verbatimSeqs, [ask.seq, result.seq]);
  assert.deepEqual(state.userSeqs, [ask.seq]);
  assert.equal(heldInContext(state, ask.seq), true, 'the user’s own text');
  assert.equal(heldInContext(state, result.seq), false, 'the result of the question');
  assert.equal(heldInContext(state, asked.seq), false, 'the model’s message that asked');
  const { access, id } = detailsOver(log);
  assert.deepEqual((await access.rows(id)).attempts.map(row => row.slotWarnings), [undefined, { [step[0].seq]: ['verbatim-recall'] }]);
});

// ── The warning on the first request after a seal that reads state ──────────────────────────────────────────

// The warnings the second seal keeps of the first request after the first, which asks `calls` (`{ name, arguments }`).
function stateWarnings(...calls) {
  const first = eventsOfSeal(sealOf());
  const step = dispatchedStep(calls.map((call, at) => ({ id: `state-${at}`, ...call })), { step: 2 });
  const second = sealSteps(step);
  return fold([...first, ...step, ...second]).attempts[1].slotWarnings?.[step[0].seq];
}
const shell = command => ({ name: 'bash', arguments: JSON.stringify({ command }) });

test('a shell call of the wide git shape warns the first request after a seal as a state check alone and as a state check among other calls (S2)', { skip }, () => {
  const wide = shell('cd x && git -C y log -5 --oneline');
  assert.deepEqual(stateWarnings(wide), ['state-check']);
  assert.deepEqual(stateWarnings(wide, { name: 'read', arguments: '{}' }), ['state-mixed']);
});

test('an explicit write shape of git config is no state warning (S2)', { skip }, () => {
  assert.equal(stateWarnings(shell('git config set -- user.name --list')), undefined);
});

test('a native state read and write keep their warnings, a listing of descendants among the reads (S2)', { skip }, () => {
  const tool = (name, input) => ({ name, arguments: JSON.stringify(input) });
  assert.deepEqual(stateWarnings(tool('working_directory', {})), ['state-check']);
  assert.deepEqual(stateWarnings(tool('list_agents', { scope: 'descendants' })), ['state-check']);
  assert.deepEqual(stateWarnings(tool('working_directory', { cd: '/repo' })), ['state-write']);
  assert.deepEqual(stateWarnings(tool('todo_write', { todos: [] })), ['state-write']);
});

test('the persisted projection stateVersion is bumped past the one that held the narrow git identification (S2)', { skip }, () => {
  assert.ok(projection.stateVersion > 26);
});

// ── The main calls around a committed seal ───────────────────────────────────────────────────────────────

// Attempts of every kind in one log: sealed, failed after a call, cancelled with no call, a call that names no attempt, and one still waiting for a terminal fact.
function mixedLog() {
  const sealed = sealOf();
  const failed = sealOf({ stream: answer('not a summary') });
  const cancelled = sealOf();
  const old = sealOf();
  const oldCall = innerCall({ range: old.range, tail: 'an older prompt', stream: answer(SUMMARIES) });
  const oldCarrier = innerSealCarrier({ sourceEventSeqs: [oldCall.seq, old.prune.seq, ...old.range], slots: slotsOf(2) });
  const waiting = sealOf();
  return [
    ...sealed.source, sealed.start, sealed.call, sealed.prune, sealed.carrier,
    ...failed.source, failed.start, failed.call, innerEnd({ attempt: failed.start.seq, reason: 'the summary text is not a JSON object' }),
    ...cancelled.source, cancelled.start, innerEnd({ attempt: cancelled.start.seq, outcome: 'cancelled', reason: 'user' }),
    ...old.source, oldCall, old.prune, oldCarrier,
    ...waiting.source, waiting.start, waiting.call,
  ];
}

test('the state is plain JSON the schema accepts: a state persisted after any prefix of the log and folded on with the rest reaches the state of folding the log whole', { skip }, () => {
  const events = mixedLog();
  const whole = fold(events);
  assert.equal(whole.attempts.length, 4);

  for (let cut = 0; cut <= events.length; cut += 1) {
    const persisted = JSON.parse(JSON.stringify(fold(events.slice(0, cut))));
    const resumed = events.slice(cut).reduce((state, event) => projection.apply(state, event), projection.stateSchema.parse(persisted));
    assert.deepEqual(resumed, whole, `persisted after ${cut} events`);
  }
});

// ── The access the channel reads the rows through ─────────────────────────────────────────────────────────

const TAIL_MESSAGE = { role: 'user', content: [{ type: 'text', text: PROMPT }] };

// What `dispatch` is handed for a request of `sessionId` whose stream reads as `stream()`.
const requestFor = (sessionId, stream) => ({
  options: { provider: 'deepseek', model: 'deepseek-v4-pro', purpose: 'inner-compaction', sessionId, messages: [TAIL_MESSAGE] },
  input: { throughSeq: 7, headerSeq: null, tail: TAIL_MESSAGE },
  stream,
});

// The access over the instances the host holds, reading the projection as the registry's handle folds it over a session's log, and a real registry of attempts in flight that appends through DSH's own record function; `reads` keeps the id of each session whose projection was read.
function accessOver(...instances) {
  const reads = [];
  const monitor = createInnerMonitor({ appendPluginRecord: sessionPackage.appendPluginRecord, publish: () => {} });
  const access = createMonitorAccess({
    sessionOf: id => instances.find(session => session.id === id),
    readMonitor: (session) => {
      reads.push(session.id);
      return session.snapshotEvents().reduce((state, event) => projection.apply(state, event), projection.init());
    },
    live: sessionId => monitor.live(sessionId),
    kit,
    readSession: async () => { throw new Error('the rows read no log'); },
    readStored: async () => undefined,
  });
  return { access, monitor, reads };
}

test('the rule an attempt record names is read by nothing in the fold: the records the monitor writes for a request dispatched with a rule and for one without, each ended failed, fold to one state and one row', { skip }, () => {
  const logOf = (pruneRule) => {
    const session = newSession('s-rule');
    const monitor = createInnerMonitor({ appendPluginRecord: sessionPackage.appendPluginRecord, publish: () => {} });
    const attempt = monitor.begin(session, { range: [5, 6, 7], quote: QUOTES.inside, pruneRule });
    attempt.dispatch(requestFor(session.id, () => answer(SUMMARIES)));
    attempt.failed(new Error('refused'), { cancelled: false, cancelReason: undefined });
    return session.snapshotEvents();
  };
  const named = logOf('mechanical');
  // Each log stamps its own times; the unnamed one is read at the named one's.
  const unnamed = logOf(undefined).map((event, at) => ({ ...event, time: named[at].time }));

  assert.equal(named.find(event => event.type === INNER_ATTEMPT_RECORD_TYPE).data.pruneRule, 'mechanical');
  assert.equal(Object.hasOwn(unnamed.find(event => event.type === INNER_ATTEMPT_RECORD_TYPE).data, 'pruneRule'), false);
  assert.equal(fold(named).attempts.length, 1, 'the fold takes the attempt up');
  assert.deepEqual(fold(unnamed), fold(named));
  assert.deepEqual(rowsFor(unnamed), rowsFor(named));
});

test('the rows merge the attempts the projection folded from the session\'s log with the attempts in flight in the registry: generating with the response so far, validating once the call ended, failed by its end record once the entry is gone', { skip }, async () => {
  const session = newSession('s-flight');
  const { access, monitor } = accessOver(session);
  let snapshot = streamOf([BLOCK_START, delta('{"1":"one",')]);
  const attempt = monitor.begin(session, { range: [5, 6, 7], quote: QUOTES.inside });

  attempt.dispatch(requestFor(session.id, () => snapshot));
  const started = session.snapshotEvents().at(-1);
  assert.equal(started.type, INNER_ATTEMPT_RECORD_TYPE);
  const row = {
    id: started.seq, revision: started.seq, status: 'generating', startedAt: started.time, endedAt: null,
    range: { first: 5, last: 7, count: 3 }, reason: null, slots: null,
    call: { state: 'generating', endedAt: null, finish: null, thrown: null, input: PROMPT, output: '{"1":"one",', outputDisplay: '{"1":"one",', usage: null },
    contextChange: null, trigger: { q: 1.04, kappa: 1.1 }, stepN: 8, cRatio: 30, epoch: 0, pruned: null,
  };
  assert.deepEqual(await access.rows(session.id), { attempts: [row], handoffs: [], scores: [], gates: [], walletAlerts: [], payback: {}, settlements: {} });

  snapshot = streamOf([BLOCK_START, delta('{"1":"one",'), delta('"2":"two"}')]);
  assert.deepEqual(await access.rows(session.id), { attempts: [{ ...row, call: { ...row.call, output: '{"1":"one","2":"two"}', outputDisplay: 'one\ntwo' } }], handoffs: [], scores: [], gates: [], walletAlerts: [], payback: {}, settlements: {} }, 'the stream moves the response and nothing else');

  snapshot = answer(SUMMARIES);
  attempt.responded({ endedAt: CALL_ENDED_AT });
  assert.deepEqual(await access.rows(session.id), {
    attempts: [{
      ...row, status: 'validating',
      call: { state: 'received', endedAt: CALL_ENDED_AT, finish: 'stop', thrown: null, input: PROMPT, output: SUMMARIES, outputDisplay: 'one\ntwo\nthree', usage: USAGE },
    }],
    handoffs: [],
    scores: [],
    gates: [],
    walletAlerts: [],
    payback: {},
    settlements: {},
  });

  attempt.failed(new Error('the summary text is not a JSON object of 3 strings keyed "1" to "3"'), { cancelled: false, cancelReason: undefined });
  const end = session.snapshotEvents().at(-1);
  assert.equal(end.type, INNER_END_RECORD_TYPE);
  assert.deepEqual(await access.rows(session.id), {
    attempts: [{
      ...row, revision: end.seq, status: 'failed', endedAt: end.time, reason: 'the summary text is not a JSON object of 3 strings keyed "1" to "3"',
      call: { state: 'absent', endedAt: null, finish: null, thrown: null, input: PROMPT, output: null, outputDisplay: null, usage: null },
    }],
    handoffs: [],
    scores: [],
    gates: [],
    walletAlerts: [],
    payback: {},
    settlements: {},
  });
});

test('a calibration row follows its live entry and end record, keeping legacy tier changes and position but not the whole baseline', { skip }, async () => {
  const session = newSession('s-score');
  const { access, monitor } = accessOver(session);
  const snapshot = answer('{"scores":{},"others":"N"}');
  const call = { purpose: 'bucket-score', selection: { provider: 'deepseek', model: 'deepseek-v4-pro' }, input: { tail: TAIL_MESSAGE }, stream: snapshot, endedAt: CALL_ENDED_AT };
  const calibration = monitor.begin(session, { score: { calls: 7 } });
  calibration.dispatch(requestFor(session.id, () => snapshot));
  const started = session.snapshotEvents().at(-1);
  assert.equal(started.type, INNER_ATTEMPT_RECORD_TYPE);

  const flight = (await access.rows(session.id)).scores;
  assert.deepEqual(flight.map(({ id, status, calls, epoch, change, endedAt }) => ({ id, status, calls, epoch, change, endedAt })), [{ id: started.seq, status: 'generating', calls: 7, epoch: 0, change: null, endedAt: null }]);
  assert.deepEqual((await access.rows(session.id)).attempts, [], 'and it is no attempt of a seal');
  const unknown = (await accessOver(session).access.rows(session.id)).scores;
  assert.deepEqual(unknown.map(({ status }) => status), ['unknown'], 'its start with no end and nothing in flight is unknown');

  calibration.responded({ endedAt: CALL_ENDED_AT });
  calibration.recordCall(call);
  const tiers = [{ key: '/repo/a.js', from: 'A', to: 'N' }];
  calibration.end({ outcome: 'applied', reason: '', change: { tiers, b: { before: 1000, after: 900 }, u: { before: 0, after: 0.25 } } });
  const end = session.snapshotEvents().at(-1);
  assert.equal(end.type, INNER_END_RECORD_TYPE);
  const [row] = (await access.rows(session.id)).scores;
  assert.deepEqual([row.status, row.reason, row.endedAt, row.revision], ['applied', null, end.time, end.seq]);
  assert.deepEqual(row.change, { tiers, resources: null, u: { before: 0, after: 0.25 } }, 'a legacy whole baseline is not a historical resource reading');
  assert.equal(row.call.state, 'received');
  const reading = createMonitorAccess({
    sessionOf: id => (id === session.id ? session : undefined),
    readMonitor: held => projection.stateSchema.parse(JSON.parse(JSON.stringify(fold(held.snapshotEvents())))),
    live: () => [],
    kit,
    readSession: async sessionId => ({ session: { id: sessionId }, inheritedEventCount: 0, events: structuredClone(session.snapshotEvents()) }),
    readStored: async () => undefined,
    nextTaskOf: () => null,
  });
  const detail = await reading.score(session.id, row.id);
  assert.deepEqual([detail.row.change, detail.ids.end, detail.response.blocks.map(block => block.text).join('')], [row.change, end.seq, '{"scores":{},"others":"N"}']);
});

test('the call of a caller with no row of its own leaves the rows as they were: its attempt, call and completed end are in the log and are no attempt of a seal and no calibration', { skip }, async () => {
  const session = newSession('s-third');
  const { access, monitor } = accessOver(session);
  const snapshot = answer('hello');
  const third = monitor.begin(session);
  third.dispatch(requestFor(session.id, () => snapshot));
  third.recordCall({ purpose: 'a-third-caller', selection: { provider: 'deepseek', model: 'deepseek-v4-pro' }, input: { tail: TAIL_MESSAGE }, stream: snapshot, endedAt: CALL_ENDED_AT });
  third.end({ outcome: 'completed', reason: '' });
  assert.deepEqual(session.snapshotEvents().slice(-3).map(event => event.type), [INNER_ATTEMPT_RECORD_TYPE, INNER_CALL_RECORD_TYPE, INNER_END_RECORD_TYPE]);
  assert.deepEqual(await access.rows(session.id), { attempts: [], handoffs: [], scores: [], gates: [], walletAlerts: [], payback: {}, settlements: {} });
});

test('a session\'s rows carry the attempts of that session alone, in flight or recorded', { skip }, async () => {
  const first = newSession('s-first');
  const second = newSession('s-second');
  const idle = newSession('s-idle');
  const { access, monitor } = accessOver(first, second, idle);
  const flying = monitor.begin(first, { range: [5, 6, 7], quote: QUOTES.inside });
  flying.dispatch(requestFor(first.id, () => []));
  const done = monitor.begin(second, { range: [8, 9], quote: QUOTES.inside });
  done.dispatch(requestFor(second.id, () => []));
  done.failed(new Error('the summary failed'), { cancelled: false, cancelReason: undefined });

  assert.deepEqual((await access.rows(first.id)).attempts.map(row => [row.id, row.status]), [[first.snapshotEvents().at(-1).seq, 'generating']]);
  assert.deepEqual((await access.rows(second.id)).attempts.map(row => [row.id, row.status]), [[second.snapshotEvents().at(-2).seq, 'failed']]);
  assert.deepEqual(await access.rows(idle.id), { attempts: [], handoffs: [], scores: [], gates: [], walletAlerts: [], payback: {}, settlements: {} });
});

// ── The access's details ─────────────────────────────────────────────────────────────────────────────────

const TOOLS = [{ name: 'read', description: 'Read a file.', parameters: { type: 'object', properties: { file_path: { type: 'string' } } } }];
const LONG_PROMPT = `${PROMPT} ${'x'.repeat(PREVIEW_SOURCE_CHARS + 60)}`;

// A request header event that defines `tools`, as the log keeps it ahead of the first request.
function headerOf(tools) {
  const header = requestHeader();
  return { ...header, data: { ...header.data, header: { ...header.data.header, ...(tools === undefined ? {} : { tools }) } } };
}

// A conversation of two counted steps: the header, the ask, a reply that calls `read`, the result and the pruner's replacement of it, and a last reply; the surface the call saw is the ask, the first reply, the replacement and the last reply.
function conversation({ withTools = true, askText = 'please work', calls = [{ id: 'call-1', name: 'read', arguments: '{"file_path":"a.js"}' }] } = {}) {
  const header = headerOf(withTools ? TOOLS : undefined);
  const ask = userMessage({ text: askText });
  const first = assistantMessage({ text: 'reading', toolCalls: calls, step: 1 });
  const original = toolResult({ callId: 'call-1', text: 'the whole file', step: 1 });
  const replacement = prunedResult(original, { text: 'file pruned' });
  const last = assistantMessage({ text: 'done', step: 2 });
  const range = [ask.seq, first.seq, replacement.seq, last.seq];
  const slots = [
    { seqs: [ask.seq], text: 'asked for work' },
    { seqs: [first.seq, original.seq, replacement.seq], text: 'read the file' },
    { seqs: [last.seq], text: 'finished' },
  ];
  return { header, ask, first, original, replacement, last, source: [ask, first, original, replacement, last], range, slots };
}

// The start, the call that names it, the prune and the carrier of a seal over `conv`, the carrier's B being `changes` when given; `conv.header` is not among them.
function sealedOver(conv, { tail = LONG_PROMPT, stream = answer(SUMMARIES), slots = conv.slots, changes, data, carrierCache, scores, request = { headerSeq: conv.header.seq, tools: { count: TOOLS.length } } } = {}) {
  const start = innerAttempt({ range: conv.range, tail, request });
  const call = innerCall({ range: conv.range, tail, stream, endedAt: CALL_ENDED_AT, attempt: start.seq, carrierCache, scores });
  const prune = compactionPrune(conv.ask);
  const carrier = innerSealCarrier({ sourceEventSeqs: [call.seq, prune.seq, ...conv.range, conv.original.seq], slots, changes, data });
  return { start, call, prune, carrier };
}

// The access over the log `events`: the projection's state is the fold of the whole log and `readSession` answers a copy of `read`, the whole log unless given, as the service does; `reads` keeps the id of each session read. The session the access holds has no member to read the log through, so any use of one would throw.
function detailsOver(events, { live = [], readSession, read = events } = {}) {
  const reads = [];
  const held = { id: 's-detail' };
  Object.defineProperty(held, 'surface', { get() { throw new Error('the current surface was read'); } });
  const access = createMonitorAccess({
    sessionOf: id => (id === held.id ? held : undefined),
    readMonitor: () => fold(events, held),
    live: () => live,
    kit,
    readSession: readSession ?? (async (sessionId) => {
      reads.push(sessionId);
      return { session: { id: sessionId }, inheritedEventCount: 0, events: structuredClone(read) };
    }),
    readStored: async () => undefined,
    nextTaskOf: () => null,
  });
  return { access, reads, id: held.id };
}

test('the call\'s detail carries the quote its attempt record keeps, in flight and recorded alike and over a state resumed from its JSON, and null for an attempt recorded without one, beside the B its carrier committed', { skip }, async () => {
  const conv = conversation();
  const quoted = sealedOver(conv);
  const start = innerAttempt({ range: conv.range, tail: LONG_PROMPT, request: { headerSeq: conv.header.seq, tools: { count: TOOLS.length } }, quote: QUOTES.beyond });
  const call = { ...quoted.call, data: { ...quoted.call.data, attempt: start.seq } };
  const carrier = innerSealCarrier({ sourceEventSeqs: [call.seq, quoted.prune.seq, ...conv.range, conv.original.seq], slots: conv.slots, changes: { paths: [{ path: '/r/a.txt', displayPath: '/r/a.txt', totalLines: 1, state: 'readable', write: [[1, 'one']] }] } });
  const log = [conv.header, ...conv.source, start, call, quoted.prune, carrier];

  const recorded = await detailsOver(log).access.call('s-detail', start.seq);
  assert.deepEqual(recorded.quote, QUOTES.beyond);
  assert.notEqual(recorded.carried, null, 'the committed B stands apart from the quote\'s estimate');
  const inFlight = detailsOver([conv.header, ...conv.source, start], { live: [entryOf(start)] });
  assert.deepEqual((await inFlight.access.call(inFlight.id, start.seq)).quote, QUOTES.beyond, 'in flight');

  for (let cut = 0; cut <= log.length; cut += 1) {
    const persisted = JSON.parse(JSON.stringify(fold(log.slice(0, cut))));
    const resumed = log.slice(cut).reduce((state, event) => projection.apply(state, event), projection.stateSchema.parse(persisted));
    assert.deepEqual(rowsOf(resumed, [], kit), rowsFor(log), `resumed after ${cut} events`);
    assert.deepEqual(resumed.attempts[0].quote, QUOTES.beyond);
  }

  const bare = sealedOver(conversation());
  const bareLog = [conv.header, ...conv.source, bare.start, bare.call, bare.prune, bare.carrier];
  const before = await detailsOver(bareLog).access.call('s-detail', bare.start.seq);
  assert.equal(before.quote, null, 'no quote is made up for an attempt recorded without one');
});

// ── The line-level view of what a seal wrote and what it pruned ────────────────

test('an attempt with only its start, or with its start and a failed end and no call, still shows the request the start recorded and answers no response and no usage', { skip }, async () => {
  const conv = conversation();
  const { start } = sealedOver(conv);
  const end = innerEnd({ attempt: start.seq, reason: 'no adapter for this route' });

  const waiting = detailsOver([conv.header, ...conv.source, start]);
  const unknown = await waiting.access.call(waiting.id, start.seq);
  const refused = detailsOver([conv.header, ...conv.source, start, end]);
  const failed = await refused.access.call(refused.id, start.seq);

  for (const detail of [unknown, failed]) {
    assert.deepEqual(detail?.request, { ...start.data.request, tools: { count: 1, definitions: TOOLS } });
    assert.equal(detail?.response, null);
    assert.equal(detail?.usage, null);
    assert.equal(detail?.row.call.state, 'absent');
  }
  assert.deepEqual([unknown?.row.status, unknown?.ids.end, unknown?.timing.attempt.endedAt], ['unknown', null, null]);

  // An attempt that stopped after its call was recorded is unknown all the same, and its call is there to read.
  const call = innerCall({ range: conv.range, tail: LONG_PROMPT, stream: answer(SUMMARIES), endedAt: CALL_ENDED_AT, attempt: start.seq });
  const stopped = detailsOver([conv.header, ...conv.source, start, call]);
  const recorded = await stopped.access.call(stopped.id, start.seq);
  assert.deepEqual([recorded?.row.status, recorded?.row.call.state, recorded?.response.live, recorded?.response.blocks], ['unknown', 'received', false, [{ type: 'text', text: SUMMARIES }]]);
  assert.deepEqual(recorded?.ids, { start: start.seq, call: call.seq, end: null, carrier: null });
  assert.deepEqual([failed?.row.status, failed?.row.reason, failed?.ids.end, failed?.timing.attempt.endedAt], ['failed', 'no adapter for this route', end.seq, end.time]);
});

const NOT_COMMITTED = { kind: 'not_committed' };

test('slots and slot answer the closed not_committed outcome for an attempt without a carrier, whatever else it holds, and read no log for it: unknown, in flight, failed and cancelled, a finished call with a valid-looking notes object among them', { skip }, async () => {
  const conv = conversation();
  const { start, call } = sealedOver(conv);
  const end = innerEnd({ attempt: start.seq, reason: 'the log was cut' });
  const cancelled = innerEnd({ attempt: start.seq, outcome: 'cancelled', reason: 'user' });
  const flying = (phase, endedAt = null) => ({
    attempt: start.seq, phase, endedAt, request: start.data.request, tools: TOOLS, stream: () => answer(SUMMARIES),
  });
  const cases = [
    ['an attempt with only its start', [start], []],
    ['a finished call of three summaries and no carrier', [start, call], []],
    ['an attempt generating', [start], [flying('generating')]],
    ['an attempt validating beside its recorded call', [start, call], [flying('validating', CALL_ENDED_AT)]],
    ['a failed attempt', [start, call, end], []],
    ['a cancelled attempt with no call', [start, cancelled], []],
  ];

  for (const [why, facts, live] of cases) {
    const { access, id, reads } = detailsOver([conv.header, ...conv.source, ...facts], { live });
    assert.deepEqual(await access.slots(id, start.seq), NOT_COMMITTED, why);
    assert.deepEqual(await access.slot(id, start.seq, conv.ask.seq), NOT_COMMITTED, why);
    assert.deepEqual(reads, [], `${why}: the log was not read`);
  }
});

test('the slots of a committed attempt are the carrier\'s, each keyed by its first seq with the counted step among its events, a preview of the sources the call saw, its C string and the source of its first event, and nothing else', { skip }, async () => {
  const conv = conversation();
  const { start, call, prune, carrier } = sealedOver(conv);
  const { access, id, reads } = detailsOver([conv.header, ...conv.source, start, call, prune, carrier]);

  const listed = await access.slots(id, start.seq);

  assert.deepEqual(listed, {
    slots: [
      { key: conv.ask.seq, turn: null, step: null, source: { type: 'user/message', kind: 'user', category: 'user' }, input: 'please work', inputDisplay: 'please work', output: 'asked for work' },
      { key: conv.first.seq, turn: 1, step: 1, source: { type: 'assistant/message', kind: 'model', category: 'assistant' }, input: 'reading\nread {"file_path":"a.js"}\nfile pruned', inputDisplay: 'reading\nread\nfile pruned', output: 'read the file' },
      { key: conv.last.seq, turn: 1, step: 2, source: { type: 'assistant/message', kind: 'model', category: 'assistant' }, input: 'done', inputDisplay: 'done', output: 'finished' },
    ],
  });
  assert.deepEqual(reads, [id], 'one read');
});

test('a slot\'s detail is its C string in full and its source events in the slot\'s order, the sources the call saw visible by the call record\'s range and the original a pruner replaced, which the carrier cites all the same, not', { skip }, async () => {
  const conv = conversation();
  const long = 'c'.repeat(PREVIEW_SOURCE_CHARS + 40);
  const slots = [conv.slots[0], { ...conv.slots[1], text: long }, conv.slots[2]];
  const { start, call, prune, carrier } = sealedOver(conv, { slots });
  assert.ok(carrier.sourceEventSeqs.includes(conv.original.seq), 'the carrier cites the original');
  const { access, id, reads } = detailsOver([conv.header, ...conv.source, start, call, prune, carrier]);

  const detail = await access.slot(id, start.seq, conv.first.seq);

  assert.deepEqual([detail?.key, detail?.seqs, detail?.turn, detail?.step, detail?.c], [conv.first.seq, conv.slots[1].seqs, 1, 1, long]);
  assert.deepEqual(detail?.events.map(({ seq, type, visible }) => [seq, type, visible]), [
    [conv.first.seq, 'assistant/message', true], [conv.original.seq, 'tool/result', false], [conv.replacement.seq, 'tool/result', true],
  ]);
  assert.deepEqual(detail?.events[0].blocks, [
    { type: 'text', text: 'reading' }, { type: 'tool-call', id: 'call-1', name: 'read', arguments: '{"file_path":"a.js"}' },
  ]);
  assert.deepEqual(detail?.events[1].blocks, [{ type: 'tool-result', callId: 'call-1', isError: false, blocks: [{ type: 'text', text: 'the whole file' }] }]);
  assert.deepEqual(detail?.events[2].blocks, [{ type: 'tool-result', callId: 'call-1', isError: false, blocks: [{ type: 'text', text: 'file pruned' }] }]);
  assert.deepEqual(detail?.events.map(event => event.raw), [conv.first, conv.original, conv.replacement]);
  assert.deepEqual(reads, [id], 'one read');
});

// ── The warnings on the tools of a slot ──────────────────────────────────────────────────────────────────

const kindsOf = detail => detail.tools.calls.map(({ warnings }) => warnings.map(({ kind }) => kind));
const recallOf = (id, seq, name = 'sw_event_read') => ({ id, name, arguments: JSON.stringify({ seq }) });
