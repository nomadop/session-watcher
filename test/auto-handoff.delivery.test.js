// The delivery protocol of a continuation at a stop point (`lib/auto-handoff/delivery.js`): the order the host's ports are called in and what each answer ends, over ports that record their calls, and the rule that says whether the handoff `/sw-continue` is given belongs to the session's segment. The same protocol over DSH's own ports and the real clear is `test/dsh.auto-continue.test.js`.
import test from 'node:test';
import assert from 'node:assert/strict';

import { CONTINUE_REFUSAL, continuableOf, continueAtStop } from '../lib/auto-handoff/delivery.js';

const TOKEN = 'amber-falcon';
const REVISION = 3;
const MESSAGES = [{ id: 'payload-1' }, { id: 'payload-2' }];
const TAIL = { id: 'tail' };
const CONTINUED = { kind: 'continued', sessionId: 'session-1' };
const LOADED = { messages: MESSAGES, tail: TAIL, revision: REVISION };

// The ports of one stop point: each records its call in `calls`, `load` answers `loaded`, `stillReady` answers `ready`, `continueInto` answers `answer`, `bound` answers `binding` and `commit` answers `committed`.
function stop({ order = 'commit-first', loaded = LOADED, ready = true, committed = { committed: true }, answer = CONTINUED, binding = { bound: true }, on = true, signal = new AbortController().signal } = {}) {
  const calls = [];
  // An `order` of null is a call that names none.
  const run = () => continueAtStop({
    ...(order !== null && { order }),
    token: TOKEN,
    signal,
    enabled: () => on,
    load: async (call) => { calls.push(['load', call]); return loaded; },
    stillReady: (call) => { calls.push(['stillReady', call]); return ready; },
    commit: async (call) => { calls.push(['commit', call]); return committed; },
    continueInto: async (plan) => { calls.push(['continueInto', plan]); return answer; },
    bound: async (call) => { calls.push(['bound', call]); return binding; },
    followup: async (batch) => { calls.push(['followup', batch]); },
  });
  return { calls, run, signal };
}

test('the ports are called in order, load under the host\'s signal, then stillReady with the token, then commit with the token and the revision the load read, then continueInto with the token, then followup with the load\'s messages and the tail behind them, and the outcome is the one continueInto answered', async () => {
  const { calls, run, signal } = stop();
  assert.equal(await run(), CONTINUED);
  assert.deepEqual(calls, [
    ['load', { token: TOKEN, signal }],
    ['stillReady', { token: TOKEN }],
    ['commit', { token: TOKEN, revision: REVISION }],
    ['continueInto', { token: TOKEN }],
    ['followup', [...MESSAGES, TAIL]],
  ]);
});

test('a load that did not come to its end delivers and continues nothing, and the first of cancel, failure and switch that holds decides the outcome', async () => {
  const controller = new AbortController();
  controller.abort(new Error('cancelled'));
  const failed = { failed: { reason: 'no handoff found' } };
  for (const [options, outcome] of [
    [{ loaded: failed, on: false, signal: controller.signal }, { kind: 'cancelled' }],
    [{ loaded: failed, on: false }, { kind: 'failed', reason: 'no handoff found' }],
    [{ on: false }, { kind: 'off' }],
  ]) {
    const { calls, run } = stop(options);
    assert.deepEqual(await run(), outcome);
    assert.deepEqual(calls.map(([port]) => port), ['load'], 'nothing past the load is called, the readiness and the delivery included');
  }
});

test('a handoff that is no longer the ready one once the load is done ends the stop point as unready, with no delivery recorded, the context not changed and nothing queued', async () => {
  const { calls, run } = stop({ ready: false });
  assert.deepEqual(await run(), { kind: 'unready' });
  assert.deepEqual(calls.map(([port]) => port), ['load', 'stillReady']);
});

test('a delivery the host could not record ends the stop point as a load that failed, with its reason, and the context is not changed', async () => {
  const { calls, run } = stop({ committed: { failed: { reason: 'Loading failed: handoff_delivery_unavailable' } } });
  assert.deepEqual(await run(), { kind: 'failed', reason: 'Loading failed: handoff_delivery_unavailable' });
  assert.deepEqual(calls.map(([port]) => port), ['load', 'stillReady', 'commit']);
});

