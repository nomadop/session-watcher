// The auto handoff's entry on the surface (`lib/harness/dsh/auto-entry.js`): which one a session's current epoch owns, read from the facts of its events and the surface's node order, and the ready handoff its own `prepare_handoff` call answered behind it.
import test from 'node:test';
import assert from 'node:assert/strict';

import { AUTO_HANDOFF_KIND, autoEntryOf, autoReadyOf } from '../lib/harness/dsh/auto-entry.js';
import { eventFactsOf, PREPARE_HANDOFF_TOOL } from '../lib/harness/dsh/event-facts.js';
import { assistantMessage, compactCheckpoint, loadMessage, sessionLog, toolCall, toolResult, userMessage } from './helpers/dsh-events.js';

const none = { epoch: false, marker: null, autoEntry: false };
const entry = { ...none, autoEntry: true };
const payload = { ...none, marker: 'payload' };
const checkpoint = { ...none, marker: 'checkpoint', epoch: true };
const factsOf = entries => new Map(entries);

test('a session whose surface holds no entry has none', () => {
  assert.equal(autoEntryOf(factsOf([[1, none], [2, none]]), [1, 2]), null);
  assert.equal(autoEntryOf(factsOf([]), []), null);
});

test('the entry the log holds is the surface\'s only while its node is on it', () => {
  const facts = factsOf([[1, none], [2, entry], [3, none]]);
  assert.deepEqual(autoEntryOf(facts, [1, 2, 3]), { seq: 2, owned: true });
  assert.equal(autoEntryOf(facts, [1, 3]), null, 'an entry a replacement took off the surface');
});

test('the newest entry of the surface is the one, by seq whatever the order of the surface', () => {
  const facts = factsOf([[2, entry], [5, entry], [6, none]]);
  assert.deepEqual(autoEntryOf(facts, [2, 5, 6]), { seq: 5, owned: true });
  assert.deepEqual(autoEntryOf(facts, [5, 2, 6]), { seq: 5, owned: true });
});

test('a payload after the entry on the surface ends its ownership, and one before it does not', () => {
  const facts = factsOf([[1, payload], [2, entry], [3, payload]]);
  assert.deepEqual(autoEntryOf(facts, [1, 2]), { seq: 2, owned: true });
  assert.deepEqual(autoEntryOf(facts, [1, 2, 3]), { seq: 2, owned: false });
});

test('an entry kept in the tail of a checkpoint that opened the epoch belongs to the epoch before', () => {
  const facts = factsOf([[2, entry], [7, checkpoint], [8, none]]);
  assert.equal(autoEntryOf(facts, [7, 2, 8]), null, 'the kept tail sits behind the opening checkpoint with a lower seq');
  assert.deepEqual(autoEntryOf(factsOf([[2, entry], [7, checkpoint], [9, entry]]), [7, 2, 9]), { seq: 9, owned: true });
});

// --- The ready handoff behind the entry ---
// Every event the session's own unless a test says where its fork-inherited prefix ends.
const ready = (facts, nodes, isOwn = () => true) => autoReadyOf(facts, nodes, isOwn);


const READY = JSON.stringify({ status: 'ready', load_token: 'amber-falcon', instruction: 'Load it in the next session.' });
const FAILED = JSON.stringify({ status: 'error', error: 'token_not_found' });
const entryMessage = () => userMessage({ text: 'the entry', kind: AUTO_HANDOFF_KIND });
const prepared = ({ callId = 'prepare-1', text = READY, name = PREPARE_HANDOFF_TOOL, turn = 1, step = 2, resultTurn = turn, resultStep = step, resultId = callId } = {}) => [
  assistantMessage({ toolCalls: [{ id: callId, name }], turn, step }),
  toolCall({ callId, name, turn, step }),
  toolResult({ callId: resultId, text, turn: resultTurn, step: resultStep }),
];
// The facts and the surface of a log whose every event is on its surface.
const logOf = (events) => {
  const log = sessionLog(events);
  return [eventFactsOf(log), log.map(event => event.seq)];
};

test('the ready handoff is the one a call of prepare_handoff behind the owned entry was answered with, by the result\'s seq and its token', () => {
  const events = [userMessage({ text: 'ask' }), entryMessage(), ...prepared()];
  const [facts, nodes] = logOf(events);
  assert.deepEqual(ready(facts, nodes), { seq: 4, token: 'amber-falcon' });
});

