import test from 'node:test';
import assert from 'node:assert/strict';
import { createMeasurementEngine } from '../lib/measurement/engine.js';
import { RESERVED_OUTPUT, CTX_SAFETY_MARGIN } from '../lib/constants.js';
import { fileValuesAt } from './helpers/file-values.js';

// Named reads and the injected model policy. Reads derive from one Engine snapshot and the epoch model policy; the
// Engine holds no CTP, reads no file, and knows no harness tool.

const DEFAULT_POLICIES = { 'model-a': { cRatio: 10, contextCapacity: 1_000_000 } };
const FALLBACK_POLICY = { cRatio: 3, contextCapacity: 500_000 };

function makeEngine({ policies = DEFAULT_POLICIES, resolveModelPolicy } = {}) {
  return createMeasurementEngine({
    resolveModelPolicy: resolveModelPolicy ?? (modelId => policies[modelId] ?? FALLBACK_POLICY),
  });
}

const usage = (over = {}) => ({ input: 0, output: 1, cacheRead: 1000, cacheWrite: 0, ...over });
const step = (id, use = usage(), extra = {}) => ({
  type: 'step', id, model: 'model-a', timestamp: 1, usage: use, ...extra,
});
const effect = (impacts, over = {}) => ({
  type: 'effect', access: 'read', overheadTokens: 0, spentTokens: 0, impacts, ...over,
});
// The fragment key of a whole-content snapshot is a projection-local value the Engine never interprets,
// so this one is arbitrary on purpose.
const whole = (resourceKey, tokens) => ({
  resourceKey, mutation: { kind: 'replace-fragments', fragments: [{ key: 'snapshot', tokens }] },
});
const lines = (resourceKey, pairs) => ({
  resourceKey, mutation: { kind: 'merge-fragments', fragments: pairs.map(([key, tokens]) => ({ key, tokens })) },
});

test('[delta] epoch model fixes reads after a later step changes model', () => {
  const engine = makeEngine({
    policies: {
      'model-a': { cRatio: 1, contextCapacity: 1000, pricing: { input: 1 } },
      'model-b': { cRatio: 9, contextCapacity: 9000, pricing: { input: 9 } },
    },
  });
  engine.ingest([step('m1', usage(), { model: 'model-a' })]);
  engine.ingest([step('m2', usage(), { model: 'model-b' })]);
  assert.equal(engine.getStatus().cRatio, 1);
  assert.equal(engine.getStatus().model, 'model-a');
});

// The other half of the same row: the epoch model is fixed WITHIN an epoch, and an explicit epoch RESETS it.
// Without the reset half, a value that merely never changed would satisfy the first assertion — so this one
// discriminates by making the post-epoch first model differ from BOTH the pre-epoch epoch model and the
// pre-epoch latest model, and by checking the policy the reads resolve moves with it.
test('[delta] an explicit epoch resets the model that reads resolve', () => {
  const engine = makeEngine({
    policies: {
      'model-a': { cRatio: 1, contextCapacity: 1000, pricing: { input: 1 } },
      'model-b': { cRatio: 9, contextCapacity: 9000, pricing: { input: 9 } },
      'model-c': { cRatio: 5, contextCapacity: 5000, pricing: { input: 5 } },
    },
  });
  // Epoch one opens on model-a and later measures model-b, so the epoch model is fixed at model-a.
  engine.ingest([step('m1', usage(), { model: 'model-a' })]);
  engine.ingest([step('m2', usage(), { model: 'model-b' })]);
  assert.equal(engine.getStatus().model, 'model-a', 'precondition: fixed within the epoch');
  assert.equal(engine.getStatus().cRatio, 1);

  // An explicit epoch, then a first measured step on a THIRD model. Reads must follow model-c: neither the
  // old epoch model (model-a) nor the latest model of the previous epoch (model-b) may survive the boundary.
  engine.ingest([{ type: 'epoch' }]);
  engine.ingest([step('m3', usage(), { model: 'model-c' })]);
  assert.equal(engine.getStatus().model, 'model-c', 'the epoch reset the model reads resolve');
  assert.equal(engine.getStatus().cRatio, 5, 'and the policy those reads resolve moved with it');

  // Fixed again inside the NEW epoch: a later step does not move it back.
  engine.ingest([step('m4', usage(), { model: 'model-b' })]);
  assert.equal(engine.getStatus().model, 'model-c');
  assert.equal(engine.getStatus().cRatio, 5);
});

