// test/session-watcher.handoff-keywords.test.js — `prepareHandoff` with keywords, over the real Store, the real Dialogue seam of DSH and the Lineage the
// parent edge gives: what the table of the new handoff holds, what it inherited, which literals the lineage proves, and that a refusal never fails
// the handoff. The pure rules of the table (merging, shapes, the stored form) are `test/handoff-keywords.test.js`'s; the registrations of the
// two hosts are the wiring tests' (`test/index.mcp-wiring.test.js`, `test/dsh.handoff-bound.integration.test.js`).
import test, { beforeEach, afterEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { SessionWatcher } from '../lib/session-watcher.js';
import { createHandoffComposition } from '../lib/handoff.js';
import { KEYWORD_MAX_UNITS } from '../lib/constants.js';
import { KEYWORD_REASONS, readKeywords } from '../lib/handoff-keywords.js';
import { modelPolicyFor } from '../lib/model-policy.js';
import { openStore, closeStore } from '../lib/store.js';
import { createDshDialogueSource } from '../lib/harness/dsh/dialogue-source.js';
import { createDshDialogueProjection } from '../lib/harness/dsh/history-turn-rules.js';
import { loadedTokenOf } from '../dsh/src/handoff-text.js';
import { assistantMessage, sessionLog, systemMessage, toolResult, userMessage } from './helpers/dsh-events.js';
import { ccRig } from './helpers/attribution-fixtures.js';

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
function seedHandoff({ sessionId = 'sid-parent', token, keywords, projectId = PROJECT, createdAt = PARENT_AT, into = null }) {
  const { handoffId } = store.insertHandoff({
    sessionId, segment: 1, loadToken: token, createdAt, pathsToKeep: '[]', summary: 'parent summary', summaryTokens: 3,
    projectId, transcriptPath: sessionId, keywords: keywords === undefined ? null : JSON.stringify(keywords),
  });
  if (into !== null) store.insertHandoffLoad({ handoffId, sessionId: into, loadedAt: LOADED_AT, claimResult: 'primary' });
  return handoffId;
}

const table = (...entries) => entries.map(([topic, ...literals]) => ({ topic, literals }));
const tableOf = token => readKeywords(store.getHandoffByToken(token).keywords);
const handoffCount = () => store._db.prepare('SELECT COUNT(*) c FROM handoff').get().c;
const prepare = (watcher, keywords, extra = {}) => watcher.prepareHandoff({ summary: 'the summary', keywords, ...extra });
const reasonsOf = reply => reply.keywords.rejected.map(({ literal, reason }) => [literal, reason]);

// A parent session whose log and note hold what the lineage proves, a handoff of its own that the child session loaded, and the child's log.
function lineageOf({ parentTable = [], parentEvents, parentRecords, childEvents, childRecords = [], childId = 'sid-child' }) {
  seedSession('sid-parent', parentEvents ?? sessionLog([systemMessage(), userMessage({ text: 'parent ask' }), assistantMessage({ text: 'parent says PARENT-FIGURE-7' })]), parentRecords);
  seedHandoff({ token: 'parent-token', keywords: parentTable.length > 0 ? parentTable : undefined, into: childId });
  seedSession(childId, childEvents ?? sessionLog([systemMessage(), userMessage({ text: 'child ask' }), assistantMessage({ text: 'child says CHILD-FIGURE-3' })]), childRecords);
}

describe('what a new handoff inherits', () => {
  test('the table of the parent edge comes first as it was and the additions follow, a topic that exists growing where it is', async () => {
    lineageOf({ parentTable: table(['budget baseline', 'PARENT-FIGURE-7'], ['dropped idea', 'plan-B']) });
    const reply = await prepare(watcherOf(), [
      { topic: 'Budget Baseline', literals: ['CHILD-FIGURE-3'] },
      { topic: 'a new topic', literals: ['child ask'] },
    ]);
    assert.equal(reply.status, 'ready');
    assert.deepEqual(reply.keywords, { added: 2 });
    assert.deepEqual(tableOf(reply.load_token), table(['budget baseline', 'PARENT-FIGURE-7', 'CHILD-FIGURE-3'], ['dropped idea', 'plan-B'], ['a new topic', 'child ask']));
  });

  test('a call that passes no keywords still carries the table of its parent edge on, and a handoff with no parent edge starts from an empty one', async () => {
    lineageOf({ parentTable: table(['kept', 'PARENT-FIGURE-7']) });
    const carried = await watcherOf().prepareHandoff({ summary: 'no keywords here' });
    assert.equal(carried.keywords, undefined, 'a call without keywords is answered as before');
    assert.deepEqual(tableOf(carried.load_token), table(['kept', 'PARENT-FIGURE-7']));

    seedSession('sid-alone', sessionLog([systemMessage(), userMessage({ text: 'alone ask' }), assistantMessage({ text: 'ALONE-FIGURE-1' })]));
    const alone = await prepare(watcherOf({ sessionId: 'sid-alone' }), [{ topic: 'first', literals: ['ALONE-FIGURE-1'] }]);
    assert.deepEqual(tableOf(alone.load_token), table(['first', 'ALONE-FIGURE-1']));
    assert.equal(store.getHandoffByToken((await watcherOf({ sessionId: 'sid-alone' }).prepareHandoff({ summary: 'bare' })).load_token).keywords, null, 'an empty table is stored as nothing');
  });

  test('a handoff of another project that the session loaded is no parent: its table does not carry, and what only its log holds is not found', async () => {
    seedSession('sid-parent', sessionLog([systemMessage(), userMessage({ text: 'ask' }), assistantMessage({ text: 'ELSEWHERE-FIGURE-5' })]));
    seedHandoff({ token: 'foreign-token', keywords: table(['foreign topic', 'ELSEWHERE-FIGURE-5']), projectId: 'another-project', into: 'sid-child' });
    seedSession('sid-child', sessionLog([systemMessage(), userMessage({ text: 'child ask' }), assistantMessage({ text: 'CHILD-FIGURE-3' })]));
    const reply = await prepare(watcherOf(), [{ topic: 'again', literals: ['ELSEWHERE-FIGURE-5', 'CHILD-FIGURE-3'] }]);
    assert.equal(reply.status, 'ready');
    assert.deepEqual(tableOf(reply.load_token), table(['again', 'CHILD-FIGURE-3']));
    assert.deepEqual(reasonsOf(reply), [['ELSEWHERE-FIGURE-5', KEYWORD_REASONS.notFound]]);
  });

  test('a row of the store that predates the column holds nothing, and a parent edge stored so carries an empty table', async () => {
    lineageOf({});
    const stored = store.getHandoffByToken('parent-token');
    assert.equal(stored.keywords, null);
    const reply = await prepare(watcherOf(), [{ topic: 'now', literals: ['CHILD-FIGURE-3'] }]);
    assert.deepEqual(tableOf(reply.load_token), table(['now', 'CHILD-FIGURE-3']));
  });
});

describe('which literals the lineage proves', () => {
  test('a literal is kept where the log of the segment, the log of an earlier member or the note of a block holds it, and the fold of ASCII letters is the search\'s', async () => {
    lineageOf({
      childEvents: sessionLog([
        systemMessage(),
        userMessage({ text: 'child ask' }),
        assistantMessage({ text: 'Mixed Case Figure' }),
        assistantMessage({ text: 'filler' }),
      ]),
      childRecords: [[1, { u: 'child ask', note: 'the note settled NOTE-ONLY-FIGURE here', end: 3 }]],
    });
    const reply = await prepare(watcherOf(), [{ topic: 't', literals: ['mixed case figure', 'NOTE-ONLY-FIGURE', 'PARENT-FIGURE-7'] }]);
    assert.equal(reply.keywords.rejected, undefined);
    assert.deepEqual(tableOf(reply.load_token), table(['t', 'mixed case figure', 'NOTE-ONLY-FIGURE', 'PARENT-FIGURE-7']));
  });

  test('a literal no row and no note holds is refused as not found, a kept one beside it is stored, and the handoff is ready', async () => {
    lineageOf({});
    const reply = await prepare(watcherOf(), [{ topic: 't', literals: ['CHILD-FIGURE-3', 'NEVER-PRINTED'] }, { topic: 'lost', literals: ['ALSO-NEVER'] }]);
    assert.equal(reply.status, 'ready');
    assert.equal(reply.keywords.added, 1);
    assert.deepEqual(reply.keywords.rejected, [
      { topic: 't', literal: 'NEVER-PRINTED', reason: KEYWORD_REASONS.notFound },
      { topic: 'lost', literal: 'ALSO-NEVER', reason: KEYWORD_REASONS.notFound },
      { topic: 'lost', reason: KEYWORD_REASONS.topicNotStored },
    ]);
    assert.deepEqual(tableOf(reply.load_token), table(['t', 'CHILD-FIGURE-3']));
  });

  test('a note of a block whose log cannot be read still proves a literal, counted as the unit the block is', async () => {
    seedSession('sid-parent', null, [[1, { u: 'parent ask', note: 'settled UNREADABLE-FIGURE-2 once' }]]);
    seedHandoff({ token: 'parent-token', into: 'sid-child' });
    seedSession('sid-child', sessionLog([systemMessage(), userMessage({ text: 'child ask' })]));
    const reply = await prepare(watcherOf(), [{ topic: 't', literals: ['UNREADABLE-FIGURE-2'] }]);
    assert.equal(reply.keywords.rejected, undefined);
    assert.deepEqual(tableOf(reply.load_token), table(['t', 'UNREADABLE-FIGURE-2']));
  });

  const commonRows = n => sessionLog([systemMessage(), userMessage({ text: 'child ask' }), ...Array.from({ length: n }, (_, at) => assistantMessage({ text: `COMMON row ${at}` }))]);

  test('the places a literal turns up in are the blocks and the rows no block covers: as many as the bound is kept', async () => {
    lineageOf({ childEvents: commonRows(KEYWORD_MAX_UNITS) });
    const reply = await prepare(watcherOf(), [{ topic: 't', literals: ['COMMON'] }]);
    assert.equal(reply.keywords.rejected, undefined);
    assert.deepEqual(tableOf(reply.load_token), table(['t', 'COMMON']));
  });

  test('one place over the bound is refused as too common, the topic with it, and the handoff is ready', async () => {
    lineageOf({ childEvents: commonRows(KEYWORD_MAX_UNITS + 1) });
    const reply = await prepare(watcherOf(), [{ topic: 't', literals: ['COMMON'] }]);
    assert.equal(reply.status, 'ready');
    assert.deepEqual(reply.keywords.rejected, [
      { topic: 't', literal: 'COMMON', reason: KEYWORD_REASONS.tooCommon },
      { topic: 't', reason: KEYWORD_REASONS.topicNotStored },
    ]);
  });

  // The segment of the child: `outside` rows that hold COMMON and no block covers, then a block of two rows and a note that hold it too.
  const outsideAndBlock = (outside) => {
    const events = sessionLog([
      systemMessage(), userMessage({ text: 'child ask' }),
      ...Array.from({ length: outside }, (_, at) => assistantMessage({ text: `COMMON outside ${at}` })),
      userMessage({ text: 'block head' }),
      assistantMessage({ text: 'COMMON inside one' }),
      assistantMessage({ text: 'COMMON inside two' }),
    ]);
    return { events, records: [[outside + 2, { u: 'block head', note: 'the note says COMMON as well', end: events.length - 1 }]] };
  };

  test('the places are counted over the rows and the notes together: a block whose rows and note both hold the literal is the one place it is, beside rows of no block', async () => {
    const { events, records } = outsideAndBlock(KEYWORD_MAX_UNITS - 1);
    lineageOf({ childEvents: events, childRecords: records });
    const reply = await prepare(watcherOf(), [{ topic: 't', literals: ['COMMON'] }]);
    assert.equal(reply.keywords.rejected, undefined, 'the rows outside and the block are as many places as the bound');
    assert.deepEqual(tableOf(reply.load_token), table(['t', 'COMMON']));
  });

  test('a block that only a note holds, in a member whose log cannot be read, is a place beside the places of the rows: one over the bound is too common', async () => {
    const { events, records } = outsideAndBlock(KEYWORD_MAX_UNITS - 1);
    seedSession('sid-parent', null, [[1, { u: 'parent ask', note: 'settled COMMON once' }]]);
    seedHandoff({ token: 'parent-token', into: 'sid-child' });
    seedSession('sid-child', events, records);
    const reply = await prepare(watcherOf(), [{ topic: 't', literals: ['COMMON'] }]);
    assert.deepEqual(reply.keywords.rejected, [
      { topic: 't', literal: 'COMMON', reason: KEYWORD_REASONS.tooCommon },
      { topic: 't', reason: KEYWORD_REASONS.topicNotStored },
    ]);
  });

  test('a block is one place however many of its rows and its note hold the literal', async () => {
    const events = commonRows(2 * KEYWORD_MAX_UNITS);
    lineageOf({ childEvents: events, childRecords: [[1, { u: 'child ask', note: 'COMMON everywhere', end: events.length - 1 }]] });
    const reply = await prepare(watcherOf(), [{ topic: 't', literals: ['COMMON'] }]);
    assert.equal(reply.keywords.rejected, undefined);
    assert.deepEqual(tableOf(reply.load_token), table(['t', 'COMMON']));
  });

  test('a literal with a line break, an empty one and one longer than a row are refused before any log is read', async () => {
    lineageOf({});
    const reply = await prepare(watcherOf(), [{ topic: 't', literals: ['two\nlines', ' ', 'x'.repeat(100_000)] }]);
    assert.equal(reply.status, 'ready');
    assert.deepEqual(reply.keywords.rejected.map(({ reason }) => reason), [KEYWORD_REASONS.lineBreak, KEYWORD_REASONS.blank, KEYWORD_REASONS.tooLong, KEYWORD_REASONS.topicNotStored]);
    assert.deepEqual(reads, [], 'nothing was left to prove');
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
    assert.deepEqual(tableOf(reply.load_token), table(['kept', 'CHILD-FIGURE-3']));
  });
});

describe('the rows of the segment the proof reads', () => {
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
    assert.deepEqual(tableOf(reply.load_token), table(['t', 'BEFORE-SKELETON-FIGURE']));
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
    assert.deepEqual(tableOf(reply.load_token), table(['t', 'EARLIER-FIGURE']));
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
    lineageOf({ parentTable: table(['kept', 'PARENT-FIGURE-7']) });
    const edges = t.mock.method(store, 'findParentDelivery');
    let ticks = 0;
    const reply = await prepare(watcherOf({ now: () => NOW + 1000 * ticks++ }), [{ topic: 'x', literals: ['CHILD-FIGURE-3'] }]);
    assert.equal(store._db.prepare('SELECT created_at FROM handoff WHERE load_token = ?').get(reply.load_token).created_at, NOW);
    assert.equal(ticks, 1);
    assert.equal(edges.mock.calls.filter(({ arguments: [, sessionId] }) => sessionId === 'sid-child').length, 1, 'the edge of the session the handoff is made in');
  });

  test('the table it starts from is read once, by the id of the parent edge: the table of an ancestor beyond it is neither read nor merged', async (t) => {
    lineageOf({ parentTable: table(['kept', 'PARENT-FIGURE-7']) });
    seedSession('sid-grand', sessionLog([systemMessage(), userMessage({ text: 'grand ask' }), assistantMessage({ text: 'grand says GRAND-FIGURE-1' })]));
    const grandId = seedHandoff({ sessionId: 'sid-grand', token: 'grand-token', keywords: table(['old', 'GRAND-FIGURE-1']), createdAt: PARENT_AT - 2000 });
    store.insertHandoffLoad({ handoffId: grandId, sessionId: 'sid-parent', loadedAt: PARENT_AT - 1000, claimResult: 'primary' });
    const rows = t.mock.method(store, 'getHandoff');

    const reply = await prepare(watcherOf(), [{ topic: 'x', literals: ['CHILD-FIGURE-3'] }]);

    assert.deepEqual(rows.mock.calls.map(({ arguments: [id] }) => id), [store.getHandoffByToken('parent-token').handoffId]);
    assert.deepEqual(tableOf(reply.load_token), table(['kept', 'PARENT-FIGURE-7'], ['x', 'CHILD-FIGURE-3']));
  });
});

