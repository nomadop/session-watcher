// The TypeScript and TSX grammars of Session Watcher, as an optional Host bundle: it provides the two WASM files the host asks for as bytes and does nothing else. It imports no Session Watcher package and no DSH package, so mounting it can fail only on these files.
// The grammar files sit in this package's `dist/`, copied by the build from the lockfile input the Claude Code build ships (`scripts/grammar-bundles.js`), and each is read when the host asks, never at startup: a package whose file is missing or damaged mounts all the same, and the host, which validates what it is handed, tells the owner. The service name and the file names are the host's own words (`dsh/src/grammar-groups.js` of Session Watcher).
import { readFile } from 'node:fs/promises';

const SERVICE = 'sessionWatcherGrammarTypescript';
const ASSETS = ['tree-sitter-typescript.wasm', 'tree-sitter-tsx.wasm'];

export function apply(ctx) {
  ctx.provide(SERVICE, {
    /** The bytes of the grammar file `name`; rejects for a name this bundle does not carry and for a file it cannot read. */
    async asset(name) {
      if (!ASSETS.includes(name)) throw new Error(`this bundle carries no asset ${name}`);
      return readFile(new URL(`./dist/${name}`, import.meta.url));
    },
  });
}
