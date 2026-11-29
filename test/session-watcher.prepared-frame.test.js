// A frame prepared apart from its commit (`prepareHarnessFrame` of `SessionWatcher`), over the DSH composition and its real Projection, Engine and symbol parser: a frame whose point needs a grammar that is not loaded waits for it with nothing of the frame in sight, and a frame that needs none commits at once to what `applyHarnessFrame` would have made of it.
// The expected values are the twin's, a watcher that applied the same frames at once over a loaded grammar, and the text of the file written out here.
import test from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { composeWatcher } from '../dsh/src/composition.js';
import { createDshSourceDriver } from '../lib/harness/dsh/source-driver.js';
import { openStore, closeStore } from '../lib/store.js';
import { prepareSymbolGrammars, symbolPort } from '../lib/symbol-outline.js';
import { dshCallLog, editableTree, readResultText, toolUseIdOf } from './helpers/attribution-fixtures.js';
import { gatedPort } from './helpers/gated-port.js';
import { compactCheckpoint, sessionLog, turnEnd, turnStart, userMessage } from './helpers/dsh-events.js';

const SESSION = 's-prepared';
// The log's model id carries "deepseek", whose `CTP_TABLE` row prices 3.24 ASCII characters to a token.
const ASCII_PER_TOKEN = 3.24;
const A = '/repo/src/a.js';
const B = '/repo/src/b.js';
// A file whose function is its fifth line, under four comment lines no symbol holds.
const A_LINES = [...Array.from({ length: 4 }, () => `// ${'c'.repeat(97)}`), 'export function a() { return 1; }'];
const B_LINES = ['export function b() { return 2; }'];
const NOTES = ['# Notes', '', 'Some text.'];
const FILES = { [A]: `${A_LINES.join('\n')}\n`, [B]: `${B_LINES.join('\n')}\n`, '/repo/notes.md': `${NOTES.join('\n')}\n`, '/repo/plain.txt': 'plain\n' };
const readOf = (path, lines) => ({ name: 'read', args: { file_path: path.replace('/repo/', '') }, text: readResultText(path, lines) });

// The store the watcher archives to and keeps its Attribution Records in, noting each record it is asked to keep.
function spiedStore() {
  const store = openStore(':memory:');
  const remembered = [];
  const archived = [];
  const spy = new Proxy(store, {
    get(target, property) {
      if (property === 'rememberAttribution') return (...args) => { remembered.push(args[1]); return target.rememberAttribution(...args); };
      if (property === 'archiveSegmentProfile') return (...args) => { archived.push(['profile', args[1], args[2].model, args[3]]); return target.archiveSegmentProfile(...args); };
      if (property === 'archiveSegmentTelemetry') return (...args) => { archived.push(['telemetry', args[1], args[2]]); return target.archiveSegmentTelemetry(...args); };
      const member = target[property];
      return typeof member === 'function' ? member.bind(target) : member;
    },
  });
  return { store, spy, remembered, archived };
}

function composed(t, { symbols }) {
  const { store, spy, remembered, archived } = spiedStore();
  t.after(() => closeStore(store));
  const tree = editableTree(FILES);
  const composition = composeWatcher({
    sessionId: SESSION, cwd: '/repo', store: spy, turnNotesRoot: join(tmpdir(), 'sw-prepared-notes'),
    readSession: async () => ({ events: [] }), cacheTtl: () => null, workingTree: tree.workingTree, symbols,
  });
  return { ...composition, tree, remembered, archived };
}

// The frames the driver makes of `events` fed one by one to a session that began empty, in order.
function liveFrames(events) {
  const driver = createDshSourceDriver({ sessionId: SESSION, onDiagnostics: () => {} });
  const frames = [driver.install([])];
  driver.drain();
  for (const event of events) {
    const frame = driver.feed(event);
    if (frame !== null) frames.push(frame);
  }
  return frames;
}

// One frame of all the batches of `frames`, as a Source that read them in one advance would have made.
const merged = frames => ({ ...frames[0], batches: frames.flatMap(frame => frame.batches) });

const shapeOf = watcher => ({
  history: watcher.getHistory(),
  paths: watcher.getBucketData().paths.map(({ path, tokens, tier }) => ({ path, tokens, tier })),
  status: watcher.getStatus().apiCalls,
});
const scratchOf = scratch => (scratch === null ? null : [...scratch].map(([key, held]) => [key, [...held.keys()]]));

