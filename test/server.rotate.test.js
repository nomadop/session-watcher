// The switch of session at the HTTP ingress of the SW MCP owner (`/api/rotate`): the old session is disposed and the
// new one ensured over its own watcher, the discovery record moves, and every page is told to read again.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inspect } from 'node:util';
import { appendFileSync, writeFileSync, mkdtempSync, mkdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { openStore, closeStore, initStore, closeStoreGlobal } from '../lib/store.js';
import { _resetRateLampManagerForTest, getLiveLedger } from '../lib/rate-lamp-manager.js';
import { createServer, createWatcherComposition, _setServerTestClock, IDLE_SHUTDOWN_MS, SNAPSHOT_THROTTLE_MS } from '../server.js';
import { harnessBinding } from './helpers/server-boot.js';
import { watchStream } from './helpers/owner-pipe.js';
import { createClaudeCodeSourceDriver } from '../lib/harness/claude-code/source-driver.js';
import {
  assistantObservation, assistantToolUse, chain, compactSummary, toolResult, ts, usage, userMessage,
} from './helpers/transcript-fixtures.js';
import { CC_HOME, ccReadResultText, linesText, watchedTree } from './helpers/attribution-fixtures.js';

// One measured step plus its result, as its own chain root.
const measuredRows = (tag, cacheRead) => chain([
  assistantToolUse({
    uuid: `u-${tag}`, parentUuid: null, messageId: `m-${tag}`, toolUseId: `t-${tag}`, name: 'Bash',
    input: { command: `echo ${tag}` }, timestamp: ts(1), model: 'claude-sonnet-4-20250514',
    usage: usage({ input: 100, output: 10, cacheRead }),
  }),
  toolResult({ uuid: `r-${tag}`, toolUseId: `t-${tag}`, content: `out ${tag}` }),
]);

const writeRows = (dir, name, rows) => {
  const path = join(dir, name);
  writeFileSync(path, rows.map(r => JSON.stringify(r) + '\n').join(''));
  return path;
};

function bootOwner({ sessionId, sourceLocator, projectsRoot, stateDir, dir, createSourceDriver, workingTree, persistResourceScores, onOwnerFatal, unarchivable, onIdleShutdown = null }) {
  const store = openStore(join(dir, `store-${sessionId}.sqlite`));
  const { binding, watcherOf } = harnessBinding({
    projectsRoot, createSourceDriver, writeDiagnostics: () => {},
    compose: ({ id, sourceLocator: locator }) => {
      const watcher = createWatcherComposition({
        sessionId: id, sourceLocator: locator, projectId: null, projectRoot: dir, stateDir, store, workingTree, persistResourceScores,
      });
      if (id === unarchivable) watcher.closeCurrentSegment = () => { throw new Error('archive failed'); };
      return watcher;
    },
  });
  const handle = createServer({
    binding, pollIntervalMs: 0, sessionId, onIdleShutdown, onOwnerFatal,
    sourceLocator, projectRoot: dir, stateDir, store, disableTelemetrySweep: true,
  });
  return {
    store, handle, binding,
    // The watcher of the session bound at the time of the read.
    get watcher() { return watcherOf(binding.current().sessionId); },
  };
}

const revisionOf = (watcher) => watcher.readRateLampFrame(-1).streamRevision;

// The idle gate skips an installed-driver tick whose last advance was recent, so two ticks in the same
// millisecond collapse into one. A test that needs consecutive ticks steps a monotonic clock past both gated
// thresholds — the heartbeat gate and the snapshot throttle — before each one.
let pumpClock = null;
function pump(handle) {
  if (pumpClock === null) pumpClock = performance.now() + SNAPSHOT_THROTTLE_MS + 1;
  pumpClock += SNAPSHOT_THROTTLE_MS + 1;
  _setServerTestClock(pumpClock);
  handle.runPollTick();
}

async function withOwner(fn, { seedDiscovery = true, createSourceDriver, rowsOld = null, workingTree, persistResourceScores, onOwnerFatal, unarchivable, onIdleShutdown } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'sw-rotate-'));
  const stateDir = join(dir, 'state');
  mkdirSync(stateDir, { recursive: true });
  const projectsRoot = join(dir, 'projects');
  const projRoot = join(projectsRoot, 'encoded-cwd');
  mkdirSync(projRoot, { recursive: true });
  const pathOld = writeRows(projRoot, 'sess-old.jsonl', rowsOld ?? measuredRows('old', 1000));

  const owner = bootOwner({ sessionId: 'sess-old', sourceLocator: pathOld, projectsRoot, stateDir, dir, createSourceDriver, workingTree, persistResourceScores, onOwnerFatal, unarchivable, onIdleShutdown });
  const { server, stopTimers } = owner.handle;
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  if (seedDiscovery) owner.handle.publishDiscovery();
  try {
    await fn(Object.assign(owner, { port, dir, stateDir, projectsRoot, projRoot, pathOld }));
  } finally {
    _setServerTestClock(null);
    stopTimers();
    await new Promise(r => server.close(r));
    try { closeStore(owner.store); } catch { /* already closed */ }
  }
}

