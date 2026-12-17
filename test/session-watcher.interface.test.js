// The shared SessionWatcher application Interface, driven through fakes: a fake Measurement Projection, Store and DialogueSource, and a fake Engine wherever a case does not read the Engine's own answer.
// What is under test here is the application's own ownership — frame transitions, which runtime a batch reaches, when a segment closes, what the archive call receives, and the exact shape of every named read.
// Measurement itself belongs to the Engine tests and native interpretation to the Projection's, so nothing here asserts a token number.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';

import { SessionWatcher } from '../lib/session-watcher.js';
import { createMeasurementEngine } from '../lib/measurement/engine.js';
import { UNKNOWN_VIEW } from '../lib/surface-projection.js';
import { createMeasurementProjection } from '../lib/measurement-projection.js';
import { createClaudeCodeDialogueProjection } from '../lib/harness/claude-code/history-turn-rules.js';
import { assistantObservation, chain, observationsOf, ts, userMessage } from './helpers/transcript-fixtures.js';

// ── Fakes ────────────────────────────────────────────────────────────────────

const EMPTY_INGEST = { newCalls: 0, revisedCalls: 0, newResourceKeys: [], closedSegments: [], diagnostics: [] };

function closedSegment(over = {}) {
  return {
    segment: 0,
    epochModel: 'model-a',
    steps: [{ id: 's1', foldedSeq: 1, timestamp: 500, usage: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4 } }],
    metrics: { bTotal: 10, lPeak: 20, cRatio: 12.5, turns: 2 },
    paths: [{ path: '/repo/a.js', tokens: 7 }],
    ...over,
  };
}

// One Engine whose ingest answer is scripted per record type and whose reads return fixed detached values.
function makeEngine(script = {}) {
  const engine = {
    id: script.id ?? 'engine',
    ingested: [],
    closeCalls: 0,
    rewinds: 0,
    scoreWrites: [],
    refreshes: 0,
    rateLampReads: [],
    bucket: script.bucket ?? { dead: 0, paths: [], residual: [], totalB: 0, totalL: 0, bDefault: 0, totalResidualRaw: 0, totalResidual: 0, currentTurnSeq: 0, segment: 0 },
    status: script.status ?? {},
    ingest(records) {
      engine.ingested.push(...records);
      const answer = script.ingest ? script.ingest(records, engine) : null;
      return { ...EMPTY_INGEST, newResourceKeys: [], closedSegments: [], diagnostics: [], ...(answer || {}) };
    },
    closeCurrentSegment() {
      engine.closeCalls += 1;
      if (script.closeThrows) throw new Error('engine finalization failed');
      const answer = script.close ? script.close(engine) : null;
      return { closedSegments: [], diagnostics: [], ...(answer || {}) };
    },
    getStatus() {
      return {
        L: 100, B: 80, bDefault: 70, g: 5, x: 1.4, dhat: 0.2, xSweet: 1.2, u: 2, pp: 0.25,
        mf: 0.3, br: 0.11, model: 'epoch-model', latestMeasuredModel: 'latest-model', cRatio: 12.5,
        segment: 3, apiCalls: 2, turnSeq: 9, usage: null, latestMeasuredAt: null,
        rateLamp: { reliable: true, basis: 'fullCarry' },
        ...engine.status,
      };
    },
    getHistory() {
      return [{
        ts: 1000, segment: 0, L: 10, B: 5, x: 2, bDefault: 4, u: 2, pp: 0.25, g: 1, miss: false,
        cacheRead: 3, cacheWrite: 4, turnSeq: 1, foldedSeq: 1,
      }];
    },
    getBucketData() { return structuredClone(engine.bucket); },
    heldLines() { return new Map(structuredClone([...(script.held ?? new Map())])); },
    getHandoffMeasurement() {
      return script.handoffMeasurement ?? {
        segment: 3, turnSeq: 9, epochModel: 'epoch-model',
        measurement: { L: 100, B: 80, bDefault: 70, g: 5, mf: 0.3, br: 0.11, u: 2, pp: 0.25, x: 1.4, dhat: 0.2, cRatio: 12.5, dead: 40, sessionFloor: 45 },
        paths: [],
      };
    },
    readRateLampFrame(sinceFoldedSeq, qualifiedCalls) {
      engine.rateLampReads.push([sinceFoldedSeq, qualifiedCalls]);
      return { status: { reliable: true }, progress: { segment: 3, measuredCalls: 2, sinceFoldedSeq }, samples: [], turnSeq: 9, foldedCallSeq: 4 };
    },
    // The tiers the batch leaves are handed to `persist` before the answer, and a refused batch hands none.
    applyScores(scores, persist) {
      engine.scoreWrites.push(scores);
      const rejected = script.rejected ?? [];
      if (rejected.length === 0) persist?.({ ...scores });
      return { changed: true, rejected };
    },
    scoreCandidates() {
      return script.candidates ?? [];
    },
    readScenario(scores) {
      return script.scenario ? script.scenario(scores) : { reliable: true };
    },
    refreshReadPolicies() { engine.refreshes += 1; return { changed: true, diagnostics: [] }; },
    rewindEpoch() { engine.rewinds += 1; },
  };
  return engine;
}

// One Projection that records every observation it saw and every finishSegment call.
function makeProjection(locator, script = {}) {
  const projection = {
    locator,
    seen: [],
    finishes: [],
    rewinds: 0,
    rewindEpoch() { projection.rewinds += 1; },
    project(observation) {
      if (script.projectThrowsOn && script.projectThrowsOn(observation)) throw new Error('projection invariant');
      projection.seen.push(observation);
      const answer = script.project ? script.project(observation, projection) : null;
      return { records: [], diagnostics: [], ...(answer || {}) };
    },
    finishSegment(closed, options) {
      projection.finishes.push({ closed, options });
      const answer = script.finish ? script.finish(closed, projection) : null;
      return { artifact: closed == null ? null : { captureSource: 'cc-live', payload: { steps: [], events: [] } }, diagnostics: [], ...(answer || {}) };
    },
  };
  return projection;
}

function makeStore(script = {}) {
  const store = {
    profiles: [],
    telemetry: [],
    archiveSegmentProfile(sessionId, segment, snapshot, paths) {
      store.profiles.push({ sessionId, segment, snapshot, paths });
      if (script.profileThrows) throw new Error('profile persistence failed');
      return { status: script.profileStatus ?? 'archived' };
    },
    archiveSegmentTelemetry(sessionId, segment, artifact) {
      store.telemetry.push({ sessionId, segment, artifact });
      if (script.telemetryThrows) throw new Error('telemetry persistence failed');
      return { status: script.telemetryStatus ?? 'complete' };
    },
    findPendingHandoffsByProject() { return { status: 'none' }; },
    deliverHandoffByToken() { return null; },
    listTurnNotes() { return []; },
    upsertTurnNotes() {},
  };
  return store;
}

// The view a reader of the held set asks: the files held with the line numbers of each and the skills held by name, which `heldOf` answers as the line entries the view's own shape has.
const heldView = ({ held = new Map(), skills = new Map() } = {}) => ({
  known: true,
  heldPaths: () => new Map(held),
  heldSkills: () => new Map(skills),
  heldOf: path => (held.has(path) ? { lines: held.get(path).map(key => ({ key, fp: null, moved: false })) } : null),
});

