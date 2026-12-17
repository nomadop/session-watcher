// lib/harness/dsh/source-driver.js — DSH Source acquisition.
// Holds one session's bootstrap queue, its measurement source fold, the surface facts it was given, the lane entries no frame has carried yet, its snapshot tail and its diagnostics sink, and produces the
// HarnessFrames of the session's snapshot and live events. The fold takes no judgement of what a request is as a recall: a frame replays the open epoch (`rewind`) only where a seal changed a batch, and the lane it carries is judged behind the attribution (`lib/inner-seal/recall-projection.js`). Source mutation is one-way: the host calls in
// and applies the frames that come back. Reducer diagnostics reach the host through the sink alone; no
// frame carries them. A frame may carry only the facts of the surface (`frame.surface`) and no batch: an event that changes the surface and yields no
// Observation still makes a frame, which the surface projection reads. A frame may likewise carry the lane and no batch, and no event makes a frame for its lane alone.

import { createSourceFold } from '../../measurement/source-fold.js';
import { createFoldInputs } from './recall-entries.js';

function invariant(ok, message) {
  if (!ok) throw new Error(`dsh source driver invariant: ${message}`);
}

/**
 * The HarnessFrames of one DSH session: the events of its snapshot, then its live events, fed in `seq` order,
 * every event pushed, as `createFoldInputs` gives it, through one measurement source fold (`lib/measurement/source-fold.js`).
 *
 * - `install(snapshotEvents)`, once: every snapshot event pushed, and one frame of the folded batches
 *   `{ transition: 'replace', sourceLocator: sessionId, batches, lane, sourceObserved: true,
 *   captureMode: 'replay' }`, `lane` the lane of the whole snapshot (`createSourceFold`'s `lane`).
 * - `feed(event)`: until `drain`, queues the event behind every event fed before it and returns null.
 *   After `drain`, returns the event's frame: when its push rewinds (a carrier changed a batch; nothing else does), the open epoch's rewind frame
 *   `{ transition: 'rewind', batches, lane, sourceObserved: true, captureMode: 'replay' }`, `batches` the epoch's folded
 *   batches as they now stand (`createSourceFold`'s `epochBatches`) and `lane` its lane (`epochLane`); otherwise its live frame
 *   `{ transition: 'append', batches: [batch], lane, sourceObserved: true, captureMode: 'live' }`, or null
 *   when the event yields no Observation, unless the caller asked for qualified calls and the event moves their count (a step's end settling a call): then the frame has no batch, `{ transition: 'append', batches: [], lane, sourceObserved: true, captureMode: 'live' }`.
 * - `drain()`, after `install`: drops each queued event whose `seq` is at most the snapshot's last `seq`,
 *   none after an empty snapshot, and returns the frame of every other queued event that has one, in `seq`
 *   order.
 *
 * `frame.lane` is the entries of the events the Source has read, one for each event, in `seq` order (`createFoldInputs`' `lane`, which the driver carries on and reads no field of). A receiver applies it by the frame's transition: a replace frame sets the whole lane, a rewind frame cuts the lane back to where the open epoch begins, the entry of the event that opened it, and sets the epoch's lane from there, the entries it already sent among them, and an append frame adds the entries that no frame has carried before it, those of events that made no frame of their own included. The frames in a row are no prefixes of one another, so the lane a receiver holds is the one these rules build from them and equals the fold's own at the cut of each frame. The driver makes no frame for a lane alone: an event that makes none leaves its entry owed to the next frame, and a log that ends on such events leaves theirs with the driver.
 *
 * With a `surface` (`createSurfaceFacts`, which the host builds over its own surface fold) every event is also pushed through it, and each frame carries `surface`, the facts the surface states, as `frame.surface` of `lib/surface-projection.js` takes them: the replace frame all of the snapshot's, in log order; a rewind frame those of the epoch it takes again, those of the event that opened it included; a live frame its event's own, an event that yields no batch and states a fact making a frame for it alone, `batches: []`. `drain` states the facts of the events it sends as frames, never those of the snapshot again. A frame's `surface` is an array of its own: the driver goes on stating facts behind a frame it has handed out. A driver with no `surface` puts none on any frame.
 *
 * With `qualifyCalls` answering true when a frame is made, the frame also carries `qualifiedCalls`, how many of the open epoch's calls the Source qualifies for a budget at its cut (`createSourceFold`'s `qualifiedCalls`). The driver decides nothing of whether a session wants that: the caller does, by what `qualifyCalls` answers.
 *
 * `onDiagnostics` is handed every non-empty diagnostics array the reducer yields, before the call that
 * reduced it returns: the snapshot's once at `install`, and each reduced event's at `drain` or `feed`. An
 * event `drain` drops is not reduced, so it reports nothing. `sessionId` is the replace frame's
 * `sourceLocator`, as given.
 *
 * `progress()` is the fold's `{ epoch, calls }` at the last event pushed (`createSourceFold`'s `progress`): the session's open epoch and the main calls it has taken.
 *
 * @param {{ sessionId: string, onDiagnostics: (diagnostics: object[]) => void, qualifyCalls?: () => boolean, surface?: { push: (event: object) => (object|null) } }} options
 * @returns {{ install: (snapshotEvents: object[]) => object, feed: (event: object) => object|null,
 *   drain: () => object[], progress: () => { epoch: number, calls: number } }}
 */
