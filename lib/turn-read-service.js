// lib/turn-read-service.js — the turn read tools' service, which both hosts call: `server.js`'s `createServer`, which hands it to the Claude Code MCP tools, and the DSH host's tools.
//
// The read tools take no lineage identifier. forLoadedHandoff resolves the newest handoff delivered into the session `sessionId` names and returns the chain `fromHandoff` gives that head. Because the head is never a parameter, "you must have loaded a handoff" is a precondition the schema cannot express wrongly — there is no guessable integer to fabricate.
//
// `historyNotes`, `historyGrep` and `historyLocate` answer text and fail as a thrown sentence of facts: no handoff loaded, a `q` that is no query, a range that names no session or a row no session holds, or a read that failed. A `k` that breaks the position grammar, or names a position the lineage lacks, is thrown the same way.
//
// `lineageHeadlines` answers the lineage map, not turn history: its answer is the complete headlines of the positions asked for, with no budget, because the positions are what the caller chose.
import { forLoadedHandoff } from './lineage.js';
import { parseLineagePositions, selectLineagePositions } from './lineage-headlines.js';
import { grepHistory, queryLiteralsOf } from './history-grep.js';
import { locateHistory } from './history-locate.js';
import { readHistoryNotes } from './history-notes.js';
import {
  NO_HANDOFF_LOADED, NO_HANDOFF_MESSAGE, HISTORY_QUERY_MESSAGE, HISTORY_UNREADABLE_MESSAGE, UNUSABLE_POSITIONS_MESSAGE,
  labelOutOfRangeMessage, rowUnplacedMessage, withHeadlinesRecovery,
} from './turn-tool-recovery.js';
import { lineageHeadlines } from './turn-browse.js';

/**
 * @param {object} deps
 * @param {() => object} deps.store - thunk returning the store, read on every call
 * @param {() => string} deps.sessionId - thunk naming the session whose newest delivered handoff heads the lineage
 * @param {object} deps.dialogueSource
 * @param {object} deps.dialogueProjection
 * @returns {{ historyNotes: Function, historyGrep: Function, historyLocate: Function, lineageHeadlines: Function }}
 */
export function createTurnReadService({
  store, sessionId, dialogueSource, dialogueProjection,
}) {
  const history = { dialogueSource, dialogueProjection };

  // One answer of a history tool: the lineage the loaded handoff gives, then `read` over it. Every failure is a sentence of
  // facts: the range's two address errors as they are, anything else as the read-failure sentence (`TQ-503-MASKS-BUGS`).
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
      if (err?.code === 'label_out_of_range') throw new Error(labelOutOfRangeMessage(err));
      if (err?.code === 'row_unplaced') throw new Error(rowUnplacedMessage(err));
      if (process.env.SW_DEBUG) console.error(`[${tool}_tool]`, err);
      throw new Error(HISTORY_UNREADABLE_MESSAGE);
    }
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
     * The hits of the literals `q` in the loaded handoff's lineage as text, `range` a History Range or none for the whole lineage.
     *
     * @param {{ q?: string|string[], range?: string|null }} [args]
     * @returns {Promise<string>}
     * @throws {Error} a sentence of facts: `HISTORY_QUERY_MESSAGE`, `NO_HANDOFF_MESSAGE`, the range's two address errors, or `HISTORY_UNREADABLE_MESSAGE`
     */
    async historyGrep({ q, range = null } = {}) {
      const literals = queryLiteralsOf(q);
      if (literals === null) throw new Error(HISTORY_QUERY_MESSAGE);
      return answer('history_grep', lineage => grepHistory({ store: store(), lineage, literals, range, ...history }));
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
