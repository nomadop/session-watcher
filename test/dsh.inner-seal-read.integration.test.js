// The seal's read of its own session against the real DSH packages of the checkout `SW_DSH_CHECKOUT` names, imported from it by file path: the real agent loop over the JSONL persistence, which buffers a live session's events behind a batch delay, the real session-query engine, and the monitor's projection folded over the log of a real session by the registry and by the stored read. Without the checkout every case skips.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { createMonitorAccess, innerMonitorProjection } from '../dsh/src/inner-monitor-read.js';
import { prunedRecordOf } from '../lib/inner-seal/carrier-data.js';
import { callIdOf } from '../lib/harness/dsh/transcript-observation.js';
import { innerAttempt, innerCall, innerSealCarrier, turnEnd, turnStart } from './helpers/dsh-events.js';
import { recordOf } from './helpers/attribution-records.js';
import { fileRead, stepOf, tokens } from './helpers/dsh-settlement.js';

const CHECKOUT = process.env.SW_DSH_CHECKOUT;
const CORDIS = 'vendor/cordis/lib/index.js';
const SESSION_LIB = 'packages/core/session/lib/index.js';
const STORE_LIB = 'packages/core/session-store/lib/index.js';

const skip = !CHECKOUT ? 'SW_DSH_CHECKOUT is unset'
  : [CORDIS, SESSION_LIB, STORE_LIB].find(path => !existsSync(join(CHECKOUT, path)))?.replace(/^/, 'SW_DSH_CHECKOUT names no ') ?? false;

const fromCheckout = path => import(pathToFileURL(join(CHECKOUT, path)).href);

// Every file under `root`, read synchronously: what the persistence has written so far.
function writtenText(root) {
  const texts = [];
  const walk = directory => {
    for (const name of readdirSync(directory)) {
      const path = join(directory, name);
      if (statSync(path).isDirectory()) walk(path);
      else texts.push(readFileSync(path, 'utf8'));
    }
  };
  walk(root);
  return texts.join('\n');
}

// A context over the JSONL persistence at `root`, the session-query engine and the agent loop's test dependencies; a second one over the same root reads what the first wrote, holding no instance of its sessions.
async function mount(root) {
  const [{ Context }, testkit, session, store, jsonl, { SessionQueryEngine }] = await Promise.all([
    CORDIS,
    'packages/test-support/agent-loop-testkit/lib/index.js',
    SESSION_LIB,
    STORE_LIB,
    'packages/session/session-persistence-jsonl/lib/index.js',
    'packages/session-query/session-query/lib/index.js',
  ].map(fromCheckout));
  class EmptySearchEngine extends SessionQueryEngine {
    searchSessions() { return Promise.resolve({ items: [] }); }
    async searchEvents(request) { return { session: (await this.readSurface(request.sessionId)).session, items: [] }; }
  }
  const ctx = new Context();
  await ctx.plugin(jsonl, { root, compression: 'none' });
  await testkit.mountAgentLoopTestDependencies(ctx);
  await ctx.plugin(EmptySearchEngine);
  return { ctx, session, store, testkit };
}

test('readSession on a live session answers the log as it stood at the call, events not yet written to persistence included, and leaves no session registered', { skip }, async (t) => {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'sw-dsh-seal-read-')));
  const root = join(directory, 'sessions');
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  // The persistence is uncompressed, so the scan below reads the written lines as text.
  const { ctx, session, store, testkit } = await mount(root);
  t.after(() => ctx.fiber.dispose());
  const harness = await testkit.mountAgentLoopTestHarness(ctx);
  const agent = await harness.create(session.SessionId('seal-read'), { provider: 'mock', model: 'opt-model' }, { cwd: directory });
  const live = agent.session;
  assert.equal(await ctx.sessions.flush(live), true, 'the persistence takes part in the flush');

  let created = 0;
  ctx.on('session/created', () => { created += 1; });
  const idsBefore = ctx.sessions.list().map(each => each.id);

  // One synchronous stretch: an event appended, the call, and an event appended after the call.
  const before = store.appendPluginRecord(live, 'plugin:session-watcher/g1-probe', { marker: 'g1-before-call' });
  const writtenAtCall = writtenText(root);
  const reading = ctx.sessionQuery.readSession(live.id);
  const after = store.appendPluginRecord(live, 'plugin:session-watcher/g1-probe', { marker: 'g1-after-call' });
  const seqAfterAppends = live.seq;

  assert.ok(!writtenAtCall.includes('g1-before-call'), 'the event before the call was not yet written when the call was made');
  const snapshot = await reading;
  assert.deepEqual(snapshot.events.map(event => event.seq), Array.from({ length: before + 1 }, (_, seq) => seq),
    'the answer is the contiguous log through the event appended before the call');
  assert.equal(snapshot.events.at(-1).data.marker, 'g1-before-call');
  assert.ok(!snapshot.events.some(event => event.seq === after), 'the event appended after the call is not in the answer');
  assert.deepEqual(snapshot.events, live.snapshotEvents(0, before + 1).map(event => structuredClone(event)),
    'the answer equals the live log through that event');

  assert.equal(created, 0, 'the read announced no session');
  assert.deepEqual(ctx.sessions.list().map(each => each.id), idsBefore, 'the read entered no session into the store');
  assert.equal(ctx.sessions.get(live.id), live, 'the live session stays the one registered under its id');
  assert.equal(live.seq, seqAfterAppends, 'the validation appended nothing to the live log');

  // The scan sees what the persistence writes, so the absence above was the buffer's and not the scan's.
  await ctx.sessions.flush(live);
  const flushed = writtenText(root);
  assert.ok(flushed.includes('g1-before-call') && flushed.includes('g1-after-call'), 'both events are written after the flush');
});

