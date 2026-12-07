// The slot cut solver (`lib/slot-partition.js`): pure, integer, with the tie rule inside its comparison. Expected values come from formula substitution or from enumerating every cut set of a small sequence.
import test from 'node:test';
import assert from 'node:assert/strict';

import { GAP_TIERS, partitionSlots } from '../lib/slot-partition.js';
import { SLOT_SEGMENTATION } from '../lib/constants.js';

const TIERS = ['a', 'b', 'c', 'd'];
// The spec's tier-to-length mapping, written out here so a change to the module's own map is not its own oracle.
const LENGTH_KEY = { a: 'user', b: 'hostStop', c: 'distinct', d: 'indistinct' };

// Small values make totals collide; the constants' own values are what a caller without parameters gets.
const SMALL_PARAM_SETS = [
  { user: 1, hostStop: 1, distinct: 1, indistinct: 1 },
  { user: 1, hostStop: 2, distinct: 3, indistinct: 4 },
  { user: 2, hostStop: 3, distinct: 3, indistinct: 5 },
  { user: 3, hostStop: 3, distinct: 3, indistinct: 3 },
];
const PARAM_SETS = [SLOT_SEGMENTATION.naturalLengths, ...SMALL_PARAM_SETS];

// The calls of a sequence from the tiers of the gaps before its second and later calls; the first call has no gap.
const callsOf = tiers => [{ gap: null }, ...[...tiers].map(gap => ({ gap }))];
const paramsOf = naturalLengths => ({ naturalLengths });
const solve = (tiers, naturalLengths) => partitionSlots(callsOf(tiers), paramsOf(naturalLengths));

function seeded(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6D2B79F5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), state | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const randomTiers = (rand, count) => Array.from({ length: count }, () => TIERS[Math.floor(rand() * TIERS.length)]).join('');

function* allTiers(count) {
  for (let k = 0; k < 4 ** count; k++) {
    let rest = k;
    let tiers = '';
    for (let i = 0; i < count; i++) { tiers += TIERS[rest % 4]; rest = Math.floor(rest / 4); }
    yield tiers;
  }
}

function deepFreeze(value) {
  if (value !== null && typeof value === 'object') Object.values(value).forEach(deepFreeze);
  return Object.freeze(value);
}

// The objective of a cut set over `tiers.length + 1` calls: each segment's length squared, each cut at the square of its tier's natural length.
function totalOf(tiers, cuts, lengths) {
  let total = 0;
  let from = 0;
  for (const cut of cuts) {
    total += (cut - from) ** 2 + lengths[LENGTH_KEY[tiers[cut - 1]]] ** 2;
    from = cut;
  }
  return total + (tiers.length + 1 - from) ** 2;
}

const lexCompare = (x, y) => {
  for (let i = 0; i < Math.min(x.length, y.length); i++) if (x[i] !== y[i]) return x[i] - y[i];
  return x.length - y.length;
};

// Every cut set of the sequence, scored: `optima` are those at the least total, `best` the one the rule picks, fewest cuts and then the lexicographically smaller sequence.
function enumerate(tiers, lengths) {
  const count = tiers.length + 1;
  let least = Infinity;
  let optima = [];
  for (let mask = 0; mask < 2 ** (count - 1); mask++) {
    const cuts = [];
    for (let i = 1; i < count; i++) if (mask & (1 << (i - 1))) cuts.push(i);
    const total = totalOf(tiers, cuts, lengths);
    if (total < least) { least = total; optima = [cuts]; } else if (total === least) optima.push(cuts);
  }
  const best = optima.reduce((kept, cuts) => (cuts.length - kept.length || lexCompare(cuts, kept)) < 0 ? cuts : kept);
  return { optima, best };
}

