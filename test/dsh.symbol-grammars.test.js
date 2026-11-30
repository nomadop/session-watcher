// The optional symbol grammars of the DSH host over a fake Cordis context: a grammar bundle's provider service appears and leaves as a plugin's does, and the host's watchers value S through symbols only while a validated group stands (`dsh/src/symbol-grammars.js`).
import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { applyHost } from '../dsh/src/host.js';
import { closeStoreGlobal } from '../lib/store.js';
import { DEFAULT_CACHE_TTL, FILE_SCORE_BUDGETS } from '../lib/constants.js';
import { createFileValuation } from '../lib/file-valuation.js';
import { modelPolicyFor } from '../lib/model-policy.js';
import { Language, Parser } from 'web-tree-sitter';
import { extractSymbolInstances, initParser, loadGrammarBytes, prepareSymbolGrammars, symbolPort } from '../lib/symbol-outline.js';
import { _resetRateLampManagerForTest } from '../lib/rate-lamp-manager.js';
import { GRAMMAR_GROUPS } from '../dsh/src/grammar-groups.js';
import { createSymbolGrammars } from '../dsh/src/symbol-grammars.js';
import { dshCallLog, readResultText, writeFilesUnder } from './helpers/attribution-fixtures.js';
import { createFakeContext, fakeSession } from './helpers/dsh-fake-context.js';
import { CORPUS, GROUP_CORPUS } from './helpers/grammar-corpus.js';
import { JS_ASSET, PYTHON_ASSET, TSX_ASSET, TS_ASSET, abiRejectedBytes, fixtureBytes, fixtureProvider, groupProvider, javascriptBytes } from './helpers/grammar-assets.js';

const SKILLS_DIR = fileURLToPath(new URL('../skills/', import.meta.url));
const JAVASCRIPT = GRAMMAR_GROUPS.find(group => group.id === 'javascript');
const TYPESCRIPT = GRAMMAR_GROUPS.find(group => group.id === 'typescript');
// The characters-to-tokens pair of a model the host prices, which what S selects is bounded by.
const CTP = modelPolicyFor('deepseek-v4-pro', DEFAULT_CACHE_TTL).ctp;

let dir;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sw-dsh-symbol-grammars-'));
  _resetRateLampManagerForTest();
});
afterEach(() => {
  _resetRateLampManagerForTest();
  closeStoreGlobal();
  rmSync(dir, { recursive: true, force: true });
});

const settled = () => new Promise(resolve => setImmediate(resolve));
const emitLog = (ctx, session, events) => { for (const event of events) ctx.emit('session/event', session, event); };

// A file whose one declaration is its fifth line, under four comment lines no symbol holds: S shows the declaration alone, R the five rows.
const headed = declaration => [...Array.from({ length: 4 }, () => `// ${'c'.repeat(97)}`), declaration];
const FILES = {
  'src/a.js': headed('export function alpha() { return 1; }'),
  'src/b.js': headed('export function beta() { return 2; }'),
  'src/c.js': headed('export function gamma() { return 3; }'),
  // Markdown groups by its headings whatever grammar stands: the four lines above the heading are in no section.
  'notes.md': [...Array.from({ length: 4 }, () => 'n'.repeat(100)), '# Notes', 'Some text.'],
};

// One session whose log reads the four files in order, one call each, under a host of `grammars`; the events up to the end of call k are `log.slice(0, cuts[k - 1])`.
function mountOver(grammars) {
  const cwd = join(dir, 's-live');
  writeFilesUnder(cwd, FILES);
  const session = fakeSession({ id: 's-live', cwd });
  const read = name => ({ name: 'read', args: { file_path: name }, text: readResultText(join(cwd, name), FILES[name]) });
  const { events, cuts } = dshCallLog(Object.keys(FILES).map(read));
  const ctx = createFakeContext({ sessions: [session], readSession: async () => ({ session: {}, inheritedEventCount: 0, events: events.slice(0, cuts[0]) }) });
  const { table } = applyHost(ctx, {
    defineTool: definition => definition, storePath: join(dir, 'store.sqlite'), turnNotesRoot: join(dir, 'turn-notes'), skillsDir: SKILLS_DIR, grammars,
  });
  return { ctx, table, session, events, cuts, cwd };
}

