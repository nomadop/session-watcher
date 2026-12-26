// dsh/src/inner-seal.js — the inner seal: the `agent/pre-step` listener that summarizes the unsealed source before the step and, for a range worth sealing, replaces it with an inner-seal carrier, a finished answer that ends the range staying on the surface behind the carrier for the next seal; the carrier writes of the held lines and skills it would newly state only those the commit's prune keeps: the lines by the seal's arm (`pruneSetting`), the merged rule over the formal tiers and the summary's own scores or the score-free mechanical rule, and the skills by the summary's own scores, a prune that takes nothing back from the earlier carriers and is no write of the formal Resource Score; a handoff's pause takes one summary of the range ahead of the handoff's start that replaces nothing and stands in an end record. The same listener, outermost, goes on with an auto handoff the log holds: behind the downstream listeners, the handoff's entry.
// It knows no Cordis and imports no DSH package: the services and the DSH values reach it by parameter.
import { nodesBefore, phaseOf, startOf } from '../../lib/auto-handoff/phase.js';
import { epochStartOf, eventFactsOf } from '../../lib/harness/dsh/event-facts.js';
import { createHandoffLog, handoffViewOf } from '../../lib/harness/dsh/handoff-view.js';
import { recallReadOf } from '../../lib/harness/dsh/recall-entries.js';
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
import { carriedOf, runsOf } from '../../lib/carried-evidence.js';
import { pruneChanges, zeroKeptOf } from '../../lib/inner-seal/prune.js';
import { mechanicalStrategy } from '../../lib/inner-seal/mechanical-prune.js';
import { mergedStrategy } from '../../lib/inner-seal/merged-prune.js';
import { pruneArmOf } from '../../lib/inner-seal/prune-arm.js';
import { stockOf, uncachedOf } from '../../lib/measurement/usage.js';
import { touchedOf, withoutPaths } from '../../lib/inner-seal/touched.js';
import { INNER_QUOTE, innerQuote } from '../../lib/inner-seal/quote.js';
import { quoteEstimateOf } from '../../lib/inner-seal/quote-input.js';
import { ATTEMPT_RECORD_NAME } from '../../lib/inner-seal/attempt-record.js';
import { CALL_RECORD_NAME, UNCACHED_SHARE_ALERT } from '../../lib/inner-seal/call-record.js';
import { END_RECORD_NAME, SUMMARIZED_OUTCOME } from '../../lib/inner-seal/end-record.js';
import { createRetryLadder } from '../../lib/inner-seal/ladder.js';
import { summarizeSlots } from './inner-summary.js';
import { hostDiagnostic, writeDiagnostic } from './watcher-table.js';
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

// The live view of the session's surface where it can be read, else null: the service answers null for a session it has no known view of, and a view that is not known holds no answer, which is no empty held set.
const readableViewOf = (surfaceView, sessionId) => {
  const view = surfaceView(sessionId);
  return view !== null && view.known ? view : null;
};

// The held set of a view as the carrier's builders read it: the files with their line keys and the skills with their text.
const heldOf = view => ({ paths: view.heldPaths(), skills: view.heldSkills() });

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

// The carrier sources the surface holds outside `range`, in surface order, which the next request still holds ahead of the carrier being built (the carriers, and the read message a load showed its kept lines in). Evidence inside the range is known by its message id from the slice, the range's nodes being unchanged, and is withdrawn with the range, so it is no baseline. B leaves out of them the sources that are not in the shape of carried evidence (`carriedOf`), as the surface does; the state block reads them all.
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

