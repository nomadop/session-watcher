// The Claude Code plugin as built, copied outside the repository and started cold (no preload): its owner loads the packaged grammar the first measured point that holds a file needs, a package that lacks the Python grammar file included, so a file valued at R reads by its tree; a package that lacks the JavaScript grammar file serves its owner with that file valued as one with no tree, naming the grammar in its diagnostic.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

import { copyColdPackage, JS_GRAMMAR, PYTHON_GRAMMAR } from './helpers/cold-package.js';
import { CLAUDE_ASCII_PER_TOKEN, claudeCodeGrammarSource, FIRST_STOCK, grammarCounts } from './helpers/grammar-fixture.js';

const waitFor = async (predicate, timeoutMs = 15_000) => {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await predicate();
    if (value) return value;
    if (Date.now() > deadline) return null;
    await sleep(100);
  }
};

// A home with the project's one file and a Source whose first call reads it.
function sandbox() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'sw-cold-cc-')));
  const { project, file, source } = claudeCodeGrammarSource(dir);
  const stateDir = join(dir, 'state');
  mkdirSync(stateDir, { recursive: true });
  const projects = join(dir, '.claude', 'projects', 'enc');
  mkdirSync(projects, { recursive: true });
  const sessionId = `cold-${Date.now()}`;
  writeFileSync(join(projects, `${sessionId}.jsonl`), source);
  return {
    dir, project, file, sessionId, stateFile: join(stateDir, `${sessionId}.json`),
    env: { SW_STATE_DIR: stateDir, CLAUDE_CODE_SESSION_ID: sessionId, HOME: dir, SW_NO_OPEN: '1' },
  };
}

// The built entry of the copy, started with nothing of the developer's environment and no preload.
function startOwner(box, copy) {
  const child = spawn(process.execPath, [join(copy, 'dist', 'index.js')], {
    cwd: box.project, env: { PATH: process.env.PATH, ...box.env }, stdio: ['pipe', 'pipe', 'pipe'],
  });
  const output = { stderr: '' };
  child.stderr.on('data', (chunk) => { output.stderr += chunk; });
  const exit = new Promise(resolve => child.once('exit', code => resolve(code)));
  return { child, output, exit };
}

test('the packaged owner starts cold without a Python grammar: the first point that holds the file reads R at the baseline the text of its tree prices, and A at the rows held', async (t) => {
  const copy = copyColdPackage(t, [{ from: 'dist', to: 'dist' }], { omit: [PYTHON_GRAMMAR] });
  assert.equal(existsSync(join(copy, 'dist', PYTHON_GRAMMAR)), false, 'the copy holds no Python grammar');
  const box = sandbox();
  const owner = startOwner(box, copy);
  t.after(() => { try { owner.child.kill('SIGKILL'); } catch { /* gone */ } });

  const port = await waitFor(() => existsSync(box.stateFile) && JSON.parse(readFileSync(box.stateFile, 'utf8')).port);
  assert.ok(port, `the owner published no port\n${owner.output.stderr}`);
  const base = `http://127.0.0.1:${port}`;
  const bDefaultAt = async (tier) => {
    const scored = await fetch(`${base}/api/user-overrides`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ scores: { [box.file]: tier } }),
    });
    assert.equal(scored.status, 200, await scored.text());
    const points = await (await fetch(`${base}/api/history`)).json();
    assert.equal(points.length, 2, 'one point per call of the Source');
    // The first call holds nothing, so its baseline is the stock it opened with whatever the tier; the file enters at the second.
    assert.equal(points[0].bDefault, FIRST_STOCK, `the opening baseline at ${tier}`);
    return points[1].bDefault;
  };

  const counts = grammarCounts(box.file, CLAUDE_ASCII_PER_TOKEN, '\t');
  const atR = await bDefaultAt('R');
  const atA = await bDefaultAt('A');
  assert.ok(Math.abs(atR - (FIRST_STOCK + counts.treeR)) < 1e-6, `R: ${atR} is not ${FIRST_STOCK + counts.treeR}`);
  assert.ok(Math.abs(atA - (FIRST_STOCK + counts.A)) < 1e-6, `A: ${atA} is not ${FIRST_STOCK + counts.A}`);
});

test('a package without the JavaScript grammar file serves its owner with the file valued as one with no tree, and reports the grammar that did not load', async (t) => {
  const copy = copyColdPackage(t, [{ from: 'dist', to: 'dist' }], { omit: [JS_GRAMMAR] });
  assert.equal(existsSync(join(copy, 'dist', JS_GRAMMAR)), false, 'the copy holds no JavaScript grammar');
  assert.equal(existsSync(join(copy, 'dist', PYTHON_GRAMMAR)), true, 'the other grammars stay, so the grammar named is the one left out');
  const box = sandbox();
  const owner = startOwner(box, copy);
  t.after(() => { try { owner.child.kill('SIGKILL'); } catch { /* gone */ } });

  const port = await waitFor(() => existsSync(box.stateFile) && JSON.parse(readFileSync(box.stateFile, 'utf8')).port);
  assert.ok(port, `the owner published no port\n${owner.output.stderr}`);
  const base = `http://127.0.0.1:${port}`;
  const bDefaultAt = async (tier) => {
    const scored = await fetch(`${base}/api/user-overrides`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ scores: { [box.file]: tier } }),
    });
    assert.equal(scored.status, 200, await scored.text());
    const points = await (await fetch(`${base}/api/history`)).json();
    assert.equal(points.length, 2, 'one point per call of the Source');
    return points[1].bDefault;
  };
  const counts = grammarCounts(box.file, CLAUDE_ASCII_PER_TOKEN, '\t');
  const atR = await bDefaultAt('R');
  assert.ok(Math.abs(atR - (FIRST_STOCK + counts.truncatedR)) < 1e-6, `R: ${atR} is not the head of the lines, ${FIRST_STOCK + counts.truncatedR}`);
  assert.match(owner.output.stderr, /\[file-valuation\] grammar_load_failed: \.js: .*tree-sitter-javascript\.wasm/);
  assert.equal(owner.child.exitCode, null, 'the owner keeps running');
});
