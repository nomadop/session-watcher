// test/dsh.source-driver.test.js — the DSH source driver: a session's snapshot and its live events as the
// HarnessFrames `SessionWatcher.applyHarnessFrame` consumes, with reducer diagnostics handed to the sink.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDshSourceDriver } from '../lib/harness/dsh/source-driver.js';
import { createFoldInputs } from '../lib/harness/dsh/recall-entries.js';
import { createRecallProjection } from '../lib/inner-seal/recall-projection.js';
import { completionsOf, recallsOf, verdictsOf } from './helpers/recall-stated.js';
import { eventFactOf } from '../lib/harness/dsh/event-facts.js';
import { createSourceFold } from '../lib/measurement/source-fold.js';
import {
  userMessage, assistantMessage, toolCall, toolResult, turnStart, turnEnd, stepStart, stepEnd, unknownEvent,
  sessionLog, innerSealCarrier, compactCheckpoint,
} from './helpers/dsh-events.js';
import {
  PRUNED_CARRIER, SESSION, clear, evidenceOver, fileRead, opening, pricedSeal, readCall, rereadStep, stepOf, tokens,
} from './helpers/dsh-settlement.js';
import { dshRig } from './helpers/attribution-fixtures.js';

const SESSION_ID = 'session-a';
const USAGE = {
  inputTokens: 5, outputTokens: 80, totalTokens: 9_725, cacheReadTokens: 9_600, cacheWriteTokens: 40,
};
const REPLAY = { transition: 'replace', sourceLocator: SESSION_ID, sourceObserved: true, captureMode: 'replay' };
const REWIND = { transition: 'rewind', sourceObserved: true, captureMode: 'replay' };
const LIVE = { transition: 'append', sourceObserved: true, captureMode: 'live' };

// A driver whose sink records every diagnostics array it is handed, in call order.
function recordingDriver() {
  const reported = [];
  const driver = createDshSourceDriver({
    sessionId: SESSION_ID, onDiagnostics: diagnostics => reported.push(diagnostics),
  });
  return { driver, reported };
}

// A frame with each Observation read as its event's seq beside its type, its lane left out: the lane has cases of its own (`The lane on the frames`).
const coordinates = batch => batch.map(observation => [observation.sourceOrdinal, observation.type]);
const readFrame = ({ batches, lane: _lane, ...frame }) => ({ ...frame, batches: batches.map(coordinates) });

// Each array the sink was handed, as each diagnostic's code beside the seq its message names.
const readReported = reported => reported.map(diagnostics => diagnostics.map(
  ({ code, message }) => [code, /\bseq (\d+)\b/.exec(message)?.[1]],
));

// One turn: the question, a step that reads a file and gets its result, and a step that answers.
function session() {
  const read = { id: 'call_read', name: 'read', arguments: '{"file_path":"src/parse.js"}' };
  return sessionLog([
    turnStart(),
    userMessage({ text: 'Where is parse defined?' }),
    stepStart({ step: 1 }),
    assistantMessage({ step: 1, toolCalls: [read], usage: USAGE }),
    toolCall({ step: 1, callId: read.id, name: read.name, arguments: read.arguments }),
    toolResult({ step: 1, callId: read.id, text: 'export function parse() {}' }),
    stepEnd({ step: 1 }),
    stepStart({ step: 2 }),
    assistantMessage({ step: 2, text: 'In src/parse.js.', usage: USAGE }),
    stepEnd({ step: 2 }),
    turnEnd(),
  ]);
}

// A tool result without the call id it answers, a known type out of its DSH shape.
function unpairedResult() {
  const event = toolResult({ callId: 'call_read', text: 'export function parse() {}' });
  delete event.data.message.toolCallId;
  return event;
}

// --- Snapshot ---

test('install yields one replace frame in replay mode whose locator is the session id', () => {
  const { driver, reported } = recordingDriver();
  assert.deepEqual(readFrame(driver.install(session())), {
    ...REPLAY,
    batches: [
      [[1, 'turn-boundary'], [1, 'text']],
      [[3, 'main-call'], [3, 'tool-use'], [3, 'usage']],
      [[5, 'tool-result']],
      [[8, 'main-call'], [8, 'text'], [8, 'usage']],
    ],
  });
  assert.deepEqual(reported, []);
});

test('snapshot diagnostics reach the sink at install', () => {
  const unmetered = assistantMessage({ text: 'Done.', usage: { inputTokens: 3, outputTokens: null } });
  const events = sessionLog([userMessage({ text: 'Where is parse defined?' }), unpairedResult(), unmetered]);
  const { driver, reported } = recordingDriver();
  assert.deepEqual(readFrame(driver.install(events)), {
    ...REPLAY, batches: [[[0, 'turn-boundary'], [0, 'text']], [[2, 'main-call']]],
  });
  assert.deepEqual(readReported(reported), [[['shape-violation', '1'], ['shape-violation', '2']]]);
});

// --- Bootstrap queue ---

test('events fed before install are queued and drain drops those the snapshot already covers', () => {
  const events = sessionLog([
    turnStart(),
    userMessage({ text: 'Where is parse defined?' }),
    unpairedResult(),
    assistantMessage({ text: 'In src/parse.js.', usage: USAGE }),
    turnEnd(),
  ]);
  const { driver, reported } = recordingDriver();
  for (const event of events.slice(1)) assert.equal(driver.feed(event), null, event.type);
  driver.install(events.slice(0, 3));
  assert.deepEqual(driver.drain().map(readFrame), [{ ...LIVE, batches: [[[3, 'main-call'], [3, 'text'], [3, 'usage']]] }]);
  // The snapshot reports the malformed result once; its queued copy is dropped without being reduced.
  assert.deepEqual(readReported(reported), [[['shape-violation', '2']]]);
});

test('an empty snapshot covers nothing, so drain keeps a queued seq 0 event', () => {
  const [question] = sessionLog([userMessage({ text: 'Where is parse defined?' })]);
  const { driver } = recordingDriver();
  assert.equal(driver.feed(question), null);
  assert.deepEqual(readFrame(driver.install([])), { ...REPLAY, batches: [] });
  assert.deepEqual(driver.drain().map(readFrame), [{ ...LIVE, batches: [[[0, 'turn-boundary'], [0, 'text']]] }]);
});

test('drained events become one live append frame each in seq order', () => {
  const events = session();
  const { driver } = recordingDriver();
  for (const event of events.slice(2)) driver.feed(event);
  driver.install(events.slice(0, 2));
  assert.deepEqual(driver.drain().map(readFrame), [
    { ...LIVE, batches: [[[3, 'main-call'], [3, 'tool-use'], [3, 'usage']]] },
    { ...LIVE, batches: [[[5, 'tool-result']]] },
    { ...LIVE, batches: [[[8, 'main-call'], [8, 'text'], [8, 'usage']]] },
  ]);
});

test('an event fed between install and drain leaves drain in seq order behind the earlier queue', () => {
  const events = session();
  const { driver } = recordingDriver();
  for (const event of events.slice(3, 6)) driver.feed(event);
  driver.install(events.slice(0, 3));
  for (const event of events.slice(6, 9)) assert.equal(driver.feed(event), null, event.type);
  assert.deepEqual(driver.drain().map(readFrame), [
    { ...LIVE, batches: [[[3, 'main-call'], [3, 'tool-use'], [3, 'usage']]] },
    { ...LIVE, batches: [[[5, 'tool-result']]] },
    { ...LIVE, batches: [[[8, 'main-call'], [8, 'text'], [8, 'usage']]] },
  ]);
});

// --- Live events ---

test('after drain feed yields frames directly', () => {
  const events = session();
  const { driver } = recordingDriver();
  driver.install(events.slice(0, 5));
  driver.drain();
  const frames = events.slice(5).map(event => driver.feed(event));
  assert.deepEqual(frames.map(frame => frame && readFrame(frame)), [
    { ...LIVE, batches: [[[5, 'tool-result']]] },
    null,
    null,
    { ...LIVE, batches: [[[8, 'main-call'], [8, 'text'], [8, 'usage']]] },
    null,
    null,
  ]);
});

test('an event without observations yields no frame', () => {
  const events = sessionLog([
    turnStart(), stepStart(), userMessage({ text: 'Injected context.', kind: 'session-watcher' }),
    unknownEvent(), stepEnd(), turnEnd(),
  ]);
  const { driver, reported } = recordingDriver();
  for (const event of events.slice(0, 3)) driver.feed(event);
  driver.install([]);
  assert.deepEqual(driver.drain(), []);
  for (const event of events.slice(3)) assert.equal(driver.feed(event), null, event.type);
  assert.deepEqual(reported, []);
});

test('a shape violation yields no frame and its diagnostic reaches the sink', () => {
  const [queued, live] = sessionLog([unpairedResult(), unpairedResult()]);
  const { driver, reported } = recordingDriver();
  driver.feed(queued);
  driver.install([]);
  assert.deepEqual(driver.drain(), []);
  assert.deepEqual(readReported(reported), [[['shape-violation', '0']]]);
  assert.equal(driver.feed(live), null);
  assert.deepEqual(readReported(reported), [[['shape-violation', '0']], [['shape-violation', '1']]]);
  const [[{ scope, code }]] = reported;
  assert.deepEqual({ scope, code }, { scope: 'dsh-transcript-observation', code: 'shape-violation' });
});

