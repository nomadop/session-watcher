// lib/topic-grouping.js — the grouping interface of the topic directory: the tokenizer a title is cut
// by, and `groupTopics`, which cuts the titles of one page into groups under a name and hands the page selector `TOPIC_CUTS` or fewer
// differently grouped cuts of it. The selector knows nothing of how the groups are found, nor of the constants below.
//
// The groups are the clusters of Carrot2's Lingo, compiled to JavaScript (`vendor/lingo/`); this module alone imports the compiled
// artifact, and importing it evaluates none of it: the engine starts on the first call that needs it and the one instance serves the
// rest. There is no other grouper to fall back to, so an engine that fails to start fails the call.
import { createHash } from 'node:crypto';
import { TOPIC_CUTS } from './constants.js';
import { folderLine } from './history-render.js';
import { lineWeight } from './turn-history-budget.js';
import lingo from './vendor/lingo.cjs';

// ── Tokenizer ────────────────────────────────────────────────────────────────

const SEGMENTER = new Intl.Segmenter('zh', { granularity: 'word' });
const STOP_CHARACTERS = new Set([...'的与和及了在是中等对把']);
const BLANK = /^[\t\p{Zs}]*$/u;
const NUMBER = /^\p{N}+$/u;

/**
 * The words of a title. Punctuation cuts the title into stretches and the segmenter into words; blank segments are skipped, and a
 * segment that is no word, a stop character or a number ends the run of tokens it stood in, so that no name runs across it. A
 * token is NFC while its span is the span of the title as written.
 * @returns {{ segments: { text: string, start: number, end: number, kind: 'token' | 'stop' | 'number' }[], runs: object[][], length: number }}
 *   `segments` the words in title order, the tokens among them in `runs` (the same objects), `length` the count of all the tokens.
 */
export function tokenizeTitle(title) {
  const segments = [], runs = [];
  for (const stretch of title.matchAll(/[^\p{P}]+/gu)) {
    let run = null;
    for (const { segment, index, isWordLike } of SEGMENTER.segment(stretch[0])) {
      if (BLANK.test(segment)) continue;
      if (!isWordLike) { run = null; continue; }
      const text = segment.normalize('NFC');
      const start = stretch.index + index;
      const kind = STOP_CHARACTERS.has(segment) ? 'stop' : NUMBER.test(segment) ? 'number' : 'token';
      const word = { text, start, end: start + segment.length, kind };
      segments.push(word);
      if (kind !== 'token') { run = null; continue; }
      if (!run) runs.push(run = []);
      run.push(word);
    }
  }
  return { segments, runs, length: runs.reduce((all, run) => all + run.length, 0) };
}

/** The text Lingo reads a title as: its tokens, each run of them joined by a space and the runs by ` | `, the sentence break. */
const documentOf = ({ runs }) => runs.map(run => run.map(({ text }) => text).join(' ')).join(' | ');

// ── Lingo ────────────────────────────────────────────────────────────────────

let engine = null;

/** The clusters Lingo finds in documents of tokens that are each separated by a space and the runs by ` | `: `[{ label, members }]`, `members` the indexes of the documents, ascending. */
export function lingoClusters(documents) {
  engine ??= lingo.create();
  return engine.cluster(documents);
}

const analyse = topics => [...topics].sort((a, b) => a.position - b.position)
  .map(({ position, title }) => ({ position, title, cut: tokenizeTitle(title) }));

// ── Candidates ───────────────────────────────────────────────────────────────

const gcd = (a, b) => { while (b) [a, b] = [b, a % b]; return a; };
const fraction = (numerator, denominator) => { const divisor = gcd(numerator, denominator); return [numerator / divisor, denominator / divisor]; };

/**
 * The name a label is printed as: the title's own writing of its words, found by the label as it stands and failing that by its
 * lower case, in the first title and place a window of tokens matches. The writing, its white space as one space and NFC, must cut
 * again into just the window's tokens as one run, else the window is passed over: a name the segmenter would read as other words, or
 * one a break of the title runs across, is no name.
 * @returns {{ name: string, words: string[] } | null} `words` the name's tokens, lower case.
 */
