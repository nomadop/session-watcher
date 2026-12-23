// test/claude-code.capability.test.js — what the Claude Code adapter declares it can do (`capability.js`).
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { ccRuntimeOf } from '../lib/harness/claude-code/capability.js';

test('the adapter continues a session by itself only on an interactive host', () => {
  assert.deepEqual([true, false, undefined].map(isInteractive => ccRuntimeOf({ isInteractive }).continue), ['auto', 'none', 'none']);
});
