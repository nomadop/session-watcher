// test/session-watcher.handoff-keywords.test.js — `prepareHandoff` with keywords, over the real Store, the real Dialogue seam of DSH and the Lineage the
// parent edge gives: what a registration freezes into the topic table (the contract of `docs/superpowers/plans/2026-12-20-topic-store.md`, "登记" and the eight
// invariants), that the `keywords` column of a handoff row is neither written nor read, and that no refusal and no failure of the registration fails the handoff.
// Shape and verdicts are tested in test/handoff-keywords.test.js; topic row persistence is tested in test/store.topic-row.test.js.
// The registrations of the two hosts are the wiring tests' (`test/index.mcp-wiring.test.js`, `test/dsh.handoff-bound.integration.test.js`).
import test, { beforeEach, afterEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { SessionWatcher } from '../lib/session-watcher.js';
import { createHandoffComposition } from '../lib/handoff.js';
import { DEFAULT_CTP, TOPIC_REGISTER_TOKENS } from '../lib/constants.js';
import { cueText } from '../lib/cue.js';
import { SLOT_CUE_CHARS } from '../lib/constants.js';
import { KEYWORD_REASONS, overBudgetReason } from '../lib/handoff-keywords.js';
import { grepHistory } from '../lib/history-grep.js';
import { itemLines, renderHistory } from '../lib/history-render.js';
import { forNewHandoff } from '../lib/lineage.js';
import { modelPolicyFor } from '../lib/model-policy.js';
import { openStore, closeStore } from '../lib/store.js';
import { estimateTextTokens } from '../lib/turn-history-budget.js';
import { createDshDialogueSource } from '../lib/harness/dsh/dialogue-source.js';
import { createDshDialogueProjection } from '../lib/harness/dsh/history-turn-rules.js';
import { loadedTokenOf } from '../dsh/src/handoff-text.js';
import { assistantMessage, sessionLog, systemMessage, toolResult, userMessage } from './helpers/dsh-events.js';
import { ccRig } from './helpers/attribution-fixtures.js';
import { _seedTopicRows } from './helpers/handoff-seed.js';

// The factory a watcher takes to project the surface.
const { createSurfaceProjection } = ccRig();

const PROJECT = 'proj-keywords';
const PARENT_AT = Date.UTC(2026, 9, 1);
const LOADED_AT = Date.UTC(2026, 9, 2);
const NOW = Date.UTC(2026, 9, 10);

let dir;
let store;
const logs = new Map();
let reads;

const dialogueProjection = createDshDialogueProjection({ loadedTokenOf });
const shapeSource = createDshDialogueSource({
  readSession: async (id) => {
    if (!logs.has(id)) throw new Error(`no log for ${id}`);
    return { events: logs.get(id) };
  },
});
const dialogueSource = { read: async (locator, options) => { reads.push(locator); return shapeSource.read(locator, options); } };

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sw-handoff-keywords-'));
  store = openStore(join(dir, 't.sqlite'));
  logs.clear();
  reads = [];
});
afterEach(() => {
  closeStore(store);
  rmSync(dir, { recursive: true, force: true });
});

const MEASUREMENT = {
  segment: 2, turnSeq: 14, epochModel: 'claude-opus-4-8',
  measurement: { L: 90000, B: 60000, bDefault: 55000, g: 900, gBar: 700, mf: 0.3, br: 0.12, u: 3, pp: 0.31, x: 1.6, dhat: 0.2, cRatio: 12.5, dead: 42000, sessionFloor: 45000 },
  paths: [],
};

function fakeEngine() {
  return {
    ingest: () => ({ newCalls: 0, revisedCalls: 0, newResourceKeys: [], closedSegments: [], diagnostics: [] }),
    closeCurrentSegment: () => ({ closedSegments: [], diagnostics: [] }),
    getStatus: () => ({ L: 90000, B: 60000, bDefault: 55000, g: 900, x: 1.6, dhat: 0.2, xSweet: 1.2, u: 3, pp: 0.31, mf: 0.3, br: 0.12, model: 'claude-opus-4-8', latestMeasuredModel: 'claude-opus-4-8', segment: 2, turnSeq: 14 }),
    getHistory: () => [],
    getBucketData: () => ({ dead: 42000, paths: [], residual: [], totalB: 60000, totalL: 90000, bDefault: 55000, totalResidualRaw: 30000, totalResidual: 30000, currentTurnSeq: 14, segment: 2 }),
    getHandoffMeasurement: () => structuredClone(MEASUREMENT),
    heldLines: () => new Map(),
    scoreCandidates: () => [],
    readRateLampFrame: () => ({ status: {}, progress: {}, samples: [], turnSeq: 14, foldedCallSeq: 4 }),
    refreshReadPolicies: () => ({ changed: false, diagnostics: [] }),
  };
}

let tokenSeq = 0;
function watcherOf({ sessionId = 'sid-child', projectId = PROJECT, now = () => NOW } = {}) {
  return new SessionWatcher({
    sessionId,
    sourceLocator: sessionId,
    projectId,
    projectRoot: dir,
    turnNotesRoot: join(dir, 'turn-notes'),
    handoffComposition: createHandoffComposition({ now, randomInt: () => (tokenSeq++) % 256 }),
    loaderVersion: '9.9.9',
    store,
    dialogueSource,
    dialogueProjection,
    createEngine: fakeEngine,
    createSurfaceProjection,
    createMeasurementProjection: () => ({ project: () => ({ records: [], diagnostics: [] }), finishSegment: () => ({ artifact: null, diagnostics: [] }) }),
    modelPolicyFor,
    now: () => NOW,
  });
}

const call = (id, name, args = {}) => ({ id, name, arguments: JSON.stringify(args) });

// A session of the lineage: its log (unless `events` is null, a log nobody can read) and the records its blocks are.
function seedSession(sessionId, events, records = []) {
  if (events !== null) logs.set(sessionId, events);
  for (const [seq, { u = '', note = null, end = null }] of records) {
    store.upsertTurnNotes([{
      sourceSessionId: sessionId, anchorUuid: String(seq), uText: u, uOriginalChars: u.length, note, searchTerms: '',
      sourceTimestamp: events === null ? PARENT_AT - 1000 * (10 - seq) : events[seq].time, slotEnd: end,
    }]);
  }
}

// A stored handoff of `sessionId` and, with `into`, its delivery into that session.
function seedHandoff({ sessionId = 'sid-parent', token, projectId = PROJECT, createdAt = PARENT_AT, into = null }) {
  const { handoffId } = store.insertHandoff({
    sessionId, segment: 1, loadToken: token, createdAt, pathsToKeep: '[]', summary: 'parent summary', summaryTokens: 3,
    projectId, transcriptPath: sessionId,
  });
  if (into !== null) store.insertHandoffLoad({ handoffId, sessionId: into, loadedAt: LOADED_AT, claimResult: 'primary' });
  return handoffId;
}

const table = (...entries) => entries.map(([topic, ...literals]) => ({ topic, literals }));
// The `keywords` column the handoff row still has: nothing writes it and nothing reads it, so the cases set and read it where it is kept.
const columnOf = token => store._db.prepare('SELECT keywords FROM handoff WHERE load_token = ?').get(token).keywords;
const setColumn = (token, held) => store._db.prepare('UPDATE handoff SET keywords = ? WHERE load_token = ?').run(JSON.stringify(held), token);
const handoffCount = () => store._db.prepare('SELECT COUNT(*) c FROM handoff').get().c;
const handoffIdOf = token => store.getHandoffByToken(token).handoffId;
// The rows of the topic table, oldest write first, the stored JSON read back. Task 1 has no read path of the table, so the cases read it where it is kept.
const topicRows = () => store._db.prepare('SELECT * FROM topic_row ORDER BY seq').all().map(row => ({ ...row, content: JSON.parse(row.content), literals: JSON.parse(row.literals) }));
const prepare = (watcher, keywords, extra = {}) => watcher.prepareHandoff({ summary: 'the summary', keywords, ...extra });
const reasonsOf = reply => reply.keywords.rejected.map(({ literal, reason }) => [literal, reason]);

// A parent session whose log and note hold what the lineage proves, a handoff of its own that the child session loaded, and the child's log; `parentColumn` is a table the parent's `keywords` column holds.
function lineageOf({ parentColumn = null, parentEvents, parentRecords, childEvents, childRecords = [], childId = 'sid-child' }) {
  seedSession('sid-parent', parentEvents ?? sessionLog([systemMessage(), userMessage({ text: 'parent ask' }), assistantMessage({ text: 'parent says PARENT-FIGURE-7' })]), parentRecords);
  seedHandoff({ token: 'parent-token', into: childId });
  if (parentColumn !== null) setColumn('parent-token', parentColumn);
  seedSession(childId, childEvents ?? sessionLog([systemMessage(), userMessage({ text: 'child ask' }), assistantMessage({ text: 'child says CHILD-FIGURE-3' })]), childRecords);
}

// Rows that print as the same number of tokens each, so that how many of them the budget holds is a count: the budget takes `FITS` of them with a row to spare.
const ROW_TOKENS = 150;
const FITS = TOPIC_REGISTER_TOKENS / ROW_TOKENS - 1;
const bigRow = words => assistantMessage({ text: words.padEnd(3 * ROW_TOKENS, ' padding') });
const rowsOf = (count, words) => Array.from({ length: count }, (_, at) => bigRow(`${words} ${at}`));
const segment = (...rows) => sessionLog([systemMessage(), userMessage({ text: 'child ask' }), ...rows]);

