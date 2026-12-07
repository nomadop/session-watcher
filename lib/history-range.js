// lib/history-range.js — the History Range grammar and its resolution over the Applicable Lineage.
//
// A History Range (`CONTEXT.md` History Range) names a span of the lineage: `S{k}` one member's own segment,
// `S{k}:{n}` one row of a log, or two such ends joined by `-`, where `S{k}:{a}-{b}` abbreviates a closed
// interval within one member. Each end is read for itself, a row address or a bare label, and the two ends of
// one range may differ. Resolution reads no Source: `logs(sourceLocator)` hands it the log's row facts, one
// `Array<{ row: number, time: number|null }>` ascending by row (or the Promise of it), the rows that hold a row
// entity with their times in epoch-ms. A row with no time (`null`, `undefined` or no field) takes the time of
// the nearest row before it. A callback that cannot read its log throws, and `resolveHistoryRange` lets that
// error through unchanged.

import { admitsTurn } from './turn.js';

// One end is `S{k}` or `S{k}:{n}`; a range is one end, two ends, or the abbreviation `S{k}:{a}-{b}`. The two
// hosts validate their `range` parameter against this.
const END = String.raw`S\d+(?::\d+)?`;
export const HISTORY_RANGE_PATTERN = new RegExp(String.raw`^(?:${END}(?:-${END})?|S\d+:\d+-\d+)$`);

// What the `range` parameter of every history tool says of itself, the one text the three tools and both hosts read.
export const HISTORY_RANGE_WORDS = '`S{k}` a whole session of the lineage, `S{k}:{n}` one log row, `S{k}:{a}-{b}` rows a through b; '
  + 'the two ends may sit in different sessions, as in `S2:880-S6:4063` or `S2-S6`. Every address a history tool prints can be '
  + 'passed here as it is. Omit it to cover the whole lineage.';

const END_RE = /^S(\d+)(?::(\d+))?$/;
const ROW_RE = /^\d+$/;

const parseEnd = (text) => {
  const [, label, row] = END_RE.exec(text);
  return { label: `S${Number(label)}`, row: row === undefined ? null : Number(row) };
};

/**
 * Parse a History Range, or null for every other shape. Each end keeps its own meaning: `row` is null for a bare
 * label. A one-end range has two equal ends, and the abbreviation `S{k}:{a}-{b}` is the full form
 * `S{k}:{a}-S{k}:{b}`. The parser accepts no lineage: a label is checked where the range is resolved.
 *
 * @param {*} text
 * @returns {{ from: { label: string, row: number|null }, to: { label: string, row: number|null } }|null}
 */
export function parseHistoryRange(text) {
  if (typeof text !== 'string' || !HISTORY_RANGE_PATTERN.test(text)) return null;
  const [head, tail] = text.split('-');
  const from = parseEnd(head);
  if (tail === undefined) return { from, to: { ...from } };
  return { from, to: ROW_RE.test(tail) ? { label: from.label, row: Number(tail) } : parseEnd(tail) };
}

export const formatAddress = (label, row) => `${label}:${row}`;

// A block's header is always the interval form, a one-row block included.
export const formatBlockRange = (label, a, b) => `${label}:${a}-${b}`;

/**
 * Write a range, parsed or resolved, in the shortest shape `parseHistoryRange` reads back to the same ends.
 *
 * @param {{ from: { label: string, row: number|null }, to: { label: string, row: number|null } }} range
 * @returns {string}
 */
export function formatResolvedRange({ from, to }) {
  if (from.label === to.label && from.row === null && to.row === null) return from.label;
  if (from.label === to.label && from.row !== null && to.row !== null) {
    return from.row === to.row ? formatAddress(from.label, from.row) : formatBlockRange(from.label, from.row, to.row);
  }
  const end = ({ label, row }) => (row === null ? label : formatAddress(label, row));
  return `${end(from)}-${end(to)}`;
}

const addressError = (code, facts) => Object.assign(new Error(code), { code, ...facts });

// The member that holds a row entity is the oldest one whose window admits its time (`admitsTurn`).
const holderAt = (members, time) => members.find((member) => admitsTurn(member, time));

/**
 * The member that holds each row fact of a log: the holder of its time, a fact with none taking the time of the one before.
 *
 * @param {Array<object>} members - the lineage's entries that name this log, `labelHistorySources`' result, oldest first
 * @param {Array<{ row: number, time: number|null }>} facts
 * @returns {Array<object|undefined>} aligned with `facts`; undefined where no member admits the time
 */
export function holdersOf(members, facts) {
  let time = null;
  return facts.map((fact) => {
    if (fact.time != null) time = fact.time;
    return holderAt(members, time);
  });
}

/**
 * The member that holds a row: the holder of the nearest row fact at or before it, so a row with no entity follows the
 * entity before it. Undefined for a row before the log's first entity and where no member admits the entity's time.
 *
 * @param {Array<object|undefined>} holders - `holdersOf` the same `facts`
 * @param {Array<{ row: number, time: number|null }>} facts
 * @param {number} row
 * @returns {object|undefined}
 */
