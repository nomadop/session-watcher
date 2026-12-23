// test/handoff-keywords.test.js — the keywords of a handoff as pure data: what a submission is taken to say (`receiveKeywords`) and what it comes to once the literals have a verdict (`settleKeywords`). The verdict of a literal,
// which reads the segment, is `test/session-watcher.handoff-keywords.test.js`'s, through `prepareHandoff`.
import test from 'node:test';
import assert from 'node:assert/strict';
import { HISTORY_ROW_TOKENS } from '../lib/constants.js';
import {
  KEYWORD_REASONS, keywordTopicKey, overBudgetReason, receiveKeywords, settleKeywords,
} from '../lib/handoff-keywords.js';
import { KEYWORDS_WORDS } from '../lib/model-tool-words.js';
import { unknownPrepareParameters } from '../lib/handoff.js';

const accept = () => null;
const settled = (keywords, reasonOf = accept, failed) => settleKeywords(receiveKeywords(keywords), reasonOf, failed);
const byLiteral = verdict => (key, literal) => verdict(literal);

test('a topic is the same topic by its trimmed, ASCII-folded text with runs of white space as one, and nothing else folds', () => {
  assert.equal(keywordTopicKey('  Budget \t BASELINE\n'), 'budget baseline');
  assert.equal(keywordTopicKey('预算  基线'), '预算 基线');
  assert.notEqual(keywordTopicKey('Äpfel'), keywordTopicKey('äpfel'), 'only A–Z fold');
  assert.equal(keywordTopicKey(''), '');
});

test('the answer holds the count of the literals kept and the refusals alone: a topic that folds to another counts its literals with it, a literal that repeats under another topic is counted again, and the repeats within a topic are not', () => {
  const result = settled([
    { topic: '  budget   BASELINE ', literals: ['2.36', '9417.58', '9417.58', '2.36'] },
    { topic: 'new thing', literals: ['9417.58', 'zeta'] },
    { topic: 'NEW  thing', literals: ['ZETA', 'omega'] },
  ]);
  assert.deepEqual(result, { added: 5, rejected: [] }, 'the literals kept: 2.36, the 9417.58 of each topic, zeta and omega');
});

test('a literal is the same literal by its ASCII fold: the repeat of one sent twice is dropped without a word and needs no verdict', () => {
  const received = receiveKeywords([{ topic: 'figures', literals: ['ALPHA', 'beta', 'BETA'] }]);
  assert.deepEqual(received.topics, [{ key: 'figures', topic: 'figures', literals: ['ALPHA', 'beta'] }]);
  assert.deepEqual(settleKeywords(received, accept), { added: 2, rejected: [] });
});

test('a submission that names nothing comes to nothing: no keywords, an empty array and a topic with an empty literals array', () => {
  for (const keywords of [undefined, [], [{ topic: 'figures', literals: [] }], [{ topic: 'a topic nobody holds', literals: [] }]]) {
    const received = receiveKeywords(keywords);
    assert.deepEqual(received.topics, [], JSON.stringify(keywords));
    assert.deepEqual(settleKeywords(received, accept), { added: 0, rejected: [] }, JSON.stringify(keywords));
  }
});

test('keywords that are no array are refused as a whole by one entry without a topic: null is a value that is no array, only the absence of keywords says nothing', () => {
  for (const keywords of ['figures', 7, true, null, { topic: 'figures', literals: ['x'] }]) {
    assert.deepEqual(settled(keywords), { added: 0, rejected: [{ reason: KEYWORD_REASONS.notArray }] }, JSON.stringify(keywords));
  }
});

