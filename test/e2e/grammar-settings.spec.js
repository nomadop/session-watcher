// The Settings page's syntax bundle rows in a browser, over the page's own store and rows (`createGrammarStore`, `CompactionSettings`) and the host's real `/session-watcher` channel (`grammar/status`, `grammar/set` through `createRpcHandler`) over the real symbol grammars and a fake plugin manager (`test/helpers/dsh-grammar-host.js`): the controls are the real ones, every request the page makes reaches the handler, and the host answers as it does for its owner. The real Plugin Manager and Loader are run by `test/dsh.grammar-release.test.js`; no active GUI and no server are involved.
import { test, expect } from '@playwright/test';
import { build } from 'esbuild';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { en } from '../../dsh/src/client/locales.js';
import { closeStoreGlobal } from '../../lib/store.js';
import { _resetRateLampManagerForTest } from '../../lib/rate-lamp-manager.js';
import { GRAMMAR_GROUPS } from '../../dsh/src/grammar-groups.js';
import { JAVASCRIPT, fakeManager, mountHost } from '../helpers/dsh-grammar-host.js';
import { JS_ASSET, fixtureProvider, groupProvider, javascriptBytes } from '../helpers/grammar-assets.js';

if (process.env.SW_PLAYWRIGHT_CHANNEL) test.use({ channel: process.env.SW_PLAYWRIGHT_CHANNEL });

const OWNER = { principal: { kind: 'owner' } };

let client;
test.beforeAll(async () => {
  const { outputFiles } = await build({
    stdin: {
      resolveDir: fileURLToPath(new URL('../../', import.meta.url)),
      contents: `
        import React from 'react';
        import { createRoot } from 'react-dom/client';
        import { CompactionSettings, createGrammarStore } from './dsh/src/client/settings.js';
        import { en, zh } from './dsh/src/client/locales.js';
        const t = (key, params) => (globalThis.lang === 'zh' ? zh : en)[key].replace(/\\{(\\w+)\\}/g, (_, name) => params[name]);
        const store = createGrammarStore({ call: (endpoint, body) => globalThis.grammarCall(endpoint, body) });
        // The page's other stores answer nothing: the section renders its notice, the syntax rows and the carrier cache row, which stays hidden.
        const quiet = snapshot => ({ getSnapshot: () => snapshot, subscribe: () => () => {}, load: async () => {}, loadModels: async () => {}, cancel: () => {} });
        const props = {
          form: quiet({ status: 'unavailable' }), integration: quiet({ failure: null }), calibrated: quiet({ families: [] }),
          carrier: quiet({ state: 'hidden', busy: false, outcome: null }), responses: quiet({}), grammars: store, t,
        };
        globalThis.openSettings = () => createRoot(document.getElementById('root')).render(React.createElement(CompactionSettings, props));
      `,
    },
    bundle: true, write: false,
  });
  client = outputFiles[0].text;
});

let dir;
let host;
test.beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sw-grammar-settings-'));
  _resetRateLampManagerForTest();
});
test.afterEach(() => {
  host?.ctx.dispose();
  host = undefined;
  _resetRateLampManagerForTest();
  closeStoreGlobal();
  rmSync(dir, { recursive: true, force: true });
});

const installed = (enabled, extra = {}) => [{ name: JAVASCRIPT.bundle, version: JAVASCRIPT.version, availability: 'profile', enabled, installed: true, rows: [], overrides: [], ...extra }];
const GOOD = () => fixtureProvider({ [JS_ASSET]: javascriptBytes() });
const BAD = () => fixtureProvider({ [JS_ASSET]: new TextEncoder().encode('not a wasm module') });

// The page opened over a host whose plugin manager `options` describe; `prepare(host)` runs before the page opens. Answers what the page asked of the channel, in order.
async function open(page, options, prepare = async () => {}, lang = 'en') {
  host = mountHost({ dir, build: ctx => fakeManager(ctx, options) });
  await prepare(host);
  const asked = [];
  await page.exposeFunction('grammarCall', async (endpoint, body) => {
    asked.push([endpoint, body]);
    return host.handler(endpoint, body, new AbortController().signal, OWNER);
  });
  await page.setContent('<html lang="en"><div id="root"></div></html>');
  await page.addScriptTag({ content: `globalThis.lang = ${JSON.stringify(lang)};` });
  await page.addScriptTag({ content: client });
  await page.evaluate(() => globalThis.openSettings());
  return asked;
}

