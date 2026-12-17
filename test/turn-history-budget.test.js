// test/turn-history-budget.test.js — the sizing primitives every Turn History read is measured and cut
// with: the read token budget, the query literal limit, UTF-16-safe slicing, the truncation
// marker, wire sizing, and token-bounded truncation.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  HISTORY_QUERY_LITERALS,
  HISTORY_TOKEN_BUDGET,
  estimateTextTokens,
  estimateWireTokens,
  isWithinHistoryBudget,
  lineWeight,
  safePrefix,
  safeSuffix,
  truncateToTokens,
  truncationMarker,
  weightTokens,
} from '../lib/turn-history-budget.js';
import { charsToTokens, countsToTokens } from '../lib/token-estimate.js';
import { DEFAULT_CTP } from '../lib/constants.js';

// ── The budget ─────────────────────────────────────────────────────────────

test('the budget admits its own boundary and rejects one token past it', () => {
  assert.equal(isWithinHistoryBudget(0), true);
  assert.equal(isWithinHistoryBudget(HISTORY_TOKEN_BUDGET), true);
  assert.equal(isWithinHistoryBudget(HISTORY_TOKEN_BUDGET + 1), false);
});

// ── UTF-16-safe slicing ────────────────────────────────────────────────────────

test('safePrefix keeps the limit when the boundary is not a surrogate', () => {
  assert.equal(safePrefix('abcdef', 3), 'abc');
  assert.equal(safePrefix('abc', 10), 'abc');
});

test('safePrefix backs off a boundary that would split a surrogate pair', () => {
  // '😀' is two UTF-16 code units: a cut at 1 would emit its high half alone.
  const text = '😀😀';
  assert.equal(safePrefix(text, 1), '');
  assert.equal(safePrefix(text, 2), '😀');
  assert.equal(safePrefix(text, 3), '😀');
});

test('safeSuffix keeps the limit when the boundary is not a surrogate', () => {
  assert.equal(safeSuffix('abcdef', 3), 'def');
  assert.equal(safeSuffix('abc', 10), 'abc');
});

test('safeSuffix advances past a low surrogate at the boundary', () => {
  const text = '😀😀';
  assert.equal(safeSuffix(text, 1), '');
  assert.equal(safeSuffix(text, 2), '😀');
});

// ── truncation marker ──────────────────────────────────────────────────────────

test('truncationMarker counts the length BEFORE the cut', () => {
  assert.equal(truncationMarker(842), ' [truncated; 842 chars]');
});

// ── wire sizing ────────────────────────────────────────────────────────────────

test('estimateWireTokens measures the JSON a response actually sends', () => {
  const payload = { history_notes: 'S1:4 U: hello' };
  assert.equal(
    estimateWireTokens(payload, DEFAULT_CTP),
    Math.round(charsToTokens(JSON.stringify(payload), DEFAULT_CTP)),
  );
});

test('estimateWireTokens grows with the payload it is given', () => {
  const small = estimateWireTokens({ a: 'x' }, DEFAULT_CTP);
  const large = estimateWireTokens({ a: 'x'.repeat(4000) }, DEFAULT_CTP);
  assert.ok(large > small);
});

test('estimateTextTokens measures the text as it stands, with no JSON around it', () => {
  const text = 'line one\n"quoted"\n日本語';
  assert.equal(estimateTextTokens(text, DEFAULT_CTP), Math.round(charsToTokens(text, DEFAULT_CTP)));
  assert.ok(estimateTextTokens(text, DEFAULT_CTP) < estimateWireTokens(text, DEFAULT_CTP), 'the JSON of it is longer');
  assert.equal(estimateTextTokens('', DEFAULT_CTP), 0);
});

test('a query is at most HISTORY_QUERY_LITERALS literals', () => {
  assert.equal(HISTORY_QUERY_LITERALS, 8);
});

// ── token-bounded truncation ───────────────────────────────────────────────────

test('truncateToTokens returns the text itself when it already fits', () => {
  assert.equal(truncateToTokens('short', 1000, DEFAULT_CTP), 'short');
});

