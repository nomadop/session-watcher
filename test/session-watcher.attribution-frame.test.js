// The attribution a frame leaves with the shared SessionWatcher: a call completes from its real use and its real result in the Surface
// Projection the watcher holds, the store bound to the session the frame belongs to is asked for the record of the call (a hit replays it, a
// miss matches the tree), the record of a call the log has not shown before is kept when the frame is live, and what the store
// does wrong turns into diagnostics of the frame. The real Surface and Measurement Projections run over a Claude Code rig; the Engine keeps
// what it ingested and the store keeps what it is asked and offered.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';

import { SessionWatcher } from '../lib/session-watcher.js';
import { createClaudeCodeMeasurementProjection } from '../lib/harness/claude-code/measurement-projection.js';
import {
  CC_HOME, CWD, ccObservations, ccReadResultText, ccRig, linesText, watchedTree,
} from './helpers/attribution-fixtures.js';

const A = '/repo/src/a.js';
const A_LINES = ['export const one = 1;', 'export const two = 2;', 'export const three = 3;', 'export const four = 4;', 'export const five = 5;'];
const FILES = { [A]: linesText(A_LINES) };

// What the store holds of a call it has a record of: one line of a.js, which no match of the file makes of the read.
const STORED_RECORD = {
  v: 1,
  effects: [{ access: 'read', impacts: [{ resourceKey: A, kind: 'merge-fragments', entries: [{ key: 7, chars: 8, cjk: 0 }] }] }],
  residual: null,
};
const MATCHED_KEYS = [1, 2, 3, 4, 5];

// An Engine that keeps what it ingested, beside `events`, the order in which the store and the Engine were told of the frame; nothing here closes a
// segment, so nothing else of it is read.
function makeEngine(events) {
  const engine = {
    records: [],
    ingest(records) {
      engine.records.push(...records);
      events.push('ingest');
      return { newCalls: 0, revisedCalls: 0, newResourceKeys: [], closedSegments: [], diagnostics: [] };
    },
    closeCurrentSegment: () => ({ closedSegments: [], diagnostics: [] }),
  };
  return engine;
}

// The two attribution methods in the real store's shapes: a recall answers the record object or null, a remember answers nothing. A throw
// happens after the call is logged, so a failed attempt is still visible in `calls` while `recorded` holds only what was kept.
function makeStore({ recallThrows = false, rememberThrows = false, recalled = null, events = [] } = {}) {
  const store = {
    calls: [],
    recorded: [],
    recallAttribution(sessionId, toolUseId) {
      store.calls.push({ method: 'recall', sessionId, toolUseId });
      events.push('recall');
      if (recallThrows) throw new Error('database is locked');
      return recalled;
    },
    rememberAttribution(sessionId, toolUseId, record) {
      store.calls.push({ method: 'remember', sessionId, toolUseId });
      events.push('remember');
      if (rememberThrows) throw new Error('disk I/O error');
      store.recorded.push({ sessionId, toolUseId, record });
    },
  };
  return store;
}

function build({ sessionId = 'sid-a', events = [], store = makeStore({ events }), workingTree } = {}) {
  const engine = makeEngine(events);
  const rig = ccRig({ files: FILES, ...(workingTree ? { workingTree } : {}) });
  const watcher = new SessionWatcher({
    sessionId,
    sourceLocator: '/t/a.jsonl',
    projectId: '/proj',
    projectRoot: '/proj',
    turnNotesRoot: '/state/turn-notes',
    handoffComposition: {},
    loaderVersion: '1.0.0',
    store,
    dialogueSource: { read: async () => ({ status: 'unavailable', observations: [] }) },
    dialogueProjection: {},
    createEngine: () => engine,
    createSurfaceProjection: rig.createSurfaceProjection,
    createMeasurementProjection: (_locator, resolveModelPolicy, readings) => createClaudeCodeMeasurementProjection({
      resolveModelPolicy, ...rig.interpreters, readings,
    }),
    modelPolicyFor: () => ({ ctp: { ascii: 3, cjk: 1, version: 1 }, cRatio: 10, contextCapacity: 1, pricing: {} }),
    now: () => 4242,
  });
  return { watcher, store, engine, rig, events };
}

// The use and the result of one Read of a.js, each on a row of its own as a log numbers them; the ordinals run on across the frames of a test.
let ordinal = 0;
function readOf(toolUseId) {
  const { use, result } = ccObservations({ name: 'Read', input: { file_path: 'src/a.js' }, content: ccReadResultText(A_LINES), toolUseId });
  return [{ ...use, sourceOrdinal: ordinal += 1 }, { ...result, sourceOrdinal: ordinal += 1 }];
}

