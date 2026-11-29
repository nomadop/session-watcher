// The Claude Code owner's symbol grammars over its own host (`createServer`) and the real Claude Code composition: the owner loads a grammar when a point of its Source needs one, and a frame that waits for it is applied whole once it is loaded, with nothing of the frame in sight before. The first frame lands before anything is published, a tick that finds a frame waiting is dropped, not queued, a rotation takes its place behind the frame, and an owner that has stopped applies nothing.
import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { _setServerTestClock } from '../server.js';
import { composeForTranscript } from './helpers/server-boot.js';
import { gatedPort } from './helpers/gated-port.js';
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

test('the first frame that holds a file of a grammar not loaded lands before the owner publishes anything, and its point reads S and R apart', async (t) => {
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
  const atS = baselineAt(watcher, box.file, 'S');
  assert.ok(Math.abs(atR - (FIRST_STOCK + counts.R)) < 1e-6, `R: ${atR}`);
  assert.ok(Math.abs(atS - (FIRST_STOCK + counts.S)) < 1e-6, `S: ${atS}`);
  assert.notEqual(atS, atR);
});

test('a grammar that cannot be loaded for the first frame rejects `started` with the cause and applies nothing', async (t) => {
  const box = sandbox(t, 'sid-start-failed');
  writeFileSync(box.transcriptPath, box.call + box.result + box.point);
  const port = gatedPort();
  const { handle, watcher } = boot(t, box, 'sid-start-failed', { symbols: port });
  const cause = new Error('symbol grammars not loaded: tree-sitter-javascript.wasm');
  port.fail(cause);
  await assert.rejects(handle.started, { message: cause.message });
  assert.deepEqual(watcher.getHistory(), []);
  assert.deepEqual(handle.publishedDiscoveryPaths(), []);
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

test('a rotation requested while a frame waits for a grammar is applied behind that frame', async (t) => {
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
  const rotation = handle.doRotation('sid-next', newPath);
  assert.ok(rotation instanceof Promise, 'the rotation takes its place behind the frame');
  assert.equal(handle.currentSessionId(), 'sid-rotate');

  port.release();
  assert.deepEqual(await rotation, { ok: true, old_session_id: 'sid-rotate', new_session_id: 'sid-next', url: null });
  assert.equal(handle.currentSessionId(), 'sid-next');
  assert.equal(store.getProfileSegments('sid-rotate').length, 1, 'the old session\'s segment was archived by the rotation');
  const held = store._db.prepare('SELECT path FROM profile_paths WHERE session_id = ?').all('sid-rotate').map(row => row.path);
  assert.deepEqual(held, [box.file], 'and it holds the file of the frame that landed ahead of the rotation');
});

test('a grammar that cannot be loaded for a live frame is owner-fatal once, and an owner that has stopped applies nothing of a frame that waited', async (t) => {
  const box = sandbox(t, 'sid-fatal');
  writeFileSync(box.transcriptPath, box.call);
  const fatals = [];
  const port = gatedPort();
  const { handle, watcher } = boot(t, box, 'sid-fatal', { symbols: port, pollIntervalMs: 10, onOwnerFatal: error => fatals.push(error.message) });
  await handle.started;
  appendFileSync(box.transcriptPath, box.result + box.point);
  port.fail(new Error('symbol grammars not loaded: tree-sitter-javascript.wasm'));
  _setServerTestClock(performance.now() + 1e9);
  handle.startPolling();
  while (fatals.length === 0) await settled();
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.deepEqual(fatals, ['symbol grammars not loaded: tree-sitter-javascript.wasm'], 'the owner is told once');
  assert.equal(watcher.getHistory().length, 1);

  const box2 = sandbox(t, 'sid-stopped');
  writeFileSync(box2.transcriptPath, box2.call);
  const second = gatedPort();
  const stopped = boot(t, box2, 'sid-stopped', { symbols: second });
  await stopped.handle.started;
  appendFileSync(box2.transcriptPath, box2.result + box2.point);
  const dropped = stopped.pump();
  stopped.handle.stopTimers();
  second.release();
  await dropped;
  assert.equal(stopped.watcher.getHistory().length, 1, 'the frame is not applied after the owner stopped');
  assert.equal(stopped.store.recallAttribution('sid-stopped', 't1'), null);
});
