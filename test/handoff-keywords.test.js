// test/handoff-keywords.test.js — the keywords of a handoff as pure data: what a submission is taken to say (`receiveKeywords`), how the table
// grows by it once the literals have a verdict (`settleKeywords`) and the stored shape. The proof of a literal, which reads the lineage, is
// `test/session-watcher.handoff-keywords.test.js`'s, through `prepareHandoff`.
import test from 'node:test';
import assert from 'node:assert/strict';
import { HISTORY_ROW_TOKENS } from '../lib/constants.js';
import {
  KEYWORD_REASONS, KEYWORDS_WORDS, keywordTopicKey, readKeywords, receiveKeywords, settleKeywords, writeKeywords,
} from '../lib/handoff-keywords.js';
import { unknownPrepareParameters } from '../lib/handoff.js';

const accept = () => null;
const settled = (base, keywords, reasonOf = accept) => settleKeywords(base, receiveKeywords(keywords, base), reasonOf);
const table = (...entries) => entries.map(([topic, ...literals]) => ({ topic, literals }));

test('a topic is the same topic by its trimmed, ASCII-folded text with runs of white space as one, and nothing else folds', () => {
  assert.equal(keywordTopicKey('  Budget \t BASELINE\n'), 'budget baseline');
  assert.equal(keywordTopicKey('预算  基线'), '预算 基线');
  assert.notEqual(keywordTopicKey('Äpfel'), keywordTopicKey('äpfel'), 'only A–Z fold');
  assert.equal(keywordTopicKey(''), '');
});

test('the table keeps what it inherited first and the additions after, a topic that folds to a kept one joins it in place under the text first stored, and a literal repeats under another topic', () => {
  const base = table(['Budget baseline', '9417.58'], ['dropped idea', 'plan-B']);
  const { table: grown, added, rejected } = settled(base, [
    { topic: '  budget   BASELINE ', literals: ['2.36', '9417.58', '9417.58', '2.36'] },
    { topic: 'new thing', literals: ['9417.58', 'zeta'] },
    { topic: 'NEW  thing', literals: ['ZETA', 'omega'] },
  ]);
  assert.deepEqual(grown, table(['Budget baseline', '9417.58', '2.36'], ['dropped idea', 'plan-B'], ['new thing', '9417.58', 'zeta', 'omega']));
  assert.equal(added, 4, 'the literals really added: 2.36, the 9417.58 of the new topic, zeta and omega');
  assert.deepEqual(rejected, []);
});

test('a literal is the same literal by its ASCII fold: the repeat of one the topic holds, carried or sent twice, is dropped without a word and counts for nothing', () => {
  const base = table(['figures', 'Alpha']);
  const received = receiveKeywords([{ topic: 'figures', literals: ['ALPHA', 'beta', 'BETA'] }], base);
  assert.deepEqual(received.pending, ['beta'], 'only what is new to the topic needs a verdict');
  const result = settleKeywords(base, received, accept);
  assert.deepEqual(result.table, table(['figures', 'Alpha', 'beta']));
  assert.equal(result.added, 1);
  assert.deepEqual(result.rejected, []);
});

test('a submission that names nothing changes nothing: no keywords, an empty array and a topic with an empty literals array', () => {
  const base = table(['figures', 'Alpha']);
  for (const keywords of [undefined, [], [{ topic: 'figures', literals: [] }], [{ topic: 'a topic nobody holds', literals: [] }]]) {
    const received = receiveKeywords(keywords, base);
    assert.deepEqual(received.pending, [], JSON.stringify(keywords));
    assert.deepEqual(settleKeywords(base, received, accept), { table: base, added: 0, rejected: [] }, JSON.stringify(keywords));
  }
});

test('keywords that are no array are refused as a whole by one entry without a topic, and the table stays: null is a value that is no array, only the absence of keywords says nothing', () => {
  const base = table(['figures', 'Alpha']);
  for (const keywords of ['figures', 7, true, null, { topic: 'figures', literals: ['x'] }]) {
    assert.deepEqual(settled(base, keywords), { table: base, added: 0, rejected: [{ reason: KEYWORD_REASONS.notArray }] }, JSON.stringify(keywords));
  }
});

