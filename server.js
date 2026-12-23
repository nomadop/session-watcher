// node:sqlite (DatabaseSync) requires Node >=22.16.0.
const [_major, _minor] = process.versions.node.split('.').map(Number);
if (_major < 22 || (_major === 22 && _minor < 16)) { console.error('Session Watcher requires Node >=22.16.0 (node:sqlite)'); process.exit(1); }
import express from 'express';
import { createServer as createHttpServer } from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join, resolve, basename, extname, isAbsolute, normalize } from 'node:path';
import { readdirSync, statSync, readFileSync, mkdirSync, unlinkSync, openSync, writeSync, closeSync, writeFileSync, appendFileSync, rmSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { SessionWatcher } from './lib/session-watcher.js';
import { createMeasurementEngine } from './lib/measurement/engine.js';
import { createSessionBinding } from './lib/harness/claude-code/session-binding.js';
import { locateTranscript, projectsRootOf } from './lib/harness/claude-code/transcript-locator.js';
import { safeSessionId } from './lib/owner-lock.js';
import { createClaudeCodeMeasurementProjection } from './lib/harness/claude-code/measurement-projection.js';
import { claudeCodeToolEvidenceProfile } from './lib/harness/claude-code/tool-evidence-profile.js';
import { createNodeWorkingTree } from './lib/working-tree.js';
import { createResourceAttribution } from './lib/resource-attribution.js';
import { createToolEvidenceInterpreter } from './lib/tool-evidence.js';
import { createSurfaceProjection } from './lib/surface-projection.js';
import { isFactObservation, SW_RECORD } from './lib/handoff-facts.js';
import { createFileValues } from './lib/file-valuation.js';
import { readableTextOf } from './lib/working-tree-text.js';
import { resolveClaudeCodeCacheTtl } from './lib/harness/claude-code/cache-ttl.js';
import { getLiveLedger, flushAll, getDebugCounters, isEnospcPaused } from './lib/rate-lamp-manager.js';
import {
  statusWire, statusWireWithLedger, bucketsPayload, pricingResponse, loadedHandoffPayload, isScoreMap, INVALID_SCORES_MESSAGE, scoreRejection,
  heldFilePayload, INVALID_BUCKET_FILE_MESSAGE, NOT_HELD_MESSAGE, SURFACE_UNAVAILABLE_MESSAGE, STALE_SESSION_MESSAGE,
} from './lib/wire.js';
import {
  IDLE_HEARTBEAT_MS, ATTRIBUTION_LIMITS, WORKING_TREE_CACHE_ENTRIES, WORKING_TREE_CACHE_CHARS, CHECKPOINT_WAIT_MS, CHECKPOINT_RETRY_MS,
} from './lib/constants.js';
import { resolveProjectKey } from './lib/project-key.js';
import { initStore, closeStoreGlobal, getStore } from './lib/store.js';
import { cleanupLegacyJson, defaultBaseDir } from './lib/legacy-cleanup.js';
import { modelPolicyFor } from './lib/model-policy.js';
import {
  loadPricingOverride, savePricingOverride, deletePricingOverride, effectiveModelPolicyFor, validatePricingInput, sanitizePresetId, NO_MODEL_MESSAGE,
} from './lib/pricing-store.js';
import { sweepStaleState, sweepStalePortFiles, sweepStaleTurnNotes } from './lib/state-reaper.js';
import {
  formatLine,
} from './lib/statusline-format.js';
import { replaySessionTelemetry } from './lib/harness/claude-code/carry-sweep.js';
import { createHandoffComposition, unknownPrepareParameters, unknownPrepareReply } from './lib/handoff.js';
import { PLUGIN_VERSION } from './lib/version.js';
import { fromHandoff, forLoadedHandoff } from './lib/lineage.js';
import { createTurnReadService } from './lib/turn-read-service.js';
import { parseLineagePositions, selectLineagePositions } from './lib/lineage-headlines.js';
import { buildLoadPage } from './lib/history-notes.js';
import { buildTurnBrowse, lineageHeadlines } from './lib/turn-browse.js';
import { createClaudeCodeDialogueSource } from './lib/harness/claude-code/dialogue-source.js';
import { createClaudeCodeDialogueProjection } from './lib/harness/claude-code/history-turn-rules.js';
import { TURN_NOTICE } from './lib/harness/claude-code/turn-recovery.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

export { safeSessionId };

export const PORT_DIR = process.env.SW_STATE_DIR || join(homedir(), '.session-watcher');
// Discovery file is scoped by session_id (NOT a single global file, NOT project-hash):
// server↔transcript is 1:1, and session_id is the finest key — it also disambiguates two
// windows open on the SAME project (which a project-path hash would still collide).
// The sid goes through safeSessionId so every sid→path writer (this port-discovery file, gate-store's and
// rate-lamp-store's pathFor) agrees — a `/` or `..` in the sid can no longer escape PORT_DIR.
// Defense-in-depth: the sid is a harness UUID in practice.
export const stateFileFor = (sessionId) => join(PORT_DIR, `${safeSessionId(sessionId || 'default')}.json`);

// Atomic exclusive create: O_CREAT|O_EXCL. Throws EEXIST if a sibling already owns this sid's state file,
// which is the single-instance guard for a `node server.js` launch. shutdown() removes the record (`removeDiscovery`),
// so a clean restart re-creates freely; a crash leaves it behind, and the EEXIST exit names the file to delete.
export function writeStateFileExclusive(path, record) {
  const fd = openSync(path, 'wx');
  try {
    writeSync(fd, JSON.stringify(record));
  } finally {
    closeSync(fd);
  }
}

// Re-exported from lib/statusline-format.js, which owns the layout, so existing test imports from server.js
// continue to resolve.
export { formatLine };

// Resolve the newest .jsonl. If given a directory, search RECURSIVELY — CC transcripts live at
// projects/<encoded-cwd>/<session>.jsonl, so a non-recursive readdir on the projects/ root finds
// nothing (verified on real fixtures: 0 at root, 203 nested one level down).
export function resolveJsonl(target) {
  let targetStat;
  try { targetStat = statSync(target); } catch { return target; } // vanished/unstattable → as-is
  if (!targetStat.isDirectory()) return target;
  const found = [];
  const walk = (dir, depth) => {
    if (depth > 3) return;
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) walk(p, depth + 1);
      else if (e.name.endsWith('.jsonl')) found.push(p);
    }
  };
  try { walk(target, 0); } catch { /* permission etc. */ }
  // #8: Schwartzian transform — stat each path ONCE (was ~2·N·log₂N statSync calls inside sort;
  // a 203-file dir cited ~3100). A file that vanishes / a broken symlink between walk() and stat
  // yields mtime=-Infinity (sorts to oldest) and is skipped, so a disappearing transcript can NEVER
  // throw out of startup (pre-fix statSync sat OUTSIDE the try/catch → uncaught → server died before
  // writing its port/state file). Newest surviving .jsonl wins; original target if none survive.
  const decorated = found.map((p) => {
    let mtime = -Infinity;
    try { mtime = statSync(p).mtimeMs; } catch { /* vanished/broken symlink → treat as oldest */ }
    return { p, mtime };
  }).filter((d) => d.mtime !== -Infinity);
  decorated.sort((a, b) => b.mtime - a.mtime);
  return decorated.length ? decorated[0].p : target;
}

// v2.2-C5b: module-level test clock override for the adaptive idle gate (A20 seam).
// Set via _setServerTestClock(ms); null = use real performance.now().
let _globalTestClockMono = null;

// Idle auto-shutdown: server exits after IDLE_SHUTDOWN_MS with no HTTP requests and no SSE clients.
// 24h default — HTTP requests come from the Dashboard and the MCP tools, so long gaps between them are normal;
// a shorter TTL (10min, 2h) caused mid-session "no port file" on active sessions.
// Fix #9: use Number.isFinite guard instead of `||` — `||` treats 0 as falsy, so SW_IDLE_TTL_MS=0
// (disable idle shutdown) would be ignored and the 24h default would silently apply.
const _idleEnv = Number(process.env.SW_IDLE_TTL_MS);
export const IDLE_SHUTDOWN_MS = Number.isFinite(_idleEnv) ? _idleEnv : 24 * 60 * 60 * 1000;
// profile_snapshot write throttle (30s). The snapshot only needs to be current at session end
// (GC archival reads it days later); 30s max staleness on crash is acceptable.
export const SNAPSHOT_THROTTLE_MS = 30_000;

// Pure function for testability: returns true if the server should shut down due to idleness.
export function shouldIdleShutdown({ sseClientsSize, lastRequestMono, now }) {
  return sseClientsSize === 0 && (now - lastRequestMono) > IDLE_SHUTDOWN_MS;
}

// ── Composition root ─────────────────────────────────────────────────────────
// One Node tree for every composition of the process: it holds the Claude Code path namespace, where `~` is the
// user's home directory, and a bounded cache of file text. The base a relative path resolves against comes with each
// call, so the sessions' project roots need no tree of their own.
let sharedWorkingTree = null;

export function nodeWorkingTree() {
  sharedWorkingTree ??= createNodeWorkingTree({
    path: { isAbsolute, resolve, normalize },
    homeDir: homedir(),
    cacheEntries: WORKING_TREE_CACHE_ENTRIES,
    cacheChars: WORKING_TREE_CACHE_CHARS,
  });
  return sharedWorkingTree;
}

