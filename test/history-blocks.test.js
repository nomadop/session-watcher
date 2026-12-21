// test/history-blocks.test.js — the block projection (`CONTEXT.md` History Block) over stored Turn Records and the
// log they anchor in, read through `createBlockReader`'s public output only. DSH logs come from the shared event
// builders over the real Dialogue seam, Claude Code logs from the shared transcript builders; the Store is a real
// one in a temp dir. A Source read is counted where the cases are about which Sources a read opens.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStore, closeStore } from '../lib/store.js';
import { createBlockReader } from '../lib/history-blocks.js';
import { parseHistoryRange, resolveHistoryRange } from '../lib/history-range.js';
import { cueText } from '../lib/cue.js';
import { SLOT_CUE_CHARS } from '../lib/constants.js';
import { enumerateDialogueEntities, enumerateDialogueLines } from '../lib/dialogue-fold.js';
import { activePathOrdinals } from '../lib/turn.js';
import { createDshDialogueSource } from '../lib/harness/dsh/dialogue-source.js';
import { createDshDialogueProjection } from '../lib/harness/dsh/history-turn-rules.js';
import { createClaudeCodeDialogueSource } from '../lib/harness/claude-code/dialogue-source.js';
import { createClaudeCodeDialogueProjection } from '../lib/harness/claude-code/history-turn-rules.js';
import {
  assistantMessage, compactCheckpoint, loadFollowUp, sessionLog, systemMessage, toolResult, turnEnd, userMessage,
} from './helpers/dsh-events.js';
import {
  assistantObservation, assistantToolUse, chain, compactSummary, toolResult as claudeToolResult, ts, usage, userMessage as claudeUser, writeTranscript,
} from './helpers/transcript-fixtures.js';
import { loadedTokenOf } from '../dsh/src/handoff-text.js';

const dir = mkdtempSync(join(tmpdir(), 'sw-history-blocks-'));
const store = openStore(join(dir, 't.sqlite'));
after(() => { closeStore(store); rmSync(dir, { recursive: true, force: true }); });

const OPEN_WINDOW = { after: null, through: Number.MAX_SAFE_INTEGER };
const member = (sessionId, { window = OPEN_WINDOW, locator = sessionId } = {}) =>
  ({ sessionId, sourceLocator: locator, sourceLabel: locator, handoffId: 1, window });

// ── The DSH seam: logs by session id, every Source read counted ────────────────

const dshProjection = createDshDialogueProjection({ loadedTokenOf });
const dshLogs = new Map();
const rawDsh = createDshDialogueSource({
  readSession: async (id) => {
    if (!dshLogs.has(id)) throw new Error(`no log for ${id}`);
    return { events: dshLogs.get(id) };
  },
});
const reads = [];
const dshSource = { read: async (locator, options) => { reads.push(locator); return rawDsh.read(locator, options); } };
const dshReader = lineage => createBlockReader({ store, lineage, dialogueSource: dshSource, dialogueProjection: dshProjection });

// A record of the session at the event `seq`, as the write path stores one: a slot's head holds its note and last
// event, a user turn inside a slot only its words, a record of the earlier shape its words and note with no last event.
const record = (events, sessionId, seq, { u = '', note = null, end = null, originalChars = u.length } = {}) =>
  store.upsertTurnNotes([{
    sourceSessionId: sessionId, anchorUuid: String(seq), uText: u, uOriginalChars: originalChars, note,
    searchTerms: '', sourceTimestamp: events[seq].time, slotEnd: end,
  }]);
// Register the session's log and its records; the member that reads it comes back.
const seed = (sessionId, events, records = [], options) => {
  dshLogs.set(sessionId, events);
  for (const [seq, fields] of records) record(events, sessionId, seq, fields);
  return member(sessionId, options);
};
const blockAt = (blocks, key) => blocks.find(block => block.key === key);
// A member's entries as [kind, note or words]: a block and a gap row in the one order the member shows them in.
const entryShape = entries => entries.map(entry => (entry.block ? ['block', entry.block.note] : ['gap', entry.gap.text]));
// The entries hold the very objects of `blocks` and `gaps`, in their order: `adjacent` finds a block by its identity.
function assertSameObjects({ blocks, gaps, entries }) {
  const inEntries = kind => entries.flatMap(entry => (entry[kind] ? [entry[kind]] : []));
  for (const [own, listed] of [[blocks, inEntries('block')], [gaps, inEntries('gap')]]) {
    assert.strictEqual(listed.length, own.length);
    own.forEach((object, i) => assert.strictEqual(listed[i], object));
  }
}
const slotEndOf = (sessionId, seq) => store.listTurnNotes(sessionId).find(row => row.anchorUuid === String(seq)).slotEnd;

// The end `groupSlots` gives the slot it freezes a stored record into, over the same log and the same records.
async function frozenEndOf({ source, projection, locator, sessionId, key }) {
  const read = await source.read(locator);
  const { folds } = projection.project(read.observations);
  const ordinals = activePathOrdinals(read.observations);
  const stored = store.listTurnNotes(sessionId).map(row => (
    { sourceOrdinal: ordinals.get(row.anchorUuid) ?? null, slotEnd: row.slotEnd, hasNote: Boolean(row.note) }));
  const { slots } = projection.groupSlots(enumerateDialogueLines(folds), { entities: enumerateDialogueEntities(folds), stored, sealed: read.sealedSeqs });
  return slots.find(slot => slot.frozen && slot.key === key).end;
}

// ── Logs ───────────────────────────────────────────────────────────────────────

// Slot A is events 1 to 4 and opens on a user message; slot B is 5 to 9 and opens on a model call, holding the user turn
// at 7; the user turn at 10 is of the earlier shape.
const MIXED = sessionLog([
  systemMessage(),                                                                       // 0
  userMessage({ text: 'Plan the migration' }),                                           // 1  slot A
  assistantMessage({ text: 'reading', toolCalls: [{ id: 'c1', name: 'read' }] }),        // 2
  toolResult({ callId: 'c1', text: 'plan.md' }),                                         // 3
  assistantMessage({ text: 'plan read' }),                                               // 4
  assistantMessage({ text: 'carrying on with the schema' }),                             // 5  slot B, no user text
  assistantMessage({ text: 'schema written' }),                                          // 6
  userMessage({ text: 'Inside the slot' }),                                              // 7  a user turn inside slot B
  assistantMessage({ text: 'answered it' }),                                             // 8
  assistantMessage({ text: 'more schema work' }),                                        // 9
  userMessage({ text: 'An older kind of turn' }),                                        // 10 earlier shape
  assistantMessage({ text: 'answered' }),                                                // 11
]);
const MIXED_RECORDS = [
  [1, { u: 'Plan the migration', note: 'note A', end: 4 }],
  [5, { note: 'note B', end: 9 }],
  [7, { u: 'Inside the slot' }],
  [10, { u: 'An older kind of turn', note: 'old note' }],
];

