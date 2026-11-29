import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SEARCH_HIT_RECOVERY, LOCATE_HIT_RECOVERY } from '../lib/harness/claude-code/turn-recovery.js';
import {
  NO_HANDOFF_LOADED,
  withPageRecovery, withSearchRecovery, withLocateRecovery, withLoadRecovery, withHeadlinesRecovery,
} from '../lib/turn-tool-recovery.js';

test('no_handoff_loaded names load_handoff as the precondition', () => {
  assert.equal(NO_HANDOFF_LOADED.error, 'no_handoff_loaded');
  assert.match(NO_HANDOFF_LOADED.recovery, /load_handoff/);
});

test('a successful page is returned untouched — its routing is the presence of next_before', () => {
  const page = { turn_page: 'S1:0 | U: hi', next_before: 'S1:0' };
  assert.deepEqual(withPageRecovery(page), page);
  assert.deepEqual(withPageRecovery({ turn_page: '' }), { turn_page: '' });
});

test('an unavailable page keeps retryable and gains a recovery sentence', () => {
  const out = withPageRecovery({ error: 'turn_page_unavailable', retryable: true });
  assert.equal(out.error, 'turn_page_unavailable');
  assert.equal(out.retryable, true);
  assert.match(out.recovery, /turn_page/);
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

test('search found:false routes to locate and to a wider literal', () => {
  const out = withSearchRecovery({ found: false });
  assert.equal(out.found, false);
  assert.match(out.recovery, /turn_locate/);
  assert.match(out.recovery, /near-miss/);
});

// A scoped search reads one turn, so its miss cannot claim the literal is absent from the history and
// has to hand back the unscoped search; the unscoped miss keeps routing to a wider literal and locate.
test('a scoped search miss recovers differently from an unscoped one and leaves the rest unchanged', () => {
  const unscoped = withSearchRecovery({ found: false });
  const scoped = withSearchRecovery({ found: false }, { scoped: true });
  assert.equal(scoped.found, false);
  assert.notEqual(scoped.recovery, unscoped.recovery);
  assert.deepEqual(withSearchRecovery({ found: false }, { scoped: false }), unscoped);
  for (const result of [{ found: true, ranges: [{}], truncated: true }, { error: 'search_unavailable' }]) {
    assert.deepEqual(withSearchRecovery(result, { scoped: true }), withSearchRecovery(result));
  }
  assert.deepEqual(
    withSearchRecovery({ found: true, ranges: [{}], truncated: false }, { hitRecovery: 'h', scoped: true }),
    withSearchRecovery({ found: true, ranges: [{}], truncated: false }, { hitRecovery: 'h' }));
});

test('search truncated routes to a scope', () => {
  const out = withSearchRecovery({ found: true, ranges: [{}], truncated: true });
  assert.match(out.recovery, /scope/);
  assert.match(out.recovery, /turn_locate/);
  // Only the routing identifiers are pinned here. That the oldest entry can be short is a property of
  // searchTranscripts, asserted on its return value in test/turn-query.test.js
  // `单个 turn 的命中就超预算` — pinning the sentence instead would make the wording unrewritable while
  // saying nothing about the behaviour.
});

// The hit sentence names the Source's own wire field and the row numbering a reader will use, so the
// Harness supplies it and this shared augmenter only places it.
test('search hits state the file address the response carries, and what an entry scope is for', () => {
  const out = withSearchRecovery({ found: true, ranges: [{}], truncated: false },
    { hitRecovery: SEARCH_HIT_RECOVERY });
  assert.match(out.recovery, /transcript_path/);
  assert.match(out.recovery, /\bline\b/);
  // Only the routing identifiers are pinned; the rest is wording, and pinning wording makes it unrewritable
  // without saying anything about behaviour.
  assert.match(out.recovery, /turn_page/);
  assert.match(out.recovery, /\bscope\b/);
});

test('search_unavailable routes to the page without naming an unproved cause', () => {
  const out = withSearchRecovery({ error: 'search_unavailable' });
  assert.match(out.recovery, /turn_page/);
  assert.doesNotMatch(out.recovery, /index|became unavailable/i);
});

test('locate_unavailable routes to the page without naming an unproved cause', () => {
  const out = withLocateRecovery({ error: 'locate_unavailable' });
  assert.match(out.recovery, /turn_page/);
  assert.doesNotMatch(out.recovery, /FTS|became unavailable/i);
});

test('locate found:false states the corpus limit rather than inviting new words', () => {
  const out = withLocateRecovery({ found: false });
  assert.match(out.recovery, /captured at handoff time/);
  assert.match(out.recovery, /turn_page/);
});

// The candidate's own address is not a `before` that shows it: a page ends STRICTLY before its
// boundary record (lib/turn-page.js filters t < boundary.t), so it would exclude the located turn.
test('located ranges hand their scope to turn_search and claim nothing about before', () => {
  const out = withLocateRecovery({ found: true,
    ranges: [{ scope: 'S1:0', u: 'x', hit: true }, { scope: 'S1:1', u: 'y' }] }, { hitRecovery: LOCATE_HIT_RECOVERY });
  assert.match(out.recovery, /turn_search/);
  assert.ok(!/read around/.test(out.recovery));
});

test('a located hit carries exactly the harness sentence it was handed', () => {
  const out = withLocateRecovery({ found: true, ranges: [{}] }, { hitRecovery: LOCATE_HIT_RECOVERY });
  assert.equal(out.recovery, LOCATE_HIT_RECOVERY);
});

test('a delivery failure says the response carries no content', () => {
  const out = withLoadRecovery({ error: 'handoff_delivery_unavailable', retryable: true });
  assert.match(out.recovery, /no content/i);
});

test('a load carrying turn_page_error gains the page-tool recovery and keeps its core', () => {
  const out = withLoadRecovery({ found: true, summary: 's', turn_page_error: 'turn_page_unavailable' });
  assert.equal(out.summary, 's');
  assert.match(out.recovery, /turn_page/);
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
  const core = { found: true, summary: 's', turn_page: 'p' };
  assert.deepEqual(withLoadRecovery(core), core);
});