const rotate = (port, body) => fetch(`http://127.0.0.1:${port}/api/rotate`, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
}).then(r => r.json());

test('POST /api/rotate: the new session is read at once, and the old one archives under its own id as of the frames it took', async () => {
  await withOwner(async (ctx) => {
    appendFileSync(ctx.pathOld, measuredRows('old2', 3000).map(r => JSON.stringify({ ...r, parentUuid: r.parentUuid ?? 'r-old' }) + '\n').join(''));
    pump(ctx.handle);
    const pathNew = writeRows(ctx.projRoot, 'sess-new.jsonl', measuredRows('new', 2000));

    const body = await rotate(ctx.port, { session_id: 'sess-new', transcript_path: pathNew });
    assert.deepEqual(body, { ok: true, old_session_id: 'sess-old', new_session_id: 'sess-new', url: `http://127.0.0.1:${ctx.port}` });
    assert.equal(ctx.watcher.getStatus().apiCalls, 1, "the new Source's step was measured before the answer");

    // Discovery moved: the new record carries the new locator, the old path is retired.
    const record = JSON.parse(readFileSync(join(ctx.stateDir, 'sess-new.json'), 'utf8'));
    assert.equal(record.sessionId, 'sess-new');
    assert.equal(record.transcriptPath, pathNew);
    assert.ok(!existsSync(join(ctx.stateDir, 'sess-old.json')), 'the old discovery record was retired');

    const archived = ctx.store.getProfileSegments('sess-old');
    assert.equal(archived.length, 1, 'the old segment archived exactly once');
    assert.equal(archived[0].archiveSource, 'live', 'a live frame had applied to it');
  });
});

test('POST /api/rotate: a named transcript that does not exist yet is switched to, and read once it appears', async () => {
  await withOwner(async (ctx) => {
    const pathNew = join(ctx.projRoot, 'sess-later.jsonl');

    const body = await rotate(ctx.port, { session_id: 'sess-later', transcript_path: pathNew });
    assert.equal(body.ok, true);
    assert.equal(ctx.watcher.getStatus().rateLamp.unavailableReason, 'no_transcript');

    writeFileSync(pathNew, measuredRows('later', 3000).map(r => JSON.stringify(r) + '\n').join(''));
    pump(ctx.handle);
    assert.equal(ctx.watcher.getStatus().apiCalls, 1, 'the step was measured');
    assert.equal(ctx.store.getProfileSegments('sess-old').length, 1, 'old history preserved, no second switch');
  });
});

test('the poll of an owner nobody asks anything of shuts it down, whether its session has no new row or no transcript yet', async (t) => {
  let shutdowns = 0;
  await withOwner(async (ctx) => {
    const idlePoll = () => {
      const later = performance.now() + IDLE_SHUTDOWN_MS + 1;
      const clock = t.mock.method(performance, 'now', () => later);
      try { pump(ctx.handle); } finally { clock.mock.restore(); }
    };
    idlePoll();
    assert.equal(shutdowns, 1, 'a session with no new row');
    await rotate(ctx.port, { session_id: 'sess-later', transcript_path: join(ctx.projRoot, 'sess-later.jsonl') });
    idlePoll();
    assert.equal(shutdowns, 2, 'a session switched to before its transcript exists');
  }, { onIdleShutdown: () => { shutdowns += 1; } });
});

test('POST /api/rotate: the poll keeps ticking the page of a session switched to before its transcript exists', async () => {
  await withOwner(async (ctx) => {
    const stream = await watchStream(ctx.port);
    try {
      await rotate(ctx.port, { session_id: 'sess-later', transcript_path: join(ctx.projRoot, 'sess-later.jsonl') });
      const ticked = stream.next('tick');
      pump(ctx.handle);
      await ticked;
    } finally {
      stream.close();
    }
  });
});

