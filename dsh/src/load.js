// dsh/src/load.js — the load of a handoff into a session as DSH carries it: the delivery, the paths its keep list plans resolved to files and read, the payload message and the read message that hand the batch to the model, the lead and the envelope of the follow-up, the hand-over that queues them, and the `/sw-load` command around them.
// What a load states, the read plan, the batch of what the reads came back with, the follow-up rules, the refusal of a session that has begun work and the answer to a delivery that gives no one handoff, is `lib/auto-handoff/load-plan.js`'s; here are the path resolution, the tool pairs and carrier evidence of the messages, DSH's statement of where they stand and `source.kind: 'user'`. The kept text is shown from the Working Tree as compact evidence, a file's path once over its ranges, and the observation is recorded by the load itself (ADR 0030), so no tool is executed. It knows no Cordis: the delivery, the read, the working directory and the DSH message factory (`kit`) reach it by parameter.
import { randomUUID } from 'node:crypto';

import {
  LOAD_COMMAND_DESCRIPTION, batchOf, discoveryRefusalOf, fileReadsOf, followupTextOf, freshRefusalOf, loadRuleOf, loadedSummaryOf, modelPayloadOf,
} from '../../lib/auto-handoff/load-plan.js';
import { carryChanges, foldCarried } from '../../lib/carried-evidence.js';
import { keptFileOf } from '../../lib/kept-file.js';
import { LOAD_PAYLOAD_CALL, loadMessageInput } from '../../lib/harness/dsh/load-message.js';
import { loadedLead, quoted } from '../../lib/loaded-lead.js';

const NO_ROUTE = 'No model route is known for this session yet.';
const messageOf = error => (error instanceof Error ? error.message : String(error));

function routeOf(agent) {
  const selection = agent.model.current();
  return selection ? { provider: selection.provider, model: selection.model } : null;
}

const failed = reason => ({ failed: { reason } });

/**
 * Load the handoff `token` names, or, where `deliver` is `createHandoffDelivery`'s and there is no token, the one pending for the project, into `session`, the session of `agent`. `/sw-load` runs it as the body of a maintenance task; the continuation of an auto handoff calls it at a stop point, outside one.
 * The route is the provider and model of `agent.model.current()`, the selection the next request starts from; with none nothing is delivered. `deliver({ agent, signal, args })` is `createHandoffDelivery`'s, `args` being `{ load_token }` or `{}`, or the `stage` of `createHandoffStaging`, which takes a token alone, records no delivery and states the `revision` the handoff stands at, which `loaded` then carries (`commitLoaded` records the delivery at it).
 * The plan is the shared `fileReadsOf` of the delivery over `keptFileOf` (each path itself when absolute, else under the session's working directory, then the payload's `project_dir`): an entry the plan never reads, or whose path no candidate resolves to a regular file, is answered as never read, with its reason, and ends in `skipped`. Each file is read once, all its ranges together, by `readFile(agent, key, ranges, signal)`, which answers `{ read, displayPath }` as `readObserved` does over the shared Working Tree, recording the agent's observation of a readable read only when the backend maps the path and states its version; `key` is the Working Tree key and `displayPath` the path the block shows. What the load states of those answers (the skipped and unread entries, the rows each block shows, the count of reads) is the shared `batchOf`'s, which takes them from what the reads came back with.
 * `cwdOf(session)` is the session's working directory.
 * The messages are `kit.createUserMessage` over `loadMessageInput`, both under the route: the payload message holds the `load_handoff` call whose text is the JSON of the delivery's `modelPayloadOf` alone (the fields the host plans the reads and the skills by stay out), and the read message, built only when a block was rendered, holds one call per file rendered, each call's `arguments` the JSON of its logical argument object `{ file_path, ranges: [{ offset, limit }] }` over the windows as asked that reached the block and its text the rendering, whose rows are the lines shown, ended by a newline so that blocks a route joins with nothing between them stay apart. The read message's source also holds `paths`, the evidence of the lines the blocks show: for each block, under its key and the displayed path, the lines it shows, never a requested or unread line, stated as `carryChanges` states them against nothing carried.
 * Nothing is handed to the agent and no session event is appended here.
 *
 * @returns {Promise<{ loaded: { token: string, revision: unknown, reads: number, files: number, skipped: { path: string, reason: string }[],
 *   unread: { path: string, range: [number, number] }[], skills: string[],
 *   empty: boolean, messages: object[] } } | { failed: { reason: string } }>}
 */
