// The recall stage of a `SessionWatcher` (`createRecallProjection` of `lib/session-watcher.js`): the lane of each frame is judged behind the surface and ahead of the measurement, the classification of a request is committed once when the next main call opens, and every call, a recall request's included, is one ordinary slot of the interval it closes.
// The real watcher, Engine and Measurement Projection run over the frames the DSH source driver makes of authored logs (`test/helpers/dsh-settlement.js`), the Recall Projection real or left out; what is read is the step records the Projection states, which the Engine keeps in a frame of its own, and the Engine's public readings.
// The price ratio of the Engine is 2 and the seals record the same, so the closed forms are small numbers; the stocks are cache reads alone, whose cost is their own count.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';

import { SessionWatcher } from '../lib/session-watcher.js';
import { createMeasurementEngine } from '../lib/measurement/engine.js';
import { createRecallProjection } from '../lib/inner-seal/recall-projection.js';
import { stateSameOf } from '../lib/harness/dsh/carrier-table.js';
import { createDshMeasurementProjection } from '../lib/harness/dsh/measurement-projection.js';
import { createDshSourceDriver } from '../lib/harness/dsh/source-driver.js';
import { modelPolicyFor } from '../lib/model-policy.js';
import { RECALL_SHARE_ALPHA } from '../lib/constants.js';
import { cadencedWalletInterval } from '../lib/wallet-cadence.js';
import {
  compactCheckpoint, toolCall, toolResult,
} from './helpers/dsh-events.js';
import {
  clear, pricedSeal, readCall, stepOf, tokens,
} from './helpers/dsh-settlement.js';
import { dshRig } from './helpers/attribution-fixtures.js';

const SESSION = 's-recall-stage';
const RATIO = 2;
const ALPHA = RECALL_SHARE_ALPHA;
const near = (actual, expected, message = '', tolerance = 1e-9) => assert.ok(Math.abs(actual - expected) < tolerance, `${message} ${actual} ≈ ${expected}`.trim());

// The store a watcher archives to and keeps Attribution Records in: it keeps and recalls nothing.
const makeStore = () => ({
  recallAttribution: () => null,
  rememberAttribution() {},
  archiveSegmentProfile: () => ({ status: 'archived' }),
  archiveSegmentTelemetry: () => ({ status: 'complete' }),
  findPendingHandoffsByProject: () => ({ status: 'none' }),
  deliverHandoffByToken: () => null,
  listTurnNotes: () => [],
  upsertTurnNotes: () => {},
});

// A watcher over the real Engine and the DSH Measurement Projection, with the Recall Projection `recall` gives (the real one unless it is false, or a factory), and the step records the Projection states of the open epoch's last pass, by the seq of the request they belong to.
function rigOf({ recall = true, onSurface } = {}) {
  const rig = dshRig();
  const log = [];
  let openFrom = 0;
  const watcher = new SessionWatcher({
    sessionId: SESSION,
    sourceLocator: SESSION,
    projectId: '/repo',
    projectRoot: '/repo',
    turnNotesRoot: '/state/turn-notes',
    handoffComposition: {},
    loaderVersion: '1.0.0',
    store: makeStore(),
    dialogueSource: { read: async () => ({ status: 'unavailable', observations: [] }) },
    dialogueProjection: {},
    createEngine: createMeasurementEngine,
    createSurfaceProjection: rig.createSurfaceProjection,
    createMeasurementProjection: (_locator, resolveModelPolicy, readings) => {
      log.length = 0;
      openFrom = 0;
      const inner = createDshMeasurementProjection({ resolveModelPolicy, ...rig.interpreters, readings });
      return {
        ...inner,
        project(observation, frameCtx) {
          const projected = inner.project(observation, frameCtx);
          for (const record of projected.records) {
            if (record.type === 'epoch') openFrom = log.length;
            if (record.type === 'step') log.push(record);
          }
          return projected;
        },
        rewindEpoch(frameCtx) {
          log.length = openFrom;
          inner.rewindEpoch(frameCtx);
        },
      };
    },
    ...(recall === false ? {} : { createRecallProjection: recall === true ? createRecallProjection : recall }),
    modelPolicyFor: modelId => ({ ...modelPolicyFor(modelId), cRatio: RATIO }),
    now: () => 1000,
    ...(onSurface === undefined ? {} : { onSurface }),
  });
  const steps = () => log.map(record => ({ ...record, seq: Number(/(\d+)$/.exec(record.id)[1]) })).sort((a, b) => a.seq - b.seq);
  return { watcher, steps };
}

