// lib/topic-directory.js — the layout of the topic directory: for the topics of a handoff's keyword table, the pages a reader opens
// folder by folder, each page the best one the cuts of the grouping allow. A pure view: the same topics, task and grouping give the
// same pages to the byte, and nothing is kept between two calls. The grouping is an interface (`group`, see `lib/topic-grouping.js`
// for the one that ships) and this module knows nothing of how it finds its groups.
//
// A page is a set of topics printed as rows: a topic by its title, a folder by its handle, the names from the root to it each followed
// by `/`. Every topic of a page is a row of its own (direct), a member of a folder a group of the cut names (folded), or a member
// of the rest folder `(others)`. Each cut of the grouping is solved exactly by a dynamic programme over the weight of the lines, and
// the best page of all the cuts is the one with the best keys in this order: the most primary (the direct topics, each one, and the
// members of the folded groups, each by its `q`), the most of the task's fragments in the direct titles, the newest direct topics,
// and the smallest canonical code (read from the oldest topic on: direct, then a folder by its name, then the rest folder). Every
// comparison is of integers; the rationals are held over one common denominator.
import { DEFAULT_CTP, TOPIC_PAGE_TOKENS, TOPIC_ROOT_TOKENS } from './constants.js';
import { OTHERS_FOLDER, folderLine, topicLine } from './history-render.js';
import { estimateTextTokens, lineWeight, weightTokens } from './turn-history-budget.js';

// ── The fragments of a text ──────────────────────────────────────────────────

const ASCII_STRING = /[A-Za-z0-9_]+(?:[.-][A-Za-z0-9_]+)*/g;
const HAN_RUN = /\p{Script=Han}+/gu;

/**
 * The fragments of a text: its ASCII strings that hold a letter or an underscore, in the case they are written, and each pair of
 * adjacent characters of a run of Han characters.
 * @returns {Set<string>}
 */
export function fragmentsOf(text) {
  const fragments = new Set();
  for (const [string] of text.matchAll(ASCII_STRING)) if (/[A-Za-z_]/.test(string)) fragments.add(string);
  for (const [run] of text.matchAll(HAN_RUN)) {
    const characters = [...run];
    for (let i = 0; i + 1 < characters.length; i++) fragments.add(characters[i] + characters[i + 1]);
  }
  return fragments;
}

/**
 * R of a title against the fragments of the task: the fragments they share over those of the task, as `[shared, task's]`. Both sides are
 * cut by `fragmentsOf` and matched whole, never as substrings. A task with no fragment gives `[0, 1]`.
 */
export function relevanceOf(wanted, title) {
  if (wanted.size === 0) return [0, 1];
  let shared = 0;
  for (const fragment of fragmentsOf(title)) if (wanted.has(fragment)) shared++;
  return [shared, wanted.size];
}

// ── The cost of a page ───────────────────────────────────────────────────────

/** The token estimate of a page of printed lines, summed line by line; it is `estimateTextTokens` of the lines joined by newlines. */
export const pageCost = lines => weightTokens(lines.reduce((weight, line) => weight + lineWeight(line), 0));

/** `tokens`, what a page's line weights came to, must be the estimate of its text: a disagreement is a fault of the pricing, not of the page. */
function assertPriced(tokens, lines) {
  if (tokens !== estimateTextTokens(lines.join('\n'), DEFAULT_CTP)) throw new Error('the lines of the page and its text are priced differently');
}

// ── The keys ─────────────────────────────────────────────────────────────────

const REST = 1;     // a topic of the page stands in the rest folder, whose line is then charged
const STANDING = 2; // a row other than the rest folder is on the page, which the rest folder may not be alone
const NAMED = 4;    // a group of the name the groups being passed now share is already a folder, which no other of them may be

const sign = (a, b) => (a > b) - (a < b);
const bytes = (a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b));
const nameOrder = (a, b) => Buffer.byteLength(a) - Buffer.byteLength(b) || bytes(a, b);
const gcd = (a, b) => { while (b) [a, b] = [b, a % b]; return a; };
const lcm = (a, b) => a / gcd(a, b) * b;

/** Positive when `a` is the better partial or whole page: the primary key, the shared fragments, the newer direct topics, the smaller code. */
const preferred = (a, b) => sign(a.primary, b.primary) || sign(a.shared, b.shared) || sign(a.seen, b.seen) || sign(b.code, a.code);

// ── One page ─────────────────────────────────────────────────────────────────

