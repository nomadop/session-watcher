// The DSH tool set and the handoff delivery over the host's watcher table: the registered names, the watcher each call selects, the bootstrap wait, the title a delivery gives the loading session, and the values each tool and the delivery share with the shared functions the Claude Code tools answer through.
import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { applyHost } from '../dsh/src/host.js';
import { composeWatcher } from '../dsh/src/composition.js';
import { createHandoffDelivery, createTools } from '../dsh/src/tools.js';
import { createWatcherTable } from '../dsh/src/watcher-table.js';
import { initStore, getStore, closeStoreGlobal } from '../lib/store.js';
import { _resetRateLampManagerForTest, getLiveLedger } from '../lib/rate-lamp-manager.js';
import { scoreTailOf } from '../dsh/src/bucket-score.js';
import { bucketSummaryPayload, bucketSummaryText, loadedHandoffPayload, scoreCandidatesText, scoreRejection, statusDigest, statusWireWithLedger } from '../lib/wire.js';
import { RESOURCE_SCORES_KEY } from '../lib/session-watcher.js';
import { PROMPT_CACHE_IDLE_TTL_TABLE, SHORT_CACHE_TTL } from '../lib/constants.js';
import { HISTORY_NOTES_WORDS, buildLoadPage } from '../lib/history-notes.js';
import { HISTORY_GREP_WORDS } from '../lib/history-grep.js';
import { KEYWORDS_WORDS } from '../lib/handoff-keywords.js';
import { HISTORY_LOCATE_WORDS } from '../lib/history-locate.js';
import { HISTORY_RANGE_WORDS } from '../lib/history-range.js';
import { createTurnReadService } from '../lib/turn-read-service.js';
import { HISTORY_QUERY_MESSAGE, INVALID_RANGE_MESSAGE, NO_HANDOFF_MESSAGE, UNUSABLE_POSITIONS_MESSAGE, withLoadRecovery } from '../lib/turn-tool-recovery.js';
import { createDshTurnRecovery } from '../lib/harness/dsh/turn-recovery.js';
import { initParser, loadGrammar } from '../lib/symbol-outline.js';
import { HISTORY_QUERY_LITERALS } from '../lib/turn-history-budget.js';
import {
  reusedCallIdAcrossSteps, REUSED_CALL_ID_FILES, REUSED_CALL_ID_SYMBOL_FILES, sessionLog, compactCheckpoint, turnStart,
  turnEnd, stepStart, stepEnd, userMessage, assistantMessage, header, toolCall, toolResult,
} from './helpers/dsh-events.js';
import { createFakeContext, fakeSession, fakeSessionLogs, fakeSessionTitle } from './helpers/dsh-fake-context.js';
import { candidateRowsOfText, rowsOfText, tiersOfText } from './helpers/resource-list-text.js';
import { dshCallLog, filesUnder, readResultText, watchedTree, writeFilesUnder } from './helpers/attribution-fixtures.js';
import { symlinkedDirectory } from './helpers/symlink-alias.js';

const SKILLS_DIR = fileURLToPath(new URL('../skills/', import.meta.url));
const NODE_MODULES = fileURLToPath(new URL('../node_modules/', import.meta.url));

// The Claude Code set `test/index.mcp-wiring.test.js` holds, `rotate_session` and `load_handoff` removed.
const EXPECTED_TOOLS = [
  'apply_scores', 'get_bucket_summary', 'get_score_candidates', 'get_turn_skeleton', 'history_grep', 'history_locate', 'history_notes', 'lineage_headlines', 'prepare_handoff',
  'submit_turn_notes',
  'watcher_status',
];

// Each tool's smallest valid arguments.
const MINIMAL_ARGS = {
  watcher_status: {},
  get_bucket_summary: {},
  get_score_candidates: {},
  apply_scores: { scores: {} },
  prepare_handoff: { summary: 'summary' },
  get_turn_skeleton: {},
  submit_turn_notes: { snapshot_id: 'snapshot' },
  history_notes: {},
  history_grep: { q: ['literal'] },
  history_locate: { q: ['term'] },
  lineage_headlines: { k: '1' },
};

let dir;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sw-dsh-tools-'));
  _resetRateLampManagerForTest();
});

afterEach(() => {
  _resetRateLampManagerForTest();
  closeStoreGlobal();
  rmSync(dir, { recursive: true, force: true });
});

// The host over a fake context, every definition `ctx.tools.register` receives recorded by name; `snapshots` maps a session id to its snapshot's events, empty unless given, and `listSessions` backs the persisted listing.
// `deliver` is the commands' delivery over the host's table, store and title service, and `load(args, id, signal)` calls it for the session `id`.
function mountHost({ sessions = [], snapshots = {}, readSession, listSessions, sessionTitle, readSettings } = {}) {
  const read = readSession
    ?? (async sessionId => ({ session: {}, inheritedEventCount: 0, events: snapshots[sessionId] ?? [] }));
  const logs = Object.fromEntries(sessions.map(({ id, header }) => [id, { header: { id, ...header }, events: snapshots[id] ?? [] }]));
  const ctx = createFakeContext({ sessions, readSession: read, listSessions, sessionTitle, sessionReads: fakeSessionLogs(logs) });
  const registered = [];
  const register = ctx.tools.register;
  ctx.tools.register = (definition) => { registered.push(definition); register(definition); };
  const { table } = applyHost(ctx, {
    defineTool: definition => definition, storePath: join(dir, 'store.sqlite'), turnNotesRoot: join(dir, 'turn-notes'),
    skillsDir: SKILLS_DIR, readSettings, queryKit: { extractSessionEventText: () => '', HarnessError: class HarnessError extends Error { constructor(message, code) { super(message); this.code = code; } } },
  });
  const tool = name => registered.find(definition => definition.name === name);
  const deliver = createHandoffDelivery({ table, store: getStore(), sessionTitle: () => ctx.get('sessionTitle') });
  const load = (args, id, signal = new AbortController().signal) => deliver({ agent: { session: { id } }, signal, args });
  return { ctx, table, registered, tool, deliver, load };
}

// Each call that waits on the calling session's watcher: every tool by name, and the commands' delivery.
const waitingCalls = ({ tool, load }) => [
  ...EXPECTED_TOOLS.map(name => [name, id => run(tool(name), MINIMAL_ARGS[name], id)]),
  ['createHandoffDelivery', id => load({}, id)],
];

const settled = () => new Promise(resolve => setImmediate(resolve));

const execFor = (id, signal = new AbortController().signal) => ({ agent: { session: { id, surface: { nodes: [] } } }, signal });

const run = (definition, args, id, signal) => definition.execute(args, execFor(id, signal));

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

const handoffRows = () => getStore()._db.prepare('SELECT COUNT(*) AS n FROM handoff').get().n;

// A turn that reads two files, then ten turns of five steps each, each with its own user text and answers: a log long
// enough to give several user slot heads.
function notedLog() {
  return sessionLog([...reusedCallIdAcrossSteps(), ...Array.from({ length: 10 }, (_, index) => {
    const turn = index + 2;
    return [
      turnStart({ turn }), userMessage({ text: `turn${index}data` }),
      ...Array.from({ length: 5 }, (_step, step) => [
        stepStart({ turn, step: step + 1 }),
        assistantMessage({
          turn, step: step + 1, text: step === 0 ? `answer${index}` : `work${index}-${step}`,
          usage: { inputTokens: 3, outputTokens: 40, totalTokens: 9643, cacheWriteTokens: 9600 },
        }),
        stepEnd({ turn, step: step + 1 }),
      ]).flat(),
      turnEnd({ turn }),
    ];
  }).flat()]);
}

