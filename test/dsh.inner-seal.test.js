// The inner seal (`dsh/src/inner-seal.js`) against the real DSH packages of the checkout `SW_DSH_CHECKOUT` names, imported from it by file path: a real detached `Session` the seal reads, summarizes over and commits to, the real stream, record, message and tool-pairing kit and the real inner monitor, over a recording `llm.stream`, a recording token meter and doubles of the services the seal reads. The last cases hand the facts the seal wrote to the monitor's read side. Without the checkout every case skips.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import nodePath, { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { loads } from 'ai-json-repair';

import { createInnerMonitor } from '../dsh/src/inner-monitor.js';
import { createSessionCall } from '../dsh/src/session-call.js';
import { loadHandoffInto } from '../dsh/src/load.js';
import { INNER_QUOTE, KAPPA_PRESETS, kappaOf } from '../lib/inner-seal/quote.js';
import { createMonitorAccess, innerMonitorProjection, rowsOf, PREVIEW_SOURCE_CHARS } from '../dsh/src/inner-monitor-read.js';
import { createWatcherTable } from '../dsh/src/watcher-table.js';
import { composeWatcher } from '../dsh/src/composition.js';
import { initStore, getStore, closeStoreGlobal } from '../lib/store.js';
import { _resetRateLampManagerForTest } from '../lib/rate-lamp-manager.js';
import { prepareSymbolGrammars } from '../lib/symbol-outline.js';
import { gatedPort } from './helpers/gated-port.js';
import { dshCallLog, editableTree, readResultText } from './helpers/attribution-fixtures.js';
import { attributionReaderOf } from '../dsh/src/attribution-reader.js';
import { recordOf } from './helpers/attribution-records.js';
import { createInnerSeal, INNER_ATTEMPT_RECORD_TYPE, INNER_CALL_RECORD_TYPE, INNER_END_RECORD_TYPE } from '../dsh/src/inner-seal.js';
import { CARRIER_WORDING, INNER_SEAL_KIND, carrierPrefixOf, renderCarrier } from '../lib/inner-seal/carrier.js';
import { STATE_WORDING, renderState } from '../lib/inner-seal/state-block.js';
import { CARRIER_TABLE } from '../lib/harness/dsh/carrier-table.js';
import { renderCarried } from '../lib/carried-evidence.js';
import { eventFactOf } from '../lib/harness/dsh/event-facts.js';
import { AUTO_HANDOFF_KIND } from '../lib/harness/dsh/auto-entry.js';
import { handoffViewOfSession } from './helpers/dsh-handoff-view.js';
import { alertAt, inputAt, verdictAt, viewOfFacts } from './helpers/handoff-scenarios.js';
import { createNodeWorkingTree } from '../lib/working-tree.js';
import { ATTRIBUTION_LIMITS, MERGED_FILL_CAP } from '../lib/constants.js';
import { renderResourceList } from '../lib/resource-list.js';
import { readTreeWindows, windowsOf } from '../lib/working-tree-text.js';
import { fakeTokenMeter } from './helpers/dsh-fake-context.js';
import { withoutEventAt } from './helpers/dsh-mode-kit.js';
import { loadSessionFixture, sessionFixtureSkip } from './helpers/dsh-session-fixture.js';
import { splitFrame, unframed } from './helpers/reminder-frame.js';
import {
  assistantMessage, compactCheckpoint, innerCall, prunedResult, readResult, requestHeader, sessionLog, stepEnd, stepStart, systemMessage, toolCall,
  toolResult, turnEnd, turnStart, userMessage,
} from './helpers/dsh-events.js';
import { prunedOf, prunedRecordOf } from '../lib/inner-seal/carrier-data.js';
import { pruneArmOf } from '../lib/inner-seal/prune-arm.js';

const CHECKOUT = process.env.SW_DSH_CHECKOUT;
const LIBS = {
  llm: 'packages/llm/llm/lib/index.js',
  compaction: 'packages/compaction/compaction/lib/index.js',
};

const skip = sessionFixtureSkip(CHECKOUT, ...Object.values(LIBS));

const fromCheckout = path => import(pathToFileURL(join(CHECKOUT, path)).href);
const [fixture, llmPackage, compactionPackage] = skip ? [] : await Promise.all([loadSessionFixture(), ...Object.values(LIBS).map(fromCheckout)]);

const kitOf = (overrides = {}) => ({
  appendPluginRecord: fixture.store.appendPluginRecord,
  pluginRecordOf: fixture.store.pluginRecordOf,
  AssistantStreamAccumulator: llmPackage.AssistantStreamAccumulator,
  BlockAssembler: llmPackage.BlockAssembler,
  lastAssistantStreamChunk: llmPackage.lastAssistantStreamChunk,
  errorChain: llmPackage.errorChain,
  loads,
  createUserMessage: llmPackage.createUserMessage,
  toolPairingBalancedBefore: compactionPackage.toolPairingBalancedBefore,
  toolPairingBalancedAfter: compactionPackage.toolPairingBalancedAfter,
  ...overrides,
});

const SELECTION = { provider: 'deepseek', model: 'deepseek-v4-pro', reasoningEffort: 'high' };
const TOOLS = [{ name: 'read', description: 'Read a file.', parameters: { type: 'object', properties: {} } }];

// One turn of `steps` model steps after the system head and one user request: each step a text reply, `bulk` characters longer where given, and, for each step in `toolSteps`, a tool call answered by its result in the same step. A step in `asks` also asks the user, one `ask_user_question` call for each `{ id, arguments, result }` of its entry, `result` the `{ text, isError }` of the call's result, which follow the step's `read` call and its result in that order. Answers the events (not yet a log) and the named ones.
function turnOf({ steps = INNER_QUOTE.minSteps, toolSteps = [], asks = {}, turn = 1, ask = 'please work', bulk = 0, tools = TOOLS, open = true } = {}) {
  const events = [turnStart({ turn })];
  const request = userMessage({ text: ask });
  events.push(request);
  const replies = [];
  for (let step = 1; step <= steps; step += 1) {
    events.push(stepStart({ turn, step }));
    if (step === 1 && turn === 1) {
      const header = requestHeader();
      events.push({ ...header, data: { ...header.data, header: { ...header.data.header, tools } } });
    }
    const callId = `call-${turn}-${step}`;
    const withTool = toolSteps.includes(step);
    const questions = asks[step] ?? [];
    const toolCalls = [
      ...(withTool ? [{ id: callId, name: 'read' }] : []),
      ...questions.map(({ id, arguments: args }) => ({ id, name: 'ask_user_question', arguments: args })),
    ];
    const reply = assistantMessage({ text: `reply ${turn}.${step}${bulk > 0 ? ` ${'z'.repeat(bulk)}` : ''}`, turn, step, toolCalls });
    events.push(reply);
    replies.push(reply);
    if (withTool) {
      events.push(toolCall({ callId, name: 'read', turn, step }));
      events.push(toolResult({ callId, text: `result ${turn}.${step}`, turn, step }));
    }
    for (const { id, arguments: args, result } of questions) {
      events.push(toolCall({ callId: id, name: 'ask_user_question', arguments: args, turn, step }));
      events.push(toolResult({ callId: id, ...result, turn, step }));
    }
    events.push(stepEnd({ turn, step }));
  }
  // A turn that is still open ends on the empty message of the step that has produced nothing yet, as a step that ran out of tokens leaves it: it derives no message and makes no slot, and it is no finished answer, so a seal over the turn takes every node. A finished turn (`open` false) ends on its last reply.
  if (open) events.push(assistantMessage({ turn, step: steps + 1 }));
  events.push(turnEnd({ turn }));
  return { events, request, replies };
}

// The surface of a `turnOf` session after its initial prefix: the system prompt and the task, both logged before the first request's header, stay out of every range.
const afterPrefix = session => session.surface.nodes.slice(2);

const HEADER = id => ({ version: 4, id, createdAt: 1, isSeeded: false, cwd: '/repo', delegationDepth: 0 });

// A detached `Session` over `events` renumbered into a log; `seqOf` names an event's seq in it.
function sessionOver(events, id = 'inner-seal') {
  const log = sessionLog(events);
  const session = fixture.detachedSession(HEADER(id), { seed: log });
  return { session, seqOf: event => events.indexOf(event) };
}

// A recording `llm` whose `stream` answers `script(options)`.
function recordingLlm(script) {
  const calls = [];
  return { calls, stream(options) { calls.push(options); return script(options); }, providerRetryPolicy: () => llmPackage.resolveRetryPolicy(undefined, 'inner-seal-test') };
}

async function* chunks(...list) {
  for (const chunk of list) yield chunk;
}

// The reply of `texts`: `scores` as given, none by default, and `notes` one per slot keyed "1" to the slot count.
const notesTextOf = (texts, scores = {}) => JSON.stringify({ scores, notes: Object.fromEntries(texts.map((text, index) => [String(index + 1), text])) });
// A successful summary stream answering `texts`, with `usage` and `scores` when given.
const summaryStream = (texts, usage, scores) => chunks(
  { type: 'block-start', index: 0, blockType: 'text' },
  { type: 'text-delta', index: 0, text: notesTextOf(texts, scores) },
  { type: 'block-end', index: 0, block: { type: 'text', text: notesTextOf(texts, scores) } },
  ...(usage === undefined ? [] : [{ type: 'usage', usage }]),
  { type: 'finish', reason: { kind: 'stop' } },
);
// A summary stream that answers one summary per slot the tail message names, scoring the held resources as `scores` says.
const answeringSlots = (usage, scores) => recordingLlm((options) => {
  const count = Number(/slot numbers "1" to "(\d+)"/.exec(options.messages.at(-1).content[0].text)[1]);
  return summaryStream(Array.from({ length: count }, (_, index) => `summary ${index + 1}`), usage, scores);
});

// A recording `llm` whose nth request is answered by the nth of `scripts`, and every request past the last by the last.
function sequencedLlm(...scripts) {
  const llm = recordingLlm(options => scripts[Math.min(llm.calls.length, scripts.length) - 1](options));
  return llm;
}
// A reply that stopped with no tool call and fails the notes' format: one note for the slots the tail asks.
const wrongFormat = () => summaryStream(['only one']);
// A stream the provider's content filter cut off mid-reply: the finish chunk is an error carrying the provider's stop text.
const filtered = () => chunks(
  { type: 'block-start', index: 0, blockType: 'text' },
  { type: 'text-delta', index: 0, text: '{"1": "par' },
  { type: 'finish', reason: { kind: 'error', failure: { message: 'Provider stopped with: content_filtered', code: 'PI_AI_ERROR' } } },
);
// The backup model the settings name: the exact route alone, which the request carries with the model's own default controls.
const FALLBACK = { provider: 'fallback-provider', model: 'fallback-model' };
const FALLBACK_ROUTE = { ...FALLBACK, reasoningEffort: undefined };
const routeOf = options => ({ provider: options.provider, model: options.model, reasoningEffort: options.reasoningEffort });

const NEXT_DECISION = Object.freeze({ kind: 'enter', messages: [] });

// The C ratio the session's watcher reads, the calibrated pair the host reads for the session and the meter's heuristic price of a node. The pair is a power of two, so every token count is exact, and a range of `INNER_QUOTE.minSteps` counted steps of `turnOf` quotes as worth sealing under it, while no range of any count does under `SMALL_CTP`; `test/inner-seal.quote.test.js` holds the estimate's and the decision's worked examples. The node price is the prune's `shadowedTokenCount` alone, which the quote does not read.
const RATIO = 30;
// A count of steps well past `INNER_QUOTE.minSteps`: under `ELIGIBLE_CTP` a range of `turnOf` steps quotes on the right arm and seals whatever its count.
const LONG_STEPS = 24;
// Reply padding that puts a range's text above a held file's B under `ELIGIBLE_CTP`, so a range of `LONG_STEPS` steps over such a block still has savings to quote; a range of that count at the ratio the tests read passes whenever its savings are positive.
const BULK = 200;
const ELIGIBLE_CTP = { ascii: 1 / 1024, cjk: 1 / 1024, version: 1 };
const SMALL_CTP = { ascii: 2 ** 20, cjk: 2 ** 20, version: 1 };
const ELIGIBLE_NODE = { tokens: 10, heuristicTokens: 5000 };
// The characters of the text blocks of events that carry nothing else, as `turnOf` writes its replies.
const charsOf = events => events.reduce((sum, event) => sum + event.data.message.content.reduce((total, block) => total + block.text.length, 0), 0);
// The tokens of the B text `renderCarried` renders for `paths` under `ELIGIBLE_CTP`, over text that is all ASCII: its characters at the pair's characters per token, the blank-line opening the carrier's block adds not among them.
const pricedB = paths => renderCarried({ paths }).length / ELIGIBLE_CTP.ascii;
const emptyRead = async (_agent, key) => ({ read: { status: 'readable', text: '', totalLines: 0, windows: [] }, displayPath: key });
// The live view a seal reads, written by hand: the files held with their line keys, the skills held by name, and `touched` the resource keys the completions at each seq touched, a skill's with its `skill:` prefix; a seq it names none of touches nothing.
const viewHolding = ({ paths = new Map(), skills = new Map(), touched = new Map() } = {}) => ({
  known: true,
  heldPaths: () => new Map(paths),
  heldSkills: () => new Map(skills),
  resourcesOf: seqs => new Set([...seqs].flatMap(seq => touched.get(seq) ?? [])),
});

// The seal over `session`, with every service a double the case may replace: the mode `on`, the event facts and the handoff view read from the session's own log, the session's own log as the frozen slice, an empty live view, readable reads, observed or not, a host that reads no state, the watcher's ratio `RATIO`, the pair `ELIGIBLE_CTP` and a meter pricing every node at `ELIGIBLE_NODE`.
// The monitor is the real one, made after the overrides apply so it appends through the kit the seal appends through, and the seal calls through the production entry over it; `published` keeps the session id of each publish it makes.
function sealOver(session, { settings, ...overrides } = {}) {
  const published = [];
  const services = {
    readMode: () => ({ mode: 'on', locked: true }),
    eventFacts: () => new Map(session.snapshotEvents().map(event => [event.seq, eventFactOf(event)])),
    handoffView: handoffViewOfSession,
    readSession: async () => ({ events: session.snapshotEvents() }),
    surfaceView: () => viewHolding(),
    readFile: emptyRead,
    readUnobserved: emptyRead,
    // A selector that finds no usable line in any file: the merged arm carries a file with candidates whole.
    selectLinesFor: () => () => null,
    // A host with no live watcher: no formal tier, so no reread line.
    formalTiersOf: () => null,
    readState: () => ({ asOfSeq: 0, items: {} }),
    readSettings: () => ({ preset: 'E2', fallbackModel: null, ...settings }),
    // The gate asks nothing of a session with no pending reminder.
    gate: async () => null,
    autoHandoffEnabled: () => false,
    recordReminders: () => {},
    cRatio: () => RATIO,
    ctpOf: () => ELIGIBLE_CTP,
    attachments: {},
    meter: fakeTokenMeter({ fallback: ELIGIBLE_NODE }),
    llm: answeringSlots(),
    kit: kitOf(),
    ...overrides,
  };
  services.monitor ??= createInnerMonitor({ appendPluginRecord: services.kit.appendPluginRecord, publish: (sessionId) => { published.push(sessionId); } });
  services.sessionCall ??= createSessionCall({ llm: services.llm, kit: services.kit, monitor: services.monitor, carrier: services.carrier });
  return { services, seal: createInnerSeal(services), monitor: services.monitor, published };
}

// One pre-step of `session`'s agent through `seal`, whose `next()` answers `decision`; answers the seal's decision and the times `next` ran.
async function preStep(seal, session, { signal = new AbortController().signal, decision = NEXT_DECISION, selection = SELECTION } = {}) {
  let nextCalls = 0;
  const next = async () => { nextCalls += 1; return decision; };
  const answer = await seal({ agent: { id: session.id, session }, messages: [], turn: 2, step: 1, signal, modelSelection: selection }, next);
  return { answer, nextCalls };
}

// One pre-step expected to end the turn: answers the value it rejected with and the times `next` ran.
async function failingPreStep(seal, session, { signal = new AbortController().signal, selection = SELECTION } = {}) {
  let nextCalls = 0;
  const next = async () => { nextCalls += 1; return NEXT_DECISION; };
  const error = await seal({ agent: { id: session.id, session }, messages: [], turn: 2, step: 1, signal, modelSelection: selection }, next).then(
    () => assert.fail('the pre-step answered'),
    thrown => thrown,
  );
  return { error, nextCalls };
}

const appendedSince = (session, seq) => session.snapshotEvents().slice(seq);
const typesSince = (session, seq) => appendedSince(session, seq).map(event => event.type);

// The facts of one attempt in log order: the attempt record, the call record and, by how it ended, the prune and the carrier or the end record.
const SEALED = [INNER_ATTEMPT_RECORD_TYPE, INNER_CALL_RECORD_TYPE, 'compaction/prune', 'user/message'];
const FAILED = [INNER_ATTEMPT_RECORD_TYPE, INNER_CALL_RECORD_TYPE, INNER_END_RECORD_TYPE];
// The facts of one attempt that only summarized a paused range: the attempt record, the call record and the end record, with no prune and no carrier.
const SUMMARIZED = FAILED;

test('a range of INNER_QUOTE.minSteps counted steps seals before the step: the attempt record opens it, then the call record, the prune and the carrier replace are appended, those three adjacent and in that order, the step entered with next()\'s own decision', { skip }, async () => {
  const system = systemMessage();
  const { events, request, replies } = turnOf();
  const { session, seqOf } = sessionOver([system, ...events]);
  const before = session.seq;
  const range = afterPrefix(session);
  const { services, seal } = sealOver(session);

  const { answer, nextCalls } = await preStep(seal, session);

  assert.equal(answer, NEXT_DECISION, 'the decision next() answers is returned as it is');
  assert.equal(nextCalls, 1);
  const appended = appendedSince(session, before);
  assert.deepEqual(appended.map(event => event.type), SEALED);
  const [attempt, record, prune, carrier] = appended;
  assert.deepEqual(appended.map(event => event.seq), [before, before + 1, before + 2, before + 3], 'the attempt record opens the stretch and the three appends follow it adjacent');
  assert.equal(record.data.purpose, 'inner-compaction');
  assert.deepEqual(record.data.range, range);
  assert.equal(record.data.attempt, attempt.seq, 'the call record names the attempt record');
  assert.deepEqual(prune.data, {
    shadowedRange: { start: range[0], end: range.at(-1) }, shadowedSeqs: range,
    shadowedTokenCount: range.length * ELIGIBLE_NODE.heuristicTokens,
  });
  assert.deepEqual(carrier.surfaceOp, { op: 'replace', startSeq: range[0], endSeq: range.at(-1) });
  assert.deepEqual([...carrier.sourceEventSeqs].sort((a, b) => a - b), [...range, record.seq, prune.seq].sort((a, b) => a - b), 'the carrier cites the call record, not the attempt record');
  assert.deepEqual(session.surface.nodes, [seqOf(system), seqOf(request), carrier.seq], 'the carrier stands for the whole range, after the initial prefix');
  const source = carrier.data.source;
  assert.equal(source.kind, INNER_SEAL_KIND);
  assert.deepEqual(source.slots.map(slot => slot.seqs), replies.map(reply => [seqOf(reply)]));
  assert.deepEqual(source.slots.map(slot => slot.text), source.slots.map((_, index) => `summary ${index + 1}`));
  assert.deepEqual(carrier.data.content, renderCarrier(source, CARRIER_TABLE), 'the body is the source rendered');
  assert.equal(services.llm.calls.length, 1);
});

// One turn that ends on its answer: each step before the last reads a file and its result, and the last step is a text reply with no call, the node a finished turn leaves last on the surface. `replies.at(-1)` is that answer.
function answeredTurnOf({ steps = INNER_QUOTE.minSteps + 1, ...options } = {}) {
  return turnOf({ ...options, steps, toolSteps: Array.from({ length: steps - 1 }, (_, at) => at + 1), open: false });
}
// The characters of the request text of events that carry text and calls, as `turnOf` writes its replies and results.
const requestCharsOf = events => events.reduce((sum, event) => sum + event.data.message.content
  .reduce((total, block) => total + (block.type === 'tool-call' ? block.name.length + block.arguments.length : block.text.length), 0), 0);
// The slots a `turnOf` turn with a tool call in each of its steps up to `through` makes: the step's reply and its result, then the replies after it alone.
const slotSeqsOf = ({ events, replies }, through, seqOf) => replies.map((reply, index) => [
  seqOf(reply), ...events.filter(event => event.type === 'tool/result' && event.data.step === index + 1).map(seqOf),
]).slice(0, through);

test('a seal on the first step of a new turn leaves the previous turn\'s final answer on the surface behind the carrier: it is no slot, no shadowed node, no source the carrier cites and no part of the replace, which ends at the node before it', { skip }, async () => {
  const system = systemMessage();
  const turn = answeredTurnOf();
  const { events, request, replies } = turn;
  const answer = replies.at(-1);
  const { session, seqOf } = sessionOver([system, ...events]);
  const before = session.seq;
  const sealRange = afterPrefix(session).slice(0, -1);
  assert.equal(seqOf(answer), afterPrefix(session).at(-1), 'the answer is the last node');
  const frozen = structuredClone(session.snapshotEvents().find(event => event.seq === seqOf(answer)));
  const { services, seal } = sealOver(session);

  const { answer: decision, nextCalls } = await preStep(seal, session);

  assert.equal(decision, NEXT_DECISION);
  assert.equal(nextCalls, 1);
  const appended = appendedSince(session, before);
  assert.deepEqual(appended.map(event => event.type), SEALED);
  const [attempt, record, prune, carrier] = appended;
  assert.deepEqual(attempt.data.range, { first: sealRange[0], last: sealRange.at(-1), count: sealRange.length });
  assert.deepEqual(record.data.range, sealRange);
  assert.deepEqual(prune.data, {
    shadowedRange: { start: sealRange[0], end: sealRange.at(-1) }, shadowedSeqs: sealRange,
    shadowedTokenCount: sealRange.length * ELIGIBLE_NODE.heuristicTokens,
  });
  assert.deepEqual(carrier.surfaceOp, { op: 'replace', startSeq: sealRange[0], endSeq: sealRange.at(-1) });
  assert.deepEqual([...carrier.sourceEventSeqs].sort((a, b) => a - b), [...sealRange, record.seq, prune.seq].sort((a, b) => a - b), 'the carrier cites nothing of the answer');
  assert.deepEqual(carrier.data.source.slots.map(slot => slot.seqs), slotSeqsOf(turn, replies.length - 1, seqOf), 'every step before the answer is a slot, the answer none');
  assert.deepEqual(session.surface.nodes, [seqOf(system), seqOf(request), carrier.seq, seqOf(answer)], 'the answer stands behind the carrier');
  assert.deepEqual(session.snapshotEvents().find(event => event.seq === seqOf(answer)), frozen, 'the answer event is as it was');
  assert.equal(services.llm.calls.length, 1);
});

test('the seal\'s quote counts the steps and prices the text of the seal range alone: the left answer is in neither, and a range whose steps fall below INNER_QUOTE.minSteps without it is not quoted at all', { skip }, async () => {
  const turn = answeredTurnOf();
  const { session } = sessionOver([systemMessage(), ...turn.events], 'quoted');
  const before = session.seq;
  const { seal } = sealOver(session);
  await preStep(seal, session);
  const [{ data: { quote } }] = appendedSince(session, before);
  const sealed = turn.events.filter(event => (event.type === 'assistant/message' || event.type === 'tool/result') && event !== turn.replies.at(-1));
  assert.equal(quote.n, INNER_QUOTE.minSteps);
  assert.equal(quote.lA, requestCharsOf(sealed) / ELIGIBLE_CTP.ascii, 'the answer\'s text is not in A');

  const short = answeredTurnOf({ steps: INNER_QUOTE.minSteps });
  const { session: unsealed } = sessionOver([systemMessage(), ...short.events], 'unquoted');
  const unsealedBefore = unsealed.seq;
  let quoted = 0;
  const { services, seal: idle } = sealOver(unsealed, { cRatio: () => { quoted += 1; return RATIO; } });
  assert.equal((await preStep(idle, unsealed)).answer, NEXT_DECISION);
  assert.equal(quoted, 0, 'no quote is taken');
  assert.equal(services.llm.calls.length, 0);
  assert.equal(unsealed.seq, unsealedBefore, 'nothing is appended');
});

test('a seal of a range that ends mid-turn, on a tool result, replaces the whole range as it did', { skip }, async () => {
  const turn = turnOf({ steps: INNER_QUOTE.minSteps, toolSteps: Array.from({ length: INNER_QUOTE.minSteps }, (_, at) => at + 1), open: false });
  const { session, seqOf } = sessionOver([systemMessage(), ...turn.events], 'mid-turn');
  const before = session.seq;
  const range = afterPrefix(session);
  assert.equal(session.snapshotEvents().find(event => event.seq === range.at(-1)).type, 'tool/result');
  const { seal } = sealOver(session);

  await preStep(seal, session);

  const [attempt, record, prune, carrier] = appendedSince(session, before);
  assert.deepEqual(attempt.data.range, { first: range[0], last: range.at(-1), count: range.length });
  assert.deepEqual(record.data.range, range);
  assert.deepEqual([prune.data.shadowedRange, prune.data.shadowedSeqs], [{ start: range[0], end: range.at(-1) }, range]);
  assert.deepEqual(carrier.surfaceOp, { op: 'replace', startSeq: range[0], endSeq: range.at(-1) });
  assert.deepEqual(carrier.data.source.slots.map(slot => slot.seqs), slotSeqsOf(turn, turn.replies.length, seqOf));
  assert.deepEqual(session.surface.nodes.slice(2), [carrier.seq]);
});

test('the next seal takes the answer the last one left: it opens the next range, counts as its step and is the first slot of the carrier that replaces it', { skip }, async () => {
  const turn = answeredTurnOf();
  const answer = turn.replies.at(-1);
  const { session, seqOf } = sessionOver([systemMessage(), ...turn.events], 'next');
  const { seal } = sealOver(session);
  await preStep(seal, session);
  const first = session.surface.nodes.at(-2);
  assert.deepEqual(session.surface.nodes.slice(-2), [first, seqOf(answer)]);

  const more = turnOf({ turn: 2, steps: INNER_QUOTE.minSteps - 1, toolSteps: Array.from({ length: INNER_QUOTE.minSteps - 1 }, (_, at) => at + 1) });
  for (const event of more.events) session.append(event.type, event.data, event.surfaceOp === undefined ? undefined : { surfaceOp: event.surfaceOp });
  const second = session.seq;
  await preStep(seal, session);

  const [attempt, record, , carrier] = appendedSince(session, second);
  assert.equal(record.data.range[0], seqOf(answer), 'the left answer opens the range');
  assert.equal(attempt.data.quote.n, INNER_QUOTE.minSteps, 'its step is counted with the later turn\'s');
  assert.deepEqual(carrier.surfaceOp.startSeq, seqOf(answer));
  assert.deepEqual(carrier.data.source.slots[0].seqs, [seqOf(answer)]);
  assert.deepEqual(session.surface.nodes.slice(2), [first, carrier.seq], 'the answer and the later turn stand in the second carrier, behind the first');
});