// The least a watcher asks of a Surface Projection: a plan that says nothing of the frame, to commit, and the view to answer.
const makeSurface = ({ view = { known: true } } = {}) => ({
  stage: () => ({
    lead: [], records: [], diagnostics: [], after: () => [], heldAt: () => null, issued: () => false, commit() {},
  }),
  current: () => view,
});

const REQUIRED = () => ({
  sessionId: 'sid',
  sourceLocator: null,
  projectId: '/repo',
  projectRoot: '/repo',
  turnNotesRoot: '/state/turn-notes',
  handoffComposition: {},
  loaderVersion: '9.9.9',
  store: makeStore(),
  dialogueSource: { read: async () => ({ status: 'unavailable', observations: [] }) },
  dialogueProjection: {},
  createEngine: () => makeEngine(),
  createMeasurementProjection: (locator) => makeProjection(locator),
  createSurfaceProjection: () => makeSurface(),
  modelPolicyFor: () => ({ ctp: { ascii: 3, cjk: 1, version: 1 }, cRatio: 10, contextCapacity: 200000, pricing: {} }),
  now: () => 7000,
});

function build(over = {}) {
  return new SessionWatcher({ ...REQUIRED(), ...over });
}

const appendFrame = (batches = [], over = {}) => ({ transition: 'append', batches, sourceObserved: false, captureMode: 'live', ...over });
const replaceFrame = (locator, batches = [], over = {}) => ({ transition: 'replace', sourceLocator: locator, batches, sourceObserved: true, captureMode: 'live', ...over });
const rewindFrame = (batches = [], over = {}) => ({ transition: 'rewind', batches, sourceObserved: true, captureMode: 'replay', ...over });
const rotateFrame = (sessionId, locator, batches = [], over = {}) => ({ transition: 'rotate', sessionId, sourceLocator: locator, batches, sourceObserved: false, captureMode: 'live', ...over });

// ── Construction ─────────────────────────────────────────────────────────────

describe('construction', () => {
  for (const key of ['store', 'dialogueProjection', 'dialogueSource', 'handoffComposition', 'loaderVersion', 'createSurfaceProjection']) {
  }

});

// ── Frame transitions ────────────────────────────────────────────────────────

