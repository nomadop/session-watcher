import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  prepareSymbolGrammars, extractSymbolInstances, symbolPort,
} from '../lib/symbol-outline.js';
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
  mkdirSync(join(root, 'node_modules'), { recursive: true });
  symlinkSync(join(ROOT, 'node_modules', 'web-tree-sitter'), join(root, 'node_modules', 'web-tree-sitter'));
  return pathToFileURL(join(lib, 'symbol-outline.js')).href;
}

before(async () => {
  await prepareSymbolGrammars({});
});

const head = (code, ext, name) => extractSymbolInstances(code, ext).find(s => s.name === name);

// ── headEnd: JS / TS ──

test('headEnd: a multi-line function signature ends at the line the block body opens', () => {
  const code = 'function f(\n  a,\n  b,\n) {\n  return 1;\n}\n';
  assert.deepEqual(extractSymbolInstances(code, '.js'), [
    { name: 'f', startLine: 1, endLine: 6, depth: 0, headEnd: 4 },
  ]);
});

test('headEnd: a class heading that wraps ends at the line the class body opens', () => {
  const code = 'class A\n  extends B\n{\n  m() {\n    return 1;\n  }\n}\n';
  assert.equal(head(code, '.js', 'A').headEnd, 3);
});

test('headEnd: a class method with a multi-line signature; a decorator the method node does not cover is not added', () => {
  const code = [
    'class A {',
    '  @log()',
    '  async run(',
    '    x: number,',
    '  ): Promise<void> {',
    '    await x;',
    '  }',
    '}',
  ].join('\n');
  assert.deepEqual(head(code, '.ts', 'A.run'), { name: 'A.run', startLine: 3, endLine: 7, depth: 1, headEnd: 5 });
});

test('headEnd: a class decorator covered by the node is inside the head, one above the export is not added', () => {
  const covered = '@Component({\n  a: 1,\n})\nclass Foo {\n  m() {\n    return 1;\n  }\n}\n';
  assert.deepEqual(head(covered, '.ts', 'Foo'), { name: 'Foo', startLine: 1, endLine: 8, depth: 0, headEnd: 4 });
  const outside = '@Component({\n  a: 1,\n})\nexport class Foo {\n  m() {\n    return 1;\n  }\n}\n';
  assert.deepEqual(head(outside, '.ts', 'Foo'), { name: 'Foo', startLine: 4, endLine: 8, depth: 0, headEnd: 4 });
});

test('headEnd: a variable arrow function ends at the arrow, so an expression body on its own line is not in the head', () => {
  const code = 'const f = (\n  a,\n  b\n) =>\n  a + b;\n';
  assert.deepEqual(extractSymbolInstances(code, '.js'), [
    { name: 'f', startLine: 1, endLine: 5, depth: 0, headEnd: 4 },
  ]);
});

test('headEnd: a variable arrow function with a block body ends at the arrow', () => {
  const code = 'const g = async (\n  a,\n  b\n) => {\n  return a;\n};\n';
  assert.equal(head(code, '.js', 'g').headEnd, 4);
});

test('headEnd: a variable function expression and generator end where their block body opens', () => {
  const fn = 'const h = function (\n  a,\n  b\n) {\n  return 1;\n};\n';
  assert.equal(head(fn, '.js', 'h').headEnd, 4);
  const gen = 'const k = function* (\n  a,\n  b\n) {\n  yield a;\n};\n';
  assert.equal(head(gen, '.js', 'k').headEnd, 4);
});

test('headEnd: a variable with no function value starts and ends its head on its first line', () => {
  const code = 'const cfg = {\n  a: 1,\n  b: 2,\n};\n';
  assert.deepEqual(extractSymbolInstances(code, '.js'), [
    { name: 'cfg', startLine: 1, endLine: 4, depth: 0, headEnd: 1 },
  ]);
});

test('headEnd: TS interface and enum end at the line their body opens; a type alias has no body', () => {
  const code = [
    'interface I',
    '  extends J {',
    '  a: number;',
    '  b: string;',
    '}',
    'enum E',
    '{',
    '  A,',
    '  B,',
    '}',
    'type T =',
    '  | A',
    '  | B;',
  ].join('\n');
  assert.equal(head(code, '.ts', 'I').headEnd, 2);
  assert.equal(head(code, '.ts', 'E').headEnd, 7);
  assert.equal(head(code, '.ts', 'T').headEnd, 11);
});