// The user's choice of `tier` for `file`, and the key it is scored under.
function score(table, file, tier) {
  const { watcher } = table.get('s-live');
  const key = watcher.scoreCandidates().find(({ key: candidate }) => candidate.endsWith(file)).key;
  watcher.applyScores({ [key]: tier });
  return key;
}
// The baseline the entry states at point `point` when `file` is scored `tier`.
function baselineAt(table, file, tier, point) {
  score(table, file, tier);
  return table.get('s-live').watcher.getHistory()[point].bDefault;
}
// Whether S and R state the file apart at `point`; the file ends scored S, as a user who chose it leaves it.
function apart(table, file, point) {
  const differs = baselineAt(table, file, 'S', point) !== baselineAt(table, file, 'R', point);
  score(table, file, 'S');
  return differs;
}
const candidateOf = (table, file) => table.get('s-live').watcher.scoreCandidates().find(({ key }) => key.endsWith(file));
// The lines the tier `file` is scored at selects, as the page's drawer asks for them now.
const linesAt = (table, file) => table.get('s-live').watcher.selectHeldLines(candidateOf(table, file).key, FILES[file].join('\n'));

test('a host with no grammar bundle values S as R; once the bundle\'s provider appears and its grammar validates, the same watcher\'s new estimates and selected lines are by symbol, and once the provider leaves they are R again, the user\'s S choice and Markdown\'s sections untouched', async () => {
  const grammars = createSymbolGrammars({ groups: GRAMMAR_GROUPS });
  const { ctx, table, session, events, cuts } = mountOver(grammars);
  await settled();
  assert.equal(table.get('s-live').state, 'live');

  // No bundle: the first point that holds `src/a.js` values S as R, and so does the selection.
  emitLog(ctx, session, events.slice(cuts[0], cuts[1]));
  assert.equal(apart(table, 'src/a.js', 1), false, 'with no grammar S is R');
  assert.deepEqual(linesAt(table, 'src/a.js'), [1, 2, 3, 4, 5]);

  // The provider appears and validates: the next point's new file is valued by symbol, the stored point is not recomputed.
  ctx.provide(JAVASCRIPT.service, fixtureProvider({ [JS_ASSET]: fixtureBytes(JS_ASSET) }));
  await grammars.settled('javascript');
  assert.equal(grammars.state('javascript').phase, 'ready');
  emitLog(ctx, session, events.slice(cuts[1], cuts[2]));
  assert.equal(apart(table, 'src/b.js', 2), true, 'the file first valued after the grammar is by symbol');
  assert.equal(apart(table, 'src/a.js', 1), false, 'a stored point is not recomputed');
  assert.deepEqual(linesAt(table, 'src/b.js'), [5], 'S selects the declaration alone');

  // The provider leaves: new estimates and selection are R again; what the user chose and what was valued stay.
  ctx.unprovide(JAVASCRIPT.service);
  await settled();
  assert.equal(grammars.state('javascript').phase, 'absent');
  assert.equal(candidateOf(table, 'src/b.js').tier, 'S', 'the user\'s S choice is kept');
  assert.deepEqual(linesAt(table, 'src/b.js'), [1, 2, 3, 4, 5]);
  emitLog(ctx, session, events.slice(cuts[2], cuts[3]));
  assert.equal(apart(table, 'src/c.js', 3), false, 'with the provider gone S is R again');
  emitLog(ctx, session, events.slice(cuts[3]));
  assert.equal(apart(table, 'notes.md', 4), true, 'Markdown groups by section with no grammar');
  assert.equal(apart(table, 'src/b.js', 2), true, 'the point valued while the grammar stood keeps its symbols');
  assert.equal(table.get('s-live').state, 'live');
  ctx.dispose();
});

// The session of `mountOver` brought to its second point under the provider a case gives, whatever the provider does: S and R of `src/a.js` there, and the entry's state.
async function secondPointUnder(provide, groups = GRAMMAR_GROUPS) {
  const grammars = createSymbolGrammars({ groups });
  const rig = mountOver(grammars);
  await settled();
  provide(rig.ctx);
  await Promise.all(groups.map(group => grammars.settled(group.id)));
  emitLog(rig.ctx, rig.session, rig.events.slice(rig.cuts[0], rig.cuts[1]));
  return { ...rig, grammars, apartAtSecondPoint: apart(rig.table, 'src/a.js', 1) };
}

