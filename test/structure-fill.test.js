// Structure fill: the lines `fillStructure` selects from a hand-written structure model for a threshold. A model item is `{ lines, lowPriority, head, bodies }`; the cost of an item is the count of its attributed own lines, so every budget here is counted in lines.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';

import { fillStructure } from '../lib/structure-fill.js';

const code = (lines, ...bodies) => ({ lines, lowPriority: false, head: false, bodies });
const head = (lines, ...bodies) => ({ lines, lowPriority: false, head: true, bodies });
const low = lines => ({ lines, lowPriority: true, head: false, bodies: [] });

const lineCount = lines => lines.length;
const allOf = model => {
  const lines = [];
  const walk = layer => layer.forEach(item => { for (const line of item.lines) lines.push(line); item.bodies.forEach(walk); });
  walk(model);
  return lines;
};
const fill = (model, threshold, { attributed = allOf(model), costOf = lineCount } = {}) =>
  fillStructure(model, new Set(attributed), threshold, costOf);

describe('rule 1: heads', () => {
  test('a head is taken whatever the threshold, and costs nothing', () => {
    const model = [head([1, 2], [code([3])]), code([5])];
    assert.deepEqual(fill(model, 0), [1, 2]);
    assert.deepEqual(fill(model, 2), [1, 2, 3, 5]);
  });

  test('a head below a layer whose code is not all taken is still taken', () => {
    const model = [code([1, 2, 3]), head([4], [head([5], [code([6])]), code([8])])];
    assert.deepEqual(fill(model, 2), [4, 5]);
  });

  test('only the attributed lines of a head are taken', () => {
    const model = [head([1, 2, 3], [code([4])])];
    assert.deepEqual(fill(model, 0, { attributed: [2, 4] }), [2]);
  });
});

describe('rule 2: code items in source order', () => {
  test('an item is taken with all its attributed lines or not at all, and is costed on exactly those lines', () => {
    const asked = [];
    const costOf = lines => { asked.push(lines); return lines.length; };
    const model = [code([1, 2, 3, 4])];
    assert.deepEqual(fill(model, 2, { attributed: [1, 2, 4], costOf }), []);
    assert.deepEqual(fill(model, 3, { attributed: [1, 2, 4], costOf }), [1, 2, 4]);
    assert.deepEqual(asked, [[1, 2, 4], [1, 2, 4]]);
  });

  test('the first item that does not fit stops the layer; a later one that would fit is not taken', () => {
    const model = [code([1, 2]), code([3, 4, 5]), code([6])];
    assert.deepEqual(fill(model, 4), [1, 2]);
    assert.deepEqual(fill(model, 6), [1, 2, 3, 4, 5, 6]);
  });

  test('an item without attributed lines is not costed and does not stop the items after it', () => {
    const asked = [];
    const costOf = lines => { asked.push(lines); return lines.length; };
    const model = [code([1, 2, 3]), code([4])];
    assert.deepEqual(fill(model, 1, { attributed: [4], costOf }), [4]);
    assert.deepEqual(asked, [[4]]);
  });

  test('heads are not code items of the layer: they neither spend its budget nor stop it', () => {
    const model = [code([1]), head([2, 3, 4], [code([5])]), code([7])];
    assert.deepEqual(fill(model, 3), [1, 2, 3, 4, 5, 7]);
  });
});

