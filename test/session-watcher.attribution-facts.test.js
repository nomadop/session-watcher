// What the shared SessionWatcher takes of the Surface Projection beside the Measurement Projection: the facts of the calls the surface completes
// (an effect and a residual for a Claude Code file call), the lines the surface held at each usage (the points that value the files the effects
// touched, a prepared frame's waiting for a grammar included), the places those facts and lines are at (a `{ batch, index }` of the frame, never an
// object or a bare `sourceOrdinal`), and the facts a plan states ahead of its first observation. The real Surface and Measurement Projections
// run over a Claude Code rig, or over a DSH rig fed by the real Source driver where a test needs the frames a Source really gives (a load message
// states several calls on one row, a carrier rewrites the open epoch's batches); a stub plan stands in where a test needs a fact the real surface
// does not state yet; the Engine keeps what it ingested.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';

import { SessionWatcher } from '../lib/session-watcher.js';
import { createMeasurementEngine } from '../lib/measurement/engine.js';
import { createClaudeCodeMeasurementProjection } from '../lib/harness/claude-code/measurement-projection.js';
import { createDshMeasurementProjection } from '../lib/harness/dsh/measurement-projection.js';
import { createDshSourceDriver } from '../lib/harness/dsh/source-driver.js';
import {
  MODEL, ccObservations, ccReadResultText, ccRig, dshRig, linesText, readResultText,
} from './helpers/attribution-fixtures.js';
import {
  assistantMessage, innerSealCarrier, loadMessage, loadReads, sessionLog, stepEnd, stepStart, turnEnd, turnStart, userMessage,
} from './helpers/dsh-events.js';

const A = '/repo/src/a.js';
const B = '/repo/src/b.js';
const A_LINES = ['export const one = 1;', 'export const two = 2;', 'export const three = 3;', 'export const four = 4;', 'export const five = 5;'];
const B_LINES = ['export const six = 6;', 'export const seven = 7;'];
const FILES = { [A]: linesText(A_LINES), [B]: linesText(B_LINES) };
const CTP = { ascii: 3, cjk: 1, version: 1 };

// An Engine that keeps what it ingested, beside the events of the watcher (the Engine made, the records it took) in the order they happened.
// A `real` one is the measurement Engine itself, which a rewind needs, listening to what it is given.
function makeEngines(events = [], { real = false } = {}) {
  const engines = [];
  const createEngine = ({ resolveModelPolicy } = {}) => {
    events.push('engine');
    const engine = real ? createMeasurementEngine({ resolveModelPolicy }) : {
      ingest: () => ({ newCalls: 0, revisedCalls: 0, newResourceKeys: [], closedSegments: [], diagnostics: [] }),
      closeCurrentSegment: () => ({ closedSegments: [], diagnostics: [] }),
    };
    const ingest = engine.ingest.bind(engine);
    engine.records = [];
    engine.ingest = (records) => {
      engine.records.push(...records);
      for (const { type } of records) events.push(type);
      return ingest(records);
    };
    engines.push(engine);
    return engine;
  };
  return { engines, createEngine, events };
}

const makeStore = (recalls = new Map()) => ({
  recallAttribution: (_sessionId, toolUseId) => recalls.get(toolUseId) ?? null,
  rememberAttribution() {},
  archiveSegmentProfile: () => ({ status: 'archived' }),
  archiveSegmentTelemetry: () => ({ status: 'complete' }),
});

// The observations and facts a Measurement Projection is handed, in the order it is handed them, as `tool-use:<id>`, `completion:<id>` and so on:
// the entries of the kinds that say where a fact stands among the observations of its frame.
const TRACED = new Set(['tool-use', 'tool-result', 'usage', 'completion', 'skill-payload']);

