// The reuse table: per share of a session's bucket, whether continuing it still beats a fresh subagent rebuilding that share.
import test from 'node:test';
import assert from 'node:assert/strict';

import { reuseTable } from '../lib/reuse-table.js';

const base = { L: 62_000, g: 1_000, cRatio: 10, dead: 10_000, rows: [{ tokens: 24_000 }, { tokens: 16_000 }] };

test('reuseTable sums the rounded token sizes of the rows into bucketTokens', () => {
  const table = reuseTable({ ...base, rows: [{ tokens: 10.4 }, { tokens: 10.4 }, { tokens: 0.4 }] });
  assert.equal(table.bucketTokens, 20, 'each row rounds before the sum, as the bucket summary shows it');
});

test('reuseTable charges cold write and warmup before comparing the next call to the fresh cycle', () => {
  // Half the bucket yields 30k warm, a 300k cold write and 300k ramp reads. Its 32k excess rent is
  // above the ~24.5k cold-only boundary but below the ~34.6k boundary including warmup.
  assert.deepEqual(reuseTable(base), {
    bucketTokens: 40_000, continueAtShare: { '25%': false, '50%': true, '75%': true, '100%': true },
  });
});

test('reuseTable charges the overhead floor and returns false at the exact EOQ boundary', () => {
  // At this price a quarter rebuilds 20k including the floor, for 475k of setup and 95k of EOQ headroom.
  const quote = { ...base, g: 9_500, cRatio: 12.5 };
  assert.equal(reuseTable({ ...quote, L: 114_999 }).continueAtShare['25%'], true);
  assert.equal(reuseTable({ ...quote, L: 115_000 }).continueAtShare['25%'], false);
});

test('only an expired cache makes the incumbent pay the full-stock cold-write premium', () => {
  const quote = { ...base, L: 60_000 };
  const warm = reuseTable(quote);
  assert.deepEqual(reuseTable({ ...quote, cacheTtl: 'not_expired' }), warm);
  assert.deepEqual(reuseTable({ ...quote, cacheTtl: 'unknown' }), warm);
  assert.deepEqual(reuseTable({ ...quote, cacheTtl: 'expired' }), {
    bucketTokens: 40_000, continueAtShare: { '25%': false, '50%': false, '75%': false, '100%': true },
  });
});

test('an expired incumbent must strictly beat the fresh quote', () => {
  const quote = { L: 2, g: 1, cRatio: 5, dead: 0, rows: [{ tokens: 1 }], cacheTtl: 'expired' };
  assert.equal(reuseTable(quote).continueAtShare['100%'], false);
  assert.equal(reuseTable({ ...quote, g: 4 }).continueAtShare['100%'], true);
});

test('an expired incumbent can win even when the full quotes round to the same number', () => {
  const quote = { ...base, L: 60_000, g: 869.2684016530642, cacheTtl: 'expired' };
  assert.equal(reuseTable(quote).continueAtShare['100%'], true);
});

test('an expired cache never credits the incumbent a discount', () => {
  const quote = { L: 3, g: 1, cRatio: 0.5, dead: 0, rows: [{ tokens: 1 }] };
  assert.deepEqual(reuseTable({ ...quote, cacheTtl: 'expired' }), reuseTable(quote));
});

test('reuseTable is null without usable stock, pricing inputs or a bucket', () => {
  assert.equal(reuseTable({ ...base, L: 9_999 }), null, 'stock below the overhead floor cannot price a warm reuse');
  assert.equal(reuseTable({ ...base, g: Number.NaN }), null);
  assert.equal(reuseTable({ ...base, cRatio: 0 }), null);
  assert.equal(reuseTable({ ...base, rows: [] }), null);
  assert.equal(reuseTable({ ...base, rows: [{ tokens: 0.4 }] }), null, 'a bucket that rounds to zero');
});
