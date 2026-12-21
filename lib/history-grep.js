// lib/history-grep.js — Exact Transcript Search (`CONTEXT.md`): the read of the log and the notes behind `history_grep`, the
// scan under it that finds the hits and files each under its unit, and the one place a literal is folded, told from another
// and checked. A log row is the entities that share a source ordinal (`enumerateDialogueEntities`: a body, its calls, a
// result), and it hits once, however many of its entities hold a literal; a block's note hits once, however many literals it
// holds. `grepHistory` takes the hits the scan gives, files each under the block that covers it and has `renderHistory`
// write them.
import {
  DEFAULT_CTP, HISTORY_GREP_NEIGHBOR_BLOCKS, HISTORY_GREP_ROWS, HISTORY_GREP_TOKENS, NOTE_PREVIEW_TOKENS,
} from './constants.js';
import { serializeResult, stableStringify } from './dialogue-tool.js';
import { createBlockReader } from './history-blocks.js';
import {
  atMost, formatResolvedRange, parseHistoryRange, rangeHoldsRow, rangeMeetsBlock, resolveHistoryRange,
} from './history-range.js';
import { HISTORY_QUERY_MESSAGE, INVALID_RANGE_MESSAGE } from './turn-tool-recovery.js';
import {
  CUT_LINE, isWithinRowCap, noHitLine, notReadLine, outsideLine, renderHistory, unmatchedLiteralsLine,
} from './history-render.js';
import { HISTORY_QUERY_LITERALS, estimateTextTokens, truncateToTokens, truncationMarker } from './turn-history-budget.js';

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

// The needles one text holds: `held` their indexes ascending, `best` the one whose match starts nearest the start of the text (the
// one listed first where two start together, -1 where the text holds none) and `at` where that match starts.
function matchIn(text, needles) {
  const folded = foldAscii(text);
  const held = [];
  let best = -1;
  let bestAt = -1;
  needles.forEach((needle, index) => {
    const at = folded.indexOf(needle);
    if (at < 0) return;
    held.push(index);
    if (best < 0 || at < bestAt) { best = index; bestAt = at; }
  });
  return { held, best, at: bestAt };
}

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
      const { held, best, at } = matchIn(text, needles);
      for (const index of held) row.held.add(index);
      if (row.hit === null && best >= 0) {
        row.hit = { ordinal: entity.sourceOrdinal, kind: kindOf(entity), text, at, length: needles[best].length };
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
  tool: 'Find rows of the log and the notes behind the loaded handoff by literal text, as grep -F -i -n would.',
  q: 'Literals to find; a row holding any of them is a hit. Give several short fragments you are sure the log holds word for word rather than one long phrase.',
});

/**
 * The literals of a query as the tools read them, or null where the query is not one: a string, read as the one literal it is,
 * or an array of 1 to `HISTORY_QUERY_LITERALS` strings once literals that fold to one are one (`distinctLiterals`), none blank,
 * each short enough to print whole on one row (`isWithinRowCap`). The one check of `q` for `history_grep` and
 * `history_locate`, in both hosts.
 *
 * @param {*} q
 * @returns {string[]|null}
 */
export function queryLiteralsOf(q) {
  if (typeof q === 'string') return queryLiteralsOf([q]);
  if (!Array.isArray(q) || q.length === 0) return null;
  if (q.some(literal => typeof literal !== 'string' || literal.trim() === '' || !isWithinRowCap(literal))) return null;
  const distinct = distinctLiterals(q);
  return distinct.length > HISTORY_QUERY_LITERALS ? null : distinct;
}

/**
 * Checks that q contains usable literals and that a supplied range is a History Range.
 *
 * @param {{ q?: *, range?: string|null }} args
 * @throws {Error} the sentence of facts for the first argument that is unfit
 */