describe('applyHarnessFrame', () => {
  test('append reuses the current Projection while replace creates a fresh Engine and Projection before its batches', () => {
    const engines = [];
    const projections = [];
    const watcher = build({
      createEngine: () => { const e = makeEngine({ id: `engine-${engines.length}` }); engines.push(e); return e; },
      createMeasurementProjection: (locator) => { const p = makeProjection(locator); projections.push(p); return p; },
    });
    watcher.applyHarnessFrame(appendFrame([[{ type: 'text', tag: 'first' }]]));
    assert.equal(projections.length, 1, 'append reuses the construction Projection');
    assert.deepEqual(projections[0].seen.map(o => o.tag), ['first']);

    watcher.applyHarnessFrame(replaceFrame('/t/new.jsonl', [[{ type: 'text', tag: 'second' }]]));
    assert.equal(projections.length, 2);
    assert.equal(engines.length, 2);
    assert.equal(projections[1].locator, '/t/new.jsonl');
    assert.deepEqual(projections[1].seen.map(o => o.tag), ['second'], 'the replacement Projection saw the frame batches');
    assert.deepEqual(projections[0].seen.map(o => o.tag), ['first'], 'the replaced Projection saw none of them');
  });

  test('a rewind rewinds the Engine and the Projection the watcher holds, takes its batches through them and closes no segment', () => {
    const engines = [];
    const projections = [];
    const watcher = build({
      createEngine: () => { const e = makeEngine({ close: () => ({ closedSegments: [closedSegment()] }) }); engines.push(e); return e; },
      createMeasurementProjection: (locator) => { const p = makeProjection(locator); projections.push(p); return p; },
      store: makeStore(),
    });
    watcher.applyHarnessFrame(appendFrame([[{ type: 'text', tag: 'first' }]]));
    watcher.applyHarnessFrame(rewindFrame([[{ type: 'text', tag: 'second' }]]));

    assert.deepEqual([engines.length, projections.length], [1, 1], 'neither runtime is installed again');
    assert.deepEqual([engines[0].rewinds, projections[0].rewinds], [1, 1]);
    assert.deepEqual(projections[0].seen.map(o => o.tag), ['first', 'second']);
    assert.deepEqual([engines[0].closeCalls, projections[0].finishes.length], [0, 0], 'the epoch behind the rewound one is not closed again');
    assert.equal(watcher.getStatus().sourceLocator, null, 'the locator is the frame-less one it was');
  });

  test('rotate creates its candidate before closing the old segment through the old Projection', () => {
    const order = [];
    const projections = [];
    const watcher = build({
      createEngine: () => makeEngine({ close: () => ({ closedSegments: [closedSegment()] }) }),
      createMeasurementProjection: (locator) => {
        order.push(`create:${locator}`);
        const p = makeProjection(locator, { finish: () => { order.push(`finish:${locator}`); return {}; } });
        projections.push(p);
        return p;
      },
    });
    order.length = 0;
    watcher.applyHarnessFrame(rotateFrame('sid-2', '/t/rotated.jsonl', [[{ type: 'text', tag: 'after' }]]));
    assert.deepEqual(order, ['create:/t/rotated.jsonl', 'finish:null'],
      'the candidate exists before the old Projection finishes the closing segment');
    assert.deepEqual(projections[1].seen.map(o => o.tag), ['after'], 'candidate batches land on the installed candidate');
    // Without this the closing segment could go null and both assertions above would still hold, leaving a
    // case that only re-covers the null path.
    assert.equal(projections[0].finishes[0].closed?.segment, 0,
      'the old Projection finished a real closing segment, so the artifact it derives is a present one');
  });

  test('rotate closes the old segment before changing session and locator', () => {
    const seen = [];
    const watcher = build({
      sessionId: 'sid-old',
      sourceLocator: '/t/old.jsonl',
      createEngine: () => makeEngine({ close: () => ({ closedSegments: [closedSegment({ segment: 4 })] }) }),
      store: (() => {
        const store = makeStore();
        const inner = store.archiveSegmentProfile.bind(store);
        store.archiveSegmentProfile = (sessionId, segment, snapshot, paths) => { seen.push(sessionId); return inner(sessionId, segment, snapshot, paths); };
        return store;
      })(),
    });
    watcher.applyHarnessFrame(rotateFrame('sid-new', '/t/new.jsonl'));
    assert.deepEqual(seen, ['sid-old'], 'the dying segment is archived under the old session id');
    assert.equal(watcher.getStatus().sourceLocator, '/t/new.jsonl');
  });

  test('failed rotate finalization discards the candidate, leaves the old session, locator and runtime intact and refuses the increments after it', () => {
    const projections = [];
    const watcher = build({
      sessionId: 'sid-old',
      sourceLocator: '/t/old.jsonl',
      createEngine: () => makeEngine({ closeThrows: true }),
      createMeasurementProjection: (locator) => { const p = makeProjection(locator); projections.push(p); return p; },
    });
    assert.throws(() => watcher.applyHarnessFrame(rotateFrame('sid-new', '/t/new.jsonl', [[{ type: 'text' }]])), /engine finalization failed/);
    assert.equal(watcher.getStatus().sourceLocator, '/t/old.jsonl');
    assert.equal(projections.length, 2, 'the candidate was created');
    assert.deepEqual(projections[1].seen, [], 'the discarded candidate projected nothing');
    // The old runtime still answers, and a frame that failed refuses the increments after it: a later append reaches no Projection.
    assert.throws(() => watcher.applyHarnessFrame(appendFrame([[{ type: 'text', tag: 'later' }]])), /follows a frame that failed/);
    assert.deepEqual(projections[0].seen, []);
  });

  test('successful epoch, rotate and explicit close each finish the closing segment once; an empty Engine result passes null', () => {
    const epochProjection = [];
    const epoch = build({
      createEngine: () => makeEngine({ ingest: (records) => (records[0].type === 'epoch' ? { closedSegments: [closedSegment()] } : {}) }),
      createMeasurementProjection: (l) => { const p = makeProjection(l, { project: () => ({ records: [{ type: 'epoch' }] }) }); epochProjection.push(p); return p; },
    });
    epoch.applyHarnessFrame(appendFrame([[{ type: 'epoch-boundary' }]]));
    assert.equal(epochProjection[0].finishes.length, 1);
    assert.equal(epochProjection[0].finishes[0].closed.segment, 0);
    assert.deepEqual(epochProjection[0].finishes[0].options, { captureMode: 'live' });

    const emptyProjection = [];
    const empty = build({
      createEngine: () => makeEngine(),
      createMeasurementProjection: (l) => { const p = makeProjection(l); emptyProjection.push(p); return p; },
    });
    empty.closeCurrentSegment();
    assert.equal(emptyProjection[0].finishes.length, 1);
    assert.equal(emptyProjection[0].finishes[0].closed, null, 'an empty Engine result passes null');
  });

  test('successful replace, rewind and rotate increment streamRevision; append only on the first observed source', () => {
    const watcher = build();
    const revision = () => watcher.readRateLampFrame(0).streamRevision;
    const start = revision();
    watcher.applyHarnessFrame(appendFrame([], { sourceObserved: false }));
    assert.equal(revision(), start, 'an unobserved append does not move the revision');
    watcher.applyHarnessFrame(appendFrame([], { sourceObserved: true }));
    assert.equal(revision(), start + 1, 'the first observed source moves it');
    watcher.applyHarnessFrame(appendFrame([], { sourceObserved: true }));
    assert.equal(revision(), start + 1, 'a later observed append does not');
    watcher.applyHarnessFrame(replaceFrame('/t/a.jsonl'));
    assert.equal(revision(), start + 2);
    watcher.applyHarnessFrame(rewindFrame());
    assert.equal(revision(), start + 3);
    watcher.applyHarnessFrame(rotateFrame('sid-2', '/t/b.jsonl'));
    assert.equal(revision(), start + 4);
  });

  // A rewind over an Engine whose samples read `before` until the rewind and `after` from it on, the count the frames state cutting what the Engine reads.
  describe('a rewind under a qualified count', () => {
    const sample = (seq, over = {}) => ({
      seq, reliable: true, turnSeq: 1, L_read: 100 * seq, deltaW: 0.1 * seq, mf: 0.3, position: { bDefault: 70, u: 0.5, br: 0.1, mf: 0.3 }, ...over,
    });
    const BEFORE = [sample(1), sample(2)];

    function rewound({ after, stated = [2, 3], first = {}, batches = [], projection = {}, fails = false }) {
      let samples = BEFORE;
      const watcher = build({
        createEngine: () => {
          const engine = makeEngine();
          engine.readRateLampFrame = (sinceFoldedSeq, qualified) => ({
            status: { reliable: true }, progress: { segment: 3, measuredCalls: samples.length, sinceFoldedSeq },
            samples: samples.slice(0, qualified ?? samples.length), turnSeq: 9, foldedCallSeq: 4,
          });
          engine.rewindEpoch = () => { engine.rewinds += 1; samples = after; };
          return engine;
        },
        createMeasurementProjection: locator => makeProjection(locator, projection),
      });
      const revision = () => watcher.readRateLampFrame(0).streamRevision;
      watcher.applyHarnessFrame(appendFrame([], { sourceObserved: true, ...(stated[0] === null ? {} : { qualifiedCalls: stated[0] }), ...first }));
      const before = revision();
      let failure = null;
      try {
        watcher.applyHarnessFrame(rewindFrame(batches, stated[1] === null ? {} : { qualifiedCalls: stated[1] }));
      } catch (error) {
        if (!fails) throw error;
        failure = error;
      }
      return { moved: revision() !== before, failure };
    }

    test('keeps the stream whole when the samples the budget has read stand as they were and the prefix only grows', () => {
      assert.equal(rewound({ after: [...BEFORE, sample(3)] }).moved, false);
      assert.equal(rewound({ after: BEFORE, stated: [2, 2] }).moved, false, 'a rewind that changes nothing the budget has read');
    });

    test('moves the stream when a sample the budget has read is priced again, whether the prefix grows or not', () => {
      assert.equal(rewound({ after: [sample(1), sample(2, { deltaW: 0.9 }), sample(3)] }).moved, true, 'the rent changed');
      assert.equal(rewound({ after: [sample(1, { mf: 0.4 }), sample(2), sample(3)] }).moved, true, 'the exchange rate changed');
      assert.equal(rewound({ after: [sample(1), sample(2, { deltaW: null })], stated: [2, 2] }).moved, true, 'the prefix keeps its length');
      assert.equal(rewound({ after: [sample(1, { reliable: false, deltaW: undefined, mf: undefined, unavailableReason: 'insufficient_data' }), sample(2), sample(3)] }).moved, true, 'the lamp became unreliable');
      assert.equal(rewound({ after: [sample(1), sample(5)] }).moved, true, 'a read sample went and another took its place');
    });

    test('moves the stream when the rewound prefix is shorter than the one the budget has read', () => {
      assert.equal(rewound({ after: [sample(1)], stated: [2, 1] }).moved, true);
    });

    test('reads the budget alone of a sample: its position, its L and its turn follow the latest facts and move nothing', () => {
      const display = [sample(1, { turnSeq: 4, L_read: 1, position: { bDefault: 1, u: 9, br: 9, mf: 0.9 } }), sample(2, { L_read: 7 }), sample(3)];
      assert.equal(rewound({ after: display }).moved, false);
    });

  });

  test('sourceObserved latches for append and replace and resets from the rotate frame', () => {
    const watcher = build({ createEngine: () => makeEngine({ status: { apiCalls: 0, rateLamp: { reliable: false, unavailableReason: 'insufficient_data' } } }) });
    assert.equal(watcher.getStatus().rateLamp.unavailableReason, 'no_transcript');
    watcher.applyHarnessFrame(appendFrame([], { sourceObserved: true }));
    assert.equal(watcher.getStatus().rateLamp.unavailableReason, 'insufficient_data');
    watcher.applyHarnessFrame(appendFrame([], { sourceObserved: false }));
    assert.equal(watcher.getStatus().rateLamp.unavailableReason, 'insufficient_data', 'the latch survives an unobserved append');
    watcher.applyHarnessFrame(rotateFrame('sid-2', '/t/b.jsonl', [], { sourceObserved: false }));
    assert.equal(watcher.getStatus().rateLamp.unavailableReason, 'no_transcript', 'rotate resets it from the frame');
  });

  test('sourceObserved true with zero batches changes no_transcript to insufficient_data', () => {
    const watcher = build({ createEngine: () => makeEngine({ status: { apiCalls: 0, rateLamp: { reliable: false, unavailableReason: 'insufficient_data' } } }) });
    watcher.applyHarnessFrame(replaceFrame('/t/a.jsonl', [], { sourceObserved: true }));
    assert.equal(watcher.getStatus().rateLamp.unavailableReason, 'insufficient_data');
  });

});

