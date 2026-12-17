// The recall feed (`lib/inner-seal/recall-feed.js`): the judge driven from neutral entries, the request it judged related to its main call, and the bill of a recall request, with the lookups a cold reader makes of the samples it keeps.
import test from 'node:test';
import assert from 'node:assert/strict';

import { createRecallFeed } from '../lib/inner-seal/recall-feed.js';
import { fingerprintsOf } from '../lib/carrier-state-table.js';
import { recordOf, unprinted, vacated } from './helpers/attribution-records.js';

const NO_CHANGE = { written: [], skills: [], pruned: { files: [], skills: [] } };
const FILE = '/repo/a.js';
// A carrier that wrote the first line of a file and pruned two of its lines.
const PRUNING = { written: [{ path: FILE, lines: ['alpha'] }], skills: [], pruned: { files: [{ path: FILE, lines: ['beta', 'gamma'] }], skills: ['tidy'] } };
// 600 tokens read from the cache and 20 uncached: at the price ratio 2 they cost 600 + 2·20.
const USAGE = { input: 20, output: 5, cacheRead: 600, cacheWrite: 0 };
const COST = 640;
const PREMIUM = 20;

// A log of entries: `add` stamps each with the next seq, so that they run in log order.
function logOf() {
  let next = 0;
  const entries = [];
  const add = (fields = {}) => {
    const entry = { seq: next, ...fields };
    next += 1;
    entries.push(entry);
    return entry;
  };
  const seal = ({ ratio = 2, carrier = NO_CHANGE } = {}) => {
    const attempt = add({ attempt: { ratio } });
    const call = add({ call: { attempt: attempt.seq } });
    return add({ commit: { call: call.seq }, carrier });
  };
  const request = ({ step = '1:1', calls = [], usage = USAGE } = {}) => add({ request: { step, usage, calls } });
  const read = (target, id = 'a') => ({ id, event: target.seq });
  const dispatch = (call, step = '1:1') => add({ dispatch: { step, callId: call.id } });
  const answer = (call, step = '1:1', fields = {}) => add({ result: { step, callId: call.id, toolUseId: `${step}:${call.id}`, ...fields } });
  return { entries, add, seal, request, read, dispatch, answer };
}

// Every entry of `entries` fed to one feed, the feed and what each push answered in order.
function feedOver(entries, options) {
  const feed = createRecallFeed(options);
  return { feed, out: entries.map(entry => feed.push(entry)) };
}
const statedOf = ({ out }, entry, entries) => out[entries.indexOf(entry)].stated;

test('an entry that touches no request states nothing and gives no touched; a request gives its sample and the dispatch and answer of its call give the call too', () => {
  const log = logOf();
  const ask = log.add();
  log.seal();
  const call = log.read(ask);
  const request = log.request({ calls: [call] });
  const dispatch = log.dispatch(call);
  const answer = log.answer(call);
  const { out } = feedOver(log.entries);
  const at = entry => out[log.entries.indexOf(entry)];

  assert.deepEqual(at(ask), { stated: [], sealed: false, seal: null });
  assert.equal('touched' in at(ask), false);
  assert.equal(at(request).touched.sample.seq, request.seq);
  assert.equal('call' in at(request).touched, false);
  assert.equal(at(dispatch).touched.call.dispatched, true);
  assert.equal(at(dispatch).touched.sample, at(request).touched.sample, 'the sample the judge keeps current');
  assert.equal(at(answer).touched.call.resulted, true);
});

test('a carrier entry that completes a seal reports sealed and the seal, and the judge reads it as sealed whatever the entry says: a request after it is judged and one before is not', () => {
  const log = logOf();
  const ask = log.add();
  const before = log.request({ step: '1:1' });
  const sealed = log.seal();
  const after = log.request({ step: '1:2', calls: [log.read(ask)] });
  const { out } = feedOver(log.entries);
  const at = entry => out[log.entries.indexOf(entry)];

  assert.deepEqual(at(sealed).sealed, true);
  assert.deepEqual(at(sealed).seal, { carrier: sealed.seq, ratio: 2 });
  assert.deepEqual(at(before).stated, [], 'a request no seal precedes states nothing');
  assert.equal(at(before).touched.sample.sealed, false);
  assert.equal(at(after).touched.sample.sealed, true);
  assert.deepEqual(at(after).stated, [{ seq: after.seq, recall: { net: null }, verdict: 'unknown' }]);
});

