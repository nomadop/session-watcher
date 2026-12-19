// test/history-notes.test.js — `readHistoryNotes`, the read of the note layer: which blocks a range selects, what the budget
// takes in, and the text it writes. DSH logs come from the shared event builders over the real Dialogue seam, one Claude Code
// log from the shared transcript builders; the Store is a real one in a temp dir.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStore, closeStore } from '../lib/store.js';
import { readHistoryNotes } from '../lib/history-notes.js';
import { createBlockReader } from '../lib/history-blocks.js';
import { cueText } from '../lib/cue.js';
import { DEFAULT_CTP, SLOT_CUE_CHARS } from '../lib/constants.js';
import { HISTORY_TOKEN_BUDGET, estimateTextTokens, estimateWireTokens, truncationMarker } from '../lib/turn-history-budget.js';
import { createDshDialogueSource } from '../lib/harness/dsh/dialogue-source.js';
import { createDshDialogueProjection } from '../lib/harness/dsh/history-turn-rules.js';
import { createClaudeCodeDialogueSource } from '../lib/harness/claude-code/dialogue-source.js';
import { createClaudeCodeDialogueProjection } from '../lib/harness/claude-code/history-turn-rules.js';
import { assistantMessage, sessionLog, systemMessage, userMessage } from './helpers/dsh-events.js';
import { assistantObservation, chain, ts, userMessage as claudeUser, writeTranscript } from './helpers/transcript-fixtures.js';
import { loadedTokenOf } from '../dsh/src/handoff-text.js';

const dir = mkdtempSync(join(tmpdir(), 'sw-history-notes-'));
const store = openStore(join(dir, 't.sqlite'));
after(() => { closeStore(store); rmSync(dir, { recursive: true, force: true }); });

const OPEN_WINDOW = { after: null, through: Number.MAX_SAFE_INTEGER };
const member = (sessionId, { window = OPEN_WINDOW, locator = sessionId } = {}) =>
  ({ sessionId, sourceLocator: locator, sourceLabel: locator, handoffId: 1, window });

const dshProjection = createDshDialogueProjection({ loadedTokenOf });
const dshLogs = new Map();
const dshSource = createDshDialogueSource({
  readSession: async (id) => {
    if (!dshLogs.has(id)) throw new Error(`no log for ${id}`);
    return { events: dshLogs.get(id) };
  },
});
const read = (lineage, range, extra = {}) => readHistoryNotes({
  store, lineage, dialogueSource: dshSource, dialogueProjection: dshProjection, range, ...extra,
});

// A record of the session at the event `seq`, as the write path stores one: a slot's head holds its note and last event.
const record = (events, sessionId, seq, { u = '', note = null, end = null, originalChars = u.length } = {}) =>
  store.upsertTurnNotes([{
    sourceSessionId: sessionId, anchorUuid: String(seq), uText: u, uOriginalChars: originalChars, note,
    searchTerms: '', sourceTimestamp: events[seq].time, slotEnd: end,
  }]);
const seed = (sessionId, events, records = [], options) => {
  dshLogs.set(sessionId, events);
  for (const [seq, fields] of records) record(events, sessionId, seq, fields);
  return member(sessionId, options);
};

// A log of `count` slots, each a user message and two replies (rows `1 + 3i` through `3 + 3i`), every slot's note as long as
// `noteChars(i)` makes it. The default note is long enough that part of the log fits the budget and not all of it.
const NOTE_CHARS = HISTORY_TOKEN_BUDGET * 3 / 10;
function slotsLog(tag, count, noteChars = () => NOTE_CHARS) {
  const raw = [systemMessage()];
  const records = [];
  for (let i = 0; i < count; i++) {
    const key = raw.length;
    raw.push(
      userMessage({ text: `ask ${tag}${i}` }),
      assistantMessage({ text: `reply ${tag}${i}` }),
      assistantMessage({ text: `done ${tag}${i}` }),
    );
    records.push([key, { u: `ask ${tag}${i}`, note: `${tag}${i} ${'n'.repeat(noteChars(i))}`, end: key + 2 }]);
  }
  return { events: sessionLog(raw), records };
}
const seedSlots = (sessionId, count, noteChars) => {
  const { events, records } = slotsLog(sessionId, count, noteChars);
  return seed(sessionId, events, records);
};
const keyOf = i => 1 + 3 * i;

