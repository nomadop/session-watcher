// The DSH host over a fake Cordis context: load-time enumeration, the session subscriptions, the optional services, the lifetime declaration, the catalog names and disposal, with the store the host opens under a temporary directory.
import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve as resolvePath } from 'node:path';
import { fileURLToPath } from 'node:url';

import { applyHost } from '../dsh/src/host.js';
import { getStore, openStore, closeStore, closeStoreGlobal } from '../lib/store.js';
import { _resetRateLampManagerForTest } from '../lib/rate-lamp-manager.js';
import { modelPolicyFor } from '../lib/model-policy.js';
import { DEFAULT_CACHE_TTL, LONG_CACHE_TTL } from '../lib/constants.js';
import { reusedCallIdAcrossSteps, REUSED_CALL_ID_FILES, FIRST_STEP_END, requestHeader, sessionLog } from './helpers/dsh-events.js';
import { createFakeContext, fakeSession } from './helpers/dsh-fake-context.js';
import { CARRIER_PREFIX_SERVICE } from '../dsh/src/pi-ai-integration.js';
import { INNER_SEAL_KIND, renderCarrier } from '../lib/inner-seal/carrier.js';
import { CARRIER_TABLE } from '../lib/harness/dsh/carrier-table.js';
import { dshCallLog, readResultText, writeFilesUnder } from './helpers/attribution-fixtures.js';
import { gatedPort } from './helpers/gated-port.js';
import { prepareSymbolGrammars } from '../lib/symbol-outline.js';

const SKILLS_DIR = fileURLToPath(new URL('../skills/', import.meta.url));

let dir;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sw-dsh-host-'));
  _resetRateLampManagerForTest();
});

afterEach(() => {
  _resetRateLampManagerForTest();
  closeStoreGlobal();
  rmSync(dir, { recursive: true, force: true });
});

const storePath = () => join(dir, 'store.sqlite');

// The host over a fake context; `readSession` answers an empty snapshot unless given.
function mountHost({
  sessions = [], readSession = async () => ({ session: {}, inheritedEventCount: 0, events: [] }),
  connection, webServer, llm, settings, symbols,
} = {}) {
  const ctx = createFakeContext({ sessions, readSession, connection, webServer, llm, settings });
  const { table } = applyHost(ctx, {
    defineTool: definition => definition, storePath: storePath(), turnNotesRoot: join(dir, 'turn-notes'), skillsDir: SKILLS_DIR, symbols,
  });
  return { ctx, table };
}

const settled = () => new Promise(resolve => setImmediate(resolve));

// Stderr captured for the case, restored after it.
function captureStderr(t) {
  const lines = [];
  const realError = console.error;
  console.error = (...args) => { lines.push(args.map(String).join(' ')); };
  t.after(() => { console.error = realError; });
  return lines;
}

const hostLines = lines => lines.filter(line => line.includes('[dsh-host]'));

// Every unhandled rejection of the case, read after a `setImmediate` turn.
function watchUnhandledRejections(t) {
  const rejections = [];
  const onUnhandled = reason => rejections.push(reason);
  process.on('unhandledRejection', onUnhandled);
  t.after(() => process.off('unhandledRejection', onUnhandled));
  return rejections;
}

// Rows archived under `sessionId`, read from the store file once the host has closed it.
function archivedSources(sessionId) {
  const store = openStore(storePath());
  try {
    return store._db.prepare('SELECT segment, capture_source FROM profile WHERE session_id = ? ORDER BY segment')
      .all(sessionId).map(row => ({ ...row }));
  } finally {
    closeStore(store);
  }
}

// The log under a Claude model whose row prices a long lifetime apart from its default one, every `assistant/message` on `route`.
const CLAUDE_MODEL = 'claude-opus-5-5';
function claudeLog(route) {
  return reusedCallIdAcrossSteps().map(event => {
    if (event.type !== 'assistant/message') return event;
    const source = { ...event.data.message.source, model: CLAUDE_MODEL, provider: route };
    return { ...event, data: { ...event.data, message: { ...event.data.message, source } } };
  });
}

