// lib/harness/dsh/handoff-view.js — the handoff view of a DSH session: the whole log as Observations, the surface's order, the session's own boundary and the reader of what the Store holds as delivered, put together as the automatic handoff's policy reads them at one moment.
// One translation serves the live feed and a cold read: an event is reduced by `reduceDshEvent` and its Observations join the log, whether it is fed as it is appended, merged from a snapshot or one of the frozen events a reader holds. A log holds the events it was given once and in seq order, whatever order they arrived in, so a log fed event by event and a log read at once are one log.
// The view keeps the log's two readings apart, for their consumers differ: `observations` is the whole log by seq, which the readers of what happened read (a pause, a verdict, a preparation, the entry of an epoch, wherever it stands now, a fork's inherited prefix included); `nodes` is the surface in model-visible order, which the readers of what the model sees read (the entry still on the surface, a payload that invalidates it, where a handoff's process starts). An entry a seal took off the surface is among the observations and no node. The two readings are read with the boundary `isOwn` draws between the session's own events and a fork's inherited prefix.
// The log keeps the Observations of every event and the reducer's diagnostics of none. A delivery is no event of the log but a record of the Store, so the view carries it as a reader beside them: whether a handoff has been delivered is read where the policy asks, and a handoff delivered closes the readiness of the log that prepared it without the log changing.
import { reduceDshEvent } from './transcript-observation.js';

/**
 * The log of one session's Observations, empty or holding the reduction of `events`.
 * `push(event)` adds an event's Observations behind the last event of a lower seq, and nothing for an event it already holds or one that yields no Observation. `observations()` is the log's Observations in seq order, in the order the reducer gave them within an event; the array is the log's own, read in the segment it is asked for.
 *
 * @param {object[]} [events] DSH v4 session events
 * @returns {{ push: (event: object) => void, observations: () => object[] }}
 */
export function createHandoffLog(events = []) {
  const observations = [];
  function push(event) {
    const reduced = reduceDshEvent(event).observations;
    if (reduced.length === 0) return;
    // Every Observation of an event carries its seq, and the events behind the tail are those a feed ahead of a snapshot added.
    const { sourceOrdinal } = reduced[0];
    let at = observations.length;
    while (at > 0 && observations[at - 1].sourceOrdinal > sourceOrdinal) at -= 1;
    if (at > 0 && observations[at - 1].sourceOrdinal === sourceOrdinal) return;
    observations.splice(at, 0, ...reduced);
  }
  for (const event of events) push(event);
  return { push, observations: () => observations };
}

/**
 * The handoff view of the session `sessionId` over `log`: `{ source: { sessionId }, observations, nodes, isOwn, delivered }`, `nodes` the surface's seqs in model-visible order (`session.surface.nodes`), `isOwn(seq)` whether the event at `seq` is the session's own and not of the prefix a fork inherited (`Session.isOwnSeq`) and `delivered(token)` whether the Store holds the handoff `token` names as delivered: `true` or `false`, and `null` where the Store cannot say, which is a token it has no row of and a view made with no reader.
 * The view borrows the log, `nodes` and `isOwn` it is given and copies none of them, so whether they are live references or a frozen slice is the caller's; the table's `handoffView` (`dsh/src/watcher-table.js`) states when its view of the live session may be read.
 *
 * @param {{ log: ReturnType<typeof createHandoffLog>, nodes: readonly number[], isOwnSeq: (seq: number) => boolean, sessionId: string, delivered?: (token: string) => (boolean|null) }} parts
 * @returns {{ source: { sessionId: string }, observations: object[], nodes: readonly number[], isOwn: (seq: number) => boolean, delivered: (token: string) => (boolean|null) }}
 */
export function handoffViewOf({ log, nodes, isOwnSeq, sessionId, delivered = () => null }) {
  return { source: { sessionId }, observations: log.observations(), nodes, isOwn: isOwnSeq, delivered };
}
