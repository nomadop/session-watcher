// test/helpers/dsh-grammar-release-child.js — one scenario of the release path of the optional grammar bundles (JavaScript's first, then the TypeScript and Python groups), run in a fresh Node process by `test/dsh.grammar-release.test.js` (`runReleaseScenario`): the packages as a registry serves them, the host's own RPC, the real plugin manager, Loader and HMR, and a real session whose watcher the host keeps.
// The registry is a loopback server that serves packed tarballs and nothing more (`dsh-release-registry.js`); pnpm, the plugin manager, the Loader and the session store are the checkout's, and every profile is the scenario's own. The packages are the host and the bundle(s) as this working tree packs them, which carry the grammar files themselves, and the parser core, which is upstream's under `SW_DSH_UPSTREAM=1` and a fixture otherwise; each scenario writes which on its stdout. A grammar file that is wrong, missing or refused by the parser is a bundle packed from this tree with that one file damaged (`damagedBundleTarball`), never another package.
// A scenario that fails an assertion exits non-zero with it on stderr.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { GRAMMAR_GROUPS } from '../../dsh/src/grammar-groups.js';
import { DEFAULT_CACHE_TTL, FILE_SCORE_BUDGETS } from '../../lib/constants.js';
import { createFileValuation } from '../../lib/file-valuation.js';
import { modelPolicyFor } from '../../lib/model-policy.js';
import { extractSymbolInstances, loadGrammarBytes, prepareSymbolGrammars, symbolPort } from '../../lib/symbol-outline.js';
import { dshCallLog, readResultText } from './attribution-fixtures.js';
import { mountComposition, waitFor } from './dsh-pi-ai-fixture.js';
import { activeRow, addFromRegistry, bundlesOf, hostActive, manifestOfProfile, packageDir } from './dsh-release-profile.js';
import { brokenEntryBundleTarball, coreTarball, damagedBundleTarball, manifestOf, registryPnpm, startRegistry, UPSTREAM, workingTreeTarball } from './dsh-release-registry.js';
import { channelOn, fromCheckout, loopAdapter, mountHostServices, turnOf } from './dsh-shipped-loop.js';
import { CORPUS, GROUP_CORPUS } from './grammar-corpus.js';
import { TSX_ASSET, TS_ASSET, abiRejectedBytes, fixtureBytes } from './grammar-assets.js';

const [scenario] = process.argv.slice(2);

const SW = '@nomadop/session-watcher-dsh';
const JAVASCRIPT = GRAMMAR_GROUPS.find(group => group.id === 'javascript');
/** The version the candidate Session Watcher package is staged under: no release's identity. */
const SW_TEST_VERSION = '0.12.1-grammar-test.0';
const JS_ASSET = 'tree-sitter-javascript.wasm';
const PY_ASSET = 'tree-sitter-python.wasm';
/** The characters-to-tokens pair of the model the session's log names, which what S selects is bounded by. */
const CTP = modelPolicyFor('deepseek-v4-pro', DEFAULT_CACHE_TTL).ctp;

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// ── The packages ────────────────────────────────────────────────────────────
/**
 * Every package a profile installs for the host and the JavaScript bundle: the host staged under `SW_TEST_VERSION` and the bundle as this working tree packs them, and the parser core, which `provenance` says is upstream's or a fixture. `damage` packs the bundle with its grammar file damaged (`damagedBundleTarball`).
 */
async function packages(root, { damage } = {}) {
  const [host, bundle, core] = await Promise.all([
    workingTreeTarball('dsh', root, { version: SW_TEST_VERSION }),
    damage === undefined ? workingTreeTarball('dsh/grammars/javascript', root) : damagedBundleTarball(root, 'javascript', damage),
    coreTarball(root),
  ]);
  return { host, bundle, core: core.file, provenance: { core: core.provenance, bundle: damage === undefined ? 'packed from this tree' : 'packed from this tree, one grammar file damaged' } };
}

/** The name of the package a registry request is for. */
const packageOfRequest = ({ path }) => path.slice(1).split('/-/')[0];
/** The names a registry was asked for, pnpm's own lookup left out. */
const askedFor = registry => [...new Set(registry.requests.map(packageOfRequest))].filter(name => name !== 'pnpm').sort();
/** The directory the profile installed the bundle `name` into, and the bytes it carries of the grammar file `asset`. */
const carriedBy = (rig, name, asset) => readFileSync(join(packageDir(rig, name), 'dist', asset));

// ── The profile ─────────────────────────────────────────────────────────────
// A fresh profile on the real Loader, plugin manager and HMR over the host's real services, whose package manager is the real pnpm against `registry` alone. The original adapter's row is off: the profile carries no model route.
const OFF = '- id: llm-pi-ai\n  name: \'@deepseek-ai/dsh-llm-pi-ai\'\n  disabled: true\n';

async function profileOver(registry, options = {}) {
  const rig = await mountComposition({
    layer: OFF, services: mountHostServices, linkSoftware: false, manager: true, managerConfig: { registry: registry.url, fallbackRegistries: [] },
    packageManager: home => registryPnpm(home, registry.url), carrierPrefix: null, ...options,
  });
  return { ...rig, manager: rig.ctx.get('pluginManager'), registry, channel: undefined };
}

/** The profile with the host installed from the registry and mounted, and the plugin manager's calls the host makes recorded in `operations`; `options` are `profileOver`'s. */
async function profileWithHost(registry, options = {}) {
  const rig = await profileOver(registry, options);
  assert.equal((await rig.manager.installBundle(`${SW}@${SW_TEST_VERSION}`, { saveExact: true, enabled: true })).application, 'applied');
  assert.ok(await hostActive(rig), 'the host is mounted');
  return withChannel(rig);
}

/** `rig` with the host's channel and a record of the manager's installs and selections from now on. */
function withChannel(rig) {
  const channel = channelOn(rig.ctx);
  const operations = [];
  for (const method of ['installBundle', 'setBundleEnabled']) {
    const original = rig.manager[method].bind(rig.manager);
    rig.manager[method] = (...args) => { operations.push([method, ...args]); return original(...args); };
  }
  return { ...rig, ...channel, operations };
}

const SET = { group: 'javascript', enabled: true, confirmInstall: true, version: JAVASCRIPT.version };
const grammarStatus = async call => (await call('grammar/status', {})).value.groups.find(group => group.id === 'javascript');
const bundleOf = async rig => (await rig.manager.listBundles()).find(each => each.name === JAVASCRIPT.bundle);

// ── A real session ──────────────────────────────────────────────────────────
// A file whose one declaration is its fifth line, under four comment lines no symbol holds: at S the declaration alone is held, at R the five rows.
const headed = (declaration, comment = '//') => [...Array.from({ length: 4 }, () => `${comment} ${'c'.repeat(97)}`), declaration];
const FILES = {
  'src/a.js': headed('export function alpha() { return 1; }'),
  'src/b.js': headed('export function beta() { return 2; }'),
  'src/c.js': headed('export function gamma() { return 3; }'),
  // Markdown groups by its headings whatever grammar stands.
  'notes.md': [...Array.from({ length: 4 }, () => 'n'.repeat(100)), '# Notes', 'Some text.'],
};

/**
 * A session of the host's real store with a working directory of its own holding `files`, whose log reads them in order, one call each. `read(name)` appends the events up to the end of the call that reads `name`: the point of the call that follows is the first to value the file. `end()` appends the rest of the log.
 */
function sessionOver(ctx, id, files) {
  const cwd = join(process.env.TMPDIR, id);
  const names = Object.keys(files);
  for (const name of names) {
    mkdirSync(dirname(join(cwd, name)), { recursive: true });
    writeFileSync(join(cwd, name), `${files[name].join('\n')}\n`);
  }
  const session = ctx.sessions.create(id, { meta: { cwd } });
  const { events, cuts } = dshCallLog(names.map(name => ({ name: 'read', args: { file_path: join(cwd, name) }, text: readResultText(join(cwd, name), files[name]) })));
  let appended = 0;
  const appendUntil = (until) => {
    for (const event of events.slice(appended, until)) session.append(event.type, event.data, event.surfaceOp === undefined ? undefined : { surfaceOp: event.surfaceOp });
    appended = Math.max(appended, until);
  };
  return { id, cwd, path: name => join(cwd, name), read: name => appendUntil(cuts[names.indexOf(name)]), end: () => appendUntil(events.length) };
}

