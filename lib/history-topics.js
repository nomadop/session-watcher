// lib/history-topics.js — `history_topics` (`CONTEXT.md` Topic Directory, Folder): the directory of the topics a lineage registered as the load page opens it and as a model opens its folders, the topics of the project searched by words and laid out as
// a tree of pages (`queryTopics`, `openQueryFolder`), and the rows of one topic of the project (`readTopic`).
//
// The directory is a function of the topics (`lib/topic-rows.js`'s `directoryTopicsOf`), the handoff's next task and the grouping (`directoryOf`); this module reads no log and no note. A topic is its position in the directory, and the position
// is the one the load page's root page was laid out over, so a folder handle of the page opens the page it names. The tree of a query is a function of the documents, the query and the grouping alone: the position of a topic is its rank by
// score, the query is the next task. Every call rebuilds the tree from the current project documents; a handle opens if that path exists in the rebuilt tree.
import { queryLiteralsOf } from './history-grep.js';
import { keywordTopicKey } from './handoff-keywords.js';
import { NO_TOPIC_LINE, OTHERS_FOLDER, QUERY_OPEN_LINE } from './history-render.js';
import { folderPage, rootPage } from './topic-directory.js';
import { groupTopics, tokenizeTitle } from './topic-grouping.js';
import { renderTopicRows } from './topic-rows.js';
import { TOPICS_EXCLUSIVE_MESSAGE, TOPICS_QUERY_MESSAGE } from './turn-tool-recovery.js';

/** The words both hosts register for `history_topics` and its parameters. */
export const HISTORY_TOPICS_WORDS = Object.freeze({
  tool: 'Find what earlier sessions of this project settled, by topic: list the titles a query matches or a folder holds, or read the rows a topic was settled in.',
  folder: 'A line ending in / as the load page or history_topics prints it.',
  query: 'Words of the matter you look for; topics whose title or literals hold them come back, best match first.',
  topic: 'A title as the load page or history_topics prints it; returns the rows it was settled in, newest first.',
});

/**
 * Checks that the arguments are a topic alone, a folder alone, a query alone or a folder with a query, and that query, if supplied, contains usable literals.
 *
 * @param {{ topic?: string, folder?: string, query?: * }} [args]
 * @throws {Error} the sentence of facts for the first argument that is unfit
 */
export function assertHistoryTopicsArgs({ topic, folder, query } = {}) {
  const fits = topic !== undefined ? folder === undefined && query === undefined : folder !== undefined || query !== undefined;
  if (!fits) throw new Error(TOPICS_EXCLUSIVE_MESSAGE);
  if (query !== undefined && queryLiteralsOf(query) === null) throw new Error(TOPICS_QUERY_MESSAGE);
}

/**
 * The rows of a topic of a project as text, the title matched by `keywordTopicKey`. No log and no note is read.
 *
 * @param {{ store: { topicRowsOfTopic: Function }, projectId: string|null, lineage: object[], topic: string }} args - `lineage` is that of the loaded handoff, empty where none is loaded
 * @returns {string}
 * @throws {Error} with `code` `topic_not_found` where the project holds no row of the title
 */
export function readTopic({ store, projectId, lineage, topic }) {
  const rows = store.topicRowsOfTopic(projectId, keywordTopicKey(topic));
  if (rows.length === 0) throw Object.assign(new Error('topic_not_found'), { code: 'topic_not_found', topic });
  return renderTopicRows({ rows, lineage });
}

/**
 * Arguments for the shared page selector.
 *
 * @param {Array<{ position: number, title: string }>} topics - the topics and their positions in this directory
 * @param {string|null|undefined} nextTask - the head handoff's next task or the query text
 * @param {Function} [group] - the grouping, `lib/topic-grouping.js`'s by default
 * @returns {{ topics: Array<{ position: number, title: string }>, nextTask: string|null|undefined, group: Function }}
 */
export const directoryOf = (topics, nextTask, group = groupTopics) => ({ topics, nextTask, group });

/**
 * The rows of the page a folder handle opens, one line each: the titles of its topics and the handles of its folders.
 *
 * @param {{ topics: Array<{ position: number, title: string }>, nextTask: string|null|undefined, group?: Function, folder: string }} args
 * @returns {string}
 * @throws {Error} with `code` `folder_not_found` where the handle names no folder of the directory, and with `code` `folders_unlisted` where laying the pages out fails, whatever the failure
 */
