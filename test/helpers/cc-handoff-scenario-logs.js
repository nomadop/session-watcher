// test/helpers/cc-handoff-scenario-logs.js — the Claude Code transcript of each scenario of the handoff table (`handoff-scenarios.js`) its translation
// test runs: the rows the host writes where the scenario's facts stand, under the scenario's id.
// A row lists the scenario seqs whose facts it states, and the line it stands at is the seq the reading gives it: Claude Code logs a call's
// proposal and its execution on one row, so a row of a shared scenario states both, and a row of a `cc` scenario states the line it is. A seq
// a record names (the reminder a verdict answers) is the line of the row that states it. A row chains to the row ahead of it unless it names
// the line of its parent.
import assert from 'node:assert/strict';

import { CALL_RECORD, recordOf, WALLET_ALERT_RECORD } from '../../lib/auto-handoff/record.js';
import { ENTRY_NOTE, LOAD_READ_NOTE, MARK_DATA, NOTE_VERSION, PAYLOAD_NOTE } from '../../lib/harness/claude-code/markers.js';
import { loadedLead } from '../../lib/loaded-lead.js';
import { PREPARE_HANDOFF_TOOL, TURN_SKELETON_TOOL } from '../../lib/member-rows.js';
import { KEPT_READ, NOT_READY_REPLY, READY_REPLY, readyReply } from './handoff-scenarios.js';
import {
  assistantObservation, assistantToolUse, compactSummary, pluginPromptRow, queuedNote, recordRow, sentNote, toolResult, ts, usage, userMessage,
} from './transcript-fixtures.js';

const OWN = 'mcp__session-watcher__';

const ask = (seqs, extra = {}) => ({ seqs, ...extra, make: ({ uuid, parentUuid }) => userMessage({ uuid, parentUuid, text: 'Where is parse defined?', timestamp: ts(1) }) });
const say = (seqs, { usage: counts, ...extra } = {}) => ({ seqs, ...extra, make: ({ uuid, parentUuid }) => assistantObservation({
  uuid, parentUuid, messageId: `msg-${uuid}`, blocks: [{ type: 'text', text: 'In src/parse.js.' }], usage: counts, timestamp: ts(2),
}) });
const call = (seqs, toolUseId, name, { messageId = `msg-${toolUseId}`, ...extra } = {}) => ({
  seqs, toolUseId, ...extra,
  make: ({ uuid, parentUuid }) => assistantToolUse({ uuid, parentUuid, messageId, toolUseId, name: `${OWN}${name}`, input: {}, timestamp: ts(3) }),
});
const result = (seqs, toolUseId, content, extra = {}) => ({
  seqs, toolUseId, ...extra,
  make: ({ uuid, parentUuid }) => toolResult({ uuid, parentUuid, toolUseId, content, timestamp: ts(4) }),
});
const record = (seqs, name, dataOf, extra = {}) => ({
  seqs, ...extra,
  make: ({ uuid, parentUuid, lineOf }) => recordRow({ uuid, parentUuid, data: recordOf(name, dataOf(lineOf)), timestamp: ts(5) }),
});
const reminder = (seqs, { epoch = 0 } = {}) => record(seqs, WALLET_ALERT_RECORD, () => ({ epoch, lap: 3, lamp: 'red' }));
const verdict = (seqs, decision, alert = 1) => record(seqs, CALL_RECORD, lineOf => ({ purpose: 'handoff-gate', gateVerdict: { alertSeq: lineOf(alert), decision } }));
const note = (seqs, name, { rowUuid, ...extra } = {}) => ({
  seqs, ...extra,
  make: ({ uuid, parentUuid }) => sentNote({ rowUuid: rowUuid ?? uuid, uuid, parentUuid, name, data: MARK_DATA, text: 'Prepare the handoff.', timestamp: ts(6) }),
});
const entry = (seqs, extra) => note(seqs, ENTRY_NOTE, extra);
const payload = seqs => note(seqs, PAYLOAD_NOTE);
const queuedEntry = rowUuid => ({ seqs: [], make: ({ uuid, parentUuid }) => queuedNote({ rowUuid, uuid, parentUuid, name: ENTRY_NOTE, data: MARK_DATA, text: 'Prepare the handoff.', timestamp: ts(6) }) });
// What a stop point leaves at the head of the session it switched into, as CC 2.1.354 writes it: the host's notice of the clear, the queued
// copy of the note `session.load` wrote, which the host keeps no mark of, and of a kept read appended behind it with this plugin's mark, the
// prompt the plugin submitted, a second notice, and the copies of the two notes the model was sent, each under its `rowUuid`.
const LOADED = { rowUuid: 'load-note', text: 'The loaded handoff.', timestamp: ts(1) };
const keptReadNote = rowUuid => ({ rowUuid, name: LOAD_READ_NOTE, data: { v: NOTE_VERSION, path: '/repo/src/a.js' }, text: KEPT_READ, timestamp: ts(1) });
const notice = () => ({ seqs: [], make: ({ uuid, parentUuid }) => ({
  type: 'system', subtype: 'informational', uuid, parentUuid, isSidechain: false, isMeta: false, level: 'notice', content: 'session-watcher: notice', timestamp: ts(1),
}) });
const queuedLoadedNote = () => ({ seqs: [], make: ({ parentUuid }) => queuedNote({ ...LOADED, parentUuid }) });
const queuedKeptRead = rowUuid => ({ seqs: [], make: ({ parentUuid }) => queuedNote({ ...keptReadNote(rowUuid), parentUuid }) });
// The note states no fact: its seq is what a checkpoint ahead of the sent copies stops before.
const loadedNote = seqs => ({ seqs, make: ({ parentUuid }) => sentNote({ ...LOADED, parentUuid }) });
const keptRead = (seqs, toolUseId) => ({ seqs, toolUseId, make: ({ parentUuid }) => sentNote({ ...keptReadNote(toolUseId), parentUuid }) });
const resuming = seqs => ({ seqs, make: ({ uuid, parentUuid }) => pluginPromptRow({ uuid, parentUuid, text: `${loadedLead('amber-falcon')} Continue.`, timestamp: ts(2) }) });
// A compaction's two rows: the boundary, a root of its own that states the new epoch, and the summary under it, which states nothing.
const compaction = seqs => [
  { seqs, parent: null, make: ({ uuid }) => ({
    type: 'system', subtype: 'compact_boundary', uuid, parentUuid: null, isSidechain: false, content: 'Conversation compacted', timestamp: ts(7),
  }) },
  { seqs: [], make: ({ uuid, parentUuid }) => ({ ...compactSummary({ uuid, timestamp: ts(7) }), parentUuid }) },
];
const sidechain = row => ({ ...row, seqs: [], make: context => ({ ...row.make(context), isSidechain: true }) });
// A `/resume` of the session writes rows with no `uuid` behind the turn's last one.
const bookkeeping = type => ({ seqs: [], parent: null, make: () => ({ type, timestamp: ts(8) }) });
const turnEnd = (extra = {}) => ({ seqs: [], ...extra, make: ({ uuid, parentUuid }) => ({ type: 'system', subtype: 'turn_duration', uuid, parentUuid, isSidechain: false, timestamp: ts(8) }) });