// The source session commits a long note for every turn through the turn-note tools and prepares a handoff; the token it answers.
async function prepareNotedHandoff(tool, sessionId, keywords) {
  const skeleton = await run(tool('get_turn_skeleton'), {}, sessionId);
  const notes = readFileSync(skeleton.notes_path, 'utf8')
    .replace(/^(## NOTE\[(\d+)\])$/gm, (_line, heading, slot) => `${heading}\nnote${slot} ${'n'.repeat(2000)}`);
  writeFileSync(skeleton.notes_path, notes);
  assert.deepEqual(await run(tool('submit_turn_notes'), { snapshot_id: skeleton.snapshot_id }, sessionId), { committed: true });
  const prepared = await run(tool('prepare_handoff'), { summary: 'summary', next_task: 'next', ...(keywords === undefined ? {} : { keywords }) }, sessionId);
  assert.equal(prepared.status, 'ready');
  return prepared.load_token;
}

test('the registered names are the Claude Code set minus rotate_session and load_handoff, and the event read', async () => {
  const { ctx, registered } = mountHost();
  assert.deepEqual(registered.map(definition => definition.name).sort(), [...EXPECTED_TOOLS, 'sw_event_read'].sort());
  ctx.dispose();
});

test('every tool selects the watcher of exec.agent.session.id', async (t) => {
  t.mock.method(console, 'error', () => {});
  const host = mountHost({
    sessions: ['s-a', 's-b'].map(id => fakeSession({ id })),
    readSession: sessionId => Promise.reject(new Error(`refused ${sessionId}`)),
  });
  const { ctx } = host;
  await settled();
  for (const [name, call] of waitingCalls(host)) {
    for (const sessionId of ['s-a', 's-b']) {
      await assert.rejects(call(sessionId), { message: `refused ${sessionId}` }, `${name} ${sessionId}`);
    }
  }
  assert.equal(handoffRows(), 0, 'no handoff was prepared or delivered');
  ctx.dispose();

  const live = mountHost({ sessions: ['s-c', 's-d'].map(id => fakeSession({ id })) });
  await settled();
  for (const sessionId of ['s-c', 's-d']) {
    assert.equal(await run(live.tool('get_bucket_summary'), {}, sessionId), bucketSummaryText(live.table.get(sessionId).watcher.getBucketData(), sessionId, { cwd: '/repo' }));
  }
  live.ctx.dispose();
});

// The reading `watcher_status` owes `sessionId`: the digest of the payload the RPC `status` endpoint builds, through the tool's JSON round trip.
const readingOf = (table, sessionId) => JSON.parse(JSON.stringify(
  statusDigest(statusWireWithLedger(table.get(sessionId).watcher.getStatus(), getLiveLedger(sessionId))),
));

// A persisted session's listing record, as `sessionQuery.listSessions` answers it.
const persisted = id => ({ header: header({ id }), live: false, persisted: true });

// A snapshot read that answers `snapshots` and counts its calls per id.
function countingReader(snapshots = {}) {
  const reads = {};
  const readSession = async (sessionId) => {
    reads[sessionId] = (reads[sessionId] ?? 0) + 1;
    return { session: {}, inheritedEventCount: 0, events: snapshots[sessionId] ?? [] };
  };
  return { reads, readSession };
}

test('watcher_status returns the reading and cache TTL of the RPC status payload', async () => {
  const { ctx, table, tool } = mountHost({
    sessions: [fakeSession({ id: 's-live' }), fakeSession({ id: 's-empty' })], snapshots: { 's-live': reusedCallIdAcrossSteps() },
  });
  await settled();
  const reply = await run(tool('watcher_status'), {}, 's-live');
  assert.equal(reply.reading.reliable, true, 'a metered session reads reliable, so the case cannot pass on an all-null digest');
  assert.deepEqual(reply, {
    running: true, sessionId: 's-live', reading: readingOf(table, 's-live'),
    cacheTtl: table.get('s-live').watcher.getStatus().cacheTtl, reuse: null,
  }, 'no file or skill is attributed, so the bucket is empty');

  const empty = await run(tool('watcher_status'), {}, 's-empty');
  assert.equal(empty.reading.reliable, false);
  assert.deepEqual(empty, { running: true, sessionId: 's-empty', reading: readingOf(table, 's-empty'), cacheTtl: 'unknown', reuse: null });
  ctx.dispose();
});

test('watcher_status prices reuse over all bucket rows even when applying scores changes the reading', async (t) => {
  const { table, tool, tiers } = await scoredTools();
  try {
    const id = 's-scored';
    const { watcher } = table.get(id);
    const getStatus = watcher.getStatus.bind(watcher);
    // At this stock, the excess rent over the fixture's roughly 50k floor exceeds the fresh-cycle quote at every share.
    t.mock.method(watcher, 'getStatus', () => ({ ...getStatus(), L: 115_000, g: 1_000, cRatio: 10 }));
    assert.equal((await tiers())[SCORED_SKILL], 'N');
    const summary = await run(tool('get_bucket_summary'), {}, id);
    const rows = rowsOfText(summary.split('\n').slice(2).join('\n'), '/repo');
    assert.equal(rows.length, 3, 'the bucket includes the two files and the unscored skill');
    const bucketTokens = rows.reduce((sum, { column }) => sum + Number(column), 0);
    const before = await run(tool('watcher_status'), {}, id);
    assert.deepEqual(before.reuse, { bucketTokens, continueAtShare: { '25%': false, '50%': false, '75%': false, '100%': false } });

    assert.deepEqual(await run(tool('apply_scores'), { scores: {}, others: 'N' }, id), { changed: true });
    const after = await run(tool('watcher_status'), {}, id);
    assert.ok(after.reading.B < before.reading.B);
    assert.notEqual(after.reading.u, before.reading.u);
    assert.deepEqual(after.reuse, before.reuse);
  } finally {
    table.disposeAll();
  }
});

test('watcher_status updates the reuse quote when the target session goes past its configured cache window', async (t) => {
  const id = 's-scored';
  const model = 'test-reuse-cache-ttl';
  const events = scoredEvents();
  const calls = events.filter(event => event.type === 'assistant/message');
  for (const call of calls) call.data.message.source.model = model;
  const lastCall = calls.at(-1);
  // Unattributed prompt growth makes rebuilding the bucket cheaper after expiry but not while warm.
  const growth = 16_000;
  const previousUsage = calls.at(-2).data.usage;
  previousUsage.cacheWriteTokens += growth;
  previousUsage.totalTokens += growth;
  lastCall.data.usage.cacheReadTokens += growth;
  lastCall.data.usage.totalTokens += growth;
  const ttlMs = 1_000;
  PROMPT_CACHE_IDLE_TTL_TABLE.unshift({ match: /^test-reuse-cache-ttl$/, ttlMs: { short: ttlMs } });
  t.after(() => PROMPT_CACHE_IDLE_TTL_TABLE.shift());
  let now = lastCall.time + ttlMs - 1;
  t.mock.method(Date, 'now', () => now);
  const { table, tool } = mountAttributedTable({
    snapshots: { [id]: events }, workingTree: watchedTree(filesUnder('/repo', SCORED_FILES)).workingTree,
    cacheTtlFor: () => SHORT_CACHE_TTL,
  });
  try {
    const read = () => run(tool('watcher_status'), { sessionId: id }, 's-caller');
    const before = await read();
    assert.equal(before.cacheTtl, 'not_expired');
    assert.equal(before.reuse.continueAtShare['100%'], true);
    now += 1;
    const after = await read();
    assert.equal(after.cacheTtl, 'expired');
    assert.equal(after.reuse.continueAtShare['100%'], false);
    assert.deepEqual(after.reading, before.reading);
  } finally {
    table.disposeAll();
  }
});

test('watcher_status writes a non-finite measure as null, as the Claude Code text does', async (t) => {
  const { ctx, table, tool } = mountHost({
    sessions: [fakeSession({ id: 's-live' })], snapshots: { 's-live': reusedCallIdAcrossSteps() },
  });
  await settled();
  const { watcher } = table.get('s-live');
  const status = watcher.getStatus();
  t.mock.method(watcher, 'getStatus', () => ({ ...status, rateLamp: { ...status.rateLamp, gEma: Number.NaN } }));
  const { reading } = await run(tool('watcher_status'), {}, 's-live');
  assert.equal(reading.reliable, true);
  assert.equal(reading.gEma, null);
  ctx.dispose();
});

test('watcher_status named at another live session replies that session\'s digest and waits on the caller\'s watcher never', async (t) => {
  t.mock.method(console, 'error', () => {});
  const held = deferred();
  const listed = [];
  const { ctx, table, tool } = mountHost({
    sessions: ['s-failing', 's-booting', 's-target'].map(id => fakeSession({ id })),
    listSessions: () => { listed.push(true); return []; },
    readSession: (sessionId) => {
      if (sessionId === 's-failing') return Promise.reject(new Error('read refused'));
      if (sessionId === 's-booting') return held.promise;
      return Promise.resolve({ session: {}, inheritedEventCount: 0, events: reusedCallIdAcrossSteps() });
    },
  });
  await settled();
  assert.equal(table.get('s-failing').state, 'failed');
  assert.equal(table.get('s-booting').state, 'bootstrapping');
  for (const caller of ['s-failing', 's-booting']) {
    const reply = await run(tool('watcher_status'), { sessionId: 's-target' }, caller);
    assert.equal(reply.sessionId, 's-target', caller);
    assert.equal(reply.reading.reliable, true, caller);
    assert.deepEqual(reply.reading, readingOf(table, 's-target'), caller);
  }
  assert.equal(table.get('s-booting').state, 'bootstrapping', 'the caller\'s entry was left unresolved');
  assert.equal(listed.length, 0, 'an entry the table holds is not listed');
  held.resolve({ session: {}, inheritedEventCount: 0, events: [] });
  await settled();
  ctx.dispose();
});

test('watcher_status named at a persisted session the table lacks reads it once, waits for live and replies its digest', async () => {
  const { reads, readSession } = countingReader({ 's-stored': reusedCallIdAcrossSteps() });
  const { ctx, table, tool } = mountHost({
    sessions: [fakeSession({ id: 's-caller' })], listSessions: () => [persisted('s-other'), persisted('s-stored')], readSession,
  });
  await settled();
  assert.deepEqual(table.get('s-stored'), { state: 'unobserved' });
  const replies = await Promise.all([
    run(tool('watcher_status'), { sessionId: 's-stored' }, 's-caller'),
    run(tool('watcher_status'), { sessionId: 's-stored' }, 's-caller'),
  ]);
  assert.equal(reads['s-stored'], 1, 'two concurrent calls build one watcher');
  assert.equal(reads['s-other'], undefined, 'only the named record is ensured');
  assert.equal(table.get('s-stored').state, 'live');
  for (const reply of replies) {
    assert.equal(reply.reading.reliable, true);
    assert.deepEqual(reply, {
      running: true, sessionId: 's-stored', reading: readingOf(table, 's-stored'),
      cacheTtl: table.get('s-stored').watcher.getStatus().cacheTtl, reuse: null,
    });
  }
  ctx.dispose();
});

test('watcher_status named at a session the listing lacks rejects with its id and creates no entry', async () => {
  const { reads, readSession } = countingReader();
  const { ctx, table, tool } = mountHost({
    sessions: [fakeSession({ id: 's-caller' })], listSessions: () => [persisted('s-other')], readSession,
  });
  await settled();
  await assert.rejects(run(tool('watcher_status'), { sessionId: 's-nowhere' }, 's-caller'),
    error => error instanceof Error && error.message.includes('s-nowhere') && /neither running nor persisted/.test(error.message));
  assert.equal(reads['s-nowhere'], undefined);
  assert.deepEqual(table.get('s-nowhere'), { state: 'unobserved' });
  ctx.dispose();
});

test('watcher_status named at a failed session rejects with its diagnostic', async (t) => {
  t.mock.method(console, 'error', () => {});
  const { ctx, tool } = mountHost({
    sessions: ['s-caller', 's-failed'].map(id => fakeSession({ id })),
    readSession: sessionId => (sessionId === 's-failed'
      ? Promise.reject(new Error('read refused'))
      : Promise.resolve({ session: {}, inheritedEventCount: 0, events: [] })),
  });
  await settled();
  await assert.rejects(run(tool('watcher_status'), { sessionId: 's-failed' }, 's-caller'),
    error => error instanceof Error && error.message === 'read refused');
  ctx.dispose();
});

// The summary `get_bucket_summary` owes a session: the text of its watcher's buckets, written from the working directory the tests give its sessions, and the payload that text is made from.
const summaryOf = (table, sessionId) => bucketSummaryText(table.get(sessionId).watcher.getBucketData(), sessionId, { cwd: join(dir, 'repo') });
const payloadOf = (table, sessionId) => bucketSummaryPayload(table.get(sessionId).watcher.getBucketData(), sessionId);

test('get_bucket_summary named at another live session replies that session\'s files and waits on the caller\'s watcher never', async (t) => {
  t.mock.method(console, 'error', () => {});
  const held = deferred();
  const cwd = join(dir, 'repo');
  writeFilesUnder(cwd, REUSED_CALL_ID_FILES);
  const { ctx, table, tool } = mountHost({
    sessions: ['s-failing', 's-booting', 's-target'].map(id => fakeSession({ id, cwd })),
    readSession: (sessionId) => {
      if (sessionId === 's-failing') return Promise.reject(new Error('read refused'));
      if (sessionId === 's-booting') return held.promise;
      return Promise.resolve({ session: {}, inheritedEventCount: 0, events: reusedCallIdAcrossSteps() });
    },
  });
  await settled();
  for (const caller of ['s-failing', 's-booting']) {
    const reply = await run(tool('get_bucket_summary'), { sessionId: 's-target' }, caller);
    assert.ok(payloadOf(table, 's-target').paths.length > 0, `${caller} reads the target's files`);
    assert.equal(reply, summaryOf(table, 's-target'), caller);
  }
  assert.equal(table.get('s-booting').state, 'bootstrapping', 'the caller\'s entry was left unresolved');
  held.resolve({ session: {}, inheritedEventCount: 0, events: [] });
  await settled();
  ctx.dispose();
});

test('get_bucket_summary without sessionId replies the caller\'s own files, not another live session\'s', async () => {
  const cwd = join(dir, 'repo');
  writeFilesUnder(cwd, REUSED_CALL_ID_FILES);
  const { ctx, table, tool } = mountHost({
    sessions: ['s-caller', 's-other'].map(id => fakeSession({ id, cwd })),
    snapshots: { 's-other': reusedCallIdAcrossSteps() },
  });
  await settled();
  const reply = await run(tool('get_bucket_summary'), {}, 's-caller');
  assert.equal(reply, summaryOf(table, 's-caller'));
  assert.deepEqual(payloadOf(table, 's-caller').paths, []);
  assert.ok(payloadOf(table, 's-other').paths.length > 0);
  assert.notEqual(reply, summaryOf(table, 's-other'));
  ctx.dispose();
});

test('get_bucket_summary writes the files of the session it names from that session\'s working directory, not the caller\'s', async () => {
  const cwd = join(dir, 'repo');
  writeFilesUnder(cwd, REUSED_CALL_ID_FILES);
  const { ctx, table, tool } = mountHost({
    sessions: [fakeSession({ id: 's-caller', cwd: join(dir, 'elsewhere') }), fakeSession({ id: 's-target', cwd })],
    snapshots: { 's-target': reusedCallIdAcrossSteps() },
  });
  await settled();
  const reply = await run(tool('get_bucket_summary'), { sessionId: 's-target' }, 's-caller');
  assert.ok(payloadOf(table, 's-target').paths.length > 0);
  assert.equal(reply, bucketSummaryText(table.get('s-target').watcher.getBucketData(), 's-target', { cwd }));
  assert.notEqual(reply, bucketSummaryText(table.get('s-target').watcher.getBucketData(), 's-target', { cwd: join(dir, 'elsewhere') }));
  ctx.dispose();
});

test('get_bucket_summary named at a persisted session the table lacks reconstructs it once and replies its files', async () => {
  const cwd = join(dir, 'repo');
  writeFilesUnder(cwd, REUSED_CALL_ID_FILES);
  const { reads, readSession } = countingReader({ 's-stored': reusedCallIdAcrossSteps() });
  const { ctx, table, tool } = mountHost({
    sessions: [fakeSession({ id: 's-caller', cwd })],
    listSessions: () => [{ header: header({ id: 's-stored', cwd }), live: false, persisted: true }], readSession,
  });
  await settled();
  assert.deepEqual(table.get('s-stored'), { state: 'unobserved' });
  const replies = await Promise.all([
    run(tool('get_bucket_summary'), { sessionId: 's-stored' }, 's-caller'),
    run(tool('get_bucket_summary'), { sessionId: 's-stored' }, 's-caller'),
  ]);
  assert.equal(reads['s-stored'], 1, 'two concurrent calls build one watcher');
  assert.equal(table.get('s-stored').state, 'live');
  for (const reply of replies) {
    assert.ok(payloadOf(table, 's-stored').paths.length > 0);
    assert.equal(reply, summaryOf(table, 's-stored'));
  }
  ctx.dispose();
});

test('get_bucket_summary named at a session the listing lacks rejects with its id and creates no entry', async () => {
  const { reads, readSession } = countingReader();
  const { ctx, table, tool } = mountHost({
    sessions: [fakeSession({ id: 's-caller' })], listSessions: () => [persisted('s-other')], readSession,
  });
  await settled();
  await assert.rejects(run(tool('get_bucket_summary'), { sessionId: 's-nowhere' }, 's-caller'),
    error => error instanceof Error && error.message.includes('s-nowhere') && /neither running nor persisted/.test(error.message));
  assert.equal(reads['s-nowhere'], undefined);
  assert.deepEqual(table.get('s-nowhere'), { state: 'unobserved' });
  ctx.dispose();
});

test('an abort while the listing is pending ends watcher_status with the abort and ensures nothing', async (t) => {
  const { reads, readSession } = countingReader();
  let listedSignal;
  const { ctx, table, tool } = mountHost({
    sessions: [fakeSession({ id: 's-caller' })], readSession,
    listSessions: signal => new Promise((_resolve, reject) => {
      listedSignal = signal;
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    }),
  });
  await settled();
  const ensure = t.mock.method(table, 'ensure');
  const controller = new AbortController();
  const reading = run(tool('watcher_status'), { sessionId: 's-stored' }, 's-caller', controller.signal);
  await settled();
  assert.equal(listedSignal, controller.signal, 'the listing is handed the call\'s signal');
  controller.abort();
  await assert.rejects(reading, { name: 'AbortError' });
  assert.equal(ensure.mock.callCount(), 0);
  assert.equal(reads['s-stored'], undefined);
  assert.deepEqual(table.get('s-stored'), { state: 'unobserved' });
  ctx.dispose();
});

test('a tool called during bootstrapping waits for the snapshot and the handoff delivery records the installed segment', async () => {
  const source = reusedCallIdAcrossSteps();
  const first = reusedCallIdAcrossSteps();
  const closing = sessionLog([
    ...first, compactCheckpoint({ startSeq: first[0].seq, endSeq: first.at(-1).seq }), ...reusedCallIdAcrossSteps(),
  ]);
  const snapshot = deferred();
  const { ctx, table, tool, load } = mountHost({
    sessions: [fakeSession({ id: 's-src' }), fakeSession({ id: 's-boot' })],
    readSession: sessionId => (sessionId === 's-boot'
      ? snapshot.promise
      : Promise.resolve({ session: {}, inheritedEventCount: 0, events: source })),
  });
  await settled();
  const prepared = await run(tool('prepare_handoff'), { summary: 'summary' }, 's-src');

  const loading = load({ load_token: prepared.load_token }, 's-boot');
  await settled();
  assert.equal(table.get('s-boot').state, 'bootstrapping');
  snapshot.resolve({ session: {}, inheritedEventCount: 0, events: closing });
  const loaded = await loading;

  assert.equal(loaded.found, true);
  const installed = table.get('s-boot').watcher.getStatus().segment;
  assert.equal(installed, 1, 'the snapshot closed a segment');
  const { consumer_segment: consumerSegment } = getStore()._db
    .prepare('SELECT consumer_segment FROM handoff_load WHERE session_id = ?').get('s-boot');
  assert.equal(consumerSegment, installed);
  ctx.dispose();
});

test('a tool call from a session the table lacks lists nothing', async () => {
  let listings = 0;
  const host = mountHost({
    listSessions: () => { listings += 1; return [{ header: header({ id: 's-absent' }), live: false, persisted: true }]; },
  });
  const { ctx, table } = host;
  for (const [name, call] of waitingCalls(host)) {
    await assert.rejects(call('s-absent'), error => error instanceof Error && error.message.includes('s-absent'), name);
  }
  assert.equal(listings, 0);
  assert.deepEqual(table.get('s-absent'), { state: 'unobserved' });
  ctx.dispose();
});

test('a tool on a failed watcher throws an Error whose message is the diagnostic\'s and touches no watcher', async (t) => {
  t.mock.method(console, 'error', () => {});
  const { ctx, table, tool, load } = mountHost({
    sessions: [fakeSession({ id: 's-failed' })], readSession: () => Promise.reject(new Error('read refused')),
  });
  await settled();
  assert.equal(table.get('s-failed').diagnostic.message, 'read refused');
  const isDiagnostic = error => error instanceof Error && error.message === 'read refused';
  for (const name of ['prepare_handoff', 'get_turn_skeleton']) {
    await assert.rejects(run(tool(name), MINIMAL_ARGS[name], 's-failed'), isDiagnostic, name);
  }
  await assert.rejects(load({}, 's-failed'), isDiagnostic, 'createHandoffDelivery');
  assert.equal(handoffRows(), 0);
  ctx.dispose();
});

test('an aborted signal ends the wait with an abort error', async () => {
  const snapshot = deferred();
  const { ctx, tool } = mountHost({ sessions: [fakeSession({ id: 's-waiting' })], readSession: () => snapshot.promise });
  const controller = new AbortController();
  const waiting = run(tool('watcher_status'), {}, 's-waiting', controller.signal);
  controller.abort();
  await assert.rejects(waiting, /aborted/);
  snapshot.resolve({ session: {}, inheritedEventCount: 0, events: [] });
  await settled();
  ctx.dispose();
});

test('an aborted signal ends the wait on another session\'s bootstrapping watcher with an abort error', async () => {
  const snapshot = deferred();
  const { ctx, tool } = mountHost({
    sessions: ['s-caller', 's-waiting'].map(id => fakeSession({ id })),
    readSession: sessionId => (sessionId === 's-waiting'
      ? snapshot.promise
      : Promise.resolve({ session: {}, inheritedEventCount: 0, events: [] })),
  });
  await settled();
  const controller = new AbortController();
  const waiting = run(tool('watcher_status'), { sessionId: 's-waiting' }, 's-caller', controller.signal);
  controller.abort();
  await assert.rejects(waiting, /aborted/);
  snapshot.resolve({ session: {}, inheritedEventCount: 0, events: [] });
  await settled();
  ctx.dispose();
});

test('the turn reads carry the DSH recovery sentences', async () => {
  const { ctx, tool, load } = mountHost({
    sessions: [fakeSession({ id: 's-src' }), fakeSession({ id: 's-dst' })],
    snapshots: { 's-src': notedLog(), 's-dst': reusedCallIdAcrossSteps() },
  });
  await settled();
  const token = await prepareNotedHandoff(tool, 's-src');
  assert.equal((await load({ load_token: token }, 's-dst')).found, true);

  const notes = await run(tool('history_notes'), {}, 's-dst');
  assert.match(notes, /^S1  s-src$/m, 'the member header names the session id its rows are read by');
  const searched = await run(tool('history_grep'), { q: ['answer3'] }, 's-dst');

  // The addresses the replies carry are read back as the sentences say: a hit's member header names the `session_id` and the row's number is the `seq`.
  const read = args => tool('sw_event_read').execute(args, { agent: { session: { id: 's-dst', header: { cwd: '/repo' } } }, signal: new AbortController().signal });
  const sourceId = /^S1  (.+)$/m.exec(searched)[1];
  const hit = { line: Number(/^S1:(\d+) A: answer3$/m.exec(searched)[1]) };
  const eventOf = async args => JSON.parse(/```json\n([\s\S]*?)\n```/.exec(await read(args))[1]);
  const event = await eventOf({ session_id: sourceId, seq: hit.line });
  assert.equal(event.seq, hit.line);
  assert.equal(event.data.message.content[0].text, 'answer3', 'the hit\'s own event holds the literal it matched');
  const located = await run(tool('history_locate'), { q: ['turn3data'] }, 's-dst');
  assert.equal((await eventOf({ session_id: /^S1  (.+)$/m.exec(located)[1], seq: Number(/^S1:(\d+) U: turn3data$/m.exec(located)[1]) })).data.content[0].text, 'turn3data', 'a located user row\'s number reads the turn\'s first user event');
  ctx.dispose();
});

// What each history read declares to the model: its parameters as the plan words them, and a text output, so what `execute` answers reaches the model as that text and not as JSON around it.
const HISTORY_TEXT_TOOLS = [
  { name: 'history_notes', description: HISTORY_NOTES_WORDS.tool, args: {}, parameters: { range: { type: 'string', description: HISTORY_RANGE_WORDS } } },
  {
    name: 'history_grep',
    description: HISTORY_GREP_WORDS.tool,
    args: { q: ['answer3'] },
    parameters: {
      q: { oneOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }], required: true, description: HISTORY_GREP_WORDS.q },
      range: { type: 'string', description: HISTORY_RANGE_WORDS },
    },
  },
  {
    name: 'history_locate',
    description: HISTORY_LOCATE_WORDS.tool,
    args: { q: ['turn3data'] },
    parameters: {
      q: { oneOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }], required: true, description: HISTORY_LOCATE_WORDS.q },
      range: { type: 'string', description: HISTORY_RANGE_WORDS },
    },
  },
];