// A provider directory listing `route` under one settings entry, and that entry declaring `retention` for it; the llm service names every model by its id, as the adapter base class does.
function declaredLifetime(route, retention) {
  const llm = {
    listConfigurableProviders: () => [
      { provider: route, displayName: route, settingsNs: 'pi-ai', settingsPath: ['providers', route] },
    ],
    resolveModelInfo: async (provider, id) => ({ provider, id, name: id }),
  };
  const settings = {
    describe: () => [{ ns: 'pi-ai', revision: 0, value: { providers: { [route]: { cacheRetention: retention } } } }],
  };
  return { llm, settings };
}

const emitLog = (ctx, session, events) => {
  for (const event of events) ctx.emit('session/event', session, event);
};

// The chunks the events stream of a recorded route writes, collected as they arrive: `drain()` answers those written since its last call, after the macrotask the stream's delivery takes.
async function collectingStream(route) {
  const reader = (await route.fetch(new Request('http://localhost/api/session-watcher.events'))).body.getReader();
  const decoder = new TextDecoder();
  const chunks = [];
  void (async () => {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return;
      chunks.push(decoder.decode(value));
    }
  })();
  return { drain: async () => { await settled(); return chunks.splice(0); } };
}

const signalOf = sessionId => `data: ${JSON.stringify({ sessionId })}\n\n`;

test('loading ensures a watcher for every listed session and one created later', async () => {
  const reads = [];
  const listed = [fakeSession({ id: 's-listed-a' }), fakeSession({ id: 's-listed-b' })];
  const { ctx, table } = mountHost({
    sessions: listed,
    readSession: async (sessionId) => {
      reads.push(sessionId);
      return { session: {}, inheritedEventCount: 0, events: [] };
    },
  });
  const later = fakeSession({ id: 's-later' });
  ctx.emit('session/created', later);
  ctx.emit('session/event', later, reusedCallIdAcrossSteps()[0]);
  ctx.emit('session/event', listed[0], reusedCallIdAcrossSteps()[0]);
  await settled();

  assert.deepEqual(reads, ['s-listed-a', 's-listed-b', 's-later']);
  for (const id of reads) assert.equal(table.get(id).state, 'live', id);
  ctx.dispose();
});

test('a session event reaches its watcher before the handler yields', async () => {
  const session = fakeSession({ id: 's-sync' });
  const { ctx, table } = mountHost({ sessions: [session] });
  await settled();
  const { watcher } = table.get('s-sync');

  const log = reusedCallIdAcrossSteps();
  const firstCall = log.findIndex(event => event.type === 'assistant/message');
  emitLog(ctx, session, log.slice(0, firstCall + 1));
  assert.equal(watcher.getHistory().length, 1, 'the measured call is applied when emit returns');
  ctx.dispose();
});

test('a throwing handler body writes a handler_failed line and the host keeps serving', async (t) => {
  const lines = captureStderr(t);
  const readSession = (sessionId) => {
    if (sessionId === 's-refused') throw new Error('read refused');
    return Promise.resolve({ session: {}, inheritedEventCount: 0, events: [] });
  };
  const refused = fakeSession({ id: 's-refused' });
  const { ctx, table } = mountHost({ sessions: [refused, fakeSession({ id: 's-listed' })], readSession });
  assert.deepEqual(hostLines(lines), ['s-refused [dsh-host] handler_failed: read refused']);
  assert.notEqual(table.get('s-listed').state, 'unobserved', 'the enumeration continued');

  ctx.emit('session/event', refused, reusedCallIdAcrossSteps()[0]);
  ctx.emit('session/created', fakeSession({ id: 's-created' }));
  await settled();
  assert.deepEqual(hostLines(lines), [
    's-refused [dsh-host] handler_failed: read refused',
    's-refused [dsh-host] handler_failed: read refused',
  ]);
  assert.deepEqual(table.get('s-refused'), { state: 'unobserved' });
  assert.equal(table.get('s-created').state, 'live');
  assert.equal(table.get('s-listed').state, 'live');

  ctx.dispose();
  assert.throws(() => getStore(), /not initialized/);
});

