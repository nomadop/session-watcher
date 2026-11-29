// lib/turn-page.js — the single Turn Page Operation (`CONTEXT.md`): window selection, lazy
// per-Source read, budget accounting and the frozen page text. The three product faces
// — `load_handoff`, `GET /api/turn/page` and the `turn_page` tool — all call buildTurnPage directly;
// none of the three orchestrates these steps itself. The page a handoff load injects is the only variant with a carrier region
// (`carrierRegion`).
// A reader of the page's structure rather than its text calls selectTurnPage, which buildTurnPage renders.
import { DEFAULT_CTP } from './constants.js';
import { CARRIER_TOKEN_BUDGET, estimateWireTokens, isWithinHistoryBudget } from './turn-history-budget.js';
import {
  activePathOrdinals, admitsTurn, createHistoryReader, labelHistorySources, parseTurnPageBoundary,
  projectTurnRecord, turnAddress,
} from './turn.js';

// The `before` boundary resolves mechanically or not at all — every rejection is this one error, with
// no echo of the input. Callers map it to 404 { error: 'not_found' }.
const notFound = () => Object.assign(new Error('not_found'), { code: 'not_found' });

// The shared layer holds no prose of its own: a missing notice is a construction fault, not a runtime
// one, so it fails loud rather than opening the page with an empty first line.
function invariant(ok, message) {
  if (!ok) throw new Error(`turn page invariant: ${message}`);
}

const physicalLines = (text) => String(text).replace(/\r\n?/g, '\n').split('\n');

const roleLines = (pad, role, text) => physicalLines(text).map(line => `${pad}| ${role}: ${line}`);

// The blank pad of a record's rows under its address: as wide as the address and its space.
const padOf = (label, t) => (t === null ? '' : ' '.repeat(turnAddress(label, t).length + 1));

const rowLines = (pad, { text, user }) => roleLines(pad, user ? 'U' : 'A', text);

/**
 * Render one Turn Record. Multi-line shaping happens HERE and nowhere else: the stored value and the
 * text search indexes stay byte-identical. Newlines are unified first, then every physical line
 * (empty ones included) gets its own role prefix, so no history content is ever a bare page line.
 * An unverified record has no address, therefore no prefix and no leading pad. After its note, a record
 * lists its carrier `rows` in the order it holds them, each as the role its row says.
 */
function renderRecord(label, record) {
  const address = record.t === null ? null : turnAddress(label, record.t);
  const pad = padOf(label, record.t);
  const rows = physicalLines(record.u).map((line, i) => `${i === 0 && address ? `${address} ` : pad}| U: ${line}`);
  if (record.note != null) rows.push(...roleLines(pad, 'A', record.note));
  for (const row of record.rows ?? []) rows.push(...rowLines(pad, row));
  return rows.join('\n');
}

/**
 * Render a whole page from the chosen entries, oldest first. A header opens each run of entries of one
 * lineage member, so two members that name one session and one Source still open their own blocks.
 */
function renderPage(entries, notice) {
  const blocks = [notice];
  let openIndex = null;
  for (const entry of entries) {
    if (entry.index !== openIndex) {
      // The Source's own label, not the session id: `T` on every row below is that Source's row as
      // `grep -n` numbers it, and Claude Code's label carries the session identity inside it. Keeping it
      // on the header line means the budget already measures it, because the page is measured as
      // rendered text.
      blocks.push(`${entry.label}  ${entry.sourceLabel}`);
      openIndex = entry.index;
    }
    blocks.push(renderRecord(entry.label, entry.record));
  }
  return blocks.join('\n\n');
}

const unifyNewlines = text => physicalLines(text).join('\n');

/**
 * The turns of the newest lineage member of a page, as structure, from the `entries` `selectTurnPage` chose: for each record in page order its `address` (null for a record with no address), its `user` text and its `note` (null where
 * the record has none, which an empty note is not), newlines unified as the page writes them, and its carrier `rows`, `{ text, user }` each, none for an ordinary record. Older members' records are left out and none added in their place.
 *
 * @param {object[]} entries - a page's entries, oldest first
 * @returns {{ address: string|null, user: string, note: string|null, rows: { text: string, user: boolean }[] }[]}
 */
