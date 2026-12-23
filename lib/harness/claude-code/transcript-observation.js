// lib/harness/claude-code/transcript-observation.js — Claude Code Transcript Observation.
// The only implementation of native row decoding, content-block atomization, topology, canonical-path
// selection, and source identity. Byte offsets stay Source cursor state and never reach an observation;
// downstream Measurement and Dialogue consume normalized observation batches only.
//
// The facts of an automatic handoff that are no content ride beside the content as observations of their own (`lib/handoff-facts.js`):
// the execution a proposed call is, which Claude Code logs on the proposal's row, the answer its result gives it, what a user row or a note
// of this plugin is to a handoff as an input, and an SW Record. The reducer states them in its batches, and each reading of the log takes its
// own part: `measurementBatchesOf` none, `historyBatchesOf` the ones that mark a frame, which `lib/member-rows.js` reads off the entry's.
// The notes of this plugin are read only off the copy the model was sent (`markers.js`), once per `rowUuid` in an epoch: the entry's and the
// payload's state an input source, and a kept read's gives the replayed call and result of a read.

import { INPUT_SOURCE, INPUT_SOURCES, SW_RECORD, TOOL_ANSWER, TOOL_EXECUTION, isFactObservation } from '../../handoff-facts.js';
import { ENTRY_FRAME_KIND, HANDOFF_FRAME, REPLAY_FRAME, handoffFrameKindOf } from '../../member-rows.js';
import { PLUGIN_ID } from '../../plugin-id.js';
import { isRecord } from '../../auto-handoff/record.js';
import { ENTRY_NOTE, LOAD_READ_NOTE, PAYLOAD_NOTE, RECORD_ROW, isNoteData, ownToolNameOf } from './markers.js';
import { claudeCodeToolEvidenceProfile } from './tool-evidence-profile.js';

const NATIVE_MESSAGE_NAMESPACE = 'cc:message:';
const ROW_MESSAGE_NAMESPACE = 'cc:row:';
const KNOWN_USAGE_FIELDS = ['input_tokens', 'output_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens'];
const TASK_NOTIFICATION_TAG = '<task-notification>';
const LF = 0x0a;
const CR = 0x0d;

// Transcripts carry ISO-8601 timestamps while every consumer compares and stores integers, so the
// epoch conversion happens once here. Unparseable input yields null, never NaN.
function normalizeTimestamp(value) {
  if (value == null) return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? null : parsed;
}

// --- Byte-safe row reader ---

// Locates LF in the Buffer and decodes only each complete row's byte slice, so a huge row is never
// string-converted twice. `baseOffset` is the absolute Source position of `buffer[0]`, making the
// returned cursor absolute. `maxBytes` is a hard bound: bytes beyond it are not scanned, so a budget
// that lands inside a multi-byte code point commits nothing rather than decoding a replacement
// character. `sourceOrdinal` seeds the physical row number the way `grep -n` numbers it, and every
// physical row consumes one whether or not it parses. `atEof` is the sealed-Source flag; only then does
// a trailing row without LF count as complete.
export function readClaudeCodeRows(buffer, {
  baseOffset = 0,
  sourceOrdinal = 1,
  maxBytes = buffer.length,
  atEof = false,
} = {}) {
  const rows = [];
  const limit = Math.min(buffer.length, maxBytes);
  let byte = 0;
  let ordinal = sourceOrdinal;

  while (byte < limit) {
    const lf = buffer.indexOf(LF, byte);
    if (lf === -1 || lf >= limit) break;
    let contentEnd = lf;
    if (contentEnd > byte && buffer[contentEnd - 1] === CR) contentEnd--; // CRLF
    const row = decodeRow(buffer, byte, contentEnd, lf + 1, baseOffset, ordinal);
    if (row) rows.push(row);
    ordinal++;
    byte = lf + 1;
  }

  if (atEof && byte < limit) {
    const row = decodeRow(buffer, byte, limit, limit, baseOffset, ordinal);
    if (row) rows.push(row);
    ordinal++;
    byte = limit;
  }

  return { rows, nextOffset: baseOffset + byte, nextSourceOrdinal: ordinal };
}

