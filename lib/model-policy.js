// lib/model-policy.js — the sole owner of model-derived measurement policy.
// One lookup composes a model's CTP, context capacity, pricing and configured idle window. The cache declaration selects both the price and the idle window, but only pricing has a default lifetime. The tables stay in constants.js; this module returns detached policy values.

import {
  C_RATIO_TABLE, DEFAULT_C_RATIO, DEFAULT_CACHE_TTL, SHORT_CACHE_TTL, LONG_CACHE_TTL, PROMPT_CACHE_IDLE_TTL_TABLE,
  CONTEXT_WINDOW_TABLE, DEFAULT_CONTEXT_WINDOW,
  CTP_TABLE, DEFAULT_CTP,
  MODEL_PRICING_PRESETS,
} from './constants.js';

// The CTP calibration generation. Every entry and the fallback carry it, so a stored measurement records
// which calibration produced it and a consumer never supplies a version of its own. Bump it when a
// CTP_TABLE row is added or its numbers change, so an older persisted snapshot stays attributable to the numbers it
// was measured under.
const CTP_VERSION = 2;

// A vendor-prefixed id names the same tokenizer as the bare one, so a row's pattern may match anywhere
// in the id. An uncalibrated model falls back to DEFAULT_CTP, the conservative middle ground between the
// calibrated providers.
function ctpFor(modelId) {
  const id = String(modelId || '');
  const ctp = CTP_TABLE.find(row => row.match.test(id)) ?? DEFAULT_CTP;
  return { ascii: ctp.ascii, cjk: ctp.cjk, version: CTP_VERSION };
}

// C_m/C_h = cache-write price ÷ cache-read price, for the model AND the prompt-cache lifetime the host
// declared. A scalar row states one price for every cache lifetime, so the lifetime plays no part; a
// keyed row answers the declared lifetime where it prices one, and DEFAULT_CACHE_TTL otherwise. The
// keyed lookup reads own properties only, so a declaration naming an inherited Object member is a
// lifetime the row prices no write under. That single fallback is the whole undeclared path too, which
// is what lets the harness report a declaration verbatim and name no price of its own. A model no row
// matches gets DEFAULT_C_RATIO, never zero — a zero ratio would collapse every ratio-fed landmark.
// The source is `table` for any row, a family catch-all included, and `default` for the fallback, so a
// reader can tell a measurement built on a looked-up price from one built on a stand-in.
function cRatioFor(modelId, ttl) {
  const hit = C_RATIO_TABLE.find(r => r.match.test(modelId));
  if (!hit) return { cRatio: DEFAULT_C_RATIO, cRatioSource: 'default' };
  if (typeof hit.ratio === 'number') return { cRatio: hit.ratio, cRatioSource: 'table' };
  return { cRatio: Object.hasOwn(hit.ratio, ttl) ? hit.ratio[ttl] : hit.ratio[DEFAULT_CACHE_TTL], cRatioSource: 'table' };
}

function promptCacheIdleTtlMsFor(modelId, ttl) {
  const tier = ttl === SHORT_CACHE_TTL ? 'short' : ttl === LONG_CACHE_TTL ? 'long' : null;
  if (tier === null || typeof modelId !== 'string' || modelId.trim() === '') return null;
  // search starts at zero and preserves lastIndex even for global or sticky rules.
  const windows = PROMPT_CACHE_IDLE_TTL_TABLE.find(row => modelId.search(row.match) !== -1)?.ttlMs;
  const ms = windows && Object.hasOwn(windows, tier) ? windows[tier] : null;
  return Number.isFinite(ms) && ms > 0 ? ms : null;
}

function contextCapacityFor(modelId) {
  const hit = CONTEXT_WINDOW_TABLE.find(r => r.match.test(modelId));
  return hit ? hit.window : DEFAULT_CONTEXT_WINDOW;
}

// Model-default prices are absent from the preset table: a preset is chosen by the operator and saved,
// so the default policy reports the presets it can choose from and no per-model price of its own.
function pricingFor() {
  return {
    readPrice: null,
    writePrice: null,
    presets: MODEL_PRICING_PRESETS.map(preset => ({ ...preset })),
  };
}

// The default policy for a model identity under one prompt-cache lifetime. Each call returns detached
// values so runtime overrides cannot change the tables or another consumer's policy. Absent identity
// resolves the fallback policy; an absent or unpriced lifetime resolves through the fallback inside
// `cRatioFor`, so a declared lifetime is passed on as the host stated it and substituted nowhere else.
// `pricing` is an own enumerable getter; reading it creates detached pricing data, including preset
// entries. Spreading or serializing a policy reads that getter.
export function modelPolicyFor(modelId, ttl) {
  const id = String(modelId ?? '');
  return {
    ctp: ctpFor(id),
    ...cRatioFor(id, ttl),
    contextCapacity: contextCapacityFor(id),
    promptCacheIdleTtlMs: promptCacheIdleTtlMsFor(modelId, ttl),
    get pricing() { return pricingFor(); },
  };
}
