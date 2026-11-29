import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { initParser, loadGrammar, extractSymbolInstances, isSupported, canExtract } from '../lib/symbol-outline.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const NM = join(__dirname, '..', 'node_modules');

test('extractSymbolInstances: setup', async () => {
  await initParser({ wasmDir: join(NM, 'web-tree-sitter') });
  await loadGrammar('.js', { wasmDir: join(NM, 'tree-sitter-javascript') });
});

test('extractSymbolInstances: top-level function', () => {
  const code = `function hello() {\n  return 1;\n}\n`;
  const syms = extractSymbolInstances(code, '.js');
  assert.deepEqual(syms, [{ name: 'hello', startLine: 1, endLine: 3, depth: 0, headEnd: 1 }]);
});

test('extractSymbolInstances: class with methods', () => {
  const code = [
    'class Store {',
    '  constructor() {',
    '    this.x = 1;',
    '  }',
    '  get() {',
    '    return this.x;',
    '  }',
    '}',
  ].join('\n');
  const syms = extractSymbolInstances(code, '.js');
  assert.deepEqual(syms, [
    { name: 'Store', startLine: 1, endLine: 8, depth: 0, headEnd: 1 },
    { name: 'Store.constructor', startLine: 2, endLine: 4, depth: 1, headEnd: 2 },
    { name: 'Store.get', startLine: 5, endLine: 7, depth: 1, headEnd: 5 },
  ]);
});

test('extractSymbolInstances: generator function', () => {
  const code = `function* migrate() {\n  yield 1;\n  yield 2;\n}\n`;
  const syms = extractSymbolInstances(code, '.js');
  assert.deepEqual(syms, [{ name: 'migrate', startLine: 1, endLine: 4, depth: 0, headEnd: 1 }]);
});

test('extractSymbolInstances: variable declaration ≥3 lines included', () => {
  const code = `const handler = (\n  req,\n  res\n) => {};\n`;
  const syms = extractSymbolInstances(code, '.js');
  assert.equal(syms.length, 1);
  assert.equal(syms[0].name, 'handler');
});

test('extractSymbolInstances: variable declaration <3 lines excluded', () => {
  const code = `const x = 5;\n`;
  const syms = extractSymbolInstances(code, '.js');
  assert.equal(syms.length, 0);
});

test('extractSymbolInstances: exported function unwrapped', () => {
  const code = `export function run() {\n  doStuff();\n}\n`;
  const syms = extractSymbolInstances(code, '.js');
  assert.deepEqual(syms, [{ name: 'run', startLine: 1, endLine: 3, depth: 0, headEnd: 1 }]);
});

test('extractSymbolInstances: export default function unwrapped', () => {
  const code = `export default function main() {\n  init();\n  start();\n}\n`;
  const syms = extractSymbolInstances(code, '.js');
  assert.deepEqual(syms, [{ name: 'main', startLine: 1, endLine: 4, depth: 0, headEnd: 1 }]);
});

test('extractSymbolInstances: export default class unwrapped', () => {
  const code = [
    'export default class App {',
    '  render() {',
    '    return null;',
    '  }',
    '}',
  ].join('\n');
  const syms = extractSymbolInstances(code, '.js');
  assert.deepEqual(syms, [
    { name: 'App', startLine: 1, endLine: 5, depth: 0, headEnd: 1 },
    { name: 'App.render', startLine: 2, endLine: 4, depth: 1, headEnd: 2 },
  ]);
});

// ── TypeScript tests ──

test('extractSymbolInstances: TypeScript interface ≥3 lines', async () => {
  await loadGrammar('.ts', { wasmDir: join(NM, 'tree-sitter-typescript') });
  const code = [
    'interface Config {',
    '  port: number;',
    '  host: string;',
    '}',
  ].join('\n');
  const syms = extractSymbolInstances(code, '.ts');
  assert.equal(syms.length, 1);
  assert.equal(syms[0].name, 'Config');
});

test('extractSymbolInstances: TypeScript interface <3 lines excluded', async () => {
  const code = `interface Foo { x: number; }\n`;
  const syms = extractSymbolInstances(code, '.ts');
  assert.equal(syms.length, 0);
});