/** The reply of `endpoint` for the session once its entry has left `bootstrapping` and `settle` holds of it. */
async function until(call, endpoint, id, settle, what) {
  for (let waited = 0; waited < 15_000; waited += 25) {
    const reply = (await call(endpoint, { sessionId: id })).value;
    if (reply.state !== 'bootstrapping' && settle(reply)) return reply;
    await sleep(25);
  }
  assert.fail(`${what} did not happen within 15s`);
}
const pointsAfter = async (call, id, count) => (await until(call, 'history', id, reply => reply.payload?.length >= count, `${count} points`)).payload;

/** The baseline the entry states at point `point` of the session when `path` is scored `tier`. */
async function baselineAt(call, id, path, tier, point) {
  const { candidates } = (await call('score-candidates', { sessionId: id })).value.payload;
  const key = candidates.find(candidate => candidate.key.endsWith(path))?.key;
  assert.ok(key, `${path} is a candidate`);
  assert.equal((await call('user-overrides', { sessionId: id, scores: { [key]: tier } })).ok, true);
  return (await call('history', { sessionId: id })).value.payload[point].bDefault;
}
/** Whether S and R of `path` value apart at `point`; the user's choice is left at S. */
async function apart(call, id, path, point) {
  const atS = await baselineAt(call, id, path, 'S', point);
  const atR = await baselineAt(call, id, path, 'R', point);
  await baselineAt(call, id, path, 'S', point);
  return atS !== atR;
}
const tierOf = async (call, id, path) => (await call('score-candidates', { sessionId: id })).value.payload.candidates.find(candidate => candidate.key.endsWith(path)).tier;
const fileOf = async (call, id, path) => (await call('bucket/file', { sessionId: id, path })).value.payload;
const ALL = [1, 2, 3, 4, 5];

