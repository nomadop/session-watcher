// File Valuation at the A, R and S tiers: what `valueOf` answers for the lines of a file the interpreter's scratch
// holds. The tree is a stub that exposes only `stat` and `readText`, as the valuation reads nothing else.
// Expected tokens are counted from texts written out here, never from the producer's rendering.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';

import { createFileValues, createFileValuation } from '../lib/file-valuation.js';
import { ATTRIBUTION_LIMITS, FILE_SCORE_BUDGETS } from '../lib/constants.js';
import { createToolEvidenceInterpreter } from '../lib/tool-evidence.js';
import { symbolPort } from '../lib/symbol-outline.js';

const CTP = { ascii: 4, cjk: 1 };
const LIMITS = { fileBytes: 1000 };
const BUDGETS = { R: 1000, S: 150 };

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

const valuationOf = (tree, budgets = BUDGETS) => createFileValuation({ tree, symbols: null, limits: LIMITS, budgets });
const KEY = '/repo/a.txt';

describe('valueOf a file read whole', () => {
  test('values every line under the path header with the file total, A and R alike', () => {
    const tree = stubTree({ files: { [KEY]: 'alpha\nbeta\ngamma\n' } });
    const { R, S, A } = valuationOf(tree).valueOf({ resourceKey: KEY, lines: [1, 2, 3], ctp: CTP });
    // '/repo/a.txt (total lines: 3)\n1: alpha\n2: beta\n3: gamma' is 28 + 1 + 8 + 1 + 7 + 1 + 8 = 54 characters.
    assert.deepEqual({ R, S, A }, { R: 54 / 4, S: 54 / 4, A: 54 / 4 });
  });
});

const SEVEN = 'one\ntwo\nthree\nfour\nfive\nsix\nseven\n';

describe('valueOf scattered lines', () => {
  test('sorts and dedupes the keys, drops those outside 1..total, and sets non-adjacent runs apart', () => {
    const tree = stubTree({ files: { [KEY]: SEVEN } });
    const { R, A } = valuationOf(tree).valueOf({ resourceKey: KEY, lines: [6, 2, 5, 2, 0, 8, -3], ctp: CTP });
    // '/repo/a.txt (total lines: 7)\n2: two\n--\n5: five\n6: six' is 28 + 6 + 2 + 7 + 6 + 4 = 53 characters.
    assert.deepEqual({ R, A }, { R: 53 / 4, A: 53 / 4 });
  });

  test('a file with no usable line is worth nothing', () => {
    const tree = stubTree({ files: { [KEY]: SEVEN } });
    const value = valuationOf(tree).valueOf({ resourceKey: KEY, lines: [0, 8, 100], ctp: CTP });
    assert.deepEqual(value, { R: 0, S: 0, A: 0 });
    assert.deepEqual(valuationOf(tree).valueOf({ resourceKey: KEY, lines: [], ctp: CTP }), { R: 0, S: 0, A: 0 });
  });
});

describe('valueOf a file that cannot be valued', () => {
  const ZERO = { R: 0, S: 0, A: 0 };
  const value = tree => valuationOf(tree).valueOf({ resourceKey: KEY, lines: [1, 2], ctp: CTP });

  test('a missing key or one that is not a file is worth nothing and its text is not asked for', () => {
    const missing = stubTree();
    assert.deepEqual(value(missing), ZERO);
    assert.deepEqual(missing.reads, []);
    const directory = stubTree({ dirs: [KEY] });
    assert.deepEqual(value(directory), ZERO);
    assert.deepEqual(directory.reads, []);
  });

  test('a file over the size limit is worth nothing and its text is not asked for', () => {
    const tree = stubTree({ files: { [KEY]: 'x\n'.repeat(501) } });
    assert.deepEqual(value(tree), ZERO);
    assert.deepEqual(tree.reads, []);
  });

  test('a file at the size limit is valued', () => {
    const tree = stubTree({ files: { [KEY]: 'x\n'.repeat(500) } });
    assert.notDeepEqual(value(tree), ZERO);
  });

  test('a text the tree cannot give is worth nothing', () => {
    assert.deepEqual(value(stubTree({ files: { [KEY]: null } })), ZERO);
  });

  test('a binary text is worth nothing', () => {
    assert.deepEqual(value(stubTree({ files: { [KEY]: 'ab\u0000c\nd\n' } })), ZERO);
  });
});

const ALL_NINE = [1, 2, 3, 4, 5, 6, 7, 8, 9];
const NINE_AAAA = 'aaaa\n'.repeat(9);

