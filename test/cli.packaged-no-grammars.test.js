// The standalone CLI as built, copied outside the repository with none of the grammar WASM beside it: it takes no symbol port, so a Transcript Playback of a Source that reads a supported file still measures every point, the file valued at its A text, and playback refuses a score write.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

import { copyColdPackage } from './helpers/cold-package.js';
import { CLAUDE_ASCII_PER_TOKEN, claudeCodeGrammarSource, FIRST_STOCK, grammarCounts } from './helpers/grammar-fixture.js';

test('the packaged CLI replays a Source that reads a supported file with no grammar file beside it: every point is measured, the file at its A text, and a score write is refused', async (t) => {
  const copy = copyColdPackage(t, [{ from: 'dist/bin', to: 'dist/bin' }, { from: 'dist/public', to: 'dist/public' }]);
  assert.deepEqual(readdirSync(join(copy, 'dist')).filter(name => name.endsWith('.wasm')), [], 'the copy holds no grammar file');

  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'sw-cold-cli-')));
  const { project, file, source } = claudeCodeGrammarSource(dir);
  const transcript = join(dir, 'session.jsonl');
  writeFileSync(transcript, source);
  mkdirSync(join(dir, 'home'));

  const child = spawn(process.execPath, [join(copy, 'dist', 'bin', 'session-watcher.js'), 'replay', transcript, '--speed', '100', '--no-open'], {
    cwd: project, env: { PATH: process.env.PATH, HOME: join(dir, 'home'), TERM: 'dumb', CI: '1' }, stdio: ['pipe', 'pipe', 'pipe'],
  });
  t.after(() => { try { child.kill('SIGKILL'); } catch { /* gone */ } });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => { stdout += chunk; });
  child.stderr.on('data', (chunk) => { stderr += chunk; });

  let base = null;
  for (let waited = 0; base === null && waited < 15_000; waited += 100) {
    base = /http:\/\/127\.0\.0\.1:\d+/.exec(stdout)?.[0] ?? null;
    if (base === null) await sleep(100);
  }
  assert.ok(base, `the CLI served no URL\n${stdout}\n${stderr}`);
  let points = [];
  for (let waited = 0; points.length < 2 && waited < 15_000; waited += 100) {
    points = await (await fetch(`${base}/api/history`)).json();
    if (points.length < 2) await sleep(100);
  }
  assert.equal(points.length, 2, `the playback measured both calls\n${stderr}`);
  assert.equal(points[0].bDefault, FIRST_STOCK);
  // The file's default tier is A; its text, which is R's whole, shows every line, and it counts the rows held, which that text stands over.
  assert.ok(Math.abs(points[1].bDefault - (FIRST_STOCK + grammarCounts(file, CLAUDE_ASCII_PER_TOKEN, '\t').R)) < 1e-6, `the second point's baseline: ${points[1].bDefault}`);

  const refused = await fetch(`${base}/api/user-overrides`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ scores: { [file]: 'S' } }) });
  assert.equal(refused.status, 409);
  assert.equal((await refused.json()).error, 'replay_active');
});