// Slot A is 1 to 3 and slot C is 6 to 8; the user turn at 4 lies between them in no slot, and event 5 with it.
const GAP = sessionLog([
  systemMessage(),                                                                       // 0
  userMessage({ text: 'Add retries' }),                                                  // 1  slot A
  assistantMessage({ text: 'reading', toolCalls: [{ id: 'c1', name: 'read' }] }),        // 2
  toolResult({ callId: 'c1', text: 'client.js' }),                                       // 3
  userMessage({ text: 'A quick question' }),                                             // 4  a user turn in no slot
  assistantMessage({ text: 'the short answer' }),                                        // 5
  assistantMessage({ text: 'back to the work', toolCalls: [{ id: 'c2', name: 'edit' }] }), // 6  slot C, no user text
  toolResult({ callId: 'c2', text: 'edited' }),                                          // 7
  assistantMessage({ text: 'finished' }),                                                // 8
]);
const GAP_RECORDS = [
  [1, { u: 'Add retries', note: 'note A', end: 3 }],
  [4, { u: 'A quick question' }],
  [6, { note: 'note C', end: 8 }],
];

// ── Blocks, their intervals and their user rows ────────────────────────────────

test('a record that holds a note is one block over its stored interval, which stands where the next record would bound another', async () => {
  const reader = dshReader([seed('mixed', MIXED, MIXED_RECORDS)]);
  const { blocks, gaps } = await reader.blocksOf(0);
  // B ends at 9 as stored; the user record at 7 would have bounded a derived end at 6.
  assert.deepEqual(blocks.map(({ index, label, key, end, note, unavailable }) => ({ index, label, key, end, note, unavailable })), [
    { index: 0, label: 'S1', key: 1, end: 4, note: 'note A', unavailable: false },
    { index: 0, label: 'S1', key: 5, end: 9, note: 'note B', unavailable: false },
    { index: 0, label: 'S1', key: 10, end: 11, note: 'old note', unavailable: false },
  ]);
  assert.deepEqual(gaps, []);
});

test('a user record stored inside a slot is a row of that block, not an entry of its own; the head record\'s own words are the row at its key', async () => {
  const reader = dshReader([seed('mixed-rows', MIXED, MIXED_RECORDS)]);
  const { blocks, gaps } = await reader.blocksOf(0);
  assert.equal(blocks.length, 3);
  assert.deepEqual(blockAt(blocks, 1).rows, [{ row: 1, text: 'Plan the migration' }]);
  assert.deepEqual(blockAt(blocks, 5).rows, [{ row: 7, text: 'Inside the slot' }]);
  assert.deepEqual(blockAt(blocks, 5).opening, { kind: 'continues', address: 'S1:1', row: 1, cue: cueText('Plan the migration', SLOT_CUE_CHARS) }, 'a user row inside the block does not change how its head begins');
  assert.deepEqual(blockAt(blocks, 10).rows, [{ row: 10, text: 'An older kind of turn' }]);
  assert.deepEqual(gaps, []);
});

test('a user row shows its stored words through the display; a cut the display did not replace carries the original length, a replaced text none', async () => {
  const lead = loadFollowUp({ token: 'tok-rows' });
  const lead2 = loadFollowUp({ token: 'tok-rows-2' });
  const events = sessionLog([
    systemMessage(),                                                                     // 0
    lead,                                                                                // 1  slot, opens on a handoff load's follow-up
    assistantMessage({ text: 'a' }),                                                     // 2
    userMessage({ text: 'Cut short' }),                                                  // 3  inside the slot
    lead2,                                                                               // 4  inside the slot
    assistantMessage({ text: 'b' }),                                                     // 5
  ]);
  const text = event => event.data.content[0].text;
  const reader = dshReader([seed('rows-display', events, [
    [1, { u: text(lead), originalChars: text(lead).length + 300, note: 'slot', end: 5 }],
    [3, { u: 'Cut short', originalChars: 900 }],
    [4, { u: text(lead2), originalChars: text(lead2).length + 50 }],
  ])]);
  const [block] = (await reader.blocksOf(0)).blocks;
  assert.deepEqual(block.rows, [
    { row: 1, text: '[handoff loaded] tok-rows' },
    { row: 3, text: 'Cut short', cutFrom: 900 },
    { row: 4, text: '[handoff loaded] tok-rows-2' },
  ]);
});

test('a user record that no block\'s interval holds is a row of the member\'s gap list and borrows nothing from the blocks beside it', async () => {
  const reader = dshReader([seed('gap-one', GAP, GAP_RECORDS)]);
  const { blocks, gaps, entries } = await reader.blocksOf(0);
  assert.deepEqual(blocks.map(({ key, end }) => [key, end]), [[1, 3], [6, 8]]);
  assert.deepEqual(gaps, [{ row: 4, text: 'A quick question' }]);
  for (const block of blocks) assert.equal(block.rows.some(({ row }) => row === 4), false);
  assert.deepEqual(blockAt(blocks, 6).rows, []);
  assert.deepEqual(entryShape(entries), [['block', 'note A'], ['gap', 'A quick question'], ['block', 'note C']], 'one sequence, by row');
  assertSameObjects({ blocks, gaps, entries });
});

test('a record whose anchor is not on the active path is dropped, a note-bearing one and a user one alike', async () => {
  const sessionId = 'off-path';
  const reader = dshReader([seed(sessionId, MIXED, [[1, { u: 'Plan the migration', note: 'note A' }]])]);
  const stray = (anchorUuid, fields) => store.upsertTurnNotes([{
    sourceSessionId: sessionId, anchorUuid, uText: '', uOriginalChars: 0, note: null, searchTerms: '',
    sourceTimestamp: MIXED[2].time, slotEnd: null, ...fields,
  }]);
  stray('left-the-path', { note: 'orphan note', slotEnd: 9 });
  stray('left-too', { uText: 'orphan words', uOriginalChars: 12 });
  const { blocks, gaps } = await reader.blocksOf(0);
  assert.deepEqual(blocks.map(({ key, end, note }) => [key, end, note]), [[1, 6, 'note A']]);   // the user turn at 7 bounds the derived end
  assert.deepEqual(gaps, []);
});