// What the two projections are built with and the capture-time keys of Turn History: the one attribution interpreter
// over a matcher that reads `workingTree`, the process's Node tree when none is handed over, which the Surface Projection
// matches calls with; the matcher and the interpreter take the same limits. `projectRoot`, as given, is the base of both ends: with none, a relative
// path under no row `cwd` is attributed to nothing and has no key at capture, and neither the transcript's directory
// nor the process's is a rung. The per-point file estimates read the same tree and take their structure model from `symbols` when a port is given
// (`createFileValues`), beside which `onDiagnostic` takes each tree the port could not give.
function interpretersFor({ workingTree, projectRoot, symbols, onDiagnostic }) {
  const tree = workingTree ?? nodeWorkingTree();
  const attribution = createResourceAttribution({ workingTree: tree, limits: ATTRIBUTION_LIMITS });
  const interpreter = createToolEvidenceInterpreter({
    attribution, profile: claudeCodeToolEvidenceProfile, limits: ATTRIBUTION_LIMITS,
  });
  const { valueFiles, lazy, selectedLinesOf } = createFileValues({ tree, symbols, limits: ATTRIBUTION_LIMITS, onDiagnostic });
  return {
    valueFiles,
    lazyValues: lazy,
    selectLines: selectedLinesOf,
    readText: path => readableTextOf(tree, path, ATTRIBUTION_LIMITS),
    surfaceInterpreter: { interpretCall: interpreter.interpretCall, completeCall: interpreter.completeCall },
    isLoadHandoffTool: claudeCodeToolEvidenceProfile.isLoadHandoffTool,
    canonicalSkillName: claudeCodeToolEvidenceProfile.canonicalSkillName,
    interpretTaskNotification: claudeCodeToolEvidenceProfile.interpretTaskNotification,
    resourceKeysOf: (pair, capture) => interpreter.resourceKeysOf(pair, { ...capture, sessionCwd: projectRoot }),
  };
}

// The ONE place a shared `SessionWatcher` is built, and the only place the two worlds meet: the portable
// Engine and the concrete Claude Code Measurement Projection factory are wired here, so neither
// `lib/measurement/` nor `lib/session-watcher.js` names a Harness and `lib/harness/` names no application.
//
// The CLI owner, the owners of `createOwnerBinding` and each carry reconstruction all call this, so every one of them
// builds the application the same way, against the project context its own caller supplies.
//
// A call's text is attributed to the lines of the files it holds, matched against `workingTree` (the Node tree of the
// Claude Code namespace the process shares, unless one is handed over), and each live call keeps its record.
//
// `persistResourceScores` makes the Store keep the user's resource scores of the session's open epoch and restore them
// (`CONTEXT.md` Resource Score): `createOwnerBinding` passes it, and no other caller, a telemetry backfill included.
//
// `symbols` is the port the file estimates take their structure model from (`createFileValues`), and `onDiagnostic` the callback a composition given one must pass beside it: the
// valuation reports through it each tree the port could not give, as a measurement point and as a reader's selection alike, and `createOwnerBinding`
// binds it to the outlet of its owner (`createDiagnosticsOutlet`).
//
// `handoffView`, the session's handoff view at this moment, gives a handoff prepared at a checkpoint its cut (`SessionWatcher._cutAt`): `syncTo`
// reads the view, null for a null checkpoint, the one a caller that could not reach its checkpoint names, and `surfaceBefore(seq)` projects a
// new surface over the view's observations ahead of `seq`, with no read of the Source and nothing kept in the Store.
//
// `onBudgetRestamp` is the outlet of a restamp of the open segment (`SessionWatcher`), for a host whose wallet clock follows one.
//
// `readWalletCadence()` answers the id of the wallet cadence the user's settings name (`lib/wallet-cadence.js`), which the watcher reads where it
// locks an epoch's cadence; a composition that passes none leaves the wallet at the default cadence and records nothing.
export function createWatcherComposition({
  sessionId = null,
  sourceLocator = null,
  projectId = null,
  projectRoot = null,
  stateDir = null,
  store,
  dialogueSource = null,
  // Absent an injected lifetime, the one this host process declared for itself. This factory is the only
  // place production reads the declaration, and every layer below receives the lifetime already bound into
  // the policy resolver.
  cacheTtl = resolveClaudeCodeCacheTtl(),
  now = () => Date.now(),
  workingTree,
  symbols = null,
  onDiagnostic,
  persistResourceScores = false,
  handoffView,
  onBudgetRestamp,
  readWalletCadence,
} = {}) {
  const {
    surfaceInterpreter, isLoadHandoffTool, canonicalSkillName, interpretTaskNotification, resourceKeysOf, valueFiles, lazyValues, selectLines, readText,
  } = interpretersFor({ workingTree, projectRoot, symbols, onDiagnostic });
  // The one surface of a Source, the live one and a cut of it alike. Its diagnostics carry the scope `attribution_recall_failed` has always had.
  const surfaceOf = recall => createSurfaceProjection({
    scope: 'session-watcher',
    interpreter: surfaceInterpreter,
    skillPayload: claudeCodeToolEvidenceProfile.skillPayloadCounts,
    sessionCwd: projectRoot,
    recall,
  });
  const cutReaders = handoffView === undefined ? {} : {
    syncTo: checkpoint => (checkpoint === null ? null : handoffView()),
    surfaceBefore: (pauseSeq) => {
      const surface = surfaceOf(sessionId ? toolUseId => store.recallAttribution(sessionId, toolUseId) : undefined);
      const ahead = handoffView().observations.filter(observation => observation.sourceOrdinal < pauseSeq && !isFactObservation(observation));
      surface.stage({ transition: 'replace', captureMode: 'replay', batches: [ahead] }).commit();
      return surface.current();
    },
  };
  return new SessionWatcher({
    ...cutReaders,
    sessionId,
    sourceLocator,
    projectId,
    projectRoot,
    // Derived once from the host's existing state directory. `SessionWatcher` has no state-directory
    // fallback, so a composition that forgot this cannot silently write Turn Notes into the real install.
    turnNotesRoot: join(stateDir || PORT_DIR, 'turn-notes'),
    handoffComposition: createHandoffComposition(),
    loaderVersion: PLUGIN_VERSION,
    store,
    dialogueSource: dialogueSource || createClaudeCodeDialogueSource(),
    dialogueProjection: createClaudeCodeDialogueProjection(),
    createEngine: createMeasurementEngine,
    // The Projection is rebuilt per `replace`, so the factory takes the effective model resolver and the
    // readings of the files the application owns rather than closing over them. The locator the application hands first is not read.
    createMeasurementProjection: (_locator, resolveModelPolicy, readings) => createClaudeCodeMeasurementProjection({
      resolveModelPolicy, isLoadHandoffTool, interpretTaskNotification, valueFiles, lazyValues, readings,
    }),
    // The Surface Projection is rebuilt per `replace` like the Measurement Projection; the watcher states no recall for a log with no session.
    createSurfaceProjection: (_locator, { recall }) => surfaceOf(recall ?? undefined),
    resourceKeysOf,
    canonicalSkillName,
    selectLines,
    readText,
    // The C ratio is a function of the model AND the prompt-cache lifetime this host declared, and that
    // lifetime is one fact for the whole composition. Binding it here leaves the measured layers below
    // passing a model id and nothing else, so no cache lifetime enters their vocabulary. The model's saved
    // price, if any, is read here too, from the Store at each resolution.
    modelPolicyFor: (modelId) => effectiveModelPolicyFor(modelId, cacheTtl),
    persistResourceScores,
    onBudgetRestamp,
    readWalletCadence,
    now,
  });
}

// The one stderr sink of an owner for the application results of its own watcher — live frames and the terminal close —, of the
// carry reconstruction and of the trees its file valuation could not give. The Projection cannot print, because reading process-global
// env is what its layering forbids, so it emits a diagnostic and this host wiring writes the line. Every code is a failure or an unusual
// input, so a code's first occurrence in this outlet is written unconditionally — a retryable telemetry write is noticed without a
// database query — and its repeats wait for SW_DEBUG. Diagnostics never reach a response. An owner builds one and hands it to the
// composition it measures through as well as to `createServer`, which builds its own when given none.
export function createDiagnosticsOutlet() {
  const reportedDiagnosticCodes = new Set();
  return function recordDiagnostics(diagnostics) {
    for (const entry of diagnostics ?? []) {
      const code = entry?.code ?? 'unknown';
      if (reportedDiagnosticCodes.has(code) && !process.env.SW_DEBUG) continue;
      reportedDiagnosticCodes.add(code);
      // The one line the baseline printed, restored verbatim — its own tag, its own wording, and no extra
      // argument.
      if (code === 'multiple_load_tokens') {
        console.error('[telemetry] multiple load_handoff tokens in one step; keeping first');
        continue;
      }
      // Every other code, tagged by the diagnostic's own scope.
      console.error(`[${entry?.scope ?? 'diagnostic'}] ${code}: ${entry?.message ?? ''}`);
    }
  };
}

