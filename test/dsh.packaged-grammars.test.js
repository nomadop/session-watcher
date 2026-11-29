// The DSH host as built, its package copied outside the repository as it ships (`dsh/package.json` and what its `files` lists) and linked into a temporary profile, mounted cold over the real packages of the checkout `SW_DSH_CHECKOUT` names: the first entry rebuilds a stored Source that reads a JavaScript file and the host loads that packaged grammar when the first point holding the file needs it, a copy that lacks the Python grammar file included, and a copy that lacks the JavaScript grammar file, which the package layout cannot supply either, fails the entry that needed it with the cause while the host goes on. Without the checkout the cases skip.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

import hostPackage from '../dsh/package.json' with { type: 'json' };

import { runShippedScenario, shippedEntrySkip } from './helpers/dsh-shipped-entry.js';
import { copyColdPackage, JS_GRAMMAR, PYTHON_GRAMMAR } from './helpers/cold-package.js';

const CHECKOUT = process.env.SW_DSH_CHECKOUT;
const SHIPPED = { skip: shippedEntrySkip(CHECKOUT), timeout: 120_000 };
// The package as it ships: its manifest and what the manifest's `files` lists.
const PACKAGE = ['package.json', ...hostPackage.files].map(entry => ({ from: join('dsh', entry), to: entry.replace(/\/$/, '') }));

test('the packaged host starts cold without a Python grammar and its first entry rebuilds a stored Source that reads a JavaScript file: the first point that holds the file reads S and R at the baselines their texts price, and they differ', SHIPPED, (t) => {
  const packageDir = copyColdPackage(t, PACKAGE, { omit: [PYTHON_GRAMMAR] });
  runShippedScenario(t, 'cold-positive', CHECKOUT, { child: 'dsh-grammars-child.js', timeout: 120_000, packageDir });
});

test('a package without the JavaScript grammar file fails the entry as frame_application_failed naming the grammar, writes no point, and the host and its other sessions answer on', SHIPPED, (t) => {
  const packageDir = copyColdPackage(t, PACKAGE, { omit: [JS_GRAMMAR] });
  const result = runShippedScenario(t, 'cold-negative', CHECKOUT, { child: 'dsh-grammars-child.js', timeout: 120_000, packageDir });
  assert.match(result.stderr, /\[dsh-host\] frame_application_failed: symbol grammars not loaded: tree-sitter-javascript\.wasm/);
  assert.equal(existsSync(join(packageDir, 'dist', JS_GRAMMAR)), false, 'the copy holds no JavaScript grammar');
});
