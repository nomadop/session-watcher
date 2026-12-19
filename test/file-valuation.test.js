// File Valuation at the R, S, B and A tiers: what `valueOf` answers for the lines of a file the surface holds,
// and the lines `selectedLinesOf` says a tier shows. The tree is a stub that exposes only `stat` and `readText`, as the
// valuation reads nothing else; a port is a stub that hands out a hand-written structure model unless a case names the real one.
// Expected tokens are counted from texts written out here, never from the producer's rendering.
import test, { describe, before } from 'node:test';
import assert from 'node:assert/strict';

import { createFileValues, createFileValuation } from '../lib/file-valuation.js';
import { ATTRIBUTION_LIMITS, FILE_FILL_THRESHOLDS, MERGED_FILL_CAP } from '../lib/constants.js';
import { prepareSymbolGrammars, symbolPort } from '../lib/symbol-outline.js';
import { CORPUS, GROUP_CORPUS } from './helpers/grammar-corpus.js';

const CTP = { ascii: 4, cjk: 1 };
// One chars-per-token pair that makes a token a character, so a hand-written rendering is priced by its length.
const ONE = { ascii: 1, cjk: 1 };
const LIMITS = { fileBytes: 1000 };
const WIDE = { R: 1000, S: 1000, B: 1000 };
const TIERS = ['R', 'S', 'B', 'A'];

// `files`: key → text, or null for a file whose text cannot be read; `dirs`: keys that are not files.
function stubTree({ files = {}, dirs = [] } = {}) {
  const reads = [];
  return {
    reads,
    stat: key => {
      if (dirs.includes(key)) return { isFile: false, size: 0 };
      return key in files ? { isFile: true, size: (files[key] ?? '').length } : null;
    },
    readText: key => {
      reads.push(key);
      return files[key] ?? null;
    },
  };
}

const code = (lines, ...bodies) => ({ lines, lowPriority: false, head: false, bodies });
const head = (lines, ...bodies) => ({ lines, lowPriority: false, head: true, bodies });
const low = lines => ({ lines, lowPriority: true, head: false, bodies: [] });
const portOf = model => ({ supports: ext => ext === '.js', extract: () => model });
const joined = (...parts) => parts.join('\n');
// What a valuation reports through the callback it is built with: a tree it could not have, under the key of the file and the cause.
const treeUnavailable = (resourceKey, cause) => ({ scope: 'file-valuation', code: 'tree_unavailable', message: `${resourceKey}: ${cause}` });

const KEY = '/repo/a.txt';
const JS_KEY = '/repo/m.js';
const valuationOf = ({ files = {}, symbols = null, limits = LIMITS, thresholds = WIDE, onDiagnostic = () => {} } = {}) =>
  createFileValuation({ tree: stubTree({ files }), symbols, limits, thresholds, onDiagnostic });
const valueOf = ({ key = KEY, lines, ctp = ONE, ...options }) => valuationOf(options).valueOf({ resourceKey: key, lines, ctp });
const selectedOf = ({ key = KEY, text, lines, tier, ...options }) => valuationOf(options).selectedLinesOf({ resourceKey: key, text, lines, tier });

describe('A, every usable attributed line', () => {
  test('values every line under the path header with the file total', () => {
    const { A } = valueOf({ files: { [KEY]: 'alpha\nbeta\ngamma\n' }, lines: [1, 2, 3], ctp: CTP });
    // '/repo/a.txt (total lines: 3)\n1: alpha\n2: beta\n3: gamma' is 28 + 1 + 8 + 1 + 7 + 1 + 8 = 54 characters.
    assert.equal(A, 54 / 4);
  });

  test('sorts and dedupes the keys, drops those outside 1..total, and sets non-adjacent runs apart', () => {
    const { A } = valueOf({ files: { [KEY]: 'one\ntwo\nthree\nfour\nfive\nsix\nseven\n' }, lines: [6, 2, 5, 2, 0, 8, -3], ctp: CTP });
    // '/repo/a.txt (total lines: 7)\n2: two\n--\n5: five\n6: six' is 28 + 6 + 2 + 7 + 6 + 4 = 53 characters.
    assert.equal(A, 53 / 4);
  });

  test('prices ASCII and CJK characters of the rendering by their own rates', () => {
    const at = ctp => valueOf({ files: { [KEY]: 'ab中文\ncd\n' }, lines: [1, 2], ctp }).A;
    // '/repo/a.txt (total lines: 2)\n1: ab中文\n2: cd' is 28 + 5 + 5 + 2 newlines = 40 ASCII characters and 2 CJK.
    assert.equal(at({ ascii: 4, cjk: 1 }), 12);
    assert.equal(at({ ascii: 2, cjk: 0.5 }), 24);
  });

  test('after the disk grew at the tail, only the total in the header changes', () => {
    const lines = [1, 2, 3];
    const before = valueOf({ files: { [KEY]: 'aaaa\n'.repeat(9) }, lines, ctp: CTP });
    const after = valueOf({ files: { [KEY]: `${'aaaa\n'.repeat(9)}tail\n` }, lines, ctp: CTP });
    // '/repo/a.txt (total lines: 9)\n1: aaaa\n2: aaaa\n3: aaaa' is 28 + 3 * 7 + 3 = 52 characters; '10' adds one.
    assert.deepEqual([before.A, after.A], [52 / 4, 53 / 4]);
  });
});

