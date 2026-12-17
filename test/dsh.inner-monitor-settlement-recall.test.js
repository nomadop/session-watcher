// The recall activity of a segment's settlement: which original events pure recall steps after the first seal read back, where on the settlement axis each stands, and the counts a share of pure recall steps rests on; and the report the host prices from the recall evidence.
// Each log is built to the shapes DSH writes (`test/helpers/dsh-events.js`); the cut a read makes is the monitor's, and the closed and current reads of one segment answer alike.
import test from 'node:test';
import assert from 'node:assert/strict';

import { attributionReaderOf } from '../dsh/src/attribution-reader.js';
import { settlementRecallOf } from '../dsh/src/monitor-settlement-recall.js';
import { createDshSourceDriver } from '../lib/harness/dsh/source-driver.js';
import { verdictsOf } from './helpers/recall-stated.js';
import { lookupOf, recordOf } from './helpers/attribution-records.js';
import { createRpcHandler } from '../dsh/src/rpc.js';
import { paybackCurveOf, settlementForSegment, settlementWithRecall } from '../lib/compaction-economics.js';
import { ordinalsOf } from '../lib/compaction-display.js';
import {
  compactionPrune, innerAttempt, innerCall, innerSealCarrier, prunedResult, readResult, skillResult, systemMessage, toolResult, userMessage,
} from './helpers/dsh-events.js';
import { prunedRecordOf } from '../lib/inner-seal/carrier-data.js';
import { createMonitorAccess } from '../dsh/src/inner-monitor-read.js';
import { modelPolicyFor } from '../lib/model-policy.js';
import { charsToTokens } from '../lib/token-estimate.js';
import {
  MIXED_ACTIVITY, PRUNED_CARRIER, PRUNED_FILE, PRUNED_LINES, SESSION, accessOver, evidenceOver, fileRead, fold, kit, clear, failedSeal, mixedLog, opening, pricedSeal, prunedCarrier, readCall, rereadStep, stepOf, tokens,
} from './helpers/dsh-settlement.js';

const current = events => accessOver(events).currentSettlement(SESSION);

test('a pure recall step after the first seal makes a target row at the original event\'s own step with one read, and counts once among the judged steps', async () => {
  const { ask, events } = opening();
  const recall = stepOf({ turn: 2, step: 1, calls: [readCall('r1', ask.seq)] });
  const resumed = stepOf({ turn: 2, step: 2, text: 'resume' });

  const { activity } = await current([...events, ...recall.events, ...resumed.events]);

  assert.deepEqual(activity, {
    covered: true, judged: 2, pure: 1,
    targets: [{ seq: ask.seq, type: 'user/message', at: 1, reads: [{ at: 2, seq: recall.request.seq }] }],
  });
});

test('an event read after the first seal is a pure step with a price and a target, and the judged and pure counts take it in and the request before the first seal out', async () => {
  const { ask, sealed, events } = opening();
  const recall = stepOf({ turn: 2, step: 1, calls: [readCall('a', ask.seq)] });

  const log = [...events, ...recall.events];
  const answer = await current(log);

  assert.deepEqual(evidenceOver(log).recall.steps, [
    { at: 2, seq: recall.request.seq, usage: { input: 20, output: 5, cacheRead: 600, cacheWrite: 0 }, ratio: 2, post: sealed.start.seq },
  ]);
  assert.deepEqual(answer.activity, {
    covered: true, judged: 1, pure: 1,
    targets: [{ seq: ask.seq, type: 'user/message', at: 1, reads: [{ at: 2, seq: recall.request.seq }] }],
  });
});

test('the copy a recall returns stays resident behind a later ordinary request, the pruner replaces it with its shorter text after that request, and the seal that withdraws it is credited what stayed', () => {
  const { ask, sealed, events } = opening();
  const recall = stepOf({ turn: 2, step: 1, calls: [readCall('a', ask.seq)], answer: 'abcdefghijkl' });
  const work = stepOf({ turn: 2, step: 2, text: 'work' });
  const [original] = recall.answers;
  const prune = compactionPrune(original);
  const replacement = prunedResult(original, { text: 'abcdef' });
  const next = stepOf({ turn: 2, step: 3, text: 'more work' });
  const second = pricedSeal([...recall.events, ...work.events, prune, replacement, ...next.events], 3);
  const post = stepOf({ turn: 3, step: 1, text: 'post' });

  const answer = evidenceOver([...events, ...recall.events, ...work.events, prune, replacement, ...next.events, ...second.events, ...post.events]);

  // The copy stays what its text weighs until the pruner replaces it, in a step that is no longer the latest request's, with the shorter text.
  const weight = text => charsToTokens(text, modelPolicyFor('deepseek-v4-pro').ctp);
  assert.deepEqual(answer.recall, {
    steps: [
      { at: 2, seq: recall.request.seq, usage: { input: 20, output: 5, cacheRead: 600, cacheWrite: 0 }, ratio: 2, post: sealed.start.seq },
      { at: 3, seq: work.request.seq, resident: weight('abcdefghijkl'), fresh: weight('abcdefghijkl'), ratio: 2 },
      { at: 4, seq: next.request.seq, resident: weight('abcdef'), fresh: 0, ratio: 2 },
    ],
    cuts: [{ id: second.start.seq, tokens: weight('abcdef') }],
  });
});

test('a seal the monitor names but the recall chain does not show whole leaves the requests behind it with no verdict: they are not judged, price no step and make no target', () => {
  const { ask, sealed, events } = opening();
  const [, call, carrier] = sealed.events;
  // A carrier that holds no slots is the shape the chain does not take for a seal, whatever attempt a caller names it by.
  delete carrier.data.source.slots;
  const recall = stepOf({ turn: 2, step: 1, calls: [readCall('a', ask.seq)] });
  const log = [...events, ...recall.events];
  const attempt = { id: sealed.start.seq, carrier: { seq: carrier.seq }, call: { seq: call.seq }, quote: sealed.start.data.quote };

  const { recall: evidence, activity } = settlementRecallOf({
    events: log, log: new Map(log.map(event => [event.seq, event])), attempts: [attempt], postByAttempt: new Map(), tailCalls: 1, sessionId: SESSION, isNoise: () => false,
  });

  assert.deepEqual(activity, { covered: true, judged: 0, pure: 0, targets: [] });
  assert.equal(evidence, undefined);
});

test('two reads of one target in one step are one read, and two targets of one step each have it as a read while the step counts once', async () => {
  const { head, ask, events } = opening();
  const recall = stepOf({
    turn: 2, step: 1,
    calls: [readCall('a', ask.seq), readCall('b', ask.seq, { name: 'session_event_read' }), readCall('c', head.request.seq, { sessionId: SESSION })],
  });

  const { activity } = await current([...events, ...recall.events]);

  assert.equal(activity.pure, 1);
  assert.equal(activity.judged, 1);
  assert.deepEqual(activity.targets.map(({ seq, at, reads }) => [seq, at, reads]), [
    [ask.seq, 1, [{ at: 2, seq: recall.request.seq }]],
    [head.request.seq, 1, [{ at: 2, seq: recall.request.seq }]],
  ]);
});

test('the same target read after a later seal shows both reads on its row; the second seal is a line of the axis and the read after it a step of its own', async () => {
  const { ask, events } = opening();
  const first = stepOf({ turn: 2, step: 1, calls: [readCall('a', ask.seq)] });
  const plain = stepOf({ turn: 2, step: 2, text: 'between' });
  const second = pricedSeal([...first.events, ...plain.events], 2);
  const again = stepOf({ turn: 3, step: 1, calls: [readCall('b', ask.seq)] });

  const answer = await current([...events, ...first.events, ...plain.events, ...second.events, ...again.events]);

  assert.deepEqual(answer.activity, {
    covered: true, judged: 3, pure: 2,
    targets: [{ seq: ask.seq, type: 'user/message', at: 1, reads: [{ at: 2, seq: first.request.seq }, { at: 4, seq: again.request.seq }] }],
  });
});

test('a mixed request is a judged step that is not pure and makes no target, and a step with no tools is judged the same way', async () => {
  const { ask, events } = opening();
  const mixed = stepOf({ turn: 2, step: 1, calls: [readCall('a', ask.seq), { id: 'b', name: 'read', arguments: JSON.stringify({ file_path: 'b.js' }) }] });
  const plain = stepOf({ turn: 2, step: 2, text: 'plain' });

  const { activity } = await current([...events, ...mixed.events, ...plain.events]);

  assert.deepEqual(activity, { covered: true, judged: 2, pure: 0, targets: [] });
});

