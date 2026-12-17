// The inner monitor's settlement read: sampled main calls and their chart marks, the settlement's estimate of the context a seal removed, and the results the host prices from them.
// The projection is folded over the synthetic log `test/helpers/dsh-events.js` builds, with a kit that reads the plugin records and the settlement's usage chunks.
import test from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createMonitorAccess } from '../dsh/src/inner-monitor-read.js';
import { createRpcHandler } from '../dsh/src/rpc.js';
import { seriesOf, stockGeometryOf } from '../dsh/src/client/monitor-context-model.js';
import { composeWatcher } from '../dsh/src/composition.js';
import { createDshSourceDriver } from '../lib/harness/dsh/source-driver.js';
import { openStore, closeStore } from '../lib/store.js';
import { settlementsOf } from '../lib/compaction-economics.js';
import {
  assistantMessage, attempt, compactionPrune, innerAttempt, innerCall, innerSealCarrier, loadPayload, prunedResult, toolCall, toolResult, userMessage,
} from './helpers/dsh-events.js';
import {
  SESSION, kit, fold, tokens, clear, evidenceOver, opening, pricedSeal, failedSeal, readCall, stepOf,
} from './helpers/dsh-settlement.js';

// The access over one session's events, held by the host (state folded from the events, log read whole through `readSession`, whose reads `reads` counts) or stored (state and log from one snapshot).
function accessOver(events, { held = true } = {}) {
  const reads = { held: 0, stored: 0 };
  const access = createMonitorAccess({
    sessionOf: id => (held && id === SESSION ? {} : undefined),
    readMonitor: () => fold(events),
    live: () => [],
    kit,
    readSession: async () => { reads.held += 1; return { events }; },
    readStored: async (id) => { reads.stored += 1; return !held && id === SESSION ? { state: fold(events), events } : undefined; },
    nextTaskOf: () => null,
  });
  return { access, reads };
}

// A committed seal over `range` that records no quote and no usage: the attempt record, the call record and the carrier that cites it. Seals that are priced or failed are the helper's.
function seal(range) {
  const seqs = range.map(event => event.seq);
  const start = innerAttempt({ range: seqs });
  const call = innerCall({ range: seqs, attempt: start.seq, endedAt: 1_700_000_100_000 });
  const carrier = innerSealCarrier({ sourceEventSeqs: [call.seq, ...seqs], slots: [{ seqs: [seqs[0]], text: 'summary' }] });
  return { start, events: [start, call, carrier] };
}

// A segment of six main calls beside the events that are none: two committed seals of the three attempts it starts (the failed one between them), the first seal's post a call with a stock and the second's a call that reports no usage. The attempts' ordinals are 1, 2 and 3, the committed ones 1 and 3.
function firstSegment() {
  const ask = userMessage({ text: 'please work' });
  const one = assistantMessage({ text: 'one', usage: tokens(100, 20, 300, 40) });
  const silent = assistantMessage({ text: 'two' });
  const aside = attempt({ usageChunk: { inputTokens: 9, outputTokens: 9 } });
  const result = toolResult({ callId: 'c-1', text: 'a result' });
  const sealOne = seal([ask, one, silent]);
  const postOne = assistantMessage({ text: 'three', usage: tokens(50, 5, 600) });
  const lost = failedSeal([postOne]);
  const four = assistantMessage({ text: 'four', usage: tokens(10, 1, 700) });
  const sealThree = seal([postOne, four]);
  const postThree = assistantMessage({ text: 'five' });
  const six = assistantMessage({ text: 'six', usage: tokens(1, 1, 900) });
  const calls = [one, silent, postOne, four, postThree, six];
  return {
    ask, calls, sealOne, sealThree, lost, postOne, postThree, six,
    events: [ask, one, silent, aside, result, ...sealOne.events, postOne, ...lost.events, four, ...sealThree.events, postThree, six],
  };
}

const callsOf = (segment, posts) => segment.calls.map(event => ({
  seq: event.seq, stock: event.data.usage === undefined ? null : event.data.usage.inputTokens + (event.data.usage.cacheReadTokens ?? 0) + (event.data.usage.cacheWriteTokens ?? 0), post: posts.includes(event),
}));

test('a continue\'s settlement lists the main calls of the segment it cleared in log order, each with its stock, and marks the first call behind each committed seal; events that are no main call, failed attempts and the segments after the clear add nothing', async () => {
  const first = firstSegment();
  const cleared = clear('amber-falcon', { from: first.ask, to: first.six });
  const resumed = [assistantMessage({ text: 'resumed', usage: tokens(300, 50, 9000, 400) }), assistantMessage({ text: 'again', usage: tokens(1, 1) })];
  const events = [...first.events, ...cleared.events, ...resumed];
  const { access } = accessOver(events);

  const answer = await access.settlement(SESSION, cleared.payload.seq);

  assert.deepEqual(answer.calls, callsOf(first, [first.postOne, first.postThree]));
  assert.deepEqual(answer.calls.map(call => call.stock), [440, null, 650, 710, null, 901]);
  assert.deepEqual(answer.calls.filter(call => call.post).map(call => call.seq), [first.postOne.seq, first.postThree.seq]);
});

test('the Nth mark is the Nth committed compaction of the segment by row order, whatever ordinals the attempts hold, and the stock beside it is the context that compaction\'s row shows after it', async () => {
  const first = firstSegment();
  const cleared = clear('amber-falcon', { from: first.ask, to: first.six });
  const { access } = accessOver([...first.events, ...cleared.events]);

  const { attempts } = await access.rows(SESSION);
  const answer = await access.settlement(SESSION, cleared.payload.seq);

  assert.deepEqual(attempts.map(row => [row.id, row.status]), [[first.sealOne.start.seq, 'committed'], [first.lost.start.seq, 'failed'], [first.sealThree.start.seq, 'committed']]);
  const committed = attempts.filter(row => row.status === 'committed');
  const marked = answer.calls.filter(call => call.post);
  assert.equal(marked.length, committed.length);
  assert.deepEqual(marked.map(call => call.stock), committed.map(row => row.contextChange.after), 'the first row shows the stock of the first mark, the second row the second mark\'s, which reports none');
  assert.deepEqual(marked.map(call => call.seq), [first.postOne.seq, first.postThree.seq]);
});

