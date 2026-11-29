// The preview route and the read-only scenario it serves: a candidate score batch folded on read, with the
// applied position left exactly where it was. The Apply-equals-preview case is the whole point of the route —
// a preview a consumer cannot trust to match the Apply it precedes is worse than no preview.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initStore, closeStoreGlobal } from '../lib/store.js';

// Initialize a temp store so server.js imports don't fail
const TMP = mkdtempSync(join(tmpdir(), 'sw-preview-'));
initStore(join(TMP, 'test.sqlite'));
process.on('exit', () => {
  try { closeStoreGlobal(); } catch {}
  try { rmSync(TMP, { recursive: true, force: true }); } catch {}
});

import { MEASURED_CONTENT, composeForTranscript, writeMeasuredTranscript } from './helpers/server-boot.js';
import { CC_HOME, treeOf } from './helpers/attribution-fixtures.js';

const RESIDENT = ['/workspace/src/app.js', '/workspace/dist/bundle.js'];

async function withServer(fn, transcriptPath = null) {
  const composed = composeForTranscript({
    transcriptPath: transcriptPath ?? writeMeasuredTranscript({ steps: 6, paths: RESIDENT }),
    sessionId: 'test-preview', projectRoot: '/workspace',
    workingTree: treeOf(Object.fromEntries(RESIDENT.map(path => [path, MEASURED_CONTENT])), CC_HOME),
  });
  const { server, stopTimers } = composed.handle;
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  try { await fn(port, composed.watcher); } finally { stopTimers(); await composed.teardown(); }
}

// A Source holding no usage row at all: the only shape that leaves the baseline invalid, since a fixture's
// Read rows carry usage of their own and would make B positive.
function writeUnmeasuredTranscript() {
  const dir = mkdtempSync(join(tmpdir(), 'sw-preview-empty-'));
  const path = join(dir, 'transcript.jsonl');
  writeFileSync(path, '');
  return path;
}

const post = (port, path, body) => fetch(`http://127.0.0.1:${port}${path}`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
});
// A status body carries its landmarks on `rateLamp`; a scenario carries them at top level.
const positionOf = (s) => [s.u, s.pp, s.mf, s.br, s.bDefault,
  ...['xSweet', 'xBrAmberL', 'xBrAmberR', 'xBrRedR'].map(k => (s.rateLamp ? s.rateLamp[k] : s[k]))];

const APP = '/workspace/src/app.js';
const BUNDLE = '/workspace/dist/bundle.js';

test('POST /api/preview refuses a body that carries no score map, the include/exclude body among them', async () => {
  await withServer(async (port) => {
    for (const body of [{ scores: [] }, { overrides: { [APP]: 'exclude' } }, {}, { scores: null }]) {
      const res = await post(port, '/api/preview', body);
      assert.equal(res.status, 400, JSON.stringify(body));
      assert.equal((await res.json()).error, 'invalid_body');
    }
  });
});

test('POST /api/preview returns the scenario and mutates nothing', async () => {
  await withServer(async (port, w) => {
    const before = w.getStatus();
    const res = await post(port, '/api/preview', { scores: { [APP]: 'N' } });
    assert.equal(res.status, 200);
    const { scenario } = await res.json();
    assert.equal(scenario.reliable, true);
    assert.ok(scenario.bDefault < before.bDefault);
    assert.deepEqual(positionOf(w.getStatus()), positionOf(before));
    assert.equal(w.getBucketData().paths.find(row => row.path === APP).tier, 'A', 'the tier in force is the one it was');
  });
});

test('POST /api/preview refuses a mixed batch whole: no scenario of the entries that are valid', async () => {
  await withServer(async (port, w) => {
    const before = [w.getStatus(), w.getHistory(), w.getBucketData()];
    const res = await post(port, '/api/preview', { scores: { [APP]: 'N', '/workspace/nope.js': 'N', [BUNDLE]: 'include' } });
    assert.equal(res.status, 400);
    const body = await res.json();
    assert.equal(body.error, 'invalid_scores');
    assert.equal('scenario' in body, false);
    assert.deepEqual(body.rejected, [
      { code: 'unknown_resource', key: '/workspace/nope.js', value: 'N' },
      { code: 'invalid_tier', key: BUNDLE, value: 'include' },
    ]);
    assert.deepEqual([w.getStatus(), w.getHistory(), w.getBucketData()], before);
  });
});

test('Apply after preview equals the preview, end to end, with no records between the two calls', async () => {
  await withServer(async (port, w) => {
    const scores = { [APP]: 'N', [BUNDLE]: 'R' };
    const { scenario } = await (await post(port, '/api/preview', { scores })).json();
    const applied = await (await post(port, '/api/user-overrides', { scores })).json();
    assert.deepEqual(positionOf(applied), positionOf(scenario));
    assert.deepEqual(applied.rateLamp.reference, scenario.reference);
    const status = w.getStatus();
    assert.equal(status.u, scenario.u);
  });
});

test('a preview and an apply on a trajectory read the same as the apply of a trajectory never previewed', async () => {
  const scores = { [APP]: 'N' };
  const readOf = async (preview) => {
    let read;
    await withServer(async (port, w) => {
      if (preview) await post(port, '/api/preview', { scores });
      await post(port, '/api/user-overrides', { scores });
      read = { position: positionOf(w.getStatus()), history: w.getHistory(), tiers: w.getBucketData().paths.map(row => [row.path, row.tier]) };
    });
    return read;
  };
  assert.deepEqual(await readOf(true), await readOf(false));
});

test('GET /api/history points carry bDefault, u and pp, and the last u is the status u', async () => {
  await withServer(async (port) => {
    const history = await (await fetch(`http://127.0.0.1:${port}/api/history`)).json();
    const status = await (await fetch(`http://127.0.0.1:${port}/api/status`)).json();
    const last = history.at(-1);
    assert.equal(last.u, status.u);
    assert.equal(last.pp, status.pp);
    assert.equal(last.bDefault, status.bDefault);
    assert.equal(history[0].pp, null);
  });
});

test('POST /api/preview while unreliable answers { reliable: false } for a valid batch, and still refuses an invalid one', async () => {
  await withServer(async (port) => {
    const { scenario } = await (await post(port, '/api/preview', { scores: {} })).json();
    assert.deepEqual(scenario, { reliable: false });
    const res = await post(port, '/api/preview', { scores: { [APP]: 'N' } });
    assert.equal(res.status, 400, 'the key is checked before the reading is');
    assert.equal((await res.json()).error, 'invalid_scores');
  }, writeUnmeasuredTranscript());
});
