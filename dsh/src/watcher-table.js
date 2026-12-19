// dsh/src/watcher-table.js — one `SessionWatcher` per DSH session, from its bootstrap snapshot through its live feed to failure or disposal.
// It knows no Cordis: the host hands it each session, event and disposal, and reads its entries.
// Its diagnostics leave through one stderr line, `writeDiagnostic`, which the host's own catches share.
import { createDshSourceDriver } from '../../lib/harness/dsh/source-driver.js';
import { createSurfaceFacts } from '../../lib/harness/dsh/surface-facts.js';
import { eventFactOf } from '../../lib/harness/dsh/event-facts.js';
import { advanceRateLampToCurrent, releaseSession } from '../../lib/rate-lamp-manager.js';
import { createSurfaceTrace } from './surface-trace.js'; // SW_SURFACE_TRACE_V1

const HOST_SCOPE = 'dsh-host';

/** One stderr line for one diagnostic, behind the session id when there is one. */
export function writeDiagnostic(sessionId, { scope, code, message }) {
  const line = `[${scope}] ${code}: ${message}`;
  console.error(sessionId == null ? line : `${sessionId} ${line}`);
}

// A rejection or throw may carry any value, and the line that reports it must still be written.
const messageOf = error => (error instanceof Error ? error.message : String(error));

/** The diagnostic of host code `code`, its message the error's or the reason given as text. */
export const hostDiagnostic = (code, error) => ({ scope: HOST_SCOPE, code, message: messageOf(error) });

/** The diagnostic of any throw outside the frame path: a handler body, a disposer, a bootstrap continuation, the Rate Lamp advance after an applied frame. */
export function handlerFailed(error) {
  return hostDiagnostic('handler_failed', error);
}

/** The diagnostic of a session rename the host attempted on a delivery and the title service refused or failed. */
export function titleRenameFailed(error) {
  return hostDiagnostic('title_rename_failed', error);
}

const missingEntry = sessionId => new Error(`session ${sessionId} has no watcher`);

const aborted = (sessionId, signal) => new Error(`session ${sessionId}: the wait for its watcher was aborted`,
  { cause: signal.reason });

const PASS_THROUGH_NAMES = {
  warm: () => Promise.resolve([]),
  pairsOf: () => [],
  mapEvent: event => event,
};

