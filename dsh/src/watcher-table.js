// dsh/src/watcher-table.js — one `SessionWatcher` per DSH session: the session table (`lib/session-table.js`) over DSH's composition and Source driver, with what DSH alone keeps of a session (its event index and handoff log, route lifetimes, model names, inner seals and surface trace).
// It knows no Cordis: the host hands it each session, event and disposal, and reads its entries.
// Its diagnostics leave through one stderr line, `writeDiagnostic`, which the host's own catches share.
import { createDshSourceDriver } from '../../lib/harness/dsh/source-driver.js';
import { createSurfaceFacts } from '../../lib/harness/dsh/surface-facts.js';
import { eventFactOf } from '../../lib/harness/dsh/event-facts.js';
import { createHandoffLog, handoffViewOf } from '../../lib/harness/dsh/handoff-view.js';
import { createSessionTable } from '../../lib/session-table.js';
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

const PASS_THROUGH_NAMES = {
  warm: () => Promise.resolve([]),
  pairsOf: () => [],
  mapEvent: event => event,
};

/**
 * DSH's watcher table: the session table over pushed DSH Source drivers, which `feed` hands each live event, with what DSH alone keeps of a session. The states, the verbs, the frame order, `onChange` and the wallet reminders are the session table's (`lib/session-table.js`); `appear` is the session's `session/created`, whose instance's log holds the end-seed a revived session's constructor appends and no `session/event` published.
 * `cacheTtlFor(route)` maps the route of an `assistant/message` to the cache lifetime its entry's model policy prices under; each frame is applied under the lifetime of the route its own event declared, which the entry's `cacheTtl` takes when the frame lands and no earlier.
 * `innerModeOn(sessionId)` answers whether the session's inner mode is on (`inner-mode.js`), read at every frame the entry's driver makes, so it holds from the session's first call. A session that answers true has the calls its Source qualifies on its frames (`qualifyCalls` of `createDshSourceDriver`), so its Rate Lamp budget counts that prefix and nothing pending; one that answers false, or nothing, is an ordinary session whose budget counts every call.
 * `modelNames` is a `createModelNames` result, a pass-through when absent: each `request/header` fed warms its pair without the feed awaiting it; a snapshot installs once every pair named by its events and by the events fed before it arrived has settled once; and every event reaches the driver through `mapEvent`, so an `assistant/message` or a load message whose pair has a name by then carries it.
 * Each entry also keeps the `seq → eventFactOf` Map of its session's raw events, the index the inner-seal trigger reads (`innerSource`) and the auxiliary call reads for the request header it sends (`headerSeqIn`), apart from the measurement: `feed` adds an event before it looks at the entry's state, so a failed or bootstrapping entry still takes the facts, and the snapshot's events merge in before the model-name warm-up, which alone makes `eventFacts(sessionId)` answer the Map, `null` for an unobserved session, one whose snapshot was rejected (no retry until a disposed entry is built again) and one not yet merged. Disposal drops the Map with the entry.
 * Beside the Map each entry keeps the log of the Observations of the same events (`createHandoffLog`), added at the same two points, so it is read exactly where the Map is: `handoffView(session)` answers the handoff view of the session at this moment (`handoffViewOf`: the log, `session.surface.nodes`, `session.isOwnSeq` and the table's `deliveredOf`), and null where `eventFacts` answers null. It reads no frame, measurement or surface view of the entry, so it is answered while the entry bootstraps past its merge and after the entry has failed. `deliveredOf(token)` is the host's reader of the Store: whether the handoff `token` names is delivered, null where it has no row of it; a table given none answers null.
 * `surfaceBefore(sessionId, seq)` reads the session's log once through `readSession` and answers the view the entry's composition `surfaceAt` gives of the events ahead of `seq`, in every state of the entry's measurement and a view that may be unknown (`known` false), and null when the entry is gone once the log has been read; a read that fails rejects. The entry's composition is the one that builds it, with the `surfaceKit` its driver translates the live log through, so the cut reads as the live view read there.
 * The table hands the two readers to `compose`: `syncTo` is `handoffView`, which reads the session handed in as the checkpoint, and `surfaceBefore` the Surface Projection of the log ahead of a seq, the one of the two bound to the entry's session id at assembly; the composition gives them to its watcher, and the handoff the watcher prepares reads the checkpoint it is called at, and the cut of a pause, through them.
 * `surfaceView(sessionId)` answers the view the entry's watcher last committed (`SessionWatcher.surfaceView`) for an entry that is `live`, has no frame in flight and holds a known view, and null for any other entry or session: a frame that waits for its grammar is out of sight until it lands, so a reader of the table is answered nothing meanwhile, where the watcher's own `surfaceView()` already answers the view committed before it.
 * `surfaceTrace` (SW_SURFACE_TRACE_V1, temporary) turns on the probe of `surface-trace.js`: a line for each thing that retires an entry's surface view or fails the entry, and for the entry's creation and its turning live, which tell a view read while the entry warms up from one that was retired; off, the table writes nothing more.
 * `surfaceKit` is `{ foldSurface, projections }`, the host's surface fold and the message projections it folds with (`createSurfaceFacts`): each entry's driver takes the surface facts of its own log through a translation built over it, so the frames carry them. A table with none states none, and every view it reads is known.
 * `epochProgress(sessionId)` answers `{ watcher, epoch, calls, seals }` for an entry that is `live` and null for any other state or session: the entry's watcher beside how far its Source's open epoch has come (`progress` of the driver), as of the last frame that landed while one waits, and the `seals` the open epoch has taken, in order. It reads what the fold has taken and waits for nothing.
 * A seal is a `rewind` frame, a carrier that changed a batch. Once it has landed it is recorded as `{ calls, before, after }`: `calls` the main calls the driver had taken when the frame was made, which a seal never lowers, and `before` what `sealReading` read of the watcher as the frame was prepared, which is once the frames ahead of it have landed, `after` what it read as the frame had landed, each null where none could be taken. A reading that throws is one `seal_reading_failed` line and the frame goes on. The two moments are the only ones at which the watcher shows the state on either side of a seal; a new epoch drops the seals of the one before.
 *
 * @param {{ compose: (options: { sessionId: string, cwd: string|null, cacheTtl: () => string|null, syncTo: Function, surfaceBefore: Function }) =>
 *   { watcher: object, dialogueSource: object, dialogueProjection: object, surfaceAt: (events: object[]) => object },
 *   readSession: (sessionId: string) => Promise<{ events: object[] }>,
 *   cacheTtlFor?: (route: string|undefined) => string|null, deliveredOf?: (token: string) => (boolean|null),
 *   innerModeOn?: (sessionId: string) => boolean, onWalletReminders?: (sessionId: string, fired: object[]) => void,
 *   modelNames?: { warm: (pairs: object[]) => Promise<unknown>, pairsOf: (events: object[]) => object[],
 *     mapEvent: (event: object) => object },
 *   surfaceKit?: { foldSurface: (events: object[], projections: object[]) => { nodes: number[] }, projections: object[] },
 *   sealReading?: (watcher: object) => (object|null), surfaceTrace?: boolean }} options
 */
