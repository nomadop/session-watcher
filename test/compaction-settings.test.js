// The compaction settings form logic (`public/lib/compactionSettings.js`): the shape, the validation and the immediate one-field writes over a read/subscribe/write capability and a model-catalog capability handed in, with no DSH, Cordis or React behind them. The doubles below are the capabilities a host adapter supplies.
import test from 'node:test';
import assert from 'node:assert/strict';

import { createSettingsForm, PRESET_IDS, CADENCE_IDS } from '../public/lib/compactionSettings.js';
import { KAPPA_PRESETS } from '../lib/inner-seal/quote.js';
import { DEFAULT_WALLET_CADENCE, WALLET_CADENCES } from '../lib/wallet-cadence.js';

const ACCEPTED = Object.freeze({ showCompactionOption: false, compactionPreset: 'M2', reminderCadence: 'F100', summaryFallbackModel: null, subagentsInheritCompaction: false, bucketScoreCalibration: false, autoHandoff: false, carrierResponsesBreakpoint: false });
const BACKUP = Object.freeze({ provider: 'p-backup', model: 'm-backup' });

// A settings capability over one accepted state: `write(field, value)` answers whether the host accepted and then shows it, as `outcome` says: `accept`, `refuse` (the host says no), `reject` (it could not be asked), or `hold`, which leaves the write pending on `held` until the test answers it; a held write answered true is not shown until the test pushes it, as the host's mirror leaves a write a later one overtook.
function fakeSettings({ status = 'ready', values = ACCEPTED, writable = true } = {}) {
  let state = { status, values, writable };
  const listeners = new Set();
  const settings = {
    writes: [],
    held: [],
    outcome: 'accept',
    read: () => state,
    subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    async write(field, value) {
      settings.writes.push([field, value]);
      if (settings.outcome === 'hold') return await new Promise((resolve, reject) => { settings.held.push({ resolve, reject }); });
      if (settings.outcome === 'reject') throw new Error('the connection dropped');
      if (settings.outcome === 'refuse') return false;
      settings.push({ values: { ...state.values, [field]: value } });
      return true;
    },
    push(next) { state = { ...state, ...next }; for (const listener of [...listeners]) listener(); },
  };
  return settings;
}

const NO_MODELS = { list: async () => ({ groups: [], failures: [] }) };

test('before the host serves the settings nothing is editable and no value is made up: loading and unavailable show no values, and a ready state shows exactly what the host accepted, an unset backup model as none', async () => {
  for (const status of ['loading', 'unavailable']) {
    const settings = fakeSettings({ status, values: undefined });
    const form = createSettingsForm({ settings, models: NO_MODELS });
    assert.deepEqual(form.getSnapshot().status, status);
    assert.equal(form.getSnapshot().values, null, `${status}: no defaults are shown`);
    assert.equal(await form.set('compactionPreset', 'S3'), false, `${status}: nothing is editable`);
    assert.deepEqual(settings.writes, []);
  }
  // The host omits a field whose value is unset; a backup model unset reads as none and the breakpoint switch as off.
  const { summaryFallbackModel, carrierResponsesBreakpoint, ...omitted } = ACCEPTED;
  const ready = createSettingsForm({ settings: fakeSettings({ values: omitted }), models: NO_MODELS });
  assert.deepEqual(ready.getSnapshot().values, ACCEPTED);
  assert.deepEqual([summaryFallbackModel, carrierResponsesBreakpoint], [null, false]);
  assert.deepEqual(PRESET_IDS, ['E2', 'W2', 'M2', 'S3', 'X3']);
  assert.deepEqual(PRESET_IDS, Object.keys(KAPPA_PRESETS), 'the form offers exactly the presets the host prices a quote under, in their order');
  assert.deepEqual(CADENCE_IDS, Object.keys(WALLET_CADENCES), 'the form offers exactly the cadences `lib/` holds, in their order');
  assert.equal(ACCEPTED.reminderCadence, DEFAULT_WALLET_CADENCE);
});

test('the reminder cadence is a setting of its own: a cadence id is written as that one field, a value the table does not hold is refused, and the compaction policy is not touched', async () => {
  const settings = fakeSettings();
  const form = createSettingsForm({ settings, models: NO_MODELS });
  for (const value of ['M2', 'F300', 'f200', '', 2, null]) assert.equal(await form.set('reminderCadence', value), false, String(value));
  assert.equal(await form.set('reminderCadence', 'F200'), true);
  assert.deepEqual(settings.writes, [['reminderCadence', 'F200']]);
  assert.deepEqual(form.getSnapshot().values, { ...ACCEPTED, reminderCadence: 'F200' });
});

