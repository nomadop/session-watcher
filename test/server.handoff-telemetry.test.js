import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { bootTestServer } from './helpers/server-boot.js';
import { modelPolicyFor } from '../lib/model-policy.js';
import { assistantToolUse, chain, toolResult, ts, usage, userMessage } from './helpers/transcript-fixtures.js';
import { linesText } from './helpers/attribution-fixtures.js';

// The line `n` of the file `partialRead` shows lines of, declared once so the file a test writes holds the lines its
// Read result shows.
const lineOf = n => `const v${n} = ${n};`;

// The Source an owner boots over. Its opening call reads no file, so what a test touches is all its path bucket holds.
const openingEntries = () => chain([
  userMessage({ uuid: 'u-open', parentUuid: null, text: 'open the session', timestamp: ts(1) }),
  assistantToolUse({
    uuid: 'a-open', messageId: 'm-open', toolUseId: 'tu-open', name: 'Bash', input: { command: 'echo open' },
    timestamp: ts(2), text: 'opening', usage: usage({ input: 500, output: 20, cacheRead: 20000 }),
  }),
  toolResult({ uuid: 'r-open', toolUseId: 'tu-open', content: 'open' }),
]);

// A partial Read of `absPath` covering exactly [from, to]: one measured step whose result carries those
// physical line numbers, which is what makes the resident coverage assertable as those lines.
let readSeq = 0;
const partialRead = (absPath, from, to) => {
  const tag = `cmp${++readSeq}`;
  const lines = [];
  for (let n = from; n <= to; n++) lines.push(`${n}\t${lineOf(n)}`);
  return [
    assistantToolUse({
      uuid: `u-${tag}`, messageId: `m-${tag}`, toolUseId: `t-${tag}`, name: 'Read',
      input: { file_path: absPath, offset: from, limit: to - from + 1 }, timestamp: ts(8),
      model: 'claude-opus-4-8', usage: usage({ input: 40, output: 30, cacheRead: 80000 + readSeq * 500 }),
    }),
    toolResult({ uuid: `r-${tag}`, toolUseId: `t-${tag}`, content: lines.join('\n') }),
  ];
};

// Load-side telemetry tests (Task 4). Prepare-side tests are added in Task 5.
// Uses the Task 0 harness: bootTestServer → { get, prepareHandoff, store, sessionId, cwd,
// bootSecondConsumer, teardown }. The consumer session id + cwd are bound so content_hash_load
// resolves against a real file on disk.

let ctx;
beforeEach(async () => { ctx = await bootTestServer({ entries: openingEntries() }); });
afterEach(async () => { await ctx.teardown(); });

test('load stamps delivered_session_id + loader_version from the live server context', async () => {
  await ctx.touchBucketPaths(['a.js']);
  const token = await ctx.prepareHandoff({ summary: 's' });
  const res = await ctx.get(`/api/handoff/load?load_token=${token}`);
  assert.equal(res.found, true);
  const row = ctx.store._db.prepare("SELECT delivered_session_id, loader_version FROM handoff WHERE load_token=?").get(token);
  assert.equal(row.delivered_session_id, ctx.sessionId);
  assert.match(row.loader_version, /^\d+\.\d+\.\d+/);
});

test('load attaches content_hash_load (hl) to each kept path entry', async () => {
  await ctx.touchBucketPaths(['a.js'], { content: 'export const x = 1;\n' });
  const token = await ctx.prepareHandoff({ summary: 's' });
  await ctx.get(`/api/handoff/load?load_token=${token}`);
  const stored = JSON.parse(ctx.store._db.prepare("SELECT paths_to_keep FROM handoff WHERE load_token=?").get(token).paths_to_keep);
  const entries = Array.isArray(stored) ? stored : stored.paths;
  assert.match(entries[0].hl, /^[0-9a-f]{64}$/);
});

test('load degradation: a deleted kept path yields hl=null and does not fail the load', async () => {
  const [gone] = await ctx.touchBucketPaths(['gone.js']);
  const token = await ctx.prepareHandoff({ summary: 's' });
  rmSync(gone);
  const res = await ctx.get(`/api/handoff/load?load_token=${token}`);
  assert.equal(res.found, true, 'load still succeeds');
  const stored = JSON.parse(ctx.store._db.prepare("SELECT paths_to_keep FROM handoff WHERE load_token=?").get(token).paths_to_keep);
  const entries = Array.isArray(stored) ? stored : stored.paths;
  assert.equal(entries[0].hl, null);
});