const BLOCK_HEADER = /^S\d+:\d+-\d+$/;
const blockHeaders = text => text.split('\n').filter(line => BLOCK_HEADER.test(line));
const olderOf = text => /^older: (.+)$/m.exec(text)?.[1] ?? null;
const tokens = text => estimateTextTokens(text, DEFAULT_CTP);

// ── No range: the newest end, as far as the budget reaches ─────────────────────

test('without a range the newest blocks are read to the budget, oldest first, and the older notes are given as a range', async () => {
  const text = await read([seedSlots('only', 30)]);
  const headers = blockHeaders(text);
  const k = headers.length;
  assert.ok(k > 1 && k < 30, 'the budget takes some blocks, not all');
  assert.deepEqual(headers, Array.from({ length: k }, (_, n) => `S1:${keyOf(30 - k + n)}-${keyOf(30 - k + n) + 2}`), 'the newest k, oldest first');
  assert.ok(tokens(text) <= HISTORY_TOKEN_BUDGET);
  // One block more would not have fit: the read of the k + 1 newest blocks, which no budget limits, is over it.
  const oneMore = await read([member('only')], `S1:${keyOf(29 - k)}-S1:${keyOf(29)}`);
  assert.equal(blockHeaders(oneMore).length, k + 1);
  assert.ok(tokens(oneMore) > HISTORY_TOKEN_BUDGET);
  assert.equal(olderOf(text), `S1-S1:${keyOf(29 - k)}`, 'the old end is the bare member, the new end the first block not read');
  assert.equal(text.split('\n').filter(line => /^S1  /.test(line)).length, 1, 'one member header');
});

test('a candidate is measured with the older line it would leave: one that fits without it and not with it is not taken', async () => {
  // Blocks 1 and 2 together, as the budgetless row range writes them, come to exactly the budget; the line that would name
  // block 0 as older is what puts them over.
  const bulk = (tag, fill1, fill2) => seedSlots(tag, 3, i => [10, fill1, fill2][i]);
  const probe = await read([bulk('trla', 0, 0)], 'S1:4-S1:9');
  const spare = HISTORY_TOKEN_BUDGET * DEFAULT_CTP.ascii - probe.length;
  const lineage = [bulk('trlb', Math.floor(spare / 2), Math.ceil(spare / 2))];
  const both = await read(lineage, 'S1:4-S1:9');
  assert.deepEqual(blockHeaders(both), ['S1:4-6', 'S1:7-9']);
  assert.ok(tokens(both) <= HISTORY_TOKEN_BUDGET, 'the two blocks fit without the line');
  assert.ok(tokens(`${both}\n\nolder: S1-S1:1`) > HISTORY_TOKEN_BUDGET, 'and not with it');
  const text = await read(lineage);
  assert.deepEqual(blockHeaders(text), ['S1:7-9']);
  assert.equal(olderOf(text), 'S1-S1:4');
  assert.ok(tokens(text) <= HISTORY_TOKEN_BUDGET);
});

test('a read that takes in the whole lineage writes no range for older notes', async () => {
  const text = await read([seedSlots('few', 3)]);
  assert.equal(blockHeaders(text).length, 3);
  assert.equal(olderOf(text), null);
  assert.equal(text.includes('older'), false);
});

test('the older range goes back in as the range, until nothing is older, and every block comes out exactly once', async () => {
  const lineage = [seedSlots('pa', 12), seedSlots('pb', 12), seedSlots('pc', 12)];
  const pages = [];
  let range;
  for (let guard = 0; guard < 40; guard++) {
    const text = await read(lineage, range);
    pages.unshift(blockHeaders(text));
    assert.ok(tokens(text) <= HISTORY_TOKEN_BUDGET, `page ${guard} fits the budget`);
    range = olderOf(text);
    if (range === null) break;
    assert.ok(range.startsWith('S1-'), `the old end is the bare label of the lineage's first member: ${range}`);
  }
  assert.equal(range, null, 'the walk ends');
  assert.ok(pages.length > 3);
  const everyBlock = [1, 2, 3].flatMap(label => Array.from({ length: 12 }, (_, i) => `S${label}:${keyOf(i)}-${keyOf(i) + 2}`));
  assert.deepEqual(pages.flat(), everyBlock, 'in time order, none twice, none missed');
});

