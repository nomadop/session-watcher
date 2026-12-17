// Inner-seal stage points end to end through the DSH composition: authored logs whose ranges and carriers follow the shape the loop gives them, fed to the production composition's SessionWatcher through the DSH source driver.
// Which usages stand after the seals is written from the log alone (`test/helpers/dsh-selection-oracle.js`): the epoch's head, the first call behind each carrier and the calls no seal replaced; the geometry they give is held against a watcher fed the retained observations directly, which no fold produced.
import test, { afterEach, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { composeWatcher } from '../dsh/src/composition.js';
import { createWatcherTable } from '../dsh/src/watcher-table.js';
import { foldCarried } from '../lib/carried-evidence.js';
import { effectiveModelPolicyFor } from '../lib/pricing-store.js';
import { countsToTokens } from '../lib/token-estimate.js';
import { createDshSourceDriver } from '../lib/harness/dsh/source-driver.js';
import { createSurfaceFacts } from '../lib/harness/dsh/surface-facts.js';
import { reduceDshEvent } from '../lib/harness/dsh/transcript-observation.js';
import { closeStore, closeStoreGlobal, getStore, initStore, openStore } from '../lib/store.js';
import { getLiveLedger, _resetRateLampManagerForTest } from '../lib/rate-lamp-manager.js';
import { CWD, assertEstimateReads, bucketWithoutBaseline, contributionsOf, watchedTree } from './helpers/attribution-fixtures.js';
import { A, B, C, A_KEPT, C_KEPT, B_KEPT_WINDOW, B_LINES, changedSession, DISK, restatedSession, sealedSession } from './helpers/dsh-authored-seals.js';
import { spyIngests } from './helpers/ingest-spy.js';
import { SURFACE_KIT } from './helpers/dsh-mode-kit.js';
import { standingUsages } from './helpers/dsh-selection-oracle.js';

const SESSION = 's-stage-points';

let dir;
const stores = [];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sw-dsh-stage-points-'));
});

afterEach(() => {
  for (const store of stores.splice(0)) closeStore(store);
  rmSync(dir, { recursive: true, force: true });
});

function newStore() {
  const store = openStore(join(dir, `store-${stores.length}.sqlite`));
  stores.push(store);
  return store;
}

// ── The rig ──────────────────────────────────────────────────────────────────

// With `surfaced` the driver states the surface facts through the checkout's own fold (the logs whose carriers carry evidence), and `ingested` lists what the Engine takes.
function watch({ store, sessionId = SESSION, surfaced = false }) {
  const { watcher } = composeWatcher({
    sessionId, cwd: CWD, store, turnNotesRoot: join(dir, 'turn-notes'),
    readSession: async () => ({ events: [] }),cacheTtl: () => null, workingTree: watchedTree(DISK).workingTree,
  });
  const ingested = spyIngests(watcher);
  const diagnostics = [];
  const frames = [];
  let driver = null;
  const apply = (frame) => {
    if (frame === null) return;
    frames.push(frame);
    diagnostics.push(...watcher.applyHarnessFrame(frame).diagnostics);
  };
  return {
    watcher, diagnostics, frames, ingested,
    snapshot(events) {
      driver = createDshSourceDriver({
        sessionId, onDiagnostics: reported => diagnostics.push(...reported), surface: surfaced ? createSurfaceFacts(SURFACE_KIT) : undefined,
      });
      apply(driver.install(events));
      for (const frame of driver.drain()) apply(frame);
    },
    feed(event) { apply(driver.feed(event)); },
    // A frame of observations no fold produced, applied as the one install of a cold watcher.
    install(batches) {
      apply({ transition: 'replace', sourceLocator: sessionId, batches, sourceObserved: true, captureMode: 'replay' });
    },
  };
}

const runLive = (log, store = newStore(), { surfaced = false } = {}) => {
  const rig = watch({ store, surfaced });
  rig.snapshot([]);
  for (const event of log.events) rig.feed(event);
  return { ...rig, store };
};