describe('valueOf R, the clipped tier', () => {
  test('clips the body to the R budget and prices the header and body joined', () => {
    const tree = stubTree({ files: { [KEY]: NINE_AAAA } });
    // The ends and the marker cost 36 characters, row 2 makes 44, 11 tokens, which reaches the budget; the header is outside it.
    const { R, S, A } = valuationOf(tree, { R: 11, S: 150 }).valueOf({ resourceKey: KEY, lines: ALL_NINE, ctp: CTP });
    // '/repo/a.txt (total lines: 9)\n1: aaaa\n2: aaaa\n(… 6 lines omitted)\n9: aaaa' is 28 + 7 + 7 + 19 + 7 + 4 = 72 characters.
    assert.equal(R, 72 / 4);
    assert.equal(S, R);
    // The whole run: 28 + 9 * 7 + 9 newlines = 100 characters.
    assert.equal(A, 100 / 4);
  });

  test('a budget that holds the whole body leaves R equal to A', () => {
    const tree = stubTree({ files: { [KEY]: NINE_AAAA } });
    const { R, A } = valuationOf(tree, { R: 25, S: 150 }).valueOf({ resourceKey: KEY, lines: ALL_NINE, ctp: CTP });
    assert.deepEqual({ R, A }, { R: 25, A: 25 });
  });

  test('a body of blank lines clips to nothing, so R is the header alone while A keeps the rows', () => {
    const tree = stubTree({ files: { [KEY]: '\n \n\n' } });
    const { R, A } = valuationOf(tree).valueOf({ resourceKey: KEY, lines: [1, 2, 3], ctp: CTP });
    // '/repo/a.txt (total lines: 3)' is 28 characters; with '1: \n2:  \n3: ' it is 28 + 3 + 4 + 3 + 3 = 41.
    assert.deepEqual({ R, A }, { R: 28 / 4, A: 41 / 4 });
  });
});

describe('valueOf R keeps whole lines under a soft budget', () => {
  const HEAD = 'H'.repeat(100);
  const TAIL = 'T'.repeat(100);
  const ones = { ascii: 1, cjk: 1 };

  test('a single line over the budget is valued whole, not clamped to the budget', () => {
    const tree = stubTree({ files: { [KEY]: `${HEAD}\n` } });
    const { R, S, A } = valuationOf(tree, { R: 5, S: 5 }).valueOf({ resourceKey: KEY, lines: [1], ctp: ones });
    // '/repo/a.txt (total lines: 1)', a newline, '1: ' and the hundred letters: 28 + 1 + 3 + 100 = 132 characters.
    assert.deepEqual({ R, S, A }, { R: 132, S: 132, A: 132 });
  });

  test('both ends are kept whole whatever the budget, with the omission between them priced', () => {
    const tree = stubTree({ files: { [KEY]: [HEAD, 'm', 'm', 'm', TAIL].join('\n') } });
    const { R, A } = valuationOf(tree, { R: 10, S: 10 }).valueOf({ resourceKey: KEY, lines: [1, 2, 3, 4, 5], ctp: ones });
    assert.equal(R, ['/repo/a.txt (total lines: 5)', `1: ${HEAD}`, '(… 3 lines omitted)', `5: ${TAIL}`].join('\n').length);
    assert.equal(A, ['/repo/a.txt (total lines: 5)', `1: ${HEAD}`, '2: m', '3: m', '4: m', `5: ${TAIL}`].join('\n').length);
  });

  test('the line that carries R past the budget is kept, and a later short line is not taken in its place', () => {
    const body = ['aaaa', 'b'.repeat(40), 'cc', 'dd', 'aaaa'].join('\n');
    const { R } = valuationOf(stubTree({ files: { [KEY]: body } }), { R: 50, S: 50 })
      .valueOf({ resourceKey: KEY, lines: [1, 2, 3, 4, 5], ctp: ones });
    const text = ['/repo/a.txt (total lines: 5)', '1: aaaa', `2: ${'b'.repeat(40)}`, '(… 2 lines omitted)', '5: aaaa'].join('\n');
    assert.equal(R, text.length);
  });
});

describe('valueOf under the chars-per-token pair of the point', () => {
  const MIXED = 'ab中文\ncd\n';
  const value = ctp => valuationOf(stubTree({ files: { [KEY]: MIXED } })).valueOf({ resourceKey: KEY, lines: [1, 2], ctp });

  test('prices ASCII and CJK characters of the rendering by their own rates', () => {
    // '/repo/a.txt (total lines: 2)\n1: ab中文\n2: cd' is 28 + 5 + 5 + 2 newlines = 40 ASCII characters and 2 CJK.
    assert.deepEqual(value({ ascii: 4, cjk: 1 }), { R: 12, S: 12, A: 12 });
    assert.deepEqual(value({ ascii: 2, cjk: 0.5 }), { R: 24, S: 24, A: 24 });
  });

  test('the same R budget keeps different rows where the pair prices them differently', () => {
    const tree = stubTree({ files: { [KEY]: '漢字漢字\n'.repeat(9) } });
    const at = ctp => valuationOf(tree, { R: 17, S: 150 }).valueOf({ resourceKey: KEY, lines: ALL_NINE, ctp });
    // Rows 1, the marker and 9 cost 5 + 5 + 5 = 15 tokens at 4 and 1, under 17, so row 2 is taken too: rows 1, 2, the marker and 9 are 60 ASCII characters and 12 CJK.
    assert.equal(at({ ascii: 4, cjk: 1 }).R, 60 / 4 + 12);
    // At 2 and 0.5 a whole row costs 10 and the marker 10, so the ends and the marker reach the budget: 56 ASCII characters and 8 CJK.
    assert.equal(at({ ascii: 2, cjk: 0.5 }).R, 56 / 2 + 8 / 0.5);
  });
});