test('a literal sent twice to one topic in one submission is judged once, whatever the verdict, and a copy under another topic is judged again', () => {
  const refuse = () => KEYWORD_REASONS.notFound;
  const missing = settled([{ topic: 'lost', literals: ['missing', 'MISSING', 'Missing'] }], refuse);
  assert.deepEqual(missing.rejected, [
    { topic: 'lost', literal: 'missing', reason: KEYWORD_REASONS.notFound },
    { topic: 'lost', reason: KEYWORD_REASONS.topicNotStored },
  ], 'the repeats are dropped without a word, so the first spelling is refused once');
  const across = settled([{ topic: 'Lost', literals: ['missing'] }, { topic: ' lost ', literals: ['MISSING'] }], refuse);
  assert.deepEqual(across.rejected, [
    { topic: 'Lost', literal: 'missing', reason: KEYWORD_REASONS.notFound },
    { topic: 'Lost', reason: KEYWORD_REASONS.topicNotStored },
  ], 'one topic in two items is one topic, and its repeat of a refused literal says nothing, neither of the literal nor of a topic it was the only word of');
  const twoTopics = settled([{ topic: 'a', literals: ['missing'] }, { topic: 'b', literals: ['MISSING'] }], refuse);
  assert.deepEqual(twoTopics.rejected, [
    { topic: 'a', literal: 'missing', reason: KEYWORD_REASONS.notFound }, { topic: 'a', reason: KEYWORD_REASONS.topicNotStored },
    { topic: 'b', literal: 'MISSING', reason: KEYWORD_REASONS.notFound }, { topic: 'b', reason: KEYWORD_REASONS.topicNotStored },
  ], 'the same literal under different topics is each topic\'s own');
  const shapes = settled([{ topic: 'checks', literals: ['', '', 'two\nlines', 'TWO\nLINES', 'ok', 'OK'] }]);
  assert.deepEqual(shapes.rejected, [
    { topic: 'checks', literal: '', reason: KEYWORD_REASONS.blank },
    { topic: 'checks', literal: 'two\nlines', reason: KEYWORD_REASONS.lineBreak },
  ], 'a literal refused by its shape is refused once too');
  assert.equal(shapes.added, 1);
  assert.deepEqual(receiveKeywords([{ topic: 'checks', literals: ['ok', 'OK'] }, { topic: ' CHECKS', literals: ['Ok', 'other'] }]).topics, [{ key: 'checks', topic: 'checks', literals: ['ok', 'other'] }], 'the items of one topic are one topic');
  assert.deepEqual(receiveKeywords([{ topic: 'first', literals: [''] }, { topic: ' FIRST', literals: ['ok'] }]).topics, [{ key: 'first', topic: ' FIRST', literals: ['ok'] }], 'written as the first item that has a literal to judge wrote it');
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
  const result = settled(batch);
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
  const received = receiveKeywords([
    { topic: 'as a string', literals: 'single' },
    { topic: '', literals: ['for the empty topic'] },
    { topic: long, literals: ['for the long topic'] },
    { topic: 'mixed', literals: ['fine', 5, null, { a: 1 }, 'also fine'] },
  ]);
  assert.deepEqual(received.topics.map(({ topic, literals }) => [topic, literals]), [
    ['as a string', ['single']], ['', ['for the empty topic']], [long, ['for the long topic']], ['mixed', ['fine', 'also fine']],
  ]);
  const result = settleKeywords(received, accept);
  assert.equal(result.added, 5);
  assert.deepEqual(result.rejected, [
    { topic: 'mixed', literal: 5, reason: KEYWORD_REASONS.shape },
    { topic: 'mixed', literal: null, reason: KEYWORD_REASONS.shape },
    { topic: 'mixed', literal: { a: 1 }, reason: KEYWORD_REASONS.shape },
  ]);
});

test('a literal that is no string is refused alone with the value as it was sent, the number 2.36 beside the string \'2.36\' and null among them, and the topic and the strings are taken', () => {
  const result = settled([{ topic: 'figures', literals: [2.36, '2.36', null, true, ['2.36']] }]);
  assert.equal(result.added, 1);
  assert.deepEqual(result.rejected, [
    { topic: 'figures', literal: 2.36, reason: KEYWORD_REASONS.shape },
    { topic: 'figures', literal: null, reason: KEYWORD_REASONS.shape },
    { topic: 'figures', literal: true, reason: KEYWORD_REASONS.shape },
    { topic: 'figures', literal: ['2.36'], reason: KEYWORD_REASONS.shape },
  ]);
  assert.deepEqual(receiveKeywords([{ topic: 'figures', literals: [2.36, '2.36'] }]).topics[0].literals, ['2.36'], 'the string alone needs a verdict');
});

test('a literal that is blank, holds a line break or is longer than one row is refused with its own sentence, the literal beside it, and the rest of its topic is kept', () => {
  const overlong = 'x'.repeat(HISTORY_ROW_TOKENS * 40);
  const result = settled([{ topic: 'checks', literals: ['', '   ', 'two\nlines', 'cr\rhere', 'crlf\r\n', overlong, 'ok'] }]);
  assert.equal(result.added, 1);
  assert.deepEqual(result.rejected, [
    { topic: 'checks', literal: '', reason: KEYWORD_REASONS.blank },
    { topic: 'checks', literal: '   ', reason: KEYWORD_REASONS.blank },
    { topic: 'checks', literal: 'two\nlines', reason: KEYWORD_REASONS.lineBreak },
    { topic: 'checks', literal: 'cr\rhere', reason: KEYWORD_REASONS.lineBreak },
    { topic: 'checks', literal: 'crlf\r\n', reason: KEYWORD_REASONS.lineBreak },
    { topic: 'checks', literal: overlong, reason: KEYWORD_REASONS.tooLong },
  ]);
  assert.deepEqual(receiveKeywords([{ topic: 'checks', literals: ['', 'two\nlines', overlong, 'ok'] }]).topics[0].literals, ['ok'], 'a refused literal needs no verdict');
});

test('the verdict decides a literal of a topic: a reason refuses it with that reason, the topic keeps the others, and the same literal under another topic has the verdict of that topic', () => {
  const received = receiveKeywords([{ topic: 'a', literals: ['proved', 'unproved'] }, { topic: 'b', literals: ['unproved', 'proved'] }]);
  assert.deepEqual(received.topics.map(({ key, literals }) => [key, literals]), [['a', ['proved', 'unproved']], ['b', ['unproved', 'proved']]]);
  const asked = [];
  const result = settleKeywords(received, (key, literal) => {
    asked.push([key, literal]);
    return key === 'a' && literal === 'unproved' ? KEYWORD_REASONS.notFound : null;
  });
  assert.deepEqual(asked, [['a', 'proved'], ['a', 'unproved'], ['b', 'unproved'], ['b', 'proved']]);
  assert.equal(result.added, 3);
  assert.deepEqual(result.rejected, [{ topic: 'a', literal: 'unproved', reason: KEYWORD_REASONS.notFound }]);
});

