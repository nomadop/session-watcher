// lib/harness/claude-code/session-binding.js — Claude Code's adapter to the Session Table (`CONTEXT.md` Session Table): the one session this
// process is bound to, opened over the Source its transcript is located at, and the one queue its switches go through. A switch of sessions
// is `dispose` of the bound one then `ensure` of the next, never a watcher carried across, so what a session reads is decided by its own log
// and what the Store keeps under its id. The owner of `owner.js`, the MCP owner of `index.js` and the standalone entry all switch through
// `bind`, each with its own composition of a watcher. A binding given a reader of deliveries also keeps the log of each session's handoff view
// (`handoff-view.js`), fed with each frame the watcher commits, so the view and the watcher stand at the same point.

import { createSessionTable } from '../../session-table.js';
import { createHandoffLog, handoffViewOf } from './handoff-view.js';
import { createClaudeCodeSourceDriver } from './source-driver.js';
import { locateTranscript } from './transcript-locator.js';

/**
 * The binding of one process over its own session table.
 *
 * `compose(session)` answers the watcher of `{ id, sourceLocator }`. Its driver reads `sourceLocator` and, when that does not open, the path
 * `locate(sessionId)` answers, which is the transcript of the id under `projectsRoot`, none without one. `writeDiagnostics` takes the
 * diagnostics of the frames and of the table. With `delivered(token)`, the reader of whether the handoff `token` names is delivered, the
 * session composed also carries `handoffView()`, its handoff view as of the last committed frame, null before the first.
 *
 * - `start(sessionId, sourceLocator)` opens the first session and reads its Source once. It answers a promise where that frame waits for a
 *   grammar, else nothing, and throws (or rejects) with the cause of a frame that cannot be applied, which no `onFailure` listener is told of.
 * - `bind(sessionId, { transcriptPath, requireTranscript, acquire, release })` switches to `sessionId`. Switches run one at a time in the order
 *   asked for, so each samples the session the one before it actually bound. In one of them: a session already bound answers `{ ok: true, noop: true }`;
 *   the transcript is `transcriptPath`, taken as given whether or not it opens yet, else the one located under the id, and with neither and
 *   `requireTranscript` the answer is `{ ok: false, error: 'transcript_not_found' }` with nothing changed; else `acquire(sessionId)` is awaited,
 *   the bound session is disposed, the new one opened and read once (a Source not readable yet leaves it `bootstrapping`, for `pump`), it becomes
 *   the bound one, the `onBound` listener runs, `release(previousSessionId)` is called, and the answer is
 *   `{ ok: true, old_session_id, new_session_id }` with what the listener added. `acquire` and `release` are the caller's lock of each session.
 *   A switch that rejects is the binding's last: the `onFailure` listener is told of it, and every switch asked for after it rejects with its
 *   error without running.
 * - `onChange(listener)` takes each change of the bound session (`listener({ changed })`); `onBound(listener)` each switch, inside it, answering the
 *   fields the reply gains; `onFailure(listener)` each failure that leaves the owner unable to go on, the failure of a later frame included, and
 *   can be told of one more than once.
 * - `current()` is the bound `{ sessionId, watcher, driver }`, with `handoffView` where the binding keeps one, `state()` its entry's state,
 *   `pump()` one read of its Source (`table.pump`), `switching()` whether a switch runs, `busy()` whether a switch runs or a frame of the bound
 *   session waits, `recordReminders(append)` and `returnReminders(records)` the table's over the bound session, `locate(sessionId)` the transcript
 *   located under an id, and `disposeAll()` the table's.
 */
