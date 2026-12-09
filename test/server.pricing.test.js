// test/server.pricing.test.js
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { initStore, closeStoreGlobal, openStore, closeStore } from '../lib/store.js';
import { modelPolicyFor } from '../lib/model-policy.js';
import { loadPricingOverride, savePricingOverride } from '../lib/pricing-store.js';
import { DEFAULT_CACHE_TTL, DEFAULT_C_RATIO, LONG_CACHE_TTL, PROMPT_CACHE_IDLE_TTL_TABLE } from '../lib/constants.js';
import { createWatcherComposition } from '../server.js';
import { SessionWatcher } from '../lib/session-watcher.js';
import { createClaudeCodeSourceDriver } from '../lib/harness/claude-code/source-driver.js';
import { composeForTranscript, writeMeasuredTranscript } from './helpers/server-boot.js';
import { assistantToolUse, toolResult, topologyRoot, ts, usage, userMessage } from './helpers/transcript-fixtures.js';

let tmpDir;
beforeEach(() => {
  tmpDir = mkdtempSync(join(tmpdir(), 'sw-psrv-'));
  initStore(join(tmpDir, 'test.sqlite'));
});
afterEach(() => {
  closeStoreGlobal();
  rmSync(tmpDir, { recursive: true, force: true });
});

const statusOf = async port => (await fetch(`http://127.0.0.1:${port}/api/status`)).json();
const savePrice = (port, prices) => fetch(`http://127.0.0.1:${port}/api/pricing`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(prices),
});

// The displayed model is the LATEST MEASURED STEP's, so the fixture carries a step with that model rather
// than a field being stamped: `getCurrentModel()` is the only model read, and it answers from measurement.
async function withServer(opts, fn) {
  const composed = composeForTranscript({
    transcriptPath: writeMeasuredTranscript({
      steps: 2, model: opts.model || 'test-model', laterModel: opts.laterModel,
    }),
    sessionId: opts.sid || 'test',
    ratioOverride: opts.ratioOverride ?? null,
    cacheTtl: opts.cacheTtl,
  });
  const { server, stopTimers } = composed.handle;
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  try { await fn(port, composed.watcher); }
  finally { stopTimers(); await composed.teardown(); }
}

test('GET /api/pricing — a model no table row matches is priced by the default and says so', async () => {
  await withServer({ sid: 'g1' }, async (port) => {
    const res = await fetch(`http://127.0.0.1:${port}/api/pricing`);
    const body = await res.json();
    assert.equal(body.effective.source, 'default');
    assert.equal(body.effective.ratio, DEFAULT_C_RATIO);
    assert.equal(body.modelDefault.source, 'default');
    assert.equal(body.saved, null);
    assert.equal((await statusOf(port)).cRatioSource, 'default');
  });
});

test('GET /api/pricing — a model a table row matches is priced by the table and says so', async () => {
  await withServer({ sid: 'g2', model: 'claude-opus-4-8' }, async (port) => {
    const body = await (await fetch(`http://127.0.0.1:${port}/api/pricing`)).json();
    assert.equal(body.effective.source, 'table');
    assert.equal(body.effective.ratio, modelPolicyFor('claude-opus-4-8', DEFAULT_CACHE_TTL).cRatio);
    assert.equal(body.modelDefault.source, 'table');
    assert.equal((await statusOf(port)).cRatioSource, 'table');
  });
});

// One composition holds one declared prompt-cache TTL, and it prices the cache write for BOTH the ratio
// measurement charges and the model default this route reports: a dashboard quoting one cache lifetime's
// price beside a session measured on another would report a price nothing charged. No lifetime's magnitude
// is written here — the expectation is the policy lookup's own answer at the declared TTL, so the numbers
// stay the table's to state.
test('GET /api/pricing — the declared prompt-cache TTL prices measurement and the reported model default', async () => {
  const model = 'claude-opus-4-8';
  await withServer({ sid: 'ttl1', model, cacheTtl: '1h' }, async (port, watcher) => {
    const atDeclared = modelPolicyFor(model, '1h').cRatio;
    assert.notEqual(atDeclared, modelPolicyFor(model, DEFAULT_CACHE_TTL).cRatio,
      'this model must be priced apart on the two lifetimes, or the case discriminates nothing');
    assert.equal(watcher.getStatus().cRatio, atDeclared, 'measurement resolved the declared lifetime');
    const body = await (await fetch(`http://127.0.0.1:${port}/api/pricing`)).json();
    assert.equal(body.effective.source, 'table');
    assert.equal(body.effective.ratio, atDeclared, 'the reported default is the price measurement charged');
    assert.equal(body.ttl, '1h', 'and the lifetime a reader looks its write price up under is the declared one');
  });
});

