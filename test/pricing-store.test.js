// test/pricing-store.test.js
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { initStore, closeStoreGlobal, getStore } from '../lib/store.js';
import { modelPolicyFor } from '../lib/model-policy.js';

let dir;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sw-pricing-'));
  initStore(join(dir, 'test.sqlite'));
});
afterEach(() => {
  closeStoreGlobal();
  rmSync(dir, { recursive: true, force: true });
});

test('loadPricingOverride returns null when nothing saved', async () => {
  const { loadPricingOverride } = await import('../lib/pricing-store.js');
  assert.equal(loadPricingOverride('claude-sonnet-4'), null);
});

test('savePricingOverride + loadPricingOverride roundtrip', async () => {
  const { savePricingOverride, loadPricingOverride } = await import('../lib/pricing-store.js');
  const result = savePricingOverride('claude-sonnet-4', { readPrice: 3, writePrice: 15 });
  assert.equal(result.ratio, 5);
  assert.equal(result.readPrice, 3);
  const loaded = loadPricingOverride('claude-sonnet-4');
  assert.equal(loaded.ratio, 5);
  assert.ok(loaded.savedAt);
});

test('savePricingOverride rejects invalid input', async () => {
  const { savePricingOverride } = await import('../lib/pricing-store.js');
  assert.throws(() => savePricingOverride('m', { readPrice: 0, writePrice: 3 }), /> 0/);
  assert.throws(() => savePricingOverride('m', { readPrice: 3, writePrice: -1 }), /> 0/);
  assert.throws(() => savePricingOverride('m', { readPrice: Infinity, writePrice: 3 }), /finite/);
  assert.throws(() => savePricingOverride('m', { readPrice: 3, writePrice: 0.3 }), />= 1/);
});

test('deletePricingOverride removes saved config', async () => {
  const { savePricingOverride, deletePricingOverride, loadPricingOverride } = await import('../lib/pricing-store.js');
  savePricingOverride('opus', { readPrice: 15, writePrice: 75 });
  deletePricingOverride('opus');
  assert.equal(loadPricingOverride('opus'), null);
});

test('savePricingOverride stores presetId', async () => {
  const { savePricingOverride, loadPricingOverride } = await import('../lib/pricing-store.js');
  savePricingOverride('opus', { readPrice: 15, writePrice: 75, presetId: 'opus-4' });
  assert.equal(loadPricingOverride('opus').presetId, 'opus-4');
});

test('sanitizePresetId keeps a short non-empty string and answers null for anything else', async () => {
  const { sanitizePresetId, PRESET_ID_MAX_CHARS } = await import('../lib/pricing-store.js');
  const longest = 'p'.repeat(PRESET_ID_MAX_CHARS);
  assert.equal(sanitizePresetId('deepseek-v3'), 'deepseek-v3');
  assert.equal(sanitizePresetId(longest), longest);
  assert.equal(sanitizePresetId(longest + 'p'), null);
  assert.equal(sanitizePresetId(''), null);
  assert.equal(sanitizePresetId(undefined), null);
  assert.equal(sanitizePresetId(null), null);
  assert.equal(sanitizePresetId(42), null);
  assert.equal(sanitizePresetId({ id: 'x' }), null);
});

// ── The effective policy ─────────────────────────────────────────────────────
// `effectiveModelPolicyFor` is `modelPolicyFor` under the user's saved value for the model it is asked about: the
// one resolution both hosts' compositions bind, read from the Store at each call.

const without = ({ cRatio, cRatioSource, ...rest }) => rest;

test('effectiveModelPolicyFor answers the table policy and its ratio source when nothing is saved', async () => {
  const { effectiveModelPolicyFor } = await import('../lib/pricing-store.js');
  for (const modelId of ['claude-opus-4-8', 'a-model-nobody-has-heard-of', '', null, undefined]) {
    const plain = modelPolicyFor(modelId, '1h');
    const effective = effectiveModelPolicyFor(modelId, '1h');
    assert.equal(effective.cRatio, plain.cRatio, String(modelId));
    assert.equal(effective.cRatioSource, plain.cRatioSource, String(modelId));
    assert.deepEqual(without(effective), without(plain), String(modelId));
  }
});

test('effectiveModelPolicyFor replaces the ratio with the saved one, names it saved and changes nothing else', async () => {
  const { effectiveModelPolicyFor, savePricingOverride } = await import('../lib/pricing-store.js');
  const saved = savePricingOverride('claude-opus-4-8', { readPrice: 1, writePrice: 7 });
  const effective = effectiveModelPolicyFor('claude-opus-4-8', '5m');
  assert.equal(effective.cRatio, saved.ratio);
  assert.equal(effective.cRatioSource, 'saved');
  assert.deepEqual(without(effective), without(modelPolicyFor('claude-opus-4-8', '5m')));
});

test('effectiveModelPolicyFor applies a saved value to the model it was saved under and to no other', async () => {
  const { effectiveModelPolicyFor, savePricingOverride } = await import('../lib/pricing-store.js');
  savePricingOverride('claude-opus-4-8', { readPrice: 1, writePrice: 7 });
  assert.equal(effectiveModelPolicyFor('claude-opus-4-8').cRatioSource, 'saved');
  for (const other of ['claude-sonnet-4-6', 'a-model-nobody-has-heard-of', '', null, undefined]) {
    const effective = effectiveModelPolicyFor(other);
    assert.equal(effective.cRatioSource, modelPolicyFor(other).cRatioSource, String(other));
    assert.equal(effective.cRatio, modelPolicyFor(other).cRatio, String(other));
  }
});