test('POST /api/rotate: noop when same session_id, with no frame and no state change', async () => {
  await withOwner(async (ctx) => {
    const before = revisionOf(ctx.watcher);
    const callsBefore = ctx.watcher.getStatus().apiCalls;
    const body = await rotate(ctx.port, { session_id: 'sess-old' });
    assert.equal(body.ok, true);
    assert.equal(body.noop, true);
    assert.equal(revisionOf(ctx.watcher), before, 'a duplicate-session notification produces NO frame');
    assert.deepEqual(ctx.store.getProfileSegments('sess-old'), [], 'and disposes nothing');
    assert.equal(ctx.watcher.getStatus().apiCalls, callsBefore);
    assert.ok(existsSync(join(ctx.stateDir, 'sess-old.json')), 'discovery is unchanged');
  });
});

test('POST /api/rotate: an id with no transcript and no path named answers transcript_not_found with nothing changed', async () => {
  await withOwner(async (ctx) => {
    const before = revisionOf(ctx.watcher);
    const body = await rotate(ctx.port, { session_id: 'nonexistent-sess-zzz' });
    assert.equal(body.ok, false);
    assert.equal(body.error, 'transcript_not_found');
    assert.equal(revisionOf(ctx.watcher), before, 'no frame was produced');
    assert.deepEqual(ctx.store.getProfileSegments('sess-old'), []);
    // The old identity still owns discovery, and the old Source is still the one installed.
    const record = JSON.parse(readFileSync(join(ctx.stateDir, 'sess-old.json'), 'utf8'));
    assert.equal(record.sessionId, 'sess-old');
    assert.equal(record.transcriptPath, ctx.pathOld);
  });
});

// A new session whose Source fails leaves the owner with no session it can serve: the route answers with the same
// JSON the terminal error boundary gives every other route, not Express's page, and the owner-fatal sink takes it.
test('POST /api/rotate: a new session whose read throws answers 500 internal and is owner-fatal', async () => {
  const fatals = [];
  const createSourceDriver = (options) => {
    const real = createClaudeCodeSourceDriver(options);
    if (!options.sourceLocator.endsWith('sess-bad.jsonl')) return real;
    return { ...real, advance: () => { throw new Error('candidate read failed'); } };
  };
  await withOwner(async (ctx) => {
    const pathBad = writeRows(ctx.projRoot, 'sess-bad.jsonl', measuredRows('bad', 2000));
    const origDebug = process.env.SW_DEBUG;
    delete process.env.SW_DEBUG;
    const origError = console.error;
    const lines = [];
    console.error = (...args) => { lines.push(args.map(a => (typeof a === 'string' ? a : inspect(a))).join(' ')); };
    let res;
    try {
      res = await fetch(`http://127.0.0.1:${ctx.port}/api/rotate`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ session_id: 'sess-bad', transcript_path: pathBad }),
      });
    } finally {
      console.error = origError;
      if (origDebug !== undefined) process.env.SW_DEBUG = origDebug;
    }
    assert.equal(res.status, 500);
    assert.deepEqual(await res.json(), { error: 'internal' });
    const hits = lines.filter(line => line.includes('[rotate]'));
    assert.equal(hits.length, 1, `the cause is written without SW_DEBUG; saw ${JSON.stringify(lines)}`);
    assert.match(hits[0], /candidate read failed/);
    assert.match(hits[0], /\n\s+at /, 'the cause carries its stack');
    assert.deepEqual(fatals, ['candidate read failed']);
    assert.equal(ctx.store.getProfileSegments('sess-old').length, 1, 'the old session had been disposed');
    const record = JSON.parse(readFileSync(join(ctx.stateDir, 'sess-old.json'), 'utf8'));
    assert.equal(record.sessionId, 'sess-old');
    assert.equal(record.transcriptPath, ctx.pathOld);
  }, { createSourceDriver, onOwnerFatal: error => fatals.push(error.message) });
});