// The frames of a log that follow the ones its opening (the head and its seal) made.
const framesAfter = (opening, events) => liveFrames(events).slice(liveFrames(opening).length);
const driverOf = () => createDshSourceDriver({ sessionId: SESSION, onDiagnostics: () => {} });
// The frames a log gives fed live to a session that began empty, installed whole, and installed as a prefix behind a bootstrap queue of the whole log.
function liveFrames(events) {
  const driver = driverOf();
  const frames = [driver.install([])];
  driver.drain();
  for (const event of events) {
    const frame = driver.feed(event);
    if (frame !== null) frames.push(frame);
  }
  return frames;
}
const coldFrames = events => [driverOf().install(events)];
function queuedFrames(events, cut) {
  const driver = driverOf();
  for (const event of events) driver.feed(event);
  return [driver.install(events.slice(0, cut)), ...driver.drain()];
}

function run(frames, options) {
  const rig = rigOf(options);
  for (const frame of frames) rig.watcher.applyHarnessFrame(frame);
  return rig;
}

// What the Engine reads of the open segment: the position and the interval each call closed, the readings the lamp reads. The step's own fields beside them are the Engine's counters, equal where the path of calls is.
const readingsOf = ({ watcher }) => ({
  history: watcher.getHistory().map(({ u, pp, L, B }) => ({ u, pp, L, B })),
  samples: watcher.readRateLampFrame(0).samples.map(({ deltaW, mf, position }) => ({ deltaW, mf, position })),
});

// The step records as the position reads them: by request, the share the step read and the count of main calls as its distance from the first step's.
function shapeOf({ steps }) {
  const all = steps();
  return all.map(step => ({
    seq: step.seq,
    from: step.mainCallOrdinal - all[0].mainCallOrdinal,
    ...(step.p === undefined ? {} : { p: step.p }),
  }));
}
const stepOfSeq = (rig, { request }) => rig.steps().find(step => step.seq === request.seq);

// ── The logs ─────────────────────────────────────────────────────────────────

// The head of the epoch at stock 1000 and the seal over it, whose ratio is 2: the calls behind it can be judged, and the first of them is its post.
function sealedHead() {
  const head = stepOf({ turn: 1, step: 1, admit: ['please work'], text: 'working', usage: tokens(0, 5, 1000) });
  const [ask] = head.admitted;
  const sealed = pricedSeal([ask, head.request], 1);
  return { head, ask, sealed, events: [...head.events, ...sealed.events] };
}
const ordinary = (step, stock, { turn = 2 } = {}) => stepOf({ turn, step, text: `step ${step}`, usage: tokens(0, 5, stock) });
// A request that reads back the event `ask`: a pure recall once dispatched, whose bill is its stock read from the cache.
const rereading = (step, stock, ask, { turn = 2, ...rest } = {}) => stepOf({ turn, step, calls: [readCall(`r${step}`, ask.seq)], usage: tokens(0, 5, stock), ...rest });
const eventsOf = (...steps) => steps.flatMap(each => each.events);
const aborted = { isError: true, answer: 'Error: tool call aborted before dispatch', error: { name: 'AbortError', code: 'ABORTED_BEFORE_DISPATCH' } };

// The ladder of the report's worked example: the head A at 1000, a post P at 1200, a request R that reads an event back at 1500, then J at 2200 and K at 2000.
function ladder({ recallAt = 1500 } = {}) {
  const opening = sealedHead();
  const P = ordinary(1, 1200);
  const R = rereading(2, recallAt, opening.ask);
  const J = ordinary(3, 2200);
  const K = ordinary(4, 2000);
  return { ...opening, P, R, J, K, events: [...opening.events, ...eventsOf(P, R, J, K)] };
}

