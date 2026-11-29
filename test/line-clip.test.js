// Line clipping: the rendered rows `clipLines` returns for a soft token budget, the numbers of the lines they show, and the
// lead rows a caller needs whatever the budget cuts. Expected rows are written out; the budget side is measured by an
// independent length count, never by the producer's own accounting.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';

import { clipLines } from '../lib/line-clip.js';
import { charsToTokens } from '../lib/token-estimate.js';

const lengthOf = text => text.length;
const L = (number, text, position) => (position === undefined ? { number, text } : { number, text, position });
const run = (lines, budget, extra = {}) => clipLines(lines, { budget, tokensOf: lengthOf, ...extra }).rows;
// Independent cost of the rendered body: every row with its newline.
const costOf = rows => rows.reduce((sum, row) => sum + row.length + 1, 0);

describe('clipLines when everything fits', () => {
  test('keeps every line with its disk number', () => {
    assert.deepEqual(run([L(5, 'aa'), L(6, 'bb'), L(7, 'cc')], 100), ['5: aa', '6: bb', '7: cc']);
  });

  test('strips blank lines from both ends only', () => {
    const lines = [L(1, ''), L(2, '  \t'), L(3, 'a'), L(4, ''), L(5, 'b'), L(6, ' '), L(7, '')];
    assert.deepEqual(run(lines, 100), ['3: a', '4: ', '5: b']);
  });

  test('no lines, or only blank lines, give no rows', () => {
    assert.deepEqual(run([], 100), []);
    assert.deepEqual(run([L(1, ''), L(2, '   ')], 100), []);
  });

  test('a position jump between scattered lines gets a gap row, a display number alone does not', () => {
    assert.deepEqual(
      run([L(3, 'a'), L(4, 'b'), L(9, 'c'), L(20, 'd')], 100),
      ['3: a', '4: b', '--', '9: c', '--', '20: d'],
    );
    assert.deepEqual(
      run([L(10, 'a', 1), L(11, 'b', 2), L(12, 'c', 5)], 100),
      ['10: a', '11: b', '--', '12: c'],
    );
    assert.deepEqual(run([L(3, 'a', 1), L(9, 'b', 2)], 100), ['3: a', '9: b']);
  });
});

const nine = Array.from({ length: 9 }, (_, i) => L(i + 1, 'aaaa'));

describe('clipLines when the budget cuts the middle', () => {
  test('keeps the first and the last line, then takes lines alternately from both ends until the rows reach the budget', () => {
    const ends = ['1: aaaa', '(… 7 lines omitted)', '9: aaaa'];
    assert.equal(costOf(ends), 36);
    assert.deepEqual(run(nine, 36), ends, 'the ends alone already reach the budget');
    assert.deepEqual(run(nine, 0), ends, 'and stay whatever the budget');
    const four = ['1: aaaa', '2: aaaa', '(… 6 lines omitted)', '9: aaaa'];
    assert.equal(costOf(four), 44);
    assert.deepEqual(run(nine, 37), four);
    assert.deepEqual(run(nine, 44), four, 'a budget the rows reach exactly stops there');
    assert.deepEqual(run(nine, 45), ['1: aaaa', '2: aaaa', '(… 5 lines omitted)', '8: aaaa', '9: aaaa']);
    assert.deepEqual(run(nine, 71), ['1: aaaa', '2: aaaa', '3: aaaa', '4: aaaa', '(… 2 lines omitted)', '7: aaaa', '8: aaaa', '9: aaaa']);
  });

  test('the line that carries the rows past the budget stays whole, and no later line is taken in its place', () => {
    const wide = 'b'.repeat(40);
    const lines = [L(1, 'aaaa'), L(2, wide), L(3, 'cc'), L(4, 'dd'), L(5, 'aaaa')];
    const rows = run(lines, 50);
    assert.deepEqual(rows, ['1: aaaa', `2: ${wide}`, '(… 2 lines omitted)', '5: aaaa']);
    assert.ok(costOf(rows) > 50, 'the budget is soft');
  });

  test('a line is never cut inside its text, a long end and a pair of emoji included', () => {
    const H = 'H'.repeat(300);
    const T = 'T'.repeat(300);
    assert.deepEqual(run([L(1, H), L(2, 'x'), L(3, 'y'), L(4, T)], 200), [`1: ${H}`, '(… 2 lines omitted)', `4: ${T}`]);
    assert.deepEqual(run([L(1, '😀😀😀😀'), L(2, 'x'), L(3, '😀😀😀😀')], 5), ['1: 😀😀😀😀', '(… 1 lines omitted)', '3: 😀😀😀😀']);
  });

  test('the count is of omitted lines, never of gap rows', () => {
    const lines = [L(1, 'aaaa'), L(5, 'aaaa'), L(9, 'aaaa'), L(13, 'aaaa'), L(17, 'aaaa')];
    assert.deepEqual(run(lines, 37), ['1: aaaa', '(… 3 lines omitted)', '17: aaaa']);
    assert.deepEqual(run(lines, 38), ['1: aaaa', '--', '5: aaaa', '(… 2 lines omitted)', '17: aaaa']);
  });

  test('one line, or two, are kept whole whatever the budget, with nothing omitted', () => {
    assert.deepEqual(run([L(4, 'abcdefgh')], 3), ['4: abcdefgh']);
    assert.deepEqual(run([L(1, 'a'), L(2, 'b')], 0), ['1: a', '2: b']);
    assert.deepEqual(run([L(1, 'a'), L(7, 'b')], 0), ['1: a', '--', '7: b']);
  });

  test('blank lines at the ends are stripped before the ends are chosen', () => {
    const lines = [L(1, ''), L(2, 'first'), ...nine.slice(2, 8), L(9, 'last'), L(10, '  ')];
    assert.deepEqual(run(lines, 0), ['2: first', '(… 6 lines omitted)', '9: last']);
  });
});

