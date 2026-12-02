import { test, expect } from '@playwright/test';
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import { en, zh } from '../../dsh/src/client/locales.js';
import { MONITOR_CSS } from '../../dsh/src/client/scope.js';
import { clearing, handoffPayload, handoffRow, paying, scoreRow, slotRow } from '../helpers/dsh-monitor-wire.js';

if (process.env.SW_PLAYWRIGHT_CHANNEL) test.use({ channel: process.env.SW_PLAYWRIGHT_CHANNEL });

let client;
test.beforeAll(async () => {
  const { outputFiles } = await build({
    stdin: {
      resolveDir: fileURLToPath(new URL('../../', import.meta.url)),
      contents: `
        import React from 'react';
        import { createRoot } from 'react-dom/client';
        import { InnerCompactionView } from './dsh/src/client/monitor-view.js';
        import { createMonitorStores } from './dsh/src/client/monitor-store.js';
        import { en, zh } from './dsh/src/client/locales.js';
        const stores = createMonitorStores({ call: (endpoint, body) => globalThis.monitorCall(endpoint, body) });
        const locale = document.documentElement.lang === 'en' ? en : zh;
        const t = (key, params) => locale[key].replace(/\\{(\\w+)\\}/g, (_, name) => params[name]);
        const root = createRoot(document.getElementById('root'));
        globalThis.signalRows = () => stores.signal('session');
        globalThis.showMonitorSession = sessionId => root.render(React.createElement(React.StrictMode, null,
          React.createElement(InnerCompactionView, { monitor: stores.for(sessionId), sessionId, t })));
        globalThis.showMonitorSession('session');
      `,
    },
    bundle: true, write: false,
  });
  client = outputFiles[0].text;
});

const attempt = {
  id: 6, revision: 10, epoch: 1, status: 'committed', stepN: 1, cRatio: 2,
  startedAt: 0, endedAt: 1, range: { first: 4, last: 5, count: 2 }, slots: 1,
  call: { input: '', output: 'a summary', usage: { input: 20, output: 10, cacheRead: 60, cacheWrite: 0 } },
  contextChange: { before: 1030, after: 600, delta: -430, miss: 30 },
};
const recall = {
  cuts: [],
  steps: [
    { at: 2, usage: { input: 20, output: 7, cacheRead: 570, cacheWrite: 10 }, ratio: 2, post: 6 },
    { at: 3, resident: 4 },
  ],
};
// The segment's adjusted settlement: the one seal (step 1) and the recall request at step 2 that read the original `tool/result` at seq 3 back, whose request is call 2 of the stock chart.
const cut = { segment: 1, through: 99 };
const activity = { covered: true, judged: 2, pure: 1, targets: [{ seq: 3, type: 'tool/result', at: 1, reads: [{ at: 2, seq: 10 }] }] };
const initial = {
  epoch: 2, attempts: [attempt], tailCalls: 2, recall, cut, activity,
  calls: [{ seq: 5, stock: 1000, post: false }, { seq: 10, stock: 600, post: true }, { seq: 13, stock: 620, post: false }],
};
// The adjusted cost is 100 for the summary call, 30 for the cache rebuild and 600 for the recall request net of the rebuild it already counted.
const composition = [/压缩摘要.*100.*13\.7%/, /缓存重建.*30.*4\.1%/, /召回请求净增.*600.*82\.2%/];

async function mount(page, read, lang = 'zh') {
  await page.exposeFunction('monitorCall', async (endpoint, body) => ({ ok: true, value: await read(endpoint, body) }));
  await page.setContent(`<html lang="${lang}"><div id="root"></div></html>`);
  await page.addScriptTag({ content: client });
}