describe('the recall stage of a watcher', () => {
  test('a watcher that is given no recall projection reads no classification, and reads as a watcher whose frames carry no lane', () => {
    const { events, J } = ladder();
    const frames = liveFrames(events);
    const without = run(frames, { recall: false });
    const bare = run(frames.map(({ lane: _lane, ...frame }) => frame));
    const given = run(frames);

    assert.deepEqual(without.steps().filter(step => step.p !== undefined), []);
    assert.deepEqual(readingsOf(without), readingsOf(bare));
    near(stepOfSeq(given, J).p, ALPHA, 'control: the injected projection moves what the watcher reads');
  });

  test('a request is committed once, when the next main call opens: its step reads no classification of its own, and the next one reads it', () => {
    const { events, P, R, J, K } = ladder();
    const rig = run(liveFrames(events));

    assert.equal(stepOfSeq(rig, P).p, undefined);
    assert.equal(stepOfSeq(rig, R).p, 0, 'P was other: zero is an estimate');
    near(stepOfSeq(rig, J).p, (1 - ALPHA) * 0 + ALPHA, 'J reads R');
    near(stepOfSeq(rig, K).p, (1 - ALPHA) * ALPHA);
  });
});

describe('a request of state reads', () => {
  const BLOCK = { asOfSeq: 9, items: { workingDirectory: { value: '/repo/app' } } };
  const polling = (step, stock, answer) => stepOf({ turn: 2, step, calls: [{ id: `w${step}`, name: 'working_directory', arguments: '{}' }], answer, usage: tokens(0, 5, stock) });
  const ladderOf = (answer) => {
    const head = stepOf({ turn: 1, step: 1, admit: ['please work'], text: 'working', usage: tokens(0, 5, 1000) });
    const [ask] = head.admitted;
    const sealed = pricedSeal([ask, head.request], 1, { carrier: { changes: { state: BLOCK } } });
    const P = ordinary(1, 1200);
    const R = polling(2, 1500, answer);
    const J = ordinary(3, 2200);
    return { P, R, J, events: [...head.events, ...sealed.events, ...eventsOf(P, R, J)] };
  };
  const withState = () => createRecallProjection({ same: stateSameOf });

  test('S1 its classification is committed once, when the next main call opens, however the log reached the watcher: the answer the block shows is read by the next step as a recall, and an answer that differs from it as none', () => {
    const { events, R, J } = ladderOf('/repo/app');
    for (const [way, frames] of [['live', liveFrames(events)], ['cold', coldFrames(events)]]) {
      const rig = run(frames, { recall: withState });
      assert.equal(stepOfSeq(rig, R).p, 0, `${way}: R reads no classification of its own`);
      near(stepOfSeq(rig, J).p, ALPHA, `${way}: J reads R as a recall`);
    }
    const differing = ladderOf('/repo/elsewhere');
    near(stepOfSeq(run(liveFrames(differing.events), { recall: withState }), differing.J).p, 0, 'the answer that differs from the block');
  });
});

// ── A request whose classification changes more than once ────────────────────

describe('a request whose classification changes, committed once', () => {
  const alphaAfter = (...samples) => samples.reduce((share, sample) => (1 - ALPHA) * share + (sample === 'pure' ? ALPHA : 0), 0);

  test('unknown, pure and then other, a read the loop dispatched and then answered as one it never started: the next main call counts one sample of other', () => {
    const { ask, events: opening } = sealedHead();
    const S = rereading(1, 1100, ask);
    const R = rereading(2, 1200, ask, aborted);
    const J = ordinary(3, 1300);
    const frames = liveFrames([...opening, ...eventsOf(S, R, J)]);
    const rig = run(frames);

    assert.deepEqual(framesAfter(opening, [...opening, ...eventsOf(S, R, J)]).filter(frame => frame.transition === 'rewind'), [], 'a change of classification replays nothing');
    near(stepOfSeq(rig, R).p, alphaAfter('pure'));
    near(stepOfSeq(rig, J).p, alphaAfter('pure', 'other'), 'one sample, whatever R was on the way');
    assert.deepEqual(shapeOf(run(coldFrames([...opening, ...eventsOf(S, R, J)]))), shapeOf(rig));
  });

  test('other and then pure, a read the guard blocked: the next main call counts one sample of pure', () => {
    const { ask, events: opening } = sealedHead();
    const S = rereading(1, 1100, ask);
    const file = { id: 'g', name: 'read', arguments: JSON.stringify({ file_path: 'b.js' }) };
    const R = stepOf({ turn: 2, step: 2, calls: [file], blocked: ['g'], isError: true, answer: 'Error: already in your context', usage: tokens(0, 5, 1400) });
    const J = ordinary(3, 1500);
    const frames = liveFrames([...opening, ...eventsOf(S, R, J)]);
    const rig = run(frames);

    assert.deepEqual(framesAfter(opening, [...opening, ...eventsOf(S, R, J)]).filter(frame => frame.transition === 'rewind'), []);
    near(stepOfSeq(rig, J).p, alphaAfter('pure', 'pure'));
    assert.deepEqual(shapeOf(run(coldFrames([...opening, ...eventsOf(S, R, J)]))), shapeOf(rig));
  });
});