test('a request that is none states its verdict and no bill, and a request with no call is none; a call of another tool is unknown until its answer, which, where it attributes no file line, makes it none', () => {
  const log = logOf();
  log.seal();
  const plain = log.request({ step: '1:1' });
  const grep = log.request({ step: '1:2', calls: [{ id: 'g' }] });
  const answer = log.answer({ id: 'g' }, '1:2', { ok: true });
  const run = feedOver(log.entries);

  assert.deepEqual(statedOf(run, plain, log.entries), [{ seq: plain.seq, recall: null, verdict: 'other' }]);
  assert.deepEqual(statedOf(run, grep, log.entries), [{ seq: grep.seq, recall: { net: null }, verdict: 'unknown' }]);
  assert.deepEqual(statedOf(run, answer, log.entries), [{ seq: grep.seq, recall: null, verdict: 'other' }]);
});

test('a request that may still prove a recall states a bill of null and the verdict unknown, and the dispatch of its call states the request it belongs to as pure with the bill of its usage', () => {
  const log = logOf();
  const ask = log.add();
  log.seal();
  const post = log.request({ step: '1:1' });
  const call = log.read(ask);
  const request = log.request({ step: '1:2', calls: [call] });
  const dispatch = log.dispatch(call, '1:2');
  const run = feedOver(log.entries);

  assert.deepEqual(statedOf(run, request, log.entries), [{ seq: request.seq, recall: { net: null }, verdict: 'unknown' }]);
  assert.deepEqual(statedOf(run, dispatch, log.entries), [{ seq: request.seq, recall: { net: COST }, verdict: 'pure' }]);
  assert.equal(statedOf(run, post, log.entries)[0].verdict, 'other');
});

test('the first main call behind a seal pays net of the rebuild premium, however late its call is proved, and a later call of the seal pays the whole bill', () => {
  const log = logOf();
  const ask = log.add();
  log.seal();
  const call = log.read(ask);
  const first = log.request({ step: '1:1', calls: [call] });
  const dispatched = log.dispatch(call, '1:1');
  const second = log.request({ step: '1:2', calls: [log.read(ask, 'b')] });
  const proved = log.dispatch({ id: 'b' }, '1:2');
  const run = feedOver(log.entries);

  assert.deepEqual(statedOf(run, first, log.entries), [{ seq: first.seq, recall: { net: null }, verdict: 'unknown' }]);
  assert.deepEqual(statedOf(run, dispatched, log.entries), [{ seq: first.seq, recall: { net: COST - PREMIUM }, verdict: 'pure' }]);
  assert.deepEqual(statedOf(run, proved, log.entries), [{ seq: second.seq, recall: { net: COST }, verdict: 'pure' }]);
});

test('the first main call is the post of the seal that stood when it was issued, though a request that is none comes first behind an earlier seal: each seal has its own', () => {
  const log = logOf();
  const ask = log.add();
  log.seal();
  log.request({ step: '1:1' });
  log.seal({ ratio: 3 });
  const call = log.read(ask);
  const request = log.request({ step: '1:2', calls: [call] });
  const dispatch = log.dispatch(call, '1:2');
  const run = feedOver(log.entries);

  // 600 + 3·20, less the premium (3 − 1)·20 of the second seal.
  assert.deepEqual(statedOf(run, dispatch, log.entries), [{ seq: request.seq, recall: { net: 600 + 3 * 20 - 2 * 20 }, verdict: 'pure' }]);
});

test('a request keeps the seal it was issued under: the dispatch that proves it after a later seal is priced at the ratio and the post of its own', () => {
  const log = logOf();
  const ask = log.add();
  log.seal();
  log.request({ step: '1:1' });
  const call = log.read(ask);
  const request = log.request({ step: '1:2', calls: [call] });
  log.seal({ ratio: 5 });
  const dispatch = log.dispatch(call, '1:2');
  const run = feedOver(log.entries);

  assert.deepEqual(statedOf(run, request, log.entries), [{ seq: request.seq, recall: { net: null }, verdict: 'unknown' }]);
  // The first seal recorded the price ratio 2: 600 cached and 20 uncached tokens cost 600 + 2·20, where the later seal's ratio 5 would make it 700.
  assert.deepEqual(statedOf(run, dispatch, log.entries), [{ seq: request.seq, recall: { net: COST }, verdict: 'pure' }]);
});

