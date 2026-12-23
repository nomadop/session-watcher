// test/index.mcp-wiring.test.js — the production MCP wiring, driven as a real stdio server.
//
// index.js registers every tool inside its realpath entrypoint guard, so the only way to observe that
// wiring is to run index.js as `process.argv[1]` and talk JSON-RPC to it. This file spawns it with the
// official StdioClientTransport (framing, id matching and buffering come from the SDK) and asserts on
// the replies rather than asserting source-file text.
//
// What each reply pins, and why a reply can only come from the real wiring:
//   * the tool list is exactly the set the guard registers — the read tools are there only if the
//     guard actually CALLS registerTurnReadTools (its own exported definition repeats the parameter
//     list, so a source pattern could not tell the call from the definition);
//   * get_turn_skeleton renders this process's own seeded transcript, which only the turnService that
//     createServer handed over can read;
//   * submit_turn_notes accepts that same snapshot_id as current, so both capture tools are bound to one
//     service instance rather than to two independent captures;
//   * history_notes, history_grep, history_locate and history_topics throw the no-handoff sentence and lineage_headlines answers
//     no_handoff_loaded, which is turnReadService's own precondition result;
//   * load_handoff's degradation reply carries a `recovery` sentence the HTTP route does not add —
//     withLoadRecovery lives in the index.js handler, and this file asserts both sides of that seam;
//   * a store read and a store write both answer over the in-process HTTP surface, so initStore() has
//     run by the time the server serves (a store that is not initialized makes the lineage headlines route
//     answer 503 from its own catch, and prepare_handoff could not commit at all);
//   * every reply that goes through the in-process HTTP surface proves inprocFetch is intact;
//   * no tool's input schema declares a `sessionId` (`rotate_session`'s `session_id` is its own parameter), and
//     the probe log, which the child writes under SW_PROBE, records each `mcp` event without a
//     `session_id_arg` key;
//   * `watcher_status` reads `reading` and `cacheTtl` from `GET /api/status`, and `rotate_session` changes the id it reports.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { DatabaseSync } from 'node:sqlite';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { userMessage, assistantObservation, usage, ts } from './helpers/transcript-fixtures.js';
import { ccCallLog, ccReadResultText } from './helpers/attribution-fixtures.js';
import {
  APPLY_SCORES_WORDS, BUCKET_SUMMARY_WORDS, HISTORY_GREP_WORDS, HISTORY_LOCATE_WORDS, HISTORY_NOTES_WORDS, HISTORY_RANGE_WORDS,
  HISTORY_TOPICS_WORDS, KEYWORDS_WORDS, LINEAGE_HEADLINES_WORDS, PREPARE_HANDOFF_WORDS, SCORE_CANDIDATES_WORDS, SUBMIT_TURN_NOTES_WORDS,
  TURN_SKELETON_WORDS, WATCHER_STATUS_WORDS,
} from '../lib/model-tool-words.js';
import { scoreCandidatesText, statusDigest } from '../lib/wire.js';
import { createTools } from '../dsh/src/tools.js';
import { HISTORY_QUERY_MESSAGE, NO_HANDOFF_MESSAGE, TOPICS_EXCLUSIVE_MESSAGE, folderNotFoundMessage, queryFolderNotFoundMessage, topicNotFoundMessage } from '../lib/turn-tool-recovery.js';
import { NO_TOPIC_LINE } from '../lib/history-render.js';
import { KEYWORD_REASONS } from '../lib/handoff-keywords.js';
import { partsOfLine, rowsOfText, tiersOfText } from './helpers/resource-list-text.js';
import { BUILT_MOD, MOD, modHost } from './helpers/cc-mod-host.js';

const INDEX_JS = join(dirname(fileURLToPath(import.meta.url)), '..', 'index.js');

// Every wait is bounded, so a wiring regression that hangs a handler fails with a message instead of
// stalling the suite. The boot budget is the larger one: it covers spawn + store migrations + the
// startup fold poll.
const BOOT_TIMEOUT_MS = 30_000;
const REQUEST_TIMEOUT_MS = 20_000;

// One user turn with assistant activity, then the turn that is asking for the skeleton. Capture drops
// that last turn whole, so the epoch keeps exactly one NOTE slot — enough for submit_turn_notes to have
// a real slot set to disagree with.
const TRANSCRIPT_ENTRIES = [
  userMessage({ uuid: 'u-wire-1', parentUuid: null, text: 'first instruction', timestamp: ts(1) }),
  assistantObservation({
    uuid: 'a-wire-1', parentUuid: 'u-wire-1', messageId: 'm-wire-1', timestamp: ts(2),
    blocks: [{ type: 'text', text: 'answered' }],
  }),
  userMessage({ uuid: 'u-wire-2', parentUuid: 'a-wire-1', text: 'prepare the handoff', timestamp: ts(3) }),
];

const EXPECTED_TOOLS = [
  'apply_scores', 'get_bucket_summary', 'get_score_candidates', 'get_turn_skeleton', 'lineage_headlines', 'load_handoff', 'prepare_handoff', 'rotate_session',
  'submit_turn_notes', 'history_grep', 'history_locate', 'history_notes', 'history_topics',
  'watcher_status',
];

