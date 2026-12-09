// The dock's price block: the pill's default marker, the popover's "current model price" block in its three sources, and the pricing controller that reads `pricing` and writes `pricing/save` and `pricing/delete` through the channel's request.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToString } from 'react-dom/server';
import { createDock } from '../dsh/src/client/dock.js';
import { createPricing, PricingBlock } from '../dsh/src/client/dock-pricing.js';
import { createRequest } from '../dsh/src/client/context.js';
import { en, zh } from '../dsh/src/client/locales.js';

const translate = dictionary => (key, params = {}) => dictionary[key].replace(/\{(\w+)\}/g, (_, name) => params[name]);
const tEn = translate(en);
const tZh = translate(zh);

const PRESETS = [
  { id: 'sonnet-4.6', label: 'Claude Sonnet 4.6', readPrice: 0.3, writePrice: 3.75 },
  { id: 'haiku-4.5', label: 'Claude Haiku 4.5', readPrice: 0.1, writePrice: 1.25 },
];

/** The `pricing` payload's shape: `source` is the effective source, `tableRatio` and `tableSource` the fixed table's own answer, `ttl` the tier it was asked for. */
function payload({ source = 'table', model = 'claude-sonnet-4.6', ratio = 12.5, tableRatio = ratio, tableSource = source === 'default' ? 'default' : 'table', saved = null, ttl = '5m' } = {}) {
  return {
    effective: { ratio, readToWrite: 1 / ratio, source, readPrice: saved?.readPrice ?? null, writePrice: saved?.writePrice ?? null },
    saved,
    modelDefault: { model, ratio: tableRatio, source: tableSource, readPrice: null, writePrice: null },
    presets: PRESETS,
    ttl,
  };
}
const DEFAULT_PAYLOAD = payload({ source: 'default', model: 'glm-5.1', ratio: 30 });
const TABLE_PAYLOAD = payload();
const SAVED_PAYLOAD = payload({ source: 'saved', model: 'deepseek-v4-flash', ratio: 5, tableRatio: 50, saved: { readPrice: 0.028, writePrice: 0.14, ratio: 5 } });
const PRESET_PAYLOAD = payload({ source: 'preset', ratio: 12.5, tableRatio: 12.5, saved: { readPrice: 0.3, writePrice: 3.75, ratio: 12.5, presetId: 'sonnet-4.6' } });
/** A saved price over a model the fixed table does not list. */
const SAVED_UNLISTED_PAYLOAD = payload({ source: 'saved', model: 'glm-5.1', ratio: 5, tableRatio: 30, tableSource: 'default', saved: { readPrice: 0.1, writePrice: 0.5, ratio: 5 } });

const answer = (ok, status, body) => ({ ok, status, json: async () => body });

/** A `request` double: each path-and-method answers `routes[key]` (a payload, or a `Response`-shaped answer, or a function of the init), the calls recorded. */
function fakeRequest(routes) {
  const calls = [];
  const request = async (path, init = {}) => {
    const key = `${init.method ?? 'GET'} ${path}`;
    calls.push({ key, body: init.body === undefined ? undefined : JSON.parse(init.body) });
    let reply = routes[key];
    if (typeof reply === 'function') reply = await reply(init);
    if (reply instanceof Error) throw reply;
    return reply?.json ? reply : answer(true, 200, reply);
  };
  return { request, calls };
}

/** A controller that has read `body` as its `pricing`. */
async function loaded(body, extra = {}) {
  const fake = fakeRequest({ 'GET /api/pricing': body, ...extra });
  const pricing = createPricing({ request: fake.request });
  await pricing.open();
  fake.calls.length = 0;
  return { pricing, ...fake };
}

function fakes() {
  const useAnchoredPosition = () => null;
  const useDismissOnOutsidePointer = () => {};
  const createPortal = node => node;
  return createDock({ useAnchoredPosition, useDismissOnOutsidePointer, createPortal });
}

function stubDocument(t) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'document');
  globalThis.document = { body: { tag: 'body' }, addEventListener() {}, removeEventListener() {} };
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'document', previous);
    else delete globalThis.document;
  });
}

function liveResult({ cRatioSource = 'table', rateLamp = {}, ...status } = {}) {
  return {
    kind: 'live',
    snapshot: {
      status: {
        lamp: 'amber', model: 'glm-5.1', L: 120000, B: 150000, bDefault: 100000, cRatioSource,
        rateLamp: {
          reliable: true, br: 0.129, u: 1.5, gEma: 450.4,
          reference: { a: 0.5, d: 2, provisional: false }, xSweet: 2.5, xBrAmberL: 1.5, xBrAmberR: 4.5, xBrRedR: 8.5,
          rentMeter: { depthActive: true, depthProgress: 0.379, backstopLapCount: 0, depthHot: false },
          lastStopEvent: null,
          ...rateLamp,
        },
        ...status,
      },
      history: [], capabilities: {}, bucketData: {},
    },
  };
}

const idle = () => createPricing({ request: () => new Promise(() => {}) });
const render = (props) => renderToString(React.createElement(fakes().DockView, { t: tEn, open: false, onOpenChange: () => {}, alert: null, pricing: idle(), ...props }));
const open = props => render({ open: true, ...props });
const CLOSE = '</button>';
const panelOf = html => html.slice(html.indexOf(CLOSE) + CLOSE.length);
const texts = html => html.replace(/<[^>]*>/g, '\n').split('\n').map(part => part.trim()).filter(Boolean);
const attr = (html, name) => new RegExp(`\\b${name}="([^"]*)"`).exec(html)?.[1];
/** The price block's markup: the last child of the popover, from its own marker. */
const blockOf = html => html.slice(html.lastIndexOf('<div data-sw-price'));
const blockTexts = html => texts(blockOf(panelOf(html)));
const BODY = 'sw-pv-body';
/** Whether `sequence` appears in `words` as consecutive items. */
const inOrder = (words, sequence) => words.join('\u0000').includes(sequence.join('\u0000'));

/**
 * The props every element of one render of the block was created with, by the `data-` attribute the control carries:
 * the block's module is loaded afresh under a recording `createElement`, because it binds `createElement` when it loads.
 */
async function controls({ pricing, cRatioSource = 'table' }) {
  const created = [];
  const createElement = React.createElement;
  React.createElement = (...args) => { created.push(args); return createElement(...args); };
  let Block;
  try {
    ({ PricingBlock: Block } = await import(`../dsh/src/client/dock-pricing.js?recorded=${Math.random()}`));
  } finally {
    React.createElement = createElement;
  }
  renderToString(createElement(Block, { pricing, source: cRatioSource, t: tEn }));
  return name => created.find(([, p]) => p && name in p)?.[1];
}

/**
 * A stand-in for React's commit of `DockView`, which has no DOM here: each `render(props)` server-renders the dock with `useEffect` and `useRef` recorded, then runs the effects whose dependencies changed (the previous cleanup first), as React does after a commit.
 * The pill and the panel are `focus()` spies bound to the first two refs, so the focus the dock moves is observable; `press(key)` delivers a `keydown` to the listeners the open dock holds on `document`.
 */
