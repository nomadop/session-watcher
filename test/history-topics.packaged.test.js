// The topic directory through the hosts as built: the Claude Code plugin's `dist/` copied outside the repository and started cold as an MCP stdio server, and the DSH host's package copied the same way
// and mounted over the checkout `SW_DSH_CHECKOUT` names (`test/helpers/dsh-handoff-bound-child.js`, scenario `keywords-directory`). A handoff whose table holds more titles than the root page does is prepared and
// loaded through the tools of the build, the load page's root page shows a folder the compiled Lingo named, `history_topics` opens it to a title and takes the title as a topic and reads the row that holds its literal.
// Without the checkout the DSH case skips.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

import hostPackage from '../dsh/package.json' with { type: 'json' };
import { copyColdPackage } from './helpers/cold-package.js';
import { runShippedScenario, shippedEntrySkip } from './helpers/dsh-shipped-entry.js';
import { assistantObservation, ts, userMessage } from './helpers/transcript-fixtures.js';

const THEMES = ['cache warmup', 'handoff keywords', 'wallet reminder', 'inner seal', 'load page'];
const FACETS = ['budget settled', 'figure measured', 'rule adopted', 'option rejected', 'limit chosen', 'name coined', 'order fixed', 'check added', 'bug found', 'fix landed'];
// More titles than a root page holds whole, each with a literal of its own that the log prints.
const TITLES = Array.from({ length: 90 }, (_, i) => `${THEMES[i % 5]} ${FACETS[(i * 7 + Math.floor(i / 5)) % 10]} for ${['alpha', 'beta', 'gamma', 'delta', 'omega', 'sigma'][i % 6]} ${['zero', 'one', 'two', 'three'][i % 4]}`);
const literalOf = i => `lit-${String(i).padStart(3, '0')}`;
const SECTION = 'Topics settled in earlier sessions. ';

