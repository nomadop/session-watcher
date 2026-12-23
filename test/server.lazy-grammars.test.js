// The Claude Code owner's symbol grammars over its own host (`createServer`) and the real Claude Code composition: the owner loads a grammar when a point of its Source needs one, and a frame that waits for it is applied whole once it is loaded, with nothing of the frame in sight before. The first frame lands before anything is published, a tick that finds a frame waiting is dropped, not queued, a switch of session takes its place behind the frame and behind the switch before it, a grammar that cannot be loaded leaves the frame applied, the file valued as one with no tree and the owner going on, and an owner that has stopped applies nothing.
import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

import { composeForTranscript } from './helpers/server-boot.js';
import { gatedPort } from './helpers/gated-port.js';
import { until } from './helpers/owner-pipe.js';
import { CLAUDE_ASCII_PER_TOKEN, claudeCodeGrammarSource, FIRST_STOCK, grammarCounts } from './helpers/grammar-fixture.js';

const settled = () => new Promise(resolve => setImmediate(resolve));

// A project holding the one file and the Source whose first row is the call that reads it, whose result and the point that holds it come after.
function sandbox(t, id) {
  const dir = mkdtempSync(join(tmpdir(), 'sw-lazy-cc-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { project, file, source } = claudeCodeGrammarSource(dir);
  const projectsRoot = join(dir, 'projects');
  mkdirSync(projectsRoot, { recursive: true });
  const transcriptPath = join(projectsRoot, `${id}.jsonl`);
  const [call, result, point] = source.split('\n').filter(Boolean).map(line => `${line}\n`);
  return { dir, project, file, projectsRoot, transcriptPath, call, result, point };
}

function boot(t, box, id, { symbols, ...rest }) {
  const composed = composeForTranscript({ transcriptPath: box.transcriptPath, sessionId: id, projectsRoot: box.projectsRoot, projectRoot: box.project, symbols, ...rest });
  t.after(async () => { await composed.teardown(); });
  return composed;
}

// What the file counts at `tier` in the point that holds it, whatever the point's other stock.
function baselineAt(watcher, file, tier) {
  watcher.applyScores({ [file]: tier });
  return watcher.getHistory()[1].bDefault;
}

test('the first frame that holds a file of a grammar not loaded lands before the owner publishes anything, and its point reads R by the tree', async (t) => {
  const box = sandbox(t, 'sid-start');
  writeFileSync(box.transcriptPath, box.call + box.result + box.point);
  const port = gatedPort();
  const { handle, watcher } = boot(t, box, 'sid-start', { symbols: port });
  assert.ok(handle.started instanceof Promise);
  await settled();
  assert.deepEqual(watcher.getHistory(), [], 'no point is served while the frame waits');
  assert.deepEqual(handle.publishedDiscoveryPaths(), []);

  port.release();
  await handle.started;
  assert.equal(watcher.getHistory().length, 2, 'the whole Source landed');
  const counts = grammarCounts(box.file, CLAUDE_ASCII_PER_TOKEN, '\t');
  const atR = baselineAt(watcher, box.file, 'R');
  assert.ok(Math.abs(atR - (FIRST_STOCK + counts.treeR)) < 1e-6, `R: ${atR}`);
  assert.ok(Math.abs(baselineAt(watcher, box.file, 'A') - (FIRST_STOCK + counts.A)) < 1e-6, 'A');
});

test('a grammar that cannot be loaded for the first frame resolves `started` with the frame applied, values the file as one with no tree and reports the load and the tree', async (t) => {
  const box = sandbox(t, 'sid-start-failed');
  writeFileSync(box.transcriptPath, box.call + box.result + box.point);
  const port = gatedPort();
  const reported = [];
  const fatals = [];
  const { handle, watcher } = boot(t, box, 'sid-start-failed', { symbols: port, onDiagnostic: entry => reported.push(entry), onOwnerFatal: error => fatals.push(error.message) });
  const cause = 'symbol grammars not loaded: tree-sitter-javascript.wasm';
  port.fail(new Error(cause));
  await handle.started;
  assert.deepEqual(fatals, []);
  assert.equal(watcher.getHistory().length, 2, 'the whole Source landed');
  assert.deepEqual(reported, [
    { scope: 'file-valuation', code: 'grammar_load_failed', message: `.js: ${cause}` },
    { scope: 'file-valuation', code: 'tree_unavailable', message: `${box.file}: symbol grammar for .js is not loaded` },
  ]);
  const counts = grammarCounts(box.file, CLAUDE_ASCII_PER_TOKEN, '\t');
  const atR = baselineAt(watcher, box.file, 'R');
  assert.ok(Math.abs(atR - (FIRST_STOCK + counts.truncatedR)) < 1e-6, `R is the head of the lines: ${atR}`);
});

test('a live frame that waits for a grammar is applied whole when it is loaded, and the tick behind it is dropped, its rows read by the next one', async (t) => {
  const box = sandbox(t, 'sid-live');
  writeFileSync(box.transcriptPath, box.call);
  const port = gatedPort();
  const { handle, watcher, store, pump } = boot(t, box, 'sid-live', { symbols: port });
  await handle.started;
  assert.equal(watcher.getHistory().length, 1, 'the first call holds no file, so it needed no grammar');

  appendFileSync(box.transcriptPath, box.result + box.point);
  const waiting = pump();
  assert.ok(waiting instanceof Promise, 'the frame of the result and the point that holds the file waits');
  const stood = () => ({ points: watcher.getHistory().length, record: store.recallAttribution('sid-live', 't1'), paths: watcher.getBucketData().paths.length });
  assert.deepEqual(stood(), { points: 1, record: null, paths: 0 }, 'nothing of the frame is in sight, its attribution record included');

  const later = `${JSON.stringify({ ...JSON.parse(box.point), uuid: 'a3', parentUuid: 'a2', message: { ...JSON.parse(box.point).message, id: 'm3' } })}\n`;
  appendFileSync(box.transcriptPath, later);
  assert.equal(pump(), undefined, 'a tick that finds the frame waiting is dropped');
  assert.equal(handle.runPollTick(), undefined);
  assert.equal(watcher.getHistory().length, 1);

  port.release();
  await waiting;
  assert.equal(watcher.getHistory().length, 2, 'the frame landed whole, the later rows not yet read');
  assert.notEqual(store.recallAttribution('sid-live', 't1'), null, 'its record is kept as it lands');
  assert.equal(pump(), undefined, 'the file is held now, so the next frame needs nothing');
  assert.equal(watcher.getHistory().length, 3, 'the rows the dropped tick left are read by the next one');
});

test('a switch asked for while a frame waits for a grammar runs behind that frame', async (t) => {
  const box = sandbox(t, 'sid-rotate');
  writeFileSync(box.transcriptPath, box.call);
  const port = gatedPort();
  const { handle, store, pump } = boot(t, box, 'sid-rotate', { symbols: port });
  await handle.started;
  appendFileSync(box.transcriptPath, box.result + box.point);
  const waiting = pump();
  assert.ok(waiting instanceof Promise);

  const newPath = join(box.projectsRoot, 'sid-next.jsonl');
  writeFileSync(newPath, box.call);
  const switching = handle.rebind('sid-next', newPath);
  await settled();
  assert.equal(handle.currentSessionId(), 'sid-rotate', 'the old session is bound until the frame has landed');

  port.release();
  assert.deepEqual(await switching, { ok: true, old_session_id: 'sid-rotate', new_session_id: 'sid-next', url: null });
  assert.equal(handle.currentSessionId(), 'sid-next');
  assert.equal(store.getProfileSegments('sid-rotate').length, 1, 'the old session\'s segment was archived by the switch');
  const held = store._db.prepare('SELECT path FROM profile_paths WHERE session_id = ?').all('sid-rotate').map(row => row.path);
  assert.deepEqual(held, [box.file], 'and it holds the file of the frame that landed ahead of the switch');
});

test('a switch asked for while another still disposes of the old session runs after it, and moves on from the session that one bound', async (t) => {
  const box = sandbox(t, 'sid-a');
  writeFileSync(box.transcriptPath, box.call);
  const port = gatedPort();
  const { handle, binding, store, pump } = boot(t, box, 'sid-a', { symbols: port });
  await handle.started;
  await new Promise(resolve => handle.server.listen(0, '127.0.0.1', resolve));
  let received = 0;
  handle.server.on('request', () => { received += 1; });
  const rotate = async (id) => {
    const path = join(box.projectsRoot, `${id}.jsonl`);
    writeFileSync(path, box.call);
    const res = await fetch(`http://127.0.0.1:${handle.server.address().port}/api/rotate`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ session_id: id, transcript_path: path }),
    });
    const { url: _url, ...body } = await res.json();
    return body;
  };
  appendFileSync(box.transcriptPath, box.result + box.point);
  assert.ok(pump() instanceof Promise, 'precondition: a frame of the bound session waits for its grammar');

  const first = rotate('sid-b');
  await until(() => received === 1, 'the first switch');
  const second = rotate('sid-c');
  await until(() => received === 2, 'the second switch');
  await sleep(50);
  assert.equal(binding.current().sessionId, 'sid-a', 'precondition: the first switch still waits for the frame');

  port.release();
  assert.deepEqual(await first, { ok: true, old_session_id: 'sid-a', new_session_id: 'sid-b' });
  assert.deepEqual(await second, { ok: true, old_session_id: 'sid-b', new_session_id: 'sid-c' });
  assert.equal(binding.current().sessionId, 'sid-c');
  assert.deepEqual(['sid-a', 'sid-b', 'sid-c'].map(id => store.getProfileSegments(id).length), [1, 1, 0], 'both sessions left were disposed of, and only the last stays');
});