// The cuts of `count` calls whose gaps share one tier, by formula: for each segment count the balanced split is the least sum of squares; the least total takes the fewest segments, and the smaller segments come first for the smaller cut sequence.
function evenRunCuts(count, naturalLength) {
  let best;
  for (let segments = 1; segments <= count; segments++) {
    const small = Math.floor(count / segments);
    const large = count % segments;
    const total = (segments - large) * small ** 2 + large * (small + 1) ** 2 + (segments - 1) * naturalLength ** 2;
    if (best === undefined || total < best.total) best = { total, segments };
  }
  const small = Math.floor(count / best.segments);
  const large = count % best.segments;
  const cuts = [];
  let at = 0;
  for (let i = 0; i < best.segments - 1; i++) { at += small + (i >= best.segments - large ? 1 : 0); cuts.push(at); }
  return cuts;
}

// A cut splits a span of m calls into ⌊m/2⌋ and ⌈m/2⌉ at the largest gain, 2·⌊m/2⌋·⌈m/2⌉, against the cut's cost.
const splitGain = span => 2 * Math.floor(span / 2) * Math.ceil(span / 2);
const smallestSpanWithGain = (gain, from = 2) => { let span = from; while (splitGain(span) < gain) span++; return span; };

test('the tier map names the natural length each gap tier cuts at', () => {
  assert.deepEqual({ ...GAP_TIERS }, LENGTH_KEY);
  for (const key of Object.values(GAP_TIERS)) assert.ok(Object.hasOwn(SLOT_SEGMENTATION.naturalLengths, key), key);
});

test('fewer than two calls have no cut', () => {
  assert.deepEqual(partitionSlots([]), []);
  assert.deepEqual(partitionSlots([{ gap: null }]), []);
});

test('the result lists the chosen cuts in ascending order from the second call, never the start', () => {
  const rand = seeded(11);
  for (let trial = 0; trial < 60; trial++) {
    const count = 2 + Math.floor(rand() * 40);
    const cuts = solve(randomTiers(rand, count - 1), SMALL_PARAM_SETS[trial % SMALL_PARAM_SETS.length]);
    assert.ok(cuts.every((cut, i) => Number.isInteger(cut) && cut >= 1 && cut < count && (i === 0 || cut > cuts[i - 1])), `${cuts}`);
  }
});

test('the same input gives the same output however often it is called, in fresh arrays, and a frozen input is read without being written', () => {
  const calls = deepFreeze(callsOf('d'.repeat(46)));
  const params = deepFreeze(paramsOf({ user: 2, hostStop: 3, distinct: 4, indistinct: 5 }));
  const first = partitionSlots(calls, params);
  assert.ok(first.length > 0, 'a solve that cuts, so the comparison is not of two empty results');
  partitionSlots(deepFreeze(callsOf('abcdabcd')), params);
  partitionSlots(calls);
  const second = partitionSlots(calls, params);
  assert.deepEqual(second, first);
  assert.notEqual(second, first);
  first.push(-1);
  assert.deepEqual(partitionSlots(calls, params), second);
});

test('the cuts are the least total of every cut set of every small sequence, ties going to fewer cuts and then to the smaller cut sequence', () => {
  let tiedAcrossCounts = 0;
  let tiedAtOneCount = 0;
  let cutting = 0;
  for (const naturalLengths of PARAM_SETS) {
    for (let count = 1; count <= 8; count++) {
      for (const tiers of allTiers(count - 1)) {
        const { optima, best } = enumerate(tiers, naturalLengths);
        assert.deepEqual(solve(tiers, naturalLengths), best, `${tiers} @ ${JSON.stringify(naturalLengths)}`);
        if (new Set(optima.map(cuts => cuts.length)).size > 1) tiedAcrossCounts++;
        if (optima.filter(cuts => cuts.length === best.length).length > 1) tiedAtOneCount++;
        if (best.length > 0) cutting++;
      }
    }
  }
  assert.ok(tiedAcrossCounts > 0 && tiedAtOneCount > 0 && cutting > 0, 'the enumeration holds both kinds of tie and results that cut');
});

