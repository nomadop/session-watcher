import { test, expect } from '@playwright/test';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// The shared bucket panel as the dashboard mounts it, scoring live resources: the tier control of each row, the draft only
// Apply sends, the preview of the draft, and the readings of the formal baseline beside the attributed amounts. The page is
// served by the repository's own server over the fixture project; the bucket, score, preview and file endpoints are answered
// by the cases, which is what the host's two ports answer on either host.

let proc, base, tmp;

const A = '/repo/src/a.js';
const B = '/repo/src/b.js';
const C = '/repo/lib/c.js';
const D = '/repo/lib/d.js';
const E = '/repo/lib/e.js';
const TDD = 'skill:tdd';

const pathRow = (path, tokens, tier, bContribution, over = {}) => ({
  path, tokens, tier, bContribution, lastTurn: 3, lastCallSeq: 4, totalSpent: tokens + 1000, churn: 1.25, efficiency: 80, readCount: 2,
  editCount: 0, touchSeqs: [1, 2], pureRereads: 0, ...over,
});
// Five files in two directories, a skill and a bash residual. The formal baseline counts A in full where the estimate equals the
// attributed amount, 3.0k of the 15.0k of b.js at R, nothing of c.js at N, 380 of the 1.2k of d.js at S, and 1.5k of the 900 of
// e.js, an estimate over the amount attributed.
const BUCKETS = {
  dead: 40000,
  skills: [{ name: 'tdd', tokens: 3000, tier: 'A', bContribution: 3000, lastTurn: 2, lastCallSeq: 3 }],
  residual: { bash: [{ name: 'npm test', detail: '', tokens: 1200, count: 2, lastTurn: 3, lastCallSeq: 4, touchSeqs: [3] }], mcp: [], agent: [], tool: [] },
  paths: [
    pathRow(A, 20000, 'A', 20000), pathRow(B, 15000, 'R', 3000), pathRow(C, 1200, 'N', 0), pathRow(D, 1200, 'S', 380), pathRow(E, 900, 'A', 1500),
  ],
  totalB: 90000, totalL: 90000, bDefault: 67880, totalResidualRaw: 5000, totalResidual: 5000, currentTurnSeq: 5, segment: 0,
};

test.beforeAll(async () => {
  tmp = mkdtempSync(join(tmpdir(), 'sw-e2e-bucket-scoring-'));
  // A HOME and SW_STATE_DIR of its own keep the server's store and state file out of the developer's live ~/.session-watcher.
  proc = spawn('node', ['server.js', '--project', 'fixtures/host/.claude/projects/C--Users-nomad-freshtrack', '--lbase', '42000', '--port', '0'],
    { env: { PATH: process.env.PATH, HOME: join(tmp, 'home'), SW_STATE_DIR: join(tmp, 'state'), SW_NO_OPEN: '1' } });
  const port = await new Promise((resolve, reject) => {
    let buf = ''; const t = setTimeout(() => reject(new Error('timeout')), 10000);
    proc.stdout.on('data', d => { buf += d; const m = buf.match(/PORT=(\d+)/); if (m) { clearTimeout(t); resolve(m[1]); } });
  });
  base = `http://localhost:${port}`;
});
test.afterAll(() => { proc?.kill('SIGTERM'); if (tmp) rmSync(tmp, { recursive: true, force: true }); });

const reply = (status, body) => route => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
const lines = (...numbers) => numbers.map(number => ({ number, text: `line ${number} of the file` }));

/**
 * The dashboard over `buckets()`, the body the bucket endpoint answers at each poll. `applies` and `previews` collect the bodies the
 * page sends; `answerApply` and `answerPreview` are the status and body of those endpoints, the latter asked with the body it answers;
 * `answerFile` is that of the file endpoint. The page re-posts a standing preview at each poll, so the cases read what was posted, not how often.
 */
