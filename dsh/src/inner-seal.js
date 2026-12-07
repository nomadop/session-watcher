// dsh/src/inner-seal.js — the inner seal: the `agent/pre-step` listener that summarizes the unsealed source before the step and, for a range worth sealing, replaces it with an inner-seal carrier, a finished answer that ends the range staying on the surface behind the carrier for the next seal; a handoff's pause takes one summary of the whole range that replaces nothing and stands in an end record. The same listener, outermost, goes on with an auto handoff the log holds: behind the downstream listeners, the handoff's entry.
// It knows no Cordis and imports no DSH package: the services and the DSH values reach it by parameter.
import { eventFactsOf } from '../../lib/harness/dsh/event-facts.js';
import { pluginRecordType } from '../../lib/harness/dsh/plugin-record.js';
import { innerSource, skeletonSlots } from '../../lib/inner-seal/source.js';
import { ASK_TOOL_NAME } from '../../lib/harness/dsh/history-turn-rules.js';
import { askAnswersOf } from '../../lib/harness/dsh/ask-result.js';
import { CARRIER_TABLE, carriesEvidence } from '../../lib/harness/dsh/carrier-table.js';
import { requestTextOf } from '../../lib/harness/dsh/message-blocks.js';
import { labelSlots } from '../../lib/harness/dsh/slot-labels.js';
import { assembleCarrierSource, renderCarrier, sourceEventSeqsOf } from '../../lib/inner-seal/carrier.js';
import { carryState } from '../../lib/inner-seal/state-block.js';
import { GIT_STATE_ITEM } from '../../lib/inner-seal/git-state.js';
import { carriedOf, renderCarried, runsOf } from '../../lib/carried-evidence.js';
import { stockOf, uncachedOf } from '../../lib/measurement/usage.js';
import { touchedOf } from '../../lib/inner-seal/touched.js';
import { estimateInnerA, INNER_QUOTE, innerQuote } from '../../lib/inner-seal/quote.js';
import { ATTEMPT_RECORD_NAME } from '../../lib/inner-seal/attempt-record.js';
import { CALL_RECORD_NAME, UNCACHED_SHARE_ALERT } from '../../lib/inner-seal/call-record.js';
import { END_RECORD_NAME, SUMMARIZED_OUTCOME } from '../../lib/inner-seal/end-record.js';
import { createRetryLadder } from '../../lib/inner-seal/ladder.js';
import { summarizeSlots } from './inner-summary.js';
import { hostDiagnostic, writeDiagnostic } from './watcher-table.js';
import { handoffPhaseOf } from './handoff-gate.js';
import { autoEntryInput } from '../../lib/harness/dsh/auto-entry.js';

/** The plugin record the seal appends for each auxiliary call whose stream it consumed: the call record's name under the DSH log's plugin-record namespace. */
export const INNER_CALL_RECORD_TYPE = pluginRecordType(CALL_RECORD_NAME);
/** The plugin record the monitor appends as an attempt's summary request is dispatched: the attempt record's name under the DSH log's plugin-record namespace. */
export const INNER_ATTEMPT_RECORD_TYPE = pluginRecordType(ATTEMPT_RECORD_NAME);
/** The plugin record the monitor appends when an attempt fails, is cancelled or only summarizes a pause's range: the end record's name under the DSH log's plugin-record namespace. */
export const INNER_END_RECORD_TYPE = pluginRecordType(END_RECORD_NAME);

/** The text of anything a seal can throw: an error's message, any other value as text. */
export const messageOf = error => (error instanceof Error ? error.message : String(error));

const USAGE_FIELDS = ['inputTokens', 'cacheReadTokens', 'cacheWriteTokens'];

