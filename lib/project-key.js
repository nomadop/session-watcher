// lib/project-key.js
import { resolve } from 'node:path';

/**
 * Resolve a canonical project key from available environment signals.
 */
export function resolveProjectKey({ claudeProjectDir, cwd } = {}) {
  const raw = claudeProjectDir || cwd;
  if (!raw) return null;
  return resolve(raw); // canonical absolute, trailing slash stripped by path.resolve
}
