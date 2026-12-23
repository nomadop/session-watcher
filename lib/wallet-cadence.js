// lib/wallet-cadence.js — the reminder cadence of the wallet clock: the table of its five steps and the wallet interval under one of them.
import { BR_AMBER, walletIntervalFor } from './bill-regret.js';

/**
 * The cadences, from the most to the least frequent reminders. A cadence's `scale` is the factor on the wallet interval, the inverse of how often the reminders come against the default for the same rent: a scale of 1/2 crosses a lap on half the rent. The ids are what the Store records and DSH's setting names; Claude Code's setting names a label of each (`lib/harness/claude-code/reminder-cadence.js`).
 */
export const WALLET_CADENCES = Object.freeze({
  F200: Object.freeze({ scale: 1 / 2 }),
  F150: Object.freeze({ scale: 2 / 3 }),
  F100: Object.freeze({ scale: 1 }),
  F075: Object.freeze({ scale: 4 / 3 }),
  F050: Object.freeze({ scale: 2 }),
});

export const DEFAULT_WALLET_CADENCE = 'F100';
export const DEFAULT_WALLET_SCALE = WALLET_CADENCES[DEFAULT_WALLET_CADENCE].scale;

/** The id the table holds that `id` names; any other value is the default's id. */
export function walletCadenceIdOf(id) {
  return typeof id === 'string' && Object.hasOwn(WALLET_CADENCES, id) ? id : DEFAULT_WALLET_CADENCE;
}

/** The scale of the cadence `id` names; an id the table does not hold is the default's. */
export function walletCadenceScaleOf(id) {
  return WALLET_CADENCES[walletCadenceIdOf(id)].scale;
}

/**
 * The wallet interval at the exchange fraction `mf` under a cadence's `scale`: `walletIntervalFor` at the amber target times the scale, infinite wherever it is. The one place the scale enters the interval, so settlement, the interval a status shows and anything that differences the clock read the same one.
 */
export function cadencedWalletInterval(mf, scale = DEFAULT_WALLET_SCALE) {
  return scale * walletIntervalFor(mf, BR_AMBER);
}
