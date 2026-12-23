// The session table (`lib/session-table.js`) over fake drivers, one that pushes and one that pulls, and a fake watcher: the three verbs, the order of a session's identity facts, the queue and the first read, and the one frame path both drivers take.
import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createSessionTable } from '../lib/session-table.js';
import { initStore, closeStoreGlobal } from '../lib/store.js';
import { getLiveLedger, _resetRateLampManagerForTest } from '../lib/rate-lamp-manager.js';
import { DEFAULT_WALLET_SCALE } from '../lib/wallet-cadence.js';

let dir;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sw-session-table-'));
  initStore(join(dir, 'store.sqlite'));
  _resetRateLampManagerForTest();
});

afterEach(() => {
  _resetRateLampManagerForTest();
  closeStoreGlobal();
  rmSync(dir, { recursive: true, force: true });
});

const settled = () => new Promise(resolve => setImmediate(resolve));

// Whether `promise` has settled by the next macrotask.
async function isSettled(promise) {
  let done = false;
  promise.then(() => { done = true; }, () => { done = true; });
  await settled();
  return done;
}

const signal = () => new AbortController().signal;

// The rent a sample carries integrates into the wallet clock; a large one fires a reminder.
const sampleOf = (seq, rent) => ({
  seq, turnSeq: 1, reliable: true, L_read: 1000, deltaW: rent, mf: 0.5, position: { u: 1, br: 0.1, mf: 0.5, bDefault: 100 },
});

/**
 * A watcher over scripted frames `{ name, rent?, changed?, wait?, broken? }`: each committed frame adds one sample of `rent`, so the Rate Lamp integrates it from the second on. `calls` records what the table asked of it.
 */
function fakeWatcher({ closeThrows = false } = {}) {
  const calls = [];
  const samples = [];
  return {
    calls,
    prepareHarnessFrame(frame) {
      calls.push(`prepare ${frame.name}`);
      if (frame.broken) throw new Error(`frame ${frame.name} broke`);
      return {
        wait: frame.wait ?? null,
        commit() {
          calls.push(`commit ${frame.name}`);
          samples.push(sampleOf(samples.length + 1, frame.rent ?? 0));
          return { changed: frame.changed ?? true, diagnostics: [] };
        },
      };
    },
    closeCurrentSegment() {
      calls.push('close');
      if (closeThrows) throw new Error('archive broke');
      return { diagnostics: [] };
    },
    lockWalletCadence: () => ({ scale: DEFAULT_WALLET_SCALE, diagnostics: [] }),
    readRateLampFrame: cursor => ({
      status: { reliable: true }, streamRevision: 1, foldedCallSeq: samples.length, turnSeq: 1, progress: { segment: 0 },
      samples: samples.filter(sample => sample.seq > cursor),
    }),
  };
}

// A driver the host pushes events into: `install` answers the snapshot's last frame, and the events fed before `drain` are its to answer then.
function pushDriver() {
  const calls = [];
  const queued = [];
  let drained = false;
  return {
    calls,
    install(events) {
      calls.push('install');
      return events.at(-1)?.frame ?? { name: 'empty', changed: false };
    },
    feed(event) {
      calls.push(`feed ${event.frame.name}`);
      if (drained) return event.frame;
      queued.push(event.frame);
      return null;
    },
    drain() {
      calls.push('drain');
      drained = true;
      return queued.splice(0);
    },
  };
}

// A driver the table pulls from: each `advance` takes the next of `reads`, a null for a Source that cannot be read yet or has nothing new.
function pullDriver(reads) {
  const calls = [];
  return {
    calls,
    advance(options) {
      calls.push(options);
      return reads.shift() ?? null;
    },
  };
}

const eventOf = (name, frame = {}) => ({ type: name, frame: { name, ...frame } });

// A frame that waits until `release()`.
function gated(name, frame = {}) {
  const { promise, resolve } = Promise.withResolvers();
  return { frame: { name, wait: promise, ...frame }, release: resolve };
}

/**
 * A table over fakes. A session is `{ id }` for a driver that pushes, `{ id, reads }` for one that pulls, `closeThrows` for a watcher whose archival throws, `warm` a promise the install waits for. `opened` holds every opening by session id, `snapshots` the reads of each session in order.
 */