// The diagnostic of one recorded call, read from its observed stream: the uncached share under DSH's exclusive usage fields when the usage carries all three, a present zero counting, written only above the alert; else the gap.
function diagnose({ session, recordSeq, call, range, kit }) {
  const usage = kit.lastAssistantStreamChunk(call.stream, 'usage')?.usage;
  const at = `record seq ${recordSeq}`;
  const missing = usage === undefined ? USAGE_FIELDS : USAGE_FIELDS.filter(field => typeof usage[field] !== 'number');
  if (missing.length > 0) {
    const what = usage === undefined ? 'reported no usage' : `reported no ${missing.join(', ')}`;
    writeDiagnostic(session.id, hostDiagnostic('inner_usage_gap', `${at}: the auxiliary call ${what}, so its uncached share is unknown`));
    return;
  }
  const canonical = { input: usage.inputTokens, cacheRead: usage.cacheReadTokens, cacheWrite: usage.cacheWriteTokens };
  const share = uncachedOf(canonical) / stockOf(canonical);
  if (!(share > UNCACHED_SHARE_ALERT)) return;
  const { provider, model, reasoningEffort } = call.selection;
  const selection = `${provider}/${model}${reasoningEffort === undefined ? '' : ` ${reasoningEffort}`}`;
  writeDiagnostic(session.id, hostDiagnostic('inner_uncached_share',
    `${at}, range ${range[0]}-${range.at(-1)}, selection ${selection}: share ${share} above alert ${UNCACHED_SHARE_ALERT}`));
}

// A throw from either check counts as unbalanced.
function pairingBalanced(kit, session, startSeq, endSeq) {
  try {
    return kit.toolPairingBalancedBefore(session, startSeq) && kit.toolPairingBalancedAfter(session, endSeq);
  } catch {
    return false;
  }
}

/** The extension a saved image's file name takes from the media type of the normalized image `readImage` answers. */
const IMAGE_EXTENSIONS = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp', 'image/gif': '.gif' };

const stemOf = name => (name === undefined ? 'image' : name.replace(/\.[^./]*$/, '') || name);

// Each slot's attachments, from the file and image blocks of its range nodes in order: a file moves as it is; an image's normalized bytes are saved as a file named for their media type, kept beside the original attachment's id and name.
async function attachmentsOf({ slots, range, events, attachments, signal }) {
  const selected = new Set(range);
  const bySeq = new Map(events.map(event => [event.seq, event]));
  const answer = [];
  for (const { seqs } of slots) {
    const held = [];
    for (const seq of seqs.filter(each => selected.has(each))) {
      const content = (bySeq.get(seq).data?.message ?? bySeq.get(seq).data)?.content;
      for (const block of Array.isArray(content) ? content : []) {
        if (block?.type === 'file') held.push({ file: block.attachment });
        if (block?.type !== 'image') continue;
        const original = block.attachment;
        const { ref, data } = await attachments.readImage(original, signal);
        const file = await attachments.saveFile({ data, name: `${stemOf(original.name)}${IMAGE_EXTENSIONS[ref.mediaType]}` });
        held.push({ file, image: { attachmentId: original.attachmentId, ...(original.name === undefined ? {} : { name: original.name }) } });
      }
    }
    answer.push(held);
  }
  return answer;
}

// The text of a message's text blocks, in order, with nothing between.
const textOfMessage = message => message.content.filter(block => block.type === 'text').map(block => block.text).join('');

// One call's questions that the user answered, each `{ question, user }` as its arguments and its result state them, the answer bound to the question by id, its `user` the labels the user selected in the order given and then the custom text, each as the tool logged it; none for a call whose result is missing or marked as an error, a result `askAnswersOf` reads as no answers, and nothing partial of a question, an answer or an id that does not read as the shape, or of an answer with no text.
function answeredOf(args, result) {
  if (result === undefined || result.isError === true) return [];
  let asked;
  try {
    asked = JSON.parse(args)?.questions;
  } catch {
    return [];
  }
  if (!Array.isArray(asked)) return [];
  const answers = askAnswersOf(textOfMessage(result));
  return asked.flatMap((item) => {
    const answer = typeof item?.id === 'string' ? answers.find(each => each.id === item.id) : undefined;
    const user = answer === undefined ? '' : [...answer.selected, ...(answer.custom ? [answer.custom] : [])].join('\n');
    return typeof item?.question === 'string' && user.trim() !== '' ? [{ question: item.question, user }] : [];
  });
}