test('a pause summarizes the range ahead of the handoff\'s start, the answer that ends it among its slots, and the seal range has no part in it', { skip }, async () => {
  const turn = turnOf({ steps: 3, open: false });
  const answer = turn.replies.at(-1);
  // The user asks for the handoff after the answer: the invocation begins it, the skeleton follows in the turn it opens.
  const asked = turnOf({ steps: 1, turn: 2, open: false });
  const slash = slashOf();
  const skeleton = skeletonExchangeOf({ turn: 2, step: 1 });
  asked.events.splice(asked.events.indexOf(asked.request), 1, ...slash);
  asked.events.splice(asked.events.indexOf(asked.replies[0]), 1, skeleton.reply, skeleton.call, skeleton.result);
  const { session, seqOf } = sessionOver([systemMessage(), ...turn.events, ...asked.events], 'paused-answer');
  const before = session.seq;
  const range = afterPrefix(session).slice(0, session.surface.nodes.indexOf(seqOf(slash[0])) - 2);
  const llm = answeringSlots();
  const { seal, reads } = countingSealOver(session, { llm });
  assert.equal(range.at(-1), seqOf(answer));

  await preStep(seal, session);

  assert.deepEqual(typesSince(session, before), SUMMARIZED);
  const [attempt, record, end] = appendedSince(session, before);
  assert.deepEqual(attempt.data.range, { first: range[0], last: range.at(-1), count: range.length });
  assert.deepEqual(record.data.range, range);
  assert.deepEqual(end.data.slots.map(slot => slot.seqs), turn.replies.map(reply => [seqOf(reply)]), 'the answer has its slot, and the handoff none');
  const sentText = llm.calls[0].messages.slice(0, -1).flatMap(message => message.content.map(block => block.text ?? '')).join('\n');
  assert.equal(/sw-handoff|skill body|the catalog/u.test(sentText), false, 'the request carries neither the user\'s gesture nor the injected instructions');
  assert.equal(end.data.verbatimSeqs.includes(seqOf(slash[0])), false, 'the gesture is no verbatim slot');
  assert.deepEqual(reads, []);
});

test('a pause whose handoff began at the first node of the source has nothing to summarize: no request, no record, and the step goes on', { skip }, async () => {
  const { events } = pausedTurnOf({ steps: 1 });
  const { session } = sessionOver([systemMessage(), ...events], 'paused-from-the-start');
  const before = session.seq;
  const llm = answeringSlots();
  const { seal } = sealOver(session, { llm });

  const { answer, nextCalls } = await preStep(seal, session);

  assert.equal(answer, NEXT_DECISION);
  assert.equal(nextCalls, 1);
  assert.equal(llm.calls.length, 0);
  assert.equal(session.seq, before, 'nothing is appended');
});

test('a pause that follows a handoff which failed and ordinary work keeps the work in its range, the failed attempt\'s own gesture and the work between standing ahead of the attempt that got the pause', { skip }, async () => {
  const first = turnOf({ steps: 1, open: false });
  const failedSlash = slashOf();
  const failed = skeletonExchangeOf({ turn: 2, step: 1, id: 'skeleton-failed', failed: true });
  const work = turnOf({ steps: 2, turn: 3, ask: 'keep working', open: false });
  const slash = slashOf();
  const fetched = skeletonExchangeOf({ turn: 4, step: 1, id: 'skeleton-ok' });
  const events = [
    systemMessage(), ...first.events,
    turnStart({ turn: 2 }), ...failedSlash, failed.reply, failed.call, failed.result, turnEnd({ turn: 2 }),
    ...work.events,
    turnStart({ turn: 4 }), ...slash, fetched.reply, fetched.call, fetched.result, turnEnd({ turn: 4 }),
  ];
  const { session, seqOf } = sessionOver(events, 'paused-after-failure');
  const llm = answeringSlots();
  const { seal } = sealOver(session, { llm });
  const before = session.seq;

  await preStep(seal, session);

  const [, record, end] = appendedSince(session, before);
  assert.equal(record.data.range.at(-1) < seqOf(slash[0]), true);
  assert.equal(record.data.range.includes(seqOf(work.request)), true, 'the user\'s request of the work between stays in the range');
  for (const reply of work.replies) assert.equal(end.data.slots.some(slot => slot.seqs.includes(seqOf(reply))), true, 'the work between the attempts is summarized');
  assert.equal(record.data.range.includes(seqOf(slash[0])), false, 'the attempt that got the pause is not');
});

test('a pause\'s range stops at the start of a manual handoff however it began: the user\'s invocation of the skill and the model\'s call of it, and at the entry of an auto one', { skip }, async () => {
  const build = (begin) => {
    const turn = turnOf({ steps: 3, open: false });
    const handoff = [];
    const exchange = skeletonExchangeOf({ turn: 2, step: begin === 'call' ? 2 : 1 });
    if (begin === 'auto') handoff.push(userMessage({ text: 'handoff entry', kind: AUTO_HANDOFF_KIND }));
    if (begin === 'slash' || begin === 'mixed') handoff.push(...slashOf({ mixed: begin === 'mixed' }));
    let start = begin === 'mixed' ? handoff[2] : handoff[0];
    if (begin === 'call') {
      const load = assistantMessage({ text: 'loading', toolCalls: [{ id: 'skill-1', name: 'skill', arguments: '{"name":"sw-handoff"}' }], turn: 2, step: 1 });
      const logged = toolCall({ callId: 'skill-1', name: 'skill', arguments: '{"name":"sw-handoff"}', turn: 2, step: 1 });
      handoff.push(load, logged, { ...toolResult({ callId: 'skill-1', text: 'skill body', turn: 2, step: 1 }), sourceEventSeqs: [logged.seq] });
      start = load;
    }
    handoff.push(exchange.reply, exchange.call, exchange.result);
    return { turn, start, events: [turnStart({ turn: 2 }), ...handoff, turnEnd({ turn: 2 })] };
  };
  for (const begin of ['auto', 'slash', 'mixed', 'call']) {
    const { turn, start, events } = build(begin);
    const { session, seqOf } = sessionOver([systemMessage(), ...turn.events, ...events], `paused-${begin}`);
    const llm = answeringSlots();
    const { seal } = sealOver(session, { llm });
    const before = session.seq;

    await preStep(seal, session);

    const [, record] = appendedSince(session, before);
    // A gesture inside the user's own words is the task's: its message and the injection beside it stay, and the handoff begins at the instructions.
    assert.deepEqual(record.data.range, afterPrefix(session).slice(0, begin === 'mixed' ? 5 : 3), `${begin}: the three replies and nothing of the handoff`);
    assert.ok(seqOf(start) > record.data.range.at(-1));
  }
});

test('the reminders the log has not taken are recorded at the start of the step, ahead of the gate, whether the quote asks it before its summary or the downstream listeners have let the step in', { skip }, async () => {
  const turn = answeredTurnOf();
  const asked = [];
  const options = () => ({ gate: async () => { asked.push('gate'); return null; }, recordReminders: () => { asked.push('record'); } });
  const inner = sessionOver([systemMessage(), ...turn.events], 'record-ahead-of-quote').session;
  await preStep(sealOver(inner, { ...options(), llm: answeringSlots() }).seal, inner);
  assert.deepEqual(asked.slice(0, 2), ['record', 'gate'], 'under the mode');

  asked.length = 0;
  const plain = sessionOver([systemMessage(), ...turn.events], 'record-ahead-of-gate').session;
  await preStep(sealOver(plain, { ...options(), readMode: () => ({ mode: 'off', locked: false }) }).seal, plain);
  assert.deepEqual(asked, ['record', 'gate'], 'outside the mode');
});

test('the seal follows its quote: a range the quote finds worth sealing seals with that quote and the kappa it was compared with on its attempt record, one it does not permits the step with no summary and nothing appended, and below the minimum no quote is taken', { skip }, async () => {
  const eligibleTurn = turnOf();
  const eligible = sessionOver([systemMessage(), ...eligibleTurn.events], 'eligible').session;
  const before = eligible.seq;
  const { seal } = sealOver(eligible);
  await preStep(seal, eligible);
  const [attempt] = appendedSince(eligible, before);
  assert.deepEqual(typesSince(eligible, before), SEALED);
  const { quote } = attempt.data;
  assert.deepEqual(
    [quote.trigger, quote.arm, quote.n, quote.lA, quote.bEst, quote.cEst, quote.cRatio, quote.fee],
    ['quote', 'right', INNER_QUOTE.minSteps, charsOf(eligibleTurn.replies) / ELIGIBLE_CTP.ascii, 0, INNER_QUOTE.cPerStep * INNER_QUOTE.minSteps, RATIO, INNER_QUOTE.fee],
  );
  // The preset's kappa at n 8 and ratio 30, the research record's expression evaluated apart from the module; the right arm passes with no regard for q.
  assert.ok(Math.abs(quote.kappa - 1.0994084552089021) < 1e-12, `kappa ${quote.kappa}`);

  const rejected = sessionOver([systemMessage(), ...turnOf().events], 'rejected').session;
  const rejectedBefore = rejected.seq;
  const llm = answeringSlots();
  const { seal: declining } = sealOver(rejected, { ctpOf: () => SMALL_CTP, llm });
  const { answer, nextCalls } = await preStep(declining, rejected);
  assert.equal(answer, NEXT_DECISION, 'the decision next() answers is returned as it is');
  assert.equal(nextCalls, 1);
  assert.equal(llm.calls.length, 0, 'no summary is requested');
  assert.equal(rejected.seq, rejectedBefore, 'nothing is appended');

  const short = sessionOver([systemMessage(), ...turnOf({ steps: INNER_QUOTE.minSteps - 1 }).events], 'short').session;
  let quoted = 0;
  const { seal: idle } = sealOver(short, { surfaceView: () => { quoted += 1; return viewHolding(); }, readUnobserved: async (...args) => { quoted += 1; return emptyRead(...args); } });
  const shortBefore = short.seq;
  assert.equal((await preStep(idle, short)).answer, NEXT_DECISION);
  assert.equal(quoted, 0, 'below the minimum nothing is read for a quote');
  assert.equal(short.seq, shortBefore);
});

// A session of `INNER_QUOTE.minSteps` steps whose range the pair prices at `lA` tokens: at ratio 40 and n 8 a `lA` of 20000 is a left quote under E2's kappa and above the kappa of W2, M2, S3 and X3, so it passes under E2 alone.
function leftQuoteAt(lA, id) {
  const { events, replies } = turnOf();
  const { session } = sessionOver([systemMessage(), ...events], id);
  return { session, ctp: { ascii: charsOf(replies) / lA, cjk: 1, version: 1 } };
}

test('the preset the settings name decides the seal: one range at one ratio seals under the most aggressive policy with that policy\'s kappa on its attempt record and is left unsealed under the balanced one with no summary and nothing appended', { skip }, async () => {
  const aggressive = leftQuoteAt(20000, 'aggressive');
  const before = aggressive.session.seq;
  const { seal } = sealOver(aggressive.session, { ctpOf: () => aggressive.ctp, cRatio: () => 40, readSettings: () => ({ preset: 'E2', fallbackModel: null }) });
  await preStep(seal, aggressive.session);
  assert.deepEqual(typesSince(aggressive.session, before), SEALED);
  const { quote } = appendedSince(aggressive.session, before)[0].data;
  assert.deepEqual([quote.preset, quote.arm, quote.trigger], ['E2', 'left', 'quote']);
  assert.ok(Math.abs(quote.kappa - 1.1456008175730845) < 1e-12, `kappa ${quote.kappa}`);

  const balanced = leftQuoteAt(20000, 'balanced');
  const llm = answeringSlots();
  const { seal: declining } = sealOver(balanced.session, { ctpOf: () => balanced.ctp, cRatio: () => 40, llm, readSettings: () => ({ preset: 'M2', fallbackModel: null }) });
  const { answer, nextCalls } = await preStep(declining, balanced.session);
  assert.equal(answer, NEXT_DECISION, 'the decision next() answers is returned as it is');
  assert.equal(nextCalls, 1);
  assert.equal(llm.calls.length, 0, 'no summary is requested');
  assert.equal(typesSince(balanced.session, balanced.session.seq).length, 0);
});

// The range of `turnOf` at n 8 and ratio 25 whose quote under E2 is the research record's worked point with no B: C 1600, S 31250, so a read of the history of 0, 140625 or 312500 puts the reference at 8, 12.5 or 18 (`test/inner-seal.quote.test.js` `READ_COST_AT_ANCHOR`); the first two seal, the third is a left quote at or above kappa. The pair's characters per token is inexact here, so a case reads the trigger and the recorded read, not the arm at the boundary.
function readPointAt(id) {
  const { events, replies } = turnOf();
  const { session } = sessionOver([systemMessage(), ...events], id);
  return { session, ctp: { ascii: charsOf(replies) / 32850, cjk: 1, version: 1 } };
}
const READ_POINT_SERVICES = ({ ctp, ...overrides }) => ({ ctpOf: () => ctp, cRatio: () => 25, readSettings: () => ({ preset: 'E2', fallbackModel: null }), ...overrides });

test('the summary call\'s read of the active history is paid in the quote by the meter\'s total pressure, not by the sum of its nodes: one range at one ratio seals at a read of zero or 140625 with the read on the attempt record and is left unsealed at 312500 with no summary and nothing appended', { skip }, async () => {
  for (const [totalTokens, seals] of [[0, true], [140625, true], [312500, false]]) {
    const { session, ctp } = readPointAt(`read-${totalTokens}`);
    const before = session.seq;
    const llm = answeringSlots();
    // The nodes' own prices sum to far more than any total here and to something else than each of them, so only the total decides.
    const meter = fakeTokenMeter({ fallback: { tokens: 1_000_000, heuristicTokens: 1 }, totalTokens });
    const { seal } = sealOver(session, READ_POINT_SERVICES({ ctp, llm, meter }));
    const { answer, nextCalls } = await preStep(seal, session);
    const why = `a read of ${totalTokens}`;
    assert.equal(answer, NEXT_DECISION, why);
    assert.equal(nextCalls, 1, why);
    if (!seals) {
      assert.equal(llm.calls.length, 0, `${why}: no summary is requested`);
      assert.equal(session.seq, before, `${why}: nothing is appended`);
      continue;
    }
    assert.deepEqual(typesSince(session, before), SEALED, why);
    const { quote } = appendedSince(session, before)[0].data;
    assert.deepEqual([quote.trigger, quote.summaryReadCost, quote.preset, quote.fee], ['quote', totalTokens, 'E2', INNER_QUOTE.fee], `${why}: the attempt keeps the read it was priced with`);
    assert.equal(quote.kappa, kappaOf(quote.n, quote.cRatio, KAPPA_PRESETS.E2), `${why}: the read leaves kappa alone`);
    assert.ok(Math.abs(quote.nRef - (250000 + totalTokens) / quote.sEst) < 1e-9, `${why}: the reference is the fixed load plus the read over the savings, the read not multiplied by the ratio`);
  }
});

test('the read is taken beside the settings and the surface cut, before the pre-step\'s first await', { skip }, async () => {
  const { session, ctp } = readPointAt('read-order');
  const order = [];
  const meter = fakeTokenMeter({ totalTokens: 0 });
  const measure = meter.measure.bind(meter);
  meter.measure = function (...args) { order.push('meter'); return measure(...args); };
  const { seal } = sealOver(session, READ_POINT_SERVICES({
    ctp, meter,
    readSettings: () => { order.push('settings'); return { preset: 'E2', fallbackModel: null }; },
    readSession: async () => { order.push('session'); return { events: session.snapshotEvents() }; },
  }));
  await preStep(seal, session);
  assert.deepEqual(order.slice(0, 3), ['settings', 'meter', 'session']);
});

test('a ratio read that throws leaves the ratio unavailable: the step is entered unsealed with one diagnostic line naming the throw, and a cancel the read threw under ends the turn as the abort before any attempt', { skip }, async (t) => {
  const declined = sessionOver([systemMessage(), ...turnOf().events], 'declined').session;
  const before = declined.seq;
  const llm = answeringSlots();
  const { seal } = sealOver(declined, { llm, cRatio: () => { throw new Error('the watcher could not answer'); } });
  let outcome;
  const lines = await stderrOf(t, async () => { outcome = await preStep(seal, declined); });
  assert.equal(outcome.answer, NEXT_DECISION, 'the decision next() answers is returned as it is');
  assert.equal(outcome.nextCalls, 1);
  assert.equal(llm.calls.length, 0, 'no summary is requested');
  assert.equal(declined.seq, before, 'nothing is appended');
  assert.equal(lines.length, 1, lines.join('\n'));
  assert.ok(lines[0].includes('the watcher could not answer'), lines[0]);

  const cancelled = sessionOver([systemMessage(), ...turnOf({ steps: LONG_STEPS, bulk: BULK }).events], 'cancelled').session;
  const cancelledBefore = cancelled.seq;
  const controller = new AbortController();
  const cause = { kind: 'user' };
  const cancelledLlm = answeringSlots();
  const { seal: aborting } = sealOver(cancelled, {
    llm: cancelledLlm,
    cRatio: () => { controller.abort(cause); throw new Error('the ratio read was aborted'); },
  });
  let failure;
  await stderrOf(t, async () => { failure = await failingPreStep(aborting, cancelled, { signal: controller.signal }); });
  assert.equal(failure.error, cause, 'the cause itself');
  assert.equal(failure.nextCalls, 0);
  assert.equal(cancelledLlm.calls.length, 0);
  assert.equal(cancelled.seq, cancelledBefore);
});

test('the quote reads the held files without recording an observation and the commit reads them again recording it: the attempt keeps the B the quote estimated while the carrier states what the commit read', { skip }, async () => {
  const { session } = sessionOver([systemMessage(), ...turnOf({ steps: LONG_STEPS, bulk: BULK }).events]);
  const before = session.seq;
  const reads = [];
  const at = (text, kind) => async (_agent, key) => {
    reads.push([kind, key]);
    return { read: { status: 'readable', text: `${text}\n`, totalLines: 1, windows: [{ offset: 1, lines: [{ number: 1, text }] }] }, displayPath: key };
  };
  const later = 'the held line as the commit reads it, rewritten after the quote and longer than before';
  const { seal } = sealOver(session, {
    surfaceView: () => viewHolding({ paths: new Map([[HELD_PATH, [1]]]) }),
    readUnobserved: at('x', 'quote'),
    readFile: at(later, 'commit'),
  });
  await preStep(seal, session);

  assert.deepEqual(reads, [['quote', HELD_PATH], ['commit', HELD_PATH]], 'one unobserved read for the quote, then the observed read of the commit');
  const [attempt, , , carrier] = appendedSince(session, before);
  assert.deepEqual(carrier.data.source.paths[0].write, [[1, later]], 'the carrier states what the commit read');
  const priced = text => pricedB([{ path: HELD_PATH, displayPath: HELD_PATH, totalLines: 1, state: 'readable', write: [[1, text]] }]);
  assert.equal(attempt.data.quote.bEst, priced('x'), 'the attempt keeps the B the quote read');
  assert.notEqual(attempt.data.quote.bEst, priced(later));
});

// Whether a tail lists a held resource as a line of its own, as the shared list writes it: a file from the session's working directory, a skill by its `skill:` key.
const listsKey = (tail, key) => {
  const { files, skills } = renderResourceList([{ key }], { cwd: '/repo' });
  return tail.split('\n').includes([...files, ...skills][0]);
};

test('the summary tail names the held files and skills the range touched, while the quote and the carrier hold every one the surface view holds', { skip }, async () => {
  const { events, replies, request } = turnOf({ steps: LONG_STEPS, bulk: BULK });
  const { session, seqOf } = sessionOver([systemMessage(), ...events]);
  const before = session.seq;
  const other = '/repo/src/other.js';
  // An effect belongs to the seq of an event: the first reply is among the events the seal replaces, the task's request is not.
  const inside = seqOf(replies[0]);
  const outside = seqOf(request);
  const readable = async (_agent, key) => ({ read: { status: 'readable', text: 'x\n', totalLines: 1, windows: [{ offset: 1, lines: [{ number: 1, text: 'x' }] }] }, displayPath: key });
  const { services, seal } = sealOver(session, {
    surfaceView: () => viewHolding({
      paths: new Map([[HELD_PATH, [1]], [other, [1]]]),
      skills: new Map([['tdd', 'TDD body'], ['grill', 'Grill body']]),
      touched: new Map([[outside, [HELD_PATH, 'skill:tdd']], [inside, [other, 'skill:grill']]]),
    }),
    readUnobserved: readable,
    readFile: readable,
  });
  await preStep(seal, session);

  const [attempt, , , carrier] = appendedSince(session, before);
  const replaced = carrier.data.source.slots.flatMap(slot => slot.seqs);
  assert.ok(replaced.includes(inside) && !replaced.includes(outside), 'the touched resources stand inside and outside the range the seal replaces');
  const tail = services.llm.calls[0].messages.at(-1).content[0].text;
  assert.deepEqual([other, 'skill:grill', HELD_PATH, 'skill:tdd'].map(key => listsKey(tail, key)), [true, true, false, false], 'the held files and skills the range touched');
  assert.deepEqual(carrier.data.source.paths.map(entry => entry.path).sort(), [other, HELD_PATH].sort(), 'the carrier holds every held file');
  assert.deepEqual(carrier.data.source.skills.map(skill => skill.name).sort(), ['grill', 'tdd'], 'and every held skill');
  const everything = {
    paths: [HELD_PATH, other].map(path => ({ path, displayPath: path, totalLines: 1, state: 'readable', write: [[1, 'x']] })),
    skills: [{ name: 'tdd', text: 'TDD body' }, { name: 'grill', text: 'Grill body' }],
  };
  assert.equal(attempt.data.quote.bEst, renderCarried(everything).length / ELIGIBLE_CTP.ascii, 'the quote prices every held file and skill');
});

test('the resources of the original result a pruner replacement in the range stands for count with the range\'s, so the file the pruned read held is named in the tail', { skip }, async () => {
  const { events } = turnOf({ steps: LONG_STEPS, bulk: BULK, toolSteps: [1] });
  const original = events.find(event => event.type === 'tool/result');
  const replacement = prunedResult(original, { text: 'pruned once' });
  const at = events.indexOf(original) + 1;
  const { session, seqOf } = sessionOver([systemMessage(), ...events.slice(0, at), replacement, ...events.slice(at)]);
  // The surface the range is taken from holds the replacement, and the original it stands for is no node of it.
  assert.ok(session.surface.nodes.includes(seqOf(replacement)) && !session.surface.nodes.includes(seqOf(original)));
  const readable = async (_agent, key) => ({ read: { status: 'readable', text: 'x\n', totalLines: 1, windows: [{ offset: 1, lines: [{ number: 1, text: 'x' }] }] }, displayPath: key });
  const { services, seal } = sealOver(session, {
    // The read's resource is touched at the original's seq, as the projection attributes it: the replacement yields no observation.
    surfaceView: () => viewHolding({
      paths: new Map([[HELD_PATH, [1]]]), skills: new Map(),
      touched: new Map([[seqOf(original), [HELD_PATH]]]),
    }),
    readUnobserved: readable,
    readFile: readable,
  });
  await preStep(seal, session);

  const tail = services.llm.calls[0].messages.at(-1).content[0].text;
  assert.equal(listsKey(tail, HELD_PATH), true);
});

test('the commit takes the view again, so a frame between the quote and the commit that changed what the surface holds is read: the commit rereads the files of the later view and the carrier states them, not the quote\'s', { skip }, async () => {
  const { session } = sessionOver([systemMessage(), ...turnOf({ steps: LONG_STEPS, bulk: BULK }).events]);
  const before = session.seq;
  const later = '/repo/src/later.js';
  const views = [viewHolding({ paths: new Map([[HELD_PATH, [1]]]) }), viewHolding({ paths: new Map([[later, [1]]]) })];
  const asked = [];
  const reads = [];
  const at = kind => async (_agent, key) => {
    reads.push([kind, key]);
    return { read: { status: 'readable', text: `${key}\n`, totalLines: 1, windows: [{ offset: 1, lines: [{ number: 1, text: key }] }] }, displayPath: key };
  };
  const { seal } = sealOver(session, {
    surfaceView: (sessionId) => { asked.push(sessionId); return views[Math.min(asked.length, views.length) - 1]; },
    readUnobserved: at('quote'),
    readFile: at('commit'),
  });

  await preStep(seal, session);

  assert.deepEqual(asked, [session.id, session.id], 'the view is taken once before the request and once at the commit');
  assert.deepEqual(reads, [['quote', HELD_PATH], ['commit', later]], 'the quote read the files it held and the commit those the surface holds by then');
  const carrier = appendedSince(session, before).at(-1);
  assert.deepEqual(carrier.data.source.paths.map(entry => entry.path), [later], 'the carrier states the later view\'s files alone');
});

// The host's real watcher table for `id` over two reads of .js files, behind a symbol port that holds its grammars back: the table has installed the log up to the point where one frame is left to feed, `inFlight()`, which waits for the grammar and so leaves the table with no view to answer until `release()`.
async function tableWithFrameToWait(id, { surfaceTrace, warmUp } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'sw-seal-table-'));
  initStore(join(dir, 'store.sqlite'));
  _resetRateLampManagerForTest();
  const files = { '/repo/src/a.js': 'export function a() { return 1; }\n', '/repo/src/b.js': 'export function b() { return 2; }\n' };
  const readOf = (path, text) => ({ name: 'read', args: { file_path: path.replace('/repo/', '') }, text: readResultText(path, [text]) });
  const log = dshCallLog([readOf('/repo/src/a.js', 'export function a() { return 1; }'), readOf('/repo/src/b.js', 'export function b() { return 2; }')]).events;
  const messages = log.flatMap((event, at) => (event.type === 'assistant/message' ? [at] : []));
  await prepareSymbolGrammars();
  const port = gatedPort();
  const readSession = async () => ({ session: {}, inheritedEventCount: 0, events: log.slice(0, messages[0] + 1) });
  // `warmUp`, when given, holds the model-name resolution of the entry back until `releaseWarm()`.
  let releaseWarm = () => {};
  const warmed = new Promise((resolve) => { releaseWarm = resolve; });
  const table = createWatcherTable({
    readSession,
    ...(surfaceTrace ? { surfaceTrace } : {}),
    ...(warmUp ? { modelNames: { warm: () => warmed, pairsOf: () => [], mapEvent: event => event } } : {}),
    compose: ({ sessionId, cwd, cacheTtl, onSurface }) => composeWatcher({
      sessionId, cwd, cacheTtl, store: getStore(), turnNotesRoot: join(dir, 'turn-notes'), readSession, symbols: port, workingTree: editableTree(files).workingTree,
      onDiagnostic: () => {}, onSurface,
    }),
  });
  table.ensure({ id, header: { cwd: '/repo' } });
  await new Promise(resolve => setImmediate(resolve));
  for (const event of log.slice(messages[0] + 1, messages[1])) table.feed(id, event);
  return {
    table,
    port,
    releaseWarm: () => releaseWarm(),
    inFlight: () => table.feed(id, log[messages[1]]),
    // The table ends its entries first, so a frame the gate held back finds its entry gone when it resumes; then the gate opens, the continuations run, and the global store and the directory go.
    dispose: async () => {
      try {
        table.disposeAll();
      } finally {
        releaseWarm();
        port.release();
        await new Promise(resolve => setImmediate(resolve));
        _resetRateLampManagerForTest();
        closeStoreGlobal();
        rmSync(dir, { recursive: true, force: true });
      }
    },
  };
}

test('over the host\'s real table, a frame waiting for a grammar leaves the seal no view before its request, so a seal and a pause\'s summary are not asked, and the step goes on', { skip }, async (t) => {
  for (const [what, { events }] of [['a seal', turnOf({ steps: LONG_STEPS, bulk: BULK })], ['a pause\'s summary', pausedTurnOf({ steps: INNER_QUOTE.minSteps + 1 })]]) {
    const id = `table-before-${what.replace(/\W+/g, '-')}`;
    const { session } = sessionOver([systemMessage(), ...events], id);
    const before = session.seq;
    const { table, inFlight, dispose } = await tableWithFrameToWait(id);
    try {
      assert.equal(table.surfaceView(id).known, true, 'precondition: the table answers a view while no frame is in flight');
      inFlight();
      assert.equal(table.surfaceView(id), null, 'precondition: the frame waits for its grammar');
      const llm = answeringSlots();
      const { seal } = sealOver(session, { llm, surfaceView: sessionId => table.surfaceView(sessionId) });

      let outcome;
      const lines = await stderrOf(t, async () => {
        outcome = await preStep(seal, session);
        const again = await preStep(seal, session);
        assert.equal(again.nextCalls, 1, `${what}: the step goes on while the view stays unreadable`);
      });

      assert.equal(outcome.nextCalls, 1, `${what}: the step goes on`);
      assert.equal(llm.calls.length, 0, `${what}: no summary is requested`);
      assert.equal(session.seq, before, `${what}: nothing is appended`);
      assert.equal(lines.filter(line => line.includes('inner_surface_unavailable')).length, 1, `${what}: ${lines.join('\n')}`);
    } finally {
      await dispose();
    }
  }
});

