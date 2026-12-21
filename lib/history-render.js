// lib/history-render.js — the writer of history as text. `renderHistory` takes the members to show, each with its blocks and
// lone log rows, and the lines that close the text; `history_notes` chooses its input and writes nothing of its own. The
// fixed lines of the layout are written here and nowhere else.
//
// The row cap is the rule of this module alone: a log row prints at most `HISTORY_ROW_TOKENS` tokens of its text, the
// address, the `…` and the truncation marker not counted. A note a caller gives a focus prints as the same kind of window,
// of `NOTE_PREVIEW_TOKENS`. The writers a caller may use for lines of its own (`rowLines`, `noteLines`, `memberHeader`,
// `olderLine`) write the prefix on the text they are given and apply no cap.
import { DEFAULT_CTP, HISTORY_ROW_TOKENS, NOTE_PREVIEW_TOKENS } from './constants.js';
import { formatAddress, formatBlockRange } from './history-range.js';
import { charsToTokens } from './token-estimate.js';
import { truncateToTokens, truncationMarker } from './turn-history-budget.js';

const physicalLines = text => String(text).replace(/\r\n?/g, '\n').split('\n');

/** The header of one member's content: its label and the Source's own label, two spaces between; the label alone where the Source's label is the empty string. */
export const memberHeader = (label, sourceLabel) => (sourceLabel === '' ? label : `${label}  ${sourceLabel}`);

/** The text of a range, the closing line of a read that left older notes unread. */
export const olderLine = range => `older: ${range}`;

/** The closing line of a read that found no note in the range it was asked for. */
export const noNotesLine = range => `no notes in ${range}`;

/** The closing line of a search that listed fewer hits than it found. */
export const CUT_LINE = 'cut: more hits not listed; narrow range to list them';

/** The line naming the literals of a search none of whose rows scanned held them, each as a JSON string. */
export const unmatchedLiteralsLine = literals => `no hit in the rows scanned: ${literals.map(literal => JSON.stringify(literal)).join(', ')}`;

/** The line of a search that found nothing in the range it was asked for. */
export const noHitLine = range => `no hit in ${range}`;

/** The line of a lookup by remembered words that found no stored note mentioning them; `covered`, the range of the members that hold notes, is null where none does. */
export const noNoteMentionsLine = covered => `no stored note mentions these${covered === null ? '' : `; notes cover ${covered}`}`;

/** The line of a lookup by remembered words that found no stored note mentioning them in the range it was asked for. */
export const noNoteInRangeLine = range => `no stored note in ${range} mentions these`;

/** The line that opens the hits a search found beyond the range it was asked for. */
export const outsideLine = range => `outside ${range}:`;

/** The line naming the members whose logs a search could not read. */
export const notReadLine = labels => `not read: ${labels.join(', ')}`;

/** The line that opens the keywords section of the load page. */
export const KEYWORDS_HEADER = 'Topics settled in earlier sessions. When the work needs what one settled and nothing loaded here shows it, '
  + 'pass the topic to history_topics as `topic`, or a line ending in / (a folder of more topics) as `folder`.';

/** The one line the keywords section is where the directory's root page could not be laid out. */
export const KEYWORDS_UNLISTED = 'Topics settled in earlier sessions could not be listed here this time. When the work needs what one settled and nothing loaded here shows it, '
  + 'find the topic with history_topics by `query` and pass it back as `topic`.';

export const TOPIC_OUTSIDE_LINE = 'Rows addressed S{k}:{n} are of the history behind the loaded handoff; rows addressed L{k}:{n} are of other work in this project, row {n} of the log its L{k} header names.';

/** The line of a `history_topics` query that no topic holds the words of. */
export const NO_TOPIC_LINE = 'No topic holds these words.';

/** The closing line of a page of a `history_topics` query that holds a folder: how a folder of it is opened. */
export const QUERY_OPEN_LINE = 'Open a folder by passing it as folder with the same query.';

/**
 * The keywords section of the load page: its description, then the rows of the directory's root page (`lines`, a title or a folder's handle each), or the one line that stands where the root page could not be laid out.
 *
 * @param {{ lines: string[] }|{ unlisted: true }} section
 * @returns {string}
 */
export const renderKeywords = section => (section.unlisted ? KEYWORDS_UNLISTED : [KEYWORDS_HEADER, ...section.lines].join('\n'));