const SCENARIOS = {
  // A profile that has the packed host and no grammar bundle: S is R, and the Settings channel offers the exact package. A request that is not the owner's confirmation of it installs nothing, and the confirmation installs that package alone from the registry, the bundle having no dependency, unselected, then selects it: the same watcher's next point and its selection are by symbol, the one grammar loaded once; switched off, the next point is R again with the user's S and Markdown unchanged.
  async lifecycle() {
    const root = process.env.TMPDIR;
    const registry = await startRegistry();
    const published = await packages(root);
    // The registry serves one version of each package, so a range in the host's manifest would still resolve: the packed manifest itself names the one exact core.
    assert.deepEqual(manifestOf(published.host).dependencies, { [UPSTREAM.core.name]: UPSTREAM.core.version }, 'the packed host depends on the exact core and on nothing else');
    for (const file of [published.host, published.core, published.bundle]) registry.publish(file);
    const rig = await profileWithHost(registry);
    const { ctx, call, authority, operations } = rig;

    // The parser core the installed host runs on, whose grammar loads are counted from here.
    const coreEntry = join(realpathSync(packageDir(rig, SW)), '..', '..', 'web-tree-sitter', 'web-tree-sitter.js');
    const core = await import(pathToFileURL(realpathSync(coreEntry)).href);
    const loadGrammar = core.Language.load;
    let loads = 0;
    core.Language.load = function counted(...args) { loads += 1; return loadGrammar.apply(this, args); };

    const live = sessionOver(ctx, 's-grammar', FILES);
    live.read('src/a.js');
    await pointsAfter(call, live.id, 1);
    live.read('src/b.js');
    await pointsAfter(call, live.id, 2);
    assert.equal(await apart(call, live.id, 'src/a.js', 1), false, 'with no grammar S is R');
    assert.deepEqual((await fileOf(call, live.id, live.path('src/a.js'))).selectedLines, ALL);

    // The status offers the package the host names, and nothing before the owner's confirmation reaches the registry for it.
    assert.deepEqual(await grammarStatus(call), { id: 'javascript', state: 'not-installed', install: { name: JAVASCRIPT.bundle, version: JAVASCRIPT.version } });
    for (const body of [{ enabled: true }, { ...SET, confirmInstall: false }, { ...SET, confirmInstall: 'true' }, { ...SET, version: '0.0.1' }, { group: 'javascript', enabled: false }]) {
      const reply = await call('grammar/set', { group: 'javascript', ...body });
      assert.notEqual(reply.value?.outcome, 'enabled', JSON.stringify(body));
    }
    const anonymous = await fetch(`http://${authority}/session-watcher/grammar/set`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ type: 'client-request', rpcId: 'anonymous', method: 'grammar/set', payload: SET }),
    });
    assert.notEqual(anonymous.status, 200, 'a request that is not the owner\'s is refused by the channel');
    assert.deepEqual(registry.requestsFor(JAVASCRIPT.bundle), [], 'the bundle was not asked for');
    assert.deepEqual(askedFor(registry), [SW, UPSTREAM.core.name].sort(), 'only the host and its parser core were asked for');
    assert.deepEqual(operations, [], 'the plugin manager was not called');

    // The confirmation: the exact package, installed unselected with its version saved, then selected.
    assert.deepEqual(await call('grammar/set', { ...SET, spec: '/other.tgz', registry: 'http://example.invalid' }), { ok: true, value: { outcome: 'enabled', installed: true } });
    assert.deepEqual(operations, [
      ['installBundle', `${JAVASCRIPT.bundle}@${JAVASCRIPT.version}`, { enabled: false, saveExact: true }],
      ['setBundleEnabled', JAVASCRIPT.bundle, true],
    ]);
    assert.equal(manifestOfProfile(rig).dependencies[JAVASCRIPT.bundle], JAVASCRIPT.version, 'saved at the exact version');
    assert.ok(bundlesOf(rig).includes(JAVASCRIPT.bundle), 'selected');
    const bundle = await bundleOf(rig);
    assert.deepEqual([bundle.installed, bundle.enabled, bundle.version, bundle.availability, bundle.error], [true, true, JAVASCRIPT.version, 'profile', undefined]);
    assert.deepEqual(bundle.rows.map(({ rowId }) => rowId), ['session-watcher-grammar-javascript']);
    assert.equal(registry.tarballRequests(JAVASCRIPT.bundle, JAVASCRIPT.version), 1, 'the bundle\'s tarball once');
    // No package but the host, its parser core and the bundle was asked for: the bundle depends on nothing, and carries the grammar file itself, which is the one the Claude Code build ships.
    assert.deepEqual(askedFor(registry), [SW, JAVASCRIPT.bundle, UPSTREAM.core.name].sort(), 'only the packages of the install were asked for');
    assert.equal(Object.hasOwn(JSON.parse(readFileSync(join(packageDir(rig, JAVASCRIPT.bundle), 'package.json'), 'utf8')), 'dependencies'), false, 'the installed bundle depends on nothing');
    assert.ok(carriedBy(rig, JAVASCRIPT.bundle, JS_ASSET).equals(fixtureBytes(JS_ASSET)), 'the installed bundle carries the grammar file of the Claude Code build');
    assert.deepEqual(await grammarStatus(call), { id: 'javascript', selected: true, state: 'ready' });
    assert.equal(loads, 1, 'the one grammar was loaded');

    // The same watcher: the next point values b.js by symbol, a stored point keeps its value, the selection is by symbol, Markdown and the user's choice are what they were.
    live.read('src/c.js');
    await pointsAfter(call, live.id, 3);
    assert.equal(await apart(call, live.id, 'src/b.js', 2), true, 'the file valued once the grammar stands is valued by symbol');
    assert.equal(await apart(call, live.id, 'src/a.js', 1), false, 'a stored point is not recomputed');
    assert.deepEqual((await fileOf(call, live.id, live.path('src/b.js'))).selectedLines, [5]);

    // Switched off: nothing is uninstalled, the grammar is hidden, the next point is R.
    assert.deepEqual(await call('grammar/set', { group: 'javascript', enabled: false }), { ok: true, value: { outcome: 'disabled' } });
    assert.deepEqual(await grammarStatus(call), { id: 'javascript', selected: false, state: 'disabled' });
    assert.equal((await bundleOf(rig)).installed, true, 'the package stays installed');
    live.read('notes.md');
    await pointsAfter(call, live.id, 4);
    assert.equal(await apart(call, live.id, 'src/c.js', 3), false, 'with the grammar off S is R again');
    assert.equal(await tierOf(call, live.id, 'src/b.js'), 'S', 'the user\'s choice is kept');
    assert.deepEqual((await fileOf(call, live.id, live.path('src/b.js'))).selectedLines, ALL);
    live.end();
    await pointsAfter(call, live.id, 5);
    assert.equal(await apart(call, live.id, 'notes.md', 4), true, 'Markdown groups by section with no grammar');
    assert.equal(await apart(call, live.id, 'src/b.js', 2), true, 'the point valued while the grammar stood keeps its symbols');
    assert.equal((await until(call, 'status', live.id, () => true, 'status')).state, 'live');

    // Switched on again: no install, the grammar already validated is not loaded again.
    const installs = operations.filter(([method]) => method === 'installBundle').length;
    assert.deepEqual(await call('grammar/set', { group: 'javascript', enabled: true }), { ok: true, value: { outcome: 'enabled' } });
    assert.equal(operations.filter(([method]) => method === 'installBundle').length, installs, 'nothing is installed');
    assert.equal(loads, 1, 'the validated grammar is reused');
    assert.deepEqual((await fileOf(call, live.id, live.path('src/b.js'))).selectedLines, [5]);
    console.log(JSON.stringify({ provenance: published.provenance }));
    await ctx.fiber.dispose();
    await registry.close();
  },

  // The grammar the installed package hands the host, and the host's selection by it, against the baseline's on the same inputs: the same symbols (names, declaration heads, ranges, depths) from the same text, and the same lines selected at S of each held file, JSX included. Whether the grammar bytes are upstream's is the provenance this scenario prints.
  async equivalence() {
    const root = process.env.TMPDIR;
    const registry = await startRegistry();
    const published = await packages(root);
    for (const file of [published.host, published.core, published.bundle]) registry.publish(file);
    const rig = await profileWithHost(registry);
    const { ctx, call } = rig;
    assert.deepEqual(await call('grammar/set', SET), { ok: true, value: { outcome: 'enabled', installed: true } });

    const entries = CORPUS.map(([ext, lines], index) => [`corpus/${index}${ext}`, lines]).filter(([, lines]) => lines.length > 0);
    const live = sessionOver(ctx, 's-corpus', Object.fromEntries(entries));
    for (const [name] of entries) live.read(name);
    live.end();
    await pointsAfter(call, live.id, entries.length + 1);
    const { candidates } = (await call('score-candidates', { sessionId: live.id })).value.payload;
    assert.equal((await call('user-overrides', { sessionId: live.id, scores: Object.fromEntries(candidates.map(({ key }) => [key, 'S'])) })).ok, true);

    // The grammar file as the package gives it, loaded by the baseline's own parser.
    await prepareSymbolGrammars();
    const bytes = await ctx.get(JAVASCRIPT.service).asset(JS_ASSET);
    const language = await loadGrammarBytes(bytes);
    const baseline = createFileValuation({ tree: null, symbols: symbolPort, limits: { fileBytes: 10_000 }, budgets: FILE_SCORE_BUDGETS });
    let outlined = 0;
    let selected = 0;
    for (const [name, lines] of entries) {
      const path = live.path(name);
      const text = readFileSync(path, 'utf8');
      const ext = name.slice(name.lastIndexOf('.'));
      const expected = extractSymbolInstances(text, ext);
      assert.deepEqual(extractSymbolInstances(text, ext, language), expected, `${name}: symbols`);
      outlined += expected.length;
      const held = await fileOf(call, live.id, path);
      const request = { resourceKey: path, text, lines: held.runs.flatMap(run => run.lines.map(line => line.number)), tier: 'S', ctp: CTP };
      assert.equal(request.lines.length, text.split('\n').length - 1, `${name}: the whole file is held`);
      assert.deepEqual(held.selectedLines, baseline.selectedLinesOf(request) ?? undefined, `${name}: lines selected at S`);
      if (held.selectedLines !== undefined && held.selectedLines.length < request.lines.length) selected += 1;
    }
    assert.ok(outlined > 0, 'the corpus holds symbols');
    assert.ok(selected > 0, 'some file is selected by symbol, not held whole');
    console.log(JSON.stringify({ provenance: published.provenance, files: entries.length, symbols: outlined, selectedByS: selected }));
    await ctx.fiber.dispose();
    await registry.close();
  },

  // A first install that does not end in an installed package: the registry lacks the bundle. It is not told as enabled, nothing is selected, S stays R, and once the registry has the bundle the same confirmation installs and enables.
  async 'install-failure'() {
    const root = process.env.TMPDIR;
    const registry = await startRegistry();
    const published = await packages(root);
    for (const file of [published.host, published.core]) registry.publish(file);
    const rig = await profileWithHost(registry);
    const { ctx, call, operations } = rig;
    const live = sessionOver(ctx, 's-grammar', FILES);
    live.read('src/a.js');
    live.read('src/b.js');
    live.read('src/c.js');
    await pointsAfter(call, live.id, 3);

    const reply = await call('grammar/set', SET);
    assert.equal(reply.ok, true);
    assert.equal(reply.value.outcome, 'install-failed', JSON.stringify(reply));
    assert.deepEqual(await grammarStatus(call), { id: 'javascript', state: 'not-installed', install: { name: JAVASCRIPT.bundle, version: JAVASCRIPT.version } });
    assert.equal(JSON.stringify(reply).includes(registry.url), false, 'nothing of the installer is told');
    assert.equal(Object.hasOwn(manifestOfProfile(rig).dependencies ?? {}, JAVASCRIPT.bundle), false, 'no dependency was saved');
    assert.equal(bundlesOf(rig).includes(JAVASCRIPT.bundle), false, 'nothing is selected');
    assert.equal(operations.some(([method]) => method === 'setBundleEnabled'), false, 'nothing was selected through the manager');
    assert.equal(await apart(call, live.id, 'src/b.js', 2), false, 'S is R');

    registry.publish(published.bundle);
    assert.deepEqual(await call('grammar/set', SET), { ok: true, value: { outcome: 'enabled', installed: true } });
    assert.deepEqual(await grammarStatus(call), { id: 'javascript', selected: true, state: 'ready' });
    live.read('notes.md');
    await pointsAfter(call, live.id, 4);
    assert.equal(await apart(call, live.id, 'src/c.js', 3), true, 'the point after the grammar stands is by symbol');
    console.log(JSON.stringify({ provenance: published.provenance }));
    await ctx.fiber.dispose();
    await registry.close();
  },

  // A bundle that mounts and whose grammar file is no grammar: the host tells the reason and the file, writes one line, and leaves the watcher live with S as R; the selection stays saved and the owner can switch the bundle off.
  async 'invalid-grammar'() {
    const root = process.env.TMPDIR;
    const registry = await startRegistry();
    const published = await packages(root, { damage: { replace: { [JS_ASSET]: Buffer.from('not a wasm module') } } });
    for (const file of [published.host, published.core, published.bundle]) registry.publish(file);
    const rig = await profileWithHost(registry);
    const { ctx, call } = rig;
    const live = sessionOver(ctx, 's-grammar', FILES);
    live.read('src/a.js');
    live.read('src/b.js');
    await pointsAfter(call, live.id, 2);

    assert.deepEqual(await call('grammar/set', SET), { ok: true, value: { outcome: 'asset-failed', reason: 'asset-invalid', asset: JS_ASSET, installed: true } });
    assert.deepEqual(await grammarStatus(call), { id: 'javascript', selected: true, state: 'failed', reason: 'asset-invalid', asset: JS_ASSET });
    assert.ok(bundlesOf(rig).includes(JAVASCRIPT.bundle), 'nothing is undone');
    assert.equal(activeRow(ctx, 'session-watcher-grammar-javascript'), true, 'the bundle itself is mounted');
    live.read('src/c.js');
    await pointsAfter(call, live.id, 3);
    assert.equal(await apart(call, live.id, 'src/b.js', 2), false, 'S is R');
    assert.deepEqual((await fileOf(call, live.id, live.path('src/b.js'))).selectedLines, ALL);
    assert.equal((await until(call, 'status', live.id, () => true, 'status')).state, 'live', 'the watcher stays live');
    assert.equal((await call('grammar/status', {})).ok, true, 'the host answers on');

    assert.deepEqual(await call('grammar/set', { group: 'javascript', enabled: false }), { ok: true, value: { outcome: 'disabled' } });
    assert.deepEqual(await grammarStatus(call), { id: 'javascript', selected: false, state: 'disabled' });
    console.log(JSON.stringify({ provenance: published.provenance }));
    await ctx.fiber.dispose();
    await registry.close();
  },

  // The handoff a session prepares and a session loads it from, over the real HMR lifecycle: the same watcher keeps S for the files, and the ranges a prepared handoff keeps, as the next session reads them delivered by `/sw-load`, are the whole files while no grammar stands, the declarations alone once the grammar the owner confirmed is validated, and the whole files again once it is switched off, the user's S untouched. Which lines S keeps is the selection the baseline makes of the file now (`selectedLinesOf`); the tokens the handoff states are read at the last point, which this does not compare.
  async handoff() {
    const root = process.env.TMPDIR;
    const registry = await startRegistry();
    const published = await packages(root);
    for (const file of [published.host, published.core, published.bundle]) registry.publish(file);
    const rig = await profileWithHost(registry, {
      services: async (ctx) => {
        await mountHostServices(ctx);
        const [observation, toolFs, commands] = await Promise.all(['packages/fs/fs-observation-policy/lib/index.js', 'packages/fs/tool-fs/lib/index.js', 'packages/interaction/commands/lib/index.js'].map(fromCheckout));
        await ctx.plugin(observation);
        await ctx.plugin(toolFs);
        await ctx.plugin(commands.default);
      },
    });
    const { ctx, call, llm } = rig;
    const testkit = await fromCheckout('packages/test-support/agent-loop-testkit/lib/index.js');
    const harness = await testkit.mountAgentLoopTestHarness(ctx);
    const textsIn = message => (message.content ?? []).filter(block => block.type === 'text').map(block => block.text).join('\n');
    // A turn whose user text is `tool:<name> <arguments>` makes the model call that tool once with the text after the name as its arguments; any other turn is answered with text.
    ctx.llm.registerAdapter(['mock'], loopAdapter(llm.LlmAdapter, {
      reply(n, options) {
        const asked = options.messages.at(-1)?.role === 'user' ? options.messages.findLast(message => message.source?.kind === 'user') : undefined;
        const match = /^tool:(\w+) (.*)$/s.exec(textsIn(asked ?? {}));
        return match === null ? `reply ${n}` : { toolCalls: [{ id: `call-${n}`, name: match[1], arguments: match[2] }] };
      },
    }));
    const ROUTE = { provider: 'mock', model: 'handoff-model' };
    const cwd = join(root, 'work');
    for (const [name, lines] of Object.entries(FILES)) {
      mkdirSync(dirname(join(cwd, name)), { recursive: true });
      writeFileSync(join(cwd, name), `${lines.join('\n')}\n`);
    }
    const created = async (id) => {
      const agent = await harness.create(id, ROUTE, { cwd });
      await until(call, 'status', agent.session.id, () => true, `${id} live`);
      return agent;
    };

    // The author reads the two JavaScript files and Markdown, and chooses S for the JavaScript ones.
    const author = await created('s-handoff-author');
    const sessionId = author.session.id;
    for (const name of ['src/a.js', 'src/b.js', 'notes.md']) await turnOf(author, llm, `tool:read ${JSON.stringify({ file_path: join(cwd, name) })}`);
    const { candidates } = (await call('score-candidates', { sessionId })).value.payload;
    const keyOf = name => candidates.find(candidate => candidate.key.endsWith(name)).key;
    assert.equal((await call('user-overrides', { sessionId, scores: { [keyOf('src/a.js')]: 'S', [keyOf('src/b.js')]: 'S' } })).ok, true);

    // What `prepare_handoff` keeps, as the real tool runtime answers it, and what `/sw-load` hands a fresh session of it: the payload's entries and the ranges of the reads that follow it.
    let loads = 0;
    const handoffNow = async () => {
      const before = author.session.seq;
      await turnOf(author, llm, `tool:prepare_handoff ${JSON.stringify({ summary: 'The work so far.' })}`);
      const result = author.session.snapshotEvents().slice(before).findLast(event => event.type === 'tool/result').data.message;
      assert.equal(result.isError, false, textsIn(result));
      const prepared = JSON.parse(textsIn(result));
      assert.equal(prepared.status, 'ready');
      const fresh = await created(`s-handoff-load-${loads += 1}`);
      const loaded = await ctx.commands.execute(fresh, `/sw-load ${prepared.load_token}`, [], new AbortController().signal);
      assert.equal(loaded.result.kind, 'success', JSON.stringify(loaded));
      await fresh.whenIdle();
      const messages = fresh.session.snapshotEvents().filter(event => event.type === 'user/message' && event.data.source?.kind === 'session-watcher-load');
      const payload = JSON.parse(textsIn(messages.find(event => event.data.source.calls[0].name === 'load_handoff').data));
      const reads = messages.flatMap(event => event.data.source.calls).filter(each => each.name === 'read').map(each => JSON.parse(each.arguments));
      const entry = name => payload.paths_to_keep.find(each => each.path.endsWith(name));
      const rangesOf = name => reads.filter(each => each.file_path.endsWith(name)).flatMap(each => each.ranges.map(({ offset, limit }) => [offset, offset + limit - 1]));
      return {
        kept: prepared.kept_paths, token: prepared.load_token,
        js: ['src/a.js', 'src/b.js'].map(name => [entry(name)?.lines, rangesOf(name)]),
        notes: [entry('notes.md')?.lines, rangesOf('notes.md')],
      };
    };
    const WHOLE = [[1, 5]];
    const DECLARATIONS = [[5, 5]];

    // No grammar: S is R for the JavaScript files, so the whole files are kept.
    const before = await handoffNow();
    assert.deepEqual(before.js, [[WHOLE, WHOLE], [WHOLE, WHOLE]], 'with no grammar S keeps the whole file');
    assert.deepEqual(before.notes[0], before.notes[1]);
    assert.ok(before.notes[0].length > 0, 'Markdown is kept');

    // The owner's confirmation installs, selects and validates the grammar: the next handoff keeps the declarations.
    assert.deepEqual(await call('grammar/set', SET), { ok: true, value: { outcome: 'enabled', installed: true } });
    const during = await handoffNow();
    assert.deepEqual(during.js, [[DECLARATIONS, DECLARATIONS], [DECLARATIONS, DECLARATIONS]], 'with the grammar standing S keeps the declaration');
    assert.deepEqual(during.notes, before.notes, 'Markdown is kept as it was');
    assert.equal(during.kept, before.kept, 'the same files are kept');
    assert.equal((await tierOf(call, sessionId, 'src/a.js')), 'S', 'the user\'s choice');

    // Switched off, the handoff is R again with the user's S unchanged.
    assert.deepEqual(await call('grammar/set', { group: 'javascript', enabled: false }), { ok: true, value: { outcome: 'disabled' } });
    const after = await handoffNow();
    assert.deepEqual(after.js, before.js, 'switched off S keeps the whole file again');
    assert.deepEqual(after.notes, before.notes);
    assert.equal((await tierOf(call, sessionId, 'src/a.js')), 'S', 'the user\'s choice is kept');
    assert.notEqual(new Set([before.token, during.token, after.token]).size, 1);
    console.log(JSON.stringify({ provenance: published.provenance, ranges: { before: before.js[0], during: during.js[0], after: after.js[0] }, markdown: before.notes }));
    await ctx.fiber.dispose();
    await registry.close();
  },

  // A grammar file the installed parser core loads as a language and refuses to set, as its ABI is outside the range the core takes: the host's answer is the invalid grammar's, one line and no path, and the watcher stays live with S as R. The file is shown to be that against the installed core itself, with no host code.
  async 'abi-rejected'() {
    const root = process.env.TMPDIR;
    const registry = await startRegistry();
    const published = await packages(root, { damage: { replace: { [JS_ASSET]: abiRejectedBytes() } } });
    for (const file of [published.host, published.core, published.bundle]) registry.publish(file);
    const rig = await profileWithHost(registry);
    const { ctx, call } = rig;
    const live = sessionOver(ctx, 's-grammar', FILES);
    live.read('src/a.js');
    live.read('src/b.js');
    await pointsAfter(call, live.id, 2);

    assert.deepEqual(await call('grammar/set', SET), { ok: true, value: { outcome: 'asset-failed', reason: 'asset-invalid', asset: JS_ASSET, installed: true } });
    assert.deepEqual(await grammarStatus(call), { id: 'javascript', selected: true, state: 'failed', reason: 'asset-invalid', asset: JS_ASSET });
    const coreEntry = join(realpathSync(packageDir(rig, SW)), '..', '..', 'web-tree-sitter', 'web-tree-sitter.js');
    const core = await import(pathToFileURL(realpathSync(coreEntry)).href);
    const bytes = await ctx.get(JAVASCRIPT.service).asset(JS_ASSET);
    const language = await core.Language.load(bytes);
    assert.ok(language.abiVersion > core.LANGUAGE_VERSION, 'the installed core loads it as a language whose ABI it does not take');
    assert.throws(() => new core.Parser().setLanguage(language), /Incompatible language version/);

    live.read('src/c.js');
    await pointsAfter(call, live.id, 3);
    assert.equal(await apart(call, live.id, 'src/b.js', 2), false, 'S is R');
    assert.deepEqual((await fileOf(call, live.id, live.path('src/b.js'))).selectedLines, ALL);
    assert.equal((await until(call, 'status', live.id, () => true, 'status')).state, 'live', 'the watcher stays live');
    assert.deepEqual(await call('grammar/set', { group: 'javascript', enabled: false }), { ok: true, value: { outcome: 'disabled' } });
    console.log(JSON.stringify({ provenance: published.provenance, abi: language.abiVersion, supported: core.LANGUAGE_VERSION }));
    await ctx.fiber.dispose();
    await registry.close();
  },

  // A bundle that mounts and whose grammar file is not in its package at all: the host tells it as a file the bundle could not give, apart from a file that is no grammar, with the file named and no path, writes one line, and leaves the watcher live with S as R; the selection stays saved and the owner can switch the bundle off.
  async 'missing-asset'() {
    const root = process.env.TMPDIR;
    const registry = await startRegistry();
    const published = await packages(root, { damage: { remove: [JS_ASSET] } });
    for (const file of [published.host, published.core, published.bundle]) registry.publish(file);
    const rig = await profileWithHost(registry);
    const { ctx, call } = rig;
    const live = sessionOver(ctx, 's-grammar', FILES);
    live.read('src/a.js');
    live.read('src/b.js');
    await pointsAfter(call, live.id, 2);

    assert.deepEqual(await call('grammar/set', SET), { ok: true, value: { outcome: 'asset-failed', reason: 'asset-unreadable', asset: JS_ASSET, installed: true } });
    assert.deepEqual(await grammarStatus(call), { id: 'javascript', selected: true, state: 'failed', reason: 'asset-unreadable', asset: JS_ASSET });
    assert.equal(existsSync(join(packageDir(rig, JAVASCRIPT.bundle), 'dist', JS_ASSET)), false, 'the installed package lacks the file');
    assert.ok(bundlesOf(rig).includes(JAVASCRIPT.bundle), 'nothing is undone');
    assert.equal(activeRow(ctx, 'session-watcher-grammar-javascript'), true, 'the bundle itself is mounted');
    live.read('src/c.js');
    await pointsAfter(call, live.id, 3);
    assert.equal(await apart(call, live.id, 'src/b.js', 2), false, 'S is R');
    assert.deepEqual((await fileOf(call, live.id, live.path('src/b.js'))).selectedLines, ALL);
    assert.equal((await until(call, 'status', live.id, () => true, 'status')).state, 'live', 'the watcher stays live');

    assert.deepEqual(await call('grammar/set', { group: 'javascript', enabled: false }), { ok: true, value: { outcome: 'disabled' } });
    assert.deepEqual(await grammarStatus(call), { id: 'javascript', selected: false, state: 'disabled' });
    console.log(JSON.stringify({ provenance: published.provenance }));
    await ctx.fiber.dispose();
    await registry.close();
  },

  // A bundle whose entry the Loader cannot start, over the real Plugin Manager, Loader and HMR: the manager says the change failed and keeps the selection saved, and a status read made with no earlier answer to lean on tells a plugin that did not start, not a restart to wait for. `kind` is how the entry fails: `import` throws as the Loader imports it, which leaves the entry enabled with no fiber, `mount` throws in `apply`, which leaves a failed fiber. Neither the answers nor the status tell anything of what the entry said.
  async 'entry-failure'() {
    for (const kind of ['import', 'mount']) {
      const root = join(process.env.TMPDIR, kind);
      mkdirSync(root);
      const registry = await startRegistry();
      const published = await packages(root);
      for (const file of [published.host, published.core, await brokenEntryBundleTarball(root, kind)]) registry.publish(file);
      const rig = await profileWithHost(registry);
      const { call, manager } = rig;

      const reply = await call('grammar/set', SET);
      assert.deepEqual(reply, { ok: true, value: { outcome: 'failed', reason: 'failed', installed: true } }, `${kind}: the manager's failure, as it answers one`);
      assert.ok(bundlesOf(rig).includes(JAVASCRIPT.bundle), `${kind}: the selection stays saved`);
      // What the Loader leaves of the entry, which the classification stands on.
      const bundle = await bundleOf(rig);
      const [entry, ...others] = (await manager.listPlugins()).filter(each => each.moduleName === JAVASCRIPT.bundle);
      assert.deepEqual([others.length, bundle.rows.length, bundle.rows[0].entryId], [0, 1, entry.entryId], `${kind}: the declared row is the one entry`);
      assert.deepEqual([entry.enabled, entry.fiberPhase], [true, kind === 'import' ? null : 'failed'], `${kind}: enabled, and no fiber or a failed one`);
      assert.equal(activeRow(rig.ctx, 'session-watcher-grammar-javascript'), false);

      const status = await call('grammar/status', {});
      assert.equal(status.ok, true, kind);
      assert.deepEqual(status.value.groups.find(group => group.id === 'javascript'), { id: 'javascript', selected: true, state: 'plugin-failed' }, `${kind}: a read of its own`);
      assert.deepEqual(status.value.groups.filter(group => group.id !== 'javascript').map(group => group.state), ['not-installed', 'not-installed'], `${kind}: the other groups are untouched`);
      for (const told of [reply, status]) assert.equal(JSON.stringify(told).includes('private'), false, `${kind}: nothing of the entry's own words is told`);

      // The owner can switch it off, and what is left is an unselected, installed bundle.
      assert.deepEqual(await call('grammar/set', { group: 'javascript', enabled: false }), { ok: true, value: { outcome: 'disabled' } }, kind);
      assert.deepEqual(await grammarStatus(call), { id: 'javascript', selected: false, state: 'disabled' }, kind);
      assert.equal((await bundleOf(rig)).installed, true, `${kind}: nothing is uninstalled`);
      await rig.ctx.fiber.dispose();
      await registry.close();
    }
    console.log(JSON.stringify({ kinds: ['import', 'mount'] }));
  },

  // A profile that applies changes only at its next start: the confirmation installs the package and saves the selection, answers restart-required, and the status says what is saved apart from what runs, S staying R; a profile started with that saved state has the grammar standing, and a switch off there is saved while the grammar keeps standing until the next start.
  async 'no-hmr'() {
    const root = process.env.TMPDIR;
    const registry = await startRegistry();
    const published = await packages(root);
    for (const file of [published.host, published.core, published.bundle]) registry.publish(file);
    const addHost = addFromRegistry(registry, `${SW}@${SW_TEST_VERSION}`);
    const addBundle = addFromRegistry(registry, `${JAVASCRIPT.bundle}@${JAVASCRIPT.version}`);

    const first = await profileOver(registry, { hmr: false, selected: [SW], prepare: addHost });
    assert.ok(await hostActive(first), 'the host is mounted at the start');
    assert.equal(activeRow(first.ctx, 'session-watcher-grammar-javascript'), false);
    const before = withChannel(first);
    const live = sessionOver(before.ctx, 's-grammar', FILES);
    live.read('src/a.js');
    live.read('src/b.js');
    await pointsAfter(before.call, live.id, 2);
    assert.deepEqual(await before.call('grammar/set', SET), { ok: true, value: { outcome: 'restart-required', installed: true } });
    assert.ok(bundlesOf(before).includes(JAVASCRIPT.bundle), 'the selection is saved');
    assert.deepEqual(await grammarStatus(before.call), { id: 'javascript', selected: true, state: 'pending' }, 'saved on, no entry composed, so no evidence of a failed start');
    assert.equal(activeRow(before.ctx, 'session-watcher-grammar-javascript'), false, 'the bundle is not mounted');
    live.read('src/c.js');
    await pointsAfter(before.call, live.id, 3);
    assert.equal(await apart(before.call, live.id, 'src/b.js', 2), false, 'S is R until the start');
    await before.ctx.fiber.dispose();

    // The next start: the profile as the first one saved it.
    const second = await profileOver(registry, { hmr: false, selected: [SW, JAVASCRIPT.bundle], prepare: async (where) => { await addHost(where); await addBundle(where); } });
    assert.ok(await hostActive(second), 'the host is mounted');
    const after = withChannel(second);
    assert.ok(await waitFor(async () => (await grammarStatus(after.call)).state === 'ready', 30_000), 'the grammar stands once the start has validated it');
    const again = sessionOver(after.ctx, 's-grammar-again', FILES);
    again.read('src/a.js');
    again.read('src/b.js');
    again.read('src/c.js');
    await pointsAfter(after.call, again.id, 3);
    assert.equal(await apart(after.call, again.id, 'src/b.js', 2), true, 'S is by symbol');
    assert.deepEqual(await after.call('grammar/set', { group: 'javascript', enabled: false }), { ok: true, value: { outcome: 'restart-required' } });
    assert.deepEqual(await grammarStatus(after.call), { id: 'javascript', selected: false, state: 'ready' }, 'saved off and the grammar still standing until the next start');
    again.read('notes.md');
    await pointsAfter(after.call, again.id, 4);
    assert.equal(await apart(after.call, again.id, 'src/c.js', 3), true, 'what runs is unchanged until the start');
    console.log(JSON.stringify({ provenance: published.provenance }));
    await second.ctx.fiber.dispose();
    await registry.close();
  },
};

