// test/turn-read-service.test.js — the turn read service both hosts hand their read tools: lineage from the newest delivery into the session, the notes of the lineage as text, the headlines of chosen lineage positions, and the recovery each failure answers with.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTurnReadService } from '../lib/turn-read-service.js';
import { createClaudeCodeDialogueProjection } from '../lib/harness/claude-code/history-turn-rules.js';
import {
  NO_HANDOFF_LOADED, NO_HANDOFF_MESSAGE, HISTORY_QUERY_MESSAGE, HISTORY_UNREADABLE_MESSAGE, UNUSABLE_POSITIONS_MESSAGE,
  labelOutOfRangeMessage, rowUnplacedMessage, withHeadlinesRecovery,
} from '../lib/turn-tool-recovery.js';
import { HISTORY_QUERY_LITERALS, estimateWireTokens } from '../lib/turn-history-budget.js';
import { DEFAULT_CTP, HANDOFF_MAX_NEXT_TASK_CHARS, LINEAGE_HEADLINE_TOKEN_BUDGET } from '../lib/constants.js';
import { assistantToolUse, chain, observationsOf, toolResult, ts, userMessage } from './helpers/transcript-fixtures.js';

const NO_SOURCE = { read: async () => ({ status: 'unavailable', observations: [] }) };

// One delivered handoff heading a one-session lineage: the reads the lineage walk makes, and nothing else.
// It is prepared after the fixture Sources' last row, so its window holds every turn of a Source.
function deliveredStore() {
  return {
    findLatestDeliveryInSession: () => ({ handoffId: 7 }),
    getHandoff: (id) => (id === 7
      ? { handoffId: 7, projectId: 'p', sessionId: 's-a', transcriptPath: '/t/a.jsonl',
        createdAt: Date.parse('2026-07-02T00:00:00Z') }
      : null),
    findParentDelivery: () => null,
  };
}

// A delivered handoff heading a three-session lineage, s-a then s-b then s-c, labelled S1 to S3. Only the
// reads the lineage walk and the headline projection make: a member's headline is the next task of the
// handoff its predecessor produced and the root's is its own opening, so the head handoff's task is nobody's.
// Two next tasks of the cap's length cost more than the headline budget, so an answer that holds both whole
// is not the bounded list a load carries.
const longTask = (tag) => tag + '字'.repeat(HANDOFF_MAX_NEXT_TASK_CHARS - tag.length);
const handoffRow = (handoffId, sessionId, day, nextTask) => ({
  handoffId, projectId: 'p', sessionId, transcriptPath: `/t/${sessionId}.jsonl`,
  createdAt: Date.parse(`2026-07-0${day}T00:00:00Z`), nextTask,
});
const HANDOFFS = {
  5: handoffRow(5, 's-a', 1, longTask('二')),
  6: handoffRow(6, 's-b', 2, longTask('三')),
  7: handoffRow(7, 's-c', 3, 'task of the session after the lineage'),
};
const noteRow = (turnNoteId, uText) => ({ turnNoteId, uText, note: 'noted', sourceTimestamp: 1 });
const ROWS = { 's-a': [noteRow(1, 'first ask')], 's-b': [noteRow(2, 'second ask')], 's-c': [noteRow(3, 'third ask')] };

function lineageStore({ rows = ROWS, ...over } = {}) {
  return {
    findLatestDeliveryInSession: () => ({ handoffId: 7 }),
    getHandoff: (id) => HANDOFFS[id] ?? null,
    findParentDelivery: (_project, sessionId) => ({ 's-c': HANDOFFS[6], 's-b': HANDOFFS[5] })[sessionId] ?? null,
    listTurnNotes: (sessionId) => rows[sessionId] ?? [],
    ...over,
  };
}

function service(over = {}) {
  return createTurnReadService({
    store: () => deliveredStore(),
    sessionId: () => 'sid',
    projectId: () => 'proj-read',
    dialogueSource: NO_SOURCE,
    dialogueProjection: createClaudeCodeDialogueProjection(),
    ...over,
  });
}

