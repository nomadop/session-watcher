// SW_SURFACE_TRACE_V1 — a temporary probe on what retires a session's surface view, removable as one unit: this file, the lines marked SW_SURFACE_TRACE_V1 in `lib/session-watcher.js`, `lib/harness/dsh/surface-facts.js`, `watcher-table.js`, `composition.js`, `host.js` and `index.js`, and their cases.
// It is off unless the process environment sets `SW_SURFACE_TRACE_V1=1` when the plugin mounts (`dsh/src/index.js` reads it once). It writes each line through `emit`; whatever it does to make a line, the reading of an error included, is guarded, so a line that cannot be made is not written and nothing it handles changes.
export const SURFACE_TRACE_ENV = 'SW_SURFACE_TRACE_V1';
export const SURFACE_TRACE_MARKER = 'SW_SURFACE_TRACE_V1';
const STACK_FRAMES = 4;

const squash = text => String(text).replace(/\s+/g, ' ').trim();
const messageOf = error => (error instanceof Error ? error.message : String(error));
// The message and the first frames of the stack, each squashed to one line.
const stackHeadOf = error => (error instanceof Error && typeof error.stack === 'string'
  ? squash(error.stack.split('\n').filter(line => /^\s+at /.test(line)).slice(0, STACK_FRAMES).join(' | '))
  : null);

/**
 * The probe of one session's entry. `emit(text)` writes one stderr line; `progressOf()` answers the entry's frame identity `{ epoch, calls }`, or null where there is none yet; `now` is the wall clock.
 * `created`, `sourceReady` and `live` take the entry's moves while it warms up, `down` and `restored` what the watcher's `onSurface` tells, `fold` what each fold of the surface facts came to, `failed` what `fail` of the table settles.
 */
export function createSurfaceTrace({ emit, progressOf = () => null, now = () => Date.now() }) {
  let createdAt = null;
  let sourceReadyAt = null;
  let downAt = null;
  let unknown = false;
  // Every method is guarded whole, its arguments read inside: a probe never changes what the host does.
  const guarded = body => (...args) => {
    try { body(...args); } catch { /* the line is not written */ }
  };
  const write = (sessionId, fields, ts = now()) => emit(`${SURFACE_TRACE_MARKER} ${JSON.stringify({ id: sessionId, ...fields, ts })}`);
  const progress = () => { try { return progressOf(); } catch { return null; } };
  return {
    created: guarded((sessionId) => {
      createdAt = now();
      write(sessionId, { event: 'entry-created' }, createdAt);
    }),
    sourceReady: guarded(() => { sourceReadyAt = now(); }),
    live: guarded((sessionId) => {
      write(sessionId, { event: 'entry-live', from: 'bootstrapping', createdAt, sourceReadyAt });
    }),
    down: guarded((sessionId, { site, transition, error }, sample) => {
      downAt = now();
      write(sessionId, { event: 'surface-down', site, transition, error: messageOf(error), stack: stackHeadOf(error), frame: progress(), ...sample() });
    }),
    restored: guarded((sessionId) => {
      const at = downAt;
      downAt = null;
      write(sessionId, { event: 'surface-restored', downFor: at === null ? null : now() - at });
    }),
    failed: guarded((sessionId, from, { code, message }) => {
      write(sessionId, { event: 'entry-failed', from, code, message });
    }),
    // One line for a run of unknown facts of the same entry, the latch cleared by a fact that is known.
    fold: guarded((sessionId, outcome) => {
      if (!outcome.unknown) {
        unknown = false;
        return;
      }
      if (unknown) return;
      unknown = true;
      write(sessionId, { event: 'surface-down', site: outcome.phase, at: outcome.at, error: messageOf(outcome.error), stack: stackHeadOf(outcome.error), frame: progress() });
    }),
  };
}
