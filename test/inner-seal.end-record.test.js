// The end record (`lib/inner-seal/end-record.js`): the plugin record an attempt leaves when it ends without a carrier, built and checked by its one owner.
import test from 'node:test';
import assert from 'node:assert/strict';

import { END_OUTCOMES, END_RECORD_NAME, SCORE_OUTCOMES, SEAL_OUTCOMES, endRecordOf, isEndRecord } from '../lib/inner-seal/end-record.js';

test('the end record is named without the log\'s plugin-record namespace', () => {
  assert.equal(END_RECORD_NAME, 'inner-end');
});

test('an end record is built with its version, attempt, outcome and reason as given, and reads back through the log\'s JSON', () => {
  for (const outcome of ['failed', 'cancelled']) {
    const record = endRecordOf({ attempt: 10, outcome, reason: 'the summary was not valid' });
    assert.deepEqual(record, { v: 1, attempt: 10, outcome, reason: 'the summary was not valid' });
    assert.equal(isEndRecord(record), true, outcome);
    assert.equal(isEndRecord(JSON.parse(JSON.stringify(record))), true, outcome);
  }
});

test('a reason that is empty text is a reason', () => {
  assert.equal(isEndRecord(endRecordOf({ attempt: 0, outcome: 'cancelled', reason: '' })), true);
});

test('a record whose shell is broken is no end record', () => {
  const record = endRecordOf({ attempt: 10, outcome: 'failed', reason: 'refused' });
  const changed = change => Object.assign({}, record, change);
  const { reason, ...withoutReason } = record;
  const broken = {
    'no data': null,
    'data that is text': 'text',
    'a list': [],
    'another version': changed({ v: 2 }),
    'no version': changed({ v: undefined }),
    'an attempt that is text': changed({ attempt: '10' }),
    'a negative attempt': changed({ attempt: -1 }),
    'a fractional attempt': changed({ attempt: 1.5 }),
    'no attempt': changed({ attempt: undefined }),
    'an outcome the monitor never writes': changed({ outcome: 'weird' }),
    'no outcome': changed({ outcome: undefined }),
    'a reason that is no text': changed({ reason: 3 }),
    'no reason': withoutReason,
  };
  for (const [why, data] of Object.entries(broken)) assert.equal(isEndRecord(data), false, why);
});

test('every outcome of a calibration and the completed end of a call whose caller settles nothing is an end record, with the change of a formal apply carried as it was given and none where there is none', () => {
  for (const outcome of ['applied', 'unchanged', 'unscored', 'invalid', 'rejected', 'timeout', 'failed', 'cancelled', 'completed']) assert.ok(END_OUTCOMES.includes(outcome), outcome);
  const change = { tiers: [{ key: '/repo/a.js', from: 'A', to: 'N' }], resources: { before: 12, after: 0 }, u: { before: 1, after: 1 } };
  const applied = endRecordOf({ attempt: 4, outcome: 'applied', reason: '', change });
  assert.deepEqual(applied, { v: 1, attempt: 4, outcome: 'applied', reason: '', change });
  assert.equal(isEndRecord(JSON.parse(JSON.stringify(applied))), true);
  assert.deepEqual(endRecordOf({ attempt: 4, outcome: 'completed', reason: '', change: undefined }), { v: 1, attempt: 4, outcome: 'completed', reason: '' }, 'no change member where there is none');
  assert.equal(isEndRecord(endRecordOf({ attempt: 4, outcome: 'completed', reason: '' })), true);
  assert.equal(isEndRecord({ ...applied, change: 'moved' }), false, 'a change that is no object');
});

test('a summarized end carries the slots of the summary and the seqs of the slots that hold a user\'s own text, and no other outcome needs them', () => {
  const slots = [{ seqs: [3], text: 'user: fix it' }, { seqs: [4, 5], text: 'read the parser', sourceTokens: 12 }];
  const summarized = endRecordOf({ attempt: 7, outcome: 'summarized', reason: '', slots, verbatimSeqs: [3] });
  assert.deepEqual(summarized, { v: 1, attempt: 7, outcome: 'summarized', reason: '', slots, verbatimSeqs: [3] });
  assert.equal(isEndRecord(JSON.parse(JSON.stringify(summarized))), true);
  assert.equal(isEndRecord(endRecordOf({ attempt: 7, outcome: 'summarized', reason: '', slots: [], verbatimSeqs: [] })), true, 'a summary of no slot is a summary');
  assert.ok(END_OUTCOMES.includes('summarized'));
  assert.ok(!SCORE_OUTCOMES.includes('summarized'), 'a calibration never ends summarized');
  assert.ok(!SEAL_OUTCOMES.includes('summarized'), 'a failure or a cancel is no summary');
  assert.deepEqual(endRecordOf({ attempt: 7, outcome: 'failed', reason: 'no' }), { v: 1, attempt: 7, outcome: 'failed', reason: 'no' }, 'members only where given');
});

test('a summarized end whose slots are not slots of seqs and text, or whose verbatim seqs are not seqs, is no end record', () => {
  const record = endRecordOf({ attempt: 7, outcome: 'summarized', reason: '', slots: [{ seqs: [3], text: 'a' }], verbatimSeqs: [3] });
  const changed = change => Object.assign({}, record, change);
  const broken = {
    'no slots': changed({ slots: undefined }),
    'slots that are no list': changed({ slots: {} }),
    'a slot that is null': changed({ slots: [null] }),
    'a slot with no seqs list': changed({ slots: [{ seqs: 3, text: 'a' }] }),
    'a slot with no seq in its list': changed({ slots: [{ seqs: [], text: 'a' }] }),
    'a slot with a seq that is text': changed({ slots: [{ seqs: ['3'], text: 'a' }] }),
    'a slot with no text': changed({ slots: [{ seqs: [3] }] }),
    'no verbatim seqs': changed({ verbatimSeqs: undefined }),
    'a verbatim seq that is negative': changed({ verbatimSeqs: [-1] }),
  };
  for (const [why, data] of Object.entries(broken)) assert.equal(isEndRecord(data), false, why);
});
