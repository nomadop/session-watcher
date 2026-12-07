// The bucket score calibration (`dsh/src/bucket-score.js`) as a listener of `agent/pre-step`, against the real DSH packages of the checkout `SW_DSH_CHECKOUT` names, imported from it by file path: the real detached `Session` the request is read from and the real stream kit. The watcher is the one capability handed in: it holds the candidates the tail lists and records the batch the listener hands the formal score, whose own validation is the Engine's (`test/measurement-engine.scores.test.js`) and, over the real loop, `test/dsh.bucket-score.integration.test.js`.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { BUCKET_SCORE_INTERVAL_CALLS, createBucketScore, scoreTailOf } from '../dsh/src/bucket-score.js';
import { createInnerMonitor } from '../dsh/src/inner-monitor.js';
import { INNER_ATTEMPT_RECORD_TYPE, INNER_CALL_RECORD_TYPE, INNER_END_RECORD_TYPE } from '../dsh/src/inner-seal.js';
import { createSessionCall } from '../dsh/src/session-call.js';
import { eventFactOf } from '../lib/harness/dsh/event-facts.js';
import { BUCKET_SCORE_PURPOSE } from '../lib/inner-seal/call-record.js';
import { scoreCandidatesText } from '../lib/wire.js';
import { assistantMessage, continueCheckpoint, requestHeader, sessionLog, stepEnd, stepStart, systemMessage, toolCall, toolResult, turnEnd, turnStart, userMessage } from './helpers/dsh-events.js';
import { symlinkedDirectory } from './helpers/symlink-alias.js';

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
const CANDIDATES = [
  { key: '/repo/a.js', kind: 'file', tier: 'A' },
  { key: '/repo/b.js', kind: 'file', tier: 'A' },
  { key: 'skill:tdd', kind: 'skill', tier: 'N' },
];
const ENTER = { kind: 'enter', messages: [] };

// A log of one finished turn whose request header holds tools, held as a detached `Session`; `index` is the `seq → eventFactOf` Map the host's feed keeps for it.
function loggedSession(id = 'calibrated') {
  const header = requestHeader();
  const events = [
    systemMessage(), turnStart(), userMessage({ text: 'first request' }), stepStart(),
    { ...header, data: { ...header.data, header: { ...header.data.header, tools: TOOLS } } },
    assistantMessage({ text: 'first reply' }), stepEnd(), turnEnd(),
  ];
  const session = sessionPackage.Session.create(
    id, sessionLog(events), { version: 4, id, createdAt: 1, isSeeded: false, cwd: '/repo', delegationDepth: 0 }, 0,
  );
  return { session, index: new Map(session.snapshotEvents().map(event => [event.seq, eventFactOf(event)])) };
}

async function* chunks(...list) {
  for (const chunk of list) yield chunk;
}

const USAGE = { type: 'usage', usage: { inputTokens: 900, outputTokens: 30, cacheReadTokens: 600, cacheWriteTokens: 100 } };
const FINISH_STOP = { type: 'finish', reason: { kind: 'stop' } };
const textChunks = text => [
  { type: 'block-start', index: 0, blockType: 'text' },
  { type: 'text-delta', index: 0, text },
  { type: 'block-end', index: 0, block: { type: 'text', text } },
];
// The stream of a reply that is `text` and stops.
const replyOf = text => () => chunks(...textChunks(text), USAGE, FINISH_STOP);
// The data of the records of `type` the monitor left in the session's log, in order.
const recordsOf = (session, type) => session.snapshotEvents().filter(event => event.type === type).map(event => event.data);

// What the Engine's `getStatus` states of a reading: a step with a baseline stamp has a lamp that is established, whose `mfLocal` is the stamp's own and may be null; a step with none has the stock and baseline at zero and a lamp that states no `mfLocal`.
const statusOf = ({ L, bDefault, cRatio, mfLocal }) => ({
  L, cRatio, rateLamp: bDefault > 0 ? { reliable: true, mfLocal } : { reliable: false, unavailableReason: 'insufficient_data' },
});
const NO_STAMP = { L: 0, bDefault: 0, dead: 400, cRatio: 2 };

/**
 * One calibration over a fake watcher whose candidates are `CANDIDATES` (or the `watcher` given): the listener, its requests, the batches the watcher was handed and the sessions published. `answer(options)` is the stream a request gets.
 * The watcher answers the reads the policy takes and no other, `getStatus` and `getBucketData`, in the shape the Engine gives them: with `reading`, an object the case moves between steps, they state its `L`, `bDefault`, `dead`, `cRatio` and `mfLocal` as a measured step does, and without it the step of a baseline with no stamp yet (`NO_STAMP`), which gives no reading to pace the clock by.
 * `checkpoint()` runs the listener twice, once at the epoch's start, where the counting begins, and once as many calls on as the interval asks. `index` is the `seq → eventFactOf` Map the host's feed keeps for the session, which a case adds the facts of a handoff's events to (`addSkeleton`, `addReady`); `restart()` mounts the listener again, as a host process that starts over the same session does.
 */
function calibration({ answer = replyOf('null'), result = { changed: true, rejected: [] }, candidates = CANDIDATES, enabled = () => true, watcher: given, reading, ...extra } = {}) {
  const { session, index } = loggedSession();
  const state = { epoch: 0, calls: 0, live: true };
  const requests = [];
  const applied = [];
  const published = [];
  const watcher = given ?? {
    scoreCandidates: () => candidates,
    getStatus: () => ({ u: 0.5, ...statusOf(reading ?? NO_STAMP) }),
    getBucketData: () => {
      const { bDefault, dead } = reading ?? NO_STAMP;
      return { bDefault, dead };
    },
    applyScores(batch) { applied.push(batch); return typeof result === 'function' ? result(batch) : result; },
  };
  const llm = { stream(options) { requests.push(options); return answer(options); } };
  const kit = kitOf();
  const sessionCall = createSessionCall({ llm, kit, monitor: createInnerMonitor({ appendPluginRecord: sessionPackage.appendPluginRecord, publish: () => {} }) });
  const mount = () => createBucketScore({
    enabled, progressOf: () => (state.live ? { watcher, epoch: state.epoch, calls: state.calls } : null), eventFacts: () => index, sessionCall, kit, publish: id => published.push(id), ...extra,
  });
  let listener = mount();
  const step = ({ calls = state.calls, signal = new AbortController().signal, next = async () => ENTER, messages = [] } = {}) => {
    state.calls = calls;
    return listener({ agent: { session }, signal, modelSelection: SELECTION, messages }, next);
  };
  // A host process that starts again over the same session: what the policy kept in memory is gone, the log and the watcher are not.
  const restart = () => { listener = mount(); };
  const checkpoint = async (options) => {
    await step({ calls: 0 });
    return step({ ...options, calls: BUCKET_SCORE_INTERVAL_CALLS });
  };
  return { session, index, state, requests, applied, published, step, checkpoint, restart };
}