// The lifetime to look the write price up under is the declaration where the table knows it, the table's default one
// otherwise, and the route reports it whatever the declaration is.
test('GET /api/pricing — ttl is the declared lifetime when the table knows it and the default one when it does not', async () => {
  for (const [cacheTtl, ttl] of [[LONG_CACHE_TTL, LONG_CACHE_TTL], [DEFAULT_CACHE_TTL, DEFAULT_CACHE_TTL], [null, DEFAULT_CACHE_TTL], ['10m', DEFAULT_CACHE_TTL]]) {
    await withServer({ sid: `ttl-${cacheTtl}`, cacheTtl }, async (port) => {
      const body = await (await fetch(`http://127.0.0.1:${port}/api/pricing`)).json();
      assert.equal(body.ttl, ttl, String(cacheTtl));
    });
  }
});

test('createWatcherComposition — the host declaration sets the price and expiry of a measured Claude Code session', (t) => {
  const model = 'claude-opus-4-8';
  const declared = '1h';
  const atDeclared = modelPolicyFor(model, declared).cRatio;
  assert.notEqual(atDeclared, modelPolicyFor(model, DEFAULT_CACHE_TTL).cRatio,
    'this model must be priced apart on the two lifetimes, or the case discriminates nothing');

  PROMPT_CACHE_IDLE_TTL_TABLE.unshift({ match: /^claude-opus-4-8$/, ttlMs: { short: 1_000, long: 3_000 } });
  t.after(() => PROMPT_CACHE_IDLE_TTL_TABLE.shift());
  t.mock.method(Date, 'now', () => Date.parse(ts(2)) + 2_000);
  const transcriptPath = writeMeasuredTranscript({ steps: 2, model });
  const store = openStore(join(tmpDir, 'env-ttl.sqlite'));
  const savedDeclaration = process.env.CLAUDE_CODE_PROMPT_CACHE_TTL;
  try {
    for (const [declaration, cacheTtl, cRatio] of [
      [declared, 'not_expired', atDeclared],
      ['5m', 'expired', modelPolicyFor(model, DEFAULT_CACHE_TTL).cRatio],
      [undefined, 'unknown', modelPolicyFor(model, DEFAULT_CACHE_TTL).cRatio],
    ]) {
      if (declaration === undefined) delete process.env.CLAUDE_CODE_PROMPT_CACHE_TTL;
      else process.env.CLAUDE_CODE_PROMPT_CACHE_TTL = declaration;
      const watcher = createWatcherComposition({
        sessionId: 'env-ttl', sourceLocator: transcriptPath, projectId: null, projectRoot: tmpDir,
        stateDir: join(tmpDir, 'state'), store,
      });
      watcher.applyHarnessFrame(createClaudeCodeSourceDriver({ sourceLocator: transcriptPath }).advance());
      const status = watcher.getStatus();
      assert.equal(status.cRatio, cRatio, String(declaration));
      assert.equal(status.cacheTtl, cacheTtl, String(declaration));
    }
  } finally {
    closeStore(store);
    if (savedDeclaration === undefined) delete process.env.CLAUDE_CODE_PROMPT_CACHE_TTL;
    else process.env.CLAUDE_CODE_PROMPT_CACHE_TTL = savedDeclaration;
  }
});

test('POST /api/pricing — valid → saves, effective=saved, and the status reads the new price at once', async () => {
  await withServer({ sid: 'p1' }, async (port) => {
    assert.equal((await statusOf(port)).cRatioSource, 'default', 'precondition: the model starts on the default');
    const res = await fetch(`http://127.0.0.1:${port}/api/pricing`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ readPrice: 0.30, writePrice: 3.00 })
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.effective.source, 'saved');
    assert.equal(body.effective.ratio, 10);
    assert.equal(body.saved.readPrice, 0.30);
    const status = await statusOf(port);
    assert.equal(status.cRatio, 10);
    assert.equal(status.cRatioSource, 'saved');
  });
});

