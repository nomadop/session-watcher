// The DSH host's symbol grammars over a fake Cordis context: the `symbols` port the plugin face injects values files at S for every watcher and loads a grammar when a point of an entry needs it, so a frame that waits for one is applied whole once it is loaded and the entry's later events wait behind it, a grammar that cannot be loaded or a fault of the parser fails the entry that needed it and no other, and a host that injects none values S as R and waits for nothing.
import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { applyHost } from '../dsh/src/host.js';
import { openStore, closeStore } from '../lib/store.js';
import { closeStoreGlobal, getStore } from '../lib/store.js';
import { _resetRateLampManagerForTest, getLiveLedger } from '../lib/rate-lamp-manager.js';
import { prepareSymbolGrammars, symbolPort } from '../lib/symbol-outline.js';
import { reusedCallIdAcrossSteps, FIRST_STEP_END } from './helpers/dsh-events.js';
import { gatedPort } from './helpers/gated-port.js';
import { dshCallLog, readResultText, writeFilesUnder } from './helpers/attribution-fixtures.js';
import { createFakeContext, fakeSession } from './helpers/dsh-fake-context.js';

const SKILLS_DIR = fileURLToPath(new URL('../skills/', import.meta.url));
// The log's model id carries "deepseek", whose `CTP_TABLE` row prices 3.24 ASCII characters to a token.
const ASCII_PER_TOKEN = 3.24;
const FAULT = 'INJECTED_FAULT';

// Two files, each a declaration an outline reads as a symbol; the log reads `src/a.js` at its first call and `src/b.js` at its second, and a point values the files the calls before it read.
const PLAIN = {
  'src/a.js': ['export function a() { return 1; }'],
  'src/b.js': ['export function b() { return 2; }', 'export default b;'],
};
// A file whose function is its fifth line, under four comment lines no symbol holds.
const HEADED = { ...PLAIN, 'src/a.js': [...Array.from({ length: 4 }, () => `// ${'c'.repeat(97)}`), 'export function a() { return 1; }'] };
// A file whose rows are too many for the R budget: R clips them, so its estimate is under the rows held, and S with no port is that R.
const LONG = { ...PLAIN, 'src/a.js': Array.from({ length: 60 }, (_, index) => `export const row${index + 1} = '${'x'.repeat(30)}';`) };
const FAULTY = { ...PLAIN, 'src/a.js': [`export function a() { return 1; } // ${FAULT}`] };

let dir;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sw-dsh-grammars-'));
  _resetRateLampManagerForTest();
});
afterEach(() => {
  _resetRateLampManagerForTest();
  closeStoreGlobal();
  rmSync(dir, { recursive: true, force: true });
});

