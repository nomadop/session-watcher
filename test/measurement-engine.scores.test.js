import test from 'node:test';
import assert from 'node:assert/strict';
import { createMeasurementEngine } from '../lib/measurement/engine.js';
import { integratePath } from '../lib/measurement/position.js';
import { fileValuesAt } from './helpers/file-values.js';

// The Engine's tiers: the baseline a resource contributes follows its tier, a file by the estimate the Projection
// states and a skill by its resident total, and a change of tier folds the open segment again. Every expectation is
// written out from the records below, or read off a fold the test builds from frames it writes itself.

const R = 10;
const A = '/repo/a.js';
const B = '/repo/b.js';
const C = '/repo/c.js';
const TDD = 'skill:tdd';
const BLANK = '/repo/blank.txt';

function makeEngine() {
  return createMeasurementEngine({
    resolveModelPolicy: () => ({ cRatio: R, contextCapacity: 1_000_000 }),
  });
}

const step = (id, cacheRead) => ({
  type: 'step', id, model: 'model-a', timestamp: 1, usage: { input: 0, output: 1, cacheRead, cacheWrite: 0 },
});
const resident = (resourceKey, tokens) => ({
  type: 'effect', access: 'read', overheadTokens: 0, spentTokens: 0,
  impacts: [{ resourceKey, mutation: { kind: 'replace-fragments', fragments: [{ key: 'snapshot', tokens }] } }],
});
// A file whose held lines weigh nothing: it is held, and it has no tokens.
const blankLines = resourceKey => ({
  type: 'effect', access: 'read', overheadTokens: 0, spentTokens: 0,
  impacts: [{ resourceKey, mutation: { kind: 'merge-fragments', fragments: [{ key: 1, tokens: 0 }, { key: 2, tokens: 0 }] } }],
});

// Four points: the first holds A (resident 600, estimates R 100, S 150, B 250, A 300), the second adds B (resident 500,
// estimates 120, 200, 300, 400), the third reads A again (resident 900, estimates 110, 150, 500, 700) and the fourth attributes
// nothing. The dead is the first stock less what was resident before it: 10000 − 600.
const POINT_1 = [resident(A, 600), fileValuesAt({ [A]: [100, 150, 250, 300] }), step('s1', 10_000)];
const POINT_2 = [resident(B, 500), fileValuesAt({ [B]: [120, 200, 300, 400] }), step('s2', 10_700)];
const POINT_3 = [resident(A, 900), fileValuesAt({ [A]: [110, 150, 500, 700] }), step('s3', 11_700)];
const POINT_4 = [step('s4', 12_400)];
const DEAD = 9_400;

const frameOf = (seq, L, stock, resources, tokens) => ({
  seq, L,
  growth: stock === null ? null : { stock, resources: new Map(resources) },
  resourceTokens: new Map(tokens),
});
// The frames the Engine must have recorded when A holds `a1` and then `a3` and B holds `b2`: the stock's increment, each
// file's value in the one tier and the difference between two values of that tier.
const framesAt = ({ a1, a3, b2 }) => [
  frameOf(1, 10_000, null, [], [[A, a1]]),
  frameOf(2, 10_700, 700, [[B, b2]], [[B, b2]]),
  frameOf(3, 11_700, 1000, [[A, a3 - a1]], [[A, a3]]),
  frameOf(4, 12_400, 700, [], []),
];
const AS_A = framesAt({ a1: 300, a3: 700, b2: 400 });
const AS_R = framesAt({ a1: 100, a3: 110, b2: 120 });

const readsOf = engine => ({
  history: engine.getHistory().map(point => [point.u, point.pp, point.x, point.bDefault]),
  gBar: engine.getHandoffMeasurement().measurement.gBar,
});
const foldedReads = (frames, selector = () => true) => {
  const { points, gBar } = integratePath(frames, { dead: DEAD, R, selector });
  return { history: points.map(point => [point.u, point.pp, point.x, point.bDefault]), gBar };
};

function ingestAll(engine, points = [POINT_1, POINT_2, POINT_3, POINT_4]) {
  for (const point of points) engine.ingest(point);
  return engine;
}

