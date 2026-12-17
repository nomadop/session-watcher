// The Surface Projection a `SessionWatcher` holds beside its Measurement Projection (`surfaceView` of `lib/session-watcher.js`): the view is published when a frame's
// application ends, a frame that fails in any way retires it and refuses the increments after it, and a `replace` or a `rotate` builds it again. The real watcher, Engine,
// Measurement Projection and Surface Projection run over the interpreter of a rig, the frames made of a Claude Code log and of a DSH log; the faults are injected at the
// seams the watcher crosses: the interpreter of the surface, the Engine's `ingest`, and the `lazyValues.prepare` a Measurement Projection values the files of a prepared frame through.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';

import { SessionWatcher } from '../lib/session-watcher.js';
import { createMeasurementEngine } from '../lib/measurement/engine.js';
import { createSurfaceProjection, UNKNOWN_VIEW } from '../lib/surface-projection.js';
import { createClaudeCodeMeasurementProjection } from '../lib/harness/claude-code/measurement-projection.js';
import { claudeCodeToolEvidenceProfile } from '../lib/harness/claude-code/tool-evidence-profile.js';
import { createDshMeasurementProjection } from '../lib/harness/dsh/measurement-projection.js';
import { createDshSourceDriver } from '../lib/harness/dsh/source-driver.js';
import {
  assistantMessage, compactCheckpoint, innerSealCarrier, sessionLog, toolResult, turnStart, userMessage,
} from './helpers/dsh-events.js';
import { modelPolicyFor } from '../lib/model-policy.js';
import {
  CWD, ccCallLog, ccReadResultText, ccRig, dshCallLog, dshRig, linesText, readResultText,
} from './helpers/attribution-fixtures.js';
import { chain, observationsOf } from './helpers/transcript-fixtures.js';

const A = '/repo/a.js';
const B = '/repo/b.js';
const A_LINES = ['const a = 1;', 'const b = 2;', 'const c = 3;'];
const B_LINES = ['export const b = 2;', 'export const c = 3;'];
const FILES = { [A]: linesText(A_LINES), [B]: linesText(B_LINES) };

// A harness's side of the rig: the interpreters its watcher is composed with, the Measurement Projection factory, and the frames of a log of two reads, a over b.
const claudeCode = {
  name: 'claude-code',
  rewinds: false,
  rig: () => ccRig({ files: FILES }),
  skillPayload: () => claudeCodeToolEvidenceProfile.skillPayloadCounts,
  measurement: (rig, resolveModelPolicy, valuation) => createClaudeCodeMeasurementProjection({
    resolveModelPolicy, ...rig.interpreters, ...valuation,
  }),
  frames() {
    const { entries, cuts } = ccCallLog([
      { name: 'Read', input: { file_path: A }, content: ccReadResultText(A_LINES) },
      { name: 'Read', input: { file_path: B }, content: ccReadResultText(B_LINES) },
    ]);
    const observations = observationsOf(chain(entries));
    const bounds = [...cuts, entries.length];
    return bounds.map((bound, at) => ({
      transition: 'append',
      batches: [observations.filter(({ sourceOrdinal }) => sourceOrdinal <= bound && (at === 0 || sourceOrdinal > bounds[at - 1]))],
      sourceObserved: true,
      captureMode: 'live',
    }));
  },
};

const dsh = {
  name: 'dsh',
  rewinds: true,
  rig: () => dshRig({ files: FILES }),
  skillPayload: () => null,
  measurement: (rig, resolveModelPolicy, valuation) => createDshMeasurementProjection({
    resolveModelPolicy, ...rig.interpreters, ...valuation,
  }),
  frames() {
    const { events } = dshCallLog([
      { name: 'read', args: { file_path: A }, text: readResultText(A, A_LINES) },
      { name: 'read', args: { file_path: B }, text: readResultText(B, B_LINES) },
    ]);
    const driver = createDshSourceDriver({ sessionId: 'sid-view', onDiagnostics: () => {} });
    const frames = [driver.install([])];
    driver.drain();
    for (const event of events) {
      const frame = driver.feed(event);
      if (frame !== null) frames.push(frame);
    }
    return frames;
  },
};

