// dsh/src/session-call.js — the DSH adapter's one auxiliary call over a session: it builds the request over the session's active history, which stops at the cut its caller composed (`lib/auto-handoff/compose.js`), and the tail its caller wrote, streams it through `llm.stream`, and accumulates and assembles what comes back.
// `streamSessionCall` decides nothing of what the reply means, how long to wait or whether to ask again, and records nothing: its caller reads the evidence it answers. `createSessionCall` is the production entry over it, which every call of the host's makes, which sends the request again after a transient failure of the provider and which records the facts of each request (`inner-monitor.js`) whoever the caller is.
// It knows no Cordis and imports no DSH package: the stream and assembly values reach it by parameter.
import { addAbortListener } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import { callUsageOf } from '../../lib/harness/dsh/transcript-observation.js';
import { nodesBefore } from '../../lib/auto-handoff/phase.js';
import { callRecordOf } from '../../lib/inner-seal/call-record.js';
import { headerSeqIn } from '../../lib/inner-seal/source.js';
import { hostDiagnostic, writeDiagnostic } from './watcher-table.js';

// An observer that watches nothing.
const NO_OBSERVER = Object.freeze({ dispatch() {}, chunk() {} });
// A carrier cache record that observes nothing: the body runs as it is and no evidence stands.
const NO_CARRIER = Object.freeze({ scope: () => ({ run: body => body(), evidence: () => null }) });

const CANCEL_KINDS = ['user', 'parent', 'hook', 'disposed'];

/** Shows the loop's structured cancel cause or delegates other values to `fallback`. */
export function cancelCauseText(cause, fallback) {
  if (!CANCEL_KINDS.includes(cause?.kind)) return fallback(cause);
  return cause.kind === 'hook' && typeof cause.reason === 'string' ? `hook: ${cause.reason}` : cause.kind;
}

/**
 * Streams one call over `session`'s active history, the `claimedMessages` and the one user message holding `tailText`, under the route `selection` names and the `purpose` and `signal` given.
 * `claimedMessages` are the user messages a pre-step has taken for its step and not yet put on the surface, in the order it took them: the request carries them after the history and before the tail, and none is admitted by the call.
 * The call's input is what `session` holds when the function is called: its latest request header's tools, its tool history, its cut (the surface up to the node `cut` names, null for the whole surface, over the nodes `session.surface` holds as the call is entered, and `throughSeq` the event before it; the events that surface projects from are the caller's `events`, the very read its own range and slots come from, or else one `readSession` makes), and `index`, the live `seq → eventFactOf` Map of its events whose latest header (`headerSeqIn`) is the request header the call sends. A route without a reasoning effort sends and answers none, whether the key is absent or explicitly undefined.
 * The `observer` is handed `{ options, input, stream }` once the request is built and before `llm.stream` is called, `options` the very object `llm.stream` receives and `stream()` the accumulator's snapshot as it stands, and is told of each chunk after it is accumulated. A request that cannot be built is never dispatched; one that cannot be sent is dispatched and then rejects with the error itself.
 * The call waits for the adapter to end the stream. `dispatchSignal` must still be live when the call hands it to the adapter, even if the stream itself takes a different signal.
 * The `carrier` record (`carrier-evidence.js`) opens a scope around the call that starts the stream and its whole iteration; the evidence its scope holds when the stream ends is `carrierCache`, `{ results, omitted }`, the closed results the pi-ai entry's wrapped payload hook reported for this request in the order it ran, and `null` where it reported none (no such hook, or an adapter that never ran it).
 * The answer is `{ chosen, input, stream, blocks, text, endedAt, carrierCache, thrown, finish, usage }`, where `chosen` is the route as plain JSON and `input` is `{ throughSeq, headerSeq, tail }` as sent. `stream` is the accumulator's compact snapshot, kept whatever happened. `endedAt` is the time the stream iteration ended, taken before the stream is assembled. `thrown` is `{ message }` of an error thrown while the stream was consumed or assembled, and then `blocks` and `text` are undefined. `blocks` are the assembled blocks and `text` that of the text blocks in their assembled order, not of the raw deltas: a block-end text wins and a delta after its block closed is ignored. `finish` is the stream's own last finish chunk, never an assembler's stop for a stream that ended without one, undefined where there is none. `usage` is the stream's last usage chunk as `callUsageOf` reads it, `null` where it reported none.
 * An error before the stream is consumed rejects: one thrown while the request is built, by `llm.stream` or by handing out the iterator.
 *
 * @param {{ llm: { stream: (options: object) => AsyncIterable<object> }, session: object, cut: (number|null), index: Map<number, { header: boolean }>, events?: { seq: number }[], readSession?: (sessionId: string) => Promise<{ events: { seq: number }[] }>,
 *   selection: { provider: string, model: string, reasoningEffort?: string }, tailText: string, purpose: string, signal: AbortSignal, claimedMessages?: object[],
 *   kit: { AssistantStreamAccumulator: new () => object, BlockAssembler: new () => object, lastAssistantStreamChunk: (stream: object[], type: string) => (object|undefined), errorChain: (value: unknown) => string },
 *   observer?: { dispatch: (request: { options: object, input: object, stream: () => object[] }) => void, chunk: () => void },
 *   carrier?: { scope: () => { run: (body: () => Promise<object>) => Promise<object>, evidence: () => ({ results: object[], omitted: number }|null) } },
 *   dispatchSignal?: AbortSignal }} options
 */
