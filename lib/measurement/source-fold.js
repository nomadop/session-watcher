// lib/measurement/source-fold.js — the measurement source fold.
// Takes a harness adapter's per-event inputs one by one and keeps each event's batch, so a carrier can rewrite the batches
// of the source it seals into what the measurement still takes of them. Which usage a seal leaves standing is the
// source facts' to say (`source-facts.js`), the same facts the inner monitor reads. Each main call also leads its batch
// with a `main-call` fact the seal keeps whole, so the measurement counts the calls a seal replaced and the calls that
// reported no usage as the calls they were. The fold reads Observation types and the canonical usage alone; reducing
// an event into its input is the adapter's, and the Dialogue side reads the adapter's reducer directly and never sees a
// seal or a fact. It takes no judgement of what a request is as a recall: that is stated behind the attribution, from the lane
// (`lib/inner-seal/recall-projection.js`), and no fact of it rewrites a batch. Beside the batches the fold keeps the lane: the opaque
// entries a harness adapter gives its inputs, in log order, which it hands back as they came and never reads, so a seal rewrites
// batches alone and the lane stays whole.
import {
  foldSettled, foldSourceFacts, initialSourceFacts, qualifiedCalls, startsEpoch,
} from './source-facts.js';

// What a sealed event still gives the measurement: the main call it was, its tool calls and their results as
// effects alone, in the order they were made; its turn boundary and its text belong to the context the seal replaced,
// and so does its usage unless the source facts still select it as a stage point.
function sealedBatch(batch, selected) {
  return batch.flatMap((observation) => {
    if (observation.type === 'tool-result') return [observation.effectsOnly ? observation : { ...observation, effectsOnly: true }];
    if (observation.type === 'usage') return selected ? [observation] : [];
    return ['main-call', 'tool-use'].includes(observation.type) ? [observation] : [];
  });
}

const changed = (before, after) => before.length !== after.length || before.some((observation, index) => observation !== after[index]);

/**
 * A fold over one session's events in log order, each given as the adapter's input `{ seq, observations, diagnostics,
 * sealed?, settles?, mainCall }`: the event's Observations and diagnostics, the seqs a carrier seals, whether the event
 * settles the main calls before it (`settles`) and whether the event is a main call.
 *
 * - `push(input)` answers `{ batch, rewound, diagnostics }`: `batch` the input's Observations, null when it yields
 *   none; `diagnostics` the input's. A main call (`input.mainCall`) leads its batch with
 *   `{ type: 'main-call', sourceOrdinal: input.seq }`, whatever its usage holds, so a call whose usage is missing or
 *   malformed still yields that batch. Its usage observation carries `epochCalls`, the call's own step in the epoch. An input that is no main call and yields no Observation gives none. A carrier
 *   rewrites each kept batch behind the last epoch boundary whose event seq it seals: the main-call fact and tool
 *   uses stay, tool results are marked `effectsOnly`, every other Observation goes, the usage of a
 *   stage point excepted: the epoch's head and the first main call behind each carrier stand through every seal, and
 *   the unsealed calls stand until a carrier lists them. `rewound` is true only when a batch changed.
 * - `batches()` the kept batches in log order, a batch left empty by a seal left out.
 * - `epochBatches()` those behind the boundary that opened the open epoch: the batches a rewind of the epoch takes again. All of `batches()` while no boundary has opened an epoch. It takes an event that opens an epoch to yield its boundary alone, so that the boundary's batch holds nothing of the open epoch; the DSH checkpoint does (`test/dsh.transcript-observation.test.js` `one epoch-boundary first and nothing else`).
 * - `qualifiedCalls()` how many of the open epoch's kept usages stand ahead of the first one a carrier has not listed yet or that no settling input stands behind (`qualifiedCalls` of the source facts), at the cut of the last input pushed. A settling input moves no batch: it yields none and rewinds nothing, and the count alone changes.
 *
 * - `lane()` the lane entries of every input pushed, in log order, as they came: an input with no `lane` adds none, an input that yields no batch adds its own.
 * - `epochLane()` those of the open epoch: from the entry of the event that opened it, that entry included, since the event belongs to the epoch it opens, though `epochBatches()` leaves its batch out; all of `lane()` while no boundary has opened an epoch. Both answer a list of their own.
 * - `facts()` the source facts at the cut of the last input pushed (`source-facts.js`).
 * - `progress()` `{ epoch, calls }` at that cut: `epoch` the count of true epoch boundaries folded (`facts().epoch`) and `calls` the main calls pushed since the last of them, whatever their usage holds. A seal rewrites batches and pushes no main call, so it does not move it; a true epoch restarts it at zero.
 *
 * An input may also carry `lane`, the entry its event translates to, which the fold keeps as it came and reads no field of: a seal rewrites batches and leaves the lane as it was.
 *
 * @returns {{ push: (input: { seq: number, observations: object[], diagnostics: object[], sealed?: number[], mainCall: boolean, lane?: * }) =>
 *   { batch: object[]|null, rewound: boolean, diagnostics: object[] },
 *   batches: () => object[][], epochBatches: () => object[][], lane: () => *[], epochLane: () => *[], qualifiedCalls: () => number, facts: () => object, progress: () => { epoch: number, calls: number } }}
 */