test('effectiveModelPolicyFor applies a saved value at every cache lifetime', async () => {
  const { effectiveModelPolicyFor, savePricingOverride } = await import('../lib/pricing-store.js');
  const saved = savePricingOverride('claude-opus-4-8', { readPrice: 1, writePrice: 7 });
  assert.notEqual(modelPolicyFor('claude-opus-4-8', '5m').cRatio, modelPolicyFor('claude-opus-4-8', '1h').cRatio,
    'the table prices the two lifetimes apart, or the case discriminates nothing');
  for (const ttl of ['5m', '1h', 'bogus', null, undefined]) {
    const effective = effectiveModelPolicyFor('claude-opus-4-8', ttl);
    assert.equal(effective.cRatio, saved.ratio, String(ttl));
    assert.equal(effective.cRatioSource, 'saved', String(ttl));
  }
});

test('effectiveModelPolicyFor reads the Store at each call, so a save and a delete are seen without a rebuild', async () => {
  const { effectiveModelPolicyFor, savePricingOverride, deletePricingOverride } = await import('../lib/pricing-store.js');
  const table = modelPolicyFor('claude-opus-4-8').cRatio;
  assert.equal(effectiveModelPolicyFor('claude-opus-4-8').cRatio, table);
  savePricingOverride('claude-opus-4-8', { readPrice: 1, writePrice: 7 });
  assert.equal(effectiveModelPolicyFor('claude-opus-4-8').cRatio, 7);
  savePricingOverride('claude-opus-4-8', { readPrice: 1, writePrice: 9 });
  assert.equal(effectiveModelPolicyFor('claude-opus-4-8').cRatio, 9);
  deletePricingOverride('claude-opus-4-8');
  assert.equal(effectiveModelPolicyFor('claude-opus-4-8').cRatio, table);
  assert.equal(effectiveModelPolicyFor('claude-opus-4-8').cRatioSource, 'table');
});

test('effectiveModelPolicyFor reads the record stored under the key pricing:<model> and no other', async () => {
  const { effectiveModelPolicyFor } = await import('../lib/pricing-store.js');
  const model = 'Vendor/Model-4.8';
  const record = { readPrice: 1, writePrice: 7, ratio: 7, savedAt: '2026-01-01T00:00:00.000Z' };
  for (const key of [`pricing:${model.toLowerCase()}`, `pricing:${model} `, `pricing/${model}`, model]) {
    getStore().saveConfig(key, record);
  }
  const unsaved = effectiveModelPolicyFor(model);
  assert.equal(unsaved.cRatioSource, 'default', 'a record under any other key is no saved value of the model');
  assert.equal(unsaved.cRatio, modelPolicyFor(model).cRatio);

  getStore().saveConfig(`pricing:${model}`, record);
  const saved = effectiveModelPolicyFor(model);
  assert.equal(saved.cRatioSource, 'saved');
  assert.equal(saved.cRatio, 7);
});

test('effectiveModelPolicyFor keeps pricing a getter, saved or not, whose read hands out detached data', async () => {
  const { effectiveModelPolicyFor, savePricingOverride, deletePricingOverride } = await import('../lib/pricing-store.js');
  for (const saved of [false, true]) {
    if (saved) savePricingOverride('claude-opus-4-8', { readPrice: 1, writePrice: 7 });
    else deletePricingOverride('claude-opus-4-8');
    const effective = effectiveModelPolicyFor('claude-opus-4-8');
    const descriptor = Object.getOwnPropertyDescriptor(effective, 'pricing');
    assert.equal(typeof descriptor.get, 'function', `saved ${saved}: a getter, not the data it read once`);
    assert.equal(descriptor.enumerable, true);
    assert.deepEqual(effective.pricing, modelPolicyFor('claude-opus-4-8').pricing);
    effective.pricing.presets.length = 0;
    assert.ok(effective.pricing.presets.length > 0, `saved ${saved}: each read is a fresh copy`);
  }
});

test('effectiveModelPolicyFor takes a stored record whose ratio is unusable for no saved value', async () => {
  const { effectiveModelPolicyFor } = await import('../lib/pricing-store.js');
  getStore().saveConfig('pricing:claude-opus-4-8', { readPrice: 1, writePrice: 0.5, ratio: 0.5 });
  const effective = effectiveModelPolicyFor('claude-opus-4-8');
  assert.equal(effective.cRatioSource, 'table');
  assert.equal(effective.cRatio, modelPolicyFor('claude-opus-4-8').cRatio);
});

test('effectiveModelPolicyFor answers the table policy for a process whose Store is not initialised', async () => {
  const { effectiveModelPolicyFor } = await import('../lib/pricing-store.js');
  closeStoreGlobal();
  const effective = effectiveModelPolicyFor('claude-opus-4-8');
  assert.equal(effective.cRatioSource, 'table');
  assert.equal(effective.cRatio, modelPolicyFor('claude-opus-4-8').cRatio);
});
