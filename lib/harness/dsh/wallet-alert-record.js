// lib/harness/dsh/wallet-alert-record.js — the plugin record of a wallet reminder: the data the host writes for a fired reminder, and what the monitor's row and the event facts (`event-facts.js`) read back from it.
import { lampZone } from '../../bill-regret.js';
import { pluginRecordType } from './plugin-record.js';

export const WALLET_ALERT_RECORD_TYPE = pluginRecordType('wallet-alert');
const VERSION = 1;
const LAMP_ZONES = ['white', 'green', 'amber', 'red'];
const isSeq = value => Number.isSafeInteger(value) && value >= 0;

// A reminder keeps the firing sample's own position, not the status of the frame that delivered it.
export function walletAlertRecordOf({ event, sample, segment }) {
  const { u, br, mf, bDefault } = sample.position;
  return {
    v: VERSION, epoch: segment, lap: event.billCount, lamp: lampZone(br, { u, mf }), L: sample.L_read, bDefault, u, br,
    ...(isSeq(sample.epochCalls) ? { calls: sample.epochCalls } : {}),
  };
}

function isReadings(value) {
  return value != null && isSeq(value.epoch) && isSeq(value.lap) && value.lap > 0 && LAMP_ZONES.includes(value.lamp)
    && [value.L, value.bDefault, value.u, value.br].every(n => Number.isFinite(n) && n >= 0);
}

export const isWalletAlertRow = value => isReadings(value) && isSeq(value.id) && Number.isFinite(value.time)
  && (value.calls === undefined || isSeq(value.calls));

export function walletAlertRowOf({ seq: id, time, data }) {
  if (data?.v !== VERSION || !isReadings(data)) return null;
  const { epoch, lap, lamp, L, bDefault, u, br, calls } = data;
  return { id, time, epoch, lap, lamp, L, bDefault, u, br, ...(isSeq(calls) ? { calls } : {}) };
}

/** The `{ epoch, lap, lamp }` a wallet reminder record's data states where it reads as one, else null: the facts of an event (`eventFactOf`) that the gate's pending reminder reads. */
export const walletAlertOf = data => (data?.v === VERSION && isReadings(data) ? { epoch: data.epoch, lap: data.lap, lamp: data.lamp } : null);
