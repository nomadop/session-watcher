// The handoff checkpoint the DSH commands write into the session log and the inner monitor reads back (`dsh/src/handoff-text.js`): what the producers write is read back to the token, and what they write opens with the sentence the reader looks for.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkpointText, checkpointTokenOf } from '../dsh/src/handoff-text.js';

test('the checkpoint of /sw-continue names the token after its fixed lead and reads back to it, and only that text does', () => {
  assert.equal(checkpointText('amber-falcon'), '[Session Watcher] Context cleared by /sw-continue. Handoff token: amber-falcon');
  assert.equal(checkpointTokenOf('[Session Watcher] Context cleared by /sw-continue. Handoff token: amber-falcon'), 'amber-falcon');
  assert.equal(checkpointTokenOf(checkpointText('copper heron')), 'copper heron');
  assert.equal(checkpointTokenOf('[Session Watcher] Context cleared by /sw-continue. Handoff token: '), null);
  assert.equal(checkpointTokenOf('Handoff token: amber-falcon'), null);
  assert.equal(checkpointTokenOf(undefined), null);
});

test('the monitor can read the token from an automatic checkpoint as well as the command\'s, but no token from an empty one', () => {
  const lead = '[Session Watcher] Context cleared for automatic handoff. Handoff token: ';
  assert.equal(checkpointTokenOf(`${lead}amber-falcon`), 'amber-falcon');
  assert.equal(checkpointTokenOf(lead), null);
});