export function newestMemberTurns(entries) {
  return entries.filter(({ index }) => index === entries.at(-1).index).map(({ label, record }) => ({
    address: record.t === null ? null : turnAddress(label, record.t),
    user: unifyNewlines(record.u),
    note: record.note == null ? null : unifyNewlines(record.note),
    rows: (record.rows ?? []).map(({ text, user }) => ({ text: unifyNewlines(text), user })),
  }));
}

// listTurnNotes has no ORDER BY, so the page establishes its own order. An addressable session sorts
// on the runtime T alone. An unverified session has no T to sort on, so those records order by
// anchor uuid, an order that is deterministic but not conversation time: the transcript-assigned
// key every stored record carries, where source_timestamp is neither unique nor a page coordinate.
// Pinned by test/turn-page.test.js `未定位记录按 anchor uuid 升序`.
const byOrdinal = (a, b) => a.record.t - b.record.t;
const byAnchor = (a, b) => (a.anchorUuid < b.anchorUuid ? -1 : a.anchorUuid > b.anchorUuid ? 1 : 0);

/**
 * Project one lineage member into its ordered, page-eligible Turn Records: the session's stored notes that
 * the entry's `window` admits (`admitsTurn`), so members that name one session hold disjoint records.
 *
 * Three outcomes stay distinct: an unreadable Source makes the whole session unverified
 * (`t: null`, kept — `CONTEXT.md` Unverified Turn Record); an identity present in a non-empty ordinals
 * map is a normal addressed record; one absent from a non-empty map is an ABANDONED turn and is dropped,
 * which is what keeps `t: null` meaning an unreadable Source and nothing else.
 *
 * Exported because locate reads adjacency from the same array: `records` order is the only order in
 * which two entries are neighbours, since `source_timestamp` can invert against `T`.
 *
 * @param {object} store
 * @param {object} entry - one labelled lineage entry
 * @param {function} readSource - `(sourceLocator) => { readable, turns, carrierRows }` or a Promise of it; awaited
 * @returns {Promise<{ readable: boolean, records: object[], carrierRows: object[] }>}
 */
export async function projectSession(store, entry, readSource) {
  // The complete multi-epoch projection: the active path spans every compact epoch, where the
  // production capture's current-epoch suffix would judge every pre-compact turn unverifiable.
  const { readable, turns, carrierRows } = await readSource(entry.sourceLocator);
  const ordinals = readable ? activePathOrdinals(turns) : null;
  const addressable = ordinals !== null && ordinals.size > 0;

  const records = [];
  for (const row of store.listTurnNotes(entry.sessionId)) {
    if (!admitsTurn(entry, row.sourceTimestamp)) continue;
    const record = projectTurnRecord(row, ordinals);
    if (record.t === null && addressable) continue;
    records.push({
      index: entry.index, label: entry.label, sessionId: entry.sessionId,
      sourceLabel: entry.sourceLabel, record, anchorUuid: row.anchorUuid,
    });
  }
  records.sort(addressable ? byOrdinal : byAnchor);
  return { readable, records, carrierRows };
}

/**
 * The carrier region of a lineage member's newest page, over its `records` (oldest first) and the `carrierRows` its Source
 * holds. The rows of the member's window (`admitsTurn`) are filled newest to oldest under CARRIER_TOKEN_BUDGET, measured as
 * the page measures, and the fill stops at the first row that does not fit or that no turn of the member holds; a row of a
 * user's own message that opens one of the turns is that turn's user line already and is no row. `cut` is the index of the
 * record the oldest admitted row falls in, and `entries()` the member's records from it on as the page shows them: the record
 * at `cut` keeps its note and gains the admitted rows from there on, a later record is its user line and its own rows, and
 * a later record that holds no row stays as it is. Null when no row is admitted.
 *
 * @param {object[]} records - a member's page-eligible records, as `projectSession` answers them
 * @param {object[]} carrierRows - `{ time, seq, text, user }` in timeline order
 * @param {object} entry - the member's labelled lineage entry
 */
