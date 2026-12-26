// The auxiliary call over a session (`dsh/src/session-call.js`) against the real DSH packages of the checkout `SW_DSH_CHECKOUT` names, imported from it by file path: the real detached `Session` the request is read from and the real stream kit, over a recording `llm.stream`. Without the checkout every case skips. The call's use by the inner seal is `test/dsh.inner-summary.test.js`'s.
import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { createInnerMonitor } from '../dsh/src/inner-monitor.js';
import { INNER_ATTEMPT_RECORD_TYPE, INNER_CALL_RECORD_TYPE, INNER_END_RECORD_TYPE } from '../dsh/src/inner-seal.js';
import { compose } from '../lib/auto-handoff/compose.js';
import { createSessionCall, streamSessionCall } from '../dsh/src/session-call.js';
import { eventFactOf } from '../lib/harness/dsh/event-facts.js';
import { AUTO_HANDOFF_KIND } from '../lib/harness/dsh/auto-entry.js';
import { assistantMessage, requestHeader, sessionLog, stepEnd, stepStart, systemMessage, toolCall, toolResult, turnEnd, turnStart, userMessage } from './helpers/dsh-events.js';
import { handoffViewOfSession } from './helpers/dsh-handoff-view.js';
import { loadSessionFixture, sessionFixtureSkip } from './helpers/dsh-session-fixture.js';

const CHECKOUT = process.env.SW_DSH_CHECKOUT;
const LLM_LIB = 'packages/llm/llm/lib/index.js';

const skip = sessionFixtureSkip(CHECKOUT, LLM_LIB);

const fromCheckout = path => import(pathToFileURL(join(CHECKOUT, path)).href);
const [fixture, llmPackage] = skip ? [null, null] : await Promise.all([loadSessionFixture(), fromCheckout(LLM_LIB)]);

const kitOf = () => ({
  AssistantStreamAccumulator: llmPackage.AssistantStreamAccumulator,
  BlockAssembler: llmPackage.BlockAssembler,
  lastAssistantStreamChunk: llmPackage.lastAssistantStreamChunk,
  errorChain: llmPackage.errorChain,
  resolveRetryPolicy: llmPackage.resolveRetryPolicy,
});

const TOOLS = [{ name: 'read', description: 'Read a file.', parameters: { type: 'object', properties: {} } }];
const SELECTION = { provider: 'deepseek', model: 'deepseek-v4-pro', reasoningEffort: 'high' };
const PURPOSE = 'session-call-test';
// Where the policy cuts the history of a call over `session`: the start of the handoff in its pause, none where there is none.
const cutOf = session => compose(handoffViewOfSession(session), { purpose: PURPOSE, tail: 'x', selection: SELECTION }).cut;

// A log of one finished turn whose request header holds tools, held as a detached `Session`; `cut` is where the policy cuts its history (none, with no handoff in its pause) and `index` the `seq → eventFactOf` Map its feed keeps.
function loggedSession() {
  const header = requestHeader();
  const events = [
    systemMessage(), turnStart(), userMessage({ text: 'first request' }), stepStart(),
    { ...header, data: { ...header.data, header: { ...header.data.header, tools: TOOLS } } },
    assistantMessage({ text: 'first reply' }), stepEnd(), turnEnd(),
  ];
  const session = fixture.detachedSession({ version: 4, id: 'session-call', createdAt: 1, isSeeded: false, cwd: '/repo', delegationDepth: 0 }, { seed: sessionLog(events) });
  return { session, cut: cutOf(session), index: new Map(session.snapshotEvents().map(event => [event.seq, eventFactOf(event)])), headerSeq: events.findIndex(event => event.data?.header !== undefined) };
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
  const { session, cut, index, headerSeq } = loggedSession();
  const calls = [];
  const llm = { stream(options) { calls.push(options); return chunks(...reply('{"scores":{}}'), USAGE, FINISH_STOP); } };
  const signal = new AbortController().signal;

  const result = await streamSessionCall({ llm, session, cut, index, selection: SELECTION, tailText: 'Score the bucket.', purpose: PURPOSE, signal, kit: kitOf() });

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
  const { session, cut, index } = loggedSession();
  async function* breaking() {
    yield* reply('partial');
    yield USAGE;
    throw new TypeError('socket closed', { cause: new Error('reset') });
  }

  const result = await streamSessionCall({ llm: { stream: breaking }, session, cut, index, selection: SELECTION, tailText: 'x', purpose: PURPOSE, signal: new AbortController().signal, kit: kitOf() });

  assert.deepEqual(result.thrown, { message: 'socket closed: reset' });
  assert.equal(llmPackage.joinAssistantStreamText(result.stream), 'partial');
  assert.deepEqual(result.usage, { input: 900, output: 30, cacheRead: 600, cacheWrite: 100 });
  assert.equal(result.finish, undefined);
  assert.equal(result.blocks, undefined);
  assert.equal(result.text, undefined);
  assert.equal(typeof result.endedAt, 'number');
});

