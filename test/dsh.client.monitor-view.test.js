// The inner compaction monitor's view, `monitor-view.js`, and its drawer contents, `monitor-drawer.js`, rendered to a string with the external-store hooks' server snapshots: the monitor store's states, the list's rows with the slot rows of the expanded attempts, and the call and slot drawers' pages.
// The details the pages show are what `createMonitorAccess` answers over logs the events helper builds, read with the checkout `SW_DSH_CHECKOUT` names; without it those cases skip.
// A server render proves the markup and the locale keys it asks for and which resource handles it reads; the effects, the clicks, the subscriptions' updates, the scroll and the drag glue are not run, so a handle's change of result and the cleanup of a subscription are for source review and the live gates.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import React from 'react';
import { renderToString } from 'react-dom/server';
import { InnerCompactionView, MonitorSplit, MonitorList, MonitorDrawer, MonitorToolbar } from '../dsh/src/client/monitor-view.js';
import { SettlementDetail, PagedDetail, CallDetail, OverviewPage, RequestPage, ResponsePage, SummariesPage, CarriedPage, QuotePage, UsagePage, TimingPage, SlotOverviewPage, SlotSummaryPage, SlotSourcePage, SlotToolsPage, SlotUsagePage,
  HandoffOverviewPage, HandoffSummaryPage, HandoffFilesPage, HandoffTurnsPage, HandoffLineagePage, ScoreOverviewPage, ScoreChangesPage, AuxiliaryUsagePage } from '../dsh/src/client/monitor-drawer.js';
import { en, zh } from '../dsh/src/client/locales.js';
import { createViewState, reduceView, flattenRows as flattenWith, isOpen } from '../dsh/src/client/monitor-state.js';
import { createMonitorStores } from '../dsh/src/client/monitor-store.js';
import { listWireOf } from '../lib/compaction-wire.js';
import { innerQuote } from '../lib/inner-seal/quote.js';
import { innerMonitorProjection, createMonitorAccess, PREVIEW_SOURCE_CHARS } from '../dsh/src/inner-monitor-read.js';
import { prunedRecordOf } from '../lib/inner-seal/carrier-data.js';
import { FilesView, CarriedFiles, SelectionFiles } from '../dsh/src/client/monitor-files.js';
import { readFilesOf, createFilesState, reduceFiles } from '../dsh/src/client/monitor-files-model.js';
import { assistantMessage, compactionPrune, innerAttempt, innerCall, innerEnd, innerSealCarrier, loadMessage, loadPayload, loadReads, prunedResult, requestHeader, sessionLog, toolResult, userMessage } from './helpers/dsh-events.js';
import { attemptRow, warmed, callPayload, slotRow, slotValue, handoffRow, handoffPayload, scoreRow, scorePayload, settlementValue, idleTargetReader, HANDOFF_TIME } from './helpers/dsh-monitor-wire.js';

/** What the host prices of the attempts and handoffs, `{ payback, settlements }` as the list reads it of the rows' answer. */
function computedOf(attempts, handoffs = []) {
  const { payback, settlements } = listWireOf(attempts, handoffs);
  return { payback, settlements };
}
/** The list's rows over those results; a test of what the rows read of them names its own. */
const flattenRows = (attempts, slotsByAttempt, state, handoffs = [], turns = {}, scores = [], walletAlerts = [], gates = [], computed = computedOf(attempts, handoffs)) => (
  flattenWith(attempts, slotsByAttempt, state, handoffs, turns, scores, walletAlerts, gates, computed));

/** The translate: the key itself, followed by its parameters where there are any; `listener`, while set, hears each key asked with the names of its parameters. */
let listener = null;
const t = (key, params) => {
  listener?.(key, Object.keys(params ?? {}));
  return params === undefined ? key : `${key}(${Object.entries(params).map(([name, value]) => `${name}=${value}`).join(',')})`;
};

/** A store handle at `result`, as the stores hand it: a retained result and a subscription that never calls back. */
const handleAt = result => ({ result, subscribe: () => () => {} });

/** The session's store as the stores hand it: a retained result and a subscription that never calls back; each read of either is recorded into `touched`. */
const sessionAt = (result, touched = []) => ({
  get result() { touched.push('session.result'); return result; },
  subscribe: () => { touched.push('session.subscribe'); return () => {}; },
});

/** The identity a monitor's resource handle is looked up by, as the store keys it. */
const resourceKey = ({ endpoint, attempt, handoff, score, slot }) => JSON.stringify([endpoint, attempt ?? handoff ?? score, slot ?? null]);

/** A monitor whose rows handle answers `rows` and whose `resources` (results by `resourceKey`) answer the details; each read of either is recorded into `touched`. */
function monitorAt(rows, resources = {}, touched = []) {
  return {
    rows: { get result() { touched.push('rows.result'); return rows; }, subscribe: () => { touched.push('rows.subscribe'); return () => {}; } },
    resource: (identity) => { touched.push(resourceKey(identity)); return handleAt(resources[resourceKey(identity)] ?? null); },
    settlementTarget: idleTargetReader,
    settlementPruned: idleTargetReader,
  };
}

const renderView = (monitor = monitorAt(null)) => renderToString(React.createElement(InnerCompactionView, { monitor, t }));

// ── The list ──────────────────────────────────────────────────────────────────

// An attempt committed, one failed with a reason and one still generating, as the host's rows give them.
const committed = attemptRow(1, { stepN: 8, trigger: { q: 1.0377949146956498, kappa: 1.1284536821382138 } });
const failed = attemptRow(2, { status: 'failed', reason: 'the response has no finish chunk', slots: null, endedAt: 1_802 });
const running = attemptRow(3, { status: 'generating', endedAt: null, slots: null, call: { state: 'generating', endedAt: null, finish: null, output: null, usage: null } });
const NOW = 3_503;

