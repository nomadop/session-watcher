// lib/structure-fill.js — the lines of one file that a structure model and a threshold select (`CONTEXT.md` File Valuation): the same fill at a larger threshold only adds lines, and on any path of nested layers what it costs stays within the threshold.
//
// A layer takes, in this order: the attributed lines of its heads, at no cost; its other code items in source order, each whole on its attributed own lines, until the first that does not fit; when every one of them is taken, each body of the layer filled with the whole remainder, otherwise only the heads below; when those are all taken whole as well, its low-priority items in source order from the smallest of the remainder and what each layer below returns. An item without attributed own lines costs nothing and stops nothing.

/**
 * @typedef {{ lines: number[], lowPriority: boolean, head: boolean, bodies: Item[][] }} Item
 */

const UNFINISHED = { finished: false, residual: 0 };

/**
 * The line numbers, ascending, that filling `model` to `threshold` selects among `attributed`.
 * @param {Item[]} model the root layer
 * @param {Set<number>} attributed
 * @param {number} threshold
 * @param {(lines: number[]) => number} costOf the cost of one item from its attributed own line numbers, ascending
 * @returns {number[]}
 */
export function fillStructure(model, attributed, threshold, costOf) {
  const selected = [];
  const heldOf = item => item.lines.filter(line => attributed.has(line));
  const bodiesOf = layer => layer.flatMap(item => item.bodies);
  const take = lines => { for (const line of lines) selected.push(line); };

  const takeHeads = layer => {
    for (const item of layer) if (item.head) take(heldOf(item));
  };
  const headsOnly = layer => {
    takeHeads(layer);
    bodiesOf(layer).forEach(headsOnly);
  };
  // Whole items of `kind` in source order while they fit `budget`: the budget left, or null at the first that does not fit.
  const takeWhole = (layer, kind, budget) => {
    let left = budget;
    for (const item of layer) {
      if (!kind(item)) continue;
      const lines = heldOf(item);
      if (lines.length === 0) continue;
      const cost = costOf(lines);
      if (cost > left) return null;
      take(lines);
      left -= cost;
    }
    return left;
  };

  // The layer filled to `budget`: whether it was taken whole, and if so what is left for the low-priority items above.
  const fillLayer = (layer, budget) => {
    takeHeads(layer);
    const left = takeWhole(layer, item => !item.head && !item.lowPriority, budget);
    if (left === null) {
      bodiesOf(layer).forEach(headsOnly);
      return UNFINISHED;
    }
    let finished = true;
    let residual = left;
    for (const body of bodiesOf(layer)) {
      const below = fillLayer(body, left);
      finished &&= below.finished;
      residual = Math.min(residual, below.residual);
    }
    if (!finished) return UNFINISHED;
    const unspent = takeWhole(layer, item => item.lowPriority, residual);
    return unspent === null ? UNFINISHED : { finished: true, residual: unspent };
  };

  fillLayer(model, threshold);
  return selected.sort((a, b) => a - b);
}
