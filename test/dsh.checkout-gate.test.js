// A host checkout that is configured (`SW_DSH_CHECKOUT`) is a promise of its built artifacts: the helpers that load them fail where one is missing, and skip only where none is configured.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { shippedEntrySkip } from './helpers/dsh-shipped-entry.js';

const MISSING = '/nonexistent/deepseek-harness-checkout';

test('the shipped-entry cases skip when no checkout is configured and fail where the one configured lacks the built entry loader', () => {
  assert.equal(typeof shippedEntrySkip(undefined), 'string');
  assert.equal(typeof shippedEntrySkip(''), 'string');
  assert.throws(() => shippedEntrySkip(MISSING), /names no packages\/boot\/app-boot\/lib\/index\.js/);
});

test('the kit of the real host values throws on load when the configured checkout lacks an artifact, where an unset one leaves the double and no surface kit', () => {
  const load = checkout => spawnSync(process.execPath, [
    '--input-type=module', '-e',
    `const kit = await import(${JSON.stringify(new URL('./helpers/dsh-mode-kit.js', import.meta.url).href)}); console.log(JSON.stringify([kit.REAL_KIT, kit.SURFACE_KIT]));`,
  ], { encoding: 'utf8', env: { PATH: process.env.PATH, ...checkout === undefined ? {} : { SW_DSH_CHECKOUT: checkout } }, cwd: fileURLToPath(new URL('..', import.meta.url)) });
  const configured = load(MISSING);
  assert.notEqual(configured.status, 0);
  assert.match(configured.stderr, /SW_DSH_CHECKOUT names no built packages\/core\/session-store\/lib\/index\.js/);
  const unset = load(undefined);
  assert.equal(unset.status, 0, unset.stderr);
  assert.equal(unset.stdout.trim(), '[false,null]');
});