// Constructed directly rather than through `makeEngine`, which supplies the resolver: what this pins is
// the diagnosis a composition missing it gets, and the helper would supply what this case withholds.
test('an Engine constructed without a model policy resolver fails at construction and names the resolver', () => {
  assert.throws(() => createMeasurementEngine({}),
    /measurement engine invariant: resolveModelPolicy must be a function/);
});

test('the Engine exposes exactly its named operations, and getCurrentCtp is not one of them', () => {
  const engine = makeEngine();
  assert.deepEqual(Object.keys(engine).sort(), [
    'applyScores', 'closeCurrentSegment', 'getBucketData', 'getHandoffMeasurement', 'getHistory', 'getStatus', 'heldLines',
    'ingest', 'readRateLampFrame', 'readScenario', 'refreshReadPolicies', 'rewindEpoch', 'scoreCandidates', 'scoreChoices',
  ]);
  assert.equal(engine.getCurrentCtp, undefined);
});

test('a missing or invalid model policy uses the injected default for reads and segment finalization and emits a diagnostic', () => {
  const engine = makeEngine({ policies: {} });
  const result = engine.ingest([step('m1', usage(), { model: 'model-unknown' })]);
  assert.equal(result.newCalls, 1);
  assert.equal(engine.getStatus().cRatio, FALLBACK_POLICY.cRatio, 'the resolver default answers for an unknown model');
  assert.equal(result.diagnostics.length, 0, 'a resolver that answers needs no diagnostic');

  const broken = makeEngine({
    resolveModelPolicy: modelId => (modelId === null ? FALLBACK_POLICY : { cRatio: 'ten', contextCapacity: null }),
  });
  const brokenResult = broken.ingest([step('m1')]);
  assert.equal(brokenResult.newCalls, 1, 'the core transition was accepted');
  assert.equal(brokenResult.diagnostics.length, 1);
  assert.equal(brokenResult.diagnostics[0].code, 'model_policy_invalid');
  assert.equal(broken.getStatus().cRatio, FALLBACK_POLICY.cRatio);
  const [closed] = broken.closeCurrentSegment().closedSegments;
  assert.equal(closed.metrics.cRatio, FALLBACK_POLICY.cRatio, 'finalization reads the same effective policy');
});

test('resolver failure happens after the accepted core transition and never rolls measurement state back', () => {
  const engine = makeEngine({
    resolveModelPolicy: () => { throw new Error('policy source unavailable'); },
  });
  const stepResult = engine.ingest([step('m1', { input: 0, output: 2, cacheRead: 1000, cacheWrite: 0 })]);
  assert.equal(stepResult.newCalls, 1);
  assert.equal(engine.getStatus().L, 1000);
  assert.equal(engine.getStatus().cRatio, null, 'no usable policy leaves the model-dependent read unavailable');
  assert.equal(engine.getStatus().rateLamp.reliable, false);
  assert.ok(stepResult.diagnostics.some(d => d.code === 'model_policy_failed'));

  const effectResult = engine.ingest([effect([whole('r1', 400)], { spentTokens: 400 })]);
  assert.deepEqual(effectResult.newResourceKeys, ['r1']);
  assert.equal(engine.getBucketData().paths[0].tokens, 400, 'the resident mutation stands');
});

test('a bucket row states no default selection: every file is scored at A and counts in the baseline until it is scored', () => {
  const engine = makeEngine();
  engine.ingest([step('m1')]);
  engine.ingest([effect([whole('kept', 100), whole('other', 200)], { spentTokens: 300 }), fileValuesAt({ kept: 100, other: 200 }), step('m2', usage({ cacheRead: 1300 }))]);
  const bucket = engine.getBucketData();
  assert.deepEqual(bucket.paths.map(row => [row.path, row.tier]), [['other', 'A'], ['kept', 'A']]);
  assert.equal(bucket.bDefault, 1000 + 300);
  for (const row of bucket.paths) {
    for (const member of ['defaultSelected', 'defaultDiscardReason', 'userOverride']) assert.equal(member in row, false, `${row.path} carries no ${member}`);
  }

  assert.deepEqual(engine.applyScores({ other: 'N' }), { changed: true, rejected: [] });
  assert.equal(engine.getBucketData().bDefault, 1000 + 100);
});