// ── Python tests ──

test('extractSymbolInstances: Python function and class', async () => {
  await loadGrammar('.py', { wasmDir: join(NM, 'tree-sitter-python') });
  const code = [
    'def hello():',
    '    return 1',
    '',
    'class Store:',
    '    def __init__(self):',
    '        self.x = 1',
    '',
    '    def get(self):',
    '        return self.x',
  ].join('\n');
  const syms = extractSymbolInstances(code, '.py');
  const names = syms.map(s => s.name);
  assert.ok(names.includes('hello'));
  assert.ok(names.includes('Store'));
  assert.ok(names.includes('Store.__init__'));
  assert.ok(names.includes('Store.get'));
});

test('extractSymbolInstances: Python decorated function includes decorator in span', async () => {
  const code = [
    '@app.route("/")',
    'def index():',
    '    return "hello"',
  ].join('\n');
  const syms = extractSymbolInstances(code, '.py');
  assert.equal(syms.length, 1);
  assert.equal(syms[0].name, 'index');
  assert.equal(syms[0].startLine, 1); // includes decorator
  assert.equal(syms[0].endLine, 3);
});

test('extractSymbolInstances: Python async def recognized', async () => {
  const code = [
    'async def fetch_data():',
    '    resp = await client.get(url)',
    '    return resp.json()',
  ].join('\n');
  const syms = extractSymbolInstances(code, '.py');
  assert.equal(syms.length, 1);
  assert.equal(syms[0].name, 'fetch_data');
});

// ── canExtract / isSupported tests ──

test('isSupported: .md returns true', () => {
  assert.equal(isSupported('.md'), true);
});

test('isSupported: .js returns true', () => {
  assert.equal(isSupported('.js'), true);
});

test('isSupported: .unknown returns false', () => {
  assert.equal(isSupported('.unknown'), false);
});

test('canExtract: .md returns true without parser init', () => {
  // .md never needs tree-sitter — should be true even before initParser
  assert.equal(canExtract('.md'), true);
});

test('canExtract: .js returns true when grammar loaded', () => {
  // .js grammar was loaded in setup test
  assert.equal(canExtract('.js'), true);
});

test('canExtract: .tsx returns false before grammar load', () => {
  // .tsx grammar not loaded (separate WASM from .js) — should not be extractable
  assert.equal(canExtract('.tsx'), false);
});

// ── Markdown extraction tests ──

test('extractSymbolInstances: markdown h1 + h2 + h3 nested', () => {
  const code = [
    '# Project',           // line 1
    '',                     // line 2
    'Intro paragraph.',     // line 3
    '',                     // line 4
    '## Setup',             // line 5
    '',                     // line 6
    'Setup details.',       // line 7
    '',                     // line 8
    '### Install',          // line 9
    '',                     // line 10
    'npm install',          // line 11
    '',                     // line 12
    '### Configure',        // line 13
    '',                     // line 14
    'Edit config.',         // line 15
    '',                     // line 16
    '## Usage',             // line 17
    '',                     // line 18
    'Use it.',              // line 19
  ].join('\n');
  const syms = extractSymbolInstances(code, '.md');
  assert.deepEqual(syms, [
    { name: 'Project', startLine: 1, endLine: 19, depth: 0, headEnd: 1 },
    { name: 'Project > Setup', startLine: 5, endLine: 16, depth: 1, headEnd: 5 },
    { name: 'Project > Setup > Install', startLine: 9, endLine: 12, depth: 2, headEnd: 9 },
    { name: 'Project > Setup > Configure', startLine: 13, endLine: 16, depth: 2, headEnd: 13 },
    { name: 'Project > Usage', startLine: 17, endLine: 19, depth: 1, headEnd: 17 },
  ]);
});