test('a literal sent twice to one topic in one submission is judged once, whatever the verdict, and a copy under another topic is judged again', () => {
  const refuse = () => KEYWORD_REASONS.notFound;
  const missing = settled([], [{ topic: 'lost', literals: ['missing', 'MISSING', 'Missing'] }], refuse);
  assert.deepEqual(missing.rejected, [
    { topic: 'lost', literal: 'missing', reason: KEYWORD_REASONS.notFound },
    { topic: 'lost', reason: KEYWORD_REASONS.topicNotStored },
  ], 'the repeats are dropped without a word, so the first spelling is refused once');
  const across = settled([], [{ topic: 'Lost', literals: ['missing'] }, { topic: ' lost ', literals: ['MISSING'] }], refuse);
  assert.deepEqual(across.rejected, [
    { topic: 'Lost', literal: 'missing', reason: KEYWORD_REASONS.notFound },
    { topic: 'Lost', reason: KEYWORD_REASONS.topicNotStored },
  ], 'one topic in two items is one topic, and its repeat of a refused literal says nothing, neither of the literal nor of a topic it was the only word of');
  const twoTopics = settled([], [{ topic: 'a', literals: ['missing'] }, { topic: 'b', literals: ['MISSING'] }], refuse);
  assert.deepEqual(twoTopics.rejected, [
    { topic: 'a', literal: 'missing', reason: KEYWORD_REASONS.notFound }, { topic: 'a', reason: KEYWORD_REASONS.topicNotStored },
    { topic: 'b', literal: 'MISSING', reason: KEYWORD_REASONS.notFound }, { topic: 'b', reason: KEYWORD_REASONS.topicNotStored },
  ], 'the same literal under different topics is each topic\'s own');
  const shapes = settled([], [{ topic: 'checks', literals: ['', '', 'two\nlines', 'TWO\nLINES', 'ok', 'OK'] }]);
  assert.deepEqual(shapes.rejected, [
    { topic: 'checks', literal: '', reason: KEYWORD_REASONS.blank },
    { topic: 'checks', literal: 'two\nlines', reason: KEYWORD_REASONS.lineBreak },
  ], 'a literal refused by its shape is refused once too');
  assert.deepEqual(shapes.table, table(['checks', 'ok']));
  assert.deepEqual(receiveKeywords([{ topic: 'checks', literals: ['ok', 'OK'] }, { topic: ' CHECKS', literals: ['Ok', 'other'] }], []).pending, ['ok', 'other']);
});

test('an item that is no object, or whose topic is no string, or whose literals are neither an array nor a string is refused alone and the rest is taken', () => {
  const batch = [
    'a bare string', null, 7, ['topic', ['x']],
    { literals: ['no topic'] },
    { topic: 42, literals: ['topic is a number'] },
    { topic: 'no literals' },
    { topic: 'null literals', literals: null },
    { topic: 'object literals', literals: { a: 1 } },
    { topic: 'good', literals: ['kept'] },
  ];
  const result = settled([], batch);
  assert.deepEqual(result.table, table(['good', 'kept']));
  assert.equal(result.added, 1);
  assert.deepEqual(result.rejected, [
    { reason: KEYWORD_REASONS.shape }, { reason: KEYWORD_REASONS.shape }, { reason: KEYWORD_REASONS.shape }, { reason: KEYWORD_REASONS.shape },
    { reason: KEYWORD_REASONS.shape }, { reason: KEYWORD_REASONS.shape },
    { topic: 'no literals', reason: KEYWORD_REASONS.shape },
    { topic: 'null literals', reason: KEYWORD_REASONS.shape },
    { topic: 'object literals', reason: KEYWORD_REASONS.shape },
  ]);
});

test('literals that are a string are one literal, an item of them that is no string is refused alone, and an empty or over-long topic is taken as it is', () => {
  const long = 'a topic '.repeat(500);
  const result = settled([], [
    { topic: 'as a string', literals: 'single' },
    { topic: '', literals: ['for the empty topic'] },
    { topic: long, literals: ['for the long topic'] },
    { topic: 'mixed', literals: ['fine', 5, null, { a: 1 }, 'also fine'] },
  ]);
  assert.deepEqual(result.table, table(['as a string', 'single'], ['', 'for the empty topic'], [long, 'for the long topic'], ['mixed', 'fine', 'also fine']));
  assert.equal(result.added, 5);
  assert.deepEqual(result.rejected, [
    { topic: 'mixed', literal: 5, reason: KEYWORD_REASONS.shape },
    { topic: 'mixed', literal: null, reason: KEYWORD_REASONS.shape },
    { topic: 'mixed', literal: { a: 1 }, reason: KEYWORD_REASONS.shape },
  ]);
});