test('a refused read still is an initiation, and one DSH logged as aborted before dispatch is not', async () => {
  const { ask, events } = opening();
  const refused = stepOf({ turn: 2, step: 1, calls: [readCall('a', ask.seq)], isError: true, answer: 'Error: already in your context' });
  const skipped = stepOf({
    turn: 2, step: 2, calls: [readCall('b', ask.seq)], isError: true, answer: 'Error: tool call aborted before dispatch',
    error: { name: 'AbortError', code: 'ABORTED_BEFORE_DISPATCH' },
  });

  const log = [...events, ...refused.events, ...skipped.events];
  const answer = await current(log);

  assert.deepEqual(answer.activity, {
    covered: true, judged: 2, pure: 1,
    targets: [{ seq: ask.seq, type: 'user/message', at: 1, reads: [{ at: 2, seq: refused.request.seq }] }],
  });
  assert.deepEqual(evidenceOver(log).recall.steps.map(step => step.seq), [refused.request.seq], 'the request of the skipped call is no recall request either');
});

test('a read the guard blocked is a recall with no target: a request of blocked reads alone is a pure step and priced as one, a blocked read beside a read-back keeps that read-back\'s target alone, and a read with no record beside it leaves the request ordinary', async () => {
  const { ask, events } = opening();
  const file = id => ({ id, name: 'read', arguments: JSON.stringify({ file_path: 'a.js' }) });
  const blockedOnly = stepOf({ turn: 2, step: 1, calls: [file('a'), file('b')], blocked: ['a', 'b'], isError: true, answer: 'Error: already in your context' });
  const beside = stepOf({ turn: 2, step: 2, calls: [file('c'), readCall('d', ask.seq)], blocked: ['c'] });
  const plain = stepOf({ turn: 2, step: 3, calls: [file('e')] });
  const half = stepOf({ turn: 2, step: 4, calls: [file('f'), file('g')], blocked: ['f'] });

  const { activity } = await current([...events, ...blockedOnly.events, ...beside.events, ...plain.events, ...half.events]);
  const { recall } = evidenceOver([...events, ...blockedOnly.events, ...beside.events, ...plain.events, ...half.events]);

  assert.deepEqual(activity, {
    covered: true, judged: 4, pure: 2,
    targets: [{ seq: ask.seq, type: 'user/message', at: 1, reads: [{ at: 3, seq: beside.request.seq }] }],
  });
  assert.deepEqual(recall.steps.filter(step => 'usage' in step).map(step => step.seq), [blockedOnly.request.seq, beside.request.seq]);
});

test('a read of another segment\'s event or another session\'s, one to an event not yet written and a read of no event are judged steps with no target', async () => {
  const earlier = userMessage({ text: 'previous segment' });
  const before = clear('previous', { from: earlier, to: earlier });
  const { ask, events } = opening();
  const elsewhere = stepOf({ turn: 2, step: 1, calls: [readCall('a', earlier.seq)] });
  const other = stepOf({ turn: 2, step: 2, calls: [readCall('b', ask.seq, { sessionId: 'another-session' })] });
  const future = stepOf({ turn: 2, step: 3, calls: [readCall('c', 99_999)] });
  const bare = stepOf({ turn: 2, step: 4, calls: [{ id: 'd', name: 'sw_event_read', arguments: '{' }] });

  const { activity } = await current([earlier, ...before.events, ...events, ...elsewhere.events, ...other.events, ...future.events, ...bare.events]);

  assert.deepEqual(activity, { covered: true, judged: 4, pure: 0, targets: [] });
});

test('an unanswered request nobody dispatched is unknown and counts in no denominator, while one the loop never started is a step that was not a recall', async () => {
  const { ask, events } = opening();
  const flying = stepOf({ turn: 2, step: 1, calls: [readCall('a', ask.seq)], dispatch: false, results: false });
  const unstarted = stepOf({ turn: 2, step: 2, calls: [readCall('b', ask.seq)], dispatch: false, isError: true, answer: 'Error: not started' });
  const read = stepOf({ turn: 2, step: 3, calls: [readCall('c', ask.seq)] });

  const { activity } = await current([...events, ...flying.events, ...unstarted.events, ...read.events]);

  assert.deepEqual(activity, {
    covered: true, judged: 2, pure: 1,
    targets: [{ seq: ask.seq, type: 'user/message', at: 1, reads: [{ at: 4, seq: read.request.seq }] }],
  });
});

test('a recall inside the first seal\'s range is before it and shows nowhere, and a share needs the steps after it', async () => {
  const ask = userMessage({ text: 'task' });
  const early = stepOf({ turn: 1, step: 1, calls: [readCall('a', ask.seq)] });
  const sealed = pricedSeal([ask, ...early.events], 1);

  const log = [ask, ...early.events, ...sealed.events];
  const { activity, report } = await current(log);

  assert.deepEqual(activity, { covered: true, judged: 0, pure: 0, targets: [] });
  assert.equal(evidenceOver(log).recall, undefined);
  assert.equal(report, null, 'a seal with no call measured after it has no figures to report');
});

test('a range whose counted steps are not the quote\'s leaves its steps unplaced: the read is observed with no landing, the coverage is not proved and the step is judged nowhere', async () => {
  const { ask, events } = opening();
  const recall = stepOf({ turn: 2, step: 1, calls: [readCall('a', ask.seq)] });
  const plain = stepOf({ turn: 2, step: 2, text: 'between' });
  const second = pricedSeal([...recall.events, ...plain.events], 5);
  const after = stepOf({ turn: 3, step: 1, text: 'after' });

  const { activity } = await current([...events, ...recall.events, ...plain.events, ...second.events, ...after.events]);

  assert.deepEqual(activity, {
    covered: false, judged: 1, pure: 0,
    targets: [{ seq: ask.seq, type: 'user/message', at: 1, reads: [] }],
  });
});

test('a counted step in no range or tail the report can place leaves the coverage unproved', async () => {
  const { ask, events } = opening();
  const recall = stepOf({ turn: 2, step: 1, calls: [readCall('a', ask.seq)] });
  const stray = stepOf({ turn: 2, step: 2, text: 'outside the range' });
  const second = pricedSeal(recall.events, 1);
  const after = stepOf({ turn: 3, step: 1, text: 'after' });

  const { activity } = await current([...events, ...recall.events, ...stray.events, ...second.events, ...after.events]);

  assert.equal(activity.covered, false);
});

test('a target stands on the step that owns its event: the step a user message was admitted in, a tool call or result the step ran, a seal at the line it makes; any other event has no landing', async () => {
  const system = systemMessage({ text: 'You are a coding agent.' });
  const readFile = { id: 'file', name: 'read', arguments: JSON.stringify({ file_path: 'a.js' }) };
  const head = stepOf({ turn: 1, step: 1, admit: ['please work'], calls: [readFile], text: 'working', usage: tokens(100, 30, 900), answer: 'file text' });
  const [ask] = head.admitted;
  const [fileCall] = head.dispatched;
  const [fileResult] = head.answers;
  const loose = userMessage({ text: 'typed between two steps' });
  const first = pricedSeal([ask, head.request], 1);
  const probe = stepOf({ turn: 2, step: 1, calls: [readCall('a', fileResult.seq)] });
  const second = pricedSeal(probe.events, 1);
  const aside = stepOf({
    turn: 3, step: 1, calls: [readCall('b', loose.seq), readCall('c', system.seq), readCall('d', second.carrier.seq), readCall('e', fileCall.seq), readCall('f', ask.seq)],
  });

  const { activity } = await current([system, ...head.events, loose, ...first.events, ...probe.events, ...second.events, ...aside.events]);

  assert.deepEqual(activity.targets.map(({ seq, type, at }) => [seq, type, at]), [
    [system.seq, 'system/message', null],
    [ask.seq, 'user/message', 1],
    [fileCall.seq, 'tool/call', 1],
    [fileResult.seq, 'tool/result', 1],
    [loose.seq, 'user/message', null],
    [second.carrier.seq, 'user/message', 2],
  ]);
  const readsOf = seq => activity.targets.find(each => each.seq === seq).reads.map(({ at }) => at);
  assert.deepEqual([readsOf(fileResult.seq), readsOf(fileCall.seq)], [[2], [3]], 'the probe read the result and the step after the second seal the rest');
});

test('the closed read of a segment answers what the current read of its last moment did, whatever came after the clear', async () => {
  const { ask, events } = opening();
  const recall = stepOf({ turn: 2, step: 1, calls: [readCall('a', ask.seq)] });
  const second = pricedSeal(recall.events, 1);
  const resumed = stepOf({ turn: 2, step: 2, calls: [readCall('b', ask.seq)] });
  const segment = [...events, ...recall.events, ...second.events, ...resumed.events];
  // An attempt that began in the segment and whose call and carrier land after the clear belongs to no settlement of the segment as it ended.
  const began = innerAttempt({ range: resumed.events.map(event => event.seq) });
  const before = await current([...segment, began]);

  const cleared = clear('amber-falcon', { from: ask, to: resumed.request });
  const call = innerCall({ range: resumed.events.map(event => event.seq), attempt: began.seq, endedAt: 1_700_000_100_000 });
  const carrier = innerSealCarrier({ sourceEventSeqs: [call.seq, ...resumed.events.map(event => event.seq)], slots: [{ seqs: [resumed.request.seq], text: 'summary' }] });
  const next = stepOf({ turn: 3, step: 1, admit: ['a new task'], text: 'new segment' });
  const lateRead = stepOf({ turn: 3, step: 2, calls: [readCall('c', next.admitted[0].seq)] });
  const lateSeal = pricedSeal(next.events, 1);
  const after = await accessOver([...segment, began, ...cleared.events, call, carrier, ...next.events, ...lateRead.events, ...lateSeal.events]).settlement(SESSION, cleared.payload.seq);

  assert.equal(before.activity.pure, 2, 'precondition: the segment holds recall');
  assert.deepEqual(evidenceOver([...segment, began]).attempts.map(row => row.status), ['committed', 'committed', 'unknown'], 'precondition: two seals priced and the one in flight');
  assert.deepEqual(after, before);
});

