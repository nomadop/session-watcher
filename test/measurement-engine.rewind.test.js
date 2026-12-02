import test from 'node:test';
import assert from 'node:assert/strict';
import { createMeasurementEngine } from '../lib/measurement/engine.js';

// The Engine rewinds the open epoch in place: what outlives an epoch is what the epoch began with, and the records of
// the epoch ingested again leave the state they left the first time. Records are plain literals, as in the contract tests.

const POLICY = { cRatio: 10, contextCapacity: 1_000_000 };
const makeEngine = () => createMeasurementEngine({ resolveModelPolicy: () => POLICY });

const step = (id, cacheRead, mainCallOrdinal, extra = {}) => ({
  type: 'step', id, model: 'model-a', timestamp: 1_000 + mainCallOrdinal, mainCallOrdinal,
  usage: { input: 5, output: 3, cacheRead, cacheWrite: 400 }, ...extra,
});
const effect = (resourceKey, tokens) => ({
  type: 'effect', access: 'read', overheadTokens: 0, spentTokens: tokens,
  impacts: [{ resourceKey, mutation: { kind: 'replace-fragments', fragments: [{ key: 1, tokens }] } }],
});
const residual = (groupKey, weight) => ({ type: 'residual', groupKey, weight, hadError: false, meta: { kind: 'tool', detail: '' } });
const values = (resourceKey, A) => ({ type: 'file-values', values: [{ resourceKey, R: A / 2, S: A / 2, B: A / 2, A }] });

// A first epoch that ends on a turn boundary no step has consumed, and the epoch the boundary opens.
const CLOSED = [
  effect('a.js', 600), step('c1', 20_000, 1), effect('b.js', 300), { type: 'turn-boundary' }, step('c2', 21_000, 2),
  { type: 'turn-boundary' },
];
const SHORT = [
  effect('skill:tdd', 400), effect('c.js', 500), residual('bash', 40), step('o1', 6_000, 3, { recall: { priced: 1, net: 7 } }),
  { type: 'turn-boundary' }, effect('c.js', 6_000), values('c.js', 800), residual('bash', 25), step('o2', 7_500, 4, { p: 0.25 }),
  step('o3', 9_000, 5),
];
// The read of c.js grows the belief beyond what the stock confirms, and so does the resource the last step brings, the one of the highest stock.
const OPEN = [...SHORT, { type: 'turn-boundary' }, effect('d.js', 20_000), residual('git', 30), step('o4', 10_500, 6)];

// Everything a reader of the Engine sees of the open epoch and of the history behind it.
function readOf(engine) {
  return JSON.parse(JSON.stringify({
    status: engine.getStatus(),
    history: engine.getHistory(),
    bucket: engine.getBucketData(),
    lamp: engine.readRateLampFrame(0),
    handoff: engine.getHandoffMeasurement(),
    candidates: engine.scoreCandidates(),
    lines: [...engine.heldLines()],
  }));
}

function straight(...parts) {
  const engine = makeEngine();
  for (const records of parts) engine.ingest(records);
  return engine;
}

test('an epoch rewound and ingested again reads as the epoch ingested once, and again after a second rewind', () => {
  const expected = readOf(straight(CLOSED, [{ type: 'epoch' }], OPEN));
  const engine = straight(CLOSED, [{ type: 'epoch' }], OPEN);
  for (let round = 0; round < 2; round += 1) {
    engine.rewindEpoch();
    const replayed = engine.ingest(OPEN);
    assert.deepEqual(readOf(engine), expected, `round ${round}`);
    assert.deepEqual(replayed.closedSegments, []);
  }
});

test('a rewind leaves the epochs behind it as they closed: their calls, their segment number and the turn they ended on', () => {
  const closedOnly = straight(CLOSED, [{ type: 'epoch' }]);
  const engine = straight(CLOSED, [{ type: 'epoch' }], OPEN);
  engine.rewindEpoch();

  assert.deepEqual(engine.getHistory(), closedOnly.getHistory());
  assert.equal(engine.getStatus().segment, closedOnly.getStatus().segment);
  assert.equal(engine.getStatus().turnSeq, closedOnly.getStatus().turnSeq);
  assert.equal(engine.getStatus().apiCalls, 0);
  assert.deepEqual(engine.getBucketData().paths, []);
  assert.equal(engine.getStatus().model, null, 'the open epoch holds nothing of its own again');
  assert.equal(engine.getStatus().latestMeasuredModel, null);
});

test('the turn boundary the epoch opened behind stays pending through a rewind, so the epoch\'s first step opens the same turn', () => {
  const engine = straight(CLOSED, [{ type: 'epoch' }], [step('o1', 6_000, 3)]);
  const turnOfFirst = engine.getHistory().at(-1).turnSeq;
  engine.rewindEpoch();
  engine.ingest([step('o1', 6_000, 3)]);
  assert.equal(engine.getHistory().at(-1).turnSeq, turnOfFirst);
  assert.equal(turnOfFirst, 3);
});

test('an epoch that no boundary opened rewinds to an Engine that has taken nothing', () => {
  const expected = readOf(straight(CLOSED));
  const engine = straight(CLOSED);
  engine.rewindEpoch();
  assert.equal(engine.getStatus().apiCalls, 0);
  assert.equal(engine.getHistory().length, 0);
  engine.ingest(CLOSED);
  assert.deepEqual(readOf(engine), expected);
});

test('a rewound epoch closes as the epoch ingested once closes', () => {
  const closeOf = engine => engine.closeCurrentSegment().closedSegments[0];
  const expected = closeOf(straight(CLOSED, [{ type: 'epoch' }], OPEN));
  const engine = straight(CLOSED, [{ type: 'epoch' }], OPEN);
  engine.rewindEpoch();
  engine.ingest(OPEN);
  assert.deepEqual(closeOf(engine), expected);
});

test('a rewound epoch taken again with fewer records reads and closes as an epoch of those records alone: nothing of the first pass outlives the rewind', () => {
  const closeOf = engine => engine.closeCurrentSegment().closedSegments[0];
  const alone = straight(CLOSED, [{ type: 'epoch' }], SHORT);
  const engine = straight(CLOSED, [{ type: 'epoch' }], OPEN);
  engine.rewindEpoch();
  engine.ingest(SHORT);

  assert.deepEqual(readOf(engine), readOf(alone));
  assert.deepEqual(closeOf(engine), closeOf(alone));
  assert.ok(closeOf(straight(CLOSED, [{ type: 'epoch' }], OPEN)).metrics.lPeak > closeOf(straight(CLOSED, [{ type: 'epoch' }], SHORT)).metrics.lPeak, 'control: the dropped step is the epoch\'s peak');
});

test('the tiers an epoch was scored at end with its rewind, and a scored epoch ingested again reads under the tiers applied after it', () => {
  const engine = straight(CLOSED, [{ type: 'epoch' }], OPEN);
  engine.applyScores({ 'c.js': 'N' });
  engine.rewindEpoch();
  engine.ingest(OPEN);
  assert.ok(engine.scoreCandidates().every(({ kind, tier }) => tier === (kind === 'skill' ? 'N' : 'A')), 'every resource is at its default again');
  engine.applyScores({ 'c.js': 'N' });
  const scored = straight(CLOSED, [{ type: 'epoch' }], OPEN);
  scored.applyScores({ 'c.js': 'N' });
  assert.deepEqual(readOf(engine), readOf(scored));
});