const textOf = html => html.replace(/<[^>]*>/g, '').replace(/&quot;/g, '"').replace(/&#x27;/g, '\'').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>');

/** The rows of rendered list markup: each row's attributes by name, the text of its parts by `data-part` (absent where the row has no such part) and its preview markup. */
function parseRows(html) {
  return html.split(/(?=<div\b[^>]*class="sw-mon-row")/).slice(1)
    .map((chunk) => {
      const attributes = Object.fromEntries([...(/^<div\b([^>]*)>/.exec(chunk)?.[1] ?? '').matchAll(/([\w-]+)="([^"]*)"/g)].map(([, name, value]) => [name, value]));
      const parts = Object.fromEntries([...chunk.matchAll(/<span\b[^>]*data-part="(\w+)"[^>]*>([^<]*)<\/span>/g)].map(([, part, content]) => [part, textOf(content)]));
      const titles = Object.fromEntries([...chunk.matchAll(/<span\b([^>]*)data-part="(\w+)"([^>]*)>/g)].map(([, before, part, after]) => [part, `${before}${after}`]));
      return { attributes, parts, titles, markup: chunk, preview: /<div\b[^>]*class="sw-mon-preview"[^>]*>.*?<\/div>/s.exec(chunk)?.[0] };
    })
    .filter(row => row.attributes['data-identity'] !== undefined);
}

/** The input and response previews of a row, the response null where the row shows none. */
function previewsOf(row) {
  const side = name => new RegExp(`<span class="sw-mon-${name}[^"]*"[^>]*>(.*?)</span>`).exec(row.preview)?.[1];
  return { input: textOf(side('in') ?? ''), output: side('out') === undefined ? null : textOf(side('out')) };
}

/** A view state with the groups of the attempts `ids` opened, which a group is not by default. */
const opening = (...ids) => ids.reduce((state, attemptId) => reduceView(state, { type: 'toggle', attemptId, open: false }), createViewState());

function renderList(attempts, { slots = {}, state = createViewState(), now = NOW } = {}) {
  return renderToString(React.createElement(MonitorList, {
    rows: flattenRows(attempts, slots, state), selected: state.selected?.identity ?? null, now, dispatch: () => {}, t,
  }));
}

test('a parent row carries its status, its own time, its step count, its estimate outcome and the usage of its call, with its seq, as meta beside the title, and a call or slot row carries none of them', () => {
  const slots = { 1: [slotRow(10)] };
  const state = [1, 3].reduce((view, attemptId) => reduceView(view, { type: 'toggle', attemptId, open: false }), createViewState());

  const byIdentity = Object.fromEntries(parseRows(renderList([committed, failed, running], { slots, state, now: NOW })).map(row => [row.attributes['data-identity'], row]));

  assert.deepEqual(
    [byIdentity['attempt:1'].parts.status, byIdentity['attempt:1'].parts.time, byIdentity['attempt:1'].parts.step, byIdentity['attempt:1'].parts.usage, byIdentity['attempt:1'].parts.seq],
    ['monitor.status.committed', '900 ms', 'monitor.meta.step(count=8)', 'monitor.usage.cell(output=600)', 'monitor.overview.seq(seq=1)'],
  );
  assert.match(byIdentity['attempt:1'].titles.step, /title="monitor\.meta\.step\.title"/);
  assert.deepEqual([byIdentity['attempt:2'].parts.step, byIdentity['attempt:3'].parts.step], ['—', '—'], 'a dash where the attempt was recorded without a step count');
  assert.equal(byIdentity['attempt:1'].parts.estimate, 'monitor.meta.estimate(q=1.04)');
  assert.match(byIdentity['attempt:1'].titles.estimate, /title="monitor\.meta\.estimate\.kappa\.title\(kappa=1\.13\)"/);
  assert.deepEqual([byIdentity['attempt:2'].parts.estimate, byIdentity['attempt:3'].parts.estimate], ['—', '—'], 'a dash where the attempt was recorded without a quote');
  assert.match(byIdentity['attempt:1'].markup, /data-status="committed"/);
  assert.match(byIdentity['attempt:1'].titles.usage, /title="monitor\.usage\.title\(output=600,cacheRead=400,cacheWrite=20\)"/, 'the output and the cache usage are on the item as its title, the input is shown nowhere on the row');
  assert.match(byIdentity['attempt:1'].titles.time, /title="monitor\.meta\.time"/);
  assert.equal(byIdentity['attempt:2'].parts.status, 'monitor.status.failed');
  assert.equal(byIdentity['attempt:2'].parts.time, '800 ms');
  assert.deepEqual(
    [byIdentity['attempt:3'].parts.status, byIdentity['attempt:3'].parts.time, byIdentity['attempt:3'].parts.usage],
    ['monitor.status.generating', '2.5 s', '—'],
    'a running attempt reads the clock handed in, and has no usage yet',
  );
  for (const identity of ['call:3', 'slot:1:10']) {
    for (const part of ['status', 'time', 'step', 'estimate', 'usage', 'range', 'miss', 'context', 'seq']) assert.equal(byIdentity[identity].parts[part], undefined, `${identity} repeats no ${part}`);
    assert.equal(byIdentity[identity].markup.includes('sw-mon-status'), false, identity);
  }
});

test('a parent row previews its call\'s response only while it is folded, the call row previews the response alone, and neither carries the input in text or in a hover title; no response, no preview line', () => {
  const noResponse = attemptRow(4, { status: 'generating', endedAt: null, slots: null, call: { state: 'generating', endedAt: null, finish: null, output: null, usage: null } });
  const attempts = [committed, failed, noResponse];
  const folded = createViewState();

  const byIdentity = Object.fromEntries(parseRows(renderList(attempts, { state: reduceView(folded, { type: 'toggle', attemptId: 4, open: false }) })).map(row => [row.attributes['data-identity'], row]));
  const opened = Object.fromEntries(parseRows(renderList(attempts, { state: reduceView(folded, { type: 'toggle', attemptId: 1, open: false }) })).map(row => [row.attributes['data-identity'], row]));

  assert.deepEqual(previewsOf(byIdentity['attempt:1']), { input: '', output: '["note one","note two"]' }, 'a folded parent shows the response');
  assert.deepEqual(previewsOf(byIdentity['attempt:2']), { input: '', output: 'the response has no finish chunk' }, 'a folded failed parent shows the reason');
  assert.equal(byIdentity['attempt:4'].preview, undefined, 'an open parent shows no preview, and without a response its call row shows none either');
  assert.equal(byIdentity['call:4'].preview, undefined, 'no response, no preview line');
  assert.equal(opened['attempt:1'].preview, undefined, 'an unfolded parent shows no preview');
  assert.deepEqual(previewsOf(opened['call:1']), { input: '', output: '["note one","note two"]' }, 'its call row carries the response');
  for (const row of [byIdentity['attempt:1'], opened['call:1']]) {
    assert.equal(row.markup.includes('summarize the history'), false, `${row.attributes['data-identity']} shows no input anywhere`);
    assert.equal(row.preview.includes('sw-mon-in'), false);
    assert.equal(row.preview.includes('sw-mon-arrow'), false);
    assert.match(row.preview, /title="\[&quot;note one&quot;,&quot;note two&quot;\]"/, 'the hover title is the response');
  }
});

// ── The details the host's producers answer ───────────────────────────────────

// The detail fixtures are what `createMonitorAccess` answers over logs built with the events helper, read with the checkout's own record and stream readers, so they have the shapes the host sends; without the checkout the cases that need them skip.
const CHECKOUT = process.env.SW_DSH_CHECKOUT;
const LIBS = { session: 'packages/core/session-store/lib/index.js', llm: 'packages/llm/llm/lib/index.js' };
const skip = !CHECKOUT ? 'SW_DSH_CHECKOUT is unset'
  : Object.values(LIBS).find(path => !existsSync(join(CHECKOUT, path)))?.replace(/^/, 'SW_DSH_CHECKOUT names no ') ?? false;
const [sessionPackage, llmPackage] = skip ? [] : await Promise.all(Object.values(LIBS).map(path => import(pathToFileURL(join(CHECKOUT, path)).href)));
const kit = skip ? null : {
  pluginRecordOf: sessionPackage.pluginRecordOf, assembleAssistantStream: llmPackage.assembleAssistantStream, lastAssistantStreamChunk: llmPackage.lastAssistantStreamChunk,
};
const projection = skip ? null : innerMonitorProjection(kit);

const SESSION = 's-detail';
const PROMPT = 'Write concise continuity notes for the listed parts of this ongoing task.';
const CALL_SPAN_MS = 2_500;
const STREAM_T0 = 1_700_000_000_000;
const TOOLS = [{ name: 'read', description: 'Read a file.', parameters: { type: 'object', properties: { file_path: { type: 'string' } } } }];
const OPTIONS = { provider: 'deepseek', model: 'deepseek-v4-pro', purpose: 'inner-compaction', sessionId: SESSION };

// The compact stream the real accumulator keeps of `chunks`, a tick apart.
function streamOf(chunks) {
  const accumulator = new llmPackage.AssistantStreamAccumulator();
  chunks.forEach((chunk, tick) => accumulator.push({ time: STREAM_T0 + tick, chunk }));
  return accumulator.snapshot();
}
const textChunks = text => [{ type: 'block-start', index: 0, blockType: 'text' }, { type: 'text-delta', index: 0, text }, { type: 'block-end', index: 0, block: { type: 'text', text } }];
const USAGE_CHUNK = { type: 'usage', usage: { inputTokens: 120, outputTokens: 30, totalTokens: 950, cacheReadTokens: 800 } };
const STOP = { type: 'finish', reason: { kind: 'stop' } };
const answer = text => streamOf([...textChunks(text), USAGE_CHUNK, STOP]);

// The wire is JSON: a detail reaches the page as the host's answer parsed from text.
const wire = value => JSON.parse(JSON.stringify(value));
const readyOf = value => ({ kind: 'ready', value: wire(value) });

// A request header that defines `tools`, as the log keeps it ahead of the first request.
function headerOf(tools) {
  const header = requestHeader();
  return { ...header, data: { ...header.data, header: { ...header.data.header, ...(tools === undefined ? {} : { tools }) } } };
}

// A conversation of two counted steps: the header, the ask, a reply that calls `read`, the result and the pruner's replacement of it, and a last reply. The surface the call saw is the ask, the first reply, the replacement and the last reply.
function conversation({ tools = TOOLS } = {}) {
  const header = headerOf(tools);
  const ask = userMessage({ text: 'please work' });
  const first = assistantMessage({ text: 'reading', toolCalls: [{ id: 'call-1', name: 'read', arguments: '{"file_path":"a.js"}' }], step: 1 });
  const original = toolResult({ callId: 'call-1', text: 'the whole file', step: 1 });
  const replacement = prunedResult(original, { text: 'file pruned' });
  const last = assistantMessage({ text: 'done', step: 2 });
  const range = [ask.seq, first.seq, replacement.seq, last.seq];
  const slots = [
    { seqs: [ask.seq], text: 'asked for work' },
    { seqs: [first.seq, original.seq, replacement.seq], text: 'read the file' },
    { seqs: [last.seq], text: '' },
  ];
  return { header, ask, first, original, replacement, last, source: [ask, first, original, replacement, last], range, slots };
}

const requestOf = (conv, overrides = {}) => ({ options: OPTIONS, headerSeq: conv.header.seq, tools: { count: TOOLS.length }, ...overrides });

// The log of an attempt over `conv` and what the producer reads of it. `stream` is the call's compact stream, null for an attempt that never got one, and `end` an end record's `{ outcome, reason }`; with neither and a carrier the attempt committed, its carrier stating `changes` as B when given.
function attemptOver(conv, { stream = answer('["asked","read",""]'), end, request = requestOf(conv), committed = end === undefined && stream !== null, thrown, changes, data, carrierCache } = {}) {
  const start = innerAttempt({ range: conv.range, tail: PROMPT, request });
  const call = stream === null ? [] : [innerCall({ range: conv.range, tail: PROMPT, stream, endedAt: start.time + CALL_SPAN_MS, attempt: start.seq, thrown, carrierCache })];
  const ending = end === undefined ? [] : [innerEnd({ attempt: start.seq, ...end })];
  const sealed = committed ? [compactionPrune(conv.ask), innerSealCarrier({ sourceEventSeqs: [call[0].seq, ...conv.range, conv.original.seq], slots: conv.slots, changes, data })] : [];
  const log = [conv.header, ...conv.source, start, ...call, ...ending, ...sealed];
  return { start, log };
}

const fold = events => events.reduce((state, event) => projection.apply(state, event), projection.init());

// The access over the log `events`, with the registry's `live` entries.
function accessOver(events, live = []) {
  return createMonitorAccess({
    sessionOf: id => (id === SESSION ? {} : undefined), readMonitor: () => fold(events), live: () => live, kit,
    readSession: async () => ({ events: structuredClone(events) }), readStored: async () => undefined,
  });
}
const callOf = async (log, attempt, live) => wire(await accessOver(log, live).call(SESSION, attempt));

// ── The drawer ────────────────────────────────────────────────────────────────

const callKey = attempt => resourceKey({ endpoint: 'inner-monitor/call', attempt });

function renderDrawer(state, resources = {}, { now = NOW, ordinals = {}, payback } = {}) {
  return renderToString(React.createElement(MonitorDrawer, { state, monitor: monitorAt(null, resources), ordinals, payback, now, dispatch: () => {}, t }));
}
const selectCall = attemptId => reduceView(createViewState(), { type: 'select', kind: 'call', attemptId });

/** The facts a page lists, as its terms and descriptions in order. */
const factsOf = html => [...html.matchAll(/<dt>(.*?)<\/dt><dd>(.*?)<\/dd>/g)].map(([, term, description]) => [textOf(term), textOf(description)]);
const factOf = (html, term) => factsOf(html).find(([name]) => name === term)?.[1];
/** The drawer header's subtitle line, its text, or undefined where the markup has none. */
const subtitleOf = html => { const found = /<p class="sw-mon-drawer-sub">(.*?)<\/p>/.exec(html); return found === null ? undefined : textOf(found[1]); };

test('the overview of an attempt that never got a response reads its selection from the request\'s options, the effort only where the caller gave one, and names the records the attempt has', { skip }, async () => {
  const conv = conversation();
  const { start, log } = attemptOver(conv, { stream: null, end: { outcome: 'failed', reason: 'the summary request was refused' }, request: requestOf(conv, { options: { ...OPTIONS, reasoningEffort: 'high' } }) });
  const detail = await callOf(log, start.seq);
  assert.equal(detail.response, null, 'the producer answers no response for an attempt with no call');
  assert.equal('selection' in detail.row, false, 'the row carries no selection of its own');

  const html = renderToString(React.createElement(OverviewPage, { detail, t }));

  assert.deepEqual(factsOf(html), [
    ['monitor.overview.status', 'monitor.status.failed'],
    ['monitor.overview.callState', 'monitor.callState.absent'],
    ['monitor.overview.carrierCache', 'monitor.carrierCache.unobserved'],
    ['monitor.overview.recordStart', `monitor.overview.seq(seq=${start.seq})`],
    ['monitor.overview.recordCall', 'monitor.notRecorded'],
    ['monitor.overview.recordEnd', `monitor.overview.seq(seq=${start.seq + 1})`],
    ['monitor.overview.recordCarrier', 'monitor.notRecorded'],
    ['monitor.overview.provider', 'deepseek'],
    ['monitor.overview.model', 'deepseek-v4-pro'],
    ['monitor.overview.effort', 'high'],
    ['monitor.overview.range', `monitor.overview.rangeValue(first=${conv.range[0]},last=${conv.range.at(-1)},count=4)`],
    ['monitor.overview.finish', 'monitor.notRecorded'],
    ['monitor.overview.endReason', 'the summary request was refused'],
  ]);
  const bare = attemptOver(conv, { stream: null, end: { outcome: 'failed', reason: 'x' } });
  const unprovided = renderToString(React.createElement(OverviewPage, { detail: await callOf(bare.log, bare.start.seq), t }));
  assert.equal(factOf(unprovided, 'monitor.overview.effort'), undefined, 'an effort the caller did not give is not filled in');
  assert.equal(factOf(unprovided, 'monitor.overview.provider'), 'deepseek');
});

test('the drawer reads the resource of the selected identity, a call\'s from the call endpoint and a slot\'s from the slot endpoint, and not what any visible row or another identity holds', { skip }, async () => {
  const conv = conversation();
  const one = attemptOver(conv, { request: requestOf(conv, { options: { ...OPTIONS, model: 'model-one' } }) });
  const two = attemptOver(conv, { request: requestOf(conv, { options: { ...OPTIONS, model: 'model-two' } }) });
  const resources = {
    [callKey(one.start.seq)]: readyOf(await callOf(one.log, one.start.seq)),
    [callKey(two.start.seq)]: readyOf(await callOf(two.log, two.start.seq)),
  };

  assert.equal(factOf(renderDrawer(selectCall(one.start.seq), resources), 'monitor.overview.model'), 'model-one');
  assert.equal(factOf(renderDrawer(selectCall(two.start.seq), resources), 'monitor.overview.model'), 'model-two');
  assert.ok(renderDrawer(selectCall(999), resources).includes('data-sw-monitor-notice="detail-loading"'), 'an identity no resource answers is not shown another\'s detail');
});

// A translate over a real dictionary of the plugin, with its `{name}` placeholders filled.
const localized = dictionary => (key, params) => dictionary[key].replace(/\{(\w+)\}/g, (_, name) => String(params?.[name]));

test('a drawer is titled by the display ordinal of its attempt and states the raw id beside the title in its header line: the attempt\'s id for a call, the slot\'s key for a slot, readable without hovering and before the detail is answered', () => {
  const ordinals = { 31: { epoch: 1, ordinal: 1 }, 207: { epoch: 1, ordinal: 2 } };
  const call = renderDrawer(selectCall(207), {}, { ordinals });
  const slot = renderDrawer(reduceView(createViewState(), { type: 'select', kind: 'slot', attemptId: 207, slotKey: 4_410 }), {}, { ordinals });

  assert.match(call, /<h2\b[^>]*>monitor\.drawer\.call\(epoch=1,ordinal=2\)<\/h2>/);
  assert.match(slot, /<h2\b[^>]*>monitor\.drawer\.slot\(epoch=1,ordinal=2\)<\/h2>/);
  assert.equal(subtitleOf(call), 'monitor.drawer.attemptId(id=207)');
  assert.equal(subtitleOf(slot), 'monitor.drawer.slotKey(id=4410)', 'a slot states its first event alone, not the attempt\'s id');
  for (const html of [call, slot]) {
    assert.match(html, /<div class="sw-mon-drawer-head"><h2\b[^>]*>[^<]*<\/h2><p class="sw-mon-drawer-sub">[^<]*<\/p><button/, 'the title, the id and the close button are the one header line, in that order');
  }
  assert.equal(call.includes('title='), false, 'no value rests on a hover title');
  assert.match(renderDrawer(selectCall(999), {}, { ordinals }), /<h2\b[^>]*>monitor\.drawer\.call\(epoch=—,ordinal=—\)<\/h2>/, 'an attempt the list does not hold gets the neutral marker, not its seq');
});

// ── The call's pages ──────────────────────────────────────────────────────────

const pageHtml = (Page, detail, props = {}) => renderToString(React.createElement(Page, { detail, now: NOW, t, ...props }));

/** The section of rendered markup marked `name`, its markup, or undefined. */
const sectionOf = (html, name) => new RegExp(`<section\\b[^>]*data-sw-section="${name}"[^>]*>(.*?)</section>`, 's').exec(html)?.[1];

test('the request page shows the options the caller gave, the count of earlier messages, the C tail in full and the sequence numbers, with no note on what it is not', { skip }, async () => {
  const conv = conversation();
  const { start, log } = attemptOver(conv, { request: requestOf(conv, { options: { ...OPTIONS, reasoningEffort: 'low' }, messages: { count: 6, tail: { role: 'user', content: [{ type: 'text', text: `${PROMPT}\n<b>two lines & more</b>` }] } } }) });

  const html = pageHtml(RequestPage, await callOf(log, start.seq));

  assert.equal(html.includes('monitor.request.projection'), false);
  assert.deepEqual(factsOf(sectionOf(html, 'options')), [
    ['provider', 'deepseek'], ['model', 'deepseek-v4-pro'], ['purpose', 'inner-compaction'], ['sessionId', SESSION], ['reasoningEffort', 'low'],
  ]);
  const messages = sectionOf(html, 'messages');
  assert.ok(messages.includes('monitor.request.messages(count=6)'));
  assert.equal(messages.includes('monitor.request.historyNote'), false);
  assert.ok(messages.includes('<pre class="sw-mon-pre">'), 'the tail is set in a preformatted block');
  assert.ok(textOf(messages).includes(`${PROMPT}\n<b>two lines & more</b>`), 'the tail is whole, its markup characters shown and not interpreted');
  assert.equal(messages.includes('<b>'), false, 'the tail\'s markup characters are escaped');
  assert.equal(html.includes('please work'), false, 'no body of the history the call summarized is shown here');
  assert.deepEqual(factsOf(sectionOf(html, 'sequence')), [['monitor.request.throughSeq', String(conv.range.at(-1))], ['monitor.request.headerSeq', String(conv.header.seq)]]);
});

test('the request page lists the tool history the call updated, a message id with the names it added, and nothing where the request carried none', { skip }, async () => {
  const conv = conversation();
  const { start, log } = attemptOver(conv, { request: requestOf(conv, { toolHistory: { updates: [{ messageId: 'message-4', additions: ['read', 'edit'] }] } }) });

  const history = sectionOf(pageHtml(RequestPage, await callOf(log, start.seq)), 'toolHistory');

  assert.deepEqual(factsOf(history), [['message-4', 'read, edit']]);
  const plain = attemptOver(conv);
  assert.equal(sectionOf(pageHtml(RequestPage, await callOf(plain.log, plain.start.seq)), 'toolHistory'), undefined);
});

// A response that ran to a tool call: a text, then a call of `bash`, then the stop and the usage.
const toolCallStream = text => streamOf([
  ...textChunks(text),
  { type: 'block-start', index: 1, blockType: 'tool-call' },
  { type: 'tool-call-delta', index: 1, id: 'call-9', name: 'bash', argumentsDelta: '{"cmd":"rm -rf <b>/</b>"}' },
  { type: 'block-end', index: 1, block: { type: 'tool-call', id: 'call-9', name: 'bash', arguments: '{"cmd":"rm -rf <b>/</b>"}' } },
  USAGE_CHUNK, { type: 'finish', reason: { kind: 'tool-calls' } },
]);

test('the response page of a failed attempt puts the recorded outcome above the assembled blocks and keeps the raw stream folded below them; a truncated array and a tool call stay blocks of text and data, no slot', { skip }, async () => {
  const conv = conversation();
  const reason = 'inner seal of session s failed: the response called a tool';
  const { start, log } = attemptOver(conv, { stream: toolCallStream('["asked","read"'), end: { outcome: 'failed', reason }, committed: false });
  const detail = await callOf(log, start.seq);

  const html = pageHtml(ResponsePage, detail);

  const outcome = sectionOf(html, 'outcome');
  assert.ok(textOf(outcome).includes(reason), 'the whole reason is shown');
  const assembled = sectionOf(html, 'assembled');
  assert.ok(html.indexOf('data-sw-section="outcome"') < html.indexOf('data-sw-section="assembled"'), 'the recorded outcome is above the assembled blocks');
  assert.ok(html.indexOf('data-sw-section="assembled"') < html.indexOf('data-sw-section="raw"'), 'the raw stream is below them');
  assert.ok(assembled.includes('monitor.response.assembled'), 'the blocks are labelled as the validation sees them');
  assert.ok(textOf(assembled).includes('["asked","read"'), 'the truncated array is a text block as it is');
  const call = /<div\b[^>]*data-block="tool-call"[^>]*>(.*?)<\/div>/s.exec(assembled)?.[1] ?? '';
  assert.ok(call.includes('monitor.block.toolCall(name=bash)'));
  assert.equal(call.includes('monitor.block.displayOnly'), false, 'a tool call carries no tag, and is shown and never run');
  assert.equal(call.includes('sw-mon-tag'), false);
  assert.ok(textOf(call).includes('{"cmd":"rm -rf <b>/</b>"}') && !call.includes('<b>'), 'its arguments are the raw string, escaped');
  const raw = sectionOf(html, 'raw');
  assert.match(raw, /<details\b[^>]*>\s*<summary\b[^>]*>monitor\.response\.raw\(count=\d+\)<\/summary>/);
  assert.ok(textOf(raw).includes('"type": "text-chunks"') || textOf(raw).includes('"type": "chunk"'), 'the compact records are shown as recorded');
});

// The keys a render asks for, recorded while `render` runs.
function keysAsked(render) {
  const keys = new Set();
  listener = key => keys.add(key);
  try {
    render();
  } finally {
    listener = null;
  }
  return keys;
}

test('a cancelled attempt keeps its recorded cause on the overview and the response page under the same neutral outcome keys a failed one uses, none of which claims the cancellation caused anything', { skip }, async () => {
  const conv = conversation();
  const noCall = attemptOver(conv, { stream: null, end: { outcome: 'cancelled', reason: 'user' } });
  const withCall = attemptOver(conv, { stream: answer('["a"'), end: { outcome: 'cancelled', reason: 'hook: stop it' }, committed: false, thrown: 'aborted' });

  for (const [{ start, log }, cause] of [[noCall, 'user'], [withCall, 'hook: stop it']]) {
    const detail = await callOf(log, start.seq);
    assert.equal(detail.row.status, 'cancelled');
    const keys = keysAsked(() => { pageHtml(OverviewPage, detail); pageHtml(ResponsePage, detail); });
    const overview = pageHtml(OverviewPage, detail);
    const response = pageHtml(ResponsePage, detail);

    assert.equal(factOf(overview, 'monitor.overview.endReason'), cause, 'the recorded cause is kept whole');
    assert.ok(textOf(sectionOf(response, 'outcome')).includes(cause));
    assert.ok(keys.has('monitor.overview.endReason') && keys.has('monitor.response.outcome'));
    assert.deepEqual([...keys].filter(key => /failure|failed|cause|because/i.test(key)), [], 'no key names a failure or a cause');
  }
  assert.equal(factOf(pageHtml(OverviewPage, await callOf(withCall.log, withCall.start.seq)), 'monitor.overview.thrown'), 'aborted', 'the call\'s thrown text is kept apart from the end reason');
});

test('the response page of an attempt in flight shows the blocks the stream holds so far, with no outcome section and no note on the snapshot', { skip }, async () => {
  const conv = conversation();
  const { start, log } = attemptOver(conv, { stream: null, committed: false });
  const entry = { attempt: start.seq, phase: 'generating', endedAt: null, request: start.data.request, tools: TOOLS, stream: () => streamOf([{ type: 'block-start', index: 0, blockType: 'text' }, { type: 'text-delta', index: 0, text: '["asked",' }]) };
  const detail = await callOf(log, start.seq, [entry]);
  assert.equal(detail.response.live, true);

  const html = pageHtml(ResponsePage, detail);

  assert.equal(html.includes('data-sw-snapshot'), false);
  assert.equal(html.includes('monitor.response.snapshot'), false);
  assert.equal(sectionOf(html, 'outcome'), undefined);
  assert.ok(textOf(sectionOf(html, 'assembled')).includes('["asked",'), 'the text so far is a block');
  assert.ok(textOf(sectionOf(html, 'raw')).includes('text-chunks') && textOf(sectionOf(html, 'raw')).includes('asked'), 'the stream so far is shown as recorded');
});

test('an attempt in its validating phase keeps the end of its call and the blocks of its finished stream, none of it worded as a stream still running', { skip }, async () => {
  const conv = conversation();
  const { start, log } = attemptOver(conv, { stream: null, committed: false });
  const entry = { attempt: start.seq, phase: 'validating', endedAt: start.time + CALL_SPAN_MS, request: start.data.request, tools: TOOLS, stream: () => answer('["asked","read",""]') };
  const detail = await callOf(log, start.seq, [entry]);
  assert.equal(detail.row.status, 'validating');
  assert.equal(detail.response.live, true, 'the host marks every registry entry live');

  const keys = keysAsked(() => { pageHtml(ResponsePage, detail); pageHtml(TimingPage, detail); });
  const response = pageHtml(ResponsePage, detail);
  const timing = pageHtml(TimingPage, detail, { now: start.time + 60_000 });

  assert.equal(keys.has('monitor.response.snapshot'), false);
  assert.deepEqual([...keys].filter(key => /live|stream(ing)?$/i.test(key)), [], 'no key says the response is live or still streaming');
  assert.ok(textOf(sectionOf(response, 'assembled')).includes('["asked","read",""]'), 'the finished stream reads as its blocks');
  assert.equal(factOf(timing, 'monitor.timing.callEnd'), isoOf(start.time + CALL_SPAN_MS), 'the call\'s end is kept');
  assert.equal(factOf(timing, 'monitor.timing.callElapsed'), '2.5 s', 'the call\'s span stops at its end while the clock moves on');
});

test('the usage page shows the four numbers the reducer folds and, apart, the usage chunk as streamed; where there is no call or no usage chunk each reads not recorded', { skip }, async () => {
  const conv = conversation();
  const done = attemptOver(conv);
  const html = pageHtml(UsagePage, await callOf(done.log, done.start.seq));

  assert.deepEqual(factsOf(sectionOf(html, 'folded')), [
    ['monitor.usage.input', '120 token'], ['monitor.usage.output', '30 token'], ['monitor.usage.cacheRead', '800 token'], ['monitor.usage.cacheWrite', '0 token'],
  ]);
  assert.ok(textOf(sectionOf(html, 'raw')).includes('"inputTokens": 120') && textOf(sectionOf(html, 'raw')).includes('"cacheReadTokens": 800'), 'the chunk is shown as streamed');

  const silent = attemptOver(conv, { stream: streamOf([...textChunks('["a"]'), STOP]) });
  const noUsage = pageHtml(UsagePage, await callOf(silent.log, silent.start.seq));
  assert.ok(sectionOf(noUsage, 'folded').includes('monitor.notRecorded') && sectionOf(noUsage, 'raw').includes('monitor.notRecorded'));
  assert.equal(sectionOf(noUsage, 'folded').includes('<dl'), false);

  const bare = attemptOver(conv, { stream: null, end: { outcome: 'failed', reason: 'refused' } });
  const detail = await callOf(bare.log, bare.start.seq);
  assert.equal(detail.usage, null);
  const noCall = pageHtml(UsagePage, detail);
  assert.ok(sectionOf(noCall, 'folded').includes('monitor.notRecorded') && sectionOf(noCall, 'raw').includes('monitor.notRecorded'));
});

const isoOf = ms => new Date(ms).toISOString();

test('the timing page lists the attempt\'s and the call\'s start, end and span apart, and the first response\'s observed time on its own, with no note', { skip }, async () => {
  const conv = conversation();
  const { start, log } = attemptOver(conv);
  const carrier = log.at(-1);

  const html = pageHtml(TimingPage, await callOf(log, start.seq));

  assert.deepEqual(factsOf(html), [
    ['monitor.timing.attemptStart', isoOf(start.time)],
    ['monitor.timing.attemptEnd', isoOf(carrier.time)],
    ['monitor.timing.attemptElapsed', `${((carrier.seq - start.seq) * 1000 / 1000).toFixed(1)} s`],
    ['monitor.timing.callStart', isoOf(start.time)],
    ['monitor.timing.callEnd', isoOf(start.time + CALL_SPAN_MS)],
    ['monitor.timing.callElapsed', '2.5 s'],
    ['monitor.timing.firstChunk', isoOf(STREAM_T0)],
  ]);
  assert.equal(html.includes('monitor.timing.firstNote'), false);
  assert.notEqual(isoOf(STREAM_T0), isoOf(start.time), 'the fixture\'s first chunk time differs from the start, so the two are not conflated');
});

test('the timing page of an attempt in flight reads the clock it is given for the spans still running, and shows an end it has none of as not recorded', { skip }, async () => {
  const conv = conversation();
  const live = attemptOver(conv, { stream: null, committed: false });
  const entry = { attempt: live.start.seq, phase: 'generating', endedAt: null, request: live.start.data.request, tools: TOOLS, stream: () => streamOf([{ type: 'block-start', index: 0, blockType: 'text' }]) };
  const running = pageHtml(TimingPage, await callOf(live.log, live.start.seq, [entry]), { now: live.start.time + 3_000 });
  assert.equal(factOf(running, 'monitor.timing.attemptElapsed'), '3.0 s');
  assert.equal(factOf(running, 'monitor.timing.callElapsed'), '3.0 s');
  assert.equal(factOf(running, 'monitor.timing.attemptEnd'), 'monitor.notRecorded');
});

// ── The slot's detail ─────────────────────────────────────────────────────────

/** The `inner-monitor/slot` payload the producer answers for the slot of `attempt` that starts at `key`, over `log`. */
const slotOf = async (log, attempt, key) => wire(await accessOver(log).slot(SESSION, attempt, key));

/** The event blocks of a slot's markup: each one's attributes by name and its markup. */
const eventsOf = html => [...html.matchAll(/<details\b([^>]*data-sw-event[^>]*)>(.*?)<\/details>(?=<details\b[^>]*data-sw-event|$)/gs)]
  .map(([, attributes, inner]) => ({ attributes: Object.fromEntries([...attributes.matchAll(/([\w-]+)(?:="([^"]*)")?/g)].map(([, name, value]) => [name, value ?? ''])), inner }));

test('the slot detail shows the whole C above the structured sources; a source the call saw is marked a surface node of the call and opened, the original a pruner replaced is marked an earlier original source and folded, and each event offers its raw JSON, with no note on what it is not', { skip }, async () => {
  const conv = conversation();
  const { start, log } = attemptOver(conv);
  const detail = await slotOf(log, start.seq, conv.first.seq);

  const html = pageHtml(SlotSourcePage, detail);

  assert.ok(textOf(sectionOf(pageHtml(SlotSummaryPage, detail), 'c')).includes('read the file'));
  const events = eventsOf(sectionOf(html, 'sources'));
  assert.deepEqual(events.map(event => event.attributes['data-seq']), [conv.first, conv.original, conv.replacement].map(event => String(event.seq)));
  assert.deepEqual(events.map(event => event.attributes['data-visible']), ['true', 'false', 'true']);
  assert.deepEqual(events.map(event => 'open' in event.attributes), [true, false, true], 'the surface nodes are opened, the earlier original folded');
  assert.deepEqual(events.map(event => event.inner.includes('monitor.slot.surface')), [true, false, true]);
  assert.deepEqual(events.map(event => event.inner.includes('monitor.slot.earlier')), [false, true, false]);
  assert.ok(events[0].inner.includes('monitor.block.toolCall(name=read)') && !events[0].inner.includes('monitor.block.displayOnly'), 'a tool call among the sources is shown, not run, and carries no tag');
  assert.ok(events[1].inner.includes('data-block="tool-result"') && textOf(events[1].inner).includes('the whole file'), 'the original result is shown whole beside the replacement it was');
  assert.ok(textOf(events[2].inner).includes('file pruned'));
  for (const event of events) {
    assert.match(event.inner, /<details\b[^>]*data-sw-raw[^>]*>\s*<summary\b[^>]*>monitor\.slot\.raw<\/summary>/);
    assert.equal(event.inner.includes('monitor.slot.rawNote'), false);
    assert.ok(textOf(event.inner).includes(`"seq": ${event.attributes['data-seq']}`), 'the raw event is the event itself');
  }
  assert.equal(html.includes('monitor.slot.visibleNote'), false);
});

test('the slot detail shows the turn and step the slot counted, and nothing for a slot without them', { skip }, async () => {
  const conv = conversation();
  const { start, log } = attemptOver(conv);

  const counted = factsOf(pageHtml(SlotOverviewPage, await slotOf(log, start.seq, conv.first.seq)));
  const uncounted = factsOf(pageHtml(SlotOverviewPage, await slotOf(log, start.seq, conv.ask.seq)));

  assert.deepEqual(counted.slice(0, 4).map(([term]) => term), ['monitor.slot.number', 'monitor.slot.seqs', 'monitor.slot.turn', 'monitor.slot.step']);
  assert.deepEqual(counted.slice(2, 4).map(([, value]) => value), ['1', '1']);
  assert.deepEqual(uncounted.map(([term]) => term).slice(0, 3), ['monitor.slot.number', 'monitor.slot.seqs', 'monitor.slot.source'], 'a slot without them lists neither');
  assert.deepEqual(factsOf(pageHtml(SlotOverviewPage, await slotOf(log, start.seq, conv.ask.seq))).slice(2, 5), [
    ['monitor.slot.source', 'monitor.source.user'], ['monitor.slot.sourceType', 'user/message'], ['monitor.slot.sourceKind', 'user'],
  ], 'the host\'s own source of the first event, from a real log');
});

test('the slot overview names the slot by its number, the place among the carrier\'s slots counted from one, before every other fact', { skip }, async () => {
  const conv = conversation();
  const { start, log } = attemptOver(conv);

  const numbers = [];
  for (const slot of conv.slots) numbers.push(factsOf(pageHtml(SlotOverviewPage, await slotOf(log, start.seq, slot.seqs[0])))[0]);

  assert.deepEqual(numbers, [['monitor.slot.number', '1'], ['monitor.slot.number', '2'], ['monitor.slot.number', '3']]);
});

// ── The tools page of a slot ─────────────────────────────────────────────────

const toolEvent = (seq, { text = 'file text', isError = false, blocks } = {}) => ({
  seq, type: 'tool/result', visible: false, raw: { seq },
  blocks: [{ type: 'tool-result', callId: `call-${seq}`, isError, blocks: blocks ?? [{ type: 'text', text }] }],
});
const toolCard = (overrides = {}) => ({ id: '1:1:r1', name: 'read', input: '{"file_path":"a.js"}', result: { seq: 11, error: false, empty: false }, pruned: null, warnings: [], ...overrides });
const toolsSlot = (calls, { warnings = [], events = [toolEvent(11)] } = {}) => slotValue(10, { tools: { warnings, calls }, events });

/** The cards of the tools page's markup: their call identity, the name shown, the states and warnings they show with the I/O collapsed, and their sections. */
function parseCards(html) {
  return html.split(/(?=<article\b)/).filter(chunk => chunk.startsWith('<article')).map(chunk => ({
    id: /data-sw-tool="([^"]*)"/.exec(chunk)?.[1],
    name: textOf(/<span class="sw-mon-tool-name">(.*?)<\/span>/.exec(chunk)?.[1] ?? ''),
    states: [...chunk.matchAll(/data-state="([\w-]+)"[^>]*>(.*?)<\/span>/g)].map(([, state, text]) => [state, textOf(text)]),
    warnings: [...chunk.matchAll(/<li\b[^>]*data-sw-warning="([\w-]+)"[^>]*>(.*?)<\/li>/g)].map(([, kind, text]) => [kind, textOf(text)]),
    sections: [...chunk.matchAll(/<details\b([^>]*\bdata-sw-tool-section="(\w+)"[^>]*)>(.*?)<\/details>/gs)].map(([, attributes, name, body]) => ({ name, open: /\bopen=/.test(attributes), text: textOf(body) })),
    pruned: /<p\b[^>]*data-sw-pruned[^>]*>(.*?)<\/p>/s.exec(chunk)?.[1],
    markup: chunk,
  }));
}

test('a call\'s name, input and output are set as data: markup and links in them are escaped, and an attachment is shown as its reference', () => {
  const html = pageHtml(SlotToolsPage, toolsSlot([
    toolCard({ name: '<img src=x onerror=alert(1)>', input: '<script>run()</script>', result: { seq: 11, error: false, empty: false } }),
  ], { events: [toolEvent(11, { blocks: [{ type: 'text', text: '[link](javascript:alert(1)) <b>bold</b>' }, { type: 'image', attachment: { id: 'att-1', name: 'shot.png' } }] })] }));

  assert.equal(/<(img|script|b)\b/.test(html), false, 'nothing a call holds becomes an element');
  const text = textOf(html);
  for (const literal of ['<img src=x onerror=alert(1)>', '<script>run()</script>', '[link](javascript:alert(1)) <b>bold</b>']) assert.ok(text.includes(literal), literal);
  assert.ok(html.includes('data-block="image"') && text.includes('"name": "shot.png"'), 'the attachment as the reference the log keeps');
  assert.equal(html.includes('<a '), false);
});

test('a card whose call carries a state warning shows the short query or write wording', () => {
  const [card] = parseCards(pageHtml(SlotToolsPage, toolsSlot([
    toolCard({ warnings: [{ kind: 'state-check' }, { kind: 'state-write' }] }),
  ])));
  assert.deepEqual(card.warnings, [['state-check', 'monitor.tool.stateQuery'], ['state-write', 'monitor.tool.stateWrite']]);
});

test('the tools of a slot the host answers read as the card list the page renders: a pruned call, a failed direct read and an unrecorded result over a real log', { skip }, async () => {
  const conv = conversation();
  conv.first.data.message.content.push({ type: 'tool-call', id: 'call-2', name: 'bash', arguments: '{"command":"ls"}' });
  const { start, log } = attemptOver(conv);
  const detail = await slotOf(log, start.seq, conv.first.seq);

  const [first, second] = parseCards(pageHtml(SlotToolsPage, detail));
  assert.deepEqual([first.id, second.id], ['1:1:call-1', '1:1:call-2']);
  assert.ok(first.pruned.includes(`data-sw-open-source="${conv.replacement.seq}"`), 'the jump names the replacement event of the slot');
  assert.ok(first.sections[1].text.includes('the whole file') && !first.markup.includes('file pruned'));
  assert.deepEqual(second.states, [['no-result', 'monitor.tool.noResult']]);
});

// ── The usage page of a slot ─────────────────────────────────────────────────

const CALL_USAGE = { input: 1_000, output: 40, cacheRead: 5_000, cacheWrite: 300 };
const NEXT_USAGE = { input: 2_000, output: 60, cacheRead: 7_000, cacheWrite: 0 };
const usageOfSlot = (usage = {}) => slotValue(10, {
  usage: { current: { seq: 10, usage: CALL_USAGE }, next: { kind: 'main', seq: 14, usage: NEXT_USAGE }, sourceTokens: 26_624, ...usage },
});
const FOUR = (usage, unit = 'token') => [
  ['monitor.slotUsage.input', `${usage.input} ${unit}`], ['monitor.usage.output', `${usage.output} ${unit}`],
  ['monitor.usage.cacheRead', `${usage.cacheRead} ${unit}`], ['monitor.usage.cacheWrite', `${usage.cacheWrite} ${unit}`],
];

test('the usage page words the successor as the summary call where the slot is the last with a call, a call with no usage as not recorded as a whole block, and a successor the host could not confirm as such, never as zeros', () => {
  const summary = pageHtml(SlotUsagePage, usageOfSlot({ next: { kind: 'summary', seq: 40, usage: NEXT_USAGE } }));
  assert.ok(summary.includes('monitor.slotUsage.nextSummary(seq=40)') && !summary.includes('monitor.slotUsage.nextMain'));
  assert.deepEqual(factsOf(sectionOf(summary, 'next')), FOUR(NEXT_USAGE));

  const bare = pageHtml(SlotUsagePage, usageOfSlot({ current: { seq: 10, usage: null }, next: { kind: 'main', seq: 14, usage: null } }));
  for (const name of ['current', 'next']) {
    assert.deepEqual(factsOf(sectionOf(bare, name)), [], `${name}: no bucket is shown`);
    assert.ok(sectionOf(bare, name).includes('monitor.notRecorded'), `${name}: the block reads as not recorded`);
  }

  const unconfirmed = pageHtml(SlotUsagePage, usageOfSlot({ next: null }));
  assert.ok(sectionOf(unconfirmed, 'next').includes('monitor.slotUsage.unconfirmed'));
  assert.deepEqual(factsOf(sectionOf(unconfirmed, 'next')), []);
  assert.deepEqual(factsOf(sectionOf(unconfirmed, 'current')), FOUR(CALL_USAGE), 'the slot\'s own call is still measured');

  const reported = pageHtml(SlotUsagePage, usageOfSlot({ current: { seq: 10, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } } }));
  assert.deepEqual(factsOf(sectionOf(reported, 'current')), FOUR({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }), 'a reported zero is shown as zeros');
});

test('the estimate is shown whatever it is, a zero included, and as not recorded where the carrier kept none beside a measured call; with no measured call the page holds the estimate alone', () => {
  const zero = pageHtml(SlotUsagePage, usageOfSlot({ current: null, next: null, sourceTokens: 0 }));
  assert.ok(textOf(sectionOf(zero, 'source')).includes('monitor.slotUsage.approx(tokens=0 token)'));
  assert.equal(sectionOf(zero, 'current'), undefined);
  assert.equal(sectionOf(zero, 'next'), undefined, 'no successor is told where there is no call');
  assert.equal(zero.includes('monitor.slotUsage.unconfirmed'), false);

  const fraction = pageHtml(SlotUsagePage, usageOfSlot({ current: null, next: null, sourceTokens: 1234.5678 }));
  assert.ok(textOf(sectionOf(fraction, 'source')).includes('monitor.slotUsage.approx(tokens=1235 token)'), 'the stored value is whole and the page rounds');

  const missing = pageHtml(SlotUsagePage, usageOfSlot({ sourceTokens: null }));
  assert.ok(sectionOf(missing, 'source').includes('monitor.notRecorded'));
  assert.equal(textOf(sectionOf(missing, 'source')).includes('0 token'), false, 'a missing estimate is no zero');
});

test('a slot detail the host answers over a real log reads on the usage page the very resource the drawer already read, with no further look-up', { skip }, async () => {
  const conv = conversation();
  conv.first.data.usage = { inputTokens: 1_000, outputTokens: 40, cacheReadTokens: 5_000, cacheWriteTokens: 300 };
  conv.last.data.usage = { inputTokens: 2_000, outputTokens: 60, cacheReadTokens: 7_000 };
  const { start, log } = attemptOver(conv);
  const detail = await slotOf(log, start.seq, conv.first.seq);
  const select = reduceView(createViewState(), { type: 'select', kind: 'slot', attemptId: start.seq, slotKey: conv.first.seq });
  const touched = [];
  const html = renderToString(React.createElement(MonitorDrawer, {
    state: select, monitor: monitorAt(null, { [slotKeyOf(start.seq, conv.first.seq)]: { kind: 'ready', value: detail } }, touched), ordinals: { [start.seq]: { epoch: 1, ordinal: 1 } }, now: NOW, dispatch: () => {}, t,
  }));

  assert.deepEqual(touched, [slotKeyOf(start.seq, conv.first.seq)], 'the one handle the drawer opened');
  assert.match(html, /role="tabpanel"[^>]*data-page="summary"|data-page="summary"[^>]*role="tabpanel"/, 'the page opens at its summary');
  const usage = pageHtml(SlotUsagePage, detail);
  assert.deepEqual(factsOf(sectionOf(usage, 'current')), FOUR({ input: 1_000, output: 40, cacheRead: 5_000, cacheWrite: 300 }));
  assert.deepEqual(factsOf(sectionOf(usage, 'next')), FOUR({ input: 2_000, output: 60, cacheRead: 7_000, cacheWrite: 0 }), 'a bucket the call did not report is zero, as the reducer folds it');
});

// ── The expanded slots ────────────────────────────────────────────────────────

const slotsKey = attempt => resourceKey({ endpoint: 'inner-monitor/slots', attempt });
const slotKeyOf = (attempt, slot) => resourceKey({ endpoint: 'inner-monitor/slot', attempt, slot });
const readySlots = slots => ({ kind: 'ready', value: { slots } });

test('the slot pages show what the slot detail holds: the overview its seqs, turn, step, the first event\'s source with its raw type and kind, and how many source events the call saw; the summary the whole C; the original text the events and the raw JSON', () => {
  const detail = slotValue(10, {
    seqs: [10, 11, 12], turn: null, step: null, source: { type: 'user/message', kind: 'runtime-context', category: 'injected' }, c: '',
    events: [
      { seq: 10, type: 'user/message', visible: true, blocks: [{ type: 'text', text: 'seen' }], raw: { seq: 10 } },
      { seq: 11, type: 'tool/result', visible: false, blocks: [], raw: { seq: 11 } },
      { seq: 12, type: 'tool/result', visible: true, blocks: [], raw: { seq: 12 } },
    ],
  });

  const overview = factsOf(pageHtml(SlotOverviewPage, detail));
  assert.deepEqual(overview, [
    ['monitor.slot.number', '1'],
    ['monitor.slot.seqs', '10, 11, 12'],
    ['monitor.slot.source', 'monitor.source.injected'],
    ['monitor.slot.sourceType', 'user/message'],
    ['monitor.slot.sourceKind', 'runtime-context'],
    ['monitor.slot.visibleCount', 'monitor.slot.visibleCountValue(visible=2,total=3)'],
  ], 'no turn or step is made up');
  const withStep = factsOf(pageHtml(SlotOverviewPage, slotValue(10)));
  assert.deepEqual(withStep.slice(0, 4).map(([term]) => term), ['monitor.slot.number', 'monitor.slot.seqs', 'monitor.slot.turn', 'monitor.slot.step']);
  const bare = factsOf(pageHtml(SlotOverviewPage, { ...detail, source: undefined }));
  assert.deepEqual(bare.slice(2, 5), [['monitor.slot.source', 'monitor.source.other'], ['monitor.slot.sourceType', 'monitor.notRecorded'], ['monitor.slot.sourceKind', 'monitor.notRecorded']], 'a detail from a host that sends no source');

  const summary = pageHtml(SlotSummaryPage, detail);
  assert.match(summary, /data-sw-empty/, 'an empty C is the neutral marker');
  assert.ok(pageHtml(SlotSummaryPage, slotValue(10, { c: 'the note' })).includes('the note'));

  const source = pageHtml(SlotSourcePage, detail);
  assert.equal(source.includes('monitor.slot.visibleNote'), false);
  assert.deepEqual([...source.matchAll(/data-sw-event="" data-seq="(\d+)" data-visible="(\w+)"/g)].map(match => [match[1], match[2]]), [['10', 'true'], ['11', 'false'], ['12', 'true']]);
  assert.ok(source.includes('data-sw-raw'));
  assert.ok(textOf(source).includes('seen'));
});

function renderSplit(attempts, resources, { state = createViewState(), handoffs = [] } = {}) {
  const touched = [];
  const html = renderToString(React.createElement(MonitorSplit, {
    attempts, handoffs, computed: computedOf(attempts, handoffs), monitor: monitorAt({ kind: 'ready', attempts, handoffs }, resources, touched), session: sessionAt(null, touched), state, dispatch: () => {}, t,
  }));
  return { html, touched };
}

test('the list reads the slots of the expanded committed attempts alone and lists their slot rows between the call row and the next parent; a collapsed group, a failed one and one in progress are not read', () => {
  const older = attemptRow(1);
  const latest = attemptRow(2);
  const bad = attemptRow(3, { status: 'failed', reason: 'refused', slots: null });
  const resources = {
    [slotsKey(1)]: readySlots([slotRow(10)]),
    [slotsKey(2)]: readySlots([slotRow(20), slotRow(30, { turn: null, step: null })]),
    [slotsKey(3)]: readySlots([slotRow(40)]),
  };

  const slotReads = ({ touched }) => touched.filter(key => key.includes('inner-monitor/slots'));
  const identitiesOf = ({ html }) => parseRows(html).map(row => row.attributes['data-identity']);

  const byDefault = renderSplit([older, latest], resources);
  assert.deepEqual(identitiesOf(byDefault), ['attempt:1', 'attempt:2']);
  assert.deepEqual(slotReads(byDefault), [], 'a closed group costs no slot read, the latest attempt\'s included');

  const onlyLatest = renderSplit([older, latest], resources, { state: opening(2) });
  assert.deepEqual(identitiesOf(onlyLatest), ['attempt:1', 'attempt:2', 'call:2', 'slot:2:20', 'slot:2:30']);
  assert.deepEqual(slotReads(onlyLatest), [slotsKey(2)], 'only the opened group is read');

  const both = renderSplit([older, latest], resources, { state: opening(1, 2) });
  assert.deepEqual(identitiesOf(both), ['attempt:1', 'call:1', 'slot:1:10', 'attempt:2', 'call:2', 'slot:2:20', 'slot:2:30']);
  assert.deepEqual(slotReads(both).sort(), [slotsKey(1), slotsKey(2)].sort());

  const inProgress = renderSplit([older, attemptRow(4, { status: 'generating', endedAt: null, slots: null, call: { state: 'generating', endedAt: null, finish: null, output: null, usage: null } })], { ...resources, [slotsKey(4)]: readySlots([slotRow(50)]) }, { state: opening(4) });
  assert.deepEqual(identitiesOf(inProgress), ['attempt:1', 'attempt:4', 'call:4'], 'the attempt in progress lists no slot rows');
  assert.deepEqual(slotReads(inProgress), [], 'nothing is read for a closed committed attempt or one in progress');

  const failedOpen = renderSplit([older, bad], resources, { state: opening(3) });
  assert.deepEqual(identitiesOf(failedOpen), ['attempt:1', 'attempt:3', 'call:3'], 'the failed attempt has no slot rows');
  assert.deepEqual(slotReads(failedOpen), [], 'nothing is read for a closed committed attempt or a failed one');
});

test('a valid array response with a finish chunk and no carrier is not a committed seal: the list looks up no slots resource and lists no slot rows for it, while its call detail still shows the text and the tool call as data', { skip }, async () => {
  const conv = conversation();
  const array = '["asked","read",""]';
  const { start, log } = attemptOver(conv, { stream: toolCallStream(array), committed: false });
  const { attempts } = wire(await accessOver(log).rows(SESSION));
  assert.deepEqual(attempts.map(({ id, status, slots, call }) => [id, status, slots, call.state, call.finish]), [[start.seq, 'unknown', null, 'received', 'tool-calls']], 'the producer reads the valid response and the finish and still no committed seal');
  const detail = await callOf(log, start.seq);
  const slotsTrap = { [slotsKey(start.seq)]: readySlots([slotRow(10)]) };

  const { html, touched } = renderSplit(attempts, { ...slotsTrap, [callKey(start.seq)]: readyOf(detail) }, { state: reduceView(selectCall(start.seq), { type: 'toggle', attemptId: start.seq, open: false }) });

  assert.deepEqual(parseRows(html).map(row => row.attributes['data-identity']), [`attempt:${start.seq}`, `call:${start.seq}`], 'no slot row appears');
  assert.deepEqual(touched.filter(key => key.includes('inner-monitor/slots')), [], 'no slots resource is looked up');
  assert.equal(attempts[0].call.output, array, 'the array text is the call\'s output, which makes it no slot');
  const response = pageHtml(ResponsePage, detail);
  assert.ok(textOf(sectionOf(response, 'assembled')).includes(array));
  assert.ok(sectionOf(response, 'assembled').includes('data-block="tool-call"'), 'the tool call is shown as data');
});

test('a selected slot\'s drawer reads the slot endpoint for its own key and survives its parent being closed, which then costs no slots read', () => {
  const older = attemptRow(1);
  const latest = attemptRow(2);
  const state = reduceView(createViewState(), { type: 'select', kind: 'slot', attemptId: 2, slotKey: 20 });
  const slot = { kind: 'ready', value: { key: 20, seqs: [20, 21], turn: 1, step: 1, c: 'the note for slot twenty', events: [] } };

  const { html, touched } = renderSplit([older, latest], { [slotKeyOf(2, 20)]: slot, [slotKeyOf(2, 30)]: { kind: 'ready', value: { ...slot.value, key: 30, c: 'another' } } }, { state });

  assert.equal(parseRows(html).some(row => row.attributes['data-identity'] === 'slot:2:20'), false, 'the selected slot row is not listed');
  assert.match(html, /data-kind="slot"/);
  assert.ok(html.includes('the note for slot twenty'));
  assert.equal(html.includes('another'), false);
  assert.deepEqual(touched.filter(key => key.includes('inner-monitor/slots')), [], 'the closed parent is not read');
  assert.ok(touched.includes(slotKeyOf(2, 20)));
});

// ── The summaries and the carried evidence of a call ──────────────────────────

const slotsOf = async (log, attempt) => wire(await accessOver(log).slots(SESSION, attempt));
const renderSummaries = (detail, attemptId, resources = {}) => {
  const touched = [];
  const html = renderToString(React.createElement(SummariesPage, { detail, monitor: monitorAt(null, resources, touched), attemptId, t }));
  return { html, touched };
};

test('the summaries page of a committed attempt lists each slot under its number, title and first seq with its whole C string in a preformatted block, the over-long one uncut and the empty one as the empty marker, and reads the slots handle of the list', { skip }, async () => {
  const conv = conversation();
  const long = `${'long summary '.repeat(PREVIEW_SOURCE_CHARS)}END`;
  conv.slots[0] = { ...conv.slots[0], text: long };
  const { start, log } = attemptOver(conv);
  const detail = await callOf(log, start.seq);
  const listed = await slotsOf(log, start.seq);
  assert.ok(long.length > PREVIEW_SOURCE_CHARS * 3, 'a C string far beyond the list\'s cut');

  const { html, touched } = renderSummaries(detail, start.seq, { [slotsKey(start.seq)]: { kind: 'ready', value: listed } });

  const sections = [...html.matchAll(/<section\b[^>]*data-sw-slot-summary="(\d+)"[^>]*>(.*?)<\/section>/gs)].map(([, key, inner]) => ({ key, inner }));
  assert.deepEqual(sections.map(({ key }) => key), conv.slots.map(slot => String(slot.seqs[0])));
  assert.deepEqual(sections.map(({ inner }) => textOf(/<h3\b[^>]*>(.*?)<\/h3>/s.exec(inner)[1])), [
    `monitor.summaries.heading(number=1,title=monitor.source.user,seq=${conv.ask.seq})`,
    `monitor.summaries.heading(number=2,title=monitor.object.turn(turn=1) · monitor.object.step(step=1),seq=${conv.first.seq})`,
    `monitor.summaries.heading(number=3,title=monitor.object.turn(turn=1) · monitor.object.step(step=2),seq=${conv.last.seq})`,
  ]);
  assert.equal(textOf(/<pre\b[^>]*>(.*?)<\/pre>/s.exec(sections[0].inner)[1]), long, 'the whole C string, not its cut');
  assert.equal(textOf(/<pre\b[^>]*>(.*?)<\/pre>/s.exec(sections[1].inner)[1]), 'read the file');
  assert.equal(sections[2].inner.includes('<pre'), false);
  assert.ok(sections[2].inner.includes('data-sw-empty') && sections[2].inner.includes('monitor.slot.empty'), 'an empty C string is the neutral marker');
  assert.deepEqual(touched, [slotsKey(start.seq)], 'the one handle the list reads');
});

test('the summaries page of an attempt that has not committed says they come with the commit and reads no handle: failed, summarized, in progress or unknown, whatever else it holds', { skip }, async () => {
  const conv = conversation();
  const failedAttempt = attemptOver(conv, { end: { outcome: 'failed', reason: 'refused' }, committed: false });
  const detail = await callOf(failedAttempt.log, failedAttempt.start.seq);
  const generating = callPayload(attemptRow(5, { status: 'generating', slots: null }));
  const unknown = callPayload(attemptRow(6, { status: 'unknown', slots: null }));
  const summarized = callPayload(attemptRow(7, { status: 'summarized', slots: null }));

  for (const [why, payload] of [['failed', detail], ['summarized', summarized], ['generating', generating], ['unknown', unknown]]) {
    const { html, touched } = renderSummaries(payload, payload.row.id, { [slotsKey(payload.row.id)]: readySlots([slotRow(10)]) });
    assert.match(html, /data-sw-monitor-notice="summaries-pending"/, why);
    assert.ok(html.includes('monitor.summaries.pending'), why);
    assert.equal(html.includes('data-sw-slot-summary'), false, why);
    assert.deepEqual(touched, [], `${why}: nothing is subscribed`);
  }
});

test('the call drawer opens at the overview, reading the call\'s own handle alone', { skip }, async () => {
  const conv = conversation();
  const { start, log } = attemptOver(conv);
  const touched = [];
  const monitor = monitorAt(null, { [callKey(start.seq)]: readyOf(await callOf(log, start.seq)) }, touched);

  const html = renderToString(React.createElement(MonitorDrawer, { state: selectCall(start.seq), monitor, ordinals: { [start.seq]: { epoch: 1, ordinal: 1 } }, now: NOW, dispatch: () => {}, t }));

  assert.ok(html.includes('data-page="overview"'));
  assert.deepEqual(touched, [callKey(start.seq)]);
});

test('the quote page lists the quote the attempt record keeps, its inputs, parameters, preset and results, apart from the B its carrier committed; an attempt with no quote says none was recorded', () => {
  const quote = { n: 8, lA: 12400, bEst: 0, cEst: 2400, sEst: 9880, cRatio: 30, fee: 5000, kappa: 1.1, preset: 'E2', nRef: 15, N: 21.96, jRef: 28.868902300206646, q: 1.0377949146956498, arm: 'left', trigger: 'quote' };
  const html = renderToString(React.createElement(QuotePage, { detail: callPayload(attemptRow(1), { quote, carried: { text: 'B as committed', note: 'The note.', files: [], removed: [], skills: [] } }), t }));
  assert.deepEqual(factsOf(html), [
    ['monitor.quote.n', '8'], ['monitor.quote.lA', '12400'], ['monitor.quote.bEst', '0'], ['monitor.quote.cEst', '2400'], ['monitor.quote.sEst', '9880'],
    ['monitor.quote.cRatio', '30'], ['monitor.quote.fee', '5000'], ['monitor.quote.preset', 'monitor.quote.preset.E2'], ['monitor.quote.kappa', '1.1'],
    ['monitor.quote.q', '1.038'], ['monitor.quote.arm', 'monitor.quote.arm.left'],
  ]);
  assert.ok(html.includes('monitor.quote.note'), 'the page says the quote is the estimate before the summary');
  assert.equal(html.includes('B as committed'), false, 'the committed B is the carried page\'s');

  const { preset, ...recorded } = quote;
  const older = renderToString(React.createElement(QuotePage, { detail: callPayload(attemptRow(4), { quote: recorded }), t }));
  assert.equal(factOf(older, 'monitor.quote.preset'), 'monitor.notRecorded', 'a quote recorded before the preset existed has none of it');
  assert.equal(factOf(older, 'monitor.quote.bEst'), '0', 'and every other fact it holds');
  const earlier = renderToString(React.createElement(QuotePage, { detail: callPayload(attemptRow(5), { quote: { ...quote, todoEst: 120 } }), t }));
  assert.deepEqual(factsOf(earlier), factsOf(html), 'the todo estimate of an earlier seal is listed no more');

  const none = renderToString(React.createElement(QuotePage, { detail: callPayload(attemptRow(3)), t }));
  assert.match(none, /data-sw-monitor-notice="quote-none"/);
  assert.ok(none.includes('monitor.quote.none'));
});

test('the quote page shows the kappa the producer\'s quote was compared with, as the snapshot holds it and not a fixed tolerance, a kappa under 1 included', () => {
  const estimateOf = (n, lA) => ({ n, lA, bEst: 0, cEst: 200 * n, sEst: lA - 200 * n });
  const kappaOf = quote => factOf(renderToString(React.createElement(QuotePage, { detail: callPayload(attemptRow(1), { quote }), t })), 'monitor.quote.kappa');
  assert.equal(kappaOf(innerQuote({ n: 8, estimate: estimateOf(8, 12400), cRatio: 30, preset: 'E2' })), '1.099');
  assert.equal(kappaOf(innerQuote({ n: 8, estimate: estimateOf(8, 300_000), cRatio: 12.5, preset: 'E2' })), '0.952');
});

test('the carried page of a committed attempt lists the evidence its carrier states as the host answers it in structure, each file folded to its row, the removed paths and the skills after them, and has the carrier\'s wording and its whole text as two folds at its foot', { skip }, async () => {
  const conv = conversation();
  const changes = {
    paths: [{ path: '/r/a.txt', displayPath: '/shown/a.txt', totalLines: 9, state: 'readable', write: [[1, 'one <b>'], [2, 'two']], withdraw: [3] }],
    skills: [{ name: 'tdd', text: 'Test first.\nThen build.' }],
    removed: ['/shown/gone.txt'],
  };
  const { start, log } = attemptOver(conv, { changes });
  const detail = await callOf(log, start.seq);

  const html = evidenceOf(pageHtml(CarriedPage, detail));

  const [list, lines] = CarriedPage({ detail, t }).props.children;
  assert.deepEqual([list.type, list.props.carried], [CarriedFiles, detail.carried], 'the list is handed the carrier\'s whole answer');
  assert.equal(lines.props.children.type, SelectionFiles, 'the line view follows it');
  assert.deepEqual(Object.keys(detail.carried), ['text', 'note', 'files', 'removed', 'skills']);
  assert.deepEqual([...html.matchAll(/class="sw-fl-path" title="([^"]*)"/g)].map(([, path]) => path), ['a.txt', 'gone.txt', 'tdd'], 'the paths are relative to the root of the shown path and the removed path; the name of a skill is as it is');
  assert.equal(textOf(/<p class="sw-fl-sub">(.*?)<\/p>/.exec(html)[1]), 'monitor.files.sub.root(root=/shown) · monitor.files.sub.more(parts=monitor.files.sub.skills(count=1) · monitor.files.sub.gone(count=1))');
  assert.deepEqual([...html.matchAll(/<span class="sw-fl-cnt">(.*?)<\/span><span class="sw-fl-pv"/g)].map(([, count]) => textOf(count)), ['+2−1', 'monitor.files.lines(count=2)']);
  assert.deepEqual([...html.matchAll(/<button\b[^>]*class="sw-fl-foldbtn"[^>]*>(.*?)<\/button>/g)].map(([, label]) => textOf(label)), ['monitor.files.foot.note', 'monitor.files.foot.text']);
  assert.equal(html.includes('<pre') || html.includes('<b>'), false, 'nothing of the text is shown while the files and the foot are folded');
  assert.equal(html.includes('data-sw-monitor-notice'), false);
});

// ── The line view of what a seal wrote and what it pruned ─────────────────────

// The evidence list of the carried page, which comes before the line view.
const evidenceOf = html => html.split('data-sw-section="selection"')[0];
// The markup of the line view, undefined where the page has none.
const selectionOf = html => sectionOf(html, 'selection');
const listsOf = html => [...html.matchAll(/data-sw-files="(\w+)"/g)].map(([, mode]) => mode);
const tiersOf = html => [...html.matchAll(/class="sw-fl-tier" data-tier="(\w+)"/g)].map(([, tier]) => tier);
const markedLinesOf = html => [...html.matchAll(/<div class="sw-fl-row" data-counted="true"><div class="sw-fl-n">(\d+)<\/div>/g)].map(([, number]) => Number(number));
const shownLinesOf = html => [...html.matchAll(/<div class="sw-fl-row"[^>]*><div class="sw-fl-n">(\d+)<\/div><div class="sw-fl-t">(.*?)<\/div>/g)].map(([, number, text]) => [Number(number), textOf(text)]);
const prunedData = ({ files = [], skills = [] }) => ({ pruned: prunedRecordOf({ files, skills }) });

/** The carried page of the detail the host answers over a log, as the call drawer reaches it: `CallDetail`'s own page of that name, with every file of the page open. */
function carriedDrawerOf(detail) {
  const { props } = CallDetail({ detail, monitor: monitorAt(null), attemptId: detail.row.id, now: NOW, t });
  assert.equal(props.pages.carried, CarriedPage);
  const real = React.useReducer;
  React.useReducer = (reducer, initial, init) => (reducer === reduceFiles
    ? real(reducer, { ...init(initial), files: new Proxy({}, { get: () => true }) })
    : real(reducer, initial, init));
  try {
    return renderToString(React.createElement(PagedDetail, { ...props, page: 'carried' }));
  } finally {
    React.useReducer = real;
  }
}
const sealedLines = async (changes, data) => {
  const { start, log } = attemptOver(conversation(), { changes, data });
  return callOf(log, start.seq);
};

test('the carried page of a seal that pruned every candidate shows the pruned lines under the tier of the record and marks none, beside the evidence list where there is one and alone where the carrier changes none', { skip }, async () => {
  const lines = [[2, 'two <b>'], [3, 'three']];
  const stated = await sealedLines(
    { paths: [{ path: '/r/a.txt', displayPath: '/shown/a.txt', totalLines: 9, state: 'readable' }] },
    prunedData({ files: [{ path: '/r/a.txt', tier: 'S', lines }] }),
  );
  const html = carriedDrawerOf(stated);
  assert.deepEqual(listsOf(html), ['carried', 'selection']);
  assert.deepEqual(tiersOf(selectionOf(html)), ['S']);
  assert.deepEqual(shownLinesOf(selectionOf(html)), [[2, 'two <b>'], [3, 'three']]);
  assert.deepEqual(markedLinesOf(selectionOf(html)), []);
  assert.equal(html.includes('monitor.files.counted'), false, 'no wording of the current settings');
  assert.match(textOf(selectionOf(html)), /monitor\.files\.selection/);

  const alone = await sealedLines({ paths: [] }, prunedData({ files: [{ path: '/r/b.txt', tier: 'N', lines: [[1, 'bee']] }], skills: [{ name: 'tdd' }] }));
  assert.equal(alone.carried, null);
  assert.notEqual(alone.carriedLines, null);
  const page = carriedDrawerOf(alone);
  assert.deepEqual(listsOf(page), ['selection'], 'only the line view');
  assert.equal(page.includes('data-sw-monitor-notice'), false, 'not the notice that no evidence changed');
  assert.deepEqual(shownLinesOf(page), [[1, 'bee']]);
  assert.deepEqual(markedLinesOf(page), []);
  assert.deepEqual([...page.matchAll(/<span class="sw-fl-why"[^>]*>(.*?)<\/span>/g)].map(([, why]) => textOf(why)), ['monitor.files.skill.pruned']);
});

test('the overview of a call read from the log by the host\'s own monitor access names the evidence its record kept, and one whose record never held it reads as not observed', { skip }, async () => {
  const conv = conversation();
  const observed = attemptOver(conv, { carrierCache: { results: [{ result: 'skipped', reason: 'no-native-point' }, { result: 'added' }], omitted: 0 } });
  const html = renderToString(React.createElement(OverviewPage, { detail: await callOf(observed.log, observed.start.seq), t }));
  assert.ok(html.includes('data-sw-carrier-cache'), html);
  assert.deepEqual([...html.matchAll(/<li\b[^>]*data-result="(\w+)"/g)].map(([, result]) => result), ['skipped', 'added']);
  assert.ok(textOf(html).includes('monitor.carrierCache.skipped(reason=monitor.carrierCache.reason.no-native-point)'));

  const earlier = attemptOver(conv);
  assert.equal(factOf(renderToString(React.createElement(OverviewPage, { detail: await callOf(earlier.log, earlier.start.seq), t })), 'monitor.overview.carrierCache'), 'monitor.carrierCache.unobserved');
});

// A compaction that cut 74000 tokens and rebuilt 8000, its summary call having read 48000 tokens from the cache and taken 1000 more, under a price ratio of 12, pays back within two later steps; the next compaction summarizes two.
const paidPair = () => [
  attemptRow(1, { stepN: 8, contextChange: { before: 100_000, after: 26_000, delta: -74_000, miss: 8_000 }, cRatio: 12, call: { usage: { input: 400, output: 2_400, cacheRead: 48_000, cacheWrite: 600 } } }),
  attemptRow(2, { stepN: 2, contextChange: { before: 100_000, after: 26_000, delta: -74_000, miss: 8_000 }, cRatio: 12, call: { usage: { input: 400, output: 2_400, cacheRead: 48_000, cacheWrite: 600 } } }),
];

test('the overview of a committed compaction lists its payback progress under its status, the percent rising past a whole, none where the progress is not known, and no such line for an attempt that is not committed', () => {
  const attempts = paidPair();
  const resources = { [callKey(1)]: { kind: 'ready', value: callPayload(attempts[0]) }, [callKey(2)]: { kind: 'ready', value: callPayload(attempts[1]) } };
  const split = id => factsOf(renderSplit(attempts, resources, { state: selectCall(id) }).html);
  assert.deepEqual(split(1).slice(0, 2), [['monitor.overview.status', 'monitor.status.paid'], ['monitor.overview.payback', '100%']]);
  assert.deepEqual(split(2).slice(0, 2), [['monitor.overview.status', 'monitor.status.committed'], ['monitor.overview.payback', '0%']], 'the latest compaction has no step after it yet');

  const alone = (row, payback) => factsOf(renderDrawer(selectCall(row.id), { [callKey(row.id)]: { kind: 'ready', value: callPayload(row) } }, { payback }));
  assert.deepEqual(alone(attempts[0], { 1: 250 })[1], ['monitor.overview.payback', '250%'], 'no ceiling');
  assert.deepEqual(alone(attempts[0], { 1: 7 })[1], ['monitor.overview.payback', '7%']);
  assert.deepEqual(alone(attempts[0], { 1: null })[1], ['monitor.overview.payback', '—']);
  assert.deepEqual(alone(attempts[0], undefined)[1], ['monitor.overview.payback', '—'], 'a drawer given no progress shows none');
  for (const status of ['generating', 'validating', 'failed', 'cancelled', 'unknown']) {
    assert.equal(alone(attemptRow(3, { status, slots: null }), { 3: 100 }).some(([term]) => term === 'monitor.overview.payback'), false, status);
  }
});

// ── The handoff rows ──────────────────────────────────────────────────────────

const handoffKey = handoff => resourceKey({ endpoint: 'inner-monitor/handoff', handoff });
const readyHandoff = (row, overrides) => ({ kind: 'ready', value: handoffPayload(row, overrides) });
/** A view state with the groups of the handoffs `ids` opened. */
const openingHandoffs = (...ids) => ids.reduce((state, handoffId) => reduceView(state, { type: 'toggle', handoffId, open: false }), createViewState());
const rowIds = html => parseRows(html).map(row => row.attributes['data-identity']);
const TURNS = [{ address: 'S1:1-2', users: ['first\nline'], note: 'a note' }, { address: null, users: [], note: 'second note' }, { address: 'S1:3-4', users: ['third'], note: '' }];

function renderHandoffList(attempts, handoffs, { state = createViewState(), turns = {}, dispatch = () => {} } = {}) {
  return renderToString(React.createElement(MonitorList, { rows: flattenRows(attempts, {}, state, handoffs, turns), selected: state.selected?.identity ?? null, now: NOW, dispatch, t }));
}

test('a handoff is one parent row among the compactions in the order of their ids, titled by its segment with no ordinal and no status, and the compactions\' ordinals count no handoff', () => {
  const rows = parseRows(renderHandoffList([attemptRow(1), attemptRow(9)], [handoffRow(5, { epoch: 1 })]));
  assert.deepEqual(rows.map(row => row.attributes['data-identity']), ['attempt:1', 'handoff:5', 'attempt:9']);
  assert.deepEqual(rows.map(row => row.attributes['data-sw-row']), ['attempt', 'handoff', 'attempt']);
  assert.deepEqual(rows.map(row => row.attributes['aria-level']), ['1', '1', '1']);
  assert.deepEqual(rows.map(row => row.attributes['aria-expanded']), ['false', 'false', 'false']);
  assert.deepEqual(rows.map(row => row.parts.title), ['monitor.object.attempt(epoch=1,ordinal=1)', 'monitor.object.handoff(epoch=2)', 'monitor.object.attempt(epoch=1,ordinal=2)']);
  assert.equal(rows[1].parts.status, undefined, 'a handoff has no status word');
  assert.equal(rows[1].attributes['data-sw-attention'], undefined);
  assert.equal(parseRows(renderHandoffList([], [handoffRow(5, { epoch: 0 })]))[0].parts.title, 'monitor.object.handoff(epoch=1)');
});

test('a handoff\'s meta reads in the fixed slots, its type and token as they are, a load\'s context slots as dashes and a continue\'s from its change', () => {
  const [load] = parseRows(renderHandoffList([], [handoffRow(5)]));
  assert.deepEqual(Object.keys(load.parts), ['title', 'type', 'token', 'files', 'skills', 'lineage', 'range', 'context', 'seq']);
  assert.deepEqual(load.parts, {
    title: 'monitor.object.handoff(epoch=2)',
    type: 'monitor.handoff.type.load',
    token: 'tok-abc',
    files: 'monitor.handoff.meta.files(read=3,kept=5)',
    skills: 'monitor.handoff.meta.skills(count=2)',
    lineage: 'monitor.handoff.meta.lineage(count=4)',
    range: '—',
    context: '—',
    seq: 'monitor.overview.seq(seq=5)',
  });
  const [resumed] = parseRows(renderHandoffList([], [handoffRow(5, { type: 'continue', contextChange: { before: 460, after: 710, delta: 250, miss: 510 } })]));
  assert.equal(resumed.parts.type, 'monitor.handoff.type.continue');
  assert.equal(resumed.parts.range, 'monitor.handoff.meta.range(before=460,after=710)');
  assert.equal(resumed.parts.context, 'monitor.change.increase(count=250)');
  assert.equal(resumed.parts.miss, undefined, 'the cache rebuild is no slot of a handoff');
  const [bare] = parseRows(renderHandoffList([], [handoffRow(5, { createdAt: null, read: null, lineage: null, type: 'continue', contextChange: { before: 460, after: null, delta: null, miss: null } })]));
  assert.deepEqual([bare.parts.files, bare.parts.lineage, bare.parts.range, bare.parts.context], ['—', '—', `monitor.handoff.meta.range(before=460,after=—)`, '—']);
});

test('a click on a handoff row toggles its group and a click on its content or a turn row selects it by its identity, the selection staying under a collapsed group', () => {
  let state = openingHandoffs(5);
  const dispatch = (action) => { state = reduceView(state, action); };
  const elements = MonitorList({ rows: flattenRows([], {}, state, [handoffRow(5)], { 5: TURNS }), selected: null, now: NOW, dispatch, t }).props.children;
  const rows = elements.map(element => element.type(element.props));
  rows[1].props.onClick();
  assert.equal(state.selected.identity, 'content:5');
  rows[3].props.onClick();
  assert.equal(state.selected.identity, 'turn:5:1');
  assert.equal(isOpen(state, 5), true);
  rows[0].props.onClick();
  assert.equal(isOpen(state, 5), false, 'the parent toggles its group');
  assert.equal(state.selected.identity, 'turn:5:1', 'and the selection stays');
  assert.equal(rows[0].props['aria-expanded'], true);
  assert.equal(rows[0].props.tabIndex, undefined, 'a parent is no selection target');
  assert.equal(rows[2].props.tabIndex, 0);
});

test('the list reads the detail of the expanded handoffs alone and lists their turn rows between the content row and the next parent', () => {
  const handoffs = [handoffRow(5), handoffRow(6)];
  const resources = { [handoffKey(5)]: readyHandoff(handoffs[0]), [handoffKey(6)]: readyHandoff(handoffs[1]) };
  const handoffReads = ({ touched }) => touched.filter(key => key.includes('inner-monitor/handoff'));
  const byDefault = renderSplit([], resources, { handoffs });
  assert.deepEqual(rowIds(byDefault.html), ['handoff:5', 'handoff:6']);
  assert.deepEqual(handoffReads(byDefault), [], 'a closed group costs no read');
  const second = renderSplit([], resources, { handoffs, state: openingHandoffs(6) });
  assert.deepEqual(rowIds(second.html), ['handoff:5', 'handoff:6', 'content:6', 'turn:6:0', 'turn:6:1']);
  assert.deepEqual(handoffReads(second), [handoffKey(6)], 'only the opened group is read');
  const loading = renderSplit([], {}, { handoffs, state: openingHandoffs(5) });
  assert.deepEqual(rowIds(loading.html), ['handoff:5', 'content:5', 'placeholder:5', 'handoff:6'], 'a placeholder stands in for the turn rows before the detail arrives');
});

// ── The placeholder row ───────────────────────────────────────────────────────

// ── The handoff drawers ───────────────────────────────────────────────────────

const selectHandoff = (kind, handoffId, turn) => reduceView(createViewState(), { type: 'select', kind, handoffId, turn });

function renderHandoffDrawer(state, resources = {}, { handoffs = [handoffRow(5)], dictionary } = {}) {
  return renderToString(React.createElement(MonitorDrawer, { state, monitor: monitorAt(null, resources), ordinals: {}, handoffs, now: NOW, dispatch: () => {}, t: dictionary === undefined ? t : localized(dictionary) }));
}

const tabsOfHtml = html => [...html.matchAll(/<button\b[^>]*role="tab"[^>]*data-page="(\w+)"[^>]*>(.*?)<\/button>/g)].map(([, page, label]) => [page, label]);

test('the handoff drawer reads its detail by the identity alone: loading before it arrives and its pages after, the drawer staying while the group is collapsed', () => {
  assert.ok(renderHandoffDrawer(selectHandoff('content', 5)).includes('data-sw-monitor-notice="detail-loading"'));
  assert.ok(renderHandoffDrawer(selectHandoff('content', 5), { [handoffKey(5)]: { kind: 'unreachable', message: 'boom' } }).includes('monitor.detail.unreachable(message=boom)'));
  assert.equal(renderHandoffDrawer(selectHandoff('content', 5), { [handoffKey(5)]: readyHandoff(handoffRow(5)) }).includes('data-page="overview"'), true);
  assert.equal(renderHandoffDrawer(selectHandoff('content', 6), { [handoffKey(5)]: readyHandoff(handoffRow(5)) }).includes('data-page="overview"'), false, 'another handoff is not shown this one\'s detail');
  const collapsed = renderSplit([], { [handoffKey(5)]: readyHandoff(handoffRow(5)) }, { handoffs: [handoffRow(5)], state: selectHandoff('content', 5) });
  assert.deepEqual(rowIds(collapsed.html), ['handoff:5']);
  assert.match(collapsed.html, /data-sw-monitor-drawer="" data-kind="content"/);
});

test('the overview page lists the handoff\'s type, token, preparation and delivery times, payload seq, files, skills and the tokens before and after, a dash or the not-recorded text where it has none', () => {
  const load = factsOf(pageHtml(HandoffOverviewPage, handoffPayload(handoffRow(5))));
  assert.deepEqual(load, [
    ['monitor.handoff.overview.type', 'monitor.handoff.type.load'],
    ['monitor.handoff.overview.token', 'tok-abc'],
    ['monitor.handoff.overview.createdAt', new Date(HANDOFF_TIME - 3 * 3_600_000).toISOString()],
    ['monitor.handoff.overview.deliveredAt', new Date(HANDOFF_TIME).toISOString()],
    ['monitor.handoff.overview.seq', 'monitor.overview.seq(seq=5)'],
    ['monitor.handoff.overview.filesRead', '3'],
    ['monitor.handoff.overview.filesKept', '5'],
    ['monitor.handoff.overview.skills', '2'],
    ['monitor.handoff.overview.before', '—'],
    ['monitor.handoff.overview.after', '—'],
  ]);
  const resumed = factsOf(pageHtml(HandoffOverviewPage, handoffPayload(handoffRow(5, { type: 'continue', createdAt: null, read: null, kept: null, contextChange: { before: 460, after: 710, delta: 250, miss: 510 } }))));
  assert.deepEqual(resumed.map(([, value]) => value), ['monitor.handoff.type.continue', 'tok-abc', 'monitor.notRecorded', new Date(HANDOFF_TIME).toISOString(), 'monitor.overview.seq(seq=5)', 'monitor.notRecorded', 'monitor.notRecorded', '2', '460 token', '710 token']);
});

test('the handoff pages show the summary it carried, the notes it gave the model and the headline of each lineage member', () => {
  const detail = handoffPayload(handoffRow(5));
  assert.ok(textOf(sectionOf(pageHtml(HandoffSummaryPage, detail), 'summary')).includes('the handoff summary'));
  assert.ok(textOf(sectionOf(pageHtml(HandoffTurnsPage, detail), 'turns')).includes('S1:1 U: first'));
  assert.equal(factOf(pageHtml(HandoffLineagePage, detail), 'S1'), 'first session');
});

test('a turn\'s drawer shows the user text and the note of the turn its identity names, under the turn\'s address where it has one', () => {
  const resources = { [handoffKey(5)]: readyHandoff(handoffRow(5)) };
  const first = renderHandoffDrawer(selectHandoff('turn', 5, 0), resources);
  assert.ok(textOf(sectionOf(first, 'user')).includes('first\nline'));
  assert.ok(textOf(sectionOf(first, 'note')).includes('a note'));
  assert.equal(subtitleOf(first), 'S1:1-2');
  const second = renderHandoffDrawer(selectHandoff('turn', 5, 1), resources);
  assert.ok(textOf(sectionOf(second, 'note')).includes('second note'));
  assert.equal(textOf(second).includes('a note'), false, 'another turn\'s note is not shown');
  assert.equal(subtitleOf(second), undefined, 'a turn recorded without an address has no subtitle');
});

test('the files page over the files the host answers for a load the log holds: a read message with paths reads as its lines, one with none as a file with none, and the handoff\'s own detail keeps its shape', { skip }, async () => {
  const older = '<path>/repo/src/old.js</path>\n<type>file</type>\n<content>\n1: a\n\n(End of file - total 1 lines)\n</content>\n';
  const rendered = '/repo/src/a.js (total lines: 12)\n1: a\n2: b\n--\n9: i\n';
  const file = { path: '/repo/src/a.js', ranges: [{ offset: 1, limit: 2 }, { offset: 9, limit: 1 }], text: rendered, totalLines: 12, windows: [{ offset: 1, lines: [{ number: 1, text: 'a' }, { number: 2, text: 'b' }] }, { offset: 9, lines: [{ number: 9, text: 'i' }] }] };
  const detailOf = async (reads) => {
    const log = sessionLog([loadPayload({ handoffId: null, paths: ['/repo/src/a.js'] }), reads]);
    const access = createMonitorAccess({
      sessionOf: id => (id === SESSION ? {} : undefined), readMonitor: () => fold(log), live: () => [], kit,
      readSession: async () => ({ events: structuredClone(log) }), readStored: async () => undefined, nextTaskOf: () => null,
    });
    return wire(await access.handoff(SESSION, log[0].seq));
  };
  const withLines = await detailOf(loadReads({ files: [file] }));
  const withoutLines = await detailOf(loadMessage({ calls: [{ id: 'sw-load-0000aaaa-1', name: 'read', arguments: JSON.stringify({ file_path: '/repo/src/old.js', ranges: [{ offset: 1, limit: 1 }] }), text: older }] }));
  const detail = { ...withLines, files: [...withLines.files, ...withoutLines.files] };

  const html = pageHtml(HandoffFilesPage, detail);

  assert.deepEqual([...html.matchAll(/class="sw-fl-path" title="([^"]*)"/g)].map(([, path]) => path), ['a.js', 'old.js']);
  assert.equal(textOf(/<span class="sw-fl-cnt">(.*?)<\/span>/.exec(html)[1]), 'monitor.files.lines(count=3)');
  assert.equal(textOf(/<span class="sw-fl-why"[^>]*>(.*?)<\/span>/.exec(html)[1]), 'monitor.files.unrecorded');
  assert.ok(html.includes('monitor.files.segments(count=2)'));
  const open = renderToString(React.createElement(FilesView, { model: readFilesOf(detail.files, t), state: reduceFiles(createFilesState(), { type: 'expand', ids: ['read:0'] }), dispatch: () => {}, t }));
  assert.deepEqual([...open.matchAll(/<div class="sw-fl-n">(.*?)<\/div><div class="sw-fl-t">(.*?)<\/div>/g)].map(([, number, text]) => [number, text]), [['1', 'a'], ['2', 'b'], ['9', 'i']]);
});

// ── The settlement rows and their drawer ─────────────────────────────────────

// Three compactions of one segment, the last without a price ratio, and the continue that cleared the segment after two more steps: 518000 read-price tokens saved of 296000 spent, by the two compactions with figures.
const SETTLING = { contextChange: { before: 100_000, after: 26_000, delta: -74_000, miss: 8_000 }, cRatio: 12, call: { usage: { input: 400, output: 2_400, cacheRead: 48_000, cacheWrite: 600 } } };
const settlingAttempts = () => [attemptRow(1, { ...SETTLING, stepN: 8 }), attemptRow(2, { ...SETTLING, stepN: 1 }), attemptRow(3, { ...SETTLING, stepN: 1, cRatio: null })];
const clearingHandoff = (overrides = {}) => handoffRow(5, { type: 'continue', epoch: 1, tailCalls: 2, contextChange: { before: 460, after: 710, delta: 250, miss: 510 }, ...overrides });
const settlementKey = handoffId => reduceView(createViewState(), { type: 'select', kind: 'settlement', handoffId });

// The settlement resource's answer the drawer draws figures from: only an adjusted settlement is shown, and one that is evidence of recall adjusts the list's figures by nothing.
const ADJUSTED = { kind: 'ready', value: settlementValue({ epoch: 1, attempts: settlingAttempts(), tailCalls: 2, activity: { covered: true, judged: 1, pure: 0, targets: [] } }) };
// The settlements the list holds of those attempts and the continue that cleared their segment, by the handoff's id.
const settledOf = () => listWireOf(settlingAttempts(), [clearingHandoff()]).settlements;

function renderSettlementDrawer(state, settlements, { dictionary, result = null } = {}) {
  const monitor = monitorAt(null, result === null ? {} : { [resourceKey({ endpoint: 'inner-monitor/settlement', handoff: 5 })]: result });
  return renderToString(React.createElement(MonitorDrawer, { state, monitor, ordinals: {}, handoffs: [], settlements, now: NOW, dispatch: () => {}, t: dictionary === undefined ? t : localized(dictionary) }));
}

test('the settlement of a cleared segment is a row of its own in front of the continue that cleared it, titled by the segment and carrying the count, the steps and the four figures in their slots, with no seq, no preview and no toggle', () => {
  const rows = parseRows(renderHandoffList(settlingAttempts(), [clearingHandoff()]));
  assert.deepEqual(rows.map(row => row.attributes['data-identity']), ['attempt:1', 'attempt:2', 'attempt:3', 'settlement:5', 'handoff:5']);
  const row = rows[3];
  assert.equal(row.attributes['data-sw-row'], 'settlement');
  assert.equal(row.attributes['aria-level'], '1');
  assert.equal(row.attributes.role, 'treeitem');
  assert.equal(row.attributes['aria-expanded'], undefined, 'it opens no group');
  assert.equal(row.attributes.tabindex, '0');
  assert.equal(row.preview, undefined);
  assert.deepEqual(row.parts, {
    title: 'monitor.object.settlement(epoch=1)',
    count: 'monitor.settlement.count(count=3)',
    steps: 'monitor.settlement.steps(count=12)',
    saved: 'monitor.settlement.saved(count=518.0k)',
    cost: 'monitor.settlement.cost(count=296.0k)',
    net: 'monitor.settlement.net(count=+222.0k)',
    payback: 'monitor.settlement.payback(percent=175%)',
  });
  assert.deepEqual(Object.keys(row.parts), ['title', 'count', 'steps', 'saved', 'cost', 'net', 'payback']);
  for (const part of ['count', 'steps', 'saved', 'cost', 'net', 'payback']) assert.match(row.titles[part], new RegExp(`title="monitor\\.settlement\\.${part}\\.title"`), part);
  assert.equal(row.markup.includes('sw-mon-toggle'), false);
});

test('a click or the enter or space key on a settlement row selects it by its identity and any other key does not; the row shows its selection', () => {
  let state = createViewState();
  const dispatch = (action) => { state = reduceView(state, action); };
  const render = selected => MonitorList({ rows: flattenRows(settlingAttempts(), {}, state, [clearingHandoff()]), selected, now: NOW, dispatch, t }).props.children.map(element => element.type(element.props));
  const row = render(null).find(element => element.props['data-identity'] === 'settlement:5');
  row.props.onClick();
  assert.deepEqual(state.selected, { identity: 'settlement:5', kind: 'settlement', handoffId: 5, turn: null });
  state = createViewState();
  const prevented = [];
  for (const key of ['Enter', ' ']) row.props.onKeyDown({ key, preventDefault: () => prevented.push(key) });
  assert.equal(state.selected.identity, 'settlement:5');
  assert.deepEqual(prevented, ['Enter', ' ']);
  state = createViewState();
  row.props.onKeyDown({ key: 'a', preventDefault: () => prevented.push('a') });
  assert.equal(state.selected, null);
  assert.equal(row.props['aria-selected'], false);
  assert.equal(render('settlement:5').find(element => element.props['data-identity'] === 'settlement:5').props['aria-selected'], true);
});

test('in each locale the settlement drawer is titled by the segment with the handoff id beside it, with the payback and context tabs, the payback page selected over its panel', () => {
  const settled = settledOf();
  const zhHtml = renderSettlementDrawer(settlementKey(5), settled, { dictionary: zh });
  assert.match(zhHtml, /<h2\b[^>]*>分段#1压缩结算<\/h2>/);
  assert.equal(subtitleOf(zhHtml), '交接ID：5');
  assert.match(zhHtml, /data-kind="settlement"/);
  assert.deepEqual([...zhHtml.matchAll(/<button[^>]*role="tab"[^>]*>(.*?)<\/button>/g)].map(match => [/aria-selected="(\w+)"/.exec(match[0])[1], /data-page="(\w+)"/.exec(match[0])[1], match[1]]), [['true', 'payback', '回本'], ['false', 'context', '上下文']]);
  assert.match(zhHtml, /<div class="sw-mon-page" role="tabpanel" data-page="payback"><div class="sw-pb">/);
  const enHtml = renderSettlementDrawer(settlementKey(5), settled, { dictionary: en });
  assert.match(enHtml, /<h2\b[^>]*>Compaction settlement of segment #1<\/h2>/);
  assert.equal(subtitleOf(enHtml), 'Handoff ID: 5');
  assert.deepEqual([...enHtml.matchAll(/<button[^>]*role="tab"[^>]*>(.*?)<\/button>/g)].map(match => match[1]), ['Payback', 'Context']);
  const pending = renderSettlementDrawer(settlementKey(5), settled);
  assert.match(pending, /data-sw-monitor-notice="recall-pending"/);
  assert.equal(pending.includes('sw-pb-head'), false, 'no figure while the adjusted settlement is not there');
  const echoed = renderSettlementDrawer(settlementKey(5), settled, { result: ADJUSTED });
  assert.equal(echoed.includes('<pre'), false, 'the settlement drawer sets no preformatted block');
  assert.equal(echoed.includes('monitor.settlement.total'), false);
  assert.deepEqual([...echoed.matchAll(/<span>(monitor\.settlement\.[a-z]+\(.*?\))[ ·]*<\/span>/g)].map(match => match[1]), [
    'monitor.settlement.count(count=3)', 'monitor.settlement.steps(count=12)', 'monitor.settlement.saved(count=518.0k)', 'monitor.settlement.cost(count=296.0k)', 'monitor.settlement.net(count=+222.0k)', 'monitor.settlement.payback(percent=175%)',
  ], 'the same compact totals as the list row');
  assert.equal([...echoed.matchAll(/<li class="sw-pb-li"/g)].length, 3, 'a row for each compaction, the one with no figures included');
  assert.equal([...echoed.matchAll(/<li class="sw-pb-li"[^>]*\bdata-unknown=""/g)].length, 1);
});

test('the split lists the settlement before its continue and opens its drawer from the selection alone, the compactions reading the steps the clear cut off', () => {
  const handoffs = [clearingHandoff()];
  const { html, touched } = renderSplit(settlingAttempts(), {}, { handoffs, state: settlementKey(5) });
  assert.deepEqual(rowIds(html), ['attempt:1', 'attempt:2', 'attempt:3', 'settlement:5', 'handoff:5']);
  assert.match(html, /data-sw-monitor-drawer="" data-kind="settlement"/);
  assert.ok(html.includes('role="tablist"') && html.includes('class="sw-pb"'), 'the tab strip and the payback page');
  assert.equal(html.includes('monitor.settlement.total'), false);
  assert.deepEqual(touched.filter(key => key.includes('inner-monitor/')), [resourceKey({ endpoint: 'inner-monitor/settlement', handoff: 5 })]);
  assert.deepEqual(parseRows(html).filter(row => row.attributes['data-sw-row'] === 'attempt').map(row => row.parts.status), ['monitor.status.paid', 'monitor.status.paid', 'monitor.status.committed']);
  assert.equal(parseRows(html).find(row => row.attributes['data-identity'] === 'settlement:5').attributes['aria-selected'], 'true');
});

test('the monitor lists the progress and the settlements the host priced in the rows\' answer as they were sent, a compaction paid and a segment settled where the answer says so, whatever its attempts hold', () => {
  // Attempts with no price ratio: nothing in them prices to a progress or a settlement.
  const settlement = {
    epoch: 1, count: 2, steps: 4, saved: 8, cost: 4, rows: [],
  };
  const sent = {
    kind: 'ready', attempts: [attemptRow(1), attemptRow(2)], handoffs: [clearingHandoff()], scores: [], gates: [], walletAlerts: [], payback: { 1: 100, 2: 3 }, settlements: { 5: settlement },
  };
  const rows = parseRows(renderView(monitorAt(sent)));
  assert.deepEqual(rows.map(row => row.attributes['data-identity']), ['attempt:1', 'attempt:2', 'settlement:5', 'handoff:5']);
  assert.deepEqual(rows.filter(row => row.attributes['data-sw-row'] === 'attempt').map(row => row.parts.status), ['monitor.status.paid', 'monitor.status.committed']);
  assert.deepEqual(rows.find(row => row.attributes['data-identity'] === 'settlement:5').parts, {
    title: 'monitor.object.settlement(epoch=1)',
    count: 'monitor.settlement.count(count=2)',
    steps: 'monitor.settlement.steps(count=4)',
    saved: 'monitor.settlement.saved(count=8)',
    cost: 'monitor.settlement.cost(count=4)',
    net: 'monitor.settlement.net(count=+4)',
    payback: 'monitor.settlement.payback(percent=200%)',
  });
  const none = parseRows(renderView(monitorAt({ ...sent, payback: undefined, settlements: undefined })));
  assert.deepEqual(none.map(row => row.attributes['data-identity']), ['attempt:1', 'attempt:2', 'handoff:5'], 'a rows answer with no settlements lists none');
  assert.deepEqual(none.filter(row => row.attributes['data-sw-row'] === 'attempt').map(row => row.parts.status), ['monitor.status.committed', 'monitor.status.committed']);
});

test('the settlement drawer opens on the payback page and reads recall evidence by its handoff without reading the session store', () => {
  const touched = [];
  const settlement = settledOf()[5];
  const monitor = monitorAt(null, {}, touched);
  const session = sessionAt(null, touched);
  const html = renderToString(React.createElement(SettlementDetail, { settlement, monitor, session, handoffId: 5, t }));
  assert.match(html, /<div class="sw-mon-page" role="tabpanel" data-page="payback"><div class="sw-pb">/);
  assert.equal(html.includes('sw-cx'), false, 'the context page is not mounted');
  assert.deepEqual(touched, [resourceKey({ endpoint: 'inner-monitor/settlement', handoff: 5 })]);
});

test('the overview of a compaction in a cleared segment reads the progress that includes the steps the clear cut off', () => {
  const attempts = paidPair();
  const resources = { [callKey(2)]: { kind: 'ready', value: callPayload(attempts[1]) } };
  const split = handoffs => factsOf(renderSplit(attempts, resources, { handoffs, state: selectCall(2) }).html).slice(0, 2);
  assert.deepEqual(split([]), [['monitor.overview.status', 'monitor.status.committed'], ['monitor.overview.payback', '0%']]);
  assert.deepEqual(split([clearingHandoff()]), [['monitor.overview.status', 'monitor.status.paid'], ['monitor.overview.payback', '100%']]);
});

// ── The filter toolbar ───────────────────────────────────────────────────────

const filterBy = (...actions) => actions.reduce(reduceView, createViewState());
const WARNED = { type: 'warned', warned: true };
const buttonsOf = element => (element?.type === 'button' ? [element] : [element?.props?.children].flat(Infinity).filter(Boolean).flatMap(buttonsOf));

test('the toolbar groups the category filters and exposes the current settlement and file tiers separately', () => {
  let filesOpened = 0;
  const toolbar = MonitorToolbar({ filter: createViewState().filter, dispatch: () => {}, openCurrentFiles: () => { filesOpened += 1; }, currentFilesOpen: true, t });
  assert.equal(filesOpened, 0, 'rendering the toolbar reads nothing');
  const filesButton = buttonsOf(toolbar).find(button => button.props.children === 'monitor.toolbar.currentFiles');
  assert.equal(filesButton?.props['aria-expanded'], true);
  filesButton.props.onClick();
  assert.equal(filesOpened, 1);
  assert.equal(toolbar.props.role, 'toolbar');
  assert.equal(toolbar.props['aria-label'], 'monitor.toolbar.label');
  assert.match(renderToString(toolbar), /<div(?=[^>]*role="group")(?=[^>]*aria-label="monitor\.filter\.category")/);
  const texts = state => buttonsOf(MonitorToolbar({ filter: state.filter, dispatch: () => {}, t })).map(button => [button.props.children, button.props['aria-pressed']]);
  assert.deepEqual(texts(createViewState()), [
    ['monitor.filter.all', true], ['monitor.filter.handoff', false], ['monitor.filter.compaction', false], ['monitor.filter.score', false], ['monitor.filter.collapseAll', undefined], ['monitor.filter.warned', false], ['monitor.toolbar.currentSettlement', undefined], ['monitor.toolbar.currentFiles', undefined],
  ]);
  assert.deepEqual(texts(filterBy({ type: 'category', category: 'handoff' }, WARNED)).map(([, pressed]) => pressed), [false, true, false, false, undefined, true, undefined, undefined]);
  for (const button of buttonsOf(toolbar)) assert.equal(button.props.type, 'button');
});

test('a click on a category, the collapse button or the warning toggle dispatches its action, and the toggle of a filter that is on switches it off', () => {
  const dispatched = [];
  const press = (state) => {
    const toolbar = MonitorToolbar({ filter: state.filter, dispatch: action => dispatched.push(action), t });
    for (const button of buttonsOf(toolbar)) {
      if (button.props['aria-expanded'] === undefined) button.props.onClick();
    }
  };
  press(createViewState());
  assert.deepEqual(dispatched, [
    { type: 'category', category: 'all' }, { type: 'category', category: 'handoff' }, { type: 'category', category: 'compaction' }, { type: 'category', category: 'score' }, { type: 'collapse' }, { type: 'warned', warned: true },
  ]);
  dispatched.length = 0;
  press(filterBy(WARNED));
  assert.deepEqual(dispatched.at(-1), { type: 'warned', warned: false });
});

test('the split puts the toolbar above its list and its drawer, and reads the slots and the turns of the groups the filter lists alone', () => {
  const attempts = settlingAttempts().map(warmed);
  const handoffs = [clearingHandoff()];
  const resources = {
    [slotsKey(1)]: readySlots([slotRow(10)]), [slotsKey(2)]: readySlots([slotRow(20)]), [slotsKey(3)]: readySlots([slotRow(30)]), [handoffKey(5)]: readyHandoff(handoffs[0]),
  };
  const opened = [1, 2, 3].reduce((state, attemptId) => reduceView(state, { type: 'toggle', attemptId, open: false }), openingHandoffs(5));
  const split = (...actions) => renderSplit(attempts, resources, { handoffs, state: actions.reduce(reduceView, opened) });
  const reads = ({ touched }, endpoint) => touched.filter(key => key.includes(endpoint)).sort();
  const slotKeys = ids => ids.map(slotsKey).sort();

  const everything = split();
  assert.ok(everything.html.indexOf('role="toolbar"') < everything.html.indexOf('data-sw-monitor-split'));
  assert.deepEqual(reads(everything, 'inner-monitor/slots'), slotKeys([1, 2, 3]));
  assert.deepEqual(reads(everything, 'inner-monitor/handoff'), [handoffKey(5)]);
  const handoffsOnly = split({ type: 'category', category: 'handoff' });
  assert.deepEqual(reads(handoffsOnly, 'inner-monitor/slots'), []);
  assert.deepEqual(reads(handoffsOnly, 'inner-monitor/handoff'), [handoffKey(5)]);
  assert.deepEqual(rowIds(handoffsOnly.html), ['settlement:5', 'handoff:5', 'content:5', 'turn:5:0', 'turn:5:1']);
  const compactions = split({ type: 'category', category: 'compaction' });
  assert.deepEqual(reads(compactions, 'inner-monitor/slots'), slotKeys([1, 2, 3]));
  assert.deepEqual(reads(compactions, 'inner-monitor/handoff'), []);
  const warned = split(WARNED);
  assert.deepEqual(rowIds(warned.html), ['attempt:2', 'call:2', 'attempt:3', 'call:3']);
  assert.deepEqual(reads(warned, 'inner-monitor/slots'), [], 'cost warnings need no slot list');
  assert.deepEqual(reads(warned, 'inner-monitor/handoff'), []);
  const calls = html => parseRows(html).filter(row => row.attributes['data-sw-row'] === 'call').map(row => [row.attributes['data-sw-attention'], row.attributes['aria-description']]);
  const miss = ['', 'monitor.meta.miss.unexpected'];
  assert.deepEqual(calls(warned.html), [miss, miss], 'cache comparisons still see the hidden predecessor');
  assert.deepEqual(calls(everything.html), [[undefined, undefined], miss, miss], 'the filter does not change the marks');
});

const SLOT_WARNINGS = { 40: ['state-check', 'verbatim-recall'], 45: ['state-mixed', 'state-write', 'handoff-recall', 'carrier-recall', 'read-block'] };

test('slot warnings keep the closed parent and, when opened, only the warned slots and any warned call under the warning filter', () => {
  const attempts = [
    attemptRow(1, { contextChange: null }),
    attemptRow(2, { contextChange: null, slotWarnings: SLOT_WARNINGS }),
    attemptRow(3, { contextChange: { before: 100, after: 120, delta: 20, miss: 25 }, slotWarnings: { 60: ['state-write'] } }),
  ];
  const resources = {
    [slotsKey(2)]: readySlots([slotRow(40), slotRow(45), slotRow(50)]),
    [slotsKey(3)]: readySlots([slotRow(60), slotRow(65)]),
  };
  const closed = renderSplit(attempts, resources, { state: filterBy(WARNED) });
  const [parent] = parseRows(closed.html);
  assert.deepEqual(rowIds(closed.html), ['attempt:2', 'attempt:3']);
  assert.equal(parent.attributes['data-sw-attention'], '');
  const plain = parseRows(renderList([attempts[0], attemptRow(2, { contextChange: null })]))[1];
  const withoutBadge = markup => markup.replace(/<span\b[^>]*class="sw-mon-badge"[^>]*>.*?<\/span>/g, '');
  assert.equal(textOf(withoutBadge(parent.markup)), textOf(plain.markup), 'no additional parent text beside the badge');
  assert.deepEqual(closed.touched, [], 'the parent warning does not load details');

  const filtered = reduceView(opening(2, 3), WARNED);
  const { html, touched } = renderSplit(attempts, resources, { state: filtered });
  const group = parseRows(html);
  assert.deepEqual(rowIds(html), ['attempt:2', 'slot:2:40', 'slot:2:45', 'attempt:3', 'call:3', 'slot:3:60']);
  assert.deepEqual(touched, [slotsKey(2), slotsKey(3)]);
  assert.deepEqual(group.map(row => row.attributes['data-sw-attention']), ['', '', '', '', '', '']);
  assert.equal(group[1].attributes['aria-description'], 'monitor.warning.state-check · monitor.warning.verbatim-recall');
  assert.equal(group[2].attributes['aria-description'], 'monitor.warning.state-mixed · monitor.warning.state-write · monitor.warning.handoff-recall · monitor.warning.carrier-recall · monitor.warning.read-block', 'the slot row keeps the wording it had');
  assert.equal(group[1].parts.mark, undefined, 'the reason adds no row text');
  assert.equal(group[4].attributes['aria-description'], 'monitor.meta.context.grew');

  const restored = renderSplit(attempts, resources, { state: reduceView(filtered, { type: 'warned', warned: false }) });
  assert.deepEqual(rowIds(restored.html), ['attempt:1', 'attempt:2', 'call:2', 'slot:2:40', 'slot:2:45', 'slot:2:50', 'attempt:3', 'call:3', 'slot:3:60', 'slot:3:65']);
  assert.deepEqual(parseRows(restored.html).filter(row => row.attributes['data-sw-attention'] !== undefined).map(row => row.attributes['data-identity']), rowIds(html));
});

// ── The calibration rows and drawer ───────────────────────────────────────────

const scoreKey = score => resourceKey({ endpoint: 'inner-monitor/score', score });
const readyScore = (row, overrides) => ({ kind: 'ready', value: scorePayload(row, overrides) });
const selectScore = scoreId => reduceView(createViewState(), { type: 'select', kind: 'score', scoreId });

test('the calibration drawer reads its detail by the identity alone, loading before it arrives, and keeps showing while the list is filtered without it', () => {
  const row = scoreRow(7);
  const drawer = resources => renderToString(React.createElement(MonitorDrawer, { state: selectScore(7), monitor: monitorAt(null, resources), ordinals: {}, scores: [row], now: NOW, dispatch: () => {}, t }));
  assert.ok(drawer({}).includes('data-sw-monitor-notice="detail-loading"'));
  assert.ok(drawer({ [scoreKey(7)]: { kind: 'unreachable', message: 'boom' } }).includes('monitor.detail.unreachable(message=boom)'));
  assert.equal(drawer({ [scoreKey(7)]: readyScore(row) }).includes('data-page="overview"'), true);
  assert.equal(drawer({ [scoreKey(8)]: readyScore(scoreRow(8)) }).includes('data-page="overview"'), false, 'another calibration\'s detail is not this one\'s');
});

test('the calibration overview shows its outcome and start, changes show moved tiers and recorded readings even when equal, and usage has no compaction context', () => {
  const tiers = [{ key: '/work/a.js', from: 'A', to: 'N' }, { key: 'skill:tdd', from: 'N', to: 'A' }];
  const row = scoreRow(7, { calls: 40, reason: 'the stream threw: socket closed', status: 'failed', change: { tiers, resources: { before: 1_080, after: 1_080 }, u: { before: 0, after: 0.25 } } });
  const asked = { provider: 'acme-llm', model: 'calibrator-7', reasoningEffort: 'high', purpose: 'bucket-score', sessionId: 's1' };
  const detail = scorePayload(row, { request: { ...scorePayload(row).request, options: asked } });
  const overview = renderToString(React.createElement(ScoreOverviewPage, { detail, t }));
  for (const text of ['monitor.status.failed', 'monitor.meta.score.calls(count=40)', 'monitor.callState.received', 'the stream threw: socket closed', 'acme-llm', 'calibrator-7', 'high']) assert.ok(overview.includes(text), text);
  assert.equal(overview.includes('monitor.overview.range'), false, 'a calibration summarizes no range');
  const changes = renderToString(React.createElement(ScoreChangesPage, { detail, t }));
  assert.ok(changes.includes('/work/a.js') && changes.includes('skill:tdd'));
  assert.ok(changes.includes('monitor.score.tier(from=A,to=N)') && changes.includes('monitor.score.tier(from=N,to=A)'));
  assert.equal(factOf(changes, 'monitor.meta.score.resources'), '1080 → 1080', 'equal resource readings are shown');
  assert.equal(factOf(changes, 'dock.u'), '0.00 → 0.25', 'a zero reading stays');
  const none = renderToString(React.createElement(ScoreChangesPage, { detail: scorePayload(scoreRow(8, { status: 'unchanged', change: null })), t }));
  assert.ok(none.includes('monitor.score.changes.none'));
  assert.equal(none.includes('monitor.score.tier'), false);
  const legacy = renderToString(React.createElement(ScoreChangesPage, { detail: scorePayload(scoreRow(9, { change: { tiers, resources: null, u: row.change.u } })), t }));
  assert.ok(legacy.includes('monitor.score.tier(from=A,to=N)'));
  assert.equal(factOf(legacy, 'dock.u'), '0.00 → 0.25');
  assert.equal(factOf(legacy, 'monitor.meta.score.resources'), undefined, 'a legacy calibration has no recorded resource reading');
  const usage = renderToString(React.createElement(AuxiliaryUsagePage, { detail, t }));
  assert.ok(usage.includes('monitor.usage.folded') && usage.includes('monitor.usage.raw'));
  assert.equal(usage.includes('monitor.usage.context'), false);
});

test('sweet-zone reminders keep their zone but are not warnings', () => {
  const alert = { epoch: 0, L: 9000, bDefault: 3000, br: 0.1, u: 1.2 };
  const zones = ['white', 'green', 'amber', 'red'];
  const walletAlerts = zones.map((lamp, index) => ({ ...alert, id: index + 4, lap: index + 1, lamp }));
  const render = state => parseRows(renderToString(React.createElement(MonitorSplit, {
    attempts: [], handoffs: [], walletAlerts, state, dispatch: () => {}, t: localized(zh),
  })));
  const all = render(createViewState());
  assert.equal(all[1].parts.lamp, '甜点区');
  assert.deepEqual(all.map(({ titles }) => /data-zone="([^"]+)"/.exec(titles.lamp)?.[1]), zones);
  assert.deepEqual(all.map(({ attributes }) => attributes['data-sw-attention']), ['', undefined, '', '']);
  assert.deepEqual(render(filterBy(WARNED)).map(({ parts }) => parts.title), ['分段 #1 提醒 #1', '分段 #1 提醒 #3', '分段 #1 提醒 #4']);
});

test('the event list shows each recorded step like a calibration, including zero, and leaves old rows unlabelled', () => {
  const alert = { id: 4, epoch: 0, lap: 1, lamp: 'green', L: 9000, bDefault: 3000, br: 0.1, u: 1.2 };
  const gate = { id: 5, revision: 6, epoch: 0, status: 'continue', startedAt: 2_000, endedAt: null, reason: null,
    verdict: { alertSeq: 4, decision: 'CONTINUE' }, call: { state: 'received', endedAt: 3_200 } };
  for (const [dictionary, step] of [[zh, n => `第 ${n} 步`], [en, n => `Step ${n}`]]) {
    const rows = parseRows(renderToString(React.createElement(MonitorSplit, {
      attempts: [], handoffs: [], scores: [scoreRow(3, { calls: 7 })],
      walletAlerts: [{ ...alert, calls: 9 }, { ...alert, id: 8, lap: 2 }],
      gates: [{ ...gate, calls: 10 }, { ...gate, id: 9 }, { ...gate, id: 10, epoch: 1, calls: 0 }],
      state: createViewState(), dispatch: () => {}, t: localized(dictionary),
    })));
    assert.deepEqual(rows.map(({ attributes, parts }) => [attributes['data-identity'], parts.calls]), [
      ['score:3', step(7)], ['wallet-alert:4', step(9)], ['gate:5', step(10)],
      ['wallet-alert:8', undefined], ['gate:9', undefined], ['gate:10', step(0)],
    ]);
  }
});

test('handoff checks appear in event order and retain their segment numbers under the warning filter; the selected check shares its title with the drawer', async () => {
  const call = { state: 'received', endedAt: 3_200, input: 'Reply CONTINUE or HANDOFF.', output: 'CONTINUE', finish: 'stop', thrown: null, usage: null };
  const first = { id: 5, revision: 6, epoch: 0, status: 'continue', startedAt: 2_000, endedAt: null, reason: null, verdict: { alertSeq: 4, decision: 'CONTINUE' }, call };
  const failed = { ...first, id: 8, revision: 9, status: 'failed', endedAt: 3_500, reason: 'the reply was invalid', verdict: null, call: { ...call, output: 'maybe' } };
  const cancelled = { ...failed, id: 10, revision: 11, status: 'cancelled', reason: 'user cancelled' };
  const handoff = { ...first, id: 12, revision: 13, epoch: 1, status: 'handoff', verdict: { alertSeq: 9, decision: 'HANDOFF' }, call: { ...call, output: 'HANDOFF' } };
  const gates = [first, failed, cancelled, handoff];
  const walletAlerts = [{ id: 4, epoch: 0, lap: 2, lamp: 'amber', L: 9000, bDefault: 3000, br: 0.3, u: 1.8 }];
  const value = { attempts: [], handoffs: [], gates, walletAlerts };
  const requests = [];
  const monitor = createMonitorStores({ async call(endpoint, body) {
    requests.push([endpoint, body]);
    if (endpoint === 'inner-monitor') return { ok: true, value };
    const gate = gates.find(({ id }) => id === body.gate);
    assert.equal(endpoint, 'inner-monitor/gate');
    const payload = scorePayload({ ...gate, reason: gate.reason === null ? null : 'the reply was invalid: complete diagnostic from the log' });
    payload.request.options = { provider: 'mock', model: 'gate-model', purpose: 'handoff-gate', sessionId: 's1' };
    return { ok: true, value: payload };
  } }).for('s1');
  const flush = () => new Promise(resolve => setImmediate(resolve));
  const unsubscribeRows = monitor.rows.subscribe(() => {});
  await flush();
  assert.deepEqual(rowIds(renderView(monitor)), ['wallet-alert:4', 'gate:5', 'gate:8', 'gate:10', 'gate:12']);
  assert.deepEqual(requests, [['inner-monitor', { sessionId: 's1' }]], 'listing the rows does not read any call details');

  const readGate = async gate => {
    const unsubscribe = monitor.resource({ endpoint: 'inner-monitor/gate', gate }).subscribe(() => {});
    await flush();
    unsubscribe();
    assert.deepEqual(requests.at(-1), ['inner-monitor/gate', { sessionId: 's1', gate }]);
  };
  const render = (state, dictionary = zh) => renderToString(React.createElement(MonitorSplit, {
    ...value, state, monitor, dispatch: () => {}, t: localized(dictionary),
  }));
  const inHandoffs = filterBy({ type: 'category', category: 'handoff' });
  const selected = reduceView(inHandoffs, { type: 'select', kind: 'gate', gateId: 5 });
  assert.match(render(selected), /data-sw-monitor-notice="detail-loading"/);
  await readGate(5);
  const html = render(selected);
  assert.deepEqual(parseRows(html).map(({ parts }) => [parts.title, parts.status, parts.time]), [
    ['分段 #1 交接判定 #1', '继续会话', '1.2 s'], ['分段 #1 交接判定 #2', '失败', '1.5 s'],
    ['分段 #1 交接判定 #3', '已取消', '1.5 s'], ['分段 #2 交接判定 #1', '进行交接', '1.2 s'],
  ]);
  assert.match(html, /<h2[^>]*>分段 #1 交接判定 #1<\/h2>/);
  assert.match(render(selected, en), /<h2[^>]*>Segment #1 Handoff check #1<\/h2>/);
  assert.deepEqual(tabsOfHtml(html).map(([page]) => page), ['overview', 'request', 'response', 'usage', 'timing']);
  assert.match(html, /关联提醒/);
  assert.match(html, /第 2 圈/);
  const enHtml = render(selected, en);
  assert.equal(factOf(enHtml, 'Model'), 'gate-model');
  assert.equal(factOf(enHtml, 'Call record'), 'seq 6');
  const warned = reduceView(inHandoffs, WARNED);
  assert.deepEqual(rowIds(render(warned)), ['gate:8']);
  await readGate(8);
  const failedHtml = render(reduceView(warned, { type: 'select', kind: 'gate', gateId: 8 }));
  assert.match(failedHtml, /<h2[^>]*>分段 #1 交接判定 #2<\/h2>/);
  assert.match(failedHtml, /the reply was invalid: complete diagnostic from the log/);
  assert.doesNotMatch(failedHtml, /关联提醒/);
  unsubscribeRows();
});