// The session binding of an owner that serves Claude Code itself, the MCP owner of `index.js` and the owner of `owner.js`: each session
// composed against the owner's project, valued over the symbol port with its scores kept, and located under the projects root of the Claude Code
// this process serves. With `handoffs`, the owner of `owner.js` alone, each session also keeps its handoff view, which reads the deliveries the
// Store holds and cuts a handoff prepared at a checkpoint. With `onBudgetRestamp(sessionId, restamp)`, that owner's too, each session's restamps
// go to it under the session's id. `readWalletCadence`, that owner's too, is each composition's.
export function createOwnerBinding({ cwd, stateDir, store, cacheTtl, symbols, recordDiagnostics, handoffs = false, onBudgetRestamp, readWalletCadence }) {
  const projectId = resolveProjectKey({ claudeProjectDir: process.env.CLAUDE_PROJECT_DIR, cwd });
  const binding = createSessionBinding({
    projectsRoot: projectsRootOf(),
    writeDiagnostics: recordDiagnostics,
    delivered: handoffs ? token => store.handoffDelivered(token) : null,
    compose: ({ id, sourceLocator, handoffView }) => createWatcherComposition({
      sessionId: id, sourceLocator, projectId, projectRoot: cwd, stateDir, store, cacheTtl, symbols,
      onDiagnostic: diagnostic => recordDiagnostics([diagnostic]), persistResourceScores: true, handoffView,
      onBudgetRestamp: onBudgetRestamp && (restamp => onBudgetRestamp(id, restamp)),
      readWalletCadence,
    }),
  });
  return { binding, projectId };
}