/**
 * What the groups of one cut mean on this page: the folders that can be, in the order of their names so that groups of one name are
 * adjacent. A group of fewer than two topics, or of the whole page, is no folder, and its topics stand alone. A member the page does
 * not hold, or two groups holding one, is a fault of the grouping.
 */
function cutOf(cut, indexOf, size) {
  const taken = new Set(), groups = [];
  for (const { name, members, q } of cut) {
    const held = members.map((position, k) => {
      const index = indexOf.get(position);
      if (index === undefined || taken.has(index)) throw new Error(`the grouping gave a group "${name}" a topic the page does not hold, or one that another group holds`);
      taken.add(index);
      return { index, q: q[k].map(BigInt) };
    });
    if (held.length >= 2 && held.length < size) groups.push({ name, held });
  }
  return groups.sort((a, b) => nameOrder(a.name, b.name));
}

/**
 * The best state of one cut: every topic direct, in a folder or in the rest folder, the weights of the lines added up. A state is
 * kept per weight and flags, the best of the four keys; since each key adds up over the topics, the best prefix of a state is the
 * prefix of the best whole. With a `capacity` only the states whose lines fit it are kept; in `rescue`, which looks for the page
 * of fewest tokens whatever it fits, all are, and the best state is the one of fewest tokens, then of the best keys.
 */
function labelCut(model, groups, free, capacity, rescue) {
  const { weight, shared, bit, place, oDigit, restWeight, qd } = model;
  const fits = w => weightTokens(w) <= capacity;
  const offer = (front, state) => {
    if (!rescue && !fits(state.w)) return;
    const key = state.w * 8 + state.flags, held = front.get(key);
    if (!held || preferred(state, held) > 0) front.set(key, state);
  };
  const standOrRest = (front, i) => {
    const out = new Map();
    for (const x of front.values()) {
      offer(out, { w: x.w + weight[i], flags: x.flags | STANDING, primary: x.primary + qd, shared: x.shared + shared[i], seen: x.seen | bit[i], code: x.code });
      offer(out, { ...x, w: x.w + (x.flags & REST ? 0 : restWeight), flags: x.flags | REST, code: x.code + oDigit * place[i] });
    }
    return out;
  };
  let front = new Map();
  offer(front, { w: 0, flags: 0, primary: 0n, shared: 0, seen: 0n, code: 0n });
  for (const i of free) front = standOrRest(front, i);
  groups.forEach((g, j) => {
    const opened = g.held.reduce((all, { index }) => standOrRest(all, index), front), out = new Map(opened);
    for (const x of front.values()) {
      if (x.flags & NAMED) continue;
      offer(out, { w: x.w + g.weight, flags: x.flags | STANDING | NAMED, primary: x.primary + g.primary, shared: x.shared, seen: x.seen, code: x.code + g.code });
    }
    if (groups[j + 1]?.name === g.name) { front = out; return; }
    front = new Map();
    for (const x of out.values()) offer(front, x.flags & NAMED ? { ...x, flags: x.flags & ~NAMED } : x);
  });
  let best = null;
  for (const x of front.values()) {
    if ((x.flags & (REST | STANDING)) === REST) continue; // the rest folder may not take the whole page
    if (!best || outranks(x, best, rescue)) best = x;
  }
  return best;
}

/** Whether `a` beats `b`: on the keys, or, in `rescue`, on tokens first. */
const outranks = (a, b, rescue) => (rescue && weightTokens(a.w) !== weightTokens(b.w) ? weightTokens(a.w) < weightTokens(b.w) : preferred(a, b) > 0);

const topicRow = ({ position, title }) => ({ kind: 'topic', position, line: title });

/**
 * The rows of one page: the page's topics, as `[{ position, title }]` in any order, laid out at `capacity` tokens under the folders of
 * `path` (the names from the root to the page). When every title stands on its own within the capacity the page is those titles and the
 * grouping is not asked; otherwise it is asked once and the best page of its cuts is taken, or, where none fits, the page of the
 * fewest tokens, which may exceed the capacity.
 * @param {object} page
 * @param {{ position: number, title: string }[]} page.topics
 * @param {(topics: { position: number, title: string }[]) => { name: string, members: number[], q: [number, number][] }[][]} page.group
 *   the grouping, given the page's topics as printed in the order of their positions
 * @param {number} page.capacity
 * @param {string[]} page.path
 * @param {string | null} [page.nextTask]
 * @returns {({ kind: 'topic', position: number, line: string } | { kind: 'folder', name: string, line: string, members: number[] })[]}
 *   in the order of the oldest member of each row, the rest folder last; a folder's line is its handle and its members are positions.
 */