test('SW Events numbers live wallet alarms within each segment in log order and keeps them under Warnings only without opening a drawer', async ({ page }) => {
  const first = { id: 4, time: 1, epoch: 0, lap: 3, lamp: 'amber', br: 0.129, u: 2.44, L: 84_000, bDefault: 60_000.25 };
  const next = { ...first, id: 8, lap: 8, lamp: 'red', br: 0.31, L: 90_000 };
  const newSegment = { ...first, id: 9, epoch: 1 };
  let rows = { attempts: [], handoffs: [], walletAlerts: [first] };
  await mount(page, (endpoint) => {
    expect(endpoint).toBe('inner-monitor');
    return rows;
  });

  await page.addStyleTag({ content: MONITOR_CSS });
  await page.evaluate(() => {
    const theme = document.documentElement.style;
    theme.setProperty('--dsw-alias-interactive-bg-hover', 'rgb(1, 2, 3)');
    theme.setProperty('--dsw-alias-state-warn-primary', 'rgb(162, 96, 0)');
    theme.setProperty('--dsw-alias-state-error-primary', 'rgb(173, 36, 52)');
    theme.setProperty('--dsw-alias-label-tertiary', 'rgb(98, 102, 108)');
  });
  const row = page.getByRole('treeitem').filter({ hasText: '分段 #1', has: page.getByText('渐深', { exact: true }) });
  await expect(row.locator('[data-part="title"]')).toHaveText('分段 #1 提醒 #1');
  await expect(row.locator('sub')).toHaveCount(0);
  await row.hover();
  await expect(row).not.toHaveCSS('background-color', 'rgb(1, 2, 3)');
  for (const reading of ['渐深', '账单溢价 12%', '归一化位置 2.4', '上下文存量 84000', '重建基线 60000', '工作上下文 24000']) {
    await expect(row.getByText(reading, { exact: true })).toBeVisible();
  }
  await expect(row.getByText('渐深', { exact: true })).toHaveCSS('color', 'rgb(162, 96, 0)');
  await expect(row.getByText('归一化位置 2.4', { exact: true })).toHaveCSS('color', 'rgb(98, 102, 108)');
  await expect(row.getByText('账单溢价 12%', { exact: true })).toHaveCSS('color', 'rgb(98, 102, 108)');
  await expect(row).not.toContainText(/下一圈|每次调用增长/);
  await expect(row.getByRole('button')).toHaveCount(0);
  await expect(row).not.toHaveAttribute('aria-expanded', /.+/);
  await row.click();
  await expect(page.getByRole('complementary')).toHaveCount(0);

  rows = { ...rows, attempts: [{ ...attempt, epoch: 0 }], walletAlerts: [first, next, newSegment] };
  await page.evaluate(() => globalThis.signalRows());
  const titles = page.getByRole('treeitem').locator('[data-part="title"]');
  const alarms = titles.filter({ hasText: '提醒' });
  await expect(titles).toHaveText(['分段 #1 提醒 #1', '分段 #1 压缩 #1', '分段 #1 提醒 #2', '分段 #2 提醒 #1']);
  const nextRow = page.getByRole('treeitem').filter({ has: page.getByText('偏深', { exact: true }) });
  await expect(nextRow.getByText('偏深', { exact: true })).toHaveCSS('color', 'rgb(173, 36, 52)');
  await expect(nextRow.getByText('归一化位置 2.4', { exact: true })).toHaveCSS('color', 'rgb(98, 102, 108)');
  await expect(row.getByText('渐深', { exact: true })).toHaveCSS('color', 'rgb(162, 96, 0)');
  await page.getByRole('button', { name: '仅警告', exact: true }).click();
  await expect(alarms).toHaveText(['分段 #1 提醒 #1', '分段 #1 提醒 #2', '分段 #2 提醒 #1']);
  await page.getByRole('button', { name: '压缩', exact: true }).click();
  await expect(alarms).toHaveCount(0);
});

