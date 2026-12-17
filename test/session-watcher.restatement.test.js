// A restatement of the Surface Projection through the real `SessionWatcher` into the real Engine: where the facts of the surface stand in a frame, what the Measurement Projection makes of them, and what the points after them settle. The rig is the DSH interpreter over an in-memory tree, a Store in memory and an Engine that lists the records it takes; the frames and the surface items are authored.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';

import { SessionWatcher } from '../lib/session-watcher.js';
import { createMeasurementEngine } from '../lib/measurement/engine.js';
import { createDshMeasurementProjection } from '../lib/harness/dsh/measurement-projection.js';
import { modelPolicyFor } from '../lib/model-policy.js';
import { openStore, closeStore } from '../lib/store.js';
import { CWD, MODEL, OTHER_MODEL, dshRig, resolveModelPolicy, watchedTree } from './helpers/attribution-fixtures.js';
import { A, B, FILES, LINES_A, LINES_B, READ_A, READ_B, callOf, item, rows, source, wrote } from './helpers/surface-frames.js';

const usage = (sourceOrdinal, stock, model = MODEL) => ({
  type: 'usage', messageId: `usage-${sourceOrdinal}`, model, usage: { input: 3, output: 4, cacheRead: stock - 100, cacheWrite: 100 },
  sourceOrdinal, sourceEntryId: String(sourceOrdinal), timestamp: 1, provenance: 'assistant',
});
const LINES_A_CHANGED = [LINES_A[0], 'export const BETA = 20;', ...LINES_A.slice(2)];
// The seal that leaves a.js in changed lines and drops b.js.
const SEAL = source(wrote(A, LINES_A_CHANGED));

function build({ files = FILES, workingTree } = {}) {
  const rig = dshRig({ files, workingTree });
  const store = openStore(':memory:');
  const ingested = [];
  const watcher = new SessionWatcher({
    sessionId: 'sid-restate', sourceLocator: 'sid-restate', projectId: CWD, projectRoot: CWD, turnNotesRoot: '/state/turn-notes',
    handoffComposition: {}, loaderVersion: '1.0.0', store,
    dialogueSource: { read: async () => ({ status: 'unavailable', observations: [] }) }, dialogueProjection: {},
    createEngine: ({ resolveModelPolicy }) => {
      const engine = createMeasurementEngine({ resolveModelPolicy });
      return new Proxy(engine, {
        get(target, property) {
          if (property === 'ingest') return (records) => { ingested.push(...records); return target.ingest(records); };
          const member = target[property];
          return typeof member === 'function' ? member.bind(target) : member;
        },
      });
    },
    createMeasurementProjection: (_locator, resolveModelPolicy, readings) => createDshMeasurementProjection({
      resolveModelPolicy, ...rig.interpreters, valueFiles: rig.valueFiles, lazyValues: rig.lazyValues, readings,
    }),
    createSurfaceProjection: rig.createSurfaceProjection,
    // The ctp of each model of the rig, with the calibration version the watcher asks of a policy.
    modelPolicyFor: (model) => {
      const policy = modelPolicyFor(model);
      return { ...policy, ctp: { ...policy.ctp, ...resolveModelPolicy(model).ctp } };
    },
    now: () => 1000,
  });
  const frame = (batches, surface = []) => ({ transition: 'append', batches, surface, sourceObserved: true, captureMode: 'live' });
  // What the Engine took while `run` applied one frame, in order.
  const recordsOf = async (run) => {
    const before = ingested.length;
    await run();
    return ingested.slice(before);
  };
  // A frame applied at once, or prepared and committed as the host does with a frame whose points may wait for a grammar.
  const apply = (batches, surface) => watcher.applyHarnessFrame(frame(batches, surface));
  const applyPrepared = async (batches, surface) => {
    const { wait, commit } = watcher.prepareHarnessFrame(frame(batches, surface));
    await wait;
    return commit();
  };
  return { watcher, store, rig, ingested, frame, recordsOf, apply, applyPrepared };
}

// The first frame of the cases: a.js read at ordinals 1–2, a point at 3, b.js read at 4–5 and a point at 6.
const OPENING = [[...callOf(READ_A, 1, 2)], [usage(3, 1000)], [...callOf(READ_B, 4, 5)], [usage(6, 1100)]];
const typesOf = records => records.map(record => record.type);


const rowOf = (watcher, path) => watcher._engine.getBucketData().paths.find(row => row.path === path);
const open = (rig, applier = 'apply') => rig[applier](OPENING);