test('extractSymbolInstances: markdown code fence not treated as heading', () => {
  const code = [
    '# Doc',               // line 1
    '',                     // line 2
    '```markdown',          // line 3
    '## Not a heading',     // line 4
    '### Also not',         // line 5
    '```',                  // line 6
    '',                     // line 7
    '## Real Section',      // line 8
    '',                     // line 9
    'Content.',             // line 10
  ].join('\n');
  const syms = extractSymbolInstances(code, '.md');
  assert.deepEqual(syms, [
    { name: 'Doc', startLine: 1, endLine: 10, depth: 0, headEnd: 1 },
    { name: 'Doc > Real Section', startLine: 8, endLine: 10, depth: 1, headEnd: 8 },
  ]);
});

test('extractSymbolInstances: markdown h4+ ignored', () => {
  const code = [
    '# Top',                // line 1
    '',                     // line 2
    '## Section',           // line 3
    '',                     // line 4
    '#### Deep heading',    // line 5 — ignored
    '',                     // line 6
    'Text.',                // line 7
  ].join('\n');
  const syms = extractSymbolInstances(code, '.md');
  assert.deepEqual(syms, [
    { name: 'Top', startLine: 1, endLine: 7, depth: 0, headEnd: 1 },
    { name: 'Top > Section', startLine: 3, endLine: 7, depth: 1, headEnd: 3 },
  ]);
});

test('extractSymbolInstances: markdown no h1 — h2 is top level', () => {
  const code = [
    '## First',             // line 1
    '',                     // line 2
    'Content.',             // line 3
    '',                     // line 4
    '## Second',            // line 5
    '',                     // line 6
    '### Sub',              // line 7
    '',                     // line 8
    'Detail.',              // line 9
  ].join('\n');
  const syms = extractSymbolInstances(code, '.md');
  assert.deepEqual(syms, [
    { name: 'First', startLine: 1, endLine: 4, depth: 0, headEnd: 1 },
    { name: 'Second', startLine: 5, endLine: 9, depth: 0, headEnd: 5 },
    { name: 'Second > Sub', startLine: 7, endLine: 9, depth: 1, headEnd: 7 },
  ]);
});

test('extractSymbolInstances: markdown tilde fence', () => {
  const code = [
    '## Section',           // line 1
    '',                     // line 2
    '~~~',                  // line 3
    '## fake',              // line 4
    '~~~',                  // line 5
    '',                     // line 6
    '## Next',              // line 7
    '',                     // line 8
  ].join('\n');
  const syms = extractSymbolInstances(code, '.md');
  assert.deepEqual(syms, [
    { name: 'Section', startLine: 1, endLine: 6, depth: 0, headEnd: 1 },
    { name: 'Next', startLine: 7, endLine: 7, depth: 0, headEnd: 7 },
  ]);
});

test('extractSymbolInstances: markdown mixed fence chars — tilde inside backtick not a close', () => {
  const code = [
    '## Section',           // line 1
    '',                     // line 2
    '````',                 // line 3 — open with 4 backticks
    '~~~',                  // line 4 — tilde inside backtick fence, NOT a close
    '## fake heading',      // line 5 — still inside fence
    '````',                 // line 6 — close (same char, same length)
    '',                     // line 7
    '## Real',              // line 8
    '',                     // line 9
  ].join('\n');
  const syms = extractSymbolInstances(code, '.md');
  assert.deepEqual(syms, [
    { name: 'Section', startLine: 1, endLine: 7, depth: 0, headEnd: 1 },
    { name: 'Real', startLine: 8, endLine: 8, depth: 0, headEnd: 8 },
  ]);
});

test('extractSymbolInstances: markdown trailing # stripped', () => {
  const code = '## Section Title ##\n\nContent.\n';
  const syms = extractSymbolInstances(code, '.md');
  assert.equal(syms[0].name, 'Section Title');
});

test('extractSymbolInstances: markdown YAML frontmatter skipped', () => {
  const code = [
    '---',                  // line 1
    '# yaml comment',       // line 2 — NOT a heading
    'title: Demo',          // line 3
    '---',                  // line 4
    '',                     // line 5
    '# Real Title',         // line 6
    '',                     // line 7
    '## Section',           // line 8
    '',                     // line 9
  ].join('\n');
  const syms = extractSymbolInstances(code, '.md');
  assert.deepEqual(syms, [
    { name: 'Real Title', startLine: 6, endLine: 8, depth: 0, headEnd: 6 },
    { name: 'Real Title > Section', startLine: 8, endLine: 8, depth: 1, headEnd: 8 },
  ]);
});

