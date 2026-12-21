// lib/topic-register.js — the registration of the topics a handoff settled: what `prepare_handoff` is given as keywords becomes the rows of the topic table (`lib/store.js` `insertTopicRows`), the units of the
// segment the handoff closes that the literals of a topic choose, each frozen as `history_grep` prints it. The module reads the segment through a reader and the shared scan and touches neither the Store
// nor a running session, so the same call serves a new handoff and the revision of one.
//
// What counts as a hit, which unit a hit belongs to and how a unit prints are `history_grep`'s (`createHistoryScan`, `itemsOf`, `printItem`); nothing of them is written again here. The segment is the one
// member the handoff closes: the reader is built over the whole lineage, so that labels and openings are the ones `history_grep` gives, but only the hits of that member are taken.
import { DEFAULT_CTP, TOPIC_REGISTER_TOKENS } from './constants.js';
import { KEYWORD_REASONS, overBudgetReason } from './handoff-keywords.js';
import { createHistoryScan, foldAscii, itemsOf } from './history-grep.js';
import { itemLines, printItem } from './history-render.js';
import { estimateTextTokens } from './turn-history-budget.js';

// The label the units are printed under to be measured: a unit's size does not depend on which member it is shown under, only its labels' length does, so any one label of fixed length does.
const MEASURE_LABEL = 'S1';

// A printed item as the topic table keeps it: the address of an opening is the reader's, written with the member that holds the row, and is dropped; its row number stays, and the address is written
// where the item is shown.
function frozen(item) {
  if (!item.block?.opening?.address) return item;
  const { address, ...opening } = item.block.opening;
  return { ...item, block: { ...item.block, opening } };
}

const volumeOf = items => estimateTextTokens(items.map(item => itemLines(MEASURE_LABEL, item).join('\n')).join('\n\n'), DEFAULT_CTP);

/**
 * The rows the topics of a submission freeze into, and the verdict on each literal.
 *
 * Each topic of `received` is judged alone. A literal that no row and no note of the segment holds is refused as not found. The others are tried in the order of the rows and notes each is found in
 * alone, fewest first, those with as many as another in the order they were sent: a literal is kept when the units that the literals kept so far and it choose, printed as `history_grep` prints them, take
 * no more than `TOPIC_REGISTER_TOKENS` tokens, and refused with the number it is found in (`overBudgetReason`) when they take more, the next literal being tried all the same. The budget is a topic's own,
 * of this registration alone. The rows are the units of the last literals kept, one row to a unit, each with every kept literal that chose it; a topic that kept no literal has none.
 *
 * @param {{ handoff: { sessionId: string, projectId: string|null, transcriptPath: string|null }, reader: object, member: number,
 *   received: { topics: Array<{ key: string, topic: string, literals: string[] }> } }} args
 *   - `handoff` is what the rows are written with: the session and the source of the segment scanned, and the project of the handoff the rows go under, `reader` is `createBlockReader`'s over the lineage the handoff has, `member` the index in it of the segment the handoff closes and `received` is `receiveKeywords`'
 * @returns {Promise<{ rows: object[], reasonOf: (key: string, literal: string) => string|null }>} `rows` as `insertTopicRows` takes them but for the `handoff_id`; `reasonOf` as `settleKeywords` takes it.
 *   Rejects where a read of the scan does.
 */
export async function registerTopics({ handoff, reader, member, received }) {
  const hitsOf = async literals => createHistoryScan({ reader, literals }).hitsOf(member);
  const found = new Map();
  const entriesOf = async (literal) => {
    const key = foldAscii(literal);
    if (!found.has(key)) found.set(key, (await hitsOf([literal])).length);
    return found.get(key);
  };
  const refusals = new Map();
  const rows = [];
  for (const topic of received.topics) {
    const counted = [];
    for (const literal of topic.literals) {
      const entries = await entriesOf(literal);
      if (entries === 0) refusals.set(`${topic.key}\n${foldAscii(literal)}`, KEYWORD_REASONS.notFound);
      else counted.push({ literal, entries });
    }
    counted.sort((a, b) => a.entries - b.entries);
    let kept = [];
    let units = null;
    for (const { literal, entries } of counted) {
      const trial = [...kept, literal];
      const hits = await hitsOf(trial);
      const items = itemsOf(hits).map(entry => ({ ...entry, item: frozen(printItem(entry.item)) }));
      if (volumeOf(items.map(({ item }) => item)) > TOPIC_REGISTER_TOKENS) {
        refusals.set(`${topic.key}\n${foldAscii(literal)}`, overBudgetReason(entries));
        continue;
      }
      kept = trial;
      units = { hits, items };
    }
    if (units === null) continue;
    const chosenBy = new Map();
    for (const hit of units.hits) {
      if (!chosenBy.has(hit.unit)) chosenBy.set(hit.unit, new Set());
      for (const literal of hit.literals) chosenBy.get(hit.unit).add(literal);
    }
    for (const { unit, item } of units.items) {
      rows.push({
        projectId: handoff.projectId ?? null,
        topicKey: topic.key,
        topicTitle: topic.topic,
        sessionId: handoff.sessionId,
        sourceLocator: handoff.transcriptPath ?? null,
        unitKind: item.row ? 'row' : 'block',
        unitAt: unit.at,
        content: item,
        literals: kept.filter(literal => chosenBy.get(unit).has(literal)),
      });
    }
  }
  return { rows, reasonOf: (key, literal) => refusals.get(`${key}\n${foldAscii(literal)}`) ?? null };
}
