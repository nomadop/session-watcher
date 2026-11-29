// lib/inner-seal/end-record.js — the end record: the plugin record an auxiliary session call's attempt leaves when it ends without a carrier: an inner seal's attempt that fails, is cancelled or only summarizes, a resource score calibration's, whatever its outcome, or a call's of any other caller.
// This module owns its name, its shape, its construction and its check; the writer builds the record here and the reader checks it here. The host adapter puts the log's plugin-record namespace before the name to make the record's type.

/** The end record's name, without the log's plugin-record namespace. */
export const END_RECORD_NAME = 'inner-end';

/** How a seal's attempt ends when it does not commit its carrier: a failure or a cancel. */
export const SEAL_OUTCOMES = Object.freeze(['failed', 'cancelled']);
/** How a pause's one summary ends its attempt: the range summarized as it stands and nothing replaced. Its end record carries the summary as `slots`, in the shape of a carrier source's, each with the `labels` of its seqs, and as `verbatimSeqs` the first seq of each slot that holds a user's own text. */
export const SUMMARIZED_OUTCOME = 'summarized';
/** Calibration outcomes as read from the log. `timeout` remains readable for records from before the deadline was removed. */
export const SCORE_OUTCOMES = Object.freeze(['applied', 'unchanged', 'unscored', 'invalid', 'rejected', 'timeout', ...SEAL_OUTCOMES]);
/** Every outcome an end record carries: `completed` for a call whose caller settles nothing of its own, its stream ended whatever it says, besides the outcomes of a calibration and of a pause's summary. */
export const END_OUTCOMES = Object.freeze(['completed', ...SCORE_OUTCOMES, SUMMARIZED_OUTCOME]);

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const isSeq = value => Number.isSafeInteger(value) && value >= 0;
const isText = value => typeof value === 'string';
const isSlot = value => isObject(value) && Array.isArray(value.seqs) && value.seqs.length > 0 && value.seqs.every(isSeq) && isText(value.text);

/**
 * The data of an end record: its version, the seq of the attempt record it ends, how it ended and why, as given; `change` only where given, what a calibration's formal apply changed, which this module does not read inside; `slots` and `verbatimSeqs` only where given, the summary of a `summarized` end.
 * @param {{ attempt: number, outcome: string, reason: string, change?: object, slots?: { seqs: number[], labels?: string[], text: string }[], verbatimSeqs?: number[] }} end
 */
export const endRecordOf = ({ attempt, outcome, reason, change, slots, verbatimSeqs }) => ({
  v: 1, attempt, outcome, reason,
  ...(change === undefined ? {} : { change }),
  ...(slots === undefined ? {} : { slots }),
  ...(verbatimSeqs === undefined ? {} : { verbatimSeqs }),
});

/** Whether `data` is an end record's data: its version, a seq for the attempt, an outcome of `END_OUTCOMES`, a text reason, a `change` that is none or an object, and for a `summarized` outcome slots of seqs and text with a list of verbatim seqs. */
export const isEndRecord = data => isObject(data) && data.v === 1 && isSeq(data.attempt)
  && END_OUTCOMES.includes(data.outcome) && isText(data.reason) && (data.change === undefined || isObject(data.change))
  && (data.outcome !== SUMMARIZED_OUTCOME || (Array.isArray(data.slots) && data.slots.every(isSlot) && Array.isArray(data.verbatimSeqs) && data.verbatimSeqs.every(isSeq)));