const TRACE_MARKER = 'SW_SURFACE_TRACE_V1';
const traceFieldsOf = line => JSON.parse(line.slice(line.indexOf(`${TRACE_MARKER} `) + TRACE_MARKER.length + 1));

test('SW_SURFACE_TRACE_V1: a seal that reads while the entry still warms its model names is told by the lines around the unreadable one, the entry created before it and live after it; with the switch off the unreadable line stands alone', { skip }, async (t) => {
  const id = 'table-warming';
  const { session } = sessionOver([systemMessage(), ...turnOf({ steps: LONG_STEPS, bulk: BULK }).events], id);
  const run = async (surfaceTrace) => {
    let rig;
    try {
      let states;
      const lines = await stderrOf(t, async () => {
        rig = await tableWithFrameToWait(id, { surfaceTrace, warmUp: true });
        await new Promise(resolve => setImmediate(resolve));
        const { table } = rig;
        assert.ok(table.eventFacts(id) !== null, 'precondition: the index is ready');
        states = [table.get(id).state];
        const { seal } = sealOver(session, { surfaceView: sessionId => table.surfaceView(sessionId) });
        await preStep(seal, session);
        rig.releaseWarm();
        await new Promise(resolve => setImmediate(resolve));
        states.push(table.get(id).state);
      });
      assert.deepEqual(states, ['bootstrapping', 'live']);
      return lines;
    } finally {
      await rig?.dispose();
    }
  };
  const off = await run(false);
  assert.equal(off.length, 1, off.join('\n'));
  assert.ok(off[0].includes('inner_surface_unavailable'));
  const on = await run(true);
  assert.equal(on.length, 3, on.join('\n'));
  const [created, unavailable, live] = on;
  assert.equal(unavailable, off[0], 'the unreadable line is the same with the switch on');
  assert.ok(created.startsWith(`${id} [dsh-host] surface_trace: ${TRACE_MARKER} `), created);
  assert.ok(live.startsWith(`${id} [dsh-host] surface_trace: ${TRACE_MARKER} `), live);
  const [createdFields, liveFields] = [created, live].map(traceFieldsOf);
  assert.deepEqual({ ...createdFields, ts: typeof createdFields.ts }, { id, event: 'entry-created', ts: 'number' });
  assert.deepEqual(Object.keys(liveFields), ['id', 'event', 'from', 'createdAt', 'sourceReadyAt', 'ts']);
  assert.equal(liveFields.event, 'entry-live');
  assert.equal(liveFields.from, 'bootstrapping');
  assert.ok(liveFields.createdAt <= liveFields.sourceReadyAt && liveFields.sourceReadyAt <= liveFields.ts, JSON.stringify(liveFields));
  assert.equal(liveFields.createdAt, createdFields.ts);
});

test('a session\'s unreadable surface view is reported once for as long as it stays unreadable: a check that reads a view lets the next unreadable one report again, and another session\'s period is its own', { skip }, async (t) => {
  const [a, b] = ['latch-a', 'latch-b'].map(id => sessionOver([systemMessage(), ...turnOf().events], id).session);
  const byId = { 'latch-a': a, 'latch-b': b };
  const views = { 'latch-a': null, 'latch-b': null };
  const { seal } = sealOver(a, {
    eventFacts: id => new Map(byId[id].snapshotEvents().map(event => [event.seq, eventFactOf(event)])),
    readSession: async id => ({ events: byId[id].snapshotEvents() }),
    surfaceView: id => views[id],
  });
  const reported = lines => lines.filter(line => line.includes('inner_surface_unavailable'));
  const cancelled = () => { const controller = new AbortController(); controller.abort(new Error('cancelled')); return controller.signal; };

  const owners = async body => { const lines = await stderrOf(t, body); return reported(lines).map(line => line.split(' ')[0]); };

  assert.deepEqual(await owners(async () => {
    await preStep(seal, a);
    await preStep(seal, a);
    await preStep(seal, b);
    await preStep(seal, b);
  }), ['latch-a', 'latch-b'], 'one line each for two unreadable checks in a row');
  // A check that reads a view ends the period; the cancel ends its step before any request.
  views['latch-a'] = viewHolding();
  assert.deepEqual(await owners(() => failingPreStep(seal, a, { signal: cancelled() })), [], 'a readable check reports nothing');
  views['latch-a'] = null;
  assert.deepEqual(await owners(async () => {
    await preStep(seal, a);
    await preStep(seal, b);
  }), ['latch-a'], 'a readable check between two unreadable ones gives a new line, and b\'s period went on');
});

test('over the host\'s real table, a frame that starts waiting for a grammar after the request leaves the commit no view: the attempt ends failed with no prune and no carrier', { skip }, async () => {
  const id = 'table-at-commit';
  const { session } = sessionOver([systemMessage(), ...turnOf({ steps: LONG_STEPS, bulk: BULK }).events], id);
  const before = session.seq;
  const nodes = [...session.surface.nodes];
  const { table, inFlight, dispose } = await tableWithFrameToWait(id);
  try {
    const llm = answeringSlots();
    const request = llm.stream.bind(llm);
    llm.stream = (options) => { inFlight(); return request(options); };
    const { seal } = sealOver(session, { llm, surfaceView: sessionId => table.surfaceView(sessionId) });

    const { error, nextCalls } = await failingPreStep(seal, session);

    assert.match(error.message, /surface view of the session could not be read at the commit/);
    assert.equal(nextCalls, 0);
    assert.equal(llm.calls.length, 1, 'the request was made on the view the table answered before it');
    assert.deepEqual(typesSince(session, before), FAILED);
    assert.deepEqual(session.surface.nodes, nodes, 'nothing is replaced');
  } finally {
    await dispose();
  }
});

test('the summary call is given the slice the seal froze: its tail rows name each step by the text and calls of the events readSession answered, a failed call as error, and the attempt record and the call record show that same tail, while the commit binds the summaries to the slots\' seqs as before', { skip }, async () => {
  const system = systemMessage();
  const { events, replies } = turnOf({ toolSteps: [2, 5] });
  const failed = events.find(event => event.type === 'tool/result' && event.data.message.toolCallId === 'call-1-5');
  failed.data.message.isError = true;
  const { session, seqOf } = sessionOver([system, ...events]);
  const before = session.seq;
  // What the slice holds is what the tail shows: the third reply reads differently in the frozen copy than in the live log.
  const live = session.snapshotEvents();
  const frozen = live.map(event => (event === live[seqOf(replies[2])]
    ? { ...event, data: { ...event.data, message: { ...event.data.message, content: [{ type: 'text', text: 'frozen reply 1.3' }] } } }
    : event));
  const { services, seal } = sealOver(session, { readSession: async () => ({ events: frozen }) });

  await preStep(seal, session);

  const [attempt, record, , carrier] = appendedSince(session, before);
  const sent = services.llm.calls[0].messages.at(-1);
  const rows = [];
  for (let step = 1; step <= INNER_QUOTE.minSteps; step += 1) {
    rows.push(`[${step}] assistant step`, `  text: "${step === 3 ? 'frozen reply 1.3' : `reply 1.${step}`}"`);
    if (step === 2) rows.push('  call call-1-2 read → ok');
    if (step === 5) rows.push('  call call-1-5 read → error');
  }
  assert.deepEqual(sent.content[0].text.split('\n').filter(line => /^(\[\d+\] |  text: |  call )/u.test(line)), rows);
  assert.deepEqual(attempt.data.request.messages.tail, sent);
  assert.deepEqual(record.data.input.tail, sent);
  assert.deepEqual(carrier.data.source.slots.map(slot => slot.seqs), replies.map((reply, index) => (
    [seqOf(reply), ...(index === 1 ? [seqOf(events.find(event => event.type === 'tool/result' && event.data.message.toolCallId === 'call-1-2'))] : []),
      ...(index === 4 ? [seqOf(failed)] : [])]
  )));
  assert.deepEqual(carrier.data.source.slots.map(slot => slot.text), rows.filter(row => /^\[/u.test(row)).map((_, index) => `summary ${index + 1}`));
});

test('the prune counts the shadowed range at the meter\'s heuristic estimate, not at its route price, and counts no node outside the range, while the quote of the same range is priced under the session\'s pair and reads no meter price', { skip }, async () => {
  const system = systemMessage();
  // The padded range quotes as worth sealing under the default pair.
  const { events, request, replies } = turnOf({ steps: LONG_STEPS, bulk: BULK });
  const { session, seqOf } = sessionOver([system, ...events]);
  const range = afterPrefix(session);
  const heuristic = seq => 3 + (seq % 5);
  const prices = Object.fromEntries(range.map(seq => [seq, { tokens: 1000 + seq, heuristicTokens: heuristic(seq) }]));
  prices[seqOf(system)] = { tokens: 7000, heuristicTokens: 900 };
  prices[seqOf(request)] = { tokens: 6000, heuristicTokens: 800 };
  const before = session.seq;
  const { seal } = sealOver(session, { meter: fakeTokenMeter({ prices }) });

  await preStep(seal, session);

  const prune = appendedSince(session, before).find(event => event.type === 'compaction/prune');
  assert.equal(prune.data.shadowedTokenCount, range.reduce((sum, seq) => sum + heuristic(seq), 0));
  const { quote } = appendedSince(session, before)[0].data;
  assert.equal(quote.lA, charsOf(replies) / ELIGIBLE_CTP.ascii, 'L_A is the range\'s text under the pair, not the meter\'s prices');
  assert.notEqual(quote.lA, prune.data.shadowedTokenCount);
});

const LATER_TOOLS = [{ name: 'write', description: 'Write a file.', parameters: { type: 'object', properties: {} } }];
const headerData = (tools, reason = 'change') => ({
  header: { config: { provider: 'deepseek', model: 'deepseek-v4-pro' }, ...(tools === undefined ? {} : { tools }) }, reason,
});

// DSH's own pairing checks still read `Session.eventAt`, so a case that takes it away from the session leaves them out; its range holds no tool call.
const withoutPairing = () => kitOf({ toolPairingBalancedBefore: () => true, toolPairingBalancedAfter: () => true });

// The call record the seal appended on one pre-step of `session`, and the options of the one summary call it made.
async function sealedRecord(session, overrides = {}) {
  const before = session.seq;
  const llm = answeringSlots();
  const { seal } = sealOver(session, { llm, ...overrides });
  await preStep(seal, session);
  return { record: appendedSince(session, before).find(event => event.type === INNER_CALL_RECORD_TYPE), call: llm.calls[0] };
}

test('the call record names the request header the summary call sent, found in the live source index when the call is prepared: a header appended after the slice was captured, with Session.eventAt unavailable', { skip }, async () => {
  const { session } = sessionOver([systemMessage(), ...turnOf().events]);
  withoutEventAt(session);
  const earlier = session.snapshotEvents().find(event => event.type === 'request/header');
  // The index the host's feed keeps: it takes each committed event as it commits.
  const index = new Map(session.snapshotEvents().map(event => [event.seq, eventFactOf(event)]));
  let later;

  const { record, call } = await sealedRecord(session, {
    kit: withoutPairing(),
    eventFacts: () => index,
    readSession: async () => {
      const slice = session.snapshotEvents();
      later = session.append('request/header', headerData(LATER_TOOLS));
      index.set(later.seq, eventFactOf(later));
      return { events: slice };
    },
  });

  assert.ok(later.seq > earlier.seq);
  assert.equal(record.data.input.headerSeq, later.seq, 'the header of the request, not the one the slice held');
  assert.equal(record.data.input.throughSeq, later.seq, 'the cut is the log at the call, header included');
  assert.deepEqual(call.tools, LATER_TOOLS, 'the call sent the later header\'s tools');
});

// The stderr lines written while `body` runs.
async function stderrOf(t, body) {
  const lines = [];
  t.mock.method(console, 'error', (...args) => { lines.push(args.map(String).join(' ')); });
  await body();
  t.mock.restoreAll();
  return lines;
}

test('an unready source index or an unreadable handoff view permits the next step without sealing: a mode-on session past INNER_QUOTE.minSteps reads no slice, requests no summary and appends nothing', { skip }, async () => {
  for (const unready of [{ eventFacts: () => null }, { handoffView: () => null }]) {
    const { session } = sessionOver([systemMessage(), ...turnOf().events]);
    const llm = answeringSlots();
    let reads = 0;
    const { seal } = sealOver(session, { ...unready, readSession: async () => { reads += 1; return { events: session.snapshotEvents() }; }, llm });
    const before = session.seq;

    const { answer, nextCalls } = await preStep(seal, session);

    assert.equal(answer, NEXT_DECISION, 'the decision next() answers is returned as it is');
    assert.equal(nextCalls, 1);
    assert.equal(reads, 0, 'no slice is read');
    assert.equal(llm.calls.length, 0, 'no summary is requested');
    assert.equal(session.seq, before, 'nothing is appended');
  }
});

test('each request of a seal asks the same thing and states its own point: the history, tail, tools, tool history and selection of the first request go again unchanged, no new quote or read is taken, and each call record cuts the log where its own request was prepared', { skip }, async () => {
  const { session } = sessionOver([systemMessage(), ...turnOf({ steps: LONG_STEPS, bulk: BULK }).events]);
  const before = session.seq;
  const range = afterPrefix(session);
  const header = session.snapshotEvents().find(event => event.type === 'request/header');
  const reads = { held: 0, unobserved: 0, state: 0, ratio: 0, pair: 0, committed: 0 };
  const answering = answeringSlots();
  const llm = sequencedLlm(wrongFormat, wrongFormat, answering.stream);
  const signal = new AbortController().signal;
  const { seal } = sealOver(session, {
    llm,
    surfaceView: () => { reads.held += 1; return viewHolding(); },
    readUnobserved: async (...args) => { reads.unobserved += 1; return emptyRead(...args); },
    readFile: async (...args) => { reads.committed += 1; return emptyRead(...args); },
    readState: () => { reads.state += 1; return { asOfSeq: 0, items: {} }; },
    cRatio: () => { reads.ratio += 1; return RATIO; },
    ctpOf: () => { reads.pair += 1; return ELIGIBLE_CTP; },
  });

  await preStep(seal, session, { signal });

  assert.equal(llm.calls.length, 3);
  const [first, ...later] = llm.calls;
  for (const options of later) {
    assert.deepEqual(options.messages, first.messages, 'the history and the tail are the first request\'s, whole');
    assert.deepEqual({ ...options, messages: undefined, signal: undefined }, { ...first, messages: undefined, signal: undefined });
  }
  assert.deepEqual(first.tools, TOOLS);
  assert.deepEqual({ held: reads.held, unobserved: reads.unobserved, state: reads.state, ratio: reads.ratio, pair: reads.pair }, { held: 2, unobserved: 0, state: 1, ratio: 1, pair: 1 }, 'the view is read ahead of the first request and again at the commit, the ratio and the pair once and the state at the commit alone, none of it again for a request');
  assert.equal(reads.committed, 0, 'no held path, so the commit read none');

  const appended = appendedSince(session, before);
  const attempts = appended.filter(event => event.type === INNER_ATTEMPT_RECORD_TYPE);
  const calls = appended.filter(event => event.type === INNER_CALL_RECORD_TYPE);
  assert.equal(attempts.length, 3);
  assert.equal(calls.length, 3);
  calls.forEach((record, at) => {
    assert.equal(record.data.input.throughSeq, attempts[at].seq - 1, `request ${at + 1}: the cut is the log before its own attempt record`);
    assert.equal(record.data.input.headerSeq, header.seq, `request ${at + 1}: the header it sent`);
    assert.deepEqual(record.data.input.tail, first.messages.at(-1), `request ${at + 1}: the same tail`);
    assert.deepEqual(record.data.range, range, `request ${at + 1}: the same range`);
    assert.deepEqual(record.data.selection, SELECTION);
  });
  assert.ok(calls[0].data.input.throughSeq < calls[1].data.input.throughSeq && calls[1].data.input.throughSeq < calls[2].data.input.throughSeq, 'each cut follows the records of the request before');
  assert.deepEqual(attempts.map(attempt => attempt.data.quote), [attempts[0].data.quote, attempts[0].data.quote, attempts[0].data.quote], 'every attempt keeps the one quote the seal took');
  assert.deepEqual(attempts.map(attempt => attempt.data.range), Array(3).fill(attempts[0].data.range));
  assert.deepEqual(attempts.map(attempt => ({ ...attempt.data.request, throughSeq: null })), Array(3).fill({ ...attempts[0].data.request, throughSeq: null }));
  assert.deepEqual(attempts.map(attempt => attempt.data.request.throughSeq), calls.map(record => record.data.input.throughSeq), 'the attempt record shows the cut its call record names');
});

test('the failed requests leave facts and no live entry, and the seal still commits once: one prune and one carrier citing the request that answered, a single downstream entry, and at most the current attempt live while a request is out', { skip }, async () => {
  const system = systemMessage();
  const { events, request } = turnOf();
  const { session, seqOf } = sessionOver([system, ...events]);
  const before = session.seq;
  const range = afterPrefix(session);
  const answering = answeringSlots();
  let rig;
  const liveAtRequest = [];
  const base = sequencedLlm(wrongFormat, wrongFormat, answering.stream);
  const llm = { calls: base.calls, stream(options) { liveAtRequest.push(rig.monitor.live(session.id).map(entry => entry.attempt)); return base.stream(options); } };
  rig = sealOver(session, { llm });

  const { answer, nextCalls } = await preStep(rig.seal, session);

  assert.equal(answer, NEXT_DECISION);
  assert.equal(nextCalls, 1, 'the step is entered once');
  const appended = appendedSince(session, before);
  const attempts = appended.filter(event => event.type === INNER_ATTEMPT_RECORD_TYPE);
  assert.deepEqual(liveAtRequest, attempts.map(attempt => [attempt.seq]), 'each request is the one live attempt, the failed ones already closed');
  assert.deepEqual(rig.monitor.live(session.id), []);
  assert.equal(appended.filter(event => event.type === 'compaction/prune').length, 1);
  const carriers = appended.filter(event => event.type === 'user/message');
  assert.equal(carriers.length, 1);
  const [prune] = appended.filter(event => event.type === 'compaction/prune');
  const calls = appended.filter(event => event.type === INNER_CALL_RECORD_TYPE);
  assert.deepEqual([...carriers[0].sourceEventSeqs].sort((a, b) => a - b), [...range, calls[2].seq, prune.seq].sort((a, b) => a - b), 'the failed calls are cited by no carrier');
  assert.deepEqual(session.surface.nodes, [seqOf(system), seqOf(request), carriers[0].seq], 'the carrier stands for the whole range');
  assert.deepEqual(rig.published.filter(id => id !== session.id), [], 'every change published is the session\'s');
  assert.equal(calls.length, 3, 'every consumed call is recorded, once');
});

test('the facts of a seal that asked again read as the failed attempts beside the committed one: each attempt row its own reason and its own call, the carrier belonging to the request that answered', { skip }, async () => {
  const { session } = sessionOver([systemMessage(), ...turnOf().events]);
  const before = session.seq;
  const llm = sequencedLlm(wrongFormat, wrongFormat, answeringSlots().stream);
  const { seal, monitor } = sealOver(session, { llm });

  await preStep(seal, session);

  const appended = appendedSince(session, before);
  const attempts = appended.filter(event => event.type === INNER_ATTEMPT_RECORD_TYPE);
  const ends = appended.filter(event => event.type === INNER_END_RECORD_TYPE);
  const rows = rowsAfter(session, monitor.live(session.id));
  assert.deepEqual(Object.fromEntries(rows.map(row => [row.id, row.status])), { [attempts[0].seq]: 'failed', [attempts[1].seq]: 'failed', [attempts[2].seq]: 'committed' });
  const byId = new Map(rows.map(row => [row.id, row]));
  assert.deepEqual([0, 1].map(at => byId.get(attempts[at].seq).reason), [ends[0].data.reason, ends[1].data.reason]);
  assert.deepEqual(attempts.map(attempt => byId.get(attempt.seq).call.state), ['received', 'received', 'received']);
  assert.deepEqual(attempts.map(attempt => byId.get(attempt.seq).call.finish), ['stop', 'stop', 'stop']);
  assert.equal(byId.get(attempts[2].seq).slots, INNER_QUOTE.minSteps);
  assert.equal(byId.get(attempts[0].seq).slots, null, 'a failed attempt has no carrier and so no slots');
});

test('a cancel is never followed by another request: one that arrives while a format failure is closed ends the turn as the abort with that attempt failed, and one that the reply met first ends its attempt as cancelled, the call recorded', { skip }, async () => {
  const cause = { kind: 'disposed' };

  const between = sessionOver([systemMessage(), ...turnOf().events], 'between');
  const betweenBefore = between.session.seq;
  const controller = new AbortController();
  const llm = sequencedLlm(wrongFormat, answeringSlots().stream);
  const kit = kitOf();
  // The published change that follows the failed attempt's end is the first one with no entry live and one request made.
  const monitor = createInnerMonitor({ appendPluginRecord: kit.appendPluginRecord, publish: () => { if (llm.calls.length === 1 && monitor.live(between.session.id).length === 0) controller.abort(cause); } });
  const { seal } = sealOver(between.session, { llm, kit, monitor });
  const { error, nextCalls } = await failingPreStep(seal, between.session, { signal: controller.signal });
  assert.equal(error, cause, 'the cause itself');
  assert.equal(nextCalls, 0);
  assert.equal(llm.calls.length, 1, 'no request after the abort');
  const appended = appendedSince(between.session, betweenBefore);
  assert.deepEqual(appended.map(event => event.type), FAILED, 'no second attempt is begun');
  assert.deepEqual(appended[2].data, { v: 1, attempt: appended[0].seq, outcome: 'failed', reason: appended[2].data.reason });
  assert.match(appended[2].data.reason, /the summary text is not a JSON object/);
  assert.deepEqual(monitor.live(between.session.id), []);

  const during = sessionOver([systemMessage(), ...turnOf().events], 'during');
  const duringBefore = during.session.seq;
  const stopped = new AbortController();
  const duringLlm = recordingLlm(() => (async function* () {
    yield { type: 'block-start', index: 0, blockType: 'text' };
    stopped.abort(cause);
    yield* wrongFormat();
  })());
  const { seal: interrupted, monitor: duringMonitor } = sealOver(during.session, { llm: duringLlm });
  const outcome = await failingPreStep(interrupted, during.session, { signal: stopped.signal });
  assert.equal(outcome.error, cause, 'the cause itself');
  assert.equal(duringLlm.calls.length, 1, 'no request after the abort');
  const duringAppended = appendedSince(during.session, duringBefore);
  assert.deepEqual(duringAppended.map(event => event.type), FAILED);
  assert.deepEqual(duringAppended[2].data, { v: 1, attempt: duringAppended[0].seq, outcome: 'cancelled', reason: 'disposed' });
  assert.deepEqual(duringMonitor.live(during.session.id), []);
});

test('a model filtered on both of its requests hands the summary to the backup model of the settings, whose reply commits the carrier: three requests, the third on the backup', { skip }, async () => {
  const { session } = sessionOver([systemMessage(), ...turnOf().events]);
  const before = session.seq;
  const llm = sequencedLlm(filtered, filtered, answeringSlots().stream);
  const { seal, monitor } = sealOver(session, { llm, settings: { fallbackModel: FALLBACK } });

  const { nextCalls } = await preStep(seal, session);

  assert.equal(nextCalls, 1);
  assert.deepEqual(llm.calls.map(routeOf), [SELECTION, SELECTION, FALLBACK_ROUTE]);
  const appended = appendedSince(session, before);
  assert.deepEqual(appended.map(event => event.type), [...FAILED, ...FAILED, ...SEALED]);
  const calls = appended.filter(event => event.type === INNER_CALL_RECORD_TYPE);
  assert.deepEqual(calls.map(event => event.data.selection), [SELECTION, SELECTION, FALLBACK], 'each call record keeps the route its own request took');
  assert.deepEqual(monitor.live(session.id), []);
});

test('a reply that answered in the format is never asked again whatever fails after it: a held file that cannot be read, a range whose surface changed, unbalanced tool pairing, a carrier that cannot be assembled and a commit append that throws each end the attempt failed after the one request', { skip }, async () => {
  const refused = new Error('the prune was refused');
  const cases = [
    ['a held file that cannot be read', {}, { surfaceView: () => viewHolding({ paths: new Map([[HELD_PATH, [1]]]) }), readFile: async () => { throw new Error('the file is gone'); } }, /the file is gone/],
    ['a range whose surface changed', {
      during: (session) => {
        const result = session.snapshotEvents().find(event => event.type === 'tool/result');
        session.append('tool/result', { ...result.data, message: { ...result.data.message, content: [{ type: 'text', text: 'pruned' }] } },
          { surfaceOp: { op: 'replace', startSeq: result.seq, endSeq: result.seq }, sourceEventSeqs: [result.seq] });
      },
    }, {}, /surface nodes changed/],
    ['unbalanced tool pairing', {}, { kit: kitOf({ toolPairingBalancedBefore: () => false }) }, /tool pairing is unbalanced/],
    ['a carrier that cannot be assembled', {}, { meter: { measure: () => { throw new Error('the meter has no nodes'); } } }, /the meter has no nodes/],
    ['a commit append that throws', { refuse: 'compaction/prune' }, {}, /the prune was refused/],
  ];
  for (const [why, { during, refuse } = {}, overrides, pattern] of cases) {
    const { session } = sessionOver([systemMessage(), ...turnOf({ steps: LONG_STEPS, bulk: BULK, toolSteps: [2] }).events]);
    const before = session.seq;
    if (refuse !== undefined) {
      const append = session.append.bind(session);
      session.append = (type, ...rest) => {
        if (type === refuse) throw refused;
        return append(type, ...rest);
      };
    }
    const answering = answeringSlots();
    const llm = { calls: answering.calls, stream(options) { const stream = answering.stream(options); during?.(session); return stream; } };
    const { seal, monitor } = sealOver(session, { llm, ...overrides });

    const { error, nextCalls } = await failingPreStep(seal, session).catch((thrown) => { throw new Error(`${why}: ${thrown.message}`); });

    assert.match(error.message, pattern, why);
    assert.equal(nextCalls, 0, why);
    assert.equal(llm.calls.length, 1, `${why}: the one request is not repeated`);
    const attempts = appendedSince(session, before).filter(event => event.type === INNER_ATTEMPT_RECORD_TYPE);
    assert.equal(attempts.length, 1, `${why}: one attempt`);
    assert.equal(appendedSince(session, before).filter(event => event.type === INNER_END_RECORD_TYPE).length, 1, `${why}: ended once`);
    assert.deepEqual(monitor.live(session.id), [], why);
  }
});

// The codes of the diagnostic lines `console.error` was given: a line is `<session> [<scope>] <code>: <message>`.
const codesOf = lines => lines.map(line => /\] (\w+): /u.exec(line)?.[1]);
// The monitor's own lines among them: the seal's, such as the usage gap of a stream that reports none, are not in question where this is read.
const monitorCodesOf = lines => codesOf(lines).filter(code => code.startsWith('inner_monitor_'));

test('the settings are read once, before the quote\'s first await: a save that lands while the quote reads and while the requests run changes neither the policy the quote was priced under nor the backup model the retries reach, and the next pre-step takes the saved ones', { skip }, async () => {
  const OTHER = { provider: 'other-provider', model: 'other-model' };
  let current = { preset: 'E2', fallbackModel: FALLBACK };
  let reads = 0;
  const saved = () => { current = { preset: 'X3', fallbackModel: OTHER }; };
  const first = sessionOver([systemMessage(), ...turnOf().events], 'first');
  const before = first.session.seq;
  const llm = sequencedLlm(() => { saved(); return filtered(); }, filtered, answeringSlots().stream);
  const { seal } = sealOver(first.session, {
    llm,
    readSettings: () => { reads += 1; return current; },
    // A save lands while the log is read and again while the quote is priced, both after the settings were read.
    readSession: async () => { saved(); return { events: first.session.snapshotEvents() }; },
    ctpOf: () => { saved(); return ELIGIBLE_CTP; },
  });

  await preStep(seal, first.session);

  assert.equal(reads, 1, 'one read for the pre-step, whatever the quote and its retries do');
  assert.deepEqual(llm.calls.map(routeOf), [SELECTION, SELECTION, FALLBACK_ROUTE], 'the third request reaches the backup model read at the start');
  const appended = appendedSince(first.session, before);
  assert.deepEqual(appended.filter(event => event.type === INNER_ATTEMPT_RECORD_TYPE).map(event => event.data.quote.preset), ['E2', 'E2', 'E2'], 'every attempt keeps the policy the quote was priced under');
  assert.deepEqual(appended.filter(event => event.type === INNER_CALL_RECORD_TYPE).map(event => event.data.selection), [SELECTION, SELECTION, FALLBACK]);

  // The next pre-step, at the same seal, reads what was saved.
  const next = sessionOver([systemMessage(), ...turnOf().events], 'next');
  const nextBefore = next.session.seq;
  const { seal: later } = sealOver(next.session, { readSettings: () => { reads += 1; return current; } });
  await preStep(later, next.session);
  assert.equal(reads, 2);
  assert.equal(appendedSince(next.session, nextBefore)[0].data.quote.preset, 'X3');
});

