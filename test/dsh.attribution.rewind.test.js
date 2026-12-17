// Which completions of a DSH log are kept as Attribution Records when the Source rewinds the open epoch. The Surface Projection judges by its own cursor, never by
// the label a frame wears: a rewind is a frame labelled replay, and a completion it meets for the first time is the first ingestion of that call, kept once. Only a seal makes the
// source driver rewind the open epoch now, so the first sight of a result inside a rewind is reached by showing the watcher the seal's frame without the append frame of the answer it replays.
// A real driver, a real watcher over the DSH rig and a store that keeps what it is offered; the logs are the settlement fixtures of `test/dsh.source-driver.test.js`.
import test from 'node:test';
import assert from 'node:assert/strict';

import { SessionWatcher } from '../lib/session-watcher.js';
import { createMeasurementEngine } from '../lib/measurement/engine.js';
import { createDshMeasurementProjection } from '../lib/harness/dsh/measurement-projection.js';
import { createDshSourceDriver } from '../lib/harness/dsh/source-driver.js';
import {
  SESSION, opening, pricedSeal, readCall, stepOf,
} from './helpers/dsh-settlement.js';
import { dshRig } from './helpers/attribution-fixtures.js';

const driverOver = () => createDshSourceDriver({ sessionId: SESSION, onDiagnostics: () => {} });

// A watcher over the DSH rig whose store keeps the Attribution Records it is offered, by the order it was offered them.
function watcherOver() {
  const rig = dshRig();
  const kept = [];
  const store = {
    recallAttribution: () => null,
    rememberAttribution: (sessionId, toolUseId) => { kept.push(toolUseId); },
    archiveSegmentProfile: () => ({ status: 'archived' }),
    archiveSegmentTelemetry: () => ({ status: 'complete' }),
  };
  const watcher = new SessionWatcher({
    sessionId: SESSION,
    sourceLocator: SESSION,
    projectId: '/repo',
    projectRoot: '/repo',
    turnNotesRoot: '/state/turn-notes',
    handoffComposition: {},
    loaderVersion: '1.0.0',
    store,
    dialogueSource: { read: async () => ({ status: 'unavailable', observations: [] }) },
    dialogueProjection: {},
    createEngine: ({ resolveModelPolicy }) => createMeasurementEngine({ resolveModelPolicy }),
    createSurfaceProjection: rig.createSurfaceProjection,
    createMeasurementProjection: (_locator, resolveModelPolicy, readings) => createDshMeasurementProjection({
      resolveModelPolicy, ...rig.interpreters, readings,
    }),
    modelPolicyFor: () => ({ ctp: { ascii: 4, cjk: 2, version: 1 }, cRatio: 10, contextCapacity: 1_000_000, pricing: {} }),
    now: () => 1000,
  });
  return { watcher, kept };
}

// The frames a driver gives the events fed live behind its install, as `[event, frame]` for each event that made one.
function framesOf(events, cut) {
  const driver = driverOver();
  const install = driver.install(events.slice(0, cut));
  driver.drain();
  const frames = [];
  for (const event of events.slice(cut)) {
    const frame = driver.feed(event);
    if (frame !== null) frames.push([event, frame]);
  }
  return { install, frames };
}

// A request of one read of the epoch's own events that the loop cancelled before its dispatch, and the seal over that request, which replays the open epoch and so holds the answer.
function cancelledLog() {
  const { ask, events } = opening();
  const cancelled = stepOf({
    turn: 2, step: 1, calls: [readCall('c', ask.seq)], dispatch: false, isError: true, answer: 'Error: tool call aborted before dispatch',
    error: { name: 'AbortError', code: 'ABORTED_BEFORE_DISPATCH' },
  });
  const sealed = pricedSeal([cancelled.request, ...cancelled.answers], 1);
  return { cut: events.length, log: [...events, ...cancelled.events, ...sealed.events], answer: cancelled.answers[0] };
}

// The result the frame ends with: the rewind holds the whole open epoch, the answer that made it last.
const lastResultOf = frame => frame.batches.flat().filter(({ type }) => type === 'tool-result').at(-1);

test('the first result of a call inside a rewind frame is kept as a record, once', () => {
  const { cut, log, answer } = cancelledLog();
  const { install, frames } = framesOf(log, cut);
  const [, rewind] = frames.find(([, frame]) => frame.transition === 'rewind');
  assert.equal(rewind.captureMode, 'replay', 'precondition: the frame is labelled replay');
  const toolUseId = lastResultOf(rewind).toolUseId;
  const own = frames.find(([event]) => event.seq === answer.seq);
  assert.equal(own[1].transition, 'append', 'precondition: the answer made an append frame of its own, which the watcher below is not shown');

  const { watcher, kept } = watcherOver();
  watcher.applyHarnessFrame(install);
  assert.deepEqual(kept, [], 'the install is a replace: it writes nothing');
  for (const [event, frame] of frames) {
    if (event.seq >= answer.seq && frame !== rewind) continue;
    if (frame === rewind) assert.deepEqual(kept, [], 'the call is not complete before the rewind');
    watcher.applyHarnessFrame(frame);
  }
  assert.deepEqual(kept, [toolUseId], 'only the call whose result the rewind saw first, and the calls the epoch held before are not written again');

  watcher.applyHarnessFrame(rewind);
  assert.deepEqual(kept, [toolUseId], 'the same frame again finds nothing above the cursor');
});

test('the same log applied as one replace, or one replace and its rewind, writes no record', () => {
  const { cut, log } = cancelledLog();
  const { frames } = framesOf(log, cut);
  const [, rewind] = frames.find(([, frame]) => frame.transition === 'rewind');

  const whole = watcherOver();
  whole.watcher.applyHarnessFrame(driverOver().install(log));
  assert.deepEqual(whole.kept, []);

  const replayed = watcherOver();
  replayed.watcher.applyHarnessFrame(driverOver().install(log));
  replayed.watcher.applyHarnessFrame(rewind);
  assert.deepEqual(replayed.kept, [], 'a rewind over a log the source has already ingested is a replay');
});
