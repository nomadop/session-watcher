// The DSH host mounted on the real Cordis packages of the DSH checkout `SW_DSH_CHECKOUT` names, imported from it by file path; without the checkout the case skips.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { applyHost, HOST_INJECT } from '../dsh/src/host.js';
import { openStore, closeStore, closeStoreGlobal } from '../lib/store.js';
import { _resetRateLampManagerForTest } from '../lib/rate-lamp-manager.js';
import { KEYWORDS_WORDS } from '../lib/model-tool-words.js';
import { reusedCallIdAcrossSteps, userMessage, requestHeader, innerSealCarrier } from './helpers/dsh-events.js';
import { SURFACE_KIT } from './helpers/dsh-mode-kit.js';
import { runShippedScenario, shippedEntrySkip } from './helpers/dsh-shipped-entry.js';
import { channelOn, mountTokenLogin, RecordCredentials } from './helpers/dsh-shipped-loop.js';

const SKILLS_DIR = fileURLToPath(new URL('../skills/', import.meta.url));
const CHECKOUT = process.env.SW_DSH_CHECKOUT;
const CORDIS = 'vendor/cordis/lib/index.js';

const skip = !CHECKOUT ? 'SW_DSH_CHECKOUT is unset'
  : !existsSync(join(CHECKOUT, CORDIS)) ? `SW_DSH_CHECKOUT names no ${CORDIS}`
  : false;

const fromCheckout = path => import(pathToFileURL(join(CHECKOUT, path)).href);

// The SW MCP set `test/index.mcp-wiring.test.js` holds, `rotate_session` and `load_handoff` removed.
const EXPECTED_TOOLS = [
  'apply_scores', 'get_bucket_summary', 'get_score_candidates', 'get_turn_skeleton', 'history_grep', 'history_locate', 'history_notes', 'history_topics', 'lineage_headlines', 'prepare_handoff',
  'submit_turn_notes',
  'watcher_status',
];
const EXPECTED_SKILLS = ['sw-explain', 'sw-handoff'];

// The events' route and model id, and the catalog name the smoke's adapter gives it: one no policy row matches, so a price under the id cannot pass for one under the name.
const ROUTE = 'deepseek';
const MODEL = 'deepseek-v4-pro';
const CATALOG_NAME = 'Smoke Catalog Model';

