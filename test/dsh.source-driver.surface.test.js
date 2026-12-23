// The frames of the DSH source driver that carry the surface (`lib/harness/dsh/source-driver.js` with `surface`, the translation of `lib/harness/dsh/surface-facts.js`): the facts each frame brings, which events make a frame for them alone, and what a rewind or a rebuild takes again. The translation is the real one over the checkout's own surface fold (`SW_DSH_CHECKOUT`); the cases that need it are skipped without one.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';

import { createDshSourceDriver } from '../lib/harness/dsh/source-driver.js';
import { createSurfaceFacts } from '../lib/harness/dsh/surface-facts.js';
import { callIdOf, reduceDshEvent } from '../lib/harness/dsh/transcript-observation.js';
import { SW_RECORD, TOOL_ANSWER, TOOL_EXECUTION, isFactObservation } from '../lib/handoff-facts.js';
import { SURFACE_KIT } from './helpers/dsh-mode-kit.js';
import {
  assistantMessage, compactCheckpoint, gateCallRecord, ignorableEvent, innerSealCarrier, prunedResult, sessionLog, stepEnd, stepStart,
  toolCall, toolResult, turnEnd, turnStart, userMessage, imageMessage, imageOffload, loadReads, walletAlertRecord,
} from './helpers/dsh-events.js';

const NEEDS_CHECKOUT = SURFACE_KIT === null ? { skip: 'SW_DSH_CHECKOUT is unset' } : {};
const SESSION = 'session-surface';
const USAGE = { inputTokens: 5, outputTokens: 80, totalTokens: 9_725, cacheReadTokens: 9_600, cacheWriteTokens: 40 };

const driverOver = ({ kit = SURFACE_KIT, qualifyCalls } = {}) => createDshSourceDriver({
  sessionId: SESSION, onDiagnostics: () => {}, ...qualifyCalls === undefined ? {} : { qualifyCalls },
  ...kit === null ? {} : { surface: createSurfaceFacts(kit) },
});

/** A driver installed over `snapshot` and drained, then given `live` one event at a time: the frames it made, null for an event that made none. */
function run({ snapshot = [], live = [], ...options }) {
  const driver = driverOver(options);
  const install = driver.install(snapshot);
  driver.drain();
  return { driver, install, frames: live.map(event => driver.feed(event)) };
}

const callMessage = (callId, step) => assistantMessage({ turn: 1, step, toolCalls: [{ id: callId, name: 'read', arguments: JSON.stringify({ file_path: 'src/a.js' }) }], usage: USAGE });
const factsOf = frame => frame.surface;
const atsOf = frame => frame.surface.map(fact => fact.at);
const carrier = (cited, first = cited[0], last = cited.at(-1)) => innerSealCarrier({
  sourceEventSeqs: cited.map(event => event.seq), startSeq: first.seq, endSeq: last.seq, slots: [{ seqs: [] }],
});

// A harness note is a surface node whose event yields no observation the measurement keeps, so a carrier that replaces only it rewrites no batch.
const note = () => userMessage({ text: 'a note from the harness', kind: 'harness-note' });

