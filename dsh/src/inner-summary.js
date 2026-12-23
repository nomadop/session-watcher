// dsh/src/inner-summary.js — the DSH adapter of the inner seal's auxiliary call: it reads each slot's derived messages into slot facts, sends them with the tail `lib/inner-seal/summary.js` writes through the session call (`session-call.js`), and tells a content filter's stop apart.
// It knows no Cordis and imports no DSH package: the call entry and the JSON recovery reach it by parameter.
import { compose } from '../../lib/auto-handoff/compose.js';
import { requestTextOf, slotFactsOf } from '../../lib/harness/dsh/message-blocks.js';
import { FILTER_FAILURE, FORMAT_FAILURE } from '../../lib/inner-seal/ladder.js';
import { heldKeysOf, mergeNotes, parseReply, planSummary } from '../../lib/inner-seal/summary.js';
import { resolveScoreKeys } from '../../lib/resource-list.js';
import { charsToTokens } from '../../lib/token-estimate.js';
import { callRecordOfAnswer } from './session-call.js';

/** The request purpose the call declares. */
export const SUMMARY_PURPOSE = 'inner-compaction';
/** What the provider's stop text holds when its content filter ended the stream. DSH carries no structured refusal code, so the wording is the only mark. */
const FILTER_TEXT = 'content_filtered';

const DISPLAYED_OPTIONS = ['provider', 'model', 'reasoningEffort', 'purpose', 'sessionId'];
const DISPLAYED_INPUT = ['throughSeq', 'headerSeq'];

// The entries of `source` under `keys` that it provides: a key it lacks, or holds as `undefined`, is not made up, because an explicit `undefined` would make the record's append throw.
const provided = (source, keys) => Object.fromEntries(keys.filter(key => source[key] !== undefined).map(key => [key, source[key]]));

/**
 * The display of the request `options` and `input` describe, as the attempt record keeps it: a whitelist read from the very objects `summarizeSlots` sends and records.
 * It shows the route, the C tail beside the count of the history before it, the cut and the header seq, the count of the tools and the names each tool-history update adds; the history's messages and the tools' definitions are not in it, the header at `headerSeq` holding the definitions.
 * It copies no key outside its list and makes up none the request lacks. It is a shape, not a redaction.
 *
 * @param {{ provider: string, model: string, reasoningEffort?: string, purpose?: string, sessionId?: string, messages: object[],
 *   tools?: object[], toolHistory?: { updates: { messageId: string, additions: { name: string }[] }[] } }} options
 * @param {{ throughSeq?: number, headerSeq?: (number|null) }} input
 */
export function requestDisplayOf(options, input) {
  const { messages, tools, toolHistory } = options;
  return {
    options: provided(options, DISPLAYED_OPTIONS),
    messages: { count: messages.length - 1, tail: messages.at(-1) },
    ...provided(input, DISPLAYED_INPUT),
    ...(tools === undefined ? {} : { tools: { count: tools.length } }),
    ...(toolHistory === undefined ? {} : {
      toolHistory: { updates: toolHistory.updates.map(({ messageId, additions }) => ({ messageId, additions: additions.map(tool => tool.name) })) },
    }),
  };
}

// The messages of each slot: the current projection of the slot's events that the range selects.
function slotMessagesOf({ slots, session, events, range }) {
  const bySeq = new Map(events.map(event => [event.seq, event]));
  const selected = new Set(range);
  return slots.map(slot => slot.seqs.filter(seq => selected.has(seq)).map(seq => session.deriveEventMessage(bySeq.get(seq))).filter(message => message != null));
}

