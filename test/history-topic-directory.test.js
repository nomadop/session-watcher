// test/history-topic-directory.test.js — the directory of the load page and the folders and the query of `history_topics` built from the topic table (the contract of
// `docs/superpowers/plans/2026-12-20-topic-store.md`, "目录与加载页"): the topics are the rows the handoffs of the lineage registered, and the keywords column of a handoff row is neither written nor read. The topics are
// registered through `prepareHandoff` over the real Store and the real Dialogue seam of DSH, the page is the payload `loadedHandoffPayload` builds, and the folders and the query are read through
// `createTurnReadService`, so what is asserted is the text a model is given.
import test, { beforeEach, afterEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { SessionWatcher } from '../lib/session-watcher.js';
import { createHandoffComposition } from '../lib/handoff.js';
import { GC_HANDOFF_MAX_AGE_DAYS } from '../lib/constants.js';
import { buildLoadPage } from '../lib/history-notes.js';
import { KEYWORDS_UNLISTED, NO_TOPIC_LINE } from '../lib/history-render.js';
import { modelPolicyFor } from '../lib/model-policy.js';
import { openStore, closeStore } from '../lib/store.js';
import { createTurnReadService } from '../lib/turn-read-service.js';
import { FOLDERS_UNLISTED_MESSAGE, NO_HANDOFF_MESSAGE } from '../lib/turn-tool-recovery.js';
import { loadedHandoffPayload } from '../lib/wire.js';
import { createDshDialogueSource } from '../lib/harness/dsh/dialogue-source.js';
import { createDshDialogueProjection } from '../lib/harness/dsh/history-turn-rules.js';
import { loadedTokenOf } from '../dsh/src/handoff-text.js';
import { assistantMessage, sessionLog, systemMessage, userMessage } from './helpers/dsh-events.js';
import { ccRig } from './helpers/attribution-fixtures.js';

const { createSurfaceProjection } = ccRig();

const NOTICE = 'the sentence of the host';
const OUTSIDE_NOTE = 'Rows addressed S{k}:{n} are of the history behind the loaded handoff; rows addressed L{k}:{n} are of other work in this project, row {n} of the log its L{k} header names.';
const notATopic = topic => `${topic} is not a topic of this project; history_topics finds topics by query.`;
const notAFolder = folder => `${folder} is not a folder of this load; folders are the lines ending in / that the load page and history_topics print.`;

const PROJECT = 'proj-directory';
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

const dialogueSource = { read: async (locator, options) => { reads.push(locator); return shapeSource.read(locator, options); } };

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sw-topic-directory-'));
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
// A session that closes a segment: its log is the id's (`logs`), its source the id.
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

// The rows of a log from the third on: the first is the system row, the second the user's ask.
const log = (...texts) => sessionLog([systemMessage(), userMessage({ text: 'ask' }), ...texts.map(text => assistantMessage({ text }))]);

const prepare = (watcher, keywords, extra = {}) => watcher.prepareHandoff({ summary: 'the summary', keywords, ...extra });
const handoffIdOf = token => store.getHandoffByToken(token).handoffId;

// A session closes its segment and registers its topics: the handoff it makes and its id.
async function register(sessionId, events, keywords, { projectId = PROJECT, now, nextTask } = {}) {
  logs.set(sessionId, events);
  const reply = await prepare(watcherOf({ sessionId, projectId, ...now ? { now } : {} }), keywords, nextTask === undefined ? {} : { nextTask });
  assert.equal(reply.status, 'ready');
  if (keywords !== undefined) assert.equal(reply.keywords.rejected, undefined, 'the topics were kept');
  return { reply, token: reply.load_token, handoffId: handoffIdOf(reply.load_token) };
}

// The delivery of a handoff into a session, loaded no later than `at`.
const loadInto = (handoffId, sessionId, at = LOADED_AT) => store.insertHandoffLoad({ handoffId, sessionId, loadedAt: at, claimResult: 'primary' });

// The delivery of a handoff by its token to the session `sid-reader`, as the load route does, and the package it answers.
const deliver = token => watcherOf({ sessionId: 'sid-reader' }).deliverHandoff({ loadToken: token });

// The read tools of a session; a session that loaded nothing reads the project all the same.
const readerOf = ({ sessionId = 'sid-reader', projectId = PROJECT, group } = {}) => createTurnReadService({
  store: () => store, sessionId: () => sessionId, projectId: () => projectId, dialogueSource, dialogueProjection, ...group ? { group } : {},
});

// The payload the load route answers for a delivered package, its page built by the real builder over `over` (the store, or a copy of it that fails).
const payloadOf = (core, { group, over = store } = {}) => loadedHandoffPayload(core, {
  store: over, historyNotesBuilder: args => buildLoadPage({ ...args, ...group ? { group } : {} }), dialogueSource, dialogueProjection, notice: NOTICE,
});
const pageOf = async (handoffId, options = {}) => (await payloadOf({ found: true, handoff_id: handoffId, next_task: options.nextTask ?? null }, options)).history_notes;

// The titles the keywords section of a page lists, or null where the page has no such section.
const sectionOf = (page) => {
  const found = page.split('\n\n').find(group => group.startsWith('Topics settled in earlier sessions'));
  return found === undefined ? null : found.split('\n').slice(1);
};
const topicRows = () => store._db.prepare('SELECT * FROM topic_row ORDER BY seq').all();

// A grouping that answers nothing to group, and the pages it was asked for.
const askedGrouping = (answer = () => [[]]) => {
  const asked = [];
  return { asked, group: (topics) => { asked.push(topics.map(({ position }) => position)); return answer(topics); } };
};

// Titles that cost a thousand characters each: a root page holds two of them beside the rest folder and not three.
const WIDE = 1000;
const wide = n => Array.from({ length: n }, (_, i) => `marker_${i} ${'x'.repeat(WIDE - `marker_${i} `.length)}`);
const FIGURES = ['apple', 'banana', 'cherry', 'durian', 'elder', 'fig'];
const topicsOf = (titles, from = 0) => titles.map((topic, i) => ({ topic, literals: [FIGURES[from + i]] }));
const logOf = (from, to) => log(...FIGURES.slice(from, to).map(figure => `${figure} was settled`));

// The titles under the lines of a page, every folder among them opened in turn: whatever the page puts where, the topics of the directory.
async function titlesUnder(reader, lines) {
  const titles = [];
  for (const line of lines) {
    if (line.endsWith('/')) titles.push(...await titlesUnder(reader, (await reader.historyTopics({ folder: line })).split('\n')));
    else titles.push(line);
  }
  return titles;
}
const directoryOf = (reader, page) => titlesUnder(reader, sectionOf(page));

describe('whose topics the directory lists', () => {
  test('the topics of the handoffs of the lineage, and not those another lineage of the project registered: the page lists the chain, and history_topics still reads the other one by its title', async () => {
    const parent = await register('sid-parent', log('apple was settled'), [{ topic: 'Alpha topic', literals: ['apple'] }]);
    loadInto(parent.handoffId, 'sid-child');
    const child = await register('sid-child', log('banana was settled'), [{ topic: 'Beta topic', literals: ['banana'] }]);
    await register('sid-other', log('cherry was settled elsewhere'), [{ topic: 'Gamma topic', literals: ['cherry'] }]);

    assert.deepEqual(sectionOf(await pageOf(child.handoffId)), ['Alpha topic', 'Beta topic']);
    loadInto(child.handoffId, 'sid-reader');
    const read = await readerOf().historyTopics({ topic: 'Gamma topic' });
    assert.equal(read.split('\n')[0], OUTSIDE_NOTE);
    assert.ok(read.includes('cherry was settled elsewhere'));
  });

  test('the folders of the loaded handoff cover its lineage alone: the opened folder holds the titles the root page leaves out and none of another lineage, while the query is the project\'s and finds what only another lineage registered', async () => {
    const titles = wide(6);
    const parent = await register('sid-parent', logOf(0, 3), topicsOf(titles.slice(0, 3), 0));
    loadInto(parent.handoffId, 'sid-child');
    const child = await register('sid-child', logOf(3, 5), topicsOf(titles.slice(3, 5), 3));
    await register('sid-other', logOf(5, 6), topicsOf(titles.slice(5), 5));
    loadInto(child.handoffId, 'sid-reader');
    const grouping = askedGrouping();
    const reader = readerOf({ group: grouping.group });

    const found = await directoryOf(reader, await pageOf(child.handoffId, { group: grouping.group }));
    assert.deepEqual([...found].sort(), titles.slice(0, 5).sort(), 'the five titles of the chain, once each');
    assert.equal(await reader.historyTopics({ query: 'durian' }), titles[3]);
    assert.equal(await reader.historyTopics({ query: 'fig' }), titles[5], 'a literal only the other lineage registered');
    assert.ok((await reader.historyTopics({ topic: titles[5] })).includes('fig was settled'), 'the topic of the other lineage is read by its title');
  });

  test('a session that loaded no handoff is told so by the folder alone, and queries the project and reads a topic all the same', async () => {
    await register('sid-a', log('apple was settled'), [{ topic: 'Alpha topic', literals: ['apple'] }]);
    const reader = readerOf({ sessionId: 'sid-nobody' });

    assert.equal(await reader.historyTopics({ query: 'apple' }), 'Alpha topic');
    await assert.rejects(reader.historyTopics({ folder: '(others)/' }), { message: NO_HANDOFF_MESSAGE });
    assert.ok((await reader.historyTopics({ topic: 'Alpha topic' })).includes('apple was settled'));
  });
});

describe('what the directory makes of the rows', () => {
  test('a topic registered by several handoffs of the chain is listed once, at the place of its first registration and under the writing of the earliest row, whatever case and white space the later ones wrote', async () => {
    const parent = await register('sid-parent', log('banana was settled', 'apple was settled'), [{ topic: 'Beta', literals: ['banana'] }, { topic: 'Alpha  Topic', literals: ['apple'] }]);
    loadInto(parent.handoffId, 'sid-child');
    const child = await register('sid-child', log('apple again', 'gamma was settled'), [{ topic: 'Gamma', literals: ['gamma'] }, { topic: 'alpha topic', literals: ['apple'] }]);

    assert.deepEqual(sectionOf(await pageOf(child.handoffId)), ['Beta', 'Alpha Topic', 'Gamma']);
  });

  test('every handoff of a chain of any length lists its topics, the oldest to the newest', async () => {
    const first = await register('sid-first', log('apple was settled'), [{ topic: 'First topic', literals: ['apple'] }]);
    loadInto(first.handoffId, 'sid-second', LOADED_AT);
    const second = await register('sid-second', log('banana was settled'), [{ topic: 'Second topic', literals: ['banana'] }]);
    loadInto(second.handoffId, 'sid-third', LOADED_AT + 1000);
    const third = await register('sid-third', log('cherry was settled'), [{ topic: 'Third topic', literals: ['cherry'] }]);
    loadInto(third.handoffId, 'sid-fourth', LOADED_AT + 2000);
    const fourth = await register('sid-fourth', log('durian was settled'), [{ topic: 'Fourth topic', literals: ['durian'] }]);
    assert.deepEqual(sectionOf(await pageOf(fourth.handoffId)), ['First topic', 'Second topic', 'Third topic', 'Fourth topic']);
    loadInto(fourth.handoffId, 'sid-reader', LOADED_AT + 3000);
    assert.equal(await readerOf().historyTopics({ query: 'topic' }).then(text => text.split('\n').length), 4);
  });

  test('the place of a topic is that of its first registration: the page that holds the newest titles direct holds the topic a later handoff registered again as old, and the folder holds it', async () => {
    const titles = wide(4);
    const parent = await register('sid-parent', logOf(0, 2), topicsOf(titles.slice(0, 2), 0));
    loadInto(parent.handoffId, 'sid-child');
    const again = titles[1].replace('marker_1', 'MARKER_1');
    const child = await register('sid-child', logOf(1, 4), [...topicsOf(titles.slice(2), 2), { topic: again, literals: ['banana'] }]);
    const grouping = askedGrouping();

    const lines = sectionOf(await pageOf(child.handoffId, { group: grouping.group }));
    assert.deepEqual(lines.filter(line => !line.endsWith('/')), [titles[2], titles[3]], 'the newest two stand direct, the repeated one, registered last, is not among them');
    loadInto(child.handoffId, 'sid-reader');
    assert.deepEqual((await titlesUnder(readerOf({ group: grouping.group }), ['(others)/'])).sort(), [titles[0], titles[1]].sort(), 'it is listed under the writing of its first row');
  });

  test('a chain whose handoffs registered nothing has no keywords section and the grouping is not asked; a handoff of it that registered nothing adds no topic', async () => {
    const parent = await register('sid-parent', log('apple was settled'), undefined);
    loadInto(parent.handoffId, 'sid-child');
    const child = await register('sid-child', log('banana was settled'), undefined);
    const grouping = askedGrouping();
    assert.equal(sectionOf(await pageOf(child.handoffId, { group: grouping.group })), null);
    assert.deepEqual(grouping.asked, []);

    const next = await register('sid-next', log('cherry was settled'), [{ topic: 'Gamma', literals: ['cherry'] }]);
    loadInto(child.handoffId, 'sid-next', LOADED_AT + 1000);
    const last = await register('sid-last', log('durian was settled'), undefined);
    loadInto(next.handoffId, 'sid-last', LOADED_AT + 2000);
    assert.deepEqual(sectionOf(await pageOf(last.handoffId)), ['Gamma']);
  });

  test('a handoff of the chain the sweep collected leaves the directory: its topics are not listed, and history_topics still reads their rows and finds them by query; the rows of the table are the rows they were', async () => {
    const parent = await register('sid-parent', log('apple was settled'), [{ topic: 'Alpha topic', literals: ['apple'] }], { now: () => PARENT_AT });
    loadInto(parent.handoffId, 'sid-child');
    const child = await register('sid-child', log('banana was settled'), [{ topic: 'Beta topic', literals: ['banana'] }]);
    loadInto(child.handoffId, 'sid-reader', NOW + 1000);
    const before = topicRows();
    assert.deepEqual(sectionOf(await pageOf(child.handoffId)), ['Alpha topic', 'Beta topic']);

    store.sweep(7 * DAY_MS, { now: NOW + (GC_HANDOFF_MAX_AGE_DAYS - 5) * DAY_MS });
    assert.equal(store.getHandoff(parent.handoffId), null, 'precondition: the sweep collected the parent');
    assert.deepEqual(sectionOf(await pageOf(child.handoffId)), ['Beta topic']);
    assert.ok((await readerOf().historyTopics({ topic: 'Alpha topic' })).includes('apple was settled'));
    assert.equal(await readerOf().historyTopics({ query: 'Alpha' }), 'Alpha topic', 'the query reads the rows of the project, those of the handoff the sweep collected too');
    assert.deepEqual(topicRows(), before);
  });

  test('the keywords column of a handoff row is no source of topics: a column that holds a table and no row of the table makes a page with no section, a topic that is none, a query that finds nothing and no failure', async () => {
    const old = await register('sid-old', log('apple was settled'), undefined);
    store._db.prepare('UPDATE handoff SET keywords = ? WHERE handoff_id = ?').run(JSON.stringify([{ topic: 'Old topic', literals: ['apple'] }]), old.handoffId);
    loadInto(old.handoffId, 'sid-reader');
    const grouping = askedGrouping();
    const reader = readerOf({ group: grouping.group });

    assert.equal(sectionOf(await pageOf(old.handoffId, { group: grouping.group })), null);
    await assert.rejects(reader.historyTopics({ topic: 'Old topic' }), { message: notATopic('Old topic') });
    assert.equal(await reader.historyTopics({ query: 'apple' }), NO_TOPIC_LINE);
    await assert.rejects(reader.historyTopics({ folder: '(others)/' }), { message: notAFolder('(others)/') });
    assert.deepEqual(grouping.asked, []);
  });

  test('the next task is the head handoff\'s: the root page of the delivered package and the folder history_topics opens are laid out by it, and the next task of an ancestor is no part of either', async () => {
    const titles = wide(5);
    const parent = await register('sid-parent', logOf(0, 3), topicsOf(titles.slice(0, 3), 0), { nextTask: 'work on marker_2' });
    loadInto(parent.handoffId, 'sid-child');
    const child = await register('sid-child', logOf(3, 5), topicsOf(titles.slice(3), 3), { nextTask: 'work on marker_0' });
    const grouping = askedGrouping();

    const delivered = await deliver(child.token);
    const page = (await payloadOf(delivered, { group: grouping.group })).history_notes;
    assert.deepEqual(sectionOf(page).filter(line => !line.endsWith('/')), [titles[0], titles[4]], 'the one the head\'s task names and the newest beside it');
    assert.deepEqual((await titlesUnder(readerOf({ group: grouping.group }), ['(others)/'])).sort(), [titles[1], titles[2], titles[3]].sort());
  });
});

describe('what a load and a registration leave alone', () => {
  test('the rows of the table are the rows registered: two loads of the handoff and the sweep change none, and what the log and the notes gain after the registration changes neither the section nor any answer of history_topics, which opens no log', async () => {
    const parent = await register('sid-parent', log('apple was settled'), [{ topic: 'Alpha topic', literals: ['apple'] }]);
    loadInto(parent.handoffId, 'sid-child');
    const child = await register('sid-child', log('banana was settled'), [{ topic: 'Beta topic', literals: ['banana'] }]);
    const before = topicRows();

    const first = await deliver(child.token);
    const second = await deliver(child.token);
    const section = sectionOf((await payloadOf(first)).history_notes);
    assert.deepEqual(section, ['Alpha topic', 'Beta topic']);
    assert.deepEqual(sectionOf((await payloadOf(second)).history_notes), section);
    assert.deepEqual(topicRows(), before, 'two loads');
    const reader = readerOf();
    const answers = async () => [await reader.historyTopics({ query: 'apple' }), await reader.historyTopics({ topic: 'Alpha topic' }), await reader.historyTopics({ topic: 'Beta topic' })];
    reads = [];
    const asked = await answers();
    assert.deepEqual(reads, [], 'no log is opened for them');

    logs.set('sid-parent', [...logs.get('sid-parent'), assistantMessage({ text: 'apple was settled again, later' })]);
    logs.set('sid-child', [...logs.get('sid-child'), assistantMessage({ text: 'banana was settled again, later' })]);
    store.upsertTurnNotes([{ sourceSessionId: 'sid-child', anchorUuid: '1', uText: 'ask', uOriginalChars: 3, note: 'a note with apple and banana', searchTerms: '', sourceTimestamp: logs.get('sid-child')[1].time, slotEnd: 3 }]);
    assert.deepEqual(sectionOf((await payloadOf(first)).history_notes), section);
    assert.deepEqual(await answers(), asked);
    assert.deepEqual(topicRows(), before);

    store.sweep(7 * DAY_MS, { now: NOW + (GC_HANDOFF_MAX_AGE_DAYS + 5) * DAY_MS });
    assert.deepEqual(topicRows(), before, 'the sweep');
  });

  test('a load scans neither the logs nor the notes for a literal: the sources it reads are those it reads for a lineage whose table holds no row', async () => {
    const parent = await register('sid-parent', log('apple was settled'), [{ topic: 'Alpha topic', literals: ['apple'] }]);
    loadInto(parent.handoffId, 'sid-child');
    const child = await register('sid-child', log('banana was settled'), [{ topic: 'Beta topic', literals: ['banana'] }]);
    const emptied = Object.assign(Object.create(store), { topicRowsOfHandoffs: () => [] });

    reads = [];
    assert.deepEqual(sectionOf(await pageOf(child.handoffId, { over: emptied })), null);
    const without = [...reads].sort();
    reads = [];
    assert.deepEqual(sectionOf(await pageOf(child.handoffId)), ['Alpha topic', 'Beta topic']);
    assert.deepEqual([...reads].sort(), without, 'the notes\' reads alone');
  });

  test('a handoff revised before it is delivered is listed by the rows of the revision, and the revision after the delivery adds no row to the handoff delivered', async () => {
    const first = await register('sid-child', log('apple was settled', 'banana was settled', 'cherry was settled'), [{ topic: 'Alpha topic', literals: ['apple'] }]);
    const revised = await prepare(watcherOf(), [{ topic: 'Beta topic', literals: ['banana'] }], { loadToken: first.token });
    assert.equal(revised.status, 'ready');
    assert.equal(revised.load_token, first.token, 'the same handoff');

    const delivered = await deliver(first.token);
    assert.deepEqual(sectionOf((await payloadOf(delivered)).history_notes), ['Alpha topic', 'Beta topic']);
    const rowsBefore = store.topicRowsOfHandoffs([first.handoffId]);
    const late = await prepare(watcherOf(), [{ topic: 'Gamma topic', literals: ['cherry'] }], { loadToken: first.token });
    assert.equal(late.status, 'ready');
    assert.notEqual(late.load_token, first.token, 'a delivered handoff is not revised: the call makes a new one');
    assert.deepEqual(store.topicRowsOfHandoffs([first.handoffId]), rowsBefore);
    assert.deepEqual(sectionOf((await payloadOf(delivered)).history_notes), ['Alpha topic', 'Beta topic']);
    assert.equal(store.topicRowsOfHandoffs([handoffIdOf(late.load_token)]).length, 1);
  });
});

describe('the query of the project', () => {
  test('a session that loaded nothing finds by words what every lineage of its project registered, a handoff nobody loaded included, and nothing of another project or of no project', async () => {
    const parent = await register('sid-parent', log('apple was settled'), [{ topic: 'Alpha topic', literals: ['apple'] }]);
    loadInto(parent.handoffId, 'sid-child');
    await register('sid-child', log('banana was settled'), [{ topic: 'Beta topic', literals: ['banana'] }]);
    await register('sid-lonely', log('cherry was settled'), [{ topic: 'Gamma topic', literals: ['cherry'] }]);
    await register('sid-abroad', log('durian was settled'), [{ topic: 'Delta topic', literals: ['durian'] }], { projectId: 'proj-other' });
    await register('sid-nowhere', log('elder was settled'), [{ topic: 'Epsilon topic', literals: ['elder'] }], { projectId: null });
    const reader = readerOf({ sessionId: 'sid-nobody' });

    assert.deepEqual((await reader.historyTopics({ query: 'topic' })).split('\n').sort(), ['Alpha topic', 'Beta topic', 'Gamma topic']);
    assert.equal(await reader.historyTopics({ query: 'cherry' }), 'Gamma topic', 'by the literal of a handoff nobody loaded');
    assert.equal(await reader.historyTopics({ query: 'durian' }), NO_TOPIC_LINE, 'a topic of another project');
    assert.equal(await reader.historyTopics({ query: 'elder' }), NO_TOPIC_LINE, 'a topic registered with no project');
    assert.equal(await readerOf({ projectId: 'proj-other' }).historyTopics({ query: 'durian' }), 'Delta topic');
    assert.equal(await readerOf({ projectId: null }).historyTopics({ query: 'topic' }), NO_TOPIC_LINE, 'a session of no project finds none');
  });

  test('a topic is found by the number of its literal alone, the words of the rows it was registered by with it', async () => {
    await register('sid-a', log('the figure 9417.58 was settled'), [{ topic: 'Budget baseline', literals: ['the figure 9417.58'] }]);
    const reader = readerOf({ sessionId: 'sid-nobody' });

    assert.equal(await reader.historyTopics({ query: '9417' }), 'Budget baseline');
    assert.equal(await reader.historyTopics({ query: 'settled' }), NO_TOPIC_LINE, 'the words of the row are no document of the topic, only its title and its literals');
  });

  test('the answer is the rows registered: what the log and the notes gain afterwards and the removal of the source change nothing, a registration alone changes it, and no source is opened, for a folder with the query as for the query', async () => {
    const titles = wide(6);
    const first = await register('sid-first', logOf(0, 4), topicsOf(titles.slice(0, 4), 0));
    loadInto(first.handoffId, 'sid-reader');
    const reader = readerOf({ sessionId: 'sid-nobody' });
    const root = (await reader.historyTopics({ query: 'marker' })).split('\n');
    const folder = root.find(line => line.endsWith('/'));
    assert.ok(folder, 'precondition: the page has a folder');
    const answers = async () => [await reader.historyTopics({ query: 'marker' }), await reader.historyTopics({ query: 'marker', folder })];
    const before = await answers();

    reads = [];
    logs.set('sid-first', [...logs.get('sid-first'), assistantMessage({ text: 'apple was settled again, marker_5 too' })]);
    store.upsertTurnNotes([{ sourceSessionId: 'sid-first', anchorUuid: '1', uText: 'ask', uOriginalChars: 3, note: 'a note with apple and marker_5', searchTerms: '', sourceTimestamp: logs.get('sid-first')[1].time, slotEnd: 3 }]);
    assert.deepEqual(await answers(), before, 'the log and the notes gained');
    logs.delete('sid-first');
    assert.deepEqual(await answers(), before, 'the source gone');
    assert.deepEqual(reads, [], 'no source was asked');

    await register('sid-second', logOf(4, 6), topicsOf(titles.slice(4), 4));
    assert.notDeepEqual(await reader.historyTopics({ query: 'marker' }), before[0], 'a registration is what the answer changes with');
  });
});

describe('the payload and its failures', () => {
  test('the payload carries neither the rows of the table nor the next task, built or failed', async (t) => {
    const child = await register('sid-child', log('banana was settled'), [{ topic: 'Beta topic', literals: ['banana'] }], { nextTask: 'the task of the handoff' });
    const delivered = await deliver(child.token);
    assert.equal(delivered.next_task, 'the task of the handoff', 'precondition: the package carries it');
    assert.equal('keywords' in delivered, false, 'the package of a delivery has no table');

    const built = await payloadOf(delivered);
    t.mock.method(store, 'topicRowsOfHandoffs', () => { throw new Error('the table cannot be read'); });
    const failed = await payloadOf(delivered);
    for (const payload of [built, failed]) {
      assert.equal('next_task' in payload || 'keywords' in payload, false);
      const { history_notes: page, ...rest } = payload;
      assert.equal(JSON.stringify(rest).includes('the task of the handoff'), false);
      assert.equal(page.includes('the task of the handoff'), false);
      assert.equal(JSON.stringify(payload).includes('literals'), false);
    }
  });

  test('a table that cannot be read replaces the section by its sentence and nothing else: the lineage and the notes are those of a page with no section, and the payload names no failure', async (t) => {
    const parent = await register('sid-parent', log('apple was settled'), [{ topic: 'Alpha topic', literals: ['apple'] }]);
    loadInto(parent.handoffId, 'sid-child');
    const child = await register('sid-child', log('banana was settled'), [{ topic: 'Beta topic', literals: ['banana'] }]);
    const none = await payloadOf({ found: true, handoff_id: child.handoffId }, { over: Object.assign(Object.create(store), { topicRowsOfHandoffs: () => [] }) });
    t.mock.method(store, 'topicRowsOfHandoffs', () => { throw new Error('the table cannot be read'); });
    const failed = await payloadOf({ found: true, handoff_id: child.handoffId });

    assert.equal(failed.history_notes_error, undefined);
    assert.deepEqual(failed.lineage, none.lineage);
    const groups = none.history_notes.split('\n\n');
    assert.deepEqual(failed.history_notes.split('\n\n'), [groups[0], KEYWORDS_UNLISTED, ...groups.slice(1)]);
  });

  test('a grouping that fails replaces the section by its sentence, answers a folder with the sentence of the folders that could not be listed, and leaves a topic read as it is', async () => {
    const titles = wide(5);
    const child = await register('sid-child', logOf(0, 5), topicsOf(titles));
    loadInto(child.handoffId, 'sid-reader');
    const grouping = askedGrouping(() => { throw new Error('the grouping fails'); });
    const reader = readerOf({ group: grouping.group });

    assert.ok((await pageOf(child.handoffId, { group: grouping.group })).includes(KEYWORDS_UNLISTED));
    await assert.rejects(reader.historyTopics({ folder: '(others)/' }), { message: FOLDERS_UNLISTED_MESSAGE });
    assert.ok((await reader.historyTopics({ topic: titles[0] })).includes('apple was settled'));
  });
});