export async function streamSessionCall({ llm, session, cut, index, selection, tailText, purpose, signal, claimedMessages = [], events, readSession, kit, observer = NO_OBSERVER, carrier = NO_CARRIER, dispatchSignal = signal }) {
  const { provider, model, reasoningEffort } = selection;
  // The route stays plain JSON: an explicit `undefined` effort would make a record's append throw.
  const chosen = { provider, model, ...(reasoningEffort === undefined ? {} : { reasoningEffort }) };
  const tools = session.requestHeader()?.tools;
  const tail = { role: 'user', content: [{ type: 'text', text: tailText }] };
  // The history stops at the node `cut` names, where the policy composed the call to stop (`lib/auto-handoff/compose.js`: the node a handoff in its pause began with, whose process a model asked something else would take up). The events the nodes before it project from are the caller's own read (`events`), the one its range and slots come from, else a read of the session's log (`readSession`); a surface node that read holds no event of, or no read to take, is a request that cannot be built.
  const { nodes } = session.surface;
  let history;
  if (cut === null) {
    history = session.deriveMessages();
  } else {
    if (events === undefined && readSession === undefined) throw new Error(`the surface of session ${session.id} is cut before the start of the handoff in its pause, and no event read was given to project the nodes before it from`);
    const bySeq = new Map((events ?? (await readSession(session.id)).events).map(event => [event.seq, event]));
    history = nodesBefore(nodes, cut).flatMap((seq) => {
      const event = bySeq.get(seq);
      if (event === undefined) throw new Error(`the event read of session ${session.id} holds no event ${seq} of its surface`);
      const message = session.deriveEventMessage(event);
      return message === null ? [] : [message];
    });
  }
  const input = { throughSeq: (cut ?? session.seq) - 1, headerSeq: headerSeqIn(index, { latest: true }), tail };
  const options = {
    ...chosen,
    messages: [...history, ...claimedMessages, tail],
    ...(tools === undefined ? {} : { tools }),
    toolHistory: session.toolHistory(),
    sessionId: session.id,
    purpose,
    signal,
  };
  const accumulator = new kit.AssistantStreamAccumulator();
  const assembler = new kit.BlockAssembler();
  observer.dispatch({ options, input, stream: () => accumulator.snapshot() });
  // The scope stands around the whole consumption, the call that starts the stream included, so whatever the adapter does for this request, its wrapped payload hook among it, is filed under this request and no other.
  const watching = carrier.scope();
  const { thrown, blocks, endedAt } = await watching.run(async () => {
    dispatchSignal.throwIfAborted();
    // Consumption begins at the stream's first `next()`, so a throw from the call or from handing out the iterator rejects: the iterator is taken here, outside the `try`, and the loop is handed it as it is.
    const iterator = llm.stream(options)[Symbol.asyncIterator]();
    let failed;
    let assembled;
    let ended;
    try {
      try {
        for await (const chunk of { [Symbol.asyncIterator]: () => iterator }) {
          const accumulated = accumulator.push({ time: Date.now(), chunk });
          observer.chunk();
          assembler.push(accumulated.chunk);
        }
      } finally {
        ended = Date.now();
      }
      assembled = assembler.blocks();
    } catch (error) {
      failed = { message: kit.errorChain(error) };
    }
    return { thrown: failed, blocks: assembled, endedAt: ended };
  });
  const stream = accumulator.snapshot();
  // What the wrapped payload hook did for this request's serializations, where it ran: a request it never saw has no evidence, which reads as not observed.
  const carrierCache = watching.evidence();
  const text = blocks?.filter(block => block.type === 'text').map(block => block.text).join('');
  return {
    chosen, input, stream, blocks, text, endedAt, carrierCache, thrown,
    finish: kit.lastAssistantStreamChunk(stream, 'finish'),
    usage: callUsageOf(kit.lastAssistantStreamChunk(stream, 'usage')?.usage),
  };
}