const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} is not ${expected}`);
const settled = () => new Promise(resolve => setImmediate(resolve));
const emitLog = (ctx, session, events) => { for (const event of events) ctx.emit('session/event', session, event); };

function captureStderr(t) {
  const lines = [];
  const realError = console.error;
  console.error = (...args) => { lines.push(args.map(String).join(' ')); };
  t.after(() => { console.error = realError; });
  return lines;
}

// A session whose directory holds `files`, and the log it reads them with.
function sessionOver(id, files) {
  const cwd = join(dir, id);
  writeFilesUnder(cwd, files);
  return fakeSession({ id, cwd });
}

// The host over a fake context whose `readSession` answers each session's snapshot from `snapshots` (empty unless given), with the `symbols` port the plugin face would inject.
function mountHost({ sessions, snapshots = {}, symbols, hold = null }) {
  const ctx = createFakeContext({
    sessions,
    readSession: async (id) => {
      await hold;
      return { session: {}, inheritedEventCount: 0, events: snapshots[id] ?? [] };
    },
  });
  const { table } = applyHost(ctx, {
    defineTool: definition => definition, storePath: join(dir, 'store.sqlite'), turnNotesRoot: join(dir, 'turn-notes'), skillsDir: SKILLS_DIR, symbols,
  });
  return { ctx, table };
}

// A real symbol port whose `extract` throws for a text that carries the marker: the grammars are loaded and the parser is the real one, its fault is injected.
const faultingPort = {
  supports: ext => symbolPort.supports(ext),
  extract(code, ext) {
    if (code.includes(FAULT)) throw new Error('injected symbol extraction fault');
    return symbolPort.extract(code, ext);
  },
};

// The baseline the entry's second point states under `tier` for the file `src/a.js` the first call read.
function baselineUnder(table, id, tier) {
  const { watcher } = table.get(id);
  const key = watcher.scoreCandidates().find(({ key: candidate }) => candidate.endsWith('src/a.js')).key;
  watcher.applyScores({ [key]: tier });
  return watcher.getHistory()[1].bDefault;
}

test('a host with no symbols injected is live after it reads a supported file and values S as R, and the port beside it values S apart', async () => {
  await prepareSymbolGrammars();
  const bare = sessionOver('s-bare', LONG);
  const ported = sessionOver('s-ported', HEADED);
  const bareHost = mountHost({ sessions: [bare], snapshots: { 's-bare': reusedCallIdAcrossSteps({ files: LONG }) } });
  await settled();
  assert.equal(bareHost.table.get('s-bare').state, 'live');
  const atR = baselineUnder(bareHost.table, 's-bare', 'R');
  assert.equal(baselineUnder(bareHost.table, 's-bare', 'S'), atR, 'with no port S is R');
  // The rows held are the 60 rows of the call's result; R's clip of them is under that, and A, with its header over every row, is over it.
  const bareStock = bareHost.table.get('s-bare').watcher.getHistory()[0].bDefault;
  const bareHeld = LONG['src/a.js'].map((line, index) => `${index + 1}: ${line}`).join('').length / ASCII_PER_TOKEN;
  assert.ok(atR < bareStock + bareHeld, 'R is clipped under the rows held');
  assert.ok(Math.abs(baselineUnder(bareHost.table, 's-bare', 'A') - (bareStock + bareHeld)) < 1e-9, 'A counts the rows held');
  bareHost.ctx.dispose();
  _resetRateLampManagerForTest();
  closeStoreGlobal();

  const portedHost = mountHost({
    sessions: [ported], snapshots: { 's-ported': reusedCallIdAcrossSteps({ files: HEADED }) }, symbols: symbolPort,
  });
  await settled();
  assert.equal(portedHost.table.get('s-ported').state, 'live');
  // The first call reads `src/a.js`, five lines of which the function is the fifth: R is the header and the five rows, S the
  // header, the name line and the row of the function, as the four lines above it are in no symbol. A file counts the
  // smaller of its estimate and the rows it holds, the rows being 448 characters: 4 * (3 + 100) + (3 + 33).
  const path = join(dir, 's-ported', 'src', 'a.js');
  const rows = HEADED['src/a.js'].map((line, index) => `${index + 1}: ${line}`);
  const R = [`${path} (total lines: 5)`, ...rows].join('\n');
  const S = `${path} (total lines: 5)\na (lines 5–5)\n${rows[4]}`;
  const held = rows.join('');
  assert.equal(held.length, 448);
  assert.ok(S.length < held.length && held.length < R.length, 'the estimate of S is below the rows held and that of R above them');
  const stock = portedHost.table.get('s-ported').watcher.getHistory()[0].bDefault;
  near(baselineUnder(portedHost.table, 's-ported', 'R'), stock + held.length / ASCII_PER_TOKEN);
  near(baselineUnder(portedHost.table, 's-ported', 'S'), stock + S.length / ASCII_PER_TOKEN);
  portedHost.ctx.dispose();
});

// The first log up to the `step/start` of its second step, which the entry installs as its snapshot, and the events the entry is fed after it: the assistant message that states the first point to hold `src/a.js`, then the rest of the log.
const SNAPSHOT_END = 8;

test('a frame whose point needs a grammar that is not loaded is applied whole once it is loaded, the events after it wait behind it, and a reader sees the entry as it stood until then', async () => {
  const port = gatedPort();
  const session = sessionOver('s-gated', HEADED);
  const log = reusedCallIdAcrossSteps({ files: HEADED });
  const { ctx, table } = mountHost({ sessions: [session], snapshots: { 's-gated': log.slice(0, SNAPSHOT_END) }, symbols: port });
  await settled();
  assert.equal(table.get('s-gated').state, 'live', 'the install needs no grammar: no file is held by its first point');
  const { watcher } = table.get('s-gated');
  const changes = [];
  table.onChange(sessionId => changes.push(sessionId));
  const stood = () => ({
    points: watcher.getHistory().length, calls: table.epochProgress('s-gated').calls, files: [...table.heldScratch('s-gated').keys()],
    ledger: JSON.stringify(getLiveLedger('s-gated')),
  });
  const was = stood();
  assert.equal(was.points, 1);
  assert.equal(was.files.length, 1);

  emitLog(ctx, session, log.slice(SNAPSHOT_END, SNAPSHOT_END + 1));
  emitLog(ctx, session, log.slice(SNAPSHOT_END + 1));
  await settled();
  assert.ok(port.asked.includes('.js'));
  assert.deepEqual(stood(), was, 'nothing of the waiting frame nor of the events behind it is in sight');
  assert.deepEqual(changes, [], 'nothing is announced');
  assert.equal(table.get('s-gated').state, 'live');

  port.release();
  await settled();
  const path = join(dir, 's-gated', 'src', 'a.js');
  const stock = watcher.getHistory()[0].bDefault;
  assert.deepEqual({ points: watcher.getHistory().length, calls: table.epochProgress('s-gated').calls, files: table.heldScratch('s-gated').size }, { points: 2, calls: 2, files: 2 }, 'the point and the result behind it landed');
  assert.ok(changes.length >= 2 && changes.every(id => id === 's-gated'), 'each applied frame is announced when it lands');
  const rows = HEADED['src/a.js'].map((line, index) => `${index + 1}: ${line}`);
  const S = `${path} (total lines: 5)\na (lines 5–5)\n${rows[4]}`;
  near(baselineUnder(table, 's-gated', 'S'), stock + S.length / ASCII_PER_TOKEN);
  assert.notEqual(baselineUnder(table, 's-gated', 'S'), baselineUnder(table, 's-gated', 'R'));
  ctx.dispose();
});

test('a session that reads no file of a format with a grammar waits for none, whatever the port holds back', async () => {
  const port = gatedPort();
  const cwd = join(dir, 's-notes');
  writeFilesUnder(cwd, { 'notes.md': ['# Notes', '', 'Some text.'], 'plain.txt': ['plain'] });
  const session = fakeSession({ id: 's-notes', cwd });
  const read = name => ({ name: 'read', args: { file_path: name }, text: readResultText(join(cwd, name), name === 'notes.md' ? ['# Notes', '', 'Some text.'] : ['plain']) });
  const { ctx, table } = mountHost({ sessions: [session], snapshots: { 's-notes': dshCallLog([read('notes.md'), read('plain.txt')]).events }, symbols: port });
  await settled();
  assert.equal(table.get('s-notes').state, 'live');
  assert.equal(table.get('s-notes').watcher.getHistory().length, 3);
  assert.deepEqual(port.asked.filter(ext => ext !== '.md'), [], 'no grammar was asked for');
  ctx.dispose();
});

test('a grammar that cannot be loaded fails the entry that needed it as frame_application_failed with the cause, applies nothing of the frame, and another entry goes on', async (t) => {
  const lines = captureStderr(t);
  const port = gatedPort();
  const session = sessionOver('s-failing', HEADED);
  const other = sessionOver('s-other', PLAIN);
  const log = reusedCallIdAcrossSteps({ files: HEADED });
  const otherLog = reusedCallIdAcrossSteps({ files: PLAIN });
  const { ctx, table } = mountHost({
    sessions: [session, other],
    snapshots: { 's-failing': log.slice(0, SNAPSHOT_END), 's-other': otherLog.slice(0, SNAPSHOT_END) },
    symbols: port,
  });
  await settled();
  const cause = 'symbol grammars not loaded: tree-sitter-javascript.wasm';
  emitLog(ctx, session, log.slice(SNAPSHOT_END));
  const failing = table.get('s-failing');
  assert.equal(failing.state, 'live');
  const pending = failing.watcher;
  port.fail(new Error(cause));
  await settled();
  assert.deepEqual(table.get('s-failing'), { state: 'failed', diagnostic: { scope: 'dsh-host', code: 'frame_application_failed', message: cause } });
  assert.ok(lines.includes(`s-failing [dsh-host] frame_application_failed: ${cause}`));
  assert.equal(pending.getHistory().length, 1, 'no point of the failed frame was applied');
  assert.equal(table.heldScratch('s-failing'), null);
  assert.equal(table.get('s-other').state, 'live');
  ctx.dispose();
});

test('a disposal during the wait archives the entry after the frame it waited for, and a plugin unload during it writes nothing to the closed store', async (t) => {
  const lines = captureStderr(t);
  const port = gatedPort();
  const session = sessionOver('s-disposed', HEADED);
  const log = reusedCallIdAcrossSteps({ files: HEADED });
  const { ctx, table } = mountHost({ sessions: [session], snapshots: { 's-disposed': log.slice(0, SNAPSHOT_END) }, symbols: port });
  await settled();
  emitLog(ctx, session, log.slice(SNAPSHOT_END, SNAPSHOT_END + 3));
  ctx.emit('session/disposed', session);
  await settled();
  assert.equal(table.get('s-disposed').state, 'live', 'the disposal waits behind the frame');
  assert.deepEqual(getStore().getProfileSegments('s-disposed'), []);
  port.release();
  await settled();
  assert.deepEqual(table.get('s-disposed'), { state: 'unobserved' });
  assert.equal(getStore().getProfileSegments('s-disposed').length, 1, 'the segment is archived once');

  const waitingPort = gatedPort();
  const second = sessionOver('s-unloaded', HEADED);
  const unloaded = mountHost({ sessions: [second], snapshots: { 's-unloaded': log.slice(0, SNAPSHOT_END) }, symbols: waitingPort });
  await settled();
  emitLog(unloaded.ctx, second, log.slice(SNAPSHOT_END, SNAPSHOT_END + 1));
  unloaded.ctx.dispose();
  closeStoreGlobal();
  waitingPort.release();
  await settled();
  assert.deepEqual(lines, [], 'the frame that waited for a grammar is dropped, and nothing reports a write to the closed store');
});

test('a parser fault while the snapshot installs fails that entry as frame_application_failed, rejects its pending waitLive, and another entry of the host goes on', async (t) => {
  const lines = captureStderr(t);
  await prepareSymbolGrammars();
  const broken = sessionOver('s-broken', FAULTY);
  const other = sessionOver('s-other', PLAIN);
  const brokenLog = reusedCallIdAcrossSteps({ files: FAULTY });
  const log = reusedCallIdAcrossSteps({ files: PLAIN });
  const { ctx, table } = mountHost({
    sessions: [broken, other], snapshots: { 's-broken': brokenLog, 's-other': log }, symbols: faultingPort,
  });
  const waiting = assert.rejects(table.waitLive('s-broken', new AbortController().signal), { message: 'injected symbol extraction fault' });
  await waiting;
  await settled();
  assert.deepEqual(table.get('s-broken'), { state: 'failed', diagnostic: { scope: 'dsh-host', code: 'frame_application_failed', message: 'injected symbol extraction fault' } });
  assert.ok(lines.includes('s-broken [dsh-host] frame_application_failed: injected symbol extraction fault'));
  assert.equal(table.get('s-other').state, 'live');
  assert.equal(table.get('s-other').watcher.getHistory().length, 2, 'the other entry measured its whole snapshot');
  ctx.dispose();
});

test('a parser fault on a frame after the install fails that entry as frame_application_failed, rejects a new waitLive, and another entry of the host goes on', async (t) => {
  const lines = captureStderr(t);
  await prepareSymbolGrammars();
  const broken = sessionOver('s-broken', FAULTY);
  const other = sessionOver('s-other', PLAIN);
  const brokenLog = reusedCallIdAcrossSteps({ files: FAULTY });
  const log = reusedCallIdAcrossSteps({ files: PLAIN });
  const { ctx, table } = mountHost({
    sessions: [broken, other], snapshots: { 's-broken': brokenLog.slice(0, FIRST_STEP_END + 1), 's-other': log.slice(0, FIRST_STEP_END + 1) },
    symbols: faultingPort,
  });
  await settled();
  assert.deepEqual([table.get('s-broken').state, table.get('s-other').state], ['live', 'live'], 'the first call values no file, so the install passes');
  assert.equal((await table.waitLive('s-broken', new AbortController().signal)).state, 'live');

  emitLog(ctx, broken, brokenLog.slice(FIRST_STEP_END + 1));
  emitLog(ctx, other, log.slice(FIRST_STEP_END + 1));
  assert.deepEqual(table.get('s-broken'), { state: 'failed', diagnostic: { scope: 'dsh-host', code: 'frame_application_failed', message: 'injected symbol extraction fault' } });
  assert.ok(lines.includes('s-broken [dsh-host] frame_application_failed: injected symbol extraction fault'));
  await assert.rejects(table.waitLive('s-broken', new AbortController().signal), { message: 'injected symbol extraction fault' });
  assert.equal(table.get('s-other').state, 'live');
  assert.equal(table.get('s-other').watcher.getHistory().length, 2, 'the other entry went on to its second call');
  ctx.dispose();
});

test('a disposal queued behind a waiting frame is carried out when the plugin unloads, from what had landed, and the frame released afterwards writes nothing', async (t) => {
  const lines = captureStderr(t);
  const port = gatedPort();
  const session = sessionOver('s-queued', HEADED);
  const log = reusedCallIdAcrossSteps({ files: HEADED });
  const { ctx, table } = mountHost({ sessions: [session], snapshots: { 's-queued': log.slice(0, SNAPSHOT_END) }, symbols: port });
  await settled();
  emitLog(ctx, session, log.slice(SNAPSHOT_END, SNAPSHOT_END + 3));
  ctx.emit('session/disposed', session);
  assert.equal(table.get('s-queued').state, 'live', 'the disposal waits behind the frame');

  ctx.dispose();
  port.release();
  await settled();
  assert.deepEqual(table.get('s-queued'), { state: 'unobserved' });
  const store = openStore(join(dir, 'store.sqlite'));
  try {
    assert.equal(store.getProfileSegments('s-queued').length, 1, 'the segment is archived once, at the unload, from the frames that had landed');
  } finally { closeStore(store); }
  assert.deepEqual(lines, [], 'nothing is written or reported after the store closed');
});

test('an entry still reading its snapshot when the plugin unloads is dropped, and the snapshot arriving afterwards installs and writes nothing', async (t) => {
  const lines = captureStderr(t);
  let arrive;
  const hold = new Promise((resolve) => { arrive = resolve; });
  const session = sessionOver('s-reading', PLAIN);
  const { ctx, table } = mountHost({ sessions: [session], snapshots: { 's-reading': reusedCallIdAcrossSteps({ files: PLAIN }) }, hold });
  await settled();
  assert.equal(table.get('s-reading').state, 'bootstrapping');

  ctx.dispose();
  arrive();
  await settled();
  assert.deepEqual(table.get('s-reading'), { state: 'unobserved' });
  assert.deepEqual(lines, []);
});