// --- Inner seals ---

// The session's turn with a carrier after its first step that withdraws the question and that step, but for the usage of the epoch's first call.
function sealedSession() {
  const read = { id: 'call_read', name: 'read', arguments: '{"file_path":"src/parse.js"}' };
  const head = [
    turnStart(),
    userMessage({ text: 'Where is parse defined?' }),
    stepStart({ step: 1 }),
    assistantMessage({ step: 1, toolCalls: [read], usage: USAGE }),
    toolCall({ step: 1, callId: read.id, name: read.name, arguments: read.arguments }),
    toolResult({ step: 1, callId: read.id, text: 'export function parse() {}' }),
    stepEnd({ step: 1 }),
  ];
  return sessionLog([
    ...head,
    innerSealCarrier({ sourceEventSeqs: head.slice(1).map(event => event.seq) }),
    stepStart({ step: 2 }),
    assistantMessage({ step: 2, text: 'In src/parse.js.', usage: USAGE }),
    stepEnd({ step: 2 }),
    turnEnd(),
  ]);
}

const WITHDRAWN = [[[3, 'main-call'], [3, 'tool-use'], [3, 'usage']], [[5, 'tool-result']]];

test('install folds a carrier in the snapshot into its one replace frame', () => {
  const { driver, reported } = recordingDriver();
  const frame = driver.install(sealedSession());
  assert.deepEqual(readFrame(frame), { ...REPLAY, batches: [...WITHDRAWN, [[9, 'main-call'], [9, 'text'], [9, 'usage']]] });
  assert.equal(frame.batches[1][0].effectsOnly, true);
  assert.deepEqual(reported, []);
});

test('a live carrier yields a replay rewind of the open epoch\'s folded batches, and later events append live', () => {
  const events = sealedSession();
  const { driver } = recordingDriver();
  driver.install(events.slice(0, 7));
  driver.drain();
  const frames = events.slice(7).map(event => driver.feed(event));
  assert.deepEqual(frames.map(frame => frame && readFrame(frame)), [
    { ...REWIND, batches: WITHDRAWN },
    null,
    { ...LIVE, batches: [[[9, 'main-call'], [9, 'text'], [9, 'usage']]] },
    null,
    null,
  ]);
  assert.equal(frames[0].batches[1][0].effectsOnly, true);
});

test('a carrier drained from the bootstrap queue rewinds as a live one does', () => {
  const events = sealedSession();
  const { driver } = recordingDriver();
  for (const event of events.slice(5)) driver.feed(event);
  driver.install(events.slice(0, 5));
  assert.deepEqual(driver.drain().map(readFrame), [
    { ...LIVE, batches: [[[5, 'tool-result']]] },
    { ...REWIND, batches: WITHDRAWN },
    { ...LIVE, batches: [[[9, 'main-call'], [9, 'text'], [9, 'usage']]] },
  ]);
});

// A compaction, then a carrier behind it that withdraws the epoch's step with its result.
function sealedAfterCheckpoint() {
  const read = { id: 'call_read', name: 'read', arguments: '{"file_path":"src/parse.js"}' };
  const closed = [turnStart(), userMessage({ text: 'Where is parse defined?' }), assistantMessage({ step: 1, text: 'Looking.', usage: USAGE })];
  const checkpoint = compactCheckpoint({ startSeq: closed[0].seq, endSeq: closed.at(-1).seq });
  const open = [
    assistantMessage({ step: 2, toolCalls: [read], usage: USAGE }),
    toolResult({ step: 2, callId: read.id, text: 'export function parse() {}' }),
    assistantMessage({ step: 3, text: 'In src/parse.js.', usage: USAGE }),
  ];
  return sessionLog([...closed, checkpoint, ...open, innerSealCarrier({ sourceEventSeqs: open.slice(0, 2).map(event => event.seq) })]);
}

test('a carrier in a later epoch rewinds that epoch alone: the frame holds the batches behind its boundary, the boundary left out, where the install holds the whole path', () => {
  const events = sealedAfterCheckpoint();
  const { driver } = recordingDriver();
  driver.install(events.slice(0, 7));
  driver.drain();
  const frame = driver.feed(events[7]);

  assert.deepEqual(readFrame(frame), {
    ...REWIND, batches: [[[4, 'main-call'], [4, 'tool-use'], [4, 'usage']], [[5, 'tool-result']], [[6, 'main-call'], [6, 'text'], [6, 'usage']]],
  });
  assert.equal(frame.batches[1][0].effectsOnly, true);
  assert.deepEqual(readFrame(recordingDriver().driver.install(events)).batches.map(batch => batch[0]), [
    [1, 'turn-boundary'], [2, 'main-call'], [3, 'epoch-boundary'], [4, 'main-call'], [5, 'tool-result'], [6, 'main-call'],
  ]);
});

// Several seals, with the input a request carries after a carrier in front of the call it is followed by: the head, the call behind each carrier and an unsealed call.
function resealedSession() {
  const read = n => ({ id: `call_read_${n}`, name: 'read', arguments: '{"file_path":"src/parse.js"}' });
  const usage = n => ({ ...USAGE, cacheReadTokens: 1_000 * n });
  const first = [turnStart(), userMessage({ text: 'Where is parse defined?' }), assistantMessage({ step: 1, toolCalls: [read(1)], usage: usage(1) }), toolResult({ step: 1, callId: 'call_read_1', text: 'export function parse() {}' }), assistantMessage({ step: 2, text: 'Looking.', usage: usage(2) })];
  const second = [userMessage({ text: 'ctx', kind: 'runtime-context' }), assistantMessage({ step: 3, toolCalls: [read(3)], usage: usage(3) }), toolResult({ step: 3, callId: 'call_read_3', text: 'export function parse() {}' }), assistantMessage({ step: 4, text: 'Found.', usage: usage(4) })];
  const firstSeal = innerSealCarrier({ sourceEventSeqs: first.slice(2).map(event => event.seq) });
  const secondSeal = innerSealCarrier({ sourceEventSeqs: second.map(event => event.seq) });
  return sessionLog([...first, firstSeal, ...second, secondSeal, userMessage({ text: 'ctx', kind: 'runtime-context' }), assistantMessage({ step: 5, text: 'Done.', usage: usage(5) })]);
}

const cacheReadsOf = frame => frame.batches.flat().filter(observation => observation.type === 'usage').map(observation => observation.usage.cacheRead);

test('the live feed, the snapshot and the bootstrap queue of the same cut stand on the same selected usages, the head and the call behind each carrier among them', () => {
  const events = resealedSession();
  const sealAt = events.findLastIndex(event => event.data?.source?.kind === 'session-watcher-inner-seal');

  const live = recordingDriver().driver;
  live.install(events.slice(0, 3));
  live.drain();
  const frames = events.slice(3).map(event => live.feed(event));
  const cold = recordingDriver().driver.install(events);
  const queued = recordingDriver().driver;
  for (const event of events.slice(2)) queued.feed(event);
  queued.install(events.slice(0, 2));
  const drained = queued.drain();

  // The first seal's post and the head stay through the second seal, whose own range took the calls between.
  assert.deepEqual(cacheReadsOf(frames[sealAt - 3]), [1_000, 3_000]);
  assert.deepEqual(cacheReadsOf(cold), [1_000, 3_000, 5_000], 'the unsealed call after the second carrier is a point of the cut');
  assert.deepEqual(readFrame(drained.findLast(frame => frame.transition === 'rewind')).batches, readFrame(frames[sealAt - 3]).batches);
  assert.deepEqual(readFrame(cold).batches, [...readFrame(frames[sealAt - 3]).batches, ...frames.slice(sealAt - 2).filter(Boolean).flatMap(frame => readFrame(frame).batches)]);
});

// --- Invariants ---

test('install twice, drain before install or a missing diagnostics sink fails the invariant', () => {
  const { driver } = recordingDriver();
  driver.install([]);
  assert.throws(() => driver.install([]), /dsh source driver invariant/);
  assert.throws(() => recordingDriver().driver.drain(), /dsh source driver invariant/);
  assert.throws(() => createDshSourceDriver({ sessionId: SESSION_ID }), /dsh source driver invariant/);
});

// --- Qualified calls ---

// A head, two calls a carrier seals, the post behind it and a call after the post, each call in a step of its own, under a header that only turns the session on. The events are made in log order, so their seqs rise with it.
function qualifiedSession() {
  const usage = cacheReadTokens => ({ ...USAGE, cacheReadTokens });
  const stepped = (step, text, cacheReadTokens) => {
    const start = stepStart({ step });
    const call = assistantMessage({ step, text, usage: usage(cacheReadTokens) });
    return { call, events: [start, call, stepEnd({ step })] };
  };
  const prefixStart = [turnStart(), userMessage({ text: 'Work.' })];
  const head = stepped(1, 'Head.', 10_000);
  const first = stepped(2, 'First.', 12_000);
  const second = stepped(3, 'Second.', 14_000);
  const carrier = innerSealCarrier({ sourceEventSeqs: [first.call.seq, second.call.seq] });
  const post = stepped(4, 'Post.', 11_000);
  const pending = stepped(5, 'Pending.', 13_000);
  return {
    prefix: [...prefixStart, ...head.events],
    queued: [...first.events, ...second.events, carrier, ...post.events, ...pending.events],
  };
}