const KITS = [claudeCode, dsh];

const holdsUse = frame => frame.batches.flat().some(({ type }) => type === 'tool-use');
const holdsResult = frame => frame.batches.flat().some(({ type }) => type === 'tool-result');

// The store a watcher keeps records in: it recalls what it was given and keeps what it is offered, and each can be made to throw.
function makeStore({ recallThrows = false } = {}) {
  const store = {
    recalls: [],
    kept: [],
    recallAttribution(sessionId, toolUseId) {
      store.recalls.push({ sessionId, toolUseId });
      if (recallThrows) throw new Error('database is locked');
      return null;
    },
    rememberAttribution(sessionId, toolUseId, record) { store.kept.push({ sessionId, toolUseId, record }); },
    archiveSegmentProfile: () => ({ status: 'archived' }),
    archiveSegmentTelemetry: () => ({ status: 'complete' }),
    findPendingHandoffsByProject: () => ({ status: 'none' }),
    deliverHandoffByToken: () => null,
    listTurnNotes: () => [],
    upsertTurnNotes: () => {},
  };
  return store;
}

// A real watcher over a harness's pieces, and what was asked of it: how often the surface staged, the measurement projected and the Engine ingested, and the faults it is
// told to commit. `faults.deferNext` is the `{ wait, settle }` the next `lazyValues.prepare` of the Measurement Projection answers with, the point of a prepared frame
// that values a file waiting on it; `faults.onIngest` runs in the Engine's `ingest`, which is what a synchronous reader inside the application of a frame is.
function build(kit, { sessionId = 'sid-view', store = makeStore() } = {}) {
  const rig = kit.rig();
  const asked = { staged: 0, measured: 0, ingested: 0, surfaces: [] };
  const faults = { interpretCall: false, ingestAt: null, deferNext: null, onProject: null, onIngest: null };
  const interpreter = {
    interpretCall: (...args) => {
      if (faults.interpretCall) throw new Error('interpreter fault');
      return rig.interpreter.interpretCall(...args);
    },
    completeCall: (...args) => rig.interpreter.completeCall(...args),
  };
  // The files of a prepared frame are valued through `lazyValues.prepare`: the rig's own valuation, which needs no grammar, unless a test arms `deferNext`.
  const valuation = {
    valueFiles: rig.valueFiles,
    lazyValues: {
      warm() {},
      prepare(request) {
        const controlled = faults.deferNext;
        faults.deferNext = null;
        return controlled ?? { wait: null, settle: () => rig.valueFiles(request) };
      },
    },
  };
  const watcher = new SessionWatcher({
    sessionId,
    sourceLocator: sessionId,
    projectId: CWD,
    projectRoot: CWD,
    turnNotesRoot: '/state/turn-notes',
    handoffComposition: {},
    loaderVersion: '1.0.0',
    store,
    dialogueSource: { read: async () => ({ status: 'unavailable', observations: [] }) },
    dialogueProjection: {},
    createEngine: ({ resolveModelPolicy }) => {
      const engine = createMeasurementEngine({ resolveModelPolicy });
      return new Proxy(engine, {
        get(target, property) {
          if (property === 'ingest') {
            return (records) => {
              asked.ingested += 1;
              faults.onIngest?.();
              if (faults.ingestAt !== null && asked.ingested === faults.ingestAt) throw new Error('engine fault');
              return target.ingest(records);
            };
          }
          const member = target[property];
          return typeof member === 'function' ? member.bind(target) : member;
        },
      });
    },
    createSurfaceProjection: (locator, { recall }) => {
      asked.surfaces.push({ locator, recall });
      const inner = createSurfaceProjection({
        scope: 'session-watcher', interpreter, skillPayload: kit.skillPayload(rig), sessionCwd: CWD, recall: recall ?? undefined,
      });
      return { current: inner.current, stage: (frame) => { asked.staged += 1; return inner.stage(frame); } };
    },
    createMeasurementProjection: (_locator, resolveModelPolicy) => new Proxy(kit.measurement(rig, resolveModelPolicy, valuation), {
      get(target, property) {
        if (property === 'project') {
          return (observation, frameCtx) => {
            asked.measured += 1;
            faults.onProject?.(observation);
            return target.project(observation, frameCtx);
          };
        }
        const member = target[property];
        return typeof member === 'function' ? member.bind(target) : member;
      },
    }),
    modelPolicyFor,
    now: () => 1000,
  });
  return { watcher, asked, faults, store, frames: kit.frames() };
}