// ── The groups ──────────────────────────────────────────────────────────────
// Each group's grammar files serve the extensions written here, which are the expectation the host's own table is checked against.
const GROUP_IDS = GRAMMAR_GROUPS.map(group => group.id);
const ASSET_OF = {
  javascript: { '.js': JS_ASSET, '.mjs': JS_ASSET, '.cjs': JS_ASSET, '.jsx': JS_ASSET },
  typescript: { '.ts': TS_ASSET, '.mts': TS_ASSET, '.tsx': TSX_ASSET },
  python: { '.py': PY_ASSET },
};
const groupOf = id => GRAMMAR_GROUPS.find(group => group.id === id);
const confirmationOf = id => ({ group: id, enabled: true, confirmInstall: true, version: groupOf(id).version });
const statusOf = async (call, id) => (await call('grammar/status', {})).value.groups.find(group => group.id === id);

/**
 * Every package a profile installs for the host and the bundles of `ids`, as this working tree packs them: the host staged under `SW_TEST_VERSION`, each bundle as its manifest stands, and the parser core. `damage` maps a group id to the damage (`damagedBundleTarball`) its bundle is packed with. `files` is what a registry is given.
 */
async function groupPackages(root, ids, { damage = {} } = {}) {
  const [host, core, bundles] = await Promise.all([
    workingTreeTarball('dsh', root, { version: SW_TEST_VERSION }),
    coreTarball(root),
    Promise.all(ids.map(id => (damage[id] === undefined ? workingTreeTarball(`dsh/grammars/${id}`, root) : damagedBundleTarball(root, id, damage[id])))),
  ]);
  return { files: [host, core.file, ...bundles], provenance: { core: core.provenance, bundles: ids.map(id => `${id}: ${damage[id] === undefined ? 'packed from this tree' : 'packed from this tree, damaged'}`) } };
}

