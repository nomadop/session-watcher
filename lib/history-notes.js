// lib/history-notes.js — the read of the note layer behind `history_notes` (`CONTEXT.md` History Block, History Range): the
// blocks of the lineage, and the log rows of no block that sit among them, as `renderHistory` writes them, oldest first.
//
// A range of two row addresses is read whole, with no budget. Every other read, no range, a bare member or a bare member at
// either end, takes entries from the newer end to the older and stops at `HISTORY_TOKEN_BUDGET`, measured on the text as it is
// written, with its member headers and its last line; the first entry is always taken, and what was left unread is named by a
// closing `older:` line whose range can be handed back as the range.
//
// The page a handoff load injects is the same read with no range, behind a notice and the root page of the topic directory, and the
// carrier region after it (`CONTEXT.md` Turn Page Operation): the blocks its carrier rows cover whole are left out of the read and their
// history is the region's.
import { DEFAULT_CTP } from './constants.js';
import { coveringBlock, createBlockReader } from './history-blocks.js';
import {
  formatAddress, formatBlockRange, formatResolvedRange, isRowRange, parseHistoryRange, rangeHoldsRow, rangeMeetsBlock,
  resolveHistoryRange,
} from './history-range.js';
import {
  memberHeader, noNotesLine, noteLines, olderLine, renderHistory, renderKeywords, rowLines,
} from './history-render.js';
import { directoryOf } from './history-topics.js';
import { holdsRow } from './member-rows.js';
import { rootPage } from './topic-directory.js';
import {
  CARRIER_TOKEN_BUDGET, estimateTextTokens, isWithinHistoryBudget, truncationMarker,
} from './turn-history-budget.js';
import { admitsTurn } from './turn.js';

export const HISTORY_NOTES_WORDS = Object.freeze({
  tool: 'Read the notes of the history behind the loaded handoff. A block is a stretch of one session\'s log: the user\'s '
    + 'messages in it and a note of what the assistant did there. Without a range it reads the newest blocks.',
});

const logRow = ({ row, text, cutFrom }) => ({ row, kind: 'U', text, ...(cutFrom === undefined ? {} : { cutFrom }) });

/**
 * A block as `renderHistory` takes it whole: its interval, its user rows, its note in full and how it opens.
 *
 * @param {object} block - `createBlockReader`'s
 * @returns {{ block: object }}
 */
export const blockItem = block => ({
  block: {
    start: block.key, end: block.end, unavailable: block.unavailable, rows: block.rows.map(logRow), note: block.note,
    ...(block.opening ? { opening: block.opening } : {}),
  },
});

// An entry of a member as the selection holds it: the member, the row it is addressed by (null where its Source gives no
// addresses), and what the render takes of it.
function placed(index, entry) {
  if (entry.gap) return { index, address: entry.gap.row, entry, item: { row: logRow(entry.gap) } };
  return { index, address: entry.block.key, entry, item: blockItem(entry.block) };
}

/**
 * The members of a render: the entries `{ index, item }`, oldest first, grouped by the member that holds them.
 *
 * @param {object[]} members - `createBlockReader`'s members
 * @param {Array<{ index: number, item: object }>} taken
 * @returns {object[]}
 */
export function renderMembers(members, taken) {
  const grouped = [];
  for (const { index, item } of taken) {
    if (grouped.at(-1)?.index !== index) grouped.push({ index, label: members[index].label, sourceLabel: members[index].sourceLabel, items: [] });
    grouped.at(-1).items.push(item);
  }
  return grouped;
}

/**
 * Chooses what a read of the note layer shows, as the input `renderHistory` takes.
 *
 * `range` is a History Range as text, or null for the whole lineage. A block belongs to a range that meets its interval, a
 * log row of no block to one that holds its row; both ends of one range may be in different members. `exclude` is asked of
 * each block before anything is measured, and a block it answers true for is not shown, takes no budget and is no older
 * range's end. `reader` is the block reader of `createBlockReader` when the caller has one of its own to share.
 *
 * @param {{ reader: object, range?: string|null, exclude?: (block: object) => boolean }} args
 * @returns {Promise<{ members: object[], trailer: string[] }>}
 * @throws Rejects with what `resolveHistoryRange` rejects with (`label_out_of_range`, `row_unplaced`), with `source_unreadable`
 *         (carrying the member's `label`) where a row address names a log that cannot be read, and with `invalid_range`
 *         where `range` is no History Range
 */