test('an empty lineage answers no_handoff_loaded to the headlines, and the notes, the search and the locate with the sentence of their own', async () => {
  const asked = [];
  const reads = service({
    store: () => ({ findLatestDeliveryInSession: (sid) => { asked.push(sid); return null; } }),
  });
  await assert.rejects(() => reads.historyNotes({}), { message: NO_HANDOFF_MESSAGE });
  await assert.rejects(() => reads.historyGrep({ q: ['x'] }), { message: NO_HANDOFF_MESSAGE });
  await assert.rejects(() => reads.historyLocate({ q: ['x'] }), { message: NO_HANDOFF_MESSAGE });
  assert.deepEqual(await reads.lineageHeadlines({ k: '1' }), NO_HANDOFF_LOADED);
  assert.deepEqual(asked, ['sid', 'sid', 'sid', 'sid'], 'each read resolves the lineage of the session the thunk names');
});

// ── historyNotes ───────────────────────────────────────────────────────────────

// One Claude Code Source of three rows, the user's ask on the first, and one block stored over all of them.
const notesObservations = () => observationsOf(chain([
  userMessage({ uuid: 'u-1', text: 'ask', timestamp: ts(1) }),
  assistantToolUse({ uuid: 'a-1', messageId: 'm-1', toolUseId: 'tu-1', name: 'Bash', input: { command: 'ls' }, timestamp: ts(2) }),
  toolResult({ uuid: 'r-1', toolUseId: 'tu-1', content: 'listing', timestamp: ts(3) }),
]));
const NOTE_ROW = { turnNoteId: 1, anchorUuid: 'u-1', uText: 'ask', uOriginalChars: 3, note: 'noted', slotEnd: 3, sourceTimestamp: Date.parse(ts(1)) };
// The same delivered handoff prepared between the second row and the third: its member holds rows 1 and 2 of the log only.
const preparedAfterTwoRows = () => ({
  ...deliveredStore(),
  getHandoff: id => ({ ...deliveredStore().getHandoff(id), createdAt: Date.parse(ts(2)) }),
  listTurnNotes: () => [NOTE_ROW],
});
const NOT_HELD = 'S1:3 belongs to no session of this lineage; S1 covers S1:1-2.';
const notes = (over = {}) => service({
  store: () => ({ ...deliveredStore(), listTurnNotes: () => [NOTE_ROW] }),
  dialogueSource: { read: async () => ({ status: 'ok', observations: notesObservations() }) },
  ...over,
});

test('historyNotes answers the notes as the text a model reads, whole or by range', async () => {
  const whole = ['S1  /t/a.jsonl', '', 'S1:1-3', 'S1:1 U: ask', '| noted'].join('\n');
  assert.equal(await notes().historyNotes({}), whole);
  assert.equal(await notes().historyNotes(), whole);
  assert.equal(await notes().historyNotes({ range: 'S1:2' }), whole);
  assert.equal(await notes().historyNotes({ range: null }), whole);
  assert.equal(await notes().historyNotes({ range: 'S1:9' }), 'no notes in S1:9', 'a log read to its end holds every row after the last one, which meets no block');
});

test('a range that is the empty string is a range, not the omission of one: only null and undefined read the whole lineage', async () => {
  await assert.rejects(() => notes().historyNotes({ range: '' }));
});

test('historyNotes throws the sentence of a range that names no session, and of a row no session holds', async () => {
  await assert.rejects(() => notes().historyNotes({ range: 'S9' }), { message: labelOutOfRangeMessage({ label: 'S9', count: 1 }) });
  await assert.rejects(() => notes({ store: preparedAfterTwoRows }).historyNotes({ range: 'S1:3' }), { message: NOT_HELD });
  await assert.rejects(() => notes().historyNotes({ range: 'S1:2-S2' }), { message: labelOutOfRangeMessage({ label: 'S2', count: 1 }) });
  // A member whose window holds none of the log's rows has no span to name.
  const early = { ...deliveredStore(), getHandoff: id => ({ ...deliveredStore().getHandoff(id), createdAt: Date.parse('2026-06-01T00:00:00Z') }), listTurnNotes: () => [] };
  await assert.rejects(() => notes({ store: () => early }).historyNotes({ range: 'S1:2' }), { message: rowUnplacedMessage({ label: 'S1', row: 2, covers: null }) });
  assert.equal(rowUnplacedMessage({ label: 'S1', row: 2, covers: null }), 'S1:2 belongs to no session of this lineage.');
});

