// The wallet follower's switch reaches the watchers the host composes: a restamp of the open segment is followed by the live ledger while the resource calibration's effective value is on, read at the restamp, and the replay's composition, which is handed no outlet, follows none.
import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { applyHost } from '../dsh/src/host.js';
import { composeWatcher } from '../dsh/src/composition.js';
import { createDshSourceDriver } from '../lib/harness/dsh/source-driver.js';
import { closeStoreGlobal, initStore, openStore, closeStore } from '../lib/store.js';
import { savePricingOverride, deletePricingOverride } from '../lib/pricing-store.js';
import { cadencedWalletInterval, DEFAULT_WALLET_SCALE, WALLET_CADENCES } from '../lib/wallet-cadence.js';
import { advanceRateLampToCurrent, getLiveLedger, _resetRateLampManagerForTest } from '../lib/rate-lamp-manager.js';
import { createFakeContext, fakeSession } from './helpers/dsh-fake-context.js';
import { assistantMessage, requestHeader, sessionLog, stepEnd, stepStart, turnStart, userMessage } from './helpers/dsh-events.js';

const SKILLS_DIR = fileURLToPath(new URL('../skills/', import.meta.url));

let dir;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sw-dsh-follower-'));
  _resetRateLampManagerForTest();
});
afterEach(() => {
  _resetRateLampManagerForTest();
  closeStoreGlobal();
  rmSync(dir, { recursive: true, force: true });
});

const settled = () => new Promise(resolve => setImmediate(resolve));
// Calls whose stock grows by one step each, so each sample after the first carries an increment the price of the cache write moves.
const CALLS = 6;
const log = () => {
  const events = [turnStart(), userMessage({ text: 'go' })];
  for (let step = 1; step <= CALLS; step += 1) {
    events.push(stepStart({ step }), requestHeader(), assistantMessage({
      step, usage: { inputTokens: 0, outputTokens: 10, totalTokens: 0, cacheReadTokens: 5000 + step * 8000, cacheWriteTokens: 0 },
    }), stepEnd({ step }));
  }
  return sessionLog(events);
};
const PRICE = 40;

// The restamp these cases drive: a price saved under the session's model, which the watcher then re-reads. The saved row is the Store's, so a case that composes more than one watcher on the same Store clears it between them.
const reprice = (watcher, writePrice) => {
  savePricingOverride(watcher.getEpochModel(), { readPrice: 1, writePrice });
  return watcher.refreshReadPolicies();
};

// A host over the saved `settings`, one session whose calls the manager has read, and the watcher the host composed for it.
async function readSession(settings) {
  const session = fakeSession({ id: 's-follow' });
  const ctx = createFakeContext({ sessions: [session], readSession: async () => ({ session: {}, inheritedEventCount: 0, events: [] }) });
  const { table } = applyHost(ctx, {
    defineTool: definition => definition, storePath: join(dir, 'store.sqlite'), turnNotesRoot: join(dir, 'turn-notes'), skillsDir: SKILLS_DIR,
    readSettings: () => settings,
  });
  await settled();
  for (const event of log()) {
    ctx.emit('session/event', session, event);
    await settled();
  }
  assert.equal(getLiveLedger(session.id).lastAppliedFoldedCallSeq, CALLS, 'precondition: the manager has read every call');
  return { ctx, watcher: table.get(session.id).watcher, id: session.id };
}

const debtAfterRestamp = async (settings) => {
  const { ctx, watcher, id } = await readSession(settings);
  assert.equal(reprice(watcher, PRICE).changed, true, 'precondition: the price moved the settled calls');
  const debt = getLiveLedger(id).walletDebt;
  deletePricingOverride(watcher.getEpochModel());
  ctx.dispose();
  return debt;
};

test('a restamp is followed while the saved calibration switch is on', async () => {
  const debt = await debtAfterRestamp({ bucketScoreCalibration: true });
  assert.ok(Number.isFinite(debt) && debt !== 0, `the ledger owes the restamp (${debt})`);
});

test('a restamp is not followed while the calibration is off', async () => {
  for (const settings of [{}, { bucketScoreCalibration: false, autoHandoff: false }]) {
    assert.equal(await debtAfterRestamp(settings), undefined, JSON.stringify(settings));
    _resetRateLampManagerForTest();
  }
});

test('a restamp is followed while the auto handoff holds the calibration on over a saved switch that is off', async () => {
  const debt = await debtAfterRestamp({ bucketScoreCalibration: false, autoHandoff: true });
  assert.ok(Number.isFinite(debt) && debt !== 0, `the ledger owes the restamp (${debt})`);
});

