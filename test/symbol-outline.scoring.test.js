import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { MAX_SYMBOL_FILE_BYTES, prepareSymbolGrammars, extractStructure, symbolPort } from '../lib/symbol-outline.js';
import { splitLines } from '../lib/line-align.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const LIB_URL = pathToFileURL(join(ROOT, 'lib', 'symbol-outline.js')).href;
const GRAMMAR_WASMS = [
  'tree-sitter-javascript.wasm', 'tree-sitter-typescript.wasm', 'tree-sitter-tsx.wasm', 'tree-sitter-python.wasm',
];
const CORE_WASM = 'web-tree-sitter.wasm';

// Every case that needs an uninitialized parser runs in its own node process: a grammar or parser loaded by
// an earlier case in this one would answer for the case under test.
function runCold(libUrl, body) {
  const script = `import * as mod from ${JSON.stringify(libUrl)};\n${body}`;
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8', cwd: tmpdir() });
  assert.equal(run.status, 0, `cold probe failed: ${run.stderr}`);
  return JSON.parse(run.stdout);
}

// A copy of the module beside a node_modules holding only web-tree-sitter: the grammar packages are not
// resolvable from it, so the package layout cannot rescue a load that the given wasmDir fails.
function strippedTree(root) {
  const lib = join(root, 'lib');
  mkdirSync(lib, { recursive: true });
  cpSync(join(ROOT, 'lib', 'symbol-outline.js'), join(lib, 'symbol-outline.js'));
  cpSync(join(ROOT, 'lib', 'line-align.js'), join(lib, 'line-align.js'));
  cpSync(join(ROOT, 'lib', 'structure-model.js'), join(lib, 'structure-model.js'));
  mkdirSync(join(root, 'node_modules'), { recursive: true });
  symlinkSync(join(ROOT, 'node_modules', 'web-tree-sitter'), join(root, 'node_modules', 'web-tree-sitter'));
  return pathToFileURL(join(lib, 'symbol-outline.js')).href;
}

before(async () => {
  await prepareSymbolGrammars({});
});

const code = (lines, ...bodies) => ({ lines, lowPriority: false, head: false, bodies });
const head = (lines, ...bodies) => ({ lines, lowPriority: false, head: true, bodies });
// The heading lines of a Markdown text's sections, in line order.
const headingsOf = md => {
  const lines = [];
  const walk = layer => { for (const item of layer) if (item.head) { lines.push(item.lines[0]); item.bodies.forEach(walk); } };
  walk(extractStructure(md, '.md'));
  return lines;
};

// ── Markdown lines ──

test('Markdown headings of one name are each a section of their own', () => {
  assert.deepEqual(extractStructure('# A\n\nbody\n\n# A\n', '.md'), [head([1], [code([2]), code([3]), code([4])]), head([5], [])]);
});

test('Markdown lines follow splitLines, a bare CR does not open a line', () => {
  const md = '# One\n\nbody\rmore body\n# Two\n';
  assert.deepEqual(headingsOf(md), [1, 4]);
  assert.equal(splitLines(md)[3], '# Two');
});

test('a BOM before the first Markdown heading still reads as a heading', () => {
  assert.deepEqual(headingsOf(`${String.fromCharCode(0xFEFF)}# Title\n\nbody\n`), [1]);
});

// ── symbolPort ──

test('symbolPort: supports every extracted extension and Markdown, case-insensitively, and refuses others', () => {
  for (const ext of ['.js', '.mjs', '.cjs', '.jsx', '.ts', '.mts', '.tsx', '.py', '.md', '.MD', '.JS']) {
    assert.equal(symbolPort.supports(ext), true, ext);
  }
  assert.equal(symbolPort.supports('.txt'), false);
  assert.equal(symbolPort.supports(''), false);
});

test('symbolPort: extract answers the structure model once the grammar is loaded', () => {
  const text = 'function f(\n  a,\n) {\n  return a;\n}\n';
  assert.deepEqual(symbolPort.extract(text, '.js'), extractStructure(text, '.js'));
  assert.deepEqual(symbolPort.extract(text, '.js'), [head([1, 2, 3, 5], [code([4])])]);
  assert.deepEqual(symbolPort.extract('# A\n\n# A\n', '.md'), [head([1], [code([2])]), head([3], [])]);
});

// ── cold: grammar readiness ──

test('symbolPort.extract throws for a supported extension whose grammar is not loaded, in a cold process', () => {
  const out = runCold(LIB_URL, `
    const r = {};
    for (const ext of ['.js', '.ts', '.tsx', '.py']) {
      try { r[ext] = { returned: mod.symbolPort.extract('function f() {\\n}\\n', ext) }; }
      catch (e) { r[ext] = { threw: e.message }; }
    }
    r.md = mod.symbolPort.extract('# A\\n', '.md').length;
    console.log(JSON.stringify(r));
  `);
  for (const ext of ['.js', '.ts', '.tsx', '.py']) {
    assert.equal(out[ext].returned, undefined, ext);
    assert.match(out[ext].threw, /grammar/i, ext);
  }
  assert.equal(out.md, 1);
});