// What the frames of `events` carry, the events that make none left out.
const countsOf = frames => frames.filter(frame => frame !== null).map(frame => [frame.transition, frame.qualifiedCalls]);

test('a driver whose caller asks for qualified calls puts the count of its cut on every frame, the rewind of a carrier included', () => {
  const { prefix, queued } = qualifiedSession();
  const driver = createDshSourceDriver({ sessionId: SESSION_ID, onDiagnostics: () => {}, qualifyCalls: () => true });
  driver.install(sessionLog(prefix));
  driver.drain();
  assert.deepEqual(countsOf(queued.map(event => driver.feed(event))), [
    ['append', 1], ['append', 1], ['rewind', 1], ['append', 1], ['append', 2], ['append', 2],
  ]);
});

test('the count is the frame\'s own cut: frames drained from the bootstrap queue carry what they stood at, not what the queue ends at', () => {
  const { prefix, queued } = qualifiedSession();
  const events = sessionLog([...prefix, ...queued]);
  const driver = createDshSourceDriver({ sessionId: SESSION_ID, onDiagnostics: () => {}, qualifyCalls: () => true });
  for (const event of events.slice(prefix.length)) driver.feed(event);
  assert.equal(driver.install(events.slice(0, prefix.length)).qualifiedCalls, 1);
  assert.deepEqual(countsOf(driver.drain()), [
    ['append', 1], ['append', 1], ['rewind', 1], ['append', 1], ['append', 2], ['append', 2],
  ]);
});

test('the install frame carries the count of the whole snapshot\'s cut', () => {
  const { prefix, queued } = qualifiedSession();
  const driver = createDshSourceDriver({ sessionId: SESSION_ID, onDiagnostics: () => {}, qualifyCalls: () => true });
  assert.equal(driver.install(sessionLog([...prefix, ...queued])).qualifiedCalls, 2);
});

test('the caller is asked when each frame is made, so a mode chosen after the install qualifies the first call behind it, and a driver asked for none puts no count on any', () => {
  const { prefix, queued } = qualifiedSession();
  let asked = false;
  const driver = createDshSourceDriver({ sessionId: SESSION_ID, onDiagnostics: () => {}, qualifyCalls: () => asked });
  assert.equal('qualifiedCalls' in driver.install(sessionLog(prefix)), false);
  driver.drain();
  const [startFirst, first, endFirst, startSecond, second] = queued;
  assert.equal(driver.feed(startFirst), null);
  assert.equal('qualifiedCalls' in driver.feed(first), false);
  assert.equal(driver.feed(endFirst), null);
  asked = true;
  assert.equal(driver.feed(startSecond), null);
  assert.equal(driver.feed(second).qualifiedCalls, 1);
  const { driver: plain } = recordingDriver();
  const { prefix: again, queued: more } = qualifiedSession();
  plain.install(sessionLog(again));
  plain.drain();
  assert.deepEqual(more.map(event => plain.feed(event)).filter(frame => frame !== null).map(frame => 'qualifiedCalls' in frame), [false, false, false, false, false]);
});

// A head whose step is open, then `tail`, as one log: the snapshot that holds the head and the events after it.
function openHead(tail) {
  const head = assistantMessage({ step: 1, text: 'Head.', usage: { ...USAGE, cacheReadTokens: 10_000 } });
  const events = sessionLog([turnStart(), userMessage({ text: 'Work.' }), stepStart({ step: 1 }), head, ...tail]);
  return { snapshot: events.slice(0, 4), live: events.slice(4) };
}

test('the end of the step a call is in settles it: the count moves on a frame with no batch of its own, which an event that settles nothing never makes', () => {
  const { snapshot, live } = openHead([stepEnd({ step: 1 }), stepStart({ step: 2 }), turnEnd()]);
  const driver = createDshSourceDriver({ sessionId: SESSION_ID, onDiagnostics: () => {}, qualifyCalls: () => true });
  assert.equal(driver.install(snapshot).qualifiedCalls, 0, 'a call whose step is open is no point of the prefix');
  driver.drain();
  assert.deepEqual(readFrame(driver.feed(live[0])), { ...LIVE, batches: [], qualifiedCalls: 1 });
  assert.equal(driver.feed(live[1]), null, 'the start of the next step settles what the end settled');
  assert.equal(driver.feed(live[2]), null);
});

test('a call whose step end the log lost is settled by the start of the next step, so it holds the prefix no longer', () => {
  const { snapshot, live } = openHead([stepStart({ step: 2 })]);
  const driver = createDshSourceDriver({ sessionId: SESSION_ID, onDiagnostics: () => {}, qualifyCalls: () => true });
  driver.install(snapshot);
  driver.drain();
  assert.deepEqual(readFrame(driver.feed(live[0])), { ...LIVE, batches: [], qualifiedCalls: 1 });
});

test('a session that asks for no qualified calls gets no frame for an event that only settles', () => {
  const { snapshot, live } = openHead([stepEnd({ step: 1 })]);
  const { driver } = recordingDriver();
  driver.install(snapshot);
  driver.drain();
  assert.equal(driver.feed(live[0]), null);
});

// ── Recall on the Source's frames ────────────────────────────────────────────
// A request that only reads back events of its own session is judged on the lane its frames carry, behind the attribution of the frame (`lib/inner-seal/recall-projection.js`): the batches of the Source state no recall and no verdict, and only a seal replays the open epoch. What the projection states of each request is read here off the frames a driver makes, the last fact of a request standing, and the points the measurement reads of it off a production Projection. The entry of an event that makes no frame is owed to the next frame, so the state a log has at a cut is read off the lane of the cut installed whole (`coldFacts`); the state a frame sequence leaves is the same where its last frame is the last event that states anything.

const recallDriver = () => createDshSourceDriver({ sessionId: SESSION, onDiagnostics: () => {} });

const coldFrames = (events, options) => [(options === undefined ? recallDriver() : createDshSourceDriver({ sessionId: SESSION, onDiagnostics: () => {}, ...options })).install(events)];
const coldRecalls = events => recallsOf(coldFrames(events));
const coldVerdicts = events => verdictsOf(coldFrames(events));
// What the log holds up to and including the event `event`, read as the cut installed whole.
const recallsAt = (log, event) => coldRecalls(log.slice(0, log.indexOf(event) + 1));
const verdictsAt = (log, event) => coldVerdicts(log.slice(0, log.indexOf(event) + 1));
const rewindsOf = frames => frames.filter(frame => frame.transition === 'rewind');

test('a request that only reads events back is priced on its own fact after the first seal, the call behind the seal net of the rebuild the seal paid, and the monitor\'s settlement judges the same requests pure', () => {
  const { ask, events } = opening();
  const post = stepOf({ turn: 2, step: 1, calls: [readCall('a', ask.seq)] });
  const refused = stepOf({ turn: 2, step: 2, calls: [readCall('b', ask.seq)], isError: true, answer: 'Error: already in your context' });
  const log = [...events, ...post.events, ...refused.events];

  // The seal's recorded ratio is 2, so a call of 20 uncached and 600 cached tokens costs 600 + 2·20; the call behind the seal paid its (2 − 1)·20 rebuild with the seal.
  assert.deepEqual(coldRecalls(log), [[post.request.seq, { net: 620 }], [refused.request.seq, { net: 640 }]]);

  const { recall } = evidenceOver(log);
  assert.deepEqual(recall.steps.map(step => [step.seq, step.post !== undefined]), [[post.request.seq, true], [refused.request.seq, false]]);
});

test('a seal whose attempt record holds no message tail is a seal the monitor shows no attempt of, and the requests behind it are priced on no fact', () => {
  const { ask, events, sealed } = opening();
  const post = stepOf({ turn: 2, step: 1, calls: [readCall('a', ask.seq)] });
  const log = [...events, ...post.events];
  assert.deepEqual(coldRecalls(log), [[post.request.seq, { net: 620 }]]);
  assert.equal(evidenceOver(log).recall.steps.filter(step => 'usage' in step).length, 1);

  sealed.start.data.request.messages.tail = { role: 'user', content: 'not a list of blocks' };
  assert.deepEqual(coldRecalls(log), []);
  const { recall } = evidenceOver(log);
  assert.deepEqual(recall?.steps.filter(step => 'usage' in step) ?? [], []);
});

test('a request that is no recall is priced on no fact: one aborted before dispatch, one never started, a mixed one, one with no tool, and a read before the first seal', () => {
  const early = stepOf({ turn: 1, step: 0, calls: [readCall('e', 0)] });
  const { ask, events } = opening();
  const skipped = stepOf({
    turn: 2, step: 1, calls: [readCall('a', ask.seq)], isError: true, answer: 'Error: tool call aborted before dispatch',
    error: { name: 'AbortError', code: 'ABORTED_BEFORE_DISPATCH' },
  });
  const unstarted = stepOf({ turn: 2, step: 2, calls: [readCall('b', ask.seq)], dispatch: false, isError: true, answer: 'Error: not started' });
  const mixed = stepOf({ turn: 2, step: 4, calls: [readCall('d', ask.seq), { id: 'e', name: 'read', arguments: JSON.stringify({ file_path: 'b.js' }) }] });
  const plain = stepOf({ turn: 2, step: 5, text: 'plain' });
  const log = [...early.events, ...events, ...skipped.events, ...unstarted.events, ...mixed.events, ...plain.events];

  assert.deepEqual(coldRecalls(log), []);
  const { recall } = evidenceOver(log);
  assert.deepEqual(recall?.steps.filter(step => 'usage' in step) ?? [], []);
});