test('a bundle that is mounted but cannot give a usable grammar leaves its group out with the reason and the asset, writes one line, and fails no watcher: S stays R and the entry stays live', async (t) => {
  const lines = [];
  t.mock.method(console, 'error', (...args) => { lines.push(args.map(String).join(' ')); });
  const cases = [
    ['bytes that are no grammar', { asset: async () => new TextEncoder().encode('not a wasm module') }, { phase: 'failed', reason: 'asset-invalid', asset: JS_ASSET }],
    ['a file the bundle cannot read', { asset: async () => { throw new Error('ENOENT: /secret/place/grammar.wasm'); } }, { phase: 'failed', reason: 'asset-unreadable', asset: JS_ASSET }],
    ['an answer that is no bytes', { asset: async () => 'text' }, { phase: 'failed', reason: 'asset-unreadable', asset: JS_ASSET }],
    ['a service with no asset method', { tag: 'wrong interface' }, { phase: 'failed', reason: 'provider-invalid', asset: undefined }],
  ];
  for (const [what, provider, expected] of cases) {
    lines.length = 0;
    const { ctx, table, grammars, apartAtSecondPoint } = await secondPointUnder(host => host.provide(JAVASCRIPT.service, provider));
    const { phase, reason, asset } = grammars.state('javascript');
    assert.deepEqual({ phase, reason, asset }, expected, what);
    assert.equal(apartAtSecondPoint, false, `${what}: S is R`);
    assert.equal(table.get('s-live').state, 'live', `${what}: the entry is live`);
    assert.equal(table.get('s-live').watcher.getHistory().length, 2, `${what}: the point was measured`);
    assert.equal(lines.length, 1, `${what}: one line`);
    assert.match(lines[0], /^\[dsh-host\] grammar_asset_failed: javascript: /);
    assert.equal(lines[0].includes('/'), false, `${what}: the line names no path`);
    ctx.dispose();
    _resetRateLampManagerForTest();
    closeStoreGlobal();
  }
});

test('a grammar file the parser core loads as a language and then refuses to set, the ABI of its header outside the range the core takes, leaves its group out as a file that is no usable grammar, writes one line and fails no watcher: S stays R and the entry stays live', async (t) => {
  const lines = [];
  t.mock.method(console, 'error', (...args) => { lines.push(args.map(String).join(' ')); });
  const bytes = abiRejectedBytes();

  // What the bytes are, shown with the parser core alone and no host code: the file loads, the language states an ABI the core does not take, and setting it throws.
  await initParser({ packageCore: true });
  const original = await Language.load(fixtureBytes(JS_ASSET));
  const language = await Language.load(bytes);
  assert.equal(language.abiVersion, original.abiVersion + 1);
  assert.throws(() => new Parser().setLanguage(language), /Incompatible language version \d+/);
  assert.doesNotThrow(() => new Parser().setLanguage(original), 'the file it was made from is taken');

  const { ctx, table, grammars, apartAtSecondPoint } = await secondPointUnder(host => host.provide(JAVASCRIPT.service, fixtureProvider({ [JS_ASSET]: bytes })));
  assert.deepEqual(grammars.state('javascript'), { phase: 'failed', reason: 'asset-invalid', asset: JS_ASSET });
  assert.equal(grammars.port.supports('.js'), false, 'the group is not used');
  assert.equal(apartAtSecondPoint, false, 'S is R');
  assert.equal(table.get('s-live').state, 'live', 'the entry is live');
  assert.equal(table.get('s-live').watcher.getHistory().length, 2, 'the point was measured');
  assert.equal(lines.length, 1);
  assert.match(lines[0], /^\[dsh-host\] grammar_asset_failed: javascript: asset-invalid tree-sitter-javascript\.wasm/);
  ctx.dispose();
});