for (const { name, description, args, parameters } of HISTORY_TEXT_TOOLS) {
  test(`${name} advertises a text output, so what its execute answers reaches the model as that text and not as JSON around it, and the parameters it takes`, async () => {
    const { ctx, tool, load } = mountHost({
      sessions: [fakeSession({ id: 's-src' }), fakeSession({ id: 's-dst' })],
      snapshots: { 's-src': notedLog(), 's-dst': reusedCallIdAcrossSteps() },
    });
    await settled();
    assert.deepEqual(tool(name).output.schema, { type: 'string' });
    assert.equal(tool(name).description, description);
    assert.deepEqual(tool(name).parameters, parameters);
    const token = await prepareNotedHandoff(tool, 's-src');
    assert.equal((await load({ load_token: token }, 's-dst')).found, true);
    const value = await run(tool(name), args, 's-dst');
    assert.equal(typeof value, 'string');
    assert.ok(value.includes('\n'), 'a text of several lines, which JSON would write as one line with \\n in it');
    assert.deepEqual(tool(name).output.render(args, value), [{ type: 'text', text: value }]);
    ctx.dispose();
  });
}

test('the load of a handoff that carries keywords prints their section before the notes, each literal of a topic the notes do not show with the range history_grep takes, and the payload has no field for the table', async () => {
  const { ctx, tool, load } = mountHost({
    sessions: [fakeSession({ id: 's-src' }), fakeSession({ id: 's-dst' })],
    snapshots: { 's-src': notedLog(), 's-dst': reusedCallIdAcrossSteps() },
  });
  await settled();
  const token = await prepareNotedHandoff(tool, 's-src', [{ topic: 'first  turn', literals: ['turn0data', 'answer0'] }]);
  const loaded = await load({ load_token: token }, 's-dst');
  const [, section] = loaded.history_notes.split('\n\n');
  const [header, topic, found, second] = section.split('\n');

  assert.ok(header.startsWith('Topics settled in earlier sessions. '));
  assert.equal(topic, 'first turn');
  const range = /^ {2}turn0data {2}(S1:\d+(?:-\d+)?)$/.exec(found)?.[1];
  assert.ok(range, found);
  assert.match(second, /^ {2}answer0 {2}S1:\d+(?:-\d+)?$/);
  assert.ok((await run(tool('history_grep'), { q: ['turn0data'], range }, 's-dst')).includes('turn0data'), 'the range is one history_grep takes and finds the literal in');
  assert.equal('keywords' in loaded, false);
  ctx.dispose();
});