for (const applier of ['apply', 'applyPrepared']) {
  describe(`where a restatement stands in a frame applied ${applier === 'apply' ? 'at once' : 'prepared'}`, () => {
    const place = async (t, batches, surface) => {
      const rig = build();
      t.after(() => closeStore(rig.store));
      await open(rig, applier);
      const records = await rig.recordsOf(() => rig[applier](batches, surface));
      return { rig, records };
    };
    test('ahead of the first observation of the frame its record comes first, and the file it holds is valued at the point that follows', async (t) => {
      const { records } = await place(t, [[usage(8, 1200)]], [item(7, [SEAL], { rebase: true })]);
      assert.deepEqual(typesOf(records), ['restate-resident', 'file-values', 'step']);
    });

    test('between two batches it stands after the observation it follows and ahead of the point of the batch after', async (t) => {
      const { records } = await place(t, [[usage(8, 1200)], [usage(10, 1300)]], [item(9, [SEAL], { rebase: true })]);
      assert.deepEqual(typesOf(records), ['step', 'restate-resident', 'file-values', 'step']);
    });

    test('behind the last observation it ends the frame, and the next point values the file', async (t) => {
      const { rig, records } = await place(t, [[usage(8, 1200)]], [item(8, [SEAL], { rebase: true })]);
      assert.deepEqual(typesOf(records), ['step', 'restate-resident']);
      assert.deepEqual(typesOf(await rig.recordsOf(() => rig[applier]([[usage(10, 1300)]]))), ['file-values', 'step']);
    });

    test('a frame with no observation and a restatement alone states it all the same', async (t) => {
      const { rig, records } = await place(t, [], [item(7, [SEAL], { rebase: true })]);
      assert.deepEqual(typesOf(records), ['restate-resident']);
      assert.deepEqual(records[0].removed, [B]);
      assert.deepEqual(typesOf(await rig.recordsOf(() => rig[applier]([[usage(10, 1300)]]))), ['file-values', 'step']);
    });
  });
}

const restateOf = records => records.find(record => record.type === 'restate-resident');
const tokensOf = restate => restate.resources.map(({ resourceKey, fragments }) => [resourceKey, fragments.reduce((sum, { tokens }) => sum + tokens, 0)]);
const SKILL_TDD = { name: 'skill', args: { name: 'tdd' }, text: 'TDD body', callId: 's' };

describe('what the Engine takes of a restatement', () => {
  test('one record states every resource of the fact and lists the removed one; the Engine then holds the lines of the chain and no row of the removed file', async (t) => {
    const rig = build();
    t.after(() => closeStore(rig.store));
    rig.apply(OPENING);
    const records = await rig.recordsOf(() => rig.apply([[usage(8, 1200)]], [item(8, [SEAL], { rebase: true })]));
    const restates = records.filter(record => record.type === 'restate-resident');
    assert.equal(restates.length, 1, 'the fact is stated: the premise of every comparison against a run that restates nothing');
    assert.deepEqual(restates[0].resources.map(({ resourceKey, fragments }) => [resourceKey, fragments.map(({ key }) => key)]), [[A, [1, 2, 3, 4, 5]]]);
    assert.deepEqual(restates[0].removed, [B]);
    assert.equal(rowOf(rig.watcher, B), undefined);
    assert.deepEqual(rowOf(rig.watcher, A).lineNumbers, [1, 2, 3, 4, 5]);
    assert.ok(Math.abs(rowOf(rig.watcher, A).tokens - tokensOf(restates[0])[0][1]) < 1e-9, 'the file holds the tokens the record states');
  });

  test('a Skill goes into the record and is never valued as a file, and a file the fact removes is not valued at the point that follows', async (t) => {
    const rig = build({ files: { ...FILES } });
    t.after(() => closeStore(rig.store));
    rig.apply([callOf(SKILL_TDD, 1, 2), [usage(3, 1000)], callOf(READ_B, 4, 5)]);
    const seal = { ...source(wrote(A, LINES_A)), skills: [{ name: 'tdd', text: 'TDD new body' }] };
    const records = await rig.recordsOf(() => rig.apply([[usage(8, 1200)]], [item(5, [seal], { rebase: true })]));
    assert.deepEqual(typesOf(records), ['restate-resident', 'file-values', 'step']);
    assert.deepEqual(records[0].resources.map(({ resourceKey }) => resourceKey), [A, 'skill:tdd']);
    assert.deepEqual(records[0].removed, [B]);
    assert.deepEqual(records[1].values.map(({ resourceKey }) => resourceKey), [A], 'b.js was touched by the read and removed by the seal; the Skill has no estimate');
  });

  test('a file that is held again is valued at its first point over the lines of the new base, not by the reading of the call that first held it', async (t) => {
    const rig = build();
    t.after(() => closeStore(rig.store));
    rig.apply(OPENING);
    const valued = (records, path) => records.find(record => record.type === 'file-values').values.find(({ resourceKey }) => resourceKey === path);
    const first = rig.ingested.filter(record => record.type === 'file-values').at(-1);
    const original = first.values.find(({ resourceKey }) => resourceKey === B);
    assert.ok(original, 'the premise: b.js has an estimate from its read');

    rig.apply([[usage(8, 1200)]], [item(8, [SEAL], { rebase: true })]);
    const again = source(wrote(A, LINES_A), wrote(B, LINES_B.slice(0, 1)));
    const records = await rig.recordsOf(() => rig.apply([[usage(10, 1300)]], [item(9, [again], { rebase: true })]));
    const expected = rig.rig.valueFiles({ resources: [{ resourceKey: B, lines: [1] }], ctp: resolveModelPolicy(MODEL).ctp })[0];
    assert.deepEqual(valued(records, B), expected, 'valued over the one line held, at the epoch\'s model');
    assert.notDeepEqual(valued(records, B), original);
  });
});