test('a load that finishes after its provider left or was replaced publishes nothing: it neither revives the group it belonged to, nor fails or displaces the one that replaced it', async () => {
  const grammars = createSymbolGrammars({ groups: GRAMMAR_GROUPS });
  const { ctx, table, session, events, cuts } = mountOver(grammars);
  await settled();

  // Withdrawn while loading: a valid grammar arriving afterwards stays out.
  const leaving = fixtureProvider({ [JS_ASSET]: fixtureBytes(JS_ASSET) });
  leaving.hold();
  ctx.provide(JAVASCRIPT.service, leaving);
  await settled();
  assert.equal(grammars.state('javascript').phase, 'loading');
  ctx.unprovide(JAVASCRIPT.service);
  leaving.release();
  await settled();
  assert.equal(grammars.state('javascript').phase, 'absent', 'the finished load does not revive the group');

  // Replaced while loading: the earlier provider's failure arriving afterwards leaves the later one's group standing.
  const replaced = fixtureProvider({ [JS_ASSET]: new TextEncoder().encode('not a wasm module') });
  replaced.hold();
  ctx.provide(JAVASCRIPT.service, replaced);
  await settled();
  ctx.unprovide(JAVASCRIPT.service);
  ctx.provide(JAVASCRIPT.service, fixtureProvider({ [JS_ASSET]: fixtureBytes(JS_ASSET) }));
  await grammars.settled('javascript');
  assert.equal(grammars.state('javascript').phase, 'ready');
  replaced.release();
  await settled();
  assert.deepEqual(grammars.state('javascript'), { phase: 'ready' }, 'the replaced provider\'s failure is not the group\'s');
  emitLog(ctx, session, events.slice(cuts[0], cuts[1]));
  assert.equal(apart(table, 'src/a.js', 1), true, 'the group that replaced it values by symbol');
  ctx.dispose();
});

test('a group of several assets stands only once every one of them validates, and a failing one is named: none of its extensions is supported until then, and the other groups are not held back', async (t) => {
  t.mock.method(console, 'error', () => {});
  const groups = [
    { id: 'pair', service: 'sessionWatcherGrammarPair', assets: [JS_ASSET, PYTHON_ASSET] },
    { id: 'alone', service: 'sessionWatcherGrammarAlone', assets: [PYTHON_ASSET] },
  ];
  const grammars = createSymbolGrammars({ groups });
  const ctx = createFakeContext({});
  grammars.mount(ctx);
  const python = fixtureBytes(PYTHON_ASSET);
  ctx.provide('sessionWatcherGrammarPair', fixtureProvider({ [JS_ASSET]: fixtureBytes(JS_ASSET), [PYTHON_ASSET]: new TextEncoder().encode('broken') }));
  ctx.provide('sessionWatcherGrammarAlone', fixtureProvider({ [PYTHON_ASSET]: python }));
  await Promise.all(groups.map(({ id }) => grammars.settled(id)));
  assert.deepEqual(grammars.state('pair'), { phase: 'failed', reason: 'asset-invalid', asset: PYTHON_ASSET });
  assert.equal(grammars.state('alone').phase, 'ready');
  assert.equal(grammars.port.supports('.js'), false, 'the asset that validated is not used without its group');
  assert.equal(grammars.port.supports('.py'), true, 'the other group stands');

  ctx.unprovide('sessionWatcherGrammarPair');
  ctx.provide('sessionWatcherGrammarPair', fixtureProvider({ [JS_ASSET]: fixtureBytes(JS_ASSET), [PYTHON_ASSET]: python }));
  await grammars.settled('pair');
  assert.equal(grammars.state('pair').phase, 'ready');
  assert.deepEqual(['.js', '.jsx', '.py'].map(ext => grammars.port.supports(ext)), [true, true, true]);
  assert.equal(grammars.port.supports('.ts'), false);
  assert.equal(grammars.port.supports('.md'), true, 'Markdown needs no grammar');
});

test('grammar bytes that validated once are not loaded again when a provider offers them again: the group stands again from the language already held, and bytes that differ are loaded', async (t) => {
  const loads = t.mock.method(Language, 'load');
  // A grammar whose bytes differ from every other the process has seen, by a trailing custom section the module ignores.
  const distinct = tag => Buffer.concat([javascriptBytes(), Buffer.from([0, 2, 1, tag.charCodeAt(0)])]);
  const grammars = createSymbolGrammars({ groups: GRAMMAR_GROUPS });
  const ctx = createFakeContext({});
  grammars.mount(ctx);
  const offer = async (bytes) => {
    ctx.provide(JAVASCRIPT.service, fixtureProvider({ [JS_ASSET]: bytes }));
    await grammars.settled('javascript');
    assert.equal(grammars.state('javascript').phase, 'ready');
    ctx.unprovide(JAVASCRIPT.service);
  };
  await offer(distinct('a'));
  assert.equal(loads.mock.callCount(), 1);
  await offer(distinct('a'));
  assert.equal(loads.mock.callCount(), 1, 'the same bytes again load nothing');
  await offer(distinct('b'));
  assert.equal(loads.mock.callCount(), 2, 'other bytes are loaded');
});

