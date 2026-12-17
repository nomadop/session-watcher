// test/topic-grouping.test.js — the grouping interface of the topic directory: the tokenizer a title
// is cut by, the Lingo clusters a page's titles give, the names and q each cluster is held to, and the cuts of a page it hands the
// page selector. The tokenizer and the cut stage are pure and run on given input; the grouping runs the compiled Lingo of
// `lib/vendor/lingo.cjs`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { TOPIC_CUTS } from '../lib/constants.js';
import { candidatesOf, cutsOf, groupTopics, lingoClusters, tokenizeTitle } from '../lib/topic-grouping.js';

const topic = (position, title) => ({ position, title });
const flat = ({ segments }) => segments.map(({ text, start, end, kind }) => [text, start, end, kind]);
const runsOf = title => tokenizeTitle(title).runs.map(run => run.map(({ text }) => text));

// ── The tokenizer ──────────────────────────────────────────────────────────────

test('punctuation ends a run of tokens, and the tokens of a run keep the spans of the title they were cut from', () => {
  const cut = tokenizeTitle('读日志，调用工具');
  assert.deepEqual(cut.runs.map(run => run.map(({ text }) => text)), [['读', '日志'], ['调', '用', '工具']]);
  assert.deepEqual(flat(cut), [
    ['读', 0, 1, 'token'], ['日志', 1, 3, 'token'], ['调', 4, 5, 'token'], ['用', 5, 6, 'token'], ['工具', 6, 8, 'token'],
  ]);
  assert.equal(cut.length, 5);
});

test('white space between tokens joins them into one run, and the white space itself is no segment', () => {
  const cut = tokenizeTitle('Fold  Tree\tlayout');
  assert.deepEqual(cut.runs.map(run => run.map(({ text }) => text)), [['Fold', 'Tree', 'layout']]);
  assert.deepEqual(flat(cut).map(([text, start, end]) => [text, start, end]), [['Fold', 0, 4], ['Tree', 6, 10], ['layout', 11, 17]]);
});

test('a stop character ends a run and is reported with its own span and the kind of a stop', () => {
  const cut = tokenizeTitle('Fold Tree 与 目录');
  assert.deepEqual(cut.runs.map(run => run.map(({ text }) => text)), [['Fold', 'Tree'], ['目录']]);
  assert.deepEqual(flat(cut), [['Fold', 0, 4, 'token'], ['Tree', 5, 9, 'token'], ['与', 10, 11, 'stop'], ['目录', 12, 14, 'token']]);
  for (const stop of '的与和及了在是中等对把') {
    assert.deepEqual(runsOf(`Fold ${stop} Tree`), [['Fold'], ['Tree']], `${stop} breaks the run`);
    assert.equal(tokenizeTitle(`Fold ${stop} Tree`).segments[1].kind, 'stop');
  }
  assert.deepEqual(runsOf('读日志的调用'), [['读', '日志'], ['调', '用']]);
  assert.deepEqual(runsOf('读了日志'), [['读了', '日志']], 'a stop character the segmenter joins to a word is part of the word');
});

test('a segment of digits only ends a run, is reported as a number and counts no token; a word with a digit in it is a token', () => {
  const cut = tokenizeTitle('第3章 2026 年 总结');
  assert.deepEqual(cut.runs.map(run => run.map(({ text }) => text)), [['第'], ['章'], ['年', '总结']]);
  assert.deepEqual(flat(cut), [
    ['第', 0, 1, 'token'], ['3', 1, 2, 'number'], ['章', 2, 3, 'token'], ['2026', 4, 8, 'number'], ['年', 9, 10, 'token'], ['总结', 11, 13, 'token'],
  ]);
  assert.equal(cut.length, 4);
  assert.deepEqual(runsOf('v1 release'), [['v1', 'release']]);
  assert.deepEqual(runsOf('２０２６ 年'), [['年']], 'a full-width digit is a digit');
});

test('a segment that is no word, a symbol, ends a run without being a segment of any kind', () => {
  const cut = tokenizeTitle('a+b');
  assert.deepEqual(cut.runs.map(run => run.map(({ text }) => text)), [['a'], ['b']]);
  assert.deepEqual(flat(cut).map(([text]) => text), ['a', 'b']);
});

