// The auto handoff's entry on the surface and the ready handoff behind it, read by the shared policy (`lib/auto-handoff/`) off the handoff view of a session: the entry the surface holds and the ready handoff its own `prepare_handoff` call answered behind it.
import test from 'node:test';
import assert from 'node:assert/strict';

import { phaseOf, startOf } from '../lib/auto-handoff/phase.js';
import { readyOf } from '../lib/auto-handoff/ready.js';
import { createHandoffLog, handoffViewOf } from '../lib/harness/dsh/handoff-view.js';
import { PREPARE_HANDOFF_TOOL, TURN_SKELETON_TOOL } from '../lib/member-rows.js';
import { AUTO_HANDOFF_KIND } from '../lib/harness/dsh/auto-entry.js';
import { assistantMessage, compactCheckpoint, loadMessage, sessionLog, toolCall, toolResult, userMessage } from './helpers/dsh-events.js';
import { alertAt, boundaryAt, exchangeAt, inputAt, proposalAt, verdictAt, viewOfFacts } from './helpers/handoff-scenarios.js';

test('the newest entry of the surface is the one, by seq whatever the order of the surface: a handoff is entered while the newest entry behind its verdict stands on it', () => {
  const log = [inputAt(1, 'entry'), alertAt(2), verdictAt(3, 2, 'HANDOFF'), inputAt(5, 'entry')];
  assert.equal(phaseOf(viewOfFacts(log, [1, 5])).phase, 'entered');
  assert.equal(phaseOf(viewOfFacts(log, [5, 1])).phase, 'entered');
});

test('an entry kept in the tail of a checkpoint that opened the epoch belongs to the epoch before: it begins nothing of the open epoch\'s handoff', () => {
  const pause = [proposalAt(8, '1:1:k'), ...exchangeAt(9, 10, TURN_SKELETON_TOOL, { toolUseId: '1:1:k' })];
  assert.equal(startOf(viewOfFacts([inputAt(2, 'entry'), boundaryAt(7), ...pause], [7, 2, 8, 10])), 8, 'the kept tail sits behind the opening checkpoint with a lower seq');
  const own = [inputAt(2, 'entry'), boundaryAt(7), inputAt(8, 'entry'), proposalAt(9, '1:1:k'), ...exchangeAt(10, 11, TURN_SKELETON_TOOL, { toolUseId: '1:1:k' })];
  assert.equal(startOf(viewOfFacts(own, [7, 2, 8, 9, 11])), 8, 'the entry the epoch\'s own handoff added');
});

// --- The ready handoff behind the entry ---
const READY = JSON.stringify({ status: 'ready', load_token: 'amber-falcon', instruction: 'Load it in the next session.' });
const FAILED = JSON.stringify({ status: 'error', error: 'token_not_found' });
const entryMessage = () => userMessage({ text: 'the entry', kind: AUTO_HANDOFF_KIND });
// The proposal of a call, the host's row for it and its result, which cites the row as the host's answer does: `cites` is what the result cites, `'call'` the row, `'proposal'` the message that proposed it, `'nothing'` no row at all.
const prepared = ({ callId = 'prepare-1', text = READY, name = PREPARE_HANDOFF_TOOL, turn = 1, step = 2, isError = false, cites = 'call' } = {}) => {
  const proposal = assistantMessage({ toolCalls: [{ id: callId, name }], turn, step });
  const call = toolCall({ callId, name, turn, step });
  const cited = { call: [call.seq], proposal: [proposal.seq], nothing: undefined }[cites];
  return [proposal, call, { ...toolResult({ callId, text, turn, step, isError }), ...(cited === undefined ? {} : { sourceEventSeqs: cited }) }];
};
// The ready handoff of the events: every one on the surface but those of `off`, and the session's own from the seq `ownFrom` on, what stands before it being the prefix a fork inherited.
function readyOver(events, { off = [], ownFrom = 0 } = {}) {
  const log = sessionLog(events);
  const nodes = log.map(event => event.seq).filter(seq => !off.includes(seq));
  return readyOf(handoffViewOf({ log: createHandoffLog(log), nodes, isOwnSeq: seq => seq >= ownFrom, sessionId: 'auto-entry', delivered: () => false }));
}