export function createSourceFold() {
  const kept = [];
  // The main calls pushed since the last true epoch boundary: kept apart from the facts, whose persisted shape the monitor reads back.
  let calls = 0;
  // Where the open epoch's own batches start, behind its boundary. A seal rewrites the open epoch only: what an earlier
  // epoch measured stays as its segment closed.
  let epochStart = 0;
  // The lane entries of the inputs pushed, and where the open epoch's begin: at the entry of the event that opened it, which is taken in before the entry is kept, as the epoch's own.
  const lane = [];
  let laneStart = 0;
  let facts = initialSourceFacts();
  // The seq of the latest settling input: kept apart from the facts, whose persisted shape the monitor reads back.
  let settled = -1;

  function push(input) {
    const { observations, diagnostics, sealed = [] } = input;
    const { epoch } = facts;
    facts = foldSourceFacts(facts, input);
    settled = foldSettled(settled, input);
    if (facts.epoch !== epoch) calls = 0;
    else if (input.mainCall) calls += 1;
    if (startsEpoch(input)) laneStart = lane.length;
    if (input.lane !== undefined) lane.push(input.lane);
    let rewound = false;
    if (sealed.length > 0) {
      const listed = new Set(sealed);
      const selected = new Set(facts.points.map(point => point.seq));
      for (let index = epochStart; index < kept.length; index += 1) {
        if (!listed.has(kept[index].seq)) continue;
        const next = sealedBatch(kept[index].batch, selected.has(kept[index].seq));
        if (!changed(kept[index].batch, next)) continue;
        kept[index].batch = next;
        rewound = true;
      }
    }
    const batch = input.mainCall ? [
      { type: 'main-call', sourceOrdinal: input.seq },
      ...observations.map(observation => observation.type === 'usage' ? { ...observation, epochCalls: calls } : observation),
    ] : observations;
    if (batch.length === 0) return { batch: null, rewound, diagnostics };
    kept.push({ seq: input.seq, batch });
    if (batch.some(observation => observation.type === 'epoch-boundary')) epochStart = kept.length;
    return { batch, rewound, diagnostics };
  }

  function batches() {
    return kept.map(entry => entry.batch).filter(batch => batch.length > 0);
  }

  function epochBatches() {
    return kept.slice(epochStart).map(entry => entry.batch).filter(batch => batch.length > 0);
  }

  return {
    push,
    batches,
    epochBatches,
    lane: () => [...lane],
    epochLane: () => lane.slice(laneStart),
    qualifiedCalls: () => qualifiedCalls(facts, settled),
    facts: () => facts,
    progress: () => ({ epoch: facts.epoch, calls }),
  };
}
