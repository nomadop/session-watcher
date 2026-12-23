// The dashboard's writes follow the session the page shows: Apply, Save and Reset carry the id of the data they were made from, and nothing of a
// session the page has left is written into or shown as the next one's.
import test from 'node:test';
import assert from 'node:assert/strict';

import { mount as mountBucketPanel } from '../public/elements/bucketPanel.js';
import { mount as mountPricingChip, RESET_FAILED_MESSAGE } from '../public/elements/pricingChip.js';
import { DEFAULT_CACHE_TTL } from '../lib/constants.js';
import { modelPolicyFor } from '../lib/model-policy.js';
import { STALE_SESSION_MESSAGE, pricingResponse } from '../lib/wire.js';
import { installDocument } from './helpers/fake-dom.js';

const flush = () => new Promise(resolve => setImmediate(resolve));

// A `ctx.request` whose every call waits to be answered by hand.
function requests() {
  const calls = [];
  const request = (url, init = {}) => new Promise((resolve, reject) => {
    calls.push({
      url, method: init.method ?? 'GET', body: init.body === undefined ? undefined : JSON.parse(init.body), answered: false,
      answer(body, status = 200) {
        this.answered = true;
        resolve({ ok: status < 300, status, json: async () => body });
        return flush();
      },
      fail() {
        this.answered = true;
        reject(new TypeError('fetch failed'));
        return flush();
      },
    });
  });
  const waiting = (method, path = '/api/') => calls.filter(call => !call.answered && call.method === method && call.url.startsWith(path));
  return { calls, request, waiting };
}

// ── Pricing ─────────────────────────────────────────────────────────────────

const PRICES = { A: { readPrice: 0.3, writePrice: 3 }, B: { readPrice: 0.5, writePrice: 6 } };
const priced = session_id => ({
  session_id, modelDefault: { model: 'm' }, presets: [], saved: { ...PRICES[session_id], presetId: null },
  effective: { ...PRICES[session_id], source: 'saved', ratio: PRICES[session_id].writePrice / PRICES[session_id].readPrice },
});
// The answer of a session that has measured no call yet, as the server writes it: the default policy of no model, under the session's id.
const unmodelled = session_id => ({
  ...pricingResponse({ model: '', saved: null, policy: modelPolicyFor('', DEFAULT_CACHE_TTL), cacheTtl: DEFAULT_CACHE_TTL }), session_id,
});
const snapshotOf = session_id => ({ bucketData: { session_id } });
const STALE = { error: 'stale_session', message: STALE_SESSION_MESSAGE };

// A chip just mounted: its price reads wait to be answered by hand, and the page has no snapshot yet.
function chipOnPage(t) {
  installDocument(t);
  const root = document.createElement('div');
  const server = requests();
  const chip = mountPricingChip(root, { request: server.request, transport: { refresh() {} } });
  const at = name => root.querySelector(`.sw-pricing-${name}`);
  const page = {
    ...server,
    update: session => chip.update(snapshotOf(session)),
    // Every price read the chip waits for, answered with `session`'s prices.
    async prices(session) {
      for (const call of server.waiting('GET', '/api/pricing')) await call.answer(priced(session));
    },
    open: () => at('chip').click(),
    close: () => at('chip').click(),
    form: () => [Number(at('read').value), Number(at('write').value)],
    async type(readPrice) {
      at('read').value = String(readPrice);
      at('read').dispatch('input');
    },
    save: () => at('save').click(),
    reset: () => at('reset').click(),
    saveEnabled: () => !at('save').disabled,
    resetShown: () => at('reset').style.display !== 'none',
    error: () => (at('error').style.display === 'none' ? null : at('error').textContent),
  };
  return page;
}

// A chip that has read session A's prices, on a page whose snapshot is A's.
async function chipOfA(t) {
  const page = chipOnPage(t);
  await page.prices('A');
  page.update('A');
  await page.prices('A');
  return page;
}
const formOf = session => [PRICES[session].readPrice, PRICES[session].writePrice];