test('a clear whose count of tail calls is not what the log shows leaves the tail unplaced and the coverage unproved', async () => {
  const { ask, events } = opening();
  const recall = stepOf({ turn: 2, step: 1, calls: [readCall('a', ask.seq)] });
  // A carrier that is no attempt's of the monitor ends the calls its count holds, so the clear counts none behind it where the log shows one after the last seal.
  const foreign = innerSealCarrier({ sourceEventSeqs: [recall.request.seq] });
  const cleared = clear('amber-falcon', { from: ask, to: recall.request });

  const log = [...events, ...recall.events, foreign, ...cleared.events];
  const answer = await accessOver(log).settlement(SESSION, cleared.payload.seq);

  assert.equal(evidenceOver(log, { cleared: cleared.payload.seq }).tailCalls, 0);
  assert.deepEqual(answer.activity, { covered: false, judged: 0, pure: 0, targets: [{ seq: ask.seq, type: 'user/message', at: 1, reads: [] }] });
});

test('tail steps the clear counts and the log does not show are steps nobody placed, so the coverage is not proved though every step the log shows is', async () => {
  const { ask, events } = opening();
  const recall = stepOf({ turn: 2, step: 1, calls: [readCall('a', ask.seq)] });
  const second = pricedSeal(recall.events, 1);
  const cleared = clear('amber-falcon', { from: ask, to: recall.request });
  const log = [...events, ...recall.events, ...second.events, ...cleared.events];
  const state = fold(log);
  state.handoffs = state.handoffs.map(handoff => ({ ...handoff, tailCalls: 2 }));
  const access = createMonitorAccess({
    sessionOf: () => ({}), readMonitor: () => state, live: () => [], kit, readSession: async () => ({ events: log }), readStored: async () => undefined, nextTaskOf: () => null,
  });

  const answer = await access.settlement(SESSION, cleared.payload.seq);
  const logged = await accessOver(log).settlement(SESSION, cleared.payload.seq);

  assert.deepEqual([answer.base.steps - logged.base.steps, answer.activity.covered, answer.activity.pure], [2 - evidenceOver(log, { cleared: cleared.payload.seq }).tailCalls, false, 1]);
  assert.equal(logged.activity.covered, true, 'the count the log gives is proved');
});

test('the answer names its cut: the segment and the last event it read', async () => {
  const { ask, events } = opening();
  const recall = stepOf({ turn: 2, step: 1, calls: [readCall('a', ask.seq)] });

  const answer = await current([...events, ...recall.events]);

  assert.deepEqual(answer.cut, { segment: 0, through: recall.end.seq });
});

test('a segment with no committed seal has no activity, and a held session answers as a stored one', async () => {
  const plain = stepOf({ turn: 1, step: 1, text: 'only' });
  const answer = await accessOver(plain.events).currentSettlement(SESSION);
  assert.equal(answer.activity, undefined);
  assert.equal(evidenceOver(plain.events).recall, undefined);
  assert.equal(answer.report, null);

  const { ask, events } = opening();
  const recall = stepOf({ turn: 2, step: 1, calls: [readCall('a', ask.seq)] });
  const held = await accessOver([...events, ...recall.events], { held: true }).currentSettlement(SESSION);
  assert.equal(held.activity.pure, 1);
});

test('a failed seal is no line of the axis, but it keeps its place among the attempts, so a compaction has the ordinal the list gives it', async () => {
  const { ask, events } = opening();
  const lost = failedSeal([ask]);
  const recall = stepOf({ turn: 2, step: 1, calls: [readCall('a', ask.seq)] });
  const second = pricedSeal(recall.events, 1);
  const log = [...events, ...lost.events, ...recall.events, ...second.events];

  const answer = await current(log);
  const { attempts: rows, handoffs } = await accessOver(log).rows(SESSION);
  const evidence = evidenceOver(log);

  assert.deepEqual(evidence.attempts.map(row => row.status), ['committed', 'failed', 'committed']);
  assert.deepEqual(answer.base.rows.map(row => row.ordinal), [1, 3]);
  assert.deepEqual(Object.values(ordinalsOf(rows)).map(({ ordinal }) => ordinal), [1, 2, 3], 'the list\'s own');
  assert.deepEqual(answer.activity.targets.map(({ at, reads }) => [at, reads.map(read => read.at)]), [[1, [2]]]);
  assert.deepEqual(handoffs, []);
});

// ── The text of one target ───────────────────────────────────────────────────

const OWNER = { principal: { kind: 'owner' } };
const askedAs = (handler, peer, body) => handler('inner-monitor/settlement/target', { sessionId: SESSION, ...body }, new AbortController().signal, peer);
const refused = (code, message) => ({ ok: false, error: { code, message, details: {} } });

// A segment whose second step recalls the task and the file result, over the access the handler answers from.
function recalling() {
  const { head, ask, events } = opening();
  const [, fileResult] = [head.dispatched[0], head.answers[0]];
  const recall = stepOf({ turn: 2, step: 1, calls: [readCall('a', ask.seq), readCall('b', head.dispatched[0].seq)] });
  const log = [...events, ...recall.events];
  const reads = [];
  const access = accessOver(log);
  const spy = { ...access, settlementTarget: (...args) => { reads.push(args); return access.settlementTarget(...args); } };
  return { head, ask, fileResult, recall, log, reads, handler: createRpcHandler({ innerMonitor: () => spy }), access };
}

test('the owner reads the text of a target at the cut an answer named, the text of that event alone: not its result, its neighbors, the request that read it or the summary', async () => {
  const { ask, fileResult, recall, handler, access } = recalling();
  const { cut } = await access.currentSettlement(SESSION);

  assert.deepEqual(await askedAs(handler, OWNER, { ...cut, seq: ask.seq }), { ok: true, value: { seq: ask.seq, type: 'user/message', text: 'please work' } });
  const notRecalled = refused('inner_monitor_not_recalled', 'The event is not a recall target of this settlement at this cut.');
  for (const [seq, why] of [[recall.dispatched[0].seq, 'the dispatch of the recall'], [recall.answers[0].seq, 'what the read returned'], [recall.request.seq, 'the request that read'], [fileResult.seq, 'a result nobody read back']]) {
    assert.deepEqual(await askedAs(handler, OWNER, { ...cut, seq }), notRecalled, why);
  }
});

test('a target that holds no text answers null, never a record, a call or a neighbor', async () => {
  const { head, handler, access } = recalling();
  const { cut } = await access.currentSettlement(SESSION);

  assert.deepEqual(await askedAs(handler, OWNER, { ...cut, seq: head.dispatched[0].seq }), { ok: true, value: { seq: head.dispatched[0].seq, type: 'tool/call', text: null } });
});

test('only the owner reads a target and the access is not consulted for any other peer: another kind, none, and a peer that carries its kind outside the principal', async () => {
  const { ask, reads, handler, access } = recalling();
  const { cut } = await access.currentSettlement(SESSION);
  const forbidden = refused('forbidden', 'Only the owner of this host can read the text of a recalled event.');

  for (const peer of [{ principal: { kind: 'operator' } }, { principal: { kind: 'guest' } }, { kind: 'owner' }, { principal: {} }, null, undefined]) {
    assert.deepEqual(await askedAs(handler, peer, { ...cut, seq: ask.seq }), forbidden, JSON.stringify(peer));
    assert.deepEqual(await askedAs(handler, peer, undefined), forbidden, 'the peer is checked before the body');
    for (const payload of [undefined, null, {}, { sessionId: 7 }]) assert.deepEqual(await handler('inner-monitor/settlement/target', payload, undefined, peer), forbidden, `before the session is named: ${JSON.stringify(payload)}`);
  }
  assert.deepEqual(reads, []);
});