test('two members of one session hold the records their windows admit, and the Source is read once for both', async () => {
  const split = GAP[5].time;
  const members = [
    seed('two-members', GAP, GAP_RECORDS, { window: { after: null, through: split } }),
    member('two-members', { window: { after: split, through: Number.MAX_SAFE_INTEGER } }),
  ];
  reads.length = 0;
  const reader = dshReader(members);
  const first = await reader.blocksOf(0);
  const second = await reader.blocksOf(1);
  assert.deepEqual(first.blocks.map(({ label, key }) => [label, key]), [['S1', 1]]);
  assert.deepEqual(first.gaps.map(({ row }) => row), [4]);
  assert.deepEqual(second.blocks.map(({ label, key }) => [label, key]), [['S2', 6]]);
  assert.deepEqual(second.gaps, []);
  assert.deepEqual(reads, ['two-members']);
});

test('a user record belongs to the block that covers its row on the Source, whichever member admits the record; the rows no block covers are the gap rows of the member that admits them', async () => {
  const split = MIXED[6].time;
  const reader = dshReader([
    seed('cross-member', MIXED, MIXED_RECORDS, { window: { after: null, through: split } }),
    member('cross-member', { window: { after: split, through: Number.MAX_SAFE_INTEGER } }),
  ]);
  const first = await reader.blocksOf(0);
  const second = await reader.blocksOf(1);
  // The record at row 7 is of the second member's window, the block that covers row 7 of the first's.
  assert.deepEqual(first.blocks.map(({ key }) => key), [1, 5]);
  assert.deepEqual(blockAt(first.blocks, 5).rows, [{ row: 7, text: 'Inside the slot' }]);
  assert.deepEqual(second.blocks.map(({ key }) => key), [10]);
  assert.deepEqual(second.gaps, []);
  assert.deepEqual(entryShape(second.entries), [['block', 'old note']]);
});

// ── The end of a record of the shape before slots ──────────────────────────────

// A log with two user turns, the last event of which writes no row entity: the log's physical last row is 7, the last row
// entity's is 6.
const DERIVE = sessionLog([
  systemMessage(),                                                                       // 0
  userMessage({ text: 'Ask one' }),                                                      // 1  earlier shape
  assistantMessage({ text: 'a' }),                                                       // 2
  assistantMessage({ text: 'b' }),                                                       // 3
  assistantMessage({ text: 'c' }),                                                       // 4
  userMessage({ text: 'Ask two' }),                                                      // 5  the next History Turn head
  assistantMessage({ text: 'd' }),                                                       // 6
  turnEnd(),                                                                             // 7
]);
const ONE = [1, { u: 'Ask one', note: 'old one' }];
const DERIVED = [
  ['the next stored record holds a note', [ONE, [3, { note: 'slot', end: 4 }]], 1, 2],
  ['the next stored record holds none', [ONE, [3, { u: 'a user record' }]], 1, 2],
  ['no record follows and the next History Turn head is a HEAD', [ONE], 1, 4],
  ['nothing follows: the last row entity, not the last row of the log', [[5, { u: 'Ask two', note: 'old two' }]], 5, 6],
];
for (const [title, records, key, expected] of DERIVED) {
  test(`the end of an earlier-shape record is derived as the write side freezes it: ${title}`, async () => {
    const sessionId = `derive-${title}`;
    const reader = dshReader([seed(sessionId, DERIVE, records)]);
    const block = blockAt((await reader.blocksOf(0)).blocks, key);
    assert.equal(block.end, expected);
    assert.equal(block.end, await frozenEndOf({ source: rawDsh, projection: dshProjection, locator: sessionId, sessionId, key }));
    assert.equal(slotEndOf(sessionId, key), null, 'the derived end is not written back');
  });
}

test('the next stored record bounds an earlier-shape record whichever member admits it', async () => {
  const sessionId = 'derive-across-members';
  const split = DERIVE[2].time;
  const reader = dshReader([
    seed(sessionId, DERIVE, [ONE, [3, { u: 'a user record' }]], { window: { after: null, through: split } }),
    member(sessionId, { window: { after: split, through: Number.MAX_SAFE_INTEGER } }),
  ]);
  const { blocks } = await reader.blocksOf(0);
  // The record at row 3 is the second member's, and still ends the block before it: the next History Turn head alone would end it at 4.
  assert.equal(blockAt(blocks, 1).end, 2);
  assert.equal(blockAt(blocks, 1).end, await frozenEndOf({ source: rawDsh, projection: dshProjection, locator: sessionId, sessionId, key: 1 }));
  assert.deepEqual((await reader.blocksOf(1)).gaps.map(({ row }) => row), [3]);
});

test('the next History Turn head bounds an earlier-shape record whether it is a HEAD or an ACK; the nearest preceding HEAD skips an ACK', async () => {
  const entries = chain([
    claudeUser({ uuid: 'u1', text: 'Real ask', timestamp: ts(1) }),                                        // 1  earlier shape
    assistantObservation({ uuid: 'a1', messageId: 'm1', blocks: [{ type: 'text', text: 'reply' }], timestamp: ts(2) }),  // 2
    claudeUser({ uuid: 'u2', text: '<command-name>/exit</command-name>', timestamp: ts(3) }),             // 3  an ACK head
    assistantObservation({ uuid: 'a2', messageId: 'm2', blocks: [{ type: 'text', text: 'No response requested.' }], timestamp: ts(4) }), // 4
    assistantObservation({ uuid: 'a3', messageId: 'm3', blocks: [{ type: 'text', text: 'continuing' }], timestamp: ts(5) }), // 5  slot, no user text
    claudeUser({ uuid: 'u3', text: 'Later ask', timestamp: ts(6) }),                                       // 6  earlier shape
    assistantObservation({ uuid: 'a4', messageId: 'm4', blocks: [{ type: 'text', text: 'done' }], timestamp: ts(7) }),  // 7
  ]);
  const locator = writeTranscript(dir, entries);
  const row = (anchorUuid, n, fields) => store.upsertTurnNotes([{
    sourceSessionId: 'cc-sess', anchorUuid, uText: '', uOriginalChars: 0, note: null, searchTerms: '',
    sourceTimestamp: Date.parse(ts(n)), slotEnd: null, ...fields,
  }]);
  row('u1', 1, { uText: 'Real ask', uOriginalChars: 8, note: 'old one' });
  row('a3', 5, { note: 'slot', slotEnd: 5 });
  row('u3', 6, { uText: 'Later ask', uOriginalChars: 9, note: 'old later' });
  const source = createClaudeCodeDialogueSource();
  const projection = createClaudeCodeDialogueProjection();
  const reader = createBlockReader({ store, lineage: [member('cc-sess', { locator })], dialogueSource: source, dialogueProjection: projection });
  const { blocks } = await reader.blocksOf(0);
  assert.deepEqual(blocks.map(({ key, end }) => [key, end]), [[1, 2], [5, 5], [6, 7]]);
  for (const key of [1, 6]) {
    assert.equal(blockAt(blocks, key).end, await frozenEndOf({ source, projection, locator, sessionId: 'cc-sess', key }));
  }
  assert.deepEqual(blockAt(blocks, 5).opening, { kind: 'continues', address: 'S1:1', row: 1, cue: cueText('Real ask', SLOT_CUE_CHARS) });
  assert.equal(blockAt(blocks, 1).opening, undefined);
  // The rows a Claude Code log gives are its physical lines, with the times its rows carry.
  const entities = await reader.entitiesOf(0);
  assert.deepEqual(entities.map(({ sourceOrdinal }) => sourceOrdinal), [1, 2, 3, 4, 5, 6, 7]);
  assert.deepEqual(entities.map(({ timestamp }) => timestamp), [1, 2, 3, 4, 5, 6, 7].map(n => Date.parse(ts(n))));
});