function player(t, { placed = false } = {}) {
  stubDocument(t);
  const listeners = new Set();
  globalThis.document.addEventListener = (type, listener) => { if (type === 'keydown') listeners.add(listener); };
  globalThis.document.removeEventListener = (type, listener) => { listeners.delete(listener); };
  const focused = [];
  const nodes = [{ name: 'pill' }, { name: 'panel' }].map(node => ({ ...node, focus: () => focused.push(node.name) }));
  const refs = [];
  const slots = [];
  const view = { placed };
  const panels = [];
  const { DockView } = createDock({ useAnchoredPosition: () => (view.placed ? { left: 1, top: 2 } : null), useDismissOnOutsidePointer: () => {}, createPortal: (node) => { panels.push(node); return node; } });
  return {
    focused,
    panels,
    nodes,
    view,
    render(props) {
      const pending = [];
      const { useEffect, useRef } = React;
      let refIndex = 0;
      React.useEffect = (fn, deps) => { pending.push({ fn, deps }); };
      React.useRef = (initial) => { const index = refIndex++; return (refs[index] ??= { current: index < nodes.length ? nodes[index] : initial }); };
      let html;
      try {
        html = renderToString(React.createElement(DockView, { t: tEn, open: false, onOpenChange: () => {}, alert: null, result: null, ...props }));
      } finally {
        React.useEffect = useEffect;
        React.useRef = useRef;
      }
      pending.forEach(({ fn, deps }, index) => {
        const slot = slots[index];
        if (slot?.deps && deps && deps.length === slot.deps.length && deps.every((dep, at) => Object.is(dep, slot.deps[at]))) return;
        slot?.cleanup?.();
        slots[index] = { deps, cleanup: fn() };
      });
      return html;
    },
    press(key) { for (const listener of [...listeners]) listener({ key }); },
    unmount() { for (const slot of slots) slot?.cleanup?.(); },
  };
}

// --- the pill ---

test('a reading whose ratio comes from the default carries the marker after the arm arrow and before the lap badge, and its name says the price is unknown; the table and a saved price carry none', () => {
  const withLaps = { rentMeter: { depthActive: true, depthProgress: 0.379, backstopLapCount: 3, depthHot: false } };
  const html = render({ result: liveResult({ cRatioSource: 'default', rateLamp: withLaps }) });
  assert.ok(html.includes('data-mark="default"'), html);
  assert.ok(html.indexOf('sw-arm') < html.indexOf('data-mark="default"') && html.indexOf('data-mark="default"') < html.indexOf('sw-count'), 'arrow, marker, badge');
  assert.ok(html.includes('class="sw-count"') && html.includes('>3<'), 'the badge stays beside it');
  assert.ok(attr(html, 'aria-label').endsWith('Price unknown; readings are estimated'), attr(html, 'aria-label'));
  assert.equal(attr(html, 'title'), attr(html, 'aria-label'));
  assert.deepEqual(texts(html), ['Bill premium 12%', '3'], 'the marker has no text');
  for (const cRatioSource of ['table', 'saved']) {
    const plain = render({ result: liveResult({ cRatioSource }) });
    assert.ok(!plain.includes('data-mark'), cRatioSource);
    assert.ok(!attr(plain, 'aria-label').includes('Price unknown'), cRatioSource);
  }
  assert.ok(attr(render({ result: liveResult({ cRatioSource: 'default' }), t: tZh }), 'aria-label').endsWith('价格未知，读数为估算'));
});

test('the marker follows the status\'s source from one result to the next: it shows under default and is gone once the status says saved or table', () => {
  const marks = source => render({ result: liveResult({ cRatioSource: source }) }).includes('data-mark="default"');
  assert.deepEqual(['default', 'saved', 'default', 'table'].map(marks), [true, false, true, false]);
});

test('the marker and the price-unknown name follow the live status alone: a Calibrating pill under the default carries them too, and a result with no status, whatever its word, carries none', () => {
  const calibrating = liveResult({ cRatioSource: 'default', rateLamp: { reliable: false, br: null, u: 0 } });
  const html = render({ result: calibrating });
  assert.ok(html.includes('data-mark="default"'), html);
  assert.ok(html.indexOf('>Calibrating<') < html.indexOf('data-mark="default"'), 'the word, then the marker');
  assert.equal(attr(html, 'aria-label'), 'Session Watcher: Calibrating, Price unknown; readings are estimated');
  assert.equal(attr(html, 'title'), attr(html, 'aria-label'));
  assert.equal(attr(render({ result: calibrating, t: tZh }), 'aria-label'), 'Session Watcher：校准中，价格未知，读数为估算');
  for (const cRatioSource of ['table', 'saved']) {
    const plain = render({ result: liveResult({ cRatioSource, rateLamp: { reliable: false, br: null, u: 0 } }) });
    assert.ok(!plain.includes('data-mark'), cRatioSource);
    assert.equal(attr(plain, 'aria-label'), 'Session Watcher: Calibrating', cRatioSource);
  }
  for (const result of [null, { kind: 'state', state: 'bootstrapping' }, { kind: 'unreachable', message: 'socket closed' }]) {
    assert.ok(!render({ result }).includes('data-mark'), JSON.stringify(result));
  }
});

// --- the controller ---

test('open reads pricing once and keeps its payload; a failed answer keeps the route\'s message, and a rejected call the rejection\'s', async () => {
  const fake = fakeRequest({ 'GET /api/pricing': DEFAULT_PAYLOAD });
  const pricing = createPricing({ request: fake.request });
  assert.equal(pricing.getSnapshot().data, null);
  await pricing.open();
  assert.deepEqual(fake.calls, [{ key: 'GET /api/pricing', body: undefined }]);
  assert.equal(pricing.getSnapshot().data, DEFAULT_PAYLOAD);
  assert.equal(pricing.getSnapshot().loadError, null);

  const refused = createPricing({ request: fakeRequest({ 'GET /api/pricing': answer(false, 503, { error: 'failed', message: 'read refused' }) }).request });
  await refused.open();
  assert.deepEqual([refused.getSnapshot().data, refused.getSnapshot().loadError], [null, 'read refused']);
  const rejected = createPricing({ request: fakeRequest({ 'GET /api/pricing': new Error('socket closed') }).request });
  await rejected.open();
  assert.equal(rejected.getSnapshot().loadError, 'socket closed');
});

test('opening the popover reads pricing again, keeping nothing the user chose before: the expansion, the draft and the error all start over', async () => {
  const { pricing, calls } = await loaded(SAVED_PAYLOAD);
  pricing.toggle();
  pricing.input('read', '9');
  await pricing.open();
  assert.deepEqual(calls.map(call => call.key), ['GET /api/pricing']);
  const snapshot = pricing.getSnapshot();
  assert.deepEqual([snapshot.expanded, snapshot.read, snapshot.write], [null, '0.028', '0.14']);
});