test('a literal that is no string is refused alone with the value as it was sent, the number 2.36 beside the string \'2.36\' and null among them, and the topic and the strings are taken', () => {
  const result = settled([], [{ topic: 'figures', literals: [2.36, '2.36', null, true, ['2.36']] }]);
  assert.deepEqual(result.table, table(['figures', '2.36']));
  assert.equal(result.added, 1);
  assert.deepEqual(result.rejected, [
    { topic: 'figures', literal: 2.36, reason: KEYWORD_REASONS.shape },
    { topic: 'figures', literal: null, reason: KEYWORD_REASONS.shape },
    { topic: 'figures', literal: true, reason: KEYWORD_REASONS.shape },
    { topic: 'figures', literal: ['2.36'], reason: KEYWORD_REASONS.shape },
  ]);
  assert.deepEqual(receiveKeywords([{ topic: 'figures', literals: [2.36, '2.36'] }], []).pending, ['2.36'], 'the string alone needs a verdict');
});

test('a literal that is blank, holds a line break or is longer than one row is refused with its own sentence, the literal beside it, and the rest of its topic is kept', () => {
  const overlong = 'x'.repeat(HISTORY_ROW_TOKENS * 40);
  const result = settled([], [{ topic: 'checks', literals: ['', '   ', 'two\nlines', 'cr\rhere', 'crlf\r\n', overlong, 'ok'] }]);
  assert.deepEqual(result.table, table(['checks', 'ok']));
  assert.deepEqual(result.rejected, [
    { topic: 'checks', literal: '', reason: KEYWORD_REASONS.blank },
    { topic: 'checks', literal: '   ', reason: KEYWORD_REASONS.blank },
    { topic: 'checks', literal: 'two\nlines', reason: KEYWORD_REASONS.lineBreak },
    { topic: 'checks', literal: 'cr\rhere', reason: KEYWORD_REASONS.lineBreak },
    { topic: 'checks', literal: 'crlf\r\n', reason: KEYWORD_REASONS.lineBreak },
    { topic: 'checks', literal: overlong, reason: KEYWORD_REASONS.tooLong },
  ]);
  assert.deepEqual(receiveKeywords([{ topic: 'checks', literals: ['', 'two\nlines', overlong, 'ok'] }], []).pending, ['ok'], 'a refused literal needs no verdict');
});

test('the verdict decides a literal: a reason refuses it with that reason, the topic keeps the others, and a literal under two topics is asked about once', () => {
  const received = receiveKeywords([{ topic: 'a', literals: ['proved', 'unproved'] }, { topic: 'b', literals: ['unproved', 'proved'] }], []);
  assert.deepEqual(received.pending, ['proved', 'unproved']);
  const result = settleKeywords([], received, literal => (literal === 'unproved' ? KEYWORD_REASONS.notFound : null));
  assert.deepEqual(result.table, table(['a', 'proved'], ['b', 'proved']));
  assert.equal(result.added, 2);
  assert.deepEqual(result.rejected, [
    { topic: 'a', literal: 'unproved', reason: KEYWORD_REASONS.notFound },
    { topic: 'b', literal: 'unproved', reason: KEYWORD_REASONS.notFound },
  ]);
});

test('a new topic enters the table with its first kept literal alone: one that kept none is refused as a topic, once, after the literals it lost', () => {
  const result = settled([], [
    { topic: 'lost', literals: ['nowhere', 'nowhere either'] },
    { topic: 'empty literal', literals: [''] },
    { topic: 'all of the wrong shape', literals: [1, 2] },
    { topic: 'half', literals: ['nowhere', 'somewhere'] },
  ], literal => (literal.startsWith('nowhere') ? KEYWORD_REASONS.tooCommon : null));
  assert.deepEqual(result.table, table(['half', 'somewhere']));
  assert.deepEqual(result.rejected, [
    { topic: 'lost', literal: 'nowhere', reason: KEYWORD_REASONS.tooCommon },
    { topic: 'lost', literal: 'nowhere either', reason: KEYWORD_REASONS.tooCommon },
    { topic: 'lost', reason: KEYWORD_REASONS.topicNotStored },
    { topic: 'empty literal', literal: '', reason: KEYWORD_REASONS.blank },
    { topic: 'empty literal', reason: KEYWORD_REASONS.topicNotStored },
    { topic: 'all of the wrong shape', literal: 1, reason: KEYWORD_REASONS.shape },
    { topic: 'all of the wrong shape', literal: 2, reason: KEYWORD_REASONS.shape },
    { topic: 'all of the wrong shape', reason: KEYWORD_REASONS.topicNotStored },
    { topic: 'half', literal: 'nowhere', reason: KEYWORD_REASONS.tooCommon },
  ]);
});