// What a reader of the watcher sees in two parts; the uptime and the stream revision are the only fields it does not
// compare. The state is what the Source and the records fix; the baseline is what the tree at the time of the reading adds,
// the estimates each point's files are valued at and every figure read against them.
const withoutUptime = ({ uptime: _ignored, ...status }) => status;
const omit = (row, keys) => Object.fromEntries(Object.entries(row).filter(([key]) => !keys.includes(key)));
const pick = (row, keys) => Object.fromEntries(keys.filter(key => key in row).map(key => [key, row[key]]));
const BASELINE_STATUS = ['bDefault', 'x', 'dhat', 'xSweet', 'u', 'pp', 'mf', 'br', 'rateLamp'];
const BASELINE_POINT = ['bDefault', 'x', 'u', 'pp', 'amberStockL'];
const BASELINE_SAMPLE = ['deltaW', 'mf', 'position'];
const stateOf = watcher => JSON.parse(JSON.stringify({
  status: omit(withoutUptime(watcher.getStatus()), BASELINE_STATUS),
  history: watcher.getHistory().map(point => omit(point, BASELINE_POINT)),
  buckets: bucketWithoutBaseline(watcher.getBucketData()),
  frame: (({ streamRevision: _ignored, status: _status, samples, ...frame }) => ({
    ...frame, samples: samples.map(sample => omit(sample, BASELINE_SAMPLE)),
  }))(watcher.readRateLampFrame(-1)),
}));
const baselineOf = watcher => JSON.parse(JSON.stringify({
  status: pick(watcher.getStatus(), BASELINE_STATUS),
  history: watcher.getHistory().map(point => pick(point, BASELINE_POINT)),
  bucket: watcher.getBucketData().bDefault,
  contributions: contributionsOf(watcher.getBucketData()),
  frame: (({ status, samples }) => ({ status, samples: samples.map(sample => pick(sample, BASELINE_SAMPLE)) }))(watcher.readRateLampFrame(-1)),
}));

// The observations the watcher takes of an ordinary session, written from the log: every event of an unsealed span in
// full, and of a sealed range only its calls and their results as effects, with the usage of each assistant message the oracle says stands; each assistant message, sealed or not, leads its batch with the main call it makes.
function retainedBatches(log) {
  const standing = new Set(standingUsages(log));
  const sealed = new Set(log.ranges.flat());
  const steps = new Map(stepsOf(log).map(({ seq }, index) => [seq, index + 1]));
  return log.events.flatMap((event) => {
    const epochCalls = steps.get(event.seq);
    const mainCall = epochCalls === undefined ? [] : [{ type: 'main-call', sourceOrdinal: event.seq }];
    const observations = reduceDshEvent(event).observations.map(observation =>
      observation.type === 'usage' ? { ...observation, epochCalls } : observation);
    const batch = [...mainCall, ...observations];
    if (!sealed.has(event.seq)) return batch.length > 0 ? [batch] : [];
    const left = batch.flatMap((observation) => {
      if (observation.type === 'main-call' || observation.type === 'tool-use') return [observation];
      if (observation.type === 'tool-result') return [{ ...observation, effectsOnly: true }];
      return observation.type === 'usage' && standing.has(event.seq) ? [observation] : [];
    });
    return left.length > 0 ? [left] : [];
  });
}

// A request is named by the cache split of its usage, which the history reports back per point.
const splitOf = event => `${event.data.usage.cacheReadTokens}/${event.data.usage.cacheWriteTokens}`;
const splitOfPoint = point => `${point.cacheRead}/${point.cacheCreation}`;
const retainedSplits = log => standingUsages(log).map(seq => splitOf(log.events[seq]));

// The 1-based numbers of the model steps whose usage stands, and of all steps that name one by its cache split.
const stepsOf = log => log.events.filter(event => event.type === 'assistant/message');
const standingSteps = (log) => {
  const steps = stepsOf(log);
  return standingUsages(log).map(seq => steps.findIndex(event => event.seq === seq) + 1);
};

// ── The stage points ─────────────────────────────────────────────────────────

