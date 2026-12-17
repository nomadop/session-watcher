// What a score does beside the path it names, through the real composition: the shared SessionWatcher, the
// portable Engine and the Claude Code Measurement Projection.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';

import { SessionWatcher } from '../lib/session-watcher.js';
import { createMeasurementEngine } from '../lib/measurement/engine.js';
import { createClaudeCodeMeasurementProjection } from '../lib/harness/claude-code/measurement-projection.js';
import { readClaudeCodeRows, createClaudeCodeObservationReducer } from '../lib/harness/claude-code/transcript-observation.js';
import { modelPolicyFor } from '../lib/model-policy.js';
import {
  ts, chain, usage, userMessage, assistantToolUse, assistantObservation, toolResult, compactSummary,
} from './helpers/transcript-fixtures.js';
import { ccRig, linesText } from './helpers/attribution-fixtures.js';

const PROJECT = '/repo';

// The lines every Read below shows, declared once: the results are built from them and the working tree the
// interpreter attributes against holds the same files.
const READ_LINES = Array.from({ length: 12 }, (_, i) => `const v${i} = ${i};`);
const FILES = {
  ...Object.fromEntries([
    'src/one.js', 'src/two.js', 'lib/three.js', 'lib/four.js', 'vendor/a.js', 'vendor/b.js', 'src/keep.js',
    'src/kept.js', 'src/a.js', 'src/b.js',
  ].map(file => [`${PROJECT}/${file}`, linesText(READ_LINES)])),
};
const { interpreters, createSurfaceProjection } = ccRig({ files: FILES, cwd: PROJECT });

// One incremental reducer per composed watcher, so a boundary that must be a NON-FIRST topology root stays
// one across successive frames — a fresh snapshot per frame would read it as the session origin instead.
function makeFeeder() {
  const reducer = createClaudeCodeObservationReducer();
  let ordinal = 1;
  let lastUuid = null;
  return function batchesOf(entries) {
    const linked = chain(entries);
    if (lastUuid && linked.length > 0 && linked[0].parentUuid == null && linked[0].isCompactSummary !== true) {
      linked[0].parentUuid = lastUuid;
    }
    if (linked.length > 0) lastUuid = linked[linked.length - 1].uuid;
    const buffer = Buffer.from(linked.map(entry => JSON.stringify(entry) + '\n').join(''));
    const read = readClaudeCodeRows(buffer, { sourceOrdinal: ordinal, atEof: true });
    ordinal = read.nextSourceOrdinal;
    return reducer.append(read.rows).batches;
  };
}

function inertStore() {
  return {
    profiles: [], telemetry: [],
    archiveSegmentProfile(sessionId, segment, snapshot, paths) { this.profiles.push({ sessionId, segment, snapshot, paths }); return { status: 'archived' }; },
    archiveSegmentTelemetry(sessionId, segment, artifact) { this.telemetry.push({ sessionId, segment, artifact }); return { status: 'complete' }; },
    findPendingHandoffsByProject: () => ({ status: 'none' }),
    deliverHandoffByToken: () => null,
    listTurnNotes: () => [],
    upsertTurnNotes: () => {},
  };
}

function compose() {
  const watcher = new SessionWatcher({
    sessionId: 'sid-workspace',
    sourceLocator: '/t/session.jsonl',
    projectId: PROJECT,
    projectRoot: PROJECT,
    turnNotesRoot: '/state/turn-notes',
    handoffComposition: {},
    loaderVersion: '1.0.0',
    store: inertStore(),
    dialogueSource: { read: async () => ({ status: 'unavailable', observations: [] }) },
    dialogueProjection: {},
    createEngine: createMeasurementEngine,
    createSurfaceProjection,
    createMeasurementProjection: (_locator, resolveModelPolicy) => createClaudeCodeMeasurementProjection({
      resolveModelPolicy, ...interpreters,
    }),
    modelPolicyFor,
    now: () => 1000,
  });
  return { watcher, feed: makeFeeder() };
}

const frame = (batches, over = {}) => ({
  transition: 'append', batches, sourceObserved: true, captureMode: 'live', ...over,
});

let seq = 0;
const nextId = () => `n${++seq}`;