test('a grammar that cannot be loaded for a live frame is no owner fatal: the frame is applied, the file valued as one with no tree and the load reported, and a session disposed with the owner takes nothing of a frame that waited', async (t) => {
  const box = sandbox(t, 'sid-unloadable');
  writeFileSync(box.transcriptPath, box.call);
  const fatals = [];
  const reported = [];
  const port = gatedPort();
  const { handle, watcher, pump } = boot(t, box, 'sid-unloadable', { symbols: port, onOwnerFatal: error => fatals.push(error.message), onDiagnostic: entry => reported.push(entry) });
  await handle.started;
  appendFileSync(box.transcriptPath, box.result + box.point);
  const waiting = pump();
  assert.ok(waiting instanceof Promise);
  const cause = 'symbol grammars not loaded: tree-sitter-javascript.wasm';
  port.fail(new Error(cause));
  await waiting;
  assert.deepEqual(fatals, []);
  assert.equal(watcher.getHistory().length, 2, 'the frame landed');
  assert.deepEqual(reported.map(({ code }) => code), ['grammar_load_failed', 'tree_unavailable']);
  assert.ok(Math.abs(baselineAt(watcher, box.file, 'R') - (FIRST_STOCK + grammarCounts(box.file, CLAUDE_ASCII_PER_TOKEN, '\t').truncatedR)) < 1e-6, 'R is the head of the lines');
  const later = `${JSON.stringify({ ...JSON.parse(box.point), uuid: 'a3', parentUuid: 'a2', message: { ...JSON.parse(box.point).message, id: 'm3' } })}\n`;
  appendFileSync(box.transcriptPath, later);
  await pump();
  assert.equal(watcher.getHistory().length, 3, 'polling goes on');

  const box2 = sandbox(t, 'sid-stopped');
  writeFileSync(box2.transcriptPath, box2.call);
  const second = gatedPort();
  const stopped = boot(t, box2, 'sid-stopped', { symbols: second });
  await stopped.handle.started;
  const stoppedWatcher = stopped.watcher;
  appendFileSync(box2.transcriptPath, box2.result + box2.point);
  const dropped = stopped.pump();
  stopped.handle.stopTimers();
  stopped.binding.disposeAll();
  second.release();
  await dropped;
  assert.equal(stoppedWatcher.getHistory().length, 1, 'the frame is not applied once the session is disposed');
  assert.equal(stopped.store.recallAttribution('sid-stopped', 't1'), null);
});