async function setupPage(page, {
  buckets = () => BUCKETS,
  answerApply = () => [200, { changed: true }],
  answerPreview = () => [200, { scenario: { reliable: false } }],
  answerFile = () => [200, { path: A, total: 9, runs: [{ offset: 2, lines: lines(2, 3) }, { offset: 6, lines: lines(6) }], selectedLines: [2, 6] }],
} = {}) {
  const applies = [];
  const previews = [];
  const files = [];
  await page.route('**/api/buckets', route => reply(200, buckets())(route));
  await page.route('**/api/user-overrides', async (route) => {
    applies.push(route.request().postDataJSON());
    const [status, body] = answerApply(applies.length);
    await reply(status, body)(route);
  });
  await page.route('**/api/preview', async (route) => {
    previews.push(route.request().postDataJSON());
    const [status, body] = answerPreview(previews.at(-1), previews.length);
    await reply(status, body)(route);
  });
  await page.route('**/api/bucket/file', async (route) => {
    files.push(route.request().postDataJSON());
    const [status, body] = answerFile(route.request().postDataJSON().path);
    await reply(status, body)(route);
  });
  await page.addInitScript(() => {
    window.__published = [];
    document.addEventListener('sw-bucket-preview', event => window.__published.push(event.detail));
  });
  await page.goto(base);
  await page.waitForFunction(() => window.__SW_dashboard?.store != null);
  await expect(rowOf(page, TDD)).toBeVisible();
  for (const dir of ['src', 'lib']) await dirRow(page, dir).locator('.bucket-name').click();
  await expect(rowOf(page, A)).toBeVisible();
  return { applies, previews, files };
}

const rowOf = (page, key) => page.locator(`.bucket-row[data-id="${key.startsWith('skill:') ? key : `file:${key}`}"]`);
const dirRow = (page, name) => page.locator('.bucket-row.is-dir', { has: page.locator('.bucket-name', { hasText: new RegExp(`^${name}$`) }) });
const controlOf = (page, key) => rowOf(page, key).locator('.bucket-tier');
const tierOf = async (page, key) => controlOf(page, key).getAttribute('data-tier');
const applyBtn = page => page.locator('#sw-buckets .bucket-apply-btn');
const discardBtn = page => page.locator('#sw-buckets .bucket-discard-btn');
const published = page => page.evaluate(() => window.__published);
const settle = page => page.waitForTimeout(150);

test('文件控件按 A → N → R → S → B → A 轮换，点击和键盘都能反复操作，转一圈回到正式档就没有草稿', async ({ page }) => {
  await setupPage(page);
  await expect(controlOf(page, A)).toHaveAttribute('data-tier', 'A');
  for (const expected of ['N', 'R', 'S', 'B', 'A']) {
    await controlOf(page, A).click();
    await expect(controlOf(page, A)).toHaveAttribute('data-tier', expected);
  }
  await expect(applyBtn(page)).toBeHidden();
  await expect(discardBtn(page)).toBeHidden();
  await expect(rowOf(page, A)).not.toHaveClass(/is-pending/);

  // The keyboard drives the same cycle from the row, and the focus stays on it across the redraws the draft causes.
  await rowOf(page, A).focus();
  for (const expected of ['N', 'R', 'S', 'B', 'A']) {
    await page.keyboard.press('Space');
    await expect(controlOf(page, A)).toHaveAttribute('data-tier', expected);
    await expect(rowOf(page, A)).toBeFocused();
  }
  // A file the formal tier of which is not A starts the cycle from where it stands.
  await controlOf(page, B).click();
  await expect(controlOf(page, B)).toHaveAttribute('data-tier', 'S');
  await controlOf(page, B).click();
  await expect(controlOf(page, B)).toHaveAttribute('data-tier', 'B');
  await controlOf(page, B).click();
  await expect(controlOf(page, B)).toHaveAttribute('data-tier', 'A');
  await controlOf(page, B).click();
  await expect(controlOf(page, B)).toHaveAttribute('data-tier', 'N');
});