// What each group's row says in each language, written here and not read from the locale entries under test: the name its row and its switch carry, and the files its in-use reading speaks of, its own and no other group's.
const GROUP_TEXT = {
  javascript: {
    en: { title: 'JavaScript and JSX syntax', ready: 'In use. JavaScript and JSX files at the S tier are valued by symbol.' },
    zh: { title: 'JavaScript 和 JSX 语法', ready: '使用中。按 S 档估算的 JavaScript 和 JSX 文件按符号估算。' },
  },
  typescript: {
    en: { title: 'TypeScript and TSX syntax', ready: 'In use. TypeScript and TSX files at the S tier are valued by symbol.' },
    zh: { title: 'TypeScript 和 TSX 语法', ready: '使用中。按 S 档估算的 TypeScript 和 TSX 文件按符号估算。' },
  },
  python: {
    en: { title: 'Python syntax', ready: 'In use. Python files at the S tier are valued by symbol.' },
    zh: { title: 'Python 语法', ready: '使用中。按 S 档估算的 Python 文件按符号估算。' },
  },
};
const TITLE = GROUP_TEXT.javascript.en.title;
const control = page => page.getByRole('switch', { name: TITLE });
const sets = asked => asked.filter(([endpoint]) => endpoint === 'grammar/set').map(([, body]) => body);
const reading = (page, name) => page.locator(`[data-sw-grammar-reading="${name}"]`);

test('the page reads the status once when it opens and shows a grammar that is saved on and running as on and in use, whose switch asks for it to be off', async ({ page }) => {
  const asked = await open(page, { listed: installed(true) }, async ({ ctx, grammars }) => {
    ctx.provide(JAVASCRIPT.service, GOOD());
    await grammars.settled('javascript');
  });
  await expect(control(page)).toHaveAttribute('aria-checked', 'true');
  await expect(reading(page, 'ready')).toHaveText(GROUP_TEXT.javascript.en.ready);
  expect(asked).toEqual([['grammar/status', {}]]);

  await control(page).click();
  await expect(control(page)).toHaveAttribute('aria-checked', 'false');
  await expect(reading(page, 'ready')).toHaveCount(0);
  expect(sets(asked)).toEqual([{ group: 'javascript', enabled: false }]);
  await expect(page.locator('[data-sw-grammar-outcome="disabled"]')).toHaveText(en['settings.grammar.outcome.disabled']);
  expect(host.grammars.port.supports('.js')).toBe(false);
});

test('a selection whose syntax file is unusable is shown on and not in use, and its switch asks for it to be off rather than on again', async ({ page }) => {
  const asked = await open(page, { listed: installed(true), provider: BAD }, async ({ ctx, grammars }) => {
    const lines = [];
    const error = console.error;
    console.error = (...args) => { lines.push(args); };
    try {
      ctx.provide(JAVASCRIPT.service, BAD());
      await grammars.settled('javascript');
    } finally {
      console.error = error;
    }
  });
  await expect(control(page)).toHaveAttribute('aria-checked', 'true');
  await expect(reading(page, 'failed')).toContainText(en['settings.grammar.failed']);
  await expect(reading(page, 'ready')).toHaveCount(0);

  await control(page).click();
  await expect(control(page)).toHaveAttribute('aria-checked', 'false');
  await expect(reading(page, 'failed')).toHaveCount(0);
  expect(sets(asked)).toEqual([{ group: 'javascript', enabled: false }]);
});

test('a selection whose grammar is still being checked is shown on and not in use, and its switch asks for it to be off', async ({ page }) => {
  const held = GOOD();
  held.hold();
  const asked = await open(page, { listed: installed(true) }, ({ ctx }) => { ctx.provide(JAVASCRIPT.service, held); });
  await expect(control(page)).toHaveAttribute('aria-checked', 'true');
  await expect(reading(page, 'loading')).toHaveText(en['settings.grammar.loading']);
  await expect(reading(page, 'ready')).toHaveCount(0);

  await control(page).click();
  await expect(control(page)).toHaveAttribute('aria-checked', 'false');
  expect(sets(asked)).toEqual([{ group: 'javascript', enabled: false }]);
  held.release();
  await host.grammars.settled('javascript');
  expect(host.grammars.port.supports('.js'), 'a check that ends after the switch was turned off publishes nothing').toBe(false);
});