// ── Archival ─────────────────────────────────────────────────────────────────

describe('segment archival', () => {
  function archiveHarness(over = {}, closed = closedSegment()) {
    const store = makeStore(over.storeScript ?? {});
    const projections = [];
    const watcher = build({
      sessionId: 'sid-a',
      projectId: '/proj',
      store,
      createEngine: () => makeEngine({ close: () => ({ closedSegments: [closed] }) }),
      createMeasurementProjection: (l) => { const p = makeProjection(l); projections.push(p); return p; },
      ...over.deps,
    });
    return { watcher, store, projections };
  }

  const LIVE_FRAME = { transition: 'append', batches: [], sourceObserved: true, captureMode: 'live' };
  const REPLAY_FRAME = { ...LIVE_FRAME, captureMode: 'replay' };
  const sources = store => store.profiles.map(profile => [profile.segment, profile.snapshot.archiveSource]);

  // An Engine whose epoch record closes `segment` 0 and whose explicit close closes `segment` 1, behind a Projection that turns every observation into an epoch record.
  function epochHarness() {
    return archiveHarness({
      deps: {
        createEngine: () => makeEngine({
          ingest: records => (records[0].type === 'epoch' ? { closedSegments: [closedSegment({ segment: 0 })] } : {}),
          close: () => ({ closedSegments: [closedSegment({ segment: 1 })] }),
        }),
        createMeasurementProjection: l => makeProjection(l, { project: () => ({ records: [{ type: 'epoch' }] }) }),
      },
    });
  }

  test('an explicit close after replay frames alone archives as replay', () => {
    const { watcher, store } = archiveHarness();
    watcher.applyHarnessFrame(replaceFrame('/t/a.jsonl', [], { captureMode: 'replay' }));
    watcher.applyHarnessFrame(REPLAY_FRAME);
    watcher.closeCurrentSegment();
    assert.deepEqual(sources(store), [[0, 'replay']]);
  });

  test('an explicit close after a live frame archives as live', () => {
    const { watcher, store } = archiveHarness();
    watcher.applyHarnessFrame(REPLAY_FRAME);
    watcher.applyHarnessFrame(LIVE_FRAME);
    watcher.applyHarnessFrame(REPLAY_FRAME);
    watcher.closeCurrentSegment();
    assert.deepEqual(sources(store), [[0, 'live']]);
  });

  test('a live frame whose batch crosses an epoch archives the old segment under the frame\'s mode and marks the new one, so the close that follows archives as live', () => {
    const { watcher, store } = epochHarness();
    watcher.applyHarnessFrame({ ...LIVE_FRAME, batches: [[{ type: 'epoch-boundary' }]] });
    watcher.closeCurrentSegment();
    assert.deepEqual(sources(store), [[0, 'live'], [1, 'live']]);
  });

  test('a replay replace after a live frame clears the mark, so the close archives as replay', () => {
    const { watcher, store } = archiveHarness();
    watcher.applyHarnessFrame(LIVE_FRAME);
    watcher.applyHarnessFrame(replaceFrame('/t/a.jsonl', [], { captureMode: 'replay' }));
    watcher.closeCurrentSegment();
    assert.deepEqual(sources(store), [[0, 'replay']]);
  });

  test('a live replace after replay frames sets the mark again, so the close archives as live', () => {
    const { watcher, store } = archiveHarness();
    watcher.applyHarnessFrame(REPLAY_FRAME);
    watcher.applyHarnessFrame(replaceFrame('/t/a.jsonl'));
    watcher.closeCurrentSegment();
    assert.deepEqual(sources(store), [[0, 'live']]);
  });

  test('replay archival uses the final valid closed-step timestamp and falls back to now()', () => {
    const withTimes = closedSegment({
      steps: [
        { id: 'a', foldedSeq: 1, timestamp: 111, usage: {} },
        { id: 'b', foldedSeq: 2, timestamp: 222, usage: {} },
        { id: 'c', foldedSeq: 3, timestamp: null, usage: {} },
      ],
    });
    const first = archiveHarness({}, withTimes);
    first.watcher.closeCurrentSegment();
    assert.equal(first.store.profiles[0].snapshot.archivedAt, 222);
    assert.equal(first.store.profiles[0].snapshot.archiveSource, 'replay');

    const noTimes = archiveHarness({}, closedSegment({ steps: [{ id: 'a', foldedSeq: 1, timestamp: null, usage: {} }] }));
    noTimes.watcher.closeCurrentSegment();
    assert.equal(noTimes.store.profiles[0].snapshot.archivedAt, 7000);
  });

  test('the profile archive is passed to the Store as exact sessionId, segment, snapshot and paths arguments', () => {
    const closed = closedSegment({ segment: 6, epochModel: 'model-z', metrics: { bTotal: 11, lPeak: 22, cRatio: 9 }, paths: [{ path: '/proj/x.js', tokens: 3 }] });
    const { watcher, store } = archiveHarness({}, closed);
    watcher.applyHarnessFrame(LIVE_FRAME);
    watcher.closeCurrentSegment();
    assert.equal(store.profiles.length, 1);
    assert.equal(store.profiles[0].sessionId, 'sid-a');
    assert.equal(store.profiles[0].segment, 6);
    assert.deepEqual(store.profiles[0].snapshot, {
      bTotal: 11, lPeak: 22, cRatio: 9, model: 'model-z', projectId: '/proj', archiveSource: 'live', archivedAt: 7000,
    });
    assert.deepEqual(store.profiles[0].paths, [{ path: '/proj/x.js', tokens: 3 }]);
  });

  for (const profileStatus of ['archived', 'already_archived']) {
  }
});

// ── Named reads ──────────────────────────────────────────────────────────────