test('POST /api/rotate: an old session whose segment cannot be archived is let go, no new one is opened, and the switch is owner-fatal', async (t) => {
  const fatals = [];
  t.mock.method(console, 'error', () => {});
  await withOwner(async (ctx) => {
    const pathNew = writeRows(ctx.projRoot, 'sess-new.jsonl', measuredRows('new', 2000));
    assert.notEqual(getLiveLedger('sess-old'), null, 'precondition: the old session holds a ledger');
    const res = await fetch(`http://127.0.0.1:${ctx.port}/api/rotate`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ session_id: 'sess-new', transcript_path: pathNew }),
    });
    assert.equal(res.status, 500);
    assert.deepEqual(fatals, ['archive failed']);
    assert.equal(ctx.binding.state(), 'unobserved', 'the old session holds no entry');
    assert.equal(ctx.binding.current().sessionId, 'sess-old');
    assert.equal(getLiveLedger('sess-old'), null, 'nor a ledger the write-behind retries');
  }, { unarchivable: 'sess-old', onOwnerFatal: error => fatals.push(error.message) });
});

test('POST /api/rotate: a discovery rewrite failure keeps the switch and returns the warning', async () => {
  await withOwner(async (ctx) => {
    const pathNew = writeRows(ctx.projRoot, 'sess-warn.jsonl', measuredRows('warn', 2000));
    // Replace the state directory with a regular FILE, so the rewrite cannot land. A permission bit is not
    // used: this suite may run as a user that bypasses permission checks, and then nothing would fail.
    const { rmSync } = await import('node:fs');
    rmSync(ctx.stateDir, { recursive: true, force: true });
    writeFileSync(ctx.stateDir, 'not a directory');

    const body = await rotate(ctx.port, { session_id: 'sess-warn', transcript_path: pathNew });
    assert.equal(body.ok, true, 'the switch itself succeeded');
    assert.equal(body.warning, 'state_file_write_failed', 'and it returns the existing warning');
    assert.equal(ctx.watcher.getStatus().apiCalls, 1, 'the new session is the one being measured');
  });
});

test('POST /api/rotate: a switch writes no snapshot and the new session still gets its first changed tick', async () => {
  await withOwner(async (ctx) => {
    const pathNew = writeRows(ctx.projRoot, 'sess-snap.jsonl', measuredRows('snap', 2000));
    // A snapshot written immediately before the switch. The switch resets the host throttle, so it cannot
    // suppress the new session's only changed tick.
    const writes = [];
    const realSaveBatch = ctx.store.saveBatch.bind(ctx.store);
    ctx.store.saveBatch = (sessionId, entries, opts) => { writes.push(sessionId); return realSaveBatch(sessionId, entries, opts); };

    const beforeRotationWrites = writes.length;
    const body = await rotate(ctx.port, { session_id: 'sess-snap', transcript_path: pathNew });
    assert.equal(body.ok, true);
    assert.equal(writes.length, beforeRotationWrites, 'the switch itself writes no snapshot');

    // The next changed tick under the new identity DOES write, because the throttle was reset to -Infinity.
    writeFileSync(pathNew, [
      ...measuredRows('snap', 2000),
      ...measuredRows('snap2', 4000).map(row => ({ ...row, parentUuid: row.parentUuid ?? 'r-snap' })),
    ].map(r => JSON.stringify(r) + '\n').join(''));
    pump(ctx.handle);
    assert.ok(writes.includes('sess-snap'), "the new session's first changed tick wrote its snapshot");
  });
});

