// The cadence of the wallet clock through the shared SessionWatcher over the real Engine, the Rate Lamp manager and a real Store: the host's reader, the lock a Context Epoch takes at its first reliable frame, what settlement and the status read of it, and what no cadence reaches.
import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { SessionWatcher, WALLET_CADENCE_KEY } from '../lib/session-watcher.js';
import { createMeasurementEngine } from '../lib/measurement/engine.js';
import { closeStoreGlobal, getStore, initStore } from '../lib/store.js';
import { advanceRateLampToCurrent, flushPendingPersistsSync, _resetRateLampManagerForTest } from '../lib/rate-lamp-manager.js';
import { ReplayController } from '../lib/replay.js';
import { statusWireWithLedger } from '../lib/wire.js';
import { BR_AMBER, walletIntervalFor } from '../lib/bill-regret.js';
import { createRpcHandler } from '../dsh/src/rpc.js';
import { DEFAULT_WALLET_CADENCE, WALLET_CADENCES } from '../lib/wallet-cadence.js';
import { ccRig } from './helpers/attribution-fixtures.js';

// The factory a watcher takes to project the surface.
const { createSurfaceProjection } = ccRig();

let dir;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sw-cadence-'));
  initStore(join(dir, 'test.sqlite'));
  _resetRateLampManagerForTest();
});
afterEach(() => {
  _resetRateLampManagerForTest();
  closeStoreGlobal();
  rmSync(dir, { recursive: true, force: true });
});

const IDS = Object.keys(WALLET_CADENCES);
const [AGGRESSIVE, , DEFAULT, , CONSERVATIVE] = IDS;
const SCALE = id => WALLET_CADENCES[id].scale;

const step = (id, cacheRead) => ({
  type: 'step', id, model: 'model-a', timestamp: 1, usage: { input: 0, output: 1, cacheRead, cacheWrite: 0 },
});
const stockAt = k => 10_000 + 3_000 * k;

// The k-th call of the epoch, one frame; with `qualified` the input states that every call so far counts toward the budget.
// Each observation names the ordinal of its row, as a reducer gives it; the ordinals run on across the frames of a test.
let ordinal = 0;
const rowOf = observation => ({ sourceOrdinal: ordinal += 1, ...observation });
const callFrame = (k, { qualified = false } = {}) => ({
  transition: 'append', batches: [[rowOf({ records: [step(`s${k}`, stockAt(k))] })]], sourceObserved: true, captureMode: 'live',
  ...(qualified ? { qualifiedCalls: k } : {}),
});
// A Context Epoch opened at the entry `entry`, with its first call.
const epochFrame = (entry, k) => ({
  transition: 'append', batches: [[rowOf({ type: 'epoch-boundary', sourceEntryId: entry, records: [{ type: 'epoch' }] }), rowOf({ records: [step(`${entry}-${k}`, stockAt(k))] })]],
  sourceObserved: true, captureMode: 'live',
});
const laterFrame = (entry, k) => ({
  transition: 'append', batches: [[rowOf({ records: [step(`${entry}-${k}`, stockAt(k))] })]], sourceObserved: true, captureMode: 'live',
});

function newWatcher({ sessionId, read = null, store = getStore() }) {
  return new SessionWatcher({
    sessionId, sourceLocator: '/t/a.jsonl', projectId: '/proj', projectRoot: '/proj', turnNotesRoot: '/state/turn-notes',
    handoffComposition: {},
    loaderVersion: '1.0.0',
    store,
    dialogueSource: { read: async () => ({ status: 'unavailable', observations: [] }) },
    dialogueProjection: {},
    createEngine: createMeasurementEngine,
    createSurfaceProjection,
    createMeasurementProjection: () => ({
      project: observation => ({ records: observation.records, diagnostics: [] }),
      finishSegment: () => ({ diagnostics: [], artifact: null }),
    }),
    modelPolicyFor: () => ({ ctp: { ascii: 4, cjk: 2, version: 1 }, cRatio: 10, contextCapacity: 1_000_000, pricing: {} }),
    now: () => 4242,
    ...(read === null ? {} : { readWalletCadence: read }),
  });
}

