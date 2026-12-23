// dsh/src/tools.js — the session watcher's agent tools on the DSH host: the SW MCP tool set (`index.js`) minus `rotate_session` and `load_handoff`, each answering for the calling agent's own session, `watcher_status` and `get_bucket_summary` also for any session they name.
// Each description, and each of the parameters `index.js` declares, is the one text both hosts register (`lib/model-tool-words.js`); the `sessionId` of `watcher_status` and `get_bucket_summary` exists on this host alone. A returned value is what the SW MCP tool's text carries: the JSON it encodes, `watcher_status`'s without its `url` and with a `reuse` beside its `reading`, or, for `get_bucket_summary` and `get_score_candidates`, the text itself; a watcher method's throw propagates as the tool's error.
import {
  APPLY_SCORES_WORDS, BUCKET_SUMMARY_WORDS, HISTORY_GREP_WORDS, HISTORY_LOCATE_WORDS, HISTORY_NOTES_WORDS, HISTORY_RANGE_WORDS,
  HISTORY_TOPICS_WORDS, LINEAGE_HEADLINES_WORDS, PREPARE_HANDOFF_WORDS, SCORE_CANDIDATES_WORDS, SUBMIT_TURN_NOTES_WORDS, TURN_SKELETON_WORDS,
  WATCHER_STATUS_WORDS,
} from '../../lib/model-tool-words.js';
import { bucketSummaryText, loadedHandoffPayload, scoreBatchOf, scoreCandidatesText, statusDigest, statusWireWithLedger } from '../../lib/wire.js';
import { scoringToolRefusal } from '../../lib/auto-handoff/calibration.js';
import { SCORE_TIERS } from '../../lib/resource-key.js';
import { unknownPrepareParameters, unknownPrepareReply } from '../../lib/handoff.js';
import { realPathOf } from '../../lib/real-path.js';
import { resolveProjectKey } from '../../lib/project-key.js';
import { getLiveLedger } from '../../lib/rate-lamp-manager.js';
import { reuseTable } from '../../lib/reuse-table.js';
import { createTurnReadService } from '../../lib/turn-read-service.js';
import { HISTORY_QUERY_MESSAGE, INVALID_RANGE_MESSAGE, UNUSABLE_POSITIONS_MESSAGE, withLoadRecovery } from '../../lib/turn-tool-recovery.js';
import { parseLineagePositions } from '../../lib/lineage-headlines.js';
import { parseHistoryRange } from '../../lib/history-range.js';
import { buildLoadPage } from '../../lib/history-notes.js';
import { assertHistoryGrepArgs, queryLiteralsOf } from '../../lib/history-grep.js';
import { assertHistoryTopicsArgs } from '../../lib/history-topics.js';
import { createDshTurnRecovery } from '../../lib/harness/dsh/turn-recovery.js';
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

const STATUS_TARGET = 'Name from list_agents or Session ID. Omit for the current session.';
const REUSE_GUIDANCE = 'For subagent reuse, use get_bucket_summary to estimate the share of reuse.bucketTokens the task needs. Continue if reuse.continueAtShare is true at that share; otherwise start fresh. For a minor fix within 5 calls, you may continue regardless.';

// The checks the zod declarations of `lib/model-tool-inputs.js` make and a DSH string parameter cannot declare.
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

// What both deliveries share: the title of the loading session, which a delivery recorded is followed by, and the payload a handoff's package is enriched to (its lineage headlines and the notes page).
function deliveryParts({ store, sessionTitle }) {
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

  const enriched = ({ dialogueSource, dialogueProjection }, core) => loadedHandoffPayload(core, {
    store, historyNotesBuilder: buildLoadPage, dialogueSource, dialogueProjection, notice: recovery.notice,
  });

  return { retitle, enriched };
}

/**
 * The delivery of a handoff into the calling agent's session in one step, the path of `/sw-load` and `/sw-continue`: `deliver({ agent, signal, args })` waits for the session's live watcher, delivers `args.load_token` or, without one, the one handoff pending for the project, and answers the payload with its recovery sentences, `{ error, retryable }` with its recovery when the delivery could not be recorded, or the watcher's answer when no handoff was found or several are pending.
 * A delivered handoff that has a `next_task` renames the session after it through the title service `sessionTitle()` answers, or undefined when the deployment mounts none, over a title of any source; a rename that fails leaves a stderr line and the delivery answered.
 * The wait's rejection and a watcher method's throw propagate.
 *
 * @param {{ table: { waitLive: Function }, store: object, sessionTitle?: () => ({ rename: Function } | undefined) }} options
 * @returns {(call: { agent: { session: object }, signal: AbortSignal, args: { load_token?: string } }) => Promise<object>}
 */