test('a reply of sparse scores with others N is handed the formal score as the batch of every candidate, the keys it names at its tiers and every other at N, and a change signals the session', { skip }, async () => {
  const rig = calibration({ answer: replyOf('{"scores":{"/repo/a.js":"S","skill:tdd":"A"},"others":"N"}') });
  assert.deepEqual(await rig.checkpoint(), ENTER);
  assert.deepEqual(rig.applied, [{ '/repo/a.js': 'S', 'skill:tdd': 'A', '/repo/b.js': 'N' }]);
  assert.deepEqual(rig.published, ['calibrated']);
});

test('a reply of scores with another others of the tier vocabulary is handed on with it, and one with no others is handed on as the keys it names alone', { skip }, async () => {
  for (const others of ['R', 'S', 'A']) {
    const rig = calibration({ answer: replyOf(JSON.stringify({ scores: { '/repo/a.js': 'N' }, others })) });
    await rig.checkpoint();
    assert.deepEqual(rig.applied, [{ '/repo/a.js': 'N', '/repo/b.js': others, 'skill:tdd': others }], `others ${others}: the candidates left out take it, the key named keeps its own`);
  }
  const bare = calibration({ answer: replyOf('{"scores":{"/repo/a.js":"S","skill:tdd":"A"}}') });
  assert.deepEqual(await bare.checkpoint(), ENTER);
  assert.deepEqual(bare.applied, [{ '/repo/a.js': 'S', 'skill:tdd': 'A' }], 'with no others the batch leaves the other candidates to the score');
  assert.deepEqual(bare.published, ['calibrated']);
  const empty = calibration({ answer: replyOf('{"scores":{}}'), result: { changed: false, rejected: [] } });
  await empty.checkpoint();
  assert.deepEqual(empty.applied, [{}], 'an empty scores with no others is a batch of none');
});

test('an empty scores with others N sets every candidate to N, and a batch that changes nothing signals nobody', { skip }, async () => {
  const rig = calibration({ answer: replyOf('{"scores":{},"others":"N"}'), result: { changed: false, rejected: [] } });
  await rig.checkpoint();
  assert.deepEqual(rig.applied, [{ '/repo/a.js': 'N', '/repo/b.js': 'N', 'skill:tdd': 'N' }]);
  assert.deepEqual(rig.published, []);
});

test('a reply of JSON null scores nothing, and a batch the score refuses whole signals nobody', { skip }, async () => {
  const unscored = calibration({ answer: replyOf(' null\n') });
  await unscored.checkpoint();
  assert.deepEqual([unscored.requests.length, unscored.applied, unscored.published], [1, [], []]);

  const refused = calibration({ answer: replyOf('{"scores":{"/repo/gone.js":"A"},"others":"N"}'), result: { changed: false, rejected: [{ code: 'unknown_resource', key: '/repo/gone.js', value: 'A' }] } });
  await refused.checkpoint();
  assert.deepEqual([refused.applied.length, refused.published], [1, []]);
});

test('a reply that is not exactly an object of scores and an optional others of a tier is not applied: other text, a code fence, an others outside the tier vocabulary, no scores, another key, scores that are no object, a tool call, a stream with no finish or one that stopped for another reason, or one that threw', { skip }, async () => {
  const stopped = kind => () => chunks(...textChunks('{"scores":{},"others":"N"}'), USAGE, { type: 'finish', reason: { kind } });
  const cases = {
    'prose': replyOf('Keep a.js.'),
    'a code fence': replyOf('```json\n{"scores":{},"others":"N"}\n```'),
    'text before the object': replyOf('Here: {"scores":{},"others":"N"}'),
    'empty text': replyOf(''),
    'a string': replyOf('"N"'),
    'an array': replyOf('[]'),
    'others outside the tier vocabulary': replyOf('{"scores":{},"others":"X"}'),
    'others in lower case': replyOf('{"scores":{},"others":"n"}'),
    'others null': replyOf('{"scores":{},"others":null}'),
    'others a number': replyOf('{"scores":{},"others":1}'),
    'no scores': replyOf('{"others":"N"}'),
    'an extra key': replyOf('{"scores":{},"others":"N","notes":{}}'),
    'an extra key beside no others': replyOf('{"scores":{},"notes":{}}'),
    'scores null': replyOf('{"scores":null,"others":"N"}'),
    'scores an array': replyOf('{"scores":["/repo/a.js"],"others":"N"}'),
    'scores a string': replyOf('{"scores":"N","others":"N"}'),
    'a tool call beside the reply': () => chunks(
      ...textChunks('{"scores":{},"others":"N"}'),
      { type: 'block-start', index: 1, blockType: 'tool-call' },
      { type: 'tool-call-delta', index: 1, id: 'call-1', name: 'read', argumentsDelta: '{}' },
      { type: 'block-end', index: 1, block: { type: 'tool-call', id: 'call-1', name: 'read', arguments: '{}' } },
      USAGE, FINISH_STOP,
    ),
    'no finish chunk': () => chunks(...textChunks('{"scores":{},"others":"N"}'), USAGE),
    'a length stop': stopped('length'),
    'tool-calls as the finish': stopped('tool-calls'),
    'a stream that throws': async function* () { yield* textChunks('{"scores":{},"others":"N"}'); throw new Error('the connection dropped'); },
  };
  for (const [label, answer] of Object.entries(cases)) {
    const rig = calibration({ answer });
    assert.deepEqual(await rig.checkpoint(), ENTER, `${label}: the step goes on`);
    assert.equal(rig.requests.length, 1, `${label}: one request`);
    assert.deepEqual([rig.applied, rig.published], [[], []], `${label}: nothing is applied`);
  }
});