test('the cuts are the same on longer sequences drawn with a fixed seed', () => {
  const rand = seeded(7);
  for (let trial = 0; trial < 36; trial++) {
    const tiers = randomTiers(rand, 8 + (trial % 8));
    const naturalLengths = SMALL_PARAM_SETS[trial % SMALL_PARAM_SETS.length];
    assert.deepEqual(solve(tiers, naturalLengths), enumerate(tiers, naturalLengths).best, `${tiers} @ ${JSON.stringify(naturalLengths)}`);
  }
});

test('a run of one tier is cut into the balanced segments of the formula, for every length of run and every tier', () => {
  for (const tier of TIERS) {
    for (let count = 1; count <= 150; count++) {
      const naturalLength = SLOT_SEGMENTATION.naturalLengths[LENGTH_KEY[tier]];
      assert.deepEqual(solve(tier.repeat(count - 1), SLOT_SEGMENTATION.naturalLengths), evenRunCuts(count, naturalLength), `${count} calls at ${tier}`);
    }
  }
});

test('a gain exactly equal to the cut cost does not cut, one call more cuts at the middle, and one call fewer does not', () => {
  const ties = [];
  for (let length = 2; length <= 70; length++) {
    const span = smallestSpanWithGain(length * length);
    if (splitGain(span) === length * length) ties.push({ length, span });
  }
  assert.ok(ties.length >= 2, 'more than one exact tie exists in the swept natural lengths');
  for (const { length, span } of ties) {
    const lengths = { user: 1, hostStop: length, distinct: length, indistinct: length };
    const whole = 'b'.repeat(span - 1);
    assert.equal(totalOf(whole, [], lengths), totalOf(whole, [Math.floor(span / 2)], lengths), `span ${span} at ${length}: unsplit equals split`);
    assert.deepEqual(solve(whole, lengths), [], `span ${span} at ${length}`);
    const longer = 'b'.repeat(span);
    assert.ok(splitGain(span + 1) > length * length);
    assert.deepEqual(solve(longer, lengths), [Math.floor((span + 1) / 2)], `span ${span + 1} at ${length}`);
    const shorter = 'b'.repeat(span - 2);
    assert.ok(splitGain(span - 1) < length * length);
    assert.deepEqual(solve(shorter, lengths), [], `span ${span - 1} at ${length}`);
    if (span + 1 <= 18) {
      assert.deepEqual(solve(whole, lengths), enumerate(whole, lengths).best);
      assert.deepEqual(solve(longer, lengths), enumerate(longer, lengths).best);
    }
  }
});

test('equal totals at one cut count go to the lexicographically smaller cut sequence', () => {
  const length = 12;
  const lengths = { user: 1, hostStop: 1, distinct: 1, indistinct: length };
  const span = 2 * Math.floor(smallestSpanWithGain(length * length + 1) / 2) + 1;
  const tiers = 'd'.repeat(span - 1);
  const left = Math.floor(span / 2);
  const { optima, best } = enumerate(tiers, lengths);
  assert.equal(totalOf(tiers, [left], lengths), totalOf(tiers, [left + 1], lengths));
  assert.ok(optima.some(cuts => cuts.join() === `${left + 1}`) && optima.some(cuts => cuts.join() === `${left}`), 'both near-middle cuts are optimal');
  assert.deepEqual(best, [left]);
  assert.deepEqual(solve(tiers, lengths), [left]);
});

