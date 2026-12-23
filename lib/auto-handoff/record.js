// lib/auto-handoff/record.js — the neutral SW Record: the facts this plugin writes into a host's log for the handoff policy to read back, `{ name, v, data }`: the names, the version and the check of each name's `data`.
// The record of a fired wallet reminder is made here, one for every host. Each host's adapter translates between this object and the record its log holds (DSH's in `lib/harness/dsh/sw-record.js` and `wallet-alert-record.js`), so this module knows no host. What the policy reads of a record is checked here; anything else a record's `data` holds, such as the readings of a wallet reminder, is the carrier's and the monitor's, carried and never read.
import { lampZone } from '../bill-regret.js';
import { GATE_PURPOSE, isGateVerdict } from '../inner-seal/call-record.js';

/** The name of the record of a wallet reminder: `data` is `{ epoch, lap, lamp }`, the Context Epoch it fired in, its lap and the lamp zone of its sample. */
export const WALLET_ALERT_RECORD = 'wallet-alert';

/** The name of the record of a gate call: `data` is the gate's `purpose` and its `gateVerdict` `{ alertSeq, decision }`, the fact that consumes the reminder at `alertSeq`. A call of another purpose is no record, for no reader of the policy has a use for one. */
export const CALL_RECORD = 'call';

/** The version of every record's `data`: the one a reader accepts. */
export const RECORD_VERSION = 1;

/** The lamp zones a wallet reminder states, in the order the lamp walks them. */
export const LAMP_ZONES = Object.freeze(['white', 'green', 'amber', 'red']);

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const isSeq = value => Number.isSafeInteger(value) && value >= 0;

// What each name's `data` must state for the policy to read it, by name.
const DATA_CHECKS = {
  [WALLET_ALERT_RECORD]: data => isSeq(data.epoch) && isSeq(data.lap) && data.lap > 0 && LAMP_ZONES.includes(data.lamp),
  [CALL_RECORD]: data => data.purpose === GATE_PURPOSE && isGateVerdict(data.gateVerdict),
};

/** The record of `name` with `data`, at the version the policy reads; nothing is checked, `isRecord` does. */
export const recordOf = (name, data) => ({ name, v: RECORD_VERSION, data });

/** Whether `value` is a record the policy reads: a name of the table, the version, and `data` an object that states what its name needs. A name is the table's own only when it is a text that is a key of it: neither an inherited member of an object nor a value that converts to a key. */
export function isRecord(value) {
  if (!isObject(value) || typeof value.name !== 'string' || !Object.hasOwn(DATA_CHECKS, value.name) || value.v !== RECORD_VERSION || !isObject(value.data)) return false;
  return DATA_CHECKS[value.name](value.data);
}

/**
 * The neutral record of a fired reminder: its `data` is the epoch it fired in (`segment`), its lap and its lamp zone with the readings of the firing sample, `calls` only where the sample states them. A reminder keeps the firing sample's own position, not the status of the frame that delivered it, and the epoch of the sample, so a record written later still states the epoch it fired in.
 *
 * @param {{ event: { billCount: number }, sample: object, segment: number }} fired
 * @returns {{ name: string, v: number, data: object }}
 */
export function walletAlertRecordOf({ event, sample, segment }) {
  const { u, br, mf, bDefault } = sample.position;
  return recordOf(WALLET_ALERT_RECORD, {
    epoch: segment, lap: event.billCount, lamp: lampZone(br, { u, mf }), L: sample.L_read, bDefault, u, br,
    ...(isSeq(sample.epochCalls) ? { calls: sample.epochCalls } : {}),
  });
}