export async function loadHandoffInto({ agent, session, deliver, kit, signal, token, cwdOf, readFile }) {
  const route = routeOf(agent);
  if (route === null) return failed(NO_ROUTE);
  const args = token ? { load_token: token } : {};
  let payload;
  try {
    payload = await deliver({ agent, signal, args });
  } catch (error) {
    return failed(`Loading failed: ${messageOf(error)}`);
  }
  const refusal = discoveryRefusalOf(payload, token);
  if (refusal !== null) return failed(refusal);

  const cwd = cwdOf(session);
  const { skipped: results, windowsByFile } = fileReadsOf(payload, path => keptFileOf(path, cwd, payload.project_dir));
  for (const [file_path, ranges] of windowsByFile) {
    const { read, displayPath } = await readFile(agent, file_path, ranges, signal);
    // The batch states what the read answered, not the file text the windows were cut from, which the load does not keep.
    const { text: _text, ...answered } = read;
    results.push({ path: file_path, displayPath, ranges, read: answered });
  }
  const { batch, followup } = batchOf(payload, results);

  const idPrefix = `sw-load-${randomUUID().slice(0, 8)}`;
  const deliveryCall = { id: `${idPrefix}-0`, name: LOAD_PAYLOAD_CALL, arguments: JSON.stringify(args), text: JSON.stringify(modelPayloadOf(payload)) };
  const readCalls = batch.blocks.map(({ key, text, reached }, index) => ({
    id: `${idPrefix}-${index + 1}`, name: 'read', arguments: JSON.stringify({ file_path: key, ranges: reached }), text: `${text}\n`,
  }));
  let messages;
  try {
    messages = [kit.createUserMessage(loadMessageInput({ route, calls: [deliveryCall] }))];
    if (readCalls.length > 0) {
      // The shown lines are all new against nothing carried: the canonical evidence the seal's baseline reads back.
      const shownByFile = new Map(batch.blocks.map(({ key, displayPath, read }) => [key, { displayPath, read }]));
      const { paths } = carryChanges(foldCarried([]), { paths: shownByFile, skills: new Map() });
      messages.push(kit.createUserMessage(loadMessageInput({ route, calls: readCalls, paths })));
    }
  } catch (error) {
    return failed(`Loading did not finish: ${messageOf(error)}`);
  }
  return {
    loaded: {
      token: payload.load_token,
      revision: payload.revision,
      reads: batch.reads,
      files: readCalls.length,
      ...followup,
      messages,
    },
  };
}

/**
 * The record of the delivery of a handoff `loadHandoffInto` read through `createHandoffStaging`'s `stage`: `commit({ agent, signal, args: { load_token }, revision })` is that factory's, and its answer is the refusal of a delivery worded as `loadHandoffInto` words one: `{ failed: { reason } }` where the delivery was refused or could not be recorded, the handoff revised since it was read among the reasons, or where the commit threw, and `{ committed: true }` where it was recorded.
 *
 * @returns {Promise<{ committed: true } | { failed: { reason: string } }>}
 */
export async function commitLoaded({ agent, signal, commit, token, revision }) {
  let answer;
  try {
    answer = await commit({ agent, signal, args: { load_token: token }, revision });
  } catch (error) {
    return failed(`Loading failed: ${messageOf(error)}`);
  }
  const refusal = discoveryRefusalOf(answer, token);
  return refusal === null ? { committed: true } : failed(refusal);
}

/**
 * The follow-up that wakes the model on a loaded handoff: what the message before it holds, or the two before it when `reads` is positive, then the shared rules of the load (`followupTextOf`), which treat the payload as the task's established state and state the `skipped` and `unread` entries.
 * The opening is `loadedLead`, DSH's statement that the load's messages are the `load_handoff` call and the `read` calls of the kept files, one per rendered file, each result the lines of the file the load shows, and the shared rule of `loadRuleOf`. By default the rules have the model present the state and wait for the user to confirm it; with `resume`, used after a handoff clear, they have it continue the task directly from its next step.
 * Every value goes through `quoted` as the carrier's rendering, so none forms the whitespace-bounded `/name` token by which DSH's scan of a user message (`SKILL_GESTURE` in the DSH checkout's `packages/skill/tool-skill/src/index.ts`) injects a skill without a `skill` call.
 */
