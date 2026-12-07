// The Rate Lamp manager's follower entry (`followRestampedBudget`): what a restamp of the samples a ledger has passed adds to its wallet debt, the ledgers it leaves alone, and the paths that keep, clear or start the debt the way they keep, clear or start the four clocks. Frames come from a source with the real `readRateLampFrame`'s shape over an isolated store.
import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { closeStoreGlobal, initStore } from '../lib/store.js';
import {
  advanceRateLampToCurrent, flushPendingPersistsSync, followRestampedBudget, getLiveLedger, _resetRateLampManagerForTest,
} from '../lib/rate-lamp-manager.js';
import { loadRateLampState, saveRateLampState, stateKeyForStatus, freshLedger } from '../lib/rate-lamp-store.js';
import { cadencedWalletInterval } from '../lib/wallet-cadence.js';

const SID = 'sid-follower';
const MF = 0.4;
const SCALE = 2 / 3;
const I = cadencedWalletInterval(MF, SCALE);

let dir;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sw-rl-follower-'));
  initStore(join(dir, 'test.sqlite'));
  _resetRateLampManagerForTest();
});
afterEach(() => {
  _resetRateLampManagerForTest();
  closeStoreGlobal();
  rmSync(dir, { recursive: true, force: true });
});

const sample = (seq, deltaW, mf = MF) => ({ seq, reliable: true, deltaW, mf, L_read: 100_000 + seq, turnSeq: 1 });

// A frame source the test moves: `samples` are what the Engine stamps now, `reliable` whether the frame is, `tail` its cursor.
function source({ samples, reliable = true, streamRevision = 1, qualified = false, segment = 0 }) {
  const src = {
    samples, reliable, streamRevision, qualified, segment, tail: null,
    lockWalletCadence: () => ({ scale: SCALE, diagnostics: [] }),
    readRateLampFrame(sinceFoldedSeq) {
      const visible = src.tail === null ? src.samples : src.samples.filter(each => each.seq <= src.tail);
      return {
        status: src.reliable ? { reliable: true, C_RATIO: 10, mfLocal: MF, B_default: 250_000, bDefault: 250_000 } : { reliable: false, unavailableReason: 'insufficient_data' },
        progress: { segment: src.segment, measuredCalls: visible.length, sinceFoldedSeq },
        samples: visible.filter(each => each.seq > sinceFoldedSeq).map(each => (src.reliable ? each : { seq: each.seq, reliable: false, turnSeq: 1, L_read: each.L_read, unavailableReason: 'insufficient_data' })),
        turnSeq: 1,
        foldedCallSeq: visible.at(-1)?.seq ?? 0,
        streamRevision: src.streamRevision,
        ...(src.qualified ? { qualified: true } : {}),
      };
    },
  };
  return src;
}

const advance = src => advanceRateLampToCurrent(src, SID).ledger;
// A restamp as the watcher hands it over: a whole read before, the stamps moved, a whole read after.
function restamp(src, stamps) {
  const before = src.readRateLampFrame(0);
  src.samples = src.samples.map(each => (each.seq in stamps ? { ...each, deltaW: stamps[each.seq] } : each));
  const after = src.readRateLampFrame(0);
  followRestampedBudget(SID, { before, after, scale: SCALE });
}
const untouched = ledger => [ledger.billProgress, ledger.billCycleCount, ledger.walletPhase, ledger.walletLapCount, ledger.lastAppliedFoldedCallSeq, ledger.currentTurnSeq, ledger.recentStopEvents];

