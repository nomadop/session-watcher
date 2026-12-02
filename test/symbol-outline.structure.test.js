// `extractStructure`, the entry of `lib/symbol-outline.js` to the structure model: which path a text takes and with which grammar. The model each path builds is the subject of `test/structure-model.test.js`.
import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { extractStructure, initParser, loadGrammar, loadGrammarBytes } from '../lib/symbol-outline.js';
import { PYTHON_ASSET, fixtureBytes } from './helpers/grammar-assets.js';

const NM = join(dirname(fileURLToPath(import.meta.url)), '..', 'node_modules');

before(async () => {
  await initParser({ wasmDir: join(NM, 'web-tree-sitter') });
  await loadGrammar('.js', { wasmDir: join(NM, 'tree-sitter-javascript') });
});

const code = (lines, ...bodies) => ({ lines, lowPriority: false, head: false, bodies });
const head = (lines, ...bodies) => ({ lines, lowPriority: false, head: true, bodies });

test('Markdown takes its sections from the heading scan, whose recognition range decides what is a heading', () => {
  assert.deepEqual(extractStructure(['intro', '# A', 'text', '## A1', 'deep', '#### four', '```', '# fenced', '```'].join('\n'), '.md'), [
    code([1]),
    head([2], [code([3]), head([4], [code([5]), code([6]), code([7]), code([8]), code([9])])]),
  ]);
});

test('a grammar format is parsed with the loaded grammar its extension names', () => {
  assert.deepEqual(extractStructure('function f() {\n  go();\n}', '.JS'), [head([1, 3], [code([2])])]);
});

test('a grammar given as `language` parses in place of a loaded one; without either there is no model', async () => {
  const text = 'def f():\n    return 1';
  assert.equal(extractStructure(text, '.py'), null);
  const language = await loadGrammarBytes(fixtureBytes(PYTHON_ASSET));
  assert.deepEqual(extractStructure(text, '.py', language), [head([1], [code([2])])]);
  assert.equal(extractStructure('x = 1\n', '.rb'), null);
});