// ── blockCovering and the neighbours of a block ────────────────────────────────

test('blockCovering answers the block whose interval holds the row, the derived interval of an earlier-shape record included, and none for a gap row or a row outside', async () => {
  const gapReader = dshReader([seed('cover-gap', GAP, GAP_RECORDS)]);
  const gapBlocks = (await gapReader.blocksOf(0)).blocks;
  const coverKey = async (reader, row) => (await reader.blockCovering(0, row))?.key ?? null;
  assert.deepEqual(
    await Promise.all([0, 1, 2, 3, 4, 5, 6, 8, 9, 40].map(row => coverKey(gapReader, row))),
    [null, 1, 1, 1, null, null, 6, 6, null, null],
  );
  assert.equal(await gapReader.blockCovering(0, 2), gapBlocks[0], 'the block the list holds');

  const mixedReader = dshReader([seed('cover-mixed', MIXED, MIXED_RECORDS)]);
  assert.deepEqual(
    await Promise.all([4, 5, 9, 10, 11, 12].map(row => coverKey(mixedReader, row))),
    [1, 5, 5, 10, 10, null],
    'rows 10 and 11 lie in the derived interval, row 12 past it',
  );
});

test('blockCovering answers over the whole Source its member names: the block of any member that holds the row, and none from another Source', async () => {
  const split = GAP[5].time;
  const reader = dshReader([
    seed('cover-members', GAP, GAP_RECORDS, { window: { after: null, through: split } }),
    member('cover-members', { window: { after: split, through: Number.MAX_SAFE_INTEGER } }),
    member('cover-elsewhere'),
  ]);
  const labelAt = async (index, row) => (await reader.blockCovering(index, row))?.label ?? null;
  assert.deepEqual(
    await Promise.all([[0, 2], [1, 2], [0, 7], [1, 7], [0, 4], [1, 5]].map(([index, row]) => labelAt(index, row))),
    ['S1', 'S1', 'S2', 'S2', null, null],
    'the member asked names the Source; the block is the one whose interval holds the row',
  );
  assert.equal(await labelAt(2, 2), null, 'a member of another Source does not see them');
});

test('blocksCovering answers, for rows in ascending order, what blockCovering answers for each of them, over the Source its member names', async () => {
  const split = MIXED[2].time;
  const reader = dshReader([
    seed('cover-sweep', MIXED, [[1, { u: 'Plan the migration', note: 'wide', end: 10 }], [5, { note: 'narrow', end: 6 }], [7, { u: 'Inside the slot' }]], { window: { after: null, through: split } }),
    member('cover-sweep', { window: { after: split, through: Number.MAX_SAFE_INTEGER } }),
    member('cover-sweep-elsewhere'),
  ]);
  const rows = [0, 1, 4, 5, 6, 7, 8, 10, 11, 40];
  for (const index of [0, 1, 2]) {
    const swept = await reader.blocksCovering(index, rows);
    assert.deepEqual(swept, await Promise.all(rows.map(row => reader.blockCovering(index, row))), `member ${index}`);
  }
  assert.deepEqual((await reader.blocksCovering(1, rows)).map(each => each?.key ?? null), [null, 1, 1, 5, 5, 1, 1, 1, null, null]);
  assert.deepEqual(await reader.blocksCovering(1, []), []);
});

test('blocksCovering compares the interval of a block no more than twice for each row and each block', async () => {
  const count = 150;
  const events = sessionLog([
    systemMessage(),
    ...Array.from({ length: count }, (_, i) => [userMessage({ text: `ask ${i}` }), assistantMessage({ text: `a ${i}` }), assistantMessage({ text: `b ${i}` })]).flat(),
  ]);
  const reader = dshReader([seed('cover-work', events, Array.from({ length: count }, (_, i) => [1 + 3 * i, { u: `ask ${i}`, note: `note ${i}`, end: 3 + 3 * i }]))]);
  const { blocks } = await reader.blocksOf(0);
  // The reader's blocks with their `key` and `end` made values that count every comparison made with them.
  const probes = { comparisons: 0 };
  const counted = value => ({ [Symbol.toPrimitive]() { probes.comparisons++; return value; } });
  for (const each of blocks) Object.assign(each, { key: counted(each.key), end: counted(each.end) });
  const rows = Array.from({ length: 3 * count + 3 }, (_, i) => i);
  const covering = await reader.blocksCovering(0, rows);
  assert.ok(probes.comparisons <= 2 * (rows.length + blocks.length), `${probes.comparisons} comparisons for ${rows.length} rows and ${blocks.length} blocks`);
  assert.deepEqual(covering.map(each => (each === null ? null : blocks.indexOf(each))), rows.map(row => (row < 1 || row > 3 * count ? null : Math.floor((row - 1) / 3))));
});

