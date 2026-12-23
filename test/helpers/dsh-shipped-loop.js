// test/helpers/dsh-shipped-loop.js — the real DSH loop a shipped-entry scenario child runs the built host entry in, over the fixture its parent made (`test/helpers/dsh-shipped-entry.js`): the checkout's packages imported by file path, the entry loaded through the temporary profile's runtime resolution.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { closeStoreGlobal, defaultDbPath, initStore } from '../../lib/store.js';
import { savePricingOverride } from '../../lib/pricing-store.js';
import { BUCKET_SCORE_PURPOSE } from '../../lib/inner-seal/call-record.js';

/** The request purpose of the wallet reminder's semantic gate, as a literal the scenarios hold independently of the host. */
export const GATE_PURPOSE_LITERAL = 'handoff-gate';

export const CHECKOUT = process.env.SW_DSH_CHECKOUT;
export const PROFILE_DIR = process.env.SW_FIXTURE_PROFILE;
export const IMPORTER = process.env.SW_FIXTURE_IMPORTER;
export const DSH_HOME = process.env.DSH_HOME;

/**
 * Saves a pricing override that gives each of `models` the cache-write ratio `ratio`, in the store under the fixture's `HOME` that the mounted entry opened: a scenario whose fixtures are sized to a quote taken at that ratio takes it from here, not from the fallback ratio of a model no table row matches.
 */
export function pinCRatio(models, ratio) {
  initStore(defaultDbPath());
  try {
    for (const model of models) savePricingOverride(model, { readPrice: 1, writePrice: ratio });
  } finally {
    closeStoreGlobal();
  }
}

/** The plugin record the seal appends for each auxiliary call it consumed. */
export const INNER_CALL_RECORD_TYPE = 'plugin:session-watcher/inner-call';
/** The plugin record the monitor appends as an attempt's auxiliary request is dispatched. */
export const INNER_ATTEMPT_RECORD_TYPE = 'plugin:session-watcher/inner-attempt';
/** The plugin record the monitor appends when an attempt fails or is cancelled. */
export const INNER_END_RECORD_TYPE = 'plugin:session-watcher/inner-end';
import { INNER_QUOTE } from '../../lib/inner-seal/quote.js';

/** The counted steps at which a scenario's range is first quoted: the quote's own minimum. Whether the quote then permits the seal is the scenario's replies' business (`REPLY_PADDING`), and each seal's quote the evidence of it. */
export const SEAL_STEPS = INNER_QUOTE.minSteps;
/** The plain turns of one text step each that a scenario takes before the step that seals: the last turn's final answer stays out of the seal range, so the next step's range holds `SEAL_STEPS` counted steps one turn later than the steps' count alone says. */
export const SEAL_TURNS = SEAL_STEPS + 1;
/** The text a scenario hands `loopAdapter` as `padding`: each non-empty main reply then carries it, in a text block of its own, so a range of replies has savings the quote's C estimate and fixed fee leave positive. It stays out of the user's asks, whose directives the scenarios parse, and out of the initial prefix, which no range holds. */
export const REPLY_PADDING = ` ${'z'.repeat(24_000)}`;
/** The plain turns a scenario waits for a seal: its counted steps and headroom for the turns before the range opens. */
export const SEAL_WAIT_TURNS = SEAL_STEPS + 6;
/** The carrier's source kind. */
export const CARRIER_KIND = 'session-watcher-inner-seal';

/** The slot count a C request's tail names: the reply's `notes` are the object keyed "1" to this count. */
export const SLOT_COUNT = /slot numbers "1" to "(\d+)"/;
/** The reply to a C request over `count` slots: no scores and `notes` the object keyed "1" to `count`, each value `label` and its slot number. */
export const slotNotes = (count, label = 'summary') => JSON.stringify({ scores: {}, notes: Object.fromEntries(Array.from({ length: count }, (_, index) => [String(index + 1), `${label} ${index + 1}`])) });

export const fromCheckout = path => import(pathToFileURL(join(CHECKOUT, path)).href);

/** The Loader path of the original adapter's row in the standard layout, which the fixtures that read the row back resolve it by; the entry itself finds the row by its package. */
export const ORIGINAL_ROW = 'include:llm-pi-ai';

/** The package of the Harness's own pi-ai adapter, which the Loader's `name` of every row of it holds whatever the row's id. */
export const NATIVE_PACKAGE = '@deepseek-ai/dsh-llm-pi-ai';