test('solving from a later start returns the tail of the solve from the earlier start, whatever gap the new start carries', () => {
  const rand = seeded(23);
  const trials = [
    ...[...allTiers(6)].map((tiers, i) => [tiers, SMALL_PARAM_SETS[i % SMALL_PARAM_SETS.length]]),
    ...Array.from({ length: 40 }, (_, i) => [randomTiers(rand, 30 + (i % 20)), PARAM_SETS[i % PARAM_SETS.length]]),
  ];
  let restarted = 0;
  for (const [tiers, naturalLengths] of trials) {
    const calls = callsOf(tiers);
    const params = paramsOf(naturalLengths);
    const cuts = partitionSlots(calls, params);
    for (const cut of cuts) {
      restarted++;
      assert.deepEqual(partitionSlots(calls.slice(cut), params), cuts.filter(later => later > cut).map(later => later - cut), `${tiers} restarted at ${cut}`);
    }
  }
  assert.ok(restarted > 100, 'many restarts at a chosen cut');
  const params = paramsOf({ user: 1, hostStop: 1, distinct: 1, indistinct: 5 });
  const calls = callsOf('d'.repeat(34));
  const expected = partitionSlots(calls, params);
  assert.ok(expected.length > 0);
  for (const gap of [undefined, null, 'a', 'b', 'c', 'd']) assert.deepEqual(partitionSlots([{ gap }, ...calls.slice(1)], params), expected);
});

test('appended calls move the cuts of a whole re-solve, while solving only the calls after the stored end leaves the stored cuts and cuts the new calls', () => {
  const length = 12;
  const lengths = { user: 1, hostStop: length, distinct: length, indistinct: length };
  const storedCount = smallestSpanWithGain(length ** 2 + 1);
  const appendedCount = storedCount + 2;
  const tiers = 'b'.repeat(storedCount + appendedCount - 1);
  const calls = callsOf(tiers);
  const stored = partitionSlots(calls.slice(0, storedCount), paramsOf(lengths));
  assert.deepEqual(stored, evenRunCuts(storedCount, length));
  assert.ok(stored.length > 0, 'the stored slots hold a real cut');
  // Re-solving everything moves a cut the stored sequence already holds.
  const whole = partitionSlots(calls, paramsOf(lengths));
  assert.deepEqual(whole, evenRunCuts(storedCount + appendedCount, length));
  assert.notDeepEqual(whole.filter(cut => cut < storedCount), stored);
  // The caller keeps the stored cuts and solves from the stored end: the new start is a free cut, so only the new calls are cut.
  const appended = partitionSlots(calls.slice(storedCount), paramsOf(lengths));
  assert.deepEqual(appended, evenRunCuts(appendedCount, length));
  assert.ok(appended.length > 0 && appended.every(cut => cut >= 1 && cut < appendedCount));
  const assembled = [...stored, storedCount, ...appended.map(cut => cut + storedCount)];
  assert.deepEqual(assembled.slice(0, stored.length), stored);
  assert.ok(assembled.every((cut, i) => i === 0 || cut > assembled[i - 1]));
  assert.ok(totalOf(tiers, assembled, lengths) > totalOf(tiers, whole, lengths), 'the stored boundary constrains, it is not what a fresh solve would pick');
});

test('a span between two user-message gaps with only indistinct gaps inside is not cut in the middle up to the critical length, and is cut near the middle beyond it', () => {
  // A short run of indistinct gaps on each side of the span, each behind a user gap that the span's length pays for.
  const lead = 3;
  const flanked = span => `${'d'.repeat(lead - 1)}a${'d'.repeat(span - 1)}a${'d'.repeat(lead - 1)}`;
  const criticalOf = limit => { let span = 2; while (splitGain(span) <= limit ** 2) span++; return span; };
  for (const naturalLengths of [SLOT_SEGMENTATION.naturalLengths, { user: 1, hostStop: 1, distinct: 1, indistinct: 5 }, { user: 1, hostStop: 1, distinct: 1, indistinct: 6 }]) {
    const limit = naturalLengths.indistinct;
    const first = criticalOf(limit);
    assert.ok(2 * lead * Math.floor((first - 3) / 2) > naturalLengths.user ** 2, 'each user cut earns more than it costs at every span tried');
    assert.ok(splitGain(lead) < limit ** 2, 'the run beside the span is too short to be cut itself');
    for (let span = first - 3; span < first; span++) {
      assert.deepEqual(solve(flanked(span), naturalLengths), [lead, lead + span], `span ${span} @ ${limit}`);
    }
    for (let span = first; span < first + 3; span++) {
      assert.deepEqual(solve(flanked(span), naturalLengths), [lead, lead + Math.floor(span / 2), lead + span], `span ${span} @ ${limit}`);
    }
  }
  for (const indistinct of [3, 4, 5, 6]) {
    const lengths = { user: 1, hostStop: 1, distinct: 1, indistinct };
    const first = criticalOf(indistinct);
    for (let span = first - 2; span < first + 3; span++) {
      assert.deepEqual(solve(flanked(span), lengths), enumerate(flanked(span), lengths).best, `span ${span} @ ${indistinct}`);
    }
  }
});