test('the first request that follows a seal is its post, and the request of a later seal pays the premium of that seal, not of the one before', () => {
  const log = logOf();
  const ask = log.add();
  log.seal();
  const call = log.read(ask);
  const request = log.request({ step: '1:1', calls: [call] });
  log.seal({ ratio: 5 });
  const dispatch = log.dispatch(call, '1:1');
  const run = feedOver(log.entries);

  assert.deepEqual(statedOf(run, dispatch, log.entries), [{ seq: request.seq, recall: { net: COST - PREMIUM }, verdict: 'pure' }]);
});

test('a recall whose usage is missing, or whose seal recorded no trusted price ratio, is a recall of a bill unknown', () => {
  const stateOf = ({ ratio, usage }) => {
    const log = logOf();
    const ask = log.add();
    log.seal({ ratio });
    const call = log.read(ask);
    log.request({ step: '1:1' });
    const request = log.request({ step: '1:2', calls: [call], usage });
    const dispatch = log.dispatch(call, '1:2');
    return { request, stated: statedOf(feedOver(log.entries), dispatch, log.entries) };
  };

  for (const fields of [{ ratio: 2, usage: null }, { ratio: null }, { ratio: 0 }, { ratio: -1 }, { ratio: Number.NaN }, { ratio: Number.POSITIVE_INFINITY }]) {
    const { request, stated } = stateOf(fields);
    assert.deepEqual(stated, [{ seq: request.seq, recall: { net: null }, verdict: 'pure' }], JSON.stringify(fields));
  }
});

test('a recall whose bill net of the premium is negative, or no finite number, is a recall of a bill unknown', () => {
  const unknownFor = (usage) => {
    const log = logOf();
    const ask = log.add();
    log.seal({ ratio: 2 });
    const call = log.read(ask);
    const request = log.request({ step: '1:1', calls: [call], usage });
    const dispatch = log.dispatch(call, '1:1');
    return [statedOf(feedOver(log.entries), dispatch, log.entries), request.seq];
  };
  // A usage that reports a negative cache read: the bill 2·20 − 100 is below the premium of the post.
  const [negative, negativeSeq] = unknownFor({ input: 20, output: 0, cacheRead: -100, cacheWrite: 0 });
  assert.deepEqual(negative, [{ seq: negativeSeq, recall: { net: null }, verdict: 'pure' }]);
  // Finite inputs whose bill overflows to Infinity: the net is no finite number.
  const [overflow, overflowSeq] = unknownFor({ input: Number.MAX_VALUE, output: 0, cacheRead: 0, cacheWrite: 0 });
  assert.deepEqual(overflow, [{ seq: overflowSeq, recall: { net: null }, verdict: 'pure' }]);
});

test('an epoch start clears the latest request: the answer of a request of the epoch before touches nothing and states nothing', () => {
  const log = logOf();
  const ask = log.add();
  log.seal();
  const call = log.read(ask);
  log.request({ step: '1:1', calls: [call] });
  log.add({ epochStart: true });
  const dispatch = log.dispatch(call, '1:1');
  const run = feedOver(log.entries);

  assert.deepEqual(statedOf(run, dispatch, log.entries), []);
  assert.equal('touched' in run.out[log.entries.indexOf(dispatch)], false);
});

test('a request and its bill are the epoch\'s: after an epoch start a request is judged by the seal of the new epoch alone and the post of that seal is its first request', () => {
  const log = logOf();
  const old = log.add();
  log.seal({ ratio: 2 });
  log.request({ step: '1:1', calls: [log.read(old)] });
  log.add({ epochStart: true });
  const ask = log.add();
  const unsealed = log.request({ step: '2:1', calls: [log.read(ask, 'u')] });
  log.seal({ ratio: 4 });
  const call = log.read(ask);
  const request = log.request({ step: '2:2', calls: [call] });
  const dispatch = log.dispatch(call, '2:2');
  const run = feedOver(log.entries);

  assert.deepEqual(statedOf(run, unsealed, log.entries), []);
  // 600 + 4·20, less the premium 3·20 of the new epoch's seal: its first request is this one.
  assert.deepEqual(statedOf(run, dispatch, log.entries), [{ seq: request.seq, recall: { net: 600 + 4 * 20 - 3 * 20 }, verdict: 'pure' }]);
});