/** Why a call's stream cannot be read as a reply, or null where it can: it threw, it ended without its own finish chunk or with one that is no stop, or it made a tool call. */
export function streamFailureOf({ thrown, finish, blocks }) {
  if (thrown !== undefined) return `the stream threw: ${thrown.message}`;
  if (finish === undefined) return 'the stream ended without a finish chunk';
  if (finish.reason.kind !== 'stop') return `the stream finished with ${finish.reason.kind}`;
  return blocks.some(block => block.type === 'tool-call') ? 'the stream made a tool call' : null;
}

/**
 * The wait in milliseconds before the request that drew `answer` is sent again, or null where it is not sent again: `answer` is a stream that ended in an error finish with a code the route's retry policy admits, the policy allows one more after the `retries` made, and the provider asks for no longer wait than the policy's longest.
 * The policy is the route's own (`llm.providerRetryPolicy`), with the DSH default in its place where the route's is `always`, which admits every code without a bound; a route with no adapter has none. The wait is the provider's where it names one, else the policy's exponential backoff with jitter, as `dsh-llm-retry` computes it for a step's request.
 */
function retryDelayOf({ llm, kit, provider, answer: { thrown, finish }, retries }) {
  if (thrown !== undefined || finish?.reason.kind !== 'error') return null;
  let policy;
  try {
    policy = llm.providerRetryPolicy(provider);
  } catch (error) {
    if (error.code !== 'NO_ADAPTER') throw error;
    return null;
  }
  if (policy.mode === 'always') policy = kit.resolveRetryPolicy(undefined, 'session-watcher: retryPolicy');
  const { code, providerRetryAfterMs } = finish.reason.failure ?? {};
  if (retries >= policy.maxRetries || !policy.retryableCodes.includes(code)) return null;
  if (providerRetryAfterMs !== undefined) return providerRetryAfterMs <= policy.maxDelayMs ? providerRetryAfterMs : null;
  const jitter = 1 - policy.jitterRatio + 2 * policy.jitterRatio * Math.random();
  return Math.min(Math.min(policy.initialDelayMs * 2 ** retries, policy.maxDelayMs) * jitter, policy.maxDelayMs);
}

/**
 * The call record's data (`call-record.js`) of an answer of the call under `purpose`, with what only its caller states (`range`, `scores`) as `extra`: the one compact record of a call's stream, which a seal's summary call and a calibration's both leave.
 */
export const callRecordOfAnswer = (purpose, { chosen, input, stream, endedAt, carrierCache, thrown }, extra) => callRecordOf({
  purpose, selection: chosen, input, stream, endedAt, carrierCache, thrown, ...extra,
});

/**
 * Leaves `answer` as the call record of `recording`'s attempt and ends the attempt as `{ outcome, reason, change }` say, the one close of an attempt whose call is settled: the entry's own for a caller that settles nothing, and a caller's at the end of its business.
 * A call record that cannot be appended is one `session_call_record_failed` line and costs that record alone: the end is appended all the same, and nothing is thrown.
 */
export function closeCall({ session, recording, purpose, answer, outcome, reason = '', change }) {
  try {
    recording.recordCall(callRecordOfAnswer(purpose, answer));
  } catch (error) {
    writeDiagnostic(session.id, hostDiagnostic('session_call_record_failed', error));
  }
  recording.end({ outcome, reason, change });
}

/**
 * The production entry of the host's auxiliary calls: `streamSessionCall` over `llm` and the stream values of `kit`, its carrier scope the `carrier` record's, and the call recorded by `monitor` (`createInnerMonitor`) as it goes, whichever caller makes it: a new call of the host's goes through this entry and is recorded, its call record and its end included, without a recorder or a switch of its own.
 * A request that drew a transient failure of the provider is sent again after a wait (`retryDelayOf`), for as long as the route's retry policy allows: each request is an attempt of its own, one that is sent again is closed here as failed, and the caller sees the last one alone.
 * The original step signal controls dispatch, every request sent again included, and the wait before it: where it aborts before the wait for a request to be sent again has ended, none is sent and the last answer is settled as cancelled, under the step signal itself. Once dispatched, a request without unpublished `claimedMessages` can settle through the turn signal's `user` cause; the originating action is not part of that signal. Other causes are forwarded. Otherwise the same call signal governs the stream and `settle(answer, callSignal)`, which this entry awaits in the originating pre-step. There is no SW deadline.
 * `start` supplies the caller's attempt metadata. `settle` closes the attempt using the handle in `answer.recording`. Without `settle` the entry closes it itself. A request that rejects before a stream answer is closed here either way.
 *
 * @param {{ llm: object, kit: object, monitor: { begin: Function }, carrier?: object, readSession: (sessionId: string) => Promise<{ events: { seq: number }[] }> }} services
 */