test('a form already open keeps its session: Save carries it, and a stale_session answer shows as the failure, sent once', async (t) => {
  const page = await chipOfA(t);
  page.open();
  page.update('B');
  await page.prices('B');
  assert.deepEqual(page.form(), formOf('A'), 'the open form is not overwritten');

  await page.type(0.4);
  const saving = page.save();
  const [post] = page.waiting('POST');
  assert.equal(post.body.session_id, 'A');
  await post.answer(STALE, 409);
  await saving;
  assert.equal(page.error(), STALE_SESSION_MESSAGE);
  assert.equal(page.calls.filter(call => call.method === 'POST').length, 1, 'not sent again');
});

test('a form first opened after the new session\'s snapshot shows that session\'s prices and saves under its id', async (t) => {
  const page = await chipOfA(t);
  page.update('B');
  await page.prices('B');
  page.open();
  assert.deepEqual(page.form(), formOf('B'));
  await page.type(0.7);
  page.save();
  assert.equal(page.waiting('POST')[0].body.session_id, 'B');
});

test('a form opened while the new session\'s prices are being read waits for them, and saves under that session', async (t) => {
  const page = await chipOfA(t);
  page.update('B');
  page.open();
  assert.deepEqual(page.form(), [0, 0], 'nothing of A is offered');
  page.save();
  page.reset();
  assert.deepEqual(page.calls.filter(call => call.method !== 'GET'), []);
  await page.prices('B');
  assert.deepEqual(page.form(), formOf('B'));
  await page.type(0.7);
  page.save();
  assert.equal(page.waiting('POST')[0].body.session_id, 'B');
});

test('a session with no model yet has no prices: a form open over it waits, and takes the prices read once the model is there', async (t) => {
  const page = await chipOfA(t);
  page.update('B');
  await page.waiting('GET')[0].answer(unmodelled('B'));
  page.open();
  assert.deepEqual(page.form(), [0, 0]);
  page.update('B');
  await page.prices('B');
  assert.deepEqual(page.form(), formOf('B'));
  assert.equal(page.resetShown(), true);
});

test('a form that holds no session\'s prices sends neither Save nor Reset', async (t) => {
  installDocument(t);
  const root = document.createElement('div');
  const server = requests();
  mountPricingChip(root, { request: server.request, transport: { refresh() {} } });
  const at = name => root.querySelector(`.sw-pricing-${name}`);
  at('chip').click();
  for (const [field, value] of [['read', '0.4'], ['write', '4']]) {
    at(field).value = value;
    at(field).dispatch('input');
  }
  at('save').click();
  at('reset').click();
  assert.deepEqual(server.calls.map(call => call.method), ['GET']);
});

test('a form opened while the prices are being read sends no second read', async (t) => {
  const page = chipOnPage(t);
  page.open();
  assert.equal(page.calls.length, 1, 'the read of the mount is waited for');
  page.close();
  page.update('B');
  page.open();
  assert.equal(page.calls.length, 2, 'the read of the snapshot\'s session is waited for');
});

test('a form opened after a price read failed reads the prices again and takes the answer', async (t) => {
  const page = chipOnPage(t);
  await page.waiting('GET')[0].fail();
  page.open();
  await page.waiting('GET')[0].answer({}, 503);
  assert.deepEqual(page.form(), [0, 0]);
  page.close();
  page.open();
  await page.prices('A');
  assert.deepEqual(page.form(), formOf('A'));
  page.close();

  page.update('B');
  await page.waiting('GET')[0].answer({}, 503);
  page.open();
  await page.prices('B');
  assert.deepEqual(page.form(), formOf('B'));
  page.close();
  page.open();
  assert.deepEqual(page.waiting('GET'), [], 'the prices of the page\'s session are held');
});

test('prices of the session the page has left, answered late, are discarded', async (t) => {
  installDocument(t);
  const root = document.createElement('div');
  const server = requests();
  const chip = mountPricingChip(root, { request: server.request, transport: { refresh() {} } });
  chip.update(snapshotOf('B'));
  const [first, second] = server.waiting('GET');
  await second.answer(priced('B'));
  await first.answer(priced('A'));
  root.querySelector('.sw-pricing-chip').click();
  assert.equal(Number(root.querySelector('.sw-pricing-read').value), PRICES.B.readPrice);
  root.querySelector('.sw-pricing-read').value = '0.7';
  root.querySelector('.sw-pricing-read').dispatch('input');
  root.querySelector('.sw-pricing-save').click();
  assert.equal(server.waiting('POST')[0].body.session_id, 'B');
});