// ── A request still open when the next one opens ─────────────────────────────

describe('a request still unknown when the next main call opens', () => {
  test('is skipped: it counts no sample, and the proof that reaches it afterwards is ignored and replays nothing', () => {
    const { ask, events: opening } = sealedHead();
    const S = rereading(1, 1100, ask);
    // A read that the model requested and the loop has neither dispatched nor answered when the next step opens.
    const R = rereading(2, 1200, ask, { dispatch: false, results: false });
    const J = ordinary(3, 1300);
    const late = [
      toolCall({ turn: 2, step: 2, callId: 'r2', name: R.request.data.message.content[0].name, arguments: R.request.data.message.content[0].arguments }),
      toolResult({ turn: 2, step: 2, callId: 'r2', text: 'the event text' }),
    ];
    const K = ordinary(4, 1400);
    const log = [...opening, ...eventsOf(S, R, J), ...late, ...K.events];
    const frames = liveFrames(log);
    const rig = run(frames);

    assert.deepEqual(framesAfter(opening, log).filter(frame => frame.transition === 'rewind'), [], 'no frame replays the epoch for it');
    near(stepOfSeq(rig, R).p, ALPHA);
    near(stepOfSeq(rig, J).p, ALPHA, 'R is skipped: the share stands where S left it');
    near(stepOfSeq(rig, K).p, (1 - ALPHA) * ALPHA, 'J counted as other, and the proof R has now is no sample');
    assert.deepEqual(shapeOf(run(coldFrames(log))), shapeOf(rig));
  });
});

// ── A seal behind the request ────────────────────────────────────────────────

describe('a seal between the request and the next main call', () => {
  // The three ways the same log reaches a watcher: fed live, installed whole, and installed as a prefix behind the bootstrap queue.
  const pathsOf = (events, cut) => [liveFrames(events), coldFrames(events), queuedFrames(events, cut)].map(frames => run(frames));

  test('the classification of a request whose usage the seal took off the batches is the one it has with no seal behind it, and the next measured point reads it however the log reached the watcher', () => {
    const { ask, events: opening } = sealedHead();
    // The events are made in the order of the log, so that their seqs ascend with it.
    const P = ordinary(1, 1200);
    const R = rereading(2, 1500, ask);
    const sealR = pricedSeal([R.request], 1);
    const J = ordinary(3, 2200);
    const K = ordinary(4, 2000);
    const whole = [...opening, ...eventsOf(P, R), ...sealR.events, ...eventsOf(J, K)];
    const unsealed = [...opening, ...eventsOf(P, R, J, K)];

    near(stepOfSeq(run(coldFrames(unsealed)), J).p, ALPHA, 'P was other and R pure');
    const [live, cold, queued] = pathsOf(whole, opening.length + 3);
    for (const rig of [live, cold, queued]) {
      assert.equal(rig.steps().some(step => step.seq === R.request.seq), false, 'the seal took the usage of R off its batch');
      near(stepOfSeq(rig, J).p, ALPHA, 'the share is the same one');
    }
    assert.ok(liveFrames(whole).some(frame => frame.transition === 'rewind'), 'the seal replays the epoch');
    assert.deepEqual(shapeOf(live), shapeOf(cold));
    assert.deepEqual(shapeOf(queued), shapeOf(cold));
    assert.deepEqual(readingsOf(live), readingsOf(cold));
    assert.deepEqual(readingsOf(queued), readingsOf(cold));
  });

  test('only a seal replays the epoch: the frames of a log of recall requests that no seal comes after are all appends', () => {
    const { ask, events: opening } = sealedHead();
    const log = [...opening, ...eventsOf(rereading(1, 1100, ask), rereading(2, 1200, ask, aborted), ordinary(3, 1300), rereading(4, 1400, ask))];
    assert.ok(liveFrames(opening).some(frame => frame.transition === 'rewind'), 'control: the seal of the opening is a rewind');
    assert.deepEqual([...new Set(framesAfter(opening, log).map(frame => frame.transition))], ['append']);
  });
});

// ── A recall request in the interval it closes ───────────────────────────────

