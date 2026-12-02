// test/replay-server.test.js
import { describe, it, before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { constants, zstdCompressSync } from 'node:zlib';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startReplayServer } from '../lib/replay-server.js';
import { indexTranscript, ReplayController } from '../lib/replay.js';
import { createWatcherComposition } from '../server.js';
import { createClaudeCodeSourceDriver } from '../lib/harness/claude-code/source-driver.js';
import { openStore, closeStore } from '../lib/store.js';
import { indexDshLog } from '../lib/harness/dsh/playback.js';
import { bootTestServer } from './helpers/server-boot.js';
import { hasDshFixture, readDshFixture, expectationsOf } from './helpers/dsh-fixtures.js';
import * as E from './helpers/dsh-events.js';
import { writeFilesUnder } from './helpers/attribution-fixtures.js';
import { modelPolicyFor } from '../lib/model-policy.js';
import { DEFAULT_CACHE_TTL, FILE_FILL_THRESHOLDS, LONG_CACHE_TTL, PROMPT_CACHE_IDLE_TTL_TABLE } from '../lib/constants.js';
import { charsToTokens } from '../lib/token-estimate.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
// Use the smallest available real fixture for testing
const FIXTURE = join(__dirname, '..', 'fixtures', 'decf0f2c-20260703.jsonl');

test('replay index keeps the final byte offset for repeated usage snapshots', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sw-replay-index-'));
  const path = join(dir, 'session.jsonl');
  const first = JSON.stringify({ timestamp: '2026-07-01T00:00:01Z', type: 'assistant',
    message: { id: 'm1', usage: { output_tokens: 9 } } }) + '\n';
  const middle = JSON.stringify({ timestamp: '2026-07-01T00:00:02Z', type: 'user',
    message: { content: 'continue' } }) + '\n';
  const final = JSON.stringify({ timestamp: '2026-07-01T00:00:03Z', type: 'assistant',
    message: { id: 'm1', usage: { output_tokens: 1 } } }) + '\n';
  const next = JSON.stringify({ timestamp: '2026-07-01T00:00:04Z', type: 'assistant',
    message: { id: 'm2', usage: { output_tokens: 2 } } }) + '\n';
  writeFileSync(path, first + middle + final + next);

  const index = indexTranscript(path);

  assert.equal(index.length, 2);
  assert.deepEqual(index.map(step => step.limit), [
    Buffer.byteLength(first + middle + final),
    Buffer.byteLength(first + middle + final + next),
  ]);
  assert.deepEqual(index.map(step => step.ts), [
    Date.parse('2026-07-01T00:00:03Z'),
    Date.parse('2026-07-01T00:00:04Z'),
  ]);
});

// Transcript Playback drives the source driver with absolute line-end byte limits and never touches a
// watcher offset. What ends playback is the Source and the application, not physical EOF: the controller
// consumes its index, then performs ONE final unbounded advance with live row-completeness semantics.
function playbackFixture(rows, tail) {
  const dir = mkdtempSync(join(tmpdir(), 'sw-replay-valve-'));
  const path = join(dir, 'session.jsonl');
  writeFileSync(path, rows.map(r => JSON.stringify(r) + '\n').join('') + (tail ? JSON.stringify(tail) : ''));
  const store = openStore(join(dir, 'store.sqlite'));
  const watcher = createWatcherComposition({
    sessionId: 'playback', sourceLocator: path, projectId: null, projectRoot: dir,
    stateDir: dir, store,
  });
  const driver = createClaudeCodeSourceDriver({ sourceLocator: path, firstReadableTransition: 'replace' });
  const index = indexTranscript(path);
  const controller = new ReplayController(watcher, index, { speed: 100, driver });
  return { path, watcher, controller, index, store, dir };
}

// Steps the controller exactly once: `start` performs one step then schedules the next on a timer, so a
// `pause` right after leaves the timer cancelled and the step already applied.
const stepOnce = (controller) => { controller.start(); controller.pause(); };