function decodeRow(buffer, contentStart, contentEnd, byteEnd, baseOffset, ordinal) {
  let entry;
  try { entry = JSON.parse(buffer.toString('utf8', contentStart, contentEnd)); }
  catch { return null; }
  // A row that is valid JSON but not an object carries no native fields; it consumes its ordinal and
  // committed bytes like any other unusable row.
  if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) return null;
  return {
    entry,
    sourceOrdinal: ordinal,
    sourceEntryId: typeof entry.uuid === 'string' ? entry.uuid : null,
    timestamp: normalizeTimestamp(entry.timestamp),
    byteStart: baseOffset + contentStart,
    byteEnd: baseOffset + byteEnd,
  };
}

// --- Native usage normalization ---

function cacheCreationTotal(usage) {
  const cc = usage.cache_creation;
  if (cc && typeof cc === 'object') {
    return (cc.ephemeral_5m_input_tokens || 0) + (cc.ephemeral_1h_input_tokens || 0);
  }
  return usage.cache_creation_input_tokens || 0;
}

// The single field-reading layer for Claude Code token facts. Unknown members are tolerated; an
// explicitly null KNOWN member means the row's usage is not readable at all. A `<synthetic>` model or
// four zero buckets is an aborted-turn artifact rather than a measured call, and admitting it would
// report a context stock of zero. Zero cache read alone stays admissible: a cold start or resume
// legitimately carries its whole prompt as uncached input.
// Module-private: the observation Interface is the only way in, so no other layer can read a raw usage
// field without going through here.
function normalizeClaudeCodeUsage(entry) {
  if (!entry || entry.type !== 'assistant') return null;
  const message = entry.message;
  if (!message || !message.usage || typeof message.usage !== 'object') return null;
  const usage = message.usage;
  if (KNOWN_USAGE_FIELDS.some(field => usage[field] === null)) return null;
  const input = usage.input_tokens || 0;
  const output = usage.output_tokens || 0;
  const cacheRead = usage.cache_read_input_tokens || 0;
  const cacheWrite = cacheCreationTotal(usage);
  if (message.model === '<synthetic>' || (input === 0 && output === 0 && cacheRead === 0 && cacheWrite === 0)) {
    return null;
  }
  return { input, output, cacheRead, cacheWrite };
}

// Concatenated text of a harness-injected Skill content row, in native block order.
function extractSkillText(entry) {
  const content = entry.message?.content;
  if (!Array.isArray(content)) return null;
  let text = '';
  for (const block of content) {
    if (block?.type === 'text' && typeof block.text === 'string') text += block.text;
  }
  return text || null;
}

function isTaskNotificationRow(entry) {
  return entry.type === 'user'
    && typeof entry.message?.content === 'string'
    && entry.message.content.trimStart().startsWith(TASK_NOTIFICATION_TAG);
}

// The row a compaction writes where it replaced the context with a summary.
const isCompactBoundary = entry => entry.type === 'system' && entry.subtype === 'compact_boundary';

function carriesToolResult(entry) {
  const content = entry.message?.content;
  return Array.isArray(content) && content.some(block => block?.type === 'tool_result');
}

// The reply a row is a block of: Claude Code writes one reply as a row per block under the message's native id. Null for a row of none.
function replyOf(entry) {
  const id = entry.type === 'assistant' ? entry.message?.id : null;
  return typeof id === 'string' && id !== '' ? id : null;
}

// A main-chain human turn: a `user` row carrying a genuine human message. Every other `user` row is the
// harness feeding something back into the same turn, so each exclusion below names one such producer —
// a sub-agent conversation, injected Skill content, a native compact summary, a sub-agent completion
// notice, or a tool result the model's own turn is waiting on. Real human input is a string content or
// a content array with no tool result in it.
function isClaudeCodeUserTurnBoundary(entry) {
  if (!entry || entry.type !== 'user') return false;
  if (entry.isSidechain === true) return false;
  if (entry.isMeta === true) return false;
  if (entry.isCompactSummary === true) return false;
  const message = entry.message;
  if (!message) return false;
  const content = message.content;
  if (typeof content === 'string') return !isTaskNotificationRow(entry);
  if (Array.isArray(content)) return !content.some(block => block && block.type === 'tool_result');
  return false;
}

