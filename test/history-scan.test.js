// test/history-scan.test.js — `createHistoryScan`, the scan under every search of the log and the notes: which hits a member gives,
// the unit each counts under, what each holds and the scopes that take them. DSH logs come from the shared event builders over the
// real Dialogue seam and the Store is a real one in a temp dir, as for `grepHistory` (`test/history-grep.read.test.js`).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStore, closeStore } from '../lib/store.js';
import { createBlockReader } from '../lib/history-blocks.js';
import { createHistoryScan } from '../lib/history-grep.js';
import { parseHistoryRange, resolveHistoryRange } from '../lib/history-range.js';
import { createDshDialogueSource } from '../lib/harness/dsh/dialogue-source.js';
import { createDshDialogueProjection } from '../lib/harness/dsh/history-turn-rules.js';
import { assistantMessage, sessionLog, systemMessage, toolResult, userMessage } from './helpers/dsh-events.js';
import { loadedTokenOf } from '../dsh/src/handoff-text.js';

const dir = mkdtempSync(join(tmpdir(), 'sw-history-scan-'));
const store = openStore(join(dir, 't.sqlite'));
after(() => { closeStore(store); rmSync(dir, { recursive: true, force: true }); });

const OPEN_WINDOW = { after: null, through: Number.MAX_SAFE_INTEGER };
const member = (sessionId, { window = OPEN_WINDOW, locator = sessionId } = {}) =>
  ({ sessionId, sourceLocator: locator, sourceLabel: locator, handoffId: 1, window });

const dialogueProjection = createDshDialogueProjection({ loadedTokenOf });
const logs = new Map();
const opened = [];
const dialogueSource = createDshDialogueSource({
  readSession: async (id) => {
    opened.push(id);
    if (!logs.has(id)) throw new Error(`no log for ${id}`);
    return { events: logs.get(id) };
  },
});
const readerOf = lineage => createBlockReader({ store, lineage, dialogueSource, dialogueProjection });

const seed = (sessionId, events, records = [], options) => {
  logs.set(sessionId, events);
  for (const [seq, { u = '', note = null, end = null }] of records) {
    store.upsertTurnNotes([{
      sourceSessionId: sessionId, anchorUuid: String(seq), uText: u, uOriginalChars: u.length, note, searchTerms: '',
      sourceTimestamp: events[seq].time, slotEnd: end,
    }]);
  }
  return member(sessionId, options);
};

// Rows 1 to 4 are a block whose note and rows 2 and 3 hold the literal, rows 5 and 6 are a row of no block and one that holds nothing.
const SHAPE = (() => {
  const events = sessionLog([
    systemMessage(),                                                                                     // 0
    userMessage({ text: 'ask one' }),                                                                    // 1  block A
    assistantMessage({ text: 'Alpha reply' }),                                                           // 2
    assistantMessage({ toolCalls: [{ id: 'c1', name: 'fetch', arguments: '{"q":"beta"}' }] }),           // 3
    toolResult({ callId: 'c1', text: 'plain result' }),                                                  // 4  A's last row
    assistantMessage({ text: 'alpha in no block' }),                                                     // 5
    assistantMessage({ text: 'nothing here' }),                                                          // 6
  ]);
  return seed('shape', events, [[1, { u: 'ask one', note: 'a note on ALPHA and gamma', end: 4 }]]);
})();

test('a log row and the note of its block are two hits of one unit, the block, each holding the literals it holds and the match nearest its start', async () => {
  const scan = createHistoryScan({ reader: readerOf([SHAPE]), literals: ['alpha', 'beta', 'gamma'] });
  const hits = await scan.hitsOf(0);
  assert.deepEqual(hits.map(({ surface, ordinal, kind, literals }) => [surface, ordinal ?? null, kind ?? null, literals]), [
    ['note', null, null, ['alpha', 'gamma']],
    ['log', 2, 'A', ['alpha']],
    ['log', 3, 'C', ['beta']],
    ['log', 5, 'A', ['alpha']],
  ]);
  const [note, row] = hits;
  assert.equal(note.text, 'a note on ALPHA and gamma');
  assert.equal(note.text.slice(note.at, note.at + note.length), 'ALPHA');
  assert.equal(row.text.slice(row.at, row.at + row.length), 'Alpha');
  assert.equal(note.unit, row.unit, 'one unit object for the block, whichever surface hit');
  assert.equal(hits[2].unit, row.unit);
  assert.equal(row.unit.block.key, 1);
  assert.equal(row.unit.block.end, 4);
  assert.deepEqual([note.unit.index, note.unit.at], [0, 1]);
});