export function createSessionBinding({
  compose,
  projectsRoot = null,
  locate = projectsRoot === null ? () => null : sessionId => locateTranscript(projectsRoot, sessionId),
  createSourceDriver = createClaudeCodeSourceDriver,
  writeDiagnostics,
  delivered = null,
}) {
  let bound = null;
  let switches = Promise.resolve();
  let switching = 0;
  let boundListener = () => ({});
  let failureListener = () => {};

  // On a later turn of the event loop, so an answer to the call that met the failure goes out first.
  const reportFailure = (error) => { setImmediate(() => failureListener(error)); };

  // The handoff view's log of one session: `handoffView` reads it, and `framed` feeds it each frame once the watcher has taken it.
  function handoffLogOf(sessionId) {
    const log = createHandoffLog();
    return {
      handoffView: () => handoffViewOf({ log, sessionId, delivered }),
      framed: frame => ({ preparing() {}, committing() {}, committed: () => log.take(frame) }),
    };
  }

  const table = createSessionTable({
    open: (session, entry) => {
      const handoff = delivered === null ? {} : handoffLogOf(session.id);
      const watcher = compose({ ...session, handoffView: handoff.handoffView });
      const driver = createSourceDriver({ sourceLocator: session.sourceLocator, locate: () => locate(session.id) });
      const opening = {
        sessionId: session.id, watcher, driver, entry, view: { driver }, failure: null, starting: false, ...handoff,
        failed: (_from, diagnostic) => {
          opening.failure = diagnostic.cause;
          if (!opening.starting) reportFailure(diagnostic.cause);
        },
      };
      return opening;
    },
    diagnosticOf: (code, error) => ({ scope: 'session-binding', code, message: error?.message ?? String(error), cause: error }),
    writeDiagnostic: (_sessionId, diagnostic) => writeDiagnostics([diagnostic]),
  });

  function openEntry(sessionId, sourceLocator) {
    table.ensure({ id: sessionId, sourceLocator });
    return table.openingOf(sessionId);
  }

  const failureOf = opening => (table.get(opening.sessionId).state === 'failed' ? opening.failure : null);

  function start(sessionId, sourceLocator) {
    const opening = openEntry(sessionId, sourceLocator);
    bound = opening;
    opening.starting = true;
    const settle = () => {
      opening.starting = false;
      const failure = failureOf(opening);
      if (failure !== null) throw failure;
    };
    const landing = table.pump(sessionId);
    if (landing !== undefined) return landing.then(settle);
    return settle();
  }

  async function switchTo(sessionId, { transcriptPath = null, requireTranscript = false, acquire, release }) {
    const previous = bound.sessionId;
    if (sessionId === previous) return { ok: true, noop: true };
    const sourceLocator = transcriptPath || locate(sessionId);
    if (sourceLocator === null && requireTranscript) return { ok: false, error: 'transcript_not_found' };
    await acquire?.(sessionId);
    await table.dispose(previous);
    const opening = openEntry(sessionId, sourceLocator);
    await table.pump(sessionId);
    const failure = failureOf(opening);
    if (failure !== null) throw failure;
    bound = opening;
    const added = boundListener();
    release?.(previous);
    return { ok: true, old_session_id: previous, new_session_id: sessionId, ...added };
  }

  function bind(sessionId, options = {}) {
    switching += 1;
    const run = switches.then(() => switchTo(sessionId, options)).finally(() => { switching -= 1; });
    // A rejection stays in the queue, so no later switch starts from a binding left half switched.
    switches = run;
    run.catch(reportFailure);
    return run;
  }

  return {
    start,
    bind,
    locate,
    current: () => bound,
    state: () => table.get(bound.sessionId).state,
    pump: () => table.pump(bound.sessionId),
    switching: () => switching > 0,
    busy: () => switching > 0 || bound.entry.inflight > 0,
    recordReminders: append => table.recordReminders(bound.sessionId, append),
    returnReminders: records => table.returnReminders(bound.sessionId, records),
    disposeAll: () => table.disposeAll(),
    onChange: listener => table.onChange((sessionId, change) => { if (sessionId === bound?.sessionId) listener(change); }),
    onBound: (listener) => { boundListener = listener; },
    onFailure: (listener) => { failureListener = listener; },
  };
}