describe('clipLines reports the lines its rows show', () => {
  const shownOf = (lines, budget, extra = {}) => clipLines(lines, { budget, tokensOf: lengthOf, ...extra }).shown;

  test('is every line of the body that fits whole, and the ends and the lines taken from them when it is clipped', () => {
    assert.deepEqual(shownOf(nine.slice(0, 3), 100), [1, 2, 3]);
    assert.deepEqual(shownOf(nine, 37), [1, 2, 9]);
    assert.deepEqual(shownOf(nine, 45), [1, 2, 8, 9]);
    assert.deepEqual(shownOf([L(1, ''), L(2, 'a'), L(3, '')], 100), [2]);
    assert.deepEqual(shownOf([], 100), []);
  });

  test('names the lead lines the clip does not show, ahead of the body, and not those it does', () => {
    const body = Array.from({ length: 9 }, (_, i) => L(11 + i, 'aaaa'));
    assert.deepEqual(shownOf(body, 47, { lead: [L(3, 'def f()'), L(4, '  pass')] }), [3, 4, 11, 12, 19]);
    assert.deepEqual(shownOf(body, 47, { lead: [L(11, 'aaaa'), L(19, 'aaaa'), L(2, 'x')] }), [2, 11, 12, 19]);
  });
});

describe('clipLines prices the rendered text as one text', () => {
  test('a meter that rounds the whole text is not summed per line', () => {
    const ceilQuarter = text => Math.ceil(text.length / 4);
    const tiny = Array.from({ length: 9 }, (_, i) => L(i + 1, 'a'));
    const keepAll = ['1: a', '2: a', '3: a', '4: a', '5: a', '6: a', '7: a', '8: a', '9: a'];
    // Nine rows of five characters price 12 as one text; priced row by row they would be 18.
    assert.deepEqual(clipLines(tiny, { budget: 12, tokensOf: ceilQuarter }).rows, keepAll);
    // The first, the last and the omission marker price 8, then every line taken adds one, up to 12, which reaches 11.
    assert.deepEqual(
      clipLines(tiny, { budget: 11, tokensOf: ceilQuarter }).rows,
      ['1: a', '2: a', '3: a', '(… 4 lines omitted)', '8: a', '9: a'],
    );
  });

  test('a fractional meter keeps what fits to the last bit of the whole text', () => {
    const ctp = { ascii: 4, cjk: 1.5 };
    const tokensOf = text => charsToTokens(text, ctp);
    const cjkLines = Array.from({ length: 8 }, (_, i) => L(i + 1, '你好世界'));
    // Eight rows are 88/3 tokens as one text; the same eight priced row by row sum to a larger double.
    const rows = clipLines(cjkLines, { budget: 88 / 3, tokensOf }).rows;
    assert.deepEqual(rows, cjkLines.map(line => `${line.number}: 你好世界`));
  });

  test('every clip of mixed text shows whole lines and both ends, grows with the budget, and stops once the budget is reached', () => {
    const ctp = { ascii: 3, cjk: 1.5 };
    const tokensOf = text => charsToTokens(text, ctp);
    const texts = ['alpha beta', '你好，世界', 'plain', '混合 mixed 文本', 'tail text'];
    const lines = texts.map((text, i) => L(10 + i, text));
    let before = 0;
    for (let budget = 0; budget <= 60; budget++) {
      const { rows, shown } = clipLines(lines, { budget, tokensOf });
      assert.ok(shown.includes(10) && shown.includes(14), `budget ${budget}: both ends`);
      assert.ok(shown.length >= before, `budget ${budget}: a larger budget never shows fewer lines`);
      before = shown.length;
      assert.ok(shown.length === lines.length || tokensOf(rows.map(row => `${row}\n`).join('')) >= budget, `budget ${budget}: ${rows}`);
      for (const row of rows) {
        if (row === '--' || row.startsWith('(…')) continue;
        const [, number, text] = /^(\d+): (.*)$/u.exec(row);
        assert.equal(text, texts[Number(number) - 10], `budget ${budget}: ${row}`);
      }
    }
    // Worked by hand at 3 and 1.5 characters per token: the ends and the marker are 5 + 20/3 + 14/3 = 16 + 1/3, under 20; line 11 added
    // makes 5 + 14/3 + 20/3 + 14/3 = 21, which reaches the budget.
    assert.deepEqual(
      clipLines(lines, { budget: 20, tokensOf }).rows,
      ['10: alpha beta', '11: 你好，世界', '(… 2 lines omitted)', '14: tail text'],
    );
  });
});

