// The DSH host's watcher table over the production composition: one `SessionWatcher` per session through the bootstrap snapshot, the live feed, failure and disposal, over a temporary store the process singleton holds.
import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createWatcherTable, writeDiagnostic } from '../dsh/src/watcher-table.js';
import { createModelNames } from '../dsh/src/model-names.js';
import { composeWatcher } from '../dsh/src/composition.js';
import { createReadGuard, READ_BLOCK_RECORD_TYPE } from '../dsh/src/read-guard.js';
import { createDshSourceDriver } from '../lib/harness/dsh/source-driver.js';
import { eventFactOf } from '../lib/harness/dsh/event-facts.js';
import { createHandoffLog } from '../lib/harness/dsh/handoff-view.js';
import { initStore, getStore, closeStoreGlobal } from '../lib/store.js';
import {
  getLiveLedger, isEnospcPaused, _resetRateLampManagerForTest,
} from '../lib/rate-lamp-manager.js';
import { modelPolicyFor } from '../lib/model-policy.js';
import { UNKNOWN_VIEW } from '../lib/surface-projection.js';
import { carriedOf, foldCarried } from '../lib/carried-evidence.js';
import { DEFAULT_CACHE_TTL, LONG_CACHE_TTL } from '../lib/constants.js';
import {
  reusedCallIdAcrossSteps, FIRST_STEP_END, sessionLog,
  turnStart, userMessage, requestHeader, stepStart, assistantMessage, stepEnd, turnEnd, loadMessage,
  innerSealCarrier, loadReads, continueCheckpoint,
} from './helpers/dsh-events.js';
import { SURFACE_KIT } from './helpers/dsh-mode-kit.js';
import { dshCallLog, editableTree, readResultText } from './helpers/attribution-fixtures.js';
import { gatedPort } from './helpers/gated-port.js';
import { recordingSession } from './helpers/dsh-fake-context.js';
import { SCENARIOS, decisionsOf } from './helpers/handoff-scenarios.js';
import { NATIVE } from './helpers/dsh-handoff-scenario-logs.js';
import * as seals from './helpers/dsh-authored-seals.js';
import { prepareSymbolGrammars } from '../lib/symbol-outline.js';

let dir;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sw-dsh-table-'));
  initStore(join(dir, 'store.sqlite'));
  _resetRateLampManagerForTest();
});

afterEach(() => {
  _resetRateLampManagerForTest();
  closeStoreGlobal();
  rmSync(dir, { recursive: true, force: true });
});

const sessionOf = id => ({ id, header: { cwd: '/repo' } });

// A `readSession` whose every call the test settles by session id: `settle` and `reject` answer the latest read of the session, `settleRead` the one at an index.
function fakeReader() {
  const pending = new Map();
  const calls = [];
  const latest = sessionId => pending.get(sessionId).at(-1);
  return {
    calls,
    readSession(sessionId) {
      calls.push(sessionId);
      return new Promise((resolve, reject) => pending.set(sessionId, [...(pending.get(sessionId) ?? []), { resolve, reject }]));
    },
    settle(sessionId, events) { latest(sessionId).resolve({ session: {}, inheritedEventCount: 0, events }); },
    settleRead(sessionId, index, events) { pending.get(sessionId)[index].resolve({ session: {}, inheritedEventCount: 0, events }); },
    reject(sessionId, error) { latest(sessionId).reject(error); },
  };
}

// A table over `composeWatcher` and the temporary store, under the handed `modelNames` or the table's own default; `composed` keeps what each `compose` returned, by session id, and `adapt` may replace members of the composition before the table receives it.
function buildTable({ cacheTtlFor, modelNames, adapt = composition => composition, store = () => getStore(), symbols, workingTree, surfaceKit, sealReading, surfaceTrace, deliveredOf } = {}) {
  const reader = fakeReader();
  const composed = new Map();
  const table = createWatcherTable({
    readSession: reader.readSession,
    ...(cacheTtlFor ? { cacheTtlFor } : {}),
    ...(modelNames ? { modelNames } : {}),
    ...(surfaceKit ? { surfaceKit } : {}),
    ...(sealReading ? { sealReading } : {}),
    ...(surfaceTrace ? { surfaceTrace } : {}),
    ...(deliveredOf ? { deliveredOf } : {}),
    compose: ({ sessionId, cwd, cacheTtl, onSurface }) => {
      const composition = adapt(composeWatcher({
        sessionId, cwd, cacheTtl, store: store(), turnNotesRoot: join(dir, 'turn-notes'), readSession: reader.readSession, symbols, workingTree, surfaceKit, onSurface,
        onDiagnostic: diagnostic => writeDiagnostic(sessionId, diagnostic),
      }), sessionId);
      composed.set(sessionId, composition);
      return composition;
    },
  });
  return { table, reader, composed };
}

const settled = () => new Promise(resolve => setImmediate(resolve));

// Stderr captured for the case, restored after it.
function captureStderr(t) {
  const lines = [];
  const realError = console.error;
  console.error = (...args) => { lines.push(args.map(String).join(' ')); };
  t.after(() => { console.error = realError; });
  return lines;
}

// Every unhandled rejection between the call and the read, read after a `setImmediate` turn.
function watchUnhandledRejections(t) {
  const rejections = [];
  const onUnhandled = reason => rejections.push(reason);
  process.on('unhandledRejection', onUnhandled);
  t.after(() => process.off('unhandledRejection', onUnhandled));
  return rejections;
}

const lineOf = line => {
  const match = /^(\S+) \[([^\]]+)\] ([^:]+): (.*)$/.exec(line);
  return match && { sessionId: match[1], scope: match[2], code: match[3], message: match[4] };
};

const linesFor = (lines, sessionId) => lines.map(lineOf).filter(line => line?.sessionId === sessionId);

const archivedSources = sessionId => getStore()._db
  .prepare('SELECT segment, capture_source FROM profile WHERE session_id = ? ORDER BY segment')
  .all(sessionId).map(row => ({ ...row }));

const sumOf = (points, field) => points.reduce((sum, point) => sum + point[field], 0);

// The predicate `test/dsh.fixtures.application.test.js` `every event fed live after an empty snapshot` holds two entry modes to, between two watchers.
function assertMeasuresAlike(actual, expected) {
  const history = actual.getHistory();
  const reference = expected.getHistory();
  assert.equal(history.length, reference.length, 'measured calls');
  for (const field of ['L', 'cacheRead', 'cacheCreation']) {
    assert.equal(sumOf(history, field), sumOf(reference, field), field);
  }
  assert.equal(actual.getStatus().segment, expected.getStatus().segment, 'segment');
  assert.equal(actual.getStatus().model, expected.getStatus().model, 'model');
  assert.equal(JSON.stringify(actual.getBucketData()), JSON.stringify(expected.getBucketData()), 'bucket data');
}

// The log under a Claude model whose row prices a long lifetime apart from its default one, each `assistant/message` in turn on the route `routes` names, the last route repeating.
const CLAUDE_MODEL = 'claude-opus-5-5';
function claudeLog(routes) {
  let index = 0;
  return reusedCallIdAcrossSteps().map(event => {
    if (event.type !== 'assistant/message') return event;
    const provider = routes[Math.min(index++, routes.length - 1)];
    const source = { ...event.data.message.source, model: CLAUDE_MODEL, provider };
    return { ...event, data: { ...event.data, message: { ...event.data.message, source } } };
  });
}

test('a snapshot installs as one replay frame and queued events past its tail become live frames', async () => {
  const log = reusedCallIdAcrossSteps();
  const { table, reader } = buildTable();
  table.ensure(sessionOf('s-boot'));
  for (const event of log) table.feed('s-boot', event);
  reader.settle('s-boot', log.slice(0, FIRST_STEP_END + 1));
  await settled();

  const entry = table.get('s-boot');
  assert.equal(entry.state, 'live');

  const { watcher: reference } = composeWatcher({
    sessionId: 's-reference', cwd: '/repo', cacheTtl: () => null, store: getStore(), turnNotesRoot: join(dir, 'turn-notes'),
    readSession: async () => ({ events: log }),
  });
  const driver = createDshSourceDriver({ sessionId: 's-reference', onDiagnostics: () => {} });
  reference.applyHarnessFrame(driver.install(log));
  assert.equal(reference.getHistory().length, 2, 'the reference measures both calls');
  assertMeasuresAlike(entry.watcher, reference);
});

test('a rejected readSession fails the watcher, later events are not fed and another watcher\'s frames still apply', async (t) => {
  const lines = captureStderr(t);
  const rejections = watchUnhandledRejections(t);
  const log = reusedCallIdAcrossSteps();
  const { table, reader, composed } = buildTable();
  table.ensure(sessionOf('s-rejected'));
  table.ensure(sessionOf('s-other'));
  reader.reject('s-rejected', new Error('snapshot unavailable'));
  reader.settle('s-other', log.slice(0, FIRST_STEP_END + 1));
  await settled();

  assert.deepEqual(table.get('s-rejected'), {
    state: 'failed',
    diagnostic: { scope: 'dsh-host', code: 'read_session_rejected', message: 'snapshot unavailable' },
  });
  assert.equal(getLiveLedger('s-rejected'), null);
  assert.deepEqual(linesFor(lines, 's-rejected'), [{
    sessionId: 's-rejected', scope: 'dsh-host', code: 'read_session_rejected', message: 'snapshot unavailable',
  }]);

  for (const event of log) table.feed('s-rejected', event);
  for (const event of log.slice(FIRST_STEP_END + 1)) table.feed('s-other', event);
  assert.equal(composed.get('s-rejected').watcher.getHistory().length, 0);
  assert.equal(table.get('s-rejected').state, 'failed');
  assert.equal(table.get('s-other').watcher.getHistory().length, 2, 'the other watcher measured its live call');

  table.dispose('s-rejected');
  assert.deepEqual(table.get('s-rejected'), { state: 'unobserved' }, 'a disposed failed watcher is removed');

  await settled();
  assert.deepEqual(rejections, []);
});

test('a throwing frame path fails the watcher with frame_application_failed', async (t) => {
  const lines = captureStderr(t);
  const log = reusedCallIdAcrossSteps();
  let throwNext = false;
  const { table, reader, composed } = buildTable({
    adapt: composition => {
      const { watcher } = composition;
      const apply = watcher.prepareHarnessFrame.bind(watcher);
      watcher.prepareHarnessFrame = (frame) => {
        if (throwNext) { throwNext = false; throw new Error('frame broke'); }
        return apply(frame);
      };
      return composition;
    },
  });
  table.ensure(sessionOf('s-frame'));
  reader.settle('s-frame', log.slice(0, FIRST_STEP_END + 1));
  await settled();
  assert.notEqual(getLiveLedger('s-frame'), null, 'the installed snapshot advanced the Rate Lamp');

  table.feed('s-frame', log[FIRST_STEP_END + 1]);
  throwNext = true;
  table.feed('s-frame', log[FIRST_STEP_END + 2]);
  const failure = { scope: 'dsh-host', code: 'frame_application_failed', message: 'frame broke' };
  assert.deepEqual(table.get('s-frame'), { state: 'failed', diagnostic: failure });
  assert.equal(getLiveLedger('s-frame'), null);
  assert.deepEqual(linesFor(lines, 's-frame'), [{ sessionId: 's-frame', ...failure }]);

  const measured = composed.get('s-frame').watcher.getHistory().length;
  for (const event of log.slice(FIRST_STEP_END + 2)) table.feed('s-frame', event);
  assert.equal(composed.get('s-frame').watcher.getHistory().length, measured, 'later events are not fed');
});