test('the body names a session, the cut and the event, each an address, and the access is not consulted for a body that does not', async () => {
  const { ask, reads, handler, access } = recalling();
  const { cut } = await access.currentSettlement(SESSION);
  const body = { ...cut, seq: ask.seq };

  assert.deepEqual(await handler('inner-monitor/settlement/target', undefined, undefined, OWNER), refused('invalid_body', 'Body must contain { sessionId: string }'));
  for (const name of ['segment', 'through', 'seq']) {
    for (const value of [undefined, null, '1', -1, 1.5, Number.NaN, true]) {
      assert.deepEqual(await askedAs(handler, OWNER, { ...body, [name]: value }), refused('invalid_body', 'Body must contain { sessionId: string, segment: non-negative integer, through: non-negative integer, seq: non-negative integer }'), `${name} ${String(value)}`);
    }
  }
  assert.deepEqual(reads, []);
  assert.deepEqual(await handler('inner-monitor/settlement/target', { ...body, sessionId: 's-elsewhere' }, undefined, OWNER), refused('inner_monitor_unavailable', 'The inner compaction monitor is not available in this host.'));
});

test('a target is read at the cut the answer named: a read after it, another segment and a cut the segment never had confirm none, and the log running on changes nothing', async () => {
  const { ask, head, recall, log } = recalling();
  const before = await accessOver(log).currentSettlement(SESSION);
  const later = stepOf({ turn: 2, step: 2, calls: [readCall('c', head.answers[0].seq)] });
  const grown = accessOver([...log, ...later.events]);
  const handler = createRpcHandler({ innerMonitor: () => grown });
  const notRecalled = refused('inner_monitor_not_recalled', 'The event is not a recall target of this settlement at this cut.');

  assert.equal((await askedAs(handler, OWNER, { ...before.cut, seq: ask.seq })).ok, true, 'a read before the cut');
  assert.deepEqual(await askedAs(handler, OWNER, { ...before.cut, seq: head.answers[0].seq }), notRecalled, 'the result the later step read is no target of the earlier cut');
  assert.equal((await askedAs(handler, OWNER, { segment: 0, through: later.end.seq, seq: head.answers[0].seq })).ok, true, 'it is of the later one');
  assert.deepEqual(await askedAs(handler, OWNER, { ...before.cut, segment: 1, seq: ask.seq }), notRecalled, 'another segment');
  assert.deepEqual(await askedAs(handler, OWNER, { ...before.cut, through: 0, seq: ask.seq }), notRecalled, 'a cut before the recall');
});

test('a failed read of the log is a read failure with one line under the session, never a text', async (t) => {
  const lines = [];
  t.mock.method(process.stderr, 'write', (line) => { lines.push(String(line)); return true; });
  const failing = { settlementTarget: async () => { throw new Error('the stored log is corrupt'); } };
  const handler = createRpcHandler({ innerMonitor: () => failing });

  assert.deepEqual(await askedAs(handler, OWNER, { segment: 0, through: 1, seq: 0 }), refused('inner_monitor_read_failed', 'the stored log is corrupt'));
  assert.equal(lines.some(line => line.includes('inner_monitor_read_failed')), true);
});

// ── One log, every reader ────────────────────────────────────────────────────
// The Attribution Record of a call is the one evidence of what it read: the Source states it behind the attribution of its frame, a stored or a held session's settlement reads it off the store. One log, read by every reader, gets one judgement of a request that mixes an event read with a re-read of lines a seal pruned, whatever path text the call names.

// The verdicts the recall projection states of the requests of the frames the Source makes of the log, the last of each request standing (`test/helpers/recall-stated.js`), where the surface has fixed the `records` of its calls.
const verdictsOfSource = (events, records, cut = events.length) => {
  const driver = createDshSourceDriver({ sessionId: SESSION, onDiagnostics: () => {} });
  const frames = [driver.install(events.slice(0, cut))];
  driver.drain();
  for (const event of events.slice(cut)) {
    const frame = driver.feed(event);
    if (frame !== null) frames.push(frame);
  }
  return verdictsOf(frames, records);
};

test('a file read has one judgement at every reader of the one log, whatever path text it names: the live Source, the cold one and a prefix with the rest fed, the settlement of a clear held or stored, the current one and a target', async () => {
  const { ask, sealed, mixed, work, open, closed, payload, records } = mixedLog('a.js');
  const pure = [[mixed.request.seq, 'pure'], [work.request.seq, 'other']];

  assert.deepEqual(verdictsOfSource(open, records, 0), pure, 'fed live after an empty snapshot');
  assert.deepEqual(verdictsOfSource(open, records), pure, 'installed whole');
  assert.deepEqual(verdictsOfSource(open, records, open.indexOf(mixed.dispatched[0])), pure, 'a prefix that holds the request, and the rest fed');

  const expected = MIXED_ACTIVITY(ask, mixed.request, sealed);
  const closedBy = await accessOver(closed, { records }).settlement(SESSION, payload.seq);
  const closedHeld = await accessOver(closed, { records, held: true }).settlement(SESSION, payload.seq);
  const current = await accessOver(open, { records }).currentSettlement(SESSION);
  assert.deepEqual(closedBy.activity, expected, 'the settlement of the clear, over the stored log');
  assert.deepEqual(closedHeld.activity, expected, 'and over the held session\'s');
  assert.deepEqual(current.activity, expected, 'the current settlement');
  assert.equal(evidenceOver(closed, { cleared: payload.seq, records }).recall.steps[0].seq, mixed.request.seq, 'the report prices the request');

  // `/target` answers whether the original is retrievable, not the judgement: a target the same cut's detail lists is one it retrieves.
  const target = await accessOver(open, { records }).settlementTarget(SESSION, { ...current.cut, seq: ask.seq });
  assert.deepEqual(target, { seq: ask.seq, type: 'user/message', text: 'please work' });
});

test('a reader that finds no record of a call counts no file read for it, and counts the call once it does: each consumer with a miss (no record, a store that throws, a record of another version), and with the record', async () => {
  const log = mixedLog(PRUNED_FILE);
  const none = { covered: true, judged: 2, pure: 0, targets: [] };
  const [stored] = Object.values(log.records);
  const storeOf = recallAttribution => ({ attributionOf: attributionReaderOf({ recallAttribution }) });
  const target = { segment: 0, through: log.work.request.seq, seq: log.ask.seq };

  // Each consumer reads one kind of miss: all are the same null of the reader, which the judge takes as no evidence.
  assert.deepEqual(verdictsOfSource(log.open, {}), [[log.mixed.request.seq, 'other'], [log.work.request.seq, 'other']], 'the Source with no record');
  assert.deepEqual((await accessOver(log.open, storeOf(() => { throw new Error('the store is closed'); })).currentSettlement(SESSION)).activity, none, 'the current settlement with a store that throws');
  assert.deepEqual((await accessOver(log.closed, storeOf(() => ({ ...stored, v: 2 }))).settlement(SESSION, log.payload.seq)).activity, none, 'the settlement of a clear with a record of another version');
  assert.deepEqual(await accessOver(log.open, { records: {} }).settlementTarget(SESSION, target), { kind: 'not_target' }, 'a target with no record');

  const asked = [];
  const store = storeOf((sessionId, toolUseId) => { asked.push([sessionId, toolUseId]); return toolUseId === '2:1:f' ? stored : null; });
  assert.deepEqual((await accessOver(log.open, store).currentSettlement(SESSION)).activity, MIXED_ACTIVITY(log.ask, log.mixed.request, log.sealed), 'a store that holds it');
  assert.deepEqual(asked.every(([sessionId, toolUseId]) => sessionId === SESSION && toolUseId === '2:1:f'), true, 'asked by the session and the id of the call alone');
});

// ── The report the host prices from recall ───────────────────────────────────
// The first seal of each log cuts 1030 tokens to 620, which cost 120 together with its rebuild, so a step after it saves 410. Each log is read as the segment stands and as the clear that cut it off reads it, and the report both give is the one the formulas give of the evidence beside it.

const roundTrip = value => JSON.parse(JSON.stringify(value));
// 'abcdefghijkl' and 'abcdef' resident, at the 3.24 characters to a token of the model of these logs.
const COPY = 12 / 3.24;
const SHORT = 6 / 3.24;

// What the formulas price of the evidence the host read, said as the host sends it: the needed steps by hand (null is unknown, `Infinity` never), no adjustments, a recall that is null where there is none.
function pricedByTheFormulas({
  attempts, epoch, tailCalls, recall,
}) {
  const said = needed => (needed === null ? { state: 'unknown' } : needed === Infinity ? { state: 'never' } : { state: 'finite', steps: needed });
  const settled = settlement => ({
    epoch: settlement.epoch,
    count: settlement.count,
    steps: settlement.steps,
    saved: settlement.saved,
    cost: settlement.cost,
    rows: settlement.rows.map(row => ({ ...row, needed: said(row.needed) })),
  });
  const base = settlementForSegment(attempts, { epoch, tailCalls });
  const report = settlementWithRecall(base, recall);
  return { base: settled(base), report: { ...settled(report), recall: report.recall ?? null }, curve: paybackCurveOf(report) };
}

async function readsOf(events, keys = {}) {
  const cleared = clear('amber-falcon', { from: events[0], to: events.at(-1) });
  const closed = [...events, ...cleared.events];
  return [
    ['as it stands', await accessOver(events, keys).currentSettlement(SESSION), evidenceOver(events, keys)],
    ['cleared', await accessOver(closed, keys).settlement(SESSION, cleared.payload.seq), evidenceOver(closed, { cleared: cleared.payload.seq, ...keys })],
  ];
}