// The real Store behind a wrapper that records the wallet key's traffic and fails it on request.
function countingStore({ failLoad = false, failSave = false } = {}) {
  const inner = getStore();
  const calls = { load: 0, save: 0 };
  return {
    calls, inner,
    load(sessionId, key) {
      if (key === WALLET_CADENCE_KEY) { calls.load += 1; if (failLoad) throw new Error('disk gone'); }
      return inner.load(sessionId, key);
    },
    save(sessionId, key, ...rest) {
      if (key === WALLET_CADENCE_KEY) { calls.save += 1; if (failSave) throw new Error('disk full'); }
      return inner.save(sessionId, key, ...rest);
    },
  };
}

// A reader the test moves, and the number of times the watcher has asked it.
function hostReader(initial) {
  const host = { id: initial, reads: 0, read() { host.reads += 1; return host.id; } };
  return host;
}

// The calls `from` to `to` of the epoch, each applied and then advanced; what each advance gave.
function drive(watcher, sessionId, from, to, options) {
  const trail = [];
  for (let k = from; k <= to; k += 1) {
    watcher.applyHarnessFrame(callFrame(k, options));
    trail.push(advanceRateLampToCurrent(watcher, sessionId));
  }
  return trail;
}

// A whole epoch under the host's `id` (no reader at all for null), on a session of its own.
function epochUnder(id, sessionId, calls = 24, options) {
  const host = id === null ? null : hostReader(id);
  const watcher = newWatcher({ sessionId, read: host === null ? null : () => host.read() });
  return { watcher, host, trail: drive(watcher, sessionId, 1, calls, options) };
}

const wallet = ledger => ledger.walletLapCount + ledger.walletPhase;
const clocksOf = ledger => [ledger.billProgress, ledger.billCycleCount, ledger.walletPhase, ledger.walletLapCount];
const firedSeqs = trail => trail.flatMap(({ fired }) => fired.map(({ event }) => event.seq));
const near = (actual, expected, message) => assert.ok(Math.abs(actual - expected) < 1e-9, `${message}: ${actual} is not ${expected}`);
const diagnosticsOf = trail => trail.flatMap(({ diagnostics }) => diagnostics);

test('at every cadence the phase after each call is the default\'s over the scale, the bill clock is the default\'s, and the first lap comes sooner for a scale under one and later for one over it', () => {
  const base = epochUnder(null, 'sid-base');
  const firstLapOf = trail => trail.findIndex(({ ledger }) => ledger.walletLapCount >= 1);
  assert.ok(firstLapOf(base.trail) > 0, 'precondition: the default crosses a lap inside the stream');
  for (const id of IDS) {
    const run = epochUnder(id, `sid-${id}`);
    run.trail.forEach(({ ledger }, index) => {
      near(wallet(ledger), wallet(base.trail[index].ledger) / SCALE(id), `${id}, call ${index + 1}`);
      assert.equal(ledger.billProgress, base.trail[index].ledger.billProgress, `${id}: the bill clock`);
      assert.equal(ledger.billCycleCount, base.trail[index].ledger.billCycleCount);
    });
    const first = firstLapOf(run.trail);
    if (SCALE(id) < 1) assert.ok(first >= 0 && first < firstLapOf(base.trail), `${id} reminds sooner`);
    if (SCALE(id) > 1) assert.ok(first === -1 || first > firstLapOf(base.trail), `${id} reminds later`);
    assert.equal(run.host.reads, 1, `${id}: the host is asked once`);
  }
});

test('at the default cadence every ledger and every reminder is that of a host with no reader, and a host that names no cadence of the table is the default too', () => {
  const none = epochUnder(null, 'sid-none');
  assert.ok(firedSeqs(none.trail).length >= 2, 'precondition: the stream raises reminders');
  for (const [label, id] of [['the default id', DEFAULT], ['an id of no cadence', 'F999'], ['no id', undefined]]) {
    const run = epochUnder(id, `sid-${label}`);
    assert.equal(getStore().load(`sid-${label}`, WALLET_CADENCE_KEY).cadence, DEFAULT_WALLET_CADENCE, `${label}: the record names the default`);
    assert.deepEqual(run.trail.map(({ ledger }) => ledger), none.trail.map(({ ledger }) => ledger), `${label}: the ledgers`);
    assert.deepEqual(firedSeqs(run.trail), firedSeqs(none.trail), `${label}: the reminders`);
    assert.deepEqual(diagnosticsOf(run.trail), []);
  }
});