const heldPathsOf = view => [...view.heldPaths().keys()].sort();

// A watcher that has applied the frames before the one that issues the second read, so its view holds a.js; and that frame, the one the tests fail: it carries the point at
// which a.js is valued, which a prepared frame values through `lazyValues.prepare`.
function readyToFail(kit, options) {
  const built = build(kit, options);
  const at = built.frames.findLastIndex(holdsUse);
  assert.ok(at > 0, 'the frames end with a frame that issues the second read');
  for (const frame of built.frames.slice(0, at)) built.watcher.applyHarnessFrame(frame);
  assert.deepEqual(heldPathsOf(built.watcher.surfaceView()), [A], 'a.js is held before the frame');
  return { ...built, failing: built.frames[at], later: built.frames.slice(at + 1) };
}

// The frame that rebuilds a source over `batches`: a replace, as a Source that was rebuilt makes it; a rotate is the same over another session.
const replaceOf = (batches, over = {}) => ({
  transition: 'replace', sourceLocator: 'sid-view', batches, sourceObserved: true, captureMode: 'replay', ...over,
});
const rotateOf = (batches, over = {}) => ({
  transition: 'rotate', sessionId: 'sid-next', sourceLocator: 'sid-next', batches, sourceObserved: true, captureMode: 'live', ...over,
});