test('agent-visible load response carries NO server-only telemetry fields', async () => {
  const [file] = await ctx.touchBucketPaths(['a.js'], { content: 'export const x = 1;\n' });
  const token = await ctx.prepareHandoff({ summary: 's' });
  const res = await ctx.get(`/api/handoff/load?load_token=${token}`);
  const entries = Array.isArray(res.paths_to_keep) ? res.paths_to_keep : res.paths_to_keep.paths;
  const e = entries[0];
  assert.equal(e.path, file, 'the agent still sees the path and its lines');
  for (const leaked of ['hp', 'hl', 'bucket_id', 'match_status', 'candidate_bucket_ids', 'total_line_count', 'selected_line_count']) {
    assert.equal(e[leaked], undefined, `server-only telemetry field ${leaked} must be stripped from the agent response`);
  }
  assert.equal(res.bucket_snapshot, undefined, 'bucket_snapshot never in the response');
  // …but the DB row DID persist the telemetry (server-side).
  const stored = JSON.parse(ctx.store._db.prepare("SELECT paths_to_keep FROM handoff WHERE load_token=?").get(token).paths_to_keep);
  const s = (Array.isArray(stored) ? stored : stored.paths)[0];
  assert.match(s.hl, /^[0-9a-f]{64}$/, 'hl persisted server-side even though stripped from the response');
});

test('a duplicate/second-session load does NOT overwrite the primary consumer content_hash_load', async () => {
  await ctx.touchBucketPaths(['a.js'], { content: 'export const x = 1;\n' });
  const token = await ctx.prepareHandoff({ summary: 's' });
  // Primary consumer (ctx.sessionId) loads → stamps hl.
  await ctx.get(`/api/handoff/load?load_token=${token}`);
  const primaryHl = (() => { const st = JSON.parse(ctx.store._db.prepare("SELECT paths_to_keep FROM handoff WHERE load_token=?").get(token).paths_to_keep); return (Array.isArray(st) ? st : st.paths)[0].hl; })();
  // The file changes, then a DIFFERENT session loads (duplicate). It must not clobber the primary hl.
  writeFileSync(join(ctx.cwd, 'a.js'), 'export const x = 2;// changed\n');
  const second = await ctx.bootSecondConsumer();   // a 2nd app instance on the SAME DB + cwd, own sessionId
  const dup = await second.get(`/api/handoff/load?load_token=${token}`);
  assert.equal(dup.found, true, 'duplicate still returns content (fail-open)');
  const afterHl = (() => { const st = JSON.parse(ctx.store._db.prepare("SELECT paths_to_keep FROM handoff WHERE load_token=?").get(token).paths_to_keep); return (Array.isArray(st) ? st : st.paths)[0].hl; })();
  assert.equal(afterHl, primaryHl, 'content_hash_load stays the primary consumer\'s value, not the duplicate\'s');
});

test('claim-then-crash: the SAME primary session back-fills hl on retry when it is still missing', async () => {
  await ctx.touchBucketPaths(['a.js'], { content: 'export const x = 1;\n' });
  const token = await ctx.prepareHandoff({ summary: 's' });
  // Simulate: the claim txn committed but the process crashed before hl was written. We reproduce that
  // state by claiming the binding directly (no hash stamp), leaving entries with no `hl` key.
  ctx.store.deliverHandoffByToken(token, { sessionId: ctx.sessionId, loaderVersion: '0.5.0', consumerSegment: 0 });
  const beforeStored = JSON.parse(ctx.store._db.prepare("SELECT paths_to_keep FROM handoff WHERE load_token=?").get(token).paths_to_keep);
  assert.ok(!('hl' in (Array.isArray(beforeStored) ? beforeStored : beforeStored.paths)[0]), 'precondition: hl not yet written');
  // The same primary session reloads (claimedNow=false now) → the gate back-fills hl.
  const res = await ctx.get(`/api/handoff/load?load_token=${token}`);
  assert.equal(res.found, true);
  const afterStored = JSON.parse(ctx.store._db.prepare("SELECT paths_to_keep FROM handoff WHERE load_token=?").get(token).paths_to_keep);
  assert.match((Array.isArray(afterStored) ? afterStored : afterStored.paths)[0].hl, /^[0-9a-f]{64}$/, 'same-primary retry back-filled the missing hl');
});