describe('index.js entrypoint wiring, over a real MCP stdio session', { timeout: 120_000 }, () => {
  let dir, sessionId, port, client, transport, dbPath, projDir, stateDir;
  // Bounded tail of the child's stderr, so a boot that never completes reports the child's own reason
  // instead of only the timeout.
  let childStderr = '';

  const callTool = (name, args) =>
    client.callTool({ name, arguments: args }, undefined, { timeout: REQUEST_TIMEOUT_MS });

  const decode = (result, what) => {
    const text = result?.content?.[0]?.text;
    assert.notEqual(result?.isError, true, `${what}: MCP error envelope — ${text}`);
    assert.equal(typeof text, 'string', `${what}: reply carried no text content`);
    try { return JSON.parse(text); } catch { return assert.fail(`${what}: reply is not JSON — ${text}`); }
  };

  const call = async (name, args, what = name) => decode(await callTool(name, args), what);

  // The dashboard port comes from the child's OWN state file under our temp SW_STATE_DIR, never from a
  // port discovered anywhere else.
  const childRequest = async (path) => {
    const res = await fetch(`http://127.0.0.1:${port}${path}`, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    return { status: res.status, body: await res.json() };
  };

  const shutdown = async () => {
    // StdioClientTransport.close() ends stdin, then escalates SIGTERM → SIGKILL. SW_GRACE_MS below makes
    // the child's own stdin-EOF path exit immediately, so this returns in milliseconds.
    try { await client?.close(); } catch { /* transport already gone */ }
    try { await transport?.close(); } catch { /* already closed */ }
  };

  before(async () => {
    dir = mkdtempSync(join(tmpdir(), 'sw-mcp-wiring-'));
    try {
      stateDir = join(dir, 'state');
      mkdirSync(stateDir, { recursive: true });
      // resolveBySessionId looks under join(HOME, '.claude', 'projects'); the store lands in
      // join(HOME, '.session-watcher'). Both are inside the temp dir, so nothing touches a real install.
      projDir = join(dir, '.claude', 'projects', 'enc');
      mkdirSync(projDir, { recursive: true });
      const cwd = join(dir, 'work');
      mkdirSync(cwd, { recursive: true });
      dbPath = join(dir, '.session-watcher', 'store.sqlite');

      sessionId = `mcp-wiring-${process.pid}-${Date.now()}`;
      writeFileSync(join(projDir, `${sessionId}.jsonl`),
        TRANSCRIPT_ENTRIES.map(e => JSON.stringify(e) + '\n').join(''));

      transport = new StdioClientTransport({
        command: process.execPath,
        args: [INDEX_JS],
        cwd,
        stderr: 'pipe',
        env: {
          PATH: process.env.PATH,
          HOME: dir,
          SW_STATE_DIR: stateDir,
          CLAUDE_CODE_SESSION_ID: sessionId,
          SW_NO_OPEN: '1',
          SW_PROBE: '1',
          SW_GRACE_MS: '1',
        },
      });
      // Also drains the pipe, so a chatty child never blocks writing to it.
      transport.stderr?.on('data', (chunk) => { childStderr = (childStderr + chunk).slice(-4000); });
      client = new Client({ name: 'mcp-wiring-test-client', version: '0.0.0' });
      await client.connect(transport, { timeout: BOOT_TIMEOUT_MS });

      // server.listen precedes mcpServer.connect, so the state file is normally written before the
      // handshake completes; the bounded wait covers a slow scheduler rather than a missing write.
      const stateFile = join(stateDir, `${sessionId}.json`);
      const deadline = Date.now() + BOOT_TIMEOUT_MS;
      while (!existsSync(stateFile) && Date.now() < deadline) await sleep(50);
      assert.ok(existsSync(stateFile), `the child never wrote its state file — child stderr:\n${childStderr}`);
      port = JSON.parse(readFileSync(stateFile, 'utf8')).port;
      assert.ok(port > 0, 'the state file carried no dashboard port');
    } catch (err) {
      await shutdown();
      rmSync(dir, { recursive: true, force: true });
      err.message = `${err.message}\n--- child stderr ---\n${childStderr}`;
      throw err;
    }
  });

  after(async () => {
    await shutdown();
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  test('the tool list is exactly the set the entrypoint guard registers', async () => {
    const { tools } = await client.listTools(undefined, { timeout: REQUEST_TIMEOUT_MS });
    assert.deepEqual(tools.map(({ name }) => name).sort(), [...EXPECTED_TOOLS].sort());
  });

  test('each model tool both hosts register describes itself and its parameters by the one shared text', async () => {
    const WORDS = {
      watcher_status: WATCHER_STATUS_WORDS,
      get_bucket_summary: BUCKET_SUMMARY_WORDS,
      get_score_candidates: SCORE_CANDIDATES_WORDS,
      apply_scores: APPLY_SCORES_WORDS,
      prepare_handoff: PREPARE_HANDOFF_WORDS,
      get_turn_skeleton: TURN_SKELETON_WORDS,
      submit_turn_notes: SUBMIT_TURN_NOTES_WORDS,
      history_notes: { ...HISTORY_NOTES_WORDS, range: HISTORY_RANGE_WORDS },
      history_grep: { ...HISTORY_GREP_WORDS, range: HISTORY_RANGE_WORDS },
      history_locate: { ...HISTORY_LOCATE_WORDS, range: HISTORY_RANGE_WORDS },
      history_topics: HISTORY_TOPICS_WORDS,
      lineage_headlines: LINEAGE_HEADLINES_WORDS,
    };
    const { tools } = await client.listTools(undefined, { timeout: REQUEST_TIMEOUT_MS });
    const mcp = new Map(tools.map(({ name, description, inputSchema }) => [name, {
      description, params: Object.fromEntries(Object.entries(inputSchema.properties ?? {}).map(([key, value]) => [key, value.description])),
    }]));
    // `sessionId` is the DSH host's own parameter.
    const dsh = new Map(createTools({ defineTool: definition => definition, table: {}, store: {} }).map(({ name, description, parameters }) => [name, {
      description, params: Object.fromEntries(Object.entries(parameters).filter(([key]) => key !== 'sessionId').map(([key, value]) => [key, value.description])),
    }]));
    for (const [name, { tool, ...params }] of Object.entries(WORDS)) {
      assert.deepEqual(mcp.get(name), { description: tool, params }, `index.js ${name}`);
      assert.deepEqual(dsh.get(name), { description: tool, params }, `DSH ${name}`);
    }
  });

  test('the Mod registers the model tools but load_handoff and rotate_session, each with the description and the input this server lists', async (t) => {
    const { tools } = await client.listTools(undefined, { timeout: REQUEST_TIMEOUT_MS });
    const declared = ({ description, inputSchema }) => ({
      description, type: inputSchema.type, properties: inputSchema.properties ?? {}, required: inputSchema.required ?? [],
    });
    const listed = new Map(tools.filter(({ name }) => name !== 'load_handoff' && name !== 'rotate_session').map(tool => [tool.name, declared(tool)]));
    for (const entry of [MOD, BUILT_MOD]) {
      const host = modHost({ entry });
      t.after(() => host.unload());
      await host.load({});
      await host.start();
      const registered = new Map(host.tools.map(tool => [tool.name, declared(tool)]));
      assert.deepEqual([...registered.keys()].sort(), [...listed.keys()].sort(), entry.pathname);
      for (const [name, tool] of listed) assert.deepEqual(registered.get(name), tool, `${name} of ${entry.pathname}`);
    }
  });

  test('get_turn_skeleton writes this process\'s own transcript through the real turnService', async () => {
    const payload = await call('get_turn_skeleton', {});
    assert.deepEqual(Object.keys(payload).sort(), ['notes_path', 'protocol', 'skeleton_path', 'snapshot_id']);
    assert.ok(payload.snapshot_id.length > 0);
    assert.ok(payload.protocol.length > 0);
    // Both paths sit under the child's OWN SW_STATE_DIR, so the reply proves the server derived them
    // from its state dir rather than from anything a caller could have supplied.
    assert.ok(payload.skeleton_path.startsWith(join(dir, 'state')), payload.skeleton_path);
    assert.ok(payload.notes_path.startsWith(join(dir, 'state')), payload.notes_path);
    // Only a capture over the seeded transcript of THIS session can produce these: the session id the
    // guard passed to createServer, the fixture's own U text at its physical line, and the NOTE slot the
    // assistant turn earns.
    const skeleton = readFileSync(payload.skeleton_path, 'utf8');
    assert.ok(skeleton.includes(sessionId), 'skeleton does not name this session');
    assert.match(skeleton, /^T +1 \| U +: first instruction$/m);
    assert.match(skeleton, /\| NOTE\[\d+\]: ____$/m);
    assert.match(readFileSync(payload.notes_path, 'utf8'), /^## NOTE\[\d+\]$/m);
  });

  test('submit_turn_notes validates against the same capture get_turn_skeleton handed out', async () => {
    const { snapshot_id, notes_path } = await call('get_turn_skeleton', {});

    // Accepting this snapshot_id as CURRENT is the assertion: a stale_snapshot here would mean the two
    // handlers reached two different captures instead of one turnService. The notes file is left with
    // its heading and no body, which is the invalid_notes the same capture must report.
    const rejected = await call('submit_turn_notes', { snapshot_id });
    assert.equal(rejected.committed, false);
    assert.equal(rejected.error, 'invalid_notes');
    assert.ok(rejected.issues.length > 0);
    assert.ok(rejected.issues.every(i => typeof i.t === 'number'));

    // The file the server reads is the one it named — filling it makes the same call commit.
    const keys = [...readFileSync(notes_path, 'utf8').matchAll(/^## NOTE\[(\d+)\]$/gm)].map(m => m[1]);
    writeFileSync(notes_path, keys.map(k => `## NOTE[${k}]\n\nwiring note\n`).join('\n'));
    assert.deepEqual(await call('submit_turn_notes', { snapshot_id }), { committed: true });

    // And the digest check really runs, so the id is not being ignored.
    assert.deepEqual(await call('submit_turn_notes', { snapshot_id: 'not-a-digest' }),
      { committed: false, error: 'stale_snapshot' });
  });

  test('the read tools answer turnReadService\'s no-handoff precondition', async () => {
    const refused = await callTool('history_notes', {});
    assert.equal(refused.isError, true);
    assert.equal(refused.content[0].text, NO_HANDOFF_MESSAGE);
    const grepRefused = await callTool('history_grep', { q: ['nothing-in-this-fixture'] });
    assert.equal(grepRefused.isError, true);
    assert.equal(grepRefused.content[0].text, NO_HANDOFF_MESSAGE);
    const locateRefused = await callTool('history_locate', { q: ['nothing-in-this-fixture'] });
    assert.equal(locateRefused.isError, true);
    assert.equal(locateRefused.content[0].text, NO_HANDOFF_MESSAGE);
    const topicsRefused = await callTool('history_topics', { folder: 'nothing/' });
    assert.equal(topicsRefused.isError, true);
    assert.equal(topicsRefused.content[0].text, NO_HANDOFF_MESSAGE, 'a folder alone is of the loaded handoff\'s lineage');
    const queried = await callTool('history_topics', { query: ['nothing-in-this-fixture'] });
    assert.equal(queried.isError, undefined, 'a query is the project\'s: no handoff is needed to ask it');
    assert.equal(queried.content[0].text, NO_TOPIC_LINE);
    const queryFolder = await callTool('history_topics', { folder: 'nothing/', query: ['nothing-in-this-fixture'] });
    assert.equal(queryFolder.isError, true);
    assert.equal(queryFolder.content[0].text, queryFolderNotFoundMessage({ folder: 'nothing/' }), 'a folder with a query is a handle of the tree of the query, which a handoff does not give');
    const topicRead = await callTool('history_topics', { topic: 'nothing-in-this-fixture' });
    assert.equal(topicRead.isError, true);
    assert.equal(topicRead.content[0].text, topicNotFoundMessage({ topic: 'nothing-in-this-fixture' }), 'a topic is the project\'s: no handoff is needed to read it, and the sentence is that of a topic the project lacks');
    const payload = await call('lineage_headlines', { k: '1' }, 'lineage_headlines');
    assert.equal(payload.error, 'no_handoff_loaded');
    assert.equal(typeof payload.recovery, 'string');
    assert.ok(payload.recovery.length > 0);
  });

  test('the store answers a read and a write by the time the server serves', async () => {
    // A store read that completed: the route resolves the head through the store and answers 404 for an
    // absent one. An uninitialized store throws inside the same try and answers 503 instead.
    assert.deepEqual(await childRequest('/api/lineage/headlines?lineage_head=999999&k=1'),
      { status: 404, body: { error: 'not_found' } });

    // A store write that committed, reached through the MCP handler's in-process HTTP surface.
    const prepared = await call('prepare_handoff', { summary: 'wiring probe summary' });
    assert.equal(prepared.status, 'ready');
    assert.equal(typeof prepared.load_token, 'string');
    assert.ok(prepared.load_token.length > 0);
  });

  test('prepare_handoff accepts a partial argument set through the zod layer', async () => {
    const { load_token } = await call('prepare_handoff', { summary: 'wiring patch summary' });
    // `call` fails on an MCP error envelope, so a reply here is data and not a protocol error.
    const patched = await call('prepare_handoff', { load_token, summary: 'wiring patched summary' });
    assert.equal(patched.status, 'ready');
    assert.deepEqual(patched.patched, ['summary', 'paths_to_keep', 'skills_to_keep']);
    assert.equal(patched.load_token, load_token);

    const bare = await call('prepare_handoff', { load_token });
    assert.deepEqual(bare.patched, ['paths_to_keep', 'skills_to_keep'], 'the token alone is a complete call');

    const created = await call('prepare_handoff', { next_task: 'a task and no summary' });
    assert.equal(created.status, 'error');
    assert.equal(created.error, 'summary_required');
  });

  test('prepare_handoff takes keywords through the zod layer, whatever their shape: a literal with a source is frozen into a row and what has no shape is refused alone, in a handoff that is ready', async () => {
    const { tools } = await client.listTools(undefined, { timeout: REQUEST_TIMEOUT_MS });
    const registered = tools.find(({ name }) => name === 'prepare_handoff').inputSchema.properties.keywords;
    assert.equal(registered.description, KEYWORDS_WORDS.keywords, 'the one text both hosts register');
    assert.equal(registered.type, undefined, 'an open schema: any value reaches the route');

    const mixed = await call('prepare_handoff', { summary: 'wiring keywords summary', keywords: [
      { topic: 'the first ask', literals: ['first instruction'] }, 'an item of no shape', { topic: 'lost', literals: ['printed nowhere at all'] },
    ] });
    assert.equal(mixed.status, 'ready', JSON.stringify(mixed));
    assert.equal(mixed.keywords.added, 1);
    assert.deepEqual(mixed.keywords.rejected, [
      { reason: KEYWORD_REASONS.shape },
      { topic: 'lost', literal: 'printed nowhere at all', reason: KEYWORD_REASONS.notFound },
      { topic: 'lost', reason: KEYWORD_REASONS.topicNotStored },
    ]);
    const db = new DatabaseSync(dbPath);
    try {
      assert.equal(db.prepare('SELECT keywords FROM handoff WHERE load_token = ?').get(mixed.load_token).keywords, null, 'the column of the handoff row is no longer written');
      const rows = db.prepare('SELECT topic_key, handoff_id FROM topic_row').all();
      assert.deepEqual(rows.map(({ topic_key }) => topic_key), ['the first ask'], 'the literal that was kept is a row of the topic table, the one refused none');
      assert.equal(rows[0].handoff_id, db.prepare('SELECT handoff_id FROM handoff WHERE load_token = ?').get(mixed.load_token).handoff_id);
    } finally {
      db.close();
    }

    const notAnArray = await call('prepare_handoff', { summary: 'wiring keywords not an array', keywords: 'a string where the array goes' });
    assert.equal(notAnArray.status, 'ready', JSON.stringify(notAnArray));
    assert.deepEqual(notAnArray.keywords, { added: 0, rejected: [{ reason: KEYWORD_REASONS.notArray }] });

    const nulled = await call('prepare_handoff', { summary: 'wiring keywords null', keywords: null });
    assert.equal(nulled.status, 'ready', JSON.stringify(nulled));
    assert.deepEqual(nulled.keywords, { added: 0, rejected: [{ reason: KEYWORD_REASONS.notArray }] }, 'null is a value that is no array, not the absence of keywords');
    const absent = await call('prepare_handoff', { summary: 'wiring keywords absent' });
    assert.equal(Object.hasOwn(absent, 'keywords'), false);

    const revised = await call('prepare_handoff', { load_token: mixed.load_token, keywords: [{ topic: 'lost', literals: ['answered'] }] });
    assert.equal(revised.load_token, mixed.load_token);
    assert.deepEqual(revised.keywords, { added: 1 });
  });

  test('prepare_handoff refuses a name it no longer takes, as data, through the zod layer', async () => {
    for (const old of [{ paths_to_keep: [{ path: 'a.js' }] }, { skills_to_keep: ['tdd'] }, { observed_segment: 1 }]) {
      const refused = await call('prepare_handoff', { summary: 'wiring old names', ...old });
      assert.deepEqual([refused.status, refused.error, refused.parameters], ['error', 'unknown_parameters', Object.keys(old)]);
    }
  });

  test('load_handoff reaches the real load route and returns its own outcomes', async () => {
    // No token, no query, nothing delivered into this project: the auto-match path's own answer.
    assert.deepEqual(await call('load_handoff', {}), { found: false });

    const { load_token } = await call('prepare_handoff', { summary: 'wiring load summary' });
    const loaded = await call('load_handoff', { load_token });
    assert.equal(loaded.found, true);
    assert.equal(loaded.load_token, load_token);
    assert.equal(loaded.summary, 'wiring load summary');
    assert.ok(Array.isArray(loaded.lineage));
    assert.deepEqual(loaded.lineage.map(e => e.label), ['S1']);
    for (const entry of loaded.lineage) assert.deepEqual(Object.keys(entry).sort(), ['headline', 'label']);
    // A healthy load passes through withLoadRecovery untouched.
    assert.equal(loaded.recovery, undefined);
  });

  test('load_handoff of a handoff that carries keywords lists the topic in the section before its notes, though the notes show the block that holds its literal, and answers no field for the table', async () => {
    const prepared = await call('prepare_handoff', { summary: 'wiring load keywords summary', keywords: [{ topic: 'the first ask', literals: ['first instruction'] }] });
    assert.equal(prepared.keywords.added, 1, JSON.stringify(prepared));

    const loaded = await call('load_handoff', { load_token: prepared.load_token });

    assert.equal(loaded.found, true);
    const [, section] = loaded.history_notes.split('\n\n');
    assert.equal(section.split('\n')[1], 'the first ask');
    assert.match(loaded.history_notes, /\nS1:\d+ U: first instruction\n/, 'the block that holds the literal is on the page, and the topic is listed beside it');
    assert.equal('keywords' in loaded, false);
    assert.equal('next_task' in loaded, false);
  });

  test('history_topics takes a query, a folder, or a folder with a query through the real server: a title is found by the words of its literal, a handle that is no folder of the load or of the query and a call of none of the three are the sentences for them', async () => {
    const prepared = await call('prepare_handoff', { summary: 'wiring topics summary', keywords: [{ topic: 'the first ask', literals: ['first instruction'] }] });
    assert.equal((await call('load_handoff', { load_token: prepared.load_token })).found, true);

    const found = await callTool('history_topics', { query: ['instruction'] });
    assert.equal(found.isError, undefined);
    assert.equal(found.content[0].text, 'the first ask');
    const missing = await callTool('history_topics', { folder: 'nowhere/' });
    assert.equal(missing.isError, true);
    assert.equal(missing.content[0].text, folderNotFoundMessage({ folder: 'nowhere/' }));
    const notOfQuery = await callTool('history_topics', { folder: 'nowhere/', query: ['instruction'] });
    assert.equal(notOfQuery.isError, true);
    assert.equal(notOfQuery.content[0].text, queryFolderNotFoundMessage({ folder: 'nowhere/' }));
    const refused = await callTool('history_topics', {});
    assert.equal(refused.isError, true);
    assert.equal(refused.content[0].text, TOPICS_EXCLUSIVE_MESSAGE);
  });

  test('history_topics takes a topic through the real server: the rows its literal was frozen in are read whatever way the title is written, a title the project lacks and a topic with a query or a folder are the sentences for them', async () => {
    const prepared = await call('prepare_handoff', { summary: 'wiring grep topic summary', keywords: [{ topic: 'the first ask', literals: ['first instruction'] }] });
    assert.equal((await call('load_handoff', { load_token: prepared.load_token })).found, true);

    const found = await callTool('history_topics', { topic: 'The  First ask' });
    assert.equal(found.isError, undefined);
    assert.match(found.content[0].text, /^S\d+  /m, 'the rows of a handoff of the lineage are under a member header');
    assert.match(found.content[0].text, /\nS\d+:\d+ U: first instruction\n/);

    const missing = await callTool('history_topics', { topic: 'no such topic' });
    assert.equal(missing.isError, true);
    assert.equal(missing.content[0].text, topicNotFoundMessage({ topic: 'no such topic' }));
    for (const args of [{ topic: 'the first ask', query: ['first instruction'] }, { topic: 'the first ask', folder: 'a/' }]) {
      const refused = await callTool('history_topics', args);
      assert.equal(refused.isError, true, JSON.stringify(args));
      assert.equal(refused.content[0].text, TOPICS_EXCLUSIVE_MESSAGE, JSON.stringify(args));
    }
  });

  test('history_grep takes no topic: a call with a topic and no q is refused by the host\'s argument check as a missing q, not with the sentence of a q that is no query, which an empty q is', async () => {
    const noQuery = await callTool('history_grep', { topic: 'the first ask' });
    assert.equal(noQuery.isError, true);
    const prefix = 'MCP error -32602: Input validation error: Invalid arguments for tool history_grep: ';
    const [text] = noQuery.content.map(({ text: each }) => each);
    assert.ok(text.startsWith(prefix), text);
    const [issue, ...more] = JSON.parse(text.slice(prefix.length));
    assert.equal(more.length, 0);
    assert.deepEqual(issue.path, ['q']);
    assert.ok(issue.unionErrors.every(({ issues }) => issues.every(({ received, message }) => received === 'undefined' && message === 'Required')), text);
    assert.ok(!text.includes(HISTORY_QUERY_MESSAGE), text);

    const empty = await callTool('history_grep', { q: [] });
    assert.equal(empty.isError, true);
    assert.ok(empty.content[0].text.includes(HISTORY_QUERY_MESSAGE), empty.content[0].text);
  });

  test('withLoadRecovery adds the delivery-failure sentence at the tool boundary, not in the route', async (t) => {
    const { load_token } = await call('prepare_handoff', { summary: 'wiring recovery summary' });

    // Out-of-process equivalent of the in-repo store-method injection: an ABORT trigger makes the
    // delivery insert fail for real, inside the child, on the same connection production uses. SQLite
    // re-prepares the store's statements against the new schema, so the child sees it without a restart.
    const db = new DatabaseSync(dbPath, { timeout: 5000 });
    t.after(() => {
      const drop = new DatabaseSync(dbPath, { timeout: 5000 });
      try { drop.exec('DROP TRIGGER IF EXISTS sw_wiring_block_delivery'); } finally { drop.close(); }
    });
    try {
      db.exec("CREATE TRIGGER sw_wiring_block_delivery BEFORE INSERT ON handoff_load "
        + "BEGIN SELECT RAISE(ABORT, 'wiring test: delivery write blocked'); END;");
    } finally { db.close(); }

    // The route's own body — no recovery field anywhere on the HTTP face.
    assert.deepEqual(await childRequest(`/api/handoff/load?load_token=${encodeURIComponent(load_token)}`),
      { status: 503, body: { error: 'handoff_delivery_unavailable', retryable: true } });

    // The same failure through the tool: identical error fields plus the sentence the handler's wrap
    // adds. Wording stays free to improve; its presence is the invariant.
    const wrapped = await call('load_handoff', { load_token });
    assert.equal(wrapped.error, 'handoff_delivery_unavailable');
    assert.equal(wrapped.retryable, true);
    assert.equal(typeof wrapped.recovery, 'string');
    assert.ok(wrapped.recovery.length > 0);
  });

  const readingMatchesStatus = async (reply) => {
    const { status, body } = await childRequest('/api/status');
    assert.equal(status, 200);
    assert.deepEqual(reply.reading, JSON.parse(JSON.stringify(statusDigest(body))));
    assert.equal(reply.cacheTtl, body.cacheTtl);
  };

  test('no tool declares a sessionId parameter, and rotate_session keeps its own session_id', async () => {
    const { tools } = await client.listTools(undefined, { timeout: REQUEST_TIMEOUT_MS });
    for (const { name, inputSchema } of tools) {
      assert.equal('sessionId' in (inputSchema.properties ?? {}), false, name);
    }
    const rotate = tools.find(({ name }) => name === 'rotate_session');
    assert.ok('session_id' in rotate.inputSchema.properties);
  });

  test('watcher_status answers its url, the session id and the digest of /api/status', async () => {
    const reply = await call('watcher_status', {});
    assert.deepEqual(Object.keys(reply).sort(), ['cacheTtl', 'reading', 'running', 'sessionId', 'url']);
    assert.equal(reply.running, true);
    assert.equal(reply.url, `http://127.0.0.1:${port}`);
    assert.equal(reply.sessionId, sessionId);
    assert.deepEqual(Object.keys(reply.reading).sort(),
      ['B', 'L', 'alert', 'br', 'gEma', 'lamp', 'model', 'phase', 'reliable', 'u']);
    await readingMatchesStatus(reply);
  });

  test('the probe log holds the mcp events and none carries a session_id_arg key', async () => {
    await call('watcher_status', {});
    const events = readFileSync(join(stateDir, 'lifecycle-probe.jsonl'), 'utf8')
      .split('\n').filter(Boolean).map(line => JSON.parse(line));
    assert.ok(events.some(event => event.source === 'mcp' && event.tool === 'watcher_status'));
    for (const event of events) assert.equal('session_id_arg' in event, false, JSON.stringify(event));
  });

  test('after rotate_session, watcher_status answers the new session id and its reading', async () => {
    const rotatedId = `${sessionId}-rotated`;
    writeFileSync(join(projDir, `${rotatedId}.jsonl`), [
      userMessage({ uuid: 'u-rot-1', parentUuid: null, text: 'after the rotation', timestamp: ts(10) }),
      assistantObservation({
        uuid: 'a-rot-1', parentUuid: 'u-rot-1', messageId: 'm-rot-1', timestamp: ts(11),
        model: 'test-mcp-unconfigured-cache-window',
        blocks: [{ type: 'text', text: 'answered again' }], usage: usage({ input: 3, output: 40, cacheWrite: 9600 }),
      }),
      userMessage({ uuid: 'u-rot-2', parentUuid: 'a-rot-1', text: 'and once more', timestamp: ts(12) }),
      assistantObservation({
        uuid: 'a-rot-2', parentUuid: 'u-rot-2', messageId: 'm-rot-2', timestamp: ts(13),
        model: 'test-mcp-unconfigured-cache-window',
        blocks: [{ type: 'text', text: 'answered once more' }],
        usage: usage({ input: 3, output: 40, cacheRead: 9600, cacheWrite: 400 }),
      }),
    ].map(entry => JSON.stringify(entry) + '\n').join(''));

    assert.equal((await call('rotate_session', { session_id: rotatedId })).ok, true);
    const reply = await call('watcher_status', {});
    assert.equal(reply.sessionId, rotatedId);
    assert.equal(reply.url, `http://127.0.0.1:${port}`);
    assert.equal(reply.reading.reliable, true, 'a metered session, so the equality below cannot pass on an all-null digest');
    assert.equal(reply.cacheTtl, 'unknown', 'the measured model has no configured idle window');
    await readingMatchesStatus(reply);
  });
});

// ── Scoring tools over a scored session ──────────────────────────────────────
// A second real stdio server whose transcript reads two files and a skill, so its epoch holds resources to score. The
// files are real, under the child's working directory, which the child's Working Tree reads.
describe('the scoring tools, over a real MCP stdio session that holds resources', { timeout: 120_000 }, () => {
  let dir, client, transport, port, stateDir, projDir, sessionId, files, childStderr = '';
  const LINES = ['alpha', 'beta', 'gamma', 'delta'].map((name, index) => `const ${name} = ${index + 1};`);
  const SKILL = 'skill:tdd';

  const callTool = (name, args) => client.callTool({ name, arguments: args }, undefined, { timeout: REQUEST_TIMEOUT_MS });
  // The reply a tool gave as data: an MCP error envelope is no tool answer.
  const call = async (name, args) => {
    const result = await callTool(name, args);
    const text = result?.content?.[0]?.text;
    assert.notEqual(result?.isError, true, `${name}: MCP error envelope — ${text}`);
    return JSON.parse(text);
  };
  const status = async () => (await fetch(`http://127.0.0.1:${port}/api/status`)).json();
  // The text of a tool that answers a list: an MCP error envelope is no tool answer either.
  const textOf = async (name, args) => {
    const result = await callTool(name, args);
    const text = result?.content?.[0]?.text;
    assert.notEqual(result?.isError, true, `${name}: MCP error envelope — ${text}`);
    return text;
  };
  const tiers = async () => tiersOfText(await textOf('get_score_candidates', {}), join(dir, 'work'), dir);
  const waitFor = async (what, ready) => {
    const deadline = Date.now() + BOOT_TIMEOUT_MS;
    while (Date.now() < deadline) {
      const value = await ready();
      if (value) return value;
      await sleep(50);
    }
    return assert.fail(`${what} never held — child stderr:\n${childStderr}`);
  };

  before(async () => {
    // The real path, so the child's working directory and the keys of its transcript spell the same place.
    dir = mkdtempSync(join(realpathSync(tmpdir()), 'sw-mcp-scores-'));
    try {
      stateDir = join(dir, 'state');
      mkdirSync(stateDir, { recursive: true });
      projDir = join(dir, '.claude', 'projects', 'enc');
      mkdirSync(projDir, { recursive: true });
      const cwd = join(dir, 'work');
      mkdirSync(cwd, { recursive: true });
      // One file under the child's working directory and one outside it under its home, which `HOME` below is.
      files = { a: join(cwd, 'a.js'), b: join(dir, 'b.js') };
      for (const file of Object.values(files)) writeFileSync(file, `${LINES.join('\n')}\n`);

      sessionId = `mcp-scores-${process.pid}-${Date.now()}`;
      const { entries } = ccCallLog([
        { name: 'Read', input: { file_path: files.a }, content: ccReadResultText(LINES) },
        { name: 'Read', input: { file_path: files.b }, content: ccReadResultText(LINES) },
        { name: 'Skill', input: { skill: 'tdd' }, content: 'Launching skill: tdd', payload: 'Base directory for this skill: /skills/tdd\n\n# Test-Driven Development\nRed, then green.' },
      ]);
      writeFileSync(join(projDir, `${sessionId}.jsonl`), entries.map(e => JSON.stringify(e) + '\n').join(''));

      transport = new StdioClientTransport({
        command: process.execPath,
        args: [INDEX_JS],
        cwd,
        stderr: 'pipe',
        env: { PATH: process.env.PATH, HOME: dir, SW_STATE_DIR: stateDir, CLAUDE_CODE_SESSION_ID: sessionId, SW_NO_OPEN: '1', SW_PROBE: '1', SW_GRACE_MS: '1' },
      });
      transport.stderr?.on('data', (chunk) => { childStderr = (childStderr + chunk).slice(-4000); });
      client = new Client({ name: 'mcp-scores-test-client', version: '0.0.0' });
      await client.connect(transport, { timeout: BOOT_TIMEOUT_MS });
      const stateFile = join(stateDir, `${sessionId}.json`);
      await waitFor('the state file', () => existsSync(stateFile));
      port = JSON.parse(readFileSync(stateFile, 'utf8')).port;
      await waitFor('the held resources', async () => Object.keys(await tiers()).length === 3);
    } catch (err) {
      try { await client?.close(); } catch { /* transport already gone */ }
      try { await transport?.close(); } catch { /* already closed */ }
      rmSync(dir, { recursive: true, force: true });
      err.message = `${err.message}\n--- child stderr ---\n${childStderr}`;
      throw err;
    }
  });

  after(async () => {
    try { await client?.close(); } catch { /* transport already gone */ }
    try { await transport?.close(); } catch { /* already closed */ }
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  test('get_score_candidates answers every held key one line each with its tier as a bracketed column: a file under the working directory written from it, one under home from ~/, a skill by its key', async () => {
    const held = [{ key: files.a, kind: 'file', tier: 'A' }, { key: files.b, kind: 'file', tier: 'A' }, { key: SKILL, kind: 'skill', tier: 'N' }];
    const text = await textOf('get_score_candidates', {});
    assert.equal(text, scoreCandidatesText(held, { cwd: join(dir, 'work'), home: dir }), 'the text is the one function over the held keys and the places this host writes them by');
    assert.deepEqual(text.split('\n').slice(-3), ['a.js  [A]', '~/b.js  [A]', `${SKILL}  [N]`]);
    const { tools } = await client.listTools(undefined, { timeout: REQUEST_TIMEOUT_MS });
    assert.equal(tools.find(({ name }) => name === 'get_score_candidates').annotations.readOnlyHint, true);
    assert.equal(tools.find(({ name }) => name === 'apply_scores').annotations.readOnlyHint, false);
  });

  test('apply_scores keys a file as get_score_candidates lists it or by its whole path, and a refusal names each key as it was submitted', async () => {
    const reset = { [files.a]: 'A', [files.b]: 'A', [SKILL]: 'N' };
    assert.deepEqual(await call('apply_scores', { scores: { 'a.js': 'N', '~/b.js': 'R' } }), { changed: true });
    assert.deepEqual(await tiers(), { [files.a]: 'N', [files.b]: 'R', [SKILL]: 'N' });
    assert.deepEqual(await call('apply_scores', { scores: { './a.js': 'R' }, others: 'N' }), { changed: true });
    assert.deepEqual(await tiers(), { [files.a]: 'R', [files.b]: 'N', [SKILL]: 'N' }, 'a key written from the working directory is the candidate scores names, so others leaves it be');

    const held = await tiers();
    for (const [scores, rejected] of [
      [{ 'a.js': 'include' }, [{ code: 'invalid_tier', key: 'a.js', value: 'include' }]],
      [{ '~/b.js': 'include', 'nope.js': 'N' }, [{ code: 'invalid_tier', key: '~/b.js', value: 'include' }, { code: 'unknown_resource', key: 'nope.js', value: 'N' }]],
      [{ 'a.js': 'N', [files.a]: 'A' }, [{ code: 'unknown_resource', key: 'a.js', value: 'N' }]],
    ]) {
      const reply = await call('apply_scores', { scores });
      assert.equal(reply.error, 'invalid_scores', JSON.stringify(scores));
      assert.deepEqual(reply.rejected, rejected);
      for (const { key } of rejected) assert.ok(reply.message.includes(JSON.stringify(key)), `the message names ${key}`);
      assert.deepEqual(await tiers(), held, 'a refused batch applies none of it');
    }
    await call('apply_scores', { scores: reset });
    assert.deepEqual(await tiers(), reset);
  });

  test('apply_scores takes a path through a symlink as the held file it leads to, and refuses it whole beside the file as listed', async () => {
    symlinkSync(join(dir, 'work'), join(dir, 'work-alias'), 'dir');
    const alias = join(dir, 'work-alias', 'a.js');
    const held = await tiers();
    assert.deepEqual(await call('apply_scores', { scores: { [alias]: 'N' } }), { changed: true });
    assert.deepEqual(await tiers(), { ...held, [files.a]: 'N' });

    const refused = await call('apply_scores', { scores: { [alias]: 'R', [files.a]: 'A' } });
    assert.equal(refused.error, 'invalid_scores');
    assert.deepEqual(refused.rejected, [{ code: 'unknown_resource', key: alias, value: 'R' }]);
    assert.deepEqual(await tiers(), { ...held, [files.a]: 'N' }, 'a refused batch applies none of it');
    await call('apply_scores', { scores: { [files.a]: held[files.a] } });
    assert.deepEqual(await tiers(), held);
  });

  test('a valid batch answers { changed } alone, moves the formal reading and the tiers, and a repeat changes nothing', async () => {
    const before = await status();
    const applied = await call('apply_scores', { scores: { [files.a]: 'N' } });
    assert.deepEqual(applied, { changed: true });
    assert.deepEqual(await tiers(), { [files.a]: 'N', [files.b]: 'A', [SKILL]: 'N' });
    assert.ok((await status()).bDefault < before.bDefault, 'the resource no longer counts in the baseline');

    assert.deepEqual(await call('apply_scores', { scores: { [files.a]: 'N' } }), { changed: false });
    assert.deepEqual(await call('apply_scores', { scores: { [files.a]: 'A', [SKILL]: 'A' } }), { changed: true });
    assert.deepEqual(await tiers(), { [files.a]: 'A', [files.b]: 'A', [SKILL]: 'A' });
    assert.deepEqual(await call('apply_scores', { scores: { [SKILL]: 'N' } }), { changed: true });
    assert.deepEqual(await tiers(), { [files.a]: 'A', [files.b]: 'A', [SKILL]: 'N' });
  });

  test('a mixed batch is refused whole with the structured rejection as data, and nothing it held moves', async () => {
    const before = { tiers: await tiers(), status: await status() };
    // JSON text makes `__proto__` a key of its own, as the wire carries it.
    const batches = [
      { scores: { [files.b]: 'N', '/work/nope.js': 'A' }, rejected: [{ code: 'unknown_resource', key: '/work/nope.js', value: 'A' }] },
      { scores: { [files.b]: 'N', [`${files.a}#render`]: 'S' }, rejected: [{ code: 'unknown_resource', key: `${files.a}#render`, value: 'S' }] },
      { scores: { [files.b]: 'N', [`${files.a}:2-4`]: 'R' }, rejected: [{ code: 'unknown_resource', key: `${files.a}:2-4`, value: 'R' }] },
      { scores: { [files.b]: 'N', [files.a]: 'include' }, rejected: [{ code: 'invalid_tier', key: files.a, value: 'include' }] },
      { scores: { [files.b]: 'N', [SKILL]: 'include' }, rejected: [{ code: 'invalid_tier', key: SKILL, value: 'include' }] },
      { scores: { [files.b]: 'N', [SKILL]: 'R', '/work/nope.js': 'A' }, rejected: [{ code: 'unknown_resource', key: '/work/nope.js', value: 'A' }] },
      { scores: JSON.parse('{"__proto__":"N","' + files.b + '":"N"}'), rejected: [{ code: 'unknown_resource', key: '__proto__', value: 'N' }] },
    ];
    assert.ok(Object.hasOwn(batches.at(-1).scores, '__proto__'), 'precondition: the batch carries the key as its own');
    for (const { scores, rejected } of batches) {
      const result = await callTool('apply_scores', { scores });
      assert.notEqual(result.isError, true, 'a refusal is data, not a transport failure');
      const reply = JSON.parse(result.content[0].text);
      assert.equal(reply.error, 'invalid_scores', JSON.stringify(rejected));
      assert.deepEqual(reply.rejected, rejected);
      for (const { key } of rejected) assert.ok(reply.message.includes(JSON.stringify(key)), `the message names ${key}`);
      assert.equal('changed' in reply, false);
      assert.deepEqual(await tiers(), before.tiers, 'the valid entry beside the refused one did not take effect');
    }
    assert.equal((await status()).bDefault, before.status.bDefault);

    // Measurement goes on after a refusal: a call appended to the transcript is read and counted.
    const calls = (await status()).apiCalls;
    appendFileSync(join(projDir, `${sessionId}.jsonl`), JSON.stringify(assistantObservation({
      uuid: 'a-after-refusal', parentUuid: 'a-4', messageId: 'm-after-refusal', timestamp: ts(60),
      blocks: [{ type: 'text', text: 'later' }], usage: usage({ input: 3, output: 40, cacheRead: 60_000, cacheWrite: 400 }),
    })) + '\n');
    await waitFor('the appended call', async () => (await status()).apiCalls === calls + 1);
  });

  test('a call without scores is refused by the route as invalid_body', async () => {
    assert.deepEqual(Object.keys(await call('apply_scores', {})).sort(), ['error', 'message']);
    assert.equal((await call('apply_scores', {})).error, 'invalid_body');
    assert.equal((await call('apply_scores', { scores: [] })).error, 'invalid_body');
  });

  test('others takes every tier of the vocabulary and sets every resource scores leaves out, a batch without it leaves them, an explicit score wins, and an invalid others is refused by parameter validation', async () => {
    const reset = { [files.a]: 'A', [files.b]: 'A', [SKILL]: 'N' };
    await call('apply_scores', { scores: reset });
    assert.deepEqual(await tiers(), reset);

    assert.deepEqual(await call('apply_scores', { scores: { [files.a]: 'R' }, others: 'N' }), { changed: true });
    assert.deepEqual(await tiers(), { [files.a]: 'R', [files.b]: 'N', [SKILL]: 'N' });
    assert.deepEqual(await call('apply_scores', { scores: { [files.a]: 'R' }, others: 'A' }), { changed: true });
    assert.deepEqual(await tiers(), { [files.a]: 'R', [files.b]: 'A', [SKILL]: 'A' }, 'resources the batch left out are all taken to A, a skill included');
    assert.deepEqual(await call('apply_scores', { scores: { [files.a]: 'R' }, others: 'A' }), { changed: false });

    // R, S and B are tiers a file may be given; a skill left out at R, S or B counts at its default N, as an A skill does when it is named.
    assert.deepEqual(await call('apply_scores', { scores: { [files.a]: 'N' }, others: 'S' }), { changed: true });
    assert.deepEqual(await tiers(), { [files.a]: 'N', [files.b]: 'S', [SKILL]: 'N' }, 'an explicit N wins over others, a file takes S and the A skill is reset');
    await call('apply_scores', { scores: { [SKILL]: 'A' } });
    assert.deepEqual(await call('apply_scores', { scores: { [files.b]: 'A' }, others: 'R' }), { changed: true });
    assert.deepEqual(await tiers(), { [files.a]: 'R', [files.b]: 'A', [SKILL]: 'N' }, 'a file takes R and the A skill is reset');
    await call('apply_scores', { scores: { [SKILL]: 'A' } });
    assert.deepEqual(await call('apply_scores', { scores: { [SKILL]: 'S' } }), { changed: true });
    assert.deepEqual(await tiers(), { [files.a]: 'R', [files.b]: 'A', [SKILL]: 'N' }, 'an S named for an A skill resets it to N');
    await call('apply_scores', { scores: { [SKILL]: 'A' } });
    assert.deepEqual(await call('apply_scores', { scores: { [files.a]: 'R' }, others: 'B' }), { changed: true });
    assert.deepEqual(await tiers(), { [files.a]: 'R', [files.b]: 'B', [SKILL]: 'N' }, 'a file takes B and the A skill is reset');

    assert.deepEqual(await call('apply_scores', { scores: { [files.b]: 'N' } }), { changed: true });
    assert.deepEqual(await tiers(), { [files.a]: 'R', [files.b]: 'N', [SKILL]: 'N' }, 'without others the keys scores leaves out keep their tier, a file at R among them');
    await call('apply_scores', { scores: { [files.b]: 'S', [SKILL]: 'A' } });
    assert.deepEqual(await call('apply_scores', { scores: { [files.a]: 'N' } }), { changed: true });
    assert.deepEqual(await tiers(), { [files.a]: 'N', [files.b]: 'S', [SKILL]: 'A' }, 'without others an S file and an A skill are not restored to their defaults');
    assert.deepEqual(await call('apply_scores', { scores: { [files.a]: 'N', [files.b]: 'N' }, others: 'A' }), { changed: true });
    assert.deepEqual(await tiers(), { [files.a]: 'N', [files.b]: 'N', [SKILL]: 'A' }, 'an N in scores stays N beside others');

    const held = { tiers: await tiers(), bDefault: (await status()).bDefault };
    for (const others of ['n', '', null, 1, 'include']) {
      const result = await callTool('apply_scores', { scores: { [files.a]: 'A' }, others });
      assert.equal(result.isError, true, `others ${JSON.stringify(others)} is refused before the tool runs`);
    }
    // The batch is whole: an unknown key or an invalid tier in scores refuses the entries others adds with it.
    for (const [scores, rejected] of [
      [{ [files.a]: 'A', '/work/nope.js': 'A' }, [{ code: 'unknown_resource', key: '/work/nope.js', value: 'A' }]],
      [{ [files.a]: 'include' }, [{ code: 'invalid_tier', key: files.a, value: 'include' }]],
      [{ [SKILL]: 'include' }, [{ code: 'invalid_tier', key: SKILL, value: 'include' }]],
      [{ [SKILL]: 'R', '/work/nope.js': 'A' }, [{ code: 'unknown_resource', key: '/work/nope.js', value: 'A' }]],
    ]) {
      for (const others of ['N', 'R', 'S', 'B', 'A']) {
        const reply = await call('apply_scores', { scores, others });
        assert.equal(reply.error, 'invalid_scores', JSON.stringify(scores));
        assert.deepEqual(reply.rejected, rejected);
        assert.equal('changed' in reply, false);
        assert.deepEqual(await tiers(), held.tiers);
      }
    }
    assert.equal((await status()).bDefault, held.bDefault);
    await call('apply_scores', { scores: reset });
    assert.deepEqual(await tiers(), reset);
  });

  test('the scored session still reads its bucket summary and prepares a handoff', async () => {
    assert.deepEqual(await call('apply_scores', { scores: { [files.a]: 'N' } }), { changed: true });
    const [identity, segment, ...lines] = (await textOf('get_bucket_summary', {})).split('\n');
    assert.equal(identity, `session_id: ${sessionId}`);
    assert.match(segment, /^segment: \d+$/u);
    const rows = rowsOfText(lines.join('\n'), join(dir, 'work'), dir);
    for (const row of rows) assert.match(row.column, /^\d+$/u, `${row.key} has a whole-token size`);
    assert.deepEqual(rows.map(row => row.key).sort(), [files.a, files.b, SKILL].sort());
    assert.deepEqual(lines.map(line => partsOfLine(line).written), ['a.js', '~/b.js', SKILL], 'written as the candidates are, files before skills');
    const prepared = await call('prepare_handoff', {
      summary: 'scored session handoff',
    });
    assert.equal(prepared.status, 'ready');
    assert.equal(prepared.kept_paths, 1, 'the file at A is kept and the skill at N is not');
    assert.deepEqual(await call('apply_scores', { scores: { [files.a]: 'A' } }), { changed: true });
  });
});