test('members that name one log: the older range goes back in a block at a time, every block comes out once, each older range ends at the first block not read by its own address', async () => {
  // Eight blocks, each too large to share a page with another. The second member begins inside the block that ends the first
  // and the third inside the block that ends the second: the rows after the cut are the next member's by their time.
  const { events, records } = slotsLog('trio', 8, () => 9000);
  const cuts = [events[keyOf(2)].time, events[keyOf(5)].time];
  const lineage = [
    seed('trio', events, records, { window: { after: null, through: cuts[0] } }),
    member('trio', { window: { after: cuts[0], through: cuts[1] } }),
    member('trio', { window: { after: cuts[1], through: Number.MAX_SAFE_INTEGER } }),
  ];
  const label = i => `S${i <= 2 ? 1 : i <= 5 ? 2 : 3}`;
  const header = i => `${label(i)}:${keyOf(i)}-${keyOf(i) + 2}`;
  const pages = [];
  let range;
  for (let guard = 0; guard < 12; guard++) {
    const text = await read(lineage, range);
    pages.push({ headers: blockHeaders(text), older: olderOf(text) });
    range = olderOf(text);
    if (range === null) break;
  }
  assert.deepEqual(pages, [7, 6, 5, 4, 3, 2, 1, 0].map(i => ({ headers: [header(i)], older: i === 0 ? null : `S1-${label(i - 1)}:${keyOf(i - 1)}` })));
});

test('a block that is the first not read starts the older range even when it begins at the first row of its log', async () => {
  const lineage = [seedSlots('first', 10)];
  const text = await read(lineage);
  assert.equal(blockHeaders(text).length, 9);
  assert.equal(olderOf(text), 'S1-S1:1', 'block 0 starts at row 1');
  const back = await read(lineage, olderOf(text));
  assert.deepEqual(blockHeaders(back), ['S1:1-3']);
  assert.equal(olderOf(back), null);
});

test('the older notes may lie in an earlier member, which the range names by its own address', async () => {
  const lineage = [seedSlots('early', 4), seedSlots('late', 3)];
  const text = await read(lineage);
  assert.deepEqual(blockHeaders(text), ['S1:1-3', 'S1:4-6', 'S1:7-9', 'S1:10-12', 'S2:1-3', 'S2:4-6', 'S2:7-9']);
  assert.equal(olderOf(text), null, 'both members fit');
  const wide = [seedSlots('early-w', 12), seedSlots('late-w', 3)];
  const cut = await read(wide);
  assert.deepEqual(blockHeaders(cut).slice(-3), ['S2:1-3', 'S2:4-6', 'S2:7-9']);
  assert.ok(blockHeaders(cut).some(header => header.startsWith('S1:')), 'the older member is read as far as it fits');
  assert.match(olderOf(cut), /^S1-S1:\d+$/);
});

test('a log row of no block can be the first one not read: the older range names its row, and read back it comes first', async () => {
  const raw = sessionLog([
    systemMessage(),                                                                     // 0
    userMessage({ text: 'Add retries' }),                                                // 1  block A
    assistantMessage({ text: 'reading' }),                                               // 2
    assistantMessage({ text: 'read' }),                                                  // 3
    userMessage({ text: 'A quick question' }),                                           // 4  in no block
    assistantMessage({ text: 'the short answer' }),                                      // 5
    assistantMessage({ text: 'back to the work' }),                                      // 6  block C, over the budget alone
    assistantMessage({ text: 'finished' }),                                              // 7
  ]);
  const lineage = [seed('older-gap', raw, [
    [1, { u: 'Add retries', note: 'note A', end: 3 }], [4, { u: 'A quick question' }], [6, { note: `note C ${'n'.repeat(HISTORY_TOKEN_BUDGET * DEFAULT_CTP.ascii)}`, end: 7 }],
  ])];
  const first = await read(lineage);
  assert.deepEqual(blockHeaders(first), ['S1:6-7']);
  assert.equal(first.split('\n').some(line => line.startsWith('S1:4 U:')), false, 'its row is not among the rows read');
  assert.equal(olderOf(first), 'S1-S1:4');
  const back = await read(lineage, olderOf(first));
  assert.deepEqual(blockHeaders(back), ['S1:1-3']);
  assert.ok(back.endsWith('| note A\n\nS1:4 U: A quick question'), 'the row of no block, then nothing newer');
  assert.equal(olderOf(back), null);
});