test('punctuation a word could keep inside it still ends a run: an underscore, an apostrophe, a full stop', () => {
  assert.deepEqual(runsOf('fold_tree'), [['fold'], ['tree']]);
  assert.deepEqual(runsOf('it\'s here'), [['it'], ['s', 'here']]);
  assert.deepEqual(runsOf('v3.5 notes'), [['v3'], ['notes']]);
});

test('a token is NFC while the span is the span of the title as written', () => {
  const cut = tokenizeTitle('e\u0301cole 大小');
  assert.equal(cut.runs[0][0].text, '\u00e9cole');
  assert.equal(cut.runs[0][0].start, 0);
  assert.equal(cut.runs[0][0].end, 6, 'the six code units of the decomposed spelling');
});

test('the effective token count L is the length of all the runs together, and a title with no token has none', () => {
  assert.equal(tokenizeTitle('读日志，调用工具').length, 5);
  assert.equal(tokenizeTitle('与 2026 的').length, 0);
  assert.equal(tokenizeTitle('').length, 0);
  assert.deepEqual(tokenizeTitle('   ').runs, []);
  assert.deepEqual(tokenizeTitle('，。').segments, []);
});

// ── Names ──────────────────────────────────────────────────────────────────────

const page = (...titles) => titles.map((title, position) => topic(position, title));
const cluster = (label, ...members) => ({ label, members });
const namesOf = (titles, clusters) => candidatesOf(page(...titles), clusters).map(({ name }) => name);

test('a name is the title\'s own writing of the label, its white space as one space', () => {
  assert.deepEqual(namesOf(['Fold  Tree layout', 'selection Fold Tree'], [cluster('fold tree', 0, 1)]), ['Fold Tree']);
  assert.deepEqual(namesOf(['読 日志', '读　日志'], [cluster('读 日志', 0, 1)]), ['读 日志'], 'the second title wrote the white space as one ideographic space, the first as the one the label has');
});

test('a label the titles write in its own case is named by that writing, whichever title wrote another case first', () => {
  assert.deepEqual(namesOf(['Fold Tree layout', 'fold tree selection'], [cluster('fold tree', 0, 1)]), ['fold tree']);
});

test('a label no title writes in its own case is named by the first writing in any case, in title order', () => {
  assert.deepEqual(namesOf(['x FOLD Tree', 'Fold TREE y'], [cluster('fold tree', 0, 1)]), ['FOLD Tree']);
  assert.deepEqual(namesOf(['x Fold', 'Fold TREE y', 'FOLD tree'], [cluster('fold tree', 0, 1, 2)]), ['Fold TREE']);
});

test('a name is NFC while the title keeps the form it was written in', () => {
  const [name] = namesOf(['e\u0301cole a', 'e\u0301cole b'], [cluster('\u00e9cole', 0, 1)]);
  assert.equal(name, '\u00e9cole');
});

test('a label the titles do not write is no name, and the cluster is dropped', () => {
  assert.deepEqual(candidatesOf(page('alpha beta', 'alpha beta'), [cluster('gamma', 0, 1)]), []);
});

test('a label across a break of the title is no name: punctuation, a stop character and a number each end the run', () => {
  for (const between of [', ', ' 与 ', ' 2026 ', '+']) {
    assert.deepEqual(candidatesOf(page(`alpha${between}beta`, `alpha${between}beta`), [cluster('alpha beta', 0, 1)]), [], JSON.stringify(between));
  }
  assert.deepEqual(namesOf(['alpha, beta', 'alpha beta'], [cluster('alpha beta', 0, 1)]), ['alpha beta'], 'a later title that writes the words in a row names it');
});

test('a name whose writing does not cut again into just its words is no name', () => {
  // The byte order mark trails the token and `tidy` strips it, so the writing of the label recuts as `alpha`, not `alpha\uFEFF`.
  const titles = ['alpha\uFEFF beta', 'alpha\uFEFF beta'];
  assert.deepEqual(candidatesOf(page(...titles), [cluster('alpha\uFEFF', 0, 1)]), []);
  assert.deepEqual(namesOf(titles, [cluster('alpha\uFEFF', 0, 1), cluster('beta', 0, 1)]), ['beta']);
});

