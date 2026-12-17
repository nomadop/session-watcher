// lib/compaction-display.js — the settlement's display derivations, a Node-free leaf that imports nothing: the display segment and ordinal of an attempt, the status a row shows, the unexpected cache rebuild, the cold summary call and the payback percent. The browser's monitor reads all of them from here; the pricing in `lib/compaction-economics.js` reads the segment, the ordinal and the percent, so both name those one way.

/** The count of epoch boundaries before an attempt's first record: the segment it belongs to, the first where the host sends none. */
export const segmentOf = ({ epoch }) => epoch ?? 0;

/**
 * The display segment and ordinal of each attempt of `attempts` by its id, `{ epoch, ordinal }`: the segment is the host's count of the epoch boundaries before the attempt's first record, plus one (a row from a host that sends none reads as the first), and the ordinal its place, counted from one, among the attempts of that segment in the order the host returned them. A segment no attempt began in takes no number from the others.
 * It is for presentation alone; no row identity, selection or resource key reads it.
 */
export function ordinalsOf(attempts) {
  const counts = new Map();
  return Object.fromEntries(attempts.map((attempt) => {
    const { id } = attempt;
    const segment = segmentOf(attempt) + 1;
    const ordinal = (counts.get(segment) ?? 0) + 1;
    counts.set(segment, ordinal);
    return [id, { epoch: segment, ordinal }];
  }));
}

/** The payback progress, in percent, at which a compaction counts as paid back. */
export const PAID_BACK_PERCENT = 100;
const PERCENT = 100;

/** What `saved` is of `cost` in whole percent, rounded down on the exact figures; it has no ceiling. */
export const paybackPercent = (saved, cost) => Math.floor(saved * PERCENT / cost);

/** The share, in percent, past which a cache miss draws a warning: of the previous compaction's context that a cache rebuild may exceed the context's growth by before it counts as unexpected, and of the context before a compaction (`contextChange.before`) that its summary call's cache read may fall short of before the call counts as cold. */
export const MISS_WARNING_PERCENT = 30;

/**
 * The ids, as a Set, of the committed attempts of `attempts` whose cache rebuild was unexpected. A compaction's rebuild (`miss`) is what the first call after it did not read from the cache; where the cache held, it is the context the segment grew by since the previous compaction, `after` less the previous one's `after`. The rebuild is unexpected when it exceeds that growth by more than `MISS_WARNING_PERCENT` of the previous compaction's `after`; a context that shrank has a negative growth.
 * The previous compaction is the nearest committed one before it in its segment, ascending by id: a failed, cancelled or running attempt is none, and a committed one whose own `after` is unknown is the previous one all the same, so the compaction after it has none to compare with. A compaction with no previous one, no known `after` or `miss`, or a previous `after` that is not positive is not in the Set.
 * It is for presentation alone; no row identity, selection or resource key reads it.
 */
export function unexpectedMissOf(attempts) {
  const committed = attempts.filter(({ status }) => status === 'committed').sort((a, b) => a.id - b.id);
  const previousAfter = new Map();
  const unexpected = new Set();
  for (const attempt of committed) {
    const { id, contextChange } = attempt;
    const segment = segmentOf(attempt);
    const { after, miss } = contextChange ?? {};
    const previous = previousAfter.get(segment);
    if (previous > 0 && Number.isFinite(after) && Number.isFinite(miss) && (miss - (after - previous)) * PERCENT > MISS_WARNING_PERCENT * previous) unexpected.add(id);
    previousAfter.set(segment, Number.isFinite(after) ? after : null);
  }
  return unexpected;
}

/**
 * Whether a summary call read too little of its context from the cache: `usage` is the call's `{ cacheRead }`, `before` the context of the main call it summarizes after, which the call shares its prefix with. The call is cold when its cache read falls short of `before` by more than `MISS_WARNING_PERCENT` of it.
 * Where `before` is not a positive number, as for an attempt that did not commit, the call is cold only when it read nothing from the cache; a call with no usage is not.
 * It is for presentation alone.
 */
export function isColdCall(usage, before) {
  if (usage === null) return false;
  return before > 0 ? (before - usage.cacheRead) * PERCENT > MISS_WARNING_PERCENT * before : usage.cacheRead === 0;
}

/** The status an attempt shows: `paid` for a committed one whose progress in `payback` (the host's, by attempt id) has reached `PAID_BACK_PERCENT`, else its own status, which stays what the host gave and decides everything else. */
export const shownStatusOf = (attempt, payback) => (attempt.status === 'committed' && payback[attempt.id] >= PAID_BACK_PERCENT ? 'paid' : attempt.status);
