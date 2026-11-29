import test from 'node:test';
import assert from 'node:assert/strict';
import { createFrameScorer } from '../lib/measurement/frame-scorer.js';

// The frames a scorer takes are written out by hand, `fileValues` entries and resident totals alike, and every
// expectation is a number or a Map written next to them: nothing here asks the scorer or the fold for its own answer.

const F = '/repo/f.js';
const G = '/repo/g.js';
const SKILL = 'skill:tdd';
const at = (R, S, A) => ({ R, S, A });
const entry = (resourceKey, values) => ({ resourceKey, ...values });
const tiers = (map = {}) => resourceKey => map[resourceKey] ?? 'A';

// A frame as the Engine records it: the stock's increment and each resource's resident delta over the interval it
// closes, the resident totals that changed, and the estimates that differ from the ones already recorded.
const frame = (seq, { growth = null, resourceTokens = {}, fileValues, ordinal = seq } = {}) => ({
  seq, L: 1000 * seq, mainCallOrdinal: ordinal,
  growth: growth === null ? null : { stock: growth.stock, resources: new Map(Object.entries(growth.resources ?? {})) },
  resourceTokens: new Map(Object.entries(resourceTokens)),
  ...(fileValues === undefined ? {} : { fileValues }),
});

test('a file contributes the estimate of its tier, where the frame carries its resident total', () => {
  for (const [tier, expected] of [['R', 10], ['S', 20], ['A', 30]]) {
    const scorer = createFrameScorer({ tierOf: tiers({ [F]: tier }) });
    const scored = scorer.score(frame(1, { resourceTokens: { [F]: 999 }, fileValues: [entry(F, at(10, 20, 30))] }));
    assert.deepEqual([...scored.resourceTokens], [[F, expected]], tier);
  }
});

test('a file with no estimate in the frame leaves its resident total out and a skill keeps it', () => {
  const scorer = createFrameScorer({ tierOf: tiers() });
  const scored = scorer.score(frame(1, { resourceTokens: { [F]: 999, [SKILL]: 70 } }));
  assert.deepEqual([...scored.resourceTokens], [[SKILL, 70]]);
});

test('the first frame keeps no growth and still takes the contribution', () => {
  const scorer = createFrameScorer({ tierOf: tiers() });
  const scored = scorer.score(frame(1, { resourceTokens: { [F]: 999 }, fileValues: [entry(F, at(10, 20, 30))] }));
  assert.equal(scored.growth, null);
  assert.deepEqual([...scored.resourceTokens], [[F, 30]]);
});

test('the growth of a file is the signed difference of its estimates in the tier, a new file taken from zero', () => {
  const scorer = createFrameScorer({ tierOf: tiers({ [F]: 'R' }) });
  scorer.score(frame(1, { resourceTokens: { [F]: 120 }, fileValues: [entry(F, at(100, 150, 200))] }));
  // F's resident total grew by 70, which the scorer does not use; its R fell by 10 while its A rose by 300. G is new.
  const scored = scorer.score(frame(2, {
    growth: { stock: 500, resources: { [F]: 70, [G]: 25, [SKILL]: 35 } },
    resourceTokens: { [F]: 190, [G]: 25, [SKILL]: 35 },
    fileValues: [entry(F, at(90, 120, 500)), entry(G, at(5, 6, 25))],
  }));
  assert.equal(scored.growth.stock, 500);
  assert.deepEqual([...scored.growth.resources].sort(), [[F, -10], [G, 25], [SKILL, 35]].sort());
  assert.deepEqual([...scored.resourceTokens].sort(), [[F, 90], [G, 25], [SKILL, 35]].sort());
});

test('a frame that changes no estimate of a file takes no growth of it, whatever its resident total did', () => {
  const scorer = createFrameScorer({ tierOf: tiers() });
  scorer.score(frame(1, { resourceTokens: { [F]: 40, [G]: 50 }, fileValues: [entry(F, at(10, 20, 30)), entry(G, at(1, 2, 3))] }));
  const scored = scorer.score(frame(2, {
    growth: { stock: 80, resources: { [F]: 60 } }, resourceTokens: { [F]: 100 },
    fileValues: [entry(G, at(9, 9, 30))],
  }));
  assert.deepEqual([...scored.growth.resources], [[G, 27]]);
  // F's resident total moved under an estimate that holds the contribution at 30, so it is stated again at 30.
  assert.deepEqual([...scored.resourceTokens].sort(), [[F, 30], [G, 30]].sort());
});