function near(actual, expected, eps = 1e-9) {
  assert.ok(Math.abs(actual - expected) < eps, `${actual} ≈ ${expected}`);
}

test('a file contributes the estimate of its tier to the baseline, and a change of tier is read at once', () => {
  const engine = ingestAll(makeEngine(), [POINT_1, POINT_2, POINT_3]);
  assert.equal(engine.getStatus().bDefault, DEAD + 700 + 400, 'tier A: the estimate, not the resident 900 + 500');
  for (const [tier, expected] of [['R', DEAD + 110 + 120], ['S', DEAD + 150 + 200], ['B', DEAD + 500 + 300], ['A', DEAD + 700 + 400]]) {
    assert.deepEqual(engine.applyScores({ [A]: tier, [B]: tier }), { changed: true, rejected: [] });
    assert.equal(engine.getStatus().bDefault, expected, tier);
    assert.equal(engine.getStatus().rateLamp.B_default, expected, `${tier}: the lamp reads it too`);
    assert.equal(engine.readRateLampFrame(0).status.B_default, expected, `${tier}: and so does its frame`);
    assert.equal(engine.getBucketData().bDefault, expected, `${tier}: and the bucket data`);
    assert.equal(engine.getHistory().at(-1).bDefault, expected, `${tier}: and the history`);
  }
});

test('an estimate that changes at B alone from one point to the next is recorded and read at B', () => {
  const engine = makeEngine();
  engine.ingest([resident(A, 600), fileValuesAt({ [A]: [100, 150, 250, 300] }), step('s1', 10_000)]);
  engine.ingest([fileValuesAt({ [A]: [100, 150, 270, 300] }), step('s2', 10_100)]);
  engine.applyScores({ [A]: 'B' });
  assert.deepEqual(engine.getHistory().map(point => point.bDefault), [DEAD + 250, DEAD + 270], 'the second point reads its own B');
  assert.deepEqual(contributionsOf(engine), { [A]: 270 });
  assert.equal(engine.readScenario({ [A]: 'B' }).bDefault, DEAD + 270, 'and so does a preview at B');
  engine.applyScores({ [A]: 'S' });
  assert.deepEqual(engine.getHistory().map(point => point.bDefault), [DEAD + 150, DEAD + 150], 'the other tiers are as the first point stated them');
});

test('a preview at B while the file is formally at S reads B\'s value and writes nothing', () => {
  const engine = makeEngine();
  engine.ingest([resident(A, 600), fileValuesAt({ [A]: [100, 150, 250, 300] }), step('s1', 10_000)]);
  engine.ingest([fileValuesAt({ [A]: [100, 150, 270, 300] }), step('s2', 10_100)]);
  engine.applyScores({ [A]: 'S' });
  const before = reads(engine);
  assert.equal(engine.readScenario({ [A]: 'B' }).bDefault, DEAD + 270, 'the candidate B, not the formal S');
  assert.deepEqual(reads(engine), before);
  assert.equal(engine.getStatus().bDefault, DEAD + 150, 'the formal reading stays at S');
});

test('the open segment folds again under the tiers, to what a fold of the frames written by hand reads', () => {
  const engine = ingestAll(makeEngine());
  assert.deepEqual(readsOf(engine), foldedReads(AS_A));
  engine.applyScores({ [A]: 'R', [B]: 'R' });
  assert.deepEqual(readsOf(engine), foldedReads(AS_R));
  assert.notDeepEqual(foldedReads(AS_R), foldedReads(AS_A), 'precondition: the tiers read differently');
  // A at N still has its A estimate ride the frames, and the selector leaves it out.
  engine.applyScores({ [A]: 'N' });
  assert.deepEqual(readsOf(engine), foldedReads(framesAt({ a1: 300, a3: 700, b2: 120 }), key => key !== A));
});