test('a row that holds no row entity is covered by the block whose interval holds it', async () => {
  const quiet = sessionLog([
    systemMessage(),                                                                     // 0
    userMessage({ text: 'Start' }),                                                      // 1
    assistantMessage({ text: 'working' }),                                               // 2
    turnEnd(),                                                                           // 3  holds no row entity
    assistantMessage({ text: 'more' }),                                                  // 4
    userMessage({ text: 'Something else' }),                                             // 5
  ]);
  const reader = dshReader([seed('quiet', quiet, [[1, { u: 'Start', note: 'quiet note', end: 4 }]])]);
  assert.equal((await reader.entitiesOf(0)).some(({ sourceOrdinal }) => sourceOrdinal === 3), false);
  assert.equal((await reader.blockCovering(0, 3)).key, 1);
  assert.equal(await reader.blockCovering(0, 5), null);
});

test('a row is covered by the nearest-keyed block whose interval holds it, so a wide block of one member covers a row past a narrower block of another', async () => {
  const split = MIXED[2].time;
  const reader = dshReader([
    seed('cover-wide', MIXED, [[1, { u: 'Plan the migration', note: 'wide', end: 10 }], [5, { note: 'narrow', end: 6 }], [7, { u: 'Inside the slot' }]], { window: { after: null, through: split } }),
    member('cover-wide', { window: { after: split, through: Number.MAX_SAFE_INTEGER } }),
  ]);
  const keyAt = async row => (await reader.blockCovering(1, row))?.key ?? null;
  assert.deepEqual(await Promise.all([4, 5, 6, 7, 8, 10, 11].map(keyAt)), [1, 5, 5, 1, 1, 1, null]);
  // The record at row 7 is of the second member's window and lies past the narrow block: it is a row of the wide one.
  const [wide] = (await reader.blocksOf(0)).blocks;
  assert.deepEqual(wide.rows.map(({ row }) => row), [1, 7]);
  assert.deepEqual((await reader.blocksOf(1)).gaps, []);
});

test('the neighbours of a block cross the boundary of two members and pass a member that holds none, opening only the Sources they need', async () => {
  const reader = dshReader([
    seed('adj-a', GAP, GAP_RECORDS.slice(0, 2)),
    member('adj-b'),                                                // no log, no record: its Source is never opened
    seed('adj-c', GAP, [GAP_RECORDS[2]]),
  ]);
  reads.length = 0;
  const [{ blocks: [a] }, { blocks: [c] }] = [await reader.blocksOf(0), await reader.blocksOf(2)];
  assert.equal(await reader.adjacent(a, 1), c);
  assert.equal(await reader.adjacent(c, -1), a);
  assert.equal(await reader.adjacent(a, -1), null);
  assert.equal(await reader.adjacent(c, 1), null);
  assert.deepEqual(reads, ['adj-a', 'adj-c']);
});

test('the neighbours of a block inside one member are the blocks beside it in that member\'s order', async () => {
  const reader = dshReader([seed('adj-inside', MIXED, MIXED_RECORDS)]);
  const { blocks } = await reader.blocksOf(0);
  assert.equal(await reader.adjacent(blocks[0], 1), blocks[1]);
  assert.equal(await reader.adjacent(blocks[1], 1), blocks[2]);
  assert.equal(await reader.adjacent(blocks[2], -1), blocks[1]);
  assert.equal(await reader.adjacent(blocks[0], -1), null);
  assert.equal(await reader.adjacent(blocks[2], 1), null);
});

// ── How a block opens ──────────────────────────────────────────────────────────

const LONG = `Review the parser ${'x'.repeat(200)} then report`;
const OPENINGS = sessionLog([
  systemMessage(),                                                                       // 0
  loadFollowUp({ token: 'tok-open' }),                                                   // 1  a user head, shown as the handoff load
  assistantMessage({ text: 'looking at the parser' }),                                   // 2
  assistantMessage({ text: 'patching the parser' }),                                     // 3  slot P, opens on the model
  assistantMessage({ text: 'parser patched' }),                                          // 4
  userMessage({ text: 'the subagent finished', kind: 'subagent-report' }),               // 5  slot D, opens on a delivered message
  assistantMessage({ text: 'noted' }),                                                   // 6
  userMessage({ text: LONG }),                                                           // 7  slot U, opens on a user message
  assistantMessage({ text: 'on it' }),                                                   // 8
  assistantMessage({ text: 'long job started' }),                                        // 9  slot Q, opens on the model
  assistantMessage({ text: 'long job done' }),                                           // 10
]);
const OPENING_RECORDS = [
  [3, { note: 'patched', end: 4 }],
  [5, { note: 'reported', end: 6 }],
  [7, { u: LONG, note: 'reviewed', end: 8 }],
  [9, { note: 'long job', end: 10 }],
];

test('a block that opens on the model points at the nearest user head before it, shown and cut as a cue; one that opens on a delivered message says so; one that opens on a user message has none', async () => {
  const reader = dshReader([seed('openings', OPENINGS, OPENING_RECORDS)]);
  const { blocks } = await reader.blocksOf(0);
  assert.deepEqual(blockAt(blocks, 3).opening, { kind: 'continues', address: 'S1:1', row: 1, cue: cueText('[handoff loaded] tok-open', SLOT_CUE_CHARS) });
  assert.deepEqual(blockAt(blocks, 5).opening, { kind: 'delivered' });
  assert.equal(blockAt(blocks, 7).opening, undefined);
  const q = blockAt(blocks, 9).opening;
  assert.deepEqual(q, { kind: 'continues', address: 'S1:7', row: 7, cue: cueText(LONG, SLOT_CUE_CHARS) });
  assert.ok(q.cue.includes('…') && q.cue.length < LONG.length, 'the words are cut to the cue width');
});

test('the nearest user head before a block may be held by another member of the same Source, and the address names that member', async () => {
  const events = sessionLog([
    systemMessage(),                                                                     // 0
    userMessage({ text: 'First ask' }),                                                  // 1  held by S1
    assistantMessage({ text: 'reply' }),                                                 // 2
    compactCheckpoint(),                                                                 // 3  opens the Epoch of S2
    assistantMessage({ text: 'continuing after the handoff' }),                          // 4  slot, opens on the model, held by S2
    assistantMessage({ text: 'more' }),                                                  // 5
  ]);
  const split = events[2].time;
  const members = [
    seed('shared', events, [[4, { note: 'carried on', end: 5 }]], { window: { after: null, through: split } }),
    member('shared', { window: { after: split, through: Number.MAX_SAFE_INTEGER } }),
  ];
  reads.length = 0;
  const reader = dshReader(members);
  const { blocks } = await reader.blocksOf(1);
  assert.deepEqual(blocks[0].opening, { kind: 'continues', address: 'S1:1', row: 1, cue: cueText('First ask', SLOT_CUE_CHARS) });
  assert.deepEqual(reads, ['shared']);
});

