// test/index.score-persistence.test.js — the resource scores across two lifetimes of the production MCP entry, each a real
// stdio server (`index.js` as `process.argv[1]`) over the same home, so the second one opens the Store the first left.
// The files are real, under the working directory the children share, which their Working Tree reads.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ccCallLog, ccReadResultText } from './helpers/attribution-fixtures.js';
import { tiersOfText } from './helpers/resource-list-text.js';

const INDEX_JS = join(dirname(fileURLToPath(import.meta.url)), '..', 'index.js');
const BOOT_TIMEOUT_MS = 30_000;
const REQUEST_TIMEOUT_MS = 20_000;
const LINES = ['alpha', 'beta', 'gamma', 'delta'].map((name, index) => `const ${name} = ${index + 1};`);

test('a score the production entry kept is in force when the next lifetime of the entry reads the same session', { timeout: 120_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sw-mcp-score-persistence-'));
  let childStderr = '';
  const lifetimes = [];
  try {
    const stateDir = join(dir, 'state');
    const projDir = join(dir, '.claude', 'projects', 'enc');
    const cwd = join(dir, 'work');
    for (const path of [stateDir, projDir, cwd]) mkdirSync(path, { recursive: true });
    const files = { a: join(cwd, 'a.js'), b: join(cwd, 'b.js') };
    for (const file of Object.values(files)) writeFileSync(file, `${LINES.join('\n')}\n`);
    const sessionId = `mcp-score-persistence-${process.pid}-${Date.now()}`;
    const { entries } = ccCallLog(Object.values(files).map(file => ({ name: 'Read', input: { file_path: file }, content: ccReadResultText(LINES) })));
    writeFileSync(join(projDir, `${sessionId}.jsonl`), entries.map(entry => JSON.stringify(entry) + '\n').join(''));

    // One lifetime of the entry: its tools as `call`, and the tiers of the resources it holds once it holds both.
    const start = async () => {
      const transport = new StdioClientTransport({
        command: process.execPath,
        args: [INDEX_JS],
        cwd,
        stderr: 'pipe',
        env: { PATH: process.env.PATH, HOME: dir, SW_STATE_DIR: stateDir, CLAUDE_CODE_SESSION_ID: sessionId, SW_NO_OPEN: '1', SW_GRACE_MS: '1' },
      });
      transport.stderr?.on('data', (chunk) => { childStderr = (childStderr + chunk).slice(-4000); });
      const client = new Client({ name: 'mcp-score-persistence-test-client', version: '0.0.0' });
      lifetimes.push({ client, transport });
      await client.connect(transport, { timeout: BOOT_TIMEOUT_MS });
      const textOf = async (name, args) => {
        const result = await client.callTool({ name, arguments: args }, undefined, { timeout: REQUEST_TIMEOUT_MS });
        const text = result?.content?.[0]?.text;
        assert.notEqual(result?.isError, true, `${name}: MCP error envelope — ${text}`);
        return text;
      };
      const call = async (name, args) => JSON.parse(await textOf(name, args));
      const tiers = async () => tiersOfText(await textOf('get_score_candidates', {}), cwd, dir);
      const deadline = Date.now() + BOOT_TIMEOUT_MS;
      while (Object.keys(await tiers()).length < 2) {
        assert.ok(Date.now() < deadline, `the entry never held both files — child stderr:\n${childStderr}`);
        await sleep(50);
      }
      return { call, tiers };
    };
    const end = async () => {
      const { client, transport } = lifetimes.at(-1);
      try { await client.close(); } catch { /* transport already gone */ }
      try { await transport.close(); } catch { /* already closed */ }
    };

    const first = await start();
    assert.deepEqual(await first.tiers(), { [files.a]: 'A', [files.b]: 'A' });
    assert.deepEqual(await first.call('apply_scores', { scores: { [files.a]: 'N', [files.b]: 'R' } }), { changed: true });
    await end();
    assert.ok(existsSync(join(dir, '.session-watcher', 'store.sqlite')), 'precondition: the first lifetime left a Store');

    const second = await start();
    assert.deepEqual(await second.tiers(), { [files.a]: 'N', [files.b]: 'R' });
  } finally {
    for (const { client, transport } of lifetimes) {
      try { await client.close(); } catch { /* transport already gone */ }
      try { await transport.close(); } catch { /* already closed */ }
    }
    rmSync(dir, { recursive: true, force: true });
  }
});