/**
 * The watcher table.
 * An entry is `bootstrapping` from `ensure` until its snapshot installs, then `live`; a rejected snapshot or a throw on the frame path makes it `failed`, its terminal state, holding the one diagnostic that failed it.
 * `ensure` throws once `disposeAll` has run, the table's terminal transition, and plants no entry.
 * `appear` is `ensure` for the session's `session/created`: an entry the table already holds for the session is ended, in any state, and a fresh one is planted from the instance's own log, which holds the end-seed no `session/event` published. The ended entry archives nothing, its Rate Lamp session is released and its removal is announced, and one `revival_dropped_live_events` line says so when it was still bootstrapping with events no frame had applied; its waiters of `waitLive` wait on the fresh entry, or reject with the error of the `ensure` that failed to plant it. Like `ensure`, it throws once `disposeAll` has run.
 * `dispose` archives a `live` entry and removes it, marks a `bootstrapping` one so its snapshot installs, archives and removes it, and removes a `failed` one, each archive under the mode the watcher's own live mark decides; every removal and every failure releases the session from the Rate Lamp manager.
 * `disposeAll` ends every entry at once, whatever frames and disposals it holds in flight: a `live` entry is archived as of the frames that have landed and removed, a `bootstrapping` or `failed` one removed, and the table's continuations of an entry afterwards write, report and announce nothing; the valuation of a frame still waiting for a grammar under an injected loading port may yet report a load that fails through the composition's own diagnostic line.
 * `cacheTtlFor(route)` maps the route of an `assistant/message` to the cache lifetime its entry's model policy prices under; each frame is applied under the lifetime of the route its own event declared, which the entry's `cacheTtl` takes when the frame lands and no earlier.
 * `innerModeOn(sessionId)` answers whether the session's inner mode is on (`inner-mode.js`), read at every frame the entry's driver makes, so it holds from the session's first call. A session that answers true has the calls its Source qualifies on its frames (`qualifyCalls` of `createDshSourceDriver`), so its Rate Lamp budget counts that prefix and nothing pending; one that answers false, or nothing, is an ordinary session whose budget counts every call.
 * A frame is applied the way `prepareHarnessFrame` of its watcher lets it: at once when no point of it waits for a symbol grammar, else after the load of the grammar has ended and with everything of the frame out of sight until then. The frames of an entry land in the order they were made, and what follows a landed frame (its diagnostics, the Rate Lamp, the announcement `onChange` makes, the cut `epochProgress` reports) follows it; so a later event, a rewind or a disposal of a session never overtakes an earlier frame.
 * `modelNames` is a `createModelNames` result, a pass-through when absent: each `request/header` fed warms its pair without the feed awaiting it; a snapshot installs once every pair named by its events and by the events fed before it arrived has settled once; and every event reaches the driver through `mapEvent`, so an `assistant/message` or a load message whose pair has a name by then carries it.
 * The events fed while bootstrapping wait in the entry, in order, and reach the driver after the snapshot's install, ahead of its drain.
 * Each entry also keeps the `seq → eventFactOf` Map of its session's raw events, the index the inner-seal trigger reads (`innerSource`) and the auxiliary call reads for the request header it sends (`headerSeqIn`), apart from the measurement: `feed` adds an event before it looks at the entry's state, so a failed or bootstrapping entry still takes the facts, and the snapshot's events merge in before the model-name warm-up, which alone makes `eventFacts(sessionId)` answer the Map, `null` for an unobserved session, one whose snapshot was rejected (no retry until a disposed entry is built again) and one not yet merged. Disposal drops the Map with the entry.
 * `surfaceBefore(sessionId, seq)` reads the session's log once through `readSession` and answers the view the entry's composition `surfaceAt` gives of the events ahead of `seq`, in every state of the entry's measurement and a view that may be unknown (`known` false), and null when the entry is gone once the log has been read; a read that fails rejects. The entry's composition is the one that builds it, with the `surfaceKit` its driver translates the live log through, so the cut reads as the live view read there.
 * `surfaceView(sessionId)` answers the view the entry's watcher last committed (`SessionWatcher.surfaceView`) for an entry that is `live`, has no frame in flight and holds a known view, and null for any other entry or session: a frame that waits for its grammar is out of sight until it lands, so a reader of the table is answered nothing meanwhile, where the watcher's own `surfaceView()` already answers the view committed before it.
 * `surfaceTrace` (SW_SURFACE_TRACE_V1, temporary) turns on the probe of `surface-trace.js`: a line for each thing that retires an entry's surface view or fails the entry, and for the entry's creation and its turning live, which tell a view read while the entry warms up from one that was retired; off, the table writes nothing more.
 * `surfaceKit` is `{ foldSurface, projections }`, the host's surface fold and the message projections it folds with (`createSurfaceFacts`): each entry's driver takes the surface facts of its own log through a translation built over it, so the frames carry them. A table with none states none, and every view it reads is known.
 * `epochProgress(sessionId)` answers `{ watcher, epoch, calls, seals }` for an entry that is `live` and null for any other state or session: the entry's watcher beside how far its Source's open epoch has come (`progress` of the driver), as of the last frame that landed while one waits, and the `seals` the open epoch has taken, in order. It reads what the fold has taken and waits for nothing.
 * A seal is a `rewind` frame, a carrier that changed a batch. Once it has landed it is recorded as `{ calls, before, after }`: `calls` the main calls the driver had taken when the frame was made, which a seal never lowers, and `before` what `sealReading` read of the watcher as the frame was prepared, which is once the frames ahead of it have landed, `after` what it read as the frame had landed, each null where none could be taken. A reading that throws is one `seal_reading_failed` line and the frame goes on. The two moments are the only ones at which the watcher shows the state on either side of a seal; a new epoch drops the seals of the one before.
 * `onChange(listener)` adds a listener the table calls with the session id once each when an entry turns `live`, when a fed event applies a frame, when an entry fails and when it is removed; the frames the snapshot install drains are covered by the `live` call, and a listener's throw is a `handler_failed` line.
 * `onWalletReminders(sessionId, fired)` receives each non-empty batch of reminders the Rate Lamp just committed for an entry that has not been disposed, and the entry keeps the batch until `recordReminders(sessionId, append)` has appended each of its reminders: `append` runs on them in the order they were committed, a reminder leaves the entry once its append has returned, and an `append` that throws stops the run with that reminder and the later ones kept for the next call and its throw propagating. A session the table lacks has none. A reminder not yet appended when the entry is disposed, or the process ends, is lost.
 *
 * @param {{ compose: (options: { sessionId: string, cwd: string|null, cacheTtl: () => string|null }) =>
 *   { watcher: object, dialogueSource: object, dialogueProjection: object, surfaceAt: (events: object[]) => object },
 *   readSession: (sessionId: string) => Promise<{ events: object[] }>,
 *   cacheTtlFor?: (route: string|undefined) => string|null,
 *   innerModeOn?: (sessionId: string) => boolean, onWalletReminders?: (sessionId: string, fired: object[]) => void,
 *   modelNames?: { warm: (pairs: object[]) => Promise<unknown>, pairsOf: (events: object[]) => object[],
 *     mapEvent: (event: object) => object },
 *   surfaceKit?: { foldSurface: (events: object[], projections: object[]) => { nodes: number[] }, projections: object[] },
 *   sealReading?: (watcher: object) => (object|null), surfaceTrace?: boolean }} options
 */
