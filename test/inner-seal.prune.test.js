// The pruning of a seal's evidence by the seal's own score (`lib/inner-seal/prune.js`): which candidate lines and skills `pruneChanges` leaves out of what a carrier would write, the pruned record it answers, and the entries and the chain it leaves as they were. Lines are chosen by the real selector of the handoff tiers (`createFileValues`) at its production thresholds, over a stub port that hands out a hand-written structure model or over no port; the gate cases use a recording selector.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import nodePath from 'node:path';

import { ATTRIBUTION_LIMITS } from '../lib/constants.js';
import { carriedOf, foldCarried, isCarriedEvidenceSource } from '../lib/carried-evidence.js';
import { createFileValues } from '../lib/file-valuation.js';
import { prunedOf } from '../lib/inner-seal/carrier-data.js';
import { pruneChanges, scoringStrategy } from '../lib/inner-seal/prune.js';
import { skillKeyOf } from '../lib/resource-key.js';
import { createMemoryWorkingTree } from '../lib/working-tree.js';
import { readTreeWindows } from '../lib/working-tree-text.js';

const KEY = '/repo/m.js';
const OTHER = '/repo/o.js';
const FILE_BYTES = 100_000;
const joined = (...lines) => lines.join('\n');

// The scores and the selector as the strategy `scoringStrategy` makes of them.
const pruneByScore = ({ scores, selectLines, ...rest }) => pruneChanges({ ...rest, scores, strategy: scoringStrategy({ scores, selectLines }) });

// A stub port: the same hand-written structure model for every text it is asked about, and the texts it was asked for.
function portOf(model) {
  const asked = [];
  return { asked, supports: () => true, extract: (text) => { asked.push(text); return model; } };
}
const selectorOver = symbols => createFileValues({
  tree: { stat: () => null, readText: () => null }, symbols, limits: ATTRIBUTION_LIMITS, onDiagnostic: () => {},
}).selectedLinesOf;

// The current view a commit reads: each file by its key, read by the real `readTreeWindows` over `ranges` (the whole file by default).
function currentOf(files, { ranges = [{ offset: 1, limit: 1000 }], skills = new Map() } = {}) {
  const tree = createMemoryWorkingTree({ files, path: nodePath.posix, homeDir: null });
  return {
    paths: new Map(Object.keys(files).map(key => [key, { displayPath: key, read: readTreeWindows(tree, key, ranges, { fileBytes: FILE_BYTES }) }])),
    skills,
  };
}

// The `carriedOf` answer of a view against carrier sources `earlier`, the changes the commit hands to the pruning.
const changesOf = (current, earlier = []) => carriedOf(earlier, current);
const baseSource = (path, write) => ({ paths: [{ path, displayPath: path, state: 'readable', totalLines: write.length, write }] });

const recording = (answer) => {
  const calls = [];
  return { calls, selectLines: (request) => { calls.push(request); return typeof answer === 'function' ? answer(request) : answer; } };
};

// Four lines that the production thresholds take one, two, three and four of, in line order, with no tree: each row '<n>: <text>' is the threshold of R, a fit of S after it, a fit of B after both, and a row too long for none.
const ROWS = ['x'.repeat(69), 'y'.repeat(285), 'z'.repeat(537), 'over'];
const FLAT = joined(...ROWS, '');
const FLAT_LINES = ROWS.map((text, at) => [at + 1, text]);
const linesOf = (...numbers) => numbers.map(number => FLAT_LINES[number - 1]);

const flatChanges = () => changesOf(currentOf({ [KEY]: FLAT }));

