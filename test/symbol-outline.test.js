// The Markdown heading scan, read through the sections of the structure model `extractStructure` gives a Markdown text, and the
// port's judgements of which extensions it supports and can answer now.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { initParser, loadGrammar, extractStructure, isSupported, canExtract } from '../lib/symbol-outline.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const NM = join(__dirname, '..', 'node_modules');

test('setup', async () => {
  await initParser({ wasmDir: join(NM, 'web-tree-sitter') });
  await loadGrammar('.js', { wasmDir: join(NM, 'tree-sitter-javascript') });
});

// Each section of the model, in line order: its heading line, the last line its body holds, and how many sections hold it.
function sectionsOf(code, ext = '.md') {
  const sections = [];
  const lastOf = item => Math.max(...item.lines, ...item.bodies.flat().map(lastOf));
  const walk = (layer, depth) => {
    for (const item of layer) {
      if (!item.head) continue;
      sections.push({ startLine: item.lines[0], endLine: lastOf(item), depth });
      for (const body of item.bodies) walk(body, depth + 1);
    }
  };
  walk(extractStructure(code, ext), 0);
  return sections;
}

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

// ── Markdown heading scan tests ──

test('markdown h1 + h2 + h3 nested', () => {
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
  const syms = sectionsOf(code);
  assert.deepEqual(syms, [
    { startLine: 1, endLine: 19, depth: 0 },
    { startLine: 5, endLine: 16, depth: 1 },
    { startLine: 9, endLine: 12, depth: 2 },
    { startLine: 13, endLine: 16, depth: 2 },
    { startLine: 17, endLine: 19, depth: 1 },
  ]);
});

test('markdown code fence not treated as heading', () => {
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
  const syms = sectionsOf(code);
  assert.deepEqual(syms, [
    { startLine: 1, endLine: 10, depth: 0 },
    { startLine: 8, endLine: 10, depth: 1 },
  ]);
});

test('markdown h4+ ignored', () => {
  const code = [
    '# Top',                // line 1
    '',                     // line 2
    '## Section',           // line 3
    '',                     // line 4
    '#### Deep heading',    // line 5 — ignored
    '',                     // line 6
    'Text.',                // line 7
  ].join('\n');
  const syms = sectionsOf(code);
  assert.deepEqual(syms, [
    { startLine: 1, endLine: 7, depth: 0 },
    { startLine: 3, endLine: 7, depth: 1 },
  ]);
});

test('markdown no h1 — h2 is top level', () => {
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
  const syms = sectionsOf(code);
  assert.deepEqual(syms, [
    { startLine: 1, endLine: 4, depth: 0 },
    { startLine: 5, endLine: 9, depth: 0 },
    { startLine: 7, endLine: 9, depth: 1 },
  ]);
});

test('markdown tilde fence', () => {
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
  const syms = sectionsOf(code);
  assert.deepEqual(syms, [
    { startLine: 1, endLine: 6, depth: 0 },
    { startLine: 7, endLine: 7, depth: 0 },
  ]);
});

test('markdown mixed fence chars — tilde inside backtick not a close', () => {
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
  const syms = sectionsOf(code);
  assert.deepEqual(syms, [
    { startLine: 1, endLine: 7, depth: 0 },
    { startLine: 8, endLine: 8, depth: 0 },
  ]);
});

test('markdown heading with a closing run of # is a heading', () => {
  const code = '## Section Title ##\n\nContent.\n';
  assert.deepEqual(sectionsOf(code), [{ startLine: 1, endLine: 3, depth: 0 }]);
});

test('markdown YAML frontmatter skipped', () => {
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
  const syms = sectionsOf(code);
  assert.deepEqual(syms, [
    { startLine: 6, endLine: 8, depth: 0 },
    { startLine: 8, endLine: 8, depth: 1 },
  ]);
});

test('markdown CRLF line endings handled', () => {
  const code = '## Section\r\n\r\nContent.\r\n';
  assert.deepEqual(sectionsOf(code), [{ startLine: 1, endLine: 3, depth: 0 }]);
});

test('markdown fence with trailing text is not a close', () => {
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
  const syms = sectionsOf(code);
  assert.deepEqual(syms, [
    { startLine: 1, endLine: 7, depth: 0 },
    { startLine: 8, endLine: 8, depth: 0 },
  ]);
});

test('markdown indented heading (up to 3 spaces)', () => {
  const code = [
    '# Top',               // line 1
    '',                     // line 2
    '   ## Indented',       // line 3 — valid (3 spaces)
    '',                     // line 4
    'Content.',             // line 5
  ].join('\n');
  const syms = sectionsOf(code);
  assert.deepEqual(syms, [
    { startLine: 1, endLine: 5, depth: 0 },
    { startLine: 3, endLine: 5, depth: 1 },
  ]);
});