test('the observer is dispatched before the carrier scope opens, and the scope stands around the call that starts the stream and the whole iteration: the order the adapter\'s evidence for this request depends on', { skip }, async () => {
  const { session, cut, index } = loggedSession();
  const order = [];
  const observer = { dispatch: ({ options }) => order.push(`dispatch ${options.purpose}`), chunk: () => order.push('chunk') };
  const carrier = {
    scope: () => (order.push('scope'), {
      run: async (body) => { order.push('run'); try { return await body(); } finally { order.push('run end'); } },
      evidence: () => (order.push('evidence'), { results: [{ result: 'native' }], omitted: 0 }),
    }),
  };
  const llm = { stream() { order.push('stream'); return chunks(...reply('x'), FINISH_STOP); } };

  const result = await streamSessionCall({ llm, session, cut, index, selection: SELECTION, tailText: 'x', purpose: PURPOSE, signal: new AbortController().signal, kit: kitOf(), observer, carrier });

  assert.deepEqual(order, [`dispatch ${PURPOSE}`, 'scope', 'run', 'stream', 'chunk', 'chunk', 'chunk', 'chunk', 'run end', 'evidence']);
  assert.deepEqual(result.carrierCache, { results: [{ result: 'native' }], omitted: 0 });
});

test('the observer is dispatched with the very options the stream receives and the call\'s own input, before the request is sent, and is told of each chunk once it is accumulated', { skip }, async () => {
  const { session, cut, index } = loggedSession();
  const text = '{"scores":{}}';
  const half = Math.floor(text.length / 2);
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
      return chunks({ type: 'block-start', index: 0, blockType: 'text' }, { type: 'text-delta', index: 0, text: text.slice(0, half) }, { type: 'text-delta', index: 0, text: text.slice(half) }, { type: 'block-end', index: 0, block: { type: 'text', text } }, FINISH_STOP);
    },
  };

  const result = await streamSessionCall({ llm, session, cut, index, selection: SELECTION, tailText: 'x', purpose: PURPOSE, signal: new AbortController().signal, kit: kitOf(), observer });

  assert.deepEqual(seen, [['dispatch', 0], ...Array.from({ length: 5 }, () => ['chunk', 1])], 'dispatched before the request is sent, then one note for each of the five chunks');
  assert.equal(request.options, calls[0], 'the options are the very object the stream received');
  assert.equal(request.input, result.input, 'the input is the call\'s own');
  assert.deepEqual(streamed, ['', text.slice(0, half), text, text, text], 'stream() answers the accumulator as it stands at each note');
  assert.deepEqual(request.stream(), result.stream, 'and as it ended');
  assert.deepEqual(Object.keys(request).sort(), ['input', 'options', 'stream']);
});