test('headEnd: a TSX function ends at the line its body opens', () => {
  const code = 'function C(\n  props: P,\n) {\n  return <div />;\n}\n';
  assert.equal(head(code, '.tsx', 'C').headEnd, 3);
});

// ── headEnd: Python ──

test('headEnd: a Python def with multi-line parameters and a return annotation ends at its colon line', () => {
  const code = 'def f(\n    a: int,\n    b: int,\n) -> Dict[str, int]:\n    return {}\n';
  assert.deepEqual(extractSymbolInstances(code, '.py'), [
    { name: 'f', startLine: 1, endLine: 5, depth: 0, headEnd: 4 },
  ]);
});

test('headEnd: a Python lambda default inside the parameters is not the head colon', () => {
  const code = 'def f(\n    a=lambda x: x,\n):\n    pass\n';
  assert.equal(head(code, '.py', 'f').headEnd, 3);
});

test('headEnd: comment or blank lines between a Python head and its body stay out of the head', () => {
  const code = 'def g(a):  # note\n    # why\n\n    return a\n';
  assert.deepEqual(extractSymbolInstances(code, '.py'), [
    { name: 'g', startLine: 1, endLine: 4, depth: 0, headEnd: 1 },
  ]);
});

test('headEnd: a one-line Python def keeps its head on that line', () => {
  assert.deepEqual(extractSymbolInstances('def h(a): return 1\n', '.py'), [
    { name: 'h', startLine: 1, endLine: 1, depth: 0, headEnd: 1 },
  ]);
});

test('headEnd: a decorated Python definition spans its decorator lines up to its own colon', () => {
  const code = '@dec(\n    1,\n)\ndef d(\n    x,\n):\n    pass\n';
  assert.deepEqual(extractSymbolInstances(code, '.py'), [
    { name: 'd', startLine: 1, endLine: 7, depth: 0, headEnd: 6 },
  ]);
});

test('headEnd: a Python class and its methods end at their own colon lines', () => {
  const code = [
    'class C(',
    '    Base,',
    '):',
    '    @staticmethod',
    '    def m(',
    '        a,',
    '    ):',
    '        pass',
  ].join('\n');
  assert.deepEqual(extractSymbolInstances(code, '.py'), [
    { name: 'C', startLine: 1, endLine: 8, depth: 0, headEnd: 3 },
    { name: 'C.m', startLine: 4, endLine: 8, depth: 1, headEnd: 7 },
  ]);
});

// ── Markdown instances ──

test('extractSymbolInstances: Markdown headings of one name are separate instances', () => {
  const md = '# A\n\nbody\n\n# A\n';
  assert.deepEqual(extractSymbolInstances(md, '.md'), [
    { name: 'A', startLine: 1, endLine: 4, depth: 0, headEnd: 1 },
    { name: 'A', startLine: 5, endLine: 5, depth: 0, headEnd: 5 },
  ]);
});

test('extractSymbolInstances: Markdown lines follow splitLines, a bare CR does not open a line', () => {
  const md = '# One\n\nbody\rmore body\n# Two\n';
  const two = head(md, '.md', 'Two');
  assert.equal(two.startLine, 4);
  assert.equal(splitLines(md)[two.startLine - 1], '# Two');
  assert.equal(head(md, '.md', 'One').endLine, 3);
});

test('extractSymbolInstances: a BOM before the first Markdown heading still reads as a heading', () => {
  const md = `${String.fromCharCode(0xFEFF)}# Title\n\nbody\n`;
  assert.deepEqual(extractSymbolInstances(md, '.md'), [
    { name: 'Title', startLine: 1, endLine: 3, depth: 0, headEnd: 1 },
  ]);
});