/** The packages of the install of group `id` alone, beside the host and the parser core: its bundle, which depends on nothing. */
const packagesOf = id => [groupOf(id).bundle];
/** The names of every bundle of the groups other than `ids`. */
const packagesBeside = ids => GROUP_IDS.filter(id => !ids.includes(id)).flatMap(packagesOf);

// A file whose one declaration is its fifth line, in the language of its extension, and the notes of `FILES`.
const DECLARATION = {
  '.js': index => `export function f${index}() { return 1; }`,
  '.ts': index => `export function f${index}(): number { return 1; }`,
  '.mts': index => `export function f${index}(): number { return 1; }`,
  '.tsx': index => `export function f${index}() { return <div />; }`,
  '.py': index => `def f${index}(): return 1`,
};
function probeFiles(names) {
  return Object.fromEntries(names.map((name, index) => {
    const ext = name.slice(name.lastIndexOf('.'));
    return [name, ext === '.md' ? FILES['notes.md'] : headed(DECLARATION[ext](index), ext === '.py' ? '#' : '//')];
  }));
}

/**
 * What the grammar files the bundles of `ids` hand the host give, and the host's selection by them, against the baseline's on the same inputs: for every text of the groups' corpora the same symbols (names, declaration heads, ranges, depths) and the same lines selected at S of the file held whole. The grammar bytes are those the host itself was handed by each provider, loaded by the baseline's own parser.
 */