function carrierRegionOf(records, carrierRows, entry) {
  if (records.length === 0 || records[0].record.t === null) return null;
  const heads = new Set(records.map(({ record }) => record.t));
  const candidates = carrierRows.filter(row => admitsTurn(entry, row.time) && !(row.user && heads.has(row.seq)));
  const turnOf = seq => records.findLastIndex(({ record }) => record.t <= seq);
  const textOf = placed => placed.map(({ row, turn }) => rowLines(padOf(entry.label, records[turn].record.t), row).join('\n')).join('\n');
  let admitted = [];
  for (let i = candidates.length - 1; i >= 0; i--) {
    const turn = turnOf(candidates[i].seq);
    if (turn < 0) break;
    const placed = [{ row: candidates[i], turn }, ...admitted];
    if (estimateWireTokens({ turn_page: textOf(placed) }, DEFAULT_CTP) > CARRIER_TOKEN_BUDGET) break;
    admitted = placed;
  }
  if (admitted.length === 0) return null;
  const cut = admitted[0].turn;
  return {
    cut,
    entries: () => records.slice(cut).map((each, at) => {
      const rows = admitted.filter(({ turn }) => turn === cut + at).map(({ row }) => row);
      if (at === 0) return { ...each, record: { ...each.record, rows } };
      if (rows.length === 0) return each;
      const { note: _note, ...bare } = each.record;
      return { ...each, record: { ...bare, rows } };
    }),
  };
}

/**
 * Choose one page of history turns for a lineage: the only path that selects, budgets and lazily reads it.
 *
 * Filling runs newest → oldest and re-measures the full candidate page on every step, so `n` is
 * derived, never a parameter. It stops at the first record that does not fit and opens no older
 * member's Source after that. CTP is fixed at DEFAULT_CTP for the whole turn chain — the
 * calling session's CTP is never read, so one page measures the same under load and under HTTP.
 *
 * @param {object} args
 * @param {object} args.store - Store instance (turn_note reads only)
 * @param {Array<object>} args.lineage - Oldest → newest, as lib/lineage.js returns it
 * @param {string|null} [args.before] - `S{k}` for that member's end, or `S{k}:{T}` for the record ahead
 *        of that turn: a label alone includes the member's newest turn, an addressed boundary excludes
 *        the turn it names
 * @param {object} args.dialogueSource - the Harness DialogueSource Adapter
 * @param {object} args.dialogueProjection - the Harness-bound Dialogue Adapter
 * @param {string} args.notice - the Harness's page-opening sentence; a required non-empty string
 * @param {boolean} [args.carrierRegion=false] - whether the newest page has its carrier region, which is the switch of the page a
 *        handoff load injects: the pages of `turn_page` and `GET /api/turn/page` leave it off. With it on and no `before`, the
 *        newest member's Source alone is asked for carrier rows
 * @returns {Promise<{ entries: object[], nextBefore: string|null }>} the page's entries, oldest first, each a record of
 *          a lineage member as `projectSession` holds it, with its carrier `rows` where the page has a carrier region;
 *          none when the window is empty AND when not even one turn fits — neither is an error to retry
 * @throws Rejects with an error carrying `code: 'not_found'` for any `before` that does not resolve
 *         mechanically
 */
