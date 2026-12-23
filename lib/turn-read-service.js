// lib/turn-read-service.js — the turn read tools' service, which both hosts call: `server.js`'s `createServer`, which hands it to the SW MCP tools and the Claude Code owner's, and the DSH host's tools.
//
// The read tools take no lineage identifier. forLoadedHandoff resolves the newest handoff delivered into the session `sessionId` names and returns the chain `fromHandoff` gives that head. Because the head is never a parameter, "you must have loaded a handoff" is a precondition the schema cannot express wrongly — there is no guessable integer to fabricate.
//
// `historyNotes`, `historyGrep`, `historyLocate` and `historyTopics` answer text and fail as a thrown sentence of facts: no handoff loaded, a `q` that is no query, a range that names no session or a row no session holds, a folder the load has none of, or a read that failed. A `k` that breaks the position grammar, or names a position the lineage lacks, is thrown the same way.
//
// `lineageHeadlines` answers the lineage map, not turn history: its answer is the complete headlines of the positions asked for, with no budget, because the positions are what the caller chose.
import { forLoadedHandoff } from './lineage.js';
import { parseLineagePositions, selectLineagePositions } from './lineage-headlines.js';
import { assertHistoryGrepArgs, grepHistory, queryLiteralsOf } from './history-grep.js';
import { locateHistory } from './history-locate.js';
import { readHistoryNotes } from './history-notes.js';
import { assertHistoryTopicsArgs, openFolder, openQueryFolder, queryTopics, readTopic } from './history-topics.js';
import { directoryTopicsOf, queryDocumentsOf, topicRowsOfLineage } from './topic-rows.js';
import {
  FOLDERS_UNLISTED_MESSAGE, NO_HANDOFF_LOADED, NO_HANDOFF_MESSAGE, HISTORY_QUERY_MESSAGE, HISTORY_UNREADABLE_MESSAGE, QUERY_UNLISTED_MESSAGE, UNUSABLE_POSITIONS_MESSAGE,
  folderNotFoundMessage, labelOutOfRangeMessage, queryFolderNotFoundMessage, rowUnplacedMessage, topicNotFoundMessage, withHeadlinesRecovery,
} from './turn-tool-recovery.js';
import { lineageHeadlines } from './turn-browse.js';

// Match domain error codes to their caller-facing messages before applying the unreadable-history fallback.
const EXPECTED_FAILURES = new Map([
  ['label_out_of_range', labelOutOfRangeMessage],
  ['row_unplaced', rowUnplacedMessage],
  ['topic_not_found', topicNotFoundMessage],
  ['folder_not_found', folderNotFoundMessage],
  ['folders_unlisted', () => FOLDERS_UNLISTED_MESSAGE],
  ['query_folder_not_found', queryFolderNotFoundMessage],
  ['query_unlisted', () => QUERY_UNLISTED_MESSAGE],
]);

/**
 * @param {object} deps
 * @param {() => object} deps.store - thunk returning the store, read on every call
 * @param {() => string} deps.sessionId - thunk naming the session whose newest delivered handoff heads the lineage
 * @param {() => string|null} deps.projectId - thunk naming the caller's project for `history_topics`'s `topic` and `query`; null where the caller has none
 * @param {object} deps.dialogueSource
 * @param {object} deps.dialogueProjection
 * @param {Function} [deps.group] - the grouping the folders of the topic directory are laid out by, `lib/topic-grouping.js`'s by default
 * @returns {{ historyNotes: Function, historyGrep: Function, historyLocate: Function, historyTopics: Function, lineageHeadlines: Function }}
 */
export function createTurnReadService({
  store, sessionId, projectId, dialogueSource, dialogueProjection, group,
}) {
  const history = { dialogueSource, dialogueProjection };

  function lineageOf(tool) {
    try {
      return forLoadedHandoff({ store: store(), sessionId: sessionId() });
    } catch (err) {
      if (process.env.SW_DEBUG) console.error(`[${tool}_tool]`, err);
      throw new Error(HISTORY_UNREADABLE_MESSAGE);
    }
  }

  async function guarded(tool, read) {
    try {
      return await read();
    } catch (err) {
      if (EXPECTED_FAILURES.has(err?.code)) throw new Error(EXPECTED_FAILURES.get(err.code)(err));
      if (process.env.SW_DEBUG) console.error(`[${tool}_tool]`, err);
      throw new Error(HISTORY_UNREADABLE_MESSAGE);
    }
  }

  async function answer(tool, read) {
    const lineage = lineageOf(tool);
    if (lineage.length === 0) throw new Error(NO_HANDOFF_MESSAGE);
    return guarded(tool, () => read(lineage));
  }

  // The row of the lineage's head handoff, read afresh, since the lineage's own entries carry no next task. The load page read the same row: a delivered row is not revised.
  const headRowOf = lineage => store().getHandoff(lineage.at(-1).handoffId);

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
     * The hits of the literals `q` in the loaded handoff's lineage as text, `range` a History Range or none for the whole lineage.
     *
     * @param {{ q: string|string[], range?: string|null }} [args]
     * @returns {Promise<string>}
     * @throws {Error} a sentence of facts: `HISTORY_QUERY_MESSAGE`, `INVALID_RANGE_MESSAGE`, `NO_HANDOFF_MESSAGE`, the range's two address errors, or `HISTORY_UNREADABLE_MESSAGE`
     */
    async historyGrep({ q, range = null } = {}) {
      assertHistoryGrepArgs({ q, range });
      return answer('history_grep', lineage => grepHistory({ store: store(), lineage, literals: queryLiteralsOf(q), range, ...history }));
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
     * The topics of `history_topics` as text. Of the caller's project, which need no handoff loaded: the rows the topic `topic` was settled in (`readTopic`; the loaded lineage determines how the rows are labelled and addressed), or the tree of the
     * topics the words `query` reach, its root page, or with `folder` the page that handle opens in that tree (`queryTopics`, `openQueryFolder`). Of the lineage of the loaded handoff alone: the page of the folder `folder` names, given without a query, a handle
     * of the load page (its trailing `/` optional) laid out as the load page laid out its root page.
     *
     * @param {{ topic?: string, folder?: string, query?: string|string[] }} [args] - a topic alone, a folder alone, a query alone, or a folder with a query
     * @returns {Promise<string>}
     * @throws {Error} a sentence of facts: `TOPICS_EXCLUSIVE_MESSAGE`, `TOPICS_QUERY_MESSAGE`, `NO_HANDOFF_MESSAGE` (of `folder` alone), `topicNotFoundMessage`'s, `folderNotFoundMessage`'s, `FOLDERS_UNLISTED_MESSAGE`, `queryFolderNotFoundMessage`'s,
     *   `QUERY_UNLISTED_MESSAGE`, or `HISTORY_UNREADABLE_MESSAGE`
     */
    async historyTopics({ topic, folder, query } = {}) {
      assertHistoryTopicsArgs({ topic, folder, query });
      if (topic !== undefined) {
        const lineage = lineageOf('history_topics');
        return guarded('history_topics', () => readTopic({ store: store(), projectId: projectId(), lineage, topic }));
      }
      if (query !== undefined) {
        return guarded('history_topics', () => {
          const documents = queryDocumentsOf(store().topicRowsOfProject(projectId()));
          return folder === undefined ? queryTopics({ documents, query, group }) : openQueryFolder({ documents, query, group, folder });
        });
      }
      return answer('history_topics', (lineage) => {
        const rows = topicRowsOfLineage(store(), lineage);
        return openFolder({ topics: directoryTopicsOf(rows), nextTask: headRowOf(lineage)?.nextTask, group, folder });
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