export async function selectHistoryNotes({ reader, range = null, exclude = () => false }) {
  const { members } = reader;
  const parsed = range === null ? null : parseHistoryRange(range);
  if (range !== null && parsed === null) throw Object.assign(new Error('invalid_range'), { code: 'invalid_range' });
  const resolved = parsed === null ? null : await resolveHistoryRange(parsed, members, member => reader.intervalOf(member.index));
  const [lowest, highest] = resolved ? [resolved.from.index, resolved.to.index] : [0, members.length - 1];

  const inRange = (index, { block, gap }) => {
    if (resolved === null) return true;
    if (block) return block.unavailable ? rangeMeetsBlock(resolved, index, -Infinity, Infinity) : rangeMeetsBlock(resolved, index, block.key, block.end);
    return gap.row === null ? rangeMeetsBlock(resolved, index, -Infinity, Infinity) : rangeHoldsRow(resolved, index, gap.row);
  };
  const shown = (index, entry) => inRange(index, entry) && !(entry.block && exclude(entry.block));
  const shownOf = async index => (await reader.blocksOf(index)).entries.filter(entry => shown(index, entry));

  const none = () => ({
    members: [],
    trailer: [noNotesLine(range ?? formatResolvedRange({ from: { label: members[0].label, row: null }, to: { label: members.at(-1).label, row: null } }))],
  });

  if (resolved !== null && isRowRange(resolved)) {
    const taken = [];
    for (let index = lowest; index <= highest; index++) taken.push(...(await shownOf(index)).map(entry => placed(index, entry)));
    return taken.length === 0 ? none() : { members: renderMembers(members, taken), trailer: [] };
  }

  // Entries newest first, each member read when the walk comes to it.
  const source = (async function* newestFirst() {
    for (let index = highest; index >= lowest; index--) {
      for (const entry of (await shownOf(index)).reverse()) yield placed(index, entry);
    }
  }());
  const ahead = [];
  const peek = async (n) => {
    while (ahead.length <= n) {
      const next = await source.next();
      if (next.done) break;
      ahead.push(next.value);
    }
    return ahead[n];
  };

  const from = resolved === null ? members[0].label : resolved.from.label;
  const olderOf = entry => (entry === undefined || entry.address === null ? [] : [
    olderLine(formatResolvedRange({ from: { label: from, row: null }, to: { label: members[entry.index].label, row: entry.address } })),
  ]);
  const fits = (taken, trailer) => isWithinHistoryBudget(estimateTextTokens(renderHistory({ members: renderMembers(members, taken), trailer }), DEFAULT_CTP));

  const taken = [];
  for (;;) {
    const candidate = await peek(taken.length);
    if (candidate === undefined) break;
    const next = [candidate, ...taken];
    // The text without its last line is the least the candidate adds, so a candidate over the budget on that is over it for
    // good, and the Source of the entry after it is not read for a closing line that cannot be written.
    if (taken.length > 0 && (!fits(next, []) || !fits(next, olderOf(await peek(taken.length + 1))))) break;
    taken.unshift(candidate);
  }
  if (taken.length === 0) return none();
  return { members: renderMembers(members, taken), trailer: olderOf(ahead[taken.length]) };
}

/**
 * Reads the note layer of a lineage as text (`selectHistoryNotes`' choice, written by `renderHistory`).
 *
 * @param {{ store: object, lineage: object[], dialogueSource: object, dialogueProjection: object, range?: string|null,
 *   exclude?: (block: object) => boolean, reader?: object }} args
 * @returns {Promise<string>}
 */
export async function readHistoryNotes({
  store, lineage, dialogueSource, dialogueProjection,
  reader = createBlockReader({ store, lineage, dialogueSource, dialogueProjection }), range = null, exclude,
}) {
  return renderHistory(await selectHistoryNotes({ reader, range, exclude }));
}