// More lines than a call takes as arguments (`test/structure-fill.test.js` `items of any size`).
const LARGE = 1 << 18;

describe('a long contiguous run of lines', () => {
  test('is valued at every tier, each worth less than the one above it, whatever the number of lines', () => {
    const files = { [KEY]: 'x\n'.repeat(LARGE) };
    const lines = Array.from({ length: LARGE }, (_, index) => index + 1);
    const value = valueOf({ files, lines, limits: ATTRIBUTION_LIMITS, thresholds: { R: 10, S: 100, B: 1000 } });
    assert.ok(value.R < value.S && value.S < value.B && value.B < value.A, JSON.stringify(value));
  });
});

describe('a file that is worth nothing', () => {
  const ZERO = { R: 0, S: 0, B: 0, A: 0 };
  const value = files => valueOf({ files, lines: [1, 2] });

  test('a file with no usable line is worth nothing at every tier, and selects none at any', () => {
    const files = { [KEY]: 'one\ntwo\n' };
    assert.deepEqual(valueOf({ files, lines: [0, 3, 100] }), ZERO);
    assert.deepEqual(valueOf({ files, lines: [] }), ZERO);
    for (const tier of ['N', ...TIERS]) assert.equal(selectedOf({ text: files[KEY], lines: [0, 3], tier }), null, tier);
  });

  test('a missing key or one that is not a file is worth nothing and its text is not asked for', () => {
    const missing = stubTree();
    assert.deepEqual(createFileValuation({ tree: missing, symbols: null, limits: LIMITS, thresholds: WIDE }).valueOf({ resourceKey: KEY, lines: [1], ctp: ONE }), ZERO);
    assert.deepEqual(missing.reads, []);
    const directory = stubTree({ dirs: [KEY] });
    assert.deepEqual(createFileValuation({ tree: directory, symbols: null, limits: LIMITS, thresholds: WIDE }).valueOf({ resourceKey: KEY, lines: [1], ctp: ONE }), ZERO);
    assert.deepEqual(directory.reads, []);
  });

  test('a file over the size limit is worth nothing and its text is not asked for; one at the limit is valued', () => {
    const over = stubTree({ files: { [KEY]: 'x\n'.repeat(501) } });
    assert.deepEqual(createFileValuation({ tree: over, symbols: null, limits: LIMITS, thresholds: WIDE }).valueOf({ resourceKey: KEY, lines: [1], ctp: ONE }), ZERO);
    assert.deepEqual(over.reads, []);
    assert.notDeepEqual(value({ [KEY]: 'x\n'.repeat(500) }), ZERO);
  });

  test('a text the tree cannot give, or a binary one, is worth nothing', () => {
    assert.deepEqual(value({ [KEY]: null }), ZERO);
    assert.deepEqual(value({ [KEY]: 'ab\u0000c\nd\n' }), ZERO);
  });
});

// ── R, S and B: one fill of the structure model at each threshold ────────────

// A function head over a body of two statements and a comment, a blank line in no item, and a top-level call:
//   1 function f() {   head, own lines 1 and 5
//   2   a();           code of the body, its row 9 characters
//   3   bb();          code of the body, 10
//   4   // c           low priority in the body, 9
//   5 }
//   6                  no item holds it
//   7 g();             code of the root, 7
const FN = joined('function f() {', '  a();', '  bb();', '  // c', '}', '', 'g();', '');
const FN_MODEL = [head([1, 5], [code([2]), code([3]), low([4])]), code([7])];
const ALL_SEVEN = [1, 2, 3, 4, 5, 6, 7];
// The root's call alone at R, the body's first statement too at S, every item at B: 7, 7 + 9 and 7 + 9 + 10 + 9.
const FN_THRESHOLDS = { R: 7, S: 16, B: 35 };
const fn = { key: JS_KEY, files: { [JS_KEY]: FN }, symbols: portOf(FN_MODEL), thresholds: FN_THRESHOLDS };