test('applyScores reports what it refused and what it changed', () => {
  const engine = makeEngine();
  engine.ingest([step('m1')]);
  engine.ingest([effect([whole('kept', 100)], { spentTokens: 100 }), fileValuesAt({ kept: 100 }), step('m2', usage({ cacheRead: 1100 }))]);

  const result = engine.applyScores({ kept: 'maybe', missing: 'A', '': 'N' });
  assert.equal(result.changed, false, 'a batch with an entry refused changes nothing');
  assert.deepEqual(result.rejected, [
    { code: 'invalid_tier', key: 'kept', value: 'maybe' },
    { code: 'unknown_resource', key: 'missing', value: 'A' },
    { code: 'unknown_resource', key: '', value: 'N' },
  ]);
  assert.equal(engine.getBucketData().paths[0].tier, 'A');

  assert.deepEqual(engine.applyScores({ kept: 'R' }), { changed: true, rejected: [] });
  assert.deepEqual(engine.applyScores({ kept: 'R' }), { changed: false, rejected: [] }, 'an identical tier is no change');
  assert.throws(() => engine.applyScores(null), /invariant/);
});

test('a batch is a local update over the epoch\'s tiers, and an epoch clears them', () => {
  const engine = makeEngine();
  engine.ingest([step('m1')]);
  engine.ingest([effect([whole('a', 100), whole('b', 200)], { spentTokens: 300 }), fileValuesAt({ a: 100, b: 200 }), step('m2', usage({ cacheRead: 1300 }))]);

  engine.applyScores({ a: 'N' });
  engine.applyScores({ b: 'N' });
  assert.equal(engine.getBucketData().bDefault, 1000, 'the second batch left the first one\'s tier');
  engine.applyScores({ a: 'A' });
  assert.equal(engine.getBucketData().paths.find(p => p.path === 'a').tier, 'A');
  assert.equal(engine.getBucketData().bDefault, 1100, 'an explicit A is the default again');

  engine.ingest([{ type: 'epoch' }]);
  engine.ingest([step('m3')]);
  engine.ingest([effect([whole('b', 200)], { spentTokens: 200 }), fileValuesAt({ b: 200 }), step('m4', usage({ cacheRead: 1200 }))]);
  assert.equal(engine.getBucketData().paths.find(p => p.path === 'b').tier, 'A', 'the tiers are current-epoch state');
  assert.equal(engine.getBucketData().bDefault, 1200);
});

test('refreshReadPolicies reports changed only when a read the model policy decides changes', () => {
  let cRatio = 10;
  const engine = makeEngine({
    resolveModelPolicy: () => ({ cRatio, contextCapacity: 1_000_000 }),
  });
  engine.ingest([step('m1')]);
  engine.ingest([effect([whole('r1', 400)], { spentTokens: 400 })]);

  assert.deepEqual(engine.refreshReadPolicies(), { changed: false, diagnostics: [] });

  cRatio = 12.5;
  assert.equal(engine.refreshReadPolicies().changed, true);
  assert.equal(engine.getStatus().cRatio, 12.5);
  assert.equal(engine.refreshReadPolicies().changed, false);
});

test('getBucketData exposes pure re-reads with detached line numbers and snapshot state', () => {
  const engine = makeEngine();
  engine.ingest([step('m1')]);
  engine.ingest([effect([whole('r1', 300)], { spentTokens: 300 })]);
  engine.ingest([effect([whole('r1', 300)], { spentTokens: 300 })]);
  engine.ingest([effect([whole('r1', 300)], { spentTokens: 300 })]);
  engine.ingest([effect([lines('r2', [[4, 10], [2, 20]])], { spentTokens: 30 })]);

  const bucket = engine.getBucketData();
  const first = bucket.paths.find(p => p.path === 'r1');
  assert.equal(first.pureRereads, 2);
  assert.equal(first.fullSnapshot, true);
  assert.deepEqual(first.lineNumbers, []);
  const second = bucket.paths.find(p => p.path === 'r2');
  assert.equal(second.pureRereads, 0);
  assert.equal(second.fullSnapshot, false);
  assert.deepEqual(second.lineNumbers, [2, 4]);

  first.lineNumbers.push(99);
  first.pureRereads = 0;
  const reread = engine.getBucketData();
  assert.equal(reread.paths.find(p => p.path === 'r1').pureRereads, 2);
  assert.deepEqual(reread.paths.find(p => p.path === 'r2').lineNumbers, [2, 4]);
});