test('readSession answers the directory a session was created in in its header, for a live session and for one a second Context reads from the persistence alone', { skip }, async (t) => {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'sw-dsh-seal-cwd-')));
  const root = join(directory, 'sessions');
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const first = await mount(root);
  t.after(() => first.ctx.fiber.dispose());
  const harness = await first.testkit.mountAgentLoopTestHarness(first.ctx);
  const live = (await harness.create(first.session.SessionId('seal-cwd'), { provider: 'mock', model: 'opt-model' }, { cwd: directory })).session;
  assert.equal(await first.ctx.sessions.flush(live), true, 'the persistence takes part in the flush');

  assert.equal((await first.ctx.sessionQuery.readSession(live.id)).session.cwd, directory, 'the snapshot of a live session');
  assert.equal(live.header.cwd, directory, 'the header a held session answers, which the table reads');

  // A context that never held the session reads it from what the first one wrote.
  const second = await mount(root);
  t.after(() => second.ctx.fiber.dispose());
  assert.equal(second.ctx.sessions.get(live.id), undefined, 'the second context holds no instance of the session');
  assert.equal((await second.ctx.sessionQuery.readSession(live.id)).session.cwd, directory, 'the snapshot of a stored session');
});

// ── What the monitor lists of a seal's pruned lines, over the log of a real session ──────────────

const PRUNED_FILE_NAME = 'a.js';

// Appends an event or plugin record the helpers build to `session` as the session service takes it: the service validates it and answers the seq it gives it, which the later records name.
function put(storePackage, session, built) {
  if (built.type.startsWith('plugin:')) return storePackage.appendPluginRecord(session, built.type, built.data);
  const surface = built.surfaceOp === undefined ? [] : [{ surfaceOp: built.surfaceOp, ...(built.sourceEventSeqs === undefined ? {} : { sourceEventSeqs: built.sourceEventSeqs }) }];
  return session.append(built.type, built.data, ...surface).seq;
}

// The first turn of a session whose one step reads `a.js` and whose seal sums that step up, pruning the lines 2 and 3 of the file at `key` after writing its first: the events through the carrier, in the order the seal writes them.
function sealed(storePackage, session, key) {
  const append = built => put(storePackage, session, built);
  append(turnStart({ turn: 1 }));
  const head = stepOf({
    turn: 1, step: 1, admit: ['please work'], calls: [fileRead('file', PRUNED_FILE_NAME)], text: 'working', usage: tokens(100, 30, 900), answer: 'file text',
  });
  const placed = new Map(head.events.map(event => [event, append(event)]));
  append(turnEnd({ turn: 1 }));
  const range = [head.admitted[0], head.request, head.answers[0]].map(event => placed.get(event));
  const start = append(innerAttempt({ range }));
  const call = append(innerCall({
    range, attempt: start, endedAt: Date.now(), stream: [{ type: 'chunk', time: Date.now(), chunk: { type: 'usage', usage: tokens(20, 10, 60) } }],
  }));
  const prune = append({ type: 'compaction/prune', data: { shadowedRange: { start: range[0], end: range.at(-1) }, shadowedSeqs: range, shadowedTokenCount: 100 } });
  append(innerSealCarrier({
    sourceEventSeqs: [call, prune, ...range], startSeq: range[0], endSeq: range.at(-1), slots: [{ seqs: [range[0]], text: 'summary' }],
    changes: { paths: [{ path: key, write: [[1, 'alpha']] }] },
    data: { pruned: prunedRecordOf({ files: [{ path: key, tier: 'S', lines: [[2, 'beta'], [3, 'gamma']] }], skills: [] }) },
  }));
  return start;
}

// The call of the first turn's step, whose answer the store never holds a record of and no case asks about.
const OPENING_CALL = '1:1:file';