test('a read that stops at a block of an unreadable Source writes no older range, since that block has no address to start one', async () => {
  const lineage = [member('unread-bulk', { locator: 'unreadable-bulk-log' }), seedSlots('unread-late', 2)];
  for (let i = 0; i < 12; i++) {
    store.upsertTurnNotes([{
      sourceSessionId: 'unread-bulk', anchorUuid: `b${String(i).padStart(2, '0')}`, uText: '', uOriginalChars: 0,
      note: `bulk ${i} ${'n'.repeat(NOTE_CHARS)}`, searchTerms: '', sourceTimestamp: 1, slotEnd: null,
    }]);
  }
  const text = await read(lineage);
  const unavailable = text.split('\n').filter(line => line === 'S1 (rows unavailable)').length;
  assert.ok(unavailable > 0 && unavailable < 12, 'the budget stops inside the unreadable member');
  assert.equal(olderOf(text), null);
});

test('a candidate that does not fit stops the read before the Source of the member behind it is opened', async () => {
  const fitting = blockHeaders(await read([seedSlots('stop-probe', 40)])).length;
  const lineage = [seedSlots('stop-early', 2), seedSlots('stop-late', fitting + 1)];
  const opened = [];
  const counting = { read: async (locator, options) => { opened.push(locator); return dshSource.read(locator, options); } };
  const text = await read(lineage, undefined, { dialogueSource: counting });
  assert.equal(blockHeaders(text).length, fitting);
  assert.equal(olderOf(text), 'S1-S2:1');
  assert.deepEqual(opened, ['stop-late']);
});

test('a block alone over the budget is read whole and alone, and the older range points at the next', async () => {
  const lineage = [seedSlots('huge', 4, i => (i === 3 ? 18000 : 100))];
  const text = await read(lineage);
  assert.deepEqual(blockHeaders(text), ['S1:10-12']);
  assert.ok(tokens(text) > HISTORY_TOKEN_BUDGET);
  assert.equal(olderOf(text), `S1-S1:${keyOf(2)}`);
  const rest = await read(lineage, olderOf(text));
  assert.deepEqual(blockHeaders(rest), ['S1:1-3', 'S1:4-6', 'S1:7-9']);
  assert.equal(olderOf(rest), null);
  // The same holds for the first block of a read that starts in the middle of the lineage.
  const middle = await read(lineage, 'S1-S1:12');
  assert.deepEqual(blockHeaders(middle), ['S1:10-12']);
});

test('the budget is measured on the text as it is written: the same blocks, which JSON would not fit, are read whole', async () => {
  const quoted = fill => `${'"q" '.repeat(300)}${'x'.repeat(fill)}`;
  const withFill = (tag, fill) => {
    const raw = sessionLog([systemMessage(), userMessage({ text: 'a' }), assistantMessage({ text: 'b' }), userMessage({ text: 'c' }), assistantMessage({ text: 'd' })]);
    return seed(tag, raw, [[1, { u: 'a', note: quoted(fill), end: 2 }], [3, { u: 'c', note: quoted(fill), end: 4 }]]);
  };
  const probe = await read([withFill('quoted-probe', 0)], 'S1:1-S1:4');
  const fill = Math.floor((HISTORY_TOKEN_BUDGET * DEFAULT_CTP.ascii - probe.length) / 2) - 20;
  const lineage = [withFill('quoted', fill)];
  const text = await read(lineage);
  assert.deepEqual(blockHeaders(text), ['S1:1-2', 'S1:3-4'], 'both fit');
  assert.equal(olderOf(text), null);
  assert.ok(tokens(text) <= HISTORY_TOKEN_BUDGET);
  assert.ok(estimateWireTokens(text, DEFAULT_CTP) > HISTORY_TOKEN_BUDGET, 'as JSON they would not');
});