test('getHandoffMeasurement returns its complete detached shape from the same snapshot the status read uses', () => {
  const engine = makeEngine();
  engine.ingest([step('m1', { input: 0, output: 1, cacheRead: 1000, cacheWrite: 0 })]);
  engine.ingest([effect([lines('r1', [[2, 200], [1, 100]])], { spentTokens: 300 })]);
  engine.ingest([effect([whole('r2', 50)], { spentTokens: 50 })]);

  const status = engine.getStatus();
  const measurement = engine.getHandoffMeasurement();
  assert.deepEqual(measurement, {
    segment: 0,
    turnSeq: 1,
    epochModel: 'model-a',
    measurement: {
      // One measured step and no settled interval, so the fold's rate is still zero beside the smoothed g.
      L: status.L, B: status.B, bDefault: status.bDefault, g: status.g, gBar: 0, mf: status.mf, br: status.br,
      u: status.u, pp: status.pp,
      x: status.x, dhat: status.dhat, cRatio: status.cRatio, dead: 1000, sessionFloor: 1000,
    },
    paths: [
      { path: 'r1', tokens: 300, lastTurn: 1, fullSnapshot: false, lineNumbers: [1, 2] },
      { path: 'r2', tokens: 50, lastTurn: 1, fullSnapshot: true, lineNumbers: [] },
    ],
  });

  measurement.paths.push({ path: 'poison', tokens: 1 });
  measurement.measurement.dead = -1;
  assert.equal(engine.getHandoffMeasurement().paths.length, 2);
  assert.equal(engine.getHandoffMeasurement().measurement.dead, 1000);
});

test('the Engine is the single authority for both the epoch model and the current epoch latest measured model', () => {
  const engine = makeEngine({
    policies: { 'model-a': { cRatio: 10, contextCapacity: 1_000_000 }, 'model-b': { cRatio: 4, contextCapacity: 200_000 } },
  });
  engine.ingest([step('m1', usage(), { model: 'model-a' })]);
  engine.ingest([step('m2', usage({ cacheRead: 2000 }), { model: 'model-b' })]);

  assert.equal(engine.getStatus().model, 'model-a');
  assert.equal(engine.getStatus().latestMeasuredModel, 'model-b');
  assert.equal(engine.getHandoffMeasurement().epochModel, 'model-a');
  assert.equal(engine.getStatus().rateLamp.L_cap, 1_000_000 - RESERVED_OUTPUT - CTX_SAFETY_MARGIN,
    'context capacity follows the epoch model too');

  const [closed] = engine.closeCurrentSegment().closedSegments;
  assert.equal(closed.epochModel, 'model-a');
  assert.equal(engine.getStatus().latestMeasuredModel, null, 'the latest measured model is current-epoch state');

  engine.ingest([step('m3', usage(), { model: 'model-b' })]);
  assert.equal(engine.getStatus().model, 'model-b');
  assert.equal(engine.getStatus().latestMeasuredModel, 'model-b');
});

test('readRateLampFrame carries one coherent status, progress, and sample snapshot and no mutable internals', () => {
  const engine = makeEngine();
  engine.ingest([step('m1', usage({ cacheRead: 10_000 }))]);
  engine.ingest([{ type: 'turn-boundary' }]);
  engine.ingest([step('m2', usage({ cacheRead: 14_000 }))]);

  const frame = engine.readRateLampFrame(0);
  assert.deepEqual(Object.keys(frame).sort(), ['foldedCallSeq', 'progress', 'samples', 'status', 'turnSeq']);
  assert.equal(frame.streamRevision, undefined, 'stream continuity is process-local to the application');
  assert.deepEqual(frame.status, engine.getStatus().rateLamp);
  assert.deepEqual(frame.progress, { segment: 0, measuredCalls: 2, sinceFoldedSeq: 0 });
  assert.equal(frame.turnSeq, 2);
  assert.equal(frame.foldedCallSeq, 2);
  assert.deepEqual(frame.samples.map(s => [s.seq, s.turnSeq, s.L_read, s.reliable]), [
    [1, 1, 10_000, true],
    [2, 2, 14_000, true],
  ]);
  assert.equal(frame.samples[0].deltaW, null, 'the first frame of the segment prices no interval');
  assert.ok(Number.isFinite(frame.samples[1].deltaW) && Number.isFinite(frame.samples[1].mf));

  assert.deepEqual(engine.readRateLampFrame(1).samples.map(s => s.seq), [2]);
  assert.deepEqual(engine.readRateLampFrame(2).samples, []);

  frame.status.reliable = false;
  frame.progress.measuredCalls = 99;
  frame.samples[0].L_read = -1;
  const reread = engine.readRateLampFrame(0);
  assert.equal(reread.status.reliable, true);
  assert.equal(reread.progress.measuredCalls, 2);
  assert.equal(reread.samples[0].L_read, 10_000);

  const unreliable = makeEngine();
  unreliable.ingest([step('n1', { input: 0, output: 1, cacheRead: 0, cacheWrite: 0 })]);
  const cold = unreliable.readRateLampFrame(0);
  assert.equal(cold.status.reliable, false);
  assert.equal(cold.status.unavailableReason, 'insufficient_data');
  assert.deepEqual(cold.samples.map(s => [s.seq, s.reliable, s.unavailableReason]), [[1, false, 'insufficient_data']]);
});

