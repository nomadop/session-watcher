// The optional symbol grammars of the DSH host over a fake Cordis context: a grammar bundle's provider service appears and leaves as a plugin's does, and the host's watchers value and select a file's lines by its tree only while a validated group stands, as a file with no tree otherwise (`dsh/src/symbol-grammars.js`).
import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { applyHost } from '../dsh/src/host.js';
import { closeStoreGlobal } from '../lib/store.js';
import { DEFAULT_CACHE_TTL, FILE_FILL_THRESHOLDS } from '../lib/constants.js';
import { modelPolicyFor } from '../lib/model-policy.js';
import { createFileValuation } from '../lib/file-valuation.js';
import { Language, Parser } from 'web-tree-sitter';
import { extractStructure, initParser, loadGrammarBytes, prepareSymbolGrammars, symbolPort } from '../lib/symbol-outline.js';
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
// The characters-to-tokens pair of the model the log names, which the rendered evidence of a tier is priced at; selecting its lines uses none.
const CTP = modelPolicyFor('deepseek-v4-pro', DEFAULT_CACHE_TTL).ctp;
const TIERS = ['R', 'S', 'B'];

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

// A file whose one declaration, a function written on one line, is its fifth line, under four comment lines. With a tree the function is the one code item, which R holds, and the comments are low-priority items above it that R's remainder does not hold, so R selects line 5; with no tree the lines are items in line order, and R holds the first alone. A row is spent as its UTF-16 code units, the items of a fill with no newline between them.
const headed = declaration => [...Array.from({ length: 4 }, () => `// ${'c'.repeat(44)}`), declaration];
const FILES = {
  'src/a.js': headed('export function alpha() { return 1; }'),
  'src/b.js': headed('export function beta() { return 2; }'),
  'src/c.js': headed('export function gamma() { return 3; }'),
  // Markdown has its sections whatever grammar stands: the four lines above the heading are items of the root, of which R holds the first, and the heading is a head.
  'notes.md': [...Array.from({ length: 4 }, () => 'n'.repeat(60)), '# Notes', 'Some text.'],
};
const rowsOf = file => FILES[file].map((line, index) => `${index + 1}: ${line}`);
const costOf = text => text.length / CTP.ascii;
const BY_TREE = [5];
const TRUNCATED = [1];
const SECTIONS = [1, 5];
// What S and B select of a probe JavaScript file, with a tree or none: every line, the rows of all five being within the threshold of either.
const WHOLE = [1, 2, 3, 4, 5];
// What R values `file` at when it selects `numbers`: the header, their rows and a gap marker between runs, which stands under the rows held.
function rValueOf(cwd, file, numbers) {
  const rows = rowsOf(file);
  const parts = [`${join(cwd, file)} (total lines: ${rows.length})`];
  numbers.forEach((number, index) => {
    if (index > 0 && numbers[index - 1] !== number - 1) parts.push('--');
    parts.push(rows[number - 1]);
  });
  const text = parts.join('\n');
  assert.ok(text.length < rows.join('').length, `${file}: R stands under the rows held`);
  return costOf(text);
}
// The probe files select as written above at the R threshold, and S and B take every line of them.
test('the probe files hold at R what their comments say', () => {
  const rows = rowsOf('src/a.js');
  const [comment, declaration, second] = [rows[0].length, rows[4].length, rows[1].length];
  assert.ok(comment <= FILE_FILL_THRESHOLDS.R && comment + second > FILE_FILL_THRESHOLDS.R, 'with no tree R holds the first line alone');
  assert.ok(declaration <= FILE_FILL_THRESHOLDS.R && declaration + comment > FILE_FILL_THRESHOLDS.R, 'with a tree R holds the function and no comment');
  for (const tier of ['S', 'B']) assert.ok(rows.reduce((sum, row) => sum + row.length, 0) <= FILE_FILL_THRESHOLDS[tier], `${tier} holds every row`);
});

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
// What R of `file` counts at `point`, read as how far under A's count it stands, A counting the rows held; the file ends scored A.
function rAt(table, file, point) {
  const atR = baselineAt(table, file, 'R', point);
  return costOf(rowsOf(file).join('')) - (baselineAt(table, file, 'A', point) - atR);
}
const near = (actual, expected, what) => assert.ok(Math.abs(actual - expected) < 1e-9, `${what}: ${actual} is not ${expected}`);
const candidateOf = (table, file) => table.get('s-live').watcher.scoreCandidates().find(({ key }) => key.endsWith(file));
// The lines the tier `file` is scored at selects, as the page's drawer asks for them now.
const linesAt = (table, file) => table.get('s-live').watcher.selectHeldLines(candidateOf(table, file).key, FILES[file].join('\n'));
// The lines `tier` selects of `file`, the file left scored at it.
const selectedAt = (table, file, tier) => { score(table, file, tier); return linesAt(table, file); };

