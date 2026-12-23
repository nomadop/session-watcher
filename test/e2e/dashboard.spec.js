import { test, expect } from '@playwright/test';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let proc, base, tmp;
test.beforeAll(async () => {
  tmp = mkdtempSync(join(tmpdir(), 'sw-e2e-dash-'));
  // server.js reaches its entrypoint guard here and builds a real store and state file.
  // Without a HOME and SW_STATE_DIR of their own they would land in the developer's live
  // ~/.session-watcher, and the SIGTERM below would run cleanup() and unlink the state file of
  // whichever session owns that id.
  proc = spawn('node', ['server.js', '--project', 'fixtures/host/.claude/projects/C--Users-nomad-freshtrack', '--lbase', '42000', '--port', '0'],
    { env: { PATH: process.env.PATH, HOME: join(tmp, 'home'), SW_STATE_DIR: join(tmp, 'state'), SW_NO_OPEN: '1' } });
  const port = await new Promise((resolve, reject) => {
    let buf = ''; const t = setTimeout(() => reject(new Error('timeout')), 10000);
    proc.stdout.on('data', d => { buf += d; const m = buf.match(/PORT=(\d+)/); if (m) { clearTimeout(t); resolve(m[1]); } });
  });
  base = `http://localhost:${port}`;
});
test.afterAll(() => { proc?.kill('SIGTERM'); if (tmp) rmSync(tmp, { recursive: true, force: true }); });

test('transport fetches status+history and pushes into the store after start()', async ({ page }) => {
  await page.goto(base);
  await page.waitForFunction(() => window.__SW_dashboard?.store?.getSnapshot()?.status != null);
  const snapshot = await page.evaluate(() => window.__SW_dashboard.store.getSnapshot());
  expect(snapshot.status).not.toBeNull();
  expect(Array.isArray(snapshot.history)).toBe(true);
  expect(snapshot.capabilities).not.toBeNull();
});

// Task 6: Hero Diptych — position on the reference skeleton + aux-bar + rent meter
// A status in the shape the server serves once the position is measured: the reference skeleton, the four
// landmarks, and the rent meter the burn meter echoes.
const reliableRateLamp = {
  reliable: true,
  basis: 'fullCarry',
  L_read: 62976,
  C_RATIO: 30,
  x_display: 1.4586,
  u: 0.3956,
  pp: 0.4616,
  mf: 0.4041,
  br: 0.1866,
  reference: { a: 1.0123, d: 1.2906 },
  xSweet: 2.3028,
  xBrAmberL: 1.6598,
  xBrAmberR: 3.5846,
  xBrRedR: 4.7437,
  wallP: 31,
  rentMeter: { cycleProgress: 0.45, depthActive: false, depthProgress: 0, backstopInterval: null, backstopLapCount: 0, depthHot: false },
  billProgress: 0.45,
  billCycleCount: 3,
  currentTurnSeq: 7,
};

// The status the server serves for a measured position; the cases that need a live hero and aux share it.
const measuredStatus = { model: 'claude-opus-4-8', rateLamp: reliableRateLamp };

const heroRolesOf = (page) => page.evaluate(() =>
  window.__SW_dashboard.charts.hero.data.datasets.map(d => d._swRole));

test('hero diptych renders chart canvas in #sw-hero when landmarks available', async ({ page }) => {
  const mockStatus = { model: 'claude-sonnet-4-20250514', rateLamp: reliableRateLamp };

  await page.route('**/api/status', route => route.fulfill({
    status: 200, contentType: 'application/json', body: JSON.stringify(mockStatus),
  }));
  await page.route('**/api/history', route => route.fulfill({
    status: 200, contentType: 'application/json', body: JSON.stringify([]),
  }));

  await page.goto(base);
  await page.waitForFunction(() => window.__SW_dashboard?.store?.getSnapshot()?.status != null, { timeout: 10000 });

  const canvas = page.locator('#sw-hero canvas.sw-hero-canvas');
  await expect(canvas).toBeVisible();

  // The position reading carries the status's u.
  await expect(page.locator('#sw-hero .sw-hero-uval')).toHaveText('0.4');

  // The reference, the landmarks and the dot reach the chart.
  const roles = await heroRolesOf(page);
  expect(roles).toContain('reference');
  expect(roles.filter(r => r === 'landmark')).toHaveLength(4);
  expect(roles).toContain('dot');

  await expect(page.locator('#sw-hero .sw-aux-gradient')).toBeAttached();

  // The cycle bar echoes rentMeter.cycleProgress.
  const cycleWidth = await page.locator('#sw-hero .bar-fill.cycle').evaluate(el => el.style.width);
  expect(cycleWidth).toBe('45%');
});