describe('rule 3: what the layers below receive', () => {
  test('every body and control block gets the whole remainder, not a share of it', () => {
    const model = [code([1]), head([2], [code([3, 4])]), code([6], [code([7, 8])])];
    assert.deepEqual(fill(model, 4), [1, 2, 3, 4, 6, 7, 8]);
  });

  test('the bodies of one item under one body node each get the whole remainder, so what that body node holds is not capped', () => {
    const model = [head([1], [code([2], [code([3, 4])], [code([5, 6])])])];
    assert.deepEqual(fill(model, 3), [1, 2, 3, 4, 5, 6]);
  });

  test('a body that cannot take its code within the remainder takes only its heads, and its sibling bodies are unaffected', () => {
    const model = [head([1], [code([2, 3, 4]), head([5], [code([6])])]), head([8], [code([9])])];
    assert.deepEqual(fill(model, 2), [1, 5, 8, 9]);
  });

  test('when the code of a layer is not all taken, the layers below it take only heads', () => {
    const model = [
      code([1]),
      head([2], [code([3]), head([4], [code([5])])]),
      code([7], [code([8])]),
      code([10, 11, 12]),
    ];
    assert.deepEqual(fill(model, 3), [1, 2, 4, 7]);
  });

  test('an item without attributed lines does not keep its body from the remainder', () => {
    const model = [code([1, 3], [code([2])])];
    assert.deepEqual(fill(model, 1, { attributed: [2] }), [2]);
  });
});

describe('rule 4: low-priority items', () => {
  test('are taken after the code of the layer, whatever their place in it', () => {
    const model = [low([1]), code([2, 3])];
    assert.deepEqual(fill(model, 2), [2, 3]);
    assert.deepEqual(fill(model, 3), [1, 2, 3]);
  });

  test('take from the smallest of the layer remainder and what every layer below returns', () => {
    const model = [low([1, 2]), head([3], [code([4, 5, 6])]), code([8], [code([9])])];
    assert.deepEqual(fill(model, 4), [3, 4, 5, 6, 8, 9]);
    assert.deepEqual(fill(model, 5), [3, 4, 5, 6, 8, 9]);
    assert.deepEqual(fill(model, 6), [1, 2, 3, 4, 5, 6, 8, 9]);
  });

  test('are taken whole, in source order, and the first that does not fit stops them', () => {
    const model = [code([1]), low([2, 3]), low([4, 5, 6]), low([7])];
    assert.deepEqual(fill(model, 5), [1, 2, 3]);
    assert.deepEqual(fill(model, 7), [1, 2, 3, 4, 5, 6, 7]);
  });

  test('wait for every layer below to be taken whole', () => {
    const model = [low([1]), head([2], [code([3, 4, 5])])];
    assert.deepEqual(fill(model, 2), [2]);
  });

  test('wait for the low-priority items of the layers below, which take from the same remainder first', () => {
    const model = [low([1]), head([2], [code([3]), low([4, 5])])];
    assert.deepEqual(fill(model, 2), [2, 3]);
    assert.deepEqual(fill(model, 3), [2, 3, 4, 5]);
    assert.deepEqual(fill(model, 4), [1, 2, 3, 4, 5]);
  });

  test('without attributed lines are not costed and do not stop those after them', () => {
    const model = [code([1]), low([2]), low([3])];
    assert.deepEqual(fill(model, 2, { attributed: [1, 3] }), [1, 3]);
  });

  test('a layer below that is not all taken returns nothing, whatever it left unspent', () => {
    const model = [low([1]), head([2], [low([3, 4, 5]), code([6])])];
    assert.deepEqual(fill(model, 3), [2, 6]);
  });
});

describe('threshold zero', () => {
  test('leaves only the heads', () => {
    const model = [low([1]), head([2], [code([3]), head([4], [code([5])]), low([6])]), code([8])];
    assert.deepEqual(fill(model, 0), [2, 4]);
  });
});

// More lines than a call takes as arguments.
const LARGE = 1 << 18;

describe('items of any size', () => {
  test('a head, a code item and a low-priority item are each taken whole however many lines they hold', () => {
    const lines = Array.from({ length: LARGE }, (_, i) => i + 1);
    assert.equal(fill([head(lines, [])], 0).length, LARGE);
    assert.equal(fill([code(lines)], LARGE).length, LARGE);
    assert.equal(fill([low(lines)], LARGE).length, LARGE);
  });
});