// What `history_grep` prints of the rows a registration stored, under the label and the Source label it prints them with: the stored items are rendered by the shared path and the
// label is the projection of the query, so the two texts are the same text where the stored form is what `history_grep` prints.
const renderedFrom = (rows, { label = 'S1', sourceLabel = 'sid-child' } = {}) => renderHistory({ members: [{ label, sourceLabel, items: rows.map(row => row.content) }] });
const lineageOfNewHandoff = sessionId => forNewHandoff({ store, projectId: PROJECT, sessionId, sourceLocator: sessionId, createdAt: NOW }).lineage;
const grepped = (sessionId, literals, range = null) => grepHistory({ store, lineage: lineageOfNewHandoff(sessionId), literals, range, dialogueSource, dialogueProjection });

describe('what a new handoff takes of its parent edge', () => {
  test('nothing of its row: the column of the parent edge is not read and the column of the new handoff is not written, the rows are those of this registration under the new handoff and the rows of the parent stay as they were', async () => {
    lineageOf({ parentColumn: table(['column only', 'PARENT-FIGURE-7']) });
    const parentId = handoffIdOf('parent-token');
    _seedTopicRows(store, parentId, table(['budget baseline', 'PARENT-FIGURE-7']), { projectId: PROJECT, sessionId: 'sid-parent', sourceLocator: 'sid-parent' });
    const parentRows = topicRows();
    const reply = await prepare(watcherOf(), [
      { topic: 'Budget Baseline', literals: ['CHILD-FIGURE-3'] },
      { topic: 'a new topic', literals: ['child ask'] },
    ]);
    assert.equal(reply.status, 'ready');
    assert.deepEqual(reply.keywords, { added: 2 });
    assert.equal(columnOf(reply.load_token), null, 'no table is written to the column');
    const rows = topicRows();
    assert.deepEqual(rows.slice(0, parentRows.length), parentRows);
    assert.deepEqual(rows.slice(parentRows.length).map(row => [row.handoff_id, row.topic_key, row.literals]), [
      [handoffIdOf(reply.load_token), 'budget baseline', ['CHILD-FIGURE-3']],
      [handoffIdOf(reply.load_token), 'a new topic', ['child ask']],
    ]);
  });

  test('a call that passes no keywords writes no row and leaves the column empty, whatever the column of its parent edge holds, and a handoff with no parent edge registers as any other', async () => {
    lineageOf({ parentColumn: table(['kept', 'PARENT-FIGURE-7']) });
    const carried = await watcherOf().prepareHandoff({ summary: 'no keywords here' });
    assert.equal(carried.keywords, undefined, 'a call without keywords is answered as before');
    assert.equal(columnOf(carried.load_token), null);
    assert.deepEqual(topicRows(), []);

    seedSession('sid-alone', sessionLog([systemMessage(), userMessage({ text: 'alone ask' }), assistantMessage({ text: 'ALONE-FIGURE-1' })]));
    const alone = await prepare(watcherOf({ sessionId: 'sid-alone' }), [{ topic: 'first', literals: ['ALONE-FIGURE-1'] }]);
    assert.deepEqual(alone.keywords, { added: 1 });
    assert.equal(columnOf(alone.load_token), null);
    assert.deepEqual(topicRows().map(row => [row.handoff_id, row.topic_key]), [[handoffIdOf(alone.load_token), 'first']]);
  });

  test('a handoff of another project that the session loaded is no parent: what only its log holds is not found', async () => {
    seedSession('sid-parent', sessionLog([systemMessage(), userMessage({ text: 'ask' }), assistantMessage({ text: 'ELSEWHERE-FIGURE-5' })]));
    seedHandoff({ token: 'foreign-token', projectId: 'another-project', into: 'sid-child' });
    seedSession('sid-child', sessionLog([systemMessage(), userMessage({ text: 'child ask' }), assistantMessage({ text: 'CHILD-FIGURE-3' })]));
    const reply = await prepare(watcherOf(), [{ topic: 'again', literals: ['ELSEWHERE-FIGURE-5', 'CHILD-FIGURE-3'] }]);
    assert.equal(reply.status, 'ready');
    assert.deepEqual(topicRows().map(row => [row.topic_key, row.literals]), [['again', ['CHILD-FIGURE-3']]]);
    assert.deepEqual(reasonsOf(reply), [['ELSEWHERE-FIGURE-5', KEYWORD_REASONS.notFound]]);
  });

  test('a topic and a literal the parent edge registered are registered again like any other: counted, with rows of their own under the new handoff, and the rows of the parent are not written over', async () => {
    lineageOf({});
    const parentId = handoffIdOf('parent-token');
    _seedTopicRows(store, parentId, table(['kept', 'CHILD-FIGURE-3']), { projectId: PROJECT, sessionId: 'sid-parent', sourceLocator: 'sid-parent' });
    const parentRows = topicRows();
    const reply = await prepare(watcherOf(), [{ topic: 'kept', literals: ['child-figure-3'] }]);
    assert.deepEqual(reply.keywords, { added: 1 });
    const rows = topicRows();
    assert.equal(rows.length, parentRows.length + 1);
    assert.deepEqual(rows.slice(0, parentRows.length), parentRows);
    assert.deepEqual([rows.at(-1).handoff_id, rows.at(-1).topic_key, rows.at(-1).literals], [handoffIdOf(reply.load_token), 'kept', ['child-figure-3']]);
  });
});

describe('which literals a registration keeps', () => {
  test('a literal is kept where the log of the segment or the note of a block of it holds it, the fold of ASCII letters being the search\'s, and a unit that several literals choose is one row of them all', async () => {
    lineageOf({
      childEvents: sessionLog([
        systemMessage(),
        userMessage({ text: 'child ask' }),
        assistantMessage({ text: 'Mixed Case Figure' }),
        assistantMessage({ text: 'filler' }),
      ]),
      childRecords: [[1, { u: 'child ask', note: 'the note settled NOTE-ONLY-FIGURE here', end: 3 }]],
    });
    const reply = await prepare(watcherOf(), [{ topic: 't', literals: ['mixed case figure', 'NOTE-ONLY-FIGURE'] }]);
    assert.equal(reply.keywords.rejected, undefined);
    const rows = topicRows();
    assert.equal(rows.length, 1, 'the block is the one unit of both literals');
    assert.equal(rows[0].unit_kind, 'block');
    assert.deepEqual(rows[0].literals, ['mixed case figure', 'NOTE-ONLY-FIGURE']);
  });

  test('only the segment is scanned: a literal that only the log or the note of an earlier member holds is refused as not found, whatever else its topic keeps', async () => {
    lineageOf({
      parentRecords: [[1, { u: 'parent ask', note: 'the parent settled PARENT-NOTE-FIGURE', end: 2 }]],
    });
    const reply = await prepare(watcherOf(), [{ topic: 't', literals: ['CHILD-FIGURE-3', 'PARENT-FIGURE-7', 'PARENT-NOTE-FIGURE'] }, { topic: 'only parent', literals: ['PARENT-FIGURE-7'] }]);
    assert.deepEqual(reply.keywords.rejected, [
      { topic: 't', literal: 'PARENT-FIGURE-7', reason: KEYWORD_REASONS.notFound },
      { topic: 't', literal: 'PARENT-NOTE-FIGURE', reason: KEYWORD_REASONS.notFound },
      { topic: 'only parent', literal: 'PARENT-FIGURE-7', reason: KEYWORD_REASONS.notFound },
      { topic: 'only parent', reason: KEYWORD_REASONS.topicNotStored },
    ]);
    assert.deepEqual(topicRows().map(row => [row.topic_key, row.literals]), [['t', ['CHILD-FIGURE-3']]]);
  });

  test('a literal no row and no note holds is refused as not found, a kept one beside it is stored, and the handoff is ready: the topic that kept none writes no row', async () => {
    lineageOf({});
    const reply = await prepare(watcherOf(), [{ topic: 't', literals: ['CHILD-FIGURE-3', 'NEVER-PRINTED'] }, { topic: 'lost', literals: ['ALSO-NEVER'] }]);
    assert.equal(reply.status, 'ready');
    assert.equal(reply.keywords.added, 1);
    assert.deepEqual(reply.keywords.rejected, [
      { topic: 't', literal: 'NEVER-PRINTED', reason: KEYWORD_REASONS.notFound },
      { topic: 'lost', literal: 'ALSO-NEVER', reason: KEYWORD_REASONS.notFound },
      { topic: 'lost', reason: KEYWORD_REASONS.topicNotStored },
    ]);
    assert.deepEqual(topicRows().map(row => row.topic_key), ['t']);
  });

  test('a note of a block of the segment whose log cannot be read still registers a literal, the block a unit at the place of its order among the blocks', async () => {
    seedSession('sid-parent', sessionLog([systemMessage(), userMessage({ text: 'parent ask' })]));
    seedHandoff({ token: 'parent-token', into: 'sid-child' });
    seedSession('sid-child', null);
    store.upsertTurnNotes([{
      sourceSessionId: 'sid-child', anchorUuid: '1', uText: 'child ask', uOriginalChars: 9, note: 'settled UNREADABLE-FIGURE-2 once', searchTerms: '', sourceTimestamp: PARENT_AT + 1000, slotEnd: null,
    }]);
    const reply = await prepare(watcherOf(), [{ topic: 't', literals: ['UNREADABLE-FIGURE-2'] }]);
    assert.equal(reply.keywords.rejected, undefined);
    const [row] = topicRows();
    assert.equal(row.unit_kind, 'block');
    assert.equal(row.unit_at, 0);
    assert.equal(row.content.block.unavailable, true);
    assert.equal(row.content.block.note, 'settled UNREADABLE-FIGURE-2 once');
  });

  test('a literal with a line break, an empty one and one longer than a row are refused before any log is read', async () => {
    lineageOf({});
    const reply = await prepare(watcherOf(), [{ topic: 't', literals: ['two\nlines', ' ', 'x'.repeat(100_000)] }]);
    assert.equal(reply.status, 'ready');
    assert.deepEqual(reply.keywords.rejected.map(({ reason }) => reason), [KEYWORD_REASONS.lineBreak, KEYWORD_REASONS.blank, KEYWORD_REASONS.tooLong, KEYWORD_REASONS.topicNotStored]);
    assert.deepEqual(reads, [], 'nothing was left to judge');
  });

  test('a literal sent twice to one topic is refused once, and a copy under another topic is judged for that topic', async () => {
    lineageOf({});
    const reply = await prepare(watcherOf(), [
      { topic: 'lost', literals: ['NEVER-PRINTED', 'never-printed', 'Never-Printed'] },
      { topic: ' LOST', literals: ['NEVER-PRINTED'] },
      { topic: 'other', literals: ['never-printed'] },
      { topic: 'kept', literals: ['CHILD-FIGURE-3', 'child-figure-3'] },
    ]);
    assert.deepEqual(reply.keywords.rejected, [
      { topic: 'lost', literal: 'NEVER-PRINTED', reason: KEYWORD_REASONS.notFound },
      { topic: 'lost', reason: KEYWORD_REASONS.topicNotStored },
      { topic: 'other', literal: 'never-printed', reason: KEYWORD_REASONS.notFound },
      { topic: 'other', reason: KEYWORD_REASONS.topicNotStored },
    ]);
    assert.equal(reply.keywords.added, 1);
    assert.deepEqual(topicRows().map(row => [row.topic_key, row.literals]), [['kept', ['CHILD-FIGURE-3']]]);
  });

  test('an item whose literals array is empty is no operation: nothing is refused, nothing is written and the answer says nothing was added', async () => {
    lineageOf({});
    const reply = await prepare(watcherOf(), [{ topic: 'nothing yet', literals: [] }]);
    assert.deepEqual(reply.keywords, { added: 0 });
    assert.deepEqual(topicRows(), []);
  });
});