// One assistant row that reads `path` whole, plus its tool result. The row carries usage so the step is
// measured and the resource is resident.
function readStep(path, { cacheRead } = {}) {
  const id = nextId();
  const body = READ_LINES.map((line, i) => `${i + 1}\t${line}`).join('\n');
  return [
    assistantToolUse({
      uuid: `a-${id}`, messageId: `m-${id}`, toolUseId: `t-${id}`, name: 'Read',
      input: { file_path: path }, timestamp: ts(seq % 60), usage: usage({ cacheRead, output: 5 }),
    }),
    toolResult({ uuid: `u-${id}`, parentUuid: `a-${id}`, toolUseId: `t-${id}`, content: body, timestamp: ts(seq % 60) }),
  ];
}

const plainStep = (cacheRead) => {
  const id = nextId();
  return [assistantObservation({
    uuid: `a-${id}`, messageId: `m-${id}`, blocks: [], timestamp: ts(seq % 60),
    model: 'claude-opus-4-8', usage: usage({ cacheRead, output: 5 }),
  })];
};

describe('scores beside the path they name', () => {
  test('a path scored N sits beside a sibling at A, the siblings arriving later are at A, and a later write is a local update', () => {
    const { watcher, feed } = compose();
    watcher.applyHarnessFrame(frame(feed([
      userMessage({ uuid: 'u0', text: 'start', timestamp: ts(0) }),
      ...readStep('/repo/vendor/a.js', { cacheRead: 20000 }),
      ...readStep('/repo/src/keep.js', { cacheRead: 21000 }),
    ])));
    const tierOf = (path) => watcher.getBucketData().paths.find(p => p.path === path)?.tier ?? null;
    assert.equal(tierOf('/repo/vendor/a.js'), 'A', 'a path under vendor counts like any other');
    watcher.applyScores({ '/repo/vendor/a.js': 'N' });
    assert.equal(tierOf('/repo/vendor/a.js'), 'N', 'a score lands');

    // A second vendor sibling arriving now is at A: nothing is inferred from the sibling at N.
    watcher.applyHarnessFrame(frame(feed([
      userMessage({ uuid: 'u1', text: 'more', timestamp: ts(3) }),
      ...readStep('/repo/vendor/b.js', { cacheRead: 22000 }),
    ])));
    assert.equal(tierOf('/repo/vendor/a.js'), 'N', 'the score survived the later frame');
    assert.equal(tierOf('/repo/vendor/b.js'), 'A');

    watcher.applyScores({ '/repo/src/keep.js': 'R' });
    assert.equal(tierOf('/repo/vendor/a.js'), 'N', 'a write names what it changes');
    assert.equal(tierOf('/repo/src/keep.js'), 'R');
  });

  test('an append retains the scores while an epoch, an explicit close and a rotate clear them', () => {
    const tierOf = (watcher, path) => watcher.getBucketData().paths.find(p => p.path === path)?.tier ?? null;
    // Each case gets its own watcher AND its own reducer: the scores are epoch-local, so the seeded
    // state has to be reachable independently in every one of them.
    const seeded = () => {
      const composition = compose();
      composition.watcher.applyHarnessFrame(frame(composition.feed([
        userMessage({ uuid: `s${++seq}`, text: 'start', timestamp: ts(0) }),
        ...readStep('/repo/src/kept.js', { cacheRead: 20000 }),
      ])));
      composition.watcher.applyScores({ '/repo/src/kept.js': 'N' });
      assert.equal(tierOf(composition.watcher, '/repo/src/kept.js'), 'N');
      return composition;
    };

    const appended = seeded();
    appended.watcher.applyHarnessFrame(frame(appended.feed([...plainStep(24000)])));
    assert.equal(tierOf(appended.watcher, '/repo/src/kept.js'), 'N', 'append retains it');

    const epoched = seeded();
    epoched.watcher.applyHarnessFrame(frame(epoched.feed([
      compactSummary({ uuid: `c${++seq}`, timestamp: ts(6) }),
      ...plainStep(9000),
    ])));
    assert.equal(tierOf(epoched.watcher, '/repo/src/kept.js'), null, 'an epoch cleared it through the Engine finalizer');

    const closed = seeded();
    closed.watcher.closeCurrentSegment();
    assert.equal(tierOf(closed.watcher, '/repo/src/kept.js'), null, 'an explicit close cleared it');

    const rotated = seeded();
    rotated.watcher.applyHarnessFrame({ transition: 'rotate', sessionId: 'sid-2', sourceLocator: '/t/rotated.jsonl', batches: [], sourceObserved: false, captureMode: 'live' });
    assert.equal(tierOf(rotated.watcher, '/repo/src/kept.js'), null, 'a rotation cleared it through the Engine finalizer');
  });
});
