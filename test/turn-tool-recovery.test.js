import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  NO_HANDOFF_LOADED, NO_HANDOFF_MESSAGE, HISTORY_UNREADABLE_MESSAGE, labelOutOfRangeMessage, rowUnplacedMessage,
  withLoadRecovery, withHeadlinesRecovery,
} from '../lib/turn-tool-recovery.js';

test('no_handoff_loaded sends the model to history_topics and names no handoff to load', () => {
  assert.equal(NO_HANDOFF_LOADED.error, 'no_handoff_loaded');
  assert.match(NO_HANDOFF_LOADED.recovery, /history_topics/);
  assert.doesNotMatch(NO_HANDOFF_LOADED.recovery, /load_handoff/);
  assert.equal(NO_HANDOFF_LOADED.recovery, NO_HANDOFF_MESSAGE);
});

// The sentences of the history tools, thrown as the tool's error with the text the contract gives, the address and the counts the
// failure carries put in.
test('the history read sentences are the contract\'s, with the facts of the failure put in', () => {
  assert.equal(HISTORY_UNREADABLE_MESSAGE, 'The history could not be read this time; each call reads the store and the logs afresh.');
  assert.equal(labelOutOfRangeMessage({ label: 'S9', count: 7 }), 'S9 is not in this lineage; its sessions are S1 to S7.');
  assert.equal(
    rowUnplacedMessage({ label: 'S3', row: 120, covers: { from: 455, to: 2210 } }),
    'S3:120 belongs to no session of this lineage; S3 covers S3:455-2210.',
  );
});

test('a row no member holds, in a member that holds no row, is named without the span', () => {
  assert.equal(rowUnplacedMessage({ label: 'S3', row: 120, covers: null }), 'S3:120 belongs to no session of this lineage.');
});

test('an unavailable lineage_headlines keeps retryable and gains a recovery sentence', () => {
  const out = withHeadlinesRecovery({ error: 'lineage_headlines_unavailable', retryable: true });
  assert.equal(out.error, 'lineage_headlines_unavailable');
  assert.equal(out.retryable, true);
  assert.match(out.recovery, /lineage_headlines/);
});

test('a successful lineage_headlines answer is returned untouched', () => {
  const answer = { lineage: [{ label: 'S2', headline: 'h' }] };
  assert.deepEqual(withHeadlinesRecovery(answer), answer);
});

// The address failures and an unusable `k` are thrown rather than returned, so nothing here augments them
// and there is no returned value to assert on: an address failure's only legal source is a value this tool
// handed out, and a `k` that fails would fail again on a retry, so none gets a wire name and the message
// IS the recovery, which the SDK puts in content[0]. That the service throws each one for its own fault is
// behaviour, and it is driven where the service is:
// test/server.turn-read-tools.test.js `throws the stale-cursor sentence`,
// test/turn-read-service.test.js `the one positions sentence`.

test('a delivery failure says the response carries no content', () => {
  const out = withLoadRecovery({ error: 'handoff_delivery_unavailable', retryable: true });
  assert.match(out.recovery, /no content/i);
});

test('a load carrying history_notes_error gains the notes-tool recovery and keeps its core', () => {
  const out = withLoadRecovery({ found: true, summary: 's', history_notes_error: 'history_notes_unavailable' });
  assert.equal(out.summary, 's');
  assert.match(out.recovery, /history_notes\b/);
});

test('a load whose lineage holds an omitted run names lineage_headlines and how a run label becomes k', () => {
  const core = { found: true, summary: 's', lineage: [{ label: 'S2-S5', omitted: true }, { label: 'S6', headline: 'h' }] };
  const out = withLoadRecovery(core);
  assert.deepEqual({ ...out, recovery: undefined }, { ...core, recovery: undefined });
  assert.match(out.recovery, /lineage_headlines/);
  assert.match(out.recovery, /S2-S5/);
  assert.match(out.recovery, /2-5/);
});

test('a load whose lineage holds no omitted run is returned untouched', () => {
  const core = { found: true, lineage: [{ label: 'S1', headline: 'h' }] };
  assert.equal(withLoadRecovery(core), core);
});

test('a clean load is returned untouched', () => {
  const core = { found: true, summary: 's', history_notes: 'p' };
  assert.deepEqual(withLoadRecovery(core), core);
});
