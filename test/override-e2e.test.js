// test/override-e2e.test.js — the score route end to end over a composed server: a path left out of the baseline moves x and br.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initStore, closeStoreGlobal } from '../lib/store.js';

const TMP = mkdtempSync(join(tmpdir(), 'sw-e2e-override-'));
initStore(join(TMP, 'test.sqlite'));
process.on('exit', () => {
  try { closeStoreGlobal(); } catch {}
  try { rmSync(TMP, { recursive: true, force: true }); } catch {}
});

import { composeForTranscript, writeMeasuredTranscript } from './helpers/server-boot.js';
import { assistantToolUse, toolResult, ts, usage } from './helpers/transcript-fixtures.js';
import { CC_HOME, linesText, treeOf } from './helpers/attribution-fixtures.js';

// Both paths become resident through real Read tool pairs in the Source — a big one and a small one, so a score
// that takes the big path out of the baseline moves bDefault enough to move x and br with it.
const BIG = '/workspace/src/big.ts';
const SMALL = '/workspace/src/small.ts';

const SIB_A = '/workspace/lib/a.js';
const SIB_B = '/workspace/lib/b.js';
const SIB_C = '/workspace/lib/c.js';

// What each Read in this file shows, declared once: the transcript's results are numbered from it and the working
// tree each composition attributes against holds the same files.
const BIG_CONTENT = 'export const filler = 1;\n'.repeat(80);
const SIB_CONTENT = 'export const filler = 1;\n'.repeat(40);
const SIB_C_LINES = Array.from({ length: 20 }, (unused, i) => `const s${i} = ${i};`);
// The leaf the sibling append chains onto: `measuredTranscript`'s last row is the final step's tool result.
const LAST_LEAF = 'sr9';

// One Read tool pair making `path` resident, as its own measured step.
const readOf = (path, tag) => [
  assistantToolUse({
    uuid: `sib-${tag}`, messageId: `sibm-${tag}`, toolUseId: `sibt-${tag}`, name: 'Read',
    input: { file_path: path }, timestamp: ts(5), model: 'deepseek-v4-pro',
    usage: usage({ input: 40, output: 30, cacheRead: 70000 }),
  }),
  toolResult({
    uuid: `sibr-${tag}`, toolUseId: `sibt-${tag}`,
    content: SIB_C_LINES.map((line, i) => `${i + 1}\t${line}`).join('\n'),
  }),
];

// Two siblings resident from the start, so the third arrives beside them.
async function withServerWithSiblings(fn) {
  const composed = composeForTranscript({
    transcriptPath: writeMeasuredTranscript({ steps: 10, paths: [SIB_A, SIB_B], content: SIB_CONTENT }),
    sessionId: 'test-e2e-siblings', projectRoot: '/workspace',
    workingTree: treeOf({ [SIB_A]: SIB_CONTENT, [SIB_B]: SIB_CONTENT, [SIB_C]: linesText(SIB_C_LINES) }, CC_HOME),
  });
  const { server, stopTimers } = composed.handle;
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  try { await fn(port, composed.watcher, composed); } finally { stopTimers(); await composed.teardown(); }
}

async function withServer(fn) {
  const composed = composeForTranscript({
    transcriptPath: writeMeasuredTranscript({ steps: 10, paths: [BIG, SMALL], content: BIG_CONTENT }),
    sessionId: 'test-e2e', projectRoot: '/workspace',
    workingTree: treeOf({ [BIG]: BIG_CONTENT, [SMALL]: BIG_CONTENT }, CC_HOME),
  });
  const { server, stopTimers } = composed.handle;
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  try { await fn(port, composed.watcher); } finally { stopTimers(); await composed.teardown(); }
}

const scoreOf = (port, scores) => fetch(`http://127.0.0.1:${port}/api/user-overrides`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ scores }),
});

test('Scoring a path at N changes bDefault which changes x/br in status', async () => {
  await withServer(async (port, w) => {
    const before = await (await fetch(`http://127.0.0.1:${port}/api/status`)).json();
    const bDefaultBefore = w.getBucketData().bDefault;

    // Take the big file out of the baseline
    const res = await scoreOf(port, { [BIG]: 'N' });
    assert.equal(res.status, 200);

    const bDefaultAfter = w.getBucketData().bDefault;
    assert.ok(bDefaultAfter < bDefaultBefore, `bDefault should decrease: ${bDefaultAfter} < ${bDefaultBefore}`);

    // `x` is read against the scored basis, so the identity has to hold on both sides of the score —
    // a disjunction over "something moved" would stay green if x silently switched to the unfiltered total.
    const after = await (await fetch(`http://127.0.0.1:${port}/api/status`)).json();
    assert.equal(before.bDefault, bDefaultBefore);
    assert.equal(after.bDefault, bDefaultAfter);
    for (const status of [before, after]) {
      assert.ok(Math.abs(status.x - status.L / status.bDefault) < 1e-9,
        `x must be L/bDefault: got ${status.x}, L=${status.L}, bDefault=${status.bDefault}`);
    }
    assert.ok(after.x > before.x, 'taking a resource out shrinks the basis, so x rises');
  });
});

test('Scoring the path at A again restores the original bDefault', async () => {
  await withServer(async (port, w) => {
    const bOriginal = w.getBucketData().bDefault;

    await scoreOf(port, { [BIG]: 'N' });
    assert.notEqual(w.getBucketData().bDefault, bOriginal);

    await scoreOf(port, { [BIG]: 'A' });
    assert.equal(w.getBucketData().bDefault, bOriginal);
  });
});

// A file that arrives beside paths scored at N is at A like any other, and a later write leaves the others as they were.
test('a new sibling of paths at N is at A, and a later score keeps the others', async () => {
  await withServerWithSiblings(async (port, w, composed) => {
    const tierOf = (path) => w.getBucketData().paths.find(row => row.path === path)?.tier ?? null;

    const res = await scoreOf(port, { [SIB_A]: 'N', [SIB_B]: 'N' });
    assert.equal(res.status, 200);
    assert.equal(tierOf(SIB_A), 'N');
    assert.equal(tierOf(SIB_B), 'N');

    // A THIRD file in the same directory arrives in the Source.
    composed.appendRows(readOf(SIB_C, 'zz'), { parentUuid: LAST_LEAF });
    assert.equal(tierOf(SIB_C), 'A', 'nothing infers a tier from the siblings');

    const applied = await scoreOf(port, { [SIB_C]: 'R' });
    assert.equal(applied.status, 200);
    assert.deepEqual([SIB_A, SIB_B, SIB_C].map(tierOf), ['N', 'N', 'R']);
  });
});