test('a host with no reader leaves the Store\'s wallet key unread and unwritten', () => {
  const store = countingStore();
  const watcher = newWatcher({ sessionId: 'sid-no-reader', store });
  drive(watcher, 'sid-no-reader', 1, 6);
  assert.deepEqual(store.calls, { load: 0, save: 0 });
  assert.equal(store.inner.load('sid-no-reader', WALLET_CADENCE_KEY), null);
});

test('what the host sets after the epoch has locked changes nothing in it, and the next epoch locks what the host then sets', () => {
  const host = hostReader(AGGRESSIVE);
  const watcher = newWatcher({ sessionId: 'sid-lock', read: () => host.read() });
  const trail = drive(watcher, 'sid-lock', 1, 6);
  host.id = CONSERVATIVE;
  trail.push(...drive(watcher, 'sid-lock', 7, 14));
  const reference = epochUnder(AGGRESSIVE, 'sid-lock-ref', 14);
  trail.forEach(({ ledger }, index) => near(wallet(ledger), wallet(reference.trail[index].ledger), `call ${index + 1} settles at the locked cadence`));
  assert.equal(host.reads, 1);
  assert.equal(watcher.walletIntervalScale(), SCALE(AGGRESSIVE));

  watcher.applyHarnessFrame(epochFrame('e2', 1));
  const opening = advanceRateLampToCurrent(watcher, 'sid-lock');
  assert.equal(host.reads, 2, 'the new epoch asks the host once');
  assert.equal(watcher.walletIntervalScale(), SCALE(CONSERVATIVE));
  let last = opening;
  for (let k = 2; k <= 8; k += 1) { watcher.applyHarnessFrame(laterFrame('e2', k)); last = advanceRateLampToCurrent(watcher, 'sid-lock'); }
  const payload = statusWireWithLedger(watcher.getStatus(), last.ledger, watcher.walletIntervalScale());
  near(payload.rateLamp.rentMeter.backstopInterval, SCALE(CONSERVATIVE) * walletIntervalFor(payload.rateLamp.mfLocal, BR_AMBER), 'the new epoch shows its own cadence');
  assert.equal(host.reads, 2);
});

test('an epoch with no record locks at its first reliable frame to what the host sets then, and a frame that was unreliable locks nothing', () => {
  const store = countingStore();
  const host = hostReader(AGGRESSIVE);
  const watcher = newWatcher({ sessionId: 'sid-first', read: () => host.read(), store });
  const early = advanceRateLampToCurrent(watcher, 'sid-first');
  assert.equal(early.status.reliable, false, 'precondition: nothing measured yet');
  assert.deepEqual([host.reads, store.calls.load, store.calls.save], [0, 0, 0], 'an unreliable frame neither asks the host nor touches the Store');
  assert.equal(watcher.walletIntervalScale(), 1);

  host.id = CONSERVATIVE;
  watcher.applyHarnessFrame(callFrame(1));
  const first = advanceRateLampToCurrent(watcher, 'sid-first');
  assert.equal(first.status.reliable, true);
  assert.deepEqual([host.reads, store.calls.load, store.calls.save], [1, 1, 1]);
  assert.equal(watcher.walletIntervalScale(), SCALE(CONSERVATIVE), 'it locked what the host set at that frame');
  watcher.applyHarnessFrame(callFrame(2));
  advanceRateLampToCurrent(watcher, 'sid-first');
  assert.deepEqual([host.reads, store.calls.load, store.calls.save], [1, 1, 1], 'a locked epoch reads and writes nothing more');
});

test('the readers of a frame, a status and a payload, and a playback that drains one, never ask the host or touch the lock', () => {
  const store = countingStore();
  const host = hostReader(AGGRESSIVE);
  const watcher = newWatcher({ sessionId: 'sid-read', read: () => host.read(), store });
  for (let k = 1; k <= 4; k += 1) watcher.applyHarnessFrame(callFrame(k));
  watcher.getStatus();
  watcher.getBucketData();
  watcher.getHistory();
  watcher.readRateLampFrame(0);
  statusWireWithLedger(watcher.getStatus(), null, watcher.walletIntervalScale());
  assert.deepEqual([host.reads, store.calls.load, store.calls.save], [0, 0, 0]);

  const frames = [callFrame(5), callFrame(6), callFrame(7)];
  const driver = { advance: ({ limit }) => (Number.isFinite(limit) ? { ...frames.shift(), captureMode: 'replay' } : null) };
  const index = frames.map((_, position) => ({ limit: position + 1, ts: position }));
  const controller = new ReplayController(watcher, index, { speed: 100, driver });
  for (let turn = 0; turn <= index.length; turn += 1) { controller.start(); controller.pause(); }
  assert.ok(controller.ledger.walletLapCount + controller.ledger.walletPhase > 0 || controller.ledger.billProgress > 0, 'precondition: the playback drained rent');
  assert.deepEqual([host.reads, store.calls.load, store.calls.save], [0, 0, 0]);
});

