import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { openStore, closeStore } from '../lib/store.js';
import { createServer, createWatcherComposition } from '../server.js';
import { harnessBinding } from './helpers/server-boot.js';
import {
  assistantObservation, assistantToolUse, chain, toolResult, ts, usage, userMessage, writeTranscript,
} from './helpers/transcript-fixtures.js';
import { _seedDeliveredHandoff } from './helpers/handoff-seed.js';

// One measured step and its result, as its own chain root: a null-parent row is a topology root, so a run
// assembled without a chain would open a compact epoch on every row.
let rowSeq = 0;
function usageRows(cacheRead) {
  const tag = `ir${++rowSeq}`;
  return chain([
    assistantToolUse({
      uuid: `u-${tag}`, parentUuid: null, messageId: `m-${tag}`, toolUseId: `t-${tag}`, name: 'Bash',
      input: { command: `echo ${tag}` }, timestamp: ts(1), model: 'claude-sonnet-4-20250514',
      usage: usage({ input: 100, output: 10, cacheRead }),
    }),
    toolResult({ uuid: `r-${tag}`, toolUseId: `t-${tag}`, content: `out ${tag}` }),
  ]);
}
const usageJsonl = (cacheRead) => usageRows(cacheRead).map(r => JSON.stringify(r) + '\n').join('');

// The composition wired the way every host path wires it: a binding over the server.
const stores = [];
function composeOwner({ sessionId, sourceLocator, projectsRoot, stateDir, dir }) {
  const store = openStore(join(dir, `store-${sessionId}.sqlite`));
  stores.push(store);
  const { binding } = harnessBinding({
    projectsRoot, writeDiagnostics: () => {},
    compose: ({ id, sourceLocator: locator }) => createWatcherComposition({
      sessionId: id, sourceLocator: locator, projectId: null, projectRoot: dir, stateDir, store,
    }),
  });
  return createServer({
    binding, pollIntervalMs: 0, sessionId, onIdleShutdown: null,
    sourceLocator, projectRoot: dir, stateDir, store, disableTelemetrySweep: true,
  });
}
process.on('exit', () => { for (const store of stores) { try { closeStore(store); } catch { /* closed */ } } });

test('integration: a switch is idempotent (same session_id = noop)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sw-integ-noop-'));
  const stateDir = join(dir, 'state');
  mkdirSync(stateDir, { recursive: true });
  const projRoot = join(dir, 'projects', 'enc');
  mkdirSync(projRoot, { recursive: true });
  const sessionId = 'sess-idem';
  const path = join(projRoot, `${sessionId}.jsonl`);
  writeFileSync(path, usageJsonl(1000));

  const owner = composeOwner({
    sessionId, sourceLocator: path, projectsRoot: join(dir, 'projects'), stateDir, dir,
  });
  const { server, stopTimers } = owner;

  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  owner.publishDiscovery();   // listen-time creation, as the real owners do it

  try {
    const resp = await fetch(`http://127.0.0.1:${port}/api/rotate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ session_id: sessionId }),
    });
    const result = await resp.json();
    assert.equal(result.ok, true);
    assert.equal(result.noop, true);
    // A duplicate-session notification changes nothing, so the record still names the original Source.
    assert.equal(JSON.parse(readFileSync(join(stateDir, `${sessionId}.json`), 'utf8')).transcriptPath, path);
  } finally {
    stopTimers();
    await new Promise(r => server.close(r));
  }
});