// --- Topology ---

// `writeOrder` is the physical order of the ids indexed here, and every leaf rule below reads it: the
// order a row was written in is the only evidence of which sibling continues the conversation.
function createTopology() {
  return {
    parentById: new Map(),
    childrenById: new Map(),
    roots: [],
    writeOrder: [],
    activeLeafId: null,
    leaves: [],
    replyRows: new Map(),
    resultIds: new Set(),
    boundaryIds: new Set(),
  };
}

function indexTopologyRow(topology, row) {
  const id = row.sourceEntryId;
  if (id === null) return;
  const parent = row.entry.parentUuid ?? null;
  topology.parentById.set(id, parent);
  if (parent) {
    let children = topology.childrenById.get(parent);
    if (!children) { children = new Set(); topology.childrenById.set(parent, children); }
    children.add(id);
  } else if (!topology.roots.includes(id)) {
    topology.roots.push(id);
  }
  topology.writeOrder.push(id);
  const reply = replyOf(row.entry);
  if (reply !== null) {
    let ids = topology.replyRows.get(reply);
    if (!ids) { ids = []; topology.replyRows.set(reply, ids); }
    ids.push(id);
  }
  if (carriesToolResult(row.entry)) topology.resultIds.add(id);
  if (isCompactBoundary(row.entry)) topology.boundaryIds.add(id);
}

// The newest write in one root's subtree. Append-only ordering guarantees a child follows its parent
// but says nothing about which SIBLING continues the conversation: a tool result is parented to the row
// carrying its tool use, so with parallel calls the last-added child of a fork is routinely a one-row
// stub while the continuation is an earlier sibling. Collecting the subtree and then taking its newest
// physical write lands on the live branch by construction.
function newestWriteInSubtree(topology, rootId) {
  const subtree = new Set();
  const stack = [rootId];
  while (stack.length > 0) {
    const id = stack.pop();
    if (subtree.has(id)) continue;
    subtree.add(id);
    const children = topology.childrenById.get(id);
    if (children) for (const child of children) stack.push(child);
  }
  let leaf = rootId;
  for (const id of topology.writeOrder) if (subtree.has(id)) leaf = id;
  return leaf;
}

// Root-to-leaf ids of one canonical branch. A reused id can make the parent edges cyclic, so the walk
// stops on revisiting an id and the path it returns may then omit its root.
function canonicalPath(topology, leafId) {
  const seen = new Set();
  const reversed = [];
  let current = leafId;
  while (current != null) {
    if (seen.has(current)) break;
    seen.add(current);
    reversed.push(current);
    current = topology.parentById.get(current) ?? null;
  }
  return reversed.reverse();
}

// One canonical branch per root up to the live one, in source order. The live root is the one whose
// subtree holds the Source's newest write; a root after it is one a rewind moved the conversation off, so
// its branch is history the live conversation abandoned and folding its calls would report steps nothing
// was spent on. The canonical ids are the union up to there and `leaves` each branch's leaf. The newest write can be an island,
// in no root's subtree at all; locating then fails and the last root stands in, which is the behavior this rule replaces.
function resolveCanonical(topology) {
  const leafByRoot = topology.roots.map(rootId => newestWriteInSubtree(topology, rootId));
  const newestId = topology.writeOrder[topology.writeOrder.length - 1];
  let liveIndex = topology.roots.length - 1;
  for (let index = 0; index < leafByRoot.length; index++) {
    if (leafByRoot[index] === newestId) liveIndex = index;
  }

  const leaves = leafByRoot.slice(0, liveIndex + 1);
  const canonicalIds = new Set();
  let activeLeafId = null;
  let activePath = [];
  // The live root is the last one this loop reaches, so the branch left in hand when it ends is the active
  // one. A Source with no root at all leaves both at their starting values.
  for (const leaf of leaves) {
    activeLeafId = leaf;
    activePath = canonicalPath(topology, leaf);
    for (const id of activePath) canonicalIds.add(id);
  }
  return { canonicalIds, leaves, activeLeafId, activePath };
}