test('a block record makes its call a recall though it was none at once, and the entry that carries it states the request pure', () => {
  const log = logOf();
  log.seal();
  const call = { id: 'a', skill: 'tidy' };
  log.request({ step: '1:1' });
  const request = log.request({ step: '1:2', calls: [call] });
  const block = log.add({ block: { step: '1:2', callId: 'a' } });
  const run = feedOver(log.entries);

  assert.deepEqual(statedOf(run, request, log.entries), [{ seq: request.seq, recall: null, verdict: 'other' }], 'a skill no carrier pruned is none at once');
  assert.deepEqual(statedOf(run, block, log.entries), [{ seq: request.seq, recall: { net: COST }, verdict: 'pure' }]);
});

// ── The evidence of a call of another tool: its Attribution Record ───────────

// The records of the log's answers by the key the feed asks them by, and the keys it asked.
function recordsOf(records) {
  const asked = [];
  return { asked, recordOf: (toolUseId) => { asked.push(toolUseId); return records.get(toolUseId) ?? null; } };
}

// A log whose seal pruned `beta` and `gamma` of a file and carried `alpha`, one request of one call of another tool, answered as `fields` say.
function readLog(fields = { ok: true }) {
  const log = logOf();
  log.seal({ carrier: PRUNING });
  const call = { id: 'f' };
  log.request({ step: '1:1' });
  const request = log.request({ step: '1:2', calls: [call] });
  const dispatch = log.dispatch(call, '1:2');
  const answer = log.answer(call, '1:2', fields);
  return { log, request, dispatch, answer, key: '1:2:f' };
}
const returning = (...lines) => recordOf({ read: [{ path: FILE, lines }] });

test('a call of another tool is a recall by its answer when its Attribution Record returned only lines the carriers named and one of them was pruned, and the record is asked at the answer by the key the answer carries', () => {
  const { log, request, dispatch, answer, key } = readLog();
  const { asked, recordOf: ask } = recordsOf(new Map([[key, returning('beta', 'alpha', 'gamma')]]));
  const run = feedOver(log.entries, { recordOf: ask });

  assert.deepEqual(statedOf(run, request, log.entries), [{ seq: request.seq, recall: { net: null }, verdict: 'unknown' }], 'unknown before its answer');
  assert.deepEqual(statedOf(run, dispatch, log.entries), [{ seq: request.seq, recall: { net: null }, verdict: 'unknown' }], 'and when dispatched');
  assert.deepEqual(statedOf(run, answer, log.entries), [{ seq: request.seq, recall: { net: COST }, verdict: 'pure' }]);
  assert.deepEqual(asked, [key]);
});

test('a call whose record is missing, empty, short of a fingerprint, with a line no carrier named, only carried lines or a line it sent too is none by its answer', () => {
  const cases = [
    ['no record', undefined],
    ['an empty record', recordOf()],
    ['a line with no fingerprint', recordOf({ read: [{ path: FILE, lines: ['beta', unprinted('gamma')] }] })],
    ['a line no carrier named', returning('beta', 'other')],
    ['only a carried line', returning('alpha')],
    ['a read of a pruned line and a write', recordOf({ read: [{ path: FILE, lines: ['beta'] }], write: [{ path: FILE, lines: ['alpha'] }] })],
    ['a line it moved and none it returned', recordOf({ read: [{ path: FILE, lines: [vacated(), { moved: 'beta' }] }] })],
  ];

  for (const [name, record] of cases) {
    const { log, answer, key, request } = readLog();
    const run = feedOver(log.entries, { recordOf: recordsOf(new Map(record === undefined ? [] : [[key, record]])).recordOf });
    assert.deepEqual(statedOf(run, answer, log.entries), [{ seq: request.seq, recall: null, verdict: 'other' }], name);
  }
});

