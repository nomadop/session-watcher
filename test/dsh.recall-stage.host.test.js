// The recall stage over the DSH host's real composition: `createWatcherTable` over `composeWatcher` with the checkout's own surface fold, fed a synthetic session event by event, installed whole and installed as a prefix with the rest fed, and the Engine's public readings of the three.
// A request that only reads events back is committed when the next main call opens and its net is carried by the next measured point (`CONTEXT.md` Recall Request); the log has a seal that withdraws the usage of such a request and a last request that no main call commits, which are the cases a path could disagree on.
// Needs `SW_DSH_CHECKOUT`: without it the surface fold is not the host's and the case is skipped, which is a gap and no pass.
import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createWatcherTable } from '../dsh/src/watcher-table.js';
import { composeWatcher } from '../dsh/src/composition.js';
import { closeStoreGlobal, getStore, initStore } from '../lib/store.js';
import { _resetRateLampManagerForTest } from '../lib/rate-lamp-manager.js';
import { SURFACE_KIT } from './helpers/dsh-mode-kit.js';
import { pricedSeal, readCall, stepOf, tokens } from './helpers/dsh-settlement.js';

const SESSION = 's-recall-stage-host';
const WITH_KIT = SURFACE_KIT === null ? { skip: 'SW_DSH_CHECKOUT is unset' } : {};

const ordinary = (turn, step, stock) => stepOf({ turn, step, text: `step ${step}`, usage: tokens(0, 5, stock) });
const rereading = (turn, step, stock, target) => stepOf({ turn, step, calls: [readCall(`r${turn}-${step}`, target)], usage: tokens(0, 5, stock) });
// The state block every carrier of a `state` log shows, and the request that reads it: a `working_directory` call answered `answer`.
const DIRECTORY = '/repo';
const BLOCK = { asOfSeq: 9, items: { workingDirectory: { value: DIRECTORY } } };
const polling = (turn, step, stock, answer) => stepOf({ turn, step, calls: [{ id: `w${turn}-${step}`, name: 'working_directory', arguments: '{}' }], answer, usage: tokens(0, 5, stock) });

// The host's surface fold takes an event's seq for its place in the log, and the builders' counter does not start at zero here: the log is led by as many events of a plugin that states nothing as it takes to put its first event at seq 0, which leaves every seq the events name as it was.
function fromZero(events) {
  const lead = Array.from({ length: events[0].seq }, (_, seq) => ({ type: 'plugin:session-watcher/lead', seq, time: events[0].time, data: {}, ignorable: true }));
  const log = [...lead, ...events];
  assert.ok(log.every((event, index) => event.seq === index), 'the events of the log stand at their own seqs');
  return log;
}

// A seal whose carrier replaces the surface from the first to the last event of its range: the host's fold takes the ends of a replacement for places on the surface, and the call record the seal cites is on none.
const sealOf = (range, n, changes) => pricedSeal(range, n, { carrier: { startSeq: range[0].seq, endSeq: range.at(-1).seq, ...(changes === undefined ? {} : { changes }) } });

// The log: the head and the seal over it, a post that reads an event back, an ordinary call and a request that reads it back, a seal that withdraws the usage of both, a post, three calls of which the last reads an event back, a seal that withdraws those three, a post that reads an event back, an ordinary call and a last request that reads an event back, which no main call commits. With `recalls` false every such request is an ordinary call; with `state` given the requests read the session state instead, a `working_directory` call that `state` answers, under carriers that show `BLOCK`.
function logOf({ recalls = true, state } = {}) {
  const head = stepOf({ turn: 1, step: 1, admit: ['please work'], text: 'working', usage: tokens(0, 5, 3000) });
  const [ask] = head.admitted;
  const changes = state === undefined ? undefined : { state: BLOCK };
  const seal = (range, n) => sealOf(range, n, changes);
  const first = seal([ask, head.request], 1);
  const reading = state === undefined ? (turn, step, stock) => rereading(turn, step, stock, ask.seq) : (turn, step, stock) => polling(turn, step, stock, state);
  const requestOf = (turn, step, stock) => (recalls ? reading(turn, step, stock) : ordinary(turn, step, stock));
  const post = requestOf(2, 1, 9500);
  const work = ordinary(2, 2, 9600);
  const withdrawn = requestOf(2, 3, 9700);
  const second = seal([work.request, withdrawn.request, ...withdrawn.answers], 2);
  const behind = ordinary(3, 1, 9900);
  const more = [ordinary(3, 2, 10_000), ordinary(3, 3, 10_100)];
  const again = requestOf(3, 4, 10_200);
  const third = seal([...more.map(each => each.request), again.request, ...again.answers], 3);
  const post3 = requestOf(4, 1, 10_400);
  const after = ordinary(4, 2, 10_500);
  const last = requestOf(4, 3, 10_700);
  return fromZero([
    ...head.events, ...first.events, ...post.events, ...work.events, ...withdrawn.events, ...second.events,
    ...behind.events, ...more.flatMap(each => each.events), ...again.events, ...third.events, ...post3.events, ...after.events, ...last.events,
  ]);
}
const LOG = logOf();

