import test from 'node:test';
import assert from 'node:assert/strict';
import { createMeasurementEngine } from '../lib/measurement/engine.js';
import { fileValuesAt } from './helpers/file-values.js';

// The `restate-resident` record at the Engine Interface: the held lines of the listed resources are replaced by the
// given ones, and a removed resource leaves the ledger. A restatement is neutral toward reads, writes, spend and touches,
// and the resident growth it states joins what the next measured point settles. Every input is a plain record literal.

function makeEngine(cRatio = 10) {
  return createMeasurementEngine({
    resolveModelPolicy: () => ({ cRatio, contextCapacity: 1_000_000 }),
  });
}

const step = (id, use, extra = {}) => ({
  type: 'step', id, model: 'model-a', timestamp: 1, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, ...use }, ...extra,
});
const stock = (id, cacheRead, over = {}) => step(id, { cacheRead, ...over });
const effect = (impacts, over = {}) => ({
  type: 'effect', access: 'read', overheadTokens: 0, spentTokens: 0, impacts, ...over,
});
const whole = (resourceKey, tokens) => ({
  resourceKey, mutation: { kind: 'replace-fragments', fragments: [{ key: 'snapshot', tokens }] },
});
const lines = (resourceKey, pairs) => ({
  resourceKey, mutation: { kind: 'merge-fragments', fragments: pairs.map(([key, tokens]) => ({ key, tokens })) },
});
const adjust = (resourceKey, deltaTokens) => ({ resourceKey, mutation: { kind: 'adjust-total', deltaTokens } });
const held = (resourceKey, pairs) => ({ resourceKey, fragments: pairs.map(([key, tokens]) => ({ key, tokens })) });
const restate = (resources, removed = []) => ({ type: 'restate-resident', resources, removed });
const residual = (groupKey, weight = 1) => ({
  type: 'residual', groupKey, weight, hadError: false, meta: { kind: 'bash' },
});
const row = (engine, path) => engine.getBucketData().paths.find(p => p.path === path);
const comparable = (engine) => ({
  g: engine.getStatus().g,
  gBar: engine.getHandoffMeasurement().measurement.gBar,
  history: engine.getHistory().map(({ L, B, x, bDefault, u, pp, g }) => ({ L, B, x, bDefault, u, pp, g })),
});

test('after a restatement the ledger holds the given lines of the given resources and no row of a removed one', () => {
  const engine = makeEngine();
  engine.ingest([
    effect([lines('r1', [[1, 10], [2, 20]])], { overheadTokens: 4 }),
    effect([adjust('r1', -3)], { access: 'write' }),
    effect([whole('r2', 50)]),
    effect([lines('r3', [[5, 7]])]),
  ]);
  assert.equal(row(engine, 'r1').tokens, 10 + 20 + 4 - 3);

  engine.ingest([restate([held('r1', [[2, 5], [3, 6]]), held('r4', [[1, 9]]), held('r5', []), held('r6', [[1, 0]])], ['r2', 'ghost'])]);

  const lineKeys = engine.heldLines();
  assert.deepEqual(lineKeys.get('r1'), [2, 3], 'the given lines replace the held ones');
  assert.equal(row(engine, 'r1').tokens, 5 + 6 + 4, 'the signed adjustment goes with the replaced set; the overhead stays');
  assert.equal(lineKeys.has('r2'), false, 'a removed resource has no ledger row');
  assert.equal(lineKeys.has('ghost'), false, 'removing a resource the ledger never held is no change');
  assert.deepEqual(lineKeys.get('r3'), [5], 'a resource the record does not list is untouched');
  assert.equal(row(engine, 'r3').tokens, 7);
  assert.deepEqual(lineKeys.get('r4'), [1], 'a listed resource the ledger lacked appears');
  assert.equal(lineKeys.has('r5'), true, 'a resource held with no lines stays held');
  assert.deepEqual(lineKeys.get('r5'), []);
  assert.equal(lineKeys.has('r6'), true, 'a resource whose lines weigh nothing stays held');
  assert.deepEqual(lineKeys.get('r6'), [1]);
});