test('the switch is read at each restamp, and a debt that was taken is kept when it turns off', async () => {
  const settings = { bucketScoreCalibration: false };
  const { ctx, watcher, id } = await readSession(settings);
  reprice(watcher, PRICE);
  assert.equal(getLiveLedger(id).walletDebt, undefined, 'a restamp made while it is off owes nothing');
  settings.bucketScoreCalibration = true;
  reprice(watcher, PRICE * 2);
  const owed = getLiveLedger(id).walletDebt;
  assert.ok(Number.isFinite(owed) && owed !== 0, 'the next restamp, with the switch on, is owed');
  settings.bucketScoreCalibration = false;
  reprice(watcher, PRICE * 3);
  assert.equal(getLiveLedger(id).walletDebt, owed, 'a restamp made after it turns off adds nothing and the debt stands');
  ctx.dispose();
});

test('a restamp is followed at the cadence the epoch locked, not the one the settings name now, nor the default', async () => {
  const settings = { bucketScoreCalibration: true, reminderCadence: 'F200' };
  const { ctx, watcher, id } = await readSession(settings);
  const locked = WALLET_CADENCES.F200.scale;
  assert.equal(watcher.walletIntervalScale(), locked, 'precondition: the epoch locked the non-default cadence');
  settings.reminderCadence = 'F050';
  const before = watcher.readRateLampFrame(0);
  assert.equal(reprice(watcher, PRICE).changed, true, 'precondition: the price moved the settled calls');
  const after = watcher.readRateLampFrame(0);
  const cursor = getLiveLedger(id).lastAppliedFoldedCallSeq;
  const owedAt = (scale) => {
    const priced = new Map(before.samples.filter(sample => sample.seq <= cursor && sample.deltaW != null).map(sample => [sample.seq, sample]));
    let owed = 0;
    for (const sample of after.samples) {
      const was = priced.get(sample.seq);
      if (was === undefined || sample.deltaW == null) continue;
      owed += sample.deltaW / cadencedWalletInterval(sample.mf, scale) - was.deltaW / cadencedWalletInterval(was.mf, scale);
    }
    return owed;
  };
  const expected = owedAt(locked);
  const atDefault = owedAt(DEFAULT_WALLET_SCALE);
  assert.ok(Math.abs(expected - atDefault) > 1e-6 * Math.abs(expected), `precondition: the locked and the default cadence owe differently (${expected} vs ${atDefault})`);
  assert.ok(Math.abs(getLiveLedger(id).walletDebt - expected) <= 1e-9 * Math.abs(expected), `the ledger owes ${expected} at the locked cadence, not ${getLiveLedger(id).walletDebt}`);
  ctx.dispose();
});

test('the composition the replay route makes, handed no outlet, hands a restamp to nobody, and one handed an outlet hands it the reads around the restamp', () => {
  initStore(join(dir, 'pricing.sqlite'));
  const store = openStore(join(dir, 'composition.sqlite'));
  try {
    const events = log();
    const compose = onBudgetRestamp => {
      const { watcher } = composeWatcher({
        sessionId: 's-composed', cwd: '/repo', store, turnNotesRoot: join(dir, 'turn-notes'),
        readSession: async () => ({ session: {}, inheritedEventCount: 0, events }), cacheTtl: () => null, ...(onBudgetRestamp === undefined ? {} : { onBudgetRestamp }),
      });
      const driver = createDshSourceDriver({ sessionId: 's-composed', onDiagnostics: () => {} });
      watcher.applyHarnessFrame(driver.install([]));
      driver.drain();
      for (const event of events) {
        const frame = driver.feed(event);
        if (frame !== null) watcher.applyHarnessFrame(frame);
      }
      advanceRateLampToCurrent(watcher, 's-composed');
      return watcher;
    };

    const composed = compose();
    reprice(composed, PRICE);
    assert.equal(getLiveLedger('s-composed').walletDebt, undefined, 'a composition with no outlet records no debt');
    deletePricingOverride(composed.getEpochModel());

    _resetRateLampManagerForTest();
    const handed = [];
    reprice(compose(restamp => handed.push(restamp)), PRICE);
    assert.equal(handed.length, 1);
    const [{ before, after, scale }] = handed;
    assert.deepEqual([typeof scale, before.samples.length, after.samples.length], ['number', CALLS, CALLS]);
    assert.notDeepEqual(before.samples.map(sample => sample.deltaW), after.samples.map(sample => sample.deltaW), 'the two reads straddle the restamp');
  } finally {
    closeStore(store);
  }
});
