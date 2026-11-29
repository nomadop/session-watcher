// The auxiliary call over a session (`dsh/src/session-call.js`) against the real DSH packages of the checkout `SW_DSH_CHECKOUT` names, imported from it by file path: the real detached `Session` the request is read from and the real stream kit, over a recording `llm.stream`. Without the checkout every case skips. The call's use by the inner seal is `test/dsh.inner-summary.test.js`'s.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { createInnerMonitor } from '../dsh/src/inner-monitor.js';
import { INNER_ATTEMPT_RECORD_TYPE, INNER_CALL_RECORD_TYPE, INNER_END_RECORD_TYPE } from '../dsh/src/inner-seal.js';
import { createSessionCall, streamSessionCall } from '../dsh/src/session-call.js';
import { eventFactOf } from '../lib/harness/dsh/event-facts.js';
import { assistantMessage, requestHeader, sessionLog, stepEnd, stepStart, systemMessage, turnEnd, turnStart, userMessage } from './helpers/dsh-events.js';

const CHECKOUT = process.env.SW_DSH_CHECKOUT;
const SESSION_LIB = 'packages/core/session/lib/index.js';
const LLM_LIB = 'packages/llm/llm/lib/index.js';

const skip = !CHECKOUT ? 'SW_DSH_CHECKOUT is unset'
  : !existsSync(join(CHECKOUT, SESSION_LIB)) ? `SW_DSH_CHECKOUT names no ${SESSION_LIB}`
  : !existsSync(join(CHECKOUT, LLM_LIB)) ? `SW_DSH_CHECKOUT names no ${LLM_LIB}`
  : false;

const fromCheckout = path => import(pathToFileURL(join(CHECKOUT, path)).href);
const [sessionPackage, llmPackage] = skip ? [null, null] : await Promise.all([SESSION_LIB, LLM_LIB].map(fromCheckout));

const kitOf = () => ({
  AssistantStreamAccumulator: llmPackage.AssistantStreamAccumulator,
  BlockAssembler: llmPackage.BlockAssembler,
  lastAssistantStreamChunk: llmPackage.lastAssistantStreamChunk,
  errorChain: llmPackage.errorChain,
});

const TOOLS = [{ name: 'read', description: 'Read a file.', parameters: { type: 'object', properties: {} } }];
const SELECTION = { provider: 'deepseek', model: 'deepseek-v4-pro', reasoningEffort: 'high' };
const PURPOSE = 'session-call-test';

// A log of one finished turn whose request header holds tools, held as a detached `Session`; `index` is the `seq → eventFactOf` Map the host's feed keeps for it.
function loggedSession() {
  const header = requestHeader();
  const events = [
    systemMessage(), turnStart(), userMessage({ text: 'first request' }), stepStart(),
    { ...header, data: { ...header.data, header: { ...header.data.header, tools: TOOLS } } },
    assistantMessage({ text: 'first reply' }), stepEnd(), turnEnd(),
  ];
  const session = sessionPackage.Session.create(
    'session-call', sessionLog(events), { version: 4, id: 'session-call', createdAt: 1, isSeeded: false, cwd: '/repo', delegationDepth: 0 }, 0,
  );
  return { session, index: new Map(session.snapshotEvents().map(event => [event.seq, eventFactOf(event)])), headerSeq: events.findIndex(event => event.data?.header !== undefined) };
}

async function* chunks(...list) {
  for (const chunk of list) yield chunk;
}

const USAGE = { type: 'usage', usage: { inputTokens: 900, outputTokens: 30, cacheReadTokens: 600, cacheWriteTokens: 100 } };
const FINISH_STOP = { type: 'finish', reason: { kind: 'stop' } };
const reply = text => [
  { type: 'block-start', index: 0, blockType: 'text' },
  { type: 'text-delta', index: 0, text },
  { type: 'block-end', index: 0, block: { type: 'text', text } },
];

