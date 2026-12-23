// lib/harness/dsh/transcript-observation.js — DSH Transcript Observation.
// Reduces one DSH v4 session event to one contiguous batch of canonical Observations in the shapes the
// Claude Code reducer emits, so the shared Dialogue fold and Measurement Projection read a DSH session
// unchanged. Beyond that shape an assistant `text` and `tool-use` carry the host's turn number (`hostTurn`), and a
// harness message that arrives in the model's own turn is a `harness` `text`, a fact the Dialogue side reads and the
// measurement input leaves out (`foldInputOf`). The observations of a handoff's beginning and of a load's replayed
// calls carry a `frame` (`lib/member-rows.js`): `member-rows.js` reads a handoff frame, and the Dialogue fold, the tool
// evidence and the surface projection read a replay frame, while the measurement prices each call as any other. A handoff
// frame's `frameKind` says which beginning it is. The facts of an automatic handoff that are no content ride beside them as observations of
// their own (`lib/handoff-facts.js`): a call's execution apart from its proposal, the executions a result answers, what a
// message is to a handoff as an input, and a record this plugin wrote. Neither `foldInputOf` nor `reduceDshSnapshot`, the
// Dialogue side's reading of the log, keeps them, so a reader of the facts takes them from `reduceDshEvent`. The reducer
// holds no state and reads only the event in hand: call identity, the epoch judgment and the replacement judgment are each read off that one event, so the snapshot's replace frame and a
// live append frame reduce it to the same Observations. A token fact enters the measurement only as a usage
// Observation; `callUsageOf` hands the same validity judgment and mapping to the display of a call's usage, an
// `assistant/message`'s or a streamed call's that none accounts, and yields no Observation.
import { LOAD_MESSAGE_KIND, loadCallsOf, loadRouteOf } from './load-message.js';
import { AUTO_HANDOFF_KIND } from './auto-entry.js';
import { assistantInputSourceOf, userInputSourceOf } from './input-source.js';
import { swRecordOf } from './sw-record.js';
import { INNER_SEAL_KIND } from '../../inner-seal/carrier.js';
import { INPUT_SOURCE, SW_RECORD, TOOL_ANSWER, TOOL_EXECUTION, isFactObservation } from '../../handoff-facts.js';
import { ENTRY_FRAME_KIND, HANDOFF_FRAME, REPLAY_FRAME, handoffFrameKindOf } from '../../member-rows.js';

const SCOPE = 'dsh-transcript-observation';
const MESSAGE_NAMESPACE = 'dsh:message:';

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const isIndex = value => Number.isSafeInteger(value) && value >= 0;
const isId = value => typeof value === 'string' && value !== '';
const isSurfaceOp = value => value === 'append' || (isObject(value) && value.op === 'replace');

const nothing = () => ({ observations: [], diagnostics: [] });

function violation(event, field) {
  const at = isIndex(event.seq) ? ` at seq ${event.seq}` : '';
  return {
    observations: [],
    diagnostics: [{ scope: SCOPE, code: 'shape-violation', message: `${event.type}${at}: malformed ${field}` }],
  };
}

// A row lists each field it reads beside whether that field holds its DSH shape, and the first that does
// not names the violation. The list is judged whole before any Observation is built, so a malformed event
// yields no partial batch (test/dsh.transcript-observation.test.js `a known type with a broken shape`).
function faultOf(checks) {
  return checks.find(([, holds]) => !holds)?.[0] ?? null;
}

function envelopeChecks(event) {
  return [['seq', isIndex(event.seq)], ['time', Number.isFinite(event.time)]];
}

// The event envelope carries no id of its own, and `seq` is the address the event-read tool dereferences,
// so it is both the position and the entry identity of every Observation one event yields.
function baseOf(event) {
  return { sourceOrdinal: event.seq, sourceEntryId: String(event.seq), timestamp: event.time };
}

