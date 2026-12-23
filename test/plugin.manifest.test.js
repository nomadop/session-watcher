import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, mkdtempSync, cpSync, rmSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

test('plugin: .claude-plugin/plugin.json has required fields', () => {
  const p = join(ROOT, '.claude-plugin', 'plugin.json');
  assert.ok(existsSync(p), '.claude-plugin/plugin.json exists');
  const m = JSON.parse(readFileSync(p, 'utf8'));
  assert.equal(m.name, 'session-watcher');
  assert.match(m.version, /^\d+\.\d+\.\d+$/);
  assert.ok(m.description.length > 10, 'description is meaningful');
  assert.equal(m.repository, 'https://github.com/nomadop/session-watcher');
});

test('plugin: .claude-plugin/marketplace.json declares this plugin', () => {
  const p = join(ROOT, '.claude-plugin', 'marketplace.json');
  assert.ok(existsSync(p), '.claude-plugin/marketplace.json exists');
  const m = JSON.parse(readFileSync(p, 'utf8'));
  assert.equal(typeof m.name, 'string');
  assert.ok(Array.isArray(m.plugins), 'plugins array exists');
  const entry = m.plugins.find(pl => pl.name === 'session-watcher');
  assert.ok(entry, 'session-watcher listed in plugins');
});

// The host hands `register` the manifest's default where nothing is saved.
test('plugin: with nothing saved the periodic calibration is on and the automatic handoff off', () => {
  const { userConfig } = JSON.parse(readFileSync(join(ROOT, '.claude-plugin', 'plugin.json'), 'utf8'));
  assert.equal(userConfig.bucketScoreCalibration.default, true);
  assert.equal(userConfig.autoHandoff.default, false);
});

test('plugin: plugin.json declares no MCP server, the Mod registering the tools', () => {
  const m = JSON.parse(readFileSync(join(ROOT, '.claude-plugin', 'plugin.json'), 'utf8'));
  assert.equal(m.mcpServers, undefined);
});

test('plugin: hooks/hooks.json loads the built Mod and declares no command hook', () => {
  const m = JSON.parse(readFileSync(join(ROOT, 'hooks', 'hooks.json'), 'utf8'));
  assert.deepEqual(m.modules, ['../dist/hooks/register.js']);
  assert.equal(m.hooks, undefined);
});

// The host refuses `$.command.register` for a name a skill of the plugin has, and then registers none of the Mod's commands.
test('plugin: skills/ holds no sw-load, the command the Mod registers', () => {
  assert.ok(!existsSync(join(ROOT, 'skills', 'sw-load')));
});

test('plugin: version consistency across plugin.json and package.json', () => {
  const pluginV = JSON.parse(readFileSync(join(ROOT, '.claude-plugin', 'plugin.json'), 'utf8')).version;
  const pkgV = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version;
  assert.equal(pluginV, pkgV, 'plugin.json version must equal package.json version');
});

test('plugin: dist/ contains bundled entry points', () => {
  assert.ok(existsSync(join(ROOT, 'dist', 'index.js')), 'dist/index.js exists');
  assert.ok(existsSync(join(ROOT, 'dist', 'hooks', 'register.js')), 'dist/hooks/register.js exists');
  assert.ok(existsSync(join(ROOT, 'dist', 'owner.js')), 'dist/owner.js exists');
  assert.ok(existsSync(join(ROOT, 'dist', 'public', 'index.html')), 'dist/public/index.html exists');
});

test('plugin: dist bundles are self-contained (no unbundled external imports)', () => {
  // Copy the entire dist/ tree to a temp dir outside the workspace so that Node's
  // ESM resolver cannot walk up to /workspace/node_modules.  An unbundled bare
  // import of express / @modelcontextprotocol / zod would then produce
  // ERR_MODULE_NOT_FOUND immediately on startup; a correctly-bundled one is silent.
  // WASM files live alongside the bundles, so relative URL references still resolve.
  // Bundles that start servers or wait on stdin are killed after 3 s — the
  // module-resolution check happens synchronously at module load, before any I/O.
  const tmp = mkdtempSync(join(tmpdir(), 'sw-bundle-'));
  try {
    cpSync(join(ROOT, 'dist'), join(tmp, 'dist'), { recursive: true });
    // index.js reaches its entrypoint guard here and builds a real store and state
    // file. Without a HOME and SW_STATE_DIR of its own it would land in the developer's live
    // ~/.session-watcher, and the SIGTERM below would run cleanup() and unlink the state file of
    // whichever session owns that id.
    const env = {
      PATH: process.env.PATH,
      HOME: join(tmp, 'home'),
      SW_STATE_DIR: join(tmp, 'state'),
      CLAUDE_CODE_SESSION_ID: 'bundle-probe',
      SW_NO_OPEN: '1',
    };
    // The Mod is imported, the host running it as a module and not as a process.
    const entries = {
      'index.js': [join(tmp, 'dist', 'index.js')],
      'owner.js': [join(tmp, 'dist', 'owner.js')],
      'hooks/register.js': ['--input-type=module', '-e', `await import(${JSON.stringify(pathToFileURL(join(tmp, 'dist', 'hooks', 'register.js')).href)});`],
    };
    for (const [rel, args] of Object.entries(entries)) {
      const result = spawnSync(process.execPath, args, { timeout: 3000, encoding: 'utf8', env });
      // A spawn that never reached module load proves nothing, so an absent stderr must not pass by
      // default: the only tolerated failure is the timeout that killing a live server produces.
      assert.ok(
        !result.error || result.error.code === 'ETIMEDOUT',
        `dist/${rel}: probe did not reach module load — ${result.error?.message}`,
      );
      const stderr = result.stderr || '';
      assert.ok(
        !/ERR_MODULE_NOT_FOUND|MODULE_NOT_FOUND|Cannot find package|Cannot find module/.test(stderr),
        `dist/${rel}: bundle must not fail with a module-resolution error\nstderr: ${stderr.slice(0, 500)}`,
      );
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