test('a session whose epoch owns no entry has no ready handoff: a manual preparation, a preparation before the entry, an entry a payload followed and an entry a new epoch left behind', () => {
  const [manual, manualNodes] = logOf([userMessage({ text: 'ask' }), ...prepared()]);
  assert.equal(ready(manual, manualNodes), null, 'a preparation with no entry');
  const [before, beforeNodes] = logOf([userMessage({ text: 'ask' }), ...prepared(), entryMessage()]);
  assert.equal(ready(before, beforeNodes), null, 'a preparation the entry did not precede');
  const [paid, paidNodes] = logOf([entryMessage(), ...prepared(), loadMessage({ calls: [{ id: 'sw-load-0', name: 'load_handoff', arguments: '{}', text: '{}' }] })]);
  assert.equal(ready(paid, paidNodes), null, 'the payload ended the entry\'s ownership');
  const [epoch, epochNodes] = logOf([entryMessage(), ...prepared(), compactCheckpoint({ startSeq: 0, endSeq: 3 })]);
  assert.equal(ready(epoch, epochNodes), null, 'a new Context Epoch opened behind the entry');
});

test('a result is the ready handoff only when it meets its call by turn, step and call id and the call is one of prepare_handoff', () => {
  const answered = (overrides) => {
    const [facts, nodes] = logOf([entryMessage(), ...prepared(overrides)]);
    return ready(facts, nodes);
  };
  assert.notEqual(answered({}), null, 'the same events with nothing apart');
  assert.equal(answered({ resultId: 'prepare-2' }), null, 'another call id');
  assert.equal(answered({ resultTurn: 2 }), null, 'another turn');
  assert.equal(answered({ resultStep: 3 }), null, 'another step');
  assert.equal(answered({ name: 'read' }), null, 'the call of another tool');
});

test('a result that is no ready reply, and a ready reply no call preceded, is not a ready handoff', () => {
  for (const text of [FAILED, JSON.stringify({ status: 'ready' }), JSON.stringify({ status: 'ready', load_token: '' }), 'not json']) {
    const [facts, nodes] = logOf([entryMessage(), ...prepared({ text })]);
    assert.equal(ready(facts, nodes), null, text);
  }
  const [orphan, orphanNodes] = logOf([entryMessage(), toolResult({ callId: 'prepare-1', text: READY, turn: 1, step: 2 })]);
  assert.equal(ready(orphan, orphanNodes), null, 'a result with no call before it');
  const [late, lateNodes] = logOf([entryMessage(), toolResult({ callId: 'prepare-1', text: READY, turn: 1, step: 2 }), toolCall({ callId: 'prepare-1', name: PREPARE_HANDOFF_TOOL, turn: 1, step: 2 })]);
  assert.equal(ready(late, lateNodes), null, 'a call that follows its result');
});

test('after a preparation that failed, the ready one a later call was answered with is the handoff, and of two ready ones the newer', () => {
  const [again, againNodes] = logOf([entryMessage(), ...prepared({ callId: 'prepare-1', text: FAILED }), ...prepared({ callId: 'prepare-2', text: READY, turn: 2, step: 1 })]);
  assert.deepEqual(ready(again, againNodes), { seq: 6, token: 'amber-falcon' });
  const second = JSON.stringify({ status: 'ready', load_token: 'quiet-heron' });
  const [revised, revisedNodes] = logOf([entryMessage(), ...prepared({ callId: 'prepare-1' }), ...prepared({ callId: 'prepare-2', text: second, turn: 2, step: 1 })]);
  assert.deepEqual(ready(revised, revisedNodes), { seq: 6, token: 'quiet-heron' });
});