describe('valueOf after the disk grew at the tail', () => {
  test('keeps the body of A and changes only the total in the header', () => {
    const nine = stubTree({ files: { [KEY]: NINE_AAAA } });
    const ten = stubTree({ files: { [KEY]: `${NINE_AAAA}tail\n` } });
    const lines = [1, 2, 3];
    const before = valuationOf(nine).valueOf({ resourceKey: KEY, lines, ctp: CTP });
    const after = valuationOf(ten).valueOf({ resourceKey: KEY, lines, ctp: CTP });
    // '/repo/a.txt (total lines: 9)\n1: aaaa\n2: aaaa\n3: aaaa' is 28 + 3 * 7 + 3 = 52 characters; '10' adds one.
    assert.equal(before.A, 52 / 4);
    assert.equal(after.A, 53 / 4);
    assert.equal(after.R, 53 / 4);
  });
});

// ── S, the tier of a file's symbol instances ─────────────────────────────────

// One chars-per-token pair that makes a token a character, so a hand-written rendering is priced by its length.
const ONE = { ascii: 1, cjk: 1 };
const sym = (name, startLine, endLine, depth, headEnd = startLine) => ({ name, startLine, endLine, depth, headEnd });
const portOf = (...instances) => ({ supports: ext => ext === '.js', extract: () => instances });
const JS_KEY = '/repo/m.js';
const sValue = ({ files, instances, lines, budgets = { R: 1000, S: 1000 }, key = JS_KEY, symbols = portOf(...instances) }) =>
  createFileValuation({ tree: stubTree({ files: { [key]: files } }), symbols, limits: LIMITS, budgets })
    .valueOf({ resourceKey: key, lines, ctp: ONE });
const joined = (...parts) => parts.join('\n');

describe('valueOf S over nested symbol instances', () => {
  // outer 1-7 holds inner 3-5; both are attributed whole or in part.
  const NESTED = joined('function outer() {', '  const a = 1;', '  function inner() {', '    return 2;', '  }', '  return a;', '}', '');
  const INSTANCES = [sym('outer', 1, 7, 0), sym('inner', 3, 5, 1)];

  test('a group has only its own lines, the inner one is not repeated and its room is no gap', () => {
    const { S } = sValue({ files: NESTED, instances: INSTANCES, lines: [1, 2, 3, 4, 5, 6, 7] });
    const text = joined(
      '/repo/m.js (total lines: 7)',
      'outer (lines 1–7)', '1: function outer() {', '2:   const a = 1;', '6:   return a;', '7: }',
      'inner (lines 3–5)', '3:   function inner() {', '4:     return 2;', '5:   }',
    );
    assert.equal(S, text.length);
  });

  test('a line of the outer symbol that the attribution lacks is a real gap', () => {
    const { S } = sValue({ files: NESTED, instances: INSTANCES, lines: [1, 2, 3, 4, 5, 7] });
    const text = joined(
      '/repo/m.js (total lines: 7)',
      'outer (lines 1–7)', '1: function outer() {', '2:   const a = 1;', '--', '7: }',
      'inner (lines 3–5)', '3:   function inner() {', '4:     return 2;', '5:   }',
    );
    assert.equal(S, text.length);
  });

  test('the omission of a clipped group counts its own lines only', () => {
    const file = joined('o() {', 'a1', 'a2', 'i() {', 'x', '}', 'b1', 'b2', 'b3', 'b4', 'b5', '}', '');
    const { S } = sValue({
      files: file, instances: [sym('o', 1, 12, 0), sym('i', 4, 6, 1)], lines: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
      // The ends and the marker cost 9 + 20 + 6 = 35 characters, row 2 makes 41, and row 11, which carries them past 43, makes 48.
      budgets: { R: 1000, S: 43 },
    });
    const text = joined(
      '/repo/m.js (total lines: 12)',
      'o (lines 1–12)', '1: o() {', '2: a1', '(… 5 lines omitted)', '11: b5', '12: }',
      'i (lines 4–6)', '4: i() {', '5: x', '6: }',
    );
    assert.equal(S, text.length);
  });
});

