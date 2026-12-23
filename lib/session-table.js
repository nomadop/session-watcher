// lib/session-table.js — the Session Table (`CONTEXT.md` Session Table): one watcher per session, each built from that session's own log, from its first read through its live frames to its failure or removal.
// It knows no host. The host opens each session's watcher and Source driver and hands the table its identity facts. Its adapter keeps how those facts arrive, how many sessions the process holds and what one host alone keeps of a session (for DSH, `dsh/src/watcher-table.js`: the event index and handoff log, route lifetimes, model names, inner seals and the surface trace), which the table reaches through the hooks of the opening. Its diagnostics leave through the sink handed in.
import { advanceRateLampToCurrent, releaseSession } from './rate-lamp-manager.js';
import { walletAlertRecordOf } from './auto-handoff/record.js';

const missingEntry = sessionId => new Error(`session ${sessionId} has no watcher`);

const aborted = (sessionId, signal) => new Error(`session ${sessionId}: the wait for its watcher was aborted`,
  { cause: signal.reason });

// The stage of a frame an opening states nothing of.
const NO_STAGE = Object.freeze({ preparing() {}, committing() {}, committed() {} });

/**
 * The session table.
 *
 * An entry is `bootstrapping` from `ensure` until its first read installs, then `live`; a rejected snapshot read or a throw on the frame path makes it `failed`, its terminal state, holding the one diagnostic that failed it. A removed entry is gone from the table, and its continuations afterwards write, report and announce nothing; the valuation of a frame still waiting for a grammar under an injected loading port may yet report a load that fails through the composition's own diagnostic line. Every removal and every failure releases the session from the Rate Lamp manager.
 *
 * - `ensure(session)` is a no-op for a session the table holds, else opens its entry under `session.id`.
 * - `appear(session)` is `ensure` for a session whose instance has appeared anew: an entry the table already holds for it is ended, in any state, and a fresh one is opened from the instance's own log. The ended entry archives nothing and its removal is announced, and one `revival_dropped_live_events` diagnostic says so when it was still bootstrapping with events no frame had applied; its waiters of `waitLive` wait on the fresh entry, or reject with the error of the `ensure` that failed to open it.
 * - `dispose(sessionId)` answers a promise that settles once the entry is removed. A `live` entry archives its open segment once its frames in flight have landed; a pushed one that is `bootstrapping` archives once its snapshot installs; a pulled one that is `bootstrapping` with no frame in flight, and a `failed` one, are removed at once and archive nothing. An archival that throws leaves the entry removed all the same and rejects the promise with its error, for the caller to take: the table writes no diagnostic of it. A dispose of a session the table lacks, or whose disposal is already asked for, is a no-op, and its promise settles once the entry is removed and never rejects.
 * - `disposeAll()` ends every entry at once, whatever frames and disposals it holds in flight: a `live` entry is archived as of the frames that have landed and removed, a throw of that archival one `handler_failed` diagnostic, and any other removed. `ensure` and `appear` throw once it has run, and open nothing.
 *
 * The frames of an entry land in the order they were made. A frame is applied the way `prepareHarnessFrame` of its watcher lets it: at once when no point of it waits for a symbol grammar, else after the load of the grammar has ended and with everything of the frame out of sight until then. What follows a landed frame (its diagnostics, the Rate Lamp, the announcement `onChange` makes) follows it, so a later frame or a disposal never overtakes an earlier one.
 *
 * A driver with `advance` is pulled, any other pushed, and both take the one frame path.
 * - A pushed driver is `{ install(snapshotEvents), feed(event), drain() }`, and `readSnapshot(sessionId)` answers the promise of `{ events }`, the session's log so far. `feed(sessionId, event)` of a `bootstrapping` entry queues the event; after the install the queued events reach the driver in order, ahead of its drain, which answers their frames.
 * - A pulled driver is `{ advance({ captureMode, limit }) }`, answering the next frame or null. `pump(sessionId, { limit })` reads one frame and hands `limit` to the driver, as a replay while the entry is `bootstrapping` and live after; a null while `bootstrapping` leaves it so, for a later pump to read again. While a frame is in flight it reads nothing. It answers the promise of the frame in flight, and nothing where none is.
 *
 * `open(session, entry)` answers the opening of the entry: `{ watcher, driver, view }` and the hooks the host takes, `view` holding the fields the live view carries beside the watcher, as they stand at each read, and `entry` reading the entry's `state` and `inflight`, the count of its frames in flight. `openingOf(sessionId)` answers the opening while the table holds the entry. The hooks, each optional:
 * - `received(event)` takes each event fed to an entry that is not closing behind its frames, before its state is looked at.
 * - `arrived(event)` runs on the frame path of a `bootstrapping` or `live` entry, and answers the tag of the frames made from the event.
 * - `snapshotRead(events)` takes the snapshot once it is read, whatever became of the entry.
 * - `beforeInstall(events)` is awaited ahead of the install, handed the snapshot's events and those queued behind it.
 * - `framed(frame, tag)` takes each frame as it is made and answers `{ preparing(), committing(), committed() }`, called before the watcher prepares it, before it commits and once it has; `tag` is undefined for a frame of the install and for a pulled one.
 * - `live()` runs as the entry turns `live`, before its waiters are answered.
 * - `failed(from, diagnostic)` runs as the entry fails from the state `from`.
 *
 * `get(sessionId)` answers `{ state }`, `unobserved` for a session the table lacks, with the watcher and the view's fields for a `live` entry and the diagnostic for a `failed` one; `waitLive(sessionId, signal)` the live view once there is one; `live()` the watchers of the live entries.
 * `onChange(listener)` adds a listener the table calls as `listener(sessionId, { changed })`: once when an entry turns `live`, `changed` whether a frame of its first read changed the reading; each time a later frame lands, `changed` that frame's result; and, `changed` false, when an entry fails and when it is removed. A listener's throw is a `handler_failed` diagnostic.
 * Each non-empty batch of reminders the Rate Lamp commits for an entry is kept on it, unless it was disposed while bootstrapping, as the neutral SW Records of `walletAlertRecordOf` (the epoch each reminder's own trigger sample belongs to, not the epoch a later append finds open), and handed to `onWalletReminders(sessionId, fired)`, until `recordReminders(sessionId, append)` has appended each of them: `append` runs on the records in the order the reminders were committed, a record leaves the entry once its append has returned, and an `append` that throws stops the run with that record and the later ones kept for the next call and its throw propagating. A host whose append answers later takes the records through `append` and hands those known not to be written to `returnReminders(sessionId, records)`, which puts them ahead of the ones committed since. A session the table lacks has none, and takes none back. A reminder not yet appended when the entry is removed, or the process ends, is lost.
 * `diagnosticOf(code, error)` makes each diagnostic the table itself writes, and `writeDiagnostic(sessionId, diagnostic)` writes those and the watcher's own.
 *
 * @param {{ open: (session: { id: string }, entry: { state: string, inflight: number }) => { watcher: object, driver: object, view?: object },
 *   readSnapshot?: (sessionId: string) => Promise<{ events: object[] }>,
 *   diagnosticOf: (code: string, error: unknown) => { code: string, message: string },
 *   writeDiagnostic: (sessionId: string, diagnostic: object) => void,
 *   onWalletReminders?: (sessionId: string, fired: object[]) => void }} options
 */