test('a request that cannot be sent is dispatched and then rejects with the error itself, while a request that cannot be built is never dispatched', { skip }, async () => {
  const { session, cut, index } = loggedSession();
  const refused = new Error('stream boom');
  const dispatches = [];
  const observer = { dispatch: request => dispatches.push(request), chunk() { throw new Error('no chunk was accumulated'); } };
  const call = (llm, target = session) => streamSessionCall({ llm, session: target, cut, index, selection: SELECTION, tailText: 'x', purpose: PURPOSE, signal: new AbortController().signal, kit: kitOf(), observer });

  const sent = [];
  await assert.rejects(call({ stream(options) { sent.push(options); throw refused; } }), error => error === refused);
  assert.equal(dispatches.length, 1, 'the request was dispatched');
  assert.equal(dispatches[0].options, sent[0]);

  const deriving = Object.create(session, { deriveMessages: { value() { throw new Error('derive boom'); } } });
  await assert.rejects(call({ stream: () => chunks() }, deriving), /derive boom/u);
  assert.equal(dispatches.length, 1, 'nothing was dispatched for a request that could not be built');
});

// The host's production entry over a real monitor, its records kept in order as the log would hold them.
function entryOver(llm, readSession) {
  const records = [];
  const published = [];
  const monitor = createInnerMonitor({
    appendPluginRecord: (session, type, data) => (records.push({ seq: records.length + 1, type, data }), records.length),
    publish: sessionId => published.push(sessionId),
  });
  return { records, published, monitor, sessionCall: createSessionCall({ llm, kit: kitOf(), monitor, readSession }) };
}

test('a call of any caller that settles nothing is left whole by the entry: its attempt, its call with the stream and an end that says it completed, and no entry in flight', { skip }, async () => {
  const { session, cut, index } = loggedSession();
  const { records, published, monitor, sessionCall } = entryOver({ stream: () => chunks(...reply('hello'), USAGE, FINISH_STOP) });

  const answer = await sessionCall({ session, cut, index, selection: SELECTION, tailText: 'x', purpose: 'a-third-caller', signal: new AbortController().signal });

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
  const { session, cut, index } = loggedSession();
  async function* breaking() {
    yield* reply('partial');
    throw new TypeError('socket closed');
  }
  const threw = entryOver({ stream: breaking });
  await threw.sessionCall({ session, cut, index, selection: SELECTION, tailText: 'x', purpose: 'a-third-caller', signal: new AbortController().signal });
  assert.deepEqual(threw.records.map(({ type }) => type), [INNER_ATTEMPT_RECORD_TYPE, INNER_CALL_RECORD_TYPE, INNER_END_RECORD_TYPE]);
  assert.deepEqual([threw.records[2].data.outcome, threw.records[2].data.reason], ['failed', 'socket closed']);
  assert.deepEqual(threw.records[1].data.thrown, { message: 'socket closed' });

  const unsent = entryOver({ stream() { throw new Error('no route'); } });
  await assert.rejects(unsent.sessionCall({ session, cut, index, selection: SELECTION, tailText: 'x', purpose: 'a-third-caller', signal: new AbortController().signal }), /no route/);
  assert.deepEqual(unsent.records.map(({ type }) => type), [INNER_ATTEMPT_RECORD_TYPE, INNER_END_RECORD_TYPE]);
  assert.deepEqual([unsent.records[1].data.outcome, unsent.records[1].data.reason], ['failed', 'no route']);
});

// ── A request that failed for a while is sent again ─────────────────────────────────────────────────────────

const errorFinish = (code, extra) => ({ type: 'finish', reason: { kind: 'error', failure: { message: `${code} from the provider`, code, ...extra } } });
// A route's policy as `llm.providerRetryPolicy` answers it, its waits short.
const policyOf = config => llmPackage.resolveRetryPolicy({ backoff: { initialDelayMs: 1, maxDelayMs: 5 }, ...config }, 'session-call-test');
const NORMAL = skip ? null : policyOf({ mode: 'normal', maxRetries: 2, retryableCodes: ['SERVER'] });