describe('valueOf S supplying the declaration head', () => {
  // fn 1-7 whose head, the parameter list and the line that opens the body, is lines 1 and 2.
  const FN = joined('fn(a,', '  b) {', '  x', '  y', '  z', '  w', '}', '');
  const INSTANCES = [sym('fn', 1, 7, 0, 2)];
  const of = (lines, budget = 1000) => sValue({ files: FN, instances: INSTANCES, lines, budgets: { R: 1000, S: budget } }).S;

  test('adds the head before hits that do not include it, and sets it apart where they do not follow on', () => {
    // The body rows '4:   y', '5:   z' and '6:   w' cost 21 characters, the budget; the head and the symbol header are outside it.
    const text = joined('/repo/m.js (total lines: 7)', 'fn (lines 1–7)', '1: fn(a,', '2:   b) {', '--', '4:   y', '5:   z', '6:   w');
    assert.equal(of([4, 5, 6], 21), text.length);
  });

  test('runs the head into hits that follow on it', () => {
    const text = joined('/repo/m.js (total lines: 7)', 'fn (lines 1–7)', '1: fn(a,', '2:   b) {', '3:   x', '4:   y');
    assert.equal(of([3, 4]), text.length);
  });

  test('supplies the head of an isolated single line', () => {
    const text = joined('/repo/m.js (total lines: 7)', 'fn (lines 1–7)', '1: fn(a,', '2:   b) {', '--', '5:   z');
    assert.equal(of([5]), text.length);
  });

  test('supplies only the lines of a head that hits do not show', () => {
    const text = joined('/repo/m.js (total lines: 7)', 'fn (lines 1–7)', '1: fn(a,', '2:   b) {', '3:   x');
    assert.equal(of([2, 3]), text.length);
  });

  test('a whole read cut in the middle keeps the head as body and supplies nothing again', () => {
    // The ends and the marker cost 9 + 20 + 5 = 34 characters, row 2 makes 44, which reaches the budget.
    const text = joined('/repo/m.js (total lines: 7)', 'fn (lines 1–7)', '1: fn(a,', '2:   b) {', '(… 4 lines omitted)', '7: }');
    assert.equal(of([1, 2, 3, 4, 5, 6, 7], 44), text.length);
  });

  test('a head line that an inner group shows is not supplied again, and takes its room out of the positions', () => {
    const instances = [sym('o', 1, 7, 0, 3), sym('i', 2, 2, 1)];
    const { S } = sValue({ files: joined('a', 'b', 'c', 'd', 'e', 'f', 'g', ''), instances, lines: [2, 5] });
    const text = joined(
      '/repo/m.js (total lines: 7)', 'o (lines 1–7)', '1: a', '3: c', '--', '5: e', 'i (lines 2–2)', '2: b',
    );
    assert.equal(S, text.length);
  });

  test('hits that are only blank lines still show the head', () => {
    const file = joined('fn(a,', '  b) {', '', '  ', '}', '');
    const { S } = sValue({ files: file, instances: [sym('fn', 1, 5, 0, 2)], lines: [3, 4] });
    assert.equal(S, joined('/repo/m.js (total lines: 5)', 'fn (lines 1–5)', '1: fn(a,', '2:   b) {').length);
  });
});

describe('valueOf S keeps whole lines of a group under a soft budget', () => {
  const HEAD = 'H'.repeat(100);
  const TAIL = 'T'.repeat(100);

  test('a group with long ends is valued with both whole, and the declaration head still stands outside the budget', () => {
    const file = joined('fn(a,', `  ${HEAD}`, '  m', '  m', `  ${TAIL}`, '}', '');
    const { S } = sValue({ files: file, instances: [sym('fn', 1, 6, 0, 1)], lines: [2, 3, 4, 5], budgets: { R: 1000, S: 10 } });
    const text = joined(
      '/repo/m.js (total lines: 6)', 'fn (lines 1–6)', '1: fn(a,',
      `2:   ${HEAD}`, '(… 2 lines omitted)', `5:   ${TAIL}`,
    );
    assert.equal(S, text.length);
  });
});

describe('valueOf S over Markdown headings, through the real symbol port', () => {
  const MD_KEY = '/repo/doc.md';
  const md = (files, lines) => sValue({ files, key: MD_KEY, symbols: symbolPort, lines }).S;

  test('a section holds its own lines up to the first sub-heading, and its head is its heading line', () => {
    const file = joined('# Top', 'intro', '## Sub', 'sub text', '## Other', 'other text', '');
    const text = joined(
      '/repo/doc.md (total lines: 6)',
      'Top (lines 1–6)', '1: # Top', '2: intro',
      'Top > Sub (lines 3–4)', '3: ## Sub', '4: sub text',
      'Top > Other (lines 5–6)', '5: ## Other', '6: other text',
    );
    assert.equal(md(file, [1, 2, 3, 4, 5, 6]), text.length);
  });

  test('sections defined twice under one name are valued apart', () => {
    const file = joined('# Top', '## Dup', 'first', '## Dup', 'second', '');
    const text = joined(
      '/repo/doc.md (total lines: 5)',
      'Top (lines 1–5)', '1: # Top',
      'Top > Dup (lines 2–3)', '2: ## Dup', '3: first',
      'Top > Dup (lines 4–5)', '4: ## Dup', '5: second',
    );
    assert.equal(md(file, [1, 2, 3, 4, 5]), text.length);
  });

  test('a section reached by a line in its body alone is given its heading', () => {
    const file = joined('# Top', 'intro', '## Sub', 'sub text', '');
    const text = joined('/repo/doc.md (total lines: 4)', 'Top > Sub (lines 3–4)', '3: ## Sub', '4: sub text');
    assert.equal(md(file, [4]), text.length);
  });
});

describe('valueOf S choosing the instance of a line', () => {
  const FILE = joined('a', 'b', 'c', 'd', '');

  test('the same span goes to the deeper instance whichever comes first', () => {
    const wrapper = sym('wrapper', 1, 3, 0);
    const wrapped = sym('fn', 1, 3, 1);
    const text = joined('/repo/m.js (total lines: 4)', 'fn (lines 1–3)', '1: a', '2: b', '3: c');
    assert.equal(sValue({ files: FILE, instances: [wrapper, wrapped], lines: [1, 2, 3] }).S, text.length);
    assert.equal(sValue({ files: FILE, instances: [wrapped, wrapper], lines: [1, 2, 3] }).S, text.length);
  });

  test('a shorter span beats a deeper one that is longer', () => {
    const text = joined('/repo/m.js (total lines: 4)', 'short (lines 2–3)', '2: b', '3: c');
    assert.equal(sValue({ files: FILE, instances: [sym('long', 1, 4, 5), sym('short', 2, 3, 0)], lines: [2, 3] }).S, text.length);
  });
});