describe('what a delivery of a handoff carries of its table', () => {
  test('the delivered package holds the table of the row as a table, and none where the row has none', async () => {
    seedHandoff({ token: 'with-table', keywords: table(['kept', 'PARENT-FIGURE-7'], ['more', 'a', 'b']) });
    seedHandoff({ token: 'without-table' });

    const consumer = watcherOf({ sessionId: 'sid-consumer' });
    const withTable = await consumer.deliverHandoff({ loadToken: 'with-table' });
    const without = await consumer.deliverHandoff({ loadToken: 'without-table' });

    assert.equal(withTable.found, true);
    assert.deepEqual(withTable.keywords, table(['kept', 'PARENT-FIGURE-7'], ['more', 'a', 'b']));
    assert.equal(without.found, true);
    assert.equal(Object.hasOwn(without, 'keywords'), false);
  });
});

describe('a refusal is not a failure', () => {
  test('a batch of which every item is refused is still a ready handoff, stored, with its refusals in the answer and nothing added', async () => {
    lineageOf({ parentTable: table(['kept', 'PARENT-FIGURE-7']) });
    const before = handoffCount();
    const reply = await prepare(watcherOf(), ['a string', { topic: 'x', literals: ['NOWHERE-FIGURE'] }, { topic: 7 }, { topic: 'y', literals: [' '] }]);
    assert.equal(reply.status, 'ready');
    assert.equal(handoffCount(), before + 1);
    assert.equal(reply.keywords.added, 0);
    assert.equal(reply.keywords.rejected.length, 6);
    assert.deepEqual(tableOf(reply.load_token), table(['kept', 'PARENT-FIGURE-7']));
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

  test('a read of the lineage that fails fails the call the way the other reads do, and stores nothing', async (t) => {
    lineageOf({});
    const before = handoffCount();
    t.mock.method(store, 'listTurnNotes', () => { throw new Error('the store cannot be read'); });
    await assert.rejects(prepare(watcherOf(), [{ topic: 't', literals: ['CHILD-FIGURE-3'] }]), /the store cannot be read/);
    assert.equal(handoffCount(), before);
  });
});

describe('what needs no proof reads nothing', () => {
  test('no keywords, an empty array, items of the wrong shape and literals the table holds already read neither a log nor a note', async (t) => {
    lineageOf({ parentTable: table(['held', 'PARENT-FIGURE-7']) });
    const notes = t.mock.method(store, 'listTurnNotes');
    for (const keywords of [undefined, null, [], 'text', [7, { topic: 'x' }, { topic: 'held', literals: [] }, { topic: 'held', literals: ['parent-figure-7'] }, { topic: 'y', literals: [''] }]]) {
      const reply = await prepare(watcherOf(), keywords);
      assert.equal(reply.status, 'ready', JSON.stringify(keywords));
    }
    assert.deepEqual(reads, []);
    assert.equal(notes.mock.callCount(), 0);
    const proven = await prepare(watcherOf(), [{ topic: 'held', literals: ['CHILD-FIGURE-3'] }]);
    assert.equal(proven.status, 'ready');
    assert.ok(reads.length > 0 && notes.mock.callCount() > 0, 'a literal to prove does read them');
  });
});

describe('a revision', () => {
  const created = async () => {
    lineageOf({
      parentTable: table(['inherited', 'PARENT-FIGURE-7']),
      childEvents: sessionLog([systemMessage(), userMessage({ text: 'child ask' }), assistantMessage({ text: 'CHILD-FIGURE-3 and SECOND-FIGURE-4 and THIRD-FIGURE-5' })]),
    });
    const watcher = watcherOf();
    const first = await prepare(watcher, [{ topic: 'mine', literals: ['CHILD-FIGURE-3'] }, { topic: 'lost', literals: ['TYPO-FIGURE'] }]);
    return { watcher, first };
  };

  test('adds what it brings to the table the handoff holds: the correction alone and the whole table sent again are one table, and no submission removes anything', async () => {
    const { watcher, first } = await created();
    assert.deepEqual(first.keywords.rejected.map(({ literal }) => literal), ['TYPO-FIGURE', undefined]);
    const row = store.getHandoffByToken(first.load_token);

    const corrected = await prepare(watcher, [{ topic: 'lost', literals: ['SECOND-FIGURE-4'] }], { loadToken: first.load_token });
    assert.equal(corrected.load_token, first.load_token);
    assert.deepEqual(corrected.keywords, { added: 1 });
    const expected = table(['inherited', 'PARENT-FIGURE-7'], ['mine', 'CHILD-FIGURE-3'], ['lost', 'SECOND-FIGURE-4']);
    assert.deepEqual(tableOf(first.load_token), expected);
    assert.equal(store.getHandoffByToken(first.load_token).handoffId, row.handoffId, 'the same row');

    const again = await prepare(watcher, [{ topic: 'mine', literals: ['CHILD-FIGURE-3'] }, { topic: 'lost', literals: ['SECOND-FIGURE-4'] }], { loadToken: first.load_token });
    assert.deepEqual(again.keywords, { added: 0 });
    assert.deepEqual(tableOf(first.load_token), expected, 'the whole table again changes nothing');

    await prepare(watcher, [{ topic: 'mine', literals: ['THIRD-FIGURE-5'] }], { loadToken: first.load_token });
    await prepare(watcher, [], { loadToken: first.load_token });
    await prepare(watcher, undefined, { loadToken: first.load_token });
    assert.deepEqual(tableOf(first.load_token), table(['inherited', 'PARENT-FIGURE-7'], ['mine', 'CHILD-FIGURE-3', 'THIRD-FIGURE-5'], ['lost', 'SECOND-FIGURE-4']));
  });

  test('is proved in the lineage of the row it revises, which already has the segment as its last member', async () => {
    const { watcher, first } = await created();
    const revised = await prepare(watcher, [{ topic: 'mine', literals: ['PARENT-FIGURE-7', 'NEVER-PRINTED'] }], { loadToken: first.load_token });
    assert.deepEqual(revised.keywords.rejected, [{ topic: 'mine', literal: 'NEVER-PRINTED', reason: KEYWORD_REASONS.notFound }]);
    assert.deepEqual(tableOf(first.load_token), table(['inherited', 'PARENT-FIGURE-7'], ['mine', 'CHILD-FIGURE-3', 'PARENT-FIGURE-7']));
  });

  test('whose guarded write finds the row delivered since is a new handoff assembled afresh from the parent edge, not from the table of the row it meant to revise', async (t) => {
    const { watcher, first } = await created();
    await prepare(watcher, [{ topic: 'mine', literals: ['SECOND-FIGURE-4'] }], { loadToken: first.load_token });
    assert.deepEqual(tableOf(first.load_token), table(['inherited', 'PARENT-FIGURE-7'], ['mine', 'CHILD-FIGURE-3', 'SECOND-FIGURE-4']));
    t.mock.method(store, 'updateHandoff', () => false);
    const missed = await prepare(watcher, [{ topic: 'fresh', literals: ['THIRD-FIGURE-5'] }], { loadToken: first.load_token });
    assert.equal(missed.status, 'ready');
    assert.notEqual(missed.load_token, first.load_token, 'a new handoff');
    assert.equal(missed.patched, undefined);
    assert.deepEqual(tableOf(missed.load_token), table(['inherited', 'PARENT-FIGURE-7'], ['fresh', 'THIRD-FIGURE-5']));
    assert.deepEqual(tableOf(first.load_token), table(['inherited', 'PARENT-FIGURE-7'], ['mine', 'CHILD-FIGURE-3', 'SECOND-FIGURE-4']), 'the row it meant to revise is as it was');
  });

  test('is proved in the segment as the row stored it, not in the one the clock now ends: a row written after the handoff is no row of it, and the segment is counted once', async () => {
    const events = sessionLog([
      systemMessage(), userMessage({ text: 'child ask' }),
      assistantMessage({ text: 'ON-TIME-FIGURE' }),
      ...Array.from({ length: KEYWORD_MAX_UNITS }, (_, at) => assistantMessage({ text: `COMMON row ${at}` })),
      assistantMessage({ text: 'LATE-FIGURE' }),
    ]);
    seedSession('sid-child', events);
    let clock = events[events.length - 2].time + 1;
    const watcher = watcherOf({ now: () => clock });
    const first = await prepare(watcher, [{ topic: 't', literals: ['ON-TIME-FIGURE'] }]);
    clock = NOW;
    const revised = await prepare(watcher, [{ topic: 't', literals: ['LATE-FIGURE'] }, { topic: 'common', literals: ['COMMON'] }], { loadToken: first.load_token });
    assert.deepEqual(reasonsOf(revised), [['LATE-FIGURE', KEYWORD_REASONS.notFound]]);
    assert.deepEqual(tableOf(first.load_token), table(['t', 'ON-TIME-FIGURE'], ['common', 'COMMON']));
  });

  test('names keywords among what it patched only where the call carried them', async () => {
    const { watcher, first } = await created();
    const bare = await watcher.prepareHandoff({ loadToken: first.load_token });
    assert.deepEqual(bare.patched, ['paths_to_keep', 'skills_to_keep']);
    assert.deepEqual(tableOf(first.load_token), table(['inherited', 'PARENT-FIGURE-7'], ['mine', 'CHILD-FIGURE-3']), 'the table of a patch that names none is written back as it was');
    const withKeywords = await prepare(watcher, [{ topic: 'mine', literals: ['SECOND-FIGURE-4'] }], { loadToken: first.load_token });
    assert.deepEqual(withKeywords.patched, ['summary', 'keywords', 'paths_to_keep', 'skills_to_keep']);
  });
});
