// lib/inner-seal/merged-prune.js — the merged pruning rule: the strategy `pruneChanges` takes (`lib/inner-seal/prune.js`) that prices every newly attributed line at one cap first and then lets the formal tier and the committing score judge the reread lines.
//
// A file's candidates are the lines its entry writes and its `omit` does not leave out. Each selection of a file is the selector's answer (`selectedLinesOf` of `lib/file-valuation.js`) over the file's whole text and the whole candidate list, at a tier or at `threshold: MERGED_FILL_CAP`; the selections are combined line by line afterwards, never by handing a subset to the selector. `cap` is that threshold fill, `F` the formal tier of the file, `t` the committing summary's score for it where it is one of `SCORE_TIERS`, and a reread line a candidate whose text fingerprint is in the `pruned` state under the file's path in the table.
//   quote:  keep cap ∪ (reread ∩ sel(F)); no score is read.
//   commit: new part = sel(t) for a `t` of N, R or S, else cap; reread part = reread ∩ sel(F) ∩ sel(t), cap for a missing `t`; keep their union, the new part taken over every candidate, reread lines included.
// A selector answer of null (no usable candidate line) leaves the file unpruned. Where `formalTierOf` is null there is no formal tier and no reread line. The file's pruned record takes the smaller of `t` and B, B where `t` is missing or at the quote.
import { MERGED_FILL_CAP } from '../constants.js';
import { fingerprintsOf, lineStateOf } from '../carrier-state-table.js';
import { SCORE_TIERS } from '../resource-key.js';

const CAP = 'cap';
const RECORD_CEILING = 'B';
const isTier = value => SCORE_TIERS.includes(value);

/**
 * @param {{ stage: 'quote' | 'commit', selectLines: (request: { resourceKey: string, text: string, lines: number[], tier?: string, threshold?: number }) => ?number[],
 *   table: object, formalTierOf: ?((path: string) => string), scores?: object }} options `stage` is told apart from the absence of `scores`, which a commit may have; `table` is the carrier state table of the open Context Epoch (`lib/carrier-state-table.js`)
 * @returns {(request: { entry: object, candidates: Array<[number, string]>, current: object }) => ?{ keep: number[], tier: string }}
 */
export function mergedStrategy({ stage, selectLines, table, formalTierOf, scores }) {
  return ({ entry, candidates, current }) => {
    const numbers = candidates.map(([number]) => number);
    const text = current.paths.get(entry.path).read.text;
    const asked = new Map();
    const sel = (key) => {
      if (!asked.has(key)) {
        const lines = selectLines({ resourceKey: entry.path, text, lines: numbers, ...(key === CAP ? { threshold: MERGED_FILL_CAP } : { tier: key }) });
        asked.set(key, lines === null ? null : new Set(lines));
      }
      return asked.get(key);
    };

    const formal = formalTierOf === null ? null : formalTierOf(entry.path);
    const fingerprints = fingerprintsOf(candidates.map(([, line]) => line));
    const reread = formal === null ? [] : numbers.filter((_, index) => lineStateOf(table, entry.path, fingerprints[index]) === 'pruned');
    const t = stage === 'commit' && isTier(scores?.[entry.path]) ? scores[entry.path] : null;

    const keys = stage === 'quote' ? [CAP] : [['N', 'R', 'S'].includes(t) ? t : CAP];
    if (reread.length > 0) keys.push(formal, ...(stage === 'commit' ? [t ?? CAP] : []));
    const sets = new Map(keys.map(key => [key, sel(key)]));
    if ([...sets.values()].includes(null)) return null;

    const keep = new Set(sets.get(keys[0]));
    for (const number of reread) {
      if (keys.slice(1).every(key => sets.get(key).has(number))) keep.add(number);
    }
    const tier = t === null || SCORE_TIERS.indexOf(t) > SCORE_TIERS.indexOf(RECORD_CEILING) ? RECORD_CEILING : t;
    return { keep: [...keep].sort((a, b) => a - b), tier };
  };
}