test('dispose of a live watcher archives live and releases the session', async () => {
  const log = reusedCallIdAcrossSteps();
  const { table, reader } = buildTable();
  table.ensure(sessionOf('s-live'));
  reader.settle('s-live', log.slice(0, FIRST_STEP_END + 1));
  await settled();
  for (const event of log.slice(FIRST_STEP_END + 1)) table.feed('s-live', event);
  const ledger = getLiveLedger('s-live');
  assert.notEqual(ledger, null);

  table.dispose('s-live');
  assert.deepEqual(archivedSources('s-live'), [{ segment: 0, capture_source: 'dsh-live' }]);
  assert.equal(getLiveLedger('s-live'), null);
  assert.equal(isEnospcPaused('s-live'), false);
  assert.deepEqual(getStore().load('s-live', 'ledger'), JSON.parse(JSON.stringify(ledger)));
  assert.deepEqual(table.get('s-live'), { state: 'unobserved' });
  assert.deepEqual(table.live(), []);
});

test('a live entry that applied no append frame archives as dsh-replay on dispose and on disposeAll', async () => {
  const { table, reader } = buildTable();
  for (const id of ['s-settled-a', 's-settled-b']) {
    table.ensure(sessionOf(id));
    reader.settle(id, reusedCallIdAcrossSteps());
  }
  await settled();
  table.dispose('s-settled-a');
  assert.deepEqual(archivedSources('s-settled-a'), [{ segment: 0, capture_source: 'dsh-replay' }]);
  table.disposeAll();
  assert.deepEqual(archivedSources('s-settled-b'), [{ segment: 0, capture_source: 'dsh-replay' }]);
});

test('dispose before the snapshot marks, and the snapshot then installs, drains, archives as live and removes', async () => {
  const log = reusedCallIdAcrossSteps();
  const { table, reader, composed } = buildTable();
  table.ensure(sessionOf('s-marked'));
  for (const event of log) table.feed('s-marked', event);
  table.dispose('s-marked');
  assert.deepEqual(table.get('s-marked'), { state: 'bootstrapping' });

  reader.settle('s-marked', log.slice(0, FIRST_STEP_END + 1));
  await settled();
  assert.equal(composed.get('s-marked').watcher.getHistory().length, 2, 'the queued call was drained');
  assert.deepEqual(archivedSources('s-marked'), [{ segment: 0, capture_source: 'dsh-live' }]);
  assert.deepEqual(table.get('s-marked'), { state: 'unobserved' });
  assert.equal(getLiveLedger('s-marked'), null);
  table.feed('s-marked', log.at(-1));
  assert.deepEqual(table.get('s-marked'), { state: 'unobserved' });

  table.ensure(sessionOf('s-marked-rejected'));
  table.dispose('s-marked-rejected');
  reader.reject('s-marked-rejected', new Error('snapshot unavailable'));
  await settled();
  assert.deepEqual(table.get('s-marked-rejected'), { state: 'unobserved' });
  assert.deepEqual(archivedSources('s-marked-rejected'), []);
});

test('waitLive resolves with the live entry after install, rejects with an Error carrying the diagnostic\'s message on failed, with an abort on a cancelled signal and with the missing-entry Error when a marked entry is archived and removed', async () => {
  const log = reusedCallIdAcrossSteps();
  const { table, reader, composed } = buildTable();

  table.ensure(sessionOf('s-wait'));
  const kept = new AbortController();
  const cancelled = new AbortController();
  const waiting = table.waitLive('s-wait', kept.signal);
  const aborted = table.waitLive('s-wait', cancelled.signal);
  cancelled.abort();
  await assert.rejects(aborted, error => error instanceof Error && error.cause === cancelled.signal.reason);
  await assert.rejects(table.waitLive('s-wait', cancelled.signal),
    error => error instanceof Error && error.cause === cancelled.signal.reason, 'a signal already aborted');
  reader.settle('s-wait', log);
  const entry = await waiting;
  const { watcher, dialogueSource, dialogueProjection } = composed.get('s-wait');
  assert.equal(entry.state, 'live');
  assert.equal(entry.watcher, watcher);
  assert.equal(entry.dialogueSource, dialogueSource);
  assert.equal(entry.dialogueProjection, dialogueProjection);
  assert.equal((await table.waitLive('s-wait', kept.signal)).watcher, watcher, 'a live entry answers at once');

  table.ensure(sessionOf('s-wait-failed'));
  const failing = table.waitLive('s-wait-failed', new AbortController().signal);
  reader.reject('s-wait-failed', new Error('snapshot unavailable'));
  await assert.rejects(failing, error => error instanceof Error && error.message === 'snapshot unavailable');
  await assert.rejects(table.waitLive('s-wait-failed', new AbortController().signal),
    error => error instanceof Error && error.message === 'snapshot unavailable');

  table.ensure(sessionOf('s-wait-marked'));
  const orphaned = table.waitLive('s-wait-marked', new AbortController().signal);
  table.dispose('s-wait-marked');
  reader.settle('s-wait-marked', log);
  const missing = error => error instanceof Error && error.message.includes('s-wait-marked');
  await assert.rejects(orphaned, missing);
  await assert.rejects(table.waitLive('s-wait-marked', new AbortController().signal), missing);
});

test('appear ends the entry the table holds for a session and plants a fresh one from the instance\'s own log: whatever state the old one was in, it archives nothing and leaves nothing behind that reaches the fresh entry', async (t) => {
  captureStderr(t);
  const log = reusedCallIdAcrossSteps();
  const persisted = log.slice(0, FIRST_STEP_END + 1);
  const reference = buildTable();
  reference.table.ensure(sessionOf('s-reference'));
  reference.reader.settle('s-reference', log);
  await settled();

  // live: built from the persisted log
  const { table, reader } = buildTable();
  const heard = listen(table);
  table.ensure(sessionOf('s-live'));
  reader.settle('s-live', persisted);
  await settled();
  const stale = table.get('s-live');
  assert.equal(stale.state, 'live');
  assert.notEqual(getLiveLedger('s-live'), null);
  heard.length = 0;
  table.appear(sessionOf('s-live'));
  assert.deepEqual(table.get('s-live'), { state: 'bootstrapping' }, 'a fresh entry bootstraps in the stale one\'s place');
  assert.ok(heard.length > 0, 'the removal of the stale entry is announced');
  assert.equal(getLiveLedger('s-live'), null, 'the stale entry\'s session was released');
  reader.settle('s-live', log);
  await settled();
  const fresh = table.get('s-live');
  assert.equal(fresh.state, 'live');
  assert.notEqual(fresh.watcher, stale.watcher);
  assertMeasuresAlike(fresh.watcher, reference.table.get('s-reference').watcher);
  assert.deepEqual(archivedSources('s-live'), [], 'the stale prefix was archived by nobody');
  table.dispose('s-live');
  assert.deepEqual(archivedSources('s-live'), [{ segment: 0, capture_source: 'dsh-replay' }], 'the fresh entry archives the whole log, once');

  // failed
  table.ensure(sessionOf('s-failed'));
  reader.reject('s-failed', new Error('snapshot unavailable'));
  await settled();
  assert.equal(table.get('s-failed').state, 'failed');
  table.appear(sessionOf('s-failed'));
  reader.settle('s-failed', log);
  await settled();
  assert.equal(table.get('s-failed').state, 'live', 'a failed entry is rebuilt');

  // bootstrapping and disposed: the read the stale entry waits on may settle after it
  table.ensure(sessionOf('s-disposed'));
  table.dispose('s-disposed');
  table.appear(sessionOf('s-disposed'));
  reader.settle('s-disposed', log);
  await settled();
  const rebuilt = table.get('s-disposed');
  assert.equal(rebuilt.state, 'live', 'the disposal marked the stale entry, not the fresh one');
  reader.settleRead('s-disposed', 0, persisted);
  await settled();
  assert.equal(table.get('s-disposed').watcher, rebuilt.watcher, 'the stale read settling late touches nothing');
  assert.equal(table.get('s-disposed').watcher.getHistory().length, reference.table.get('s-reference').watcher.getHistory().length);
  assert.deepEqual(archivedSources('s-disposed'), [], 'the stale entry\'s disposal archived nothing');
  assert.notEqual(getLiveLedger('s-disposed'), null, 'the stale entry\'s late ending did not release the fresh one');

  // no entry: appear plants like ensure
  table.appear(sessionOf('s-new'));
  assert.deepEqual(table.get('s-new'), { state: 'bootstrapping' });
});

test('appear writes one line naming the dropped events when it ends an entry that is still bootstrapping with events waiting in it, and writes none for any other case', async (t) => {
  const lines = captureStderr(t);
  const log = reusedCallIdAcrossSteps();
  const dropped = id => lines.filter(line => line.startsWith(`${id} [dsh-host] revival_dropped_live_events:`));
  const { table, reader } = buildTable();

  // bootstrapping with events fed: the events were not counted by the entry that ends
  table.ensure(sessionOf('s-fed'));
  table.feed('s-fed', log[0]);
  table.feed('s-fed', log[1]);
  table.appear(sessionOf('s-fed'));
  assert.equal(dropped('s-fed').length, 1);
  assert.match(dropped('s-fed')[0], /2 events/u);
  reader.settle('s-fed', log);
  await settled();
  assert.equal(table.get('s-fed').state, 'live');

  // the same, with a disposal marked on it
  table.ensure(sessionOf('s-fed-disposed'));
  table.feed('s-fed-disposed', log[0]);
  table.dispose('s-fed-disposed');
  table.appear(sessionOf('s-fed-disposed'));
  assert.equal(dropped('s-fed-disposed').length, 1);

  // bootstrapping with nothing waiting
  table.ensure(sessionOf('s-empty'));
  table.appear(sessionOf('s-empty'));
  // live, failed, no entry
  table.ensure(sessionOf('s-live'));
  reader.settle('s-live', log);
  await settled();
  table.feed('s-live', log[0]);
  table.appear(sessionOf('s-live'));
  table.ensure(sessionOf('s-failed'));
  reader.reject('s-failed', new Error('snapshot unavailable'));
  await settled();
  table.appear(sessionOf('s-failed'));
  table.appear(sessionOf('s-new'));
  for (const id of ['s-empty', 's-live', 's-failed', 's-new']) assert.deepEqual(dropped(id), [], id);
});

test('appear on an entry with frames in flight and a disposal behind them: the stale entry\'s retirement finds it removed, archives nothing and leaves the fresh entry its own', async () => {
  const A = '/repo/src/a.js';
  const B = '/repo/src/b.js';
  const readOf = (path, lines) => ({ name: 'read', args: { file_path: path.replace('/repo/', '') }, text: readResultText(path, lines) });
  const files = { [A]: 'export function a() { return 1; }\n', [B]: 'export function b() { return 2; }\n' };
  const log = dshCallLog([readOf(A, ['export function a() { return 1; }']), readOf(B, ['export function b() { return 2; }'])]).events;
  const messages = log.flatMap((event, at) => (event.type === 'assistant/message' ? [at] : []));
  const first = log.slice(0, messages[0] + 1);
  await prepareSymbolGrammars();
  const port = gatedPort();
  const { table, reader } = buildTable({ symbols: port, workingTree: editableTree(files).workingTree });
  table.ensure(sessionOf('s-closing'));
  reader.settle('s-closing', first);
  await settled();
  const stale = table.get('s-closing');
  assert.equal(stale.state, 'live');
  for (const event of log.slice(messages[0] + 1)) table.feed('s-closing', event);
  table.dispose('s-closing');
  assert.equal(table.get('s-closing').state, 'live', 'the entry holds its frame in flight and waits to retire behind it');

  table.appear(sessionOf('s-closing'));
  reader.settle('s-closing', first);
  port.release();
  await settled();
  const fresh = table.get('s-closing');
  assert.equal(fresh.state, 'live');
  assert.notEqual(fresh.watcher, stale.watcher);
  assert.equal(fresh.watcher.getHistory().length, 1, 'the events the closing entry took are not the fresh entry\'s');
  assert.deepEqual(archivedSources('s-closing'), [], 'the stale entry\'s retirement archived nothing');
  table.feed('s-closing', log.at(-1));
  assert.equal(table.get('s-closing').state, 'live', 'the fresh entry takes the events the closing one dropped');
});

