// dsh/src/tools.js — the session watcher's agent tools on the DSH host: the Claude Code MCP tool set minus `rotate_session` and `load_handoff`, each answering for the calling agent's own session, `watcher_status` and `get_bucket_summary` also for any session they name.
// Descriptions and the parameter descriptions `index.js` declares are `index.js`'s, word for word, `apply_scores`'s `APPLY_SCORES_WORDS` being the one text both read; the `sessionId` of `watcher_status` and `get_bucket_summary` exists on this host alone. A returned value is what the Claude Code tool's text carries: the JSON it encodes, `watcher_status`'s without its `url` and with a `reuse` beside its `reading`, or, for `get_bucket_summary` and `get_score_candidates`, the text itself; a watcher method's throw propagates as the tool's error.
import {
  APPLY_SCORES_WORDS, bucketSummaryText, loadedHandoffPayload, scoreBatchOf, scoreCandidatesText, statusDigest, statusWireWithLedger,
} from '../../lib/wire.js';
import { SCORE_TIERS } from '../../lib/resource-key.js';
import { unknownPrepareParameters, unknownPrepareReply } from '../../lib/handoff.js';
import { KEYWORDS_WORDS } from '../../lib/handoff-keywords.js';
import { realPathOf } from '../../lib/real-path.js';
import { resolveProjectKey } from '../../lib/project-key.js';
import { getLiveLedger } from '../../lib/rate-lamp-manager.js';
import { reuseTable } from '../../lib/reuse-table.js';
import { createTurnReadService } from '../../lib/turn-read-service.js';
import { HISTORY_QUERY_MESSAGE, INVALID_RANGE_MESSAGE, UNUSABLE_POSITIONS_MESSAGE, withLoadRecovery } from '../../lib/turn-tool-recovery.js';
import { parseLineagePositions } from '../../lib/lineage-headlines.js';
import { HISTORY_RANGE_WORDS, parseHistoryRange } from '../../lib/history-range.js';
import { HISTORY_NOTES_WORDS, buildLoadPage } from '../../lib/history-notes.js';
import { HISTORY_GREP_WORDS, assertHistoryGrepArgs, queryLiteralsOf } from '../../lib/history-grep.js';
import { HISTORY_LOCATE_WORDS } from '../../lib/history-locate.js';
import { HISTORY_TOPICS_WORDS, assertHistoryTopicsArgs } from '../../lib/history-topics.js';
import { createDshTurnRecovery } from '../../lib/harness/dsh/turn-recovery.js';
import { handoffPhaseOf } from './handoff-phase.js';
import { titleRenameFailed, writeDiagnostic } from './watcher-table.js';

const OUTPUT = {
  schema: { type: 'object', additionalProperties: true },
  render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
};

// A tool whose reply is text a model reads as it stands: the two lists of resources, each path written from the session's working directory and never from a home directory, since DSH reads `~` as a directory's name (`nodeWorkingTree`).
const TEXT_OUTPUT = {
  schema: { type: 'string' },
  render: (_args, value) => [{ type: 'text', text: value }],
};

// The checks `index.js`'s zod schemas make and a DSH string parameter cannot declare.
function assertRange(range) {
  if (range !== undefined && parseHistoryRange(range) === null) throw new Error(INVALID_RANGE_MESSAGE);
}

function assertPositions(k) {
  if (parseLineagePositions(k) === null) throw new Error(UNUSABLE_POSITIONS_MESSAGE);
}

// A `q` of one string is that one literal (`queryLiteralsOf`), so a call that writes a single literal bare is answered rather than refused.
const QUERY_SHAPES = [{ type: 'string' }, { type: 'array', items: { type: 'string' } }];

function assertLiterals(q) {
  if (queryLiteralsOf(q) === null) throw new Error(HISTORY_QUERY_MESSAGE);
}

// The registry fails a value that is not lossless JSON, and the Claude Code text drops an `undefined` field and writes a non-finite number as `null`.
const lossless = value => JSON.parse(JSON.stringify(value));

/**
 * The delivery of a handoff into the calling agent's session, the one path a delivery takes: `deliver({ agent, signal, args })` waits for the session's live watcher, delivers `args.load_token` or, without one, the one handoff pending for the project, and answers the payload with its recovery sentences, `{ error, retryable }` with its recovery when the delivery could not be recorded, or the watcher's answer when no handoff was found or several are pending.
 * A delivered handoff that has a `next_task` renames the session after it through the title service `sessionTitle()` answers, or undefined when the deployment mounts none, over a title of any source; a rename that fails leaves a stderr line and the delivery answered.
 * The wait's rejection and a watcher method's throw propagate.
 *
 * @param {{ table: { waitLive: Function }, store: object, sessionTitle?: () => ({ rename: Function } | undefined) }} options
 * @returns {(call: { agent: { session: object }, signal: AbortSignal, args: { load_token?: string } }) => Promise<object>}
 */