// Factory: build an http.Server over the session a binding holds (used by tests, the owners and the CLI).
// It starts `binding` on `sessionId` read at `sourceLocator` (located by the driver when null), then polls and serves whichever session the
// binding holds. `entryRoutes` registers the routes that move a session or deliver a handoff without a checkpoint; the owner of `owner.js`
// takes neither, its switches and its handoffs going through the binding and the session's watcher.
// Returns { app, server, sseClients, startPolling, stopTimers, rebind, turnService, turnReadService }, and for the owner of `owner.js`
// `advanceTo`, the reads and the score write its tools and status line share with the routes, the calibration's score write and the payload of a
// loaded handoff. `server`
// is a real node:http.Server so callers do server.listen(0)/server.address()/server.close().
// `rebind`, `turnService` and `turnReadService` are exposed for in-process MCP reuse — index.js cannot reach a
// closure, and the turn tools deliberately have no HTTP route to fetch.
export function createServer({ binding, pollIntervalMs = 1000, sessionId, sourceLocator = null, onIdleShutdown = null, onOwnerFatal = null, projectRoot = null, projectId = null, stateDir = null, cacheTtl, publicDir = join(__dirname, 'public'), store = null, disableTelemetrySweep = false, historyNotesBuilder: injectedHistoryNotesBuilder = buildLoadPage, dialogueSource: injectedDialogueSource = null, recordDiagnostics = createDiagnosticsOutlet(), entryRoutes = true }) {
  const app = express();
  const startMs = Date.now();
  const sseClients = new Set();
  const server = createHttpServer(app);
  // Store resolution (test-injection seam): production passes no `store` and every call site falls
  // through to the module-level `getStore()` singleton — identical to the pre-injection behavior.
  // Resolution is LAZY (per call site, not once here) for the seam's sake, not for boot order: every
  // caller that reaches this factory outside a test — index.js, the CLI entry below, and
  // bin/replay-server.js — calls initStore() first, so an eager `store || getStore()` would find the
  // singleton ready in production. It would not in a test that needs no store at all:
  // test/server.test.js and test/server.poll-loop.test.js boot the app with neither an injected store
  // nor initStore(), and an eager resolve would throw "Store not initialized" at construction instead
  // of only on the routes that actually read the store. Tests that need two
  // independent connections on the same DB file (bootSecondConsumer) inject their own openStore()
  // handle so the two app instances do NOT share the global singleton. Segment archival is inside the
  // seam: every watcher composition here is handed `resolveStore()`, so the application archives through
  // the same connection the server's own reads/writes use.
  const resolveStore = () => store || getStore();

  // ── Turn History composition ─────────────────────────────────────────────────
  // The one Claude Code Dialogue seam every history READ goes through: the Source Adapter interprets the
  // opaque locator, and the bound Dialogue Adapter carries this composition's fixed History Turn rule order.
  //
  // Distinct from the pair inside the shared application: these serve the lineage-scoped read tools, which
  // open OTHER sessions' Sources, while the application's own pair serves this session's Turn Note capture.
  // Search takes every tool pair of a Source.
  const dialogueSource = injectedDialogueSource || createClaudeCodeDialogueSource();
  const dialogueProjection = createClaudeCodeDialogueProjection();
  const history = { dialogueSource, dialogueProjection, notice: TURN_NOTICE };

  // ── formatLoadedHandoff ──────────────────────────────────────────────────────
  const formatLoadedHandoff = (core) => loadedHandoffPayload(core, {
    store: resolveStore(), historyNotesBuilder: injectedHistoryNotesBuilder, ...history,
  });

  // The bound session's watcher, and the one the routes read: a playback watcher during replay of a transcript, else the bound one.
  const boundWatcher = () => binding.current().watcher;
  const boundSessionId = () => binding.current().sessionId;
  let playbackWatcher = null;
  const activeWatcher = () => playbackWatcher ?? boundWatcher();
  const activate = (next) => { playbackWatcher = next; };

  // Idle auto-shutdown: track last HTTP request time (monotonic)
  let lastRequestMono = performance.now();
  app.use((req, res, next) => { lastRequestMono = performance.now(); next(); });

  // ── Owner identity and discovery ────────────────────────────────────────────

  const effectiveStateDir = stateDir || PORT_DIR;

  // Poll-loop timers and the monotonic gates they read. v2.2-C5b: adaptive keepalive (implementation A —
  // time-stamp gate + fixed timer). Uses performance.now() (monotonic), NEVER Date.now() (sleep jumps).
  let pollTimer = null;
  // -Infinity so the first tick always runs: the gate checks `now - lastAdvanceMono < IDLE_HEARTBEAT_MS`.
  let lastAdvanceMono = -Infinity;
  // Whether a session has been read or switched to: from then on each poll tick owes the SSE tick and the idle check, with or without a frame.
  let attached = false;
  let lastSnapshotMono = -Infinity;   // ensures the first changed tick always writes
  // Test-injection seam (A20): reads the module-level _globalTestClockMono (set via _setServerTestClock) so
  // tests drive the idle gate deterministically.
  const _nowMono = () => _globalTestClockMono != null ? _globalTestClockMono : performance.now();

  // Captured ONCE. `/api/health` and every discovery record read these same values, so the identity
  // the two report is one reading rather than two independent clock reads that can disagree.
  const ownerMeta = { pid: process.pid, startedAt: startMs };

  // Each discovery path this owner published. Cleanup deletes only these (`removeDiscovery`) —
  // deriving a target from the bound session id would delete a path this owner never wrote, and after a
  // switch whose publication failed that is a live sibling's record. An owner that published none (the owner
  // of `owner.js`) writes none on a switch either.
  const publishedDiscoveryPaths = new Set();
  // The transcript path the last record this writer wrote names, undefined before the first.
  let publishedLocator;

  // The one discovery writer, of the bound session. It REPORTS rather than throws, because each ingress owns its own failure
  // policy: listen-time creation prevents startup, a rewrite for a path the driver found is silent, and a switch's
  // rewrite returns a warning.
  function writeDiscovery() {
    const { sessionId: targetSessionId, driver } = binding.current();
    const path = join(effectiveStateDir, `${safeSessionId(targetSessionId)}.json`);
    try {
      mkdirSync(effectiveStateDir, { recursive: true });
      writeFileSync(path, JSON.stringify({
        port: server.address()?.port ?? null,
        pid: ownerMeta.pid,
        // Where the driver last found the transcript: null while it has none.
        transcriptPath: driver.sourceLocator,
        sessionId: targetSessionId,
        startedAt: ownerMeta.startedAt,
      }));
      publishedDiscoveryPaths.add(path);
      publishedLocator = driver.sourceLocator;
      return { ok: true, path };
    } catch (error) {
      if (process.env.SW_DEBUG) console.error('[discovery]', error.message);
      return { ok: false, path, error };
    }
  }

  // Removes each record this owner published that still names its process: a path another owner has since written stays.
  function removeDiscovery() {
    for (const path of publishedDiscoveryPaths) {
      try {
        if (JSON.parse(readFileSync(path, 'utf8')).pid === ownerMeta.pid) unlinkSync(path);
      } catch { /* already gone, or unreadable */ }
    }
  }

  // A blocking failure after startup stops the poll timer and notifies the sink at most once. A switch
  // shares this sink, so an owner cannot be left half-switched with a live timer.
  let ownerFatalNotified = false;
  function failOwner(error) {
    if (ownerFatalNotified) return;
    ownerFatalNotified = true;
    if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
    if (onOwnerFatal) onOwnerFatal(error);
  }

  // The owner has stopped (`stopTimers`): the Store may be closed, so nothing is written for a frame that waited.
  let stopped = false;

  function writeToStreams(message) {
    const data = `data: ${JSON.stringify(message)}\n\n`;
    for (const c of sseClients) { try { c.write(data); } catch { sseClients.delete(c); } }
  }

  // pid + startedAt come from the immutable owner metadata, the same values the discovery record carries.
  // Stays fast, unauthenticated, loopback-only, and non-throwing.
  app.get('/api/health', (req, res) => {
    res.json({ ok: true, port: server.address()?.port ?? null, uptime: Math.floor((Date.now() - startMs) / 1000), pid: ownerMeta.pid, startedAt: ownerMeta.startedAt });
  });

  // The bound session's status as `/api/status` answers it.
  function statusPayload({ debug = false } = {}) {
    // Transcript Playback merges the controller's ledger exactly as live mode merges the live one.
    const ledger = (playbackWatcher !== null && _replayController)
      ? _replayController.ledger
      : getLiveLedger(boundSessionId());
    const status = statusWireWithLedger(activeWatcher().getStatus(), ledger, activeWatcher().walletIntervalScale());
    // billCycleCount is DEBUG-ONLY: attached only when the ?debug query param is set.
    if (debug && status.rateLamp?.billingCycle) {
      status.rateLamp.billingCycle.cycleCountInSegment = ledger?.billCycleCount ?? 0;
    }
    return status;
  }

  // The status line of a status payload, as `/api/status?fmt=line` and the owner's push write it: `formatLine`, the Dashboard's URL at the end
  // of its first line, a wallet reminder on the second.
  function statusLineOf(status) {
    status.port = server.address()?.port ?? null;
    const line = formatLine(status);
    const url = status.port ? ` http://127.0.0.1:${status.port}` : '';
    const firstNewline = line.indexOf('\n');
    if (firstNewline === -1) return line + url;
    return line.slice(0, firstNewline) + url + line.slice(firstNewline);
  }

  app.get('/api/status', (req, res, next) => {
    try {
      const status = statusPayload({ debug: Boolean(req.query.debug) });
      if (req.query.fmt === 'line') return res.type('text/plain').send(statusLineOf(status));
      res.json(status);
    } catch (e) { next(e); } // error boundary — a bad request must not crash the daemon
  });

  app.get('/api/history', (req, res) => {
    let h = activeWatcher().getHistory();
    if (req.query.since) { const t = Date.parse(req.query.since); if (!Number.isNaN(t)) h = h.filter(p => Date.parse(p.ts) >= t); }
    res.json(h);
  });

  const buckets = () => bucketsPayload({
    bucketData: activeWatcher().getBucketData(), status: activeWatcher().getStatus(), sessionId: boundSessionId(), now: Date.now(),
  });

  app.get('/api/buckets', (req, res, next) => {
    try { res.json(buckets()); } catch (e) { next(e); }
  });

  app.get('/api/stream', (req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    res.write(': connected\n\n');
    sseClients.add(res);
    // v2.2-C5b SSE GC: IDEMPOTENT del (Set.delete on an already-removed entry is a safe no-op).
    // Bind to BOTH req and res events — client-side aborts surface on the REQUEST ('close'/'aborted'),
    // so res-only listeners would miss them. 'aborted' is a REQUEST event, never attached to res.
    const del = () => sseClients.delete(res);
    req.on('close', del);
    req.on('aborted', del);
    res.on('close', del);
    res.on('error', del);
    // Half-open TCP guard: if the socket goes idle beyond the threshold, destroy it —
    // this guarantees the 'close' event fires and del() cleans sseClients.
    if (req.socket) req.socket.setTimeout(30000, () => req.socket.destroy());
  });

  // Mount the JSON body parser for POST routes (pricing + handoff). A body-parser rejection carries its own
  // status (400 on a malformed body, 413 over the limit) and the terminal error boundary reports that code,
  // so the daemon stays up. The limit accommodates a handoff prepare body: a summary up to
  // HANDOFF_MAX_SUMMARY_CHARS, plus paths and JSON framing.
  app.use(express.json({ limit: '64kb' }));

  // A write from a page whose reading is of a session no longer bound is refused with nothing written: the page states the session it read
  // (`session_id`, in the body, or in the query of a DELETE), and a caller that states none is not checked.
  function refusedAsStale(req, res) {
    const stated = req.method === 'DELETE' ? req.query.session_id : req.body?.session_id;
    if (stated === undefined || stated === boundSessionId()) return false;
    res.status(409).json({ error: 'stale_session', message: STALE_SESSION_MESSAGE });
    return true;
  }

  // ── Resource scores ───────────────────────────────────────────────────────
  // The route keeps the name it had as the override write. A batch is applied whole or refused whole with 400
  // `invalid_scores`; a valid one answers the status it leaves and whether any tier changed.
  // One batch of tiers into the bound session, the route's and the owner's `apply_scores` alike, answered as `{ status, body }`.
  function applyScoreBatch(scores) {
    // Gate: reject during replay mode
    if (_replayController) return { status: 409, body: { error: 'replay_active', message: 'Cannot modify scores during replay' } };
    if (!isScoreMap(scores)) return { status: 400, body: { error: 'invalid_body', message: INVALID_SCORES_MESSAGE } };

    const watcher = boundWatcher();
    const { changed, rejected } = watcher.applyScores(scores);
    if (rejected.length > 0) return { status: 400, body: scoreRejection(rejected) };

    // Broadcast SSE scan so dashboard refreshes
    writeToStreams({ type: 'scan' });

    return { status: 200, body: { ...statusWire(watcher.getStatus()), changed } };
  }

  app.post('/api/user-overrides', (req, res) => {
    // During replay the batch is refused as such, whatever session the caller states.
    if (!_replayController && refusedAsStale(req, res)) return;
    const { status, body } = applyScoreBatch(req.body?.scores);
    res.status(status).json(body);
  });

  // The calibration's write, taken while the Context Epoch `anchor` names is the open one (`applyCalibration` of the watcher), answered as it is.
  function applyCalibrationBatch(batch, anchor) {
    const applied = boundWatcher().applyCalibration(batch, anchor);
    if (applied.changed) writeToStreams({ type: 'scan' });
    return applied;
  }

  // ── Preview ──────────────────────────────────────────────────────────────────
  // A candidate batch folded on read: nothing is applied and nothing is broadcast, so the position a consumer
  // already sees stays where it was and the Apply it may follow with reads the same numbers.
  app.post('/api/preview', (req, res) => {
    // Refused rather than answered during Transcript Playback: the scenario would fold from the playback
    // watcher's segment, while the Apply it precedes reaches the live one.
    if (_replayController) {
      return res.status(409).json({ error: 'replay_active', message: 'Cannot preview scores during replay' });
    }
    const { scores } = req.body || {};
    if (!isScoreMap(scores)) {
      return res.status(400).json({ error: 'invalid_body', message: INVALID_SCORES_MESSAGE });
    }
    const scenario = boundWatcher().readScenario(scores);
    if (scenario.rejected) return res.status(400).json(scoreRejection(scenario.rejected));
    res.json({ scenario });
  });

  // ── Score candidates ─────────────────────────────────────────────────────────
  // What a model's scoring tools choose from (`scoreChoices`): `candidates`, the resources that hold a line with the tier each is scored at, which the tools list and `others` covers, and `held`, every resource the epoch holds, which a key a batch names resolves against.
  // Refused during Transcript Playback like the writes, which reach the live watcher while the dashboard shows the playback.
  function scoreCandidates() {
    if (_replayController) return { error: 'replay_active', message: 'Cannot read score candidates during replay' };
    const { listed, held } = boundWatcher().scoreChoices();
    return { candidates: listed, held };
  }

  app.get('/api/score-candidates', (req, res) => {
    const body = scoreCandidates();
    res.status(body.error ? 409 : 200).json(body);
  });

  // ── Held file ────────────────────────────────────────────────────────────────
  // The lines the active watcher holds of one path, read from the working tree now, with the lines its tier selects
  // from that same text. A path it has no resource at is refused, so the route reads no file the session never held; a watcher whose surface cannot
  // be read answers `surface_unavailable` (503), which is no refusal of the path.
  app.post('/api/bucket/file', (req, res) => {
    const { path } = req.body || {};
    if (typeof path !== 'string') return res.status(400).json({ error: 'invalid_body', message: INVALID_BUCKET_FILE_MESSAGE });
    let lineNumbers;
    try {
      lineNumbers = activeWatcher().getHeldLines(path);
    } catch {
      return res.status(503).json({ error: 'surface_unavailable', message: SURFACE_UNAVAILABLE_MESSAGE });
    }
    if (lineNumbers === null) return res.status(404).json({ error: 'not_held', message: NOT_HELD_MESSAGE });
    res.json(heldFilePayload(path, lineNumbers, nodeWorkingTree(), { fileBytes: ATTRIBUTION_LIMITS.fileBytes }, text => activeWatcher().selectHeldLines(path, text)));
  });

  // ── Replay (post-v3: transcript replay for demo recording) ──────────────
  // Architecture: a fresh watcher paced by its source's own driver runs the full production pipeline.
  // No re-derivation of metrics — getStatus/mergeLedger produce everything naturally.
  let _replayController = null;

  app.post('/api/replay/start', async (req, res) => {
    const { transcript, speed = 4 } = req.body || {};
    const replayPath = transcript || binding.current().driver.sourceLocator || null;
    if (!replayPath) return res.status(400).json({ error: 'no transcript available' });

    // Stop any existing replay
    if (_replayController) { _replayController.stop(); _replayController = null; }

    try {
      activate(null);
      const [{ ReplayController }, { openReplaySource }] = await Promise.all([
        import('./lib/replay.js'), import('./replay-assembly.js'),
      ]);
      const source = openReplaySource(replayPath);
      const { index } = source;
      if (index.length === 0) return res.status(400).json({ error: 'no usage rows in transcript' });

      // A fresh application and its OWN source driver, isolated from the live pair: Transcript Playback
      // paces the driver with its index's limits and never touches the live Source cursor. A null session id
      // archives no profile row. Either harness prices its cache writes under this owner's own declared lifetime,
      // the way the live pair beside it does, so a replayed reading is comparable with a measured one.
      let replayWatcher;
      if (source.harness === 'dsh') {
        const { composeWatcher } = await import('./dsh/src/composition.js');
        replayWatcher = composeWatcher({
          sessionId: null, cwd: source.header.cwd, store: resolveStore(),
          turnNotesRoot: join(effectiveStateDir, 'turn-notes'),
          readSession: async () => source.dialogueSnapshot, cacheTtl: () => cacheTtl,
        }).watcher;
      } else {
        replayWatcher = createWatcherComposition({
          sessionId: null, sourceLocator: replayPath, projectId, projectRoot,
          stateDir: effectiveStateDir, store: resolveStore(),
          cacheTtl,
        });
      }
      const replayDriver = source.createDriver();
      activate(replayWatcher);

      _replayController = new ReplayController(replayWatcher, index, {
        driver: replayDriver,
        speed,
        onAdvance: () => {
          // Broadcast SSE scan + replay tick so dashboard fetches fresh data and shows replay state
          if (sseClients.size > 0) {
            const prog = _replayController?.progress;
            writeToStreams({ type: 'tick', uptime: activeWatcher().getStatus().uptime, replay: prog ? { current: prog.current, total: prog.total, speed: prog.speed, paused: prog.paused } : undefined });
            writeToStreams({ type: 'scan' });
          }
          // Replay finished: keep the playback watcher + _replayController alive so the
          // dashboard freezes on the final state (u-line, rent meter stay visible).
          // The controller is stopped (no more steps) but still provides billProgress/gate.
        },
      });
      _replayController.start();

      res.json({ ok: true, total: index.length, speed });
    } catch (e) {
      res.status(500).json({ error: e.message });
    }
  });

  app.post('/api/replay/stop', (req, res) => {
    if (_replayController) { _replayController.stop(); _replayController = null; }
    activate(null);
    res.json({ ok: true });
  });

  app.post('/api/replay/speed', (req, res) => {
    const { speed } = req.body || {};
    if (!_replayController) return res.status(400).json({ error: 'no active replay' });
    if (typeof speed !== 'number' || speed <= 0) return res.status(400).json({ error: 'invalid speed' });
    _replayController.speed = speed;
    res.json({ ok: true, speed: _replayController.speed });
  });

  app.post('/api/replay/pause', (req, res) => {
    if (!_replayController) return res.status(400).json({ error: 'no active replay' });
    _replayController.pause();
    res.json({ ok: true, paused: true });
  });

  app.post('/api/replay/resume', (req, res) => {
    if (!_replayController) return res.status(400).json({ error: 'no active replay' });
    _replayController.start();
    res.json({ ok: true, paused: false });
  });

  app.get('/api/replay/status', (req, res) => {
    if (!_replayController) return res.json({ active: false });
    res.json({ active: true, ...(_replayController.progress) });
  });

  // ── Handoff ──────────────────────────────────────────────────────────────────
  // The application owns preparation, search and delivery; these routes map its results to HTTP.

  // Identity and consistency failures keep their explicit HTTP status.
  const PREPARE_ERROR_STATUS = {
    token_not_found: 404,
    token_collision: 500,
  };

  if (entryRoutes) app.post('/api/handoff/prepare', async (req, res, next) => {
    try {
      const body = req.body || {};
      const unknown = unknownPrepareParameters(body);
      if (unknown) return res.status(400).json(unknownPrepareReply(unknown));
      const { summary, next_task, load_token, keywords } = body;
      const out = await boundWatcher().prepareHandoff({ summary, nextTask: next_task, loadToken: load_token, keywords });
      if (out.status === 'error') {
        return res.status(PREPARE_ERROR_STATUS[out.error] ?? 400).json(out);
      }
      res.json(out);
    } catch (e) { next(e); }
  });

  if (entryRoutes) app.get('/api/handoff/load', async (req, res, next) => {
    try {
      const { load_token, query, query_mode } = req.query;

      // The `query` branch is a read-only search that never stamps; everything else is a delivery.
      if (!load_token && query) {
        return res.json(boundWatcher().searchHandoffs({ query: String(query), queryMode: query_mode }));
      }

      const delivered = await boundWatcher().deliverHandoff(
        load_token ? { loadToken: String(load_token) } : {});
      // Project delivery errors to the HTTP response's error and retryable fields.
      if (delivered.ok === false) {
        return res.status(503).json({ error: delivered.error, retryable: delivered.retryable === true });
      }
      if (!delivered.found) return res.json(delivered);
      return res.json(await formatLoadedHandoff(delivered));
    } catch (e) { next(e); }
  });

  // GET /api/lineage/headlines — the complete headlines of the named positions of one lineage, for an
  // explicit head. `k` is the position grammar of lib/lineage-headlines.js. No production caller reads
  // it: it exists so the tool and the route can be tested as one answer, which is why it carries no
  // recovery text and no budget. A position the lineage lacks is 404, as an unresolvable head is.
  app.get('/api/lineage/headlines', (req, res, next) => {
    try {
      const headId = Number(req.query.lineage_head);
      if (!Number.isInteger(headId) || headId <= 0) return res.status(404).json({ error: 'not_found' });
      // Lineage resolution is INSIDE this try: a store failure while walking the
      // parent chain is a 503 the caller may retry, not an internal 500. Every 4xx here is a `return`,
      // never a throw, so this catch never sees one.
      try {
        const store = resolveStore();
        const lineage = fromHandoff({ store, handoffId: headId });
        if (lineage.length === 0) return res.status(404).json({ error: 'not_found' });

        const ranges = parseLineagePositions(req.query.k);
        if (ranges === null) return res.status(400).json({ error: 'invalid_k' });
        const selected = selectLineagePositions(lineageHeadlines({ store, lineage, dialogueProjection }), ranges);
        if (selected === null) return res.status(404).json({ error: 'not_found' });
        return res.json({ lineage: selected });
      } catch (err) {
        if (process.env.SW_DEBUG) console.error('[lineage_headlines]', err);
        return res.status(503).json({ error: 'lineage_headlines_unavailable', retryable: true });
      }
    } catch (e) { next(e); }
  });

  // ── Turn browse REST route ────────────────────────────────────────────────────

  // GET /api/turn/browse — the whole-lineage browse snapshot behind the dashboard's History drawer.
  // It takes NO parameters: the head is the newest handoff delivered into THIS session, resolved by
  // the same forLoadedHandoff walk the MCP read tools use, so an `S{k}` a drawer prints and one
  // an agent reports name the same lineage member. A browser has no handoff id to send, and accepting one
  // would keep the head in two places at once.
  //
  // Below that label the two faces diverge and are meant to. The page opens session transcripts up to
  // its budget ceiling, addresses records by their active-path ordinal where the source is readable,
  // drops abandoned identities and fits itself to the ceiling isWithinHistoryBudget enforces. This
  // response opens nothing, carries no address and returns every stored row, because a person scrolls
  // and searches a list where an agent reads a window.
  app.get('/api/turn/browse', (req, res) => {
    // A session that has loaded nothing yields an empty lineage, and an empty snapshot is a SUCCESS
    // value, matching the success semantics of a notes read that finds none. There is no address a
    // caller could have got wrong here, so this route has no 404 at all.
    const store = resolveStore();
    const lineage = forLoadedHandoff({ store, sessionId: boundSessionId() });
    const { sections } = buildTurnBrowse({ store, lineage, dialogueProjection });
    return res.json({ sections });
  });

  // §4 Pricing API — the effective ratio is the saved value if there is one, else the table's.
  // `modelPolicyFor` is the sole owner of model-derived policy, PRICING PRESETS INCLUDED, so this route
  // reads `policy.pricing` rather than importing the preset table a second time. That is what keeps the
  // shape described in one place; the member exists for exactly this consumer.
  const buildPricingResponse = () => {
    // The EPOCH model, not the latest measured one. Pricing is a model-DEPENDENT read: this same value is the
    // key `loadPricingOverride`/`savePricingOverride` store under, so taking the latest identity would move
    // an override's key mid-epoch.
    const model = activeWatcher().getEpochModel() ?? '';
    // The declared prompt-cache TTL as well as the model: the reported model default is the price this host's
    // own composition charges this epoch, resolved under the same TTL. The session id is the bound one, which
    // a page states back with the write it makes of this answer.
    return {
      ...pricingResponse({
        model, saved: loadPricingOverride(model), policy: modelPolicyFor(model, cacheTtl), cacheTtl,
      }),
      session_id: boundSessionId(),
    };
  };

  // A write to the Store changes what the effective policy answers; the Engine re-reads it on this refresh, without
  // rebuilding measurement state, recomputing a prior segment's extrema or touching the Rate Lamp integral, so a price
  // change is visible immediately and the sample stream stays continuous across it.
  const refreshReadPolicies = () => recordDiagnostics(boundWatcher().refreshReadPolicies().diagnostics);

  app.get('/api/pricing', (req, res) => { res.json(buildPricingResponse()); });

  // Fix #4: split validation (→400) from I/O errors (→next/500). Previously `catch (e) { if (e.message) → 400 }`
  // sent ALL errors as 400 since every Error has .message. Now validation is its own try/catch, I/O errors
  // propagate to the terminal error boundary via next(e).
  app.post('/api/pricing', (req, res, next) => {
    // Refused during Transcript Playback like the score writes (ADR 0023).
    if (_replayController) {
      return res.status(409).json({ error: 'replay_active', message: 'Cannot change pricing during replay' });
    }
    if (refusedAsStale(req, res)) return;
    try {
      const { readPrice, writePrice } = req.body || {};
      validatePricingInput({ readPrice, writePrice });
    } catch (e) {
      return res.status(400).json({ error: 'invalid_input', message: e.message });
    }
    try {
      const { readPrice, writePrice, presetId } = req.body || {};
      const safePresetId = sanitizePresetId(presetId);
      // The WRITE key is the epoch model, so an override lands under the same identity the read looks it up
      // by. A latest-identity key would store under one model and be read back under another mid-epoch.
      const model = boundWatcher().getEpochModel() ?? '';
      if (!model) return res.status(409).json({ error: 'no_model', message: NO_MODEL_MESSAGE });  // #9: guard empty model key
      savePricingOverride(model, { readPrice, writePrice, presetId: safePresetId });
      refreshReadPolicies();
      res.json(buildPricingResponse());
    } catch (e) {
      next(e);
    }
  });

  app.delete('/api/pricing', (req, res) => {
    if (_replayController) {
      return res.status(409).json({ error: 'replay_active', message: 'Cannot change pricing during replay' });
    }
    if (refusedAsStale(req, res)) return;
    const model = boundWatcher().getEpochModel() ?? '';
    if (!model) return res.status(409).json({ error: 'no_model', message: NO_MODEL_MESSAGE });
    deletePricingOverride(model);
    refreshReadPolicies();
    res.json(buildPricingResponse());
  });

  // v2.2-C5a (step 4): debug endpoint — loopback/SW_DEBUG gated (A22). Exposes live ledger + counters.
  // Reject with 403 unless req.socket.remoteAddress is loopback (127.0.0.1/::1) OR SW_DEBUG is set.
  app.get('/api/debug/rate-lamp/:sid', (req, res) => {
    const remote = req.socket.remoteAddress || '';
    const isLoopback = remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1';
    if (!isLoopback && !process.env.SW_DEBUG) {
      res.status(403).json({ error: 'forbidden', reason: 'non-loopback without SW_DEBUG' });
      return;
    }
    const sid = req.params.sid;
    const ledger = getLiveLedger(sid);
    const counters = getDebugCounters();
    const sizes = {
      recentStopEvents: (ledger?.recentStopEvents || []).length,
    };
    res.json({ ledger, counters, sizes, enospcPaused: isEnospcPaused(sid) });
  });

  app.get('/', (req, res) => res.sendFile(join(publicDir, 'dashboard.html')));
  app.get('/dashboard', (req, res) => res.sendFile(join(publicDir, 'dashboard.html')));
  app.use(express.static(publicDir, {
    setHeaders: (res) => { res.setHeader('Cache-Control', 'no-cache'); }
  }));

  // Terminal error boundary: the server is a long-lived daemon — one bad request (a route's next(err) or a
  // synchronous throw Express catches for us) must return an HTTP error, NEVER take the process down. Covers
  // every /api/* route at one place; does not fire on success paths, so existing behavior is unchanged. It
  // HONORS the framework's status code when it set one — express.json throws a PayloadTooLargeError with
  // err.status===413 on a body over the limit that mount configures, other body-parser errors carry 400. Flattening all
  // of these to 500 would lose the network-layer semantics (a 413 misread as a server-code bug). Still never
  // crashes (this middleware always responds); it just reports the accurate code.
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (process.env.SW_DEBUG) console.error('[route error]', err);
    if (res.headersSent) return next(err); // an SSE/streamed response already committed a status — don't double-send
    const status = Number.isInteger(err?.status) ? err.status : 500;
    res.status(status).json({ error: status === 413 ? 'payload_too_large' : status === 400 ? 'bad_request' : 'internal' });
  });

  // ── The one poll tick ────────────────────────────────────────────────────────
  // Bootstrap aside, the timer calls THIS function, so there is one description of what a tick does and
  // `pollIntervalMs: 0` disables only the recurrence. Each tick pumps the bound session's Source once. A
  // frame that lands is followed by the Rate Lamp advance of the session table and by `onChange` below; the
  // SSE tick and the idle check belong to the tick, with or without a frame.

  // What follows a change of the bound session: a discovery record naming where the transcript is now, and,
  // where the reading changed, one SSE scan and the throttled profile snapshot. Each non-blocking operation
  // catches its own failure: a snapshot or SSE fault must not stop later ticks.
  function afterChange({ changed }) {
    if (publishedLocator !== undefined && binding.current().driver.sourceLocator !== publishedLocator) writeDiscovery();
    if (!changed || stopped) return;
    try { writeToStreams({ type: 'scan' }); }
    catch (e) { if (process.env.SW_DEBUG) console.error('[sse]', e.message); }
    // v3 (spec section 6.7): profile snapshot for GC archival — throttled. The snapshot only needs
    // to be current at session end; staleness on crash is acceptable because GC archival runs days later.
    const now = _nowMono();
    if (now - lastSnapshotMono < SNAPSHOT_THROTTLE_MS) return;
    lastSnapshotMono = now;
    try {
      const snap = boundWatcher().getTerminalSnapshot();
      resolveStore().saveBatch(boundSessionId(), [['profile_snapshot', snap]], { model: snap.model });
    } catch (e) { if (process.env.SW_DEBUG) console.error('[profile_snapshot]', e.message); }
  }

  function heartbeat() {
    try {
      if (sseClients.size > 0 && !_replayController) writeToStreams({ type: 'tick', uptime: boundWatcher().getStatus().uptime });
    } catch (e) { if (process.env.SW_DEBUG) console.error('[sse]', e.message); }
    try {
      if (onIdleShutdown && shouldIdleShutdown({ sseClientsSize: sseClients.size, lastRequestMono, now: performance.now() })) {
        onIdleShutdown();
      }
    } catch (e) { if (process.env.SW_DEBUG) console.error('[idle-shutdown]', e.message); }
  }

  // One tick. A promise answers a tick whose frame waits for a grammar, and none a tick that is done; a tick
  // that finds a frame waiting, or a switch running, is dropped, not queued. The idle gate applies only to a
  // session that is live: one not read yet is read on every tick, there being nothing to be idle about.
  function runPollTick() {
    if (binding.busy()) return undefined;
    if (binding.state() === 'live') {
      const now = _nowMono();
      if (sseClients.size === 0 && (now - lastAdvanceMono) < IDLE_HEARTBEAT_MS) return undefined;
      lastAdvanceMono = now;
    }
    const landing = binding.pump();
    const done = () => {
      attached ||= binding.state() === 'live';
      if (!stopped && attached) heartbeat();
    };
    if (landing !== undefined) return landing.then(done);
    done();
    return undefined;
  }

  // ── The catch-up to a checkpoint ─────────────────────────────────────────────
  // `advanceTo` reads the bound session's Source on to a checkpoint (`owner.js`'s banner), and until the handoff view holds the SW Record of
  // each row uuid of `records` where given, past the poll's throttle, and answers the handoff view then, of a `live` entry alone; null where a
  // read that leaves no time before `deadline` still has not reached them, and where the bound session is being switched, was switched or has
  // failed, by this call's own read included. A frame in flight is waited for, `pump` reading nothing behind one. `deadline` is a
  // `performance.now` time: calls given one share its wait, and a call past it reads once and answers from that read.
  async function advanceTo(checkpoint, records = [], deadline = performance.now() + CHECKPOINT_WAIT_MS) {
    const bound = binding.current();
    for (;;) {
      if (binding.switching() || binding.current() !== bound || binding.state() === 'failed') return null;
      const landing = binding.pump();
      // Asked again, and answered in the same turn: `pump` fails the entry within the call where the read or the frame throws, the view then
      // being the one from before it, and the owner ends on a later turn.
      const state = binding.state();
      if (state === 'failed') return null;
      if (state === 'live' && landing === undefined && bound.driver.readToEnd && checkpoint.every(id => bound.driver.hasToolResult(id))) {
        const view = bound.handoffView();
        if (records.every(uuid => view?.observations.some(({ type, sourceEntryId }) => type === SW_RECORD && sourceEntryId === uuid))) return view;
      }
      const left = deadline - performance.now();
      if (left <= 0) return null;
      await (landing === undefined ? sleep(Math.min(left, CHECKPOINT_RETRY_MS)) : Promise.race([landing, sleep(left)]));
    }
  }

  function startPolling() {
    if (pollIntervalMs <= 0) return;
    pollTimer = setInterval(() => {
      // A frame that cannot be applied fails its session, which the binding reports to `failOwner`; anything
      // thrown here is the application itself, and as fatal.
      const fatal = (error) => {
        if (process.env.SW_DEBUG) console.error('[poll]', error);
        failOwner(error);
      };
      try { runPollTick()?.catch(fatal); }
      catch (error) { fatal(error); }
    }, pollIntervalMs);
    pollTimer.unref?.();
  }

  // v2.2-C5b SSE ping with dead-client GC: a failed write means the client is dead → delete it.
  const pingTimer = setInterval(() => {
    for (const c of sseClients) {
      try { c.write(': ping\n\n'); } catch { sseClients.delete(c); }
    }
  }, 15000);
  pingTimer.unref?.();

  // ── A switch of session ─────────────────────────────────────────────────────
  // What this owner does inside every switch of the binding, once the new session is bound: the first changed
  // tick of the new session writes its snapshot whatever the old one wrote last, the discovery record moves,
  // and every page reads the new session, though nothing of it may have changed yet.
  binding.onBound(() => {
    attached = true;
    lastSnapshotMono = -Infinity;
    let added = {};
    if (publishedDiscoveryPaths.size > 0) {
      // Write the new record, then retire the old path. A rewrite failure keeps the previous record and
      // answers the warning.
      const retired = [...publishedDiscoveryPaths];
      const published = writeDiscovery();
      if (published.ok) {
        for (const path of retired) {
          if (path === published.path) continue;
          try { unlinkSync(path); publishedDiscoveryPaths.delete(path); } catch { /* already gone */ }
        }
      } else {
        added = { warning: 'state_file_write_failed' };
      }
    }
    writeToStreams({ type: 'scan' });
    return added;
  });

  // The switch both SW MCP ingresses ask for (`POST /api/rotate` and the `rotate_session` tool):
  // a transcript neither named nor found under the id refuses it with nothing changed.
  async function rebind(newSessionId, transcriptPath) {
    const result = await binding.bind(newSessionId, { transcriptPath, requireTranscript: true });
    if (!result.ok || result.noop) return result;
    const port = server.address()?.port;
    return { ...result, url: port ? `http://127.0.0.1:${port}` : null };
  }

  // Registered after the terminal error boundary, so a throw here would reach Express's default HTML page;
  // this route answers with the boundary's JSON instead. A switch that fails has already been reported to the
  // owner-fatal sink, which runs after this answer; its cause is written here whatever SW_DEBUG says.
  if (entryRoutes) app.post('/api/rotate', async (req, res) => {
    const { session_id, transcript_path } = req.body || {};
    if (!session_id) return res.status(400).json({ ok: false, error: 'missing_session_id' });
    let result;
    try { result = await rebind(session_id, transcript_path); }
    catch (err) {
      console.error('[rotate]', err);
      return res.status(500).json({ error: 'internal' });
    }
    res.json(result);
  });

  // ── Startup compensating telemetry sweep ────────────────────────────────────
  // Once per process start, DEFERRED (setTimeout) + .unref()'d so it never blocks startup nor keeps the
  // process alive. The genuine chunking + real budget live INSIDE backfillPendingTelemetry (it awaits
  // setImmediate between sessions and enforces a performance.now() deadline); server.js just schedules it.
  // The honest guarantee is "TXN1 durability is never blocked," not "non-blocking." NOT called from the
  // migration path or the poll loop. Wires carry-sweep's replaySessionTelemetry HERE (server.js is the
  // composition root — this is what keeps store.js free of the fold/watcher graph). resolveStore() is used
  // for BOTH the backfill call AND the injected replay's store so an injected-store instance
  // (bootSecondConsumer) sweeps its OWN db, not the global singleton. excludeSessionIds is REQUIRED: a
  // running process must never replay another process's still-live session (its transcript is still
  // growing) and prematurely archive its tail. The 250ms defer lands after listen()→initStore(), so
  // resolveStore()→getStore() is initialized by the time the timer fires.
  // Registered ONCE, and only AFTER the synchronous bootstrap has succeeded: an owner that never started has
  // no business sweeping other sessions, and the backfill reads the bound session id to exclude the live one,
  // which is only meaningful once this owner owns it. It enters neither the poll loop nor the owner-fatal
  // path — a failed sweep is best-effort and the rows stay pending for the next process start.
  let sweepTimer = null;
  function scheduleStartupMaintenance() {
    if (disableTelemetrySweep || sweepTimer || stopped) return;
    sweepTimer = setTimeout(() => {
      // Wrap the SYNCHRONOUS resolveStore() in the promise chain too: getStore() throws if the store is
      // not yet initialized, and a throw escaping this timer callback would be an uncaughtException (no
      // Express boundary covers a bare setTimeout). Threading it through Promise.resolve().then() turns
      // any such throw into a rejection the .catch() below swallows — the daemon-never-crashes invariant.
      Promise.resolve()
        // The turn-note age fallback rides this timer rather than one of its own: it is pure fs with no
        // store dependency, so it needs neither the defer nor the chain, but a second startup timer would
        // buy nothing. It reads `effectiveStateDir` — the same reference getTurnSkeleton writes the pair
        // under, so an injected state dir sweeps itself instead of the real install.
        //
        // Chained FIRST for short-circuiting, not for latency: a rejection anywhere in this chain skips
        // every later link, so chaining a sweep after the backfill would let a backfill failure cancel it.
        // The cost is the mirror image — a throw out of an earlier link skips the backfill for this process
        // start — and the shared .catch below names this timer rather than any one of its links, because
        // more than one of them can reach it. Logged on every run rather than only on a non-zero count, so
        // "ran, swept nothing" stays distinguishable from "never ran".
        .then(() => {
          const swept = sweepStaleTurnNotes(effectiveStateDir);
          if (process.env.SW_DEBUG) console.error('[turn-notes-sweep]', swept);
        })
        // The session and port-file age sweeps run from this timer because every deployed owner reaches it:
        // the Mod starts `owner.js`, a standalone SW MCP starts `index.js`, and both compose `createServer`
        // in-process and never enter the CLI block below. They take THIS owner's store and state dir, so an
        // injected harness sweeps its own database and its own directory rather than the real install.
        .then(() => {
          const sessions = sweepStaleState({ store: resolveStore(), portDir: effectiveStateDir });
          const ports = sweepStalePortFiles(effectiveStateDir);
          if (process.env.SW_DEBUG) console.error('[state-sweep]', sessions, ports);
        })
        .then(() => resolveStore().backfillPendingTelemetry({
          resolveTranscript: binding.locate,
          // Reconstruction composes its own `SessionWatcher` through the host's factory, so a carry sweep's
          // archival path is this owner's own rather than a second table. It reconstructs into THIS owner's
          // store, which is what keeps an injected-store harness sweeping its own database. The project
          // context is the composition's NEUTRAL one: the sweep selects by pending telemetry, so the session
          // it reaches may belong to another project, and this owner's `projectRoot` would be the base of that
          // session's relative paths, which they were never under.
          replaySession: (sid, txPath) => replaySessionTelemetry(sid, txPath, {
            store: resolveStore(),
            onDiagnostics: recordDiagnostics,
            createWatcher: ({ store: reconciled, sessionId: sid2, sourceLocator }) => createWatcherComposition({
              sessionId: sid2, sourceLocator, projectId: null, projectRoot: null,
              stateDir: effectiveStateDir, store: reconciled,
              // The cache lifetime is NOT neutral the way the project context is: it prices the C ratio, so a
              // reconstructed session is measured under this owner's lifetime rather than resolving one of
              // its own.
              cacheTtl,
            }),
          }),
          excludeSessionIds: boundSessionId(),   // don't sweep the still-live session (Set-or-string accepted)
          limit: 200, budgetMs: 1500,
        }))
        .then((s) => { if (process.env.SW_DEBUG) console.error('[telemetry-sweep]', JSON.stringify(s)); })  // log summary incl. aborted (no silent truncation)
        .catch((e) => { if (process.env.SW_DEBUG) console.error('[startup-maintenance]', e.message); });
    }, 250);
    sweepTimer.unref();   // never keep the process alive for the sweep
  }

  // ── Turn service ─────────────────────────────────────────────────────────────
  // The production capture boundary behind get_turn_skeleton / submit_turn_notes. Both are shared-application
  // operations now: the capture, the epoch-keyed file pair beneath the injected Turn Note root, the coverage
  // validation and the atomic commit all live there, so the two entry points cannot see different Turns and
  // this layer holds no note state. Kept off the HTTP surface and off `prepare_handoff`: ordering the two
  // calls is the sw-handoff skill's job, not the server's.
  const turnService = {
    getTurnSkeleton: () => boundWatcher().getTurnSkeleton(),
    submitTurnNotes: (input) => boundWatcher().submitTurnNotes(input || {}),
  };

  // ── Turn read service ────────────────────────────────────────────────────────
  const turnReadService = createTurnReadService({
    store: resolveStore,
    sessionId: boundSessionId,
    projectId: () => projectId,
    dialogueSource,
    dialogueProjection,
  });

  // ── Synchronous bootstrap ────────────────────────────────────────────────────
  // The binding opens its first session and reads it once before the server is exposed, so the very first
  // /api/status, /api/history and /api/buckets are populated rather than racing a promise. A frame that cannot
  // be applied THROWS out of `createServer` and prevents owner startup: there is no half-started owner, and the
  // caller's startup-failure cleanup skips current-segment finalization.
  // The owner has a first frame or none yet to read, and publishes nothing before it: a first frame that waits for a grammar is the promise `started` is, which
  // the caller awaits before it lists, and which rejects with the cause where the frame cannot be applied.
  binding.onChange(afterChange);
  binding.onFailure(failOwner);
  const bootstrap = binding.start(sessionId, sourceLocator);
  let started = Promise.resolve();
  if (bootstrap === undefined) {
    scheduleStartupMaintenance();
  } else {
    started = bootstrap.then(scheduleStartupMaintenance);
  }

  // startMs goes out as `startedAt` so the CLI writes the SAME timestamp to the state file that
  // /api/health reports — the two report one reading.
  return {
    app, server, sseClients, startPolling, startedAt: startMs, started,
    stopTimers: () => { stopped = true; clearInterval(pollTimer); clearInterval(pingTimer); if (sweepTimer) clearTimeout(sweepTimer); },
    rebind, currentSessionId: boundSessionId, turnService, turnReadService,
    advanceTo, status: statusPayload, statusLines: () => statusLineOf(statusPayload()).split('\n'), buckets, scoreCandidates,
    applyScores: scores => applyScoreBatch(scores).body,
    applyCalibration: applyCalibrationBatch, loadedPayload: formatLoadedHandoff,
    // Listen-time discovery creation. It REPORTS its outcome: the caller decides whether a failure prevents
    // startup or is merely logged.
    publishDiscovery: writeDiscovery,
    // A record the caller wrote itself under this owner's identity, which a switch retires like its own.
    adoptDiscoveryPath: (path) => { publishedDiscoveryPaths.add(path); },
    removeDiscovery,
    publishedDiscoveryPaths: () => [...publishedDiscoveryPaths],
    // One tick, exposed so a test drives reading, the idle gate and live polling deterministically
    // instead of waiting on a timer.
    runPollTick,
    // The Transcript Playback controller this closure owns, exposed so a consumer reads the very ledger the
    // playback status branch merges rather than a copy of it.
    replayController: () => _replayController,
  };
}

