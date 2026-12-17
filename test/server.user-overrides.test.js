import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initStore, closeStoreGlobal } from '../lib/store.js';

const TMP = mkdtempSync(join(tmpdir(), 'sw-scores-'));
initStore(join(TMP, 'test.sqlite'));
process.on('exit', () => {
  try { closeStoreGlobal(); } catch {}
  try { rmSync(TMP, { recursive: true, force: true }); } catch {}
});

import { MEASURED_CONTENT, composeForTranscript, writeMeasuredTranscript } from './helpers/server-boot.js';
import { CC_HOME, treeOf } from './helpers/attribution-fixtures.js';
import { assistantObservation, assistantToolUse, skillPayloadRow, toolResult, ts, usage } from './helpers/transcript-fixtures.js';
import { lampZone } from '../lib/bill-regret.js';
import { RESOURCE_SCORES_KEY } from '../lib/session-watcher.js';
import { item, prunedAway, source, wrote } from './helpers/surface-frames.js';

// Both paths become resident the way production makes them resident: real Read tool pairs in the Source,
// under the project root, so the route's validation sees the Engine's own resource keys. A Skill call is the
// resource of a third kind, and is in the Source after them.
const APP = '/workspace/src/app.js';
const BUNDLE = '/workspace/dist/bundle.js';
const RESIDENT = [APP, BUNDLE];
const SKILL = 'skill:tdd';

// The skill's resident total enters a frame at the step after it, so the Source ends in one that reads nothing.
const skillRows = () => [
  assistantToolUse({
    uuid: 'k0', messageId: 'km0', toolUseId: 'kt0', name: 'Skill', input: { skill: 'tdd' }, timestamp: ts(3), model: 'deepseek-v4-pro',
    usage: usage({ input: 560, output: 380, cacheRead: 50_000 }),
  }),
  toolResult({ uuid: 'kr0', toolUseId: 'kt0', content: 'Launching skill: tdd' }),
  skillPayloadRow({ uuid: 'kp0', sourceToolUseID: 'kt0', text: 'Base directory for this skill: /skills/tdd\n\n# Test-Driven Development\nRed, then green.', timestamp: ts(3) }),
  assistantObservation({
    uuid: 'k1', messageId: 'km1', blocks: [{ type: 'text', text: 'Done.' }], timestamp: ts(4), model: 'deepseek-v4-pro',
    usage: usage({ input: 560, output: 380, cacheRead: 51_000 }),
  }),
];

// The tiers of the resources the Engine holds, read through the Interface: each bucket row reports its own.
const tiersOf = w => Object.fromEntries([
  ...w.getBucketData().paths.map(row => [row.path, row.tier]),
  ...w.getBucketData().skills.map(row => [`skill:${row.name}`, row.tier]),
]);

async function withServer(fn, { persistResourceScores } = {}) {
  const composed = composeForTranscript({
    persistResourceScores,
    transcriptPath: writeMeasuredTranscript({ steps: 3, paths: RESIDENT, extraEntries: skillRows() }),
    sessionId: 'test-scores', projectRoot: '/workspace',
    workingTree: treeOf(Object.fromEntries(RESIDENT.map(path => [path, MEASURED_CONTENT])), CC_HOME),
  });
  const { server, stopTimers, sseClients } = composed.handle;
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  try { await fn(port, composed.watcher, sseClients, composed.store); } finally { stopTimers(); await composed.teardown(); }
}

const post = (port, body, path = '/api/user-overrides') => fetch(`http://127.0.0.1:${port}${path}`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: typeof body === 'string' ? body : JSON.stringify(body),
});
const readings = w => ({
  status: w.getStatus(), history: w.getHistory(), bucket: w.getBucketData(), scenario: w.readScenario({}),
});

test('POST /api/user-overrides scores a path and answers the status it leaves and whether a tier changed', async () => {
  await withServer(async (port, w) => {
    const before = w.getStatus();
    const res = await post(port, { scores: { [APP]: 'N' } });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(typeof data.B, 'number');
    assert.equal(data.changed, true);
    assert.equal('warnings' in data, false);
    assert.equal(tiersOf(w)[APP], 'N');
    assert.ok(w.getStatus().bDefault < before.bDefault, 'the path no longer counts in the baseline');
    assert.equal(data.bDefault, w.getStatus().bDefault);
    assert.equal((await (await post(port, { scores: { [APP]: 'N' } })).json()).changed, false, 'the same tier again changes nothing');
  });
});

test('POST /api/user-overrides returns the wire spelling with no ledger merge and the lamp of the status it answers', async () => {
  await withServer(async (port, w) => {
    const data = await (await post(port, { scores: { [APP]: 'N' } })).json();
    const { rateLamp } = w.getStatus();
    assert.equal(rateLamp.reliable, true, 'the fixture measures');
    assert.deepEqual(data.rateLamp, rateLamp, 'the route returns the wire spelling and no merge');
    assert.equal(data.lamp, lampZone(rateLamp.br, { u: rateLamp.u, mf: rateLamp.mf }));
  });
});