test('the load of a handoff that carries keywords answers no field for the table when its page cannot be built either, the delivery standing', async (t) => {
  const { ctx, tool, load } = mountHost({
    sessions: [fakeSession({ id: 's-src' }), fakeSession({ id: 's-dst' })],
    snapshots: { 's-src': notedLog(), 's-dst': reusedCallIdAcrossSteps() },
  });
  await settled();
  const token = await prepareNotedHandoff(tool, 's-src', [{ topic: 'third turn', literals: ['turn3data'] }]);
  t.mock.method(getStore(), 'listTurnNotes', () => { throw new Error('turn notes unreadable'); });

  const loaded = await load({ load_token: token }, 's-dst');

  assert.equal(loaded.found, true);
  assert.equal(loaded.load_token, token);
  assert.equal(loaded.history_notes_error, 'history_notes_unavailable');
  assert.equal('keywords' in loaded, false);
  ctx.dispose();
});

test('the handoff delivery, get_bucket_summary and the turn reads answer the values the shared functions answer over the same store', async (t) => {
  // The host attributes by the lines a call shows, so the destination session's directory holds the files its log
  // reads, and they carry symbols. The source session's log keeps `export const` lines for the search below.
  await initParser({ wasmDir: join(NODE_MODULES, 'web-tree-sitter') });
  await loadGrammar('.js', { wasmDir: join(NODE_MODULES, 'tree-sitter-javascript') });
  const cwd = join(dir, 'repo');
  writeFilesUnder(cwd, REUSED_CALL_ID_SYMBOL_FILES);
  const { ctx, table } = mountHost({
    sessions: [fakeSession({ id: 's-src', cwd }), fakeSession({ id: 's-dst', cwd })],
    snapshots: { 's-src': notedLog(), 's-dst': reusedCallIdAcrossSteps({ files: REUSED_CALL_ID_SYMBOL_FILES }) },
  });
  await settled();
  const store = getStore();
  const tools = createTools({ defineTool: definition => definition, table, store });
  const tool = name => tools.find(definition => definition.name === name);
  const deliver = createHandoffDelivery({ table, store });
  const load = (args, id) => deliver({ agent: { session: { id } }, signal: new AbortController().signal, args });
  const dst = table.get('s-dst');

  // The grammar is loaded and the files are of its format, and neither the bucket read nor the summary carries symbols.
  const buckets = dst.watcher.getBucketData();
  assert.ok(buckets.paths.length > 0, 'the read files are held');
  assert.ok(buckets.paths.every(row => !('activeSymbols' in row)), 'no bucket row carries symbols');
  // What the tool answers is the text of the shared payload: the same files and skills, one line each.
  const places = { cwd };
  const summary = await run(tool('get_bucket_summary'), {}, 's-dst');
  assert.equal(summary, bucketSummaryText(buckets, 's-dst', places));
  const byKey = rows => [...rows].sort(([x], [y]) => x.localeCompare(y));
  assert.deepEqual(byKey(rowsOfText(summary.split('\n').slice(2).join('\n'), cwd).map(({ key, column }) => [key, Number(column)])),
    byKey([...buckets.paths.map(row => [row.path, Math.round(row.tokens)]), ...buckets.skills.map(row => [`skill:${row.name}`, Math.round(row.tokens)])]));
  // A scored session answers it too, with the paths it holds.
  const [scored] = buckets.paths;
  assert.deepEqual(dst.watcher.applyScores({ [scored.path]: 'N' }), { changed: true, rejected: [] });
  const afterScore = await run(tool('get_bucket_summary'), {}, 's-dst');
  assert.equal(afterScore, bucketSummaryText(dst.watcher.getBucketData(), 's-dst', places));
  assert.deepEqual(rowsOfText(afterScore.split('\n').slice(2).join('\n'), cwd).filter(({ key }) => !key.startsWith('skill:')).map(({ key }) => key).sort(), buckets.paths.map(row => row.path).sort());
  const prepared = await run(tool('prepare_handoff'), { summary: 'summary', next_task: 'next' }, 's-dst');
  assert.equal(prepared.status, 'ready', 'a handoff is prepared over a scored session, the path at N left out');
  dst.watcher.applyScores({ [scored.path]: 'A' });

  const token = await prepareNotedHandoff(tool, 's-src');
  const loaded = await load({ load_token: token }, 's-dst');
  const recovery = createDshTurnRecovery();
  const history = { dialogueSource: dst.dialogueSource, dialogueProjection: dst.dialogueProjection };
  const expectedLoad = withLoadRecovery(await loadedHandoffPayload(await dst.watcher.deliverHandoff({ loadToken: token }), {
    store, historyNotesBuilder: buildLoadPage, ...history, notice: recovery.notice,
  }));
  assert.deepEqual(await load({ load_token: token }, 's-dst'), expectedLoad);

  const unreadable = t.mock.method(store, 'listTurnNotes', () => { throw new Error('turn notes unreadable'); });
  const failedPage = await load({ load_token: token }, 's-dst');
  assert.equal(failedPage.history_notes_error, 'history_notes_unavailable');
  assert.deepEqual(failedPage, withLoadRecovery(await loadedHandoffPayload(await dst.watcher.deliverHandoff({ loadToken: token }), {
    store, historyNotesBuilder: buildLoadPage, ...history, notice: recovery.notice,
  })));
  unreadable.mock.restore();

  const service = createTurnReadService({ store: () => store, sessionId: () => 's-dst', ...history, recovery });
  const firstRead = await run(tool('history_notes'), {}, 's-dst');
  assert.equal(firstRead, await service.historyNotes({}));
  const older = /^older: (.+)$/m.exec(firstRead)?.[1];
  assert.ok(older, 'the notes overflow one read');
  const secondRead = await run(tool('history_notes'), { range: older }, 's-dst');
  assert.equal(secondRead, await service.historyNotes({ range: older }));
  assert.notEqual(secondRead, firstRead);

  assert.ok((await service.historyGrep({ q: ['export const a'] })).includes('export const a'), 'only a file read holds the literal');
  assert.equal(await run(tool('history_grep'), { q: ['export const a'] }, 's-dst'),
    await service.historyGrep({ q: ['export const a'] }));

  const headlines = await run(tool('lineage_headlines'), { k: '1' }, 's-dst');
  assert.deepEqual(headlines.lineage.map(({ label }) => label), ['S1']);
  assert.deepEqual(headlines, await service.lineageHeadlines({ k: '1' }));
  await assert.rejects(run(tool('lineage_headlines'), { k: '2' }, 's-dst'), { message: UNUSABLE_POSITIONS_MESSAGE });

  const located = await run(tool('history_locate'), { q: ['turn3data'] }, 's-dst');
  assert.equal(located, await service.historyLocate({ q: ['turn3data'] }));
  const scope = /^(S1:\d+-\d+)$/m.exec(located)[1];
  assert.equal(await run(tool('history_locate'), { q: ['turn3data'], range: scope }, 's-dst'), await service.historyLocate({ q: ['turn3data'], range: scope }));
  const searched = await run(tool('history_grep'), { q: ['answer3'], range: scope }, 's-dst');
  assert.equal(searched, await service.historyGrep({ q: ['answer3'], range: scope }));
  ctx.dispose();
});