test('the Claude Code plugin as built, started cold outside the repository: a handoff whose table is more than the root page holds loads with a folder named by the compiled Lingo, history_topics opens it to a title, and takes the title as a topic and reads the row that holds its literal; a query of the project, before any load, prints a folder of its own that the same query opens to a title', async (t) => {
  const copy = copyColdPackage(t, [{ from: 'dist', to: 'dist' }]);
  assert.ok(existsSync(join(copy, 'dist', 'NOTICE')), 'the copy of the build carries the licenses of the compiled Lingo beside its bundle');
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'sw-cold-topics-')));
  t.after(() => { rmSync(dir, { recursive: true, force: true }); });
  const stateDir = join(dir, 'state');
  const projects = join(dir, '.claude', 'projects', 'enc');
  const work = join(dir, 'work');
  for (const path of [stateDir, projects, work]) mkdirSync(path, { recursive: true });
  const sessionId = `cold-topics-${process.pid}-${Date.now()}`;
  writeFileSync(join(projects, `${sessionId}.jsonl`), [
    userMessage({ uuid: 'u-1', parentUuid: null, text: 'first ask', timestamp: ts(1) }),
    assistantObservation({
      uuid: 'a-1', parentUuid: 'u-1', messageId: 'm-1', timestamp: ts(2),
      blocks: [{ type: 'text', text: TITLES.map((_, i) => literalOf(i)).join(' ') }],
    }),
    userMessage({ uuid: 'u-2', parentUuid: 'a-1', text: 'prepare the handoff', timestamp: ts(3) }),
  ].map(entry => `${JSON.stringify(entry)}\n`).join(''));

  const transport = new StdioClientTransport({
    command: process.execPath, args: [join(copy, 'dist', 'index.js')], cwd: work, stderr: 'pipe',
    env: { PATH: process.env.PATH, HOME: dir, SW_STATE_DIR: stateDir, CLAUDE_CODE_SESSION_ID: sessionId, SW_NO_OPEN: '1', SW_GRACE_MS: '1' },
  });
  let stderr = '';
  transport.stderr?.on('data', (chunk) => { stderr = (stderr + chunk).slice(-4000); });
  const client = new Client({ name: 'cold-topics-client', version: '0.0.0' });
  t.after(async () => { try { await client.close(); } catch { /* gone */ } try { await transport.close(); } catch { /* gone */ } });
  await client.connect(transport, { timeout: 30_000 });
  const call = (name, args) => client.callTool({ name, arguments: args }, undefined, { timeout: 60_000 });
  const text = async (name, args) => {
    const result = await call(name, args);
    assert.notEqual(result.isError, true, `${name}: ${result.content?.[0]?.text}\n${stderr}`);
    return result.content[0].text;
  };

  const { tools } = await client.listTools(undefined, { timeout: 30_000 });
  assert.ok(tools.some(({ name }) => name === 'history_topics'), 'the build registers history_topics');

  const prepared = JSON.parse(await text('prepare_handoff', {
    summary: 'cold topics summary', next_task: 'wallet reminder budget', keywords: TITLES.map((topic, i) => ({ topic, literals: [literalOf(i)] })),
  }));
  assert.equal(prepared.status, 'ready', JSON.stringify(prepared));
  assert.equal(prepared.keywords.added, TITLES.length, JSON.stringify(prepared.keywords));

  // The query is the project's, so it needs no handoff loaded: every title holds the word `lit` of its literal, more topics than the root page holds, so the reply is a page with a folder and the line that opens it, and the folder with the same query opens to a title the topic read takes.
  const asked = (await text('history_topics', { query: ['lit'] })).split('\n');
  const queryFolder = asked.find(line => line.endsWith('/') && line !== '(others)/');
  assert.ok(queryFolder, `the tree of the query has a folder the grouping named:\n${asked.join('\n')}`);
  assert.equal(asked.at(-1), 'Open a folder by passing it as folder with the same query.');
  const queryPage = (await text('history_topics', { folder: queryFolder, query: ['lit'] })).split('\n');
  const queryTitle = queryPage.find(line => TITLES.includes(line));
  assert.ok(queryTitle, `the folder of the query opens to a title:\n${queryPage.join('\n')}`);
  assert.ok((await text('history_topics', { topic: queryTitle })).includes(literalOf(TITLES.indexOf(queryTitle))), 'the title the folder of a query opens to is a topic the project holds rows of');

  const loaded = JSON.parse(await text('load_handoff', { load_token: prepared.load_token }));
  assert.equal(loaded.found, true);
  assert.equal('keywords' in loaded, false);
  assert.equal('next_task' in loaded, false);
  const section = loaded.history_notes.split('\n\n').find(group => group.startsWith(SECTION));
  assert.ok(section, 'the page carries the section');
  const root = section.split('\n').slice(1);
  const folder = root.find(line => line.endsWith('/') && line !== '(others)/');
  assert.ok(folder, `the root page has a folder the grouping named:\n${root.join('\n')}`);
  assert.ok(root.every(line => line.endsWith('/') || TITLES.includes(line)));

  const page = (await text('history_topics', { folder })).split('\n');
  const title = page.find(line => TITLES.includes(line));
  assert.ok(title, `the folder opens to a title:\n${page.join('\n')}`);
  const hits = await text('history_topics', { topic: title });
  assert.ok(hits.includes(literalOf(TITLES.indexOf(title))), hits);
  assert.ok((await text('history_topics', { query: [literalOf(TITLES.indexOf(title))] })).split('\n').includes(title), 'a query finds the title by the literal');
});

const CHECKOUT = process.env.SW_DSH_CHECKOUT;
const SHIPPED = { skip: shippedEntrySkip(CHECKOUT), timeout: 240_000 };
const PACKAGE = ['package.json', ...hostPackage.files].map(entry => ({ from: join('dsh', entry), to: entry.replace(/\/$/, '') }));

test('the DSH host as built, its package copied outside the repository: a handoff whose table is more than the root page holds loads with a folder the compiled Lingo named, history_topics opens it to a title, and takes the title as a topic and reads the row that holds its literal; a session that loaded nothing queries the project for a folder and opens it with the same query', SHIPPED, (t) => {
  const packageDir = copyColdPackage(t, PACKAGE, { installed: Object.keys(hostPackage.dependencies) });
  assert.ok(existsSync(join(packageDir, 'dist', 'NOTICE')), 'the copy of the build carries the licenses of the compiled Lingo beside its bundle');
  assert.deepEqual(readdirSync(join(packageDir, 'dist')).filter(file => file.endsWith('.wasm')), [], 'the copy carries no grammar file of its own');
  runShippedScenario(t, 'keywords-directory', CHECKOUT, {
    child: 'dsh-handoff-bound-child.js', timeout: 240_000, packageDir,
    env: { SW_TOPIC_TITLES: JSON.stringify(TITLES) },
  });
});