test('a host with no grammar bundle values and selects a file as one with no tree; once the bundle\'s provider appears and its grammar validates, the same watcher\'s new estimates and selected lines are by the tree, and once the provider leaves they are as with no tree again, the user\'s choice and Markdown\'s sections untouched', async () => {
  const grammars = createSymbolGrammars({ groups: GRAMMAR_GROUPS });
  const { ctx, table, session, events, cuts, cwd } = mountOver(grammars);
  await settled();
  assert.equal(table.get('s-live').state, 'live');

  // No bundle: the first point that holds `src/a.js` values R as the head of the lines, and so does the selection.
  emitLog(ctx, session, events.slice(cuts[0], cuts[1]));
  near(rAt(table, 'src/a.js', 1), rValueOf(cwd, 'src/a.js', TRUNCATED), 'with no grammar R is the head of the lines');
  assert.deepEqual(selectedAt(table, 'src/a.js', 'R'), TRUNCATED);
  for (const tier of ['S', 'B']) assert.deepEqual(selectedAt(table, 'src/a.js', tier), WHOLE, `with no grammar ${tier} takes every line`);

  // The provider appears and validates: the next point's new file is valued by the tree, the stored point is not recomputed.
  ctx.provide(JAVASCRIPT.service, fixtureProvider({ [JS_ASSET]: fixtureBytes(JS_ASSET) }));
  await grammars.settled('javascript');
  assert.equal(grammars.state('javascript').phase, 'ready');
  emitLog(ctx, session, events.slice(cuts[1], cuts[2]));
  near(rAt(table, 'src/b.js', 2), rValueOf(cwd, 'src/b.js', BY_TREE), 'the file first valued after the grammar is by the tree');
  near(rAt(table, 'src/a.js', 1), rValueOf(cwd, 'src/a.js', TRUNCATED), 'a stored point is not recomputed');
  assert.deepEqual(selectedAt(table, 'src/b.js', 'R'), BY_TREE, 'R selects the function alone');
  for (const tier of ['S', 'B']) assert.deepEqual(selectedAt(table, 'src/b.js', tier), WHOLE, `${tier} takes every line by the tree`);
  score(table, 'src/b.js', 'S');

  // The provider leaves: new estimates and selection are as with no tree again; what the user chose and what was valued stay.
  ctx.unprovide(JAVASCRIPT.service);
  await settled();
  assert.equal(grammars.state('javascript').phase, 'absent');
  assert.equal(candidateOf(table, 'src/b.js').tier, 'S', 'the user\'s choice is kept');
  assert.deepEqual(selectedAt(table, 'src/b.js', 'R'), TRUNCATED);
  for (const tier of ['S', 'B']) assert.deepEqual(selectedAt(table, 'src/b.js', tier), WHOLE, `with the provider gone ${tier} takes every line`);
  emitLog(ctx, session, events.slice(cuts[2], cuts[3]));
  near(rAt(table, 'src/c.js', 3), rValueOf(cwd, 'src/c.js', TRUNCATED), 'with the provider gone R is the head of the lines again');
  emitLog(ctx, session, events.slice(cuts[3]));
  near(rAt(table, 'notes.md', 4), rValueOf(cwd, 'notes.md', SECTIONS), 'Markdown has its sections with no grammar');
  near(rAt(table, 'src/b.js', 2), rValueOf(cwd, 'src/b.js', BY_TREE), 'the point valued while the grammar stood keeps its tree\'s value');
  assert.equal(table.get('s-live').state, 'live');
  ctx.dispose();
});

// The session of `mountOver` brought to its second point under the provider a case gives, whatever the provider does: what R of `src/a.js` counts there, and the entry's state.
async function secondPointUnder(provide, groups = GRAMMAR_GROUPS) {
  const grammars = createSymbolGrammars({ groups });
  const rig = mountOver(grammars);
  await settled();
  provide(rig.ctx);
  await Promise.all(groups.map(group => grammars.settled(group.id)));
  emitLog(rig.ctx, rig.session, rig.events.slice(rig.cuts[0], rig.cuts[1]));
  return { ...rig, grammars, rAtSecondPoint: rAt(rig.table, 'src/a.js', 1) };
}