function build() {
  const diagnostics = [];
  const reminders = [];
  const changes = [];
  const opened = new Map();
  const snapshots = new Map();
  const table = createSessionTable({
    open: (session) => {
      const opening = {
        watcher: fakeWatcher(session), driver: session.reads === undefined ? pushDriver() : pullDriver(session.reads),
        view: { opening: (opened.get(session.id)?.length ?? 0) + 1 },
        beforeInstall: () => session.warm,
      };
      opened.set(session.id, [...(opened.get(session.id) ?? []), opening]);
      return opening;
    },
    readSnapshot: (sessionId) => {
      const read = Promise.withResolvers();
      snapshots.set(sessionId, [...(snapshots.get(sessionId) ?? []), read]);
      return read.promise;
    },
    diagnosticOf: (code, error) => ({ code, message: error instanceof Error ? error.message : String(error) }),
    writeDiagnostic: (sessionId, diagnostic) => diagnostics.push({ sessionId, ...diagnostic }),
    onWalletReminders: (sessionId, fired) => reminders.push({ sessionId, laps: fired.map(({ event }) => event.billCount) }),
  });
  table.onChange((sessionId, change) => changes.push([sessionId, change.changed]));
  const openingOf = (sessionId, at = -1) => opened.get(sessionId).at(at);
  const snapshot = (sessionId, events = [], at = -1) => snapshots.get(sessionId).at(at).resolve({ events });
  return { table, diagnostics, reminders, changes, opened, snapshots, openingOf, snapshot };
}

// A live push entry whose Rate Lamp has anchored.
async function livePush(built, session) {
  built.table.ensure(session);
  built.snapshot(session.id, [eventOf('start')]);
  await settled();
}

const recorded = (table, sessionId) => {
  const records = [];
  table.recordReminders(sessionId, record => records.push(record));
  return records;
};

// ── The verbs ────────────────────────────────────────────────────────────────

test('dispose waits for the frame that waits for its grammar and the one behind it, which lands after it, archives what they landed and settles once the entry is removed', async () => {
  const built = build();
  const { table, openingOf } = built;
  await livePush(built, { id: 's' });
  const waiting = gated('e1');
  table.feed('s', { type: 'e1', frame: waiting.frame });
  table.feed('s', eventOf('e2'));
  const disposal = table.dispose('s');
  const { calls } = openingOf('s').watcher;

  assert.equal(await isSettled(disposal), false, 'the disposal waits');
  assert.deepEqual(calls, ['prepare start', 'commit start', 'prepare e1'], 'the frame behind waits for the one ahead');
  assert.equal(table.get('s').state, 'live');

  waiting.release();
  await disposal;
  assert.deepEqual(calls.slice(3), ['commit e1', 'prepare e2', 'commit e2', 'close']);
  assert.deepEqual(table.get('s'), { state: 'unobserved' });
  assert.equal(getLiveLedger('s'), null);
});

test('a push entry disposed while bootstrapping archives once its snapshot installs and is removed then, the promise settling after', async () => {
  const built = build();
  const { table, openingOf, snapshot } = built;
  table.ensure({ id: 's' });
  const disposal = table.dispose('s');
  assert.equal(await isSettled(disposal), false, 'the snapshot read settles first');
  assert.deepEqual(table.get('s'), { state: 'bootstrapping' });

  snapshot('s', [eventOf('start')]);
  await disposal;
  assert.deepEqual(openingOf('s').watcher.calls, ['prepare start', 'commit start', 'close']);
  assert.deepEqual(table.get('s'), { state: 'unobserved' });
});

test('a pull entry whose Source cannot be read yet is removed by dispose at once, with no read waited for and nothing archived', async () => {
  const built = build();
  const { table, openingOf } = built;
  table.ensure({ id: 's', reads: [null, { name: 'late' }] });
  table.pump('s');
  assert.deepEqual(table.get('s'), { state: 'bootstrapping' });

  const disposal = table.dispose('s');
  assert.deepEqual(table.get('s'), { state: 'unobserved' });
  await disposal;
  assert.deepEqual(openingOf('s').watcher.calls, []);
  assert.equal(openingOf('s').driver.calls.length, 1, 'no further read');
});