test('at narrow widths event titles stay on one line, with wrapped readings and previews aligned underneath', async ({ page }) => {
  const handoff = clearing(10, 1, 2);
  const load = handoffRow(11, { epoch: 2 });
  const alert = { id: 8, time: 1, epoch: 0, lap: 1, lamp: 'amber', br: 0.129, u: 2.44, L: 84_000, bDefault: 60_000 };
  const gate = { ...scoreRow(9), status: 'handoff', endedAt: null, verdict: { alertSeq: alert.id, decision: 'HANDOFF' } };
  await page.setViewportSize({ width: 280, height: 640 });
  await mount(page, (endpoint, body) => ({
    'inner-monitor': { attempts: [paying(6)], handoffs: [handoff, load], scores: [scoreRow(7)], gates: [gate], walletAlerts: [alert] },
    'inner-monitor/slots': { slots: [slotRow(5)] },
    'inner-monitor/handoff': body.handoff === load.id ? handoffPayload(load) : handoffPayload(handoff, { turns: [] }),
  })[endpoint], 'en');
  await page.addStyleTag({ content: `${MONITOR_CSS}\n:root { --dsw-font-xxs-12: 12px/16px system-ui; --dsw-font-xxxs-11: 11px/14px system-ui; }` });
  const row = kind => page.getByRole('treeitem').and(page.locator(`[data-sw-row="${kind}"]`));
  const titleOf = item => item.locator('[data-part="title"]');
  for (const [kind, summary] of [['attempt', '["note one","note two"]'], ['handoff', 'ship the handoff rows']]) {
    const item = row(kind).first();
    const title = await titleOf(item).boundingBox();
    const preview = await item.getByText(summary, { exact: true }).boundingBox();
    expect(preview.x, kind).toBe(title.x);
    expect(preview.y, kind).toBeGreaterThanOrEqual(title.y + title.height);
  }

  await page.getByRole('button', { name: 'Segment #1 Compaction #1' }).click();
  await page.getByRole('button', { name: 'Segment #2 Handoff', exact: true }).click();
  await page.getByRole('button', { name: 'Segment #3 Handoff', exact: true }).click();

  const compaction = await titleOf(row('attempt')).boundingBox();
  for (const kind of ['wallet-alert', 'handoff', 'settlement', 'score', 'gate']) {
    expect((await titleOf(row(kind).first()).boundingBox()).x, kind).toBe(compaction.x);
  }
  for (const kind of ['attempt', 'wallet-alert', 'handoff']) {
    const item = row(kind).first();
    const title = await titleOf(item).boundingBox();
    const readings = await item.locator('.sw-mon-meta-item, [data-part="status"]').evaluateAll(elements => elements.map(element => {
      const { x, y } = element.getBoundingClientRect();
      return { x, y };
    }));
    if (kind !== 'attempt') expect(readings[0].y, kind).toBeLessThan(title.y + title.height);
    expect(readings.at(-1).y, kind).toBeGreaterThanOrEqual(title.y + title.height);
    for (const [index, reading] of readings.entries()) {
      if (reading.y >= title.y + title.height && reading.y !== readings[index - 1]?.y) {
        expect(reading.x, kind).toBe(title.x);
      }
    }
  }
  const slot = row('slot');
  const slotTitle = await titleOf(slot).boundingBox();
  expect((await slot.getByText('a note for the slot').boundingBox()).y).toBeGreaterThanOrEqual(slotTitle.y + slotTitle.height);

  await page.setViewportSize({ width: 124, height: 640 });
  const rowText = page.getByRole('treeitem').locator('[data-part="title"], [data-part="text"]');
  await expect(rowText).toHaveCount(14);
  for (const text of await rowText.all()) {
    const lines = await text.evaluate(element => {
      const range = document.createRange();
      range.selectNodeContents(element);
      return new Set(Array.from(range.getClientRects(), rect => rect.top)).size;
    });
    expect(lines, await text.textContent()).toBe(1);
  }
  const longTitle = titleOf(row('settlement'));
  expect(await longTitle.evaluate(element => element.scrollWidth > element.clientWidth)).toBe(true);
  await expect(longTitle).toHaveAttribute('title', 'Segment #1 Compaction settlement');
});