// A watcher over the real projections of a Claude Code rig, or of a DSH rig with `dsh` (the real Engine, which a rewind takes again). `valueFiles` and the
// points it states are the rig's, each request offered to `requests`; `lazyValues` is the grammar queue a prepared frame values through; `copied` hands the
// Measurement Projection a copy of every observation, as one that is another object at the same place; `surface` replaces the Surface Projection with a stub.
// `trace` is what the Measurement Projection was handed, observations and facts alike, in order.
function build({ files = FILES, recalls, lazyValues = null, copied = false, surface = null, dsh = false } = {}) {
  const rig = dsh ? dshRig({ files }) : ccRig({ files });
  const createMeasurement = dsh ? createDshMeasurementProjection : createClaudeCodeMeasurementProjection;
  const requests = [];
  const trace = [];
  const valueFiles = (request) => {
    requests.push(request);
    return rig.valueFiles(request);
  };
  const { engines, createEngine, events } = makeEngines([], { real: dsh });
  const watcher = new SessionWatcher({
    sessionId: 'sid-facts',
    sourceLocator: '/t/a.jsonl',
    projectId: '/proj',
    projectRoot: '/proj',
    turnNotesRoot: '/state/turn-notes',
    handoffComposition: {},
    loaderVersion: '1.0.0',
    store: makeStore(recalls),
    dialogueSource: { read: async () => ({ status: 'unavailable', observations: [] }) },
    dialogueProjection: {},
    createEngine,
    createSurfaceProjection: surface ?? rig.createSurfaceProjection,
    createMeasurementProjection: (_locator, resolveModelPolicy, readings) => {
      const measurement = createMeasurement({
        resolveModelPolicy, ...rig.interpreters, valueFiles, lazyValues, readings,
      });
      const note = (item) => {
        const kind = item.kind ?? item.type;
        if (TRACED.has(kind)) trace.push(`${kind}:${item.toolUseId ?? ''}`);
      };
      return {
        ...measurement,
        project(observation, frameCtx) {
          note(observation);
          return measurement.project(copied ? structuredClone(observation) : observation, frameCtx);
        },
        projectFact(fact, frameCtx) {
          note(fact);
          return measurement.projectFact(fact, frameCtx);
        },
      };
    },
    modelPolicyFor: () => ({ ctp: CTP, cRatio: 10, contextCapacity: 1_000_000, pricing: {} }),
    now: () => 4242,
  });
  return { watcher, requests, trace, engines, events, records: () => engines.at(-1).records };
}

// The observations of one Read of `path`, each stated at the ordinal given, the result's text numbering its lines from `from`.
function readAt(toolUseId, path, lines, { use: useOrdinal, result: resultOrdinal, from = 1 }) {
  const { use, result } = ccObservations({
    name: 'Read', input: { file_path: path }, content: ccReadResultText(lines, from), toolUseId,
  });
  return { use: { ...use, sourceOrdinal: useOrdinal }, result: { ...result, sourceOrdinal: resultOrdinal } };
}

const usageAt = (messageId, sourceOrdinal) => ({
  type: 'usage',
  messageId,
  model: MODEL,
  timestamp: sourceOrdinal * 1000,
  provenance: 'assistant',
  usage: { input: 1, output: 1, cacheRead: 100, cacheWrite: 0 },
  sourceOrdinal,
});

const frameOf = (batches, over = {}) => ({ transition: 'append', batches, sourceObserved: true, captureMode: 'live', ...over });

const typesOf = records => records.map(({ type }) => type);
const effectKeysOf = records => records.filter(({ type }) => type === 'effect').flatMap(({ impacts }) => impacts.map(({ resourceKey }) => resourceKey));
// The lines each request that names `resourceKey` asks of it, in order.
const linesAsked = (requests, resourceKey) => requests.flatMap(({ resources }) => resources.filter(item => item.resourceKey === resourceKey).map(({ lines }) => lines));

describe('the facts of a Claude Code file call', () => {
  test('a Read the surface completes gives the Engine its effect and its residual, as the call it was', () => {
    const { watcher, records } = build();
    const input = { file_path: A };
    const content = ccReadResultText(A_LINES);
    const { use, result } = readAt('t1', A, A_LINES, { use: 1, result: 2 });
    watcher.applyHarnessFrame(frameOf([[use, result]]));

    assert.deepEqual(typesOf(records()), ['effect', 'residual']);
    const [effect, residual] = records();
    assert.equal(effect.access, 'read');
    assert.deepEqual(effect.impacts.map(impact => [impact.resourceKey, impact.mutation.kind, impact.mutation.fragments.map(({ key }) => key)]),
      [[A, 'replace-fragments', [1, 2, 3, 4, 5]]]);
    // Each numbered line is priced as it was sent, the tab and the number with it: the characters of the call's text that no line explains are its residual.
    const matched = A_LINES.map((text, index) => `${index + 1}\t${text}`);
    assert.deepEqual(effect.impacts[0].mutation.fragments.map(({ tokens }) => tokens), matched.map(text => text.length / CTP.ascii));
    assert.deepEqual(residual, {
      type: 'residual',
      groupKey: 'Read',
      weight: JSON.stringify(input).length + content.length - matched.join('').length,
      hadError: false,
      meta: { kind: 'tool', detail: '' },
    });
  });
});