test('a playback settles at the default after a manager has locked a cadence on the watcher it drains, and neither asks the host nor touches the lock', () => {
  const arm = (sessionId, read) => {
    const store = countingStore();
    const watcher = newWatcher({ sessionId, read, store });
    drive(watcher, sessionId, 1, 4);
    const before = { ...store.calls };
    const frames = Array.from({ length: 20 }, (_, position) => ({ ...callFrame(position + 5), captureMode: 'replay' }));
    const driver = { advance: ({ limit }) => (Number.isFinite(limit) ? frames.shift() : null) };
    const index = frames.map((_, position) => ({ limit: position + 1, ts: position }));
    const controller = new ReplayController(watcher, index, { speed: 100, driver });
    for (let turn = 0; turn <= index.length; turn += 1) { controller.start(); controller.pause(); }
    return { watcher, controller, store, before };
  };
  const plain = arm('sid-replay-plain', null);
  const host = hostReader(AGGRESSIVE);
  const locked = arm('sid-replay-locked', () => host.read());
  assert.equal(locked.watcher.walletIntervalScale(), SCALE(AGGRESSIVE), 'precondition: the manager locked the non-default cadence before the playback');
  assert.ok(plain.controller.ledger.walletLapCount >= 1, 'precondition: the playback crosses a lap');
  assert.deepEqual(locked.controller.ledger, plain.controller.ledger);
  assert.deepEqual(locked.store.calls, locked.before, 'the playback reads and writes no lock');
  assert.equal(host.reads, 1, 'and asks the host nothing beyond the lock the manager took');
  const served = statusWireWithLedger(plain.watcher.getStatus(), plain.controller.ledger, plain.watcher.walletIntervalScale());
  assert.equal(served.rateLamp.rentMeter.backstopInterval, walletIntervalFor(served.rateLamp.mfLocal, BR_AMBER));
});

test('a silent recomputation of the qualified prefix settles at the locked cadence, not at what the host sets by then', () => {
  const host = hostReader(AGGRESSIVE);
  const watcher = newWatcher({ sessionId: 'sid-silent', read: () => host.read() });
  const before = drive(watcher, 'sid-silent', 1, 10, { qualified: true });
  flushPendingPersistsSync();
  _resetRateLampManagerForTest();
  host.id = CONSERVATIVE;
  const [after] = drive(watcher, 'sid-silent', 11, 11, { qualified: true });
  const reference = epochUnder(AGGRESSIVE, 'sid-silent-ref', 11, { qualified: true });
  assert.deepEqual(clocksOf(after.ledger).map(Number.isFinite), [true, true, true, true]);
  near(wallet(after.ledger), wallet(reference.trail[10].ledger), 'the rebuilt budget');
  near(wallet(before.at(-1).ledger), wallet(reference.trail[9].ledger), 'and the one before it');
  assert.equal(host.reads, 1);
});

test('a watcher opened again over the same epoch, with the manager reset, reads the same cadence back from the Store and ignores the host', () => {
  const first = hostReader(AGGRESSIVE);
  const original = newWatcher({ sessionId: 'sid-reopen', read: () => first.read() });
  const settled = drive(original, 'sid-reopen', 1, 10, { qualified: true }).at(-1).ledger;
  flushPendingPersistsSync();
  _resetRateLampManagerForTest();

  const second = hostReader(CONSERVATIVE);
  const reopened = newWatcher({ sessionId: 'sid-reopen', read: () => second.read() });
  for (let k = 1; k <= 10; k += 1) reopened.applyHarnessFrame(callFrame(k, { qualified: true }));
  const rebuilt = advanceRateLampToCurrent(reopened, 'sid-reopen');
  assert.equal(second.reads, 0, 'the record is used and the host is not asked');
  assert.equal(reopened.walletIntervalScale(), SCALE(AGGRESSIVE));
  near(wallet(rebuilt.ledger), wallet(settled), 'the budget it rebuilds is the locked cadence\'s');
  const payload = statusWireWithLedger(reopened.getStatus(), rebuilt.ledger, reopened.walletIntervalScale());
  near(payload.rateLamp.rentMeter.backstopInterval, SCALE(AGGRESSIVE) * walletIntervalFor(payload.rateLamp.mfLocal, BR_AMBER), 'and so is the interval it shows');

  // Precondition: the cadence is what the two settle apart by, not a rebuild that happens to agree.
  const unlocked = newWatcher({ sessionId: 'sid-reopen-control', read: () => hostReader(CONSERVATIVE).read() });
  for (let k = 1; k <= 10; k += 1) unlocked.applyHarnessFrame(callFrame(k, { qualified: true }));
  assert.ok(Math.abs(wallet(advanceRateLampToCurrent(unlocked, 'sid-reopen-control').ledger) - wallet(settled)) > 0.1);
});

