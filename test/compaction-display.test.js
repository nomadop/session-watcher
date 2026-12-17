// The settlement's display derivations, `lib/compaction-display.js`: the display ordinals of the attempts, the status a row shows, the unexpected cache rebuild and the cold summary call, read from the monitor's rows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ordinalsOf, unexpectedMissOf, isColdCall, MISS_WARNING_PERCENT, shownStatusOf,
} from '../lib/compaction-display.js';
import {
  attemptRow, failedRow, progressRow, paying, rebuilt,
} from './helpers/dsh-monitor-wire.js';

test('an attempt\'s display ordinal is its place among the attempts of its segment, counted from one, whatever its seq', () => {
  const attempts = [attemptRow(3), failedRow(17), progressRow(40, 'generating')];
  assert.deepEqual(ordinalsOf(attempts), { 3: { epoch: 1, ordinal: 1 }, 17: { epoch: 1, ordinal: 2 }, 40: { epoch: 1, ordinal: 3 } });
  assert.deepEqual(ordinalsOf([]), {});
  const withUnknown = [attemptRow(5), attemptRow(9, { status: 'unknown', slots: null, endedAt: null })];
  assert.deepEqual(ordinalsOf(withUnknown), { 5: { epoch: 1, ordinal: 1 }, 9: { epoch: 1, ordinal: 2 } }, 'an attempt with no terminal evidence counts like any other');
});

test('the ordinal restarts at one in each segment, a segment is the host\'s boundary count plus one, and a segment with no attempt keeps its number unused', () => {
  const attempts = [0, 0, 1, 1, 3].map((epoch, at) => attemptRow(10 + at, { epoch }));
  assert.deepEqual(Object.values(ordinalsOf(attempts)).map(({ epoch, ordinal }) => [epoch, ordinal]), [[1, 1], [1, 2], [2, 1], [2, 2], [4, 1]], 'the segments skipped by no attempt are not renumbered');
  const { epoch: _, ...older } = attemptRow(7);
  assert.deepEqual(ordinalsOf([older, attemptRow(8, { epoch: 0 })]), { 7: { epoch: 1, ordinal: 1 }, 8: { epoch: 1, ordinal: 2 } }, 'a row from a host that sends no segment reads as the first');
});

test('the status a row shows is paid for a compaction whose progress is a whole and its own status otherwise', () => {
  const at = percent => ({ 1: percent });
  assert.equal(shownStatusOf(paying(1), at(100)), 'paid');
  assert.equal(shownStatusOf(paying(1), at(250)), 'paid');
  assert.equal(shownStatusOf(paying(1), at(99)), 'committed');
  assert.equal(shownStatusOf(paying(1), at(null)), 'committed');
  assert.equal(shownStatusOf(paying(1), {}), 'committed');
  assert.equal(shownStatusOf(paying(2), at(100)), 'committed');
  assert.equal(shownStatusOf(failedRow(3), { 3: 100 }), 'failed', 'only a committed compaction can have paid back');
});

const warnedIds = attempts => [...unexpectedMissOf(attempts)].sort((a, b) => a - b);

test('a cache rebuild is unexpected when it exceeds the context\'s growth since the previous compaction of its segment by more than 30 percent of that compaction\'s context', () => {
  const after = (grown, miss) => [rebuilt(1, 10_000, 0), rebuilt(2, 10_000 + grown, miss)];
  assert.deepEqual(warnedIds(after(2_000, 2_004)), [], 'a rebuild a little above the growth is within the tolerance');
  assert.deepEqual(warnedIds(after(2_000, 5_000)), [], 'a shortfall of exactly 30 percent of 10000 is not past it');
  assert.deepEqual(warnedIds(after(2_000, 5_001)), [2], 'one token past it is');
  assert.deepEqual(warnedIds(after(-2_000, 1_000)), [], 'a context that shrank has a negative growth, and the shortfall 3000 is not past it either');
  assert.deepEqual(warnedIds(after(-2_000, 1_001)), [2]);
  assert.deepEqual(warnedIds(after(5_000, 0)), [], 'a rebuild below the growth never warns');
  assert.deepEqual(warnedIds(after(0, 10_000)), [2], 'a rebuild of the whole context against none grown');
});