test('a choice is written at once, that field alone: a value the field cannot hold, the value already shown and a read-only document write nothing', async () => {
  const settings = fakeSettings();
  const form = createSettingsForm({ settings, models: NO_MODELS });
  for (const [field, value] of [['compactionPreset', 'Z9'], ['compactionPreset', 'S3 '], ['showCompactionOption', 'yes'], ['bucketScoreCalibration', 1], ['autoHandoff', 'on'], ['carrierResponsesBreakpoint', 1], ['summaryFallbackModel', { provider: 'p' }], ['summaryFallbackModel', { provider: '', model: 'm' }], ['nonsense', true], ['compactionPreset', 'M2'], ['autoHandoff', false]]) {
    assert.equal(await form.set(field, value), false, `${field} ${JSON.stringify(value)}`);
  }
  assert.deepEqual(settings.writes, []);
  assert.equal(await form.set('summaryFallbackModel', BACKUP), true);
  assert.deepEqual(settings.writes, [['summaryFallbackModel', BACKUP]]);

  const readOnly = fakeSettings({ writable: false });
  assert.equal(await createSettingsForm({ settings: readOnly, models: NO_MODELS }).set('compactionPreset', 'S3'), false);
  assert.deepEqual(readOnly.writes, []);
});

test('while a write is pending its field shows the chosen value and is the one listed as saving: it takes no second choice, another field is written meanwhile, and an accepted value stays shown until every write has ended, though the mirror does not show it yet', async () => {
  const settings = fakeSettings();
  settings.outcome = 'hold';
  const form = createSettingsForm({ settings, models: NO_MODELS });
  const seen = [];
  form.subscribe(() => { seen.push(form.getSnapshot().saving); });

  const first = form.set('compactionPreset', 'W2');
  assert.deepEqual(form.getSnapshot().saving, ['compactionPreset']);
  assert.equal(form.getSnapshot().values.compactionPreset, 'W2', 'shown before the host has answered');
  assert.equal(await form.set('compactionPreset', 'S3'), false, 'held while it is written');
  const second = form.set('autoHandoff', true);
  assert.deepEqual(form.getSnapshot().saving, ['compactionPreset', 'autoHandoff']);
  assert.deepEqual(settings.writes, [['compactionPreset', 'W2'], ['autoHandoff', true]]);

  settings.held[0].resolve(true);
  assert.equal(await first, true);
  assert.deepEqual(form.getSnapshot().saving, ['autoHandoff']);
  assert.equal(form.getSnapshot().values.compactionPreset, 'W2', 'no flash of the old value while a later write is out');

  settings.push({ values: { ...ACCEPTED, compactionPreset: 'W2', autoHandoff: true } });
  settings.held[1].resolve(true);
  assert.equal(await second, true);
  assert.deepEqual(form.getSnapshot().saving, []);
  assert.deepEqual(form.getSnapshot().values, { ...ACCEPTED, compactionPreset: 'W2', autoHandoff: true });
  assert.deepEqual(seen.at(-1), []);

  // With every write ended the mirror is what shows.
  settings.push({ values: ACCEPTED });
  assert.deepEqual(form.getSnapshot().values, ACCEPTED);
});

test('a refused or failed write returns its field to what the host accepted and lists it as failed; the next choice of that field, leaving the page and a connection that begins again clear the mark', async () => {
  for (const outcome of ['refuse', 'reject']) {
    const settings = fakeSettings();
    const form = createSettingsForm({ settings, models: NO_MODELS });
    const fail = async () => {
      settings.outcome = outcome;
      assert.equal(await form.set('subagentsInheritCompaction', true), false, outcome);
      settings.outcome = 'accept';
      const failed = form.getSnapshot();
      assert.deepEqual([failed.failed, failed.saving], [['subagentsInheritCompaction'], []], outcome);
      assert.equal(failed.values.subagentsInheritCompaction, false, `${outcome}: back to the accepted value`);
    };
    await fail();
    await form.set('showCompactionOption', true);
    assert.deepEqual(form.getSnapshot().failed, ['subagentsInheritCompaction'], `${outcome}: another field's write leaves it`);
    await form.set('subagentsInheritCompaction', true);
    assert.deepEqual(form.getSnapshot().failed, [], `${outcome}: a new choice clears it`);
    await form.set('subagentsInheritCompaction', false);
    for (const leave of ['dismiss', 'reset']) {
      await fail();
      form[leave]();
      assert.deepEqual(form.getSnapshot().failed, [], `${outcome}: ${leave}`);
    }
  }
});

const CATALOG = {
  groups: [
    { id: 'p-main', name: 'Main Provider', models: [{ id: 'm-one', name: 'Model One' }, { id: 'm-two', name: 'Model Two' }] },
    { id: 'p-backup', name: 'Backup Provider', models: [{ id: 'm-backup', name: 'Backup Model' }] },
  ],
  failures: [],
};
const deferredCatalog = () => {
  const loads = [];
  return { loads, list: () => new Promise((resolve, reject) => { loads.push({ resolve, reject }); }) };
};
const tick = () => new Promise(resolve => setImmediate(resolve));

