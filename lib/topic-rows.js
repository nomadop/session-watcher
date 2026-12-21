// Project frozen topic rows without opening their sources: a topic's rendered rows, directory entries for a loaded lineage, and query documents for the caller's project.
import { distinctLiterals } from './history-grep.js';
import { TOPIC_OUTSIDE_LINE, renderHistory } from './history-render.js';

// Strip source-relative addresses, preserving a delivered opening because it names no row.
function unaddressed(item) {
  const bare = ({ result, ...row }) => ({ ...row, row: null });
  if (item.row) return { ...item, row: bare(item.row) };
  const { opening, ...block } = item.block;
  return {
    ...item,
    block: { ...block, unavailable: true, rows: block.rows.map(bare), ...opening?.kind === 'delivered' ? { opening } : {} },
  };
}

/**
 * The text of the rows of a topic. A row of a handoff of the lineage goes under the member of that handoff, one header for all the rows of the handoff whichever source each was read from, its addresses `S{k}:{n}` of the member.
 * Any other row goes under the header of the source it was frozen from, the header of the rows next to each other of one handoff and one source, which are not regrouped. The sources outside the lineage are numbered `L1`, `L2`… in the
 * order they first appear in, by source (the locator, or the session where there is none) and not by handoff: the label of a row is its number, so its addresses are `L{k}:{n}`, and the locator is printed once, on the header of the
 * first member of its source, the header of a later member of it the number alone. A source with no locator has its session in place of the locator, and its items have no address. Where some row is not of the lineage the text opens
 * with `TOPIC_OUTSIDE_LINE` and an empty line.
 *
 * @param {{ rows: object[], lineage: Array<{ handoffId: number|null, sourceLabel: string|null }> }} args - `rows` as `Store.topicRowsOfTopic` returns them, in that order; `lineage` as `forLoadedHandoff` gives it, empty where no handoff is loaded
 * @returns {string}
 */
export function renderTopicRows({ rows, lineage }) {
  const position = new Map(lineage.map((entry, index) => [entry.handoffId, index]));
  const numbers = new Map();
  const members = [];
  let outside = false;
  for (const row of rows) {
    const index = position.get(row.handoffId);
    const locator = row.sourceLocator || null;
    let of;
    if (index === undefined) {
      outside = true;
      const source = locator ?? row.sessionId;
      const first = !numbers.has(source);
      if (first) numbers.set(source, numbers.size + 1);
      of = { key: `${row.handoffId}\n${source}`, label: `L${numbers.get(source)}`, sourceLabel: first ? source : '' };
    } else of = { key: String(row.handoffId), label: `S${index + 1}`, sourceLabel: lineage[index].sourceLabel };
    const item = index === undefined && locator === null ? unaddressed(row.content) : row.content;
    const last = members.at(-1);
    if (last?.key === of.key) last.items.push(item);
    else members.push({ ...of, items: [item] });
  }
  const text = renderHistory({ members });
  return outside ? `${TOPIC_OUTSIDE_LINE}\n\n${text}` : text;
}

/**
 * The rows the handoffs of a lineage registered, as `Store.topicRowsOfHandoffs` returns them. A lineage entry with no handoff (the segment a handoff is being made of) holds none. Throws where the table cannot be read.
 *
 * @param {{ topicRowsOfHandoffs: Function }} store
 * @param {Array<{ handoffId: number|null }>} lineage
 * @returns {Array<{ seq: number, handoffId: number, topicKey: string, topicTitle: string, literals: string[] }>}
 */
export const topicRowsOfLineage = (store, lineage) => store.topicRowsOfHandoffs(lineage.flatMap(({ handoffId }) => (handoffId == null ? [] : [handoffId])));

/**
 * One directory entry per normalized title, ordered by its first row in ascending handoff id and write order, with the title of that row.
 *
 * @param {Array<{ topicKey: string, topicTitle: string }>} rows - `topicRowsOfLineage`'s, in that order
 * @returns {Array<{ position: number, title: string }>}
 */
export function directoryTopicsOf(rows) {
  const first = new Map();
  for (const { topicKey, topicTitle } of rows) if (!first.has(topicKey)) first.set(topicKey, { position: first.size, title: topicTitle });
  return [...first.values()];
}

/**
 * Query documents of a project: one per normalized title, in first-registration order, with the earliest title and the union of the literals under ASCII fold.
 *
 * @param {Array<{ topicKey: string, topicTitle: string, literals: string[] }>} rows - `Store.topicRowsOfProject`'s, in ascending handoff id and write order
 * @returns {Array<{ title: string, literals: string[] }>}
 */
export function queryDocumentsOf(rows) {
  const documents = new Map();
  for (const { topicKey, topicTitle, literals } of rows) {
    if (!documents.has(topicKey)) documents.set(topicKey, { title: topicTitle, literals: [] });
    documents.get(topicKey).literals.push(...literals);
  }
  return [...documents.values()].map(({ title, literals }) => ({ title, literals: distinctLiterals(literals) }));
}

/**
 * The directory input for a load, or null if its rows cannot be read or projected. Null asks the page to show the directory fallback without dropping its notes.
 *
 * @param {{ store: object, lineage: object[] }} args
 * @returns {Array<{ position: number, title: string }>|null}
 */
export function directoryInputOf({ store, lineage }) {
  try {
    return directoryTopicsOf(topicRowsOfLineage(store, lineage));
  } catch (err) {
    if (process.env.SW_DEBUG) console.error('[topic_directory_input]', err);
    return null;
  }
}
