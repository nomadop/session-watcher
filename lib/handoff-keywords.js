// lib/handoff-keywords.js — the keywords of a handoff (`CONTEXT.md` Handoff Keywords): topics, each a few literals, that a handoff registers for what its segment settled (`lib/topic-register.js`). The module
// owns what a submission is taken to say and how the verdicts of the registration are applied to it, so `prepare_handoff` of both hosts shares one rule.
//
// A topic is the same topic by `keywordTopicKey`, a literal the same literal by its ASCII fold (`distinctLiterals`). A submission is read in two steps: `receiveKeywords` takes it apart by shape and gathers the literals of each topic,
// `settleKeywords` applies the verdicts and returns the count of literals kept and the refusals. Nothing of a refusal fails the handoff.
import { foldAscii } from './history-grep.js';
import { isWithinRowCap } from './history-render.js';

/** The sentence each refusal carries; `rejected` entries name the literal or the topic they refuse and one of these. */
export const KEYWORD_REASONS = Object.freeze({
  notFound: 'not found as written; copy it exactly from where it was printed',
  lineBreak: 'contains a line break; use one line of it',
  tooLong: 'longer than one row; use a shorter fragment',
  blank: 'empty',
  shape: 'not a { topic, literals } item',
  topicNotStored: 'no literal of this topic was kept, so the topic was not stored',
  storeFailed: 'the topic could not be stored this time',
  notArray: 'keywords is not an array of { topic, literals } items',
});

/**
 * The sentence a literal is refused with where the units of its topic, with it, would print past the budget of a topic.
 *
 * @param {number} entries - the log rows and notes the literal alone is found in
 * @returns {string}
 */
export const overBudgetReason = entries => `found in ${entries} rows, more than this topic keeps; use a longer or rarer fragment`;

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
 * What `keywords` says, taken apart by shape.
 *
 * `items` follow the submission in order, each `{ refusal }` where the item or the whole value has no shape, or `{ topic, key, entries }` where `entries` follow the item's literals, each `{ literal }` or
 * `{ refusal }`. A literal that is no string is refused as `{ topic, literal, reason }` with the value as it was sent. A literal string that an earlier literal of the same topic in this submission was (by
 * ASCII fold, whatever became of that one) is dropped before it is judged, so it has no entry and a refusal is made once; another topic's copy is its own. `topics` are the topics the items hold literals
 * to be judged of, one to a `keywordTopicKey` however many items name it: `{ key, topic, literals }`, `topic` as the first of those items wrote it, `literals` in the order they were sent. `keywords`
 * absent (undefined) says nothing; null is a value that is no array.
 *
 * @param {*} keywords
 * @returns {{ items: object[], topics: Array<{ key: string, topic: string, literals: string[] }> }}
 */
export function receiveKeywords(keywords) {
  if (keywords === undefined) return { items: [], topics: [] };
  if (!Array.isArray(keywords)) return { items: [{ refusal: { reason: KEYWORD_REASONS.notArray } }], topics: [] };
  const seen = new Map();
  const topics = new Map();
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
      if (!topics.has(key)) topics.set(key, { key, topic, literals: [] });
      topics.get(key).literals.push(literal);
    }
    return { topic, key, entries };
  });
  return { items, topics: [...topics.values()] };
}

/**
 * What a submission `received` (`receiveKeywords`) comes to: the count of literals kept and what was refused. `reasonOf(key, literal)` is the sentence the literal of the topic `key` is refused with, or null where it is
 * kept. Items are applied in order: an entry with a reason is refused beside its topic, any other is kept and counted in `added`. Once every item is applied, a topic that items sent entries for and none of them kept a literal of
 * is refused as a topic, once, after the refusals of the first item that sent it. A topic of `failed` (keys whose rows could not be stored) keeps nothing: none of its literals is counted, and it is refused as a topic with
 * `KEYWORD_REASONS.storeFailed` where it sent entries.
 *
 * @param {{ items: object[] }} received
 * @param {(key: string, literal: string) => string|null} reasonOf
 * @param {Set<string>} [failed]
 * @returns {{ added: number, rejected: object[] }}
 */
export function settleKeywords({ items }, reasonOf, failed = new Set()) {
  const kept = new Set();
  const outcomes = [];
  let added = 0;
  for (const item of items) {
    if (item.refusal) {
      outcomes.push({ refused: [item.refusal] });
      continue;
    }
    const refused = [];
    for (const entry of item.entries) {
      if (entry.refusal) {
        refused.push(entry.refusal);
        continue;
      }
      const reason = reasonOf(item.key, entry.literal);
      if (reason !== null) {
        refused.push({ topic: item.topic, literal: entry.literal, reason });
        continue;
      }
      if (failed.has(item.key)) continue;
      kept.add(item.key);
      added += 1;
    }
    outcomes.push({ refused, key: item.key, topic: item.topic, sent: item.entries.length > 0 });
  }
  const rejected = [];
  const announced = new Set();
  for (const { refused, key, topic, sent } of outcomes) {
    rejected.push(...refused);
    if (sent && !kept.has(key) && !announced.has(key)) {
      announced.add(key);
      rejected.push({ topic, reason: failed.has(key) ? KEYWORD_REASONS.storeFailed : KEYWORD_REASONS.topicNotStored });
    }
  }
  return { added, rejected };
}