test('the current settlement reads the latest epoch from one committed snapshot, including its tail and recall evidence', async () => {
  const old = userMessage({ text: 'previous segment' });
  const { events: boundary } = clear('previous', { from: old, to: old });
  const ask = userMessage({ text: 'current segment' });
  const before = assistantMessage({ text: 'working', model: 'uncalibrated', usage: tokens(100, 30, 900) });
  const sealed = pricedSeal([before], 1);
  const read = { id: 'recall', name: 'sw_event_read', arguments: JSON.stringify({ seq: ask.seq }) };
  const recalled = assistantMessage({ turn: 2, toolCalls: [read], usage: tokens(20, 7, 570, 10) });
  const dispatched = toolCall({ turn: 2, callId: read.id, name: read.name, arguments: read.arguments });
  const result = toolResult({ turn: 2, callId: read.id, text: 'abcdefghijkl' });
  const working = assistantMessage({ turn: 2, step: 2, text: 'resume', usage: tokens(20, 7, 600) });
  const later = assistantMessage({ turn: 2, step: 3, text: 'more work', usage: tokens(20, 7, 650) });
  let events = [old, ...boundary, ask, before, ...sealed.events, recalled, dispatched, result, working];
  const initial = structuredClone(events);
  let reads = 0;
  const access = createMonitorAccess({
    sessionOf: () => ({}), readMonitor: () => fold([old]), live: () => [], kit,
    readStored: async () => { reads += 1; return { state: fold(events), events }; },
  });
  const handler = createRpcHandler({ innerMonitor: () => access });
  const readCurrent = () => handler('inner-monitor/settlement/current', { sessionId: SESSION });

  const first = await readCurrent();
  assert.equal(first.ok, true, JSON.stringify(first));
  assert.equal(first.value.epoch, 2);
  assert.deepEqual(first.value.calls.map(({ seq, post }) => [seq, post]), [[before.seq, false], [recalled.seq, true], [working.seq, false]]);
  // What the host priced it from: the segment's attempts, tail and recall evidence, which the detail does not send.
  const evidence = evidenceOver(events);
  assert.equal(evidence.tailCalls, 2);
  assert.deepEqual(evidence.attempts.map(({ id, contextChange }) => [id, contextChange]), [
    [sealed.start.seq, { before: 1030, after: 600, delta: -430, miss: 30 }],
  ]);
  assert.deepEqual(evidence.recall, {
    steps: [
      { at: 2, seq: recalled.seq, usage: { input: 20, output: 7, cacheRead: 570, cacheWrite: 10 }, ratio: 2, post: sealed.start.seq },
      { at: 3, seq: working.seq, resident: 4, fresh: 4, ratio: 2 },
    ], cuts: [],
  });
  assert.equal(first.value.base.steps, 1 + evidence.tailCalls, 'the base counts the seal\'s step and the tail');
  // The seal cut 430 tokens at a cost of 130 (a summary of 100, a rebuild of 30). The recall request costs 570 + 2 × (20 + 10) = 630 and withdraws the seal's cut at its step, and each step that carries the copy adds 4 of residence, and the first of them 4 more of write premium at the seal's ratio of 2.
  assert.deepEqual(first.value.report.recall, { requests: 630, overlap: 30, writes: 4, withdrawn: 430, residence: 4, cutCredit: 0, partial: false });
  assert.deepEqual([first.value.report.saved, first.value.report.cost], [2 * 430 - 430 - 4, 130 + 630 - 30 + 4], 'two steps of the cut, less the withdrawn cut and the residence; the cost with the request net of the rebuild it counted, and the copy\'s premium');
  assert.deepEqual([first.value.curve.net.length, first.value.curve.net.at(-1)], [1 + 3, 426 - 734], 'the curve ends at the report\'s net');
  assert.equal(reads, 1);
  assert.deepEqual(events, initial);

  events = [...events, later];
  const second = await readCurrent();
  const grown = evidenceOver(events);
  assert.equal(grown.tailCalls, 3);
  assert.deepEqual(grown.recall.steps.at(-1), { at: 4, seq: later.seq, resident: 4, fresh: 0, ratio: 2 });
  assert.equal(second.value.base.steps, 1 + grown.tailCalls);
  assert.deepEqual(second.value.report.recall, { requests: 630, overlap: 30, writes: 4, withdrawn: 430, residence: 8, cutCredit: 0, partial: false }, 'the later call still carries the copy: its residence is added to the report the second answer sends, its premium is not');
  assert.deepEqual([second.value.report.saved, second.value.report.cost], [3 * 430 - 430 - 8, 130 + 630 - 30 + 4]);
  assert.deepEqual([second.value.curve.net.length, second.value.curve.net.at(-1)], [1 + 4, 852 - 734]);
  assert.equal(first.value.calls.at(-1).seq, working.seq);
  assert.equal(reads, 2);
});

test('a refused event read is charged as its request and leaves no returned copy resident', async () => {
  const old = userMessage({ text: 'previous segment' });
  const { events: boundary } = clear('previous', { from: old, to: old });
  const ask = userMessage({ text: 'current segment' });
  const before = assistantMessage({ text: 'working', model: 'uncalibrated', usage: tokens(100, 30, 900) });
  const sealed = pricedSeal([before], 1);
  const read = { id: 'recall', name: 'sw_event_read', arguments: JSON.stringify({ seq: ask.seq }) };
  const recalled = assistantMessage({ turn: 2, toolCalls: [read], usage: tokens(20, 7, 570, 10) });
  const dispatched = toolCall({ turn: 2, callId: read.id, name: read.name, arguments: read.arguments });
  const refused = toolResult({ turn: 2, callId: read.id, text: 'Error: already in your context', isError: true });
  const working = assistantMessage({ turn: 2, step: 2, text: 'resume', usage: tokens(20, 7, 600) });
  const events = [old, ...boundary, ask, before, ...sealed.events, recalled, dispatched, refused, working];
  const access = createMonitorAccess({
    sessionOf: () => ({}), readMonitor: () => fold([old]), live: () => [], kit,
    readStored: async () => ({ state: fold(events), events }),
  });
  const answer = await createRpcHandler({ innerMonitor: () => access })('inner-monitor/settlement/current', { sessionId: SESSION });
  assert.equal(answer.ok, true, JSON.stringify(answer));
  assert.deepEqual(evidenceOver(events).recall, {
    steps: [{ at: 2, seq: recalled.seq, usage: { input: 20, output: 7, cacheRead: 570, cacheWrite: 10 }, ratio: 2, post: sealed.start.seq }], cuts: [],
  });
  assert.equal(answer.value.report.recall.requests, 630, 'the host prices the request the evidence holds');
  assert.equal(answer.value.report.recall.residence, 0, 'and no returned copy is resident behind it');
});

test('settlement marks one model request for two same-epoch event reads and counts both returned copies only where they were in the input', async () => {
  const ask = userMessage({ text: 'please work' });
  const before = assistantMessage({ text: 'working', model: 'uncalibrated', usage: tokens(100, 30, 900) });
  const first = pricedSeal([before], 1);
  const reads = [
    { id: 'event-one', name: 'sw_event_read', arguments: JSON.stringify({ seq: ask.seq, session_id: SESSION }) },
    { id: 'event-two', name: 'session_event_read', arguments: JSON.stringify({ seq: ask.seq }) },
  ];
  const request = assistantMessage({ turn: 2, toolCalls: reads, usage: tokens(20, 7, 570, 10) });
  const answers = reads.flatMap(({ id, name, arguments: args }) => [
    toolCall({ turn: 2, callId: id, name, arguments: args }),
    toolResult({ turn: 2, callId: id, text: 'abcdefghijkl' }),
  ]);
  const working = assistantMessage({ turn: 2, step: 2, text: 'resume', usage: tokens(20, 7, 600) });
  const second = pricedSeal([request, ...answers.filter(event => event.type === 'tool/result'), working], 2);
  const post = assistantMessage({ turn: 3, text: 'post', usage: tokens(30, 5, 570) });
  const cleared = clear('amber-falcon', { from: ask, to: post });
  const events = [ask, before, ...first.events, request, ...answers, working, ...second.events, post, ...cleared.events];
  const snapshot = structuredClone(events);
  const { access, reads: sourceReads } = accessOver(events, { held: false });
  const prior = await access.rows(SESSION);

  const answer = await access.settlement(SESSION, cleared.payload.seq);

  assert.deepEqual(evidenceOver(events, { cleared: cleared.payload.seq }).recall, {
    steps: [
      { at: 2, seq: request.seq, usage: { input: 20, output: 7, cacheRead: 570, cacheWrite: 10 }, ratio: 2, post: first.start.seq },
      { at: 3, seq: working.seq, resident: 8, fresh: 8, ratio: 2 },
    ],
    cuts: [{ id: second.start.seq, tokens: 8 }],
  });
  assert.deepEqual(answer.calls, [
    { seq: before.seq, stock: 1000, post: false }, { seq: request.seq, stock: 600, post: true },
    { seq: working.seq, stock: 620, post: false }, { seq: post.seq, stock: 600, post: true },
  ]);
  assert.deepEqual(sourceReads, { held: 0, stored: 2 });
  assert.deepEqual(events, snapshot);
  assert.deepEqual(await access.rows(SESSION), prior);
});