test('only a committed compaction after another of its own segment can warn, the previous one being the nearest committed one whatever its own rebuild was', () => {
  assert.deepEqual(warnedIds([rebuilt(1, 10_000, 9_999)]), [], 'the first of a segment has none to compare with');
  assert.deepEqual(warnedIds([rebuilt(1, 10_000, 0, { epoch: 0 }), rebuilt(2, 10_000, 9_999, { epoch: 1 })]), [], 'the previous compaction of another segment is none');
  const { epoch: _, ...older } = rebuilt(1, 10_000, 0);
  assert.deepEqual(warnedIds([older, rebuilt(2, 10_000, 9_999, { epoch: undefined })]), [2], 'a row from a host that sends no segment is in the first');
  assert.deepEqual(warnedIds([rebuilt(1, 10_000, 0), failedRow(2), rebuilt(3, 12_000, 9_000)]), [3], 'a failed attempt between them is skipped');
  const noise = status => [rebuilt(1, 10_000, 0), rebuilt(2, 50_000, 0, { status, slots: null }), rebuilt(3, 12_000, 4_000)];
  for (const status of ['failed', 'cancelled', 'generating', 'validating', 'unknown']) assert.deepEqual(warnedIds(noise(status)), [], `${status}: neither warned nor the previous`);
  assert.deepEqual(warnedIds([rebuilt(1, 10_000, 0), rebuilt(2, 11_000, 50_000), rebuilt(3, 12_000, 1_004)]), [2], 'a warned compaction is the previous one all the same, and an ordinary rebuild after it is none');
});

test('what the comparison needs must be known: the context after both compactions, the rebuild of this one and a context after the previous one that is not none', () => {
  assert.deepEqual(warnedIds([rebuilt(1, 10_000, 0), rebuilt(2, 12_000, 9_000)]), [2], 'the control');
  const of = overrides => warnedIds([rebuilt(1, 10_000, 0), rebuilt(2, 12_000, 9_000, overrides)]);
  assert.deepEqual(of({ contextChange: null }), []);
  assert.deepEqual(of({ contextChange: undefined }), []);
  assert.deepEqual(of({ contextChange: { before: 11_000, after: null, delta: null, miss: 9_000 } }), [], 'no context after it');
  assert.deepEqual(of({ contextChange: { before: 5_000, after: 4_000, delta: -1_000, miss: null } }), [], 'no rebuild, which is not a rebuild of none');
  assert.deepEqual(of({ contextChange: { before: 11_000, after: 12_000, delta: 1_000 } }), [], 'a row from a host that sends none');
  const from = overrides => warnedIds([rebuilt(1, 10_000, 0, overrides), rebuilt(2, 2_000, 9_000)]);
  assert.deepEqual(from({}), [2], 'the control');
  assert.deepEqual(from({ contextChange: null }), []);
  assert.deepEqual(from({ contextChange: { before: 11_000, after: null, delta: null, miss: 0 } }), [], 'no context after the previous one');
  assert.deepEqual(from({ contextChange: { before: 1_000, after: 0, delta: -1_000, miss: 0 } }), [], 'a context of none has no share to take');
  assert.deepEqual(warnedIds([rebuilt(1, 10_000, 0), rebuilt(2, 11_000, 0, { contextChange: { before: 11_000, after: null, delta: null, miss: 0 } }), rebuilt(3, 12_000, 9_000)]), [], 'the previous one is the nearest, not the nearest that is known');
});

test('whether a rebuild is unexpected does not depend on the order the rows arrive in', () => {
  const attempts = [rebuilt(1, 10_000, 0), rebuilt(2, 12_000, 9_000), rebuilt(3, 13_000, 1_004), rebuilt(4, 5_000, 90_000, { epoch: 1 })];
  assert.deepEqual(warnedIds(attempts), [2]);
  assert.deepEqual(warnedIds([...attempts].reverse()), [2]);
  assert.deepEqual(warnedIds([]), []);
});

test('a summary call is cold when its cache read falls short of the context before by more than the unexpected-rebuild share, and not at the share itself', () => {
  const warm = 1_000 * (100 - MISS_WARNING_PERCENT) / 100;
  assert.equal(isColdCall({ cacheRead: warm }, 1_000), false, 'at the share');
  assert.equal(isColdCall({ cacheRead: warm - 1 }, 1_000), true, 'beyond it');
  assert.equal(isColdCall({ cacheRead: 1_200 }, 1_000), false, 'a read above the context is warm');
});

test('without a context before to compare with, a call is cold only when it read nothing from the cache, and one with no usage is never cold', () => {
  for (const before of [null, undefined, 0, -5]) {
    assert.equal(isColdCall({ cacheRead: 0 }, before), true, `before ${before}`);
    assert.equal(isColdCall({ cacheRead: 1 }, before), false, `before ${before}`);
  }
  assert.equal(isColdCall(null, 1_000), false);
  assert.equal(isColdCall(null, null), false);
});