// Compat fixture: the agent whitelist must drop no legitimate public field. Prepare a handoff carrying every
// public entry field a handoff produces (path + lines), load it, and assert both round-trip — WHILE the
// telemetry keys stay absent. If a future change adds a public entry field, this fails until it is whitelisted.
test('compat: path + lines round-trip through the projection; telemetry keys stay absent', async () => {
  // A PARTIAL Read of the path in the Source: a line-fragment update keyed by source line is the only thing
  // that gives a kept entry its `lines`, and the coverage is what the result's own `N\t` prefixes say.
  const testPath = 'src/compat.js';
  mkdirSync(join(ctx.cwd, 'src'), { recursive: true });
  writeFileSync(join(ctx.cwd, testPath), linesText(Array.from({ length: 12 }, (unused, i) => lineOf(i + 1))));
  ctx.appendRows(partialRead(join(ctx.cwd, testPath), 10, 12));
  const token = await ctx.prepareHandoff({ summary: 's' });
  const res = await ctx.get(`/api/handoff/load?load_token=${token}`);
  assert.equal(res.found, true);
  const entries = Array.isArray(res.paths_to_keep) ? res.paths_to_keep : res.paths_to_keep.paths;
  const e = entries.find(entry => entry.path.endsWith('src/compat.js'));
  assert.ok(e, 'path preserved');
  assert.deepEqual(e.lines, [[10, 12]], 'lines preserved (collapsed range)');
  for (const leaked of ['hp', 'hl', 'bucket_id', 'match_status', 'candidate_bucket_ids', 'total_line_count', 'selected_line_count']) {
    assert.equal(e[leaked], undefined, `telemetry field ${leaked} must not be in the agent response`);
  }
});

// ── Prepare-side telemetry tests (Task 5) ────────────────────────────────────

test('prepare stores bucket_snapshot server-side; the agent-visible response never contains it', async () => {
  // touchBucketPaths (not writeFileSync) so a.js is a real bucket CANDIDATE → snap.paths has ≥1 element,
  // making the every() shape assertion below run on a real entry instead of vacuously over zero. Keeping
  // the single touched candidate makes it kept-matched, so its canonical_path is filled (a string).
  await ctx.touchBucketPaths(['a.js']);
  const { token, response } = await ctx.prepareHandoffFull({ summary: 's' });
  assert.equal(response.bucket_snapshot, undefined, 'not in the agent-visible payload');
  const snapRaw = ctx.store._db.prepare("SELECT bucket_snapshot FROM handoff WHERE load_token=?").get(token).bucket_snapshot;
  assert.ok(snapRaw, 'bucket_snapshot persisted');
  const snap = JSON.parse(snapRaw);
  assert.equal(typeof snap.v, 'number');
  // The stored CTP generation comes from the model policy that priced the bucket, so a snapshot stays
  // attributable to the calibration it was measured under rather than to a number written at this call site.
  assert.equal(snap.ctp_version, modelPolicyFor(ctx.watcher.getCurrentModel() ?? '').ctp.version);
  assert.ok(Number.isInteger(snap.ctp_version) && snap.ctp_version > 0);
  assert.ok(Array.isArray(snap.paths));
  assert.ok(snap.paths.every(p => typeof p.id === 'string' && typeof p.canonical_path === 'string' && typeof p.whole_ctp === 'number'));
});

test('prepare binds each kept path to exactly one bucket candidate by its own key, match_status=exact', async () => {
  // touchBucketPaths (not writeFileSync) so a.js is BOTH on disk AND a bucket candidate: the frozen candidate
  // universe is bd.paths (touched files), a kept path binds to its candidate by key, and one with no candidate is
  // `unmatched` with a null `bucket_id`, so the `bucket_id ∈ snapshot.paths` assertion needs the candidate.
  await ctx.touchBucketPaths(['a.js'], { content: 'line1\nline2\n' });
  const { token } = await ctx.prepareHandoffFull({ summary: 's' });
  const stored = JSON.parse(ctx.store._db.prepare("SELECT paths_to_keep FROM handoff WHERE load_token=?").get(token).paths_to_keep);
  const entries = Array.isArray(stored) ? stored : stored.paths;
  assert.equal(entries[0].match_status, 'exact');
  assert.equal(typeof entries[0].bucket_id, 'string');
  const snap = JSON.parse(ctx.store._db.prepare("SELECT bucket_snapshot FROM handoff WHERE load_token=?").get(token).bucket_snapshot);
  assert.ok(snap.paths.some(p => p.id === entries[0].bucket_id), 'bucket_id references a snapshot entry');
});

test('prepare attaches content_hash_prepare (hp) to each kept path', async () => {
  // touchBucketPaths so a.js is a held resource the tiers keep — hp is the hash of the kept path's file on disk,
  // whether or not the path binds to a bucket candidate.
  await ctx.touchBucketPaths(['a.js'], { content: 'export const x = 1;\n' });
  const { token } = await ctx.prepareHandoffFull({ summary: 's' });
  const stored = JSON.parse(ctx.store._db.prepare("SELECT paths_to_keep FROM handoff WHERE load_token=?").get(token).paths_to_keep);
  const entries = Array.isArray(stored) ? stored : stored.paths;
  assert.match(entries[0].hp, /^[0-9a-f]{64}$/);
});