test('historyNotes throws the one read-failure sentence for a log it cannot read and a store that fails', async () => {
  const failing = { read: async () => ({ status: 'unavailable', observations: [] }) };
  await assert.rejects(() => notes({ dialogueSource: failing }).historyNotes({ range: 'S1:2' }), { message: HISTORY_UNREADABLE_MESSAGE });
  await assert.rejects(() => notes({ dialogueSource: { read: async () => { throw new Error('boom'); } } }).historyNotes({}), { message: HISTORY_UNREADABLE_MESSAGE });
  await assert.rejects(() => notes({ store: () => ({ ...deliveredStore(), listTurnNotes: () => { throw new Error('database is locked'); } }) }).historyNotes({}), { message: HISTORY_UNREADABLE_MESSAGE });
  // A log that cannot be read answers its notes without addresses where no row address asks for the log.
  assert.equal(await notes({ dialogueSource: failing }).historyNotes({}), ['S1  /t/a.jsonl', '', 'S1 (rows unavailable)', 'U: ask', '| noted'].join('\n'));
});

test('every historyNotes call reads the store and the log again: what changed between two calls is in the second answer', async () => {
  let note = 'first note';
  let logReads = 0;
  const reads = notes({
    store: () => ({ ...deliveredStore(), listTurnNotes: () => [{ ...NOTE_ROW, note }] }),
    dialogueSource: { read: async () => { logReads++; return { status: 'ok', observations: notesObservations() }; } },
  });
  assert.ok((await reads.historyNotes({})).endsWith('| first note'));
  note = 'second note';
  assert.ok((await reads.historyNotes({})).endsWith('| second note'));
  assert.equal(logReads, 2, 'the log is read once for each call');
});

// ── historyGrep ────────────────────────────────────────────────────────────────

test('historyGrep answers the hits as the text a model reads, whole or by range, and no longer answers as turnSearch', async () => {
  const whole = ['S1  /t/a.jsonl', '', 'S1:1-3', 'S1:1 U: ask', 'S1:3 R: listing', '| noted'].join('\n');
  assert.equal(await notes().historyGrep({ q: ['LISTING'] }), whole);
  assert.equal(await notes().historyGrep({ q: ['listing'], range: 'S1:3' }), whole);
  assert.equal(await notes().historyGrep({ q: ['listing'], range: null }), whole);
  assert.equal(await notes().historyGrep({ q: ['listing', 'LISTING'] }), whole, 'literals that fold to one are one');
  assert.equal(await notes().historyGrep({ q: 'listing' }), await notes().historyGrep({ q: ['listing'] }), 'a string is one literal');
  assert.equal(await notes().historyGrep({ q: 'R: listing' }), await notes().historyGrep({ q: ['R: listing'] }), 'a string with spaces is one literal, not split');
  assert.equal(await notes().historyGrep({ q: ['nowhere'] }), 'no hit in S1');
  assert.equal(notes().turnSearch, undefined);
});

test('historyGrep refuses a q that is not 1 to HISTORY_QUERY_LITERALS non-blank literals short enough for a row, before any read', async () => {
  assert.equal(HISTORY_QUERY_MESSAGE, `q takes 1 to ${HISTORY_QUERY_LITERALS} literals, none blank, each short enough to print whole on one row.`);
  const reads = service({ store: () => { throw new Error('nothing is read for a q that is refused'); } });
  const tooMany = Array.from({ length: HISTORY_QUERY_LITERALS + 1 }, (_, i) => `lit${i}`);
  for (const q of [null, '  ', [], [''], ['  '], ['a', '\n'], tooMany, ['x'.repeat(5000)], [1]]) {
    await assert.rejects(() => reads.historyGrep({ q }), { message: HISTORY_QUERY_MESSAGE }, JSON.stringify(q)?.slice(0, 40));
  }
  await assert.rejects(() => reads.historyGrep({ q: undefined }), { message: HISTORY_QUERY_MESSAGE });
  await assert.rejects(() => reads.historyGrep(), { message: HISTORY_QUERY_MESSAGE });
});

test('historyGrep throws the sentence of a range that names no session, and of a row no session holds', async () => {
  await assert.rejects(() => notes().historyGrep({ q: ['x'], range: 'S9' }), { message: labelOutOfRangeMessage({ label: 'S9', count: 1 }) });
  await assert.rejects(() => notes({ store: preparedAfterTwoRows }).historyGrep({ q: ['x'], range: 'S1:3' }), { message: NOT_HELD });
  await assert.rejects(() => notes().historyGrep({ q: ['x'], range: '' }));
});

