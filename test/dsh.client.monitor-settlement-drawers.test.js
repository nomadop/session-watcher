// The settlement drawers over one answer: the closed segment's (`SettlementDetail`, over the list's settlement and the settlement resource) and the current segment's (`CurrentSettlementDetail`, over the answer the toolbar read once) show the same evidence of recall, and a target's text is read when it is chosen and not before.
// The answers are the host's own writing of the evidence below, over the channel's JSON (`settlementValue`), and the real host's answer of a logged segment stands for the C2 regression.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToString } from 'react-dom/server';
import { PagedDetail, SETTLEMENT_PAGES, CURRENT_SETTLEMENT_PAGES, CurrentSettlementDetail } from '../dsh/src/client/monitor-drawer.js';
import { MonitorDrawer } from '../dsh/src/client/monitor-view.js';
import { listWireOf } from '../lib/compaction-wire.js';
import { settlementViewOf } from '../dsh/src/client/monitor-recall-model.js';
import { contextModelOf } from '../dsh/src/client/monitor-context-model.js';
import { paybackPageOf } from '../dsh/src/client/monitor-settlement-model.js';
import { createViewState, reduceView } from '../dsh/src/client/monitor-state.js';
import { zh } from '../dsh/src/client/locales.js';
import { settlementValue, overChannel, idleTargetReader } from './helpers/dsh-monitor-wire.js';
import {
  SESSION, accessOver, clear, opening, stepOf,
} from './helpers/dsh-settlement.js';

const t = (key, params) => zh[key].replace(/\{(\w+)\}/g, (_, name) => String(params?.[name]));

// Two committed compactions of segment 0 that sealed 4 steps each, then two steps of the tail; the third call after each seal is a recall step.
const attempt = (id, stepN) => ({
  id, status: 'committed', epoch: 0, contextChange: { before: 1000, after: 900, delta: -100, miss: 30 }, call: { usage: { input: 50, output: 5, cacheRead: 100, cacheWrite: 0 } }, stepN, cRatio: 2,
});
const ATTEMPTS = [attempt(10, 4), attempt(20, 4)];
const CALLS = Array.from({ length: 10 }, (_, at) => ({ seq: 100 + at, stock: 1000 + at * 10, post: at === 4 || at === 8 }));
const TARGETS = [{ seq: 7, type: 'user/message', at: 2, reads: [{ at: 6, seq: 105 }] }, { seq: 8, type: 'tool/result', at: null, reads: [{ at: 7, seq: 999 }] }];
const RECALL = { steps: [{ at: 6, seq: 105, usage: { input: 20, output: 3, cacheRead: 40, cacheWrite: 10 }, ratio: 2, post: 10 }], cuts: [] };
// The segment's answer as the host sends it; `over` changes the evidence it prices from.
const answerOf = (over = {}) => settlementValue({
  epoch: 1, attempts: ATTEMPTS, tailCalls: 2, calls: CALLS, cut: { segment: 0, through: 150 }, recall: RECALL, activity: { covered: true, judged: 5, pure: 2, targets: TARGETS }, ...over,
});
const ANSWER = answerOf();
const ready = value => ({ kind: 'ready', value });
// The list's own settlement of the segment, as the host sends it over the handoff that cleared it.
const LISTED = listWireOf(ATTEMPTS, [{ id: 99, type: 'continue', epoch: 1, tailCalls: 2 }]).settlements[99];

// The monitor the drawers read: the resource of the closed segment and the reader factory, which records what is asked of it.
function monitorOf(result, asked = []) {
  return {
    resource: () => ({ get result() { return result; }, subscribe: () => () => {} }),
    settlementTarget: (cut) => {
      asked.push(['reader', cut]);
      return { state: { selected: null, result: null }, select: seq => asked.push(['select', seq]), subscribe: () => () => {} };
    },
    settlementPruned: idleTargetReader,
  };
}
const session = { result: null, subscribe: () => () => {} };