test('a label of another case than the title is named by the title, and the q follows the name in any case', () => {
  const [found] = candidatesOf(page('fold tree x', 'fold tree'), [cluster('Fold Tree', 0, 1)]);
  assert.equal(found.name, 'fold tree');
  assert.deepEqual(found.q, [[2, 3], [1, 1]]);
});

// ── q ──────────────────────────────────────────────────────────────────────────

test('q is the words of the name over the tokens of the title, in lowest terms, when a run holds them in a row', () => {
  const titles = [
    'fold tree', // 2 of 2
    'fold tree page layout', // 2 of 4
    'a b fold tree 2026 c d e', // 2 of 7; the number ends the run but its tokens still count
    'FOLD Tree selection', // 2 of 3, the case folded
    'fold page tree', // not in a row
    'fold 与 tree', // across a break
    '与', // no token
  ];
  const [candidate] = candidatesOf(page(...titles), [cluster('fold tree', 0, 1, 2, 3, 4, 5, 6)]);
  assert.equal(candidate.name, 'fold tree');
  assert.deepEqual(candidate.members, [0, 1, 2, 3, 4, 5, 6]);
  assert.deepEqual(candidate.q, [[1, 1], [1, 2], [2, 7], [2, 3], [0, 1], [0, 1], [0, 1]]);
});

test('q reaches its lowest terms for a name of several words', () => {
  const [candidate] = candidatesOf(page('a b c d e f', 'a b c'), [cluster('a b c', 0, 1)]);
  assert.deepEqual(candidate.q, [[1, 2], [1, 1]]);
});

test('the members of a candidate are the storage positions in order, whatever order the cluster and the page give them', () => {
  const topics = [topic(40, 'x fold tree'), topic(7, 'fold tree'), topic(19, 'fold tree y')];
  const [candidate] = candidatesOf(topics, [cluster('fold tree', 2, 0, 1)]);
  // The clusters index the page in the order of its positions: 7, 19, 40.
  assert.deepEqual(candidate.members, [7, 19, 40]);
  assert.deepEqual(candidate.q, [[1, 1], [2, 3], [2, 3]]);
});

// ── Cuts ───────────────────────────────────────────────────────────────────────

const candidate = (name, members, q = members.map(() => [1, 1])) => ({ name, members, q });
const hub = (name, partner, hubQ, partnerQ) => ({ name, members: [0, partner], q: [hubQ, partnerQ] });
const tops = cuts => cuts.map(cut => cut.map(({ name, members }) => `${name}:${members}`));

test('a candidate of fewer than two members, and one that holds the whole page, is no group: nothing to group is the one empty cut', () => {
  assert.deepEqual(cutsOf([], 4), [[]]);
  assert.deepEqual(cutsOf([candidate('a', [1])], 4), [[]]);
  assert.deepEqual(cutsOf([candidate('a', [0, 1, 2, 3])], 4), [[]]);
});

test('a cut is never padded: one candidate gives one cut, however many orders there are', () => {
  assert.deepEqual(cutsOf([candidate('a', [1, 2])], 5), [[candidate('a', [1, 2])]]);
});

test('the same candidate twice is one candidate', () => {
  assert.deepEqual(cutsOf([candidate('a', [1, 2]), candidate('a', [1, 2])], 5), [[candidate('a', [1, 2])]]);
});

test('a candidate is clipped to the members no earlier one holds, each member keeping its own q', () => {
  const first = candidate('aa', [1, 2, 3], [[1, 2], [1, 3], [2, 3]]);
  const second = candidate('bb', [3, 4, 5], [[3, 4], [1, 5], [2, 7]]);
  const [cut] = cutsOf([first, second], 8);
  assert.deepEqual(cut, [first, { name: 'bb', members: [4, 5], q: [[1, 5], [2, 7]] }]);
});

test('a candidate clipped to fewer than two members is skipped, and so is one the page holds whole', () => {
  const [cut] = cutsOf([candidate('aa', [1, 2, 3]), candidate('bb', [3, 4]), candidate('cc', [1, 2, 3, 4, 5])], 5);
  assert.deepEqual(tops([cut]), [['aa:1,2,3']]);
});