test('after a change of tier, the first point that attributes nothing reads as a fold begun at the tier', () => {
  const changed = ingestAll(makeEngine(), [POINT_1, POINT_2, POINT_3]);
  changed.applyScores({ [A]: 'R', [B]: 'R' });
  changed.ingest(POINT_4);

  // The same records with each tier set where its file is first held, before any point is folded.
  const scratch = makeEngine();
  scratch.ingest(POINT_1.slice(0, 1));
  scratch.applyScores({ [A]: 'R' });
  scratch.ingest(POINT_1.slice(1));
  scratch.ingest(POINT_2.slice(0, 1));
  scratch.applyScores({ [B]: 'R' });
  scratch.ingest(POINT_2.slice(1));
  scratch.ingest(POINT_3);
  scratch.ingest(POINT_4);

  assert.deepEqual(changed.getHistory(), scratch.getHistory());
  assert.deepEqual(changed.getStatus(), scratch.getStatus());
  assert.deepEqual(readsOf(changed), foldedReads(AS_R));
});

test('a change of tier leaves the resident totals, the residual and the smoothed growth as they were', () => {
  const engine = ingestAll(makeEngine());
  const kept = () => {
    const bucket = engine.getBucketData();
    return {
      dead: bucket.dead, paths: bucket.paths.map(({ path, tokens, lineNumbers }) => ({ path, tokens, lineNumbers })),
      residual: bucket.residual, totalB: bucket.totalB, totalResidual: bucket.totalResidual,
      g: engine.getStatus().g, gEma: engine.getStatus().rateLamp.gEma,
    };
  };
  const before = kept();
  assert.equal(engine.applyScores({ [A]: 'R', [B]: 'N' }).changed, true);
  assert.deepEqual(kept(), before);
});

test('a tier on one path leaves another path as it is', () => {
  const engine = makeEngine();
  ingestAll(engine, [POINT_1, POINT_2]);
  assert.equal(engine.getStatus().bDefault, DEAD + 300 + 400, 'both files count at A');

  engine.applyScores({ [A]: 'N' });
  assert.equal(engine.getStatus().bDefault, DEAD + 400);
  engine.applyScores({ [B]: 'N' });
  assert.equal(engine.getStatus().bDefault, DEAD, 'A stays N when B is scored');
  engine.applyScores({ [A]: 'A' });
  assert.equal(engine.getStatus().bDefault, DEAD + 300, 'an explicit A restores the estimate of the latest point');
  assert.deepEqual(engine.scoreCandidates().map(({ key, tier }) => [key, tier]), [[A, 'A'], [B, 'N']]);
});

test('a file at N contributes nothing and stays a candidate and a row, and a skill is at N until scored', () => {
  const engine = makeEngine();
  // 700 are resident before the first stock, so the dead is 10000 − 700.
  engine.ingest([resident(TDD, 100), blankLines(BLANK), resident(A, 600), fileValuesAt({ [A]: [100, 150, 250, 300] }), step('s1', 10_000)]);
  const dead = 10_000 - 700;
  assert.deepEqual(engine.scoreCandidates(), [
    { key: TDD, kind: 'skill', tier: 'N' }, { key: BLANK, kind: 'file', tier: 'A' }, { key: A, kind: 'file', tier: 'A' },
  ], 'a resource of no tokens is listed beside the ones that weigh');
  assert.equal(engine.getStatus().bDefault, dead + 300, 'the skill adds nothing until it is scored');

  engine.applyScores({ [A]: 'N', [BLANK]: 'N' });
  assert.equal(engine.getStatus().bDefault, dead, 'every file at N leaves the dead alone');
  assert.deepEqual(engine.getBucketData().paths.map(({ path, tier }) => [path, tier]), [[A, 'N'], [TDD, 'N']]);
  assert.deepEqual(engine.scoreCandidates().map(({ key, tier }) => [key, tier]), [[TDD, 'N'], [BLANK, 'N'], [A, 'N']]);

  engine.applyScores({ [TDD]: 'A' });
  assert.equal(engine.getStatus().bDefault, dead + 100, 'the skill scored at A is the dead and its resident total');
});

