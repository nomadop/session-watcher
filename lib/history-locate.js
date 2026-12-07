// lib/history-locate.js — History Range Location (`CONTEXT.md`): the read of the note layer behind `history_locate`. The
// literals a caller remembers are matched against the stored records of the lineage, a record's note, its user words and its
// indexed words, and the blocks (`CONTEXT.md` History Block) that hold the most of them come back whole, as `renderHistory`
// writes them. It is a coarse sieve over the notes; the log itself is searched by `history_grep`.
import { LOCATE_CANDIDATES } from './constants.js';
import { createBlockReader } from './history-blocks.js';
import { distinctLiterals, foldAscii } from './history-grep.js';
import { blockItem, renderMembers } from './history-notes.js';
import {
  formatResolvedRange, parseHistoryRange, rangeMeetsBlock, resolveHistoryRange,
} from './history-range.js';
import { noNoteInRangeLine, noNoteMentionsLine, outsideLine, renderHistory } from './history-render.js';
import { admitsTurn } from './turn.js';

export const HISTORY_LOCATE_WORDS = Object.freeze({
  tool: 'Find the blocks whose notes, user messages or touched paths mention what you remember, when the exact wording is unknown. The blocks holding the most of them come back.',
  q: 'Words or short fragments you remember; a block need not hold all of them.',
});

// The faces of a stored record a literal is looked for in: the note, the words of the user as stored, and the indexed words
// (the resource paths its slot touched, and the CJK bigrams of its text).
const facesOf = record => [record.note, record.uText, record.searchTerms].filter(face => typeof face === 'string' && face !== '').map(foldAscii);

/**
 * The text of a lookup of the note layer by remembered words: the blocks of the lineage, or of `range`, that hold the most
 * of `literals` between their stored records, each whole, oldest first.
 *
 * A literal is held by a record when its ASCII-case-folded text is a substring of the record's note, stored user words or
 * indexed words, and by a block when any record of the block (`block.records` of `createBlockReader`) holds it. Blocks go in
 * by the number of distinct literals they hold, the newer first among equals, until `LOCATE_CANDIDATES` are in; no token
 * budget applies. Only the Sources of members that hold a record that mentions a literal are read, and a block comes from the
 * reader as it gives it everywhere: an anchor off the active path is not a block, and a member whose Source cannot be read
 * gives blocks with no address, which are listed as they stand. A user record that lies in no block is not looked at.
 *
 * `range` is a History Range as text, null for the whole lineage; a block belongs to it when it meets it. A lookup that finds
 * nothing says so: with no range, the range of members that hold notes, read from the store alone; with one, that none holds
 * the words in it, and then what the whole lineage holds after `outside <range>:`, where anything does.
 *
 * The literals are non-blank, short enough to print whole and strings (`queryLiteralsOf`).
 *
 * @param {{ store: object, lineage: object[], literals: string[], range?: string|null, dialogueSource: object,
 *   dialogueProjection: object, reader?: object }} args
 * @returns {Promise<string>}
 * @throws Rejects with what `resolveHistoryRange` rejects with (`label_out_of_range`, `row_unplaced`), with `source_unreadable`
 *         (carrying the member's `label`) where a row address names a log that cannot be read, and with `invalid_range`
 *         where `range` is no History Range
 */
export async function locateHistory({
  store, lineage, literals, range = null, dialogueSource, dialogueProjection,
  reader = createBlockReader({ store, lineage, dialogueSource, dialogueProjection }),
}) {
  const { members } = reader;
  const needles = distinctLiterals(literals).map(foldAscii);
  const parsed = range === null ? null : parseHistoryRange(range);
  if (range !== null && parsed === null) throw Object.assign(new Error('invalid_range'), { code: 'invalid_range' });
  const logs = locator => reader.logFacts(members.findIndex(member => member.sourceLocator === locator));
  const resolved = parsed === null ? null : await resolveHistoryRange(parsed, members, logs);

  // The indexes of the needles a record holds.
  const heldBy = (record) => {
    const faces = facesOf(record);
    return needles.flatMap((needle, i) => (faces.some(face => face.includes(needle)) ? [i] : []));
  };

  // The records each session stores, once, and the members that admit them.
  const stored = new Map();
  const admittedBy = (member) => {
    if (!stored.has(member.sessionId)) stored.set(member.sessionId, store.listTurnNotes(member.sessionId));
    return stored.get(member.sessionId).filter(record => admitsTurn(member, record.sourceTimestamp));
  };
  // The Sources that hold a record mentioning a literal, whichever member admits it: a user record lies in the block of any
  // member of its Source, so a member is read when its Source is one of these.
  const named = new Set(members.filter(member => admittedBy(member).some(record => heldBy(record).length > 0)).map(member => member.sourceLocator));

  // The blocks of the members `span` takes that hold a literal, each with the number of distinct literals it holds and its place
  // in the lineage's order, the members the reader is asked about being those of a named Source.
  async function candidates(span) {
    const found = [];
    for (const member of members) {
      if (!named.has(member.sourceLocator) || (span && (member.index < span.from.index || member.index > span.to.index))) continue;
      for (const block of (await reader.blocksOf(member.index)).blocks) {
        if (span && !(block.unavailable ? rangeMeetsBlock(span, member.index, -Infinity, Infinity) : rangeMeetsBlock(span, member.index, block.key, block.end))) continue;
        const score = new Set(block.records.flatMap(heldBy)).size;
        if (score > 0) found.push({ block, score, order: found.length });
      }
    }
    return found;
  }

  // The blocks a lookup lists: the best `LOCATE_CANDIDATES`, written oldest first.
  const listed = found => renderMembers(members, [...found].sort((a, b) => b.score - a.score || b.order - a.order)
    .slice(0, LOCATE_CANDIDATES).sort((a, b) => a.order - b.order).map(({ block }) => ({ index: block.index, item: blockItem(block) })));

  const inRange = await candidates(resolved);
  if (inRange.length > 0) return renderHistory({ members: listed(inRange) });

  if (resolved !== null) {
    const everywhere = await candidates(null);
    return everywhere.length === 0 ? noNoteInRangeLine(range)
      : `${[noNoteInRangeLine(range), outsideLine(range)].join('\n')}\n\n${renderHistory({ members: listed(everywhere) })}`;
  }

  // The members that hold a note, read from the store alone.
  const holding = members.filter(member => admittedBy(member).some(record => record.note != null && record.note !== ''));
  const covered = holding.length === 0 ? null
    : formatResolvedRange({ from: { label: holding[0].label, row: null }, to: { label: holding.at(-1).label, row: null } });
  return noNoteMentionsLine(covered);
}
