// The release path of the optional grammar bundles (JavaScript, TypeScript with TSX, Python), over the checkout `SW_DSH_CHECKOUT` names: the packages this working tree packs, served by a loopback registry that is transport only (`test/helpers/dsh-release-registry.js`), installed by the real pnpm through the plugin manager of a profile booted as the Harness boots one, the host's own `/session-watcher` channel, the Loader's own import and a real session whose watcher the host keeps (`test/helpers/dsh-grammar-release-child.js`). The bundles carry their grammar files themselves, so no grammar package is served; the parser core is a fixture unless `SW_DSH_UPSTREAM=1` takes the exact npm tarball from the public registry, integrity checked against `package-lock.json`, and each case reports which it ran on. A wrong, missing or refused grammar file is the bundle packed from this tree with that one file damaged. The cases skip only without the checkout.
import test from 'node:test';
import assert from 'node:assert/strict';

import { releaseSkip, runReleaseScenario } from './helpers/dsh-release-registry.js';

const CHECKOUT = process.env.SW_DSH_CHECKOUT;
const RELEASE = { skip: releaseSkip(CHECKOUT), timeout: 400_000 };
const run = (t, scenario) => runReleaseScenario(t, scenario, CHECKOUT, {
  child: 'dsh-grammar-release-child.js', timeout: 360_000, env: process.env.SW_DSH_UPSTREAM === undefined ? {} : { SW_DSH_UPSTREAM: process.env.SW_DSH_UPSTREAM },
});

test('a profile with the packed host and no grammar bundle values its files as ones with no tree and offers the exact package: only the owner\'s confirmation reaches the registry for the bundle, which carries its grammar file and depends on nothing, and installs unselected at its exact version and is then selected, after which the same watcher\'s next point and its selection are by the tree with the one grammar loaded once; switched off the next point is as with no tree again, the user\'s S and Markdown unchanged, and switched on again installs and loads nothing', RELEASE, (t) => {
  run(t, 'lifecycle');
});

test('the grammar file the installed bundle hands the host is the Claude Code build\'s and gives the structure model the baseline gives for the same texts, JSX included, and the host selects the same lines at R, S and B of each held file as the baseline does', RELEASE, (t) => {
  run(t, 'equivalence');
});

test('a first install that ends in no installed package is told as failed and selects nothing when the registry lacks the bundle, the files valued as with no tree, and the same confirmation succeeds once the registry has it', RELEASE, (t) => {
  run(t, 'install-failure');
});

test('a mounted bundle whose grammar file is no grammar is told with its reason and file, written as one line that names no path, and leaves the watcher live with the files valued as with no tree and the selection saved, the owner free to switch the bundle off', RELEASE, (t) => {
  const { stderr } = run(t, 'invalid-grammar');
  const lines = stderr.split('\n').filter(line => line.includes('grammar_asset_failed'));
  assert.equal(lines.length, 1);
  assert.match(lines[0], /^\[dsh-host\] grammar_asset_failed: javascript: asset-invalid tree-sitter-javascript\.wasm/);
  assert.equal(lines[0].includes('/'), false, 'the line names no path');
});

test('a profile that applies changes only at its next start saves the selection and answers restart-required with the files still valued as with no tree and the status saved on and pending, and a profile started with that saved state has the grammar standing, a switch off there saved off and the grammar still standing until the next start', RELEASE, (t) => {
  run(t, 'no-hmr');
});

test('a mounted bundle whose grammar file loads as a language the installed parser core refuses to set, its ABI outside the range the core takes, is told as an invalid grammar in one line that names no path, with the core alone showing the file is that, and leaves the watcher live with the files valued as with no tree', RELEASE, (t) => {
  const { stderr } = run(t, 'abi-rejected');
  const lines = stderr.split('\n').filter(line => line.includes('grammar_asset_failed'));
  assert.equal(lines.length, 1);
  assert.match(lines[0], /^\[dsh-host\] grammar_asset_failed: javascript: asset-invalid tree-sitter-javascript\.wasm/);
  assert.equal(lines[0].includes('/'), false, 'the line names no path');
});

test('a mounted bundle whose package lacks its grammar file is told as a file the bundle could not give, apart from one that is no grammar, with the file named in one line that names no path, and leaves the watcher live with the files valued as with no tree and the selection saved, the owner free to switch the bundle off', RELEASE, (t) => {
  const { stderr } = run(t, 'missing-asset');
  const lines = stderr.split('\n').filter(line => line.includes('grammar_asset_failed'));
  assert.equal(lines.length, 1);
  assert.match(lines[0], /^\[dsh-host\] grammar_asset_failed: javascript: asset-unreadable tree-sitter-javascript\.wasm/);
  assert.equal(lines[0].includes('/'), false, 'the line names no path');
});

test('a selected bundle whose entry the real Loader cannot start, failing as it is imported or as it mounts, is told by the manager as failed with the selection kept and by a status read of its own as a plugin that did not start rather than a restart to wait for, with nothing of the entry\'s own words told, and the owner can switch it off', RELEASE, (t) => {
  run(t, 'entry-failure');
});

test('the ranges a handoff prepared by the real tool keeps of files the user scored R, as a fresh session loads them with `/sw-load`, are the head of the lines of the JavaScript files while no grammar stands, their declarations while the confirmed grammar does, and the head of the lines again once it is switched off, Markdown and the user\'s R unchanged', RELEASE, (t) => {
  run(t, 'handoff');
});

test('a profile with the packed host and no grammar bundle offers every group at its own exact package, and the owner\'s confirmation of the TypeScript group alone reaches the registry for its bundle, which carries both grammar files, and no other group\'s, installing it unselected at its exact version and then selecting it: the same watcher\'s next points and its selection for .ts, .mts and .tsx are by the tree, as the baseline gives for the same texts, each grammar file loaded once, and switched off they are as with no tree again with the user\'s S and Markdown unchanged', RELEASE, (t) => {
  run(t, 'group-typescript');
});

test('the owner\'s confirmation of the Python group alone reaches the registry for its bundle, which carries its grammar file, and no other group\'s, installing it unselected at its exact version and then selecting it: the same watcher\'s next points and its selection for .py are by the tree, as the baseline gives for the same texts, the grammar file loaded once, and switched off they are as with no tree again with the user\'s S and Markdown unchanged', RELEASE, (t) => {
  run(t, 'group-python');
});

test('all three groups installed one confirmation at a time in one profile each ask the registry for their own bundle alone and stand together, each for its own extensions and equal to the baseline on the same texts, the one not installed valued as with no tree, and switching TypeScript off leaves JavaScript and Python standing', RELEASE, (t) => {
  run(t, 'mixed');
});

test('a TSX grammar file that is no grammar fails the whole TypeScript group with the file named in one line that names no path, so that .ts is valued as with no tree as .tsx is, while the JavaScript and Python groups installed beside it, Markdown and the watcher go on and the owner can switch the group off', RELEASE, (t) => {
  const { stderr } = run(t, 'tsx-failure');
  const lines = stderr.split('\n').filter(line => line.includes('grammar_asset_failed'));
  assert.equal(lines.length, 1);
  assert.match(lines[0], /^\[dsh-host\] grammar_asset_failed: typescript: asset-invalid tree-sitter-tsx\.wasm/);
  assert.equal(lines[0].includes('/'), false, 'the line names no path');
});