test('a skill counts at N or A: the tiers R, S and B resolve to its default N, over an A as over an N, and the rows carry the tier', () => {
  const engine = makeEngine();
  engine.ingest([resident(TDD, 100), ...POINT_1]);
  const dead = 10_000 - 700;
  const rows = () => Object.fromEntries(engine.getBucketData().paths.map(row => [row.path, row.tier]));
  assert.deepEqual(rows(), { [A]: 'A', [TDD]: 'N' });
  assert.equal(engine.getStatus().bDefault, dead + 300);
  assert.deepEqual(engine.applyScores({ [TDD]: 'R' }), { changed: false, rejected: [] }, 'an R of an N skill is its default');
  assert.deepEqual(engine.applyScores({ [TDD]: 'S' }), { changed: false, rejected: [] });
  assert.deepEqual(engine.applyScores({ [TDD]: 'B' }), { changed: false, rejected: [] });
  assert.equal(engine.applyScores({ [TDD]: 'N' }).changed, false, 'N is the default of a skill, so an explicit N of an N is no change');
  assert.equal(engine.applyScores({ [TDD]: 'A' }).changed, true);
  assert.deepEqual(rows(), { [A]: 'A', [TDD]: 'A' });
  assert.equal(engine.getStatus().bDefault, dead + 100 + 300);
  assert.equal(engine.applyScores({ [TDD]: 'A' }).changed, false, 'an explicit A of an A is no change');
  for (const tier of ['R', 'S', 'B']) {
    assert.deepEqual(engine.applyScores({ [TDD]: tier }), { changed: true, rejected: [] }, `a ${tier} resets an A skill`);
    assert.deepEqual(rows(), { [A]: 'A', [TDD]: 'N' }, `${tier}: the row reads the effective tier`);
    assert.deepEqual(engine.scoreCandidates().find(({ key }) => key === TDD), { key: TDD, kind: 'skill', tier: 'N' });
    assert.equal(engine.getStatus().bDefault, dead + 300, `${tier}: back at N, the resident total leaves the baseline again`);
    engine.applyScores({ [TDD]: 'A' });
  }
  assert.equal(engine.applyScores({ [TDD]: 'N' }).changed, true);
  assert.equal(engine.getStatus().bDefault, dead + 300, 'back at N, the resident total leaves the baseline again');
});

test('a skill requested at R or S is persisted as its effective tier alone: an A reset leaves its key out and a repeat changes nothing', () => {
  const engine = makeEngine();
  engine.ingest([resident(TDD, 100), ...POINT_1]);
  engine.applyScores({ [TDD]: 'A' });
  const persisted = [];
  assert.deepEqual(engine.applyScores({ [A]: 'R', [TDD]: 'S' }, tiers => persisted.push(tiers)), { changed: true, rejected: [] });
  assert.deepEqual(persisted, [{ [A]: 'R' }], 'the skill is at its default, so only the file is kept off its default');
  assert.deepEqual(engine.applyScores({ [A]: 'R', [TDD]: 'R' }, tiers => persisted.push(tiers)), { changed: false, rejected: [] });
  assert.deepEqual(persisted.at(-1), { [A]: 'R' });
});

test('a skill read by a preview at R, S or B is read as the apply then reads it, and the preview writes nothing', () => {
  const engine = makeEngine();
  engine.ingest([resident(TDD, 100), ...POINT_1, step('s2', 10_300)]);
  engine.applyScores({ [TDD]: 'A' });
  const kept = () => reads(engine);
  const before = kept();
  const previews = Object.fromEntries(['R', 'S', 'B', 'N'].map(tier => [tier, engine.readScenario({ [TDD]: tier })]));
  assert.deepEqual(kept(), before, 'a preview writes nothing');
  assert.deepEqual(previews.R, previews.N, 'an R previews the default N');
  assert.deepEqual(previews.S, previews.N);
  assert.deepEqual(previews.B, previews.N);
  assert.notEqual(previews.R.bDefault, before.status.bDefault, 'precondition: the reset moves the reading');
  engine.applyScores({ [TDD]: 'R' });
  assert.equal(previews.R.bDefault, engine.getStatus().bDefault);
  assert.equal(previews.R.u, engine.getStatus().u);
});

// What the formal baseline counts of each row: its tokens at the point and tier `bDefault` was read at, so the dead and the rows add up to it.
const contributionsOf = engine => Object.fromEntries(engine.getBucketData().paths.map(row => [row.path, row.bContribution]));
const sumOf = values => values.reduce((sum, value) => sum + value, 0);
const reconciles = engine => {
  const bucket = engine.getBucketData();
  near(bucket.dead + sumOf(bucket.paths.map(row => row.bContribution)), bucket.bDefault);
};