test('two cuts whose member pairs overlap by nine tenths of their union are one cut: nine tenths drops, less keeps', () => {
  // The 20-member candidate holds 190 pairs, the 19-member one 171 of them: 171 over 190 is nine tenths.
  const wide = candidate('Wide', Array.from({ length: 20 }, (_, i) => i));
  const almost = candidate('Almost', Array.from({ length: 19 }, (_, i) => i));
  const less = candidate('Less', Array.from({ length: 18 }, (_, i) => i));
  assert.deepEqual(tops(cutsOf([wide, almost], 22)).map(cut => cut.length), [1], 'the second cut is dropped');
  assert.deepEqual(tops(cutsOf([wide, less], 22)).map(([group]) => group.split(':')[0]), ['Wide', 'Less'], 'the second cut stays');
});

test('a cut the page already has, in whatever order its groups were taken, is not kept again', () => {
  const [cut, ...rest] = cutsOf([candidate('aa', [1, 2]), candidate('bb', [3, 4])], 6);
  assert.deepEqual(tops([cut]).flat().sort(), ['aa:1,2', 'bb:3,4']);
  assert.deepEqual(rest, []);
});

test('there are at most TOPIC_CUTS cuts, the first that the orders find', () => {
  const pool = [hub('b', 1, [0, 1], [1, 3]), hub('d', 2, [1, 2], [1, 1]), hub('日志', 3, [2, 3], [0, 1]), hub('ab', 4, [0, 1], [0, 1]), hub('cc', 5, [1, 2], [1, 1])];
  assert.equal(cutsOf(pool, 8).length, TOPIC_CUTS);
});

// Candidates that share one member, the hub, give one group to a cut: the first of the order takes the hub and every other is left with
// one member. A cut is then the top of an order, and the cuts are the tops in the order of the orders.

test('the best sum of q per cost leads, then the dearest name, then the first name in bytes', () => {
  // `d` leads per cost, `cc` tying it on sum at a dearer name. `日志` is the dearest name and `ab` the first in bytes: the orders that sort by them lead with them.
  const pool = [hub('b', 1, [0, 1], [1, 3]), hub('d', 2, [1, 2], [1, 1]), hub('日志', 3, [2, 3], [0, 1]), hub('ab', 4, [0, 1], [0, 1]), hub('cc', 5, [1, 2], [1, 1])];
  assert.deepEqual(tops(cutsOf(pool, 8)), [['d:0,2'], ['日志:0,3'], ['ab:0,4']]);
});

test('a large candidate leads before a small one, and a small one before a name does', () => {
  // Per sum `h` leads and takes `f` down to two members; the order of large members leads with `f`, the order of small ones with `b`.
  const pool = [candidate('f', [0, 1, 2, 4], [[2, 3], [1, 2], [1, 3], [2, 3]]), candidate('h', [1, 3, 4], [[2, 3], [2, 3], [1, 1]]), candidate('b', [3, 4], [[1, 2], [2, 3]])];
  assert.deepEqual(tops(cutsOf(pool, 8)), [['h:1,3,4', 'f:0,2'], ['f:0,1,2,4'], ['b:3,4', 'f:0,1,2']]);
});

test('among small candidates the mean of q leads, and a member in common is taken by the first', () => {
  const pool = [candidate('g', [2, 3, 4, 5], [[1, 1], [1, 2], [1, 1], [1, 2]]), candidate('h', [1, 3], [[2, 3], [2, 3]]), candidate('f', [2, 4], [[1, 1], [2, 3]])];
  assert.deepEqual(tops(cutsOf(pool, 8)), [['g:2,3,4,5'], ['f:2,4', 'g:3,5'], ['f:2,4', 'h:1,3']]);
});

test('candidates the orders cannot tell apart are told by the bytes of their signature, the lower first', () => {
  const pool = [hub('aa', 2, [1, 1], [1, 1]), hub('aa', 1, [1, 1], [1, 1])];
  assert.deepEqual(tops(cutsOf(pool, 8)), [['aa:0,1'], ['aa:0,2']]);
});

