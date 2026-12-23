// Lifecycle probe — lightweight instrumentation of the SW MCP's tool calls.
// Activated by SW_PROBE=1 environment variable. Zero cost when off.
// Writes append-only NDJSON to ~/.session-watcher/lifecycle-probe.jsonl
import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';

const ACTIVE = process.env.SW_PROBE === '1';
const STATE_DIR = process.env.SW_STATE_DIR || join(homedir(), '.session-watcher');
const PROBE_LOG = join(STATE_DIR, 'lifecycle-probe.jsonl');

function emit(source, data) {
  if (!ACTIVE) return;
  const line = JSON.stringify({ ts: Date.now(), source, ...data }) + '\n';
  try {
    mkdirSync(STATE_DIR, { recursive: true });
    appendFileSync(PROBE_LOG, line);
  } catch { /* probe must never fail loudly */ }
}

// ── MCP tool call probe ──────────────────────────────────────────────────────
// Call from index.js in the reply() wrapper or each tool handler.
export function probeMcp({ tool, envSessionId, serverSessionId, serverTranscript }) {
  if (!ACTIVE) return;
  emit('mcp', {
    tool,
    session_id_env: envSessionId?.slice(0, 12) || null,
    server_session_id: serverSessionId?.slice(0, 12) || null,
    server_transcript: serverTranscript ? serverTranscript.split('/').slice(-2).join('/') : null,
    pid: process.pid,
  });
}
