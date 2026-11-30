// The owner's switch of the optional grammar bundles over the host's `/session-watcher` channel: a fake plugin manager that mounts a bundle's provider on the context as HMR does stands for the real one, whose own run is `test/dsh.grammar-release.test.js`. What the channel answers is what the Settings page shows.
import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { closeStoreGlobal } from '../lib/store.js';
import { _resetRateLampManagerForTest } from '../lib/rate-lamp-manager.js';
import { JS_ASSET, TSX_ASSET, TS_ASSET, fixtureBytes, fixtureProvider, groupProvider, javascriptBytes } from './helpers/grammar-assets.js';
import { JAVASCRIPT, fakeManager, mountHost as mountOver } from './helpers/dsh-grammar-host.js';

const OWNER = { principal: { kind: 'owner' } };
const FORBIDDEN = { ok: false, error: { code: 'forbidden', message: 'Only the owner of this host can manage the grammar bundles.', details: {} } };

let dir;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sw-dsh-grammar-switch-'));
  _resetRateLampManagerForTest();
});
afterEach(() => {
  _resetRateLampManagerForTest();
  closeStoreGlobal();
  rmSync(dir, { recursive: true, force: true });
});

const mountHost = (options = {}) => mountOver({ dir, ...options });
const askedAs = (handler, peer, endpoint, payload) => handler(endpoint, payload, new AbortController().signal, peer);
const owner = (handler, endpoint, payload) => askedAs(handler, OWNER, endpoint, payload);
const statusOf = async (handler, id = 'javascript') => (await owner(handler, 'grammar/status', {})).value.groups.find(group => group.id === id);

test('a group no bundle of which is installed is offered at the exact package and version the host names and installs nothing before the owner confirms it: the request that is not the owner\'s, or does not carry the literal confirmation and the version that was shown, touches no manager, and the request cannot name what to install', async () => {
  const { ctx, handler, manager } = mountHost({ build: fakeManager });
  for (const peer of [{ principal: { kind: 'guest' } }, { kind: 'owner' }, undefined]) {
    assert.deepEqual(await askedAs(handler, peer, 'grammar/status', {}), FORBIDDEN);
    assert.deepEqual(await askedAs(handler, peer, 'grammar/set', { group: 'javascript', enabled: true, confirmInstall: true, version: JAVASCRIPT.version }), FORBIDDEN);
  }
  assert.deepEqual(manager.touched, [], 'a request that is not the owner\'s reaches no manager');
  assert.deepEqual(await statusOf(handler), { id: 'javascript', state: 'not-installed', install: { name: JAVASCRIPT.bundle, version: JAVASCRIPT.version } });
  for (const payload of [
    { enabled: true }, { enabled: true, confirmInstall: false, version: JAVASCRIPT.version }, { enabled: true, confirmInstall: 'true', version: JAVASCRIPT.version },
    { enabled: true, confirmInstall: true }, { enabled: true, confirmInstall: true, version: '0.0.1' },
  ]) {
    assert.deepEqual(await owner(handler, 'grammar/set', { group: 'javascript', ...payload }), { ok: true, value: { outcome: 'install-confirmation-required' } }, JSON.stringify(payload));
  }
  assert.deepEqual(manager.touched.filter(each => Array.isArray(each)), [], 'nothing was installed or selected');
  for (const body of [{ enabled: true }, { group: 'javascript' }, { group: 'nowhere', enabled: true }, { group: 3, enabled: true }]) {
    assert.deepEqual((await owner(handler, 'grammar/set', body)).error?.code, 'invalid_body', JSON.stringify(body));
  }
  ctx.dispose();
});

const CONFIRMED = { group: 'javascript', enabled: true, confirmInstall: true, version: JAVASCRIPT.version };
const SPEC = `${JAVASCRIPT.bundle}@${JAVASCRIPT.version}`;
const operations = manager => manager.touched.filter(each => Array.isArray(each));