// ── The topic directory's lines ──────────────────────────────────────────────
/** The name of the folder that takes the members of a page that no named folder does; its parentheses keep it from being the name of a semantic folder, which holds no punctuation. */
export const OTHERS_FOLDER = '(others)';

/** The line of a topic that stands alone on a page: its title with its white space as one space, and whole. */
export const topicLine = title => title.trim().replace(/\s+/g, ' ');

/** The line of a folder, and the handle `history_topics` takes as `folder`: the folder names from the root to it, each followed by `/`, no space between. */
export const folderLine = path => path.map(name => `${name}/`).join('');

const blockHeader = (label, { start, end, unavailable }) => (unavailable ? `${label} (rows unavailable)` : formatBlockRange(label, start, end));

// A frozen opening holds the row number alone (`address` is the reader's, written with the member that holds the row); its address is then the row of the member being printed.
const openingLine = (label, opening) => (opening.kind === 'delivered'
  ? 'opens on a delivered message'
  : `continues ${opening.address ?? formatAddress(label, opening.row)} U: ${opening.cue}`);

/**
 * The lines of one log row: the address (none where the row has no address), the kind, where the row gives the address of its
 * `result` that behind the kind as `(result <address>)`, a colon and a space, then the text, the whole prefix on every physical
 * line of it. Line breaks are read as `\r\n`, `\r` and `\n` alike.
 *
 * @param {{ address: string|null, kind: string, text: string, result?: string }} row
 * @returns {string[]}
 */
export function rowLines({ address, kind, text, result }) {
  const named = result === undefined ? kind : `${kind} (result ${result})`;
  const prefix = address === null ? `${named}: ` : `${address} ${named}: `;
  return physicalLines(text).map(line => prefix + line);
}

/** The lines of a note: every physical line, an empty one included, behind `| `. */
export const noteLines = note => physicalLines(note).map(line => `| ${line}`);

/** Whether a text fits the row cap and so prints whole. */
export const isWithinRowCap = text => charsToTokens(text, DEFAULT_CTP) <= HISTORY_ROW_TOKENS;

// The code unit index one character before or after `at`, a surrogate pair counting as one character.
const stepBack = (text, at) => (at >= 2 && /[\uDC00-\uDFFF]/.test(text[at - 1]) && /[\uD800-\uDBFF]/.test(text[at - 2]) ? at - 2 : at - 1);
const stepForward = (text, at) => (at + 2 <= text.length && /[\uD800-\uDBFF]/.test(text[at]) && /[\uDC00-\uDFFF]/.test(text[at + 1]) ? at + 2 : at + 1);

// The stretch of `text` around `focus`: the focus whole, then widened a character to either side in turn while it fits
// `cap` tokens, `…` on each side that was cut.
function windowAround(text, { at, length }, cap) {
  const fits = stretch => charsToTokens(stretch, DEFAULT_CTP) <= cap;
  let start = at;
  let end = Math.min(text.length, at + length);
  for (let grew = true; grew;) {
    grew = false;
    if (start > 0) {
      const wider = stepBack(text, start);
      if (fits(text.slice(wider, end))) { start = wider; grew = true; }
    }
    if (end < text.length) {
      const wider = stepForward(text, end);
      if (fits(text.slice(start, wider))) { end = wider; grew = true; }
    }
  }
  return `${start > 0 ? '…' : ''}${text.slice(start, end)}${end < text.length ? '…' : ''}`;
}

// What a row prints of its text. A text the caller cut already (`cutFrom`) is the caller's: the interface adds the marker
// of its original length. Otherwise a text past the cap is windowed around its focus, or cut from the start with a marker.
function printedText({ text, focus, cutFrom }) {
  if (cutFrom !== undefined) return text + truncationMarker(cutFrom);
  if (isWithinRowCap(text)) return text;
  if (focus) return windowAround(text, focus, HISTORY_ROW_TOKENS);
  return truncateToTokens(text, HISTORY_ROW_TOKENS, DEFAULT_CTP) + truncationMarker(text.length);
}

// What a block prints of its note: the window around its `noteFocus`, whole focus in, or the note as it was given.
const printedNote = ({ note, noteFocus }) => (noteFocus ? windowAround(note, noteFocus, NOTE_PREVIEW_TOKENS) : note);

// Ascending by row number; the rows of one number, and those with no address, which come last, keep the order they are given.
const byRow = (a, b) => (a.row === null) - (b.row === null) || (a.row ?? 0) - (b.row ?? 0);