const closedPage = (first, result = ready(ANSWER), asked = []) => renderToString(React.createElement(PagedDetail, {
  pages: SETTLEMENT_PAGES, first, labels: 'monitor.settlementPage', settlement: LISTED, handoffId: 99, monitor: monitorOf(result, asked), session, t,
}));
const currentPage = (first, result = ready(ANSWER), asked = []) => renderToString(React.createElement(PagedDetail, {
  pages: CURRENT_SETTLEMENT_PAGES, first, labels: 'monitor.settlementPage', view: settlementViewOf(null, result), monitor: monitorOf(result, asked), t,
}));
const between = (html, open, close) => html.slice(html.indexOf(open), html.indexOf(close, html.indexOf(open)));
const section = (html, name) => between(html, `<section class="${name}"`, '</section>');

test('the two drawers draw the same composition, the same targets and the same share from one answer', () => {
  for (const page of ['context', 'payback']) {
    const closed = page === 'context' ? closedPage('context') : closedPage('payback');
    const current = page === 'context' ? currentPage('context') : currentPage('payback');
    const strip = html => html.replace(/<div class="sw-mon-tabs".*?<\/div>/s, '').replace(/ data-page="\w+"/g, '');
    if (page === 'context') {
      assert.equal(section(closed, 'sw-cx-comp'), section(current, 'sw-cx-comp'));
      assert.equal(section(closed, 'sw-rc'), section(current, 'sw-rc'));
      assert.match(section(current, 'sw-cx-comp'), /合计 /);
      assert.equal(between(closed, '<p class="sw-cx-ctx">', '</p>'), between(current, '<p class="sw-cx-ctx">', '</p>'));
    } else {
      assert.equal(between(closed, '<p class="sw-pb-share">', '</p>'), between(current, '<p class="sw-pb-share">', '</p>'));
      assert.match(between(current, '<p class="sw-pb-share">', '</p>'), /纯召回步占比 40\.0%（2\/5 步）/);
      assert.equal(strip(closed).includes('sw-pb-curve'), true);
    }
  }
});

test('the composition of the answer reconciles with the payback page: its total is the cost of the page\'s formula, and its parts add up to that total', () => {
  const view = settlementViewOf(null, ready(ANSWER));
  const { composition } = contextModelOf(view, null, t);
  const { appendix } = paybackPageOf(view, t, true);

  assert.ok(appendix.equations.some(([left]) => left === `成本 ${composition.total.text}`), 'the cost of the formula is the composition\'s total');
  assert.equal(composition.items.reduce((sum, { text }) => sum + Number(text.replace(/,/g, '')), 0), Number(composition.total.text.replace(/,/g, '')));
  assert.equal(composition.total.value, view.report.cost, 'the report\'s own cost, unrounded');
});

test('the page makes the reader of a target\'s text for the cut the answer named, once, and reads nothing before a target is chosen', () => {
  for (const render of [closedPage, currentPage]) {
    const asked = [];
    render('context', ready(ANSWER), asked);
    assert.deepEqual(asked, [['reader', { segment: 0, through: 150 }]], render.name);
  }
  const none = [];
  const { cut: _cut, ...uncut } = ANSWER;
  closedPage('context', ready(uncut), none);
  closedPage('context', null, none);
  closedPage('context', { kind: 'unreachable', message: 'x' }, none);
  assert.deepEqual(none, [], 'no cut, no reader');
});

// The markers of the notices a page shows, in the order it shows them.
const noticesOf = html => [...html.matchAll(/data-sw-monitor-notice="([\w-]+)"/g)].map(match => match[1]);
const UNPRICED = { ...attempt(10, 4), contextChange: null };
const currentDetail = value => renderToString(React.createElement(CurrentSettlementDetail, { result: ready(value), monitor: monitorOf(null), t }));

test('the current drawer says an empty segment, one with nothing priced yet and one priced in part, and shows the pages for the rest', () => {
  assert.match(currentDetail(answerOf({ attempts: [] })), /data-sw-monitor-notice="current-empty"/);
  assert.match(currentDetail(answerOf({ attempts: [UNPRICED] })), /data-sw-monitor-notice="current-pending"/);
  const partial = currentDetail(answerOf({ attempts: [attempt(10, 4), UNPRICED] }));
  assert.match(partial, /data-sw-monitor-notice="current-partial"/);
  assert.match(partial, /role="tablist"/);
  const whole = currentDetail(ANSWER);
  assert.equal(whole.includes('current-partial'), false);
  assert.match(whole, /data-page="payback"/);
  assert.equal(renderToString(React.createElement(CurrentSettlementDetail, { result: { kind: 'unreachable', message: 'boom' }, monitor: monitorOf(null), t })).includes('boom'), true);
});