test('the owner\'s confirmation installs the one package the host named, selected nowhere and with its exact version saved, reads its identity back, and only then selects it: the group is ready once its grammar validated, switching off keeps the package installed and only hides the grammar, and switching on again installs nothing', async () => {
  const { ctx, handler, manager, grammars } = mountHost({ build: fakeManager });
  const reply = await owner(handler, 'grammar/set', { ...CONFIRMED, spec: '/other/package.tgz', name: '@other/bundle', registry: 'http://example.invalid', approvedBuilds: ['x'] });
  assert.deepEqual(reply, { ok: true, value: { outcome: 'enabled', installed: true } });
  assert.deepEqual(operations(manager), [['install', SPEC, { enabled: false, saveExact: true }], ['select', JAVASCRIPT.bundle, true]]);
  assert.deepEqual(await statusOf(handler), { id: 'javascript', selected: true, state: 'ready' });
  assert.equal(grammars.port.supports('.jsx'), true);

  assert.deepEqual((await owner(handler, 'grammar/set', { group: 'javascript', enabled: false })).value, { outcome: 'disabled' });
  assert.deepEqual(await statusOf(handler), { id: 'javascript', selected: false, state: 'disabled' });
  assert.equal(grammars.port.supports('.jsx'), false);
  assert.equal(manager.listed.length, 1, 'the package stays installed');

  assert.deepEqual((await owner(handler, 'grammar/set', { group: 'javascript', enabled: true })).value, { outcome: 'enabled' });
  assert.deepEqual(operations(manager).filter(([kind]) => kind === 'install').length, 1, 'switching on again installs nothing');
  assert.deepEqual(await statusOf(handler), { id: 'javascript', selected: true, state: 'ready' });
  ctx.dispose();
});

test('a first install that does not end in a confirmed package selects nothing and tells nothing of the installer: the manager\'s failure and a throw install nothing, a package that is not the one named or not at its version or is already selected stays installed unselected and is not accepted, and only a code of the manager\'s reaches the answer', async () => {
  const installerLog = 'GET https://registry.corp.invalid/pkg 500 at /home/someone/.local/share/pnpm/store';
  const cases = [
    ['a throw', { install: () => { throw new Error(installerLog); } }, { outcome: 'install-failed' }, 'not-installed'],
    ['a failure', { install: () => ({ result: { application: 'failed', error: { code: 'operation-error', diagnostic: installerLog }, packageResult: { kind: 'network', output: installerLog, logPath: '/home/someone/log' } } }) }, { outcome: 'install-failed', reason: 'network' }, 'not-installed'],
    ['a failure with an error only', { install: () => ({ result: { application: 'failed', error: { code: 'not-bundle', diagnostic: installerLog } } }) }, { outcome: 'install-failed', reason: 'not-bundle' }, 'not-installed'],
    ['a code that is no code', { install: () => ({ result: { application: 'failed', packageResult: { kind: installerLog } } }) }, { outcome: 'install-failed' }, 'not-installed'],
    ['a cancelled install', { install: () => ({ result: { application: 'cancelled' } }) }, { outcome: 'install-failed' }, 'not-installed'],
    ['no package in the inventory', { install: () => ({ install: false, result: { application: 'applied' } }) }, { outcome: 'install-unconfirmed' }, 'not-installed'],
    ['another version', { install: () => ({ application: 'applied', bundle: { version: '9.9.9' } }) }, { outcome: 'install-unconfirmed' }, 'disabled'],
    ['a package already selected', { install: () => ({ application: 'applied', bundle: { enabled: true } }) }, { outcome: 'install-unconfirmed' }, 'pending'],
    ['a package the manager cannot read', { install: () => ({ application: 'applied', bundle: { availability: 'missing' } }) }, { outcome: 'install-unconfirmed' }, 'unavailable'],
  ];
  for (const [what, options, outcome, state] of cases) {
    const { ctx, handler, manager } = mountHost({ build: host => fakeManager(host, options) });
    const reply = await owner(handler, 'grammar/set', CONFIRMED);
    assert.deepEqual(reply, { ok: true, value: outcome }, what);
    assert.equal(JSON.stringify(reply).includes('invalid'), false, `${what}: nothing of the installer's log is told`);
    assert.deepEqual(operations(manager).filter(([kind]) => kind === 'select'), [], `${what}: nothing was selected`);
    assert.equal((await statusOf(handler)).state, state, what);
    ctx.dispose();
    _resetRateLampManagerForTest();
    closeStoreGlobal();
  }
});