test('an estimate that falls to zero takes the whole of the file\'s earlier contribution out as its growth', () => {
  const scorer = createFrameScorer({ tierOf: tiers() });
  scorer.score(frame(1, { resourceTokens: { [F]: 40 }, fileValues: [entry(F, at(10, 20, 30))] }));
  const scored = scorer.score(frame(2, { growth: { stock: 5, resources: { [F]: -40 } }, resourceTokens: { [F]: 0 }, fileValues: [entry(F, at(0, 0, 0))] }));
  assert.deepEqual([...scored.growth.resources], [[F, -30]]);
  assert.deepEqual([...scored.resourceTokens], [[F, 0]]);
});

test('a file in tier N is given its finite A, and every other part of the frame is as it was', () => {
  const scorer = createFrameScorer({ tierOf: tiers({ [F]: 'N' }) });
  scorer.score(frame(1, { resourceTokens: { [F]: 100 }, fileValues: [entry(F, at(10, 20, 30))] }));
  const source = frame(2, {
    growth: { stock: 400, resources: { [SKILL]: 20 } }, resourceTokens: { [SKILL]: 20 }, ordinal: 7,
    fileValues: [entry(F, at(11, 22, 45))],
  });
  source.recall = { priced: 1, net: 3 };
  source.S = 3000;
  source.p = 0.25;
  const scored = scorer.score(source);
  assert.deepEqual([...scored.growth.resources].sort(), [[F, 15], [SKILL, 20]].sort());
  assert.equal(scored.resourceTokens.get(F), 45);
  assert.equal(scored.growth.stock, 400);
  assert.equal(scored.L, 2000);
  assert.equal(scored.seq, 2);
  assert.equal(scored.mainCallOrdinal, 7);
  assert.deepEqual(scored.recall, { priced: 1, net: 3 });
  assert.equal(scored.S, 3000);
  assert.equal(scored.p, 0.25);
});

test('scoring changes neither the frame nor its maps', () => {
  const scorer = createFrameScorer({ tierOf: tiers() });
  const source = frame(2, {
    growth: { stock: 80, resources: { [F]: 60, [SKILL]: 5 } }, resourceTokens: { [F]: 100, [SKILL]: 5 },
    fileValues: [entry(F, at(10, 20, 30))],
  });
  const before = structuredClone(source);
  const scored = scorer.score(source);
  assert.deepEqual(source, before);
  assert.notEqual(scored.resourceTokens, source.resourceTokens);
  assert.notEqual(scored.growth.resources, source.growth.resources);
});

test('a scorer begun over the same frames reads the same, and what an earlier scorer held does not reach it', () => {
  const frames = [
    frame(1, { resourceTokens: { [F]: 40 }, fileValues: [entry(F, at(10, 20, 30))] }),
    frame(2, { growth: { stock: 100, resources: { [F]: 60 } }, resourceTokens: { [F]: 100 }, fileValues: [entry(F, at(14, 20, 90))] }),
  ];
  const run = tier => {
    const scorer = createFrameScorer({ tierOf: tiers({ [F]: tier }) });
    return frames.map(source => scorer.score(source));
  };
  assert.deepEqual(run('R'), run('R'));
  const [, secondR] = run('R');
  const [, secondA] = run('A');
  assert.deepEqual([...secondR.growth.resources], [[F, 4]]);
  assert.deepEqual([...secondA.growth.resources], [[F, 60]]);
});

// A file never counts for more than it holds: the contribution is the smaller of the estimate of its tier and its latest
// resident total, and a growth is the signed difference of that contribution, from zero.
test('an estimate above the resident total contributes the resident total, and each change of it is the growth', () => {
  const scorer = createFrameScorer({ tierOf: tiers() });
  const first = scorer.score(frame(1, { resourceTokens: { [F]: 40 }, fileValues: [entry(F, at(60, 80, 90))] }));
  assert.deepEqual([...first.resourceTokens], [[F, 40]]);
  // The resident total rises to 55 under the same estimate: the contribution follows it, 40 → 55.
  const second = scorer.score(frame(2, { growth: { stock: 50, resources: { [F]: 15 } }, resourceTokens: { [F]: 55 } }));
  assert.deepEqual([...second.resourceTokens], [[F, 55]]);
  assert.deepEqual([...second.growth.resources], [[F, 15]]);
  // It then passes the estimate, which takes over: 55 → 90, and a fall of the total below the estimate is a fall of it.
  const third = scorer.score(frame(3, { growth: { stock: 60, resources: { [F]: 45 } }, resourceTokens: { [F]: 100 } }));
  assert.deepEqual([...third.resourceTokens], [[F, 90]]);
  assert.deepEqual([...third.growth.resources], [[F, 35]]);
  const fourth = scorer.score(frame(4, { growth: { stock: 0, resources: { [F]: -30 } }, resourceTokens: { [F]: 70 } }));
  assert.deepEqual([...fourth.resourceTokens], [[F, 70]]);
  assert.deepEqual([...fourth.growth.resources], [[F, -20]]);
});