test('what the segment holds and what its figures prove are notices of their own: sealed, priced and partial from the status, the axis from the activity and the recall cost from the report, none standing for another', () => {
  const unbilled = { steps: [{ at: 6, seq: 105, usage: null, ratio: 2 }], cuts: [] };
  const shown = value => [value.status, value.activity?.covered, value.report?.recall?.partial, noticesOf(currentDetail(value))];

  assert.deepEqual(shown(answerOf({ attempts: [] })), [{ sealed: false, priced: false, partial: false }, true, undefined, ['current-empty']], 'no seal');
  assert.deepEqual(shown(answerOf({ attempts: [UNPRICED] })), [{ sealed: true, priced: false, partial: false }, true, undefined, ['current-pending']], 'sealed and not priced');
  assert.deepEqual(shown(answerOf({ attempts: [attempt(10, 4), UNPRICED] })), [{ sealed: true, priced: true, partial: true }, true, false, ['current-partial']], 'priced in part');
  assert.deepEqual(shown(answerOf({ recall: unbilled })), [{ sealed: true, priced: true, partial: false }, true, true, ['recall-partial']], 'the recall cost is not proved');
  assert.deepEqual(shown(answerOf({ attempts: [attempt(10, 4), UNPRICED], recall: unbilled })), [{ sealed: true, priced: true, partial: true }, true, true, ['current-partial', 'recall-partial']], 'both at once');
  const open = answerOf({ activity: { covered: false, judged: 5, pure: 2, targets: TARGETS } });
  assert.deepEqual(shown(open), [{ sealed: true, priced: true, partial: false }, false, false, []], 'an axis not proved is no notice of the figures');
  assert.equal(between(currentDetail(open), '<p class="sw-pb-share">', '</p>').includes('—'), true, 'it is a dash of the share');
});