test('a calibration records the tiers, resource tokens and position around its own apply, starting after any write made while the request was out', { skip }, async () => {
  const held = { tiers: { '/repo/a.js': 'A', '/repo/b.js': 'A', 'skill:tdd': 'N' }, bDefault: 1000, dead: 400, u: 0 };
  const watcher = {
    scoreCandidates: () => Object.entries(held.tiers).map(([key, tier]) => ({ key, kind: key.startsWith('skill:') ? 'skill' : 'file', tier })),
    getStatus: () => ({ u: held.u }),
    getBucketData: () => ({ bDefault: held.bDefault, dead: held.dead }),
    applyScores(batch) {
      Object.assign(held.tiers, batch);
      held.bDefault = 600;
      held.u = 0.25;
      return { changed: true, rejected: [] };
    },
  };
  const release = Promise.withResolvers();
  const rig = calibration({
    watcher,
    answer: () => (async function* () {
      await release.promise;
      yield* textChunks('{"scores":{"/repo/a.js":"N","skill:tdd":"A"},"others":"N"}');
      yield USAGE;
      yield FINISH_STOP;
    })(),
  });
  await rig.step({ calls: 0 });
  const running = rig.step({ calls: BUCKET_SCORE_INTERVAL_CALLS });
  await new Promise(resolve => setTimeout(resolve, 20));
  // Another write comes in while the request is out: it is not the calibration's.
  held.tiers['/repo/b.js'] = 'N';
  held.bDefault = 800;
  release.resolve();
  await running;

  const [end] = recordsOf(rig.session, INNER_END_RECORD_TYPE);
  assert.equal(end.outcome, 'applied');
  assert.deepEqual(end.change, {
    tiers: [{ key: '/repo/a.js', from: 'A', to: 'N' }, { key: 'skill:tdd', from: 'N', to: 'A' }],
    resources: { before: 400, after: 200 },
    u: { before: 0, after: 0.25 },
  });
});

test('a reading around the apply that cannot be taken costs the record\'s change alone: the formal apply goes on and is signalled, the attempt ends as the apply came to and the reading is one line of its own', { skip }, async (t) => {
  const lines = captureStderr(t);
  for (const [label, failAt] of [['before the apply', 1], ['after the apply', 2]]) {
    lines.length = 0;
    const handed = [];
    // The reads the record takes round the apply are the first two once the request is out; the step's own reads before it and the one the clock takes after are not counted.
    let reads = null;
    const watcher = {
      scoreCandidates: () => CANDIDATES,
      getStatus: () => ({ u: 0.5 }),
      getBucketData: () => {
        if (reads !== null) reads += 1;
        if (reads === failAt) throw new Error('bucket data unavailable');
        return { bDefault: 1000, dead: 400 };
      },
      applyScores: (batch) => { handed.push(batch); return { changed: true, rejected: [] }; },
    };
    const reply = replyOf('{"scores":{},"others":"N"}');
    const rig = calibration({ watcher, answer: () => { reads = 0; return reply(); } });
    assert.deepEqual(await rig.checkpoint(), ENTER, `${label}: the step goes on`);
    assert.equal(handed.length, 1, `${label}: the batch is applied`);
    assert.deepEqual(rig.published, ['calibrated'], `${label}: and signalled`);
    const [end] = recordsOf(rig.session, INNER_END_RECORD_TYPE);
    assert.deepEqual([end.outcome, 'change' in end], ['applied', false], `${label}: the attempt ends as applied, with no change`);
    assert.deepEqual(lines, ['calibrated [dsh-host] bucket_score_reading_failed: bucket data unavailable'], `${label}: only the reading failure is reported`);
  }
});

test('the tail carries the scoring text over the candidates, its file written from the session\'s working directory, and asks for the reply the listener reads', { skip }, async () => {
  const rig = calibration();
  await rig.checkpoint();
  const [request] = rig.requests;
  const tail = request.messages.at(-1);
  assert.deepEqual(tail, { role: 'user', content: [{ type: 'text', text: scoreTailOf(CANDIDATES, '/repo') }] });
  const text = tail.content[0].text;
  assert.ok(text.includes(scoreCandidatesText(CANDIDATES, { cwd: '/repo' })), 'the tail carries the tier lines and the candidates as the tool answers them');
  assert.equal(text.includes('/repo/a.js'), false, 'a file under the working directory is written from it');
  assert.equal(request.purpose, BUCKET_SCORE_PURPOSE);
  assert.deepEqual([request.provider, request.model, request.reasoningEffort], [SELECTION.provider, SELECTION.model, SELECTION.reasoningEffort]);
});

test('a reply keyed by a path from the working directory is lengthened to its candidate before others is laid over, and a key that names none is handed on as written', { skip }, async () => {
  const rig = calibration({ answer: replyOf('{"scores":{"a.js":"S","./b.js":"R","skill:tdd":"A","gone.js":"A"},"others":"N"}') });
  await rig.checkpoint();
  assert.deepEqual(rig.applied, [{ '/repo/a.js': 'S', '/repo/b.js': 'R', 'skill:tdd': 'A', 'gone.js': 'A' }]);

  const twice = calibration({ answer: replyOf('{"scores":{"a.js":"S","/repo/a.js":"N"},"others":"N"}') });
  await twice.checkpoint();
  assert.deepEqual(twice.applied, [{ 'a.js': 'S', '/repo/a.js': 'N', '/repo/b.js': 'N', 'skill:tdd': 'N' }], 'two keys for one candidate are both handed on, which the score refuses whole');
});

test('a reply keyed by the real path of a file the session holds behind a symlink is handed on as that candidate', { skip }, async () => {
  const { link, real, remove } = symlinkedDirectory({ 'a.js': 'a\n' });
  try {
    const candidates = [{ key: `${link}/a.js`, kind: 'file', tier: 'A' }, { key: 'skill:tdd', kind: 'skill', tier: 'N' }];
    const aliased = calibration({ candidates, answer: replyOf(JSON.stringify({ scores: { [`${real}/a.js`]: 'S' }, others: 'N' })) });
    await aliased.checkpoint();
    assert.deepEqual(aliased.applied, [{ [`${link}/a.js`]: 'S', 'skill:tdd': 'N' }]);
  } finally {
    remove();
  }
});

// The lines written to stderr for the case, restored after it, the runtime's own warnings left out.
function captureStderr(t) {
  const lines = [];
  t.mock.method(console, 'error', (line) => { if (!String(line).startsWith('(node:')) lines.push(String(line)); });
  return lines;
}

const PREFIX = 'calibrated [dsh-host] bucket_score: ';
const USAGE_TEXT = '; usage {"input":900,"output":30,"cacheRead":600,"cacheWrite":100}';

