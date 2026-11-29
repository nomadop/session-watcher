// test/helpers/cold-package.js — a built package copied outside the repository, so a cold process resolves nothing from the repository's `node_modules`.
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

/** What the symbol loader resolves through the package layout when a WASM file is not beside the bundle. */
const NPM_FALLBACKS = [
  'web-tree-sitter/web-tree-sitter.wasm', 'tree-sitter-javascript/package.json', 'tree-sitter-typescript/package.json', 'tree-sitter-python/package.json',
];

/**
 * A fresh directory under the system temp directory holding a copy of each of `entries` (`{ from, to }`, `from` relative to the repository), removed with the case; `omit` names files left out of the copy wherever they sit.
 * The directory must be outside the repository and none of `NPM_FALLBACKS` may resolve from it, so a package that lacks a file cannot find it from the repository's own `node_modules`.
 * @returns {string} the copy's root, real path
 */
export function copyColdPackage(t, entries, { omit = [] } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'sw-cold-')));
  t.after(() => { rmSync(root, { recursive: true, force: true }); });
  assert.ok(relative(REPO, root).startsWith(`..${sep}`), `${root} sits inside the repository`);
  for (const { from, to } of entries) {
    mkdirSync(join(root, to, '..'), { recursive: true });
    cpSync(join(REPO, from), join(root, to), { recursive: true, filter: source => !omit.includes(source.split(sep).at(-1)) });
  }
  for (const specifier of NPM_FALLBACKS) {
    const probe = spawnSync(process.execPath, ['-e', `require.resolve(${JSON.stringify(specifier)})`], { cwd: root, encoding: 'utf8' });
    assert.notEqual(probe.status, 0, `${specifier} resolves from the copy, so a missing grammar file could be found through the package layout`);
  }
  return root;
}
