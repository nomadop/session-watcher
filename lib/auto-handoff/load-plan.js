// lib/auto-handoff/load-plan.js — the load plan of a handoff in two steps, and the rules a load states to the model: `readPlanOf(staged)` says which files and ranges to read, `fileReadsOf` groups them by the file each path is, the host reads them, and `batchOf(staged, readResults)` states what came back.
// The shared layer owns the rules and the content read back: which entries are skipped and why, which lines a block shows, which range is left unread and how many windows reached a block, all stated over the results a host answered; what of the payload the model is handed; the follow-up rules; the refusal of a session that has begun work; and what a load answers when a delivery or stage answer is not one handoff: a failed one, several pending or none. The host owns the carrier: how a path is resolved to a file, the messages and the tool pairs that carry the blocks, the lead of the follow-up and the envelope it travels in.
import { ATTRIBUTION_LIMITS } from '../constants.js';
import { formatAge } from '../format-age.js';
import { renderFileEvidence } from '../working-tree-text.js';

const NO_LINES = 'no line ranges kept; read it when a step needs it';
const NO_FILE = 'no regular file at this path';
const PAST_END = 'past-end';

/** The description of the `/sw-load` command. */
export const LOAD_COMMAND_DESCRIPTION = 'Load a handoff into the session';

/** What `/sw-load` answers for a handoff it has loaded: `reads` and `files` are those of the batch, `skipped` the count of the entries not read. */
export const loadedSummaryOf = (token, { reads, files, skipped }) => `Loaded handoff ${token}: ${reads} reads over ${files} files, ${skipped} skipped.`;

/**
 * The rule a load states behind the host's statement of where its content is, `keptFiles` telling whether files are loaded with the payload.
 *
 * @param {boolean} keptFiles
 */
export const loadRuleOf = keptFiles => (keptFiles
  ? 'Do not load the handoff or read those lines again; where a file\'s text says part of a range was cut, read the rest as it says.'
  : 'Do not load the handoff again.');

/** What `/sw-load` answers in a session that has begun a turn. */
export const NOT_FRESH = '/sw-load runs only in a new session; this one has already started a turn. Open a new session of this workspace and run it there.';

/**
 * The refusal of a load into a session that has started work, or null where it has not (ADR 0033): a turn is open, or one has begun.
 *
 * @param {{ turnOpen: boolean, turnsBegun: boolean }} boundary the host's facts of the session's turns
 * @returns {string|null}
 */
export function freshRefusalOf({ turnOpen, turnsBegun }) {
  return turnOpen || turnsBegun ? NOT_FRESH : null;
}

/**
 * The refusal of a load whose delivery or stage answer is not one handoff, or null where it is: an answer with an `error` states it, whatever else it says; several handoffs are pending for the project, none of them delivered, and the answer lists them for the caller to name one; or none holds `token`, or, without a token, none is pending.
 *
 * @param {{ found?: boolean, error?: string, ambiguous?: boolean, candidates?: { load_token: string, created_at: number, next_task_preview: string|null }[] }} answer
 * @param {string} [token] the token the load was given
 * @returns {string|null}
 */
export function discoveryRefusalOf({ found, error, ambiguous, candidates }, token) {
  if (error !== undefined) return `Loading failed: ${error}`;
  if (ambiguous) {
    const lines = candidates.map(({ load_token: candidate, created_at: createdAt, next_task_preview: preview }) => (
      `- ${candidate} (${formatAge(createdAt)})${preview ? ` — ${preview}` : ''}`));
    return ['Several handoffs are pending for this project; run /sw-load <token> with one of them:', ...lines].join('\n');
  }
  return found ? null : `No handoff found${token ? ` for ${token}; it may have expired` : ' pending for this project'}`;
}

// What the model resumes from, and the handoff id the Monitor reads the row's handoff by; the rest of the delivery is the host's, which plans the reads and the skills by it. `recovery` is present only where the notes or the lineage came short.
const MODEL_FIELDS = ['summary', 'load_token', 'lineage', 'history_notes', 'recovery', 'handoff_id'];

/** The payload the model is handed: the `MODEL_FIELDS` of `payload` it holds, in their order. */
export const modelPayloadOf = payload => Object.fromEntries(MODEL_FIELDS.filter(field => field in payload).map(field => [field, payload[field]]));