test('POST /api/pricing — a policy diagnostic from the ratio refresh reaches the diagnostics sink', async (t) => {
  // The owner reads the watcher through a facade bound at composition, so the refresh is wrapped beforehand.
  const refresh = SessionWatcher.prototype.refreshReadPolicies;
  let failing = false;
  SessionWatcher.prototype.refreshReadPolicies = function () {
    const refreshed = refresh.call(this);
    if (!failing) return refreshed;
    return { ...refreshed, diagnostics: [{ scope: 'measurement', code: 'model_policy_failed', message: 'fixture' }] };
  };
  t.after(() => { SessionWatcher.prototype.refreshReadPolicies = refresh; });
  await withServer({ sid: 'p-diag' }, async (port) => {
    failing = true;
    const origError = console.error;
    const lines = [];
    t.after(() => { console.error = origError; });
    console.error = (...args) => { lines.push(args.join(' ')); };
    const res = await fetch(`http://127.0.0.1:${port}/api/pricing`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ readPrice: 0.30, writePrice: 3.00 })
    });
    console.error = origError;
    assert.equal(res.status, 200);
    assert.ok(lines.some(line => line.includes('model_policy_failed')), `saw ${JSON.stringify(lines)}`);
  });
});

test('POST /api/pricing — invalid → 400, no mutation', async () => {
  await withServer({ sid: 'p2' }, async (port) => {
    const res = await fetch(`http://127.0.0.1:${port}/api/pricing`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ readPrice: 3, writePrice: 0.3 })
    });
    assert.equal(res.status, 400);
    const get = await (await fetch(`http://127.0.0.1:${port}/api/pricing`)).json();
    assert.equal(get.saved, null);
  });
});

// `--ratio` is still parsed and handed to `createServer`, and nothing reads it: no price, no source and no
// reading carries it, with or without a saved value beside it.
test('a CLI ratio handed to createServer prices nothing and names no source', async () => {
  await withServer({ sid: 'p3', ratioOverride: 15 }, async (port) => {
    const before = await (await fetch(`http://127.0.0.1:${port}/api/pricing`)).json();
    assert.equal(before.effective.source, 'default');
    assert.equal(before.effective.ratio, DEFAULT_C_RATIO);
    const status = await statusOf(port);
    assert.equal(status.cRatio, DEFAULT_C_RATIO);
    assert.equal(status.cRatioSource, 'default');
    const res = await savePrice(port, { readPrice: 0.30, writePrice: 3.00 });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.effective.source, 'saved');
    assert.equal(body.effective.ratio, 10);
    const cleared = await (await fetch(`http://127.0.0.1:${port}/api/pricing`, { method: 'DELETE' })).json();
    assert.equal(cleared.effective.source, 'default', 'clearing the saved value reverts to the default, not to the CLI ratio');
    assert.equal((await statusOf(port)).cRatio, DEFAULT_C_RATIO);
  });
});

test('DELETE /api/pricing — clears saved, the model\'s own price is read again at once', async () => {
  await withServer({ sid: 'p4', model: 'claude-opus-4-8' }, async (port) => {
    const table = modelPolicyFor('claude-opus-4-8', DEFAULT_CACHE_TTL).cRatio;
    await savePrice(port, { readPrice: 0.30, writePrice: 3.00 });
    assert.equal((await statusOf(port)).cRatio, 10, 'precondition: the saved price is read');
    const res = await fetch(`http://127.0.0.1:${port}/api/pricing`, { method: 'DELETE' });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.saved, null);
    assert.equal(body.effective.source, 'table');
    const status = await statusOf(port);
    assert.equal(status.cRatio, table);
    assert.equal(status.cRatioSource, 'table');
  });
});

test('GET /api/pricing — includes presets array from constants', async () => {
  await withServer({ sid: 'preset1' }, async (port) => {
    const res = await fetch(`http://127.0.0.1:${port}/api/pricing`);
    const body = await res.json();
    assert.ok(Array.isArray(body.presets));
    // Each preset has id, label, readPrice, writePrice
    for (const p of body.presets) {
      assert.ok(typeof p.id === 'string');
      assert.ok(typeof p.label === 'string');
      assert.ok(typeof p.readPrice === 'number');
      assert.ok(typeof p.writePrice === 'number');
    }
  });
});

test('POST /api/pricing — with presetId matching preset prices → source=preset', async () => {
  await withServer({ sid: 'preset2' }, async (port) => {
    // Prices must match the preset definition in constants.js (opus-4.8: read=0.50, write=6.25)
    const res = await fetch(`http://127.0.0.1:${port}/api/pricing`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ readPrice: 0.50, writePrice: 6.25, presetId: 'opus-4.8' })
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.saved.presetId, 'opus-4.8');
    assert.equal(body.effective.source, 'preset');  // prices match → source is preset
  });
});