test('the same call over the same logs and store gives the same text', async () => {
  const lineage = [seedSlots('same-call', 14)];
  assert.equal(await read(lineage), await read(lineage));
  assert.equal(await read(lineage, 'S1:4-S1:20'), await read(lineage, 'S1:4-S1:20'));
});

test('every call reads the store and the log again: a record, then a row, added between two calls is in the next answer', async () => {
  const four = slotsLog('fresh', 4);
  const five = slotsLog('fresh', 5);
  const lineage = [seed('fresh', four.events, four.records.slice(0, 3))];
  assert.equal(blockHeaders(await read(lineage)).length, 3);
  record(four.events, 'fresh', ...four.records[3]);
  assert.equal(blockHeaders(await read(lineage)).length, 4, 'the record the store gained');
  record(five.events, 'fresh', ...five.records[4]);
  assert.equal(blockHeaders(await read(lineage)).length, 4, 'a record whose row the log does not hold yet is not shown');
  dshLogs.set('fresh', five.events);
  assert.equal(blockHeaders(await read(lineage)).length, 5, 'the row the log gained');
});

// ── Ranges ─────────────────────────────────────────────────────────────────────

test('a range holds the blocks it meets, each whole under its own interval, and none past its newer end', async () => {
  const lineage = [seedSlots('part', 6)];
  // Rows 5 and 8 lie in the second and third blocks, which the range cuts through.
  const text = await read(lineage, 'S1:5-S1:8');
  assert.deepEqual(blockHeaders(text), ['S1:4-6', 'S1:7-9']);
  assert.equal(olderOf(text), null);
  assert.ok(text.includes('| part1 ') && text.includes('| part2 '));
  assert.equal(text.includes('part0'), false);
  assert.equal(text.includes('part3'), false);
  assert.deepEqual(blockHeaders(await read(lineage, 'S1:5')), ['S1:4-6'], 'one row is the block that holds it');
});

test('a range of two row addresses is read without the budget and writes no older range, whichever way it is spelled', async () => {
  const lineage = [seedSlots('ra', 12), seedSlots('rb', 12), seedSlots('rc', 12)];
  const single = await read(lineage, 'S2:5');
  assert.deepEqual(blockHeaders(single), ['S2:4-6']);
  assert.equal(olderOf(single), null);
  const shorthand = await read(lineage, 'S2:4-S2:30');
  assert.equal(blockHeaders(shorthand).length, 9);
  assert.equal(await read(lineage, 'S2:4-30'), shorthand, 'S{k}:{a}-{b} is the same range');
  const across = await read(lineage, 'S1:2-S3:22');
  assert.equal(blockHeaders(across).length, 12 + 12 + 8, 'every block it meets, though that is over the budget');
  assert.ok(tokens(across) > HISTORY_TOKEN_BUDGET);
  assert.equal(olderOf(across), null);
  assert.equal(across.split('\n').filter(line => /^S\d  /.test(line)).length, 3, 'a header for each of the three members');
});

test('a range of two rows inside one member is read without the budget as well, in either spelling', async () => {
  const lineage = [seedSlots('same', 30)];
  const wide = await read(lineage, 'S1:1-90');
  assert.equal(blockHeaders(wide).length, 30);
  assert.ok(tokens(wide) > HISTORY_TOKEN_BUDGET);
  assert.equal(olderOf(wide), null);
  assert.equal(await read(lineage, 'S1:1-S1:90'), wide);
  assert.equal(blockHeaders(await read(lineage)).length < 30, true, 'the same blocks without a range are cut by the budget');
});