test('a request of reads the guard blocked is stated as a recall once every call has its record, the Source built live and cold alike, and before that it waits as a recall of unknown bill; a read answered with no Attribution Record is none', () => {
  const { events } = opening();
  const file = id => ({ id, name: 'read', arguments: JSON.stringify({ file_path: 'a.js' }) });
  const both = stepOf({ turn: 2, step: 1, calls: [file('a'), file('b')], blocked: ['a', 'b'], isError: true, answer: 'Error: already in your context' });
  const half = stepOf({ turn: 2, step: 2, calls: [file('c'), file('d')], blocked: ['c'] });
  const log = [...events, ...both.events, ...half.events];
  // The seal's recorded ratio is 2: the call behind the seal pays 600 + 2·20 less the (2 − 1)·20 rebuild the seal paid.
  assert.deepEqual(coldRecalls(log), [[both.request.seq, { net: 620 }]]);

  const driver = recallDriver();
  const seen = [driver.install(events)];
  driver.drain();
  for (const event of [...both.events, ...half.events]) {
    const frame = driver.feed(event);
    if (frame !== null) seen.push(frame);
  }
  assert.deepEqual(recallsAt(log, both.dispatched[1]), [[both.request.seq, { net: null }]], 'a request whose reads have no record yet waits on their answers');
  assert.deepEqual(recallsAt(log, both.records[0]), [[both.request.seq, { net: null }]], 'one record of two leaves it so');
  assert.deepEqual(recallsAt(log, both.records[1]), [[both.request.seq, { net: 620 }]], 'the last record states the recall');
  assert.deepEqual(recallsAt(log, half.end), [[both.request.seq, { net: 620 }]], 'a read answered with no Attribution Record keeps its request ordinary');
  assert.deepEqual(recallsOf(seen), coldRecalls(log));
  assert.deepEqual(rewindsOf(seen), [], 'a record of the guard replays nothing');
});

test('a call behind the seal that reported no usage keeps the seal\'s rebuild: its own bill is unknown and no later call is deducted in its place', () => {
  const { ask, events } = opening();
  const post = stepOf({ turn: 2, step: 1, calls: [readCall('a', ask.seq)] });
  delete post.request.data.usage;
  const later = stepOf({ turn: 2, step: 2, calls: [readCall('b', ask.seq)] });

  assert.deepEqual(coldRecalls([...events, ...post.events, ...later.events]), [[post.request.seq, { net: null }], [later.request.seq, { net: 640 }]]);
  assert.deepEqual(coldVerdicts([...events, ...post.events, ...later.events]), [[post.request.seq, 'pure'], [later.request.seq, 'pure']], 'the call with no usage is a recall request of unknown bill all the same');
});

test('a request the reducer rejects whole has no usage in the measurement, so it keeps the seal\'s rebuild as an unknown bill whatever its raw event reports, and a call that does carry a usage is priced as before', () => {
  const { ask, events } = opening();
  const rejected = stepOf({ turn: 2, step: 1, calls: [readCall('a', ask.seq)] });
  // The raw event reports a valid usage, but a model that is no string fails the reducer's shape check and no usage Observation is admitted.
  rejected.request.data.message.source.model = 42;
  const later = stepOf({ turn: 2, step: 2, calls: [readCall('b', ask.seq)] });

  assert.deepEqual(coldRecalls([...events, ...rejected.events, ...later.events]), [[rejected.request.seq, { net: null }], [later.request.seq, { net: 640 }]]);
  assert.deepEqual(coldVerdicts([...events, ...rejected.events, ...later.events]), [[rejected.request.seq, 'pure'], [later.request.seq, 'pure']]);
});

test('the facts belong to the request\'s seq: a clear whose tail count the log does not bear leaves the report with no step to place it on, and the facts as they are', () => {
  const { ask, events } = opening();
  const post = stepOf({ turn: 2, step: 1, calls: [readCall('a', ask.seq)] });
  const cleared = clear('amber-falcon', { from: ask, to: post.request });
  const log = [...events, ...post.events, ...cleared.events];

  // The clear counts two steps after the last seal where the log shows one.
  const { recall } = evidenceOver(log, { segment: 0, tailCalls: 2 });

  assert.equal(recall.partial, true);
  assert.deepEqual(recall.steps, []);
  assert.deepEqual(coldRecalls(log), [[post.request.seq, { net: 620 }]]);
});

test('a clear starts the recall facts over: a new epoch with no seal prices nothing, whatever seal and ratio the epoch before it ended on', () => {
  const { ask, events } = opening();
  const post = stepOf({ turn: 2, step: 1, calls: [readCall('a', ask.seq)] });
  const cleared = clear('amber-falcon', { from: ask, to: post.request });
  const fresh = stepOf({ turn: 3, step: 1, text: 'a fresh start' });
  const reread = stepOf({ turn: 3, step: 2, calls: [readCall('b', fresh.request.seq)] });

  // The first epoch's own request is priced on the seal it follows; the new epoch has none, so a read of its own event is an ordinary call.
  assert.deepEqual(coldRecalls([...events, ...post.events, ...cleared.events, ...fresh.events, ...reread.events]), [[post.request.seq, { net: 620 }]]);
});

test('a clear starts the recall facts over: a new epoch that is sealed counts a read of its own events and no read of the epoch before it', () => {
  const { ask, events } = opening();
  const post = stepOf({ turn: 2, step: 1, calls: [readCall('a', ask.seq)] });
  const cleared = clear('amber-falcon', { from: ask, to: post.request });
  const second = stepOf({ turn: 3, step: 1, admit: ['the next task'], text: 'working', usage: tokens(100, 30, 900) });
  const sealed = pricedSeal([second.admitted[0], second.request], 1);
  const older = stepOf({ turn: 3, step: 2, calls: [readCall('c', ask.seq)] });
  const own = stepOf({ turn: 3, step: 3, calls: [readCall('d', second.request.seq)] });

  // The call behind the new seal reads the epoch before it, which no call of this one can recall, and keeps the seal's rebuild with it; the next reads an event of its own epoch and pays its whole bill.
  assert.deepEqual(
    coldRecalls([...events, ...post.events, ...cleared.events, ...second.events, ...sealed.events, ...older.events, ...own.events]),
    [[post.request.seq, { net: 620 }], [own.request.seq, { net: 640 }]],
  );
});

test('a request that may yet prove a recall is stated as one of unknown bill, and the evidence that settles it states it again at its own cut and replays nothing: the dispatch that proves it, the answer that frees it, none of an ordinary call or of a dispatch that leaves it open', () => {
  const { ask, events } = opening();
  const two = stepOf({ turn: 2, step: 1, calls: [readCall('a', ask.seq), readCall('b', ask.seq)] });
  const cancelled = stepOf({
    turn: 2, step: 2, calls: [readCall('c', ask.seq)], dispatch: false, isError: true, answer: 'Error: tool call aborted before dispatch',
    error: { name: 'AbortError', code: 'ABORTED_BEFORE_DISPATCH' },
  });
  const ordinary = stepOf({ turn: 2, step: 3, calls: [{ id: 'file', name: 'read', arguments: '{"file_path":"b.js"}' }], text: 'working' });
  const fed = [...two.events, ...cancelled.events, ...ordinary.events];
  const log = [...events, ...fed];
  const driver = recallDriver();
  const seen = [driver.install(events)];
  driver.drain();
  for (const event of fed) {
    const frame = driver.feed(event);
    if (frame !== null) seen.push(frame);
  }

  const unknown = seq => [seq, { net: null }];
  // The call behind the seal is the first of the two, and the seal's recorded ratio is 2: 600 + 2·20 less the (2 − 1)·20 rebuild the seal paid.
  assert.deepEqual(recallsAt(log, two.request), [unknown(two.request.seq)], 'the request is stated as a recall whose bill is unknown, in its own slot');
  assert.deepEqual(recallsAt(log, two.dispatched[0]), [unknown(two.request.seq)], 'a dispatch that leaves it open leaves the fact as it is');
  assert.deepEqual(recallsAt(log, two.dispatched[1]), [[two.request.seq, { net: 620 }]]);
  assert.deepEqual(recallsAt(log, cancelled.request), [[two.request.seq, { net: 620 }], unknown(cancelled.request.seq)]);
  assert.deepEqual(recallsAt(log, cancelled.answers[0]), [[two.request.seq, { net: 620 }]], 'an answer with no dispatch frees the request: it is no recall');
  assert.deepEqual(recallsAt(log, ordinary.request), [[two.request.seq, { net: 620 }], unknown(ordinary.request.seq)], 'a call of another tool waits on its answer');
  assert.deepEqual(recallsAt(log, ordinary.answers[0]), [[two.request.seq, { net: 620 }]], 'and an answer with no Attribution Record makes it ordinary');
  assert.deepEqual(recallsOf(seen), coldRecalls(log), 'the frames the driver made state what the cut installed whole does');
  assert.deepEqual(rewindsOf(seen), [], 'no evidence replays the Source');
});

