// The DSH host as built, its package copied outside the repository as it ships (`dsh/package.json` and what its `files` lists) with its one dependency, the parser core, beside it, and linked into a temporary profile, mounted cold over the real packages of the checkout `SW_DSH_CHECKOUT` names: the package carries no grammar, so the grammar a host values by reaches it only as an optional bundle's provider does. With a provider mounted and validated before the first entry, the first entry rebuilds a stored Source that reads a JavaScript file and values it by its tree; with none, the same entry is live and values it as a file with no tree, with nothing failed for want of a grammar. Without the checkout the cases skip.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';

import hostPackage from '../dsh/package.json' with { type: 'json' };

import { runShippedScenario, shippedEntrySkip } from './helpers/dsh-shipped-entry.js';
import { copyColdPackage } from './helpers/cold-package.js';

const CHECKOUT = process.env.SW_DSH_CHECKOUT;
const SHIPPED = { skip: shippedEntrySkip(CHECKOUT), timeout: 120_000 };
// The package as it ships: its manifest and what the manifest's `files` lists.
const PACKAGE = ['package.json', ...hostPackage.files].map(entry => ({ from: join('dsh', entry), to: entry.replace(/\/$/, '') }));

const packaged = (t) => {
  const packageDir = copyColdPackage(t, PACKAGE, { installed: Object.keys(hostPackage.dependencies) });
  assert.deepEqual(readdirSync(join(packageDir, 'dist')).filter(file => file.endsWith('.wasm')), [], 'the copy carries no grammar file of its own');
  return packageDir;
};

test('the packaged host starts cold with its dependency and no grammar of its own, and with a grammar bundle\'s provider validated before it, the first entry rebuilds a stored Source that reads a JavaScript file: the first point that holds the file reads R at the baseline the text of its tree prices', SHIPPED, (t) => {
  runShippedScenario(t, 'cold-bundle', CHECKOUT, { child: 'dsh-grammars-child.js', timeout: 120_000, packageDir: packaged(t) });
});

test('the packaged host with no grammar bundle goes live for each persisted session it is asked about, values the file as one with no tree, offers nothing to install where the profile has no plugin manager, logs no error, and answers on', SHIPPED, (t) => {
  const result = runShippedScenario(t, 'cold-no-bundle', CHECKOUT, { child: 'dsh-grammars-child.js', timeout: 120_000, packageDir: packaged(t) });
  assert.equal(result.stderr.includes('frame_application_failed'), false);
});