describe('a recall request in the interval fold', () => {
  test('a request with no usage is a pure recall: the share counts it, and it has no step of its own', () => {
    const { ask, events: opening } = sealedHead();
    const P = ordinary(1, 1200);
    const R = rereading(2, 1500, ask);
    delete R.request.data.usage;
    const J = ordinary(3, 2200);
    const rig = run(liveFrames([...opening, ...eventsOf(P, R, J)]));

    near(stepOfSeq(rig, J).p, ALPHA, 'R counted as pure');
    assert.equal(rig.steps().some(step => step.seq === R.request.seq), false);
  });

  test('a request of no stock is an ordinary slot of the interval it lies in: P → J spans 2 calls, each one slot of rent', () => {
    const { ask, events: opening } = sealedHead();
    const P = ordinary(1, 1200);
    const R = rereading(2, 0, ask);
    const J = ordinary(3, 1500);
    const rig = run(liveFrames([...opening, ...eventsOf(P, R, J)]));

    // The rent above the baseline 1000 over ρB = 2000: 200 → 0.1 and 500 → 0.25 at the two ends, which average 0.175 a slot.
    near(rig.watcher.readRateLampFrame(0).samples.at(-1).deltaW, 2 * 0.175);
  });
});

// ── An epoch that ends on a pure request ─────────────────────────────────────

describe('an epoch whose last request is a pure recall', () => {
  test('its classification is dropped with the epoch: the new epoch starts from no estimate and the Engine reads as it does behind an ordinary request', () => {
    const closing = (last) => {
      const { ask, events: opening } = sealedHead();
      const P = ordinary(1, 1200);
      const R = last(ask);
      const checkpoint = compactCheckpoint({ startSeq: opening[0].seq, endSeq: R.end.seq });
      const A = ordinary(1, 3000, { turn: 3 });
      const B = ordinary(2, 3100, { turn: 3 });
      return { R, A, B, events: [...opening, ...eventsOf(P, R), checkpoint, ...eventsOf(A, B)] };
    };
    const recall = closing(ask => rereading(2, 1500, ask));
    const plain = closing(() => ordinary(2, 1500));
    const rig = run(liveFrames(recall.events));
    const twin = run(liveFrames(plain.events));

    for (const request of [recall.A, recall.B]) assert.equal(stepOfSeq(rig, request).p, undefined, 'no estimate behind the boundary');
    assert.equal(stepOfSeq(rig, recall.A).mainCallOrdinal > 3, true, 'the count of main calls runs on');
    assert.deepEqual(readingsOf(rig), readingsOf(twin));
  });
});

// ── The same hand calculation in the position ────────────────────────────────

describe('the worked example', () => {
  // ρ = 2, B = 1000 and the stocks A, P, R, J, K of 1000, 1200, 1500, 2200 and 2000, R a pure recall request: every interval spans one call, one ordinary slot, the one ending at J included.
  const READ = ladder();

  test('the intervals ending at R and at J: the rent and the fraction of each, a slot apiece whether the call is the request or not', () => {
    const { samples } = run(liveFrames(READ.events)).watcher.readRateLampFrame(0);

    assert.equal(samples.length, 5);
    assert.deepEqual(samples.map(sample => sample.deltaW === null ? null : Math.round(sample.deltaW * 1e9) / 1e9), [null, 0.05, 0.175, 0.425, 0.55]);
    // The rent a slot pays is the mean of its two ends' rates above the baseline over ρB = 2000: 0.25 and 0.6 at R and J, whose mean is 0.425.
    // J's interval stands at R, after growth of 200 and 300 over 2 calls: g = 250 and B = 1000, so Λ = √(2·2·1000·250) = 1000 and F = 1000 + 2·250 = 1500.
    near(samples[2].mf, 0.389826, 'the interval ending at R', 1e-6);
    near(samples[3].mf, 1000 / (1500 + 1000), 'the interval ending at J');
    near(samples[4].mf, 0.414854, 'the interval after', 1e-6);
    near(cadencedWalletInterval(samples[2].mf), 2.03485, 'the wallet\'s interval at R', 1e-5);
    // The right root of 0.4·(u − 1)² / 2u = 0.1 is u = 2, where 0.4·1/4 = 0.1, and the interval is u²/2.
    near(cadencedWalletInterval(samples[3].mf), 2, 'and at J', 1e-9);
  });

  test('the accumulated rent to J is the 0.05, 0.175 and 0.425 of its three intervals, the later one adds alike, and each point has the position and the penalty its growth gives', () => {
    const { samples } = run(liveFrames(READ.events)).watcher.readRateLampFrame(0);
    const through = count => samples.slice(0, count).reduce((sum, sample) => sum + (sample.deltaW ?? 0), 0);

    near(through(4), 0.65);
    near(through(5) - through(4), 0.55);
    assert.deepEqual(samples.slice(2).map(sample => Math.round(sample.position.u * 1e6) / 1e6), [0.223607, 0.473607, 0.792645]);
    // The penalty of a position is (u − 1)² / 2u.
    assert.deepEqual(samples.slice(2).map(({ position: { u } }) => Math.round(((u - 1) ** 2 / (2 * u)) * 1e6) / 1e6), [1.347871, 0.292531, 0.027122]);
  });

  test('the same log read at its end gives the same intervals however it reached the watcher', () => {
    const reading = rig => ({ readings: readingsOf(rig), shape: shapeOf(rig) });
    assert.deepEqual(reading(run(coldFrames(READ.events))), reading(run(liveFrames(READ.events))));
    assert.deepEqual(reading(run(queuedFrames(READ.events, READ.events.length - 6))), reading(run(coldFrames(READ.events))));
  });
});