// What the composition throws for a session header whose `cwd` is no string: the project key resolves a path from it.
const NOT_A_PATH_MESSAGE = (() => { try { resolvePath(42); } catch (error) { return error.message; } return null; })();

test('a session/created whose watcher composition throws writes a handler_failed line and leaves the session unobserved', async (t) => {
  const lines = captureStderr(t);
  const { ctx, table } = mountHost();
  assert.ok(NOT_A_PATH_MESSAGE, 'the header is one the composition rejects');
  assert.doesNotThrow(() => ctx.emit('session/created', fakeSession({ id: 's-uncomposed', cwd: 42 })));
  await settled();
  assert.deepEqual(hostLines(lines), [`s-uncomposed [dsh-host] handler_failed: ${NOT_A_PATH_MESSAGE}`]);
  assert.deepEqual(table.get('s-uncomposed'), { state: 'unobserved' });
  ctx.dispose();
});

test('a session/created publishes the new session\'s id on the events route as it is announced, ahead of the entry\'s own signal when it turns live', async () => {
  const { routes, connection } = fakeConnection();
  let release;
  const reading = new Promise((resolve) => { release = resolve; });
  const { ctx } = mountHost({ connection, webServer, readSession: () => reading });
  const stream = await collectingStream(routes[0]);
  assert.deepEqual(await stream.drain(), [': open\n\n']);

  ctx.emit('session/created', fakeSession({ id: 's-new' }));
  assert.deepEqual(await stream.drain(), [signalOf('s-new')], 'the announcement signals while the entry is still bootstrapping');
  release({ session: {}, inheritedEventCount: 0, events: [] });
  assert.deepEqual(await stream.drain(), [signalOf('s-new')], 'and the entry turning live signals once more');
  ctx.dispose();
});

test('a session/created for a session whose table entry already exists still publishes its id: an announcement is a signal of its own, beside the signals of the entry it ends and of the one it builds', async () => {
  const { routes, connection } = fakeConnection();
  const session = fakeSession({ id: 's-known' });
  const { ctx, table } = mountHost({ sessions: [session], connection, webServer });
  await settled();
  assert.equal(table.get(session.id).state, 'live', 'the entry exists and has settled');
  const stream = await collectingStream(routes[0]);
  assert.deepEqual(await stream.drain(), [': open\n\n']);

  ctx.emit('session/created', session);
  assert.deepEqual(await stream.drain(), [signalOf('s-known'), signalOf('s-known'), signalOf('s-known')], 'the old entry removed, the announcement, the rebuilt entry live');
  ctx.dispose();
});

test('a session/created whose watcher composition throws still publishes its id, beside the handler_failed line it writes', async (t) => {
  const lines = captureStderr(t);
  const { routes, connection } = fakeConnection();
  const { ctx, table } = mountHost({ connection, webServer });
  const stream = await collectingStream(routes[0]);
  assert.deepEqual(await stream.drain(), [': open\n\n']);

  assert.doesNotThrow(() => ctx.emit('session/created', fakeSession({ id: 's-uncomposed', cwd: 42 })));
  assert.deepEqual(await stream.drain(), [signalOf('s-uncomposed')]);
  assert.deepEqual(hostLines(lines), [`s-uncomposed [dsh-host] handler_failed: ${NOT_A_PATH_MESSAGE}`]);
  assert.deepEqual(table.get('s-uncomposed'), { state: 'unobserved' });
  ctx.dispose();
});

test('a session/disposed whose archival throws writes a handler_failed line and removes the watcher', async (t) => {
  const lines = captureStderr(t);
  const rejections = watchUnhandledRejections(t);
  const session = fakeSession({ id: 's-unarchived' });
  const { ctx, table } = mountHost({ sessions: [session] });
  await settled();
  table.get('s-unarchived').watcher.closeCurrentSegment = () => { throw new Error('archive broke'); };

  assert.doesNotThrow(() => ctx.emit('session/disposed', session));
  assert.deepEqual(table.get('s-unarchived'), { state: 'unobserved' });
  await settled();
  assert.deepEqual(hostLines(lines), ['s-unarchived [dsh-host] handler_failed: archive broke']);
  assert.deepEqual(rejections, []);
  ctx.dispose();
});