// The ids the reducer observes: the one set a row's observation, the withdrawal of a delivered branch and the readmission of a row
// withheld are all judged by. It widens the canonical union, a row on no canonical branch being observed only as
// - a row of a reply that has a row in the union: the calls of one reply in parallel are rows of one chain, their results hang from their
//   own calls' rows and the chain goes on from whichever result landed last, so it passes some of those calls by;
// - a tool result under a row of the union or of such a reply;
// - a compaction's boundary row, wherever its branch stands: the rows written after a compaction can hang off a row ahead of it, which
//   leaves the boundary on an abandoned branch while the context was compacted all the same.
// A rewound branch begins at a human row, never inside a reply or at a result, so what a rewind drops stays out with its branch
// (test/claude-code.transcript-observation.test.js `stay out with its branch`).
function observedIds(topology, canonicalIds) {
  const observed = new Set(canonicalIds);
  for (const ids of topology.replyRows.values()) {
    if (ids.some(id => canonicalIds.has(id))) for (const id of ids) observed.add(id);
  }
  for (const id of topology.resultIds) if (observed.has(topology.parentById.get(id))) observed.add(id);
  for (const id of topology.boundaryIds) observed.add(id);
  return observed;
}

// --- Normalized observations ---

function messageIdFor(row) {
  const nativeId = row.entry.message?.id;
  // A row-local key names one row and creates no cross-entry relationship, so it lives in its own
  // namespace: a native id that happens to read like an ordinal must not collide with it. Legacy
  // request identity is ignored — it groups retries, not logical messages.
  return typeof nativeId === 'string' && nativeId.length > 0
    ? NATIVE_MESSAGE_NAMESPACE + nativeId
    : ROW_MESSAGE_NAMESPACE + row.sourceOrdinal;
}

// A tool call id names one logical call, and an empty string names none: it is refused wherever a row
// supplies one, as a missing or non-string id is, so no projection sees a call without an identity.
function isToolCallId(value) {
  return typeof value === 'string' && value !== '';
}

// The frame a call's tool name gives its observation (`lib/member-rows.js`): a `load_handoff` call replays what a handoff
// stored, so it is no event of this session, and a skeleton or preparation call begins a handoff, whose `frameKind` says which. The log names an MCP
// tool by its qualified name, which each predicate takes by its end.
function frameOf(name) {
  if (typeof name !== 'string') return {};
  if (claudeCodeToolEvidenceProfile.isLoadHandoffTool(name)) return { frame: REPLAY_FRAME };
  const frameKind = handoffFrameKindOf(name);
  return frameKind === null ? {} : { frame: HANDOFF_FRAME, frameKind };
}

function nativeModelOf(entry) {
  const model = entry.message?.model;
  return typeof model === 'string' ? model : null;
}

// The text a plugin submitted as this plugin's own prompt: the host frames it in `message.content` and states it as submitted in
// `pluginPrompt.text`. Null for any other row, whatever its content reads like.
function ownPromptTextOf(entry) {
  const prompt = entry.pluginPrompt;
  return prompt?.name === PLUGIN_ID && typeof prompt.text === 'string' ? prompt.text : null;
}