test('the Source built live and the one read cold at the same cut hold the same facts, late proof included', () => {
  const { ask, events } = opening();
  const post = stepOf({ turn: 2, step: 1, calls: [readCall('a', ask.seq)] });
  const refused = stepOf({ turn: 2, step: 2, calls: [readCall('b', ask.seq)], isError: true, answer: 'Error: already in your context' });
  const log = [...events, ...post.events, ...refused.events];
  const cut = events.length;

  const live = recallDriver();
  const frames = [live.install(log.slice(0, cut))];
  live.drain();
  for (const event of log.slice(cut)) {
    const frame = live.feed(event);
    if (frame !== null) frames.push(frame);
  }
  assert.deepEqual(recallsOf(frames), coldRecalls(log));
  assert.equal(recallsOf(frames).length, 2);
});

// ── The verdict on the Source's frames ───────────────────────────────────────
// Behind the first seal, each request is stated as one of `pure`, `other` or `unknown`, one reading the monitor's settlement shares, and independent of the call's bill. The production Projection turns those facts into the share each measured point reads, once the next main call has opened.

// The decay of one classified main call from its half-life of 32.
const ALPHA = 1 - 2 ** (-1 / 32);
const near = (actual, expected, message) => assert.ok(Math.abs(actual - expected) < 1e-12, `${message ?? ''} ${actual} ≈ ${expected}`.trim());

// The measured points the production Projection reads off a sequence of frames, applied as a watcher applies them (a replace frame starting a fresh Projection, a rewind frame rewinding it, the recall facts of each place after the observations of it, each frame staged with the completions of the `records` of its calls): the share and the main call's ordinal by the seq of the request the step belongs to.
function pointsOf(frames, records = {}) {
  const recall = createRecallProjection();
  let projection = null;
  let points = new Map();
  const take = (records) => {
    for (const record of records) {
      if (record.type === 'step') points.set(Number(/(\d+)$/.exec(record.id)[1]), { p: record.p, ordinal: record.mainCallOrdinal, recall: record.recall });
    }
  };
  for (const frame of frames) {
    if (frame.transition === 'replace') projection = dshRig().projection;
    else if (frame.transition === 'rewind') projection.rewindEpoch();
    if (frame.transition !== 'append') points = new Map();
    const plan = recall.stage(frame, { facts: completionsOf(frame, records) });
    for (const fact of plan.lead) take(projection.measurement.projectFact(fact, {}).records);
    frame.batches.forEach((batch, at) => batch.forEach((observation, index) => {
      take(projection.project(observation, {}).records);
      for (const fact of plan.after(at, index)) take(projection.measurement.projectFact(fact, {}).records);
    }));
    plan.commit();
  }
  return points;
}
const shareAt = (points, request) => points.get(request.seq).p;
const coldPoints = (events, records) => pointsOf(coldFrames(events), records);
// The points as the position reads them: the share, and the main call's ordinal as its distance from the first point's, since a count that runs on through a rewind moves every ordinal by one amount.
const shapeOf = (points) => {
  const entries = [...points];
  const base = entries.length > 0 ? entries[0][1].ordinal : 0;
  return entries.map(([seq, { p, ordinal }]) => [seq, { p, distance: ordinal - base }]);
};

// The frames a driver gives a log fed live behind its first `cut` events, as `{ frames, replays }` with the seqs of the events whose frame replaced the Source.
function liveFrames(log, cut) {
  const driver = recallDriver();
  const frames = [driver.install(log.slice(0, cut))];
  driver.drain();
  const replays = [];
  for (const event of log.slice(cut)) {
    const frame = driver.feed(event);
    if (frame === null) continue;
    frames.push(frame);
    if (frame.transition === 'rewind') replays.push(event.seq);
  }
  return { frames, replays };
}

test('every main call behind the first seal states what its request is, whatever its bill: a recall, one that is none and one that may still prove one, the call behind the seal and a call with no usage among them', () => {
  const { ask, events } = opening();
  const post = stepOf({ turn: 2, step: 1, calls: [readCall('a', ask.seq)] });
  const ordinary = stepOf({ turn: 2, step: 2, text: 'working' });
  const mixed = stepOf({ turn: 2, step: 3, calls: [readCall('b', ask.seq), { id: 'file', name: 'read', arguments: '{"file_path":"b.js"}' }] });
  const open = stepOf({ turn: 2, step: 4, calls: [readCall('c', ask.seq)], dispatch: false, results: false });
  const quiet = stepOf({ turn: 2, step: 5, calls: [readCall('d', ask.seq)] });
  delete quiet.request.data.usage;
  const log = [...events, ...post.events, ...ordinary.events, ...mixed.events, ...open.events, ...quiet.events];

  assert.deepEqual(coldVerdicts(log), [
    [post.request.seq, 'pure'], [ordinary.request.seq, 'other'], [mixed.request.seq, 'other'], [open.request.seq, 'unknown'], [quiet.request.seq, 'pure'],
  ], 'the head stands before the seal and states none');
  assert.deepEqual(coldRecalls(log), [[post.request.seq, { net: 620 }], [open.request.seq, { net: null }], [quiet.request.seq, { net: null }]], 'the bills are as they were');
});

test('a seal that recorded no quote still lets its calls be classified: a recall behind it is pure with no bill, a call that is none is other', () => {
  const { ask, events, sealed } = opening();
  delete sealed.start.data.quote;
  const post = stepOf({ turn: 2, step: 1, calls: [readCall('a', ask.seq)] });
  const ordinary = stepOf({ turn: 2, step: 2, text: 'working' });
  const log = [...events, ...post.events, ...ordinary.events];
  assert.deepEqual(coldVerdicts(log), [[post.request.seq, 'pure'], [ordinary.request.seq, 'other']]);
  assert.deepEqual(coldRecalls(log), [[post.request.seq, { net: null }]]);
  near(shareAt(coldPoints(log), ordinary.request), ALPHA, 'the recall with no bill counts once');
});

test('a read before the first seal and a seal the log does not show whole classify nothing, and the Source states no share for them', () => {
  const early = stepOf({ turn: 1, step: 0, calls: [readCall('e', 0)] });
  const { ask, events, sealed } = opening();
  const post = stepOf({ turn: 2, step: 1, calls: [readCall('a', ask.seq)] });
  assert.deepEqual(coldVerdicts([...early.events, ...events, ...post.events]), [[post.request.seq, 'pure']]);
  sealed.start.data.request.messages.tail = { role: 'user', content: 'not a list of blocks' };
  assert.deepEqual(coldVerdicts([...early.events, ...events, ...post.events]), []);
  for (const point of coldPoints([...early.events, ...events, ...post.events]).values()) assert.equal(point.p, undefined);
});

test('a request that proves a recall on a bill that stays unknown replays nothing, and its successors read it from the next main call', () => {
  const { ask, events, sealed } = opening();
  delete sealed.start.data.quote;
  const first = stepOf({ turn: 2, step: 1, calls: [readCall('a', ask.seq)] });
  const two = stepOf({ turn: 2, step: 2, calls: [readCall('b', ask.seq), readCall('c', ask.seq)] });
  const next = stepOf({ turn: 2, step: 3, text: 'working' });
  const log = [...events, ...first.events, ...two.events, ...next.events];
  const cut = events.length;

  const { frames, replays } = liveFrames(log, cut);
  // The dispatch of a lone read proves its request and the second of two does: the bill is unknown on both sides of each, so only the verdict moves, and nothing replays the Source for it.
  assert.deepEqual(replays, []);
  assert.deepEqual(verdictsOf(frames), [[first.request.seq, 'pure'], [two.request.seq, 'pure'], [next.request.seq, 'other']]);
  const points = pointsOf(frames);
  assert.equal(shareAt(points, first.request), undefined, 'the call behind the seal has no classified call before it');
  near(shareAt(points, two.request), ALPHA, 'its own point reads the share before its own verdict, which the proof does not backfill');
  near(shareAt(points, next.request), (1 - ALPHA) * ALPHA + ALPHA, 'the next main call is the first to count it');
  assert.deepEqual(shapeOf(points), shapeOf(coldPoints(log)), 'the Source built live and the one read cold at the same cut hold the same shares');
});

test('a read the guard blocks is classified unknown until its record arrives and pure after, with no quote to price it, and the next main call is the first to read the change', () => {
  const { events, sealed } = opening();
  delete sealed.start.data.quote;
  const file = { id: 'a', name: 'read', arguments: JSON.stringify({ file_path: 'a.js' }) };
  const before = stepOf({ turn: 2, step: 1, text: 'working' });
  const guarded = stepOf({ turn: 2, step: 2, calls: [file], blocked: ['a'], isError: true, answer: 'Error: already in your context' });
  const next = stepOf({ turn: 2, step: 3, text: 'working' });
  const log = [...events, ...before.events, ...guarded.events, ...next.events];

  const { frames, replays } = liveFrames(log, events.length);
  assert.deepEqual(verdictsAt(log, guarded.dispatched[0]).at(-1), [guarded.request.seq, 'unknown'], 'a read of a file is no recall until the guard says so or its answer proves it');
  assert.deepEqual(verdictsAt(log, guarded.records[0]).at(-1), [guarded.request.seq, 'pure']);
  assert.deepEqual(replays, [], 'the record of the guard replays nothing');
  const points = pointsOf(frames);
  near(shareAt(points, guarded.request), 0, 'the call before it was other');
  near(shareAt(points, next.request), (1 - ALPHA) * 0 + ALPHA, 'the blocked read counts as pure from the next call on');
  assert.deepEqual(shapeOf(points), shapeOf(coldPoints(log)));
});

