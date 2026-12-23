// lib/turn-tool-recovery.js — Recovery sentences for the turn read tools.
//
// TOOL SIDE ONLY. The HTTP shapes carry no extra fields. These augmenters therefore run in lib/turn-read-service.js and in
// each host's load path — index.js's load handler and dsh/src/tools.js's createHandoffDelivery, which the DSH commands call,
// through withLoadRecovery, and owner.js's stage through withPayloadRecovery — never inside a route. The consumer is an LLM reading text, which is why the payload is a sentence rather than a
// code or a boolean.
//
// Some shapes are absent on purpose. A `k` that breaks the grammar or names a position the lineage lacks fails the
// same way on every retry, and every failure of `history_notes`, `history_grep`, `history_locate` and `history_topics` is a sentence of facts, so each is
// thrown with the sentence as the message
// rather than given a wire name; the SDK returns a thrown handler error as { content: [{ text: err.message }], isError: true }.
// A recovery sentence states what to do next and the mechanism that makes it the right move. A bare
// prohibition names the action into the frame and makes it more available.
import { formatAddress, formatBlockRange } from './history-range.js';
import { HISTORY_QUERY_LITERALS } from './turn-history-budget.js';

// The one sentence every read of a lineage answers with when the session holds no delivered handoff: the notes, the search, the locate and a folder alone throw it, and the headlines carry it as their recovery.
export const NO_HANDOFF_MESSAGE = 'No handoff is loaded in this session, so there is no lineage to read. '
  + 'history_topics finds what earlier sessions of this project settled: pass the words of the matter as query.';

export const NO_HANDOFF_LOADED = Object.freeze({ error: 'no_handoff_loaded', recovery: NO_HANDOFF_MESSAGE });

// The failures of the history tools, each a sentence of facts. The label and the row are the ones the caller wrote, the count
// and the span those the lineage and the log hold.
export const HISTORY_UNREADABLE_MESSAGE = 'The history could not be read this time; each call reads the store and the logs afresh.';

export const labelOutOfRangeMessage = ({ label, count }) => `${label} is not in this lineage; its sessions are S1 to S${count}.`;

export const rowUnplacedMessage = ({ label, row, covers }) => `${formatAddress(label, row)} belongs to no session of this lineage`
  + `${covers ? `; ${label} covers ${formatBlockRange(label, covers.from, covers.to)}` : ''}.`;

// What a `range` that is no History Range fails with in a host that checks the parameter itself.
export const INVALID_RANGE_MESSAGE = 'range must be S{k}, S{k}:{n} or S{k}:{a}-{b}, as in S7:7520-7671, or two of those joined by a dash, each carrying its own S{k}, as in S2:880-S6:4063 or S2-S6. '
  + 'Row numbers are always written after an S{k}:, and a range that runs to the newest session ends on that session\'s label.';

// What a `q` that is no query fails with where `history_grep` and `history_locate` are called: too few or too many literals, a
// blank one, one that would not print whole on a row. The limit is `HISTORY_QUERY_LITERALS`.
export const HISTORY_QUERY_MESSAGE = `q takes 1 to ${HISTORY_QUERY_LITERALS} literals, none blank, each short enough to print whole on one row.`;

// What a `topic` that no row of the caller's project holds fails with: the topic as the caller wrote it.
export const topicNotFoundMessage = ({ topic }) => `${topic} is not a topic of this project; history_topics finds topics by query.`;

export const TOPICS_EXCLUSIVE_MESSAGE = 'Pass topic, query or folder; only folder and query go together.';

// What a `query` of `history_topics` that is no query fails with: too few or too many words, a blank one, one that would not print whole on a row.
export const TOPICS_QUERY_MESSAGE = `query takes 1 to ${HISTORY_QUERY_LITERALS} words or phrases, none blank, each short enough to print whole on one row.`;

// What a `folder` that is no folder of this load fails with: the handle as the caller wrote it.
export const folderNotFoundMessage = ({ folder }) => `${folder} is not a folder of this load; folders are the lines ending in / that the load page and history_topics print.`;

// What a folder-only call fails with when the loaded directory cannot be laid out.
export const FOLDERS_UNLISTED_MESSAGE = 'The folders could not be listed this time; history_topics finds topics by query.';

// What a `folder` given with a `query` fails with where the tree of that query has no such folder now: the handle as the caller wrote it.
export const queryFolderNotFoundMessage = ({ folder }) => `${folder} is not a folder of this query now; pass the query alone to list its folders again.`;

// What a `history_topics` call with a `query` fails with where the pages of the topics the query matches could not be laid out.
export const QUERY_UNLISTED_MESSAGE = 'The topics this query matches could not be listed this time; pass other words.';

// One sentence for both ways a `k` can be unusable, since the fix is the same: take the positions from the
// labels the load reply's lineage carries. It holds no double quote, which the SDK would escape when it
// wraps this text in a schema failure.
export const UNUSABLE_POSITIONS_MESSAGE = 'k must be positions of this lineage: numbers and closed ranges separated '
  + 'by commas, such as 3, 2-5 or 1,4-6, with no spaces and no S prefix, and each number must name a session that '
  + 'has a headline. Take them from the labels of the load reply\'s lineage, where S2-S5 is 2-5.';

export function withHeadlinesRecovery(result) {
  if (result?.error === 'lineage_headlines_unavailable') {
    return { ...result, recovery: 'Call lineage_headlines again; it reads the store afresh on every call.' };
  }
  return result;
}

// The sentences of a loaded handoff's payload.
export function withPayloadRecovery(result) {
  if (result?.history_notes_error) {
    return { ...result, recovery: 'The handoff loaded without its notes and its lineage headlines; the rest of this '
      + 'response is complete. Call history_notes to read the notes.' };
  }
  if (result?.lineage?.some((entry) => entry.omitted)) {
    return { ...result, recovery: 'The older sessions of the lineage are collapsed into runs marked omitted, each run '
      + 'labelled by its first and last session. lineage_headlines reads the headlines of a run when the next task '
      + 'or what is already in context needs them: pass the run\'s numbers as k, where S2-S5 is 2-5.' };
  }
  return result;
}

// The sentence of a delivery that could not be recorded, which names the `load_handoff` tool.
export function withDeliveryRecovery(result) {
  if (result?.error === 'handoff_delivery_unavailable') {
    return { ...result, recovery: 'The delivery record could not be written, so this response carries no content. '
      + 'Call load_handoff again with the same token once the store is writable.' };
  }
  return result;
}

export function withLoadRecovery(result) {
  return result?.error === 'handoff_delivery_unavailable' ? withDeliveryRecovery(result) : withPayloadRecovery(result);
}