test('the toolbar opens a frozen current settlement, and only reopening reads a new one', async ({ page }) => {
  const requests = [];
  let rows = [];
  let report = initial;
  await mount(page, (endpoint, body) => {
    if (endpoint === 'inner-monitor') return { attempts: rows, handoffs: [] };
    requests.push([endpoint, body]);
    return report;
  });
  const button = page.getByRole('button', { name: '当前分段结算', exact: true });
  const drawer = page.getByRole('complementary');
  await expect(page.getByText(zh['monitor.rows.empty'])).toBeVisible();
  expect(requests).toEqual([]);
  await button.click();
  await expect(drawer.getByRole('heading', { level: 2 })).toContainText('#2');
  await expect(drawer.getByText('截至第 3 步', { exact: true })).toBeVisible();
  await expect(drawer.getByRole('tab', { name: '回本' })).toHaveAttribute('aria-selected', 'true');
  await expect(drawer.getByText('盈亏 −304 = 节省 426 − 成本 730', { exact: true })).toBeVisible();

  rows = [attempt];
  report = { epoch: 3, attempts: [], tailCalls: 0, calls: [] };
  await page.evaluate(() => globalThis.signalRows());
  await expect(page.getByRole('treeitem').first()).toBeVisible();
  await drawer.getByRole('tab', { name: '上下文' }).click();
  await expect(drawer.getByText('合计 730', { exact: true })).toBeVisible();
  await expect(drawer.locator('.sw-cx-comp-row')).toHaveText(composition);
  await expect(drawer.getByText('主调用 3 次')).toBeVisible();
  const readout = drawer.locator('.sw-cx-read');
  await expect(readout).toContainText('第 3/3 次调用');
  await expect(readout).toContainText('累计输入 token：实际 2,220 · 未压缩 3,080');
  const chart = drawer.getByRole('group', { name: /^输入存量随/ });
  await chart.focus();
  await expect(readout).toContainText('第 3/3 次调用');
  await chart.press('ArrowLeft');
  await expect(readout).toContainText('累计输入 token：实际 1,600 · 未压缩 2,030');
  await drawer.getByRole('tab', { name: '回本' }).click();
  await button.click();
  await expect(drawer.getByText('截至第 3 步', { exact: true })).toBeVisible();
  expect(requests).toEqual([['inner-monitor/settlement/current', { sessionId: 'session' }]]);

  await drawer.getByRole('button', { name: zh['monitor.drawer.close'] }).click();
  await expect(drawer).toHaveCount(0);
  await button.click();
  await expect(drawer.getByRole('heading', { level: 2 })).toContainText('#3');
  await expect(drawer.getByText('本段暂无已提交的压缩')).toBeVisible();
  expect(requests).toHaveLength(2);
});