// One call of the table's `callAt`: the proposal and execution row and the result row.
const exchange = (proposal, execution, answer, name, { id, turn = 1, content }) => {
  const toolUseId = `${turn}:1:${id}`;
  return [call([proposal, execution], toolUseId, name), result([answer], toolUseId, content)];
};
const skeleton = (proposal, execution, answer) => exchange(proposal, execution, answer, TURN_SKELETON_TOOL, { id: 'skeleton-1', content: '{"turns":[]}' });
// The host answers a Mod tool with content blocks.
const prepare = (proposal, execution, answer, { id = 'prepare-1', turn, text = READY_REPLY } = {}) =>
  exchange(proposal, execution, answer, PREPARE_HANDOFF_TOOL, { id, turn, content: [{ type: 'text', text }] });

const judged = () => [ask([0]), reminder([1]), verdict([2], 'HANDOFF')];
const entered = () => [...judged(), entry([3])];
// The same in a `cc` scenario, whose seqs are its lines.
const ccJudged = () => [ask([1]), reminder([2]), verdict([3], 'HANDOFF', 2)];
const ccPrepared = () => [...ccJudged(), entry([4]), ...prepare(5, 5, 6)];

/**
 * A scenario's transcript: `rows` in order; `nodes`, keyed by a checkpoint's `at`, where the members differ from the lines of the scenario's
 * surface; `replaces` the lines whose advance withdraws what the ones ahead of it gave.
 */