test('a session/disposed whose archival throws behind a frame that waits for its grammar writes the same line once the frame has landed, rejects nothing unhandled and removes the watcher', async (t) => {
  const lines = captureStderr(t);
  const rejections = watchUnhandledRejections(t);
  const cwd = join(dir, 'repo');
  const A_LINES = ['export function a() { return 1; }'];
  writeFilesUnder(cwd, { 'src/a.js': A_LINES });
  const log = dshCallLog([{ name: 'read', args: { file_path: 'src/a.js' }, text: readResultText(join(cwd, 'src/a.js'), A_LINES) }]).events;
  await prepareSymbolGrammars();
  const port = gatedPort();
  const session = fakeSession({ id: 's-unarchived-behind', cwd });
  const { ctx, table } = mountHost({ sessions: [session], symbols: port });
  await settled();
  table.get('s-unarchived-behind').watcher.closeCurrentSegment = () => { throw new Error('archive broke'); };
  emitLog(ctx, session, log);
  assert.ok(port.asked.includes('.js'), 'a frame waits for the grammar');

  assert.doesNotThrow(() => ctx.emit('session/disposed', session));
  await settled();
  assert.deepEqual(hostLines(lines), [], 'the disposal waits behind the frame');
  port.release();
  await settled();
  assert.deepEqual(hostLines(lines), ['s-unarchived-behind [dsh-host] handler_failed: archive broke']);
  assert.deepEqual(rejections, []);
  assert.deepEqual(table.get('s-unarchived-behind'), { state: 'unobserved' });
  ctx.dispose();
});

test('no code path appends to a session', async (t) => {
  const lines = captureStderr(t);
  const log = reusedCallIdAcrossSteps();
  const listed = fakeSession({ id: 's-append-listed' });
  const created = fakeSession({ id: 's-append-created' });
  const { ctx, table } = mountHost({
    sessions: [listed],
    readSession: async sessionId => ({
      session: {}, inheritedEventCount: 0, events: sessionId === listed.id ? log : [],
    }),
  });
  ctx.emit('session/created', created);
  emitLog(ctx, created, log);
  await settled();
  assert.equal(table.get(listed.id).state, 'live');
  assert.equal(table.get(created.id).state, 'live');
  ctx.emit('session/disposed', created);
  ctx.dispose();
  assert.deepEqual(hostLines(lines), [], 'no handler or frame path failed, an append included');
});

test('disposal archives every live watcher and closes the store', async () => {
  const log = reusedCallIdAcrossSteps();
  const sessions = [fakeSession({ id: 's-close-a' }), fakeSession({ id: 's-close-b' })];
  const { ctx, table } = mountHost({
    sessions,
    readSession: async () => ({ session: {}, inheritedEventCount: 0, events: log.slice(0, FIRST_STEP_END + 1) }),
  });
  await settled();
  for (const { id } of sessions) assert.equal(table.get(id).state, 'live', id);
  for (const session of sessions) emitLog(ctx, session, log.slice(FIRST_STEP_END + 1));

  ctx.dispose();
  assert.throws(() => getStore(), /not initialized/);
  for (const { id } of sessions) {
    assert.deepEqual(archivedSources(id), [{ segment: 0, capture_source: 'dsh-live' }], id);
  }
});

test('the host provides the carrier prefix service the pi-ai entry asks at each call of its hook: the text the first text block of a carrier it renders opens with', () => {
  const { ctx } = mountHost();
  const service = ctx.get(CARRIER_PREFIX_SERVICE);
  const source = { kind: INNER_SEAL_KIND, v: 1, slots: [{ seqs: [3], text: 'Done.' }], paths: [] };
  const prefix = service.carrierPrefix();
  assert.equal(typeof prefix, 'string');
  assert.ok(prefix.length > 0);
  assert.equal(renderCarrier(source, CARRIER_TABLE)[0].text.startsWith(prefix), true);
});