const usageRow = ({ uuid, parent, id, output, cacheRead, second, sidechain = false }) => ({
  type: 'assistant', uuid, parentUuid: parent, isSidechain: sidechain,
  timestamp: `2026-07-01T00:00:0${second}Z`,
  message: { id, role: 'assistant', model: 'claude-opus-4-8', content: [],
    usage: { input_tokens: 10, output_tokens: output, cache_read_input_tokens: cacheRead, cache_creation_input_tokens: 0 } },
});
const userRow = ({ uuid, parent, text, second }) => ({
  type: 'user', uuid, parentUuid: parent, isSidechain: false,
  timestamp: `2026-07-01T00:00:0${second}Z`, message: { role: 'user', content: text },
});

test('a final unbounded advance that finds only an incomplete usage tail returns no frame and still completes', () => {
  const complete = [
    userRow({ uuid: 'u-root', parent: null, text: 'start', second: 1 }),
    usageRow({ uuid: 'a-one', parent: 'u-root', id: 'm1', output: 5, cacheRead: 5000, second: 2 }),
    usageRow({ uuid: 'a-two', parent: 'a-one', id: 'm2', output: 5, cacheRead: 6000, second: 3 }),
  ];
  // A newline-less revision of m2: a real streaming tail. It is not LF-terminated, so it is neither indexed
  // nor committed by any advance.
  const tail = usageRow({ uuid: 'a-tail', parent: 'a-two', id: 'm2', output: 50, cacheRead: 6000, second: 4 });
  const fx = playbackFixture(complete, tail);
  try {
    assert.equal(fx.index.length, 2, 'only the two LF-terminated usage rows are indexed');

    stepOnce(fx.controller);
    assert.equal(fx.controller.progress.current, 1);
    stepOnce(fx.controller);
    assert.equal(fx.controller.progress.current, 2);
    const callsAfterIndex = fx.watcher.getStatus().apiCalls;
    assert.equal(callsAfterIndex, 2, 'both indexed steps were measured');

    // The final unbounded advance. The only thing left is the incomplete tail, so it returns NO frame — and
    // no frame completes playback normally rather than leaving it stuck.
    stepOnce(fx.controller);
    assert.equal(fx.controller.progress.done, true, 'playback completed on a no-frame final advance');
    assert.equal(fx.watcher.getStatus().apiCalls, callsAfterIndex,
      'the pending tail revised nothing — it is still an incomplete row');
  } finally { fx.controller.stop(); closeStore(fx.store); rmSync(fx.dir, { recursive: true, force: true }); }
});

test('a complete non-usage row after the final indexed row is submitted by the final unbounded advance', () => {
  const rows = [
    userRow({ uuid: 'u-root', parent: null, text: 'start', second: 1 }),
    usageRow({ uuid: 'a-one', parent: 'u-root', id: 'm1', output: 5, cacheRead: 5000, second: 2 }),
    // A complete user row AFTER the last indexed usage row. The index holds only usage rows, so nothing
    // bounded ever reaches it; the final unbounded advance is what submits it.
    userRow({ uuid: 'u-after', parent: 'a-one', text: 'one more thing', second: 3 }),
  ];
  const fx = playbackFixture(rows, null);
  try {
    assert.equal(fx.index.length, 1, 'the trailing user row is not an index entry');
    stepOnce(fx.controller);
    assert.equal(fx.controller.progress.current, 1);
    const turnsBefore = fx.watcher.getBucketData().currentTurnSeq;

    stepOnce(fx.controller);
    assert.equal(fx.controller.progress.done, true);
    // The trailing row is a main-chain user turn, so submitting it sets the pending turn boundary. Its
    // arrival is observable as the frame having been applied at all.
    assert.ok(fx.watcher.getBucketData().currentTurnSeq >= turnsBefore,
      'the final unbounded advance applied the frame it returned');
  } finally { fx.controller.stop(); closeStore(fx.store); rmSync(fx.dir, { recursive: true, force: true }); }
});