test('a row states what the formal baseline counts of it, at the tier in force and the point bDefault was read at, and the rows add up to bDefault', () => {
  const engine = ingestAll(makeEngine(), [POINT_1, POINT_2, POINT_3]);
  assert.deepEqual(contributionsOf(engine), { [A]: 700, [B]: 400 }, 'the estimate of the latest point at A, not the resident 900 + 500');
  reconciles(engine);
  for (const [tiers, expected] of [
    [{ [A]: 'R', [B]: 'S' }, { [A]: 110, [B]: 200 }],
    [{ [A]: 'N' }, { [A]: 0, [B]: 200 }],
    [{ [A]: 'B', [B]: 'B' }, { [A]: 500, [B]: 300 }],
    [{ [A]: 'A', [B]: 'A' }, { [A]: 700, [B]: 400 }],
  ]) {
    engine.applyScores(tiers);
    assert.deepEqual(contributionsOf(engine), expected, JSON.stringify(tiers));
    reconciles(engine);
  }
});

test('a change of tier moves the contribution of its file and leaves what the row attributes, and the rows of other files, as they were', () => {
  const engine = ingestAll(makeEngine(), [POINT_1, POINT_2, POINT_3]);
  const attributed = () => engine.getBucketData().paths.map(({ path, tokens, lineNumbers, tier }) => ({ path, tokens, lineNumbers, tier }));
  const before = attributed();
  engine.applyScores({ [A]: 'R' });
  assert.deepEqual(attributed().map(({ tier, ...row }) => row), before.map(({ tier, ...row }) => row), 'the attribution is the tier\'s no more than the resident total is');
  assert.deepEqual(attributed().map(({ path, tier }) => [path, tier]), [[A, 'R'], [B, 'A']]);
  assert.deepEqual(contributionsOf(engine), { [A]: 110, [B]: 400 });
});

test('a skill unscored contributes nothing and its resident total is not B, an explicit A counts it, and the rows add up to bDefault', () => {
  const engine = makeEngine();
  engine.ingest([resident(TDD, 100), ...POINT_1]);
  assert.deepEqual(contributionsOf(engine), { [A]: 300, [TDD]: 0 });
  reconciles(engine);
  engine.applyScores({ [TDD]: 'A' });
  assert.deepEqual(contributionsOf(engine), { [A]: 300, [TDD]: 100 });
  reconciles(engine);
  engine.applyScores({ [TDD]: 'N' });
  assert.deepEqual(contributionsOf(engine), { [A]: 300, [TDD]: 0 });
  reconciles(engine);
});

test('a skill unscored has its growth counted outside the baseline, and an explicit A takes it into B, as a fold of frames written by hand', () => {
  const engine = makeEngine();
  engine.ingest([...POINT_1, resident(TDD, 200), step('s2', 10_200)]);
  const frames = [
    frameOf(1, 10_000, null, [], [[A, 300]]),
    frameOf(2, 10_200, 200, [[TDD, 200]], [[TDD, 200]]),
  ];
  const asN = integratePath(frames, { dead: DEAD, R, selector: key => key !== TDD });
  const asA = integratePath(frames, { dead: DEAD, R, selector: () => true });
  assert.deepEqual(readsOf(engine), { history: asN.points.map(point => [point.u, point.pp, point.x, point.bDefault]), gBar: asN.gBar });
  engine.applyScores({ [TDD]: 'A' });
  assert.deepEqual(readsOf(engine), { history: asA.points.map(point => [point.u, point.pp, point.x, point.bDefault]), gBar: asA.gBar });
  assert.notDeepEqual(asN.points.map(point => point.bDefault), asA.points.map(point => point.bDefault), 'precondition: the tiers read differently');
});

test('a skill read by a preview is at its default too: an explicit A previews its resident total and N previews none', () => {
  const engine = makeEngine();
  engine.ingest([resident(TDD, 100), ...POINT_1, step('s2', 10_300)]);
  const bAt = scores => engine.readScenario(scores);
  const unscored = bAt({});
  const asA = bAt({ [TDD]: 'A' });
  assert.equal(unscored.reliable, true);
  const dead = 10_000 - 700;
  assert.equal(unscored.bDefault, dead + 300, 'the skill adds nothing to the scenario while unscored');
  assert.equal(asA.bDefault, dead + 300 + 100, 'and its resident total once the batch scores it at A');
  assert.deepEqual(bAt({ [TDD]: 'N' }), unscored, 'an N of the default is the unscored reading');
});