test('each opening starts over from the first frame: close drops the data and the draft, so a reopened popover shows nothing of the last model while its read is waiting or has failed, and Save and Reset have nothing to send', async (t) => {
  stubDocument(t);
  const { pricing, calls } = await loaded(SAVED_PAYLOAD, { 'POST /api/pricing': TABLE_PAYLOAD, 'DELETE /api/pricing': TABLE_PAYLOAD });
  pricing.toggle();
  pricing.input('read', '9');
  pricing.close();
  const snapshot = pricing.getSnapshot();
  assert.deepEqual([snapshot.data, snapshot.read, snapshot.write, snapshot.expanded, snapshot.error, snapshot.busy], [null, '', '', null, null, false]);
  const html = open({ result: liveResult({ cRatioSource: 'saved' }), pricing });
  assert.deepEqual(blockTexts(html), ['Current model price', 'Custom'], 'the row alone');
  assert.ok(!html.includes('deepseek-v4-flash') && !html.includes('0.028') && !html.includes('data-sw-price-save') && !html.includes('data-sw-price-reset'));
  await pricing.save();
  await pricing.reset();
  assert.deepEqual(calls, []);

  const failed = fakeRequest({ 'GET /api/pricing': answer(false, 503, { error: 'failed', message: 'read refused' }), 'POST /api/pricing': TABLE_PAYLOAD });
  const refused = createPricing({ request: failed.request });
  await refused.open();
  refused.input('read', '1');
  refused.input('write', '2');
  await refused.save();
  await refused.reset();
  assert.deepEqual(failed.calls.map(call => call.key), ['GET /api/pricing'], 'a read that failed leaves nothing to write over');
  assert.equal(refused.getSnapshot().data, null);
  assert.ok(!open({ result: liveResult(), pricing: refused }).includes('data-sw-price-save'));
});

test('a read the last opening left in flight cannot land on the next one: it is dropped whether the popover was closed or opened again', async () => {
  const gates = [];
  const request = async (path) => {
    assert.equal(path, '/api/pricing');
    return new Promise(resolve => gates.push(body => resolve(answer(true, 200, body))));
  };
  const pricing = createPricing({ request });
  const first = pricing.open();
  pricing.close();
  gates[0](SAVED_PAYLOAD);
  await first;
  assert.equal(pricing.getSnapshot().data, null, 'a read finishing after the close');

  const stale = pricing.open();
  pricing.close();
  const fresh = pricing.open();
  gates[2](TABLE_PAYLOAD);
  await fresh;
  gates[1](SAVED_PAYLOAD);
  await stale;
  assert.equal(pricing.getSnapshot().data, TABLE_PAYLOAD, 'the earlier opening finishing last');
  assert.equal(pricing.getSnapshot().read, '');
});

test('a write answered after the popover closed changes nothing: the next opening reads for itself', async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const { pricing } = await loaded(TABLE_PAYLOAD, { 'POST /api/pricing': () => gate.then(() => answer(true, 200, SAVED_PAYLOAD)) });
  pricing.input('read', '0.028');
  pricing.input('write', '0.14');
  const pending = pricing.save();
  assert.equal(pricing.getSnapshot().busy, true);
  pricing.close();
  release();
  await pending;
  assert.deepEqual([pricing.getSnapshot().data, pricing.getSnapshot().busy], [null, false]);
});

test('a popover opened before the status names a model sends no read; the model arriving sends one, and a later status neither reads again, clears the draft nor moves focus', async (t) => {
  const { request, calls } = fakeRequest({ 'GET /api/pricing': DEFAULT_PAYLOAD });
  const pricing = createPricing({ request });
  const p = player(t, { placed: true });
  const live = (model, status = {}) => ({ result: liveResult({ model, ...status }), pricing, open: true });
  p.render({ result: { kind: 'state', state: 'bootstrapping' }, pricing, open: true });
  p.render(live(''));
  p.render(live(''));
  assert.deepEqual(calls, [], 'no live status, and a live one without a model, have nothing to read for');
  p.render(live('glm-5.1'));
  assert.deepEqual(calls.map(call => call.key), ['GET /api/pricing'], 'the model arrives: one read');
  await new Promise(resolve => setImmediate(resolve));
  pricing.input('read', '1');
  p.render(live('glm-5.1', { L: 130000 }));
  p.render(live('glm-5.2'));
  assert.deepEqual(calls.map(call => call.key), ['GET /api/pricing'], 'neither a status update nor another model name reads');
  assert.equal(pricing.getSnapshot().read, '1', 'and the draft stays');
  assert.equal(pricing.getSnapshot().data, DEFAULT_PAYLOAD);
  assert.deepEqual(p.focused, ['panel'], 'the panel took focus once placed, and the model arriving or changing does not take it again');
  p.render({ result: liveResult(), pricing, open: false });
  p.render({ result: liveResult({ model: 'glm-5.3' }), pricing, open: false });
  assert.deepEqual(calls.map(call => call.key), ['GET /api/pricing'], 'a closed popover reads never');
});

test('the price block keeps one place in the panel whether or not the readings are reliable, so it is not remounted when Calibrating turns into a reading', (t) => {
  const p = player(t);
  const pricing = idle();
  const blockOfPanel = () => {
    const { children } = p.panels.at(-1).props;
    return children.at(-1);
  };
  p.render({ result: liveResult({ rateLamp: { reliable: false, br: null, u: 0 } }), pricing, open: true });
  const calibrating = blockOfPanel();
  p.render({ result: liveResult(), pricing, open: true });
  const reading = blockOfPanel();
  assert.equal(calibrating.type, PricingBlock);
  assert.equal(reading.type, PricingBlock);
  assert.equal(p.panels.at(-1).props.children.length, 3, 'header, readings, block');
  assert.equal(p.panels.at(-2).props.children.length, 3);
  assert.equal(calibrating.key, reading.key);
});

test('a price pair the route refused as invalid_input marks both fields invalid and points them at the error line; editing a field clears it', async (t) => {
  stubDocument(t);
  const { pricing } = await loaded(SAVED_PAYLOAD, { 'POST /api/pricing': answer(false, 400, { error: 'invalid_input', message: 'ratio (write/read) must be >= 1' }) });
  pricing.toggle();
  pricing.input('read', '3');
  pricing.input('write', '1');
  const fields = () => {
    const block = blockOf(panelOf(open({ result: liveResult({ cRatioSource: 'saved' }), pricing })));
    const tag = kind => new RegExp(`<input [^>]*data-sw-price-${kind}=""[^>]*>`).exec(block)[0];
    return { block, read: tag('read'), write: tag('write') };
  };
  assert.ok(!fields().write.includes('aria-invalid'), 'nothing is refused yet');
  await pricing.save();
  const refused = fields();
  for (const tag of [refused.read, refused.write]) assert.ok(tag.includes('aria-invalid="true"'), tag);
  const id = attr(refused.write, 'aria-describedby');
  assert.equal(attr(refused.read, 'aria-describedby'), id);
  const line = new RegExp(`<p [^>]*id="${id.replace(/:/g, '\\$&')}"[^>]*>([^<]*)</p>`).exec(refused.block);
  assert.equal(line?.[1], 'Both must be above 0, and write at least read');
  assert.ok(refused.block.includes('data-bad=""'));
  pricing.input('write', '4');
  assert.ok(!fields().write.includes('aria-invalid') && !fields().read.includes('aria-describedby'));
});