test('a bundle that is already installed is used as it is: the switch selects it with no confirmation and installs nothing, at whatever version the profile holds, and leaves that version unchanged', async () => {
  const listed = [{ name: JAVASCRIPT.bundle, version: '9.9.9', availability: 'profile', enabled: false, installed: true, rows: [], overrides: [] }];
  const { ctx, handler, manager } = mountHost({ build: host => fakeManager(host, { listed }) });
  assert.deepEqual(await statusOf(handler), { id: 'javascript', selected: false, state: 'disabled' });
  assert.deepEqual(await owner(handler, 'grammar/set', { group: 'javascript', enabled: true }), { ok: true, value: { outcome: 'enabled' } });
  assert.deepEqual(operations(manager), [['select', JAVASCRIPT.bundle, true]]);
  assert.equal(manager.listed[0].version, '9.9.9');
  assert.deepEqual(await statusOf(handler), { id: 'javascript', selected: true, state: 'ready' });
  ctx.dispose();
});

test('a profile that applies changes only at its next start keeps what the owner saved apart from what runs: switching on is saved and answered restart-required with the grammar not standing, the status says the two differ, switching off while the grammar stands is likewise saved and not running, and the start that follows makes the saved state the running one', async () => {
  const listed = [{ name: JAVASCRIPT.bundle, version: JAVASCRIPT.version, availability: 'profile', enabled: false, installed: true, rows: [], overrides: [] }];
  const { ctx, handler, manager, grammars } = mountHost({ build: host => fakeManager(host, { listed, hmr: false }) });
  assert.deepEqual((await owner(handler, 'grammar/set', { group: 'javascript', enabled: true })).value, { outcome: 'restart-required' });
  assert.equal(manager.listed[0].enabled, true, 'the selection is saved and not rolled back');
  assert.deepEqual(await statusOf(handler), { id: 'javascript', selected: true, state: 'pending' });
  assert.equal(grammars.port.supports('.js'), false);

  // The next start: the Loader mounts what is saved.
  ctx.provide(JAVASCRIPT.service, fixtureProvider({ [JS_ASSET]: javascriptBytes() }));
  await grammars.settled('javascript');
  assert.deepEqual(await statusOf(handler), { id: 'javascript', selected: true, state: 'ready' });

  assert.deepEqual((await owner(handler, 'grammar/set', { group: 'javascript', enabled: false })).value, { outcome: 'restart-required' });
  assert.deepEqual(await statusOf(handler), { id: 'javascript', selected: false, state: 'ready' });
  assert.equal(grammars.port.supports('.js'), true, 'what runs is unchanged until the restart');
  ctx.unprovide(JAVASCRIPT.service);
  assert.deepEqual(await statusOf(handler), { id: 'javascript', selected: false, state: 'disabled' });

  // A first install in such a profile: the package lands unselected, and the selection is saved for the restart.
  const fresh = mountHost({ build: host => fakeManager(host, { hmr: false, install: () => ({ result: { application: 'restart-required' }, application: 'restart-required' }) }) });
  assert.deepEqual((await owner(fresh.handler, 'grammar/set', CONFIRMED)).value, { outcome: 'restart-required', installed: true });
  ctx.dispose();
  fresh.ctx.dispose();
});