/**
 * The part of the Loader service the opt-in pi-ai entry reads, for the scenarios that mount it on a bare context, as the official Loader gives it: `entries()` yields every entry, each `{ id, options, disabled, fiber, parent }` with `parent` the entry group of its tree, `locate()` answers the id of the entry that owns the calling fiber, and `resolve(path)` answers the entry held under that path and throws as the real Loader does for a path it holds none under.
 * `rows` maps a path to `{ config, disabled, name, group }`: a row of the original adapter's package unless `name` says another, `disabled` true unless given, a group when `group` says so, `options.config` the row's composed `config` when given. The row and the entry that reads them, the replacement under `include:llm-pi-ai-carrier-cache`, share one group. The real Loader's composition is the business of the scenarios that mount it (`dsh-pi-ai-fixture.js` `mountComposition`).
 */
export function loaderOf(rows = {}) {
  const parent = {};
  const entryOf = (path, name, { config, disabled = false, group = false } = {}) => ({
    id: path, parent, disabled, fiber: undefined,
    options: { id: path.split(':').at(-1), name, ...disabled ? { disabled: true } : {}, ...group ? { group: true } : {}, ...config === undefined ? {} : { config } },
  });
  const own = entryOf('include:llm-pi-ai-carrier-cache', '@nomadop/session-watcher-dsh/pi-ai');
  const held = [...Object.entries(rows).map(([path, { name = NATIVE_PACKAGE, disabled = true, config, group }]) => entryOf(path, name, { config, disabled, group })), own];
  return {
    * entries() { yield* held; },
    locate: () => own.id,
    resolve(path) {
      const entry = held.find(each => each.id === path);
      if (entry === undefined) throw new Error(`cannot resolve entry ${path}`);
      return entry;
    },
  };
}

/** The Loader service of a source row that is switched off and holds the profile dictionary `providers`. */
export const loaderWith = providers => loaderOf({ [ORIGINAL_ROW]: { config: { providers } } });
export const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// The `credentials` service the token login keeps its signing secret and device-credential journal in, a record per key; it resolves each reference `placeholders` names to its placeholder value.
export class RecordCredentials {
  records = new Map();
  constructor(placeholders = {}) { this.placeholders = placeholders; }
  async readRecord(key) { return this.records.get(key); }
  async modifyRecord(key, mutate) {
    const next = await mutate(this.records.get(key));
    if (next !== undefined) this.records.set(key, next);
    return this.records.get(key);
  }
  async deleteRecord(key) { this.records.delete(key); }
  async listRecords() { return [...this.records].map(([key, record]) => ({ key, kind: record.kind })); }
  async resolve(ref) { return Object.hasOwn(this.placeholders, ref) ? { value: this.placeholders[ref] } : undefined; }
}

/** Mounts the checkout's token login, the provider that admits a browser by the signed login URL, on a context that holds `credentials`, the WebServer and Connection. */
export async function mountTokenLogin(ctx) {
  await ctx.plugin(await fromCheckout('packages/host/authentication-token/lib/index.js'));
}