// ── Frames that fail, and frames prepared ────────────────────────────────────

describe('a frame that fails and a frame prepared', () => {
  test('a frame that fails retires the recall projection with the surface: the frames after it are refused, and a replace builds both again to what a source read whole holds', () => {
    const { events } = ladder();
    const frames = liveFrames(events);
    let failing = false;
    const faulty = () => {
      const inner = createRecallProjection();
      return { stage: (frame, plan) => { if (failing) throw new Error('recall fault'); return inner.stage(frame, plan); } };
    };
    const rig = rigOf({ recall: faulty });
    const at = frames.length - 3;
    for (const frame of frames.slice(0, at)) rig.watcher.applyHarnessFrame(frame);

    failing = true;
    assert.throws(() => rig.watcher.applyHarnessFrame(frames[at]), /recall fault/);
    failing = false;
    assert.throws(() => rig.watcher.applyHarnessFrame(frames[at + 1]), /follows a frame that failed/);
    assert.equal(rig.watcher.surfaceView().known, false, 'the surface is retired with it');

    const [replace] = coldFrames(events);
    rig.watcher.applyHarnessFrame(replace);
    assert.equal(rig.watcher.surfaceView().known, true);
    const cold = run(coldFrames(events));
    assert.deepEqual(shapeOf(rig), shapeOf(cold));
    assert.deepEqual(readingsOf(rig), readingsOf(cold));
  });

  test('onSurface is told when a frame retires the surface view and when a replace builds it again: the site, the frame\'s transition and its error at the first, nothing at a replace that finds the surface up', () => {
    const { events } = ladder();
    const told = [];
    const rig = rigOf({ recall: false, onSurface: told.push.bind(told) });
    const [replace] = coldFrames(events);
    rig.watcher.applyHarnessFrame(replace);
    assert.deepEqual(told, [], 'a surface that was up is not restored');

    const error = new Error('surface fault');
    const faulty = { transition: 'append', get batches() { throw error; } };
    assert.throws(() => rig.watcher.applyHarnessFrame(faulty), /surface fault/);
    assert.deepEqual(told, [{ state: 'down', site: 'frame', transition: 'append', error }]);

    rig.watcher.applyHarnessFrame(replace);
    assert.deepEqual(told.slice(1), [{ state: 'restored' }]);
  });

  test('a frame prepared leaves what the readers see as it was until its commit, and one the closing of the segment drops leaves none of it', () => {
    const { events } = ladder();
    const frames = liveFrames(events);
    const last = frames.length - 1;
    const rig = run(frames.slice(0, last));
    const before = readingsOf(rig);
    const view = rig.watcher.surfaceView();

    const plan = rig.watcher.prepareHarnessFrame(frames[last]);
    assert.deepEqual(readingsOf(rig), before, 'the Engine reads nothing of the frame');
    assert.equal(rig.watcher.surfaceView(), view, 'nor does the surface');
    plan.commit();
    assert.notDeepEqual(readingsOf(rig), before);
    assert.deepEqual(readingsOf(rig), readingsOf(run(frames)));

    const dropped = run(frames.slice(0, last));
    dropped.watcher.prepareHarnessFrame(frames[last]);
    dropped.watcher.closeCurrentSegment();
    const closed = run(frames.slice(0, last));
    closed.watcher.closeCurrentSegment();
    assert.deepEqual(readingsOf(dropped), readingsOf(closed), 'the dropped frame left no half of a reading');
  });
});