test('what the manager says it applied is believed as far as the running composition shows it: a selection that mounts nothing is not-confirmed and the status stays pending, and a switching off that leaves the grammar standing is not-confirmed, neither told as done', async () => {
  const bundle = enabled => [{ name: JAVASCRIPT.bundle, version: JAVASCRIPT.version, availability: 'profile', enabled, installed: true, rows: [], overrides: [] }];
  const on = mountHost({ build: host => fakeManager(host, { listed: bundle(false), mounts: false }) });
  assert.deepEqual((await owner(on.handler, 'grammar/set', { group: 'javascript', enabled: true })).value, { outcome: 'not-confirmed' });
  assert.deepEqual(await statusOf(on.handler), { id: 'javascript', selected: true, state: 'pending' });
  on.ctx.dispose();

  const off = mountHost({ build: host => fakeManager(host, { listed: bundle(true), mounts: false }) });
  off.ctx.provide(JAVASCRIPT.service, fixtureProvider({ [JS_ASSET]: javascriptBytes() }));
  await off.grammars.settled('javascript');
  assert.deepEqual(await statusOf(off.handler), { id: 'javascript', selected: true, state: 'ready' });
  assert.deepEqual((await owner(off.handler, 'grammar/set', { group: 'javascript', enabled: false })).value, { outcome: 'not-confirmed' });
  assert.equal(off.grammars.port.supports('.js'), true, 'the grammar still stands');
  off.ctx.dispose();
});

test('a bundle that is selected and mounted but whose grammar fails is told apart from one that is only saved: the answer and the status name the reason and the asset, the selection is not undone, and the manager is asked once', async () => {
  const broken = () => fixtureProvider({ [JS_ASSET]: new TextEncoder().encode('not a wasm module') });
  const listed = [{ name: JAVASCRIPT.bundle, version: JAVASCRIPT.version, availability: 'profile', enabled: false, installed: true, rows: [], overrides: [] }];
  const { ctx, handler, manager } = mountHost({ build: host => fakeManager(host, { listed, provider: broken }) });
  const lines = [];
  const realError = console.error;
  console.error = (...args) => { lines.push(args.map(String).join(' ')); };
  try {
    assert.deepEqual(await owner(handler, 'grammar/set', { group: 'javascript', enabled: true }), { ok: true, value: { outcome: 'asset-failed', reason: 'asset-invalid', asset: JS_ASSET } });
  } finally {
    console.error = realError;
  }
  assert.equal(manager.listed[0].enabled, true, 'nothing is undone');
  assert.deepEqual(operations(manager), [['select', JAVASCRIPT.bundle, true]]);
  assert.deepEqual(await statusOf(handler), { id: 'javascript', selected: true, state: 'failed', reason: 'asset-invalid', asset: JS_ASSET });
  assert.equal(lines.length, 1);
  ctx.dispose();
});

const installed = (enabled, rows = []) => [{ name: JAVASCRIPT.bundle, version: JAVASCRIPT.version, availability: 'profile', enabled, installed: true, rows, overrides: [] }];
const ROW = { rowId: 'session-watcher-grammar-javascript', moduleName: JAVASCRIPT.bundle, entryId: 'entry-javascript' };
const ENTRY = { entryId: 'entry-javascript', moduleName: JAVASCRIPT.bundle, enabled: true, fiberPhase: 'active' };
const BROKEN = () => fixtureProvider({ [JS_ASSET]: new TextEncoder().encode('not a wasm module') });
const quietly = async (run) => {
  const realError = console.error;
  console.error = () => {};
  try { return await run(); } finally { console.error = realError; }
};