test('the request is the given route over the derived history and the caller\'s tail with its purpose and signal, and the result carries the call\'s own evidence: the route, the input, the stream, its real finish, its usage as the host reads it and the assembled text', { skip }, async () => {
  const { session, index, headerSeq } = loggedSession();
  const calls = [];
  const llm = { stream(options) { calls.push(options); return chunks(...reply('{"scores":{}}'), USAGE, FINISH_STOP); } };
  const signal = new AbortController().signal;

  const result = await streamSessionCall({ llm, session, index, selection: SELECTION, tailText: 'Score the bucket.', purpose: PURPOSE, signal, kit: kitOf() });

  const tail = { role: 'user', content: [{ type: 'text', text: 'Score the bucket.' }] };
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], { ...SELECTION, messages: [...session.deriveMessages(), tail], tools: TOOLS, toolHistory: session.toolHistory(), sessionId: 'session-call', purpose: PURPOSE, signal });
  assert.deepEqual(result.chosen, SELECTION);
  assert.deepEqual(result.input, { throughSeq: session.seq - 1, headerSeq, tail });
  assert.equal(llmPackage.joinAssistantStreamText(result.stream), '{"scores":{}}');
  assert.deepEqual(result.finish, FINISH_STOP);
  assert.deepEqual(result.usage, { input: 900, output: 30, cacheRead: 600, cacheWrite: 100 });
  assert.equal(result.text, '{"scores":{}}');
  assert.deepEqual(result.blocks, [{ type: 'text', text: '{"scores":{}}' }]);
  assert.equal(result.thrown, undefined);
  assert.equal(result.carrierCache, null, 'with no carrier record the call observes no evidence');
  assert.equal(typeof result.endedAt, 'number');
});

test('a stream that throws after some chunks keeps them: the thrown message, the usage reported before the throw, no finish and no assembled blocks or text', { skip }, async () => {
  const { session, index } = loggedSession();
  async function* breaking() {
    yield* reply('partial');
    yield USAGE;
    throw new TypeError('socket closed', { cause: new Error('reset') });
  }

  const result = await streamSessionCall({ llm: { stream: breaking }, session, index, selection: SELECTION, tailText: 'x', purpose: PURPOSE, signal: new AbortController().signal, kit: kitOf() });

  assert.deepEqual(result.thrown, { message: 'socket closed: reset' });
  assert.equal(llmPackage.joinAssistantStreamText(result.stream), 'partial');
  assert.deepEqual(result.usage, { input: 900, output: 30, cacheRead: 600, cacheWrite: 100 });
  assert.equal(result.finish, undefined);
  assert.equal(result.blocks, undefined);
  assert.equal(result.text, undefined);
  assert.equal(typeof result.endedAt, 'number');
});

test('the observer is dispatched before the carrier scope opens, and the scope stands around the call that starts the stream and the whole iteration: the order the adapter\'s evidence for this request depends on', { skip }, async () => {
  const { session, index } = loggedSession();
  const order = [];
  const observer = { dispatch: ({ options }) => order.push(`dispatch ${options.purpose}`), chunk: () => order.push('chunk') };
  const carrier = {
    scope: () => (order.push('scope'), {
      run: async (body) => { order.push('run'); try { return await body(); } finally { order.push('run end'); } },
      evidence: () => (order.push('evidence'), { results: [{ result: 'native' }], omitted: 0 }),
    }),
  };
  const llm = { stream() { order.push('stream'); return chunks(...reply('x'), FINISH_STOP); } };

  const result = await streamSessionCall({ llm, session, index, selection: SELECTION, tailText: 'x', purpose: PURPOSE, signal: new AbortController().signal, kit: kitOf(), observer, carrier });

  assert.deepEqual(order, [`dispatch ${PURPOSE}`, 'scope', 'run', 'stream', 'chunk', 'chunk', 'chunk', 'chunk', 'run end', 'evidence']);
  assert.deepEqual(result.carrierCache, { results: [{ result: 'native' }], omitted: 0 });
});

test('the observer is dispatched with the very options the stream receives and the call\'s own input, before the request is sent, and is told of each chunk once it is accumulated', { skip }, async () => {
  const { session, index } = loggedSession();
  const text = '{"scores":{}}';
  const cut = Math.floor(text.length / 2);
  const calls = [];
  const seen = [];
  const streamed = [];
  let request;
  const observer = {
    dispatch(handed) { request = handed; seen.push(['dispatch', calls.length]); },
    chunk() { seen.push(['chunk', calls.length]); streamed.push(llmPackage.joinAssistantStreamText(request.stream())); },
  };
  const llm = {
    stream(options) {
      calls.push(options);
      return chunks({ type: 'block-start', index: 0, blockType: 'text' }, { type: 'text-delta', index: 0, text: text.slice(0, cut) }, { type: 'text-delta', index: 0, text: text.slice(cut) }, { type: 'block-end', index: 0, block: { type: 'text', text } }, FINISH_STOP);
    },
  };

  const result = await streamSessionCall({ llm, session, index, selection: SELECTION, tailText: 'x', purpose: PURPOSE, signal: new AbortController().signal, kit: kitOf(), observer });

  assert.deepEqual(seen, [['dispatch', 0], ...Array.from({ length: 5 }, () => ['chunk', 1])], 'dispatched before the request is sent, then one note for each of the five chunks');
  assert.equal(request.options, calls[0], 'the options are the very object the stream received');
  assert.equal(request.input, result.input, 'the input is the call\'s own');
  assert.deepEqual(streamed, ['', text.slice(0, cut), text, text, text], 'stream() answers the accumulator as it stands at each note');
  assert.deepEqual(request.stream(), result.stream, 'and as it ended');
  assert.deepEqual(Object.keys(request).sort(), ['input', 'options', 'stream']);
});