test('a feed given no recordOf finds no record for any answer: a call of another tool is none', () => {
  const { log, answer, request } = readLog();
  const run = feedOver(log.entries);

  assert.deepEqual(statedOf(run, answer, log.entries), [{ seq: request.seq, recall: null, verdict: 'other' }]);
});

test('the record is asked only for the answer that can settle a call of another tool: an answer not `ok`, a skill load, an event read, a call a seal did not precede and a second answer of a call ask none', () => {
  const log = logOf();
  const ask = log.add();
  log.request({ step: '1:1', calls: [{ id: 'early' }] });
  log.answer({ id: 'early' }, '1:1', { ok: true });
  log.seal({ carrier: PRUNING });
  log.request({ step: '1:2', calls: [{ id: 'bad' }, { id: 'good' }, { id: 'tidy', skill: 'tidy' }, log.read(ask, 'e')] });
  log.answer({ id: 'bad' }, '1:2');
  log.answer({ id: 'tidy' }, '1:2', { ok: true });
  log.answer({ id: 'e' }, '1:2', { ok: true });
  log.answer({ id: 'good' }, '1:2', { ok: true });
  log.answer({ id: 'good' }, '1:2', { ok: true });
  const { asked, recordOf: asking } = recordsOf(new Map());
  feedOver(log.entries, { recordOf: asking });

  assert.deepEqual(asked, ['1:2:good'], 'the first ok answer of a call of another tool of a request a seal precedes, once');
});

test('the record is read when the answer arrives, and what the judge settled by it stays: a record that changes afterwards changes no call', () => {
  const { log, answer, request, key } = readLog();
  const held = new Map();
  const before = log.entries.slice(0, log.entries.indexOf(answer));
  const run = feedOver(before, { recordOf: recordsOf(held).recordOf });
  held.set(key, returning('beta'));

  assert.deepEqual(run.feed.push(answer).stated, [{ seq: request.seq, recall: { net: COST }, verdict: 'pure' }], 'the record that is there when the answer arrives');
  held.set(key, returning('alpha'));
  assert.deepEqual(run.feed.push({ ...answer, seq: answer.seq + 1 }).stated, [{ seq: request.seq, recall: { net: COST }, verdict: 'pure' }], 'a second answer of the call settles nothing');
});

test('with retain, the call a recall settled keeps the pruned lines its answer returned and the seal that pruned them, and a skill load that recalls keeps its seal', () => {
  const log = logOf();
  const pruning = log.seal({ carrier: PRUNING });
  log.request({ step: '1:1' });
  log.request({ step: '1:2', calls: [{ id: 'f' }, { id: 't', skill: 'tidy' }] });
  log.answer({ id: 'f' }, '1:2', { ok: true });
  log.answer({ id: 't' }, '1:2', { ok: true });
  const { feed } = feedOver(log.entries, { retain: true, recordOf: recordsOf(new Map([['1:2:f', returning('gamma', 'alpha')]])).recordOf });

  assert.deepEqual(feed.callOf('1:2', 'f').reads, [{ seal: pruning.seq, path: FILE, fingerprint: fingerprintsOf(['gamma'])[0], rows: 1 }]);
  assert.equal(feed.callOf('1:2', 't').seal, pruning.seq);
});

// ── What a cold reader asks after the log ────────────────────────────────────

test('with retain, the feed answers the verdict of each main call at the cut: pure, other and unknown, and null for a request no seal precedes, a seq that is no request and a seq never pushed', () => {
  const log = logOf();
  const ask = log.add();
  const unsealed = log.request({ step: '1:1' });
  log.seal();
  const pure = log.request({ step: '1:2', calls: [log.read(ask, 'p')] });
  const dispatch = log.dispatch({ id: 'p' }, '1:2');
  const other = log.request({ step: '1:3', calls: [{ id: 'g' }] });
  log.answer({ id: 'g' }, '1:3', { ok: true });
  const unknown = log.request({ step: '1:4', calls: [log.read(ask, 'u')] });
  const { feed } = feedOver(log.entries, { retain: true });

  assert.equal(feed.verdictOf(pure.seq), 'pure');
  assert.equal(feed.verdictOf(other.seq), 'other');
  assert.equal(feed.verdictOf(unknown.seq), 'unknown');
  assert.equal(feed.verdictOf(unsealed.seq), null);
  assert.equal(feed.verdictOf(ask.seq), null);
  assert.equal(feed.verdictOf(dispatch.seq), null);
  assert.equal(feed.verdictOf(-1), null);
});

