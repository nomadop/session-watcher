// The opening sentence of a loaded handoff's follow-up message (`lib/loaded-lead.js`): written and read back to the token,
// and what a history shows in place of a stored text that opens with it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LOADED_LEAD_MARK } from '../lib/constants.js';
import { loadedDisplayOf, loadedLead, loadedTokenOf } from '../lib/loaded-lead.js';
import { loadedText } from '../dsh/src/load.js';

test('the lead of a load\'s follow-up names the token as a JSON string and reads back to it, a token with a slash after whitespace included, and only a text that opens with it does', () => {
  assert.equal(loadedLead('amber-falcon'), 'Handoff "amber-falcon" is loaded.');
  assert.equal(loadedLead('a /b'), 'Handoff "a \\/b" is loaded.');
  for (const token of ['amber-falcon', 'a /b', 'quote"inside', 'back\\slash']) {
    assert.equal(loadedTokenOf(`${loadedLead(token)} The harness placed two messages.`), token, token);
  }
  assert.equal(loadedTokenOf('Handoff "amber-falcon" is loaded'), null, 'no full stop');
  assert.equal(loadedTokenOf('See Handoff "amber-falcon" is loaded.'), null, 'not at the start');
  assert.equal(loadedTokenOf('Handoff "bad\\qescape" is loaded.'), null);
  assert.equal(loadedTokenOf('Handoff amber-falcon is loaded.'), null);
  assert.equal(loadedTokenOf(undefined), null);
});

test('the follow-up `loadedText` writes opens with that lead, whichever variant and however many messages precede it', () => {
  const loaded = { token: 'amber-falcon', skipped: [], unread: [], skills: [], empty: false, reads: 0 };
  for (const [reads, resume] of [[0, false], [2, false], [0, true], [2, true]]) {
    const text = loadedText({ ...loaded, reads }, { resume });
    assert.equal(loadedTokenOf(text), 'amber-falcon', `${reads} reads, resume ${resume}`);
    assert.equal(text.startsWith(loadedLead('amber-falcon')), true, `${reads} reads, resume ${resume}`);
  }
});

test('a text that opens with the lead is shown as the next task of the handoff it names, or its token where there is none, and every other text as it is', () => {
  const rows = { 'amber-falcon': { nextTask: 'Fix the parser' }, 'copper-heron': { nextTask: '' } };
  const store = { getHandoffByToken: token => rows[token] ?? null };
  const shown = token => loadedDisplayOf(`${loadedLead(token)} Typed by the user.`, store);
  assert.equal(shown('amber-falcon'), `${LOADED_LEAD_MARK} Fix the parser`);
  assert.equal(shown('copper-heron'), `${LOADED_LEAD_MARK} copper-heron`);
  assert.equal(shown('unknown-owl'), `${LOADED_LEAD_MARK} unknown-owl`);
  for (const text of [`See ${loadedLead('amber-falcon')}`, ` ${loadedLead('amber-falcon')}`, 'Fix the parser']) {
    assert.equal(loadedDisplayOf(text, store), text, text);
  }
});