/**
 * Streams one summary call over `session`'s active history and the tail message naming the slots that are not a user's own message; a user's slot is answered with its verbatim note, the model's notes filling the others in order, an empty note taking its slot's action cue.
 * The call's input is what `session` holds when the function is called, `handoff` and `index` included: the live handoff view whose start (`compose`) cuts the history, and the live `seq → eventFactOf` Map of its events, whose latest header (`headerSeqIn`) is the request header the call sends.
 * `held` is the files and skills the tail names as carried beside the notes: those the session's surface view holds that the events `range` selects touched (`touchedOf`), as the caller has filtered them.
 * The tail's rows are cued from `events`, the frozen raw slice `slots` and `range` were taken over, as `session` projects each event of a slot that `range` selects.
 * The text of a stream that stopped with no tool call is read for the reply by `parseReply` with `kit.loads` as its recovery: its notes decide the outcome, its scores, each key lengthened against the held keys the tail lists by the working directory it was written by (`resolveScoreKeys`) and no other way changed, are kept in the call record of a success, where the seal's commit reads them to prune.
 * An outcome that is no success is `{ ok: false, reason, call }`, with `failure` set to `FORMAT_FAILURE` exactly when the stream finished with tool-calls, stopped with a tool call, or stopped with text that is no reply (`parseReply`), and to `FILTER_FAILURE` exactly when the stream's finish is an error whose message holds `FILTER_TEXT`; these are the two replies the seal may ask for again, the other failures name no category.
 * `ctp` is the calibrated pair the seal priced the range under, the one its quote read, or the one the host reads for a pause's summary, which has no quote; given, a success also answers `sourceTokens`, one estimate for each slot of the tokens of the messages of that very call's `perSlot`, each priced as the quote prices a message (`requestTextOf`, `charsToTokens`), the sum unrounded and a slot with no message zero; without it the success has none. It is the monitor's, decides nothing of the seal and is read by nothing here.
 * The call goes through `createSessionCall` with purpose `SUMMARY_PURPOSE` and attempt metadata `{ range, quote, pruneRule }`, `pruneRule` the name of the rule the seal prunes by where one applies, which the attempt record keeps. The seal settles the parsed outcome using the attempt's `recording` and the shared settlement signal before the call returns.
 *
 * @param {{ session: object, handoff: object, index: Map<number, { header: boolean }>, events: { seq: number }[],
 *   selection: { provider: string, model: string, reasoningEffort?: string },
 *   slots: { seqs: number[], step?: { turn: number, step: number } }[], range: number[],
 *   held: { paths: Map<string, number[]>, skills: Map<string, string> }, signal: AbortSignal, ctp?: ({ ascii: number, cjk: number }|null), quote?: object, pruneRule?: string,
 *   sessionCall: Function,
 *   kit: { loads: (text: string) => unknown } }} options
 */
export async function summarizeSlots({ sessionCall, session, handoff, index, events, selection, slots, range, held, signal, kit, ctp = null, quote, pruneRule }, settle = summary => summary) {
  const perSlot = slotMessagesOf({ slots, session, events, range });
  const { tailText, verbatim, askedCues, userSlots, askedCount } = planSummary(slots.map((slot, at) => slotFactsOf(slot, perSlot[at])), held, session.header.cwd);
  // The history stops where a handoff in its pause began, read from the live view as the call is made.
  const { cut, purpose } = compose(handoff, { purpose: SUMMARY_PURPOSE, tail: tailText, selection });
  return sessionCall({ session, index, selection, cut, tailText, purpose, signal, events, start: { range, quote, pruneRule } }, (answer, callSignal) => {
    const { blocks, text, thrown, finish } = answer;
    const callOf = scores => callRecordOfAnswer(SUMMARY_PURPOSE, answer, { range, scores });
    const call = callOf();
    const read = () => {
      if (callSignal.aborted) return { ok: false, reason: 'cancelled', call };
      if (thrown !== undefined) return { ok: false, reason: `the summary stream threw: ${thrown.message}`, call };
      // The stream's own finish chunk decides: an assembler reports a stop for a stream that ended without one.
      if (finish === undefined) return { ok: false, reason: 'the summary stream ended without a finish chunk', call };
      if (finish.reason.kind !== 'stop') {
        const detail = finish.reason.failure === undefined ? '' : `: ${finish.reason.failure.message}`;
        const reason = `the summary stream finished with ${finish.reason.kind}${detail}`;
        const filtered = finish.reason.kind === 'error' && String(finish.reason.failure?.message).includes(FILTER_TEXT);
        const failure = filtered ? FILTER_FAILURE : finish.reason.kind === 'tool-calls' ? FORMAT_FAILURE : undefined;
        return { ok: false, ...(failure === undefined ? {} : { failure }), reason, call };
      }
      if (blocks.some(block => block.type === 'tool-call')) return { ok: false, failure: FORMAT_FAILURE, reason: 'the summary stream made a tool call', call };
      const parsed = parseReply(text, askedCount, kit.loads);
      if (parsed === undefined) {
        return { ok: false, failure: FORMAT_FAILURE, reason: `the summary text is not a JSON object with a "notes" object of ${askedCount} strings keyed "1" to "${askedCount}"`, call };
      }
      const sourceTokens = ctp === null ? undefined : perSlot.map(messages => messages.reduce((sum, message) => sum + charsToTokens(requestTextOf(message), ctp), 0));
      return { ok: true, summaries: mergeNotes(verbatim, parsed.notes, askedCues), verbatimSeqs: userSlots.map(at => slots[at].seqs[0]), sourceTokens, call: callOf(parsed.scores === undefined ? undefined : resolveScoreKeys(parsed.scores, heldKeysOf(held), { cwd: session.header.cwd }).scores) };
    };
    return settle({ ...read(), recording: answer.recording }, callSignal);
  });
}
