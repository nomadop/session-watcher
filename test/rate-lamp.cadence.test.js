// The wallet clock under a cadence scale, at the reducer: the scale reaches the wallet clock alone, and the default reads exactly as the clock did before there was one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { freshLedger, stateKeyOf, applyFoldedCallSample, drainFrame } from '../lib/rate-lamp-store.js';
import { walletIntervalFor, BR_AMBER } from '../lib/bill-regret.js';
import { WALLET_CADENCES } from '../lib/wallet-cadence.js';

const KEY = stateKeyOf({ segmentId: 0, model: null, cRatio: null, baselineFingerprint: null, contextCap: null, schemaVersion: 1 });

// A fixed stream of reliable samples at varied exchange fractions, a null one and a zero one among them, crossing several laps.
const MFS = [null, 0, 0.3937555133434321, 0.2, 0.4, 0.31, 0.45, 0.25, 0.4, 0.33];
const STREAM = Array.from({ length: 60 }, (_, index) => ({
  seq: index + 1, reliable: true, turnSeq: 1 + Math.floor(index / 7), L_read: 1000 * (index + 1),
  deltaW: index === 0 ? null : 0.037 * ((index * 7) % 11 + 1),
  mf: MFS[index % MFS.length],
}));

// The four clocks after each sample and the seq a reminder was raised at, as the reducer computed them before a scale existed: the wallet clock divides the increment by `walletIntervalFor` alone.
function referenceSteps(samples) {
  let bill = 0; let cycles = 0; let phase = 0; let laps = 0;
  return samples.map((sample) => {
    const raised = [];
    if (sample.deltaW !== null) {
      bill += sample.deltaW;
      while (bill >= 1) { bill -= 1; cycles += 1; }
      phase += sample.deltaW / walletIntervalFor(sample.mf, BR_AMBER);
      const before = laps;
      while (phase >= 1) { phase -= 1; laps += 1; }
      if (laps > before) raised.push(sample.seq);
    }
    return { clocks: { bill, cycles, phase, laps }, raised };
  });
}

const clocksOf = ledger => ({ bill: ledger.billProgress, cycles: ledger.billCycleCount, phase: ledger.walletPhase, laps: ledger.walletLapCount });

// Every sample drained one at a time: the four clocks after each and the seqs that raised a reminder.
function drainEach(samples, ...scale) {
  const ledger = freshLedger(KEY);
  return samples.map((sample) => {
    const raised = drainFrame(ledger, { turnSeq: sample.turnSeq, samples: [sample] }, ...scale).map(({ sample: fired }) => fired.seq);
    return { clocks: clocksOf(ledger), raised };
  });
}

const lapsOf = steps => steps.at(-1).clocks.laps;

test('at the default every sample leaves the four clocks and the reminder seq of the reference, whether the scale is left out or given', () => {
  const reference = referenceSteps(STREAM);
  assert.ok(lapsOf(reference) >= 3 && reference.at(-1).clocks.cycles >= 3, 'the stream crosses several laps of both clocks');
  assert.ok(reference.some(({ raised }) => raised.length > 0));
  for (const scale of [[], [1]]) {
    assert.deepEqual(drainEach(STREAM, ...scale), reference, `drained one sample at a time, scale ${JSON.stringify(scale)}`);
    const whole = freshLedger(KEY);
    const raised = drainFrame(whole, { turnSeq: 9, samples: STREAM }, ...scale).map(({ sample }) => sample.seq);
    assert.deepEqual(clocksOf(whole), reference.at(-1).clocks, `one frame, scale ${JSON.stringify(scale)}`);
    assert.deepEqual(raised, reference.flatMap(step => step.raised), `reminder seqs of one frame, scale ${JSON.stringify(scale)}`);
  }
  let single = freshLedger(KEY);
  let given = freshLedger(KEY);
  STREAM.forEach((sample, index) => {
    single = applyFoldedCallSample(single, sample);
    given = applyFoldedCallSample(given, sample, 1);
    assert.deepEqual(clocksOf(single), reference[index].clocks, `the reducer alone, sample ${index + 1}`);
  });
  assert.deepEqual(given, single, 'the reducer given the default scale');
});

test('at any cadence the phase after each sample is the default\'s over the scale, the bill clock is the default\'s, and the first lap comes sooner for a scale under one and later for one over it', () => {
  const base = drainEach(STREAM);
  const total = ({ clocks }) => clocks.laps + clocks.phase;
  const firstLap = steps => steps.find(({ raised }) => raised.length > 0)?.raised[0] ?? Infinity;
  for (const { scale } of Object.values(WALLET_CADENCES)) {
    const run = drainEach(STREAM, scale);
    run.forEach((step, index) => {
      const target = total(base[index]) / scale;
      assert.ok(Math.abs(total(step) - target) < 1e-9, `sample ${index + 1} at scale ${scale}: ${total(step)} is not ${target}`);
      assert.equal(step.clocks.bill, base[index].clocks.bill, 'the bill clock does not move');
      assert.equal(step.clocks.cycles, base[index].clocks.cycles);
    });
    if (scale < 1) assert.ok(firstLap(run) < firstLap(base), `scale ${scale} reminds sooner`);
    if (scale > 1) assert.ok(firstLap(run) > firstLap(base), `scale ${scale} reminds later`);
    if (scale === 1) assert.deepEqual(run, base);
  }
});

test('a sample with no exchange fraction holds the wallet clock at every scale', () => {
  for (const { scale } of Object.values(WALLET_CADENCES)) {
    for (const mf of [null, 0]) {
      const held = applyFoldedCallSample({ ...freshLedger(KEY), walletPhase: 0.4, walletLapCount: 2 }, { seq: 1, reliable: true, turnSeq: 1, L_read: 10, deltaW: 5, mf }, scale);
      assert.equal(held.walletPhase, 0.4);
      assert.equal(held.walletLapCount, 2);
    }
  }
});