export function holderOfRow(holders, facts, row) {
  let low = 0;
  let high = facts.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (facts[middle].row <= row) low = middle + 1;
    else high = middle;
  }
  return low === 0 ? undefined : holders[low - 1];
}

/**
 * The holders of rows given ascending, one walk of the facts for all of them; each is what `holderOfRow` answers for its row.
 *
 * @param {Array<object|undefined>} holders - `holdersOf` the same `facts`
 * @param {Array<{ row: number, time: number|null }>} facts
 * @param {number[]} rows - ascending
 * @returns {Array<object|undefined>} aligned with `rows`
 */
export function holdersOfRows(holders, facts, rows) {
  let at = -1;
  return rows.map((row) => {
    while (at + 1 < facts.length && facts[at + 1].row <= row) at++;
    return at < 0 ? undefined : holders[at];
  });
}

// A row without an entity belongs to the nearest entity before it, so a member's span runs from its first held
// entity to the row before the next entity after its last held one, or to that entity itself where none follows.
function spanOf(entry, holders, facts) {
  const mine = holders.flatMap((holder, i) => (holder === entry ? [i] : []));
  if (!mine.length) return null;
  const next = facts[mine.at(-1) + 1];
  return { from: facts[mine[0]].row, to: next ? next.row - 1 : facts[mine.at(-1)].row };
}

async function resolveEnd({ label, row }, entry, sources, logs) {
  if (row === null) return { label, index: entry.index, row: null };
  const members = sources.filter((source) => source.sourceLocator === entry.sourceLocator);
  const facts = await logs(entry.sourceLocator);
  const holders = holdersOf(members, facts);
  const last = holders.findLastIndex(Boolean);
  if (last >= 0 && row > facts[last].row) {
    return { label: holders[last].label, index: holders[last].index, row: facts[last].row };
  }
  const holder = holderOfRow(holders, facts, row);
  if (!holder) throw addressError('row_unplaced', { label, row, covers: spanOf(entry, holders, facts) });
  return { label: holder.label, index: holder.index, row };
}

/**
 * Resolve a parsed History Range over the lineage: each row end becomes the member that holds the row, and a
 * bare end stays the member's own label with `row` null. A row without an entity belongs to the nearest entity
 * before it, and one before the log's first entity to none. A row past the last row entity a member holds in that
 * log is that entity, so the end never reaches the rows after it. Both labels are checked before any row is
 * placed or any log read. Ends in the wrong order are not an error; they meet nothing.
 *
 * @param {{ from: { label: string, row: number|null }, to: { label: string, row: number|null } }} range - from `parseHistoryRange`
 * @param {Array<object>} sources - `labelHistorySources`' result
 * @param {(sourceLocator: *) => Promise<Array<{ row: number, time: number|null }>>|Array<{ row: number, time: number|null }>} logs
 * @returns {Promise<{ from: { label: string, index: number, row: number|null }, to: { label: string, index: number, row: number|null } }>}
 * @throws Rejects with `code: 'label_out_of_range'` (carrying `label` and `count`) for a label no member has, with
 *         `code: 'row_unplaced'` (carrying `label`, `row` and `covers`, the span `{ from, to }` the named member
 *         holds, null when it holds no row) for a row no member holds, and with whatever `logs` throws
 */
export async function resolveHistoryRange({ from, to }, sources, logs) {
  const entries = [from, to].map((end) => {
    const entry = sources.find((source) => source.label === end.label);
    if (!entry) throw addressError('label_out_of_range', { label: end.label, count: sources.length });
    return entry;
  });
  const resolvedFrom = await resolveEnd(from, entries[0], sources, logs);
  return { from: resolvedFrom, to: await resolveEnd(to, entries[1], sources, logs) };
}

export const isRowRange = ({ from, to }) => from.row !== null && to.row !== null;

// Positions order by member first and row second; a bare end reaches past every row of its member.
export const atMost = (a, b) => (a.index === b.index ? a.row <= b.row : a.index < b.index);
const larger = (a, b) => (atMost(a, b) ? b : a);
const smaller = (a, b) => (atMost(a, b) ? a : b);

/**
 * Whether a block of member `index` over rows `a` to `b` meets the range: the larger lower end does not pass the
 * smaller upper end, so a range whose ends are in the wrong order meets nothing.
 *
 * @param {{ from: object, to: object }} resolved
 * @param {number} index - the block's member, the `index` of its `labelHistorySources` entry
 * @param {number} a
 * @param {number} b
 * @returns {boolean}
 */
export function rangeMeetsBlock({ from, to }, index, a, b) {
  const lower = larger({ index: from.index, row: from.row ?? -Infinity }, { index, row: a });
  const upper = smaller({ index: to.index, row: to.row ?? Infinity }, { index, row: b });
  return atMost(lower, upper);
}

export const rangeHoldsRow = (resolved, index, row) => rangeMeetsBlock(resolved, index, row, row);