// The new session's ledger is anchored under it as its first frame lands, so the samples its Source already holds
// do not integrate and the first later call is the first that does.
test('a switch anchors the new session\'s Rate Lamp before its later calls without integrating what its Source held', async (t) => {
  _resetRateLampManagerForTest();
  t.after(() => _resetRateLampManagerForTest());
  await withOwner(async (ctx) => {
    // The new Source ALREADY holds two measured steps at the switch.
    const pathNew = writeRows(ctx.projRoot, 'sess-reanchor.jsonl', [
      ...measuredRows('ra1', 2000),
      ...measuredRows('ra2', 4000).map(row => ({ ...row, parentUuid: row.parentUuid ?? 'r-ra1' })),
    ]);

    const body = await rotate(ctx.port, { session_id: 'sess-reanchor', transcript_path: pathNew });
    assert.equal(body.ok, true);

    // The new session's ledger EXISTS as the switch answers, and it has integrated nothing.
    const ledger = getLiveLedger('sess-reanchor');
    assert.ok(ledger, 'the switch advanced the Rate Lamp under the new session');
    assert.equal(ledger.stateKey, JSON.stringify([0, null, null, null, null, 1]),
      'keyed to the new session\'s own first segment');
    assert.equal(ledger.billProgress, 0, 'the restored samples did not integrate');
    assert.equal(ledger.billCycleCount, 0);
    assert.equal(ledger.walletLapCount, 0, 'and neither clock turned over on the switch');
    // The folded cursor sits at the frame TAIL, which is what skips the history rather than replaying it.
    const tail = ledger.lastAppliedFoldedCallSeq;
    assert.equal(tail, 2, 'and the tail is the end of what the Source held, not zero');

    // Discriminating on its own subject: every call AFTER the reanchored tail integrates its own stamped
    // increment, and the history the Source held contributes none. The later calls carry a large L so each increment is observable.
    const spend = (l) => l.billCycleCount + l.billProgress;
    writeFileSync(pathNew, [
      ...measuredRows('ra1', 2000),
      ...measuredRows('ra2', 4000).map(row => ({ ...row, parentUuid: row.parentUuid ?? 'r-ra1' })),
      ...measuredRows('ra3', 300000).map(row => ({ ...row, parentUuid: row.parentUuid ?? 'r-ra2' })),
    ].map(r => JSON.stringify(r) + '\n').join(''));
    pump(ctx.handle);
    const afterFirst = getLiveLedger('sess-reanchor');
    assert.equal(afterFirst.lastAppliedFoldedCallSeq, tail + 1, 'exactly one new call drained');
    // The increment comes off a fresh read of the same frame the drain consumed, so the pin discriminates the
    // reducer's own arithmetic without restating the pricing formula that stamped it. The spend is rebuilt
    // through the settle loop's unit subtractions, hence a tolerance rather than equality.
    const drained = ctx.watcher.readRateLampFrame(tail).samples;
    assert.equal(drained.length, 1, 'and the frame past the tail holds only that call');
    assert.ok(Math.abs(spend(afterFirst) - drained[0].deltaW) < 1e-9,
      'the first contiguous call after the reanchored tail integrates its own stamped increment, and only it');

    writeFileSync(pathNew, [
      ...measuredRows('ra1', 2000),
      ...measuredRows('ra2', 4000).map(row => ({ ...row, parentUuid: row.parentUuid ?? 'r-ra1' })),
      ...measuredRows('ra3', 300000).map(row => ({ ...row, parentUuid: row.parentUuid ?? 'r-ra2' })),
      ...measuredRows('ra4', 600000).map(row => ({ ...row, parentUuid: row.parentUuid ?? 'r-ra3' })),
    ].map(r => JSON.stringify(r) + '\n').join(''));
    pump(ctx.handle);
    assert.ok(spend(getLiveLedger('sess-reanchor')) > spend(afterFirst),
      'and the next one integrates on top of it');
  });
});

// ── Resource scores across a switch ──────────────────────────────────────────
// A session's scores are kept in the Store under its own id, so a switch away leaves them and a switch back takes them
// again, from the epoch the Source ends in and not from a boundary its history passes on the way.

const SCORED_FILE = '/repo/vendor/a.js';
const SCORED_LINES = ['alpha', 'beta', 'gamma', 'delta'].map((name, index) => `const ${name} = ${index + 1};`);

// A session that reads the file, is compacted, and reads it again: two epochs, the second the one it ends in.
function epochRows(tag) {
  const read = (step) => [
    assistantToolUse({
      uuid: `a${step}-${tag}`, messageId: `m${step}-${tag}`, toolUseId: `t${step}-${tag}`, name: 'Read', input: { file_path: SCORED_FILE },
      timestamp: ts(step), usage: usage({ cacheRead: 20_000 + step * 1_000, output: 5 }),
    }),
    toolResult({ uuid: `r${step}-${tag}`, parentUuid: `a${step}-${tag}`, toolUseId: `t${step}-${tag}`, content: ccReadResultText(SCORED_LINES), timestamp: ts(step) }),
  ];
  const done = (step) => assistantObservation({
    uuid: `a${step}-${tag}`, messageId: `m${step}-${tag}`, blocks: [{ type: 'text', text: 'Done.' }], timestamp: ts(step),
    usage: usage({ cacheRead: 20_000 + step * 1_000, output: 5 }),
  });
  return chain([
    userMessage({ uuid: `u0-${tag}`, text: 'Work on the module.', timestamp: ts(0) }),
    ...read(1), done(2),
    compactSummary({ uuid: `c-${tag}`, timestamp: ts(3) }),
    ...read(4), done(5),
  ]);
}