for (const kit of KITS) {
  describe(`${kit.name}: the view of the surface`, () => {
    test('the first view is the known view of an empty surface', () => {
      const { watcher } = build(kit);
      const view = watcher.surfaceView();
      assert.equal(view.known, true);
      assert.deepEqual(heldPathsOf(view), []);
    });

    test('a frame applied at once shows its view when the application ends, and a frame prepared shows it at the commit alone', () => {
      const direct = build(kit);
      const prepared = build(kit);
      const at = direct.frames.findIndex(holdsResult);
      for (const frame of direct.frames.slice(0, at)) {
        direct.watcher.applyHarnessFrame(frame);
        prepared.watcher.applyHarnessFrame(frame);
      }
      const before = direct.watcher.surfaceView();
      assert.equal(before.heldOf(A), null);

      direct.watcher.applyHarnessFrame(direct.frames[at]);
      assert.notEqual(direct.watcher.surfaceView(), before, 'the frame applied at once replaced the view');
      assert.deepEqual(heldPathsOf(direct.watcher.surfaceView()), [A]);

      const early = prepared.watcher.surfaceView();
      const plan = prepared.watcher.prepareHarnessFrame(prepared.frames[at]);
      assert.equal(prepared.watcher.surfaceView(), early, 'a frame prepared and not committed leaves the view');
      assert.equal(plan.wait, null);
      plan.commit();
      assert.notEqual(prepared.watcher.surfaceView(), early, 'the commit replaced the view');
      assert.deepEqual(heldPathsOf(prepared.watcher.surfaceView()), [A]);
    });

    test('a prepared frame whose point waits for a grammar leaves the view as it was until the commit, the arrival of what it waited for included', async () => {
      const { watcher, faults, failing } = readyToFail(kit);
      const early = watcher.surfaceView();
      let arrive;
      faults.deferNext = { wait: () => new Promise((resolve) => { arrive = resolve; }), settle: () => [] };

      const plan = watcher.prepareHarnessFrame(failing);
      assert.ok(plan.wait instanceof Promise, 'the point that values a.js waits');
      assert.equal(watcher.surfaceView(), early, 'in flight');
      arrive();
      await plan.wait;
      assert.equal(watcher.surfaceView(), early, 'settled and not committed');
      plan.commit();
      assert.equal(watcher.surfaceView().known, true);
      assert.notEqual(watcher.surfaceView(), early, 'the commit replaced the view');
    });

    test('a frame the segment closing drops leaves the view, and the source takes the frames after it', () => {
      const { watcher, asked, faults, failing } = readyToFail(kit);
      const early = watcher.surfaceView();
      faults.deferNext = { wait: () => new Promise(() => {}), settle: () => [] };
      const plan = watcher.prepareHarnessFrame(failing);
      assert.ok(plan.wait instanceof Promise);
      watcher.closeCurrentSegment();
      assert.equal(watcher.surfaceView(), early, 'the dropped frame is no failure');
      assert.throws(() => plan.commit(), /not the frame prepared/);
      const staged = asked.staged;
      watcher.applyHarnessFrame(failing);
      assert.equal(asked.staged, staged + 1, 'the next frame is staged');
      assert.equal(watcher.surfaceView().known, true);
      assert.notEqual(watcher.surfaceView(), early);
    });
  });

  describe(`${kit.name}: a rebuild publishes the view with its frame and no sooner`, () => {
    // A reader in the Engine's `ingest` is a reader inside the application of the frame: it sees the view as the last frame applied left it.
    const REBUILDS = [['replace', replaceOf], ['rotate', rotateOf]];
    for (const [name, rebuildOf] of REBUILDS) {
      for (const path of ['applied at once', 'prepared and committed']) {
        test(`a ${name} over batches, ${path}, leaves the old view to a reader while its batches reach the Engine`, () => {
          const { watcher, faults, frames } = build(kit);
          for (const frame of frames) watcher.applyHarnessFrame(frame);
          const before = watcher.surfaceView();
          assert.deepEqual(heldPathsOf(before), [A, B]);
          const frame = rebuildOf(frames.flatMap(({ batches }) => batches));
          const seen = [];
          faults.onIngest = () => seen.push(watcher.surfaceView());

          if (path === 'applied at once') watcher.applyHarnessFrame(frame);
          else watcher.prepareHarnessFrame(frame).commit();

          assert.ok(seen.length > 0, 'the batches reached the Engine');
          assert.ok(seen.every(view => view === before), 'every reader inside the application saw the view before the frame');
          assert.notEqual(watcher.surfaceView(), before, 'the application published its own');
          assert.deepEqual(heldPathsOf(watcher.surfaceView()), [A, B]);
        });
      }

      test(`a ${name} that restores a failed source leaves the view unknown to a reader until its own is published`, () => {
        const built = readyToFail(kit);
        const { watcher, faults, frames } = built;
        faults.interpretCall = true;
        assert.throws(() => watcher.applyHarnessFrame(built.failing), /interpreter fault/);
        faults.interpretCall = false;
        assert.equal(watcher.surfaceView(), UNKNOWN_VIEW);
        const seen = [];
        faults.onIngest = () => seen.push(watcher.surfaceView());

        watcher.applyHarnessFrame(rebuildOf(frames.flatMap(({ batches }) => batches)));

        assert.ok(seen.length > 0, 'the batches reached the Engine');
        assert.ok(seen.every(view => view === UNKNOWN_VIEW), 'the source was unknown to every reader inside the application');
        assert.equal(watcher.surfaceView().known, true);
      });
    }
  });

  describe(`${kit.name}: a frame that fails`, () => {
    // The exits a frame can be lost at; each leaves the watcher with the failing frame applied in part or not at all.
    const EXITS = [
      ['the surface cannot stage it, when the frame is prepared', {
        run(built) {
          built.faults.interpretCall = true;
          assert.throws(() => built.watcher.prepareHarnessFrame(built.failing), /interpreter fault/);
          built.faults.interpretCall = false;
        },
      }],
      ['the surface cannot stage it, when the frame is applied at once', {
        run(built) {
          built.faults.interpretCall = true;
          assert.throws(() => built.watcher.applyHarnessFrame(built.failing), /interpreter fault/);
          built.faults.interpretCall = false;
        },
      }],
      ['the wait of a point that needed a grammar rejects', {
        async run(built) {
          built.faults.deferNext = { wait: () => Promise.reject(new Error('grammar fault')), settle: () => [] };
          const plan = built.watcher.prepareHarnessFrame(built.failing);
          assert.equal(built.watcher.surfaceView().known, true, 'the wait is in flight');
          await assert.rejects(plan.wait, /grammar fault/);
        },
      }],
      ['the settling of a point that waited throws at the commit', {
        async run(built) {
          built.faults.deferNext = { wait: () => Promise.resolve(), settle() { throw new Error('settle fault'); } };
          const plan = built.watcher.prepareHarnessFrame(built.failing);
          await plan.wait;
          assert.equal(built.watcher.surfaceView().known, true, 'settled and not committed');
          assert.throws(() => plan.commit(), /settle fault/);
        },
      }],
      ['the Engine throws part way through the records of a frame applied at once', {
        run(built) {
          // The Engine takes the first record and refuses the second of the frame.
          built.faults.ingestAt = built.asked.ingested + 2;
          assert.throws(() => built.watcher.applyHarnessFrame(built.failing), /engine fault/);
          assert.ok(built.asked.ingested >= built.faults.ingestAt, 'the Engine had taken the record before it');
        },
      }],
      ['the Engine throws part way through the records of a frame committed', {
        run(built) {
          const plan = built.watcher.prepareHarnessFrame(built.failing);
          assert.equal(built.watcher.surfaceView().known, true, 'prepared and not committed');
          built.faults.ingestAt = built.asked.ingested + 2;
          assert.throws(() => plan.commit(), /engine fault/);
          assert.ok(built.asked.ingested >= built.faults.ingestAt, 'the Engine had taken the record before it');
        },
      }],
    ];

    for (const [name, exit] of EXITS) {
      test(`${name}: the view reads as unknown, the increments after it are refused before anything is touched, and a replace restores the surface`, async () => {
        const built = readyToFail(kit);
        const { watcher, asked } = built;
        await exit.run(built);

        assert.equal(watcher.surfaceView(), UNKNOWN_VIEW);
        assert.equal(watcher.surfaceView().known, false);
        assert.equal(watcher.surfaceView().heldOf(A), null, 'unknown is no empty surface');

        const touched = () => ({ staged: asked.staged, measured: asked.measured, ingested: asked.ingested });
        const frozen = touched();
        for (const transition of ['append', 'rewind']) {
          assert.throws(() => watcher.applyHarnessFrame({ ...built.failing, transition }), /follows a frame that failed/);
          assert.throws(() => watcher.prepareHarnessFrame({ ...built.failing, transition }), /follows a frame that failed/);
          assert.deepEqual(touched(), frozen, `a refused ${transition} stages nothing, projects nothing and ingests nothing`);
          assert.equal(watcher.surfaceView(), UNKNOWN_VIEW, 'the view does not come back');
        }

        // The rebuild: the same input fed one frame at a time to a fresh source is what a replace over all of it holds.
        const twin = build(kit);
        for (const frame of twin.frames) twin.watcher.applyHarnessFrame(frame);
        watcher.applyHarnessFrame(replaceOf(built.frames.flatMap(frame => frame.batches)));
        assert.equal(watcher.surfaceView().known, true);
        assert.deepEqual(
          [...watcher.surfaceView().heldPaths()].sort(),
          [...twin.watcher.surfaceView().heldPaths()].sort(),
          'the rebuilt view is the one the frames one by one make',
        );
        assert.deepEqual(heldPathsOf(watcher.surfaceView()), [A, B]);
        const afterRebuild = asked.staged;
        watcher.applyHarnessFrame(built.later[0] ?? { ...built.failing, batches: [] });
        assert.equal(asked.staged, afterRebuild + 1, 'the increments are taken again');
      });
    }

    test('a rotate restores the surface on a new session', () => {
      const built = readyToFail(kit);
      built.faults.interpretCall = true;
      assert.throws(() => built.watcher.applyHarnessFrame(built.failing), /interpreter fault/);
      built.faults.interpretCall = false;

      built.watcher.applyHarnessFrame(rotateOf([], { captureMode: 'live' }));
      assert.equal(built.watcher.surfaceView().known, true);
      assert.deepEqual(heldPathsOf(built.watcher.surfaceView()), [], 'what the old source held is not carried over');
      built.watcher.applyHarnessFrame({ ...built.failing, batches: [] });
      assert.equal(built.watcher.surfaceView().known, true);
    });

    test('a replace that fails leaves the watcher refusing increments until another rebuild', () => {
      const built = readyToFail(kit);
      const everything = built.frames.flatMap(frame => frame.batches);
      built.faults.interpretCall = true;
      assert.throws(() => built.watcher.applyHarnessFrame(replaceOf(everything)), /interpreter fault/);
      built.faults.interpretCall = false;
      assert.equal(built.watcher.surfaceView(), UNKNOWN_VIEW);
      assert.throws(() => built.watcher.applyHarnessFrame({ ...built.failing, batches: [] }), /follows a frame that failed/);
      built.watcher.applyHarnessFrame(replaceOf(everything));
      assert.equal(built.watcher.surfaceView().known, true);
    });
  });

  describe(`${kit.name}: a call into the watcher that is no frame failure`, () => {
    // The nested calls a synchronous reader inside the work of a frame can make: a frame to apply and a frame to prepare. Each is refused where it is made.
    function nestedCalls(watcher, frame, into) {
      for (const call of [() => watcher.applyHarnessFrame(frame), () => watcher.prepareHarnessFrame(frame)]) {
        try { call(); into.push('taken'); } catch (error) { into.push(error.message); }
      }
    }
    const REFUSED = ['session watcher invariant: reentrant applyHarnessFrame is not supported', 'session watcher invariant: reentrant applyHarnessFrame is not supported'];

    test('a frame nested in the application of one, in its preparation or in the settling of its point is refused, and the outer frame lands as it would have alone', async () => {
      // What the frames leave the view holding with nothing nested.
      const twin = readyToFail(kit);
      twin.watcher.applyHarnessFrame(twin.failing);
      const alone = heldPathsOf(twin.watcher.surfaceView());
      for (const where of ['application', 'preparation', 'settling']) {
        const built = readyToFail(kit);
        const { watcher, faults, failing, asked } = built;
        const early = watcher.surfaceView();
        const nested = [];
        const staged = asked.staged;
        let result;

        if (where === 'application') {
          faults.onProject = () => { faults.onProject = null; nestedCalls(watcher, failing, nested); };
          result = watcher.applyHarnessFrame(failing);
        } else if (where === 'preparation') {
          faults.onProject = () => { faults.onProject = null; nestedCalls(watcher, failing, nested); };
          const plan = watcher.prepareHarnessFrame(failing);
          assert.equal(watcher.surfaceView(), early);
          result = plan.commit();
        } else {
          faults.deferNext = { wait: () => Promise.resolve(), settle: () => { nestedCalls(watcher, failing, nested); return []; } };
          const plan = watcher.prepareHarnessFrame(failing);
          await plan.wait;
          result = plan.commit();
        }

        assert.deepEqual(nested, REFUSED, `${where}: both nested calls are refused`);
        assert.equal(asked.staged, staged + 1, `${where}: the refused calls staged nothing`);
        assert.equal(watcher.surfaceView().known, true, `${where}: a misuse stops no view`);
        assert.deepEqual(heldPathsOf(watcher.surfaceView()), alone, `${where}: the outer frame published its own`);
        assert.equal(typeof result.changed, 'boolean');
        watcher.applyHarnessFrame(built.later[0] ?? { ...failing, batches: [] });
        assert.equal(watcher.surfaceView().known, true, `${where}: the frames after a misuse are taken`);
      }
    });

    test('a second frame while one is prepared and a commit of a plan that is not the one prepared each throw and leave the view and the later frames alone', () => {
      const built = readyToFail(kit);
      const { watcher, failing, asked } = built;
      const empty = { ...failing, batches: [] };
      const staged = asked.staged;
      const plan = watcher.prepareHarnessFrame(empty);
      const view = watcher.surfaceView();
      assert.throws(() => watcher.prepareHarnessFrame(failing), /prepared frame/);
      assert.throws(() => watcher.applyHarnessFrame(failing), /prepared frame/);
      assert.equal(watcher.surfaceView(), view);
      assert.equal(asked.staged, staged + 1, 'the refused calls staged nothing');

      // A plan that is not the one prepared: the first was dropped by the close, the second is the one waiting.
      watcher.closeCurrentSegment();
      const second = watcher.prepareHarnessFrame(empty);
      assert.throws(() => plan.commit(), /not the frame prepared/);
      assert.equal(watcher.surfaceView(), view);
      second.commit();
      assert.throws(() => second.commit(), /not the frame prepared/);
      assert.equal(watcher.surfaceView().known, true);
    });
  });

  describe(`${kit.name}: the surface of a rebuilt source`, () => {
    test('a replace and a rotate build the surface again with the locator and the recall of the session they name, and what the old source held is not carried over', () => {
      const built = build(kit);
      for (const frame of built.frames) built.watcher.applyHarnessFrame(frame);
      assert.deepEqual(heldPathsOf(built.watcher.surfaceView()), [A, B]);
      const base = built.asked.surfaces.length;
      assert.equal(typeof built.asked.surfaces.at(-1).recall, 'function');

      built.watcher.applyHarnessFrame(replaceOf([]));
      assert.deepEqual(heldPathsOf(built.watcher.surfaceView()), []);
      assert.equal(built.asked.surfaces.length, base + 1);

      built.watcher.applyHarnessFrame(replaceOf(built.frames.flatMap(frame => frame.batches)));
      built.watcher.applyHarnessFrame(rotateOf([]));
      assert.deepEqual(heldPathsOf(built.watcher.surfaceView()), []);
      assert.equal(built.asked.surfaces.length, base + 3);
      assert.equal(built.asked.surfaces.at(-1).locator, 'sid-next');
      built.asked.surfaces.at(-1).recall('toolu_probe');
      assert.deepEqual(built.store.recalls.at(-1), { sessionId: 'sid-next', toolUseId: 'toolu_probe' }, 'a rotate binds the recall to the session it names');
    });

    test('a watcher with no session builds a surface that recalls nothing', () => {
      const built = build(kit, { sessionId: null });
      assert.equal(built.asked.surfaces[0].recall, null);
    });
  });
}