test('current file tiers only read on open, mark attributed lines in place and refresh on reopening', async ({ page }) => {
  let rows = [];
  let tier = 'N';
  const path = '/repo/example.js';
  const reads = [];
  await mount(page, (endpoint, body) => {
    if (endpoint === 'inner-monitor') return { attempts: rows, handoffs: [] };
    reads.push([endpoint, body]);
    const live = payload => ({ state: 'live', payload });
    if (endpoint === 'score-candidates') return live({ candidates: [{ kind: 'file', key: path, tier }] });
    if (endpoint === 'bucket/file') return live({ path, total: 3,
      runs: [{ offset: 2, lines: [{ number: 2, text: 'attributed line' }, { number: 3, text: 'unselected line' }] }],
      selectedLines: tier === 'N' ? [] : [2],
    });
    throw new Error(`Unexpected read: ${endpoint}`);
  });
  await page.addStyleTag({ content: `
    :root {
      --dsw-font-xxs-12: 12px/16px Arial; --dsw-alias-file-diff-added-marker: rgb(0, 128, 0);
      --dsw-alias-state-success-tertiary: rgb(200, 240, 200); --dsw-alias-state-warn-primary: rgb(162, 96, 0);
      --dsw-alias-state-business-primary: rgb(0, 80, 200); --dsw-alias-label-tertiary: rgb(98, 102, 108);
    }
    html, body, #root { height: 100%; margin: 0; }
    ${MONITOR_CSS}
  ` });
  await page.addStyleTag({ path: fileURLToPath(new URL('../../public/themes/file-rows.css', import.meta.url)) });
  const button = page.getByRole('button', { name: '当前分段文件', exact: true });
  const drawer = page.getByRole('complementary');
  await expect(page.getByText(zh['monitor.rows.empty'])).toBeVisible();
  await expect(button).toHaveAttribute('aria-expanded', 'false');
  expect(reads).toEqual([]);
  await button.click();
  await expect(button).toHaveAttribute('aria-expanded', 'true');
  await expect(drawer.getByRole('heading', { name: '当前分段文件', exact: true })).toBeVisible();
  await expect(drawer.getByText('高亮行是按当前设置选中、用于恢复上下文的内容。')).toBeVisible();
  const file = drawer.getByRole('button', { name: /example\.js/ });
  await expect(file.getByText('N', { exact: true })).toHaveCSS('border-top-style', 'dashed');
  await file.click();
  await expect(drawer.getByText('attributed line', { exact: true })).toBeVisible();
  await expect(drawer.locator('[data-counted]')).toHaveCount(0);

  tier = 'S';
  rows = [attempt];
  await page.evaluate(() => globalThis.signalRows());
  await expect(page.getByRole('treeitem').first()).toBeVisible();
  await button.click();
  await expect(file.getByText('N', { exact: true })).toBeVisible();
  const oneOpen = [['score-candidates', { sessionId: 'session' }], ['bucket/file', { sessionId: 'session', path }]];
  expect(reads).toEqual(oneOpen);

  await drawer.getByRole('button', { name: zh['monitor.drawer.close'] }).click();
  await button.click();
  await expect(file.getByText('S', { exact: true })).toBeVisible();
  await file.click();
  const counted = drawer.locator('[data-counted]');
  await expect(counted).toHaveText('2attributed line');
  await expect(counted.getByText('2', { exact: true })).toHaveCSS('box-shadow', /rgb\(0, 128, 0\).* inset/);
  await expect(drawer.getByText('unselected line', { exact: true })).toBeVisible();
  expect(reads).toEqual([...oneOpen, ...oneOpen]);
  // S keeps its own outline colour.
  await expect(file.getByText('S', { exact: true })).toHaveCSS('border-top-color', 'rgb(0, 80, 200)');

  // B is the badge's fifth look: the outline of A without A's fill, in none of the other tiers' colours.
  tier = 'B';
  await drawer.getByRole('button', { name: zh['monitor.drawer.close'] }).click();
  await button.click();
  const badge = file.getByText('B', { exact: true });
  await expect(badge).toBeVisible();
  await expect(badge).toHaveCSS('border-top-color', 'rgb(0, 128, 0)');
  await expect(badge).toHaveCSS('border-top-style', 'solid');
  await expect(badge).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await file.click();
  await expect(drawer.locator('[data-counted]')).toHaveText('2attributed line');
  await expect(drawer.getByText('unselected line', { exact: true })).toBeVisible();
});

test('switching sessions closes current file tiers and does not show the previous read', async ({ page }) => {
  const old = Promise.withResolvers();
  const reads = [];
  await mount(page, (endpoint, { sessionId }) => {
    if (endpoint === 'inner-monitor') return { attempts: [], handoffs: [] };
    reads.push([endpoint, sessionId]);
    if (sessionId === 'session') return old.promise;
    return { state: 'live', payload: { candidates: [] } };
  });
  const button = page.getByRole('button', { name: zh['monitor.toolbar.currentFiles'], exact: true });
  const drawer = page.getByRole('complementary');
  await button.click();
  await expect(drawer.getByRole('status')).toHaveText(zh['monitor.detail.loading']);
  await expect.poll(() => reads).toEqual([['score-candidates', 'session']]);
  await page.evaluate(() => globalThis.showMonitorSession('other'));
  await expect(drawer).toHaveCount(0);
  expect(reads).toEqual([['score-candidates', 'session']]);
  await button.click();
  await expect(drawer.getByRole('status')).toHaveText('当前没有归因文件。');
  old.resolve({ state: 'live', payload: { candidates: [{ kind: 'file', key: '/old.js', tier: 'A' }] } });
  await expect(drawer.getByRole('status')).toHaveText('当前没有归因文件。');
  expect(reads).toEqual([['score-candidates', 'session'], ['score-candidates', 'other']]);
});