/** Each read of `events` carries the report of the formulas over the evidence the host read it from, and `check(answer, label)` is the log's own account of it. `keys` are the readers of Attribution Records (`records`) where a log reads files. */
async function assertReports(events, check, keys) {
  for (const [label, answer, evidence] of await readsOf(events, keys)) {
    const { base, report, curve } = answer;
    assert.deepEqual(roundTrip({ base, report, curve }), roundTrip(pricedByTheFormulas(evidence)), `${label}: what the formulas price of the evidence it was read from`);
    check(answer, label);
  }
}

test('a mixed request\'s Read Block error is no copy of anything: the copy one of its other calls returned stays resident behind it, the error text and a read that is no recall do not', async () => {
  const { ask, events } = opening();
  const file = id => ({ id, name: 'read', arguments: JSON.stringify({ file_path: 'a.js' }) });
  const other = { id: 'c', name: 'read', arguments: JSON.stringify({ file_path: 'b.js' }) };
  const texts = { a: 'abcdefghijkl', b: 'Error: every line of this read is already in your context, read something else instead.', c: 'the text of another file' };
  const mixed = stepOf({
    turn: 2, step: 1, calls: [readCall('a', ask.seq), file('b'), other], blocked: ['b'], answerOf: ({ id }) => toolResult({ turn: 2, step: 1, callId: id, text: texts[id], isError: id === 'b' }),
  });
  const work = stepOf({ turn: 2, step: 2, text: 'work' });

  await assertReports([...events, ...mixed.events, ...work.events], ({ activity, report }, label) => {
    assert.deepEqual(activity, { covered: true, judged: 2, pure: 0, targets: [] }, `${label}: the request that mixes is no pure one, so it is charged no request and has no target`);
    assert.deepEqual(report.recall, { requests: 0, overlap: 0, writes: COPY, withdrawn: 0, residence: COPY, cutCredit: 0, partial: false }, `${label}: the one copy stays resident behind the step after, and pays its write premium there`);
    assert.deepEqual([report.saved, report.cost], [820 - COPY, 120 + COPY], label);
  });
});

test('a pure recall request is charged its whole price net of the rebuild its seal counted and withdraws the saving of that step, and the copy it returned stays resident behind the ordinary step after it', async () => {
  const { ask, events } = opening();
  const recall = stepOf({ turn: 2, step: 1, calls: [readCall('a', ask.seq)] });
  const work = stepOf({ turn: 2, step: 2, text: 'work' });

  await assertReports([...events, ...recall.events, ...work.events], ({ activity, report, curve }, label) => {
    assert.equal(activity.pure, 1, label);
    assert.deepEqual(report.recall, { requests: 640, overlap: 20, writes: COPY, withdrawn: 410, residence: COPY, cutCredit: 0, partial: false }, label);
    assert.deepEqual([report.saved, report.cost], [820 - 410 - COPY, 740 + COPY], label);
    assert.deepEqual(curve.net, [0, -120, -740, 410 - COPY - 740 - COPY], `${label}: the request lands on its step, the copy's premium on the step after`);
  });
});

test('a recall copy the pruner replaces with a shorter text that is not empty stays resident at the size of that text', async () => {
  const { ask, events } = opening();
  const recall = stepOf({ turn: 2, step: 1, calls: [readCall('a', ask.seq)] });
  const work = stepOf({ turn: 2, step: 2, text: 'work' });
  const [original] = recall.answers;
  const prune = compactionPrune(original);
  const replacement = prunedResult(original, { text: 'abcdef' });
  const next = stepOf({ turn: 2, step: 3, text: 'more work' });

  await assertReports([...events, ...recall.events, ...work.events, prune, replacement, ...next.events], ({ report, curve }, label) => {
    assert.equal(report.recall.residence, COPY + SHORT, `${label}: the whole copy behind one step, the shorter one behind the next`);
    assert.equal(report.recall.writes, COPY, `${label}: the shorter text the pruner left in its place is no new copy`);
    assert.deepEqual([report.saved, report.cost], [1_230 - 410 - (COPY + SHORT), 740 + COPY], label);
    nearAll(curve.net, [0, -120, -740, 410 - COPY - 740 - COPY, 410 - COPY + 410 - SHORT - 740 - COPY], label);
  });
});

test('the next seal ends the tracking of a copy it moved out of the surface: nothing is resident behind it, and the copy is credited to that seal\'s cut', async () => {
  const { ask, events } = opening();
  const recall = stepOf({ turn: 2, step: 1, calls: [readCall('a', ask.seq)] });
  const work = stepOf({ turn: 2, step: 2, text: 'work' });
  const second = pricedSeal([...recall.events, ...work.events], 2);
  const post = stepOf({ turn: 3, step: 1, text: 'post' });

  await assertReports([...events, ...recall.events, ...work.events, ...second.events, ...post.events], ({ base, report }, label) => {
    assert.equal(report.recall.residence, COPY, `${label}: the step before the seal alone`);
    assert.ok(Math.abs(report.recall.cutCredit - COPY) < 1e-9, `${label}: the copy the seal took out is credited from its cut`);
    // The second seal cut 5 tokens, more than the 3.7 of the copy it took out: what is left of its cut takes 93 steps to pay back.
    assert.deepEqual([base.rows[1].cut, report.rows[1].needed, report.rows[1].gap], [5, { state: 'finite', steps: 93 }, 92], label);
    assert.ok(Math.abs(report.cost - (base.cost + report.recall.requests - report.recall.overlap + COPY)) < 1e-9, `${label}: the copy paid its premium at the step before the seal, whatever the seal later took out`);
  });
});

// ── The write premium of a recall copy ───────────────────────────────────────
// A copy a recall call returns is paid for once more, at its first residence: the request that first carries it writes it, which the base settlement, built from the recall-free run, has no counterpart of. The first seal of each log prices a ratio of 2, so the premium is the copy's own size.

const weightOf = answer => charsToTokens(answer.data.message.content[0].text, modelPolicyFor('deepseek-v4-pro').ctp);
const near = (actual, expected, message) => assert.ok(Math.abs(actual - expected) < 1e-9, `${message}: ${actual} is not ${expected}`);
const nearAll = (actual, expected, message) => {
  assert.equal(actual.length, expected.length, message);
  expected.forEach((value, at) => near(actual[at], value, `${message}, step ${at}`));
};

// The seal of these logs prunes two lines of a file and a skill; a read of the file's pruned lines and a reload of the skill are recalls, as an event read is.
const COPY_CARRIER = {
  changes: PRUNED_CARRIER.changes,
  data: { pruned: prunedRecordOf({ files: [{ path: PRUNED_FILE, tier: 'S', lines: PRUNED_LINES }], skills: [{ name: 'tidy' }] }) },
};
const grepCall = id => ({ id, name: 'grep', arguments: JSON.stringify({ pattern: 'x' }) });
const skillCall = id => ({ id, name: 'skill', arguments: JSON.stringify({ name: 'tidy' }) });
// One step answered as DSH answers it: a file read by the window of the pruned lines, a skill load by its content, an event read by the text `answer`, any other call by a text that is no copy of anything. It holds the `records` of the file reads, by `toolUseId`.
function answered({ turn, step, calls, answer = 'abcdefghijkl', ...rest }) {
  const answerOf = ({ id, name }) => {
    if (name === 'read') return readResult({ callId: id, turn, step, path: PRUNED_FILE, lines: PRUNED_LINES });
    if (name === 'skill') return skillResult({ callId: id, turn, step });
    return toolResult({ turn, step, callId: id, text: name === 'sw_event_read' ? answer : 'zzzzzzzzzzzz' });
  };
  const records = Object.fromEntries(calls.filter(({ name }) => name === 'read').map(({ id }) => [`${turn}:${step}:${id}`, recordOf({ read: [{ path: PRUNED_FILE, lines: PRUNED_LINES }] })]));
  return { ...stepOf({ turn, step, calls, answerOf, ...rest }), records };
}
// The records of the calls of `steps`, by `toolUseId`, as the one reader of a log's store.
const recordsOf = (...steps) => Object.assign({}, ...steps.map(step => step.records));