// Pools and the cuts they must give. The first five are made by hand, the others found by search among small pools for ones whose cuts a dropped
// or reversed key of an order changes. A `hub` pool shares one member and cannot tell the size keys apart; a `candidate` pool can.
const ORDER_POOLS = [
  ['per cost, not per sum: the cheap name with less q leads the dear one with more', [hub('bbbbbbbb', 1, [1, 1], [1, 1]), hub('a', 2, [1, 2], [1, 2])], [['a:0,2'],['bbbbbbbb:0,1']]],
  ['a tie of value goes to the greater sum', [hub('a', 1, [1, 2], [1, 2]), hub('dddd', 2, [1, 1], [1, 1])], [['dddd:0,2'],['a:0,1']]],
  ['with no q to share, the cheaper name leads', [hub('aaaa', 1, [0, 1], [0, 1]), hub('b', 2, [0, 1], [0, 1])], [['b:0,2'],['aaaa:0,1']]],
  ['the cost counts the slash of the line: here the dearer name has the better q per cost only with it', [hub('a', 1, [1, 2], [1, 2]), hub('bbb', 2, [4, 5], [1, 1])], [['bbb:0,2'],['a:0,1']]],
  ['the cost is of the line of the name alone, no path before it: here the dearer name has the worse q per cost only without a path', [hub('a', 1, [1, 2], [1, 2]), hub('bbbbb', 2, [1, 1], [1, 1])], [['a:0,1'],['bbbbb:0,2']]],
  ['searched pool 1', [hub('a', 1, [1, 2], [1, 2]), hub('読', 2, [2, 3], [1, 1]), hub('ff', 3, [1, 1], [0, 1]), hub('g', 4, [0, 1], [0, 1])], [['読:0,2'],['a:0,1'],['ff:0,3']]],
  ['searched pool 2', [candidate('e', [3, 4, 5], [[0, 1], [3, 4], [1, 2]]), candidate('cc', [1, 2, 4], [[2, 3], [1, 3], [1, 2]]), candidate('e', [0, 2], [[0, 1], [1, 1]]), candidate('e', [1, 3], [[0, 1], [2, 3]])], [['e:3,4,5','cc:1,2'],['cc:1,2,4','e:3,5'],['e:0,2','e:1,3','e:4,5']]],
  ['searched pool 3', [candidate('e', [0, 2, 5], [[1, 2], [3, 4], [2, 3]]), candidate('a', [2, 5], [[1, 2], [1, 1]]), candidate('a', [0, 2, 3, 4], [[0, 1], [1, 2], [1, 1], [1, 1]]), candidate('cc', [1, 4], [[1, 2], [1, 1]])], [['a:0,2,3,4'],['a:2,5','cc:1,4','a:0,3'],['a:2,5','a:0,3,4']]],
  ['searched pool 4', [candidate('ddd', [0, 1, 5], [[0, 1], [1, 2], [1, 3]]), candidate('日志', [2, 3, 5], [[2, 3], [1, 1], [1, 2]]), candidate('zz', [0, 1, 5], [[0, 1], [0, 1], [1, 3]]), candidate('b', [2, 3, 4, 5], [[1, 2], [1, 2], [1, 1], [3, 4]])], [['b:2,3,4,5','ddd:0,1'],['日志:2,3,5','ddd:0,1'],['ddd:0,1,5','日志:2,3']]],
  ['searched pool 5', [candidate('a', [0, 1, 3, 4], [[3, 4], [1, 1], [1, 2], [0, 1]]), candidate('日志', [1, 2, 3], [[1, 2], [1, 1], [3, 4]]), candidate('ff', [0, 5], [[1, 2], [2, 3]])], [['a:0,1,3,4'],['日志:1,2,3','a:0,4'],['日志:1,2,3','ff:0,5']]],
  ['searched pool 6', [hub('a', 1, [1, 1], [1, 2]), hub('e', 2, [3, 4], [1, 3]), hub('a', 3, [1, 2], [1, 3])], [['a:0,1'],['e:0,2'],['a:0,3']]],
  ['searched pool 7', [candidate('g', [0, 5], [[1, 3], [3, 4]]), candidate('b', [1, 2, 3], [[3, 4], [3, 4], [0, 1]]), candidate('ff', [3, 5], [[2, 3], [1, 3]]), candidate('g', [1, 4], [[1, 2], [1, 2]])], [['b:1,2,3','g:0,5'],['g:0,5','g:1,4','b:2,3'],['ff:3,5','b:1,2']]],
  ['searched pool 8', [candidate('zz', [0, 1, 4, 5], [[1, 3], [0, 1], [1, 1], [3, 4]]), candidate('ff', [2, 3, 4, 5], [[1, 3], [1, 1], [0, 1], [1, 2]]), candidate('e', [0, 4, 5], [[0, 1], [2, 3], [3, 4]]), candidate('a', [0, 1, 3], [[1, 1], [0, 1], [2, 3]])], [['a:0,1,3','zz:4,5'],['zz:0,1,4,5','ff:2,3'],['ff:2,3,4,5','a:0,1']]],
  ['searched pool 9', [candidate('e', [2, 4, 5], [[0, 1], [1, 1], [0, 1]]), candidate('b', [3, 5], [[1, 1], [0, 1]]), candidate('e', [0, 1, 3, 4], [[1, 2], [1, 2], [0, 1], [1, 1]]), candidate('a', [0, 1, 2, 4], [[0, 1], [0, 1], [1, 1], [0, 1]])], [['e:0,1,3,4','e:2,5'],['b:3,5','e:2,4','e:0,1'],['a:0,1,2,4','b:3,5']]],
  ['searched pool 10', [candidate('a', [1, 2, 4], [[1, 1], [0, 1], [1, 2]]), candidate('dd', [1, 2, 3], [[1, 1], [1, 2], [1, 2]]), candidate('e', [0, 1], [[1, 1], [0, 1]]), candidate('e', [2, 3, 5], [[0, 1], [0, 1], [0, 1]]), candidate('a', [1, 2, 4], [[1, 2], [1, 1], [0, 1]])], [['dd:1,2,3'],['e:0,1','dd:2,3'],['a:1,2,4','e:3,5']]],
  ['searched pool 11', [candidate('zzzz', [0, 2, 3, 4], [[1, 2], [1, 2], [1, 3], [1, 1]]), candidate('yyyy', [1, 2, 3, 5], [[1, 3], [1, 2], [1, 3], [1, 1]]), candidate('zzzz', [1, 2, 4], [[1, 3], [1, 2], [1, 3]]), candidate('b', [1, 2, 3, 4], [[1, 2], [1, 3], [1, 1], [1, 1]]), candidate('zzzz', [0, 1, 4], [[1, 3], [1, 2], [1, 1]])], [['b:1,2,3,4'],['zzzz:0,1,4','b:2,3'],['yyyy:1,2,3,5','zzzz:0,4']]],
];

