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
import { FILE_TIERS, SKILL_TIERS } from '../lib/resource-key.js';
import { scoreCandidatesText } from '../lib/wire.js';
import { assistantMessage, requestHeader, sessionLog, stepEnd, stepStart, systemMessage, turnEnd, turnStart, userMessage } from './helpers/dsh-events.js';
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

/**
 * One calibration over a fake watcher whose candidates are `CANDIDATES` (or the `watcher` given): the listener, its requests, the batches the watcher was handed and the sessions published. `answer(options)` is the stream a request gets.
 * `checkpoint()` runs the listener twice, once at the epoch's start, where the counting begins, and once as many calls on as the interval asks.
 */
function calibration({ answer = replyOf('null'), result = { changed: true, rejected: [] }, candidates = CANDIDATES, enabled = () => true, watcher: given, ...extra } = {}) {
  const { session, index } = loggedSession();
  const state = { epoch: 0, calls: 0, live: true };
  const requests = [];
  const applied = [];
  const published = [];
  const watcher = given ?? {
    scoreCandidates: () => candidates,
    getStatus: () => ({ u: 0.5 }),
    getBucketData: () => ({ bDefault: 1000, dead: 400 }),
    applyScores(batch) { applied.push(batch); return typeof result === 'function' ? result(batch) : result; },
  };
  const llm = { stream(options) { requests.push(options); return answer(options); } };
  const kit = kitOf();
  const sessionCall = createSessionCall({ llm, kit, monitor: createInnerMonitor({ appendPluginRecord: sessionPackage.appendPluginRecord, publish: () => {} }) });
  const { listener, calibrate } = createBucketScore({
    enabled, progressOf: () => (state.live ? { watcher, epoch: state.epoch, calls: state.calls } : null), eventFacts: () => index, sessionCall, kit, publish: id => published.push(id), ...extra,
  });
  const step = ({ calls = state.calls, signal = new AbortController().signal, next = async () => ENTER } = {}) => {
    state.calls = calls;
    return listener({ agent: { session }, signal, modelSelection: SELECTION }, next);
  };
  const checkpoint = async (options) => {
    await step({ calls: 0 });
    return step({ ...options, calls: BUCKET_SCORE_INTERVAL_CALLS });
  };
  // The calibration a handoff takes ahead of its summary and entry, at `calls` main calls of the epoch, over the messages its step took.
  const calibrateNow = ({ calls = state.calls, signal = new AbortController().signal, claimedMessages = [] } = {}) => {
    state.calls = calls;
    return calibrate({ session, signal, modelSelection: SELECTION, claimedMessages });
  };
  return { session, state, requests, applied, published, step, checkpoint, calibrate: calibrateNow };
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
    let reads = 0;
    const watcher = {
      scoreCandidates: () => CANDIDATES,
      getStatus: () => ({ u: 0.5 }),
      getBucketData: () => {
        reads += 1;
        if (reads === failAt) throw new Error('bucket data unavailable');
        return { bDefault: 1000, dead: 400 };
      },
      applyScores: (batch) => { handed.push(batch); return { changed: true, rejected: [] }; },
    };
    const rig = calibration({ watcher, answer: replyOf('{"scores":{},"others":"N"}') });
    assert.deepEqual(await rig.checkpoint(), ENTER, `${label}: the step goes on`);
    assert.equal(handed.length, 1, `${label}: the batch is applied`);
    assert.deepEqual(rig.published, ['calibrated'], `${label}: and signalled`);
    const [end] = recordsOf(rig.session, INNER_END_RECORD_TYPE);
    assert.deepEqual([end.outcome, 'change' in end], ['applied', false], `${label}: the attempt ends as applied, with no change`);
    assert.deepEqual(lines, ['calibrated [dsh-host] bucket_score_reading_failed: bucket data unavailable'], `${label}: only the reading failure is reported`);
  }
});