// The files `reusedCallIdAcrossSteps` and `notedLog` read, as the working tree of their sessions' directory.
const READ_FILES = filesUnder('/repo', REUSED_CALL_ID_FILES);

// The tools over a watcher table composed over `workingTree`. A `compose` of the production composition is all
// `applyHost` adds, and it hands the composition no tree: the process's own reads the real files.
function mountAttributedTable({ snapshots, workingTree, publish, cacheTtlFor, cwd = '/repo' }) {
  initStore(join(dir, 'store.sqlite'));
  const readSession = async sessionId => ({ session: {}, inheritedEventCount: 0, events: snapshots[sessionId] ?? [] });
  const table = createWatcherTable({
    readSession, cacheTtlFor,
    compose: ({ sessionId, cwd, cacheTtl }) => composeWatcher({
      sessionId, cwd, cacheTtl, store: getStore(), turnNotesRoot: join(dir, 'turn-notes'), readSession,
      workingTree,
    }),
  });
  for (const id of Object.keys(snapshots)) table.ensure({ id, header: { cwd } });
  const tools = createTools({ defineTool: definition => definition, table, store: getStore(), publish });
  const deliver = createHandoffDelivery({ table, store: getStore() });
  return {
    table, tool: name => tools.find(definition => definition.name === name),
    load: (args, id) => deliver({ agent: { session: { id } }, signal: new AbortController().signal, args }),
  };
}

test('the turn reads and the handoff delivery over a table composed over a working tree ask it nothing', async () => {
  const snapshots = { 's-src': notedLog(), 's-dst': reusedCallIdAcrossSteps() };
  const tree = watchedTree(READ_FILES);
  const { table, tool, load } = mountAttributedTable({ snapshots, workingTree: tree.workingTree });
  try {
    await settled();
    const token = await prepareNotedHandoff(tool, 's-src');
    assert.ok(tree.calls.stat > 0, 'folding a snapshot and taking its keys at capture ask the tree, where no record is kept');

    const before = { ...tree.calls };
    assert.equal((await load({ load_token: token }, 's-dst')).found, true);
    assert.ok((await run(tool('history_notes'), {}, 's-dst')).length > 0);
    assert.ok((await run(tool('history_grep'), { q: ['answer3'] }, 's-dst')).includes('answer3'));
    assert.ok((await run(tool('history_locate'), { q: ['turn3data'] }, 's-dst')).includes('turn3data'));
    assert.equal((await run(tool('lineage_headlines'), { k: '1' }, 's-dst')).lineage.length, 1);
    assert.deepEqual(tree.calls, before);
  } finally {
    table.disposeAll();
  }
});

// A live session that holds two files and a skill, each from a call of its own, over the files' tree.
const SCORED_FILES = { 'src/a.js': ['export const a = 1;', 'export const a2 = 2;'], 'src/b.js': ['export const b = 2;', 'export default b;'] };
const SCORED_A = '/repo/src/a.js';
const SCORED_B = '/repo/src/b.js';
const SCORED_SKILL = 'skill:tdd';
function scoredEvents() {
  const skillText = ['<skill_content name="tdd">', '<skill_instructions>', '# Test-Driven Development', 'Red, then green.', '</skill_instructions>', '</skill_content>'].join('\n');
  return dshCallLog([
    { name: 'read', args: { file_path: 'src/a.js' }, text: readResultText(SCORED_A, SCORED_FILES['src/a.js']) },
    { name: 'read', args: { file_path: 'src/b.js' }, text: readResultText(SCORED_B, SCORED_FILES['src/b.js']) },
    { name: 'skill', args: { name: 'tdd' }, text: skillText },
  ]).events;
}

// The scoring tools over that session, each `publish` the table's tools make recorded.
async function scoredTools() {
  const published = [];
  const mounted = mountAttributedTable({
    snapshots: { 's-scored': scoredEvents() }, workingTree: watchedTree(filesUnder('/repo', SCORED_FILES)).workingTree,
    publish: sessionId => published.push(sessionId),
  });
  await settled();
  const tiers = async () => tiersOfText(await run(mounted.tool('get_score_candidates'), {}, 's-scored'));
  return { ...mounted, published, tiers, status: () => mounted.table.get('s-scored').watcher.getStatus() };
}

test('scoring tools follow the current setting without needing a watcher when calibration is on', async () => {
  const id = 's-booting';
  const snapshot = deferred();
  let bucketScoreCalibration = false;
  const { ctx, tool } = mountHost({
    sessions: [fakeSession({ id })], readSession: () => snapshot.promise, readSettings: () => ({ bucketScoreCalibration }),
  });
  const scores = sessionId => ['get_score_candidates', 'apply_scores'].map(name => run(tool(name), MINIMAL_ARGS[name], sessionId));
  const refused = calls => Promise.all(calls.map(call => assert.rejects(call, /automatic resource scoring is enabled.*skip/i)));
  try {
    const duringBootstrap = refused(scores(id));
    bucketScoreCalibration = true;
    snapshot.resolve({ session: {}, inheritedEventCount: 0, events: [] });
    await duringBootstrap;
    await refused(scores('s-unobserved'));

    bucketScoreCalibration = false;
    assert.deepEqual(await Promise.all(scores(id)), ['none', { changed: false }]);
  } finally {
    ctx.dispose();
  }
});

test('get_score_candidates answers the one text the checkpoint embeds over the keys the session holds, a file written from the session\'s working directory', async () => {
  const { table, tool, tiers } = await scoredTools();
  try {
    const reply = await run(tool('get_score_candidates'), {}, 's-scored');
    const held = table.get('s-scored').watcher.scoreCandidates();
    assert.equal(reply, scoreCandidatesText(held, { cwd: '/repo' }));
    assert.ok(scoreTailOf(held, '/repo').includes(reply), 'the checkpoint of the same working directory carries it whole');
    assert.deepEqual(await tiers(), { [SCORED_A]: 'A', [SCORED_B]: 'A', [SCORED_SKILL]: 'N' });
    assert.equal(reply.includes('/repo/'), false, 'a file under the working directory is written from it');
  } finally {
    table.disposeAll();
  }
});

test('apply_scores keys a file as get_score_candidates lists it or by its whole path, and names a refused key as it was submitted', async () => {
  const { table, tool, published, tiers } = await scoredTools();
  try {
    assert.deepEqual(await run(tool('apply_scores'), { scores: { 'src/a.js': 'N', './src/b.js': 'R', [SCORED_SKILL]: 'A' } }, 's-scored'), { changed: true });
    assert.deepEqual(await tiers(), { [SCORED_A]: 'N', [SCORED_B]: 'R', [SCORED_SKILL]: 'A' });
    assert.deepEqual(published, ['s-scored']);

    assert.deepEqual(await run(tool('apply_scores'), { scores: { 'src/a.js': 'R' }, others: 'N' }, 's-scored'), { changed: true });
    assert.deepEqual(await tiers(), { [SCORED_A]: 'R', [SCORED_B]: 'N', [SCORED_SKILL]: 'N' }, 'a key written from the working directory is the candidate scores names, so others leaves it be');
    assert.deepEqual(await run(tool('apply_scores'), { scores: { [SCORED_B]: 'A' } }, 's-scored'), { changed: true }, 'a whole path is a key as it was');

    const before = await tiers();
    for (const [scores, rejected] of [
      [{ 'src/a.js': 'include' }, [{ code: 'invalid_tier', key: 'src/a.js', value: 'include' }]],
      [{ 'src/nope.js': 'N', 'src/b.js': 'A' }, [{ code: 'unknown_resource', key: 'src/nope.js', value: 'N' }]],
      [{ 'src/a.js': 'N', [SCORED_A]: 'A' }, [{ code: 'unknown_resource', key: 'src/a.js', value: 'N' }]],
      [{ '~/src/a.js': 'N' }, [{ code: 'unknown_resource', key: '~/src/a.js', value: 'N' }]],
    ]) {
      assert.deepEqual(await run(tool('apply_scores'), { scores }, 's-scored'), scoreRejection(rejected), JSON.stringify(scores));
      assert.deepEqual(await tiers(), before, 'a refused batch applies none of it');
    }
  } finally {
    table.disposeAll();
  }
});

test('apply_scores resolves a path through a symlink to the file the session holds, and a key that is also the file as listed refuses the batch whole', async () => {
  const { link, real, remove } = symlinkedDirectory({ 'src/a.js': 'a\n', 'src/b.js': 'b\n' });
  // The session holds the files as its calls spelled them, behind the symlink, while a read result shows their real paths.
  const events = dshCallLog(Object.entries(SCORED_FILES).map(([file, lines]) => (
    { name: 'read', args: { file_path: `${link}/${file}` }, text: readResultText(`${real}/${file}`, lines) }
  ))).events;
  const { table, tool } = mountAttributedTable({ snapshots: { 's-link': events }, workingTree: watchedTree(filesUnder(link, SCORED_FILES)).workingTree, cwd: link });
  const tiers = async () => tiersOfText(await run(tool('get_score_candidates'), {}, 's-link'), link);
  try {
    await settled();
    assert.deepEqual(await tiers(), { [`${link}/src/a.js`]: 'A', [`${link}/src/b.js`]: 'A' }, 'precondition: the files are held under the spelling of their calls');

    assert.deepEqual(await run(tool('apply_scores'), { scores: { [`${real}/src/a.js`]: 'R' }, others: 'N' }, 's-link'), { changed: true });
    assert.deepEqual(await tiers(), { [`${link}/src/a.js`]: 'R', [`${link}/src/b.js`]: 'N' }, 'the real path is the candidate scores names, so others leaves it be');

    const before = await tiers();
    const refused = await run(tool('apply_scores'), { scores: { [`${real}/src/a.js`]: 'N', 'src/a.js': 'A' } }, 's-link');
    assert.deepEqual(refused, scoreRejection([
      { code: 'unknown_resource', key: `${real}/src/a.js`, value: 'N' }, { code: 'unknown_resource', key: 'src/a.js', value: 'A' },
    ]), 'two keys for one file are named as submitted');
    assert.deepEqual(await tiers(), before, 'a refused batch applies none of it');
  } finally {
    table.disposeAll();
    remove();
  }
});