describe('what the budget of a topic keeps', () => {
  test('rows that print fewer tokens than the budget holds are kept, and one row more that takes them over it is refused with the number of rows it is found in, the topic with it, and the handoff is ready', async () => {
    seedSession('sid-fit', segment(...rowsOf(FITS, 'COMMON')));
    const fit = await prepare(watcherOf({ sessionId: 'sid-fit' }), [{ topic: 't', literals: ['COMMON'] }]);
    assert.deepEqual(fit.keywords, { added: 1 });
    assert.equal(topicRows().length, FITS);

    seedSession('sid-over', segment(...rowsOf(FITS + 1, 'COMMON')));
    const over = await prepare(watcherOf({ sessionId: 'sid-over' }), [{ topic: 't', literals: ['COMMON'] }]);
    assert.equal(over.status, 'ready');
    assert.deepEqual(over.keywords.rejected, [
      { topic: 't', literal: 'COMMON', reason: `found in ${FITS + 1} rows, more than this topic keeps; use a longer or rarer fragment` },
      { topic: 't', reason: KEYWORD_REASONS.topicNotStored },
    ]);
    assert.equal(over.keywords.rejected[0].reason, overBudgetReason(FITS + 1));
    assert.equal(over.keywords.added, 0);
    assert.equal(topicRows().length, FITS, 'the refused topic wrote no row');
  });

  test('the units of a topic may print exactly as many tokens as the budget holds: they are kept at that, and one character more refuses the literal with the number of rows it is found in', async () => {
    // Twenty rows of a row each, the last as long as the budget still holds: the volume is measured as the registration measures it, the units apart by an empty line, each as it prints.
    const printedTokens = texts => estimateTextTokens(texts.map((text, at) => `S1:${at + 2} A: ${text}`).join('\n\n'), DEFAULT_CTP);
    const body = Array.from({ length: 19 }, (_, at) => `EXACT ${at}`.padEnd(3 * ROW_TOKENS, ' padding'));
    const texts = length => [...body, 'EXACT last'.padEnd(length, ' padding')];
    let length = 'EXACT last'.length;
    while (printedTokens(texts(length + 1)) <= TOPIC_REGISTER_TOKENS) length++;
    assert.equal(printedTokens(texts(length)), TOPIC_REGISTER_TOKENS, 'precondition: the rows print as many tokens as the budget holds');
    assert.ok(printedTokens(texts(length + 1)) > TOPIC_REGISTER_TOKENS, 'precondition: a character more takes them over it');

    seedSession('sid-exact', segment(...texts(length).map(text => assistantMessage({ text }))));
    const exact = await prepare(watcherOf({ sessionId: 'sid-exact' }), [{ topic: 't', literals: ['EXACT'] }]);
    assert.deepEqual(exact.keywords, { added: 1 });
    const kept = topicRows();
    assert.equal(kept.length, 20);
    assert.equal(estimateTextTokens(kept.map(row => itemLines('S1', row.content).join('\n')).join('\n\n'), DEFAULT_CTP), TOPIC_REGISTER_TOKENS, 'the rows as stored print as many tokens as the budget holds');

    seedSession('sid-more', segment(...texts(length + 1).map(text => assistantMessage({ text }))));
    const more = await prepare(watcherOf({ sessionId: 'sid-more' }), [{ topic: 't', literals: ['EXACT'] }]);
    assert.deepEqual(reasonsOf(more), [['EXACT', overBudgetReason(20)], [undefined, KEYWORD_REASONS.topicNotStored]]);
    assert.equal(more.keywords.added, 0);
    assert.equal(topicRows().length, 20, 'the refused topic wrote no row');
  });

  test('the budget is of one registration of one topic: two registrations that each fill it both keep their rows', async () => {
    seedSession('sid-a', segment(...rowsOf(FITS, 'COMMON')));
    seedSession('sid-b', segment(...rowsOf(FITS, 'COMMON')));
    const a = await prepare(watcherOf({ sessionId: 'sid-a' }), [{ topic: 't', literals: ['COMMON'] }]);
    const b = await prepare(watcherOf({ sessionId: 'sid-b' }), [{ topic: 't', literals: ['COMMON'] }]);
    assert.deepEqual([a.keywords, b.keywords], [{ added: 1 }, { added: 1 }]);
    const rows = topicRows();
    assert.equal(rows.length, 2 * FITS);
    assert.deepEqual([...new Set(rows.map(row => row.handoff_id))], [handoffIdOf(a.load_token), handoffIdOf(b.load_token)]);
  });

  test('literals are tried fewest rows first, however they were sent: the rarer one is kept and the commoner one refused with its own number', async () => {
    seedSession('sid-order', segment(...rowsOf(15, 'BIG'), ...rowsOf(10, 'SMALL')));
    const reply = await prepare(watcherOf({ sessionId: 'sid-order' }), [{ topic: 't', literals: ['BIG', 'SMALL'] }]);
    assert.deepEqual(reasonsOf(reply), [['BIG', overBudgetReason(15)]]);
    assert.equal(topicRows().length, 10);
    assert.deepEqual([...new Set(topicRows().map(row => JSON.stringify(row.literals)))], ['["SMALL"]']);
  });

  test('literals of as many rows as each other are tried in the order they were sent: the first sent is kept, the second refused', async () => {
    seedSession('sid-tie', segment(...rowsOf(12, 'AAA'), ...rowsOf(12, 'BBB')));
    const forward = await prepare(watcherOf({ sessionId: 'sid-tie' }), [{ topic: 't', literals: ['AAA', 'BBB'] }]);
    assert.deepEqual(reasonsOf(forward), [['BBB', overBudgetReason(12)]]);
    assert.deepEqual([...new Set(topicRows().map(row => JSON.stringify(row.literals)))], ['["AAA"]']);

    const reversed = await prepare(watcherOf({ sessionId: 'sid-tie' }), [{ topic: 'u', literals: ['BBB', 'AAA'] }]);
    assert.deepEqual(reasonsOf(reversed), [['AAA', overBudgetReason(12)]]);
    assert.deepEqual([...new Set(topicRows().filter(row => row.topic_key === 'u').map(row => JSON.stringify(row.literals)))], ['["BBB"]']);
  });

  test('the order of trial counts the rows and notes a literal is found in, not the units they make: the literal of more rows in one unit is tried after the one of fewer rows in more units', async () => {
    // XRAY is in five rows no block covers (five entries, five units), YANKEE in seventeen rows of one block (seventeen entries, one unit); each fits the budget alone and the two together do not.
    const events = segment(...rowsOf(17, 'YANKEE'), ...rowsOf(5, 'XRAY'));
    seedSession('sid-order-units', events, [[1, { u: 'child ask', note: 'a short note', end: 18 }]]);
    const volume = async literals => estimateTextTokens((await grepped('sid-order-units', literals)).split('\n').slice(2).join('\n'), DEFAULT_CTP);
    assert.ok(await volume(['XRAY']) <= TOPIC_REGISTER_TOKENS, 'precondition: XRAY fits alone');
    assert.ok(await volume(['YANKEE']) <= TOPIC_REGISTER_TOKENS, 'precondition: YANKEE fits alone');
    assert.ok(await volume(['XRAY', 'YANKEE']) > TOPIC_REGISTER_TOKENS, 'precondition: together they do not');
    const blocksOf = async literals => (await grepped('sid-order-units', literals)).split('\n').filter(line => /^S1:\d+-\d+$/.test(line)).length;
    assert.deepEqual([await blocksOf(['YANKEE']), await blocksOf(['XRAY'])], [1, 0], 'precondition: YANKEE is the rows of one block, XRAY rows of no block');

    const reply = await prepare(watcherOf({ sessionId: 'sid-order-units' }), [{ topic: 't', literals: ['YANKEE', 'XRAY'] }]);
    assert.deepEqual(reasonsOf(reply), [['YANKEE', overBudgetReason(17)]]);
    const rows = topicRows().filter(row => row.topic_key === 't');
    assert.equal(rows.length, 5);
    assert.ok(rows.every(row => row.unit_kind === 'row' && JSON.stringify(row.literals) === '["XRAY"]'));
  });

  test('a literal that would go over the budget is refused and the ones after it are tried all the same: one that lands in the units already kept is kept', async () => {
    seedSession('sid-after', segment(
      ...Array.from({ length: 10 }, (_, at) => bigRow(`AAA CCC ${at}`)),
      ...rowsOf(11, 'BBB'),
      assistantMessage({ text: 'CCC tail one' }),
      assistantMessage({ text: 'CCC tail two' }),
    ));
    const reply = await prepare(watcherOf({ sessionId: 'sid-after' }), [{ topic: 't', literals: ['CCC', 'BBB', 'AAA'] }]);
    assert.deepEqual(reasonsOf(reply), [['BBB', overBudgetReason(11)]]);
    assert.equal(reply.keywords.added, 2);
    assert.deepEqual(topicRows().map(row => row.literals), [...Array.from({ length: 10 }, () => ['AAA', 'CCC']), ['CCC'], ['CCC']], 'a row records the kept literals that chose it, in the order they were kept');
  });

  test('a literal that lands only in units already kept still adds the rows it makes them print: the budget counts the whole unit, not the units that are new', async () => {
    const events = segment(...rowsOf(10, 'ALPHA'), ...rowsOf(10, 'BETA'));
    seedSession('sid-block', events, [[1, { u: 'child ask', note: 'a short note', end: events.length - 1 }]]);
    const reply = await prepare(watcherOf({ sessionId: 'sid-block' }), [{ topic: 't', literals: ['ALPHA', 'BETA'] }]);
    assert.deepEqual(reasonsOf(reply), [['BETA', overBudgetReason(10)]]);
    const rows = topicRows();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].unit_kind, 'block');
    assert.deepEqual(rows[0].literals, ['ALPHA']);

    const alone = await prepare(watcherOf({ sessionId: 'sid-block' }), [{ topic: 'u', literals: ['BETA'] }]);
    assert.deepEqual(alone.keywords, { added: 1 }, 'the literal fits on its own: it is the sum that does not');
  });

  test('a literal that lands only in a unit already kept can still take it over the budget by the window of its note: the unit prints under the window around the nearest hit of the literals that choose it', async () => {
    // One block holds every row, and every row holds both literals. Its note holds BETA in the middle and ALPHA near its end: the window around ALPHA alone is cut on one side, the window around BETA, which
    // the two literals together choose, on both, a character longer. The rows are sized so that the unit prints as many tokens as the budget holds under ALPHA and one more under both.
    const note = `${'n '.repeat(250)}BETA${' n'.repeat(150)} ALPHA${' n'.repeat(50)}`;
    const rows = last => [...Array.from({ length: 18 }, (_, at) => `ALPHA BETA ${at}`.padEnd(440, ' padding')), 'ALPHA BETA last'.padEnd(last, ' padding')];
    const seedBlock = (last) => {
      const events = segment(...rows(last).map(text => assistantMessage({ text })));
      seedSession('sid-window', events, [[1, { u: 'child ask', note, end: events.length - 1 }]]);
    };
    const printed = async literals => (await grepped('sid-window', literals)).split('\n').slice(2).join('\n');
    const volume = async literals => estimateTextTokens(await printed(literals), DEFAULT_CTP);
    seedBlock(100);
    // The most characters that still round to the budget.
    const reach = Math.floor(DEFAULT_CTP.ascii * (TOPIC_REGISTER_TOKENS + 0.5));
    seedBlock(100 + reach - (await printed(['ALPHA'])).length);
    assert.equal(await volume(['ALPHA']), TOPIC_REGISTER_TOKENS, 'precondition: the unit under ALPHA prints as many tokens as the budget holds');
    assert.equal(await volume(['ALPHA', 'BETA']), TOPIC_REGISTER_TOKENS + 1, 'precondition: under both literals it prints one more');
    assert.equal((await printed(['ALPHA', 'BETA'])).length, (await printed(['ALPHA'])).length + 1, 'precondition: the window of the note is the whole of the difference');

    const reply = await prepare(watcherOf({ sessionId: 'sid-window' }), [{ topic: 't', literals: ['ALPHA', 'BETA'] }]);
    assert.deepEqual(reasonsOf(reply), [['BETA', overBudgetReason(20)]]);
    assert.equal(reply.keywords.added, 1);
    const stored = topicRows();
    assert.equal(stored.length, 1);
    assert.deepEqual(stored[0].literals, ['ALPHA']);
    assert.ok(stored[0].content.block.note.includes('ALPHA') && !stored[0].content.block.note.includes('BETA'), 'the unit is frozen under the window of the literal kept');
  });

  test('items of a submission that name one topic are one topic for the budget, and a refusal stays on the item that sent the literal', async () => {
    seedSession('sid-merge', segment(...rowsOf(12, 'AAA'), ...rowsOf(12, 'BBB')));
    const reply = await prepare(watcherOf({ sessionId: 'sid-merge' }), [{ topic: 'budget', literals: ['AAA'] }, { topic: ' BUDGET', literals: ['BBB'] }]);
    assert.deepEqual(reply.keywords.rejected, [{ topic: ' BUDGET', literal: 'BBB', reason: overBudgetReason(12) }]);
    assert.equal(reply.keywords.added, 1);
    const rows = topicRows();
    assert.equal(rows.length, 12);
    assert.deepEqual([...new Set(rows.map(row => [row.topic_key, row.topic_title].join('|')))], ['budget|budget']);
  });

  test('a unit chosen by one literal records that literal alone, and every literal that chooses a unit is recorded on its one row', async () => {
    seedSession('sid-choose', segment(assistantMessage({ text: 'ALPHA only here' }), assistantMessage({ text: 'BETA only here' }), assistantMessage({ text: 'ALPHA and BETA here' })));
    const reply = await prepare(watcherOf({ sessionId: 'sid-choose' }), [{ topic: 't', literals: ['ALPHA', 'BETA'] }]);
    assert.deepEqual(reply.keywords, { added: 2 });
    assert.deepEqual(topicRows().map(row => [row.unit_at, row.literals]), [[2, ['ALPHA']], [3, ['BETA']], [4, ['ALPHA', 'BETA']]]);
  });
});