describe('valueOf S when there is no instance to value by', () => {
  // Under the key `/repo/m.js`, R is the clipped 71 characters of the nine-line file and A its whole 99.
  const FILE = NINE_AAAA;
  const budgets = { R: 44, S: 1000 };
  const value = symbols => sValue({ files: FILE, lines: ALL_NINE, budgets, symbols });

  test('without a port, or for a format it does not support, S is R and extraction is not asked', () => {
    assert.deepEqual(value(null), { R: 71, S: 71, A: 99 });
    let asked = 0;
    const unsupporting = { supports: () => false, extract: () => { asked++; return [sym('x', 1, 9, 0)]; } };
    assert.deepEqual(value(unsupporting), { R: 71, S: 71, A: 99 });
    assert.equal(asked, 0);
  });

  test('when no instance holds a line, S is R', () => {
    assert.deepEqual(value(portOf()), { R: 71, S: 71, A: 99 });
    assert.deepEqual(value(portOf(sym('elsewhere', 20, 30, 0))), { R: 71, S: 71, A: 99 });
  });

  test('lines no instance holds are not counted once another matches', () => {
    const { R, S } = sValue({
      files: joined('a', 'b', 'c', 'd', 'e', 'f', ''), instances: [sym('mid', 3, 4, 0)], lines: [1, 3, 4, 6],
    });
    assert.equal(S, joined('/repo/m.js (total lines: 6)', 'mid (lines 3–4)', '3: c', '4: d').length);
    assert.equal(R, joined('/repo/m.js (total lines: 6)', '1: a', '--', '3: c', '4: d', '--', '6: f').length);
  });

  test('a fault of the port goes out as it is and does not turn into R', () => {
    const fault = new Error('symbol grammar for .js is not loaded');
    const failing = { supports: () => true, extract: () => { throw fault; } };
    assert.throws(() => value(failing), error => error === fault);
  });

  test('extraction is asked only for a file with a line to value', () => {
    let asked = 0;
    const port = { supports: () => true, extract: () => { asked++; return []; } };
    const valuation = createFileValuation({ tree: stubTree({ files: { [JS_KEY]: FILE } }), symbols: port, limits: LIMITS, budgets });
    valuation.valueOf({ resourceKey: '/repo/missing.js', lines: [1], ctp: ONE });
    valuation.valueOf({ resourceKey: JS_KEY, lines: [], ctp: ONE });
    valuation.valueOf({ resourceKey: JS_KEY, lines: [10], ctp: ONE });
    assert.equal(asked, 0);
  });
});

// ── The lines a tier selects ──────────────────────────────────────────────────