export function openFolder({ topics, nextTask, group, folder }) {
  let rows;
  try {
    rows = folderPage(directoryOf(topics, nextTask, group), folder);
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

// The topics the query reaches, each as its index in `documents` and its score by BM25 over a document of the title and the literals (each field's terms counted on its own, none across fields), the best first, the one first registered later
// first where two score alike. The terms of the query are the set of the terms of its words, so their order and repetition change nothing.
function rankedBy(documents, query) {
  const wanted = new Set(queryLiteralsOf(query).flatMap(termsOf));
  const counted = documents.map(({ title, literals }) => {
    const counts = new Map();
    let length = 0;
    for (const field of [title, ...literals]) {
      for (const term of termsOf(field)) {
        counts.set(term, (counts.get(term) ?? 0) + 1);
        length += 1;
      }
    }
    return { counts, length };
  });
  const average = counted.reduce((sum, { length }) => sum + length, 0) / counted.length;
  const weights = new Map([...wanted].map((term) => {
    const holding = counted.filter(({ counts }) => counts.has(term)).length;
    return [term, Math.log(1 + (counted.length - holding + 0.5) / (holding + 0.5))];
  }));
  return counted.map(({ counts, length }, index) => {
    const contributions = [];
    for (const term of wanted) {
      const count = counts.get(term);
      if (count) contributions.push(weights.get(term) * count * (K1 + 1) / (count + K1 * (1 - B + B * length / average)));
    }
    // Float addition is not associative: the contributions are added in the order of their values, so two topics whose contributions are the same numbers get one score whatever the order the terms came in.
    const score = contributions.sort((a, b) => a - b).reduce((sum, each) => sum + each, 0);
    return { index, score };
  }).filter(({ score }) => score > 0).sort((a, b) => b.score - a.score || b.index - a.index);
}

// The directory of a query: the topics it reaches, each at the place of its rank (the better the score the greater the position, a tie going to the topic first registered later), under the query text as the next task. Null where no topic scores.
function queryDirectory({ documents, query, group }) {
  const ranked = rankedBy(documents, query);
  if (ranked.length === 0) return null;
  const topics = ranked.reverse().map(({ index }, position) => ({ position, title: documents[index].title }));
  return directoryOf(topics, Array.isArray(query) ? query.join(' ') : query, group);
}

// A page of the tree as the reader takes it: the topics standing on it by their rank, the best first, then its folders by their best member, the rest folder last, and the line that says how a folder is opened where there is a folder.
function pageLines(rows) {
  const best = row => (row.kind === 'topic' ? row.position : Math.max(...row.members));
  const byBest = (a, b) => best(b) - best(a);
  const lines = [
    ...rows.filter(row => row.kind === 'topic').sort(byBest),
    ...rows.filter(row => row.kind === 'folder' && row.name !== OTHERS_FOLDER).sort(byBest),
    ...rows.filter(row => row.kind === 'folder' && row.name === OTHERS_FOLDER),
  ].map(({ line }) => line);
  return (rows.some(row => row.kind === 'folder') ? [...lines, QUERY_OPEN_LINE] : lines).join('\n');
}

/**
 * The root page of the tree of a query over the topics of a project, as text: the topics that score by BM25 laid out as the directory of a lineage is, each at the place of its rank, the query the next task, the page printed best first with the
 * line that says how to open a folder where it has one. `NO_TOPIC_LINE` where none scores.
 *
 * @param {{ documents: Array<{ title: string, literals: string[] }>, query: string|string[], group?: Function }} args - `documents` as `queryDocumentsOf` gives them, the topic registered first first; `query` one `queryLiteralsOf` accepts
 * @returns {string}
 * @throws {Error} with `code` `query_unlisted` where laying the page out fails, whatever the failure
 */
export function queryTopics({ documents, query, group }) {
  const directory = queryDirectory({ documents, query, group });
  if (directory === null) return NO_TOPIC_LINE;
  try {
    return pageLines(rootPage(directory));
  } catch (err) {
    if (process.env.SW_DEBUG) console.error('[history_topics_query]', err);
    throw Object.assign(new Error('query_unlisted'), { code: 'query_unlisted' });
  }
}

/**
 * The page a folder handle opens in the tree of a query, as text printed as the root page is. The tree is laid out again for the same query over the project's current documents; nothing is kept between calls.
 *
 * @param {{ documents: Array<{ title: string, literals: string[] }>, query: string|string[], group?: Function, folder: string }} args
 * @returns {string}
 * @throws {Error} with `code` `query_folder_not_found` where the tree has no such folder, a query that no topic scores included, and with `code` `query_unlisted` where laying the pages out fails, whatever the failure
 */
export function openQueryFolder({ documents, query, group, folder }) {
  const directory = queryDirectory({ documents, query, group });
  let rows = null;
  if (directory !== null) {
    try {
      rows = folderPage(directory, folder);
    } catch (err) {
      if (process.env.SW_DEBUG) console.error('[history_topics_query_folder]', err);
      throw Object.assign(new Error('query_unlisted'), { code: 'query_unlisted' });
    }
  }
  if (rows === null) throw Object.assign(new Error('query_folder_not_found'), { code: 'query_folder_not_found', folder });
  return pageLines(rows);
}