function contentObservations(row, base, messageId) {
  const entry = row.entry;
  // A native compact summary is the harness restating the replaced prefix, not a human message. It is
  // suppressed here because this is the last layer holding the native marker — downstream sees normalized
  // observations only, so a text observation from this row would be indistinguishable from dialogue. The
  // row still takes its ordinal, still links the parent chain, and still opens an epoch when it is a root
  // with a call behind it.
  if (entry.isCompactSummary === true) return [];
  // Injected Skill content is harness evidence for the Skill call that produced it, never dialogue.
  if (entry.isMeta === true) {
    if (!isToolCallId(entry.sourceToolUseID)) return [];
    return [{
      type: 'skill-payload',
      toolUseId: entry.sourceToolUseID,
      text: extractSkillText(entry) ?? '',
      ...base,
      provenance: 'harness',
    }];
  }
  const role = entry.type === 'assistant' ? 'assistant' : entry.type === 'user' ? 'human' : null;
  if (role === null) return [];
  const submitted = role === 'human' ? ownPromptTextOf(entry) : null;
  if (submitted !== null) return [{ type: 'text', role, text: submitted, messageId, ...base, provenance: role }];
  const content = entry.message?.content;
  if (typeof content === 'string') {
    if (isTaskNotificationRow(entry)) {
      return [{ type: 'task-notification', text: content, ...base, provenance: 'harness' }];
    }
    return [{ type: 'text', role, text: content, messageId, ...base, provenance: role }];
  }
  if (!Array.isArray(content)) return [];

  const observations = [];
  for (const block of content) {
    if (!block) continue;
    // A text block with nothing in it says nothing about the conversation, so it is not a fact worth
    // reporting: a row whose blocks are all empty then reaches Dialogue as a row that contributed no body,
    // which is what keeps it distinguishable from a row that spoke. The suppression is per BLOCK — a
    // string `content` is the whole row's text, and an empty one is still that row's body.
    if (block.type === 'text' && typeof block.text === 'string') {
      if (block.text === '') continue;
      observations.push({ type: 'text', role, text: block.text, messageId, ...base, provenance: role });
    } else if (block.type === 'tool_use' && isToolCallId(block.id)) {
      observations.push({
        type: 'tool-use',
        messageId,
        model: nativeModelOf(entry),
        cwd: typeof entry.cwd === 'string' ? entry.cwd : null,
        toolUseId: block.id,
        name: block.name,
        input: block.input,
        ...base,
        provenance: 'assistant',
        ...frameOf(block.name),
      });
    } else if (block.type === 'tool_result' && isToolCallId(block.tool_use_id)) {
      observations.push({
        type: 'tool-result',
        toolUseId: block.tool_use_id,
        content: block.content,
        // An absent is_error stays distinct from a present false: the wire reports the native field.
        isError: block.is_error === undefined ? undefined : block.is_error === true,
        // The harness's own annotation of this result row, carried through uninterpreted — the tool-name
        // set is a product of local plugin configuration, so no tool name decides what it is. Present with
        // an absent `annotation` when the row carried none, which a consumer tells from no paired result
        // at all; the row's time is the observation's own `timestamp`.
        resultMeta: { annotation: entry.toolUseResult },
        ...base,
        provenance: 'harness',
      });
    }
  }
  return observations;
}

// A note of this plugin as the model was sent it, `{ name, data, rowUuid, text }`, or null for any other row. The queued copy of a note
// holds its text in `heldContent` under an empty `content` and is none.
function sentNoteOf(entry) {
  if (entry.type !== 'attachment' || entry.attachment?.type !== 'plugin_note') return null;
  const mark = entry.pluginRow;
  if (mark?.plugin !== PLUGIN_ID || !isNoteData(mark.name, mark.data)) return null;
  const { content, rowUuid } = entry.attachment;
  if (!isToolCallId(rowUuid) || !Array.isArray(content) || content.length === 0 || !content.every(part => typeof part === 'string')) return null;
  return { name: mark.name, data: mark.data, rowUuid, text: content.join('\n') };
}

const inputSource = (source, base) => ({ type: INPUT_SOURCE, source, ...base, provenance: 'harness' });

// What a sent note states. A kept read is the `read` of its file replayed, as a load's read message is on DSH, its call identity the
// note's `rowUuid` and its result the note's text, which Resource Attribution matches against the file.
function noteObservations({ name, data, rowUuid, text }, base, messageId) {
  if (name === ENTRY_NOTE) return [{ ...inputSource(INPUT_SOURCES.ENTRY, base), frame: HANDOFF_FRAME, frameKind: ENTRY_FRAME_KIND }];
  if (name === PAYLOAD_NOTE) return [inputSource(INPUT_SOURCES.PAYLOAD, base)];
  if (name !== LOAD_READ_NOTE) return [];
  return [
    {
      type: 'tool-use', messageId, model: null, cwd: null, toolUseId: rowUuid, name: 'read', input: { file_path: data.path },
      ...base, provenance: 'harness', frame: REPLAY_FRAME,
    },
    { type: 'tool-result', toolUseId: rowUuid, content: text, isError: false, resultMeta: { annotation: undefined }, ...base, provenance: 'harness' },
  ];
}