test('GET /api/pricing — preset drift: saved presetId with changed prices → source=saved', async () => {
  await withServer({ sid: 'preset3' }, async (port) => {
    // Save with a presetId but prices that don't match current preset data
    await fetch(`http://127.0.0.1:${port}/api/pricing`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ readPrice: 999, writePrice: 999, presetId: 'opus-4' })
    });
    const get = await (await fetch(`http://127.0.0.1:${port}/api/pricing`)).json();
    // Drift detected: source should be 'saved' not 'preset'
    assert.equal(get.effective.source, 'saved');
  });
});

test('POST and DELETE /api/pricing — no model detected → 409', async () => {
  const { composeForTranscript } = await import('./helpers/server-boot.js');
  const { mkdtempSync: mkd, writeFileSync: wf } = await import('node:fs');
  // An EMPTY Source: readable, so the owner installs a driver, but with no measured step there is no model
  // for `getCurrentModel()` to report — which is exactly what the guard answers 409 to.
  const empty = join(mkd(join(tmpdir(), 'sw-nomodel-')), 'empty.jsonl');
  wf(empty, '');
  const composed = composeForTranscript({ transcriptPath: empty, sessionId: 'no-model-test' });
  const { server, stopTimers } = composed.handle;
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  try {
    for (const [method, body] of [['POST', { readPrice: 3, writePrice: 15 }], ['DELETE', undefined]]) {
      const res = await fetch(`http://127.0.0.1:${port}/api/pricing`, {
        method, headers: { 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}),
      });
      assert.equal(res.status, 409, method);
      assert.equal((await res.json()).error, 'no_model', method);
    }
  } finally {
    stopTimers();
    await composed.teardown();
  }
});

// ── The model identity pricing keys on ────────────────────────────────────────
// Pricing is a model-DEPENDENT read, so it resolves from the EPOCH model — the first measured step's model in
// the epoch — not from the latest measured step's identity, which is what a status display shows. The two
// genuinely differ inside one epoch, and the same value is the KEY the per-model override is stored under, so
// taking the latest identity would move an override's key mid-epoch and read back a different model's prices.
test('GET /api/pricing — modelDefault.model is the EPOCH model, not the latest measured one', async () => {
  await withServer({ sid: 'epoch-model', model: 'claude-opus-4-8', laterModel: 'claude-sonnet-4-5' },
    async (port, watcher) => {
      // Precondition: the fixture really does carry two identities, or this asserts nothing.
      assert.equal(watcher.getEpochModel(), 'claude-opus-4-8', 'the epoch opened on opus');
      assert.equal(watcher.getCurrentModel(), 'claude-sonnet-4-5', 'and the latest measured step is sonnet');

      const body = await (await fetch(`http://127.0.0.1:${port}/api/pricing`)).json();
      assert.equal(body.modelDefault.model, 'claude-opus-4-8',
        'the pricing wire names the epoch model');
      // And the status display keeps the latest identity: the two reads are deliberately different sources.
      const status = await (await fetch(`http://127.0.0.1:${port}/api/status`)).json();
      assert.equal(status.model, 'claude-sonnet-4-5');
    });
});

test('POST then GET /api/pricing — the saved override is stored under the EPOCH model and read back by it', async () => {
  await withServer({ sid: 'epoch-key', model: 'claude-opus-4-8', laterModel: 'claude-sonnet-4-5' },
    async (port) => {
      const posted = await (await fetch(`http://127.0.0.1:${port}/api/pricing`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ readPrice: 3, writePrice: 15 }),
      })).json();
      assert.equal(posted.effective.source, 'saved', 'the POST took effect');

      // The storage key is where being wrong actually costs something: an override written under the latest
      // identity would not be found by the read, which resolves the epoch model.
      assert.ok(loadPricingOverride('claude-opus-4-8'), 'the override is stored under the epoch model');
      assert.equal(loadPricingOverride('claude-sonnet-4-5'), null,
        'and NOT under the latest measured identity');

      // Read back through the route: it finds its own key.
      const got = await (await fetch(`http://127.0.0.1:${port}/api/pricing`)).json();
      assert.equal(got.effective.source, 'saved');
      assert.equal(got.effective.readPrice, 3);
      assert.equal(got.modelDefault.model, 'claude-opus-4-8');
    });
});