test('a disposal after a failed apply still closes the store', () => {
  const ctx = createFakeContext({ readSession: async () => ({ session: {}, inheritedEventCount: 0, events: [] }) });
  ctx.sessions.list = () => { throw new Error('session store unavailable'); };
  assert.throws(() => applyHost(ctx, {
    defineTool: definition => definition, storePath: storePath(), turnNotesRoot: join(dir, 'turn-notes'),
    skillsDir: SKILLS_DIR,
  }), /session store unavailable/);

  ctx.dispose();
  assert.throws(() => getStore(), /not initialized/);
});

test('a store close that throws in the disposer writes a handler_failed line with no session id', (t) => {
  const lines = captureStderr(t);
  const { ctx } = mountHost();
  const db = getStore()._db;
  const close = db.close;
  db.close = () => { throw new Error('close broke'); };
  t.after(() => close.call(db));

  assert.doesNotThrow(() => ctx.dispose());
  assert.deepEqual(hostLines(lines), ['[dsh-host] handler_failed: close broke']);
});

test('without a connection the host loads, runs no inject callback, and measures and archives its session', async () => {
  const injected = [];
  const session = fakeSession({ id: 's-unconnected' });
  const ctx = createFakeContext({
    sessions: [session], readSession: async () => ({ session: {}, inheritedEventCount: 0, events: [] }),
  });
  const inject = ctx.inject;
  ctx.inject = (deps, callback) => inject(deps, (child) => { injected.push(deps); callback(child); });
  const { table } = applyHost(ctx, {
    defineTool: definition => definition, storePath: storePath(), turnNotesRoot: join(dir, 'turn-notes'),
    skillsDir: SKILLS_DIR,
  });
  await settled();
  assert.deepEqual(injected, [], 'no injection called back');

  emitLog(ctx, session, reusedCallIdAcrossSteps());
  assert.equal(table.get('s-unconnected').watcher.getHistory().length, 2);
  ctx.emit('session/disposed', session);
  assert.deepEqual(table.get('s-unconnected'), { state: 'unobserved' });
  ctx.dispose();
  assert.deepEqual(archivedSources('s-unconnected'), [{ segment: 0, capture_source: 'dsh-live' }]);
});

test('a route declaring long prices its Claude model under the long row', async () => {
  const longRow = modelPolicyFor(CLAUDE_MODEL, LONG_CACHE_TTL).cRatio;
  assert.notEqual(longRow, modelPolicyFor(CLAUDE_MODEL, DEFAULT_CACHE_TTL).cRatio, 'the rows price apart');
  const session = fakeSession({ id: 's-long' });
  const { ctx, table } = mountHost({ sessions: [session], ...declaredLifetime('route-long', 'long') });
  await settled();
  emitLog(ctx, session, claudeLog('route-long'));
  assert.equal(table.get('s-long').watcher.getStatus().cRatio, longRow);
  ctx.dispose();
});

test('without settings the host meters under the default', async () => {
  const session = fakeSession({ id: 's-default' });
  const { ctx, table } = mountHost({ sessions: [session], llm: declaredLifetime('route-long', 'long').llm });
  await settled();
  emitLog(ctx, session, claudeLog('route-long'));
  assert.equal(table.get('s-default').watcher.getStatus().cRatio, modelPolicyFor(CLAUDE_MODEL, DEFAULT_CACHE_TTL).cRatio);
  ctx.dispose();
});

test('the lifetime reader answers the default after the settings child unloads', async (t) => {
  const lines = captureStderr(t);
  const declared = declaredLifetime('route-long', 'long');
  const session = fakeSession({ id: 's-unloaded' });
  const { ctx, table } = mountHost({ sessions: [session], ...declared });
  await settled();
  const log = claudeLog('route-long');
  const calls = log.flatMap((event, index) => (event.type === 'assistant/message' ? [index] : []));
  emitLog(ctx, session, log.slice(0, calls[0] + 1));
  assert.equal(table.get('s-unloaded').cacheTtl, LONG_CACHE_TTL);

  ctx.unprovide('settings');
  declared.settings.describe = () => { throw new Error('cannot get required service "settings" in inactive context'); };
  emitLog(ctx, session, log.slice(calls[0] + 1, calls[1] + 1));
  const entry = table.get('s-unloaded');
  assert.equal(entry.state, 'live');
  assert.equal(entry.cacheTtl, null);
  assert.deepEqual(lines.filter(line => line.startsWith('s-unloaded ')), []);
  ctx.dispose();
});

