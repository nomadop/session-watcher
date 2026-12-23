// The `/session-watcher` RPC channel over the DSH host's watcher table: the state each reply carries, the payload each endpoint shares with its express route, the route's failure codes, the pricing write's fan-out to every live watcher, and the handoff catalog `handoff/list` answers, which has no express route.
import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve as resolvePath } from 'node:path';
import { fileURLToPath } from 'node:url';

import { applyHost } from '../dsh/src/host.js';
import { createRpcHandler } from '../dsh/src/rpc.js';
import { createRequest } from '../dsh/src/client/context.js';
import { mount as mountPricingChip } from '../public/elements/pricingChip.js';
import { pricingSourceLabel } from '../public/lib/pricingHelpers.js';
import { PI_AI_SERVICE } from '../dsh/src/pi-ai-integration.js';
import { LOCAL_CARRIER_BUNDLE, OFFICIAL_CARRIER_BUNDLE } from '../dsh/src/carrier-cache-switch.js';
import { getStore, closeStoreGlobal } from '../lib/store.js';
import { _resetRateLampManagerForTest, getLiveLedger } from '../lib/rate-lamp-manager.js';
import { statusWire, statusWireWithLedger, bucketsPayload, pricingResponse, scoreRejection, loadedHandoffPayload } from '../lib/wire.js';
import { buildLoadPage } from '../lib/history-notes.js';
import { createDshDialogueSource } from '../lib/harness/dsh/dialogue-source.js';
import { createDshDialogueProjection } from '../lib/harness/dsh/history-turn-rules.js';
import { createDshTurnRecovery } from '../lib/harness/dsh/turn-recovery.js';
import { buildTurnBrowse } from '../lib/turn-browse.js';
import { forLoadedHandoff } from '../lib/lineage.js';
import { loadPricingOverride } from '../lib/pricing-store.js';
import { modelPolicyFor } from '../lib/model-policy.js';
import { DEFAULT_CACHE_TTL, LONG_CACHE_TTL, ATTRIBUTION_LIMITS, PROMPT_CACHE_IDLE_TTL_TABLE } from '../lib/constants.js';
import {
  reusedCallIdAcrossSteps, REUSED_CALL_ID_FILES, header,
  assistantMessage, compactionPrune, continueCheckpoint, ignorableEvent, innerAttempt, innerCall, innerEnd, innerSealCarrier, loadFollowUp, loadPayload, loadReads, sessionLog,
  systemMessage, turnEnd, turnStart, userMessage,
} from './helpers/dsh-events.js';
import { createFakeContext, fakeSession, fakeSessionLogs, fakeTokenMeter, fakeFs, stockLayout } from './helpers/dsh-fake-context.js';
import { dshCallLog, readResultText, writeFilesUnder } from './helpers/attribution-fixtures.js';
import { innerModeProjection, createModeSelection, createModeAccess, MODE_RECORD_TYPE } from '../dsh/src/inner-mode.js';
import { INNER_ATTEMPT_RECORD_TYPE } from '../dsh/src/inner-seal.js';
import {
  modeKit, monitorKit, compactStreamOf, newSession, fakeAgents, forkSeedOf, sessionQueryError, sessionHeader,
  INHERITING_SETTINGS,
} from './helpers/dsh-mode-kit.js';
import { item, prunedAway, source, wrote } from './helpers/surface-frames.js';
import { MIXED_ACTIVITY, PRUNED_FILE, REPO, mixedLog } from './helpers/dsh-settlement.js';
import { realReadSession } from './helpers/dsh-real-session.js';
import { installDocument } from './helpers/fake-dom.js';
const dialogueProjection = createDshDialogueProjection();

const SKILLS_DIR = fileURLToPath(new URL('../skills/', import.meta.url));
// The code the session service rejects a read of an id it neither holds nor lists with.
const SESSION_NOT_FOUND = 'SESSION_QUERY_SESSION_NOT_FOUND';

let dir;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sw-dsh-rpc-'));
  _resetRateLampManagerForTest();
});

afterEach(() => {
  _resetRateLampManagerForTest();
  closeStoreGlobal();
  rmSync(dir, { recursive: true, force: true });
});

// The host only hands the web server to its registration's shadow, so the fake has no member.
const webServer = {};

// A connection whose `rpc.handle` and `fetch.register` record each registration and answer the real methods' disposer shape.
function fakeConnection() {
  const handled = [];
  const routes = [];
  return {
    handled,
    routes,
    connection: {
      rpc: { handle(channel, handler) { handled.push({ channel, handler }); return async () => {}; } },
      fetch: { register(route) { routes.push(route); return async () => {}; } },
    },
  };
}