test('a mixed request adds no full charge, and only the current epoch recall copy in the request counts after tool-result pruning', () => {
  const old = userMessage({ text: 'prior task' });
  const earlier = clear('first', { from: old, to: old });
  const task = userMessage({ text: 'current task, still present after the seal' });
  const before = assistantMessage({ text: 'working', model: 'uncalibrated', usage: tokens(100, 30, 900) });
  const sealed = pricedSeal([before], 1);
  const batch = (step, operations) => {
    const turn = 2;
    const tools = operations.map(([name, args], index) => ({ id: `c${index}`, name, arguments: JSON.stringify(args) }));
    const request = assistantMessage({ turn, step, toolCalls: tools, usage: tokens(20, 7, 570, 10) });
    const results = [];
    const events = [request, ...tools.flatMap(({ id, name, arguments: args }) => {
      const call = toolCall({ turn, step, callId: id, name, arguments: args });
      const result = toolResult({ turn, step, callId: id, text: 'abcdefghijkl' });
      results.push(result);
      return [call, result];
    })];
    return { request, events, results };
  };
  const mixed = batch(1, [['sw_event_read', { seq: task.seq }], ['read', { file_path: 'work.js' }]]);
  const [original] = mixed.results;
  const prune = compactionPrune(original);
  const replacement = prunedResult(original, { text: 'abcdef' });
  const oldRead = batch(2, [['session_event_read', { seq: old.seq }]]);
  const working = assistantMessage({ turn: 2, step: 3, text: 'working again', usage: tokens(20, 7, 600) });
  const cleared = clear('second', { from: task, to: working });
  const events = [old, ...earlier.events, task, before, ...sealed.events, ...mixed.events, prune, replacement, ...oldRead.events, working, ...cleared.events];

  assert.deepEqual(evidenceOver(events, { cleared: cleared.payload.seq }).recall, {
    steps: [{ at: 3, seq: oldRead.request.seq, resident: 2, fresh: 2, ratio: 2 }, { at: 4, seq: working.seq, resident: 2, fresh: 0, ratio: 2 }],
    cuts: [],
  });
});

test('settlement does not credit a later seal for the last pure recall output or charge for its unread result', () => {
  const ask = userMessage({ text: 'please work' });
  const before = assistantMessage({ text: 'working', usage: tokens(100, 30, 900) });
  const first = pricedSeal([before], 1);
  const read = { id: 'recall', name: 'sw_event_read', arguments: JSON.stringify({ seq: ask.seq }) };
  const request = assistantMessage({ turn: 2, toolCalls: [read], usage: tokens(20, 800, 570, 10) });
  const call = toolCall({ turn: 2, callId: read.id, name: read.name, arguments: read.arguments });
  const result = toolResult({ turn: 2, callId: read.id, text: 'unread copy' });
  const second = pricedSeal([request, result], 1);
  const post = assistantMessage({ turn: 3, text: 'post', usage: tokens(30, 5, 540) });
  const cleared = clear('amber-falcon', { from: ask, to: post });
  const events = [ask, before, ...first.events, request, call, result, ...second.events, post, ...cleared.events];

  assert.deepEqual(evidenceOver(events, { cleared: cleared.payload.seq }).recall, {
    steps: [{ at: 2, seq: request.seq, usage: { input: 20, output: 800, cacheRead: 570, cacheWrite: 10 }, ratio: 2, post: first.start.seq }],
    cuts: [{ id: second.start.seq, tokens: 800 }],
  });
});

test('a cleared segment skips an interrupted call with no usage and restores the cut and dashed line from the last reading before the seal', async () => {
  const ask = userMessage({ text: 'please work' });
  const before = assistantMessage({ text: 'working', interrupted: true, usage: tokens(100, 30, 900) });
  const noise = assistantMessage({ turn: 2, text: 'partial output', interrupted: true });
  const sealed = pricedSeal([ask, before, noise], 8);
  const post = assistantMessage({ turn: 3, text: 'after the seal', usage: tokens(30, 5, 570) });
  const cleared = clear('amber-falcon', { from: ask, to: post });
  const { access } = accessOver([ask, before, noise, ...sealed.events, post, ...cleared.events]);

  const { attempts, settlements, payback } = await access.rows(SESSION);
  const answer = await access.settlement(SESSION, cleared.payload.seq);
  const settlement = settlements[cleared.payload.seq];
  assert.ok(settlement, 'the seal has figures once its before reading is recovered');
  assert.deepEqual(settlement.rows.map(({ before: head, after, cut, saved, cost }) => [head, after, cut, saved, cost]), [[1030, 600, 430, 430, 130]]);
  assert.deepEqual(answer.calls, [{ seq: before.seq, stock: 1000, post: false }, { seq: post.seq, stock: 600, post: true }]);
  const series = seriesOf(settlement.rows, answer.calls);
  assert.deepEqual(series.drawn.map(({ uncompressed }) => uncompressed), [1000, 1030]);
  const chart = stockGeometryOf(series, null, 600, key => key);
  assert.ok(chart.points[1].y > chart.points[0].y, 'actual input stock falls');
  assert.ok(chart.points[1].uncompressedY < chart.points[0].uncompressedY, 'the dashed line rises');
  const raw = { before: null, after: 600, delta: null, miss: 30 };
  assert.deepEqual(attempts[0].contextChange, raw);
  assert.deepEqual((await access.call(SESSION, sealed.start.seq)).row.contextChange, raw);
  assert.equal(payback[sealed.start.seq], null, 'the attempt badge does not use the settlement estimate');
});

test('a missing or invalid reading on a retained call blocks the estimate through later interruptions', async () => {
  const ask = userMessage({ text: 'please work' });
  const before = assistantMessage({ text: 'working', usage: tokens(100, 30, 900) });
  const silent = assistantMessage({ text: 'ordinary call without usage' });
  const invalid = assistantMessage({ text: 'reported invalid usage', interrupted: true, usage: { inputTokens: 70 } });
  const noise = assistantMessage({ text: 'partial output', interrupted: true });
  for (const blocker of [silent, invalid]) {
    const sealed = pricedSeal([before, blocker, noise], 8);
    const post = assistantMessage({ text: 'post', usage: tokens(30, 5, 570) });
    const cleared = clear('amber-falcon', { from: ask, to: post });
    const { access } = accessOver([ask, before, blocker, noise, ...sealed.events, post, ...cleared.events]);
    const { settlements } = await access.rows(SESSION);
    assert.equal(settlements[cleared.payload.seq], undefined, 'the cut remains unknown');
    const { calls } = await access.settlement(SESSION, cleared.payload.seq);
    assert.deepEqual(calls, [{ seq: before.seq, stock: 1000, post: false }, { seq: blocker.seq, stock: null, post: false }, { seq: post.seq, stock: 600, post: true }]);
  }
});