test('a resource the formal point has not entered contributes zero to it, and is counted at the next point', () => {
  const engine = ingestAll(makeEngine(), [POINT_1]);
  engine.ingest([resident(B, 500)]);
  assert.deepEqual(contributionsOf(engine), { [A]: 300, [B]: 0 });
  reconciles(engine);
  engine.ingest([fileValuesAt({ [B]: [120, 200, 300, 400] }), step('s2', 10_700)]);
  assert.deepEqual(contributionsOf(engine), { [A]: 300, [B]: 400 });
  reconciles(engine);
});

test('with no formal point there is no contribution to read: a row states null and bDefault is zero, as before', () => {
  const engine = makeEngine();
  engine.ingest([resident(A, 600)]);
  assert.equal(engine.getBucketData().bDefault, 0);
  assert.deepEqual(contributionsOf(engine), { [A]: null });
  // The first stock with no frame behind it, a step that holds nothing, stamps nothing either.
  const unstamped = makeEngine();
  unstamped.ingest([resident(A, 600), step('s0', 0)]);
  assert.deepEqual(contributionsOf(unstamped), { [A]: null });
});

test('reading the contributions changes no reading', () => {
  const engine = ingestAll(makeEngine());
  const before = reads(engine);
  engine.getBucketData();
  contributionsOf(engine);
  assert.deepEqual(reads(engine), before);
});

const reads = engine => ({
  status: engine.getStatus(), history: engine.getHistory(), bucket: engine.getBucketData(),
  frame: engine.readRateLampFrame(0), scenario: engine.readScenario({}), candidates: engine.scoreCandidates(),
});

test('a batch with a key the epoch does not hold, a symbol, a line range or a tier that is none rejects whole', () => {
  const held = () => {
    const engine = makeEngine();
    engine.ingest([resident(TDD, 100)]);
    ingestAll(engine, [POINT_1, POINT_2]);
    engine.applyScores({ [A]: 'R' });
    return engine;
  };
  const engine = held();
  const control = held();
  const before = reads(engine);

  // B is valid on its own: the batch carries it beside what is not.
  const batch = JSON.parse(JSON.stringify({
    [B]: 'N', [`${A}#render`]: 'S', [`${A}:3-7`]: 'R', '/repo/missing.js': 'A', [C]: 'N', '': 'N',
  }));
  assert.deepEqual(engine.applyScores({ ...batch, [A]: 'include', [TDD]: 'maybe' }), {
    changed: false,
    rejected: [
      { code: 'unknown_resource', key: `${A}#render`, value: 'S' },
      { code: 'unknown_resource', key: `${A}:3-7`, value: 'R' },
      { code: 'unknown_resource', key: '/repo/missing.js', value: 'A' },
      { code: 'unknown_resource', key: C, value: 'N' },
      { code: 'unknown_resource', key: '', value: 'N' },
      { code: 'invalid_tier', key: A, value: 'include' },
      { code: 'invalid_tier', key: TDD, value: 'maybe' },
    ],
  });

  // A skill at R is a valid entry, so it neither swallows the entries that fail beside it nor takes effect with them.
  assert.deepEqual(engine.applyScores({ [TDD]: 'R', [`${A}#render`]: 'S', [B]: 'include' }), {
    changed: false,
    rejected: [{ code: 'unknown_resource', key: `${A}#render`, value: 'S' }, { code: 'invalid_tier', key: B, value: 'include' }],
  });

  // JSON carries `__proto__` as a key of its own, which the engine holds no resource of.
  const proto = JSON.parse(`{"__proto__":"N","${B}":"N"}`);
  assert.ok(Object.hasOwn(proto, '__proto__'));
  const rejected = [{ code: 'unknown_resource', key: '__proto__', value: 'N' }];
  assert.deepEqual(engine.applyScores(proto), { changed: false, rejected });
  assert.deepEqual(engine.readScenario(proto), { rejected });
  assert.deepEqual(engine.readScenario({ [A]: 'maybe' }), { rejected: [{ code: 'invalid_tier', key: A, value: 'maybe' }] });
  assert.deepEqual(reads(engine), before, 'nothing moved');

  for (const one of [engine, control]) one.ingest(POINT_3);
  assert.deepEqual(reads(engine), reads(control), 'the measurement that follows is the one a control reads');
  for (const bad of [null, undefined, [], 'N', 7]) assert.throws(() => engine.applyScores(bad), /invariant/, String(bad));
  assert.throws(() => engine.readScenario(null), /invariant/);
});