test('a restatement counts no read, write, spend or touch, and leaves the whole-content claims as they were', () => {
  const engine = makeEngine();
  engine.ingest([
    effect([whole('r1', 40)], { spentTokens: 500 }),
    effect([whole('r1', 40)], { spentTokens: 500 }),
    effect([adjust('r1', 5)], { access: 'write', spentTokens: 20 }),
    effect([whole('r1', 40)], { spentTokens: 500 }),
    stock('m1', 1000),
  ]);
  const counted = (path) => {
    const { readCount, editCount, totalSpent, touchSeqs, lastTurn, lastCallSeq, fullSnapshot, pureRereads } = row(engine, path);
    return { readCount, editCount, totalSpent, touchSeqs: [...touchSeqs], lastTurn, lastCallSeq, fullSnapshot, pureRereads };
  };
  const before = counted('r1');
  assert.ok(before.totalSpent > 40 + 12, 'the spend stands above the resident tokens, so a change of it would show');
  assert.ok(before.readCount > 0 && before.editCount > 0 && before.fullSnapshot);

  engine.ingest([restate([held('r1', [[1, 12], [2, 3]]), held('r2', [[1, 8]])])]);

  assert.deepEqual(counted('r1'), before);
  assert.deepEqual(counted('r2'), {
    readCount: 0, editCount: 0, totalSpent: 8, touchSeqs: [], lastTurn: 0, lastCallSeq: 0, fullSnapshot: false, pureRereads: 0,
  }, 'a resource the restatement made starts from zero counts');

  // The claim that the last access was a read of the whole content is not the restatement's to make or break.
  engine.ingest([effect([whole('r1', 40)])]);
  assert.equal(row(engine, 'r1').pureRereads, before.pureRereads + 1);

  // Nor does the resource it made carry a spend or a claim of its own: restated smaller it is worth fewer tokens spent, and its first whole read is no re-read.
  engine.ingest([restate([held('r2', [[1, 3]])])]);
  assert.equal(row(engine, 'r2').totalSpent, 3, 'the spend follows the resident tokens, none was accumulated');
  engine.ingest([effect([whole('r2', 3)])]);
  assert.equal(row(engine, 'r2').pureRereads, 0, 'the first whole read of a resource the restatement made is a first read');
  engine.ingest([effect([whole('r2', 3)])]);
  assert.equal(row(engine, 'r2').pureRereads, 1, 'the next one is a re-read, as for any resource');
});

test('a restatement makes no residual candidate and leaves the pending ones to the next allocation', () => {
  const engine = makeEngine();
  engine.ingest([effect([whole('r1', 100)]), stock('m1', 1000), residual('bash')]);
  engine.ingest([restate([held('r1', [['snapshot', 300]])])]);
  assert.deepEqual(engine.getBucketData().residual, []);
  engine.ingest([stock('m2', 1500)]);
  const [group] = engine.getBucketData().residual;
  assert.equal(engine.getBucketData().residual.length, 1, 'the pending group alone is allocated');
  assert.equal(group.groupKey, 'bash');
  assert.equal(group.tokens, 500 - 200, 'the growth the restated resident does not place');
  assert.equal(group.count, 1);

  const alone = makeEngine();
  alone.ingest([effect([whole('r1', 100)]), stock('m1', 1000), restate([held('r1', [['snapshot', 300]])]), stock('m2', 1500)]);
  assert.deepEqual(alone.getBucketData().residual, [], 'with nothing pending there is nothing to allocate');
});

test('a resident that a restatement raises settles at the next point without a shortfall, and is banked where L has not confirmed it', () => {
  const engine = makeEngine();
  engine.ingest([effect([whole('r1', 1000)]), stock('m1', 5000)]);
  engine.ingest([restate([held('r1', [['snapshot', 1500]])])]);
  assert.doesNotThrow(() => engine.ingest([stock('m2', 5100)]));
  assert.equal(row(engine, 'r1').tokens, 1500);
  const [closed] = engine.closeCurrentSegment().closedSegments;
  assert.equal(closed.metrics.bTotal, 4000 + 1500 - 400, 'the part of the rise L never confirmed is corrected out at the close');
});