test('a block with no user head before it in its own Source has no opening line, and no other Source is opened to find one', async () => {
  const headless = sessionLog([
    systemMessage(),                                                                     // 0
    assistantMessage({ text: 'working from the start' }),                                // 1  slot, opens on the model, no user head before it
    assistantMessage({ text: 'still working' }),                                         // 2
  ]);
  const members = [seed('older-with-heads', MIXED, MIXED_RECORDS.slice(0, 1)), seed('newer-headless', headless, [[1, { note: 'cold start', end: 2 }]])];
  reads.length = 0;
  const reader = dshReader(members);
  const { blocks } = await reader.blocksOf(1);
  assert.equal(blocks.length, 1);
  assert.equal('opening' in blocks[0], false, 'the property is absent, not undefined');
  assert.deepEqual(reads, ['newer-headless']);
});

test('a user head in a row no member holds is no head for an opening line: the nearest head a member holds is the one pointed at', async () => {
  const events = sessionLog([
    systemMessage(),                                                                     // 0
    userMessage({ text: 'Older ask' }),                                                  // 1  held by S1
    assistantMessage({ text: 'older reply' }),                                           // 2  held by none
    userMessage({ text: 'Newer ask' }),                                                  // 3  held by none
    assistantMessage({ text: 'newer reply' }),                                           // 4  held by none
    compactCheckpoint(),                                                                 // 5  opens the Epoch of S2
    assistantMessage({ text: 'carrying on' }),                                           // 6  slot, opens on the model, held by S2
    assistantMessage({ text: 'more' }),                                                  // 7
  ]);
  const members = [
    seed('head-unheld', events, [[6, { note: 'carried on', end: 7 }]], { window: { after: null, through: events[1].time } }),
    member('head-unheld', { window: { after: events[4].time, through: Number.MAX_SAFE_INTEGER } }),
  ];
  const reader = dshReader(members);
  const { blocks } = await reader.blocksOf(1);
  assert.deepEqual(blocks.map(({ key }) => key), [6]);
  assert.deepEqual(blocks[0].opening, { kind: 'continues', address: 'S1:1', row: 1, cue: cueText('Older ask', SLOT_CUE_CHARS) });
});

// Two questions asked in one message and answered in the other order: each answer's row heads a History Turn, and the
// turns come in the order of the calls, so the heads are not in row order.
const ASKS = JSON.stringify({ questions: [{ id: 'plan', question: 'Which plan?', options: [{ label: 'Ship now' }, { label: 'Wait' }] }] });
const answer = (callId, selected) => toolResult({ callId, text: JSON.stringify({ answers: [{ id: 'plan', selected }] }) });
const PARALLEL = sessionLog([
  systemMessage(),                                                                       // 0
  userMessage({ text: 'Plan it' }),                                                      // 1  earlier shape
  assistantMessage({ toolCalls: [{ id: 'q1', name: 'ask_user_question', arguments: ASKS }, { id: 'q2', name: 'ask_user_question', arguments: ASKS }] }), // 2
  answer('q2', ['Wait']),                                                                // 3  the head of the second question
  answer('q1', ['Ship now']),                                                            // 4  the head of the first
  assistantMessage({ text: 'carrying on' }),                                             // 5  slot, opens on the model
  assistantMessage({ text: 'finished' }),                                                // 6
]);

test('History Turn heads bound and head by their row, not by the order the turns come in', async () => {
  const sessionId = 'parallel-asks';
  const reader = dshReader([seed(sessionId, PARALLEL, [[1, { u: 'Plan it', note: 'old plan' }], [5, { note: 'carried on', end: 6 }]])]);
  const { blocks } = await reader.blocksOf(0);
  assert.equal(blockAt(blocks, 1).end, 2, 'the answer at row 3 comes first by row, though its call is the second');
  assert.equal(blockAt(blocks, 1).end, await frozenEndOf({ source: rawDsh, projection: dshProjection, locator: sessionId, sessionId, key: 1 }));
  assert.deepEqual(blockAt(blocks, 5).opening, { kind: 'continues', address: 'S1:4', row: 4, cue: cueText(`${cueText('Which plan?', SLOT_CUE_CHARS)} → Ship now`, SLOT_CUE_CHARS) });
});

// ── A Source that cannot be read ───────────────────────────────────────────────

test('without a readable Source every record is unaddressed: a note-bearing one is an unavailable block with its words and note, a user one a row of no address, one anchor-ordered sequence of them', async () => {
  const sessionId = 'gone';   // no log: the read is unavailable
  for (const [seq, fields] of [[5, { note: 'n5' }], [7, { u: 'last user' }], [4, { u: 'user between' }], [3, { u: 'words', note: 'n3', end: 4 }]]) {
    record(MIXED, sessionId, seq, fields);
  }
  const reader = dshReader([member(sessionId)]);
  const { blocks, gaps, entries } = await reader.blocksOf(0);
  assert.deepEqual(blocks.map(({ label, key, end, note, rows, unavailable }) => ({ label, key, end, note, rows, unavailable })), [
    { label: 'S1', key: null, end: null, note: 'n3', rows: [{ row: null, text: 'words' }], unavailable: true },
    { label: 'S1', key: null, end: null, note: 'n5', rows: [], unavailable: true },
  ]);
  assert.equal(blocks.every(block => !('opening' in block)), true);
  assert.deepEqual(gaps, [{ row: null, text: 'user between' }, { row: null, text: 'last user' }]);
  assert.deepEqual(entryShape(entries), [['block', 'n3'], ['gap', 'user between'], ['block', 'n5'], ['gap', 'last user']], 'a user row between two blocks stays between them');
  assertSameObjects({ blocks, gaps, entries });
  assert.equal(await reader.blockCovering(0, 3), null);
  assert.equal(await reader.adjacent(blocks[0], 1), blocks[1]);
  await assert.rejects(() => reader.intervalOf(0), error => error.code === 'source_unreadable' && error.label === 'S1');
});

test('a Source that reads but holds no identity gives no addresses either', async () => {
  const sessionId = 'no-identities';
  record(MIXED, sessionId, 5, { note: 'n5', u: 'words' });
  const bare = { read: async () => ({ status: 'ok', observations: [] }) };
  const reader = createBlockReader({ store, lineage: [member(sessionId)], dialogueSource: bare, dialogueProjection: dshProjection });
  const { blocks } = await reader.blocksOf(0);
  assert.deepEqual(blocks.map(({ key, note, unavailable }) => [key, note, unavailable]), [[null, 'n5', true]]);
});