test('backstopInterval at the status exit is the wallet interval times the scale the epoch locked, and the reading with no scale is the default\'s', () => {
  for (const id of IDS) {
    const { watcher, trail } = epochUnder(id, `sid-wire-${id}`, 12);
    const { ledger } = trail.at(-1);
    const payload = statusWireWithLedger(watcher.getStatus(), ledger, watcher.walletIntervalScale());
    const { mfLocal } = payload.rateLamp;
    assert.ok(mfLocal > 0, 'precondition: the interval is finite');
    near(payload.rateLamp.rentMeter.backstopInterval, SCALE(id) * walletIntervalFor(mfLocal, BR_AMBER), id);
    assert.equal(payload.rateLamp.rentMeter.depthProgress, ledger.walletPhase, `${id}: the phase shown is the ledger's`);
    assert.equal(payload.rateLamp.rentMeter.backstopLapCount, ledger.walletLapCount);
    const bare = statusWireWithLedger(watcher.getStatus(), ledger);
    assert.equal(bare.rateLamp.rentMeter.backstopInterval, walletIntervalFor(mfLocal, BR_AMBER), `${id}: with no scale given`);
  }
});

test('the position the lamp reads, its landmarks, the history and the samples are the default\'s at every cadence', () => {
  const base = epochUnder(null, 'sid-iso-base', 14);
  const fixed = watcher => ({
    status: watcher.getStatus(), bucket: watcher.getBucketData(), history: watcher.getHistory(), samples: watcher.readRateLampFrame(0).samples,
  });
  const reference = fixed(base.watcher);
  for (const id of IDS) {
    const run = epochUnder(id, `sid-iso-${id}`, 14);
    assert.deepEqual(fixed(run.watcher), reference, id);
    assert.equal(statusWireWithLedger(run.watcher.getStatus(), run.trail.at(-1).ledger, run.watcher.walletIntervalScale()).lamp,
      statusWireWithLedger(base.watcher.getStatus(), base.trail.at(-1).ledger).lamp, `${id}: the lamp zone`);
  }
});

test('the archive of an epoch that closed is the default\'s whatever cadence it settled at', () => {
  const archiveOf = (id, sessionId) => {
    const run = epochUnder(id, sessionId, 14);
    run.watcher.applyHarnessFrame(epochFrame('e2', 1));
    return getStore().getProfileSegments(sessionId).map(({ sessionId: _own, ...row }) => row);
  };
  const reference = archiveOf(null, 'sid-arch-base');
  assert.equal(reference.length, 1, 'precondition: the closed segment is archived');
  for (const id of IDS) assert.deepEqual(archiveOf(id, `sid-arch-${id}`), reference, id);
});

test('the DSH status endpoint shows the interval at the scale the epoch locked', async () => {
  for (const id of IDS) {
    const sessionId = `sid-rpc-${id}`;
    const { watcher } = epochUnder(id, sessionId, 12);
    const handler = createRpcHandler({ table: { get: () => ({ state: 'live', watcher }) }, store: getStore(), workingTree: null });
    const reply = await handler('status', { sessionId }, new AbortController().signal, { principal: { kind: 'operator' } });
    assert.equal(reply.ok, true);
    const { rateLamp } = reply.value.payload;
    assert.ok(rateLamp.mfLocal > 0, 'precondition: the interval is finite');
    near(rateLamp.rentMeter.backstopInterval, SCALE(id) * walletIntervalFor(rateLamp.mfLocal, BR_AMBER), id);
  }
});