// v2.2-C5b test-injection seams (A20): allow tests to inspect SSE client count and override the
// monotonic clock. Each test using them MUST t.after() reset. These are MODULE-LEVEL utilities
// that operate on a server handle returned by createServer.
export function _inspectSseClientsForTest(serverHandle) {
  return serverHandle.sseClients.size;
}

// _setServerTestClock: set a fixed monotonic timestamp for the idle gate. Pass null to reset.
// Module-scoped — the _nowMono closure inside createServer reads _globalTestClockMono on each tick.
export function _setServerTestClock(nowMono) {
  _globalTestClockMono = nowMono;
}

// Pure CLI-arg parser (exported for unit tests). #1: malformed numeric args must NEVER propagate
// as NaN — a NaN lbase forces carried-baseline mode with a NaN total; a NaN/negative
// port misbinds server.listen so PORT= is never printed and the launcher times out at 10s. Each
// numeric field validates with Number.isFinite and falls back to a safe default; drops are reported
// via `warnings` (the caller prints them to stderr — stdout carries the PORT= line the launcher parses).
export function parseArgs(argv) {
  const get = (flag) => { const i = argv.indexOf(flag); return i >= 0 ? argv[i + 1] : null; };
  const warnings = [];

  // lbase: parseInt semantics; non-finite (incl. 'abc') OR negative → null. A negative injected dead
  // makes baseline.total <= 0 → the restart gate's `baseline.total > 0` never passes → permanent
  // calibrating (graceful, not a crash), so reject it up front and auto-detect instead.
  const lbaseRaw = get('--lbase');
  let lbase = null;
  if (lbaseRaw != null) {
    const n = parseInt(lbaseRaw, 10);
    if (Number.isFinite(n) && n >= 0) lbase = n;
    else warnings.push(`ignoring invalid --lbase ${JSON.stringify(lbaseRaw)} (must be >= 0; using auto baseline)`);
  }

  // port: parseInt semantics; non-finite (NaN) or outside [0,65535] → 0 (ephemeral port, never crash).
  // A fractional value is truncated by parseInt (e.g. 80.5 → 80), not rejected — this is intentional.
  const portRaw = get('--port');
  let wantPort = 0;
  if (portRaw != null) {
    const n = parseInt(portRaw, 10);
    if (Number.isFinite(n) && n >= 0 && n <= 65535) wantPort = n;
    else warnings.push(`ignoring invalid --port ${JSON.stringify(portRaw)} (using ephemeral port 0)`);
  }

  return {
    transcript: get('--transcript'),
    project: get('--project'),
    session: get('--session'),
    lbase, wantPort,
    open: argv.includes('--open'),
    warnings,
  };
}