// A reader of the attribution store the test controls: `keep` puts the record of a call of a session in it when the case says the watcher's commit lands, and `asked` lists each `[sessionId, toolUseId]` the projection read from it, the opening call apart.
function storeOf() {
  const records = new Map();
  const asked = [];
  return {
    asked,
    keep: (sessionId, toolUseId, record) => records.set(`${sessionId} ${toolUseId}`, record),
    attributionOf: sessionId => (toolUseId) => {
      if (toolUseId !== OPENING_CALL) asked.push([sessionId, toolUseId]);
      return records.get(`${sessionId} ${toolUseId}`) ?? null;
    },
  };
}

// A turn, the `turn` after the first, whose one step has a shell call that printed the lines `lines` of the file at `key`: its events in the order the loop writes them, the answer among them, the id of the call and the Attribution Record the watcher fixes of that answer.
function shellRead({ turn, key, lines }) {
  const call = { id: `shell-${turn}`, name: 'bash', arguments: JSON.stringify({ command: `sed -n 1,9p ${PRUNED_FILE_NAME}` }) };
  const step = stepOf({ turn, step: 1, calls: [call], answer: lines.map(([, text]) => text).join('\n') });
  const events = [turnStart({ turn }), ...step.events, turnEnd({ turn })];
  const at = events.indexOf(step.answers[0]) + 1;
  return { head: events.slice(0, at), rest: events.slice(at), toolUseId: callIdOf(turn, 1, call.id), record: recordOf({ read: [{ path: key, lines }] }) };
}

// What each seal row of the list shows of the lines it pruned.
const prunedRows = async (access, sessionId) => (await access.rows(sessionId)).attempts.map(row => row.pruned);

test('the registry folds the read-back of a live session one event behind the answer: a list read between the answer and the next event does not hold it, the next event counts it by the record the store then holds, and a record the store gets only after that event is never counted', { skip }, async (t) => {
  const [{ Context }, session, store, testkit, llm, { default: SessionProjectionRegistry }] = await Promise.all([
    CORDIS,
    SESSION_LIB,
    STORE_LIB,
    'packages/test-support/agent-loop-testkit/lib/index.js',
    'packages/llm/llm/lib/index.js',
    'packages/session/session-projection/lib/index.js',
  ].map(fromCheckout));
  const created = realpathSync(mkdtempSync(join(tmpdir(), 'sw-dsh-pruned-')));
  const ctx = new Context();
  t.after(async () => {
    await ctx.fiber.dispose();
    rmSync(created, { recursive: true, force: true });
  });
  await ctx.plugin(testkit.MemorySessionDataService);
  await ctx.plugin(store.SessionStore);
  await ctx.plugin(SessionProjectionRegistry);
  const kit = { pluginRecordOf: store.pluginRecordOf, assembleAssistantStream: llm.assembleAssistantStream, lastAssistantStreamChunk: llm.lastAssistantStreamChunk };
  const attribution = storeOf();
  const handle = await ctx.sessionProjections.register(innerMonitorProjection(kit, { attributionOf: attribution.attributionOf }));
  const key = join(created, PRUNED_FILE_NAME);
  const access = createMonitorAccess({
    sessionOf: id => ctx.sessions.get(id),
    readMonitor: held => handle.stateOf(held),
    live: () => [],
    kit,
    readSession: async () => { throw new Error('the rows read the log'); },
    readStored: async () => undefined,
    nextTaskOf: () => null,
  });

  const timely = await testkit.createLiveSession(ctx, { id: session.SessionId('seal-timely'), meta: { cwd: created } });
  const missed = await testkit.createLiveSession(ctx, { id: session.SessionId('seal-missed'), meta: { cwd: created } });
  for (const each of [timely, missed]) sealed(store, each, key);
  assert.deepEqual(await prunedRows(access, timely.id), [{ rows: 2, read: 0 }], 'the seal pruned two lines and nothing was read');

  const reads = { [timely.id]: shellRead({ turn: 2, key, lines: [[2, 'beta']] }), [missed.id]: shellRead({ turn: 2, key, lines: [[2, 'beta']] }) };
  for (const each of [timely, missed]) reads[each.id].head.forEach(event => put(store, each, event));
  assert.equal(handle.stateOf(timely).awaiting, reads[timely.id].toolUseId, 'the answer is published and waits');
  assert.deepEqual(await prunedRows(access, timely.id), [{ rows: 2, read: 0 }], 'a list read before the next event does not hold it');
  assert.deepEqual(attribution.asked.filter(([id]) => id === timely.id), [], 'the store was not asked for it');

  // The watcher\'s commit of the answer\'s frame lands for the first session before its next event, and for the second after it.
  attribution.keep(timely.id, reads[timely.id].toolUseId, reads[timely.id].record);
  put(store, timely, reads[timely.id].rest[0]);
  assert.deepEqual(attribution.asked.filter(([id]) => id === timely.id), [[timely.id, reads[timely.id].toolUseId]], 'the event that follows the answer asks the store, and nothing has read the state since');
  assert.deepEqual(handle.stateOf(timely).attempts.map(attempt => attempt.carrier.pruned), [{ rows: 2, read: 1 }], 'that event counts it');
  assert.equal(handle.stateOf(timely).awaiting, null);
  reads[timely.id].rest.slice(1).forEach(event => put(store, timely, event));
  reads[missed.id].rest.forEach(event => put(store, missed, event));
  attribution.keep(missed.id, reads[missed.id].toolUseId, reads[missed.id].record);
  assert.deepEqual(await prunedRows(access, timely.id), [{ rows: 2, read: 1 }], 'the events after it change nothing');
  assert.deepEqual(await prunedRows(access, missed.id), [{ rows: 2, read: 0 }], 'a record the store gets after the next event counts nothing');

  const more = shellRead({ turn: 3, key, lines: [[3, 'gamma']] });
  attribution.keep(timely.id, more.toolUseId, more.record);
  more.head.forEach(event => put(store, timely, event));
  for (const event of [...more.head, ...more.rest]) put(store, missed, event);
  assert.deepEqual(await prunedRows(access, missed.id), [{ rows: 2, read: 0 }], 'and more events do not bring it in');
  assert.deepEqual(attribution.asked.filter(([id, toolUseId]) => id === missed.id && toolUseId === reads[missed.id].toolUseId), [[missed.id, reads[missed.id].toolUseId]], 'it was asked for once');
  assert.deepEqual(await prunedRows(access, timely.id), [{ rows: 2, read: 1 }], 'the answer that ends the log is not counted');
  more.rest.forEach(event => put(store, timely, event));
  assert.deepEqual(await prunedRows(access, timely.id), [{ rows: 2, read: 2 }], 'until an event follows it');
  assert.deepEqual(handle.stateOf(timely).attempts.map(attempt => attempt.carrier.pruned), [{ rows: 2, read: 2 }], 'the state the registry folded, no stored read');
});