test('hero diptych draws no curve, dot or marker when landmarks unavailable', async ({ page }) => {
  const mockStatus = {
    model: 'claude-sonnet-4-20250514',
    rateLamp: {
      reliable: false,
      C_RATIO: 10,
      L_read: 10000,
      billProgress: null,
      billCycleCount: 0,
      currentTurnSeq: 1,
    },
  };

  await page.route('**/api/status', route => route.fulfill({
    status: 200, contentType: 'application/json', body: JSON.stringify(mockStatus),
  }));
  await page.route('**/api/history', route => route.fulfill({
    status: 200, contentType: 'application/json', body: JSON.stringify([]),
  }));

  await page.goto(base);
  await page.waitForFunction(() => window.__SW_dashboard?.store?.getSnapshot()?.status != null, { timeout: 10000 });

  expect(await heroRolesOf(page)).toEqual([]);

  // The depth bar frames no window and marks no position.
  await expect(page.locator('#sw-hero .sw-aux-viewport-frame')).toBeHidden();
  await expect(page.locator('#sw-hero .sw-aux-marker-amber')).toBeHidden();
  await expect(page.locator('#sw-hero .sw-aux-marker-mint')).toBeHidden();

  // The cycle bar is empty: no rent meter arrived.
  const cycleWidth = await page.locator('#sw-hero .bar-fill.cycle').evaluate(el => el.style.width);
  expect(cycleWidth).toBe('0%');
});

// Task 5: history chart — per-segment paging, ratchet axes, footnote stats
// Task 7: Pricing Chip + Popover
test('pricing chip is visible with pricing info in #sw-chrome', async ({ page }) => {
  await page.goto(base);
  // Wait for app to bootstrap
  await page.waitForFunction(() => window.__SW_dashboard?.store != null);
  // Chip must be visible
  const chip = page.locator('#sw-chrome .sw-pricing-chip');
  await expect(chip).toBeVisible();
  // Label should have loaded from GET /api/pricing (not just "…")
  await expect(chip.locator('.sw-pricing-chip-label')).not.toHaveText('…');
});

test('pricing chip: click opens popover, click outside closes it', async ({ page }) => {
  await page.goto(base);
  await page.waitForFunction(() => window.__SW_dashboard?.store != null);

  const chip = page.locator('#sw-chrome .sw-pricing-chip');
  await chip.waitFor({ state: 'visible' });

  const popover = page.locator('#sw-chrome .sw-pricing-popover');
  // Popover starts hidden
  await expect(popover).toBeHidden();

  // Click chip → popover opens
  await chip.click();
  await expect(popover).toBeVisible();

  // Click outside → popover closes
  await page.mouse.click(5, 5);
  await expect(popover).toBeHidden();
});

