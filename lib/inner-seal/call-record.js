// lib/inner-seal/call-record.js — the call record: the plugin record each request of an auxiliary session call leaves once it is settled, the call being an inner seal's summary, a handoff check or a resource score calibration.
// This module owns its name, its shape, its construction and the check of its shell, with the check of the carrier cache evidence a call may carry; the writer builds the record here and the reader checks it here. The host adapter puts the log's plugin-record namespace before the name to make the record's type.
// `stream`, the C tail of `input` and `scores` are the host's payload: carried as they were built, never read inside. The evidence is checked as a bounded list of results with a count of those left out; what the results say is the adapter's vocabulary, which this module does not know.

/** The call record's name, without the log's plugin-record namespace. */
export const CALL_RECORD_NAME = 'inner-call';

/** The most results the evidence of one request holds; the ones after it are counted in `omitted`. */
export const MAX_CARRIER_EVIDENCE = 8;

/** The uncached share of a recorded call's input above which the host writes its diagnostic. */
export const UNCACHED_SHARE_ALERT = 1 / 2;

/** The request purpose of the wallet reminder's semantic gate, which the call records of the gate carry. */
export const GATE_PURPOSE = 'handoff-gate';
/** The request purpose of the resource score calibration, which the call records of the calibration carry. */
export const BUCKET_SCORE_PURPOSE = 'bucket-score';
/** What a gate call's reply may decide: to go on or to hand the work off. */
export const GATE_DECISIONS = Object.freeze(['CONTINUE', 'HANDOFF']);

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const isSeq = value => Number.isSafeInteger(value) && value >= 0;
const isText = value => typeof value === 'string';

/** Whether `value` is the verdict of a gate call: the seq of the wallet reminder it judged and its decision. */
export const isGateVerdict = value => isObject(value) && isSeq(value.alertSeq) && GATE_DECISIONS.includes(value.decision);

/**
 * The data of a call record: its version and the members given. `range`, `attempt`, `carrierCache`, `thrown`, `scores` and `gateVerdict` are members only where given, a member given as undefined or null being none, as the log's append throws on an explicit undefined.
 * `input` is `{ throughSeq, headerSeq, tail }` as the request was sent, `range` the seqs a summary call summarized (a calibration summarizes none), `stream` its compact stream, `endedAt` the time its stream iteration ended, `attempt` the seq of the attempt record the call names, `carrierCache` the evidence of the request's cache points as `{ results, omitted }` and `thrown` `{ message }` of an error thrown while the stream was consumed or assembled, and `scores` the object the reply gave under its `scores` key as its caller states it: a summary call's keys written as its tail listed them are lengthened to the held keys they name, any other key and every value as the model answered, none checked. `gateVerdict` is `{ alertSeq, decision }` of a gate call whose reply decided: the one fact that consumes the wallet reminder at `alertSeq`.
 * @param {{ purpose: string, selection: { provider: string, model: string, reasoningEffort?: string }, input: { tail: object },
 *   range?: number[], stream: object[], endedAt: number, attempt?: (number|null), carrierCache?: (object|null), thrown?: { message: string },
 *   scores?: (object|null), gateVerdict?: ({ alertSeq: number, decision: string }|null) }} call
 */
export function callRecordOf({ purpose, selection, input, range, stream, endedAt, attempt, carrierCache, thrown, scores, gateVerdict }) {
  return {
    v: 1, purpose, selection, input, stream, endedAt,
    ...(range == null ? {} : { range }),
    ...(carrierCache == null ? {} : { carrierCache }),
    ...(thrown == null ? {} : { thrown }),
    ...(scores == null ? {} : { scores }),
    ...(gateVerdict == null ? {} : { gateVerdict }),
    ...(attempt == null ? {} : { attempt }),
  };
}

/** Whether `data` is a call record's data: its version, a range of seqs that is not empty where it has one, a stream that is a list, an input holding the C tail as an object, and a `thrown` that is none or holds a text message. What is inside the stream and the tail, and the rest of the input, are not read. */
export const isCallRecord = data => isObject(data) && data.v === 1
  && (data.range === undefined || (Array.isArray(data.range) && data.range.length > 0 && data.range.every(isSeq))) && Array.isArray(data.stream)
  && isObject(data.input) && isObject(data.input.tail)
  && (data.thrown === undefined || (isObject(data.thrown) && isText(data.thrown.message)));

/** The verdict a call record's data carries, `{ alertSeq, decision }`, or null where it is no call record of the gate (`GATE_PURPOSE`) or carries none of that shape: the one reading of it, which the monitor's fold and the neutral call record the gate's pending reminders read (`swRecordOf` in `lib/harness/dsh/sw-record.js`) share. A call of another purpose that carries the member is no verdict. */
export const gateVerdictOf = data => (isCallRecord(data) && data.purpose === GATE_PURPOSE && isGateVerdict(data.gateVerdict) ? { alertSeq: data.gateVerdict.alertSeq, decision: data.gateVerdict.decision } : null);

const isCarrierResult = value => isObject(value) && isText(value.result) && (value.reason === undefined || isText(value.reason));

/** Whether `value` is the carrier cache evidence of one request in the structure the record holds: `results`, one to `MAX_CARRIER_EVIDENCE` results each with a text `result` and, where it has one, a text `reason`, and `omitted`, the count of the results left out. */
export const isCarrierCache = value => isObject(value) && Array.isArray(value.results)
  && value.results.length > 0 && value.results.length <= MAX_CARRIER_EVIDENCE && value.results.every(isCarrierResult)
  && Number.isSafeInteger(value.omitted) && value.omitted >= 0;
