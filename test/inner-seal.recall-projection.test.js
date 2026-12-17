// The recall projection (`lib/inner-seal/recall-projection.js`): the recall feed driven by the lane of a frame, and the classification of each request it states as facts at the places of the frame's observations. The entries and the observations are written by hand, so no harness and no measurement is under test.
import test from 'node:test';
import assert from 'node:assert/strict';

import { createRecallProjection } from '../lib/inner-seal/recall-projection.js';
import { createRecallFeed } from '../lib/inner-seal/recall-feed.js';
import { recordOf } from './helpers/attribution-records.js';

const NO_CHANGE = { written: [], skills: [], pruned: { files: [], skills: [] } };
const FILE = '/repo/a.js';
// A carrier that wrote the first line of a file and pruned two of its lines.
const PRUNING = { written: [{ path: FILE, lines: ['alpha'] }], skills: [], pruned: { files: [{ path: FILE, lines: ['beta', 'gamma'] }], skills: [] } };
// 600 tokens read from the cache and 20 uncached: at the price ratio 2 they cost 600 + 2·20, net of the 20 the seal paid for the call behind it.
const USAGE = { input: 20, output: 5, cacheRead: 600, cacheWrite: 0 };
const NET = 620;

// A log of entries in log order: `add` stamps each with the next seq.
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
  const dispatch = (call, step = '1:1') => add({ dispatch: { step, callId: call.id } });
  const answer = (call, step = '1:1', fields = {}) => add({ result: { step, callId: call.id, toolUseId: `${step}:${call.id}`, ...fields } });
  return { entries, add, seal, request, dispatch, answer };
}

const observation = (type, sourceOrdinal) => ({ type, sourceOrdinal });
// The batch an entry's event makes: a request its `main-call` and `usage`, an answer its `tool-result`, any other event none.
const batchOf = ({ seq, request, result }) => (request !== undefined ? [observation('main-call', seq), observation('usage', seq)]
  : result !== undefined ? [observation('tool-result', seq)] : null);
const batchesOf = entries => entries.map(batchOf).filter(batch => batch !== null);
const frameOf = (transition, entries, batches = batchesOf(entries)) => ({ transition, batches, lane: entries });

const fact = (seq, verdict, recall) => ({ kind: 'recall', seq, recall, verdict });

// The completion the surface projection states of a call, at the ordinal of the observation that completes it.
const completion = (at, toolUseId, record) => ({ kind: 'completion', at, toolUseId, record });
// The record of a call that returned the two lines the seal of `PRUNING` pruned.
const PRUNED_READ = recordOf({ read: [{ path: FILE, lines: ['beta', 'gamma'] }] });

// Where a plan puts its facts: `'lead'` ahead of the first observation, or the `[batch, index]` of the observation they follow, in order, the places with no fact left out.
function placed(plan, batches) {
  const places = [];
  if (plan.lead.length > 0) places.push(['lead', plan.lead]);
  batches.forEach((batch, b) => batch.forEach((_, i) => {
    const facts = plan.after(b, i);
    if (facts.length > 0) places.push([[b, i], facts]);
  }));
  return places;
}

// One frame staged and committed, over the plan the surface staged of it, which holds the `completions` it states.
function take(projection, frame, completions = []) {
  const plan = projection.stage(frame, { facts: completions });
  plan.commit();
  return placed(plan, frame.batches);
}

// A seal with a call of a tool behind it whose answer returned two pruned lines, as its Attribution Record says: the request is unknown until the answer, and pure after it, the completion standing at the ordinal of the answer.
function fileLog() {
  const log = logOf();
  log.add();
  log.seal({ carrier: PRUNING });
  const call = { id: 'f' };
  const request = log.request({ calls: [call] });
  const answer = log.answer(call, '1:1', { ok: true });
  return { log, request, answer, completions: [completion(answer.seq, '1:1:f', PRUNED_READ)] };
}

// A seal with a read of an event behind it: the request is unknown, and the dispatch of its call proves it.
function eventLog() {
  const log = logOf();
  const ask = log.add();
  log.seal();
  const call = { id: 'a', event: ask.seq };
  const request = log.request({ calls: [call] });
  const dispatch = log.dispatch(call);
  const answer = log.answer(call);
  return { log, ask, request, dispatch, answer, call };
}