test('a host answer off the table is locked as the default\'s id, and a watcher opened again finds that record and does not ask the host', () => {
  for (const [label, answer] of [['undefined', undefined], ['an id of no cadence', 'F999'], ['an inherited name', 'constructor'], ['a number', 2]]) {
    const sessionId = `sid-norm-${label}`;
    drive(newWatcher({ sessionId, read: () => answer }), sessionId, 1, 3);
    assert.equal(getStore().load(sessionId, WALLET_CADENCE_KEY).cadence, DEFAULT_WALLET_CADENCE, label);
    flushPendingPersistsSync();
    _resetRateLampManagerForTest();
    const later = hostReader(AGGRESSIVE);
    const reopened = newWatcher({ sessionId, read: () => later.read() });
    drive(reopened, sessionId, 1, 3);
    assert.equal(later.reads, 0, `${label}: the record is used and the host is not asked`);
    assert.equal(reopened.walletIntervalScale(), SCALE(DEFAULT), label);
  }
});

test('a lock that cannot be read is reported once, the epoch settles at the default from that frame on, and the host is not asked, the record is not written over and the read is not retried', () => {
  const earlier = hostReader(AGGRESSIVE);
  drive(newWatcher({ sessionId: 'sid-load', read: () => earlier.read() }), 'sid-load', 1, 2);
  const kept = getStore().load('sid-load', WALLET_CADENCE_KEY);
  assert.ok(kept !== null, 'precondition: a record exists');
  _resetRateLampManagerForTest();

  const store = countingStore({ failLoad: true });
  const host = hostReader(CONSERVATIVE);
  const watcher = newWatcher({ sessionId: 'sid-load', read: () => host.read(), store });
  const trail = drive(watcher, 'sid-load', 1, 14);
  const reported = diagnosticsOf(trail);
  assert.equal(reported.length, 1, 'one diagnostic');
  assert.equal(reported[0].code, 'wallet_cadence_load_failed');
  assert.match(reported[0].message, /sid-load/);
  assert.equal(trail[0].diagnostics.length, 1, 'at the frame that locked');
  assert.deepEqual([host.reads, store.calls.load, store.calls.save], [0, 1, 0]);
  assert.deepEqual(getStore().load('sid-load', WALLET_CADENCE_KEY), kept, 'the record is as it was');
  assert.equal(watcher.walletIntervalScale(), 1);
  const reference = epochUnder(null, 'sid-load-ref', 14);
  assert.deepEqual(trail.slice(1).map(({ ledger }) => clocksOf(ledger).slice(0, 2)), reference.trail.slice(1).map(({ ledger }) => clocksOf(ledger).slice(0, 2)), 'the bill clock');
  trail.forEach(({ ledger }, index) => near(wallet(ledger), wallet(reference.trail[index].ledger), `call ${index + 1} at the default`));
});

test('a lock that cannot be written is reported once, the epoch settles at the default, and the write is not retried', () => {
  const store = countingStore({ failSave: true });
  const host = hostReader(AGGRESSIVE);
  const watcher = newWatcher({ sessionId: 'sid-save', read: () => host.read(), store });
  const trail = drive(watcher, 'sid-save', 1, 14);
  const reported = diagnosticsOf(trail);
  assert.equal(reported.length, 1);
  assert.equal(reported[0].code, 'wallet_cadence_save_failed');
  assert.match(reported[0].message, /sid-save/);
  assert.equal(trail[0].diagnostics.length, 1);
  assert.deepEqual([host.reads, store.calls.load, store.calls.save], [1, 1, 1]);
  assert.equal(getStore().load('sid-save', WALLET_CADENCE_KEY), null);
  assert.equal(watcher.walletIntervalScale(), 1);
  const reference = epochUnder(null, 'sid-save-ref', 14);
  trail.forEach(({ ledger }, index) => near(wallet(ledger), wallet(reference.trail[index].ledger), `call ${index + 1} at the default`));
});

test('a host reader that throws is the same failed lock: one diagnostic and the default', () => {
  const watcher = newWatcher({ sessionId: 'sid-throw', read: () => { throw new Error('settings unreadable'); } });
  const trail = drive(watcher, 'sid-throw', 1, 6);
  assert.deepEqual(diagnosticsOf(trail).map(({ code }) => code), ['wallet_cadence_save_failed']);
  assert.equal(watcher.walletIntervalScale(), 1);
});