test('a bundle that is mounted but cannot give a usable grammar leaves its group out with the reason and the asset, writes one line, and fails no watcher: the file is valued as one with no tree and the entry stays live', async (t) => {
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
    const { ctx, table, grammars, rAtSecondPoint, cwd } = await secondPointUnder(host => host.provide(JAVASCRIPT.service, provider));
    const { phase, reason, asset } = grammars.state('javascript');
    assert.deepEqual({ phase, reason, asset }, expected, what);
    near(rAtSecondPoint, rValueOf(cwd, 'src/a.js', TRUNCATED), `${what}: R is the head of the lines`);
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

test('a grammar file the parser core loads as a language and then refuses to set, the ABI of its header outside the range the core takes, leaves its group out as a file that is no usable grammar, writes one line and fails no watcher: the file is valued as one with no tree and the entry stays live', async (t) => {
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

  const { ctx, table, grammars, rAtSecondPoint, cwd } = await secondPointUnder(host => host.provide(JAVASCRIPT.service, fixtureProvider({ [JS_ASSET]: bytes })));
  assert.deepEqual(grammars.state('javascript'), { phase: 'failed', reason: 'asset-invalid', asset: JS_ASSET });
  assert.equal(grammars.port.supports('.js'), false, 'the group is not used');
  near(rAtSecondPoint, rValueOf(cwd, 'src/a.js', TRUNCATED), 'R is the head of the lines');
  assert.equal(table.get('s-live').state, 'live', 'the entry is live');
  assert.equal(table.get('s-live').watcher.getHistory().length, 2, 'the point was measured');
  assert.equal(lines.length, 1);
  assert.match(lines[0], /^\[dsh-host\] grammar_asset_failed: javascript: asset-invalid tree-sitter-javascript\.wasm/);
  ctx.dispose();
});

test('a load that finishes after its provider left or was replaced publishes nothing: it neither revives the group it belonged to, nor fails or displaces the one that replaced it', async () => {
  const grammars = createSymbolGrammars({ groups: GRAMMAR_GROUPS });
  const { ctx, table, session, events, cuts, cwd } = mountOver(grammars);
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
  near(rAt(table, 'src/a.js', 1), rValueOf(cwd, 'src/a.js', BY_TREE), 'the group that replaced it values by the tree');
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

// The held sets a text is compared under: every line, the lines a third of the way in, and every third line.
const heldSetsOf = (lines) => {
  const held = lines.map((_, index) => index + 1);
  return [held, held.slice(Math.floor(held.length / 3), Math.ceil((2 * held.length) / 3)), held.filter(line => line % 3 === 0)].filter(set => set.length > 0);
};
const valuationOver = port => createFileValuation({ tree: null, symbols: port, limits: { fileBytes: 10_000 }, thresholds: FILE_FILL_THRESHOLDS, onDiagnostic: () => {} });
const holdsAHead = model => model.some(item => item.head);

/**
 * What the port gives for `corpus` against what the baseline gives with its own grammar: the same structure model, and the same lines selected at R, S and B under each held set. Answers how many texts have a model with a head and how many selections take fewer lines than are held, so that the comparison is not one of empty structures.
 */
function compareWithBaseline(port, corpus) {
  const [baseline, optional] = [symbolPort, port].map(valuationOver);
  let outlined = 0;
  let narrowed = 0;
  for (const [ext, lines] of corpus) {
    const text = lines.join('\n');
    const expected = symbolPort.extract(text, ext);
    assert.deepEqual(port.extract(text, ext), expected, `${ext} ${lines[0]}`);
    if (holdsAHead(expected)) outlined += 1;
    for (const keys of heldSetsOf(lines)) {
      for (const tier of TIERS) {
        const request = { resourceKey: `/work/file${ext}`, text, lines: keys, tier };
        const chosen = optional.selectedLinesOf(request);
        assert.deepEqual(chosen, baseline.selectedLinesOf(request), `${ext} ${tier} lines ${keys[0]}–${keys.at(-1)}`);
        if (chosen !== null && chosen.length < keys.length) narrowed += 1;
      }
    }
  }
  return { outlined, narrowed };
}

test('over the same inputs the port gives JavaScript and JSX the baseline\'s structure model and selects the baseline\'s lines at R, S and B', async () => {
  await prepareSymbolGrammars();
  const grammars = createSymbolGrammars({ groups: GRAMMAR_GROUPS });
  const ctx = createFakeContext({});
  grammars.mount(ctx);
  ctx.provide(JAVASCRIPT.service, fixtureProvider({ [JS_ASSET]: javascriptBytes() }));
  await grammars.settled('javascript');
  assert.equal(grammars.state('javascript').phase, 'ready');
  const { outlined, narrowed } = compareWithBaseline(grammars.port, CORPUS);
  assert.ok(outlined > 0, 'the corpus holds texts with a head to compare');
  assert.ok(narrowed > 0, 'some tier selects fewer lines than are held for some input');
});

test('the port gives the same model for a text it extracted again until the grammars that stand change: a new one when a group has loaded and is ready, and another when its provider has left', async () => {
  const grammars = createSymbolGrammars({ groups: GRAMMAR_GROUPS });
  const ctx = createFakeContext({});
  grammars.mount(ctx);
  const text = '# Notes\n\nSome text.';
  ctx.provide(JAVASCRIPT.service, fixtureProvider({ [JS_ASSET]: javascriptBytes() }));
  assert.equal(grammars.state('javascript').phase, 'loading');
  const loading = grammars.port.extract(text, '.md');
  assert.equal(grammars.port.extract(text, '.md'), loading, 'the second call hands back the first call\'s model');
  await grammars.settled('javascript');
  assert.equal(grammars.state('javascript').phase, 'ready');
  const ready = grammars.port.extract(text, '.md');
  assert.notEqual(ready, loading, 'the group stands now, so the text is extracted anew');
  assert.deepEqual(ready, loading);
  assert.equal(grammars.port.extract(text, '.md'), ready);
  ctx.unprovide(JAVASCRIPT.service);
  assert.equal(grammars.state('javascript').phase, 'absent');
  const absent = grammars.port.extract(text, '.md');
  assert.notEqual(absent, ready, 'the provider left, so the text is extracted anew');
  assert.deepEqual(absent, ready);
  // A group that appeared and left with no extraction between leaves the same grammars standing as before, none, yet the generation is another.
  ctx.provide(JAVASCRIPT.service, fixtureProvider({ [JS_ASSET]: javascriptBytes() }));
  await grammars.settled('javascript');
  assert.equal(grammars.state('javascript').phase, 'ready');
  ctx.unprovide(JAVASCRIPT.service);
  assert.equal(grammars.port.supports('.js'), false);
  const again = grammars.port.extract(text, '.md');
  assert.notEqual(again, absent, 'the same grammars stand as at the last extraction, but a group stood in between');
  assert.deepEqual(again, absent);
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

// What the port gives for the texts of each group, against what the baseline gives for them with its own grammar: the same structure model, and the same lines selected at R, S and B. The grammar bytes are this repository's own, the ones the baseline reads, so what this shows is the port's choice of grammar per extension and its selection over it; the same comparison over the grammars the bundles carry is `test/dsh.grammar-release.test.js`'s.
for (const group of ['typescript', 'python']) {
  test(`over the same inputs the port gives the ${group} group the baseline's structure model and selects the baseline's lines at R, S and B, and the inputs tell the grammars of the group apart`, async () => {
    await prepareSymbolGrammars();
    const standing = GRAMMAR_GROUPS.find(each => each.id === group);
    assert.ok(standing, `the table names a ${group} group`);
    const grammars = createSymbolGrammars({ groups: GRAMMAR_GROUPS });
    const ctx = createFakeContext({});
    grammars.mount(ctx);
    ctx.provide(standing.service, groupProvider(standing));
    await grammars.settled(group);
    assert.equal(grammars.state(group).phase, 'ready');
    const { outlined, narrowed } = compareWithBaseline(grammars.port, GROUP_CORPUS[group]);
    assert.ok(outlined > 0, 'the corpus holds texts with a head to compare');
    assert.ok(narrowed > 0, 'some tier selects fewer lines than are held for some input');
    if (group === 'typescript') {
      // A `.ts` text is read by the TypeScript grammar and a `.tsx` text by the TSX one: the corpus has an input of each whose model the other grammar gives differently.
      const [typescript, tsx] = await Promise.all([TS_ASSET, TSX_ASSET].map(asset => loadGrammarBytes(fixtureBytes(asset))));
      for (const [ext, other] of [['.ts', tsx], ['.tsx', typescript]]) {
        const differs = GROUP_CORPUS.typescript.some(([each, lines]) => each === ext && JSON.stringify(extractStructure(lines.join('\n'), ext, other)) !== JSON.stringify(symbolPort.extract(lines.join('\n'), ext)));
        assert.equal(differs, true, `${ext}: another grammar would give some input a different model`);
      }
    }
  });
}
