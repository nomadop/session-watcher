// test/helpers/dsh-shipped-entry.js — the isolated runtime-resolution rig of the shipped host entry: one scenario of a child script in a fresh Node process whose home, Harness home and temp directory sit in a fixture, over a temporary profile that links this repository's DSH package.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = fileURLToPath(new URL('../..', import.meta.url));
const APP_BOOT = 'packages/boot/app-boot/lib/index.js';

/** Why the shipped-entry cases skip when no checkout is configured, or false. A configured checkout that lacks the built entry loader fails where this is called, never skips. */
export function shippedEntrySkip(checkout) {
  if (!checkout) return 'SW_DSH_CHECKOUT is unset';
  if (!existsSync(join(checkout, APP_BOOT))) throw new Error(`SW_DSH_CHECKOUT names no ${APP_BOOT}; build the checkout or unset it`);
  return false;
}

// A fixture directory holding the home, the Harness home and the temp directory a child process starts with, and a temporary profile whose `node_modules` links the DSH package at `packageDir`, this repository's unless a case hands a copy, and whose `load.js` imports it by name from inside the profile.
function shippedFixture(t, packageDir) {
  const root = mkdtempSync(join(tmpdir(), 'sw-dsh-shipped-'));
  t.after(() => { rmSync(root, { recursive: true, force: true }); });
  const profile = join(root, 'profile');
  for (const path of ['home', 'dsh-home', 'tmp', join('profile', 'node_modules', '@nomadop')]) mkdirSync(join(root, path), { recursive: true });
  symlinkSync(packageDir, join(profile, 'node_modules', '@nomadop', 'session-watcher-dsh'), 'dir');
  writeFileSync(join(profile, 'package.json'), JSON.stringify({
    name: 'sw-shipped-fixture-profile', private: true, type: 'module',
    dependencies: { '@nomadop/session-watcher-dsh': '*' },
    dsh: { profile: { bundles: ['@nomadop/session-watcher-dsh'] } },
  }));
  writeFileSync(join(profile, 'load.js'), [
    "export const loadEntry = () => import('@nomadop/session-watcher-dsh');",
    "export const loadPiAiEntry = () => import('@nomadop/session-watcher-dsh/pi-ai');",
    '',
  ].join('\n'));
  return { root, profile };
}

// The scenarios of a child script, `dsh-shipped-entry-child.js` unless `child` names another under this directory, each in a fresh Node process, one after the other over one fixture, so that a later process starts on what an earlier one left under `DSH_HOME`: its `HOME`, `DSH_HOME` and `TMPDIR` are inside the fixture before anything is imported, beside the fixture-only variables `env` adds; a scenario that fails an assertion fails the case with the child's stderr, and what a child writes to stdout is the case's diagnostic.
export function runShippedScenarios(t, scenarios, checkout, { child = 'dsh-shipped-entry-child.js', timeout = 60_000, env = {}, packageDir = join(REPO, 'dsh') } = {}) {
  assert.ok(existsSync(join(packageDir, 'dist', 'index.js')), `${join(packageDir, 'dist', 'index.js')} is not built; run node scripts/build.js`);
  const { root, profile } = shippedFixture(t, packageDir);
  return scenarios.map((scenario) => {
    const result = spawnSync(process.execPath, [fileURLToPath(new URL(`./${child}`, import.meta.url)), scenario], {
      encoding: 'utf8',
      timeout,
      env: {
        PATH: process.env.PATH,
        HOME: join(root, 'home'),
        DSH_HOME: join(root, 'dsh-home'),
        TMPDIR: join(root, 'tmp'),
        SW_DSH_CHECKOUT: checkout,
        SW_FIXTURE_PROFILE: profile,
        SW_FIXTURE_IMPORTER: join(profile, 'load.js'),
        ...env,
      },
    });
    assert.equal(result.status, 0, `scenario ${scenario} exited ${result.status} (${result.signal})\n${result.stderr}`);
    if (result.stdout.length > 0) t.diagnostic(result.stdout.trimEnd());
    return result;
  });
}

// One scenario of a child script in a fresh process over a fixture of its own (`runShippedScenarios`).
export const runShippedScenario = (t, scenario, checkout, options) => runShippedScenarios(t, [scenario], checkout, options)[0];