const HELD_PATH = '/repo/src/held.js';

// An appended carrier whose source carries `paths`, as an earlier seal left it on the surface.
function carrierWith(paths) {
  const source = { kind: INNER_SEAL_KIND, v: 1, slots: [], paths };
  return { ...userMessage({ text: 'earlier seal' }), data: { ...userMessage({ text: 'earlier seal' }).data, content: renderCarrier(source, CARRIER_TABLE), source } };
}

// A session `[system, h1, carrier, ...one turn of INNER_QUOTE.minSteps steps, step 1 with a tool call]` whose first request header precedes the carrier, as a log written by the loop has it, a seal that holds HELD_PATH's line 1 as `x` and whose B read runs `during(session)` before it answers.
function commitRig({ during = () => {}, kit, services = {}, tools } = {}) {
  const h1 = userMessage({ text: 'earlier ask' });
  const carrier = carrierWith([]);
  // The held line's B is under this padded range's text, so the quote passes.
  const { events } = turnOf({ steps: LONG_STEPS, bulk: BULK, toolSteps: [1], ...(tools === undefined ? {} : { tools }) });
  const { session, seqOf } = sessionOver([systemMessage(), h1, requestHeader(), carrier, ...events]);
  const { seal } = sealOver(session, {
    ...(kit === undefined ? {} : { kit }),
    ...services,
    surfaceView: () => viewHolding({ paths: new Map([[HELD_PATH, [1]]]) }),
    readFile: async (_agent, key) => {
      during(session);
      return { read: { status: 'readable', text: 'x\n', totalLines: 1, windows: [{ offset: 1, lines: [{ number: 1, text: 'x' }] }] }, displayPath: key };
    },
  });
  return { session, seal, seqOf, h1, carrier, range: session.surface.nodes.slice(3) };
}

test('the commit refuses a range whose surface nodes changed, appending the attempt, the call record and a failed end, while a change outside the range alone commits against the commit-time baseline, a prefix changing length included', { skip }, async () => {
  const pruned = commitRig({
    during: (session) => {
      const result = session.snapshotEvents().find(event => event.type === 'tool/result');
      session.append('tool/result', { ...result.data, message: { ...result.data.message, content: [{ type: 'text', text: 'pruned' }] } },
        { surfaceOp: { op: 'replace', startSeq: result.seq, endSeq: result.seq }, sourceEventSeqs: [result.seq] });
    },
  });
  const before = pruned.session.seq;
  await assert.rejects(preStep(pruned.seal, pruned.session), /surface/);
  assert.deepEqual(typesSince(pruned.session, before), [INNER_ATTEMPT_RECORD_TYPE, 'tool/result', INNER_CALL_RECORD_TYPE, INNER_END_RECORD_TYPE], 'a changed range is refused, the pruner\'s replacement between the attempt and the call record');

  let replacement;
  const outside = commitRig({
    during: (session) => {
      const nodes = session.surface.nodes;
      const fresh = carrierWith([{ path: HELD_PATH, displayPath: HELD_PATH, totalLines: 1, state: 'readable', write: [[1, 'x']] }]);
      replacement = session.append('user/message', fresh.data, { surfaceOp: { op: 'replace', startSeq: nodes[1], endSeq: nodes[2] }, sourceEventSeqs: [nodes[1], nodes[2]] });
    },
  });
  const outsideBefore = outside.session.seq;
  await preStep(outside.seal, outside.session);
  const appended = appendedSince(outside.session, outsideBefore).filter(event => event.seq !== replacement.seq);
  assert.deepEqual(appended.map(event => event.type), SEALED, 'an outside change alone commits');
  const carrier = appended[3];
  assert.deepEqual(outside.session.surface.nodes, [0, replacement.seq, carrier.seq], 'the shorter prefix stays before the carrier');
  assert.deepEqual(carrier.data.source.paths, [], 'the commit-time baseline already carries the held line');
});

test('the commit refuses unbalanced tool pairing at either end and a pairing check that throws, appending the attempt, the call record and a failed end', { skip }, async () => {
  for (const [why, overrides] of [
    ['unbalanced before the range', { toolPairingBalancedBefore: () => false }],
    ['unbalanced after the range', { toolPairingBalancedAfter: () => false }],
    ['a throwing check', { toolPairingBalancedAfter: () => { throw new Error('seq absent'); } }],
  ]) {
    const { session, seal } = commitRig({ kit: kitOf(overrides) });
    const before = session.seq;
    await assert.rejects(preStep(seal, session), /pairing/, why);
    assert.deepEqual(typesSince(session, before), FAILED, why);
  }
});

test('a cancel observed before the replace appends the attempt, the call record and a cancelled end and propagates the abort, and a cancel after it leaves the commit standing', { skip }, async () => {
  const controller = new AbortController();
  const reason = new Error('the user cancelled');
  const { session, seal } = commitRig({ during: () => controller.abort(reason) });
  const before = session.seq;
  await assert.rejects(preStep(seal, session, { signal: controller.signal }), error => error === reason);
  const appended = appendedSince(session, before);
  assert.deepEqual(appended.map(event => event.type), FAILED);
  assert.deepEqual(appended[2].data, { v: 1, attempt: appended[0].seq, outcome: 'cancelled', reason: 'the user cancelled' });

  const late = new AbortController();
  const after = commitRig();
  const lateBefore = after.session.seq;
  let decision;
  await after.seal({ agent: { id: after.session.id, session: after.session }, messages: [], turn: 2, step: 1, signal: late.signal, modelSelection: SELECTION },
    async () => { late.abort(reason); decision = { kind: 'reject' }; return decision; }).then(answer => assert.equal(answer, decision));
  assert.deepEqual(typesSince(after.session, lateBefore), SEALED, 'the commit stands, and no end is written for it');
  assert.equal(after.session.surface.nodes.at(-1), lateBefore + 3, 'the carrier stays on the surface');
});

const FILE_REF = { attachmentId: 'sha256:file', name: 'notes.txt', bytes: 3 };
const IMAGE_REF = { attachmentId: 'sha256:upload', mediaType: 'image/jpeg', bytes: 4, width: 2, height: 2, name: 'shot.png' };
const IMAGE_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xdb]);

// A session whose request carries a file and an image block, and attachments whose `readImage` answers the normalized JPEG and whose `saveFile` records each save and answers its ref, or rejects with `saveError`.
function attachmentRig({ saveError } = {}) {
  const { events } = turnOf();
  // A task logged after the first request's header, so it is source of the range, not the initial prefix.
  const request = userMessage({ text: 'see these' });
  request.data.content = [{ type: 'text', text: 'see these' }, { type: 'file', attachment: FILE_REF }, { type: 'image', attachment: IMAGE_REF }];
  events.splice(events.findIndex(event => event.type === 'assistant/message'), 0, request);
  const { session, seqOf } = sessionOver([systemMessage(), ...events]);
  const saves = [];
  const reads = [];
  const attachments = {
    async readImage(ref) { reads.push(ref); return { ref: { ...ref }, data: IMAGE_BYTES }; },
    async saveFile(input) {
      saves.push(input);
      if (saveError !== undefined) throw saveError;
      return { attachmentId: 'sha256:saved', name: input.name, bytes: input.data.length };
    },
  };
  return { session, seqOf, request, saves, reads, ...sealOver(session, { attachments }) };
}

test('a file block of A moves to its slot\'s place in the carrier, and an image block\'s normalized bytes are saved as a file named for the returned media type behind the sentence naming the original attachment', { skip }, async () => {
  const { session, seqOf, request, saves, reads, seal } = attachmentRig();
  const before = session.seq;
  await preStep(seal, session);

  assert.deepEqual(reads, [IMAGE_REF]);
  assert.equal(saves.length, 1);
  assert.deepEqual([...saves[0].data], [...IMAGE_BYTES], 'exactly the bytes readImage answered');
  assert.equal(saves[0].name, 'shot.jpg', 'the extension of the normalized media type, not of the display name');
  const carrier = session.eventAt(before + 3);
  const [slot] = carrier.data.source.slots;
  assert.deepEqual(slot.seqs, [seqOf(request)], 'the later task is the range\'s first slot');
  const saved = { attachmentId: 'sha256:saved', name: 'shot.jpg', bytes: IMAGE_BYTES.length };
  assert.deepEqual(slot.attachments, [{ file: FILE_REF }, { file: saved, image: { attachmentId: IMAGE_REF.attachmentId, name: IMAGE_REF.name } }]);
  const blocks = carrier.data.content;
  assert.deepEqual(blocks.filter(block => block.type === 'file').map(block => block.attachment), [FILE_REF, saved]);
  const behind = blocks[blocks.findIndex(block => block.type === 'file' && block.attachment.attachmentId === saved.attachmentId) - 1];
  assert.equal(behind.type, 'text');
  assert.ok(behind.text.endsWith(`${CARRIER_WORDING.imageSaved(IMAGE_REF.name, CARRIER_TABLE.imageReadTool)}\n`), `the saved image's file block follows its sentence's line: ${JSON.stringify(behind.text)}`);
});

// A question batch and its answer as `ask_user_question` logs them: the arguments as the raw JSON string the model wrote, the answer as the JSON text of the result. The question and the custom answer run far past any cut of a user's text, with line breaks inside, a multiple choice answered with two labels and a custom text beside them; the options and their descriptions are the model's explanation for the user and the detail its supporting text.
const LONG_QUESTION = `Which release plan do we follow?\nWeigh the rollback cost, the audit window and the on-call load.\n${'Consider every dependent service in turn. '.repeat(160)}`;
const PLAN_CUSTOM = `Ship the API now,\nhold the UI until the audit window closes. ${'Then re-check the on-call rota. '.repeat(60)}`;
const EXPLANATIONS = ['Cut the release today.\nTell on-call first.', 'Hold for the audit window.', 'Ship the API, hold the UI.', 'The audit window closes on Friday.\nA rollback is a revert.'];
const PLAN_ARGUMENTS = JSON.stringify({
  questions: [
    {
      id: 'plan', header: 'Release plan', question: LONG_QUESTION, detail: EXPLANATIONS[3],
      options: [{ label: 'Ship now', description: EXPLANATIONS[0] }, { label: 'Wait', description: EXPLANATIONS[1] }, { label: 'Split', description: EXPLANATIONS[2] }],
      multiSelect: true,
    },
    { id: 'owner', question: 'Who owns the rollout?', options: [{ label: 'Platform' }, { label: 'Product' }] },
  ],
});
const PLAN_RESULT = JSON.stringify({
  answers: [
    { id: 'plan', selected: ['Ship now', 'Split'], custom: PLAN_CUSTOM },
    { id: 'owner', selected: ['Platform'] },
  ],
});
// A recording `llm` answering `notes(count)`, the notes of the slots the tail names, as the reply's `notes` object keyed "1" to the count.
const notingSlots = notes => recordingLlm((options) => {
  const count = Number(/slot numbers "1" to "(\d+)"/.exec(options.messages.at(-1).content[0].text)[1]);
  return summaryStream(notes(count));
});

// The positions of `parts` in `text`, each from `indexOf`, which an assertion holds present and ascending.
const placesIn = (text, parts) => parts.map(part => text.indexOf(part));
const textOfBlocks = blocks => blocks.map(block => (block.type === 'text' ? block.text : '')).join('');
const ascending = places => places.every((at, index) => at >= 0 && (index === 0 || at > places[index - 1]));

test('a step that asked the user carries each question\'s original text and the user\'s own answer beside its note, in the step\'s place among the notes: the labels the user selected and the custom text whole, the options, their descriptions and the detail left out, and the note the model wrote, restating the answer, stays as written', { skip }, async () => {
  const { events, replies } = turnOf({ asks: { 3: [{ id: 'call_ask_plan', arguments: PLAN_ARGUMENTS, result: { text: PLAN_RESULT } }] } });
  const { session, seqOf } = sessionOver([systemMessage(), ...events]);
  const before = session.seq;
  const restated = 'Required — the user answered the release plan: ship the API now and hold the UI until the audit window closes.';
  const llm = notingSlots(count => Array.from({ length: count }, (_, index) => (index === 2 ? restated : `summary ${index + 1}`)));
  const { seal } = sealOver(session, { llm });

  await preStep(seal, session);

  const carrier = appendedSince(session, before).find(event => event.type === 'user/message');
  const { slots } = carrier.data.source;
  const answer = events.find(event => event.type === 'tool/result' && event.data.message.toolCallId === 'call_ask_plan');
  assert.deepEqual(slots.map(slot => slot.seqs), replies.map((reply, index) => (index === 2 ? [seqOf(reply), seqOf(answer)] : [seqOf(reply)])), 'the step\'s result stays in the step\'s slot');
  assert.deepEqual(slots[2].questions, [
    { question: LONG_QUESTION, user: `Ship now\nSplit\n${PLAN_CUSTOM}`, seqs: [seqOf(answer)] },
    { question: 'Who owns the rollout?', user: 'Platform', seqs: [seqOf(answer)] },
  ], 'each answer records the seq of its own event');
  assert.deepEqual(slots[2].labels, [CARRIER_WORDING.labels.assistant, 'ask_user_question'], 'the step\'s seqs are named by their events, the result by the tool');
  assert.equal(slots[2].text, restated, 'the note is the model\'s, nothing taken out of it');
  assert.deepEqual(slots.map(slot => Object.hasOwn(slot, 'questions')), slots.map((_, index) => index === 2), 'no other slot has the field');
  assert.deepEqual(carrier.data.content, renderCarrier(carrier.data.source, CARRIER_TABLE), 'the body is the source rendered');
  // Independent of the wording: the note and the questions stand in the reminder whole in their order, the answers whole after its closing tag in theirs, and no answer inside it.
  const { inside, outside } = splitFrame(carrier.data.content);
  const [inner, after] = [inside, outside].map(textOfBlocks);
  assert.ok(ascending(placesIn(inner, [restated, LONG_QUESTION, 'Who owns the rollout?', slots[3].text])), 'the questions follow the step\'s note, before the next note');
  assert.ok(ascending(placesIn(after, ['Ship now\nSplit\n', PLAN_CUSTOM, 'Platform'])), 'the answers follow the frame whole, in the order asked');
  assert.ok(!inner.includes(PLAN_CUSTOM) && !inner.includes('Platform'), 'no answer stands inside the reminder');
  const body = `${inner}${after}`;
  for (const explanation of EXPLANATIONS) assert.ok(!body.includes(explanation), `the model's explanation is no part of the body: ${explanation}`);
  assert.ok(!body.includes('Wait') && !body.includes('Product'), 'the options the user did not select are no part of the body');
  assert.ok(carrier.data.content[0].text.startsWith(`${carrierPrefixOf(CARRIER_TABLE)} ${CARRIER_WORDING.questionMark}`), 'the address sentence names the question lines');
  assert.equal(llm.calls.length, 1, 'one summary call, over the slots as before');
});

test('a user\'s own message of the range is kept whole at any length and stands after the frame, an anchor in its place inside, while the model\'s notes stay inside', { skip }, async () => {
  const LONG = `Long input. ${'A long request that goes on. '.repeat(5000)}`;
  const opening = turnOf({ steps: 1 });
  const long = turnOf({ turn: 2, steps: LONG_STEPS, bulk: BULK, ask: LONG });
  const { session, seqOf } = sessionOver([systemMessage(), ...opening.events, ...long.events]);
  const before = session.seq;
  const { seal } = sealOver(session);

  await preStep(seal, session);

  const carrier = appendedSince(session, before).find(event => event.type === 'user/message');
  const { slots, verbatimSeqs } = carrier.data.source;
  const own = slots.find(slot => slot.seqs.includes(seqOf(long.request)));
  assert.deepEqual(own.seqs, [seqOf(long.request)], 'the user\'s message is a slot of its own');
  assert.equal(own.text, LONG, 'the note is the text whole, with no marker of a cut and none of its own: the label of its seq says it is the user\'s');
  assert.deepEqual(own.labels, [CARRIER_WORDING.labels.user]);
  assert.ok(verbatimSeqs.includes(own.seqs[0]), 'the seal records the slot as holding the text whole');
  assert.deepEqual(carrier.data.content, renderCarrier(carrier.data.source, CARRIER_TABLE), 'the body is the source rendered');
  const { inside, outside } = splitFrame(carrier.data.content);
  const [inner, after] = [inside, outside].map(textOfBlocks);
  assert.equal(after, `\n${CARRIER_WORDING.slotLine(own.seqs, own.labels)}${own.text}`, 'the user\'s line alone follows the closing tag');
  assert.ok(!inner.includes(LONG) && inner.includes(CARRIER_WORDING.userAnchor(own.seqs, own.labels)), 'inside, an anchor stands in its place');
  assert.ok(inner.endsWith(CARRIER_WORDING.closing), 'the reminder ends with the closing sentence');
  for (const slot of slots.filter(each => each !== own)) assert.ok(inner.includes(`${CARRIER_WORDING.slotLine(slot.seqs, slot.labels)}${slot.text}`), 'the model\'s notes stay inside');
});

// One ask answered as `result`, with `arguments`, at the third step of a range that seals; answers the carrier the seal committed and the session's appended types.
async function sealedAsk({ arguments: args = PLAN_ARGUMENTS, result, mutate = () => {} }) {
  const { events } = turnOf({ asks: { 3: [{ id: 'call_ask_plan', arguments: args, result }] } });
  mutate(events);
  const { session } = sessionOver([systemMessage(), ...events]);
  const before = session.seq;
  const { seal } = sealOver(session);
  await preStep(seal, session);
  return { carrier: appendedSince(session, before).find(event => event.type === 'user/message'), types: typesSince(session, before) };
}

test('a refusal, a custom answer with no selection and a question the user left unanswered are what the user said: the non-empty answers stand under their questions, bound by id whatever order the answers come in, and the question with no text of the user\'s adds nothing beside them', { skip }, async () => {
  const REFUSAL = 'No.\nNot until the audit window has closed.';
  const args = JSON.stringify({
    questions: [
      { id: 'a', question: 'Ship today?', options: [{ label: 'Yes' }, { label: 'No' }] },
      { id: 'b', question: 'Who owns the rollout?\nName one team.', options: [{ label: 'Platform' }] },
      { id: 'c', question: 'Anything else?' },
      { id: 'd', question: 'Notify on-call?', options: [{ label: 'Yes' }, { label: 'No' }] },
    ],
  });
  const result = JSON.stringify({
    answers: [
      { id: 'd', selected: ['No'] },
      { id: 'c', selected: [] },
      { id: 'b', selected: [], custom: 'Neither;\nask the infra team.' },
      { id: 'a', selected: ['No'], custom: REFUSAL },
    ],
  });
  const { carrier } = await sealedAsk({ arguments: args, result: { text: result } });
  const [, , asking] = carrier.data.source.slots;
  assert.deepEqual(asking.questions.map(({ seqs, ...rest }) => rest), [
    { question: 'Ship today?', user: `No\n${REFUSAL}` },
    { question: 'Who owns the rollout?\nName one team.', user: 'Neither;\nask the infra team.' },
    { question: 'Notify on-call?', user: 'No' },
  ], 'the questions in the order they were asked, each with the answer of its own id');
  const { inside, outside } = splitFrame(carrier.data.content);
  const [inner, after] = [inside, outside].map(textOfBlocks);
  assert.ok(ascending(placesIn(inner, ['Ship today?', 'Who owns the rollout?\nName one team.', 'Notify on-call?'])), 'the questions stand whole in the reminder, in order');
  const [answerSeq] = asking.questions[0].seqs;
  assert.ok(ascending(placesIn(after, [`No\n${REFUSAL}`, 'Neither;\nask the infra team.'])) && after.includes(`${CARRIER_WORDING.slotLine([answerSeq], [CARRIER_WORDING.labels.user])}No`), 'the answers stand whole after the closing tag, in order, each under the seq of its own event');
  assert.ok(!inner.includes(REFUSAL), 'no answer is inside the reminder');
  assert.ok(!`${inner}${after}`.includes('Anything else?'), 'the question the user gave no words to is no part of the body');
});

test('a result the pruner replaced twice gives its answer from the original it stands for, from the frozen events, never from the pruned text that stood in the range: the slot keeps the replacement beside the original in its seqs, and the pairing is by call id', { skip }, async () => {
  const { events, replies } = turnOf({ asks: { 2: [{ id: 'call_ask_plan', arguments: PLAN_ARGUMENTS, result: { text: PLAN_RESULT } }] } });
  const original = events.find(event => event.type === 'tool/result' && event.data.message.toolCallId === 'call_ask_plan');
  const r1 = prunedResult(original, { text: 'pruned once' });
  const r2 = prunedResult(r1, { text: 'pruned twice' });
  const at = events.indexOf(original) + 1;
  const { session, seqOf } = sessionOver([systemMessage(), ...events.slice(0, at), r1, r2, ...events.slice(at)]);
  assert.ok(session.surface.nodes.includes(seqOf(r2)) && !session.surface.nodes.includes(seqOf(original)), 'r2 stands on the surface for the original');
  const before = session.seq;
  const { seal } = sealOver(session);

  await preStep(seal, session);

  const { slots } = appendedSince(session, before).find(event => event.type === 'user/message').data.source;
  assert.deepEqual(slots[1].seqs, [seqOf(replies[1]), seqOf(original), seqOf(r2)]);
  assert.deepEqual(slots[1].questions, [
    { question: LONG_QUESTION, user: `Ship now\nSplit\n${PLAN_CUSTOM}`, seqs: [seqOf(original)] },
    { question: 'Who owns the rollout?', user: 'Platform', seqs: [seqOf(original)] },
  ], 'the answer is the original\'s event, the one that holds the user\'s words');
  assert.deepEqual(slots[1].labels, [CARRIER_WORDING.labels.assistant, 'ask_user_question', 'ask_user_question'], 'the original and its replacement are the same tool\'s');
});

test('several question calls keep their own pairing and order: two asks of one step that also read a file, their results logged in the other order, and an ask of a later step, each in its own slot beside its own note, the other tool\'s call and result left to the note and the slot', { skip }, async () => {
  const answerOf = (id, ...selected) => JSON.stringify({ answers: [{ id, selected, ...(id === 'b' ? { custom: 'Not before Friday' } : {}) }] });
  const argumentsOf = id => JSON.stringify({ questions: [{ id, question: `Question ${id}?\nWith a second line.`, options: [{ label: 'Yes' }, { label: 'No' }] }] });
  const { events, replies } = turnOf({
    toolSteps: [4],
    asks: {
      4: [{ id: 'call_a', arguments: argumentsOf('a'), result: { text: answerOf('a', 'Yes') } }, { id: 'call_b', arguments: argumentsOf('b'), result: { text: answerOf('b', 'No') } }],
      6: [{ id: 'call_c', arguments: argumentsOf('c'), result: { text: answerOf('c', 'Later') } }],
    },
  });
  const resultOf = id => events.find(event => event.type === 'tool/result' && event.data.message.toolCallId === id);
  // The tools answer in the order they finish: b before a.
  const [first, second] = [resultOf('call_a'), resultOf('call_b')];
  const slotsAt = [events.indexOf(first), events.indexOf(second)];
  events[slotsAt[0]] = second;
  events[slotsAt[1]] = first;
  const { session, seqOf } = sessionOver([systemMessage(), ...events]);
  const before = session.seq;
  const { seal } = sealOver(session);

  await preStep(seal, session);

  const carrier = appendedSince(session, before).find(event => event.type === 'user/message');
  const { slots } = carrier.data.source;
  assert.deepEqual(slots[3].seqs, [seqOf(replies[3]), seqOf(resultOf('call-1-4')), seqOf(second), seqOf(first)], 'the slot keeps its results in the order they were logged');
  assert.deepEqual(slots[3].questions, [
    { question: 'Question a?\nWith a second line.', user: 'Yes', seqs: [seqOf(first)] },
    { question: 'Question b?\nWith a second line.', user: 'No\nNot before Friday', seqs: [seqOf(second)] },
  ], 'calls in the order they were made, each with its own result');
  assert.deepEqual(slots[5].questions, [{ question: 'Question c?\nWith a second line.', user: 'Later', seqs: [seqOf(resultOf('call_c'))] }]);
  assert.deepEqual(slots.map(slot => Object.hasOwn(slot, 'questions')), slots.map((_, index) => index === 3 || index === 5));
  assert.deepEqual(slots.map(slot => slot.text), slots.map((_, index) => `summary ${index + 1}`), 'every step has its note, the asking ones included');
  assert.deepEqual(carrier.data.content, renderCarrier(carrier.data.source, CARRIER_TABLE), 'the body is the source rendered');
  const { inside, outside } = splitFrame(carrier.data.content);
  const [inner, after] = [inside, outside].map(textOfBlocks);
  assert.ok(ascending(placesIn(inner, [
    slots[3].text, 'Question a?\nWith a second line.', 'Question b?\nWith a second line.', slots[4].text, slots[5].text, 'Question c?\nWith a second line.', slots[6].text,
  ])), 'each question follows its own note, in the order the calls were made');
  const answerLine = (event, text) => `${CARRIER_WORDING.slotLine([seqOf(event)], [CARRIER_WORDING.labels.user])}${text}`;
  assert.ok(ascending(placesIn(after, [answerLine(first, 'Yes'), answerLine(second, 'No\nNot before Friday'), answerLine(resultOf('call_c'), 'Later')])), 'the answers follow the frame in the order the calls were made, each under the seq of its own event');
});

test('a second seal whose range holds an old carrier, kept in a checkpoint\'s tail, builds B against only the carriers outside the range on the commit-time surface, so the old carrier\'s lines are carried again', { skip }, async () => {
  const h1 = userMessage({ text: 'earlier ask' });
  const old = carrierWith([{ path: HELD_PATH, displayPath: HELD_PATH, totalLines: 1, state: 'readable', write: [[1, 'x']] }]);
  const { events } = turnOf({ steps: LONG_STEPS, bulk: BULK });
  const checkpoint = compactCheckpoint({ startSeq: h1.seq, endSeq: h1.seq });
  const { session, seqOf } = sessionOver([systemMessage(), h1, old, ...events, checkpoint]);
  assert.deepEqual(session.surface.nodes.slice(0, 3), [0, seqOf(checkpoint), seqOf(old)], 'the checkpoint keeps the old carrier in its tail');
  const before = session.seq;
  const { seal } = sealOver(session, {
    surfaceView: () => viewHolding({ paths: new Map([[HELD_PATH, [1]]]) }),
    readFile: async (_agent, key) => ({ read: { status: 'readable', text: 'x\n', totalLines: 1, windows: [{ offset: 1, lines: [{ number: 1, text: 'x' }] }] }, displayPath: key }),
  });
  await preStep(seal, session);

  const [, record, , carrier] = appendedSince(session, before);
  assert.equal(record.data.range[0], seqOf(old), 'the old carrier is ordinary source of the range');
  assert.deepEqual(carrier.data.source.paths, [{ path: HELD_PATH, displayPath: HELD_PATH, totalLines: 1, state: 'readable', write: [[1, 'x']] }]);
});