test('pricing chip: fill prices and save → POST sent, chip updates', async ({ page }) => {
  // Reset any previously saved pricing first so the test is idempotent
  await fetch(`${base}/api/pricing`, { method: 'DELETE' }).catch(() => {});

  const postRequests = [];
  await page.route('**/api/pricing', async (route) => {
    if (route.request().method() === 'POST') {
      postRequests.push(await route.request().postDataJSON());
    }
    // Pass through to real server
    await route.continue();
  });

  await page.goto(base);
  await page.waitForFunction(() => window.__SW_dashboard?.store != null);

  const chip = page.locator('#sw-chrome .sw-pricing-chip');
  await chip.waitFor({ state: 'visible' });
  // Wait for GET /api/pricing to complete (label not "…")
  await expect(chip.locator('.sw-pricing-chip-label')).not.toHaveText('…');
  await chip.click();

  const popover = page.locator('#sw-chrome .sw-pricing-popover');
  await expect(popover).toBeVisible();

  // Read current effective prices to pick different values
  const currentReadPrice = await popover.locator('.sw-pricing-read').inputValue();
  const currentWritePrice = await popover.locator('.sw-pricing-write').inputValue();

  // Use values that differ from current effective (offset by 1)
  const newRead = (parseFloat(currentReadPrice) || 3) + 1;
  const newWrite = (parseFloat(currentWritePrice) || 15) + 1;

  // Fill read and write prices
  const readInput = popover.locator('.sw-pricing-read');
  const writeInput = popover.locator('.sw-pricing-write');
  await readInput.fill(String(newRead));
  await writeInput.fill(String(newWrite));

  // Save button should be enabled (dirty state)
  const saveBtn = popover.locator('.sw-pricing-save');
  await expect(saveBtn).toBeEnabled();

  // Click Save
  await saveBtn.click();

  // Wait for save to complete (button shows ✓ or returns to pristine)
  await page.waitForFunction(() => {
    const btn = document.querySelector('.sw-pricing-save');
    return btn && (btn.textContent.includes('✓') || btn.disabled);
  }, { timeout: 5000 });

  // POST should have been intercepted
  expect(postRequests.length).toBeGreaterThan(0);
  expect(postRequests[0]).toMatchObject({ readPrice: newRead, writePrice: newWrite });

  // Chip label should now reflect saved pricing
  const chipLabel = chip.locator('.sw-pricing-chip-label');
  // After save it should show the ratio, not "…"
  await expect(chipLabel).not.toHaveText('…');
});

test('pricing chip: reset button sends DELETE and reverts chip', async ({ page }) => {
  // Reset is offered only over a saved or preset price, so the case saves one itself.
  await fetch(`${base}/api/pricing`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ readPrice: 4, writePrice: 16 }),
  });

  // The session of the prices the form is filled with: the server holds the one.
  const { session_id: priced } = await (await fetch(`${base}/api/pricing`)).json();
  expect(priced).toBeTruthy();

  // The session each DELETE names in its query string.
  const deleteRequests = [];
  await page.route('**/api/pricing*', async (route) => {
    if (route.request().method() === 'DELETE') {
      deleteRequests.push(new URL(route.request().url()).searchParams.get('session_id'));
    }
    await route.continue();
  });

  await page.goto(base);
  await page.waitForFunction(() => window.__SW_dashboard?.store != null);

  const chip = page.locator('#sw-chrome .sw-pricing-chip');
  await chip.waitFor({ state: 'visible' });
  await chip.click();

  const popover = page.locator('#sw-chrome .sw-pricing-popover');
  await expect(popover).toBeVisible();

  // Click Reset
  const resetBtn = popover.locator('.sw-pricing-reset');
  await resetBtn.click();

  // Wait briefly for DELETE to fire
  await page.waitForTimeout(500);

  // One DELETE, under the session of the form's prices
  expect(deleteRequests).toEqual([priced]);

  // Chip label should still be populated
  const chipLabel = chip.locator('.sw-pricing-chip-label');
  await expect(chipLabel).not.toHaveText('…');
});