describe('the head and the call behind each carrier stand through every seal, whatever opens the range they sit in', () => {
  test('the authored log: the head, the call behind each carrier and the unsealed tail', () => {
    const log = sealedSession();
    // Step 1 is the head, steps 5, 7 and 9 follow the three carriers (the third range opens with admitted input, which sits ahead of step 7 and 9 alike), and steps 9 and 10 are the tail.
    assert.deepEqual(standingSteps(log), [1, 5, 7, 9, 10]);
    assert.equal(new Set(stepsOf(log).map(splitOf)).size, stepsOf(log).length, 'every request has its own cache split, so a retained usage names its step');
  });

  test('the watcher keeps exactly those usages beside every call, each carrier one replay rewind', () => {
    const log = sealedSession();
    const rig = runLive(log);

    assert.deepEqual(rig.watcher.getHistory().map(splitOfPoint), retainedSplits(log));
    assert.deepEqual(rig.frames.slice(1).map(frame => `${frame.transition}/${frame.captureMode}`).filter(mode => mode === 'rewind/replay').length, 3);
    assert.deepEqual(rig.diagnostics, []);
  });

  test('the sealed watcher is the watcher of the retained observations: status, history, buckets, resources and rate samples', () => {
    const log = sealedSession();
    const live = runLive(log);
    const control = watch({ store: newStore() });
    control.install(retainedBatches(log));

    assert.deepEqual(stateOf(live.watcher), stateOf(control.watcher));
    assert.deepEqual(baselineOf(live.watcher), baselineOf(control.watcher), 'over one tree, each point is valued as the retained observations value it');
    assert.ok(live.watcher.getBucketData().paths.length > 0 && live.watcher.getBucketData().totalB > live.watcher.getBucketData().dead, 'the calls left resident resources');
    assert.ok(live.watcher.getHistory().length > 1);
  });
});

// ── One event cut, three readings ────────────────────────────────────────────

// The log as it stood after `count` events: the seals whose carrier is among them, every request's reads unchanged.
const cutOf = (log, count) => {
  const kept = log.carriers.filter(at => at < count).length;
  return { ...log, events: log.events.slice(0, count), ranges: log.ranges.slice(0, kept), carriers: log.carriers.slice(0, kept) };
};

// Each event cut of `log` read three ways, against the watcher of the retained observations: at every carrier and at the log's end.
function agreeAtEveryCut(log) {
  const cuts = [...log.carriers.map(at => at + 1), log.events.length];

  for (const count of cuts) {
    test(`the first ${count} events`, () => {
      const cut = cutOf(log, count);
      const control = watch({ store: newStore() });
      control.install(retainedBatches(cut));
      const expected = stateOf(control.watcher);
      const expectedBaseline = baselineOf(control.watcher);

      const live = runLive(cut);
      assert.deepEqual(stateOf(live.watcher), expected, 'live');
      assert.deepEqual(baselineOf(live.watcher), expectedBaseline, 'live baseline');
      assert.deepEqual(live.diagnostics, []);

      const snapshot = watch({ store: newStore() });
      snapshot.snapshot(cut.events);
      assert.deepEqual(stateOf(snapshot.watcher), expected, 'snapshot');
      assert.deepEqual(baselineOf(snapshot.watcher), expectedBaseline, 'snapshot baseline');

      // The cold install over the records the live feed kept: the matcher is not asked again, the estimates are.
      const tree = watchedTree({});
      const { watcher } = composeWatcher({
        sessionId: SESSION, cwd: CWD, store: live.store, turnNotesRoot: join(dir, 'turn-notes'),
        readSession: async () => ({ events: [] }),cacheTtl: () => null, workingTree: tree.workingTree,
      });
      const driver = createDshSourceDriver({ sessionId: SESSION, onDiagnostics: () => {} });
      watcher.applyHarnessFrame(driver.install(cut.events));
      assert.deepEqual(stateOf(watcher), expected, 'cold');
      // A cut that ends at a carrier may have no usage after the files its last calls touched, so only the whole log is
      // certain to have valued one. The tree holds nothing, so what it values is nothing.
      if (count === log.events.length) {
        assertEstimateReads(tree.calls, 'cold', { text: false });
        assert.notDeepEqual(baselineOf(watcher), expectedBaseline, 'cold baseline: the files are valued at the tree the rebuild finds');
      } else {
        assert.deepEqual([tree.calls.resolve, tree.calls.readText], [0, 0], 'cold');
      }
    });
  }
}