const frame = (toolUseIds, over = {}) => ({
  transition: 'append',
  batches: [toolUseIds.flatMap(readOf)],
  sourceObserved: true,
  captureMode: 'live',
  ...over,
});

// The line keys of every read effect the Engine took, call after call.
const keysOf = engine => engine.records.filter(record => record.type === 'effect').map(record => record.impacts[0].mutation.fragments.map(({ key }) => key));

describe('which frames can write an attribution record', () => {
  const FRAMES = [
    ['append and live', { transition: 'append', captureMode: 'live' }, true],
    ['append and replay', { transition: 'append', captureMode: 'replay' }, false],
    ['append with no captureMode', { transition: 'append', captureMode: undefined }, false],
    ['replace claiming live', { transition: 'replace', captureMode: 'live', sourceLocator: '/t/b.jsonl' }, false],
    ['replace and replay', { transition: 'replace', captureMode: 'replay', sourceLocator: '/t/b.jsonl' }, false],
    ['rotate', { transition: 'rotate', captureMode: 'live', sessionId: 'sid-b', sourceLocator: '/t/b.jsonl' }, false],
  ];
  for (const [name, over, writes] of FRAMES) {
    const sessionId = over.transition === 'rotate' ? 'sid-b' : 'sid-a';

    test(`${name}: a miss matches the tree and asks the store${writes ? ' and keeps the record' : ' only'}`, () => {
      const { watcher, store, engine } = build();
      watcher.applyHarnessFrame(frame(['t1'], over));

      assert.deepEqual(store.calls.map(call => call.method), writes ? ['recall', 'remember'] : ['recall']);
      assert.ok(store.calls.every(call => call.sessionId === sessionId && call.toolUseId === 't1'));
      assert.deepEqual(keysOf(engine), [MATCHED_KEYS], 'the call is attributed to the lines of the file either way');
      assert.deepEqual(store.recorded.map(kept => kept.toolUseId), writes ? ['t1'] : []);
      if (writes) {
        assert.deepEqual(store.recorded[0].record.effects[0].impacts[0].entries.map(({ key }) => key), MATCHED_KEYS, 'what is kept is the record of the match');
      }
    });

    test(`${name}: a hit replays the stored record and keeps nothing`, () => {
      const { watcher, store, engine } = build({ store: makeStore({ recalled: STORED_RECORD }) });
      watcher.applyHarnessFrame(frame(['t1'], over));

      assert.deepEqual(store.calls.map(call => call.method), ['recall']);
      assert.ok(store.calls.every(call => call.sessionId === sessionId && call.toolUseId === 't1'));
      assert.deepEqual(keysOf(engine), [[7]], 'the call is what the store says it was');
      assert.deepEqual(store.recorded, []);
    });
  }
});

describe('where the record of a call stands among what the frame does', () => {
  test('the store is asked while the frame is staged, and the record is kept before the Engine takes any record of the frame', () => {
    const { watcher, events } = build();
    watcher.applyHarnessFrame(frame(['t1']));
    assert.deepEqual(events, ['recall', 'remember', 'ingest', 'ingest']);
  });
});

describe('the session a frame is bound to', () => {
  test('a rotate binds its own batches and the live appends after it to the new session', () => {
    const { watcher, store } = build();
    watcher.applyHarnessFrame(frame(['t1']));
    watcher.applyHarnessFrame(frame(['t2'], { transition: 'rotate', sessionId: 'sid-b', sourceLocator: '/t/b.jsonl' }));
    watcher.applyHarnessFrame(frame(['t3']));

    assert.deepEqual(store.calls, [
      { method: 'recall', sessionId: 'sid-a', toolUseId: 't1' },
      { method: 'remember', sessionId: 'sid-a', toolUseId: 't1' },
      { method: 'recall', sessionId: 'sid-b', toolUseId: 't2' },
      { method: 'recall', sessionId: 'sid-b', toolUseId: 't3' },
      { method: 'remember', sessionId: 'sid-b', toolUseId: 't3' },
    ]);
  });

  for (const empty of [null, '']) {
    test(`a watcher with session ${JSON.stringify(empty)} makes no store call until a rotate names one`, () => {
      const { watcher, store, engine } = build({ sessionId: empty });
      watcher.applyHarnessFrame(frame(['t1']));

      assert.deepEqual(store.calls, []);
      assert.deepEqual(keysOf(engine), [MATCHED_KEYS], 'the frame still ingests');

      watcher.applyHarnessFrame(frame([], { transition: 'rotate', sessionId: 'sid-b', sourceLocator: '/t/b.jsonl' }));
      watcher.applyHarnessFrame(frame(['t2']));
      assert.deepEqual(store.calls.map(call => [call.method, call.sessionId]),
        [['recall', 'sid-b'], ['remember', 'sid-b']]);
    });
  }
});