// A playback is active from its start until it is stopped, whether or not it has played to its end.
async function playToEnd(port) {
  const base = `http://127.0.0.1:${port}`;
  const start = await fetch(`${base}/api/replay/start`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ speed: 100 }),
  });
  assert.equal(start.status, 200, 'playback started');
  for (;;) {
    if ((await (await fetch(`${base}/api/replay/status`)).json()).done) return;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
}
const stopPlayback = port => fetch(`http://127.0.0.1:${port}/api/replay/stop`, { method: 'POST' });

test('a CLI ratio handed to createServer prices neither the playback nor the owner', async () => {
  await withServer({ sid: 'play-cli', ratioOverride: 7 }, async (port, watcher) => {
    await playToEnd(port);
    assert.equal((await statusOf(port)).cRatio, DEFAULT_C_RATIO);
    await stopPlayback(port);
    assert.equal(watcher.getStatus().cRatio, DEFAULT_C_RATIO);
  });
});

// A price saved before the playback, which the playback itself is priced by.
async function withPlaybackOverSavedPrice(sid, fn) {
  const model = 'claude-opus-4-8';
  await withServer({ sid, model }, async (port, watcher) => {
    assert.equal((await savePrice(port, { readPrice: 1, writePrice: 12 })).status, 200);
    await playToEnd(port);
    assert.equal((await statusOf(port)).cRatio, 12, 'the playback is priced by the price saved before it');
    await fn(port, watcher, model);
  });
}

test('a price saved during a playback is refused: nothing is stored and no watcher is re-priced', async () => {
  await withPlaybackOverSavedPrice('play-save', async (port, watcher, model) => {
    const refused = await savePrice(port, { readPrice: 1, writePrice: 20 });
    assert.equal(refused.status, 409);
    assert.equal((await refused.json()).error, 'replay_active');
    assert.equal(loadPricingOverride(model).ratio, 12);
    assert.equal((await statusOf(port)).cRatio, 12);
    assert.equal(watcher.getStatus().cRatio, 12);
  });
});

test('a price cleared during a playback is refused: the saved price stays and no watcher is re-priced', async () => {
  await withPlaybackOverSavedPrice('play-clear', async (port, watcher, model) => {
    const refused = await fetch(`http://127.0.0.1:${port}/api/pricing`, { method: 'DELETE' });
    assert.equal(refused.status, 409);
    assert.equal((await refused.json()).error, 'replay_active');
    assert.equal(loadPricingOverride(model).ratio, 12);
    assert.equal((await statusOf(port)).cRatioSource, 'saved');
    assert.equal(watcher.getStatus().cRatioSource, 'saved');
  });
});