export function assertHistoryGrepArgs({ q, range }) {
  if (queryLiteralsOf(q) === null) throw new Error(HISTORY_QUERY_MESSAGE);
  if (range !== undefined && range !== null && parseHistoryRange(range) === null) throw new Error(INVALID_RANGE_MESSAGE);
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

// The note of a block as a hit, or null where it holds no literal: the whole note, the match nearest its start (as `rowHitsOf` takes it) and
// every literal the note holds.
function noteHitOf(note, wanted, needles) {
  const { held, best, at } = matchIn(note, needles);
  return best < 0 ? null : { text: note, at, length: needles[best].length, literals: held.map(index => wanted[index]) };
}

// Which hits a search takes: `{ range }` (a resolved History Range) takes a log row strictly by its row and a note when its
// block meets the range, `{ blocks }` (the blocks a search outside the range chose) takes the rows those blocks cover, whichever
// member holds them, and the notes of those blocks alone, by the identity of the block; none takes every hit.
function withinOf(scope, members) {
  if (scope?.range) {
    const { range } = scope;
    return (hit) => {
      if (hit.surface === 'log') return rangeHoldsRow(range, hit.index, hit.ordinal);
      const { block } = hit.unit;
      return block.unavailable ? rangeMeetsBlock(range, hit.index, -Infinity, Infinity) : rangeMeetsBlock(range, hit.index, block.key, block.end);
    };
  }
  if (scope?.blocks) {
    const chosen = new Set(scope.blocks);
    const rows = new Map();
    for (const { index, key, end } of scope.blocks) {
      const { sourceLocator } = members[index];
      rows.set(sourceLocator, [...(rows.get(sourceLocator) ?? []), { key, end }]);
    }
    return hit => (hit.surface === 'note'
      ? chosen.has(hit.unit.block)
      : rows.get(members[hit.index].sourceLocator)?.some(({ key, end }) => key <= hit.ordinal && hit.ordinal <= end) ?? false);
  }
  return () => true;
}

/**
 * The scan under every search of the log and the notes: the hits of `literals` in the rows and in the notes of the blocks of
 * a lineage, each filed under its unit. It owns what a hit is, the log rows of `rowHitsOf`, a block's note by the same fold and
 * substring rule, and the range a search is held to; scoring, early stop, exhaustion and the widening of a search stay with the
 * caller. `grepHistory` ranks and lists the hits; a count of the units a literal lands in, or the envelope of those units,
 * is the caller's to take from `hitsOf`.
 *
 * A member is scanned when `hitsOf` is asked about it, once however often it is asked, the reader reading each Source once, so
 * the members a caller never asks about are never read. All the log hits of a member, ascending by row (`rowHitsOf`), are filed under
 * their blocks in one call (`reader.blocksCovering`), so the work of a scan is in the hits and the blocks, whatever the caller takes
 * of them. The log rows of member `index` are the rows it holds (`reader.entitiesOf`):
 * none where its Source cannot be read, which the reader then names in `unreadMembers`. Its notes are the notes of the blocks it
 * admits (`reader.blocksOf`), read whether or not the Source can be.
 *
 * A hit is `{ surface, index, text, at, length, literals, unit }`, `at` and `length` the span of the matched text of `text`, the
 * match nearest its start and the literal listed first where two start together, and `literals` the distinct literals the row or
 * the note holds, in the order `literals` gives them (the ones a block holds are the union of its hits'). A log hit has
 * `surface: 'log'`, `index` the member that holds the row, its row `ordinal`, its `kind` (`U`, `H`, `A`, `C`, `R`) and, for a `C`,
 * the row of its `result`. A note hit has `surface: 'note'`, `index` the member that admits the block and `text` the whole note.
 * `unit` is where the hit counts: a block is one unit, whichever hits it holds, a log hit no block covers a unit of its own,
 * `{ index, at, block }` with `block` null and `at` the row, and for a block `index` its member, `at` its `key` (its place among its
 * member's blocks where its rows are unavailable) and `block` the block of the reader. One block is one unit object, the same for
 * every hit it holds, so a caller keys on it.
 *
 * `hitsOf(index, scope)` is the hits member `index` gives that `scope` takes, a new array ascending by place, a note at its
 * block's `key` and before a log row of that row; `scope` is none for every hit, `{ range }` where `range` is a resolved History Range
 * (`resolveHistoryRange`) or `{ blocks }` where `blocks` are blocks of the reader. It rejects as the reader does, bar
 * `source_unreadable`.
 *
 * @param {{ reader: object, literals: string[] }} args - `reader` is `createBlockReader`'s
 * @returns {{
 *   literals: string[],
 *   hitsOf: (index: number, scope?: { range: object }|{ blocks: object[] }|null) => Promise<object[]>,
 * }}
 */
export function createHistoryScan({ reader, literals }) {
  const { members } = reader;
  const wanted = distinctLiterals(literals);
  const needles = wanted.map(foldAscii);
  const blockUnits = new Map();
  const unitOf = (block, rank) => {
    if (!blockUnits.has(block)) blockUnits.set(block, { index: block.index, at: block.key ?? rank, block });
    return blockUnits.get(block);
  };

  async function scanMember(index) {
    let entities = [];
    try {
      entities = await reader.entitiesOf(index);
    } catch (error) {
      if (error?.code !== 'source_unreadable') throw error;
    }
    const rows = rowHitsOf(entities, wanted);
    const covering = await reader.blocksCovering(index, rows.map(({ ordinal }) => ordinal));
    const logHits = rows.map((hit, i) => ({
      ...hit, surface: 'log', index, unit: covering[i] === null ? { index, at: hit.ordinal, block: null } : unitOf(covering[i]),
    }));
    const noteHits = (await reader.blocksOf(index)).blocks.flatMap((block, rank) => {
      const found = noteHitOf(block.note, wanted, needles);
      return found === null ? [] : [{ ...found, surface: 'note', index, unit: unitOf(block, rank) }];
    });
    const hits = [];
    let next = 0;
    for (const hit of noteHits) {
      while (next < logHits.length && logHits[next].ordinal < hit.unit.at) hits.push(logHits[next++]);
      hits.push(hit);
    }
    while (next < logHits.length) hits.push(logHits[next++]);
    return hits;
  }

  const scans = new Map();
  return {
    literals: wanted,
    async hitsOf(index, scope = null) {
      if (!scans.has(index)) scans.set(index, scanMember(index));
      return (await scans.get(index)).filter(withinOf(scope, members));
    },
  };
}

const rowOf = hit => ({ row: hit.ordinal, kind: hit.kind, text: hit.text, focus: { at: hit.at, length: hit.length }, ...hit.result === undefined ? {} : { result: hit.result } });

/**
 * The items of a selection of hits, oldest first: a block with its user rows, the hit rows it holds and its note, a hit of no block as a row of its own. A hit in a user's own words is the
 * stored user row at its address and prints once, as the hit. A note is the window around its hit where the note was taken, else its preview. Each entry is `{ index, at, unit, item }`:
 * `unit` is the unit of the hits the item stands for (the block's, shared by every hit in it, or the one hit's own) and `index` and `at` are the member and the place that unit has, which the
 * entries are ordered by. `item` is as `renderHistory` takes it; `history_grep` shows it under the label of the member `index`, the registration of a topic freezes it.
 *
 * @param {object[]} taken - hits of `createHistoryScan`
 * @returns {Array<{ index: number, at: number, unit: object, item: object }>}
 */
export function itemsOf(taken) {
  const entries = [];
  const ofBlock = new Map();
  for (const hit of taken) {
    const { block } = hit.unit;
    if (block === null) {
      entries.push({ index: hit.index, at: hit.ordinal, unit: hit.unit, item: { row: rowOf(hit) } });
      continue;
    }
    if (!ofBlock.has(block)) {
      ofBlock.set(block, { index: block.index, at: hit.unit.at, unit: hit.unit, rows: [], note: null });
      entries.push(ofBlock.get(block));
    }
    if (hit.surface === 'note') ofBlock.get(block).note = hit;
    else ofBlock.get(block).rows.push(rowOf(hit));
  }
  for (const [block, entry] of ofBlock) {
    const spoken = new Set(entry.rows.filter(({ kind }) => kind === 'U').map(({ row }) => row));
    entry.item = {
      block: {
        start: block.key, end: block.end, unavailable: block.unavailable,
        note: entry.note === null ? notePreview(block.note) : block.note,
        ...(entry.note === null ? {} : { noteFocus: { at: entry.note.at, length: entry.note.length } }),
        rows: [...block.rows.filter(({ row }) => !spoken.has(row)).map(userRowOf), ...entry.rows],
        ...(block.opening ? { opening: block.opening } : {}),
      },
    };
  }
  entries.sort((a, b) => a.index - b.index || a.at - b.at);
  return entries.map(({ index, at, unit, item }) => ({ index, at, unit, item }));
}

/**
 * The text of a search of the log and the notes: the rows of the lineage, or of `range`, and the notes of its blocks, that hold
 * any of `literals`, each hit under the block that covers it, as `renderHistory` writes them.
 *
 * `range` is a History Range as text, null for the whole lineage; its log rows are taken strictly, a row going to the member whose
 * interval holds it (`lib/member-rows.js`), and a note when its block meets the range. A Source that a read of the search found
 * unreadable is skipped for its rows, its notes still searched, and the members the search asked about, which name it, are named on
 * the closing `not read:` line (`unreadMembers`). A hit goes under the block that covers its row, listed with the member that admits
 * the block's record and addressed by it like every row of the block, whichever member holds the row; a hit no block covers is
 * addressed by the member that holds its row. A note that holds a literal is one hit, whatever it holds, and its block shows it as the window
 * around the match; the note of a block with no hit of its own is cut to `NOTE_PREVIEW_TOKENS` from its start. One distinct
 * literal reads the members newest first, the hits of a member newest first with a note at its block's `key`, and stops once a hit
 * beyond `HISTORY_GREP_ROWS` proves a cut, so no older Source is opened for it. Several read every member of the range, take the
 * blocks (and each row of no block, alone) with the most distinct literals first, those of the rows and the note together, the
 * newer first among equals, and list their hits newest first until `HISTORY_GREP_ROWS` are in, a block being cut where they run
 * out; the literals with no hit in the range are named. A search of a range that holds no hit looks again in the rows of the
 * blocks that cover the range and of `HISTORY_GREP_NEIGHBOR_BLOCKS` blocks either side of them, whichever member holds a row, and
 * in the notes of those blocks alone, and lists what it finds after `outside <range>:`. Of the hits either search takes, `withinTokens` admits whole items in selection order before `renderHistory` lists them chronologically. The cut line reports hits left out by either limit.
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
  const scan = createHistoryScan({ reader, literals });
  const wanted = scan.literals;
  const parsed = range === null ? null : parseHistoryRange(range);
  if (range !== null && parsed === null) throw sentinel('invalid_range');
  const resolved = parsed === null ? null : await resolveHistoryRange(parsed, members, member => reader.intervalOf(member.index));
  const whole = { from: { index: 0, row: null }, to: { index: members.length - 1, row: null } };
  const first = resolved ?? whole;

  // What a search lists, over the members `indexes` (ascending) and the hits `scope` takes: the hits taken, whether more were left,
  // and the literals that no hit holds.
  async function select({ indexes, scope }) {
    if (wanted.length === 1) {
      const found = [];
      for (const index of [...indexes].reverse()) {
        if (found.length > HISTORY_GREP_ROWS) break;
        for (const hit of (await scan.hitsOf(index, scope)).reverse().slice(0, HISTORY_GREP_ROWS + 1 - found.length)) found.push(hit);
      }
      return { taken: found.slice(0, HISTORY_GREP_ROWS), cut: found.length > HISTORY_GREP_ROWS, missing: [] };
    }
    const everything = [];
    for (const index of indexes) {
      for (const hit of await scan.hitsOf(index, scope)) everything.push(hit);
    }
    const holding = new Set(everything.flatMap(hit => hit.literals));
    const units = [];
    const ofUnit = new Map();
    for (const hit of everything) {
      if (!ofUnit.has(hit.unit)) {
        ofUnit.set(hit.unit, { unit: hit.unit, hits: [] });
        units.push(ofUnit.get(hit.unit));
      }
      ofUnit.get(hit.unit).hits.push(hit);
    }
    for (const each of units) each.score = new Set(each.hits.flatMap(hit => hit.literals)).size;
    units.sort((a, b) => b.score - a.score || b.unit.index - a.unit.index || b.unit.at - a.unit.at);
    const taken = units.flatMap(each => [...each.hits].reverse()).slice(0, HISTORY_GREP_ROWS);
    return { taken, cut: everything.length > HISTORY_GREP_ROWS, missing: wanted.filter(literal => !holding.has(literal)) };
  }

  // The members and items of a selection, oldest first, each member with the label and Source label the reader gives it.
  function membersOf(taken) {
    const grouped = [];
    for (const { index, item } of itemsOf(taken)) {
      if (grouped.at(-1)?.index !== index) grouped.push({ index, label: members[index].label, sourceLabel: members[index].sourceLabel, items: [] });
      grouped.at(-1).items.push(item);
    }
    return grouped;
  }

  // A selection cut to the items that `HISTORY_GREP_TOKENS` tokens print: the items (a block with the hits it holds, a hit of no block alone) in the order their first hit stands in `taken`, each taken while the member
  // headers and items written so far, as `renderHistory` writes them, stay within the cap; the first item is taken whatever it prints, and the item that would pass the cap and every one after it is left, an item whole
  // or not at all. Hits left out mark the selection cut.
  function withinTokens(selection) {
    const units = [...new Set(selection.taken.map(hit => hit.unit))];
    const takenOf = kept => selection.taken.filter(hit => kept.has(hit.unit));
    const kept = new Set();
    for (const unit of units) {
      kept.add(unit);
      if (kept.size > 1 && estimateTextTokens(renderHistory({ members: membersOf(takenOf(kept)) }), DEFAULT_CTP) > HISTORY_GREP_TOKENS) {
        kept.delete(unit);
        return { ...selection, taken: takenOf(kept), cut: true };
      }
    }
    return selection;
  }

  // The closing lines every answer ends with.
  const closing = () => {
    const unread = reader.unreadMembers();
    return unread.length === 0 ? [] : [notReadLine(unread.map(index => members[index].label))];
  };
  const listed = ({ cut, missing }) => [...(cut ? [CUT_LINE] : []), ...(missing.length > 0 ? [unmatchedLiteralsLine(missing)] : [])];

  // The search over the blocks that cover the range and the neighbours either side, or null where there is no block: the hits any
  // member holds in the rows of those blocks and the notes of those blocks. The covering blocks are the blocks of the members the range spans that meet it,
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
    const locators = new Set(blocks.map(({ index }) => members[index].sourceLocator));
    return { indexes: members.flatMap(member => (locators.has(member.sourceLocator) ? [member.index] : [])), scope: { blocks } };
  }

  const main = withinTokens(await select({
    indexes: members.slice(first.from.index, first.to.index + 1).map(member => member.index),
    scope: { range: first },
  }));
  if (main.taken.length > 0) return renderHistory({ members: membersOf(main.taken), trailer: [...listed(main), ...closing()] });

  const lineageRange = formatResolvedRange({ from: { label: members[0].label, row: null }, to: { label: members.at(-1).label, row: null } });
  const missed = noHitLine(range ?? lineageRange);
  const wider = resolved === null ? null : await widened();
  const outside = wider === null ? null : withinTokens(await select(wider));
  if (outside === null || outside.taken.length === 0) return renderHistory({ members: [], trailer: [missed, ...closing()] });
  return `${[missed, outsideLine(range)].join('\n')}\n\n${renderHistory({ members: membersOf(outside.taken), trailer: [...listed(outside), ...closing()] })}`;
}