test('a retained call does not stand in for the usage of an excluded post, but takes its chart mark', async () => {
  const ask = userMessage({ text: 'please work' });
  const before = assistantMessage({ text: 'working', usage: tokens(100, 30, 900) });
  const sealed = pricedSeal([ask, before], 8);
  const noise = assistantMessage({ text: 'partial post', interrupted: true });
  const next = assistantMessage({ text: 'ordinary call without usage' });
  const tail = assistantMessage({ text: 'tail', usage: tokens(30, 5, 570) });
  const cleared = clear('amber-falcon', { from: ask, to: tail });
  const { access } = accessOver([ask, before, ...sealed.events, noise, next, tail, ...cleared.events]);
  const { attempts, handoffs } = await access.rows(SESSION);

  assert.deepEqual(attempts[0].contextChange, { before: 1030, after: null, delta: null, miss: null });
  assert.equal(handoffs[0].tailCalls, 3, 'the excluded call still counts toward steps');
  assert.deepEqual((await access.settlement(SESSION, cleared.payload.seq)).calls, [
    { seq: before.seq, stock: 1000, post: false }, { seq: next.seq, stock: null, post: true }, { seq: tail.seq, stock: 600, post: false },
  ]);
});

test('an estimate and an excluded post mark stop at a carrier or an epoch boundary', async () => {
  const ask = userMessage({ text: 'please work' });
  const before = assistantMessage({ text: 'working', usage: tokens(100, 30, 900) });
  const first = pricedSeal([ask, before], 8);
  const noise = assistantMessage({ text: 'partial post', interrupted: true });
  const second = pricedSeal([noise], 8);
  const post = assistantMessage({ text: 'measured', usage: tokens(30, 5, 570) });
  const cleared = clear('amber-falcon', { from: ask, to: post });
  const newNoise = assistantMessage({ text: 'partial head', interrupted: true });
  const third = pricedSeal([newNoise], 8);
  const next = assistantMessage({ text: 'new measured', usage: tokens(10, 1, 420) });
  const clearedNext = clear('copper-heron', { from: newNoise, to: next });
  const { access } = accessOver([ask, before, ...first.events, noise, ...second.events, post, ...cleared.events, newNoise, ...third.events, next, ...clearedNext.events]);
  const { settlements } = await access.rows(SESSION);

  assert.deepEqual(settlements, {}, 'no before reading can be borrowed from another sealing round or epoch');
  assert.deepEqual((await access.settlement(SESSION, cleared.payload.seq)).calls, [
    { seq: before.seq, stock: 1000, post: false }, { seq: post.seq, stock: 600, post: true },
  ]);
  assert.deepEqual((await access.settlement(SESSION, clearedNext.payload.seq)).calls, [{ seq: next.seq, stock: 430, post: true }]);
});

test('a carrier no main call follows in its segment gives no mark, and the calls behind it in the next segment do not fill it', async () => {
  const ask = userMessage({ text: 'please work' });
  const one = assistantMessage({ text: 'one', usage: tokens(100, 20, 300, 40) });
  const two = assistantMessage({ text: 'two', usage: tokens(10, 1, 400) });
  const sealed = seal([ask, one, two]);
  const cleared = clear('amber-falcon', { from: ask, to: two });
  const next = assistantMessage({ text: 'next', usage: tokens(7, 7, 7) });

  const answer = await accessOver([ask, one, two, ...sealed.events, ...cleared.events, next]).access.settlement(SESSION, cleared.payload.seq);

  assert.deepEqual(answer.calls, [{ seq: one.seq, stock: 440, post: false }, { seq: two.seq, stock: 410, post: false }]);
});

test('a segment with no main call settles an empty list', async () => {
  const ask = userMessage({ text: 'please work' });
  const cleared = clear('amber-falcon', { from: ask, to: ask });

  assert.deepEqual((await accessOver([ask, ...cleared.events]).access.settlement(SESSION, cleared.payload.seq)).calls, []);
});

test('a call whose usage the monitor reads as none has no stock, whether it reports none or reports one that is not valid', async () => {
  const ask = userMessage({ text: 'please work' });
  const none = assistantMessage({ text: 'none' });
  const invalid = assistantMessage({ text: 'invalid', usage: { inputTokens: 5 } });
  const valid = assistantMessage({ text: 'valid', usage: tokens(5, 1, 20, 10) });
  const cleared = clear('amber-falcon', { from: ask, to: valid });

  const { calls } = await accessOver([ask, none, invalid, valid, ...cleared.events]).access.settlement(SESSION, cleared.payload.seq);

  assert.deepEqual(calls.map(call => call.stock), [null, null, 35]);
});

test('each continue settles the segment before its own clear: the epoch it names less one, the posts of that segment alone', async () => {
  const first = firstSegment();
  const clearedFirst = clear('amber-falcon', { from: first.ask, to: first.six });
  const askAgain = userMessage({ text: 'go on' });
  const head = assistantMessage({ text: 'head', usage: tokens(300, 50, 9000, 400) });
  const sealed = seal([askAgain, head]);
  const post = assistantMessage({ text: 'post', usage: tokens(20, 2, 5000) });
  const tail = assistantMessage({ text: 'tail', usage: tokens(1, 1, 5100) });
  const clearedSecond = clear('copper-heron', { from: askAgain, to: tail, handoffId: 8 });
  const last = assistantMessage({ text: 'last', usage: tokens(3, 3, 3) });
  const { access } = accessOver([...first.events, ...clearedFirst.events, askAgain, head, ...sealed.events, post, tail, ...clearedSecond.events, last]);

  const { handoffs } = await access.rows(SESSION);
  assert.deepEqual(handoffs.map(row => [row.id, row.type, row.epoch]), [[clearedFirst.payload.seq, 'continue', 1], [clearedSecond.payload.seq, 'continue', 2]]);

  assert.deepEqual((await access.settlement(SESSION, clearedFirst.payload.seq)).calls, callsOf(first, [first.postOne, first.postThree]));
  assert.deepEqual((await access.settlement(SESSION, clearedSecond.payload.seq)).calls, [
    { seq: head.seq, stock: 9700, post: false },
    { seq: post.seq, stock: 5020, post: true },
    { seq: tail.seq, stock: 5101, post: false },
  ]);
});

