// The wallet follower through the shared SessionWatcher over the real Engine and the Rate Lamp manager: the watcher's three public operations that restamp the open segment hand their reads before and after to the host's outlet, which the test wires to the manager as a host would, and the clock then follows the restamped budget.
import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { SessionWatcher } from '../lib/session-watcher.js';
import { createMeasurementEngine } from '../lib/measurement/engine.js';
import { closeStoreGlobal, initStore } from '../lib/store.js';
import {
  advanceRateLampToCurrent, flushPendingPersistsSync, followRestampedBudget, getLiveLedger, _resetRateLampManagerForTest,
} from '../lib/rate-lamp-manager.js';
import { followWalletDebt, loadRateLampState } from '../lib/rate-lamp-store.js';
import { cadencedWalletInterval } from '../lib/wallet-cadence.js';
import { ReplayController } from '../lib/replay.js';
import { fileValuesAt } from './helpers/file-values.js';

const A = '/repo/a.js';
const B = '/repo/b.js';

let dir;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sw-follower-'));
  initStore(join(dir, 'test.sqlite'));
  _resetRateLampManagerForTest();
});
afterEach(() => {
  _resetRateLampManagerForTest();
  closeStoreGlobal();
  rmSync(dir, { recursive: true, force: true });
});

const step = (id, cacheRead) => ({
  type: 'step', id, model: 'model-a', timestamp: 1, usage: { input: 0, output: 1, cacheRead, cacheWrite: 0 },
});
const resident = (resourceKey, tokens) => ({
  type: 'effect', access: 'read', overheadTokens: 0, spentTokens: 0,
  impacts: [{ resourceKey, mutation: { kind: 'replace-fragments', fragments: [{ key: 'snapshot', tokens }] } }],
});
const POINTS = [
  [resident(A, 600), fileValuesAt({ [A]: [100, 150, 250, 300] }), step('s1', 10_000)],
  [resident(B, 500), fileValuesAt({ [B]: [120, 200, 300, 400] }), step('s2', 10_700)],
  [resident(A, 900), fileValuesAt({ [A]: [110, 150, 500, 700] }), step('s3', 11_700)],
  ...Array.from({ length: 9 }, (_, k) => [step(`s${k + 4}`, 12_400 + 800 * k)]),
];

// A host: its outlet hands each restamp to the manager while `on` holds, and records every one it is handed.
function hostOf(sessionId, on = true) {
  const host = { on, handed: [] };
  host.outlet = (restamp) => {
    host.handed.push(restamp);
    if (host.on) followRestampedBudget(sessionId, restamp);
  };
  return host;
}

function newWatcher(sessionId, { outlet = null, policy = { cRatio: 10 }, store = {}, persistResourceScores = false } = {}) {
  return new SessionWatcher({
    sessionId, sourceLocator: '/t/a.jsonl', projectId: '/proj', projectRoot: '/proj', turnNotesRoot: '/state/turn-notes',
    handoffComposition: {},
    loaderVersion: '1.0.0',
    store,
    persistResourceScores,
    dialogueSource: { read: async () => ({ status: 'unavailable', observations: [] }) },
    dialogueProjection: {},
    createEngine: createMeasurementEngine,
    createMeasurementProjection: () => ({
      project: observation => ({ records: observation.records, diagnostics: [] }),
      rewindEpoch() {},
      finishSegment: () => ({ diagnostics: [], artifact: null }),
    }),
    modelPolicyFor: () => ({ ctp: { ascii: 4, cjk: 2, version: 1 }, cRatio: policy.cRatio, contextCapacity: 1_000_000, pricing: {} }),
    now: () => 4242,
    ...(outlet === null ? {} : { onBudgetRestamp: outlet }),
  });
}

const frameOf = (records, over = {}) => ({ transition: 'append', batches: [[{ records }]], sourceObserved: true, captureMode: 'live', ...over });
const feed = (watcher, points, over) => { for (const records of points) watcher.applyHarnessFrame(frameOf(records, over)); };
const wallet = ledger => ledger.walletLapCount + ledger.walletPhase;
const debtOf = ledger => ledger.walletDebt ?? 0;
const near = (actual, expected, message, eps = 1e-12) => assert.ok(Math.abs(actual - expected) <= eps * Math.max(1, Math.abs(expected)), `${message}: ${actual} is not ${expected}`);
const clocks = ledger => [ledger.billProgress, ledger.billCycleCount, ledger.walletPhase, ledger.walletLapCount, ledger.lastAppliedFoldedCallSeq, ledger.recentStopEvents];