// ── The facts that stand at one place ────────────────────────────────────────

// A watcher whose surface plan and Recall Projection state a fact at the head of a frame and one after its first observation, and whose Measurement Projection notes what it is given in the order it is given it: the seam at which the order of the facts of one place is read.
function placesRig() {
  const seen = [];
  const fact = (kind, place) => ({ kind, place });
  const noted = ({ kind, place }) => seen.push(`${place}:${kind}`);
  const surface = {
    stage: () => ({
      lead: [fact('completion', 'lead')],
      after: (batch, index) => (batch === 0 && index === 0 ? [fact('completion', 'after')] : []),
      records: [],
      diagnostics: [],
      heldAt: () => null,
      issued: () => false,
      commit() {},
    }),
    current: () => ({ known: true }),
  };
  const recall = {
    stage: () => ({
      lead: [fact('recall', 'lead')],
      after: (batch, index) => (batch === 0 && index === 0 ? [fact('recall', 'after')] : []),
      commit() {},
    }),
  };
  const watcher = new SessionWatcher({
    sessionId: SESSION,
    sourceLocator: SESSION,
    projectId: '/repo',
    projectRoot: '/repo',
    turnNotesRoot: '/state/turn-notes',
    handoffComposition: {},
    loaderVersion: '1.0.0',
    store: makeStore(),
    dialogueSource: { read: async () => ({ status: 'unavailable', observations: [] }) },
    dialogueProjection: {},
    createEngine: createMeasurementEngine,
    createSurfaceProjection: () => surface,
    createMeasurementProjection: () => ({
      project: (observation) => { seen.push(`project:${observation.type}`); return { records: [], diagnostics: [] }; },
      projectFact: (stated) => { noted(stated); return { records: [], diagnostics: [] }; },
    }),
    createRecallProjection: () => recall,
    modelPolicyFor: modelId => ({ ...modelPolicyFor(modelId), cRatio: RATIO }),
    now: () => 1000,
  });
  const frame = {
    transition: 'append',
    batches: [[{ type: 'main-call', sourceOrdinal: 1 }, { type: 'usage', sourceOrdinal: 1 }]],
    sourceObserved: true,
    captureMode: 'live',
  };
  return { watcher, frame, seen };
}

// The surface's facts of a place first and the Recall Projection's after them, the facts ahead of the first observation ahead of it and those after one right behind it.
const PLACES = [
  'lead:completion', 'lead:recall',
  'project:main-call',
  'after:completion', 'after:recall',
  'project:usage',
];

describe('the facts that stand at one place', () => {
  test('a surface fact and a recall fact at one place reach the Measurement Projection in that order, the surface\'s first: a frame applied whole', () => {
    const { watcher, frame, seen } = placesRig();
    watcher.applyHarnessFrame(frame);
    assert.deepEqual(seen, PLACES);
  });

  test('a surface fact and a recall fact at one place reach the Measurement Projection in that order, the surface\'s first: a frame prepared and committed', () => {
    const { watcher, frame, seen } = placesRig();
    const plan = watcher.prepareHarnessFrame(frame);
    assert.deepEqual(seen, PLACES, 'projected when the frame is prepared');
    plan.commit();
    assert.deepEqual(seen, PLACES, 'and not again by its commit');
  });
});

// ── A seal that lies behind the clear ────────────────────────────────────────

test('a log with a clear in it reads whole as it does live: the recall projection starts the new epoch with no request', () => {
  const { ask, events: opening } = sealedHead();
  const P = ordinary(1, 1200);
  const R = rereading(2, 1500, ask);
  const cleared = clear('amber-falcon', { from: ask, to: R.request });
  const A = ordinary(1, 3000, { turn: 3 });
  const log = [...opening, ...eventsOf(P, R), ...cleared.events, ...A.events];

  assert.deepEqual(shapeOf(run(liveFrames(log))), shapeOf(run(coldFrames(log))));
  assert.deepEqual(readingsOf(run(liveFrames(log))), readingsOf(run(coldFrames(log))));
});