// A call through the entry over an `llm` that answers the n-th request with the n-th of `replies`, the last one again after them, under `policy`; `settled` collects what the caller was handed.
function retriedCall({ replies, policy = () => NORMAL, signal = new AbortController().signal, claimedMessages, requested = () => {} }) {
  const { session, cut, index } = loggedSession();
  const sent = [];
  const asked = [];
  const settled = [];
  const signals = [];
  const llm = {
    stream(options) { sent.push(options); requested(); return chunks(...replies[Math.min(sent.length, replies.length) - 1]); },
    providerRetryPolicy(provider) { asked.push(provider); return policy(); },
  };
  const entry = entryOver(llm);
  const run = () => entry.sessionCall({ session, cut, index, selection: SELECTION, tailText: 'x', purpose: PURPOSE, signal, claimedMessages }, (answer, callSignal) => {
    settled.push(answer);
    signals.push(callSignal);
    return 'settled';
  });
  return { ...entry, sent, asked, settled, signals, run };
}
const recordsOfType = (records, type) => records.filter(record => record.type === type);

test('a request that drew a code the route\'s policy retries is sent again up to the policy\'s count, a stream cut off midway included: each request an attempt of its own, and the caller is handed the last answer alone', { skip }, async () => {
  const cutOff = [...reply('half of a rep'), errorFinish('SERVER')];
  const recovered = retriedCall({ replies: [cutOff, [errorFinish('SERVER')], [...reply('whole'), FINISH_STOP]] });

  assert.equal(await recovered.run(), 'settled');

  assert.equal(recovered.sent.length, 3);
  assert.deepEqual(recovered.asked[0], SELECTION.provider, 'the policy is the request\'s own route\'s');
  assert.deepEqual(recovered.settled.map(answer => answer.text), ['whole']);
  const attempts = recordsOfType(recovered.records, INNER_ATTEMPT_RECORD_TYPE);
  const ends = recordsOfType(recovered.records, INNER_END_RECORD_TYPE);
  assert.equal(attempts.length, 3);
  assert.deepEqual(ends.map(({ data }) => [data.attempt, data.outcome]), [[attempts[0].seq, 'failed'], [attempts[1].seq, 'failed']], 'the last attempt is the caller\'s to close');
  assert.deepEqual(recordsOfType(recovered.records, INNER_CALL_RECORD_TYPE).map(({ data }) => [data.attempt, llmPackage.joinAssistantStreamText(data.stream)]), [[attempts[0].seq, 'half of a rep'], [attempts[1].seq, '']]);

  const spent = retriedCall({ replies: [[errorFinish('SERVER')]] });
  await spent.run();
  assert.equal(spent.sent.length, 3, 'the first request and the two the policy allows');
  assert.equal(spent.settled[0].finish.reason.failure.code, 'SERVER', 'the last failure is what the caller reads');
});

test('a request is sent once where its failure is none the route\'s policy waits for: a code it does not list, a provider that asks for a longer wait than the policy\'s longest, and a route with no adapter', { skip, timeout: 10_000 }, async () => {
  const unregistered = () => { throw new llmPackage.LlmError('no adapter registered for provider "deepseek"', 'NO_ADAPTER'); };
  for (const [label, built] of [
    ['a code the policy does not list', retriedCall({ replies: [[errorFinish('AUTH')]] })],
    ['a wait longer than the longest', retriedCall({ replies: [[errorFinish('SERVER', { providerRetryAfterMs: 6 })]] })],
    ['a route with no adapter', retriedCall({ replies: [[errorFinish('NO_ADAPTER')]], policy: unregistered })],
  ]) {
    await built.run();
    assert.equal(built.sent.length, 1, label);
    assert.equal(built.settled.length, 1, `${label}: the caller reads the failure`);
  }
  // The backoff is far longer than the case is given, so it ends in time only where the provider's own wait is the one waited.
  const slow = () => policyOf({ mode: 'normal', retryableCodes: ['SERVER'], backoff: { initialDelayMs: 60_000, maxDelayMs: 60_000 } });
  const asked = retriedCall({ replies: [[errorFinish('SERVER', { providerRetryAfterMs: 1 })], [FINISH_STOP]], policy: slow });
  await asked.run();
  assert.equal(asked.sent.length, 2, 'a wait within the longest is waited');
});