test('a batch is validated before the first point has stock, and a valid one stands to be read at the first point', () => {
  const engine = makeEngine();
  engine.ingest([resident(A, 600), fileValuesAt({ [A]: [100, 150, 250, 300] })]);
  assert.deepEqual(engine.readScenario({ [A]: 'maybe' }), { rejected: [{ code: 'invalid_tier', key: A, value: 'maybe' }] });
  assert.equal(engine.applyScores({ [A]: 'N', [B]: 'N' }).rejected.length, 1);
  assert.deepEqual(engine.scoreCandidates(), [{ key: A, kind: 'file', tier: 'A' }]);
  assert.deepEqual(engine.applyScores({ [A]: 'R' }), { changed: true, rejected: [] });
  assert.equal(engine.readScenario({ [A]: 'N' }).reliable, false, 'a preview waits for the reading it is made on');
  engine.ingest([step('s1', 10_000)]);
  assert.equal(engine.getStatus().bDefault, DEAD + 100);
});

test('a preview reads what the apply then makes of the segment, and neither the preview nor its order changes the later reading', () => {
  const previewed = ingestAll(makeEngine(), [POINT_1, POINT_2, POINT_3]);
  const direct = ingestAll(makeEngine(), [POINT_1, POINT_2, POINT_3]);
  const batch = { [A]: 'R', [B]: 'N' };
  const before = reads(previewed);

  const scenario = previewed.readScenario(batch);
  assert.deepEqual(reads(previewed), before, 'a preview writes nothing');
  assert.equal(scenario.reliable, true);

  previewed.applyScores(batch);
  direct.applyScores(batch);
  const status = previewed.getStatus();
  for (const key of ['u', 'pp', 'mf', 'br', 'bDefault']) assert.equal(scenario[key], status[key], key);
  assert.equal(scenario.gBar, previewed.getHandoffMeasurement().measurement.gBar);
  assert.deepEqual(scenario.trajectory.map(({ seq, x, u, pp }) => [seq, x, u, pp]),
    previewed.getHistory().filter(point => point.pp !== null).map(point => [point.foldedSeq, point.x, point.u, point.pp]));
  assert.notEqual(scenario.bDefault, before.status.bDefault, 'precondition: the batch moves the reading');
  assert.notEqual(scenario.u, before.status.u);

  for (const one of [previewed, direct]) one.ingest(POINT_4);
  assert.deepEqual(reads(previewed), reads(direct));
});

test('a preview lays its batch over the tiers in force, and leaves those in force alone', () => {
  const engine = ingestAll(makeEngine(), [POINT_1, POINT_2, POINT_3]);
  engine.applyScores({ [A]: 'R' });
  assert.equal(engine.readScenario({ [B]: 'N' }).bDefault, DEAD + 110, 'A stays at R while B is left out');
  assert.equal(engine.getStatus().bDefault, DEAD + 110 + 400);
});

test('two files, one rising and one falling over an interval, are deducted by the sum of their signed differences', () => {
  const engine = makeEngine();
  engine.ingest([resident(A, 400), resident(B, 600), fileValuesAt({ [A]: [300, 300, 300, 300], [B]: [500, 500, 500, 500] }), step('s1', 10_000)]);
  // A's estimate rises to 500 but it holds 400, so it counts 300 → 400, +100; B falls 500 → 100, −400, while the stock
  // grows by 400: the sum is −300, so 700 grew outside the baseline.
  engine.ingest([fileValuesAt({ [A]: [500, 500, 500, 500], [B]: [100, 100, 100, 100] }), step('s2', 10_400)]);
  assert.equal(engine.getHandoffMeasurement().measurement.gBar, 700, 'a fall adds to the growth outside the baseline');
  engine.ingest([step('s3', 10_900)]);
  assert.equal(engine.getHandoffMeasurement().measurement.gBar, (700 + 500) / 2);
  // The third interval starts at the baseline 9000 + 400 + 100, at the rate of 700 the second one left.
  near(engine.getHistory().at(-1).u, Math.sqrt(700 / (2 * R * 9_500)));
});