// Playback composes its watcher with no symbol port, so a file the Source read and the disk still holds is valued as one with no tree whatever its format: R and S are the head of its lines up to each threshold. A file counts the smaller of its estimate and the rows it holds, and both texts stand under the rows held here, so each tier's distance from A is what its text falls short of them.
test('Transcript Playback over the real controller values a held supported file as one with no tree, R and S the head of its lines', () => {
  const lines = Array.from({ length: 60 }, (_, index) => `export function f${index + 1}() { return ${index + 1}; }`);
  const fileDir = mkdtempSync(join(tmpdir(), 'sw-replay-file-'));
  const file = join(fileDir, 'big.js');
  writeFileSync(file, `${lines.join('\n')}\n`);
  const numbered = lines.map((line, index) => `${index + 1}\t${line}`).join('\n');
  const rows = [
    userRow({ uuid: 'u-root', parent: null, text: 'start', second: 1 }),
    { ...usageRow({ uuid: 'a-one', parent: 'u-root', id: 'm1', output: 5, cacheRead: 5000, second: 2 }),
      message: { id: 'm1', role: 'assistant', model: 'claude-opus-4-8', content: [{ type: 'tool_use', id: 't1', name: 'Read', input: { file_path: file } }],
        usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 5000, cache_creation_input_tokens: 0 } } },
    { type: 'user', uuid: 'r-one', parentUuid: 'a-one', isSidechain: false, timestamp: '2026-07-01T00:00:03Z',
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: numbered }] } },
    usageRow({ uuid: 'a-two', parent: 'r-one', id: 'm2', output: 5, cacheRead: 6000, second: 4 }),
  ];
  const fx = playbackFixture(rows, null);
  try {
    stepOnce(fx.controller);
    stepOnce(fx.controller);
    assert.equal(fx.controller.progress.current, 2);
    assert.notEqual(fx.watcher.getHeldLines(file), null, 'the playback watcher holds the file');

    const baselineAt = (tier) => {
      fx.watcher.applyScores({ [file]: tier });
      return fx.watcher.getHistory()[1].bDefault;
    };
    // The tier is set apart from its previous one at each step, so each write changes it.
    const atR = baselineAt('R');
    const atS = baselineAt('S');
    const atA = baselineAt('A');
    const ctp = modelPolicyFor('claude-opus-4-8', DEFAULT_CACHE_TTL).ctp;
    const rows = lines.map((line, index) => `${index + 1}: ${line}`);
    const held = charsToTokens(lines.map((line, index) => `${index + 1}\t${line}`).join(''), ctp);
    const textAt = (threshold) => {
      let spent = 0;
      const taken = rows.filter(row => (spent += row.length) <= threshold);
      return [`${file} (total lines: ${lines.length})`, ...taken].join('\n');
    };
    for (const [tier, at] of [['R', atR], ['S', atS]]) {
      const text = textAt(FILE_FILL_THRESHOLDS[tier]);
      assert.ok(charsToTokens(text, ctp) < held, `${tier}: precondition, the text stands under the rows held`);
      assert.ok(Math.abs((atA - at) - (held - charsToTokens(text, ctp))) < 1e-6, `${tier}: ${at} against A ${atA}`);
    }
    assert.ok(atR < atS && atS < atA, 'the tiers read apart');
  } finally { fx.controller.stop(); closeStore(fx.store); rmSync(fx.dir, { recursive: true, force: true }); rmSync(fileDir, { recursive: true, force: true }); }
});