describe('the rows a registration writes', () => {
  test('a row holds the handoff, the project, the topic by its key and as it was written, the source of the segment, the unit and what chose it', async () => {
    lineageOf({});
    const reply = await prepare(watcherOf(), [{ topic: ' Budget  Baseline ', literals: ['CHILD-FIGURE-3'] }]);
    const [row] = topicRows();
    assert.equal(topicRows().length, 1);
    assert.equal(row.handoff_id, handoffIdOf(reply.load_token));
    assert.equal(row.project_id, PROJECT);
    assert.equal(row.topic_key, 'budget baseline');
    assert.equal(row.topic_title, ' Budget  Baseline ');
    assert.equal(row.session_id, 'sid-child');
    assert.equal(row.source_locator, 'sid-child');
    assert.equal(row.unit_kind, 'row');
    assert.equal(row.unit_at, 2);
    assert.deepEqual(row.literals, ['CHILD-FIGURE-3']);
    assert.deepEqual(row.content, { printed: true, row: { row: 2, kind: 'A', text: 'child says CHILD-FIGURE-3' } });
  });

  test('a handoff of no project writes rows of no project', async () => {
    seedSession('sid-free', segment(assistantMessage({ text: 'FREE-FIGURE-1' })));
    const reply = await prepare(watcherOf({ sessionId: 'sid-free', projectId: null }), [{ topic: 't', literals: ['FREE-FIGURE-1'] }]);
    assert.equal(reply.keywords.added, 1);
    const [row] = topicRows();
    assert.equal(row.project_id, null);
    assert.equal(store.getHandoffByToken(reply.load_token).projectId, null);
  });

  test('a unit is the block that covers a hit, one row of it however many of its rows and its note hold the literal, and a row no block covers', async () => {
    const events = segment(assistantMessage({ text: 'BLOCKED-FIGURE in a row' }), assistantMessage({ text: 'BLOCKED-FIGURE again' }), userMessage({ text: 'uncovered ask' }), assistantMessage({ text: 'BLOCKED-FIGURE outside' }));
    seedSession('sid-units', events, [[1, { u: 'child ask', note: 'BLOCKED-FIGURE in the note', end: 3 }]]);
    const reply = await prepare(watcherOf({ sessionId: 'sid-units' }), [{ topic: 't', literals: ['BLOCKED-FIGURE'] }]);
    assert.deepEqual(reply.keywords, { added: 1 });
    assert.deepEqual(topicRows().map(row => [row.unit_kind, row.unit_at]), [['block', 1], ['row', 5]]);
  });

  test('a block that opens on the model\'s own call is stored with the number of the row it continues, and no address: the address is written where it is shown', async () => {
    const events = sessionLog([
      systemMessage(),
      userMessage({ text: 'ask one' }),
      assistantMessage({ text: 'working' }),
      assistantMessage({ text: 'OPENED-FIGURE here' }),
    ]);
    seedSession('sid-open', events, [[1, { u: 'ask one', note: 'note one', end: 2 }], [3, { u: '', note: 'slot note', end: 3 }]]);
    const reply = await prepare(watcherOf({ sessionId: 'sid-open' }), [{ topic: 't', literals: ['OPENED-FIGURE'] }]);
    assert.deepEqual(reply.keywords, { added: 1 });
    const rows = topicRows();
    assert.deepEqual(rows[0].content.block.opening, { kind: 'continues', row: 1, cue: cueText('ask one', SLOT_CUE_CHARS) });
    assert.equal(renderedFrom(rows, { sourceLabel: 'sid-open' }), await grepped('sid-open', ['OPENED-FIGURE']), 'shown under its member, it prints as history_grep prints it');
  });

  test('a unit is stored as history_grep prints it, and no more: a row past the cap and a note past its preview are cut or windowed at the hit as they print, and the stored text is that text', async () => {
    const longRow = `${'a '.repeat(500)}NEEDLE-ONE${' b'.repeat(500)}`;
    const longNote = `${'n '.repeat(400)}NEEDLE-ONE${' m'.repeat(400)}`;
    seedSession('sid-long', segment(assistantMessage({ text: longRow }), assistantMessage({ text: 'tail' })), [[1, { u: 'child ask', note: longNote, end: 3 }]]);
    await prepare(watcherOf({ sessionId: 'sid-long' }), [{ topic: 't', literals: ['NEEDLE-ONE'] }]);
    const rows = topicRows();
    assert.equal(rows.length, 1);
    const stored = rows[0].content.block;
    assert.ok(stored.rows.some(({ text }) => text.length < longRow.length / 2 && text.includes('NEEDLE-ONE') && text.includes('…')), 'the row is windowed around the hit');
    assert.ok(stored.note.length < longNote.length / 2 && stored.note.includes('NEEDLE-ONE'), 'the note is windowed around the hit');
    assert.equal(renderedFrom(rows, { sourceLabel: 'sid-long' }), await grepped('sid-long', ['NEEDLE-ONE']));
  });

  test('a literal longer than the preview of a note makes its window the literal alone, stored as it prints, with no cut of it added', async () => {
    const literal = `LONG-${'z'.repeat(395)}`;
    const note = `${'x'.repeat(1000)}${literal}${'y'.repeat(1000)}`;
    seedSession('sid-wide', segment(assistantMessage({ text: 'tail' })), [[1, { u: 'child ask', note, end: 2 }]]);
    const reply = await prepare(watcherOf({ sessionId: 'sid-wide' }), [{ topic: 't', literals: [literal] }]);
    assert.deepEqual(reply.keywords, { added: 1 });
    assert.equal(topicRows()[0].content.block.note, `…${literal}…`);
  });

  test('the unit of a block of an earlier member that the segment holds a row of is registered by the segment, the rows of the block addressed as history_grep addresses them', async () => {
    const events = sessionLog([
      systemMessage(), userMessage({ text: 'ask one' }), assistantMessage({ text: 'reply one' }), assistantMessage({ text: 'done one' }), assistantMessage({ text: 'done one again' }),
      userMessage({ text: 'ask two' }), assistantMessage({ text: 'working' }), userMessage({ text: 'also this' }), assistantMessage({ text: 'late needle' }),
      assistantMessage({ text: 'more work' }), assistantMessage({ text: 'done two' }), userMessage({ text: 'ask three' }), assistantMessage({ text: 'ok' }),
    ]);
    seedSession('sid-straddle', events, [
      [1, { u: 'ask one', note: 'note A', end: 4 }], [5, { u: 'ask two', note: 'note B', end: 10 }], [7, { u: 'also this' }], [11, { u: 'ask three', note: 'note C', end: 12 }],
    ]);
    seedHandoff({ sessionId: 'sid-straddle', token: 'straddle-parent', createdAt: events[6].time, into: 'sid-straddle' });
    const reply = await prepare(watcherOf({ sessionId: 'sid-straddle' }), [{ topic: 't', literals: ['late needle'] }]);
    assert.deepEqual(reply.keywords, { added: 1 });
    const rows = topicRows();
    assert.equal(rows.length, 1);
    assert.deepEqual([rows[0].unit_kind, rows[0].unit_at], ['block', 5]);
    assert.equal(rows[0].session_id, 'sid-straddle');
    const lineage = lineageOfNewHandoff('sid-straddle');
    assert.equal(lineage.length, 2, 'the log is two members, the block the first\'s');
    assert.equal(renderedFrom(rows, { sourceLabel: 'sid-straddle' }), await grepped('sid-straddle', ['late needle'], 'S2'), 'the segment alone, as history_grep prints it under the range of that member');
    assert.equal(renderedFrom(rows, { sourceLabel: 'sid-straddle' }), ['S1  sid-straddle', '', 'S1:5-10', 'S1:5 U: ask two', 'S1:7 U: also this', 'S1:8 A: late needle', '| note B'].join('\n'));
  });

  test('the rows stay as they were stored: the log and the note that change afterwards leave them, and a revision that finds the unit again does not write it over', async () => {
    const written = (text, note) => ({ events: segment(assistantMessage({ text })), note });
    const first = written('FROZEN-FIGURE as first written', 'a note on FROZEN-FIGURE as first written');
    seedSession('sid-frozen', first.events, [[1, { u: 'child ask', note: first.note, end: first.events.length - 1 }]]);
    const watcher = watcherOf({ sessionId: 'sid-frozen' });
    const prepared = await prepare(watcher, [{ topic: 't', literals: ['FROZEN-FIGURE'] }]);
    const before = topicRows();
    assert.equal(before.length, 1);
    assert.equal(before[0].unit_kind, 'block');
    assert.deepEqual(before[0].content.block.rows.map(({ text }) => text), ['child ask', 'FROZEN-FIGURE as first written']);
    assert.equal(before[0].content.block.note, first.note);

    const later = written('FROZEN-FIGURE as rewritten later', 'a note on FROZEN-FIGURE as rewritten later');
    logs.set('sid-frozen', later.events);
    assert.deepEqual(topicRows(), before, 'the log changed');
    store.upsertTurnNotes([{
      sourceSessionId: 'sid-frozen', anchorUuid: '1', uText: 'child ask', uOriginalChars: 9, note: later.note, searchTerms: '', sourceTimestamp: later.events[1].time, slotEnd: later.events.length - 1,
    }]);
    assert.deepEqual(topicRows(), before, 'the note of the same block was written again');

    const revised = await prepare(watcher, [{ topic: 't', literals: ['FROZEN-FIGURE'] }], { loadToken: prepared.load_token });
    assert.deepEqual(revised.keywords, { added: 1 });
    assert.deepEqual(topicRows(), before, 'the unit found again in the changed log and note is not written over');
  });

  test('a token that collides is minted again and the rows are written under the handoff that won it: one handoff row, the rows its', async (t) => {
    seedSession('sid-race', segment(assistantMessage({ text: 'RACE-FIGURE-1' })));
    const insert = store.insertHandoff.bind(store);
    let attempts = 0;
    t.mock.method(store, 'insertHandoff', (row) => {
      if (attempts++ === 0) throw Object.assign(new Error('UNIQUE constraint failed'), { errcode: 2067 });
      return insert(row);
    });
    const before = handoffCount();
    const reply = await prepare(watcherOf({ sessionId: 'sid-race' }), [{ topic: 't', literals: ['RACE-FIGURE-1'] }]);
    assert.equal(attempts, 2);
    assert.equal(handoffCount(), before + 1);
    assert.deepEqual(topicRows().map(row => row.handoff_id), [handoffIdOf(reply.load_token)]);
  });
});

