// dsh/src/grammar-groups.js — the optional grammar bundles Session Watcher knows, one per group of grammars, and the one place that names them.
// Each bundle is a thin Host bundle (`dsh/grammars/<group>/`) published and versioned on its own, which provides the service below with the WASM files its group needs; the host asks for them by the file names of `lib/symbol-outline.js`, and the Settings page installs only the bundle and version listed here.
import javascriptPackage from '../grammars/javascript/package.json' with { type: 'json' };
import typescriptPackage from '../grammars/typescript/package.json' with { type: 'json' };
import pythonPackage from '../grammars/python/package.json' with { type: 'json' };

/**
 * `id` names the group in the RPC and the Settings page, `bundle` and `version` the package the page may install (the version of its own `package.json`, inlined at build time, never `PLUGIN_VERSION`), `service` the Cordis service the bundle provides, and `assets` the grammar files the group stands on, which are all validated or none is used.
 */
export const GRAMMAR_GROUPS = [
  {
    id: 'javascript', bundle: javascriptPackage.name, version: javascriptPackage.version, service: 'sessionWatcherGrammarJavascript',
    assets: ['tree-sitter-javascript.wasm'],
  },
  {
    id: 'typescript', bundle: typescriptPackage.name, version: typescriptPackage.version, service: 'sessionWatcherGrammarTypescript',
    assets: ['tree-sitter-typescript.wasm', 'tree-sitter-tsx.wasm'],
  },
  {
    id: 'python', bundle: pythonPackage.name, version: pythonPackage.version, service: 'sessionWatcherGrammarPython',
    assets: ['tree-sitter-python.wasm'],
  },
];