test('a KEPT-matched bucket_snapshot entry carries a non-null whole_bytes basis; un-kept ones stay null', async () => {
  writeFileSync(join(ctx.cwd, 'a.js'), 'export const x = 1;\n');
  const [, unkeptPath] = await ctx.touchBucketPaths(['a.js', 'other/untouched-by-keep.js']);   // two candidates, keep only a.js
  ctx.watcher.applyScores({ [unkeptPath]: 'N' });
  const { token } = await ctx.prepareHandoffFull({ summary: 's' });
  const snap = JSON.parse(ctx.store._db.prepare("SELECT bucket_snapshot FROM handoff WHERE load_token=?").get(token).bucket_snapshot);
  const kept = snap.paths.find(p => p.raw_path.endsWith('a.js'));
  assert.equal(typeof kept.whole_bytes, 'number', 'whole_bytes (bytes) filled from an fs stat for the KEPT-matched candidate');
  assert.ok(snap.paths.every(p => p.whole_chars === undefined), 'the misnamed whole_chars key is gone');
  // Un-kept candidates are NOT stat'd (cost bounded to kept paths) — whole_bytes stays null.
  const unkept = snap.paths.find(p => p.raw_path.endsWith('untouched-by-keep.js'));
  assert.equal(unkept.whole_bytes, null, 'an un-kept candidate is never stat\'d, so whole_bytes is null');
  assert.equal(snap.truncated, undefined, 'no truncation flag — every candidate is persisted');
});

test('EVERY candidate is persisted (no truncation) even for a large touched set', async () => {
  // No 2000-path/512KB cap. A large touched set persists in full; cost is bounded because only the
  // (few) kept-matched candidates are stat'd/canonicalized, not the whole list.
  await ctx.touchBucketPaths(Array.from({ length: 2100 }, (_, i) => `pkg/mod${i}/file.js`));
  const { token } = await ctx.prepareHandoffFull({ summary: 's' });
  const snap = JSON.parse(ctx.store._db.prepare("SELECT bucket_snapshot FROM handoff WHERE load_token=?").get(token).bucket_snapshot);
  assert.equal(snap.total_candidates, snap.paths.length, 'total_candidates == persisted paths (nothing truncated out)');
  assert.ok(snap.paths.length >= 2100, 'every touched candidate persisted');
  const stored = JSON.parse(ctx.store._db.prepare("SELECT paths_to_keep FROM handoff WHERE load_token=?").get(token).paths_to_keep);
  const entries = Array.isArray(stored) ? stored : stored.paths;
  assert.ok(entries.length > 0);
  for (const entry of entries) assert.ok(snap.paths.some(p => p.id === entry.bucket_id), 'kept bucket_id resolves to a persisted entry');
});

test('a file over the size limit the working tree reads gives no text and is not kept', async () => {
  const { ATTRIBUTION_LIMITS } = await import('../lib/constants.js');
  const [big] = await ctx.touchBucketPaths(['big.bin']);   // a real candidate and on-disk file, small when read
  writeFileSync(big, 'x'.repeat(ATTRIBUTION_LIMITS.fileBytes + 1));
  const { token } = await ctx.prepareHandoffFull({ summary: 's' });
  const stored = JSON.parse(ctx.store._db.prepare("SELECT paths_to_keep FROM handoff WHERE load_token=?").get(token).paths_to_keep);
  const entries = Array.isArray(stored) ? stored : stored.paths;
  assert.equal(entries.some(entry => entry.path === big), false);
});

test('total_line_count has no trailing-newline off-by-one', async () => {
  const [two, unterminated] = [await ctx.touchBucketPaths(['two.js'], { content: 'line1\nline2\n' }), await ctx.touchBucketPaths(['open.js'], { content: 'line1\nline2' })].map(([path]) => path);
  const { token } = await ctx.prepareHandoffFull({ summary: 's' });
  const stored = JSON.parse(ctx.store._db.prepare("SELECT paths_to_keep FROM handoff WHERE load_token=?").get(token).paths_to_keep);
  const entries = Array.isArray(stored) ? stored : stored.paths;
  assert.equal(entries.find(e => e.path === two).total_line_count, 2, 'trailing newline does not inflate the count to 3');
  assert.equal(entries.find(e => e.path === unterminated).total_line_count, 2, 'a last line with no newline still counts');
});