test('a request that cannot be sent is dispatched and then rejects with the error itself, while a request that cannot be built is never dispatched', { skip }, async () => {
  const { session, index } = loggedSession();
  const refused = new Error('stream boom');
  const dispatches = [];
  const observer = { dispatch: request => dispatches.push(request), chunk() { throw new Error('no chunk was accumulated'); } };
  const call = (llm, target = session) => streamSessionCall({ llm, session: target, index, selection: SELECTION, tailText: 'x', purpose: PURPOSE, signal: new AbortController().signal, kit: kitOf(), observer });

  const sent = [];
  await assert.rejects(call({ stream(options) { sent.push(options); throw refused; } }), error => error === refused);
  assert.equal(dispatches.length, 1, 'the request was dispatched');
  assert.equal(dispatches[0].options, sent[0]);

  const deriving = Object.create(session, { deriveMessages: { value() { throw new Error('derive boom'); } } });
  await assert.rejects(call({ stream: () => chunks() }, deriving), /derive boom/u);
  assert.equal(dispatches.length, 1, 'nothing was dispatched for a request that could not be built');
});

// The host's production entry over a real monitor, its records kept in order as the log would hold them.
function entryOver(llm) {
  const records = [];
  const published = [];
  const monitor = createInnerMonitor({
    appendPluginRecord: (session, type, data) => (records.push({ seq: records.length + 1, type, data }), records.length),
    publish: sessionId => published.push(sessionId),
  });
  return { records, published, monitor, sessionCall: createSessionCall({ llm, kit: kitOf(), monitor }) };
}

test('a call of any caller that settles nothing is left whole by the entry: its attempt, its call with the stream and an end that says it completed, and no entry in flight', { skip }, async () => {
  const { session, index } = loggedSession();
  const { records, published, monitor, sessionCall } = entryOver({ stream: () => chunks(...reply('hello'), USAGE, FINISH_STOP) });

  const answer = await sessionCall({ session, index, selection: SELECTION, tailText: 'x', purpose: 'a-third-caller', signal: new AbortController().signal });

  assert.deepEqual(records.map(({ type }) => type), [INNER_ATTEMPT_RECORD_TYPE, INNER_CALL_RECORD_TYPE, INNER_END_RECORD_TYPE]);
  assert.equal(records[1].data.attempt, records[0].seq, 'the call names its attempt');
  assert.equal(records[1].data.purpose, 'a-third-caller');
  assert.equal(llmPackage.joinAssistantStreamText(records[1].data.stream), 'hello');
  assert.deepEqual([records[2].data.attempt, records[2].data.outcome], [records[0].seq, 'completed']);
  assert.deepEqual(monitor.live(session.id), []);
  assert.equal(published.at(-1), session.id, 'and the close is published');
  assert.equal(answer.text, 'hello');
});

test('the entry closes a call it could not finish as failed, a stream that threw with the call it left and a request that never went with none', { skip }, async () => {
  const { session, index } = loggedSession();
  async function* breaking() {
    yield* reply('partial');
    throw new TypeError('socket closed');
  }
  const threw = entryOver({ stream: breaking });
  await threw.sessionCall({ session, index, selection: SELECTION, tailText: 'x', purpose: 'a-third-caller', signal: new AbortController().signal });
  assert.deepEqual(threw.records.map(({ type }) => type), [INNER_ATTEMPT_RECORD_TYPE, INNER_CALL_RECORD_TYPE, INNER_END_RECORD_TYPE]);
  assert.deepEqual([threw.records[2].data.outcome, threw.records[2].data.reason], ['failed', 'socket closed']);
  assert.deepEqual(threw.records[1].data.thrown, { message: 'socket closed' });

  const unsent = entryOver({ stream() { throw new Error('no route'); } });
  await assert.rejects(unsent.sessionCall({ session, index, selection: SELECTION, tailText: 'x', purpose: 'a-third-caller', signal: new AbortController().signal }), /no route/);
  assert.deepEqual(unsent.records.map(({ type }) => type), [INNER_ATTEMPT_RECORD_TYPE, INNER_END_RECORD_TYPE]);
  assert.deepEqual([unsent.records[1].data.outcome, unsent.records[1].data.reason], ['failed', 'no route']);
});