test('historyGrep throws the one read-failure sentence for a row address in a log it cannot read and for a store that fails', async () => {
  const failing = { read: async () => ({ status: 'unavailable', observations: [] }) };
  await assert.rejects(() => notes({ dialogueSource: failing }).historyGrep({ q: ['x'], range: 'S1:2' }), { message: HISTORY_UNREADABLE_MESSAGE });
  await assert.rejects(() => notes({ dialogueSource: { read: async () => { throw new Error('boom'); } } }).historyGrep({ q: ['x'] }), { message: HISTORY_UNREADABLE_MESSAGE });
  await assert.rejects(() => notes({ store: () => ({ ...deliveredStore(), listTurnNotes: () => { throw new Error('database is locked'); } }) }).historyGrep({ q: ['ask'] }), { message: HISTORY_UNREADABLE_MESSAGE });
  // A log that cannot be read is no failure of the whole search: its member is named where nothing asks for a row of it.
  assert.equal(await notes({ dialogueSource: failing }).historyGrep({ q: ['x'] }), 'no hit in S1\nnot read: S1');
});

test('every historyGrep call reads the store and the log again', async () => {
  let note = 'first note';
  let logReads = 0;
  const reads = notes({
    store: () => ({ ...deliveredStore(), listTurnNotes: () => [{ ...NOTE_ROW, note }] }),
    dialogueSource: { read: async () => { logReads++; return { status: 'ok', observations: notesObservations() }; } },
  });
  assert.ok((await reads.historyGrep({ q: ['listing'] })).endsWith('| first note'));
  note = 'second note';
  assert.ok((await reads.historyGrep({ q: ['listing'] })).endsWith('| second note'));
  assert.equal(logReads, 2);
});

test('a failing store answers the headlines the retryable recovery result, and the notes, the search and the locate the read-failure sentence', async () => {
  const reads = service({ store: () => ({ findLatestDeliveryInSession: () => { throw new Error('database is locked'); } }) });
  await assert.rejects(() => reads.historyNotes({}), { message: HISTORY_UNREADABLE_MESSAGE });
  await assert.rejects(() => reads.historyGrep({ q: ['x'] }), { message: HISTORY_UNREADABLE_MESSAGE });
  await assert.rejects(() => reads.historyLocate({ q: ['x'] }), { message: HISTORY_UNREADABLE_MESSAGE });
  assert.deepEqual(await reads.lineageHeadlines({ k: '1' }),
    withHeadlinesRecovery({ error: 'lineage_headlines_unavailable', retryable: true }));
});

// ── historyLocate ──────────────────────────────────────────────────────────────

test('historyLocate answers the blocks the remembered words reach as the text a model reads, whole or by range', async () => {
  const whole = ['S1  /t/a.jsonl', '', 'S1:1-3', 'S1:1 U: ask', '| noted'].join('\n');
  assert.equal(await notes().historyLocate({ q: ['NOTED'] }), whole);
  assert.equal(await notes().historyLocate({ q: ['noted', 'absent'], range: 'S1:2' }), whole);
  assert.equal(await notes().historyLocate({ q: ['noted'], range: null }), whole);
  assert.equal(await notes().historyLocate({ q: 'NOTED' }), whole, 'a string is one literal');
  assert.equal(await notes().historyLocate({ q: ['nowhere'] }), 'no stored note mentions these; notes cover S1');
  assert.equal(notes().turnLocate, undefined);
});

test('historyLocate refuses a q that is no query, before any read, with the sentence the search refuses with', async () => {
  const reads = service({ store: () => { throw new Error('nothing is read for a q that is refused'); } });
  const tooMany = Array.from({ length: HISTORY_QUERY_LITERALS + 1 }, (_, i) => `lit${i}`);
  for (const q of [undefined, null, '  ', [], [''], ['  '], tooMany, ['x'.repeat(5000)], [1]]) {
    await assert.rejects(() => reads.historyLocate({ q }), { message: HISTORY_QUERY_MESSAGE }, JSON.stringify(q)?.slice(0, 40));
  }
  await assert.rejects(() => reads.historyLocate(), { message: HISTORY_QUERY_MESSAGE });
});

test('historyLocate throws the sentence of a range that names no session, and of a row no session holds', async () => {
  await assert.rejects(() => notes().historyLocate({ q: ['x'], range: 'S9' }), { message: labelOutOfRangeMessage({ label: 'S9', count: 1 }) });
  await assert.rejects(() => notes({ store: preparedAfterTwoRows }).historyLocate({ q: ['x'], range: 'S1:3' }), { message: NOT_HELD });
});