test('a pull entry disposed while its first frame waits archives it once it lands and is never live', async () => {
  const built = build();
  const { table, openingOf, changes } = built;
  const waiting = gated('start');
  table.ensure({ id: 's', reads: [waiting.frame] });
  table.pump('s');
  const live = table.waitLive('s', signal());
  const disposal = table.dispose('s');
  assert.equal(table.pump('s'), undefined, 'a disposed entry reads nothing more');
  assert.equal(await isSettled(disposal), false);

  waiting.release();
  await assert.rejects(live, /session s has no watcher/);
  await disposal;
  assert.deepEqual(openingOf('s').watcher.calls, ['prepare start', 'commit start', 'close']);
  assert.equal(openingOf('s').driver.calls.length, 1);
  assert.deepEqual(changes, [['s', false]], 'the removal alone is announced');
});

test('appear drops the entry without archiving it, releases its Rate Lamp session and builds a fresh one from the log, which takes the waiters', async () => {
  const built = build();
  const { table, openingOf, snapshot } = built;
  await livePush(built, { id: 'live' });
  assert.notEqual(getLiveLedger('live'), null);
  table.appear({ id: 'live' });
  assert.equal(getLiveLedger('live'), null);
  assert.deepEqual(table.get('live'), { state: 'bootstrapping' });
  assert.ok(!openingOf('live', 0).watcher.calls.includes('close'));

  table.ensure({ id: 's' });
  const waiting = table.waitLive('s', signal());
  table.appear({ id: 's' });
  snapshot('s', [eventOf('start')]);
  const view = await waiting;
  assert.equal(view.watcher, openingOf('s').watcher);
  assert.equal(view.opening, 2, 'the live view carries the fresh opening\'s fields');
});

test('disposeAll ends every entry at once: a live one archives as of the frames landed, a bootstrapping one is removed, pending disposals settle, and ensure and appear throw after it', async () => {
  const built = build();
  const { table, openingOf } = built;
  await livePush(built, { id: 's' });
  const waiting = gated('e1');
  table.feed('s', { type: 'e1', frame: waiting.frame });
  const disposal = table.dispose('s');
  table.ensure({ id: 'boot' });

  table.disposeAll();
  assert.deepEqual(openingOf('s').watcher.calls, ['prepare start', 'commit start', 'prepare e1', 'close'], 'archived without the frame in flight');
  assert.deepEqual(table.get('s'), { state: 'unobserved' });
  assert.deepEqual(table.get('boot'), { state: 'unobserved' });
  assert.deepEqual(openingOf('boot').watcher.calls, []);
  await disposal;

  assert.throws(() => table.ensure({ id: 'late' }), /closed/);
  assert.throws(() => table.appear({ id: 'late' }), /closed/);
  waiting.release();
  await settled();
  assert.ok(!openingOf('s').watcher.calls.includes('commit e1'), 'the frame that waited applies nothing');
});

test('an archival that throws still removes the entry and releases its Rate Lamp session, and the disposal rejects with the error, which the table does not write', async () => {
  const built = build();
  const { table, diagnostics } = built;
  await livePush(built, { id: 'now', closeThrows: true });
  const refused = table.dispose('now');
  assert.deepEqual(table.get('now'), { state: 'unobserved' });
  assert.equal(getLiveLedger('now'), null);
  await assert.rejects(refused, /archive broke/);

  await livePush(built, { id: 'behind', closeThrows: true });
  const waiting = gated('e1');
  table.feed('behind', { type: 'e1', frame: waiting.frame });
  const later = table.dispose('behind');
  waiting.release();
  await assert.rejects(later, /archive broke/);
  assert.deepEqual(table.get('behind'), { state: 'unobserved' });
  assert.equal(getLiveLedger('behind'), null);

  table.ensure({ id: 'boot', closeThrows: true });
  const booting = table.dispose('boot');
  built.snapshot('boot', [eventOf('start')]);
  await assert.rejects(booting, /archive broke/);
  assert.deepEqual(table.get('boot'), { state: 'unobserved' });
  assert.deepEqual(diagnostics, []);
});

// ── The order of identity facts ─────────────────────────────────────────────

test('a repeated ensure is a no-op: the session is opened once and the entry stays', async () => {
  const built = build();
  const { table, opened } = built;
  await livePush(built, { id: 's' });
  const { watcher } = table.get('s');
  table.ensure({ id: 's' });
  assert.equal(opened.get('s').length, 1);
  assert.equal(table.get('s').watcher, watcher);
});