/**
 * The reads a staged delivery's keep list plans: one entry per kept path in entry order, `{ path, ranges }` with a window `{ offset, limit }` for each of its line ranges, `limit` the length of the range. An entry that keeps no line ranges is never to be read: its `ranges` are empty and its `skipped` is the reason.
 * A path is as the keep list stores it; resolving it to a file is the host's, which answers each entry in `batchOf`'s `readResults`.
 *
 * @param {{ paths_to_keep?: { path: string, lines?: [number, number][] }[] }} staged
 * @returns {{ entries: { path: string, ranges: { offset: number, limit: number }[], skipped?: string }[] }}
 */
export function readPlanOf({ paths_to_keep: kept = [] }) {
  const entries = kept.map(entry => (entry.lines?.length
    ? { path: entry.path, ranges: entry.lines.map(([offset, end]) => ({ offset, limit: end - offset + 1 })) }
    : { path: entry.path, ranges: [], skipped: NO_LINES }));
  return { entries };
}

/**
 * The plan of `readPlanOf` by the file each entry's path is, `fileOf(path)` being the host's resolution, a file or null. `skipped` are the results of the entries never read, one by one in entry order: those the plan skips and those whose path is no file. `windowsByFile` holds the windows of the rest, those of the entries that are one file merged, files and windows in the order they first appear. A host reads each file once over its windows and hands `batchOf` `skipped` followed by what the reads came back with.
 *
 * @param {{ paths_to_keep?: object[] }} staged
 * @param {(path: string) => (string|null)} fileOf
 * @returns {{ skipped: { path: string, reason: string }[], windowsByFile: Map<string, { offset: number, limit: number }[]> }}
 */
export function fileReadsOf(staged, fileOf) {
  const skipped = [];
  const windowsByFile = new Map();
  for (const { path, ranges, skipped: planned } of readPlanOf(staged).entries) {
    const file = planned === undefined ? fileOf(path) : null;
    if (file === null) {
      skipped.push({ path, reason: planned ?? NO_FILE });
      continue;
    }
    windowsByFile.set(file, [...(windowsByFile.get(file) ?? []), ...ranges]);
  }
  return { skipped, windowsByFile };
}

// Each file's windows rendered as one block under the side limit, one character of which is the newline that ends the block in its carrier.
const BLOCK_CHARS = ATTRIBUTION_LIMITS.sideChars - 1;

/**
 * The batch and the follow-up data of a staged delivery, over what the host's reads came back with. `staged` gives the follow-up its skills and whether the keep list is empty and is no source of a skipped or read entry: those come from `readResults`.
 * A result is one of two exclusive shapes, told apart by whether `read` is present. Without `read`, `{ path, reason }` is an entry the host never sent to a read (the plan's own `skipped`, or a path that resolves to no regular file), answered one by one. With it, `{ path, displayPath, ranges, read }` is a file the host read once over all its `ranges` (windows `{ offset, limit }` as handed to the read, those of the entries that resolve to the same `path` merged, in the order asked): `path` the Working Tree key, `displayPath` the path its block shows, and `read` the shared Working Tree read's answer, which may be `unreadable`. The entries never read are listed before a read's own skips.
 * A file the read found unreadable is skipped with the reason it answered, once however many ranges it was asked over; a range the read answered no window for is `past-end`; the windows of a file are rendered as one block under the side limit. A range whose lines the rendering cut is `unread` from its first line not shown, to the end of the window as asked (which may pass the file's end), and a window of which no line fits has no row. `reached` of a block holds the windows as asked that produced rows (or an empty file's header), and the lines shown are `read.windows` of the block; `reads` counts those windows over all blocks, not the reads the host made.
 * `batch` is `{ blocks, reads }`, each block `{ key, displayPath, text, reached, read }`: `text` the rendering, without the newline that ends it, `reached` as above, `read` the lines it shows as a readable read. `followup` is `{ skipped, unread, skills, empty }`, what `followupTextOf` states.
 *
 * @param {{ skills_to_keep?: string[], paths_to_keep?: object[] }} staged
 * @param {({ path: string, reason: string } | { path: string, displayPath: string, ranges: { offset: number, limit: number }[], read: object })[]} readResults
 * @returns {{ batch: { blocks: object[], reads: number }, followup: { skipped: { path: string, reason: string }[], unread: { path: string, range: [number, number] }[], skills: string[], empty: boolean } }}
 */
