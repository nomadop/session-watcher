// lib/inner-seal/recall-projection.js — the recall projection: the one place a frame's lane is judged, behind the attribution of the frame and ahead of the measurement. It drives the recall feed (`recall-feed.js`) over the lane entries of the frame and states what each request is as a recall as facts at the places of the frame's observations, for the measurement to take; it writes nothing.
// The evidence of a call other than an event read, a skill load or a call its dispatch entry names a read or write of a state item (the feed judges that by its answer, which no record decides) is its Attribution Record, the `record` of the `completion` fact the surface projection stated of the same frame. The projection keeps the frame's completions by `toolUseId` and merges one from the first entry whose `seq` is not below its `at`, the ordinal of the observation that completed the call: a result the surface held until a later `tool-use` released it finds no record and is judged by none.
// A fact is `{ kind: 'recall', seq, verdict }`: `seq` the seq of the request's event, which is the `sourceOrdinal` of its `main-call` observation, and `verdict` what the request is now, as the feed states it. It is stated only where the verdict of that request differs from the one stated of it before, and never for a request no seal precedes. A request is stated as it changes and the measurement commits the last of them once, at the next main call (`lib/measurement-projection.js`): this projection replays and revises nothing of what it stated.
// A fact stands after the last observation of the frame whose `sourceOrdinal` is not above the seq of the entry that stated it, and ahead of the first observation of the frame where there is none (`lead`): so the facts of a request stand after the observations of its own event, and those of the entries that follow stand at their own places in the log. A frame with no lane states none.
// The feed is the one the frames before this one left: an `append` advances it where it stands, so nothing of it waits for the commit. A `replace`, a `rotate` and a `rewind` take their lane from its start on a feed of their own, which `commit()` puts in place of the one before; a plan that is not committed leaves the feed as it was.
import { createRecallFeed } from './recall-feed.js';

// The feed, the completions of the frame being staged by the call they complete (`toolUseId`), and for each request the last classification stated of it. The feed asks the completions at its entry, which `stage` has merged up to that entry; a frame starts with none, since a call completes in the frame of the event that completes it.
function newFeed(same) {
  const state = { completions: new Map(), given: new Map() };
  state.feed = createRecallFeed({ recordOf: toolUseId => state.completions.get(toolUseId) ?? null, same });
  return state;
}

/**
 * The recall projection of one session's Source. `stage(frame, surfacePlan)` takes the lane of `frame` (`frame.lane`, the neutral entries of the events the Source has read, ascending by `seq`) and its observations (`frame.batches`), and answers a plan `{ lead, after(batch, index), commit() }`: `lead` the facts that stand ahead of the first observation of the frame, `after(batch, index)` those that stand after the observation at that position, and `commit()` the one that makes the plan's feed the projection's own. `surfacePlan` is the plan the surface projection staged of the same frame: of its facts the projection reads the completions alone, in the order of their places.
 * `same` is the feed's (`createRecallFeed`).
 * @param {{ same?: (key: string, shown: unknown, answered: unknown) => boolean }} [options]
 * @returns {{ stage: (frame: { transition: string, batches?: object[][], lane?: object[] }, surfacePlan?: object) => { lead: object[], after: (batch: number, index: number) => object[], commit: () => void } }}
 */
export function createRecallProjection({ same } = {}) {
  let committed = newFeed(same);

  function stage(frame, surfacePlan) {
    const state = frame.transition === 'append' ? committed : newFeed(same);
    const completions = (surfacePlan?.facts ?? []).filter(({ kind }) => kind === 'completion');
    let merged = 0;
    // The observations of the frame by their places, ascending by ordinal.
    const places = (frame.batches ?? []).flatMap((batch, at) => batch.map((observation, index) => ({ ordinal: observation.sourceOrdinal, at, index })));
    const lead = [];
    const afterAt = new Map();
    let cursor = 0;
    for (const entry of frame.lane ?? []) {
      if (entry.epochStart === true) state.given.clear();
      // The completions of the observations the entry stands at or after are merged before it is pushed, those of later ones are not.
      for (; merged < completions.length && completions[merged].at <= entry.seq; merged += 1) state.completions.set(completions[merged].toolUseId, completions[merged].record);
      while (cursor < places.length && places[cursor].ordinal <= entry.seq) cursor += 1;
      const { stated } = state.feed.push(entry);
      for (const { seq, verdict } of stated) {
        if (verdict === null || state.given.get(seq) === verdict) continue;
        state.given.set(seq, verdict);
        const fact = { kind: 'recall', seq, verdict };
        if (cursor === 0) {
          lead.push(fact);
        } else {
          const key = `${places[cursor - 1].at}:${places[cursor - 1].index}`;
          afterAt.set(key, [...(afterAt.get(key) ?? []), fact]);
        }
      }
    }
    state.completions.clear();
    return {
      lead,
      after: (batch, index) => afterAt.get(`${batch}:${index}`) ?? [],
      commit() {
        committed = state;
      },
    };
  }

  return { stage };
}