describe('R, S and B, the structure filled at the three thresholds', () => {
  test('each tier selects what the fill at its threshold takes, and A every usable line, the one no item holds among them', () => {
    const at = tier => selectedOf({ ...fn, text: FN, lines: ALL_SEVEN, tier });
    assert.deepEqual(TIERS.map(at), [[1, 5, 7], [1, 2, 5, 7], [1, 2, 3, 4, 5, 7], ALL_SEVEN]);
    assert.deepEqual(selectedOf({ ...fn, text: FN, lines: ALL_SEVEN, tier: 'N' }), []);
  });

  test('each tier is worth the rendering of the lines it selects: the header, their rows and a gap marker between runs', () => {
    const header = '/repo/m.js (total lines: 7)';
    assert.deepEqual(valueOf({ ...fn, lines: ALL_SEVEN }), {
      R: joined(header, '1: function f() {', '--', '5: }', '--', '7: g();').length,
      S: joined(header, '1: function f() {', '2:   a();', '--', '5: }', '--', '7: g();').length,
      B: joined(header, '1: function f() {', '2:   a();', '3:   bb();', '4:   // c', '5: }', '--', '7: g();').length,
      A: joined(header, '1: function f() {', '2:   a();', '3:   bb();', '4:   // c', '5: }', '6: ', '7: g();').length,
    });
  });

  test('only attributed lines are selected: a line of an item that the attribution lacks is neither shown nor counted', () => {
    // Line 2 is not attributed, so the body's first item is line 3 alone, and S's threshold of 7 + 9 does not hold its 10.
    assert.deepEqual(TIERS.map(tier => selectedOf({ ...fn, text: FN, lines: [1, 3, 4, 5, 7], tier })), [[1, 5, 7], [1, 5, 7], [1, 3, 4, 5, 7], [1, 3, 4, 5, 7]]);
  });

  test('numbered item rows spend UTF-16 code units; only the full rendering is priced by CTP', () => {
    const text = joined('  中😀', 'skipped', 'cc', 'd', '');
    const lines = [1, 3, 4];
    const valuation = valuationOf({
      files: { [JS_KEY]: text },
      symbols: portOf([code([1, 2, 3]), code([4])]),
      // '1:   中😀\n3: cc' costs 14; '4: d' costs 4 with no newline between items charged.
      thresholds: { R: 13, S: 14, B: 18 },
    });
    const header = '/repo/m.js (total lines: 4)';
    const atS = joined(header, '1:   中😀', '--', '3: cc');
    const atB = joined(atS, '4: d');
    for (const ctp of [CTP, { ascii: 2, cjk: 0.5 }]) {
      const price = rendering => (rendering.length - 1) / ctp.ascii + 1 / ctp.cjk;
      assert.deepEqual(valuation.valueOf({ resourceKey: JS_KEY, lines, ctp }), {
        R: header.length / ctp.ascii, S: price(atS), B: price(atB), A: price(atB),
      });
    }
    assert.deepEqual(TIERS.map(tier => valuation.selectedLinesOf({ resourceKey: JS_KEY, text, lines, tier })), [[], [1, 3], [1, 3, 4], lines]);
  });

  test('a tier that selects no line of a file with usable lines is worth its header alone, and selects an empty list, not none', () => {
    const text = joined('aa', 'bb', '');
    const options = { key: JS_KEY, files: { [JS_KEY]: text }, symbols: portOf([code([1, 2])]), thresholds: { R: 0, S: 0, B: 1000 } };
    const value = valueOf({ ...options, lines: [1, 2] });
    assert.deepEqual([value.R, value.S], ['/repo/m.js (total lines: 2)'.length, '/repo/m.js (total lines: 2)'.length]);
    assert.equal(value.B, joined('/repo/m.js (total lines: 2)', '1: aa', '2: bb').length);
    assert.deepEqual(selectedOf({ ...options, text, lines: [1, 2], tier: 'R' }), []);
  });

  test('the tree is fetched once for the three tiers of one value', () => {
    let asked = 0;
    const symbols = { supports: () => true, extract: () => { asked++; return FN_MODEL; } };
    valueOf({ ...fn, symbols, lines: ALL_SEVEN });
    assert.equal(asked, 1);
  });
});

