// The session lifecycle scenarios (`test/helpers/session-lifecycle-scenarios.js`) over DSH's watcher table, whose drivers are pushed, composed as the host composes it, over a temporary store.
import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createWatcherTable, writeDiagnostic } from '../dsh/src/watcher-table.js';
import { composeWatcher } from '../dsh/src/composition.js';
import { initStore, getStore, closeStoreGlobal } from '../lib/store.js';
import { getLiveLedger, _resetRateLampManagerForTest } from '../lib/rate-lamp-manager.js';
import { continuableOf } from '../lib/auto-handoff/delivery.js';
import { prepareSymbolGrammars } from '../lib/symbol-outline.js';
import { sessionLog, turnStart, userMessage, stepStart, assistantMessage, toolResult, stepEnd, continueCheckpoint } from './helpers/dsh-events.js';
import { editableTree, readResultText } from './helpers/attribution-fixtures.js';
import { recordingSession } from './helpers/dsh-fake-context.js';
import { gatedPort } from './helpers/gated-port.js';
import { LIFECYCLE_SCENARIOS, SHAPE } from './helpers/session-lifecycle-scenarios.js';
import { scenariosOf } from './helpers/handoff-scenarios.js';

let dir;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sw-dsh-lifecycle-'));
  initStore(join(dir, 'store.sqlite'));
  _resetRateLampManagerForTest();
});

afterEach(() => {
  _resetRateLampManagerForTest();
  closeStoreGlobal();
  rmSync(dir, { recursive: true, force: true });
});

// ── The native logs ─────────────────────────────────────────────────────────

const PATHS = { shared: '/repo/shared.js', onlyA: '/repo/only-a.js', onlyB: '/repo/only-b.js' };
const NAMES = new Map(Object.entries(PATHS).map(([name, path]) => [path, name]));
const linesOf = count => Array.from({ length: count }, (_, at) => `export const value${at} = ${at};`);
const LINES = { shared: linesOf(4), onlyA: linesOf(3), onlyB: linesOf(3) };
const LENGTHENED = linesOf(12);

// The usage of the step's call: a large cached stock, so each live call moves the wallet.
const usageOf = step => ({
  inputTokens: 2, outputTokens: 40, cacheReadTokens: 100_000 + step * 20_000, cacheWriteTokens: 20_000, totalTokens: 120_042 + step * 20_000,
});

const readOf = file => ({ name: 'read', arguments: JSON.stringify({ file_path: PATHS[file] }) });
const issued = (step, file) => [stepStart({ step }), assistantMessage({ step, toolCalls: [{ id: `call_${step}`, ...readOf(file) }], usage: usageOf(step) })];
const answered = (step, file) => [toolResult({ step, callId: `call_${step}`, text: readResultText(PATHS[file], LINES[file]) }), stepEnd({ step })];
const read = (step, file) => [...issued(step, file), ...answered(step, file)];
const reply = step => [stepStart({ step }), assistantMessage({ step, text: 'Done.', usage: usageOf(step) }), stepEnd({ step })];
const opening = () => [turnStart(), userMessage({ text: 'Work on the module.' })];

// The parts of one log, numbered as one log.
function partsOf(parts) {
  const log = sessionLog(parts.flat());
  let from = 0;
  return parts.map(part => log.slice(from, from += part.length));
}

const epochs = own => partsOf([
  [...opening(), ...read(1, 'shared'), ...reply(2), continueCheckpoint(), ...read(3, 'shared'), ...read(4, own), ...reply(5)],
  [...read(6, own), ...reply(7)],
  [...read(8, 'shared'), ...reply(9)],
]);

const pendingCall = () => partsOf([
  [...opening(), ...issued(1, 'shared')],
  [...answered(1, 'shared'), ...read(2, 'shared'), ...reply(3)],
]);

const SHAPES = {
  [SHAPE.EPOCHS]: () => ({ A: epochs('onlyA'), B: epochs('onlyB') }),
  [SHAPE.PENDING_CALL]: () => ({ A: pendingCall(), B: pendingCall() }),
};

// ── The rig ──────────────────────────────────────────────────────────────────

const settle = () => new Promise(resolve => setImmediate(resolve));