function nameOf(label, analysed) {
  const words = label.split(' ');
  for (const fold of [word => word, word => word.toLowerCase()]) {
    for (const { title, cut } of analysed) {
      const tokens = cut.runs.flat();
      for (let at = 0; at + words.length <= tokens.length; at++) {
        const window = tokens.slice(at, at + words.length);
        if (!window.every(({ text }, i) => fold(text) === fold(words[i]))) continue;
        const name = title.slice(window[0].start, window[window.length - 1].end).normalize('NFC').replace(/\s+/gu, ' ');
        if (documentOf(tokenizeTitle(name)) === window.map(({ text }) => text).join(' ')) return { name, words: words.map(word => word.toLowerCase()) };
      }
    }
  }
  return null;
}

/** The share of a title's tokens that the name's words take, when one of its runs holds them in a row, case folded; else nothing. */
function shareOf({ runs, length }, words) {
  const hit = runs.some(run => run.some((_, at) => words.every((word, i) => run[at + i]?.text.toLowerCase() === word)));
  return hit ? fraction(words.length, length) : [0, 1];
}

/**
 * The groups a set of Lingo clusters stands for on the page, each `{ name, members, q }`: `members` the storage positions, ascending,
 * `q` the share of each member's tokens the name takes as a `[numerator, denominator]` in lowest terms. A cluster whose label has no
 * name (see `nameOf`) is dropped.
 * @param topics the page, `[{ position, title }]`; the clusters' `members` index them in the order of `position`.
 */
export function candidatesOf(topics, clusters) {
  return candidatesFrom(analyse(topics), clusters);
}

function candidatesFrom(analysed, clusters) {
  const candidates = [];
  for (const { label, members } of clusters) {
    const named = nameOf(label, analysed);
    if (!named) continue;
    const held = [...members].sort((a, b) => a - b).map(index => analysed[index]);
    candidates.push({ name: named.name, members: held.map(({ position }) => position), q: held.map(({ cut }) => shareOf(cut, named.words)) });
  }
  return candidates;
}

// ── Cuts ─────────────────────────────────────────────────────────────────────

// Two cuts are the same grouping to a reader when their sets of member pairs overlap by at least this share (of the union).
const NEAR_DUPLICATE = [9, 10];
const HASH_ORDERS = 16;

const byBytes = (a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b));
const compareBig = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const compareFractions = ([a, b], [c, d]) => compareBig(a * d, b * c);
const signatureOf = ({ name, members, q }) => JSON.stringify([name, members, q.map(([numerator, denominator]) => `${numerator}/${denominator}`)]);

/** A candidate with what the orders sort by: its folder line's weight, the sum and the mean of its q, and the sum per weight, each exact. */
function priced(candidate) {
  const cost = lineWeight(folderLine([candidate.name]));
  let sum = [0n, 1n];
  for (const [numerator, denominator] of candidate.q) sum = fraction(sum[0] * BigInt(denominator) + BigInt(numerator) * sum[1], sum[1] * BigInt(denominator));
  return {
    ...candidate, cost, sum,
    mean: [sum[0], sum[1] * BigInt(candidate.members.length)],
    value: [sum[0], sum[1] * BigInt(cost)],
    signature: signatureOf(candidate),
  };
}

// The sort keys, each `(a, b) => sign`; an order is its keys in turn and then the candidate's signature in UTF-8 bytes.
const higher = field => (a, b) => compareFractions(b[field], a[field]);
const larger = (a, b) => b.members.length - a.members.length;
const smaller = (a, b) => a.members.length - b.members.length;
const costlier = (a, b) => b.cost - a.cost;
const cheaper = (a, b) => a.cost - b.cost;
const nameAscending = (a, b) => byBytes(a.name, b.name);
const nameDescending = (a, b) => byBytes(b.name, a.name);
const inOrder = (...keys) => (a, b) => {
  for (const key of keys) {
    const sign = key(a, b);
    if (sign) return sign;
  }
  return byBytes(a.signature, b.signature);
};