test('symbolPort.extract also throws for an unsupported extension instead of answering no model', () => {
  assert.throws(() => symbolPort.extract('x', '.txt'), /\.txt/);
});

test('prepareSymbolGrammars: the source layout resolves the core and every grammar through their packages', () => {
  const out = runCold(LIB_URL, `
    await mod.prepareSymbolGrammars();
    const probes = { '.js': 'function f() {\\n  go();\\n}\\n', '.ts': 'interface I {\\n  a: 1;\\n}\\n', '.tsx': 'function C() {\\n  return <a />;\\n}\\n', '.py': 'def f():\\n    pass\\n' };
    const r = {};
    for (const [ext, code] of Object.entries(probes)) r[ext] = mod.symbolPort.extract(code, ext).map(item => item.head);
    console.log(JSON.stringify(r));
  `);
  assert.deepEqual(out, { '.js': [true], '.ts': [true], '.tsx': [true], '.py': [true] });
});

test('prepareSymbolGrammars: the bundle layout loads from the given directory when no package resolves', () => {
  const root = mkdtempSync(join(tmpdir(), 'sw-grammar-bundle-'));
  try {
    const libUrl = strippedTree(join(root, 'tree'));
    const wasmDir = join(root, 'wasm');
    mkdirSync(wasmDir);
    cpSync(join(ROOT, 'node_modules', 'web-tree-sitter', CORE_WASM), join(wasmDir, CORE_WASM));
    cpSync(join(ROOT, 'node_modules', 'tree-sitter-javascript', GRAMMAR_WASMS[0]), join(wasmDir, GRAMMAR_WASMS[0]));
    cpSync(join(ROOT, 'node_modules', 'tree-sitter-typescript', GRAMMAR_WASMS[1]), join(wasmDir, GRAMMAR_WASMS[1]));
    cpSync(join(ROOT, 'node_modules', 'tree-sitter-typescript', GRAMMAR_WASMS[2]), join(wasmDir, GRAMMAR_WASMS[2]));
    cpSync(join(ROOT, 'node_modules', 'tree-sitter-python', GRAMMAR_WASMS[3]), join(wasmDir, GRAMMAR_WASMS[3]));
    const out = runCold(libUrl, `
      await mod.prepareSymbolGrammars({ wasmDir: ${JSON.stringify(wasmDir)} });
      console.log(JSON.stringify(mod.symbolPort.extract('def f():\\n    pass\\n', '.py')));
    `);
    assert.deepEqual(out, [head([1], [code([2])])]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('prepareSymbolGrammars: failed loads keep failing with their cause and a later good directory still loads', () => {
  const root = mkdtempSync(join(tmpdir(), 'sw-grammar-recover-'));
  try {
    const libUrl = strippedTree(join(root, 'tree'));
    const corruptDir = join(root, 'corrupt');
    mkdirSync(corruptDir);
    for (const file of GRAMMAR_WASMS) writeFileSync(join(corruptDir, file), 'not a wasm module');
    const goodDir = join(root, 'good');
    mkdirSync(goodDir);
    cpSync(join(ROOT, 'node_modules', 'tree-sitter-javascript', GRAMMAR_WASMS[0]), join(goodDir, GRAMMAR_WASMS[0]));
    cpSync(join(ROOT, 'node_modules', 'tree-sitter-typescript', GRAMMAR_WASMS[1]), join(goodDir, GRAMMAR_WASMS[1]));
    cpSync(join(ROOT, 'node_modules', 'tree-sitter-typescript', GRAMMAR_WASMS[2]), join(goodDir, GRAMMAR_WASMS[2]));
    cpSync(join(ROOT, 'node_modules', 'tree-sitter-python', GRAMMAR_WASMS[3]), join(goodDir, GRAMMAR_WASMS[3]));
    const out = runCold(libUrl, `
      const settle = async (dir) => {
        try { await mod.prepareSymbolGrammars({ wasmDir: dir }); return { resolved: true }; }
        catch (e) { return { rejected: String(e && e.message) }; }
      };
      const r = { corrupt: [] };
      for (let i = 0; i < 5; i++) r.corrupt.push(await settle(${JSON.stringify(corruptDir)}));
      r.good = await settle(${JSON.stringify(goodDir)});
      console.log(JSON.stringify(r));
    `);
    assert.equal(out.corrupt.length, 5);
    for (const result of out.corrupt) assert.match(result.rejected, /tree-sitter-javascript\.wasm \(/);
    assert.deepEqual(out.good, { resolved: true });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('prepareSymbolGrammars: rejects when no directory and no package can load the grammars, every time', () => {
  const root = mkdtempSync(join(tmpdir(), 'sw-grammar-missing-'));
  try {
    const libUrl = strippedTree(join(root, 'tree'));
    const emptyDir = join(root, 'empty');
    mkdirSync(emptyDir);
    const corruptDir = join(root, 'corrupt');
    mkdirSync(corruptDir);
    for (const file of GRAMMAR_WASMS) writeFileSync(join(corruptDir, file), 'not a wasm module');
    const out = runCold(libUrl, `
      const settle = async (opts) => {
        try { await mod.prepareSymbolGrammars(opts); return { resolved: true }; }
        catch (e) { return { rejected: String(e && e.message) }; }
      };
      const r = { empty: await settle({ wasmDir: ${JSON.stringify(emptyDir)} }), corrupt: [] };
      for (let i = 0; i < 5; i++) r.corrupt.push(await settle({ wasmDir: ${JSON.stringify(corruptDir)} }));
      let threw = null;
      try { mod.symbolPort.extract('function f() {\\n}\\n', '.js'); } catch (e) { threw = e.message; }
      r.extractThrew = threw;
      console.log(JSON.stringify(r));
    `);
    assert.match(out.empty.rejected, /tree-sitter-javascript\.wasm/);
    assert.equal(out.corrupt.length, 5);
    for (const result of out.corrupt) assert.match(result.rejected, /tree-sitter-javascript\.wasm/);
    assert.match(out.extractThrew, /grammar/i);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// ── cold: one grammar on demand ──

test('symbolPort.load loads the one grammar an extension names, its aliases and callers share that load, and a file of no grammar waits for none', () => {
  const out = runCold(LIB_URL, `
    const r = {};
    const first = mod.symbolPort.load('.js');
    r.aliasShared = [mod.symbolPort.load('.mjs'), mod.symbolPort.load('.JSX'), mod.symbolPort.load('.cjs')].every(p => p === first);
    r.coldBefore = ['.js', '.ts', '.py', '.md', '.txt'].map(ext => mod.symbolPort.loaded(ext));
    await first;
    r.afterJs = ['.js', '.mjs', '.ts', '.tsx', '.py', '.md', '.txt'].map(ext => mod.symbolPort.loaded(ext));
    r.noGrammar = (await Promise.all([mod.symbolPort.load('.md'), mod.symbolPort.load('.txt'), mod.symbolPort.load('')])).map(value => value === undefined);
    r.model = mod.symbolPort.extract('function f() {\\n  go();\\n}\\n', '.mjs');
    try { mod.symbolPort.extract('def f():\\n    pass\\n', '.py'); } catch (e) { r.python = e.message; }
    console.log(JSON.stringify(r));
  `);
  assert.equal(out.aliasShared, true, 'the aliases of one WASM file are one in-flight load');
  assert.deepEqual(out.coldBefore, [false, false, false, true, false], 'only Markdown is answerable before any load');
  assert.deepEqual(out.afterJs, [true, true, false, false, false, true, false], 'JavaScript alone is loaded, with Markdown');
  assert.deepEqual(out.noGrammar, [true, true, true], 'a file of no grammar resolves with nothing to wait for');
  assert.deepEqual(out.model, [head([1, 3], [code([2])])]);
  assert.equal(out.python, 'symbol grammar for .py is not loaded');
});

test('symbolPort.load rejects with the grammar it could not load, leaves the other grammars loadable, and loads again when asked again', () => {
  const root = mkdtempSync(join(tmpdir(), 'sw-grammar-one-'));
  try {
    const libUrl = strippedTree(join(root, 'tree'));
    const wasmDir = join(root, 'wasm');
    mkdirSync(wasmDir);
    cpSync(join(ROOT, 'node_modules', 'web-tree-sitter', CORE_WASM), join(wasmDir, CORE_WASM));
    writeFileSync(join(wasmDir, GRAMMAR_WASMS[0]), 'not a wasm module');
    cpSync(join(ROOT, 'node_modules', 'tree-sitter-python', GRAMMAR_WASMS[3]), join(wasmDir, GRAMMAR_WASMS[3]));
    const out = runCold(libUrl, `
      const settle = async (ext) => { try { await mod.symbolPort.load(ext, { wasmDir: ${JSON.stringify(wasmDir)} }); return { loaded: true }; } catch (e) { return { rejected: e.message }; } };
      const r = { js: [await settle('.js'), await settle('.js')], py: await settle('.py') };
      r.loaded = ['.js', '.py'].map(ext => mod.symbolPort.loaded(ext));
      console.log(JSON.stringify(r));
    `);
    for (const result of out.js) assert.match(result.rejected, /^symbol grammars not loaded: tree-sitter-javascript\.wasm \(/);
    assert.deepEqual(out.py, { loaded: true });
    assert.deepEqual(out.loaded, [false, true]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('the port tells a text it never reads from one it may by the size bound, the bound itself allowed', () => {
  const text = '# H\n'.padEnd(MAX_SYMBOL_FILE_BYTES, 'a');
  assert.equal(text.length, MAX_SYMBOL_FILE_BYTES);
  assert.equal(symbolPort.eligible(text), true);
  assert.equal(symbolPort.eligible(`${text}a`), false);
});
