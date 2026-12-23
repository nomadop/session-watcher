// lib/harness/claude-code/dialogue-source.js — Claude Code DialogueSource Adapter.
// A read-only pull path: one call reads the complete Source, reconstructs it with fresh state, and
// resolves to a detached canonical multi-epoch observation snapshot. The Adapter is the only
// interpreter of `sourceLocator`; Claude Code uses the transcript path, whose file name is the session id.
// A transcript moves between project directories, so a path that does not open is looked for under that
// name (`transcript-locator.js`) and read from where it now is.

import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { locateTranscript, projectsRootOf } from './transcript-locator.js';
import { readClaudeCodeRows, reduceClaudeCodeSnapshot } from './transcript-observation.js';

export function createClaudeCodeDialogueSource({
  readFile = readFileSync, locate = sessionId => locateTranscript(projectsRootOf(), sessionId),
} = {}) {
  // The bytes of the Source, or null where neither its path nor the place its session's transcript now is opens.
  function acquire(sourceLocator) {
    try { return readFile(sourceLocator); } catch { /* moved or gone: located by its name */ }
    const moved = typeof sourceLocator === 'string' ? locate(basename(sourceLocator, '.jsonl')) : null;
    if (moved === null) return null;
    try { return readFile(moved); } catch { return null; }
  }

  return {
    async read(sourceLocator) {
      // File acquisition failure is a read result, not application health, and not a reducer invariant
      // failure: only the acquisition itself is guarded.
      const buffer = acquire(sourceLocator);
      if (buffer === null) return { status: 'unavailable', observations: [] };
      // A sealed read accepts a final row without LF; each call parses the Source afresh, so the values
      // it returns share nothing with an earlier read or with reducer state.
      const rows = readClaudeCodeRows(buffer, { atEof: true }).rows;
      return { status: 'ok', observations: reduceClaudeCodeSnapshot(rows).observations };
    },
  };
}