// DSH's block vocabulary is merge-extensible: only the block types a row reads carry a checked shape, and
// any other type — reasoning, an image, one a later DSH adds — passes unread.
const textShaped = block => block.type !== 'text' || typeof block.text === 'string';
const toolCallShaped = block => block.type !== 'tool-call'
  || (isId(block.id) && typeof block.name === 'string' && typeof block.arguments === 'string');

function isContent(content, ...shapes) {
  return Array.isArray(content) && content.every(block => isObject(block) && shapes.every(shaped => shaped(block)));
}

// A message's text is its text blocks end to end; a reasoning block is model output no human addressed, and
// its tokens are in usage (test/dsh.transcript-observation.test.js `reasoning blocks contribute nothing`).
function textOf(content) {
  return content.filter(block => block.type === 'text').map(block => block.text).join('');
}

// DSH keeps a provider call id unique within one step only — a `tool/result` answers its own step's pending
// call — so the event's turn and step qualify the id into the name of one logical call
// (test/dsh.transcript-observation.test.js `the same provider call id in two steps`).
export function callIdOf(turn, step, id) {
  return `${turn}:${step}:${id}`;
}

// The input the tool received: DSH's agent loop hands a tool `{}` for empty arguments, the value of valid
// JSON, and the raw text otherwise (`parseArguments` in `dsh-agent-loop/tool-calls`).
export function parseArguments(raw) {
  try {
    return raw ? JSON.parse(raw) : {};
  } catch {
    return raw;
  }
}

// DSH's accounting for one settled model call, where a cache bucket the provider did not report is absent.
function isUsage(usage) {
  return isObject(usage)
    && Number.isFinite(usage.inputTokens)
    && Number.isFinite(usage.outputTokens)
    && (usage.cacheReadTokens === undefined || Number.isFinite(usage.cacheReadTokens))
    && (usage.cacheWriteTokens === undefined || Number.isFinite(usage.cacheWriteTokens));
}

function usageOf(usage) {
  return {
    input: usage.inputTokens,
    output: usage.outputTokens,
    cacheRead: usage.cacheReadTokens ?? 0,
    cacheWrite: usage.cacheWriteTokens ?? 0,
  };
}

/**
 * The identity of the call a `tool/call` event dispatches, qualified as the call's own `tool-use` Observation names it; null for any other event and where its turn, step or call id is malformed.
 *
 * @param {object|undefined} event
 * @returns {string|null}
 */
export function dispatchedCallIdOf(event) {
  const data = event?.type === 'tool/call' ? event.data : undefined;
  return isIndex(data?.turn) && isIndex(data?.step) && isId(data?.callId) ? callIdOf(data.turn, data.step, data.callId) : null;
}

/**
 * The display of the usage of a call, an `assistant/message`'s or that of a settled streamed call no `assistant/message` accounts, such as the inner seal's summary call: the validity judgment and the mapping a usage Observation takes, answered as `{ input, output, cacheRead, cacheWrite }`, or `null` when there is no usage or it is not valid.
 * It yields no Observation and no diagnostic, and what it answers never enters the measurement.
 *
 * @param {unknown} usage - a `TokenUsage` as a stream's usage chunk or an assistant message carries it, `undefined` where a stream reported none
 * @returns {{ input: number, output: number, cacheRead: number, cacheWrite: number }|null}
 */
export function callUsageOf(usage) {
  return isUsage(usage) ? usageOf(usage) : null;
}

// The one reduction of a `user/message`'s text, for the role that wrote it: its envelope, id and content are checked
// whole, and the text blocks join to one `text` Observation, none when they are empty. `boundary` leads the batch with
// a `turn-boundary`, which only a human message opens.
function reduceUserText(event, role, { boundary }) {
  const { data } = event;
  const fault = faultOf([
    ...envelopeChecks(event),
    ['data.id', isId(data.id)],
    ['data.content', isContent(data.content, textShaped)],
  ]);
  if (fault !== null) return violation(event, fault);
  const base = baseOf(event);
  const observations = boundary ? [{ type: 'turn-boundary', ...base, provenance: role }] : [];
  const text = textOf(data.content);
  if (text !== '') {
    observations.push({
      type: 'text', role, text, messageId: MESSAGE_NAMESPACE + data.id, ...base, provenance: role,
    });
  }
  return { observations, diagnostics: [] };
}