test('a fact stands after the last observation whose ordinal is not above the seq of its entry, and ahead of the first observation where there is none', () => {
  const { log, request, answer, completions } = fileLog();
  const lane = log.entries;
  const frame = frameOf('replace', lane);
  const projection = createRecallProjection();
  const places = take(projection, frame, completions);

  assert.deepEqual(frame.batches.map(batch => batch.map(({ sourceOrdinal }) => sourceOrdinal)), [[request.seq, request.seq], [answer.seq]]);
  assert.deepEqual(places, [
    [[0, 1], [fact(request.seq, 'unknown', { net: null })]],
    [[1, 0], [fact(request.seq, 'pure', { net: NET })]],
  ], 'the request states itself after its own observations, and its answer after the answer\'s');

  const behind = createRecallProjection();
  take(behind, frameOf('replace', lane.slice(0, request.seq + 1)));
  const later = frameOf('append', [answer], [[observation('tool-result', answer.seq + 1)]]);
  assert.deepEqual(take(behind, later, completions), [['lead', [fact(request.seq, 'pure', { net: NET })]]], 'no observation of the frame stands at or below the entry');
});

test('a request states itself after the observations of its own event, and the facts of the entries that follow it stand at their own places', () => {
  const { log, request, dispatch, answer } = eventLog();
  const batches = batchesOf(log.entries);
  const places = take(createRecallProjection(), frameOf('replace', log.entries, batches));

  // The dispatch has no observation of its own, so what it proves stands where the request does, after it; the answer proves nothing new.
  assert.deepEqual(places, [[[0, 1], [fact(request.seq, 'unknown', { net: null }), fact(request.seq, 'pure', { net: NET })]]]);
  assert.ok(request.seq < dispatch.seq && dispatch.seq < answer.seq);
});

test('a fact is stated only where the classification or the bill of the request differs from the last one stated of it', () => {
  const { log, request } = eventLog();
  // The same request a second time under the same entries: the answer proves nothing the dispatch did not, and an entry that touches no request states nothing.
  const lane = [...log.entries, log.add(), log.add()];
  const places = take(createRecallProjection(), frameOf('replace', lane));

  assert.equal(places.flatMap(([, facts]) => facts).length, 2);
  assert.deepEqual(places.flatMap(([, facts]) => facts.map(({ verdict }) => verdict)), ['unknown', 'pure']);
  assert.deepEqual(places.flatMap(([, facts]) => facts).map(({ seq }) => seq), [request.seq, request.seq]);
});

test('a request with a verdict stated for the first time states it whatever it is: other states no bill, and a request before the first seal states nothing', () => {
  const log = logOf();
  const early = log.request({ step: '1:0' });
  log.seal();
  const plain = log.request({ step: '1:1' });
  const places = take(createRecallProjection(), frameOf('replace', log.entries));

  assert.deepEqual(places, [[[1, 1], [fact(plain.seq, 'other', null)]]], 'the first request stands before the seal and is not judged');
  assert.ok(early.seq < plain.seq);
});

test('an append takes its lane on the feed the frames before it left, where the same request is stated again only when something changed', () => {
  const { log, request, dispatch, answer } = eventLog();
  const projection = createRecallProjection();
  const through = log.entries.slice(0, request.seq + 1);
  assert.deepEqual(take(projection, frameOf('replace', through)), [[[0, 1], [fact(request.seq, 'unknown', { net: null })]]]);

  const first = frameOf('append', [dispatch], []);
  assert.deepEqual(take(projection, first), [['lead', [fact(request.seq, 'pure', { net: NET })]]], 'the dispatch reaches the request the frame before it opened');
  const second = frameOf('append', [answer]);
  assert.deepEqual(take(projection, second), [], 'its answer changes nothing of it');
});