// What the contract owes for a restamp, from two reads the test takes itself: the laps after less the laps before, over the samples at or before `cursor` that carry an increment in both.
function owed(before, after, cursor, scale = 1) {
  const laps = frame => new Map(frame.samples.filter(each => each.seq <= cursor && each.deltaW != null).map(each => [each.seq, each.deltaW / cadencedWalletInterval(each.mf, scale)]));
  const was = laps(before);
  let sum = 0;
  for (const [seq, now] of laps(after)) if (was.has(seq)) sum += now - was.get(seq);
  return sum;
}

// The stream up to `upTo` points with the manager advanced at `consumed` and at the end; the reads around `operation` and the ledger after it.
function restampedArm({ sessionId, operation, host = hostOf(sessionId), policy, consumed = 3, upTo = 4, before: prepare = null }) {
  const watcher = newWatcher(sessionId, { outlet: host.outlet, policy });
  const start = prepare?.(watcher) ?? 0;
  feed(watcher, POINTS.slice(start, consumed));
  advanceRateLampToCurrent(watcher, sessionId);
  feed(watcher, POINTS.slice(consumed, upTo));
  const held = advanceRateLampToCurrent(watcher, sessionId).ledger;
  const before = watcher.readRateLampFrame(0);
  const result = operation(watcher);
  const after = watcher.readRateLampFrame(0);
  return { watcher, host, held, before, after, result, ledger: getLiveLedger(sessionId) };
}

// The next call settled, its sample read before the manager takes it, and the ledger it leaves.
function settleNext(watcher, sessionId, index) {
  feed(watcher, [POINTS[index]]);
  const seq = index + 1;
  const sample = watcher.readRateLampFrame(seq - 1).samples.find(each => each.seq === seq);
  return { sample, ledger: advanceRateLampToCurrent(watcher, sessionId).ledger };
}

test('a tier lowered after the budget passed its calls owes the laps it now prices them at, and the next call runs the clock ahead of native by the closed form', () => {
  const sid = 'sid-lower';
  const arm = restampedArm({ sessionId: sid, operation: w => w.applyScores({ [A]: 'N', [B]: 'N' }) });
  assert.equal(arm.result.changed, true);
  const debt = owed(arm.before, arm.after, arm.held.lastAppliedFoldedCallSeq);
  assert.ok(debt > 0, `precondition: lowering the tiers raises the rent of the calls passed (${debt})`);
  near(arm.ledger.walletDebt, debt, 'the debt');
  assert.deepEqual(clocks(arm.ledger), clocks(arm.held), 'the cursor, the clocks and the reminders stand');
  assert.equal(arm.host.handed.length, 1);

  const { sample, ledger } = settleNext(arm.watcher, sid, 4);
  const interval = cadencedWalletInterval(sample.mf, 1);
  const followed = followWalletDebt(arm.ledger.walletDebt, sample.deltaW, interval);
  near(wallet(ledger) - wallet(arm.ledger), followed.advance, 'the clock moved by the closed form');
  assert.ok(followed.advance > sample.deltaW / interval, 'faster than native');
  assert.ok(ledger.walletDebt < arm.ledger.walletDebt && ledger.walletDebt > 0, 'the debt shrinks toward zero');
});

test('a tier raised after the budget passed its calls owes negative laps, and the clock runs slower than native and never backward', () => {
  const sid = 'sid-raise';
  const arm = restampedArm({
    sessionId: sid,
    before: (w) => { feed(w, POINTS.slice(0, 2)); w.applyScores({ [A]: 'N', [B]: 'N' }); return 2; },
    operation: w => w.applyScores({ [A]: 'A', [B]: 'A' }),
  });
  const debt = owed(arm.before, arm.after, arm.held.lastAppliedFoldedCallSeq);
  assert.ok(debt < 0, `precondition: raising the tiers lowers the rent of the calls passed (${debt})`);
  near(arm.ledger.walletDebt, debt, 'the debt');
  let previous = arm.ledger;
  for (let index = 4; index < POINTS.length; index += 1) {
    const { sample, ledger } = settleNext(arm.watcher, sid, index);
    const native = sample.deltaW / cadencedWalletInterval(sample.mf, 1);
    const moved = wallet(ledger) - wallet(previous);
    assert.ok(moved >= 0 && moved < native, `call ${index + 1}: slower than native, not backward`);
    assert.ok(ledger.walletDebt > previous.walletDebt && ledger.walletDebt < 0, `call ${index + 1}: the debt rises toward zero`);
    previous = ledger;
  }
});