test('only a seal replays the Source: a request\'s dispatch, its record, its answer and the end of its step, after the next main call opened or before, make appends and no rewind', () => {
  const { ask, events } = opening();
  const ordinary = stepOf({ turn: 2, step: 1, calls: [{ id: 'file', name: 'read', arguments: '{"file_path":"b.js"}' }], text: 'working' });
  const two = stepOf({ turn: 2, step: 2, calls: [readCall('a', ask.seq), readCall('b', ask.seq)] });
  const guarded = stepOf({ turn: 2, step: 3, calls: [{ id: 'g', name: 'read', arguments: '{"file_path":"c.js"}' }], blocked: ['g'], isError: true, answer: 'Error: already in your context' });
  const open = stepOf({ turn: 2, step: 4, calls: [readCall('c', ask.seq)], dispatch: false, results: false });
  const next = stepOf({ turn: 2, step: 5, text: 'the next request, opened with the one before it unanswered' });
  const late = [
    toolCall({ turn: 2, step: 4, callId: 'c', name: 'sw_event_read', arguments: JSON.stringify({ seq: ask.seq }) }),
    toolResult({ turn: 2, step: 4, callId: 'c', text: 'the event text' }),
    stepEnd({ turn: 2, step: 4 }),
  ];
  const log = [...events, ...ordinary.events, ...two.events, ...guarded.events, ...open.events, ...next.events, ...late];
  const { frames, replays } = liveFrames(log, events.length);

  assert.deepEqual(replays, []);
  assert.deepEqual([...new Set(frames.slice(1).map(frame => frame.transition))], ['append']);
});

test('a classification and a bill that do not change replay nothing: an ordinary call\'s tool events, a dispatch that leaves a request unknown, and an answer that frees nothing', () => {
  const { ask, events } = opening();
  const ordinary = stepOf({ turn: 2, step: 1, calls: [{ id: 'file', name: 'read', arguments: '{"file_path":"b.js"}' }], text: 'working' });
  const two = stepOf({ turn: 2, step: 2, calls: [readCall('a', ask.seq), readCall('b', ask.seq)] });
  const { replays, frames } = liveFrames([...events, ...ordinary.events, ...two.events], events.length);
  assert.deepEqual(replays, [], 'the dispatch that proves the request replays nothing');
  assert.deepEqual(verdictsOf(frames), [[ordinary.request.seq, 'other'], [two.request.seq, 'pure']]);
});

test('a later seal withdraws a call\'s usage and keeps its verdict and its place in the order the share reads', () => {
  const { ask, events } = opening();
  const post = stepOf({ turn: 2, step: 1, calls: [readCall('a', ask.seq)] });
  const work = stepOf({ turn: 2, step: 2, text: 'working' });
  const later = stepOf({ turn: 2, step: 3, text: 'working again' });
  const second = pricedSeal([post.request, work.request], 2);
  const after = stepOf({ turn: 2, step: 4, text: 'after the second seal' });
  const log = [...events, ...post.events, ...work.events, ...later.events, ...second.events, ...after.events];

  const cold = coldFrames(log);
  assert.deepEqual(verdictsOf(cold), [[post.request.seq, 'pure'], [work.request.seq, 'other'], [later.request.seq, 'other'], [after.request.seq, 'other']]);
  const points = pointsOf(cold);
  assert.equal(points.has(work.request.seq), false, 'the withdrawn call keeps no point');
  near(shareAt(points, after.request), (1 - ALPHA) * (1 - ALPHA) * ALPHA, 'the share runs through the withdrawn calls and the second seal restarts nothing');
});

test('a call that reported no usage and a call whose stock is zero take their places in the order of the share, and the call after them reads it', () => {
  const { ask, events } = opening();
  const first = stepOf({ turn: 2, step: 1, calls: [readCall('a', ask.seq)] });
  const quiet = stepOf({ turn: 2, step: 2, text: 'quiet' });
  delete quiet.request.data.usage;
  const empty = stepOf({ turn: 2, step: 3, text: 'empty', usage: tokens(0, 5, 0, 0) });
  const last = stepOf({ turn: 2, step: 4, text: 'last' });
  const points = coldPoints([...events, ...first.events, ...quiet.events, ...empty.events, ...last.events]);
  near(shareAt(points, empty.request), (1 - ALPHA) * ALPHA, 'the quiet call counted as other');
  near(shareAt(points, last.request), (1 - ALPHA) * (1 - ALPHA) * ALPHA, 'and so did the one with no stock');
  assert.deepEqual([first, empty, last].map(each => points.get(each.request.seq).ordinal), [2, 4, 5], 'the count of main calls is the lifetime one');
});

test('a clear starts the share over: the first classified call of the new epoch reads no estimate, and the epoch before it stays out of it', () => {
  const { ask, events } = opening();
  const post = stepOf({ turn: 2, step: 1, calls: [readCall('a', ask.seq)] });
  const cleared = clear('amber-falcon', { from: ask, to: post.request });
  const second = stepOf({ turn: 3, step: 1, admit: ['the next task'], text: 'working', usage: tokens(100, 30, 900) });
  const sealed = pricedSeal([second.admitted[0], second.request], 1);
  const older = stepOf({ turn: 3, step: 2, calls: [readCall('c', ask.seq)] });
  const own = stepOf({ turn: 3, step: 3, calls: [readCall('d', second.request.seq)] });
  const last = stepOf({ turn: 3, step: 4, text: 'last' });
  const points = coldPoints([...events, ...post.events, ...cleared.events, ...second.events, ...sealed.events, ...older.events, ...own.events, ...last.events]);

  assert.equal(shareAt(points, post.request), undefined);
  assert.equal(shareAt(points, second.request), undefined, 'a new epoch with no seal has no classified call');
  assert.equal(shareAt(points, older.request), undefined, 'a read of the epoch before is other, and the first classified call reads nothing');
  assert.equal(shareAt(points, own.request), 0, 'zero is an estimate: the call before it was other, and the pure call of the epoch before is out of it');
  near(shareAt(points, last.request), ALPHA, 'one other call and then a pure one: the weight of the pure one');
  assert.equal(points.get(last.request.seq).ordinal > points.get(post.request.seq).ordinal, true, 'the count of main calls runs on');
});

// Two epochs of the same session, a call with no usage and a carrier among them.
function progressSession() {
  const closed = [turnStart(), userMessage({ text: 'Where is parse defined?' }), assistantMessage({ step: 1, text: 'Looking.', usage: USAGE }), assistantMessage({ step: 2, text: 'No usage reported.' })];
  const checkpoint = compactCheckpoint({ startSeq: closed[0].seq, endSeq: closed.at(-1).seq });
  const open = [assistantMessage({ step: 3, text: 'No usage again.' }), assistantMessage({ step: 4, text: 'Reading.', usage: USAGE }), assistantMessage({ step: 5, text: 'In src/parse.js.', usage: USAGE })];
  return sessionLog([...closed, checkpoint, ...open, innerSealCarrier({ sourceEventSeqs: open.slice(0, 2).map(event => event.seq) }), assistantMessage({ step: 6, text: 'Done.', usage: USAGE })]);
}

test('progress counts the main calls of the open epoch whether the events came by the snapshot, the bootstrap queue or the live feed, a call with no usage and a seal behind it among them, and a checkpoint restarts it', () => {
  const events = progressSession();
  const { driver: whole } = recordingDriver();
  whole.install(events);
  assert.deepEqual(whole.progress(), { epoch: 1, calls: 4 });

  const { driver: live } = recordingDriver();
  live.install(events.slice(0, 2));
  assert.deepEqual(live.progress(), { epoch: 0, calls: 0 });
  // Fed before the drain, an event waits behind the snapshot and counts when the drain pushes it.
  live.feed(events[2]);
  assert.deepEqual(live.progress(), { epoch: 0, calls: 0 });
  live.drain();
  const seen = [live.progress()];
  for (const event of events.slice(3)) {
    live.feed(event);
    seen.push(live.progress());
  }
  assert.deepEqual(seen.map(({ epoch, calls }) => [epoch, calls]), [[0, 1], [0, 2], [1, 0], [1, 1], [1, 2], [1, 3], [1, 3], [1, 4]]);
});

// ── The file re-reads the Source judges by their Attribution Records ────────
// A call of any tool is a recall by the record the surface fixed of it (`completionsOf` states, at the answer of each call, the record `rereadStep` made of it); the logs are the hand-made ones of `test/dsh.recall-file-skill.test.js`.

const mainCallCount = frames => frames.flatMap(frame => frame.batches.flat()).filter(observation => observation.type === 'main-call').length;