// A client of the `/session-watcher` channel at `authority` holding `cookie`: each call POSTs the client-request envelope and answers the reply's `result`, failing the case on any status but 200 with the Cordis errors `ctx` logged.
function channelClient(ctx, authority, cookie) {
  let rpcSeq = 0;
  const post = (endpoint, payload, rpcId = `smoke-${++rpcSeq}`) => fetch(`http://${authority}/session-watcher/${endpoint}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({ type: 'client-request', rpcId, method: endpoint, payload }),
  });
  const call = async (endpoint, payload) => {
    const rpcId = `smoke-${++rpcSeq}`;
    const response = await post(endpoint, payload, rpcId);
    const body = await response.text();
    const errors = ctx.logger.buffer.filter(m => m.type === 'error').map(m => `[${m.name}] ${m.args.map(a => a?.message ?? String(a)).join(' ')}`);
    assert.equal(response.status, 200, `POST /session-watcher/${endpoint} answered ${response.status}; Cordis errors: ${JSON.stringify(errors)}`);
    const reply = JSON.parse(body);
    assert.equal(reply.rpcId, rpcId);
    return reply.result;
  };
  return { post, call };
}

// The events stream at `authority`, read a whole frame at a time; `next` answers null once the stream ends.
async function eventsClient(authority, cookie) {
  const response = await fetch(`http://${authority}/api/session-watcher.events`, { headers: { cookie } });
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffered = '';
  const next = async () => {
    for (;;) {
      const end = buffered.indexOf('\n\n');
      if (end !== -1) {
        const frame = buffered.slice(0, end + 2);
        buffered = buffered.slice(end + 2);
        return frame;
      }
      const { value, done } = await reader.read();
      if (done) return null;
      buffered += decoder.decode(value, { stream: true });
    }
  };
  return { response, next };
}

// The value of a successful reply; a failed reply fails the case with its error.
function valueOf(reply, endpoint) {
  assert.ok(reply.ok, `${endpoint} answered ${JSON.stringify(reply.error)}`);
  return reply.value;
}

// The status of `sessionId` once it leaves `bootstrapping`, read over the channel a turn at a time.
async function untilSettled(call, sessionId) {
  for (;;) {
    const status = valueOf(await call('status', { sessionId }), 'status');
    if (status.state === 'failed') assert.fail(`the watcher failed: ${JSON.stringify(status.diagnostic)}`);
    if (status.state !== 'bootstrapping') return status;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}

// Every event of `events` appended to `session` as DSH's own append records it.
function appendAll(session, events) {
  for (const { type, data, surfaceOp, sourceEventSeqs } of events) {
    if (surfaceOp === undefined) session.append(type, data);
    else session.append(type, data, { surfaceOp, ...(sourceEventSeqs === undefined ? {} : { sourceEventSeqs }) });
  }
}

test('the plugin loads on a real context, measures an appended session, serves its bucket over the channel and signals it over the events route on the real Connection and WebServer and registers the tool set and bootstraps a persisted-only session on the first request that names it, each priced under the real llm catalog name', {
  skip, timeout: 30_000,
}, async (t) => {
  const [
    { Context }, { SessionStore }, testkit, { default: PersistedSessionDataService }, { buildSessionHeader }, { SystemPrompt }, { ToolRuntime, defineTool }, nativeToolRegistry, { SkillRegistry },
    { SessionProjectionRegistry }, { SessionQueryEngine }, connectionPlugin, { WebServer }, jsonlPersistence, { LlmRuntime, LlmAdapter },
  ] = await Promise.all([
    CORDIS,
    'packages/core/session-store/lib/index.js',
    'packages/test-support/agent-loop-testkit/lib/index.js',
    'packages/session/session-data-persisted/lib/index.js',
    'packages/core/session/lib/index.js',
    'packages/core/system-prompt/lib/index.js',
    'packages/core/tools/lib/index.js',
    'packages/core/tool-registry-native/lib/index.js',
    'packages/skill/skill/lib/index.js',
    'packages/session/session-projection/lib/index.js',
    'packages/session-query/session-query/lib/index.js',
    'packages/client/connection/lib/index.js',
    'packages/host/webserver/lib/index.js',
    'packages/session/session-persistence-jsonl/lib/index.js',
    'packages/llm/llm/lib/index.js',
  ].map(fromCheckout));

  // The catalog of the events' route: their model id under its name, any other id unknown.
  class CatalogAdapter extends LlmAdapter {
    async * stream() {}
    async resolveModel(provider, id) {
      if (id !== MODEL) throw Object.assign(new Error(`unknown model "${id}"`), { code: 'UNKNOWN_MODEL' });
      return { provider, id, name: CATALOG_NAME };
    }
  }

  class EmptySearchEngine extends SessionQueryEngine {
    searchSessions() { return Promise.resolve({ items: [] }); }
    async searchEvents(request) { return { session: (await this.readSurface(request.sessionId)).session, items: [] }; }
  }

  const dir = mkdtempSync(join(tmpdir(), 'sw-dsh-smoke-'));
  const storePath = join(dir, 'store.sqlite');
  _resetRateLampManagerForTest();
  const ctx = new Context();
  t.after(async () => {
    await ctx.fiber.dispose();
    _resetRateLampManagerForTest();
    closeStoreGlobal();
    rmSync(dir, { recursive: true, force: true });
  });

  ctx.provide('credentials', new RecordCredentials());
  await ctx.plugin(PersistedSessionDataService);
  await ctx.plugin(SessionStore);
  await ctx.plugin(SessionProjectionRegistry);
  await ctx.plugin(SystemPrompt);
  await ctx.plugin(ToolRuntime);
  await ctx.plugin(nativeToolRegistry);
  await ctx.plugin(SkillRegistry);
  await ctx.plugin(jsonlPersistence, { root: join(dir, 'sessions') });
  await ctx.plugin(EmptySearchEngine);
  // Each its own plugin, as the Loader mounts them: `webServer` comes from a sibling fiber, not from the root.
  await ctx.plugin(WebServer, { host: '127.0.0.1', port: 0 });
  await ctx.plugin(connectionPlugin);
  await mountTokenLogin(ctx);
  await ctx.plugin(LlmRuntime);
  ctx.llm.registerAdapter([ROUTE], new CatalogAdapter());

  const fiber = ctx.plugin({
    name: 'session-watcher',
    inject: HOST_INJECT,
    // Cordis takes the value `apply` returns as an effect and rejects an object, so the table is discarded as the plugin face discards it.
    apply(pluginCtx) {
      applyHost(pluginCtx, { defineTool, storePath, turnNotesRoot: join(dir, 'turn-notes'), skillsDir: SKILLS_DIR });
    },
  });
  await fiber;
  const { authority, cookie } = await channelOn(ctx);
  const { post, call } = channelClient(ctx, authority, cookie);

  const session = await testkit.createLiveSession(ctx, { id: 'smoke-live', meta: { cwd: dir } });
  const sessionId = session.id;
  // `session/created` is dispatched inside `create`, so before any append only that subscription can have made the entry.
  const created = valueOf(await call('status', { sessionId }), 'status');
  assert.equal(created.state, 'live', 'the entry session/created made is live before the first append');
  // The entry is live, so the header's warm-up is the live path's; the wait after it stands in for the request's round trip.
  const [opening, ...rest] = reusedCallIdAcrossSteps();
  appendAll(session, [opening, requestHeader({ model: MODEL })]);
  await new Promise(resolve => setImmediate(resolve));
  appendAll(session, rest);

  assert.equal((await untilSettled(call, sessionId)).state, 'live');

  // Prepared with its log as the seed and never entered, so no event announces it: only the persisted listing knows the session.
  const storedId = 'smoke-persisted-only';
  const storedData = await ctx.sessionData.create(buildSessionHeader(storedId, { cwd: dir }), { seed: reusedCallIdAcrossSteps() });
  await storedData.flush();
  await storedData.close();
  assert.deepEqual(valueOf(await call('status', { sessionId: storedId }), 'status'), { state: 'bootstrapping' });
  assert.equal((await untilSettled(call, storedId)).state, 'live');
  for (const id of [sessionId, storedId]) {
    assert.equal(valueOf(await call('pricing', { sessionId: id }), 'pricing').payload.modelDefault.model, CATALOG_NAME, id);
  }
  const buckets = valueOf(await call('buckets', { sessionId }), 'buckets');
  const { paths, residual } = buckets.payload;
  assert.ok(paths.length > 0 || Object.values(residual).some(family => family.length > 0), JSON.stringify(buckets.payload));

  // Opened once the session is live, so the frame it reads is the append's and not the install's.
  const events = await eventsClient(authority, cookie);
  assert.equal(events.response.status, 200);
  assert.equal(events.response.headers.get('content-type'), 'text/event-stream');
  assert.equal(await events.next(), ': open\n\n', 'the first chunk is the comment frame');
  const unauthenticated = await fetch(`http://${authority}/api/session-watcher.events`);
  assert.equal(unauthenticated.status, 401);
  await unauthenticated.body?.cancel();
  const { type, data, surfaceOp } = userMessage({ text: 'Signal this.' });
  session.append(type, data, { surfaceOp });
  assert.equal(await events.next(), `data: ${JSON.stringify({ sessionId })}\n\n`, 'the append signals its session');

  assert.deepEqual(ctx.tools.getAll().map(schema => schema.name).sort(), EXPECTED_TOOLS);
  const { parameters } = ctx.tools.getAll().find(schema => schema.name === 'watcher_status');
  assert.deepEqual(Object.keys(parameters.properties), ['sessionId']);
  assert.equal(parameters.properties.sessionId.type, 'string');
  assert.equal(parameters.required, undefined, 'sessionId is optional');
  // `test/dsh.host.tools.test.js` defines tools on an identity `defineTool` that never compiles a schema, so a `required: true` left on either parameter is seen here alone.
  const prepare = ctx.tools.getAll().find(schema => schema.name === 'prepare_handoff').parameters;
  assert.deepEqual(Object.keys(prepare.properties).sort(), ['keywords', 'load_token', 'next_task', 'summary']);
  assert.equal(prepare.properties.keywords.description, KEYWORDS_WORDS.keywords, 'the open schema carries the one text both hosts register');
  assert.equal(prepare.required, undefined, 'none of them is required');
  // The batch's keys are the Engine's to judge, so its schema bounds the shape only: an object with any keys, and required.
  const scoring = ctx.tools.getAll().find(schema => schema.name === 'apply_scores').parameters;
  assert.deepEqual(Object.keys(scoring.properties), ['scores', 'others']);
  assert.equal(scoring.properties.scores.type, 'object');
  assert.equal(scoring.properties.scores.additionalProperties, true);
  assert.deepEqual(scoring.properties.others.enum, ['N', 'R', 'S', 'B', 'A'], 'others takes every tier of the vocabulary');
  assert.deepEqual(scoring.required, ['scores'], 'others is optional');
  assert.deepEqual(Object.keys(ctx.tools.getAll().find(schema => schema.name === 'get_score_candidates').parameters.properties ?? {}), []);
  assert.deepEqual((await ctx.skills.list()).map(skill => skill.name).sort(), EXPECTED_SKILLS);

  await fiber.dispose();
  assert.equal((await post('status', { sessionId })).status, 404, 'the channel outlived the plugin');
  // The unload's archival removes each entry, whose signal may precede the stream's end.
  const signals = [sessionId, storedId].map(id => `data: ${JSON.stringify({ sessionId: id })}\n\n`);
  const unloadFrames = [];
  for (let frame = await events.next(); frame !== null; frame = await events.next()) unloadFrames.push(frame);
  assert.ok(unloadFrames.every(frame => signals.includes(frame)), `the open stream ended with the plugin after ${JSON.stringify(unloadFrames)}`);
  const afterUnload = await fetch(`http://${authority}/api/session-watcher.events`, { headers: { cookie } });
  assert.equal(afterUnload.status, 404, 'the events route outlived the plugin');
  await afterUnload.body?.cancel();
  const store = openStore(storePath);
  try {
    const rows = store._db.prepare('SELECT capture_source FROM profile WHERE session_id = ?').all(sessionId);
    assert.deepEqual(rows.map(row => row.capture_source), ['dsh-live']);
  } finally {
    closeStore(store);
  }
});

test('a persisted-only session revived by DSH has its entry rebuilt from the live instance: the end-seed no session/event published is in the log the surface folds, so a carrier appended to the instance reaches the view the table answers', {
  skip, timeout: 30_000,
}, async (t) => {
  const [
    { Context }, { SessionStore }, { default: PersistedSessionDataService }, { buildSessionHeader }, { SystemPrompt }, { ToolRuntime, defineTool }, nativeToolRegistry, { SkillRegistry },
    { SessionProjectionRegistry }, { SessionQueryEngine }, connectionPlugin, { WebServer }, jsonlPersistence, { LlmRuntime },
  ] = await Promise.all([
    CORDIS,
    'packages/core/session-store/lib/index.js',
    'packages/session/session-data-persisted/lib/index.js',
    'packages/core/session/lib/index.js',
    'packages/core/system-prompt/lib/index.js',
    'packages/core/tools/lib/index.js',
    'packages/core/tool-registry-native/lib/index.js',
    'packages/skill/skill/lib/index.js',
    'packages/session/session-projection/lib/index.js',
    'packages/session-query/session-query/lib/index.js',
    'packages/client/connection/lib/index.js',
    'packages/host/webserver/lib/index.js',
    'packages/session/session-persistence-jsonl/lib/index.js',
    'packages/llm/llm/lib/index.js',
  ].map(fromCheckout));

  const dir = mkdtempSync(join(tmpdir(), 'sw-dsh-revival-'));
  _resetRateLampManagerForTest();
  const ctx = new Context();
  t.after(async () => {
    await ctx.fiber.dispose();
    _resetRateLampManagerForTest();
    closeStoreGlobal();
    rmSync(dir, { recursive: true, force: true });
  });
  ctx.provide('credentials', new RecordCredentials());
  await ctx.plugin(PersistedSessionDataService);
  await ctx.plugin(SessionStore);
  await ctx.plugin(SessionProjectionRegistry);
  await ctx.plugin(SystemPrompt);
  await ctx.plugin(ToolRuntime);
  await ctx.plugin(nativeToolRegistry);
  await ctx.plugin(SkillRegistry);
  await ctx.plugin(jsonlPersistence, { root: join(dir, 'sessions') });
  await ctx.plugin(class extends SessionQueryEngine {});
  await ctx.plugin(WebServer, { host: '127.0.0.1', port: 0 });
  await ctx.plugin(connectionPlugin);
  await mountTokenLogin(ctx);
  await ctx.plugin(LlmRuntime);
  let table;
  await ctx.plugin({
    name: 'session-watcher',
    inject: HOST_INJECT,
    apply(pluginCtx) {
      ({ table } = applyHost(pluginCtx, { defineTool, storePath: join(dir, 'store.sqlite'), turnNotesRoot: join(dir, 'turn-notes'), skillsDir: SKILLS_DIR, surfaceKit: SURFACE_KIT }));
    },
  });
  const { authority, cookie } = await channelOn(ctx);
  const { call } = channelClient(ctx, authority, cookie);

  // The session ended: its log is persisted and nothing holds its instance.
  const id = 'smoke-revived';
  const log = reusedCallIdAcrossSteps();
  const storedData = await ctx.sessionData.create(buildSessionHeader(id, { cwd: dir }), { seed: log });
  await storedData.flush();
  await storedData.close();
  assert.deepEqual(valueOf(await call('status', { sessionId: id }), 'status'), { state: 'bootstrapping' }, 'the first request makes the entry from the persisted log');
  const stale = await table.waitLive(id, AbortSignal.timeout(5000));

  // Revived: the constructor appended the end-seed before the instance was announced, and no listener was told.
  const revival = ctx.sessions.prepare(await ctx.sessionData.open(id, { mode: 'write' }), { mode: 'restore' });
  const endSeed = revival.snapshotEvents().at(-1);
  assert.equal(endSeed.type, 'session/end-seed');
  ctx.sessions.enter(revival);
  ctx.sessions.announce(revival);
  const fresh = await table.waitLive(id, AbortSignal.timeout(5000));
  assert.notEqual(fresh.watcher, stale.watcher, 'the instance\'s appearance rebuilt the entry');

  // A carrier only the live feed delivers: the line it writes is shown once the surface folds it over the log that holds the end-seed.
  const first = log.findIndex(event => event.type === 'user/message');
  const path = join(dir, 'held.txt');
  const text = 'a line only the carrier establishes';
  const lines = [{ number: 1, text }];
  const carrier = innerSealCarrier({
    sourceEventSeqs: [first], startSeq: first, endSeq: first, slots: [{ seqs: [] }],
    changes: { paths: [{ path, displayPath: path, totalLines: 1, state: 'readable', write: [[1, text]] }] },
  });
  assert.deepEqual(table.surfaceView(id)?.shownOf(path, lines), [false], 'before the carrier the line is not shown');
  const appended = revival.append(carrier.type, carrier.data, { surfaceOp: carrier.surfaceOp, sourceEventSeqs: carrier.sourceEventSeqs });
  assert.equal(appended.seq, endSeed.seq + 1, 'the carrier follows the end-seed no event published');
  assert.deepEqual(table.surfaceView(id)?.shownOf(path, lines), [true], 'the view stays known across the end-seed and holds the carrier\'s line');
});

// ── The shipped entry on a real Cordis context ───────────────────────────────

const shippedSkip = skip || shippedEntrySkip(CHECKOUT);
// The child asserts the host wrote nothing to stderr; a Node that still warns on `node:sqlite` writes its
// ExperimentalWarning there, which is no host diagnostic.
const runShipped = (t, scenario) => runShippedScenario(t, scenario, CHECKOUT, { env: { NODE_OPTIONS: '--disable-warning=ExperimentalWarning' } });

const SHIPPED = { skip: shippedSkip, timeout: 90_000 };

test('the built entry\'s Config defaults leave a plain subagent off and its saved inheritance is read by the entry: the Config the entry exports resolves through the real fiber into the references the host reads', SHIPPED, (t) => {
  runShipped(t, 'default-settings');
});

test('the built entry gives the host the official carrier cache bundle as its install target at the version of the bundle\'s own package, not the host package\'s: the status offers that version and a confirmed install asks the plugin manager for exactly that spec', SHIPPED, (t) => {
  runShipped(t, 'carrier-install-target');
});

test('the built entry loads through the profile\'s runtime resolution, and a registration still pending exposes neither the mode reader, the inheritance listener nor the seal listener to the channel or to events, which a resolved registration then publishes, the seal listener prepended', SHIPPED, (t) => {
  runShipped(t, 'pending');
});

test('a rejected registration fails the mode\'s child through Cordis and leaves neither the reader, the inheritance listener nor the seal listener published', SHIPPED, (t) => {
  runShipped(t, 'rejected');
});

test('disposing the mode\'s child clears the reader and removes the listeners it owns, the seal listener among them', SHIPPED, (t) => {
  runShipped(t, 'disposed');
});

test('publishing the mode reader and clearing it each emit every listed session\'s id on the events route, a session whose measurement failed among them, and turn/start emits its session\'s id without a measurement frame', SHIPPED, (t) => {
  runShipped(t, 'frames');
});

test('the built entry\'s table, told the surface kit, emits a frame for an event that changes only the surface: a single-node system replacement signals its session', SHIPPED, (t) => {
  runShipped(t, 'surface-kit');
});

test('on the real projection registry and sessions, blank selections emit their session frame and the reads show off, on, off, unlocked, while a locked, unavailable or malformed selection answers its failure with no record appended and no frame emitted', SHIPPED, (t) => {
  runShipped(t, 'real-projection');
});

test('G3 through the built entry over the real loop: the mode chosen over the channel, a consumed summary stream that rejects outside its chunks ends the turn with the call record keeping the thrown error as JSON, and the next user message runs the pre-step again and seals', SHIPPED, (t) => {
  runShipped(t, 'loop-g3');
});

test('the monitor\'s projection is registered after the mode\'s, its access published with the mode\'s in one signal per listed session and withdrawn with it, a read answers whatever the session\'s measurement says, and a monitor record emits its session\'s frame once', SHIPPED, (t) => {
  runShipped(t, 'monitor-access');
});

test('a refused monitor registration costs its own access alone: one stderr line and no failed child, the mode read and selected, a new subagent given its parent\'s mode, the seal listener prepended and answering, the monitor unavailable, nothing retried', SHIPPED, (t) => {
  runShipped(t, 'monitor-refused');
});

test('a session that already has its table entry is announced by its instance\'s appearance: the events stream carries its id, and the mode and the idle session\'s recorded attempt read after the mode answered unavailable and the monitor no attempts', SHIPPED, (t) => {
  runShipped(t, 'created-recovery');
});

test('a finished session the real store has detached answers its mode and attempts from its stored log through the built entry on the real projection registry, with no watcher made for it', SHIPPED, (t) => {
  runShipped(t, 'stored-read');
});

test('the monitor through the real loop and projection registry: a failed attempt with its call reads failed, an attempt in flight reads generating with the response so far and each chunk is one frame on the events stream with no event behind it, and the sealed attempt reads committed with the facts of the log', SHIPPED, (t) => {
  runShipped(t, 'loop-monitor');
});
