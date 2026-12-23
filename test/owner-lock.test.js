// The owner lock of a session, held in one process and seen from another.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { acquireOwnerLock, isOwnerLockHeld, ownerLockPath } from '../lib/owner-lock.js';

function stateDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'sw-lock-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// A process that takes the lock of `sid` and holds it until it is killed.
function holder(t, dir, sid) {
  const child = spawn(process.execPath, ['--input-type=module', '-e', `
    import { acquireOwnerLock } from ${JSON.stringify(new URL('../lib/owner-lock.js', import.meta.url).href)};
    const lock = await acquireOwnerLock(${JSON.stringify(dir)}, ${JSON.stringify(sid)});
    process.stdout.write(lock ? 'held\\n' : 'refused\\n');
    setInterval(() => {}, 1000);
  `], { stdio: ['ignore', 'pipe', 'inherit'] });
  t.after(() => child.kill('SIGKILL'));
  const said = new Promise(resolve => child.stdout.once('data', chunk => resolve(String(chunk).trim())));
  return { child, said, exited: new Promise(resolve => child.once('exit', resolve)) };
}

test('a lock held by another process is refused after the wait, and taken once that process is killed', async (t) => {
  const dir = stateDir(t);
  const other = holder(t, dir, 'sid-a');
  assert.equal(await other.said, 'held');
  assert.equal(await acquireOwnerLock(dir, 'sid-a', { waitMs: 200 }), null);
  assert.equal(isOwnerLockHeld(dir, 'sid-a'), true);

  other.child.kill('SIGKILL');
  await other.exited;
  assert.ok(existsSync(ownerLockPath(dir, 'sid-a')), 'the file stays');
  assert.equal(isOwnerLockHeld(dir, 'sid-a'), false);
  const lock = await acquireOwnerLock(dir, 'sid-a', { waitMs: 0 });
  assert.notEqual(lock, null);
  lock.release();
});

test('a lock this process holds reads as held and stays held after the probe, and a released one does not', async (t) => {
  const dir = stateDir(t);
  const lock = await acquireOwnerLock(dir, 'sid-b', { waitMs: 0 });
  assert.equal(isOwnerLockHeld(dir, 'sid-b'), true);
  const other = holder(t, dir, 'sid-b');
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.equal(isOwnerLockHeld(dir, 'sid-b'), true);
  lock.release();
  assert.equal(await other.said, 'held', 'the taker that waited got it once released');
});

test('a session with no lock file and one whose file is not a database answer free and held', (t) => {
  const dir = stateDir(t);
  assert.equal(isOwnerLockHeld(dir, 'never'), false);
  assert.ok(!existsSync(ownerLockPath(dir, 'never')), 'a probe creates no file');
  writeFileSync(ownerLockPath(dir, 'junk'), 'not a database, and longer than the header of one '.repeat(4));
  assert.equal(isOwnerLockHeld(dir, 'junk'), true);
});