test('a restamp adds, for the samples at or before the cursor, the laps after it less the laps before it, and moves nothing else', () => {
  const src = source({ samples: [sample(1, null), sample(2, 0.3), sample(3, 0.5)] });
  advance(src);
  src.samples.push(sample(4, 0.2));
  const held = getLiveLedger(SID);
  assert.equal(held.lastAppliedFoldedCallSeq, 3);
  restamp(src, { 2: 0.6, 3: 0.4, 4: 0.9 });
  const ledger = getLiveLedger(SID);
  assert.equal(ledger.walletDebt, (0.6 / I - 0.3 / I) + (0.4 / I - 0.5 / I));
  assert.deepEqual(untouched(ledger), untouched(held));
  assert.equal(ledger.ledgerRevision, held.ledgerRevision + 1);
  const second = getLiveLedger(SID).walletDebt;
  restamp(src, { 2: 0.3 });
  assert.equal(getLiveLedger(SID).walletDebt, second + (0.3 / I - 0.6 / I), 'a second restamp adds its own difference');
});

test('a sample with an increment on one side only counts zero, so both sums run over one set of samples', () => {
  const src = source({ samples: [sample(1, null), sample(2, 0.3), sample(3, 0.5)] });
  advance(src);
  restamp(src, { 1: 0.7, 2: null, 3: 0.8 });
  assert.equal(getLiveLedger(SID).walletDebt, 0.8 / I - 0.5 / I);
});

test('on a ledger whose frames were once skipped, a restamp of one call adds that call\'s difference alone, and a restamp that changes nothing adds nothing', () => {
  const src = source({ samples: [sample(1, null), sample(2, 0.3)] });
  advance(src);
  src.reliable = false;
  src.samples.push(sample(3, 0.45), sample(4, 0.25));
  advance(src);
  src.reliable = true;
  src.samples.push(sample(5, 0.35));
  const settled = advance(src);
  assert.equal(settled.lastAppliedFoldedCallSeq, 5, 'precondition: the cursor passed the skipped calls');
  const before = settled.walletLapCount + settled.walletPhase;
  restamp(src, {});
  assert.equal(getLiveLedger(SID), settled, 'nothing changed: the ledger is the one it was');
  assert.equal('walletDebt' in getLiveLedger(SID), false);
  restamp(src, { 5: 0.5 });
  assert.equal(getLiveLedger(SID).walletDebt, 0.5 / I - 0.35 / I);
  restamp(src, { 3: 0.15 });
  assert.equal(getLiveLedger(SID).walletDebt, (0.5 / I - 0.35 / I) + (0.15 / I - 0.45 / I), 'a skipped call the restamp moves counts its own difference');
  assert.equal(getLiveLedger(SID).walletLapCount + getLiveLedger(SID).walletPhase, before);
});

test('a restamp read while the frame is unreliable adds nothing', () => {
  const src = source({ samples: [sample(1, null), sample(2, 0.3)] });
  advance(src);
  src.reliable = false;
  const held = getLiveLedger(SID);
  restamp(src, { 2: 0.9 });
  assert.equal(getLiveLedger(SID), held);
});

test('a ledger not live in this process, of another segment, or of a stream the manager has not seen at this revision is left alone', () => {
  const src = source({ samples: [sample(1, null), sample(2, 0.3)] });
  advance(src);
  flushPendingPersistsSync();
  const held = getLiveLedger(SID);
  for (const change of [{ segment: 1 }, { streamRevision: 2 }]) {
    const other = source({ samples: src.samples.map(each => ({ ...each })), ...change });
    restamp(other, { 2: 0.9 });
    assert.equal(getLiveLedger(SID), held, JSON.stringify(change));
  }
  const before = src.readRateLampFrame(0);
  src.streamRevision = 2;
  src.samples = [sample(1, null), sample(2, 0.9)];
  followRestampedBudget(SID, { before, after: src.readRateLampFrame(0), scale: SCALE });
  assert.equal(getLiveLedger(SID), held, 'a restamp across a revision');
  _resetRateLampManagerForTest();
  restamp(source({ samples: [sample(1, null), sample(2, 0.3)] }), { 2: 0.9 });
  assert.equal(getLiveLedger(SID), null, 'no ledger is hydrated for it');
  assert.equal('walletDebt' in loadRateLampState(SID), false);
});

