// Under the score rule the host's inner child hands its seal the selector it prunes by: `selectLinesFor(sessionId)`, the selection of the handoff tiers over the symbol port the host's watchers value through (the optional grammars' port where the host has them, else `symbols`), taken at each commit, with the diagnostics of a tree the port could not give written under the committing session. Mounted through `applyHost` over a fake context and a real detached `Session` of the checkout `SW_DSH_CHECKOUT` names, driven by a pre-step the seal answers, over a file on the disk the session's `read` call showed. Without the checkout every case skips.
import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { applyHost } from '../dsh/src/host.js';
import { INNER_QUOTE } from '../lib/inner-seal/quote.js';
import { FILE_FILL_THRESHOLDS } from '../lib/constants.js';
import { rowOf } from '../lib/working-tree-text.js';
import { MODE_RECORD_TYPE } from '../dsh/src/inner-mode.js';
import { INNER_SEAL_KIND } from '../lib/inner-seal/carrier.js';
import { closeStoreGlobal } from '../lib/store.js';
import { _resetRateLampManagerForTest } from '../lib/rate-lamp-manager.js';
import {
  assistantMessage, readResult, requestHeader, stepEnd, stepStart, systemMessage, toolCall, turnEnd, turnStart, userMessage,
} from './helpers/dsh-events.js';
import { createFakeContext, fakeFs, fakeTokenMeter } from './helpers/dsh-fake-context.js';
import { DEFAULT_SETTINGS, fakeAgents, newSession } from './helpers/dsh-mode-kit.js';

const CHECKOUT = process.env.SW_DSH_CHECKOUT;
const LIBS = {
  session: 'packages/core/session/lib/index.js',
  llm: 'packages/llm/llm/lib/index.js',
  compaction: 'packages/compaction/compaction/lib/index.js',
};
const skip = !CHECKOUT ? 'SW_DSH_CHECKOUT is unset'
  : Object.values(LIBS).find(path => !existsSync(join(CHECKOUT, path)))?.replace(/^/, 'SW_DSH_CHECKOUT names no ') ?? false;
const [sessionPackage, llmPackage, compactionPackage] = skip ? [] : await Promise.all(Object.values(LIBS).map(path => import(pathToFileURL(join(CHECKOUT, path)).href)));

const SKILLS_DIR = fileURLToPath(new URL('../skills/', import.meta.url));
const SELECTION = { provider: 'deepseek', model: 'deepseek-v4-pro' };
// Rows long enough that the first few of them fill the budget of tier S, so a selection leaves lines out.
const ROWS = Array.from({ length: 12 }, (_, at) => `held row ${at + 1} of the file, with words enough to fill a tier`);

let dir;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sw-dsh-host-prune-'));
  _resetRateLampManagerForTest();
});
afterEach(() => {
  _resetRateLampManagerForTest();
  closeStoreGlobal();
  rmSync(dir, { recursive: true, force: true });
});

const settled = () => new Promise(resolve => setImmediate(resolve));

const innerKit = () => ({
  appendPluginRecord: sessionPackage.appendPluginRecord,
  pluginRecordOf: sessionPackage.pluginRecordOf,
  AssistantStreamAccumulator: llmPackage.AssistantStreamAccumulator,
  BlockAssembler: llmPackage.BlockAssembler,
  assembleAssistantStream: llmPackage.assembleAssistantStream,
  lastAssistantStreamChunk: llmPackage.lastAssistantStreamChunk,
  errorChain: llmPackage.errorChain,
  createUserMessage: llmPackage.createUserMessage,
  toolPairingBalancedBefore: compactionPackage.toolPairingBalancedBefore,
  toolPairingBalancedAfter: compactionPackage.toolPairingBalancedAfter,
});