test('the pools of the table cut as the table says, each telling a key of the orders apart', () => {
  for (const [title, pool, expected] of ORDER_POOLS) assert.deepEqual(tops(cutsOf(pool, 8)), expected, title);
});

test('two candidates of one name and members that differ in q are two candidates, the greater q chosen', () => {
  const low = candidate('aa', [1, 2], [[1, 3], [1, 3]]);
  const high = candidate('aa', [1, 2], [[2, 3], [2, 3]]);
  assert.deepEqual(cutsOf([high, low], 5), [[high]]);
  assert.deepEqual(cutsOf([low, high], 5), [[high]]);
});

test('a candidate with no member is no group and no trouble to the pool', () => {
  assert.deepEqual(cutsOf([candidate('a', [], []), candidate('b', [1, 2])], 5), [[candidate('b', [1, 2])]]);
});

test('the hash orders come after the named ones, the first of salt `sha256:i` and the signature, and there are sixteen', () => {
  // The three candidates tie on name and cost and differ in their sums, so every named order leads with the first, which holds the most.
  const pool = [hub('aa', 1, [1, 1], [1, 1]), hub('aa', 2, [2, 5], [0, 1]), hub('aa', 3, [0, 1], [0, 1])];
  const signature = ({ name, members, q }) => JSON.stringify([name, members, q.map(([numerator, denominator]) => `${numerator}/${denominator}`)]);
  const lead = salt => pool.map(group => [createHash('sha256').update(`sha256:${salt}\n${signature(group)}`).digest('hex'), group])
    .sort(([a], [b]) => (a < b ? -1 : 1))[0][1];
  const leads = Array.from({ length: 16 }, (_, salt) => lead(salt).members[1]);
  assert.deepEqual(leads, [1, 3, 3, 3, 1, 1, 3, 3, 3, 3, 1, 1, 3, 3, 1, 2], 'the sixteenth hash order brings the third cut');
  assert.deepEqual(tops(cutsOf(pool, 8)), [['aa:0,1'], ['aa:0,3'], ['aa:0,2']]);
});

