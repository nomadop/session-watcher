// test/helpers/cold-package.js — a built package copied outside the repository, so a cold process resolves nothing from the repository's `node_modules` but what the copy is given as its own dependencies.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO = realpathSync(fileURLToPath(new URL('../..', import.meta.url)));

/** The grammar WASM the packaged plugins ship beside their bundle. */
export const JS_GRAMMAR = 'tree-sitter-javascript.wasm';
export const PYTHON_GRAMMAR = 'tree-sitter-python.wasm';

/** What the Claude Code symbol loader resolves through the package layout when a WASM file is not beside the bundle. */
const NPM_FALLBACKS = [
  'web-tree-sitter/web-tree-sitter.wasm', 'tree-sitter-javascript/package.json', 'tree-sitter-typescript/package.json', 'tree-sitter-python/package.json',
];

/**
 * A fresh directory under the system temp directory holding a copy of each of `entries` (`{ from, to }`, `from` relative to the repository), removed with the case; `omit` names files left out of the copy wherever they sit.
 * `installed` names packages of the repository's own installation that the copy is given under its own `node_modules`, as an installer gives a package its dependencies: they resolve from the copy, and nothing else of `NPM_FALLBACKS` does.
 * The directory must be outside the repository and none of `NPM_FALLBACKS` but the installed may resolve from it, so a package that lacks a file cannot find it from the repository's own `node_modules`.
 * @returns {string} the copy's root, real path
 */
export function copyColdPackage(t, entries, { omit = [], installed = [] } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'sw-cold-')));
  t.after(() => { rmSync(root, { recursive: true, force: true }); });
  assert.ok(relative(REPO, root).startsWith(`..${sep}`), `${root} sits inside the repository`);
  for (const { from, to } of entries) {
    mkdirSync(join(root, to, '..'), { recursive: true });
    cpSync(join(REPO, from), join(root, to), { recursive: true, filter: source => !omit.includes(source.split(sep).at(-1)) });
  }
  for (const name of installed) {
    mkdirSync(join(root, 'node_modules', name, '..'), { recursive: true });
    cpSync(join(REPO, 'node_modules', name), join(root, 'node_modules', name), { recursive: true });
  }
  for (const specifier of NPM_FALLBACKS) {
    const probe = spawnSync(process.execPath, ['-e', `process.stdout.write(require.resolve(${JSON.stringify(specifier)}))`], { cwd: root, encoding: 'utf8' });
    if (installed.includes(specifier.split('/')[0])) {
      assert.equal(probe.status, 0, `${specifier} does not resolve from the copy that was given it`);
      assert.ok(realpathSync(probe.stdout).startsWith(join(root, 'node_modules', sep)), `${specifier} resolves from outside the copy: ${probe.stdout}`);
    } else {
      assert.notEqual(probe.status, 0, `${specifier} resolves from the copy, so a missing grammar file could be found through the package layout`);
    }
  }
  return root;
}