// A log with a checkpoint between two reads and a carrier behind the second: the source driver answers the carrier with the rewind of the open epoch alone.
const USAGE = {
  inputTokens: 5, outputTokens: 80, totalTokens: 9_725, cacheReadTokens: 9_600, cacheWriteTokens: 40,
};

function checkpointedLog() {
  const call = (id, file) => ({ id, name: 'read', arguments: JSON.stringify({ file_path: file }) });
  const closed = [
    turnStart(), userMessage({ text: 'Read a.' }),
    assistantMessage({ step: 1, toolCalls: [call('call_a', A)], usage: USAGE }),
    toolResult({ step: 1, callId: 'call_a', text: readResultText(A, A_LINES) }),
    assistantMessage({ step: 2, text: 'Read it.', usage: USAGE }),
  ];
  const checkpoint = compactCheckpoint({ startSeq: closed[0].seq, endSeq: closed.at(-1).seq });
  const open = [
    assistantMessage({ step: 3, toolCalls: [call('call_b', B)], usage: USAGE }),
    toolResult({ step: 3, callId: 'call_b', text: readResultText(B, B_LINES) }),
    assistantMessage({ step: 4, text: 'Read both.', usage: USAGE }),
  ];
  const seal = innerSealCarrier({ sourceEventSeqs: open.slice(0, 2).map(event => event.seq) });
  return sessionLog([...closed, checkpoint, ...open, seal]);
}