for (const [kind, callOf] of [
  ['an event read', ask => readCall('c', ask.seq)],
  ['a file reread', () => fileRead('c', PRUNED_FILE)],
  ['a skill reload', () => skillCall('c')],
]) {
  test(`the copy ${kind} returns in a request that mixes it pays its write premium at the first ordinary step that carries it, once, and the three places that tell it say the same`, async () => {
    const { ask, events } = opening({ carrier: COPY_CARRIER });
    const mixed = answered({ turn: 2, step: 1, calls: [callOf(ask), grepCall('o')] });
    const first = stepOf({ turn: 2, step: 2, text: 'work' });
    const second = stepOf({ turn: 2, step: 3, text: 'more work' });
    const log = [...events, ...mixed.events, ...first.events, ...second.events];
    const copy = weightOf(mixed.answers[0]);

    const keys = { records: mixed.records };
    assert.deepEqual(evidenceOver(log, keys).recall.steps, [
      { at: 3, seq: first.request.seq, resident: copy, fresh: copy, ratio: 2 },
      { at: 4, seq: second.request.seq, resident: copy, fresh: 0, ratio: 2 },
    ], 'the step that returned the copy carries none of it, the step after pays, the one after that does not');
    await assertReports(log, ({ report, curve }, label) => {
      assert.equal(report.recall.writes, copy, `${label}: the premium is the copy's size at the ratio less one`);
      assert.equal(report.recall.partial, false, label);
      near(report.cost, 120 + copy, `${label}: the cost`);
      // Each of the copy's two steps withdraws the saving of what it holds, and the premium lands once, on the first.
      nearAll(curve.net, [0, -120, 290, 700 - 2 * copy, 1_110 - 3 * copy], `${label}: the curve`);
    }, keys);

    // The seals' own rows are what the recall evidence makes of them without the premium.
    const evidence = evidenceOver(log, keys);
    const base = settlementForSegment(evidence.attempts, { epoch: evidence.epoch, tailCalls: evidence.tailCalls });
    const priced = settlementWithRecall(base, evidence.recall);
    const unpaid = settlementWithRecall(base, { ...evidence.recall, steps: evidence.recall.steps.map(({ fresh, ...step }) => step) });
    assert.deepEqual(priced.rows, unpaid.rows);
    near(priced.cost - unpaid.cost, copy, 'the premium is the whole of the difference');
  });
}

test('a copy that first resides in a pure recall step is not paid for there, nor at the ordinary step after it, and that step pays for the copy the pure step returned', async () => {
  const { ask, events } = opening();
  const mixed = stepOf({ turn: 2, step: 1, calls: [readCall('a', ask.seq), grepCall('o')], answer: 'abcdefghijkl' });
  const pure = stepOf({ turn: 2, step: 2, calls: [readCall('b', ask.seq)], answer: 'abcdef' });
  const work = stepOf({ turn: 2, step: 3, text: 'work' });
  const log = [...events, ...mixed.events, ...pure.events, ...work.events];
  const [held] = mixed.answers;
  const [returned] = pure.answers;

  assert.deepEqual(evidenceOver(log).recall.steps, [
    { at: 3, seq: pure.request.seq, usage: { input: 20, output: 5, cacheRead: 600, cacheWrite: 0 }, ratio: 2 },
    { at: 4, seq: work.request.seq, resident: weightOf(held) + weightOf(returned), fresh: weightOf(returned), ratio: 2 },
  ]);
  await assertReports(log, ({ report }, label) => {
    assert.equal(report.recall.writes, weightOf(returned), `${label}: the copy the pure step carried first is its price already`);
    assert.equal(report.recall.requests, 640, `${label}: the pure step pays its whole usage and nothing else`);
  });
});

test('a pure recall step with no usage has the copy it first carries unpaid, and the report says its recall cost is not whole', async () => {
  const { ask, events } = opening();
  const mixed = stepOf({ turn: 2, step: 1, calls: [readCall('a', ask.seq), grepCall('o')], answer: 'abcdefghijkl' });
  const pure = stepOf({ turn: 2, step: 2, calls: [readCall('b', ask.seq)], answer: 'abcdef', usage: null });
  const work = stepOf({ turn: 2, step: 3, text: 'work' });

  await assertReports([...events, ...mixed.events, ...pure.events, ...work.events], ({ report }, label) => {
    assert.deepEqual([report.recall.requests, report.recall.writes, report.recall.partial], [0, weightOf(pure.answers[0]), true], label);
  });
});

test('a copy the next committed seal takes into its range before any request carries it is paid for by none, and a seal that failed leaves it to the next ordinary step', async () => {
  const { ask, events } = opening();
  const mixed = stepOf({ turn: 2, step: 1, calls: [readCall('a', ask.seq), grepCall('o')] });
  const second = pricedSeal(mixed.events, 1);
  const post = stepOf({ turn: 3, step: 1, text: 'post' });
  const sealed = [...events, ...mixed.events, ...second.events, ...post.events];

  assert.equal(evidenceOver(sealed).recall, undefined, 'no request carries the copy, so none pays and none withdraws');
  assert.equal((await current(sealed)).report.recall, null);

  const lost = failedSeal(mixed.events);
  const work = stepOf({ turn: 3, step: 1, text: 'work' });
  const failed = [...events, ...mixed.events, ...lost.events, ...work.events];
  const copy = weightOf(mixed.answers[0]);

  assert.deepEqual(evidenceOver(failed).recall.steps, [{ at: 3, seq: work.request.seq, resident: copy, fresh: copy, ratio: 2 }]);
  await assertReports(failed, ({ report }, label) => assert.equal(report.recall.writes, copy, label));
});

test('a copy whose first step is none the report counts leaves its premium unpaid and the recall cost not whole, and a step the axis cannot place does the same', async () => {
  const { ask, events } = opening();
  const mixed = stepOf({ turn: 2, step: 1, calls: [readCall('a', ask.seq), grepCall('o')] });
  const copy = weightOf(mixed.answers[0]);
  // A request that holds no content is no counted step.
  const empty = stepOf({ turn: 2, step: 2 });
  const work = stepOf({ turn: 2, step: 3, text: 'work' });

  await assertReports([...events, ...mixed.events, ...empty.events, ...work.events], ({ report }, label) => {
    assert.deepEqual(report.recall, { requests: 0, overlap: 0, writes: 0, withdrawn: 0, residence: copy, cutCredit: 0, partial: true }, `${label}: the copy is carried on at the next step, which owes nothing`);
    assert.equal(report.cost, 120, label);
  });

  const placed = stepOf({ turn: 2, step: 2, text: 'work' });
  const log = [...events, ...mixed.events, ...placed.events];
  const lost = evidenceOver(log, { tailCalls: 7 });
  assert.deepEqual(lost.recall, { steps: [], cuts: [], partial: true });
  const unplaced = settlementWithRecall(settlementForSegment(lost.attempts, { epoch: lost.epoch, tailCalls: 7 }), lost.recall);
  assert.deepEqual([unplaced.recall.writes, unplaced.recall.partial], [0, true]);
});

test('a copy whose seal quoted no ratio is paid no premium and the report says its recall cost is not whole, the figures beside it unchanged', async () => {
  const { ask, events } = opening();
  const early = stepOf({ turn: 2, step: 1, text: 'early' });
  // A quote that gives its ratio as null still counts its steps; one without the ratio, or without a quote, counts none, so the copy's step is one earlier on the axis.
  for (const [kind, at, unquote] of [
    ['a ratio the quote gives as null', 4, () => {}],
    ['a quote that carries no ratio', 3, start => { delete start.data.quote.cRatio; }],
    ['a seal with no quote', 3, start => { delete start.data.quote; }],
  ]) {
    const second = pricedSeal(early.events, 1, { cRatio: null });
    unquote(second.start);
    const mixed = stepOf({ turn: 3, step: 1, calls: [readCall('a', ask.seq), grepCall('o')] });
    const work = stepOf({ turn: 3, step: 2, text: 'work' });
    const log = [...events, ...early.events, ...second.events, ...mixed.events, ...work.events];
    const copy = weightOf(mixed.answers[0]);

    assert.deepEqual(evidenceOver(log).recall.steps, [{ at, seq: work.request.seq, resident: copy, fresh: copy, ratio: null }], kind);
    await assertReports(log, ({ report, curve }, label) => {
      assert.deepEqual(report.recall, { requests: 0, overlap: 0, writes: 0, withdrawn: 0, residence: copy, cutCredit: 0, partial: true }, `${label}, ${kind}: the copy is credited its residence and pays nothing`);
      assert.equal(report.cost, 120, `${label}, ${kind}`);
      near(curve.net.at(-1) - curve.net.at(-2), 410 - copy, `${label}, ${kind}: the step is credited the residence and charged no premium`);
    });
  }
});

test('a copy pays at the ratio its own seal quoted, whatever a later seal quotes', async () => {
  const { ask, events } = opening();
  const mixed = stepOf({ turn: 2, step: 1, calls: [readCall('a', ask.seq), grepCall('o')] });
  const work = stepOf({ turn: 2, step: 2, text: 'work' });
  const second = pricedSeal([...mixed.events, ...work.events], 2, { cRatio: 3 });
  const post = stepOf({ turn: 3, step: 1, text: 'post' });
  const log = [...events, ...mixed.events, ...work.events, ...second.events, ...post.events];
  const copy = weightOf(mixed.answers[0]);

  assert.deepEqual(evidenceOver(log).recall.steps, [{ at: 3, seq: work.request.seq, resident: copy, fresh: copy, ratio: 2 }]);
  await assertReports(log, ({ report }, label) => assert.equal(report.recall.writes, copy, label));
});

