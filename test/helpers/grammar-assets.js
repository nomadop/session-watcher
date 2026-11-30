// test/helpers/grammar-assets.js — the grammar assets a grammar bundle's provider hands the host (`dsh/src/symbol-grammars.js`), for the cases that mount the host over a fake context: the bytes of the WASM files this repository's devDependencies hold, and providers over them.
// The fixture bytes are the grammars the Claude Code build ships and each optional bundle carries unchanged, so a case that mounts the host over a fake context and one over the real packed bundle hand the host the same bytes.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const requireHere = createRequire(import.meta.url);

/** The asset names the host asks the JavaScript bundle's provider for. */
export const JS_ASSET = 'tree-sitter-javascript.wasm';
export const TS_ASSET = 'tree-sitter-typescript.wasm';
export const TSX_ASSET = 'tree-sitter-tsx.wasm';
export const PYTHON_ASSET = 'tree-sitter-python.wasm';

const PACKAGES = { [JS_ASSET]: 'tree-sitter-javascript', [TS_ASSET]: 'tree-sitter-typescript', [TSX_ASSET]: 'tree-sitter-typescript', [PYTHON_ASSET]: 'tree-sitter-python' };

/** The directory of this repository's installation of the npm package an asset comes from: the lockfile input the Claude Code build copies it from and each grammar bundle carries it from. */
export const upstreamDirOf = asset => dirname(requireHere.resolve(`${PACKAGES[asset]}/package.json`));

/** The bytes of one grammar WASM file of this repository's own installation, the grammars the Claude Code build ships. */
export const fixtureBytes = asset => readFileSync(join(upstreamDirOf(asset), asset));

/**
 * A grammar bundle's provider over `bytes`, a map of asset name to what `asset(name)` answers (a missing name rejects, as the bundle's own provider does for a name it does not carry).
 * `hold(name)` makes the answer for that asset wait for `release()`; `asked` lists each name asked, in order.
 */
export function fixtureProvider(bytes) {
  const asked = [];
  let gate = null;
  let open;
  return {
    asked,
    hold() { gate = new Promise((resolve) => { open = resolve; }); },
    release() { open(); },
    async asset(name) {
      asked.push(name);
      if (gate !== null) await gate;
      if (!Object.hasOwn(bytes, name)) throw new Error(`no asset ${name}`);
      return bytes[name];
    },
  };
}

/** The provider of the bundle of `group` (a row of `dsh/src/grammar-groups.js`) over this repository's own grammar files of the group's assets. */
export const groupProvider = group => fixtureProvider(Object.fromEntries(group.assets.map(asset => [asset, fixtureBytes(asset)])));

/** The bytes the JavaScript bundle's provider hands out in a case that mounts the host over a fake context: this repository's own grammar. */
export const javascriptBytes = () => fixtureBytes(JS_ASSET);

/** The ABI version the JavaScript grammar of this repository's devDependency states, and the one past it that the parser core does not take. */
const GRAMMAR_ABI = 15;
const REFUSED_ABI = 16;

/**
 * The grammar file `fixtureBytes(JS_ASSET)` with the ABI version its language header states raised to one the parser core does not take: the file still loads as a language (`Language.load`) and `Parser.setLanguage` refuses it. The header is the one place in the file that holds that version followed by the grammar's own symbol, alias, token, external token and state counts; a file with no such place or with several is no fixture of this.
 * What the bytes do under the core is for the case that uses them to show.
 */
export function abiRejectedBytes() {
  const bytes = Buffer.from(fixtureBytes(JS_ASSET));
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const offsets = [];
  for (let at = 0; at + 24 <= bytes.length; at += 1) {
    if (view.getUint32(at, true) !== GRAMMAR_ABI) continue;
    if ([1, 2, 3, 4, 5].every(count => view.getUint32(at + 4 * count, true) > 0 && view.getUint32(at + 4 * count, true) < 100_000)) offsets.push(at);
  }
  if (offsets.length !== 1) throw new Error(`the grammar file holds ${offsets.length} language headers of ABI ${GRAMMAR_ABI}, not one`);
  bytes.writeUInt32LE(REFUSED_ABI, offsets[0]);
  return new Uint8Array(bytes);
}