test('an estimate below the resident total contributes the estimate, in each tier', () => {
  for (const [tier, expected] of [['R', 10], ['S', 20], ['A', 30]]) {
    const scorer = createFrameScorer({ tierOf: tiers({ [F]: tier }) });
    const scored = scorer.score(frame(1, { resourceTokens: { [F]: 200 }, fileValues: [entry(F, at(10, 20, 30))] }));
    assert.deepEqual([...scored.resourceTokens], [[F, expected]], tier);
  }
});

test('a resident total that changes under an unchanged estimate moves the contribution by the change of the clamped value', () => {
  const scorer = createFrameScorer({ tierOf: tiers() });
  scorer.score(frame(1, { resourceTokens: { [F]: 20 }, fileValues: [entry(F, at(10, 50, 50))] }));
  // 20 → 80 under an estimate of 50: the contribution goes 20 → 50, and the file's own growth of 60 is not the one read.
  const rise = scorer.score(frame(2, { growth: { stock: 90, resources: { [F]: 60 } }, resourceTokens: { [F]: 80 } }));
  assert.deepEqual([...rise.growth.resources], [[F, 30]]);
  assert.deepEqual([...rise.resourceTokens], [[F, 50]]);
  // 80 → 120 and 120 → 60 stay above the estimate: the contribution does not move, so no growth is written.
  const above = scorer.score(frame(3, { growth: { stock: 60, resources: { [F]: 40 } }, resourceTokens: { [F]: 120 } }));
  assert.equal(above.growth.resources.has(F), false);
  const down = scorer.score(frame(4, { growth: { stock: 0, resources: { [F]: -60 } }, resourceTokens: { [F]: 60 } }));
  assert.equal(down.growth.resources.has(F), false);
  // Leaving the ledger is a total of zero: the whole contribution comes out.
  const gone = scorer.score(frame(5, { growth: { stock: 0, resources: { [F]: -60 } }, resourceTokens: { [F]: 0 } }));
  assert.deepEqual([...gone.growth.resources], [[F, -50]]);
  assert.deepEqual([...gone.resourceTokens], [[F, 0]]);
});

test('a resident total the scorer holds before the first estimate of the file bounds that estimate, and leaves the file out until then', () => {
  const scorer = createFrameScorer({ tierOf: tiers() });
  const early = scorer.score(frame(1, { resourceTokens: { [F]: 25 } }));
  assert.deepEqual([...early.resourceTokens], []);
  const stated = scorer.score(frame(2, { growth: { stock: 100, resources: { [F]: 0 } }, fileValues: [entry(F, at(10, 40, 60))] }));
  assert.deepEqual([...stated.resourceTokens], [[F, 25]]);
  assert.deepEqual([...stated.growth.resources], [[F, 25]]);
});

test('a file in tier N is held to its resident total as the others are, at its A', () => {
  const scorer = createFrameScorer({ tierOf: tiers({ [F]: 'N' }) });
  const first = scorer.score(frame(1, { resourceTokens: { [F]: 5 }, fileValues: [entry(F, at(1, 2, 30))] }));
  assert.deepEqual([...first.resourceTokens], [[F, 5]]);
  // Its resident total rises to 40 under an A of 45: it counts 5 → 40.
  const second = scorer.score(frame(2, { growth: { stock: 9, resources: { [F]: 35 } }, resourceTokens: { [F]: 40 }, fileValues: [entry(F, at(1, 2, 45))] }));
  assert.deepEqual([...second.resourceTokens], [[F, 40]]);
  assert.deepEqual([...second.growth.resources], [[F, 35]]);
});

test('an estimate of a file whose resident total the scorer has never seen counts nothing until the total arrives', () => {
  const scorer = createFrameScorer({ tierOf: tiers() });
  const stated = scorer.score(frame(1, { fileValues: [entry(F, at(10, 20, 30))] }));
  assert.deepEqual([...stated.resourceTokens], [[F, 0]]);
  const held = scorer.score(frame(2, { growth: { stock: 50, resources: { [F]: 25 } }, resourceTokens: { [F]: 25 } }));
  assert.deepEqual([...held.resourceTokens], [[F, 25]]);
  assert.deepEqual([...held.growth.resources], [[F, 25]]);
});
