// lib/handoff-keywords.js — the keywords of a handoff (`CONTEXT.md` Handoff Keywords): a table of topics, each a few literals, that a handoff inherits from the parent edge of the lineage and
// grows by what its segment settled. The module owns what a submission is taken to say, the proof of a literal in the lineage, how the table grows and the form it is stored in, so
// `prepare_handoff` of both hosts shares one rule.
//
// A table is `[{ topic, literals }]`: the topics in the order they entered, the literals of a topic in the order they were kept. A topic is the same topic by `keywordTopicKey`, a literal
// the same literal by its ASCII fold (`distinctLiterals`), and a table only grows. A submission is read in two steps: `receiveKeywords` takes it apart by shape and names the literals that
// need a verdict, `settleKeywords` applies the verdicts and returns the grown table, the count of literals really added and the refusals. Nothing of a refusal fails the handoff.
import { KEYWORD_MAX_UNITS } from './constants.js';
import { createHistoryScan, foldAscii, unitsByLiteral } from './history-grep.js';
import { isWithinRowCap } from './history-render.js';

/** The sentence each refusal carries; `rejected` entries name the literal or the topic they refuse and one of these. */
export const KEYWORD_REASONS = Object.freeze({
  notFound: 'not found as written; copy it exactly from where it was printed',
  tooCommon: 'found in too many places; use a longer or rarer fragment',
  lineBreak: 'contains a line break; use one line of it',
  tooLong: 'longer than one row; use a shorter fragment',
  blank: 'empty',
  shape: 'not a { topic, literals } item',
  topicNotStored: 'no literal of this topic was kept, so the topic was not stored',
  notArray: 'keywords is not an array of { topic, literals } items',
});

const ARRAY_WORDS = "Keywords mark what this segment settled that a later session may need again and no file holds: a figure found, a standard or property set, a direction rejected, a term coined, a verbal authorization. Leave out commits, files, plans and progress. Pass none when nothing qualifies. Earlier handoffs' keywords carry over on their own; pass only new topics and new literals. A rejected literal may be resubmitted with the load_token, or left out.";
const TOPIC_WORDS = "The matter its literals settle, named in words that read without this conversation; or a topic as the load page or history_topics prints it, to add to it.";
const LITERALS_WORDS = "Short strings copied exactly as the conversation printed them, distinctive enough to turn up only where it was settled: a figure, a term, the user's own phrase, the decisive fragment of an error.";

/**
 * The words both hosts register for the parameter `keywords`: one text, since the schema each registers takes any value (a batch is refused item by item by `settleKeywords`, never by the
 * tool's own check) and so carries no description of its items.
 */
export const KEYWORDS_WORDS = Object.freeze({
  keywords: `${ARRAY_WORDS} Pass an array of { topic, literals } objects. topic: ${TOPIC_WORDS} literals: an array of strings. ${LITERALS_WORDS}`,
});

/**
 * The key two topics are one topic by: trimmed, A–Z folded to lower case and each run of white space one space.
 *
 * @param {string} topic
 * @returns {string}
 */
export const keywordTopicKey = topic => foldAscii(topic.trim()).replace(/\s+/g, ' ');

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

// The sentence a literal that is a string is refused with before any log is read, or null.
function literalRefusal(literal) {
  if (literal.trim() === '') return KEYWORD_REASONS.blank;
  if (/[\r\n]/.test(literal)) return KEYWORD_REASONS.lineBreak;
  return isWithinRowCap(literal) ? null : KEYWORD_REASONS.tooLong;
}

/**
 * What `keywords` says, taken apart by shape against the table `base` it will be added to.
 *
 * `items` follow the submission in order, each `{ refusal }` where the item or the whole value has no shape, or `{ topic, key, entries }` where `entries` follow the item's literals,
 * each `{ literal }` or `{ refusal }`. A literal that is no string is refused as `{ topic, literal, reason }` with the value as it was sent. A literal string that the topic of `base` holds, or that
 * an earlier literal of the same topic in this submission was (by ASCII fold, whatever became of that one), is dropped before it is judged, so it has no entry and a refusal is made once; another
 * topic's copy is its own. `pending` are the literals that need a verdict, distinct by ASCII fold. `keywords` absent (undefined) says nothing; null is a value that is no array.
 *
 * @param {*} keywords
 * @param {Array<{ topic: string, literals: string[] }>} base
 * @returns {{ items: object[], pending: string[] }}
 */