export function loadedText({ token, skipped, unread, skills, empty, reads }, { resume = false } = {}) {
  const place = reads > 0
    ? 'The two messages before this one are the handoff\'s `load_handoff` call with its payload, then the `read` calls of the kept files, one per file, each result the file\'s current text.'
    : 'The message before this one is the handoff\'s `load_handoff` call with its payload.';
  const placed = `${loadedLead(token)} ${place} ${loadRuleOf(reads > 0)}`;
  return [placed, followupTextOf({ skipped, unread, skills, empty }, { resume, quote: quoted })].join('\n\n');
}

/**
 * The follow-up user message of a loaded handoff, with a fresh id: the text of `loadedText` (with `resume` its resuming variant) as the user's own message, so it opens a History Turn and a measurement turn as a typed message does. A command queues it (`handOver`) and the stop point of a continuing turn queues it behind the load's messages in the agent's next-step inbox.
 */
export function followupMessageOf(loaded, { resume } = {}) {
  return { id: randomUUID(), role: 'user', content: [{ type: 'text', text: loadedText(loaded, { resume }) }], source: { kind: 'user' } };
}

/**
 * Hand a loaded handoff to `agent`: `agent.inject` takes each of its messages in order, the payload message and then the read message when there is one, and `agent.followup` queues its follow-up message (`followupMessageOf`), which wakes the agent. A throw propagates and retracts nothing injected before it.
 */
export function handOver({ agent, loaded, resume }) {
  // The messages are injected and the follow-up queued back to back after the maintenance task has settled, because `cancel()` clears the inbox; and the plugin appends no session event itself, because a lifecycle-valid assistant and tool exchange cannot be written while the agent is idle.
  for (const message of loaded.messages) agent.inject(message);
  agent.followup(followupMessageOf(loaded, { resume }));
}

const COMMAND_NAME = 'sw-load';
const COMMAND_INPUT = { hint: 'handoff token (optional)' };

const USAGE = 'Usage: /sw-load [token]';
const NOT_IDLE = '/sw-load runs only while the agent is idle.';

const failure = text => ({ kind: 'error', text });
const success = text => ({ kind: 'success', text });

/**
 * The `/sw-load` command definition: a blank input loads the one handoff pending for the session's project, a single whitespace-free word is the token, and anything else answers the usage.
 * A session whose turn boundary (`turnBoundaryOf`, the agent registry's) shows a turn open or begun answers the new-session text and loads nothing: a load is for a session that has not started work (ADR 0033).
 * `loadHandoffInto` runs as one `agent.runMaintenance` task under the invocation's signal; only `runMaintenance` refusing the agent throws synchronously, and answers the idle text. A failed load answers its reason; a loaded handoff is handed over (`handOver`) once the task has settled, and the command answers the counts. The command appends no session event and flushes nothing: the loop flushes before its next step.
 * A rejection of the task and a throw of the hand-over reach the caller unchanged.
 * `deliver`, `readFile`, `kit` and `cwdOf` are `loadHandoffInto`'s.
 *
 * @returns {{ name: string, description: string, input: { hint: string }, handler: Function }} the definition the command registry takes
 */
export function createLoadCommand({ deliver, readFile, kit, cwdOf, turnBoundaryOf }) {
  async function handler({ agent, rawInput, signal }) {
    const token = rawInput.trim();
    if (/\s/.test(token)) return failure(USAGE);
    const boundary = turnBoundaryOf(agent.session);
    const notFresh = freshRefusalOf({ turnOpen: boundary.openTurnStartSeq !== null, turnsBegun: boundary.lastTurn > 0 });
    if (notFresh !== null) return failure(notFresh);
    let maintenance;
    try {
      maintenance = agent.runMaintenance(() => loadHandoffInto({
        agent, session: agent.session, readFile, deliver, kit, signal, token, cwdOf,
      }));
    } catch {
      return failure(NOT_IDLE);
    }
    const outcome = await maintenance;
    if (outcome.failed) return failure(outcome.failed.reason);
    const { loaded } = outcome;
    handOver({ agent, loaded });
    return success(loadedSummaryOf(loaded.token, { reads: loaded.reads, files: loaded.files, skipped: loaded.skipped.length }));
  }
  return { name: COMMAND_NAME, description: LOAD_COMMAND_DESCRIPTION, input: COMMAND_INPUT, handler };
}
