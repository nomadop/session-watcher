// A user's scores through the Rate Lamp manager's public frame entry: the shared SessionWatcher over the real Engine, the
// frames of a canned Projection, and the manager reading one frame at a time. A change of tier folds the open segment
// again, and the budget the manager has settled keeps what it has settled: the samples it consumed are not read again,
// and the samples it consumes later come from the new fold.
import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { SessionWatcher } from '../lib/session-watcher.js';
import { createMeasurementEngine } from '../lib/measurement/engine.js';
import { closeStoreGlobal, initStore } from '../lib/store.js';
import { advanceRateLampToCurrent, followRestampedBudget, getLiveLedger, _resetRateLampManagerForTest } from '../lib/rate-lamp-manager.js';
import { followWalletDebt } from '../lib/rate-lamp-store.js';
import { BR_AMBER, walletIntervalFor } from '../lib/bill-regret.js';
import { fileValuesAt } from './helpers/file-values.js';
import { ccRig } from './helpers/attribution-fixtures.js';

// The factory a watcher takes to project the surface.
const { createSurfaceProjection } = ccRig();

const SID = 'sid-scores-lamp';
const A = '/repo/a.js';
const B = '/repo/b.js';

let dir;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sw-scores-lamp-'));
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

// Each point is a frame the Projection hands over: A is read first, B second, A again third, and the rest read nothing.
const POINTS = [
  [resident(A, 600), fileValuesAt({ [A]: [100, 150, 250, 300] }), step('s1', 10_000)],
  [resident(B, 500), fileValuesAt({ [B]: [120, 200, 300, 400] }), step('s2', 10_700)],
  [resident(A, 900), fileValuesAt({ [A]: [110, 150, 500, 700] }), step('s3', 11_700)],
  [step('s4', 12_400)],
  [step('s5', 13_200)],
];

function newWatcher({ outlet = null } = {}) {
  return new SessionWatcher({
    sessionId: SID, sourceLocator: '/t/a.jsonl', projectId: '/proj', projectRoot: '/proj', turnNotesRoot: '/state/turn-notes',
    handoffComposition: {},
    loaderVersion: '1.0.0',
    store: {},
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
    ...(outlet === null ? {} : { onBudgetRestamp: outlet }),
  });
}

// Each observation names the ordinal of its row, as a reducer gives it; the ordinals run on across the frames of a test.
let ordinal = 0;
const rowOf = observation => ({ sourceOrdinal: ordinal += 1, ...observation });

const feed = (watcher, ...points) => {
  for (const records of points) {
    watcher.applyHarnessFrame({ transition: 'append', batches: [[rowOf({ records })]], sourceObserved: true, captureMode: 'live' });
  }
};
const total = ledger => ({
  bill: ledger.billCycleCount + ledger.billProgress,
  wallet: ledger.walletLapCount + ledger.walletPhase,
  cursor: ledger.lastAppliedFoldedCallSeq,
});
const near = (actual, expected, message) => assert.ok(Math.abs(actual - expected) < 1e-9, `${message}: ${actual} is not ${expected}`);

// The sample the fifth call is stamped with when the tiers stand from the first frame on, which nothing here reads off the
// watcher under test.
function fifthSampleFrom(tier) {
  const watcher = newWatcher();
  feed(watcher, POINTS[0].slice(0, 1));
  watcher.applyScores({ [A]: tier });
  feed(watcher, POINTS[0].slice(1), POINTS[1].slice(0, 1));
  watcher.applyScores({ [B]: tier });
  feed(watcher, POINTS[1].slice(1), POINTS[2], POINTS[3], POINTS[4]);
  return watcher.readRateLampFrame(4).samples.find(sample => sample.seq === 5);
}

test('a change of tier replays no consumed sample and settles nothing again, and the next sample advances the budget by the new fold\'s increment', () => {
  const watcher = newWatcher();
  feed(watcher, ...POINTS.slice(0, 3));
  advanceRateLampToCurrent(watcher, SID);
  feed(watcher, POINTS[3]);
  const consumed = advanceRateLampToCurrent(watcher, SID).ledger;
  const before = total(consumed);
  assert.equal(before.cursor, 4);
  const revision = watcher.readRateLampFrame(0).streamRevision;

  assert.equal(watcher.applyScores({ [A]: 'R', [B]: 'R' }).changed, true);
  assert.equal(watcher.readRateLampFrame(0).streamRevision, revision, 'a score restarts no sample stream');
  const settled = advanceRateLampToCurrent(watcher, SID).ledger;
  assert.deepEqual(total(settled), before, 'the budget keeps what it had settled');
  assert.deepEqual(
    [settled.billProgress, settled.billCycleCount, settled.walletPhase, settled.walletLapCount, settled.recentStopEvents],
    [consumed.billProgress, consumed.billCycleCount, consumed.walletPhase, consumed.walletLapCount, consumed.recentStopEvents],
  );

  feed(watcher, POINTS[4]);
  const advanced = total(advanceRateLampToCurrent(watcher, SID).ledger);
  const fromR = fifthSampleFrom('R');
  near(advanced.bill - before.bill, fromR.deltaW, 'the budget moves by the sample of the fold under the new tiers');
  near(advanced.wallet - before.wallet, fromR.deltaW / walletIntervalFor(fromR.mf, BR_AMBER), 'and the wallet by that increment at the sample\'s own fraction');
  assert.notEqual(fromR.deltaW, fifthSampleFrom('A').deltaW, 'precondition: the tiers stamp the call differently');
  assert.equal(advanced.cursor, 5);
  assert.equal(getLiveLedger(SID).lastAppliedFoldedCallSeq, 5);
});