test('a topic is refused as a topic from the table the whole batch leaves, once: a later item of the same topic that keeps a literal stores it, however the first fared', () => {
  const verdict = literal => (literal.startsWith('nowhere') ? KEYWORD_REASONS.notFound : null);
  const later = settled([], [{ topic: 'split', literals: ['nowhere'] }, { topic: ' SPLIT ', literals: ['somewhere'] }], verdict);
  assert.deepEqual(later.table, table([' SPLIT ', 'somewhere']), 'the topic entered with its first kept literal, under the text of the item that kept it');
  assert.equal(later.added, 1);
  assert.deepEqual(later.rejected, [{ topic: 'split', literal: 'nowhere', reason: KEYWORD_REASONS.notFound }], 'no word of a topic that was stored');

  const never = settled([], [{ topic: 'lost', literals: ['nowhere'] }, { topic: 'LOST', literals: ['nowhere else'] }, { topic: 'other', literals: ['fine'] }], verdict);
  assert.deepEqual(never.table, table(['other', 'fine']));
  assert.deepEqual(never.rejected, [
    { topic: 'lost', literal: 'nowhere', reason: KEYWORD_REASONS.notFound },
    { topic: 'lost', reason: KEYWORD_REASONS.topicNotStored },
    { topic: 'LOST', literal: 'nowhere else', reason: KEYWORD_REASONS.notFound },
  ], 'two items of one topic that kept nothing refuse the topic once, after the literals of the first');
});

test('a topic the table already holds keeps being held when none of its new literals is kept, and its refusals are the literals alone', () => {
  const base = table(['held', 'one']);
  const result = settled(base, [{ topic: 'HELD', literals: ['nowhere'] }], () => KEYWORD_REASONS.notFound);
  assert.deepEqual(result.table, base);
  assert.deepEqual(result.rejected, [{ topic: 'HELD', literal: 'nowhere', reason: KEYWORD_REASONS.notFound }]);
});

test('a revision adds to the table the handoff already holds and never takes from it: the correction alone and the whole table sent again end as one table', () => {
  const stored = table(['inherited', 'old one'], ['mine', 'first']);
  const correction = [{ topic: 'mine', literals: ['second'] }, { topic: 'fresh', literals: ['third'] }];
  const full = [{ topic: 'inherited', literals: ['old one'] }, { topic: 'mine', literals: ['first', 'second'] }, { topic: 'fresh', literals: ['third'] }];
  const afterCorrection = settled(stored, correction);
  const afterFull = settled(stored, full);
  assert.deepEqual(afterCorrection.table, table(['inherited', 'old one'], ['mine', 'first', 'second'], ['fresh', 'third']));
  assert.deepEqual(afterFull.table, afterCorrection.table);
  assert.equal(afterFull.added, afterCorrection.added);
  const smaller = settled(afterCorrection.table, [{ topic: 'mine', literals: ['second'] }]);
  assert.deepEqual(smaller.table, afterCorrection.table, 'a smaller submission removes nothing');
  assert.equal(smaller.added, 0);
});

test('the table is stored as the JSON of its topics and literals, an empty one as nothing, and a stored value that is no table reads as an empty one', () => {
  const grown = table(['a', 'x', 'y'], ['b', 'z']);
  assert.equal(writeKeywords([]), null);
  assert.deepEqual(readKeywords(writeKeywords(grown)), grown);
  assert.equal(writeKeywords(grown), JSON.stringify(grown));
  for (const stored of [null, undefined, '', 'not json', '{}', '"x"', '[1]', '[{"topic":"a"}]', '[{"topic":1,"literals":["x"]}]']) {
    assert.deepEqual(readKeywords(stored), [], String(stored));
  }
  assert.deepEqual(readKeywords('[{"topic":"a","literals":["x",2]},{"topic":"b"}]'), table(['a', 'x']), 'what is no topic and literals is left out');
});

test('the words the hosts register are one text for the parameter, and prepare_handoff takes the name', () => {
  assert.equal(typeof KEYWORDS_WORDS.keywords, 'string');
  assert.ok(KEYWORDS_WORDS.keywords.length > 0);
  assert.equal(unknownPrepareParameters({ summary: 's', keywords: [] }), null);
  assert.deepEqual(unknownPrepareParameters({ keywords: [], other: 1 }), ['other']);
});

test('every sentence a refusal can carry is a sentence of its own', () => {
  const reasons = Object.values(KEYWORD_REASONS);
  assert.equal(new Set(reasons).size, reasons.length);
  assert.ok(reasons.every(reason => typeof reason === 'string' && reason.length > 0));
});