test('appear hands the waiters of the stale entry to the fresh one, and rejects them with the error that stopped the fresh one from being planted; after disposeAll it throws', async () => {
  const log = reusedCallIdAcrossSteps();
  let composes = 0;
  const { table, reader } = buildTable({
    adapt: (composition, sessionId) => {
      if (sessionId === 's-refused' && (composes += 1) > 1) throw new Error('composition refused');
      return composition;
    },
  });
  const signal = new AbortController().signal;

  table.ensure(sessionOf('s-handed'));
  const waiting = table.waitLive('s-handed', signal);
  table.appear(sessionOf('s-handed'));
  reader.settle('s-handed', log);
  const entry = await waiting;
  assert.equal(entry.watcher, table.get('s-handed').watcher, 'the waiter is answered with the fresh entry');

  table.ensure(sessionOf('s-refused'));
  const refused = table.waitLive('s-refused', signal);
  assert.throws(() => table.appear(sessionOf('s-refused')), /composition refused/);
  await assert.rejects(refused, /composition refused/);
  assert.deepEqual(table.get('s-refused'), { state: 'unobserved' });

  table.disposeAll();
  assert.throws(() => table.appear(sessionOf('s-after')), /table is closed/);
});

test('disposeAll archives every live watcher and one throwing dispose does not stop the rest', async (t) => {
  const lines = captureStderr(t);
  const { table, reader } = buildTable({
    adapt: (composition, sessionId) => {
      if (sessionId === 's-all-b') composition.watcher.closeCurrentSegment = () => { throw new Error('archive broke'); };
      return composition;
    },
  });
  const log = reusedCallIdAcrossSteps();
  for (const id of ['s-all-a', 's-all-b', 's-all-c']) {
    table.ensure(sessionOf(id));
    reader.settle(id, log.slice(0, FIRST_STEP_END + 1));
  }
  await settled();
  for (const id of ['s-all-a', 's-all-b', 's-all-c']) {
    for (const event of log.slice(FIRST_STEP_END + 1)) table.feed(id, event);
  }
  for (const id of ['s-all-a', 's-all-b', 's-all-c']) assert.notEqual(getLiveLedger(id), null, id);

  table.disposeAll();
  for (const id of ['s-all-a', 's-all-c']) {
    assert.deepEqual(archivedSources(id), [{ segment: 0, capture_source: 'dsh-live' }], id);
    assert.deepEqual(table.get(id), { state: 'unobserved' }, id);
  }
  assert.deepEqual(table.get('s-all-b'), { state: 'unobserved' });
  assert.equal(getLiveLedger('s-all-b'), null);
  assert.equal(isEnospcPaused('s-all-b'), false);
  assert.deepEqual(linesFor(lines, 's-all-b'), [{
    sessionId: 's-all-b', scope: 'dsh-host', code: 'handler_failed', message: 'archive broke',
  }]);
  assert.deepEqual(table.live(), []);
});

test('an ensure after disposeAll throws and plants no entry', async () => {
  let composes = 0;
  const { table, reader } = buildTable({ adapt: composition => { composes += 1; return composition; } });
  table.disposeAll();
  assert.throws(() => table.ensure(sessionOf('s-late')), { message: 'the watcher table is closed' });
  assert.deepEqual(table.get('s-late'), { state: 'unobserved' });
  assert.equal(composes, 0);
  assert.deepEqual(reader.calls, []);
});

test('the policy follows the route\'s declared lifetime', async () => {
  const longRow = modelPolicyFor(CLAUDE_MODEL, LONG_CACHE_TTL).cRatio;
  const defaultRow = modelPolicyFor(CLAUDE_MODEL, DEFAULT_CACHE_TTL).cRatio;
  assert.notEqual(longRow, defaultRow, 'the model prices the two lifetimes apart');
  const { table, reader } = buildTable({ cacheTtlFor: route => (route === 'route-long' ? LONG_CACHE_TTL : null) });

  table.ensure(sessionOf('s-long'));
  table.ensure(sessionOf('s-default'));
  reader.settle('s-long', []);
  reader.settle('s-default', []);
  await settled();
  for (const event of claudeLog(['route-long'])) table.feed('s-long', event);
  for (const event of claudeLog(['route-default'])) table.feed('s-default', event);
  assert.equal(table.get('s-long').watcher.getStatus().cRatio, longRow);
  assert.equal(table.get('s-long').cacheTtl, LONG_CACHE_TTL);
  assert.equal(table.get('s-default').watcher.getStatus().cRatio, defaultRow);

  table.ensure(sessionOf('s-snapshot'));
  reader.settle('s-snapshot', claudeLog(['route-default', 'route-long']));
  await settled();
  assert.equal(table.get('s-snapshot').watcher.getStatus().cRatio, longRow);
});

test('a snapshot that waits for a grammar is priced under the lifetime of its own route, whatever route an event fed behind it declares', async () => {
  const longRow = modelPolicyFor(CLAUDE_MODEL, LONG_CACHE_TTL).cRatio;
  const defaultRow = modelPolicyFor(CLAUDE_MODEL, DEFAULT_CACHE_TTL).cRatio;
  const A = '/repo/src/a.js';
  const B = '/repo/src/b.js';
  const readOf = (path, lines) => ({ name: 'read', args: { file_path: path.replace('/repo/', '') }, text: readResultText(path, lines) });
  const files = { [A]: 'export function a() { return 1; }\n', [B]: 'export function b() { return 2; }\n' };
  const routes = ['route-default', 'route-default', 'route-long'];
  let calls = 0;
  const log = dshCallLog([readOf(A, ['export function a() { return 1; }']), readOf(B, ['export function b() { return 2; }']), readOf(B, ['export function b() { return 2; }'])]).events
    .map((event) => {
      if (event.type !== 'assistant/message') return event;
      const source = { ...event.data.message.source, model: CLAUDE_MODEL, provider: routes[calls++] };
      return { ...event, data: { ...event.data, message: { ...event.data.message, source } } };
    });
  const messages = log.flatMap((event, at) => (event.type === 'assistant/message' ? [at] : []));
  await prepareSymbolGrammars();
  const port = gatedPort();
  const { table, reader } = buildTable({
    cacheTtlFor: route => (route === 'route-long' ? LONG_CACHE_TTL : null), symbols: port, workingTree: editableTree(files).workingTree,
  });

  table.ensure(sessionOf('s-ttl'));
  reader.settle('s-ttl', log.slice(0, messages[1] + 1));
  await settled();
  assert.deepEqual([...new Set(port.asked)], ['.js'], 'the point of the second call waits for the grammar of the file the first read');
  for (const event of log.slice(messages[1] + 1, messages[2] + 1)) table.feed('s-ttl', event);
  port.release();
  await settled();

  const entry = table.get('s-ttl');
  assert.equal(entry.state, 'live');
  assert.equal(entry.watcher.getStatus().cRatio, defaultRow, 'the epoch is priced under the lifetime of the route its snapshot ends in');
  assert.notEqual(defaultRow, longRow);
  assert.equal(entry.cacheTtl, LONG_CACHE_TTL, 'and the call fed behind it is the one that moves the lifetime, once it lands');
  assert.equal(entry.watcher.getHistory().length, 3);
});

test('a disposeAll at any turn after an install that waited for a grammar ends a bootstrapping entry there: it archives nothing, turns nothing live and announces nothing afterwards', async () => {
  const A = '/repo/src/a.js';
  const B = '/repo/src/b.js';
  const readOf = (path, lines) => ({ name: 'read', args: { file_path: path.replace('/repo/', '') }, text: readResultText(path, lines) });
  const files = { [A]: 'export function a() { return 1; }\n', [B]: 'export function b() { return 2; }\n' };
  const log = dshCallLog([readOf(A, ['export function a() { return 1; }']), readOf(B, ['export function b() { return 2; }'])]).events;
  const snapshot = log.slice(0, log.findLastIndex(event => event.type === 'assistant/message') + 1);
  await prepareSymbolGrammars();
  const microtasks = async (count) => { for (let turn = 0; turn < count; turn += 1) await null; };
  for (const disposed of [false, true]) {
    for (let turns = 0; turns < 40; turns += 1) {
      const id = `s-${disposed ? 'disposed' : 'open'}-${turns}`;
      const port = gatedPort();
      const { table, reader } = buildTable({ symbols: port, workingTree: editableTree(files).workingTree });
      table.ensure(sessionOf(id));
      reader.settle(id, snapshot);
      await settled();
      assert.equal(table.get(id).state, 'bootstrapping', 'the install waits for the grammar');
      if (disposed) table.dispose(id);
      port.release();
      await microtasks(turns);
      const before = table.get(id).state;
      const archivedBefore = archivedSources(id).length;
      const heard = [];
      table.onChange(sessionId => heard.push(sessionId));
      table.disposeAll();
      const heardAtDisposal = heard.length;
      await settled();
      assert.deepEqual(table.get(id), { state: 'unobserved' }, `${id}: removed`);
      assert.equal(heard.length, heardAtDisposal, `${id}: nothing announced after disposeAll`);
      if (before === 'bootstrapping') assert.equal(archivedSources(id).length, archivedBefore, `${id}: nothing archived after disposeAll`);
    }
  }
});

test('a call fed around the end of a grammar-gated bootstrap is measured', async () => {
  const A = '/repo/src/a.js';
  const B = '/repo/src/b.js';
  const readOf = (path, lines) => ({ name: 'read', args: { file_path: path.replace('/repo/', '') }, text: readResultText(path, lines) });
  const files = { [A]: 'export function a() { return 1; }\n', [B]: 'export function b() { return 2; }\n' };
  const log = dshCallLog([readOf(A, ['export function a() { return 1; }']), readOf(B, ['export function b() { return 2; }']), readOf(B, ['export function b() { return 2; }'])]).events;
  const messages = log.flatMap((event, at) => (event.type === 'assistant/message' ? [at] : []));
  const snapshot = log.slice(0, messages[1] + 1);
  const behind = log.slice(messages[1] + 1, messages[2]);
  const last = log[messages[2]];
  await prepareSymbolGrammars();
  const microtasks = async (count) => { for (let turn = 0; turn < count; turn += 1) await null; };
  // `last` is fed before the release (`turns` null) or that many microtask turns after it.
  async function run(id, turns) {
    const port = gatedPort();
    const { table, reader } = buildTable({ symbols: port, workingTree: editableTree(files).workingTree });
    table.ensure(sessionOf(id));
    reader.settle(id, snapshot);
    await settled();
    assert.equal(table.get(id).state, 'bootstrapping', `${id}: the install waits for the grammar`);
    for (const event of behind) table.feed(id, event);
    if (turns === null) table.feed(id, last);
    port.release();
    if (turns !== null) {
      await microtasks(turns);
      table.feed(id, last);
    }
    await settled();
    const entry = table.get(id);
    assert.equal(entry.state, 'live', `${id}: live`);
    return { points: entry.watcher.getHistory().length, calls: table.epochProgress(id).calls };
  }
  const reference = await run('s-fed-before', null);
  assert.deepEqual(reference, { points: 3, calls: 3 }, 'the snapshot\'s two calls and the one fed behind it');
  for (let turns = 0; turns < 40; turns += 1) {
    assert.deepEqual(await run(`s-fed-${turns}`, turns), reference, `s-fed-${turns}: the call fed ${turns} turns after the release is measured`);
  }
});