test('the order of the blocks is the log\'s, whatever order the Store lists the records in', async () => {
  const backwards = { listTurnNotes: id => store.listTurnNotes(id).reverse(), getHandoffByToken: token => store.getHandoffByToken(token) };
  const read = lineage => createBlockReader({ store: backwards, lineage, dialogueSource: dshSource, dialogueProjection: dshProjection })
    .blocksOf(0);
  const addressed = await read([seed('order-addressed', MIXED, MIXED_RECORDS)]);
  assert.deepEqual(addressed.blocks.map(({ key }) => key), [1, 5, 10]);
  assert.deepEqual(addressed.blocks[1].rows.map(({ row }) => row), [7]);
  const derived = await read([seed('order-derived', DERIVE, [ONE, [3, { note: 'slot', end: 4 }]])]);
  assert.deepEqual(derived.blocks.map(({ key, end }) => [key, end]), [[1, 2], [3, 4]]);
  const gapped = await read([seed('order-gap', GAP, [...GAP_RECORDS, [5, { u: 'a second user record' }]])]);
  assert.deepEqual(gapped.gaps.map(({ row }) => row), [4, 5]);
  const sessionId = 'order-unavailable';
  for (const seq of [3, 5, 7]) record(MIXED, sessionId, seq, { u: `user ${seq}`, note: `n${seq}` });
  const unaddressed = await read([member(sessionId)]);
  assert.deepEqual(unaddressed.blocks.map(({ note }) => note), ['n3', 'n5', 'n7']);
});

// ── The rows a log gives ───────────────────────────────────────────────────────

test('intervalOf gives the rows a member holds, and the span of them that hold a row entity', async () => {
  const reader = dshReader([seed('interval', MIXED)]);
  // Row 0 is the system prompt and holds no entity; a call and its message share row 2.
  assert.deepEqual(await reader.intervalOf(0), { from: -Infinity, to: Infinity, covers: { from: 1, to: 11 } });
});