test('an attempt belongs to the segment it began in, so a carrier that lands after the clear marks the call behind it in no settlement of the next segment', async () => {
  const ask = userMessage({ text: 'please work' });
  const one = assistantMessage({ text: 'one', usage: tokens(100, 20, 300, 40) });
  const began = innerAttempt({ range: [ask.seq, one.seq] });
  const firstClear = clear('amber-falcon', { from: ask, to: one });
  const call = innerCall({ range: [ask.seq, one.seq], attempt: began.seq, endedAt: 1_700_000_100_000 });
  const carrier = innerSealCarrier({ sourceEventSeqs: [call.seq, ask.seq, one.seq], slots: [{ seqs: [ask.seq], text: 'summary' }] });
  const behind = assistantMessage({ text: 'behind', usage: tokens(30, 3, 900) });
  const secondClear = clear('copper-heron', { from: ask, to: behind, handoffId: 8 });
  const events = [ask, one, began, ...firstClear.events, call, carrier, behind, ...secondClear.events];
  const { access } = accessOver(events);

  const { attempts } = await access.rows(SESSION);
  assert.deepEqual(attempts.map(row => [row.id, row.status, row.epoch]), [[began.seq, 'committed', 0]], 'precondition: the attempt began before the first clear and committed after it');

  assert.deepEqual((await access.settlement(SESSION, secondClear.payload.seq)).calls, [{ seq: behind.seq, stock: 930, post: false }]);
  const closed = await access.settlement(SESSION, firstClear.payload.seq);
  assert.deepEqual(closed.calls, [{ seq: one.seq, stock: 440, post: false }]);
  assert.deepEqual(evidenceOver(events, { cleared: firstClear.payload.seq }).attempts.map(row => [row.id, row.status]), [[began.seq, 'unknown']], 'the seal committed after the clear is an attempt in flight in the segment as it ended');
  assert.equal(closed.base.count, 0, 'and the base counts no compaction of it');
});

test('a load clears no segment and a handoff the monitor does not hold names none: both are failures of the read, and a session neither held nor stored answers undefined', async () => {
  const ask = userMessage({ text: 'please work' });
  const call = assistantMessage({ text: 'one', usage: tokens(1, 1) });
  const load = loadPayload({ token: 'copper-heron', handoffId: 8 });
  const cleared = clear('amber-falcon', { from: ask, to: call });
  const { access, reads } = accessOver([ask, call, load, ...cleared.events]);

  await assert.rejects(access.settlement(SESSION, load.seq), { message: `the handoff ${load.seq} did not clear the context` });
  await assert.rejects(access.settlement(SESSION, 9999), { message: 'the inner monitor holds no handoff 9999' });
  assert.equal(reads.held, 0, 'the log is read for a clear alone');
  assert.deepEqual((await access.settlement(SESSION, cleared.payload.seq)).calls.map(entry => entry.seq), [call.seq]);
  assert.equal(await access.settlement('s-elsewhere', cleared.payload.seq), undefined);
});

test('a session the host holds none of answers from its stored log as a held one does, one read of its source for the request', async () => {
  const first = firstSegment();
  const cleared = clear('amber-falcon', { from: first.ask, to: first.six });
  const events = [...first.events, ...cleared.events, assistantMessage({ text: 'resumed', usage: tokens(300, 50, 9000, 400) })];
  const held = accessOver(events);
  const stored = accessOver(events, { held: false });

  const fromHeld = await held.access.settlement(SESSION, cleared.payload.seq);
  const fromStored = await stored.access.settlement(SESSION, cleared.payload.seq);

  assert.deepEqual(fromStored, fromHeld);
  assert.equal(fromStored.calls.length, 6);
  assert.deepEqual([held.reads.held, held.reads.stored], [1, 0]);
  assert.deepEqual([stored.reads.held, stored.reads.stored], [0, 1]);
  assert.equal(await stored.access.settlement('s-elsewhere', cleared.payload.seq), undefined);
  await assert.rejects(stored.access.settlement(SESSION, 9999), { message: 'the inner monitor holds no handoff 9999' });
});

// ── The two counts of a cleared segment ──────────────────────────────────────

// The composed watcher over `events`, as a session that is installed whole: its history, and the monitor's rows over the same log.
async function measuredOver(events) {
  const store = openStore(':memory:');
  try {
    const { watcher } = composeWatcher({
      sessionId: SESSION, cwd: '/repo', store, turnNotesRoot: join(tmpdir(), 'sw-dsh-settlement-notes'),
      readSession: async () => ({ events }),cacheTtl: () => null,
    });
    const driver = createDshSourceDriver({ sessionId: SESSION, onDiagnostics: () => {} });
    watcher.applyHarnessFrame(driver.install(events));
    const { access } = accessOver(events);
    return { history: watcher.getHistory(), access, rows: await access.rows(SESSION) };
  } finally {
    closeStore(store);
  }
}

// Two segments of twenty calls whose cached reads grow, each holding one seal, behind two clears and a short open tail: a log whose segments close on a fit past the left arm.
function sealedSegments() {
  const events = [];
  const calls = (name, first, step, accrual, sealAt, sealRange, fresh) => {
    const made = [];
    let read = first;
    for (let index = 0; index < 20; index += 1) {
      read += step + index * accrual;
      const call = assistantMessage({ text: `${name}${index}`, usage: tokens(fresh(index), 5, read, index % 4 === 0 ? 300 : 0) });
      made.push(call);
      events.push(call);
      if (index === sealAt) events.push(...seal(made.slice(...sealRange)).events);
    }
    return made;
  };
  const ask = userMessage({ text: 'work' });
  events.push(ask);
  const first = calls('c', 1000, 1200, 300, 12, [2, 6], index => 10 + index);
  events.push(...clear('amber-falcon', { from: ask, to: first.at(-1) }).events);
  const askAgain = userMessage({ text: 'again' });
  events.push(askAgain);
  const second = calls('d', 2000, 1500, 250, 14, [3, 8], () => 5);
  events.push(...clear('copper-heron', { from: askAgain, to: second.at(-1), handoffId: 8 }).events);
  for (let index = 0; index < 3; index += 1) events.push(assistantMessage({ text: `e${index}`, usage: tokens(3, 3, 3000 + index * 500) }));
  return events;
}

// The history a composed watcher holds once `events` have entered it through the source driver, whole at once (`install`) or one event after another behind an empty install, where each seal rewrites the open epoch and rebuilds the measurement; `rebuilds` counts those rebuilds.
function historiesOf(events) {
  const open = () => {
    const store = openStore(':memory:');
    const { watcher } = composeWatcher({
      sessionId: SESSION, cwd: '/repo', store, turnNotesRoot: join(tmpdir(), 'sw-dsh-settlement-notes'),
      readSession: async () => ({ events }),cacheTtl: () => null,
    });
    return { store, watcher, driver: createDshSourceDriver({ sessionId: SESSION, onDiagnostics: () => {} }) };
  };
  const whole = open();
  const live = open();
  try {
    whole.watcher.applyHarnessFrame(whole.driver.install(events));
    live.watcher.applyHarnessFrame(live.driver.install([]));
    live.driver.drain();
    let rebuilds = 0;
    for (const event of events) {
      const frame = live.driver.feed(event);
      if (frame === null) continue;
      if (frame.transition === 'rewind') rebuilds += 1;
      live.watcher.applyHarnessFrame(frame);
    }
    return { whole: whole.watcher.getHistory(), live: live.watcher.getHistory(), rebuilds };
  } finally {
    closeStore(whole.store);
    closeStore(live.store);
  }
}

test('a session fed event by event, its seals rebuilding the measurement, ends each closed segment on the same amber line as the same log installed whole', () => {
  const { whole, live, rebuilds } = historiesOf(sealedSegments());
  const annotated = history => history.filter(point => Object.hasOwn(point, 'amberStockL')).map(point => [point.segment, point.foldedSeq, point.amberStockL]);

  assert.ok(rebuilds >= 2, 'precondition: each seal rebuilt the measurement');
  assert.deepEqual(annotated(whole).map(([segment]) => segment), [0, 1]);
  assert.ok(annotated(whole).every(([, , line]) => Number.isFinite(line)), 'precondition: both segments close on a fit that draws a line');
  assert.deepEqual(annotated(live), annotated(whole));
});