async function compareWithBaseline(rig, ids) {
  const { ctx, call } = rig;
  const entries = ids.flatMap(id => GROUP_CORPUS[id].map(([ext, lines], index) => [`corpus/${id}-${index}${ext}`, lines])).filter(([, lines]) => lines.length > 0);
  const live = sessionOver(ctx, `s-corpus-${ids.join('-')}`, Object.fromEntries(entries));
  for (const [name] of entries) live.read(name);
  live.end();
  await pointsAfter(call, live.id, entries.length + 1);
  const { candidates } = (await call('score-candidates', { sessionId: live.id })).value.payload;
  assert.equal((await call('user-overrides', { sessionId: live.id, scores: Object.fromEntries(candidates.map(({ key }) => [key, 'S'])) })).ok, true);

  await prepareSymbolGrammars();
  const languages = {};
  for (const id of ids) for (const [ext, asset] of Object.entries(ASSET_OF[id])) languages[ext] = await loadGrammarBytes(await ctx.get(groupOf(id).service).asset(asset));
  const baseline = createFileValuation({ tree: null, symbols: symbolPort, limits: { fileBytes: 10_000 }, budgets: FILE_SCORE_BUDGETS });
  let outlined = 0;
  let selected = 0;
  for (const [name, lines] of entries) {
    const path = live.path(name);
    const text = readFileSync(path, 'utf8');
    const ext = name.slice(name.lastIndexOf('.'));
    const expected = extractSymbolInstances(text, ext);
    assert.deepEqual(extractSymbolInstances(text, ext, languages[ext]), expected, `${name}: symbols`);
    outlined += expected.length;
    const held = await fileOf(call, live.id, path);
    const request = { resourceKey: path, text, lines: held.runs.flatMap(run => run.lines.map(line => line.number)), tier: 'S', ctp: CTP };
    assert.equal(request.lines.length, text.split('\n').length - 1, `${name}: the whole file is held`);
    assert.deepEqual(held.selectedLines, baseline.selectedLinesOf(request) ?? undefined, `${name}: lines selected at S`);
    if (held.selectedLines !== undefined && held.selectedLines.length < request.lines.length) selected += 1;
  }
  assert.ok(outlined > 0, 'the corpora hold symbols');
  assert.ok(selected > 0, 'some file is selected by symbol, not held whole');
  return { files: entries.length, symbols: outlined, selectedByS: selected };
}