describe('the rows of the segment the registration reads', () => {
  const handoffTurn = (...inside) => sessionLog([
    systemMessage(),
    userMessage({ text: 'please hand the work off' }),
    assistantMessage({ text: 'BEFORE-SKELETON-FIGURE settled in this very turn' }),
    assistantMessage({ toolCalls: [call('c1', 'get_turn_skeleton')] }),
    toolResult({ callId: 'c1', text: '{"snapshot_id":"s"}' }),
    assistantMessage({ text: 'AFTER-SKELETON-FIGURE written while the notes were filled' }),
    ...inside,
  ]);

  test('what the model did in the turn that began the handoff before the skeleton call counts, and what the call and the rows after it hold does not', async () => {
    const events = handoffTurn(assistantMessage({ toolCalls: [call('c2', 'prepare_handoff', { keywords: [{ topic: 't', literals: ['CALL-ARGUMENT-FIGURE'] }] })] }));
    lineageOf({ childEvents: events, childRecords: [[1, { u: 'please hand the work off', note: 'a note without the figures', end: 2 }]] });
    const reply = await prepare(watcherOf(), [{ topic: 't', literals: ['BEFORE-SKELETON-FIGURE', 'AFTER-SKELETON-FIGURE', 'CALL-ARGUMENT-FIGURE'] }]);
    assert.deepEqual(reasonsOf(reply), [['AFTER-SKELETON-FIGURE', KEYWORD_REASONS.notFound], ['CALL-ARGUMENT-FIGURE', KEYWORD_REASONS.notFound]]);
    assert.deepEqual(topicRows().map(row => [row.topic_key, row.literals]), [['t', ['BEFORE-SKELETON-FIGURE']]]);
  });

  test('without a skeleton call the segment ends at the call of prepare_handoff, so the literals the call carries find themselves nowhere', async () => {
    const events = sessionLog([
      systemMessage(),
      userMessage({ text: 'please hand the work off' }),
      assistantMessage({ text: 'EARLIER-FIGURE settled before' }),
      assistantMessage({ toolCalls: [call('c2', 'prepare_handoff', { keywords: [{ topic: 't', literals: ['SELF-HIT-FIGURE', 'EARLIER-FIGURE'] }] })] }),
    ]);
    lineageOf({ childEvents: events });
    const reply = await prepare(watcherOf(), [{ topic: 't', literals: ['SELF-HIT-FIGURE', 'EARLIER-FIGURE'] }]);
    assert.deepEqual(reasonsOf(reply), [['SELF-HIT-FIGURE', KEYWORD_REASONS.notFound]]);
    assert.deepEqual(topicRows().map(row => [row.topic_key, row.literals]), [['t', ['EARLIER-FIGURE']]]);
  });

  test('the segment ends at the moment the handoff is stored: a row written after it is no row of the segment', async () => {
    const events = sessionLog([
      systemMessage(), userMessage({ text: 'child ask' }),
      assistantMessage({ text: 'ON-TIME-FIGURE' }),
      assistantMessage({ text: 'LATE-FIGURE' }),
    ]);
    seedSession('sid-child', events);
    const reply = await prepare(watcherOf({ now: () => events[2].time + 1 }), [{ topic: 't', literals: ['ON-TIME-FIGURE', 'LATE-FIGURE'] }]);
    assert.deepEqual(reasonsOf(reply), [['LATE-FIGURE', KEYWORD_REASONS.notFound]]);
    assert.equal(store._db.prepare('SELECT created_at FROM handoff WHERE load_token = ?').get(reply.load_token).created_at, events[2].time + 1);
  });

  test('the parent edge and the moment are read once: the row is stored at the first reading of the clock', async (t) => {
    lineageOf({});
    const edges = t.mock.method(store, 'findParentDelivery');
    let ticks = 0;
    const reply = await prepare(watcherOf({ now: () => NOW + 1000 * ticks++ }), [{ topic: 'x', literals: ['CHILD-FIGURE-3'] }]);
    assert.equal(store._db.prepare('SELECT created_at FROM handoff WHERE load_token = ?').get(reply.load_token).created_at, NOW);
    assert.equal(ticks, 1);
    assert.equal(edges.mock.calls.filter(({ arguments: [, sessionId] }) => sessionId === 'sid-child').length, 1, 'the edge of the session the handoff is made in');
  });

  test('no handoff row is read for it: the parent edge and an ancestor beyond it are walked by their edges alone, and what their rows and columns hold reaches no row of the new handoff', async (t) => {
    lineageOf({ parentColumn: table(['kept', 'PARENT-FIGURE-7']) });
    seedSession('sid-grand', sessionLog([systemMessage(), userMessage({ text: 'grand ask' }), assistantMessage({ text: 'grand says GRAND-FIGURE-1' })]));
    const grandId = seedHandoff({ sessionId: 'sid-grand', token: 'grand-token', createdAt: PARENT_AT - 2000 });
    store.insertHandoffLoad({ handoffId: grandId, sessionId: 'sid-parent', loadedAt: PARENT_AT - 1000, claimResult: 'primary' });
    const rows = t.mock.method(store, 'getHandoff');

    const reply = await prepare(watcherOf(), [{ topic: 'x', literals: ['CHILD-FIGURE-3', 'GRAND-FIGURE-1'] }]);

    assert.equal(rows.mock.callCount(), 0);
    assert.deepEqual(reasonsOf(reply), [['GRAND-FIGURE-1', KEYWORD_REASONS.notFound]]);
    assert.deepEqual(topicRows().map(row => [row.handoff_id, row.topic_key, row.literals]), [[handoffIdOf(reply.load_token), 'x', ['CHILD-FIGURE-3']]]);
  });
});