// Every session id the table's change listener hears, in order.
function listen(table) {
  const heard = [];
  table.onChange(sessionId => heard.push(sessionId));
  return heard;
}

const PROVIDER = 'deepseek';
const MODEL = 'deepseek-v4-pro';
const MODEL_NAME = 'DeepSeek V4 Pro';
const OTHER_MODEL = 'deepseek-v4-flash';

// The production model names over a resolve the test settles: one deferred per pair, fulfilled with the llm service's `{ provider, id, name }` or rejected with its `NO_ADAPTER` Error when the test chooses; `calls` records every resolve.
function controlledNames() {
  const deferreds = new Map();
  const calls = [];
  const deferredOf = (provider, id) => {
    const key = `${provider}/${id}`;
    if (!deferreds.has(key)) deferreds.set(key, Promise.withResolvers());
    return deferreds.get(key);
  };
  return {
    modelNames: createModelNames({
      resolve: (provider, id) => {
        calls.push([provider, id]);
        return deferredOf(provider, id).promise;
      },
    }),
    calls,
    fulfil(provider, id, name) { deferredOf(provider, id).resolve({ provider, id, name }); },
    reject(provider, id) {
      deferredOf(provider, id).reject(Object.assign(new Error(`no adapter for provider "${provider}"`), { code: 'NO_ADAPTER' }));
    },
  };
}

// One turn of two measured steps under one model, each step opened by its request header.
function namedLog(model = MODEL) {
  return sessionLog([
    turnStart(), userMessage({ text: 'Compare the two modules.' }),
    requestHeader({ model }), stepStart({ step: 1 }),
    assistantMessage({
      step: 1, model, text: 'The first module exports a constant.',
      usage: { inputTokens: 3, outputTokens: 40, totalTokens: 9643, cacheWriteTokens: 9600 },
    }),
    stepEnd({ step: 1 }),
    requestHeader({ model }), stepStart({ step: 2 }),
    assistantMessage({
      step: 2, model, text: 'The second module exports a default.',
      usage: { inputTokens: 2, outputTokens: 40, totalTokens: 9752, cacheReadTokens: 9600, cacheWriteTokens: 110 },
    }),
    stepEnd({ step: 2 }),
    turnEnd(),
  ]);
}

// The index of the log's first event of `type`.
const firstOf = (log, type) => log.findIndex(event => event.type === type);

test('a snapshot whose header and message name a pair installs once the pair resolves, with the message measured under its name', async () => {
  const names = controlledNames();
  const { table, reader } = buildTable({ modelNames: names.modelNames });
  table.ensure(sessionOf('s-named'));
  reader.settle('s-named', namedLog());
  await settled();
  assert.deepEqual(table.get('s-named'), { state: 'bootstrapping' }, 'the install waits for the warm-up');
  assert.deepEqual(names.calls, [[PROVIDER, MODEL]]);

  names.fulfil(PROVIDER, MODEL, MODEL_NAME);
  await settled();
  const entry = table.get('s-named');
  assert.equal(entry.state, 'live');
  assert.equal(entry.watcher.getHistory().length, 2);
  assert.equal(entry.watcher.getEpochModel(), MODEL_NAME);
  assert.deepEqual(names.calls, [[PROVIDER, MODEL]]);
});

test('a header received while bootstrapping for a pair the snapshot does not name warms it at once and holds the install until it resolves', async () => {
  const names = controlledNames();
  const log = namedLog();
  const { table, reader } = buildTable({ modelNames: names.modelNames });
  table.ensure(sessionOf('s-header'));
  for (const event of log) table.feed('s-header', event);
  assert.deepEqual(names.calls, [[PROVIDER, MODEL]], 'the fed header started the resolve');

  reader.settle('s-header', log.slice(0, firstOf(log, 'request/header')));
  await settled();
  assert.deepEqual(table.get('s-header'), { state: 'bootstrapping' }, 'the install waits for the queued pair');

  names.fulfil(PROVIDER, MODEL, MODEL_NAME);
  await settled();
  const { state, watcher } = table.get('s-header');
  assert.equal(state, 'live');
  assert.equal(watcher.getHistory().length, 2);
  assert.equal(watcher.getEpochModel(), MODEL_NAME);
  assert.deepEqual(names.calls, [[PROVIDER, MODEL]]);
});

test('a disposal during the warm-up archives the snapshot and the queued calls and removes the entry once', async () => {
  const names = controlledNames();
  const log = namedLog();
  const { table, reader, composed } = buildTable({ modelNames: names.modelNames });
  const heard = listen(table);
  table.ensure(sessionOf('s-warm-disposed'));
  for (const event of log) table.feed('s-warm-disposed', event);
  reader.settle('s-warm-disposed', log.slice(0, firstOf(log, 'step/end') + 1));
  await settled();
  table.dispose('s-warm-disposed');
  assert.deepEqual(table.get('s-warm-disposed'), { state: 'bootstrapping' });
  assert.deepEqual(heard, []);

  names.fulfil(PROVIDER, MODEL, MODEL_NAME);
  await settled();
  const { watcher } = composed.get('s-warm-disposed');
  assert.equal(watcher.getHistory().length, 2, 'the queued call was drained before the archive');
  assert.deepEqual(archivedSources('s-warm-disposed'), [{ segment: 0, capture_source: 'dsh-live' }]);
  assert.deepEqual(getStore()._db.prepare('SELECT model FROM profile WHERE session_id = ?').all('s-warm-disposed')
    .map(row => row.model), [MODEL_NAME]);
  assert.deepEqual(table.get('s-warm-disposed'), { state: 'unobserved' });
  assert.deepEqual(heard, ['s-warm-disposed']);
  assert.equal(getLiveLedger('s-warm-disposed'), null);
});

test('a header on a live entry warms its pair and the following message is fed mapped', async () => {
  const names = controlledNames();
  const log = namedLog();
  const header = firstOf(log, 'request/header');
  const { table, reader } = buildTable({ modelNames: names.modelNames });
  table.ensure(sessionOf('s-live-header'));
  reader.settle('s-live-header', log.slice(0, header));
  await settled();
  assert.equal(table.get('s-live-header').state, 'live');
  assert.deepEqual(names.calls, []);

  table.feed('s-live-header', log[header]);
  assert.deepEqual(names.calls, [[PROVIDER, MODEL]]);
  names.fulfil(PROVIDER, MODEL, MODEL_NAME);
  await settled();
  for (const event of log.slice(header + 1)) table.feed('s-live-header', event);
  const { watcher } = table.get('s-live-header');
  assert.equal(watcher.getHistory().length, 2);
  assert.equal(watcher.getEpochModel(), MODEL_NAME);
  assert.equal(watcher.getCurrentModel(), MODEL_NAME);
});

test('a message whose pair never resolved is fed under its id', async () => {
  const names = controlledNames();
  const log = namedLog();
  const header = firstOf(log, 'request/header');
  const { table, reader } = buildTable({ modelNames: names.modelNames });
  table.ensure(sessionOf('s-unresolved'));
  reader.settle('s-unresolved', log.slice(0, header));
  await settled();
  for (const event of log.slice(header)) table.feed('s-unresolved', event);
  const { state, watcher } = table.get('s-unresolved');
  assert.equal(state, 'live');
  assert.equal(watcher.getHistory().length, 2);
  assert.equal(watcher.getEpochModel(), MODEL);
  assert.deepEqual(names.calls, [[PROVIDER, MODEL]]);
});

test('a rejected warm-up never fails the entry, at the install or on the live path', async (t) => {
  const lines = captureStderr(t);
  const rejections = watchUnhandledRejections(t);
  const names = controlledNames();
  const { table, reader } = buildTable({ modelNames: names.modelNames });
  table.ensure(sessionOf('s-warm-rejected'));
  reader.settle('s-warm-rejected', namedLog());
  await settled();
  names.reject(PROVIDER, MODEL);
  await settled();
  const entry = table.get('s-warm-rejected');
  assert.equal(entry.state, 'live');
  assert.equal(entry.watcher.getEpochModel(), MODEL);

  const live = sessionLog([...namedLog(), ...namedLog(OTHER_MODEL)]).slice(namedLog().length);
  table.feed('s-warm-rejected', live[firstOf(live, 'request/header')]);
  names.reject(PROVIDER, OTHER_MODEL);
  await settled();
  for (const event of live.slice(firstOf(live, 'request/header') + 1)) table.feed('s-warm-rejected', event);
  assert.equal(table.get('s-warm-rejected').state, 'live');
  assert.equal(entry.watcher.getCurrentModel(), OTHER_MODEL);
  assert.deepEqual(linesFor(lines, 's-warm-rejected'), []);
  await settled();
  assert.deepEqual(rejections, []);
});

test('a failure that lands during the warm-up stops the bootstrap, which installs nothing', async (t) => {
  captureStderr(t);
  const names = controlledNames();
  const log = namedLog();
  let broken = false;
  const { table, reader, composed } = buildTable({
    modelNames: names.modelNames,
    cacheTtlFor: () => { if (broken) throw new Error('route read broke'); return null; },
  });
  const cut = firstOf(log, 'step/end') + 1;
  table.ensure(sessionOf('s-warm-failed'));
  reader.settle('s-warm-failed', log.slice(0, cut));
  await settled();
  broken = true;
  table.feed('s-warm-failed', log[firstOf(log.slice(cut), 'assistant/message') + cut]);
  assert.deepEqual(table.get('s-warm-failed'), {
    state: 'failed', diagnostic: { scope: 'dsh-host', code: 'frame_application_failed', message: 'route read broke' },
  });

  broken = false;
  names.fulfil(PROVIDER, MODEL, MODEL_NAME);
  await settled();
  assert.equal(table.get('s-warm-failed').state, 'failed');
  assert.equal(composed.get('s-warm-failed').watcher.getHistory().length, 0, 'the snapshot never installed');
});

// A route whose id falls under the fallback chars-per-token row and whose catalog name falls under a calibrated one, so a kept file's row is priced apart under each.
const LOAD_PROVIDER = 'bedrock';
const LOAD_ID = 'us.raw-load-route';
const LOAD_NAME = 'claude-load-route';

const KEPT_LINES = {
  first: ['export function first() {', '  return "the first kept module body";', '}'],
};

// A load reading the whole of the kept file `name` under the temporary directory, priced under `model`; `serial` keeps its call ids its own.
function keptLoad(name, { model = LOAD_ID, serial = name } = {}) {
  const path = join(dir, `${name}.txt`);
  writeFileSync(path, `${KEPT_LINES[name].join('\n')}\n`);
  return loadMessage({
    route: { provider: LOAD_PROVIDER, model },
    calls: [{
      id: `sw-load-${serial}-1`, name: 'read', arguments: JSON.stringify({ file_path: path, offset: 1, limit: 40 }),
      text: readResultText(path, KEPT_LINES[name]),
    }],
  });
}