test('an append advances the feed it was staged on whether or not its plan commits: nothing of it waits for the commit', () => {
  const { log, request, dispatch } = eventLog();
  const projection = createRecallProjection();
  take(projection, frameOf('replace', log.entries.slice(0, request.seq + 1)));

  const staged = projection.stage(frameOf('append', [dispatch], []), { facts: [] });
  assert.deepEqual(placed(staged, []), [['lead', [fact(request.seq, 'pure', { net: NET })]]]);
  const again = projection.stage(frameOf('append', [dispatch], []), { facts: [] });
  assert.deepEqual(placed(again, []), [], 'the dispatch had reached the request already');
});

test('a rewind, a replace and a rotate take their lane on a new feed from its start, so the requests of the lane state themselves again', () => {
  for (const transition of ['rewind', 'replace', 'rotate']) {
    const { log, request } = eventLog();
    const projection = createRecallProjection();
    take(projection, frameOf('replace', log.entries));
    const places = take(projection, frameOf(transition, log.entries));

    assert.deepEqual(places.flatMap(([, facts]) => facts), [fact(request.seq, 'unknown', { net: null }), fact(request.seq, 'pure', { net: NET })], transition);
  }
});

test('a rewind or a replace that does not commit leaves the feed the frames before it built, and one that commits replaces it', () => {
  for (const transition of ['rewind', 'replace']) {
    const { log, ask, request, dispatch } = eventLog();
    const projection = createRecallProjection();
    take(projection, frameOf('replace', log.entries.slice(0, request.seq + 1)));
    // The lane the new frame takes again holds no seal: a request after it is not judged on the new feed, and is on the old one.
    const unsealed = [ask];
    projection.stage(frameOf(transition, unsealed), { facts: [] });
    assert.deepEqual(take(projection, frameOf('append', [dispatch], [])), [['lead', [fact(request.seq, 'pure', { net: NET })]]], `${transition} not committed`);

    const committed = createRecallProjection();
    take(committed, frameOf('replace', log.entries.slice(0, request.seq + 1)));
    take(committed, frameOf(transition, unsealed));
    assert.deepEqual(take(committed, frameOf('append', [dispatch], [])), [], `${transition} committed: the feed holds no request of its own`);
  }
});

test('the entry that starts an epoch clears the epoch before it: its requests are not stated again, and a request after a seal of the new epoch is', () => {
  const log = logOf();
  const ask = log.add();
  log.seal();
  const call = { id: 'a', event: ask.seq };
  const old = log.request({ calls: [call] });
  const boundary = log.add({ epochStart: true });
  const dispatch = log.dispatch(call);
  log.seal();
  const fresh = log.request({ step: '2:1' });
  const places = take(createRecallProjection(), frameOf('replace', log.entries));

  assert.deepEqual(places.flatMap(([, facts]) => facts), [fact(old.seq, 'unknown', { net: null }), fact(fresh.seq, 'other', null)]);
  assert.ok(boundary.seq < dispatch.seq, 'the dispatch of the old call states nothing in the new epoch');
});

test('a frame with no lane states nothing and leaves the feed as it was, and a replace with no lane is a feed with no entry', () => {
  const { log, request, dispatch } = eventLog();
  const projection = createRecallProjection();
  take(projection, frameOf('replace', log.entries.slice(0, request.seq + 1)));

  const bare = { transition: 'append', batches: [[observation('tool-result', 99)]] };
  assert.deepEqual(take(projection, bare), []);
  assert.deepEqual(take(projection, frameOf('append', [dispatch], [])), [['lead', [fact(request.seq, 'pure', { net: NET })]]], 'the feed still holds the request');

  assert.deepEqual(take(projection, { transition: 'replace', batches: [] }), []);
  assert.deepEqual(take(projection, frameOf('append', [dispatch], [])), [], 'the feed of the replace holds no request');
});

// What the facts of the request of `fileLog` come to in the end, for the plan the surface staged: its classification and its bill.
const finalOf = (places, seq) => places.flatMap(([, facts]) => facts).filter(each => each.seq === seq).at(-1);