export function createHandoffDelivery({ table, store, sessionTitle = () => undefined }) {
  const { retitle, enriched } = deliveryParts({ store, sessionTitle });

  async function payloadOf(entry, session, { load_token }) {
    const delivered = await entry.watcher.deliverHandoff(load_token ? { loadToken: String(load_token) } : {});
    if (delivered.ok === false) return { error: delivered.error, retryable: delivered.retryable === true };
    if (!delivered.found) return delivered;
    retitle(session, delivered.handoff_id);
    return enriched(entry, delivered);
  }

  return async ({ agent, signal, args }) => {
    const { session } = agent;
    const entry = await table.waitLive(session.id, signal);
    return lossless(withLoadRecovery(await payloadOf(entry, session, args)));
  };
}

/**
 * The delivery of a handoff in two steps, the path of the automatic continuation, which reads the files a handoff keeps between them: `stage({ agent, signal, args })` waits for the session's live watcher and answers the package of the handoff `args.load_token` names as `createHandoffDelivery` does, with the `revision` it stands at and nothing recorded, or the watcher's answer when no handoff was found or its keep list cannot be parsed; `commit({ agent, signal, args, revision })` records the delivery to the session if the handoff still stands at that revision and answers `{ found: true, handoff_id, claim_result }`, `{ ok: false, error, retryable }` where the delivery could not be recorded or the handoff was revised since it was staged, or `{ found: false }`.
 * A recorded delivery of a handoff that has a `next_task` renames the session after it, as `createHandoffDelivery` does. The wait's rejection and a watcher method's throw propagate.
 *
 * @param {{ table: { waitLive: Function }, store: object, sessionTitle?: () => ({ rename: Function } | undefined) }} options
 * @returns {{ stage: Function, commit: Function }}
 */
export function createHandoffStaging({ table, store, sessionTitle = () => undefined }) {
  const { retitle, enriched } = deliveryParts({ store, sessionTitle });

  return {
    async stage({ agent, signal, args }) {
      const entry = await table.waitLive(agent.session.id, signal);
      const staged = entry.watcher.stageHandoff({ loadToken: String(args.load_token) });
      return lossless(withLoadRecovery(staged.found ? await enriched(entry, staged) : staged));
    },
    async commit({ agent, signal, args, revision }) {
      const { session } = agent;
      const { watcher } = await table.waitLive(session.id, signal);
      const delivered = watcher.commitHandoff({ loadToken: String(args.load_token), revision });
      if (delivered.found) retitle(session, delivered.handoff_id);
      return delivered;
    },
  };
}

/**
 * The tool definitions over `table`.
 * Each permitted call waits for its target session's watcher to leave `bootstrapping` — the calling session's, or the one `watcher_status` or `get_bucket_summary` names — and lets the wait's rejection — a failed watcher's diagnostic message, an abort, a missing entry — propagate as the tool's error.
 * An explicit target is an exact Session id first; only a miss in both the watcher table and persistence tries the caller's subagent tree. `resolvePersisted` ensures the record it finds and returns null on a miss. The resolved id goes through the same watcher lookup.
 * `store` is the store the turn reads go through; `publish(sessionId)` signals that a session's readings changed, which `apply_scores` does when a tier changed.
 * `get_turn_skeleton` and `submit_turn_notes` capture the calling session's current member (`captureCurrentEpochTurns`), up to the handoff's first frame in its log.
 * `prepare_handoff` hands the watcher the calling agent's session as the checkpoint the call stands at, and the watcher reads what the handoff keeps there (`SessionWatcher.prepareHandoff`): a handoff inside a Handoff Pause keeps only what the log held before the pause's start, and one whose checkpoint the table cannot read is refused with a retryable reply and nothing stored, the other tools unaffected; a cut that cannot be read fails the call, with no handoff written.
 * When `bucketScoreEnabled()` is true, both scoring tools throw with instructions to skip scoring. Otherwise `apply_scores` answers `{ changed }`, or the shared rejection body of a batch refused whole, as data, its keys as the call submitted them; a call without `scores`, or with an `others` outside `SCORE_TIERS`, fails in the registry's parameter check before the tool runs. `others` sets each candidate `scores` leaves out, in the one batch the watcher judges whole.
 *
 * @param {{ defineTool: Function, table: { get: Function, waitLive: Function }, store: object, publish?: (sessionId: string) => void,
 *   resolvePersisted?: (sessionId: string, signal: AbortSignal) => Promise<object|null>, resolveAgentName?: (agent: object, name: string, signal: AbortSignal) => Promise<string>|undefined, bucketScoreEnabled?: () => boolean }} options
 * @returns {object[]}
 */