test('a selection whose plugin the Loader holds enabled and failed is told as a plugin that did not start, not as a restart to wait for, and its switch asks for it to be off', async ({ page }) => {
  const entries = [{ entryId: 'entry-javascript', moduleName: JAVASCRIPT.bundle, enabled: true, fiberPhase: 'failed', diagnostic: 'Error: boom at /private/path/index.js' }];
  const rows = [{ rowId: 'session-watcher-grammar-javascript', moduleName: JAVASCRIPT.bundle, entryId: 'entry-javascript' }];
  const asked = await open(page, { listed: installed(true, { rows }), mounts: false, plugins: () => entries });
  await expect(control(page)).toHaveAttribute('aria-checked', 'true');
  await expect(reading(page, 'plugin-failed')).toHaveText(en['settings.grammar.pluginFailed']);
  await expect(page.getByText(/restart/i)).toHaveCount(0);
  await expect(page.getByText(/private/)).toHaveCount(0);

  await control(page).click();
  entries.length = 0;
  await expect(control(page)).toHaveAttribute('aria-checked', 'false');
  expect(sets(asked)).toEqual([{ group: 'javascript', enabled: false }]);
});

// Every group has its own row in the page: the name it and its switch carry and the files its in-use reading names are its own in both languages, a group that is not installed offers its own package whatever runs beside it, and each row's switch asks for its own group alone.
const rowOf = (page, group, lang) => page.getByRole('group', { name: GROUP_TEXT[group][lang].title });
for (const lang of ['en', 'zh']) {
  test(`each syntax group is named by its own title and, running, speaks of its own files alone, beside groups that run and groups that are not installed (${lang})`, async ({ page }) => {
    const running = ['typescript', 'python'];
    const listed = GRAMMAR_GROUPS.filter(group => running.includes(group.id)).map(group => ({ name: group.bundle, version: group.version, availability: 'profile', enabled: true, installed: true, rows: [], overrides: [] }));
    const asked = await open(page, { listed }, async ({ ctx, grammars }) => {
      for (const id of running) {
        const group = GRAMMAR_GROUPS.find(each => each.id === id);
        ctx.provide(group.service, groupProvider(group));
        await grammars.settled(id);
      }
    }, lang);
    for (const group of GRAMMAR_GROUPS) await expect(rowOf(page, group.id, lang)).toBeVisible();
    for (const id of running) {
      const row = rowOf(page, id, lang);
      await expect(row.getByRole('switch', { name: GROUP_TEXT[id][lang].title })).toHaveAttribute('aria-checked', 'true');
      await expect(row.locator('[data-sw-grammar-reading="ready"]')).toHaveText(GROUP_TEXT[id][lang].ready);
    }
    const idle = rowOf(page, 'javascript', lang);
    await expect(idle.getByRole('switch', { name: GROUP_TEXT.javascript[lang].title })).toHaveAttribute('aria-checked', 'false');
    await expect(idle.locator('[data-sw-grammar-reading]')).toHaveCount(0);
    await expect(page.getByText(GROUP_TEXT.javascript[lang].ready)).toHaveCount(0);
    expect(asked).toEqual([['grammar/status', {}]]);

    await rowOf(page, 'python', lang).getByRole('switch').click();
    await expect(rowOf(page, 'python', lang).getByRole('switch')).toHaveAttribute('aria-checked', 'false');
    await expect(rowOf(page, 'typescript', lang).locator('[data-sw-grammar-reading="ready"]')).toHaveText(GROUP_TEXT.typescript[lang].ready);
    expect(sets(asked)).toEqual([{ group: 'python', enabled: false }]);
    expect(host.grammars.port.supports('.py')).toBe(false);
    expect(host.grammars.port.supports('.ts')).toBe(true);
  });
}