const printedRow = row => ({ row: row.row, kind: row.kind, text: printedText(row), ...row.result == null ? {} : { result: row.result } });

/**
 * An item with every text of it as it prints: the one step where a row is cut or windowed and a note windowed, and so the form an item is stored in and shown from alike. A printed item is
 * `{ printed: true, row: { row, kind, text, result? } }` or `{ printed: true, block: { start, end, unavailable, opening?, rows, note } }`, its rows in the order they print and its note
 * `null` where the block has none; no `focus`, `cutFrom` or `noteFocus` is left in it. `opening` is as given. An item that is printed already is returned as it is.
 *
 * @param {{ row: object }|{ block: object }|{ printed: true }} item - an item as `renderHistory` takes it
 * @returns {object}
 */
export function printItem(item) {
  if (item.printed) return item;
  if (item.row) return { printed: true, row: printedRow(item.row) };
  const { block } = item;
  return {
    printed: true,
    block: {
      start: block.start, end: block.end, unavailable: block.unavailable,
      ...(block.opening ? { opening: block.opening } : {}),
      rows: [...block.rows].sort(byRow).map(printedRow),
      note: block.note == null ? null : printedNote(block),
    },
  };
}

const rowOf = (label, row) => rowLines({
  address: row.row === null ? null : formatAddress(label, row.row),
  kind: row.kind,
  text: row.text,
  ...row.result == null ? {} : { result: formatAddress(label, row.result) },
});

/**
 * The lines of one item under the label of its member, the item printed first (`printItem`).
 *
 * @param {string} label
 * @param {object} item
 * @returns {string[]}
 */
export function itemLines(label, item) {
  const printed = printItem(item);
  if (printed.row) return rowOf(label, printed.row);
  const { block } = printed;
  return [
    blockHeader(label, block),
    ...(block.opening ? [openingLine(label, block.opening)] : []),
    ...block.rows.flatMap(row => rowOf(label, row)),
    ...(block.note === null ? [] : noteLines(block.note)),
  ];
}

/**
 * Renders history as text. A member with items opens with its header, once; its items follow, each apart from the next
 * by an empty line, a block as its header, how it opens, its log rows and then its note, a lone log row as itself. The
 * trailer lines close the text after an empty line.
 *
 * A log row is `{ row, kind, text, focus?, cutFrom?, result? }`: `row` its number in the member's log (null where the log cannot
 * be read, which leaves its lines no address), `kind` `U`, `H`, `A`, `C` or `R`, `result` the row number of a `C` row's result
 * in the same log, written as an address of the member the row is listed under. The text prints whole within the row
 * cap; past it the row is windowed around `focus` (`{ at, length }` into `text`) or, with none, cut from its start with
 * a counted marker. A `focus` is a span the caller keeps whole: it fits the cap and its ends fall on whole characters, none
 * inside a surrogate pair. A text with `cutFrom` is one the caller cut already: it prints as it is, and the
 * marker counts `cutFrom` characters. A block is `{ start, end, unavailable, opening?, rows, note, noteFocus? }`: `opening` is
 * `{ kind: 'delivered' }` or `{ kind: 'continues', address, row, cue }` as `createBlockReader` gives it, or one with no `address`, which
 * names the row `row` of the member the block is listed under; an unavailable block's header names its member only. A block's rows
 * print in row order, rows of one number in the order given, rows with no address last. A `noteFocus` (`{ at, length }` into the
 * whole `note`, whole characters) is the span of the note the caller keeps whole: the note prints as the window around it, `…` on
 * each side cut, as wide as `NOTE_PREVIEW_TOKENS` or, where the span is longer, the span alone; a note with none prints as given.
 * An item `printItem` has printed already prints as it is: no row is cut again, no note windowed again.
 *
 * @param {{ members: Array<{ label: string, sourceLabel: string|null, items: Array<{ block: object }|{ row: object }> }>, trailer?: string[] }} input
 * @returns {string}
 */
export function renderHistory({ members, trailer = [] }) {
  const parts = members.filter(({ items }) => items.length > 0).flatMap(({ label, sourceLabel, items }) => [
    memberHeader(label, sourceLabel),
    ...items.map(item => itemLines(label, item).join('\n')),
  ]);
  if (trailer.length > 0) parts.push(trailer.join('\n'));
  return parts.join('\n\n');
}