test('the segment a settlement names is the Engine\'s segment one less than its epoch: the last point of exactly that segment carries the amber line, and it is the last call the settlement lists', async () => {
  const first = firstSegment();
  const clearedFirst = clear('amber-falcon', { from: first.ask, to: first.six });
  const askAgain = userMessage({ text: 'go on' });
  const head = assistantMessage({ text: 'head', usage: tokens(300, 50, 9000, 400) });
  const sealed = seal([askAgain, head]);
  const post = assistantMessage({ text: 'post', usage: tokens(20, 2, 5000) });
  const tail = assistantMessage({ text: 'tail', usage: tokens(1, 1, 5100) });
  const clearedSecond = clear('copper-heron', { from: askAgain, to: tail, handoffId: 8 });
  const last = assistantMessage({ text: 'last', usage: tokens(3, 3, 3) });
  const events = [...first.events, ...clearedFirst.events, askAgain, head, ...sealed.events, post, tail, ...clearedSecond.events, last];

  const { history, access, rows } = await measuredOver(events);
  // The rows' own `epoch` and ids stand; the figures a settlement needs of a committed compaction, which the stub kit cannot read from a stream, are given.
  const attempts = rows.attempts.map(row => (row.status === 'committed'
    ? { ...row, cRatio: 10, call: { ...row.call, usage: { input: 100, output: 10, cacheRead: 900, cacheWrite: 0 } }, contextChange: { before: 9000, after: 3000, delta: -6000, miss: 200 } }
    : row));
  const settlements = [...settlementsOf(attempts, rows.handoffs).entries()];

  assert.deepEqual(settlements.map(([id]) => id), [clearedFirst.payload.seq, clearedSecond.payload.seq]);
  assert.deepEqual(history.map(point => point.segment).filter((segment, index, all) => all.indexOf(segment) === index), [0, 1, 2], 'precondition: the history spans three segments');
  for (const [id, { epoch }] of settlements) {
    const segment = history.filter(point => point.segment === epoch - 1);
    const { calls } = await access.settlement(SESSION, id);
    assert.ok(segment.length > 0, `epoch ${epoch}`);
    assert.deepEqual(segment.map(point => Object.hasOwn(point, 'amberStockL')), segment.map((_, index) => index === segment.length - 1), `epoch ${epoch}: the closed segment's last point alone`);
    assert.equal(segment.at(-1).L, calls.at(-1).stock, `epoch ${epoch}: that point is the last call the settlement lists`);
  }
  assert.ok(history.filter(point => point.segment === 2).every(point => !Object.hasOwn(point, 'amberStockL')), 'the open segment is annotated nowhere');
});

// ── The results the host prices ──────────────────────────────────────────────
// The first seal of each log below cuts the 1030 tokens before it to the 620 the next call reads. At a price ratio of 2 its summary call costs 100 and the rebuild of the 20 tokens the cache missed 20 more, so a step after it saves 410 and one step pays it back. The figures of each log are worked out by hand.

const roundTrip = value => JSON.parse(JSON.stringify(value));
// The four results of a detail's answer.
const RESULTS = ['base', 'report', 'curve', 'status'];
const resultsOf = answer => Object.fromEntries(RESULTS.map(key => [key, answer[key]]));
const UNKNOWN = { state: 'unknown' };
const NEVER = { state: 'never' };
// The weight of the copy 'abcdefghijkl' a recall returns, at the 3.24 characters to a token of the model of these logs.
const COPY = 12 / 3.24;

// A row of the first seal of these logs, as the host sends it, with the fields that differ.
const rowOf = (id, fields) => ({
  id, ordinal: 1, saved: 410, cost: 120, before: 1_030, after: 620, cut: 410, follow: 1, sealAt: 1, costRebuild: 20, needed: { state: 'finite', steps: 1 }, gap: 0, ...fields,
});
// A row of a seal whose cut the log does not tell.
const UNPRICED = {
  saved: null, cost: null, after: null, cut: null, costRebuild: null, needed: UNKNOWN, gap: null,
};
const askOf = (log, reads) => ({
  seq: log.ask.seq, type: 'user/message', at: 1, reads,
});

/**
 * The logs of one segment each and the results worked out by hand: `{ base, report, curve, status, activity }` as the host sends them.
 * The segment has no seal; a seal whose cut is not known; one priced and one not; a priced seal and no recall to correct; a seal that cuts nothing; a pure recall and a copy that stays resident behind it; a pure recall after which a step lies in no range, so that the axis is not proved; and a pure recall request that reports no usage.
 */