// Each slot's original questions with the user's answers, from the frozen events of its seqs in order: the questions of each `ask_user_question` call of its assistant messages (`answeredOf`) with the result paired by call id, and `seqs` the result's own seq. A pruner's replacement follows the original it stands for in its slot, so the first result of an id is the original. This is a prompt supplement the seal can do without: a call whose payload does not read as questions with answers adds nothing, and the seal goes on.
function questionsOf({ slots, bySeq }) {
  return slots.map(({ seqs }) => {
    const events = seqs.map(seq => bySeq.get(seq));
    const results = new Map();
    for (const event of events) {
      if (event.type === 'tool/result' && !results.has(event.data.message.toolCallId)) results.set(event.data.message.toolCallId, event);
    }
    return events.filter(event => event.type === 'assistant/message').flatMap(({ data }) => data.message.content
      .filter(block => block.type === 'tool-call' && block.name === ASK_TOOL_NAME)
      .flatMap(({ id, arguments: args }) => {
        const result = results.get(id);
        if (result === undefined) return [];
        // The result alone: the asking message's own text is not in the carrier.
        return answeredOf(args, result.data.message).map(pair => ({ ...pair, seqs: [result.seq] }));
      }));
  });
}

const holdsEvidence = event => event?.type === 'user/message' && carriesEvidence(event.data?.source);

// The held files read through `read`, each over its held lines, beside the held skills: what a carrier built now states.
async function currentOf(held, read, agent, signal) {
  const current = { paths: new Map(), skills: held.skills };
  for (const [key, lines] of held.paths) {
    const { read: answer, displayPath } = await read(agent, key, runsOf(lines).map(([first, last]) => ({ offset: first, limit: last - first + 1 })), signal);
    current.paths.set(key, { displayPath, read: answer });
  }
  return current;
}

// The carrier sources the surface holds outside `range`, in surface order, which the next request still holds ahead of the carrier being built (the carriers, and the read message a load showed its kept lines in). Evidence inside the range is known by its message id from the slice, the range's nodes being unchanged, and is withdrawn with the range, so it is no baseline.
function retainedSources(session, range, bySeq) {
  const inside = new Set(range.map(seq => bySeq.get(seq)).filter(holdsEvidence).map(event => event.data.id));
  return session.deriveMessages()
    .filter(each => each.role === 'user' && carriesEvidence(each.source) && !inside.has(each.id))
    .map(each => each.source);
}

// The git state as the read `carryState` takes, made ahead of the synchronous stretch because the commands take an await: none where the host has no read or the directory is no repository, and a read that fails as one that throws, so the item is reported and left out as any item whose read fails is, and a cancel meets the abort check that follows instead.
async function gitAhead(readGit, session, signal) {
  if (readGit === undefined) return undefined;
  try {
    const text = await readGit(session, signal);
    return text === null ? undefined : () => text;
  } catch (error) {
    return () => { throw error; };
  }
}

// The `state` field a carrier built now carries against the retained carriers `earlier`, null where it shows none, `git` the git state's read, none where the host has none (`gitAhead`). The session's tools are those its request header lists. An item that fails shows none of itself and writes one diagnostic line naming it; a state that cannot be read at all writes one line and shows none; the seal goes on either way.
function stateAt(session, readState, earlier, git) {
  try {
    const tools = new Set((session.requestHeader()?.tools ?? []).map(({ name }) => name));
    const state = readState(session);
    return carryState({ ...state, items: { ...state.items, [GIT_STATE_ITEM.key]: git } }, {
      stateItems: CARRIER_TABLE.stateItems, tools, earlier, failed: (item, error) => writeDiagnostic(session.id, hostDiagnostic('inner_state_failed', `${item.key}: ${messageOf(error)}`)),
    });
  } catch (error) {
    writeDiagnostic(session.id, hostDiagnostic('inner_state_failed', error));
    return null;
  }
}

// The tokens the summary call reads of the session's active history, the meter's request pressure now: the summary request carries that history, which this stands for without assembling it. A total that is no finite non-negative number is none, which `innerQuote` leaves unused; a meter that throws is kept as the failure `quoteOf` reports.
function historyReadOf(meter, session) {
  try {
    return { tokens: meter.measure(session).totalTokens };
  } catch (error) {
    return { error };
  }
}