test('B 档：控件显示 B 并按计算样式与其余四档区分，提示说它保留什么、下一档是 A；预览和 Apply 都带 B', async ({ page }) => {
  const { applies, previews } = await setupPage(page);
  const look = key => controlOf(page, key).evaluate(el => {
    const style = getComputedStyle(el);
    return { text: el.textContent, borderStyle: style.borderTopStyle, border: style.borderTopColor, color: style.color, background: style.backgroundColor, title: el.title };
  });
  const seen = { A: await look(A), N: await look(C), R: await look(B), S: await look(D) };
  await controlOf(page, D).click();
  await expect(controlOf(page, D)).toHaveAttribute('data-tier', 'B');
  const b = await look(D);
  expect(b.text).toBe('B');
  expect(b.borderStyle).toBe('solid');
  expect(b.background).toBe('rgba(0, 0, 0, 0)');
  expect(b.color).toBe(b.border);
  // B's outline colour is none of N's, R's or S's, and unlike A's mark it has no fill.
  for (const other of [seen.N, seen.R, seen.S]) expect(b.border).not.toBe(other.border);
  expect(b.background).not.toBe(seen.A.background);
  expect(b.title).toMatch(/^Tier B: .*Click for A\.$/);
  for (const stale of [/symbol/i, /clipped/i, /head and tail/i]) expect(b.title).not.toMatch(stale);
  await expect(rowOf(page, D)).toHaveClass(/is-pending/);
  await expect.poll(() => previews.at(-1)).toEqual({ scores: { [D]: 'B' } });
  await applyBtn(page).click();
  await expect.poll(() => applies.length).toBe(1);
  expect(applies[0]).toEqual({ scores: { [D]: 'B' } });
});

test('B 档的文件：控件按正式档显示 B，下一档回 A，抽屉标出主机给的所选行，那是已归因行的子集', async ({ page }) => {
  const atB = { ...BUCKETS, paths: BUCKETS.paths.map(row => (row.path === A ? { ...row, tier: 'B' } : row)) };
  const { files } = await setupPage(page, { buckets: () => atB });
  await expect(controlOf(page, A)).toHaveAttribute('data-tier', 'B');
  await expect(rowOf(page, A)).not.toHaveClass(/is-pending/);
  await controlOf(page, A).click();
  await expect(controlOf(page, A)).toHaveAttribute('data-tier', 'A');
  await controlOf(page, A).click();
  await expect(controlOf(page, A)).toHaveAttribute('data-tier', 'N');
  await rowOf(page, A).locator('.bucket-name').click();
  expect(files).toEqual([{ path: A }]);
  const drawer = page.locator('.sw-filedrawer');
  // The lines the stub's host selects are 2 and 6 of the held 2, 3 and 6; line 3 is held and not selected.
  await expect(drawer.locator('.sw-fl-row[data-counted] .sw-fl-n')).toHaveText(['2', '6']);
  await expect(drawer.locator('.sw-fl-row:not([data-counted]) .sw-fl-n')).toHaveText(['3']);
  await expect(drawer.locator('.sw-filedrawer-counted')).toContainText('2 of 3');
});

test('skill 只在 A 和 N 之间切换，键盘同样', async ({ page }) => {
  await setupPage(page);
  await expect(controlOf(page, TDD)).toHaveAttribute('data-tier', 'A');
  await controlOf(page, TDD).click();
  await expect(controlOf(page, TDD)).toHaveAttribute('data-tier', 'N');
  await controlOf(page, TDD).click();
  await expect(controlOf(page, TDD)).toHaveAttribute('data-tier', 'A');
  await rowOf(page, TDD).focus();
  await page.keyboard.press('Space');
  await expect(controlOf(page, TDD)).toHaveAttribute('data-tier', 'N');
  await page.keyboard.press('Space');
  await expect(controlOf(page, TDD)).toHaveAttribute('data-tier', 'A');
});