test('markdown backtick fence with backtick in info string is not a fence', () => {
  const code = [
    '## Section',           // line 1
    '',                     // line 2
    '``` foo ` bar',        // line 3 — NOT a fence (backtick in info string)
    '## Real Heading',      // line 4 — IS a heading (not inside fence)
    '',                     // line 5
    'Content.',             // line 6
  ].join('\n');
  const syms = sectionsOf(code);
  assert.deepEqual(syms, [
    { startLine: 1, endLine: 3, depth: 0 },
    { startLine: 4, endLine: 6, depth: 0 },
  ]);
});

test('markdown tilde fence with backtick in info string IS valid', () => {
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
  const syms = sectionsOf(code);
  assert.deepEqual(syms, [
    { startLine: 1, endLine: 6, depth: 0 },
    { startLine: 7, endLine: 7, depth: 0 },
  ]);
});

test('markdown trailing newline does not inflate endLine', () => {
  const code = '# Title\n\nContent.\n';  // trailing \n → 4 elements after split, but line 4 is phantom
  const syms = sectionsOf(code);
  assert.deepEqual(syms, [
    { startLine: 1, endLine: 3, depth: 0 },
  ]);
});

test('markdown file with only frontmatter returns empty', () => {
  const code = '---\ntitle: No headings\nauthor: Test\n---\n';
  const syms = sectionsOf(code);
  assert.deepEqual(syms, []);
});

test('markdown unclosed frontmatter within 50 lines treated as not frontmatter', () => {
  const code = '---\ntitle: never closed\n# This IS extracted\n';
  const syms = sectionsOf(code);
  // No closing --- within 50 lines → not frontmatter, parse from start; # heading on line 3 extracted
  assert.deepEqual(syms, [
    { startLine: 3, endLine: 3, depth: 0 },
  ]);
});

test('markdown unicode headings', () => {
  const code = [
    '# 安装指南',             // line 1
    '',                       // line 2
    '## 🚀 Getting Started',  // line 3
    '',                       // line 4
    'Content.',               // line 5
  ].join('\n');
  const syms = sectionsOf(code);
  assert.deepEqual(syms, [
    { startLine: 1, endLine: 5, depth: 0 },
    { startLine: 3, endLine: 5, depth: 1 },
  ]);
});

test('markdown empty file returns empty', () => {
  const syms = sectionsOf('');
  assert.deepEqual(syms, []);
});

// ── Frontmatter 50-line cap test ──

test('markdown frontmatter unclosed beyond 50 lines → headings after line 50 extracted', () => {
  // Build a file: line 1 is '---', lines 2-60 are filler (no closing ---), line 61 is a heading
  const lines = ['---'];
  for (let i = 2; i <= 60; i++) lines.push(`filler line ${i}`);
  lines.push('# Heading After 50');
  const code = lines.join('\n');
  const syms = sectionsOf(code);
  // No closing --- within 50 lines → not frontmatter, parse from start
  // The # on line 61 should be extracted
  assert.deepEqual(syms.at(-1), { startLine: 61, endLine: 61, depth: 0 });
});

// ── Extension case insensitivity test ──

test('.MD (uppercase) works same as .md', () => {
  const code = '# Hello\n\nWorld.\n';
  const syms = sectionsOf(code, '.MD');
  assert.deepEqual(syms, [
    { startLine: 1, endLine: 3, depth: 0 },
  ]);
});

test('isSupported: .MD (uppercase) returns true', () => {
  assert.equal(isSupported('.MD'), true);
});

test('canExtract: .MD (uppercase) returns true', () => {
  assert.equal(canExtract('.MD'), true);
});

test('markdown whitespace-only heading is skipped', () => {
  const code = [
    '# Doc',
    '',
    '## \t',      // whitespace-only — should be skipped
    '',
    '## Real',
    '',
    'Content.',
  ].join('\n');
  const syms = sectionsOf(code);
  assert.deepEqual(syms, [
    { startLine: 1, endLine: 7, depth: 0 },
    { startLine: 5, endLine: 7, depth: 1 },
  ]);
});

test('markdown BOM prefix does not break first heading', () => {
  const code = '﻿# Title\n\nContent.\n';
  const syms = sectionsOf(code);
  assert.deepEqual(syms, [
    { startLine: 1, endLine: 3, depth: 0 },
  ]);
});