test('calls the budget has not reached yet are no part of the debt: they settle at their new stamps', () => {
  const sid = 'sid-ahead';
  const host = hostOf(sid);
  const watcher = newWatcher(sid, { outlet: host.outlet });
  feed(watcher, POINTS.slice(0, 3));
  advanceRateLampToCurrent(watcher, sid);
  feed(watcher, POINTS.slice(3, 6));
  const cursor = advanceRateLampToCurrent(watcher, sid).ledger.lastAppliedFoldedCallSeq;
  assert.equal(cursor, 6);
  feed(watcher, POINTS.slice(6, 8));
  const before = watcher.readRateLampFrame(0);
  watcher.applyScores({ [A]: 'N', [B]: 'N' });
  const after = watcher.readRateLampFrame(0);
  assert.notEqual(owed(before, after, 8), owed(before, after, cursor), 'precondition: the restamp moves the calls past the cursor too');
  near(getLiveLedger(sid).walletDebt, owed(before, after, cursor), 'the debt');
  const owing = getLiveLedger(sid);
  feed(watcher, [POINTS[8]]);
  const stamped = watcher.readRateLampFrame(cursor).samples;
  const ledger = advanceRateLampToCurrent(watcher, sid).ledger;
  assert.deepEqual(stamped.map(each => each.seq), [7, 8, 9]);
  let debt = owing.walletDebt;
  let moved = 0;
  for (const each of stamped) {
    const followed = followWalletDebt(debt, each.deltaW, cadencedWalletInterval(each.mf, 1));
    moved += followed.advance;
    debt = followed.debt;
  }
  near(wallet(ledger) - wallet(owing), moved, 'the calls past the cursor settle at their new stamps');
  near(ledger.walletDebt, debt, 'and pay the debt down');
});

test('a ratio override restamps through the same outlet and owes the same way', () => {
  const sid = 'sid-ratio';
  const arm = restampedArm({ sessionId: sid, operation: w => w.setRatioOverride(4) });
  assert.equal(arm.result.changed, true);
  const debt = owed(arm.before, arm.after, arm.held.lastAppliedFoldedCallSeq);
  assert.notEqual(debt, 0, 'precondition: the ratio moves the rent of the calls passed');
  near(arm.ledger.walletDebt, debt, 'the debt');
  assert.equal(arm.host.handed.length, 1);
});

test('a refresh of the read policies restamps through the same outlet and owes the same way', () => {
  const sid = 'sid-refresh';
  const policy = { cRatio: 10 };
  const arm = restampedArm({ sessionId: sid, policy, operation: (w) => { policy.cRatio = 4; return w.refreshReadPolicies(); } });
  assert.equal(arm.result.changed, true);
  const debt = owed(arm.before, arm.after, arm.held.lastAppliedFoldedCallSeq);
  assert.notEqual(debt, 0);
  near(arm.ledger.walletDebt, debt, 'the debt');
  assert.equal(arm.host.handed.length, 1);
});

test('a batch the Engine refuses, one that changes nothing, and a refresh that moves no stamp hand the outlet nothing and owe nothing', () => {
  const sid = 'sid-nothing';
  const host = hostOf(sid);
  const arm = restampedArm({ sessionId: sid, host, operation: w => w.applyScores({ '/repo/none.js': 'N' }) });
  assert.equal(arm.result.rejected.length, 1);
  assert.equal(arm.watcher.applyScores({ [A]: 'A' }).changed, false);
  assert.equal(arm.watcher.refreshReadPolicies().changed, false);
  assert.equal(host.handed.length, 0);
  assert.equal(getLiveLedger(sid), arm.held);
});

