// lib/slot-partition.js — the cut points of a note slot partition: which main calls of a Context Epoch a note slot starts before, chosen by one deterministic minimization over the gap tiers. Takes only the tier of each gap and the parameter object; deciding a gap's tier and a cue's distinctness is its caller's.
import { SLOT_SEGMENTATION } from './constants.js';

/**
 * The key of `SLOT_SEGMENTATION.naturalLengths` each gap tier cuts at: `a` a user message, `b` a host stop, `c` a distinct non-anchor, `d` an indistinct non-anchor.
 */
export const GAP_TIERS = Object.freeze({ a: 'user', b: 'hostStop', c: 'distinct', d: 'indistinct' });

// The cost of a cut at a gap: the square of its tier's natural length.
function cutCostOf(gap, naturalLengths) {
  if (!Object.hasOwn(GAP_TIERS, gap)) {
    throw new TypeError(`slot partition: gap tier ${String(gap)} is none of ${Object.keys(GAP_TIERS).join(', ')}`);
  }
  const key = GAP_TIERS[gap];
  const length = naturalLengths[key];
  if (!Number.isSafeInteger(length) || length < 1) {
    throw new RangeError(`slot partition: natural length ${key} is ${String(length)}, not a positive integer`);
  }
  return length * length;
}

/**
 * The cut points that minimize the sum of the squared segment lengths plus the cost of each cut, with no bound on a segment's length. A segment's length is its number of main calls, the first call is a forced, free cut, and a cut before a call costs the square of the natural length of that call's gap tier. Of equal totals the solution with fewer cuts wins, then the lexicographically smaller cut sequence.
 * @param {{ gap?: 'a' | 'b' | 'c' | 'd' | null }[]} calls The main calls in order, from the start: each call's `gap` is the tier of the gap before it. The first call's gap is not read, since the start is a cut whatever precedes it.
 * @param {{ naturalLengths: { user: number, hostStop: number, distinct: number, indistinct: number } }} [params] Positive integers; defaults to the constants.
 * @returns {number[]} The indices into `calls`, ascending and from 1, of the calls a slot starts before; the start is never listed.
 */
export function partitionSlots(calls, params = SLOT_SEGMENTATION) {
  const count = calls.length;
  if (count < 2) return [];
  const cutCost = calls.map((call, index) => (index === 0 ? 0 : cutCostOf(call.gap, params.naturalLengths)));
  // For a segment that starts at `start`, the best partition of the calls from there on, the cost of the cut at `start` itself left out: its total, its number of cuts, and the call the following segment starts before (`count` when there is none). Every start from 1 is a candidate cut, so each start scans every later end.
  const total = new Array(count + 1);
  const cuts = new Array(count + 1);
  const next = new Array(count + 1);
  for (let start = count - 1; start >= 0; start--) {
    let bestTotal = Infinity;
    let bestCuts = Infinity;
    let bestNext = count;
    for (let end = start + 1; end <= count; end++) {
      const closing = end < count;
      const candidateTotal = (end - start) ** 2 + (closing ? cutCost[end] + total[end] : 0);
      const candidateCuts = closing ? 1 + cuts[end] : 0;
      // The ends are scanned in ascending order and a candidate replaces the best only by a smaller total, or by fewer cuts at an equal total. The first cut is therefore the smallest one among equal solutions, and the part after it is the best for its own start by the same rule, so the cut sequence is the lexicographically smallest.
      if (candidateTotal < bestTotal || (candidateTotal === bestTotal && candidateCuts < bestCuts)) {
        bestTotal = candidateTotal;
        bestCuts = candidateCuts;
        bestNext = end;
      }
    }
    total[start] = bestTotal;
    cuts[start] = bestCuts;
    next[start] = bestNext;
  }
  const chosen = [];
  for (let at = next[0]; at < count; at = next[at]) chosen.push(at);
  return chosen;
}
