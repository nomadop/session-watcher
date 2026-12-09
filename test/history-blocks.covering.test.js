// test/history-blocks.covering.test.js — `coveringSweep`, the scan's one pass over the blocks for rows in ascending order: it
// answers what `coveringBlock` answers row by row, and the intervals it compares are in the blocks and the rows, not in their product.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { coveringBlock, coveringSweep } from '../lib/history-blocks.js';

const block = (key, end) => ({ key, end });
const ascending = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => from + i);

const SHAPES = {
  none: [],
  disjoint: [block(1, 4), block(6, 9), block(12, 12)],
  nested: [block(1, 20), block(5, 8), block(7, 7)],
  overlapping: [block(1, 10), block(8, 15), block(14, 16)],
  'a long block behind short ones': [block(1, 30), block(3, 4), block(6, 7), block(10, 11)],
  'a long block with a block inside it that ends before a later one starts': [block(1, 30), block(3, 4), block(5, 9), block(7, 8), block(20, 22)],
  'blocks of one key': [block(1, 3), block(1, 6), block(4, 5)],
};

for (const [name, blocks] of Object.entries(SHAPES)) {
  test(`coveringSweep gives, row by row, the block coveringBlock gives: ${name}`, () => {
    const rows = ascending(-2, 34);
    assert.deepEqual(coveringSweep(blocks, rows), rows.map(row => coveringBlock(blocks, row)));
  });
}

test('coveringSweep answers the blocks themselves, a row asked twice the same, and nothing for no rows', () => {
  const blocks = [block(1, 4), block(6, 9)];
  assert.deepEqual(coveringSweep(blocks, [2, 2, 5, 8]), [blocks[0], blocks[0], null, blocks[1]]);
  assert.deepEqual(coveringSweep(blocks, []), []);
});

// The blocks of a shape whose `key` and `end` are values that count every comparison made with them: a value copied out of a
// block is still counted where it is compared. The work of the pass is the comparisons of intervals it makes.
function probed(shape) {
  const probes = { comparisons: 0 };
  const counted = value => ({ [Symbol.toPrimitive]() { probes.comparisons++; return value; } });
  return { blocks: shape.map(({ key, end }) => ({ key: counted(key), end: counted(end) })), probes };
}

// A row that lies between blocks, a row past every block, and a block that lies under blocks that are over: each leaves a search
// that looks back over the blocks before it with all of them to look at.
const WORK = {
  'rows between many blocks': [Array.from({ length: 300 }, (_, i) => block(10 * i + 1, 10 * i + 5)), ascending(0, 3010)],
  'rows past many blocks': [Array.from({ length: 300 }, (_, i) => block(10 * i + 1, 10 * i + 5)), ascending(3000, 6000)],
  'one long block before many short ones': [[block(1, 100000), ...Array.from({ length: 300 }, (_, i) => block(10 * i + 11, 10 * i + 15))], ascending(0, 3020)],
  'many rows and the blocks one by one': [Array.from({ length: 200 }, (_, i) => block(100 * i + 1, 100 * i + 90)), ascending(0, 19999)],
};

for (const [name, [shape, rows]] of Object.entries(WORK)) {
  test(`coveringSweep compares the interval of a block no more than twice for each row and each block, and answers as coveringBlock does: ${name}`, () => {
    const { blocks, probes } = probed(shape);
    const covering = coveringSweep(blocks, rows);
    assert.ok(probes.comparisons <= 2 * (rows.length + blocks.length), `${probes.comparisons} comparisons for ${rows.length} rows and ${blocks.length} blocks`);
    const indexIn = (list, each) => (each === null ? null : list.indexOf(each));
    assert.deepEqual(covering.map(each => indexIn(blocks, each)), rows.map(row => indexIn(shape, coveringBlock(shape, row))));
  });
}
