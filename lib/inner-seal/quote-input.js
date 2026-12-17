// lib/inner-seal/quote-input.js — the inner seal's quote input: the estimate assembled from what the host read, the request texts of the range, the carrier sources the request holds ahead of the carrier and the read of the held set.
import { carriedOf, renderCarried } from '../carried-evidence.js';
import { estimateInnerA } from './quote.js';

/**
 * The estimate of sealing a range over `texts`, its request texts, the estimate pricing C for `n` steps, with B the text of the changes `current`, the read of the held files and skills, makes against `earlier`, the carrier sources the request holds ahead of the carrier being built (`carriedOf`, `renderCarried`), priced under `ctp` (`estimateInnerA`). It reads no file and no view: the host reads them and passes the answers.
 * `prune`, where given, takes those changes and answers the ones the seal would write after its pruning, which B is rendered from instead; none leaves B over every change.
 * @param {{ n: number, texts: string[], earlier: object[], current: { paths: Map<string, object>, skills: Map<string, string> }, ctp: { ascii: number, cjk: number }, prune?: (changes: object) => object }} input
 */
export function quoteEstimateOf({ n, texts, earlier, current, ctp, prune }) {
  const changes = carriedOf(earlier, current);
  return estimateInnerA({ n, texts, bText: renderCarried(prune === undefined ? changes : prune(changes)), ctp });
}