test('a call or a result of the prefix a fork inherited is its parent\'s: only a pair of the session\'s own events is its ready handoff, and a pair that is split by the cut is none', () => {
  const second = JSON.stringify({ status: 'ready', load_token: 'quiet-heron' });
  const ownFrom = from => seq => seq >= from;
  // 0 ask, 1 entry, 2-4 the parent's preparation (call at 3, result at 4), 5-7 a preparation the session made itself.
  const [facts, nodes] = logOf([userMessage({ text: 'ask' }), entryMessage(), ...prepared(), ...prepared({ callId: 'prepare-2', text: second, turn: 2, step: 1 })]);
  assert.deepEqual(ready(facts, nodes, ownFrom(0)), { seq: 7, token: 'quiet-heron' }, 'with nothing inherited the newer of the two');
  assert.deepEqual(ready(facts, nodes, ownFrom(5)), { seq: 7, token: 'quiet-heron' }, 'the session\'s own preparation behind the inherited entry and the parent\'s');
  const [parents, parentNodes] = logOf([userMessage({ text: 'ask' }), entryMessage(), ...prepared()]);
  assert.deepEqual(ready(parents, parentNodes, ownFrom(0)), { seq: 4, token: 'amber-falcon' });
  assert.equal(ready(parents, parentNodes, ownFrom(5)), null, 'the parent\'s pair, all of it in the prefix');
  assert.equal(ready(parents, parentNodes, ownFrom(4)), null, 'a call in the prefix whose result is the session\'s own');
});

// --- An entry a seal took off the surface ---
// 0 ask, 1 entry, 2-4 a preparation; the surface of the cases below holds none of the entry.
const sealedOf = (events, entrySeq = 1) => {
  const [facts, nodes] = logOf(events);
  return [facts, nodes.filter(seq => seq !== entrySeq)];
};

test('the entry the log holds in the current epoch owns the ready handoff although a seal took its node off the surface, and the ready handoff is the same as with the node on it', () => {
  const events = [userMessage({ text: 'ask' }), entryMessage(), ...prepared()];
  const [facts, nodes] = logOf(events);
  const [, sealed] = sealedOf(events);
  assert.deepEqual(ready(facts, sealed), { seq: 4, token: 'amber-falcon' });
  assert.deepEqual(ready(facts, sealed), ready(facts, nodes));
});

test('an entry the surface lost owns no ready handoff once an epoch opened behind it, once a payload followed it on the surface, or where the ready result came before it', () => {
  const [epoch, epochNodes] = sealedOf([userMessage({ text: 'ask' }), entryMessage(), ...prepared(), compactCheckpoint({ startSeq: 0, endSeq: 4 })]);
  assert.equal(ready(epoch, epochNodes), null, 'a new Context Epoch opened behind the entry');
  const [paid, paidNodes] = sealedOf([userMessage({ text: 'ask' }), entryMessage(), ...prepared(), loadMessage({ calls: [{ id: 'sw-load-0', name: 'load_handoff', arguments: '{}', text: '{}' }] })]);
  assert.equal(ready(paid, paidNodes), null, 'the payload on the surface ended the entry\'s ownership');
  const [before, beforeNodes] = sealedOf([userMessage({ text: 'ask' }), ...prepared(), entryMessage()], 5);
  assert.equal(ready(before, beforeNodes), null, 'a preparation the entry did not precede');
  const [newest, newestNodes] = sealedOf([userMessage({ text: 'ask' }), entryMessage(), ...prepared(), entryMessage()], 5);
  assert.equal(ready(newest, newestNodes), null, 'the newest entry of the log is the one although the surface keeps an older one, and the preparation preceded it');
});

test('with an entry the surface lost, a fork\'s ready handoff is its own preparation behind the entry it inherited: the inherited pair is its parent\'s', () => {
  const second = JSON.stringify({ status: 'ready', load_token: 'quiet-heron' });
  const ownFrom = from => seq => seq >= from;
  // 0 ask, 1 the inherited entry, 2-4 the parent's preparation, 5-7 the session's own.
  const [facts, nodes] = sealedOf([userMessage({ text: 'ask' }), entryMessage(), ...prepared(), ...prepared({ callId: 'prepare-2', text: second, turn: 2, step: 1 })]);
  assert.deepEqual(ready(facts, nodes, ownFrom(5)), { seq: 7, token: 'quiet-heron' }, 'the own preparation behind the inherited entry');
  const [parents, parentNodes] = sealedOf([userMessage({ text: 'ask' }), entryMessage(), ...prepared()]);
  assert.equal(ready(parents, parentNodes, ownFrom(5)), null, 'only the parent\'s pair, all of it in the prefix');
  assert.equal(ready(parents, parentNodes, ownFrom(4)), null, 'a call in the prefix whose result is the session\'s own');
  assert.deepEqual(ready(parents, parentNodes, ownFrom(0)), { seq: 4, token: 'amber-falcon' });
});