test('the narrow context drawer leaves room to scroll focused content below the readout', async ({ page }) => {
  const calls = initial.calls.map(call => ({ ...call, stock: 999_999 }));
  await mount(page, endpoint => endpoint === 'inner-monitor' ? { attempts: [], handoffs: [] } : { ...initial, calls }, 'en');
  await page.addStyleTag({ content: `
    :root { --dsw-font-xxs-12: 12px/16px Arial; --dsw-font-xxxs-11: 11px/14px Arial; }
    html, body, #root { height: 100%; margin: 0; }
    ${MONITOR_CSS}
  ` });
  await page.getByRole('button', { name: en['monitor.toolbar.currentSettlement'], exact: true }).click();
  const drawer = page.getByRole('complementary');
  await drawer.getByRole('tab', { name: en['monitor.settlementPage.context'] }).click();
  const separator = drawer.getByRole('separator');
  const minWidth = Number(await separator.getAttribute('aria-valuemin'));
  while (Number(await separator.getAttribute('aria-valuenow')) > minWidth) await separator.press('ArrowRight');
  const readout = drawer.locator('.sw-cx-read');
  await expect(readout).toContainText('Cumulative input tokens: Actual 2,999,997 · Uncompressed 3,000,857');
  expect(await readout.evaluate(el => {
    const scrollport = el.closest('.sw-mon-drawer-body');
    return parseFloat(getComputedStyle(scrollport).scrollPaddingTop) >= el.getBoundingClientRect().height;
  })).toBe(true);
});