test('extractSymbolInstances: text over the size bound yields nothing for every format, the bound itself is allowed', () => {
  const bound = 512 * 1024;
  const pad = (prefix) => prefix + 'a'.repeat(bound - prefix.length);
  const md = pad('# H\n');
  const js = pad('function f() {\n}\n//');
  const py = pad('def f():\n    pass\n#');
  assert.equal(md.length, bound);
  assert.equal(extractSymbolInstances(md, '.md').length, 1);
  assert.equal(extractSymbolInstances(js, '.js').length, 1);
  assert.equal(extractSymbolInstances(py, '.py').length, 1);
  assert.deepEqual(extractSymbolInstances(`${md}a`, '.md'), []);
  assert.deepEqual(extractSymbolInstances(`${js}a`, '.js'), []);
  assert.deepEqual(extractSymbolInstances(`${py}a`, '.py'), []);
});

// ── symbolPort ──

test('symbolPort: supports every extracted extension and Markdown, case-insensitively, and refuses others', () => {
  for (const ext of ['.js', '.mjs', '.cjs', '.jsx', '.ts', '.mts', '.tsx', '.py', '.md', '.MD', '.JS']) {
    assert.equal(symbolPort.supports(ext), true, ext);
  }
  assert.equal(symbolPort.supports('.txt'), false);
  assert.equal(symbolPort.supports(''), false);
});

test('symbolPort: extract answers extractSymbolInstances once the grammar is loaded', () => {
  const code = 'function f(\n  a,\n) {\n  return a;\n}\n';
  assert.deepEqual(symbolPort.extract(code, '.js'), [
    { name: 'f', startLine: 1, endLine: 5, depth: 0, headEnd: 3 },
  ]);
  assert.equal(symbolPort.extract('# A\n\n# A\n', '.md').length, 2);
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

test('symbolPort.extract also throws for an unsupported extension instead of returning an empty list', () => {
  assert.throws(() => symbolPort.extract('x', '.txt'), /\.txt/);
});

test('prepareSymbolGrammars: the source layout resolves the core and every grammar through their packages', () => {
  const out = runCold(LIB_URL, `
    await mod.prepareSymbolGrammars();
    const probes = { '.js': 'function f() {\\n}\\n', '.ts': 'interface I {\\n  a: 1;\\n}\\n', '.tsx': 'function C() {\\n  return <a />;\\n}\\n', '.py': 'def f():\\n    pass\\n' };
    const r = {};
    for (const [ext, code] of Object.entries(probes)) r[ext] = mod.symbolPort.extract(code, ext).map(s => s.name);
    console.log(JSON.stringify(r));
  `);
  assert.deepEqual(out, { '.js': ['f'], '.ts': ['I'], '.tsx': ['C'], '.py': ['f'] });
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
      console.log(JSON.stringify(mod.symbolPort.extract('def f():\\n    pass\\n', '.py').map(s => s.name)));
    `);
    assert.deepEqual(out, ['f']);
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
    r.names = mod.symbolPort.extract('function f() {\\n}\\n', '.mjs').map(s => s.name);
    try { mod.symbolPort.extract('def f():\\n    pass\\n', '.py'); } catch (e) { r.python = { code: e.code, message: e.message }; }
    console.log(JSON.stringify(r));
  `);
  assert.equal(out.aliasShared, true, 'the aliases of one WASM file are one in-flight load');
  assert.deepEqual(out.coldBefore, [false, false, false, true, false], 'only Markdown is answerable before any load');
  assert.deepEqual(out.afterJs, [true, true, false, false, false, true, false], 'JavaScript alone is loaded, with Markdown');
  assert.deepEqual(out.noGrammar, [true, true, true], 'a file of no grammar resolves with nothing to wait for');
  assert.deepEqual(out.names, ['f']);
  assert.deepEqual(out.python, { code: 'symbol_grammar_not_loaded', message: 'symbol grammar for .py is not loaded' });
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

test('the port tells a text the outline never reads from one it may: the same rule extract applies', () => {
  const small = '# Title\n\ntext\n';
  const big = `${small}${'filler line\n'.repeat(60_000)}`;
  assert.equal(symbolPort.eligible(small), true);
  assert.equal(symbolPort.eligible(big), false);
  assert.deepEqual(extractSymbolInstances(big, '.md'), [], 'the outline yields nothing for the text the port calls ineligible');
  assert.equal(extractSymbolInstances(small, '.md').length, 1);
});
