// lib/turn-read-service.js — the turn read tools' service, which both hosts call: `server.js`'s `createServer`, which hands it to the Claude Code MCP tools, and the DSH host's tools.
//
// The read tools take no lineage identifier. forLoadedHandoff resolves the newest handoff delivered into the session `sessionId` names and returns the chain `fromHandoff` gives that head. Because the head is never a parameter, "you must have loaded a handoff" is a precondition the schema cannot express wrongly — there is no guessable integer to fabricate.
//
// `historyNotes`, `historyGrep`, `historyLocate` and `historyTopics` answer text and fail as a thrown sentence of facts: no handoff loaded, a `q` that is no query, a range that names no session or a row no session holds, a folder the load has none of, or a read that failed. A `k` that breaks the position grammar, or names a position the lineage lacks, is thrown the same way.
//
// `lineageHeadlines` answers the lineage map, not turn history: its answer is the complete headlines of the positions asked for, with no budget, because the positions are what the caller chose.
import { forLoadedHandoff } from './lineage.js';
import { parseLineagePositions, selectLineagePositions } from './lineage-headlines.js';
import { assertHistoryGrepArgs, grepHistory, queryLiteralsOf } from './history-grep.js';
import { keywordTopicKey, readKeywords } from './handoff-keywords.js';
import { locateHistory } from './history-locate.js';
import { readHistoryNotes } from './history-notes.js';
import { assertHistoryTopicsArgs, openFolder, queryTopics } from './history-topics.js';
import {
  FOLDERS_UNLISTED_MESSAGE, NO_HANDOFF_LOADED, NO_HANDOFF_MESSAGE, HISTORY_QUERY_MESSAGE, HISTORY_UNREADABLE_MESSAGE, UNUSABLE_POSITIONS_MESSAGE,
  folderNotFoundMessage, labelOutOfRangeMessage, rowUnplacedMessage, topicNotFoundMessage, withHeadlinesRecovery,
} from './turn-tool-recovery.js';
import { lineageHeadlines } from './turn-browse.js';

// The failures a read raises with a `code` that name their own sentence, and the sentence each is answered with: the ones
// the caller's own input leads to. Any other failure of a read is the read-failure sentence.
const EXPECTED_FAILURES = new Map([
  ['label_out_of_range', labelOutOfRangeMessage],
  ['row_unplaced', rowUnplacedMessage],
  ['topic_not_found', topicNotFoundMessage],
  ['folder_not_found', folderNotFoundMessage],
  ['folders_unlisted', () => FOLDERS_UNLISTED_MESSAGE],
]);

/**
 * @param {object} deps
 * @param {() => object} deps.store - thunk returning the store, read on every call
 * @param {() => string} deps.sessionId - thunk naming the session whose newest delivered handoff heads the lineage
 * @param {object} deps.dialogueSource
 * @param {object} deps.dialogueProjection
 * @param {Function} [deps.group] - the grouping the folders of the topic directory are laid out by, `lib/topic-grouping.js`'s by default
 * @returns {{ historyNotes: Function, historyGrep: Function, historyLocate: Function, historyTopics: Function, lineageHeadlines: Function }}
 */