// `selectedLinesOf` is the projection's own answer to which attributed lines a tier shows: the same rule `valueOf` prices, over the text
// the caller already read, so the numbers are the lines whose rows the estimate holds.
describe('selectedLinesOf, the attributed lines a tier selects', () => {
  const selectedOf = ({ text, lines, tier, budgets = BUDGETS, symbols = null, key = KEY }) =>
    createFileValuation({ tree: stubTree(), symbols, limits: LIMITS, budgets }).selectedLinesOf({ resourceKey: key, text, lines, tier, ctp: ONE });

  test('N selects no line, and A every usable attributed line once, ascending', () => {
    assert.deepEqual(selectedOf({ text: SEVEN, lines: [6, 2, 5, 2, 0, 8, -3], tier: 'N' }), []);
    assert.deepEqual(selectedOf({ text: SEVEN, lines: [6, 2, 5, 2, 0, 8, -3], tier: 'A' }), [2, 5, 6]);
    assert.deepEqual(selectedOf({ text: SEVEN, lines: [0, 8, 100], tier: 'A' }), [], 'a file with no usable line has none to select');
    assert.deepEqual(selectedOf({ text: SEVEN, lines: [], tier: 'R' }), []);
  });

  test('R selects the ends and the lines taken from them under the budget, as the rows the estimate holds', () => {
    const nine = lines => selectedOf({ text: NINE_AAAA, lines, tier: 'R', budgets: { R: 44, S: 150 } });
    // The ends and the marker cost 36 characters, line 2 makes 44, which reaches the budget.
    assert.deepEqual(nine(ALL_NINE), [1, 2, 9]);
    assert.deepEqual(selectedOf({ text: NINE_AAAA, lines: ALL_NINE, tier: 'R', budgets: { R: 0, S: 0 } }), [1, 9], 'the ends stay whatever the budget');
    assert.deepEqual(selectedOf({ text: NINE_AAAA, lines: ALL_NINE, tier: 'R', budgets: { R: 1000, S: 150 } }), ALL_NINE);
    assert.deepEqual(nine([3, 5, 8]), [3, 5, 8], 'only attributed lines are ever shown, never the file lines between them');
  });

  test('R leaves out the blank lines at the ends of the attributed lines, where A keeps them', () => {
    const text = '\nfirst\nsecond\n \n';
    assert.deepEqual(selectedOf({ text, lines: [1, 2, 3, 4], tier: 'R' }), [2, 3]);
    assert.deepEqual(selectedOf({ text, lines: [1, 2, 3, 4], tier: 'A' }), [1, 2, 3, 4]);
  });

  describe('S', () => {
    const FN = joined('fn(a,', '  b) {', '  x', '  y', '  z', '  w', '}', '');
    const INSTANCES_FN = [sym('fn', 1, 7, 0, 2)];
    const fn = (lines, budget = 1000) => selectedOf({
      text: FN, lines, tier: 'S', budgets: { R: 1000, S: budget }, symbols: portOf(sym('fn', 1, 7, 0, 2)), key: JS_KEY,
    });

    test('selects the declaration head lines it supplies beside the attributed lines of each group', () => {
      assert.deepEqual(fn([4, 5, 6]), [1, 2, 4, 5, 6], 'lines 1 and 2 are supplied before them, though not attributed');
      assert.deepEqual(fn([2, 3]), [1, 2, 3], 'only the head line the hits do not show is supplied');
      assert.deepEqual(fn([3, 4]), [1, 2, 3, 4]);
      assert.deepEqual(fn([1, 2, 3]), [1, 2, 3], 'a head the hits show whole supplies nothing');
    });

    test('selects the head of a group whose hits are blank lines only', () => {
      const file = joined('fn(a,', '  b) {', '', '  ', '}', '');
      assert.deepEqual(selectedOf({
        text: file, lines: [3, 4], tier: 'S', symbols: portOf(sym('fn', 1, 5, 0, 2)), key: JS_KEY,
      }), [1, 2]);
    });

    test('a head line an inner group holds is selected once, as the inner group shows it', () => {
      const file = joined('a', 'b', 'c', 'd', 'e', 'f', 'g', '');
      assert.deepEqual(selectedOf({
        text: file, lines: [2, 5], tier: 'S', symbols: portOf(sym('o', 1, 7, 0, 3), sym('i', 2, 2, 1)), key: JS_KEY,
      }), [1, 2, 3, 5]);
    });

    test('the lines it selects are the rows its estimate holds, the supplied head among them, and the estimate is as it was', () => {
      const budgets = { R: 1000, S: 21 };
      const symbols = portOf(...INSTANCES_FN);
      const valuation = createFileValuation({ tree: stubTree({ files: { [JS_KEY]: FN } }), symbols, limits: LIMITS, budgets });
      const selected = valuation.selectedLinesOf({ resourceKey: JS_KEY, text: FN, lines: [4, 5, 6], tier: 'S', ctp: ONE });
      assert.deepEqual(selected, [1, 2, 4, 5, 6]);
      const rows = ['1: fn(a,', '2:   b) {', '--', '4:   y', '5:   z', '6:   w'];
      assert.equal(
        valuation.valueOf({ resourceKey: JS_KEY, lines: [4, 5, 6], ctp: ONE }).S,
        joined('/repo/m.js (total lines: 7)', 'fn (lines 1–7)', ...rows).length,
      );
      const asR = valuation.selectedLinesOf({ resourceKey: JS_KEY, text: FN, lines: [4, 5, 6], tier: 'R', ctp: ONE });
      assert.deepEqual(asR, [4, 5, 6], 'R supplies no head');
    });

    test('selects an attributed line of the head that the clip left out, since the head shows it', () => {
      // The ends 1 and 7 and the marker are all the budget lets in.
      assert.deepEqual(fn([1, 2, 3, 4, 5, 6, 7], 0), [1, 2, 7]);
    });

    test('takes the lines of an inner group once, and leaves out a line no instance holds', () => {
      const file = joined('o() {', 'a1', 'i() {', 'x', '}', 'b1', '}', 'free', '');
      const symbols = portOf(sym('o', 1, 7, 0), sym('i', 3, 5, 1));
      assert.deepEqual(selectedOf({ text: file, lines: [1, 2, 3, 4, 5, 6, 7, 8], tier: 'S', symbols, key: JS_KEY }), [1, 2, 3, 4, 5, 6, 7]);
    });

    test('is what R selects where S is worth R: no port, a format it does not support, or no instance holding a line', () => {
      const at = symbols => selectedOf({ text: NINE_AAAA, lines: ALL_NINE, tier: 'S', budgets: { R: 44, S: 1000 }, symbols, key: JS_KEY });
      const r = selectedOf({ text: NINE_AAAA, lines: ALL_NINE, tier: 'R', budgets: { R: 44, S: 1000 }, key: JS_KEY });
      assert.deepEqual(r, [1, 2, 9]);
      assert.deepEqual(at(null), r);
      assert.deepEqual(at({ supports: () => false, extract: () => { throw new Error('not asked'); } }), r);
      assert.deepEqual(at(portOf()), r);
    });

    test('a fault of the port goes out as it is', () => {
      const fault = new Error('symbol grammar for .js is not loaded');
      assert.throws(() => selectedOf({
        text: FN, lines: [1], tier: 'S', symbols: { supports: () => true, extract: () => { throw fault; } }, key: JS_KEY,
      }), error => error === fault);
    });
  });

  test('selects what the estimate prices: the rows R is worth are the rows it selects', () => {
    const budgets = { R: 12, S: 150 };
    const text = NINE_AAAA;
    const valuation = createFileValuation({ tree: stubTree({ files: { [KEY]: text } }), symbols: null, limits: LIMITS, budgets });
    const selected = valuation.selectedLinesOf({ resourceKey: KEY, text, lines: ALL_NINE, tier: 'R', ctp: ONE });
    // Header, then the rows of the selected lines and the marker of the omitted ones, priced one character a token.
    const omitted = ALL_NINE.length - selected.length;
    const body = selected.map(number => `${number}: aaaa`);
    body.splice(selected.findIndex(number => number > 2), 0, `(… ${omitted} lines omitted)`);
    assert.equal(valuation.valueOf({ resourceKey: KEY, lines: ALL_NINE, ctp: ONE }).R, ['/repo/a.txt (total lines: 9)', ...body].join('\n').length);
  });
});

