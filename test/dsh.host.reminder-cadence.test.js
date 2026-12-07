// The reminder cadence reaches the watchers the host composes: each reads the cadence the user's current settings name, at the moment its Context Epoch locks one, so a save is seen by the sessions that lock after it and no host copy outlives the read.
import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { applyHost } from '../dsh/src/host.js';
import { closeStoreGlobal } from '../lib/store.js';
import { _resetRateLampManagerForTest } from '../lib/rate-lamp-manager.js';
import { WALLET_CADENCES } from '../lib/wallet-cadence.js';
import { createFakeContext, fakeSession } from './helpers/dsh-fake-context.js';
import { assistantMessage, requestHeader, sessionLog, stepStart, turnStart, userMessage } from './helpers/dsh-events.js';

const SKILLS_DIR = fileURLToPath(new URL('../skills/', import.meta.url));

let dir;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sw-dsh-cadence-'));
  _resetRateLampManagerForTest();
});
afterEach(() => {
  _resetRateLampManagerForTest();
  closeStoreGlobal();
  rmSync(dir, { recursive: true, force: true });
});

const settled = () => new Promise(resolve => setImmediate(resolve));
const USAGE = { inputTokens: 3, outputTokens: 40, totalTokens: 9643, cacheWriteTokens: 9600 };
const log = () => sessionLog([turnStart(), userMessage({ text: 'go' }), stepStart(), requestHeader(), assistantMessage({ usage: USAGE })]);

test('a watcher the host composes locks the cadence the settings name at the first reliable frame of its epoch: a save reaches the epochs that lock after it, and the host keeps no copy', async () => {
  const settings = { reminderCadence: 'F200' };
  const sessions = ['s-first', 's-second'].map(id => fakeSession({ id }));
  const ctx = createFakeContext({ sessions, readSession: async () => ({ session: {}, inheritedEventCount: 0, events: [] }) });
  const { table } = applyHost(ctx, {
    defineTool: definition => definition, storePath: join(dir, 'store.sqlite'), turnNotesRoot: join(dir, 'turn-notes'), skillsDir: SKILLS_DIR,
    readSettings: () => settings,
  });
  await settled();
  const feed = async (session) => {
    for (const event of log()) ctx.emit('session/event', session, event);
    await settled();
  };
  await feed(sessions[0]);
  settings.reminderCadence = 'F050';
  await feed(sessions[1]);
  assert.equal(table.get('s-first').watcher.walletIntervalScale(), WALLET_CADENCES.F200.scale, 'the epoch that locked before the save keeps its cadence');
  assert.equal(table.get('s-second').watcher.walletIntervalScale(), WALLET_CADENCES.F050.scale, 'the epoch that locks after the save takes the saved one');
  ctx.dispose();
});