function reduceCheckpoint(event) {
  if (!isSurfaceOp(event.surfaceOp)) return violation(event, 'surfaceOp');
  if (event.surfaceOp === 'append') return nothing();
  const fault = faultOf(envelopeChecks(event));
  if (fault !== null) return violation(event, fault);
  return { observations: [{ type: 'epoch-boundary', ...baseOf(event), provenance: 'harness' }], diagnostics: [] };
}

const isRoute = route => isObject(route) && typeof route.provider === 'string' && typeof route.model === 'string';

// The calls `/sw-load` ran, read back as the calls of a model would be: the call id names its logical call as it
// stands, being unique to its load, and the route stands for the model. A load belongs to no step and opens no
// turn, and its tokens are in the next step's usage. Each call is a replay frame, the payload's and the retained
// reads' alike: the message stores what an earlier session held and happened in none.
function reduceLoadMessage(event) {
  const { data } = event;
  const calls = loadCallsOf(data);
  const fault = faultOf([
    ...envelopeChecks(event),
    ['data.id', isId(data.id)],
    ['data.source.route', isRoute(loadRouteOf(data))],
    ['data.source.calls', calls !== null],
  ]);
  if (fault !== null) return violation(event, fault);
  const base = baseOf(event);
  const messageId = MESSAGE_NAMESPACE + data.id;
  const { model } = loadRouteOf(data);
  const observations = calls.flatMap(({ id, name, arguments: args, text }) => [
    {
      type: 'tool-use', messageId, model, cwd: null, toolUseId: id, name, input: parseArguments(args),
      ...base, provenance: 'harness', frame: REPLAY_FRAME,
    },
    {
      type: 'tool-result', toolUseId: id, content: text, isError: false, resultMeta: { meta: null, error: null },
      ...base, provenance: 'harness',
    },
  ]);
  return { observations, diagnostics: [] };
}

// An inner seal's carrier: its text is the seal's own, not the model's calls or usage, so it yields no Observation and
// answers the events it cites as `sealed`, which the measurement source fold reads (`lib/measurement/source-fold.js`).
function reduceInnerSeal(event) {
  const seqs = event.sourceEventSeqs;
  if (!Array.isArray(seqs) || !seqs.every(isIndex)) return violation(event, 'sourceEventSeqs');
  return { observations: [], diagnostics: [], sealed: seqs };
}

// A harness producer's message written into the model's own turn opens no turn, so its text is a `harness` text and
// no `turn-boundary`. Only the frame that appends it observes the text: a replacement frame writes new content to a
// node that already arrived (test/dsh.transcript-observation.test.js `a replacement frame of any other user/message kind`).
// The auto handoff's entry is the one such message that begins a handoff, so its text is a handoff frame of the kind `entry`.
function reduceHarnessMessage(event) {
  if (event.surfaceOp !== 'append') return nothing();
  const reduced = reduceUserText(event, 'harness', { boundary: false });
  if (event.data?.source?.kind !== AUTO_HANDOFF_KIND) return reduced;
  return { ...reduced, observations: reduced.observations.map(observation => ({ ...observation, frame: HANDOFF_FRAME, frameKind: ENTRY_FRAME_KIND })) };
}

// What the message is to a handoff as an input, as the observation after the content ones: the source and the structure of a message decide it, so it holds of a message that yields no content and of a replacement frame too, a node the surface holds all the same. A message the reducer refuses, and one whose envelope is malformed, states none.
function withInputSource(event, reduced) {
  if (reduced.diagnostics.length > 0 || faultOf(envelopeChecks(event)) !== null) return reduced;
  const observation = { type: INPUT_SOURCE, source: userInputSourceOf(event.data), ...baseOf(event), provenance: 'harness' };
  return { ...reduced, observations: [...reduced.observations, observation] };
}

