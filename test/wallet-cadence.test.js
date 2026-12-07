import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  WALLET_CADENCES, DEFAULT_WALLET_CADENCE, DEFAULT_WALLET_SCALE, walletCadenceIdOf, walletCadenceScaleOf, cadencedWalletInterval,
} from '../lib/wallet-cadence.js';
import { KAPPA_PRESETS } from '../lib/inner-seal/quote.js';
import { walletIntervalFor, BR_AMBER } from '../lib/bill-regret.js';

const near = (a, b, message) => assert.ok(Math.abs(a - b) <= 1e-12 * Math.max(1, Math.abs(b)), `${message}: ${a} is not ${b}`);

test('the cadence table is frozen, ordered from the most to the least frequent reminders, and reuses no tolerance preset id', () => {
  assert.ok(Object.isFrozen(WALLET_CADENCES));
  for (const entry of Object.values(WALLET_CADENCES)) assert.ok(Object.isFrozen(entry));
  const ids = Object.keys(WALLET_CADENCES);
  assert.equal(ids.length, 5);
  assert.deepEqual(Object.values(WALLET_CADENCES).map(({ scale }) => scale), [1 / 2, 2 / 3, 1, 4 / 3, 2]);
  for (const id of ids) assert.ok(!(id in KAPPA_PRESETS), `${id} is a tolerance preset's id`);
  assert.equal(DEFAULT_WALLET_CADENCE, ids[2], 'the default is the middle one');
  assert.equal(DEFAULT_WALLET_SCALE, 1);
  assert.equal(WALLET_CADENCES[DEFAULT_WALLET_CADENCE].scale, DEFAULT_WALLET_SCALE);
});

test('an id the table holds is its scale, and any other value, the names an object inherits included, is the default', () => {
  for (const [id, { scale }] of Object.entries(WALLET_CADENCES)) assert.equal(walletCadenceScaleOf(id), scale, id);
  for (const id of Object.keys(WALLET_CADENCES)) assert.equal(walletCadenceIdOf(id), id, id);
  for (const unknown of ['F300', '', 'constructor', '__proto__', 'toString', null, undefined, 3, {}]) {
    assert.equal(walletCadenceScaleOf(unknown), DEFAULT_WALLET_SCALE, String(unknown));
    assert.equal(walletCadenceIdOf(unknown), DEFAULT_WALLET_CADENCE, String(unknown));
  }
});

test('the interval is the scale times the wallet interval, bit for bit at the default and infinite wherever the wallet interval is', () => {
  for (const mf of [0.05, 0.2, 0.3, 0.3937555133434321, 0.4, 0.6, 1]) {
    const base = walletIntervalFor(mf, BR_AMBER);
    assert.equal(cadencedWalletInterval(mf, DEFAULT_WALLET_SCALE), base, `mf ${mf} at the default`);
    for (const { scale } of Object.values(WALLET_CADENCES)) near(cadencedWalletInterval(mf, scale), scale * base, `mf ${mf} at scale ${scale}`);
  }
  for (const mf of [0, -1, NaN, null, undefined]) {
    for (const { scale } of Object.values(WALLET_CADENCES)) assert.equal(cadencedWalletInterval(mf, scale), Infinity, `mf ${mf} at scale ${scale}`);
  }
});