test('extractSymbolInstances: markdown CRLF line endings handled', () => {
  const code = '## Section\r\n\r\nContent.\r\n';
  const syms = extractSymbolInstances(code, '.md');
  assert.equal(syms[0].name, 'Section'); // no trailing \r
  assert.equal(syms[0].startLine, 1);
});

test('extractSymbolInstances: markdown fence with trailing text is not a close', () => {
  const code = [
    '## Section',           // line 1
    '',                     // line 2
    '```js',                // line 3 — open (info string OK on open)
    '```not a close',       // line 4 — NOT a close (has trailing text)
    '## fake',              // line 5 — still inside fence
    '```',                  // line 6 — real close (only whitespace after)
    '',                     // line 7
    '## Real',              // line 8
    '',                     // line 9
  ].join('\n');
  const syms = extractSymbolInstances(code, '.md');
  assert.deepEqual(syms, [
    { name: 'Section', startLine: 1, endLine: 7, depth: 0, headEnd: 1 },
    { name: 'Real', startLine: 8, endLine: 8, depth: 0, headEnd: 8 },
  ]);
});

test('extractSymbolInstances: markdown indented heading (up to 3 spaces)', () => {
  const code = [
    '# Top',               // line 1
    '',                     // line 2
    '   ## Indented',       // line 3 — valid (3 spaces)
    '',                     // line 4
    'Content.',             // line 5
  ].join('\n');
  const syms = extractSymbolInstances(code, '.md');
  assert.deepEqual(syms, [
    { name: 'Top', startLine: 1, endLine: 5, depth: 0, headEnd: 1 },
    { name: 'Top > Indented', startLine: 3, endLine: 5, depth: 1, headEnd: 3 },
  ]);
});

test('extractSymbolInstances: markdown backtick fence with backtick in info string is not a fence', () => {
  const code = [
    '## Section',           // line 1
    '',                     // line 2
    '``` foo ` bar',        // line 3 — NOT a fence (backtick in info string)
    '## Real Heading',      // line 4 — IS a heading (not inside fence)
    '',                     // line 5
    'Content.',             // line 6
  ].join('\n');
  const syms = extractSymbolInstances(code, '.md');
  assert.deepEqual(syms, [
    { name: 'Section', startLine: 1, endLine: 3, depth: 0, headEnd: 1 },
    { name: 'Real Heading', startLine: 4, endLine: 6, depth: 0, headEnd: 4 },
  ]);
});

test('extractSymbolInstances: markdown tilde fence with backtick in info string IS valid', () => {
  const code = [
    '## Section',           // line 1
    '',                     // line 2
    '~~~ foo ` bar',        // line 3 — valid tilde fence (backticks OK in info)
    '## fake',              // line 4 — inside fence
    '~~~',                  // line 5 — close
    '',                     // line 6
    '## Next',              // line 7
    '',                     // line 8
  ].join('\n');
  const syms = extractSymbolInstances(code, '.md');
  assert.deepEqual(syms, [
    { name: 'Section', startLine: 1, endLine: 6, depth: 0, headEnd: 1 },
    { name: 'Next', startLine: 7, endLine: 7, depth: 0, headEnd: 7 },
  ]);
});

test('extractSymbolInstances: markdown exceeding MAX_SYMBOL_FILE_BYTES returns empty', () => {
  const bigCode = '# Title\n' + 'x'.repeat(512 * 1024 + 1);
  const syms = extractSymbolInstances(bigCode, '.md');
  assert.deepEqual(syms, []);
});

test('extractSymbolInstances: markdown trailing newline does not inflate endLine', () => {
  const code = '# Title\n\nContent.\n';  // trailing \n → 4 elements after split, but line 4 is phantom
  const syms = extractSymbolInstances(code, '.md');
  assert.deepEqual(syms, [
    { name: 'Title', startLine: 1, endLine: 3, depth: 0, headEnd: 1 },
  ]);
});