export function receiveKeywords(keywords, base) {
  if (keywords === undefined) return { items: [], pending: [] };
  if (!Array.isArray(keywords)) return { items: [{ refusal: { reason: KEYWORD_REASONS.notArray } }], pending: [] };
  const seen = new Map();
  for (const { topic, literals } of base) {
    const key = keywordTopicKey(topic);
    if (!seen.has(key)) seen.set(key, new Set());
    for (const literal of literals) seen.get(key).add(foldAscii(literal));
  }
  const pending = [];
  const asked = new Set();
  const items = keywords.map((item) => {
    if (!isObject(item) || typeof item.topic !== 'string') return { refusal: { reason: KEYWORD_REASONS.shape } };
    const { topic } = item;
    const list = typeof item.literals === 'string' ? [item.literals] : item.literals;
    if (!Array.isArray(list)) return { refusal: { topic, reason: KEYWORD_REASONS.shape } };
    const key = keywordTopicKey(topic);
    if (!seen.has(key)) seen.set(key, new Set());
    const entries = [];
    for (const literal of list) {
      if (typeof literal !== 'string') {
        entries.push({ refusal: { topic, literal, reason: KEYWORD_REASONS.shape } });
        continue;
      }
      const folded = foldAscii(literal);
      if (seen.get(key).has(folded)) continue;
      seen.get(key).add(folded);
      const reason = literalRefusal(literal);
      if (reason !== null) {
        entries.push({ refusal: { topic, literal, reason } });
        continue;
      }
      entries.push({ literal });
      if (!asked.has(folded)) {
        asked.add(folded);
        pending.push(literal);
      }
    }
    return { topic, key, entries };
  });
  return { items, pending };
}

/**
 * The table `base` grows into by a submission `received` (`receiveKeywords`), and what was refused. `reasonOf(literal)` is the sentence a literal is refused with, or null where it is kept.
 * Items are applied in order: an entry with a reason is refused beside its topic, any other is added to the end of its topic. A topic enters at the end of the table with its first kept literal.
 * Once every item is applied, a topic that items sent entries for and the table does not hold is refused as a topic, once, after the refusals of the first item that sent it; a topic the table
 * holds never is, whichever item kept its literal. `added` counts what was really added.
 *
 * @param {Array<{ topic: string, literals: string[] }>} base
 * @param {{ items: object[] }} received
 * @param {(literal: string) => string|null} reasonOf
 * @returns {{ table: Array<{ topic: string, literals: string[] }>, added: number, rejected: object[] }}
 */
export function settleKeywords(base, { items }, reasonOf) {
  const table = base.map(({ topic, literals }) => ({ topic, literals: [...literals] }));
  const byKey = new Map();
  for (const entry of table) if (!byKey.has(keywordTopicKey(entry.topic))) byKey.set(keywordTopicKey(entry.topic), entry);
  const outcomes = [];
  let added = 0;
  for (const item of items) {
    if (item.refusal) {
      outcomes.push({ refused: [item.refusal] });
      continue;
    }
    const refused = [];
    let target = byKey.get(item.key);
    const literals = target ? target.literals : [];
    for (const entry of item.entries) {
      if (entry.refusal) {
        refused.push(entry.refusal);
        continue;
      }
      const reason = reasonOf(entry.literal);
      if (reason !== null) {
        refused.push({ topic: item.topic, literal: entry.literal, reason });
        continue;
      }
      literals.push(entry.literal);
      added += 1;
      if (target === undefined) {
        target = { topic: item.topic, literals };
        table.push(target);
        byKey.set(item.key, target);
      }
    }
    outcomes.push({ refused, key: item.key, topic: item.topic, sent: item.entries.length > 0 });
  }
  const rejected = [];
  const announced = new Set();
  for (const { refused, key, topic, sent } of outcomes) {
    rejected.push(...refused);
    if (sent && !byKey.has(key) && !announced.has(key)) {
      announced.add(key);
      rejected.push({ topic, reason: KEYWORD_REASONS.topicNotStored });
    }
  }
  return { table, added, rejected };
}

/**
 * The verdict of the lineage on `literals`, as the `reasonOf` that `settleKeywords` takes: a literal is kept where the shared scan (`createHistoryScan`) finds it, in the rows and in the notes of
 * the members of `reader`, in at most `KEYWORD_MAX_UNITS` places, a block being one place whatever it holds and a row no block covers one of its own; no place refuses it as not found, more
 * than that as too common. A read that fails rejects.
 *
 * @param {{ reader: object, literals: string[] }} args - `reader` is `createBlockReader`'s
 * @returns {Promise<(literal: string) => string|null>}
 */
export async function proveKeywords({ reader, literals }) {
  const places = await unitsByLiteral({ reader, scan: createHistoryScan({ reader, literals }) });
  return (literal) => {
    const { size } = places.get(foldAscii(literal));
    if (size === 0) return KEYWORD_REASONS.notFound;
    return size > KEYWORD_MAX_UNITS ? KEYWORD_REASONS.tooCommon : null;
  };
}

/**
 * A table as a stored value reads: the table the JSON holds, left without what is no topic with literals, and empty where the value is none (a row stored before the column holds null).
 *
 * @param {string|null|undefined} stored
 * @returns {Array<{ topic: string, literals: string[] }>}
 */
export function readKeywords(stored) {
  if (typeof stored !== 'string' || stored === '') return [];
  let parsed;
  try { parsed = JSON.parse(stored); } catch { return []; }
  if (!Array.isArray(parsed)) return [];
  return parsed.flatMap(entry => (isObject(entry) && typeof entry.topic === 'string' && Array.isArray(entry.literals)
    ? [{ topic: entry.topic, literals: entry.literals.filter(literal => typeof literal === 'string') }]
    : []));
}

/**
 * The value a table is stored as: its JSON, or null for an empty table.
 *
 * @param {Array<{ topic: string, literals: string[] }>} table
 * @returns {string|null}
 */
export const writeKeywords = table => (table.length === 0 ? null : JSON.stringify(table));