// Reads a.js at step 1 and b.js at step 2, so the point of step 2 holds a.js and the point of step 3 holds b.js.
const READS = dshCallLog([readOf(A, A_LINES), readOf(B, B_LINES)]).events;
const framesOfReads = liveFrames(READS);
// The index of the first frame that carries a point valuing a file: the assistant message of step 2.
const VALUING = framesOfReads.findIndex((frame, at) => at > 0 && frame.batches.flat().filter(observation => observation.type === 'usage').length > 0
  && framesOfReads.slice(0, at).some(earlier => earlier.batches.flat().some(observation => observation.type === 'tool-result')));

test('a frame whose point needs a grammar that is not loaded stays out of sight until the grammar arrives, and lands whole', async (t) => {
  await prepareSymbolGrammars();
  const port = gatedPort();
  const waiting = composed(t, { symbols: port });
  const twin = composed(t, { symbols: symbolPort });
  const before = framesOfReads.slice(0, VALUING);
  for (const frame of before) {
    waiting.watcher.applyHarnessFrame(frame);
    twin.watcher.applyHarnessFrame(frame);
  }
  // The one frame of the valuing point and the result of its own call, which holds b.js.
  const frame = merged(framesOfReads.slice(VALUING, VALUING + 2));
  const seen = () => ({ ...shapeOf(waiting.watcher), scratch: scratchOf(waiting.heldScratch()), remembered: waiting.remembered.length });
  const was = seen();
  const scratchBefore = waiting.heldScratch();
  assert.deepEqual(was.scratch.map(([key]) => key), [A]);

  const prepared = waiting.watcher.prepareHarnessFrame(frame);
  assert.ok(prepared.wait instanceof Promise, 'the point of a.js needs the JavaScript grammar');
  assert.deepEqual([...new Set(port.asked)], ['.js'], 'and only that grammar was asked for');
  assert.deepEqual(seen(), was, 'nothing of the frame is in sight: not a point, not a held line, not a record kept');
  assert.equal(waiting.heldScratch(), scratchBefore);

  port.release();
  await prepared.wait;
  assert.deepEqual(seen(), was, 'the arrival of the grammar alone shows nothing');
  const result = prepared.commit();
  assert.equal(result.changed, true);
  assert.equal(waiting.watcher.getHistory().length, was.history.length + 1);
  assert.deepEqual(waiting.heldScratch() === scratchBefore ? null : scratchOf(waiting.heldScratch()).map(([key]) => key), [A, B], 'the lines of b.js are held at the commit');
  assert.equal(waiting.remembered.length, was.remembered + 1, 'the record of the call is kept at the commit');
  assert.deepEqual(waiting.remembered.at(-1), toolUseIdOf(2));

  twin.watcher.applyHarnessFrame(frame);
  assert.deepEqual(shapeOf(waiting.watcher), shapeOf(twin.watcher), 'the same measurement as the watcher that applied the frame at once');
  const key = waiting.watcher.scoreCandidates().find(({ key: candidate }) => candidate === A).key;
  const baselineAt = (tier) => {
    waiting.watcher.applyScores({ [key]: tier });
    return waiting.watcher.getHistory()[1].bDefault;
  };
  const stock = waiting.watcher.getHistory()[0].bDefault;
  const rows = A_LINES.map((line, index) => `${index + 1}: ${line}`);
  const S = `${A} (total lines: 5)\na (lines 5–5)\n${rows[4]}`;
  assert.ok(Math.abs(baselineAt('S') - (stock + S.length / ASCII_PER_TOKEN)) < 1e-9, 'a.js is valued at S through the grammar that arrived');
  assert.notEqual(baselineAt('S'), baselineAt('R'));
});

