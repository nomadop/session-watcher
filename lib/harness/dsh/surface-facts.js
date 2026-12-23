// lib/harness/dsh/surface-facts.js — the facts of the model's main surface that the DSH log states, translated for the surface projection (`lib/surface-projection.js`).
// The host folds a log's surface operations (`foldSurface` of `@deepseek-ai/dsh-session-store`, with the message projections of its current session format) and `createSurfaceFacts` asks that fold where the surface can have changed in a way the projection reads, so no surface algorithm is written here: a replacement's end points are positions on the surface as it stood, and the nodes it replaced are the ones they frame, never the events its `sourceEventSeqs` cite. The one move it simulates itself is a pruner's replacement of a single result, which it registers by the call the result answers.
import { INNER_SEAL_KIND } from '../../inner-seal/carrier.js';
import { carriesEvidence } from './carrier-table.js';
import { isPrunedResult } from './event-facts.js';
import { callIdOf } from './transcript-observation.js';

const isReplacement = event => event.surfaceOp?.op === 'replace';

// Whether the row of `event` is one an original call or its result stands in: an assistant message that issues a tool call, or a tool result, a pruner's replacement of one included.
const holdsCall = event => event?.type === 'tool/result'
  || (event?.type === 'assistant/message' && Array.isArray(event.data?.message?.content) && event.data.message.content.some(block => block?.type === 'tool-call'));

// Whether the surface is asked at `event`: a carrier or a load read message (`carriesEvidence`), which move the evidence the surface holds, and any replacement a pruner did not make, which moves nodes. A pruner's replacement of a result is registered instead, and an event that only changes the content of a node (an image offload) is no occasion: the next fold finds whatever it cannot read.
const foldsAt = event => (event.type === 'user/message' && carriesEvidence(event.data?.source)) || (isReplacement(event) && !isPrunedResult(event));

/**
 * The surface facts of one DSH session's log, fed each event in log order. `push(event)` keeps the event and answers the fact the event states, or null where it states none:
 *
 * - a pruner's replacement of one result registers the call the result answers, by the identity `callIdOf` qualifies it with, under the seq of the replacement, and states `{ at, sources, pruned, rebase: false }` without a fold: `sources` those of the last fold and `pruned` every call still registered;
 * - a carrier, a load read message with `paths` and any other replacement fold the events kept so far: `sources` are the `source` of the carriers and load read messages still on the surface, in surface order, `pruned` the calls whose replacement result is still on it (the others leave the registration for good) and `rebase` whether the event is an inner-seal carrier's replacement, the one point where the surface is restated; a replacement that took off the surface the rows of calls or results, as the fold's own account of that replacement says (the surface entries it removed, never the events it cites), also states `removed`, the `sourceOrdinal`s of those rows, which the facts of any other event leave out;
 * - a fold that throws states `{ at, unknown: true }`, whatever it threw, and the translation does not. The prefix stays kept, so every later fold throws the same way. An event that is none of these, an image offload included, states nothing: a projection the fold is not given is found by the next fold, not by that event.
 *
 * `onFold`, when given, is told what each fold of the translation came to, `{ at, unknown: false }` or `{ at, unknown: true, phase, error }` (SW_SURFACE_TRACE_V1: `phase` is `fold` when the fold threw and `facts` when its account could not be read); it changes nothing the translation states.
 *
 * @param {{ foldSurface: (events: object[], projections: object[]) => { nodes: number[] }, projections: object[], onFold?: (outcome: object) => void }} kit the host's fold and the message projections it folds with
 * @returns {{ push: (event: object) => ({ at: number, sources: object[], pruned: string[], rebase: boolean, removed?: number[] } | { at: number, unknown: true } | null) }}
 */
export function createSurfaceFacts({ foldSurface, projections, onFold }) {
  const events = [];
  // seq of a pruner's replacement result → the identity of the call it answers, in the order they were registered.
  const registered = new Map();
  let sources = [];

  const stated = (at, rebase, removed = []) => ({ at, sources: [...sources], pruned: [...new Set(registered.values())], rebase, ...(removed.length > 0 ? { removed } : {}) });

  function push(event) {
    events.push(event);
    if (isPrunedResult(event)) {
      registered.set(event.seq, callIdOf(event.data?.turn, event.data?.step, event.data?.message?.toolCallId));
      return stated(event.seq, false);
    }
    if (!foldsAt(event)) return null;
    let nodes;
    let removed = [];
    let phase = 'fold'; // SW_SURFACE_TRACE_V1
    try {
      const folded = foldSurface(events, projections);
      phase = 'facts'; // SW_SURFACE_TRACE_V1
      ({ nodes } = folded);
      // The fold's account of this replacement names the entries it took off the surface; a fold that gives none for a replacement it took is no fold the translation can read.
      if (isReplacement(event)) removed = folded.replacements.findLast(({ seq }) => seq === event.seq).shadowedSeqs.filter(seq => holdsCall(events[seq]));
    } catch (error) {
      onFold?.({ at: event.seq, unknown: true, phase, error }); // SW_SURFACE_TRACE_V1
      return { at: event.seq, unknown: true };
    }
    onFold?.({ at: event.seq, unknown: false }); // SW_SURFACE_TRACE_V1
    sources = nodes.map(seq => events[seq]).filter(node => node?.type === 'user/message' && carriesEvidence(node.data?.source)).map(node => node.data.source);
    const onSurface = new Set(nodes);
    for (const seq of registered.keys()) if (!onSurface.has(seq)) registered.delete(seq);
    return stated(event.seq, isReplacement(event) && event.data?.source?.kind === INNER_SEAL_KIND, removed);
  }

  return { push };
}