/** The installed profile of the groups every scenario below starts from: the registry holds every group's bundle, so a request for one that was not asked to be installed is told by the registry's own record. */
async function profileOverAllGroups(options = {}) {
  const root = process.env.TMPDIR;
  const registry = await startRegistry();
  const published = await groupPackages(root, GROUP_IDS, options);
  for (const file of published.files) registry.publish(file);
  return { ...await profileWithHost(registry), published };
}

// One group's install through the real manager, Loader and HMR, by the group's own confirmation: nothing is requested for it or any other group before the confirmation, the confirmation requests that group's bundle alone, which carries its grammar files, and the files of its extensions are then valued and selected by symbol, as the baseline does, until it is switched off.
async function groupLifecycle(id) {
  const group = groupOf(id);
  const rig = await profileOverAllGroups();
  const { ctx, call, authority, operations, registry, published } = rig;
  const coreEntry = join(realpathSync(packageDir(rig, SW)), '..', '..', 'web-tree-sitter', 'web-tree-sitter.js');
  const core = await import(pathToFileURL(realpathSync(coreEntry)).href);
  const loadGrammar = core.Language.load;
  let loads = 0;
  core.Language.load = function counted(...args) { loads += 1; return loadGrammar.apply(this, args); };

  const exts = Object.keys(ASSET_OF[id]);
  const names = id === 'typescript' ? ['src/a.ts', 'src/b.tsx', 'src/c.mts', 'notes.md'] : ['src/a.py', 'src/b.py', 'src/c.py', 'notes.md'];
  const [a, b, c, notes] = names;
  const live = sessionOver(ctx, `s-${id}`, probeFiles(names));
  live.read(a);
  live.read(b);
  await pointsAfter(call, live.id, 2);
  assert.equal(await apart(call, live.id, a, 1), false, 'with no grammar S is R');
  assert.deepEqual((await fileOf(call, live.id, live.path(a))).selectedLines, ALL);

  // Every group is offered at its own package and version, and nothing before the owner's confirmation reaches the registry for any of them.
  for (const each of GROUP_IDS) assert.deepEqual(await statusOf(call, each), { id: each, state: 'not-installed', install: { name: groupOf(each).bundle, version: groupOf(each).version } }, each);
  for (const body of [{ enabled: true }, { ...confirmationOf(id), confirmInstall: false }, { ...confirmationOf(id), confirmInstall: 'true' }, { ...confirmationOf(id), version: '0.0.1' }, { enabled: false }]) {
    const reply = await call('grammar/set', { group: id, ...body });
    assert.notEqual(reply.value?.outcome, 'enabled', JSON.stringify(body));
  }
  const anonymous = await fetch(`http://${authority}/session-watcher/grammar/set`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ type: 'client-request', rpcId: 'anonymous', method: 'grammar/set', payload: confirmationOf(id) }),
  });
  assert.notEqual(anonymous.status, 200, 'a request that is not the owner\'s is refused by the channel');
  for (const name of [...packagesOf(id), ...packagesBeside([])]) assert.deepEqual(registry.requestsFor(name), [], `${name} was not asked for`);
  assert.deepEqual(operations, [], 'the plugin manager was not called');

  // The confirmation installs this group's bundle and no other package but the host's own.
  assert.deepEqual(await call('grammar/set', { ...confirmationOf(id), spec: '/other.tgz', registry: 'http://example.invalid' }), { ok: true, value: { outcome: 'enabled', installed: true } });
  assert.deepEqual(operations, [['installBundle', `${group.bundle}@${group.version}`, { enabled: false, saveExact: true }], ['setBundleEnabled', group.bundle, true]]);
  assert.equal(manifestOfProfile(rig).dependencies[group.bundle], group.version, 'saved at the exact version');
  assert.ok(bundlesOf(rig).includes(group.bundle), 'selected');
  const bundle = (await rig.manager.listBundles()).find(each => each.name === group.bundle);
  assert.deepEqual([bundle.installed, bundle.enabled, bundle.version, bundle.availability, bundle.error], [true, true, group.version, 'profile', undefined]);
  assert.deepEqual(bundle.rows.map(({ rowId }) => rowId), [`session-watcher-grammar-${id}`]);
  assert.deepEqual(askedFor(registry), [SW, UPSTREAM.core.name, ...packagesOf(id)].sort(), 'only the packages of this install were asked for');
  for (const name of packagesBeside([id])) assert.deepEqual(registry.requestsFor(name), [], `${name} was not asked for`);
  // The installed bundle depends on nothing and carries each of its group's grammar files, byte for byte the one the Claude Code build ships.
  assert.equal(Object.hasOwn(JSON.parse(readFileSync(join(packageDir(rig, group.bundle), 'package.json'), 'utf8')), 'dependencies'), false, 'the installed bundle depends on nothing');
  for (const asset of group.assets) assert.ok(carriedBy(rig, group.bundle, asset).equals(fixtureBytes(asset)), `${asset}: the installed grammar file is the Claude Code build's`);
  assert.equal(registry.tarballRequests(group.bundle, group.version), 1, 'the bundle once');
  assert.deepEqual(await statusOf(call, id), { id, selected: true, state: 'ready' });
  for (const each of GROUP_IDS.filter(other => other !== id)) assert.deepEqual(await statusOf(call, each), { id: each, state: 'not-installed', install: { name: groupOf(each).bundle, version: groupOf(each).version } }, `${each} is untouched`);
  assert.equal(loads, group.assets.length, 'each grammar file of the group was loaded once and no other');

  // The same watcher: the next points value the files of the group by symbol, a stored point keeps its value, and the selection is by symbol.
  live.read(c);
  await pointsAfter(call, live.id, 3);
  assert.equal(await apart(call, live.id, b, 2), true, `${b} is valued by symbol once the grammar stands`);
  assert.equal(await apart(call, live.id, a, 1), false, 'a stored point is not recomputed');
  live.read(notes);
  await pointsAfter(call, live.id, 4);
  assert.equal(await apart(call, live.id, c, 3), true, `${c} is valued by symbol`);
  assert.deepEqual((await fileOf(call, live.id, live.path(b))).selectedLines, [5]);
  assert.deepEqual((await fileOf(call, live.id, live.path(c))).selectedLines, [5]);
  const compared = await compareWithBaseline(rig, [id]);

  // Switched off: the grammar is hidden, nothing is uninstalled, the next point is R, and Markdown and the user's choice are as they were.
  assert.deepEqual(await call('grammar/set', { group: id, enabled: false }), { ok: true, value: { outcome: 'disabled' } });
  assert.deepEqual(await statusOf(call, id), { id, selected: false, state: 'disabled' });
  assert.equal((await rig.manager.listBundles()).find(each => each.name === group.bundle).installed, true, 'the package stays installed');
  live.end();
  await pointsAfter(call, live.id, 5);
  assert.equal(await tierOf(call, live.id, b), 'S', 'the user\'s choice is kept');
  assert.deepEqual((await fileOf(call, live.id, live.path(b))).selectedLines, ALL);
  assert.equal(await apart(call, live.id, notes, 4), true, 'Markdown groups by section');
  assert.equal(await apart(call, live.id, b, 2), true, 'the point valued while the grammar stood keeps its symbols');
  assert.equal((await until(call, 'status', live.id, () => true, 'status')).state, 'live');
  console.log(JSON.stringify({ group: id, exts, provenance: published.provenance, ...compared }));
  await ctx.fiber.dispose();
  await registry.close();
}

