// The wallet clock's debt (`walletDebt`) in the reducer: the closed form one sample settles it by, its numeric edges against reference values, and the ledgers that hold none, which settle as they always did.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { freshLedger, stateKeyOf, applyFoldedCallSample, drainFrame, followWalletDebt } from '../lib/rate-lamp-store.js';
import { validateLedgerState } from '../lib/ledger-schema.js';
import { cadencedWalletInterval } from '../lib/wallet-cadence.js';

const KEY = stateKeyOf({ segmentId: 0, model: null, cRatio: null, baselineFingerprint: null, contextCap: null, schemaVersion: 1 });
const MF = 0.4;
const I = cadencedWalletInterval(MF, 1);
const rs = (seq, deltaW, mf = MF) => ({ seq, reliable: true, deltaW, mf, L_read: 1000 * seq, turnSeq: 1 });
const owing = (debt, over = {}) => ({ ...freshLedger(KEY), walletDebt: debt, ...over });
const wallet = l => l.walletLapCount + l.walletPhase;
const rel = (actual, expected, eps, message) => assert.ok(Math.abs(actual - expected) <= eps * Math.abs(expected), `${message}: ${actual} is not ${expected}`);
const abs = (actual, expected, eps, message) => assert.ok(Math.abs(actual - expected) <= eps, `${message}: ${actual} is not ${expected}`);

// The closed form as the contract writes it, read literally; exact enough where nothing overflows or cancels.
function literal(debt, deltaW, interval) {
  const y0 = Math.exp(-debt * interval);
  const y1 = 1 + (y0 - 1) * Math.exp(-deltaW);
  const next = -Math.log(y1) / interval;
  return { advance: deltaW / interval + debt - next, debt: next };
}

test('in the ordinary range the settlement is the contract\'s closed form', () => {
  for (const [debt, deltaW, interval] of [[0.3, 0.25, 1.7], [-0.6, 0.4, 2.2], [2.5, 1.1, 0.9], [-1.4, 0.05, 1.3]]) {
    const got = followWalletDebt(debt, deltaW, interval);
    const want = literal(debt, deltaW, interval);
    rel(got.advance, want.advance, 1e-12, `advance at ${debt}`);
    rel(got.debt, want.debt, 1e-12, `debt at ${debt}`);
  }
});

test('a large debt and a vanishing increment: the debt left is −ln(ΔW)/I, which the literal e^(−ΔW) cannot give', () => {
  const got = followWalletDebt(400, 1e-20, 2);
  rel(got.debt, -Math.log(1e-20) / 2, 1e-12, 'debt');
  rel(got.advance, 400 - (-Math.log(1e-20) / 2), 1e-12, 'advance');
  assert.ok(!Number.isFinite(literal(400, 1e-20, 2).debt), 'precondition: the literal form loses it');
});

test('a large debt the clock lags by: the clock barely moves and never back, and a large increment pays it down to e^(−ΔW)', () => {
  const stalled = followWalletDebt(-400, 1e-20, 2);
  assert.ok(stalled.advance >= 0 && Number.isFinite(stalled.advance), `advance ${stalled.advance}`);
  rel(stalled.debt, -400, 1e-15, 'debt');
  const paid = followWalletDebt(-400, 1000, 2);
  rel(paid.advance, 1000 / 2 - 400, 1e-12, 'advance');
  rel(paid.debt, -Math.exp(-200) / 2, 1e-9, 'debt');
  assert.ok(!Number.isFinite(literal(-400, 1000, 2).debt), 'precondition: the literal form overflows');
  const ahead = followWalletDebt(400, 1000, 2);
  rel(ahead.advance, 1000 / 2 + 400, 1e-12, 'advance');
  assert.ok(ahead.debt >= 0 && ahead.debt < 1e-300, `debt ${ahead.debt}`);
});

test('a debt the clock runs ahead of shrinks toward zero and never past it, with the clock faster than native; one it lags by, the same from below, slower and never backward', () => {
  for (const start of [1.5, -1.5]) {
    let debt = start;
    let clock = 0;
    let native = 0;
    for (let call = 0; call < 100; call += 1) {
      const deltaW = 0.05 + (call % 7) * 0.01;
      const step = followWalletDebt(debt, deltaW, I);
      const a = deltaW / I;
      assert.ok(step.advance >= 0, 'never backward');
      if (start > 0) assert.ok(step.advance > a && step.debt <= debt && step.debt >= 0, `call ${call} ahead`);
      else assert.ok(step.advance < a && step.debt >= debt && step.debt <= 0, `call ${call} behind`);
      debt = step.debt;
      clock += step.advance;
      native += a;
    }
    abs(clock, native + start - debt, 1e-9, 'what the clock ran ahead or behind is the debt it paid');
    assert.ok(Math.abs(debt) < Math.abs(start) * 1e-2, `debt ${debt}`);
  }
});