export function createDshSourceDriver({ sessionId, onDiagnostics, qualifyCalls = () => false, surface } = {}) {
  invariant(typeof onDiagnostics === 'function', 'onDiagnostics must be a function');
  const queue = [];
  const fold = createSourceFold();
  const inputOf = createFoldInputs({ sessionId });
  let installed = false;
  let drained = false;
  let snapshotTail;
  // The fact each event stated of the surface, with the epoch the fold was in after it, in log order: a rewind takes the open epoch's again.
  const stated = [];
  // The entries of the events pushed that no frame has carried yet, in log order: an append frame takes them all, and a replace or rewind frame takes the lane whole and leaves nothing owed.
  const owed = [];

  function report(diagnostics) {
    if (diagnostics.length > 0) onDiagnostics(diagnostics);
  }

  // Push `event` through the surface behind the fold that has taken it, and answer the fact it states, null for none.
  function noteSurface(event) {
    const fact = surface === undefined ? null : surface.push(event);
    if (fact !== null) stated.push({ epoch: fold.progress().epoch, fact });
    return fact;
  }

  const qualified = frame => (qualifyCalls() ? { ...frame, qualifiedCalls: fold.qualifiedCalls() } : frame);

  const surfaced = (frame, facts) => (surface === undefined ? frame : { ...frame, surface: facts });

  // The lane a frame carries; whatever was owed is carried with it.
  const carried = (lane) => {
    owed.length = 0;
    return lane;
  };

  // Push the event through the fold behind its input, and keep the event's entry owed to the next frame.
  function pushed(event) {
    const input = inputOf(event);
    owed.push(input.lane);
    return fold.push(input);
  }

  const replayFrame = () => qualified(surfaced({
    transition: 'replace', sourceLocator: sessionId, batches: fold.batches(), lane: carried(fold.lane()), sourceObserved: true,
    captureMode: 'replay',
  }, stated.map(({ fact }) => fact)));

  // A rewind is a Source Reconstruction of the open epoch alone (`CONTEXT.md` Source Reconstruction): the epochs behind
  // its boundary stand as they closed, so the frame carries the open epoch's batches and the surface facts of that epoch.
  const rewindFrame = () => qualified(surfaced({
    transition: 'rewind', batches: fold.epochBatches(), lane: carried(fold.epochLane()), sourceObserved: true, captureMode: 'replay',
  }, stated.filter(({ epoch }) => epoch === fold.progress().epoch).map(({ fact }) => fact)));

  const appendFrame = (batches, facts) => qualified(surfaced({
    transition: 'append', batches, lane: carried([...owed]), sourceObserved: true, captureMode: 'live',
  }, facts));

  function liveFrame(event) {
    const before = fold.qualifiedCalls();
    const { batch, rewound, diagnostics } = pushed(event);
    report(diagnostics);
    const fact = noteSurface(event);
    if (rewound) return rewindFrame();
    const facts = fact === null ? [] : [fact];
    if (batch !== null) return appendFrame([batch], facts);
    // An event with no Observation of its own that changes the surface, or settles a call and so moves the count the budget reads, makes a frame of its own: only a frame carries either there.
    return fact !== null || (qualifyCalls() && fold.qualifiedCalls() !== before) ? appendFrame([], facts) : null;
  }

  function install(snapshotEvents) {
    invariant(!installed, 'install runs once');
    const diagnostics = snapshotEvents.flatMap((event) => {
      const { diagnostics: reduced } = pushed(event);
      noteSurface(event);
      return reduced;
    });
    installed = true;
    // DSH numbers a session's events from zero, so the tail of an empty snapshot sits below every seq
    // (test/dsh.source-driver.test.js `drain keeps a queued seq 0 event`).
    snapshotTail = snapshotEvents.length === 0 ? -1 : snapshotEvents.at(-1).seq;
    report(diagnostics);
    return replayFrame();
  }

  function feed(event) {
    if (drained) return liveFrame(event);
    queue.push(event);
    return null;
  }

  function drain() {
    invariant(installed, 'drain follows install');
    drained = true;
    const frames = [];
    for (const event of queue.splice(0)) {
      if (event.seq <= snapshotTail) continue;
      const frame = liveFrame(event);
      if (frame !== null) frames.push(frame);
    }
    return frames;
  }

  return { install, feed, drain, progress: () => fold.progress() };
}