describe('the live feed, a snapshot and a cold install of the same event cut stand together with the retained observations', () => {
  const log = sealedSession();
  agreeAtEveryCut(log);

  test('a snapshot cut in the middle of a range and the events after it fed live end where the whole log does', () => {
    const middle = log.carriers[0] - 2;
    const rig = watch({ store: newStore() });
    rig.snapshot(log.events.slice(0, middle));
    for (const event of log.events.slice(middle)) rig.feed(event);
    const control = watch({ store: newStore() });
    control.install(retainedBatches(log));
    assert.deepEqual(stateOf(rig.watcher), stateOf(control.watcher));
  });
});

// ── An ordinary change of the prompt or the tool declarations ────────────────

// Nothing but a seal withdraws a usage in an ordinary session, whatever the prompt or the declarations do. The authored log carries the changes a session makes: a system node appended in the first range and sealed with it, the head normalized in place behind that seal, a tool added in the second range, one removed right behind its carrier, and a second head replacement in the unsealed tail.
describe('a replaced system head and a changed tool declaration leave the stage points and the tail to the ordinary rules', () => {
  const log = changedSession();

  test('the authored log: the head and the call behind each carrier stand across the changes, the declaration change in front of step 7 included', () => {
    // Step 1 is the head, steps 4, 7 and 9 follow the carriers (the tool-registry message of the removal sits ahead of step 7), and steps 9 and 10 are the tail.
    assert.deepEqual(standingSteps(log), [1, 4, 7, 9, 10]);
    assert.equal(new Set(stepsOf(log).map(splitOf)).size, stepsOf(log).length, 'every request has its own cache split, so a retained usage names its step');
    const replacements = log.events.filter(event => event.type === 'system/message' && event.surfaceOp?.op === 'replace');
    const registry = log.events.filter(event => event.type === 'developer/message');
    assert.equal(replacements.length, 2);
    assert.deepEqual(registry.map(event => event.data.message.content.map(block => `${block.type} ${block.toolName}`)), [['tool-addition grep'], ['tool-removal grep']]);
    assert.equal(log.events[log.events.findIndex(event => event === registry[1]) - 1].type, 'request/header', 'a changed header precedes the message');
    // The head comes before every change; the call behind the first carrier after the head replacement and before the declaration changes; the call behind the third after the removal.
    const [first, second, , third] = standingUsages(log);
    assert.ok(first < Math.min(...replacements.map(event => event.seq), registry[0].seq));
    assert.ok(replacements[0].seq < second && second < registry[0].seq);
    assert.ok(registry[1].seq < third);
  });

  test('the watcher keeps those usages, the head beside the steps after every change, and is the watcher of the retained observations', () => {
    const live = runLive(log);
    assert.deepEqual(live.watcher.getHistory().map(splitOfPoint), retainedSplits(log));
    assert.deepEqual(live.diagnostics, []);
    const control = watch({ store: newStore() });
    control.install(retainedBatches(log));
    assert.deepEqual(stateOf(live.watcher), stateOf(control.watcher));
  });

  agreeAtEveryCut(log);
});

// ── A user's resource selection ──────────────────────────────────────────────

test('a user\'s score on a resource stays in force across the rebuild and prices as the retained observations price it', () => {
  const log = sealedSession();
  const scores = { [B]: 'N' };
  const rig = watch({ store: newStore() });
  rig.snapshot([]);
  log.events.forEach((event, index) => {
    if (index === log.carriers[0]) rig.watcher.applyScores(scores);
    rig.feed(event);
  });
  const control = watch({ store: newStore() });
  control.install(retainedBatches(log));
  control.watcher.applyScores(scores);

  assert.equal(rig.watcher.getBucketData().paths.find(row => row.path === B).tier, 'N');
  assert.deepEqual(stateOf(rig.watcher), stateOf(control.watcher));
  assert.deepEqual(baselineOf(rig.watcher), baselineOf(control.watcher));
  const unscored = watch({ store: newStore() });
  unscored.install(retainedBatches(log));
  assert.notEqual(baselineOf(unscored.watcher).bucket, baselineOf(rig.watcher).bucket, 'the score moves the baseline');
});

// ── The epoch head and the clocks already paid ──────────────────────────────