// The authenticated channel of the real Connection on `ctx`, logged in through the token provider's own signed login URL over the real WebServer: its authority, the session cookie and `call(endpoint, payload)`, which answers the endpoint's result.
export async function channelOn(ctx) {
  const authority = `127.0.0.1:${ctx.webServer.port}`;
  const entries = [];
  ctx.emit(ctx.webServer, 'webserver/entry-url', `http://${authority}`, entries);
  const login = entries.find(entry => entry.open === true)?.url;
  assert.ok(login, 'the token login offered no entry url');
  const exchanged = await fetch(login, { redirect: 'manual' });
  assert.equal(exchanged.status, 303, 'the token exchange did not redirect');
  const cookie = exchanged.headers.getSetCookie()[0]?.split(';', 1)[0];
  assert.ok(cookie, 'the token exchange set no cookie');
  let rpcSeq = 0;
  const call = async (endpoint, payload) => {
    const rpcId = `shipped-${++rpcSeq}`;
    const response = await fetch(`http://${authority}/session-watcher/${endpoint}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ type: 'client-request', rpcId, method: endpoint, payload }),
    });
    const body = await response.text();
    assert.equal(response.status, 200, `POST ${endpoint} answered ${response.status}: ${body}`);
    return JSON.parse(body).result;
  };

  return { authority, cookie, call };
}

/**
 * A live session of `id` in the store of `ctx`, created in the fixture's directory and announced through the store's own lifecycle, over the `sessionData` provider `ctx` holds.
 * `meta` adds to the header (`origin`, `parentSession`, `isSeeded`); `options` are the fixture's `seed` and `inheritedEventCount`.
 */
export async function liveSession(ctx, id, meta = {}, options = {}) {
  const testkit = await fromCheckout('packages/test-support/agent-loop-testkit/lib/index.js');
  return testkit.createLiveSession(ctx, { id, meta: { cwd: process.env.TMPDIR, ...meta }, ...options });
}

/**
 * The events route of the real Connection at `authority`, read as the session ids it writes: `quiet(ms)` waits `ms` and answers those written since its last call, `close()` ends the stream.
 * Only the data frames count; the comment frame that opens the stream is read and dropped.
 */
export async function eventsOn({ authority, cookie }) {
  const stream = await fetch(`http://${authority}/api/session-watcher.events`, { headers: { cookie } });
  assert.equal(stream.status, 200);
  const reader = stream.body.getReader();
  const decoder = new TextDecoder();
  let buffered = '';
  const frames = [];
  const pump = (async () => {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return;
      buffered += decoder.decode(value, { stream: true });
      for (let end = buffered.indexOf('\n\n'); end !== -1; end = buffered.indexOf('\n\n')) {
        const frame = buffered.slice(0, end);
        buffered = buffered.slice(end + 2);
        if (frame.startsWith('data: ')) frames.push(JSON.parse(frame.slice('data: '.length)).sessionId);
      }
    }
  })();
  pump.catch(() => {});
  return {
    quiet: async (ms = 250) => {
      await sleep(ms);
      return frames.splice(0);
    },
    close: () => reader.cancel().catch(() => {}),
  };
}

// One text block at `index`.
function* textBlock(index, text) {
  yield { type: 'block-start', index, blockType: 'text' };
  yield { type: 'text-delta', index, text };
  yield { type: 'block-end', index, block: { type: 'text', text } };
}

// One text block, a second one of `padding` after a text that is not empty, the usage and a stop.
function* textChunks(text, usage, padding) {
  yield* textBlock(0, text);
  if (padding !== undefined && text !== '') yield* textBlock(1, padding);
  yield { type: 'usage', usage };
  yield { type: 'finish', reason: { kind: 'stop' } };
}

/**
 * An adapter registered on the real llm service. A request's `purpose` tells it apart: the seal's auxiliary call (`inner-compaction`) answers `summary(count, options)` chunks, `count` the slot count its tail names; a stock compaction summary (`compaction`) answers `stockSummary`; the bucket score's call (`BUCKET_SCORE_PURPOSE`) answers what `score(options)` returns, a text or `{ chunks }` (`null` as text without one), awaited so that a case may hold its answer back or reject it; the semantic gate's call (`GATE_PURPOSE_LITERAL`) is the kind `gate`, answered as `gate(options)` answers in the same way (`CONTINUE` by default) and counted apart from the main requests; every other request is a main request of its session, n counting them, and answers `reply(n, options)`: a text, `{ toolCalls }` (each `{ id, name, arguments }`, finishing with tool calls) or `{ chunks }`.
 * A model resolves under `modelNames[model] ?? model` as its name, and a resolve called with no signal, a name lookup as the host makes it, stays pending until the promise `nameLookupGate` when given; `lookups` records each resolve in order with whether it carried a signal. A model resolves with `contextWindows[model] ?? contextWindow` as its window when one is given, with `reasoningEfforts` as the efforts it accepts (without it a request naming an effort is refused), and with `toolUpdate` as the route's tool update mode: without it the llm service strips the tool-registry messages from what the adapter receives. Every request is recorded with its kind, session, purpose, route, messages and the tools it declares.
 * With `padding`, a text or a function of `reply`'s arguments answering a text or undefined, a main reply that is a non-empty text carries what it names as a second text block, and one that is `{ toolCalls }` as a text block ahead of its calls, which keep their ids, names and arguments; `{ chunks }` replies, the auxiliary call's summary and the stock summary are answered as they are, so an empty step stays empty.
 */
export function loopAdapter(LlmAdapter, {
  summary, score = () => 'null', gate = () => 'DO NOT HANDOFF', reply = n => `reply ${n}`, usage = { inputTokens: 1000, outputTokens: 4, cacheReadTokens: 0, cacheWriteTokens: 0 },
  contextWindow, contextWindows = {}, stockSummary = 'The stock summary of the earlier conversation.', toolUpdate, padding, reasoningEfforts,
  modelNames = {}, nameLookupGate,
}) {
  class LoopAdapter extends LlmAdapter {
    requests = [];
    lookups = [];

    resolveModel(provider, model, signal) {
      const window = contextWindows[model] ?? contextWindow;
      this.lookups.push({ model, signalled: signal !== undefined });
      const info = { provider, id: model, name: modelNames[model] ?? model, ...(window === undefined ? {} : { context: { contextWindow: window } }), ...(toolUpdate === undefined ? {} : { toolUpdate }),
        ...(reasoningEfforts === undefined ? {} : { reasoning: { efforts: reasoningEfforts.map(id => ({ id, name: id })) } }) };
      // The loop's own preparation hands the adapter its signal and a plain name lookup does not: `nameLookupGate` holds the lookups alone.
      return signal === undefined && nameLookupGate !== undefined ? nameLookupGate.then(() => info) : Promise.resolve(info);
    }

    async* stream(options) {
      const kind = options.purpose === 'inner-compaction' ? 'summary' : options.purpose === 'compaction' ? 'stock' : options.purpose === BUCKET_SCORE_PURPOSE ? 'score' : options.purpose === GATE_PURPOSE_LITERAL ? 'gate' : 'main';
      this.requests.push({
        kind, summary: kind === 'summary', sessionId: options.sessionId, purpose: options.purpose,
        provider: options.provider, model: options.model, messages: options.messages, tools: options.tools,
      });
      if (kind === 'score' || kind === 'gate') {
        const answer = await (kind === 'score' ? score : gate)(options);
        yield* typeof answer === 'string' ? textChunks(answer, usage) : answer.chunks;
        return;
      }
      if (kind === 'summary') {
        const tail = options.messages.at(-1)?.content?.[0]?.text ?? '';
        yield* summary(Number(SLOT_COUNT.exec(tail)?.[1]), options);
        return;
      }
      if (kind === 'stock') {
        yield* textChunks(stockSummary, usage);
        return;
      }
      const n = this.requests.filter(request => request.kind === 'main' && request.sessionId === options.sessionId).length;
      const answer = reply(n, options);
      const pad = typeof padding === 'function' ? padding(n, options) : padding;
      if (typeof answer === 'string') {
        yield* textChunks(answer, usage, pad);
      } else if (answer.toolCalls !== undefined) {
        const lead = pad === undefined ? 0 : 1;
        if (lead === 1) yield* textBlock(0, pad);
        for (const [position, { id, name, arguments: args }] of answer.toolCalls.entries()) {
          const index = position + lead;
          yield { type: 'block-start', index, blockType: 'tool-call' };
          yield { type: 'tool-call-delta', index, id, name, argumentsDelta: args };
          yield { type: 'block-end', index, block: { type: 'tool-call', id, name, arguments: args } };
        }
        yield { type: 'usage', usage };
        yield { type: 'finish', reason: { kind: 'tool-calls' } };
      } else {
        yield* answer.chunks;
      }
    }
  }
  return new LoopAdapter();
}

/**
 * The part of the `ptcRuntime` service the PTC tool registry reads to present its prompt sections and its `run_code` tool: the source language, the program format, whether an environment is retained and the provider's usage guidance. It runs no program, so a scenario over it never calls `run_code`.
 */
const ptcRuntimeDouble = () => ({ language: 'typescript', programFormat: 'function-body', retainsState: false, executionInstructions: '' });

/**
 * The services the shipped host entry injects, each the checkout's real one, on `ctx`: the local fs (cwd the fixture's `TMPDIR`), the agent loop's prerequisites with the working directory, the token meter, the local attachment store under the fixture's `DSH_HOME`, the session-query engine, and the WebServer, Connection and token login on a loopback port; the `skills` registry is a double that registers nothing.
 * The llm service comes with the loop's prerequisites, so a context that mounts this holds no other `llm`.
 */
export async function mountHostServices(ctx) {
  const [{ WebServer }, connectionPlugin, testkit, fsLocal, tokenMeter, attachmentLocal, sessionQuery] = await Promise.all([
    'packages/host/webserver/lib/index.js',
    'packages/client/connection/lib/index.js',
    'packages/test-support/agent-loop-testkit/lib/index.js',
    'packages/fs/fs-local/lib/index.js',
    'packages/llm/token-meter/lib/index.js',
    'packages/attachment/attachment-local/lib/index.js',
    'packages/session-query/session-query/lib/index.js',
  ].map(fromCheckout));
  // A fixture that mounts the services over a context of its own (`mountComposition`) has already given it the credentials double that resolves its placeholders; it is kept.
  if (ctx.get('credentials') === undefined) ctx.provide('credentials', new RecordCredentials());
  await ctx.plugin(fsLocal.default, { cwd: process.env.TMPDIR });
  await testkit.mountAgentLoopTestDependencies(ctx, { workingDirectory: true });
  await ctx.plugin(tokenMeter.default);
  await ctx.plugin(attachmentLocal.default);
  await ctx.plugin(sessionQuery.default);
  await ctx.plugin(WebServer, { host: '127.0.0.1', port: 0 });
  await ctx.plugin(connectionPlugin);
  await mountTokenLogin(ctx);
  ctx.provide('skills', { register() { return () => {}; } });
}

/**
 * The shipped entry over the real loop: the profile's runtime resolution loads the built entry, mounted beside the real session store, projection registry, agent registry, agent loop, local fs (cwd the fixture's `TMPDIR`) and working directory, tool runtime, token meter, local attachment store under the fixture's `DSH_HOME`, session-query engine, Connection and WebServer, and an adapter of `loopAdapter` on the `mock` route.
 * With `subagents`, the real subagent runtime and its in-process `spawn` and `fork` providers mount before the entry.
 * With `commands`, the real command runtime mounts before the entry, which registers `/sw-continue` and `/sw-load` on it.
 * With `tools`, the real `tool-fs` (read, edit, write; `read_image` beside the attachment store) and the fs observation policy mount before the entry. With `skills`, the real skill registry, which the entry registers its bundled skills on, and the `skill` tool do; without it `skills` is a double that registers nothing. With `persistence` or `stock`, the JSONL persistence under the fixture's `DSH_HOME` does; `persistence: 'sqlite'` mounts the SQLite persistence there instead, with the SQLite session-query engine (its derived index under `DSH_HOME`) as the session-query service. With `stock`, the stock consumers of `agent/pre-step` mount before the entry too: `compaction-basic` under `stock.compaction` and the session checkpoint policy.
 * With `toolMode` `'native'` or `'ptc'` the loop's tool registry is that one's, as the testkit mounts it; `'ptc'` stands on a `ptcRuntime` that runs no program (`ptcRuntimeDouble`). With `workingDirectory` false the real working directory service is not mounted, as a composition that drops it is: the real native file tools, which inject it, stay off with it, and the entry's own tools and the loop stay. With `todo`, the real `tool-todo` mounts before the entry: its `todos` unit stands on the projection registry the entry's inner child reads and its `todo_write` tool on the tool runtime.
 * With `contexts`, the real `agent-instructions` and `time-context` mount before the entry: the first request of a session then carries the workspace instructions and the time reading admitted ahead of it, beside the skill catalog `skills` publishes.
 * With `piAi`, the checkout's `llm-pi-ai` adapter under `piAi.config`, or with `piAi.replacement` the built opt-in pi-ai entry of this package over the Loader service `piAi.loader` (`loaderOf`), mounts before the entry, and the credentials double resolves `piAi.placeholders`.
 * `settings` is the entry's configuration as the Loader would hand it, the fields the user saved (none by default, so the Config's own defaults stand). With `refuseProjection`, the projection registry rejects the registration of the projection under that key, as a registration that cannot be made does.
 * With `events`, the events route is opened on the context once the entry is mounted and its reader answered as `events` (`eventsOn`).
 * Answers the context, the channel's `call`, the adapter, the harness that creates agents, the llm package, `save`, which writes new settings into the running entry through the Loader row it is mounted as (none with `piAi.replacement`), and, with `events`, the events reader.
 */
export async function mountShippedLoop({ stock, tools = false, skills = false, contexts = false, persistence = false, commands = false, subagents = false, todo = false, workingDirectory = true, toolMode, piAi, events = false, settings = {}, refuseProjection, ...script }) {
  const [
    { Context }, connectionPlugin, { WebServer }, appBoot, testkit, fsLocal, tokenMeter, llm, attachmentLocal, sessionQuery, loaderModule,
  ] = await Promise.all([
    'vendor/cordis/lib/index.js',
    'packages/client/connection/lib/index.js',
    'packages/host/webserver/lib/index.js',
    'packages/boot/app-boot/lib/index.js',
    'packages/test-support/agent-loop-testkit/lib/index.js',
    'packages/fs/fs-local/lib/index.js',
    'packages/llm/token-meter/lib/index.js',
    'packages/llm/llm/lib/index.js',
    'packages/attachment/attachment-local/lib/index.js',
    'packages/session-query/session-query/lib/index.js',
    'vendor/loader/lib/index.js',
  ].map(fromCheckout));
  const { loadProfileDirectory, createRuntimeResolution, PluginPackages } = appBoot;
  const installAnchor = join(CHECKOUT, 'apps/cli/package.json');
  const profile = loadProfileDirectory('sw-shipped-fixture', PROFILE_DIR, installAnchor, { userLayer: false });
  const resolution = await createRuntimeResolution({ installAnchor, profile, home: DSH_HOME });
  const ctx = new Context();
  await ctx.plugin(PluginPackages, { resolution });
  // The opt-in pi-ai entry reads a `loader` service of its own (`piAi.loader`), which the real Loader would collide with: that scenario mounts the entry on the context directly and has no `save`.
  const viaLoader = piAi?.replacement !== true;
  if (viaLoader) await ctx.plugin(loaderModule.default);
  const { loadEntry } = await import(pathToFileURL(IMPORTER).href);
  const entry = await loadEntry();

  ctx.provide('credentials', new RecordCredentials(piAi?.placeholders));
  if (toolMode === 'ptc') ctx.provide('ptcRuntime', ptcRuntimeDouble());
  await ctx.plugin(fsLocal.default, { cwd: process.env.TMPDIR });
  await testkit.mountAgentLoopTestDependencies(ctx, { workingDirectory, ...toolMode === undefined ? {} : { tools: { mode: toolMode } } });
  await ctx.plugin(tokenMeter.default);
  await ctx.plugin(attachmentLocal.default);
  if (persistence === 'sqlite') await ctx.plugin((await fromCheckout('packages/session-query/session-query-sqlite/lib/index.js')).default, { path: join(DSH_HOME, 'session-query.sqlite') });
  else await ctx.plugin(sessionQuery.default);
  await ctx.plugin(WebServer, { host: '127.0.0.1', port: 0 });
  await ctx.plugin(connectionPlugin);
  await mountTokenLogin(ctx);
  if (refuseProjection !== undefined) {
    const { sessionProjections } = ctx;
    const register = sessionProjections.register.bind(sessionProjections);
    sessionProjections.register = definition => (definition.key === refuseProjection ? Promise.reject(new Error('projection registration refused')) : register(definition));
  }
  if (skills) {
    const [skillRegistry, toolSkill] = await Promise.all([
      'packages/skill/skill/lib/index.js',
      'packages/skill/tool-skill/lib/index.js',
    ].map(fromCheckout));
    await ctx.plugin(skillRegistry.default);
    await ctx.plugin(toolSkill);
  } else {
    ctx.provide('skills', { register() { return () => {}; } });
  }
  if (contexts) {
    const [instructions, timeContext] = await Promise.all([
      'packages/context/agent-instructions/lib/index.js',
      'packages/context/time-context/lib/index.js',
    ].map(fromCheckout));
    await ctx.plugin(instructions, { maxBytes: 20_000 });
    await ctx.plugin(timeContext, { timeZone: 'UTC' });
  }
  const adapter = loopAdapter(llm.LlmAdapter, script);
  ctx.llm.registerAdapter(['mock'], adapter);
  if (piAi !== undefined) {
    // `piAi.replacement` mounts the built opt-in pi-ai entry of this package, which the profile's runtime resolution loads, in place of the checkout's adapter.
    // The entry reads its configuration from the Loader's original row, `piAi.loader` here, and takes none of its own.
    const adapterModule = piAi.replacement ? await (await import(pathToFileURL(IMPORTER).href)).loadPiAiEntry() : await fromCheckout('packages/llm/llm-pi-ai/lib/index.js');
    if (piAi.replacement) ctx.provide('loader', piAi.loader);
    await ctx.plugin(adapterModule, piAi.replacement ? undefined : piAi.config);
  }
  if (tools) {
    const [toolFs, observation] = await Promise.all([
      'packages/fs/tool-fs/lib/index.js',
      'packages/fs/fs-observation-policy/lib/index.js',
    ].map(fromCheckout));
    await ctx.plugin(observation);
    await ctx.plugin(toolFs);
  }
  if (todo) await ctx.plugin(await fromCheckout('packages/todo/tool-todo/lib/index.js'), { allowParallelInProgress: true });
  if (persistence || stock !== undefined) {
    const backend = await fromCheckout(persistence === 'sqlite' ? 'packages/session/session-persistence-sqlite/lib/index.js' : 'packages/session/session-persistence-jsonl/lib/index.js');
    await ctx.plugin(backend, { root: join(DSH_HOME, 'sessions') });
  }
  if (subagents) {
    const [runtime, spawn, fork] = await Promise.all([
      'packages/subagent/subagent/lib/index.js',
      'packages/subagent/subagent-spawn-in-process/lib/index.js',
      'packages/subagent/subagent-fork-in-process/lib/index.js',
    ].map(fromCheckout));
    await ctx.plugin(runtime.default);
    await ctx.plugin(spawn, { providerName: 'spawn' });
    await ctx.plugin(fork, { providerName: 'fork' });
  }
  if (commands) {
    const runtime = await fromCheckout('packages/interaction/commands/lib/index.js');
    await ctx.plugin(runtime.default);
  }
  if (stock !== undefined) {
    const [compactionBasic, checkpointPolicy] = await Promise.all([
      'packages/compaction/compaction-basic/lib/index.js',
      'packages/session/session-checkpoint-policy/lib/index.js',
    ].map(fromCheckout));
    await ctx.plugin(compactionBasic.default, stock.compaction);
    await ctx.plugin(checkpointPolicy);
  }
  let save;
  if (viaLoader) {
    // The entry is a row of the real Loader, as the profile mounts it: a settings save reaches it through `entry.update` as the Settings service's write does, which commits volatile values into the references the running entry holds and mounts it again for nothing else.
    let mounts = 0;
    ctx.loader.builtins.sw = { name: entry.name, inject: entry.inject, Config: entry.Config, apply(owner, config) { mounts += 1; return entry.apply(owner, config); } };
    const id = await ctx.loader.create({ name: 'cordis:sw', config: settings });
    const row = ctx.loader.resolve(id);
    await row.fiber.await();
    const configuration = row.fiber.effectiveConfig;
    let saved = settings;
    // `save(patch)` merges `patch` into the saved raw configuration and writes it. A save that remounts the entry, or hands the running entry other references, fails the scenario that made it: it is not the saved-settings seam.
    save = async (patch) => {
      saved = { ...saved, ...patch };
      await row.update({ config: saved });
      await row.fiber.await();
      assert.equal(mounts, 1, 'a settings save remounted the entry');
      assert.equal(row.fiber.effectiveConfig, configuration, 'a settings save replaced the entry\'s configuration references');
    };
  } else {
    await ctx.plugin({ name: entry.name, inject: entry.inject, Config: entry.Config, apply: entry.apply }, settings);
  }
  const harness = await testkit.mountAgentLoopTestHarness(ctx);
  await sleep(50);
  const channel = await channelOn(ctx);
  return { ctx, call: channel.call, adapter, harness, llm, save, ...(events ? { events: await eventsOn(channel) } : {}) };
}

// The log of a session the store holds, as the session query service reads it, and for an id it neither holds nor lists the failure the service rejects with.
export async function readHeld(ctx, sessionId) {
  const session = ctx.sessions.get(sessionId);
  if (session === undefined) {
    const { SessionQueryError } = await fromCheckout('packages/session-query/session-query/lib/index.js');
    throw new SessionQueryError(`session "${sessionId}" not found`, 'SESSION_QUERY_SESSION_NOT_FOUND');
  }
  return { session: {}, inheritedEventCount: 0, events: session.snapshotEvents() };
}

/**
 * The real context and its real session store over the testkit's in-memory session data, Connection, token login and WebServer, the shipped entry mounted on them over the services in `provided`.
 * `readSession(sessionId)` is the persisted read the host's watcher table bootstraps from; the default reads the live session's own log. `listSessions` is the persisted listing the on-demand bootstrap reads, empty by default.
 * Answers the context, the entry's fiber, an authenticated `call(endpoint, payload)` over the real channel, the real events route's reader and the helpers a scenario drives.
 */
// `settings` is the entry's configuration as the Loader would hand it; these scenarios hold the mode child's wiring, in which a plain subagent is given its parent's mode, so the user's inheritance choice is on.
export async function mountShipped({ provided, readSession, listSessions = async () => [], withRealRegistry = false, settings = { subagentsInheritCompaction: true } }) {
  const [
    { Context }, { SessionStore }, testkit, connectionPlugin, { WebServer }, appBoot,
  ] = await Promise.all([
    'vendor/cordis/lib/index.js',
    'packages/core/session-store/lib/index.js',
    'packages/test-support/agent-loop-testkit/lib/index.js',
    'packages/client/connection/lib/index.js',
    'packages/host/webserver/lib/index.js',
    'packages/boot/app-boot/lib/index.js',
  ].map(fromCheckout));
  const { loadProfileDirectory, createRuntimeResolution, PluginPackages } = appBoot;

  const installAnchor = join(CHECKOUT, 'apps/cli/package.json');
  const profile = loadProfileDirectory('sw-shipped-fixture', PROFILE_DIR, installAnchor, { userLayer: false });
  assert.deepEqual(profile.layers.map(layer => layer.packageName), ['@nomadop/session-watcher-dsh'], JSON.stringify(profile.skippedBundles));
  const resolution = await createRuntimeResolution({ installAnchor, profile, home: DSH_HOME });

  const ctx = new Context();
  await ctx.plugin(PluginPackages, { resolution });
  // The entry and the peers it imports resolve through the profile's runtime resolution alone: the repository holds no DSH package.
  const { loadEntry } = await import(pathToFileURL(IMPORTER).href);
  const entry = await loadEntry();
  assert.deepEqual(Object.keys(entry).sort(), ['Config', 'apply', 'inject', 'name']);

  ctx.provide('credentials', new RecordCredentials());
  await ctx.plugin(testkit.MemorySessionDataService);
  await ctx.plugin(SessionStore);
  await ctx.plugin(WebServer, { host: '127.0.0.1', port: 0 });
  await ctx.plugin(connectionPlugin);
  await mountTokenLogin(ctx);
  if (withRealRegistry) {
    const [{ SessionProjectionRegistry }, { AgentRegistry }] = await Promise.all([
      'packages/session/session-projection/lib/index.js',
      'packages/core/agent/lib/index.js',
    ].map(fromCheckout));
    await ctx.plugin(SessionProjectionRegistry);
    await ctx.plugin(AgentRegistry);
  }
  const sessionQuery = {
    async readSession(sessionId) {
      if (readSession !== undefined) return readSession(sessionId);
      return readHeld(ctx, sessionId);
    },
    async listSessions() { return listSessions(); },
  };
  ctx.provide('sessionQuery', sessionQuery);
  ctx.provide('tools', { register() {} });
  ctx.provide('skills', { register() { return () => {}; } });
  ctx.provide('llm', {
    async resolveModelInfo(provider) { throw Object.assign(new Error(`no adapter for "${provider}"`), { code: 'NO_ADAPTER' }); },
    listConfigurableProviders: () => [],
  });
  const disposers = {};
  for (const [name, value] of Object.entries(provided)) disposers[name] = ctx.provide(name, value);

  const fiber = ctx.plugin({ name: entry.name, inject: entry.inject, Config: entry.Config, apply: entry.apply }, settings);
  await fiber;

  const channel = await channelOn(ctx);
  // The frames the route has written so far, read until none arrives for `quiet` ms.
  const events = await eventsOn(channel);

  const errors = () => ctx.logger.buffer.filter(message => message.type === 'error');
  const finish = async () => {
    await events.close();
    await ctx.fiber.dispose();
  };
  return { ctx, fiber, call: channel.call, quiet: events.quiet, errors, finish, disposers };
}

/**
 * The reply of `endpoint` for `sessionId` once the session's table entry has left `bootstrapping`; its first bootstrap waits for the packaged symbol grammars, which an entry the table makes cold loads and a scripted reply, unlike a model's latency, does not outlast.
 */
export async function settled(call, endpoint, sessionId) {
  for (let waited = 0; waited < 15_000; waited += 20) {
    const reply = (await call(endpoint, { sessionId })).value;
    if (reply.state !== 'bootstrapping') return reply;
    await sleep(20);
  }
  assert.fail(`the entry of ${sessionId} never left bootstrapping`);
}

/** Waits until the subject's own entry is live, the precondition of a case whose first step needs the subject's watcher, as a seal's quote reads it; no other session stands in for it. */
export async function untilLive(call, sessionId) {
  const reply = await settled(call, 'status', sessionId);
  assert.equal(reply.state, 'live', `the entry of ${sessionId}: ${JSON.stringify(reply)}`);
}

// One user turn of `agent` through the real loop, awaited until the agent is idle.
export async function turnOf(agent, llm, text) {
  agent.followup(llm.createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }));
  await agent.whenIdle();
}