describe('a selection that takes a fill threshold in place of a tier', () => {
  // Sixty rows of a line's number and ten letters: a row costs 19 or 21 units (the first eighteen cost 360 together), so the fills at the three tier thresholds and at the cap differ.
  const text = Array.from({ length: 60 }, (_, index) => `row ${index + 1} xxxxxxxxxx`).join('\n');
  const lines = Array.from({ length: 60 }, (_, index) => index + 1);
  const upTo = last => Array.from({ length: last }, (_, index) => index + 1);
  const select = (threshold, tier) => valuationOf({ files: { [KEY]: text }, thresholds: FILE_FILL_THRESHOLDS, limits: { fileBytes: 10_000 } })
    .selectedLinesOf({ resourceKey: KEY, text, lines, ...(tier === undefined ? {} : { tier }), ...(threshold === undefined ? {} : { threshold }) });

  test('M5 the lines are the fill at the threshold, between S and B, and tier is not read', () => {
    const atS = select(undefined, 'S');
    const atB = select(undefined, 'B');
    assert.deepEqual(atS, upTo(18));
    assert.deepEqual(atB, upTo(43));
    const merged = select(MERGED_FILL_CAP, undefined);
    assert.deepEqual(merged, upTo(29));
    assert.ok(merged.length > atS.length && merged.length < atB.length);
    assert.deepEqual(select(MERGED_FILL_CAP, 'N'), merged, 'N and A are tier semantics, which a given threshold replaces');
    assert.deepEqual(select(MERGED_FILL_CAP, 'A'), merged);
    assert.deepEqual(select(undefined, 'N'), [], 'without a threshold N still selects nothing');
    assert.deepEqual(select(undefined, 'A'), lines, 'without a threshold A still selects every usable line');
  });
});

describe('a file with no tree: one layer of its attributed lines, each an item in line order', () => {
  const NINE = 'aaaa\n'.repeat(9);
  const ALL_NINE = [1, 2, 3, 4, 5, 6, 7, 8, 9];
  // Each row '<n>: aaaa' is 7 characters: one row at R, two at S, all nine at B.
  const THRESHOLDS = { R: 7, S: 20, B: 63 };
  const header = '/repo/m.js (total lines: 9)';
  const rows = numbers => numbers.map(number => `${number}: aaaa`);
  const truncated = { R: joined(header, ...rows([1])).length, S: joined(header, ...rows([1, 2])).length, B: joined(header, ...rows(ALL_NINE)).length, A: joined(header, ...rows(ALL_NINE)).length };
  const value = (symbols, onDiagnostic) => valueOf({ key: JS_KEY, files: { [JS_KEY]: NINE }, lines: ALL_NINE, symbols, thresholds: THRESHOLDS, onDiagnostic });

  test('without a port, or for a format it does not support, each tier is the head of the lines, and extraction is not asked nor anything reported', () => {
    const reported = [];
    assert.deepEqual(value(null), truncated);
    let asked = 0;
    const unsupporting = { supports: () => false, extract: () => { asked++; return FN_MODEL; } };
    assert.deepEqual(value(unsupporting, entry => reported.push(entry)), truncated);
    assert.equal(asked, 0);
    assert.deepEqual(reported, []);
  });

  test('a text the port never outlines is a file with no tree, not parsed and not reported', () => {
    const reported = [];
    const port = { supports: () => true, eligible: () => false, extract: () => { throw new Error('a text the port never outlines is not parsed'); } };
    assert.deepEqual(value(port, entry => reported.push(entry)), truncated);
    assert.deepEqual(reported, []);
  });

  test('a tree the port cannot give is valued as no tree, and reported once with the key and the cause', () => {
    const reported = [];
    const failing = { supports: () => true, extract: () => { throw new RangeError('Maximum call stack size exceeded'); } };
    assert.deepEqual(value(failing, entry => reported.push(entry)), truncated);
    assert.deepEqual(reported, [treeUnavailable(JS_KEY, 'Maximum call stack size exceeded')]);
  });

  test('a port that answers no model is a tree it cannot give: valued and selected as no tree, and reported each time with the key', () => {
    const reported = [];
    const modelless = { supports: () => true, extract: () => null };
    assert.deepEqual(value(modelless, entry => reported.push(entry)), truncated);
    const selected = selectedOf({ key: JS_KEY, text: NINE, lines: ALL_NINE, tier: 'S', symbols: modelless, thresholds: THRESHOLDS, onDiagnostic: entry => reported.push(entry) });
    assert.deepEqual(selected, [1, 2]);
    assert.deepEqual(reported, [treeUnavailable(JS_KEY, 'the port gave no structure model'), treeUnavailable(JS_KEY, 'the port gave no structure model')]);
  });

  test('the selection is the same head, an unattributed line no item and no stop, a blank line an item', () => {
    const text = joined('aaaa', '', 'aaaa', 'aaaa', '');
    const at = (lines, tier) => selectedOf({ key: JS_KEY, text, lines, tier, thresholds: { R: 3, S: 10, B: 14 } });
    // '2: ' is 3 characters and every other row 7.
    assert.deepEqual(['R', 'S', 'B', 'A'].map(tier => at([2, 3, 4], tier)), [[2], [2, 3], [2, 3], [2, 3, 4]]);
    assert.deepEqual(['R', 'S', 'B'].map(tier => at([1, 3, 4], tier)), [[], [1], [1, 3]]);
  });

  test('a port is not taken without a callback to report through', () => {
    assert.throws(() => createFileValuation({ tree: stubTree(), symbols: portOf([]), limits: LIMITS, thresholds: WIDE }), /onDiagnostic/);
    assert.throws(() => createFileValues({ tree: stubTree(), symbols: portOf([]), limits: LIMITS }), /onDiagnostic/);
  });

  test('extraction is asked only for a file with a line to value', () => {
    let asked = 0;
    const port = { supports: () => true, extract: () => { asked++; return []; } };
    const valuation = createFileValuation({ tree: stubTree({ files: { [JS_KEY]: NINE } }), symbols: port, limits: LIMITS, thresholds: WIDE, onDiagnostic: () => {} });
    valuation.valueOf({ resourceKey: '/repo/missing.js', lines: [1], ctp: ONE });
    valuation.valueOf({ resourceKey: JS_KEY, lines: [], ctp: ONE });
    valuation.valueOf({ resourceKey: JS_KEY, lines: [10], ctp: ONE });
    assert.equal(asked, 0);
  });
});

