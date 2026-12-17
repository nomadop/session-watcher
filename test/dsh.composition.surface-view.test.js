// The view the composition's watcher holds (`watcher.surfaceView()`) and the read guard judges by: the Surface Projection's, rebuilt with the log, and the epoch's alone across a boundary.
import test from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { composeWatcher } from '../dsh/src/composition.js';
import { createReadGuard } from '../dsh/src/read-guard.js';
import { createDshSourceDriver } from '../lib/harness/dsh/source-driver.js';
import { openStore, closeStore } from '../lib/store.js';
import { dshCallLog, editableTree, readResultText } from './helpers/attribution-fixtures.js';
import {
  assistantMessage, compactCheckpoint, sessionLog, stepEnd, stepStart, toolResult, turnEnd, turnStart, userMessage,
} from './helpers/dsh-events.js';

const SESSION = 's-view';
const A = ['export const alpha = 1;', 'export const beta = 2;', 'export const gamma = 3;'];
const B = ['const one = "first";', 'const two = "second";'];
const textOf = lines => `${lines.join('\n')}\n`;
const FILES = { '/repo/src/a.js': textOf(A), '/repo/src/b.js': textOf(B) };
const READ_A = { name: 'read', args: { file_path: 'src/a.js' }, text: readResultText('/repo/src/a.js', A) };
const READ_B = { name: 'read', args: { file_path: 'src/b.js' }, text: readResultText('/repo/src/b.js', B) };

function composed(t) {
  const store = openStore(':memory:');
  t.after(() => closeStore(store));
  const tree = editableTree(FILES);
  const composition = composeWatcher({
    sessionId: SESSION, cwd: '/repo', store, turnNotesRoot: join(tmpdir(), 'sw-surface-view-notes'),
    readSession: async () => ({ events: [] }), cacheTtl: () => null, workingTree: tree.workingTree,
  });
  return { ...composition, tree };
}

// The events through the watcher as a session that starts empty and goes on live.
function feedLive(watcher, events) {
  const driver = createDshSourceDriver({ sessionId: SESSION, onDiagnostics: () => {} });
  watcher.applyHarnessFrame(driver.install([]));
  driver.drain();
  for (const event of events) {
    const frame = driver.feed(event);
    if (frame !== null) watcher.applyHarnessFrame(frame);
  }
  return driver;
}

const linesOf = (view, key) => view.heldOf(key).lines.map(({ key: line }) => line);
const pathsOf = view => [...view.heldPaths().keys()];

test('the view holds no file before a call and the lines of each file a call returned once the watcher has the call', (t) => {
  const { watcher } = composed(t);
  assert.deepEqual(pathsOf(watcher.surfaceView()), []);
  feedLive(watcher, dshCallLog([READ_A, READ_B]).events);
  assert.deepEqual(linesOf(watcher.surfaceView(), '/repo/src/a.js'), [1, 2, 3]);
  assert.deepEqual(linesOf(watcher.surfaceView(), '/repo/src/b.js'), [1, 2]);
});

test('a rebuild of the Projection from the log gives a view that holds what the rebuilt epoch holds', (t) => {
  const { watcher } = composed(t);
  const { events } = dshCallLog([READ_A, READ_B]);
  feedLive(watcher, events);
  const live = watcher.surfaceView();
  const driver = createDshSourceDriver({ sessionId: SESSION, onDiagnostics: () => {} });
  watcher.applyHarnessFrame(driver.install(events));
  assert.notEqual(watcher.surfaceView(), live, 'the rebuilt Projection publishes a view of its own');
  assert.deepEqual(pathsOf(watcher.surfaceView()).sort(), ['/repo/src/a.js', '/repo/src/b.js']);
});

// The log of a first turn that reads `first`, a compaction checkpoint over it, and the steps of a second turn that reads `second`; `done` ends the second turn's read with its result.
function twoEpochs(first, second, { done = true } = {}) {
  const step = (turn, number, call, id) => [
    stepStart({ turn, step: number }),
    assistantMessage({ turn, step: number, toolCalls: [{ id, name: 'read', arguments: JSON.stringify(call.args) }] }),
    ...done || turn === 1 ? [toolResult({ turn, step: number, callId: id, text: call.text }), stepEnd({ turn, step: number })] : [],
  ];
  const opening = [turnStart(), userMessage({ text: 'Read.' }), ...step(1, 1, first, 'c1-1'), turnEnd()];
  const events = sessionLog([
    ...opening,
    compactCheckpoint({ startSeq: 0, endSeq: opening.length - 1 }),
    turnStart({ turn: 2 }), userMessage({ text: 'Read again.' }), ...step(2, 1, second, 'c2-1'), ...done ? [turnEnd({ turn: 2 })] : [],
  ]);
  return { events, opening: opening.length };
}

test('after an epoch boundary the view holds what the new epoch\'s calls returned and none of the old one\'s', (t) => {
  const { watcher } = composed(t);
  const { events, opening } = twoEpochs(READ_A, READ_B);
  const driver = feedLive(watcher, events.slice(0, opening));
  assert.deepEqual(pathsOf(watcher.surfaceView()), ['/repo/src/a.js']);
  for (const event of events.slice(opening)) {
    const frame = driver.feed(event);
    if (frame !== null) watcher.applyHarnessFrame(frame);
  }
  assert.deepEqual(pathsOf(watcher.surfaceView()), ['/repo/src/b.js']);
});

test('the read a new epoch issues is judged by the state that epoch has committed, so a file the earlier epoch held is read as held by none', async (t) => {
  const { watcher, tree } = composed(t);
  const { events, opening } = twoEpochs(READ_A, READ_A, { done: false });
  const driver = feedLive(watcher, events.slice(0, opening));
  const guard = createReadGuard({
    readMode: () => ({ mode: 'on' }),
    surfaceView: () => watcher.surfaceView(),
    eventFacts: () => new Map([[10, { step: { turn: 2, step: 1 }, pruned: null }]]),
    workingTree: tree.workingTree,
    fsOf: () => ({ processPathFromHostPath: key => key, resolve: async mapped => ({ target: mapped }), processPath: target => target.target }),
    appendPluginRecord: () => 0,
  });
  const session = { id: SESSION, header: { cwd: '/repo' }, surface: { nodes: [10] }, deriveMessages: () => [] };
  const lines = A.map((text, index) => ({ number: index + 1, text }));
  const read = () => guard.postExecute(
    { name: 'read', callId: 'c', arguments: { file_path: 'src/a.js' }, agent: { session }, signal: new AbortController().signal },
    { isError: false, value: { path: '/repo/src/a.js', offset: 1, lines, totalLines: lines.length }, content: [{ type: 'text', text: 'file text' }] },
    async () => ({ kind: 'accept' }),
  );
  assert.equal((await read()).kind, 'block', 'the epoch that read the file holds it');
  for (const event of events.slice(opening)) {
    const frame = driver.feed(event);
    if (frame !== null) watcher.applyHarnessFrame(frame);
  }
  assert.deepEqual(pathsOf(watcher.surfaceView()), [], 'the new epoch holds nothing yet, and the read is issued, not answered');
  assert.equal((await read()).kind, 'accept');
});