// ── The pruned files and skills a recall read back ──────────────────────────
// A row is one seal's pruned file or skill: its origin the step the seal landed on, its dots the steps whose calls read it back. Each call that is a recall draws, whatever its request is; the table the call is judged against is read at the call's own answer, not at the end of the log.

const BLANKS = [[2, 'beta'], [3, ''], [4, ''], [5, ''], [6, 'gamma']];
const BLOCKED_TEXT = 'Error: every line of this read is already in your context, read something else instead.';
const fileRow = (seal, fields) => ({ kind: 'file', attempt: seal.start.seq, carrier: seal.carrier.seq, index: 0, path: PRUNED_FILE, ...fields });
// The pruned rows of the current settlement of `log`, over the records of the calls of `steps`.
const prunedRowsOf = async (log, ...steps) => (await accessOver(log, { records: recordsOf(...steps) }).currentSettlement(SESSION)).activity.pruned;
const blankCarrier = prunedCarrier({ files: [{ path: PRUNED_FILE, tier: 'S', lines: BLANKS }] });

test('a file read that is a recall makes a row at the seal that pruned the file, the origin the step of that seal, the dot the step of the read, the lines the pruned lines the window read back, and the rest of the activity is what it was', async () => {
  const { sealed, events } = opening({ carrier: PRUNED_CARRIER });
  const recall = rereadStep({ turn: 2, step: 1, calls: [fileRead('a', PRUNED_FILE)] });
  const work = stepOf({ turn: 2, step: 2, text: 'work' });
  const log = [...events, ...recall.events, ...work.events];

  const answer = await accessOver(log, { records: recall.records }).currentSettlement(SESSION);
  const { pruned, ...rest } = answer.activity;

  assert.deepEqual(pruned, [fileRow(sealed, { at: 1, reads: [{ at: 2, seq: recall.request.seq }], lines: [2, 3] })]);
  assert.deepEqual(rest, { covered: true, judged: 2, pure: 1, targets: [] });
  assert.equal(pruned[0].at, answer.report.rows.find(row => row.id === pruned[0].attempt).sealAt, 'the origin is the step the report says the seal landed on');
});

test('a call that is a recall draws its dot whatever its request is: one that mixes it with a call that is none is no pure request and still gives the dot', async () => {
  const { ask, sealed, events } = opening({ carrier: PRUNED_CARRIER });
  const mixed = rereadStep({ turn: 2, step: 1, calls: [fileRead('a', PRUNED_FILE), grepCall('o')] });
  const beside = rereadStep({ turn: 2, step: 2, calls: [fileRead('b', PRUNED_FILE), readCall('e', ask.seq)] });

  const { activity } = await accessOver([...events, ...mixed.events, ...beside.events], { records: recordsOf(mixed, beside) }).currentSettlement(SESSION);

  assert.deepEqual([activity.judged, activity.pure], [2, 1], 'the first request is none, the second pure');
  assert.deepEqual(activity.pruned, [fileRow(sealed, { at: 1, reads: [{ at: 2, seq: mixed.request.seq }, { at: 3, seq: beside.request.seq }], lines: [2, 3] })]);
});

test('a window that holds some of the pruned lines of one text gives the lowest line numbers of that text, as many as the window returned, whatever number the window gave them', async () => {
  const { sealed, events } = opening({ carrier: blankCarrier });
  const recall = rereadStep({ turn: 2, step: 1, calls: [fileRead('a', PRUNED_FILE)], lines: [[4, ''], [5, ''], [9, 'beta']] });

  assert.deepEqual(await prunedRowsOf([...events, ...recall.events], recall), [fileRow(sealed, { at: 1, reads: [{ at: 2, seq: recall.request.seq }], lines: [2, 3, 4] })]);
});

test('a file with hundreds of lines of one text gives the lowest numbers of that text the largest answer asked for, wherever the record lists them, and the line of another text the same window returned', async () => {
  // A blank line among every seven lines, one other text on each seventh, the record listing them from the last line to the first.
  const total = 700;
  const lines = Array.from({ length: total }, (_, index) => [total - index, (total - index) % 7 === 0 ? `row ${total - index}` : '']);
  const blanks = lines.map(([number]) => number).filter(number => number % 7 !== 0).sort((a, b) => a - b);
  const { sealed, events } = opening({ carrier: prunedCarrier({ files: [{ path: PRUNED_FILE, tier: 'S', lines }] }) });
  const few = rereadStep({ turn: 2, step: 1, calls: [fileRead('a', PRUNED_FILE)], lines: Array.from({ length: 5 }, (_, index) => [900 + index, '']) });
  const many = rereadStep({
    turn: 2, step: 2, calls: [fileRead('b', PRUNED_FILE)], lines: [...Array.from({ length: 40 }, (_, index) => [900 + index, '']), [950, 'row 21']],
  });
  const reads = [{ at: 2, seq: few.request.seq }, { at: 3, seq: many.request.seq }];

  assert.equal(blanks.length, 600, 'precondition: hundreds of lines of the one text');
  assert.deepEqual(await prunedRowsOf([...events, ...few.events, ...many.events], few, many), [fileRow(sealed, { at: 1, reads, lines: [...blanks.slice(0, 40), 21].sort((a, b) => a - b) })]);
});

test('two dots that each read one of the pruned lines of one text give that one line, and a dot that reads more of them gives the larger count', async () => {
  const { sealed, events } = opening({ carrier: blankCarrier });
  const one = rereadStep({ turn: 2, step: 1, calls: [fileRead('a', PRUNED_FILE)], lines: [[3, '']] });
  const other = rereadStep({ turn: 2, step: 2, calls: [fileRead('b', PRUNED_FILE)], lines: [[5, '']] });
  const reads = [{ at: 2, seq: one.request.seq }, { at: 3, seq: other.request.seq }];

  assert.deepEqual(await prunedRowsOf([...events, ...one.events, ...other.events], one, other), [fileRow(sealed, { at: 1, reads, lines: [3] })]);

  const wider = rereadStep({ turn: 2, step: 3, calls: [fileRead('c', PRUNED_FILE)], lines: [[3, ''], [4, '']] });
  assert.deepEqual(await prunedRowsOf([...events, ...one.events, ...other.events, ...wider.events], one, other, wider), [
    fileRow(sealed, { at: 1, reads: [...reads, { at: 4, seq: wider.request.seq }], lines: [3, 4] }),
  ]);
});

test('two calls of one step that read different pruned lines of one file are one dot and both lines, and two answers that read one text give the larger count, not their sum and not the later one alone', async () => {
  const { sealed, events } = opening({ carrier: blankCarrier });
  const stepOver = windows => rereadStep({ turn: 2, step: 1, calls: [fileRead('a', PRUNED_FILE), fileRead('b', PRUNED_FILE)], windows });

  const different = stepOver({ a: { lines: [[2, 'beta']] }, b: { lines: [[6, 'gamma']] } });
  assert.deepEqual(await prunedRowsOf([...events, ...different.events], different), [fileRow(sealed, { at: 1, reads: [{ at: 2, seq: different.request.seq }], lines: [2, 6] })]);

  // One answer reads two of the blank lines and a line of another text, the other one blank line: the step reads two blanks, not three and not one, whichever answer comes later.
  const wide = { lines: [[2, 'beta'], [3, ''], [4, '']] };
  const narrow = { lines: [[5, '']] };
  for (const windows of [{ a: wide, b: narrow }, { a: narrow, b: wide }]) {
    const over = stepOver(windows);
    assert.deepEqual((await prunedRowsOf([...events, ...over.events], over))[0].lines, [2, 3, 4]);
  }
});

test('a read the guard blocked has no window and makes no row, though its answer holds the window the read had, and its request beside a call that read lines gives only that call\'s', async () => {
  const { sealed, events } = opening({ carrier: PRUNED_CARRIER });
  const guarded = ({ turn, step, id }) => toolResult({
    callId: id, turn, step, text: BLOCKED_TEXT, isError: true, meta: { path: PRUNED_FILE, offset: 2, lines: PRUNED_LINES.map(([number, text]) => ({ number, text })), totalLines: 3 },
  });
  const blocked = stepOf({ turn: 2, step: 1, calls: [fileRead('a', PRUNED_FILE)], blocked: ['a'], answerOf: ({ id }) => guarded({ turn: 2, step: 1, id }) });
  const beside = stepOf({
    turn: 2, step: 2, calls: [fileRead('b', PRUNED_FILE), fileRead('c', PRUNED_FILE)], blocked: ['b'],
    answerOf: ({ id }) => (id === 'b' ? guarded({ turn: 2, step: 2, id }) : readResult({ callId: id, turn: 2, step: 2, path: PRUNED_FILE, lines: [[3, 'gamma']] })),
  });

  // The record a guarded read would have, had its window been attributed: the error answer is no original success, so nothing asks for it.
  const records = { '2:1:a': recordOf({ read: [{ path: PRUNED_FILE, lines: PRUNED_LINES }] }), '2:2:b': recordOf({ read: [{ path: PRUNED_FILE, lines: PRUNED_LINES }] }), '2:2:c': recordOf({ read: [{ path: PRUNED_FILE, lines: [[3, 'gamma']] }] }) };
  const alone = await accessOver([...events, ...blocked.events], { records }).currentSettlement(SESSION);
  assert.deepEqual([alone.activity.pure, alone.activity.pruned], [1, undefined], 'a request of blocked reads alone is a pure step and draws nothing');
  assert.deepEqual(await prunedRowsOf([...events, ...blocked.events, ...beside.events], { records }), [fileRow(sealed, { at: 1, reads: [{ at: 3, seq: beside.request.seq }], lines: [3] })]);
});