test('目录的档位样式和动作按草稿覆盖后的子文件算：全 A 实心、点了全 N，全 N 空心、其余三角、点了全 A，目录自己不提交键', async ({ page }) => {
  const { applies } = await setupPage(page);
  const src = dirRow(page, 'src').locator('.bucket-tier');
  const lib = dirRow(page, 'lib').locator('.bucket-tier');
  // src holds a.js at A and b.js at R, lib holds c.js at N, d.js at S and e.js at A: both are mixed.
  await expect(src).toHaveAttribute('data-state', 'mixed');
  await expect(lib).toHaveAttribute('data-state', 'mixed');

  await src.click();
  for (const key of [A, B]) await expect(controlOf(page, key)).toHaveAttribute('data-tier', 'A');
  await expect(src).toHaveAttribute('data-state', 'A');
  await src.click();
  for (const key of [A, B]) await expect(controlOf(page, key)).toHaveAttribute('data-tier', 'N');
  await expect(src).toHaveAttribute('data-state', 'N');
  await src.click();
  for (const key of [A, B]) await expect(controlOf(page, key)).toHaveAttribute('data-tier', 'A');

  // One child moved away from A makes it mixed again, and the next click takes every child to A, not to N.
  await controlOf(page, A).click();
  await expect(controlOf(page, A)).toHaveAttribute('data-tier', 'N');
  await expect(src).toHaveAttribute('data-state', 'mixed');
  await src.click();
  for (const key of [A, B]) await expect(controlOf(page, key)).toHaveAttribute('data-tier', 'A');

  await applyBtn(page).click();
  await expect.poll(() => applies.length).toBe(1);
  // Only the files the draft really changed against their formal tier go out: b.js, formally R, is the one left, at A.
  expect(applies[0]).toEqual({ scores: { [B]: 'A' } });
  expect(Object.keys(applies[0].scores).some(key => key.startsWith('dir:') || key === 'src' || key.endsWith('/src'))).toBe(false);
});

test('目录的折叠和文件的查行是独立动作：点名字不改档，点控件不折叠也不开抽屉', async ({ page }) => {
  const { applies, files } = await setupPage(page);
  const src = dirRow(page, 'src');
  await src.locator('.bucket-tier').click();
  await expect(rowOf(page, A)).toBeVisible();
  await src.locator('.bucket-name').click();
  await expect(rowOf(page, A)).toBeHidden();
  expect(await tierOf(page, B)).toBe('A');
  await src.locator('.bucket-name').click();
  await expect(rowOf(page, A)).toBeVisible();
  await controlOf(page, A).click();
  await expect(page.locator('.sw-filedrawer.sw-drawer-open')).toHaveCount(0);
  expect(files).toEqual([]);
  expect(applies).toEqual([]);
});

test('键盘：目录行 Enter 折叠、Space 切档，文件行 Enter 开抽屉、Space 切档且不开', async ({ page }) => {
  await setupPage(page);
  const src = dirRow(page, 'src');
  await src.focus();
  await page.keyboard.press('Enter');
  await expect(rowOf(page, A)).toBeHidden();
  await expect(src.locator('.bucket-tier')).toHaveAttribute('data-state', 'mixed');
  await page.keyboard.press('Enter');
  await expect(rowOf(page, A)).toBeVisible();
  await src.focus();
  await page.keyboard.press('Space');
  await expect(src.locator('.bucket-tier')).toHaveAttribute('data-state', 'A');

  await rowOf(page, A).focus();
  await page.keyboard.press('Space');
  await expect(page.locator('.sw-filedrawer.sw-drawer-open')).toHaveCount(0);
  await rowOf(page, A).focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('.sw-filedrawer.sw-drawer-open')).toBeVisible();
});

test('残余、固定项和 others 不是评分对象：没有控件，点击和空格都不产生草稿', async ({ page }) => {
  const { applies } = await setupPage(page);
  await page.locator('#sw-buckets .section-label[data-section="output"]').click();
  for (const row of [page.locator('.bucket-row', { hasText: 'system prompt' }), page.locator('.bucket-row', { hasText: 'npm test' }), page.locator('.bucket-row', { hasText: 'others' })]) {
    await expect(row).toBeVisible();
    // The row keeps the place of a control, which is empty: no tier, no state, nothing to click.
    await expect(row.locator('.bucket-tier.is-none')).toHaveCount(1);
    await expect(row.locator('.bucket-tier[data-tier], .bucket-tier[data-state]')).toHaveCount(0);
    await expect(row.locator('.bucket-cb')).toHaveCount(0);
    await row.focus();
    await page.keyboard.press('Space');
  }
  await expect(applyBtn(page)).toBeHidden();
  expect(applies).toEqual([]);
});