export function selectPage({ topics, group, capacity, path, nextTask }) {
  const page = [...topics].sort((a, b) => a.position - b.position).map(({ position, title }) => ({ position, title: topicLine(title) }));
  const titles = page.map(({ title }) => title), standing = pageCost(titles);
  if (standing <= capacity) { assertPriced(standing, titles); return page.map(topicRow); }

  const size = page.length, indexOf = new Map(page.map(({ position }, i) => [position, i]));
  const wanted = fragmentsOf(nextTask ?? '');
  const cuts = group(page.map(({ position, title }) => ({ position, title }))).map(cut => cutOf(cut, indexOf, size));
  let qd = 1n;
  for (const cut of cuts) for (const { held } of cut) for (const { q } of held) qd = lcm(qd, q[1]);
  const names = [...new Set(cuts.flatMap(cut => cut.map(({ name }) => name)))].sort(nameOrder);
  const digits = new Map(names.map((name, i) => [name, BigInt(i + 1)]));
  const radix = BigInt(names.length + 2);
  const place = page.map((_, i) => radix ** BigInt(size - 1 - i));
  const model = {
    weight: page.map(({ title }) => lineWeight(title)),
    shared: page.map(({ title }) => relevanceOf(wanted, title)[0]),
    bit: page.map((_, i) => 1n << BigInt(i)),
    place, oDigit: radix - 1n, qd,
    restWeight: lineWeight(folderLine([...path, OTHERS_FOLDER])),
  };
  const solved = cuts.map(groups => {
    const inFolder = new Set(groups.flatMap(({ held }) => held.map(({ index }) => index)));
    for (const g of groups) {
      g.weight = lineWeight(folderLine([...path, g.name]));
      g.primary = g.held.reduce((sum, { q }) => sum + q[0] * (qd / q[1]), 0n);
      g.code = g.held.reduce((sum, { index }) => sum + place[index] * digits.get(g.name), 0n);
    }
    return { groups, free: page.map((_, i) => i).filter(i => !inFolder.has(i)) };
  });

  let best = null;
  for (const rescue of [false, true]) {
    for (const { groups, free } of solved) {
      const found = labelCut(model, groups, free, capacity, rescue);
      if (found && (!best || outranks(found, best, rescue))) best = found;
    }
    if (best) break;
  }

  const rows = [], folders = new Map(), rest = [];
  page.forEach(({ position, title }, i) => {
    const digit = best.code / place[i] % radix;
    if (digit === 0n) rows.push(topicRow({ position, title }));
    else if (digit === model.oDigit) rest.push(position);
    else {
      const name = names[Number(digit) - 1];
      if (!folders.has(name)) { folders.set(name, { kind: 'folder', name, line: folderLine([...path, name]), members: [] }); rows.push(folders.get(name)); }
      folders.get(name).members.push(position);
    }
  });
  if (rest.length) rows.push({ kind: 'folder', name: OTHERS_FOLDER, line: folderLine([...path, OTHERS_FOLDER]), members: rest });

  // The weights the programme added up are the page's estimate, line for line.
  assertPriced(weightTokens(best.w), rows.map(({ line }) => line));
  return rows;
}

// ── The tree ─────────────────────────────────────────────────────────────────

const rowsOf = ({ nextTask, group, rootTokens = TOPIC_ROOT_TOKENS, pageTokens = TOPIC_PAGE_TOKENS }, subset, path) =>
  selectPage({ topics: subset, group, capacity: path.length ? pageTokens : rootTokens, path, nextTask });

/**
 * The root page of a directory: `{ topics: [{ position, title }], nextTask, group }`, the topics with their storage positions and
 * stored titles, the task of the handoff (or null), the grouping; `rootTokens` and `pageTokens` override the capacities.
 */
export function rootPage(directory) {
  return rowsOf(directory, directory.topics, []);
}

/**
 * The page a handle opens, found by laying out each page from the root along the names of the handle; null where a name is no folder of
 * the page it is looked for on. The trailing `/` may be left out. Nothing is kept: every call lays the pages out again.
 */
export function folderPage(directory, handle) {
  let rows = rootPage(directory), topics = directory.topics;
  const path = [];
  for (const name of (handle.endsWith('/') ? handle.slice(0, -1) : handle).split('/')) {
    const folder = rows.find(row => row.name === name);
    if (!folder) return null;
    const members = new Set(folder.members);
    topics = topics.filter(({ position }) => members.has(position));
    path.push(name);
    rows = rowsOf(directory, topics, path);
  }
  return rows;
}