test('a Save or a Reset answered after the new session\'s prices leaves the form at the new session\'s', async (t) => {
  for (const write of ['save', 'reset']) {
    const page = await chipOfA(t);
    page.open();
    let writing;
    if (write === 'save') {
      await page.type(0.4);
      writing = page.save();
    } else {
      writing = page.reset();
    }
    const [sent] = page.waiting(write === 'save' ? 'POST' : 'DELETE');
    page.update('B');
    await page.prices('B');
    await sent.answer(priced('A'));
    await writing;
    assert.deepEqual(page.form(), formOf('B'), write);
    assert.equal(page.saveEnabled(), false, `${write}: nothing to save`);
    assert.equal(page.error(), null, write);
    await page.type(0.7);
    page.save();
    assert.equal(page.waiting('POST')[0].body.session_id, 'B', write);
  }
});

test('Reset names its session in the query string, and a Reset that fails says why, or that it failed', async (t) => {
  const page = await chipOfA(t);
  page.open();
  const answers = [
    [call => call.answer(STALE, 409), STALE_SESSION_MESSAGE],
    [call => call.answer({ error: 'internal' }, 500), RESET_FAILED_MESSAGE],
    [call => call.fail(), RESET_FAILED_MESSAGE],
  ];
  for (const [answer, shown] of answers) {
    const resetting = page.reset();
    const [sent] = page.waiting('DELETE');
    assert.equal(sent.url, '/api/pricing?session_id=A');
    await answer(sent);
    await resetting;
    assert.equal(page.error(), shown);
  }
});

// ── Scores ──────────────────────────────────────────────────────────────────

const bucketsOf = session_id => ({
  session_id, segment: 1, dead: 1000, totalB: 3000, totalL: 3000, skills: [], residual: { bash: [], mcp: [] },
  paths: ['src/a.js', 'src/b.js'].map(path => ({ path, tokens: 900, lastTurn: 1, tier: 'A', bContribution: 900 })),
});

// A panel just mounted, its requests waiting to be answered by hand: `sent` is the bodies of its Applies.
function panelOnPage(t) {
  installDocument(t);
  const root = document.createElement('div');
  const server = requests();
  const panel = mountBucketPanel(root, { request: server.request, bus: new EventTarget(), overlayRoot: document.createElement('div') });
  return {
    ...server,
    show: session => panel.update({ status: { segment: 1 }, bucketData: bucketsOf(session) }),
    score: file => root.querySelectorAll('.bucket-row').find(row => row.textContent.includes(file) && row.classList.contains('is-file'))
      .querySelector('.bucket-tier').click(),
    apply: () => root.querySelector('.bucket-apply-btn').click(),
    sent: () => server.calls.filter(call => call.url === '/api/user-overrides').map(call => call.body),
  };
}
const draftsSent = page => page.sent().map(body => [Object.keys(body.scores), body.session_id]);

test('Apply carries the snapshot\'s session, and a draft does not cross into another session at the same segment', async (t) => {
  const page = panelOnPage(t);
  page.show('A');
  page.score('a.js');
  page.show('B');
  page.apply();
  assert.deepEqual(page.sent(), [], 'the draft of A is gone');
  page.score('b.js');
  page.apply();
  assert.deepEqual(draftsSent(page), [[['src/b.js'], 'B']]);
});

test('an Apply that succeeds after the panel has left its session keeps the draft of the session shown', async (t) => {
  const page = panelOnPage(t);
  page.show('A');
  page.score('a.js');
  page.apply();
  const [applied] = page.waiting('POST', '/api/user-overrides');
  page.show('B');
  page.score('b.js');
  await applied.answer({ changed: true });
  page.apply();
  assert.deepEqual(draftsSent(page), [[['src/a.js'], 'A'], [['src/b.js'], 'B']]);
});
