#!/usr/bin/env node
import { pathToFileURL, fileURLToPath } from 'node:url';
import { realpathSync, readFileSync, unlinkSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { probeMcp } from './lib/probe.js';
import { PLUGIN_VERSION } from './lib/version.js';
import { HISTORY_GREP_WORDS, queryLiteralsOf } from './lib/history-grep.js';
import { KEYWORDS_WORDS } from './lib/handoff-keywords.js';
import { HISTORY_RANGE_PATTERN, HISTORY_RANGE_WORDS } from './lib/history-range.js';
import { HISTORY_LOCATE_WORDS } from './lib/history-locate.js';
import { HISTORY_TOPICS_WORDS } from './lib/history-topics.js';
import { HISTORY_NOTES_WORDS } from './lib/history-notes.js';
import { parseLineagePositions } from './lib/lineage-headlines.js';
import { HISTORY_QUERY_MESSAGE, INVALID_RANGE_MESSAGE, TOPICS_QUERY_MESSAGE, UNUSABLE_POSITIONS_MESSAGE } from './lib/turn-tool-recovery.js';
import { APPLY_SCORES_WORDS, bucketSummaryText, scoreBatchOf, scoreCandidatesText, statusDigest } from './lib/wire.js';
import { realPathOf } from './lib/real-path.js';
import { SCORE_TIERS } from './lib/resource-key.js';
// Re-export launcher functions for backward compatibility (tests, manual usage)
export { stateFileFor, sessionIdOf, probeHealth, readState, watcherStatus, getBucketSummary, prepareHandoff, loadHandoff, rotateSession } from './lib/launcher.js';

// The read surface over a loaded handoff's lineage: turn history and the lineage map. Each resolves its own
// lineage from the newest handoff delivered into this session, so none takes a lineage identifier: a caller that never loaded a handoff is told
// that none is loaded instead of a guessable integer. Keeping this registration in index.js follows the
// project's single-file MCP-host rule; exporting the bounded helper lets tests use the real SDK without
// spawning stdio or starting the dashboard.
export function registerTurnReadTools({ mcpServer, z, turnReadService, reply, replyText }) {
  // The notes answer as the text a model reads; a failure is a thrown sentence, which the SDK carries as the tool's error.
  mcpServer.registerTool('history_notes', {
    description: HISTORY_NOTES_WORDS.tool,
    inputSchema: {
      range: z.string().regex(HISTORY_RANGE_PATTERN, INVALID_RANGE_MESSAGE).optional().describe(HISTORY_RANGE_WORDS),
    },
    annotations: { readOnlyHint: true },
  }, async (input) => replyText(await turnReadService.historyNotes(input || {})));

  mcpServer.registerTool('history_grep', {
    description: HISTORY_GREP_WORDS.tool,
    inputSchema: {
      q: z.union([z.string(), z.array(z.string())]).refine(v => queryLiteralsOf(v) !== null, { message: HISTORY_QUERY_MESSAGE }).optional().describe(HISTORY_GREP_WORDS.q),
      topic: z.string().optional().describe(HISTORY_GREP_WORDS.topic),
      range: z.string().regex(HISTORY_RANGE_PATTERN, INVALID_RANGE_MESSAGE).optional().describe(HISTORY_RANGE_WORDS),
    },
    annotations: { readOnlyHint: true },
  }, async (input) => replyText(await turnReadService.historyGrep(input || {})));

  mcpServer.registerTool('history_locate', {
    description: HISTORY_LOCATE_WORDS.tool,
    inputSchema: {
      q: z.union([z.string(), z.array(z.string())]).refine(v => queryLiteralsOf(v) !== null, { message: HISTORY_QUERY_MESSAGE }).describe(HISTORY_LOCATE_WORDS.q),
      range: z.string().regex(HISTORY_RANGE_PATTERN, INVALID_RANGE_MESSAGE).optional().describe(HISTORY_RANGE_WORDS),
    },
    annotations: { readOnlyHint: true },
  }, async (input) => replyText(await turnReadService.historyLocate(input || {})));

  mcpServer.registerTool('history_topics', {
    description: HISTORY_TOPICS_WORDS.tool,
    inputSchema: {
      query: z.union([z.string(), z.array(z.string())]).refine(v => queryLiteralsOf(v) !== null, { message: TOPICS_QUERY_MESSAGE }).optional().describe(HISTORY_TOPICS_WORDS.query),
      folder: z.string().optional().describe(HISTORY_TOPICS_WORDS.folder),
    },
    annotations: { readOnlyHint: true },
  }, async (input) => replyText(await turnReadService.historyTopics(input || {})));

  mcpServer.registerTool('lineage_headlines', {
    description: 'Read the headlines of chosen sessions of the lineage behind the handoff loaded into this session, '
      + 'such as an omitted run of the load reply\'s lineage. Returns one entry per chosen lineage member, oldest '
      + 'to newest.',
    inputSchema: {
      k: z.string().refine((v) => parseLineagePositions(v) !== null, { message: UNUSABLE_POSITIONS_MESSAGE }).describe(
        'Positions in the lineage, as numbers and closed ranges separated by commas, such as "3", "2-5" or '
        + '"1,4-6". Each number is the k of an S{k} label and must name a session that has a headline.'),
    },
    annotations: { readOnlyHint: true },
  }, async (input) => reply(await turnReadService.lineageHeadlines(input || {})));
}

// MCP wiring — only when run as the entrypoint (not when imported by tests).
// Use realpath to handle symlinks (e.g. devcontainer plugin cache symlink).
const __selfReal = realpathSync(fileURLToPath(import.meta.url));
const __argvReal = (() => { try { return realpathSync(process.argv[1]); } catch { return ''; } })();
if (__selfReal === __argvReal) {
  const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js');
  const { StdioServerTransport } = await import('@modelcontextprotocol/sdk/server/stdio.js');
  const { z } = await import('zod');
  const { withLoadRecovery } = await import('./lib/turn-tool-recovery.js');

  // ── In-process watcher + Express server ──────────────────────────────────
  // MCP tools delegate to the in-process server via loopback fetch.
  {
    const { createServer, createWatcherComposition, createDiagnosticsOutlet, resolveBySessionId, PORT_DIR } = await import('./server.js');
    const { initStore, closeStoreGlobal, getStore } = await import('./lib/store.js');
    const { flushAll } = await import('./lib/rate-lamp-manager.js');

    const { resolveProjectKey } = await import('./lib/project-key.js');
    const { resolveClaudeCodeCacheTtl } = await import('./lib/harness/claude-code/cache-ttl.js');

    const sessionId = process.env.CLAUDE_CODE_SESSION_ID || 'default';
    const projectsRoot = join(homedir(), '.claude', 'projects');
    // NO /dev/null fallback: an unresolved locator is null, and the host's own acquisition retries it on
    // every poll tick until Claude Code has written the file.
    const transcriptPath = resolveBySessionId(projectsRoot, sessionId);
    const cwd = process.cwd();
    const projectId = resolveProjectKey({ claudeProjectDir: process.env.CLAUDE_PROJECT_DIR, cwd });
    // effectiveStateDir mirrors createServer's own resolution (stateDir || PORT_DIR)
    const effectiveStateDir = process.env.SW_STATE_DIR || PORT_DIR;

    // Store BEFORE the composition and before bootstrap: the shared application takes the store as a
    // required construction dependency, and the synchronous bootstrap inside createServer archives any
    // segment the Source already closed — with replay provenance, because those epochs already ended.
    try { initStore(); } catch (e) { console.error('[session-watcher] fatal: store init failed —', e.message); process.exit(1); }

    const { symbolPort } = await import('./lib/symbol-outline.js');

    // The harness spawns this MCP host as a child process, so its environment carries the harness's own
    // prompt-cache declaration and reading it here reads the declaration that prices these calls. One read,
    // handed to the composition that measures under it and to the application that reports its price.
    const cacheTtl = resolveClaudeCodeCacheTtl();
    // The owner's one outlet, so what the file valuation reports reaches the stderr lines the owner's frames write, under the same first-of-a-code rule.
    const recordDiagnostics = createDiagnosticsOutlet();
    const watcher = createWatcherComposition({
      sessionId, sourceLocator: transcriptPath, projectId, projectRoot: cwd,
      stateDir: effectiveStateDir, store: getStore(),
      cacheTtl, symbols: symbolPort, onDiagnostic: diagnostic => recordDiagnostics([diagnostic]), persistResourceScores: true,
    });

    let cleanup;   // forward-declared: the owner-fatal sink and the signal handlers all call it
    // One owner-fatal sink shared by post-bootstrap polling and rotation: report, run non-finalizing
    // cleanup, exit nonzero. The current segment is deliberately NOT finalized — the failure means the
    // application refused a transition, so a fresh owner rebuilds it from the Source instead.
    const failOwner = (error) => {
      console.error('[session-watcher] fatal:', error?.message || error);
      try { cleanup({ finalizeCurrentSegment: false }); } catch { /* cleanup is best-effort here */ }
      process.exit(1);
    };

    // A bootstrap acquisition or application error throws out of createServer or rejects `started` and prevents owner
    // startup. Startup-failure cleanup also skips current-segment finalization.
    let handle;
    try {
      handle = createServer({
        watcher,
        pollIntervalMs: 1000,
        sessionId,
        projectsRoot,
        projectRoot: cwd,
        projectId,
        sourceLocator: transcriptPath,
        stateDir: process.env.SW_STATE_DIR || null,
        cacheTtl,
        onOwnerFatal: failOwner,
        recordDiagnostics,
      });
      await handle.started;
    } catch (error) {
      console.error('[session-watcher] fatal: owner startup failed —', error?.message || error);
      try { closeStoreGlobal(); } catch { /* nothing durable to lose */ }
      process.exit(1);
    }
    const {
      server, startPolling, sseClients, stopTimers, doRotation, currentSessionId,
      turnService, turnReadService, publishDiscovery, publishedDiscoveryPaths, closeCurrentSegment,
    } = handle;

    // ONE idempotent cleanup. Its ORDER is fixed; its trigger selects only whether the current segment is
    // finalized. Normal shutdown finalizes; startup failure, owner-fatal and the process-exit fallback do
    // not. A finalization or flush failure does not stop the later steps — the Store must still close.
    let cleaned = false;
    cleanup = ({ finalizeCurrentSegment = true } = {}) => {
      if (cleaned) return;
      cleaned = true;
      // 1. Stop ingress and timers.
      stopTimers();
      for (const c of sseClients) { try { c.end(); } catch { /* already destroyed */ } }
      sseClients.clear();
      // 2. Terminal application finalization, when this trigger asks for it.
      if (finalizeCurrentSegment) {
        try { closeCurrentSegment(); }
        catch (e) { if (process.env.SW_DEBUG) console.error('[cleanup finalize]', e?.message || e); }
      }
      // 3. Rate Lamp checkpoint, while the Store is still open: the coalesced write-behind may hold progress
      // that has not fired, and a restart must not integrate historical samples to recover it.
      try { flushAll(); } catch (e) { if (process.env.SW_DEBUG) console.error('[cleanup flush]', e?.message || e); }
      // 4. Close Store, SSE and discovery.
      try { closeStoreGlobal(); } catch (e) { if (process.env.SW_DEBUG) console.error('[cleanup store]', e?.message || e); }
      // Only the paths this owner actually published, and only after the pid check: a path derived from the
      // current session id could name a record a live sibling owns after a failed rotation publication.
      for (const stateFile of publishedDiscoveryPaths()) {
        try {
          const st = JSON.parse(readFileSync(stateFile, 'utf8'));
          if (st.pid === process.pid) unlinkSync(stateFile);
        } catch { /* already gone, or another owner's */ }
      }
    };

    // SIGTERM and SIGINT bypass the grace period, run the same cleanup once, and exit normally.
    process.on('SIGTERM', () => { cleanup(); process.exit(0); });
    process.on('SIGINT', () => { cleanup(); process.exit(0); });
    // The process-exit fallback does NOT finalize: by the time it runs an explicit path has usually already
    // owned the result through the `cleaned` guard, and an uncaught exit is not a clean segment end.
    process.on('exit', () => cleanup({ finalizeCurrentSegment: false }));

    // stdin EOF grace period: keep the owner alive after CC disconnects stdio, so /resume within that window
    // still finds the discovery record and a working port. HTTP, discovery, polling and rotation all stay
    // ACTIVE until the timer expires. The first EOF starts it; later EOFs do nothing.
    const STDIN_GRACE_MS = Number(process.env.SW_GRACE_MS) || 2 * 60 * 60 * 1000; // default 2 hours
    let stdinEnded = false;
    process.stdin.on('end', () => {
      if (stdinEnded) return;
      stdinEnded = true;
      console.error(`[session-watcher] stdin EOF — grace period started (${STDIN_GRACE_MS / 60000}min)`);
      setTimeout(() => { cleanup(); process.exit(0); }, STDIN_GRACE_MS).unref();
    });

    server.listen(0, '127.0.0.1', () => {
      mkdirSync(effectiveStateDir, { recursive: true });
      // Listen-time discovery creation. Its FAILURE prevents owner startup and runs owner cleanup without
      // finalizing the current segment: an owner no consumer can find is worse than no owner, and the
      // segment it would archive is still intact in the Source for the next one to rebuild.
      const published = publishDiscovery();
      if (!published.ok) {
        console.error('[session-watcher] fatal: discovery state file could not be created —', published.error?.message);
        cleanup({ finalizeCurrentSegment: false });
        process.exit(1);
      }
      startPolling();
    });

    // Register MCP tools that delegate to the in-process server via loopback
    const mcpServer = new McpServer({ name: 'session-watcher', version: PLUGIN_VERSION });
    const reply = (obj) => ({ content: [{ type: 'text', text: JSON.stringify(obj) }] });
    // The two lists of resources answer as the text a model reads; an error body stays JSON, as every tool's does.
    const textReply = (text) => ({ content: [{ type: 'text', text }] });
    // A file is written from this process's working directory, the project root the watcher measures under, or from `~/` under the home directory the Working Tree reads `~` as.
    const places = { cwd, home: homedir() };
    const probeCall = (tool) => probeMcp({
      tool,
      envSessionId: process.env.CLAUDE_CODE_SESSION_ID,
    });

    const inprocFetch = async (path, opts = {}) => {
      // Wait briefly for the server to be ready (port assigned after listen callback)
      let retries = 0;
      while (!server.listening && retries < 30) {
        await new Promise(r => setTimeout(r, 100));
        retries++;
      }
      const port = server.address()?.port;
      if (!port) return { error: 'server_not_ready' };
      const url = `http://127.0.0.1:${port}${path}`;
      const res = await fetch(url, opts);
      return res.json();
    };

    mcpServer.registerTool('watcher_status', {
      description: "Report whether the Session Watcher is running, the dashboard URL where the host serves one, and one session's current reading: lamp, phase (the wallet clock's), br, u, gEma (smoothed context growth, tokens per call), L, B, model and alert.",
      inputSchema: {},
      annotations: { readOnlyHint: true },
    }, async () => {
      probeCall('watcher_status');
      const port = server.address()?.port;
      if (!port) return reply({ running: false });
      // A failed status read is not caught: the SDK turns the throw into an `isError` result, and a body that is no status payload makes `statusDigest` throw rather than pass for a measuring reading.
      // The session id is read after the status, which carries none, so a rotation between the two can pair a reading with the other id.
      const status = await inprocFetch('/api/status');
      const reading = statusDigest(status);
      return reply({ running: true, url: `http://127.0.0.1:${port}`, sessionId: currentSessionId(), reading, cacheTtl: status.cacheTtl });
    });
    mcpServer.registerTool('get_bucket_summary', {
      description: "List what the session's current context holds: each file and skill with its token size, beside the session id and the segment.",
      inputSchema: {},
      annotations: { readOnlyHint: true },
    }, async () => {
      probeCall('get_bucket_summary');
      const body = await inprocFetch('/api/buckets');
      return body.error ? reply(body) : textReply(bucketSummaryText(body, body.session_id, places));
    });
    mcpServer.registerTool('get_score_candidates', {
      description: 'List the resources the session holds and the tier each counts at.',
      inputSchema: {},
      annotations: { readOnlyHint: true },
    }, async () => {
      probeCall('get_score_candidates');
      const body = await inprocFetch('/api/score-candidates');
      return body.error ? reply(body) : textReply(scoreCandidatesText(body.candidates, places));
    });
    mcpServer.registerTool('apply_scores', {
      description: APPLY_SCORES_WORDS.tool,
      // `z.any()` keeps the dynamic keys, an own `__proto__` among them, for the route's own check.
      inputSchema: {
        scores: z.any().describe(APPLY_SCORES_WORDS.scores),
        others: z.enum(SCORE_TIERS).optional().describe(APPLY_SCORES_WORDS.others),
      },
      annotations: { readOnlyHint: false },
    }, async ({ scores, others }) => {
      probeCall('apply_scores');
      const choices = await inprocFetch('/api/score-candidates');
      if (choices.error) return reply(choices);
      const { batch, refusal } = scoreBatchOf(scores, others, { listed: choices.candidates, held: choices.held }, places, realPathOf);
      const body = await inprocFetch('/api/user-overrides', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ scores: batch }),
      });
      if (body.error === 'invalid_scores') return reply(refusal(body.rejected));
      return reply(body.error ? body : { changed: body.changed });
    });
    mcpServer.registerTool('prepare_handoff', {
      description: 'Store a handoff of the current work before the context reset the host offers. It keeps the files and skills the tiers set by apply_scores give, and returns the load token the next segment restores it by.',
      // Passthrough, so a name `prepare_handoff` no longer takes reaches the route that refuses it.
      inputSchema: z.object({
        load_token: z.string().optional().describe('Token of a handoff to revise. Its kept files and skills are always taken afresh from the current tiers, so the token alone is a complete call after a rescore; summary and next_task change only where passed. An undelivered handoff keeps its token; a delivered one is immutable, so the revision is a new handoff under a new token. Omit to create one.'),
        summary: z.string().optional().describe('Structured summary of the current work state'),
        next_task: z.string().optional().describe('The task the handoff carries on, in one line, such as the user\'s request under way; handoffs are listed and found by it. On a revision "" clears it'),
        // Any value: what has no shape is refused item by item in the answer, never by this schema.
        keywords: z.any().optional().describe(KEYWORDS_WORDS.keywords),
      }).passthrough(),
      annotations: { readOnlyHint: false },
    }, async (input) => {
      probeCall('prepare_handoff');
      return reply(await inprocFetch('/api/handoff/prepare', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(input),
      }));
    });
    mcpServer.registerTool('load_handoff', {
      description: 'Retrieve a prepared handoff package by token, by free-text search, or — with neither given — '
        + 'by auto-match over undelivered handoffs of this project from other sessions. A retrieved package carries '
        + 'the lineage behind it, oldest to newest, as the headlines of the newest sessions within a budget, ahead of '
        + 'them the older sessions collapsed into runs marked omitted, beside the notes of its newest history.',
      inputSchema: {
        load_token: z.string().optional().describe('Semantic token from prepare_handoff (exact match)'),
        query: z.string().optional().describe('Free-text search when the token is unknown; returns top matches'),
        query_mode: z.enum(['plain', 'advanced']).optional().describe('plain (default) escapes input; advanced passes raw FTS5 syntax'),
      },
      annotations: { readOnlyHint: false },
    }, async (input) => {
      probeCall('load_handoff');
      const qs = new URLSearchParams(Object.entries(input).filter(([, v]) => v != null)).toString();
      return reply(withLoadRecovery(await inprocFetch(`/api/handoff/load${qs ? '?' + qs : ''}`)));
    });

    // Turn queue capture. Both tools call the in-process turnService directly (no HTTP route exists for
    // them) and omit probeCall. submit_turn_notes returns its four expected failures as data; anything
    // else propagates as a standard MCP error rather than a fifth response shape.
    mcpServer.registerTool('get_turn_skeleton', {
      description: 'Write the current context epoch to a skeleton file and a notes file with one `## NOTE[T]` heading per block to fill, and return both paths, the snapshot id to submit against, and the protocol for filling them.',
      inputSchema: {},
      // Not read-only: it creates a directory under the state dir and writes both files.
      annotations: { readOnlyHint: false },
    }, async () => reply(await turnService.getTurnSkeleton()));

    mcpServer.registerTool('submit_turn_notes', {
      description: 'Commit the notes file the latest get_turn_skeleton wrote. Session Watcher locates that file itself, so no note text crosses the wire. All-or-nothing: every NOTE section must hold a note — in the notes file or stored by an earlier submission — and the snapshot must still be current.',
      inputSchema: {
        snapshot_id: z.string().describe('snapshot_id from get_turn_skeleton'),
      },
      annotations: { readOnlyHint: false },
    }, async (input) => reply(await turnService.submitTurnNotes(input)));

    registerTurnReadTools({ mcpServer, z, turnReadService, reply, replyText: textReply });

    mcpServer.registerTool('rotate_session', {
      description: 'Rotate the watcher to a new session (fallback for hook HTTP failure).',
      inputSchema: {
        session_id: z.string().describe('The NEW session ID'),
        transcript_path: z.string().optional().describe('Explicit transcript path'),
      },
      annotations: { readOnlyHint: false },
    }, async ({ session_id, transcript_path }) => {
      return reply(await doRotation(session_id, transcript_path));
    });

    await mcpServer.connect(new StdioServerTransport());
    console.error('session-watcher MCP server ready');
  }
}