test('the surface capture and the slice read share one synchronous stretch: an event appended right after the cheap check is in neither', { skip }, async () => {
  const { session } = sessionOver([systemMessage(), ...turnOf().events]);
  const late = { seq: null };
  const asked = [];
  const { seal } = sealOver(session, {
    eventFacts: () => {
      queueMicrotask(() => { late.seq = session.append('user/message', { role: 'user', content: [{ type: 'text', text: 'late' }], source: { kind: 'user' }, id: 'late' }, { surfaceOp: 'append' }).seq; });
      return new Map(session.snapshotEvents().map(event => [event.seq, eventFactOf(event)]));
    },
    surfaceView: (sessionId) => { asked.push(sessionId); return viewHolding(); },
  });
  await preStep(seal, session);
  assert.notEqual(late.seq, null);
  assert.deepEqual(asked, [session.id, session.id], 'the view is the live one of the session, asked for by its id ahead of the quote and again at the commit');
  const frozen = appendedSince(session, 0).find(event => event.type === INNER_CALL_RECORD_TYPE).data.range;
  assert.ok(!frozen.includes(late.seq), 'the range the seal froze ends before the late event');
  const carrier = session.snapshotEvents().findLast(event => event.data?.source?.kind === INNER_SEAL_KIND);
  assert.equal(session.surface.nodes.at(-1), late.seq, 'the late event stays after the carrier, outside the range');
  assert.ok(!carrier.sourceEventSeqs.includes(late.seq));
});

test('an event queued during commit validation does not split the call record, prune and carrier', { skip }, async () => {
  const { session } = sessionOver([systemMessage(), ...turnOf().events]);
  const before = session.seq;
  let queued = false;
  const kit = kitOf({
    toolPairingBalancedAfter: (target, seq) => {
      if (!queued) {
        queued = true;
        queueMicrotask(() => kit.appendPluginRecord(target, 'plugin:session-watcher/probe', { v: 1 }));
      }
      return compactionPackage.toolPairingBalancedAfter(target, seq);
    },
  });
  const { seal } = sealOver(session, { kit });
  await preStep(seal, session);
  assert.deepEqual(typesSince(session, before), [...SEALED, 'plugin:session-watcher/probe']);
});

// ── The attempt the monitor records around the call ───────────────────────────────────────────────────────

test('the attempt record is appended before the summary request is sent and shows that request: the route, the C tail, the history, tool and tool-update counts and the cut, no history body, while the call receives the options untouched', { skip }, async (t) => {
  const { session } = sessionOver([systemMessage(), ...turnOf().events]);
  const header = session.snapshotEvents().find(event => event.type === 'request/header');
  const derived = session.deriveMessages();
  const toolHistory = session.toolHistory();
  const before = session.seq;
  const range = afterPrefix(session);
  const signal = new AbortController().signal;
  const llm = answeringSlots();
  // The kit's appender states how many requests had been sent when each record was appended.
  const sentAt = [];
  const kit = kitOf({ appendPluginRecord: (target, type, data) => { sentAt.push([type, llm.calls.length]); return fixture.store.appendPluginRecord(target, type, data); } });
  const { seal } = sealOver(session, { llm, kit });

  const lines = await stderrOf(t, async () => { await preStep(seal, session, { signal }); });

  assert.deepEqual(monitorCodesOf(lines), [], 'a healthy run costs the monitor no line');
  assert.deepEqual(sentAt, [[INNER_ATTEMPT_RECORD_TYPE, 0], [INNER_CALL_RECORD_TYPE, 1]], 'the attempt record is appended before the request is sent, the call record after it');
  const [{ signal: callSignal, ...sent }] = llm.calls;
  assert.ok(callSignal instanceof AbortSignal && !callSignal.aborted, 'the call receives a live abort signal');
  assert.deepEqual(sent, {
    provider: SELECTION.provider, model: SELECTION.model, reasoningEffort: SELECTION.reasoningEffort,
    messages: [...derived, sent.messages.at(-1)], tools: TOOLS, toolHistory, sessionId: session.id, purpose: 'inner-compaction',
  }, 'the rest of the request options are unchanged');
  assert.equal(sent.messages.at(-1).role, 'user');
  const [attempt, record] = appendedSince(session, before);
  assert.equal(attempt.data.quote.trigger, 'quote', 'the attempt record keeps the quote it was triggered on');
  assert.deepEqual(attempt.data, {
    v: 1,
    quote: attempt.data.quote,
    pruneRule: 'merged',
    range: { first: range[0], last: range.at(-1), count: range.length },
    request: {
      options: { provider: SELECTION.provider, model: SELECTION.model, reasoningEffort: SELECTION.reasoningEffort, purpose: 'inner-compaction', sessionId: session.id },
      messages: { count: derived.length, tail: sent.messages.at(-1) },
      throughSeq: before - 1,
      headerSeq: header.seq,
      tools: { count: TOOLS.length },
      toolHistory: { updates: [] },
    },
  });
  for (const body of ['please work', 'You are a coding agent.']) assert.equal(JSON.stringify(attempt.data).includes(body), false, `the history body ${JSON.stringify(body)} is not in the record`);
  assert.deepEqual(Object.keys(record.data).sort(), ['attempt', 'endedAt', 'input', 'purpose', 'range', 'scores', 'selection', 'stream', 'v'], 'the call record keeps its fields and gains the attempt and the end time');
  assert.equal(record.data.attempt, attempt.seq);
  assert.equal(typeof record.data.endedAt, 'number');
  assert.deepEqual(record.data.input, { throughSeq: before - 1, headerSeq: header.seq, tail: sent.messages.at(-1) });
  assert.deepEqual(record.data.selection, SELECTION);
});

// A text block that carries `text`, with `rest` after it.
const textStream = (text, ...rest) => chunks(
  { type: 'block-start', index: 0, blockType: 'text' },
  { type: 'text-delta', index: 0, text },
  { type: 'block-end', index: 0, block: { type: 'text', text } },
  ...rest,
);
const STOP = { type: 'finish', reason: { kind: 'stop' } };

// The cancel causes other than Stop, as the end record shows them.
const CANCEL_CAUSES = [
  ['a parent cancel', { kind: 'parent' }, 'parent'],
  ['a hook cancel', { kind: 'hook', reason: 'a hook ended the turn' }, 'hook: a hook ended the turn'],
  ['a disposed agent', { kind: 'disposed' }, 'disposed'],
];

test('a non-user cancel ends the attempt as cancelled with its cause readable, whether it came while the summary streamed or while a held file was read, and the turn ends with the cause itself', { skip }, async (t) => {
  for (const [why, cause, shown] of CANCEL_CAUSES) {
    const midStream = new AbortController();
    const streaming = sessionOver([systemMessage(), ...turnOf().events]);
    const streamed = recordingLlm(async function* () {
      yield { type: 'block-start', index: 0, blockType: 'text' };
      midStream.abort(cause);
      throw new Error('This operation was aborted');
    });
    const whileReading = new AbortController();
    const reading = sessionOver([systemMessage(), ...turnOf({ steps: LONG_STEPS, bulk: BULK }).events]);
    // The read ends with an error of its own, not the cause.
    const read = (_agent, _key, _ranges, signal) => new Promise((_, reject) => {
      signal.addEventListener('abort', () => reject(new Error('the read was aborted')), { once: true });
      whileReading.abort(cause);
    });
    for (const [where, { session }, controller, overrides] of [
      ['in the stream', streaming, midStream, { llm: streamed }],
      ['in a held-file read', reading, whileReading, { surfaceView: () => viewHolding({ paths: new Map([[HELD_PATH, [1]]]) }), readFile: read }],
    ]) {
      const before = session.seq;
      const { seal, monitor } = sealOver(session, overrides);

      let outcome;
      const lines = await stderrOf(t, async () => { outcome = await failingPreStep(seal, session, { signal: controller.signal }); });
      const { error, nextCalls } = outcome;

      assert.deepEqual(monitorCodesOf(lines), [], `${why} ${where}: the monitor wrote no line`);
      assert.equal(error, cause, `${why} ${where}: the cause itself`);
      assert.equal(nextCalls, 0, `${why} ${where}`);
      const appended = appendedSince(session, before);
      assert.deepEqual(appended.map(event => event.type), FAILED, `${why} ${where}`);
      assert.deepEqual(appended[2].data, { v: 1, attempt: appended[0].seq, outcome: 'cancelled', reason: shown }, `${why} ${where}`);
      assert.deepEqual(monitor.live(session.id), [], `${why} ${where}`);
    }
  }
});

test('the step\'s own decision stays outside the attempt: a next() that throws after the commit leaves the commit standing, run once, with no end record behind it', { skip }, async (t) => {
  const { session } = sessionOver([systemMessage(), ...turnOf().events]);
  const before = session.seq;
  const { seal, monitor } = sealOver(session);
  const refused = new Error('the step was refused');
  let nextCalls = 0;

  let error;
  const lines = await stderrOf(t, async () => {
    error = await seal(
      { agent: { id: session.id, session }, messages: [], turn: 2, step: 1, signal: new AbortController().signal, modelSelection: SELECTION },
      async () => { nextCalls += 1; throw refused; },
    ).then(() => assert.fail('the pre-step answered'), thrown => thrown);
  });

  assert.deepEqual(monitorCodesOf(lines), [], 'the monitor wrote no line');
  assert.equal(error, refused);
  assert.equal(nextCalls, 1);
  assert.deepEqual(typesSince(session, before), SEALED, 'the commit stands and nothing follows it');
  assert.deepEqual(monitor.live(session.id), []);
});

// ── What the monitor's read side makes of the facts the seal wrote ────────────────────────────────────────

// The values the read side takes of DSH, bound where these cases read the facts: the seal's own kit has no use for the stream assembler.
const readKitOf = () => ({
  pluginRecordOf: fixture.store.pluginRecordOf,
  assembleAssistantStream: llmPackage.assembleAssistantStream,
  lastAssistantStreamChunk: llmPackage.lastAssistantStreamChunk,
});

// The rows the read side makes of the facts `session` holds and the entries `live` lists: the projection folded over the whole log, as the registry folds it.
function rowsAfter(session, live = []) {
  const kit = readKitOf();
  const projection = innerMonitorProjection(kit);
  const state = session.snapshotEvents().reduce((folded, event) => projection.apply(folded, event), projection.init());
  return rowsOf(state, live, kit);
}

// The text of the C tail a summary request carried, the prompt.
const promptOf = options => options.messages.at(-1).content[0].text;

test('the facts of a sealed attempt read as one committed row: the attempt record\'s id, time and range, the call\'s end time, usage and response, the carrier\'s time and slots, and the prompt the request carried, cut at PREVIEW_SOURCE_CHARS', { skip }, async () => {
  const { session } = sessionOver([systemMessage(), ...turnOf().events]);
  const before = session.seq;
  const llm = answeringSlots({ inputTokens: 100, outputTokens: 7, totalTokens: 807, cacheReadTokens: 700, cacheWriteTokens: 0 });
  const { seal, monitor } = sealOver(session, { llm });

  await preStep(seal, session);

  const [attempt, record, , carrier] = appendedSince(session, before);
  const prompt = promptOf(llm.calls[0]);
  assert.ok(prompt.length > PREVIEW_SOURCE_CHARS, 'a real prompt is longer than a summary keeps');
  assert.deepEqual(rowsAfter(session, monitor.live(session.id)), [{
    id: attempt.seq,
    revision: carrier.seq,
    status: 'committed',
    startedAt: attempt.time,
    endedAt: carrier.time,
    range: attempt.data.range,
    reason: null,
    slots: INNER_QUOTE.minSteps,
    call: {
      state: 'received', endedAt: record.data.endedAt, finish: 'stop', thrown: null,
      input: prompt.slice(0, PREVIEW_SOURCE_CHARS),
      output: notesTextOf(Array.from({ length: INNER_QUOTE.minSteps }, (_, index) => `summary ${index + 1}`)),
      outputDisplay: Array.from({ length: INNER_QUOTE.minSteps }, (_, index) => `summary ${index + 1}`).join('\n'),
      usage: { input: 100, output: 7, cacheRead: 700, cacheWrite: 0 },
    },
    contextChange: { before: null, after: null, delta: null, miss: null },
    trigger: { q: attempt.data.quote.q, kappa: attempt.data.quote.kappa },
    stepN: INNER_QUOTE.minSteps,
    cRatio: RATIO,
    epoch: 0,
    pruned: null,
  }]);
});

test('the facts of a summary that failed after its stream was consumed read as a failed row with the reason the turn ended with, and those of a cancel as a cancelled row with its cause and the stream that threw', { skip }, async (t) => {
  const failing = sessionOver([systemMessage(), ...turnOf().events]).session;
  const failingBefore = failing.seq;
  const failedRig = sealOver(failing, { llm: recordingLlm(() => textStream('{"1":"only one"}', { type: 'finish', reason: { kind: 'max-tokens' } })) });
  let error;
  const failedLines = await stderrOf(t, async () => { ({ error } = await failingPreStep(failedRig.seal, failing)); });
  assert.deepEqual(monitorCodesOf(failedLines), [], 'the monitor wrote no line');

  const [attempt, record, end] = appendedSince(failing, failingBefore);
  const [failed] = rowsAfter(failing, failedRig.monitor.live(failing.id));
  assert.deepEqual([failed.id, failed.status, failed.reason, failed.endedAt, failed.revision, failed.slots], [attempt.seq, 'failed', error.message, end.time, end.seq, null]);
  assert.deepEqual(failed.call, { state: 'received', endedAt: record.data.endedAt, finish: 'max-tokens', thrown: null, input: promptOf(failedRig.services.llm.calls[0]).slice(0, PREVIEW_SOURCE_CHARS), output: '{"1":"only one"}', outputDisplay: 'only one', usage: null });

  const controller = new AbortController();
  const cancelling = sessionOver([systemMessage(), ...turnOf().events]).session;
  const cancellingBefore = cancelling.seq;
  const cancelledRig = sealOver(cancelling, {
    llm: recordingLlm(async function* () {
      yield { type: 'block-start', index: 0, blockType: 'text' };
      controller.abort({ kind: 'disposed' });
      throw new Error('This operation was aborted');
    }),
  });
  const cancelledLines = await stderrOf(t, async () => { await failingPreStep(cancelledRig.seal, cancelling, { signal: controller.signal }); });
  assert.deepEqual(monitorCodesOf(cancelledLines), [], 'the monitor wrote no line');

  const [, cancelledRecord, cancelledEnd] = appendedSince(cancelling, cancellingBefore);
  const [cancelled] = rowsAfter(cancelling, cancelledRig.monitor.live(cancelling.id));
  assert.deepEqual([cancelled.status, cancelled.reason, cancelled.endedAt], ['cancelled', 'disposed', cancelledEnd.time]);
  assert.deepEqual([cancelled.call.state, cancelled.call.thrown, cancelled.call.finish], ['error', cancelledRecord.data.thrown.message, null]);
});

test('the entries of the registry join the folded facts by the attempt record\'s seq: a running seal reads generating with the response so far, validating with the call\'s end time before its call is recorded, and committed once the carrier stands', { skip }, async (t) => {
  const { session } = sessionOver([systemMessage(), ...turnOf().events]);
  const before = session.seq;
  const answering = answeringSlots();
  const seen = {};
  let rig;
  const peek = (point) => { seen[point] = rowsAfter(session, rig.monitor.live(session.id)); };
  const llm = {
    calls: answering.calls,
    stream(options) {
      peek('request');
      return (async function* () {
        for await (const chunk of answering.stream(options)) {
          yield chunk;
          peek(`after ${chunk.type}`);
        }
      })();
    },
  };
  // The state is read at the commit, after the response is validated and before the carrier is appended.
  rig = sealOver(session, { llm, readState: () => { peek('state read'); return { asOfSeq: 0, items: {} }; } });

  const lines = await stderrOf(t, async () => { await preStep(rig.seal, session); });
  peek('sealed');

  assert.deepEqual(monitorCodesOf(lines), [], 'the monitor wrote no line');
  const [attempt, record] = appendedSince(session, before);
  const summaries = notesTextOf(Array.from({ length: INNER_QUOTE.minSteps }, (_, index) => `summary ${index + 1}`));
  const summariesDisplay = Array.from({ length: INNER_QUOTE.minSteps }, (_, index) => `summary ${index + 1}`).join('\n');
  const prompt = promptOf(llm.calls[0]).slice(0, PREVIEW_SOURCE_CHARS);
  for (const [point, state, output, outputDisplay] of [['request', 'generating', '', ''], ['after text-delta', 'generating', summaries, summariesDisplay]]) {
    const [row] = seen[point];
    assert.deepEqual([row.id, row.revision, row.status], [attempt.seq, attempt.seq, 'generating'], point);
    assert.deepEqual(row.call, { state, endedAt: null, finish: null, thrown: null, input: prompt, output, outputDisplay, usage: null }, point);
  }
  const [validating] = seen['state read'];
  assert.deepEqual([validating.id, validating.status], [attempt.seq, 'validating']);
  assert.deepEqual(validating.call, { state: 'received', endedAt: record.data.endedAt, finish: 'stop', thrown: null, input: prompt, output: summaries, outputDisplay: summariesDisplay, usage: null });
  const [sealed] = seen.sealed;
  assert.deepEqual([sealed.id, sealed.status, sealed.slots], [attempt.seq, 'committed', INNER_QUOTE.minSteps]);
});

// ── What the monitor's details make of the facts the seal wrote ───────────────────────────────────────────

// The access to the facts `session` holds as the host builds it: the projection folded over the whole log, the registry's entries of `monitor` and the service's snapshot of the log, each read of which `reads` keeps.
function accessAfter(session, monitor, reads = []) {
  const kit = readKitOf();
  const projection = innerMonitorProjection(kit);
  return createMonitorAccess({
    sessionOf: id => (id === session.id ? session : undefined),
    readMonitor: held => held.snapshotEvents().reduce((folded, event) => projection.apply(folded, event), projection.init()),
    live: sessionId => monitor.live(sessionId),
    kit,
    readSession: async (sessionId) => {
      reads.push(sessionId);
      return { session: session.header, inheritedEventCount: 0, events: session.snapshotEvents() };
    },
    readStored: async () => undefined,
  });
}

test('the monitor warns only when a later slot seals a direct read of text the real carrier injected whole', { skip }, async () => {
  const opening = turnOf({ steps: 1 });
  const short = turnOf({ turn: 2, steps: 1, ask: 'Keep the smoke checks focused.' });
  const long = turnOf({ turn: 3, steps: LONG_STEPS, bulk: BULK, ask: 'Long input. '.repeat(20_000), toolSteps: [3], asks: {
    3: [
      { id: 'answered', arguments: PLAN_ARGUMENTS, result: { text: JSON.stringify({ answers: [{ id: 'plan', selected: ['Split'] }, { id: 'unpaired', selected: ['Not shown'] }] }) } },
      { id: 'unanswered', arguments: PLAN_ARGUMENTS, result: { text: 'No answer', isError: true } },
    ],
  } });
  const { session, seqOf } = sessionOver([systemMessage(), ...opening.events, ...short.events, ...long.events]);
  const { seal, monitor } = sealOver(session);
  const access = accessAfter(session, monitor);
  await preStep(seal, session);
  const result = id => long.events.find(event => event.type === 'tool/result' && event.data.message.toolCallId === id);
  const targets = [short.request, long.replies[2], result('answered'), long.request, opening.request, result('call-3-3'), result('unanswered')];
  const append = ({ type, data, surfaceOp }) => session.append(type, data, surfaceOp === undefined ? undefined : { surfaceOp });
  const recallSlots = targets.map((target, at) => {
    const step = at + 1;
    const id = `recall-${step}`;
    const args = JSON.stringify({ seq: seqOf(target) });
    const reply = append(assistantMessage({ turn: 4, step, toolCalls: [{ id, name: 'sw_event_read', arguments: args }] }));
    append(toolCall({ turn: 4, step, callId: id, name: 'sw_event_read', arguments: args }));
    append(toolResult({ turn: 4, step, callId: id, text: 'Read denied', isError: true }));
    return reply.seq;
  });
  turnOf({ turn: 5, steps: LONG_STEPS, bulk: BULK }).events.forEach(append);

  const warnings = async () => (await access.rows(session.id)).attempts.map(row => row.slotWarnings);
  assert.deepEqual(await warnings(), [undefined], 'do not mark the source or the earlier seal');
  await preStep(seal, session);
  assert.deepEqual(await warnings(), [undefined, {
    [recallSlots[0]]: ['verbatim-recall'],
    [recallSlots[2]]: ['verbatim-recall'],
    [recallSlots[3]]: ['verbatim-recall'],
  }], 'mark user text, however long, and the result of an injected question; not the message that asked it, whose own text the carrier does not hold, nor unsealed or other result text');
});

test('the details of a sealed attempt read from the facts the seal wrote: the request as it was sent with the definitions of the header\'s tools, the response and its usage, and slots that tell the sources the call saw from the original a pruner replaced', { skip }, async () => {
  const { events } = turnOf({ toolSteps: [1] });
  const original = events.find(event => event.type === 'tool/result');
  const reply = events.find(event => event.type === 'assistant/message');
  const replacement = prunedResult(original, { text: 'pruned once' });
  const at = events.indexOf(original) + 1;
  const { session, seqOf } = sessionOver([systemMessage(), ...events.slice(0, at), replacement, ...events.slice(at)]);
  const range = afterPrefix(session);
  assert.ok(range.includes(seqOf(replacement)) && !range.includes(seqOf(original)), 'the replacement stands on the surface for the original');
  const before = session.seq;
  const usage = { inputTokens: 100, outputTokens: 7, totalTokens: 807, cacheReadTokens: 700, cacheWriteTokens: 0 };
  const llm = answeringSlots(usage);
  const { seal, monitor } = sealOver(session, { llm });
  await preStep(seal, session);
  const [attempt, record, , carrier] = appendedSince(session, before);
  const access = accessAfter(session, monitor);
  const sent = llm.calls[0];

  const call = await access.call(session.id, attempt.seq);

  assert.deepEqual(call.request.messages.tail, sent.messages.at(-1), 'the C tail in full is the one the request carried');
  assert.ok(call.request.messages.tail.content[0].text.length > PREVIEW_SOURCE_CHARS);
  assert.deepEqual(call.request.options, { provider: SELECTION.provider, model: SELECTION.model, reasoningEffort: SELECTION.reasoningEffort, purpose: 'inner-compaction', sessionId: session.id });
  assert.deepEqual(call.request.tools, { count: TOOLS.length, definitions: TOOLS });
  assert.deepEqual(call.ids, { start: attempt.seq, call: record.seq, end: null, carrier: carrier.seq });
  assert.deepEqual(call.response.blocks, [{ type: 'text', text: notesTextOf(Array.from({ length: INNER_QUOTE.minSteps }, (_, index) => `summary ${index + 1}`)) }]);
  assert.deepEqual([call.response.live, call.response.stream], [false, record.data.stream]);
  assert.deepEqual(call.usage, { folded: { input: 100, output: 7, cacheRead: 700, cacheWrite: 0 }, raw: { type: 'usage', usage } });
  assert.deepEqual(call.timing, { attempt: { startedAt: attempt.time, endedAt: carrier.time }, call: { startedAt: attempt.time, endedAt: record.data.endedAt } });

  const { slots } = await access.slots(session.id, attempt.seq);
  assert.equal(slots.length, INNER_QUOTE.minSteps);
  const [first] = slots;
  assert.deepEqual([first.key, first.turn, first.step, first.output], [seqOf(reply), 1, 1, 'summary 1']);
  assert.equal(first.input, 'reply 1.1\nread {}\npruned once', 'the sources the call saw, not the original the replacement stands for');

  const detail = await access.slot(session.id, attempt.seq, first.key);
  assert.deepEqual(detail.seqs, carrier.data.source.slots[0].seqs, 'the carrier\'s slot as the seal wrote it');
  assert.equal(detail.c, 'summary 1');
  assert.deepEqual(detail.events.map(({ seq, type, visible }) => [seq, type, visible]), [
    [seqOf(reply), 'assistant/message', true], [seqOf(original), 'tool/result', false], [seqOf(replacement), 'tool/result', true],
  ]);
  const [asked, answered] = [detail.events[0].blocks.find(block => block.type === 'tool-call'), detail.events[1].blocks[0]];
  assert.deepEqual([asked.name, answered.type, answered.callId], ['read', 'tool-result', asked.id], 'the call and its original result pair by id');
  assert.deepEqual(detail.events[2].blocks[0].blocks, [{ type: 'text', text: 'pruned once' }]);
});

test('the call of a request that could not be sent reads from the facts the seal wrote the options the actual request carried, a selection with no reasoning effort giving no such key, and no response behind it', { skip }, async () => {
  for (const [selection, effort] of [[{ provider: 'deepseek', model: 'deepseek-v4-pro' }, {}], [SELECTION, { reasoningEffort: 'high' }]]) {
    const refused = new Error('no adapter for this route');
    const { session } = sessionOver([systemMessage(), ...turnOf().events], `refused-${Object.keys(effort).length}`);
    const before = session.seq;
    const llm = recordingLlm(() => { throw refused; });
    const { seal, monitor } = sealOver(session, { llm });
    await failingPreStep(seal, session, { selection });
    const [attempt, end] = appendedSince(session, before);

    const call = await accessAfter(session, monitor).call(session.id, attempt.seq);

    assert.deepEqual(call.request.options, { provider: 'deepseek', model: 'deepseek-v4-pro', ...effort, purpose: 'inner-compaction', sessionId: session.id });
    assert.equal('reasoningEffort' in call.request.options, 'reasoningEffort' in effort);
    assert.deepEqual(call.request.messages.tail, llm.calls[0].messages.at(-1));
    assert.deepEqual(call.ids, { start: attempt.seq, call: null, end: end.seq, carrier: null });
    assert.deepEqual([call.response, call.usage, call.row.status, call.row.reason, call.row.call.state], [null, null, 'failed', 'no adapter for this route', 'absent']);
  }
});

test('the call of an attempt the real seal has in flight reads the registry\'s entry, the request as dispatched with the tools it sent and the response as it streams, and reads no log until the carrier stands', { skip }, async () => {
  const { session } = sessionOver([systemMessage(), ...turnOf().events]);
  const answering = answeringSlots({ inputTokens: 100, outputTokens: 7, totalTokens: 807, cacheReadTokens: 700, cacheWriteTokens: 0 });
  const seen = {};
  const reads = [];
  let access;
  const startOf = () => session.snapshotEvents().findLast(event => event.type === INNER_ATTEMPT_RECORD_TYPE).seq;
  // The access answers an attempt in flight in the stretch of the call, so the entry is read at the point `peek` names.
  const peek = (point) => { seen[point] = access.call(session.id, startOf()); };
  const llm = {
    calls: answering.calls,
    stream(options) {
      peek('request');
      return (async function* () {
        for await (const chunk of answering.stream(options)) {
          yield chunk;
          peek(`after ${chunk.type}`);
        }
      })();
    },
  };
  // The state is read at the commit, after the response is validated and before the carrier is appended.
  const { seal, monitor } = sealOver(session, { llm, readState: () => { peek('state read'); return { asOfSeq: 0, items: {} }; } });
  access = accessAfter(session, monitor, reads);

  await preStep(seal, session);

  assert.deepEqual(reads, [], 'no read of the log while the attempt was in flight');
  const summaries = notesTextOf(Array.from({ length: INNER_QUOTE.minSteps }, (_, index) => `summary ${index + 1}`));
  const [dispatched, streaming, finished, validating] = await Promise.all(['request', 'after text-delta', 'after finish', 'state read'].map(point => seen[point]));
  for (const detail of [dispatched, streaming, finished, validating]) {
    assert.deepEqual(detail.request.tools, { count: TOOLS.length, definitions: TOOLS });
    assert.deepEqual(detail.request.messages.tail, llm.calls[0].messages.at(-1));
    assert.equal(detail.response.live, true);
  }
  assert.deepEqual([dispatched.row.status, dispatched.response.blocks, dispatched.response.firstAt, dispatched.response.finish], ['generating', [], null, null]);
  assert.deepEqual([streaming.row.status, streaming.response.blocks, streaming.response.finish], ['generating', [{ type: 'text', text: summaries }], null]);
  assert.deepEqual([finished.row.status, finished.response.finish], ['generating', STOP]);
  assert.deepEqual([validating.row.status, validating.response.finish, typeof validating.timing.call.endedAt], ['validating', STOP, 'number']);
  assert.deepEqual(validating.ids, { start: dispatched.ids.start, call: null, end: null, carrier: null });

  const sealed = await access.call(session.id, dispatched.ids.start);
  assert.deepEqual(reads, [session.id]);
  assert.deepEqual([sealed.row.status, sealed.response.live, sealed.ids.carrier === null], ['committed', false, false]);
});