describe('named reads', () => {
  test('getTerminalSnapshot deep-matches its exact snake_case shape', () => {
    const bucket = {
      dead: 40,
      paths: [{ path: '/repo/a.js', tokens: 30, lastTurn: 1, lastCallSeq: 1, totalSpent: 30, churn: 1, efficiency: 100, readCount: 1, editCount: 0, touchSeqs: [], pureRereads: 0, userOverride: null, lineNumbers: [1, 2], fullSnapshot: false }],
      residual: [], totalB: 55, totalL: 100, bDefault: 70, totalResidualRaw: 45, totalResidual: 45, currentTurnSeq: 9, segment: 3,
    };
    const watcher = build({ createEngine: () => makeEngine({ bucket, status: { B: 55, L: 100 } }) });
    const snapshot = watcher.getTerminalSnapshot();
    assert.deepEqual(snapshot, {
      b_total: 70, g_final: 5, l_peak: 100, c_ratio: 12.5, turns: 9, mf: 0.3, br_exit: 0.11,
      paths: [{ path: '/repo/a.js', tokens: 30 }], model: 'latest-model', segment: 3,
    });
    // In a capped fixture the uncapped b_total exceeds the reported B, while l_peak is the terminal L.
    assert.ok(snapshot.b_total > watcher.getStatus().B, 'uncapped b_total exceeds the capped status B');
    assert.equal(snapshot.l_peak, watcher.getStatus().L);
  });

  test('getStatus maps the latest measured model and keeps the retained field set', () => {
    const status = build().getStatus();
    assert.equal(status.model, 'latest-model');
    assert.deepEqual(Object.keys(status), [
      'L', 'B', 'bDefault', 'g', 'x', 'dhat', 'xSweet', 'u', 'pp', 'mf', 'br',
      'model', 'cRatio', 'cRatioSource', 'cacheTtl', 'segment', 'apiCalls', 'uptime', 'rateLamp', 'sourceLocator',
    ]);
  });

  describe('cacheTtl', () => {
    const model = 'test-cache-ttl';
    const basePolicy = REQUIRED().modelPolicyFor();
    const meteredWatcher = (now, windows = {}) => build({
      now,
      modelPolicyFor: id => ({ ...basePolicy, promptCacheIdleTtlMs: windows[id] }),
      createEngine: createMeasurementEngine,
      createMeasurementProjection: (_locator, resolveModelPolicy) => createMeasurementProjection({ scope: 'test', context: { resolveModelPolicy }, captureSources: { live: 'fake-live', replay: 'fake-replay' }, isLoadHandoffTool: () => false }),
    });
    const usage = (messageId, model, timestamp, cacheRead, cacheWrite) => ({
      type: 'usage', messageId, model, timestamp, usage: { input: 1, output: 1, cacheRead, cacheWrite },
    });
    test('expires at the configured idle window without another call', () => {
      let now = 1999;
      const watcher = meteredWatcher(() => now, { [model]: 1000 });
      watcher.applyHarnessFrame(appendFrame([[usage('m1', model, 1000, 0, 100)]]));
      const { cacheTtl, uptime, ...reading } = watcher.getStatus();
      assert.equal(cacheTtl, 'not_expired');
      now = 2000;
      assert.deepEqual(watcher.getStatus(), { ...reading, uptime, cacheTtl: 'expired' });
    });

    test('uses the Epoch Model window and the latest measured point across a reconstruction', () => {
      const latestModel = 'test-cache-ttl-latest';
      let now = 2499;
      const watcher = meteredWatcher(() => now, { [model]: 1000, [latestModel]: 2000 });
      const batches = [[usage('m1', model, 1000, 0, 100)], [usage('m2', latestModel, 1500, 100, 0)]];
      watcher.applyHarnessFrame(appendFrame(batches));
      assert.equal(watcher.getStatus().cacheTtl, 'not_expired', 'the latest cache read anchors the window');
      now = 2501;
      assert.equal(watcher.getStatus().cacheTtl, 'expired', 'the shorter Epoch Model window still applies');
      watcher.applyHarnessFrame(rewindFrame(batches));
      assert.equal(watcher.getStatus().cacheTtl, 'expired');
      watcher.applyHarnessFrame(replaceFrame('/t/cache.jsonl', batches));
      assert.equal(watcher.getStatus().cacheTtl, 'expired');
      watcher.applyHarnessFrame(appendFrame([[{ type: 'epoch-boundary' }]]));
      assert.equal(watcher.getStatus().cacheTtl, 'unknown', 'a new epoch cannot inherit the old window');
    });

    test('takes a new cache window only when the Epoch policy is refreshed or reconstructed', () => {
      const windows = { [model]: 1_000 };
      const watcher = meteredWatcher(() => 2_500, windows);
      const batches = [[usage('m1', model, 1_000, 100, 0)]];
      watcher.applyHarnessFrame(appendFrame(batches));
      const before = watcher.getStatus();
      assert.equal(before.cacheTtl, 'expired');

      windows[model] = 2_000;
      assert.deepEqual(watcher.getStatus(), before, 'a status read does not resolve policy again');
      assert.equal(watcher.refreshReadPolicies().changed, true, 'a TTL-only policy change changes the read');
      assert.deepEqual(watcher.getStatus(), { ...before, cacheTtl: 'not_expired' });
      assert.equal(watcher.refreshReadPolicies().changed, false);

      windows[model] = 1_000;
      watcher.applyHarnessFrame(rewindFrame(batches));
      assert.deepEqual(watcher.getStatus(), before, 'reconstruction takes the new policy and keeps the logged time');
    });

    test('does not borrow cache evidence or time from a previous measured point', () => {
      for (const [label, latest] of [
        ['no cache read or write', usage('m2', model, 1500, 0, 0)],
        ['missing timestamp', usage('m2', model, null, 100, 0)],
        ['future timestamp', usage('m2', model, 4000, 100, 0)],
      ]) {
        const watcher = meteredWatcher(() => 3000, { [model]: 1000 });
        watcher.applyHarnessFrame(appendFrame([[usage('m1', model, 1000, 0, 100)]]));
        assert.equal(watcher.getStatus().cacheTtl, 'expired');
        watcher.applyHarnessFrame(appendFrame([[latest]]));
        assert.equal(watcher.getStatus().cacheTtl, 'unknown', label);
      }
    });
  });

  test('getHistory keeps the retained point shape', () => {
    const watcher = build();
    const points = watcher.getHistory();
    // No `x`: the row's `L` is total stock while a stamped `x` is read against the belief on the cacheRead
    // basis, so the two could never be divided into each other. The Engine's own row still carries both, and
    // published nowhere it invites no division; what leaves is the served pair.
    assert.deepEqual(points, [{
      ts: '1970-01-01T00:00:01.000Z', segment: 0, L: 10, B: 5, g: 1, miss: false,
      bDefault: 4, u: 2, pp: 0.25,
      cacheRead: 3, cacheCreation: 4, turnSeq: 1, foldedSeq: 1,
    }]);
  });

  test('cRatio and its source are the displayed model\'s from the first poll and follow the resolver\'s answer', () => {
    // The Engine has no epoch policy until a step lands, so it reports null; the read model resolves the
    // displayed model's own policy, which is what the C ratio has always been from the first poll.
    const DEFAULT_RATIO = 11;
    const SAVED_RATIO = 47;
    let saved = false;
    const watcher = build({
      modelPolicyFor: (modelId) => ({
        ctp: { ascii: 3, cjk: 1, version: 1 },
        ...(saved ? { cRatio: SAVED_RATIO, cRatioSource: 'saved' } : { cRatio: modelId ? 99 : DEFAULT_RATIO, cRatioSource: modelId ? 'table' : 'default' }),
        contextCapacity: 200000, pricing: {},
      }),
      createEngine: () => makeEngine({
        status: { cRatio: null, latestMeasuredModel: null, apiCalls: 0, rateLamp: { reliable: false, unavailableReason: 'insufficient_data' } },
      }),
    });
    assert.equal(watcher.getStatus().cRatio, DEFAULT_RATIO);
    assert.equal(watcher.getStatus().cRatioSource, 'default');
    assert.equal(watcher.getTerminalSnapshot().c_ratio, DEFAULT_RATIO);
    saved = true;
    assert.equal(watcher.getStatus().cRatio, SAVED_RATIO, 'a saved value is visible before any step');
    assert.equal(watcher.getStatus().cRatioSource, 'saved');
    assert.equal(watcher.getTerminalSnapshot().c_ratio, SAVED_RATIO);
  });

  // The source is the resolver's answer for the model the ratio itself comes from: the epoch model once the Engine
  // holds an epoch policy, the displayed model until then.
  test('refreshReadPolicies re-resolves the epoch policy when the resolver\'s answer changed', () => {
    // The real Engine: the fake answers every refresh as a change, and only the Engine's own policy
    // signature can say that an unchanged resolver answer moved nothing.
    let ratio = 11;
    const watcher = build({
      modelPolicyFor: () => ({ ctp: { ascii: 3, cjk: 1, version: 1 }, cRatio: ratio, contextCapacity: 200000, pricing: {} }),
      createEngine: createMeasurementEngine,
      createMeasurementProjection: (l) => makeProjection(l, {
        project: () => ({ records: [{ type: 'step', id: 'm1', model: 'model-a', timestamp: 1, usage: { input: 0, output: 1, cacheRead: 1000, cacheWrite: 0 } }] }),
      }),
    });
    watcher.applyHarnessFrame(appendFrame([[{ type: 'usage' }]]));
    assert.equal(watcher.getStatus().cRatio, 11, 'precondition: the measured step resolved the epoch policy');

    ratio = 47;
    assert.equal(watcher.refreshReadPolicies().changed, true);
    assert.equal(watcher.getStatus().cRatio, 47);
    assert.equal(watcher.refreshReadPolicies().changed, false, 'an unchanged answer is no change');
  });

  test('getBucketData splits skills, groups residuals, and omits internal lineNumbers and fullSnapshot', () => {
    const row = (over) => ({
      path: '/repo/a.js', tokens: 30, lastTurn: 1, lastCallSeq: 2, totalSpent: 40, churn: 1.33,
      efficiency: 75, readCount: 2, editCount: 0, touchSeqs: [1, 2], pureRereads: 1,
      userOverride: null,
      lineNumbers: [1, 2, 3], fullSnapshot: false, ...over,
    });
    const bucket = {
      dead: 40,
      paths: [row({}), row({ path: 'skill:brainstorming', tokens: 20 }), row({ path: '/repo/vendor/b.js', tokens: 10 })],
      residual: [
        { groupKey: 'npm test', tokens: 12.4, count: 2, lastTurn: 3, lastCallSeq: 4, touchSeqs: [3], meta: { kind: 'bash', detail: 'suite' } },
        { groupKey: 'serena.find', tokens: 9.6, count: 1, lastTurn: 2, lastCallSeq: 2, touchSeqs: [2], meta: { kind: 'mcp' } },
        { groupKey: 'agent:ab12', tokens: 5, count: 1, lastTurn: 1, lastCallSeq: 1, touchSeqs: [1], meta: { kind: 'agent', detail: 'explore' } },
        { groupKey: 'dust', tokens: 0.2, count: 1, lastTurn: 1, lastCallSeq: 1, touchSeqs: [], meta: { kind: 'bash' } },
      ],
      totalB: 55, totalL: 100, bDefault: 70, totalResidualRaw: 45, totalResidual: 45, currentTurnSeq: 9, segment: 3,
    };
    const watcher = build({ createEngine: () => makeEngine({ bucket }) });

    const plain = watcher.getBucketData();
    assert.deepEqual(Object.keys(plain), [
      'dead', 'skills', 'paths', 'residual', 'totalB', 'totalL', 'bDefault',
      'totalResidualRaw', 'totalResidual', 'currentTurnSeq', 'segment',
    ]);
    assert.deepEqual(plain.skills.map(s => s.name), ['brainstorming']);
    assert.equal('path' in plain.skills[0], false, 'a skill row carries a name, not a path');
    assert.deepEqual(plain.paths.map(p => p.path), ['/repo/a.js', '/repo/vendor/b.js']);
    for (const entry of [...plain.paths, ...plain.skills]) {
      assert.equal('lineNumbers' in entry, false);
      assert.equal('fullSnapshot' in entry, false);
    }
    assert.deepEqual(plain.residual.bash, [{ name: 'npm test', detail: 'suite', tokens: 12, count: 2, lastTurn: 3, lastCallSeq: 4, touchSeqs: [3] }]);
    assert.deepEqual(plain.residual.mcp, [{ tool: 'serena.find', tokens: 10, count: 1, lastTurn: 2, lastCallSeq: 2, touchSeqs: [2] }]);
    assert.deepEqual(plain.residual.agent, [{ name: 'agent:ab12', detail: 'explore', tokens: 5, count: 1, lastTurn: 1, lastCallSeq: 1, touchSeqs: [1] }]);
    for (const entry of [...plain.paths, ...plain.skills]) assert.equal('activeSymbols' in entry, false);
  });

  test('getHeldLines answers the view\'s line keys of a path, ascending, and null for a path it does not hold and for a Skill, and throws where the view is unknown', () => {
    const held = new Map([['/repo/a.js', [1, 2, 5]], ['/repo/blank.txt', []]]);
    // The Engine holds other lines of a.js, a file the view does not hold and a line of the blank file: the answer is the view's alone.
    const engineHeld = new Map([['/repo/a.js', [7, 8]], ['/repo/b.js', [1]], ['/repo/blank.txt', [3]]]);
    const watcher = build({ createEngine: () => makeEngine({ held: engineHeld }), createSurfaceProjection: () => makeSurface({ view: heldView({ held, skills: new Map([['tdd', 'text']]) }) }) });
    assert.deepEqual(watcher.getHeldLines('/repo/a.js'), [1, 2, 5]);
    assert.deepEqual(watcher.getHeldLines('/repo/blank.txt'), [], 'a held path with no numbered line is held');
    assert.equal(watcher.getHeldLines('/repo/b.js'), null);
    assert.equal(watcher.getHeldLines('skill:tdd'), null, 'a Skill key has no file to show');

    const unknown = build({ createSurfaceProjection: () => makeSurface({ view: UNKNOWN_VIEW }) });
    assert.throws(() => unknown.getHeldLines('/repo/a.js'), /surface/, 'a surface that cannot be read is no empty one');
    assert.equal(unknown.getHeldLines('skill:tdd'), null, 'a Skill key never has a line, whatever the view says');
  });

  test('readRateLampFrame adds the application-owned streamRevision to the coherent Engine frame', () => {
    const watcher = build();
    const frame = watcher.readRateLampFrame(2);
    assert.equal(frame.progress.sinceFoldedSeq, 2);
    assert.equal(typeof frame.streamRevision, 'number');
    assert.equal(frame.turnSeq, 9);
  });

  describe('a frame with a lane beside its peer without one', () => {
    const MODEL = 'lane-model';
    const usage = (messageId, timestamp, cacheRead, cacheWrite) => ({
      type: 'usage', messageId, model: MODEL, timestamp, usage: { input: 1, output: 1, cacheRead, cacheWrite },
    });
    const measured = () => build({
      createEngine: createMeasurementEngine,
      createMeasurementProjection: (_locator, resolveModelPolicy) => createMeasurementProjection({ scope: 'test', context: { resolveModelPolicy }, captureSources: { live: 'fake-live', replay: 'fake-replay' }, isLoadHandoffTool: () => false }),
    });
    // What the frames left in the watcher, as every named read that moves with a frame answers it.
    const effectsOf = watcher => ({
      status: watcher.getStatus(), history: watcher.getHistory(), bucket: watcher.getBucketData(), snapshot: watcher.getTerminalSnapshot(), lamp: watcher.readRateLampFrame(0),
    });
    const LANE = [{ seq: 4, request: { step: '1:1', calls: [], usage: null } }, { seq: 5 }];
    const first = usage('m1', 1000, 0, 4_000);
    const second = usage('m2', 2000, 4_000, 100);
    const third = usage('m3', 3000, 4_100, 100);
    const CASES = [
      ['an append frame with batches', [], appendFrame([[first], [second]], { sourceObserved: true, qualifiedCalls: 2 })],
      ['an append frame with batches after frames', [appendFrame([[first]], { qualifiedCalls: 1 })], appendFrame([[second], [third]], { sourceObserved: true, qualifiedCalls: 3 })],
      ['an append frame with the lane and no batch', [appendFrame([[first], [second]], { qualifiedCalls: 2 })], appendFrame([], { sourceObserved: true, qualifiedCalls: 1 })],
      ['an append frame with the lane and no batch that no frame came before', [], appendFrame([], { sourceObserved: true })],
      ['a rewind frame', [appendFrame([[first], [second]], { qualifiedCalls: 2 })], rewindFrame([[first], [second], [third]], { qualifiedCalls: 3 })],
      ['a replace frame', [appendFrame([[first]], { qualifiedCalls: 1 })], replaceFrame('/t/lane.jsonl', [[first], [second]], { qualifiedCalls: 2 })],
    ];

    for (const [label, before, frame] of CASES) {
      test(`${label}: both are applied and leave the Engine, the Rate Lamp reads, the source mark and the qualified count as each other does`, () => {
        const [plain, laned] = [measured(), measured()];
        for (const prior of before) {
          plain.applyHarnessFrame(prior);
          laned.applyHarnessFrame(prior);
        }
        const answers = [plain.applyHarnessFrame(frame), laned.applyHarnessFrame({ ...frame, lane: LANE })];
        assert.deepEqual(answers[1], answers[0]);
        assert.deepEqual(effectsOf(laned), effectsOf(plain));
      });
    }

  });

  test('a throwing model-policy resolver falls back to the default policy', () => {
    const DEFAULT = { ctp: { ascii: 3, cjk: 1, version: 1 }, cRatio: 10, contextCapacity: 111, pricing: {} };
    let engineResolver = null;
    build({
      modelPolicyFor: (modelId) => { if (modelId) throw new Error('policy table unavailable'); return DEFAULT; },
      createEngine: ({ resolveModelPolicy }) => { engineResolver = resolveModelPolicy; return makeEngine(); },
    });
    assert.deepEqual(engineResolver('some-model'), DEFAULT);
  });

  test('getCurrentModel reads the latest measured step model and getCurrentCtp resolves it', () => {
    const watcher = build({
      modelPolicyFor: (modelId) => ({ ctp: { ascii: modelId === 'latest-model' ? 4 : 3, cjk: 1, version: 5 }, cRatio: 10, contextCapacity: 1, pricing: {} }),
    });
    assert.equal(watcher.getCurrentModel(), 'latest-model');
    assert.deepEqual(watcher.getCurrentCtp(), { ascii: 4, cjk: 1, version: 5 });
  });

  // The two model reads are deliberately different sources: a status display wants the latest measured
  // identity, while every model-DEPENDENT value — the C ratio, the pricing wire, and the key a per-model
  // override is stored under — resolves from the epoch model. Collapsing them would move an override's key
  // mid-epoch.
});