test('a score the Store refuses is a write that did not happen: the outlet is handed nothing', () => {
  const sid = 'sid-refused';
  const host = hostOf(sid);
  const store = { load: () => null, save() { throw new Error('disk full'); }, delete() {} };
  const watcher = newWatcher(sid, { outlet: host.outlet, store, persistResourceScores: true });
  feed(watcher, POINTS.slice(0, 4));
  const held = advanceRateLampToCurrent(watcher, sid).ledger;
  assert.throws(() => watcher.applyScores({ [A]: 'N' }), /disk full/);
  assert.equal(host.handed.length, 0);
  assert.equal(getLiveLedger(sid), held);
});

test('with no outlet, or with the host\'s switch off, a restamp owes nothing and every later call settles as with no follower, bit for bit', () => {
  const run = (sid, outlet) => {
    const watcher = newWatcher(sid, outlet === undefined ? {} : { outlet });
    feed(watcher, POINTS.slice(0, 4));
    advanceRateLampToCurrent(watcher, sid);
    watcher.applyScores({ [A]: 'N', [B]: 'N' });
    const trail = [];
    for (let index = 4; index < POINTS.length; index += 1) trail.push(settleNext(watcher, sid, index).ledger);
    return trail.map(({ ledgerRevision, ...rest }) => rest);
  };
  const none = run('sid-x1');
  const off = hostOf('sid-x2', false);
  const switchedOff = run('sid-x2', off.outlet);
  assert.equal(off.handed.length, 1, 'the host was handed the restamp and let it go');
  assert.deepEqual(switchedOff, none);
  assert.equal(none.every(ledger => !('walletDebt' in ledger)), true);
});

test('a debt owed while the switch was on is paid off after the host turns it off', () => {
  const sid = 'sid-off-later';
  const arm = restampedArm({ sessionId: sid, operation: w => w.applyScores({ [A]: 'N', [B]: 'N' }) });
  arm.host.on = false;
  arm.watcher.applyScores({ [A]: 'R' });
  assert.equal(arm.host.handed.length, 2);
  assert.equal(getLiveLedger(sid).walletDebt, arm.ledger.walletDebt, 'the restamp with the switch off owes nothing');
  let previous = getLiveLedger(sid);
  for (let index = 4; index < POINTS.length; index += 1) {
    const { sample, ledger } = settleNext(arm.watcher, sid, index);
    near(wallet(ledger) - wallet(previous), followWalletDebt(previous.walletDebt, sample.deltaW, cadencedWalletInterval(sample.mf, 1)).advance, `call ${index + 1}`);
    assert.ok(ledger.walletDebt < previous.walletDebt);
    previous = ledger;
  }
});

test('a restamp with no call after it reaches the store at the next flush, its cursor, clocks and reminders as they stood', () => {
  const sid = 'sid-flush';
  const arm = restampedArm({ sessionId: sid, operation: w => w.applyScores({ [A]: 'N', [B]: 'N' }) });
  flushPendingPersistsSync();
  const stored = loadRateLampState(sid);
  assert.equal(stored.walletDebt, arm.ledger.walletDebt);
  assert.deepEqual(clocks(stored), clocks(arm.held));
});

test('under a qualified count the debt covers the qualified calls the budget passed, and no call still pending', () => {
  const sid = 'sid-qualified';
  const host = hostOf(sid);
  const watcher = newWatcher(sid, { outlet: host.outlet });
  const plain = newWatcher('sid-qualified-plain');
  POINTS.slice(0, 6).forEach((records, index) => {
    watcher.applyHarnessFrame(frameOf(records, { qualifiedCalls: Math.min(index + 1, 4) }));
    plain.applyHarnessFrame(frameOf(records));
  });
  const held = advanceRateLampToCurrent(watcher, sid).ledger;
  assert.equal(held.lastAppliedFoldedCallSeq, 4, 'precondition: the budget stops at the qualified tail');
  const wholeBefore = plain.readRateLampFrame(0);
  plain.applyScores({ [A]: 'N', [B]: 'N' });
  assert.notEqual(owed(wholeBefore, plain.readRateLampFrame(0), 6), owed(wholeBefore, plain.readRateLampFrame(0), 4), 'precondition: the pending calls are restamped too');
  const before = watcher.readRateLampFrame(0);
  assert.deepEqual(before.samples.map(each => each.seq), [1, 2, 3, 4], 'precondition: the read is the qualified prefix');
  watcher.applyScores({ [A]: 'N', [B]: 'N' });
  near(getLiveLedger(sid).walletDebt, owed(before, watcher.readRateLampFrame(0), 4), 'the debt');
  near(getLiveLedger(sid).walletDebt, owed(wholeBefore, plain.readRateLampFrame(0), 4), 'the same calls as the whole stream\'s first four');
});