test('over a long run at one increment the debt never grows in size and never changes sign, down to where rounding would lift it', () => {
  for (const start of [2, -2]) {
    let debt = start;
    for (let call = 0; call < 2000; call += 1) {
      const next = followWalletDebt(debt, 0.069, I).debt;
      assert.ok(Math.abs(next) <= Math.abs(debt), `call ${call + 1}: |${next}| exceeds |${debt}|`);
      assert.ok(Math.sign(next) === Math.sign(start) || next === 0, `call ${call + 1}: ${next} changed sign`);
      debt = next;
    }
  }
});

test('one sample split in two at the same interval reaches the same phase and the same debt', () => {
  for (const debt of [1.2, -0.8]) {
    const whole = applyFoldedCallSample(owing(debt), rs(1, 0.6));
    const split = applyFoldedCallSample(applyFoldedCallSample(owing(debt), rs(1, 0.25)), rs(2, 0.35));
    abs(wallet(split), wallet(whole), 1e-12, 'phase');
    abs(split.walletDebt, whole.walletDebt, 1e-12, 'debt');
  }
});

// The increment that moves the clock by `target` at `debt`, inverted from the closed form.
const deltaWFor = (debt, target) => Math.log1p(Math.expm1(target * I) * Math.exp(-debt * I));

test('a phase that lands just short of a whole lap raises nothing, and one just past it raises one', () => {
  const debt = 0.8;
  const before = owing(debt, { walletPhase: 0.5 });
  for (const [gap, laps] of [[-1e-9, 0], [1e-9, 1]]) {
    const deltaW = deltaWFor(debt, 0.5 + gap);
    assert.ok(deltaW / I < 0.5 - 1e-3, 'precondition: native settlement would not reach the lap');
    const ledger = structuredClone(before);
    const fired = drainFrame(ledger, { samples: [rs(1, deltaW)], turnSeq: 1 });
    assert.equal(ledger.walletLapCount, laps, `gap ${gap}`);
    assert.equal(fired.length, laps);
  }
});

test('one sample across several laps raises one reminder, its count the laps the followed phase crossed', () => {
  const debt = 3;
  const deltaW = 0.5;
  // The literal closed form is exact enough here, and the laps it reaches are given, not derived.
  const advance = literal(debt, deltaW, I).advance;
  assert.ok(advance > 2 && advance < 3, `precondition: the sample crosses two laps (${advance})`);
  const ledger = owing(debt);
  const fired = drainFrame(ledger, { samples: [rs(1, deltaW)], turnSeq: 1 });
  assert.equal(ledger.walletLapCount, 2);
  assert.equal(fired.length, 1);
  assert.equal(fired[0].event.billCount, 2);
  abs(ledger.walletPhase, advance - 2, 1e-12, 'phase');
});

test('a sample with no exchange rate or no increment moves neither the clock nor the debt', () => {
  for (const sample of [rs(1, 0.4, null), rs(1, 0)]) {
    const ledger = applyFoldedCallSample(owing(0.7, { walletPhase: 0.3 }), sample);
    assert.equal(ledger.walletPhase, 0.3);
    assert.equal(ledger.walletDebt, 0.7);
  }
});

test('a ledger with no debt, the field absent or zero, settles by the plain sum, bit for bit, and gains no field', () => {
  const plain = applyFoldedCallSample({ ...freshLedger(KEY), walletPhase: 0.3 }, rs(1, 0.37));
  assert.equal(plain.walletPhase, 0.3 + 0.37 / I);
  assert.equal('walletDebt' in plain, false);
  const zero = applyFoldedCallSample(owing(0, { walletPhase: 0.3 }), rs(1, 0.37));
  assert.equal(zero.walletPhase, plain.walletPhase);
  assert.equal(zero.walletDebt, 0);
});

test('the debt is optional and finite: an absent one loads, a non-finite or non-number one does not', () => {
  assert.ok(validateLedgerState(freshLedger(KEY)));
  assert.ok(validateLedgerState(owing(-2.5)));
  for (const bad of [Number.NaN, Infinity, -Infinity, '1', null]) assert.equal(validateLedgerState(owing(bad)), null, String(bad));
});

test('a debt whose product with the interval is not finite is zeroed and the sample settles natively, through the frame drain too', () => {
  const mf = 6e-155;
  const interval = cadencedWalletInterval(mf, 1);
  assert.ok(Number.isFinite(interval) && !Number.isFinite(40 * interval), 'precondition: the interval is finite and its product with the debt is not');
  const followed = owing(40);
  const native = freshLedger(KEY);
  const first = { samples: [rs(1, 0.1, mf)], turnSeq: 1 };
  drainFrame(followed, first);
  drainFrame(native, first);
  assert.equal(followed.walletDebt, 0);
  assert.ok(native.walletPhase > 0, 'precondition: the sample moves the native clock');
  assert.deepEqual([followed.walletPhase, followed.walletLapCount], [native.walletPhase, native.walletLapCount]);
  // The call after it owes nothing: it settles as the ledger that never owed does and raises no reminder.
  const second = { samples: [rs(2, 0.3)], turnSeq: 1 };
  const fired = drainFrame(followed, second);
  drainFrame(native, second);
  assert.deepEqual([followed.walletPhase, followed.walletLapCount], [native.walletPhase, native.walletLapCount]);
  assert.equal(fired.length, 0);
  assert.ok(validateLedgerState(followed));
});