// The quote of sealing `range` now, with the pair it read, null where it read none (`ctp`), over the request texts of the messages the session derives from the frozen slice and the text `renderCarried` renders for B, priced under the pair `ctpOf` reads for the session, with the one read of the history the summary call makes (`historyReadOf`) at the cache-read price: the held files are read through `readUnobserved`, which records no observation, and whatever the estimate, the ratio or the history read throws, a session with no pair included, leaves that input missing, one diagnostic line naming why.
async function quoteOf({ session, agent, signal, range, stepN, held, bySeq, readUnobserved, ctpOf, cRatio, preset, history }) {
  let estimate = null;
  let ctp = null;
  try {
    const read = ctpOf(session.id);
    if (read === null) throw new Error(`session ${session.id} has no model policy to price its range under`);
    ctp = read;
    const current = await currentOf(held, readUnobserved, agent, signal);
    const carried = carriedOf(retainedSources(session, range, bySeq), current);
    const texts = range.flatMap((seq) => {
      const message = session.deriveEventMessage(bySeq.get(seq));
      return message === null ? [] : [requestTextOf(message)];
    });
    estimate = estimateInnerA({ n: stepN, texts, bText: renderCarried(carried), ctp });
  } catch (error) {
    writeDiagnostic(session.id, hostDiagnostic('inner_quote_failed', error));
  }
  let ratio = null;
  try {
    ratio = cRatio(session.id);
  } catch (error) {
    writeDiagnostic(session.id, hostDiagnostic('inner_quote_failed', error));
  }
  if (history.error !== undefined) writeDiagnostic(session.id, hostDiagnostic('inner_quote_failed', history.error));
  return { quote: innerQuote({ n: stepN, estimate, cRatio: ratio, preset, summaryReadCost: history.tokens }), ctp };
}

// Each request owns its scope until either its summary is committed or its attempt is closed. The step's original signal is the authority for dispatching another request.
async function requestSummary({ sessionCall, session, range, quote, ctp, index, events, selection, fallback, slots, held, signal, kit }, commit) {
  const ladder = createRetryLadder({ selection, fallback });
  for (;;) {
    let retry;
    try {
      return await summarizeSlots({ sessionCall, session, index, events, selection: ladder.current(), slots, range, held, signal, kit, ctp, quote }, async (summary, callSignal) => {
        const attempt = summary.recording;
        let recordSeq;
        let recorded = false;
        const settle = () => {
          if (recorded) return recordSeq;
          recordSeq = attempt.recordCall(summary.call);
          recorded = true;
          diagnose({ session, recordSeq, call: summary.call, range, kit });
          return recordSeq;
        };
        const failed = (reason) => {
          try {
            settle();
          } catch (error) {
            if (callSignal.aborted) return callSignal.reason;
            return new Error(`inner seal of session ${session.id} failed: ${reason}; its call record could not be appended: ${messageOf(error)}`, { cause: error });
          }
          return callSignal.aborted ? callSignal.reason : new Error(`inner seal of session ${session.id} failed: ${reason}`);
        };
        try {
          if (summary.ok) return await commit({ attempt, summary, settle, failed, signal: callSignal });
          const error = failed(summary.reason);
          if (recorded) retry = summary.failure;
          throw error;
        } catch (error) {
          attempt.failed(error, { cancelled: callSignal.aborted, cancelReason: callSignal.reason });
          throw error;
        }
      });
    } catch (error) {
      if (retry === undefined) throw error;
      signal.throwIfAborted();
      if (!ladder.next(retry)) throw error;
    }
  }
}

// Whether an end record of a summary stands in the log after `seq`, whatever order the Map was filled in.
function summarizedAfter(facts, seq) {
  for (const [at, fact] of facts) {
    if (at > seq && fact.summarized) return true;
  }
  return false;
}

