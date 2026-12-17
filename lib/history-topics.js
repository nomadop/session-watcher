// lib/history-topics.js — `history_topics` (`CONTEXT.md` Topic Directory, Folder): the directory of a handoff's keyword table as the load page opens it and as a model opens its folders, and the table searched by words.
//
// The directory is a function of the table, the handoff's next task and the grouping (`directoryOf`); this module reads no log and no note, and `queryTopics` never asks the grouping. A topic is its position in the table, and
// the position is the one the load page's root page was laid out over, so a folder handle of the page opens the page it names.
import { HISTORY_TOPICS_RESULTS } from './constants.js';
import { queryLiteralsOf } from './history-grep.js';
import { MORE_TOPICS_LINE, NO_TOPIC_LINE, topicLine } from './history-render.js';
import { folderPage } from './topic-directory.js';
import { groupTopics, tokenizeTitle } from './topic-grouping.js';
import { TOPICS_EXCLUSIVE_MESSAGE, TOPICS_QUERY_MESSAGE } from './turn-tool-recovery.js';

/** The words both hosts register for `history_topics` and its parameters. */
export const HISTORY_TOPICS_WORDS = Object.freeze({
  tool: 'List the titles of the topics settled in earlier sessions: those in a folder of the load page, or those a query matches among all of them.',
  folder: 'A line ending in / as the load page or history_topics prints it.',
  query: 'Words of the matter you look for, instead of folder; topics whose title or literals hold them come first.',
});

/**
 * The one check of a `history_topics` call before anything is read, in both hosts: exactly one of `folder` and `query` (each is given when it is not undefined, so a null beside the other is given too), and `query` a query where it is given
 * (`queryLiteralsOf`).
 *
 * @param {{ folder?: string, query?: * }} [args]
 * @throws {Error} the sentence of facts for the first argument that is unfit
 */
export function assertHistoryTopicsArgs({ folder, query } = {}) {
  if ((folder === undefined) === (query === undefined)) throw new Error(TOPICS_EXCLUSIVE_MESSAGE);
  if (query !== undefined && queryLiteralsOf(query) === null) throw new Error(TOPICS_QUERY_MESSAGE);
}

/**
 * The directory of a table as `lib/topic-directory.js` takes it: each topic by its position in the table and its stored title.
 *
 * @param {Array<{ topic: string, literals: string[] }>} table - `readKeywords`'s
 * @param {string|null|undefined} nextTask - the `next_task` of the handoff the table is the keywords of
 * @param {Function} [group] - the grouping, `lib/topic-grouping.js`'s by default
 * @returns {{ topics: Array<{ position: number, title: string }>, nextTask: string|null|undefined, group: Function }}
 */
export const directoryOf = (table, nextTask, group = groupTopics) => ({
  topics: table.map(({ topic }, position) => ({ position, title: topic })),
  nextTask,
  group,
});

/**
 * The rows of the page a folder handle opens, one line each: the titles of its topics and the handles of its folders.
 *
 * @param {{ table: Array<{ topic: string, literals: string[] }>, nextTask: string|null|undefined, group?: Function, folder: string }} args
 * @returns {string}
 * @throws {Error} with `code` `folder_not_found` where the handle names no folder of the directory, and with `code` `folders_unlisted` where laying the pages out fails, whatever the failure
 */
export function openFolder({ table, nextTask, group, folder }) {
  let rows;
  try {
    rows = folderPage(directoryOf(table, nextTask, group), folder);
  } catch (err) {
    if (process.env.SW_DEBUG) console.error('[history_topics_folder]', err);
    throw Object.assign(new Error('folders_unlisted'), { code: 'folders_unlisted' });
  }
  if (rows === null) throw Object.assign(new Error('folder_not_found'), { code: 'folder_not_found', folder });
  return rows.map(({ line }) => line).join('\n');
}

// ── The query ────────────────────────────────────────────────────────────────

const HAN_RUN = /\p{Script=Han}+/gu;
const K1 = 1.2;
const B = 0.75;

// The terms of one text, each as often as the text gives it: the words of the tokenizer of the grouping (a word lower-cased, a number as it is) and each pair of adjacent characters of a run of Han characters. A term that two sources
// give for one span of the text counts once; the same term at another span counts again.
function termsOf(text) {
  const seen = new Set();
  const terms = [];
  const add = (term, start, end) => {
    const key = `${start}:${end}:${term}`;
    if (seen.has(key)) return;
    seen.add(key);
    terms.push(term);
  };
  for (const { text: word, start, end, kind } of tokenizeTitle(text).segments) {
    if (kind === 'token') add(word.toLowerCase(), start, end);
    else if (kind === 'number') add(word, start, end);
  }
  for (const run of text.matchAll(HAN_RUN)) {
    const characters = [...run[0]];
    let at = run.index;
    for (let i = 0; i + 1 < characters.length; i++) {
      add((characters[i] + characters[i + 1]).normalize('NFC'), at, at + characters[i].length + characters[i + 1].length);
      at += characters[i].length;
    }
  }
  return terms;
}

/**
 * The titles of the topics of a table that a query reaches, as lines: the best `HISTORY_TOPICS_RESULTS` by BM25 over a document of each topic's title and literals (each field's terms counted on its own, none across fields), the newer topic first
 * where two score alike, then `MORE_TOPICS_LINE` where more topics matched; `NO_TOPIC_LINE` where none did. The terms of the query are the set of the terms of its words, so their order and repetition change nothing.
 *
 * @param {{ table: Array<{ topic: string, literals: string[] }>, query: string|string[] }} args - `query` one `queryLiteralsOf` accepts
 * @returns {string}
 */
export function queryTopics({ table, query }) {
  const wanted = new Set(queryLiteralsOf(query).flatMap(termsOf));
  const documents = table.map(({ topic, literals }) => {
    const counts = new Map();
    let length = 0;
    for (const field of [topic, ...literals]) {
      for (const term of termsOf(field)) {
        counts.set(term, (counts.get(term) ?? 0) + 1);
        length += 1;
      }
    }
    return { counts, length };
  });
  const average = documents.reduce((sum, { length }) => sum + length, 0) / documents.length;
  const weights = new Map([...wanted].map((term) => {
    const holding = documents.filter(({ counts }) => counts.has(term)).length;
    return [term, Math.log(1 + (documents.length - holding + 0.5) / (holding + 0.5))];
  }));
  const ranked = documents.map(({ counts, length }, position) => {
    const contributions = [];
    for (const term of wanted) {
      const count = counts.get(term);
      if (count) contributions.push(weights.get(term) * count * (K1 + 1) / (count + K1 * (1 - B + B * length / average)));
    }
    // Float addition is not associative: the contributions are added in the order of their values, so two topics whose contributions are the same numbers get one score whatever the order the terms came in.
    const score = contributions.sort((a, b) => a - b).reduce((sum, each) => sum + each, 0);
    return { position, score };
  }).filter(({ score }) => score > 0).sort((a, b) => b.score - a.score || b.position - a.position);

  if (ranked.length === 0) return NO_TOPIC_LINE;
  const lines = ranked.slice(0, HISTORY_TOPICS_RESULTS).map(({ position }) => topicLine(table[position].topic));
  return (ranked.length > HISTORY_TOPICS_RESULTS ? [...lines, MORE_TOPICS_LINE] : lines).join('\n');
}