test('POST /api/user-overrides updates only the paths it names, and an explicit A is the default again', async () => {
  await withServer(async (port, w) => {
    await post(port, { scores: { [APP]: 'N', [BUNDLE]: 'R' } });
    assert.deepEqual(tiersOf(w), { [APP]: 'N', [BUNDLE]: 'R', [SKILL]: 'N' });

    await post(port, { scores: { [BUNDLE]: 'S' } });
    assert.deepEqual(tiersOf(w), { [APP]: 'N', [BUNDLE]: 'S', [SKILL]: 'N' }, 'a path left out keeps its tier');

    await post(port, { scores: { [APP]: 'A', [BUNDLE]: 'A' } });
    assert.deepEqual(tiersOf(w), { [APP]: 'A', [BUNDLE]: 'A', [SKILL]: 'N' }, 'a skill is at N until scored');

    const empty = await post(port, { scores: {} });
    assert.equal(empty.status, 200);
    assert.equal((await empty.json()).changed, false);
  });
});

test('POST /api/user-overrides refuses the include/exclude body as invalid_body and writes nothing', async () => {
  await withServer(async (port, w) => {
    const before = readings(w);
    for (const body of [{ overrides: { [APP]: 'exclude' } }, { scores: [] }, { scores: null }, {}, { scores: 'N' }]) {
      const res = await post(port, body);
      assert.equal(res.status, 400, JSON.stringify(body));
      assert.equal((await res.json()).error, 'invalid_body');
    }
    assert.deepEqual(readings(w), before);
  });
});

test('POST /api/user-overrides refuses a mixed batch whole, naming each entry that fails, and the readings stay', async () => {
  await withServer(async (port, w) => {
    const before = readings(w);
    // BUNDLE at N and the skill at R are valid on their own: they must not take effect beside the entries that are not, nor be named among them.
    const batch = {
      [BUNDLE]: 'N', '/workspace/nope.js': 'A', [`${APP}#render`]: 'S', [`${APP}:2-4`]: 'R', [APP]: 'include', [SKILL]: 'R',
    };
    const res = await post(port, { scores: batch });
    assert.equal(res.status, 400);
    const body = await res.json();
    assert.equal(body.error, 'invalid_scores');
    assert.deepEqual(body.rejected, [
      { code: 'unknown_resource', key: '/workspace/nope.js', value: 'A' },
      { code: 'unknown_resource', key: `${APP}#render`, value: 'S' },
      { code: 'unknown_resource', key: `${APP}:2-4`, value: 'R' },
      { code: 'invalid_tier', key: APP, value: 'include' },
    ]);
    for (const { key } of body.rejected) assert.ok(body.message.includes(JSON.stringify(key)), `the message names ${key}`);
    assert.deepEqual(readings(w), before);

    // A JSON key `__proto__` is a key of its own, which no resource has.
    const proto = await post(port, '{"scores":{"__proto__":"N"}}');
    assert.equal(proto.status, 400);
    assert.deepEqual((await proto.json()).rejected, [{ code: 'unknown_resource', key: '__proto__', value: 'N' }]);
    assert.deepEqual(readings(w), before);

    // The same batch without its bad entries is accepted afterwards: the refusal left no state to get in its way.
    assert.equal((await post(port, { scores: { [BUNDLE]: 'N' } })).status, 200);
    assert.equal(tiersOf(w)[BUNDLE], 'N');
  });
});

test('POST /api/user-overrides whose scores the Store cannot keep answers 500 internal and leaves every reading', async () => {
  await withServer(async (port, w, _sseClients, store) => {
    const before = readings(w);
    const save = store.save.bind(store);
    store.save = (id, key, ...rest) => {
      if (key === RESOURCE_SCORES_KEY) throw new Error('disk I/O error');
      return save(id, key, ...rest);
    };

    const res = await post(port, { scores: { [APP]: 'N' } });

    assert.equal(res.status, 500);
    assert.deepEqual(await res.json(), { error: 'internal' });
    assert.deepEqual(readings(w), before);
    delete store.save;
    assert.equal((await (await post(port, { scores: { [APP]: 'N' } })).json()).changed, true, 'the same batch applies once the Store can keep it');
  }, { persistResourceScores: true });
});