test('the answer of a call reads the completion of its own ordinal and not one of a later ordinal: only a completion at or before the entry is the evidence it settles by', () => {
  const { log, request, answer } = fileLog();
  const frame = frameOf('replace', log.entries);
  const at = (ordinal) => take(createRecallProjection(), frame, [completion(ordinal, '1:1:f', PRUNED_READ)]);

  assert.deepEqual(finalOf(at(answer.seq), request.seq), fact(request.seq, 'pure', { net: NET }), 'the completion of the answer\'s own observation');
  assert.deepEqual(finalOf(at(answer.seq - 1), request.seq), fact(request.seq, 'pure', { net: NET }), 'a completion before the answer');
  assert.deepEqual(finalOf(at(answer.seq + 1), request.seq), fact(request.seq, 'other', null), 'a completion after it is not seen by the answer, which settles the call at its arrival');
});

test('the record of a call is the one the completions give it by its toolUseId: another call\'s record, a record of null and no completion all leave the call without evidence', () => {
  const { log, request, answer } = fileLog();
  const frame = frameOf('replace', log.entries);
  const none = fact(request.seq, 'other', null);

  assert.deepEqual(finalOf(take(createRecallProjection(), frame, [completion(answer.seq, '1:1:other', PRUNED_READ)]), request.seq), none, 'the completion of another call');
  assert.deepEqual(finalOf(take(createRecallProjection(), frame, [completion(answer.seq, '1:1:f', null)]), request.seq), none, 'a call that has no record');
  assert.deepEqual(finalOf(take(createRecallProjection(), frame, []), request.seq), none, 'a call with no completion');
});

test('a result the surface held until a later use released has no evidence where it arrives: one replace frame with the held result and the use that completes it settles the call by none', () => {
  const log = logOf();
  log.add();
  log.seal({ carrier: PRUNING });
  const call = { id: 'f' };
  const request = log.request({ calls: [call] });
  const held = log.answer(call, '1:1', { ok: true });
  const later = log.request({ step: '2:1' });
  const frame = frameOf('replace', log.entries);
  const places = take(createRecallProjection(), frame, [completion(later.seq, '1:1:f', PRUNED_READ)]);

  assert.deepEqual(finalOf(places, request.seq), fact(request.seq, 'other', null), 'the call settled at the held result\'s own arrival, ahead of the completion the later use makes');
  assert.ok(request.seq < held.seq && held.seq < later.seq);
});

test('the lane of a rewind or a replace states a request by the completions of its own frame as the lane of the frames before it did, and a completion of an earlier frame is no evidence of a later one', () => {
  for (const transition of ['replace', 'rewind', 'rotate']) {
    const { log, request, completions } = fileLog();
    const projection = createRecallProjection();
    take(projection, frameOf('replace', log.entries), completions);
    assert.deepEqual(finalOf(take(projection, frameOf(transition, log.entries), completions), request.seq), fact(request.seq, 'pure', { net: NET }), transition);
  }

  // The request stands in the first frame with the completion of its call, merged there at the request; the answer comes in the next frame, whose plan holds no completion.
  const { log, request, answer } = fileLog();
  const projection = createRecallProjection();
  take(projection, frameOf('replace', log.entries.slice(0, request.seq + 1)), [completion(request.seq, '1:1:f', PRUNED_READ)]);
  assert.deepEqual(finalOf(take(projection, frameOf('append', [answer], [[observation('tool-result', answer.seq)]]), []), request.seq), fact(request.seq, 'other', null));
});

test('a request is judged the same cold and hot: the feed that reads the record of a call off a store and the projection that reads it off the completion of the frame give the same classification, a missing record included', () => {
  for (const record of [PRUNED_READ, null, recordOf({ read: [{ path: FILE, lines: ['beta', 'unwritten'] }] }), recordOf({ read: [{ path: FILE, lines: ['beta'] }], write: [{ path: FILE, lines: ['gamma'] }] })]) {
    const { log, request, answer } = fileLog();
    const store = new Map(record === null ? [] : [['1:1:f', record]]);
    const cold = createRecallFeed({ retain: true, recordOf: toolUseId => store.get(toolUseId) ?? null });
    for (const entry of log.entries) cold.push(entry);
    const hot = finalOf(take(createRecallProjection(), frameOf('replace', log.entries), record === null ? [] : [completion(answer.seq, '1:1:f', record)]), request.seq);

    assert.equal(hot.verdict, cold.verdictOf(request.seq), JSON.stringify(record));
  }
});