test('a read the judge does not take for a recall draws no dot: a window with a line no carrier named, a failed read though its record holds the pruned lines, and a read of lines a carrier wrote', async () => {
  const { events } = opening({ carrier: PRUNED_CARRIER });
  const unnamed = rereadStep({ turn: 2, step: 1, calls: [fileRead('a', PRUNED_FILE)], lines: [[2, 'beta'], [8, 'no carrier named this line']] });
  const failed = stepOf({ turn: 2, step: 2, calls: [fileRead('b', PRUNED_FILE)], isError: true, answer: 'Error: the file does not exist' });
  const carried = rereadStep({ turn: 2, step: 3, calls: [fileRead('c', PRUNED_FILE)], lines: [[1, 'alpha']] });

  const records = { ...recordsOf(unnamed, carried), '2:2:b': recordOf({ read: [{ path: PRUNED_FILE, lines: PRUNED_LINES }] }) };
  const { activity } = await accessOver([...events, ...unnamed.events, ...failed.events, ...carried.events], { records }).currentSettlement(SESSION);

  assert.equal(activity.pure, 0, 'precondition: none of the three is a recall');
  assert.equal(activity.pruned, undefined);
});

test('a row stands only on dots the axis places: a read on a step no range or tail counts makes no dot, and the row a placed dot makes keeps its origin where the counts are not proved', async () => {
  const { sealed, events } = opening({ carrier: PRUNED_CARRIER });
  const lost = rereadStep({ turn: 2, step: 1, calls: [fileRead('a', PRUNED_FILE)] });
  const plain = stepOf({ turn: 2, step: 2, text: 'between' });
  // A range whose counted steps are not the quote's leaves its steps unplaced.
  const second = pricedSeal([...lost.events, ...plain.events], 5);
  const placed = rereadStep({ turn: 3, step: 1, calls: [fileRead('b', PRUNED_FILE)], lines: [[3, 'gamma']] });
  const log = [...events, ...lost.events, ...plain.events, ...second.events, ...placed.events];

  const records = recordsOf(lost, placed);
  const { activity } = await accessOver(log, { records }).currentSettlement(SESSION);

  assert.equal(activity.covered, false, 'precondition: the counts are not proved');
  assert.deepEqual(activity.pruned, [fileRow(sealed, { at: 1, reads: [{ at: 7, seq: placed.request.seq }], lines: [3] })]);

  const lonely = [...events, ...lost.events, ...plain.events, ...second.events];
  assert.equal((await accessOver(lonely, { records }).currentSettlement(SESSION)).activity.pruned, undefined, 'a read no step carries makes no row');
});

test('a file the seals pruned in turn: a read before the second seal is the first seal\'s and one after it the second\'s, and a window that holds the lines of both gives each its dot', async () => {
  const first = opening({ carrier: PRUNED_CARRIER });
  const early = rereadStep({ turn: 2, step: 1, calls: [fileRead('a', PRUNED_FILE)], lines: [[2, 'beta']] });
  const plain = stepOf({ turn: 2, step: 2, text: 'between' });
  const second = pricedSeal([...early.events, ...plain.events], 2, { carrier: prunedCarrier({ files: [{ path: PRUNED_FILE, tier: 'A', lines: [[2, 'beta'], [4, 'delta']] }], write: [] }) });
  const after = rereadStep({ turn: 3, step: 1, calls: [fileRead('b', PRUNED_FILE)], lines: [[2, 'beta'], [3, 'gamma'], [4, 'delta']] });
  const log = [...first.events, ...early.events, ...plain.events, ...second.events, ...after.events];

  assert.deepEqual(await prunedRowsOf(log, early, after), [
    fileRow(first.sealed, { at: 1, reads: [{ at: 2, seq: early.request.seq }, { at: 4, seq: after.request.seq }], lines: [2, 3] }),
    fileRow(second, { at: 3, reads: [{ at: 4, seq: after.request.seq }], lines: [2, 4] }),
  ]);
});

test('a line a later carrier wrote has no seal: a read of it draws no dot for the seal that pruned it and its number is in no lines, though a read before the write keeps its dot', async () => {
  const first = opening({ carrier: PRUNED_CARRIER });
  const before = rereadStep({ turn: 2, step: 1, calls: [fileRead('a', PRUNED_FILE)], lines: [[3, 'gamma']] });
  const plain = stepOf({ turn: 2, step: 2, text: 'between' });
  const writes = prunedCarrier({ files: [], write: [[3, 'gamma']] });
  const rewritten = pricedSeal([...before.events, ...plain.events], 2, { carrier: writes });
  const after = rereadStep({ turn: 3, step: 1, calls: [fileRead('b', PRUNED_FILE)], lines: [[2, 'beta'], [3, 'gamma']] });

  // The first read took the line while the seal still had it, so the seal has it: the table is read at the answer, not at the end of the log.
  assert.deepEqual(await prunedRowsOf([...first.events, ...before.events, ...plain.events, ...rewritten.events, ...after.events], before, after), [
    fileRow(first.sealed, { at: 1, reads: [{ at: 2, seq: before.request.seq }, { at: 4, seq: after.request.seq }], lines: [2, 3] }),
  ]);

  // With no read before the write, the window reads one pruned line alone, and a window of the written line alone is no recall.
  const bare = stepOf({ turn: 2, step: 1, text: 'work' });
  const sealedBare = pricedSeal(bare.events, 1, { carrier: writes });
  const behind = rereadStep({ turn: 3, step: 1, calls: [fileRead('c', PRUNED_FILE)], lines: [[2, 'beta'], [3, 'gamma']] });
  const only = rereadStep({ turn: 3, step: 2, calls: [fileRead('e', PRUNED_FILE)], lines: [[3, 'gamma']] });
  const { activity } = await accessOver([...first.events, ...bare.events, ...sealedBare.events, ...behind.events, ...only.events], { records: recordsOf(behind, only) }).currentSettlement(SESSION);
  assert.deepEqual(activity.pruned, [fileRow(first.sealed, { at: 1, reads: [{ at: 3, seq: behind.request.seq }], lines: [2] })]);
  assert.equal(activity.pure, 1, 'the read of the written line alone is no recall');
});

for (const [why, calls] of [['a skill reload that is a recall', [skillCall('s')]], ['one made in a request that mixes it with a call that is none', [skillCall('s'), grepCall('o')]]]) {
  test(`${why} makes a skill row that names the skill, with the seal's origin and the dot of its step and no lines`, async () => {
    const { sealed, events } = opening({ carrier: prunedCarrier({ skills: [{ name: 'other' }, { name: 'tidy' }] }) });
    const reload = answered({ turn: 2, step: 1, calls });

    assert.deepEqual(await prunedRowsOf([...events, ...reload.events]), [
      { kind: 'skill', attempt: sealed.start.seq, carrier: sealed.carrier.seq, index: 1, name: 'tidy', at: 1, reads: [{ at: 2, seq: reload.request.seq }] },
    ]);
  });
}

test('a skill a later carrier wrote is read back no more: its reload draws no dot for the seal that pruned it, and one before the write keeps it', async () => {
  const first = opening({ carrier: prunedCarrier({ skills: [{ name: 'tidy' }] }) });
  const before = answered({ turn: 2, step: 1, calls: [skillCall('s')] });
  const rewritten = pricedSeal(before.events, 1, { carrier: { changes: { paths: [], skills: [{ name: 'tidy', text: 'Tidy the module.' }] }, data: {} } });
  const after = answered({ turn: 3, step: 1, calls: [skillCall('t')] });

  const rows = await prunedRowsOf([...first.events, ...before.events, ...rewritten.events, ...after.events]);

  assert.deepEqual(rows.map(row => [row.name, row.reads.map(read => read.seq)]), [['tidy', [before.request.seq]]]);
});

test('a segment with no committed seal has no pruned rows, and one whose reads found nothing a seal pruned has none either', async () => {
  const plain = stepOf({ turn: 1, step: 1, text: 'only' });
  assert.equal(evidenceOver(plain.events).activity, undefined);

  const { ask, events } = opening({ carrier: PRUNED_CARRIER });
  const event = stepOf({ turn: 2, step: 1, calls: [readCall('a', ask.seq)] });
  assert.equal((await accessOver([...events, ...event.events]).currentSettlement(SESSION)).activity.pruned, undefined);
});