function createRig({ shape, gated = false }) {
  const logs = SHAPES[shape]();
  const files = () => Object.fromEntries(Object.entries(LINES).map(([name, lines]) => [PATHS[name], `${lines.join('\n')}\n`]));
  const tree = editableTree(files());
  const port = gated ? gatedPort() : null;
  const grown = new Map();
  const sources = new Map();
  const blocked = new Set();
  const reads = [];
  let colds = 0;
  let table;

  // The log of the session or of the cold twin `name`: a twin holds its source's parts as they stood when it was opened.
  const sourceOf = name => sources.get(name) ?? { name, parts: grown.get(name) ?? 1 };
  const eventsOf = (name) => {
    const source = sourceOf(name);
    return logs[source.name]?.slice(0, source.parts).flat() ?? [];
  };
  const sessionOf = name => ({ id: name, header: { cwd: '/repo' } });
  const snapshotOf = name => ({ session: {}, inheritedEventCount: 0, events: eventsOf(name) });

  function process_() {
    const readSession = (name) => {
      if (!blocked.has(name)) return Promise.resolve(snapshotOf(name));
      return new Promise(resolve => reads.push({ name, resolve }));
    };
    return createWatcherTable({
      readSession,
      compose: ({ sessionId, cwd, cacheTtl, onSurface, syncTo, surfaceBefore }) => composeWatcher({
        sessionId, cwd, cacheTtl, syncTo, surfaceBefore, onSurface, store: getStore(), turnNotesRoot: join(dir, 'turn-notes'), readSession,
        workingTree: tree.workingTree, symbols: port, persistResourceScores: true,
        onDiagnostic: diagnostic => writeDiagnostic(sessionId, diagnostic),
      }),
    });
  }
  table = process_();

  const pathNames = paths => paths.map(path => NAMES.get(path) ?? path).sort();

  const rig = {
    settle,
    async ensure(name) {
      table.ensure(sessionOf(name));
      await settle();
    },
    async appear(name) {
      table.appear(sessionOf(name));
      await settle();
    },
    rebuild: name => rig.appear(name),
    dispose: name => table.dispose(name),
    async grow(name) {
      const from = eventsOf(name).length;
      grown.set(name, (grown.get(name) ?? 1) + 1);
      for (const event of eventsOf(name).slice(from)) table.feed(name, event);
      await settle();
    },
    block(name) { blocked.add(name); },
    async unblock(name) {
      blocked.delete(name);
      for (const read of reads.splice(0)) read.resolve(snapshotOf(read.name));
      await settle();
    },
    async release() {
      port.release();
      await settle();
    },
    async restart() {
      table.disposeAll();
      _resetRateLampManagerForTest();
      table = process_();
    },
    async abort() {
      _resetRateLampManagerForTest();
      table = process_();
    },
    state: name => table.get(name).state,
    read(name) {
      const entry = table.get(name);
      assert.equal(entry.state, 'live', name);
      const { segment } = entry.watcher.getStatus();
      const { paths, bDefault } = entry.watcher.getBucketData();
      const { stateKey, billProgress, billCycleCount, walletPhase, walletLapCount } = getLiveLedger(name);
      return {
        segment,
        ledger: { stateKey, billProgress, billCycleCount, walletPhase, walletLapCount },
        continuable: continuableOf(getStore().loadHandoffBySession(name), segment),
        tiers: Object.fromEntries(entry.watcher.scoreCandidates().map(({ key, tier }) => [NAMES.get(key) ?? key, tier])),
        held: pathNames(paths.map(({ path }) => path)),
        bDefault,
      };
    },
    ledger: name => getLiveLedger(name) ?? getStore().load(name, 'ledger'),
    archives(name) {
      const held = getStore()._db.prepare('SELECT path FROM profile_paths WHERE session_id = ? AND segment = ?');
      return getStore().getProfileSegments(name).map(({ segment, archiveSource, totalTokensRead }) => ({
        segment, source: archiveSource.replace(/^dsh-/u, ''), totalTokensRead, paths: pathNames(held.all(name, segment).map(row => row.path)),
      }));
    },
    async cold(name) {
      const twin = `${name}~cold-${colds += 1}`;
      sources.set(twin, sourceOf(name));
      await rig.ensure(twin);
      return twin;
    },
    score(name, file, tier) {
      assert.deepEqual(table.get(name).watcher.applyScores({ [PATHS[file]]: tier }).rejected, []);
    },
    async prepare(name) {
      const checkpoint = recordingSession({ id: name, events: eventsOf(name) });
      const reply_ = await table.get(name).watcher.prepareHandoff({ summary: 'The module is read.', nextTask: 'Change it.', checkpoint });
      assert.equal(reply_.status, 'ready');
    },
    lengthen(file) {
      tree.set({ ...files(), [PATHS[file]]: `${LENGTHENED.join('\n')}\n` });
    },
  };
  return rig;
}

for (const scenario of scenariosOf('dsh', LIFECYCLE_SCENARIOS)) {
  test(`${scenario.id}: ${scenario.name}`, async () => {
    if (scenario.gated) await prepareSymbolGrammars();
    await scenario.run(createRig(scenario));
  });
}
