// lib/harness/claude-code/markers.js — the marks this plugin puts on what it writes into a Claude Code transcript, which the Mod writes and the
// Transcript Observation reducer reads: the names of its notes and of its SW Record row, the data of each note, and the name its own Mod tools are
// read by. The Mod writes each name again as a literal where it calls `$.session.append`, for the host scans for the literal.
import { PLUGIN_ID } from '../../plugin-id.js';

/** The note of the auto handoff's entry. */
export const ENTRY_NOTE = `${PLUGIN_ID}.entry`;
/** The note of the payload a manual handoff load appends. */
export const PAYLOAD_NOTE = `${PLUGIN_ID}.payload`;
/** The note of one file's block of a load's kept reads. */
export const LOAD_READ_NOTE = `${PLUGIN_ID}.loadRead`;
/** The `system` row of an SW Record, whose `data` is the neutral record (`lib/auto-handoff/record.js`), which has its own version and check. */
export const RECORD_ROW = `${PLUGIN_ID}.record`;

/** The version of every note's `data`: the one a reader accepts. */
export const NOTE_VERSION = 1;

/** The data of an entry note and of a payload note, which the name alone tells apart. */
export const MARK_DATA = Object.freeze({ v: NOTE_VERSION });

const isMarkData = data => data !== null && typeof data === 'object' && data.v === NOTE_VERSION;

// What each note's `data` must state: a kept read's names the Working Tree key of its file, which attribution reads as the call's `file_path`.
const NOTE_CHECKS = {
  [ENTRY_NOTE]: isMarkData,
  [PAYLOAD_NOTE]: isMarkData,
  [LOAD_READ_NOTE]: data => isMarkData(data) && typeof data.path === 'string' && data.path !== '',
};

/** Whether `name` is a note of this plugin and `data` states what that note needs. */
export const isNoteData = (name, data) => typeof name === 'string' && Object.hasOwn(NOTE_CHECKS, name) && NOTE_CHECKS[name](data);

/**
 * The notes of a load's kept reads, one `{ content, data }` per block of the batch (`batchOf`), each to be appended as `LOAD_READ_NOTE`: the content is the block as rendered, which says the lines shown, and the data only the file it is.
 *
 * @param {{ blocks: { key: string, text: string }[] }} batch
 */
export const loadReadNotesOf = ({ blocks }) => blocks.map(({ key, text }) => ({ content: text, data: { v: NOTE_VERSION, path: key } }));

const OWN_TOOL_PREFIX = `mcp__${PLUGIN_ID}__`;

/** The name the host gives the tool this plugin's Mod registers as `name`. */
export const ownToolFullNameOf = name => `${OWN_TOOL_PREFIX}${name}`;

/** The name the handoff policy reads a tool by: the bare name for a tool this plugin's Mod registers, which the host names `mcp__<plugin>__<name>`, and the name itself for any other, another server's tool of the same name included. */
export const ownToolNameOf = name => (name.startsWith(OWN_TOOL_PREFIX) ? name.slice(OWN_TOOL_PREFIX.length) : name);