describe('a file with a legal tier keeps the candidate lines its tier selects', () => {
  const noTree = selectorOver(null);
  const cases = [['N', []], ['R', [1]], ['S', [1, 2]], ['B', [1, 2, 3]], ['A', [1, 2, 3, 4]]];
  for (const [tier, kept] of cases) {
    test(`no tree, ${tier}: the lines in line order up to the budget, the rest in the record with their numbers and text`, () => {
      const { changes, pruned } = pruneByScore({ changes: flatChanges(), current: currentOf({ [KEY]: FLAT }), scores: { [KEY]: tier }, selectLines: noTree });
      const gone = [1, 2, 3, 4].filter(number => !kept.includes(number));
      assert.deepEqual(changes.paths[0].write ?? [], linesOf(...kept));
      assert.deepEqual(pruned, gone.length === 0 ? null : { files: [{ path: KEY, tier, lines: linesOf(...gone) }], skills: [] });
    });
  }

  // 1 function f() { head, own lines 1 and 5; 2, 3 and 4 its body's three statements of 150 characters; 6 no item's; 7 a call.
  const FN = joined('function f() {', ...[2, 3, 4].map(number => `  s${number}`.padEnd(150, '.')), '}', '', 'g();', '');
  const item = (lines, over = {}) => ({ lines, lowPriority: false, head: false, bodies: [], ...over });
  const MODEL = [item([1, 5], { head: true, bodies: [[item([2]), item([3]), item([4])]] }), item([7])];
  const fnLine = number => [number, FN.split('\n')[number - 1]];

  for (const [tier, kept] of [['N', []], ['R', [1, 5, 7]], ['S', [1, 2, 3, 5, 7]], ['B', [1, 2, 3, 4, 5, 7]], ['A', [1, 2, 3, 4, 5, 6, 7]]]) {
    test(`a fixed syntax tree, ${tier}: the tree's fill at the tier's threshold, over the candidate lines`, () => {
      const symbols = portOf(MODEL);
      const { changes } = pruneByScore({
        changes: changesOf(currentOf({ [KEY]: FN })), current: currentOf({ [KEY]: FN }), scores: { [KEY]: tier }, selectLines: selectorOver(symbols),
      });
      assert.deepEqual(changes.paths[0].write ?? [], kept.map(fnLine));
    });
  }

  test('the structure comes from the whole file text and the selector is given candidate line numbers only, whatever the windows hold', () => {
    const symbols = portOf(MODEL);
    const current = currentOf({ [KEY]: FN }, { ranges: [{ offset: 2, limit: 3 }] });
    const { calls, selectLines } = recording(request => selectorOver(symbols)(request));
    pruneByScore({ changes: changesOf(current), current, scores: { [KEY]: 'S' }, selectLines });
    assert.deepEqual(calls, [{ resourceKey: KEY, text: FN, lines: [2, 3, 4], tier: 'S' }]);
    assert.deepEqual(symbols.asked, [FN]);
  });

  test('the fill spends its budget on candidate lines: lines the chain already carries take none of it', () => {
    const four = ['a', 'b', 'c', 'd'].map(letter => letter.repeat(69));
    const text = joined(...four, '');
    // Lines 1 and 2 are the chain's; with a budget over all four lines R would take line 1 and nothing of 3 and 4.
    const earlier = [baseSource(KEY, [[1, four[0]], [2, four[1]]])];
    const changes = changesOf(currentOf({ [KEY]: text }), earlier);
    assert.deepEqual(changes.paths[0].write, [[3, four[2]], [4, four[3]]]);
    const result = pruneByScore({ changes, current: currentOf({ [KEY]: text }), scores: { [KEY]: 'R' }, selectLines: selectorOver(null) });
    assert.deepEqual(result.changes.paths[0].write, [[3, four[2]]]);
    assert.deepEqual(result.pruned, { files: [{ path: KEY, tier: 'R', lines: [[4, four[3]]] }], skills: [] });
  });

  test('a line the carrier leaves out as shown again is no candidate: it stays in `write` and `omit` and is not in the record', () => {
    const text = joined('first', 'second', 'third', '');
    const earlier = [{ paths: [{ path: KEY, displayPath: KEY, state: 'readable', totalLines: 1, write: [[9, 'second']] }] }];
    const changes = changesOf(currentOf({ [KEY]: text }), earlier);
    assert.deepEqual(changes.paths[0].omit, [2]);
    const { calls, selectLines } = recording([]);
    const result = pruneByScore({ changes, current: currentOf({ [KEY]: text }), scores: { [KEY]: 'N' }, selectLines });
    assert.deepEqual(calls.map(call => call.lines), [[1, 3]]);
    assert.deepEqual(result.changes.paths[0].write, [[2, 'second']]);
    assert.deepEqual(result.changes.paths[0].omit, [2]);
    assert.deepEqual(result.pruned, { files: [{ path: KEY, tier: 'N', lines: [[1, 'first'], [3, 'third']] }], skills: [] });
  });

  test('a tier that selects every candidate prunes nothing: the entry and no record', () => {
    const changes = flatChanges();
    const result = pruneByScore({ changes, current: currentOf({ [KEY]: FLAT }), scores: { [KEY]: 'A' }, selectLines: noTree });
    assert.deepEqual(result, { changes, pruned: null });
  });

  test('a file pruned at one tier is recorded at that tier, beside a file that keeps all of its lines, in the order of `paths`', () => {
    const current = currentOf({ [KEY]: FLAT, [OTHER]: joined('only', '') });
    const result = pruneByScore({ changes: changesOf(current), current, scores: { [KEY]: 'S', [OTHER]: 'A' }, selectLines: noTree });
    assert.deepEqual(result.pruned, { files: [{ path: KEY, tier: 'S', lines: linesOf(3, 4) }], skills: [] });
    assert.deepEqual(result.changes.paths.map(entry => entry.write.length), [2, 1]);
  });
});