// A session in mode on whose first step reads `file` whole through the `read` tool, the file's rows on the disk, followed by the minimum counted steps of replies long enough that the quote passes.
function sessionReading(id, file) {
  const session = newSession(id, { header: { cwd: dir } });
  sessionPackage.appendPluginRecord(session, MODE_RECORD_TYPE, { v: 1, enabled: true });
  writeFileSync(file, `${ROWS.join('\n')}\n`);
  const call = { id: 'read-1', name: 'read', arguments: JSON.stringify({ file_path: file }) };
  const events = [systemMessage(), turnStart(), userMessage({ text: 'please work' })];
  for (let step = 1; step <= INNER_QUOTE.minSteps; step += 1) {
    events.push(stepStart({ step }));
    if (step === 1) events.push(requestHeader());
    events.push(assistantMessage({ text: `reply 1.${step} ${'z'.repeat(40_000)}`, step, toolCalls: step === 1 ? [call] : [] }));
    if (step === 1) events.push(toolCall({ callId: call.id, name: 'read', arguments: call.arguments }), readResult({ callId: call.id, path: file, lines: ROWS.map((text, at) => [at + 1, text]) }));
    events.push(stepEnd({ step }));
  }
  events.push(assistantMessage({ step: INNER_QUOTE.minSteps + 1 }), turnEnd());
  for (const event of events) session.append(event.type, event.data, ...(event.surfaceOp === undefined ? [] : [{ surfaceOp: event.surfaceOp }]));
  return session;
}

// A summary that answers one note per slot and scores `scores`.
const llmScoring = scores => ({
  async resolveModelInfo(provider, id) { return { provider, id, name: id }; },
  listConfigurableProviders: () => [],
  async* stream(options) {
    const count = Number(/slot numbers "1" to "(\d+)"/.exec(options.messages.at(-1).content[0].text)[1]);
    const text = JSON.stringify({ scores, notes: Object.fromEntries(Array.from({ length: count }, (_, index) => [String(index + 1), `summary ${index + 1}`])) });
    yield { type: 'block-start', index: 0, blockType: 'text' };
    yield { type: 'text-delta', index: 0, text };
    yield { type: 'block-end', index: 0, block: { type: 'text', text } };
    yield { type: 'usage', usage: { inputTokens: 100, outputTokens: 5, cacheReadTokens: 900, cacheWriteTokens: 0 } };
    yield { type: 'finish', reason: { kind: 'stop' } };
  },
});

// The host over `session`, its seal run once at the pre-step of the next turn, the summary scoring `scores`, `hostOptions` the symbol port and the grammars: answers the events the seal appended and the stderr lines.
async function sealThroughHost(t, session, scores, hostOptions = {}) {
  const lines = [];
  t.mock.method(console, 'error', (...args) => { lines.push(args.map(String).join(' ')); });
  const ctx = createFakeContext({
    sessions: [session], readSession: async () => ({ session: session.header, inheritedEventCount: 0, events: session.snapshotEvents() }),
    llm: llmScoring(scores), tokenMeter: fakeTokenMeter(), fs: fakeFs(), agents: fakeAgents(), attachments: {},
    sessionProjections: { register: async definition => ({ stateOf: reading => reading.snapshotEvents().reduce((state, event) => definition.apply(state, event), definition.init()) }), snapshot: () => ({ asOfSeq: 0, values: {} }) },
  });
  applyHost(ctx, {
    defineTool: definition => definition, storePath: join(dir, 'store.sqlite'), turnNotesRoot: join(dir, 'turn-notes'),
    skillsDir: SKILLS_DIR, innerKit: innerKit(), readSettings: () => DEFAULT_SETTINGS, ...hostOptions,
  });
  await settled();
  const before = session.seq;
  const decision = { kind: 'enter', messages: [] };
  const payload = { agent: { id: session.id, session }, messages: [], turn: 2, step: 1, signal: new AbortController().signal, modelSelection: SELECTION };
  assert.deepEqual(await ctx.emit('agent/pre-step', payload, async () => decision), [decision, decision, decision]);
  ctx.dispose();
  const carrier = session.snapshotEvents().slice(before).find(event => event.type === 'user/message');
  assert.equal(carrier?.data.source.kind, INNER_SEAL_KIND, `the seal committed: ${lines.join('\n')}`);
  return { carrier, lines };
}