test('closing while a snapshot is loading keeps its late reply out of the next opening', async ({ page }) => {
  const first = Promise.withResolvers();
  let reads = 0;
  await mount(page, (endpoint) => {
    if (endpoint === 'inner-monitor') return { attempts: [], handoffs: [] };
    return ++reads === 1 ? first.promise : { epoch: 3, attempts: [], tailCalls: 0, calls: [] };
  });
  await page.evaluate(() => {
    const call = globalThis.monitorCall;
    globalThis.monitorCall = (endpoint, body) => {
      const reply = call(endpoint, body);
      if (endpoint !== 'inner-monitor') globalThis.firstReportReply ??= reply;
      return reply;
    };
  });
  const button = page.getByRole('button', { name: '当前分段结算', exact: true });
  const drawer = page.getByRole('complementary');
  await button.click();
  await expect.poll(() => reads).toBe(1);
  await drawer.getByRole('button', { name: zh['monitor.drawer.close'] }).click();
  await button.click();
  await expect(drawer.getByRole('heading', { level: 2 })).toContainText('#3');
  first.resolve(initial);
  await page.evaluate(async () => {
    await globalThis.firstReportReply;
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  await expect(drawer.getByRole('heading', { level: 2 })).toContainText('#3');
  expect(reads).toBe(2);
});

test('a committed compaction without a post measurement does not show a zero balance', async ({ page }) => {
  const pending = {
    ...attempt,
    contextChange: { before: 1030, after: null, delta: null, miss: null },
  };
  await mount(page, (endpoint) => endpoint === 'inner-monitor'
    ? { attempts: [pending], handoffs: [] }
    : { epoch: 2, attempts: [pending], tailCalls: 0, calls: [initial.calls[0]] });

  await page.getByRole('button', { name: '当前分段结算', exact: true }).click();
  const drawer = page.getByRole('complementary');
  await expect(drawer.getByText('截至第 1 步', { exact: true })).toBeVisible();
  await expect(drawer.getByText('待测量：本段还没有读数完整的压缩。')).toBeVisible();
  await expect(drawer.getByText(/^盈亏/)).toHaveCount(0);
});

test('a partially measured segment keeps the known balance and explains the missing stock chart', async ({ page }) => {
  const pending = { ...attempt, id: 14, stepN: 2, contextChange: { before: 627, after: null, delta: null, miss: null } };
  await mount(page, (endpoint) => endpoint === 'inner-monitor'
    ? { attempts: [attempt, pending], handoffs: [] }
    : { ...initial, attempts: [attempt, pending], tailCalls: 0 });

  await page.getByRole('button', { name: '当前分段结算', exact: true }).click();
  const drawer = page.getByRole('complementary');
  await expect(drawer.getByText('部分压缩待测量；合计仅纳入读数完整的压缩。')).toBeVisible();
  await expect(drawer.getByText('盈亏 −304 = 节省 426 − 成本 730', { exact: true })).toBeVisible();
  await drawer.getByRole('tab', { name: '上下文' }).click();
  await expect(drawer.getByText('此快照的调用读数不足，无法绘制输入存量图。')).toBeVisible();
  await expect(drawer.getByText('合计 730', { exact: true })).toBeVisible();
  await expect(drawer.locator('.sw-cx-comp-row')).toHaveText(composition);
});

test('a target is read once when it is chosen, at the cut the snapshot named, shown as an excerpt and expanded in place', async ({ page }) => {
  const text = 'abcdefghij'.repeat(40);
  const requests = [];
  await mount(page, (endpoint, body) => {
    if (endpoint === 'inner-monitor') return { attempts: [], handoffs: [] };
    requests.push([endpoint, body]);
    return endpoint === 'inner-monitor/settlement/target' ? { seq: body.seq, type: 'tool/result', text } : initial;
  });
  await page.getByRole('button', { name: '当前分段结算', exact: true }).click();
  const drawer = page.getByRole('complementary');
  await drawer.getByRole('tab', { name: '上下文' }).click();
  const row = drawer.getByRole('button', { name: '事件 #3 工具结果，回读 1 步' });
  await expect(row).toBeVisible();
  const targetReads = () => requests.filter(([endpoint]) => endpoint === 'inner-monitor/settlement/target');
  expect(targetReads(), 'nothing is read before a target is chosen').toEqual([]);

  await row.click();
  await expect(drawer.locator('[data-sw-recall-text="excerpt"]')).toHaveText(`${text.slice(0, 280)}…`);
  expect(targetReads()).toEqual([['inner-monitor/settlement/target', { sessionId: 'session', segment: 1, through: 99, seq: 3 }]]);

  await drawer.getByRole('button', { name: '展开全文（400 字）' }).click();
  await expect(drawer.locator('[data-sw-recall-text="whole"]')).toHaveText(text);
  await drawer.getByRole('button', { name: '收起' }).click();
  await expect(drawer.locator('[data-sw-recall-text="excerpt"]')).toBeVisible();
  expect(targetReads(), 'expanding reads nothing more').toHaveLength(1);
});

test('the before-first-seal band and legend stay muted in light and dark themes', async ({ page }) => {
  await mount(page, endpoint => (endpoint === 'inner-monitor' ? { attempts: [], handoffs: [] } : initial));
  await page.addStyleTag({ content: MONITOR_CSS });
  await page.getByRole('button', { name: '当前分段结算', exact: true }).click();
  const drawer = page.getByRole('complementary');
  await drawer.getByRole('tab', { name: '上下文' }).click();
  const bands = drawer.locator('rect.sw-rc-zero');
  const key = drawer.locator('.sw-rc-zero-key');
  await expect(bands).toHaveCount(2);

  for (const color of ['rgba(0, 0, 0, 0.04)', 'rgba(255, 255, 255, 0.06)']) {
    await page.evaluate(value => document.documentElement.style.setProperty('--dsw-alias-border-l1', value), color);
    expect(await bands.evaluateAll(nodes => nodes.map(node => getComputedStyle(node).fill))).toEqual([color, color]);
    await expect(key).toHaveCSS('background-color', color);
  }
  await page.evaluate(() => document.documentElement.style.removeProperty('--dsw-alias-border-l1'));
  expect(await bands.evaluateAll(nodes => nodes.map(node => getComputedStyle(node).fill))).toEqual(['rgba(0, 0, 0, 0)', 'rgba(0, 0, 0, 0)']);
  await expect(key).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
});

test('a snapshot with no recall activity shows its status on the payback tab and none of the unadjusted figures, the context tab keeping its own', async ({ page }) => {
  const { activity: _activity, ...older } = initial;
  await mount(page, endpoint => (endpoint === 'inner-monitor' ? { attempts: [], handoffs: [] } : older));
  await page.getByRole('button', { name: '当前分段结算', exact: true }).click();
  const drawer = page.getByRole('complementary');
  await expect(drawer.locator('[data-sw-monitor-notice="recall-unavailable"]')).toBeVisible();
  await expect(drawer.getByText(/盈亏|节省|成本/)).toHaveCount(0);
  await drawer.getByRole('tab', { name: '上下文' }).click();
  await expect(drawer.getByText('主调用 3 次')).toBeVisible();
  await expect(drawer.getByText(/^合计/)).toHaveCount(0);
});