export function createSessionCall({ llm, kit, monitor, carrier, readSession }) {
  return async function sessionCall({ session, cut, index, selection, tailText, purpose, signal, claimedMessages = [], events, start = {} }, settle) {
    signal.throwIfAborted();
    const settlement = claimedMessages.length === 0 ? new AbortController() : null;
    const subscription = settlement === null ? null : addAbortListener(signal, () => {
      if (signal.reason?.kind !== 'user') settlement.abort(signal.reason);
    });
    const callSignal = settlement?.signal ?? signal;
    try {
      for (let retries = 0; ; retries += 1) {
        const recording = monitor.begin(session, start);
        let answer;
        try {
          answer = await streamSessionCall({ llm, session, cut, index, selection, tailText, purpose, signal: callSignal, dispatchSignal: signal, claimedMessages, events, readSession, kit, observer: recording, carrier });
        } catch (error) {
          recording.failed(error, { cancelled: callSignal.aborted || (signal.aborted && error === signal.reason), cancelReason: signal.reason });
          throw error;
        }
        recording.responded({ endedAt: answer.endedAt });
        const wait = retryDelayOf({ llm, kit, provider: selection.provider, answer, retries });
        let settleSignal = callSignal;
        if (wait !== null) {
          // The wait rejects only when the step signal aborts.
          if (await sleep(wait, undefined, { signal }).then(() => true, () => false)) {
            closeCall({ session, recording, purpose, answer, outcome: 'failed', reason: streamFailureOf(answer) });
            continue;
          }
          // A step stopped while the request is due to be sent again cancels the call, which is settled as cancelled under the step's signal.
          settleSignal = signal;
        }
        if (settle !== undefined) return await settle({ ...answer, recording }, settleSignal);
        const ended = settleSignal.aborted ? { outcome: 'cancelled', reason: cancelCauseText(settleSignal.reason, kit.errorChain) }
          : answer.thrown !== undefined ? { outcome: 'failed', reason: answer.thrown.message } : { outcome: 'completed' };
        closeCall({ session, recording, purpose, answer, ...ended });
        return { ...answer, recording };
      }
    } finally {
      subscription?.[Symbol.dispose]();
    }
  };
}

/**
 * The DSH port of the shared policy's `auxCall`: the host's call entry (`createSessionCall`) over the session, its result stated as one of three values for the caller to read, and the call kept open for the caller's settlement as it is on the entry.
 * `auxCall({ session, selection, cut, tail, purpose, signal, claimedMessages, start }, settle)` asks over the history up to `cut` (`lib/auto-handoff/compose.js`) and the `tail` text, and awaits `settle(result, native)`, answering what it answers:
 * `answered` `{ kind, text, usage }` is a stream that stopped with its blocks assembled, `text` the text blocks' and `usage` the stream's last report or null; `failed` `{ kind, reason, usage?, cancelled? }` is a settlement the host cancelled (`cancelled`, its cause the reason, which the entry's `cancelCauseText` words) or a stream that cannot be read as a reply (`streamFailureOf`), `usage` only where the stream reported one; `skipped` `{ kind, reason }` is a session whose events cannot be indexed (no event facts: `eventFacts` answering null), where no request is made and `native` is null.
 * `native` is `{ call, recording, signal }`, the entry's answer, the attempt's recording and the call's own signal: what the caller closes the attempt with. A request that cannot be made or sent rejects with its own error and is never a result.
 * The port reads no reply: what an answer means is the caller's.
 *
 * @param {{ sessionCall: Function, eventFacts: (sessionId: string) => (Map<number, object>|null), kit: { errorChain: (value: unknown) => string } }} services
 */
export function createAuxCall({ sessionCall, eventFacts, kit }) {
  return async function auxCall({ session, selection, cut, tail, purpose, signal, claimedMessages, start }, settle) {
    const index = eventFacts(session.id);
    if (index === null) return settle({ kind: 'skipped', reason: `the events of session ${session.id} cannot be indexed` }, null);
    return sessionCall({ session, index, selection, cut, tailText: tail, purpose, signal, claimedMessages, start }, (call, callSignal) => {
      const reported = call.usage == null ? {} : { usage: call.usage };
      const failure = callSignal.aborted ? { reason: cancelCauseText(callSignal.reason, kit.errorChain), cancelled: true } : { reason: streamFailureOf(call) };
      const result = failure.reason === null ? { kind: 'answered', text: call.text, usage: call.usage ?? null } : { kind: 'failed', ...failure, ...reported };
      return settle(result, { call, recording: call.recording, signal: callSignal });
    });
  };
}