// Every group installed in one profile, one confirmation at a time: each install asks the registry for that group's packages alone, the groups stand together each for its own extensions, and switching one off leaves the others.
async function mixed() {
  const rig = await profileOverAllGroups();
  const { ctx, call, registry, published } = rig;
  const names = ['src/a.py', 'src/a.ts', 'src/a.js', 'src/a.tsx', 'src/a.mts', 'notes.md', 'src/b.js', 'src/b.ts', 'src/b.py', 'pad.md'];
  const live = sessionOver(ctx, 's-mixed', probeFiles(names));
  const [aPy, aTs, aJs, aTsx, aMts, notes, bJs, bTs, bPy] = names;
  let asked = new Set();
  const installOf = async (id) => {
    assert.deepEqual(await call('grammar/set', confirmationOf(id)), { ok: true, value: { outcome: 'enabled', installed: true } }, id);
    const now = new Set(askedFor(registry));
    const fresh = [...now].filter(name => !asked.has(name));
    assert.deepEqual(fresh.sort(), [...(asked.size === 0 ? [SW, UPSTREAM.core.name] : []), ...packagesOf(id)].sort(), `${id}: the install asked for its own packages alone`);
    asked = now;
    assert.deepEqual(await statusOf(call, id), { id, selected: true, state: 'ready' }, id);
  };

  await installOf('python');
  await installOf('typescript');
  assert.deepEqual(await statusOf(call, 'javascript'), { id: 'javascript', state: 'not-installed', install: { name: groupOf('javascript').bundle, version: groupOf('javascript').version } });
  // TypeScript, TSX and Python values by symbol, JavaScript still as R, Markdown by section.
  live.read(bJs);
  await pointsAfter(call, live.id, 7);
  assert.deepEqual(await Promise.all([[aPy, 1], [aTs, 2], [aTsx, 4], [aMts, 5]].map(([name, point]) => apart(call, live.id, name, point))), [true, true, true, true], 'the installed groups value by symbol');
  assert.equal(await apart(call, live.id, aJs, 3), false, 'JavaScript is not installed: S is R');
  assert.equal(await apart(call, live.id, notes, 6), true, 'Markdown groups by section');

  await installOf('javascript');
  const compared = await compareWithBaseline(rig, GROUP_IDS);
  live.read(bTs);
  await pointsAfter(call, live.id, 8);
  assert.equal(await apart(call, live.id, bJs, 7), true, 'JavaScript is valued by symbol once it is installed');
  assert.equal(await apart(call, live.id, aJs, 3), false, 'its earlier point is not recomputed');
  for (const [name, lines] of [[aPy, [5]], [aTs, [5]], [aJs, [5]], [aTsx, [5]], [aMts, [5]]]) assert.deepEqual((await fileOf(call, live.id, live.path(name))).selectedLines, lines, `${name}: selected by symbol now`);

  // Switching TypeScript off leaves JavaScript and Python standing.
  assert.deepEqual(await call('grammar/set', { group: 'typescript', enabled: false }), { ok: true, value: { outcome: 'disabled' } });
  live.read(bPy);
  await pointsAfter(call, live.id, 9);
  assert.equal(await apart(call, live.id, bTs, 8), false, 'TypeScript is off: S is R');
  live.end();
  await pointsAfter(call, live.id, 10);
  assert.equal(await apart(call, live.id, bPy, 9), true, 'Python is valued by symbol');
  assert.equal(await apart(call, live.id, aTs, 2), true, 'the point valued while TypeScript stood keeps its symbols');
  assert.deepEqual((await fileOf(call, live.id, live.path(aTsx))).selectedLines, ALL);
  assert.deepEqual((await fileOf(call, live.id, live.path(aPy))).selectedLines, [5]);
  assert.deepEqual(await Promise.all(['javascript', 'typescript', 'python'].map(each => statusOf(call, each))), [
    { id: 'javascript', selected: true, state: 'ready' }, { id: 'typescript', selected: false, state: 'disabled' }, { id: 'python', selected: true, state: 'ready' },
  ]);
  assert.equal((await until(call, 'status', live.id, () => true, 'status')).state, 'live');
  console.log(JSON.stringify({ provenance: published.provenance, ...compared }));
  await ctx.fiber.dispose();
  await registry.close();
}

// A TSX grammar file that is no grammar, in a bundle installed beside two good ones: the group is down whole, the TypeScript file that validated is not used alone, and the other groups, Markdown and the watcher go on.
async function tsxFailure() {
  const rig = await profileOverAllGroups({ damage: { typescript: { replace: { [TSX_ASSET]: Buffer.from('not a wasm module') } } } });
  const { ctx, call, registry, published } = rig;
  const names = ['src/a.ts', 'src/a.tsx', 'src/a.js', 'src/a.py', 'notes.md', 'pad.md'];
  const live = sessionOver(ctx, 's-tsx-failure', probeFiles(names));
  const [aTs, aTsx, aJs, aPy, notes] = names;
  for (const id of ['javascript', 'python']) assert.deepEqual(await call('grammar/set', confirmationOf(id)), { ok: true, value: { outcome: 'enabled', installed: true } }, id);
  assert.deepEqual(await call('grammar/set', confirmationOf('typescript')), { ok: true, value: { outcome: 'asset-failed', reason: 'asset-invalid', asset: TSX_ASSET, installed: true } });
  assert.deepEqual(await statusOf(call, 'typescript'), { id: 'typescript', selected: true, state: 'failed', reason: 'asset-invalid', asset: TSX_ASSET });
  assert.deepEqual(await Promise.all(['javascript', 'python'].map(each => statusOf(call, each))), [{ id: 'javascript', selected: true, state: 'ready' }, { id: 'python', selected: true, state: 'ready' }]);
  assert.equal(activeRow(ctx, 'session-watcher-grammar-typescript'), true, 'the bundle itself is mounted');
  assert.ok(bundlesOf(rig).includes(groupOf('typescript').bundle), 'nothing is undone');

  live.read('pad.md');
  await pointsAfter(call, live.id, names.length);
  assert.deepEqual(await Promise.all([[aTs, 1], [aTsx, 2]].map(([name, point]) => apart(call, live.id, name, point))), [false, false], 'the group is down whole: S is R for .ts and .tsx alike');
  assert.deepEqual(await Promise.all([[aJs, 3], [aPy, 4]].map(([name, point]) => apart(call, live.id, name, point))), [true, true], 'the other groups value by symbol');
  assert.equal(await apart(call, live.id, notes, 5), true, 'Markdown groups by section');
  for (const [name, lines] of [[aTs, ALL], [aTsx, ALL], [aJs, [5]], [aPy, [5]]]) assert.deepEqual((await fileOf(call, live.id, live.path(name))).selectedLines, lines, name);
  assert.equal((await until(call, 'status', live.id, () => true, 'status')).state, 'live', 'the watcher stays live');
  assert.equal((await call('grammar/status', {})).ok, true, 'the host answers on');

  assert.deepEqual(await call('grammar/set', { group: 'typescript', enabled: false }), { ok: true, value: { outcome: 'disabled' } });
  assert.deepEqual(await statusOf(call, 'typescript'), { id: 'typescript', selected: false, state: 'disabled' });
  assert.deepEqual(await statusOf(call, 'python'), { id: 'python', selected: true, state: 'ready' });
  console.log(JSON.stringify({ provenance: published.provenance }));
  await ctx.fiber.dispose();
  await registry.close();
}

for (const id of ['typescript', 'python']) SCENARIOS[`group-${id}`] = () => groupLifecycle(id);
SCENARIOS.mixed = mixed;
SCENARIOS['tsx-failure'] = tsxFailure;

if (!Object.hasOwn(SCENARIOS, scenario)) {
  console.error(`unknown scenario ${scenario}`);
  process.exit(2);
}
try {
  await SCENARIOS[scenario]();
  process.exit(0);
} catch (error) {
  console.error(error);
  process.exit(1);
}