describe('createFileValues over the scratch of an interpreter', () => {
  const interpreter = createToolEvidenceInterpreter({
    attribution: { attribute: () => { throw new Error('the valuation does not attribute'); } },
    profile: { residualIdentity: () => null, isLoadHandoffTool: () => false, nonFileResource: () => null },
    limits: ATTRIBUTION_LIMITS,
  });
  // The scratch as the interpreter keeps it: resource key → line key → entry, of which only the keys are read.
  const entries = (...keys) => new Map(keys.map(key => [key, { chars: 1, cjk: 0, tokens: 1 }]));
  const filesOf = files => createFileValues({
    interpreter, tree: stubTree({ files }), symbols: null, limits: ATTRIBUTION_LIMITS,
  });

  test('values the keys the scratch holds in the order given, an empty held set as zero, and leaves out a key it does not hold', () => {
    const scratch = new Map([
      [KEY, entries(2, 1)],
      ['/repo/empty-held.txt', new Map()],
      ['/repo/gone.txt', entries(1)],
    ]);
    const values = filesOf({ [KEY]: 'alpha\nbeta\ngamma\n', '/repo/empty-held.txt': 'x\n', '/repo/unheld.txt': 'y\n' })
      .valueFiles({ scratch, resourceKeys: [KEY, '/repo/empty-held.txt', '/repo/gone.txt', '/repo/unheld.txt'], ctp: ONE });
    // '/repo/a.txt (total lines: 3)\n1: alpha\n2: beta' is 28 + 1 + 8 + 1 + 7 = 45 characters.
    assert.deepEqual(values, [
      { resourceKey: KEY, R: 45, S: 45, A: 45 },
      { resourceKey: '/repo/empty-held.txt', R: 0, S: 0, A: 0 },
      { resourceKey: '/repo/gone.txt', R: 0, S: 0, A: 0 },
    ]);
  });

  test('clips R and S to their own budgets', () => {
    const lines = Array.from({ length: 100 }, (_, i) => i + 1);
    const text = lines.map(() => 'x'.repeat(20)).join('\n') + '\n';
    const header = '/repo/big.js (total lines: 100)';
    const symbolHeader = 'whole (lines 1–100)';
    const values = createFileValues({
      interpreter, tree: stubTree({ files: { '/repo/big.js': text } }), limits: ATTRIBUTION_LIMITS,
      symbols: portOf(sym('whole', 1, 100, 0)),
    }).valueFiles({ scratch: new Map([['/repo/big.js', entries(...lines)]]), resourceKeys: ['/repo/big.js'], ctp: ONE });
    const [{ R, S, A }] = values;
    // The body rows with their newlines reach the budget by no more than the last line taken, the headers outside it, joined by one newline each.
    assert.ok(R >= header.length + FILE_SCORE_BUDGETS.R && R < header.length + FILE_SCORE_BUDGETS.R + 40, `R ${R}`);
    assert.ok(S >= header.length + 1 + symbolHeader.length + FILE_SCORE_BUDGETS.S && S < header.length + 1 + symbolHeader.length + FILE_SCORE_BUDGETS.S + 40, `S ${S}`);
    assert.ok(A > R);
  });
});

describe('createFileValues, the selection over the same budgets', () => {
  test('selects the lines of a text under the FILE_SCORE_BUDGETS, at the tier asked', () => {
    const interpreter = createToolEvidenceInterpreter({
      attribution: { attribute: () => { throw new Error('the valuation does not attribute'); } },
      profile: { residualIdentity: () => null, isLoadHandoffTool: () => false, nonFileResource: () => null },
      limits: ATTRIBUTION_LIMITS,
    });
    const lines = Array.from({ length: 100 }, (_, i) => i + 1);
    const text = lines.map(() => 'x'.repeat(20)).join('\n') + '\n';
    const { selectedLinesOf } = createFileValues({ interpreter, tree: stubTree(), symbols: null, limits: ATTRIBUTION_LIMITS });
    const at = tier => selectedLinesOf({ resourceKey: '/repo/big.js', text, lines, tier, ctp: ONE });
    assert.deepEqual(at('A'), lines);
    assert.deepEqual(at('N'), []);
    const r = at('R');
    assert.ok(r.length > 2 && r.length < lines.length && r[0] === 1 && r.at(-1) === 100);
    assert.deepEqual(at('S'), r, 'with no symbol port S is worth R');
  });
});