let dir;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sw-recall-stage-host-'));
  initStore(join(dir, 'store.sqlite'));
  _resetRateLampManagerForTest();
});

afterEach(() => {
  _resetRateLampManagerForTest();
  closeStoreGlobal();
  rmSync(dir, { recursive: true, force: true });
});

const settled = () => new Promise(resolve => setImmediate(resolve));

async function openTable({ innerModeOn, snapshot }) {
  const readSession = async () => ({ session: {}, inheritedEventCount: 0, events: snapshot });
  const table = createWatcherTable({
    readSession,
    innerModeOn,
    surfaceKit: SURFACE_KIT,
    compose: ({ sessionId, cwd, cacheTtl }) => composeWatcher({
      sessionId, cwd, cacheTtl, store: getStore(), turnNotesRoot: join(dir, 'turn-notes'), readSession, surfaceKit: SURFACE_KIT,
    }),
  });
  table.ensure({ id: SESSION, header: { cwd: '/repo' } });
  await settled();
  return table;
}

// The readings the Engine publishes of the open segment: each point's position and each interval's rent and fraction.
function readingsOf(table) {
  const { watcher } = table.get(SESSION);
  return {
    history: watcher.getHistory().map(({ u, pp, L, B }) => ({ u, pp, L, B })),
    samples: watcher.readRateLampFrame(0).samples.map(({ deltaW, mf, position }) => ({ deltaW, mf, position })),
  };
}

// The same log reaching a fresh table by the three ways: each event fed live behind an empty snapshot, the whole log as its snapshot, and a prefix as its snapshot with the rest fed live.
async function readingsByPath(log, innerModeOn) {
  const results = {};
  for (const [name, cut] of [['live', 0], ['whole', log.length], ['prefix', Math.floor(log.length / 2)]]) {
    _resetRateLampManagerForTest();
    closeStoreGlobal();
    initStore(join(dir, `store-${name}-${String(innerModeOn())}.sqlite`));
    const table = await openTable({ innerModeOn, snapshot: log.slice(0, cut) });
    for (const event of log.slice(cut)) table.feed(SESSION, event);
    assert.equal(table.get(SESSION).state, 'live', name);
    assert.ok(table.surfaceView(SESSION)?.known, `${name}: the host's surface fold read the log`);
    results[name] = readingsOf(table);
  }
  return results;
}

test('the log\'s event reads name the events they read back', () => {
  const [ask] = LOG.filter(event => event.type === 'user/message');
  const reads = LOG.filter(event => event.type === 'assistant/message').flatMap(event => event.data.message.content.filter(block => block.type === 'tool-call'));
  assert.equal(reads.length, 5);
  assert.deepEqual(reads.map(block => JSON.parse(block.arguments).seq), reads.map(() => ask.seq));
});

for (const [name, innerModeOn] of [['an inner-mode session', () => true], ['a session whose mode is not on', () => false]]) {
  test(`${name}: a log read event by event, whole, and as a prefix with the rest fed gives the Engine the same readings, the nets of the recall requests carried by the points behind them`, WITH_KIT, async () => {
    const { live, whole, prefix } = await readingsByPath(LOG, innerModeOn);
    assert.ok(live.samples.length > 3, 'the log measures several points');
    assert.deepEqual(whole, live, 'installed whole as it was fed live');
    assert.deepEqual(prefix, live, 'installed as a prefix and fed on as it was fed live');
  });
}

test('the readings are the recall requests\' own: the same log with those requests as ordinary calls reads otherwise', WITH_KIT, async () => {
  const log = LOG;
  const twin = logOf({ recalls: false });
  const withRecalls = (await readingsByPath(log, () => false)).live;
  const without = (await readingsByPath(twin, () => false)).live;
  assert.notDeepEqual(withRecalls.samples, without.samples);
  assert.equal(withRecalls.history.length, without.history.length, 'the same points are measured');
});

test('S1 the state requests of the log are the recall requests of the host: the answer the block shows reads the same live, whole and as a prefix, and an answer that differs from it reads as the ordinary calls do', WITH_KIT, async () => {
  const { live, whole, prefix } = await readingsByPath(logOf({ state: DIRECTORY }), () => false);
  const differing = (await readingsByPath(logOf({ state: '/repo/elsewhere' }), () => false)).live;
  const ordinaries = (await readingsByPath(logOf({ recalls: false, state: DIRECTORY }), () => false)).live;
  assert.deepEqual(whole, live, 'installed whole as it was fed live');
  assert.deepEqual(prefix, live, 'installed as a prefix and fed on as it was fed live');
  assert.notDeepEqual(live.samples, differing.samples);
  assert.deepEqual(differing, ordinaries, 'an answer that differs from the block is an ordinary call');
});