test('the model choices come from the catalog the capability lists and nothing else: idle until asked, loading, then each provider\'s models with the display names the catalog gives, and the form picks none for the user', async () => {
  const gate = deferredCatalog();
  const form = createSettingsForm({ settings: fakeSettings(), models: gate });
  assert.equal(form.getSnapshot().catalog.status, 'idle');
  const loading = form.loadModels();
  assert.equal(form.getSnapshot().catalog.status, 'loading');
  gate.loads[0].resolve(CATALOG);
  await loading;
  const { catalog, choices, values } = form.getSnapshot();
  assert.equal(catalog.status, 'ready');
  assert.deepEqual(choices.groups.map(group => [group.id, group.name, group.models.map(model => [model.provider, model.model, model.name])]), [
    ['p-main', 'Main Provider', [['p-main', 'm-one', 'Model One'], ['p-main', 'm-two', 'Model Two']]],
    ['p-backup', 'Backup Provider', [['p-backup', 'm-backup', 'Backup Model']]],
  ]);
  assert.equal(choices.saved, null);
  assert.equal(values.summaryFallbackModel, null, 'the catalog\'s first model is not chosen for the user');
  assert.equal(new Set(choices.groups.flatMap(group => group.models.map(model => model.key))).size, 3, 'each choice has its own key');
});

test('a catalog that fails says so and can be asked again, a provider that failed does not hide the others, and a request a newer one superseded is ignored', async () => {
  const gate = deferredCatalog();
  const form = createSettingsForm({ settings: fakeSettings(), models: gate });
  const failing = form.loadModels();
  gate.loads[0].reject(new Error('the directory is unreachable'));
  await failing;
  assert.deepEqual([form.getSnapshot().catalog.status, form.getSnapshot().choices.groups], ['error', []]);
  const retry = form.loadModels();
  gate.loads[1].resolve({ groups: [CATALOG.groups[0]], failures: [{ id: 'p-down', name: 'Down Provider' }] });
  await retry;
  assert.deepEqual([form.getSnapshot().catalog.status, form.getSnapshot().catalog.partial], ['ready', ['Down Provider']]);
  assert.deepEqual(form.getSnapshot().choices.groups.map(group => group.id), ['p-main'], 'the provider that answered stays');

  const stale = form.loadModels();
  const fresh = form.loadModels();
  gate.loads[3].resolve(CATALOG);
  await fresh;
  gate.loads[2].resolve({ groups: [], failures: [] });
  await stale;
  assert.deepEqual(form.getSnapshot().choices.groups.map(group => group.id), ['p-main', 'p-backup'], 'the older answer did not replace the newer');
  // An invalidation reloads only a catalog that was asked for, and a connection reset reads it again.
  const idle = deferredCatalog();
  const untouched = createSettingsForm({ settings: fakeSettings(), models: idle });
  untouched.invalidateModels();
  assert.equal(idle.loads.length, 0, 'nothing was asked for, nothing is loaded');
  form.reset();
  assert.equal(gate.loads.length, 5, 'the asked-for catalog is read again');
});

test('a saved backup model the catalog does not list stays what the form shows, marked unavailable once the catalog has answered, and can be cleared: no other model is chosen in its place', async () => {
  const settings = fakeSettings({ values: { ...ACCEPTED, summaryFallbackModel: { provider: 'p-gone', model: 'm-gone' } } });
  const gate = deferredCatalog();
  const form = createSettingsForm({ settings, models: gate });
  assert.deepEqual(form.getSnapshot().choices.saved, { key: form.getSnapshot().choices.saved.key, provider: 'p-gone', model: 'm-gone', unavailable: false }, 'before the catalog answers the route is known, not yet unavailable');
  const loading = form.loadModels();
  gate.loads[0].resolve(CATALOG);
  await loading;
  assert.equal(form.getSnapshot().choices.saved.unavailable, true);
  assert.deepEqual(form.getSnapshot().values.summaryFallbackModel, { provider: 'p-gone', model: 'm-gone' });
  const cleared = form.set('summaryFallbackModel', null);
  assert.equal(form.getSnapshot().choices.saved, null, 'cleared');
  assert.equal(await cleared, true);
  assert.deepEqual(settings.writes, [['summaryFallbackModel', null]]);

  const listed = createSettingsForm({ settings: fakeSettings({ values: { ...ACCEPTED, summaryFallbackModel: BACKUP } }), models: { list: async () => CATALOG } });
  await listed.loadModels();
  assert.equal(listed.getSnapshot().choices.saved, null, 'a route the catalog lists is one of its choices, not an extra');
});