test('the ready handoff is the one a call of prepare_handoff behind the owned entry was answered with, by the result\'s seq and its token, a payload before the entry leaving it', () => {
  const events = [userMessage({ text: 'ask' }), entryMessage(), ...prepared()];
  assert.deepEqual(readyOver(events), { seq: 4, token: 'amber-falcon' });
  const resumed = [loadMessage({ calls: [{ id: 'sw-load-0', name: 'load_handoff', arguments: '{}', text: '{}' }] }), entryMessage(), ...prepared()];
  assert.deepEqual(readyOver(resumed), { seq: 4, token: 'amber-falcon' }, 'a payload before the entry');
});

test('a session whose epoch owns no entry has no ready handoff: a manual preparation, a preparation before the entry, an entry a payload followed and an entry a new epoch left behind', () => {
  assert.equal(readyOver([userMessage({ text: 'ask' }), ...prepared()]), null, 'a preparation with no entry');
  assert.equal(readyOver([userMessage({ text: 'ask' }), ...prepared(), entryMessage()]), null, 'a preparation the entry did not precede');
  assert.equal(readyOver([entryMessage(), ...prepared(), loadMessage({ calls: [{ id: 'sw-load-0', name: 'load_handoff', arguments: '{}', text: '{}' }] })]), null, 'the payload ended the entry\'s ownership');
  assert.equal(readyOver([entryMessage(), ...prepared(), compactCheckpoint({ startSeq: 0, endSeq: 3 })]), null, 'a new Context Epoch opened behind the entry');
});

test('a result is the ready handoff only when it cites the host\'s row of a call of prepare_handoff, whatever identity it shares with a call: a result that cites no row or the message that proposed the call, and the row of another tool, are none', () => {
  const answered = overrides => readyOver([entryMessage(), ...prepared(overrides)]);
  assert.notEqual(answered({}), null, 'the same events with nothing apart');
  assert.equal(answered({ cites: 'nothing' }), null, 'the call\'s identity and no citation');
  assert.equal(answered({ cites: 'proposal' }), null, 'the call\'s identity and a citation of the message that proposed it');
  assert.equal(answered({ name: 'read' }), null, 'the row of another tool');
});

test('a result that is no ready reply, and a ready reply no call preceded, is not a ready handoff', () => {
  for (const text of [FAILED, JSON.stringify({ status: 'ready' }), JSON.stringify({ status: 'ready', load_token: '' }), JSON.stringify({ status: 'ready', load_token: 7 }), 'not json', '[1]', '{"status":"ready"', '']) {
    assert.equal(readyOver([entryMessage(), ...prepared({ text })]), null, text);
  }
  assert.equal(readyOver([entryMessage(), ...prepared({ isError: true })]), null, 'a result marked as an error');
  assert.equal(readyOver([entryMessage(), toolResult({ callId: 'prepare-1', text: READY, turn: 1, step: 2 })]), null, 'a result with no call before it');
});

test('after a preparation that failed, the ready one a later call was answered with is the handoff, and of two ready ones the newer', () => {
  assert.deepEqual(readyOver([entryMessage(), ...prepared({ callId: 'prepare-1', text: FAILED }), ...prepared({ callId: 'prepare-2', text: READY, turn: 2, step: 1 })]), { seq: 6, token: 'amber-falcon' });
  const second = JSON.stringify({ status: 'ready', load_token: 'quiet-heron' });
  assert.deepEqual(readyOver([entryMessage(), ...prepared({ callId: 'prepare-1' }), ...prepared({ callId: 'prepare-2', text: second, turn: 2, step: 1 })]), { seq: 6, token: 'quiet-heron' });
});