test('a file re-read waits as unknown until its answer proves its lines, which replays nothing and adds no main call, and the next main call is the first to read the share', () => {
  const log = opening({ carrier: PRUNED_CARRIER });
  const recall = rereadStep({ turn: 2, step: 1, calls: [fileRead('f', 'a.js')] });
  const next = stepOf({ turn: 2, step: 2, text: 'working' });
  const all = [...log.events, ...recall.events, ...next.events];
  const { records } = recall;
  const seq = recall.request.seq;
  const keyedAt = event => coldFrames(all.slice(0, all.indexOf(event) + 1));

  assert.deepEqual(verdictsOf(keyedAt(recall.request), records), [[seq, 'unknown']], 'the request waits on its answer');
  assert.deepEqual(recallsOf(keyedAt(recall.request), records), [[seq, { net: null }]]);
  assert.deepEqual(verdictsOf(keyedAt(recall.dispatched[0]), records), [[seq, 'unknown']], 'a dispatch does not prove its lines');
  assert.deepEqual(verdictsOf(keyedAt(recall.answers[0]), records), [[seq, 'pure']]);
  assert.deepEqual(recallsOf(keyedAt(recall.answers[0]), records), [[seq, { net: 620 }]]);
  assert.deepEqual(verdictsOf(keyedAt(recall.answers[0])), [[seq, 'other']], 'the same answer with no record is none');

  const driver = recallDriver();
  const frames = [driver.install(log.events)];
  driver.drain();
  for (const event of [...recall.events, ...next.events]) {
    const frame = driver.feed(event);
    if (frame !== null) frames.push(frame);
  }
  assert.deepEqual(rewindsOf(frames), [], 'the answer replays nothing');
  assert.equal(mainCallCount(frames), mainCallCount(keyedAt(next.end)), 'the request made one main call');
  const points = pointsOf(frames, records);
  assert.equal(shareAt(points, recall.request), undefined, 'the request\'s own point does not read its own verdict');
  near(shareAt(points, next.request), ALPHA, 'the next main call is the first to read it');
  assert.deepEqual(shapeOf(points), shapeOf(pointsOf(keyedAt(next.end), records)), 'the Source built live and the one read cold hold the same shares');
});

test('a pure recall whose bill is unknown stays an ordinary slot of its interval, and one whose bill is known pays it with the next step', () => {
  const quoted = opening({ carrier: PRUNED_CARRIER });
  const unquoted = opening({ carrier: PRUNED_CARRIER });
  delete unquoted.sealed.start.data.quote;
  const stepsOf = log => {
    const recall = rereadStep({ turn: 2, step: 1, calls: [fileRead('f', 'a.js')] });
    const next = stepOf({ turn: 2, step: 2, text: 'working' });
    return { events: [...log.events, ...recall.events, ...next.events], request: recall.request, next: next.request, records: recall.records };
  };
  const [priced, free] = [quoted, unquoted].map(log => {
    const read = stepsOf(log);
    return { ...read, points: pointsOf(coldFrames(read.events), read.records) };
  });

  assert.deepEqual(verdictsOf(coldFrames(free.events), free.records), [[free.request.seq, 'pure'], [free.next.seq, 'other']]);
  assert.deepEqual(recallsOf(coldFrames(free.events), free.records), [[free.request.seq, { net: null }]]);
  assert.deepEqual(priced.points.get(priced.next.seq).recall, { priced: 1, net: 620 }, 'the step after it carries its bill');
  assert.equal(free.points.get(free.next.seq).recall, undefined, 'no bill to price: the call stays an ordinary slot');
  assert.equal(priced.points.get(priced.request.seq).recall, undefined, 'the request carries no bill of its own');
  assert.equal(free.points.get(free.request.seq).ordinal, priced.points.get(priced.request.seq).ordinal, 'and counts as a main call all the same');
});

test('an Epoch clears what the seals pruned and a later seal does not: a re-read of the lines is a recall behind the second seal of an Epoch and none in the Epoch after a clear', () => {
  const log = opening({ carrier: PRUNED_CARRIER });
  const post = stepOf({ turn: 2, step: 1, text: 'work' });
  const second = pricedSeal([post.request], 1);
  const sameEpoch = rereadStep({ turn: 2, step: 2, calls: [fileRead('f', 'a.js')] });
  assert.deepEqual(
    verdictsOf(coldFrames([...log.events, ...post.events, ...second.events, ...sameEpoch.events]), sameEpoch.records).at(-1),
    [sameEpoch.request.seq, 'pure'],
    'the second seal prunes nothing and clears nothing',
  );

  const cleared = clear('amber-falcon', { from: log.ask, to: post.request });
  const head = stepOf({ turn: 3, step: 1, admit: ['the next task'], text: 'working', usage: tokens(100, 30, 900) });
  const sealed = pricedSeal([head.admitted[0], head.request], 1);
  const nextEpoch = rereadStep({ turn: 3, step: 2, calls: [fileRead('g', 'a.js')] });
  const verdicts = verdictsOf(coldFrames([...log.events, ...post.events, ...cleared.events, ...head.events, ...sealed.events, ...nextEpoch.events]), nextEpoch.records);

  assert.deepEqual(verdicts.at(-1), [nextEpoch.request.seq, 'other'], 'the lines the first Epoch\'s seal pruned are no longer pruned');
});

test('a log installed whole and one installed as a prefix with the rest fed one event at a time hold the same verdicts and bills, at every cut', () => {
  const log = opening({ carrier: PRUNED_CARRIER });
  const mixed = rereadStep({ turn: 2, step: 1, calls: [readCall('e', log.ask.seq), fileRead('f', 'a.js')] });
  const work = stepOf({ turn: 2, step: 2, text: 'work' });
  const second = rereadStep({ turn: 2, step: 3, calls: [fileRead('g', 'a.js')] });
  const all = [...log.events, ...mixed.events, ...work.events, ...second.events];
  const records = { ...mixed.records, ...second.records };
  const cold = coldFrames(all);

  assert.deepEqual(verdictsOf(cold, records), [[mixed.request.seq, 'pure'], [work.request.seq, 'other'], [second.request.seq, 'pure']]);
  for (let cut = 0; cut <= all.length; cut += 1) {
    const driver = recallDriver();
    const frames = [driver.install(all.slice(0, cut))];
    driver.drain();
    for (const event of all.slice(cut)) {
      const frame = driver.feed(event);
      if (frame !== null) frames.push(frame);
    }
    assert.deepEqual(verdictsOf(frames, records), verdictsOf(cold, records), `the verdicts of a prefix of ${cut} events`);
    assert.deepEqual(recallsOf(frames, records), recallsOf(cold, records), `the bills of a prefix of ${cut} events`);
  }
});

// ── The lane on the frames ───────────────────────────────────────────────────
// Each event gives one neutral recall entry, which the measurement source fold keeps and each frame carries without reading: a replace frame the whole lane, a rewind frame the open epoch's, an append frame the entries no frame has carried yet. A receiver applies them by transition, and the lane it holds then is the fold's own at the frame's cut.

// The events of two epochs: a seal, a request proving itself a recall and a second seal in the first, a clear behind them, a seal, a second seal and a request that reads an event back in the second, every step between its start and its end, and the turn's end after the last, an event that makes no frame.
function laneLog() {
  const { ask, events } = opening();
  const two = stepOf({ turn: 2, step: 1, calls: [readCall('a', ask.seq), readCall('b', ask.seq)] });
  const work = stepOf({ turn: 2, step: 2, text: 'working' });
  const resealed = pricedSeal([work.request], 1);
  const cleared = clear('amber-falcon', { from: ask, to: work.request });
  const second = stepOf({ turn: 3, step: 1, admit: ['the next task'], text: 'working', usage: tokens(100, 30, 900) });
  const sealed = pricedSeal([second.admitted[0], second.request], 1);
  const labour = stepOf({ turn: 3, step: 2, text: 'labour' });
  const resealedTwice = pricedSeal([labour.request], 1);
  const reread = stepOf({ turn: 3, step: 3, calls: [readCall('c', second.request.seq), readCall('d', second.request.seq)] });
  const last = stepOf({ turn: 3, step: 4, text: 'last' });
  return [...events, ...two.events, ...work.events, ...resealed.events, ...cleared.events, ...second.events, ...sealed.events, ...labour.events, ...resealedTwice.events, ...reread.events, ...last.events, turnEnd({ turn: 3 })];
}

const laneDriver = (options = {}) => createDshSourceDriver({ sessionId: SESSION, onDiagnostics: () => {}, ...options });
const seqsOf = lane => lane.map(entry => entry.seq);
const ascends = lane => lane.every((entry, index) => index === 0 || lane[index - 1].seq < entry.seq);

// The lane the measurement source fold holds after each event of `events`, built the way the driver builds it but with no frame in between: the lane and the open epoch's.
function laneReference(events) {
  const fold = createSourceFold();
  const inputOf = createFoldInputs({ sessionId: SESSION });
  return events.map((event) => {
    fold.push(inputOf(event));
    return { lane: fold.lane(), epochLane: fold.epochLane() };
  });
}

// What a receiver holds of the lane once `frame` is applied to what it held: a replace frame sets the whole lane, a rewind frame cuts it back to where the open epoch's begins, which is where its own lane does, and sets that, an append frame adds its entries.
function receive(held, frame) {
  if (frame.transition === 'replace') return [...frame.lane];
  if (frame.transition === 'append') return [...held, ...frame.lane];
  const from = held.findIndex(entry => entry.seq >= frame.lane[0]?.seq);
  return [...(from < 0 ? held : held.slice(0, from)), ...frame.lane];
}