describe('an event that changes the surface alone makes a frame of its own', NEEDS_CHECKOUT, () => {
  test('a carrier that rewrites no batch and a pruner replacement each give a frame with no batch and their fact', () => {
    const head = userMessage({ text: 'ask' });
    const harness = note();
    const call = callMessage('c1', 1);
    const result = toolResult({ callId: 'c1', step: 1, text: 'long' });
    const seal = carrier([harness]);
    const prune = prunedResult(result);
    const events = sessionLog([head, harness, call, result, seal, prune]);
    const { frames } = run({ snapshot: events.slice(0, 2), live: events.slice(2) });
    const [callFrame, resultFrame, sealFrame, pruneFrame] = frames;
    assert.deepEqual(callFrame.surface, []);
    assert.deepEqual(resultFrame.surface, []);
    assert.deepEqual({ ...sealFrame, surface: undefined, lane: undefined }, { transition: 'append', batches: [], sourceObserved: true, captureMode: 'live', surface: undefined, lane: undefined });
    assert.deepEqual(sealFrame.surface.map(({ at, rebase }) => [at, rebase]), [[4, true]]);
    assert.deepEqual(pruneFrame.batches, []);
    assert.equal(pruneFrame.transition, 'append');
    assert.deepEqual(pruneFrame.surface, [{ at: 5, sources: [events[4].data.source], pruned: [callIdOf(1, 1, 'c1')], rebase: false }]);
  });

  test('an event that yields a batch and states a fact makes one frame with both: a load read message with paths', () => {
    const [head, reads] = sessionLog([userMessage({ text: 'ask' }), loadReads()]);
    const { frames: [frame] } = run({ snapshot: [head], live: [reads] });
    assert.equal(frame.transition, 'append');
    assert.equal(frame.batches.length, 1);
    assert.deepEqual(frame.surface, [{ at: 1, sources: [reads.data.source], pruned: [], rebase: false }]);
  });

  test('an event that states no fact and yields no batch still makes no frame, and a frame the call counts ask for is what it was, with no fact', () => {
    const [head, harness] = sessionLog([userMessage({ text: 'ask' }), note()]);
    const settle = sessionLog([stepStart(), assistantMessage({ step: 1, text: 'ok', usage: { ...USAGE, cacheReadTokens: 10_000 } }), stepEnd(), turnEnd()]);
    const quiet = run({ snapshot: [head, harness], live: [{ ...turnStart(), seq: 2 }] });
    assert.deepEqual(quiet.frames, [null]);
    const counted = createDshSourceDriver({ sessionId: SESSION, onDiagnostics: () => {}, qualifyCalls: () => true, surface: createSurfaceFacts(SURFACE_KIT) });
    const log = sessionLog([turnStart(), userMessage({ text: 'ask' }), ...settle]);
    counted.install(log.slice(0, 4));
    counted.drain();
    const end = counted.feed(log[4]);
    assert.deepEqual({ ...end, lane: undefined }, { transition: 'append', batches: [], sourceObserved: true, captureMode: 'live', qualifiedCalls: 1, surface: [], lane: undefined });
  });
});

describe('the facts a frame carries', NEEDS_CHECKOUT, () => {
  // Two epochs: a pruner replacement and a checkpoint in the first, and in the second a pruner replacement and a carrier whose seal rewrites batches.
  function twoEpochs() {
    const open = userMessage({ text: 'ask' });
    const c1 = callMessage('c1', 1);
    const r1 = toolResult({ callId: 'c1', step: 1, text: 'long' });
    const p1 = prunedResult(r1);
    const clear = { ...compactCheckpoint({ startSeq: open.seq, endSeq: p1.seq }), sourceEventSeqs: [open.seq, c1.seq, p1.seq] };
    const ask = userMessage({ text: 'again' });
    const c2 = callMessage('c2', 2);
    const r2 = toolResult({ callId: 'c2', step: 2, text: 'long' });
    const p2 = prunedResult(r2);
    const seal = carrier([ask, c2, p2]);
    return sessionLog([open, c1, r1, p1, clear, ask, c2, r2, p2, seal]);
  }

  test('a rebuild frame carries every fact of the snapshot, those of every epoch, in log order', () => {
    const events = twoEpochs();
    const frame = driverOver().install(events);
    assert.equal(frame.transition, 'replace');
    assert.deepEqual(atsOf(frame), [3, 4, 8, 9]);
  });

  test('a rewind frame carries the facts of the open epoch alone, those of its checkpoint included, and an append frame only its own event\'s', () => {
    const events = twoEpochs();
    const { frames } = run({ snapshot: events.slice(0, 8), live: events.slice(8) });
    const [pruneFrame, sealFrame] = frames;
    assert.equal(pruneFrame.transition, 'append');
    assert.deepEqual(atsOf(pruneFrame), [8]);
    assert.equal(sealFrame.transition, 'rewind', 'the seal rewrites the batches of the events it replaces');
    assert.deepEqual(atsOf(sealFrame), [4, 8, 9]);
  });

  test('a snapshot\'s queued events drain as frames of their own facts, and the history is not sent again', () => {
    const events = twoEpochs();
    const driver = driverOver();
    for (const event of events.slice(6)) assert.equal(driver.feed(event), null);
    assert.deepEqual(atsOf(driver.install(events.slice(0, 6))), [3, 4]);
    const frames = driver.drain();
    assert.deepEqual(frames.map(frame => [frame.transition, atsOf(frame)]), [['append', []], ['append', []], ['append', [8]], ['rewind', [4, 8, 9]]]);
  });

  test('a frame is the driver\'s no longer once it is handed out: events fed after it and an edit of its array change neither the frame nor a frame that follows', () => {
    const events = twoEpochs();
    const driver = driverOver();
    const install = driver.install(events.slice(0, 8));
    driver.drain();
    const handed = [...install.surface];
    const pruneFrame = driver.feed(events[8]);
    assert.deepEqual(install.surface, handed, 'the install frame is the same after another event');
    install.surface.push('edited');
    pruneFrame.surface.push('edited');
    const rewind = driver.feed(events[9]);
    assert.deepEqual(atsOf(rewind), [4, 8, 9]);
  });
});