test('the status carries what the manager has saved as the group\'s selection and the running composition\'s own reading beside it, so that a selection whose grammar is loading, failed or not running is still selected, and a selection saved off while the grammar still runs is not selected and still reads as running', async () => {
  const states = async (build, mutate = async () => {}) => {
    const { ctx, handler, grammars } = mountHost({ build });
    await mutate({ ctx, grammars });
    const status = await statusOf(handler);
    ctx.dispose();
    return status;
  };
  const running = { listed: installed(true) };
  assert.deepEqual(await states(host => fakeManager(host, { ...running, mounts: false })), { id: 'javascript', selected: true, state: 'pending' }, 'saved on and nothing runs');
  assert.deepEqual(await states(host => fakeManager(host, running), ({ ctx, grammars }) => { ctx.provide(JAVASCRIPT.service, fixtureProvider({ [JS_ASSET]: javascriptBytes() })); return grammars.settled('javascript'); }), { id: 'javascript', selected: true, state: 'ready' });
  const held = fixtureProvider({ [JS_ASSET]: javascriptBytes() });
  held.hold();
  assert.deepEqual(await states(host => fakeManager(host, running), ({ ctx }) => ctx.provide(JAVASCRIPT.service, held)), { id: 'javascript', selected: true, state: 'loading' }, 'validating is not ready');
  held.release();
  assert.deepEqual(await quietly(() => states(host => fakeManager(host, running), ({ ctx, grammars }) => { ctx.provide(JAVASCRIPT.service, BROKEN()); return grammars.settled('javascript'); })), { id: 'javascript', selected: true, state: 'failed', reason: 'asset-invalid', asset: JS_ASSET });

  // Saved off while the group still runs: whatever it reads as is still what runs.
  const off = { listed: installed(false) };
  assert.deepEqual(await states(host => fakeManager(host, off), ({ ctx, grammars }) => { ctx.provide(JAVASCRIPT.service, fixtureProvider({ [JS_ASSET]: javascriptBytes() })); return grammars.settled('javascript'); }), { id: 'javascript', selected: false, state: 'ready' });
  assert.deepEqual(await quietly(() => states(host => fakeManager(host, off), ({ ctx, grammars }) => { ctx.provide(JAVASCRIPT.service, BROKEN()); return grammars.settled('javascript'); })), { id: 'javascript', selected: false, state: 'failed', reason: 'asset-invalid', asset: JS_ASSET });
  assert.deepEqual(await states(host => fakeManager(host, off)), { id: 'javascript', selected: false, state: 'disabled' });
});

test('a selected bundle whose declared Loader entry is enabled and has failed or has no running fiber is told as a plugin that did not start, on a status read that needs no earlier answer, while every other reading of a selection that mounts nothing stays pending: no entry of the bundle listed, the entry disabled, loading, pending a dependency or active, another bundle\'s entry failed, and an inventory that cannot be read', async () => {
  const readOf = async (entries, { rows = [ROW], listPlugins } = {}) => {
    const { ctx, handler } = mountHost({ build: host => ({ ...fakeManager(host, { listed: installed(true, rows), mounts: false, plugins: () => entries }), ...listPlugins === undefined ? {} : { listPlugins } }) });
    const status = await statusOf(handler);
    ctx.dispose();
    return status;
  };
  const failed = { id: 'javascript', selected: true, state: 'plugin-failed' };
  const pending = { id: 'javascript', selected: true, state: 'pending' };
  assert.deepEqual(await readOf([{ ...ENTRY, fiberPhase: 'failed', diagnostic: 'Cannot find module /private/path/index.js' }]), failed, 'a fiber that failed');
  assert.deepEqual(await readOf([{ ...ENTRY, fiberPhase: null }]), failed, 'an entry the Loader holds with no fiber, which is what a failed import leaves');
  assert.equal(JSON.stringify(await readOf([{ ...ENTRY, fiberPhase: 'failed', diagnostic: '/private/path' }])).includes('private'), false, 'nothing of the diagnostic is told');
  for (const [what, entries, options] of [
    ['no entry of the bundle is listed', [], undefined],
    ['a row with no live entry', [{ ...ENTRY, fiberPhase: null }], { rows: [{ ...ROW, entryId: undefined }] }],
    ['the entry is disabled', [{ ...ENTRY, enabled: false, fiberPhase: null }], undefined],
    ['the entry is loading', [{ ...ENTRY, fiberPhase: 'loading' }], undefined],
    ['the entry waits for a service', [{ ...ENTRY, fiberPhase: 'pending' }], undefined],
    ['the entry is active', [{ ...ENTRY, fiberPhase: 'active' }], undefined],
    ['the entry is being unloaded', [{ ...ENTRY, fiberPhase: 'unloading' }], undefined],
    ['another entry failed', [{ ...ENTRY, entryId: 'entry-other', fiberPhase: 'failed' }], undefined],
    ['the inventory cannot be read', [], { listPlugins: async () => { throw new Error('the loader is gone'); } }],
  ]) assert.deepEqual(await readOf(entries, options), pending, what);
});