test('apply_scores answers { changed } alone and publishes the caller\'s session when a tier changed, and only then', async () => {
  const { table, tool, published, tiers, status } = await scoredTools();
  try {
    const base = status().bDefault;
    assert.deepEqual(await run(tool('apply_scores'), { scores: { [SCORED_A]: 'N' } }, 's-scored'), { changed: true });
    assert.deepEqual(await tiers(), { [SCORED_A]: 'N', [SCORED_B]: 'A', [SCORED_SKILL]: 'N' });
    assert.ok(status().bDefault < base, 'the scored resource leaves the baseline');
    assert.deepEqual(published, ['s-scored']);

    assert.deepEqual(await run(tool('apply_scores'), { scores: { [SCORED_A]: 'N' } }, 's-scored'), { changed: false });
    assert.deepEqual(await run(tool('apply_scores'), { scores: {} }, 's-scored'), { changed: false });
    assert.deepEqual(await run(tool('apply_scores'), { scores: { [SCORED_SKILL]: 'N' } }, 's-scored'), { changed: false }, 'an N of an unscored skill is its default');
    assert.deepEqual(published, ['s-scored'], 'a batch that changes no tier publishes nothing');

    assert.deepEqual(await run(tool('apply_scores'), { scores: { [SCORED_A]: 'A', [SCORED_SKILL]: 'A' } }, 's-scored'), { changed: true });
    assert.deepEqual(published, ['s-scored', 's-scored']);
    assert.deepEqual(await tiers(), { [SCORED_A]: 'A', [SCORED_B]: 'A', [SCORED_SKILL]: 'A' });
    assert.ok(status().bDefault > base, 'the skill scored at A adds its resident total');
  } finally {
    table.disposeAll();
  }
});

test('apply_scores answers a refused batch with the shared rejection body, applies none of it and publishes nothing', async () => {
  const { table, tool, published, tiers, status } = await scoredTools();
  try {
    const before = { tiers: await tiers(), status: status(), history: table.get('s-scored').watcher.getHistory() };
    // JSON text makes `__proto__` a key of its own, the way the registry hands a call's arguments over.
    const batches = [
      [{ [SCORED_B]: 'N', '/repo/nope.js': 'A' }, [{ code: 'unknown_resource', key: '/repo/nope.js', value: 'A' }]],
      [{ [SCORED_B]: 'N', [`${SCORED_A}#render`]: 'S' }, [{ code: 'unknown_resource', key: `${SCORED_A}#render`, value: 'S' }]],
      [{ [SCORED_B]: 'N', [`${SCORED_A}:2-4`]: 'R' }, [{ code: 'unknown_resource', key: `${SCORED_A}:2-4`, value: 'R' }]],
      [{ [SCORED_B]: 'N', [SCORED_A]: 'include' }, [{ code: 'invalid_tier', key: SCORED_A, value: 'include' }]],
      [{ [SCORED_B]: 'N', [SCORED_SKILL]: 'include' }, [{ code: 'invalid_tier', key: SCORED_SKILL, value: 'include' }]],
      // A skill at R is a valid entry: it is no part of the refusal beside the entry that fails.
      [{ [SCORED_B]: 'N', [SCORED_SKILL]: 'R', '/repo/nope.js': 'A' }, [{ code: 'unknown_resource', key: '/repo/nope.js', value: 'A' }]],
      [JSON.parse(`{"__proto__":"N","${SCORED_B}":"N"}`), [{ code: 'unknown_resource', key: '__proto__', value: 'N' }]],
    ];
    assert.ok(Object.hasOwn(batches.at(-1)[0], '__proto__'), 'precondition: the batch carries the key as its own');
    for (const [scores, rejected] of batches) {
      const reply = await run(tool('apply_scores'), { scores }, 's-scored');
      assert.deepEqual(reply, scoreRejection(rejected));
      assert.equal('changed' in reply, false);
      assert.deepEqual(await tiers(), before.tiers);
    }
    assert.deepEqual(published, []);
    assert.deepEqual(status(), before.status);
    assert.deepEqual(table.get('s-scored').watcher.getHistory(), before.history);
  } finally {
    table.disposeAll();
  }
});

test('apply_scores whose scores the Store cannot keep fails the call and leaves the tiers', async () => {
  const cwd = join(dir, 'repo');
  writeFilesUnder(cwd, SCORED_FILES);
  const file = join(cwd, 'src/a.js');
  const events = dshCallLog([{ name: 'read', args: { file_path: file }, text: readResultText(file, SCORED_FILES['src/a.js']) }]).events;
  const { ctx, tool } = mountHost({ sessions: [fakeSession({ id: 's-scored', cwd })], snapshots: { 's-scored': events } });
  await settled();
  const tiers = async () => tiersOfText(await run(tool('get_score_candidates'), {}, 's-scored'), cwd);
  assert.deepEqual(await tiers(), { [file]: 'A' });
  const store = getStore();
  const save = store.save.bind(store);
  store.save = (id, key, ...rest) => {
    if (key === RESOURCE_SCORES_KEY) throw new Error('disk I/O error');
    return save(id, key, ...rest);
  };

  await assert.rejects(run(tool('apply_scores'), { scores: { [file]: 'N' } }, 's-scored'), /disk I\/O error/);

  assert.deepEqual(await tiers(), { [file]: 'A' });
  delete store.save;
  assert.deepEqual(await run(tool('apply_scores'), { scores: { [file]: 'N' } }, 's-scored'), { changed: true });
  ctx.dispose();
});

test('apply_scores with others sets every candidate scores leaves out, as one batch the Engine judges whole', async () => {
  const { table, tool, published, tiers, status } = await scoredTools();
  try {
    assert.deepEqual(await run(tool('apply_scores'), { scores: { [SCORED_A]: 'R' }, others: 'N' }, 's-scored'), { changed: true });
    assert.deepEqual(await tiers(), { [SCORED_A]: 'R', [SCORED_B]: 'N', [SCORED_SKILL]: 'N' });
    assert.deepEqual(await run(tool('apply_scores'), { scores: { [SCORED_A]: 'R' }, others: 'A' }, 's-scored'), { changed: true });
    assert.deepEqual(await tiers(), { [SCORED_A]: 'R', [SCORED_B]: 'A', [SCORED_SKILL]: 'A' });
    assert.deepEqual(await run(tool('apply_scores'), { scores: { [SCORED_A]: 'R' }, others: 'A' }, 's-scored'), { changed: false });
    assert.deepEqual(published, ['s-scored', 's-scored'], 'a batch that changes no tier publishes nothing');

    assert.deepEqual(await run(tool('apply_scores'), { scores: { [SCORED_B]: 'N' } }, 's-scored'), { changed: true });
    assert.deepEqual(await tiers(), { [SCORED_A]: 'R', [SCORED_B]: 'N', [SCORED_SKILL]: 'A' }, 'without others the keys scores leaves out keep their tier');
    assert.deepEqual(await run(tool('apply_scores'), { scores: { [SCORED_A]: 'N', [SCORED_B]: 'N' }, others: 'A' }, 's-scored'), { changed: true });
    assert.deepEqual(await tiers(), { [SCORED_A]: 'N', [SCORED_B]: 'N', [SCORED_SKILL]: 'A' }, 'an N in scores stays N beside others');
    assert.deepEqual(await run(tool('apply_scores'), { scores: { [SCORED_A]: 'A' }, others: 'S' }, 's-scored'), { changed: true });
    assert.deepEqual(await tiers(), { [SCORED_A]: 'A', [SCORED_B]: 'S', [SCORED_SKILL]: 'N' }, 'others S takes a file from N to S and resets the A skill to its default');
    assert.deepEqual(await run(tool('apply_scores'), { scores: { [SCORED_SKILL]: 'A' } }, 's-scored'), { changed: true });
    assert.deepEqual(await run(tool('apply_scores'), { scores: { [SCORED_A]: 'N' }, others: 'R' }, 's-scored'), { changed: true });
    assert.deepEqual(await tiers(), { [SCORED_A]: 'N', [SCORED_B]: 'R', [SCORED_SKILL]: 'N' }, 'others R likewise');
    assert.deepEqual(await run(tool('apply_scores'), { scores: { [SCORED_SKILL]: 'A' } }, 's-scored'), { changed: true });
    assert.deepEqual(await run(tool('apply_scores'), { scores: { [SCORED_A]: 'N' }, others: 'B' }, 's-scored'), { changed: true });
    assert.deepEqual(await tiers(), { [SCORED_A]: 'N', [SCORED_B]: 'B', [SCORED_SKILL]: 'N' }, 'others B likewise');
    assert.deepEqual(await run(tool('apply_scores'), { scores: { [SCORED_SKILL]: 'A', [SCORED_B]: 'N' } }, 's-scored'), { changed: true });

    const before = { tiers: await tiers(), status: status(), history: table.get('s-scored').watcher.getHistory(), published: [...published] };
    for (const scores of [{ [SCORED_A]: 'A', '/repo/nope.js': 'A' }, { [SCORED_A]: 'include' }, { [SCORED_SKILL]: 'include' }, JSON.parse(`{"__proto__":"N","${SCORED_A}":"A"}`)]) {
      for (const others of ['N', 'R', 'S', 'B', 'A']) {
        const reply = await run(tool('apply_scores'), { scores, others }, 's-scored');
        assert.equal(reply.error, 'invalid_scores', JSON.stringify(scores));
        assert.equal('changed' in reply, false);
      }
    }
    assert.deepEqual(await tiers(), before.tiers);
    assert.deepEqual(status(), before.status);
    assert.deepEqual(table.get('s-scored').watcher.getHistory(), before.history);
    assert.deepEqual(published, before.published);
  } finally {
    table.disposeAll();
  }
});

