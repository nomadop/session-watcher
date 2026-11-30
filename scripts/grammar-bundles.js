// scripts/grammar-bundles.js — the grammar files Session Watcher ships, from one list: the Claude Code build copies each next to its bundle (`scripts/build.js`), and each optional DSH grammar bundle (`dsh/grammars/<group>/`) carries its own group's under `dist/`, unchanged, with the license and the identity of the npm package they come from.
// Everything comes from this repository's lockfile inputs in `node_modules`: nothing is compiled or downloaded, and a release branch packs what is committed, so the artifacts are committed with the build that wrote them (`test/dsh.grammar-bundle-assets.test.js` holds them current).
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

/** `[the file under node_modules, the name it ships under]` of every tree-sitter WASM file. */
export const WASM_SOURCES = [
  ['web-tree-sitter/web-tree-sitter.wasm', 'web-tree-sitter.wasm'],
  ['tree-sitter-javascript/tree-sitter-javascript.wasm', 'tree-sitter-javascript.wasm'],
  ['tree-sitter-typescript/tree-sitter-typescript.wasm', 'tree-sitter-typescript.wasm'],
  ['tree-sitter-typescript/tree-sitter-tsx.wasm', 'tree-sitter-tsx.wasm'],
  ['tree-sitter-python/tree-sitter-python.wasm', 'tree-sitter-python.wasm'],
];

const sourceOf = (asset) => {
  const found = WASM_SOURCES.find(([, name]) => name === asset);
  if (found === undefined) throw new Error(`no lockfile input is listed for the grammar file ${asset}`);
  return found[0];
};

/** The text of `dist/NOTICE`: for each npm package the group's files come from, the files, the package's identity and repository, and its license verbatim. */
function noticeOf(root, sources) {
  const packages = new Map();
  for (const [source, asset] of sources) packages.set(dirname(source), [...packages.get(dirname(source)) ?? [], asset]);
  return [...packages].map(([dir, assets]) => {
    const { name, version, repository } = JSON.parse(readFileSync(join(root, 'node_modules', dir, 'package.json'), 'utf8'));
    const license = readFileSync(join(root, 'node_modules', dir, 'LICENSE'), 'utf8');
    return `${assets.join(', ')} ${assets.length === 1 ? 'is' : 'are'} copied unchanged from the npm package ${name}@${version} (${typeof repository === 'string' ? repository : repository.url}), which is under this license:\n\n${license.endsWith('\n') ? license : `${license}\n`}`;
  }).join('\n');
}

/**
 * The files of the `dist/` of the bundle of `group` (a row of `dsh/src/grammar-groups.js`), by name: each grammar file of the group's `assets` as the lockfile input has it, and `NOTICE`.
 * @returns {Map<string, Buffer>}
 */
export function grammarBundleFiles(root, group) {
  const sources = group.assets.map(asset => [sourceOf(asset), asset]);
  return new Map([
    ...sources.map(([source, asset]) => [asset, readFileSync(join(root, 'node_modules', source))]),
    ['NOTICE', Buffer.from(noticeOf(root, sources))],
  ]);
}

/** Writes each group's `dist/` under `root`, replacing what it held. */
export function writeGrammarBundles(root, groups) {
  for (const group of groups) {
    const dist = join(root, 'dsh', 'grammars', group.id, 'dist');
    rmSync(dist, { recursive: true, force: true });
    mkdirSync(dist, { recursive: true });
    for (const [name, bytes] of grammarBundleFiles(root, group)) writeFileSync(join(dist, name), bytes);
  }
}