// The SW Record a `system` row of this plugin's record name holds, or null.
function swRecordOf(entry) {
  if (entry.type !== 'system' || entry.pluginRow?.plugin !== PLUGIN_ID || entry.pluginRow.name !== RECORD_ROW) return null;
  const { data } = entry.pluginRow;
  return isRecord(data) ? { name: data.name, v: data.v, data: data.data } : null;
}

// The execution and answer facts of a row's content, over what the epoch's rows before it proposed and answered: a proposal states the
// execution of its call, and a result answers the proposal of its call where the reducer observed one, until the call has one success.
function callFacts(contents, base, calls) {
  const facts = [];
  for (const observation of contents) {
    const { toolUseId } = observation;
    if (observation.type === 'tool-use' && observation.provenance === 'assistant') {
      if (!calls.proposedAt.has(toolUseId)) calls.proposedAt.set(toolUseId, base.sourceOrdinal);
      const name = typeof observation.name === 'string' ? ownToolNameOf(observation.name) : observation.name;
      facts.push({ type: TOOL_EXECUTION, toolUseId, name, ...base, provenance: 'harness' });
    } else if (observation.type === 'tool-result' && calls.proposedAt.has(toolUseId) && !calls.succeeded.has(toolUseId)) {
      const succeeded = observation.isError !== true;
      if (succeeded) calls.succeeded.add(toolUseId);
      facts.push({ type: TOOL_ANSWER, toolUseId, callSeqs: [calls.proposedAt.get(toolUseId)], succeeded, ...base, provenance: 'harness' });
    }
  }
  return facts;
}

// What the facts of an epoch's rows are read over: the row that proposed each call, the calls answered with success, and the notes read.
const epochCalls = () => ({ proposedAt: new Map(), succeeded: new Set(), notes: new Set() });

function observationsForRow(row, { epoch, calls }) {
  const base = {
    sourceOrdinal: row.sourceOrdinal,
    sourceEntryId: row.sourceEntryId,
    timestamp: row.timestamp,
  };
  const observations = [];
  if (epoch) observations.push({ type: 'epoch-boundary', ...base, provenance: 'harness' });
  const human = isClaudeCodeUserTurnBoundary(row.entry);
  if (human) observations.push({ type: 'turn-boundary', ...base, provenance: 'human' });
  const messageId = messageIdFor(row);
  const contents = contentObservations(row, base, messageId);
  observations.push(...contents);
  const note = sentNoteOf(row.entry);
  if (note !== null && !calls.notes.has(note.rowUuid)) {
    calls.notes.add(note.rowUuid);
    observations.push(...noteObservations(note, base, messageId));
  }
  const usage = normalizeClaudeCodeUsage(row.entry);
  if (usage) {
    observations.push({
      type: 'usage',
      messageId,
      model: nativeModelOf(row.entry),
      usage,
      ...base,
      provenance: 'assistant',
    });
  }
  observations.push(...callFacts(contents, base, calls));
  if (human) observations.push(inputSource(INPUT_SOURCES.USER, base));
  const record = swRecordOf(row.entry);
  if (record !== null) observations.push({ type: SW_RECORD, record, ...base, provenance: 'harness' });
  return observations;
}

// --- Reducer ---

const batchesKeeping = (batches, keeps) => batches.map(batch => batch.filter(keeps)).filter(batch => batch.length > 0);

/** The batches as the measurement and the surface take them: the content alone, a batch of facts alone gone. */
export const measurementBatchesOf = batches => batchesKeeping(batches, observation => !isFactObservation(observation));

/** The batches as a history reads them: the content, and the facts that mark a frame, which cut a member where no dialogue line comes of them. */
export const historyBatchesOf = batches => batchesKeeping(batches, observation => !isFactObservation(observation) || observation.frame !== undefined);