// ── The kept evidence a load showed is B₀ ────────────────────────────────────────────────────────────────────

// A canonical temporary directory holding `files`, `{ name: lines[] }`, removed when the case ends.
function directoryWith(t, files) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'sw-dsh-seal-b0-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [name, rows] of Object.entries(files)) writeFileSync(join(root, name), `${rows.join('\n')}\n`);
  return root;
}

const fileRows = (name, count) => Array.from({ length: count }, (_, index) => `${name} line ${index + 1}`);

// The `readFile` of the host over the files on disk as they are now: a fresh tree for every read, so a rewrite shows.
const readFromDisk = async (_agent, key, ranges) => ({
  read: readTreeWindows(createNodeWorkingTree({ path: nodePath, homeDir: null, cacheEntries: 4, cacheChars: 1_000_000 }), key, ranges, { fileBytes: ATTRIBUTION_LIMITS.fileBytes }),
  displayPath: key,
});

// One real load (`loadHandoffInto` over the checkout's `createUserMessage`) of the keep list `paths` of `root`, answered as the events `/sw-load` appends: the payload message and the read message.
async function loadedEvents(root, paths) {
  const agent = { model: { current: () => ({ provider: SELECTION.provider, model: SELECTION.model }) } };
  const delivery = { found: true, handoff_id: 7, load_token: 'sw-token', summary: 'The work so far.', paths_to_keep: paths };
  const { loaded, failed } = await loadHandoffInto({
    agent, session: {}, deliver: async () => delivery, kit: kitOf(), signal: new AbortController().signal, token: 'sw-token',
    cwdOf: () => root, readFile: readFromDisk,
  });
  assert.equal(failed, undefined, failed?.reason);
  const [payload, read] = loaded.messages.map(message => ({ ...userMessage({ text: 'placeholder' }), data: message }));
  return { payload, read, loaded };
}

// A mode-on session that started with a load: `[system, payload, read, follow-up, ...one turn of steps]`, the load's messages before the first request's header. The turn's text is padded by `BULK` so that it outweighs the B of the held blocks and the quote has savings to pass on.
async function loadedSession(root, paths, { steps = LONG_STEPS } = {}) {
  const { payload, read, loaded } = await loadedEvents(root, paths);
  const followUp = userMessage({ text: 'Handoff sw-token is loaded.' });
  const { events } = turnOf({ steps, bulk: BULK });
  return { ...sessionOver([systemMessage(), payload, read, followUp, ...events]), payload, read, loaded };
}

const keyOf = (root, name) => join(root, name);
const heldLines = (...numbers) => numbers;
const carrierOf = (session, before) => appendedSince(session, before).find(event => event.type === 'user/message');

test('the seal of a session that started with a load builds B against the evidence the load showed: a kept line unchanged in the Working Tree is not written again, a rewritten one is, and what the load never showed is', { skip }, async (t) => {
  const root = directoryWith(t, { 'kept.js': fileRows('kept.js', 20), 'other.js': fileRows('other.js', 6) });
  const { session, read } = await loadedSession(root, [{ path: 'kept.js', lines: [[3, 8]] }, { path: 'other.js', lines: [[1, 2]] }]);
  const key = keyOf(root, 'kept.js');
  const before = session.seq;
  const { seal } = sealOver(session, {
    readFile: readFromDisk, readUnobserved: readFromDisk,
    // What the session holds of the files: the lines the load showed, one line the model read later, and a line of the other file past what the load showed.
    surfaceView: () => viewHolding({ paths: new Map([[key, [3, 4, 5, 6, 7, 8, 12]], [keyOf(root, 'other.js'), [1, 2, 4]]]) }),
  });
  const shownBefore = JSON.stringify(read.data.source);
  writeFileSync(key, `${fileRows('kept.js', 20).map((row, index) => (index + 1 === 5 ? 'kept.js line 5 rewritten' : row)).join('\n')}\n`);

  await preStep(seal, session);

  const carrier = carrierOf(session, before);
  assert.deepEqual(carrier.data.source.paths, [
    { path: key, displayPath: key, totalLines: 20, write: [[5, 'kept.js line 5 rewritten'], [12, 'kept.js line 12']] },
    { path: keyOf(root, 'other.js'), displayPath: keyOf(root, 'other.js'), totalLines: 6, write: [[4, 'other.js line 4']] },
  ], 'the shown lines that stand are carried by the load, the rewritten, the later-read and the unshown ones by B');
  assert.deepEqual(carrier.data.source.removed, undefined);
  assert.equal(JSON.stringify(read.data.source), shownBefore, 'B₀ is the load message\'s own source, which the seal leaves as it was');
  assert.deepEqual(session.surface.nodes.slice(0, 4), [0, 1, 2, 3], 'the prefix, the load\'s messages among it, stays on the surface in its order');
});

test('a path the load kept follows the carried semantics against the evidence it showed: a path the session no longer holds is removed, and one whose file is gone is unreadable with its shown lines withdrawn', { skip }, async (t) => {
  const root = directoryWith(t, { 'kept.js': fileRows('kept.js', 20), 'other.js': fileRows('other.js', 6) });
  const { session } = await loadedSession(root, [{ path: 'kept.js', lines: [[3, 8]] }, { path: 'other.js', lines: [[1, 2]] }]);
  const key = keyOf(root, 'kept.js');
  const before = session.seq;
  const { seal } = sealOver(session, {
    readFile: readFromDisk, readUnobserved: readFromDisk,
    surfaceView: () => viewHolding({ paths: new Map([[key, [3, 4, 5, 6, 7, 8]]]) }),
  });
  rmSync(key);

  await preStep(seal, session);

  const { source } = carrierOf(session, before).data;
  assert.deepEqual(source.paths, [{ path: key, displayPath: key, state: 'unreadable', reason: 'missing', withdraw: heldLines(3, 4, 5, 6, 7, 8) }]);
  assert.deepEqual(source.removed, [keyOf(root, 'other.js')]);
});

test('the quote and the commit read B against the same evidence the load showed: the attempt keeps the estimate of the B the commit then writes, nothing for kept lines that stand and the price of the rewritten line alone', { skip }, async (t) => {
  const root = directoryWith(t, { 'kept.js': fileRows('kept.js', 20) });
  const key = keyOf(root, 'kept.js');
  const held = () => viewHolding({ paths: new Map([[key, [3, 4, 5, 6, 7, 8]]]) });

  const standing = await loadedSession(root, [{ path: 'kept.js', lines: [[3, 8]] }]);
  const standingBefore = standing.session.seq;
  await preStep(sealOver(standing.session, { readFile: readFromDisk, readUnobserved: readFromDisk, surfaceView: held }).seal, standing.session);
  const [standingAttempt] = appendedSince(standing.session, standingBefore);
  assert.equal(standingAttempt.data.quote.bEst, 0, 'the lines the load showed and the tree still holds cost the carrier nothing');
  assert.deepEqual(carrierOf(standing.session, standingBefore).data.source.paths, []);

  const rewritten = await loadedSession(root, [{ path: 'kept.js', lines: [[3, 8]] }]);
  writeFileSync(key, `${fileRows('kept.js', 20).map((row, index) => (index + 1 === 5 ? 'kept.js line 5 rewritten' : row)).join('\n')}\n`);
  const rewrittenBefore = rewritten.session.seq;
  await preStep(sealOver(rewritten.session, { readFile: readFromDisk, readUnobserved: readFromDisk, surfaceView: held }).seal, rewritten.session);
  const [rewrittenAttempt] = appendedSince(rewritten.session, rewrittenBefore);
  const { paths } = carrierOf(rewritten.session, rewrittenBefore).data.source;
  assert.deepEqual(paths.map(entry => entry.write), [[[5, 'kept.js line 5 rewritten']]], 'the commit writes the rewritten line alone');
  assert.equal(rewrittenAttempt.data.quote.bEst, pricedB(paths), 'the quote priced the very B the commit wrote');
  assert.ok(rewrittenAttempt.data.quote.bEst > 0);
});

test('B₂ is built by the machinery of B₁: the second seal of a session that started with a load carries against the load and the first carrier, a line the first carrier wrote standing and one rewritten since written again', { skip }, async (t) => {
  const root = directoryWith(t, { 'kept.js': fileRows('kept.js', 20) });
  const key = keyOf(root, 'kept.js');
  const rewrite = (row5, row6 = 'kept.js line 6') => writeFileSync(key, `${fileRows('kept.js', 20).map((row, index) => (index + 1 === 5 ? row5 : index + 1 === 6 ? row6 : row)).join('\n')}\n`);
  const { session } = await loadedSession(root, [{ path: 'kept.js', lines: [[3, 8]] }]);
  const services = { readFile: readFromDisk, readUnobserved: readFromDisk, surfaceView: () => viewHolding({ paths: new Map([[key, [3, 4, 5, 6, 7, 8]]]) }) };
  const { seal } = sealOver(session, services);
  rewrite('kept.js line 5 second');
  const first = session.seq;
  await preStep(seal, session);
  assert.deepEqual(carrierOf(session, first).data.source.paths.map(entry => entry.write), [[[5, 'kept.js line 5 second']]]);

  // The model works on for another range's worth of steps; line 6 is rewritten meanwhile and line 5 stays as the first carrier wrote it.
  const more = turnOf({ turn: 2, steps: LONG_STEPS, bulk: BULK });
  for (const event of more.events) session.append(event.type, event.data, event.surfaceOp === undefined ? undefined : { surfaceOp: event.surfaceOp });
  rewrite('kept.js line 5 second', 'kept.js line 6 third');
  const second = session.seq;
  await preStep(seal, session);

  assert.deepEqual(carrierOf(session, second).data.source.paths.map(entry => entry.write), [[[6, 'kept.js line 6 third']]],
    'line 5 stands as the first carrier wrote it, the lines the load showed stand, line 6 is new');
});

test('evidence inside the victim range is no baseline: a later load\'s read message is withdrawn with its range, so its lines are written in full while the initial load\'s stay carried by it', { skip }, async (t) => {
  const root = directoryWith(t, { 'kept.js': fileRows('kept.js', 20), 'later.js': fileRows('later.js', 8) });
  const first = await loadedEvents(root, [{ path: 'kept.js', lines: [[3, 8]] }]);
  const later = await loadedEvents(root, [{ path: 'later.js', lines: [[1, 4]] }]);
  const opening = turnOf({ steps: 1 });
  const working = turnOf({ turn: 2, steps: LONG_STEPS, bulk: BULK });
  const { session } = sessionOver([
    systemMessage(), first.payload, first.read, userMessage({ text: 'Handoff is loaded.' }), ...opening.events, later.payload, later.read, ...working.events,
  ]);
  const before = session.seq;
  const { seal } = sealOver(session, {
    readFile: readFromDisk, readUnobserved: readFromDisk,
    surfaceView: () => viewHolding({ paths: new Map([[keyOf(root, 'kept.js'), [3, 4, 5, 6, 7, 8]], [keyOf(root, 'later.js'), [1, 2, 3, 4]]]) }),
  });

  await preStep(seal, session);

  const { source } = carrierOf(session, before).data;
  assert.deepEqual(source.paths.map(entry => [entry.path, entry.write.map(([number]) => number)]), [[keyOf(root, 'later.js'), [1, 2, 3, 4]]]);
  assert.ok(!source.paths.some(entry => entry.path === keyOf(root, 'kept.js')), 'the initial load\'s lines stand');
});

// ── The session state ────────────────────────────────────────────────────────

const toolOf = key => CARRIER_TABLE.stateItems.find(item => item.key === key).tool;
// The session's tool list with the tool of each item named in `keys` beside the one every test session lists.
const toolsFor = (...keys) => [...TOOLS, ...keys.map(key => ({ name: toolOf(key), description: `The ${toolOf(key)} tool.`, parameters: { type: 'object', properties: {} } }))];
// The items that stand for a tool of the session: the git state stands for none and is read by `readGit`.
const ALL_KEYS = CARRIER_TABLE.stateItems.filter(({ tool }) => tool !== undefined).map(({ key }) => key);
const ALL_TOOLS = toolsFor(...ALL_KEYS);
// What the host's `readState(session)` answers for `values`, `{ key: value }`: the cut and a read for each item named, answering its value.
const stateRead = (values, asOfSeq = 9) => () => ({ asOfSeq, items: Object.fromEntries(Object.entries(values).map(([key, value]) => [key, () => value])) });
// A summary usage whose uncached share stays under the alert, so the seal writes no diagnostic of its own.
const QUIET_USAGE = { inputTokens: 100, outputTokens: 5, cacheReadTokens: 900, cacheWriteTokens: 0 };
const TODO_A = [{ content: 'Write the tests', status: 'completed' }, { content: 'Ship it', status: 'in_progress' }];
const AGENTS = [{ id: 'agent-1', label: 'review the parser' }];
const JOBS = [{ id: 'bash-1a2b', label: 'npm run watch' }, { id: 'bash-3c4d', label: 'npm test' }];
const FULL = { workingDirectory: '/repo/app', subagents: AGENTS, jobs: JOBS, todos: TODO_A };
// A section of a carrier's reminder, B or the state block, given its text as the block of its own it renders as after a blank line, and the block right behind it: the closing sentence where the carrier has the user's lines after the reminder.
function sectionOf(carrier, text) {
  const blocks = unframed(carrier.data.content);
  const at = blocks.findIndex(block => block.text === `\n\n${text}`);
  assert.ok(at >= 0, 'the section is a block of its own');
  return { block: blocks[at], behind: blocks[at + 1] };
}
const sealedCarrier = (session, before) => appendedSince(session, before).find(event => event.type === 'user/message');
const stateLines = lines => lines.filter(line => line.includes('inner_'));

// A seal over one padded turn that lists `tools`, with `anchors` as the extra fields of earlier carriers on its surface and `readGit` the host's read of the git state; answers the carrier it commits and the stderr lines.
async function sealingWith(t, { values = FULL, tools = ALL_TOOLS, anchors = [], readState = stateRead(values), asOfSeq, readGit, signal } = {}) {
  const { events } = turnOf({ steps: LONG_STEPS, bulk: BULK, tools });
  const { session } = sessionOver([systemMessage(), userMessage({ text: 'earlier ask' }), requestHeader(), ...anchors.map(carrierShowing), ...events]);
  const before = session.seq;
  const { seal } = sealOver(session, { readState: asOfSeq === undefined ? readState : stateRead(values, asOfSeq), readGit, llm: answeringSlots(QUIET_USAGE) });
  const lines = await stderrOf(t, async () => { await preStep(seal, session, signal === undefined ? {} : { signal }); });
  return { session, before, lines, carrier: sealedCarrier(session, before) };
}

// A carrier an earlier seal left on the surface: its source holds the extra fields `extra` gives, `state`; a source that does not render, which a seal never wrote, has the text of a bare carrier.
function carrierShowing(extra = {}) {
  const source = { kind: INNER_SEAL_KIND, v: 1, slots: [], paths: [], ...extra };
  const message = userMessage({ text: 'earlier seal' });
  let content;
  try {
    content = renderCarrier(source, CARRIER_TABLE);
  } catch {
    const { state, ...bare } = source;
    content = renderCarrier(bare, CARRIER_TABLE);
  }
  return { ...message, data: { ...message.data, content, source } };
}
const shows = (items, asOfSeq = 3) => ({ state: { asOfSeq, items } });

test('the carrier shows the state the host reads at the commit after the body: each item the session lists a tool for, in full the first time, its source keeping the cut and every value as read, while an item that is empty and never shown, one whose tool is not listed and one the host cannot read are left out and a state with no item to show leaves no field', { skip }, async (t) => {
  const rows = [
    ['every item', ALL_TOOLS, FULL, ALL_KEYS],
    ['the working directory beside lists with nothing in them', ALL_TOOLS, { workingDirectory: '/repo', subagents: [], jobs: [], todos: null }, ['workingDirectory']],
    ['lists with nothing in them alone', ALL_TOOLS, { subagents: [], jobs: [], todos: [] }, []],
    ['items whose tools are not listed', toolsFor('jobs', 'todos'), FULL, ['jobs', 'todos']],
    ['no state tool listed', TOOLS, FULL, []],
    ['items the host cannot read', ALL_TOOLS, { jobs: JOBS }, ['jobs']],
  ];
  for (const [why, tools, values, shown] of rows) {
    const { carrier, lines } = await sealingWith(t, { tools, values, asOfSeq: 41 });
    const { source } = carrier.data;
    assert.deepEqual(stateLines(lines), [], `${why}: nothing is a diagnostic`);
    assert.equal(Object.hasOwn(source, 'state'), shown.length > 0, why);
    assert.deepEqual(carrier.data.content, renderCarrier(source, CARRIER_TABLE), `${why}: the body is the source rendered`);
    if (shown.length === 0) continue;
    assert.equal(source.state.asOfSeq, 41, why);
    assert.deepEqual(Object.keys(source.state.items), shown, `${why}: the shown items in the items' order`);
    for (const key of shown) {
      const value = values[key] === null ? [] : values[key];
      assert.deepEqual(source.state.items[key], { value }, `${why}: ${key} in full, as read`);
    }
    const { block, behind } = sectionOf(carrier, renderState(source.state, CARRIER_TABLE.stateItems));
    assert.ok(block.text.includes(STATE_WORDING.heading(41)), `${why}: the block stands under the cut`);
    assert.equal(behind.text, `\n\n${CARRIER_WORDING.closing}`, `${why}: the closing sentence follows it`);
  }
});

test('a carrier the range replaces leaves the comparison: the value it showed is shown again whole', { skip }, async () => {
  const h1 = userMessage({ text: 'earlier ask' });
  const old = carrierShowing(shows({ jobs: { value: JOBS } }));
  const { events } = turnOf({ steps: LONG_STEPS, bulk: BULK, tools: ALL_TOOLS });
  const checkpoint = compactCheckpoint({ startSeq: h1.seq, endSeq: h1.seq });
  const { session, seqOf } = sessionOver([systemMessage(), h1, old, ...events, checkpoint]);
  const before = session.seq;
  const { seal } = sealOver(session, { readState: stateRead({ jobs: JOBS }, 90), llm: answeringSlots(QUIET_USAGE) });
  await preStep(seal, session);

  assert.equal(appendedSince(session, before)[1].data.range[0], seqOf(old), 'the old carrier is in the range');
  assert.deepEqual(sealedCarrier(session, before).data.source.state, { asOfSeq: 90, items: { jobs: { value: JOBS } } });
});

test('the state is read once, at the commit, and is no term of the quote: the host is read after the attempt is recorded, the quote is the one a host reading no state gets, and no todo estimate is recorded', { skip }, async () => {
  const quoteWith = async (readState) => {
    const { events } = turnOf({ steps: LONG_STEPS, bulk: BULK, tools: ALL_TOOLS });
    const { session } = sessionOver([systemMessage(), ...events]);
    const before = session.seq;
    const { seal } = sealOver(session, { readState: readState(session, before), llm: answeringSlots(QUIET_USAGE) });
    await preStep(seal, session);
    return { quote: appendedSince(session, before)[0].data.quote, carrier: sealedCarrier(session, before) };
  };
  const reads = [];
  const read = await quoteWith((session, before) => () => {
    reads.push(typesSince(session, before));
    return stateRead({ ...FULL, todos: [{ content: 'x'.repeat(5000), status: 'pending' }] })();
  });
  const none = await quoteWith(() => () => ({ asOfSeq: 0, items: {} }));
  assert.equal(reads.length, 1, 'one read for the seal');
  assert.deepEqual(reads[0], [INNER_ATTEMPT_RECORD_TYPE], 'at the commit: the attempt is recorded, its call, the prune and the carrier not yet');
  assert.deepEqual(read.quote, none.quote, 'the quote is the same whatever the host would show');
  assert.equal(Object.hasOwn(read.quote, 'todoEst'), false);
  assert.equal(read.quote.sEst, read.quote.lA - read.quote.bEst - read.quote.cEst);
  assert.ok(Object.hasOwn(read.carrier.data.source, 'state'));
});

// ── The git state ────────────────────────────────────────────────────────────

const GIT = '## main...origin/main [ahead 1]\n M lib/a.js\n?? notes.md\n4f2a9c1 fix the thing';
const GIT_ITEM = CARRIER_TABLE.stateItems.find(item => item.key === 'git');
// The host's read of the git state answering `text` after a turn of the event loop, and the calls it took.
const gitReading = (text = GIT) => {
  const calls = [];
  const readGit = async (session, signal) => {
    calls.push({ session, signal });
    await new Promise(resolve => setImmediate(resolve));
    return text;
  };
  return { calls, readGit };
};

test('the git state is read before the commit\'s synchronous stretch and carried as the last item, whatever tools the session lists: the host\'s state is read after it, the value stands as read and the block ends on it', { skip }, async (t) => {
  const order = [];
  const { calls, readGit } = gitReading();
  const reading = async (session, signal) => { order.push('git'); return readGit(session, signal); };
  const controller = new AbortController();
  const readState = () => { order.push('state'); return stateRead(FULL, 41)(); };
  const { carrier, lines, session } = await sealingWith(t, { readGit: reading, readState, signal: controller.signal });

  assert.deepEqual(order, ['git', 'state']);
  assert.equal(calls.length, 1, 'one read for the seal');
  assert.equal(calls[0].session, session, 'the session whose carrier it is');
  const { source } = carrier.data;
  assert.deepEqual(Object.keys(source.state.items), [...ALL_KEYS, 'git']);
  assert.deepEqual(source.state.items.git, { value: GIT });
  assert.equal(source.state.asOfSeq, 41, 'the cut is the host\'s state read');
  assert.deepEqual(carrier.data.content, renderCarrier(source, CARRIER_TABLE));
  assert.ok(sectionOf(carrier, renderState(source.state, CARRIER_TABLE.stateItems)).block.text.endsWith(`${GIT_ITEM.label}\n${GIT}`), 'the block ends on the git text under its label');
  assert.deepEqual(stateLines(lines), []);

  const alone = await sealingWith(t, { tools: TOOLS, values: {}, readGit: gitReading().readGit });
  assert.deepEqual(Object.keys(alone.carrier.data.source.state.items), ['git'], 'it stands for no tool the session must list');
});

// ── The estimate of each slot's original text a seal keeps ───────────────────────────────────────────────

// The pair the quote below reads: ASCII and CJK characters at different prices, powers of two so that every token count is exact. A range of `INNER_QUOTE.minSteps` counted steps of `turnOf` still quotes as worth sealing under it.
const SOURCE_CTP = { ascii: 1 / 1024, cjk: 1 / 512, version: 1 };

test('a committed seal keeps, on each slot, the tokens of the range\'s messages it summarized under the pair its quote read, and the slot detail reads them: the pruned original is out, the replacement the call saw and the canonical request text are in, and the frozen slice is the text', { skip }, async () => {
  const { events, replies } = turnOf({ toolSteps: [1] });
  const original = events.find(event => event.type === 'tool/result');
  const replacement = prunedResult(original, { text: 'pruned once' });
  events.splice(events.indexOf(original) + 1, 0, replacement);
  // Step 3 reads in two scripts, four CJK characters and one ASCII one; step 2 as the log has it changed after the slice was frozen.
  replies[2].data.message.content[0].text = '好好好好x';
  const { session, seqOf } = sessionOver([systemMessage(), ...events]);
  const live = session.snapshotEvents();
  const frozen = live.map(event => (event === live[seqOf(replies[1])] ? { ...event, data: { ...event.data, message: { ...event.data.message, content: [{ type: 'text', text: 'frozen reply 1.2' }] } } } : event));
  const { monitor, seal } = sealOver(session, { ctpOf: () => SOURCE_CTP, readSession: async () => ({ events: frozen }) });
  const before = session.seq;

  await preStep(seal, session);

  const carrier = appendedSince(session, before).find(event => event.type === 'user/message');
  // By hand: step 1 holds `reply 1.1`, the call `read{}` and the replacement `pruned once`, the original `result 1.1` being no part of what the call saw; step 2 the frozen 16 characters; step 3 one ASCII and four CJK characters; the others `reply 1.n`.
  const expected = [(9 + 6 + 11) * 1024, 16 * 1024, 1 * 1024 + 4 * 512, ...Array(5).fill(9 * 1024)];
  assert.deepEqual(carrier.data.source.slots.map(slot => slot.sourceTokens), expected);
  assert.deepEqual(carrier.data.content, renderCarrier(carrier.data.source, CARRIER_TABLE), 'the body is the source rendered, which says nothing of the estimate');

  const access = accessAfter(session, monitor);
  const [attempt] = (await access.rows(session.id)).attempts;
  const details = await Promise.all(carrier.data.source.slots.map(slot => access.slot(session.id, attempt.id, slot.seqs[0])));
  assert.deepEqual(details.map(detail => detail.usage.sourceTokens), expected, 'the slot detail reads what the carrier kept');
});

// ── The one summary of a pause ───────────────────────────────────────────────────────────────────────────────

// A turn whose last reply also calls the turn skeleton, the call logged and answered with success: a handoff that has begun, its range paused from that call.
const SKELETON_CALL = { type: 'tool-call', id: 'skeleton-1', name: 'get_turn_skeleton', arguments: '{}' };
const SKELETON_RESULT = 'the skeleton';
function pausedTurnOf(options) {
  const turn = turnOf(options);
  const last = turn.replies.at(-1);
  last.data.message.content.push(SKELETON_CALL);
  const call = toolCall({ callId: SKELETON_CALL.id, name: SKELETON_CALL.name, turn: last.data.turn, step: last.data.step });
  const result = { ...toolResult({ callId: SKELETON_CALL.id, text: SKELETON_RESULT, turn: last.data.turn, step: last.data.step }), sourceEventSeqs: [call.seq] };
  turn.events.splice(turn.events.indexOf(last) + 1, 0, call, result);
  return { ...turn, result };
}
// The reply that calls the skeleton, its logged call and its result answered with success, as one step of `turn` holds them.
function skeletonExchangeOf({ turn, step, id = SKELETON_CALL.id, failed = false }) {
  const reply = assistantMessage({ text: 'fetching', toolCalls: [{ ...SKELETON_CALL, id }], turn, step });
  const call = toolCall({ callId: id, name: SKELETON_CALL.name, turn, step });
  const result = { ...toolResult({ callId: id, text: failed ? 'Error: no skeleton' : SKELETON_RESULT, isError: failed, turn, step }), sourceEventSeqs: [call.seq] };
  return { reply, call, result };
}
// The messages of a user's slash invocation of the handoff skill as the host writes them: the user's own message, which is the gesture alone or, `mixed`, the gesture inside the user's words about the task, a message the harness injects beside it, and the skill's instructions after both.
const slashOf = ({ mixed = false } = {}) => [
  userMessage({ text: mixed ? 'keep working on the task, and /sw-handoff when done' : '/sw-handoff next: keep the tests' }), userMessage({ text: 'the catalog', kind: 'skill-catalog' }),
  userMessage({ text: 'skill body', kind: 'skill-invocation', name: 'sw-handoff', form: 'instructions' }),
];
// The seal over `session` with every read a quote or a commit makes counted, so a pre-step that prices or commits nothing shows no read.
function countingSealOver(session, overrides = {}) {
  const reads = [];
  const built = sealOver(session, {
    cRatio: () => { reads.push('cRatio'); return RATIO; },
    readFile: async (...args) => { reads.push('readFile'); return emptyRead(...args); },
    readUnobserved: async (...args) => { reads.push('readUnobserved'); return emptyRead(...args); },
    readState: () => { reads.push('readState'); return { asOfSeq: 0, items: {} }; },
    readGit: async () => { reads.push('readGit'); return null; },
    ...overrides,
  });
  return { ...built, reads };
}