export function createHandoffDelivery({ table, store, sessionTitle = () => undefined }) {
  const recovery = createDshTurnRecovery();

  // The delivery is committed before this runs, so a failure here is a diagnostic and never the load's.
  function retitle(session, handoffId) {
    try {
      const titles = sessionTitle();
      const nextTask = store.getHandoff(handoffId)?.nextTask;
      if (titles === undefined || !nextTask?.trim()) return;
      titles.rename(session, nextTask);
    } catch (error) {
      writeDiagnostic(session.id, titleRenameFailed(error));
    }
  }

  async function payloadOf({ watcher, dialogueSource, dialogueProjection }, session, { load_token }) {
    const delivered = await watcher.deliverHandoff(load_token ? { loadToken: String(load_token) } : {});
    if (delivered.ok === false) return { error: delivered.error, retryable: delivered.retryable === true };
    if (!delivered.found) return delivered;
    retitle(session, delivered.handoff_id);
    return loadedHandoffPayload(delivered, {
      store, historyNotesBuilder: buildLoadPage, dialogueSource, dialogueProjection, notice: recovery.notice,
    });
  }

  return async ({ agent, signal, args }) => {
    const { session } = agent;
    const entry = await table.waitLive(session.id, signal);
    return lossless(withLoadRecovery(await payloadOf(entry, session, args)));
  };
}

/**
 * The tool definitions over `table`.
 * Each permitted call waits for its target session's watcher to leave `bootstrapping` — the calling session's, or the one `watcher_status` or `get_bucket_summary` names — and lets the wait's rejection — a failed watcher's diagnostic message, an abort, a missing entry — propagate as the tool's error.
 * A `sessionId` the table has not observed goes through `resolvePersisted(sessionId, signal)`, which ensures the persisted record it finds and answers it, or null when the host has no such session, which the tool reports as an error naming the id.
 * `store` is the store the turn reads go through; `publish(sessionId)` signals that a session's readings changed, which `apply_scores` does when a tier changed.
 * `get_turn_skeleton` and `submit_turn_notes` capture the calling session's current member (`captureCurrentEpochTurns`), up to the handoff's first frame in its log.
 * `prepare_handoff` inside a Handoff Pause keeps only what the log held before the pause's start (`handoffPhaseOf`'s `pauseSeq`): the surface view of that slice of the log, read once for the call (`surfaceBefore` of the table) and handed to the watcher. A read that fails, one that finds the session's entry gone, and a view that is unknown (the watcher's `prepareHandoff` throws on it) fail the call, with no handoff written.
 * When `bucketScoreEnabled()` is true, both scoring tools throw with instructions to skip scoring. Otherwise `apply_scores` answers `{ changed }`, or the shared rejection body of a batch refused whole, as data, its keys as the call submitted them; a call without `scores`, or with an `others` outside `SCORE_TIERS`, fails in the registry's parameter check before the tool runs. `others` sets each candidate `scores` leaves out, in the one batch the watcher judges whole.
 *
 * @param {{ defineTool: Function, table: { get: Function, waitLive: Function, eventFacts: Function, surfaceBefore: Function }, store: object, publish?: (sessionId: string) => void,
 *   resolvePersisted?: (sessionId: string, signal: AbortSignal) => Promise<object|null>, bucketScoreEnabled?: () => boolean }} options
 * @returns {object[]}
 */
