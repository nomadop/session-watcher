// Where the Claude Code host finds a session's transcript: by the session id, in a project directory under the projects root.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { locateTranscript, projectsRootOf } from '../lib/harness/claude-code/transcript-locator.js';

const SID = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';

function projects(t) {
  const root = mkdtempSync(join(tmpdir(), 'sw-locate-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

test('the file named for the session is found in any project directory, whatever newer files sit beside it', (t) => {
  const root = projects(t);
  mkdirSync(join(root, '-Users-me-other'));
  const enc = join(root, '-Users-me-repo');
  mkdirSync(enc);
  const mine = join(enc, `${SID}.jsonl`);
  writeFileSync(mine, 'x');
  // A newer sibling (a subagent's transcript) is not this session's.
  const other = join(enc, 'ffffffff-0000-1111-2222-333333333333.jsonl');
  writeFileSync(other, 'y');
  const now = Date.now() / 1000;
  utimesSync(mine, now - 1000, now - 1000);
  utimesSync(other, now, now);
  assert.equal(locateTranscript(root, SID), mine);
});

test('no file, an unreadable root and an id that names no transcript each answer null', (t) => {
  const root = projects(t);
  mkdirSync(join(root, 'enc'));
  writeFileSync(join(root, 'enc', 'default.jsonl'), 'x');
  writeFileSync(join(root, 'enc', 'unrelated.jsonl'), 'x');
  assert.equal(locateTranscript(root, 'no-such-session'), null);
  assert.equal(locateTranscript(join(root, 'missing'), SID), null);
  for (const id of ['', null, 'default', '../enc/unrelated']) assert.equal(locateTranscript(root, id), null, String(id));
});

test('the projects root follows CLAUDE_CONFIG_DIR, else it is under ~/.claude', () => {
  assert.equal(projectsRootOf({ CLAUDE_CONFIG_DIR: '/elsewhere/claude' }), join('/elsewhere/claude', 'projects'));
  assert.equal(projectsRootOf({}), join(homedir(), '.claude', 'projects'));
});