test('a range with a bare member at either end, or none, is read to the budget and writes the older range', async () => {
  const lineage = [seedSlots('ba', 12), seedSlots('bb', 12), seedSlots('bc', 12)];
  const cases = [
    [undefined, 'S1-S3'], ['S3', 'S3-S3'], ['S2-S3', 'S2-S3'], ['S1-S3', 'S1-S3'], ['S2:20-S3', 'S2-S3'], ['S1-S3:30', 'S1-S3'],
  ];
  for (const [range, older] of cases) {
    const text = await read(lineage, range);
    assert.ok(tokens(text) <= HISTORY_TOKEN_BUDGET, String(range));
    assert.ok(olderOf(text)?.startsWith(older.split('-')[0] + '-'), `${range}: ${olderOf(text)}`);
    assert.ok(blockHeaders(text).length < 36, String(range));
  }
  // The older range of a read that began at S2:20 goes back to the start of S2, past the row the read was given.
  assert.ok(olderOf(await read(lineage, 'S2:20-S3')).startsWith('S2-'));
});

test('a bare member is that member alone', async () => {
  const lineage = [seedSlots('m1', 3), seedSlots('m2', 2), seedSlots('m3', 3)];
  assert.deepEqual(blockHeaders(await read(lineage, 'S2')), ['S2:1-3', 'S2:4-6']);
  assert.deepEqual(blockHeaders(await read(lineage, 'S2-S3')).map(header => header[1]), ['2', '2', '3', '3', '3']);
});

test('a log row of no block stands among the blocks of a row range by its row, and only where the range holds it', async () => {
  const raw = sessionLog([
    systemMessage(),                                                                     // 0
    userMessage({ text: 'Add retries' }),                                                // 1  block A
    assistantMessage({ text: 'reading' }),                                               // 2
    assistantMessage({ text: 'read' }),                                                  // 3
    userMessage({ text: 'A quick question' }),                                           // 4  in no block
    assistantMessage({ text: 'the short answer' }),                                      // 5
    assistantMessage({ text: 'back to the work' }),                                      // 6  block C, no user words
    assistantMessage({ text: 'edited' }),                                                // 7
    assistantMessage({ text: 'finished' }),                                              // 8
  ]);
  const lineage = [seed('gap-rows', raw, [[1, { u: 'Add retries', note: 'note A', end: 3 }], [4, { u: 'A quick question' }], [6, { note: 'note C', end: 8 }]])];
  const rowsOf = text => text.split('\n').filter(line => /^S1:\d+ [A-Z]: /.test(line));
  const between = await read(lineage, 'S1:3-S1:6');
  assert.deepEqual(blockHeaders(between), ['S1:1-3', 'S1:6-8']);
  assert.deepEqual(rowsOf(between), ['S1:1 U: Add retries', 'S1:4 U: A quick question']);
  assert.ok(between.indexOf('note A') < between.indexOf('S1:4 U:') && between.indexOf('S1:4 U:') < between.indexOf('S1:6-8'), 'between the blocks, as the rows lie');
  assert.deepEqual(rowsOf(await read(lineage, 'S1:1-S1:2')), ['S1:1 U: Add retries'], 'a row outside the range is left out');
  assert.deepEqual(rowsOf(await read(lineage, 'S1:5-S1:6')), []);
  assert.equal(rowsOf(await read(lineage)).length, 2, 'the whole lineage has it too');
});

test('a range that holds no block and no such row is written back as it was given, as the only line', async () => {
  const raw = sessionLog([systemMessage(), userMessage({ text: 'ask' }), assistantMessage({ text: 'a' }), assistantMessage({ text: 'b' }), assistantMessage({ text: 'c' }), assistantMessage({ text: 'd' })]);
  const lineage = [seed('empty-range', raw, [[1, { u: 'ask', note: 'first', end: 2 }], [4, { note: 'second', end: 5 }]]), seedSlots('empty-two', 1)];
  assert.equal(await read(lineage, 'S1:3'), 'no notes in S1:3', 'a row between two blocks');
  assert.equal(await read(lineage, 'S2-S1'), 'no notes in S2-S1', 'ends in the wrong order');
  assert.equal(await read([member('nothing-stored', { locator: 'no-log' })]), 'no notes in S1');
  assert.equal(await read([member('nothing-stored', { locator: 'no-log' }), member('nothing-more', { locator: 'no-log-either' })]), 'no notes in S1-S2');
});