// ── From titles ────────────────────────────────────────────────────────────────

const TITLES = [
  '读 日志 调用 工具', '读 日志 写 文件', '调用 工具 校验 参数', '别的 事', '读 日志 校验 参数',
  '交接 关键词 加载 页', '交接 关键词 校验', '加载 页 目录', '加载 页 笔记', '目录 文件夹 选页', '选页 容量 预算', '文件夹 选页 切法',
  'Fold Tree layout', 'fold tree selection', 'load page keywords', 'history grep topic', 'history grep literal',
];
// Storage positions that skip, the page's topics being some of a table's.
const PAGE = TITLES.map((title, i) => topic(3 * i + 2, title));
const positions = new Set(PAGE.map(({ position }) => position));
const gcd = (a, b) => (b ? gcd(b, a % b) : a);

test('the cuts of a page are disjoint groups of two members or more, never the whole page, of its storage positions', () => {
  const cuts = groupTopics(PAGE);
  assert.ok(cuts.length >= 2 && cuts.length <= TOPIC_CUTS, 'the page has more than one cut, and no more than TOPIC_CUTS');
  for (const cut of cuts) {
    const seen = new Set();
    for (const group of cut) {
      assert.deepEqual(Object.keys(group), ['name', 'members', 'q']);
      assert.ok(group.members.length >= 2 && group.members.length < PAGE.length);
      assert.deepEqual(group.members, [...group.members].sort((a, b) => a - b));
      for (const position of group.members) {
        assert.ok(positions.has(position), `${position} is a position of the page`);
        assert.ok(!seen.has(position), `${position} is in one group of the cut`);
        seen.add(position);
      }
      assert.equal(group.q.length, group.members.length);
      for (const [numerator, denominator] of group.q) {
        assert.ok(Number.isInteger(numerator) && Number.isInteger(denominator) && numerator >= 0 && numerator <= denominator && denominator > 0);
        assert.equal(gcd(numerator, denominator), numerator === 0 ? denominator : 1, 'lowest terms');
        if (numerator === 0) assert.equal(denominator, 1);
      }
    }
  }
  assert.equal(new Set(cuts.map(cut => JSON.stringify(cut))).size, cuts.length, 'no two cuts are the same');
});

test('the groups are the names the titles write, over the members that hold them', () => {
  const cuts = groupTopics(PAGE);
  const found = new Map(cuts.flat().map(group => [group.name, group]));
  const title = position => PAGE.find(item => item.position === position).title;
  for (const [name, group] of found) {
    assert.ok(group.members.some(position => title(position).includes(name)), `a member writes ${name}`);
  }
  assert.deepEqual(found.get('fold tree').members.map(title), ['Fold Tree layout', 'fold tree selection']);
  assert.deepEqual(found.get('fold tree').q, [[2, 3], [2, 3]]);
});

test('the page may come in any order and the positions are its identity', () => {
  const shuffled = [...PAGE].reverse();
  assert.deepEqual(groupTopics(shuffled), groupTopics(PAGE));
  assert.deepEqual(PAGE, TITLES.map((title, i) => topic(3 * i + 2, title)), 'the page given is left as it was');
});

test('a page of fewer than two topics, and one with nothing to group, is the one empty cut', () => {
  assert.deepEqual(groupTopics([]), [[]]);
  assert.deepEqual(groupTopics([topic(4, '读 日志')]), [[]]);
  assert.deepEqual(groupTopics([topic(4, 'alpha beta'), topic(9, 'gamma delta'), topic(11, 'epsilon zeta')]), [[]]);
  assert.deepEqual(groupTopics([topic(4, '读 日志'), topic(9, '读 日志')]), [[]], 'two titles of the same words are all there is of the page');
});