export function createTools({
  defineTool, table, store, publish = () => {}, resolvePersisted = async () => null, resolveAgentName = () => undefined, bucketScoreEnabled = () => false,
}) {
  const assertScoringAvailable = () => {
    const refusal = scoringToolRefusal(bucketScoreEnabled());
    if (refusal !== null) throw new Error(refusal);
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

  const observed = async (id, signal) => table.get(id).state !== 'unobserved' || await resolvePersisted(id, signal) !== null;

  const targetWatcher = async (sessionId, exec) => {
    let target = sessionId ?? exec.agent.session.id;
    if (sessionId !== undefined && !await observed(sessionId, exec.signal)) {
      target = await resolveAgentName(exec.agent, sessionId, exec.signal);
      if (target === undefined || target === sessionId || !await observed(target, exec.signal)) {
        throw new Error(`session ${sessionId} is neither running nor persisted on this host`);
      }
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
      description: WATCHER_STATUS_WORDS.tool,
      parameters: {
        sessionId: { type: 'string', description: `${STATUS_TARGET} ${REUSE_GUIDANCE}` },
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
      description: BUCKET_SUMMARY_WORDS.tool,
      parameters: {
        sessionId: { type: 'string', description: STATUS_TARGET },
      },
      output: TEXT_OUTPUT,
      async execute({ sessionId }, exec) {
        const { target, watcher, cwd } = await targetWatcher(sessionId, exec);
        return bucketSummaryText(watcher.getBucketData(), target, { cwd });
      },
    }),
    tool({
      name: 'get_score_candidates',
      description: SCORE_CANDIDATES_WORDS.tool,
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
      description: PREPARE_HANDOFF_WORDS.tool,
      parameters: {
        load_token: { type: 'string', description: PREPARE_HANDOFF_WORDS.load_token },
        summary: { type: 'string', description: PREPARE_HANDOFF_WORDS.summary },
        next_task: { type: 'string', description: PREPARE_HANDOFF_WORDS.next_task },
        // Open: a value the registry's check refused would fail the whole call, where the watcher refuses what has no shape item by item.
        keywords: { type: 'json', description: PREPARE_HANDOFF_WORDS.keywords },
      },
      // The registry's schema does not bound the names, so a call naming one this tool no longer takes is refused here, as data.
      run: async (args, entry) => {
        const unknown = unknownPrepareParameters(args);
        if (unknown) return unknownPrepareReply(unknown);
        return entry.watcher.prepareHandoff({
          summary: args.summary, nextTask: args.next_task, loadToken: args.load_token, keywords: args.keywords, checkpoint: entry.session,
        });
      },
    }),
    tool({
      name: 'get_turn_skeleton',
      description: TURN_SKELETON_WORDS.tool,
      run: (_args, entry) => entry.watcher.getTurnSkeleton(),
    }),
    tool({
      name: 'submit_turn_notes',
      description: SUBMIT_TURN_NOTES_WORDS.tool,
      parameters: {
        snapshot_id: { type: 'string', required: true, description: SUBMIT_TURN_NOTES_WORDS.snapshot_id },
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
      description: LINEAGE_HEADLINES_WORDS.tool,
      parameters: {
        k: { type: 'string', required: true, description: LINEAGE_HEADLINES_WORDS.k },
      },
      check: ({ k }) => assertPositions(k),
      run: (args, entry) => turnReads(entry).lineageHeadlines(args),
    }),
  ];
}