test('the dock closes the controller with the popover: its effect cleanup runs on close, on unmount and before a read starts over', (t) => {
  const log = [];
  const pricing = Object.assign(idle(), { open: () => { log.push('open'); return Promise.resolve(); }, close: () => { log.push('close'); } });
  const p = player(t);
  p.render({ result: liveResult(), pricing, open: true });
  p.render({ result: liveResult(), pricing, open: false });
  assert.deepEqual(log, ['open', 'close']);
  p.render({ result: liveResult(), pricing, open: true });
  p.render({ result: { kind: 'state', state: 'bootstrapping' }, pricing, open: true });
  assert.deepEqual(log, ['open', 'close', 'open', 'close'], 'the status leaving live ends that read');
  p.render({ result: liveResult(), pricing, open: true });
  p.unmount();
  assert.deepEqual(log, ['open', 'close', 'open', 'close', 'open', 'close']);
});

test('subscribers hear each change and the snapshot is replaced, not mutated', async () => {
  const { pricing } = await loaded(TABLE_PAYLOAD);
  const heard = [];
  const stop = pricing.subscribe(() => heard.push(pricing.getSnapshot()));
  const before = pricing.getSnapshot();
  pricing.input('read', '1');
  assert.equal(heard.length, 1);
  assert.notEqual(heard[0], before);
  assert.equal(before.read, '');
  stop();
  pricing.input('read', '2');
  assert.equal(heard.length, 1);
});

test('createRequest answers as the tab context\'s request does: the endpoint of the path, the body parsed, a live payload as ok', async () => {
  const calls = [];
  const request = createRequest((endpoint, body) => { calls.push({ endpoint, body }); return Promise.resolve({ ok: true, value: { state: 'live', payload: { fine: true } } }); });
  const res = await request('/api/pricing', { method: 'POST', body: JSON.stringify({ readPrice: 1, writePrice: 2, presetId: null }) });
  assert.deepEqual(calls, [{ endpoint: 'pricing/save', body: { readPrice: 1, writePrice: 2, presetId: null } }]);
  assert.deepEqual([res.ok, await res.json()], [true, { fine: true }]);
});

// --- the block's collapsed row ---

test('each source\'s collapsed row is the title, the effective ratio and the source label: the table\'s fixed row, a saved price with its own label, a preset with the preset\'s name beside the saved label, and the block stays shut', async (t) => {
  stubDocument(t);
  const cases = [
    [TABLE_PAYLOAD, 'table', ['Current model price', 'Built-in']],
    [SAVED_PAYLOAD, 'saved', ['Current model price', '≠', 'Custom']],
    [PRESET_PAYLOAD, 'saved', ['Current model price', 'Custom', 'Claude Sonnet 4.6']],
  ];
  for (const [body, chip, words] of cases) {
    const { pricing } = await loaded(body);
    const html = open({ result: liveResult({ cRatioSource: body.effective.source === 'table' ? 'table' : 'saved' }), pricing });
    assert.deepEqual(blockTexts(html), words, body.effective.source);
    assert.equal(attr(blockOf(panelOf(html)), 'data-s'), chip, body.effective.source);
    assert.ok(!html.includes(BODY), `${body.effective.source}: shut`);
    assert.equal(attr(blockOf(panelOf(html)), 'aria-expanded'), 'false');
  }
});

test('the preset keeps the saved look: the same chip as a saved price, its name only an addition', async (t) => {
  stubDocument(t);
  const chipOf = async (body) => {
    const { pricing } = await loaded(body);
    return /<span class="sw-chip" data-s="(\w+)">/.exec(open({ result: liveResult({ cRatioSource: 'saved' }), pricing }))?.[1];
  };
  assert.equal(await chipOf(PRESET_PAYLOAD), 'saved');
  assert.equal(await chipOf(SAVED_PAYLOAD), 'saved');
});

test('the ≠ mark stands only for a saved price whose ratio differs from a row the table has: not for an equal one, not for a model the table does not list, not when nothing is saved', async (t) => {
  stubDocument(t);
  const marked = async (body) => {
    const { pricing } = await loaded(body);
    return blockTexts(open({ result: liveResult({ cRatioSource: 'saved' }), pricing })).includes('≠');
  };
  assert.equal(await marked(SAVED_PAYLOAD), true);
  assert.equal(await marked(SAVED_UNLISTED_PAYLOAD), false, 'the table lists nothing to differ from');
  assert.equal(await marked(PRESET_PAYLOAD), false, 'the preset\'s ratio is the table\'s');
  assert.equal(await marked(payload({ source: 'saved', ratio: 12.5, tableRatio: 12.5, saved: { readPrice: 0.3, writePrice: 3.75, ratio: 12.5 } })), false);
  assert.equal(await marked(TABLE_PAYLOAD), false);
  assert.equal(await marked(DEFAULT_PAYLOAD), false);
});

test('before pricing is read the row shows the title and the status\'s own source, with no ratio and no body', (t) => {
  stubDocument(t);
  const html = open({ result: liveResult({ cRatioSource: 'saved' }) });
  assert.deepEqual(blockTexts(html), ['Current model price', 'Custom']);
  assert.ok(!html.includes(BODY));
  assert.ok(blockOf(panelOf(html)).includes('data-static'), 'a row with nothing behind it is static');
  assert.ok(!blockOf(panelOf(html)).includes('data-sw-price-toggle'), 'and has no toggle that would reveal nothing');
});

test('a pricing that could not be read shows its message under the row', async (t) => {
  stubDocument(t);
  const pricing = createPricing({ request: fakeRequest({ 'GET /api/pricing': answer(false, 503, { error: 'failed', message: 'read refused' }) }).request });
  await pricing.open();
  const html = open({ result: liveResult(), pricing });
  assert.deepEqual(blockTexts(html), ['Current model price', 'Built-in', 'Could not load price settings: read refused']);
  assert.ok(html.includes('role="alert"'));
  assert.ok(blockOf(panelOf(html)).includes('data-static'));
  assert.ok(!blockOf(panelOf(html)).includes('data-sw-price-toggle'), 'a failed read leaves the row static, with no toggle that would reveal nothing');
});

// --- the default's body ---