// `keptLoad` as the load command writes the read message: the kept file's lines stated as the source's `paths`, folded from nothing carried as `loadReads` does.
function keptLoadWithPaths(name) {
  const load = keptLoad(name);
  const [{ arguments: args }] = load.data.source.calls;
  const { file_path: path } = JSON.parse(args);
  const lines = KEPT_LINES[name];
  const { data: { source: { paths } } } = loadReads({
    files: [{
      path, ranges: [{ offset: 1, limit: 40 }], text: load.data.content[0].text, totalLines: lines.length,
      windows: [{ offset: 1, lines: lines.map((text, at) => ({ number: at + 1, text })) }],
    }],
  });
  return { ...load, data: { ...load.data, source: { ...load.data.source, paths } } };
}

// The bucket data of a watcher fed `events` live after an empty snapshot under no model names: the oracle for an entry that measured those events with the routes they carry.
async function bucketsOf(sessionId, events) {
  const { table, reader } = buildTable();
  table.ensure(sessionOf(sessionId));
  reader.settle(sessionId, []);
  await settled();
  for (const event of events) table.feed(sessionId, event);
  return JSON.stringify(table.get(sessionId).watcher.getBucketData());
}

const bucketsOfEntry = (table, sessionId) => JSON.stringify(table.get(sessionId).watcher.getBucketData());

test('a snapshot whose only pair is a load route installs once the pair resolves, with the load priced under its name', async () => {
  const names = controlledNames();
  const { table, reader } = buildTable({ modelNames: names.modelNames });
  const log = sessionLog([keptLoad('first')]);
  table.ensure(sessionOf('s-load-named'));
  reader.settle('s-load-named', log);
  await settled();
  assert.deepEqual(table.get('s-load-named'), { state: 'bootstrapping' }, 'the install waits for the load route');
  assert.deepEqual(names.calls, [[LOAD_PROVIDER, LOAD_ID]]);

  names.fulfil(LOAD_PROVIDER, LOAD_ID, LOAD_NAME);
  await settled();
  assert.equal(table.get('s-load-named').state, 'live');
  const named = sessionLog([keptLoad('first', { model: LOAD_NAME })]);
  assert.equal(bucketsOfEntry(table, 's-load-named'), await bucketsOf('s-load-reference-named', named));
  assert.notEqual(bucketsOfEntry(table, 's-load-named'), await bucketsOf('s-load-reference-raw', log), 'the two rows price apart');
});

test('a live load carrying paths maps under a pair another session on the host resolved, without a header of its own', async () => {
  const names = controlledNames();
  const { table, reader } = buildTable({ modelNames: names.modelNames });
  table.ensure(sessionOf('s-load-resolver'));
  reader.settle('s-load-resolver', sessionLog([keptLoad('first')]));
  await settled();
  names.fulfil(LOAD_PROVIDER, LOAD_ID, LOAD_NAME);
  await settled();
  table.ensure(sessionOf('s-load-borrower'));
  reader.settle('s-load-borrower', []);
  await settled();

  const [load] = sessionLog([keptLoadWithPaths('first')]);
  table.feed('s-load-borrower', load);
  const named = { ...load, data: { ...load.data, source: { ...load.data.source, route: { provider: LOAD_PROVIDER, model: LOAD_NAME } } } };
  assert.equal(bucketsOfEntry(table, 's-load-borrower'), await bucketsOf('s-load-borrower-reference', [named]));
  assert.notEqual(bucketsOfEntry(table, 's-load-borrower'), await bucketsOf('s-load-borrower-raw', [load]), 'the two rows price apart');
  assert.deepEqual(names.calls, [[LOAD_PROVIDER, LOAD_ID]]);
});

// ── The source-fact index ───────────────────────────────────────────────────────────────────────────────────

// The index `eventFactOf` builds from a whole log, the one an entry's index must equal.
const factsOf = log => new Map(log.map(event => [event.seq, eventFactOf(event)]));

test('the index of a snapshot with the events fed before it arrived, overlapping it or not, equals the index of the whole log', async () => {
  const log = reusedCallIdAcrossSteps();
  const { table, reader } = buildTable();
  table.ensure(sessionOf('s-overlap'));
  // The first event of a session is fed to the entry it ensures, after the snapshot read it started already holds it.
  for (const event of log.slice(FIRST_STEP_END - 1)) table.feed('s-overlap', event);
  assert.equal(table.eventFacts('s-overlap'), null, 'fed events alone do not make the index ready');

  reader.settle('s-overlap', log.slice(0, FIRST_STEP_END + 1));
  await settled();

  assert.equal(table.get('s-overlap').state, 'live');
  assert.deepEqual(table.eventFacts('s-overlap'), factsOf(log));
});

test('events fed after the measurement failed still reach the source index', async (t) => {
  captureStderr(t);
  const log = reusedCallIdAcrossSteps();
  let throwNext = false;
  const { table, reader } = buildTable({
    adapt: composition => {
      const { watcher } = composition;
      const apply = watcher.prepareHarnessFrame.bind(watcher);
      watcher.prepareHarnessFrame = (frame) => {
        if (throwNext) { throwNext = false; throw new Error('frame broke'); }
        return apply(frame);
      };
      return composition;
    },
  });
  table.ensure(sessionOf('s-failed-index'));
  reader.settle('s-failed-index', log.slice(0, FIRST_STEP_END + 1));
  await settled();
  table.feed('s-failed-index', log[FIRST_STEP_END + 1]);
  throwNext = true;
  table.feed('s-failed-index', log[FIRST_STEP_END + 2]);
  assert.equal(table.get('s-failed-index').state, 'failed');

  for (const event of log.slice(FIRST_STEP_END + 3)) table.feed('s-failed-index', event);

  assert.deepEqual(table.eventFacts('s-failed-index'), factsOf(log));
});

test('the snapshot merge makes the index ready before the model-name warm-up has settled', async () => {
  const log = namedLog();
  const names = controlledNames();
  const { table, reader } = buildTable({ modelNames: names.modelNames });
  table.ensure(sessionOf('s-warming'));

  reader.settle('s-warming', log);
  await settled();

  assert.deepEqual(names.calls, [[PROVIDER, MODEL]]);
  assert.deepEqual(table.get('s-warming'), { state: 'bootstrapping' }, 'the measurement is still waiting for the names');
  assert.deepEqual(table.eventFacts('s-warming'), factsOf(log));
  assert.notEqual(table.handoffView(recordingSession({ id: 's-warming', events: log })), null, 'the handoff view is read as the index is');
  names.fulfil(PROVIDER, MODEL, MODEL_NAME);
  await settled();
  assert.equal(table.get('s-warming').state, 'live');
});

test('a rejected initial snapshot leaves the index unready and diagnosed, fed events do not make it ready and nothing retries, until an entry rebuilt from a read that succeeds', async (t) => {
  const lines = captureStderr(t);
  const log = reusedCallIdAcrossSteps();
  const { table, reader } = buildTable();
  table.ensure(sessionOf('s-unavailable'));
  reader.reject('s-unavailable', new Error('snapshot unavailable'));
  await settled();

  for (const event of log) table.feed('s-unavailable', event);
  await settled();

  assert.equal(table.get('s-unavailable').state, 'failed');
  assert.equal(table.eventFacts('s-unavailable'), null);
  assert.deepEqual(linesFor(lines, 's-unavailable'), [{
    sessionId: 's-unavailable', scope: 'dsh-host', code: 'read_session_rejected', message: 'snapshot unavailable',
  }]);
  assert.deepEqual(reader.calls, ['s-unavailable'], 'the failed read is not retried');

  table.dispose('s-unavailable');
  table.ensure(sessionOf('s-unavailable'));
  reader.settle('s-unavailable', log.slice(0, FIRST_STEP_END + 1));
  await settled();
  assert.deepEqual(table.eventFacts('s-unavailable'), factsOf(log.slice(0, FIRST_STEP_END + 1)), 'the rebuilt entry holds the facts of its own read alone');
});

test('a disposed entry drops its index, whether it was live or still bootstrapping', async () => {
  const log = reusedCallIdAcrossSteps();
  const { table, reader } = buildTable();
  table.ensure(sessionOf('s-gone'));
  reader.settle('s-gone', log.slice(0, FIRST_STEP_END + 1));
  await settled();
  assert.notEqual(table.eventFacts('s-gone'), null);

  table.dispose('s-gone');
  assert.equal(table.eventFacts('s-gone'), null);
  table.ensure(sessionOf('s-gone'));
  reader.settle('s-gone', []);
  await settled();
  assert.deepEqual(table.eventFacts('s-gone'), new Map(), 'none of the disposed entry\'s facts come back');

  table.ensure(sessionOf('s-gone-early'));
  table.dispose('s-gone-early');
  reader.settle('s-gone-early', log.slice(0, FIRST_STEP_END + 1));
  await settled();
  assert.equal(table.eventFacts('s-gone-early'), null);
});

// ── The handoff view ────────────────────────────────────────────────────────────────────────────────────────

// The observations the handoff view of a whole log holds: the log read at once.
const observationsOf = log => createHandoffLog(log).observations();

test('the handoff view is read where the event index is: not before the snapshot, not for a rejected one, still after the measurement failed, and not after disposal', async (t) => {
  captureStderr(t);
  const log = reusedCallIdAcrossSteps();
  const failing = new Set();
  const { table, reader } = buildTable({
    adapt: (composition, sessionId) => {
      const { watcher } = composition;
      const apply = watcher.prepareHarnessFrame.bind(watcher);
      watcher.prepareHarnessFrame = (frame) => {
        if (failing.delete(sessionId)) throw new Error('frame broke');
        return apply(frame);
      };
      return composition;
    },
  });
  const viewOf = sessionId => table.handoffView(recordingSession({ id: sessionId, events: log }));
  const readsWhereIndexReads = sessionId => assert.equal(viewOf(sessionId) === null, table.eventFacts(sessionId) === null, sessionId);
  assert.equal(viewOf('s-lacking'), null, 'a session the table lacks');

  table.ensure(sessionOf('s-view'));
  for (const event of log.slice(FIRST_STEP_END - 1)) table.feed('s-view', event);
  assert.equal(viewOf('s-view'), null, 'fed events alone do not make the view ready');
  readsWhereIndexReads('s-view');
  reader.settle('s-view', log.slice(0, FIRST_STEP_END + 1));
  await settled();
  assert.notEqual(viewOf('s-view'), null);
  readsWhereIndexReads('s-view');

  table.ensure(sessionOf('s-view-failed'));
  reader.settle('s-view-failed', log.slice(0, FIRST_STEP_END + 1));
  await settled();
  table.feed('s-view-failed', log[FIRST_STEP_END + 1]);
  failing.add('s-view-failed');
  table.feed('s-view-failed', log[FIRST_STEP_END + 2]);
  assert.equal(table.get('s-view-failed').state, 'failed');
  for (const event of log.slice(FIRST_STEP_END + 3)) table.feed('s-view-failed', event);
  assert.deepEqual(viewOf('s-view-failed').observations, observationsOf(log), 'a failed entry still takes the events');
  readsWhereIndexReads('s-view-failed');

  table.ensure(sessionOf('s-view-rejected'));
  reader.reject('s-view-rejected', new Error('snapshot unavailable'));
  await settled();
  for (const event of log) table.feed('s-view-rejected', event);
  assert.equal(viewOf('s-view-rejected'), null);
  readsWhereIndexReads('s-view-rejected');

  table.dispose('s-view');
  assert.equal(viewOf('s-view'), null);
  readsWhereIndexReads('s-view');
});