describe('the gate: a file is looked at only with a non-omitted candidate and a legal tier', () => {
  // The text of the read is a property that throws, so a file whose text is taken fails the case.
  const trapped = () => {
    const current = currentOf({ [KEY]: joined('one', 'two', '') });
    const read = current.paths.get(KEY).read;
    current.paths.set(KEY, { displayPath: KEY, read: { ...read, get text() { throw new Error('the whole file text was taken'); } } });
    return current;
  };
  const changes = () => ({ paths: [{ path: KEY, displayPath: KEY, state: 'readable', totalLines: 2, write: [[1, 'one'], [2, 'two']] }] });
  const never = () => {
    const { calls, selectLines } = recording(() => { throw new Error('the selector was asked'); });
    return { calls, selectLines };
  };

  const unscored = [
    ['no scores at all', undefined],
    ['scores that are null', null],
    ['scores with no key for the file', { [OTHER]: 'N' }],
    ['a tier outside the tiers', { [KEY]: 'X' }],
    ['a tier in the wrong case', { [KEY]: 'n' }],
    ['a score that is not a string', { [KEY]: 3 }],
  ];
  for (const [title, scores] of unscored) {
    test(`${title}: neither the text nor the selector is touched and every candidate is carried`, () => {
      const { calls, selectLines } = never();
      const input = changes();
      const result = pruneByScore({ changes: input, current: trapped(), scores, selectLines });
      assert.deepEqual(calls, []);
      assert.deepEqual(result, { changes: changes(), pruned: null });
    });
  }

  test('an entry whose written lines are all left out by `omit`, or that writes none, is not asked about at N', () => {
    const { calls, selectLines } = never();
    const input = { paths: [
      { path: KEY, displayPath: KEY, state: 'readable', totalLines: 1, write: [[1, 'one']], omit: [1] },
      { path: OTHER, displayPath: OTHER, withdraw: [4] },
    ] };
    const current = currentOf({ [KEY]: 'one\n', [OTHER]: '' });
    current.paths.set(KEY, { displayPath: KEY, read: { ...current.paths.get(KEY).read, get text() { throw new Error('the whole file text was taken'); } } });
    const result = pruneByScore({ changes: input, current, scores: { [KEY]: 'N', [OTHER]: 'N' }, selectLines });
    assert.deepEqual(calls, []);
    assert.deepEqual(result, { changes: input, pruned: null });
  });

  test('a selector that answers null carries every candidate and the entry stays as it is', () => {
    const { calls, selectLines } = recording(null);
    const current = currentOf({ [KEY]: joined('one', 'two', '') });
    const result = pruneByScore({ changes: changes(), current, scores: { [KEY]: 'N' }, selectLines });
    assert.equal(calls.length, 1);
    assert.deepEqual(result, { changes: changes(), pruned: null });
  });

  test('a selector that answers the empty list prunes every candidate and leaves no stub: the entry keeps its facts and no `write`', () => {
    const { selectLines } = recording([]);
    const current = currentOf({ [KEY]: joined('one', 'two', '') });
    const result = pruneByScore({ changes: changes(), current, scores: { [KEY]: 'R' }, selectLines });
    assert.deepEqual(result.changes, { paths: [{ path: KEY, displayPath: KEY, state: 'readable', totalLines: 2 }] });
    assert.equal(Object.hasOwn(result.changes.paths[0], 'write'), false);
    assert.deepEqual(result.pruned, { files: [{ path: KEY, tier: 'R', lines: [[1, 'one'], [2, 'two']] }], skills: [] });
  });

  test('a selector that throws is not caught', () => {
    const boom = new Error('the selector failed');
    const { selectLines } = recording(() => { throw boom; });
    const current = currentOf({ [KEY]: joined('one', 'two', '') });
    assert.throws(() => pruneByScore({ changes: changes(), current, scores: { [KEY]: 'S' }, selectLines }), error => error === boom);
  });
});