test('readRateLampFrame asked for the first calls of the segment reads those samples alone, its cursor ends at the last of them, and the status is the whole path\'s', () => {
  const engine = makeEngine();
  for (const [id, cacheRead] of [['m1', 10_000], ['m2', 14_000], ['m3', 18_000], ['m4', 22_000]]) engine.ingest([step(id, usage({ cacheRead }))]);

  const whole = engine.readRateLampFrame(0);
  const frame = engine.readRateLampFrame(0, 2);
  assert.deepEqual(Object.keys(frame).sort(), ['foldedCallSeq', 'progress', 'qualified', 'samples', 'status', 'turnSeq']);
  assert.equal(frame.qualified, true);
  assert.equal(whole.qualified, undefined, 'a read nobody qualified says nothing of it');
  assert.deepEqual(frame.samples, whole.samples.slice(0, 2));
  assert.equal(frame.foldedCallSeq, 2, 'the cursor stops where the qualified calls do, not at the segment\'s tail');
  assert.equal(whole.foldedCallSeq, 4);
  assert.deepEqual(frame.status, whole.status, 'the lamp reads the whole path whatever the budget counts');
  assert.equal(frame.turnSeq, whole.turnSeq);

  assert.deepEqual(engine.readRateLampFrame(1, 2).samples.map(s => s.seq), [2]);
  assert.deepEqual(engine.readRateLampFrame(2, 2).samples, []);
  assert.deepEqual(engine.readRateLampFrame(0, 9).samples, whole.samples, 'more qualified calls than the segment holds is the whole segment');
  const none = engine.readRateLampFrame(0, 0);
  assert.deepEqual([none.qualified, none.samples, none.foldedCallSeq], [true, [], 0], 'no call qualified: nothing to read, and the cursor stays before the first');
});

test('readRateLampFrame\'s qualified cursor sits before the first call of a segment a later epoch opened', () => {
  const engine = makeEngine();
  engine.ingest([step('m1', usage({ cacheRead: 10_000 })), step('m2', usage({ cacheRead: 14_000 }))]);
  engine.ingest([{ type: 'epoch' }]);
  assert.equal(engine.readRateLampFrame(0, 0).foldedCallSeq, 2, 'an empty segment has consumed what the Engine has folded');
  engine.ingest([step('m3', usage({ cacheRead: 11_000 })), step('m4', usage({ cacheRead: 15_000 })), step('m5', usage({ cacheRead: 19_000 }))]);
  const frame = engine.readRateLampFrame(0, 2);
  assert.deepEqual(frame.samples.map(s => s.seq), [3, 4]);
  assert.equal(frame.foldedCallSeq, 4);
  assert.equal(engine.readRateLampFrame(0, 0).foldedCallSeq, 2, 'the first call of the segment is seq 3');
});

test('heldLines lists every resource\'s line keys whatever their tokens, a resource of empty lines included, and an epoch clears them', () => {
  const engine = makeEngine();
  engine.ingest([
    step('m1'),
    effect([lines('/r/a.txt', [[3, 5], [1, 4]]), lines('/r/blank.txt', [[1, 0], [2, 0]])]),
  ]);
  assert.deepEqual(engine.heldLines(), new Map([['/r/a.txt', [1, 3]], ['/r/blank.txt', [1, 2]]]));
  assert.ok(!engine.getBucketData().paths.some(row => row.path === '/r/blank.txt'), 'the bucket rows leave the file of empty lines out');
  engine.ingest([{ type: 'epoch' }]);
  assert.deepEqual(engine.heldLines(), new Map());
});