// `turn-boundary` both opens a Measurement turn and makes a human text a Dialogue line, so a kind is
// visible exactly where it opens a turn. A kind that is none of the special branches is read as a harness
// producer's, and producers declare their kinds as an open set.
function reduceUserContent(event) {
  const kind = event.data?.source?.kind;
  if (kind === 'user') return reduceUserText(event, 'human', { boundary: true });
  if (kind === 'compact-checkpoint') return reduceCheckpoint(event);
  if (kind === LOAD_MESSAGE_KIND) return reduceLoadMessage(event);
  if (kind === INNER_SEAL_KIND) return reduceInnerSeal(event);
  return typeof kind === 'string' ? reduceHarnessMessage(event) : violation(event, 'data.source.kind');
}

function reduceUserMessage(event) {
  return withInputSource(event, reduceUserContent(event));
}

function reduceAssistantMessage(event) {
  const { data } = event;
  const message = data?.message;
  const fault = faultOf([
    ...envelopeChecks(event),
    ['data.turn', isIndex(data?.turn)],
    ['data.step', isIndex(data?.step)],
    ['data.message.id', isId(message?.id)],
    ['data.message.source.model', typeof message?.source?.model === 'string'],
    ['data.message.content', isContent(message?.content, textShaped, toolCallShaped)],
    ['data.usage', data?.usage === undefined || isUsage(data.usage)],
  ]);
  if (fault !== null) return violation(event, fault);
  const base = baseOf(event);
  const messageId = MESSAGE_NAMESPACE + message.id;
  const model = message.source.model;
  const observations = [];
  const text = textOf(message.content);
  if (text !== '') {
    observations.push({
      type: 'text', role: 'assistant', text, messageId, hostTurn: data.turn, ...base, provenance: 'assistant',
    });
  }
  for (const block of message.content) {
    if (block.type !== 'tool-call') continue;
    const frameKind = handoffFrameKindOf(block.name);
    observations.push({
      type: 'tool-use',
      messageId,
      model,
      cwd: null,
      toolUseId: callIdOf(data.turn, data.step, block.id),
      name: block.name,
      input: parseArguments(block.arguments),
      hostTurn: data.turn,
      ...base,
      provenance: 'assistant',
      ...(frameKind === null ? {} : { frame: HANDOFF_FRAME, frameKind }),
    });
  }
  if (data.usage !== undefined) {
    observations.push({
      type: 'usage', messageId, model, usage: usageOf(data.usage), ...base, provenance: 'assistant',
    });
  }
  const source = assistantInputSourceOf(message.content);
  if (source !== null) observations.push({ type: INPUT_SOURCE, source, ...base, provenance: 'harness' });
  return { observations, diagnostics: [] };
}

// A logged `tool/call` is the row the host writes when it starts a call the model proposed in an `assistant/message`, before it prepares the call, so a call it then skips has its row too. The row states the name it logged and the identity its proposal and its answer carry; it is a row of its own, apart from the proposal's.
function reduceToolCall(event) {
  const { data } = event;
  const fault = faultOf([
    ...envelopeChecks(event),
    ['data.turn', isIndex(data?.turn)],
    ['data.step', isIndex(data?.step)],
    ['data.callId', isId(data?.callId)],
    ['data.name', typeof data?.name === 'string'],
  ]);
  if (fault !== null) return violation(event, fault);
  return {
    observations: [{
      type: TOOL_EXECUTION,
      toolUseId: callIdOf(data.turn, data.step, data.callId),
      name: data.name,
      ...baseOf(event),
      provenance: 'harness',
    }],
    diagnostics: [],
  };
}