test('truncateToTokens cuts at the longest prefix within the limit', () => {
  const text = 'a'.repeat(1000);
  const cut = truncateToTokens(text, 10, DEFAULT_CTP);
  assert.ok(cut.length < text.length);
  assert.ok(countsToTokens({ chars: cut.length, cjk: 0 }, DEFAULT_CTP) <= 10);
  assert.ok(countsToTokens({ chars: cut.length + 1, cjk: 0 }, DEFAULT_CTP) > 10);
});

test('truncateToTokens accounts CJK separately from ASCII', () => {
  const cjk = truncateToTokens('日'.repeat(1000), 10, DEFAULT_CTP);
  const ascii = truncateToTokens('a'.repeat(1000), 10, DEFAULT_CTP);
  // One CJK character costs more tokens than one ASCII character, so the same budget buys fewer of them.
  assert.ok(cjk.length < ascii.length);
});

test('truncateToTokens cuts through a safe slice so no lone surrogate half is stored', () => {
  const cut = truncateToTokens('😀'.repeat(1000), 10, DEFAULT_CTP);
  assert.equal(cut.length % 2, 0);
  for (let i = 0; i < cut.length; i += 2) {
    const code = cut.charCodeAt(i);
    assert.ok(code >= 0xD800 && code <= 0xDBFF, 'every even index holds a high surrogate');
  }
});

// ── per-line weight ────────────────────────────────────────────────────────────

// The weight of a page's lines adds up line by line; `weightTokens` of the sum is what `estimateTextTokens` says of the lines
// joined by newlines, so the page selector can price a line apart from its page.
const PAGES = [
  [],
  [''],
  ['', ''],
  ['a'],
  ['ab', 'abc', 'abcd'],
  ['日志'],
  ['读 日志', 'fold tree/', '战役二/(others)/'],
  ['a', '日', 'ab', '日日', 'abc日'],
  ['x'.repeat(100), '读'.repeat(37), 'Fold Tree 与 目录'],
  ['\u3000\u9FFF\uAC00\uD7AF\uF900\uFAFF', 'a\u2FFF', '😀'],
];

test('the weight of a line is its characters, a CJK character three, and its newline', () => {
  assert.equal(lineWeight(''), 1);
  assert.equal(lineWeight('abc'), 4);
  assert.equal(lineWeight('日'), 4);
  assert.equal(lineWeight('读 日志'), 3 * 3 + 1 + 1);
  assert.equal(lineWeight('战役二/'), 3 * 3 + 1 + 1);
});

test('the weights of lines sum to what estimateTextTokens says of the whole page', () => {
  for (const page of PAGES) {
    const total = page.reduce((sum, line) => sum + lineWeight(line), 0);
    assert.equal(weightTokens(total), estimateTextTokens(page.join('\n'), DEFAULT_CTP), JSON.stringify(page));
  }
});

test('the agreement holds for every one of many generated pages, cut at every length', () => {
  const alphabet = ['a', 'b', ' ', '/', '日', '志', '战', '(', ')', '😀'];
  let seed = 7;
  const next = n => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
  for (let round = 0; round < 400; round++) {
    const page = Array.from({ length: 1 + next(6) }, () => Array.from({ length: next(12) }, () => alphabet[next(alphabet.length)]).join(''));
    const total = page.reduce((sum, line) => sum + lineWeight(line), 0);
    assert.equal(weightTokens(total), estimateTextTokens(page.join('\n'), DEFAULT_CTP), JSON.stringify(page));
  }
});

test('the weights are integers in units of a third of a token, as DEFAULT_CTP counts the characters', () => {
  assert.ok(Number.isInteger(DEFAULT_CTP.ascii) && Number.isInteger(DEFAULT_CTP.ascii / DEFAULT_CTP.cjk));
  assert.equal(weightTokens(DEFAULT_CTP.ascii - 1), 0);
  assert.equal(weightTokens(DEFAULT_CTP.ascii), 1);
});
