// lib/harness/claude-code/transcript-locator.js — where Claude Code keeps the transcript of a session. The session id is the transcript's
// identity: its file is `<session id>.jsonl` in one project directory under the projects root, and the directory can change while the session
// lives, so a known path is only where the file was last found. A read that cannot open its path looks here again.

import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

/** The projects root of the Claude Code this process serves: `projects` under `CLAUDE_CONFIG_DIR`, else under `~/.claude`. */
export function projectsRootOf(env = process.env) {
  return join(env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'projects');
}

/**
 * The path of `<sessionId>.jsonl` in a project directory directly under `projectsRoot`, or null where none holds it: for a root that cannot be
 * read, and for an id that names no transcript (none, the `default` a host without a session id answers, or one holding a path separator). It never throws.
 */
export function locateTranscript(projectsRoot, sessionId) {
  if (!sessionId || sessionId === 'default' || /[/\\]/.test(sessionId)) return null;
  let projects;
  try { projects = readdirSync(projectsRoot, { withFileTypes: true }); } catch { return null; }
  for (const project of projects) {
    if (!project.isDirectory()) continue;
    const path = join(projectsRoot, project.name, `${sessionId}.jsonl`);
    if (existsSync(path)) return path;
  }
  return null;
}