export function batchOf(staged, readResults) {
  const skipped = readResults.filter(result => !('read' in result)).map(({ path, reason }) => ({ path, reason }));
  const unread = [];
  const blocks = [];
  let reads = 0;
  for (const { path, displayPath, ranges, read } of readResults.filter(result => 'read' in result)) {
    if (read.status === 'unreadable') {
      skipped.push({ path, reason: read.reason });
      continue;
    }
    // The read answers a window for each range that holds a line, in the order asked.
    const asked = [];
    const runs = [];
    let at = 0;
    for (const range of ranges) {
      if (read.windows[at]?.offset !== range.offset) {
        skipped.push({ path, reason: PAST_END });
        continue;
      }
      asked.push(range);
      runs.push(read.windows[at]);
      at += 1;
    }
    if (runs.length === 0) continue;
    const rendered = renderFileEvidence(displayPath, { totalLines: read.totalLines, runs }, { maxChars: BLOCK_CHARS });
    const shown = rendered === null ? runs.map(() => 0) : rendered.shown;
    const reached = [];
    runs.forEach((run, index) => {
      const { offset, limit } = asked[index];
      if (shown[index] < run.lines.length) unread.push({ path, range: [offset + shown[index], offset + limit - 1] });
      if (rendered !== null && (shown[index] > 0 || run.lines.length === 0)) reached.push(asked[index]);
    });
    if (rendered === null) continue;
    blocks.push({
      key: path,
      displayPath,
      text: rendered.text,
      reached,
      read: { status: 'readable', totalLines: read.totalLines, windows: runs.map((run, index) => ({ offset: run.offset, lines: run.lines.slice(0, shown[index]) })) },
    });
    reads += reached.length;
  }
  return {
    batch: { blocks, reads },
    followup: { skipped, unread, skills: staged.skills_to_keep ?? [], empty: (staged.paths_to_keep ?? []).length === 0 },
  };
}

const HISTORY_READ_CLAUSE = 'When a step needs a detail the payload leaves out, `history_notes` reads older notes and `lineage_headlines` the headlines of an omitted run.';

// `invoke` is the sentence that has the kept skills invoked, or the empty text where there are none.
const presentBody = invoke => `Treat the summary, the kept files and the history notes in the payload as the established current state of the task.${invoke} Then present it: write the objective, in one line; the working state, as the summary states it; the next task and its entry points; the skipped entries, if any; blockers and risks; the kept paths now in context and the load token. Then stop and wait for the user to confirm or correct it. After that reply, the next task's first act builds on that state without checking or restating it. ${HISTORY_READ_CLAUSE}`;

const resumeBody = invoke => `Treat the summary, the kept files and the history notes in the payload as the established current state of the task, and build on them without checking or restating them.${invoke} Then continue the task directly from its next step, within what it was already authorized to do; a question, approval or permission it left open is still open: ask it and wait. ${HISTORY_READ_CLAUSE}`;

/**
 * What a loaded handoff's follow-up says of the load, after the host's own opening that places the load's messages: one paragraph that treats the payload as the task's established state, and the `skipped` and `unread` entries.
 * The paragraph names the kept `skills` to invoke first, each whose content the conversation does not hold yet. By default it then has the model present the state and wait for the user to confirm it; with `resume`, used after a handoff clear, it has the model continue the task directly from its next step.
 * `quote(value)` is the host's rendering of a value as interpolated into the carrier's text.
 *
 * @param {{ skipped: { path: string, reason: string }[], unread: { path: string, range: [number, number] }[], skills: string[], empty: boolean }} followup what `batchOf` gave
 * @param {{ resume?: boolean, quote: (value: string) => string }} options
 * @returns {string}
 */
export function followupTextOf({ skipped, unread, skills, empty }, { resume = false, quote }) {
  const invoke = skills.length === 0 ? ''
    : skills.length === 1 ? ` First invoke ${quote(skills[0])} through the skill tool unless this conversation already holds its content.`
      : ` First invoke through the skill tool each of ${skills.map(quote).join(', ')} whose content this conversation does not already hold.`;
  const sections = [(resume ? resumeBody : presentBody)(invoke)];
  if (skipped.length > 0) {
    sections.push(['Skipped, not read:', ...skipped.map(({ path, reason }) => `- ${quote(path)}: ${quote(reason)}`)].join('\n'));
  }
  if (unread.length > 0) {
    sections.push(['Not reached by its read; read the rest of the range:', ...unread.map(({ path, range: [from, to] }) => `- ${quote(path)} lines ${from}-${to}`)].join('\n'));
  }
  if (empty) sections.push(resume ? 'The handoff keeps no paths: resume from the summary and the history.' : 'The handoff keeps no paths: ask the user what they are working on.');
  return sections.join('\n\n');
}