export function createWatcherTable({
  compose, readSession, cacheTtlFor = () => null, innerModeOn = () => false, modelNames = PASS_THROUGH_NAMES, onWalletReminders, surfaceKit, sealReading = () => null, surfaceTrace = false,
}) {
  const entries = new Map();
  const listeners = new Set();
  let closed = false;

  function notify(sessionId) {
    for (const listener of listeners) {
      try { listener(sessionId); } catch (error) { writeDiagnostic(sessionId, handlerFailed(error)); }
    }
  }

  function writeAll(sessionId, diagnostics) {
    for (const diagnostic of diagnostics) writeDiagnostic(sessionId, diagnostic);
  }

  // The lifetime the latest `assistant/message` the entry has seen declares, which the frames made from then on are applied under (`landing`). A malformed one is the reducer's to report, so reading its route never throws.
  function noteRoute(entry, event) {
    if (event.type === 'assistant/message') entry.routeTtl = cacheTtlFor(event.data?.message?.source?.provider);
  }

  function liveView(entry) {
    const { watcher, dialogueSource, dialogueProjection, cacheTtl, cwd } = entry;
    return { state: 'live', watcher, dialogueSource, dialogueProjection, cacheTtl, cwd };
  }

  function settleWaiters(entry, settle) {
    for (const waiter of entry.waiters) {
      waiter.release();
      settle(waiter);
    }
    entry.waiters.clear();
  }

  function fail(entry, diagnostic) {
    const from = entry.state; // SW_SURFACE_TRACE_V1
    entry.state = 'failed';
    entry.diagnostic = diagnostic;
    writeDiagnostic(entry.sessionId, diagnostic);
    entry.trace?.failed(entry.sessionId, from, diagnostic); // SW_SURFACE_TRACE_V1
    releaseSession(entry.sessionId);
    settleWaiters(entry, waiter => waiter.reject(new Error(diagnostic.message)));
    notify(entry.sessionId);
  }

  // An entry is removed once, whichever continuation reaches this last: the state `removed` is the end of its ownership, which every continuation that waited finds and leaves it by.
  function remove(entry) {
    if (entry.state === 'removed') return;
    entry.state = 'removed';
    entries.delete(entry.sessionId);
    releaseSession(entry.sessionId);
    settleWaiters(entry, waiter => waiter.reject(missingEntry(entry.sessionId)));
    notify(entry.sessionId);
  }

  // The entry is still the table's and has not failed: a frame that waited finds it so, or finds nothing left to do.
  const current = entry => entry.state === 'bootstrapping' || entry.state === 'live';

  // The reading of the entry's watcher on one side of a seal's frame, null where none can be taken: a failed reading is one line and costs that seal its reading, never the frame.
  function sealReadingOf(entry) {
    try {
      return sealReading(entry.watcher);
    } catch (error) {
      writeDiagnostic(entry.sessionId, hostDiagnostic('seal_reading_failed', error));
      return null;
    }
  }

  // The seal a `rewind` frame makes, the readings on its two sides still to be taken; null for any other frame.
  const sealOf = (frame, progress) => (frame.transition === 'rewind' ? { epoch: progress.epoch, calls: progress.calls, before: null, after: null } : null);

  const prepare = (entry, frame, seal) => {
    if (seal !== null) seal.before = sealReadingOf(entry);
    return entry.watcher.prepareHarnessFrame(frame);
  };

  // A frame lands under the lifetime of its own route: the entry's `cacheTtl`, which the composition prices by and the readers see, moves with it and never ahead of it. A seal is recorded as it lands.
  function landing(entry, prepared, ttl, seal) {
    entry.cacheTtl = ttl;
    const result = prepared.commit();
    if (seal !== null) {
      seal.after = sealReadingOf(entry);
      entry.seals.push(seal);
    }
    return result;
  }

  // What follows a frame that has landed: its diagnostics, the Rate Lamp, the cut it stands at, and the announcement of a frame an event made.
  function landed(entry, result, progress, announce) {
    writeAll(entry.sessionId, result.diagnostics);
    try {
      const { fired, diagnostics } = advanceRateLampToCurrent(entry.watcher, entry.sessionId, { forcePoll: false });
      writeAll(entry.sessionId, diagnostics);
      if (fired.length > 0 && !entry.disposed && onWalletReminders !== undefined) {
        entry.unrecorded.push(...fired);
        onWalletReminders(entry.sessionId, fired);
      }
    } catch (error) {
      writeDiagnostic(entry.sessionId, handlerFailed(error));
    }
    entry.committedProgress = progress;
    if (announce) notify(entry.sessionId);
  }

  // The rest of a frame that waits for its grammars: it lands, or fails its entry, and the entry's count of frames in flight goes down by it. Never rejects.
  async function finish(entry, prepared, progress, announce, ttl, seal) {
    try {
      if (prepared.wait !== null) await prepared.wait;
      if (current(entry)) landed(entry, landing(entry, prepared, ttl, seal), progress, announce);
    } catch (error) {
      if (current(entry)) fail(entry, hostDiagnostic('frame_application_failed', error));
    } finally {
      entry.inflight -= 1;
    }
  }

  // One frame of the entry, in the order the frames were made. With none in flight it is prepared and, when no point of it waits, committed in the same turn; else it is prepared after the one before it has landed, the watcher taking one frame at a time.
  function submit(entry, frame, announce, ttl) {
    const progress = entry.driver.progress();
    const seal = sealOf(frame, progress);
    if (entry.inflight === 0) {
      const prepared = prepare(entry, frame, seal);
      if (prepared.wait === null) {
        landed(entry, landing(entry, prepared, ttl, seal), progress, announce);
        return;
      }
      entry.inflight = 1;
      entry.tail = finish(entry, prepared, progress, announce, ttl, seal);
      return;
    }
    entry.inflight += 1;
    entry.tail = entry.tail.then(() => {
      if (!current(entry)) {
        entry.inflight -= 1;
        return undefined;
      }
      let prepared;
      try {
        prepared = prepare(entry, frame, seal);
      } catch (error) {
        entry.inflight -= 1;
        fail(entry, hostDiagnostic('frame_application_failed', error));
        return undefined;
      }
      return finish(entry, prepared, progress, announce, ttl, seal);
    });
  }

  // The driver cannot be reused after a reducer, sink or application throw, so the entry fails instead of retrying.
  function onFramePath(entry, run) {
    try {
      run();
      return true;
    } catch (error) {
      fail(entry, hostDiagnostic('frame_application_failed', error));
      return false;
    }
  }

  const mapped = event => modelNames.mapEvent(event);

  // The driver answers null to an event fed before its drain, so the pending events' frames are the drain's alone. Every frame of the install is applied under the lifetime of the route the snapshot ends in.
  function install(entry, events) {
    const lastCall = events.findLast(event => event.type === 'assistant/message');
    if (lastCall !== undefined) noteRoute(entry, lastCall);
    const ttl = entry.routeTtl;
    const frames = [entry.driver.install(events.map(mapped))];
    for (const { event } of entry.pending) entry.driver.feed(mapped(event));
    entry.pending = [];
    frames.push(...entry.driver.drain());
    for (const frame of frames) submit(entry, frame, false, ttl);
  }

  async function installed(entry) {
    for (;;) {
      await entry.tail;
      if (entry.state !== 'bootstrapping') return false;
      if (entry.pending.length === 0 && entry.inflight === 0) return true;
      const fed = entry.pending;
      entry.pending = [];
      for (const { event, ttl } of fed) {
        const applied = onFramePath(entry, () => {
          const frame = entry.driver.feed(mapped(event));
          if (frame !== null) submit(entry, frame, false, ttl);
        });
        if (!applied) return false;
      }
    }
  }

  // Never rejects: an unhandled rejection exits the DSH host.
  async function bootstrap(entry, reading) {
    try {
      let snapshot;
      try {
        snapshot = await reading;
      } catch (error) {
        if (entry.state === 'bootstrapping') fail(entry, hostDiagnostic('read_session_rejected', error));
        return;
      }
      for (const event of snapshot.events) entry.facts.set(event.seq, eventFactOf(event));
      entry.sourceReady = true;
      entry.trace?.sourceReady(); // SW_SURFACE_TRACE_V1
      if (entry.state !== 'bootstrapping') return;
      await modelNames.warm(modelNames.pairsOf([...snapshot.events, ...entry.pending.map(({ event }) => event)]));
      if (entry.state !== 'bootstrapping') return;
      if (!onFramePath(entry, () => install(entry, snapshot.events))) return;
      // An event fed in the turn between `installed` answering true and this resuming is pending again, so the wait ends on a check made in the segment that turns the entry live.
      while (entry.pending.length > 0 || entry.inflight > 0) {
        if (!await installed(entry)) return;
      }
      if (entry.state !== 'bootstrapping') return;
      if (entry.disposed) {
        try {
          writeAll(entry.sessionId, entry.watcher.closeCurrentSegment().diagnostics);
        } finally {
          remove(entry);
        }
        return;
      }
      entry.committedProgress = entry.driver.progress();
      entry.state = 'live';
      entry.trace?.live(entry.sessionId); // SW_SURFACE_TRACE_V1
      const view = liveView(entry);
      settleWaiters(entry, waiter => waiter.resolve(view));
      notify(entry.sessionId);
    } catch (error) {
      fail(entry, handlerFailed(error));
    } finally {
      if (entry.disposed) remove(entry);
    }
  }

  function ensure(session) {
    if (closed) throw new Error('the watcher table is closed');
    const sessionId = session.id;
    if (entries.has(sessionId)) return;
    const entry = {
      sessionId, state: 'bootstrapping', disposed: false, cwd: session.header.cwd, cacheTtl: null, routeTtl: null, diagnostic: null, waiters: new Set(),
      pending: [], facts: new Map(), sourceReady: false,
      // The reminders the Rate Lamp committed that no append has taken yet.
      unrecorded: [],
      // The frames of the entry in flight, the promise of the last of them, whether its disposal waits behind them, and the cut of the last frame that landed.
      inflight: 0, tail: Promise.resolve(), closing: false, committedProgress: null,
      // The seals that have landed, in order, each of the epoch it was made in (`sealOf`); `epochProgress` answers those of the open one.
      seals: [],
    };
    // SW_SURFACE_TRACE_V1
    entry.trace = surfaceTrace ? createSurfaceTrace({
      emit: text => writeDiagnostic(sessionId, hostDiagnostic('surface_trace', text)), progressOf: () => entry.driver?.progress() ?? null,
    }) : undefined;
    entry.trace?.created(sessionId); // SW_SURFACE_TRACE_V1
    const { watcher, dialogueSource, dialogueProjection, surfaceAt } = compose({
      sessionId, cwd: session.header.cwd, cacheTtl: () => entry.cacheTtl,
      onSurface: entry.trace === undefined ? undefined : event => { // SW_SURFACE_TRACE_V1
        if (event.state === 'down') entry.trace.down(sessionId, event, () => ({ entryState: entry.state, inflight: entry.inflight }));
        else entry.trace.restored(sessionId);
      },
    });
    Object.assign(entry, { watcher, dialogueSource, dialogueProjection, surfaceAt });
    entry.driver = createDshSourceDriver({
      sessionId, onDiagnostics: diagnostics => writeAll(sessionId, diagnostics), qualifyCalls: () => innerModeOn(sessionId),
      surface: surfaceKit === undefined ? undefined : createSurfaceFacts(entry.trace === undefined ? surfaceKit : { ...surfaceKit, onFold: outcome => entry.trace.fold(sessionId, outcome) }), // SW_SURFACE_TRACE_V1
    });
    const reading = readSession(sessionId);
    entries.set(sessionId, entry);
    void bootstrap(entry, reading);
  }

  // The session's instance has appeared (`session/created`): every entry the table holds for it is stale, since it was built from the persisted log, failed, or is a closing or disposed one that drops the events of the instance, and the instance's own log holds events no `session/event` published (the end-seed a revived session's constructor appends), which an entry planted before it never sees. The stale entry ends without archiving, under the state `removed` its continuations find and leave by, and the waiters on it move to the fresh entry; a fresh entry that cannot be planted rejects them with the error that stopped it.
  function appear(session) {
    if (closed) throw new Error('the watcher table is closed');
    const stale = entries.get(session.id);
    if (stale === undefined) {
      ensure(session);
      return;
    }
    if (stale.state === 'bootstrapping' && stale.pending.length > 0) {
      writeDiagnostic(session.id, hostDiagnostic('revival_dropped_live_events',
        `the revival ended an entry that held ${stale.pending.length} events no frame had applied; the wallet samples and Attribution Records of that stretch may be missing`));
    }
    const waiters = new Set(stale.waiters);
    stale.waiters.clear();
    remove(stale);
    try {
      ensure(session);
    } catch (error) {
      for (const waiter of waiters) {
        waiter.release();
        waiter.reject(error);
      }
      throw error;
    }
    const fresh = entries.get(session.id);
    for (const waiter of waiters) fresh.waiters.add(waiter);
  }

  function feed(sessionId, event) {
    const entry = entries.get(sessionId);
    if (entry === undefined || entry.closing) return;
    entry.facts.set(event.seq, eventFactOf(event));
    if (entry.state !== 'bootstrapping' && entry.state !== 'live') return;
    // `warm` settles through `allSettled`, so the promise left unawaited never rejects (test/dsh.host.watcher-table.test.js `a rejected warm-up never fails the entry`).
    if (event.type === 'request/header') void modelNames.warm(modelNames.pairsOf([event]));
    onFramePath(entry, () => {
      noteRoute(entry, event);
      if (entry.state === 'bootstrapping') {
        entry.pending.push({ event, ttl: entry.routeTtl });
        return;
      }
      const frame = entry.driver.feed(mapped(event));
      if (frame !== null) submit(entry, frame, true, entry.routeTtl);
    });
  }

  // The archival of a live entry and its removal, even when the archival throws, so no closed session keeps a ledger the write-behind timer retries.
  function retire(entry) {
    if (entry.state === 'removed') return;
    if (entry.state === 'failed') {
      remove(entry);
      return;
    }
    try {
      writeAll(entry.sessionId, entry.watcher.closeCurrentSegment().diagnostics);
    } finally {
      remove(entry);
    }
  }

  function dispose(sessionId) {
    const entry = entries.get(sessionId);
    if (entry === undefined || entry.closing) return;
    if (entry.state === 'bootstrapping') {
      entry.disposed = true;
      return;
    }
    if (entry.state === 'failed') {
      remove(entry);
      return;
    }
    // Behind the frames in flight, so the segment archives what they landed.
    if (entry.inflight > 0) {
      entry.closing = true;
      entry.tail = entry.tail.then(() => {
        try { retire(entry); } catch (error) { writeDiagnostic(entry.sessionId, handlerFailed(error)); }
      });
      return;
    }
    retire(entry);
  }

  // The end of every entry while the store is open: a live one archives as of the frames that have landed, whatever it still holds in flight, and every continuation that waited finds its entry removed.
  function disposeAll() {
    closed = true;
    for (const entry of [...entries.values()]) {
      try {
        if (entry.state === 'live') retire(entry);
        else remove(entry);
      } catch (error) {
        writeDiagnostic(entry.sessionId, handlerFailed(error));
      }
    }
  }

  function get(sessionId) {
    const entry = entries.get(sessionId);
    if (entry === undefined) return { state: 'unobserved' };
    if (entry.state === 'live') return liveView(entry);
    if (entry.state === 'failed') return { state: 'failed', diagnostic: entry.diagnostic };
    return { state: 'bootstrapping' };
  }

  // A promise exists only for a caller, so a watcher that fails or goes with nobody waiting rejects nothing.
  function waitLive(sessionId, signal) {
    const entry = entries.get(sessionId);
    if (entry === undefined) return Promise.reject(missingEntry(sessionId));
    if (entry.state === 'live') return Promise.resolve(liveView(entry));
    if (entry.state === 'failed') return Promise.reject(new Error(entry.diagnostic.message));
    if (signal.aborted) return Promise.reject(aborted(sessionId, signal));
    return new Promise((resolve, reject) => {
      const onAbort = () => reject(aborted(sessionId, signal));
      const waiter = { resolve, reject, release: () => signal.removeEventListener('abort', onAbort) };
      entry.waiters.add(waiter);
      signal.addEventListener('abort', onAbort, { once: true });
    });
  }

  function live() {
    return [...entries.values()]
      .filter(entry => entry.state === 'live')
      .map(({ sessionId, watcher }) => ({ sessionId, watcher }));
  }

  function onChange(listener) {
    listeners.add(listener);
  }

  function eventFacts(sessionId) {
    const entry = entries.get(sessionId);
    return entry?.sourceReady ? entry.facts : null;
  }

  // The composition's own view of a log prefix, bound to the session's store and tree, apart from the measurement's state.
  async function surfaceBefore(sessionId, seq) {
    const { events } = await readSession(sessionId);
    const entry = entries.get(sessionId);
    return entry === undefined ? null : entry.surfaceAt(events.filter(event => event.seq < seq));
  }

  // The watcher's committed view, read and never written, for a live entry with no frame in flight: the entry is the one reader that is answered nothing while a frame waits, because the frame's own state is not yet in the view it would be answered.
  function surfaceView(sessionId) {
    const entry = entries.get(sessionId);
    if (entry?.state !== 'live' || entry.inflight > 0) return null;
    const view = entry.watcher.surfaceView();
    return view.known ? view : null;
  }

  function epochProgress(sessionId) {
    const entry = entries.get(sessionId);
    if (entry?.state !== 'live') return null;
    const progress = entry.inflight > 0 ? entry.committedProgress : entry.driver.progress();
    const seals = entry.seals.filter(({ epoch }) => epoch === progress.epoch).map(({ calls, before, after }) => ({ calls, before, after }));
    return { watcher: entry.watcher, ...progress, seals };
  }

  // Unlike `epochProgress`, the gate's display count does not depend on a measurement frame having landed.
  function sourceCalls(sessionId) {
    const entry = entries.get(sessionId);
    return entry?.state === 'live' ? entry.driver.progress().calls : undefined;
  }

  function recordReminders(sessionId, append) {
    const entry = entries.get(sessionId);
    if (entry === undefined) return;
    while (entry.unrecorded.length > 0) {
      append(entry.unrecorded[0]);
      entry.unrecorded.shift();
    }
  }

  return { ensure, appear, feed, dispose, disposeAll, get, waitLive, live, onChange, eventFacts, surfaceBefore, surfaceView, epochProgress, sourceCalls, recordReminders };
}
