// The merged prune strategy (`lib/inner-seal/merged-prune.js`) through `pruneChanges`, with the real selector of the handoff tiers (`createFileValues`) over no port, so a file is one layer of its lines. The fixtures price a row (`n: text`) by its text length, so the fill's cut points are the ones each case names.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';

import { ATTRIBUTION_LIMITS, MERGED_FILL_CAP } from '../lib/constants.js';
import { emptyTable, noteCarrier } from '../lib/carrier-state-table.js';
import { createFileValues } from '../lib/file-valuation.js';
import { mergedStrategy } from '../lib/inner-seal/merged-prune.js';
import { pruneChanges } from '../lib/inner-seal/prune.js';

const KEY = '/repo/m.js';
const realSelector = createFileValues({ tree: { stat: () => null, readText: () => null }, symbols: null, limits: ATTRIBUTION_LIMITS, onDiagnostic: () => {} }).selectedLinesOf;

// A fixture is the file's lines; the row of line `n` is `n: ` and its text, so a text of `cost - 3` characters costs `cost`.
const textOf = (letter, cost) => letter.repeat(cost - 3);
// Five lines with row costs 250/550/800/1000/1020 cumulative: S = [1], the cap = [1, 2], B = [1, 2, 3], A = [1..5].
const FIVE = [250, 300, 250, 200, 20].map((cost, index) => textOf('abcde'[index], cost));
// Two lines with row costs 60 and 40: R = [1], S = [1, 2].
const TWO = [textOf('x', 60), textOf('y', 40)];

const entryOf = (rows, numbers = rows.map((_, index) => index + 1)) => ({
  path: KEY, displayPath: KEY, state: 'readable', totalLines: rows.length, write: numbers.map(number => [number, rows[number - 1]]),
});
const currentOf = rows => ({ paths: new Map([[KEY, { displayPath: KEY, read: { text: `${rows.join('\n')}\n` } }]]), skills: new Map() });
// The table in which the lines of `rows` at `numbers` are pruned.
const tableOf = (rows, numbers) => noteCarrier(emptyTable(), { seq: 1, written: [], skills: [], pruned: { files: [{ path: KEY, lines: numbers.map(number => rows[number - 1]) }], skills: [] } });

// The lines the file keeps and the tier its pruned record gives it, through the executor.
function run({ rows = FIVE, numbers, pruned = [3, 4], stage, formal = 'A', scores, selectLines = realSelector }) {
  const strategy = mergedStrategy({
    stage,
    selectLines,
    table: tableOf(rows, pruned),
    formalTierOf: formal === null ? null : () => formal,
    scores,
  });
  const { changes, pruned: record } = pruneChanges({ changes: { paths: [entryOf(rows, numbers)] }, current: currentOf(rows), strategy });
  return { kept: (changes.paths[0].write ?? []).map(([number]) => number), tier: record?.files[0]?.tier };
}
const quote = options => run({ ...options, stage: 'quote' });
const commit = ({ t, ...options }) => run({ ...options, stage: 'commit', scores: t === undefined ? undefined : { [KEY]: t } });

describe('quote (M10)', () => {
  test('M10 keeps the cap\'s fill and, of the reread lines, those the formal tier\'s fill shows; M7 the reread lines are the pruned fingerprints', () => {
    assert.deepEqual(quote({ formal: 'B' }).kept, [1, 2, 3]);
    assert.deepEqual(quote({ formal: 'A' }).kept, [1, 2, 3, 4], 'line 5 is no reread line and stays pruned');
  });

  test('M8 with no live watcher there is no formal tier and no reread line', () => {
    assert.deepEqual(quote({ formal: null }).kept, [1, 2]);
  });
});

describe('commit, the reread part (M11)', () => {
  test('M11 a reread line stays only where the formal tier and the committing score both show it', () => {
    assert.deepEqual(commit({ formal: 'B', t: 'A' }).kept, [1, 2, 3], 'the formal tier B shows 3 and not 4');
    assert.deepEqual(commit({ formal: 'A', t: 'B' }).kept, [1, 2, 3], 'the score B shows 3 and not 4');
  });

  test('M11 a missing score and an illegal one fill at the cap: no reread line past it, and no tier handed to the selector', () => {
    assert.deepEqual(commit({ formal: 'A' }).kept, [1, 2]);
    assert.deepEqual(commit({ formal: 'A', t: 'INVALID' }).kept, [1, 2]);
  });
});

describe('commit, the new part (M11)', () => {
  const kept = tier => commit({ rows: TWO, pruned: [], t: tier }).kept;

  test('M11 a new line is kept by the score at N, R and S, as the tier selects it', () => {
    assert.deepEqual(kept('N'), []);
    assert.deepEqual(kept('R'), [1]);
    assert.deepEqual(kept('S'), [1, 2]);
  });

  test('M11 a new line scored B or A is kept at the cap', () => {
    assert.deepEqual(commit({ pruned: [], t: 'B' }).kept, [1, 2]);
    assert.deepEqual(commit({ pruned: [], t: 'A' }).kept, [1, 2]);
  });
});

test('M11 the keep is the union of the new part and the reread part, not a split: a reread line the new part keeps is kept though the formal tier shows nothing', () => {
  assert.deepEqual(commit({ numbers: [1, 2], pruned: [1], formal: 'N', t: 'A' }).kept, [1, 2]);
});

describe('M13 the tier the pruned record gives a file', () => {
  test('the smaller of the score and B, B where the score is missing or illegal', () => {
    for (const [t, tier] of [['N', 'N'], ['R', 'R'], ['S', 'S'], ['B', 'B'], ['A', 'B'], [undefined, 'B'], ['INVALID', 'B']]) {
      assert.equal(commit({ formal: 'A', t }).tier, tier, `score ${t}`);
    }
  });
});

test('M6 every selection is over the file\'s whole candidate list and the whole text, a partial window or an omit leaving fewer candidates than lines; the cap is asked as a threshold with no tier', () => {
  const asked = [];
  const selectLines = request => { asked.push(request); return realSelector(request); };
  // Lines 2-5 are the candidates (line 1 is outside the window): the cap shows [2, 3], and a selector handed all five line numbers would show [1, 2] and leave only line 2. Line 4 is a reread line, so the quote also asks the formal tier's fill, over the same whole list.
  const options = { numbers: [2, 3, 4, 5], pruned: [], selectLines };
  assert.deepEqual(quote({ ...options, pruned: [4], formal: 'A' }).kept, [2, 3, 4]);
  commit({ ...options, formal: 'A', t: 'B' });
  commit({ ...options, formal: 'A', t: 'S' });
  commit({ ...options, pruned: [4], formal: 'A', t: 'B' });

  assert.ok(asked.length > 0);
  for (const request of asked) {
    assert.equal(request.resourceKey, KEY);
    assert.equal(request.text, `${FIVE.join('\n')}\n`);
    assert.deepEqual(request.lines, [2, 3, 4, 5]);
    assert.equal('tier' in request && 'threshold' in request, false, 'a request names a tier or a threshold');
  }
  assert.ok(asked.some(request => request.threshold === MERGED_FILL_CAP));
  assert.ok(asked.some(request => request.tier === 'S'));
});