describe('what a delivery of a handoff carries of its column', () => {
  test('nothing: the delivered package has no keywords whatever the column of the row holds, and the row is delivered as it was', async () => {
    seedHandoff({ token: 'with-table' });
    setColumn('with-table', table(['kept', 'PARENT-FIGURE-7'], ['more', 'a', 'b']));
    seedHandoff({ token: 'without-table' });

    const consumer = watcherOf({ sessionId: 'sid-consumer' });
    const withTable = await consumer.deliverHandoff({ loadToken: 'with-table' });
    const without = await consumer.deliverHandoff({ loadToken: 'without-table' });

    assert.equal(withTable.found, true);
    assert.equal(Object.hasOwn(withTable, 'keywords'), false);
    assert.equal(without.found, true);
    assert.equal(Object.hasOwn(without, 'keywords'), false);
    assert.equal(columnOf('with-table'), JSON.stringify(table(['kept', 'PARENT-FIGURE-7'], ['more', 'a', 'b'])));
  });
});

describe('a refusal is not a failure', () => {
  test('a batch of which every item is refused is still a ready handoff, stored, with its refusals in the answer and nothing added', async () => {
    lineageOf({});
    const before = handoffCount();
    const reply = await prepare(watcherOf(), ['a string', { topic: 'x', literals: ['NOWHERE-FIGURE'] }, { topic: 7 }, { topic: 'y', literals: [' '] }]);
    assert.equal(reply.status, 'ready');
    assert.equal(handoffCount(), before + 1);
    assert.equal(reply.keywords.added, 0);
    assert.equal(reply.keywords.rejected.length, 6);
    assert.deepEqual(topicRows(), []);
  });

  test('keywords that are no array are one refusal and the handoff is as ready as ever, null among them: it is a value, and only the absence of keywords asks for nothing', async () => {
    lineageOf({});
    for (const keywords of ['not an array', null]) {
      const reply = await prepare(watcherOf(), keywords);
      assert.equal(reply.status, 'ready');
      assert.deepEqual(reply.keywords, { added: 0, rejected: [{ reason: KEYWORD_REASONS.notArray }] }, String(keywords));
    }
    const absent = await prepare(watcherOf(), undefined);
    assert.equal(absent.status, 'ready');
    assert.equal(Object.hasOwn(absent, 'keywords'), false, 'the answer of a call without keywords has no keywords key');
  });

  test('a batch with nothing to refuse answers without a rejected entry at all', async () => {
    lineageOf({});
    const reply = await prepare(watcherOf(), [{ topic: 'ok', literals: ['CHILD-FIGURE-3'] }]);
    assert.deepEqual(reply.keywords, { added: 1 });
    assert.equal(Object.hasOwn(reply.keywords, 'rejected'), false);
  });
});

describe('a failure of the registration is not a failure of the handoff', () => {
  const mixed = [
    { topic: 't', literals: ['CHILD-FIGURE-3'] },
    { topic: ' T', literals: ['child ask'] },
    { topic: 'second', literals: ['child says'] },
    { topic: 'shape', literals: [' '] },
    'a string',
  ];
  const NOT_STORED = 'the topic could not be stored this time';

  test('a read of the scan that fails leaves the handoff ready, its row stored and nothing added: each topic that had a literal to judge is reported as not stored once, whichever its place in the submission, a refusal of shape as it always is', async (t) => {
    lineageOf({});
    const before = handoffCount();
    t.mock.method(store, 'listTurnNotes', () => { throw new Error('the store cannot be read'); });
    const reply = await prepare(watcherOf(), mixed);
    assert.equal(reply.status, 'ready');
    assert.equal(handoffCount(), before + 1);
    assert.deepEqual(reply.keywords, {
      added: 0,
      rejected: [
        { topic: 't', reason: NOT_STORED },
        { topic: 'second', reason: NOT_STORED },
        { topic: 'shape', literal: ' ', reason: KEYWORD_REASONS.blank },
        { topic: 'shape', reason: KEYWORD_REASONS.topicNotStored },
        { reason: KEYWORD_REASONS.shape },
      ],
    });
    assert.equal(reply.keywords.rejected[0].reason, KEYWORD_REASONS.storeFailed);
    assert.deepEqual(topicRows(), []);
  });

  test('a submission with no keywords, or that only shape refuses, does not read the scan, whatever would fail there', async (t) => {
    lineageOf({});
    const notes = t.mock.method(store, 'listTurnNotes', () => { throw new Error('the store cannot be read'); });
    for (const keywords of [undefined, [], [7, { topic: 'y', literals: [''] }, { topic: 'z', literals: [3] }]]) {
      const reply = await prepare(watcherOf(), keywords);
      assert.equal(reply.status, 'ready', JSON.stringify(keywords));
      if (keywords?.length) assert.ok(reply.keywords.rejected.every(({ reason }) => reason !== NOT_STORED), 'a refusal of shape or of the topic being empty-handed, never a failure to store');
    }
    assert.equal(notes.mock.callCount(), 0);
  });

  test('the lineage that cannot be read leaves the handoff ready: each topic that had a literal to judge is reported as not stored, and a call that has none to judge reads no edge and is ready the same', async (t) => {
    lineageOf({});
    const edges = t.mock.method(store, 'findParentDelivery', () => { throw new Error('the edges cannot be read'); });
    const reply = await prepare(watcherOf(), [{ topic: 't', literals: ['CHILD-FIGURE-3'] }]);
    assert.equal(reply.status, 'ready');
    assert.deepEqual(reply.keywords, { added: 0, rejected: [{ topic: 't', reason: NOT_STORED }] });
    assert.deepEqual(topicRows(), []);
    const asked = edges.mock.callCount();
    assert.ok(asked > 0, 'precondition: the registration read the edge');

    const bare = await watcherOf().prepareHandoff({ summary: 'no keywords' });
    assert.equal(bare.status, 'ready', 'a call that passes no keywords is ready the same');
    const shapeOnly = await prepare(watcherOf(), [7, { topic: 'y', literals: [''] }, { topic: 'z', literals: [] }]);
    assert.equal(shapeOnly.status, 'ready');
    assert.equal(edges.mock.callCount(), asked, 'a call with no keywords, or none that has a literal to scan, reads no edge');
  });

  test('the row of the parent edge is not read: a Store whose handoff rows cannot be read registers all the same, the edge read and no log scanned for another reason', async (t) => {
    lineageOf({});
    const edges = t.mock.method(store, 'findParentDelivery');
    t.mock.method(store, 'getHandoff', () => { throw new Error('the row cannot be read'); });
    const reply = await prepare(watcherOf(), [{ topic: 't', literals: ['CHILD-FIGURE-3'] }]);
    assert.ok(edges.mock.callCount() > 0 && edges.mock.calls.every(call => call.error === undefined), 'the edge was read');
    assert.equal(reply.status, 'ready');
    assert.deepEqual(reply.keywords, { added: 1 });
    assert.deepEqual(topicRows().map(row => row.topic_key), ['t']);
  });

  test('the rows that cannot be written leave the handoff ready and its row stored: each topic that had a row to write is reported as not stored, whichever its place among them, the one that kept nothing as it is', async (t) => {
    lineageOf({});
    const before = handoffCount();
    t.mock.method(store, 'insertTopicRows', () => { throw new Error('disk full'); });
    const reply = await prepare(watcherOf(), [{ topic: 't', literals: ['CHILD-FIGURE-3'] }, { topic: 'second', literals: ['child says'] }, { topic: 'lost', literals: ['NEVER-PRINTED'] }]);
    assert.equal(reply.status, 'ready');
    assert.equal(handoffCount(), before + 1);
    assert.deepEqual(reply.keywords, {
      added: 0,
      rejected: [
        { topic: 't', reason: NOT_STORED },
        { topic: 'second', reason: NOT_STORED },
        { topic: 'lost', literal: 'NEVER-PRINTED', reason: KEYWORD_REASONS.notFound },
        { topic: 'lost', reason: KEYWORD_REASONS.topicNotStored },
      ],
    });
    assert.deepEqual(topicRows(), []);
  });

  test('a handoff row that cannot be written fails the call as it always did', async (t) => {
    lineageOf({});
    t.mock.method(store, 'insertHandoff', () => { throw new Error('disk full'); });
    await assert.rejects(prepare(watcherOf(), [{ topic: 't', literals: ['CHILD-FIGURE-3'] }]), /disk full/);
    assert.deepEqual(topicRows(), []);
  });
});