function reduceToolResult(event) {
  if (!isSurfaceOp(event.surfaceOp)) return violation(event, 'surfaceOp');
  // A replacement rewrites an earlier result's content rather than answering its call again, and Dialogue
  // pairs a call with its last result, so admitting one would show the pruned text at the replacement's seq
  // (test/dsh.transcript-observation.test.js `a replacement tool result yields nothing`).
  if (event.surfaceOp !== 'append') return nothing();
  const { data } = event;
  const message = data?.message;
  const fault = faultOf([
    ...envelopeChecks(event),
    ['data.turn', isIndex(data?.turn)],
    ['data.step', isIndex(data?.step)],
    ['data.message.toolCallId', isId(message?.toolCallId)],
    ['data.message.isError', message?.isError === undefined || typeof message.isError === 'boolean'],
    ['data.message.content', isContent(message?.content, textShaped)],
  ]);
  if (fault !== null) return violation(event, fault);
  const toolUseId = callIdOf(data.turn, data.step, message.toolCallId);
  const observations = [{
    type: 'tool-result',
    toolUseId,
    content: textOf(message.content),
    isError: message.isError,
    // The tool's private metadata and failure identity ride uninterpreted, as Claude Code's
    // `toolUseResult` does.
    resultMeta: { meta: data.meta ?? null, error: data.error ?? null },
    ...baseOf(event),
    provenance: 'harness',
  }];
  // The rows the result answers are the `tool/call` events it cites; a result that cites none, such as the host's answer to a call it never started or a hand-made one, answers none.
  const seqs = event.sourceEventSeqs;
  if (Array.isArray(seqs) && seqs.length > 0 && seqs.every(isIndex)) {
    observations.push({
      type: TOOL_ANSWER, toolUseId, callSeqs: [...seqs], succeeded: message.isError !== true, ...baseOf(event), provenance: 'harness',
    });
  }
  return { observations, diagnostics: [] };
}

// A plugin record this plugin wrote, read as the neutral record the handoff policy reads (`sw-record.js`); a record that is none, and one with a malformed envelope, yield nothing.
function reduceRecord(event) {
  const record = swRecordOf(event);
  if (record === null || faultOf(envelopeChecks(event)) !== null) return nothing();
  return { observations: [{ type: SW_RECORD, record, ...baseOf(event), provenance: 'harness' }], diagnostics: [] };
}

/**
 * One DSH session event as one contiguous Observation batch. Every Observation carries the event's `seq` as
 * its `sourceOrdinal`, the same seq as a string as its `sourceEntryId`, and the event's `time` as its
 * `timestamp`.
 *
 * - `user/message` of kind `user`: a `turn-boundary`, then a human `text` when its text blocks join to a
 *   non-empty string; a compact-checkpoint replacement: one `epoch-boundary`; the load kind of
 *   `load-message.js`: one `tool-use` and then one `tool-result` per call, in call order; the inner-seal kind of
 *   `lib/inner-seal/carrier.js`: nothing, and `sealed` the event's `sourceEventSeqs`; any other kind appended: a
 *   `harness` `text` when its text blocks join to a non-empty string, and nothing when it is replaced. The load
 *   message's `tool-use`s carry the `frame` `REPLAY_FRAME`, and the text of the auto handoff's entry (`AUTO_HANDOFF_KIND`) `HANDOFF_FRAME` with
 *   the `frameKind` `ENTRY_FRAME_KIND`. Last comes the `input-source` of the message, replacement frames and carriers included, which
 *   `userInputSourceOf` decides from its source and structure.
 * - `assistant/message`: an assistant `text` when its text blocks join to a non-empty string, one `tool-use`
 *   per `tool-call` block, each carrying the message's `hostTurn` (`data.turn`) and, for a call that begins a
 *   handoff (`handoffFrameKindOf`), the `frame` `HANDOFF_FRAME` and its `frameKind`, then a `usage` when it carries usage,
 *   then an `input-source` when it holds the model's call to load the handoff skill.
 * - `tool/call`: one `tool-execution`, the host's logged row for a call it started, apart from the `tool-use` that proposed it.
 * - `tool/result`: one `tool-result` when appended, then a `tool-answer` when it cites the `tool/call` rows it answers; a replacement yields nothing.
 * - A plugin record this plugin wrote that a handoff policy reads (`swRecordOf`): one `sw-record`.
 * - Every other type, known to DSH or not, yields nothing: an attempt's stream is not read even when it
 *   holds a usage chunk, and neither a request header nor a compaction event is epoch evidence
 *   (test/dsh.transcript-observation.test.js `attempts, request headers`).
 *
 * A field a row reads without its DSH shape yields no Observation and one `shape-violation` diagnostic
 * naming the event's type and, when it has one, its seq.
 *
 * @param {object} event - one DSH v4 session event `{ type, seq, time, data, surfaceOp? }`
 * @returns {{ observations: object[], diagnostics: { scope: string, code: string, message: string }[],
 *   sealed?: number[] }}
 */