const QUALIFYING = { qualifyCalls: () => true };

test('the install frame carries the entry of every event of the snapshot in seq order, the events that make no batch among them, and a snapshot of none has an empty lane', () => {
  const log = laneLog();
  const frame = laneDriver().install(log);
  assert.deepEqual(seqsOf(frame.lane), log.map(event => event.seq));
  assert.equal(log.some(event => event.type === 'turn/end'), true, 'the log holds events that make no batch');
  assert.deepEqual(laneDriver().install([]).lane, []);
});

test('an entry is plain data: it survives a JSON round trip as it is', () => {
  const { lane } = laneDriver().install(laneLog());
  assert.deepEqual(JSON.parse(JSON.stringify(lane)), lane);
});

// The frames a driver gives the events of `log` behind its first `cut`, as `{ install, frames }` with the frame of each event, null for one that makes none, in log order.
function streamed(log, cut, options = {}) {
  const driver = laneDriver(options);
  const install = driver.install(log.slice(0, cut));
  driver.drain();
  return { install, frames: log.slice(cut).map(event => driver.feed(event)) };
}

test('every frame of a log fed live behind a prefix carries a lane in seq order, whichever way the frame is made and wherever the prefix ends: a rewind frame the open epoch\'s, an append frame the entries no frame carried before it, none repeated and none left out', () => {
  const log = laneLog();
  const reference = laneReference(log);
  for (const options of [{}, QUALIFYING]) {
    const transitions = new Set();
    for (let cut = 0; cut <= log.length; cut += 1) {
      const { install, frames } = streamed(log, cut, options);
      let held = receive([], install);
      assert.deepEqual(seqsOf(held), cut === 0 ? [] : seqsOf(reference[cut - 1].lane), `the install frame of a prefix of ${cut} events`);
      let cutAt = cut - 1;
      frames.forEach((frame, index) => {
        if (frame === null) return;
        const at = cut + index;
        const context = `the frame of event ${at} behind a prefix of ${cut}`;
        transitions.add(`${frame.transition}${frame.batches.length === 0 ? ' without a batch' : ''}`);
        assert.equal(ascends(frame.lane), true, `${context} is in seq order`);
        const expected = frame.transition === 'rewind' ? reference[at].epochLane : reference[at].lane.slice(held.length);
        assert.deepEqual(seqsOf(frame.lane), seqsOf(expected), context);
        held = receive(held, frame);
        assert.deepEqual(seqsOf(held), seqsOf(reference[at].lane), `the lane a receiver holds after ${context}`);
        cutAt = at;
      });
      if (cutAt >= 0) assert.deepEqual(held, reference[cutAt].lane, `the entries themselves, at the last frame behind a prefix of ${cut}`);
    }
    assert.deepEqual([...transitions].sort(), options === QUALIFYING ? ['append', 'append without a batch', 'rewind'] : ['append', 'rewind']);
  }
});

test('a rewind frame carries the whole open epoch\'s lane again, the entries it already sent among them, from the entry of the event that opened the epoch: the first epoch\'s from its first event and the second\'s from the checkpoint of the clear', () => {
  const log = laneLog();
  const checkpoint = log.find(event => eventFactOf(event).epoch);
  const rewinds = streamed(log, 1).frames.filter(frame => frame?.transition === 'rewind');

  const byStart = Map.groupBy(rewinds, frame => frame.lane[0].seq);
  assert.deepEqual([...byStart.keys()], [log[0].seq, checkpoint.seq], 'the epoch no boundary opened begins at the log\'s first event, the next at the checkpoint that opened it');
  for (const [start, frames] of byStart) {
    assert.equal(frames.length >= 2, true, 'each epoch is rewound by each of its seals');
    assert.equal(frames.every(frame => frame.lane.every(entry => entry.seq >= start)), true, 'and holds no entry of an epoch before it');
    for (const [index, frame] of frames.slice(1).entries()) {
      assert.deepEqual(seqsOf(frame.lane).slice(0, frames[index].lane.length), seqsOf(frames[index].lane), 'a later rewind of the epoch holds the entries of the one before it again');
      assert.equal(frame.lane.length > frames[index].lane.length, true, 'and the events since');
    }
  }
});

test('the frames drained from the bootstrap queue carry the lane the live feed gives the same events, and none of the snapshot\'s entries again', () => {
  const log = laneLog();
  const cut = Math.floor(log.length / 3);
  const live = streamed(log, cut).frames.filter(frame => frame !== null);

  const queued = laneDriver();
  for (const event of log.slice(cut)) assert.equal(queued.feed(event), null);
  const install = queued.install(log.slice(0, cut));
  assert.deepEqual(seqsOf(install.lane), log.slice(0, cut).map(event => event.seq), 'the snapshot alone, none of the events queued behind it');
  const drained = queued.drain();
  assert.deepEqual(drained, live);
  assert.equal(drained.length > 3, true);
  assert.equal(drained[0].lane[0].seq > install.lane.at(-1).seq, true, 'the first frame after the install begins behind it');
});

test('a prefix installed in part with the rest fed one event at a time and the same prefix installed whole hold the same lane at the cut of every frame the stream sent', () => {
  const log = laneLog();
  const reference = laneReference(log);
  for (const cut of [0, 1, Math.floor(log.length / 3), Math.floor(log.length / 2), log.length - 2]) {
    const { install, frames } = streamed(log, cut);
    let held = receive([], install);
    frames.forEach((frame, index) => {
      if (frame === null) return;
      held = receive(held, frame);
      const whole = laneDriver().install(log.slice(0, cut + index + 1)).lane;
      assert.deepEqual(held, whole, `the cut of event ${cut + index}, the stream starting at ${cut}`);
      assert.deepEqual(whole, reference[cut + index].lane);
    });
  }
});

test('events that make no frame at the end of a log leave their entries with the driver: no frame carries them, none is made for them, and the next frame that is made takes them with its own', () => {
  const log = laneLog();
  const trailing = log.slice(log.findLastIndex(event => event.type === 'assistant/message') + 1);
  assert.deepEqual(trailing.map(event => event.type), ['step/end', 'turn/end']);
  const cut = log.length - trailing.length - 1;
  const { install, frames } = streamed(log, cut);
  const sent = [install, ...frames.filter(frame => frame !== null)];

  const held = sent.reduce(receive, []);
  assert.equal(frames.slice(-trailing.length).every(frame => frame === null), true, 'no frame is made for them');
  assert.deepEqual(seqsOf(held), log.slice(0, log.length - trailing.length).map(event => event.seq), 'the receiver holds the lane up to the last frame');
  const delivered = new Set(sent.flatMap(frame => seqsOf(frame.lane)));
  assert.equal(trailing.some(event => delivered.has(event.seq)), false, 'and none of the trailing entries is in any frame');

  const driver = laneDriver();
  driver.install(log.slice(0, log.length - trailing.length));
  driver.drain();
  for (const event of trailing) assert.equal(driver.feed(event), null);
  const next = stepOf({ turn: 3, step: 4, text: 'one more' });
  const frame = driver.feed(next.request);
  assert.deepEqual(seqsOf(frame.lane), [...trailing, next.request].map(event => event.seq), 'the next frame carries the entries owed and its own event\'s');
});

test('the events of the bootstrap queue that make no frame at the queue\'s end are owed to the frame after the drain', () => {
  const log = laneLog();
  const tail = 2;
  const cut = Math.floor(log.length / 2);
  const driver = laneDriver();
  for (const event of log.slice(cut)) driver.feed(event);
  driver.install(log.slice(0, cut));
  const drained = driver.drain();
  const delivered = new Set(drained.flatMap(frame => seqsOf(frame.lane)));
  assert.equal(log.slice(-tail).some(event => delivered.has(event.seq)), false);
  const next = stepOf({ turn: 3, step: 4, text: 'one more' });
  assert.deepEqual(seqsOf(driver.feed(next.request).lane).slice(0, tail), log.slice(-tail).map(event => event.seq));
});

test('the lane holds one entry for each event, and the entry of a main call states the usage the reducer admitted for it, a seal\'s withdrawal of the usage from the batches included', () => {
  const log = laneLog();
  const frame = laneDriver().install(log);
  assert.deepEqual(seqsOf(frame.lane), log.map(event => event.seq));
  const usages = new Map(frame.batches.flat().filter(observation => observation.type === 'usage').map(observation => [observation.sourceOrdinal, observation.usage]));
  const requests = frame.lane.filter(entry => entry.request !== undefined);
  assert.deepEqual(requests.map(entry => entry.seq), log.filter(event => event.type === 'assistant/message').map(event => event.seq));
  assert.equal(requests.some(entry => !usages.has(entry.seq)), true, 'a seal took the usage of some request out of the batches');
  for (const entry of requests) {
    assert.equal(typeof entry.request.usage?.cacheRead, 'number', `the usage of the request at ${entry.seq}`);
    if (usages.has(entry.seq)) assert.equal(entry.request.usage, usages.get(entry.seq), 'the one the batch holds, where it holds one');
  }
});
