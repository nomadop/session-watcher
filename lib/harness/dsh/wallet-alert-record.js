// lib/harness/dsh/wallet-alert-record.js — the DSH carrier of a wallet reminder's record: the payload the host writes of the neutral record (`walletAlertRecordOf` in `lib/auto-handoff/record.js`), and what the monitor's row and the shared handoff view (`sw-record.js`) read back from the payload.
import { LAMP_ZONES, RECORD_VERSION, WALLET_ALERT_RECORD } from '../../auto-handoff/record.js';
import { pluginRecordType } from './plugin-record.js';

export const WALLET_ALERT_RECORD_TYPE = pluginRecordType(WALLET_ALERT_RECORD);
const isSeq = value => Number.isSafeInteger(value) && value >= 0;

/** The payload the host's log stores of a reminder's neutral record: the version, then the record's `data` in its order. */
export const walletAlertPayloadOf = ({ v, data }) => ({ v, ...data });

function isReadings(value) {
  return value != null && isSeq(value.epoch) && isSeq(value.lap) && value.lap > 0 && LAMP_ZONES.includes(value.lamp)
    && [value.L, value.bDefault, value.u, value.br].every(n => Number.isFinite(n) && n >= 0);
}

export const isWalletAlertRow = value => isReadings(value) && isSeq(value.id) && Number.isFinite(value.time)
  && (value.calls === undefined || isSeq(value.calls));

export function walletAlertRowOf({ seq: id, time, data }) {
  if (data?.v !== RECORD_VERSION || !isReadings(data)) return null;
  const { epoch, lap, lamp, L, bDefault, u, br, calls } = data;
  return { id, time, epoch, lap, lamp, L, bDefault, u, br, ...(isSeq(calls) ? { calls } : {}) };
}

/** The `{ epoch, lap, lamp }` a wallet reminder payload states where it reads as one, else null: the data of the neutral record (`swRecordOf` in `sw-record.js`) that the gate's pending reminder reads. */
export const walletAlertOf = data => (data?.v === RECORD_VERSION && isReadings(data) ? { epoch: data.epoch, lap: data.lap, lamp: data.lamp } : null);