export function createSessionTable({ open, readSnapshot, diagnosticOf, writeDiagnostic, onWalletReminders }) {
  const entries = new Map();
  const listeners = new Set();
  let closed = false;

  const report = (sessionId, code, error) => writeDiagnostic(sessionId, diagnosticOf(code, error));

  function notify(sessionId, changed) {
    for (const listener of listeners) {
      try { listener(sessionId, { changed }); } catch (error) { report(sessionId, 'handler_failed', error); }
    }
  }

  function writeAll(sessionId, diagnostics) {
    for (const diagnostic of diagnostics) writeDiagnostic(sessionId, diagnostic);
  }

  const liveView = entry => ({ state: 'live', watcher: entry.watcher, ...entry.opening.view });

  function settleWaiters(entry, settle) {
    for (const waiter of entry.waiters) {
      waiter.release();
      settle(waiter);
    }
    entry.waiters.clear();
  }

  function fail(entry, diagnostic) {
    const from = entry.state;
    entry.state = 'failed';
    entry.diagnostic = diagnostic;
    writeDiagnostic(entry.sessionId, diagnostic);
    entry.opening.failed?.(from, diagnostic);
    releaseSession(entry.sessionId);
    settleWaiters(entry, waiter => waiter.reject(new Error(diagnostic.message)));
    notify(entry.sessionId, false);
  }

  // An entry is removed once, whichever continuation reaches this last: the state `removed` is the end of its ownership, which every continuation that waited finds and leaves it by.
  function remove(entry) {
    if (entry.state === 'removed') return;
    entry.state = 'removed';
    entries.delete(entry.sessionId);
    releaseSession(entry.sessionId);
    settleWaiters(entry, waiter => waiter.reject(missingEntry(entry.sessionId)));
    notify(entry.sessionId, false);
    // A disposal whose archival threw has rejected already, which this leaves as it is.
    entry.disposal?.resolve();
  }

  // The entry is still the table's and has not failed: a frame that waited finds it so, or finds nothing left to do.
  const current = entry => entry.state === 'bootstrapping' || entry.state === 'live';

  function turnLive(entry) {
    entry.state = 'live';
    entry.opening.live?.();
    const view = liveView(entry);
    settleWaiters(entry, waiter => waiter.resolve(view));
    notify(entry.sessionId, entry.changed);
  }

  const prepare = (entry, frame, stage) => {
    stage.preparing();
    return entry.watcher.prepareHarnessFrame(frame);
  };

  function landing(prepared, stage) {
    stage.committing();
    const result = prepared.commit();
    stage.committed();
    return result;
  }

  // What follows a frame that has landed: its diagnostics, the Rate Lamp, and the announcement of its result or, for the first frame pulled, the entry turning live.
  function landed(entry, result, announce) {
    writeAll(entry.sessionId, result.diagnostics);
    try {
      const { fired, diagnostics } = advanceRateLampToCurrent(entry.watcher, entry.sessionId, { forcePoll: false });
      writeAll(entry.sessionId, diagnostics);
      if (fired.length > 0 && !entry.disposed) {
        entry.unrecorded.push(...fired.map(walletAlertRecordOf));
        onWalletReminders?.(entry.sessionId, fired);
      }
    } catch (error) {
      report(entry.sessionId, 'handler_failed', error);
    }
    if (announce) {
      notify(entry.sessionId, result.changed);
      return;
    }
    entry.changed ||= result.changed;
    if (entry.pulls && entry.state === 'bootstrapping' && !entry.disposed) turnLive(entry);
  }

  // The rest of a frame that waits for its grammars: it lands, or fails its entry, and the entry's count of frames in flight goes down by it. Never rejects.
  async function finish(entry, prepared, stage, announce) {
    try {
      if (prepared.wait !== null) await prepared.wait;
      if (current(entry)) landed(entry, landing(prepared, stage), announce);
    } catch (error) {
      if (current(entry)) fail(entry, diagnosticOf('frame_application_failed', error));
    } finally {
      entry.inflight -= 1;
    }
  }

  // One frame of the entry, in the order the frames were made. With none in flight it is prepared and, when no point of it waits, committed in the same turn; else it is prepared after the one before it has landed, the watcher taking one frame at a time.
  function submit(entry, frame, announce, tag) {
    const stage = entry.opening.framed?.(frame, tag) ?? NO_STAGE;
    if (entry.inflight === 0) {
      const prepared = prepare(entry, frame, stage);
      if (prepared.wait === null) {
        landed(entry, landing(prepared, stage), announce);
        return;
      }
      entry.inflight = 1;
      entry.tail = finish(entry, prepared, stage, announce);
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
        prepared = prepare(entry, frame, stage);
      } catch (error) {
        entry.inflight -= 1;
        fail(entry, diagnosticOf('frame_application_failed', error));
        return undefined;
      }
      return finish(entry, prepared, stage, announce);
    });
  }

  // The driver cannot be reused after a reducer, sink or application throw, so the entry fails instead of retrying.
  function onFramePath(entry, run) {
    try {
      run();
      return true;
    } catch (error) {
      fail(entry, diagnosticOf('frame_application_failed', error));
      return false;
    }
  }

  // The driver answers null to an event fed before its drain, so the pending events' frames are the drain's alone.
  function install(entry, events) {
    const frames = [entry.driver.install(events)];
    for (const { event } of entry.pending) entry.driver.feed(event);
    entry.pending = [];
    frames.push(...entry.driver.drain());
    for (const frame of frames) submit(entry, frame, false);
  }

  async function installed(entry) {
    for (;;) {
      await entry.tail;
      if (entry.state !== 'bootstrapping') return false;
      if (entry.pending.length === 0 && entry.inflight === 0) return true;
      const fed = entry.pending;
      entry.pending = [];
      for (const { event, tag } of fed) {
        const applied = onFramePath(entry, () => {
          const frame = entry.driver.feed(event);
          if (frame !== null) submit(entry, frame, false, tag);
        });
        if (!applied) return false;
      }
    }
  }

  // Never rejects: an unhandled rejection exits the host.
  async function bootstrap(entry, reading) {
    try {
      let snapshot;
      try {
        snapshot = await reading;
      } catch (error) {
        if (entry.state === 'bootstrapping') fail(entry, diagnosticOf('read_session_rejected', error));
        return;
      }
      entry.opening.snapshotRead?.(snapshot.events);
      if (entry.state !== 'bootstrapping') return;
      await entry.opening.beforeInstall?.([...snapshot.events, ...entry.pending.map(({ event }) => event)]);
      if (entry.state !== 'bootstrapping') return;
      if (!onFramePath(entry, () => install(entry, snapshot.events))) return;
      // An event fed in the turn between `installed` answering true and this resuming is pending again, so the wait ends on a check made in the segment that turns the entry live.
      while (entry.pending.length > 0 || entry.inflight > 0) {
        if (!await installed(entry)) return;
      }
      if (entry.state !== 'bootstrapping') return;
      if (entry.disposed) {
        retire(entry, entry.disposal.reject);
        return;
      }
      turnLive(entry);
    } catch (error) {
      if (current(entry)) fail(entry, diagnosticOf('handler_failed', error));
    } finally {
      if (entry.disposed) remove(entry);
    }
  }

  function ensure(session) {
    if (closed) throw new Error('the watcher table is closed');
    const sessionId = session.id;
    if (entries.has(sessionId)) return;
    const entry = {
      sessionId, state: 'bootstrapping', disposed: false, diagnostic: null, waiters: new Set(), pending: [],
      // The reminders the Rate Lamp committed that no append has taken yet, each as the neutral SW Record its trigger sample states, its epoch the sample's own.
      unrecorded: [],
      // The frames of the entry in flight, the promise of the last of them, whether its disposal waits behind them, and whether a frame of its first read changed the reading.
      inflight: 0, tail: Promise.resolve(), closing: false, changed: false,
      // The resolvers of the entry's disposal, once one has been asked for.
      disposal: null,
    };
    const opening = open(session, {
      get state() { return entry.state; },
      get inflight() { return entry.inflight; },
    });
    Object.assign(entry, { opening, watcher: opening.watcher, driver: opening.driver, pulls: typeof opening.driver.advance === 'function' });
    const reading = entry.pulls ? null : readSnapshot(sessionId);
    entries.set(sessionId, entry);
    if (!entry.pulls) void bootstrap(entry, reading);
  }

  // The session has appeared anew: every entry the table holds for it is stale, since it was built from the persisted log, failed, or is a closing or disposed one that drops the events of the new instance, and the instance's own log may hold events no feed carried, which an entry planted before it never sees. The stale entry ends without archiving, under the state `removed` its continuations find and leave by, and the waiters on it move to the fresh entry; a fresh entry that cannot be planted rejects them with the error that stopped it.
  function appear(session) {
    if (closed) throw new Error('the watcher table is closed');
    const stale = entries.get(session.id);
    if (stale === undefined) {
      ensure(session);
      return;
    }
    if (stale.state === 'bootstrapping' && stale.pending.length > 0) {
      report(session.id, 'revival_dropped_live_events',
        `the revival ended an entry that held ${stale.pending.length} events no frame had applied; the wallet samples and Attribution Records of that stretch may be missing`);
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
    entry.opening.received?.(event);
    if (!current(entry)) return;
    onFramePath(entry, () => {
      const tag = entry.opening.arrived?.(event);
      if (entry.state === 'bootstrapping') {
        entry.pending.push({ event, tag });
        return;
      }
      const frame = entry.driver.feed(event);
      if (frame !== null) submit(entry, frame, true, tag);
    });
  }

  // A read waits for the frame in flight: the read's mode is the entry's state, which that frame may yet change.
  function pump(sessionId, { limit } = {}) {
    const entry = entries.get(sessionId);
    if (entry === undefined || entry.closing || !current(entry)) return undefined;
    if (entry.inflight === 0) {
      onFramePath(entry, () => {
        const frame = entry.driver.advance({ captureMode: entry.state === 'live' ? 'live' : 'replay', limit });
        if (frame !== null) submit(entry, frame, entry.state === 'live');
      });
    }
    return entry.inflight > 0 ? entry.tail : undefined;
  }

  // The archival of the entry's segment, unless the entry has failed, and its removal, even when the archival throws, so no closed session keeps a ledger the write-behind timer retries; `refused` takes the archival's error.
  function retire(entry, refused) {
    if (entry.state === 'removed') return;
    try {
      if (entry.state !== 'failed') writeAll(entry.sessionId, entry.watcher.closeCurrentSegment().diagnostics);
    } catch (error) {
      refused(error);
    } finally {
      remove(entry);
    }
  }

  // Behind the frames in flight, so the segment archives what they landed.
  function retireBehind(entry) {
    entry.closing = true;
    entry.tail = entry.tail.then(() => retire(entry, entry.disposal.reject));
  }

  function dispose(sessionId) {
    const entry = entries.get(sessionId);
    if (entry === undefined) return Promise.resolve();
    // A repeat settles once the entry is removed; the caller of the first alone takes a failure.
    if (entry.disposal !== null) return entry.disposal.promise.catch(() => {});
    entry.disposal = Promise.withResolvers();
    const { promise, reject } = entry.disposal;
    if (entry.state === 'bootstrapping') {
      entry.disposed = true;
      // A pushed entry's snapshot read settles, and its bootstrap archives it then; a pulled entry with no frame in flight has no read to wait for.
      if (entry.pulls) {
        if (entry.inflight > 0) retireBehind(entry);
        else remove(entry);
      }
    } else if (entry.state === 'live' && entry.inflight > 0) {
      retireBehind(entry);
    } else {
      retire(entry, reject);
    }
    return promise;
  }

  // The end of every entry while the store is open: a live one archives as of the frames that have landed, whatever it still holds in flight, and every continuation that waited finds its entry removed.
  function disposeAll() {
    closed = true;
    for (const entry of [...entries.values()]) {
      if (entry.state === 'live') retire(entry, error => report(entry.sessionId, 'handler_failed', error));
      else remove(entry);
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

  const openingOf = sessionId => entries.get(sessionId)?.opening;

  function recordReminders(sessionId, append) {
    const entry = entries.get(sessionId);
    if (entry === undefined) return;
    while (entry.unrecorded.length > 0) {
      append(entry.unrecorded[0]);
      entry.unrecorded.shift();
    }
  }

  function returnReminders(sessionId, records) {
    entries.get(sessionId)?.unrecorded.unshift(...records);
  }

  return { ensure, appear, feed, pump, dispose, disposeAll, get, waitLive, live, onChange, openingOf, recordReminders, returnReminders };
}
