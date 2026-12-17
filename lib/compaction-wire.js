// lib/compaction-wire.js — the settlement as the host sends it: the figures of `lib/compaction-economics.js` priced on the host and written so that what a `null`, an `Infinity` or a `Map` meant is said in the payload itself. `neededWireOf`, `settlementWireOf` and `reportWireOf` encode the figures, `listWireOf` prices the list result from its attempt and handoff rows and `answerWireOf` prices a detail's result from the evidence it carries. It imports the economics module only, a Node-free pure module the host and the tests read alike.
import {
  paybackCurveOf, paybackOf, settlementForSegment, settlementsOf, settlementWithRecall,
} from './compaction-economics.js';

/**
 * The steps a compaction took to pay back as the host sends them: `{ state: 'finite', steps }` for a number, `{ state: 'unknown' }` for the `null` of a compaction whose figures or cut are not known and `{ state: 'never' }` for the `Infinity` of one that cut nothing. A bare number would lose the last two to JSON, which writes both as `null`.
 */
export function neededWireOf(needed) {
  if (needed === null) return { state: 'unknown' };
  return needed === Infinity ? { state: 'never' } : { state: 'finite', steps: needed };
}

/** A settlement of `settlementForSegment` or `settlementsOf` as `{ epoch, count, steps, saved, cost, rows }`, the `needed` of each row said by `neededWireOf` and every other figure as it is. */
export function settlementWireOf({
  epoch, count, steps, saved, cost, rows,
}) {
  return {
    epoch, count, steps, saved, cost, rows: rows.map(row => ({ ...row, needed: neededWireOf(row.needed) })),
  };
}

/**
 * A settlement that `settlementWithRecall` may have adjusted: the settlement of `settlementWireOf` and its `recall`, `{ requests, overlap, writes, withdrawn, residence, cutCredit, partial }`, the figures it was adjusted by (`writes` the write premium of the recall copies), `null` where there was none to adjust by. The adjustments the curve reads are not sent.
 */
export function reportWireOf(report) {
  return { ...settlementWireOf(report), recall: report.recall ?? null };
}

/**
 * What the list sends of the settlement over the attempts and handoffs rows as `{ payback, settlements }`: the `paybackOf` progress by attempt id and the `settlementsOf` settlement of each cleared segment by the id of the handoff that first cleared it, as objects. Neither is adjusted by recall evidence; the detail of a segment holds that.
 */
export function listWireOf(attempts, handoffs) {
  return {
    payback: Object.fromEntries(paybackOf(attempts, handoffs)),
    settlements: Object.fromEntries([...settlementsOf(attempts, handoffs)].map(([id, settlement]) => [id, settlementWireOf(settlement)])),
  };
}

/**
 * What a detail sends of the segment it answers as `{ base, report, curve, status }`, priced from the `epoch`, `attempts`, `tailCalls`, `recall` and `activity` of its own evidence: `base` the segment's settlement, `report` that settlement adjusted by the recall evidence and `curve` the cumulative net of the report, all priced on the formulas' own objects before they are written. `status` is `{ sealed, priced, partial }`: the segment holds a committed compaction, at least one of its compactions has figures, and one of them has none beside those that have. `report` and `curve` are `null` where the segment is not priced and where the evidence holds no `activity`; a priced segment whose evidence holds no `recall` has a report whose `recall` is `null`.
 */
export function answerWireOf({
  epoch, attempts, tailCalls, recall, activity,
}) {
  const base = settlementForSegment(attempts, { epoch, tailCalls });
  const priced = base.rows.some(({ saved }) => saved !== null);
  const status = { sealed: base.count > 0, priced, partial: priced && base.rows.some(({ saved }) => saved === null) };
  const adjusted = priced && activity !== undefined ? settlementWithRecall(base, recall) : null;
  return {
    base: settlementWireOf(base),
    report: adjusted === null ? null : reportWireOf(adjusted),
    curve: adjusted === null ? null : paybackCurveOf(adjusted),
    status,
  };
}