describe('R, S and B through the real symbol port', () => {
  before(() => prepareSymbolGrammars());

  test('Markdown fills its sections: the headings are heads, and a section\'s own lines come before its subsections', () => {
    const MD_KEY = '/repo/doc.md';
    const text = joined('# Top', 'intro', '## Sub', 'sub text', '');
    // '2: intro' is 8 characters: at 8 the section's line is taken and its subsection gets nothing; at 19 the subsection's 11 too.
    const at = tier => selectedOf({ key: MD_KEY, text, lines: [1, 2, 3, 4], tier, symbols: symbolPort, thresholds: { R: 0, S: 8, B: 19 } });
    assert.deepEqual(['R', 'S', 'B'].map(at), [[1, 3], [1, 2, 3], [1, 2, 3, 4]]);
  });

  test('a JavaScript file is filled by its tree: the function head with nothing of its body at R, the body once the threshold holds it', () => {
    const text = joined('function f() {', '  go();', '}', '');
    // '2:   go();' is 10 characters.
    const at = tier => selectedOf({ key: JS_KEY, text, lines: [1, 2, 3], tier, symbols: symbolPort, onDiagnostic: () => {}, thresholds: { R: 9, S: 10, B: 10 } });
    assert.deepEqual(['R', 'S'].map(at), [[1, 3], [1, 2, 3]]);
  });

  test('a hashbang line is no code: where it and the line of code below it do not fit R together, the code is selected alone, in JavaScript and TypeScript', () => {
    // The argument is sized so that the second row takes four characters short of the threshold of R, and the hashbang's row more than that.
    const text = joined('#!/usr/bin/env node', `run("${'x'.repeat(FILE_FILL_THRESHOLDS.R - 15)}");`, '');
    const { selectedLinesOf } = createFileValues({ tree: stubTree(), symbols: symbolPort, limits: ATTRIBUTION_LIMITS, onDiagnostic: () => {} });
    for (const ext of ['.js', '.ts']) assert.deepEqual(selectedLinesOf({ resourceKey: `/repo/cli${ext}`, text, lines: [1, 2], tier: 'R' }), [2], ext);
  });

  // Every text of the corpora under each held set, at the thresholds the valuation is built with and along a series of them: what a tier selects is held among what the tier above it selects, and only attributed lines; at a larger threshold no line leaves.
  const SERIES = [0, 10, 40, 100, 200, 400, 800, 1600];
  const corpus = [...CORPUS, ...GROUP_CORPUS.typescript, ...GROUP_CORPUS.python,
    ['.md', ['# Title', 'intro', '', '## One', 'text', '### Deep', 'more', '## Two', 'last']], ['.txt', ['plain', 'text', '', 'lines']]];
  const heldSets = lines => {
    const all = lines.map((_, index) => index + 1);
    return [all, all.filter(line => line % 3 !== 0), all.slice(Math.floor(all.length / 3), Math.ceil((2 * all.length) / 3))].filter(set => set.length > 0);
  };
  const within = (inner, outer) => inner.every(line => outer.includes(line));

  test('the five tiers nest, each a subset of the attributed lines, for every language and with no tree', () => {
    for (const symbols of [symbolPort, null]) {
      const { selectedLinesOf } = createFileValues({ tree: stubTree(), symbols, limits: ATTRIBUTION_LIMITS, onDiagnostic: () => {} });
      for (const [ext, lines] of corpus) {
        const text = lines.join('\n');
        for (const held of heldSets(lines)) {
          const [N, R, S, B, A] = ['N', ...TIERS].map(tier => selectedLinesOf({ resourceKey: `/repo/file${ext}`, text, lines: held, tier }));
          const what = `${symbols === null ? 'no tree' : 'tree'} ${ext} ${lines[0]} ${held[0]}–${held.at(-1)}`;
          assert.deepEqual(N, [], what);
          assert.deepEqual(A, held, what);
          assert.ok(within(R, S) && within(S, B) && within(B, A), what);
        }
      }
    }
  });

  test('a larger threshold selects no fewer lines, for every language and with no tree', () => {
    for (const symbols of [symbolPort, null]) {
      for (const [ext, lines] of corpus) {
        const text = lines.join('\n');
        for (const held of heldSets(lines)) {
          let previous = [];
          for (const threshold of SERIES) {
            const selected = selectedOf({ key: `/repo/file${ext}`, text, lines: held, tier: 'R', symbols, thresholds: { R: threshold, S: threshold, B: threshold } });
            assert.ok(within(previous, selected), `${ext} ${lines[0]} at ${threshold}`);
            previous = selected;
          }
        }
      }
    }
  });
});