describe('the clocks already paid and the epoch head across the rebuild', () => {
  beforeEach(() => {
    initStore(join(dir, 'global.sqlite'));
    _resetRateLampManagerForTest();
  });

  afterEach(() => {
    _resetRateLampManagerForTest();
    closeStoreGlobal();
  });

  async function tableOver() {
    let release;
    const table = createWatcherTable({
      readSession: () => new Promise((resolve) => { release = resolve; }),
      compose: ({ sessionId, cwd, cacheTtl }) => composeWatcher({
        sessionId, cwd, cacheTtl, store: getStore(), turnNotesRoot: join(dir, 'turn-notes'),
        readSession: async () => ({ events: [] }),workingTree: watchedTree(DISK).workingTree,
      }),
    });
    table.ensure({ id: SESSION, header: { cwd: CWD } });
    release({ session: {}, inheritedEventCount: 0, events: [] });
    await new Promise(resolve => setImmediate(resolve));
    return table;
  }

  const clocksOf = () => {
    const { billProgress, billCycleCount, walletPhase, walletLapCount, stateKey } = getLiveLedger(SESSION);
    return { billProgress, billCycleCount, walletPhase, walletLapCount, stateKey };
  };

  test('each carrier\'s rebuild leaves the clocks as they stood and the dead the first call observed, which the epoch\'s head still measures', async () => {
    const log = sealedSession();
    const table = await tableOver();
    const first = log.events.find(event => event.type === 'assistant/message');
    let paid = null;
    for (const [index, event] of log.events.entries()) {
      table.feed(SESSION, event);
      if (log.carriers.includes(index)) {
        const now = clocksOf();
        if (paid !== null) assert.ok(now.billProgress + now.billCycleCount >= paid.billProgress + paid.billCycleCount, `carrier ${index}: no clock goes back`);
        assert.equal(table.get(SESSION).watcher.getHistory().length >= 1, true);
        paid = now;
      } else if (paid !== null && event.type === 'assistant/message') {
        const now = clocksOf();
        assert.ok(now.billProgress + now.billCycleCount >= paid.billProgress + paid.billCycleCount, `event ${index}: the clocks run on`);
        paid = now;
      }
    }
    const watcher = table.get(SESSION).watcher;
    const stock = first.data.usage.inputTokens + first.data.usage.cacheReadTokens + first.data.usage.cacheWriteTokens;
    assert.equal(watcher.getBucketData().dead, stock, 'the dead is the first call\'s stock');
    assert.equal(watcher.getHistory()[0].L, stock, 'the first call is a measured point again');
    table.disposeAll();
  });

  test('every carrier\'s rebuild keeps each clock exactly as it stood', async () => {
    const log = sealedSession();
    const table = await tableOver();
    for (const [index, event] of log.events.entries()) {
      if (log.carriers.includes(index)) {
        const before = clocksOf();
        assert.ok(before.billProgress > 0, 'the clocks have run before the carrier');
        table.feed(SESSION, event);
        assert.deepEqual(clocksOf(), before, `carrier ${index}`);
      } else {
        table.feed(SESSION, event);
      }
    }
    table.disposeAll();
  });
});

// ── The surface restated at a seal ───────────────────────────────────────────

const NEEDS_CHECKOUT = SURFACE_KIT === null ? { skip: 'SW_DSH_CHECKOUT is unset' } : {};