// The host over a fake context with a connection and a web server; `snapshots` maps a session id to its snapshot's events, empty unless given, and `listSessions` backs the persisted listing.
function mountHost({
  sessions = [], snapshots = {}, readSession, listSessions, llm, settings, sibling, pluginManager, loader, carrierInstallTarget, surfaceKit,
} = {}) {
  const { handled, routes, connection } = fakeConnection();
  const read = readSession
    ?? (async sessionId => ({ session: {}, inheritedEventCount: 0, events: snapshots[sessionId] ?? [] }));
  const ctx = createFakeContext({ sessions, readSession: read, listSessions, connection, webServer, llm, settings, sibling, pluginManager, loader });
  const { table } = applyHost(ctx, {
    defineTool: definition => definition, storePath: join(dir, 'store.sqlite'), turnNotesRoot: join(dir, 'turn-notes'),
    skillsDir: SKILLS_DIR, carrierInstallTarget, surfaceKit,
  });
  return { ctx, table, handled, routes, handler: handled[0]?.handler };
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

const call = (handler, endpoint, payload) => handler(endpoint, payload, new AbortController().signal, { kind: 'operator' });

const failure = (code, message) => ({ ok: false, error: { code, message, details: {} } });

// The log with every `assistant/message` under `model` and, when given, on `route`; its reads show the lines of `files`.
function logUnder({ model, route, files }) {
  return reusedCallIdAcrossSteps({ files }).map(event => {
    if (event.type !== 'assistant/message') return event;
    const source = { ...event.data.message.source, model, ...(route === undefined ? {} : { provider: route }) };
    return { ...event, data: { ...event.data, message: { ...event.data.message, source } } };
  });
}

const PRO_MODEL = 'deepseek-v4-pro';
const FLASH_MODEL = 'deepseek-v4-flash';
const CLAUDE_MODEL = 'claude-opus-5-5';

// A provider directory listing `route` under one settings entry, and that entry declaring `retention` for it; the llm service names every model by its id, as the adapter base class does.
function declaredLifetime(route, retention) {
  return {
    llm: {
      listConfigurableProviders: () => [
        { provider: route, displayName: route, settingsNs: 'pi-ai', settingsPath: ['providers', route] },
      ],
      resolveModelInfo: async (provider, id) => ({ provider, id, name: id }),
    },
    settings: {
      describe: () => [{ ns: 'pi-ai', revision: 0, value: { providers: { [route]: { cacheRetention: retention } } } }],
    },
  };
}

test('every listed endpoint answers a live session with the value its express route answers', async () => {
  const sessionId = 's-live';
  const route = 'route-long';
  // The files the log reads exist under the session's cwd, with the lines the log shows because the host attributes by them.
  const cwd = join(dir, 'repo');
  writeFilesUnder(cwd, REUSED_CALL_ID_FILES);
  const { ctx, table } = mountHost({
    sessions: [fakeSession({ id: sessionId, cwd })],
    snapshots: { [sessionId]: logUnder({ model: CLAUDE_MODEL, route, files: REUSED_CALL_ID_FILES }) },
    ...declaredLifetime(route, 'long'),
  });
  await settled();
  const store = getStore();
  const { handoffId } = store.insertHandoff({
    sessionId: 's-prior', segment: 0, loadToken: 'token-prior', createdAt: 1000,
    pathsToKeep: '[]', summary: 'prior', summaryTokens: 10, projectId: 'project-1', transcriptPath: null,
  });
  store.insertHandoffLoad({
    handoffId, sessionId, loadedAt: 2000, loaderVersion: 'test', claimResult: 'primary', primarySessionId: sessionId,
    consumerSegment: 0,
  });
  store.upsertTurnNotes([{
    sourceSessionId: 's-prior', anchorUuid: 'anchor-1', uText: 'Compare the two modules.',
    uOriginalChars: 24, note: 'compared', searchTerms: 'compare', sourceTimestamp: 1,
  }]);

  const T = Date.UTC(2026, 9, 1);
  const handler = createRpcHandler({ table, store, now: () => T });
  const { watcher } = table.get(sessionId);
  const live = payload => ({ ok: true, value: { state: 'live', payload } });
  const scores = { [join(cwd, 'src/b.js')]: 'N' };

  assert.deepEqual(await call(handler, 'status', { sessionId }),
    live(statusWireWithLedger(watcher.getStatus(), getLiveLedger(sessionId))));
  assert.deepEqual(await call(handler, 'history', { sessionId }), live(watcher.getHistory()));
  assert.deepEqual(await call(handler, 'buckets', { sessionId }), live(bucketsPayload({
    bucketData: watcher.getBucketData(), status: watcher.getStatus(), sessionId, now: T,
  })));

  const lineage = forLoadedHandoff({ store, sessionId });
  assert.deepEqual(lineage.map(source => source.sessionId), ['s-prior'], 'the session loaded the prior one');
  const { sections } = buildTurnBrowse({ dialogueProjection, store, lineage });
  assert.ok(sections.length > 0, 'the lineage has turn notes to browse');
  assert.deepEqual(await call(handler, 'turn/browse', { sessionId }), live({ sections }));

  assert.deepEqual(await call(handler, 'preview', { sessionId, scores }), live({ scenario: watcher.readScenario(scores) }));

  const answered = await call(handler, 'user-overrides', { sessionId, scores });
  assert.deepEqual(answered, live({ ...statusWire(watcher.getStatus()), changed: true }));
  assert.equal(watcher.getBucketData().paths.find(row => row.path === join(cwd, 'src/b.js')).tier, 'N');

  const longRow = modelPolicyFor(CLAUDE_MODEL, LONG_CACHE_TTL);
  assert.notEqual(longRow.cRatio, modelPolicyFor(CLAUDE_MODEL, DEFAULT_CACHE_TTL).cRatio, 'the rows price apart');
  assert.equal(watcher.getEpochModel(), CLAUDE_MODEL);
  const priced = await call(handler, 'pricing', { sessionId });
  assert.deepEqual(priced, live({
    ...pricingResponse({ model: CLAUDE_MODEL, saved: loadPricingOverride(CLAUDE_MODEL), policy: longRow, cacheTtl: LONG_CACHE_TTL }),
    session_id: sessionId,
  }));
  assert.equal(priced.value.payload.ttl, LONG_CACHE_TTL, 'the lifetime the entry declared is the one to look the price up under');
  assert.equal(priced.value.payload.effective.source, 'table');
  ctx.dispose();
});

const liveReply = payload => ({ ok: true, value: { state: 'live', payload } });

// The project key of a session is its cwd resolved, so an absolute cwd and the projectId of a stored handoff are the same literal.
const PROJECT_A = '/work/project-a';
const PROJECT_B = '/work/project-b';

// A handoff of `projectId` made by `sessionId` at `createdAt`; the store's own `insertHandoff` writes it.
function addHandoff(store, { sessionId, loadToken, createdAt, nextTask = null, projectId }) {
  store.insertHandoff({ sessionId, segment: 0, loadToken, createdAt, pathsToKeep: '[]', summary: 'sum', summaryTokens: 3, nextTask, projectId });
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

// Handoffs spread across two projects and none, made at known distances before `now`: the session `own` made `self-made-owl` itself, which a bare load never offers it, and `sibling-fox` is the one handoff of another session that a bare load would deliver to it.
function seedCatalog(store, own, now) {
  addHandoff(store, { sessionId: own, loadToken: 'self-made-owl', createdAt: now - 3 * HOUR, nextTask: 'continue here', projectId: PROJECT_A });
  addHandoff(store, { sessionId: 's-prior', loadToken: 'sibling-fox', createdAt: now - 5 * MINUTE, projectId: PROJECT_A });
  addHandoff(store, { sessionId: 's-prior', loadToken: 'delivered-pine', createdAt: now - 2 * DAY, nextTask: 'delivered task', projectId: PROJECT_A });
  addHandoff(store, { sessionId: 's-prior', loadToken: 'elsewhere-moth', createdAt: 4000, nextTask: 'other project', projectId: PROJECT_B });
  addHandoff(store, { sessionId: 's-prior', loadToken: 'nowhere-crow', createdAt: 5000, nextTask: 'no project', projectId: null });
  store.deliverHandoffByToken('delivered-pine', { sessionId: 's-consumer', loaderVersion: 'test', consumerSegment: 0 });
}

test('handoff/list answers a live session with its project\'s whole handoff catalog, its own handoffs included and other projects left out, and writes no delivery', async () => {
  const sessionId = 's-browse';
  const { ctx, handler } = mountHost({ sessions: [fakeSession({ id: sessionId, cwd: PROJECT_A })] });
  await settled();
  const store = getStore();
  seedCatalog(store, sessionId, Date.now());
  const deliveredAt = store.getHandoffByToken('delivered-pine').deliveredAt;
  const tokens = ['self-made-owl', 'sibling-fox', 'delivered-pine', 'elsewhere-moth', 'nowhere-crow'];
  const facts = () => ({
    bindings: tokens.map(token => store.getHandoffByToken(token)),
    loads: store._db.prepare('SELECT * FROM handoff_load ORDER BY handoff_id, session_id, loaded_at').all().map(row => ({ ...row })),
  });
  const before = facts();
  assert.equal(before.loads.length, 1, 'the fixture delivered one handoff');

  assert.deepEqual(await call(handler, 'handoff/list', { sessionId }), liveReply({
    items: [
      { loadToken: 'sibling-fox', age: '5 min ago', nextTask: null, deliveredAt: null },
      { loadToken: 'self-made-owl', age: '3h ago', nextTask: 'continue here', deliveredAt: null },
      { loadToken: 'delivered-pine', age: '2d ago', nextTask: 'delivered task', deliveredAt },
    ],
  }));
  assert.deepEqual(facts(), before);
  ctx.dispose();
});

test('a user-overrides call through the host\'s handler writes the caller\'s session on the host\'s events route', async () => {
  const sessionId = 's-publish';
  const { ctx, handler, routes } = mountHost({
    sessions: [fakeSession({ id: sessionId })], snapshots: { [sessionId]: reusedCallIdAcrossSteps() },
  });
  await settled();
  assert.equal(routes.length, 1);
  const response = await routes[0].fetch(new Request('http://localhost/api/session-watcher.events'));
  const reader = response.body.getReader();
  assert.equal(await nextFrame(reader), ': open\n\n');
  await call(handler, 'user-overrides', { sessionId, scores: {} });
  assert.equal(await nextFrame(reader), `data: ${JSON.stringify({ sessionId })}\n\n`);
  ctx.dispose();
});

// A session whose two files are on disk under its directory, which a host mounts the way each of its lifetimes does.
function keptSession() {
  const sessionId = 's-keep';
  const cwd = join(dir, 'repo');
  writeFilesUnder(cwd, REUSED_CALL_ID_FILES);
  const files = { a: join(cwd, 'src/a.js'), b: join(cwd, 'src/b.js') };
  const mount = () => mountHost({ sessions: [fakeSession({ id: sessionId, cwd })], snapshots: { [sessionId]: reusedCallIdAcrossSteps() } });
  const tiers = async handler => Object.fromEntries(
    (await call(handler, 'score-candidates', { sessionId })).value.payload.candidates.map(({ key, tier }) => [key, tier]),
  );
  return { sessionId, files, mount, tiers };
}

test('a score through user-overrides is in force for the host that next opens the store, the first one released and the session rebuilt on demand', async () => {
  const { sessionId, files, mount, tiers } = keptSession();
  const first = mount();
  await settled();
  assert.deepEqual(await tiers(first.handler), { [files.a]: 'A', [files.b]: 'A' });
  assert.equal((await call(first.handler, 'user-overrides', { sessionId, scores: { [files.b]: 'N' } })).ok, true);
  first.ctx.dispose();
  closeStoreGlobal();

  const second = mount();
  await settled();

  assert.deepEqual(await tiers(second.handler), { [files.a]: 'A', [files.b]: 'N' });
  second.ctx.dispose();
});

test('score-candidates still lists a file held with no line, which the monitor\'s file list reads', async () => {
  const { sessionId, files, mount, tiers } = keptSession();
  const { ctx, table, handler } = mount();
  try {
    await settled();
    // An inner prune restates the second file as held with no line.
    const { watcher } = table.get(sessionId);
    watcher.applyHarnessFrame({
      transition: 'append', batches: [], surface: [item(1000, [source(wrote(files.a, ['export const a = 1;']), prunedAway(files.b, 3))], { rebase: true })],
      sourceObserved: true, captureMode: 'live',
    });
    assert.deepEqual(watcher.getHeldLines(files.b), [], 'the precondition: the second file holds no line');
    assert.deepEqual(await tiers(handler), { [files.a]: 'A', [files.b]: 'A' });
  } finally {
    ctx.dispose();
  }
});

test('a pricing write under one session\'s epoch model restamps every live watcher of that model and leaves another model\'s watcher unchanged', async () => {
  const proLog = logUnder({ model: PRO_MODEL });
  const { ctx, table, handler } = mountHost({
    sessions: ['s-pro-a', 's-pro-b', 's-flash'].map(id => fakeSession({ id })),
    snapshots: { 's-pro-a': proLog, 's-pro-b': proLog, 's-flash': logUnder({ model: FLASH_MODEL }), 's-pro-late': proLog },
  });
  await settled();
  const ids = ['s-pro-a', 's-pro-b', 's-flash'];
  // What a session's own status endpoint answers of the price, the way a page reads it.
  const priceOf = async sessionId => {
    const { cRatio, cRatioSource } = (await call(handler, 'status', { sessionId })).value.payload;
    return [cRatio, cRatioSource];
  };
  const proRow = modelPolicyFor(PRO_MODEL, DEFAULT_CACHE_TTL).cRatio;
  const flashRow = modelPolicyFor(FLASH_MODEL, DEFAULT_CACHE_TTL).cRatio;
  assert.deepEqual(await Promise.all(ids.map(priceOf)), [[proRow, 'table'], [proRow, 'table'], [flashRow, 'table']]);
  // A write answers what a read would right after it, naming the session that wrote.
  const answerTo = sessionId => liveReply({
    ...pricingResponse({ model: PRO_MODEL, saved: loadPricingOverride(PRO_MODEL), policy: modelPolicyFor(PRO_MODEL, DEFAULT_CACHE_TTL), cacheTtl: DEFAULT_CACHE_TTL }),
    session_id: sessionId,
  });

  const saved = await call(handler, 'pricing/save', { sessionId: 's-pro-a', readPrice: 1, writePrice: 7 });
  assert.deepEqual(saved, answerTo('s-pro-a'));
  assert.equal(saved.value.payload.effective.source, 'saved');
  assert.equal(saved.value.payload.ttl, DEFAULT_CACHE_TTL, 'a session whose route declared nothing is looked up under the default lifetime');
  assert.deepEqual(await Promise.all(ids.map(priceOf)), [[7, 'saved'], [7, 'saved'], [flashRow, 'table']]);

  ctx.emit('session/created', fakeSession({ id: 's-pro-late' }));
  await settled();
  assert.deepEqual(await priceOf('s-pro-late'), [7, 'saved'], 'a watcher composed after the write resolves the override');

  const deleted = await call(handler, 'pricing/delete', { sessionId: 's-pro-b' });
  assert.deepEqual(deleted, answerTo('s-pro-b'));
  assert.equal(deleted.value.payload.effective.source, 'table');
  assert.deepEqual(await Promise.all(['s-pro-a', 's-pro-b', 's-pro-late', 's-flash'].map(priceOf)),
    [[proRow, 'table'], [proRow, 'table'], [proRow, 'table'], [flashRow, 'table']]);
  assert.equal(table.get('s-pro-a').watcher.getStatus().cRatio, proRow);
  ctx.dispose();
});

test('the dashboard\'s pricing chip shows, saves and resets a DSH session\'s prices over the real RPC answers', async (t) => {
  const sessionId = 's-pro';
  const { ctx, handler } = mountHost({ sessions: [fakeSession({ id: sessionId })], snapshots: { [sessionId]: logUnder({ model: PRO_MODEL }) } });
  await settled();
  installDocument(t);
  const root = document.createElement('div');
  const request = createRequest((endpoint, payload) => call(handler, endpoint, { ...payload, sessionId }));
  const chip = mountPricingChip(root, { request, transport: { refresh() {} } });
  const at = name => root.querySelector(`.sw-pricing-${name}`);
  const shows = source => at('chip-label').innerHTML.endsWith(`write · ${pricingSourceLabel(source, PRO_MODEL)}`);
  const tableSource = modelPolicyFor(PRO_MODEL, DEFAULT_CACHE_TTL).cRatioSource;
  // The page's snapshot lands before the chip's first read is answered.
  chip.update({ bucketData: (await call(handler, 'buckets', { sessionId })).value.payload });
  await settled();
  assert.ok(shows(tableSource), at('chip-label').innerHTML);
  await at('chip').click();

  at('read').value = '1';
  at('write').value = '7';
  at('read').dispatch('input');
  await at('save').click();
  assert.equal(at('save').textContent, '✓ Saved');
  assert.ok(shows('saved'), at('chip-label').innerHTML);
  assert.equal(loadPricingOverride(PRO_MODEL).writePrice, 7);

  await at('reset').click();
  assert.equal(loadPricingOverride(PRO_MODEL), null);
  assert.ok(shows(tableSource), at('chip-label').innerHTML);
  assert.equal(at('write').value, '', 'the form shows the table prices again');
  assert.equal(at('error').style.display, 'none');
  ctx.dispose();
});

// A handler over `table` whose `publish` records each session id it is handed.
function publishingHandler(table) {
  const published = [];
  const handler = createRpcHandler({ table, store: getStore(), publish: sessionId => published.push(sessionId) });
  return { handler, published };
}

test('a pricing write publishes every live session it refreshed, a save or a delete that leaves a session\'s ratio where it was included', async () => {
  const proLog = logUnder({ model: PRO_MODEL });
  let release;
  const pending = new Promise((resolve) => { release = resolve; });
  const snapshots = { 's-pro-a': proLog, 's-pro-b': proLog, 's-flash': logUnder({ model: FLASH_MODEL }) };
  const { ctx, table } = mountHost({
    sessions: ['s-pro-a', 's-pro-b', 's-flash', 's-boot'].map(id => fakeSession({ id })),
    readSession: sessionId => (sessionId === 's-boot'
      ? pending : Promise.resolve({ session: {}, inheritedEventCount: 0, events: snapshots[sessionId] })),
  });
  await settled();
  assert.equal(table.get('s-boot').state, 'bootstrapping');
  const { handler, published } = publishingHandler(table);
  const proRow = modelPolicyFor(PRO_MODEL, DEFAULT_CACHE_TTL).cRatio;
  const priceOf = async sessionId => {
    const { cRatio, cRatioSource } = (await call(handler, 'status', { sessionId })).value.payload;
    return [cRatio, cRatioSource];
  };
  const proWatcher = table.get('s-pro-a').watcher;
  const engineReports = [];
  const refresh = proWatcher.refreshReadPolicies.bind(proWatcher);
  proWatcher.refreshReadPolicies = () => { const result = refresh(); engineReports.push(result.changed); return result; };
  const live = ['s-pro-a', 's-pro-b', 's-flash'];

  assert.equal((await call(handler, 'pricing/save', { sessionId: 's-pro-a', readPrice: 1, writePrice: 7 })).ok, true);
  assert.deepEqual(published, live, 'every live session, not a bootstrapping one');
  assert.deepEqual(engineReports, [true]);

  assert.equal((await call(handler, 'pricing/delete', { sessionId: 's-pro-b' })).ok, true);
  assert.deepEqual(published, [...live, ...live]);
  assert.deepEqual(await priceOf('s-pro-a'), [proRow, 'table']);

  published.length = 0;
  engineReports.length = 0;
  assert.equal((await call(handler, 'pricing/save', { sessionId: 's-pro-a', readPrice: 1, writePrice: proRow })).ok, true);
  assert.deepEqual(engineReports, [false], 'the Engine sees no change in a ratio that stayed');
  assert.deepEqual(published, live, 'the source moved from the table to the saved value, so the session is published');
  assert.deepEqual(await priceOf('s-pro-b'), [proRow, 'saved']);

  published.length = 0;
  assert.equal((await call(handler, 'pricing/delete', { sessionId: 's-pro-a' })).ok, true);
  assert.deepEqual(engineReports, [false, false]);
  assert.deepEqual(published, live);
  assert.deepEqual(await priceOf('s-pro-b'), [proRow, 'table']);
  release({ session: {}, inheritedEventCount: 0, events: [] });
  await settled();
  ctx.dispose();
});

test('a successful user-overrides publishes the caller\'s session once and an invalid body or a refused batch publishes nothing', async () => {
  const { ctx, table } = mountHost({
    sessions: ['s-caller', 's-bystander'].map(id => fakeSession({ id })),
    snapshots: { 's-caller': reusedCallIdAcrossSteps(), 's-bystander': reusedCallIdAcrossSteps() },
  });
  await settled();
  const { handler, published } = publishingHandler(table);

  assert.equal((await call(handler, 'user-overrides', { sessionId: 's-caller', scores: [] })).ok, false);
  assert.deepEqual(published, [], 'the invalid body publishes nothing');
  assert.equal((await call(handler, 'user-overrides', { sessionId: 's-caller', scores: { '/repo/src/not-held.js': 'N' } })).ok, false);
  assert.deepEqual(published, [], 'a batch refused whole publishes nothing');
  assert.equal((await call(handler, 'user-overrides', { sessionId: 's-caller', scores: {} })).ok, true);
  assert.deepEqual(published, ['s-caller']);
  ctx.dispose();
});

test('bucket/file answers the held lines of a held path as the host\'s working tree reads them, and a failure for a body or a path it cannot serve', async () => {
  const sessionId = 's-file';
  const cwd = join(dir, 'repo');
  writeFilesUnder(cwd, REUSED_CALL_ID_FILES);
  const { ctx, handler } = mountHost({
    sessions: [fakeSession({ id: sessionId, cwd })], snapshots: { [sessionId]: reusedCallIdAcrossSteps() },
  });
  await settled();
  const held = join(cwd, 'src/b.js');
  const file = path => call(handler, 'bucket/file', { sessionId, path });

  assert.deepEqual(await file(held), liveReply({
    path: held, total: 2,
    runs: [{ offset: 1, lines: [{ number: 1, text: 'export const b = 2;' }, { number: 2, text: 'export default b;' }] }],
    selectedLines: [1, 2],
  }));
  const notHeld = failure('not_held', 'The path is not held in the current context.');
  assert.deepEqual(await file(join(cwd, 'src/c.js')), notHeld);
  assert.deepEqual(await file('skill:tdd'), notHeld);
  const invalid = failure('invalid_body', 'Body must contain { path: string }');
  assert.deepEqual(await call(handler, 'bucket/file', { sessionId }), invalid);
  assert.deepEqual(await file(7), invalid);

  writeFileSync(held, 'x'.repeat(ATTRIBUTION_LIMITS.fileBytes + 1));
  assert.deepEqual(await file(held), liveReply({ path: held, reason: 'too-large' }));
  rmSync(held);
  assert.deepEqual(await file(held), liveReply({ path: held, reason: 'missing' }), 'a held file the disk lost is held and unreadable');
  ctx.dispose();
});

// The session the score cases run on: two files, written under `cwd` for the host to read and value, and a skill, each read by a
// call of its own, and the log of those calls with the cut after each.
const SCORED_A_LINES = ['export const a = 1;', 'export const a2 = 2;'];
const SCORED_B_LINES = ['export const b = 2;', 'export default b;'];
const SCORED_SKILL = 'skill:tdd';
function scoredSession(cwd) {
  writeFilesUnder(cwd, { 'src/a.js': SCORED_A_LINES, 'src/b.js': SCORED_B_LINES });
  const [a, b] = ['src/a.js', 'src/b.js'].map(file => join(cwd, file));
  const skillText = ['<skill_content name="tdd">', '<skill_instructions>', '# Test-Driven Development', 'Red, then green.', '</skill_instructions>', '</skill_content>'].join('\n');
  const { events, cuts } = dshCallLog([
    { name: 'read', args: { file_path: 'src/a.js' }, text: readResultText(a, SCORED_A_LINES) },
    { name: 'read', args: { file_path: 'src/b.js' }, text: readResultText(b, SCORED_B_LINES) },
    { name: 'skill', args: { name: 'tdd' }, text: skillText },
  ]);
  return { a, b, events, cuts };
}

test('user-overrides and preview score the files and the skill of a live session, and refuse a batch whole', async () => {
  const sessionId = 's-scores';
  const cwd = join(dir, 'repo');
  const { a, b, events } = scoredSession(cwd);
  const { ctx, table, handler: hostHandler } = mountHost({ sessions: [fakeSession({ id: sessionId, cwd })], snapshots: { [sessionId]: events } });
  await settled();
  const { watcher } = table.get(sessionId);
  const { handler, published } = publishingHandler(table);
  const tiers = async () => {
    const { payload } = (await call(handler, 'buckets', { sessionId })).value;
    return Object.fromEntries([...payload.paths.map(row => [row.path, row.tier]), ...payload.skills.map(row => [`skill:${row.name}`, row.tier])]);
  };
  const SKILL = SCORED_SKILL;
  const base = watcher.getStatus().bDefault;
  assert.deepEqual(await tiers(), { [a]: 'A', [b]: 'A', [SKILL]: 'N' }, 'a skill is at N until scored');

  const scores = { [a]: 'N' };
  const previewed = await call(handler, 'preview', { sessionId, scores });
  assert.equal(previewed.value.payload.scenario.reliable, true);
  assert.deepEqual(published, [], 'a preview publishes nothing');
  assert.equal(watcher.getStatus().bDefault, base, 'and moves nothing');
  const applied = await call(handler, 'user-overrides', { sessionId, scores });
  assert.deepEqual(applied, liveReply({ ...statusWire(watcher.getStatus()), changed: true }));
  assert.equal(applied.value.payload.bDefault, previewed.value.payload.scenario.bDefault, 'the apply reads what the preview read');
  assert.ok(applied.value.payload.bDefault < base);
  assert.deepEqual(await tiers(), { [a]: 'N', [b]: 'A', [SKILL]: 'N' });
  assert.deepEqual(published, [sessionId]);

  // The lines a path holds are read as they were before the score, and the tier it is at selects none of them.
  assert.deepEqual(await call(hostHandler, 'bucket/file', { sessionId, path: a }), liveReply({
    path: a, total: 2, runs: [{ offset: 1, lines: SCORED_A_LINES.map((text, index) => ({ number: index + 1, text })) }],
    selectedLines: [],
  }));

  const before = { status: watcher.getStatus(), history: watcher.getHistory(), bucket: watcher.getBucketData() };
  const mixed = { [b]: 'N', [`${a}#a`]: 'S', [SKILL]: 'maybe', [a]: 'include' };
  const refused = watcher.readScenario(mixed).rejected;
  assert.deepEqual(refused.map(({ code, key }) => [code, key]), [['unknown_resource', `${a}#a`], ['invalid_tier', SKILL], ['invalid_tier', a]]);
  const refusal = failure('invalid_scores', scoreRejection(refused).message);
  assert.deepEqual(await call(handler, 'user-overrides', { sessionId, scores: mixed }), refusal);
  assert.deepEqual(await call(handler, 'preview', { sessionId, scores: mixed }), refusal);
  for (const { key } of refused) assert.ok(refusal.error.message.includes(JSON.stringify(key)), key);
  assert.deepEqual({ status: watcher.getStatus(), history: watcher.getHistory(), bucket: watcher.getBucketData() }, before);
  assert.deepEqual(published, [sessionId], 'a refused batch publishes nothing');

  assert.equal((await call(handler, 'user-overrides', { sessionId, scores: { [a]: 'A' } })).ok, true);
  assert.deepEqual(await tiers(), { [a]: 'A', [b]: 'A', [SKILL]: 'N' });
  assert.equal(watcher.getStatus().bDefault, base, 'a file at A is the baseline as it was');
  assert.equal((await call(handler, 'user-overrides', { sessionId, scores: { [SKILL]: 'A' } })).ok, true);
  assert.deepEqual(await tiers(), { [a]: 'A', [b]: 'A', [SKILL]: 'A' });
  assert.ok(watcher.getStatus().bDefault > base, 'a skill scored at A adds its resident total to the baseline');
  ctx.dispose();
});

// A file whose attributed lines do not fit the R threshold whole, read by a call of its own, and a short one after it, so the long
// file is in a point the baseline was read at.
const LONG_LINES = Array.from({ length: 150 }, (_, at) => `export const value${at + 1} = ${at + 1};`);
function longSession(cwd) {
  writeFilesUnder(cwd, { 'src/long.js': LONG_LINES, 'src/short.js': SCORED_B_LINES });
  const [long, short] = ['src/long.js', 'src/short.js'].map(file => join(cwd, file));
  const { events } = dshCallLog([
    { name: 'read', args: { file_path: 'src/long.js' }, text: readResultText(long, LONG_LINES) },
    { name: 'read', args: { file_path: 'src/short.js' }, text: readResultText(short, SCORED_B_LINES) },
    { name: 'read', args: { file_path: 'src/short.js' }, text: readResultText(short, SCORED_B_LINES) },
  ]);
  return { long, short, events };
}

test('bucket/file selects the held lines of the tier the file is at, and the rows of buckets state what the baseline counts of each', async () => {
  const sessionId = 's-selected';
  const cwd = join(dir, 'repo');
  const { long, events } = longSession(cwd);
  const { ctx, table, handler: hostHandler } = mountHost({ sessions: [fakeSession({ id: sessionId, cwd })], snapshots: { [sessionId]: events } });
  await settled();
  const { watcher } = table.get(sessionId);
  const { handler } = publishingHandler(table);
  const held = Array.from({ length: 150 }, (_, at) => at + 1);
  const selected = async () => (await call(hostHandler, 'bucket/file', { sessionId, path: long })).value.payload;
  const buckets = async () => (await call(handler, 'buckets', { sessionId })).value.payload;
  const rowOf = payload => payload.paths.find(row => row.path === long);
  const reconciled = payload => {
    const counted = payload.dead + [...payload.paths, ...payload.skills].reduce((sum, row) => sum + row.bContribution, 0);
    assert.ok(Math.abs(counted - payload.bDefault) < 1e-6, `${counted} against ${payload.bDefault}`);
  };

  const asA = await buckets();
  reconciled(asA);
  assert.ok(rowOf(asA).bContribution > 0);
  assert.deepEqual((await selected()).selectedLines, held);
  const state = () => JSON.stringify({ status: watcher.getStatus(), history: watcher.getHistory(), bucket: watcher.getBucketData() });
  const before = state();
  await selected();
  assert.equal(state(), before, 'the drawer read moves no formal reading');

  assert.equal((await call(handler, 'user-overrides', { sessionId, scores: { [long]: 'R' } })).ok, true);
  // With no tree the first two numbered rows fit R, but the third does not.
  assert.deepEqual((await selected()).selectedLines, [1, 2]);
  const asR = await buckets();
  reconciled(asR);
  assert.deepEqual([rowOf(asR).tokens, rowOf(asR).lineNumbers, rowOf(asR).tier], [rowOf(asA).tokens, rowOf(asA).lineNumbers, 'R']);
  assert.ok(rowOf(asR).bContribution < rowOf(asA).bContribution);

  assert.equal((await call(handler, 'user-overrides', { sessionId, scores: { [long]: 'N' } })).ok, true);
  assert.deepEqual((await selected()).selectedLines, []);
  assert.equal(rowOf(await buckets()).bContribution, 0);
  ctx.dispose();
});

test('a pricing read or write with no epoch model answers no_model', async () => {
  const sessionId = 's-unmeasured';
  const { ctx, table, handler } = mountHost({ sessions: [fakeSession({ id: sessionId })] });
  await settled();
  assert.equal(table.get(sessionId).state, 'live');
  const noModel = failure('no_model', 'Model not yet detected; retry after first API call');
  assert.deepEqual(await call(handler, 'pricing', { sessionId }), noModel);
  assert.deepEqual(await call(handler, 'pricing/save', { sessionId, readPrice: 1, writePrice: 7 }), noModel);
  assert.deepEqual(await call(handler, 'pricing/delete', { sessionId }), noModel);
  assert.equal(loadPricingOverride(''), null, 'nothing was saved under the empty key');
  ctx.dispose();
});

// ── On-demand bootstrap ──────────────────────────────────────────────────────

// A persisted session's listing record, as `sessionQuery.listSessions` answers it.
const persisted = (id, over = {}) => ({ header: header({ id, ...over }), live: false, persisted: true });

// A listing that answers `records` and counts its calls.
function countingListing(records) {
  const listing = () => { listing.calls += 1; return records; };
  listing.calls = 0;
  return listing;
}

// A snapshot read that records each id it is handed and answers `events`.
function recordingReader(events = reusedCallIdAcrossSteps()) {
  const reads = [];
  const readSession = async (sessionId) => { reads.push(sessionId); return { session: {}, inheritedEventCount: 0, events }; };
  return { reads, readSession };
}

const bootstrapping = { ok: true, value: { state: 'bootstrapping' } };
const unobserved = { ok: true, value: { state: 'unobserved' } };

// The next frame of an events stream, or undefined when none is written within one macrotask hop.
async function nextFrame(reader) {
  const next = await Promise.race([reader.read(), settled().then(() => ({ value: undefined }))]);
  return next.value && new TextDecoder().decode(next.value);
}

test('an unobserved session the persisted listing holds is ensured once and answers bootstrapping, then live once its snapshot installs', async () => {
  const listing = countingListing([persisted('s-old')]);
  const { reads, readSession } = recordingReader();
  const { ctx, table, handler } = mountHost({ listSessions: listing, readSession });

  assert.deepEqual(await call(handler, 'status', { sessionId: 's-old' }), bootstrapping);
  assert.deepEqual(reads, ['s-old']);
  await settled();
  assert.equal((await call(handler, 'status', { sessionId: 's-old' })).value.state, 'live');
  assert.equal(table.get('s-old').state, 'live');
  assert.equal(listing.calls, 1, 'an entry the table holds is not listed again');
  assert.deepEqual(reads, ['s-old'], 'and is not read again');
  ctx.dispose();
});

test('an unobserved session the listing lacks answers unobserved and leaves no entry', async () => {
  const listing = countingListing([persisted('s-other')]);
  const { reads, readSession } = recordingReader();
  const { ctx, table, handler } = mountHost({ listSessions: listing, readSession });

  assert.deepEqual(await call(handler, 'status', { sessionId: 's-ghost' }), unobserved);
  assert.equal(listing.calls, 1);
  assert.deepEqual(table.get('s-ghost'), { state: 'unobserved' });
  assert.deepEqual(table.get('s-other'), { state: 'unobserved' }, 'another listed session is not ensured');
  assert.deepEqual(reads, []);
  ctx.dispose();
});

test('two concurrent requests for one persisted session read one snapshot and both answer bootstrapping', async () => {
  let releaseListing;
  const listed = new Promise((resolve) => { releaseListing = resolve; });
  let releaseSnapshot;
  const snapshot = new Promise((resolve) => { releaseSnapshot = resolve; });
  const reads = [];
  const { ctx, handler } = mountHost({
    listSessions: () => listed,
    readSession: (sessionId) => { reads.push(sessionId); return snapshot; },
  });

  const first = call(handler, 'status', { sessionId: 's-twice' });
  const second = call(handler, 'history', { sessionId: 's-twice' });
  releaseListing([persisted('s-twice')]);
  assert.deepEqual(await Promise.all([first, second]), [bootstrapping, bootstrapping]);
  assert.deepEqual(reads, ['s-twice']);

  releaseSnapshot({ session: {}, inheritedEventCount: 0, events: reusedCallIdAcrossSteps() });
  await settled();
  assert.equal((await call(handler, 'status', { sessionId: 's-twice' })).value.state, 'live');
  ctx.dispose();
});

test('a listing that rejects and a composition that throws answer ok false under handler_failed, write one stderr line and leave no entry, and the next request lists again', async (t) => {
  const lines = captureStderr(t);
  let listings = 0;
  // The second listing holds a header whose `cwd` is no string, which the composition rejects: the project key resolves a path from it.
  const notAPath = (() => { try { resolvePath(42); } catch (error) { return error.message; } return null; })();
  assert.ok(notAPath, 'the header is one the composition rejects');
  const listSessions = () => {
    listings += 1;
    if (listings === 1) return Promise.reject(new Error('listing broke'));
    return [persisted('s-broken', listings === 2 ? { cwd: 42 } : {})];
  };
  const { ctx, table, handler } = mountHost({ listSessions });

  assert.deepEqual(await call(handler, 'status', { sessionId: 's-broken' }), failure('handler_failed', 'listing broke'));
  assert.deepEqual(table.get('s-broken'), { state: 'unobserved' });
  assert.deepEqual(await call(handler, 'status', { sessionId: 's-broken' }), failure('handler_failed', notAPath));
  assert.deepEqual(table.get('s-broken'), { state: 'unobserved' });
  assert.deepEqual(lines.filter(line => line.startsWith('s-broken ')), [
    's-broken [dsh-host] handler_failed: listing broke',
    `s-broken [dsh-host] handler_failed: ${notAPath}`,
  ]);

  assert.deepEqual(await call(handler, 'status', { sessionId: 's-broken' }), bootstrapping);
  assert.equal(listings, 3, 'each request after a failure lists again');
  await settled();
  ctx.dispose();
});

test('a bootstrapping or failed entry answers its state without listing', async (t) => {
  captureStderr(t);
  const listing = countingListing([persisted('s-boot'), persisted('s-refused')]);
  const { ctx, handler } = mountHost({
    sessions: [fakeSession({ id: 's-boot' }), fakeSession({ id: 's-refused' })],
    listSessions: listing,
    readSession: sessionId => (sessionId === 's-refused' ? Promise.reject(new Error('read refused')) : new Promise(() => {})),
  });
  await settled();

  assert.deepEqual(await call(handler, 'status', { sessionId: 's-boot' }), bootstrapping);
  assert.deepEqual(await call(handler, 'status', { sessionId: 's-refused' }), {
    ok: true,
    value: { state: 'failed', diagnostic: { scope: 'dsh-host', code: 'read_session_rejected', message: 'read refused' } },
  });
  assert.equal(listing.calls, 0);
  ctx.dispose();
});

test('a session disposed while read is rebuilt on its next request: its removal reaches an open stream, the request answers bootstrapping, and the install reaches the stream before a request answers live', async () => {
  const sessionId = 's-viewed';
  const session = fakeSession({ id: sessionId });
  const { ctx, handler, routes } = mountHost({
    sessions: [session], listSessions: () => [persisted(sessionId)], snapshots: { [sessionId]: reusedCallIdAcrossSteps() },
  });
  await settled();
  assert.equal((await call(handler, 'status', { sessionId })).value.state, 'live');
  const reader = (await routes[0].fetch(new Request('http://localhost/api/session-watcher.events'))).body.getReader();
  assert.equal(await nextFrame(reader), ': open\n\n');
  const signal = `data: ${JSON.stringify({ sessionId })}\n\n`;

  ctx.emit('session/disposed', session);
  assert.equal(await nextFrame(reader), signal, 'the removal reaches the stream');
  assert.deepEqual(await call(handler, 'status', { sessionId }), bootstrapping);
  assert.equal(await nextFrame(reader), signal, 'the install reaches the stream');
  assert.equal((await call(handler, 'status', { sessionId })).value.state, 'live');
  ctx.dispose();
});

// ── The session mode endpoints ───────────────────────────────────────────────

const modeProjection = innerModeProjection({ pluginRecordOf: modeKit.pluginRecordOf });
const modeOf = session => session.snapshotEvents().reduce((state, event) => modeProjection.apply(state, event), modeProjection.init());

// The mode access the host publishes over `sessions`, built from the mode's own selection and projection, with no stored log behind it.
function modeAccessOver(sessions) {
  return createModeAccess({
    sessionOf: id => sessions.find(session => session.id === id),
    readMode: modeOf,
    select: createModeSelection({ agents: fakeAgents(), appendPluginRecord: modeKit.appendPluginRecord }),
    readStored: async () => undefined,
  });
}

// A handler whose table answers `entry` for every session and lists nothing, so any use of the measurement entry shows as a state.
function modeHandler({ innerMode, entry = { state: 'bootstrapping' }, publish } = {}) {
  const handler = createRpcHandler({
    table: { get: () => entry, live: () => [] },
    store: null,
    publish,
    innerMode,
  });
  return { handler };
}

const modeRecords = session => session.snapshotEvents().filter(event => event.type === MODE_RECORD_TYPE).map(event => event.data);
const unavailable = failure('inner_mode_unavailable', 'The inner compaction mode is not available in this host.');

test('inner-mode/select refuses a locked session and a body whose enabled is not a boolean, appending no record and publishing nothing', async () => {
  const published = [];
  const session = newSession('s-refusals');
  const { handler } = modeHandler({ innerMode: () => modeAccessOver([session]), publish: id => published.push(id) });
  const invalid = failure('invalid_body', 'Body must contain { sessionId: string, enabled: boolean }');
  for (const enabled of [undefined, 'true', 1, null]) {
    assert.deepEqual(await call(handler, 'inner-mode/select', { sessionId: session.id, enabled }), invalid, String(enabled));
  }
  assert.deepEqual(await call(handler, 'inner-mode/select', { enabled: true }), failure('invalid_body', 'Body must contain { sessionId: string }'));
  assert.deepEqual(modeRecords(session), []);
  session.append('turn/start', { turn: 1 });
  const locked = failure('inner_mode_locked', 'The inner compaction mode can no longer be chosen once the session has started a turn.');
  assert.deepEqual(await call(handler, 'inner-mode/select', { sessionId: session.id, enabled: true }), locked);
  assert.deepEqual(modeRecords(session), []);
  assert.deepEqual(await call(handler, 'inner-mode', { sessionId: session.id }), { ok: true, value: { mode: 'off', locked: true } });
  assert.deepEqual(published, [], 'the mode\'s notification is the session/event listener\'s, not the endpoint\'s');
});

// ── The inner monitor endpoint ───────────────────────────────────────────────

const monitorUnavailable = failure('inner_monitor_unavailable', 'The inner compaction monitor is not available in this host.');

// ── The mode through the host ────────────────────────────────────────────────

// The `sessionProjections` service a child reads: `register` answers `registration(definition)`, by default a handle whose `stateOf` folds the session's log under that definition.
function fakeProjections(registration) {
  const handleFor = definition => ({
    stateOf: session => session.snapshotEvents().reduce((state, event) => definition.apply(state, event), definition.init(session.header, session.inheritedEventCount)),
  });
  return {
    register(definition) {
      return registration === undefined ? Promise.resolve(handleFor(definition)) : registration(definition, handleFor);
    },
  };
}

// The host over a fake context holding every service the mode's child injects but those in `absent`; `sessions` are the live sessions it lists and looks up.
function mountModeHost({
  sessions = [], absent = [], projections = fakeProjections(), readSession = async () => ({ session: {}, inheritedEventCount: 0, events: [] }), listSessions,
  kit = modeKit, queryKit, sessionReads,
} = {}) {
  const { handled, routes, connection } = fakeConnection();
  const services = {
    tokenMeter: fakeTokenMeter(), fs: fakeFs(), agents: fakeAgents(), attachments: {}, sessionProjections: projections,
  };
  for (const name of absent) delete services[name];
  const ctx = createFakeContext({ sessions, readSession, listSessions, connection, webServer, sessionReads, ...services });
  const tools = [];
  ctx.tools.register = (definition) => { tools.push(definition); };
  const { table } = applyHost(ctx, {
    defineTool: definition => definition, storePath: join(dir, 'store.sqlite'), turnNotesRoot: join(dir, 'turn-notes'),
    skillsDir: SKILLS_DIR, innerKit: kit, readSettings: () => INHERITING_SETTINGS, queryKit,
  });
  return { ctx, table, routes, handler: handled[0].handler, tools };
}

const liveModeSession = id => newSession(id, { header: { cwd: '/repo' } });

test('the host\'s agent/created listener holds the creation until the new subagent\'s first event has been read, so the record stands when the creation settles', async () => {
  const parent = liveModeSession('p-held');
  modeKit.appendPluginRecord(parent, MODE_RECORD_TYPE, { v: 1, enabled: true });
  const child = newSession('c-held', { header: { origin: 'subagent', parentSession: parent.id } });
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const readSession = async (id) => {
    if (id !== child.id) return { session: {}, inheritedEventCount: 0, events: [] };
    await gate;
    return { session: {}, inheritedEventCount: 0, events: child.snapshotEvents() };
  };
  const { ctx } = mountModeHost({ sessions: [parent], readSession });
  await settled();
  let done = false;
  const creation = ctx.emit('agent/created', { agent: { session: child }, source: 'startup' }).then(() => { done = true; });
  await settled();
  assert.equal(done, false, 'the creation waits for the read');
  assert.deepEqual(modeRecords(child), []);
  release();
  await creation;
  assert.deepEqual(modeRecords(child), [{ v: 1, enabled: true }]);
  ctx.dispose();
});

test('a measurement that is still bootstrapping or has failed leaves the mode readable and selectable over the channel', async (t) => {
  captureStderr(t);
  const booting = liveModeSession('s-booting');
  const refused = liveModeSession('s-refused-mode');
  const { ctx, handler } = mountModeHost({
    sessions: [booting, refused], readSession: id => (id === refused.id ? Promise.reject(new Error('read refused')) : new Promise(() => {})),
  });
  await settled();
  assert.deepEqual(await call(handler, 'status', { sessionId: booting.id }), bootstrapping);
  assert.equal((await call(handler, 'status', { sessionId: refused.id })).value.state, 'failed');
  for (const session of [booting, refused]) {
    assert.deepEqual(await call(handler, 'inner-mode/select', { sessionId: session.id, enabled: true }), { ok: true, value: {} }, session.id);
    assert.deepEqual(await call(handler, 'inner-mode', { sessionId: session.id }), { ok: true, value: { mode: 'on', locked: false } }, session.id);
  }
  ctx.dispose();
});

// ── The monitor through the host ─────────────────────────────────────────────

test('the host answers the monitor\'s rows over its channel once its projection is registered, whatever the measurement says: a held session reads the attempts of its own log, an idle one has none and a session the host does not hold is unavailable', async () => {
  const session = liveModeSession('s-host-monitor');
  // The held session's measurement never installs, and the service stores no other log.
  const readSession = id => (id === session.id ? new Promise(() => {}) : Promise.reject(sessionQueryError(`session "${id}" not found`, SESSION_NOT_FOUND)));
  const { ctx, handler } = mountModeHost({ sessions: [session], readSession });
  await settled();
  assert.deepEqual(await call(handler, 'status', { sessionId: session.id }), bootstrapping, 'the measurement is not live');
  assert.deepEqual(await call(handler, 'inner-monitor', { sessionId: session.id }), { ok: true, value: { attempts: [], handoffs: [], scores: [], gates: [], walletAlerts: [], payback: {}, settlements: {} } });

  const start = modeKit.appendPluginRecord(session, INNER_ATTEMPT_RECORD_TYPE, innerAttempt({ range: [3, 4, 5] }).data);
  const { value } = await call(handler, 'inner-monitor', { sessionId: session.id });
  assert.deepEqual(value.attempts.map(row => [row.id, row.status, row.range, row.pruned]), [[start, 'unknown', { first: 3, last: 5, count: 3 }, null]]);
  assert.deepEqual(await call(handler, 'inner-monitor', { sessionId: 's-not-listed' }), monitorUnavailable);
  ctx.dispose();
});

test('the host reads a monitor detail from the session\'s log through the sessionQuery service: a recorded attempt\'s call is answered, its slots are not committed and a log that cannot be read is one inner_monitor_read_failed line', async (t) => {
  const lines = captureStderr(t);
  const session = liveModeSession('s-host-details');
  let refusal = null;
  const reads = [];
  const { readSession: stored } = logsOf(session);
  const readSession = async (sessionId) => {
    reads.push(sessionId);
    if (refusal !== null) throw refusal;
    return stored(sessionId);
  };
  const { ctx, handler } = mountModeHost({ sessions: [session], readSession });
  await settled();
  const start = modeKit.appendPluginRecord(session, INNER_ATTEMPT_RECORD_TYPE, innerAttempt({ range: [3, 4, 5], tail: 'the prompt' }).data);
  reads.length = 0;

  const { value } = await call(handler, 'inner-monitor/call', { sessionId: session.id, attempt: start });

  assert.deepEqual([value.ids, value.row.status, value.request.messages.tail.content[0].text, value.response], [{ start, call: null, end: null, carrier: null }, 'unknown', 'the prompt', null]);
  assert.deepEqual(reads, [session.id], 'one read of the session\'s log through the service');
  assert.deepEqual(await call(handler, 'inner-monitor/slots', { sessionId: session.id, attempt: start }), failure('inner_monitor_not_committed', 'The inner compaction attempt has no committed seal, so it has no slots.'));
  assert.deepEqual(await call(handler, 'inner-monitor/call', { sessionId: 's-not-listed', attempt: start }), monitorUnavailable);

  refusal = new Error('the log could not be read');
  assert.deepEqual(await call(handler, 'inner-monitor/call', { sessionId: session.id, attempt: start }), failure('inner_monitor_read_failed', 'the log could not be read'));
  assert.deepEqual(lines, [`${session.id} [dsh-host] inner_monitor_read_failed: the log could not be read`]);
  ctx.dispose();
});

// ── A stored session through the host ────────────────────────────────────────

// The session service's reads over the logs of `sessions`, each as the service answers a read of a session it knows: its header and the events it holds at the time of the read; any other id is rejected as the service rejects one it neither holds nor lists. `reads` keeps the id of each read.
function logsOf(...sessions) {
  const reads = [];
  return {
    reads,
    readSession: async (sessionId) => {
      reads.push(sessionId);
      const known = sessions.find(session => session.id === sessionId);
      if (known === undefined) throw sessionQueryError(`session "${sessionId}" not found`, SESSION_NOT_FOUND);
      return { session: known.header, inheritedEventCount: known.inheritedEventCount ?? 0, events: known.snapshotEvents() };
    },
  };
}

// A child that chose its mode, ran a turn and finished it.
function finishedChild(id, { enabled = true } = {}) {
  const child = liveModeSession(id);
  modeKit.appendPluginRecord(child, MODE_RECORD_TYPE, { v: 1, enabled });
  child.append('turn/start', { turn: 1 });
  child.append('turn/end', { turn: 1, reason: { kind: 'completed' } });
  return child;
}

// The host releases `session`: the store forgets it, then its disposal is announced, in the order the session store detaches one.
async function release(ctx, sessions, session) {
  sessions.splice(sessions.indexOf(session), 1);
  await ctx.emit('session/disposed', session);
}

test('a finished session the host no longer holds answers its mode from its stored log, though its measurement was never rebuilt: the lock and mode are the log\'s, no watcher is made, no persisted listing is read and no record is written', async () => {
  const child = finishedChild('c-finished');
  const sessions = [child];
  const { readSession, reads } = logsOf(child);
  const listed = [];
  const { ctx, table, handler } = mountModeHost({ sessions, readSession, listSessions: () => { listed.push('listed'); return []; } });
  await settled();
  await release(ctx, sessions, child);
  assert.equal(table.get(child.id).state, 'unobserved', 'the disposal released the watcher');
  reads.length = 0;

  assert.deepEqual(await call(handler, 'inner-mode', { sessionId: child.id }), { ok: true, value: { mode: 'on', locked: true } });

  assert.deepEqual(reads, [child.id], 'one read of the stored log');
  assert.equal(table.get(child.id).state, 'unobserved', 'no watcher was made to answer it');
  assert.deepEqual(listed, [], 'the listing the measurement ensures its entry from was not read');
  assert.deepEqual(modeRecords(child), [{ v: 1, enabled: true }], 'nothing was written');
  ctx.dispose();
});

test('a session the host stores answers its handoffs and their detail over the channel: the rows carry the next task the host\'s store holds under the payload\'s handoff id, the detail reads the log at the seqs the row names, and an address the monitor holds none of is one read failure', async (t) => {
  const lines = captureStderr(t);
  let events = [];
  // The session that prepared the handoff: its log holds the turn its stored note belongs to, at the seq of the user message, and the carrier that sealed it.
  const priorEvents = sessionLog([
    systemMessage(), userMessage({ text: 'ask' }), assistantMessage({ text: 'answer' }),
    innerSealCarrier({ sourceEventSeqs: [1, 2], slots: [{ seqs: [1], text: 'user: ask' }, { seqs: [2], text: 'answered' }], changes: { verbatimSeqs: [1] } }),
  ]);
  const readSession = async (id) => {
    if (id !== 's-stored-handoff' && id !== 's-prior') throw sessionQueryError(`session "${id}" not found`, SESSION_NOT_FOUND);
    return { session: sessionHeader(id), inheritedEventCount: 0, events: id === 's-prior' ? priorEvents : events };
  };
  const { ctx, handler } = mountModeHost({ readSession });
  await settled();
  const { handoffId } = getStore().insertHandoff({
    sessionId: 's-prior', segment: 0, loadToken: 'amber-falcon', createdAt: priorEvents.at(-1).time, pathsToKeep: '[]', summary: 'stored summary', summaryTokens: 3,
    nextTask: 'Carry on from step two', projectId: 'p', transcriptPath: 's-prior',
  });
  getStore().upsertTurnNotes([{
    sourceSessionId: 's-prior', anchorUuid: String(priorEvents[1].seq), uText: 'ask', uOriginalChars: 3, note: 'note', searchTerms: '', sourceTimestamp: priorEvents[1].time,
  }]);
  // The payload the load would have sent: the production payload over the same store and the same logs the host reads.
  const sent = await loadedHandoffPayload({ found: true, handoff_id: handoffId, load_token: 'amber-falcon', created_at: priorEvents.at(-1).time, summary: 'the summary as sent', paths_to_keep: ['/repo/src/a.js'] }, {
    store: getStore(), historyNotesBuilder: buildLoadPage, dialogueSource: createDshDialogueSource({ readSession }), dialogueProjection: createDshDialogueProjection(),
    notice: createDshTurnRecovery().notice,
  });
  const ask = userMessage({ text: 'please work' });
  const before = assistantMessage({ text: 'reply', usage: { inputTokens: 100, outputTokens: 20, cacheReadTokens: 300, cacheWriteTokens: 40 } });
  const after = assistantMessage({ text: 'resumed', usage: { inputTokens: 500, outputTokens: 90, cacheReadTokens: 200, cacheWriteTokens: 10 } });
  events = sessionLog([
    ask, before, continueCheckpoint({ token: 'amber-falcon', startSeq: ask.seq, endSeq: before.seq }),
    loadPayload({ token: 'amber-falcon', handoffId, text: JSON.stringify(sent) }),
    loadReads({ files: [{ path: '/repo/src/a.js', ranges: [{ offset: 1, limit: 1 }], text: '/repo/src/a.js (total lines: 1)\n1: a\n', totalLines: 1, windows: [{ offset: 1, lines: [{ number: 1, text: 'a' }] }] }] }),
    loadFollowUp({ token: 'amber-falcon' }), after,
  ]);
  const payloadSeq = events[3].seq;

  const rows = await call(handler, 'inner-monitor', { sessionId: 's-stored-handoff' });

  assert.equal(rows.ok, true, JSON.stringify(rows));
  assert.deepEqual(rows.value.attempts, []);
  assert.deepEqual(rows.value.handoffs.map(row => [row.id, row.type, row.token, row.nextTask, row.contextChange, row.revision]), [
    [payloadSeq, 'continue', 'amber-falcon', 'Carry on from step two', { before: 460, after: 710, delta: 250, miss: 510 }, events[6].seq],
  ]);

  const detail = await call(handler, 'inner-monitor/handoff', { sessionId: 's-stored-handoff', handoff: payloadSeq });

  assert.equal(detail.ok, true, JSON.stringify(detail));
  assert.deepEqual(detail.value.row, rows.value.handoffs[0]);
  assert.deepEqual([detail.value.summary, detail.value.followUp.startsWith('Handoff "amber-falcon" is loaded.')], ['the summary as sent', true]);
  assert.deepEqual(detail.value.files, [{ path: '/repo/src/a.js', total: 1, runs: [{ offset: 1, lines: [{ number: 1, text: 'a' }] }] }]);
  assert.equal(detail.value.historyNotes, sent.history_notes);
  assert.deepEqual(detail.value.turns, [{ address: 'S1:1-2', users: ['ask'], note: 'note' }]);

  assert.deepEqual(await call(handler, 'inner-monitor/handoff', { sessionId: 's-stored-handoff', handoff: 9999 }), failure('inner_monitor_read_failed', 'the inner monitor holds no handoff 9999'));
  assert.deepEqual(lines, ['s-stored-handoff [dsh-host] inner_monitor_read_failed: the inner monitor holds no handoff 9999']);
  assert.deepEqual(await call(handler, 'inner-monitor/handoff', { sessionId: 's-not-listed', handoff: payloadSeq }), monitorUnavailable);

  // A segment with no seal prices nothing: its base holds the one step the clear counted and no row, and it has no report or curve.
  const unsealed = epoch => ({
    base: { epoch, count: 0, steps: 1, saved: 0, cost: 0, rows: [] }, report: null, curve: null, status: { sealed: false, priced: false, partial: false },
  });
  assert.deepEqual(await call(handler, 'inner-monitor/settlement', { sessionId: 's-stored-handoff', handoff: payloadSeq }), {
    ok: true,
    value: {
      epoch: 1, calls: [{ seq: events[1].seq, stock: 440, post: false }], cut: { segment: 0, through: events[1].seq }, ...unsealed(1),
    },
  }, 'the calls of the segment the clear cut off, the stock the monitor reads of each, and the cut that read stood at');
  assert.deepEqual(await call(handler, 'inner-monitor/settlement', { sessionId: 's-stored-handoff', handoff: 9999 }), failure('inner_monitor_read_failed', 'the inner monitor holds no handoff 9999'));
  assert.deepEqual(await call(handler, 'inner-monitor/settlement', { sessionId: 's-not-listed', handoff: payloadSeq }), monitorUnavailable);
  assert.deepEqual(await call(handler, 'inner-monitor/settlement/current', { sessionId: 's-stored-handoff' }), {
    ok: true,
    value: {
      epoch: 2, calls: [{ seq: events[6].seq, stock: 710, post: false }], cut: { segment: 1, through: events[6].seq }, ...unsealed(2),
    },
  });
  assert.deepEqual(await call(handler, 'inner-monitor/settlement/current', { sessionId: 's-not-listed' }), monitorUnavailable);
  ctx.dispose();
});

// A stored log that is no live session: the object states what a read of it answers.
const storedLog = (id, events) => ({ id, header: sessionHeader(id), snapshotEvents: () => events });
const UNAVAILABLE_CALLS = [
  ['inner-mode', {}, unavailable], ['inner-monitor', {}, monitorUnavailable], ['inner-monitor/call', { attempt: 0 }, monitorUnavailable],
  ['inner-monitor/slots', { attempt: 0 }, monitorUnavailable], ['inner-monitor/slot', { attempt: 0, slot: 0 }, monitorUnavailable],
  ['inner-monitor/settlement', { handoff: 0 }, monitorUnavailable],
];

test('an id the session service neither holds nor lists is unavailable on every page endpoint, while a stored session whose read fails answers a read failure with one stderr line, never off, an empty list or its last answer, and the next read is made again', async (t) => {
  const lines = captureStderr(t);
  const child = finishedChild('c-flaky');
  const sessions = [child];
  const { readSession: stored } = logsOf(child);
  let refusal = null;
  const readSession = async (id) => {
    if (refusal !== null && id === child.id) throw refusal;
    return stored(id);
  };
  const { ctx, handler } = mountModeHost({ sessions, readSession });
  await settled();
  await release(ctx, sessions, child);

  for (const [endpoint, address, expected] of UNAVAILABLE_CALLS) {
    assert.deepEqual(await call(handler, endpoint, { sessionId: 's-nowhere', ...address }), expected, endpoint);
  }
  assert.deepEqual(lines, [], 'an id that is not stored is no failure');
  assert.deepEqual(await call(handler, 'inner-mode', { sessionId: child.id }), { ok: true, value: { mode: 'on', locked: true } });

  for (const cause of [new Error('the stored log is corrupt'), sessionQueryError('failed to read stored session "c-flaky": disk', 'SESSION_QUERY_PERSISTENCE_FAILED')]) {
    refusal = cause;
    lines.length = 0;
    assert.deepEqual(await call(handler, 'inner-mode', { sessionId: child.id }), failure('inner_mode_read_failed', cause.message), cause.message);
    for (const [endpoint, address] of UNAVAILABLE_CALLS.slice(1)) {
      assert.deepEqual(await call(handler, endpoint, { sessionId: child.id, ...address }), failure('inner_monitor_read_failed', cause.message), `${endpoint}: ${cause.message}`);
    }
    assert.deepEqual(lines, [
      `${child.id} [dsh-host] inner_mode_read_failed: ${cause.message}`,
      ...UNAVAILABLE_CALLS.slice(1).map(() => `${child.id} [dsh-host] inner_monitor_read_failed: ${cause.message}`),
    ]);
  }
  refusal = null;
  assert.deepEqual(await call(handler, 'inner-mode', { sessionId: child.id }), { ok: true, value: { mode: 'on', locked: true } }, 'a failure is not kept');
  ctx.dispose();
});

test('a stored session\'s mode is the log\'s once a turn has started, on, off or invalid as the projection reads it, and stays unavailable while none has, nothing standing in for a lock the log does not give', async () => {
  const invalid = storedLog('c-invalid', [ignorableEvent({ type: MODE_RECORD_TYPE, data: { v: 2 } }), turnStart(), turnEnd()]);
  const unstarted = storedLog('c-unstarted', [ignorableEvent({ type: MODE_RECORD_TYPE, data: { v: 1, enabled: true } })]);
  const on = finishedChild('c-on');
  const off = finishedChild('c-off', { enabled: false });
  const { readSession } = logsOf(on, off, invalid, unstarted);
  const { ctx, handler } = mountModeHost({ readSession });
  await settled();

  assert.deepEqual(await call(handler, 'inner-mode', { sessionId: on.id }), { ok: true, value: { mode: 'on', locked: true } });
  assert.deepEqual(await call(handler, 'inner-mode', { sessionId: off.id }), { ok: true, value: { mode: 'off', locked: true } });
  assert.deepEqual(await call(handler, 'inner-mode', { sessionId: invalid.id }), { ok: true, value: { mode: 'invalid', locked: true } });
  assert.deepEqual(await call(handler, 'inner-mode', { sessionId: unstarted.id }), unavailable);
  ctx.dispose();
});

test('a stored session cannot be selected: inner-mode/select answers inner_mode_unavailable with no read of the log and no record, and a plain subagent of a parent that is stored but not live is still left off, with the diagnostic', async (t) => {
  const lines = captureStderr(t);
  const parent = finishedChild('p-stored');
  const child = newSession('c-orphan', { header: { origin: 'subagent', parentSession: parent.id } });
  const { readSession, reads } = logsOf(parent, child);
  const { ctx, handler } = mountModeHost({ readSession });
  await settled();
  reads.length = 0;

  assert.deepEqual(await call(handler, 'inner-mode/select', { sessionId: parent.id, enabled: false }), unavailable);
  assert.deepEqual(reads, [], 'the selection reads no stored log');
  assert.deepEqual(modeRecords(parent), [{ v: 1, enabled: true }]);

  await ctx.emit('agent/created', { agent: { session: child }, source: 'startup' });
  assert.deepEqual(modeRecords(child), [], 'the parent\'s stored mode is no mode to give');
  assert.deepEqual(lines.filter(line => line.startsWith('c-orphan ')), [`c-orphan [dsh-host] inner_mode_not_inherited: the parent session ${parent.id} is not live, so its inner mode is unknown; this subagent stays off`]);
  ctx.dispose();
});

test('a fork read live, then released, then live again under the same id answers each time from its current source: the prefix it inherited is read in all three phases, the stored read writes nothing and leaves nothing for the instance that returns', async () => {
  const parent = liveModeSession('p-lifecycle');
  modeKit.appendPluginRecord(parent, MODE_RECORD_TYPE, { v: 1, enabled: true });
  parent.append('turn/start', { turn: 1 });
  const child = newSession('c-lifecycle', {
    header: { isSeeded: true, origin: 'subagent', parentSession: parent.id }, seed: forkSeedOf(parent, 1), inheritedEventCount: 2,
  });
  const first = modeKit.appendPluginRecord(child, INNER_ATTEMPT_RECORD_TYPE, innerAttempt({ range: [3, 4] }).data);
  const sessions = [parent, child];
  const { readSession, reads } = logsOf(parent, child);
  const { ctx, table, handler } = mountModeHost({ sessions, readSession });
  await settled();
  const modeOn = { ok: true, value: { mode: 'on', locked: true } };
  const attemptsOf = async () => (await call(handler, 'inner-monitor', { sessionId: child.id })).value.attempts.map(row => row.id);
  const logLength = child.snapshotEvents().length;
  reads.length = 0;

  assert.deepEqual([await call(handler, 'inner-mode', { sessionId: child.id }), await attemptsOf()], [modeOn, [first]], 'live');
  assert.deepEqual(reads, [], 'a held session reads no stored log');

  await release(ctx, sessions, child);
  assert.deepEqual([await call(handler, 'inner-mode', { sessionId: child.id }), await attemptsOf()], [modeOn, [first]], 'released');
  assert.deepEqual(reads, [child.id, child.id], 'a stored read for each answer');
  assert.equal(table.get(child.id).state, 'unobserved');

  sessions.push(child);
  await ctx.emit('session/created', child);
  await settled();
  const second = modeKit.appendPluginRecord(child, INNER_ATTEMPT_RECORD_TYPE, innerAttempt({ range: [5, 6] }).data);
  reads.length = 0;
  assert.deepEqual([await call(handler, 'inner-mode', { sessionId: child.id }), await attemptsOf()], [modeOn, [first, second]], 'the instance that returned');
  assert.deepEqual(reads, [], 'the instance answers, not a stored read');

  await release(ctx, sessions, child);
  assert.deepEqual(await attemptsOf(), [first, second], 'released again, from the log as it stands');
  assert.equal(modeRecords(child).length, 1, 'the one record the fork inherited, none copied by a read');
  assert.equal(child.snapshotEvents().length, logLength + 1, 'nothing but the attempt the instance recorded was written');
  ctx.dispose();
});

test('the selection of a held session keeps its synchronous lock check and append through the host, with the stored read behind inner-mode beside it', async () => {
  const blank = liveModeSession('s-select-sync');
  const { ctx, handler } = mountModeHost({ sessions: [blank], readSession: logsOf(blank).readSession });
  await settled();

  const pending = call(handler, 'inner-mode/select', { sessionId: blank.id, enabled: true });
  blank.append('turn/start', { turn: 1 });

  assert.deepEqual(await pending, { ok: true, value: {} });
  assert.deepEqual(await call(handler, 'inner-mode', { sessionId: blank.id }), { ok: true, value: { mode: 'on', locked: true } });
  assert.deepEqual(modeRecords(blank), [{ v: 1, enabled: true }]);
  assert.deepEqual(await call(handler, 'inner-mode/select', { sessionId: blank.id, enabled: false }), failure('inner_mode_locked', 'The inner compaction mode can no longer be chosen once the session has started a turn.'));
  ctx.dispose();
});

// The monitor's details read the response and the records through the checkout's stream readers; without a checkout they skip.
const NEEDS_KIT = monitorKit === null && 'SW_DSH_CHECKOUT is unset';
const NOTES = { 1: 'asked for work', 2: 'read the file', 3: 'finished' };

// A stored log whose first seal committed: the mode chosen on, a turn that asked, read and finished, the attempt's start and call, the prune and the carrier that keeps one note for each of the three sources, then the turn's end.
// It is no live session: the object states the header and the events a read of it answers, and the seqs the monitor's addresses name.
function sealedLog(id) {
  const mode = ignorableEvent({ type: MODE_RECORD_TYPE, data: { v: 1, enabled: true } });
  const turn = turnStart();
  const ask = userMessage({ text: 'please work' });
  const reading = assistantMessage({ text: 'reading the file' });
  const done = assistantMessage({ text: 'all done' });
  const range = [ask.seq, reading.seq, done.seq];
  const tail = 'Write concise continuity notes for the listed parts.';
  const start = innerAttempt({ range, tail });
  const stream = compactStreamOf([
    { type: 'block-start', index: 0, blockType: 'text' },
    { type: 'text-delta', index: 0, text: JSON.stringify(NOTES) },
    { type: 'block-end', index: 0, block: { type: 'text', text: JSON.stringify(NOTES) } },
    { type: 'usage', usage: { inputTokens: 120, outputTokens: 30, totalTokens: 950, cacheReadTokens: 800 } },
    { type: 'finish', reason: { kind: 'stop' } },
  ]);
  const call = innerCall({ range, tail, stream, endedAt: 1_700_000_100_000, attempt: start.seq });
  const prune = compactionPrune(ask);
  const slots = [[ask, NOTES[1]], [reading, NOTES[2]], [done, NOTES[3]]].map(([source, text]) => ({ seqs: [source.seq], text }));
  const carrier = innerSealCarrier({ sourceEventSeqs: [call.seq, prune.seq, ...range], slots });
  const events = [mode, turn, ask, reading, done, start, call, prune, carrier, turnEnd()];
  return { id, header: sessionHeader(id), snapshotEvents: () => events, events, ask, reading, done, start, call, carrier };
}

test('the call, the slots and a slot of a committed attempt of a session the host no longer holds read from the stored log: the response, the carrier\'s notes and the source events at the addresses the rows name, none of it a watcher\'s', { skip: NEEDS_KIT }, async () => {
  const log = sealedLog('c-sealed');
  const { readSession, reads } = logsOf(log);
  const { table, ctx, handler } = mountModeHost({ readSession, kit: monitorKit });
  await settled();
  const sessionId = log.id;

  const rows = await call(handler, 'inner-monitor', { sessionId });
  assert.equal(rows.ok, true, JSON.stringify(rows));
  assert.deepEqual(rows.value.attempts.map(row => [row.id, row.status, row.slots, row.range, row.call.state, row.call.output]),
    [[log.start.seq, 'committed', 3, { first: log.ask.seq, last: log.done.seq, count: 3 }, 'received', JSON.stringify(NOTES)]]);

  const detail = await call(handler, 'inner-monitor/call', { sessionId, attempt: log.start.seq });
  assert.equal(detail.ok, true, JSON.stringify(detail));
  assert.deepEqual(detail.value.ids, { start: log.start.seq, call: log.call.seq, end: null, carrier: log.carrier.seq });
  assert.deepEqual(detail.value.response.blocks, [{ type: 'text', text: JSON.stringify(NOTES) }]);
  assert.equal(detail.value.request.messages.tail.content[0].text, 'Write concise continuity notes for the listed parts.');

  const slots = await call(handler, 'inner-monitor/slots', { sessionId, attempt: log.start.seq });
  assert.equal(slots.ok, true, JSON.stringify(slots));
  assert.deepEqual(slots.value.slots.map(slot => [slot.key, slot.output]), [[log.ask.seq, NOTES[1]], [log.reading.seq, NOTES[2]], [log.done.seq, NOTES[3]]]);
  assert.ok(slots.value.slots[1].input.includes('reading the file'), 'the source the call saw');

  const slot = await call(handler, 'inner-monitor/slot', { sessionId, attempt: log.start.seq, slot: log.reading.seq });
  assert.equal(slot.ok, true, JSON.stringify(slot));
  assert.deepEqual([slot.value.key, slot.value.number, slot.value.seqs, slot.value.c], [log.reading.seq, 2, [log.reading.seq], NOTES[2]]);
  assert.deepEqual(slot.value.events.map(event => [event.seq, event.type, event.visible]), [[log.reading.seq, 'assistant/message', true]]);
  assert.ok(JSON.stringify(slot.value.events[0].blocks).includes('reading the file'));

  assert.equal(reads.length, 4, 'one read of the stored log for each of the four requests');
  assert.equal(table.get(sessionId).state, 'unobserved');
  ctx.dispose();
});

// The chunks an events stream writes, collected as they arrive: `drain()` answers those written since its last call, after the macrotask the stream's delivery takes.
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

test('an attempt record, a call record, an end record and an inner-seal carrier each publish their session once on the events route, and a prune, a reply, a user message and another plugin\'s record publish nothing', async () => {
  const session = liveModeSession('s-monitor-signals');
  // A measurement that never installs applies no frame, so every frame on the route is the child's own.
  const { ctx, routes } = mountModeHost({ sessions: [session], readSession: () => new Promise(() => {}) });
  await settled();
  const stream = await collectingStream(routes[0]);
  assert.deepEqual(await stream.drain(), [': open\n\n']);
  const signal = `data: ${JSON.stringify({ sessionId: session.id })}\n\n`;
  const source = userMessage({ text: 'please work' });

  for (const [why, event] of [
    ['an attempt record', innerAttempt()],
    ['a call record', innerCall()],
    ['an end record', innerEnd({ attempt: 0 })],
    ['an inner-seal carrier', innerSealCarrier({ sourceEventSeqs: [1, 2, 3], slots: [] })],
  ]) {
    await ctx.emit('session/event', session, event);
    assert.deepEqual(await stream.drain(), [signal], why);
  }
  for (const [why, event] of [
    ['a prune', compactionPrune(source)],
    ['a reply', assistantMessage({ text: 'a reply' })],
    ['a user message', userMessage({ text: 'an ask' })],
    ['another plugin\'s record', ignorableEvent({ type: 'plugin:other/thing', data: { v: 1 } })],
  ]) {
    await ctx.emit('session/event', session, event);
    assert.deepEqual(await stream.drain(), [], why);
  }
  ctx.dispose();
});

test('sw_event_read refuses an event the monitor holds in the caller\'s context, and refuses none while the monitor is unpublished', { skip: NEEDS_KIT }, async () => {
  const queryKit = { extractSessionEventText: () => '', HarnessError: class HarnessError extends Error { constructor(message, code) { super(message); this.code = code; } } };
  const codeOf = (tool, session, seq) => tool.execute({ seq }, { agent: { session: { id: session.id, header: { cwd: '/repo' } } }, signal: new AbortController().signal })
    .then(text => (/^Session s-held — /.test(text) ? 'read' : text), error => error.code);
  const session = sealedLog('s-held');
  session.carrier.data.source.verbatimSeqs = [session.ask.seq];
  // The service's log of the session, each event at its seq.
  const bySeq = [];
  for (const event of session.events) bySeq[event.seq] = event;
  const sessionReads = fakeSessionLogs({ [session.id]: { header: { id: session.id, cwd: '/repo' }, events: bySeq } });
  const mount = absent => mountModeHost({ sessions: [session], kit: monitorKit, absent, readSession: () => new Promise(() => {}), queryKit, sessionReads });
  const { ctx, tools } = mount([]);
  await settled();
  const tool = tools.find(({ name }) => name === 'sw_event_read');
  assert.equal(await codeOf(tool, session, session.ask.seq), 'SW_EVENT_CARRIED', 'verbatim text');
  assert.equal(await codeOf(tool, session, session.carrier.seq), 'SW_EVENT_CARRIED', 'the carrier');
  assert.equal(await codeOf(tool, session, session.reading.seq), 'read', 'a summarized source');
  ctx.unprovide('tokenMeter');
  assert.equal(await codeOf(tool, session, session.ask.seq), 'read', 'withdrawn with the monitor');
  ctx.dispose();

  const unmonitored = mount(['tokenMeter']);
  await settled();
  assert.equal(await codeOf(unmonitored.tools.find(({ name }) => name === 'sw_event_read'), session, session.ask.seq), 'read');
  unmonitored.ctx.dispose();
});

// The context the host shares with the pi-ai entry, as far as the host reads it: `get(name)` answers the service the entry provides while `provided.service` holds one.
function piAiContext() {
  const provided = { service: undefined };
  return { provided, sibling: { get: name => (name === PI_AI_SERVICE ? provided.service : undefined) } };
}

test('the pi-ai integration status needs no session and answers what the mounted pi-ai entry\'s service holds at each call: no failure while none is mounted or the entry serves, and the entry\'s cause alone while it serves none', async () => {
  const { provided, sibling } = piAiContext();
  const { ctx, handler } = mountHost({ sibling });
  assert.deepEqual(await call(handler, 'pi-ai/status', {}), { ok: true, value: { failure: null } }, 'no pi-ai entry is mounted');
  provided.service = { failure: null, cacheRetention: () => null };
  assert.deepEqual(await call(handler, 'pi-ai/status', undefined), { ok: true, value: { failure: null } }, 'the entry serves its routes');
  provided.service = { failure: { cause: 'source-invalid', detail: 'secret-canary-detail' } };
  assert.deepEqual(await call(handler, 'pi-ai/status', {}), { ok: true, value: { failure: { cause: 'source-invalid' } } }, 'only the cause is on the wire');
  provided.service = undefined;
  assert.deepEqual(await call(handler, 'pi-ai/status', {}), { ok: true, value: { failure: null } }, 'the entry left');
  // The endpoints that read a watcher still ask for a session.
  assert.deepEqual(await call(handler, 'status', {}), failure('invalid_body', 'Body must contain { sessionId: string }'));
  ctx.dispose();
});

test('DSH status selects the idle window from the same route declaration as the price', async (t) => {
  const route = 'route-cache-window';
  const events = logUnder({ model: CLAUDE_MODEL, route });
  const lastMeasuredAt = events.findLast(event => event.type === 'assistant/message').time;
  const rule = { match: /^claude-opus-5-5$/, ttlMs: { short: 1_000, long: 3_000 } };
  PROMPT_CACHE_IDLE_TTL_TABLE.unshift(rule);
  t.after(() => PROMPT_CACHE_IDLE_TTL_TABLE.shift());
  t.mock.method(Date, 'now', () => lastMeasuredAt + 2_000);

  const cases = [
    ['short', 'expired', DEFAULT_CACHE_TTL],
    ['long', 'not_expired', LONG_CACHE_TTL],
    ['none', 'unknown', DEFAULT_CACHE_TTL],
    [null, 'unknown', DEFAULT_CACHE_TTL],
  ];
  const sessions = cases.map((_, i) => fakeSession({ id: `s-cache-window-${i}` }));
  const { provided, sibling } = piAiContext();
  const { ctx, handler } = mountHost({ sessions, ...declaredLifetime(route, 'long'), sibling });
  try {
    await settled();
    for (const [index, [retention, expected, priceKey]] of cases.entries()) {
      const session = sessions[index];
      provided.service = retention === 'long' ? undefined : { failure: null, cacheRetention: () => retention };
      for (const event of events) ctx.emit('session/event', session, event);
      const { value } = await call(handler, 'status', { sessionId: session.id });
      assert.equal(value.state, 'live');
      assert.equal(value.payload.cRatio, modelPolicyFor(CLAUDE_MODEL, priceKey).cRatio);
      assert.equal(value.payload.cacheTtl, expected, `retention: ${retention}`);
    }
  } finally {
    ctx.dispose();
  }
});

test('DSH refreshes the Epoch cache window with the landed route even when the price is unchanged', async (t) => {
  const route = 'route-cache-refresh';
  const session = fakeSession({ id: 's-cache-refresh' });
  const events = logUnder({ model: PRO_MODEL, route });
  const secondCall = events.findLastIndex(event => event.type === 'assistant/message');
  const rule = { match: /^deepseek-v4-pro$/, ttlMs: { short: 1_000, long: 60_000 } };
  PROMPT_CACHE_IDLE_TTL_TABLE.unshift(rule);
  t.after(() => PROMPT_CACHE_IDLE_TTL_TABLE.shift());
  t.mock.method(Date, 'now', () => events[secondCall].time + 2_000);

  const { provided, sibling } = piAiContext();
  const { ctx, handler } = mountHost({ sessions: [session], ...declaredLifetime(route, 'long'), sibling });
  const params = { sessionId: session.id };
  const feed = batch => { for (const event of batch) ctx.emit('session/event', session, event); };
  const read = async () => (await call(handler, 'status', params)).value.payload;
  try {
    await settled();
    provided.service = { failure: null, cacheRetention: () => 'short' };
    feed(events.slice(0, secondCall));
    const initial = await read();
    assert.equal(initial.cacheTtl, 'expired');

    provided.service = undefined;
    feed(events.slice(secondCall));
    const appended = await read();
    assert.ok(appended.apiCalls > initial.apiCalls);
    assert.equal(appended.cacheTtl, 'expired', 'a later call does not re-resolve Epoch policy');
    assert.equal(appended.cRatio, initial.cRatio);

    const refreshed = await call(handler, 'pricing/delete', params);
    assert.equal(refreshed.ok, true);
    const after = await read();
    assert.equal(after.cacheTtl, 'not_expired', 'the existing pricing refresh takes the landed declaration');
    assert.equal(after.cRatio, initial.cRatio, 'the model prices either declaration at the same ratio');
  } finally {
    ctx.dispose();
  }
});

const OWNER = { principal: { kind: 'owner' } };
const askedAs = (handler, peer, endpoint, payload) => handler(endpoint, payload, new AbortController().signal, peer);

test('a session the host stores settles a shell re-read of pruned lines by the Attribution Record its store holds of the call: the clear\'s settlement and the current one count it as a pure recall and `/target` retrieves its event, and a session the store holds no record of counts none', { skip: NEEDS_KIT }, async () => {
  const { open, closed, ask: askEvent, sealed, mixed, payload: payloadEvent, records } = mixedLog('a.js', { shell: true });
  const [ask, request, payload] = [askEvent.seq, mixed.request.seq, payloadEvent.seq];
  // Each stored session: the log its snapshot holds, the last with no record in the store.
  const stored = { 's-cleared': closed, 's-open': open, 's-open-no-record': open };
  const readSession = async (id) => {
    if (!(id in stored)) throw sessionQueryError(`session "${id}" not found`, SESSION_NOT_FOUND);
    return { session: sessionHeader(id, { cwd: REPO }), inheritedEventCount: 0, events: stored[id] };
  };
  const { ctx, handler } = mountModeHost({ readSession, kit: monitorKit });
  await settled();
  for (const id of ['s-cleared', 's-open']) {
    for (const [toolUseId, record] of Object.entries(records)) getStore().rememberAttribution(id, toolUseId, record);
  }
  const asOwner = (endpoint, body) => askedAs(handler, OWNER, endpoint, body);
  const activity = MIXED_ACTIVITY(askEvent, mixed.request, sealed);
  const retrieved = { ok: true, value: { seq: ask, type: 'user/message', text: 'please work' } };

  const history = await asOwner('inner-monitor/settlement', { sessionId: 's-cleared', handoff: payload });
  assert.equal(history.ok, true, JSON.stringify(history));
  assert.deepEqual(history.value.activity, activity, 'the clear\'s settlement');
  // The step's request (`stepOf`'s default usage: 20 input, 600 cache-read tokens) at the seal's ratio of 2: 600 + 2 × 20.
  assert.equal(history.value.report.recall.requests, 640, 'the report prices that request');
  assert.deepEqual(await asOwner('inner-monitor/settlement/target', { sessionId: 's-cleared', ...history.value.cut, seq: ask }), retrieved, 'the target the detail lists is one `/target` retrieves');

  const current = await asOwner('inner-monitor/settlement/current', { sessionId: 's-open' });
  assert.equal(current.ok, true, JSON.stringify(current));
  assert.deepEqual(current.value.activity, activity, 'the current settlement');
  assert.deepEqual(await asOwner('inner-monitor/settlement/target', { sessionId: 's-open', ...current.value.cut, seq: ask }), retrieved);

  const without = await asOwner('inner-monitor/settlement/current', { sessionId: 's-open-no-record' });
  assert.deepEqual(without.value.activity, { covered: true, judged: 2, pure: 0, targets: [] }, 'no record is no evidence of what the call returned');
  assert.deepEqual(
    await asOwner('inner-monitor/settlement/target', { sessionId: 's-open-no-record', ...without.value.cut, seq: ask }),
    failure('inner_monitor_not_recalled', 'The event is not a recall target of this settlement at this cut.'),
  );
  ctx.dispose();
});

test('a session read through the session query service answers the pruned lines a shell re-read read back from the same settlement, the row standing where the report says its seal landed, by the record its store holds of the call, and none for a session the store holds no record of', { skip: NEEDS_KIT }, async (t) => {
  const { open, closed, ask, sealed, mixed, payload, records } = mixedLog('a.js', { shell: true });
  const { readSession, dispose } = await realReadSession({ 's-cleared': { events: closed, cwd: REPO }, 's-open': { events: open, cwd: REPO }, 's-open-no-record': { events: open, cwd: REPO } });
  t.after(dispose);
  const { ctx, handler } = mountModeHost({ readSession, kit: monitorKit });
  t.after(() => ctx.dispose());
  await settled();
  for (const id of ['s-cleared', 's-open']) {
    for (const [toolUseId, record] of Object.entries(records)) getStore().rememberAttribution(id, toolUseId, record);
  }
  const asOwner = (endpoint, body) => askedAs(handler, OWNER, endpoint, body);
  const activity = MIXED_ACTIVITY(ask, mixed.request, sealed);
  const lines = [{ number: 2, text: 'beta' }, { number: 3, text: 'gamma' }];
  const answer = { ok: true, value: { carrier: sealed.carrier.seq, file: 0, path: PRUNED_FILE, tier: 'S', lines } };
  const rowAt = cut => ({ ...cut, carrier: sealed.carrier.seq, file: 0 });
  // The step the report says the seal of the row's attempt landed on, which the row's origin must be.
  const sealAtOf = ({ activity, report }) => report.rows.find(row => row.id === activity.pruned[0].attempt).sealAt;

  const history = await asOwner('inner-monitor/settlement', { sessionId: 's-cleared', handoff: payload.seq });
  assert.equal(history.ok, true, JSON.stringify(history));
  assert.deepEqual(history.value.activity, activity, 'the clear\'s settlement lists the row');
  assert.equal(history.value.activity.pruned[0].at, sealAtOf(history.value), 'the clear\'s settlement draws the row at the step its seal landed on');
  assert.deepEqual(await asOwner('inner-monitor/settlement/pruned', { sessionId: 's-cleared', ...rowAt(history.value.cut) }), answer, 'the lines of the row the detail lists');

  const current = await asOwner('inner-monitor/settlement/current', { sessionId: 's-open' });
  assert.equal(current.ok, true, JSON.stringify(current));
  assert.deepEqual(current.value.activity, activity, 'the current settlement lists the same row');
  assert.equal(current.value.activity.pruned[0].at, sealAtOf(current.value), 'the current settlement draws it at the step its seal landed on');
  assert.deepEqual(await asOwner('inner-monitor/settlement/pruned', { sessionId: 's-open', ...rowAt(current.value.cut) }), answer);
  assert.deepEqual(await askedAs(handler, { principal: { kind: 'guest' } }, 'inner-monitor/settlement/pruned', { sessionId: 's-open', ...rowAt(current.value.cut) }), failure('forbidden', 'Only the owner of this host can read the pruned lines a recall read back.'));

  const without = await asOwner('inner-monitor/settlement/current', { sessionId: 's-open-no-record' });
  assert.equal(without.value.activity.pruned, undefined, 'no record is no row');
  assert.deepEqual(
    await asOwner('inner-monitor/settlement/pruned', { sessionId: 's-open-no-record', ...rowAt(without.value.cut) }),
    failure('inner_monitor_not_recalled', 'The pruned file is not one a recall read back in this settlement at this cut.'),
  );
});

test('the host installs the carrier cache bundle only from the install source its composition was given and only for the owner who confirms: the status offers the package the source names, the request that is not the owner\'s or does not carry the literal confirmation installs and selects nothing, and the request cannot name what to install', async () => {
  const listed = [];
  const touched = [];
  const pluginManager = {
    async listBundles() { return listed.map(each => ({ ...each })); },
    async installBundle(spec, options) {
      touched.push(['install', spec, options]);
      listed.push({ name: OFFICIAL_CARRIER_BUNDLE, availability: 'profile', enabled: false, installed: true, version: '9.9.9', source: spec, rows: [], overrides: [] });
      return { application: 'applied', changed: true, bundle: OFFICIAL_CARRIER_BUNDLE, version: '9.9.9' };
    },
    async setBundleEnabled(name, enabled) { touched.push(['select', name, enabled]); listed[0].enabled = enabled; return { application: 'restart-required', changed: true }; },
  };
  const { ctx, handler } = mountHost({ pluginManager, ...stockLayout(), carrierInstallTarget: () => ({ spec: 'file:/fixed/official.tgz', version: '9.9.9' }) });
  for (const peer of [{ principal: { kind: 'guest' } }, undefined]) {
    assert.deepEqual(await askedAs(handler, peer, 'carrier-cache/set', { enabled: true, confirmInstall: true }), failure('forbidden', 'Only the owner of this host can manage the carrier cache.'));
  }
  assert.deepEqual(await askedAs(handler, OWNER, 'carrier-cache/status', {}), { ok: true, value: { state: 'not-installed', install: { name: OFFICIAL_CARRIER_BUNDLE, version: '9.9.9' } } });
  for (const payload of [{ enabled: true }, { enabled: true, confirmInstall: false }, { enabled: true, confirmInstall: 'true' }, { enabled: true, confirmInstall: 1 }]) {
    assert.deepEqual(await askedAs(handler, OWNER, 'carrier-cache/set', payload), { ok: true, value: { outcome: 'install-confirmation-required' } }, JSON.stringify(payload));
  }
  assert.deepEqual(touched, [], 'nothing was installed or selected');
  const reply = await askedAs(handler, OWNER, 'carrier-cache/set', { enabled: true, confirmInstall: true, spec: '/other/package.tgz', name: '@other/bundle', registry: 'http://example.invalid', approvedBuilds: ['x'] });
  assert.deepEqual(reply, { ok: true, value: { outcome: 'withdrawn', reason: 'restart-required', installed: true } });
  assert.deepEqual(touched, [['install', 'file:/fixed/official.tgz', { enabled: false, saveExact: true }], ['select', OFFICIAL_CARRIER_BUNDLE, true], ['select', OFFICIAL_CARRIER_BUNDLE, false]]);
  ctx.dispose();

  // A composition that gives no install source offers nothing to install.
  const bare = mountHost({ pluginManager: { listBundles: async () => [], installBundle: async () => { throw new Error('no install source'); } } });
  assert.deepEqual(await askedAs(bare.handler, OWNER, 'carrier-cache/status', {}), { ok: true, value: { state: 'unavailable' } });
  assert.deepEqual(await askedAs(bare.handler, OWNER, 'carrier-cache/set', { enabled: true, confirmInstall: true }), { ok: true, value: { outcome: 'unavailable' } });
  bare.ctx.dispose();
});

test('the host selects a bundle on its own only where the manager reports the official package at the install target\'s exact version and spec: the owner\'s local bundle, another version and another source are refused with nothing selected, while a selection the owner holds is observed and deselected as before', async () => {
  const target = { spec: `${OFFICIAL_CARRIER_BUNDLE}@9.9.9`, version: '9.9.9' };
  const official = { name: OFFICIAL_CARRIER_BUNDLE, availability: 'profile', enabled: false, installed: true, version: '9.9.9', source: target.spec, rows: [], overrides: [] };
  const mountOver = (listed) => {
    const touched = [];
    const pluginManager = {
      async listBundles() { return [listed]; },
      async setBundleEnabled(name, enabled) { touched.push([name, enabled]); listed.enabled = enabled; return { application: 'restart-required', changed: true }; },
    };
    return { touched, ...mountHost({ pluginManager, ...stockLayout(), carrierInstallTarget: () => target }) };
  };
  const refused = { ok: true, value: { outcome: 'unavailable' } };

  for (const [why, listed] of [
    ['the owner\'s local bundle', { ...official, name: LOCAL_CARRIER_BUNDLE, source: 'link:/owner/bundle' }],
    ['an official bundle at another version', { ...official, version: '9.9.8', source: `${OFFICIAL_CARRIER_BUNDLE}@9.9.8` }],
    ['the same version from a linked artifact', { ...official, source: 'link:/owner/bundle' }],
    ['the same version with no source reported', { ...official, source: undefined }],
  ]) {
    const { ctx, handler, touched } = mountOver({ ...listed });
    assert.deepEqual(await askedAs(handler, OWNER, 'carrier-cache/set', { enabled: true }), refused, why);
    assert.deepEqual(touched, [], `${why}: nothing was selected`);
    ctx.dispose();
  }

  // A host with no install target has no bundle to take as its own.
  {
    const touched = [];
    const { ctx, handler } = mountHost({ pluginManager: { listBundles: async () => [{ ...official }], setBundleEnabled: async (...args) => { touched.push(args); return { application: 'applied', changed: true }; } }, ...stockLayout() });
    assert.deepEqual(await askedAs(handler, OWNER, 'carrier-cache/set', { enabled: true }), refused);
    assert.deepEqual(touched, []);
    ctx.dispose();
  }

  // The owner's own selection, a local bundle included, is read as it is and deselected: the identity is asked only of a new selection.
  {
    const { ctx, handler, touched } = mountOver({ ...official, name: LOCAL_CARRIER_BUNDLE, source: 'link:/owner/bundle', enabled: true });
    assert.deepEqual(await askedAs(handler, OWNER, 'carrier-cache/set', { enabled: true }), { ok: true, value: { outcome: 'failed' } }, 'observed: no replacement confirms it');
    assert.deepEqual(touched, [], 'and nothing was written');
    assert.deepEqual(await askedAs(handler, OWNER, 'carrier-cache/set', { enabled: false }), { ok: true, value: { outcome: 'restart-required' } });
    assert.deepEqual(touched, [[LOCAL_CARRIER_BUNDLE, false]]);
    ctx.dispose();
  }
});