describe('clipLines lead rows', () => {
  const body = Array.from({ length: 9 }, (_, i) => L(11 + i, 'aaaa'));
  const clipped = ['11: aaaa', '12: aaaa', '(… 6 lines omitted)', '19: aaaa'];

  test('a lead already shown after the clip is not repeated', () => {
    assert.deepEqual(run(body, 47, { lead: [L(11, 'aaaa'), L(19, 'aaaa')] }), clipped);
  });

  test('a lead missing from the clip goes before the body, a gap row apart', () => {
    assert.deepEqual(
      run(body, 47, { lead: [L(3, 'def f()'), L(4, '  pass')] }),
      ['3: def f()', '4:   pass', '--', ...clipped],
    );
  });

  test('missing leads keep gap rows between themselves, by position', () => {
    assert.deepEqual(
      run(body, 47, { lead: [L(2, 'x'), L(5, 'y')] }),
      ['2: x', '--', '5: y', '--', ...clipped],
    );
  });

  test('a lead that continues the body is joined to it with no gap row', () => {
    assert.deepEqual(run(body, 47, { lead: [L(9, 'x'), L(10, 'y')] }), ['9: x', '10: y', ...clipped]);
    // The marker that opens a body stands for its first omitted line.
    assert.deepEqual(run(body, 20, { lead: [L(10, 'y')] }), ['10: y', '11: aaaa', '(… 7 lines omitted)', '19: aaaa']);
    // Adjacency is by position, not by display number.
    assert.deepEqual(
      run([L(11, 'aaaa', 40), L(12, 'aaaa', 41)], 100, { lead: [L(3, 'x', 39)] }),
      ['3: x', '11: aaaa', '12: aaaa'],
    );
  });

  test('a lead partly shown is completed with its missing lines only', () => {
    assert.deepEqual(
      run(body, 47, { lead: [L(10, 'y'), L(11, 'aaaa'), L(12, 'aaaa')] }),
      ['10: y', ...clipped],
    );
    assert.deepEqual(
      run(body, 47, { lead: [L(3, 'def f()'), L(11, 'aaaa')] }),
      ['3: def f()', '--', ...clipped],
    );
  });

  test('a lead among the lines the clip shows counts as shown', () => {
    const lines = Array.from({ length: 9 }, (_, i) => L(i + 1, 'aaaa'));
    const rows = run(lines, 58, { lead: [L(3, 'aaaa')] });
    assert.deepEqual(rows, ['1: aaaa', '2: aaaa', '3: aaaa', '(… 4 lines omitted)', '8: aaaa', '9: aaaa']);
  });

  test('a lead takes none of the budget, and the body is what it would be alone', () => {
    const lead = [L(3, 'x'.repeat(500)), L(4, 'y'.repeat(500))];
    const rows = run(body, 47, { lead });
    assert.deepEqual(rows.slice(-4), clipped);
    assert.equal(costOf(rows.slice(-4)), 47);
    // Where the budget leaves nothing but the ends of the body the lead stands before them.
    assert.deepEqual(run(body, 19, { lead: [L(3, 'def f()')] }), ['3: def f()', '--', '11: aaaa', '(… 7 lines omitted)', '19: aaaa']);
    assert.deepEqual(run([], 100, { lead: [L(3, 'def f()'), L(4, 'pass')] }), ['3: def f()', '4: pass']);
  });
});