test('extractSymbolInstances: markdown file with only frontmatter returns empty', () => {
  const code = '---\ntitle: No headings\nauthor: Test\n---\n';
  const syms = extractSymbolInstances(code, '.md');
  assert.deepEqual(syms, []);
});

test('extractSymbolInstances: markdown unclosed frontmatter within 50 lines treated as not frontmatter', () => {
  const code = '---\ntitle: never closed\n# This IS extracted\n';
  const syms = extractSymbolInstances(code, '.md');
  // No closing --- within 50 lines → not frontmatter, parse from start; # heading on line 3 extracted
  assert.deepEqual(syms, [
    { name: 'This IS extracted', startLine: 3, endLine: 3, depth: 0, headEnd: 3 },
  ]);
});

test('extractSymbolInstances: markdown unicode heading names', () => {
  const code = [
    '# 安装指南',             // line 1
    '',                       // line 2
    '## 🚀 Getting Started',  // line 3
    '',                       // line 4
    'Content.',               // line 5
  ].join('\n');
  const syms = extractSymbolInstances(code, '.md');
  assert.deepEqual(syms, [
    { name: '安装指南', startLine: 1, endLine: 5, depth: 0, headEnd: 1 },
    { name: '安装指南 > 🚀 Getting Started', startLine: 3, endLine: 5, depth: 1, headEnd: 3 },
  ]);
});

test('extractSymbolInstances: markdown empty file returns empty', () => {
  const syms = extractSymbolInstances('', '.md');
  assert.deepEqual(syms, []);
});

// ── Frontmatter 50-line cap test ──

test('extractSymbolInstances: markdown frontmatter unclosed beyond 50 lines → headings after line 50 extracted', () => {
  // Build a file: line 1 is '---', lines 2-60 are filler (no closing ---), line 61 is a heading
  const lines = ['---'];
  for (let i = 2; i <= 60; i++) lines.push(`filler line ${i}`);
  lines.push('# Heading After 50');
  const code = lines.join('\n');
  const syms = extractSymbolInstances(code, '.md');
  // No closing --- within 50 lines → not frontmatter, parse from start
  // The # on line 61 should be extracted
  assert.ok(syms.length >= 1);
  assert.equal(syms[syms.length - 1].name, 'Heading After 50');
  assert.equal(syms[syms.length - 1].startLine, 61);
});

// ── Extension case insensitivity test ──

test('extractSymbolInstances: .MD (uppercase) works same as .md', () => {
  const code = '# Hello\n\nWorld.\n';
  const syms = extractSymbolInstances(code, '.MD');
  assert.deepEqual(syms, [
    { name: 'Hello', startLine: 1, endLine: 3, depth: 0, headEnd: 1 },
  ]);
});

test('isSupported: .MD (uppercase) returns true', () => {
  assert.equal(isSupported('.MD'), true);
});

test('canExtract: .MD (uppercase) returns true', () => {
  assert.equal(canExtract('.MD'), true);
});

test('extractSymbolInstances: markdown whitespace-only heading is skipped', () => {
  const code = [
    '# Doc',
    '',
    '## \t',      // whitespace-only — should be skipped
    '',
    '## Real',
    '',
    'Content.',
  ].join('\n');
  const syms = extractSymbolInstances(code, '.md');
  assert.deepEqual(syms, [
    { name: 'Doc', startLine: 1, endLine: 7, depth: 0, headEnd: 1 },
    { name: 'Doc > Real', startLine: 5, endLine: 7, depth: 1, headEnd: 5 },
  ]);
});

test('extractSymbolInstances: markdown BOM prefix does not break first heading', () => {
  const code = '﻿# Title\n\nContent.\n';
  const syms = extractSymbolInstances(code, '.md');
  assert.deepEqual(syms, [
    { name: 'Title', startLine: 1, endLine: 3, depth: 0, headEnd: 1 },
  ]);
});