test('a paused range is summarized once as it stands before the handoff began, whatever its count of steps: the attempt record, the call record and an end that is summarized with the slots, and no prune, no carrier, no quote and no read of held files, state or git', { skip }, async () => {
  for (const steps of [2, INNER_QUOTE.minSteps + 2]) {
    const { events, replies } = pausedTurnOf({ steps });
    const { session, seqOf } = sessionOver([systemMessage(), ...events], `paused-${steps}`);
    const before = session.seq;
    const nodes = [...session.surface.nodes];
    // The last reply calls the skeleton: the handoff begins with it, and it and its result are no part of the range or the request.
    const range = afterPrefix(session).slice(0, steps - 1);
    const llm = answeringSlots();
    const { seal, reads, monitor } = countingSealOver(session, { llm });

    const { answer, nextCalls } = await preStep(seal, session);

    assert.equal(answer, NEXT_DECISION, 'the decision next() answers is returned as it is');
    assert.deepEqual(monitor.live(session.id), [], 'no entry stays live');
    assert.equal(nextCalls, 1);
    assert.equal(llm.calls.length, 1, `${steps} steps: one summary call`);
    assert.deepEqual(typesSince(session, before), SUMMARIZED);
    const [attempt, record, end] = appendedSince(session, before);
    assert.deepEqual(attempt.data.range, { first: range[0], last: range.at(-1), count: range.length });
    assert.equal('quote' in attempt.data, false, 'no quote is priced');
    assert.equal(record.data.attempt, attempt.seq, 'the call record names the attempt');
    assert.deepEqual(record.data.range, range);
    // By hand: each slot is its reply, `reply 1.n`; every character is ASCII, priced under `ELIGIBLE_CTP`.
    const sourceChars = index => `reply 1.${index + 1}`.length;
    assert.deepEqual(end.data, {
      v: 1, attempt: attempt.seq, outcome: 'summarized', reason: '',
      slots: replies.slice(0, steps - 1).map((reply, index) => ({ seqs: [seqOf(reply)], labels: [CARRIER_WORDING.labels.assistant], text: `summary ${index + 1}`, sourceTokens: sourceChars(index) * 1024 })),
      verbatimSeqs: [],
    });
    assert.equal(llm.calls[0].messages.some(message => message.content.some(block => block.type === 'tool-call')), false, 'no call of the skeleton is sent without its result');
    assert.deepEqual(session.surface.nodes, nodes, 'nothing is replaced');
    assert.deepEqual(reads, [], 'no ratio, no held file, no state and no git state is read');
  }
});

test('a pause is summarized once: a pre-step whose range holds the end of a summary, a refetch of the skeleton inside the same pause included, requests nothing and appends nothing, though the steps counted reach the seal\'s minimum', { skip }, async () => {
  const { events } = pausedTurnOf({ steps: INNER_QUOTE.minSteps + 1 });
  const { session } = sessionOver([systemMessage(), ...events]);
  const llm = answeringSlots();
  const { seal } = sealOver(session, { llm });
  await preStep(seal, session);
  assert.equal(llm.calls.length, 1);
  const after = session.seq;

  // The loop goes on and the model fetches the skeleton again, the call logged and answered with success, still with no payload after the first call.
  const refetch = assistantMessage({ text: 'again', toolCalls: [{ id: 'skeleton-2', name: 'get_turn_skeleton' }], turn: 2, step: 1 });
  session.append(refetch.type, refetch.data, { surfaceOp: refetch.surfaceOp });
  const again = toolCall({ callId: 'skeleton-2', name: 'get_turn_skeleton', turn: 2, step: 1 });
  const againCall = session.append(again.type, again.data);
  const answered = toolResult({ callId: 'skeleton-2', text: SKELETON_RESULT, turn: 2, step: 1 });
  session.append(answered.type, answered.data, { surfaceOp: answered.surfaceOp, sourceEventSeqs: [againCall.seq] });
  const refetched = session.seq;
  const { answer, nextCalls } = await preStep(seal, session);

  assert.equal(answer, NEXT_DECISION);
  assert.equal(nextCalls, 1);
  assert.equal(llm.calls.length, 1, 'no second summary');
  assert.equal(session.seq, refetched, 'nothing is appended');
  assert.ok(refetched > after);
});

test('whether a pause stands is read from the slice the seal froze, not from the live log: a live pause the frozen copy does not hold summarizes nothing, and a pause that lands while the slice is read does not turn the seal into a summary', { skip }, async () => {
  // The frozen copy answers the skeleton's call with an error, so it holds no pause, and its two steps are short of a seal.
  const failedSkeleton = event => (event.type === 'tool/result' && event.data.message.toolCallId === SKELETON_CALL.id
    ? { ...event, data: { ...event.data, message: { ...event.data.message, isError: true } } }
    : event);
  const { events: pausedEvents } = pausedTurnOf({ steps: 2 });
  const { session: paused } = sessionOver([systemMessage(), ...pausedEvents], 'frozen-without-pause');
  const pausedBefore = paused.seq;
  const idle = answeringSlots();
  const held = sealOver(paused, { llm: idle, readSession: async () => ({ events: paused.snapshotEvents().map(failedSkeleton) }) });

  const stepped = await preStep(held.seal, paused);

  assert.equal(stepped.answer, NEXT_DECISION);
  assert.equal(stepped.nextCalls, 1);
  assert.equal(idle.calls.length, 0, 'no summary of a pause the slice does not hold');
  assert.equal(paused.seq, pausedBefore, 'nothing is appended');

  // The pause is appended to the live log while the slice is read: the slice, taken before it, holds the steps of a seal and no pause.
  const { events } = turnOf();
  const { session } = sessionOver([systemMessage(), ...events], 'frozen-before-pause');
  let landed = null;
  const sealed = sealOver(session, {
    readSession: async () => {
      const slice = session.snapshotEvents();
      const { reply, call, result } = skeletonExchangeOf({ turn: 2, step: 1 });
      session.append(reply.type, reply.data, { surfaceOp: reply.surfaceOp });
      const logged = session.append(call.type, call.data);
      session.append(result.type, result.data, { surfaceOp: result.surfaceOp, sourceEventSeqs: [logged.seq] });
      landed = session.seq;
      return { events: slice };
    },
  });

  await preStep(sealed.seal, session);

  assert.deepEqual(typesSince(session, landed), SEALED);
});

test('the range of a pause stops at the start the frozen slice gives, not at the start of the live log: a message the frozen copy holds as the handoff skill\'s instructions ends the range ahead of it, where the live log holds an ordinary request', { skip }, async () => {
  const turn = pausedTurnOf({ steps: 4, open: false });
  const request = userMessage({ text: 'keep going' });
  turn.events.splice(turn.events.indexOf(turn.replies[2]) - 1, 0, request);
  const { session, seqOf } = sessionOver([systemMessage(), ...turn.events], 'frozen-start');
  const instructions = { kind: 'skill-invocation', name: 'sw-handoff', form: 'instructions' };
  const frozen = session.snapshotEvents().map(event => (event.seq === seqOf(request) ? { ...event, data: { ...event.data, source: instructions } } : event));
  const before = session.seq;
  const llm = answeringSlots();
  const { seal } = sealOver(session, { llm, readSession: async () => ({ events: frozen }) });

  await preStep(seal, session);

  // The live log starts the handoff at the step that calls the skeleton, so its range would run through the request and the reply after it.
  const range = turn.replies.slice(0, 2).map(seqOf);
  const [attempt, record, end] = appendedSince(session, before);
  assert.deepEqual(record.data.range, range);
  assert.deepEqual(attempt.data.range, { first: range[0], last: range[1], count: 2 });
  assert.deepEqual(end.data.slots.map(slot => slot.seqs), range.map(seq => [seq]));
});

test('the facts of a pause\'s summary read as one summarized row and its call detail: no carrier, no context change and no trigger, the response the call answered and the end record named among the records', { skip }, async () => {
  const { events } = pausedTurnOf({ steps: 2 });
  const { session } = sessionOver([systemMessage(), ...events]);
  const before = session.seq;
  const { seal, monitor } = sealOver(session);
  await preStep(seal, session);
  const [attempt, record, end] = appendedSince(session, before);

  const [row] = rowsAfter(session, monitor.live(session.id));
  const call = await accessAfter(session, monitor).call(session.id, attempt.seq);

  assert.deepEqual([row.id, row.status, row.endedAt, row.slots, row.contextChange, row.trigger], [attempt.seq, 'summarized', end.time, null, null, null]);
  assert.deepEqual([row.reason, call.row.reason], [null, null], 'the end record\'s empty reason is no reason, in the list and in the detail');
  assert.equal(row.call.state, 'received');
  assert.deepEqual([call.row.status, call.ids.start, call.ids.call, call.ids.end, call.ids.carrier], ['summarized', attempt.seq, record.seq, end.seq, null]);
  assert.equal(call.row.call.state, 'received');
});

test('a handoff the log holds adds its entry after the messages of an entered step and of no other: a reject, a step the host cancelled meanwhile, a switch turned off and an entry already on the surface go back as they were', { skip }, async () => {
  const handoff = [alertAt(1), verdictAt(2, 1, 'HANDOFF')];
  const session = { id: 's-entry', surface: { nodes: [] } };
  let facts = handoff;
  let enabled = true;
  const { seal } = sealOver(session, {
    readMode: () => ({ mode: 'off', locked: false }), handoffView: () => viewOfFacts(facts, session.surface.nodes), autoHandoffEnabled: () => enabled, autoEntryText: () => 'the entry\'s text',
  });
  const taken = [{ id: 'u-1' }];
  const enter = { kind: 'enter', messages: taken, startsRequestSeries: true };
  const step = async (decision, { signal = new AbortController().signal, during } = {}) => seal({ agent: { id: session.id, session }, messages: taken, turn: 2, step: 1, signal, modelSelection: SELECTION }, async () => { during?.(); return decision; });

  const entered = await step(enter);
  assert.deepEqual(Object.keys(entered), Object.keys(enter), 'the fields of the others\' decision');
  assert.equal(entered.startsRequestSeries, true);
  assert.deepEqual(entered.messages.slice(0, 1), taken, 'the messages the step took stay first');
  assert.equal(entered.messages.length, 2);
  assert.deepEqual([entered.messages[1].source.kind, entered.messages[1].content], [AUTO_HANDOFF_KIND, [{ type: 'text', text: 'the entry\'s text' }]]);

  const reject = { kind: 'reject' };
  assert.equal(await step(reject), reject);
  const host = new AbortController();
  assert.equal(await step(enter, { signal: host.signal, during: () => host.abort(new Error('the user cancelled')) }), enter, 'a cancel during the downstream listeners');
  enabled = false;
  assert.equal(await step(enter), enter, 'the switch is read when the entry would be added');
  enabled = true;
  session.surface.nodes = [3];
  facts = [...handoff, inputAt(3, 'entry')];
  assert.equal(await step(enter), enter, 'an entry on the surface is not added again');
});

test('under the mode a judged handoff gets its entry from a step that found the switch on once the downstream listeners were done, whatever the switch was when it began', { skip }, async () => {
  const facts = [alertAt(1), verdictAt(2, 1, 'HANDOFF')];
  const session = { id: 's-judged-reopened', surface: { nodes: [] } };
  let enabled = false;
  const { seal } = sealOver(session, { eventFacts: () => new Map(), handoffView: () => viewOfFacts(facts, session.surface.nodes), autoHandoffEnabled: () => enabled, autoEntryText: () => 'the entry\'s text' });
  const enter = { kind: 'enter', messages: [] };
  const answer = await seal({ agent: { id: session.id, session }, messages: [], turn: 2, step: 1, signal: new AbortController().signal, modelSelection: SELECTION }, async () => { enabled = true; return enter; });
  assert.equal(answer.messages.length, 1, 'the entry is added');
});

test('a session that is not under the mode calls the gate once the other listeners have decided: eligible after an enter with the messages the step took, not eligible after a reject or a cancel, what next answered goes back as it is and a gate that throws ends the step with its error', { skip }, async () => {
  const session = { id: 's-gate-off', snapshotEvents: () => [], surface: { nodes: [] } };
  const asked = [];
  let gateAnswer = async (request) => { asked.push(request); return null; };
  const { seal } = sealOver(session, { readMode: () => ({ mode: 'off', locked: false }), gate: request => gateAnswer(request) });
  const taken = [{ id: 'u-1' }, { id: 'u-2' }];
  const step = async (decision, { signal = new AbortController().signal } = {}) => seal({ agent: { id: session.id, session }, messages: taken, turn: 2, step: 1, signal, modelSelection: SELECTION }, async () => decision);

  const enter = { kind: 'enter', messages: taken, startsRequestSeries: true };
  assert.equal(await step(enter), enter, 'the decision of the others, whatever fields it holds');
  assert.equal(asked.length, 1);
  assert.deepEqual([asked[0].session, asked[0].modelSelection, asked[0].claimedMessages], [session, SELECTION, taken], 'over the messages the step took');
  assert.equal(asked[0].signal.aborted, false);
  assert.equal(asked[0].eligible, true);

  assert.equal(await step({ kind: 'reject' }) !== undefined, true);
  const cancelled = new AbortController();
  cancelled.abort(new Error('the user cancelled'));
  await step(enter, { signal: cancelled.signal });
  assert.deepEqual(asked.map(request => request.eligible), [true, false, false], 'a rejected step and a cancelled one are told they have no right to ask');

  const refusal = new Error('the gate refused');
  gateAnswer = async () => { throw refusal; };
  await assert.rejects(step(enter), error => error === refusal);
});

// ── A judged handoff's step ────────────────────────────────────────────────────────────────────────────────

const WALLET_ALERT_RECORD = 'plugin:session-watcher/wallet-alert';
// The records a judged handoff leaves in the log of `session` as the gate writes them: the wallet reminder and the gate's `HANDOFF` verdict on it.
function handoffLogged(session) {
  const alertSeq = fixture.store.appendPluginRecord(session, WALLET_ALERT_RECORD, { v: 1, epoch: 0, lap: 1, lamp: 'green', L: 1, bDefault: 1, u: 1, br: 1 });
  fixture.store.appendPluginRecord(session, INNER_CALL_RECORD_TYPE, innerCall({ purpose: 'handoff-gate', gateVerdict: { alertSeq, decision: 'HANDOFF' } }).data);
  return alertSeq;
}

test('a session that is not under the mode adds the entry of the HANDOFF its gate writes in the same step, after the messages the step took', { skip }, async () => {
  const { session } = sessionOver([systemMessage(), ...turnOf({ steps: 2 }).events], 'plain-written');
  const taken = [{ id: 'u-1' }];
  const { seal } = sealOver(session, {
    readMode: () => ({ mode: 'off', locked: false }), autoHandoffEnabled: () => true, autoEntryText: () => 'the entry\'s text',
    gate: async () => { handoffLogged(session); return { decision: 'HANDOFF' }; },
  });
  const answer = await seal({ agent: { id: session.id, session }, messages: taken, turn: 2, step: 1, signal: new AbortController().signal, modelSelection: SELECTION }, async () => ({ kind: 'enter', messages: taken }));
  assert.deepEqual(answer.messages.slice(0, 1), taken);
  assert.equal(answer.messages[1].source.kind, AUTO_HANDOFF_KIND);
});

test('under the mode a judged handoff with the switch on prices no quote, takes no seal and its entry follows in the step, and with the switch off the quote is priced and seals as it would', { skip }, async () => {
  const run = async (enabled) => {
    const { session } = sessionOver([systemMessage(), ...turnOf().events], `inner-judged-${enabled}`);
    handoffLogged(session);
    const before = session.seq;
    const llm = answeringSlots();
    const { seal, reads } = countingSealOver(session, { llm, autoHandoffEnabled: () => enabled, autoEntryText: () => 'the entry\'s text' });
    const answer = await seal({ agent: { id: session.id, session }, messages: [], turn: 2, step: 1, signal: new AbortController().signal, modelSelection: SELECTION }, async () => NEXT_DECISION);
    return { answer, llm, reads, types: typesSince(session, before) };
  };
  const on = await run(true);
  assert.deepEqual([on.llm.calls.length, on.types, on.answer.messages.length], [0, [], 1]);
  assert.deepEqual(on.reads, [], 'no ratio, no held file, no state and no git state is read to price a quote');
  const off = await run(false);
  assert.deepEqual([off.llm.calls.length, off.types, off.answer.messages.length], [1, SEALED, 0]);
  assert.ok(off.reads.includes('cRatio'), 'the quote reads the ratio it prices under');
});

// ── The quote leaves recalled content out ────────────────────────────────────

const PRUNED_PATH = '/repo/a.js';
const PRUNED_LINES = [[2, 'beta'], [3, 'gamma']];
// A kit whose carriers carry the pruned record of two lines of `PRUNED_PATH`, as the seal's `createUserMessage` extras write it.
const pruningKit = () => kitOf({
  createUserMessage: input => llmPackage.createUserMessage({ ...input, pruned: prunedRecordOf({ files: [{ path: PRUNED_PATH, tier: 'S', lines: PRUNED_LINES }], skills: [] }) }),
});
// One step after the first seal as the loop logs it, in turn 2: the step's start, its model request with `calls`, the dispatch and the result of each call and the step's end. `resultOf(call)` builds a call's result event where it is not the default text.
function stepAfter(step, { text, calls = [], resultOf } = {}) {
  const request = assistantMessage({ turn: 2, step, text, toolCalls: calls });
  const dispatched = calls.map(({ id, name, arguments: args }) => toolCall({ turn: 2, step, callId: id, name, arguments: args }));
  const answers = calls.map(call => resultOf?.(call) ?? toolResult({ turn: 2, step, callId: call.id, text: `result of ${call.id}` }));
  return { request, answers, events: [stepStart({ turn: 2, step }), request, ...dispatched, ...answers, stepEnd({ turn: 2, step })] };
}
const appendLogged = (session, events) => {
  for (const event of events) session.append(event.type, event.data, event.surfaceOp === undefined ? undefined : { surfaceOp: event.surfaceOp });
};

// A summary that reports the usage a call records, so no seal here writes a usage gap.
const SUMMARY_USAGE = { inputTokens: 100, outputTokens: 7, totalTokens: 807, cacheReadTokens: 700, cacheWriteTokens: 0 };
// The replacement a pruner appends for the result `original` stands for, as it writes it (`prunedResult`): the original's data with only the content swapped, replacing and citing the node at its seq. Answers the appended event.
function prunerReplacement(session, original) {
  const { turn, step, message } = original.data;
  const stored = session.snapshotEvents().find(event => event.type === 'tool/result' && event.data.turn === turn && event.data.step === step && event.data.message.toolCallId === message.toolCallId);
  return session.append('tool/result', { ...stored.data, message: { ...stored.data.message, content: [{ type: 'text', text: 'pruned' }] } },
    { surfaceOp: { op: 'replace', startSeq: stored.seq, endSeq: stored.seq }, sourceEventSeqs: [stored.seq] });
}

// The working directory the first seal's state block shows when a case gives it `readState` and a turn that lists the tool.
const STATE_DIRECTORY = '/repo/app';
// A session whose first seal has committed over an answered turn 1 (`turn` the options of its `turnOf`) and that then logged turn 2: the user's ask and one step for each of `kinds`. A `pure` step reads an event of turn 1 back, a `mixed` one that and a `grep`, a `tool` one only a `grep`, a `reread` one the lines `PRUNED_LINES` of `a.js` and a `shell` one by a `bash` call, which only the Attribution Record of the call says where the seal is given a reader of records, a `state` one `working_directory` answered with `STATE_DIRECTORY` and a `stale` one with another path, an `ordinary` one nothing. `replaced(steps)` names the results the pruner has replaced by the time of the second pre-step. Answers the pre-step of the second seal over `overrides` and what it appended, with `replacements` the appended replacement of each result replaced, by the original it stands for.
async function secondSeal(id, kinds, { replaced = () => [], turn, ...overrides } = {}) {
  const first = answeredTurnOf(turn);
  const { session, seqOf } = sessionOver([systemMessage(), ...first.events], id);
  const { seal, services } = sealOver(session, { kit: pruningKit(), llm: answeringSlots(SUMMARY_USAGE), ...overrides });
  await preStep(seal, session);
  const target = seqOf(first.replies[0]);
  const ask = userMessage({ text: 'please carry on' });
  const steps = kinds.map((kind, at) => {
    const step = at + 1;
    const event = { id: `e${step}`, name: 'sw_event_read', arguments: JSON.stringify({ seq: target }) };
    const grep = { id: `g${step}`, name: 'grep', arguments: '{}' };
    const read = { id: `r${step}`, name: 'read', arguments: JSON.stringify({ file_path: 'a.js' }) };
    const shell = { id: `b${step}`, name: 'bash', arguments: JSON.stringify({ command: 'sed -n 2,3p /repo/a.js' }) };
    const directory = { id: `d${step}`, name: 'working_directory', arguments: '{}' };
    const directoryIs = text => ({ id: callId }) => toolResult({ turn: 2, step, callId, text });
    const reread = ({ id: callId }) => readResult({ callId, turn: 2, step, path: PRUNED_PATH, lines: PRUNED_LINES });
    const built = {
      ordinary: () => stepAfter(step, { text: `ordinary ${step}` }),
      tool: () => stepAfter(step, { text: `tool ${step}`, calls: [grep] }),
      pure: () => stepAfter(step, { text: `recall ${step}`, calls: [event] }),
      mixed: () => stepAfter(step, { text: `mixed ${step}`, calls: [event, grep] }),
      reread: () => stepAfter(step, { text: `reread ${step}`, calls: [read], resultOf: reread }),
      shell: () => stepAfter(step, { text: `shell ${step}`, calls: [shell] }),
      state: () => stepAfter(step, { text: `state ${step}`, calls: [directory], resultOf: directoryIs(STATE_DIRECTORY) }),
      stale: () => stepAfter(step, { text: `stale ${step}`, calls: [directory], resultOf: directoryIs('/repo/elsewhere') }),
    }[kind]();
    return { kind, ...built };
  });
  appendLogged(session, [turnStart({ turn: 2 }), ask, ...steps.flatMap(step => step.events)]);
  const replacements = new Map(replaced(steps).map(original => [original, prunerReplacement(session, original)]));
  const before = session.seq;
  const run = await preStep(seal, session);
  return { session, services, steps, ask, left: first.replies.at(-1), before, replacements, ...run, appended: appendedSince(session, before) };
}
// The characters of what the quote prices of a second range: the answer of turn 1 and `kept` events, with the user's ask, which holds its text beside its message.
const pricedChars = ({ left, ask, kept }) => requestCharsOf([left, ...kept]) + ask.data.content[0].text.length;
// The events of the steps as the surface holds them: a result a pruner replaced stands as its replacement.
const keptOf = (steps, replacements = new Map()) => steps.flatMap(({ request, answers }) => [request, ...answers]).map(event => replacements.get(event) ?? event);

test('a pure step is counted out of the quote and its content out of A: the snapshot keeps the actual steps and records the pure ones, the formula reads the net steps, and A leaves out the recall\'s result, the pure request\'s own message and nothing else', { skip }, async () => {
  const kinds = ['ordinary', 'tool', 'ordinary', 'ordinary', 'ordinary', 'ordinary', 'pure', 'mixed', 'pure'];
  const { steps, ask, left, appended } = await secondSeal('net-steps', kinds);

  assert.deepEqual(appended.map(event => event.type), SEALED);
  const { quote } = appended[0].data;
  const [pure1, mixed, pure2] = [steps[6], steps[7], steps[8]];
  assert.equal(quote.n, kinds.length + 1, 'the actual steps: the answer turn 1 left and each step of turn 2');
  assert.equal(quote.pureN, 2);
  const net = quote.n - quote.pureN;
  assert.equal(quote.cEst, INNER_QUOTE.cPerStep * net, 'C is estimated for the net steps');
  assert.equal(quote.kappa, kappaOf(net, RATIO, KAPPA_PRESETS.E2), 'the tolerance of the net steps');
  const omitted = [pure1.request, ...pure1.answers, pure2.request, ...pure2.answers, mixed.answers[0]];
  const kept = keptOf(steps).filter(event => !omitted.includes(event));
  assert.equal(quote.lA, pricedChars({ left, ask, kept }) / ELIGIBLE_CTP.ascii, 'A holds the mixed request\'s own message, its other tool\'s result and the user\'s ask');
  assert.ok(kept.includes(mixed.request) && kept.includes(mixed.answers[1]));
});

test('S1 a step that reads the session state its block shows is counted out of the quote like any recall and its content out of A, and a step whose answer differs from the block is an ordinary step, kept', { skip }, async () => {
  const kinds = ['ordinary', 'tool', 'ordinary', 'ordinary', 'ordinary', 'ordinary', 'state', 'stale', 'state'];
  const { steps, ask, left, appended } = await secondSeal('state-recall', kinds, { turn: { tools: toolsFor('workingDirectory') }, readState: stateRead({ workingDirectory: STATE_DIRECTORY }) });

  assert.deepEqual(appended.map(event => event.type), SEALED);
  const { quote } = appended[0].data;
  assert.deepEqual([quote.n, quote.pureN], [kinds.length + 1, 2]);
  const [state1, stale, state2] = [steps[6], steps[7], steps[8]];
  const omitted = [state1.request, ...state1.answers, state2.request, ...state2.answers];
  const kept = keptOf(steps).filter(event => !omitted.includes(event));
  assert.equal(quote.lA, pricedChars({ left, ask, kept }) / ELIGIBLE_CTP.ascii, 'A leaves out the recalls and holds the step whose answer differs');
  assert.ok(kept.includes(stale.request) && kept.includes(stale.answers[0]));
});

test('the quote\'s steps gate reads the net steps: a range whose actual steps pass INNER_QUOTE.minSteps and whose net steps do not is not sealed, and the same range with steps that are no recall seals', { skip }, async () => {
  const pure = Array.from({ length: 3 }, () => 'pure');
  const declined = await secondSeal('gate-declined', ['ordinary', 'ordinary', 'ordinary', 'ordinary', 'tool', ...pure]);
  assert.equal(declined.appended.length, 0, 'nothing is appended');
  assert.equal(declined.nextCalls, 1);
  assert.equal(declined.services.llm.calls.length, 1, 'no summary beyond the first seal\'s');

  const control = await secondSeal('gate-control', ['ordinary', 'ordinary', 'ordinary', 'ordinary', 'tool', 'tool', 'tool', 'tool']);
  assert.deepEqual(control.appended.map(event => event.type), SEALED);
  assert.deepEqual([control.appended[0].data.quote.n, control.appended[0].data.quote.pureN], [9, 0]);
});

test('a result the pruner replaced stays out of A by the call it answers and stays in A where its call is no recall: the replacement of a recall\'s result in a pure and in a mixed request is left out, the replacement of any other result is priced as it stands', { skip }, async () => {
  const kinds = ['ordinary', 'tool', 'ordinary', 'ordinary', 'ordinary', 'ordinary', 'pure', 'mixed', 'tool'];
  const { appended, steps, ask, left, replacements } = await secondSeal('replaced', kinds, {
    replaced: ([, tool, , , , , pure, mixed]) => [pure.answers[0], mixed.answers[0], mixed.answers[1], tool.answers[0]],
  });
  const [, tool, , , , , pure, mixed] = steps;

  assert.deepEqual(appended.map(event => event.type), SEALED);
  const { quote } = appended[0].data;
  assert.deepEqual([quote.n, quote.pureN], [kinds.length + 1, 1]);
  const standing = event => replacements.get(event) ?? event;
  const omitted = [pure.request, pure.answers[0], mixed.answers[0]].map(standing);
  const kept = keptOf(steps, replacements).filter(event => !omitted.includes(event));
  assert.ok(replacements.size === 4 && omitted.slice(1).every(event => event.data.message.content[0].text === 'pruned'));
  assert.ok([mixed.answers[1], tool.answers[0]].every(answer => kept.includes(standing(answer))), 'the replaced results of calls that are no recall are priced');
  assert.equal(quote.lA, pricedChars({ left, ask, kept }) / ELIGIBLE_CTP.ascii);
});