test('a frame that needs no grammar commits at once, whatever the port has not loaded', (t) => {
  const port = gatedPort();
  const { watcher } = composed(t, { symbols: port });
  const { events } = dshCallLog([readOf('/repo/notes.md', NOTES), readOf('/repo/plain.txt', ['plain']), readOf(B, B_LINES)]);
  const frames = liveFrames(events);
  // The log's last point holds b.js, a file with a line the grammar would parse: every frame before it needs nothing.
  const lastValuing = frames.findLastIndex(frame => frame.batches.flat().some(observation => observation.type === 'usage'));
  for (const frame of frames.slice(0, lastValuing)) {
    const prepared = watcher.prepareHarnessFrame(frame);
    assert.equal(prepared.wait, null);
    prepared.commit();
  }
  assert.equal(watcher.getHistory().length, 3, 'Markdown and a file of no grammar are valued with the JavaScript grammar held back');
  assert.deepEqual(port.asked.filter(ext => ext !== '.js'), [], 'no other grammar was asked for');
  const last = watcher.prepareHarnessFrame(frames[lastValuing]);
  assert.ok(last.wait instanceof Promise, 'the file of the grammar does wait');
});

test('a grammar that cannot be loaded rejects the wait of the frame that needs it and leaves the watcher as it was', async (t) => {
  await prepareSymbolGrammars();
  const port = gatedPort();
  const { watcher, heldScratch, remembered } = composed(t, { symbols: port });
  for (const frame of framesOfReads.slice(0, VALUING)) watcher.applyHarnessFrame(frame);
  const was = { ...shapeOf(watcher), scratch: scratchOf(heldScratch()), remembered: remembered.length };
  const prepared = watcher.prepareHarnessFrame(merged(framesOfReads.slice(VALUING, VALUING + 2)));
  port.fail(new Error('symbol grammars not loaded: tree-sitter-javascript.wasm'));
  await assert.rejects(prepared.wait, { message: 'symbol grammars not loaded: tree-sitter-javascript.wasm' });
  assert.deepEqual({ ...shapeOf(watcher), scratch: scratchOf(heldScratch()), remembered: remembered.length }, was);
});

test('a frame prepared whole equals the frame applied at once across a boundary of its epoch: the segment it closes archives with its own facts', async (t) => {
  await prepareSymbolGrammars();
  const first = dshCallLog([readOf(A, A_LINES), readOf(B, B_LINES)]).events.slice(0, -1);
  const events = sessionLog([
    ...first, turnEnd(),
    compactCheckpoint({ startSeq: 0, endSeq: first.length }),
    ...dshCallLog([readOf(B, B_LINES)], { question: 'Read b again.' }).events,
  ]);
  const at = composed(t, { symbols: symbolPort });
  const prepared = composed(t, { symbols: symbolPort });
  const frame = createDshSourceDriver({ sessionId: SESSION, onDiagnostics: () => {} }).install(events);
  assert.ok(frame.batches.flat().some(observation => observation.type === 'epoch-boundary'), 'the frame carries a boundary of its epoch');
  at.watcher.applyHarnessFrame(frame);
  const plan = prepared.watcher.prepareHarnessFrame(frame);
  assert.equal(plan.wait, null);
  plan.commit();
  assert.deepEqual(shapeOf(prepared.watcher), shapeOf(at.watcher));
  assert.deepEqual(prepared.archived, at.archived, 'the closed segment is archived with the same profile and telemetry');
  assert.ok(at.archived.some(([kind]) => kind === 'telemetry'), 'and it has telemetry to compare');
  assert.deepEqual(scratchOf(prepared.heldScratch()), scratchOf(at.heldScratch()));
});

test('a watcher with a frame prepared takes no other until it commits, and closing it drops the frame', (t) => {
  const { watcher } = composed(t, { symbols: null });
  const [first, second] = framesOfReads;
  const prepared = watcher.prepareHarnessFrame(first);
  assert.throws(() => watcher.prepareHarnessFrame(second), /prepared frame/);
  assert.throws(() => watcher.applyHarnessFrame(second), /prepared frame/);
  prepared.commit();
  assert.throws(() => prepared.commit(), /not the frame prepared/);
  const dropped = watcher.prepareHarnessFrame(second);
  watcher.closeCurrentSegment();
  assert.throws(() => dropped.commit(), /not the frame prepared/);
});