test('a price write is taken again once the playback has stopped', async () => {
  await withPlaybackOverSavedPrice('play-stop', async (port, watcher) => {
    await stopPlayback(port);
    assert.equal((await savePrice(port, { readPrice: 1, writePrice: 20 })).status, 200);
    assert.equal(watcher.getStatus().cRatio, 20);
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/pricing`, { method: 'DELETE' })).status, 200);
    assert.equal(watcher.getStatus().cRatioSource, 'table');
  });
});

// ── The saved price is the model's ────────────────────────────────────────────
// A saved value belongs to the model it was saved under, whichever epoch, lifetime or watcher reads that model:
// no other model is priced by it and no cache lifetime changes it.

// The epoch a compaction opens: the user row that opens it has no parent, the step behind it is the epoch's first.
const epochRows = (tag, model, cacheRead) => [
  topologyRoot(userMessage({ uuid: `root-${tag}`, text: `epoch ${tag}`, timestamp: ts(10) })),
  assistantToolUse({
    uuid: `a-${tag}`, messageId: `m-${tag}`, toolUseId: `t-${tag}`, name: 'Bash', input: { command: `echo ${tag}` },
    timestamp: ts(11), model, usage: usage({ input: 560, output: 380, cacheRead }),
  }),
  toolResult({ uuid: `r-${tag}`, toolUseId: `t-${tag}`, content: `out ${tag}` }),
];

const OPUS = 'claude-opus-4-8';
const SONNET = 'claude-sonnet-4-6';
const priceOf = (model, ttl = DEFAULT_CACHE_TTL) => modelPolicyFor(model, ttl).cRatio;

// The Store is open before the composition and the host bootstrap run, so the first epoch's policy is resolved under
// the saved price already: no refresh at listen has anything left to change.
test('a saved price is in force for the first measured epoch of a composition, and a refresh at listen finds nothing to change', async (t) => {
  savePricingOverride(OPUS, { readPrice: 1, writePrice: 7 });
  const composed = composeForTranscript({ transcriptPath: writeMeasuredTranscript({ steps: 2, model: OPUS }), sessionId: 'boot-saved' });
  t.after(() => composed.teardown());
  const status = composed.watcher.getStatus();
  assert.equal(status.cRatio, 7);
  assert.equal(status.cRatioSource, 'saved');
  await new Promise(r => composed.handle.server.listen(0, '127.0.0.1', r));
  assert.deepEqual(composed.watcher.refreshReadPolicies(), { changed: false, diagnostics: [] });
});

test('a saved price is the model\'s alone: the epoch a switch to another model opens is priced by that model\'s own row', async (t) => {
  assert.notEqual(priceOf(OPUS), priceOf(SONNET, '1h'), 'the rows must differ from the saved value\'s ratio below, or the case discriminates nothing');
  const composed = composeForTranscript({ transcriptPath: writeMeasuredTranscript({ steps: 2, model: OPUS }), sessionId: 'switch' });
  t.after(() => composed.teardown());
  await new Promise(r => composed.handle.server.listen(0, '127.0.0.1', r));
  const port = composed.handle.server.address().port;

  assert.equal((await savePrice(port, { readPrice: 1, writePrice: 7 })).status, 200);
  assert.deepEqual([composed.watcher.getStatus().cRatio, composed.watcher.getStatus().cRatioSource], [7, 'saved']);

  composed.appendRows(epochRows('b', SONNET, 60000));
  const status = composed.watcher.getStatus();
  assert.equal(status.model, SONNET, 'precondition: the new epoch is on the other model');
  assert.equal(composed.watcher.getEpochModel(), SONNET);
  assert.equal(status.cRatio, priceOf(SONNET));
  assert.equal(status.cRatioSource, 'table');

  // And a later epoch on the saved model reads the saved value again, with no write in between.
  composed.appendRows(epochRows('c', OPUS, 61000));
  assert.deepEqual([composed.watcher.getStatus().cRatio, composed.watcher.getStatus().cRatioSource], [7, 'saved']);
});

test('a saved price is the model\'s at either cache lifetime', async (t) => {
  assert.notEqual(priceOf(OPUS), priceOf(OPUS, LONG_CACHE_TTL), 'the table prices the two lifetimes apart, or the case discriminates nothing');
  savePricingOverride(OPUS, { readPrice: 1, writePrice: 7 });
  for (const cacheTtl of [DEFAULT_CACHE_TTL, LONG_CACHE_TTL]) {
    const composed = composeForTranscript({ transcriptPath: writeMeasuredTranscript({ steps: 2, model: OPUS }), sessionId: `ttl-${cacheTtl}`, cacheTtl });
    t.after(() => composed.teardown());
    const status = composed.watcher.getStatus();
    assert.deepEqual([status.cRatio, status.cRatioSource], [7, 'saved'], cacheTtl);
  }
});

test('a save re-prices the open segment and no closed one', async (t) => {
  const composed = composeForTranscript({
    transcriptPath: writeMeasuredTranscript({ steps: 2, model: OPUS, extraEntries: epochRows('b', OPUS, 60000) }), sessionId: 'frozen',
  });
  t.after(() => composed.teardown());
  await new Promise(r => composed.handle.server.listen(0, '127.0.0.1', r));
  const port = composed.handle.server.address().port;
  const archived = () => composed.store.getProfileSegments('frozen').map(({ segment, cRatio }) => [segment, cRatio]);
  assert.deepEqual(archived(), [[0, priceOf(OPUS)]], 'precondition: the first epoch closed at the table\'s price');

  assert.equal((await savePrice(port, { readPrice: 1, writePrice: 7 })).status, 200);
  assert.equal(composed.watcher.getStatus().cRatio, 7, 'the open segment is re-priced');
  assert.deepEqual(archived(), [[0, priceOf(OPUS)]], 'the closed one keeps the price it closed at');

  composed.appendRows(epochRows('c', OPUS, 61000));
  assert.deepEqual(archived(), [[0, priceOf(OPUS)], [1, 7]], 'the segment that was open closes at the saved price');
});