test('with retain, the verdict and the call are those of the log read to the cut: the dispatch and the answer that come after a request reach what the feed keeps of it', () => {
  const log = logOf();
  const ask = log.add();
  log.seal();
  const request = log.request({ step: '1:1', calls: [log.read(ask, 'p')] });
  const { feed } = feedOver(log.entries, { retain: true });

  assert.equal(feed.verdictOf(request.seq), 'unknown');
  assert.equal(feed.callOf('1:1', 'p').dispatched, false);

  feed.push(log.dispatch({ id: 'p' }, '1:1'));
  assert.equal(feed.verdictOf(request.seq), 'pure');
  assert.equal(feed.callOf('1:1', 'p').dispatched, true);
  feed.push(log.answer({ id: 'p' }, '1:1'));
  assert.equal(feed.callOf('1:1', 'p').resulted, true);
});

test('with retain, a later request of the same step and call id is the call callOf answers, and the calls of other requests stay', () => {
  const log = logOf();
  const ask = log.add();
  log.seal();
  log.request({ step: '1:1', calls: [log.read(ask, 'x')] });
  log.request({ step: '1:2', calls: [{ id: 'y' }] });
  log.request({ step: '1:1', calls: [{ id: 'x' }] });
  const { feed } = feedOver(log.entries, { retain: true });

  assert.equal(feed.callOf('1:1', 'x').kind, 'other', 'the later request of the same step and call id');
  assert.equal(feed.callOf('1:2', 'y').kind, 'other');
  assert.equal(feed.callOf('1:1', 'y'), undefined, 'a call id of another step');
  assert.equal(feed.callOf('1:3', 'x'), undefined);
});

test('callOf takes the step and the call id as two keys: one call id in two steps are two calls, and two pairs that join to one text are two calls', () => {
  const log = logOf();
  const ask = log.add();
  log.seal();
  log.request({ step: '1:1', calls: [log.read(ask, 'same')] });
  log.request({ step: '1:2', calls: [{ id: 'same' }] });
  log.request({ step: 'a:b', calls: [log.read(ask, 'c')] });
  log.request({ step: 'a', calls: [{ id: 'b:c' }] });
  const { feed } = feedOver(log.entries, { retain: true });

  assert.equal(feed.callOf('1:1', 'same').kind, 'event');
  assert.equal(feed.callOf('1:2', 'same').kind, 'other');
  assert.equal(feed.callOf('a:b', 'c').kind, 'event');
  assert.equal(feed.callOf('a', 'b:c').kind, 'other');
  assert.equal(feed.callOf('a:b', 'b:c'), undefined);
  assert.equal(feed.callOf('a', 'c'), undefined);
});

test('with retain, an epoch start drops the samples of the epoch before it: no verdict and no call of an older request is answered', () => {
  const log = logOf();
  const old = log.add();
  log.seal();
  const before = log.request({ step: '1:1', calls: [log.read(old, 'p')] });
  log.add({ epochStart: true });
  const ask = log.add();
  log.seal();
  const after = log.request({ step: '2:1', calls: [log.read(ask, 'q')] });
  const { feed } = feedOver(log.entries, { retain: true });

  assert.equal(feed.verdictOf(before.seq), null);
  assert.equal(feed.callOf('1:1', 'p'), undefined);
  assert.equal(feed.verdictOf(after.seq), 'unknown');
  assert.equal(feed.callOf('2:1', 'q').kind, 'event');
});

test('without retain, no verdict and no call is answered, whatever the feed has judged', () => {
  const log = logOf();
  const ask = log.add();
  log.seal();
  const request = log.request({ step: '1:1', calls: [log.read(ask, 'p')] });
  const { feed } = feedOver(log.entries);

  assert.equal(feed.verdictOf(request.seq), null);
  assert.equal(feed.callOf('1:1', 'p'), undefined);
});