export function createTurnReadService({
  store, sessionId, dialogueSource, dialogueProjection, group,
}) {
  const history = { dialogueSource, dialogueProjection };

  // One answer of a history tool: the lineage the loaded handoff gives, then `read` over it. Every failure is a sentence of
  // facts: an expected failure (`EXPECTED_FAILURES`) as its own, anything else as the read-failure sentence (`TQ-503-MASKS-BUGS`).
  async function answer(tool, read) {
    let lineage;
    try {
      lineage = forLoadedHandoff({ store: store(), sessionId: sessionId() });
    } catch (err) {
      if (process.env.SW_DEBUG) console.error(`[${tool}_tool]`, err);
      throw new Error(HISTORY_UNREADABLE_MESSAGE);
    }
    if (lineage.length === 0) throw new Error(NO_HANDOFF_MESSAGE);
    try {
      return await read(lineage);
    } catch (err) {
      if (EXPECTED_FAILURES.has(err?.code)) throw new Error(EXPECTED_FAILURES.get(err.code)(err));
      if (process.env.SW_DEBUG) console.error(`[${tool}_tool]`, err);
      throw new Error(HISTORY_UNREADABLE_MESSAGE);
    }
  }

  // The row of the lineage's head handoff, read afresh, since the lineage's own entries carry neither the table nor the next task. The load page read the same row: a delivered row is not revised.
  const headRowOf = lineage => store().getHandoff(lineage.at(-1).handoffId);

  // The literals of `topic` in the table of the lineage's head handoff. The topic is looked for by its key as it was entered.
  function literalsOfTopic(lineage, topic) {
    const key = keywordTopicKey(topic);
    const entry = readKeywords(headRowOf(lineage)?.keywords).find(each => keywordTopicKey(each.topic) === key);
    if (entry === undefined) throw Object.assign(new Error('topic_not_found'), { code: 'topic_not_found', topic });
    return entry.literals;
  }

  return {
    /**
     * The notes of the loaded handoff's lineage as text, `range` a History Range or none for the whole lineage.
     *
     * @param {{ range?: string|null }} [args]
     * @returns {Promise<string>}
     * @throws {Error} a sentence of facts: `NO_HANDOFF_MESSAGE`, the range's two address errors, or `HISTORY_UNREADABLE_MESSAGE`
     */
    historyNotes({ range = null } = {}) {
      return answer('history_notes', lineage => readHistoryNotes({ store: store(), lineage, range, ...history }));
    },

    /**
     * The hits of the literals `q`, or of every literal of the topic `topic` of the loaded handoff's keyword table (the head's, found by
     * `keywordTopicKey`), in the loaded handoff's lineage as text, `range` a History Range or none for the whole lineage. A topic's literals
     * are not held to the count a `q` is.
     *
     * @param {{ topic?: string, q?: string|string[], range?: string|null }} [args] - exactly one of `topic` and `q`
     * @returns {Promise<string>}
     * @throws {Error} a sentence of facts: `GREP_EXCLUSIVE_MESSAGE`, `HISTORY_QUERY_MESSAGE`, `INVALID_RANGE_MESSAGE`, `NO_HANDOFF_MESSAGE`, `topicNotFoundMessage`'s, the range's two address errors, or `HISTORY_UNREADABLE_MESSAGE`
     */
    async historyGrep({ topic, q, range = null } = {}) {
      assertHistoryGrepArgs({ topic, q, range });
      return answer('history_grep', (lineage) => {
        const literals = topic === undefined ? queryLiteralsOf(q) : literalsOfTopic(lineage, topic);
        return grepHistory({ store: store(), lineage, literals, range, ...history });
      });
    },

    /**
     * The blocks of the loaded handoff's lineage that the remembered words `q` reach, as text, `range` a History Range or none
     * for the whole lineage.
     *
     * @param {{ q?: string|string[], range?: string|null }} [args]
     * @returns {Promise<string>}
     * @throws {Error} a sentence of facts: `HISTORY_QUERY_MESSAGE`, `NO_HANDOFF_MESSAGE`, the range's two address errors, or `HISTORY_UNREADABLE_MESSAGE`
     */
    async historyLocate({ q, range = null } = {}) {
      const literals = queryLiteralsOf(q);
      if (literals === null) throw new Error(HISTORY_QUERY_MESSAGE);
      return answer('history_locate', lineage => locateHistory({ store: store(), lineage, literals, range, ...history }));
    },

    /**
     * The topics of the loaded handoff's keyword table as lines of text: the page of the folder `folder` names (a handle of the load page, its trailing `/` optional), laid out as the load page laid out its root page, or the titles the words
     * `query` reach among all the topics. A query asks no grouping.
     *
     * @param {{ folder?: string, query?: string|string[] }} [args] - exactly one
     * @returns {Promise<string>}
     * @throws {Error} a sentence of facts: `TOPICS_EXCLUSIVE_MESSAGE`, `TOPICS_QUERY_MESSAGE`, `NO_HANDOFF_MESSAGE`, `folderNotFoundMessage`'s, `FOLDERS_UNLISTED_MESSAGE`, or `HISTORY_UNREADABLE_MESSAGE`
     */
    async historyTopics({ folder, query } = {}) {
      assertHistoryTopicsArgs({ folder, query });
      return answer('history_topics', (lineage) => {
        const row = headRowOf(lineage);
        const table = readKeywords(row?.keywords);
        return folder === undefined ? queryTopics({ table, query }) : openFolder({ table, nextTask: row?.nextTask, group, folder });
      });
    },

    // The lineage resolves first, then `k`, then the headline reads: a caller that loaded nothing meets
    // no_handoff_loaded whatever it passed, and a `k` that cannot parse costs no turn-note read. The throw
    // stays outside the try so that it is not mistaken for a store failure.
    async lineageHeadlines({ k } = {}) {
      try {
        const lineage = forLoadedHandoff({ store: store(), sessionId: sessionId() });
        if (lineage.length === 0) return NO_HANDOFF_LOADED;
        const ranges = parseLineagePositions(k);
        if (ranges !== null) {
          const selected = selectLineagePositions(lineageHeadlines({ store: store(), lineage, dialogueProjection }), ranges);
          if (selected !== null) return { lineage: selected };
        }
      } catch (err) {
        if (process.env.SW_DEBUG) console.error('[lineage_headlines_tool]', err);
        return withHeadlinesRecovery({ error: 'lineage_headlines_unavailable', retryable: true });
      }
      throw new Error(UNUSABLE_POSITIONS_MESSAGE);
    },
  };
}
