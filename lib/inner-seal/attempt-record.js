// lib/inner-seal/attempt-record.js — the attempt record: the plugin record an auxiliary session call leaves as it is dispatched, an inner seal's summary request or a resource score calibration's request.
// This module owns its name, its shape, its construction and the check of its shell; the writer builds the record here and the reader checks it here. The host adapter puts the log's plugin-record namespace before the name to make the record's type.
// `request` is the request display the host adapter builds: carried as it was built, apart from the shell the reader needs, the C tail as an object. The message shape of that tail is the adapter's to read.
import { isQuote } from './quote.js';

/** The attempt record's name, without the log's plugin-record namespace. */
export const ATTEMPT_RECORD_NAME = 'inner-attempt';

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const isSeq = value => Number.isSafeInteger(value) && value >= 0;

/**
 * The data of an attempt record: its version, the `request` the call shows and what only its caller states, as given, a member only where given, as the log's append throws on an explicit undefined. A seal's summary request states the `range` of seqs it summarizes and the `quote` the seal triggered on, and, while the prune arm experiment is on (`lib/inner-seal/prune-arm.js`), the `pruneRule` its seal prunes by, `'score'` or `'mechanical'`, which a pause's summary does not state; a calibration states `score`, `{ calls, rule, clock? }`, the main calls of the open Context Epoch it was started after, the name of the rule that triggered it and, for the clock rule, `clock`, the state of the clock at the trigger as the caller gives it; a handoff check may state `gate`, `{ calls }`, the main calls before it started.
 * @param {{ range?: { first: number, last: number, count: number }, request: { messages: { tail: object } }, quote?: object, pruneRule?: string, score?: { calls: number, rule: string, clock?: object }, gate?: { calls: number } }} attempt
 */
export const attemptRecordOf = ({ range, request, quote, pruneRule, score, gate }) => ({
  v: 1,
  ...(range === undefined ? {} : { range }),
  request,
  ...(quote === undefined ? {} : { quote }),
  ...(pruneRule === undefined ? {} : { pruneRule }),
  ...(score === undefined ? {} : { score }),
  ...(gate === undefined ? {} : { gate }),
});

// The shell every attempt record shares: its version and a request whose messages hold the C tail as an object. The rest of the request is not read.
const hasRequestShell = data => isObject(data) && data.v === 1
  && isObject(data.request) && isObject(data.request.messages) && isObject(data.request.messages.tail);

/** Whether `data` is an attempt record's data: the shell and a range of three seqs. */
export const isAttemptRecord = data => hasRequestShell(data)
  && isObject(data.range) && isSeq(data.range.first) && isSeq(data.range.last) && isSeq(data.range.count);

/** Whether `data` is a calibration's attempt record: the shell and the main calls it was started after. */
export const isScoreAttemptRecord = data => hasRequestShell(data) && isObject(data.score) && isSeq(data.score.calls);

/** The quote an attempt record keeps, as recorded; null where it keeps none of the shape of `isQuote`, which leaves the record itself valid. */
export const attemptQuoteOf = data => (isQuote(data.quote) ? data.quote : null);