// The orders of the pool, in turn; a cut is the pool's greedy occupation of the page in one of them. The hash orders follow the named
// ones: the salt is the index, the signature what is hashed. Each is a function of the pool to the comparator that sorts it.
const NAMED_ORDERS = [
  inOrder(higher('value'), higher('sum'), cheaper),   // score per cost
  inOrder(higher('sum'), higher('mean'), cheaper),    // score
  inOrder(higher('mean'), higher('sum'), cheaper),    // mean
  inOrder(larger, higher('sum'), cheaper),            // large
  inOrder(smaller, higher('mean'), cheaper),          // small
  inOrder(costlier, higher('mean'), higher('sum')),   // long name
  inOrder(cheaper, higher('mean'), higher('sum')),    // short name
  inOrder(nameAscending),                             // name ascending
  inOrder(nameDescending),                            // name descending
  inOrder(higher('sum'), smaller, cheaper),           // score, small
  inOrder(larger, cheaper, higher('mean')),           // large, short name
  inOrder(cheaper, larger, higher('mean')),           // short name, large
];
const hashOrder = salt => pool => {
  const hashes = new Map(pool.map(candidate => [candidate, createHash('sha256').update(`sha256:${salt}\n${candidate.signature}`).digest('hex')]));
  return (a, b) => byBytes(hashes.get(a), hashes.get(b)) || byBytes(a.signature, b.signature);
};
const ORDERS = [...NAMED_ORDERS.map(order => () => order), ...Array.from({ length: HASH_ORDERS }, (_, salt) => hashOrder(salt))];

/** The pool taken in `order`, each candidate cut to the members no earlier one holds; one left with fewer than two, or with the whole page, is skipped. */
function occupy(ordered, pageSize) {
  const taken = new Set(), groups = [];
  for (const { name, members, q } of ordered) {
    const kept = members.map((_, i) => i).filter(i => !taken.has(members[i]));
    if (kept.length < 2 || kept.length === pageSize) continue;
    groups.push({ name, members: kept.map(i => members[i]), q: kept.map(i => q[i]) });
    for (const i of kept) taken.add(members[i]);
  }
  return groups;
}

const pairsOf = groups => new Set(groups.flatMap(({ members }) => members.flatMap((a, i) => members.slice(i + 1).map(b => `${a},${b}`))));

function nearDuplicate(a, b) {
  let both = 0;
  for (const pair of a) if (b.has(pair)) both++;
  return both * NEAR_DUPLICATE[1] >= (a.size + b.size - both) * NEAR_DUPLICATE[0];
}

/**
 * The cuts of a page from its candidates `[{ name, members, q }]`, at most `TOPIC_CUTS` and never padded: one cut for each order of
 * `ORDERS` that yields a cut not already held in near duplicate, one the same as a held cut being the nearest of duplicates. The pool is
 * the candidates with two members or more, the same one once. The first order always yields a cut: with no group in it, the one empty
 * cut, every topic of the page standing alone.
 */
export function cutsOf(candidates, pageSize) {
  const pool = [...new Map(candidates.filter(({ members }) => members.length >= 2).map(priced).map(candidate => [candidate.signature, candidate])).values()];
  const cuts = [], pairSets = [];
  for (const order of ORDERS) {
    if (cuts.length >= TOPIC_CUTS) break;
    const groups = occupy([...pool].sort(order(pool)), pageSize);
    const pairs = pairsOf(groups);
    if (pairSets.some(other => nearDuplicate(pairs, other))) continue;
    pairSets.push(pairs);
    cuts.push(groups);
  }
  return cuts;
}

/**
 * The cuts of a page of topics, `[{ position, title }]` with `position` the storage position, as `cutsOf` gives them: each a list of
 * disjoint groups `{ name, members, q }`, two members or more and not the whole page; `[[]]` when there is nothing to group.
 */
export function groupTopics(topics) {
  if (topics.length < 2) return [[]];
  const analysed = analyse(topics);
  return cutsOf(candidatesFrom(analysed, lingoClusters(analysed.map(({ cut }) => documentOf(cut)))), analysed.length);
}
