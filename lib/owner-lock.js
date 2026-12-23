// lib/owner-lock.js — the owner lock of a session: one process at a time holds a session, the sole writer of its Rate Lamp ledger.
// The lock is an exclusive SQLite transaction on `<stateDir>/<safeSessionId>.owner`. The kernel releases it when its holder ends, however it
// ends, so there is no stale lock to take over, and the file is never deleted. Its holders are the Claude Code owner (`owner.js`), and its
// reader besides them the state reaper, which keeps a session whose lock is held.

import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

/** How long a taker waits for a lock another process holds before it gives up. */
export const OWNER_LOCK_WAIT_MS = 5000;
const RETRY_MS = 50;
const SQLITE_BUSY = 5;

// The paths this process holds, so a probe answers for them without opening them.
const heldHere = new Set();

/**
 * A session id as a filename segment of the state directory: one that could leave the directory becomes `__invalid_session__`.
 */
export function safeSessionId(sessionId) {
  const s = String(sessionId ?? '');
  if (!s || s === '.' || s === '..' || /[/\\\0]/.test(s) || s.includes('..')) return '__invalid_session__';
  return s;
}

export const ownerLockPath = (stateDir, sessionId) => join(stateDir, `${safeSessionId(sessionId)}.owner`);

// The lock of `path`, or null while another connection holds it. Any other failure of the file throws.
function tryAcquire(path) {
  const db = new DatabaseSync(path);
  try {
    db.exec('BEGIN EXCLUSIVE');
  } catch (error) {
    db.close();
    if (error.errcode === SQLITE_BUSY) return null;
    throw error;
  }
  heldHere.add(path);
  return {
    release() {
      if (!heldHere.delete(path)) return;
      db.close();
    },
  };
}

/**
 * The owner lock of `sessionId`, waiting up to `waitMs` for another holder to end: `{ release() }`, or null when it never did.
 */
export async function acquireOwnerLock(stateDir, sessionId, { waitMs = OWNER_LOCK_WAIT_MS } = {}) {
  mkdirSync(stateDir, { recursive: true });
  const path = ownerLockPath(stateDir, sessionId);
  const deadline = performance.now() + waitMs;
  for (;;) {
    const lock = tryAcquire(path);
    if (lock !== null || performance.now() >= deadline) return lock;
    await new Promise(resolve => setTimeout(resolve, RETRY_MS));
  }
}

/**
 * Whether some process, this one included, holds the lock of `sessionId`. A lock file that cannot be probed answers held, which keeps its session.
 */
export function isOwnerLockHeld(stateDir, sessionId) {
  const path = ownerLockPath(stateDir, sessionId);
  if (heldHere.has(path)) return true;
  if (!existsSync(path)) return false;
  try {
    const lock = tryAcquire(path);
    if (lock === null) return true;
    lock.release();
    return false;
  } catch {
    return true;
  }
}
