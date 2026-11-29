// dsh/src/tools.js — the session watcher's agent tools on the DSH host: the Claude Code MCP tool set minus `rotate_session` and `load_handoff`, each answering for the calling agent's own session, `watcher_status` and `get_bucket_summary` also for any session they name.
// Descriptions and the parameter descriptions `index.js` declares are `index.js`'s, word for word; the `sessionId` of `watcher_status` and `get_bucket_summary` exists on this host alone. A returned value is what the Claude Code tool's text carries: the JSON it encodes, `watcher_status`'s without its `url` and with a `reuse` beside its `reading`, or, for `get_bucket_summary` and `get_score_candidates`, the text itself; a watcher method's throw propagates as the tool's error.
import {
  bucketSummaryText, loadedHandoffPayload, scoreBatchOf, scoreCandidatesText, statusDigest, statusWireWithLedger,
} from '../../lib/wire.js';
import { unknownPrepareParameters, unknownPrepareReply } from '../../lib/handoff.js';
import { realPathOf } from '../../lib/real-path.js';
import { getLiveLedger } from '../../lib/rate-lamp-manager.js';
import { reuseTable } from '../../lib/reuse-table.js';
import { buildTurnPage } from '../../lib/turn-page.js';
import { createTurnReadService } from '../../lib/turn-read-service.js';
import { UNUSABLE_POSITIONS_MESSAGE, withLoadRecovery } from '../../lib/turn-tool-recovery.js';
import { parseLineagePositions } from '../../lib/lineage-headlines.js';
import { TURN_ADDRESS_RE, TURN_PAGE_BOUNDARY_RE } from '../../lib/turn.js';
import { HISTORY_EXCERPT_CHARS } from '../../lib/turn-history-budget.js';
import { createDshTurnRecovery } from '../../lib/harness/dsh/turn-recovery.js';
import { autoEntryOf } from '../../lib/harness/dsh/auto-entry.js';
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
function assertBefore(before) {
  if (before !== undefined && !TURN_PAGE_BOUNDARY_RE.test(before)) {
    throw new Error('before must be an S{k} session label or an S{k}:{T} cursor');
  }
}

function assertScope(scope) {
  if (scope !== undefined && !TURN_ADDRESS_RE.test(scope)) throw new Error('scope must be an S{k}:{T} turn address');
}

function assertPositions(k) {
  if (parseLineagePositions(k) === null) throw new Error(UNUSABLE_POSITIONS_MESSAGE);
}