export function createTools({
  defineTool, table, store, publish = () => {}, resolvePersisted = async () => null, bucketScoreEnabled = () => false,
}) {
  const assertScoringAvailable = () => {
    if (bucketScoreEnabled()) {
      throw new Error('Automatic resource scoring is enabled. Skip this scoring step and do not retry. If preparing a handoff, continue with the current resource tiers.');
    }
  };

  const tool = ({ name, description, parameters = {}, output = OUTPUT, check = () => {}, run }) => defineTool({
    name, description, parameters, output,
    async execute(args, exec) {
      check(args);
      const sessionId = exec.agent.session.id;
      const entry = await table.waitLive(sessionId, exec.signal);
      return lossless(await run(args, { ...entry, sessionId, session: exec.agent.session }));
    },
  });

  // What the calling session held before its pause began, null outside a pause; inside one, a view the table cannot give is an error, not the absence of a pause.
  const heldBeforePause = async ({ sessionId, session }) => {
    const { pauseSeq } = handoffPhaseOf(table.eventFacts(sessionId), session.surface.nodes);
    if (pauseSeq === null) return null;
    const view = await table.surfaceBefore(sessionId, pauseSeq);
    if (view === null) throw new Error(`session ${sessionId} has no entry to read what it held before the pause`);
    return view;
  };

  // The watcher of the session a tool reads: the one `sessionId` names, else the calling session's.
  const targetWatcher = async (sessionId, exec) => {
    const target = sessionId ?? exec.agent.session.id;
    if (sessionId !== undefined && table.get(sessionId).state === 'unobserved'
      && await resolvePersisted(sessionId, exec.signal) === null) {
      throw new Error(`session ${sessionId} is neither running nor persisted on this host`);
    }
    const { watcher, cwd } = await table.waitLive(target, exec.signal);
    return { target, watcher, cwd };
  };

  const turnReads = ({ sessionId, cwd, dialogueSource, dialogueProjection }) => createTurnReadService({
    store: () => store, sessionId: () => sessionId, projectId: () => resolveProjectKey({ cwd }), dialogueSource, dialogueProjection,
  });

  return [
    defineTool({
      name: 'watcher_status',
      description: "Report whether the Session Watcher is running, the dashboard URL where the host serves one, and one session's current reading: lamp, phase (the wallet clock's), br, u, gEma (smoothed context growth, tokens per call), L, B, model and alert.",
      parameters: {
        sessionId: { type: 'string', description: 'Session to read. Defaults to the calling session; any session this host has run or persisted is readable, and one that has ended is reconstructed first. Before continuing a subagent, read it by its agent id: estimate the share of reuse.bucketTokens the next task needs from get_bucket_summary on the same id, and continue the subagent where reuse.continueAtShare at that share is true, else start a fresh one; a minor fix within 5 calls may continue it either way.' },
      },
      output: OUTPUT,
      async execute({ sessionId }, exec) {
        const { target, watcher } = await targetWatcher(sessionId, exec);
        const status = watcher.getStatus();
        const reading = statusDigest(statusWireWithLedger(status, getLiveLedger(target)));
        const { dead, paths, skills } = watcher.getBucketData();
        const { L, g, cRatio, cacheTtl } = status;
        const reuse = reuseTable({ L, g, cRatio, cacheTtl, dead, rows: [...paths, ...skills] });
        return lossless({ running: true, sessionId: target, reading, cacheTtl, reuse });
      },
    }),
    defineTool({
      name: 'get_bucket_summary',
      description: "List what the session's current context holds: each file and skill with its token size, beside the session id and the segment.",
      parameters: {
        sessionId: { type: 'string', description: 'Session to read. Defaults to the calling session; any session this host has run or persisted is readable, and one that has ended is reconstructed first.' },
      },
      output: TEXT_OUTPUT,
      async execute({ sessionId }, exec) {
        const { target, watcher, cwd } = await targetWatcher(sessionId, exec);
        return bucketSummaryText(watcher.getBucketData(), target, { cwd });
      },
    }),
    tool({
      name: 'get_score_candidates',
      description: 'List the resources the session holds and the tier each counts at.',
      output: TEXT_OUTPUT,
      check: assertScoringAvailable,
      run: (_args, { watcher, cwd }) => {
        assertScoringAvailable();
        return scoreCandidatesText(watcher.scoreChoices().listed, { cwd });
      },
    }),
    tool({
      name: 'apply_scores',
      description: APPLY_SCORES_WORDS.tool,
      parameters: {
        scores: { type: 'object', required: true, additionalProperties: true, description: APPLY_SCORES_WORDS.scores },
        others: { type: 'string', enum: [...SCORE_TIERS], description: APPLY_SCORES_WORDS.others },
      },
      check: assertScoringAvailable,
      run: ({ scores, others }, { watcher, sessionId, cwd }) => {
        assertScoringAvailable();
        const { batch, refusal } = scoreBatchOf(scores, others, watcher.scoreChoices(), { cwd }, realPathOf);
        const { changed, rejected } = watcher.applyScores(batch);
        if (rejected.length > 0) return refusal(rejected);
        if (changed) publish(sessionId);
        return { changed };
      },
    }),
    tool({
      name: 'prepare_handoff',
      description: 'Store a handoff of the current work before the context reset the host offers. It keeps the files and skills the tiers set by apply_scores give, and returns the load token the next segment restores it by.',
      parameters: {
        load_token: { type: 'string', description: 'Token of a handoff to revise. Its kept files and skills are always taken afresh from the current tiers, so the token alone is a complete call after a rescore; summary and next_task change only where passed. An undelivered handoff keeps its token; a delivered one is immutable, so the revision is a new handoff under a new token. Omit to create one.' },
        summary: { type: 'string', description: 'Structured summary of the current work state' },
        next_task: { type: 'string', description: 'The task the handoff carries on, in one line, such as the user\'s request under way; handoffs are listed and found by it. On a revision "" clears it' },
        // Open: a value the registry's check refused would fail the whole call, where the watcher refuses what has no shape item by item.
        keywords: { type: 'json', description: KEYWORDS_WORDS.keywords },
      },
      // The registry's schema does not bound the names, so a call naming one this tool no longer takes is refused here, as data.
      run: async (args, entry) => {
        const unknown = unknownPrepareParameters(args);
        if (unknown) return unknownPrepareReply(unknown);
        return entry.watcher.prepareHandoff({
          summary: args.summary, nextTask: args.next_task, loadToken: args.load_token, keywords: args.keywords, held: await heldBeforePause(entry),
        });
      },
    }),
    tool({
      name: 'get_turn_skeleton',
      description: 'Write the current context epoch to a skeleton file and a notes file with one `## NOTE[T]` heading per block to fill, and return both paths, the snapshot id to submit against, and the protocol for filling them.',
      run: (_args, entry) => entry.watcher.getTurnSkeleton(),
    }),
    tool({
      name: 'submit_turn_notes',
      description: 'Commit the notes file the latest get_turn_skeleton wrote. Session Watcher locates that file itself, so no note text crosses the wire. All-or-nothing: every NOTE section must hold a note — in the notes file or stored by an earlier submission — and the snapshot must still be current.',
      parameters: {
        snapshot_id: { type: 'string', required: true, description: 'snapshot_id from get_turn_skeleton' },
      },
      run: ({ snapshot_id }, entry) => entry.watcher.submitTurnNotes({ snapshot_id }),
    }),
    tool({
      name: 'history_notes',
      description: HISTORY_NOTES_WORDS.tool,
      parameters: {
        range: { type: 'string', description: HISTORY_RANGE_WORDS },
      },
      output: TEXT_OUTPUT,
      check: ({ range }) => assertRange(range),
      run: (args, entry) => turnReads(entry).historyNotes(args),
    }),
    tool({
      name: 'history_grep',
      description: HISTORY_GREP_WORDS.tool,
      parameters: {
        q: { oneOf: QUERY_SHAPES, required: true, description: HISTORY_GREP_WORDS.q },
        range: { type: 'string', description: HISTORY_RANGE_WORDS },
      },
      output: TEXT_OUTPUT,
      check: assertHistoryGrepArgs,
      run: (args, entry) => turnReads(entry).historyGrep(args),
    }),
    tool({
      name: 'history_locate',
      description: HISTORY_LOCATE_WORDS.tool,
      parameters: {
        q: { oneOf: QUERY_SHAPES, required: true, description: HISTORY_LOCATE_WORDS.q },
        range: { type: 'string', description: HISTORY_RANGE_WORDS },
      },
      output: TEXT_OUTPUT,
      check: ({ q, range }) => {
        assertLiterals(q);
        assertRange(range);
      },
      run: (args, entry) => turnReads(entry).historyLocate(args),
    }),
    tool({
      name: 'history_topics',
      description: HISTORY_TOPICS_WORDS.tool,
      parameters: {
        query: { oneOf: QUERY_SHAPES, description: HISTORY_TOPICS_WORDS.query },
        folder: { type: 'string', description: HISTORY_TOPICS_WORDS.folder },
        topic: { type: 'string', description: HISTORY_TOPICS_WORDS.topic },
      },
      output: TEXT_OUTPUT,
      check: assertHistoryTopicsArgs,
      run: (args, entry) => turnReads(entry).historyTopics(args),
    }),
    tool({
      name: 'lineage_headlines',
      description: 'Read the headlines of chosen sessions of the lineage behind the handoff loaded into this session, such as an omitted run of the load reply\'s lineage. Returns one entry per chosen lineage member, oldest to newest.',
      parameters: {
        k: { type: 'string', required: true, description: 'Positions in the lineage, as numbers and closed ranges separated by commas, such as "3", "2-5" or "1,4-6". Each number is the k of an S{k} label and must name a session that has a headline.' },
      },
      check: ({ k }) => assertPositions(k),
      run: (args, entry) => turnReads(entry).lineageHeadlines(args),
    }),
  ];
}