test('the handoff view of an entry whose snapshot arrived behind events fed before it is the view of the whole log, at the surface and the boundary of the session it is asked for', async () => {
  const log = reusedCallIdAcrossSteps();
  const { table, reader } = buildTable();
  table.ensure(sessionOf('s-handoff-view'));
  for (const event of log.slice(FIRST_STEP_END - 1)) table.feed('s-handoff-view', event);
  reader.settle('s-handoff-view', log.slice(0, FIRST_STEP_END + 1));
  await settled();

  const session = recordingSession({ id: 's-handoff-view', events: log, inheritedEventCount: 2 });
  const view = table.handoffView(session);
  assert.deepEqual(view.observations, observationsOf(log));
  assert.deepEqual(view.source, { sessionId: 's-handoff-view' });
  assert.deepEqual(view.nodes, [...session.surface.nodes]);
  assert.deepEqual([1, 2, 3].map(seq => view.isOwn(seq)), [false, true, true]);
});

test('an entry fed event by event reads the handoff view of an entry read at once, its observations, surface order and own boundary alike, at every cut after the first step\'s end', async (t) => {
  captureStderr(t);
  const base = reusedCallIdAcrossSteps();
  // The carrier at seq 11 stands where the assistant message it seals stood, so from there the surface's order is not the seqs' order.
  const log = sessionLog([...base.slice(0, 11), innerSealCarrier({ sourceEventSeqs: [3] }), ...base.slice(11)]);
  const { table, reader } = buildTable();
  const sessionAt = (sessionId, cut) => recordingSession({ id: sessionId, events: log.slice(0, cut), inheritedEventCount: 2 });
  const ownOf = (view, cut) => log.slice(0, cut).map(({ seq }) => view.isOwn(seq));
  for (let cut = FIRST_STEP_END + 1; cut <= log.length; cut += 1) {
    const [live, cold] = [`s-live-${cut}`, `s-cold-${cut}`];
    table.ensure(sessionOf(live));
    reader.settle(live, log.slice(0, FIRST_STEP_END + 1));
    table.ensure(sessionOf(cold));
    reader.settle(cold, log.slice(0, cut));
    await settled();
    for (const event of log.slice(FIRST_STEP_END + 1, cut)) table.feed(live, event);
    const [liveView, coldView] = [live, cold].map(sessionId => table.handoffView(sessionAt(sessionId, cut)));
    assert.notEqual(liveView, null);
    assert.deepEqual(liveView.observations, coldView.observations, `observations at cut ${cut}`);
    assert.deepEqual(liveView.nodes, coldView.nodes, `surface order at cut ${cut}`);
    assert.deepEqual(ownOf(liveView, cut), ownOf(coldView, cut), `own boundary at cut ${cut}`);
  }
  const last = table.handoffView(sessionAt(`s-live-${log.length}`, log.length));
  assert.deepEqual(last.nodes, [1, 11, 5, 8, 10], 'the surface is in the model\'s order, the carrier ahead of the older tool result');
  assert.deepEqual(ownOf(last, log.length).slice(0, 4), [false, false, true, true], 'the first two events are inherited');
});

test('each session\'s entry holds the facts of its own log: events fed to two sessions alternately, the one session\'s handoff view is the log read at once of its own events and the handoff ready in one is none of the other\'s', async (t) => {
  captureStderr(t);
  const lastExpect = id => SCENARIOS.find(scenario => scenario.id === id).checkpoints.at(-1).expect;
  const logs = { 's-main': NATIVE['no-reminder'](), 's-sub': NATIVE['ready-refuses-tools']() };
  const { table, reader } = buildTable({ deliveredOf: () => false });
  for (const [sessionId, log] of Object.entries(logs)) {
    table.ensure(sessionOf(sessionId));
    reader.settle(sessionId, log.slice(0, 1));
  }
  await settled();
  const longest = Math.max(...Object.values(logs).map(log => log.length));
  for (let at = 1; at < longest; at += 1) {
    for (const sessionId of ['s-sub', 's-main']) if (at < logs[sessionId].length) table.feed(sessionId, logs[sessionId][at]);
  }
  for (const [sessionId, scenarioId] of [['s-main', 'no-reminder'], ['s-sub', 'ready-refuses-tools']]) {
    const view = table.handoffView(recordingSession({ id: sessionId, events: logs[sessionId] }));
    assert.deepEqual(view.observations, observationsOf(logs[sessionId]), `${sessionId} holds the observations of its own log`);
    assert.deepEqual(decisionsOf(view), lastExpect(scenarioId), sessionId);
  }
});

// ── The surface before a cut ─────────────────────────────────────────────────────────────────────────────────

// ── The surface view ─────────────────────────────────────────────────────────────────────────────────────────

// A composition whose watcher answers an unknown view, as the watcher of a source whose frame failed does.
const withUnknownView = composition => ({
  ...composition,
  watcher: new Proxy(composition.watcher, { get: (target, property) => (property === 'surfaceView' ? () => UNKNOWN_VIEW : Reflect.get(target, property)) }),
});

test('an entry answers its watcher\'s view only while it is live, has no frame in flight and the view is known, and a session the table lacks has none', async (t) => {
  captureStderr(t);
  const log = reusedCallIdAcrossSteps();
  const { table, reader } = buildTable({ adapt: (composition, sessionId) => (sessionId === 's-unknown' ? withUnknownView(composition) : composition) });
  assert.equal(table.surfaceView('s-lacking'), null);
  for (const id of ['s-view', 's-view-failed', 's-unknown']) table.ensure(sessionOf(id));
  assert.equal(table.surfaceView('s-view'), null, 'bootstrapping');
  reader.settle('s-view', log);
  reader.reject('s-view-failed', new Error('read refused'));
  reader.settle('s-unknown', log);
  await settled();
  const { watcher } = table.get('s-view');
  assert.equal(table.surfaceView('s-view'), watcher.surfaceView(), 'live: the watcher\'s own view');
  assert.equal(watcher.surfaceView().known, true);
  assert.equal(table.surfaceView('s-view-failed'), null, 'failed');
  assert.equal(table.surfaceView('s-unknown'), null, 'a view the watcher cannot read');
  table.dispose('s-view');
  assert.equal(table.surfaceView('s-view'), null, 'disposal drops it with the entry');
});

// One carrier behind `log`, over the node of its first user message, or over `ghost`, a node the surface does not hold; `changes` are the evidence it states.
function sealOf(log, { ghost, changes } = {}) {
  const first = log.findIndex(event => event.type === 'user/message');
  const seal = innerSealCarrier({ sourceEventSeqs: [first], startSeq: ghost ?? first, endSeq: ghost ?? first, slots: [{ seqs: [] }], changes });
  return { ...seal, seq: log.length };
}

const WITH_KIT = SURFACE_KIT === null ? { skip: 'SW_DSH_CHECKOUT is unset' } : {};
const READ_LOG = () => dshCallLog([{ name: 'read', args: { file_path: 'src/a.js' }, text: readResultText('/repo/src/a.js', ['export const a = 1;']) }]).events;
const READ_FILES = { '/repo/src/a.js': 'export const a = 1;\n' };

test('with the host\'s surface kit an entry answers the view of a log the fold reads and none for one it cannot, and measures the one it cannot as an entry with no kit does, the others over the lines the carrier states', WITH_KIT, async (t) => {
  captureStderr(t);
  const read = READ_LOG();
  const logs = { 's-readable': [...read, sealOf(read)], 's-twin': [...read, sealOf(read)], 's-unreadable': [...read, sealOf(read, { ghost: 9999 })] };
  const bare = buildTable({ workingTree: editableTree(READ_FILES).workingTree });
  const equipped = buildTable({ workingTree: editableTree(READ_FILES).workingTree, surfaceKit: SURFACE_KIT });
  for (const { table, reader } of [bare, equipped]) {
    for (const [id, log] of Object.entries(logs)) {
      table.ensure(sessionOf(id));
      reader.settle(id, log);
    }
  }
  await settled();
  for (const id of Object.keys(logs)) {
    assert.equal(bare.table.get(id).state, 'live', id);
    assert.equal(equipped.table.get(id).state, 'live', id);
    const measuredBare = bare.table.get(id).watcher.getBucketData();
    const measured = equipped.table.get(id).watcher.getBucketData();
    if (id === 's-unreadable') assert.deepEqual(measured, measuredBare, `${id}: no view, the measurement is the same`);
    else {
      assert.deepEqual(measuredBare.paths.map(({ path }) => path), ['/repo/src/a.js'], `${id}: with no kit the file the carrier drops stays held`);
      assert.deepEqual(measured.paths, [], `${id}: with the kit the carrier's restatement removes it`);
    }
  }
  assert.equal(equipped.table.surfaceView('s-readable'), equipped.table.get('s-readable').watcher.surfaceView());
  assert.equal(equipped.table.surfaceView('s-twin').known, true, 'each entry folds its own log: a session of the same table that reads the same events does not share a prefix');
  assert.equal(equipped.table.surfaceView('s-unreadable'), null);
  assert.equal(equipped.table.get('s-unreadable').watcher.surfaceView(), UNKNOWN_VIEW);
  assert.equal(bare.table.surfaceView('s-unreadable').known, true, 'a table with no kit states no unknown');
});

const TRACE_MARKER = 'SW_SURFACE_TRACE_V1';
const traceLines = lines => lines.filter(line => line.includes(TRACE_MARKER));
const traceOf = line => JSON.parse(line.slice(line.indexOf(`${TRACE_MARKER} `) + TRACE_MARKER.length + 1));

test('SW_SURFACE_TRACE_V1: a surface the fold cannot read leaves the entry live with an unknown view, and the probe names the fold as the producer once, beside the session id; with the switch off the stderr is the same lines without it', WITH_KIT, async (t) => {
  const read = READ_LOG();
  const log = [...read, sealOf(read, { ghost: 9999 })];
  const run = async (surfaceTrace) => {
    const lines = captureStderr(t);
    const { table, reader } = buildTable({ workingTree: editableTree(READ_FILES).workingTree, surfaceKit: SURFACE_KIT, surfaceTrace });
    table.ensure(sessionOf('s-fold'));
    reader.settle('s-fold', log);
    await settled();
    assert.equal(table.get('s-fold').state, 'live', 'the entry is not failed: only its view is unknown');
    assert.equal(table.surfaceView('s-fold'), null);
    return lines.splice(0);
  };
  const off = await run(false);
  const on = await run(true);
  assert.deepEqual(traceLines(off), []);
  assert.deepEqual(on.filter(line => !line.includes(TRACE_MARKER)), off, 'nothing else changes');
  assert.deepEqual(traceLines(on).map(line => traceOf(line).event), ['entry-created', 'surface-down', 'entry-live'], 'the fold that threw once, between the entry created and live');
  const line = traceLines(on)[1];
  assert.ok(line.startsWith(`s-fold [dsh-host] surface_trace: ${TRACE_MARKER} `), line);
  const fields = traceOf(line);
  assert.deepEqual({ ...fields, error: typeof fields.error, stack: typeof fields.stack, ts: typeof fields.ts }, {
    id: 's-fold', event: 'surface-down', site: 'fold', at: log.length - 1, error: 'string', stack: 'string', frame: { epoch: 0, calls: 2 }, ts: 'number',
  });
});