// What the reading says is checked against wording written here, not against the locale entry under test: a selection with an active entry and no provider is a state of known facts only, saved on and its syntax not available now, so the page may not claim that the plugin is stopped or that a restart is needed.
const PENDING_READING = {
  en: { facts: [/saved as on/i, /\bR\b/, /Plugins page/], claims: /running|stopped|restart|didn't start|failed/i },
  zh: { facts: [/已保存为开启/, /\bR\b/, /插件页/], claims: /运行|停止|重启|没有启动|失败/ },
};
for (const lang of ['en', 'zh']) {
  test(`a selection whose plugin entry is active and offers no provider is shown on and valued as R, and says nothing of a plugin that stopped or a restart to wait for (${lang})`, async ({ page }) => {
    const entries = [{ entryId: 'entry-javascript', moduleName: JAVASCRIPT.bundle, enabled: true, fiberPhase: 'active' }];
    const rows = [{ rowId: 'session-watcher-grammar-javascript', moduleName: JAVASCRIPT.bundle, entryId: 'entry-javascript' }];
    const asked = await open(page, { listed: installed(true, { rows }), mounts: false, plugins: () => entries }, async () => {}, lang);
    await expect(page.getByRole('switch', { name: GROUP_TEXT.javascript[lang].title })).toHaveAttribute('aria-checked', 'true');
    const shown = reading(page, 'pending');
    await expect(shown).toBeVisible();
    const text = await shown.innerText();
    for (const fact of PENDING_READING[lang].facts) expect(text).toMatch(fact);
    expect(text).not.toMatch(PENDING_READING[lang].claims);
    await expect(reading(page, 'plugin-failed')).toHaveCount(0);
    await expect(reading(page, 'ready')).toHaveCount(0);
    expect(host.grammars.port.supports('.js'), 'the syntax is not available').toBe(false);
    expect(asked).toEqual([['grammar/status', {}]]);
  });
}

test('a profile that applies changes only at its next start shows a switching on as on and not running, with the request that asks for it', async ({ page }) => {
  const asked = await open(page, { listed: installed(false), hmr: false });
  await expect(control(page)).toHaveAttribute('aria-checked', 'false');
  await control(page).click();
  await expect(control(page)).toHaveAttribute('aria-checked', 'true');
  await expect(reading(page, 'pending')).toHaveText(en['settings.grammar.pending']);
  await expect(reading(page, 'ready')).toHaveCount(0);
  await expect(page.locator('[data-sw-grammar-outcome="restart-required"]')).toHaveText(en['settings.grammar.outcome.restart-required']);
  expect(sets(asked)).toEqual([{ group: 'javascript', enabled: true }]);

});

test('saved off while the grammar still runs is shown off and in use now, never as stopped, and the explicit no-HMR outcome alone says the change waits for a restart, and its switch asks for it to be on again', async ({ page }) => {
  const asked = await open(page, { listed: installed(true), hmr: false }, async ({ ctx, grammars }) => {
    ctx.provide(JAVASCRIPT.service, GOOD());
    await grammars.settled('javascript');
  });
  await expect(control(page)).toHaveAttribute('aria-checked', 'true');
  await expect(reading(page, 'ready')).toBeVisible();

  await control(page).click();
  await expect(control(page)).toHaveAttribute('aria-checked', 'false');
  await expect(reading(page, 'off-running')).toContainText(/saved as off/i);
  await expect(reading(page, 'off-running')).toContainText(/in use/);
  await expect(reading(page, 'off-running')).not.toContainText(/restart|until|stopped/i);
  await expect(reading(page, 'ready')).toHaveCount(0);
  await expect(page.locator('[data-sw-grammar-outcome="restart-required"]')).toContainText(/restart/i);
  expect(sets(asked)).toEqual([{ group: 'javascript', enabled: false }]);
  expect(host.grammars.port.supports('.js'), 'what runs is unchanged until the start').toBe(true);

  await control(page).click();
  await expect(control(page)).toHaveAttribute('aria-checked', 'true');
  await expect(reading(page, 'ready')).toBeVisible();
  await expect(reading(page, 'off-running')).toHaveCount(0);
  expect(sets(asked)).toEqual([{ group: 'javascript', enabled: false }, { group: 'javascript', enabled: true }]);
});

// What a switching off that the host applied but the running composition still shows is told as, and what a saved off that still runs says, written here and not read from the locale entries under test: the reading tells the saved choice and the present running state only, the outcome neither says the change was saved nor that the plugin is not running, and only the explicit `restart-required` outcome speaks of a restart.
const SAVED_OFF_RUNNING = {
  en: {
    reading: [/saved as off/i, /in use/], claims: /restart|until|stopped|not running/i,
    outcome: { facts: [/confirm/i, /Plugins page/], claims: /saved|restart|isn't running|not running|not yet/i },
  },
  zh: {
    reading: [/已保存为关闭/, /使用/], claims: /重启|直到|停止|没有运行|尚未运行/,
    outcome: { facts: [/确认/, /插件页/], claims: /已保存|重启|没有运行|尚未运行/ },
  },
};
for (const lang of ['en', 'zh']) {
  test(`a switching off that the plugin manager applied while the grammar still runs is shown off and in use now, and its outcome is not confirmed without saying it was saved, that the plugin is not running or that a restart is due (${lang})`, async ({ page }) => {
    const asked = await open(page, { listed: installed(true), mounts: false }, async ({ ctx, grammars }) => {
      ctx.provide(JAVASCRIPT.service, GOOD());
      await grammars.settled('javascript');
    }, lang);
    const title = GROUP_TEXT.javascript[lang].title;
    await expect(page.getByRole('switch', { name: title })).toHaveAttribute('aria-checked', 'true');
    await expect(reading(page, 'ready')).toBeVisible();

    await page.getByRole('switch', { name: title }).click();
    await expect(page.getByRole('switch', { name: title })).toHaveAttribute('aria-checked', 'false');
    const shown = reading(page, 'off-running');
    await expect(shown).toBeVisible();
    const text = await shown.innerText();
    for (const fact of SAVED_OFF_RUNNING[lang].reading) expect(text).toMatch(fact);
    expect(text).not.toMatch(SAVED_OFF_RUNNING[lang].claims);
    const outcome = page.locator('[data-sw-grammar-outcome="not-confirmed"]');
    await expect(outcome).toBeVisible();
    const said = await outcome.innerText();
    for (const fact of SAVED_OFF_RUNNING[lang].outcome.facts) expect(said).toMatch(fact);
    expect(said).not.toMatch(SAVED_OFF_RUNNING[lang].outcome.claims);
    await expect(page.locator('[data-sw-grammar-outcome="restart-required"]')).toHaveCount(0);
    expect(sets(asked)).toEqual([{ group: 'javascript', enabled: false }]);
    expect(host.grammars.port.supports('.js'), 'what runs is unchanged').toBe(true);
  });

  test(`a saved off whose still running grammar is not in use is shown off and valued as R, with no claim that it lasts until a restart (${lang})`, async ({ page }) => {
    await open(page, { listed: installed(true), mounts: false, provider: BAD }, async ({ ctx, grammars }) => {
      const error = console.error;
      console.error = () => {};
      try {
        ctx.provide(JAVASCRIPT.service, BAD());
        await grammars.settled('javascript');
      } finally {
        console.error = error;
      }
    }, lang);
    const title = GROUP_TEXT.javascript[lang].title;
    await page.getByRole('switch', { name: title }).click();
    await expect(page.getByRole('switch', { name: title })).toHaveAttribute('aria-checked', 'false');
    const shown = reading(page, 'off-running');
    await expect(shown).toBeVisible();
    const text = await shown.innerText();
    expect(text).toMatch(lang === 'en' ? /saved as off/i : /已保存为关闭/);
    expect(text).toMatch(/\bR\b/);
    expect(text).not.toMatch(lang === 'en' ? /restart|until/i : /重启|直到/);
  });
}

test('a first switching on names the exact package and version and sends nothing until the owner confirms it, then asks for that version alone', async ({ page }) => {
  const asked = await open(page, {});
  await expect(control(page)).toHaveAttribute('aria-checked', 'false');
  await expect(page.getByText(en['settings.grammar.notInstalled'].replace('{name}', JAVASCRIPT.bundle).replace('{version}', JAVASCRIPT.version))).toBeVisible();
  await control(page).click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toContainText(en['settings.grammar.install.confirm'].replace('{name}', JAVASCRIPT.bundle).replace('{version}', JAVASCRIPT.version));
  expect(sets(asked), 'nothing is sent before the confirmation').toEqual([]);
  await dialog.getByRole('button', { name: en['settings.grammar.install.cancel'] }).click();
  await expect(dialog).toHaveCount(0);
  expect(sets(asked)).toEqual([]);

  await control(page).click();
  await page.getByRole('alertdialog').getByRole('button', { name: en['settings.grammar.install.accept'] }).click();
  await expect(control(page)).toHaveAttribute('aria-checked', 'true');
  expect(sets(asked)).toEqual([{ group: 'javascript', enabled: true, confirmInstall: true, version: JAVASCRIPT.version }]);
  await expect(reading(page, 'ready')).toBeVisible();
});