test('over the same inputs the port outlines JavaScript and JSX as the baseline does: the same names, heads, ranges and depths, and the same lines selected at S', async () => {
  await prepareSymbolGrammars();
  const grammars = createSymbolGrammars({ groups: GRAMMAR_GROUPS });
  const ctx = createFakeContext({});
  grammars.mount(ctx);
  ctx.provide(JAVASCRIPT.service, fixtureProvider({ [JS_ASSET]: javascriptBytes() }));
  await grammars.settled('javascript');
  assert.equal(grammars.state('javascript').phase, 'ready');
  const valuation = port => createFileValuation({ tree: null, symbols: port, limits: { fileBytes: 10_000 }, budgets: FILE_SCORE_BUDGETS });
  const [baseline, optional] = [symbolPort, grammars.port].map(valuation);
  let outlined = 0;
  let narrowed = 0;
  for (const [ext, lines] of CORPUS) {
    const text = lines.join('\n');
    const expected = symbolPort.extract(text, ext);
    assert.deepEqual(grammars.port.extract(text, ext), expected, `${ext} ${lines[0]}`);
    outlined += expected.length;
    const held = lines.map((_, index) => index + 1);
    const subsets = [held, ...expected.map(({ startLine, endLine }) => held.slice(startLine - 1, endLine)), held.filter(line => line % 3 === 0)];
    for (const keys of subsets) {
      const request = { resourceKey: `/work/file${ext}`, text, lines: keys, tier: 'S', ctp: CTP };
      const chosen = optional.selectedLinesOf(request);
      assert.deepEqual(chosen, baseline.selectedLinesOf(request), `${ext} lines ${keys[0]}–${keys.at(-1)}`);
      if (chosen !== null && chosen.length < keys.length) narrowed += 1;
    }
  }
  assert.ok(outlined > 0, 'the corpus holds symbols to compare');
  assert.ok(narrowed > 0, 'S selects fewer lines than are held for some input');
});

test('TypeScript and TSX are one group of two grammar files that stands only when both validate: a failing one is named, none of .ts, .mts and .tsx is supported until both pass, the other group and Markdown stand regardless, and no extension past the extractor\'s is taken in', async (t) => {
  const lines = [];
  t.mock.method(console, 'error', (...args) => { lines.push(args.map(String).join(' ')); });
  assert.ok(TYPESCRIPT, 'the table names a typescript group');
  const grammars = createSymbolGrammars({ groups: GRAMMAR_GROUPS });
  const ctx = createFakeContext({});
  grammars.mount(ctx);
  const broken = new TextEncoder().encode('not a wasm module');
  const typescript = () => ['.ts', '.mts', '.tsx'].map(each => grammars.port.supports(each));
  ctx.provide(JAVASCRIPT.service, groupProvider(JAVASCRIPT));

  for (const [failing, provider] of [
    [TSX_ASSET, fixtureProvider({ [TS_ASSET]: fixtureBytes(TS_ASSET), [TSX_ASSET]: broken })],
    [TS_ASSET, fixtureProvider({ [TS_ASSET]: broken, [TSX_ASSET]: fixtureBytes(TSX_ASSET) })],
  ]) {
    lines.length = 0;
    ctx.provide(TYPESCRIPT.service, provider);
    await Promise.all(['javascript', 'typescript'].map(id => grammars.settled(id)));
    assert.deepEqual(grammars.state('typescript'), { phase: 'failed', reason: 'asset-invalid', asset: failing }, `${failing} fails the group`);
    assert.deepEqual(typescript(), [false, false, false], `${failing}: the file that validated is not used without the other`);
    assert.equal(lines.length, 1, `${failing}: one line`);
    assert.match(lines[0], new RegExp(`^\\[dsh-host\\] grammar_asset_failed: typescript: asset-invalid ${failing.replace('.', '\\.')}`));
    assert.equal(grammars.state('javascript').phase, 'ready', `${failing}: the other group is not held back`);
    assert.deepEqual(['.js', '.jsx', '.md'].map(ext => grammars.port.supports(ext)), [true, true, true]);
    ctx.unprovide(TYPESCRIPT.service);
  }

  ctx.provide(TYPESCRIPT.service, groupProvider(TYPESCRIPT));
  await grammars.settled('typescript');
  assert.deepEqual(grammars.state('typescript'), { phase: 'ready' });
  assert.deepEqual(typescript(), [true, true, true]);
  assert.equal(grammars.port.supports('.cts'), false, 'the extractor takes no .cts, nor does the group');
  assert.throws(() => grammars.port.extract('export const a = 1;', '.cts'), /does not support/);
  ctx.unprovide(TYPESCRIPT.service);
  assert.deepEqual(typescript(), [false, false, false], 'withdrawn with its provider');
});