test('a route whose policy retries without a bound is retried by the DSH default in its place: a code the default does not list is sent once, one it lists is sent again up to the default count', { skip, timeout: 10_000 }, async () => {
  const always = () => policyOf({ mode: 'always' });
  const unlisted = retriedCall({ replies: [[errorFinish('UNKNOWN')], [FINISH_STOP]], policy: always });
  await unlisted.run();
  assert.equal(unlisted.sent.length, 1);

  const listed = retriedCall({ replies: [[errorFinish('TRANSPORT', { providerRetryAfterMs: 1 })]], policy: always });
  await listed.run();
  assert.equal(listed.sent.length, llmPackage.resolveRetryPolicy(undefined, 'session-call-test').maxRetries + 1);
});

test('a Stop while a request is due to be sent again ends the wait at once and settles the call as cancelled: no request follows, and the caller reads the last answer under a signal aborted with the Stop\'s reason, its attempt still its own to close', { skip, timeout: 10_000 }, async () => {
  const reason = { kind: 'user' };
  const slow = () => llmPackage.resolveRetryPolicy({ mode: 'normal', backoff: { initialDelayMs: 60_000, maxDelayMs: 60_000 } }, 'session-call-test');
  const claimed = { role: 'user', content: [{ type: 'text', text: 'a message the step took' }] };
  for (const [label, claimedMessages, during] of [
    ['during the wait, over committed history', [], 'wait'],
    ['while the request is out, over a claimed message', [claimed], 'request'],
  ]) {
    const controller = new AbortController();
    const stop = () => controller.abort(reason);
    const stopped = retriedCall({
      replies: [[errorFinish('SERVER')], [FINISH_STOP]], signal: controller.signal, claimedMessages,
      requested: during === 'request' ? stop : undefined,
      policy: () => { if (during === 'wait') setImmediate(stop); return slow(); },
    });

    assert.equal(await stopped.run(), 'settled', label);

    assert.equal(stopped.sent.length, 1, label);
    assert.deepEqual(stopped.settled.map(answer => answer.finish.reason.failure.code), ['SERVER'], label);
    assert.deepEqual([stopped.signals[0].aborted, stopped.signals[0].reason], [true, reason], label);
    assert.deepEqual(recordsOfType(stopped.records, INNER_END_RECORD_TYPE), [], `${label}: the entry closed nothing`);
  }
});

// ── The surface of a call stops where a handoff begins ──────────────────────────────────────────────────────