function samples() {
  const only = stepOf({ turn: 1, step: 1, text: 'only' });

  const unpriced = opening();

  const partial = opening();
  const partialStep = stepOf({ turn: 2, step: 1, text: 'resume' });
  const partialSecond = pricedSeal(partialStep.events, 1);

  const ordinary = opening();
  const ordinaryStep = stepOf({ turn: 2, step: 1, text: 'resume' });

  const flat = opening();
  const flatStep = stepOf({ turn: 2, step: 1, text: 'resume', usage: tokens(30, 5, 1_000) });

  const recalled = opening();
  const recall = stepOf({ turn: 2, step: 1, calls: [readCall('r', recalled.ask.seq)] });
  const resumed = stepOf({ turn: 2, step: 2, text: 'resume' });

  const stray = opening();
  const strayStep = stepOf({ turn: 2, step: 1, text: 'outside the range' });
  const strayRecall = stepOf({ turn: 2, step: 2, calls: [readCall('r', stray.ask.seq)] });
  const straySecond = pricedSeal(strayRecall.events, 1);
  const strayAfter = stepOf({ turn: 3, step: 1, text: 'after' });

  const unbilled = opening();
  const unbilledStep = stepOf({ turn: 2, step: 1, text: 'resume' });
  const unbilledRecall = stepOf({ turn: 2, step: 2, calls: [readCall('r', unbilled.ask.seq)] });
  delete unbilledRecall.request.data.usage;
  const unbilledResume = stepOf({ turn: 2, step: 3, text: 'resume' });

  const sample = (events, golden) => ({ events, golden });
  const clean = { covered: true, judged: 1, pure: 0, targets: [] };
  const report = (base, fields) => ({ ...base, ...fields });
  const baseOf = (rows, fields) => ({
    epoch: 1, count: rows.length, steps: 2, saved: 410, cost: 120, rows, ...fields,
  });

  const partialBase = baseOf([rowOf(partial.sealed.start.seq), rowOf(partialSecond.start.seq, { ...UNPRICED, ordinal: 2, before: 625, follow: 0, sealAt: 2 })]);
  const ordinaryBase = baseOf([rowOf(ordinary.sealed.start.seq)]);
  const flatBase = baseOf([rowOf(flat.sealed.start.seq, {
    saved: 0, cost: 130, after: 1_030, cut: 0, costRebuild: 30, needed: NEVER, gap: null,
  })], { saved: 0, cost: 130 });
  const recalledBase = baseOf([rowOf(recalled.sealed.start.seq, { saved: 820, follow: 2, gap: -1 })], { steps: 3, saved: 820 });
  // The second seal's cut is 5, which the recall request before it takes out again, so it saves nothing and never pays back.
  const strayRows = [
    rowOf(stray.sealed.start.seq, { saved: 820, follow: 2, gap: -1 }),
    rowOf(straySecond.start.seq, {
      ordinal: 2, saved: 5, before: 625, cut: 5, follow: 1, sealAt: 2, needed: { state: 'finite', steps: 24 }, gap: 23,
    }),
  ];
  const strayBase = baseOf(strayRows, { steps: 3, saved: 825, cost: 240 });
  const unbilledRows = [rowOf(unbilled.sealed.start.seq, { saved: 1_230, follow: 3, gap: -2 })];
  const unbilledBase = baseOf(unbilledRows, { steps: 4, saved: 1_230 });

  return {
    none: sample(only.events, {
      base: baseOf([], { steps: 1, saved: 0, cost: 0 }), report: null, curve: null, status: { sealed: false, priced: false, partial: false }, activity: undefined,
    }),
    unpriced: sample(unpriced.events, {
      base: baseOf([rowOf(unpriced.sealed.start.seq, { ...UNPRICED, follow: 0 })], { steps: 1, saved: 0, cost: 0 }),
      report: null,
      curve: null,
      status: { sealed: true, priced: false, partial: false },
      activity: { covered: true, judged: 0, pure: 0, targets: [] },
    }),
    partial: sample([...partial.events, ...partialStep.events, ...partialSecond.events], {
      base: partialBase,
      report: { ...partialBase, recall: null },
      curve: {
        steps: 2, net: [0, -120, 290], seals: [1, 2], lowest: { value: -120, at: 1 }, below: [[1, 1]], medianNeeded: null,
      },
      status: { sealed: true, priced: true, partial: true },
      activity: clean,
    }),
    ordinary: sample([...ordinary.events, ...ordinaryStep.events], {
      base: ordinaryBase,
      report: { ...ordinaryBase, recall: null },
      curve: {
        steps: 2, net: [0, -120, 290], seals: [1], lowest: { value: -120, at: 1 }, below: [[1, 1]], medianNeeded: null,
      },
      status: { sealed: true, priced: true, partial: false },
      activity: clean,
    }),
    flat: sample([...flat.events, ...flatStep.events], {
      base: flatBase,
      report: { ...flatBase, recall: null },
      curve: {
        steps: 2, net: [0, -130, -130], seals: [1], lowest: { value: -130, at: 1 }, below: [[1, 2]], medianNeeded: null,
      },
      status: { sealed: true, priced: true, partial: false },
      activity: clean,
    }),
    recalled: sample([...recalled.events, ...recall.events, ...resumed.events], {
      base: recalledBase,
      // The pure request costs 640 and withdraws the 410 the seal saved at that step; the 20 its rebuild already counted are not counted twice. The copy it returned stays resident behind the step after, which pays its write premium.
      report: report(recalledBase, {
        saved: 820 - 410 - COPY, cost: 740 + COPY, recall: { requests: 640, overlap: 20, writes: COPY, withdrawn: 410, residence: COPY, cutCredit: 0, partial: false },
      }),
      curve: {
        steps: 3, net: [0, -120, -740, 410 - COPY - 740 - COPY], seals: [1], lowest: { value: -740, at: 2 }, below: [[1, 3]], medianNeeded: null,
      },
      status: { sealed: true, priced: true, partial: false },
      activity: { covered: true, judged: 2, pure: 1, targets: [askOf(recalled, [{ at: 2, seq: recall.request.seq }])] },
    }),
    uncovered: sample([...stray.events, ...strayStep.events, ...strayRecall.events, ...straySecond.events, ...strayAfter.events], {
      base: strayBase,
      report: report(strayBase, {
        saved: 410,
        cost: 880,
        rows: [strayRows[0], { ...strayRows[1], saved: 0, cut: 0, needed: NEVER, gap: null }],
        recall: { requests: 640, overlap: 0, writes: 0, withdrawn: 410, residence: 0, cutCredit: 5, partial: false },
      }),
      curve: {
        steps: 3, net: [0, -120, -880, -470], seals: [1, 2], lowest: { value: -880, at: 2 }, below: [[1, 3]], medianNeeded: null,
      },
      status: { sealed: true, priced: true, partial: false },
      activity: { covered: false, judged: 2, pure: 1, targets: [askOf(stray, [{ at: 2, seq: strayRecall.request.seq }])] },
    }),
    unbilled: sample([...unbilled.events, ...unbilledStep.events, ...unbilledRecall.events, ...unbilledResume.events], {
      base: unbilledBase,
      report: report(unbilledBase, {
        saved: 1_230 - 410 - COPY, cost: 120 + COPY, recall: { requests: 0, overlap: 0, writes: COPY, withdrawn: 410, residence: COPY, cutCredit: 0, partial: true },
      }),
      curve: {
        steps: 4, net: [0, -120, 290, 290, 820 - COPY - 120 - COPY], seals: [1], lowest: { value: -120, at: 1 }, below: [[1, 1]], medianNeeded: null,
      },
      status: { sealed: true, priced: true, partial: false },
      activity: { covered: true, judged: 3, pure: 1, targets: [askOf(unbilled, [{ at: 3, seq: unbilledRecall.request.seq }])] },
    }),
  };
}

// The clear `/sw-continue` leaves behind the segment `events` make.
const closedOver = (events) => {
  const cleared = clear('amber-falcon', { from: events[0], to: events.at(-1) });
  return { events: [...events, ...cleared.events], payload: cleared.payload };
};

test('the host prices each segment as worked out by hand, as it stands and as the clear that cut it off reads it, and the answer loses nothing in the channel\'s JSON, the recall activity included', async () => {
  for (const [name, { events, golden }] of Object.entries(samples())) {
    const { activity, ...results } = golden;
    const current = await accessOver(events, { held: false }).access.currentSettlement(SESSION);
    assert.deepEqual(resultsOf(current), results, `${name}: as it stands`);
    assert.deepEqual(current.activity, activity, `${name}: its recall activity`);
    const sent = roundTrip(current);
    assert.deepEqual(resultsOf(sent), results, `${name}: over JSON`);
    assert.deepEqual(sent.activity, activity, `${name}: its recall activity over JSON`);

    const closed = closedOver(events);
    for (const held of [true, false]) {
      const answer = await accessOver(closed.events, { held }).access.settlement(SESSION, closed.payload.seq);
      assert.deepEqual(resultsOf(answer), results, `${name}: cleared, ${held ? 'held' : 'stored'}`);
      assert.deepEqual(roundTrip(answer).activity, activity, `${name}: cleared, its recall activity over JSON`);
    }
  }
});

test('the steps a compaction needs to pay back are finite, unknown or never, and the three are three after the channel: a seal that cut context needs a number, one whose cut is not known has unknown, and one that cut none never pays back', async () => {
  const { ordinary, unpriced, flat } = samples();
  const answers = {};
  for (const [name, { events }] of Object.entries({ ordinary, unpriced, flat })) answers[name] = roundTrip(await accessOver(events, { held: false }).access.currentSettlement(SESSION));

  assert.deepEqual(answers.ordinary.base.rows.map(row => row.needed), [{ state: 'finite', steps: 1 }]);
  assert.deepEqual(answers.unpriced.base.rows.map(row => row.needed), [UNKNOWN]);
  assert.deepEqual(answers.flat.base.rows.map(row => row.needed), [NEVER]);
  assert.deepEqual(answers.flat.report.rows.map(row => row.needed), [NEVER], 'the report says it as the base does');
  assert.equal(answers.flat.base.rows[0].cut, 0, 'the one that never pays back cut nothing, where the unknown one has no cut to read');
  assert.equal(answers.unpriced.base.rows[0].cut, null);
});