test('a log row no block covers is a unit of its own, at its row, with no block', async () => {
  const [, , loose] = await createHistoryScan({ reader: readerOf([SHAPE]), literals: ['alpha'] }).hitsOf(0);
  assert.deepEqual([loose.ordinal, loose.unit.block, loose.unit.index, loose.unit.at], [5, null, 0, 5]);
});

test('the hits of a member ascend, a note at the key of its block and before the log row of that row; each call answers with an array of its own', async () => {
  const events = sessionLog([
    systemMessage(),                                                                                     // 0
    userMessage({ text: 'same-needle ask' }),                                                            // 1  the head row holds the literal too
    assistantMessage({ text: 'same-needle reply' }),                                                     // 2
  ]);
  const scan = createHistoryScan({ reader: readerOf([seed('order', events, [[1, { u: 'same-needle ask', note: 'same-needle note', end: 2 }]])]), literals: ['same-needle'] });
  const hits = await scan.hitsOf(0);
  assert.deepEqual(hits.map(({ surface, ordinal }) => [surface, ordinal ?? null]), [['note', null], ['log', 1], ['log', 2]]);
  hits.reverse();
  assert.deepEqual((await scan.hitsOf(0)).map(({ surface }) => surface), ['note', 'log', 'log']);
});

test('a member whose log cannot be read gives the notes of its blocks, each a unit of an unavailable block placed by the order the blocks have, and the reader names it unread', async () => {
  for (const [anchor, time, note] of [['1', 1, 'first scan-needle'], ['5', 2, 'second scan-needle']]) {
    store.upsertTurnNotes([{ sourceSessionId: 'scan-gone', anchorUuid: anchor, uText: '', uOriginalChars: 0, note, searchTerms: '', sourceTimestamp: time, slotEnd: null }]);
  }
  const reader = readerOf([member('scan-gone', { locator: 'scan-gone-log' })]);
  const hits = await createHistoryScan({ reader, literals: ['scan-needle'] }).hitsOf(0);
  assert.deepEqual(hits.map(({ surface, text }) => [surface, text]), [['note', 'first scan-needle'], ['note', 'second scan-needle']]);
  assert.deepEqual(hits.map(({ unit }) => [unit.block.unavailable, unit.at]), [[true, 0], [true, 1]]);
  assert.deepEqual(reader.unreadMembers(), [0]);
});

test('the range scope takes a log row by its row and a note by the block meeting the range, and the blocks scope takes the rows those blocks cover and their notes alone', async () => {
  const lineage = [SHAPE];
  const reader = readerOf(lineage);
  const scan = createHistoryScan({ reader, literals: ['alpha', 'beta', 'gamma'] });
  const rangeOf = async text => ({ range: await resolveHistoryRange(parseHistoryRange(text), reader.members, member => reader.intervalOf(member.index)) });
  assert.deepEqual((await scan.hitsOf(0, await rangeOf('S1:4-S1:5'))).map(({ surface, ordinal }) => [surface, ordinal ?? null]), [['note', null], ['log', 5]]);
  assert.deepEqual((await scan.hitsOf(0, await rangeOf('S1:6'))).map(({ surface }) => surface), []);
  const [block] = (await reader.blocksOf(0)).blocks;
  assert.deepEqual((await scan.hitsOf(0, { blocks: [block] })).map(({ surface, ordinal }) => [surface, ordinal ?? null]), [['note', null], ['log', 2], ['log', 3]]);
  assert.deepEqual(await scan.hitsOf(0, { blocks: [] }), []);
});