test('a failed entry is this bundle\'s only as the declared entry id and module name together: the same entry id held by another module, whether its fiber failed or has none, is no evidence of the bundle\'s own, nor is a declared row that names no module, and the status stays pending', async () => {
  const readOf = async (entries, rows) => {
    const { ctx, handler } = mountHost({ build: host => fakeManager(host, { listed: installed(true, rows), mounts: false, plugins: () => entries }) });
    const status = await statusOf(handler);
    ctx.dispose();
    return status;
  };
  const pending = { id: 'javascript', selected: true, state: 'pending' };
  for (const fiberPhase of ['failed', null]) {
    assert.deepEqual(await readOf([{ ...ENTRY, moduleName: '@other/inserted-module', fiberPhase }], [ROW]), pending, `another module under the declared entry id, fiber ${fiberPhase}`);
    assert.deepEqual(await readOf([{ ...ENTRY, fiberPhase }], [{ ...ROW, moduleName: undefined }]), pending, `a declared row that names no module, fiber ${fiberPhase}`);
  }
  // The pair as the floor DSH's Plugin Manager answers it: the live entry id stands for the declared row id, and the module is the one the declaration names.
  assert.deepEqual(await readOf([{ ...ENTRY, moduleName: '@other/inserted-module', fiberPhase: 'failed' }, { ...ENTRY, fiberPhase: 'failed' }], [ROW]), { id: 'javascript', selected: true, state: 'plugin-failed' }, 'the matching pair still counts beside a stranger');
});

test('a first confirmation whose bundle then fails to start is told as the manager says it failed, nothing of its diagnostic reaches the answer, the selection stays saved, and the status read afterwards says the plugin did not start, until the owner switches it off', async () => {
  const entries = [{ ...ENTRY, fiberPhase: 'failed', diagnostic: 'Error: boom at /private/path/index.js:1' }];
  const { ctx, handler, manager } = mountHost({
    build: (host) => {
      const base = fakeManager(host, { plugins: () => entries, mounts: false });
      const select = base.setBundleEnabled.bind(base);
      // The manager's answer where HMR reloads the profile and a required entry fails to start, with the selection already written.
      return { ...base, setBundleEnabled: async (name, enabled) => { await select(name, enabled); return enabled ? { application: 'failed', error: { code: 'operation-error', diagnostic: 'boom at /private/path' } } : { application: 'applied' }; } };
    },
  });
  const reply = await owner(handler, 'grammar/set', CONFIRMED);
  assert.deepEqual(reply, { ok: true, value: { outcome: 'failed', reason: 'failed', installed: true } });
  assert.equal(JSON.stringify(reply).includes('private'), false);
  manager.listed[0].rows = [ROW];
  assert.deepEqual(await statusOf(handler), { id: 'javascript', selected: true, state: 'plugin-failed' });
  assert.deepEqual((await owner(handler, 'grammar/set', { group: 'javascript', enabled: false })).value, { outcome: 'disabled' });
  entries.length = 0;
  assert.deepEqual(await statusOf(handler), { id: 'javascript', selected: false, state: 'disabled' });
  ctx.dispose();
});