// ── The valuation at the thresholds of the constants ────────────────────────

// The lines the surface holds of each resource, resource key → line keys, and the request a Projection makes of the keys among them it asks about: a
// key the surface holds nothing of is not asked, and one held with no line is asked with none.
const entries = (...keys) => keys;
const requestOf = (held, resourceKeys) => ({
  resources: resourceKeys.filter(key => held.has(key)).map(resourceKey => ({ resourceKey, lines: held.get(resourceKey) })),
  ctp: ONE,
});

describe('createFileValues over the lines a surface holds', () => {
  test('values the resources of the request in the order given, a file held with no line and a file that is gone as zero', () => {
    const held = new Map([[KEY, entries(2, 1)], ['/repo/empty-held.txt', entries()], ['/repo/gone.txt', entries(1)]]);
    const values = createFileValues({ tree: stubTree({ files: { [KEY]: 'alpha\nbeta\ngamma\n', '/repo/empty-held.txt': 'x\n', '/repo/unheld.txt': 'y\n' } }), symbols: null, limits: ATTRIBUTION_LIMITS })
      .valueFiles(requestOf(held, [KEY, '/repo/empty-held.txt', '/repo/gone.txt']));
    // '/repo/a.txt (total lines: 3)\n1: alpha\n2: beta' is 28 + 1 + 8 + 1 + 7 = 45 characters, which every threshold holds.
    assert.deepEqual(values, [
      { resourceKey: KEY, R: 45, S: 45, B: 45, A: 45 },
      { resourceKey: '/repo/empty-held.txt', R: 0, S: 0, B: 0, A: 0 },
      { resourceKey: '/repo/gone.txt', R: 0, S: 0, B: 0, A: 0 },
    ]);
  });

  test('without a tree each production threshold keeps an exact fit and stops one character over', () => {
    const rows = ['x'.repeat(69), 'y'.repeat(285), 'z'.repeat(537), 'over'];
    const lines = [1, 2, 3, 4];
    const { selectedLinesOf } = createFileValues({ tree: stubTree(), symbols: null, limits: ATTRIBUTION_LIMITS });
    const at = (tier, rows) => selectedLinesOf({ resourceKey: KEY, text: joined(...rows), lines, tier });
    assert.deepEqual(TIERS.map(tier => at(tier, rows)), [[1], [1, 2], [1, 2, 3], lines]);
    for (const [index, tier] of ['R', 'S', 'B'].entries()) {
      const oneOver = rows.map((row, i) => i === index ? `${row}x` : row);
      assert.deepEqual(at(tier, oneOver), lines.slice(0, index), `${tier} stops when its next item is one character over`);
    }
  });
});