describe('the points that value the files the effects touched', () => {
  test('a point values them over the lines the surface held at it, and a completion that arrives after the point does not reach it', () => {
    const { watcher, requests, records } = build();
    const late = readAt('t1', A, A_LINES, { use: 2, result: 4 });
    watcher.applyHarnessFrame(frameOf([[usageAt('m1', 1), late.use, usageAt('m2', 3), late.result, usageAt('m3', 5)]]));

    assert.deepEqual(typesOf(records()), ['step', 'step', 'effect', 'residual', 'file-values', 'step'],
      'the call is complete after the second point: only the third one is preceded by the values of what it touched');
    assert.deepEqual(linesAsked(requests, A), [[1, 2, 3, 4, 5]]);

    const early = build();
    const done = readAt('t1', A, A_LINES, { use: 1, result: 2 });
    early.watcher.applyHarnessFrame(frameOf([[done.use, done.result, usageAt('m1', 3)]]));
    assert.deepEqual(typesOf(early.records()), ['effect', 'residual', 'file-values', 'step'], 'a call complete before the point reaches it');
  });

  test('a file is valued over the lines held when its point comes, as the calls since the last point left them', () => {
    const { watcher, requests, records } = build();
    const head = readAt('t1', A, A_LINES.slice(0, 2), { use: 1, result: 2 });
    watcher.applyHarnessFrame(frameOf([[head.use, head.result, usageAt('m1', 3)]]));
    const tail = readAt('t2', A, A_LINES.slice(2), { use: 4, result: 5, from: 3 });
    watcher.applyHarnessFrame(frameOf([[tail.use, tail.result, usageAt('m2', 6)]]));

    assert.deepEqual(linesAsked(requests, A), [[1, 2], [1, 2, 3, 4, 5]]);
    assert.deepEqual(records().filter(({ type }) => type === 'file-values').map(({ values }) => values.map(({ resourceKey }) => resourceKey)), [[A], [A]]);
  });

  test('a file held with no line is valued as zero, and a resource the surface does not hold is not asked for', () => {
    // The store holds a record in which the call vacated the one line of a.js it had: the file is held and has no line left.
    const vacated = {
      v: 1,
      effects: [{ access: 'write', impacts: [{ resourceKey: A, kind: 'replace-fragments', entries: [{ key: 1, chars: 0, cjk: 0 }] }] }],
      residual: null,
    };
    const { watcher, requests, records } = build({ recalls: new Map([['t1', vacated]]) });
    const emptied = readAt('t1', A, A_LINES, { use: 1, result: 2 });
    watcher.applyHarnessFrame(frameOf([[emptied.use, emptied.result, usageAt('m1', 3)]]));
    assert.deepEqual(linesAsked(requests, A), [[]]);
    assert.deepEqual(records().find(({ type }) => type === 'file-values').values, [{ resourceKey: A, R: 0, S: 0, B: 0, A: 0 }]);

    const skill = build();
    const loaded = ccObservations({ name: 'Skill', input: { skill: 'tdd' }, content: 'Launching skill: tdd', toolUseId: 't2' });
    skill.watcher.applyHarnessFrame(frameOf([[{ ...loaded.use, sourceOrdinal: 1 }, { ...loaded.result, sourceOrdinal: 2 }, usageAt('m1', 3)]]));
    assert.deepEqual(effectKeysOf(skill.records()), ['skill:tdd'], 'the skill is touched');
    assert.deepEqual(skill.requests, [], 'and, held in no file, is asked of the tree for nothing');
    assert.equal(typesOf(skill.records()).includes('file-values'), false);
  });

  test('a prepared frame waits for the grammar of a point and values the file from what it held there once the wait is over', async () => {
    let loaded;
    const gate = new Promise((resolve) => { loaded = resolve; });
    const asked = [];
    const rigValues = ccRig({ files: FILES }).valueFiles;
    const lazyValues = {
      warm() {},
      prepare(request) {
        asked.push(request);
        return { wait: () => gate, settle: () => rigValues(request) };
      },
    };
    const { watcher, records } = build({ lazyValues });
    const call = readAt('t1', A, A_LINES, { use: 1, result: 2 });
    const prepared = watcher.prepareHarnessFrame(frameOf([[call.use, call.result, usageAt('m1', 3)]]));

    assert.notEqual(prepared.wait, null, 'the point waits for a grammar');
    assert.deepEqual(asked.map(({ resources }) => resources), [[{ resourceKey: A, lines: [1, 2, 3, 4, 5] }]], 'the lines are those held at the point');
    assert.equal(watcher.surfaceView().heldPaths().size, 0, 'nothing is published before the commit');
    assert.throws(() => prepared.commit(), /the wait of the prepared frame has not settled/);
    loaded();
    await prepared.wait;
    prepared.commit();
    assert.deepEqual(typesOf(records()), ['effect', 'residual', 'file-values', 'step']);
    assert.deepEqual(records().find(({ type }) => type === 'file-values').values.map(({ resourceKey }) => resourceKey), [A]);
    assert.deepEqual([...watcher.surfaceView().heldPaths().keys()], [A]);
  });
});