test('a stored session read by a context that never held it folds the same read-back as the live one over the same store', { skip }, async (t) => {
  const [session, store, llm] = await Promise.all([SESSION_LIB, STORE_LIB, 'packages/llm/llm/lib/index.js'].map(fromCheckout));
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'sw-dsh-pruned-stored-')));
  const root = join(directory, 'sessions');
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const kit = { pluginRecordOf: store.pluginRecordOf, assembleAssistantStream: llm.assembleAssistantStream, lastAssistantStreamChunk: llm.lastAssistantStreamChunk };
  const attribution = storeOf();
  const projection = innerMonitorProjection(kit, { attributionOf: attribution.attributionOf });
  const key = join(directory, PRUNED_FILE_NAME);

  const first = await mount(root);
  t.after(() => first.ctx.fiber.dispose());
  const handle = await first.ctx.sessionProjections.register(projection);
  const harness = await first.testkit.mountAgentLoopTestHarness(first.ctx);
  const live = (await harness.create(session.SessionId('seal-pruned'), { provider: 'mock', model: 'opt-model' }, { cwd: directory })).session;
  sealed(store, live, key);
  const read = shellRead({ turn: 2, key, lines: [[2, 'beta']] });
  attribution.keep(live.id, read.toolUseId, read.record);
  [...read.head, ...read.rest].forEach(event => put(store, live, event));
  assert.equal(await first.ctx.sessions.flush(live), true, 'the persistence takes part in the flush');

  const second = await mount(root);
  t.after(() => second.ctx.fiber.dispose());
  assert.equal(second.ctx.sessions.get(live.id), undefined, 'the second context holds no instance of the session');
  // The stored read of the host: the snapshot's events folded from the projection's `init` over the snapshot's header.
  const stored = async (definition) => {
    const { session: header, inheritedEventCount, events } = await second.ctx.sessionQuery.readSession(live.id);
    return { state: events.reduce((state, event) => definition.apply(state, event), definition.init(header, inheritedEventCount)), events };
  };
  const access = createMonitorAccess({
    sessionOf: () => undefined, readMonitor: () => { throw new Error('no instance is held'); }, live: () => [], kit,
    readSession: id => second.ctx.sessionQuery.readSession(id), readStored: () => stored(projection), nextTaskOf: () => null,
  });

  assert.deepEqual(await prunedRows(access, live.id), [{ rows: 2, read: 1 }]);
  assert.deepEqual((await stored(projection)).state.attempts.map(attempt => attempt.carrier.pruned), handle.stateOf(live).attempts.map(attempt => attempt.carrier.pruned), 'the registry\'s fold of the live session and the stored fold of its log list the same pruned lines');
});