/**
 * The seal listener for `agent/pre-step`.
 * @param {{ readMode: (session: object) => { mode: string },
 *   eventFacts: (sessionId: string) => (Map<number, object>|null),
 *   readSession: (sessionId: string) => Promise<{ events: object[] }>,
 *   heldView: (sessionId: string, events: object[]) => { paths: Map<string, number[]>, skills: Map<string, string>, effects: { seq: number, kind: 'path'|'skill', key: string }[] },
 *   readFile: (agent: object, key: string, ranges: { offset: number, limit: number }[], signal: AbortSignal) => Promise<{ read: object, displayPath: string }>,
 *   readUnobserved: (agent: object, key: string, ranges: { offset: number, limit: number }[], signal: AbortSignal) => Promise<{ read: object, displayPath: string }>,
 *   readState: (session: object) => { asOfSeq: number, items: Record<string, () => unknown> },
 *   readGit?: (session: object, signal: AbortSignal) => Promise<(string|null)>,
 *   cRatio: (sessionId: string) => (number|null),
 *   ctpOf: (sessionId: string) => ({ ascii: number, cjk: number }|null),
 *   attachments: object, meter: object, kit: object,
 *   sessionCall: Function,
 *   gate: (request: { session: object, signal: AbortSignal, modelSelection: object, claimedMessages: object[] }) => Promise<({ decision: string }|null)>,
 *   autoHandoffEnabled: () => boolean,
 *   recordReminders: (sessionId: string) => void,
 *   autoEntryText: () => string,
 *   readSettings: () => { preset: string, fallbackModel: ({ provider: string, model: string }|null) } }} services `sessionCall` is the host's production entry for auxiliary calls (`createSessionCall`), through which each summary request goes: it takes the carrier cache's scope around the stream and records the request's attempt, `{ range, quote }` with the quote this seal triggered on, or `{ range }` alone for a pause's summary, whose end and whose call record this seal settles
 * `recordReminders(sessionId)` is called first at each step, before anything the step asks, and tries to append the wallet reminders of the session still held: a refused append is a diagnostic and the step goes on as it would.
 * What a step does is read from the phase of the handoff the log holds (`handoffPhaseOf`) before the source. In a pause (`paused` or `ready`), whatever the switch, nothing is quoted or sealed and the gate is not asked; under the mode the pause takes one summary of the range as it stands while no end record of a summary stands behind its skeleton call. A `judged` handoff, the switch on, takes neither a quote nor a seal; with the switch off, and in every other phase, the source decides. Under the mode the gate asks at the step whose quote triggers, ahead of its summary, and asks nothing while a handoff is under way; a `HANDOFF` it writes with the switch still on once it is back leaves the step to go on with no seal and no summary, and with the switch off by then the quote's seal goes on as it was, the verdict standing. Outside the mode the gate asks once the downstream listeners have let the step in. Once the downstream listeners have decided (`admitted`), an entered step that is still uncancelled, with the switch on and the handoff `judged` in the log as it is then, enters with the entry (`autoEntryText`) after the messages it came with; a step that is rejected or cancelled, whose downstream wrote a new epoch, or whose handoff is in any other phase enters as it was. An `entered` handoff holds the seals back no more: a seal that takes its entry off the surface ends it. This listener does not continue a ready handoff: the host's `agent/turn-stopping` listener does (`createAutoContinuation`).
 * From `INNER_QUOTE.minSteps` counted steps of the seal range on (`innerSource`: the range less a finished answer that ends it), a slice outside a pause is quoted before anything is summarized (`innerQuote`), and a seal replaces the seal range alone. A pause's summary is taken over the whole range, whatever its count of steps, with no quote: the pair the slots' estimates are priced under is `ctpOf`'s, none where it reads none, the attempt ends `summarized` carrying the slots and their verbatim seqs, and nothing is pruned, replaced or read again, so the step goes on over the range; the requests, the retries and the failures are the seal's own. `readSettings` is read once when the pre-step asks for a quote or a pause's summary, before its first await, so the compaction policy the quote is priced under and the backup model the ladder ends on are that one read's for the quote, every attempt and every retry, whatever the settings become meanwhile; the backup model is a route with no effort of its own, so the model's default controls apply. The quote prices the request texts of the seal range's messages and the text of the B its carrier would render now (`carriedOf`), its held files read through `readUnobserved`, which records no observation, under the pair `ctpOf` reads for the session and the C ratio `cRatio` reads, and pays the one read of the active history its summary call makes: the `meter`'s request pressure taken beside the settings and the surface cut, at the cache-read price (`historyReadOf`); a meter that throws or answers no finite non-negative total leaves the step quoted as it was priced without the read, the throw with one `inner_quote_failed` line. A quote with no trigger permits the step unsealed; a triggered one is every attempt's of the seal, handed to the call entry as the attempt's `start`. The summary call's tail names the held files and skills the replaced events touched (`touchedOf` over the effects of the held view), where the quote and the carrier read the whole held view. Its requests follow the ladder (`createRetryLadder`) over the session's `modelSelection` and the backup model, each its own attempt, closed as failed before the next begins, its call record naming the selection it took; a failure the ladder does not ask again, a cancel, and every other failure end the turn. The commit reads the held files again through `readFile`, which records the observation, and builds B from that read against the carriers its own surface retains, so the quote's B is the estimate at its decision point. The session state is read at the commit alone, in the synchronous stretch of its checks and appends, and is no term of the quote: `readState` answers the cut and the reads of the items the host can read (`carryState`), the session's tools being those its request header lists; an item that fails is left out with one `inner_state_failed` line naming it, a state that cannot be read as a whole leaves the block out with one such line, and the seal goes on. The git state is the one item whose read takes an await, so `readGit(session, signal)` reads it beside the attachments and the held files, just ahead of that stretch, and `readState`'s items are joined by it as one more read, which stands for no tool of the session: a host with no `readGit`, and a `readGit` answering null for a directory that is no repository, leave it out without a line, and one that rejects fails the item as a read that throws does, while a cancel ends the turn at the check behind it. The carrier's source is assembled from the values taken (`assembleCarrierSource`). Each slot keeps, as metadata for the monitor alone, `sourceTokens`, the estimate of its original text the committing summary call saw, priced under the very pair the quote read (`quoteOf` answers it, so no retry or read asks again) and answered by `summarizeSlots`; it decides nothing of the quote, the trigger, the commit or the prune. Beside the note of each step it holds the questions its slot's frozen events asked the user through `ask_user_question`, each with the user's own answer and the seq of the event that holds it (`questionsOf`): a supplement the summary call is neither asked to leave out nor shown. The prune's `shadowedTokenCount` stays the meter's own heuristic of the seal range's nodes, the unit of the host's protocol, whatever the quote priced.
 */