test('a repeated dispose and a dispose of a session the table lacks are no-ops: nothing throws, nothing is archived twice and no ledger moves', async () => {
  const built = build();
  const { table, openingOf, diagnostics } = built;
  await livePush(built, { id: 's' });
  await livePush(built, { id: 'other' });
  const waiting = gated('e1');
  table.feed('s', { type: 'e1', frame: waiting.frame });
  const first = table.dispose('s');
  const second = table.dispose('s');
  assert.equal(await isSettled(second), false, 'a repeat settles once the entry is removed, not before');
  waiting.release();
  await first;
  await second;

  const ledger = getLiveLedger('other');
  await table.dispose('s');
  await table.dispose('never');
  assert.equal(openingOf('s').watcher.calls.filter(call => call === 'close').length, 1);
  assert.equal(getLiveLedger('other'), ledger);
  assert.deepEqual(diagnostics, []);
});

test('an ensure after a disposal has settled builds a new entry over the same id', async () => {
  const built = build();
  const { table, opened, openingOf } = built;
  await livePush(built, { id: 's' });
  await table.dispose('s');
  await livePush(built, { id: 's' });
  assert.equal(opened.get('s').length, 2);
  assert.equal(table.get('s').watcher, openingOf('s').watcher);
  assert.deepEqual(openingOf('s').watcher.calls, ['prepare start', 'commit start'], 'the new entry reads its own log alone');
});

test('a late completion of an entry that appear ended writes, reports and announces nothing to the entry that stands, and settles none of its waiters', async () => {
  const built = build();
  const { table, openingOf, snapshots, changes, diagnostics } = built;

  // the snapshot read of the ended entry settles, and another of it rejects, after the new entry is planted
  table.ensure({ id: 'read' });
  table.ensure({ id: 'refused' });
  table.appear({ id: 'read' });
  table.appear({ id: 'refused' });
  const waiter = table.waitLive('read', signal());
  changes.length = 0;
  snapshots.get('read')[0].resolve({ events: [eventOf('start')] });
  snapshots.get('refused')[0].reject(new Error('the stale read failed'));
  await settled();
  assert.deepEqual(openingOf('read', 0).watcher.calls, []);
  assert.deepEqual(table.get('refused'), { state: 'bootstrapping' });
  assert.equal(await isSettled(waiter), false);
  assert.deepEqual(changes, []);

  // the wait ahead of the ended entry's install fails once the new entry is live
  const warm = Promise.withResolvers();
  table.ensure({ id: 'warm', warm: warm.promise });
  built.snapshot('warm', [eventOf('start')]);
  await settled();
  table.appear({ id: 'warm' });
  built.snapshot('warm', [eventOf('start')]);
  await settled();
  const ledger = getLiveLedger('warm');
  changes.length = 0;
  warm.reject(new Error('the stale wait failed'));
  await settled();
  assert.equal(table.get('warm').state, 'live');
  assert.equal(getLiveLedger('warm'), ledger);
  assert.notEqual(ledger, null);
  assert.deepEqual(changes, []);

  // a frame of the ended entry waits for its grammar, and lands nowhere
  await livePush(built, { id: 'frame' });
  const waiting = gated('e1');
  table.feed('frame', { type: 'e1', frame: waiting.frame });
  table.appear({ id: 'frame' });
  changes.length = 0;
  waiting.release();
  await settled();
  assert.deepEqual(openingOf('frame', 0).watcher.calls, ['prepare start', 'commit start', 'prepare e1']);
  assert.deepEqual(table.get('frame'), { state: 'bootstrapping' });
  assert.deepEqual(changes, []);
  assert.equal(getLiveLedger('frame'), null);
  assert.deepEqual(diagnostics, []);
});

// ── The queue and the first read ────────────────────────────────────────────

test('the events pushed while bootstrapping wait in order and reach the driver after its install, ahead of its drain', async () => {
  const built = build();
  const { table, openingOf, snapshot } = built;
  table.ensure({ id: 's' });
  table.feed('s', eventOf('e1'));
  table.feed('s', eventOf('e2'));
  assert.deepEqual(openingOf('s').driver.calls, []);

  snapshot('s', [eventOf('start')]);
  await settled();
  assert.deepEqual(openingOf('s').driver.calls, ['install', 'feed e1', 'feed e2', 'drain']);
  assert.deepEqual(openingOf('s').watcher.calls, ['prepare start', 'commit start', 'prepare e1', 'commit e1', 'prepare e2', 'commit e2']);
});