test('no seal, a seal not priced, one priced in part, a report with no recall to correct it, an axis not proved and a recall cost not proved are each a state of their own: none stands for another', async () => {
  const states = {};
  for (const [name, { events }] of Object.entries(samples())) {
    const answer = roundTrip(await accessOver(events, { held: false }).access.currentSettlement(SESSION));
    states[name] = [
      answer.status.sealed, answer.status.priced, answer.status.partial,
      answer.report !== null, answer.curve !== null, answer.report?.recall === null,
      answer.activity?.covered, answer.report?.recall?.partial,
    ];
  }

  // [sealed, priced, partial, has a report, has a curve, the report's recall is null, the axis is proved, the recall cost is not proved]
  assert.deepEqual(states, {
    none: [false, false, false, false, false, false, undefined, undefined],
    unpriced: [true, false, false, false, false, false, true, undefined],
    partial: [true, true, true, true, true, true, true, undefined],
    ordinary: [true, true, false, true, true, true, true, undefined],
    flat: [true, true, false, true, true, true, true, undefined],
    recalled: [true, true, false, true, true, false, true, false],
    uncovered: [true, true, false, true, true, false, false, false],
    unbilled: [true, true, false, true, true, false, true, true],
  });
});

test('a seal not priced has activity and no report or curve, and the answer says which of its figures are the segment\'s own: the base is the detail\'s whatever the list holds', async () => {
  const { unpriced } = samples();
  const answer = await accessOver(unpriced.events, { held: false }).access.currentSettlement(SESSION);

  assert.deepEqual(answer.activity, { covered: true, judged: 0, pure: 0, targets: [] });
  assert.equal(answer.base.count, 1);
  assert.equal(answer.report, null);
  assert.equal(answer.curve, null);
});

test('a detail is priced from its own cut, and the figure of the list stands in for none: a seal that landed after the clear is the list\'s settlement and the detail\'s none', async () => {
  const ask = userMessage({ text: 'please work' });
  const one = assistantMessage({ text: 'one', usage: tokens(100, 20, 300, 40) });
  // The seal began before the clear and committed after it; the quote and usage are those of any priced seal.
  const { start: priced } = pricedSeal([ask, one], 1);
  const began = innerAttempt({ range: [ask.seq, one.seq], quote: priced.data.quote });
  const cleared = clear('amber-falcon', { from: ask, to: one });
  const call = innerCall({
    range: [ask.seq, one.seq], attempt: began.seq, endedAt: 1_700_000_100_000, stream: [{ type: 'chunk', time: one.time, chunk: { type: 'usage', usage: tokens(20, 10, 60) } }],
  });
  const carrier = innerSealCarrier({ sourceEventSeqs: [call.seq, ask.seq, one.seq], slots: [{ seqs: [ask.seq], text: 'summary' }] });
  const behind = assistantMessage({ text: 'behind', usage: tokens(30, 3, 900) });
  const { access } = accessOver([ask, one, began, ...cleared.events, call, carrier, behind]);

  const rows = await access.rows(SESSION);
  const answer = await access.settlement(SESSION, cleared.payload.seq);

  assert.deepEqual(Object.keys(rows.settlements), [String(cleared.payload.seq)], 'precondition: the list prices the seal');
  assert.equal(rows.settlements[cleared.payload.seq].count, 1);
  assert.deepEqual(resultsOf(answer), {
    base: {
      epoch: 1, count: 0, steps: 1, saved: 0, cost: 0, rows: [],
    },
    report: null,
    curve: null,
    status: { sealed: false, priced: false, partial: false },
  });
  assert.equal(answer.activity, undefined);
});

test('a cleared segment is priced at the cut of its own end: events that come after the clear change none of its figures, whether the held projection holds them or only the log does', async () => {
  const { events } = samples().recalled;
  const closed = closedOver(events);
  const next = stepOf({ turn: 9, step: 1, text: 'later work', usage: tokens(40, 4, 700) });
  const lateSeal = pricedSeal(next.events, 1);
  const lateStep = stepOf({ turn: 9, step: 2, calls: [readCall('late', next.request.seq)] });
  const later = [...next.events, ...lateSeal.events, ...lateStep.events];
  const exact = await accessOver(closed.events).access.settlement(SESSION, closed.payload.seq);
  assert.equal(exact.report.recall.requests, 640, 'precondition: the segment holds a priced recall');

  const grown = await accessOver([...closed.events, ...later]).access.settlement(SESSION, closed.payload.seq);
  // A held session reads its projection first and its log after, so the log may be the longer.
  const behind = createMonitorAccess({
    sessionOf: () => ({}), readMonitor: () => fold(closed.events), live: () => [], kit, readSession: async () => ({ events: [...closed.events, ...later] }), readStored: async () => undefined, nextTaskOf: () => null,
  });

  assert.deepEqual(grown, exact);
  assert.deepEqual(await behind.settlement(SESSION, closed.payload.seq), exact);
});

test('the list sends the progress of each committed seal and the settlement of each cleared segment, which no recall evidence adjusts; the detail of the segment is the one that does', async () => {
  const { events } = samples().recalled;
  const closed = closedOver(events);
  const { access } = accessOver(closed.events);

  const rows = await access.rows(SESSION);
  const detail = await access.settlement(SESSION, closed.payload.seq);

  const [sealId] = rows.attempts.map(row => row.id);
  // The clear cut two steps off after the seal, which saved 410 each of a cost of 120: 683 whole percent.
  assert.deepEqual(rows.payback, { [sealId]: 683 });
  assert.deepEqual(rows.settlements, { [closed.payload.seq]: detail.base });
  assert.deepEqual(Object.keys(rows.settlements[closed.payload.seq]).sort(), ['cost', 'count', 'epoch', 'rows', 'saved', 'steps'], 'no recall and no adjustments');
  assert.notEqual(detail.report.saved, detail.base.saved, 'it is the detail that adjusts');
  assert.deepEqual(roundTrip(rows.payback), rows.payback);
});

test('a session with no seal has an empty progress and no settlement, and the lists of the rows it had stay as they were', async () => {
  const { none } = samples();
  const rows = await accessOver(none.events).access.rows(SESSION);

  assert.deepEqual(Object.keys(rows).sort(), ['attempts', 'gates', 'handoffs', 'payback', 'scores', 'settlements', 'walletAlerts']);
  assert.deepEqual([rows.payback, rows.settlements], [{}, {}]);
});

test('a detail sends its cut, its calls and its recall activity beside the four results, and none of the evidence it priced them from', async () => {
  for (const [name, { events }] of Object.entries(samples())) {
    const closed = closedOver(events);
    const answer = await accessOver(closed.events).access.settlement(SESSION, closed.payload.seq);
    const current = await accessOver(events, { held: false }).access.currentSettlement(SESSION);

    for (const [label, sent, evidence] of [['cleared', answer, evidenceOver(closed.events, { cleared: closed.payload.seq })], ['as it stands', current, evidenceOver(events)]]) {
      const { epoch, cut, calls, activity } = evidence;
      assert.deepEqual(sent, { epoch, cut, calls, ...(activity === undefined ? {} : { activity }), ...resultsOf(sent) }, `${name}: ${label}`);
    }
  }
});