test('a path the host-composed watcher holds is scored at A and states no default selection', async () => {
  // The host composes a watcher that attributes by the lines a call shows, so the session's directory holds the
  // files the log reads.
  const cwd = join(dir, 'repo');
  writeFilesUnder(cwd, REUSED_CALL_ID_FILES);
  const session = fakeSession({ id: 's-held', cwd });
  const { ctx, table } = mountHost({ sessions: [session] });
  await settled();
  emitLog(ctx, session, reusedCallIdAcrossSteps());
  const { paths } = table.get('s-held').watcher.getBucketData();

  assert.deepEqual(paths.map(row => row.path).sort(), [`${cwd}/src/a.js`, `${cwd}/src/b.js`]);
  for (const row of paths) {
    assert.equal(row.tier, 'A', row.path);
    for (const member of ['defaultSelected', 'defaultDiscardReason']) assert.equal(member in row, false, `${row.path} carries no ${member}`);
  }
  ctx.dispose();
});

// A connection whose `rpc.handle` and `fetch.register` record each channel and route; both methods answer the real methods' disposer shape.
function fakeConnection() {
  const handled = [];
  const routes = [];
  const connection = {
    rpc: { handle(channel) { handled.push(channel); return async () => {}; } },
    fetch: { register(route) { routes.push(route); return async () => {}; } },
  };
  return { handled, routes, connection };
}

// The host only hands the web server to its registration's shadow, so the fake has no member.
const webServer = {};

const EVENTS_URL = 'http://h/api/session-watcher.events';
const decoder = new TextDecoder();

// A stream the recorded route serves, read a chunk at a time; `read` answers null once the stream is done.
async function openEvents(route) {
  const reader = (await route.fetch(new Request(EVENTS_URL))).body.getReader();
  return async () => {
    const { value, done } = await reader.read();
    return done ? null : decoder.decode(value);
  };
}

for (const leaving of ['connection', 'webServer']) {
  test(`with a connection and a web server the host registers the channel and the events route on the inject child, and unproviding ${leaving} closes every open stream`, async () => {
    const { handled, routes, connection } = fakeConnection();
    const { ctx } = mountHost({ connection, webServer });
    assert.deepEqual(handled, ['/session-watcher']);
    assert.deepEqual(routes.map(route => [route.path, route.methods, route.requestBody]),
      [['/api/session-watcher.events', ['GET'], 'buffered']]);

    const reads = [await openEvents(routes[0]), await openEvents(routes[0])];
    for (const read of reads) assert.equal(await read(), ': open\n\n');
    ctx.unprovide(leaving);
    for (const read of reads) assert.equal(await read(), null);
    ctx.dispose();
  });
}

test('without a web server the host still loads and measures, and registers neither the channel nor the events route', async () => {
  const { handled, routes, connection } = fakeConnection();
  const session = fakeSession({ id: 's-headless' });
  const { ctx, table } = mountHost({ sessions: [session], connection });
  await settled();
  assert.deepEqual([handled, routes], [[], []]);

  emitLog(ctx, session, reusedCallIdAcrossSteps());
  assert.equal(table.get('s-headless').watcher.getHistory().length, 2);
  ctx.dispose();
});

test('an appended session event reaches an open stream as its sessionId', async () => {
  const { routes, connection } = fakeConnection();
  const session = fakeSession({ id: 's-signalled' });
  const { ctx } = mountHost({ sessions: [session], connection, webServer });
  await settled();
  const read = await openEvents(routes[0]);
  assert.equal(await read(), ': open\n\n');

  const log = reusedCallIdAcrossSteps();
  ctx.emit('session/event', session, log.find(event => event.type === 'user/message'));
  assert.equal(await read(), `data: ${JSON.stringify({ sessionId: 's-signalled' })}\n\n`);
  ctx.dispose();
});