// Incremental and fresh reconstruction share this implementation and differ only in mutable state.
// `append` reports a stale branch instead of guessing: the caller rebuilds from the complete
// Source rather than patching a branch that is no longer canonical. Its batches hold the facts beside the content.
export function createClaudeCodeObservationReducer() {
  let topology = createTopology();
  let epochOpenedAt = new Set();
  let unobservedIds = new Set();
  let activePath = [];
  let firstUsageOrdinal = null;
  let calls = epochCalls();

  function append(rows) {
    const previousLeaves = topology.leaves;
    const kept = [];
    for (const row of rows) {
      // A sidechain row is an independent sub-agent context: it produces no observation and its ids
      // must not reach topology, where they would move the active leaf off the main chain.
      if (row.entry.isSidechain === true) continue;
      indexTopologyRow(topology, row);
      kept.push(row);
    }

    const resolved = resolveCanonical(topology);
    topology.activeLeafId = resolved.activeLeafId;
    topology.leaves = resolved.leaves;
    activePath = resolved.activePath;
    const observed = observedIds(topology, resolved.canonicalIds);

    // The observed set answers this the same way it answers which new rows are observed, and what it is asked about is the leaf of
    // every branch the previous advance resolved, not the live one's alone: a rewind under an earlier root can leave the live leaf
    // where it stood. A leaf still in the set is still observed, so a compact's own root is appended beside what the caller holds. A
    // leaf fallen out of the set was abandoned by this advance, whatever else the advance did, so the branch goes back.
    if (previousLeaves.some(id => !observed.has(id))) {
      return { batches: [], staleBranch: true };
    }
    // The set moves both ways, so the same question is asked of the rows this reducer withheld. One of them
    // back inside it is a row a whole-Source read observes and the caller never received, and its own row is
    // in no later advance to carry the epoch a readmitted root owes. Withholding is not undoable in place,
    // so readmission goes back for the same reason abandonment does.
    for (const id of unobservedIds) {
      if (observed.has(id)) return { batches: [], staleBranch: true };
    }

    const batches = [];
    for (const row of kept) {
      const id = row.sourceEntryId;
      // Carrying a call is a property of the ROW, so it is read ahead of the acceptance filter below: which
      // branch is canonical changes as the Source grows, and a judgment that depended on it would answer one
      // way for a Source read in chunks and another for the same Source read whole — which is also the answer
      // a rebuild takes.
      if (firstUsageOrdinal === null && normalizeClaudeCodeUsage(row.entry) !== null) {
        firstUsageOrdinal = row.sourceOrdinal;
      }
      if (id !== null && !observed.has(id)) {
        unobservedIds.add(id);
        continue;
      }
      const nonFirstRoot = id !== null && topology.roots.indexOf(id) > 0;
      // A root the harness writes before the Source's first call belongs to the session-start preamble, so it
      // starts nothing the origin did not already start. The first call's own row is not before itself, so a
      // root that carries it opens: a missed reset carries the anchor across a real reset, while a boundary
      // opened without one only misnumbers a segment.
      const atOrAfterFirstUsage = firstUsageOrdinal !== null && row.sourceOrdinal >= firstUsageOrdinal;
      // A compaction's boundary opens an epoch wherever it stands, ahead of the first call included.
      const epoch = (isCompactBoundary(row.entry) || (nonFirstRoot && atOrAfterFirstUsage)) && !epochOpenedAt.has(id);
      if (epoch) {
        epochOpenedAt.add(id);
        calls = epochCalls();
      }
      const observations = observationsForRow(row, { epoch, calls });
      if (observations.length > 0) batches.push(observations);
    }
    return { batches, staleBranch: false };
  }

  function snapshot() {
    return {
      activeLeafId: topology.activeLeafId,
      activePath: activePath.slice(),
      roots: topology.roots.slice(),
    };
  }

  return { append, snapshot };
}

// One complete canonical multi-epoch reduction of already-read rows, the history's reading (`historyBatchesOf`): the history layer cuts a
// member by the first observation later than its creation, and a fact that stood among the rows would move the addresses behind it. Same rows
// produce the same ordered batches here and through an incremental reducer.
export function reduceClaudeCodeSnapshot(rows) {
  const reducer = createClaudeCodeObservationReducer();
  const batches = historyBatchesOf(reducer.append(rows).batches);
  const { activeLeafId, activePath } = reducer.snapshot();
  return { batches, observations: batches.flat(), activeLeafId, activePath };
}