// Two members of one log: the first holds the rows to 6, the second those after. The block B is the first member's (rows 5 to 10)
// and block D, the second member's, has its key at row 8, inside B's rows.
const SHARED = (() => {
  const events = sessionLog([
    systemMessage(),                                                                                     // 0
    userMessage({ text: 'ask one' }),                                                                    // 1  block B
    assistantMessage({ text: 'work' }),                                                                  // 2
    assistantMessage({ text: 'more' }),                                                                  // 3
    assistantMessage({ text: 'again' }),                                                                 // 4
    userMessage({ text: 'ask two' }),                                                                    // 5
    assistantMessage({ text: 'noted' }),                                                                 // 6
    assistantMessage({ text: 'tail row' }),                                                              // 7
    userMessage({ text: 'ask three' }),                                                                  // 8  block D, the second member's
    assistantMessage({ text: 'tail again' }),                                                            // 9
    assistantMessage({ text: 'done' }),                                                                  // 10
  ]);
  return [
    seed('shared-scan', events, [[1, { u: 'ask one', note: 'block B note-needle', end: 10 }], [8, { u: 'ask three', note: 'block D note-needle', end: 10 }]], { window: { after: null, through: events[6].time } }),
    member('shared-scan', { window: { after: events[6].time, through: Number.MAX_SAFE_INTEGER } }),
  ];
})();

test('the blocks scope takes the note of a block by its identity: the note of another block keyed inside a chosen block\'s rows is not taken', async () => {
  const reader = readerOf(SHARED);
  const scan = createHistoryScan({ reader, literals: ['note-needle'] });
  const [blockB] = (await reader.blocksOf(0)).blocks;
  const [blockD] = (await reader.blocksOf(1)).blocks;
  assert.deepEqual([blockB.key, blockB.end, blockD.key], [1, 10, 8]);
  const taken = [...await scan.hitsOf(0, { blocks: [blockB] }), ...await scan.hitsOf(1, { blocks: [blockB] })];
  assert.deepEqual(taken.map(({ unit }) => unit.block), [blockB]);
});

test('each Source is read once however many members, calls and scopes ask for it', async () => {
  opened.length = 0;
  const reader = readerOf(SHARED);
  const scan = createHistoryScan({ reader, literals: ['note-needle', 'tail'] });
  for (const index of [1, 0, 1, 0]) await scan.hitsOf(index);
  await scan.hitsOf(0, { blocks: (await reader.blocksOf(0)).blocks });
  assert.deepEqual(opened, ['shared-scan']);
});

test('a note hit and a log hit of one block share one unit across members: the block\'s note and a row of it the next member holds are counted under one unit', async () => {
  const reader = readerOf(SHARED);
  const scan = createHistoryScan({ reader, literals: ['block B note-needle', 'tail row'] });
  const [note] = await scan.hitsOf(0);
  const row = (await scan.hitsOf(1)).find(hit => hit.surface === 'log');
  assert.deepEqual([note.surface, row.surface, row.ordinal], ['note', 'log', 6 + 1]);
  assert.equal(row.unit, note.unit, 'one unit object for the block, whichever member\'s scan the hit came from');
  assert.deepEqual([row.unit.index, row.unit.at, row.unit.block.key], [0, 1, 1], 'the block is the member that admits it');
});

// A reader whose placement calls are counted: the calls and the rows each asked about.
function countedReader(reader) {
  const counts = { single: 0, batches: [] };
  return {
    counts,
    reader: {
      ...reader,
      blockCovering: (...args) => { counts.single++; return reader.blockCovering(...args); },
      blocksCovering: (index, rows) => { counts.batches.push(rows.length); return reader.blocksCovering(index, rows); },
    },
  };
}

test('a member\'s log hits are filed under their blocks in one call, not one placement for each hit', async () => {
  const count = 3000;
  const events = sessionLog([
    systemMessage(), userMessage({ text: 'ask many' }),
    ...Array.from({ length: count }, (_, i) => assistantMessage({ text: `many-needle ${i}` })),
    userMessage({ text: 'ask again' }), assistantMessage({ text: 'many-needle last' }),
  ]);
  const lineage = [seed('batch', events, [[1, { u: 'ask many', note: 'many', end: count + 1 }], [count + 2, { u: 'ask again', note: 'again', end: count + 3 }]])];
  const { reader, counts } = countedReader(readerOf(lineage));
  const hits = await createHistoryScan({ reader, literals: ['many-needle'] }).hitsOf(0);
  assert.equal(hits.length, count + 1);
  assert.equal(counts.single, 0);
  assert.deepEqual(counts.batches, [count + 1], 'one call for the member, over every row it hit');
  assert.equal(hits.at(-1).unit.block.key, count + 2);
  assert.equal(hits[0].unit.block.key, 1);
});