describe('createFileValues over a port that loads its grammars on demand', () => {
  const JS = '/repo/a.js';
  // The body's row is longer than R's threshold, so with no tree R holds the first line alone and with the tree the function's head.
  const BODY = `  return ${'1'.repeat(FILE_FILL_THRESHOLDS.R)};`;
  const TEXT = joined('function f() {', BODY, '}', '');
  const MODEL = [head([1, 3], [code([2])])];
  const NOT_LOADED = 'symbol grammar for .js is not loaded';
  const HEAD_ONLY = { R: 0, S: 0, B: 0 };

  // A port whose JavaScript grammar loads when `release` is called, or fails to when `fail` is: `loaded` answers from that, `load` hands out the one gate and records each ask.
  function coldPort() {
    const loads = [];
    let ready = false;
    let release;
    let reject;
    const gate = new Promise((resolve, refuse) => { release = resolve; reject = refuse; });
    gate.catch(() => {});
    return {
      loads,
      release: () => { ready = true; release(); },
      fail: error => reject(error),
      supports: ext => ext === '.js' || ext === '.md',
      loaded: ext => ext === '.md' || ready,
      load: (ext) => { loads.push(ext); return gate; },
      extract(text, ext) {
        if (ext !== '.md' && !ready) throw new Error(`symbol grammar for ${ext} is not loaded`);
        return MODEL;
      },
    };
  }
  const valuesOver = (port, files, reported = [], thresholds = HEAD_ONLY) => {
    const valuation = createFileValues({ tree: stubTree({ files }), symbols: port, limits: ATTRIBUTION_LIMITS, onDiagnostic: entry => reported.push(entry) });
    // `twin` is the valuation `createFileValuation` builds over the same port at `thresholds`, zero unless a case gives others, at which a fill takes the heads alone.
    const twin = createFileValuation({ tree: stubTree({ files }), symbols: port, limits: ATTRIBUTION_LIMITS, thresholds, onDiagnostic: entry => reported.push(entry) });
    return { ...valuation, twin };
  };

  test('the selection of A asks the port for no tree, and R, S and B select the head of the lines while the grammar is not loaded, reporting it each time', () => {
    const port = coldPort();
    const reported = [];
    const { twin } = valuesOver(port, {}, reported);
    const at = tier => twin.selectedLinesOf({ resourceKey: JS, text: TEXT, lines: [1, 2, 3], tier });
    const { extract } = port;
    port.extract = () => { throw new Error('the selection of A parses nothing'); };
    assert.deepEqual(at('A'), [1, 2, 3]);
    assert.deepEqual(at('N'), []);
    assert.deepEqual(reported, []);
    port.extract = extract;
    assert.deepEqual(['R', 'S', 'B'].map(at), [[], [], []], 'with no tree a threshold of nothing holds no line');
    assert.deepEqual(reported, [treeUnavailable(JS, NOT_LOADED), treeUnavailable(JS, NOT_LOADED), treeUnavailable(JS, NOT_LOADED)]);
    port.release();
    assert.deepEqual(['R', 'S', 'B'].map(at), [[1, 3], [1, 3], [1, 3]], 'with the tree the head is taken whatever the threshold');
    assert.deepEqual(port.loads, [], 'a reader asks for no load and waits for none');
  });

  test('a value waits for the grammar of a supported file that has a usable line and for nothing else', () => {
    const port = coldPort();
    const files = { [JS]: TEXT, '/repo/n.md': '# n\n', '/repo/t.txt': 'text\n', '/repo/short.js': 'x\n' };
    const held = new Map([[JS, entries(1, 2)], ['/repo/n.md', entries(1)], ['/repo/t.txt', entries(1)], ['/repo/short.js', entries(7)], ['/repo/gone.js', entries(1)]]);
    const { lazy } = valuesOver(port, files);
    const waitFor = resourceKey => lazy.prepare(requestOf(held, [resourceKey])).wait;
    for (const resourceKey of ['/repo/n.md', '/repo/t.txt', '/repo/short.js', '/repo/gone.js', '/repo/unheld.js']) assert.equal(waitFor(resourceKey), null, resourceKey);
    assert.deepEqual(port.loads, [], 'Markdown, a file of no grammar, a file with no usable line, a missing file and an unheld one ask for no load');
    const wait = waitFor(JS);
    assert.equal(typeof wait, 'function');
    assert.deepEqual(port.loads, [], 'preparing a value asks for no load: the load starts when the wait is taken');
    assert.ok(wait() instanceof Promise);
    assert.deepEqual(port.loads, ['.js']);
  });

  test('once the grammar is loaded the values come from the text, lines and policy the point took, through the tree, whatever the file and the held lines have become', async () => {
    const port = coldPort();
    const files = { [JS]: TEXT };
    const held = new Map([[JS, entries(1, 2, 3)]]);
    const reported = [];
    const { lazy, valueFiles } = valuesOver(port, files, reported);
    const prepared = lazy.prepare(requestOf(held, [JS]));
    const header = '/repo/a.js (total lines: 3)';
    const truncated = joined(header, '1: function f() {').length;
    const [early] = valueFiles(requestOf(held, [JS]));
    assert.equal(early.R, truncated, 'the synchronous entry values a grammar that is not loaded as no tree: the head of the lines');
    assert.deepEqual(reported, [treeUnavailable(JS, NOT_LOADED)]);
    files[JS] = 'changed\n';
    held.set(JS, entries(1));
    port.release();
    await prepared.wait();
    const [settled] = prepared.settle();
    assert.equal(settled.R, joined(header, '1: function f() {', '--', '3: }').length, 'R is the function head by the tree');
    assert.equal(settled.A, joined(header, '1: function f() {', `2: ${BODY}`, '3: }').length);
    assert.equal(reported.length, 1, 'and nothing more is reported');
  });

  test('a grammar that cannot be loaded ends the wait as a load that ended, reported under its extension and cause, and the file is valued as no tree; a later value asks again', async () => {
    const port = coldPort();
    const files = { [JS]: TEXT, '/repo/b.js': TEXT };
    const held = new Map([[JS, entries(1, 2)], ['/repo/b.js', entries(1, 2)]]);
    const reported = [];
    const { lazy } = valuesOver(port, files, reported);
    const prepared = lazy.prepare(requestOf(held, [JS, '/repo/b.js']));
    const wait = prepared.wait();
    port.fail(new Error('symbol grammars not loaded: tree-sitter-javascript.wasm'));
    assert.equal(await wait, undefined, 'the wait resolves');
    assert.deepEqual(reported, [{ scope: 'file-valuation', code: 'grammar_load_failed', message: '.js: symbol grammars not loaded: tree-sitter-javascript.wasm' }], 'one load, one report');
    const values = prepared.settle();
    assert.deepEqual(values.map(({ R }) => R), [joined('/repo/a.js (total lines: 3)', '1: function f() {').length, joined('/repo/b.js (total lines: 3)', '1: function f() {').length]);
    assert.deepEqual(reported.slice(1), [treeUnavailable(JS, NOT_LOADED), treeUnavailable('/repo/b.js', NOT_LOADED)]);

    const again = lazy.prepare(requestOf(held, [JS]));
    assert.equal(typeof again.wait, 'function', 'nothing of the failure is kept: the next value waits for the grammar again');
    again.wait();
    assert.deepEqual(port.loads, ['.js', '.js']);
  });

  test('a port that cannot load or a composition with no port has no lazy valuation, and warming a file asks for its grammar once and no more', async () => {
    assert.equal(valuesOver(null, {}).lazy, null);
    assert.equal(valuesOver({ supports: () => true, extract: () => [] }, {}).lazy, null);
    const port = coldPort();
    const { lazy } = valuesOver(port, {});
    lazy.warm('/repo/x.txt');
    lazy.warm('/repo/readme.md');
    assert.deepEqual(port.loads, []);
    lazy.warm('/repo/x.js');
    assert.deepEqual(port.loads, ['.js']);
    const reported = [];
    const failing = { ...coldPort(), load: () => Promise.reject(new Error('no grammar')) };
    valuesOver(failing, {}, reported).lazy.warm('/repo/y.js');
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(reported, [], 'a refusal of the warm-up is the valuation\'s to meet');
  });

  test('a text the port never outlines waits for no grammar and is valued and selected as a file with no tree, with nothing reported', () => {
    const port = { ...coldPort(), eligible: text => text.length < 100 };
    port.extract = () => { throw new Error('a text the port never outlines is not parsed'); };
    const long = `${'x'.repeat(100)}\nshort\n`;
    const held = new Map([[JS, entries(1, 2)]]);
    const reported = [];
    const { lazy, valueFiles, selectedLinesOf } = valuesOver(port, { [JS]: long }, reported);
    const prepared = lazy.prepare(requestOf(held, [JS]));
    assert.equal(prepared.wait, null);
    const [value] = prepared.settle();
    assert.deepEqual(valueFiles(requestOf(held, [JS])), [value], 'and the synchronous entry answers it too, with the grammar not loaded');
    assert.deepEqual(port.loads, []);
    assert.deepEqual(selectedLinesOf({ resourceKey: JS, text: long, lines: [1, 2], tier: 'B' }), [1, 2]);
    assert.deepEqual(reported, []);
  });
});