test('只有待提交的行有淡底：整行不按正式档染色，N 也不压暗，草稿回到正式档淡底就没了', async ({ page }) => {
  await setupPage(page);
  const opacityOf = key => rowOf(page, key).evaluate(row => getComputedStyle(row).opacity);
  expect(await opacityOf(C)).toBe('1');
  expect(await rowOf(page, C).evaluate(row => row.classList.contains('is-excluded'))).toBe(false);
  await controlOf(page, B).click();
  await expect(rowOf(page, B)).toHaveClass(/is-pending/);
  await expect(rowOf(page, A)).not.toHaveClass(/is-pending/);
  await expect(rowOf(page, C)).not.toHaveClass(/is-pending/);
  await expect.poll(async () => rowOf(page, B).evaluate(row => getComputedStyle(row).backgroundColor)).not.toBe(await rowOf(page, A).evaluate(row => getComputedStyle(row).backgroundColor));
  // A directory submits no key, so it carries no pending mark of its own.
  await expect(dirRow(page, 'src')).not.toHaveClass(/is-pending/);
  for (let step = 0; step < 4; step += 1) await controlOf(page, B).click();
  await expect(controlOf(page, B)).toHaveAttribute('data-tier', 'R');
  await expect(rowOf(page, B)).not.toHaveClass(/is-pending/);
});

test('只有 Apply 才交付：草稿只发改动的键，不动的键不发，成功后草稿清掉，没有隐式写入', async ({ page }) => {
  const { applies } = await setupPage(page);
  await controlOf(page, A).click();
  await controlOf(page, TDD).click();
  for (let step = 0; step < 5; step += 1) await controlOf(page, E).click();
  await settle(page);
  expect(applies).toEqual([]);
  await expect(applyBtn(page)).toBeVisible();
  await applyBtn(page).click();
  await expect.poll(() => applies.length).toBe(1);
  expect(applies[0]).toEqual({ scores: { [A]: 'N', [TDD]: 'N' } });
  await expect(applyBtn(page)).toBeHidden();
  await expect(rowOf(page, A)).not.toHaveClass(/is-pending/);
});

test('Apply 被拒绝不算成功：草稿还在，提示一句，不自动改成部分提交', async ({ page }) => {
  const { applies } = await setupPage(page, {
    answerApply: () => [400, { error: 'invalid_scores', message: 'The batch was refused whole: unknown_resource' }],
  });
  await controlOf(page, A).click();
  await controlOf(page, B).click();
  await applyBtn(page).click();
  await expect.poll(() => applies.length).toBe(1);
  await expect(page.locator('#sw-buckets .bucket-apply-notice')).toBeVisible();
  await expect(controlOf(page, A)).toHaveAttribute('data-tier', 'N');
  await expect(controlOf(page, B)).toHaveAttribute('data-tier', 'S');
  await expect(applyBtn(page)).toBeVisible();
  await settle(page);
  expect(applies).toEqual([{ scores: { [A]: 'N', [B]: 'S' } }]);
});

test('Discard draft 只清草稿：不写入、不动正式读数，预览被撤掉；恢复默认的按钮、Prepare handoff 和旧勾选都没有了', async ({ page }) => {
  const { applies } = await setupPage(page);
  await expect(page.locator('#sw-buckets').getByText('Prepare handoff')).toHaveCount(0);
  await expect(page.locator('#sw-buckets .bucket-reset-btn, #sw-buckets .bucket-copy-btn, #sw-buckets .bucket-cb')).toHaveCount(0);
  const readings = () => page.locator('#sw-buckets .header-stats').innerText();
  const before = await readings();
  await controlOf(page, A).click();
  await controlOf(page, D).click();
  await expect.poll(async () => (await published(page)).at(-1)?.dirty).toBe(true);
  expect(await readings()).toBe(before);
  await discardBtn(page).click();
  await expect(controlOf(page, A)).toHaveAttribute('data-tier', 'A');
  await expect(controlOf(page, D)).toHaveAttribute('data-tier', 'S');
  await expect(applyBtn(page)).toBeHidden();
  await expect(discardBtn(page)).toBeHidden();
  expect((await published(page)).at(-1)).toEqual({ dirty: false });
  expect(applies).toEqual([]);
});