describe('a skill is pruned at N only, as a write', () => {
  const NAME = 'review';
  const skillChanges = () => ({ paths: [], skills: [{ name: NAME, text: 'the skill text' }, { name: 'kept', text: 'kept text' }, { name: 'gone', removed: true }] });
  const never = () => { throw new Error('a skill is no file: the selector is not asked'); };

  test('a skill scored N is left out of the skills and its name is in the record', () => {
    const result = pruneByScore({ changes: skillChanges(), current: currentOf({}), scores: { [skillKeyOf(NAME)]: 'N' }, selectLines: never });
    assert.deepEqual(result.changes.skills, [{ name: 'kept', text: 'kept text' }, { name: 'gone', removed: true }]);
    assert.deepEqual(result.pruned, { files: [], skills: [{ name: NAME }] });
  });

  for (const tier of ['R', 'S', 'B', 'A']) {
    test(`a skill scored ${tier} is carried whole`, () => {
      const result = pruneByScore({ changes: skillChanges(), current: currentOf({}), scores: { [skillKeyOf(NAME)]: tier }, selectLines: never });
      assert.deepEqual(result, { changes: skillChanges(), pruned: null });
    });
  }

  test('a skill with no score, an illegal one, or only the file key of the same name is carried whole', () => {
    for (const scores of [undefined, {}, { [skillKeyOf(NAME)]: 'X' }, { [NAME]: 'N' }]) {
      assert.deepEqual(pruneByScore({ changes: skillChanges(), current: currentOf({}), scores, selectLines: never }), { changes: skillChanges(), pruned: null });
    }
  });

  test('the removal of a skill scored N stays: only a written skill is pruned', () => {
    const result = pruneByScore({ changes: skillChanges(), current: currentOf({}), scores: { [skillKeyOf('gone')]: 'N' }, selectLines: never });
    assert.deepEqual(result, { changes: skillChanges(), pruned: null });
  });

  test('the skills a seal writes are all pruned: `skills` is no key at all, as `carryChanges` leaves it where nothing is written', () => {
    const changes = { paths: [], skills: [{ name: NAME, text: 'the skill text' }] };
    const result = pruneByScore({ changes, current: currentOf({}), scores: { [skillKeyOf(NAME)]: 'N' }, selectLines: never });
    assert.deepEqual(result.changes, { paths: [] });
    assert.equal(Object.hasOwn(result.changes, 'skills'), false);
  });
});