test('a title with no token in it is a topic of the page like another', () => {
  // Between the topics of the page, so that a title dropped from what Lingo reads would shift the indexes of the titles after it.
  assert.deepEqual(groupTopics([...PAGE, topic(3, '与'), topic(10, '2026')]).map(cut => cut.map(({ name }) => name)),
    groupTopics(PAGE).map(cut => cut.map(({ name }) => name)));
});

test('the runs of a title are sentences to Lingo: a phrase does not run across a break of the title', () => {
  const titles = ['alpha beta, gamma delta', 'alpha beta, gamma epsilon', 'zeta alpha beta, gamma delta', 'eta, gamma delta'];
  const names = groupTopics(page(...titles)).flat().map(({ name }) => name).sort();
  assert.deepEqual(names, ['alpha beta', 'gamma delta']);
});

test('the same input gives the same bytes, and so again after other inputs were grouped between', () => {
  const first = JSON.stringify(groupTopics(PAGE));
  assert.equal(JSON.stringify(groupTopics(PAGE)), first);
  groupTopics(page('alpha beta', 'beta alpha', 'alpha beta gamma', 'beta gamma'));
  groupTopics([...PAGE].reverse().slice(3));
  assert.equal(JSON.stringify(groupTopics(PAGE)), first);
});

// ── The compiled Lingo ─────────────────────────────────────────────────────────

const SAMPLES = JSON.parse(readFileSync(new URL('../vendor/lingo/samples.json', import.meta.url), 'utf8'));

test('Lingo gives the stored labels and members for the fixed samples', () => {
  assert.ok(SAMPLES.length > 0 && SAMPLES.some(({ expected }) => expected.length > 0), 'the samples hold clusters to compare');
  for (const { name, documents, expected } of SAMPLES) assert.deepEqual(lingoClusters(documents), expected, name);
});

const REPO = pathToFileURL(fileURLToPath(new URL('..', import.meta.url))).href;

function child(files, args = []) {
  const dir = mkdtempSync(join(tmpdir(), 'sw-grouping-'));
  try {
    for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
    const result = spawnSync(process.execPath, [...args.map(name => name.replace('{dir}', pathToFileURL(dir).href)), join(dir, 'main.mjs')], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('importing the module starts no engine, and the first call that needs one starts the only one', () => {
  // A loader hook stands a counting stub in place of the artifact, so the count is of the engines the module itself starts.
  const counts = child({
    'hooks.mjs': `export async function load(url, context, next) {
      if (url.endsWith('/lib/vendor/lingo.cjs')) return { format: 'module', shortCircuit: true, source: 'globalThis.engines = 0; export default { create() { globalThis.engines++; return { cluster: () => [] }; } };' };
      return next(url, context);
    }`,
    'register.mjs': `import { register } from 'node:module'; register('./hooks.mjs', import.meta.url);`,
    'main.mjs': `const { tokenizeTitle, groupTopics, lingoClusters } = await import(${JSON.stringify(`${REPO}lib/topic-grouping.js`)});
      const counts = [globalThis.engines];
      tokenizeTitle('读 日志'); groupTopics([]); groupTopics([{ position: 1, title: 'a' }]);
      counts.push(globalThis.engines);
      groupTopics([{ position: 1, title: 'a b' }, { position: 2, title: 'a b c' }]);
      counts.push(globalThis.engines);
      groupTopics([{ position: 1, title: 'a b' }, { position: 2, title: 'a b c' }, { position: 3, title: 'b' }]); lingoClusters(['a']);
      counts.push(globalThis.engines);
      console.log(JSON.stringify(counts));`,
  }, ['--import', '{dir}/register.mjs']);
  assert.deepEqual(counts, [0, 0, 1, 1]);
});

test('the first call of a new process gives the bytes a warm one does', () => {
  const warm = JSON.stringify(groupTopics(PAGE));
  groupTopics(page('alpha beta', 'alpha beta gamma'));
  const fresh = child({
    'main.mjs': `const { groupTopics } = await import(${JSON.stringify(`${REPO}lib/topic-grouping.js`)});
      console.log(JSON.stringify(JSON.stringify(groupTopics(${JSON.stringify(PAGE)}))));`,
  });
  assert.equal(fresh, warm);
});
