// The settlement's wire shape, `lib/compaction-wire.js`: the three states of the steps a compaction needs, the settlement, the report and the list's results as the host sends them. The pricing they encode is `test/compaction-economics.test.js`; the results of the host's answers are `test/dsh.inner-monitor-settlement.test.js`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { settlementForSegment, settlementWithRecall } from '../lib/compaction-economics.js';
import {
  listWireOf, neededWireOf, reportWireOf, settlementWireOf,
} from '../lib/compaction-wire.js';
import {
  clearing, failedRow, handoffRow, paying,
} from './helpers/dsh-monitor-wire.js';

// A value as the channel carries it: `Infinity` and `NaN` become null, `undefined` goes, a Map is empty.
const roundTrip = value => JSON.parse(JSON.stringify(value));

// The steps a row needs as the formulas give them, said by hand: null is unknown, `Infinity` is never.
const said = needed => (needed === null ? { state: 'unknown' } : needed === Infinity ? { state: 'never' } : { state: 'finite', steps: needed });

// A segment of three compactions that ran 4, 3 and 2 steps, and a clear that cut 5 more off after the last. The first cuts 74000 tokens at a cost of 148000, so it pays back in two steps. The second cuts nothing. The third has no reading of its context.
const NO_CUT = { before: 100_000, after: 100_000, delta: 0, miss: 8_000 };
const SEGMENT = [paying(1, { stepN: 4 }), paying(2, { stepN: 3, contextChange: NO_CUT }), paying(3, { stepN: 2, contextChange: null })];
const row = (fields) => ({ costRebuild: 88_000, before: 100_000, ...fields });
const SETTLEMENT = {
  epoch: 1,
  count: 3,
  steps: 14,
  saved: 740_000,
  cost: 296_000,
  rows: [
    row({ id: 1, ordinal: 1, saved: 740_000, cost: 148_000, after: 26_000, cut: 74_000, follow: 10, sealAt: 4, needed: { state: 'finite', steps: 2 }, gap: -8 }),
    row({ id: 2, ordinal: 2, saved: 0, cost: 148_000, after: 100_000, cut: 0, follow: 7, sealAt: 7, needed: { state: 'never' }, gap: null }),
    {
      id: 3, ordinal: 3, saved: null, cost: null, before: null, after: null, cut: null, follow: 5, sealAt: 9, costRebuild: null, needed: { state: 'unknown' }, gap: null,
    },
  ],
};

test('the steps a compaction needs to pay back are one of three states, which a round trip through JSON keeps apart where a bare number would lose the difference between unknown and never', () => {
  assert.deepEqual(neededWireOf(3), { state: 'finite', steps: 3 });
  assert.deepEqual(neededWireOf(0), { state: 'finite', steps: 0 });
  assert.deepEqual(neededWireOf(null), { state: 'unknown' });
  assert.deepEqual(neededWireOf(Infinity), { state: 'never' });
  for (const needed of [3, 0, null, Infinity]) assert.deepEqual(roundTrip(neededWireOf(needed)), neededWireOf(needed), String(needed));
  assert.deepEqual([roundTrip(null), roundTrip(Infinity)], [null, null], 'precondition: the bare values merge');
});

test('a settlement keeps every figure the formulas give and says the needed steps of its rows in the three states; what it does not hold is not sent', () => {
  const formulas = settlementForSegment(SEGMENT, { epoch: 1, tailCalls: 5 });
  assert.deepEqual(formulas.rows.map(each => each.needed), [2, Infinity, null], 'precondition: the formulas give the three states');

  const wire = settlementWireOf(formulas);

  assert.deepEqual(wire, {
    epoch: formulas.epoch,
    count: formulas.count,
    steps: formulas.steps,
    saved: formulas.saved,
    cost: formulas.cost,
    rows: formulas.rows.map(each => ({ ...each, needed: said(each.needed) })),
  }, 'the formulas\' figures, row by row, with the needed steps said by hand');
  assert.deepEqual(wire, SETTLEMENT, 'and as worked out by hand');
  assert.deepEqual(roundTrip(wire), wire);
  assert.deepEqual(formulas.rows.map(each => each.needed), [2, Infinity, null], 'the formulas\' own rows are not changed');
});

