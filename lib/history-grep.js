// lib/history-grep.js — Exact Transcript Search (`CONTEXT.md`): the read of the log behind `history_grep`, the row-level hit
// engine under it, and the one place a literal is folded, told from another and checked. A row is the entities that share a
// source ordinal (`enumerateDialogueEntities`: a body, its calls, a result), and it hits once, however many of its entities
// hold a literal; `grepHistory` files each hit under the block that covers it and has `renderHistory` write them.
import {
  DEFAULT_CTP, HISTORY_GREP_NEIGHBOR_BLOCKS, HISTORY_GREP_ROWS, NOTE_PREVIEW_TOKENS,
} from './constants.js';
import { serializeResult, stableStringify } from './dialogue-tool.js';
import { createBlockReader } from './history-blocks.js';
import {
  atMost, formatResolvedRange, holderOfRow, holdersOf, holdersOfRows, parseHistoryRange, rangeHoldsRow, rangeMeetsBlock, resolveHistoryRange,
} from './history-range.js';
import {
  CUT_LINE, isWithinRowCap, noHitLine, notReadLine, outsideLine, renderHistory, unmatchedLiteralsLine,
} from './history-render.js';
import { HISTORY_QUERY_LITERALS, truncateToTokens, truncationMarker } from './turn-history-budget.js';

// ASCII case folding, one code unit at a time, A–Z only. `String.prototype.toLowerCase()` is banned
// here: 'İ'.toLowerCase() grows from one code unit to two, which shifts every later hit offset and
// silently mis-slices the excerpt. This mapping keeps length invariant, so an offset found in the
// folded text projects straight back onto the source text.
export function foldAscii(s) {
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    out += (c >= 65 && c <= 90) ? String.fromCharCode(c + 32) : s[i];
  }
  return out;
}

/**
 * The literals with those that fold to an earlier one dropped, the first spelling kept and the order unchanged. The tools
 * that take a literal array share this one definition of "the same literal".
 *
 * @param {string[]} literals
 * @returns {string[]}
 */