// A table whose second frame throws `failure` out of the symbol port when a grammar is asked for, with the probe on; the stderr lines of that frame and the table.
async function tableAtFailingFrame(t, failure) {
  const lines = captureStderr(t);
  const A = '/repo/src/a.js';
  const LINE = 'export function a() { return 1; }';
  const readOf = (path, text) => ({ name: 'read', args: { file_path: path.replace('/repo/', '') }, text: readResultText(path, [text]) });
  const B_LINE = 'export function b() { return 2; }';
  const files = { [A]: `${LINE}\n`, '/repo/src/b.js': `${B_LINE}\n` };
  const log = dshCallLog([readOf(A, LINE), readOf('/repo/src/b.js', B_LINE)]).events;
  const messages = log.flatMap((event, at) => (event.type === 'assistant/message' ? [at] : []));
  await prepareSymbolGrammars();
  const port = gatedPort();
  const { table, reader } = buildTable({ symbols: port, workingTree: editableTree(files).workingTree, surfaceTrace: true });
  const asked = port.load;
  port.load = (ext) => { if (port.broken) throw failure; return asked(ext); };
  table.ensure(sessionOf('s-grammar'));
  reader.settle('s-grammar', log.slice(0, messages[0] + 1));
  await settled();
  for (const event of log.slice(messages[0] + 1, messages[1])) table.feed('s-grammar', event);
  lines.length = 0;
  port.broken = true;
  table.feed('s-grammar', log[messages[1]]);
  await settled();
  return { table, lines };
}

test('SW_SURFACE_TRACE_V1: a frame that throws while the symbol port of the host is asked for a grammar retires the surface and then fails the entry, and the probe tells the three in that order: the surface going down at the frame, the regular diagnostic, the entry failing from live', async (t) => {
  const { table, lines } = await tableAtFailingFrame(t, new Error('the grammar did not load'));

  assert.equal(table.get('s-grammar').state, 'failed');
  assert.equal(lines.length, 3);
  const [down, regular, failed] = lines;
  assert.equal(traceOf(down).site, 'frame');
  assert.equal(traceOf(down).error, 'the grammar did not load');
  assert.equal(traceOf(down).event, 'surface-down');
  assert.deepEqual(traceOf(down).frame, { epoch: 0, calls: 2 });
  assert.equal(regular, 's-grammar [dsh-host] frame_application_failed: the grammar did not load');
  assert.ok(failed.startsWith(`s-grammar [dsh-host] surface_trace: ${TRACE_MARKER} `));
  assert.deepEqual({ ...traceOf(failed), ts: 0 }, {
    id: 's-grammar', event: 'entry-failed', from: 'live', code: 'frame_application_failed', message: 'the grammar did not load', ts: 0,
  });
});

test('SW_SURFACE_TRACE_V1: an error that cannot be put into a line (its stack throws when read) costs the probe its line and the frame nothing: the entry fails on the original error, and the probe still tells the entry failing', async (t) => {
  const failure = new Error('the grammar did not load');
  Object.defineProperty(failure, 'stack', { get() { throw new Error('the stack cannot be read'); } });
  const { table, lines } = await tableAtFailingFrame(t, failure);

  assert.equal(table.get('s-grammar').state, 'failed');
  assert.equal(table.get('s-grammar').diagnostic.message, 'the grammar did not load');
  assert.equal(lines[0], 's-grammar [dsh-host] frame_application_failed: the grammar did not load');
  assert.deepEqual(traceLines(lines).map(line => traceOf(line).event), ['entry-failed'], 'no surface-down line, the other lines unharmed');
});

// An ignorable event of a type the fold does not know, which states a replacement of the surface: the fold reads the log, the surface facts cannot read its account of a replacement that never took place.
const opaqueReplacement = (seq, at) => ({ type: 'plugin:session-watcher/opaque', seq, time: seq, data: {}, ignorable: true, surfaceOp: { op: 'replace', startSeq: at, endSeq: at } });

test('SW_SURFACE_TRACE_V1: the entry that appear rebuilds is created and turns live again, beside the entry it ended', WITH_KIT, async (t) => {
  const lines = captureStderr(t);
  const log = [...READ_LOG()];
  const { table, reader } = buildTable({ workingTree: editableTree(READ_FILES).workingTree, surfaceKit: SURFACE_KIT, surfaceTrace: true });
  table.ensure(sessionOf('s-twice'));
  reader.settle('s-twice', log);
  await settled();
  table.appear(sessionOf('s-twice'));
  reader.settle('s-twice', log);
  await settled();
  assert.deepEqual(traceLines(lines).map(line => traceOf(line).event), ['entry-created', 'entry-live', 'entry-created', 'entry-live']);
});

test('SW_SURFACE_TRACE_V1: a fold that reads but whose account the surface facts cannot translate leaves the entry live with an unknown view, and the probe names that boundary: once for a run of unknowns, again after the facts read one', WITH_KIT, async (t) => {
  const read = READ_LOG();
  const at = read.findIndex(event => event.type === 'user/message');
  const [bad1, bad2] = [read.length, read.length + 1].map(seq => opaqueReplacement(seq, at));
  const carrier = { ...sealOf(read), seq: read.length + 2 };
  const bad3 = opaqueReplacement(read.length + 3, at);
  const log = [...read, bad1, bad2, carrier, bad3];
  const lines = captureStderr(t);
  const { table, reader } = buildTable({ workingTree: editableTree(READ_FILES).workingTree, surfaceKit: SURFACE_KIT, surfaceTrace: true });
  table.ensure(sessionOf('s-facts'));
  reader.settle('s-facts', log);
  await settled();

  assert.equal(table.get('s-facts').state, 'live');
  assert.equal(table.surfaceView('s-facts'), null);
  const down = traceLines(lines).map(traceOf).filter(({ event }) => event === 'surface-down');
  assert.deepEqual(down.map(({ event, site, at: seq }) => [event, site, seq]), [['surface-down', 'facts', bad1.seq], ['surface-down', 'facts', bad3.seq]]);
  assert.match(down[0].error, /Cannot read properties of undefined/, 'the original error is carried');
  assert.equal(typeof down[0].stack, 'string');
  assert.deepEqual(down[0].frame, { epoch: 0, calls: 2 });
});

test('the read guard over the real table lets a read through while a frame waits for a grammar and records nothing, then blocks the same read once the frame has landed', async (t) => {
  captureStderr(t);
  const A = '/repo/src/a.js';
  const LINE = 'export function a() { return 1; }';
  const readA = { name: 'read', args: { file_path: 'src/a.js' }, text: readResultText(A, [LINE]) };
  const files = { [A]: `${LINE}\n`, '/repo/src/b.js': 'export function b() { return 2; }\n' };
  const readB = { name: 'read', args: { file_path: 'src/b.js' }, text: readResultText('/repo/src/b.js', ['export function b() { return 2; }']) };
  const log = dshCallLog([readA, readB]).events;
  const messages = log.flatMap((event, at) => (event.type === 'assistant/message' ? [at] : []));
  await prepareSymbolGrammars();
  const port = gatedPort();
  const tree = editableTree(files).workingTree;
  const { table, reader } = buildTable({ symbols: port, workingTree: tree });
  table.ensure(sessionOf('s-guarded'));
  reader.settle('s-guarded', log.slice(0, messages[0] + 1));
  await settled();
  for (const event of log.slice(messages[0] + 1, messages[1])) table.feed('s-guarded', event);

  const appended = [];
  const guard = createReadGuard({
    readMode: () => ({ mode: 'on' }),
    surfaceView: sessionId => table.surfaceView(sessionId),
    eventFacts: sessionId => table.eventFacts(sessionId),
    workingTree: tree,
    fsOf: () => ({ processPathFromHostPath: key => key, resolve: async mapped => ({ target: mapped }), processPath: target => target.target }),
    appendPluginRecord: (owner, type, data) => { appended.push({ type, data }); return appended.length; },
  });
  const nodes = [...table.eventFacts('s-guarded')].filter(([, fact]) => fact.step !== null).map(([seq]) => seq);
  const session = { id: 's-guarded', header: { cwd: '/repo' }, surface: { nodes }, deriveMessages: () => [] };
  // The same read of a.js, which the epoch holds, as the loop hands it on.
  const read = async (callId) => {
    const exec = { name: 'read', callId, arguments: { file_path: 'src/a.js' }, agent: { session }, signal: new AbortController().signal };
    const result = { isError: false, value: { path: A, offset: 1, lines: [{ number: 1, text: LINE }], totalLines: 1 }, content: [{ type: 'text', text: 'file text' }] };
    const decision = await guard.postExecute(exec, result, async () => ({ kind: 'accept' }));
    guard.observeResult(exec, decision.kind === 'block' ? { isError: true, content: decision.feedback } : result);
    return decision.kind;
  };
  assert.equal(await read('c-before'), 'block', 'with no frame in flight the epoch holds the line');
  assert.equal(appended.length, 1);

  table.feed('s-guarded', log[messages[1]]);
  assert.ok(port.asked.includes('.js'), 'the point of the second call waits for the grammar');
  assert.equal(await read('c-waiting'), 'accept', 'a frame is in flight: the read is let through');
  assert.equal(appended.length, 1, 'and no record is written for it');

  port.release();
  await settled();
  assert.equal(await read('c-after'), 'block', 'the frame has landed: the same read is blocked again');
  assert.deepEqual(appended.map(({ type }) => type), [READ_BLOCK_RECORD_TYPE, READ_BLOCK_RECORD_TYPE]);
});

// ── The surface of a sealed log, over the real fold ──────────────────────────────────────────────────────────

const AUTHORED = seals.restatedSession();
const [FIRST_CARRIER, SECOND_CARRIER] = AUTHORED.carriers;
const numbered = lines => lines.map((text, at) => ({ number: at + 1, text }));
const upTo = last => Array.from({ length: last }, (_, at) => at + 1);
// One answer per line of a file of `length` lines: shown, but for the lines `unshown`.
const shownBut = (length, ...unshown) => Array.from({ length }, (_, at) => !unshown.includes(at + 1));
const unshown = length => shownBut(length, ...upTo(length));

// The cuts of that log and what the surface holds and shows at each, written from what the carriers state (`restatedSession`): the first carrier keeps a.js with its third line changed, the second and third lines of b.js and none of c.js; the reads between the seals add b.js whole and c.js whole as they read; the second carrier keeps a.js as the first did, b.js whole and c.js with its first line changed.
const SEALED_A = shownBut(8, 3);
const CUTS = [{
  name: 'right after the first carrier',
  cut: FIRST_CARRIER + 1,
  held: { [seals.A]: upTo(8), [seals.B]: [2, 3] },
  shown: [[seals.A, numbered(seals.A_KEPT), shownBut(8)], [seals.A, numbered(seals.A_LINES), SEALED_A],
    [seals.B, numbered(seals.B_LINES), [false, true, true, false, false, false]], [seals.C, numbered(seals.C_LINES), unshown(4)]],
}, {
  name: 'behind the reads that follow it, before the second seal',
  cut: SECOND_CARRIER - 1,
  held: { [seals.A]: upTo(8), [seals.B]: upTo(6), [seals.C]: upTo(4) },
  shown: [[seals.A, numbered(seals.A_LINES), SEALED_A], [seals.B, numbered(seals.B_LINES), shownBut(6)],
    [seals.C, numbered(seals.C_LINES), shownBut(4)], [seals.C, numbered(seals.C_KEPT), shownBut(4, 1)]],
}, {
  name: 'right after the second carrier',
  cut: SECOND_CARRIER + 1,
  held: { [seals.A]: upTo(8), [seals.B]: upTo(6), [seals.C]: upTo(4) },
  shown: [[seals.A, numbered(seals.A_KEPT), shownBut(8)], [seals.A, numbered(seals.A_LINES), SEALED_A], [seals.B, numbered(seals.B_LINES), shownBut(6)],
    [seals.C, numbered(seals.C_KEPT), shownBut(4)], [seals.C, numbered(seals.C_LINES), shownBut(4, 1)]],
}, {
  name: 'the end of the log',
  cut: AUTHORED.events.length,
  held: { [seals.A]: upTo(8), [seals.B]: upTo(6), [seals.C]: upTo(4) },
  shown: [[seals.C, numbered(seals.C_KEPT), shownBut(4)], [seals.C, numbered(seals.C_LINES), shownBut(4, 1)]],
}];