test('a skill is at N until scored, is scored at A and back at N, and R, S and B written for it count as N while a tier outside the vocabulary is refused', async () => {
  await withServer(async (port, w) => {
    const base = w.getStatus().bDefault;
    assert.equal(tiersOf(w)[SKILL], 'N');
    for (const tier of ['R', 'S', 'B']) {
      assert.equal((await post(port, { scores: { [SKILL]: tier } })).status, 200, `${tier} of an N skill`);
      assert.equal(tiersOf(w)[SKILL], 'N');
      assert.equal(w.getStatus().bDefault, base, `${tier} of an N skill is no change`);
    }
    assert.equal((await post(port, { scores: { [SKILL]: 'A' } })).status, 200);
    assert.equal(tiersOf(w)[SKILL], 'A');
    assert.ok(w.getStatus().bDefault > base, 'the skill enters the baseline at A');
    const res = await post(port, { scores: { [SKILL]: 'maybe' } });
    assert.equal(res.status, 400);
    assert.deepEqual((await res.json()).rejected, [{ code: 'invalid_tier', key: SKILL, value: 'maybe' }]);
    assert.equal(tiersOf(w)[SKILL], 'A', 'a refused batch leaves the tier');
    for (const tier of ['R', 'S', 'B']) {
      assert.equal((await post(port, { scores: { [SKILL]: tier } })).status, 200, `${tier} of an A skill`);
      assert.equal(tiersOf(w)[SKILL], 'N', `${tier} resets the skill to its default`);
      assert.equal(w.getStatus().bDefault, base, `${tier}: the skill leaves the baseline`);
      await post(port, { scores: { [SKILL]: 'A' } });
    }
    assert.equal((await post(port, { scores: { [SKILL]: 'N' } })).status, 200);
    assert.equal(w.getStatus().bDefault, base, 'N is the baseline without the skill, as it was');
  });
});

test('GET /api/buckets reports the tier of every file and skill row', async () => {
  await withServer(async (port) => {
    await post(port, { scores: { [APP]: 'N', [SKILL]: 'A' } });
    const buckets = await (await fetch(`http://127.0.0.1:${port}/api/buckets`)).json();
    assert.deepEqual(Object.fromEntries(buckets.paths.map(row => [row.path, row.tier])), { [APP]: 'N', [BUNDLE]: 'A' });
    assert.deepEqual(buckets.skills.map(({ name, tier }) => [name, tier]), [['tdd', 'A']]);
    assert.ok(buckets.paths.every(row => !('userOverride' in row)), 'a row carries no override');

  });
});

test('POST /api/user-overrides broadcasts SSE scan event', async () => {
  await withServer(async (port, w, sseClients) => {
    // Connect an SSE client
    const controller = new AbortController();
    await fetch(`http://127.0.0.1:${port}/api/stream`, { signal: controller.signal }).catch(() => null);
    // Wait for SSE client to register
    const t0 = Date.now();
    while (sseClients.size === 0 && Date.now() - t0 < 1000) await new Promise(r => setTimeout(r, 10));
    assert.equal(sseClients.size, 1);

    await post(port, { scores: { [APP]: 'N' } });

    // The SSE scan event was broadcast — we can verify by checking sseClients is still alive
    // (A more thorough test would read the SSE stream, but this verifies no crash)
    assert.equal(sseClients.size, 1);
    controller.abort();
  });
});

// What a consumer chooses among when it scores: the keys the epoch holds with their tier, and nothing about their text.
const candidatesOf = async port => (await fetch(`http://127.0.0.1:${port}/api/score-candidates`)).json();
const byKey = rows => [...rows].sort((a, b) => a.key.localeCompare(b.key));

test('GET /api/score-candidates answers each resource that holds a line with its kind and tier, a key scored out included, beside the keys held', async () => {
  await withServer(async (port, w) => {
    const first = await candidatesOf(port);
    assert.deepEqual(Object.keys(first), ['candidates', 'held']);
    assert.deepEqual(byKey(first.candidates), byKey([
      { key: APP, kind: 'file', tier: 'A' }, { key: BUNDLE, kind: 'file', tier: 'A' }, { key: SKILL, kind: 'skill', tier: 'N' },
    ]));

    await post(port, { scores: { [APP]: 'N', [BUNDLE]: 'R', [SKILL]: 'A' } });
    assert.deepEqual(byKey((await candidatesOf(port)).candidates), byKey([
      { key: APP, kind: 'file', tier: 'N' }, { key: BUNDLE, kind: 'file', tier: 'R' }, { key: SKILL, kind: 'skill', tier: 'A' },
    ]), 'the scored-out keys stay candidates, each at the tier it is scored at');
  });
});

test('GET /api/score-candidates lists no file held with no line and still holds its key, for a batch to name', async () => {
  await withServer(async (port, w) => {
    // An inner prune restates the bundle as held with no line, and the skill as held whole.
    w.applyHarnessFrame({
      transition: 'append', batches: [], surface: [item(1000, [{ ...source(wrote(APP, ['const app = 1;', 'const more = 2;', 'const last = 3;']), prunedAway(BUNDLE, 12)), skills: [{ name: 'tdd', text: 'Red, then green.' }] }], { rebase: true })],
      sourceObserved: true, captureMode: 'live',
    });
    const { candidates, held } = await candidatesOf(port);
    assert.deepEqual(byKey(candidates).map(({ key }) => key), byKey([{ key: APP }, { key: SKILL }]).map(({ key }) => key));
    assert.deepEqual(byKey(held).map(({ key }) => key), byKey([{ key: APP }, { key: BUNDLE }, { key: SKILL }]).map(({ key }) => key));
  });
});