function assertQuery(q) {
  if (typeof q !== 'string' || q.trim() === '' || q.length > HISTORY_EXCERPT_CHARS) {
    throw new Error(`q must be a non-blank string of at most ${HISTORY_EXCERPT_CHARS} characters`);
  }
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

  // The delivery is committed before this runs (ADR 0005), so a failure here is a diagnostic and never the load's.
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
      store, turnPageBuilder: buildTurnPage, dialogueSource, dialogueProjection, notice: recovery.notice,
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
 * `get_turn_skeleton` and `submit_turn_notes` capture the calling session up to the entry its surface owns when an auto handoff is under way (`captureBoundOf`), the conversation before it with the last working turn, and as the manual handoff does otherwise, the turn that asks excluded.
 * When `bucketScoreEnabled()` is true, both scoring tools throw with instructions to skip scoring. Otherwise `apply_scores` answers `{ changed }`, or the shared rejection body of a batch refused whole, as data, its keys as the call submitted them; a call without `scores`, or with an `others` outside `N` and `A`, fails in the registry's parameter check before the tool runs. `others` sets each candidate `scores` leaves out, in the one batch the watcher judges whole.
 *
 * @param {{ defineTool: Function, table: { get: Function, waitLive: Function, eventFacts: Function }, store: object, publish?: (sessionId: string) => void,
 *   resolvePersisted?: (sessionId: string, signal: AbortSignal) => Promise<object|null>, bucketScoreEnabled?: () => boolean }} options
 * @returns {object[]}
 */
export function createTools({
  defineTool, table, store, publish = () => {}, resolvePersisted = async () => null, bucketScoreEnabled = () => false,
}) {
  const recovery = createDshTurnRecovery();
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

  // The bound of a capture the calling session's auto handoff holds: the seq of the entry its surface owns (`autoEntryOf`), read from the session's event facts at each call, so the skeleton and a submission in a later host turn keep to the same bound; none with no entry owned, which leaves the manual capture.
  const captureBoundOf = ({ sessionId, session }) => {
    const index = table.eventFacts(sessionId);
    const entry = index === null ? null : autoEntryOf(index, session.surface.nodes);
    return entry?.owned ? entry.seq : undefined;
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

  const turnReads = ({ sessionId, dialogueSource, dialogueProjection }) => createTurnReadService({
    store: () => store, sessionId: () => sessionId, dialogueSource, dialogueProjection, recovery,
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
        const { L, g, cRatio } = status;
        const reuse = reuseTable({ L, g, cRatio, dead, rows: [...paths, ...skills] });
        return lossless({ running: true, sessionId: target, reading, reuse });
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
        return scoreCandidatesText(watcher.scoreCandidates(), { cwd });
      },
    }),
    tool({
      name: 'apply_scores',
      description: 'Set the tier each resource counts at toward the context a restart rebuilds, which is also what a handoff keeps of it: N nothing, R its attributed lines clipped to a head and tail, S the symbols they fall in, A all of them. A skill takes N or A.',
      parameters: {
        scores: { type: 'object', required: true, additionalProperties: true, description: '{ "<key>": "N" | "R" | "S" | "A" } for each resource to set; a key is the text of a get_score_candidates line before its bracketed tier, or a file\'s whole path' },
        others: { type: 'string', enum: ['N', 'A'], description: '"N" | "A": the tier of every resource scores leaves out; omit to leave them unchanged' },
      },
      check: assertScoringAvailable,
      run: ({ scores, others }, { watcher, sessionId, cwd }) => {
        assertScoringAvailable();
        const { batch, refusal } = scoreBatchOf(scores, others, watcher.scoreCandidates(), { cwd }, realPathOf);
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
      },
      // The registry's schema does not bound the names, so a call naming one this tool no longer takes is refused here, as data.
      run: (args, { watcher }) => {
        const unknown = unknownPrepareParameters(args);
        if (unknown) return unknownPrepareReply(unknown);
        return watcher.prepareHandoff({ summary: args.summary, nextTask: args.next_task, loadToken: args.load_token });
      },
    }),
    tool({
      name: 'get_turn_skeleton',
      description: 'Write the current context epoch to a turn skeleton file and a notes file whose `## NOTE[T]` headings are the slot set, and return both paths, the snapshot id to submit against, and the protocol for filling them.',
      run: (_args, entry) => entry.watcher.getTurnSkeleton({ upTo: captureBoundOf(entry) }),
    }),
    tool({
      name: 'submit_turn_notes',
      description: 'Commit the notes file the latest get_turn_skeleton wrote. Session Watcher locates that file itself, so no note text crosses the wire. All-or-nothing: every NOTE slot must be covered — by a section in the notes file or by a row the store already holds for that turn — and the snapshot must still be current.',
      parameters: {
        snapshot_id: { type: 'string', required: true, description: 'snapshot_id from get_turn_skeleton' },
      },
      run: ({ snapshot_id }, entry) => entry.watcher.submitTurnNotes({ snapshot_id }, { upTo: captureBoundOf(entry) }),
    }),
    tool({
      name: 'turn_page',
      description: 'Read a page of the history turns carried by the handoff loaded into this session, newest first.',
      parameters: {
        before: { type: 'string', description: 'Where to read back from: an S{k}:{T} cursor from the next_before of the handoff load reply or of a previous page, which ends the page before that turn; or a bare S{k} session label from the load reply\'s lineage, which starts at that session\'s end; a session inside an omitted run is addressed as S{k}, k being its own number. Omit for the newest page.' },
      },
      check: ({ before }) => assertBefore(before),
      run: (args, entry) => turnReads(entry).turnPage(args),
    }),
    tool({
      name: 'turn_search',
      description: 'Find a known literal in the transcripts behind the handoff loaded into this session: behaves as grep -F -i -n over them, limited to the active path. Returns one entry per turn the literal landed in, oldest to newest.',
      parameters: {
        q: { type: 'string', required: true, description: 'An exact literal, matched as a case-folded ASCII substring with no tokenization: spacing, punctuation and CJK must match the transcript exactly. A shorter literal reaches more turns, a longer one fewer. Use turn_locate when the wording is uncertain.' },
        scope: { type: 'string', description: 'An S{k}:{T} from turn_locate or from a search entry, narrowing the search to that one turn. Omit to cover the whole lineage.' },
      },
      check: ({ q, scope }) => {
        assertQuery(q);
        assertScope(scope);
      },
      run: (args, entry) => turnReads(entry).turnSearch(args),
    }),
    tool({
      name: 'turn_locate',
      description: 'Find which turns of the loaded handoff mention a remembered term, when the source wording is unknown. Returns entries oldest to newest, each carrying its turn\'s S{k}:{T} scope.',
      parameters: {
        q: { type: 'string', required: true, description: 'One distinctive term, a file path, or a note. Resolved through FTS5 — words are ANDed and CJK is split into bigrams, so a longer phrase narrows toward zero matches.' },
      },
      check: ({ q }) => assertQuery(q),
      run: (args, entry) => turnReads(entry).turnLocate(args),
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