// What a view answers of the files of the log: the held files and skills, each file's held lines, and for each probe the lines it shows.
const answersOf = (view, probes) => ({
  paths: view.heldPaths(),
  skills: view.heldSkills(),
  held: [seals.A, seals.B, seals.C].map(path => [path, view.heldOf(path)]),
  shown: probes.map(([path, lines]) => view.shownOf(path, lines)),
});

test('the surface before a cut, read through the host\'s table and composition, is the surface the live feed reached at that cut and the lines the carriers state, and with no surface kit it is neither', WITH_KIT, async (t) => {
  captureStderr(t);
  const { events } = AUTHORED;
  const workingTree = editableTree(seals.DISK).workingTree;
  const equipped = buildTable({ workingTree, surfaceKit: SURFACE_KIT });
  const bare = buildTable({ workingTree });
  for (const { table, reader } of [equipped, bare]) {
    table.ensure(sessionOf('s-whole'));
    reader.settle('s-whole', events);
  }
  await settled();
  const before = ({ table, reader }, cut) => {
    const asked = table.surfaceBefore('s-whole', cut);
    reader.settle('s-whole', events);
    return asked;
  };
  const fed = async (cut) => {
    const id = `s-fed-${cut}`;
    equipped.table.ensure(sessionOf(id));
    equipped.reader.settle(id, []);
    await settled();
    for (const event of events.slice(0, cut)) equipped.table.feed(id, event);
    return equipped.table.get(id).watcher.surfaceView();
  };

  for (const { name, cut, held, shown } of CUTS) {
    const probes = shown.map(([path, lines]) => [path, lines]);
    const answered = answersOf(await before(equipped, cut), probes);
    const live = answersOf(await fed(cut), probes);
    assert.deepEqual(answered, live, `${name}: the log before the cut and the feed up to it hold and show the same`);
    assert.deepEqual(Object.fromEntries(answered.paths), held, `${name}: the files held, by line keys`);
    assert.equal(answered.skills.size, 0, name);
    assert.deepEqual(answered.held.map(([path, lines]) => [path, lines === null ? null : lines.lines.map(({ key }) => key)]),
      [seals.A, seals.B, seals.C].map(path => [path, held[path] ?? null]), `${name}: the lines of each file`);
    assert.deepEqual(answered.shown, shown.map(([, , expected]) => expected), `${name}: what the surface shows of each probe`);
    if (cut === FIRST_CARRIER + 1) {
      const without = answersOf(await before(bare, cut), probes);
      assert.ok(without.paths.has(seals.C), 'with no surface kit the file the carrier drops is held');
      assert.notDeepEqual(without, live, 'and the cut is no longer the one the live feed reached');
    }
  }
});

test('over the real fold the readers of a sealed log answer the lines the chain of its carriers carries, whatever the reads before them held, and the tier a file is selected at is the measurement\'s', WITH_KIT, async (t) => {
  captureStderr(t);
  const { events, carriers } = AUTHORED;
  const { table, reader } = buildTable({ workingTree: editableTree(seals.DISK).workingTree, surfaceKit: SURFACE_KIT });
  table.ensure(sessionOf('s-sealed'));
  reader.settle('s-sealed', []);
  await settled();
  const { watcher } = table.get('s-sealed');
  const chainOf = (path, through) => {
    const held = foldCarried(carriers.slice(0, through).map(seq => events[seq].data.source)).paths.get(path);
    return held === undefined ? null : [...held.lines.keys()].sort((a, b) => a - b);
  };

  // The reads before the first carrier held c.js whole and b.js by its first two lines; the carrier drops the one and states the other whole.
  for (const event of events.slice(0, FIRST_CARRIER + 1)) table.feed('s-sealed', event);
  for (const [path, keys] of [[seals.A, upTo(8)], [seals.B, [2, 3]], [seals.C, null]]) {
    assert.deepEqual(watcher.getHeldLines(path), keys, `${path}: what the first carrier states`);
    assert.deepEqual(watcher.getHeldLines(path), chainOf(path, 1), `${path}: the chain's own fold`);
  }
  for (const event of events.slice(FIRST_CARRIER + 1)) table.feed('s-sealed', event);
  for (const [path, keys] of [[seals.A, upTo(8)], [seals.B, upTo(6)], [seals.C, upTo(4)]]) {
    assert.deepEqual(watcher.getHeldLines(path), keys, `${path}: what the second carrier states`);
    assert.deepEqual(watcher.getHeldLines(path), chainOf(path, 2), `${path}: the chain's own fold`);
  }
  assert.equal(watcher.getHeldLines('/repo/src/never.js'), null);
  assert.equal(watcher.getHeldLines('skill:tdd'), null);
  assert.deepEqual(watcher.selectHeldLines(seals.A, seals.DISK[seals.A]), upTo(8), 'a file at A selects every line it holds');
  watcher.applyScores({ [seals.A]: 'N' });
  assert.deepEqual(watcher.selectHeldLines(seals.A, seals.DISK[seals.A]), [], 'the tier is the measurement\'s: a file at N selects none');
});

test('a path a carrier states empty is held with no line, and where the fold cannot read a carrier the readers throw for a path and still answer null for a Skill key', WITH_KIT, async (t) => {
  captureStderr(t);
  const read = READ_LOG();
  const EMPTY = '/repo/src/empty.js';
  const A_NOW = ['export const a = 1;', 'export const b = 2;', 'export const c = 3;'];
  const view = {
    paths: new Map([
      ['/repo/src/a.js', { displayPath: 'src/a.js', read: { status: 'readable', totalLines: 3, windows: [{ offset: 1, lines: numbered(A_NOW) }] } }],
      [EMPTY, { displayPath: 'src/empty.js', read: { status: 'readable', totalLines: 0, windows: [{ offset: 1, lines: [] }] } }],
    ]),
    skills: new Map(),
  };
  const logs = { 's-empty': [...read, sealOf(read, { changes: carriedOf([], view) })], 's-unreadable': [...read, sealOf(read, { ghost: 9999 })] };
  const { table, reader } = buildTable({ workingTree: editableTree(READ_FILES).workingTree, surfaceKit: SURFACE_KIT });
  for (const [id, log] of Object.entries(logs)) {
    table.ensure(sessionOf(id));
    reader.settle(id, log);
  }
  await settled();

  const { watcher } = table.get('s-empty');
  assert.deepEqual(watcher.getHeldLines('/repo/src/a.js'), [1, 2, 3], 'the lines the carrier states, where the read held one');
  assert.deepEqual(watcher.getHeldLines(EMPTY), [], 'held, with no line');
  assert.equal(watcher.getHeldLines('/repo/src/other.js'), null);

  const { watcher: unreadable } = table.get('s-unreadable');
  assert.equal(unreadable.surfaceView(), UNKNOWN_VIEW);
  assert.throws(() => unreadable.getHeldLines('/repo/src/a.js'), /surface/);
  assert.throws(() => unreadable.selectHeldLines('/repo/src/a.js', 'x'), /surface/);
  assert.equal(unreadable.getHeldLines('skill:tdd'), null);
});

// ── The seals of the open epoch ──────────────────────────────────────────────

// A table over the authored log's session, live with nothing fed; the stand-in `sealReading` of a case reads what the watcher has measured.
async function liveSealed(options = {}) {
  const built = buildTable({ workingTree: editableTree(seals.DISK).workingTree, surfaceKit: SURFACE_KIT, ...options });
  built.table.ensure(sessionOf('s-sealed'));
  built.reader.settle('s-sealed', []);
  await settled();
  return built;
}
const pointsOf = watcher => ({ points: watcher.getHistory().length });

test('a seal is recorded once its frame has landed, with the reading of the watcher as the frame was prepared and as it landed and the calls the epoch had taken behind the carrier, and no other event records one', WITH_KIT, async (t) => {
  captureStderr(t);
  const { table } = await liveSealed({ sealReading: pointsOf });
  const counts = AUTHORED.events.map((event) => {
    table.feed('s-sealed', event);
    return table.epochProgress('s-sealed').seals.length;
  });
  assert.deepEqual([counts[FIRST_CARRIER - 1], counts[FIRST_CARRIER], counts[SECOND_CARRIER - 1], counts[SECOND_CARRIER], counts.at(-1)], [0, 1, 1, 2, 2]);
  assert.deepEqual(table.epochProgress('s-sealed').seals, [
    { calls: 3, before: { points: 3 }, after: { points: 1 } },
    { calls: 5, before: { points: 3 }, after: { points: 2 } },
  ]);

  const bare = await liveSealed();
  for (const event of AUTHORED.events.slice(0, FIRST_CARRIER + 1)) bare.table.feed('s-sealed', event);
  assert.deepEqual(bare.table.epochProgress('s-sealed').seals, [{ calls: 3, before: null, after: null }], 'a table with no reading records the seal with none');
});

test('a seal whose frame waits behind frames that wait for a grammar is recorded when it lands, its first reading that of the watcher after the frames before it', WITH_KIT, async (t) => {
  captureStderr(t);
  await prepareSymbolGrammars();
  const port = gatedPort();
  const { table } = await liveSealed({ symbols: port, sealReading: pointsOf });
  for (const event of AUTHORED.events.slice(0, FIRST_CARRIER + 2)) table.feed('s-sealed', event);
  assert.ok(port.asked.length > 0, 'the points behind wait for the grammar');
  assert.deepEqual(table.epochProgress('s-sealed').seals, [], 'out of sight until it lands, with the cut of the frames that have');
  port.release();
  await settled();
  assert.deepEqual(table.epochProgress('s-sealed').seals, [{ calls: 3, before: { points: 3 }, after: { points: 1 } }]);
});

test('a reading of a seal that throws is one line each and the seal is recorded with none: the frame lands as it would have and the entry stays live', WITH_KIT, async (t) => {
  const lines = captureStderr(t);
  const { table } = await liveSealed({ sealReading: () => { throw new Error('reading refused'); } });
  for (const event of AUTHORED.events.slice(0, FIRST_CARRIER + 1)) table.feed('s-sealed', event);
  assert.deepEqual(table.epochProgress('s-sealed').seals, [{ calls: 3, before: null, after: null }]);
  assert.equal(table.get('s-sealed').state, 'live');
  assert.equal(table.get('s-sealed').watcher.getHistory().length, 1, 'the seal was applied');
  assert.deepEqual(linesFor(lines, 's-sealed').map(({ scope, code, message }) => ({ scope, code, message })),
    [1, 2].map(() => ({ scope: 'dsh-host', code: 'seal_reading_failed', message: 'reading refused' })));
});

test('a new epoch answers none of the seals of the one before', WITH_KIT, async (t) => {
  captureStderr(t);
  const { table } = await liveSealed({ sealReading: pointsOf });
  for (const event of AUTHORED.events.slice(0, FIRST_CARRIER + 1)) table.feed('s-sealed', event);
  const { epoch } = table.epochProgress('s-sealed');
  assert.equal(table.epochProgress('s-sealed').seals.length, 1);
  table.feed('s-sealed', { ...continueCheckpoint(), seq: FIRST_CARRIER + 1 });
  const next = table.epochProgress('s-sealed');
  assert.deepEqual({ epoch: next.epoch, calls: next.calls, seals: next.seals }, { epoch: epoch + 1, calls: 0, seals: [] });
});