// ── Score restoration across a replace frame ─────────────────────────────────

// The restore is decided by the identity of the open Context Epoch: the session and the Source entry the epoch started
// at (`CONTEXT.md` Source Reconstruction). The Engine fake holds the tiers it was given and clears them with its epoch
// as the real one does, and both runtimes hold the one resource, so a refusal can only be the identity's. Each Engine
// answers the local `segment` number its position in `segments` names, which is what a rebuilt Engine counts differently
// from the live one and what two different epochs may share.
describe('score restoration across a replace frame', () => {
  const KEY = '/repo/a.js';
  const boundary = sourceEntryId => ({ type: 'epoch-boundary', sourceEntryId });
  const epochRecords = observation => (observation.type === 'epoch-boundary' ? { records: [{ type: 'epoch' }] } : null);

  function rig({ segments = [], sessionId = 'sid-a', closeThrows = false, ingestThrows = false } = {}) {
    const engines = [];
    const watcher = build({
      sessionId,
      createEngine: () => {
        const engine = makeEngine({
          status: { segment: segments[engines.length] ?? 0 },
          closeThrows,
          close: held => { held.tiers = {}; },
          ingest: (records, held) => {
            if (records.some(record => record.type !== 'epoch')) return null;
            if (ingestThrows) throw new Error('engine ingest failed');
            held.tiers = {};
            return null;
          },
        });
        engine.tiers = {};
        engine.rewindEpoch = () => { engine.tiers = {}; };
        engine.applyScores = (scores, persist) => {
          engine.scoreWrites.push(scores);
          persist?.({ ...engine.tiers, ...scores });
          Object.assign(engine.tiers, scores);
          return { changed: true, rejected: [] };
        };
        engine.scoreCandidates = () => [{ key: KEY, kind: 'file', tier: engine.tiers[KEY] ?? 'A' }];
        engines.push(engine);
        return engine;
      },
      createMeasurementProjection: locator => makeProjection(locator, { project: epochRecords }),
    });
    return { watcher, engines, tierNow: () => engines.at(-1).tiers[KEY] ?? 'A' };
  }
  const replayOf = (...ids) => replaceFrame('/t/b.jsonl', ids.map(id => [boundary(id)]));

  test('a rebuild ending in the epoch the scores were written in restores them, whatever local segment number the rebuilt Engine counts', () => {
    const { watcher, tierNow } = rig({ segments: [2, 0] });
    watcher.applyScores({ [KEY]: 'N' });
    watcher.applyHarnessFrame(replaceFrame('/t/b.jsonl'));
    assert.equal(tierNow(), 'N', 'the epoch that began with the session is the same epoch');

    const second = rig({ segments: [1, 2] });
    second.watcher.applyHarnessFrame(appendFrame([[boundary('50')]]));
    second.watcher.applyScores({ [KEY]: 'R' });
    second.watcher.applyHarnessFrame(replayOf('10', '50'));
    assert.equal(second.tierNow(), 'R', 'an epoch that began at the same entry is the same epoch, however many boundaries the rebuild replayed before it');
  });

  test('a rebuild ending in another epoch, or in none, restores nothing, and a later rebuild back to the first does not revive them', () => {
    const { watcher, tierNow } = rig();
    watcher.applyHarnessFrame(appendFrame([[boundary('50')]]));
    watcher.applyScores({ [KEY]: 'N' });

    watcher.applyHarnessFrame(replayOf('60'));
    assert.equal(tierNow(), 'A', 'another start entry');
    watcher.applyHarnessFrame(replayOf('50'));
    assert.equal(tierNow(), 'A', 'the epoch they were written in, once left, takes none back');

    const none = rig();
    none.watcher.applyHarnessFrame(appendFrame([[boundary('50')]]));
    none.watcher.applyScores({ [KEY]: 'N' });
    none.watcher.applyHarnessFrame(replaceFrame('/t/b.jsonl'));
    assert.equal(none.tierNow(), 'A', 'a rebuild with no boundary ends in the session\'s first epoch');
  });

  test('entering the next epoch by append drops them, so a rebuild back to the epoch they were written in revives nothing', () => {
    const { watcher, tierNow } = rig();
    watcher.applyScores({ [KEY]: 'N' });
    watcher.applyHarnessFrame(appendFrame([[boundary('50')]]));
    watcher.applyHarnessFrame(replaceFrame('/t/b.jsonl'));
    assert.equal(tierNow(), 'A');

    const later = rig();
    later.watcher.applyHarnessFrame(appendFrame([[boundary('50')]]));
    later.watcher.applyScores({ [KEY]: 'N' });
    later.watcher.applyHarnessFrame(appendFrame([[boundary('90')]]));
    later.watcher.applyHarnessFrame(replayOf('50'));
    assert.equal(later.tierNow(), 'A');
    later.watcher.applyHarnessFrame(replayOf('50', '90'));
    assert.equal(later.tierNow(), 'A', 'nor the epoch entered, which holds none');
  });

  test('a rewind restores them, the epoch it takes again being the one they were written in, and a boundary entered by append has dropped those of the epoch before', () => {
    const { watcher, engines, tierNow } = rig();
    watcher.applyScores({ [KEY]: 'N' });
    watcher.applyHarnessFrame(rewindFrame());
    assert.equal(tierNow(), 'N');
    assert.equal(engines.length, 1, 'the Engine rewound is the one that held them');

    const later = rig();
    later.watcher.applyScores({ [KEY]: 'N' });
    later.watcher.applyHarnessFrame(appendFrame([[boundary('50')]]));
    later.watcher.applyHarnessFrame(rewindFrame());
    assert.equal(later.tierNow(), 'A', 'written in the epoch before');
    later.watcher.applyScores({ [KEY]: 'R' });
    later.watcher.applyHarnessFrame(rewindFrame());
    assert.equal(later.tierNow(), 'R');
  });

  test('a rotate drops them, even to the session they were written in, and scores written after it are the new session\'s own', () => {
    const { watcher, tierNow } = rig();
    watcher.applyScores({ [KEY]: 'N' });
    watcher.applyHarnessFrame(rotateFrame('sid-b', '/t/b.jsonl', [[boundary('c1')]]));
    watcher.applyHarnessFrame(replayOf('c1'));
    assert.equal(tierNow(), 'A', 'the other session\'s epoch began at the same entry and holds the same resource');

    const roundTrip = rig();
    roundTrip.watcher.applyHarnessFrame(appendFrame([[boundary('c1')]]));
    roundTrip.watcher.applyScores({ [KEY]: 'N' });
    roundTrip.watcher.applyHarnessFrame(rotateFrame('sid-b', '/t/b.jsonl', [[boundary('c1')]]));
    roundTrip.watcher.applyHarnessFrame(rotateFrame('sid-a', '/t/a.jsonl', [[boundary('c1')]]));
    roundTrip.watcher.applyHarnessFrame(replayOf('c1'));
    assert.equal(roundTrip.tierNow(), 'A', 'back in the first session, the epoch is a new one');

    const own = rig({ segments: [3, 0] });
    own.watcher.applyScores({ [KEY]: 'N' });
    own.watcher.applyHarnessFrame(rotateFrame('sid-b', '/t/b.jsonl', [[boundary('c1')]]));
    own.watcher.applyScores({ [KEY]: 'R' });
    own.watcher.applyHarnessFrame(replayOf('c1'));
    assert.equal(own.tierNow(), 'R', 'the new session\'s own scores survive the Engine\'s renumbering');
  });

  test('a rotate or an epoch whose application fails moves neither the identity nor the scores', () => {
    const rotating = rig({ closeThrows: true });
    rotating.watcher.applyScores({ [KEY]: 'N' });
    assert.throws(() => rotating.watcher.applyHarnessFrame(rotateFrame('sid-b', '/t/b.jsonl')), /engine finalization failed/);
    rotating.watcher.applyHarnessFrame(replaceFrame('/t/b.jsonl'));
    assert.equal(rotating.tierNow(), 'N');

    const epoch = rig({ ingestThrows: true });
    epoch.watcher.applyScores({ [KEY]: 'N' });
    assert.throws(() => epoch.watcher.applyHarnessFrame(appendFrame([[boundary('50')]])), /engine ingest failed/);
    epoch.watcher.applyHarnessFrame(replaceFrame('/t/b.jsonl'));
    assert.equal(epoch.tierNow(), 'N');
  });

});