describe('a store failure on a frame', () => {
  test('a throwing recall is a miss plus one diagnostic of the frame for each call, and the frame ingests', () => {
    const { watcher, store, engine } = build({ store: makeStore({ recallThrows: true }) });
    const result = watcher.applyHarnessFrame(frame(['t1', 't2']));

    assert.deepEqual(keysOf(engine), [MATCHED_KEYS, MATCHED_KEYS]);
    assert.deepEqual(result.diagnostics.map(({ scope, code }) => [scope, code]),
      [['session-watcher', 'attribution_recall_failed'], ['session-watcher', 'attribution_recall_failed']]);
    assert.match(result.diagnostics[0].message, /database is locked/);
    assert.match(result.diagnostics[0].message, /t1/);
    assert.match(result.diagnostics[1].message, /t2/);
    assert.deepEqual(store.recorded.map(kept => kept.toolUseId), ['t1', 't2'], 'a miss still lets the call be kept');
  });

  test('one call whose recall throws gives its frame exactly one diagnostic, and the call is asked of the store once', () => {
    const { watcher, store } = build({ store: makeStore({ recallThrows: true }) });
    const result = watcher.applyHarnessFrame(frame(['t1']));

    assert.deepEqual(result.diagnostics.map(({ scope, code }) => [scope, code]), [['session-watcher', 'attribution_recall_failed']]);
    assert.equal(store.calls.filter(call => call.method === 'recall').length, 1);
  });

  test('a throwing remember writes nothing and is a diagnostic, and the frame ingests', () => {
    const { watcher, store, engine } = build({ store: makeStore({ rememberThrows: true }) });
    const result = watcher.applyHarnessFrame(frame(['t1', 't2']));

    assert.deepEqual(store.recorded, []);
    assert.equal(store.calls.filter(call => call.method === 'remember').length, 2, 'each write was attempted');
    assert.deepEqual(keysOf(engine), [MATCHED_KEYS, MATCHED_KEYS]);
    assert.deepEqual(result.diagnostics.map(({ scope, code }) => [scope, code]),
      [['session-watcher', 'attribution_remember_failed'], ['session-watcher', 'attribution_remember_failed']]);
    assert.match(result.diagnostics[0].message, /disk I\/O error/);
  });

  test('a healthy store leaves the frame with no diagnostic', () => {
    const { watcher } = build();
    assert.deepEqual(watcher.applyHarnessFrame(frame(['t1'])).diagnostics, []);
  });
});

describe('a call is matched once', () => {
  // What one match of the call asks of the tree, measured on a tree of its own.
  function askedByOneMatch() {
    const tree = watchedTree(FILES, CC_HOME);
    const { interpreter } = ccRig({ workingTree: tree.workingTree });
    const [use, result] = readOf('t0');
    interpreter.completeCall(interpreter.interpretCall(use, { sessionCwd: CWD }), result, {});
    return { ...tree.calls };
  }

  test('a frame of one call asks the tree what one match asks, and a frame of two calls twice that', () => {
    const once = askedByOneMatch();
    assert.ok(once.resolve > 0, 'precondition: a match asks the tree');
    for (const [toolUseIds, times] of [[['t1'], 1], [['t2', 't3'], 2]]) {
      const tree = watchedTree(FILES, CC_HOME);
      const { watcher } = build({ workingTree: tree.workingTree });
      watcher.applyHarnessFrame(frame(toolUseIds));
      assert.deepEqual({ ...tree.calls }, { resolve: once.resolve * times, stat: once.stat * times, readText: once.readText * times }, `${toolUseIds.length} call(s)`);
    }
  });

  test('a call the store has a record of asks the tree nothing', () => {
    const tree = watchedTree(FILES, CC_HOME);
    const { watcher } = build({ workingTree: tree.workingTree, store: makeStore({ recalled: STORED_RECORD }) });
    watcher.applyHarnessFrame(frame(['t1']));
    assert.deepEqual({ ...tree.calls }, { resolve: 0, stat: 0, readText: 0 });
  });
});