test('a call or a result of the prefix a fork inherited is its parent\'s: only a pair of the session\'s own events is its ready handoff, and a pair that is split by the cut is none', () => {
  const second = JSON.stringify({ status: 'ready', load_token: 'quiet-heron' });
  // 0 ask, 1 entry, 2-4 the parent's preparation (call at 3, result at 4), 5-7 a preparation the session made itself.
  const events = [userMessage({ text: 'ask' }), entryMessage(), ...prepared(), ...prepared({ callId: 'prepare-2', text: second, turn: 2, step: 1 })];
  assert.deepEqual(readyOver(events, { ownFrom: 0 }), { seq: 7, token: 'quiet-heron' }, 'with nothing inherited the newer of the two');
  assert.deepEqual(readyOver(events, { ownFrom: 5 }), { seq: 7, token: 'quiet-heron' }, 'the session\'s own preparation behind the inherited entry and the parent\'s');
  const parents = [userMessage({ text: 'ask' }), entryMessage(), ...prepared()];
  assert.deepEqual(readyOver(parents, { ownFrom: 0 }), { seq: 4, token: 'amber-falcon' });
  assert.equal(readyOver(parents, { ownFrom: 5 }), null, 'the parent\'s pair, all of it in the prefix');
  assert.equal(readyOver(parents, { ownFrom: 4 }), null, 'a call in the prefix whose result is the session\'s own');
});

// --- An entry a seal took off the surface ---
// 0 ask, 1 entry, 2-4 a preparation; the surface of the cases below holds none of the entry.

test('the entry the log holds in the current epoch owns the ready handoff although a seal took its node off the surface, and the ready handoff is the same as with the node on it', () => {
  const events = [userMessage({ text: 'ask' }), entryMessage(), ...prepared()];
  assert.deepEqual(readyOver(events, { off: [1] }), { seq: 4, token: 'amber-falcon' });
  assert.deepEqual(readyOver(events, { off: [1] }), readyOver(events));
});

test('an entry the surface lost owns no ready handoff once an epoch opened behind it, once a payload followed it on the surface, or where the ready result came before it', () => {
  assert.equal(readyOver([userMessage({ text: 'ask' }), entryMessage(), ...prepared(), compactCheckpoint({ startSeq: 0, endSeq: 4 })], { off: [1] }), null, 'a new Context Epoch opened behind the entry');
  assert.equal(readyOver([userMessage({ text: 'ask' }), entryMessage(), ...prepared(), loadMessage({ calls: [{ id: 'sw-load-0', name: 'load_handoff', arguments: '{}', text: '{}' }] })], { off: [1] }), null, 'the payload on the surface ended the entry\'s ownership');
  assert.equal(readyOver([userMessage({ text: 'ask' }), ...prepared(), entryMessage()], { off: [5] }), null, 'a preparation the entry did not precede');
  assert.equal(readyOver([userMessage({ text: 'ask' }), entryMessage(), ...prepared(), entryMessage()], { off: [5] }), null, 'the newest entry of the log is the one although the surface keeps an older one, and the preparation preceded it');
});

test('with an entry the surface lost, a fork\'s ready handoff is its own preparation behind the entry it inherited: the inherited pair is its parent\'s', () => {
  const second = JSON.stringify({ status: 'ready', load_token: 'quiet-heron' });
  // 0 ask, 1 the inherited entry, 2-4 the parent's preparation, 5-7 the session's own.
  const events = [userMessage({ text: 'ask' }), entryMessage(), ...prepared(), ...prepared({ callId: 'prepare-2', text: second, turn: 2, step: 1 })];
  assert.deepEqual(readyOver(events, { off: [1], ownFrom: 5 }), { seq: 7, token: 'quiet-heron' }, 'the own preparation behind the inherited entry');
  const parents = [userMessage({ text: 'ask' }), entryMessage(), ...prepared()];
  assert.equal(readyOver(parents, { off: [1], ownFrom: 5 }), null, 'only the parent\'s pair, all of it in the prefix');
  assert.equal(readyOver(parents, { off: [1], ownFrom: 4 }), null, 'a call in the prefix whose result is the session\'s own');
  assert.deepEqual(readyOver(parents, { off: [1], ownFrom: 0 }), { seq: 4, token: 'amber-falcon' });
});