// ── Turn Notes ───────────────────────────────────────────────────────────────

describe('Turn Note orchestration', () => {
  test('Turn Note files are created only below the injected turnNotesRoot; a commit removes the epoch directory and a retryable failure keeps it', async () => {
    const { mkdtempSync, rmSync, existsSync, readdirSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const root = mkdtempSync(join(tmpdir(), 'sw-tn-root-'));
    try {
      // Two asks with an answer each and the message that asks for the handoff, which a manual capture leaves out: one
      // slot, keyed by the first ask.
      const observations = observationsOf(chain([
        userMessage({ uuid: 'anchor-1', text: 'ask 1', timestamp: ts(1) }),
        assistantObservation({ uuid: 'answer-1', messageId: 'm1', timestamp: ts(2), blocks: [{ type: 'text', text: 'done' }] }),
        userMessage({ uuid: 'anchor-2', text: 'ask 2', timestamp: ts(3) }),
        assistantObservation({ uuid: 'answer-2', messageId: 'm2', timestamp: ts(4), blocks: [{ type: 'text', text: 'done' }] }),
        userMessage({ uuid: 'anchor-3', text: 'prepare the handoff', timestamp: ts(5) }),
      ]));
      const dialogueProjection = createClaudeCodeDialogueProjection();
      const dialogueSource = { read: async () => ({ status: 'ok', observations }) };
      let committed = 0;
      const store = makeStore();
      store.upsertTurnNotes = () => { committed += 1; if (committed === 1) throw new Error('db down'); };
      const watcher = build({
        turnNotesRoot: root,
        sourceLocator: '/t/session.jsonl',
        dialogueSource,
        dialogueProjection,
        store,
      });
      const skeleton = await watcher.getTurnSkeleton();
      assert.ok(skeleton.skeleton_path.startsWith(root + '/'), 'skeleton lives under the injected root');
      assert.ok(skeleton.notes_path.startsWith(root + '/'), 'notes live under the injected root');
      assert.equal(readdirSync(root).length, 1);
      const { writeFileSync } = await import('node:fs');
      writeFileSync(skeleton.notes_path, '## NOTE[1]\n\nthe note body\n');
      const failed = await watcher.submitTurnNotes({ snapshot_id: skeleton.snapshot_id });
      assert.equal(failed.committed, false);
      assert.equal(failed.retryable, true);
      assert.ok(existsSync(skeleton.notes_path), 'a retryable failure retains the epoch directory');
      const ok = await watcher.submitTurnNotes({ snapshot_id: skeleton.snapshot_id });
      assert.equal(ok.committed, true);
      assert.equal(existsSync(skeleton.notes_path), false, 'a successful submission removes the epoch directory');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