describe('createFileValues over a port that loads its grammars on demand', () => {
  const interpreter = createToolEvidenceInterpreter({
    attribution: { attribute: () => { throw new Error('the valuation does not attribute'); } },
    profile: { residualIdentity: () => null, isLoadHandoffTool: () => false, nonFileResource: () => null },
    limits: ATTRIBUTION_LIMITS,
  });
  const entries = (...keys) => new Map(keys.map(key => [key, { chars: 1, cjk: 0, tokens: 1 }]));
  const JS = '/repo/a.js';
  const TEXT = 'function f() {\n  return 1;\n}\n';

  // A port whose JavaScript grammar loads when `release` is called: `loaded` answers from that, `load` hands out the one gate and records each ask.
  function coldPort() {
    const loads = [];
    let ready = false;
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    return {
      loads,
      release: () => { ready = true; release(); },
      supports: ext => ext === '.js' || ext === '.md',
      loaded: ext => ext === '.md' || ready,
      load: (ext) => { loads.push(ext); return gate; },
      extract(text, ext) {
        if (ext !== '.md' && !ready) throw Object.assign(new Error(`symbol grammar for ${ext} is not loaded`), { code: 'symbol_grammar_not_loaded' });
        return [{ name: 'f', startLine: 1, endLine: 3, depth: 0, headEnd: 1 }];
      },
    };
  }
  const valuesOver = (port, files) => createFileValues({ interpreter, tree: stubTree({ files }), symbols: port, limits: ATTRIBUTION_LIMITS });

  test('the selection of A and R asks the port for no symbols, and S goes out with the port\'s own fault while the grammar is not loaded', () => {
    const port = coldPort();
    port.extract = () => { throw new Error('the selection of A and R parses no symbols'); };
    const { selectedLinesOf } = valuesOver(port, {});
    const at = tier => selectedLinesOf({ resourceKey: JS, text: TEXT, lines: [1, 2, 3], tier, ctp: ONE });
    assert.deepEqual(at('A'), [1, 2, 3]);
    assert.deepEqual(at('R'), [1, 2, 3]);
    assert.deepEqual(at('N'), []);
    assert.throws(() => at('S'), { message: 'the selection of A and R parses no symbols' });
  });

  test('a value waits for the grammar of a supported file that has a usable line and for nothing else', () => {
    const port = coldPort();
    const files = { [JS]: TEXT, '/repo/n.md': '# n\n', '/repo/t.txt': 'text\n', '/repo/short.js': 'x\n' };
    const scratch = new Map([[JS, entries(1, 2)], ['/repo/n.md', entries(1)], ['/repo/t.txt', entries(1)], ['/repo/short.js', entries(7)], ['/repo/gone.js', entries(1)]]);
    const { lazy } = valuesOver(port, files);
    const waitFor = resourceKey => lazy.prepare({ scratch, resourceKeys: [resourceKey], ctp: ONE }).wait;
    for (const resourceKey of ['/repo/n.md', '/repo/t.txt', '/repo/short.js', '/repo/gone.js', '/repo/unheld.js']) assert.equal(waitFor(resourceKey), null, resourceKey);
    assert.deepEqual(port.loads, [], 'Markdown, a file of no grammar, a file with no usable line, a missing file and an unheld one ask for no load');
    const wait = waitFor(JS);
    assert.equal(typeof wait, 'function');
    assert.deepEqual(port.loads, [], 'preparing a value asks for no load: the load starts when the wait is taken');
    assert.ok(wait() instanceof Promise);
    assert.deepEqual(port.loads, ['.js']);
  });

  test('once the grammar is loaded the values come from the text, lines and policy the point took, whatever the file and the scratch have become', async () => {
    const port = coldPort();
    const files = { [JS]: TEXT };
    const scratch = new Map([[JS, entries(1, 2)]]);
    const { lazy, valueFiles } = valuesOver(port, files);
    const prepared = lazy.prepare({ scratch, resourceKeys: [JS], ctp: ONE });
    assert.throws(() => valueFiles({ scratch, resourceKeys: [JS], ctp: ONE }), { code: 'symbol_grammar_not_loaded' }, 'the synchronous entry still refuses a grammar that is not loaded');
    files[JS] = 'changed\n';
    scratch.set(JS, entries(1));
    port.release();
    await prepared.wait();
    const expected = valuesOver(port, { [JS]: TEXT }).valueFiles({ scratch: new Map([[JS, entries(1, 2)]]), resourceKeys: [JS], ctp: ONE });
    assert.deepEqual(prepared.settle(), expected);
    assert.notEqual(expected[0].S, expected[0].R, 'S is valued through the loaded grammar');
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
    const failing = { ...coldPort(), load: () => Promise.reject(new Error('no grammar')) };
    valuesOver(failing, {}).lazy.warm('/repo/y.js');
    await new Promise(resolve => setImmediate(resolve));
  });

  test('a text the port never outlines waits for no grammar and is valued at S as at R, where the explicit selection keeps the port\'s own fault', () => {
    const port = { ...coldPort(), eligible: text => text.length < 100 };
    const long = `${'x'.repeat(100)}\n`;
    const scratch = new Map([[JS, entries(1)]]);
    const { lazy, valueFiles, selectedLinesOf } = valuesOver(port, { [JS]: long });
    const prepared = lazy.prepare({ scratch, resourceKeys: [JS], ctp: ONE });
    assert.equal(prepared.wait, null);
    const [value] = prepared.settle();
    assert.equal(value.S, value.R);
    assert.deepEqual(valueFiles({ scratch, resourceKeys: [JS], ctp: ONE }), [value], 'and the synchronous entry answers it too, with the grammar not loaded');
    assert.deepEqual(port.loads, []);
    assert.throws(() => selectedLinesOf({ resourceKey: JS, text: long, lines: [1], tier: 'S', ctp: ONE }), { code: 'symbol_grammar_not_loaded' });
  });
});