// A log of a work turn with a read answered in its first step, and then a handoff begun in the shape `begin` names and its skeleton fetched and answered with success. `auto`: the entry message; `slash`: the user's message that is the gesture alone, the harness's injection beside it and the skill's instructions after them; `mixed`: the same where the gesture stands in the user's own words about the task; `call`: the model's skill call batched with a read, both answered; `bare`: the skeleton alone. `startSeq` is the event the handoff begins with.
function handoffLog(begin) {
  const header = requestHeader();
  const read = toolCall({ callId: 'read-1', name: 'read' });
  const work = [
    systemMessage(), turnStart(), userMessage({ text: 'first request' }), stepStart(),
    { ...header, data: { ...header.data, header: { ...header.data.header, tools: TOOLS } } },
    assistantMessage({ text: 'work reply', toolCalls: [{ id: 'read-1', name: 'read' }] }), read,
    { ...toolResult({ callId: 'read-1', text: 'file text' }), sourceEventSeqs: [read.seq] }, stepEnd(),
  ];
  const handoff = [];
  let step = 2;
  let start;
  if (begin === 'auto') handoff.push(start = userMessage({ text: 'handoff entry', kind: AUTO_HANDOFF_KIND }));
  if (begin === 'slash' || begin === 'mixed') {
    const said = userMessage({ text: begin === 'slash' ? '/sw-handoff next: keep the tests' : 'keep working on the task, and /sw-handoff when done' });
    const invocation = userMessage({ text: 'skill body', kind: 'skill-invocation', name: 'sw-handoff', form: 'instructions' });
    handoff.push(said, userMessage({ text: 'the catalog', kind: 'skill-catalog' }), invocation);
    start = begin === 'slash' ? said : invocation;
  }
  if (begin === 'call') {
    const load = assistantMessage({ text: 'loading', toolCalls: [{ id: 'skill-1', name: 'skill', arguments: '{"name":"sw-handoff"}' }, { id: 'read-2', name: 'read' }], step });
    const loadCall = toolCall({ callId: 'skill-1', name: 'skill', arguments: '{"name":"sw-handoff"}', step });
    const readCall = toolCall({ callId: 'read-2', name: 'read', step });
    const loaded = { ...toolResult({ callId: 'skill-1', text: 'skill body', step }), sourceEventSeqs: [loadCall.seq] };
    const second = { ...toolResult({ callId: 'read-2', text: 'second file', step }), sourceEventSeqs: [readCall.seq] };
    handoff.push(stepStart({ step }), start = load, loadCall, readCall, loaded, second, stepEnd({ step }));
    step += 1;
  }
  const skeleton = assistantMessage({ text: 'fetching', toolCalls: [{ id: 'skel-1', name: 'get_turn_skeleton' }], step });
  const logged = toolCall({ callId: 'skel-1', name: 'get_turn_skeleton', step });
  handoff.push(stepStart({ step }), skeleton, logged, { ...toolResult({ callId: 'skel-1', text: 'the skeleton', step }), sourceEventSeqs: [logged.seq] }, stepEnd({ step }));
  const events = [...work, ...handoff];
  const session = fixture.detachedSession({ version: 4, id: 'handoff-call', createdAt: 1, isSeeded: false, cwd: '/repo', delegationDepth: 0 }, { seed: sessionLog(events) });
  const all = session.snapshotEvents();
  return { session, cut: cutOf(session), index: new Map(all.map(event => [event.seq, eventFactOf(event)])), events: all, startSeq: events.indexOf(start ?? skeleton) };
}

const textOf = message => message.content.map(block => block.text ?? block.name ?? '').join('|');
// The ids of the calls in `messages` and of the results, each side alone, which the pairing is judged by.
const idsOf = messages => ({
  calls: messages.flatMap(message => message.content.filter(block => block.type === 'tool-call').map(block => block.id)),
  results: messages.filter(message => message.role === 'tool').map(message => message.toolCallId),
});
const WORK = ['You are a coding agent.', 'first request', 'work reply|read', 'file text'];

test('a call during a handoff\'s pause sees the surface only up to where the handoff began, whichever way it began, with the calls ahead of it paired with their results, and the cut it recorded is the one it sent', { skip }, async () => {
  // A gesture that stands in the user\'s own words about the task is part of that task: the handoff begins at the instructions the host injects, and the message stays.
  const kept = { mixed: [...WORK, 'keep working on the task, and /sw-handoff when done', 'the catalog'] };
  for (const begin of ['auto', 'slash', 'mixed', 'call', 'bare']) {
    const { session, cut, index, events, startSeq } = handoffLog(begin);
    const full = session.deriveMessages();
    const sent = [];
    const { records, sessionCall } = entryOver({ stream(options) { sent.push(options); return chunks(...reply('ok'), USAGE, FINISH_STOP); } });
    const claimed = { role: 'user', content: [{ type: 'text', text: 'a message the step took' }] };

    await sessionCall({ session, cut, index, selection: SELECTION, tailText: 'Score the bucket.', purpose: PURPOSE, signal: new AbortController().signal, claimedMessages: [claimed], events });

    const history = sent[0].messages.slice(0, -2);
    assert.deepEqual(history, full.slice(0, history.length), `${begin}: a strict prefix of the whole surface`);
    assert.deepEqual(history.map(textOf), kept[begin] ?? WORK, `${begin}: the work, its read answered, and nothing of the handoff`);
    const { calls, results } = idsOf(history);
    assert.deepEqual([calls, results], [['read-1'], ['read-1']], `${begin}: every call ahead of the cut has its result and every result its call`);
    assert.deepEqual(sent[0].messages.slice(-2).map(textOf), ['a message the step took', 'Score the bucket.']);
    assert.deepEqual(sent[0].tools, TOOLS);
    assert.deepEqual(sent[0].toolHistory, session.toolHistory());
    if (begin === 'call') assert.equal(full.some(message => message.role === 'tool' && message.toolCallId === 'read-2'), true, 'the batch\'s other result is on the surface the cut leaves behind');
    // The records the monitor persisted: the request's count of messages and the log position the history ends at.
    const [attempt, call] = records;
    assert.equal(attempt.data.request.messages.count, history.length + 1, `${begin}: the attempt record counts what was sent`);
    assert.equal(call.data.input.throughSeq, startSeq - 1, `${begin}: the call record ends the history before the handoff's start`);
  }
});