test('a report is the settlement as the recall evidence adjusts it with the evidence it was adjusted by and without the adjustments the curve reads', () => {
  const recall = {
    steps: [{ at: 6, seq: 50, usage: { input: 20, output: 5, cacheRead: 600, cacheWrite: 0 }, ratio: 12, post: 1 }, { at: 8, seq: 51, resident: 4_000, fresh: 1_000, ratio: 12 }],
    cuts: [{ id: 1, tokens: 4_000 }],
  };
  const formulas = settlementWithRecall(settlementForSegment(SEGMENT, { epoch: 1, tailCalls: 5 }), recall);
  assert.ok(formulas.adjustments instanceof Map, 'precondition: the formulas keep their adjustments in a Map');

  const wire = reportWireOf(formulas);

  // The cut of 4000 tokens of the first compaction leaves 70000 a step: the 40000 its ten steps saved less are credited back, the pure request that the compaction's cut stood behind withdraws 70000 and costs 840 of its own less the 88000 rebuild the compaction already counted, the copy resident at step 8 takes 4000 more, and the 1000 of it that step carries first cost 11000 to write at the price ratio 12.
  assert.deepEqual(wire, {
    ...SETTLEMENT,
    saved: 626_000,
    cost: 219_840,
    rows: [
      { ...SETTLEMENT.rows[0], cut: 70_000, saved: 700_000, needed: { state: 'finite', steps: 3 }, gap: -7 },
      SETTLEMENT.rows[1],
      SETTLEMENT.rows[2],
    ],
    recall: { requests: 840, overlap: 88_000, writes: 11_000, withdrawn: 70_000, residence: 4_000, cutCredit: 40_000, partial: false },
  });
  assert.equal(Object.hasOwn(wire, 'adjustments'), false);
  assert.deepEqual(roundTrip(wire), wire);
});

test('a report with no recall evidence to adjust by is the base with a recall that is null, not one of zeros', () => {
  const base = settlementForSegment(SEGMENT, { epoch: 1, tailCalls: 5 });
  const formulas = settlementWithRecall(base, undefined);
  assert.equal(formulas, base, 'precondition: the formulas return the base itself');
  assert.equal(Object.hasOwn(formulas, 'recall'), false, 'precondition: and it holds no recall');

  const wire = reportWireOf(formulas);

  assert.deepEqual(wire, { ...SETTLEMENT, recall: null });
  assert.deepEqual(roundTrip(wire), wire);
});

test('the list result indexes the progress of the committed attempts by id and the settlement of a cleared segment by the first handoff that cleared it, and none is a Map', () => {
  // Four committed compactions of one step each, a failed attempt between, and the clears: the first of segment 0 cut two steps off, a load and a second clear of the same segment are none, and the clear of segment 1 finds no compaction in it.
  const attempts = [paying(1, { stepN: 1 }), paying(2, { stepN: 1 }), paying(3, { stepN: 1 }), failedRow(4), paying(5, { stepN: 1, contextChange: null })];
  const handoffs = [clearing(10, 1, 2), handoffRow(11), clearing(12, 1, 9), clearing(13, 2, 0)];

  const wire = listWireOf(attempts, handoffs);

  assert.deepEqual(wire.payback, { 1: 250, 2: 200, 3: 150, 5: null }, 'the failed attempt has none; the one whose figures are not known has null');
  const unpriced = {
    saved: null, cost: null, before: null, after: null, cut: null, costRebuild: null, needed: { state: 'unknown' }, gap: null,
  };
  assert.deepEqual(wire.settlements, {
    10: {
      epoch: 1,
      count: 4,
      steps: 6,
      saved: 888_000,
      cost: 444_000,
      rows: [
        row({ id: 1, ordinal: 1, saved: 370_000, cost: 148_000, after: 26_000, cut: 74_000, follow: 5, sealAt: 1, needed: { state: 'finite', steps: 2 }, gap: -3 }),
        row({ id: 2, ordinal: 2, saved: 296_000, cost: 148_000, after: 26_000, cut: 74_000, follow: 4, sealAt: 2, needed: { state: 'finite', steps: 2 }, gap: -2 }),
        row({ id: 3, ordinal: 3, saved: 222_000, cost: 148_000, after: 26_000, cut: 74_000, follow: 3, sealAt: 3, needed: { state: 'finite', steps: 2 }, gap: -1 }),
        {
          ...unpriced, id: 5, ordinal: 5, follow: 2, sealAt: 4,
        },
      ],
    },
  }, 'by handoff 10, which cleared segment 0 first; the segment holds four compactions, one of them with no figures');
  assert.deepEqual(roundTrip(wire), wire);
  assert.deepEqual(listWireOf([], []), { payback: {}, settlements: {} }, 'a session with none has two empty objects');
  assert.deepEqual(listWireOf([paying(1, { stepN: 1 })], []), { payback: { 1: 0 }, settlements: {} }, 'a segment no clear cut off has no settlement and no step known to have followed its compaction');
});