const PROVIDER = 'deepseek';
// An id no policy row matches and a catalog name that matches the Claude rows, so the policy tells which one a call was priced under.
const CATALOG_ID = 'keysmith-opus';
const OPUS_NAME = 'Claude Opus 5.5 (Keysmith)';

// An llm service whose catalog `names` maps `provider/id` to a name and rejects any other pair with `NO_ADAPTER`; like the real method, `resolveModelInfo` works only when called on its service, and `calls` records each call.
function fakeCatalog(names) {
  const calls = [];
  const llm = {
    async resolveModelInfo(provider, id) {
      if (this !== llm) throw new TypeError('resolveModelInfo called without its service');
      calls.push([provider, id]);
      const name = names[`${provider}/${id}`];
      if (name === undefined) throw Object.assign(new Error(`no adapter registered for provider "${provider}"`), { code: 'NO_ADAPTER' });
      return { provider, id, name };
    },
    listConfigurableProviders: () => [],
  };
  return { llm, calls };
}

// The log under `CATALOG_ID`, opened by the request header that names it.
function catalogLog() {
  const log = reusedCallIdAcrossSteps().map(event => {
    if (event.type !== 'assistant/message') return event;
    const source = { ...event.data.message.source, model: CATALOG_ID };
    return { ...event, data: { ...event.data, message: { ...event.data.message, source } } };
  });
  return sessionLog([log[0], requestHeader({ model: CATALOG_ID }), ...log.slice(1)]);
}

test('a model call whose pair the llm catalog names is priced under that name', async () => {
  assert.notEqual(modelPolicyFor(OPUS_NAME, DEFAULT_CACHE_TTL).cRatio, modelPolicyFor(CATALOG_ID, DEFAULT_CACHE_TTL).cRatio,
    'the name and the id price apart');
  const { llm, calls } = fakeCatalog({ [`${PROVIDER}/${CATALOG_ID}`]: OPUS_NAME });
  const session = fakeSession({ id: 's-catalog' });
  const { ctx, table } = mountHost({ sessions: [session], llm });
  await settled();
  const log = catalogLog();
  const header = log.findIndex(event => event.type === 'request/header');
  emitLog(ctx, session, log.slice(0, header + 1));
  await settled();
  emitLog(ctx, session, log.slice(header + 1));

  const { watcher } = table.get('s-catalog');
  assert.equal(watcher.getHistory().length, 2);
  assert.equal(watcher.getEpochModel(), OPUS_NAME);
  assert.equal(watcher.getStatus().cRatio, modelPolicyFor(OPUS_NAME, DEFAULT_CACHE_TTL).cRatio);
  assert.deepEqual(calls, [[PROVIDER, CATALOG_ID]]);
  ctx.dispose();
});

test('a resolveModelInfo that throws synchronously leaves the entry live and every call under its id', async (t) => {
  const lines = captureStderr(t);
  const rejections = [];
  const onUnhandled = reason => rejections.push(reason);
  process.on('unhandledRejection', onUnhandled);
  t.after(() => process.off('unhandledRejection', onUnhandled));
  const llm = {
    resolveModelInfo() { throw new Error('catalog unavailable'); },
    listConfigurableProviders: () => [],
  };
  const live = fakeSession({ id: 's-thrown-live' });
  const listed = fakeSession({ id: 's-thrown-snapshot' });
  const log = catalogLog();
  const { ctx, table } = mountHost({
    sessions: [live, listed], llm,
    readSession: async sessionId => ({ session: {}, inheritedEventCount: 0, events: sessionId === listed.id ? log : [] }),
  });
  await settled();
  emitLog(ctx, live, log);
  await settled();
  for (const id of [live.id, listed.id]) {
    const entry = table.get(id);
    assert.equal(entry.state, 'live', id);
    assert.equal(entry.watcher.getHistory().length, 2, id);
    assert.equal(entry.watcher.getEpochModel(), CATALOG_ID, id);
  }
  assert.deepEqual(hostLines(lines), []);
  assert.deepEqual(rejections, []);
  ctx.dispose();
});