describe('the facts of an automatic handoff', NEEDS_CHECKOUT, () => {
  // The same content in two logs. One states, at the rows between it, a call's execution, the result that answers it and two records this plugin wrote; the other has an event that states nothing at each of those rows and a result that cites nothing. A fact is no content (`lib/handoff-facts.js`), so the frames, their lanes aside, are the same.
  test('a log that states them makes the frames of the log that states none, and the events that state nothing else make none', () => {
    const head = userMessage({ text: 'ask' });
    const harness = note();
    const call = callMessage('c1', 1);
    const execution = toolCall({ callId: 'c1', name: 'read' });
    const result = toolResult({ callId: 'c1', step: 1, text: 'long' });
    const records = [walletAlertRecord(), gateCallRecord({ alertSeq: 3, decision: 'HANDOFF' })];
    const seal = carrier([harness]);
    const prune = prunedResult(result);
    const stating = sessionLog([head, harness, call, execution, { ...result, sourceEventSeqs: [execution.seq] }, ...records, seal, prune]);
    const quiet = sessionLog([head, harness, call, ignorableEvent(), result, ...records.map(() => ignorableEvent()), seal, prune]);

    const factTypes = log => new Set(log.flatMap(event => reduceDshEvent(event).observations).filter(isFactObservation).map(({ type }) => type));
    for (const type of [TOOL_EXECUTION, TOOL_ANSWER, SW_RECORD]) {
      assert.equal(factTypes(stating).has(type), true, `precondition: the log states ${type}`);
      assert.equal(factTypes(quiet).has(type), false, `precondition: the log states no ${type}`);
    }

    const framesOf = (log) => {
      const { install, frames } = run({ snapshot: log.slice(0, 2), live: log.slice(2) });
      return [install, ...frames];
    };
    const [stated, silent] = [stating, quiet].map(framesOf);
    const withoutLane = frames => frames.map(frame => (frame === null ? null : { ...frame, lane: undefined }));
    assert.deepEqual(withoutLane(stated), withoutLane(silent));
    assert.deepEqual(stated.map(frame => frame === null), [false, false, true, false, true, true, false, false], 'the execution and the two records make no frame');
    for (const frame of stated.filter(each => each !== null)) assert.equal(frame.batches.flat().some(isFactObservation), false);
  });
});

describe('a driver with no surface', () => {
  test('puts no surface on a frame, and an event that changes the surface alone makes none', () => {
    const open = userMessage({ text: 'ask' });
    const harness = note();
    const call = callMessage('c1', 1);
    const result = toolResult({ callId: 'c1', step: 1, text: 'long' });
    const events = sessionLog([open, harness, call, result, prunedResult(result)]);
    const { install, frames } = run({ snapshot: events.slice(0, 2), live: events.slice(2), kit: null });
    assert.equal('surface' in install, false);
    assert.equal(frames.at(-1), null);
    for (const frame of frames.filter(each => each !== null)) assert.equal('surface' in frame, false);
  });
});

describe('what the frames say to the surface projection', NEEDS_CHECKOUT, () => {
  test('a surface the host cannot fold states unknown in the frame of the fold that finds it, and the frames before it are known', () => {
    const image = imageMessage({ images: 1 });
    const offload = imageOffload({ targets: [{ seq: image.seq, imageIndexes: [0] }] });
    const harness = note();
    const seal = carrier([harness]);
    const events = sessionLog([image, offload, harness, seal]);
    const registered = run({ snapshot: events.slice(0, 1), live: events.slice(1) });
    assert.deepEqual(registered.frames.map(frame => frame === null ? null : atsOf(frame)), [null, null, [3]]);
    assert.equal(registered.frames[2].surface[0].unknown, undefined);
    const bare = run({ snapshot: events.slice(0, 1), live: events.slice(1), kit: { ...SURFACE_KIT, projections: [] } });
    assert.deepEqual(bare.frames.map(frame => frame === null ? null : frame.surface), [null, null, [{ at: 3, unknown: true }]]);
    assert.deepEqual(registered.frames[0], null, 'the offload itself made no frame');
    assert.deepEqual(registered.frames[1], null);
  });
});