// CLI entry
if (typeof __CLI_BUNDLE__ === 'undefined' && process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const argv = process.argv.slice(2);
  const { transcript, project, session, lbase, wantPort, open, warnings } = parseArgs(argv);
  for (const w of warnings) console.error(`session-watcher: ${w}`); // stderr only — stdout carries PORT=
  // Resolution priority (1:1 session↔transcript binding):
  //   1. --transcript wins (explicit file).
  //   2. --session id → the transcript NAMED for that session (identity, not mtime) under the CC
  //      projects root. This is what keeps the dashboard on THIS session when subagents (each writing
  //      a newer .jsonl) are active. The projects root is the one of `projectsRootOf` — NOT --project, which
  //      carries the repo cwd (CLAUDE_PROJECT_DIR); transcripts live in the encoded-cwd tree there.
  //   3. else newest .jsonl under --project (recursive mtime fallback) — direct CLI use w/o a session.
  const projectsRoot = projectsRootOf();
  const byId = locateTranscript(projectsRoot, session);
  const jsonlPath = transcript
    ? resolve(transcript)
    : (byId || resolveJsonl(resolve(project || projectsRoot)));
  // Bind state to the transcript's basename, the session's ID.
  const sessionId = jsonlPath.endsWith('.jsonl') ? basename(jsonlPath).replace(/\.jsonl$/, '') : (session || 'default');
  const projectId = resolveProjectKey({ claudeProjectDir: process.env.CLAUDE_PROJECT_DIR, cwd: project }) || process.env.CLAUDE_PROJECT_ID || null;
  const projectRoot = project || null;
  void lbase;   // the injected baseline is a retired v1/v2 lever; the Engine anchors `dead` from the Source

  const STATE_FILE = stateFileFor(sessionId);
  let shutdown; // forward-declared for onIdleShutdown reference
  // Store BEFORE the composition: the shared application takes the store as a required construction
  // dependency, and the synchronous bootstrap inside createServer already archives through it.
  try { initStore(); } catch (e) { console.error('[session-watcher] fatal: store init failed —', e.message); process.exit(1); }
  // One read of this process's declaration, handed to the composition that measures under it and to the
  // application that reports its price, so the two cannot name different lifetimes.
  const cacheTtl = resolveClaudeCodeCacheTtl();
  const recordDiagnostics = createDiagnosticsOutlet();
  const binding = createSessionBinding({
    projectsRoot,
    writeDiagnostics: recordDiagnostics,
    compose: ({ id, sourceLocator }) => createWatcherComposition({
      sessionId: id, sourceLocator, projectId, projectRoot, stateDir: PORT_DIR, store: getStore(), cacheTtl,
    }),
  });
  let failOwner;   // forward-declared: the sink is defined below, beside the shutdown it reuses
  const { server, startPolling, sseClients, stopTimers, startedAt, adoptDiscoveryPath, removeDiscovery } = createServer({ binding, pollIntervalMs: 1000, sessionId, projectRoot, projectId, sourceLocator: jsonlPath, cacheTtl, recordDiagnostics, onIdleShutdown: () => shutdown(), onOwnerFatal: (error) => failOwner(error) });
  server.listen(wantPort, '127.0.0.1', () => {   // loopback only — never expose local session data
    const port = server.address().port;
    mkdirSync(PORT_DIR, { recursive: true });
    cleanupLegacyJson(defaultBaseDir());
    // createServer's startedAt (NOT a fresh Date.now()) so the state file's (pid, startedAt) are the values
    // /api/health reports. Written with wx, so a second launch for the SAME sid hits EEXIST and exits rather
    // than clobbering a live owner's port/pid.
    try {
      writeStateFileExclusive(STATE_FILE, { port, pid: process.pid, transcriptPath: jsonlPath, sessionId, startedAt });
      adoptDiscoveryPath(STATE_FILE);
    } catch (e) {
      if (e.code === 'EEXIST') {
        console.error(
          `session-watcher: ${sessionId} already owned — refusing to start. If no live owner (e.g. a prior crash left a stale file), manually delete ${STATE_FILE}.`,
        );
        process.exit(1);
      } // Actionable, not a dead-end: the message names the file to delete.
      throw e;
    }
    console.log(`PORT=${port}`);
    startPolling();
    if (open && !process.env.SW_NO_OPEN) {
      import('node:child_process').then(({ spawn }) => {
        // $BROWSER first (the xdg-open/npm/opener convention), then the platform default. In a
        // devcontainer VS Code sets $BROWSER to a helper that routes to the host browser, so honoring it
        // makes auto-open actually WORK headless instead of merely not-crashing.
        const cmd = process.env.BROWSER
          || (process.platform === 'darwin' ? 'open'
            : process.platform === 'win32' ? 'start'
            : 'xdg-open');
        // A missing opener (headless box: no $BROWSER and no `open`/`xdg-open`) makes the child emit
        // 'error'. Opening the dashboard is best-effort, so the failure is handled here rather than left
        // to the process-level uncaughtException handler; the user clicks the printed URL instead.
        const opener = spawn(cmd, [`http://127.0.0.1:${port}`], { detached: true, stdio: 'ignore' });
        opener.on('error', () => {});
        opener.unref();
      }).catch(() => {}); // dynamic import failure must not crash the server either
    }
  });

  shutdown = function shutdown({ code = 0 } = {}) {
    stopTimers();
    for (const c of sseClients) { try { c.end(); } catch {} }
    try { flushAll(); } catch {}  // persist in-memory ledgers while store is still open
    closeStoreGlobal();
    removeDiscovery();
    server.close(() => process.exit(code));
    setTimeout(() => process.exit(code), 2000).unref();
  };

  // The CLI owner's owner-fatal sink. Without one, `createServer`'s guard stopped the poll timer and returned:
  // polling was dead forever while the HTTP server and the discovery record stayed live, so the owner went on
  // advertising itself as alive while serving frozen state — worse than the baseline, which caught the throw
  // and kept polling. Same shape as the in-process owner: report, clean up, exit NONZERO so a supervisor and
  // the discovery record both stop pointing at a stopped owner. A fresh owner rebuilds from the Source.
  failOwner = function failOwner(error) {
    console.error('[session-watcher] fatal:', error?.message || error);
    shutdown({ code: 1 });
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);

  // Process-level last-resort boundary (final-review Important #1, belt-and-suspenders): keep the
  // long-lived daemon alive across any throw/rejection the poll-loop try/catch or a route boundary
  // didn't catch — do NOT exit. Registered ONLY here in the bootstrap branch (same rationale as the
  // signal handlers above): an embedding test/host that imports createServer must not inherit a
  // process-level handler that silently swallows ITS crashes. Log under SW_DEBUG, otherwise swallow.
  process.on('uncaughtException', (e) => { if (process.env.SW_DEBUG) console.error('[uncaught]', e); });
  process.on('unhandledRejection', (e) => { if (process.env.SW_DEBUG) console.error('[unhandled]', e); });
}