// The quote of sealing `range` now, with the pair it read, null where it read none (`ctp`), over the request texts of the messages the session derives from the frozen slice and the B text of the changes the held files make against the retained carriers (`quoteEstimateOf`), priced under the pair `ctpOf` reads for the session, with the one read of the history the summary call makes (`historyReadOf`) at the cache-read price: the held files are read through `readUnobserved`, which records no observation, and whatever the estimate, the ratio or the history read throws, a session with no pair included, leaves that input missing, one diagnostic line naming why.
// The estimate's B is the one of the changes the seal's arm leaves (that arm's strategy, the one the commit prunes by, over the same carriers and this read of the held files). Under the mechanical arm `zero` is the files that strategy keeps no candidate line of, which the held list leaves out. Under the merged arm `zero` is empty and `basis` holds what that strategy read, the formal tier of each file and the carrier state table of the open epoch, which the commit's strategy reads again as they are; the formal tiers are null where the session has no live watcher, and a file then has no reread line. Where the estimate failed there is none of them.
// The quote is recall-neutral: the judge reads the open epoch of `events` (`recallReadOf`, the Attribution Record the recall feed's gate asks for read by `attributionOf`), the request texts leave out what it omits (a recall call's result, a pure request's own message), and the steps `sealSteps` maps whose counting message it judges `pure` are `pureN`, which the estimate and the formula take out of the steps (`innerQuote`); the snapshot keeps the actual steps. A read that fails leaves the estimate missing and `pureN` zero.
async function quoteOf({ session, agent, signal, range, stepN, sealSteps, events, attributionOf, held, bySeq, readUnobserved, ctpOf, cRatio, preset, history, arm, selectLinesFor, formalTiersOf }) {
  let estimate = null;
  let ctp = null;
  let pureN = 0;
  let zero = [];
  let basis = null;
  try {
    const read = ctpOf(session.id);
    if (read === null) throw new Error(`session ${session.id} has no model policy to price its range under`);
    ctp = read;
    const current = await currentOf(held, readUnobserved, agent, signal);
    const earlier = retainedSources(session, range, bySeq);
    const recall = recallReadOf(events, { sessionId: session.id, recordOf: attributionOf(session.id) });
    const texts = range.flatMap((seq) => {
      const event = bySeq.get(seq);
      if (recall.omits(event)) return [];
      const message = session.deriveEventMessage(event);
      return message === null ? [] : [requestTextOf(message)];
    });
    const pure = [...sealSteps.values()].filter(seq => recall.verdictOf(seq) === 'pure').length;
    let prune;
    let zeroed = [];
    let based = null;
    if (arm === 'mechanical') {
      const strategy = mechanicalStrategy({ earlier, selectLines: selectLinesFor(session.id) });
      prune = (changes) => {
        const { changes: left, pruned } = pruneChanges({ changes, current, strategy });
        zeroed = zeroKeptOf(changes, pruned);
        return left;
      };
    } else {
      based = { table: recall.table(), formalTierOf: formalTiersOf(session.id) };
      const strategy = mergedStrategy({ stage: 'quote', selectLines: selectLinesFor(session.id), ...based });
      prune = changes => pruneChanges({ changes, current, strategy }).changes;
    }
    estimate = quoteEstimateOf({ n: stepN - pure, texts, earlier, current, ctp, prune });
    pureN = pure;
    zero = zeroed;
    basis = based;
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
  return { quote: innerQuote({ n: stepN, pureN, estimate, cRatio: ratio, preset, summaryReadCost: history.tokens }), ctp, zero, basis };
}

// Each request owns its scope until either its summary is committed or its attempt is closed. The step's original signal is the authority for dispatching another request.
// A request appends, in this order, the attempt record (at dispatch), the call record (at most once, `settle`) and, for a seal, the prune and the carrier. A throw inside the callback ends the attempt as failed or cancelled, and a committed seal has no end record. A refused attempt record stops nothing after it and leaves the attempt with no end, a refused end is a diagnostic, and nothing appended is taken back or repaired, so the log's readers meet a subset of these records, in that order.
async function requestSummary({ sessionCall, session, handoff, range, quote, pruneRule, ctp, index, events, selection, fallback, slots, held, signal, kit }, commit) {
  const ladder = createRetryLadder({ selection, fallback });
  for (;;) {
    let retry;
    try {
      return await summarizeSlots({ sessionCall, session, handoff, index, events, selection: ladder.current(), slots, range, held, signal, kit, ctp, quote, pruneRule }, async (summary, callSignal) => {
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
 *   handoffView: (session: object) => (object|null),
 *   readSession: (sessionId: string) => Promise<{ events: object[] }>,
 *   surfaceView: (sessionId: string) => (object|null),
 *   readFile: (agent: object, key: string, ranges: { offset: number, limit: number }[], signal: AbortSignal) => Promise<{ read: object, displayPath: string }>,
 *   readUnobserved: (agent: object, key: string, ranges: { offset: number, limit: number }[], signal: AbortSignal) => Promise<{ read: object, displayPath: string }>,
 *   selectLinesFor: (sessionId: string) => ((request: { resourceKey: string, text: string, lines: number[], tier?: string, threshold?: number }) => (number[]|null)),
 *   readState: (session: object) => { asOfSeq: number, items: Record<string, () => unknown> },
 *   readGit?: (session: object, signal: AbortSignal) => Promise<(string|null)>,
 *   cRatio: (sessionId: string) => (number|null),
 *   ctpOf: (sessionId: string) => ({ ascii: number, cjk: number }|null),
 *   formalTiersOf: (sessionId: string) => (((resourceKey: string) => string)|null),
 *   attributionOf?: (sessionId: string) => ((toolUseId: string) => (object|null)),
 *   attachments: object, meter: object, kit: object,
 *   sessionCall: Function,
 *   gate: (request: { session: object, signal: AbortSignal, modelSelection: object, claimedMessages: object[], eligible: boolean }) => Promise<({ decision: string }|null)>,
 *   autoHandoffEnabled: () => boolean,
 *   recordReminders: (sessionId: string) => void,
 *   autoEntryText: () => string,
 *   pruneSetting?: ('split'|'merged'|'mechanical'),
 *   readSettings: () => { preset: string, fallbackModel: ({ provider: string, model: string }|null) } }} services `sessionCall` is the host's production entry for auxiliary calls (`createSessionCall`), through which each summary request goes: it takes the carrier cache's scope around the stream, sends the request again after a transient failure of the provider, and records each request's attempt, the last one's handed to this seal, `{ range, quote, pruneRule }` with the quote this seal triggered on and the arm's name, or `{ range }` alone for a pause's summary, whose end and whose call record this seal settles
 * `recordReminders(sessionId)` is called first at each step, before anything the step asks, and tries to append the wallet reminders of the session still held: a refused append is a diagnostic and the step goes on as it would.
 * What a step does is read from the phase of the handoff the log holds (`phaseOf`) before the source: the live handoff view (`handoffView`) answers the early exit, and the frozen events and nodes of the step, translated by the same adapter (`createHandoffLog`, `handoffViewOf`), answer the decision the step then acts on and the pause's range, so a handoff that moved while the log was read leaves the decision and its range of one slice. In a pause (`paused` or `ready`), whatever the switch, nothing is quoted or sealed and the gate is not asked; under the mode the pause takes one summary of the range ahead of the handoff's start (`startOf`) as it stands while no end record of a summary stands behind its skeleton call, and none where that range is empty. A `judged` handoff, the switch on, takes neither a quote nor a seal; with the switch off, and in every other phase, the source decides. Under the mode the gate asks at the step whose quote triggers, ahead of its summary, and asks nothing while a handoff is under way; a `HANDOFF` it writes with the switch still on once it is back leaves the step to go on with no seal and no summary, and with the switch off by then the quote's seal goes on as it was, the verdict standing. Outside the mode the gate is called at every step and asks once the downstream listeners have let the step in: `eligible` is that fact, the step entered and uncancelled, and the gate asks nothing of a step without it. Once the downstream listeners have decided (`admitted`), an entered step that is still uncancelled, with the switch on and the handoff `judged` in the log as it is then, enters with the entry (`autoEntryText`) after the messages it came with; a step that is rejected or cancelled, whose downstream wrote a new epoch, or whose handoff is in any other phase enters as it was. An `entered` handoff holds the seals back no more: a seal that takes its entry off the surface ends it. This listener does not continue a ready handoff: the host's `agent/turn-stopping` listener does (`createAutoContinuation`).
 * From `INNER_QUOTE.minSteps` counted steps of the seal range on (`innerSource`: the range less a finished answer that ends it), a slice outside a pause is quoted before anything is summarized (`innerQuote`), and a seal replaces the seal range alone. A pause's summary is taken over the unsealed source ahead of the handoff's start, whatever its count of steps, with no quote, the handoff's own process (its entry, its skill load, its skeleton call and what follows) left out of the range and of the request alike (the summary's call is composed over the same start, `compose`, and `streamSessionCall` cuts there): the pair the slots' estimates are priced under is `ctpOf`'s, none where it reads none, the attempt ends `summarized` carrying the slots and their verbatim seqs, and nothing is pruned, replaced or read again, so the step goes on over the source; the requests, the retries and the failures are the seal's own. `readSettings` is read once when the pre-step asks for a quote or a pause's summary, before its first await, so the compaction policy the quote is priced under and the backup model the ladder ends on are that one read's for the quote, every attempt and every retry, whatever the settings become meanwhile; the backup model is a route with no effort of its own, so the model's default controls apply. The quote prices the request texts of the seal range's messages, less what the recall judge reads back over the log's open epoch (`recallReadOf`: a recall call's result and a pure request's own message; a call that reads an item of the state block is a recall only where its answer shows the value the block of the epoch shows, one that writes an item never is, neither asking a record, and a call of any other tool but an event read, a skill load or a call a Read Block took is a recall by its Attribution Record, which `attributionOf` reads, and where it is not given or reads none no such call is a recall), and the text of the B its carrier would render now (`carriedOf`), still over all the held files, which it reads through `readUnobserved`, which records no observation, under the pair `ctpOf` reads for the session and the C ratio `cRatio` reads. That B is the text of the changes the arm's strategy leaves of them (`pruneChanges` with `mergedStrategy` at the quote stage or with `mechanicalStrategy`, over the quote's own read and the selector `selectLinesFor` hands for the session), the skills still in it; the merged strategy reads the formal tier of each file (`formalTiersOf`, null where the session has no live watcher) and the carrier state table of the open epoch (`recallReadOf`) once, which the commit's strategy takes as they are. The steps its estimate of C, its tolerance, its results and its `minSteps` gate take are the net steps, the actual steps less `pureN`, the steps whose counting message the judge reads as a pure recall; a request still unknown is an ordinary step, and the snapshot's `n` stays the actual steps beside `pureN`, as the early exit `askOf` takes them. A recall read that fails leaves the estimate missing with `pureN` zero, one `inner_quote_failed` line. The quote also pays the one read of the active history its summary call makes: the `meter`'s request pressure taken beside the settings and the surface cut, at the cache-read price (`historyReadOf`); a meter that throws or answers no finite non-negative total leaves the step quoted as it was priced without the read, the throw with one `inner_quote_failed` line. A quote with no trigger permits the step unsealed; a triggered one is every attempt's of the seal, handed to the call entry as the attempt's `start`. `surfaceView(sessionId)` answers the session's live Surface Projection view or null where there is none to read (the table's, which answers null for a session that is not live, one with a frame waiting for its grammar and one whose view is unknown); a view that is not known counts as none. The step reads it once ahead of the quote and of a pause's summary request: where there is none, the step asks for neither, writes `inner_surface_unavailable` once for each continuous period of the session in which the check finds none (a check that reads a view ends the period) and goes on as it would. The summary call's tail names the held files and skills the replaced events touched (`touchedOf` over the resources `resourcesOf` of the view names for the replaced seqs), where the quote reads the whole held view; under the mechanical arm it also leaves out a file that has candidate lines of which the strategy keeps none at the quote (`zeroKeptOf`, `withoutPaths`), the list taken once and every request of the seal given it, while a pause's summary lists every file touched. Its requests follow the ladder (`createRetryLadder`) over the session's `modelSelection` and the backup model, each its own attempt, closed as failed before the next begins, its call record naming the selection it took; a failure the ladder does not ask again, a cancel, and every other failure end the turn. The commit takes the view again and reads the files it holds through `readFile`, which records the observation, and builds B from that read against the carriers its own surface retains, so the quote's B is the estimate at its decision point; a commit that finds no view to read writes no prune and no carrier and fails its attempt as any other failure of the commit does, which ends the turn. The session state is read at the commit alone, in the synchronous stretch of its checks and appends, and is no term of the quote: `readState` answers the cut and the reads of the items the host can read (`carryState`), the session's tools being those its request header lists; an item that fails is left out with one `inner_state_failed` line naming it, a state that cannot be read as a whole leaves the block out with one such line, and the seal goes on. The git state is the one item whose read takes an await, so `readGit(session, signal)` reads it beside the attachments and the held files, just ahead of that stretch, and `readState`'s items are joined by it as one more read, which stands for no tool of the session: a host with no `readGit`, and a `readGit` answering null for a directory that is no repository, leave it out without a line, and one that rejects fails the item as a read that throws does, while a cancel ends the turn at the check behind it. The commit prunes what the carrier would newly write by the strategy of the seal's arm (`pruneChanges`): the merged rule (`mergedStrategy` at the commit stage), which reads the committing summary's score of a file (`summary.call.scores`) beside the formal tier and the table the quote read, or the score-free mechanical rule (`mechanicalStrategy`) over the carriers the commit's own surface retains, which records every pruned line at tier `S`. The scores of the committing summary call are never written to the formal Resource Score, and prune the skills in both arms; `selectLinesFor(sessionId)`, taken for the session at the quote and at each commit, selects among a file's candidate lines, the lines of its `write` its `omit` does not leave out, over the whole text of the read, by a tier or by a threshold, as the handoff's tiers select (`pruneChanges`). The lines not selected stay out of the carrier's `write`, and with the skills scored `N` they stand in the pruned record the carrier's event holds beside its source (the extras of `createUserMessage`, none where nothing was pruned), which no rendering of the carrier reads. A file the selector answers null for under either strategy carries every candidate; nothing is taken back of what the earlier carriers hold; the files are read before they are selected, so a file whose every candidate is pruned stays observed; and a throw of the factory or of the selector fails the commit as any other failure of it does. The carrier's source is assembled from the values taken (`assembleCarrierSource`). Each slot keeps, as metadata for the monitor alone, `sourceTokens`, the estimate of its original text the committing summary call saw, priced under the very pair the quote read (`quoteOf` answers it, so no retry or read asks again) and answered by `summarizeSlots`; it decides nothing of the quote, the trigger, the commit or the prune. Beside the note of each step it holds the questions its slot's frozen events asked the user through `ask_user_question`, each with the user's own answer and the seq of the event that holds it (`questionsOf`): a supplement the summary call is neither asked to leave out nor shown. `pruneSetting` is the value of the variable that selects the arm the host hands over, `undefined` or one of `PRUNE_ARM_SETTINGS` (`lib/inner-seal/prune-arm.js` says how it is set), and the seal reads no environment. Once a step asks for a seal its arm is `pruneArmOf` of the setting, the session id and the seq of the open Context Epoch's start boundary in the frozen events (`epochStartOf`), taken once so the quote, the held list and the commit never straddle two arms; a setting unset or read as unset is the merged arm, and a pause's summary has none. The arm is named as `pruneRule` on the attempt record of every request of the seal. The prune's `shadowedTokenCount` stays the meter's own heuristic of the seal range's nodes, the unit of the host's protocol, whatever the quote priced.
 */
export function createInnerSeal({ readMode, eventFacts, handoffView, readSession, surfaceView, readFile, readUnobserved, selectLinesFor, readState, readGit, cRatio, ctpOf, formalTiersOf, attributionOf = () => () => null, attachments, meter, kit, sessionCall, readSettings, gate, autoHandoffEnabled, recordReminders, autoEntryText, pruneSetting }) {
  // The ids of the sessions whose invalid mode has been reported: the mode is locked by then, so one line says it for the session while this seal lives; a seal mounted again reports it again.
  const reportedInvalid = new Set();
  // The sessions whose surface view is unreadable and reported: one line says it for the continuous period, and a check that reads a view ends the period. A recovery that no check observes ends none, so the next unreadable check of that session stays silent.
  const reportedUnreadable = new WeakSet();
  // The range a pause's summary covers: the unsealed source ahead of the handoff's start (`startOf`), none of the handoff's own process in it. It is empty when the handoff began at the source's first node.
  const pausedRangeOf = (facts, handoff, source) => {
    const before = new Set(nodesBefore(handoff.nodes, startOf(handoff)));
    return (source ?? innerSource(facts, handoff.nodes)).range.filter(seq => before.has(seq));
  };
  // What the step asks of the session under the mode: a pause's one summary (`'summarize'`) while none stands behind its skeleton call and the range ahead of the handoff's start holds a node, nothing else in a pause; nothing for a judged handoff with the switch on; otherwise the quote's seal (`'seal'`) from `INNER_QUOTE.minSteps` counted steps of the seal range.
  const askOf = (facts, handoff, source) => {
    const { phase, pauseSeq } = phaseOf(handoff);
    if (pauseSeq !== null) return summarizedAfter(facts, pauseSeq) || pausedRangeOf(facts, handoff, source).length === 0 ? null : 'summarize';
    if (phase === 'judged' && autoHandoffEnabled()) return null;
    return (source ?? innerSource(facts, handoff.nodes)).sealStepN < INNER_QUOTE.minSteps ? null : 'seal';
  };
  // The last thing a step does is to go on with the handoff the log has under way: once the downstream listeners have decided, an entered step that is still uncancelled adds the entry after the messages it enters with when the switch is on and the handoff is judged in the log as it stands now.
  async function admitted(payload, decision) {
    const { agent, signal } = payload;
    if (decision.kind !== 'enter' || signal.aborted || !autoHandoffEnabled()) return decision;
    const handoff = handoffView(agent.session);
    if (handoff === null || phaseOf(handoff).phase !== 'judged') return decision;
    return { ...decision, messages: [...decision.messages, kit.createUserMessage(autoEntryInput(autoEntryText()))] };
  }
  // The step goes on to the downstream listeners and then admits the entry.
  const onward = async (payload, next) => admitted(payload, await next());
  // A session that is not under the mode seals nothing, so its gate asks once the other listeners have let the step in: the gate is told whether the step entered and is uncancelled (`eligible`) and asks nothing of one that was rejected or cancelled, and what the others decided is returned as it is.
  async function gatedAfter(payload, next) {
    const decision = await next();
    const { agent, signal, modelSelection, messages } = payload;
    await gate({ session: agent.session, signal, modelSelection, claimedMessages: messages, eligible: decision.kind === 'enter' && !signal.aborted });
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
    const handoff = handoffView(session);
    if (index === null || handoff === null) return next();
    if (askOf(index, handoff) === null) return onward(payload, next);

    // One read, ahead of every await of the quote flow: the policy that prices this pre-step's quote and the backup model its retries take are fixed here, and a save that lands later is the next pre-step's.
    const { preset, fallbackModel } = readSettings();
    // The surface, the history read of the summary call and the raw slice are taken in one synchronous stretch, so all cut the log at the same event. The raw slice is also the read a pause's request projects its history from (`events` of the summary call), so its range, its slots and its history come from one set of raw events; the surface and the projection stay live reads.
    const nodes = [...session.surface.nodes];
    const history = historyReadOf(meter, session);
    const reading = readSession(session.id);
    const { events } = await reading;
    const facts = eventFactsOf(events);
    // The frozen events and nodes are read as the live log is: the same translation, none of the live view, so the phase, the start and the range all stand on the one slice.
    const frozen = handoffViewOf({ log: createHandoffLog(events), nodes, isOwnSeq: seq => session.isOwnSeq(seq), sessionId: session.id });
    const source = innerSource(facts, nodes);
    const ask = askOf(facts, frozen, source);
    if (ask === null) return onward(payload, next);
    // The arm is settled once for the seal, so the quote, the held list and the commit never straddle two arms; a pause's summary prunes nothing and has none.
    const arm = ask === 'seal' ? pruneArmOf(pruneSetting, { sessionId: session.id, epochStart: () => epochStartOf(events, facts) }) : undefined;

    // The live view is read before the quote and the call, so the quote's input is the whole of what it holds and the tail names the files and skills of it the replaced events touched; with none, neither the quote nor a pause's summary is asked for, and the step goes on.
    const view = readableViewOf(surfaceView, session.id);
    if (view === null) {
      if (!reportedUnreadable.has(session)) {
        reportedUnreadable.add(session);
        writeDiagnostic(session.id, hostDiagnostic('inner_surface_unavailable', 'the surface view of the session could not be read, so no quote or summary was asked for'));
      }
      return onward(payload, next);
    }
    reportedUnreadable.delete(session);
    const held = heldOf(view);
    const bySeq = new Map(events.map(event => [event.seq, event]));
    // A pause's summary is taken over the range ahead of the handoff's start as it stands, with no quote; the pair its slots' estimates are priced under is the one `ctpOf` reads, null where it reads none.
    let quote;
    let ctp;
    let zero = [];
    let basis = null;
    if (ask === 'seal') {
      ({ quote, ctp, zero, basis } = await quoteOf({
        session, agent, signal, range: source.sealRange, stepN: source.sealStepN, sealSteps: source.sealSteps, events, attributionOf, held, bySeq, readUnobserved, ctpOf, cRatio, preset, history, arm, selectLinesFor, formalTiersOf,
      }));
      // A cancel during the quote ends the turn as the abort; it is no missing quote to step on from.
      if (signal.aborted) throw signal.reason;
      if (quote.trigger === null) return onward(payload, next);
      // The gate asks here, once the quote has triggered and before the summary: a pending reminder waits for the step whose quote seals, with no other trigger. A throw ends the turn with the reminder still pending, and nothing was summarized.
      const verdict = await gate({ session, signal, modelSelection, claimedMessages: payload.messages, eligible: true });
      // A cancel that came with the verdict ends the turn before the summary starts; the committed verdict is not taken back.
      if (signal.aborted) throw signal.reason;
      // The switch is read again once the verdict is back: a `HANDOFF` with it on goes on to its entry with nothing sealed or summarized, and with it off the quote's seal goes on as it was, the verdict standing.
      if (verdict?.decision === 'HANDOFF' && autoHandoffEnabled()) return onward(payload, next);
    } else {
      ctp = ctpOf(session.id);
    }
    // What the step does is known now, and with it the range its slots, originals and tail files are taken over: a seal replaces the seal range, which leaves a finished answer that ends the range on the surface for the next seal, and a summary alone covers the source ahead of the handoff.
    const summarizeOnly = ask === 'summarize';
    const range = summarizeOnly ? pausedRangeOf(facts, frozen, source) : source.sealRange;
    // The labels are built once, here: the carrier's source and a pause's end record both keep the slots as they stand, and no consumer labels them again.
    const slots = labelSlots(skeletonSlots(facts, nodes, range), bySeq);
    // A pruner replacement in the range stands for its original result, whose resources the view attributes at its seq, so the originals count beside the range.
    const originals = range.flatMap(seq => facts.get(seq).originals);
    const replaced = [...range, ...originals];
    // The summary is requested again while its reply fails the notes' format or a content filter cuts it off; a failure before the request that stands left no open attempt to end.
    await requestSummary({
      sessionCall, session, handoff, range, quote, pruneRule: arm, ctp, index, events, selection: modelSelection, fallback: fallbackModel, slots, held: withoutPaths(touchedOf(held, view.resourcesOf(replaced)), zero), signal, kit,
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
        // The commit reads what the surface holds now, which a frame since the quote may have changed.
        const committed = readableViewOf(surfaceView, session.id);
        if (committed === null) throw new Error('the surface view of the session could not be read at the commit');
        current = await currentOf(heldOf(committed), readFile, agent, callSignal);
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
        // The commit-time surface decides the carriers B and the state block are built against. The arm's strategy prunes the file lines the carrier would newly write (the merged one over the formal tiers and the table the quote read) and the summary's scores its skills; the selector is taken for this session at each commit, so a throw of the factory or the selector is a commit failure like any other.
        const earlier = retainedSources(session, range, bySeq);
        const carried = carriedOf(earlier, current);
        const selectLines = selectLinesFor(session.id);
        const strategy = arm === 'mechanical'
          ? mechanicalStrategy({ earlier, selectLines })
          : mergedStrategy({ stage: 'commit', selectLines, scores: summary.call.scores, ...basis });
        const { changes, pruned } = pruneChanges({ changes: carried, current, scores: summary.call.scores, strategy });
        const source = assembleCarrierSource({
          slots, summaries: summary.summaries, questions: questionsOf({ slots, bySeq }), attachments: slotAttachments,
          sourceTokens: summary.sourceTokens, verbatimSeqs: summary.verbatimSeqs, changes, state: stateAt(session, readState, earlier, git),
        });
        message = kit.createUserMessage({ content: renderCarrier(source, CARRIER_TABLE), source, ...(pruned === null ? {} : { pruned }) });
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
