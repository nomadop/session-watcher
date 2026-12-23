// bin/replay-server.js
/**
 * Replay-only server: stripped createServer() for CLI use.
 * - In-memory SQLite (no disk writes)
 * - No port-discovery state files
 * - No live poll timer
 * - No hook installation
 * - Auto-starts replay via POST /api/replay/start on server ready
 * - Single ReplayController ownership: server's internal _replayController closure
 */
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openReplaySource } from '../replay-assembly.js';
import { createDiagnosticsOutlet, createServer, createWatcherComposition } from '../server.js';
import { createSessionBinding } from '../lib/harness/claude-code/session-binding.js';
import { resolveClaudeCodeCacheTtl } from '../lib/harness/claude-code/cache-ttl.js';
import { initStore, closeStoreGlobal, getStore } from '../lib/store.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

/**
 * @param {{ transcriptPath: string, speed?: number, port?: number }} opts
 * @returns {Promise<{ server: import('http').Server, url: string, totalSteps: number, stop: () => Promise<void> }>}
 */
export async function startReplayServer({ transcriptPath, speed = 20, port = 0 }) {
  // Validate the source has usage events BEFORE allocating resources
  const { harness, index } = openReplaySource(transcriptPath);
  if (index.length === 0) {
    throw new Error(`No usage events found in ${transcriptPath}.`);
  }
  // The owner pair's bootstrap reads its locator as a Claude Code transcript, so a DSH log is never its locator.
  const ownerLocator = harness === 'dsh' ? null : transcriptPath;

  // In-memory store — zero disk footprint
  initStore(':memory:');

  let cleanedUp = false;

  // One read of this process's declaration, handed to the owner composition and to the application that
  // reports its price, so the pair cannot name different lifetimes.
  const cacheTtl = resolveClaudeCodeCacheTtl();

  // The shared application, through the host's own composition root. The live driver is irrelevant here —
  // Transcript Playback installs its OWN application and driver pair inside the replay route — but the owner
  // still needs one, and this is the same factory every other host path uses. The binding locates no other
  // transcript: the file named is the only one read.
  const recordDiagnostics = createDiagnosticsOutlet();
  const binding = createSessionBinding({
    writeDiagnostics: recordDiagnostics,
    compose: ({ id, sourceLocator }) => createWatcherComposition({
      sessionId: id, sourceLocator, projectId: null, projectRoot: process.cwd(), stateDir: null, store: getStore(), cacheTtl,
    }),
  });

  // D3 fix: resolve publicDir relative to THIS file's location.
  // In source mode: bin/ → ../public (= ROOT/public).
  // In bundle: dist/bin/ → ../public (= dist/public, which build copies there).
  const publicDir = join(__dirname, '..', 'public');

  // Create the HTTP server (reuses existing createServer factory)
  // DO NOT call startPolling() — pollIntervalMs=0 disables it
  // DO NOT write state files (port-discovery happens in server.js's CLI entry, not createServer)
  const { server, stopTimers, sseClients } = createServer({
    binding,
    recordDiagnostics,
    pollIntervalMs: 0,
    sessionId: 'replay',
    onIdleShutdown: null,
    projectRoot: process.cwd(),
    sourceLocator: ownerLocator,
    stateDir: null,
    publicDir,
    cacheTtl,
    disableTelemetrySweep: true,
  });

  // Listen — reject on EADDRINUSE or other bind errors
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      server.removeListener('error', reject);
      resolve();
    });
  });

  const addr = server.address();
  const url = `http://127.0.0.1:${addr.port}`;

  // Start replay via the server's own API endpoint — this creates and starts
  // the SINGLE ReplayController inside createServer's closure. The `transcript`
  // field tells it which file to replay.
  const startRes = await fetch(`${url}/api/replay/start`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ transcript: transcriptPath, speed }),
  });
  if (!startRes.ok) {
    const err = await startRes.json().catch(() => ({}));
    // Cleanup on startup failure
    closeStoreGlobal();
    server.close();
    throw new Error(`Failed to start replay: ${err.error || startRes.statusText}`);
  }

  // Idempotent stop() for clean shutdown
  const stop = () => {
    if (cleanedUp) return Promise.resolve();
    cleanedUp = true;
    return new Promise((resolve) => {
      // Stop replay via API (stops the controller's timer)
      fetch(`${url}/api/replay/stop`, { method: 'POST' }).catch(() => {});
      stopTimers();
      for (const client of sseClients) { try { client.end(); } catch {} }
      server.close(() => {
        closeStoreGlobal();
        resolve();
      });
      // Force-resolve after 2s if server.close hangs (e.g. dangling connections)
      setTimeout(() => { closeStoreGlobal(); resolve(); }, 2000).unref();
    });
  };

  return { server, url, totalSteps: index.length, stop };
}