describe('the place of a fact and of the lines held', () => {
  // The log a real DSH session leaves where a load message states calls on one row: a usage, a load message of two reads (a.js lines 1-2, b.js whole), a
  // usage, a second load message (a.js lines 3-5), a usage. The load messages are those of `/sw-load`, each call a `tool-use` and its `tool-result` on the row of the message.
  const loadFile = (path, lines, { from = 1, to = lines.length } = {}) => ({
    path,
    ranges: [{ offset: from, limit: to - from + 1 }],
    text: readResultText(path, lines, { from, to }),
    totalLines: lines.length,
    windows: [{ offset: from, lines: lines.slice(from - 1, to).map((text, index) => ({ number: from + index, text })) }],
  });
  const readsFile = (id, path, lines, range) => {
    const { path: file, ranges, text } = loadFile(path, lines, range);
    return { id, name: 'read', arguments: JSON.stringify({ file_path: file, ranges }), text };
  };
  const step = (number, cacheRead) => [
    stepStart({ step: number }),
    assistantMessage({ step: number, text: 'Looking.', usage: { inputTokens: 20, outputTokens: 5, cacheReadTokens: cacheRead } }),
    stepEnd({ step: number }),
  ];
  const L1 = 'sw-load-0000aaaa-1';
  const L2 = 'sw-load-0000aaaa-2';
  const L3 = 'sw-load-0000bbbb-1';
  const loadLog = () => {
    const events = [turnStart(), userMessage({ text: 'Go on.' }), ...step(1, 600)];
    const first = loadReads({ files: [loadFile(A, A_LINES, { to: 2 }), loadFile(B, B_LINES)] });
    events.push(first, ...step(2, 700));
    events.push(loadMessage({ calls: [readsFile(L3, A, A_LINES, { from: 3 })] }), ...step(3, 800), turnEnd());
    // A carrier of the first load message: the open epoch's batches are rewritten behind it.
    const carrier = innerSealCarrier({ sourceEventSeqs: [first.seq] });
    return { log: sessionLog(events), carried: sessionLog([...events, carrier]) };
  };
  const sessionOf = (over = {}) => build({ dsh: true, ...over });
  const installOf = log => createDshSourceDriver({ sessionId: 'sid-facts', onDiagnostics: () => {} }).install(log);

  // What the Measurement Projection is handed, in order: the load message of a Source is one row, so every observation of it stands on one ordinal.
  const LOAD_TRACE = [
    'usage:', `tool-use:${L1}`, `tool-result:${L1}`, `completion:${L1}`, `tool-use:${L2}`, `tool-result:${L2}`, `completion:${L2}`,
    'usage:', `tool-use:${L3}`, `tool-result:${L3}`, `completion:${L3}`, 'usage:',
  ];

  test('the calls of a load message, on one row, each follow their own result: the Measurement Projection is handed a fact right after the observation it follows, as applied and as prepared', () => {
    const { log } = loadLog();
    const frame = installOf(log);
    const first = frame.batches.flat().filter(({ toolUseId }) => toolUseId === L1 || toolUseId === L2);
    assert.deepEqual(first.map(({ type, toolUseId, sourceOrdinal }) => `${type}:${toolUseId}:${sourceOrdinal}`),
      [`tool-use:${L1}:5`, `tool-result:${L1}:5`, `tool-use:${L2}:5`, `tool-result:${L2}:5`], 'precondition: the Source gives the use and the result of each call in turn, the two calls on one ordinal');

    const applied = sessionOf();
    applied.watcher.applyHarnessFrame(frame);
    const prepared = sessionOf();
    prepared.watcher.prepareHarnessFrame(frame).commit();

    for (const [how, run] of [['applied', applied], ['prepared', prepared]]) {
      assert.deepEqual(run.trace, LOAD_TRACE, how);
      assert.deepEqual(typesOf(run.records()), [
        'turn-boundary', 'step', 'effect', 'residual', 'effect', 'residual', 'file-values', 'step', 'effect', 'residual', 'file-values', 'step',
      ], how);
      assert.deepEqual(effectKeysOf(run.records()), [A, B, A], how);
    }
  });

  test('a point values the files over the lines the surface held at that usage: before and after the load messages of a real log, never those a later row adds', () => {
    const { log } = loadLog();
    const { watcher, requests, records } = sessionOf();
    watcher.applyHarnessFrame(installOf(log));

    // The first usage precedes every call and touches nothing, so it asks for nothing; the second values what the first load message left held, the third what the second added.
    assert.deepEqual(requests.map(({ resources }) => resources), [
      [{ resourceKey: A, lines: [1, 2] }, { resourceKey: B, lines: [1, 2] }],
      [{ resourceKey: A, lines: [1, 2, 3, 4, 5] }],
    ]);
    const valued = records().filter(({ type }) => type === 'file-values').map(({ values }) => values.map(({ resourceKey }) => resourceKey));
    assert.deepEqual(valued, [[A, B], [A]]);
  });

  test('the answers do not depend on the observation being the object the surface staged: over a frame of two usages on one ordinal, and over the frame a Source gives', () => {
    const answers = (frame, over) => {
      const run = build(over);
      run.watcher.applyHarnessFrame(frame);
      return run;
    };
    const a = readAt('ta', A, A_LINES, { use: 1, result: 2 });
    const b = readAt('tb', B, B_LINES, { use: 4, result: 5 });
    const frame = frameOf([[usageAt('m1', 3), a.use, a.result, usageAt('m2', 3), b.use, b.result, usageAt('m3', 6)]]);
    const whole = answers(frame, {});
    const copies = answers(frame, { copied: true });
    assert.deepEqual(copies.records(), whole.records());
    assert.deepEqual(copies.requests, whole.requests);
    assert.deepEqual(linesAsked(whole.requests, A), [[1, 2, 3, 4, 5]]);
    assert.equal(typesOf(whole.records()).filter(type => type === 'file-values').length, 2, 'each call is valued at a point of its own');

    const { log } = loadLog();
    const sourced = answers(installOf(log), { dsh: true });
    const copied = answers(installOf(log), { dsh: true, copied: true });
    assert.deepEqual(copied.records(), sourced.records());
    assert.deepEqual(copied.requests, sourced.requests);
    assert.deepEqual(copied.trace, sourced.trace);
  });

  test('a carrier that rewrites the open epoch gives a rewind frame whose calls are placed as those of a Source read cold, results of the effects alone, as applied and as prepared', () => {
    const { log, carried } = loadLog();
    const driver = createDshSourceDriver({ sessionId: 'sid-facts', onDiagnostics: () => {} });
    const install = driver.install(log);
    driver.drain();
    const rewind = driver.feed(carried.at(-1));
    assert.equal(rewind.transition, 'rewind', 'precondition: the carrier rewrites the open epoch');
    const sealed = rewind.batches.flat().filter(({ type, effectsOnly }) => type === 'tool-result' && effectsOnly === true);
    assert.equal(sealed.length, 2, 'precondition: the calls the carrier seals have results of their effects alone');

    const cold = sessionOf();
    cold.watcher.applyHarnessFrame(installOf(carried));
    assert.deepEqual(cold.trace, LOAD_TRACE);
    // The count of main calls runs on through a rewind, so a step names the call it follows by a distance that is the same whichever pass it is read in.
    const apart = records => records.map(record => (record.type === 'step' ? { ...record, mainCallOrdinal: record.mainCallOrdinal - records.find(({ type }) => type === 'step').mainCallOrdinal } : record));

    for (const how of ['applied', 'prepared']) {
      const live = sessionOf();
      live.watcher.applyHarnessFrame(install);
      const taken = live.records().length;
      live.trace.length = 0;
      if (how === 'applied') live.watcher.applyHarnessFrame(rewind);
      else live.watcher.prepareHarnessFrame(rewind).commit();

      assert.deepEqual(live.trace, LOAD_TRACE, how);
      const rewound = live.records().slice(taken);
      assert.deepEqual(apart(rewound), apart(cold.records()), `${how}: the rewind says what the same log read cold says`);
      assert.equal(typesOf(rewound).filter(type => type === 'residual').length, 1, `${how}: the sealed calls leave no residual, the call the carrier did not seal keeps its own`);
    }
  });

  test('an observation object delivered at two places is two places: its fact follows the first of them alone', () => {
    const call = readAt('t1', A, A_LINES, { use: 1, result: 2 });
    const { watcher, records } = build();
    watcher.applyHarnessFrame(frameOf([[call.use, call.result, call.result]]));

    assert.deepEqual(typesOf(records()), ['effect', 'residual'], 'the second delivery of the result completes nothing');
  });
});