test('entitiesOf gives the row entities of the member\'s rows in row order, and rejects as intervalOf does when it cannot be read', async () => {
  const reader = dshReader([seed('entities', MIXED)]);
  const entities = await reader.entitiesOf(0);
  assert.deepEqual([...new Set(entities.map(({ sourceOrdinal }) => sourceOrdinal))], [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
  assert.ok(entities.every(({ kind }) => ['body', 'call', 'result'].includes(kind)));
  assert.equal(await reader.entitiesOf(0), entities, 'the same read each time');
  const gone = dshReader([member('entities-gone', { locator: 'entities-gone-log' })]);
  await assert.rejects(() => gone.entitiesOf(0), error => error.code === 'source_unreadable' && error.label === 'S1');
});

test('two members of one Source hold the rows of their own Epoch, and the range resolver places a row by that', async () => {
  const entries = [
    ...chain([
      claudeUser({ uuid: 'u1', text: 'before the compaction', timestamp: ts(1) }),                                                  // 1  S1
      assistantObservation({ uuid: 'a1', messageId: 'm1', blocks: [{ type: 'text', text: 'a call with usage' }], timestamp: ts(2), usage: usage({ input: 2, output: 5, cacheRead: 10_000 }) }),  // 2  S1
    ]),
    ...chain([
      compactSummary({ uuid: 'c-sum', timestamp: ts(3) }),                                                                          // 3  opens S2's Epoch, holds no entity
      claudeUser({ uuid: 'u2', text: 'after the compaction', timestamp: ts(4) }),                                                   // 4  S2
    ]),
  ];
  const locator = writeTranscript(dir, entries);
  const split = Date.parse(ts(2));
  const lineage = [
    member('epochs', { locator, window: { after: null, through: split } }),
    member('epochs', { locator, window: { after: split, through: Number.MAX_SAFE_INTEGER } }),
  ];
  const reader = createBlockReader({ store, lineage, dialogueSource: createClaudeCodeDialogueSource(), dialogueProjection: createClaudeCodeDialogueProjection() });
  assert.deepEqual(await reader.intervalOf(0), { from: -Infinity, to: 2, covers: { from: 1, to: 2 } });
  assert.deepEqual(await reader.intervalOf(1), { from: 3, to: Infinity, covers: { from: 4, to: 4 } });
  const placed = async text => (await resolveHistoryRange(parseHistoryRange(text), reader.members, member => reader.intervalOf(member.index))).from;
  assert.equal((await placed('S2:2')).label, 'S1');
  assert.equal((await placed('S1:3')).label, 'S2', 'the row that opens an Epoch is its own');
  assert.equal((await placed('S1:4')).label, 'S2');
  assert.deepEqual((await reader.entitiesOf(0)).map(({ sourceOrdinal }) => sourceOrdinal), [1, 2]);
  assert.deepEqual((await reader.entitiesOf(1)).map(({ sourceOrdinal }) => sourceOrdinal), [4]);
});

test('every Source is read once for all the answers about it, whichever member or question asks', async () => {
  const split = GAP[5].time;
  const members = [
    seed('cached', GAP, GAP_RECORDS, { window: { after: null, through: split } }),
    member('cached', { window: { after: split, through: Number.MAX_SAFE_INTEGER } }),
  ];
  reads.length = 0;
  const reader = dshReader(members);
  const first = await reader.blocksOf(0);
  await reader.blocksOf(1);
  await reader.intervalOf(0);
  await reader.intervalOf(1);
  await reader.blockCovering(1, 7);
  assert.equal(await reader.blocksOf(0), first, 'the same projection each time');
  assert.deepEqual(reads, ['cached']);
});

// ── Members whose Source cannot be read ────────────────────────────────────────

test('unreadMembers names the members a question was put about whose Source could not be read, and no member whose Source was read', async () => {
  const gone = dshReader([member('read-gone', { locator: 'read-gone-log' }), seed('read-ok', MIXED, MIXED_RECORDS)]);
  assert.deepEqual(gone.unreadMembers(), [], 'nothing is read yet');
  await gone.intervalOf(1);
  assert.deepEqual(gone.unreadMembers(), []);
  await assert.rejects(() => gone.intervalOf(0));
  assert.deepEqual(gone.unreadMembers(), [0]);
});

test('a member that only names the same missing log as a member that was asked about is not unread until it is asked about itself', async () => {
  const twin = () => dshReader([member('read-twin-log', { window: { after: null, through: 5 } }), member('read-twin-log', { window: { after: 5, through: Number.MAX_SAFE_INTEGER } })]);
  const viaRows = twin();
  await assert.rejects(() => viaRows.entitiesOf(1));
  assert.deepEqual(viaRows.unreadMembers(), [1], 'the Source is unreadable for both, the question was put about one');
  await assert.rejects(() => viaRows.intervalOf(0));
  assert.deepEqual(viaRows.unreadMembers(), [0, 1]);
  // A record the first window admits makes the projection read the Source, whichever member is asked about.
  store.upsertTurnNotes([{ sourceSessionId: 'read-twin-log', anchorUuid: '1', uText: 'x', uOriginalChars: 1, note: 'n', searchTerms: '', sourceTimestamp: 1, slotEnd: 2 }]);
  for (const [ask, expected] of [
    [reader => reader.blocksOf(1), [1]], [reader => reader.blockCovering(1, 3), [1]],
    [reader => reader.blocksOf(0), [0]], [async reader => reader.adjacent((await reader.blocksOf(0)).blocks[0], 1), [0, 1]],
  ]) {
    const reader = twin();
    await ask(reader);
    assert.deepEqual(reader.unreadMembers(), expected);
  }
});

test('a Source that reads but has no active anchors is not unread, though its stored note has no rows to show', async () => {
  dshLogs.set('read-bare', sessionLog([systemMessage()]));
  store.upsertTurnNotes([{ sourceSessionId: 'read-bare', anchorUuid: '1', uText: 'x', uOriginalChars: 1, note: 'n', searchTerms: '', sourceTimestamp: 5, slotEnd: 2 }]);
  const reader = dshReader([member('read-bare')]);
  assert.deepEqual((await reader.blocksOf(0)).blocks.map(({ unavailable }) => unavailable), [true]);
  assert.deepEqual(reader.unreadMembers(), []);
});

test('a Source that cannot be read is unread whether its stored records hold a note or only a user message', async () => {
  store.upsertTurnNotes([{ sourceSessionId: 'user-only-gone', anchorUuid: '1', uText: 'x', uOriginalChars: 1, note: null, searchTerms: '', sourceTimestamp: 5, slotEnd: null }]);
  const reader = dshReader([member('user-only-gone', { locator: 'user-only-gone-log' })]);
  assert.deepEqual((await reader.blocksOf(0)).blocks, []);
  assert.deepEqual(reader.unreadMembers(), [0]);
});

// ── Claude Code anchors ────────────────────────────────────────────────────────

const claudeReader = (sessionId, locator) => createBlockReader({
  store, lineage: [member(sessionId, { locator })], dialogueSource: createClaudeCodeDialogueSource(), dialogueProjection: createClaudeCodeDialogueProjection(),
});
const claudeRecord = (sessionId, anchorUuid, { u = '', note = null, end = null } = {}) => store.upsertTurnNotes([{
  sourceSessionId: sessionId, anchorUuid, uText: u, uOriginalChars: u.length, note, searchTerms: '', sourceTimestamp: 1000, slotEnd: end,
}]);

test('the records on both sides of a compaction are blocks of one member, addressed by the transcript\'s own rows', async () => {
  const locator = writeTranscript(dir, [
    claudeUser({ uuid: 'compact-u1', text: 'pre-compact-u', timestamp: ts(1) }),                                                             // 1
    assistantObservation({ uuid: 'compact-a1', parentUuid: 'compact-u1', messageId: 'compact-m1', timestamp: ts(2), blocks: [{ type: 'text', text: 'pre answer' }] }), // 2
    compactSummary({ uuid: 'compact-c1', timestamp: ts(3) }),                                                                                // 3
    claudeUser({ uuid: 'compact-u2', parentUuid: 'compact-c1', text: 'post-compact-u', timestamp: ts(4) }),                                  // 4
  ]);
  claudeRecord('compact', 'compact-u1', { u: 'pre-compact-u', note: 'pre note' });
  claudeRecord('compact', 'compact-u2', { u: 'post-compact-u', note: 'post note' });
  const { blocks } = await claudeReader('compact', locator).blocksOf(0);
  assert.deepEqual(blocks.map(({ label, key, note }) => [label, key, note]), [['S1', 1, 'pre note'], ['S1', 4, 'post note']]);
});

// One question the assistant asks: the asking call's row, the answer's row, and a row no turn opens on.
const ASK_HEADS = chain([
  claudeUser({ uuid: 'ah-u', text: 'ask-head-open', timestamp: ts(1) }),                                                                  // 1
  assistantObservation({ uuid: 'ah-body', messageId: 'ah-m1', timestamp: ts(2), blocks: [{ type: 'text', text: 'one thing to confirm' }] }), // 2
  assistantToolUse({ uuid: 'ah-ask', messageId: 'ah-m1', toolUseId: 'ah-tu', name: 'AskUserQuestion', input: { questions: [] }, timestamp: ts(3) }), // 3
  claudeToolResult({ uuid: 'ah-ans', toolUseId: 'ah-tu', content: 'envelope', timestamp: ts(4), toolUseResult: { questions: [{ question: 'Q', header: 'H' }], answers: { Q: 'A' } } }), // 4
  assistantObservation({ uuid: 'ah-after', messageId: 'ah-m2', timestamp: ts(5), blocks: [{ type: 'text', text: 'carrying on' }] }),       // 5
]);

test('a stored anchor is placed at its own row, whether it is the asking call, the answer or a row no turn opens on, and one off the active path is dropped', async () => {
  const locator = writeTranscript(dir, ASK_HEADS);
  claudeRecord('ask-heads', 'ah-u', { u: 'ask-head-open', note: 'opening note', end: 2 });
  claudeRecord('ask-heads', 'ah-ask', { note: 'a note stored at the asking call', end: 3 });
  claudeRecord('ask-heads', 'ah-ans', { u: 'H → A', note: 'a note stored at the answering row', end: 4 });
  claudeRecord('ask-heads', 'ah-after', { note: 'a note stored on a row no turn opens on', end: 5 });
  claudeRecord('ask-heads', 'not-on-the-path', { u: 'gone', note: 'its branch lost the active path' });
  const { blocks } = await claudeReader('ask-heads', locator).blocksOf(0);
  assert.deepEqual(blocks.map(({ key, note }) => [key, note]), [
    [1, 'opening note'], [3, 'a note stored at the asking call'], [4, 'a note stored at the answering row'], [5, 'a note stored on a row no turn opens on'],
  ]);
});
