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

test('reuseTable is null without usable stock, pricing inputs or a bucket', () => {
  assert.equal(reuseTable({ ...base, L: 9_999 }), null, 'stock below the overhead floor cannot price a warm reuse');
  assert.equal(reuseTable({ ...base, g: Number.NaN }), null);
  assert.equal(reuseTable({ ...base, cRatio: 0 }), null);
  assert.equal(reuseTable({ ...base, rows: [] }), null);
  assert.equal(reuseTable({ ...base, rows: [{ tokens: 0.4 }] }), null, 'a bucket that rounds to zero');
});