test('草稿的预览用同一份改动的 { scores }，更新到最新，不改行、桶头和抽屉，预览不可用也不挡 Apply', async ({ page }) => {
  const scenario = { reliable: true, bDefault: 50000, u: 1.2, pp: 0.1, trajectory: [], wallP: 60 };
  const { applies, previews } = await setupPage(page, {
    answerPreview: body => (body.scores[A] === 'N' ? [200, { scenario }] : [500, { error: 'boom' }]),
  });
  const surface = () => page.evaluate(() => ({
    header: document.querySelector('#sw-buckets .header-stats').innerText,
    rows: [...document.querySelectorAll('#sw-buckets .bucket-tokens')].map(el => el.textContent),
  }));
  const before = await surface();
  await controlOf(page, A).click();
  await expect.poll(() => previews.length).toBeGreaterThan(0);
  expect(previews).toEqual(previews.map(() => ({ scores: { [A]: 'N' } })));
  await expect.poll(async () => (await published(page)).at(-1)?.scenario).toEqual(scenario);
  expect(await surface()).toEqual(before);

  await controlOf(page, A).click();
  await expect.poll(() => previews.at(-1)).toEqual({ scores: { [A]: 'R' } });
  await expect.poll(async () => (await published(page)).at(-1)).toEqual({ dirty: true, scenario: null });
  expect(await surface()).toEqual(before);
  await expect(applyBtn(page)).toBeVisible();
  await applyBtn(page).click();
  await expect.poll(() => applies.length).toBe(1);
  expect(applies[0]).toEqual({ scores: { [A]: 'R' } });
});

test('文件行读 B/归因量，没有箭头和列头，悬浮提示解释；skill 只有一个数；目录行只有归因合计', async ({ page }) => {
  await setupPage(page);
  const reading = key => rowOf(page, key).locator('.bucket-tokens');
  await expect(reading(A)).toHaveText('20.0k/20.0k');
  await expect(reading(B)).toHaveText('3.0k/15.0k');
  await expect(reading(C)).toHaveText('0/1.2k');
  await expect(reading(D)).toHaveText('380/1.2k');
  await expect(reading(E)).toHaveText('1.5k/900');
  await expect(reading(TDD)).toHaveText('3.0k');
  await expect(dirRow(page, 'src').locator('.bucket-tokens')).toHaveText('35.0k');
  await expect(dirRow(page, 'lib').locator('.bucket-tokens')).toHaveText('3.3k');
  await expect(page.locator('#sw-buckets .bucket-tokens', { hasText: /[→↑↓]/ })).toHaveCount(0);
  await expect(page.locator('#sw-buckets .bucket-col-head, #sw-buckets .bucket-columns')).toHaveCount(0);
  const tip = await reading(D).getAttribute('title');
  expect(tip).toMatch(/380/);
  expect(tip).toMatch(/1\.2k/);
  expect(tip?.toLowerCase()).toMatch(/baseline|counted/);
  // A draft changes the control and the pending mark, and no reading.
  await controlOf(page, D).click();
  await expect(reading(D)).toHaveText('380/1.2k');
});