test('a switch that cannot act says why and acts on nothing: no plugin manager, an inventory that cannot be read and a bundle the manager lists but cannot read are unavailable, one change runs at a time, and a failure of the switch is one log line and an answer that tells none of it', async (t) => {
  const none = mountHost();
  assert.deepEqual(await statusOf(none.handler), { id: 'javascript', state: 'unavailable' });
  assert.deepEqual((await owner(none.handler, 'grammar/set', CONFIRMED)).value, { outcome: 'unavailable' });
  none.ctx.dispose();

  const unreadable = mountHost({ build: () => ({ listBundles: async () => { throw new Error('the inventory is gone'); } }) });
  assert.deepEqual(await statusOf(unreadable.handler), { id: 'javascript', state: 'unavailable', reason: 'unreadable' });
  assert.deepEqual((await owner(unreadable.handler, 'grammar/set', { group: 'javascript', enabled: true })).value, { outcome: 'unavailable' });
  unreadable.ctx.dispose();

  const listed = [{ name: JAVASCRIPT.bundle, version: JAVASCRIPT.version, availability: 'missing', enabled: true, installed: true, rows: [], overrides: [] }];
  const damaged = mountHost({ build: host => fakeManager(host, { listed }) });
  assert.deepEqual(await statusOf(damaged.handler), { id: 'javascript', state: 'unavailable', reason: 'damaged' });
  assert.deepEqual((await owner(damaged.handler, 'grammar/set', { group: 'javascript', enabled: false })).value, { outcome: 'unavailable' });
  assert.deepEqual(operations(damaged.manager), [], 'nothing is selected over a damaged bundle');
  damaged.ctx.dispose();

  // Not installed, a switching off has nothing to switch.
  const bare = mountHost({ build: fakeManager });
  assert.deepEqual((await owner(bare.handler, 'grammar/set', { group: 'javascript', enabled: false })).value, { outcome: 'unavailable' });
  bare.ctx.dispose();

  // One change at a time: a second request while the install runs is answered busy and reaches no manager, and the guard is released afterwards.
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const guarded = mountHost({ build: host => fakeManager(host, { install: async () => { await gate; return { application: 'applied' }; } }) });
  const first = owner(guarded.handler, 'grammar/set', CONFIRMED);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual((await owner(guarded.handler, 'grammar/set', CONFIRMED)).value, { outcome: 'busy' });
  release();
  assert.equal((await first).value.outcome, 'enabled');
  assert.deepEqual((await owner(guarded.handler, 'grammar/set', { group: 'javascript', enabled: false })).value, { outcome: 'disabled' });
  guarded.ctx.dispose();

  // A fault of the switch itself.
  const lines = [];
  t.mock.method(console, 'error', (...args) => { lines.push(args.map(String).join(' ')); });
  const faulty = mountHost({ build: () => ({ listBundles: async () => [{ get name() { throw new Error('/private/path fault'); } }] }) });
  const reply = await owner(faulty.handler, 'grammar/status', {});
  assert.deepEqual(reply, { ok: false, error: { code: 'grammar_switch_failed', message: 'The grammar bundle switch failed. See the host log.', details: {} } });
  assert.deepEqual(lines, ['[dsh-host] grammar_switch_failed: /private/path fault']);
  faulty.ctx.dispose();
});

// The packages the owner may be offered, as the bundles' own manifests name them.
const OFFERED = {
  javascript: { name: '@nomadop/session-watcher-dsh-grammar-javascript', version: '0.1.0' },
  typescript: { name: '@nomadop/session-watcher-dsh-grammar-typescript', version: '0.1.0' },
  python: { name: '@nomadop/session-watcher-dsh-grammar-python', version: '0.1.0' },
};

