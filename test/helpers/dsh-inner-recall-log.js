// test/helpers/dsh-inner-recall-log.js — a small DSH session log with a seal, whose requests that only read events back have a closed form the product is not read for.
// The model is `claude-sonnet-4-5`, whose price ratio R is 12.5, and the head stands at stock 3000 with no resource, so `B = 3000` and `K = R·B = 37500` throughout. Each interval spans 8 main calls: 7 calls a carrier withdraws, and the post behind it.
// The post P of the first carrier and the withdrawn call `d3` read an event back, and so does the post P2 of the second carrier; the budget prices every call as one ordinary slot, whatever the call reads.
// The independent model these numbers come from prices an interval at its left and right endpoints (the head: L 3000, rent 0; P: L 9500, rent 6500; P2: L 16500, rent 13500, each rent over the baseline in units of K), each ordinary slot at their mean rent: the interval H→P holds 8 slots at the mean rent 3250 and the one after it 8 at 10000. The rate the second interval stands at is the 7000 of growth over the first one's 8 calls, 875 a call.
import {
  assistantMessage, stepEnd, stepStart, toolCall, toolResult,
} from './dsh-events.js';
import { pricedSeal, readCall } from './dsh-settlement.js';

export const MODEL = 'claude-sonnet-4-5';
export const RATIO = 12.5;

const cached = (cacheRead, { input = 0, cacheWrite = 0 } = {}) => ({ inputTokens: input, outputTokens: 100, cacheReadTokens: cacheRead, cacheWriteTokens: cacheWrite });

// A request that reads `target` back: its step, the model request, the loop's dispatch and the answer. The dispatch is what proves the request a recall. The events are made in the order the log holds them, so their seqs rise with it.
function recallStep({ turn, step, target, usage }) {
  const call = readCall(`r${turn}-${step}`, target);
  const start = stepStart({ turn, step });
  const request = assistantMessage({ text: 'reading back', model: MODEL, turn, step, toolCalls: [call], usage });
  const dispatch = toolCall({ turn, step, callId: call.id, name: call.name, arguments: call.arguments });
  const answer = toolResult({ turn, step, callId: call.id, text: 'the event text' });
  const end = stepEnd({ turn, step });
  return { request, dispatch, answer, end, events: [start, request, dispatch, answer, end] };
}

const plain = (turn, step, usage) => assistantMessage({ text: 'work', model: MODEL, turn, step, usage });

/**
 * The log as `{ event, tag }` entries to feed in order, `tag` naming the events a test reads: `P` the first post's request, `P-proof` its dispatch, `P-end` the end of its step, `d3` the withdrawn recall request, `d3-proof` its dispatch, `d3-end`, `carrier-2`, `P2`, `P2-proof`, `P2-end`.
 * The head is the first main call; a carrier lists the 7 calls before each post, whole steps.
 */
export function recallLog() {
  const head = plain(1, 1, cached(3000));
  const first = Array.from({ length: 7 }, (_, index) => plain(1, index + 2, cached(3100 + 100 * index)));
  const seal1 = pricedSeal(first, undefined, { cRatio: RATIO });
  const post = recallStep({ turn: 2, step: 1, target: head.seq, usage: cached(9500, { input: 200, cacheWrite: 300 }) });
  const entries = [
    { event: head, tag: 'head' },
    ...first.map(event => ({ event, tag: 'work' })),
    ...seal1.events.map(event => ({ event, tag: 'seal-1' })),
    ...post.events.map(event => ({ event, tag: event === post.request ? 'P' : event === post.dispatch ? 'P-proof' : event === post.end ? 'P-end' : 'P-step' })),
  ];
  const pending = Array.from({ length: 7 }, (_, index) => (index === 2
    ? recallStep({ turn: 3, step: 3, target: head.seq, usage: cached(10_300) })
    : { request: plain(3, index + 1, cached(10_000 + 100 * (index + 1))), events: [] }));
  const withdrawn = pending.flatMap(each => [each.request, ...each.events.filter(event => event !== each.request)]);
  for (const [index, each] of pending.entries()) {
    if (index === 2) entries.push(...each.events.map(event => ({ event, tag: event === each.request ? 'd3' : event === each.dispatch ? 'd3-proof' : event === each.end ? 'd3-end' : 'd3-step' })));
    else entries.push({ event: each.request, tag: 'work' });
  }
  const seal2 = pricedSeal(withdrawn, undefined, { cRatio: RATIO });
  const second = recallStep({ turn: 4, step: 1, target: head.seq, usage: cached(16_500, { input: 100, cacheWrite: 400 }) });
  entries.push(
    ...seal2.events.map(event => ({ event, tag: event === seal2.carrier ? 'carrier-2' : 'seal-2' })),
    ...second.events.map(event => ({ event, tag: event === second.request ? 'P2' : event === second.dispatch ? 'P2-proof' : event === second.end ? 'P2-end' : 'P2-step' })),
  );
  return entries;
}

/**
 * The log through the first post's step, then one more main call `X` (a read of the head) at stock 10100 whose request is `how`: `'open'` leaves it as the model requested it, so it may yet prove a recall; `'proven'` dispatches and answers it; `'cancelled'` answers it with the cancellation DSH gives a call it never dispatched, so it is no recall. The tags `X` and `X-proof` name the request and its evidence.
 */
export function afterPostLog(how) {
  const entries = recallLog();
  const through = entries.findLastIndex(entry => entry.tag === 'P-end') + 1;
  const head = entries[0].event;
  const call = readCall('x', head.seq);
  const request = assistantMessage({ text: 'reading back', model: MODEL, turn: 3, step: 1, toolCalls: [call], usage: cached(10_100) });
  const tail = [{ event: stepStart({ turn: 3, step: 1 }), tag: 'X-step' }, { event: request, tag: 'X' }];
  if (how === 'proven') {
    tail.push({ event: toolCall({ turn: 3, step: 1, callId: call.id, name: call.name, arguments: call.arguments }), tag: 'X-proof' });
    tail.push({ event: toolResult({ turn: 3, step: 1, callId: call.id, text: 'the event text' }), tag: 'X-step' });
  } else if (how === 'cancelled') {
    const error = { name: 'AbortError', code: 'ABORTED_BEFORE_DISPATCH' };
    tail.push({ event: toolResult({ turn: 3, step: 1, callId: call.id, text: 'Error: tool call aborted before dispatch', isError: true, error }), tag: 'X-proof' });
  }
  tail.push({ event: stepEnd({ turn: 3, step: 1 }), tag: 'X-step' });
  return [...entries.slice(0, through), ...tail];
}

/**
 * The log through the second carrier, whose post `Z` reports a usage of no tokens at all, then ordinary calls `P3` at stock 10800 and `P4` at 10900: the withdrawn recall request `d3` and the 7 calls around it fall in the one stretch from the first post to `P3`, which `Z` interrupts without being a measured point of it.
 */
export function zeroStockPostLog() {
  const entries = recallLog();
  const through = entries.findIndex(entry => entry.tag === 'P2-step');
  return [
    ...entries.slice(0, through),
    { event: plain(4, 1, cached(0)), tag: 'Z' },
    { event: plain(4, 2, cached(10_800)), tag: 'P3' },
    { event: plain(4, 3, cached(10_900)), tag: 'P4' },
  ];
}