export function createWatcherTable({
  compose, readSession, cacheTtlFor = () => null, deliveredOf = () => null, innerModeOn = () => false, modelNames = PASS_THROUGH_NAMES, onWalletReminders, surfaceKit, sealReading = () => null, surfaceTrace = false,
}) {
  const table = createSessionTable({ open, readSnapshot: readSession, diagnosticOf: hostDiagnostic, writeDiagnostic, onWalletReminders });
  const mapped = event => modelNames.mapEvent(event);

  // The reading of the entry's watcher on one side of a seal's frame, null where none can be taken: a failed reading is one line and costs that seal its reading, never the frame.
  function sealReadingOf(sessionId, watcher) {
    try {
      return sealReading(watcher);
    } catch (error) {
      writeDiagnostic(sessionId, hostDiagnostic('seal_reading_failed', error));
      return null;
    }
  }

  // The seal a `rewind` frame makes, the readings on its two sides still to be taken; null for any other frame.
  const sealOf = (frame, progress) => (frame.transition === 'rewind' ? { epoch: progress.epoch, calls: progress.calls, before: null, after: null } : null);

  // The entry's opening, which also holds what DSH alone keeps of the entry.
  function open(session, entry) {
    const sessionId = session.id;
    const facts = new Map();
    const handoffLog = createHandoffLog();
    // The seals that have landed, in order, each of the epoch it was made in (`sealOf`); `epochProgress` answers those of the open one.
    const seals = [];
    // The fields of the live view. `cacheTtl` is the lifetime the composition prices by and the readers see, moved as each frame lands.
    const view = { cwd: session.header.cwd, cacheTtl: null };
    // `routeTtl` is the lifetime the route of the latest `assistant/message` the entry has seen declares, `installTtl` that of the route the snapshot ends in, under which the frames of its install land.
    const held = { entry, view, facts, handoffLog, seals, sourceReady: false, routeTtl: null, installTtl: null, committedProgress: null };
    // SW_SURFACE_TRACE_V1
    const trace = surfaceTrace ? createSurfaceTrace({
      emit: text => writeDiagnostic(sessionId, hostDiagnostic('surface_trace', text)), progressOf: () => held.source?.progress() ?? null,
    }) : undefined;
    trace?.created(sessionId); // SW_SURFACE_TRACE_V1
    const { watcher, dialogueSource, dialogueProjection, surfaceAt } = compose({
      sessionId, cwd: view.cwd, cacheTtl: () => view.cacheTtl, syncTo: handoffView, surfaceBefore: seq => surfaceBefore(sessionId, seq),
      onSurface: trace === undefined ? undefined : event => { // SW_SURFACE_TRACE_V1
        if (event.state === 'down') trace.down(sessionId, event, () => ({ entryState: entry.state, inflight: entry.inflight }));
        else trace.restored(sessionId);
      },
    });
    Object.assign(view, { dialogueSource, dialogueProjection });
    const source = createDshSourceDriver({
      sessionId, onDiagnostics: diagnostics => { for (const diagnostic of diagnostics) writeDiagnostic(sessionId, diagnostic); }, qualifyCalls: () => innerModeOn(sessionId),
      surface: surfaceKit === undefined ? undefined : createSurfaceFacts(trace === undefined ? surfaceKit : { ...surfaceKit, onFold: outcome => trace.fold(sessionId, outcome) }), // SW_SURFACE_TRACE_V1
    });

    // A malformed `assistant/message` is the reducer's to report, so reading its route never throws.
    function noteRoute(event) {
      if (event.type === 'assistant/message') held.routeTtl = cacheTtlFor(event.data?.message?.source?.provider);
    }

    return Object.assign(held, {
      watcher,
      surfaceAt,
      source,
      driver: {
        install(events) {
          const lastCall = events.findLast(event => event.type === 'assistant/message');
          if (lastCall !== undefined) noteRoute(lastCall);
          held.installTtl = held.routeTtl;
          return source.install(events.map(mapped));
        },
        feed: event => source.feed(mapped(event)),
        drain: () => source.drain(),
      },
      received(event) {
        facts.set(event.seq, eventFactOf(event));
        handoffLog.push(event);
      },
      arrived(event) {
        // `warm` settles through `allSettled`, so the promise left unawaited never rejects (test/dsh.host.watcher-table.test.js `a rejected warm-up never fails the entry`).
        if (event.type === 'request/header') void modelNames.warm(modelNames.pairsOf([event]));
        noteRoute(event);
        return held.routeTtl;
      },
      snapshotRead(events) {
        for (const event of events) {
          facts.set(event.seq, eventFactOf(event));
          handoffLog.push(event);
        }
        held.sourceReady = true;
        trace?.sourceReady(); // SW_SURFACE_TRACE_V1
      },
      beforeInstall: events => modelNames.warm(modelNames.pairsOf(events)),
      // A frame lands under the lifetime of its own route, one of the install under the snapshot's, and a seal is recorded as it lands.
      framed(frame, ttl = held.installTtl) {
        const progress = source.progress();
        const seal = sealOf(frame, progress);
        return {
          preparing() {
            if (seal !== null) seal.before = sealReadingOf(sessionId, watcher);
          },
          committing() {
            view.cacheTtl = ttl;
          },
          committed() {
            if (seal !== null) {
              seal.after = sealReadingOf(sessionId, watcher);
              seals.push(seal);
            }
            held.committedProgress = progress;
          },
        };
      },
      live() {
        held.committedProgress = source.progress();
        trace?.live(sessionId); // SW_SURFACE_TRACE_V1
      },
      failed(from, diagnostic) {
        trace?.failed(sessionId, from, diagnostic); // SW_SURFACE_TRACE_V1
      },
    });
  }

  function eventFacts(sessionId) {
    const held = table.openingOf(sessionId);
    return held?.sourceReady ? held.facts : null;
  }

  // The handoff view of `session`, read where the source index is: the entry's log with the surface's order and the own boundary of the session handed in, which is the one the caller's step stands on. It borrows the native checkpoint the entry has merged and is not guaranteed readable inside an arbitrary synchronous callback, such as the one that publishes a batch's members, where the surface may stand ahead of the log.
  function handoffView(session) {
    const held = table.openingOf(session.id);
    if (!held?.sourceReady) return null;
    return handoffViewOf({ log: held.handoffLog, nodes: session.surface.nodes, isOwnSeq: seq => session.isOwnSeq(seq), sessionId: session.id, delivered: deliveredOf });
  }

  // The composition's own view of a log prefix, bound to the session's store and tree, apart from the measurement's state.
  async function surfaceBefore(sessionId, seq) {
    const { events } = await readSession(sessionId);
    const held = table.openingOf(sessionId);
    return held === undefined ? null : held.surfaceAt(events.filter(event => event.seq < seq));
  }

  // The watcher's committed view, read and never written, for a live entry with no frame in flight: the entry is the one reader that is answered nothing while a frame waits, because the frame's own state is not yet in the view it would be answered.
  function surfaceView(sessionId) {
    const held = table.openingOf(sessionId);
    if (held?.entry.state !== 'live' || held.entry.inflight > 0) return null;
    const view = held.watcher.surfaceView();
    return view.known ? view : null;
  }

  function epochProgress(sessionId) {
    const held = table.openingOf(sessionId);
    if (held?.entry.state !== 'live') return null;
    const progress = held.entry.inflight > 0 ? held.committedProgress : held.source.progress();
    const seals = held.seals.filter(({ epoch }) => epoch === progress.epoch).map(({ calls, before, after }) => ({ calls, before, after }));
    return { watcher: held.watcher, ...progress, seals };
  }

  // Unlike `epochProgress`, the gate's display count does not depend on a measurement frame having landed.
  function sourceCalls(sessionId) {
    const held = table.openingOf(sessionId);
    return held?.entry.state === 'live' ? held.source.progress().calls : undefined;
  }

  const { ensure, appear, feed, dispose, disposeAll, get, waitLive, live, onChange, recordReminders } = table;
  return { ensure, appear, feed, dispose, disposeAll, get, waitLive, live, onChange, eventFacts, handoffView, surfaceBefore, surfaceView, epochProgress, sourceCalls, recordReminders };
}