test('raising the natural length of a tier never adds cuts at gaps of that tier', () => {
  const strictDrops = Object.fromEntries(TIERS.map(tier => [tier, 0]));
  const check = (tiers, naturalLengths, tier, ladder) => {
    const counts = ladder.map(length => {
      const cuts = solve(tiers, { ...naturalLengths, [LENGTH_KEY[tier]]: length });
      return cuts.filter(cut => tiers[cut - 1] === tier).length;
    });
    counts.slice(1).forEach((count, i) => {
      assert.ok(count <= counts[i], `${tiers}: tier ${tier} cuts at ${ladder.join()} are ${counts}`);
      if (count < counts[i]) strictDrops[tier]++;
    });
  };
  const small = Array.from({ length: 9 }, (_, i) => i + 1);
  for (const tiers of allTiers(6)) for (const tier of TIERS) check(tiers, SMALL_PARAM_SETS[2], tier, small);
  const rand = seeded(5);
  const wide = Array.from({ length: 40 }, (_, i) => i + 1);
  for (let trial = 0; trial < 12; trial++) for (const tier of TIERS) check(randomTiers(rand, 60), SLOT_SEGMENTATION.naturalLengths, tier, wide);
  for (const tier of TIERS) assert.ok(strictDrops[tier] > 0, `tier ${tier} loses cuts somewhere on the ladder`);
});

test('without a parameter object the constants are the parameters, and a passed object is read instead', () => {
  const tiers = 'd'.repeat(47);
  const byDefault = partitionSlots(callsOf(tiers));
  assert.ok(byDefault.length > 0);
  assert.deepEqual(byDefault, partitionSlots(callsOf(tiers), SLOT_SEGMENTATION));
  assert.deepEqual(byDefault, evenRunCuts(48, SLOT_SEGMENTATION.naturalLengths.indistinct));
  const passed = { user: 1, hostStop: 1, distinct: 1, indistinct: 2 * SLOT_SEGMENTATION.naturalLengths.indistinct };
  assert.deepEqual(solve(tiers, passed), evenRunCuts(48, passed.indistinct));
  assert.deepEqual(solve(tiers, passed), []);
  const narrow = { user: 1, hostStop: 1, distinct: 1, indistinct: 1 };
  assert.deepEqual(solve(tiers.slice(0, 9), narrow), enumerate(tiers.slice(0, 9), narrow).best);
  assert.notDeepEqual(solve(tiers.slice(0, 9), narrow), partitionSlots(callsOf(tiers.slice(0, 9))));
});

test('a gap tier that is none of the four, or a natural length that is not a positive integer, is refused instead of costed as NaN', () => {
  for (const gap of ['e', '', undefined, null, 'distinct', 3]) {
    assert.throws(() => partitionSlots([{ gap: null }, { gap }]), { name: 'TypeError' }, String(gap));
  }
  for (const length of [0, -1, 1.5, NaN, Infinity, undefined, '6']) {
    assert.throws(() => solve('a', { ...SLOT_SEGMENTATION.naturalLengths, user: length }), { name: 'RangeError' }, String(length));
  }
});
