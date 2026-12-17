// The mechanical prune strategy (`lib/inner-seal/mechanical-prune.js`): of a file's candidates it removes the orphans, judged over every line number the file holds, and asks the selector for the rest at the tier `S`. The selector is a recording stub or the real one of the handoff tiers (`createFileValues`) over no port; the strategy sees line numbers and the data handed to it.
import test from 'node:test';
import assert from 'node:assert/strict';

import { ATTRIBUTION_LIMITS } from '../lib/constants.js';
import { createFileValues } from '../lib/file-valuation.js';
import { mechanicalStrategy } from '../lib/inner-seal/mechanical-prune.js';
import { pruneChanges } from '../lib/inner-seal/prune.js';
import { skillKeyOf } from '../lib/resource-key.js';

const KEY = '/repo/m.js';
const TEXT = 'the whole text of the file\n';

// What the commit hands the strategy: the file's `current` read and the entry with its candidates as `pruneChanges` derives them.
const currentOf = text => ({ paths: new Map([[KEY, { displayPath: KEY, read: { text } }]]), skills: new Map() });
const candidatesOf = entry => {
  const left = new Set(entry.omit);
  return (entry.write ?? []).filter(([number]) => !left.has(number));
};
const lines = (...numbers) => numbers.map(number => [number, `line ${number}`]);
const entryOf = (extra) => ({ path: KEY, displayPath: KEY, state: 'readable', totalLines: 60, ...extra });
const earlierOf = (...numbers) => [{ paths: [{ path: KEY, displayPath: KEY, state: 'readable', totalLines: 60, write: lines(...numbers) }] }];

// A recording selector that keeps every line it is asked for, or answers `answer`.
const recording = (answer) => {
  const calls = [];
  return { calls, selectLines: (request) => { calls.push(request); return answer === undefined ? request.lines : answer; } };
};
const strategyOf = ({ earlier = [], selectLines }) => {
  const strategy = mechanicalStrategy({ earlier, selectLines });
  return entry => strategy({ entry, candidates: candidatesOf(entry), current: currentOf(TEXT) });
};

test('an orphan is a candidate whose neighbours are both outside the file\'s held numbers: a line an earlier carrier carries or another candidate is a neighbour, a line the entry withdraws is none', () => {
  const { calls, selectLines } = recording();
  // Carried: 10, 20. Candidates: 11 beside the carried 10; 30 and 31 beside each other; 21 beside the carried 20 that this entry withdraws; 40 alone.
  const answer = strategyOf({ earlier: earlierOf(10, 20), selectLines })(entryOf({ write: lines(11, 21, 30, 31, 40), withdraw: [20] }));

  assert.deepEqual(calls.map(call => call.lines), [[11, 30, 31]], '21 lost its neighbour with the withdrawn 20, and 40 never had one');
  assert.deepEqual(answer, { keep: [11, 30, 31], tier: 'S' });
});

test('a candidate beside a line that only this entry\'s `omit` leaves out of the rendering is no orphan', () => {
  const { calls, selectLines } = recording();
  strategyOf({ selectLines })(entryOf({ write: lines(5, 6, 20), omit: [6] }));

  assert.deepEqual(calls.map(call => call.lines), [[5]], '5 stands beside the written 6; 20 is alone');
});

test('the selector is asked for exactly the candidates that are no orphan, in line order, for the file\'s key and whole text, at the tier S', () => {
  const { calls, selectLines } = recording([31]);
  const answer = strategyOf({ selectLines })(entryOf({ write: [...lines(31, 30), ...lines(40)] }));

  assert.deepEqual(calls, [{ resourceKey: KEY, text: TEXT, lines: [30, 31], tier: 'S' }]);
  assert.deepEqual(answer, { keep: [31], tier: 'S' });
});

test('a file whose candidates are all orphans never reaches the selector and keeps nothing', () => {
  const { calls, selectLines } = recording();
  const answer = strategyOf({ selectLines })(entryOf({ write: lines(3, 9, 40) }));

  assert.deepEqual(calls, []);
  assert.deepEqual(answer, { keep: [], tier: 'S' });
});

test('a selector answering null leaves the file whole, orphans included', () => {
  const { calls, selectLines } = recording(null);
  const entry = entryOf({ write: lines(30, 31, 40) });
  const answer = strategyOf({ selectLines })(entry);
  const { changes, pruned } = pruneChanges({ changes: { paths: [entry] }, current: currentOf(TEXT), strategy: mechanicalStrategy({ earlier: [], selectLines }) });

  assert.equal(answer, null);
  assert.equal(calls.length, 2);
  assert.deepEqual({ changes, pruned }, { changes: { paths: [entry] }, pruned: null });
});

test('every line the strategy prunes is recorded under the tier S, orphans included, whatever score the file holds, while a skill scored N is still pruned', () => {
  // Rows of 69, 285 and 537 characters: the production thresholds take S as far as the second of the candidates 1, 2 and 3. Line 7 is an orphan.
  const rows = ['x'.repeat(69), 'y'.repeat(285), 'z'.repeat(537), 'four', 'five', 'six', 'seven'];
  const text = `${rows.join('\n')}\n`;
  const selectLines = createFileValues({ tree: { stat: () => null, readText: () => null }, symbols: null, limits: ATTRIBUTION_LIMITS, onDiagnostic: () => {} }).selectedLinesOf;
  const changes = () => ({
    paths: [entryOf({ totalLines: 7, write: [1, 2, 3, 7].map(number => [number, rows[number - 1]]) })],
    skills: [{ name: 'tidy', text: 'tidy text' }],
  });
  const run = scores => pruneChanges({ changes: changes(), current: currentOf(text), scores, strategy: mechanicalStrategy({ earlier: [], selectLines }) });

  const byN = run({ [KEY]: 'N', [skillKeyOf('tidy')]: 'N' });
  assert.deepEqual(byN.pruned, { files: [{ path: KEY, tier: 'S', lines: [[3, rows[2]], [7, 'seven']] }], skills: [{ name: 'tidy' }] });
  assert.deepEqual(byN.changes.paths[0].write, [[1, rows[0]], [2, rows[1]]]);
  assert.equal(byN.changes.skills, undefined);
  assert.deepEqual(run({ [KEY]: 'A', [skillKeyOf('tidy')]: 'N' }), byN, 'a file scored A is pruned the same');
  assert.deepEqual(run({ [skillKeyOf('tidy')]: 'N' }), byN, 'and a file with no score');
});