/**
 * The keywords section of a load: the rows of the root page of the topic directory of `topics` (`history_topics` opens the folders among them), `{ lines }`; `{ unlisted: true }` where `topics` is null, the directory the caller could not
 * make, or where laying the page out fails, whatever the failure; null for no topic, which asks the grouping nothing. Only the layout is held to that boundary: the topics are the caller's.
 *
 * @param {{ topics: Array<{ position: number, title: string }>|null, nextTask: string|null, group?: Function }} args
 * @returns {{ lines: string[] }|{ unlisted: true }|null}
 */
function keywordSectionOf({ topics, nextTask, group }) {
  if (topics === null) return { unlisted: true };
  if (topics.length === 0) return null;
  try {
    return { lines: rootPage(directoryOf(topics, nextTask, group)).map(({ line }) => line) };
  } catch (err) {
    if (process.env.SW_DEBUG) console.error('[keywords_section]', err);
    return { unlisted: true };
  }
}

// The opening of the page a handoff load injects; the host's own sentence follows it.
export const LOAD_PAGE_NOTICE = 'Past work, oldest to newest. A line that opens with an address is a row of that session\'s log, '
  + 'readable at that address; a line that opens with | is a note written afterwards about the block it closes. '
  + 'history_notes reads more notes by range, history_locate finds blocks by what you remember, history_grep finds '
  + 'literal text in the log and the notes.';

// A stored user row as the region writes it: the text as the block gives it, and the marker of a cut it did not replace.
const storedText = ({ text, cutFrom }) => (cutFrom === undefined ? text : text + truncationMarker(cutFrom));

/**
 * The carrier region of the newest member, over the reader's blocks and carrier rows (`CONTEXT.md` Turn Page Operation).
 *
 * The carrier rows of the member's window are taken newest to oldest while their lines fit `CARRIER_TOKEN_BUDGET`, measured
 * as plain text, and the taking stops at the first row no block of the member covers (`coveringBlock`). A carrier row of
 * the user whose row is a stored user row the member admits, whichever block or gap holds it, is the store's to print
 * and is no candidate, and neither is a row whose source seqs are not all rows of the member's interval (`intervalOf`);
 * the taking passes it.
 * Between the oldest and the newest row taken, `s0` and `s1`, a block of the member that lies whole is the region's: it is
 * excluded from the read, and its stored user rows are `U` rows of the region among the carrier rows by row, outside the
 * budget. A summary row is a note line, a carrier row of the user a `U` row. Null where no row is taken.
 *
 * @param {object} reader - `createBlockReader`'s, made with `carrierRows`
 * @returns {Promise<{ exclude: (block: object) => boolean, label: string, sourceLabel: string, lines: string[] }|null>}
 */
async function carrierRegionOf(reader) {
  const index = reader.members.length - 1;
  const member = reader.members[index];
  const { blocks, userRows } = await reader.blocksOf(index);
  if (blocks.length === 0 || blocks[0].unavailable) return null;
  const stored = new Set(userRows);
  const interval = await reader.intervalOf(index);
  const candidates = (await reader.carrierRows()).filter(row => admitsTurn(member, row.time) && row.seqs.every(seq => holdsRow(interval, seq))
    && !(row.user && stored.has(row.seq)));
  const linesOf = row => (row.user ? rowLines({ address: formatAddress(member.label, row.seq), kind: 'U', text: row.text }) : noteLines(row.text));

  let taken = [];
  for (let i = candidates.length - 1; i >= 0; i--) {
    if (coveringBlock(blocks, candidates[i].seq) === null) break;
    const next = [candidates[i], ...taken];
    if (estimateTextTokens(next.flatMap(linesOf).join('\n'), DEFAULT_CTP) > CARRIER_TOKEN_BUDGET) break;
    taken = next;
  }
  if (taken.length === 0) return null;

  const seqs = taken.map(({ seq }) => seq);
  const [s0, s1] = [Math.min(...seqs), Math.max(...seqs)];
  const exclude = block => block.index === index && !block.unavailable && block.key >= s0 && block.end <= s1;
  const regionUsers = blocks.filter(exclude).flatMap(block => block.rows).map(row => ({
    row: row.row, lines: rowLines({ address: formatAddress(member.label, row.row), kind: 'U', text: storedText(row) }),
  }));
  // A stored row comes before a carrier row of the same number.
  const lines = [...regionUsers, ...taken.map(row => ({ row: row.seq, lines: linesOf(row) }))]
    .sort((a, b) => a.row - b.row).flatMap(({ lines: each }) => each);
  return { exclude, label: member.label, sourceLabel: member.sourceLabel, lines };
}