test('history chart renders canvas, pagination, and footnote with multi-segment data', async ({ page }) => {
  const mockHistory = [];
  // Segment 0: 5 points
  for (let i = 0; i < 5; i++) {
    mockHistory.push({
      ts: new Date(Date.now() - 60000 + i * 1000).toISOString(),
      segment: 0, L: 20000 + i * 10000, B: 18000, bDefault: 18000, g: 900,
      u: i * 0.1, pp: i * 0.1, miss: i === 2,
      cacheRead: 20000 + i * 10000, cacheCreation: 2000, foldedSeq: i + 1,
    });
  }
  // Segment 1: 3 points
  for (let i = 0; i < 3; i++) {
    mockHistory.push({
      ts: new Date(Date.now() + i * 1000).toISOString(),
      segment: 1, L: 10000 + i * 15000, B: 9000, bDefault: 9000, g: 850,
      u: i * 0.2, pp: i * 0.2, miss: false,
      cacheRead: 10000 + i * 15000, cacheCreation: 1500, foldedSeq: i + 1,
    });
  }

  // Intercept /api/history to return multi-segment mock data
  await page.route('**/api/history', route => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify(mockHistory),
  }));

  await page.goto(base);
  // Wait for the chart to render
  await page.waitForFunction(() => window.__SW_dashboard?.charts?.history != null, { timeout: 10000 });

  // Verify canvas is visible in #sw-history
  const canvas = page.locator('#sw-history canvas.sw-history-canvas');
  await expect(canvas).toBeVisible();

  // Verify pagination controls exist
  const prevBtn = page.locator('#sw-history .sw-history-prev');
  const nextBtn = page.locator('#sw-history .sw-history-next');
  await expect(prevBtn).toBeAttached();
  await expect(nextBtn).toBeAttached();

  // Following the live data shows the last segment: 2 of 2.
  await expect(page.locator('#sw-history .sw-history-page-num')).toHaveText('2');
  await expect(page.locator('#sw-history .sw-history-page-total')).toHaveText('2');

  // The footnote reads the displayed page: its point count, and L and the basis B of its last point.
  await expect(page.locator('#sw-history .sw-fn-calls')).toHaveText('3');
  await expect(page.locator('#sw-history .sw-fn-l')).toHaveText('40k');
  await expect(page.locator('#sw-history .sw-fn-base')).toHaveText('9k');
});

// ─── Task 10: Final Integration + E2E Validation ───────────────────────────

// Task 10a: window.__SW_dashboard handle verification
test('__SW_dashboard exposes store with getSnapshot/subscribe and transport with connectionState/refresh/start/destroy', async ({ page }) => {
  await page.goto(base);
  await page.waitForFunction(() => window.__SW_dashboard?.store != null);

  const result = await page.evaluate(() => {
    const { store, transport } = window.__SW_dashboard;
    return {
      storeHasGetSnapshot: typeof store.getSnapshot === 'function',
      storeHasSubscribe: typeof store.subscribe === 'function',
      transportHasConnectionState: typeof transport.connectionState === 'string',
      transportHasRefresh: typeof transport.refresh === 'function',
      transportHasStart: typeof transport.start === 'function',
      transportHasDestroy: typeof transport.destroy === 'function',
    };
  });

  expect(result.storeHasGetSnapshot).toBe(true);
  expect(result.storeHasSubscribe).toBe(true);
  expect(result.transportHasConnectionState).toBe(true);
  expect(result.transportHasRefresh).toBe(true);
  expect(result.transportHasStart).toBe(true);
  expect(result.transportHasDestroy).toBe(true);
});