test('when the files take out more than the stock grew by, nothing grew outside the baseline', () => {
  const engine = makeEngine();
  engine.ingest([resident(A, 400), fileValuesAt({ [A]: [300, 300, 300, 300] }), step('s1', 10_000)]);
  engine.ingest([fileValuesAt({ [A]: [900, 900, 900, 900] }), step('s2', 10_100)]);
  assert.equal(engine.getHandoffMeasurement().measurement.gBar, 0);
  engine.ingest([step('s3', 10_100)]);
  assert.equal(engine.getHistory().at(-1).u, 0);
});

test('an estimate stated again unchanged, and a new attribution of a file at N, take nothing out of the growth', () => {
  const engine = makeEngine();
  engine.ingest([resident(A, 400), fileValuesAt({ [A]: [300, 300, 300, 300] }), step('s1', 10_000)]);
  // The resident total of A grows by 500 and its estimate is stated unchanged: the growth is whole.
  engine.ingest([resident(A, 900), fileValuesAt({ [A]: [300, 300, 300, 300] }), step('s2', 10_700)]);
  assert.equal(engine.getHandoffMeasurement().measurement.gBar, 700);

  const out = makeEngine();
  out.ingest([resident(A, 400), fileValuesAt({ [A]: [300, 300, 300, 300] }), step('s1', 10_000)]);
  out.applyScores({ [A]: 'N' });
  out.ingest([resident(A, 900), fileValuesAt({ [A]: [600, 600, 600, 600] }), step('s2', 10_400)]);
  assert.equal(out.getHandoffMeasurement().measurement.gBar, 400, 'a file out of the baseline is not taken out of the growth');
  assert.equal(out.getStatus().bDefault, 10_000 - 400);
});

test('the segment an epoch closes is not folded again, and the new epoch holds the tiers of its own', () => {
  const engine = ingestAll(makeEngine(), [POINT_1, POINT_2]);
  engine.applyScores({ [A]: 'N' });
  const closed = engine.getHistory().map(point => [point.u, point.pp, point.x, point.bDefault]);
  engine.ingest([{ type: 'epoch' }, resident(A, 600), fileValuesAt({ [A]: [100, 150, 250, 300] }), step('n1', 8_000), step('n2', 8_400)]);
  assert.deepEqual(engine.scoreCandidates(), [{ key: A, kind: 'file', tier: 'A' }]);
  assert.equal(engine.getStatus().bDefault, 8_000 - 600 + 300);
  engine.applyScores({ [A]: 'R' });
  assert.deepEqual(engine.getHistory().slice(0, 2).map(point => [point.u, point.pp, point.x, point.bDefault]), closed);
});

test('with every file at A and its estimate above what it holds, the formal baseline is the dead and the resident totals, no more', () => {
  const engine = makeEngine();
  // A holds 600 under an estimate of 1000, B holds 500 under 900; A then holds 900 under 1200. The dead is 10000 − 600.
  engine.ingest([resident(A, 600), fileValuesAt({ [A]: [800, 900, 1000, 1000] }), step('s1', 10_000)]);
  assert.equal(engine.getStatus().bDefault, DEAD + 600);
  engine.ingest([resident(B, 500), fileValuesAt({ [B]: [700, 800, 900, 900] }), step('s2', 10_700)]);
  assert.equal(engine.getStatus().bDefault, DEAD + 600 + 500);
  engine.ingest([resident(A, 900), fileValuesAt({ [A]: [800, 1000, 1200, 1200] }), step('s3', 11_700)]);
  assert.equal(engine.getStatus().bDefault, DEAD + 900 + 500);
  assert.equal(engine.getBucketData().bDefault, DEAD + 900 + 500);
});