describe('dsh: a rewind of the open epoch', () => {
  const framesOf = (events) => {
    const driver = createDshSourceDriver({ sessionId: 'sid-view', onDiagnostics: () => {} });
    const frames = [driver.install([])];
    driver.drain();
    for (const event of events) {
      const frame = driver.feed(event);
      if (frame !== null) frames.push(frame);
    }
    return frames;
  };

  test('takes the epoch behind the checkpoint again over the surface the source holds, builds no new one and recalls nothing of the epoch before the checkpoint', () => {
    const log = checkpointedLog();
    const frames = framesOf(log);
    const at = frames.findIndex(frame => frame.transition === 'rewind');
    assert.ok(at > 0, 'the carrier made a rewind frame');
    assert.ok(frames[at].batches.flat().every(({ type }) => type !== 'epoch-boundary'), 'the frame holds the open epoch alone');

    const built = build(dsh);
    for (const frame of frames.slice(0, at)) built.watcher.applyHarnessFrame(frame);
    assert.deepEqual(heldPathsOf(built.watcher.surfaceView()), [B], 'the checkpoint cleared a.js');
    const recalled = built.store.recalls.map(({ toolUseId }) => toolUseId);
    const surfaces = built.asked.surfaces.length;
    const staged = built.asked.staged;

    built.watcher.applyHarnessFrame(frames[at]);

    assert.equal(built.asked.surfaces.length, surfaces, 'a rewind builds no surface');
    assert.equal(built.asked.staged, staged + 1);
    const after = built.store.recalls.slice(recalled.length).map(({ toolUseId }) => toolUseId);
    assert.ok(after.length > 0 && after.every(id => id.includes('call_b')), 'only the open epoch\'s call is matched again');
    assert.ok(!after.some(id => id.includes('call_a')), 'the epoch before the checkpoint is not projected again');

    const cold = build(dsh);
    cold.watcher.applyHarnessFrame(createDshSourceDriver({ sessionId: 'sid-view', onDiagnostics: () => {} }).install(log));
    assert.deepEqual(heldPathsOf(built.watcher.surfaceView()), heldPathsOf(cold.watcher.surfaceView()),
      'the view is that of a source built over the same log at once');
    assert.deepEqual(heldPathsOf(built.watcher.surfaceView()), [B]);
  });
});

describe('the records and the diagnostics of the surface', () => {
  for (const kit of KITS) {
    test(`${kit.name}: a recall that throws is one attribution_recall_failed of the frame, and the record of the call is kept once`, () => {
      const store = makeStore({ recallThrows: true });
      const built = build(kit, { store });
      const result = built.frames.slice(0, built.frames.findIndex(holdsResult) + 1)
        .map(frame => built.watcher.applyHarnessFrame(frame));
      const diagnostics = result.flatMap(({ diagnostics: owed }) => owed).filter(({ code }) => code === 'attribution_recall_failed');

      assert.equal(diagnostics.length, 1, 'the frame owes one diagnostic');
      assert.equal(diagnostics[0].scope, 'session-watcher');
      assert.match(diagnostics[0].message, /database is locked/);
      assert.equal(store.kept.length, 1, 'the record of the call is kept once');
      assert.equal(store.recalls.length, 1, 'the surface alone asked the store, once');
    });
  }
});