test('the scoring tools answer no reading: apply_scores a verdict alone and get_score_candidates the list', async () => {
  const { table, tool } = await scoredTools();
  try {
    const valid = await run(tool('apply_scores'), { scores: { [SCORED_A]: 'N' } }, 's-scored');
    assert.deepEqual(Object.keys(valid), ['changed']);
    const candidates = await run(tool('get_score_candidates'), {}, 's-scored');
    assert.equal(typeof candidates, 'string');
    for (const row of candidateRowsOfText(candidates)) assert.deepEqual(Object.keys(row).sort(), ['column', 'key']);
  } finally {
    table.disposeAll();
  }
});

test('a tool\'s value is the JSON its Claude Code text encodes', async (t) => {
  const { ctx, table, tool } = mountHost({ sessions: [fakeSession({ id: 's-live' })] });
  await settled();
  const raw = { status: 'ready', load_token: 'token', dropped: undefined, ratio: Number.NaN };
  t.mock.method(table.get('s-live').watcher, 'prepareHandoff', () => raw);
  const value = await run(tool('prepare_handoff'), MINIMAL_ARGS.prepare_handoff, 's-live');
  assert.deepStrictEqual(value, JSON.parse(JSON.stringify(raw)));
  assert.equal(Object.hasOwn(value, 'dropped'), false);
  assert.equal(value.ratio, null);
  ctx.dispose();
});

test('prepare_handoff maps its snake-case input, keeps what the tiers set and returns an error result as data', async () => {
  const { table, tool } = mountAttributedTable({
    snapshots: { 's-src': scoredEvents() }, workingTree: watchedTree(filesUnder('/repo', SCORED_FILES)).workingTree,
  });
  const ctx = { dispose: () => table.disposeAll() };
  await settled();
  const { watcher } = table.get('s-src');
  const paths = watcher.scoreCandidates().filter(({ kind }) => kind === 'file').map(({ key }) => key);
  assert.ok(paths.length > 0, 'precondition: the session holds files');
  const missing = await run(tool('prepare_handoff'), {}, 's-src');
  assert.equal(missing.status, 'error');
  assert.equal(missing.error, 'summary_required');
  for (const old of [{ paths_to_keep: [] }, { skills_to_keep: [] }, { observed_segment: 0 }]) {
    const refused = await run(tool('prepare_handoff'), { summary: 'summary', ...old }, 's-src');
    assert.deepEqual([refused.status, refused.error, refused.parameters], ['error', 'unknown_parameters', Object.keys(old)]);
  }
  assert.equal(getStore()._db.prepare('SELECT COUNT(*) c FROM handoff').get().c, 0, 'a refused call writes nothing');

  const prepared = await run(tool('prepare_handoff'), { summary: 'the summary', next_task: 'the next task' }, 's-src');
  assert.equal(prepared.status, 'ready');
  const rowOf = token => getStore()._db.prepare('SELECT summary, next_task, paths_to_keep FROM handoff WHERE load_token = ?')
    .get(token);
  const row = rowOf(prepared.load_token);
  assert.equal(row.summary, 'the summary');
  assert.equal(row.next_task, 'the next task');
  const keptPaths = token => JSON.parse(rowOf(token).paths_to_keep).map(entry => entry.path);

  watcher.applyScores(Object.fromEntries(paths.map(path => [path, 'N'])));
  const revised = await run(tool('prepare_handoff'), { summary: 'the revised summary', load_token: prepared.load_token }, 's-src');
  assert.equal(revised.load_token, prepared.load_token, 'an undelivered token is revised in place');
  assert.equal(rowOf(prepared.load_token).summary, 'the revised summary');
  assert.deepEqual(keptPaths(prepared.load_token), [], 'the files scored out of the handoff left it with the revision');

  const before = rowOf(prepared.load_token);
  const patched = await run(tool('prepare_handoff'), { load_token: prepared.load_token, next_task: 'the patched next task' }, 's-src');
  assert.equal(patched.status, 'ready');
  assert.deepEqual(patched.patched, ['next_task', 'paths_to_keep', 'skills_to_keep']);
  const after = rowOf(prepared.load_token);
  assert.equal(after.next_task, 'the patched next task');
  assert.equal(after.summary, before.summary);
  ctx.dispose();
});

test('prepare_handoff registers keywords under an open schema and hands them to the watcher as the call has them, the watcher\'s answer awaited', async (t) => {
  const { ctx, table, tool } = mountHost({ sessions: [fakeSession({ id: 's-live' })] });
  await settled();
  const { keywords } = tool('prepare_handoff').parameters;
  assert.equal(keywords.description, KEYWORDS_WORDS.keywords, 'the one text both hosts register');
  assert.equal(keywords.type, 'json', 'any value reaches the watcher, the refusal of a bad one being its answer and not the registry\'s');
  assert.equal(keywords.required, undefined);
  const seen = [];
  t.mock.method(table.get('s-live').watcher, 'prepareHandoff', async (args) => {
    seen.push(args);
    await new Promise(resolve => setImmediate(resolve));
    return { status: 'ready', keywords: { added: 0 } };
  });
  for (const sent of [[{ topic: 'a', literals: ['x'] }, 'an item of no shape'], 'not an array', [], null]) {
    assert.deepEqual(await run(tool('prepare_handoff'), { summary: 'summary', keywords: sent }, 's-live'), { status: 'ready', keywords: { added: 0 } });
    assert.deepEqual(seen.at(-1).keywords, sent);
  }
  const bare = await run(tool('prepare_handoff'), { summary: 'summary' }, 's-live');
  assert.equal(bare.status, 'ready');
  assert.equal(seen.at(-1).keywords, undefined);
  ctx.dispose();
});

// A session that reads a.js by its first two lines and loads a skill, then fetches the turn skeleton, then reads a.js whole, a format document and b.js: the pause begins at the skeleton call, `failed` makes that call fail, which begins none.
const BOUND_FILES = { 'src/a.js': ['a one', 'a two', 'a three', 'a four'], 'src/b.js': ['b one', 'b two'], 'docs/format.md': ['format one', 'format two'] };
const BOUND_A = '/repo/src/a.js';
const BOUND_B = '/repo/src/b.js';
const BOUND_FORMAT = '/repo/docs/format.md';
const BOUND_USAGE = step => ({ inputTokens: 2, outputTokens: 40, cacheReadTokens: 50_000 + step * 2_000, cacheWriteTokens: 2_000, totalTokens: 54_042 + step * 2_000 });
function boundLog({ failed = false } = {}) {
  const read = (name, file, lines, window) => ({
    name, args: { file_path: file }, text: readResultText(`/repo/${file}`, lines, window),
  });
  const skillText = ['<skill_content name="tdd">', '<skill_instructions>', '# Test-Driven Development', 'Red, then green.', '</skill_instructions>', '</skill_content>'].join('\n');
  const calls = [
    read('read', 'src/a.js', BOUND_FILES['src/a.js'], { to: 2 }),
    { name: 'skill', args: { name: 'tdd' }, text: skillText },
    { name: 'get_turn_skeleton', args: {}, text: failed ? 'no skeleton' : '{}', isError: failed, logged: true },
    read('read', 'docs/format.md', BOUND_FILES['docs/format.md']),
    read('read', 'src/a.js', BOUND_FILES['src/a.js']),
    read('read', 'src/b.js', BOUND_FILES['src/b.js']),
  ];
  const events = [turnStart(), userMessage({ text: 'Hand the work off.' })];
  calls.forEach(({ name, args, text, isError = false, logged = false }, index) => {
    const step = index + 1;
    const callId = `call_${step}`;
    const call = logged ? toolCall({ callId, name, step, arguments: JSON.stringify(args) }) : null;
    events.push(
      stepStart({ step }),
      assistantMessage({ step, toolCalls: [{ id: callId, name, arguments: JSON.stringify(args) }], usage: BOUND_USAGE(step) }),
      ...(call === null ? [] : [call]),
      { ...toolResult({ step, callId, text, isError }), ...(call === null ? {} : { sourceEventSeqs: [call.seq] }) },
      stepEnd({ step }),
    );
  });
  events.push(stepStart({ step: 7 }), assistantMessage({ step: 7, text: 'Done.', usage: BOUND_USAGE(7) }), stepEnd({ step: 7 }), turnEnd());
  return sessionLog(events);
}

// The tools over that log; the log read after the mount is `snapshots`' own, so a case can make it unreadable.
function boundTools({ failed = false } = {}) {
  const log = boundLog({ failed });
  let unreadable = false;
  let onRead = null;
  const snapshots = new Proxy({ 's-bound': log }, {
    get: (target, id) => {
      if (unreadable) throw new Error('the log cannot be read');
      onRead?.(id);
      return target[id];
    },
  });
  const mounted = mountAttributedTable({ snapshots, workingTree: watchedTree(filesUnder('/repo', BOUND_FILES)).workingTree });
  const prepared = async args => run(mounted.tool('prepare_handoff'), { summary: 'the summary', ...args }, 's-bound');
  const stored = (token) => {
    const row = getStore()._db.prepare('SELECT paths_to_keep, kept_tokens FROM handoff WHERE load_token = ?').get(token);
    const parsed = JSON.parse(row.paths_to_keep);
    const { paths, skills } = Array.isArray(parsed) ? { paths: parsed, skills: [] } : parsed;
    return { files: Object.fromEntries(paths.map(entry => [entry.path, entry.lines])), skills, keptTokens: row.kept_tokens };
  };
  return {
    ...mounted, prepared, stored, makeUnreadable: () => { unreadable = true; },
    // The session's entry goes while the tool reads the log of its pause.
    disposeDuringRead: () => { onRead = id => mounted.table.dispose(id); },
  };
}

// What the baseline counts of the resources `keys` name, from the watcher's own rows.
function contributionOf(watcher, keys) {
  const { paths, skills } = watcher.getBucketData();
  return [...paths, ...skills.map(({ name, ...row }) => ({ path: `skill:${name}`, ...row }))]
    .filter(({ path }) => keys.includes(path)).reduce((sum, { bContribution }) => sum + bContribution, 0);
}