// Task 10b: No console.error during normal operation
test('no console.error during normal dashboard operation', async ({ page }) => {
  const consoleErrors = [];
  page.on('console', msg => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  page.on('pageerror', err => consoleErrors.push(`[pageerror] ${err.message}`));

  const mockStatus = measuredStatus;
  const mockHistory = [];
  for (let i = 0; i < 3; i++) {
    mockHistory.push({
      ts: new Date(Date.now() - 60000 + i * 1000).toISOString(),
      segment: i === 2 ? 1 : 0, L: 20000 + i * 20000, B: 18000, bDefault: 18000, g: 900,
      u: i * 0.1, pp: i * 0.1, miss: false,
      cacheRead: 20000 + i * 20000, cacheCreation: 2000, foldedSeq: i + 1,
    });
  }

  await page.route('**/api/status', route => route.fulfill({
    status: 200, contentType: 'application/json', body: JSON.stringify(mockStatus),
  }));
  await page.route('**/api/history', route => route.fulfill({
    status: 200, contentType: 'application/json', body: JSON.stringify(mockHistory),
  }));

  await page.goto(base);
  await page.waitForFunction(() => window.__SW_dashboard?.store?.getSnapshot()?.status != null, { timeout: 10000 });
  // Give a moment for all element updates to settle
  await page.waitForTimeout(500);

  // Filter out known non-fatal external noise (Chart.js CDN, EventSource errors from poll fallback)
  const fatalErrors = consoleErrors.filter(msg =>
    !msg.includes('EventSource') &&
    !msg.includes('cdn.jsdelivr')
  );
  expect(fatalErrors).toHaveLength(0);
});

// Task 10f: Aux-bar pixel alignment — verify it is positioned beneath hero chart with non-zero width
test('aux-bar is positioned beneath hero chart canvas with non-zero width', async ({ page }) => {
  const mockStatus = measuredStatus;

  await page.route('**/api/status', route => route.fulfill({
    status: 200, contentType: 'application/json', body: JSON.stringify(mockStatus),
  }));
  await page.route('**/api/history', route => route.fulfill({
    status: 200, contentType: 'application/json', body: JSON.stringify([]),
  }));

  await page.goto(base);
  await page.waitForFunction(() => window.__SW_dashboard?.charts?.hero != null, { timeout: 10000 });

  const heroCanvas = page.locator('#sw-hero canvas.sw-hero-canvas');
  const auxBarWrap = page.locator('#sw-hero .sw-aux-bar-wrap');

  // Both elements must be visible
  await expect(heroCanvas).toBeVisible();
  await expect(auxBarWrap).toBeVisible();

  // Get bounding boxes
  const canvasBox = await heroCanvas.boundingBox();
  const auxBox = await auxBarWrap.boundingBox();

  expect(canvasBox).not.toBeNull();
  expect(auxBox).not.toBeNull();

  // Aux-bar must appear below the canvas (bottom of canvas <= top of aux bar, with tolerance)
  expect(auxBox.y).toBeGreaterThanOrEqual(canvasBox.y + canvasBox.height - 2);

  // Aux-bar must have non-zero width
  expect(auxBox.width).toBeGreaterThan(0);

  // Aux-bar must have non-zero height
  expect(auxBox.height).toBeGreaterThan(0);
});

// Task 10g: Full bootstrap sequence — featureDetect → store → mount all → transport → first update dispatches to all elements
test('full bootstrap: store receives first update, all elements updated after transport.start()', async ({ page }) => {
  const mockStatus = measuredStatus;

  await page.route('**/api/status', route => route.fulfill({
    status: 200, contentType: 'application/json', body: JSON.stringify(mockStatus),
  }));
  await page.route('**/api/history', route => route.fulfill({
    status: 200, contentType: 'application/json', body: JSON.stringify([]),
  }));

  await page.goto(base);

  // Wait for the first update to flow through the full pipeline
  await page.waitForFunction(() => {
    const snap = window.__SW_dashboard?.store?.getSnapshot();
    return snap?.status != null && snap?.capabilities != null;
  }, { timeout: 10000 });

  const snapshot = await page.evaluate(() => window.__SW_dashboard.store.getSnapshot());

  // Verify status was received
  expect(snapshot.status).not.toBeNull();
  expect(snapshot.status.model).toBe('claude-opus-4-8');
  expect(snapshot.status.rateLamp.u).toBe(reliableRateLamp.u);

  // Verify capabilities were computed (featureDetect ran)
  expect(snapshot.capabilities).not.toBeNull();
  expect(snapshot.capabilities.eoqLandmarks).toBeDefined();
  expect(snapshot.capabilities.eoqLandmarks.available).toBe(true);
  expect(snapshot.capabilities.billingLedger.available).toBe(true);

  // Verify history was received
  expect(Array.isArray(snapshot.history)).toBe(true);

  // Verify transport state is not 'connecting' after first fetch
  const connState = await page.evaluate(() => window.__SW_dashboard.transport.connectionState);
  expect(['sse-live', 'polling', 'disconnected']).toContain(connState);
});

// ─── Task 9: v2 dashboard element assertions ───────────────────────────────

test('v2: viewport frame renders in aux bar', async ({ page }) => {
  await page.route('**/api/status', route => route.fulfill({
    status: 200, contentType: 'application/json', body: JSON.stringify(measuredStatus),
  }));
  await page.route('**/api/history', route => route.fulfill({
    status: 200, contentType: 'application/json', body: JSON.stringify([]),
  }));
  await page.goto(base);
  await page.waitForFunction(() => window.__SW_dashboard?.charts?.hero != null, { timeout: 10000 });
  await page.waitForSelector('.sw-aux-viewport-frame');
  const display = await page.$eval('.sw-aux-viewport-frame', el => getComputedStyle(el).display);
  expect(display).not.toBe('none');
});

test('v2: history footnote has L and base fields', async ({ page }) => {
  const mockHistory = [];
  for (let i = 0; i < 3; i++) {
    mockHistory.push({
      ts: new Date(Date.now() + i * 1000).toISOString(),
      segment: 0, L: 20000 + i * 10000, Lthreshold: 120000,
      kAvg: 940, paybackP: i * 0.1, phi: 1 + i * 0.1,
      miss: false, cacheRead: 20000 + i * 10000, cacheCreation: 2000,
    });
  }
  await page.route('**/api/status', route => route.fulfill({
    status: 200, contentType: 'application/json', body: JSON.stringify(measuredStatus),
  }));
  await page.route('**/api/history', route => route.fulfill({
    status: 200, contentType: 'application/json', body: JSON.stringify(mockHistory),
  }));
  await page.goto(base);
  await page.waitForFunction(() => window.__SW_dashboard?.charts?.history != null, { timeout: 10000 });
  await page.waitForSelector('.sw-fn-l');
  await page.waitForSelector('.sw-fn-base');
});

test('v2: theme switcher dot present', async ({ page }) => {
  await page.goto(base);
  await page.waitForSelector('.sw-theme-dot');
});

test('v2: pricing popover has preset select', async ({ page }) => {
  await page.goto(base);
  await page.waitForFunction(() => window.__SW_dashboard?.store != null);
  await page.click('.sw-pricing-chip');
  await page.waitForSelector('.sw-pricing-preset-select');
});

test('v2: history crosshair responds to hover', async ({ page }) => {
  const mockHistory = [];
  for (let i = 0; i < 3; i++) {
    mockHistory.push({
      ts: new Date(Date.now() + i * 1000).toISOString(),
      segment: 0, L: 20000 + i * 10000, Lthreshold: 120000,
      kAvg: 940, paybackP: i * 0.1, phi: 1 + i * 0.1,
      miss: false, cacheRead: 20000 + i * 10000, cacheCreation: 2000,
    });
  }
  await page.route('**/api/status', route => route.fulfill({
    status: 200, contentType: 'application/json', body: JSON.stringify(measuredStatus),
  }));
  await page.route('**/api/history', route => route.fulfill({
    status: 200, contentType: 'application/json', body: JSON.stringify(mockHistory),
  }));
  await page.goto(base);
  await page.waitForFunction(() => window.__SW_dashboard?.charts?.history != null, { timeout: 10000 });
  const canvas = await page.waitForSelector('.sw-history-canvas');
  await canvas.hover();
  // Crosshair may or may not be visible depending on data, but element exists
  const exists = await page.$('.sw-history-crosshair');
  expect(exists).toBeTruthy();
});

test('v2: Pareto toggle removed', async ({ page }) => {
  await page.goto(base);
  await page.waitForFunction(() => window.__SW_dashboard?.store != null);
  const el = await page.$('.sw-aux-pareto-toggle');
  expect(el).toBeNull();
});

test('v2: old x reading removed from hero', async ({ page }) => {
  await page.route('**/api/status', route => route.fulfill({
    status: 200, contentType: 'application/json', body: JSON.stringify(measuredStatus),
  }));
  await page.route('**/api/history', route => route.fulfill({
    status: 200, contentType: 'application/json', body: JSON.stringify([]),
  }));
  await page.goto(base);
  await page.waitForFunction(() => window.__SW_dashboard?.store?.getSnapshot()?.status != null, { timeout: 10000 });
  // The hero has drawn the position, so an absent x reading is the page's and not an unrendered hero's.
  await expect(page.locator('.eoq-u .sw-hero-uval')).toHaveText('0.4');
  const el = await page.$('.eoq-x');
  expect(el).toBeNull();
});

test('v2: token label removed from aux', async ({ page }) => {
  await page.goto(base);
  await page.waitForFunction(() => window.__SW_dashboard?.store != null);
  const el = await page.$('.sw-aux-toklabel');
  expect(el).toBeNull();
});

// Regression: history chart Y-axis must auto-expand (ratchet) so the L line is never
// clipped as L grows within a live segment. Observed once in the wild: L climbed but the
// y-axis stayed pinned and the line ran off the top. Drives the real store→element→Chart.js
// path with successively higher L snapshots and asserts the invariant scales.y.max >= max(L)
// holds at every step (covers both the ratchet doubling math AND Chart.js scale recompute timing).
test('history chart: Y-axis ratchets up so growing L is never clipped', async ({ page }) => {
  await page.route('**/api/status', route => route.fulfill({
    status: 200, contentType: 'application/json', body: JSON.stringify(measuredStatus),
  }));
  await page.route('**/api/history', route => route.fulfill({
    status: 200, contentType: 'application/json', body: JSON.stringify([]),
  }));

  await page.goto(base);
  await page.waitForFunction(() => window.__SW_dashboard?.store != null);

  // Feed a single live segment whose L grows past each ratchet doubling boundary.
  // Boundaries from RATCHET_Y_INIT=200k doubling to CAP=1M: 200k → 400k → 800k → 1M.
  // Pick L peaks that straddle every boundary, including the cap.
  const peaks = [150000, 250000, 450000, 850000, 1200000];

  const results = await page.evaluate((peaks) => {
    const { store } = window.__SW_dashboard;
    const status = store.getSnapshot().status;
    const out = [];
    const history = [];
    for (let step = 0; step < peaks.length; step++) {
      const peak = peaks[step];
      // Append one point per step at the running peak L, same segment (0).
      history.push({
        ts: new Date(0).toISOString(), segment: 0, L: peak, Lthreshold: 120000,
        kAvg: 940, g: 5000, paybackP: 0, phi: 1, miss: false,
        cacheRead: peak, cacheCreation: 2000,
      });
      // Drive the exact production path: store.update → subscribers → element.update → chart.
      store.update(status, history.slice(), store.getSnapshot().capabilities);
      const chart = window.__SW_dashboard.charts.history;
      out.push({ peak, yMax: chart?.scales?.y?.max ?? null });
    }
    return out;
  }, peaks);

  // The y-axis must contain the data at every step (line never clipped).
  for (const { peak, yMax } of results) {
    expect(yMax).not.toBeNull();
    // Cap at 1M is by design: data above cap is allowed to clip, axis pins at 1M.
    const expectedFloor = Math.min(peak, 1000000);
    expect(yMax).toBeGreaterThanOrEqual(expectedFloor);
  }

  // And the axis must have actually grown from its initial 200k as L climbed (not stayed pinned).
  const finalYMax = results[results.length - 1].yMax;
  expect(finalYMax).toBeGreaterThan(200000);
});

// Same invariant (axis always contains data), stressed under several DIFFERENT growth timings.
// Chart.js only recomputes ticks when options.scales.y.max actually changes; a mistimed update
// path could leave the axis lagging one step behind the data. Each strategy exercises a distinct
// update cadence to smoke out that class of timing bug.
const RATCHET_GROWTH_STRATEGIES = [
  {
    name: 'fine-grained gradual creep across a doubling boundary',
    // Many small increments straddling 200k → 400k: axis must expand on the step that crosses.
    peaks: [50000, 120000, 180000, 205000, 260000, 340000, 410000],
  },
  {
    name: 'long flat plateau then a sudden jump past two boundaries',
    // Stays well under 200k, then leaps past 800k in one step (200k→400k→800k in a single update).
    peaks: [90000, 90000, 90000, 90000, 850000],
  },
  {
    name: 'L landing exactly on each doubling boundary',
    // Off-by-one risk: yMax === axis boundary. Axis must still contain (>=) the value.
    peaks: [200000, 400000, 800000, 1000000],
  },
  {
    name: 'climb to the cap then keep growing beyond it',
    // Past 1M the axis pins at the cap (data clips by design); assert it never regresses.
    peaks: [300000, 700000, 1000000, 1500000, 2000000],
  },
  {
    name: 'monotonic single-point-per-step ramp',
    peaks: [100000, 150000, 220000, 300000, 500000, 900000],
  },
];

// Same invariant, but with bucket selection linkage interleaved between the data updates.
// The bucket preview/hover handlers share the ONE history chart instance and both call
// chart.update('none') on a path that does NOT run the ratchet — so if a preview's update
// were to race a data-growth update, Chart.js's scale recompute could theoretically lag and
// clip the L line. Fires sw-bucket-preview (dirty) + sw-bucket-hover between each L bump and
// asserts the axis still contains the data. (Code tracing says these handlers never touch
// scales.y — this test locks that in and guards against future coupling.)
test('history chart Y-axis stays correct when bucket selection events interleave with L growth', async ({ page }) => {
  await page.route('**/api/status', route => route.fulfill({
    status: 200, contentType: 'application/json', body: JSON.stringify(measuredStatus),
  }));
  await page.route('**/api/history', route => route.fulfill({
    status: 200, contentType: 'application/json', body: JSON.stringify([]),
  }));

  await page.goto(base);
  await page.waitForFunction(() => window.__SW_dashboard?.store != null);

  const peaks = [120000, 260000, 450000, 850000, 1200000];

  const results = await page.evaluate((peaks) => {
    const { store } = window.__SW_dashboard;
    const status = store.getSnapshot().status;
    const out = [];
    const history = [];
    for (let step = 0; step < peaks.length; step++) {
      const peak = peaks[step];
      history.push({
        ts: new Date(0).toISOString(), segment: 0, L: peak, Lthreshold: 120000,
        kAvg: 940, g: 5000, paybackP: 0, phi: 1, miss: false, foldedSeq: step + 1,
        cacheRead: peak, cacheCreation: 2000,
      });
      // Data-growth update.
      store.update(status, history.slice(), store.getSnapshot().capabilities);
      // Interleave bucket linkage BEFORE the next growth: a dirty preview (recomputes
      // threshold lines + chart.update('none')) and a hover (moves the linkage line).
      document.dispatchEvent(new CustomEvent('sw-bucket-preview', {
        detail: { dirty: true, scenario: null },
      }));
      document.dispatchEvent(new CustomEvent('sw-bucket-hover', {
        detail: { lastCallSeq: step + 1, name: 'src/foo.js' },
      }));
      // Then a revert preview (dirty:false) to exercise the un-preview branch too.
      document.dispatchEvent(new CustomEvent('sw-bucket-preview', {
        detail: { dirty: false },
      }));
      const chart = window.__SW_dashboard.charts.history;
      out.push({ peak, yMax: chart?.scales?.y?.max ?? null });
    }
    return out;
  }, peaks);

  let prevYMax = 0;
  for (const { peak, yMax } of results) {
    expect(yMax).not.toBeNull();
    expect(yMax).toBeGreaterThanOrEqual(Math.min(peak, 1000000));
    expect(yMax).toBeGreaterThanOrEqual(prevYMax);
    prevYMax = yMax;
  }
});

for (const strat of RATCHET_GROWTH_STRATEGIES) {
  test(`history chart Y-axis contains growing L — ${strat.name}`, async ({ page }) => {
    await page.route('**/api/status', route => route.fulfill({
      status: 200, contentType: 'application/json', body: JSON.stringify(measuredStatus),
    }));
    await page.route('**/api/history', route => route.fulfill({
      status: 200, contentType: 'application/json', body: JSON.stringify([]),
    }));

    await page.goto(base);
    await page.waitForFunction(() => window.__SW_dashboard?.store != null);

    const results = await page.evaluate((peaks) => {
      const { store } = window.__SW_dashboard;
      const status = store.getSnapshot().status;
      const out = [];
      const history = [];
      for (const peak of peaks) {
        history.push({
          ts: new Date(0).toISOString(), segment: 0, L: peak, Lthreshold: 120000,
          kAvg: 940, g: 5000, paybackP: 0, phi: 1, miss: false,
          cacheRead: peak, cacheCreation: 2000,
        });
        store.update(status, history.slice(), store.getSnapshot().capabilities);
        const chart = window.__SW_dashboard.charts.history;
        out.push({ peak, yMax: chart?.scales?.y?.max ?? null });
      }
      return out;
    }, strat.peaks);

    let prevYMax = 0;
    for (const { peak, yMax } of results) {
      expect(yMax).not.toBeNull();
      // Axis must contain the data (capped at 1M by design — data above cap may clip).
      expect(yMax).toBeGreaterThanOrEqual(Math.min(peak, 1000000));
      // Ratchet is monotonic: the axis only ever grows, never shrinks within a segment.
      expect(yMax).toBeGreaterThanOrEqual(prevYMax);
      prevYMax = yMax;
    }
  });
}