export function createInnerSeal({ readMode, eventFacts, readSession, heldView, readFile, readUnobserved, readState, readGit, cRatio, ctpOf, attachments, meter, kit, sessionCall, readSettings, gate, autoHandoffEnabled, recordReminders, autoEntryText }) {
  // The ids of the sessions whose invalid mode has been reported: the mode is locked by then, so one line says it for the session while this seal lives; a seal mounted again reports it again.
  const reportedInvalid = new Set();
  // What the step asks of the session under the mode: a pause's one summary (`'summarize'`) while none stands behind its skeleton call, nothing else in a pause; nothing for a judged handoff with the switch on; otherwise the quote's seal (`'seal'`) from `INNER_QUOTE.minSteps` counted steps of the seal range.
  const askOf = (facts, nodes, source) => {
    const { phase, pauseSeq } = handoffPhaseOf(facts, nodes);
    if (pauseSeq !== null) return summarizedAfter(facts, pauseSeq) ? null : 'summarize';
    if (phase === 'judged' && autoHandoffEnabled()) return null;
    return (source ?? innerSource(facts, nodes)).sealStepN < INNER_QUOTE.minSteps ? null : 'seal';
  };
  // The last thing a step does is to go on with the handoff the log has under way: once the downstream listeners have decided, an entered step that is still uncancelled adds the entry after the messages it enters with when the switch is on and the handoff is judged in the log as it stands now.
  async function admitted(payload, decision) {
    const { agent, signal } = payload;
    if (decision.kind !== 'enter' || signal.aborted || !autoHandoffEnabled()) return decision;
    const index = eventFacts(agent.session.id);
    if (index === null || handoffPhaseOf(index, agent.session.surface.nodes).phase !== 'judged') return decision;
    return { ...decision, messages: [...decision.messages, kit.createUserMessage(autoEntryInput(autoEntryText()))] };
  }
  // The step goes on to the downstream listeners and then admits the entry.
  const onward = async (payload, next) => admitted(payload, await next());
  // A session that is not under the mode seals nothing, so its gate asks once the other listeners have let the step in: a step that is rejected or cancelled asks nothing, and what the others decided is returned as it is.
  async function gatedAfter(payload, next) {
    const decision = await next();
    const { agent, signal, modelSelection, messages } = payload;
    if (decision.kind === 'enter' && !signal.aborted) await gate({ session: agent.session, signal, modelSelection, claimedMessages: messages });
    return admitted(payload, decision);
  }
  return async (payload, next) => {
    const { agent, signal, modelSelection } = payload;
    const { session } = agent;
    recordReminders(session.id);
    const { mode } = readMode(session);
    if (mode === 'invalid' && !reportedInvalid.has(session.id)) {
      reportedInvalid.add(session.id);
      writeDiagnostic(session.id, hostDiagnostic('inner_mode_invalid', 'the inner mode record does not read as a mode, so this session seals nothing'));
    }
    if (mode !== 'on') return gatedAfter(payload, next);
    const index = eventFacts(session.id);
    if (index === null) return next();
    if (askOf(index, session.surface.nodes) === null) return onward(payload, next);

    // One read, ahead of every await of the quote flow: the policy that prices this pre-step's quote and the backup model its retries take are fixed here, and a save that lands later is the next pre-step's.
    const { preset, fallbackModel } = readSettings();
    // The surface, the history read of the summary call and the raw slice are taken in one synchronous stretch, so all cut the log at the same event.
    const nodes = [...session.surface.nodes];
    const history = historyReadOf(meter, session);
    const reading = readSession(session.id);
    const { events } = await reading;
    const facts = eventFactsOf(events);
    const source = innerSource(facts, nodes);
    const ask = askOf(facts, nodes, source);
    if (ask === null) return onward(payload, next);

    const bySeq = new Map(events.map(event => [event.seq, event]));
    // The held view is read before the quote and the call, so B is estimated over the whole view and the tail names the files and skills of it the replaced events touched.
    const held = heldView(session.id, events);
    // A pause's summary is taken over the range as it stands, with no quote; the pair its slots' estimates are priced under is the one `ctpOf` reads, null where it reads none.
    let quote;
    let ctp;
    if (ask === 'seal') {
      ({ quote, ctp } = await quoteOf({ session, agent, signal, range: source.sealRange, stepN: source.sealStepN, held, bySeq, readUnobserved, ctpOf, cRatio, preset, history }));
      // A cancel during the quote ends the turn as the abort; it is no missing quote to step on from.
      if (signal.aborted) throw signal.reason;
      if (quote.trigger === null) return onward(payload, next);
      // The gate asks here, once the quote has triggered and before the summary: a pending reminder waits for the step whose quote seals, with no other trigger. A throw ends the turn with the reminder still pending, and nothing was summarized.
      const verdict = await gate({ session, signal, modelSelection, claimedMessages: payload.messages });
      // A cancel that came with the verdict ends the turn before the summary starts; the committed verdict is not taken back.
      if (signal.aborted) throw signal.reason;
      // The switch is read again once the verdict is back: a `HANDOFF` with it on goes on to its entry with nothing sealed or summarized, and with it off the quote's seal goes on as it was, the verdict standing.
      if (verdict?.decision === 'HANDOFF' && autoHandoffEnabled()) return onward(payload, next);
    } else {
      ctp = ctpOf(session.id);
    }
    // What the step does is known now, and with it the range its slots, originals and tail files are taken over: a seal replaces the seal range, which leaves a finished answer that ends the range on the surface for the next seal, and a summary alone covers the whole range.
    const summarizeOnly = ask === 'summarize';
    const range = summarizeOnly ? source.range : source.sealRange;
    // The labels are built once, here: the carrier's source and a pause's end record both keep the slots as they stand, and no consumer labels them again.
    const slots = labelSlots(skeletonSlots(facts, nodes, range), bySeq);
    // A pruner replacement in the range stands for its original result, whose effects the held view attributes, so the originals count beside the range.
    const originals = range.flatMap(seq => facts.get(seq).originals);
    const replaced = [...range, ...originals];
    // The summary is requested again while its reply fails the notes' format or a content filter cuts it off; a failure before the request that stands left no open attempt to end.
    await requestSummary({
      sessionCall, session, range, quote, ctp, index, events, selection: modelSelection, fallback: fallbackModel, slots, held: touchedOf(held, replaced), signal, kit,
    }, async ({ attempt, summary, settle, failed, signal: callSignal }) => {
      const startSeq = range[0];
      const endSeq = range.at(-1);
      const checkRange = () => {
        if (callSignal.aborted) throw failed('cancelled');
        const surface = session.surface.nodes;
        const at = surface.indexOf(startSeq);
        if (at < 0 || range.some((seq, offset) => surface[at + offset] !== seq)) throw failed('the range\'s surface nodes changed while it was summarized');
      };
      if (summarizeOnly) {
        settle();
        checkRange();
        attempt.end({
          outcome: SUMMARIZED_OUTCOME, reason: '', verbatimSeqs: summary.verbatimSeqs,
          slots: slots.map(({ seqs, labels }, at) => ({ seqs, labels, text: summary.summaries[at], ...(Number.isFinite(summary.sourceTokens?.[at]) ? { sourceTokens: summary.sourceTokens[at] } : {}) })),
        });
        return;
      }
      let slotAttachments;
      let current;
      let git;
      try {
        callSignal.throwIfAborted();
        slotAttachments = await attachmentsOf({ slots, range, events, attachments, signal: callSignal });
        current = await currentOf(held, readFile, agent, callSignal);
        git = await gitAhead(readGit, session, callSignal);
      } catch (error) {
        throw failed(messageOf(error));
      }

      const checkSeal = () => {
        checkRange();
        if (!pairingBalanced(kit, session, startSeq, endSeq)) throw failed('the range would split a tool call from its result (tool pairing is unbalanced)');
      };
      checkSeal();
      // What the appends carry is built before the first of them, so a throw here appends neither the prune nor the carrier.
      let message;
      let shadowedTokenCount;
      const shadowed = new Set(range);
      try {
        // The commit-time surface decides the carriers B and the state block are built against.
        const earlier = retainedSources(session, range, bySeq);
        const source = assembleCarrierSource({
          slots, summaries: summary.summaries, questions: questionsOf({ slots, bySeq }), attachments: slotAttachments,
          sourceTokens: summary.sourceTokens, verbatimSeqs: summary.verbatimSeqs, changes: carriedOf(earlier, current), state: stateAt(session, readState, earlier, git),
        });
        message = kit.createUserMessage({ content: renderCarrier(source, CARRIER_TABLE), source });
        shadowedTokenCount = meter.measure(session).nodes
          .filter(node => shadowed.has(node.seq)).reduce((sum, node) => sum + node.heuristicTokens, 0);
      } catch (error) {
        throw failed(messageOf(error));
      }
      const recordSeq = settle();
      // The call append can run listeners. Check before the prune and finish its paired replacement once it stands.
      checkSeal();
      const prune = session.append('compaction/prune', {
        shadowedRange: { start: startSeq, end: endSeq }, shadowedSeqs: range, shadowedTokenCount,
      });
      session.append('user/message', message, {
        surfaceOp: { op: 'replace', startSeq, endSeq },
        sourceEventSeqs: sourceEventSeqsOf({ callSeq: recordSeq, pruneSeq: prune.seq, replaced }),
      });
      attempt.committed();
    });
    signal.throwIfAborted();
    return onward(payload, next);
  };
}