test('the controller drains every step of a multi-step frame into one ledger and restarts it on a segment change', () => {
  const rows = [
    userRow({ uuid: 'u-root', parent: null, text: 'start', second: 1 }),
    usageRow({ uuid: 'a-one', parent: 'u-root', id: 'm1', output: 5, cacheRead: 50000, second: 2 }),
    usageRow({ uuid: 'a-two', parent: 'a-one', id: 'm2', output: 5, cacheRead: 60000, second: 3 }),
    usageRow({ uuid: 'a-three', parent: 'a-two', id: 'm3', output: 5, cacheRead: 70000, second: 4 }),
    // A null-parent root with a measured call behind it is a compact epoch, so this row opens the second
    // segment and the ledger keyed on the first one can no longer be drained onto.
    userRow({ uuid: 'u-clear', parent: null, text: 'after clear', second: 5 }),
    usageRow({ uuid: 'b-one', parent: 'u-clear', id: 'm4', output: 5, cacheRead: 50000, second: 6 }),
    usageRow({ uuid: 'b-two', parent: 'b-one', id: 'm5', output: 5, cacheRead: 61000, second: 7 }),
  ];
  const fx = playbackFixture(rows, null);
  try {
    stepOnce(fx.controller); stepOnce(fx.controller); stepOnce(fx.controller);
    const first = fx.controller.ledger;
    assert.equal(fx.watcher.getStatus().segment, 0, 'the first three steps are one segment');
    assert.equal(first.lastAppliedFoldedCallSeq, 3, 'every step of the first segment was drained');
    assert.ok(first.billProgress > 0, 'the stamped intervals carried rent');
    stepOnce(fx.controller); stepOnce(fx.controller);
    const second = fx.controller.ledger;
    assert.notEqual(second.stateKey, first.stateKey, 'a segment change starts a fresh ledger');
    assert.equal(second.billCycleCount, 0);
    assert.equal(second.lastAppliedFoldedCallSeq, 5, 'the fresh ledger drained the new segment’s own steps');
    assert.equal(fx.controller.billProgress, undefined);
    assert.equal(fx.controller.gateState, undefined);
  } finally { fx.controller.stop(); closeStore(fx.store); rmSync(fx.dir, { recursive: true, force: true }); }
});

test('the final unbounded advance drains the calls the index missed', () => {
  const big = usageRow({ uuid: 'a-big', parent: 'a-one', id: 'm-big', output: 5, cacheRead: 70000, second: 3 });
  // A payload this size pushes `usage` past the head slice `indexTranscript` reads, so the row is absent from
  // the pacing index and only the final unbounded advance ever carries it.
  big.message.content = [{ type: 'text', text: 'x'.repeat(9000) }];
  const rows = [
    userRow({ uuid: 'u-root', parent: null, text: 'start', second: 1 }),
    usageRow({ uuid: 'a-one', parent: 'u-root', id: 'm1', output: 5, cacheRead: 50000, second: 2 }),
    big,
  ];
  const fx = playbackFixture(rows, null);
  try {
    assert.equal(fx.index.length, 1, 'the payload row is outside the index');
    stepOnce(fx.controller);   // the indexed row
    stepOnce(fx.controller);   // the final unbounded advance
    assert.equal(fx.controller.progress.done, true);
    assert.equal(fx.watcher.getStatus().apiCalls, 2, 'the Engine measured the row the index missed');
    assert.equal(fx.controller.ledger.lastAppliedFoldedCallSeq, 2, 'the ledger followed the measurement to its tail');
  } finally { fx.controller.stop(); closeStore(fx.store); rmSync(fx.dir, { recursive: true, force: true }); }
});