test('a topic none of whose literals is kept is refused as a topic, once, after the literals it lost', () => {
  const result = settled([
    { topic: 'lost', literals: ['nowhere', 'nowhere either'] },
    { topic: 'empty literal', literals: [''] },
    { topic: 'all of the wrong shape', literals: [1, 2] },
    { topic: 'half', literals: ['nowhere', 'somewhere'] },
  ], byLiteral(literal => (literal.startsWith('nowhere') ? overBudgetReason(31) : null)));
  assert.equal(result.added, 1);
  assert.deepEqual(result.rejected, [
    { topic: 'lost', literal: 'nowhere', reason: overBudgetReason(31) },
    { topic: 'lost', literal: 'nowhere either', reason: overBudgetReason(31) },
    { topic: 'lost', reason: KEYWORD_REASONS.topicNotStored },
    { topic: 'empty literal', literal: '', reason: KEYWORD_REASONS.blank },
    { topic: 'empty literal', reason: KEYWORD_REASONS.topicNotStored },
    { topic: 'all of the wrong shape', literal: 1, reason: KEYWORD_REASONS.shape },
    { topic: 'all of the wrong shape', literal: 2, reason: KEYWORD_REASONS.shape },
    { topic: 'all of the wrong shape', reason: KEYWORD_REASONS.topicNotStored },
    { topic: 'half', literal: 'nowhere', reason: overBudgetReason(31) },
  ]);
});

test('a topic is refused as a topic from what the whole batch keeps of it, once: a later item of the same topic that keeps a literal stores it, however the first fared', () => {
  const verdict = byLiteral(literal => (literal.startsWith('nowhere') ? KEYWORD_REASONS.notFound : null));
  const later = settled([{ topic: 'split', literals: ['nowhere'] }, { topic: ' SPLIT ', literals: ['somewhere'] }], verdict);
  assert.equal(later.added, 1);
  assert.deepEqual(later.rejected, [{ topic: 'split', literal: 'nowhere', reason: KEYWORD_REASONS.notFound }], 'no word of a topic that was stored');

  const never = settled([{ topic: 'lost', literals: ['nowhere'] }, { topic: 'LOST', literals: ['nowhere else'] }, { topic: 'other', literals: ['fine'] }], verdict);
  assert.equal(never.added, 1);
  assert.deepEqual(never.rejected, [
    { topic: 'lost', literal: 'nowhere', reason: KEYWORD_REASONS.notFound },
    { topic: 'lost', reason: KEYWORD_REASONS.topicNotStored },
    { topic: 'LOST', literal: 'nowhere else', reason: KEYWORD_REASONS.notFound },
  ], 'two items of one topic that kept nothing refuse the topic once, after the literals of the first');
});

test('a topic whose rows could not be stored keeps nothing: its kept literals are not counted, and it is refused as a topic once with its own sentence, after the refusals of the first item that sent it', () => {
  const failed = new Set(['lost']);
  const result = settled([
    { topic: 'Lost', literals: ['nowhere', 'somewhere'] },
    { topic: ' LOST', literals: ['elsewhere'] },
    { topic: 'empty', literals: [] },
    { topic: 'fine', literals: ['kept'] },
  ], byLiteral(literal => (literal === 'nowhere' ? KEYWORD_REASONS.notFound : null)), failed);
  assert.equal(result.added, 1);
  assert.deepEqual(result.rejected, [
    { topic: 'Lost', literal: 'nowhere', reason: KEYWORD_REASONS.notFound },
    { topic: 'Lost', reason: KEYWORD_REASONS.storeFailed },
  ]);
  assert.deepEqual(settled([{ topic: 'lost', literals: [] }], accept, failed).rejected, [], 'a topic that sent no literal is not named');
});

test('the words the hosts register are one text for the parameter, and prepare_handoff takes the name', () => {
  assert.equal(typeof KEYWORDS_WORDS.keywords, 'string');
  assert.ok(KEYWORDS_WORDS.keywords.length > 0);
  assert.equal(unknownPrepareParameters({ summary: 's', keywords: [] }), null);
  assert.deepEqual(unknownPrepareParameters({ keywords: [], other: 1 }), ['other']);
});

test('every sentence a refusal can carry is a sentence of its own', () => {
  const reasons = [...Object.values(KEYWORD_REASONS), overBudgetReason(31)];
  assert.equal(new Set(reasons).size, reasons.length);
  assert.ok(reasons.every(reason => typeof reason === 'string' && reason.length > 0));
});

test('the sentence of a literal that goes over the budget of its topic names the number of rows it is found in', () => {
  assert.equal(overBudgetReason(31), 'found in 31 rows, more than this topic keeps; use a longer or rarer fragment');
  assert.notEqual(overBudgetReason(31), overBudgetReason(32));
});