export async function selectTurnPage({ store, lineage, before = null, carrierRegion = false, dialogueSource, dialogueProjection, notice }) {
  invariant(typeof notice === 'string' && notice.length > 0, 'notice is required');
  const sources = labelHistorySources(lineage);
  const withRegion = carrierRegion && before == null;
  // Carrier rows are asked of the newest member's Source alone. A Source goes to one of the two readers, so it is read once however many members name it.
  const newestLocator = sources.at(-1)?.sourceLocator;
  const readWithRows = createHistoryReader({ dialogueSource, dialogueProjection }, { carrierRows: true });
  const readWithoutRows = createHistoryReader({ dialogueSource, dialogueProjection });
  const readSource = locator => (withRegion && locator === newestLocator ? readWithRows : readWithoutRows)(locator);
  const parsed = new Map();
  const sessionAt = (index) => {
    if (!parsed.has(index)) parsed.set(index, projectSession(store, sources[index], readSource));
    return parsed.get(index);
  };

  const boundary = before == null ? null : await resolveBefore(before, sources, sessionAt);
  const newestIndex = boundary ? boundary.index : sources.length - 1;
  // Only the newest page of the newest member has a carrier region.
  let region = null;
  if (withRegion && newestIndex >= 0) {
    const { records, carrierRows } = await sessionAt(newestIndex);
    region = carrierRegionOf(records, carrierRows, sources[newestIndex]);
  }
  const windowAt = async (index) => {
    const { records } = await sessionAt(index);
    // The records past the turn the carrier region opens in are the region's own, so the turn records end there.
    if (region && index === newestIndex) return records.slice(0, region.cut + 1);
    // A label-only boundary selects the whole window: the member's end is where the page starts, so
    // there is no record to cut against.
    if (!boundary || index !== boundary.index || boundary.t === null) return records;
    return records.filter(e => e.record.t < boundary.t);
  };

  let entries = [];        // oldest first — the render order
  let olderRemains = false;
  fill:
  for (let index = newestIndex; index >= 0; index--) {
    // A fill that ends exactly on a member boundary projects the next older member, opening its Source
    // unless a newer member of the same session already did, before the budget rejects its first record —
    // olderRemains is not knowable any other way.
    const window = await windowAt(index);
    for (let i = window.length - 1; i >= 0; i--) {
      const candidate = [window[i], ...entries];
      const rendered = renderPage(candidate, notice);
      if (!isWithinHistoryBudget(estimateWireTokens({ turn_page: rendered }, DEFAULT_CTP))) {
        olderRemains = true;
        break fill;
      }
      entries = candidate;
    }
  }

  if (entries.length === 0) return { entries, nextBefore: null };
  // The newest record the fill took is the one the region opens in; the region gives it back with its rows, and the records behind it.
  if (region) entries = [...entries.slice(0, -1), ...region.entries()];
  // A `t: null` page head has no legal S:T boundary to hand back, so the cursor is omitted rather
  // than invented in a second form.
  const head = entries[0].record;
  const nextBefore = olderRemains && head.t !== null ? turnAddress(entries[0].label, head.t) : null;
  return { entries, nextBefore };
}

/**
 * Build one page of history turns for a lineage: the entries `selectTurnPage` chooses, rendered.
 *
 * @param {object} args - `selectTurnPage`'s
 * @returns {Promise<{ turnPage: string, nextBefore: string|null }>} `{ turnPage: '', nextBefore: null }`
 *          when the window is empty AND when not even one turn fits — neither is an error to retry
 */
export async function buildTurnPage(args) {
  const { entries, nextBefore } = await selectTurnPage(args);
  return entries.length === 0 ? { turnPage: '', nextBefore: null } : { turnPage: renderPage(entries, args.notice), nextBefore };
}

/**
 * Resolve a page boundary against the lineage. A label alone names a lineage member and the page starts
 * at its end, so membership in the lineage is the whole requirement — an unreadable Source there yields
 * unverified records, which is what an unreadable Source yields everywhere else, and resolution opens no
 * Source at all. A label with a `T` keeps the stricter demand of an exclusive turn boundary: exact label,
 * exact T, a readable member holding an active persisted record at that very T — no timestamp, no array
 * index, no nearest-T guess.
 */
async function resolveBefore(before, sources, sessionAt) {
  const parsed = parseTurnPageBoundary(before);
  if (!parsed) throw notFound();
  const index = sources.findIndex(entry => entry.label === parsed.label);
  if (index < 0) throw notFound();
  if (parsed.sourceOrdinal === null) return { index, t: null };
  const t = parsed.sourceOrdinal;
  if (!(await sessionAt(index)).records.some(entry => entry.record.t === t)) throw notFound();
  return { index, t };
}
