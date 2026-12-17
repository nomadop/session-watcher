// lib/inner-seal/mechanical-prune.js — the mechanical pruning rule: of a file's candidates (what the carrier would newly write, `omit`ted lines aside) it removes the orphans (`orphansOf`) and has the selector of the handoff tiers choose among the rest at `S`, without the seal's score, a tool name, a frozen event or an Attribution Record. Only candidates are removed; the lines earlier carriers carry are untouched, and there is no put-back. A file left with no candidate does not reach the selector and keeps none; a selector that answers null (no candidate lies in the file's current lines) leaves the file unpruned, orphans included. The replay script `scripts/mechanical-rule-replay.mjs` reads its orphans from `orphansOf`, so the shape is written once.
import { carriedSourcesOf, foldCarried } from '../carried-evidence.js';

/** The tier every candidate the rule keeps is selected at and every pruned line is recorded under. */
export const MECHANICAL_TIER = 'S';

/**
 * The candidates that are orphans: held = (`base` − `withdraw`) ∪ `written` ∪ `candidates`, and an orphan is a candidate `n` with `n − 1` and `n + 1` both outside held.
 * @param {{ candidates: number[], written: number[], base?: Iterable<number>, withdraw?: number[] }} request `written` is every line number the entry writes, those its `omit` leaves out included; `base` the line numbers the earlier carriers carry
 * @returns {Set<number>}
 */
export function orphansOf({ candidates, written, base, withdraw }) {
  const held = new Set(base);
  for (const number of withdraw ?? []) held.delete(number);
  for (const number of written) held.add(number);
  for (const number of candidates) held.add(number);
  return new Set(candidates.filter(number => !held.has(number - 1) && !held.has(number + 1)));
}

/**
 * The mechanical rule as a strategy for `pruneChanges`. It answers one of two shapes: `null`, which leaves the file unpruned (the selector answered null), or `{ keep, tier: 'S' }`, where `keep` is the array of the lines to keep, `[]` where every candidate is an orphan (the selector is not asked). Otherwise `keep` is what `selectLines({ resourceKey, text, lines, tier })` selects of the candidates that are no orphan, in line order, over the whole text `current.paths.get(entry.path).read.text` of the `current` the caller hands in, so a commit and a quote each answer over their own read. A throw of `selectLines` is not caught.
 * @param {{ earlier: object[], selectLines: (request: { resourceKey: string, text: string, lines: number[], tier: string }) => ?number[] }} options `earlier` the carrier sources the request holds ahead of the carrier, folded once here as `carriedOf` folds them
 * @returns {(request: { entry: object, candidates: Array<[number, string]>, current: object }) => (null | { keep: number[], tier: string })}
 */
export function mechanicalStrategy({ earlier, selectLines }) {
  const base = foldCarried(carriedSourcesOf(earlier)).paths;
  return ({ entry, candidates, current }) => {
    const numbers = candidates.map(([number]) => number).sort((a, b) => a - b);
    const orphans = orphansOf({
      candidates: numbers,
      written: (entry.write ?? []).map(([number]) => number),
      base: base.get(entry.path)?.lines.keys(),
      withdraw: entry.withdraw,
    });
    const rest = numbers.filter(number => !orphans.has(number));
    const keep = rest.length === 0 ? [] : selectLines({ resourceKey: entry.path, text: current.paths.get(entry.path).read.text, lines: rest, tier: MECHANICAL_TIER });
    return keep === null ? null : { keep, tier: MECHANICAL_TIER };
  };
}