test('a rewind that keeps the qualified prefix owes nothing again, restores the scores past the outlet, and a call newly qualified pays the debt down', () => {
  const sid = 'sid-rewind';
  const host = hostOf(sid);
  const watcher = newWatcher(sid, { outlet: host.outlet });
  POINTS.slice(0, 6).forEach((records, index) => watcher.applyHarnessFrame(frameOf(records, { qualifiedCalls: Math.min(index + 1, 4) })));
  advanceRateLampToCurrent(watcher, sid);
  watcher.applyScores({ [A]: 'N', [B]: 'N' });
  const owing = getLiveLedger(sid);
  assert.ok(owing.walletDebt > 0);
  const revision = watcher.readRateLampFrame(0).streamRevision;
  watcher.applyHarnessFrame({ transition: 'rewind', batches: POINTS.slice(0, 6).map(records => [{ records }]), sourceObserved: true, captureMode: 'live', qualifiedCalls: 5 });
  assert.equal(watcher.readRateLampFrame(0).streamRevision, revision, 'precondition: the rewind kept the budget whole');
  assert.equal(host.handed.length, 1, 'the scores were restored without the outlet');
  const after = advanceRateLampToCurrent(watcher, sid).ledger;
  assert.equal(after.lastAppliedFoldedCallSeq, 5);
  const sample = watcher.readRateLampFrame(4).samples.find(each => each.seq === 5);
  near(wallet(after) - wallet(owing), followWalletDebt(owing.walletDebt, sample.deltaW, cadencedWalletInterval(sample.mf, 1)).advance, 'the newly qualified call');
  assert.ok(after.walletDebt < owing.walletDebt && after.walletDebt > 0);
});

test('a Source rebuild that restores the scores leaves the debt as it was, and a qualified one replaces the budget and clears it', () => {
  const sid = 'sid-rebuild';
  const host = hostOf(sid);
  const arm = restampedArm({ sessionId: sid, host, operation: w => w.applyScores({ [A]: 'N', [B]: 'N' }) });
  arm.watcher.applyHarnessFrame({ transition: 'replace', batches: POINTS.slice(0, 4).map(records => [{ records }]), sourceObserved: true, captureMode: 'live' });
  assert.equal(host.handed.length, 1, 'the restore is no restamp the outlet hears of');
  const rebuilt = advanceRateLampToCurrent(arm.watcher, sid).ledger;
  assert.equal(rebuilt.walletDebt, arm.ledger.walletDebt);

  arm.watcher.applyHarnessFrame({ transition: 'replace', batches: POINTS.slice(0, 5).map(records => [{ records }]), sourceObserved: true, captureMode: 'live', qualifiedCalls: 5 });
  assert.equal(debtOf(advanceRateLampToCurrent(arm.watcher, sid).ledger), 0, 'a silent replacement clears it');
});

test('a playback over a watcher whose host follows settles at native increments and holds no debt', () => {
  const sid = 'sid-playback';
  const host = hostOf(sid);
  const watcher = newWatcher(sid, { outlet: host.outlet });
  feed(watcher, POINTS.slice(0, 4));
  advanceRateLampToCurrent(watcher, sid);
  const frames = POINTS.slice(4).map(records => ({ ...frameOf(records), captureMode: 'replay' }));
  const driver = { advance: ({ limit }) => (Number.isFinite(limit) ? frames.shift() : null) };
  const index = frames.map((_, position) => ({ limit: position + 1, ts: position }));
  const controller = new ReplayController(watcher, index, { speed: 100, driver });
  controller.start(); controller.pause();
  watcher.applyScores({ [A]: 'N', [B]: 'N' });
  assert.ok(getLiveLedger(sid).walletDebt > 0, 'precondition: the live ledger owes');
  const drained = wallet(controller.ledger);
  controller.start(); controller.pause();
  const next = watcher.readRateLampFrame(0).samples.find(each => each.seq === 6);
  assert.equal('walletDebt' in controller.ledger, false);
  near(wallet(controller.ledger) - drained, next.deltaW / cadencedWalletInterval(next.mf, 1), 'the next call at its native increment');
});
