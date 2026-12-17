// The structure cache (`lib/structure-cache.js`): what a port's extraction gave is kept by text, language and the stamp of the grammars that stood, bounded, and a failed extraction is kept for no later caller.
import test from 'node:test';
import assert from 'node:assert/strict';

import { cachedExtract } from '../lib/structure-cache.js';

// An extraction over the production shape: a fresh model array for each text it gives, or null; `calls` records what it was asked, apart from what it answers.
const modelOf = code => [{ lines: [code.length], lowPriority: false, head: false, bodies: [] }];
function counting(answer = modelOf) {
  const calls = [];
  return { calls, extract: (code, ext) => { calls.push([code, ext]); return answer(code, ext); } };
}
const BOUNDS = { stamp: () => 0, maxEntries: 100, maxChars: 1_000_000, lineChars: 1 };

test('the same text and language is extracted once and gives the same model back, another text or another language its own extraction', () => {
  const { calls, extract } = counting();
  const cached = cachedExtract(extract, BOUNDS);
  const first = cached('const a = 1;', '.js');
  assert.equal(cached('const a = 1;', '.js'), first);
  assert.equal(cached('const a = 1;', '.JS'), first, 'the language is the lowercased extension');
  assert.equal(calls.length, 1);
  assert.notEqual(cached('const b = 2;', '.js'), first);
  assert.notEqual(cached('const a = 1;', '.ts'), first);
  assert.equal(calls.length, 3);
});

test('past either bound the least recently used entry goes, not the other entry of the same text, and a later call for it extracts again', () => {
  for (const bounds of [{ maxEntries: 2, maxChars: 1_000_000 }, { maxEntries: 100, maxChars: 10 }]) {
    const { calls, extract } = counting();
    const cached = cachedExtract(extract, { stamp: () => 0, lineChars: 1, ...bounds });
    cached('aaaa', '.js');
    cached('aaaa', '.ts');
    cached('aaaa', '.js');
    cached('bbbb', '.js');
    assert.equal(calls.length, 3, JSON.stringify(bounds));
    cached('aaaa', '.js');
    assert.equal(calls.length, 3, `${JSON.stringify(bounds)}: the entry used last stays, the same text's other entry being older`);
    cached('aaaa', '.ts');
    assert.equal(calls.length, 4, `${JSON.stringify(bounds)}: the least recently used entry was dropped`);
  }
});

test('a throw and a null are not stored: the next call asks the port again', () => {
  let answer = () => { throw new Error('parser fault'); };
  const { calls, extract } = counting(() => answer());
  const cached = cachedExtract(extract, BOUNDS);
  assert.throws(() => cached('x', '.js'), /parser fault/);
  answer = () => null;
  assert.equal(cached('x', '.js'), null);
  assert.equal(cached('x', '.js'), null);
  const model = modelOf('x');
  answer = () => model;
  assert.equal(cached('x', '.js'), model);
  assert.equal(cached('x', '.js'), model);
  assert.equal(calls.length, 4);
});

test('an entry weighs its text and a charge for each of its lines, and a result that cannot fit is given and not held, the entries that fit staying', () => {
  const { calls, extract } = counting();
  const cached = cachedExtract(extract, { stamp: () => 0, maxEntries: 100, maxChars: 100, lineChars: 10 });
  const kept = cached('short', '.md');
  const dense = '\n'.repeat(30);
  const first = cached(dense, '.md');
  assert.notEqual(cached(dense, '.md'), first, 'a text shorter than the bound whose lines weigh more is extracted again each time');
  assert.equal(cached('short', '.md'), kept, 'what did not fit evicted nothing');
  assert.equal(calls.length, 3);
});