test('a label outside the lineage and a row of no member are errors with their facts, and an unreadable log of a row address is a failure to read', async () => {
  const { events, records } = slotsLog('err-a', 2);
  const lineage = [seed('err-a', events, records, { window: { after: null, through: events[3].time } }), member('err-gone', { locator: 'err-gone' })];
  await assert.rejects(() => read(lineage, 'S9'), error => error.code === 'label_out_of_range' && error.label === 'S9' && error.count === 2);
  await assert.rejects(() => read(lineage, 'S1:5'), error => error.code === 'row_unplaced' && error.label === 'S1' && error.row === 5
    && error.covers.from === 1 && error.covers.to === 3, 'a row of the log after the member\'s createdAt');
  await assert.rejects(() => read(lineage, 'S2:5'), error => error.code === 'source_unreadable' && error.label === 'S2');
});

// ── Members, openings and what a Source that cannot be read leaves ─────────────

test('two members of one session each have their own header, over the one log', async () => {
  const { events, records } = slotsLog('twin', 4);
  const split = events[6].time;   // the second block's last row
  const lineage = [
    seed('twin', events, records, { window: { after: null, through: split } }),
    member('twin', { window: { after: split, through: Number.MAX_SAFE_INTEGER } }),
  ];
  const text = await read(lineage);
  assert.deepEqual(text.split('\n').filter(line => /^S\d  /.test(line)), ['S1  twin', 'S2  twin']);
  assert.deepEqual(blockHeaders(text), ['S1:1-3', 'S1:4-6', 'S2:7-9', 'S2:10-12']);
});

test('a block that opens on the model, or on a message the host delivered, says so before its rows, a user-opened one does not', async () => {
  const raw = sessionLog([
    systemMessage(),                                                                     // 0
    userMessage({ text: 'Review the parser' }),                                          // 1  block U
    assistantMessage({ text: 'looking' }),                                               // 2
    assistantMessage({ text: 'patching the parser' }),                                   // 3  block P, opens on the model
    userMessage({ text: 'the subagent finished', kind: 'subagent-report' }),             // 4  block D, opens on a delivered message
    assistantMessage({ text: 'noted' }),                                                 // 5
  ]);
  const lineage = [seed('openings', raw, [
    [1, { u: 'Review the parser', note: 'reviewed', end: 2 }], [3, { note: 'patched', end: 3 }], [4, { note: 'reported', end: 5 }],
  ])];
  assert.equal(await read(lineage), [
    'S1  openings',
    '',
    'S1:1-2',
    'S1:1 U: Review the parser',
    '| reviewed',
    '',
    'S1:3-3',
    `continues S1:1 U: ${cueText('Review the parser', SLOT_CUE_CHARS)}`,
    '| patched',
    '',
    'S1:4-5',
    'opens on a delivered message',
    '| reported',
  ].join('\n'));
});

test('a user text the store cut shows its original length, one a display replaced shows whole', async () => {
  const raw = sessionLog([systemMessage(), userMessage({ text: 'a long question' }), assistantMessage({ text: 'reply' })]);
  const lineage = [seed('cut-row', raw, [[1, { u: 'a long qu', originalChars: 4000, note: 'answered', end: 2 }]])];
  const text = await read(lineage);
  assert.ok(text.includes(`S1:1 U: a long qu${truncationMarker(4000)}`));
});

test('a member whose Source cannot be read shows its notes with no address, beside members that have them', async () => {
  const lineage = [seedSlots('addr', 2), member('unreadable', { locator: 'unreadable-log' })];
  const stray = (anchorUuid, fields) => store.upsertTurnNotes([{
    sourceSessionId: 'unreadable', anchorUuid, uText: '', uOriginalChars: 0, note: null, searchTerms: '', sourceTimestamp: 1, slotEnd: null, ...fields,
  }]);
  stray('x1', { uText: 'asked once', uOriginalChars: 10, note: 'did one thing' });
  stray('x2', { uText: 'a lone question', uOriginalChars: 15 });
  stray('x3', { note: 'did another' });
  const text = await read(lineage);
  const tail = text.slice(text.indexOf('S2  unreadable-log'));
  assert.equal(tail, [
    'S2  unreadable-log',
    '',
    'S2 (rows unavailable)',
    'U: asked once',
    '| did one thing',
    '',
    'U: a lone question',
    '',
    'S2 (rows unavailable)',
    '| did another',
  ].join('\n'));
  assert.deepEqual(blockHeaders(await read(lineage, 'S1')), ['S1:1-3', 'S1:4-6'], 'a bare member is the notes of that member alone');
  assert.ok((await read(lineage, 'S2')).includes('| did one thing'), 'and one that cannot be read is read as it stands');
});