export const NATIVE = {
  'no-reminder': { rows: [ask([1]), say([3])] },
  'new-epoch-clears': { rows: [...judged(), ...compaction([3])] },
  'continue-verdict': { rows: [ask([0]), reminder([1]), verdict([2], 'CONTINUE')] },
  'handoff-to-entry': { rows: entered() },
  'entry-not-admitted': { rows: [...judged(), say([3]), entry([4])] },
  'user-after-entry': { rows: [...entered(), ask([4]), ...prepare(5, 6, 7)] },
  'payload-after-entry': { rows: [...entered(), ...prepare(4, 5, 6), payload([7])] },
  'prepare-without-skeleton': { rows: [...entered(), ...prepare(4, 5, 6)] },
  'paused-not-ready': { rows: [...entered(), ...skeleton(4, 5, 6), ...prepare(7, 8, 9, { text: NOT_READY_REPLY })] },
  'ready-refuses-tools': { rows: [...entered(), ...skeleton(4, 5, 6), ...prepare(7, 8, 9)] },
  'ready-revised': { rows: [...entered(), ...skeleton(4, 5, 6), ...prepare(7, 8, 9), ...prepare(10, 11, 12, { id: 'prepare-2', turn: 2 })] },
  'pause-over-verdict': { rows: [...judged(), ...skeleton(3, 4, 5), reminder([6]), verdict([7], 'CONTINUE', 6)] },
  // The two calls of one reply are two rows of one chain, and the first call's result lands last, so the chain leaves the second call's
  // row and its result.
  'pause-at-earliest-call': {
    rows: [
      ask([0]),
      call([1, 2], '1:1:skeleton-1', TURN_SKELETON_TOOL, { messageId: 'msg-reply' }),
      call([1, 3], '1:1:skeleton-2', TURN_SKELETON_TOOL, { messageId: 'msg-reply' }),
      result([4], '1:1:skeleton-2', '{}'),
      result([5], '1:1:skeleton-1', '{}', { parent: 2 }),
    ],
    nodes: { 5: [1, 2, 5] },
  },
  'gate-call-failed': { rows: [ask([0]), reminder([1])] },
  'late-reminder-keeps-its-epoch': { rows: [ask([0]), ...compaction([1]), reminder([2])] },
  'stop-lands-verdict-without-entry': { rows: [...judged(), ask([3])] },
  'pause-skipped-asked-once': { rows: [...entered(), ...skeleton(4, 5, 6)] },
  'delivery-closes-ready': { rows: [...entered(), ...skeleton(4, 5, 6), ...prepare(7, 8, 9), ask([10]), ask([11])] },
  'delivered-later-prepare-not-revived': {
    rows: [...entered(), ...prepare(4, 5, 6), ...prepare(7, 8, 9, { id: 'prepare-2', turn: 2, text: readyReply('bright-heron') }), ask([10])],
  },
  'delivery-unreadable': { rows: [...entered(), ...prepare(4, 5, 6), ask([7])] },
  'runtime-none-stops-auto-handoff': {
    rows: [...entered(), ...prepare(4, 5, 6), ...compaction([7]), reminder([8], { epoch: 1 }), ask([9]), ask([10]), ask([11])],
  },
  'cc-resume-keeps-ready': { rows: [...ccPrepared(), turnEnd(), bookkeeping('mode'), bookkeeping('cost-state'), ask([10], { parent: 7 }), ask([11])] },
  'cc-continued-session-starts-clean': {
    rows: [
      notice(), queuedLoadedNote(), queuedKeptRead('kept-read-1'), resuming([4]), notice(), loadedNote([6]), keptRead([7], 'kept-read-1'),
      say([8], { usage: usage({ input: 2, cacheWrite: 4_000, cacheRead: 148_000, output: 40 }) }),
    ],
  },
  'cc-compact-keeps-records-rewind-drops': {
    rows: [
      ask([1]), reminder([2]), ...compaction([3]), ask([5]), say([]), ask([]), reminder([], { epoch: 1 }), ask([9], { parent: 6 }),
    ],
    replaces: [9],
  },
  'cc-sidechain-filtered': {
    rows: [
      ask([1]), reminder([2]),
      sidechain(ask([], { parent: null })),
      sidechain(call([], 'tu-side-skeleton', TURN_SKELETON_TOOL)),
      sidechain(result([], 'tu-side-skeleton', '{"turns":[]}')),
      sidechain(call([], 'tu-side-prepare', PREPARE_HANDOFF_TOOL)),
      sidechain(result([], 'tu-side-prepare', [{ type: 'text', text: READY_REPLY }])),
      sidechain(verdict([], 'CONTINUE', 2)),
      ask([9], { parent: 2 }),
    ],
  },
  'cc-entry-queued-sent-once': {
    rows: [...ccJudged(), queuedEntry('entry-1'), entry([5], { rowUuid: 'entry-1' }), entry([], { rowUuid: 'entry-1' })],
  },
  'cc-entry-queued-only': { rows: [...ccJudged(), queuedEntry('entry-1'), say([5]), ask([6])] },
  'cc-compact-onto-preserved': { rows: [...ccPrepared(), turnEnd(), ...compaction([8]), ask([10], { parent: 7 }), say([])], replaces: [10] },
};

/**
 * The transcript of `rows`: the native `entries` in order and `lineOf(seq, toolUseId)`, the line of the row that states the scenario seq, of
 * the rows of one seq the one of the call `toolUseId`.
 */
export function transcriptOf(rows) {
  const lines = [];
  const lineOf = (seq, toolUseId) => {
    const at = lines.findIndex(line => line.seqs.includes(seq) && (toolUseId === undefined || line.toolUseId === toolUseId));
    assert.notEqual(at, -1, `a row states seq ${seq}`);
    return at + 1;
  };
  for (const { seqs, toolUseId, parent, make } of rows) {
    const parentLine = parent === undefined ? lines.at(-1) : lines[parent - 1];
    lines.push({ seqs, toolUseId, entry: make({ uuid: `row-${lines.length + 1}`, parentUuid: parentLine?.entry.uuid ?? null, lineOf }) });
  }
  return { lines, lineOf, entries: lines.map(line => line.entry) };
}