const scoredTree = () => watchedTree({ [SCORED_FILE]: linesText(SCORED_LINES) }, CC_HOME);
const tierInOwner = (watcher) => watcher.scoreCandidates().find(({ key }) => key === SCORED_FILE)?.tier;
const score = (port, tier) => fetch(`http://127.0.0.1:${port}/api/user-overrides`, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ scores: { [SCORED_FILE]: tier } }),
}).then(r => r.json());

test('POST /api/rotate: a session\'s scores leave with it and come back with it, though its history passes an epoch boundary', async () => {
  await withOwner(async (ctx) => {
    const pathB = writeRows(ctx.projRoot, 'sess-b.jsonl', epochRows('b'));
    assert.equal(ctx.watcher.getStatus().segment, 1, 'precondition: the Source ends in its second epoch');
    assert.equal((await score(ctx.port, 'N')).changed, true);

    assert.equal((await rotate(ctx.port, { session_id: 'sess-b', transcript_path: pathB })).ok, true);
    assert.equal(tierInOwner(ctx.watcher), 'A', 'the session switched to inherits none');
    assert.equal((await score(ctx.port, 'R')).changed, true);

    assert.equal((await rotate(ctx.port, { session_id: 'sess-old', transcript_path: ctx.pathOld })).ok, true);
    assert.equal(tierInOwner(ctx.watcher), 'N', 'the scores of the session switched back to are restored in the first frame');

    assert.equal((await rotate(ctx.port, { session_id: 'sess-b', transcript_path: pathB })).ok, true);
    assert.equal(tierInOwner(ctx.watcher), 'R', 'and those of the session left in between were not deleted');
  }, { rowsOld: epochRows('old'), workingTree: scoredTree().workingTree, persistResourceScores: true });
});

// The price overrides live in the process's Store.
const pricingStore = (t, dir) => {
  initStore(join(dir, 'global.sqlite'));
  t.after(closeStoreGlobal);
};

// A page states the session its reading is of; a write for one no longer bound is refused with nothing written.
test('a write from a page of a session no longer bound answers 409 stale_session and writes nothing', async (t) => {
  await withOwner(async (ctx) => {
    pricingStore(t, ctx.dir);
    const write = async (path, method, body) => {
      const res = await fetch(`http://127.0.0.1:${ctx.port}${path}`, { method, headers: { 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
      return { status: res.status, body: await res.json() };
    };
    const writes = sessionId => [
      ['/api/user-overrides', 'POST', { scores: {}, session_id: sessionId }],
      ['/api/pricing', 'POST', { readPrice: 1, writePrice: 2, session_id: sessionId }],
      [`/api/pricing?session_id=${sessionId}`, 'DELETE'],
    ];
    const priceOf = async () => (await write('/api/pricing', 'GET')).body;
    const refused = async (sessionId) => {
      const before = (await priceOf()).effective;
      for (const args of writes(sessionId)) {
        const { status, body } = await write(...args);
        assert.equal(status, 409, args[0]);
        assert.equal(body.error, 'stale_session', args[0]);
      }
      assert.deepEqual((await priceOf()).effective, before, 'nothing was written');
    };
    const taken = async (sessionId) => {
      for (const args of writes(sessionId)) assert.equal((await write(...args)).status, 200, `${args[0]} ${sessionId}`);
    };

    await refused('sess-next');
    await taken('sess-old');
    const pathNew = writeRows(ctx.projRoot, 'sess-next.jsonl', measuredRows('next', 2000));
    assert.equal((await rotate(ctx.port, { session_id: 'sess-next', transcript_path: pathNew })).ok, true);
    assert.equal((await priceOf()).session_id, 'sess-next', 'the price reading names the session it is of');
    await refused('sess-old');
    await taken('sess-next');
  });
});

// A request that states no session is not checked.
test('a write that states no session is taken', async (t) => {
  await withOwner(async (ctx) => {
    pricingStore(t, ctx.dir);
    const res = await fetch(`http://127.0.0.1:${ctx.port}/api/pricing`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ readPrice: 1, writePrice: 2 }),
    });
    assert.equal(res.status, 200);
    await fetch(`http://127.0.0.1:${ctx.port}/api/pricing`, { method: 'DELETE' });
  });
});