test('closing the segment while a frame waits archives the telemetry the committed frames hold, and nothing of the frame that waits', (t) => {
  const port = gatedPort();
  const waiting = composed(t, { symbols: port });
  const twin = composed(t, { symbols: port });
  // The frame that waits carries the result of the call a committed frame issued, whose path event belongs to that committed step, and the point of a.js.
  const committed = framesOfReads.slice(0, VALUING - 1);
  const frame = merged(framesOfReads.slice(VALUING - 1, VALUING + 1));
  for (const each of committed) {
    waiting.watcher.applyHarnessFrame(each);
    twin.watcher.applyHarnessFrame(each);
  }
  const prepared = waiting.watcher.prepareHarnessFrame(frame);
  assert.ok(prepared.wait instanceof Promise);

  waiting.watcher.closeCurrentSegment();
  twin.watcher.closeCurrentSegment();
  assert.ok(twin.archived.some(([kind]) => kind === 'telemetry'), 'the twin has telemetry to compare');
  assert.deepEqual(waiting.archived, twin.archived, 'the segment archives what its committed frames held');
  assert.deepEqual(waiting.remembered, twin.remembered, 'and the attribution record of the waiting result is not kept');
  assert.throws(() => prepared.commit(), /not the frame prepared/);
});

test('a rewind prepared whole and committed equals the rewind applied at once, the telemetry of its epoch included', async (t) => {
  await prepareSymbolGrammars();
  const at = composed(t, { symbols: symbolPort });
  const prepared = composed(t, { symbols: symbolPort });
  for (const frame of framesOfReads.slice(0, 4)) {
    at.watcher.applyHarnessFrame(frame);
    prepared.watcher.applyHarnessFrame(frame);
  }
  const rewind = { transition: 'rewind', batches: framesOfReads.slice(1, 4).flatMap(frame => frame.batches), sourceObserved: true, captureMode: 'live' };
  at.watcher.applyHarnessFrame(rewind);
  const plan = prepared.watcher.prepareHarnessFrame(rewind);
  assert.equal(plan.wait, null);
  plan.commit();
  assert.deepEqual(shapeOf(prepared.watcher), shapeOf(at.watcher));
  at.watcher.closeCurrentSegment();
  prepared.watcher.closeCurrentSegment();
  assert.deepEqual(prepared.archived, at.archived);
  assert.ok(at.archived.some(([kind]) => kind === 'telemetry'));
});

test('a frame that faults after its point asked for a grammar leaves no rejection unhandled when the grammar then cannot be loaded', async (t) => {
  const port = gatedPort();
  const { watcher } = composed(t, { symbols: port });
  for (const frame of framesOfReads.slice(0, VALUING)) watcher.applyHarnessFrame(frame);
  const unhandled = [];
  const onUnhandled = reason => unhandled.push(reason);
  process.on('unhandledRejection', onUnhandled);
  t.after(() => { process.off('unhandledRejection', onUnhandled); });

  const frame = merged(framesOfReads.slice(VALUING, VALUING + 1));
  frame.batches.push([{ type: 'no-such-observation' }]);
  assert.throws(() => watcher.prepareHarnessFrame(frame), /unsupported observation type/);
  port.fail(new Error('symbol grammars not loaded: tree-sitter-javascript.wasm'));
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(unhandled, []);
});

test('a frame that waits adds no line to the held set of a file the reader sees until it commits', async (t) => {
  await prepareSymbolGrammars();
  const port = gatedPort();
  const { watcher, heldScratch } = composed(t, { symbols: port });
  const window = (from, to) => ({ name: 'read', args: { file_path: 'src/a.js', offset: from, limit: to - from + 1 }, text: readResultText(A, A_LINES, { from, to }) });
  const frames = liveFrames(dshCallLog([window(1, 2), window(3, 5)]).events);
  const valuing = frames.findIndex((frame, at) => at > 0 && frame.batches.flat().some(observation => observation.type === 'usage')
    && frames.slice(0, at).some(earlier => earlier.batches.flat().some(observation => observation.type === 'tool-result')));
  for (const frame of frames.slice(0, valuing)) watcher.applyHarnessFrame(frame);
  const heldOfA = () => [...heldScratch().get(A).keys()];
  assert.deepEqual(heldOfA(), [1, 2]);

  const prepared = watcher.prepareHarnessFrame(merged(frames.slice(valuing, valuing + 2)));
  assert.ok(prepared.wait instanceof Promise);
  assert.deepEqual(heldOfA(), [1, 2], 'the lines of the waiting result are not held in sight');
  port.release();
  await prepared.wait;
  prepared.commit();
  assert.deepEqual(heldOfA(), [1, 2, 3, 4, 5]);
});