describe('what the restatement is priced at', () => {
  const chars = (rig, model) => rig.recordsOf(() => rig.apply(OPENING.map(batch => batch.map(observation => (observation.type === 'usage' ? { ...observation, model } : observation))).concat([[usage(8, 1200, model)]]),
    [item(8, [SEAL], { rebase: true })])).then(records => tokensOf(restateOf(records))[0][1]);

  test('by the model of the epoch\'s first point: the same fact has the tokens of the one ctp or the other', async (t) => {
    const priced = {};
    for (const model of [MODEL, OTHER_MODEL]) {
      const rig = build();
      t.after(() => closeStore(rig.store));
      priced[model] = await chars(rig, model);
    }
    assert.ok(priced[MODEL] > 0);
    assert.equal(priced[OTHER_MODEL], priced[MODEL] * 2, 'the first model has half the characters per token of the other');
  });

  test('before the epoch has a point, by the policy of no model and reading no file: a fresh session and the new epoch of a boundary alike', async (t) => {
    const pricing = build();
    t.after(() => closeStore(pricing.store));
    const priced = await chars(pricing, MODEL);
    const boundary = { type: 'epoch-boundary', sourceOrdinal: 7, sourceEntryId: '7', timestamp: 1, provenance: 'harness' };
    for (const [name, start] of [['a session with no point', null], ['a boundary after points', [OPENING]]]) {
      const tree = watchedTree(FILES);
      const rig = build({ workingTree: tree.workingTree });
      t.after(() => closeStore(rig.store));
      if (start !== null) rig.apply(OPENING);
      const readsBefore = { ...tree.calls };
      const records = await rig.recordsOf(() => rig.apply(start === null ? [] : [[boundary]], [item(7, [SEAL], { rebase: true })]));
      assert.equal(tokensOf(restateOf(records))[0][1], priced / 2, `${name}: the fallback policy takes eight characters to a token where the first model takes four`);
      assert.deepEqual(tree.calls, readsBefore, `${name}: the restatement reads no file`);
    }
  });
});

describe('the points after a restatement', () => {
  // The Engine's reading of what a run took: the rate and the position the points state.
  const readingOf = engine => ({
    g: engine.getStatus().g,
    gBar: engine.getHandoffMeasurement().measurement.gBar,
    history: engine.getHistory().map(({ L, B, x, bDefault, u, pp, g }) => ({ L, B, x, bDefault, u, pp, g })),
  });
  const FOLLOWING = [[usage(10, 1500)], [usage(12, 2600)]];

  test('the next measured point settles without a shortfall and states its rate and position by the formulas of any change of the resident, no interval skipped and none anchored again', async (t) => {
    const rig = build();
    t.after(() => closeStore(rig.store));
    rig.apply(OPENING);
    rig.apply([[usage(8, 1200)]], [item(8, [SEAL], { rebase: true })]);
    const before = rig.watcher.getHistory().length;
    assert.doesNotThrow(() => rig.apply(FOLLOWING));
    assert.equal(rig.watcher.getHistory().length, before + 2, 'every point after the restatement is a point of the history');

    // The same records with the restatement as the read of the same lines it states: what the Engine makes of the run is the same.
    const asEffect = ({ resources, removed }) => ({
      type: 'effect', access: 'read', overheadTokens: 0, spentTokens: 0,
      impacts: [
        ...resources.map(({ resourceKey, fragments }) => ({ resourceKey, mutation: { kind: 'replace-fragments', fragments } })),
        ...removed.map(resourceKey => ({ resourceKey, mutation: { kind: 'replace-fragments', fragments: [] } })),
      ],
    });
    const twin = createMeasurementEngine({ resolveModelPolicy: model => ({ ...modelPolicyFor(model), ...resolveModelPolicy(model) }) });
    const replayed = rig.ingested.map(record => (record.type === 'restate-resident' ? asEffect(record) : record));
    assert.equal(rig.ingested.filter(record => record.type === 'restate-resident').length, 1, 'the premise: a restatement is what the run states');
    twin.ingest(replayed);
    assert.deepEqual(readingOf(rig.watcher._engine), readingOf(twin));

    // Control: the resident the restatement raises is a rate the points read, so a run that restates nothing reads another.
    const none = build();
    t.after(() => closeStore(none.store));
    none.apply(OPENING);
    none.apply([[usage(8, 1200)]]);
    none.apply(FOLLOWING);
    assert.notDeepEqual(readingOf(rig.watcher._engine).history.map(({ x, u }) => [x, u]), readingOf(none.watcher._engine).history.map(({ x, u }) => [x, u]));
  });
});