test('a handoff prepared in a pause keeps what the context held when its skeleton was called: a file first read after it is neither kept nor counted, one read before and read again keeps the lines it held', async () => {
  const { table, prepared, stored } = boundTools();
  try {
    await settled();
    table.get('s-bound').watcher.applyScores({ 'skill:tdd': 'A' });
    const { watcher } = table.get('s-bound');
    assert.deepEqual(watcher.scoreCandidates().filter(({ kind }) => kind === 'file').map(({ key }) => key).sort(), [BOUND_A, BOUND_FORMAT, BOUND_B].sort(),
      'precondition: the format document and b.js are attributed resources, readable in the tree');
    const reply = await prepared();
    assert.equal(reply.status, 'ready');
    const kept = stored(reply.load_token);
    assert.deepEqual(Object.keys(kept.files), [BOUND_A], 'neither the format document nor b.js');
    assert.deepEqual(kept.files[BOUND_A], [[1, 2]], 'the lines held before the skeleton and no line the whole read adds after it');
    assert.deepEqual(kept.skills, ['tdd']);
    assert.equal(reply.kept_paths, 1);
    const expected = contributionOf(watcher, [BOUND_A, 'skill:tdd']);
    assert.ok(expected > 0, 'precondition: the baseline counts the two resources');
    assert.equal(reply.kept_tokens, expected, 'the contribution of the resources held then, as the rows state it');
    assert.equal(kept.keptTokens, expected);
    assert.ok(contributionOf(watcher, [BOUND_B, BOUND_FORMAT]) > 0, 'precondition: what the pause leaves out has a contribution to leave out');
  } finally {
    table.disposeAll();
  }
});

test('a handoff prepared by revising its token in the pause is bounded as a new one is', async () => {
  const { table, prepared, stored } = boundTools();
  try {
    await settled();
    table.get('s-bound').watcher.applyScores({ 'skill:tdd': 'A' });
    const created = await prepared();
    const revised = await prepared({ load_token: created.load_token });
    assert.equal(revised.load_token, created.load_token, 'an undelivered token is revised in place');
    assert.deepEqual(revised.patched, ['summary', 'paths_to_keep', 'skills_to_keep']);
    const kept = stored(created.load_token);
    assert.deepEqual(Object.keys(kept.files), [BOUND_A]);
    assert.deepEqual(kept.skills, ['tdd']);
    assert.equal(revised.kept_tokens, created.kept_tokens);
    assert.equal(kept.keptTokens, created.kept_tokens);
  } finally {
    table.disposeAll();
  }
});

test('a skeleton call that failed begins no pause: the same log keeps every file it holds, whatever was read after the call', async () => {
  const { table, prepared, stored } = boundTools({ failed: true });
  try {
    await settled();
    table.get('s-bound').watcher.applyScores({ 'skill:tdd': 'A' });
    const reply = await prepared();
    const kept = stored(reply.load_token);
    assert.deepEqual(Object.keys(kept.files).sort(), [BOUND_A, BOUND_B, BOUND_FORMAT].sort());
    assert.deepEqual(kept.skills, ['tdd']);
    assert.equal(reply.kept_tokens, contributionOf(table.get('s-bound').watcher, [BOUND_A, BOUND_B, BOUND_FORMAT, 'skill:tdd']));
  } finally {
    table.disposeAll();
  }
});

test('a handoff the log of the pause cannot be read for is no handoff: the tool fails and writes no row', async () => {
  const { table, prepared, makeUnreadable } = boundTools();
  try {
    await settled();
    makeUnreadable();
    await assert.rejects(prepared(), /the log cannot be read/);
    assert.equal(handoffRows(), 0);
  } finally {
    table.disposeAll();
  }
});

test('a handoff whose pause has no held view to read is no handoff: the entry gone while the log is read fails the tool and writes no row', async () => {
  const { table, prepared, disposeDuringRead } = boundTools();
  try {
    await settled();
    disposeDuringRead();
    await assert.rejects(prepared(), /what it held before the pause/);
    assert.equal(handoffRows(), 0);
  } finally {
    table.disposeAll();
  }
});

const INVALID_QUERIES = [
  [], ['   '], ['a', ''], [1], '   ', Array.from({ length: HISTORY_QUERY_LITERALS + 1 }, (_, i) => `lit${i}`), ['x'.repeat(50000)],
];

for (const name of ['history_grep', 'history_locate']) {
  test(`${name} checks q before it waits for a watcher or reaches the service: each invalid shape is refused for a session with none, a valid q is not`, async () => {
    const { ctx, tool } = mountHost({ sessions: [fakeSession({ id: 's-live' })] });
    await settled();
    for (const q of INVALID_QUERIES) {
      await assert.rejects(run(tool(name), { q }, 's-unmounted'), { message: HISTORY_QUERY_MESSAGE });
    }
    await assert.rejects(run(tool(name), { q: ['literal'] }, 's-unmounted'), error => error.message !== HISTORY_QUERY_MESSAGE);
    await assert.rejects(run(tool(name), { q: ['literal'] }, 's-live'), { message: NO_HANDOFF_MESSAGE });
    await assert.rejects(run(tool(name), { q: 'literal' }, 's-live'), { message: NO_HANDOFF_MESSAGE });
    ctx.dispose();
  });
}

test('malformed range, q and k are refused inside execute', async () => {
  const { ctx, tool } = mountHost({ sessions: [fakeSession({ id: 's-live' })] });
  await settled();
  await assert.rejects(run(tool('history_notes'), { range: 'S1:x' }, 's-live'), { message: INVALID_RANGE_MESSAGE });
  await assert.rejects(run(tool('history_grep'), { q: ['literal'], range: 'S1:x' }, 's-live'), { message: INVALID_RANGE_MESSAGE });
  await assert.rejects(run(tool('history_locate'), { q: ['literal'], range: 'S1:x' }, 's-live'), { message: INVALID_RANGE_MESSAGE });
  for (const q of INVALID_QUERIES) {
    await assert.rejects(run(tool('history_grep'), { q }, 's-live'), { message: HISTORY_QUERY_MESSAGE });
    await assert.rejects(run(tool('history_locate'), { q }, 's-live'), { message: HISTORY_QUERY_MESSAGE });
  }
  // The session delivered no handoff, so a service call would answer no_handoff_loaded: the check refuses first.
  for (const k of ['S1', '', '0', '3-2', '1,,2', '1 - 2']) {
    await assert.rejects(run(tool('lineage_headlines'), { k }, 's-live'), { message: UNUSABLE_POSITIONS_MESSAGE }, k);
  }
  assert.equal((await run(tool('lineage_headlines'), { k: '1' }, 's-live')).error, 'no_handoff_loaded');
  ctx.dispose();
});

// A source and a destination session over a fake title service; a handoff prepared in the source is loaded as the destination session.
function mountTitled() {
  const sessionTitle = fakeSessionTitle();
  const src = fakeSession({ id: 's-src' });
  const dst = fakeSession({ id: 's-dst' });
  const host = mountHost({
    sessions: [src, dst], snapshots: { 's-src': reusedCallIdAcrossSteps(), 's-dst': reusedCallIdAcrossSteps() }, sessionTitle,
  });
  const prepare = async (nextTask) => {
    const prepared = await run(host.tool('prepare_handoff'), {
      summary: 'summary', ...(nextTask === undefined ? {} : { next_task: nextTask }),
    }, 's-src');
    assert.equal(prepared.status, 'ready');
    return prepared.load_token;
  };
  const load = args => host.deliver({ agent: { session: dst }, signal: new AbortController().signal, args });
  return { ...host, sessionTitle, dst, prepare, load };
}

test('a delivered handoff renames the loading session after its next_task as stored', async () => {
  const { ctx, sessionTitle, dst, prepare, load } = mountTitled();
  await settled();
  const nextTask = 'migrate the auth middleware\nto the new session store';
  assert.equal((await load({ load_token: await prepare(nextTask) })).found, true);
  assert.deepEqual(sessionTitle.renamed, [{ session: dst, title: nextTask }]);
  ctx.dispose();
});

test('an auto-matched delivery renames the loading session too', async () => {
  const { ctx, sessionTitle, dst, prepare, load } = mountTitled();
  await settled();
  await prepare('the only pending task');
  assert.equal((await load({})).found, true);
  assert.deepEqual(sessionTitle.renamed, [{ session: dst, title: 'the only pending task' }]);
  ctx.dispose();
});

test('a later delivery into the same session renames it again, over the title the earlier delivery set', async () => {
  const { ctx, sessionTitle, dst, prepare, load } = mountTitled();
  await settled();
  const first = await prepare('first task');
  const second = await prepare('second task');
  assert.equal((await load({ load_token: first })).found, true);
  assert.equal((await load({ load_token: second })).found, true);
  assert.deepEqual(sessionTitle.renamed, [{ session: dst, title: 'first task' }, { session: dst, title: 'second task' }]);
  ctx.dispose();
});

test('a handoff without a usable next_task leaves the title alone', async () => {
  const { ctx, sessionTitle, prepare, load } = mountTitled();
  await settled();
  for (const nextTask of [undefined, '   ']) {
    assert.equal((await load({ load_token: await prepare(nextTask) })).found, true);
  }
  assert.deepEqual(sessionTitle.renamed, []);
  ctx.dispose();
});

test('a response that is not a delivery renames nothing and writes no line', async (t) => {
  const lines = [];
  t.mock.method(console, 'error', line => lines.push(line));
  const { ctx, sessionTitle, prepare, load } = mountTitled();
  await settled();
  await prepare('first task');
  await prepare('second task');
  assert.equal((await load({})).ambiguous, true);
  assert.equal((await load({ load_token: 'no-such-token' })).found, false);
  assert.deepEqual(sessionTitle.renamed, []);
  assert.deepEqual(lines, []);
  ctx.dispose();
});

test('a title service that is no longer provided at the call is not asked, and no line is written', async (t) => {
  const lines = [];
  t.mock.method(console, 'error', line => lines.push(line));
  const { ctx, sessionTitle, prepare, load } = mountTitled();
  await settled();
  const token = await prepare('next');
  ctx.unprovide('sessionTitle');
  assert.equal((await load({ load_token: token })).found, true);
  assert.deepEqual(sessionTitle.renamed, []);
  assert.deepEqual(lines, []);
  ctx.dispose();
});

test('a failing rename is a stderr line and the load still answers', async (t) => {
  const lines = [];
  t.mock.method(console, 'error', line => lines.push(line));
  const { ctx, sessionTitle, prepare, load } = mountTitled();
  await settled();
  t.mock.method(sessionTitle, 'rename', () => { throw new Error('session title must contain visible characters'); });
  const loaded = await load({ load_token: await prepare('next') });
  assert.equal(loaded.found, true);
  assert.ok(loaded.history_notes !== undefined || loaded.history_notes_error !== undefined, 'the payload is the full load');
  assert.deepEqual(lines, ['s-dst [dsh-host] title_rename_failed: session title must contain visible characters']);
  ctx.dispose();
});