test('a resident that a restatement lowers or removes settles on the net difference with no residual group', () => {
  const lowered = makeEngine();
  lowered.ingest([effect([whole('r1', 1000)]), stock('m1', 5000), restate([held('r1', [['snapshot', 400]])])]);
  assert.doesNotThrow(() => lowered.ingest([stock('m2', 5500)]));
  assert.equal(row(lowered, 'r1').tokens, 400);
  assert.deepEqual(lowered.getBucketData().residual, []);
  const viaEffect = makeEngine();
  viaEffect.ingest([effect([whole('r1', 1000)]), stock('m1', 5000), effect([whole('r1', 400)]), stock('m2', 5500)]);
  assert.deepEqual(comparable(lowered), comparable(viaEffect));

  const removed = makeEngine();
  removed.ingest([effect([whole('r1', 1000)]), stock('m1', 5000), restate([], ['r1'])]);
  assert.doesNotThrow(() => removed.ingest([stock('m2', 5500)]));
  assert.equal(removed.heldLines().has('r1'), false);
  assert.equal(row(removed, 'r1'), undefined);
  assert.deepEqual(removed.getBucketData().residual, []);
  const zeroed = makeEngine();
  zeroed.ingest([effect([whole('r1', 1000)]), stock('m1', 5000), effect([adjust('r1', -1000)], { access: 'write' }), stock('m2', 5500)]);
  assert.deepEqual(comparable(removed), comparable(zeroed), 'a removal reads as the net drop of the resident');
  assert.doesNotThrow(() => removed.ingest([{ type: 'epoch' }]));
});

test('the tokens a restatement gives are the resident the ledger holds, whatever the epoch ratio', () => {
  for (const cRatio of [10, 4]) {
    const engine = makeEngine(cRatio);
    engine.ingest([effect([whole('r1', 100)]), stock('m1', 2000), restate([held('r1', [[1, 123.5], [2, 6.25]])]), stock('m2', 3000)]);
    assert.equal(row(engine, 'r1').tokens, 123.5 + 6.25);
  }
});

test('a removal drops the file estimate waiting for the removed file and keeps the others', () => {
  const engine = makeEngine();
  engine.ingest([
    effect([whole('r1', 300)]), effect([whole('r2', 300)]),
    fileValuesAt({ r1: [5, 5, 5, 9], r2: [5, 5, 5, 7] }),
    restate([], ['r1']),
    restate([held('r1', [['snapshot', 300]])]),
    stock('m1', 1000),
  ]);
  assert.equal(row(engine, 'r1').bContribution, 0, 'the file held again states no estimate');
  assert.equal(row(engine, 'r2').bContribution, 7, 'a file still held keeps its waiting estimate');
  assert.equal(engine.getStatus().bDefault, 400 + 7);
});

test('a restatement skips no interval and anchors nothing: rate and position follow the same formulas as for any change of resident', () => {
  const run = (change) => {
    const engine = makeEngine();
    engine.ingest([effect([whole('r1', 100)]), fileValuesAt({ r1: 100 }), stock('m1', 1000)]);
    const anchored = { dead: engine.getBucketData().dead, totalL: engine.getBucketData().totalL, points: engine.getHistory().length };
    engine.ingest([change, fileValuesAt({ r1: 400 })]);
    assert.deepEqual(
      { dead: engine.getBucketData().dead, totalL: engine.getBucketData().totalL, points: engine.getHistory().length }, anchored,
      'the record moves no cursor and adds no point');
    engine.ingest([stock('m2', 1500), stock('m3', 2500)]);
    assert.equal(engine.getBucketData().dead, anchored.dead);
    return engine;
  };
  const restated = run(restate([held('r1', [['snapshot', 400]])]));
  const viaEffect = run(effect([whole('r1', 400)]));
  assert.notEqual(restated.getStatus().g, comparable(makeEngine()).g, 'the growth the points read is not the floor');
  assert.deepEqual(comparable(restated), comparable(viaEffect));
  assert.equal(restated.getHistory().length, 3);
});

test('a malformed restatement throws before it changes anything', () => {
  const engine = makeEngine();
  engine.ingest([effect([whole('r1', 100)])]);
  const malformed = [
    { type: 'restate-resident' },
    restate('r1'),
    restate([], 'r1'),
    restate([null]),
    restate([{ resourceKey: '', fragments: [] }]),
    restate([{ resourceKey: 'r1' }]),
    restate([held('r1', [[1, -1]])]),
    restate([held('r1', [[1, NaN]])]),
    restate([held('r1', [[1, Infinity]])]),
    restate([held('r1', [[1, '3']])]),
    restate([held('r1', [[1, 2], [1, 3]])]),
    restate([held('r1', [[1, 2]]), held('r1', [[2, 3]])]),
    restate([held('r1', [[1, 2]])], ['r1']),
    restate([held('r4', [[1, 2]])], [7]),
    restate([held('r4', [[1, 2]])], ['']),
  ];
  for (const record of malformed) {
    assert.throws(() => engine.ingest([record]), /invariant/, JSON.stringify(record));
    assert.deepEqual([...engine.heldLines()], [['r1', []]]);
    assert.equal(row(engine, 'r1').tokens, 100);
  }
});