test('a Claude Code log reads the same way, its member header naming the transcript file', async () => {
  const entries = chain([
    claudeUser({ uuid: 'u1', text: 'Fix the parser', timestamp: ts(1) }),
    assistantObservation({ uuid: 'a1', messageId: 'm1', blocks: [{ type: 'text', text: 'on it' }], timestamp: ts(2) }),
    claudeUser({ uuid: 'u2', text: 'And the lexer', timestamp: ts(3) }),
    assistantObservation({ uuid: 'a2', messageId: 'm2', blocks: [{ type: 'text', text: 'done' }], timestamp: ts(4) }),
  ]);
  const locator = writeTranscript(dir, entries);
  const put = (anchorUuid, n, fields) => store.upsertTurnNotes([{
    sourceSessionId: 'cc-notes', anchorUuid, uText: '', uOriginalChars: 0, note: null, searchTerms: '', sourceTimestamp: Date.parse(ts(n)), slotEnd: null, ...fields,
  }]);
  put('u1', 1, { uText: 'Fix the parser', uOriginalChars: 14, note: 'parser fixed', slotEnd: 2 });
  put('u2', 3, { uText: 'And the lexer', uOriginalChars: 13, note: 'lexer fixed', slotEnd: 4 });
  const lineage = [member('cc-notes', { locator })];
  const run = range => readHistoryNotes({
    store, lineage, range, dialogueSource: createClaudeCodeDialogueSource(), dialogueProjection: createClaudeCodeDialogueProjection(),
  });
  assert.equal(await run(), [
    `S1  ${locator}`, '', 'S1:1-2', 'S1:1 U: Fix the parser', '| parser fixed', '', 'S1:3-4', 'S1:3 U: And the lexer', '| lexer fixed',
  ].join('\n'));
  assert.deepEqual(blockHeaders(await run('S1:4')), ['S1:3-4']);
});

// ── What a caller that reads before the budget may take out ────────────────────

test('blocks the caller excludes take no budget and are never the older range, which points at the next block that would be shown', async () => {
  const lineage = [seedSlots('excl', 30)];
  const plain = await read(lineage);
  const k = blockHeaders(plain).length;
  const newest = [28, 29].map(keyOf);
  const text = await read(lineage, undefined, { exclude: block => newest.includes(block.key) });
  assert.deepEqual(blockHeaders(text), Array.from({ length: k }, (_, n) => `S1:${keyOf(28 - k + n)}-${keyOf(28 - k + n) + 2}`), 'the same count, two blocks further back');
  assert.equal(olderOf(text), `S1-S1:${keyOf(27 - k)}`);
  assert.ok(tokens(text) <= HISTORY_TOKEN_BUDGET);
  // The block the plain read left first is excluded: the range points at the one before it.
  const skipped = keyOf(29 - k);
  const jumped = await read(lineage, undefined, { exclude: block => block.key === skipped });
  assert.equal(olderOf(jumped), `S1-S1:${keyOf(28 - k)}`);
  assert.equal(jumped.includes(`S1:${skipped}-`), false);
  // Everything older excluded: nothing is older.
  const none = await read(lineage, undefined, { exclude: block => block.key <= skipped });
  assert.equal(olderOf(none), null);
});

test('a reader the caller builds is the one the read goes through, its Sources opened once', async () => {
  const lineage = [seedSlots('shared', 5)];
  const opened = [];
  const counting = { read: async (locator, options) => { opened.push(locator); return dshSource.read(locator, options); } };
  const reader = createBlockReader({ store, lineage, dialogueSource: counting, dialogueProjection: dshProjection });
  await readHistoryNotes({ reader, store, lineage, dialogueSource: counting, dialogueProjection: dshProjection });
  await readHistoryNotes({ reader, store, lineage, dialogueSource: counting, dialogueProjection: dshProjection, range: 'S1:5' });
  assert.deepEqual(opened, ['shared']);
});