describe('a carrier that states evidence restates what the measurement holds, and the stage points before it stay what they were', NEEDS_CHECKOUT, () => {
  const log = restatedSession();
  const [first, second] = log.carriers;
  const ctp = effectiveModelPolicyFor(log.events.find(event => event.type === 'assistant/message').data.message.source.model, null).ctp;
  const sourceOf = at => log.events[at].data.source;
  const cjkOf = text => (text.match(/[\u3000-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF]/g) ?? []).length;
  // What a chain of carriers states of a file, as the Engine takes it: each line by key, priced as the row the carrier renders it.
  const fragmentsOf = (sources, path) => [...foldCarried(sources).paths.get(path).lines]
    .sort(([a], [b]) => a - b)
    .map(([key, text]) => ({ key, tokens: countsToTokens({ chars: `${key}: ${text}`.length, cjk: cjkOf(text) }, ctp) }));

  // The live feed of the first `count` events, with the records the Engine took from the carrier at `carrierAt` on.
  function liveTo(count, carrierAt = null) {
    const rig = watch({ store: newStore(), surfaced: true });
    rig.snapshot([]);
    let mark = null;
    log.events.slice(0, count).forEach((event, index) => {
      if (index === carrierAt) mark = rig.ingested.length;
      rig.feed(event);
    });
    return { rig, since: mark === null ? [] : rig.ingested.slice(mark), before: mark === null ? [] : rig.ingested.slice(0, mark) };
  }
  const typesOf = records => records.map(record => record.type);
  const restates = records => records.filter(record => record.type === 'restate-resident');
  const stepsOfRecords = records => records.filter(record => record.type === 'step').map(({ id, usage }) => ({ id, usage }));

  test('the premise: the first carrier changes what is held of a file, and the Engine takes it as one restatement that removes the file the carrier drops', () => {
    const { rig, since } = liveTo(first + 1, first);
    assert.deepEqual(rig.diagnostics, []);
    const [restated, ...more] = restates(since);
    assert.equal(more.length, 0);
    assert.deepEqual(restated.resources, [{ resourceKey: A, fragments: fragmentsOf([sourceOf(first)], A) }],
      'a.js changed a line; b.js holds the window it read, and is no change');
    assert.deepEqual(restated.removed, [C]);
    assert.deepEqual(fragmentsOf([sourceOf(first)], A).length, 8);
  });

  test('the replay keeps the stage point of the head as it was, with the evidence in place before it, and the restatement cuts it where the carrier completes the replacement', () => {
    const before = liveTo(first, null).rig.ingested;
    const { since } = liveTo(first + 1, first);
    const original = before.filter(record => record.type === 'step' && record.id === before.find(each => each.type === 'step').id)[0];
    const head = since.find(record => record.type === 'step');
    assert.deepEqual({ id: head.id, model: head.model, usage: head.usage }, { id: original.id, model: original.model, usage: original.usage }, 'the stage point is the same call with the same usage');
    // The calls the carrier replaced stand as effects, in the order they were made, ahead of the restatement; none of their residuals is carried.
    const effectsBefore = before.filter(record => record.type === 'effect');
    const at = since.findIndex(record => record.type === 'restate-resident');
    assert.deepEqual(since.slice(0, at).filter(record => record.type === 'effect'), effectsBefore);
    assert.equal(since.slice(0, at).some(record => record.type === 'residual'), false);
    assert.deepEqual(typesOf(since.slice(at)), ['restate-resident'], 'the restatement is the last of the replay');
  });

  test('the Engine then holds the lines of the chain of carriers, one carrier and then two, whatever the replaced reads held', () => {
    for (const [count, carrierAt, sources] of [[first + 1, first, [sourceOf(first)]], [second + 1, second, [sourceOf(first), sourceOf(second)]]]) {
      const { rig, since } = liveTo(count, carrierAt);
      const rows = new Map(rig.watcher._engine.getBucketData().paths.map(row => [row.path, row]));
      const held = foldCarried(sources).paths;
      for (const [path, { lines }] of held) assert.deepEqual(rows.get(path)?.lineNumbers, [...lines.keys()].sort((a, b) => a - b), path);
      assert.deepEqual([...rows.keys()].sort(), [...held.keys()].sort(), 'no file the carriers do not carry');
      const last = restates(since).at(-1);
      assert.ok(last, 'a restatement closes the replay');
      for (const { resourceKey, fragments } of last.resources) assert.deepEqual(fragments, fragmentsOf(sources, resourceKey));
    }
  });

  test('a second carrier that states a file again restates it over what the first one held, and the stage point behind the first carrier stays a point of the replay', () => {
    const { rig, since, before } = liveTo(second + 1, second);
    // The replay takes the epoch again, so the first carrier's restatement stands in it where it stood, and the second carrier's follows it.
    const [again, restated, ...more] = restates(since);
    assert.equal(more.length, 0);
    assert.deepEqual(again.resources.map(({ resourceKey }) => resourceKey), [A]);
    assert.deepEqual(restated.resources.map(({ resourceKey }) => resourceKey), [C], 'only the file whose content changed is restated; a.js and b.js hold what they held');
    assert.deepEqual(restated.resources[0].fragments, fragmentsOf([sourceOf(first), sourceOf(second)], C));
    assert.deepEqual(restated.removed, []);
    const retained = stepsOfRecords(since);
    const standing = standingUsages(log).filter(seq => seq < second).map(seq => `dsh:message:${log.events[seq].data.message.id}`);
    assert.deepEqual(retained.map(({ id }) => id), standing, 'the head and the call behind the first carrier stand in the replay');
    assert.deepEqual(rig.diagnostics, []);

    // The call behind the first carrier is the same point it was when it was measured live: the usage and the identity are those of that call, it stands between the two restatements, and the evidence ahead of it is what stood ahead of it then.
    const postId = standing[1];
    const unplaced = ({ mainCallOrdinal: _ordinal, ...record }) => record;
    const livePost = before.findIndex(record => record.type === 'step' && record.id === postId);
    const replayedPost = since.findIndex(record => record.type === 'step' && record.id === postId);
    assert.ok(livePost > 0 && replayedPost > 0, 'the call behind the first carrier is measured live and again in the replay');
    assert.deepEqual(unplaced(since[replayedPost]), unplaced(before[livePost]), 'the same call with the same usage, model and time');
    const [firstAt, secondAt] = since.flatMap((record, index) => (record.type === 'restate-resident' ? [index] : []));
    assert.ok(firstAt < replayedPost && replayedPost < secondAt, 'the point stands between the restatement of the first carrier and that of the second');
    const evidenceBefore = records => records.map(record => (record.type === 'step' ? unplaced(record) : record));
    assert.deepEqual(evidenceBefore(since.slice(firstAt, replayedPost + 1)), evidenceBefore(before.slice(before.findLastIndex(record => record.type === 'restate-resident'), livePost + 1)),
      'what was in place ahead of the point: the restatement, and the values of the files the effects touched');
    // Behind it stand the effects of the calls the second carrier replaces, in the order they were made, and nothing else, until the restatement.
    const effectsOf = records => records.filter(record => record.type === 'effect');
    assert.deepEqual(typesOf(since.slice(replayedPost + 1, secondAt)).filter(type => type !== 'effect'), []);
    assert.deepEqual(effectsOf(since.slice(replayedPost + 1, secondAt)), effectsOf(before.slice(livePost + 1)));
  });

  test('the live feed, a snapshot and a cold install of the log end in one state, and hold one view of the surface', () => {
    const live = runLive(log, newStore(), { surfaced: true });
    const store = live.store;
    const snapshot = watch({ store: newStore(), surfaced: true });
    snapshot.snapshot(log.events);
    const cold = watch({ store, surfaced: true });
    cold.snapshot(log.events);
    const viewOf = watcher => JSON.parse(JSON.stringify([...watcher.surfaceView().heldPaths()].map(([path]) => [path, watcher.surfaceView().heldOf(path).lines])));
    assert.deepEqual(stateOf(snapshot.watcher), stateOf(live.watcher));
    assert.deepEqual(stateOf(cold.watcher), stateOf(live.watcher));
    assert.deepEqual(viewOf(snapshot.watcher), viewOf(live.watcher));
    assert.deepEqual(viewOf(cold.watcher), viewOf(live.watcher));
    assert.ok(restates(live.ingested).length > 0 && restates(cold.ingested).length > 0, 'the restatement is what they agree on');

    // A cold install keeps no reading of a file, so it values the call behind the first carrier over the lines the surface held at that call, not over what it holds at the end of the frame: the window of b.js the carrier wrote, as the live measurement of the same point saw it.
    const postId = `dsh:message:${log.events[standingUsages(log).find(seq => seq > first)].data.message.id}`;
    const valuesAtPost = (records) => {
      const at = records.findIndex(record => record.type === 'step' && record.id === postId);
      const ahead = records.slice(0, at);
      return ahead.slice(ahead.findLastIndex(record => record.type === 'step') + 1).find(record => record.type === 'file-values');
    };
    const liveValues = valuesAtPost(live.ingested);
    const coldValues = valuesAtPost(cold.ingested);
    assert.ok(liveValues !== undefined && coldValues !== undefined, 'the point is valued where it is measured, live and in the cold install');
    const windowOf = values => values.values.find(value => value.resourceKey === B);
    assert.ok(windowOf(liveValues) !== undefined, 'b.js is among the files valued at the point');
    assert.deepEqual(windowOf(coldValues), windowOf(liveValues), 'the cold value of b.js at the point is the window the live measurement saw');
  });
});
