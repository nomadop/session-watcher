// The DSH port of the auxiliary call (`createAuxCall` in `dsh/src/session-call.js`): the three results it gives a caller of the shared policy, over a call entry that streams or does not.
// What the call's request is made of and what its stream is are `dsh.session-call.test.js`'s, over the real packages; here the call entry is a stand-in whose answer the case writes.
import test from 'node:test';
import assert from 'node:assert/strict';

import { createAuxCall } from '../dsh/src/session-call.js';

const kit = { errorChain: error => `chain: ${error?.message ?? error}` };
const SELECTION = { provider: 'p', model: 'm' };
const USAGE = { input: 900, output: 30, cacheRead: 600, cacheWrite: 100 };
const STOP = { reason: { kind: 'stop' } };

// A call entry that settles `answer` the way the real one does, with the recording the settlement closes.
function entryOf(answer, { callSignal = new AbortController().signal } = {}) {
  const requests = [];
  const recording = { id: 'recording' };
  return {
    requests,
    recording,
    sessionCall: async (request, settle) => {
      requests.push(request);
      return settle({ chosen: SELECTION, input: { throughSeq: 1, headerSeq: 0, tail: {} }, stream: [], endedAt: 0, blocks: [], usage: null, finish: STOP, ...answer, recording }, callSignal);
    },
  };
}

const requestOf = (over = {}) => ({
  session: { id: 's-1' }, selection: SELECTION, cut: 4, tail: 'the tail', purpose: 'a-purpose', signal: new AbortController().signal, claimedMessages: [{ id: 'u-1' }], start: { gate: { calls: 2 } }, ...over,
});

test('an answer that finished with a stop is answered with its text and usage, the call as the settlement closes it beside it', async () => {
  const index = new Map([[0, { header: true }]]);
  const callSignal = new AbortController().signal;
  const entry = entryOf({ text: ' DO HANDOFF\n', usage: USAGE }, { callSignal });
  const request = requestOf();
  const auxCall = createAuxCall({ sessionCall: entry.sessionCall, eventFacts: () => index, kit });
  const result = await auxCall(request, (outcome, native) => ({ outcome, native }));
  assert.deepEqual(result.outcome, { kind: 'answered', text: ' DO HANDOFF\n', usage: USAGE });
  assert.equal(result.native.recording, entry.recording);
  assert.equal(result.native.signal, callSignal);
  assert.equal(result.native.call.text, ' DO HANDOFF\n');
  assert.equal(result.native.call.recording, entry.recording);
  assert.deepEqual(entry.requests, [{
    session: request.session, index, selection: SELECTION, cut: 4, tailText: 'the tail', purpose: 'a-purpose', signal: request.signal, claimedMessages: request.claimedMessages, start: request.start,
  }], 'the request goes down with the index of the session\'s events and the tail under the entry\'s name for it');
});

test('what the call settles with is what the port returns', async () => {
  const auxCall = createAuxCall({ sessionCall: entryOf({ text: 'x' }).sessionCall, eventFacts: () => new Map(), kit });
  assert.equal(await auxCall(requestOf(), () => 'the settled value'), 'the settled value');
});

test('a stream that did not stop with a text is failed with its reason and the usage it reported, whatever the text holds', async () => {
  const failed = async answer => {
    const auxCall = createAuxCall({ sessionCall: entryOf(answer).sessionCall, eventFacts: () => new Map(), kit });
    return auxCall(requestOf(), outcome => outcome);
  };
  assert.deepEqual(await failed({ thrown: { message: 'boom' }, usage: USAGE, text: undefined }), { kind: 'failed', reason: 'the stream threw: boom', usage: USAGE });
  assert.deepEqual(await failed({ finish: undefined, text: 'DO HANDOFF', usage: USAGE }), { kind: 'failed', reason: 'the stream ended without a finish chunk', usage: USAGE });
  assert.deepEqual(await failed({ finish: { reason: { kind: 'length' } }, text: 'DO HANDOFF', usage: USAGE }), { kind: 'failed', reason: 'the stream finished with length', usage: USAGE });
  assert.deepEqual(await failed({ blocks: [{ type: 'tool-call' }], text: 'DO HANDOFF', usage: USAGE }), { kind: 'failed', reason: 'the stream made a tool call', usage: USAGE });
});

test('a failure of a stream that reported no usage carries none, and an answer of one carries null', async () => {
  const run = async answer => createAuxCall({ sessionCall: entryOf(answer).sessionCall, eventFacts: () => new Map(), kit })(requestOf(), outcome => outcome);
  const failed = await run({ thrown: { message: 'boom' }, usage: null });
  assert.equal(Object.hasOwn(failed, 'usage'), false);
  assert.deepEqual(await run({ text: 'DO HANDOFF', usage: null }), { kind: 'answered', text: 'DO HANDOFF', usage: null });
});

test('a settlement that was cancelled is failed with the cause the host gave and the usage the call reported, and it is told apart from a failed stream', async () => {
  const cancel = new AbortController();
  cancel.abort({ kind: 'user' });
  const auxCall = createAuxCall({ sessionCall: entryOf({ text: 'DO HANDOFF', usage: USAGE }, { callSignal: cancel.signal }).sessionCall, eventFacts: () => new Map(), kit });
  assert.deepEqual(await auxCall(requestOf(), outcome => outcome), { kind: 'failed', reason: 'user', usage: USAGE, cancelled: true });
  const odd = new AbortController();
  odd.abort(new Error('the pipe closed'));
  const other = createAuxCall({ sessionCall: entryOf({ text: 'x', usage: null }, { callSignal: odd.signal }).sessionCall, eventFacts: () => new Map(), kit });
  assert.deepEqual(await other(requestOf(), outcome => outcome), { kind: 'failed', reason: 'chain: the pipe closed', cancelled: true });
});

test('a session whose events cannot be indexed is skipped: no request is made, and the settlement is told with no call to close', async () => {
  const entry = entryOf({ text: 'DO HANDOFF' });
  const auxCall = createAuxCall({ sessionCall: entry.sessionCall, eventFacts: () => null, kit });
  const result = await auxCall(requestOf(), (outcome, native) => ({ outcome, native }));
  assert.equal(result.outcome.kind, 'skipped');
  assert.equal(typeof result.outcome.reason, 'string');
  assert.equal(result.native, null);
  assert.deepEqual(entry.requests, []);
});

test('a request that cannot be made rejects with its own error, not as a failed result', async () => {
  const refusal = new Error('no route');
  const auxCall = createAuxCall({ sessionCall: async () => { throw refusal; }, eventFacts: () => new Map(), kit });
  await assert.rejects(auxCall(requestOf(), () => assert.fail('nothing to settle')), error => error === refusal);
});