test('the debt reaches the store at the next flush, with the cursor, the clocks and the reminder history it had', () => {
  const src = source({ samples: [sample(1, null)] });
  advance(src);
  src.samples.push(sample(2, 0.3), sample(3, I));
  const held = advance(src);
  assert.equal(held.recentStopEvents.length, 1, 'precondition: a reminder was raised');
  flushPendingPersistsSync();
  restamp(src, { 2: 0.6 });
  flushPendingPersistsSync();
  const stored = loadRateLampState(SID);
  assert.equal(stored.walletDebt, 0.6 / I - 0.3 / I);
  assert.deepEqual(untouched(stored), untouched(held));
});

test('a silent replacement of the qualified budget clears the debt, and so does a ledger of another segment', () => {
  const src = source({ samples: [sample(1, null), sample(2, 0.3)], qualified: true });
  advance(src);
  restamp(src, { 2: 0.6 });
  assert.ok(getLiveLedger(SID).walletDebt > 0);
  src.streamRevision = 2;
  src.samples.push(sample(3, 0.2));
  const replaced = advance(src);
  assert.equal('walletDebt' in replaced, false, 'replaced: the debt is gone, not written as zero');
  assert.equal(replaced.walletPhase, 0.6 / I + 0.2 / I, 'and the prefix is integrated at its stamps, owing nothing on the way');

  restamp(src, { 2: 0.9 });
  assert.ok(getLiveLedger(SID).walletDebt > 0);
  src.segment = 1;
  src.samples = [sample(4, null), sample(5, 0.2)];
  assert.equal(advance(src).walletDebt ?? 0, 0, 'another segment');
});

test('a qualified ledger that owes nothing, replaced silently by the same budget after a restart, is the same content and keeps its revision', () => {
  const src = source({ samples: [sample(1, null), sample(2, 0.3), sample(3, 0.5)], qualified: true });
  const first = advance(src);
  assert.equal('walletDebt' in first, false);
  flushPendingPersistsSync();
  _resetRateLampManagerForTest();
  const replaced = advance(src);
  assert.equal(replaced.ledgerRevision, first.ledgerRevision);
  assert.equal('walletDebt' in replaced, false);
});

test('a reanchor of a matching ledger keeps the debt, and a fresh one after a change of segment has none', () => {
  const src = source({ samples: [sample(1, null), sample(2, 0.3)] });
  advance(src);
  restamp(src, { 2: 0.6 });
  const debt = getLiveLedger(SID).walletDebt;
  src.streamRevision = 2;
  src.samples.push(sample(3, 0.2));
  assert.equal(advance(src).walletDebt, debt, 'kept across the reanchor');
  src.segment = 1;
  src.samples = [sample(4, null), sample(5, 0.2)];
  assert.equal(advance(src).walletDebt ?? 0, 0);
});

test('a stored ledger of the shape before the debt loads with its four clocks and its reminder history, and settles as before', () => {
  const ring = [{ kind: 'backstop', delivery: 'reader_path', message: 'm', billCount: 2, seq: 7 }];
  const old = { ...freshLedger(stateKeyForStatus({ segment: 0 })), billProgress: 0.25, billCycleCount: 3, walletPhase: 0.5, walletLapCount: 2, lastAppliedFoldedCallSeq: 2, recentStopEvents: ring };
  saveRateLampState(SID, old);
  const loaded = loadRateLampState(SID);
  assert.deepEqual([loaded.billProgress, loaded.billCycleCount, loaded.walletPhase, loaded.walletLapCount, loaded.recentStopEvents], [0.25, 3, 0.5, 2, ring]);
  const src = source({ samples: [sample(1, null), sample(2, 0.3)] });
  const ledger = advance(src);
  assert.deepEqual([ledger.billProgress, ledger.billCycleCount, ledger.walletPhase, ledger.walletLapCount, ledger.recentStopEvents], [0.25, 3, 0.5, 2, ring]);
  src.samples.push(sample(3, 0.1));
  assert.equal(advance(src).walletPhase, 0.5 + 0.1 / I);
});
