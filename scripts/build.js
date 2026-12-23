import { build } from 'esbuild';
import { cpSync, rmSync, mkdirSync, chmodSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { GRAMMAR_GROUPS } from '../dsh/src/grammar-groups.js';
import { WASM_SOURCES, writeGrammarBundles } from './grammar-bundles.js';
import { lingoLicenses } from './lingo-licenses.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
const DIST = join(ROOT, 'dist');

// Clean previous build (prevents stale files from lingering after source deletions)
rmSync(DIST, { recursive: true, force: true });
mkdirSync(join(DIST, 'hooks'), { recursive: true });

// CJS→ESM shim: express and its deps use require() internally; esbuild's ESM
// output wraps them in a __require2 helper that fails at runtime unless a real
// `require` function exists.  We inject createRequire at the top of the bundle.
const REQUIRE_SHIM = "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);";

// `node:sqlite` read where the module that imports it is first evaluated, not linked at the head of the bundle: a bundle that imports
// that module dynamically starts, and can say why it stops, on a Node that has no `node:sqlite`.
const lazySqlite = {
  name: 'lazy-sqlite',
  setup(b) {
    b.onResolve({ filter: /^node:sqlite$/ }, args => (args.namespace === 'lazy-sqlite'
      ? { path: args.path, external: true }
      : { path: args.path, namespace: 'lazy-sqlite' }));
    b.onLoad({ filter: /.*/, namespace: 'lazy-sqlite' }, () => ({ contents: "module.exports = require('node:sqlite');", loader: 'js' }));
  },
};

// The Mod's tool schemas as data: `hooks/tool-schemas.js` runs here, and the bundle holds what it exports.
const toolSchemas = {
  name: 'tool-schemas',
  setup(b) {
    b.onLoad({ filter: /[\\/]hooks[\\/]tool-schemas\.js$/ }, async ({ path }) => {
      const { TOOL_INPUT_SCHEMAS } = await import(pathToFileURL(path).href);
      return { contents: `export const TOOL_INPUT_SCHEMAS = ${JSON.stringify(TOOL_INPUT_SCHEMAS)};`, loader: 'js' };
    });
  },
};

// The `//!` lines esbuild keeps as a legal comment: the text at `path` verbatim, under a line naming the code of the bundle it covers and what the text is to it.
const noticeOf = (what, path, relation = 'is under this license') => [
  `//! The code of ${what} bundled in this file ${relation}:`,
  ...readFileSync(path, 'utf8').trimEnd().split('\n').map(line => (line ? `//! ${line}` : '//!')),
].join('\n');

// Shared esbuild options: bundle all deps, keep Node built-ins external; the metafile tells `lingoLicenses` which bundle holds the compiled Lingo
const shared = {
  bundle: true,
  metafile: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  external: ['node:*'],
  plugins: [lingoLicenses],
};

async function main() {
  // 1. Bundle index.js (MCP entry — invoked via "node <path>", shebang optional)
  // __CLI_BUNDLE__ = true → server.js's CLI entry guard is dead-code-eliminated,
  // preventing the standalone-server path from firing inside the standalone SW MCP's process.
  await build({
    ...shared,
    entryPoints: [join(ROOT, 'index.js')],
    outfile: join(DIST, 'index.js'),
    banner: { js: REQUIRE_SHIM },
    define: {
      '__CLI_BUNDLE__': 'true',
    },
  });

  // 1b. Bundle owner.js (the owner the Claude Code Mod opens), server.js's CLI entry guard eliminated as above.
  await build({
    ...shared,
    plugins: [...shared.plugins, lazySqlite],
    entryPoints: [join(ROOT, 'owner.js')],
    outfile: join(DIST, 'owner.js'),
    banner: { js: REQUIRE_SHIM },
    define: {
      '__CLI_BUNDLE__': 'true',
    },
  });

  // 1c. Bundle hooks/register.js (the Claude Code Mod). It runs in the host's plugin environment, not in Node: a Node built-in it imported
  // would fail the build here.
  await build({
    bundle: true,
    platform: 'neutral',
    format: 'esm',
    target: 'node22',
    entryPoints: [join(ROOT, 'hooks', 'register.js')],
    outfile: join(DIST, 'hooks', 'register.js'),
    plugins: [toolSchemas],
  });

  // 2. Copy static assets
  cpSync(join(ROOT, 'public'), join(DIST, 'public'), { recursive: true });

  // 2b. Copy tree-sitter WASM files (not bundleable by esbuild)
  for (const [src, dest] of WASM_SOURCES)
    cpSync(join(ROOT, 'node_modules', src), join(DIST, dest));

  // 2c. The optional DSH grammar bundles (`dsh/grammars/<group>/dist/`) carry the same files of their own group, with the upstream license, from the same list.
  writeGrammarBundles(ROOT, GRAMMAR_GROUPS);

  // 3. Bundle bin/session-watcher.js (CLI — single file, includes bin/cli.js + bin/replay-server.js)
  // esbuild inlines the dynamic import('./cli.js') → one self-contained bundle.
  // __PKG_VERSION__ injected at build time — no runtime package.json read.
  // __CLI_BUNDLE__ = true → server.js's isMain guard is dead-code-eliminated (D2 fix).
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  await build({
    ...shared,
    entryPoints: [join(ROOT, 'bin', 'session-watcher.js')],
    outfile: join(DIST, 'bin', 'session-watcher.js'),
    banner: { js: '#!/usr/bin/env node\n' + REQUIRE_SHIM },
    minifySyntax: true,
    define: {
      '__PKG_VERSION__': JSON.stringify(pkg.version),
      '__CLI_BUNDLE__': 'true',
    },
  });


  // 4. Ensure executables have +x
  chmodSync(join(DIST, 'index.js'), 0o755);
  chmodSync(join(DIST, 'owner.js'), 0o755);
  chmodSync(join(DIST, 'bin', 'session-watcher.js'), 0o755);

  // 5. Bundle the DSH host plugin beside the Claude Code plugin (dsh/dist/).
  // The DSH packages stay external: the profile's runtime resolution supplies them to a linked directory by peer name. So does the parser, `web-tree-sitter`, which the package declares as a dependency at one exact version and which locates its own core WASM: the host entry carries no WASM file, the grammars arriving from the optional bundles (`dsh/grammars/`).
  const DSH_DIST = join(ROOT, 'dsh', 'dist');
  rmSync(DSH_DIST, { recursive: true, force: true });
  // The host entry bundles the JSON recovery library (`ai-json-repair`) with the packages of its closure that the bundle holds; each license text goes with its code as the vendored adapter's does below.
  const hostNotices = ['ai-json-repair', 'ajv', 'fast-deep-equal', 'fast-uri', 'json-schema-traverse']
    .map(name => noticeOf(`the npm package ${name}`, join(ROOT, 'node_modules', name, 'LICENSE'))).join('\n');
  await build({
    ...shared,
    external: ['node:*', '@deepseek-ai/*', 'web-tree-sitter'],
    entryPoints: [join(ROOT, 'dsh', 'src', 'index.js')],
    outfile: join(DSH_DIST, 'index.js'),
    banner: { js: `${hostNotices}\n${REQUIRE_SHIM}` },
  });
  // The dormant opt-in pi-ai adapter entry (`dsh/vendor/dsh-llm-pi-ai`): a separate artifact, so the host entry never loads it. Its pi-ai SDK imports stay external beside the DSH packages.
  // The upstream MIT notice must accompany the bundled upstream code, and the vendor directory is outside the package's `files`: the artifact carries the vendored LICENSE verbatim, as `//!` legal-comment lines.
  const piAiNotice = noticeOf('the DeepSeek Harness plugin @deepseek-ai/dsh-llm-pi-ai', join(ROOT, 'dsh', 'vendor', 'dsh-llm-pi-ai', 'LICENSE'));
  await build({
    ...shared,
    external: ['node:*', '@deepseek-ai/*', '@earendil-works/*'],
    entryPoints: [join(ROOT, 'dsh', 'src', 'pi-ai-index.js')],
    outfile: join(DSH_DIST, 'pi-ai-index.js'),
    banner: { js: `${piAiNotice}\n${REQUIRE_SHIM}` },
  });
  // The companion bundle package (`dsh/carrier-cache/`) carries the same adapter: the artifact is compiled once, notice included, and mirrored, so the two publishable packages ship one file.
  const COMPANION_DIST = join(ROOT, 'dsh', 'carrier-cache', 'dist');
  rmSync(COMPANION_DIST, { recursive: true, force: true });
  mkdirSync(COMPANION_DIST, { recursive: true });
  cpSync(join(DSH_DIST, 'pi-ai-index.js'), join(COMPANION_DIST, 'pi-ai-index.js'));
  cpSync(join(ROOT, 'skills'), join(DSH_DIST, 'skills'), { recursive: true });

  // 6. Bundle the DSH client half (dsh/dist/client.js), the Web UI's view.
  // The browser loads the artifact as a classic script, so it is CJS inside the loader call: the factory's `require`
  // is bound to the Web UI's seed table, which supplies React, react-dom and the UI primitives; the sheets enter as text.
  // The elements' Chart seam is the page global on the dashboard; here its body becomes the bundled `chart.js/auto`.
  const dshPkg = JSON.parse(readFileSync(join(ROOT, 'dsh', 'package.json'), 'utf8'));
  const redirectChart = {
    name: 'redirect-chart',
    setup(b) {
      // onLoad filters match the resolved path; onResolve would see the importer's relative specifier.
      b.onLoad({ filter: /[\\/]public[\\/]lib[\\/]chart\.js$/ }, () => ({
        contents: "export { default } from 'chart.js/auto';", loader: 'js',
      }));
    },
  };
  await build({
    entryPoints: [join(ROOT, 'dsh', 'src', 'client', 'index.js')],
    outfile: join(DSH_DIST, 'client.js'),
    bundle: true,
    platform: 'browser',
    format: 'cjs',
    target: 'es2022',
    external: ['react', 'react/jsx-runtime', 'react-dom', 'react-dom/client', '@deepseek-ai/dsh-client-ui-primitives'],
    loader: { '.css': 'text' },
    banner: { js: `window.__ModuleLoader__.load({ id: ${JSON.stringify(dshPkg.name)}, factory: (require) => { var module = { exports: {} }; var exports = module.exports;` },
    footer: { js: 'return module.exports; } });' },
    plugins: [redirectChart],
  });

  console.log('Build complete → dist/, dsh/dist/, dsh/carrier-cache/dist/, dsh/grammars/*/dist/');
}

main().catch(e => { console.error(e); process.exit(1); });
