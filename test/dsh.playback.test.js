// test/dsh.playback.test.js — the DSH Playback index and driver: one index entry per usage-bearing assistant message,
// and a driver whose frames, cut at any limits, end where the batches the DSH source driver installs for the same
// events stand: appended in turn, and replaced whole where a carrier rewinds.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDshPlaybackDriver, indexDshLog } from '../lib/harness/dsh/playback.js';
import { createDshSourceDriver } from '../lib/harness/dsh/source-driver.js';
import { reduceDshEvent } from '../lib/harness/dsh/transcript-observation.js';
import { hasDshFixture, readDshFixture } from './helpers/dsh-fixtures.js';
import * as E from './helpers/dsh-events.js';
import { SESSION, opening, readCall, stepOf } from './helpers/dsh-settlement.js';
import { verdictsOf } from './helpers/recall-stated.js';

const SESSION_ID = 'session-playback';
const FIXTURES = ['compaction-prune', 'plain-ask', 'subagent'];
const SEQUENCES = {
  compactionFailure: E.compactionFailure,
  retryWithUsage: E.retryWithUsage,
  reusedCallIdAcrossSteps: E.reusedCallIdAcrossSteps,
  toolError: E.toolError,
  askAborted: E.askAborted,
  askEmptyAnswer: E.askEmptyAnswer,
};

const installBatches = events => createDshSourceDriver({ sessionId: SESSION_ID, onDiagnostics: () => {} })
  .install(events).batches.flat();

const USAGE = { inputTokens: 3, outputTokens: 20, totalTokens: 9623, cacheWriteTokens: 9600 };

// The batches of an event slice with at most one main call, whose step in the epoch is given by the fixture.
const measuredBatches = (events, epochCalls) => events.flatMap((event) => {
  const { observations } = reduceDshEvent(event);
  const batch = event.type === 'assistant/message' ? [
    { type: 'main-call', sourceOrdinal: event.seq },
    ...observations.map(observation => observation.type === 'usage' ? { ...observation, epochCalls } : observation),
  ] : observations;
  return batch.length > 0 ? [batch] : [];
});

test('the index holds one limit and ts per assistant message that carries usage, in log order', () => {
  const events = E.sessionLog([
    E.turnStart(),
    E.userMessage({ text: 'Go.' }),
    E.stepStart({ step: 1 }),
    E.attempt({ step: 1, usageChunk: USAGE, finish: { kind: 'error', failure: { message: 'cut', code: 'X' } } }),
    E.assistantMessage({ step: 1, text: 'first', usage: USAGE }),
    E.stepEnd({ step: 1 }),
    E.stepStart({ step: 2 }),
    E.assistantMessage({ step: 2, text: 'no usage' }),
    E.assistantMessage({ step: 2, text: 'malformed usage', usage: { inputTokens: 'many' } }),
    E.assistantMessage({ step: 2, text: 'last', usage: USAGE }),
    E.stepEnd({ step: 2 }),
    E.turnEnd(),
  ]);

  assert.deepEqual(indexDshLog(events), [
    { limit: 4, ts: events[4].time },
    { limit: 8, ts: events[8].time },
    { limit: 9, ts: events[9].time },
  ]);
});

test('the first returned frame replaces and every later one appends, under the captureMode given', () => {
  const events = E.toolError();
  const driver = createDshPlaybackDriver({ sessionId: SESSION_ID, events });

  assert.deepEqual(driver.advance({ limit: 3 }), {
    transition: 'replace', sourceLocator: SESSION_ID, batches: measuredBatches(events.slice(0, 4), 1),
    sourceObserved: true, captureMode: 'replay',
  });
  assert.deepEqual(driver.advance({ captureMode: 'live', limit: 5 }), {
    transition: 'append', batches: measuredBatches(events.slice(4, 6)), sourceObserved: true,
    captureMode: 'live',
  });
  assert.deepEqual(driver.advance({ captureMode: 'replay', limit: 9 }), {
    transition: 'append', batches: measuredBatches(events.slice(6, 10), 2), sourceObserved: true,
    captureMode: 'replay',
  });
});

test('an advance whose events yield no Observation returns null and the next frame still replaces', () => {
  const events = E.toolError();
  const driver = createDshPlaybackDriver({ sessionId: SESSION_ID, events });

  // turn/start alone yields no Observation, and the repeated limit takes no further event.
  assert.equal(driver.advance({ limit: 0 }), null);
  assert.equal(driver.advance({ limit: 0 }), null);
  const frame = driver.advance({ limit: 3 });
  assert.equal(frame.transition, 'replace');
  assert.deepEqual(frame.batches, measuredBatches(events.slice(1, 4), 1));
});

