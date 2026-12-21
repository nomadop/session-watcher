// The topic read returns frozen rows across the caller's project. These cases assert the text a model receives from createTurnReadService.
// The reader of a case is a session of its own: it has loaded the handoff the case names, or none.
import test, { beforeEach, afterEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { SessionWatcher } from '../lib/session-watcher.js';
import { createHandoffComposition } from '../lib/handoff.js';
import { DEFAULT_CTP, GC_HANDOFF_MAX_AGE_DAYS, HISTORY_GREP_ROWS, HISTORY_GREP_TOKENS } from '../lib/constants.js';
import { grepHistory } from '../lib/history-grep.js';
import { forNewHandoff } from '../lib/lineage.js';
import { modelPolicyFor } from '../lib/model-policy.js';
import { openStore, closeStore } from '../lib/store.js';
import { createTurnReadService } from '../lib/turn-read-service.js';
import { estimateTextTokens } from '../lib/turn-history-budget.js';
import { HISTORY_QUERY_MESSAGE, HISTORY_UNREADABLE_MESSAGE, NO_HANDOFF_MESSAGE } from '../lib/turn-tool-recovery.js';
import { createDshDialogueSource } from '../lib/harness/dsh/dialogue-source.js';
import { createDshDialogueProjection } from '../lib/harness/dsh/history-turn-rules.js';
import { loadedTokenOf } from '../dsh/src/handoff-text.js';
import { assistantMessage, compactCheckpoint, sessionLog, systemMessage, userMessage } from './helpers/dsh-events.js';
import { ccRig } from './helpers/attribution-fixtures.js';

const { createSurfaceProjection } = ccRig();

// The sentences of the contract, written out so that a drift of the exports is no change of the tests.
const OUTSIDE_NOTE = 'Rows addressed S{k}:{n} are of the history behind the loaded handoff; rows addressed L{k}:{n} are of other work in this project, row {n} of the log its L{k} header names.';
const EXCLUSIVE = 'Pass topic, query or folder; only folder and query go together.';
const notATopic = topic => `${topic} is not a topic of this project; history_topics finds topics by query.`;
const notInQuery = folder => `${folder} is not a folder of this query now; pass the query alone to list its folders again.`;
const QUERY_OPEN = 'Open a folder by passing it as folder with the same query.';
const NO_TOPIC = 'No topic holds these words.';

const PROJECT = 'proj-topic';
const PARENT_AT = Date.UTC(2026, 9, 1);
const LOADED_AT = Date.UTC(2026, 9, 2);
const NOW = Date.UTC(2026, 9, 10);
const DAY_MS = 24 * 3600 * 1000;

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
// The Source the registrations and the reads share; `reads` is every log it opened.
const dialogueSource = { read: async (locator, options) => { reads.push(locator); return shapeSource.read(locator, options); } };

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sw-history-topic-'));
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
// A session that closes a segment: its log is the id's (`logs`), its source the id, unless `sourceLocator` says it has none.
function watcherOf({ sessionId = 'sid-child', projectId = PROJECT, sourceLocator = sessionId, now = () => NOW } = {}) {
  return new SessionWatcher({
    sessionId,
    sourceLocator,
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

// The log of a session (unless `events` is null, a log nobody can read) and the records its blocks are.
function seedSession(sessionId, events, records = []) {
  if (events !== null) logs.set(sessionId, events);
  for (const [seq, { u = '', note = null, end = null }] of records) {
    store.upsertTurnNotes([{
      sourceSessionId: sessionId, anchorUuid: String(seq), uText: u, uOriginalChars: u.length, note, searchTerms: '',
      sourceTimestamp: events === null ? PARENT_AT - 1000 * (10 - seq) : events[seq].time, slotEnd: end,
    }]);
  }
}

// The rows of a log from the third on: the first is the system row, the second the user's ask.
const log = (...texts) => sessionLog([systemMessage(), userMessage({ text: 'ask' }), ...texts.map(text => assistantMessage({ text }))]);

const prepare = (watcher, keywords, extra = {}) => watcher.prepareHandoff({ summary: 'the summary', keywords, ...extra });
const handoffIdOf = token => store.getHandoffByToken(token).handoffId;

// A session closes its segment and registers one topic: the handoff it makes and its id.
async function register(sessionId, events, keywords, { records = [], projectId = PROJECT, now } = {}) {
  seedSession(sessionId, events, records);
  const reply = await prepare(watcherOf({ sessionId, projectId, ...now ? { now } : {} }), keywords);
  assert.equal(reply.status, 'ready');
  assert.equal(reply.keywords.rejected, undefined, 'the topic was kept');
  return { reply, handoffId: handoffIdOf(reply.load_token) };
}

// The delivery of a handoff into a session, loaded no later than `at`.
const loadInto = (handoffId, sessionId, at = NOW + 1000) => store.insertHandoffLoad({ handoffId, sessionId, loadedAt: at, claimResult: 'primary' });

// The read tools of a session; a session that loaded nothing reads the project all the same.
const readerOf = ({ sessionId = 'sid-reader', projectId = PROJECT, group } = {}) => createTurnReadService({
  store: () => store, sessionId: () => sessionId, projectId: () => projectId, dialogueSource, dialogueProjection, ...group ? { group } : {},
});

const A = text => assistantMessage({ text });
const topicOf = (reader, topic = 'Budget') => reader.historyTopics({ topic });
const addressLines = text => text.split('\n').filter(line => /^\S+:\d+(?:-\d+)? /.test(line) || /^\S+:\d+-\d+$/.test(line));

// A chain of two: `sid-parent` made P, loaded into `sid-child`, which made C; `sid-reader` loaded C and so reads P as S1 and C as S2. Both registered `chain topic`, each by a figure of its log.
async function linked() {
  const parent = await register('sid-parent', log('CHAIN-FIGURE said by the parent'), [{ topic: 'Chain topic', literals: ['CHAIN-FIGURE'] }]);
  loadInto(parent.handoffId, 'sid-child', LOADED_AT);
  const child = await register('sid-child', log('CHAIN-FIGURE said by the child', 'quiet', 'CHAIN-FIGURE again'), [{ topic: 'chain TOPIC', literals: ['CHAIN-FIGURE'] }]);
  loadInto(child.handoffId, 'sid-reader');
  return { parent, child };
}
const CHAIN_TEXT = ['S2  sid-child', '', 'S2:4 A: CHAIN-FIGURE again', '', 'S2:2 A: CHAIN-FIGURE said by the child', '', 'S1  sid-parent', '', 'S1:2 A: CHAIN-FIGURE said by the parent'].join('\n');

describe('which rows are the topic\'s', () => {
  test('a title that normalizes to the registered one is the same topic: the answer is the same rows whichever way it is written', async () => {
    await register('sid-a', log('BUDGET-FIGURE settled'), [{ topic: 'Budget  Baseline', literals: ['BUDGET-FIGURE'] }]);
    const reader = readerOf();
    const exact = await reader.historyTopics({ topic: 'Budget  Baseline' });
    assert.ok(exact.includes('L1:2 A: BUDGET-FIGURE settled'));
    for (const written of ['budget baseline', '  BUDGET\tBASELINE\n']) assert.equal(await reader.historyTopics({ topic: written }), exact, written);
    await assert.rejects(reader.historyTopics({ topic: 'budget' }), { message: notATopic('budget') });
  });

  test('only the project of the caller: the same title in another project and in a handoff of no project are other rows, and a caller of no project finds no topic', async () => {
    await register('sid-a', log('FIGURE of the project'), [{ topic: 'Budget', literals: ['FIGURE of'] }]);
    await register('sid-b', log('FIGURE of another project'), [{ topic: 'Budget', literals: ['FIGURE of'] }], { projectId: 'proj-other' });
    await register('sid-c', log('FIGURE of no project'), [{ topic: 'Budget', literals: ['FIGURE of'] }], { projectId: null });
    assert.deepEqual(addressLines(await topicOf(readerOf())), ['L1:2 A: FIGURE of the project']);
    assert.deepEqual(addressLines(await topicOf(readerOf({ projectId: 'proj-other' }))), ['L1:2 A: FIGURE of another project']);
    await assert.rejects(topicOf(readerOf({ projectId: null })), { message: notATopic('Budget') });
    await assert.rejects(topicOf(readerOf({ projectId: 'proj-none' })), { message: notATopic('Budget') });
  });

  test('the project of the caller, not that of the handoff it loaded: a session that loaded a handoff of another project reads the rows of its own project under the title, and a title only the other project registered is no topic', async () => {
    await register('sid-a', log('FIGURE of the project'), [{ topic: 'Budget', literals: ['FIGURE of'] }]);
    const other = await register('sid-b', log('FIGURE of another project'), [{ topic: 'Budget', literals: ['FIGURE of'] }], { projectId: 'proj-other' });
    await register('sid-d', log('ALONE of another project'), [{ topic: 'Only elsewhere', literals: ['ALONE of'] }], { projectId: 'proj-other' });
    loadInto(other.handoffId, 'sid-reader');
    const reader = readerOf();
    assert.equal(await topicOf(reader), [OUTSIDE_NOTE, '', 'L1  sid-a', '', 'L1:2 A: FIGURE of the project'].join('\n'));
    await assert.rejects(topicOf(reader, 'Only elsewhere'), { message: notATopic('Only elsewhere') });
    assert.equal(await topicOf(readerOf({ projectId: 'proj-other' }), 'Only elsewhere'), [OUTSIDE_NOTE, '', 'L1  sid-d', '', 'L1:2 A: ALONE of another project'].join('\n'));
  });

  test('the query is the project of the caller too, not that of the handoff it loaded: the topics only its own project registered are found, the topics only the other project registered are not', async () => {
    await register('sid-a', log('FIGURE of the project'), [{ topic: 'Budget', literals: ['FIGURE of'] }]);
    await register('sid-c', log('HERE of the project'), [{ topic: 'Only here', literals: ['HERE of'] }]);
    const other = await register('sid-b', log('FIGURE of another project'), [{ topic: 'Budget', literals: ['FIGURE of'] }], { projectId: 'proj-other' });
    await register('sid-d', log('ALONE of another project'), [{ topic: 'Only elsewhere', literals: ['ALONE of'] }], { projectId: 'proj-other' });
    loadInto(other.handoffId, 'sid-reader');
    const reader = readerOf();
    assert.equal(await reader.historyTopics({ query: 'here' }), 'Only here');
    assert.equal(await reader.historyTopics({ query: 'elsewhere' }), NO_TOPIC);
    assert.equal(await readerOf({ projectId: 'proj-other' }).historyTopics({ query: 'elsewhere' }), 'Only elsewhere');
  });

  test('a folder with the query is a handle of the tree of the project of the caller as well: the tree a session that loaded a handoff of another project opens is that of its own project, and a handle of the other project\'s tree is no folder of it', async () => {
    const wide = (tag, count) => Array.from({ length: count }, (_, i) => ({ topic: `shared ${i % 2 === 0 ? 'shared ' : ''}${tag}_${i} ${'x'.repeat(970)}`, literals: [`${tag}-figure-${i}`] }));
    const logOf = table => log(...table.map(({ literals }) => `${literals[0]} was settled`));
    const mine = wide('mine', 6);
    const theirs = wide('theirs', 8);
    await register('sid-a', logOf(mine), mine);
    const other = await register('sid-b', logOf(theirs), theirs, { projectId: 'proj-other' });
    loadInto(other.handoffId, 'sid-reader');
    // A page of five topics or more folds the lowest two into a folder named by how many the page holds, so that the trees of two projects of different sizes name their folders differently.
    const group = topics => (topics.length < 5 ? [[]] : [[{ name: `of${topics.length}`, members: topics.slice(0, 2).map(({ position }) => position), q: [[1, 1], [1, 1]] }]]);
    const foldersOf = lines => lines.filter(line => line.endsWith('/'));
    const namedOf = lines => foldersOf(lines).filter(line => line !== '(others)/');
    const rootOf = reader => reader.historyTopics({ query: 'shared' }).then(text => text.split('\n'));
    const titlesUnder = async (reader, lines) => {
      const titles = lines.filter(line => !line.endsWith('/') && line !== QUERY_OPEN);
      for (const folder of foldersOf(lines)) titles.push(...await titlesUnder(reader, (await reader.historyTopics({ folder, query: 'shared' })).split('\n')));
      return titles;
    };
    const reader = readerOf({ group });
    const root = await rootOf(reader);
    const foreign = namedOf(await rootOf(readerOf({ projectId: 'proj-other', group })));
    assert.ok(namedOf(root).length > 0 && foreign.length > 0, 'precondition: each tree has a folder of a name of its own');
    assert.ok(foreign.every(folder => !namedOf(root).includes(folder)), `precondition: the folders of the two trees are named apart: ${namedOf(root)} and ${foreign}`);
    const found = await titlesUnder(reader, root);
    assert.deepEqual(found.sort(), mine.map(({ topic }) => topic.replace(/\s+/g, ' ')).sort(), 'the tree is of the project of the caller, every topic of it once');
    await assert.rejects(reader.historyTopics({ folder: foreign[0], query: 'shared' }), { message: notInQuery(foreign[0]) });
  });

  test('the newest handoff first, within a handoff the later unit first: the order the handoffs were stored and the places of the units decide, not the order of the sessions', async () => {
    await register('sid-a', log('ORDER-FIGURE a2', 'quiet', 'ORDER-FIGURE a4'), [{ topic: 'Budget', literals: ['ORDER-FIGURE'] }]);
    await register('sid-b', log('ORDER-FIGURE b2', 'ORDER-FIGURE b3'), [{ topic: 'Budget', literals: ['ORDER-FIGURE'] }]);
    assert.deepEqual(addressLines(await topicOf(readerOf())), [
      'L1:3 A: ORDER-FIGURE b3', 'L1:2 A: ORDER-FIGURE b2', 'L2:4 A: ORDER-FIGURE a4', 'L2:2 A: ORDER-FIGURE a2',
    ]);
  });

  test('more rows than history_grep lists are all returned: the answer is not cut and is not paged', async () => {
    const figures = Array.from({ length: 35 }, (_, at) => `MANY-FIGURE number ${at}`);
    assert.ok(figures.length > HISTORY_GREP_ROWS);
    await register('sid-many', log(...figures), [{ topic: 'Budget', literals: ['MANY-FIGURE'] }]);
    const lines = addressLines(await topicOf(readerOf()));
    assert.equal(lines.length, figures.length);
    assert.deepEqual(lines.map(line => Number(line.match(/:(\d+) /)[1])), figures.map((_, at) => figures.length + 1 - at));
  });

  test('the answer is not bounded by the tokens a history_grep answer is: the rows of two registrations that print more than HISTORY_GREP_TOKENS between them are all returned', async () => {
    const figures = tag => Array.from({ length: 18 }, (_, at) => `TOKEN-FIGURE ${tag} ${at} ${'w'.repeat(400)}`);
    await register('sid-a', log(...figures('a')), [{ topic: 'Budget', literals: ['TOKEN-FIGURE'] }]);
    await register('sid-b', log(...figures('b')), [{ topic: 'Budget', literals: ['TOKEN-FIGURE'] }]);
    const text = await topicOf(readerOf());
    assert.ok(estimateTextTokens(text, DEFAULT_CTP) > HISTORY_GREP_TOKENS, `precondition: ${estimateTextTokens(text, DEFAULT_CTP)} tokens`);
    assert.equal(addressLines(text).length, 36);
    assert.equal(text.includes('cut:'), false);
  });

  test('what is not the title of a registered topic is not a topic, and nothing is read of the logs to say so: a title nobody registered, a word of one, a literal of one, and a title that is empty once its white space is gone, which is a topic given and not a call that gives none of the three', async () => {
    await register('sid-a', log('BUDGET-FIGURE settled'), [{ topic: 'Budget Baseline', literals: ['BUDGET-FIGURE'] }]);
    reads = [];
    for (const topic of ['Unregistered Title', 'Budget', 'BUDGET-FIGURE', '', ' \t\n']) {
      await assert.rejects(topicOf(readerOf(), topic), { message: notATopic(topic) }, JSON.stringify(topic));
    }
    assert.deepEqual(reads, []);
  });
});

describe('under which header a row is printed', () => {
  test('a lineage handoff keeps one S header and its row addresses can be passed back to history_grep', async () => {
    await linked();
    const reader = readerOf();
    const text = await reader.historyTopics({ topic: 'Chain Topic' });
    assert.equal(text, CHAIN_TEXT, 'no line says anything about where the rows are from: all of them are in the lineage');
    for (const line of addressLines(text)) {
      const [address] = line.split(' ');
      assert.ok((await reader.historyGrep({ q: 'CHAIN-FIGURE', range: address })).includes(line), `${address} is a row of the lineage as printed`);
    }
  });

  test('the rows of work the lineage does not hold come with the line that says so first, an empty line after it, and each under the header of the source it was read from, the address of its row the source\'s own', async () => {
    await linked();
    await register('sid-other', log('CHAIN-FIGURE from other work'), [{ topic: 'Chain topic', literals: ['CHAIN-FIGURE'] }]);
    assert.equal(await readerOf().historyTopics({ topic: 'chain topic' }), [
      OUTSIDE_NOTE, '', 'L1  sid-other', '', 'L1:2 A: CHAIN-FIGURE from other work', '', CHAIN_TEXT,
    ].join('\n'));
  });

  test('a session that loaded no handoff reads every row as work outside the lineage, under the source it has, with the same line first', async () => {
    await linked();
    assert.equal(await readerOf({ sessionId: 'sid-nobody' }).historyTopics({ topic: 'chain topic' }), [
      OUTSIDE_NOTE, '', 'L1  sid-child', '', 'L1:4 A: CHAIN-FIGURE again', '', 'L1:2 A: CHAIN-FIGURE said by the child', '', 'L2  sid-parent', '', 'L2:2 A: CHAIN-FIGURE said by the parent',
    ].join('\n'));
  });

  test('an outside block uses its source number on its span and rows and keeps its note', async () => {
    const events = sessionLog([systemMessage(), userMessage({ text: 'ask SHARED-FIG' }), A('a-2 SHARED-FIG'), A('a-3 quiet'), A('a-4 SHARED-FIG')]);
    await register('sid-block', events, [{ topic: 'Budget', literals: ['SHARED-FIG'] }], { records: [[1, { u: 'ask SHARED-FIG', note: 'a note', end: 3 }]] });
    assert.equal(await topicOf(readerOf()), [
      OUTSIDE_NOTE, '', 'L1  sid-block', '', 'L1:4 A: a-4 SHARED-FIG', '',
      'L1:1-3', 'L1:1 U: ask SHARED-FIG', 'L1:2 A: a-2 SHARED-FIG', '| a note',
    ].join('\n'));
  });

  test('rows of one handoff from two sources are under the header of each: a header serves the rows next to each other of one source, the rows are not regrouped, and of one place the later written is first', async () => {
    const first = await register('sid-a', sessionLog([systemMessage(), userMessage({ text: 'ask SHARED-FIG' }), A('a-2 SHARED-FIG'), A('a-3 quiet'), A('a-4 SHARED-FIG')]),
      [{ topic: 'Budget', literals: ['SHARED-FIG'] }], { records: [[1, { u: 'ask SHARED-FIG', note: 'a note', end: 3 }]] });
    seedSession('sid-b', sessionLog([systemMessage(), userMessage({ text: 'b ask SHARED-FIG' }), A('b-2 quiet'), A('b-3 SHARED-FIG')]));
    const revised = await prepare(watcherOf({ sessionId: 'sid-b' }), [{ topic: 'Budget', literals: ['SHARED-FIG'] }], { loadToken: first.reply.load_token });
    assert.deepEqual(revised.keywords, { added: 1 });
    assert.equal(handoffIdOf(revised.load_token), first.handoffId, 'precondition: both sources wrote under one handoff');
    assert.equal(await topicOf(readerOf()), [
      OUTSIDE_NOTE, '',
      'L1  sid-a', '', 'L1:4 A: a-4 SHARED-FIG', '',
      'L2  sid-b', '', 'L2:3 A: b-3 SHARED-FIG', '', 'L2:1 U: b ask SHARED-FIG', '',
      'L1', '', 'L1:1-3', 'L1:1 U: ask SHARED-FIG', 'L1:2 A: a-2 SHARED-FIG', '| a note',
    ].join('\n'));
    loadInto(first.handoffId, 'sid-reader');
    const chained = await topicOf(readerOf());
    assert.equal(chained.split('\n').filter(line => /^S\d+  /.test(line)).length, 1, 'a handoff of the lineage is one member, whatever sources its rows are of');
    assert.ok(!chained.includes(OUTSIDE_NOTE));
  });

  test('the rows of two handoffs are under a header each, though the rows lie next to each other and are of one source: a header never serves the rows of more than one handoff', async () => {
    const events = sessionLog([systemMessage(), userMessage({ text: 'ask' }), A('SAME-SOURCE-FIG once'), A('quiet'), A('SAME-SOURCE-FIG twice')]);
    await register('sid-a', events, [{ topic: 'Budget', literals: ['SAME-SOURCE-FIG'] }]);
    await register('sid-a', events, [{ topic: 'Budget', literals: ['SAME-SOURCE-FIG'] }]);
    assert.equal(await topicOf(readerOf()), [
      OUTSIDE_NOTE, '',
      'L1  sid-a', '', 'L1:4 A: SAME-SOURCE-FIG twice', '', 'L1:2 A: SAME-SOURCE-FIG once', '',
      'L1', '', 'L1:4 A: SAME-SOURCE-FIG twice', '', 'L1:2 A: SAME-SOURCE-FIG once',
    ].join('\n'));
  });

  test('member headers name the locator rather than the session, and outside rows use the header\'s number', async () => {
    logs.set('log-of-sid-lp', log('LOCATOR-FIGURE said by the parent'));
    logs.set('log-of-sid-lc', log('LOCATOR-FIGURE said by the child'));
    const keywords = [{ topic: 'Locator topic', literals: ['LOCATOR-FIGURE'] }];
    const parent = await prepare(watcherOf({ sessionId: 'sid-lp', sourceLocator: 'log-of-sid-lp' }), keywords);
    const parentId = handoffIdOf(parent.load_token);
    loadInto(parentId, 'sid-lc', LOADED_AT);
    const child = await prepare(watcherOf({ sessionId: 'sid-lc', sourceLocator: 'log-of-sid-lc' }), keywords);
    loadInto(handoffIdOf(child.load_token), 'sid-reader');
    assert.equal(await topicOf(readerOf(), 'locator topic'), [
      'S2  log-of-sid-lc', '', 'S2:2 A: LOCATOR-FIGURE said by the child', '', 'S1  log-of-sid-lp', '', 'S1:2 A: LOCATOR-FIGURE said by the parent',
    ].join('\n'));
    assert.equal(await topicOf(readerOf({ sessionId: 'sid-nobody' }), 'locator topic'), [
      OUTSIDE_NOTE, '', 'L1  log-of-sid-lc', '', 'L1:2 A: LOCATOR-FIGURE said by the child', '', 'L2  log-of-sid-lp', '', 'L2:2 A: LOCATOR-FIGURE said by the parent',
    ].join('\n'));
  });

  const LONG = id => `/Users/someone/.claude/projects/-Users-someone-work-some-long-project-name/${id}-6c3e-4b52-9a8d-0d7f4c1e2b90.jsonl`;
  const longRegister = async (sessionId, locator, text, { loadedInto } = {}) => {
    logs.set(locator, log(text));
    const reply = await prepare(watcherOf({ sessionId, sourceLocator: locator }), [{ topic: 'Long topic', literals: ['LONG-FIGURE'] }]);
    assert.equal(reply.keywords.rejected, undefined);
    return handoffIdOf(reply.load_token);
  };

  test('a locator of another work is printed once, on the header of its source: the rows and the blocks under it carry its number alone', async () => {
    const locator = LONG('71525474');
    seedSession('sid-long', null);
    logs.set(locator, sessionLog([systemMessage(), userMessage({ text: 'ask LONG-FIGURE' }), A('a-2 LONG-FIGURE'), A('a-3 quiet'), A('a-4 LONG-FIGURE')]));
    store.upsertTurnNotes([{ sourceSessionId: 'sid-long', anchorUuid: '1', uText: 'ask LONG-FIGURE', uOriginalChars: 15, note: 'a note', searchTerms: '', sourceTimestamp: logs.get(locator)[1].time, slotEnd: 3 }]);
    const reply = await prepare(watcherOf({ sessionId: 'sid-long', sourceLocator: locator }), [{ topic: 'Long topic', literals: ['LONG-FIGURE'] }]);
    assert.equal(reply.keywords.rejected, undefined);
    const text = await topicOf(readerOf(), 'long topic');
    assert.equal(text.split(locator).length - 1, 1, text);
    assert.ok(text.includes(`\nL1  ${locator}\n\nL1:4 A: a-4 LONG-FIGURE\n`), text);
    assert.ok(addressLines(text).length >= 3 && addressLines(text).every(line => line.startsWith('L1:')), text);
  });

  test('a source is numbered by the order it first appears in, and a source of a later handoff is the same number, its header the number alone: the numbers go by source and not by handoff, and the members are not regrouped', async () => {
    const [x, y] = [LONG('11111111'), LONG('22222222')];
    await longRegister('sid-x', x, 'LONG-FIGURE of x first');
    await longRegister('sid-y', y, 'LONG-FIGURE of y');
    await longRegister('sid-x2', x, 'LONG-FIGURE of x second');
    const text = await topicOf(readerOf(), 'long topic');
    assert.equal(text, [
      OUTSIDE_NOTE, '',
      `L1  ${x}`, '', 'L1:2 A: LONG-FIGURE of x second', '',
      `L2  ${y}`, '', 'L2:2 A: LONG-FIGURE of y', '',
      'L1', '', 'L1:2 A: LONG-FIGURE of x first',
    ].join('\n'));
  });

  test('an outside source keeps its number across lineage members, and lineage members keep their S headers and addresses', async () => {
    await linked();
    await register('sid-o1', log('CHAIN-FIGURE from one'), [{ topic: 'Chain topic', literals: ['CHAIN-FIGURE'] }]);
    await register('sid-o2', log('CHAIN-FIGURE from two'), [{ topic: 'Chain topic', literals: ['CHAIN-FIGURE'] }]);
    assert.equal(await readerOf().historyTopics({ topic: 'chain topic' }), [
      OUTSIDE_NOTE, '', 'L1  sid-o2', '', 'L1:2 A: CHAIN-FIGURE from two', '', 'L2  sid-o1', '', 'L2:2 A: CHAIN-FIGURE from one', '', CHAIN_TEXT,
    ].join('\n'));
  });

  test('an outside source on both sides of the lineage members is one number, its later header the number alone', async () => {
    const x = LONG('44444444');
    const outside = async (sessionId, text) => {
      logs.set(x, log(text));
      const reply = await prepare(watcherOf({ sessionId, sourceLocator: x }), [{ topic: 'Chain topic', literals: ['CHAIN-FIGURE'] }]);
      assert.equal(reply.keywords.rejected, undefined);
    };
    await outside('sid-x1', 'CHAIN-FIGURE of x first');
    await linked();
    await outside('sid-x2', 'CHAIN-FIGURE of x second');
    assert.equal(await readerOf().historyTopics({ topic: 'chain topic' }), [
      OUTSIDE_NOTE, '', `L1  ${x}`, '', 'L1:2 A: CHAIN-FIGURE of x second', '', CHAIN_TEXT, '', 'L1', '', 'L1:2 A: CHAIN-FIGURE of x first',
    ].join('\n'));
  });

  test('the result a row names is written with the number of its source', async () => {
    const seed = (token, sessionId, createdAt) => store.insertHandoff({
      sessionId, segment: 1, loadToken: token, createdAt, pathsToKeep: '[]', summary: 'seed', summaryTokens: 1, projectId: PROJECT, transcriptPath: null,
    }).handoffId;
    const rowOf = (sessionId, sourceLocator, unitKind, unitAt, content) => ({ projectId: PROJECT, topicKey: 'budget', topicTitle: 'Budget', sessionId, sourceLocator, unitKind, unitAt, content, literals: ['x'] });
    const located = seed('seed-a', 'sid-seed-a', PARENT_AT);
    store.insertTopicRows(located, [
      rowOf('sid-seed-a', LONG('33333333'), 'row', 7, { printed: true, row: { row: 7, kind: 'C', text: 'a call', result: 8 } }),
      rowOf('sid-seed-a', LONG('33333333'), 'block', 9, { printed: true, block: { start: 9, end: 12, unavailable: false, rows: [{ row: 10, kind: 'C', text: 'a call', result: 11 }], note: null } }),
    ]);
    assert.equal(await topicOf(readerOf()), [
      OUTSIDE_NOTE, '',
      `L1  ${LONG('33333333')}`, '', 'L1:9-12', 'L1:10 C (result L1:11): a call', '',
      'L1:7 C (result L1:8): a call',
    ].join('\n'));
    const newer = seed('seed-b', 'sid-seed-b', PARENT_AT + 1000);
    store.insertTopicRows(newer, [rowOf('sid-seed-b', LONG('44444444'), 'row', 3, { printed: true, row: { row: 3, kind: 'A', text: 'a newer source' } })]);
    assert.equal(await topicOf(readerOf()), [
      OUTSIDE_NOTE, '',
      `L1  ${LONG('44444444')}`, '', 'L1:3 A: a newer source', '',
      `L2  ${LONG('33333333')}`, '', 'L2:9-12', 'L2:10 C (result L2:11): a call', '',
      'L2:7 C (result L2:8): a call',
    ].join('\n'));
  });

  test('a source without a locator is named by its session on its first header and its block rows have no address', async () => {
    seedSession('sid-nl', null, [[1, { u: 'child ask', note: 'settled NOLOC-FIGURE once' }]]);
    const reply = await prepare(watcherOf({ sessionId: 'sid-nl', sourceLocator: null }), [{ topic: 'Budget', literals: ['NOLOC-FIGURE'] }]);
    assert.equal(reply.keywords.rejected, undefined);
    assert.equal(store._db.prepare('SELECT source_locator FROM topic_row').get().source_locator, null, 'precondition: no locator was stored');
    assert.equal(await topicOf(readerOf()), [OUTSIDE_NOTE, '', 'L1  sid-nl', '', 'L1 (rows unavailable)', 'U: child ask', '| settled NOLOC-FIGURE once'].join('\n'));
  });

  test('two sessions with no locator are two numbers by first appearance, and the later header of the first is its number alone, none of their rows addressed', async () => {
    const closeAs = async (sessionId, anchor, literal) => {
      seedSession(sessionId, null, [[anchor, { u: `ask ${literal}`, note: `settled ${literal}` }]]);
      const reply = await prepare(watcherOf({ sessionId, sourceLocator: null }), [{ topic: 'Budget', literals: [literal] }]);
      assert.equal(reply.keywords.rejected, undefined);
    };
    await closeAs('sid-nl', 1, 'NL-ONE');
    await closeAs('sid-nl2', 1, 'NL-TWO');
    await closeAs('sid-nl', 2, 'NL-THREE');
    assert.equal(await topicOf(readerOf()), [
      OUTSIDE_NOTE, '',
      'L1  sid-nl', '', 'L1 (rows unavailable)', 'U: ask NL-THREE', '| settled NL-THREE', '',
      'L2  sid-nl2', '', 'L2 (rows unavailable)', 'U: ask NL-TWO', '| settled NL-TWO', '',
      'L1', '', 'L1 (rows unavailable)', 'U: ask NL-ONE', '| settled NL-ONE',
    ].join('\n'));
  });

  test('rows stored with addresses and no locator are printed without them: a row has none, a block says its rows are unavailable and says what opens it only where a message delivered it', async () => {
    const { handoffId } = store.insertHandoff({
      sessionId: 'sid-seed', segment: 1, loadToken: 'seed-token', createdAt: PARENT_AT, pathsToKeep: '[]', summary: 'seed', summaryTokens: 1, projectId: PROJECT, transcriptPath: null,
    });
    const rowOf = (unitKind, unitAt, content) => ({ projectId: PROJECT, topicKey: 'budget', topicTitle: 'Budget', sessionId: 'sid-seed', sourceLocator: null, unitKind, unitAt, content, literals: ['x'] });
    store.insertTopicRows(handoffId, [
      rowOf('row', 7, { printed: true, row: { row: 7, kind: 'A', text: 'lone row', result: 8 } }),
      rowOf('block', 8, { printed: true, block: { start: 8, end: 9, unavailable: false, opening: { kind: 'delivered' }, rows: [{ row: 8, kind: 'H', text: 'delivered text' }], note: null } }),
      rowOf('block', 9, {
        printed: true,
        block: {
          start: 9, end: 12, unavailable: false, opening: { kind: 'continues', row: 2, cue: 'the ask' },
          rows: [{ row: 9, kind: 'U', text: 'user words' }, { row: 10, kind: 'C', text: 'a call', result: 11 }], note: 'the note',
        },
      }),
    ]);
    assert.equal(await topicOf(readerOf()), [
      OUTSIDE_NOTE, '', 'L1  sid-seed', '',
      'L1 (rows unavailable)', 'U: user words', 'C: a call', '| the note', '',
      'L1 (rows unavailable)', 'opens on a delivered message', 'H: delivered text', '',
      'A: lone row',
    ].join('\n'));
  });
});

describe('what the rows of the topic are made of', () => {
  test('what is written to the log and the notes after the registration changes nothing, and the answer needs no log: the rows are as they were frozen, the source log deleted too', async () => {
    await linked();
    await register('sid-late', log('CHAIN-FIGURE of a block', 'tail'), [{ topic: 'Chain topic', literals: ['CHAIN-FIGURE'] }], { records: [[1, { u: 'ask', note: 'the note of CHAIN-FIGURE', end: 3 }]] });
    const reader = readerOf();
    const before = await reader.historyTopics({ topic: 'chain topic' });
    reads = [];
    assert.equal(await reader.historyTopics({ topic: 'chain topic' }), before);
    assert.deepEqual(reads, [], 'the answer is the rows of the table: no log is opened for it');
    const longer = [...logs.get('sid-child'), A('CHAIN-FIGURE written after the registration')];
    logs.set('sid-child', longer);
    logs.set('sid-late', log('CHAIN-FIGURE rewritten', 'rewritten'));
    store.upsertTurnNotes([{ sourceSessionId: 'sid-late', anchorUuid: '1', uText: 'ask', uOriginalChars: 3, note: 'a note rewritten, CHAIN-FIGURE too', searchTerms: '', sourceTimestamp: logs.get('sid-late')[1].time, slotEnd: 3 }]);
    assert.equal(await reader.historyTopics({ topic: 'chain topic' }), before, 'the log and a note changed');
    for (const id of ['sid-child', 'sid-parent', 'sid-late']) logs.delete(id);
    assert.equal(await reader.historyTopics({ topic: 'chain topic' }), before, 'the logs are gone');
    assert.deepEqual(reads, []);
    assert.ok(before.includes('| the note of CHAIN-FIGURE'), 'the note the block was frozen with');
  });

  // The two registrations of one segment whose units are the cases of the rule: a block of the first member that the segment holds a row of, and a block that opens on a row of an earlier member.
  const STRADDLE = (() => {
    const events = sessionLog([
      systemMessage(), userMessage({ text: 'ask one' }), A('reply one'), A('done one'), A('done one again'),
      userMessage({ text: 'ask two' }), A('working'), userMessage({ text: 'also this' }), A('late needle'), A('more work'), A('done two'), userMessage({ text: 'ask three' }), A('ok'),
    ]);
    return {
      sessionId: 'sid-straddle', events, literal: 'late needle', parentAt: events[6].time, grepHeader: 'S1',
      records: [[1, { u: 'ask one', note: 'note A', end: 4 }], [5, { u: 'ask two', note: 'note B', end: 10 }], [7, { u: 'also this' }], [11, { u: 'ask three', note: 'note C', end: 12 }]],
    };
  })();
  const OPENING = (() => {
    const events = sessionLog([systemMessage(), userMessage({ text: 'ask one' }), A('working'), compactCheckpoint(), A('OPENED-FIGURE here')]);
    return {
      sessionId: 'sid-open', events, literal: 'OPENED-FIGURE', parentAt: events[2].time, grepHeader: 'S2',
      records: [[1, { u: 'ask one', note: 'note one', end: 2 }], [4, { u: '', note: 'slot note', end: 4 }]],
    };
  })();

  for (const [name, fixture] of [['a block of the member before the segment that the segment holds a row of', STRADDLE], ['a block that opens on a row of an earlier member', OPENING]]) {
    test(`${name} is printed as history_grep printed it when the topic was registered: the text of the unit is the same, the member's label and the addresses are the read's own`, async () => {
      const { sessionId, literal, parentAt, records, grepHeader } = fixture;
      const { events } = fixture;
      seedSession(sessionId, events, records);
      const parentId = store.insertHandoff({
        sessionId, segment: 1, loadToken: `parent-${sessionId}`, createdAt: parentAt, pathsToKeep: '[]', summary: 'parent', summaryTokens: 1, projectId: PROJECT, transcriptPath: sessionId,
      }).handoffId;
      loadInto(parentId, sessionId, LOADED_AT);
      const registration = await prepare(watcherOf({ sessionId }), [{ topic: 'Budget', literals: [literal] }]);
      assert.equal(registration.keywords.rejected, undefined);
      const lineage = forNewHandoff({ store, projectId: PROJECT, sessionId, sourceLocator: sessionId, createdAt: NOW }).lineage;
      assert.equal(lineage.length, 2, 'the log is two members, the block the first\'s');
      const asGrepped = await grepHistory({ store, lineage, literals: [literal], range: 'S2', dialogueSource, dialogueProjection });
      loadInto(handoffIdOf(registration.load_token), 'sid-reader');
      const asRead = await topicOf(readerOf());
      const unit = text => text.split('\n').slice(2).join('\n').replace(/\b(?:S\d+|sid-[a-z]+):(\d+)/g, ':$1');
      assert.ok(asGrepped.startsWith(`${grepHeader}  ${sessionId}\n\n`), 'precondition: history_grep lists it under the member that admits the block');
      assert.ok(asRead.startsWith(`S2  ${sessionId}\n\n`), 'the rows of the handoff are under the member of the handoff');
      assert.equal(unit(asRead), unit(asGrepped));
      assert.ok(unit(asRead).includes(literal));
    });
  }

  test('a block that opens on a row of an earlier member is printed outside the lineage with the number of its source', async () => {
    const { sessionId, literal, parentAt, records, events } = OPENING;
    seedSession(sessionId, events, records);
    const parentId = store.insertHandoff({
      sessionId, segment: 1, loadToken: `parent-${sessionId}`, createdAt: parentAt, pathsToKeep: '[]', summary: 'parent', summaryTokens: 1, projectId: PROJECT, transcriptPath: sessionId,
    }).handoffId;
    loadInto(parentId, sessionId, LOADED_AT);
    const registration = await prepare(watcherOf({ sessionId }), [{ topic: 'Budget', literals: [literal] }]);
    assert.equal(registration.keywords.rejected, undefined);
    const text = await topicOf(readerOf({ sessionId: 'sid-nobody' }));
    assert.match(text, /^continues L1:1 U: "ask one"$/m, text);
    const other = await register('sid-other', log('budget figure of another source'), [{ topic: 'Budget', literals: ['budget figure'] }], { now: () => NOW + 5000 });
    assert.ok(other.handoffId);
    assert.match(await topicOf(readerOf({ sessionId: 'sid-nobody' })), /^continues L2:1 U: "ask one"$/m);
  });

  test('a unit frozen at the edge of what a row and a note print is read as history_grep printed it: a row windowed around its hit and a note whose window is the literal alone are not cut again', async () => {
    const needle = 'NEEDLE-ONE';
    const wide = `LONG-${'z'.repeat(395)}`;
    const longRow = `${'a '.repeat(500)}${needle}${' b'.repeat(500)}`;
    const longNote = `${'x'.repeat(1000)}${wide}${'y'.repeat(1000)}`;
    const events = sessionLog([systemMessage(), userMessage({ text: 'child ask' }), A(longRow), A('tail')]);
    seedSession('sid-edge', events, [[1, { u: 'child ask', note: longNote, end: 3 }]]);
    const registration = await prepare(watcherOf({ sessionId: 'sid-edge' }), [{ topic: 'Budget', literals: [needle, wide] }]);
    assert.deepEqual(registration.keywords, { added: 2 });
    const lineage = forNewHandoff({ store, projectId: PROJECT, sessionId: 'sid-edge', sourceLocator: 'sid-edge', createdAt: NOW }).lineage;
    const asGrepped = await grepHistory({ store, lineage, literals: [needle, wide], dialogueSource, dialogueProjection });
    loadInto(handoffIdOf(registration.load_token), 'sid-reader');
    const asRead = await topicOf(readerOf());
    const unit = text => text.split('\n').slice(2).join('\n');
    assert.ok(asRead.includes(`| …${wide}…`), 'the note is the literal alone, as it was printed');
    assert.ok(asRead.split('\n').some(line => line.includes('…') && line.includes(needle) && line.length < longRow.length / 2), 'the row is the window around its hit');
    assert.equal(unit(asRead), unit(asGrepped));
  });

  test('a handoff the sweep collected keeps its rows, which are then rows of other work in the project: nothing is dropped for the lineage having lost a member, and a head of the lineage kept is still its own', async () => {
    const parent = await register('sid-parent', log('GC-FIGURE of the parent'), [{ topic: 'Budget', literals: ['GC-FIGURE'] }], { now: () => PARENT_AT });
    loadInto(parent.handoffId, 'sid-child', LOADED_AT);
    const child = await register('sid-child', log('GC-FIGURE of the child'), [{ topic: 'Budget', literals: ['GC-FIGURE'] }]);
    loadInto(child.handoffId, 'sid-reader');
    const reader = readerOf();
    assert.equal(await topicOf(reader), ['S2  sid-child', '', 'S2:2 A: GC-FIGURE of the child', '', 'S1  sid-parent', '', 'S1:2 A: GC-FIGURE of the parent'].join('\n'));
    store.sweep(7 * DAY_MS, { now: NOW + (GC_HANDOFF_MAX_AGE_DAYS - 5) * DAY_MS });
    assert.equal(store.getHandoff(parent.handoffId), null, 'precondition: the sweep collected the parent');
    assert.ok(store.getHandoff(child.handoffId), 'precondition: and kept the child');
    assert.equal(await topicOf(reader), [
      OUTSIDE_NOTE, '', 'S1  sid-child', '', 'S1:2 A: GC-FIGURE of the child', '', 'L1  sid-parent', '', 'L1:2 A: GC-FIGURE of the parent',
    ].join('\n'));
  });

  test('a topic the old keywords column holds and no row of the table does is no topic: the column is not read, and nothing fails', async () => {
    const legacy = store.insertHandoff({
      sessionId: 'sid-old', segment: 1, loadToken: 'old-token', createdAt: PARENT_AT, pathsToKeep: '[]', summary: 'old', summaryTokens: 1, projectId: PROJECT, transcriptPath: 'sid-old',
    }).handoffId;
    store._db.prepare('UPDATE handoff SET keywords = ? WHERE handoff_id = ?').run(JSON.stringify([{ topic: 'Legacy topic', literals: ['LEGACY-FIGURE'] }]), legacy);
    assert.ok(store._db.prepare('SELECT keywords FROM handoff WHERE handoff_id = ?').get(legacy).keywords.includes('Legacy topic'), 'precondition: the column holds the topic');
    loadInto(legacy, 'sid-reader');
    await assert.rejects(readerOf().historyTopics({ topic: 'Legacy topic' }), { message: notATopic('Legacy topic') });
  });
});

describe('a read that fails', () => {
  test('the table that cannot be read, the lineage that cannot be read: the sentence of the unreadable history, whatever the cause, and the next call reads afresh', async (t) => {
    await linked();
    const reader = readerOf();
    const table = t.mock.method(store, 'topicRowsOfTopic', () => { throw new Error('the table cannot be read'); });
    await assert.rejects(reader.historyTopics({ topic: 'chain topic' }), { message: HISTORY_UNREADABLE_MESSAGE });
    table.mock.restore();
    const edge = t.mock.method(store, 'findLatestDeliveryInSession', () => { throw new Error('the edges cannot be read'); });
    await assert.rejects(reader.historyTopics({ topic: 'chain topic' }), { message: HISTORY_UNREADABLE_MESSAGE });
    edge.mock.restore();
    assert.equal(await reader.historyTopics({ topic: 'chain topic' }), CHAIN_TEXT);
  });
});

describe('which calls are asked for', () => {
  test('exactly one of topic, query and folder, and a folder goes with a query only: the sentence for each miss, before the topic table is read', async (t) => {
    const reader = readerOf();
    const asked = [t.mock.method(store, 'topicRowsOfTopic'), t.mock.method(store, 'topicRowsOfProject'), t.mock.method(store, 'topicRowsOfHandoffs')];
    for (const args of [{}, { topic: 'a', query: 'b' }, { topic: 'a', folder: 'b/' }, { topic: 'a', query: 'b', folder: 'c/' }]) {
      await assert.rejects(reader.historyTopics(args), { message: EXCLUSIVE }, JSON.stringify(args));
    }
    assert.deepEqual(asked.map(each => each.mock.callCount()), [0, 0, 0]);
  });

  test('a topic and a query need no handoff loaded, a folder alone still needs one: the sentence of the unloaded session', async () => {
    await register('sid-a', log('BUDGET-FIGURE settled'), [{ topic: 'Budget', literals: ['BUDGET-FIGURE'] }]);
    const reader = readerOf({ sessionId: 'sid-nobody' });
    assert.ok((await topicOf(reader)).includes('L1:2 A: BUDGET-FIGURE settled'));
    assert.equal(await reader.historyTopics({ query: 'budget' }), 'Budget');
    await assert.rejects(reader.historyTopics({ folder: 'budget/' }), { message: NO_HANDOFF_MESSAGE });
  });

  test('the search of the service reads no topic: a call that gives a topic and no q has a q that is none, as one with no usable literal has', async () => {
    const reader = readerOf();
    for (const args of [{}, { topic: 'Budget' }, { topic: 'Budget', range: 'S1' }]) {
      await assert.rejects(reader.historyGrep(args), { message: HISTORY_QUERY_MESSAGE }, JSON.stringify(args));
    }
  });
});