test('a declined or partial answer is the outcome as the port gave it, with what else it carries, and queues nothing; the delivery stands whichever it is', async () => {
  const error = new Error('the clear failed');
  for (const answer of [
    { kind: 'declined', reason: 'refused', error },
    { kind: 'partial', sessionId: 'session-1', reason: 'not closed', error },
  ]) {
    const { calls, run } = stop({ answer });
    assert.equal(await run(), answer);
    assert.deepEqual(calls.map(([port]) => port), ['load', 'stillReady', 'commit', 'continueInto']);
  }
});

test('a followup the host refuses rejects the protocol with its own error, after the context was changed', async () => {
  const refusal = new Error('the inbox refused the splice');
  const calls = [];
  const run = () => continueAtStop({
    order: 'commit-first',
    token: TOKEN,
    signal: new AbortController().signal,
    enabled: () => true,
    load: async () => LOADED,
    stillReady: () => true,
    commit: async () => { calls.push('commit'); return { committed: true }; },
    continueInto: async () => { calls.push('continueInto'); return CONTINUED; },
    followup: async () => { throw refusal; },
  });
  await assert.rejects(run, error => error === refusal);
  assert.deepEqual(calls, ['commit', 'continueInto'], 'the delivery is recorded and the context changed once, and neither again');
});

test('switch-first: the context is changed and bound to the new session before the delivery is recorded to it, and the followup comes last', async () => {
  const { calls, run, signal } = stop({ order: 'switch-first' });
  assert.equal(await run(), CONTINUED);
  assert.deepEqual(calls, [
    ['load', { token: TOKEN, signal }],
    ['stillReady', { token: TOKEN }],
    ['continueInto', { token: TOKEN, messages: MESSAGES }],
    ['bound', { token: TOKEN, sessionId: 'session-1' }],
    ['commit', { token: TOKEN, revision: REVISION, sessionId: 'session-1' }],
    ['followup', [...MESSAGES, TAIL]],
  ]);
});

test('switch-first: each stop rule ends the stop point at its own step, and an unbound or unrecorded new context is partial with its session', async () => {
  const controller = new AbortController();
  controller.abort(new Error('cancelled'));
  const declined = { kind: 'declined', reason: 'the load was skipped' };
  const partial = { kind: 'partial', sessionId: 'session-1', reason: 'payload not whole' };
  const switched = ['load', 'stillReady', 'continueInto'];
  for (const [options, outcome, ports] of [
    [{ signal: controller.signal }, { kind: 'cancelled' }, ['load']],
    [{ loaded: { failed: { reason: 'no handoff found' } } }, { kind: 'failed', reason: 'no handoff found' }, ['load']],
    [{ on: false }, { kind: 'off' }, ['load']],
    [{ ready: false }, { kind: 'unready' }, ['load', 'stillReady']],
    [{ answer: declined }, declined, switched],
    [{ answer: partial }, partial, switched],
    [{ binding: { failed: { reason: 'bind timed out' } } }, { kind: 'partial', sessionId: 'session-1', reason: 'bind timed out' }, [...switched, 'bound']],
    [{ committed: { failed: { reason: 'revised' } } }, { kind: 'partial', sessionId: 'session-1', reason: 'revised' }, [...switched, 'bound', 'commit']],
  ]) {
    const { calls, run } = stop({ order: 'switch-first', ...options });
    assert.deepEqual(await run(), outcome);
    assert.deepEqual(calls.map(([port]) => port), ports);
  }
});

test('a call that names no delivery order is rejected before any port is called', async () => {
  const { calls, run } = stop({ order: null });
  await assert.rejects(run, TypeError);
  assert.deepEqual(calls, []);
});

test('a handoff is continuable by its token in the segment the session is in now, and one of another segment is stale', () => {
  assert.deepEqual(continuableOf({ loadToken: TOKEN, segment: 3 }, 3), { token: TOKEN });
  assert.deepEqual(continuableOf({ loadToken: TOKEN, segment: 2 }, 3), { refusal: CONTINUE_REFUSAL.STALE_HANDOFF });
});