test('under the default the block opens by itself and wears the warning: the model and the tier to look up, the note with the default ratio, empty inputs showing placeholders alone, and one line saying the table lacks the model', async (t) => {
  stubDocument(t);
  const { pricing } = await loaded(DEFAULT_PAYLOAD);
  const html = open({ result: liveResult({ cRatioSource: 'default' }), pricing });
  const block = blockOf(panelOf(html));
  assert.ok(block.includes(BODY));
  assert.equal(attr(block, 'aria-expanded'), 'true');
  assert.ok(/^<div data-sw-price="" class="sw-pv sw-pv-warn"/.test(block), block.slice(0, 80));
  const words = texts(block);
  for (const line of [
    'Current model price', 'Estimated',
    'glm-5.1 · short cache',
    'Model not listed; readings are estimated. Enter prices to calibrate.',
    'Cache read price', 'Cache write price',
    'Not in built-in · estimated 30×',
  ]) assert.ok(words.includes(line), line);
  assert.ok(!words.includes('In effect') && !words.some(word => word.startsWith('Built-in (')), 'one merged line, not two rows');
  assert.ok(!words.includes('≠'));
  const inputs = [...block.matchAll(/<input [^>]*>/g)].map(([tag]) => tag);
  assert.equal(inputs.length, 2);
  for (const tag of inputs) {
    assert.ok(/value=""/.test(tag), tag);
    assert.ok(/placeholder="\d/.test(tag), tag);
  }
});

test('a table row and a saved price carry no warning, and open only when asked', async (t) => {
  stubDocument(t);
  for (const body of [TABLE_PAYLOAD, SAVED_PAYLOAD, PRESET_PAYLOAD]) {
    const { pricing } = await loaded(body);
    const closed = blockOf(panelOf(open({ result: liveResult(), pricing })));
    assert.ok(!closed.includes('sw-pv-warn') && !closed.includes(BODY), body.effective.source);
    pricing.toggle();
    const opened = blockOf(panelOf(open({ result: liveResult(), pricing })));
    assert.ok(opened.includes(BODY) && !opened.includes('sw-pv-warn'), body.effective.source);
  }
});

test('the row\'s toggle closes the default\'s block and the user\'s choice holds across renders, a new popover opening back to the source\'s own state', async (t) => {
  stubDocument(t);
  const { pricing } = await loaded(DEFAULT_PAYLOAD);
  const result = liveResult({ cRatioSource: 'default' });
  pricing.toggle();
  assert.ok(!open({ result, pricing }).includes(BODY));
  assert.ok(open({ result, pricing }).includes('sw-pv-warn'), 'closed, it is still the warning\'s');
  await pricing.open();
  assert.ok(open({ result, pricing }).includes(BODY));
});

test('the toggle button and the guide link call the controller: the row\'s click is toggle, the link\'s is the guide', async (t) => {
  stubDocument(t);
  const { pricing } = await loaded(SAVED_PAYLOAD);
  pricing.toggle();
  const control = await controls({ pricing, cRatioSource: 'saved' });
  control('data-sw-price-toggle').onClick();
  assert.equal(pricing.getSnapshot().expanded, false);
  control('data-sw-price-guide').onClick();
  assert.equal(pricing.getSnapshot().guide, true);
});

// --- the saved body ---

test('a saved price prefills the inputs and the derived ratio, and Reset stands beside Save; with nothing saved there is no Reset', async (t) => {
  stubDocument(t);
  const saved = await loaded(SAVED_PAYLOAD);
  saved.pricing.toggle();
  const html = blockOf(panelOf(open({ result: liveResult({ cRatioSource: 'saved' }), pricing: saved.pricing })));
  assert.ok(html.includes('value="0.028"') && html.includes('value="0.14"'), html);
  assert.ok(texts(html).includes('Write is 5× read'));
  assert.ok(texts(html).includes('Restore default'));
  for (const body of [TABLE_PAYLOAD, DEFAULT_PAYLOAD]) {
    const { pricing } = await loaded(body);
    pricing.toggle();
    pricing.toggle();
    assert.ok(!texts(blockOf(panelOf(open({ result: liveResult(), pricing })))).includes('Restore default'), body.effective.source);
  }
});

test('a saved price that differs from the table sets the two ratios side by side with ≠ and a note, the table\'s cell marked; an equal one and an unlisted model use the plain rows', async (t) => {
  stubDocument(t);
  const block = async (body) => {
    const { pricing } = await loaded(body);
    pricing.toggle();
    return blockOf(panelOf(open({ result: liveResult({ cRatioSource: 'saved' }), pricing })));
  };
  const mismatch = await block(SAVED_PAYLOAD);
  assert.ok(inOrder(texts(mismatch), ['In effect · Custom', '5×', '≠', 'Built-in (short cache)', '50×', 'Differs from custom price']), texts(mismatch).join('|'));
  assert.ok(mismatch.includes('data-diff=""'));
  const equal = await block(PRESET_PAYLOAD);
  assert.ok(!equal.includes('data-diff') && !texts(equal).includes('Differs from custom price'));
  assert.ok(texts(equal).includes('In effect') && texts(equal).includes('Built-in (short cache)'), 'plain rows');
  assert.ok(texts(equal).includes('12.5× · Custom') && texts(equal).includes('12.5× · Built-in'));
  const unlisted = await block(SAVED_UNLISTED_PAYLOAD);
  assert.ok(!unlisted.includes('data-diff') && !texts(unlisted).includes('≠'));
  assert.ok(texts(unlisted).includes('Not listed · estimated 30×'));
  assert.ok(texts(unlisted).includes('5× · Custom'));
});

test('a table row with nothing saved is one line naming the table and its ratio, with empty inputs', async (t) => {
  stubDocument(t);
  const { pricing } = await loaded(TABLE_PAYLOAD);
  pricing.toggle();
  const block = blockOf(panelOf(open({ result: liveResult(), pricing })));
  assert.ok(texts(block).includes('Built-in (short cache) · 12.5×'));
  assert.ok(!texts(block).includes('In effect'));
  assert.equal([...block.matchAll(/<input [^>]*value=""/g)].length, 2);
});

// --- the lookup guide ---

test('the guide names the tier the payload\'s ttl asks for, in both locales, and says to use the plain input price where a provider has no cache-write price; it no longer says the saved price serves both tiers', async (t) => {
  stubDocument(t);
  const guide = async (ttl, tt) => {
    const { pricing } = await loaded(payload({ source: 'default', model: 'm', ratio: 30, ttl }));
    return texts(blockOf(panelOf(open({ result: liveResult({ cRatioSource: 'default' }), pricing, t: tt }))));
  };
  const short = await guide('5m', tEn);
  const long = await guide('1h', tEn);
  assert.ok(short.includes('m · short cache') && long.includes('m · long cache'));
  assert.ok(short.some(line => line.startsWith('(5m)')) && short.includes('short cache write price'), short.join('|'));
  assert.ok(long.some(line => line.startsWith('(1h)')) && long.includes('long cache write price'), long.join('|'));
  assert.ok(!short.some(line => line.includes('long cache')));
  assert.ok(short.includes('No separate cache write price (e.g. OpenAI, DeepSeek): enter the input price as write.'));
  for (const line of [...short, ...long]) assert.ok(!/both 5m and 1h|5m、1h/.test(line), line);
  const chinese = await guide('1h', tZh);
  assert.ok(chinese.some(line => line.startsWith('（1h）')) && chinese.includes('长缓存写入价'), chinese.join('|'));
  assert.ok(chinese.includes('无单独缓存写入价的（如 OpenAI、DeepSeek），写入价填输入价。'));
  for (const line of chinese) assert.ok(!line.includes('两档通用'), line);
});

test('the guide is open under the default, folded under the table until its link is pressed, and the two terms of the lookup are set bold', async (t) => {
  stubDocument(t);
  const block = (pricing, cRatioSource) => blockOf(panelOf(open({ result: liveResult({ cRatioSource }), pricing })));
  const byDefault = await loaded(DEFAULT_PAYLOAD);
  assert.ok(block(byDefault.pricing, 'default').includes('sw-pv-guide'));
  byDefault.pricing.toggleGuide();
  assert.ok(!block(byDefault.pricing, 'default').includes('sw-pv-guide'), 'the link folds what was open');
  const byTable = await loaded(TABLE_PAYLOAD);
  byTable.pricing.toggle();
  assert.ok(!block(byTable.pricing, 'table').includes('sw-pv-guide'));
  byTable.pricing.toggleGuide();
  const pressed = block(byTable.pricing, 'table');
  assert.ok(pressed.includes('sw-pv-guide'));
  assert.ok(pressed.includes('<b>short cache write price</b>') && pressed.includes('<b>cache read price</b>'), pressed);
  assert.ok(texts(pressed).includes('Where to find prices'));
});

// --- writing ---

test('typing both prices shows the derived ratio and enables Save; a nonsense price shows the error line and leaves Save off, and so does a missing one', async (t) => {
  stubDocument(t);
  const { pricing } = await loaded(SAVED_PAYLOAD);
  pricing.toggle();
  const state = () => {
    const block = blockOf(panelOf(open({ result: liveResult({ cRatioSource: 'saved' }), pricing })));
    return { words: texts(block), save: /<button [^>]*data-sw-price-save=""[^>]*>/.exec(block)[0] };
  };
  assert.ok(!/disabled=""/.test(state().save), 'both prefilled prices are valid');
  pricing.input('write', '0.28');
  assert.ok(state().words.includes('Write is 10× read'));
  assert.ok(!/disabled=""/.test(state().save));
  pricing.input('write', 'abc');
  assert.ok(state().words.includes('Must be above 0'));
  assert.ok(/disabled=""/.test(state().save));
  pricing.input('write', '0');
  assert.ok(state().words.includes('Must be above 0'));
  pricing.input('write', '');
  assert.ok(!state().words.some(word => word.startsWith('Write is ')) && !state().words.includes('Must be above 0'), 'an empty field has no derived line');
  assert.ok(/disabled=""/.test(state().save));
});

test('Save posts the two prices with no preset, then shows what the write answered: the source, the label, the ratio and a Reset that was not there', async (t) => {
  stubDocument(t);
  const after = payload({ source: 'saved', model: 'glm-5.1', ratio: 5, tableRatio: 30, tableSource: 'default', saved: { readPrice: 0.1, writePrice: 0.5, ratio: 5 } });
  const { pricing, calls } = await loaded(DEFAULT_PAYLOAD, { 'POST /api/pricing': after });
  pricing.input('read', '0.1');
  pricing.input('write', '0.5');
  await pricing.save();
  assert.deepEqual(calls, [{ key: 'POST /api/pricing', body: { readPrice: 0.1, writePrice: 0.5, presetId: null } }]);
  assert.equal(pricing.getSnapshot().data, after);
  const html = blockOf(panelOf(open({ result: liveResult({ cRatioSource: 'saved' }), pricing })));
  assert.ok(texts(html).includes('Custom') && texts(html).includes('Restore default'), texts(html).join('|'));
  assert.ok(html.includes('aria-expanded="true"'), 'what the user was looking at stays open');
  assert.ok(!html.includes('sw-pv-warn'));
  assert.equal(pricing.getSnapshot().busy, false);
});

test('Save with the prices already saved still posts them and takes the answer, because the route publishes the session either way', async () => {
  const answered = { ...SAVED_PAYLOAD, saved: { ...SAVED_PAYLOAD.saved, savedAt: 'later' } };
  const { pricing, calls } = await loaded(SAVED_PAYLOAD, { 'POST /api/pricing': answered });
  await pricing.save();
  assert.deepEqual(calls, [{ key: 'POST /api/pricing', body: { readPrice: 0.028, writePrice: 0.14, presetId: null } }]);
  assert.equal(pricing.getSnapshot().data, answered);
});

test('Reset deletes the saved price and shows what the delete answered, the Reset gone', async (t) => {
  stubDocument(t);
  const { pricing, calls } = await loaded(SAVED_PAYLOAD, { 'DELETE /api/pricing': DEFAULT_PAYLOAD });
  await pricing.reset();
  assert.deepEqual(calls, [{ key: 'DELETE /api/pricing', body: undefined }]);
  const html = blockOf(panelOf(open({ result: liveResult({ cRatioSource: 'default' }), pricing })));
  assert.ok(!texts(html).includes('Restore default'));
  assert.ok(texts(html).includes('Estimated'));
  assert.equal(pricing.getSnapshot().read, '');
});

test('Reset hands the block back to the source\'s own state: a block the user had shut opens again when the price falls back to the default', async (t) => {
  stubDocument(t);
  const { pricing } = await loaded(SAVED_PAYLOAD, { 'DELETE /api/pricing': DEFAULT_PAYLOAD });
  pricing.toggle();
  pricing.toggle();
  await pricing.reset();
  assert.ok(blockOf(panelOf(open({ result: liveResult({ cRatioSource: 'default' }), pricing }))).includes(BODY));
});

test('Save sends nothing for a draft that is no pair of positive prices', async () => {
  const { pricing, calls } = await loaded(TABLE_PAYLOAD, { 'POST /api/pricing': SAVED_PAYLOAD });
  for (const [read, write] of [['', ''], ['1', ''], ['abc', '2'], ['0', '2'], ['-1', '2']]) {
    pricing.input('read', read);
    pricing.input('write', write);
    await pricing.save();
  }
  assert.deepEqual(calls, []);
});

test('Reset sends nothing while nothing is saved', async () => {
  const { pricing, calls } = await loaded(TABLE_PAYLOAD, { 'DELETE /api/pricing': TABLE_PAYLOAD });
  await pricing.reset();
  assert.deepEqual(calls, []);
});

test('choosing a preset fills both inputs and Save posts its id; typing a different price afterwards drops the id, and typing the preset\'s own price keeps it', async () => {
  const { pricing, calls } = await loaded(TABLE_PAYLOAD, { 'POST /api/pricing': PRESET_PAYLOAD });
  pricing.preset('sonnet-4.6');
  assert.deepEqual([pricing.getSnapshot().read, pricing.getSnapshot().write, pricing.getSnapshot().presetId], ['0.3', '3.75', 'sonnet-4.6']);
  pricing.input('write', '3.750');
  assert.equal(pricing.getSnapshot().presetId, 'sonnet-4.6', 'the preset\'s own price, however written');
  pricing.input('write', '3.7');
  assert.equal(pricing.getSnapshot().presetId, null);
  pricing.preset('sonnet-4.6');
  await pricing.save();
  assert.deepEqual(calls, [{ key: 'POST /api/pricing', body: { readPrice: 0.3, writePrice: 3.75, presetId: 'sonnet-4.6' } }]);
  pricing.preset('');
  assert.equal(pricing.getSnapshot().presetId, null);
  pricing.preset('no-such-preset');
  assert.equal(pricing.getSnapshot().presetId, null, 'an id the payload does not list selects nothing');
});

test('a saved preset opens with its id kept and its name in the select', async (t) => {
  stubDocument(t);
  const { pricing } = await loaded(PRESET_PAYLOAD);
  pricing.toggle();
  assert.equal(pricing.getSnapshot().presetId, 'sonnet-4.6');
  const html = blockOf(panelOf(open({ result: liveResult({ cRatioSource: 'saved' }), pricing })));
  assert.match(html, /<option value="sonnet-4\.6" selected/);
  assert.match(html, /<option value="haiku-4\.5">Claude Haiku 4\.5<\/option>/);
});

test('a refused write keeps the route\'s code and the draft: no_model and a rejected price print as the dock\'s own text in either language, any other refusal as the route\'s message', async (t) => {
  stubDocument(t);
  const NO_MODEL = 'Model not yet detected; retry after first API call';
  const cases = [
    [answer(false, 409, { error: 'no_model', message: NO_MODEL }), 'no_model', 'Available after the first message', '首次对话后可设置'],
    [answer(false, 400, { error: 'invalid_input', message: 'ratio (write/read) must be >= 1' }), 'invalid_input', 'Both must be above 0, and write at least read', '两项须大于 0，且写入价不低于读取价'],
    [answer(false, 503, { error: 'failed', message: 'read <refused>' }), 'failed', 'read <refused>', 'read <refused>'],
    [new Error('socket closed'), null, 'socket closed', 'socket closed'],
  ];
  for (const [reply, code, english, chinese] of cases) {
    const { pricing } = await loaded(TABLE_PAYLOAD, { 'POST /api/pricing': reply });
    pricing.input('read', '3');
    pricing.input('write', '1');
    await pricing.save();
    const snapshot = pricing.getSnapshot();
    assert.equal(snapshot.error.code, code);
    assert.equal(snapshot.data, TABLE_PAYLOAD);
    assert.deepEqual([snapshot.read, snapshot.write, snapshot.busy], ['3', '1', false]);
    pricing.toggle();
    for (const [tt, expected] of [[tEn, english], [tZh, chinese]]) {
      const html = blockOf(panelOf(open({ result: liveResult(), pricing, t: tt })));
      assert.ok(texts(html).includes(expected.replace('<', '&lt;').replace('>', '&gt;')), `${code}: ${expected}`);
      assert.ok(html.includes('role="alert"'));
    }
  }
});

test('a refused Reset keeps its code and message too', async () => {
  const { pricing } = await loaded(SAVED_PAYLOAD, { 'DELETE /api/pricing': answer(false, 409, { error: 'no_model', message: 'Model not yet detected; retry after first API call' }) });
  await pricing.reset();
  assert.deepEqual(pricing.getSnapshot().error, { code: 'no_model', message: 'Model not yet detected; retry after first API call' });
  assert.equal(pricing.getSnapshot().data, SAVED_PAYLOAD);
});

test('an error stays until the next edit or write clears it', async () => {
  const { pricing } = await loaded(TABLE_PAYLOAD, { 'POST /api/pricing': answer(false, 409, { error: 'no_model', message: 'no model' }) });
  pricing.input('read', '1');
  pricing.input('write', '2');
  await pricing.save();
  assert.equal(pricing.getSnapshot().error.message, 'no model');
  pricing.input('write', '3');
  assert.equal(pricing.getSnapshot().error, null);
});

test('a write is not sent while another is in flight, and its controls are off while it runs', async (t) => {
  stubDocument(t);
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const { pricing, calls } = await loaded(TABLE_PAYLOAD, { 'POST /api/pricing': () => gate.then(() => answer(true, 200, SAVED_PAYLOAD)) });
  pricing.input('read', '0.028');
  pricing.input('write', '0.14');
  const first = pricing.save();
  const second = pricing.save();
  assert.equal(pricing.getSnapshot().busy, true);
  pricing.toggle();
  const html = blockOf(panelOf(open({ result: liveResult(), pricing })));
  assert.ok(/<button [^>]*data-sw-price-save=""[^>]*disabled=""/.test(html) || /<button [^>]*disabled=""[^>]*data-sw-price-save=""/.test(html), 'Save is off');
  release();
  await Promise.all([first, second]);
  assert.equal(calls.length, 1);
});

test('the inputs and the buttons are wired to the controller: typing, the preset select, Save and Reset each call it', async (t) => {
  stubDocument(t);
  const { pricing } = await loaded(SAVED_PAYLOAD, { 'POST /api/pricing': SAVED_PAYLOAD, 'DELETE /api/pricing': DEFAULT_PAYLOAD });
  pricing.toggle();
  const control = await controls({ pricing, cRatioSource: 'saved' });
  control('data-sw-price-read').onChange({ target: { value: '0.5' } });
  control('data-sw-price-write').onChange({ target: { value: '2' } });
  assert.deepEqual([pricing.getSnapshot().read, pricing.getSnapshot().write], ['0.5', '2']);
  control('data-sw-price-preset').onChange({ target: { value: 'haiku-4.5' } });
  assert.equal(pricing.getSnapshot().presetId, 'haiku-4.5');
  const sent = [];
  const original = pricing.save;
  pricing.save = () => { sent.push('save'); return original(); };
  control('data-sw-price-save').onClick();
  const resetter = pricing.reset;
  pricing.reset = () => { sent.push('reset'); return resetter(); };
  control('data-sw-price-reset').onClick();
  assert.deepEqual(sent, ['save', 'reset']);
});

// --- the popover and the readings ---

test('an open popover is a named dialog the script can focus, and takes focus once placed: a hidden panel cannot, so not before, and not again on a later render', (t) => {
  const p = player(t);
  const result = liveResult();
  const html = p.render({ result, open: true, pricing: idle() });
  const dialog = /<div [^>]*role="dialog"[^>]*>/.exec(html)[0];
  assert.ok(dialog.includes('tabindex="-1"') && dialog.includes('aria-label="Session Watcher readings"'), dialog);
  assert.deepEqual(p.focused, []);
  p.view.placed = true;
  p.render({ result, open: true, pricing: idle() });
  assert.deepEqual(p.focused, ['panel']);
  p.render({ result: liveResult({ cRatioSource: 'saved' }), open: true, pricing: idle() });
  assert.deepEqual(p.focused, ['panel']);
  p.render({ result, open: false, pricing: idle() });
  assert.deepEqual(p.focused, ['panel'], 'closing by itself moves nothing');
});

test('Escape closes the popover and, once it has closed, puts focus back on the pill; a close that did not come from Escape leaves focus where the user put it', (t) => {
  const p = player(t, { placed: true });
  const closes = [];
  const props = { result: liveResult(), pricing: idle(), onOpenChange: value => closes.push(value) };
  p.render({ ...props, open: true });
  p.press('a');
  assert.deepEqual(closes, []);
  p.press('Escape');
  assert.deepEqual(closes, [false]);
  assert.deepEqual(p.focused, ['panel'], 'the pill waits for the popover to be gone');
  p.render({ ...props, open: false });
  assert.deepEqual(p.focused, ['panel', 'pill']);
  p.render({ ...props, open: true });
  p.render({ ...props, open: false });
  assert.deepEqual(p.focused, ['panel', 'pill', 'panel'], 'a close by pointer or the pill moves focus nowhere');
  p.render({ ...props, open: true });
  p.render({ ...props, open: false });
  p.unmount();
  p.press('Escape');
  assert.deepEqual(closes, [false], 'a closed dock listens for no key');
});

test('a price field holding text that is no price is marked invalid and described by the line that says so; a valid or an empty field is neither', async (t) => {
  stubDocument(t);
  const { pricing } = await loaded(SAVED_PAYLOAD);
  pricing.toggle();
  const fields = () => {
    const block = blockOf(panelOf(open({ result: liveResult({ cRatioSource: 'saved' }), pricing })));
    const tag = kind => new RegExp(`<input [^>]*data-sw-price-${kind}=""[^>]*>`).exec(block)[0];
    return { block, read: tag('read'), write: tag('write') };
  };
  pricing.input('write', 'abc');
  const bad = fields();
  assert.ok(bad.write.includes('aria-invalid="true"'), bad.write);
  const id = attr(bad.write, 'aria-describedby');
  assert.ok(id, bad.write);
  const line = new RegExp(`<p [^>]*id="${id.replace(/[:]/g, '\\$&')}"[^>]*>([^<]*)</p>`).exec(bad.block);
  assert.equal(line?.[1], 'Must be above 0', 'the described element is the error line');
  assert.ok(!bad.read.includes('aria-invalid') && !bad.read.includes('aria-describedby'), bad.read);
  pricing.input('write', '');
  const empty = fields();
  assert.ok(!empty.write.includes('aria-invalid') && !empty.write.includes('aria-describedby'), empty.write);
  pricing.input('write', '0.14');
  assert.ok(!fields().write.includes('aria-invalid'));
});

test('the dock makes its own controller over the call it was handed, and reads nothing until its popover opens', async (t) => {
  stubDocument(t);
  const calls = [];
  const call = async (endpoint, body) => { calls.push({ endpoint, body }); return { ok: true, value: { state: 'live', payload: TABLE_PAYLOAD } }; };
  const states = [];
  const { useState } = React;
  React.useState = (initial) => { const pair = useState(initial); states.push(pair[0]); return pair; };
  try {
    renderToString(React.createElement(fakes().Dock, { store: { result: liveResult(), subscribe: () => () => {} }, call, t: tEn }));
  } finally {
    React.useState = useState;
  }
  assert.deepEqual(calls, []);
  const pricing = states.find(state => typeof state?.open === 'function');
  await pricing.open();
  assert.deepEqual(calls, [{ endpoint: 'pricing', body: {} }]);
  assert.equal(pricing.getSnapshot().data, TABLE_PAYLOAD);
});

test('the readings above the block are the same under every source: the block is the last child of the popover and nothing before it changes with the source', async (t) => {
  stubDocument(t);
  const before = async (body, cRatioSource) => {
    const { pricing } = await loaded(body);
    const html = panelOf(open({ result: liveResult({ cRatioSource }), pricing }));
    return html.slice(0, html.indexOf('<div data-sw-price'));
  };
  const reference = await before(TABLE_PAYLOAD, 'table');
  assert.ok(reference.includes('Alert clock'), 'the readings are before the block');
  assert.equal(await before(DEFAULT_PAYLOAD, 'default'), reference);
  assert.equal(await before(SAVED_PAYLOAD, 'saved'), reference);
  const html = panelOf(open({ result: liveResult(), pricing: (await loaded(TABLE_PAYLOAD)).pricing }));
  assert.ok(html.lastIndexOf('<div data-sw-price') > html.indexOf('Alert clock'));
});

test('Calibrating keeps the price block under the line that says there is not enough data: the status\'s own source on the row, the editor once pricing is read; a result with no status has none', async (t) => {
  stubDocument(t);
  const calibrating = cRatioSource => liveResult({ cRatioSource, rateLamp: { reliable: false, br: null, u: 0 } });
  const bare = open({ result: calibrating('default') });
  assert.ok(texts(panelOf(bare)).includes('Not enough data yet for a reliable reading.'));
  assert.deepEqual(blockTexts(bare), ['Current model price', 'Estimated'], 'before the first read the row shows the status\'s source');
  assert.ok(bare.indexOf('Not enough data') < bare.indexOf('data-sw-price'), 'the block follows the line');
  const { pricing } = await loaded(DEFAULT_PAYLOAD);
  const read = open({ result: calibrating('default'), pricing });
  assert.ok(blockOf(panelOf(read)).includes(BODY), 'under the default the editor opens by itself');
  assert.ok(blockTexts(read).includes('glm-5.1 · short cache'));
  const table = await loaded(TABLE_PAYLOAD);
  assert.deepEqual(blockTexts(open({ result: calibrating('table'), pricing: table.pricing })), ['Current model price', 'Built-in']);
  for (const result of [null, { kind: 'state', state: 'bootstrapping' }, { kind: 'unreachable', message: 'socket closed' }]) {
    assert.ok(!open({ result }).includes('data-sw-price'), JSON.stringify(result));
  }
});

test('a status without a model is a static row and the wait line, in either language: no toggle, no editor, nothing the controller holds, and the popover reads nothing for it', async (t) => {
  const { request, calls } = fakeRequest({ 'GET /api/pricing': DEFAULT_PAYLOAD });
  const pricing = createPricing({ request });
  const p = player(t);
  const status = model => ({ result: liveResult({ model, cRatioSource: 'default', rateLamp: { reliable: false, br: null, u: 0 } }), pricing, open: true });
  const WAIT = 'Available after the first message';
  const isStatic = (html) => {
    const block = blockOf(panelOf(html));
    assert.ok(!block.includes(BODY));
    assert.ok(!/data-sw-price-(toggle|read|write|preset|save|reset|guide)/.test(block), 'no control');
    assert.ok(block.includes('data-static'));
  };
  const cold = p.render(status(''));
  assert.deepEqual(blockTexts(cold), ['Current model price', 'Estimated', WAIT]);
  isStatic(cold);
  assert.deepEqual(calls, []);
  const chinese = texts(blockOf(panelOf(open({ result: status('').result, pricing, t: tZh }))));
  assert.ok(chinese.includes('首次对话后可设置'), chinese.join('|'));

  p.render(status('glm-5.1'));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(pricing.getSnapshot().data, DEFAULT_PAYLOAD);
  assert.ok(blockOf(panelOf(open({ result: status('glm-5.1').result, pricing }))).includes(BODY), 'the named status shows the editor');
  const lost = open({ result: status('').result, pricing });
  assert.deepEqual(blockTexts(lost), ['Current model price', 'Estimated', WAIT], 'the model leaving the status shows the wait line in the same render, whatever the controller still holds');
  isStatic(lost);
});

test('a read the host refuses because its epoch has no model yet, behind a status that still names one, shows the route\'s message under the row and no editor', async (t) => {
  stubDocument(t);
  const message = 'Model not yet detected; retry after first API call';
  const pricing = createPricing({ request: fakeRequest({ 'GET /api/pricing': answer(false, 409, { error: 'no_model', message }) }).request });
  await pricing.open();
  const html = open({ result: liveResult({ cRatioSource: 'default' }), pricing });
  assert.deepEqual(blockTexts(html), ['Current model price', 'Estimated', `Could not load price settings: ${message}`]);
  assert.ok(!html.includes(BODY));
  assert.ok(!/data-sw-price-(read|write|save)/.test(html));
});

test('every key the block reads has an English and a Chinese text with the same placeholders', () => {
  const keys = Object.keys(en).filter(key => key.startsWith('dock.price.'));
  assert.ok(keys.length > 10);
  assert.deepEqual(Object.keys(zh).filter(key => key.startsWith('dock.price.')).sort(), keys.sort());
  const placeholders = text => [...text.matchAll(/\{(\w+)\}/g)].map(([, name]) => name).sort();
  for (const key of keys) assert.deepEqual(placeholders(zh[key]), placeholders(en[key]), key);
});