test('桶头：selected 是正式 B 减固定项，discarded 是全部归因减正式 B，环图结构不变，固定项有自己的弧', async ({ page }) => {
  await setupPage(page);
  // selected = 67880 − 40000, discarded = (20000 + 15000 + 1200 + 1200 + 900 + 3000 + 1200 + 3800) − 27880.
  await expect(page.locator('#sw-buckets .stat-selected')).toHaveText('selected 27.9k');
  await expect(page.locator('#sw-buckets .stat-discarded')).toHaveText('discarded 18.4k');
  const arcs = await page.evaluate(() => Object.fromEntries(['system', 'selected', 'discarded'].map(name => [name, document.querySelector(`#sw-buckets .donut-${name}`).getAttribute('stroke-dasharray')])));
  const length = value => parseFloat(value.split(' ')[0]);
  const sum = length(arcs.system) + length(arcs.selected) + length(arcs.discarded);
  expect(sum).toBeGreaterThan(87.5);
  expect(sum).toBeLessThan(88.5);
  const total = 40000 + 27880 + 18420;
  expect(length(arcs.system)).toBeCloseTo(88 * 40000 / total, 0);
  expect(length(arcs.selected)).toBeCloseTo(88 * 27880 / total, 0);
});

test('minibar：淡层外宽仍按归因量取平方根，实色在淡层里按 min(1, B/归因量) 线性填充，只钳颜色、真正为零不画实色', async ({ page }) => {
  await setupPage(page);
  const geometry = key => rowOf(page, key).evaluate(row => {
    const bar = row.querySelector('.bucket-bar');
    const fill = row.querySelector('.bucket-fill');
    return { outer: bar.getBoundingClientRect().width, wrap: row.querySelector('.bucket-bar-wrap').getBoundingClientRect().width, fill: fill ? fill.getBoundingClientRect().width : null };
  });
  const a = await geometry(A);
  const b = await geometry(B);
  const c = await geometry(C);
  const d = await geometry(D);
  const e = await geometry(E);
  // The widest leaf takes the whole track, and the rest follow the square root of what they hold: the scale the panel always had.
  expect(a.outer).toBeCloseTo(a.wrap, 0);
  expect(b.outer / a.outer).toBeCloseTo(Math.sqrt(15000 / 20000), 1);
  expect(e.outer / a.outer).toBeCloseTo(Math.sqrt(900 / 20000), 1);
  // The solid layer is the share of the light one that B is of the attributed amount, and no more than all of it.
  expect(a.fill / a.outer).toBeCloseTo(1, 2);
  expect(b.fill / b.outer).toBeCloseTo(3000 / 15000, 2);
  expect(d.fill / d.outer).toBeCloseTo(380 / 1200, 2);
  expect(e.fill / e.outer).toBeCloseTo(1, 2);
  expect(c.fill).toBeNull();
  // The numbers are not clamped with the colour.
  await expect(rowOf(page, E).locator('.bucket-tokens')).toHaveText('1.5k/900');
});

test('没有正式估值时：行读数不编造 B，不画实色，桶头不编造 selected 和 discarded，Apply 照样可用', async ({ page }) => {
  const unavailable = {
    ...BUCKETS, bDefault: 0,
    skills: BUCKETS.skills.map(row => ({ ...row, bContribution: null })),
    paths: BUCKETS.paths.map(row => ({ ...row, bContribution: null })),
  };
  const { applies } = await setupPage(page, { buckets: () => unavailable });
  await expect(rowOf(page, D).locator('.bucket-tokens')).toHaveText('—/1.2k');
  await expect(rowOf(page, TDD).locator('.bucket-tokens')).toHaveText('3.0k');
  await expect(page.locator('#sw-buckets .bucket-fill')).toHaveCount(0);
  await expect(page.locator('#sw-buckets .stat-selected')).toHaveText('selected —');
  await expect(page.locator('#sw-buckets .stat-discarded')).toHaveText('discarded —');
  await controlOf(page, A).click();
  await applyBtn(page).click();
  await expect.poll(() => applies.length).toBe(1);
});