describe('the facts a plan states ahead of its first observation', () => {
  // A surface whose plan says one completed call before the observations it has: the real surface states none, as it has nothing from the frame before them yet.
  const completion = {
    kind: 'completion',
    at: 0,
    toolUseId: 't-lead',
    name: 'Read',
    issuingStepId: 'm-lead',
    model: MODEL,
    isError: false,
    effectsOnly: false,
    resourceKeys: [A],
    record: {
      v: 1,
      effects: [{ access: 'read', impacts: [{ resourceKey: A, kind: 'merge-fragments', entries: [{ key: 1, chars: 12, cjk: 0 }] }] }],
      residual: null,
    },
    nonFile: null,
    loadToken: null,
  };
  const stubSurface = () => ({
    current: () => ({ known: true }),
    stage: () => ({
      facts: [completion], lead: [completion], records: [], diagnostics: [], after: () => [], heldAt: () => new Map(), issued: () => false, commit() {},
    }),
  });

  test('its records enter the Engine after the transition and before the records of the first observation, as an application and as a prepared frame', () => {
    for (const how of ['applied', 'prepared']) {
      const { watcher, events } = build({ surface: stubSurface });
      const frame = frameOf([[usageAt('m1', 1)]], { transition: 'replace', sourceLocator: '/t/b.jsonl' });
      if (how === 'applied') watcher.applyHarnessFrame(frame);
      else watcher.prepareHarnessFrame(frame).commit();
      // The Engine made at construction, the one a replace builds, then the call's effect, then the step of the first usage.
      assert.deepEqual(events, ['engine', 'engine', 'effect', 'step'], how);
    }
  });

  test('they are a call of the Engine like any other: the first observation of the frame is not the one they follow', () => {
    const { watcher, records } = build({ surface: stubSurface });
    watcher.applyHarnessFrame(frameOf([[{ type: 'turn-boundary', sourceOrdinal: 1, provenance: 'harness' }]]));
    assert.deepEqual(typesOf(records()), ['effect', 'turn-boundary']);
    assert.deepEqual(effectKeysOf(records()), [A]);
  });
});