const writtenOf = (carrier, file) => carrier.data.source.paths.find(entry => entry.path === file).write.map(([number]) => number);

// The head of the file's lines, in order, that a fill of one layer of single-line items takes at tier S: each row costing its own length, up to the first that does not fit what is left.
function headAtS() {
  const taken = [];
  let left = FILE_FILL_THRESHOLDS.S;
  for (const [at, text] of ROWS.entries()) {
    const cost = rowOf({ number: at + 1, text }).length;
    if (cost > left) break;
    taken.push(at + 1);
    left -= cost;
  }
  assert.ok(taken.length > 0 && taken.length < ROWS.length - 1, 'fixture: tier S keeps some of the lines, and not the last one');
  return taken;
}

// A port whose structure model of any file makes its last line a head, ahead of every other line: a selection by the port reaches line 12 where one by line order does not.
const headedPort = () => ({
  supports: () => true,
  extract: () => [{ lines: [12], lowPriority: false, head: true, bodies: [] }, ...ROWS.slice(0, 11).map((_, at) => ({ lines: [at + 1], lowPriority: false, head: false, bodies: [] }))],
});

test('the seal the host builds prunes by the selection of the symbol port the host was given: tier S keeps the head line of the port\'s model and the first lines that fit, where the same file with no port is kept in line order', { skip }, async (t) => {
  const file = join(dir, 'held.txt');
  const withPort = await sealThroughHost(t, sessionReading('s-host-prune-port', file), { [file]: 'S' }, { symbols: headedPort() });
  assert.ok(writtenOf(withPort.carrier, file).includes(12), 'the port\'s head line is written');
  assert.deepEqual(withPort.carrier.data.pruned.files.map(entry => [entry.path, entry.tier]), [[file, 'S']]);

  const without = await sealThroughHost(t, sessionReading('s-host-prune-no-port', file), { [file]: 'S' });
  assert.ok(!writtenOf(without.carrier, file).includes(12), 'with no port the lines are kept in order');
  assert.deepEqual(writtenOf(without.carrier, file), headAtS());
});

test('the optional grammars\' port answers in place of `symbols`, as it does for the watchers', { skip }, async (t) => {
  const file = join(dir, 'held.txt');
  const grammars = { groups: [], port: headedPort(), mount: () => {} };
  const { carrier } = await sealThroughHost(t, sessionReading('s-host-prune-grammars', file), { [file]: 'S' }, { grammars, symbols: null });
  assert.ok(writtenOf(carrier, file).includes(12), 'the grammars\' port selected');
});

test('a tree the port cannot give at the selection is one line of the committing session beside the lines the watcher\'s own valuation writes: the line is the selection\'s, so a seal with no score for the file writes one fewer', { skip }, async (t) => {
  const file = join(dir, 'held.txt');
  const failing = () => ({ supports: () => true, extract: () => { throw new Error('the grammar is not loaded'); } });
  const treeLines = lines => lines.filter(line => line.includes('tree_unavailable'));
  const scored = await sealThroughHost(t, sessionReading('s-host-prune-diag-scored', file), { [file]: 'S' }, { symbols: failing() });
  const unscored = await sealThroughHost(t, sessionReading('s-host-prune-diag-unscored', file), {}, { symbols: failing() });

  assert.equal(treeLines(scored.lines).length - treeLines(unscored.lines).length, 1);
  assert.ok(treeLines(scored.lines).every(line => line.startsWith('s-host-prune-diag-scored')), 'every line names the session');
  assert.deepEqual(writtenOf(scored.carrier, file), headAtS(), 'the file is selected in line order');
});