// The test above is the host that wires no outlet; this one wires it to the manager, as a following host does.
test('with the host\'s outlet wired, a change of tier owes the laps the passed calls now cost, and the next sample advances the wallet by the followed increment', () => {
  const watcher = newWatcher({ outlet: restamp => followRestampedBudget(SID, restamp) });
  feed(watcher, ...POINTS.slice(0, 4));
  const consumed = advanceRateLampToCurrent(watcher, SID).ledger;
  const before = total(consumed);
  assert.equal(watcher.applyScores({ [A]: 'R', [B]: 'R' }).changed, true);
  const owing = getLiveLedger(SID);
  assert.ok(owing.walletDebt > 0, 'lowering the tiers owes laps');
  assert.deepEqual(total(owing), before, 'and settles nothing again');

  feed(watcher, POINTS[4]);
  const advanced = advanceRateLampToCurrent(watcher, SID).ledger;
  const fromR = fifthSampleFrom('R');
  const interval = walletIntervalFor(fromR.mf, BR_AMBER);
  near(total(advanced).bill - before.bill, fromR.deltaW, 'the bill clock does not follow');
  near(total(advanced).wallet - before.wallet, followWalletDebt(owing.walletDebt, fromR.deltaW, interval).advance, 'the wallet moves by the followed increment');
  assert.ok(total(advanced).wallet - before.wallet > fromR.deltaW / interval, 'ahead of the native increment');
});

test('a score written before the first frame is read changes what the manager reads and nothing it has consumed', () => {
  const watcher = newWatcher();
  feed(watcher, POINTS[0]);
  const first = advanceRateLampToCurrent(watcher, SID);
  assert.equal(first.status.B_default, 9_400 + 300, 'the first frame reads the baseline at A');
  watcher.applyScores({ [A]: 'N' });
  const second = advanceRateLampToCurrent(watcher, SID);
  assert.equal(second.status.B_default, 9_400, 'a score is in the status the next read gives');
  assert.deepEqual(total(second.ledger), total(first.ledger));
});

// A `replace` frame installs an Engine that holds no tier; the watcher carries over what the user wrote, measured from each
// resource's own default, so a skill's explicit A is a write and a skill left unscored stays at its default.
test('a rebuild of the segment keeps a skill the user scored at A, a file at N, and leaves an unscored skill at N', () => {
  const TDD = 'skill:tdd';
  const OTHER = 'skill:other';
  const watcher = newWatcher();
  const points = [
    [resident(TDD, 100), resident(OTHER, 50), resident(A, 600), fileValuesAt({ [A]: [100, 150, 250, 300] }), step('s1', 10_000)],
    [step('s2', 10_700)],
  ];
  const tiersOf = () => Object.fromEntries(watcher.scoreCandidates().map(({ key, tier }) => [key, tier]));
  const rebuildOver = () => {
    watcher.applyHarnessFrame({ transition: 'replace', batches: points.map(records => [rowOf({ records })]), sourceObserved: true, captureMode: 'live' });
  };
  feed(watcher, ...points);
  assert.deepEqual(tiersOf(), { [TDD]: 'N', [OTHER]: 'N', [A]: 'A' });
  const unscored = watcher.getStatus().bDefault;
  watcher.applyScores({ [TDD]: 'A', [A]: 'N' });
  assert.deepEqual(tiersOf(), { [TDD]: 'A', [OTHER]: 'N', [A]: 'N' });
  const scored = watcher.getStatus().bDefault;
  assert.notEqual(scored, unscored, 'precondition: the scores move the baseline');

  rebuildOver();

  assert.deepEqual(tiersOf(), { [TDD]: 'A', [OTHER]: 'N', [A]: 'N' });
  assert.equal(watcher.getStatus().bDefault, scored);
});