test('抽屉标出现在会计入的行，并说明是按当前归因和已生效档位会计入，不混入草稿；没有 selectedLines 就不标', async ({ page }) => {
  const { files } = await setupPage(page);
  await controlOf(page, A).click();
  await rowOf(page, A).locator('.bucket-name').click();
  await expect(page.locator('.sw-filedrawer.sw-drawer-open')).toBeVisible();
  expect(files).toEqual([{ path: A }]);
  const drawer = page.locator('.sw-filedrawer');
  await expect(drawer.locator('.sw-fl-row[data-counted]')).toHaveCount(2);
  await expect(drawer.locator('.sw-fl-row[data-counted] .sw-fl-n')).toHaveText(['2', '6']);
  await expect(drawer.locator('.sw-fl-row:not([data-counted]) .sw-fl-n')).toHaveText(['3']);
  const notes = await drawer.locator('.sw-filedrawer-counted').innerText();
  expect(notes).toMatch(/2 of 3/);
  expect(notes.toLowerCase()).toMatch(/current attribution/);
  expect(notes.toLowerCase()).toMatch(/tier in force/);
  expect(notes.toLowerCase()).not.toMatch(/already counted/);
  await expect(drawer.locator('.sw-filedrawer-held')).toHaveText('Holds 3 of 9 lines');
});

test('抽屉：主机没有给 selectedLines 时不标、不写会计入，读不了的文件沿用原提示', async ({ page }) => {
  let body = { path: A, total: 9, runs: [{ offset: 2, lines: lines(2, 3) }] };
  await setupPage(page, { answerFile: () => [200, body] });
  await rowOf(page, A).locator('.bucket-name').click();
  const drawer = page.locator('.sw-filedrawer');
  await expect(drawer.locator('.sw-fl-row')).toHaveCount(2);
  await expect(drawer.locator('.sw-fl-row[data-counted]')).toHaveCount(0);
  await expect(drawer.locator('.sw-filedrawer-counted')).toHaveText('');
  await page.keyboard.press('Escape');
  body = { path: A, reason: 'missing' };
  await rowOf(page, A).locator('.bucket-name').click();
  await expect(drawer.locator('.sw-filedrawer-notice')).toHaveText('Unreadable: Missing');
  await expect(drawer.locator('.sw-filedrawer-counted')).toHaveText('');
});

// The data a poll or a scan brings: the same snapshot with `change` applied to the status and to the bucket data it holds.
const arrive = (page, change) => page.evaluate(({ segment, tiers }) => {
  const { store } = window.__SW_dashboard;
  const { status, history, capabilities, bucketData } = store.getSnapshot();
  store.update(
    segment === undefined ? status : { ...status, segment },
    history, capabilities,
    { ...bucketData, paths: bucketData.paths.map(row => (row.path in tiers ? { ...row, tier: tiers[row.path] } : row)) },
  );
}, { segment: change.segment, tiers: change.tiers ?? {} });

test('换段沿用已有清理：草稿和它的预览一起清掉', async ({ page }) => {
  await setupPage(page);
  await controlOf(page, A).click();
  await expect(rowOf(page, A)).toHaveClass(/is-pending/);
  await arrive(page, {});
  await expect(rowOf(page, A)).toHaveClass(/is-pending/);
  const segment = await page.evaluate(() => window.__SW_dashboard.store.getSnapshot().status.segment);
  await arrive(page, { segment: segment + 1 });
  await expect(applyBtn(page)).toBeHidden();
  await expect(controlOf(page, A)).toHaveAttribute('data-tier', 'A');
  await expect(rowOf(page, A)).not.toHaveClass(/is-pending/);
  expect((await published(page)).at(-1)).toEqual({ dirty: false });
});

test('正式档位变了：草稿里等于新正式档的键自己退出，其余保留，之后只发仍不同的键', async ({ page }) => {
  const { applies } = await setupPage(page);
  await controlOf(page, A).click();
  await controlOf(page, B).click();
  await expect(controlOf(page, A)).toHaveAttribute('data-tier', 'N');
  await arrive(page, { tiers: { [A]: 'N' } });
  await expect(rowOf(page, A)).not.toHaveClass(/is-pending/);
  await expect(controlOf(page, A)).toHaveAttribute('data-tier', 'N');
  await expect(rowOf(page, B)).toHaveClass(/is-pending/);
  await applyBtn(page).click();
  await expect.poll(() => applies.length).toBe(1);
  expect(applies[0]).toEqual({ scores: { [B]: 'S' } });
});