test('a pull entry whose driver answers null stays bootstrapping, not failed, and turns live at the first frame a later pump reads: a replay while bootstrapping, live after, up to the limit handed', async () => {
  const built = build();
  const { table, openingOf, diagnostics } = built;
  table.ensure({ id: 's', reads: [null, { name: 'start' }, { name: 'e1' }] });
  table.pump('s');
  assert.deepEqual(table.get('s'), { state: 'bootstrapping' });
  table.pump('s');
  assert.equal(table.get('s').state, 'live');
  table.pump('s', { limit: 42 });
  assert.deepEqual(openingOf('s').driver.calls, [
    { captureMode: 'replay', limit: undefined }, { captureMode: 'replay', limit: undefined }, { captureMode: 'live', limit: 42 },
  ]);
  assert.deepEqual(openingOf('s').watcher.calls, ['prepare start', 'commit start', 'prepare e1', 'commit e1']);
  assert.deepEqual(diagnostics, []);
});

test('a pump while a frame waits reads nothing and answers the promise of its landing', async () => {
  const built = build();
  const { table, openingOf } = built;
  const waiting = gated('start');
  table.ensure({ id: 's', reads: [waiting.frame, { name: 'e1' }] });
  const first = table.pump('s');
  const second = table.pump('s');
  assert.equal(openingOf('s').driver.calls.length, 1);
  waiting.release();
  await first;
  await second;
  assert.equal(table.get('s').state, 'live');
  table.pump('s');
  assert.deepEqual(openingOf('s').driver.calls.map(({ captureMode }) => captureMode), ['replay', 'live']);
});

// ── The one frame path ──────────────────────────────────────────────────────

test('the same frames pushed and pulled take the same path: the watcher is asked the same, the listeners hear the session with whether the reading changed, and the Rate Lamp and the reminder queue come out alike', async () => {
  const built = build();
  const { table, openingOf, changes, reminders, snapshot } = built;
  const frames = () => [{ name: 'start' }, { name: 'e1', rent: 5 }, { name: 'e2', changed: false }, { name: 'e3', rent: 5 }];
  const [start, ...rest] = frames();

  table.ensure({ id: 'push' });
  snapshot('push', [{ frame: start }]);
  await settled();
  for (const frame of rest) table.feed('push', { frame });

  table.ensure({ id: 'pull', reads: frames() });
  for (let at = 0; at < frames().length; at += 1) table.pump('pull');

  const of = (list, id) => list.filter(([sessionId]) => sessionId === id).map(([, changed]) => changed);
  assert.deepEqual(openingOf('pull').watcher.calls, openingOf('push').watcher.calls);
  assert.deepEqual(of(changes, 'pull'), of(changes, 'push'));
  assert.deepEqual(of(changes, 'push'), [true, true, false, true]);
  assert.deepEqual(getLiveLedger('pull'), getLiveLedger('push'));
  const laps = id => reminders.filter(each => each.sessionId === id).map(each => each.laps);
  assert.ok(laps('push').length > 0, 'precondition: a reminder fired');
  assert.deepEqual(laps('pull'), laps('push'));
  const records = recorded(table, 'push');
  assert.ok(records.length > 0);
  assert.deepEqual(recorded(table, 'pull'), records);
  assert.deepEqual(recorded(table, 'push'), [], 'a record leaves the queue once appended');
});

test('a frame that throws fails the entry, pushed or pulled: one diagnostic, the Rate Lamp session released and the waiters rejected', async () => {
  const built = build();
  const { table, diagnostics, snapshot } = built;
  await livePush(built, { id: 'push' });
  table.feed('push', eventOf('e1', { broken: true }));

  table.ensure({ id: 'pull', reads: [{ name: 'start' }, { name: 'e1', broken: true }] });
  table.pump('pull');
  assert.notEqual(getLiveLedger('pull'), null);
  table.pump('pull');

  for (const id of ['push', 'pull']) {
    const failure = { code: 'frame_application_failed', message: 'frame e1 broke' };
    assert.deepEqual(table.get(id), { state: 'failed', diagnostic: failure }, id);
    assert.equal(getLiveLedger(id), null, id);
    assert.deepEqual(diagnostics.filter(each => each.sessionId === id), [{ sessionId: id, ...failure }], id);
  }

  table.ensure({ id: 'boot' });
  const waiting = table.waitLive('boot', signal());
  snapshot('boot', [eventOf('start', { broken: true })]);
  await assert.rejects(waiting, /frame start broke/);
  assert.equal(table.get('boot').state, 'failed');
});