test('an applied calibration stays in the session log but off stderr; other outcomes still report the outcome and any usage there', { skip }, async (t) => {
  const lines = captureStderr(t);
  const refusal = { changed: false, rejected: [{ code: 'unknown_resource', key: '/repo/gone.js', value: 'A' }, { code: 'invalid_tier', key: '/repo/a.js', value: 'include' }, { code: 'invalid_tier', key: '/repo/b.js', value: 'x' }] };
  const cases = [
    ['applied', { answer: replyOf('{"scores":{},"others":"N"}') }, null, 'applied'],
    ['unchanged', { answer: replyOf('{"scores":{},"others":"N"}'), result: { changed: false, rejected: [] } }, `unchanged${USAGE_TEXT}`, 'unchanged'],
    ['unscored', { answer: replyOf('null') }, `unscored${USAGE_TEXT}`, 'unscored'],
    ['an invalid reply', { answer: replyOf('Keep a.js.') }, `invalid reply${USAGE_TEXT}`, 'invalid'],
    ['a refused batch', { answer: replyOf('{"scores":{"/repo/gone.js":"A"},"others":"N"}'), result: refusal }, `refused whole: unknown_resource, invalid_tier${USAGE_TEXT}`, 'rejected'],
    ['a stream that threw', { answer: async function* () { yield* textChunks('x'); throw new Error('the connection dropped'); } }, /^failed: the stream threw: .*the connection dropped$/, 'failed'],
    ['a stream with no finish', { answer: () => chunks(...textChunks('null'), USAGE) }, `failed: the stream ended without a finish chunk${USAGE_TEXT}`, 'failed'],
    ['a request the adapter refused', { answer: () => { throw new Error('no such route'); } }, /^failed: .*no such route$/, 'failed'],
    ['a save that failed', { answer: replyOf('{"scores":{},"others":"N"}'), result: () => { throw new Error('disk full'); } }, /^failed: .*disk full; usage \{"input":900/, 'failed'],
  ];
  for (const [label, options, expected, ended] of cases) {
    lines.length = 0;
    const rig = calibration(options);
    assert.deepEqual(await rig.checkpoint(), ENTER, `${label}: the step goes on`);
    if (expected === null) {
      assert.deepEqual(lines, [], `${label}: no stderr output`);
    } else {
      assert.equal(lines.length, 1, `${label}: one line, ${JSON.stringify(lines)}`);
      assert.ok(lines[0].startsWith(PREFIX), `${label}: ${lines[0]}`);
      if (typeof expected === 'string') assert.equal(lines[0].slice(PREFIX.length), expected, label);
      else assert.match(lines[0].slice(PREFIX.length), expected, label);
    }
    assert.equal(rig.published.length, label === 'applied' ? 1 : 0, `${label}: signals`);
    const [start] = recordsOf(rig.session, INNER_ATTEMPT_RECORD_TYPE);
    assert.equal(start.score.calls, BUCKET_SCORE_INTERVAL_CALLS, `${label}: the attempt keeps the calls it started after`);
    assert.deepEqual(recordsOf(rig.session, INNER_END_RECORD_TYPE).map(end => end.outcome), [ended], `${label}: the one end`);
    const calls = recordsOf(rig.session, INNER_CALL_RECORD_TYPE);
    assert.equal(calls.length, label === 'a request the adapter refused' ? 0 : 1, `${label}: the call record`);
    if (ended === 'applied') assert.deepEqual(kitOf().lastAssistantStreamChunk(calls[0].stream, 'usage'), USAGE, 'the quiet attempt still records usage');
  }
});

test('a step cancelled while the others answered is not calibrated and counts nothing', { skip }, async () => {
  const rig = calibration();
  await rig.step({ calls: 0 });
  const cancel = new AbortController();
  const answered = await rig.step({ calls: BUCKET_SCORE_INTERVAL_CALLS, signal: cancel.signal, next: async () => { cancel.abort(new Error('the user interrupted')); return ENTER; } });
  assert.deepEqual(answered, ENTER);
  assert.equal(rig.requests.length, 0);
  await rig.step({ calls: BUCKET_SCORE_INTERVAL_CALLS + 1 });
  assert.equal(rig.requests.length, 1, 'the attempt the cancelled step would have made is still owed');
});

test('the counting is the watcher\'s own: it is first seen where it stands, takes its interval from its last attempt in the same epoch, counts a new epoch from zero, and an entry that is not ready counts nothing', { skip }, async () => {
  const rig = calibration();
  const requests = () => rig.requests.length;
  const I = BUCKET_SCORE_INTERVAL_CALLS;
  await rig.step({ calls: 37 });
  assert.equal(requests(), 0, 'first seen at 37: the calls before it are not owed');
  await rig.step({ calls: 37 + I - 1 });
  assert.equal(requests(), 0, 'one call short of the interval');
  await rig.step({ calls: 37 + I });
  assert.equal(requests(), 1, 'the interval from the first sight');
  await rig.step({ calls: 37 + 2 * I + 5 });
  assert.equal(requests(), 2, 'calls past the interval are one attempt, the cycles missed not run');
  await rig.step({ calls: 37 + 3 * I + 4 });
  assert.equal(requests(), 2, 'the next interval runs from that attempt: one call short of it');
  await rig.step({ calls: 37 + 3 * I + 5 });
  assert.equal(requests(), 3);

  rig.state.epoch = 1;
  await rig.step({ calls: I - 1 });
  assert.equal(requests(), 3, 'a new epoch counts from zero: one call short of the interval');
  await rig.step({ calls: I });
  assert.equal(requests(), 4, 'and is due at the interval though the calls are below those of the epoch before');

  rig.state.live = false;
  await rig.step({ calls: 10 * I });
  assert.equal(requests(), 4, 'an entry that is not ready counts nothing');
});

test('a switch that is off makes no request, and the first observation with it on seeds the calls the watcher already holds, so they are not owed, and a step the others rejected is not calibrated', { skip }, async () => {
  const I = BUCKET_SCORE_INTERVAL_CALLS;
  let on = false;
  const rig = calibration({ enabled: () => on });
  await rig.step({ calls: 0 });
  await rig.step({ calls: 3 * I });
  assert.equal(rig.requests.length, 0);
  on = true;
  await rig.step({ calls: 3 * I + 1 });
  assert.equal(rig.requests.length, 0, 'counting starts when it goes on');
  await rig.step({ calls: 4 * I + 1 });
  assert.equal(rig.requests.length, 1);

  const reject = { kind: 'reject' };
  const rejected = calibration();
  await rejected.step({ calls: 0 });
  assert.equal(await rejected.step({ calls: I, next: async () => reject }), reject, 'the others\' answer is the answer');
  assert.equal(rejected.requests.length, 0);
});

test('a bucket with no candidate makes no request and the attempt is spent, and a main agent and a subagent each keep their own count', { skip }, async () => {
  const I = BUCKET_SCORE_INTERVAL_CALLS;
  const held = [];
  const empty = calibration({ candidates: held });
  await empty.checkpoint();
  assert.equal(empty.requests.length, 0);
  held.push(...CANDIDATES);
  await empty.step({ calls: I + 1 });
  assert.equal(empty.requests.length, 0, 'the attempt that found nothing held is spent');
  await empty.step({ calls: 2 * I });
  assert.equal(empty.requests.length, 1, 'the next one asks');

  const sessions = { 'main-agent': loggedSession('main-agent'), subagent: loggedSession('subagent') };
  const calls = { 'main-agent': 0, subagent: 0 };
  const watcher = { scoreCandidates: () => CANDIDATES, getStatus: () => ({ u: 0 }), getBucketData: () => ({ bDefault: 0, dead: 0 }) };
  const watchers = { 'main-agent': { ...watcher }, subagent: { ...watcher } };
  const asked = [];
  const llm = { stream: (options) => { asked.push(options.sessionId); return replyOf('null')(); } };
  const kit = kitOf();
  const listener = createBucketScore({
    enabled: () => true, progressOf: id => ({ watcher: watchers[id], epoch: 0, calls: calls[id] }), eventFacts: id => sessions[id].index,
    sessionCall: createSessionCall({ llm, kit, monitor: createInnerMonitor({ appendPluginRecord: sessionPackage.appendPluginRecord, publish: () => {} }) }), kit, publish: () => {},
  });
  const step = id => listener({ agent: { session: sessions[id].session }, signal: new AbortController().signal, modelSelection: SELECTION }, async () => ENTER);
  await step('main-agent');
  await step('subagent');
  calls['main-agent'] = I;
  calls.subagent = I - 1;
  await step('main-agent');
  await step('subagent');
  assert.deepEqual(asked, ['main-agent'], 'the subagent is one call short of its own interval');
  calls.subagent = I;
  await step('subagent');
  await step('main-agent');
  assert.deepEqual(asked, ['main-agent', 'subagent']);
});

// ── The clock: the interval of main calls and the growth no calibration has judged ──────────────────────────

// A measured step as the watcher reports it: the stock `L`, the baseline `bDefault` over a `dead` the resources add to, the C ratio and the interval's own exchange fraction `mfLocal`. The cases rest on the fixture's own amounts: what a call's baseline misstates by the unscored growth is the difference of two `computeFullCarryBurnRate` readings, which `walletIntervalFor` at that fraction turns into laps of the wallet's own clock, and `BUCKET_SCORE_CLOCK_TOLERANCE` into the share of the clock a call adds; each case asserts the step the clock fills at.
const READ = { L: 1000, bDefault: 1000, dead: 400, cRatio: 2, mfLocal: 0.0625 };
const I = BUCKET_SCORE_INTERVAL_CALLS;

// The main calls of the epoch at which the listener first asks, over steps one call apart from `from + 1` to `to`; null where it never does.
async function firstAskedAt(rig, from, to) {
  const before = rig.requests.length;
  for (let calls = from + 1; calls <= to; calls += 1) {
    await rig.step({ calls });
    if (rig.requests.length > before) return calls;
  }
  return null;
}

test('with no resource growth the request comes exactly at the interval of main calls, whatever the stock stands at: a stock far above the baseline is no growth', { skip }, async () => {
  const rig = calibration({ reading: { ...READ, L: 5000 } });
  await rig.step({ calls: 0 });
  assert.equal(await firstAskedAt(rig, 0, I - 1), null, 'nothing before the interval');
  await rig.step({ calls: I });
  assert.equal(rig.requests.length, 1);
  const [start] = recordsOf(rig.session, INNER_ATTEMPT_RECORD_TYPE);
  assert.deepEqual(start.score, { calls: I, rule: 'clock' }, 'the start record names the rule');
});

test('a step that reads in a lot of new content fills the clock before the interval, asks once there, and the clock starts from zero after the attempt', { skip }, async () => {
  const reading = { ...READ };
  const rig = calibration({ reading });
  await rig.step({ calls: 0 });
  await rig.step({ calls: 1 });
  // The step reads in content no attempt has judged: each call then adds the phase the baseline without it misstates, a share of the clock's tolerance, and with the interval's share that stands one step short of full.
  Object.assign(reading, { bDefault: 3000, L: 3000 });
  await rig.step({ calls: 2 });
  assert.equal(rig.requests.length, 0, 'the clock is not yet full after the step that reads the content');
  await rig.step({ calls: 3 });
  assert.equal(rig.requests.length, 1, 'and is full at the next step');
  assert.equal(await firstAskedAt(rig, 3, 3 + I - 1), null, 'once: the growth the attempt judged is no longer unscored');
  await rig.step({ calls: 3 + I });
  assert.equal(rig.requests.length, 2, 'the clock counts the interval again from the attempt');
  const [first] = recordsOf(rig.session, INNER_ATTEMPT_RECORD_TYPE);
  assert.deepEqual(first.score, { calls: 3, rule: 'clock' });
});

test('content read after half the interval brings the request before the step either would alone: the interval alone is at its end, the growth alone seven calls after it is read', { skip }, async () => {
  const reading = { ...READ };
  const rig = calibration({ reading });
  await rig.step({ calls: 0 });
  assert.equal(await firstAskedAt(rig, 0, 10), null);
  // Read after half the interval, the growth adds its share of the tolerance each call on top of the interval's, so the clock fills at a step earlier than the interval alone or the growth alone would fill it.
  Object.assign(reading, { bDefault: 1400, L: 1400 });
  assert.equal(await firstAskedAt(rig, 10, 19), 13);
});

test('the error the clock adds is measured in laps of the wallet\'s own clock at the default calibration, so the step it fills at is the same whatever cadence the epoch is locked at', { skip }, async () => {
  // The watcher a host locks a cadence on answers the scale it holds beside the reads the policy takes; a policy that scaled its lap by it would move the step.
  const cadenced = (scale, reading) => ({
    scoreCandidates: () => CANDIDATES,
    getStatus: () => ({ u: 0.5, ...statusOf(reading) }),
    getBucketData: () => ({ bDefault: reading.bDefault, dead: reading.dead }),
    applyScores: () => ({ changed: true, rejected: [] }),
    walletIntervalScale: () => scale,
    lockWalletCadence: () => ({ scale, diagnostics: [] }),
  });
  for (const scale of [1 / 2, 2 / 3, 1, 4 / 3, 2]) {
    const reading = { ...READ };
    const rig = calibration({ reading, watcher: cadenced(scale, reading) });
    await rig.step({ calls: 0 });
    assert.equal(await firstAskedAt(rig, 0, 10), null);
    Object.assign(reading, { bDefault: 1400, L: 1400 });
    assert.equal(await firstAskedAt(rig, 10, 19), 13, `scale ${scale}`);
  }
});

test('a contribution that grows and then shrinks leaves the unscored growth as it was, so the fall does not cancel what the clock has been told', { skip }, async () => {
  const reading = { ...READ };
  const rig = calibration({ reading });
  await rig.step({ calls: 0 });
  Object.assign(reading, { bDefault: 1400, L: 1400 });
  await rig.step({ calls: 1 });
  // Part of it falls away: the unscored growth stays whole and the baseline it is set against drops by the fall; netted to what is left, the phase per call would be smaller and the request later.
  Object.assign(reading, { bDefault: 1200, L: 1200 });
  assert.equal(await firstAskedAt(rig, 1, 10), 5);
});

test('the reading after an attempt settles is the clock\'s new base: a rise of the resources across the settlement is not unscored growth at the next step, and the content a later step reads in is', { skip }, async () => {
  // The stub's apply raises the reading whatever the reply says; what is checked is the base taken after the settlement, not a tier change.
  const calibrated = (reading) => calibration({
    reading, answer: replyOf('{"scores":{},"others":"N"}'), result: () => { Object.assign(reading, { bDefault: 3000, L: 3000 }); return { changed: true, rejected: [] }; },
  });
  const quiet = { ...READ };
  const rig = calibrated(quiet);
  await rig.step({ calls: 0 });
  await rig.step({ calls: I });
  assert.equal(rig.requests.length, 1);
  assert.equal(rig.applied.length, 1, 'the apply ran and the reading rose');
  assert.equal(await firstAskedAt(rig, I, 2 * I - 1), null, 'the rise across the settlement is not counted');
  await rig.step({ calls: 2 * I });
  assert.equal(rig.requests.length, 2);

  // The step after the settlement reads in more: that content, and only it, is unscored, so the clock fills at the second step after the attempt. With the settlement's rise counted it would at the first; with the base taken from that step's own reading, the content would go uncounted and only the interval would fill it.
  const growing = { ...READ };
  const grown = calibrated(growing);
  await grown.step({ calls: 0 });
  await grown.step({ calls: I });
  assert.equal(grown.applied.length, 1);
  Object.assign(growing, { bDefault: 7000, L: 7000 });
  assert.equal(await firstAskedAt(grown, I, 2 * I - 1), I + 2);
});

test('a stock no higher than the baseline without the unscored growth brings no early request, and one between that and the baseline brings it', { skip }, async () => {
  for (const [L, askedAt] of [[1000, I], [900, I], [2000, 3]]) {
    const reading = { ...READ };
    const rig = calibration({ reading });
    await rig.step({ calls: 0 });
    // The resources grow at call 1; the stock stands at, below and above the baseline that omits the growth.
    Object.assign(reading, { bDefault: 3000, L });
    assert.equal(await firstAskedAt(rig, 0, I), askedAt, `stock ${L}`);
  }
});

test('a step whose baseline the unscored growth has overtaken counts that growth and no error, and the growth still moves the clock once the baseline without it is positive again', { skip }, async () => {
  // The resources fall to nothing and come back again, so the growth no attempt has judged outgrows the baseline; the steps that read it in stand at one main call, which they add no error for.
  const reading = { ...READ, L: 3000 };
  const rig = calibration({ reading });
  await rig.step({ calls: 0 });
  for (const bDefault of [400, 1400, 400, 1400]) {
    Object.assign(reading, { bDefault });
    await rig.step({ calls: 1 });
  }
  assert.equal(rig.requests.length, 0);
  // The baseline without the growth is not positive: one main call passes and adds its share of the interval alone.
  await rig.step({ calls: 2 });
  assert.equal(rig.requests.length, 0, 'no error is priced where the baseline without the growth is not positive');
  // The baseline rises past the growth and the system overhead with it, so the reading brings no new growth and the baseline without the growth is positive: the growth read in at the steps before counts.
  Object.assign(reading, { bDefault: 3000, dead: 2600 });
  assert.equal(await firstAskedAt(rig, 2, I - 1), 4);
});

test('a step with no reading moves nothing: the clock runs by the interval alone, the growth that stayed unread is counted at the first step that reads again, the calls of the steps that did not read are not counted as its error, and a reading that never comes leaves the interval', { skip }, async () => {
  const reading = { ...READ };
  const rig = calibration({ reading });
  await rig.step({ calls: 0 });
  // Content unscored at the first step, then no stamp for several steps, as the steps of an epoch before its first stamp read: the baseline is zero.
  Object.assign(reading, { bDefault: 1400, L: 1400 });
  await rig.step({ calls: 1 });
  Object.assign(reading, { bDefault: 0, L: 0 });
  assert.equal(await firstAskedAt(rig, 1, 5), null);
  // The stamp is back with more content, which the steps that read nothing leave to the first that reads: the clock fills one step after it. Were those steps' calls counted as the error of the reading that returns, it would fill at it; were the earlier content not counted, later.
  Object.assign(reading, { bDefault: 1800, L: 1800 });
  assert.equal(await firstAskedAt(rig, 5, 10), 7);

  const never = calibration({ reading: { ...READ, bDefault: 0 } });
  await never.step({ calls: 0 });
  assert.equal(await firstAskedAt(never, 0, I - 1), null);
  await never.step({ calls: I });
  assert.equal(never.requests.length, 1, 'only the interval');
  for (const unreadable of [{ cRatio: undefined }, { L: Number.NaN }, { dead: 2000 }]) {
    const rig2 = calibration({ reading: { ...READ, ...unreadable } });
    await rig2.step({ calls: 0 });
    assert.equal(await firstAskedAt(rig2, 0, I), I, `${JSON.stringify(unreadable)}: the interval`);
  }

  // The first stamp's lamp can state no movable fraction: the wallet's interval is unbounded, the error nothing, and the clock keeps its interval whole.
  const unfractioned = { ...READ, mfLocal: null };
  const lamp = calibration({ reading: unfractioned });
  await lamp.step({ calls: 0 });
  Object.assign(unfractioned, { bDefault: 3000, L: 3000 });
  assert.equal(await firstAskedAt(lamp, 0, I), I, 'growth with no fraction to price it: the interval alone');
});

test('a step whose first reading is the epoch\'s starts from it: a watcher first seen where it stands owes no growth, and a new epoch holds neither the clock nor the growth of the one before', { skip }, async () => {
  const first = calibration({ reading: { ...READ, bDefault: 3000, L: 3000 } });
  await first.step({ calls: 7 });
  assert.equal(await firstAskedAt(first, 7, 7 + I - 1), null, 'what the watcher already holds is not unscored');
  await first.step({ calls: 7 + I });
  assert.equal(first.requests.length, 1);

  const reading = { ...READ };
  const rig = calibration({ reading });
  await rig.step({ calls: 0 });
  await rig.step({ calls: 1 });
  Object.assign(reading, { bDefault: 3000, L: 3000 });
  await rig.step({ calls: 2 });
  assert.equal(rig.requests.length, 0, 'the clock is not yet full');
  rig.state.epoch = 1;
  assert.equal(await firstAskedAt(rig, 0, I - 1), null, 'the new epoch starts the clock and the growth again, the reading it opens with the base');
  await rig.step({ calls: I });
  assert.equal(rig.requests.length, 1);
});

test('the calls a switch that is off lets pass are counted at the first judgement after it is on again, and only an attempt starts the clock again', { skip }, async () => {
  let on = true;
  const rig = calibration({ reading: { ...READ }, enabled: () => on });
  await rig.step({ calls: 0 });
  on = false;
  await rig.step({ calls: 5 });
  await rig.step({ calls: 3 * I });
  assert.equal(rig.requests.length, 0);
  on = true;
  await rig.step({ calls: 3 * I + 1 });
  assert.equal(rig.requests.length, 1, 'the interval passed while it was off');
  await rig.step({ calls: 3 * I + 2 });
  assert.equal(rig.requests.length, 1, 'once');

  // Content read while it was off is unscored growth, and each call the switch let pass adds its share of the error, so the calls that passed fill the clock where the one call of that step would not.
  const reading = { ...READ };
  on = true;
  const grown = calibration({ reading, enabled: () => on });
  await grown.step({ calls: 0 });
  on = false;
  Object.assign(reading, { bDefault: 1400, L: 1400 });
  await grown.step({ calls: 3 });
  assert.equal(grown.requests.length, 0);
  on = true;
  await grown.step({ calls: 6 });
  assert.equal(grown.requests.length, 1, 'the calls it let pass are counted at the error\'s rate');
});

test('the policy takes its readings of the watcher\'s `getStatus` and `getBucketData` alone, and a reading that throws is a failed judgement: one line, no request, the step goes on', { skip }, async (t) => {
  const lines = captureStderr(t);
  const watcher = {
    scoreCandidates: () => CANDIDATES,
    getStatus: () => { throw new Error('status unavailable'); },
    getBucketData: () => ({ bDefault: 1000, dead: 400 }),
  };
  const rig = calibration({ watcher });
  assert.deepEqual(await rig.step({ calls: 0 }), ENTER);
  assert.deepEqual(await rig.step({ calls: I }), ENTER);
  assert.equal(rig.requests.length, 0);
  assert.equal(lines.length, 2, JSON.stringify(lines));
  for (const line of lines) assert.match(line, /^calibrated \[dsh-host\] bucket_score: failed: .*status unavailable$/);
});

// ── What an attempt carries ──────────────────────────────────────────────────────────────────────────────────

const TAKEN = [{ id: 'u-1', role: 'user', content: [{ type: 'text', text: 'the message the step took' }], source: { kind: 'user' } }];
const DOWNSTREAM = [{ id: 'u-2', role: 'user', content: [{ type: 'text', text: 'what a downstream listener added' }], source: { kind: 'user' } }];

test('an attempt carries the messages the step took, not what the downstream listeners decided to enter with: after the history and before the tail', { skip }, async () => {
  const rig = calibration({ answer: replyOf('{"scores":{"/repo/a.js":"S"},"others":"N"}') });
  const history = rig.session.deriveMessages();
  await rig.step({ calls: 0, messages: TAKEN });
  await rig.step({ calls: I, messages: TAKEN, next: async () => ({ kind: 'enter', messages: DOWNSTREAM }) });
  const [request] = rig.requests;
  assert.deepEqual(request.messages, [...history, ...TAKEN, { role: 'user', content: [{ type: 'text', text: scoreTailOf(CANDIDATES, '/repo') }] }]);
  assert.equal(request.purpose, BUCKET_SCORE_PURPOSE);
  assert.deepEqual(rig.applied, [{ '/repo/a.js': 'S', '/repo/b.js': 'N', 'skill:tdd': 'N' }]);
});

test('an attempt that carries the step\'s messages ends as cancelled when the user stops while it is out and applies nothing; one that carries none settles and applies the reply', { skip }, async () => {
  for (const [label, messages, outcome, applied] of [['messages taken', TAKEN, 'cancelled', 0], ['none taken', [], 'applied', 1]]) {
    const host = new AbortController();
    const rig = calibration({
      answer: () => (async function* () {
        host.abort({ kind: 'user' });
        yield* textChunks('{"scores":{},"others":"N"}');
        yield USAGE;
        yield FINISH_STOP;
      })(),
    });
    await rig.step({ calls: 0, messages });
    assert.deepEqual(await rig.step({ calls: I, signal: host.signal, messages }), ENTER, `${label}: the step goes on`);
    assert.equal(rig.applied.length, applied, label);
    assert.deepEqual(recordsOf(rig.session, INNER_END_RECORD_TYPE).map(end => end.outcome), [outcome], label);
  }
});

// ── The handoff's pause ──────────────────────────────────────────────────────────────────────────────────────

// A logged `get_turn_skeleton` call and the result that succeeded citing its seq, added to the session's index at seqs its log does not use, as the host's feed adds them; the call's seq is the pause's start.
function addSkeleton(index, { callSeq = 100, callId = 'skeleton-call' } = {}) {
  const call = { ...toolCall({ callId, name: 'get_turn_skeleton' }), seq: callSeq };
  const result = { ...toolResult({ callId, text: 'the turn skeleton' }), seq: callSeq + 1, sourceEventSeqs: [callSeq] };
  for (const event of [call, result]) index.set(event.seq, eventFactOf(event));
  return callSeq;
}

// The ready `prepare_handoff` pair after it.
function addReady(index, { callSeq = 110, callId = 'prepare-call' } = {}) {
  const call = { ...toolCall({ callId, name: 'prepare_handoff' }), seq: callSeq };
  const result = { ...toolResult({ callId, text: JSON.stringify({ status: 'ready', load_token: 'amber-falcon' }) }), seq: callSeq + 1, sourceEventSeqs: [callSeq] };
  for (const event of [call, result]) index.set(event.seq, eventFactOf(event));
}

const startsOf = rig => recordsOf(rig.session, INNER_ATTEMPT_RECORD_TYPE).map(start => start.score);

test('the first step admitted after a handoff\'s skeleton asks once, carrying the messages that step took, and the clock that is due with it or later asks nothing more', { skip }, async () => {
  const reading = { ...READ };
  const rig = calibration({ reading, answer: replyOf('{"scores":{"/repo/a.js":"S"},"others":"N"}') });
  await rig.step({ calls: 0 });
  await rig.step({ calls: 3 });
  assert.equal(rig.requests.length, 0, 'no pause yet, no request');
  addSkeleton(rig.index);
  const history = rig.session.deriveMessages();
  // The pause step is also the step the interval ends at: one request, the pause rule's.
  await rig.step({ calls: I, messages: TAKEN });
  assert.equal(rig.requests.length, 1);
  assert.deepEqual(rig.requests[0].messages.slice(0, -1), [...history, ...TAKEN]);
  assert.deepEqual(startsOf(rig), [{ calls: I, rule: 'pause' }]);
  assert.equal(rig.applied.length, 1);
  // Content read in the pause and an interval that passes in it are the clock's, which is not judged there.
  Object.assign(reading, { bDefault: 3000, L: 3000 });
  assert.equal(await firstAskedAt(rig, I, 3 * I), null);
  addReady(rig.index);
  assert.equal(await firstAskedAt(rig, 3 * I, 4 * I), null, 'a ready handoff is the same pause');
  addSkeleton(rig.index, { callSeq: 120, callId: 'again' });
  assert.equal(await firstAskedAt(rig, 4 * I, 5 * I), null, 'a skeleton fetched again is the same pause');
});

test('a pause asks once however its attempt ends: a request that fails, a reply that is invalid, one that scores nothing, and a bucket with nothing to score make none again', { skip }, async (t) => {
  captureStderr(t);
  const cases = {
    'a request the adapter refused': { answer: () => { throw new Error('no such route'); } },
    'an invalid reply': { answer: replyOf('Keep a.js.') },
    'a reply of null': { answer: replyOf('null') },
    'a batch refused whole': { answer: replyOf('{"scores":{"/repo/gone.js":"A"},"others":"N"}'), result: { changed: false, rejected: [{ code: 'unknown_resource', key: '/repo/gone.js', value: 'A' }] } },
  };
  for (const [label, options] of Object.entries(cases)) {
    const rig = calibration({ ...options, reading: { ...READ } });
    await rig.step({ calls: 0 });
    addSkeleton(rig.index);
    await rig.step({ calls: 1 });
    assert.equal(rig.requests.length, 1, `${label}: asked`);
    assert.equal(await firstAskedAt(rig, 1, 3 * I), null, `${label}: not asked again`);
  }
  const held = [];
  const none = calibration({ candidates: held, reading: { ...READ } });
  await none.step({ calls: 0 });
  addSkeleton(none.index);
  await none.step({ calls: 1 });
  held.push(...CANDIDATES);
  assert.equal(await firstAskedAt(none, 1, 3 * I), null, 'a pause whose bucket held nothing at its step is spent');
  assert.deepEqual(none.session.snapshotEvents().filter(event => event.type.startsWith('plugin:')), [], 'and left no record');
});

test('a pause is asked by this process once: a process that starts over asks again, the log\'s own records read as no memory of it, and a pause that follows a new epoch is another', { skip }, async () => {
  const rig = calibration({ reading: { ...READ } });
  await rig.step({ calls: 0 });
  addSkeleton(rig.index);
  await rig.step({ calls: 1 });
  assert.equal(startsOf(rig).length, 1);
  rig.restart();
  await rig.step({ calls: 2 });
  assert.equal(rig.requests.length, 2, 'the log holds the attempt\'s records and the new process asks again');
  assert.deepEqual(startsOf(rig), [{ calls: 1, rule: 'pause' }, { calls: 2, rule: 'pause' }]);
  await rig.step({ calls: 3 });
  assert.equal(rig.requests.length, 2);

  // A new epoch opens at a checkpoint replacement; its own pause is a pause of its own.
  rig.index.set(150, eventFactOf({ ...continueCheckpoint(), seq: 150 }));
  rig.state.epoch = 1;
  assert.equal(await firstAskedAt(rig, 0, 3), null, 'no pause in the new epoch yet');
  addSkeleton(rig.index, { callSeq: 160, callId: 'second' });
  await rig.step({ calls: 4 });
  assert.equal(rig.requests.length, 3);
});

test('a pause begun while the switch is off is asked at the first admitted step once it is on, and a step the others rejected or the user cancelled is not that step', { skip }, async () => {
  let on = false;
  const rig = calibration({ reading: { ...READ }, enabled: () => on });
  await rig.step({ calls: 0 });
  addSkeleton(rig.index);
  await rig.step({ calls: 1 });
  assert.equal(rig.requests.length, 0, 'the switch is off');
  on = true;
  const reject = { kind: 'reject' };
  assert.equal(await rig.step({ calls: 2, next: async () => reject }), reject);
  const cancel = new AbortController();
  await rig.step({ calls: 3, signal: cancel.signal, next: async () => { cancel.abort(new Error('the user interrupted')); return ENTER; } });
  assert.equal(rig.requests.length, 0);
  await rig.step({ calls: 4 });
  assert.equal(rig.requests.length, 1);
  assert.deepEqual(startsOf(rig), [{ calls: 4, rule: 'pause' }]);
});

test('a pause attempt that carries the messages its step took ends as cancelled when the host cancels while it is out, writes the end record and throws nothing', { skip }, async () => {
  const host = new AbortController();
  const rig = calibration({ answer: () => (async function* () {
    host.abort(new Error('the user cancelled'));
    yield* textChunks('{"scores":{},"others":"N"}');
    yield USAGE;
    yield FINISH_STOP;
  })() });
  await rig.step({ calls: 0 });
  addSkeleton(rig.index);
  assert.deepEqual(await rig.step({ calls: 1, signal: host.signal, messages: TAKEN }), ENTER);
  assert.deepEqual(rig.applied, []);
  assert.deepEqual(recordsOf(rig.session, INNER_END_RECORD_TYPE).map(end => end.outcome), ['cancelled']);
});