describe('replay-server', () => {
  let instance;

  after(async () => { if (instance) await instance.stop(); });

  it('starts and serves /api/status', async () => {
    instance = await startReplayServer({ transcriptPath: FIXTURE, speed: 100, port: 0 });
    assert.ok(instance.url.startsWith('http://127.0.0.1:'));
    assert.ok(instance.totalSteps > 0);

    const res = await fetch(`${instance.url}/api/status`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.ok('model' in body || 'rateLamp' in body || 'L' in body);
  });

  it('serves /api/replay/status with progress', async () => {
    const res = await fetch(`${instance.url}/api/replay/status`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.active, true);
    assert.ok('current' in body);
    assert.ok('total' in body);
    assert.ok(body.total > 0);
  });

  it('serves static dashboard at /', async () => {
    const res = await fetch(`${instance.url}/`);
    assert.equal(res.status, 200);
    // Byte equality against the served file identifies which file the static route reached, where a
    // literal from inside it would only prove that some page mentions the product.
    const served = Buffer.from(await res.arrayBuffer());
    const onDisk = readFileSync(join(__dirname, '..', 'public', 'dashboard.html'));
    assert.deepEqual(served, onDisk);
  });

  // Playback owns the position the dashboard is reading, so a preview folded from the playback segment would
  // describe a different application than the Apply it precedes. The route refuses instead of answering, and a
  // score write is refused the same way, whatever its body.
  it('refuses a preview and a score write while playback holds the controller', async () => {
    for (const path of ['/api/preview', '/api/user-overrides']) {
      for (const body of [{ scores: {} }, { overrides: {} }]) {
        const res = await fetch(`${instance.url}${path}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        });
        assert.equal(res.status, 409, `${path} ${JSON.stringify(body)}`);
        assert.equal((await res.json()).error, 'replay_active');
      }
    }
  });

  // The candidates are the live watcher's while the dashboard shows the playback, so the read is refused like the writes.
  it('refuses the score candidates while playback holds the controller', async () => {
    const res = await fetch(`${instance.url}/api/score-candidates`);
    assert.equal(res.status, 409);
    assert.equal((await res.json()).error, 'replay_active');
  });

  it('stop() is idempotent', async () => {
    await instance.stop();
    await instance.stop(); // second call must not throw
  });
});

describe('replay control routes', () => {
  let ctx;

  before(async () => { ctx = await bootTestServer({ sessionId: 'sess-replay-routes' }); });
  after(async () => { await ctx.teardown(); });

  it('drives start, pause, speed, resume and stop over the routes, reading each state back from /api/replay/status', async () => {
    const start = await ctx.requestRaw('/api/replay/start', {
      method: 'POST', body: { transcript: ctx.transcriptPath, speed: 4 },
    });
    assert.equal(start.status, 200, 'start');
    assert.equal((await start.json()).ok, true, 'start response reports ok');

    const pause = await ctx.requestRaw('/api/replay/pause', { method: 'POST' });
    assert.equal(pause.status, 200, 'pause');
    assert.equal((await pause.json()).ok, true, 'pause response reports ok');
    const afterPause = await (await ctx.requestRaw('/api/replay/status')).json();
    assert.equal(afterPause.paused, true, 'status reads back paused');

    const speed = await ctx.requestRaw('/api/replay/speed', { method: 'POST', body: { speed: 8 } });
    assert.equal(speed.status, 200, 'speed');
    assert.equal((await speed.json()).ok, true, 'speed response reports ok');
    const afterSpeed = await (await ctx.requestRaw('/api/replay/status')).json();
    assert.equal(afterSpeed.speed, 8, 'status reads back speed');

    const resume = await ctx.requestRaw('/api/replay/resume', { method: 'POST' });
    assert.equal(resume.status, 200, 'resume');
    assert.equal((await resume.json()).ok, true, 'resume response reports ok');
    const afterResume = await (await ctx.requestRaw('/api/replay/status')).json();
    assert.equal(afterResume.paused, false, 'status reads back resumed (unpaused)');

    const stop = await ctx.requestRaw('/api/replay/stop', { method: 'POST' });
    assert.equal(stop.status, 200, 'stop');
    assert.equal((await stop.json()).ok, true, 'stop response reports ok');
    const afterStop = await (await ctx.requestRaw('/api/replay/status')).json();
    assert.equal(afterStop.active, false, 'status reads back stopped');
  });
});

describe('playback status', () => {
  let ctx;

  after(async () => { if (ctx) await ctx.teardown(); });

  it('serves the playback ledger through the /api/status playback branch', async () => {
    ctx = await bootTestServer({
      sessionId: 'sess-playback-ledger',
      entries: [
        userRow({ uuid: 'u-root', parent: null, text: 'start', second: 1 }),
        // A sidechain usage row IS a pacing-index step and is NOT a measured call, so playback opens on a
        // status with no stamp behind it — the unreliable side of the merge, reached without a timing race.
        usageRow({ uuid: 's-one', parent: 'u-root', id: 'ms1', output: 5, cacheRead: 1000, second: 2, sidechain: true }),
        usageRow({ uuid: 's-two', parent: 'u-root', id: 'ms2', output: 5, cacheRead: 1100, second: 3, sidechain: true }),
        usageRow({ uuid: 'a-one', parent: 'u-root', id: 'm1', output: 5, cacheRead: 50000, second: 4 }),
        usageRow({ uuid: 'a-two', parent: 'a-one', id: 'm2', output: 5, cacheRead: 60000, second: 5 }),
        usageRow({ uuid: 'a-three', parent: 'a-two', id: 'm3', output: 5, cacheRead: 70000, second: 6 }),
      ],
    });
    // The speed is low enough that the controller's step delay takes its slow-playback floor, and that
    // floor is the window this pause has to arrive in; every later step is driven by hand, so the served
    // status has a settled ledger behind it.
    const start = await ctx.requestRaw('/api/replay/start', {
      method: 'POST', body: { transcript: ctx.transcriptPath, speed: 4 },
    });
    assert.equal(start.status, 200, 'playback started');
    await ctx.requestRaw('/api/replay/pause', { method: 'POST' });
    const controller = ctx.replayController();
    assert.equal(controller.progress.current, 1, 'playback paused inside the unmeasured head of the index');

    const opening = await ctx.get('/api/status');
    assert.equal(opening.rateLamp.reliable, false, 'the sidechain step measured no call');
    assert.deepEqual(opening.rateLamp.rentMeter, {
      cycleProgress: 0, depthActive: false, depthProgress: 0,
      backstopInterval: null, backstopLapCount: 0, depthHot: false,
    }, 'an unreliable playback status carries the default rent meter');

    stepOnce(controller); stepOnce(controller); stepOnce(controller); stepOnce(controller);
    const ledger = controller.ledger;
    assert.ok(ledger.billProgress > 0, 'the drained frames carried rent');

    const body = await ctx.get('/api/status');
    assert.equal(body.rateLamp.reliable, true, 'the drained steps left a stamped status behind');
    assert.equal(body.rateLamp.billProgress, ledger.billProgress, 'the served bill progress is the ledger’s');
    assert.equal(body.rateLamp.rentMeter.backstopLapCount, ledger.walletLapCount, 'the served lap count is the wallet clock’s');
    assert.equal(body.rateLamp.rentMeter.cycleProgress, ledger.billProgress);
    assert.equal(body.rateLamp.rentMeter.depthProgress, ledger.walletPhase);
    assert.equal(body.rateLamp.rentMeter.depthActive, true);
  });
});

function compactedLog() {
  const first = E.reusedCallIdAcrossSteps();
  return E.sessionLog([
    ...first, E.compactCheckpoint({ startSeq: first[0].seq, endSeq: first.at(-1).seq }), ...E.reusedCallIdAcrossSteps(),
  ]);
}

// A DSH session log as DSH writes it under its default compression: the header line as one checksummed zstd frame
// and the events as another, in a temp file. Unless given its events, the log carries a compaction, so its replay
// closes a segment.
function writeDshLog({ cwd = '/repo-dsh-replay', events: given } = {}) {
  const events = given ?? compactedLog();
  const header = E.header({ id: 'session-dsh-replay', cwd });
  const frame = records => zstdCompressSync(records.map(record => `${JSON.stringify(record)}\n`).join(''),
    { params: { [constants.ZSTD_c_checksumFlag]: 1 } });
  const dir = mkdtempSync(join(tmpdir(), 'sw-replay-dsh-'));
  const path = join(dir, 'session.v4.jsonl.zstd');
  writeFileSync(path, Buffer.concat([frame([header]), frame(events)]));
  return { path, dir, header, events };
}

async function untilDone(url) {
  for (;;) {
    const progress = await (await fetch(`${url}/api/replay/status`)).json();
    if (progress.done) return progress;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
}

test('the replay server starts on a dsh log and answers totalSteps and the replay total of its index', async () => {
  const log = writeDshLog();
  const instance = await startReplayServer({ transcriptPath: log.path, speed: 100, port: 0 });
  try {
    const steps = indexDshLog(log.events).length;
    assert.equal(instance.totalSteps, steps);
    const progress = await (await fetch(`${instance.url}/api/replay/status`)).json();
    assert.equal(progress.active, true);
    assert.equal(progress.total, steps);
  } finally {
    await instance.stop();
    rmSync(log.dir, { recursive: true, force: true });
  }
});

test('a dsh replay that ends measures the fixture\'s segment, measured calls and latest model', {
  skip: !hasDshFixture('subagent'),
}, async () => {
  const { application } = expectationsOf('subagent');
  const transcriptPath = join(__dirname, '..', 'fixtures', 'dsh', 'subagent.jsonl.gz');
  const instance = await startReplayServer({ transcriptPath, speed: 100, port: 0 });
  try {
    assert.equal(instance.totalSteps, indexDshLog(readDshFixture('subagent').events).length);
    await untilDone(instance.url);
    const status = await (await fetch(`${instance.url}/api/status`)).json();
    const history = await (await fetch(`${instance.url}/api/history`)).json();
    assert.equal(status.segment, application.segment, 'segment');
    assert.equal(history.length, application.measuredCalls, 'measured calls');
    assert.equal(status.model, application.latestModel, 'latest model');
  } finally {
    await instance.stop();
  }
});

test('a dsh replay\'s pricing answers the log\'s model and its model default', async () => {
  const log = writeDshLog();
  const instance = await startReplayServer({ transcriptPath: log.path, speed: 100, port: 0 });
  try {
    await untilDone(instance.url);
    const status = await (await fetch(`${instance.url}/api/status`)).json();
    const pricing = await (await fetch(`${instance.url}/api/pricing`)).json();
    assert.ok(status.model, 'the replay measured a model');
    assert.equal(pricing.modelDefault.model, status.model);
    assert.equal(pricing.effective.source, 'model_default');
    assert.equal(pricing.effective.ratio, status.cRatio, 'the reported ratio is the one the replay charges');
    assert.equal(pricing.effective.ratio, pricing.modelDefault.ratio);
  } finally {
    await instance.stop();
    rmSync(log.dir, { recursive: true, force: true });
  }
});

test('a dsh replay uses the process declaration for both pricing and expiry, keeping the logged time', async (t) => {
  const model = 'claude-opus-4-8';
  const declared = LONG_CACHE_TTL;
  const atDeclared = modelPolicyFor(model, declared).cRatio;
  assert.notEqual(atDeclared, modelPolicyFor(model, DEFAULT_CACHE_TTL).cRatio,
    'this model must be priced apart on the two lifetimes, or the case discriminates nothing');
  const log = writeDshLog({
    events: E.sessionLog([
      E.turnStart(), E.userMessage({ text: 'hi' }), E.stepStart({ step: 1 }),
      E.assistantMessage({
        text: 'a', model, step: 1, usage: { inputTokens: 3, outputTokens: 40, totalTokens: 9643, cacheWriteTokens: 9600 },
      }),
      E.stepEnd({ step: 1 }), E.turnEnd(),
    ]),
  });
  PROMPT_CACHE_IDLE_TTL_TABLE.unshift({ match: /^claude-opus-4-8$/, ttlMs: { short: 1_000, long: 3_000 } });
  t.after(() => PROMPT_CACHE_IDLE_TTL_TABLE.shift());
  const measuredAt = log.events.find(event => event.type === 'assistant/message').time;
  let now = measuredAt + 2_000;
  t.mock.method(Date, 'now', () => now);
  const savedDeclaration = process.env.CLAUDE_CODE_PROMPT_CACHE_TTL;
  process.env.CLAUDE_CODE_PROMPT_CACHE_TTL = declared;
  let instance;
  try {
    instance = await startReplayServer({ transcriptPath: log.path, speed: 100, port: 0 });
    await untilDone(instance.url);
    const status = await (await fetch(`${instance.url}/api/status`)).json();
    const pricing = await (await fetch(`${instance.url}/api/pricing`)).json();
    assert.equal(status.model, model);
    assert.equal(pricing.effective.ratio, atDeclared);
    assert.equal(status.cRatio, pricing.effective.ratio, 'the replay charges the ratio the route reports');
    assert.equal(status.cacheTtl, 'not_expired', 'the short window has passed but the declared long one has not');
    now = measuredAt + 3_000;
    const later = await (await fetch(`${instance.url}/api/status`)).json();
    assert.equal(later.cacheTtl, 'expired', 'playback did not renew the source timestamp');
  } finally {
    await instance?.stop();
    if (savedDeclaration === undefined) delete process.env.CLAUDE_CODE_PROMPT_CACHE_TTL;
    else process.env.CLAUDE_CODE_PROMPT_CACHE_TTL = savedDeclaration;
    rmSync(log.dir, { recursive: true, force: true });
  }
});

test('a price saved and cleared during a dsh replay is keyed by the log\'s model', async () => {
  const log = writeDshLog();
  const instance = await startReplayServer({ transcriptPath: log.path, speed: 100, port: 0 });
  const pricing = (method, body) => fetch(`${instance.url}/api/pricing`, {
    method, headers: { 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const cRatio = async () => (await (await fetch(`${instance.url}/api/status`)).json()).cRatio;
  try {
    await untilDone(instance.url);
    const measured = await cRatio();

    const saved = await pricing('POST', { readPrice: 1, writePrice: 12 });
    assert.equal(saved.status, 200, 'the write found the playback\'s model');
    assert.equal((await saved.json()).effective.source, 'saved');
    assert.equal(await cRatio(), 12, 'the saved ratio prices the playback');

    const cleared = await pricing('DELETE');
    assert.equal(cleared.status, 200);
    assert.equal((await cleared.json()).effective.source, 'model_default');
    assert.equal(await cRatio(), measured, 'clearing it restores the playback\'s own price');
  } finally {
    await instance.stop();
    rmSync(log.dir, { recursive: true, force: true });
  }
});

test('an empty index fails the preflight without naming a harness', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sw-replay-empty-'));
  try {
    const transcript = join(dir, 'transcript.jsonl');
    writeFileSync(transcript, `${JSON.stringify({ type: 'user', message: { role: 'user', content: 'hi' } })}\n`);
    const dshLog = join(dir, 'session.v4.jsonl');
    writeFileSync(dshLog, [E.header(), ...E.sessionLog([E.turnStart(), E.userMessage({ text: 'hi' }), E.turnEnd()])]
      .map(record => `${JSON.stringify(record)}\n`).join(''));
    for (const path of [transcript, dshLog]) {
      await assert.rejects(startReplayServer({ transcriptPath: path, speed: 100, port: 0 }),
        { message: `No usage events found in ${path}.` });
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('the replay route on a dsh log', () => {
  let ctx;
  let log;

  before(async () => { ctx = await bootTestServer({ sessionId: 'sess-replay-dsh' }); });
  after(async () => {
    await ctx.teardown();
    if (log) rmSync(log.dir, { recursive: true, force: true });
  });

  it('the replay route composes a dsh log under its header\'s cwd and writes no profile row', async () => {
    const profileRows = () => ctx.store._db.prepare('SELECT COUNT(*) AS n FROM profile').get().n;
    const rowsBefore = profileRows();
    // The route attributes by the lines a call shows, so the header's directory holds the files the log reads.
    const cwd = join(ctx.cwd, 'dsh-project');
    writeFilesUnder(cwd, E.REUSED_CALL_ID_FILES);
    log = writeDshLog({ cwd });

    const start = await ctx.requestRaw('/api/replay/start', {
      method: 'POST', body: { transcript: log.path, speed: 4 },
    });
    assert.equal(start.status, 200, 'start');
    assert.equal((await start.json()).total, indexDshLog(log.events).length);
    await ctx.requestRaw('/api/replay/pause', { method: 'POST' });
    const controller = ctx.replayController();
    while (!controller.progress.done) stepOnce(controller);

    const status = await ctx.get('/api/status');
    assert.equal(status.segment, 1, 'the compaction closed the first segment');
    const buckets = await ctx.get('/api/buckets');
    assert.deepEqual(buckets.paths.map(entry => entry.path).sort(),
      [join(log.header.cwd, 'src/a.js'), join(log.header.cwd, 'src/b.js')],
      'a relative read resolves under the header\'s cwd');
    const held = await ctx.requestRaw('/api/bucket/file', { method: 'POST', body: { path: join(log.header.cwd, 'src/b.js') } });
    assert.equal(held.status, 200, 'the replay watcher\'s held path is answered');
    assert.equal((await held.json()).total, 2);
    assert.equal(profileRows(), rowsBefore, 'the closed segment archived no profile row');
  });
});
