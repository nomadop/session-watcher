// lib/harness/dsh/sw-record.js — the neutral SW Record (`lib/auto-handoff/record.js`) that a plugin record this plugin wrote into a DSH log is read as, which the reducer states as an `sw-record` observation (`lib/handoff-facts.js`).
// Only the records a handoff policy reads are translated: a wallet reminder and a gate call's verdict. The carrier's record types and payload bytes are unchanged (`wallet-alert-record.js` writes and reads the payload of the reminder, `call-record.js` that of the call), and a record that does not read as one of them is none.
import { CALL_RECORD, WALLET_ALERT_RECORD, isRecord, recordOf } from '../../auto-handoff/record.js';
import { CALL_RECORD_NAME, GATE_PURPOSE, gateVerdictOf } from '../../inner-seal/call-record.js';
import { pluginRecordType } from './plugin-record.js';
import { WALLET_ALERT_RECORD_TYPE, walletAlertOf } from './wallet-alert-record.js';

const CALL_TYPE = pluginRecordType(CALL_RECORD_NAME);

/**
 * The neutral record a DSH plugin record event is read as, or null for any other event and for a record that is not valid. A wallet reminder's `data` is its `{ epoch, lap, lamp }`; a gate call's is its `purpose` and the `{ alertSeq, decision }` of its verdict, a call that carries no verdict being none.
 *
 * @param {{ type: string, data?: unknown }} event
 * @returns {{ name: string, v: number, data: object }|null}
 */
export function swRecordOf(event) {
  let record = null;
  if (event.type === WALLET_ALERT_RECORD_TYPE) {
    const alert = walletAlertOf(event.data);
    if (alert !== null) record = recordOf(WALLET_ALERT_RECORD, alert);
  } else if (event.type === CALL_TYPE) {
    const gateVerdict = gateVerdictOf(event.data);
    if (gateVerdict !== null) record = recordOf(CALL_RECORD, { purpose: GATE_PURPOSE, gateVerdict });
  }
  return isRecord(record) ? record : null;
}