/**
 * Chooses the page a handoff load injects: the notes `selectHistoryNotes` chooses with no range, less the blocks the
 * carrier region holds, that region (`carrierRegionOf`), and the keywords section (`keywordSectionOf`) of the topics `topics` under the next task `nextTask`, over one reader,
 * so each Source is read once. Only the newest member's Source is asked for carrier rows. The section is the directory's root page and reads neither the logs nor the notes.
 * `newest` is the label of the newest member of the lineage, which holds one at least. A caller that has no topic to show, such as the one
 * that lists the blocks of the newest member, passes none and costs no directory; `keywords` is then null.
 *
 * @param {{ store: object, lineage: object[], dialogueSource: object, dialogueProjection: object,
 *   topics?: Array<{ position: number, title: string }>|null, nextTask?: string|null, group?: Function }} args - `topics` the directory input (`lib/topic-rows.js`'s `directoryInputOf`), null where it could not be made; `group` the grouping the root page is laid out by, `lib/topic-grouping.js`'s by default
 * @returns {Promise<{ notes: { members: object[], trailer: string[] }, region: object|null, newest: string,
 *   keywords: { lines: string[] }|{ unlisted: true }|null }>}
 */
export async function selectLoadPage({ store, lineage, dialogueSource, dialogueProjection, topics = [], nextTask = null, group }) {
  const reader = createBlockReader({ store, lineage, dialogueSource, dialogueProjection, carrierRows: true });
  const region = await carrierRegionOf(reader);
  const notes = await selectHistoryNotes({ reader, exclude: region?.exclude });
  return { notes, region, newest: reader.members.at(-1).label, keywords: keywordSectionOf({ topics, nextTask, group }) };
}

/**
 * The page a handoff load injects as text: `LOAD_PAGE_NOTICE` and the host's sentence, the keywords section when the lineage
 * has topics or the directory could not be listed, the notes as `renderHistory` writes them, then the carrier region under the newest member's header. The notice
 * is added after the notes are chosen and is no part of what `HISTORY_TOKEN_BUDGET` measures, nor is the section.
 *
 * @param {{ store: object, lineage: object[], dialogueSource: object, dialogueProjection: object, notice: string,
 *   topics?: Array<{ position: number, title: string }>|null, nextTask?: string|null, group?: Function }} args - `notice` the host's sentence
 * @returns {Promise<string>}
 */
export async function buildLoadPage({ notice, ...args }) {
  const { notes, region, keywords } = await selectLoadPage(args);
  const parts = [`${LOAD_PAGE_NOTICE} ${notice}`, ...(keywords === null ? [] : [renderKeywords(keywords)]), renderHistory(notes)];
  if (region) parts.push(memberHeader(region.label, region.sourceLabel), region.lines.join('\n'));
  return parts.join('\n\n');
}

/**
 * The blocks of the lineage's newest member a page shows, from the page `selectLoadPage` chose, in page order: each
 * `{ address, users, note }`, `address` the block's interval (null where its Source gives no addresses), `users` the
 * texts of its user rows as the page prints them, and `note` its note. Log rows of no block are left out, and a newest
 * member the notes show no block of has none.
 *
 * @param {{ notes: { members: object[] }, newest: string }} page
 * @returns {Array<{ address: string|null, users: string[], note: string }>}
 */
export function newestMemberBlocks({ notes, newest }) {
  const shown = notes.members.find(({ label }) => label === newest);
  if (shown === undefined) return [];
  return shown.items.flatMap(({ block }) => (block ? [{
    address: block.unavailable ? null : formatBlockRange(shown.label, block.start, block.end),
    users: block.rows.map(storedText),
    note: block.note,
  }] : []));
}