export function reduceDshEvent(event) {
  switch (event.type) {
    case 'user/message': return reduceUserMessage(event);
    case 'assistant/message': return reduceAssistantMessage(event);
    case 'tool/call': return reduceToolCall(event);
    case 'tool/result': return reduceToolResult(event);
    default: return reduceRecord(event);
  }
}

/** Whether `event` is a main call: a committed `assistant/message` with a seq, whatever its usage holds. */
export const isMainCall = event => event.type === 'assistant/message' && isIndex(event.seq);

/** Whether `event` settles the main calls before it: the end of a step, written whether the step finished or failed, and the start of one, which settles what a step end the log lost leaves open. */
const isSettling = event => event.type === 'step/start' || event.type === 'step/end';

// An arriving message is a Dialogue fact alone: the measurement source fold keeps every batch it is given and a seal
// rewrites the kept ones, so an event that gave the fold no batch before arrivals were observed gives it none now.
const isArrival = observation => observation.type === 'text' && observation.role === 'harness';

// The facts of an automatic handoff (`isFactObservation`) are no content either: an event that is only a record or an execution gave the fold no batch, and a message's input source is no step.
const leavesFold = observation => isArrival(observation) || isFactObservation(observation);

/**
 * The input the measurement source fold takes of one DSH session event: the reducer's answer for the event less its arriving `harness` text and its handoff facts, with its
 * `seq`, whether it is a main call and, on an event that settles the main calls before it, `settles`.
 * @param {object} event - one DSH v4 session event
 * @returns {{ seq: number, observations: object[], diagnostics: object[], sealed?: number[], settles?: true, mainCall: boolean }}
 */
export function foldInputOf(event) {
  const reduced = reduceDshEvent(event);
  return {
    ...reduced, observations: reduced.observations.filter(observation => !leavesFold(observation)),
    seq: event.seq, mainCall: isMainCall(event), ...(isSettling(event) ? { settles: true } : {}),
  };
}

/**
 * A whole snapshot's events reduced one by one: the batch of each event that yields Observations, in event
 * order; those batches flattened; every event's diagnostics, in event order; and `sealed`, the seqs every
 * inner-seal carrier of the log cites, each once in ascending order. A seal is not applied: the Dialogue side
 * reads the log as it was written, and `sealed` is the fact it reads a row's seal by. It is the Dialogue side's reading of the log,
 * so it leaves out the handoff facts (`isFactObservation`): the history layer cuts a member by the first observation later than its
 * creation, and a fact that stood among the rows would move every address behind it.
 *
 * @param {object[]} events - DSH v4 session events in log order
 * @returns {{ batches: object[][], observations: object[], diagnostics: object[], sealed: number[] }}
 */
export function reduceDshSnapshot(events) {
  const batches = [];
  const diagnostics = [];
  const sealed = new Set();
  for (const event of events) {
    const reduced = reduceDshEvent(event);
    const content = reduced.observations.filter(observation => !isFactObservation(observation));
    if (content.length > 0) batches.push(content);
    diagnostics.push(...reduced.diagnostics);
    for (const seq of reduced.sealed ?? []) sealed.add(seq);
  }
  return { batches, observations: batches.flat(), diagnostics, sealed: [...sealed].sort((a, b) => a - b) };
}