describe('what needs no registration reads nothing', () => {
  test('no keywords, an empty array, items of the wrong shape and an item with no literal read neither a log nor a note', async (t) => {
    lineageOf({});
    const notes = t.mock.method(store, 'listTurnNotes');
    const edges = t.mock.method(store, 'findParentDelivery');
    for (const keywords of [undefined, null, [], 'text', [7, { topic: 'x' }, { topic: 'held', literals: [] }, { topic: 'y', literals: [''] }]]) {
      const reply = await prepare(watcherOf(), keywords);
      assert.equal(reply.status, 'ready', JSON.stringify(keywords));
    }
    assert.deepEqual(reads, []);
    assert.equal(notes.mock.callCount(), 0);
    assert.equal(edges.mock.callCount(), 0, 'nor the edge of the lineage the scan would be made over');
    const registered = await prepare(watcherOf(), [{ topic: 'held', literals: ['CHILD-FIGURE-3'] }]);
    assert.equal(registered.status, 'ready');
    assert.ok(reads.length > 0 && notes.mock.callCount() > 0 && edges.mock.callCount() > 0, 'a literal to judge does read them');
  });
});

describe('a revision', () => {
  const created = async ({ now } = {}) => {
    lineageOf({
      childEvents: sessionLog([
        systemMessage(), userMessage({ text: 'child ask' }),
        assistantMessage({ text: 'CHILD-FIGURE-3 here' }), assistantMessage({ text: 'SECOND-FIGURE-4 here' }), assistantMessage({ text: 'THIRD-FIGURE-5 here' }),
        assistantMessage({ text: 'FOURTH-FIGURE-6 and FIFTH-FIGURE-7 here' }),
      ]),
    });
    const watcher = watcherOf(now ? { now } : {});
    const first = await prepare(watcher, [{ topic: 'mine', literals: ['CHILD-FIGURE-3'] }, { topic: 'lost', literals: ['TYPO-FIGURE'] }]);
    return { watcher, first };
  };

  test('adds the rows of what it brings under the same handoff: the correction alone and the whole submission sent again write the same rows, a literal sent again writes no row, and no submission removes anything', async () => {
    const { watcher, first } = await created();
    assert.deepEqual(first.keywords.rejected.map(({ literal }) => literal), ['TYPO-FIGURE', undefined]);
    const row = store.getHandoffByToken(first.load_token);
    const firstRows = topicRows();
    assert.equal(firstRows.length, 1);

    const corrected = await prepare(watcher, [{ topic: 'lost', literals: ['SECOND-FIGURE-4'] }], { loadToken: first.load_token });
    assert.equal(corrected.load_token, first.load_token);
    assert.deepEqual(corrected.keywords, { added: 1 });
    assert.equal(store.getHandoffByToken(first.load_token).handoffId, row.handoffId, 'the same row');
    const grown = topicRows();
    assert.deepEqual(grown.slice(0, 1), firstRows, 'the old row is as it was');
    assert.deepEqual(grown.map(r => [r.handoff_id, r.topic_key]), [[row.handoffId, 'mine'], [row.handoffId, 'lost']]);

    const again = await prepare(watcher, [{ topic: 'mine', literals: ['CHILD-FIGURE-3'] }, { topic: 'lost', literals: ['SECOND-FIGURE-4'] }], { loadToken: first.load_token });
    assert.deepEqual(again.keywords, { added: 2 }, 'both are received again');
    assert.deepEqual(topicRows(), grown, 'the whole submission again writes no row');

    await prepare(watcher, [{ topic: 'mine', literals: ['THIRD-FIGURE-5'] }], { loadToken: first.load_token });
    await prepare(watcher, [], { loadToken: first.load_token });
    await prepare(watcher, undefined, { loadToken: first.load_token });
    assert.deepEqual(topicRows().map(r => [r.topic_key, r.unit_at]), [['mine', 2], ['lost', 3], ['mine', 4]]);
  });

  test('a new literal that lands only in a unit the handoff holds a row of adds no row, and is received all the same', async () => {
    const { watcher, first } = await created();
    await prepare(watcher, [{ topic: 'mine', literals: ['FOURTH-FIGURE-6'] }], { loadToken: first.load_token });
    const rows = topicRows();
    const revised = await prepare(watcher, [{ topic: 'mine', literals: ['FIFTH-FIGURE-7'] }], { loadToken: first.load_token });
    assert.deepEqual(revised.keywords, { added: 1 });
    assert.deepEqual(topicRows(), rows);
    assert.deepEqual(rows.at(-1).literals, ['FOURTH-FIGURE-6']);
  });

  test('scans the segment of the session that sends it alone: a literal only an earlier member holds is refused as not found, and the topic whose rows the handoff holds is still reported as one nothing of was kept', async () => {
    const { watcher, first } = await created();
    const revised = await prepare(watcher, [{ topic: 'mine', literals: ['PARENT-FIGURE-7', 'NEVER-PRINTED'] }], { loadToken: first.load_token });
    assert.deepEqual(revised.keywords.rejected, [
      { topic: 'mine', literal: 'PARENT-FIGURE-7', reason: KEYWORD_REASONS.notFound },
      { topic: 'mine', literal: 'NEVER-PRINTED', reason: KEYWORD_REASONS.notFound },
      { topic: 'mine', reason: KEYWORD_REASONS.topicNotStored },
    ]);
    assert.deepEqual(topicRows().map(row => [row.topic_key, row.literals]), [['mine', ['CHILD-FIGURE-3']]]);
  });

  test('registers for the handoff it revises over the segment of the session that sends the correction: the rows keep that session and its source, the project of the handoff and its id, and what only the log of the session that made the handoff holds is refused', async () => {
    const { first } = await created();
    const { handoffId } = store.getHandoffByToken(first.load_token);
    seedSession('sid-other', sessionLog([systemMessage(), userMessage({ text: 'other ask' }), assistantMessage({ text: 'OTHER-FIGURE-9 here' })]));
    const other = watcherOf({ sessionId: 'sid-other', projectId: 'proj-other' });
    const revised = await prepare(other, [{ topic: 'mine', literals: ['OTHER-FIGURE-9', 'SECOND-FIGURE-4'] }], { loadToken: first.load_token });
    assert.deepEqual(revised.keywords, { added: 1, rejected: [{ topic: 'mine', literal: 'SECOND-FIGURE-4', reason: KEYWORD_REASONS.notFound }] });
    const expected = [
      [handoffId, 'sid-child', PROJECT, 'sid-child', 2],
      [handoffId, 'sid-other', PROJECT, 'sid-other', 2],
    ];
    const places = () => topicRows().map(row => [row.handoff_id, row.session_id, row.project_id, row.source_locator, row.unit_at]);
    assert.deepEqual(places(), expected, 'the unit of the other session is at the place of the unit the first session stored, and each has its row');

    const again = await prepare(other, [{ topic: 'mine', literals: ['OTHER-FIGURE-9'] }], { loadToken: first.load_token });
    assert.deepEqual(again.keywords, { added: 1 });
    assert.deepEqual(places(), expected, 'the same session sending the same unit again writes no row');
  });

  test('stays with the session that makes the handoff when another session has patched the row since: the source the patch leaves on the row is no part of what the next correction scans', async () => {
    const { watcher, first } = await created();
    const { handoffId } = store.getHandoffByToken(first.load_token);
    const patched = await watcherOf({ sessionId: 'sid-other' }).prepareHandoff({ summary: 'only the summary', loadToken: first.load_token });
    assert.equal(patched.load_token, first.load_token);
    assert.equal(store.getHandoffByToken(first.load_token).transcriptPath, 'sid-other', 'precondition: the patch leaves the source of the session that sent it on the row');
    const revised = await prepare(watcher, [{ topic: 'mine', literals: ['SECOND-FIGURE-4'] }], { loadToken: first.load_token });
    assert.deepEqual(revised.keywords, { added: 1 });
    assert.deepEqual(topicRows().map(row => [row.handoff_id, row.session_id, row.source_locator, row.unit_at]), [
      [handoffId, 'sid-child', 'sid-child', 2],
      [handoffId, 'sid-child', 'sid-child', 3],
    ]);
  });

  test('whose guarded write finds the row delivered since is a new handoff of the session that sends it, assembled afresh: its rows are of that session and its project under the new handoff, and nothing is written under the row it meant to revise, its column included', async (t) => {
    const { first } = await created();
    const oldId = handoffIdOf(first.load_token);
    setColumn(first.load_token, table(['held before', 'x']));
    const oldKeywords = columnOf(first.load_token);
    const oldRows = topicRows();
    assert.equal(oldRows.length, 1, 'precondition: the row it means to revise holds a row of its own');

    seedSession('sid-b-parent', sessionLog([systemMessage(), userMessage({ text: 'b parent ask' }), assistantMessage({ text: 'b parent says B-PARENT-FIGURE' })]));
    seedHandoff({ sessionId: 'sid-b-parent', token: 'b-parent-token', projectId: 'proj-b', into: 'sid-b' });
    const bEvents = sessionLog([systemMessage(), userMessage({ text: 'b ask' }), assistantMessage({ text: 'B-FIGURE-1 here' }), assistantMessage({ text: 'LATE-FIGURE here' })]);
    seedSession('sid-b', bEvents);
    // The revision reads the clock for the moment it scans to, the new handoff it falls into reads it again: the first moment is before the late row of the log, the second after it.
    const moments = [bEvents[2].time + 1, NOW + 1];
    let reads = 0;
    const clock = () => moments[Math.min(reads++, moments.length - 1)];

    const update = store.updateHandoff.bind(store);
    const updates = t.mock.method(store, 'updateHandoff', (token, row) => {
      assert.equal(store.deliverHandoffByToken(token, { sessionId: 'sid-consumer', loaderVersion: '9.9.9', consumerSegment: 1 }).claimedNow, true, 'the row is delivered before the guarded write');
      return update(token, row);
    });
    const missed = await prepare(watcherOf({ sessionId: 'sid-b', projectId: 'proj-b', now: clock }), [{ topic: 'fresh', literals: ['B-FIGURE-1', 'LATE-FIGURE'] }], { loadToken: first.load_token });

    assert.equal(updates.mock.callCount(), 1);
    assert.equal(updates.mock.calls[0].result, false, 'the guard found the row delivered');
    assert.equal(missed.status, 'ready');
    assert.notEqual(missed.load_token, first.load_token, 'a new handoff');
    assert.equal(missed.patched, undefined);
    assert.equal(reads, 2, 'the revision read the clock once and the new handoff once');
    assert.deepEqual(missed.keywords, { added: 2 }, 'the literal only the second moment holds is kept: the new handoff scans to its own moment, not the one the revision took');
    const made = store.getHandoffByToken(missed.load_token);
    assert.deepEqual([made.sessionId, made.projectId, made.transcriptPath, made.createdAt], ['sid-b', 'proj-b', 'sid-b', moments[1]]);
    assert.notEqual(store.getHandoffByToken(first.load_token).createdAt, moments[1], 'the row it meant to revise was stored at another moment than the new handoff');
    assert.equal(columnOf(missed.load_token), null, 'the new handoff has no table in its column, the table of the row it meant to revise included');
    assert.equal(columnOf(first.load_token), oldKeywords, 'the row it meant to revise is as it was');
    const rows = topicRows();
    assert.deepEqual(rows.slice(0, oldRows.length), oldRows);
    assert.deepEqual(rows.slice(oldRows.length).map(r => [r.handoff_id, r.project_id, r.session_id, r.source_locator, r.topic_key, r.unit_at, r.literals]), [
      [made.handoffId, 'proj-b', 'sid-b', 'sid-b', 'fresh', 2, ['B-FIGURE-1']],
      [made.handoffId, 'proj-b', 'sid-b', 'sid-b', 'fresh', 3, ['LATE-FIGURE']],
    ]);
    assert.ok(rows.slice(oldRows.length).every(r => r.handoff_id !== oldId));
  });

  test('is scanned over the segment as the clock now ends, not as the row stored it: a row written after the handoff was stored is a row of the correction', async () => {
    const events = sessionLog([
      systemMessage(), userMessage({ text: 'child ask' }),
      assistantMessage({ text: 'ON-TIME-FIGURE' }),
      assistantMessage({ text: 'LATE-FIGURE' }),
    ]);
    seedSession('sid-child', events);
    let clock = events[2].time + 1;
    let ticks = 0;
    const watcher = watcherOf({ now: () => { ticks += 1; return clock; } });
    const first = await prepare(watcher, [{ topic: 't', literals: ['ON-TIME-FIGURE', 'LATE-FIGURE'] }]);
    assert.deepEqual(reasonsOf(first), [['LATE-FIGURE', KEYWORD_REASONS.notFound]], 'precondition: the segment the row was stored at does not hold the later row');
    clock = NOW;
    const revised = await prepare(watcher, [{ topic: 't', literals: ['LATE-FIGURE'] }], { loadToken: first.load_token });
    assert.deepEqual(revised.keywords, { added: 1 });
    assert.equal(ticks, 2, 'the creation read the clock once and the revision once');
    const id = handoffIdOf(first.load_token);
    assert.deepEqual(topicRows().map(row => [row.handoff_id, row.unit_at]), [[id, 2], [id, 3]]);
  });

  test('whose segment cannot be read is still patched, its keywords reported as not stored and its rows as they were', async (t) => {
    const { watcher, first } = await created();
    const rows = topicRows();
    assert.equal(store.getHandoffByToken(first.load_token).summary, 'the summary', 'precondition: the summary the correction replaces');
    t.mock.method(store, 'findParentDelivery', () => { throw new Error('the edges cannot be read'); });
    const revised = await prepare(watcher, [{ topic: 'mine', literals: ['SECOND-FIGURE-4'] }], { loadToken: first.load_token, summary: 'the corrected summary' });
    assert.equal(revised.status, 'ready');
    assert.equal(revised.load_token, first.load_token);
    assert.equal(store.getHandoffByToken(first.load_token).summary, 'the corrected summary', 'the row is revised all the same');
    assert.deepEqual(revised.keywords, { added: 0, rejected: [{ topic: 'mine', reason: KEYWORD_REASONS.storeFailed }] });
    assert.deepEqual(topicRows(), rows);
  });

  test('that brings no topic to judge reads no edge and no clock, however the edges read: a revision of the summary, with no keywords or with items of no shape alone, is patched whatever fails in the lineage, and the rows are as they were', async (t) => {
    let ticks = 0;
    const { watcher, first } = await created({ now: () => { ticks += 1; return NOW; } });
    assert.equal(ticks, 1, 'precondition: the creation reads the clock for the moment of the handoff');
    const rows = topicRows();
    const edges = t.mock.method(store, 'findParentDelivery', () => { throw new Error('the edges cannot be read'); });
    for (const [keywords, summary] of [[undefined, 'summary one'], [[7, { topic: 'held', literals: [] }], 'summary two']]) {
      const revised = await prepare(watcher, keywords, { loadToken: first.load_token, summary });
      assert.equal(revised.status, 'ready', JSON.stringify(keywords));
      assert.equal(store.getHandoffByToken(first.load_token).summary, summary);
    }
    assert.equal(edges.mock.callCount(), 0);
    assert.equal(ticks, 1, 'no revision reads the clock');
    assert.deepEqual(topicRows(), rows);
  });

  test('names keywords among what it patched only where the call carried them, and leaves the column the row held as it was, a patch that carries keywords included: nothing writes the column of a revision', async () => {
    const { watcher, first } = await created();
    setColumn(first.load_token, table(['held before', 'x']));
    const held = columnOf(first.load_token);
    const bare = await watcher.prepareHandoff({ loadToken: first.load_token });
    assert.deepEqual(bare.patched, ['paths_to_keep', 'skills_to_keep']);
    assert.equal(columnOf(first.load_token), held, 'the column of a patch that names no keywords is as it was');
    const withKeywords = await prepare(watcher, [{ topic: 'mine', literals: ['SECOND-FIGURE-4'] }], { loadToken: first.load_token });
    assert.deepEqual(withKeywords.patched, ['summary', 'keywords', 'paths_to_keep', 'skills_to_keep']);
    assert.equal(columnOf(first.load_token), held, 'and the column of one that does');
  });
});
