// The source CLI evaluates `bin/cli.js` and `bin/replay-server.js` only when a command runs: `--help` and `--version` stay on `bin/session-watcher.js` and `lib/parse-args.js`, and `replay` loads both and runs them to the dashboard header, the positive control that the recorded module URLs would show them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { claudeCodeGrammarSource } from './helpers/grammar-fixture.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const ENTRY = join(ROOT, 'bin', 'session-watcher.js');
const PRELOAD = join(ROOT, 'test', 'helpers', 'module-load-log.js');
const CLI_URL = pathToFileURL(join(ROOT, 'bin', 'cli.js')).href;
const REPLAY_SERVER_URL = pathToFileURL(join(ROOT, 'bin', 'replay-server.js')).href;

const makeScratch = () => realpathSync(mkdtempSync(join(tmpdir(), 'sw-module-load-')));
/** A scratch directory that the case removes when it ends. */
const scratch = (t) => {
  const dir = makeScratch();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const loadedOf = log => (existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean) : []);
const envOf = (dir, log) => ({ PATH: process.env.PATH, HOME: dir, TERM: 'dumb', CI: '1', SW_MODULE_LOAD_LOG: log });

for (const [flag, expected] of [['--help', 'Usage: session-watcher'], ['--version', 'dev']]) {
  test(`source CLI \`${flag}\` evaluates neither bin/cli.js nor bin/replay-server.js`, (t) => {
    const dir = scratch(t);
    const log = join(dir, 'loaded.log');
    const result = spawnSync(process.execPath, ['--import', PRELOAD, ENTRY, flag], { cwd: dir, env: envOf(dir, log), encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    assert.ok(result.stdout.includes(expected), `the command answered: ${result.stdout}`);
    const loaded = loadedOf(log);
    assert.ok(loaded.includes(pathToFileURL(ENTRY).href), 'the hook recorded the entry, so an absent module is absent from the process');
    assert.ok(!loaded.includes(CLI_URL), 'bin/cli.js was loaded');
    assert.ok(!loaded.includes(REPLAY_SERVER_URL), 'bin/replay-server.js was loaded');
  });
}

test('source CLI `replay` evaluates bin/cli.js and bin/replay-server.js: the dashboard header is printed, which only a started replay server reaches', async (t) => {
  const dir = makeScratch();
  const { project, source } = claudeCodeGrammarSource(dir);
  const transcript = join(dir, 'session.jsonl');
  writeFileSync(transcript, source);
  mkdirSync(join(dir, 'home'));
  const log = join(dir, 'loaded.log');
  const child = spawn(process.execPath, ['--import', PRELOAD, ENTRY, 'replay', transcript, '--speed', '100', '--no-open', '--port', '0'], {
    cwd: project, env: envOf(join(dir, 'home'), log), stdio: ['ignore', 'pipe', 'pipe'],
  });
  let exited = false;
  const closed = new Promise(resolve => child.once('close', () => { exited = true; resolve(); }));
  // One hook ends the child and waits for it before the directory it runs in goes, whichever way the case ends.
  t.after(async () => {
    if (!exited) child.kill('SIGKILL');
    await closed;
    rmSync(dir, { recursive: true, force: true });
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => { stdout += chunk; });
  child.stderr.on('data', (chunk) => { stderr += chunk; });

  const header = () => /Dashboard → http:\/\/127\.0\.0\.1:\d+/.test(stdout);
  for (let waited = 0; waited < 15_000 && !header() && !exited; waited += 100) await sleep(100);
  assert.ok(header(), `the CLI printed no dashboard header (exited: ${exited})\n${stdout}\n${stderr}`);
  const loaded = loadedOf(log);
  assert.ok(loaded.includes(CLI_URL), 'bin/cli.js was not loaded');
  assert.ok(loaded.includes(REPLAY_SERVER_URL), 'bin/replay-server.js was not loaded');
});