test('Infinity takes every event left and a later advance returns null', () => {
  const events = E.reusedCallIdAcrossSteps();
  const driver = createDshPlaybackDriver({ sessionId: SESSION_ID, events });

  driver.advance({ limit: 4 });
  const rest = driver.advance({ limit: Infinity });
  assert.equal(rest.transition, 'append');
  assert.deepEqual(rest.batches, measuredBatches(events.slice(5), 2));
  assert.equal(driver.advance({}), null);
  assert.equal(driver.advance({ limit: Infinity }), null);
});

test('after each advance over any split of the log, the frames so far flatten to the install frame\'s batches of the events up to that limit', () => {
  for (const [name, sequence] of Object.entries(SEQUENCES)) {
    const events = sequence();
    const splits = [
      ...events.map(event => [event.seq, Infinity]),
      [...indexDshLog(events).map(entry => entry.limit), Infinity],
      [Infinity],
    ];
    for (const limits of splits) {
      const driver = createDshPlaybackDriver({ sessionId: SESSION_ID, events });
      const played = [];
      for (const limit of limits) {
        const frame = driver.advance({ limit });
        if (frame !== null) played.push(...frame.batches);
        assert.deepEqual(played.flat(), installBatches(events.filter(event => event.seq <= limit)),
          `${name} split at ${limits.join(', ')}, after limit ${limit}`);
      }
    }
  }
});

test('each fixture log played through its index limits and a final unbounded advance yields the install frame\'s batches', async t => {
  for (const name of FIXTURES) {
    await t.test(name, { skip: !hasDshFixture(name) }, () => {
      const { events } = readDshFixture(name);
      const driver = createDshPlaybackDriver({ sessionId: SESSION_ID, events });
      const played = [];
      for (const limit of [...indexDshLog(events).map(entry => entry.limit), Infinity]) {
        const frame = driver.advance({ limit });
        if (frame !== null) played.push(...frame.batches);
      }
      assert.deepEqual(played.flat(), installBatches(events));
    });
  }
});

// The two-step read with a carrier after its first step that withdraws the question and that step.
function sealedAfterFirstStep() {
  const events = E.reusedCallIdAcrossSteps();
  const carrier = E.innerSealCarrier({ sourceEventSeqs: events.slice(1, E.FIRST_STEP_END + 1).map(event => event.seq) });
  return E.sessionLog([...events.slice(0, E.FIRST_STEP_END + 1), carrier, ...events.slice(E.FIRST_STEP_END + 1)]);
}

test('a chunk whose carrier rewinds is a replay replace of the folded batches, whatever captureMode the advance names', () => {
  const events = sealedAfterFirstStep();
  const carrierSeq = E.FIRST_STEP_END + 1;
  const driver = createDshPlaybackDriver({ sessionId: SESSION_ID, events });
  driver.advance({ limit: carrierSeq - 1 });
  assert.deepEqual(driver.advance({ captureMode: 'live', limit: carrierSeq + 2 }), {
    transition: 'replace', sourceLocator: SESSION_ID, batches: createDshSourceDriver({ sessionId: SESSION_ID, onDiagnostics: () => {} })
      .install(events.slice(0, carrierSeq + 3)).batches,
    sourceObserved: true, captureMode: 'replay',
  });
  assert.equal(driver.advance({ captureMode: 'live', limit: Infinity }).transition, 'append');
});

test('a log with a carrier played over any split ends each advance where the install of the events up to its limit stands', () => {
  const events = sealedAfterFirstStep();
  const splits = [
    ...events.map(event => [event.seq, Infinity]),
    [...indexDshLog(events).map(entry => entry.limit), Infinity],
    [Infinity],
  ];
  for (const limits of splits) {
    const driver = createDshPlaybackDriver({ sessionId: SESSION_ID, events });
    let played = [];
    for (const limit of limits) {
      const frame = driver.advance({ limit });
      if (frame?.transition === 'replace') played = [...frame.batches];
      else if (frame !== null) played.push(...frame.batches);
      assert.deepEqual(played.flat(), installBatches(events.filter(event => event.seq <= limit)),
        `split at ${limits.join(', ')}, after limit ${limit}`);
    }
  }
});

test('a played log states no recall and no verdict on its main calls, however many seals it holds: Playback stays the ordinary path', () => {
  const { ask, events } = opening();
  const post = stepOf({ turn: 2, step: 1, calls: [readCall('a', ask.seq)] });
  const log = [...events, ...post.events];
  const played = createDshPlaybackDriver({ sessionId: SESSION, events: log }).advance({});
  const mainCalls = played.batches.flat().filter(observation => observation.type === 'main-call');
  assert.equal(mainCalls.length, 2);
  assert.deepEqual(mainCalls.filter(observation => 'recall' in observation || 'verdict' in observation), []);
  assert.deepEqual(verdictsOf([createDshSourceDriver({ sessionId: SESSION, onDiagnostics: () => {} }).install(log)]), [[post.request.seq, 'pure']], 'control: the recall projection classifies the requests of the same log from the lane of the Source');
});