test('the tail lists every candidate as one line with its tier as the column, its file written from the session\'s working directory, under the tier lines the inner seal words, and asks for the reply the listener reads', { skip }, async () => {
  const rig = calibration();
  await rig.checkpoint();
  const [request] = rig.requests;
  const tail = request.messages.at(-1);
  assert.deepEqual(tail, { role: 'user', content: [{ type: 'text', text: scoreTailOf(CANDIDATES, '/repo') }] });
  const text = tail.content[0].text;
  assert.ok(text.includes(scoreCandidatesText(CANDIDATES, { cwd: '/repo' })), 'the tail lists the candidates as the tool lists them');
  assert.equal(text.includes('/repo/a.js'), false, 'a file under the working directory is written from it');
  assert.ok(text.includes(FILE_TIERS));
  assert.ok(text.includes(SKILL_TIERS));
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
  const watcher = { scoreCandidates: () => CANDIDATES };
  const watchers = { 'main-agent': { ...watcher }, subagent: { ...watcher } };
  const asked = [];
  const llm = { stream: (options) => { asked.push(options.sessionId); return replyOf('null')(); } };
  const kit = kitOf();
  const { listener } = createBucketScore({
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

// ── The calibration a handoff takes ahead of its summary and entry ───────────────────────────────────────────

const TAKEN = [{ id: 'u-1', role: 'user', content: [{ type: 'text', text: 'the message the step took' }], source: { kind: 'user' } }];

test('the calibration a handoff takes is the ordinary attempt over the same tail, purpose and route, asked now whatever the interval: its request carries the messages the step took after the history and before the tail, and its reply is applied as the formal score', { skip }, async () => {
  const rig = calibration({ answer: replyOf('{"scores":{"/repo/a.js":"S"},"others":"N"}') });
  const history = rig.session.deriveMessages();
  await rig.calibrate({ calls: 3, claimedMessages: TAKEN });
  const [request] = rig.requests;
  assert.deepEqual(request.messages, [...history, ...TAKEN, { role: 'user', content: [{ type: 'text', text: scoreTailOf(CANDIDATES, '/repo') }] }]);
  assert.equal(request.purpose, BUCKET_SCORE_PURPOSE);
  assert.deepEqual([request.provider, request.model, request.reasoningEffort], [SELECTION.provider, SELECTION.model, SELECTION.reasoningEffort]);
  assert.deepEqual(rig.applied, [{ '/repo/a.js': 'S', '/repo/b.js': 'N', 'skill:tdd': 'N' }]);
  assert.deepEqual(rig.published, ['calibrated']);
  const [start] = recordsOf(rig.session, INNER_ATTEMPT_RECORD_TYPE);
  assert.equal(start.score.calls, 3, 'the attempt keeps the calls it was taken after');
  assert.deepEqual(recordsOf(rig.session, INNER_END_RECORD_TYPE).map(end => end.outcome), ['applied']);
  assert.equal(recordsOf(rig.session, INNER_CALL_RECORD_TYPE).length, 1);
  const ordinary = calibration({ answer: replyOf('null') });
  await ordinary.checkpoint();
  assert.equal(ordinary.requests[0].messages.at(-1).content[0].text, request.messages.at(-1).content[0].text, 'the ordinary attempt asks the same tail');
});

test('a calibration a handoff takes starts the interval again for the watcher: the ordinary listener of the same step and of the steps after it asks only once the interval has passed from it', { skip }, async () => {
  const I = BUCKET_SCORE_INTERVAL_CALLS;
  const rig = calibration();
  await rig.step({ calls: 0 });
  await rig.calibrate({ calls: I - 3 });
  assert.equal(rig.requests.length, 1);
  await rig.step({ calls: I - 3 });
  assert.equal(rig.requests.length, 1, 'the same step is not asked twice');
  await rig.step({ calls: I });
  assert.equal(rig.requests.length, 1, 'the interval that would have ended here counts from the calibration');
  await rig.step({ calls: 2 * I - 4 });
  assert.equal(rig.requests.length, 1, 'one call short of the interval from the calibration');
  await rig.step({ calls: 2 * I - 3 });
  assert.equal(rig.requests.length, 2);

  const first = calibration();
  await first.calibrate({ calls: 7 });
  assert.equal(first.requests.length, 1, 'a watcher not seen before is calibrated all the same');
  await first.step({ calls: 7 + I - 1 });
  assert.equal(first.requests.length, 1);
  await first.step({ calls: 7 + I });
  assert.equal(first.requests.length, 2, 'and counts from the calls it held');

  const epoch = calibration();
  await epoch.step({ calls: 0 });
  await epoch.calibrate({ calls: 5 });
  epoch.state.epoch = 1;
  await epoch.step({ calls: I - 1 });
  assert.equal(epoch.requests.length, 1, 'a new epoch counts from zero');
  await epoch.step({ calls: I });
  assert.equal(epoch.requests.length, 2);
});

test('a calibration a handoff takes ends as the ordinary one does: whatever it comes to is one line and one end record, nothing is thrown, and the step goes on', { skip }, async (t) => {
  const lines = captureStderr(t);
  const refusal = { changed: false, rejected: [{ code: 'unknown_resource', key: '/repo/gone.js', value: 'A' }] };
  const cases = [
    ['applied', { answer: replyOf('{"scores":{},"others":"N"}') }],
    ['unchanged', { answer: replyOf('{"scores":{},"others":"N"}'), result: { changed: false, rejected: [] } }],
    ['unscored', { answer: replyOf('null') }],
    ['an invalid reply', { answer: replyOf('Keep a.js.') }],
    ['a refused batch', { answer: replyOf('{"scores":{"/repo/gone.js":"A"},"others":"N"}'), result: refusal }],
    ['a stream that threw', { answer: async function* () { yield* textChunks('x'); throw new Error('the connection dropped'); } }],
    ['a request the adapter refused', { answer: () => { throw new Error('no such route'); } }],
    ['a save that failed', { answer: replyOf('{"scores":{},"others":"N"}'), result: () => { throw new Error('disk full'); } }],
  ];
  for (const [label, options] of cases) {
    lines.length = 0;
    const ordinary = calibration(options);
    await ordinary.checkpoint();
    const ordinaryLines = lines.splice(0);
    const taken = calibration(options);
    assert.equal(await taken.calibrate({ calls: BUCKET_SCORE_INTERVAL_CALLS, claimedMessages: TAKEN }), undefined, `${label}: the step goes on`);
    assert.deepEqual(lines, ordinaryLines, `${label}: the same line, or none`);
    assert.deepEqual(recordsOf(taken.session, INNER_END_RECORD_TYPE).map(end => end.outcome), recordsOf(ordinary.session, INNER_END_RECORD_TYPE).map(end => end.outcome), `${label}: the same end`);
    assert.equal(recordsOf(taken.session, INNER_CALL_RECORD_TYPE).length, recordsOf(ordinary.session, INNER_CALL_RECORD_TYPE).length, `${label}: the same call record`);
    assert.deepEqual([taken.applied.length, taken.published.length], [ordinary.applied.length, ordinary.published.length], `${label}: the same apply and signal`);
  }
});

test('a calibration a handoff takes with no candidate makes no request and leaves no record, and a watcher that is not ready is not asked', { skip }, async () => {
  const none = calibration({ candidates: [] });
  await none.step({ calls: 0 });
  await none.calibrate({ calls: 4 });
  assert.equal(none.requests.length, 0);
  assert.deepEqual(none.session.snapshotEvents().filter(event => event.type.startsWith('plugin:')), [], 'no attempt, call or end record');
  const I = BUCKET_SCORE_INTERVAL_CALLS;
  await none.step({ calls: I });
  assert.equal(none.requests.length, 0, 'the attempt that found nothing held is spent');

  const unready = calibration();
  unready.state.live = false;
  await unready.calibrate({ calls: 4 });
  assert.equal(unready.requests.length, 0);
});

test('a host cancel that lands while the calibration a handoff takes is out ends it as cancelled with the step\'s own signal, writes the end record and throws nothing', { skip }, async () => {
  const host = new AbortController();
  const rig = calibration({ answer: () => (async function* () {
    host.abort(new Error('the user cancelled'));
    yield* textChunks('{"scores":{},"others":"N"}');
    yield USAGE;
    yield FINISH_STOP;
  })() });
  assert.equal(await rig.calibrate({ calls: 4, signal: host.signal, claimedMessages: TAKEN }), undefined);
  assert.deepEqual(rig.applied, []);
  assert.deepEqual(recordsOf(rig.session, INNER_END_RECORD_TYPE).map(end => end.outcome), ['cancelled']);
});
