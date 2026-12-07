// The shared cue writing (`lib/cue.js`): the text cue, the call cue and the head cue of parallel calls, fed already decoded input and a width.
import test from 'node:test';
import assert from 'node:assert/strict';

import { callCueOf, cueText, headCueOf } from '../lib/cue.js';
import { callCueOf as sealCallCueOf } from '../lib/inner-seal/summary.js';
import { C_CUE_TEXT_CHARS, SLOT_CUE_CHARS, SLOT_SEGMENTATION } from '../lib/constants.js';

const WIDTH = 10;

test('a text within the width is its JSON string as it is, and one past it keeps the opening and the ending around an ellipsis', () => {
  assert.equal(cueText('abcdefghij', WIDTH), '"abcdefghij"');
  assert.equal(cueText('abcdefghijk', WIDTH), '"abcde…ghijk"');
  assert.equal(cueText('', WIDTH), '""');
  assert.equal(cueText('say "hi"', WIDTH), JSON.stringify('say "hi"'));
});

test('whitespace folds to single spaces before the width is read, so a text of runs and newlines is one line', () => {
  assert.equal(cueText('a \n\t b', WIDTH), '"a b"');
  assert.equal(cueText('a\n\n\n\n\n\n\n\n\n\n\nb', WIDTH), '"a b"');
});

test('a cut never splits a surrogate pair: a boundary inside one drops the half that would be left alone, at the opening and at the ending', () => {
  const opening = cueText(`abcd😀${'x'.repeat(20)}`, WIDTH);
  assert.equal(opening, `"abcd…${'x'.repeat(5)}"`);
  const ending = cueText(`${'x'.repeat(20)}😀abcd`, WIDTH);
  assert.equal(ending, `"${'x'.repeat(5)}…abcd"`);
  for (const cue of [opening, ending]) assert.ok(JSON.parse(cue).isWellFormed());
  assert.equal(cueText('abcd😀😀😀x', WIDTH), '"abcd…😀😀x"');
});

test('a call cue is the tool, its outcome and the cue of the text of its arguments\' values in order, nested ones and array elements included', () => {
  assert.equal(callCueOf({ name: 'read', args: { path: 'a.js' }, failed: false }, 60), 'read → ok: "a.js"');
  assert.equal(callCueOf({ name: 'edit', args: { file: 'a.js', edits: [{ old: 'x', new: 'y' }, 'z'], deep: { inner: ['w'] } }, failed: false }, 60), 'edit → ok: "a.js x y z w"');
  assert.equal(callCueOf({ name: 'bash', args: 'ls -la', failed: false }, 60), 'bash → ok: "ls -la"');
});

test('a number or a boolean is written after the key it sits under, an array element taking its array\'s key, and a bare one as it is; null is none', () => {
  assert.equal(callCueOf({ name: 'read', args: { path: 'a.js', limit: 5, exact: true, skip: false, none: null }, failed: false }, 60), 'read → ok: "a.js limit 5 exact true skip false"');
  assert.equal(callCueOf({ name: 'pick', args: { n: [1, 2], ok: [true] }, failed: false }, 60), 'pick → ok: "n 1 n 2 ok true"');
  assert.equal(callCueOf({ name: 'wait', args: 3, failed: false }, 60), 'wait → ok: "3"');
});

test('a call with no text among its values has no suffix, and a failed one is marked error', () => {
  for (const args of [{}, [], null, { a: null, b: [null, {}] }, '', '  \n ']) {
    assert.equal(callCueOf({ name: 'noop', args, failed: false }, 60), 'noop → ok');
  }
  assert.equal(callCueOf({ name: 'bash', args: { cmd: 'ls' }, failed: true }, 60), 'bash → error: "ls"');
  assert.equal(callCueOf({ name: 'bash', args: {}, failed: true }, 60), 'bash → error');
});

test('the text of the values is folded once at the width, the name and the outcome standing outside it', () => {
  assert.equal(callCueOf({ name: 'read', args: { path: 'abcdefghijk' }, failed: false }, WIDTH), 'read → ok: "abcde…ghijk"');
});

test('the head cue of one call is its call cue, character for character, and the inner seal\'s `callCueOf` of the same call', () => {
  const call = { id: 'c1', name: 'read', arguments: '{"path":"lib/held-view.js","limit":20}', failed: false };
  const args = JSON.parse(call.arguments);
  assert.equal(headCueOf([{ name: call.name, args, failed: false }], SLOT_CUE_CHARS), callCueOf({ name: call.name, args, failed: false }, SLOT_CUE_CHARS));
  assert.equal(headCueOf([{ name: call.name, args, failed: false }], SLOT_CUE_CHARS), sealCallCueOf(call));
  const long = { id: 'c2', name: 'bash', arguments: JSON.stringify({ cmd: 'x'.repeat(200) }), failed: true };
  assert.equal(headCueOf([{ name: 'bash', args: JSON.parse(long.arguments), failed: true }], SLOT_CUE_CHARS), sealCallCueOf(long));
});

test('the head cue of several calls folds their unfolded parts joined by `; ` once as one text cue, where the inner seal folds the arguments of each call on its own', () => {
  const calls = [
    { id: 'c1', name: 'read', arguments: '{"path":"lib/a-rather-long-file-name.js"}', failed: false },
    { id: 'c2', name: 'bash', arguments: '{"cmd":"npm test -- --test-name-pattern something"}', failed: true },
  ];
  const parts = calls.map(call => ({ name: call.name, args: JSON.parse(call.arguments), failed: call.failed }));
  const head = headCueOf(parts, SLOT_CUE_CHARS);
  assert.equal(head, cueText('read → ok: lib/a-rather-long-file-name.js; bash → error: npm test -- --test-name-pattern something', SLOT_CUE_CHARS));
  assert.equal(JSON.parse(head).length, SLOT_CUE_CHARS + 1, 'the two halves and the ellipsis, however many calls');
  assert.notEqual(head, calls.map(sealCallCueOf).join('; '));
  assert.equal(headCueOf(parts.slice(0, 1), SLOT_CUE_CHARS), sealCallCueOf(calls[0]));
});

test('a short group of calls comes out whole as one JSON string, a part with no text carrying no suffix', () => {
  const parts = [{ name: 'read', args: { path: 'a' }, failed: false }, { name: 'noop', args: {}, failed: true }];
  assert.equal(headCueOf(parts, SLOT_CUE_CHARS), '"read → ok: a; noop → error"');
});

test('the slot cue width is the inner seal\'s text cue width, and the segmentation constants name it', () => {
  assert.equal(SLOT_CUE_CHARS, C_CUE_TEXT_CHARS);
  assert.equal(SLOT_SEGMENTATION.cueChars, SLOT_CUE_CHARS);
});