export function distinctLiterals(literals) {
  const seen = new Set();
  return literals.filter((literal) => {
    const key = foldAscii(literal);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

const BODY_KIND = { human: 'U', harness: 'H', assistant: 'A' };

// The texts of one entity in the order they are looked at: a call is its name, then its input as stable JSON; a body and
// a result are one text each, a result as `serializeResult` writes it. A text an entity does not have is left out.
function textsOf(entity) {
  if (entity.kind === 'body') return [entity.message.text];
  if (entity.kind === 'call') {
    const texts = [];
    if (typeof entity.tool.name === 'string') texts.push(entity.tool.name);
    if (entity.tool.input != null) texts.push(stableStringify(entity.tool.input));
    return texts;
  }
  const { resultStr } = serializeResult(entity.tool.result);
  return resultStr === null ? [] : [resultStr];
}

const kindOf = entity => (entity.kind === 'body' ? BODY_KIND[entity.role] : entity.kind === 'call' ? 'C' : 'R');

/**
 * The rows that hold any literal, ascending by row. A row's hit is the first of its entities in the order given (a body,
 * then the calls, then the results) with a literal in one of its texts; inside that text the match nearest the start, the
 * literal listed first where two start together. `at` and `length` are UTF-16 offsets of the matched slice of the original
 * `text`. `literals` is every literal any entity of the row holds, in the array's order, so a caller can count the distinct
 * ones a block holds.
 *
 * A literal is an ASCII-case-folded substring (`foldAscii`), not empty. `at` and `length` fall on whole characters where the
 * literal is a well-formed string, because such a literal matched by UTF-16 `indexOf` starts and ends on one; `queryLiteralsOf`
 * does not check well-formedness. A hit of kind `C` whose call has a paired result carries its
 * row as `result`, `grepHistory` keeping it only where a member of the lineage holds that row.
 *
 * @param {object[]} entities - `enumerateDialogueEntities`, ascending by `sourceOrdinal`
 * @param {string[]} literals
 * @returns {{ ordinal: number, kind: 'U'|'H'|'A'|'C'|'R', text: string, at: number, length: number, literals: string[], result?: number }[]}
 */
export function rowHitsOf(entities, literals) {
  const wanted = distinctLiterals(literals);
  const needles = wanted.map(foldAscii);
  const rows = new Map();
  for (const entity of entities) {
    let row = rows.get(entity.sourceOrdinal);
    if (row === undefined) {
      row = { hit: null, held: new Set() };
      rows.set(entity.sourceOrdinal, row);
    }
    for (const text of textsOf(entity)) {
      const folded = foldAscii(text);
      let best = -1;
      let bestAt = -1;
      needles.forEach((needle, index) => {
        const at = folded.indexOf(needle);
        if (at < 0) return;
        row.held.add(index);
        if (best < 0 || at < bestAt) { best = index; bestAt = at; }
      });
      if (row.hit === null && best >= 0) {
        row.hit = { ordinal: entity.sourceOrdinal, kind: kindOf(entity), text, at: bestAt, length: needles[best].length };
        // The call's own paired result (`pairFor` in `lib/dialogue-fold.js`), whichever row of the message the other calls' results are on.
        if (entity.kind === 'call' && entity.tool.resultSourceOrdinal != null) row.hit.result = entity.tool.resultSourceOrdinal;
      }
    }
  }
  const hits = [];
  for (const { hit, held } of rows.values()) {
    if (hit !== null) hits.push({ ...hit, literals: wanted.filter((_, index) => held.has(index)) });
  }
  return hits;
}

export const HISTORY_GREP_WORDS = Object.freeze({
  tool: 'Find literal text in the log behind the loaded handoff, as grep -F -i -n would.',
  q: 'Literals to find; a row holding any of them is a hit. Give several short fragments you are sure of rather than one long phrase.',
});

/**
 * The literals of a query as the tools read them, or null where the query is not one: an array of 1 to
 * `HISTORY_QUERY_LITERALS` strings once literals that fold to one are one (`distinctLiterals`), none blank, each short enough
 * to print whole on one row (`isWithinRowCap`). The one check of `q` for `history_grep` and `history_locate`, in both hosts.
 *
 * @param {*} q
 * @returns {string[]|null}
 */
export function queryLiteralsOf(q) {
  if (!Array.isArray(q) || q.length === 0) return null;
  if (q.some(literal => typeof literal !== 'string' || literal.trim() === '' || !isWithinRowCap(literal))) return null;
  const distinct = distinctLiterals(q);
  return distinct.length > HISTORY_QUERY_LITERALS ? null : distinct;
}

/**
 * A note as a search shows it: cut to `NOTE_PREVIEW_TOKENS`, the cut carrying the counted truncation marker; a shorter note
 * as it is. A hit's block is there to be recognized, so its note is not read whole.
 *
 * @param {string} note
 * @returns {string}
 */
export function notePreview(note) {
  const cut = truncateToTokens(note, NOTE_PREVIEW_TOKENS, DEFAULT_CTP);
  return cut === note ? note : `${cut}${truncationMarker(note.length)}`;
}

const sentinel = (code, facts) => Object.assign(new Error(code), { code, ...facts });

// A user row of a block as the renderer takes it, the stored words and the length they had where the store cut them.
const userRowOf = ({ row, text, cutFrom }) => ({ row, kind: 'U', text, ...(cutFrom === undefined ? {} : { cutFrom }) });

/**
 * The text of a search of the log: the rows of the lineage, or of `range`, that hold any of `literals`, each under the block that
 * covers it, as `renderHistory` writes them.
 *
 * `range` is a History Range as text, null for the whole lineage; its rows are taken strictly, a row going to the member that holds
 * it (`holdersOf`), and a Source that a read of the search found unreadable is skipped and the members the search asked about, which
 * name it, are named on the closing `not read:` line (`unreadMembers`). A hit goes under the block that covers its row, listed
 * with the member that admits the block's record and addressed by it like every row of the block, whichever member holds the row by
 * its time; a hit no block covers is addressed by the member that holds its row. One distinct literal reads
 * the members newest first and stops once a hit beyond `HISTORY_GREP_ROWS` proves a cut, so no older Source is opened for it. Several
 * read every member of the range, take the blocks (and each row of no block, alone) with the most distinct literals first, the
 * newer first among equals, and list their rows newest first until `HISTORY_GREP_ROWS` are in, a block being cut where they run
 * out; the literals with no hit in the range are named. A search of a range that holds no hit looks again in the rows of the
 * blocks that cover the range and of `HISTORY_GREP_NEIGHBOR_BLOCKS` blocks either side of them, whichever member holds a row, and
 * lists what it finds after `outside <range>:`.
 * The literals are non-blank, short enough to print whole and strings (`queryLiteralsOf`).
 *
 * @param {{ store: object, lineage: object[], literals: string[], range?: string|null, dialogueSource: object,
 *   dialogueProjection: object, reader?: object }} args
 * @returns {Promise<string>}
 * @throws Rejects with what `resolveHistoryRange` rejects with (`label_out_of_range`, `row_unplaced`), with `source_unreadable`
 *         (carrying the member's `label`) where a row address names a log that cannot be read, and with `invalid_range` where
 *         `range` is no History Range
 */
export async function grepHistory({
  store, lineage, literals, range = null, dialogueSource, dialogueProjection,
  reader = createBlockReader({ store, lineage, dialogueSource, dialogueProjection }),
}) {
  const { members } = reader;
  const wanted = distinctLiterals(literals);
  const parsed = range === null ? null : parseHistoryRange(range);
  if (range !== null && parsed === null) throw sentinel('invalid_range');
  const logs = locator => reader.logFacts(members.findIndex(member => member.sourceLocator === locator));
  const resolved = parsed === null ? null : await resolveHistoryRange(parsed, members, logs);
  const whole = { from: { index: 0, row: null }, to: { index: members.length - 1, row: null } };
  const first = resolved ?? whole;

  // The hits of the Source member `index` names, each with the member that holds its row, found once for all members that name it;
  // null where it cannot be read. The reader is asked about every member that is scanned, so `not read:` names those and no other.
  const scans = new Map();
  const scanOf = async (index) => {
    const { sourceLocator } = members[index];
    try {
      const [entities, facts] = await Promise.all([reader.entitiesOf(index), reader.logFacts(index)]);
      if (!scans.has(sourceLocator)) {
        const holders = holdersOf(members.filter(member => member.sourceLocator === sourceLocator), facts);
        const hits = rowHitsOf(entities, wanted);
        const held = holdersOfRows(holders, facts, hits.map(hit => hit.ordinal));
        // A call names its result only where a member holds the result row: an address no member holds would resolve to the last row a member holds, and read back as the call.
        scans.set(sourceLocator, hits.flatMap(({ result, ...hit }, i) => (held[i]
          ? [{ ...hit, ...result !== undefined && holderOfRow(holders, facts, result) ? { result } : {}, index: held[i].index }]
          : [])));
      }
      return scans.get(sourceLocator);
    } catch (error) {
      if (error?.code === 'source_unreadable') return null;
      throw error;
    }
  };
  // The hits member `index` holds that `keep` takes, ascending by row; none where its Source cannot be read.
  async function hitsOf(index, keep) {
    const scan = await scanOf(index);
    return scan === null ? [] : scan.filter(hit => hit.index === index && keep(hit));
  }
  const placed = async hit => ({ hit, block: await reader.blockCovering(hit.index, hit.ordinal) });

  // What a search lists, over the members `indexes` (ascending) and the hits `keep` takes: the hits taken (each with the block that
  // covers it), whether more were left, and the literals that no row taken holds.
  async function select({ indexes, keep }) {
    if (wanted.length === 1) {
      const found = [];
      for (const index of [...indexes].reverse()) {
        if (found.length > HISTORY_GREP_ROWS) break;
        for (const hit of (await hitsOf(index, keep)).reverse().slice(0, HISTORY_GREP_ROWS + 1 - found.length)) found.push(hit);
      }
      return { taken: await Promise.all(found.slice(0, HISTORY_GREP_ROWS).map(placed)), cut: found.length > HISTORY_GREP_ROWS, missing: [] };
    }
    const everything = [];
    for (const index of indexes) {
      for (const each of await Promise.all((await hitsOf(index, keep)).map(placed))) everything.push(each);
    }
    const holding = new Set(everything.flatMap(({ hit }) => hit.literals));
    const units = [];
    const ofBlock = new Map();
    for (const each of everything) {
      if (each.block === null) {
        units.push({ index: each.hit.index, at: each.hit.ordinal, hits: [each] });
      } else {
        if (!ofBlock.has(each.block)) {
          ofBlock.set(each.block, { index: each.block.index, at: each.block.key, hits: [] });
          units.push(ofBlock.get(each.block));
        }
        ofBlock.get(each.block).hits.push(each);
      }
    }
    for (const unit of units) unit.score = new Set(unit.hits.flatMap(({ hit }) => hit.literals)).size;
    units.sort((a, b) => b.score - a.score || b.index - a.index || b.at - a.at);
    const taken = units.flatMap(unit => [...unit.hits].reverse()).slice(0, HISTORY_GREP_ROWS);
    return { taken, cut: everything.length > HISTORY_GREP_ROWS, missing: wanted.filter(literal => !holding.has(literal)) };
  }

  // The members and items of a selection, oldest first: a block with its user rows and the hit rows it holds, a hit of no
  // block as a row of its own. A hit in a user's own words is the stored user row at its address and prints once, as the hit.
  function itemsOf(taken) {
    const entries = [];
    const ofBlock = new Map();
    for (const { hit, block } of taken) {
      const row = { row: hit.ordinal, kind: hit.kind, text: hit.text, focus: { at: hit.at, length: hit.length }, ...hit.result === undefined ? {} : { result: hit.result } };
      if (block === null) {
        entries.push({ index: hit.index, at: hit.ordinal, item: { row } });
        continue;
      }
      if (!ofBlock.has(block)) {
        ofBlock.set(block, { index: block.index, at: block.key, rows: [] });
        entries.push(ofBlock.get(block));
      }
      ofBlock.get(block).rows.push(row);
    }
    for (const [block, entry] of ofBlock) {
      const spoken = new Set(entry.rows.filter(({ kind }) => kind === 'U').map(({ row }) => row));
      entry.item = {
        block: {
          start: block.key, end: block.end, unavailable: false, note: notePreview(block.note),
          rows: [...block.rows.filter(({ row }) => !spoken.has(row)).map(userRowOf), ...entry.rows],
          ...(block.opening ? { opening: block.opening } : {}),
        },
      };
    }
    entries.sort((a, b) => a.index - b.index || a.at - b.at);
    const grouped = [];
    for (const { index, item } of entries) {
      if (grouped.at(-1)?.index !== index) grouped.push({ index, label: members[index].label, sourceLabel: members[index].sourceLabel, items: [] });
      grouped.at(-1).items.push(item);
    }
    return grouped;
  }

  // The closing lines every answer ends with.
  const closing = () => {
    const unread = reader.unreadMembers();
    return unread.length === 0 ? [] : [notReadLine(unread.map(index => members[index].label))];
  };
  const listed = ({ cut, missing }) => [...(cut ? [CUT_LINE] : []), ...(missing.length > 0 ? [unmatchedLiteralsLine(missing)] : [])];

  // The search over the blocks that cover the range and the neighbours either side, or null where there is no block: the hits any
  // member holds in the rows of those blocks. The covering blocks are the blocks of the members the range spans that meet it,
  // each a block of the member that admits its record; where none does, the nearest block either side.
  async function widened() {
    const lower = { index: resolved.from.index, row: resolved.from.row ?? -Infinity };
    const upper = { index: resolved.to.index, row: resolved.to.row ?? Infinity };
    if (!atMost(lower, upper)) return null;
    const usable = async (block, step) => {
      let each = block;
      while (each?.unavailable) each = await reader.adjacent(each, step);
      return each;
    };
    const covering = [];
    for (let index = lower.index; index <= upper.index; index++) {
      for (const block of (await reader.blocksOf(index)).blocks) {
        if (!block.unavailable && rangeMeetsBlock(resolved, index, block.key, block.end)) covering.push(block);
      }
    }
    // The nearest block wholly before the range, or wholly after it, where none covers it.
    const nearest = async (step) => {
      for (let index = step < 0 ? lower.index : upper.index; index >= 0 && index < members.length; index += step) {
        const blocks = (await reader.blocksOf(index)).blocks.filter(block => !block.unavailable
          && (step < 0 ? atMost({ index, row: block.end }, { index: lower.index, row: lower.row - 1 }) || index < lower.index
            : atMost({ index: upper.index, row: upper.row + 1 }, { index, row: block.key }) || index > upper.index));
        if (blocks.length > 0) return step < 0 ? blocks.at(-1) : blocks[0];
      }
      return null;
    };
    // Up to `HISTORY_GREP_NEIGHBOR_BLOCKS` usable blocks from `start` onwards; nothing beyond them is opened.
    const run = async (start, step) => {
      const out = [];
      let each = await usable(start, step);
      while (each) {
        out.push(each);
        if (out.length >= HISTORY_GREP_NEIGHBOR_BLOCKS) break;
        each = await usable(await reader.adjacent(each, step), step);
      }
      return out;
    };
    const before = await run(covering.length > 0 ? await reader.adjacent(covering[0], -1) : await nearest(-1), -1);
    const after = await run(covering.length > 0 ? await reader.adjacent(covering.at(-1), 1) : await nearest(1), 1);
    const blocks = [...before.reverse(), ...covering, ...after];
    if (blocks.length === 0) return null;
    const rows = new Map();
    for (const { index, key, end } of blocks) {
      const { sourceLocator } = members[index];
      rows.set(sourceLocator, [...(rows.get(sourceLocator) ?? []), { key, end }]);
    }
    return {
      indexes: members.flatMap(member => (rows.has(member.sourceLocator) ? [member.index] : [])),
      keep: hit => rows.get(members[hit.index].sourceLocator)?.some(({ key, end }) => key <= hit.ordinal && hit.ordinal <= end) ?? false,
    };
  }

  const main = await select({
    indexes: members.slice(first.from.index, first.to.index + 1).map(member => member.index),
    keep: hit => rangeHoldsRow(first, hit.index, hit.ordinal),
  });
  if (main.taken.length > 0) return renderHistory({ members: itemsOf(main.taken), trailer: [...listed(main), ...closing()] });

  const lineageRange = formatResolvedRange({ from: { label: members[0].label, row: null }, to: { label: members.at(-1).label, row: null } });
  const missed = noHitLine(range ?? lineageRange);
  const wider = resolved === null ? null : await widened();
  const outside = wider === null ? null : await select(wider);
  if (outside === null || outside.taken.length === 0) return renderHistory({ members: [], trailer: [missed, ...closing()] });
  return `${[missed, outsideLine(range)].join('\n')}\n\n${renderHistory({ members: itemsOf(outside.taken), trailer: [...listed(outside), ...closing()] })}`;
}