describe('what is not pruned is untouched, and the chain is not retracted', () => {
  test('`withdraw`, `removed`, `state` and `omit` stay, and only the named `write` lines and skills go', () => {
    const earlier = [
      baseSource(KEY, [[1, 'a'], [2, 'b'], [3, 'c'], [5, 'e']]),
      baseSource('/repo/gone.js', [[1, 'g']]),
    ];
    const text = joined('a', 'B2', 'c', 'b', '');
    const current = currentOf({ [KEY]: text, [OTHER]: joined('n1', 'n2', '') });
    current.skills.set('s', 'skill text');
    const changes = changesOf(current, earlier);
    assert.deepEqual(changes.paths[0], { path: KEY, displayPath: KEY, totalLines: 4, write: [[2, 'B2'], [4, 'b']], omit: [4], withdraw: [5] });
    const result = pruneByScore({ changes, current, scores: { [KEY]: 'N', [OTHER]: 'A', [skillKeyOf('s')]: 'N' }, selectLines: selectorOver(null) });
    assert.deepEqual(result.changes, {
      paths: [
        { path: KEY, displayPath: KEY, totalLines: 4, write: [[4, 'b']], omit: [4], withdraw: [5] },
        { path: OTHER, displayPath: OTHER, totalLines: 2, state: 'readable', write: [[1, 'n1'], [2, 'n2']] },
      ],
      removed: ['/repo/gone.js'],
    });
    assert.deepEqual(result.pruned, { files: [{ path: KEY, tier: 'N', lines: [[2, 'B2']] }], skills: [{ name: 's' }] });
  });

  test('a new path pruned of every line keeps `path`, `displayPath`, `state` and `totalLines` and has no `write`', () => {
    const current = currentOf({ [KEY]: FLAT });
    const result = pruneByScore({ changes: changesOf(current), current, scores: { [KEY]: 'N' }, selectLines: selectorOver(null) });
    assert.deepEqual(result.changes.paths, [{ path: KEY, displayPath: KEY, state: 'readable', totalLines: 4 }]);
  });

  test('a pruned line that replaces a numbered line leaves the base text of that line to the chain', () => {
    const base = baseSource(KEY, [[1, 'old one'], [2, 'old two']]);
    const current = currentOf({ [KEY]: joined('old one', 'NEW two', '') });
    const changes = changesOf(current, [base]);
    assert.deepEqual(changes.paths[0].write, [[2, 'NEW two']]);
    const { changes: pruned, pruned: record } = pruneByScore({ changes, current, scores: { [KEY]: 'N' }, selectLines: selectorOver(null) });
    assert.deepEqual(pruned.paths, [{ path: KEY, displayPath: KEY, totalLines: 2 }]);
    assert.deepEqual(record.files[0].lines, [[2, 'NEW two']]);
    const source = { paths: pruned.paths };
    assert.equal(isCarriedEvidenceSource(source), true);
    assert.equal(foldCarried([base, source]).paths.get(KEY).lines.get(2), 'old two');
    assert.equal(foldCarried([base, source]).paths.get(KEY).lines.get(1), 'old one');
  });

  test('nothing is pruned where no score applies: the changes are answered as they were, no record', () => {
    const changes = flatChanges();
    assert.deepEqual(pruneByScore({ changes, current: currentOf({ [KEY]: FLAT }), scores: {}, selectLines: selectorOver(null) }), { changes, pruned: null });
  });
});

describe('the strategy decides the files, the executor adds no tier', () => {
  test('with no file score at all, the tier the strategy answers is the tier in the pruned record, and the file is asked about only with candidates', () => {
    const asked = [];
    const strategy = (request) => { asked.push(request); return { keep: [1], tier: 'B' }; };
    const current = currentOf({ [KEY]: FLAT, [OTHER]: joined('only', '') });
    const input = { paths: [
      { path: KEY, displayPath: KEY, state: 'readable', totalLines: 4, write: FLAT_LINES },
      { path: OTHER, displayPath: OTHER, withdraw: [4] },
    ] };
    const result = pruneChanges({ changes: input, current, strategy });
    assert.deepEqual(asked.map(({ entry, candidates }) => [entry.path, candidates]), [[KEY, FLAT_LINES]]);
    assert.equal(asked[0].current, current);
    assert.deepEqual(result.changes.paths[0].write, linesOf(1));
    assert.deepEqual(result.pruned, { files: [{ path: KEY, tier: 'B', lines: linesOf(2, 3, 4) }], skills: [] });
  });
});

describe('the answer', () => {
  const deepFreeze = (value) => {
    if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
      Object.freeze(value);
      for (const inner of Object.values(value)) deepFreeze(inner);
    }
    return value;
  };

  test('neither the changes nor the scores are changed', () => {
    const current = currentOf({ [KEY]: FLAT });
    current.skills.set('s', 'text');
    const changes = deepFreeze(changesOf(current));
    const scores = deepFreeze({ [KEY]: 'R', [skillKeyOf('s')]: 'N' });
    const before = structuredClone({ changes, scores });
    const result = pruneByScore({ changes, current, scores, selectLines: selectorOver(null) });
    assert.deepEqual({ changes, scores }, before);
    assert.deepEqual(result.changes.paths[0].write, linesOf(1));
    assert.deepEqual(result.changes.skills ?? [], []);
  });

  test('the record is the pruned record of `prunedOf`: it survives the log as it is', () => {
    const current = currentOf({ [KEY]: FLAT });
    current.skills.set('s', 'text');
    const { pruned } = pruneByScore({ changes: changesOf(current), current, scores: { [KEY]: 'S', [skillKeyOf('s')]: 'N' }, selectLines: selectorOver(null) });
    assert.deepEqual(pruned, { files: [{ path: KEY, tier: 'S', lines: linesOf(3, 4) }], skills: [{ name: 's' }] });
    assert.deepEqual(prunedOf({ pruned: JSON.parse(JSON.stringify(pruned)) }), pruned);
  });
});