test('the current drawer is titled by the segment and the step of the base the answer sent', () => {
  const state = reduceView(reduceView(createViewState(), { type: 'open-current-settlement', request: 1 }), { type: 'current-settlement-result', request: 1, result: ready(ANSWER) });
  const html = renderToString(React.createElement(MonitorDrawer, { state, monitor: monitorOf(null), session, ordinals: {}, handoffs: [], settlements: {}, now: 0, dispatch: () => {}, t }));
  assert.match(html, /<h2 class="sw-mon-drawer-title">分段#1压缩结算<\/h2>/);
  assert.match(html, /截至第 10 步/);
  const other = overChannel({ ...ANSWER, base: { ...ANSWER.base, epoch: 7, steps: 33 } });
  const retitled = renderToString(React.createElement(MonitorDrawer, {
    state: reduceView(reduceView(createViewState(), { type: 'open-current-settlement', request: 1 }), { type: 'current-settlement-result', request: 1, result: ready(other) }),
    monitor: monitorOf(null), session, ordinals: {}, handoffs: [], settlements: {}, now: 0, dispatch: () => {}, t,
  }));
  assert.match(retitled, /<h2 class="sw-mon-drawer-title">分段#7压缩结算<\/h2>/);
  assert.match(retitled, /截至第 33 步/);
});

test('a closed segment whose answer prices nothing keeps its entry and its targets, and shows neither the list\'s figures nor a zero of its own', () => {
  const sent = answerOf({ attempts: ATTEMPTS.map(each => ({ ...each, contextChange: null })) });
  assert.equal(sent.status.priced, false);
  assert.equal(sent.report, null, 'the host sends no report of a segment it prices nothing of');
  assert.equal(LISTED.rows.every(row => row.saved !== null), true, 'precondition: the list has figures for the segment');
  assert.deepEqual(sent.base.rows.map(row => row.saved), [null, null], 'the answer\'s own base has none');
  const unpriced = ready(sent);
  const payback = closedPage('payback', unpriced);
  assert.match(payback, /data-sw-monitor-notice="recall-unpriced"/);
  assert.match(between(payback, '<p class="sw-pb-share">', '</p>'), /纯召回步占比 40\.0%（2\/5 步）/);
  for (const name of ['sw-pb-head', 'sw-pb-chart', 'sw-pb-list', 'sw-pb-table']) assert.equal(payback.includes(name), false, name);
  const context = closedPage('context', unpriced);
  assert.equal(context.includes('sw-cx-comp'), false, 'no composition of nothing');
  assert.match(context, /data-sw-monitor-notice="recall-unpriced"/);
  assert.equal([...context.matchAll(/class="sw-rc-row"/g)].length, TARGETS.length, 'the targets are usable');
});

test('the payback page of either drawer is the status alone while no adjusted settlement is there: pending and failed; the context page keeps its figures', () => {
  for (const [result, status] of [[null, 'recall-pending'], [{ kind: 'unreachable', message: 'x' }, 'recall-unavailable']]) {
    const html = closedPage('payback', result);
    assert.match(html, new RegExp(`data-sw-monitor-notice="${status}"`), status);
    for (const name of ['sw-pb-head', 'sw-pb-facts', 'sw-pb-chart', 'sw-pb-list', 'sw-pb-table', 'sw-pb-share']) assert.equal(html.includes(name), false, `${status} ${name}`);
    const context = closedPage('context', result);
    assert.equal(context.includes('sw-cx-comp-list'), true, 'the composition of the figures there are stays reachable');
    assert.equal(context.includes('sw-cx-comp-total'), false);
  }
});

// A priced segment of the log that counts one step after its seal, with the recall activity of the host and no recall to correct it by: the answer the host sends over the channel for the segment as it stands and for the clear that cut it off.
async function loggedAnswers() {
  const { events } = opening();
  const step = stepOf({ turn: 2, step: 1, text: 'resume' });
  const open = [...events, ...step.events];
  const cleared = clear('amber-falcon', { from: open[0], to: open.at(-1) });
  return [
    ['as it stands', overChannel(await accessOver(open).currentSettlement(SESSION))],
    ['cleared', overChannel(await accessOver([...open, ...cleared.events]).settlement(SESSION, cleared.payload.seq))],
  ];
}

test('a priced segment with recall activity and no recall to correct it, as the host answers it over the channel, draws its rows, its curve and the text of a page with no recall on both pages, and throws nowhere', async () => {
  for (const [label, sent] of await loggedAnswers()) {
    assert.equal(sent.report.recall, null, `${label}: the host says there is no recall`);
    assert.notEqual(sent.activity, undefined, label);
    const view = settlementViewOf(null, ready(sent));
    assert.deepEqual([view.priced, view.adjusted, view.report === view.base], [true, true, true], `${label}: the report is the base, not by identity of the channel`);
    assert.deepEqual(view.curve, sent.curve, label);

    const page = paybackPageOf(view, t, true);
    assert.equal(page.adjusted, true, label);
    assert.deepEqual(page.facts, ['盈亏 +290 = 节省 410 − 成本 120', '最低 −120（第 1 步）', '低于 0：第 1 步'], `${label}: the net alone, no line of the recall's terms`);
    assert.deepEqual(page.rows.map(row => row.cells), [{ actual: '1', needed: '1', gap: '0' }], label);
    assert.equal(page.chart.label.endsWith(zh['monitor.payback.chart.tail']), true, `${label}: the text of a curve with no recall`);
    assert.equal(page.recallPartial, undefined, label);

    const context = contextModelOf(view, null, t);
    assert.deepEqual(context.composition.total, { value: 120, text: '120' }, label);
    assert.equal(context.recallPartial, undefined, label);
    assert.notEqual(context.cache.chart, null, `${label}: the rebuild of the seal is a trial`);

    for (const render of [closedPage, currentPage]) {
      const html = render('payback', ready(sent));
      assert.equal(html.includes('sw-pb-chart'), true, `${label} ${render.name}`);
      assert.deepEqual(noticesOf(html), [], `${label} ${render.name}: nothing to say`);
      assert.deepEqual(noticesOf(render('context', ready(sent))), [], `${label} ${render.name} context`);
    }
  }
});