test('a call over a session with no pause sends the whole surface and records the whole log as its history, and reads no event of the log', { skip }, async () => {
  const { session, cut, index } = loggedSession();
  const calls = [];
  const readSession = async () => { throw new Error('no read is wanted'); };
  const { records, sessionCall } = entryOver({ stream(options) { calls.push(options); return chunks(...reply('ok'), USAGE, FINISH_STOP); } }, readSession);

  await sessionCall({ session, cut, index, selection: SELECTION, tailText: 'x', purpose: PURPOSE, signal: new AbortController().signal });

  assert.deepEqual(calls[0].messages.slice(0, -1), session.deriveMessages());
  assert.equal(records[1].data.input.throughSeq, session.seq - 1);
});

test('the events a cut projects from are the caller\'s own read when it gives one and a read of the session\'s log otherwise, and a read that holds no event of a surface node, or fails, is a request that is never dispatched', { skip }, async () => {
  const { session, cut, index, events } = handoffLog('auto');
  const dispatched = [];
  const llm = { stream(options) { dispatched.push(options); return chunks(...reply('ok'), USAGE, FINISH_STOP); } };
  const call = (extra) => streamSessionCall({ llm, session, cut, index, selection: SELECTION, tailText: 'x', purpose: PURPOSE, signal: new AbortController().signal, kit: kitOf(), ...extra });
  const read = [];

  await call({ readSession: async (id) => { read.push(id); return { events }; } });
  assert.deepEqual(read, ['handoff-call'], 'the session\'s own log is read once, by its id');
  await call({ events, readSession: async () => { throw new Error('the caller\'s read is the one'); } });
  assert.equal(dispatched.length, 2);

  await assert.rejects(call({ events: events.filter(event => event.seq !== 2) }), /holds no event 2 of its surface/u);
  await assert.rejects(call({ readSession: async () => { throw new Error('the store is gone'); } }), /the store is gone/u);
  await assert.rejects(call({}), /no event read was given/u);
  assert.equal(dispatched.length, 2, 'nothing was dispatched for a request that could not be built');

  const entry = (readSession, extra) => {
    const sent = [];
    const { records, sessionCall } = entryOver({ stream(options) { sent.push(options); return chunks(...reply('ok'), USAGE, FINISH_STOP); } }, readSession);
    return { sent, records, run: () => sessionCall({ session, cut, index, selection: SELECTION, tailText: 'x', purpose: PURPOSE, signal: new AbortController().signal, ...extra }) };
  };
  for (const [label, built, rejection] of [
    ['an event the read lacks', entry(async () => ({ events: events.filter(event => event.seq !== 2) })), /holds no event 2 of its surface/u],
    ['a read that fails', entry(async () => { throw new Error('the store is gone'); }), /the store is gone/u],
  ]) {
    await assert.rejects(built.run(), rejection, label);
    assert.equal(built.sent.length, 0, `${label}: the stream was never called`);
    assert.deepEqual(built.records, [], `${label}: no attempt, call or end is recorded for a request that could not be built`);
  }
});