test('every group is offered at the package and version of its own bundle, and the owner\'s confirmation of one installs and selects that bundle alone: the other groups stay not installed with their grammars not standing, switching one off leaves the others, and the group of two grammar files is ready only once both validated', async () => {
  const { ctx, handler, manager, grammars } = mountHost({ build: fakeManager });
  for (const [id, install] of Object.entries(OFFERED)) assert.deepEqual(await statusOf(handler, id), { id, state: 'not-installed', install }, id);
  const confirm = id => owner(handler, 'grammar/set', { group: id, enabled: true, confirmInstall: true, version: OFFERED[id].version });
  // The version that was shown for another group is no confirmation of this one's.
  assert.deepEqual((await owner(handler, 'grammar/set', { group: 'typescript', enabled: true, confirmInstall: true, version: '9.9.9' })).value, { outcome: 'install-confirmation-required' });
  assert.deepEqual(operations(manager), []);

  assert.deepEqual((await confirm('typescript')).value, { outcome: 'enabled', installed: true });
  assert.deepEqual(operations(manager), [['install', `${OFFERED.typescript.name}@${OFFERED.typescript.version}`, { enabled: false, saveExact: true }], ['select', OFFERED.typescript.name, true]]);
  assert.deepEqual(await statusOf(handler, 'typescript'), { id: 'typescript', selected: true, state: 'ready' });
  assert.deepEqual(['.ts', '.mts', '.tsx'].map(ext => grammars.port.supports(ext)), [true, true, true]);
  assert.deepEqual(['.js', '.jsx', '.py'].map(ext => grammars.port.supports(ext)), [false, false, false], 'no other grammar stands');
  for (const id of ['javascript', 'python']) assert.deepEqual(await statusOf(handler, id), { id, state: 'not-installed', install: OFFERED[id] }, `${id} is untouched`);

  assert.deepEqual((await confirm('python')).value, { outcome: 'enabled', installed: true });
  assert.deepEqual(operations(manager).slice(2), [['install', `${OFFERED.python.name}@${OFFERED.python.version}`, { enabled: false, saveExact: true }], ['select', OFFERED.python.name, true]]);
  assert.equal(grammars.port.supports('.py'), true);

  assert.deepEqual((await owner(handler, 'grammar/set', { group: 'typescript', enabled: false })).value, { outcome: 'disabled' });
  assert.deepEqual(['.ts', '.tsx', '.py'].map(ext => grammars.port.supports(ext)), [false, false, true], 'switching one group off leaves the other');
  assert.deepEqual(await statusOf(handler, 'typescript'), { id: 'typescript', selected: false, state: 'disabled' });
  assert.equal(manager.listed.length, 2, 'both packages stay installed');
  ctx.dispose();
});

test('a TSX grammar file that is no grammar fails its whole group and is named, the selection stays saved, the status says which file, and a group selected beside it is ready regardless', async (t) => {
  t.mock.method(console, 'error', () => {});
  const provider = group => (group.id === 'typescript' ? fixtureProvider({ [TS_ASSET]: fixtureBytes(TS_ASSET), [TSX_ASSET]: new TextEncoder().encode('not a wasm module') }) : groupProvider(group));
  const { ctx, handler, manager, grammars } = mountHost({ build: host => fakeManager(host, { provider }) });
  const confirm = id => owner(handler, 'grammar/set', { group: id, enabled: true, confirmInstall: true, version: OFFERED[id].version });
  assert.deepEqual((await confirm('typescript')).value, { outcome: 'asset-failed', reason: 'asset-invalid', asset: TSX_ASSET, installed: true });
  assert.deepEqual((await confirm('python')).value, { outcome: 'enabled', installed: true });
  assert.deepEqual(await statusOf(handler, 'typescript'), { id: 'typescript', selected: true, state: 'failed', reason: 'asset-invalid', asset: TSX_ASSET });
  assert.deepEqual(await statusOf(handler, 'python'), { id: 'python', selected: true, state: 'ready' });
  assert.deepEqual(['.ts', '.mts', '.tsx'].map(ext => grammars.port.supports(ext)), [false, false, false], 'the TypeScript file that validated is not used alone');
  assert.equal(grammars.port.supports('.py'), true);
  assert.equal(manager.listed.find(each => each.name === OFFERED.typescript.name).enabled, true, 'nothing is undone');
  ctx.dispose();
});