test('a request still unknown at the quote is an ordinary step: it is not counted pure, its own message stays in A, and the result of a call it already proved a recall is left out', { skip }, async (t) => {
  const kinds = ['ordinary', 'ordinary', 'ordinary', 'ordinary', 'ordinary', 'tool', 'tool', 'ordinary'];
  const first = answeredTurnOf();
  const { session, seqOf } = sessionOver([systemMessage(), ...first.events], 'unknown-step');
  const { seal } = sealOver(session, { llm: answeringSlots(SUMMARY_USAGE) });
  await preStep(seal, session);
  const target = seqOf(first.replies[0]);
  const ask = userMessage({ text: 'please carry on' });
  const steps = kinds.map((kind, at) => (kind === 'tool'
    ? stepAfter(at + 1, { text: `tool ${at + 1}`, calls: [{ id: `g${at + 1}`, name: 'grep', arguments: '{}' }] })
    : stepAfter(at + 1, { text: `ordinary ${at + 1}` })));
  // The last step's request holds two event reads; the second was never dispatched or answered, so the request is unknown while the first is a recall.
  const open = stepAfter(kinds.length + 1, { text: 'unproved', calls: [{ id: 'a', name: 'sw_event_read', arguments: JSON.stringify({ seq: target }) }] });
  const second = assistantMessage({ turn: 2, step: kinds.length + 1, text: 'unproved', toolCalls: [{ id: 'a', name: 'sw_event_read', arguments: JSON.stringify({ seq: target }) }, { id: 'b', name: 'sw_event_read', arguments: JSON.stringify({ seq: target }) }] });
  appendLogged(session, [turnStart({ turn: 2 }), ask, ...steps.flatMap(step => step.events), stepStart({ turn: 2, step: kinds.length + 1 }), second, open.events[2], open.answers[0]]);
  const before = session.seq;
  // The unanswered call leaves the range's tool pairing unbalanced, so the seal fails at its commit; the quote the attempt was opened with stands in its record.
  await stderrOf(t, async () => { await failingPreStep(seal, session); });

  const appended = appendedSince(session, before);
  assert.equal(appended[0].type, INNER_ATTEMPT_RECORD_TYPE, 'the unknown step is counted, so the net steps pass the gate and the seal is attempted');
  const { quote } = appended[0].data;
  assert.deepEqual([quote.n, quote.pureN], [kinds.length + 2, 0]);
  const kept = [...keptOf(steps), second];
  assert.equal(quote.lA, pricedChars({ left: first.replies.at(-1), ask, kept }) / ELIGIBLE_CTP.ascii, 'its message is priced and the proved call\'s result is not');
});

test('the quote reads a call by its Attribution Record, whatever the tool: a re-read of pruned lines by `read` or by `bash` is a recall whose messages A leaves out where the store holds its record for this session, and none where it holds none, throws or no reader is given', { skip }, async (t) => {
  const kinds = [...Array.from({ length: 7 }, () => 'ordinary'), 'reread', 'shell'];
  const records = { '2:8:r8': recordOf({ read: [{ path: PRUNED_PATH, lines: PRUNED_LINES }] }), '2:9:b9': recordOf({ read: [{ path: PRUNED_PATH, lines: PRUNED_LINES }] }) };
  const asked = [];
  const attributionOf = sessionId => (toolUseId) => { asked.push([sessionId, toolUseId]); return records[toolUseId] ?? null; };
  const resolved = await secondSeal('reread-resolved', kinds, { attributionOf });
  const { quote } = resolved.appended[0].data;
  assert.deepEqual([quote.n, quote.pureN], [10, 2]);
  assert.ok(asked.length > 0 && asked.every(([sessionId]) => sessionId === resolved.session.id), `the reader is asked by the session of the quote: ${JSON.stringify(asked)}`);
  const [one, two] = resolved.steps.slice(-2);
  const kept = keptOf(resolved.steps).filter(event => ![one.request, ...one.answers, two.request, ...two.answers].includes(event));
  assert.equal(quote.lA, pricedChars({ left: resolved.left, ask: resolved.ask, kept }) / ELIGIBLE_CTP.ascii);

  const lost = [
    ['no reader', undefined],
    ['a store with no record', attributionReaderOf({ recallAttribution: () => null })],
    ['a store that throws', attributionReaderOf({ recallAttribution: () => { throw new Error('the store is closed'); } })],
  ];
  for (const [why, reader] of lost) {
    let unresolved;
    const written = await stderrOf(t, async () => { unresolved = await secondSeal(`reread-lost-${why.replaceAll(' ', '-')}`, kinds, reader === undefined ? {} : { attributionOf: () => reader }); });
    const plain = unresolved.appended[0].data.quote;
    assert.deepEqual([plain.n, plain.pureN], [10, 0], `a read is no recall with ${why}`);
    assert.equal(plain.lA, pricedChars({ left: unresolved.left, ask: unresolved.ask, kept: keptOf(unresolved.steps) }) / ELIGIBLE_CTP.ascii, `every message of the range is priced with ${why}`);
    assert.deepEqual(written.filter(line => line.includes('inner_quote_failed')), [], `no failure is written for ${why}`);
  }
});

// ── The commit prunes by the seal's own scoring ──────────────────────────────

const SCORED_PATH = '/repo/src/scored.js';
const SCORED_ROWS = Array.from({ length: 6 }, (_, at) => `scored row ${at + 1} of the held file`);
const ALL_SCORED = SCORED_ROWS.map((_, at) => at + 1);
const textOfRows = rows => `${rows.join('\n')}\n`;
const rowsAt = (rows, numbers) => numbers.map(number => [number, rows[number - 1]]);
// The odd candidate lines, a selection that keeps some and prunes some.
const oddLines = ({ lines }) => lines.filter(number => number % 2 === 1);

// The files as the disk holds them, by key, which a read answers as the Working Tree does: the whole text and the windows of the ranges asked. Each key read is recorded in `reads`, and `after(key)` runs once the read has answered, so a test may rewrite a file between two reads.
function diskReading(files, { reads = [], after = () => {} } = {}) {
  return async (_agent, key, ranges) => {
    const text = files[key];
    reads.push(key);
    const answer = { read: { status: 'readable', text, ...windowsOf(text, ranges) }, displayPath: key };
    after(key);
    return answer;
  };
}

// A seal over one padded turn, behind the events `prior` an earlier seal left, whose surface view holds `held` (file key to line keys) and `skills` (name to text), every event of the session touching the resource keys `touches`, whose files are read from `files` at the commit and for the quote alike, and whose summary scores them as `scores`. The selector factory hands out `select(request)` and records each request in `asked` and the session of each factory call in `taken`; `overrides` replace any service. Answers the session, the seal and what the case reads back.
function pruningRig({ files = { [SCORED_PATH]: textOfRows(SCORED_ROWS) }, held = new Map([[SCORED_PATH, ALL_SCORED]]), skills = new Map(), touches = [], scores, select = oddLines, prior = [], after, id = 'pruning', ...overrides } = {}) {
  const { events } = turnOf({ steps: LONG_STEPS, bulk: BULK });
  const { session } = sessionOver([systemMessage(), ...prior, ...events], id);
  const asked = [];
  const taken = [];
  const reads = [];
  const { seal, services } = sealOver(session, {
    llm: answeringSlots(SUMMARY_USAGE, scores),
    surfaceView: () => viewHolding({ paths: held, skills, touched: new Map(session.snapshotEvents().map(event => [event.seq, touches])) }),
    readFile: diskReading(files, { reads, after }),
    readUnobserved: diskReading(files),
    selectLinesFor: (sessionId) => {
      taken.push(sessionId);
      return (request) => { asked.push(request); return select(request); };
    },
    ...overrides,
  });
  return { session, seal, services, asked, taken, reads, before: session.seq };
}

test('a file scored S writes only the candidate lines S selects: the source\'s write and B leave out the others, which stand with their text and the tier in the pruned record beside the source, the record rendered nowhere in the body, and the commit\'s selector is the one taken for the committing session over the whole text and the candidate numbers', { skip }, async () => {
  const { session, seal, asked, taken, before } = pruningRig({ scores: { [SCORED_PATH]: 'S' } });
  await preStep(seal, session);

  const carrier = sealedCarrier(session, before);
  assert.deepEqual(taken, [session.id, session.id], 'the quote and the commit each take the selector for the committing session');
  assert.deepEqual(asked.at(-1), { resourceKey: SCORED_PATH, text: textOfRows(SCORED_ROWS), lines: ALL_SCORED, tier: 'S' }, 'the commit\'s selection');
  const { source } = carrier.data;
  assert.deepEqual(source.paths[0].write, rowsAt(SCORED_ROWS, [1, 3, 5]), 'only the selected candidates are written');
  assert.deepEqual(carrier.data.pruned, { files: [{ path: SCORED_PATH, tier: 'S', lines: rowsAt(SCORED_ROWS, [2, 4, 6]) }], skills: [] });
  assert.deepEqual(prunedOf(carrier.data), carrier.data.pruned, 'the record decodes as it was written');
  assert.equal(Object.hasOwn(source, 'pruned'), false, 'the record is a field of the event beside the source, not of the source');
  assert.deepEqual(carrier.data.content, renderCarrier(source, CARRIER_TABLE), 'the body is the source rendered');
  const { block } = sectionOf(carrier, renderCarried(source));
  for (const number of [1, 3, 5]) assert.ok(block.text.includes(SCORED_ROWS[number - 1]), `B shows line ${number}`);
  for (const number of [2, 4, 6]) assert.ok(!block.text.includes(SCORED_ROWS[number - 1]), `B leaves out line ${number}`);
});

test('the summary slots are untouched by the pruned record: a note that quotes a pruned line is written as the summary gave it', { skip }, async () => {
  const quoting = recordingLlm((options) => {
    const count = Number(/slot numbers "1" to "(\d+)"/.exec(options.messages.at(-1).content[0].text)[1]);
    return summaryStream(Array.from({ length: count }, (_, index) => `note ${index + 1} quotes: ${SCORED_ROWS[1]}`), SUMMARY_USAGE, { [SCORED_PATH]: 'S' });
  });
  const { session, seal, before } = pruningRig({ llm: quoting });
  await preStep(seal, session);

  const carrier = sealedCarrier(session, before);
  assert.deepEqual(carrier.data.pruned.files[0].lines.map(([number]) => number), [2, 4, 6], 'the line is pruned');
  assert.ok(carrier.data.source.slots.every(slot => slot.text.endsWith(`quotes: ${SCORED_ROWS[1]}`)), 'and every slot still holds the note as given');
});

test('the commit reads each held file once and selects over the text of that read: a file rewritten after the read is not read again for the selection, and the quote\'s unobserved reads are no part of it', { skip }, async () => {
  const files = { [SCORED_PATH]: textOfRows(SCORED_ROWS) };
  const rewritten = textOfRows(SCORED_ROWS.map(row => `${row}, rewritten`));
  const { session, seal, asked, reads, before } = pruningRig({ files, scores: { [SCORED_PATH]: 'S' }, after: (key) => { files[key] = rewritten; } });
  await preStep(seal, session);

  assert.equal(files[SCORED_PATH], rewritten, 'fixture: the file changed once the commit had read it');
  assert.deepEqual(reads, [SCORED_PATH], 'one read of the file at the commit');
  assert.equal(asked.at(-1).tier, 'S', 'fixture: the last selection is the commit\'s');
  assert.equal(asked.at(-1).text, textOfRows(SCORED_ROWS), 'the selection saw the text of the read, not the rewritten one');
  const carrier = sealedCarrier(session, before);
  assert.deepEqual(carrier.data.source.paths[0].write, rowsAt(SCORED_ROWS, [1, 3, 5]), 'the windows and the selection are of one text');
  assert.deepEqual(carrier.data.pruned.files[0].lines, rowsAt(SCORED_ROWS, [2, 4, 6]));
});

// ── The prune arm ────────────────────────────────────────────────────────────

const ARM_PATH = '/repo/src/arm.js';
const ARM_ROWS = Array.from({ length: 18 }, (_, at) => `arm row ${at + 1} of the held file`);
// The lines of `ARM_PATH` the surface holds: the runs 1–4 and 15–18, and the lone line 9, an orphan (neither 8 nor 10 is held).
const ARM_HELD = [1, 2, 3, 4, 9, 15, 16, 17, 18];
// A selector that keeps every line asked for at tier A and the odd ones at any other tier.
const oddBelowA = ({ lines, tier }) => (tier === 'A' ? lines : lines.filter(number => number % 2 === 1));
const ZERO_PATH = '/repo/src/zero.js';
const ZERO_ROWS = Array.from({ length: 12 }, (_, at) => `zero row ${at + 1} of the held file`);
const MOVED_PATH = '/repo/src/moved.js';
const MOVED_ROWS = ['a row the earlier carrier never showed', 'a row an earlier carrier showed at another number'];
// The text of the tail a request asked the model.
const tailOf = options => options.messages.at(-1).content[0].text;

// What a consumer reads of the facts one seal appended, the attempt record apart from its rule name: the request and quote it shows, the scores the call recorded, the prune, the carrier with its pruned record and the tail the model was asked.
function readersOf(session, before, services) {
  const [attempt, record, prune, carrier] = appendedSince(session, before);
  const { pruneRule, ...shown } = attempt.data;
  return {
    named: Object.hasOwn(attempt.data, 'pruneRule') ? pruneRule : undefined,
    types: appendedSince(session, before).map(event => event.type),
    attempt: shown,
    scores: record.data.scores,
    prune: prune.data,
    carrier: { source: carrier.data.source, pruned: carrier.data.pruned, content: carrier.data.content, surfaceOp: carrier.surfaceOp, sourceEventSeqs: carrier.sourceEventSeqs },
    tail: services.llm.calls[0].messages.at(-1),
  };
}

// A selector over a file's rows: at a threshold the candidates in line order while their rows fit it, the first that does not fit ending the fill, as the fill of a file with no tree does; at tier S the odd candidates, at any other tier every candidate.
const rowFilling = ({ text, lines, tier, threshold }) => {
  if (threshold === undefined) return tier === 'S' ? lines.filter(number => number % 2 === 1) : lines;
  const rows = text.split('\n');
  const kept = [];
  let spent = 0;
  for (const number of lines) {
    spent += rows[number - 1].length;
    if (spent > threshold) break;
    kept.push(number);
  }
  return kept;
};
// A file one of whose rows alone passes the cap.
const WIDE_ROWS = ZERO_ROWS.map((row, at) => (at === 6 ? row.padEnd(MERGED_FILL_CAP + 1, '.') : row));

test('M1 M3 M10 M11 a seal with no setting commits by the merged rule and names `merged` on its attempt: a file scored S keeps the lines S selects, a file scored A the lines the cap\'s fill keeps, an isolated short line of it among them, a file the cap prunes whole stands pruned under B and is still listed at the summary tail, and the quote asks the selector at the cap', { skip }, async () => {
  const { session, seal, services, asked, before } = pruningRig({
    files: { [SCORED_PATH]: textOfRows(SCORED_ROWS), [ARM_PATH]: textOfRows(ARM_ROWS), [ZERO_PATH]: textOfRows(WIDE_ROWS) },
    held: new Map([[SCORED_PATH, ALL_SCORED], [ARM_PATH, ARM_HELD], [ZERO_PATH, [7]]]), touches: [SCORED_PATH, ARM_PATH, ZERO_PATH],
    scores: { [SCORED_PATH]: 'S', [ARM_PATH]: 'A' }, select: rowFilling,
  });
  await preStep(seal, session);

  const [attempt, , , carrier] = appendedSince(session, before);
  assert.equal(attempt.data.pruneRule, 'merged');
  const requestsOf = list => list.map(({ resourceKey, tier, threshold }) => `${resourceKey} ${tier ?? `cap ${threshold}`}`);
  assert.deepEqual(requestsOf(asked.slice(0, 3)).sort(), [`${ARM_PATH} cap 600`, `${SCORED_PATH} cap 600`, `${ZERO_PATH} cap 600`].sort(), 'the quote asks once for each file, at the cap');
  assert.deepEqual(requestsOf(asked.slice(3)).sort(), [`${ARM_PATH} cap 600`, `${SCORED_PATH} S`, `${ZERO_PATH} cap 600`].sort(), 'the commit asks at the score for the file scored S and at the cap for the others');
  const writeOf = path => carrier.data.source.paths.find(entry => entry.path === path).write;
  assert.deepEqual(writeOf(SCORED_PATH), rowsAt(SCORED_ROWS, [1, 3, 5]));
  assert.deepEqual(writeOf(ARM_PATH), rowsAt(ARM_ROWS, ARM_HELD), 'the isolated line 9 is no orphan to the merged rule');
  assert.equal(writeOf(ZERO_PATH), undefined);
  assert.deepEqual(carrier.data.pruned, {
    files: [
      { path: SCORED_PATH, tier: 'S', lines: rowsAt(SCORED_ROWS, [2, 4, 6]) },
      { path: ZERO_PATH, tier: 'B', lines: rowsAt(WIDE_ROWS, [7]) },
    ],
    skills: [],
  });
  assert.deepEqual([SCORED_PATH, ARM_PATH, ZERO_PATH].map(key => listsKey(tailOf(services.llm.calls[0]), key)), [true, true, true], 'the file the cap prunes whole stays in the list the model scores');
});

test('the mechanical arm commits by the rule whatever the model scored: reached under `split` from the checkpoint that opens the Epoch, a file scored A keeps the lines the selector chooses at S, the orphan is pruned beside the unselected, every pruned line stands under S, and a skill scored N is pruned as before', { skip }, async () => {
  const h1 = userMessage({ text: 'earlier ask' });
  const h2 = userMessage({ text: 'a second ask' });
  const checkpoint = compactCheckpoint({ startSeq: h1.seq, endSeq: h2.seq });
  const { session, seal, services, asked, before } = pruningRig({
    id: 'prune-arm-a', prior: [h1, h2, checkpoint], files: { [ARM_PATH]: textOfRows(ARM_ROWS) }, held: new Map([[ARM_PATH, ARM_HELD]]), skills: new Map([['tdd', 'TDD body']]),
    touches: [ARM_PATH, 'skill:tdd'], scores: { [ARM_PATH]: 'A', 'skill:tdd': 'N' }, select: oddBelowA, pruneSetting: 'split',
  });
  assert.equal(pruneArmOf('split', { sessionId: session.id, epochStart: () => session.snapshotEvents().find(event => event.data?.source?.kind === 'compact-checkpoint').seq }), 'mechanical', 'fixture: this session and this boundary fall to the mechanical arm');

  await preStep(seal, session);

  const [attempt, , , carrier] = appendedSince(session, before);
  assert.deepEqual([ARM_PATH, 'skill:tdd'].map(key => listsKey(tailOf(services.llm.calls[0]), key)), [true, true], 'the model was asked to score the file and the skill it scored');
  const request = { resourceKey: ARM_PATH, text: textOfRows(ARM_ROWS), lines: [1, 2, 3, 4, 15, 16, 17, 18], tier: 'S' };
  assert.deepEqual(asked, [request, request], 'the selector is asked at the quote and at the commit, each at S and for the lines no orphan leaves out, though the model scored the file A');
  assert.deepEqual(carrier.data.source.paths[0].write, rowsAt(ARM_ROWS, [1, 3, 15, 17]));
  assert.deepEqual(carrier.data.pruned, {
    files: [{ path: ARM_PATH, tier: 'S', lines: rowsAt(ARM_ROWS, [2, 4, 9, 16, 18]) }],
    skills: [{ name: 'tdd' }],
  });
  assert.equal(carrier.data.source.skills, undefined, 'the skill scored N is not written');
  assert.equal(attempt.data.pruneRule, 'mechanical');
});

test('a retried attempt records the rule on every attempt of the seal: the request a format failure closed and the one that answered both name it', { skip }, async () => {
  const llm = sequencedLlm(wrongFormat, answeringSlots(SUMMARY_USAGE).stream);
  const { session, seal, before } = pruningRig({ llm, pruneSetting: 'mechanical' });
  await preStep(seal, session);

  assert.equal(llm.calls.length, 2);
  const attempts = appendedSince(session, before).filter(event => event.type === INNER_ATTEMPT_RECORD_TYPE);
  assert.deepEqual(attempts.map(attempt => attempt.data.pruneRule), ['mechanical', 'mechanical']);
});

test('a pause\'s summary under a set arm names no rule and lists its held files whole: its attempt record has no `pruneRule`, and the file a seal\'s rule would prune of its only line stands in the tail', { skip }, async () => {
  const { events, replies } = pausedTurnOf({ steps: 3 });
  const { session, seqOf } = sessionOver([systemMessage(), ...events], 'paused-armed');
  const before = session.seq;
  const llm = answeringSlots(SUMMARY_USAGE);
  const files = { [ARM_PATH]: textOfRows(ARM_ROWS) };
  const { seal } = sealOver(session, {
    llm, pruneSetting: 'mechanical', surfaceView: () => viewHolding({ paths: new Map([[ARM_PATH, [9]]]), touched: new Map([[seqOf(replies[0]), [ARM_PATH]]]) }),
    readUnobserved: diskReading(files), readFile: diskReading(files),
  });
  await preStep(seal, session);

  assert.deepEqual(typesSince(session, before), SUMMARIZED);
  const [attempt] = appendedSince(session, before);
  assert.equal(Object.hasOwn(attempt.data, 'pruneRule'), false);
  assert.equal(listsKey(llm.calls[0].messages.at(-1).content[0].text, ARM_PATH), true);
});

// The B the quote prices of `ARM_PATH` written at `lines` and of the skill `tdd`, under `ELIGIBLE_CTP`.
const pricedArm = lines => renderCarried({
  paths: [{ path: ARM_PATH, displayPath: ARM_PATH, totalLines: ARM_ROWS.length, state: 'readable', write: rowsAt(ARM_ROWS, lines) }],
  skills: [{ name: 'tdd', text: 'TDD body' }],
}).length / ELIGIBLE_CTP.ascii;
// The quote's members that do not read B.
const ARM_QUOTE_UNPRICED = ['n', 'pureN', 'lA', 'cEst', 'cRatio', 'fee', 'kappa', 'preset'];

test('the mechanical quote prices the B of the lines the rule leaves, the merged quote that of the lines its cap\'s fill keeps, which here is every held line: with the request and every other input alike, a held file\'s isolated line and the lines the selector drops at S fall out of the mechanical estimate, and a skill a later score of N would prune stays in both', { skip }, async () => {
  const quoteOf = async (pruneSetting) => {
    const { session, seal, services, before } = pruningRig({
      files: { [ARM_PATH]: textOfRows(ARM_ROWS) }, held: new Map([[ARM_PATH, ARM_HELD]]), skills: new Map([['tdd', 'TDD body']]),
      touches: [ARM_PATH, 'skill:tdd'], scores: { 'skill:tdd': 'N' }, select: rowFilling, pruneSetting,
    });
    await preStep(seal, session);
    const [attempt, , , carrier] = appendedSince(session, before);
    assert.deepEqual([ARM_PATH, 'skill:tdd'].map(key => listsKey(tailOf(services.llm.calls[0]), key)), [true, true], 'the model was asked to score the file and the skill');
    return { quote: attempt.data.quote, pruned: carrier.data.pruned };
  };

  const unset = await quoteOf(undefined);
  const mechanical = await quoteOf('mechanical');

  assert.equal(unset.quote.bEst, pricedArm(ARM_HELD), 'with no setting the quote prices every held line the cap\'s fill keeps');
  assert.equal(mechanical.quote.bEst, pricedArm([1, 3, 15, 17]), 'the mechanical quote leaves out the orphan 9 and the lines the selector does not keep at S, and the skill stays');
  assert.deepEqual(mechanical.pruned.skills, [{ name: 'tdd' }], 'fixture: the seal prunes the skill the quote prices');
  for (const member of ARM_QUOTE_UNPRICED) assert.deepEqual(mechanical.quote[member], unset.quote[member], member);
});

test('one strategy serves the quote and the commit: the B the mechanical quote priced is the B of the very source the carrier committed', { skip }, async () => {
  const { session, seal, before } = pruningRig({
    files: { [ARM_PATH]: textOfRows(ARM_ROWS) }, held: new Map([[ARM_PATH, ARM_HELD]]), pruneSetting: 'mechanical',
  });
  await preStep(seal, session);

  const [attempt, , , carrier] = appendedSince(session, before);
  assert.ok(carrier.data.pruned.files[0].lines.length > 0, 'fixture: the commit prunes lines');
  assert.equal(attempt.data.quote.bEst, renderCarried(carrier.data.source).length / ELIGIBLE_CTP.ascii);
});

// What the held list's surface holds and the range touches: three files and a skill. `ZERO_PATH` holds one isolated line the rule prunes whole, `ARM_PATH` some lines the selector keeps, and `MOVED_PATH` only a line an earlier carrier shows again, which leaves it no candidate.
const HELD_LIST = {
  held: new Map([[ZERO_PATH, [7]], [ARM_PATH, [1, 2, 3, 4]], [MOVED_PATH, [2]]]), skills: new Map([['tdd', 'TDD body']]),
  touches: [ZERO_PATH, ARM_PATH, MOVED_PATH, 'skill:tdd'],
};
// The mechanical seal over `HELD_LIST` behind a carrier that shows the moved file's line.
function heldListRig(overrides = {}) {
  const shown = carrierWith([{ path: MOVED_PATH, displayPath: MOVED_PATH, totalLines: 2, state: 'readable', write: [[1, MOVED_ROWS[1]]] }]);
  return pruningRig({
    prior: [userMessage({ text: 'earlier ask' }), requestHeader(), shown],
    files: { [ZERO_PATH]: textOfRows(ZERO_ROWS), [ARM_PATH]: textOfRows(ARM_ROWS), [MOVED_PATH]: textOfRows(MOVED_ROWS) },
    ...HELD_LIST, pruneSetting: 'mechanical', ...overrides,
  });
}

test('the mechanical arm lists no file whose every candidate it prunes: the file with an isolated line leaves the tail\'s held section while a file with a kept line, a file with no candidate and a skill stay', { skip }, async () => {
  const { session, seal, services, before } = heldListRig();
  await preStep(seal, session);

  const tail = tailOf(services.llm.calls[0]);
  assert.deepEqual([ZERO_PATH, ARM_PATH, MOVED_PATH, 'skill:tdd'].map(key => listsKey(tail, key)), [false, true, true, true]);
  const carrier = sealedCarrier(session, before);
  assert.deepEqual(carrier.data.pruned.files.map(({ path }) => path), [ZERO_PATH, ARM_PATH], 'fixture: the commit prunes the isolated line whole and part of the other file, and nothing of the file with no candidate');
  assert.deepEqual(carrier.data.source.paths.find(entry => entry.path === MOVED_PATH).omit, [2], 'fixture: the moved file\'s only written line is one an earlier carrier shows');
});

test('the retries of a seal ask with the held list the first request had, whatever the surface holds by then: the list filtered at the quote stands in each tail while the commit reads the surface as it is', { skip }, async () => {
  const llm = sequencedLlm(wrongFormat, wrongFormat, answeringSlots(SUMMARY_USAGE).stream);
  const later = '/repo/src/later.js';
  const files = { [ZERO_PATH]: textOfRows(ZERO_ROWS), [ARM_PATH]: textOfRows(ARM_ROWS), [MOVED_PATH]: textOfRows(MOVED_ROWS), [later]: 'a later row\n' };
  let rig;
  const touching = keys => new Map(rig.session.snapshotEvents().map(event => [event.seq, keys]));
  // The surface the quote read, then, from the next read on, one a frame has changed: another file held and touched, and the first's moved file and skill gone.
  const views = [
    () => viewHolding({ paths: HELD_LIST.held, skills: HELD_LIST.skills, touched: touching(HELD_LIST.touches) }),
    () => viewHolding({ paths: new Map([[ARM_PATH, [1, 2, 3, 4]], [later, [1]]]), touched: touching([ARM_PATH, later]) }),
  ];
  let reads = 0;
  rig = heldListRig({ llm, files, surfaceView: () => views[Math.min(reads++, views.length - 1)]() });
  await preStep(rig.seal, rig.session);

  assert.equal(llm.calls.length, 3);
  const tails = llm.calls.map(tailOf);
  assert.deepEqual(tails, [tails[0], tails[0], tails[0]]);
  assert.deepEqual([ZERO_PATH, ARM_PATH, MOVED_PATH, 'skill:tdd', later].map(key => listsKey(tails[2], key)), [false, true, true, true, false], 'the retry lists the keys the quote\'s list had, the later surface\'s file among none of them');
  assert.deepEqual(sealedCarrier(rig.session, rig.before).data.source.paths.map(entry => entry.path).sort(), [ARM_PATH, later].sort(), 'fixture: the commit reads the later surface');
});