test('historyLocate throws the one read-failure sentence for a row address in a log it cannot read and for a store that fails', async () => {
  const failing = { read: async () => ({ status: 'unavailable', observations: [] }) };
  await assert.rejects(() => notes({ dialogueSource: failing }).historyLocate({ q: ['x'], range: 'S1:2' }), { message: HISTORY_UNREADABLE_MESSAGE });
  await assert.rejects(() => notes({ store: () => ({ ...deliveredStore(), listTurnNotes: () => { throw new Error('database is locked'); } }) }).historyLocate({ q: ['noted'] }), { message: HISTORY_UNREADABLE_MESSAGE });
});

// ── lineageHeadlines ───────────────────────────────────────────────────────────

const headlines = (over) => service({ store: () => lineageStore(over) });

test('lineageHeadlines answers no_handoff_loaded whatever k is, even an undefined one', async () => {
  const reads = service({ store: () => ({ findLatestDeliveryInSession: () => null }) });
  for (const k of ['1', '1,3', '2-5', 'S3', '', '1,,2', undefined]) {
    assert.deepEqual(await reads.lineageHeadlines({ k }), NO_HANDOFF_LOADED, String(k));
  }
  assert.deepEqual(await reads.lineageHeadlines(), NO_HANDOFF_LOADED);
});

test('lineageHeadlines answers the complete headlines of the positions it is given, with no recovery', async () => {
  assert.deepEqual(await headlines().lineageHeadlines({ k: '1,3' }), {
    lineage: [
      { label: 'S1', headline: 'first ask' },
      { label: 'S3', headline: HANDOFFS[6].nextTask },
    ],
  });
});

test('lineageHeadlines is not bounded: it answers the entries a load would have collapsed', async () => {
  const answer = await headlines().lineageHeadlines({ k: '1-3' });
  assert.deepEqual(answer.lineage.map(({ label }) => label), ['S1', 'S2', 'S3']);
  assert.deepEqual(answer.lineage.map(({ headline }) => headline),
    ['first ask', HANDOFFS[5].nextTask, HANDOFFS[6].nextTask]);
  assert.ok(estimateWireTokens(answer, DEFAULT_CTP) > LINEAGE_HEADLINE_TOKEN_BUDGET);
});

test('lineageHeadlines throws the one positions sentence for a position the lineage lacks', async () => {
  const reads = headlines();
  for (const k of ['4', '3-4', '1,9', '1-99999999999999']) {
    await assert.rejects(() => reads.lineageHeadlines({ k }), { message: UNUSABLE_POSITIONS_MESSAGE }, k);
  }
  // A session whose window holds no rows keeps its label but has no entry, so its position is a gap.
  const gapped = headlines({ rows: { ...ROWS, 's-b': [] } });
  assert.deepEqual((await gapped.lineageHeadlines({ k: '1,3' })).lineage.map(({ label }) => label), ['S1', 'S3']);
  for (const k of ['2', '1-3', '2-3']) {
    await assert.rejects(() => gapped.lineageHeadlines({ k }), { message: UNUSABLE_POSITIONS_MESSAGE }, k);
  }
});

test('lineageHeadlines throws the same sentence for a k that breaks the grammar, before it reads any turn note', async () => {
  const reads = headlines({ listTurnNotes: () => { throw new Error('turn notes are not read for a malformed k'); } });
  for (const k of ['', 'S1', '0', '03', '3-2', '1,,2', '1 - 2', undefined, 3]) {
    await assert.rejects(() => reads.lineageHeadlines({ k }), { message: UNUSABLE_POSITIONS_MESSAGE }, String(k));
  }
  await assert.rejects(() => reads.lineageHeadlines(), { message: UNUSABLE_POSITIONS_MESSAGE });
});

test('lineageHeadlines answers a retryable unavailable result when the store fails', async () => {
  const expected = withHeadlinesRecovery({ error: 'lineage_headlines_unavailable', retryable: true });
  assert.equal(expected.retryable, true);
  assert.equal(typeof expected.recovery, 'string');
  assert.ok(expected.recovery.length > 0);
  const thrown = (message) => () => { throw new Error(message); };
  // The delivery lookup fails before the lineage resolves; the turn-note read fails only after it has.
  for (const over of [
    { findLatestDeliveryInSession: thrown('database is locked') },
    { listTurnNotes: thrown('database is locked') },
  ]) {
    assert.deepEqual(await headlines(over).lineageHeadlines({ k: '1' }), expected, Object.keys(over)[0]);
  }
});