// What the port gives for the texts of each group, against what the baseline gives for them with its own grammar: the same names, heads, ranges and depths, and the same lines selected at S. The grammar bytes are this repository's own, the ones the baseline reads, so what this shows is the port's choice of grammar per extension and its S selection over it; the same comparison over the grammars the bundles carry is `test/dsh.grammar-release.test.js`'s.
for (const group of ['typescript', 'python']) {
  test(`over the same inputs the port outlines the ${group} group as the baseline does: the same names, heads, ranges and depths, and the same lines selected at S, and the inputs tell the grammars of the group apart`, async () => {
    await prepareSymbolGrammars();
    const standing = GRAMMAR_GROUPS.find(each => each.id === group);
    assert.ok(standing, `the table names a ${group} group`);
    const grammars = createSymbolGrammars({ groups: GRAMMAR_GROUPS });
    const ctx = createFakeContext({});
    grammars.mount(ctx);
    ctx.provide(standing.service, groupProvider(standing));
    await grammars.settled(group);
    assert.equal(grammars.state(group).phase, 'ready');
    const valuation = port => createFileValuation({ tree: null, symbols: port, limits: { fileBytes: 10_000 }, budgets: FILE_SCORE_BUDGETS });
    const [baseline, optional] = [symbolPort, grammars.port].map(valuation);
    let outlined = 0;
    let narrowed = 0;
    for (const [ext, lines] of GROUP_CORPUS[group]) {
      const text = lines.join('\n');
      const expected = symbolPort.extract(text, ext);
      assert.deepEqual(grammars.port.extract(text, ext), expected, `${ext} ${lines[0]}`);
      outlined += expected.length;
      const held = lines.map((_, index) => index + 1);
      const subsets = [held, ...expected.map(({ startLine, endLine }) => held.slice(startLine - 1, endLine)), held.filter(line => line % 3 === 0)];
      for (const keys of subsets) {
        const request = { resourceKey: `/work/file${ext}`, text, lines: keys, tier: 'S', ctp: CTP };
        const chosen = optional.selectedLinesOf(request);
        assert.deepEqual(chosen, baseline.selectedLinesOf(request), `${ext} lines ${keys[0]}–${keys.at(-1)}`);
        if (chosen !== null && chosen.length < keys.length) narrowed += 1;
      }
    }
    assert.ok(outlined > 0, 'the corpus holds symbols to compare');
    assert.ok(narrowed > 0, 'S selects fewer lines than are held for some input');
    if (group === 'typescript') {
      // A `.ts` text is read by the TypeScript grammar and a `.tsx` text by the TSX one: the corpus has an input of each that the other grammar outlines differently.
      const [typescript, tsx] = await Promise.all([TS_ASSET, TSX_ASSET].map(asset => loadGrammarBytes(fixtureBytes(asset))));
      for (const [ext, other] of [['.ts', tsx], ['.tsx', typescript]]) {
        const differs = GROUP_CORPUS.typescript.some(([each, lines]) => each === ext && JSON.stringify(extractSymbolInstances(lines.join('\n'), ext, other)) !== JSON.stringify(symbolPort.extract(lines.join('\n'), ext)));
        assert.equal(differs, true, `${ext}: another grammar would outline some input differently`);
      }
    }
  });
}
