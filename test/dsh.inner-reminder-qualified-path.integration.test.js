// The reminder budget of an inner-mode DSH session end to end: authored events fed through the watcher table over the production composition, the DSH source driver and the Rate Lamp manager, to the ledger the reminder reads and the store it lands in.
// The log is the static grid of `test/helpers/dsh-inner-reminder-log.js`, whose qualified path has a closed form that reads nothing from the product; the same stocks with no seal are the plain path that closed form is checked against.
import test, { afterEach, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createWatcherTable } from '../dsh/src/watcher-table.js';
import { composeWatcher } from '../dsh/src/composition.js';
import { closeStoreGlobal, getStore, initStore } from '../lib/store.js';
import { flushPendingPersistsSync, getLiveLedger, _resetRateLampManagerForTest } from '../lib/rate-lamp-manager.js';
import { freshLedger, loadRateLampState, saveRateLampState, stateKeyForStatus } from '../lib/rate-lamp-store.js';
import { assistantMessage, stepStart } from './helpers/dsh-events.js';
import {
  authoredLog, BUDGET_AT_POST, HEAD_STOCK, KEPT_STEP, MODEL, SEAL_EVERY,
} from './helpers/dsh-inner-reminder-log.js';
import { afterPostLog, recallLog, zeroStockPostLog } from './helpers/dsh-inner-recall-log.js';

const SESSION = 's-inner-reminder';
// The first segment's ledger key.
const KEY = stateKeyForStatus({ segment: 0 });

let dir;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sw-inner-reminder-'));
  initStore(join(dir, 'store.sqlite'));
  _resetRateLampManagerForTest();
});

afterEach(() => {
  _resetRateLampManagerForTest();
  closeStoreGlobal();
  rmSync(dir, { recursive: true, force: true });
});

const bill = ledger => ledger.billCycleCount + ledger.billProgress;
const wallet = ledger => ledger.walletLapCount + ledger.walletPhase;
const assertClose = (actual, expected, message) => assert.ok(Math.abs(actual - expected) < 1e-9, `${message}: ${actual} is not ${expected}`);
const assertBudget = (ledger, { bill: expectedBill, wallet: expectedWallet }, message) => {
  assertClose(bill(ledger), expectedBill, `${message} bill`);
  assertClose(wallet(ledger), expectedWallet, `${message} wallet`);
};

// ── The rig ──────────────────────────────────────────────────────────────────

const settled = () => new Promise(resolve => setImmediate(resolve));

// The events an entry list feeds: an entry holds its own events, or its one event.
const eventsOf = entries => entries.flatMap(entry => entry.events ?? [entry.event]);

// A table over the production composition, the mode answered by `innerModeOn`, with the snapshot its session reads at bootstrap, and the reminders it raises collected in `reminders`.
async function openTable({ innerModeOn, snapshot = [], reminders = [] }) {
  const readSession = async () => ({ session: {}, inheritedEventCount: 0, events: snapshot });
  const table = createWatcherTable({
    readSession,
    innerModeOn,
    onWalletReminders: (sessionId, fired) => reminders.push(...fired),
    compose: ({ sessionId, cwd, cacheTtl }) => composeWatcher({
      sessionId, cwd, cacheTtl, store: getStore(), turnNotesRoot: join(dir, 'turn-notes'), readSession,
    }),
  });
  table.ensure({ id: SESSION, header: { cwd: '/repo' } });
  await settled();
  return table;
}

// What the position the lamp reads says after each event, which the budget never moves.
const lampOf = (table) => {
  const { u, pp, br, mf, bDefault } = table.get(SESSION).watcher.readRateLampFrame(0).status;
  return { u, pp, br, mf, bDefault };
};

/** The log fed live after an empty snapshot: each entry with the ledger and the lamp after it, and how many reminders had been raised by then. */
async function runLive({ entries, innerModeOn }) {
  const reminders = [];
  const table = await openTable({ innerModeOn, reminders });
  const rows = [];
  for (const entry of entries) {
    for (const event of entry.events ?? [entry.event]) table.feed(SESSION, event);
    rows.push({ ...entry, ledger: structuredClone(getLiveLedger(SESSION)), lamp: lampOf(table), reminded: reminders.length });
  }
  return { table, rows, reminders };
}

const on = () => true;
const off = () => false;

// ── Ordinary sessions ────────────────────────────────────────────────────────

describe('a session whose mode is not on', () => {
  test('keeps the reminder the whole path gives: the first lap at the twenty-fifth call of the authored log', async () => {
    const { rows } = await runLive({ entries: authoredLog(), innerModeOn: off });
    const first = rows.findIndex(row => row.ledger.lastStopEvent !== null);
    assert.equal(rows.slice(0, first + 1).filter(row => row.kind === 'call').length, 25);
    assert.equal(rows[first].ledger.lastStopEvent.billCount, 1);
    assert.ok(rows[first].lamp.u < 1, 'the position the reminder fired at is still on the left arm');
    const last = rows.at(-1).ledger;
    assert.deepEqual(
      [last.billCycleCount, last.walletLapCount, last.lastAppliedFoldedCallSeq],
      [44, 22, 20],
    );
    assertClose(last.billProgress, 0.29199999999999915, 'final billProgress');
    assertClose(last.walletPhase, 0.3815113938257437, 'final walletPhase');
  });

  test('is the same session when the table is handed no mode at all', async () => {
    const entries = authoredLog();
    const explicit = await runLive({ entries, innerModeOn: off });
    _resetRateLampManagerForTest();
    closeStoreGlobal();
    initStore(join(dir, 'store-default.sqlite'));
    const implicit = await runLive({ entries, innerModeOn: undefined });
    assert.deepEqual(implicit.rows.map(row => row.ledger), explicit.rows.map(row => row.ledger));
  });

  test('unsealed ordinary session: the closed form of the static grid is the ledger of the plain path whose metered calls lie as many main calls apart', async () => {
    // The head and the posts as plain calls, the stock the sealed grid's qualified path has, each behind the calls that reported no usage between them.
    const quiet = () => ({ event: assistantMessage({ text: 'work', model: MODEL }), kind: 'call', post: null });
    const plain = Array.from({ length: 6 }, (_, post) => [
      ...(post === 0 ? [] : Array.from({ length: SEAL_EVERY - 1 }, quiet)),
      {
        event: assistantMessage({
          text: 'work', model: MODEL,
          usage: { inputTokens: 0, outputTokens: 100, cacheReadTokens: HEAD_STOCK + post * KEPT_STEP * SEAL_EVERY, cacheWriteTokens: 0 },
        }),
        kind: 'call', post,
      },
    ]).flat();
    const { rows } = await runLive({ entries: plain, innerModeOn: off });
    for (const post of [1, 2, 3, 4, 5]) assertBudget(rows.find(row => row.post === post).ledger, BUDGET_AT_POST[post], `post ${post}`);
  });

  test('keeps the integral a persisted ledger holds across a restart: only the cursor moves', async () => {
    const entries = authoredLog();
    const snapshot = eventsOf(entries.slice(0, 40));
    saveRateLampState(SESSION, { ...freshLedger(KEY), billProgress: 0.25, billCycleCount: 99, walletPhase: 0.5, walletLapCount: 40 });
    await openTable({ innerModeOn: off, snapshot });
    const ledger = getLiveLedger(SESSION);
    assert.deepEqual([ledger.billCycleCount, ledger.billProgress, ledger.walletLapCount, ledger.walletPhase], [99, 0.25, 40, 0.5]);
    assert.equal(ledger.lastStopEvent, null);
  });
});

// ── An inner-mode session ────────────────────────────────────────────────────

describe('a session whose inner mode is on', () => {
  test('moves no clock while the calls before the first carrier stay pending', async () => {
    const { rows } = await runLive({ entries: authoredLog(), innerModeOn: on });
    for (const row of rows.slice(0, SEAL_EVERY)) {
      assert.equal(bill(row.ledger), 0, `bill after call ${row.event.seq}`);
      assert.equal(wallet(row.ledger), 0, `wallet after call ${row.event.seq}`);
      assert.equal(row.ledger.lastStopEvent, null);
    }
  });

  test('prices the head and the posts as the closed form does, and holds that budget through the pending calls and the next carrier', async () => {
    const { rows } = await runLive({ entries: authoredLog(), innerModeOn: on });
    for (const post of [1, 2, 3, 4]) {
      const at = rows.findIndex(row => row.post === post);
      assertBudget(rows[at].ledger, BUDGET_AT_POST[post], `the post behind carrier ${post}`);
      const next = rows.findIndex(row => row.post === post + 1);
      for (const row of rows.slice(at + 1, next)) {
        const held = row.kind === 'carrier' ? `the carrier after post ${post}` : `a pending call after post ${post}`;
        assertBudget(row.ledger, BUDGET_AT_POST[post], held);
      }
    }
  });

  test('raises the first reminder at the post whose path reaches a lap, not before and not once more', async () => {
    const { rows } = await runLive({ entries: authoredLog(), innerModeOn: on });
    const at = rows.findIndex(row => row.post === 5);
    const next = rows.findIndex(row => row.post === 6);
    assertBudget(rows[at - 1].ledger, BUDGET_AT_POST[4], 'the call before it');
    assert.equal(rows.slice(0, at).filter(row => row.ledger.lastStopEvent !== null).length, 0);
    assert.deepEqual(rows[at].ledger.recentStopEvents.map(event => event.billCount), [1]);
    assert.equal(rows[at].ledger.lastStopEvent.billCount, 1);
    assertBudget(rows[at].ledger, BUDGET_AT_POST[5], 'the reminding post');
    assert.equal(rows[at].ledger.walletLapCount, 1);
    assert.deepEqual(rows.slice(at + 1, next).filter(row => row.ledger.recentStopEvents.length !== 1), [], 'the pending calls and the next carrier raise none');
  });

  test('leaves the position the lamp reads exactly where the whole path puts it', async () => {
    const entries = authoredLog();
    const withMode = await runLive({ entries, innerModeOn: on });
    _resetRateLampManagerForTest();
    closeStoreGlobal();
    initStore(join(dir, 'store-ordinary.sqlite'));
    const without = await runLive({ entries, innerModeOn: off });
    assert.deepEqual(withMode.rows.map(row => row.lamp), without.rows.map(row => row.lamp));
  });
});

// A turn ends on an answer the next seal takes along: the carrier ahead of post `n` leaves the last call it would list out, and the carrier after it lists that call first. The post behind the first of them stands behind the call left out, and stands in the budget once the second lists it.
function leaveOutBefore(entries, post) {
  const carriers = entries.filter(entry => entry.kind === 'carrier').map(entry => entry.event.sourceEventSeqs);
  carriers[post].unshift(carriers[post - 1].pop());
}

describe('a session whose inner mode is on, whose carrier leaves the last call of its range for the next one', () => {
  const POST = 5;

  test('counts the post behind it when the next carrier lists the call left out, and announces the lap that post reaches once, the reminders the carriers listing every call raise the rest of the log through', async () => {
    const whole = await runLive({ entries: authoredLog(), innerModeOn: on });
    _resetRateLampManagerForTest();
    closeStoreGlobal();
    initStore(join(dir, 'store-left-out.sqlite'));
    const entries = authoredLog();
    leaveOutBefore(entries, POST);
    const { rows, reminders } = await runLive({ entries, innerModeOn: on });
    const carriers = rows.flatMap((row, index) => (row.kind === 'carrier' ? [index] : []));
    const post = rows.findIndex(row => row.post === POST);
    const lister = carriers[POST];
    for (const row of rows.slice(post, lister)) {
      assertBudget(row.ledger, BUDGET_AT_POST[POST - 1], `${row.kind} at ${rows.indexOf(row)} behind the call left out`);
      assert.equal(row.reminded, 0);
    }
    const listed = rows[lister];
    assertBudget(listed.ledger, BUDGET_AT_POST[POST], 'the carrier that lists it');
    assert.equal(listed.ledger.walletLapCount, 1);
    assert.equal(listed.ledger.lastStopEvent.billCount, 1);
    assert.equal(listed.reminded, 1, 'the lap the post reaches is announced at the carrier that counts it');
    assert.deepEqual(reminders.map(({ event }) => event.billCount), whole.reminders.map(({ event }) => event.billCount));
    assert.deepEqual(budgetOf(rows.at(-1).ledger), budgetOf(whole.rows.at(-1).ledger), 'the budget the whole log ends on');
    const cold = await coldAfter(entries, lister + 1, 'left-out', on);
    assertBudget(cold.ledger, BUDGET_AT_POST[POST], 'the cold read of the carrier that lists it');
    assert.deepEqual(cold.ledger.recentStopEvents, []);
  });
});

// ── A Source read again ──────────────────────────────────────────────────────

describe('a session whose inner mode is on, rebuilt from its Source after a restart', () => {
  const cut = authoredLog().findIndex(entry => entry.post === 2) + 3;

  test('reads the same budget as the live path left, and the next qualified lap still raises its reminder', async () => {
    const entries = authoredLog();
    const live = await runLive({ entries: entries.slice(0, cut), innerModeOn: on });
    const liveLedger = live.rows.at(-1).ledger;
    flushPendingPersistsSync();
    _resetRateLampManagerForTest();
    assertBudget(loadRateLampState(SESSION), { bill: bill(liveLedger), wallet: wallet(liveLedger) }, 'the ledger the manager stored');
    const table = await openTable({ innerModeOn: on, snapshot: eventsOf(entries.slice(0, cut)) });
    const rebuilt = getLiveLedger(SESSION);
    assertBudget(rebuilt, { bill: bill(liveLedger), wallet: wallet(liveLedger) }, 'the rebuilt ledger');
    assert.equal(rebuilt.lastStopEvent, null);
    const raisedAt = [];
    for (const entry of entries.slice(cut)) {
      for (const event of entry.events ?? [entry.event]) table.feed(SESSION, event);
      if (getLiveLedger(SESSION).lastStopEvent !== null) raisedAt.push(entry.post);
    }
    assert.equal(raisedAt[0], 5, 'the post whose path reaches the lap reminds after the rebuild');
    const final = getLiveLedger(SESSION);
    // One reminder per post that crosses a lap, stamped with the lap it reached: the call that crosses two laps is announced once.
    assert.deepEqual(final.recentStopEvents.map(event => event.billCount), [1, 2, 3, 4, 5, 6, 7, 9, 10]);
    assertBudget(final, BUDGET_AT_POST[13], 'the thirteenth post');
  });
});

// ── Requests that only read events back ──────────────────────────────────────
// The log of `test/helpers/dsh-inner-recall-log.js`: a head, two seals and, behind each, a post that reads an event back; between them a withdrawn call that does as well. Its closed form comes from an independent model of the interval (see the helper), not from the product.
// A request that reads events back is committed once, when the next main call opens, and its net bill is carried by the first measured point after that (`CONTEXT.md` Recall Request): the interval a request closes holds it as an ordinary slot, and the interval of the point that carries its net holds the net in place of a slot. A point a seal withdrew carries nothing, so the net waits for the next one that stands; the last request of the log is committed by none.

// Every figure a row of the recall log is read against: the budget the clocks hold and what the lamp and the samples read after it.
const economyOf = table => {
  const { watcher } = table.get(SESSION);
  const frame = watcher.readRateLampFrame(0);
  const { u, pp, br, mf, bDefault } = frame.status;
  return { u, pp, br, mf, bDefault, gBar: watcher.readScenario({}).gBar, samples: frame.samples.map(sample => [sample.deltaW, sample.mf]) };
};

async function runRecall({ entries, innerModeOn }) {
  const reminders = [];
  const table = await openTable({ innerModeOn, reminders });
  const rows = [];
  for (const entry of entries) {
    table.feed(SESSION, entry.event);
    rows.push({ ...entry, ledger: structuredClone(getLiveLedger(SESSION)), economy: economyOf(table), reminded: reminders.length });
  }
  return { table, rows, reminders };
}

const rowOf = (rows, tag) => rows.find(row => row.tag === tag);

// The same log read cold after its first `cut` entries: a fresh store and manager, and the snapshot a restart reads.
async function coldAfter(entries, cut, name, innerModeOn) {
  _resetRateLampManagerForTest();
  closeStoreGlobal();
  initStore(join(dir, `store-cold-${name}.sqlite`));
  const table = await openTable({ innerModeOn, snapshot: eventsOf(entries.slice(0, cut)) });
  return { ledger: structuredClone(getLiveLedger(SESSION)), economy: economyOf(table) };
}

// The same log read cold at the cut after the row `tag`.
const coldAt = (entries, tag, innerModeOn) => coldAfter(entries, entries.findIndex(entry => entry.tag === tag) + 1, tag, innerModeOn);

const budgetOf = ledger => ({ bill: bill(ledger), wallet: wallet(ledger) });

describe('a session whose inner mode is on, with requests that only read events back', () => {
  test('keeps the post out of the budget while its step is open, and counts it as an ordinary slot once the step ends: its net is committed when the next main call opens, so the interval it closes holds none of it and no reminder follows it', async () => {
    const { rows } = await runRecall({ entries: recallLog(), innerModeOn: on });
    const unproven = rowOf(rows, 'P');
    const proven = rowOf(rows, 'P-proof');
    const closed = rowOf(rows, 'P-end');
    // Only the head stands in the budget while the post's step is open, whatever the dispatch has shown of the post.
    for (const row of [unproven, proven]) {
      assertBudget(row.ledger, { bill: 0, wallet: 0 }, `the budget of ${row.tag}`);
      assert.equal(row.economy.samples.length, 1);
    }
    // Eight calls span the interval, the head and the 7 a carrier withdrew included, all of them ordinary slots at the rents 0 and 6500 over K = 12.5·3000: the net of 10000 is carried by a point behind the post.
    assertBudget(closed.ledger, { bill: 8 * 3250 / 37_500, wallet: 0 }, 'the post as the slot it stands for until the next main call');
    assert.deepEqual(closed.economy.samples.map(([deltaW]) => deltaW).map(value => value && Math.round(value * 1e9)), [null, 693_333_333]);
    assert.equal(closed.ledger.lastStopEvent, null);
    assert.deepEqual(closed.ledger.recentStopEvents, []);
  });

  test('keeps a withdrawn call\'s recall out of the budget until its post stands: the pending proof moves no clock, the second post carries the nets of the two requests before it when its step ends, and the lap it reaches is announced once', async () => {
    const { rows, reminders } = await runRecall({ entries: recallLog(), innerModeOn: on });
    const before = rowOf(rows, 'd3');
    const proof = rowOf(rows, 'd3-proof');
    assertBudget(before.ledger, { bill: 8 * 3250 / 37_500, wallet: 0 }, 'the pending request');
    assert.deepEqual(proof.ledger, before.ledger, 'the proof of a pending request replaces nothing in the budget');
    for (const tag of ['carrier-2', 'P2', 'P2-proof']) assertBudget(rowOf(rows, tag).ledger, budgetOf(before.ledger), `the budget at ${tag}, the second post still open`);
    // The first interval spans 8 ordinary slots at the mean rent 3250 and holds no net. The interval after the first post spans 8 main calls, the 7 the second carrier withdrew and the post: the nets of the first post (10000, committed when the withdrawn call opened) and of the withdrawn call (10300, committed at the call after it) are carried by the post's own point, the first one that stands, so 6 ordinary slots at the rents 6500 and 13500 remain; the post's own 17000 is committed by no main call and is in no interval.
    // The wallet reads the second interval at its own mf: 8·√(2·12.5·3000·875) of movable rent over 6 slots of 3000 + 12.5·875.
    const closed = rowOf(rows, 'P2-end');
    assertBudget(closed.ledger, { bill: (8 * 3250 + 6 * 10_000 + 10_000 + 10_300) / 37_500, wallet: 1.1337645223361101 }, 'the second post once its step ends');
    assert.deepEqual(closed.ledger.recentStopEvents.map(event => event.billCount), [1], 'the lap it reaches is announced once');
    assert.deepEqual(reminders.map(({ event }) => event.billCount), [1]);
    assert.equal(closed.reminded, 1);
  });

  test('reads the position, the clocks and the readings of every cut cold as the live path left them, the dispatch reaching its call before the step ends', async () => {
    const entries = recallLog();
    const { rows, table } = await runRecall({ entries, innerModeOn: on });
    const proven = rowOf(rows, 'P2-proof');
    // The interval the post closes spans 8 calls at the rate the first post left, 875: 8·√(875 / (2·12.5·3000)).
    assertClose(proven.economy.u, 0.8640987597877147, 'the position reads the proven interval too');
    // The Position Scenario of the default selection is the fold the lamp reads: 7000 of resident growth over each 8 calls. The second post is the first measured call with an estimate, so its expected recall stock is a base and adds nothing.
    const scenario = table.get(SESSION).watcher.readScenario({});
    assertClose(scenario.u, proven.economy.u, 'the scenario\'s position');
    assert.equal(scenario.gPhys, 875);
    assert.equal(scenario.gBar, 875, 'the scenario\'s rate, the resident one');
    for (const tag of ['P', 'P-proof', 'P-end', 'd3-proof', 'P2', 'P2-proof', 'P2-end']) {
      const cold = await coldAt(entries, tag, on);
      const live = rowOf(rows, tag);
      assertBudget(cold.ledger, budgetOf(live.ledger), `the cold read after ${tag}`);
      assert.deepEqual(cold.economy, live.economy, `the economy after ${tag}`);
      assert.deepEqual(cold.ledger.recentStopEvents, [], `a read of the log raises no reminder after ${tag}`);
    }
  });

  // The second post reads 14 500: the nets of the requests before it, which its point carries, take the interval past the lap whatever the post is.
  const CLOSING = { bill: (8 * 3250 + 6 * 9000 + 10_000 + 10_300) / 37_500, wallet: 1.049049863132914 };

  test('announces the lap the nets before a post carry once, when its step ends, and the post\'s own request moves nothing of it', async () => {
    const entries = recallLog({ secondPostRead: 14_500 });
    const { rows, reminders } = await runRecall({ entries, innerModeOn: on });
    for (const tag of ['carrier-2', 'P2', 'P2-proof']) {
      assert.equal(rowOf(rows, tag).reminded, 0, `no reminder at ${tag}`);
      assert.equal(rowOf(rows, tag).ledger.walletLapCount, 0, `no lap at ${tag}`);
    }
    const closed = rowOf(rows, 'P2-end');
    assertBudget(closed.ledger, CLOSING, 'the post once its step ends');
    assert.equal(closed.ledger.walletLapCount, 1);
    assert.deepEqual(closed.ledger.recentStopEvents.map(event => event.billCount), [1]);
    assert.equal(closed.ledger.lastStopEvent.billCount, 1);
    assert.deepEqual(reminders.map(({ event }) => event.billCount), [1], 'one reminder the whole log through');
    const cold = await coldAt(entries, 'P2-end', on);
    assertBudget(cold.ledger, CLOSING, 'the cold read of the same cut');
    assert.deepEqual(cold.ledger.recentStopEvents, [], 'which raises none');
  });

  test('settles a call whose step end the log lost at the start of the next step, so the prefix goes on and the lap is announced once there', async () => {
    const entries = recallLog({ secondPostRead: 14_500 }).filter(entry => entry.tag !== 'P2-end');
    entries.push({ event: stepStart({ turn: 5, step: 1 }), tag: 'next-step' });
    const { rows, reminders } = await runRecall({ entries, innerModeOn: on });
    for (const tag of ['P2', 'P2-proof']) assert.equal(rowOf(rows, tag).reminded, 0, `no reminder at ${tag}`);
    const next = rowOf(rows, 'next-step');
    assertBudget(next.ledger, CLOSING, 'the post once the next step starts');
    assert.deepEqual(reminders.map(({ event }) => event.billCount), [1]);
    assert.equal(next.reminded, 1);
  });

  test('commits a verdict settled after its step ended when the next main call opens: the dispatch that reaches the call replaces nothing, the lap its step end reaches is announced at the step end, and the net is carried by the point after the next main call', async () => {
    const entries = recallLog({ secondPostRead: 14_500, secondProofAfterEnd: true });
    const { rows, reminders } = await runRecall({ entries, innerModeOn: on });
    // The lap is reached by the nets of the requests before the post, which its point carries: the post's own price is no part of it, so the step end announces it where the price of an ordinary slot left the lap short and a dispatch behind the end replaced the budget in silence.
    const closed = rowOf(rows, 'P2-end');
    assertBudget(closed.ledger, CLOSING, 'the post at its step end');
    assert.equal(closed.ledger.walletLapCount, 1);
    assert.deepEqual(closed.ledger.recentStopEvents.map(event => event.billCount), [1]);
    assert.equal(closed.reminded, 1);
    const proven = rowOf(rows, 'P2-proof');
    assert.deepEqual(proven.ledger, closed.ledger, 'the dispatch and the answer behind the end move no clock and replace nothing');
    assert.deepEqual(reminders.map(({ event }) => event.billCount), [1], 'one reminder, the one of the step end');
    assertBudget((await coldAt(entries, 'P2-proof', on)).ledger, CLOSING, 'the cold read of the same cut');

    // A main call that opens behind the proof commits the post as the recall it proved: its own point carries the net of 15000, in place of the slot of its interval.
    _resetRateLampManagerForTest();
    closeStoreGlobal();
    initStore(join(dir, 'store-next-call.sqlite'));
    const next = { event: assistantMessage({ text: 'work', model: MODEL, turn: 5, step: 1, usage: { inputTokens: 0, outputTokens: 100, cacheReadTokens: 15_100, cacheWriteTokens: 0 } }), tag: 'next' };
    const { rows: carried } = await runRecall({ entries: [...entries, next], innerModeOn: off });
    const [deltaW, mf] = rowOf(carried, 'next').economy.samples.at(-1);
    assertClose(deltaW, 15_000 / 37_500, 'the interval of the next call holds the net of the post and no slot');
    assert.equal(mf, 1);
  });
});

describe('a session whose mode is not on, with a request that may yet prove a recall behind a priced interval', () => {
  // The first post's interval spans 8 calls and grew 7000 over them; X adds one call that grew 100.
  // X is the last request of the log, as the log then shows it: unknown, a recall of 10100 or none. A request is committed when the next main call opens and X has none behind it, so what it is leaves its own interval alone: that interval spans the one call X is and holds the net of the first post, which X's point carries, in place of a slot. The rate is the resident one in all three: X reads the share the first post leaves, the only estimate on the path, so its expected recall stock is a base.
  const rateAt = async (how, tag) => {
    const entries = afterPostLog(how);
    const { rows, table } = await runRecall({ entries, innerModeOn: off });
    const scenario = table.get(SESSION).watcher.readScenario({});
    return { entries, row: rowOf(rows, tag), gBar: scenario.gBar, gPhys: scenario.gPhys };
  };
  // The net of the first post over K = 12.5·3000: 9500 + 12.5·500 of its bill less the (12.5 − 1)·500 the seal paid.
  const CARRIED = 10_000 / 37_500;

  test('is committed by no main call while it is the last: its interval holds the net of the post before it, and the rate is the resident one', async () => {
    const open = await rateAt('open', 'X');
    assertClose(open.gBar, 7100 / 9, 'the rate with the request left open');
    assertClose(open.gPhys, 7100 / 9, 'the physical rate is the resident growth alone');
    assertClose(open.row.economy.samples.at(-1)[0], CARRIED, 'the interval of the one call, which holds the net of the post and no slot');
    const cold = await coldAt(open.entries, 'X', off);
    assert.deepEqual(cold.economy, open.row.economy, 'the cold read of the same cut holds the unknown too');
  });

  test('is read the same whether its dispatch proves it or an answer with no dispatch frees it: neither resolution moves its interval, the rate is the resident one and no sample is added', async () => {
    const open = await rateAt('open', 'X');
    const proven = await rateAt('proven', 'X-proof');
    assertClose(proven.gBar, 7100 / 9, 'the rate with the request proven');
    assertClose(proven.row.economy.samples.at(-1)[0], CARRIED, 'the interval of the one call still holds the net of the post and no slot of X');
    const freed = await rateAt('cancelled', 'X-proof');
    assertClose(freed.gBar, 7100 / 9, 'the rate with the request freed');
    assertClose(freed.row.economy.samples.at(-1)[0], CARRIED, 'the same interval');
    assert.equal(freed.row.economy.samples.length, proven.row.economy.samples.length, 'neither resolution adds a sample');
    assert.equal(open.row.economy.samples.length, proven.row.economy.samples.length);
  });
});

describe('a session whose mode is not on, with a post that reports no tokens between two measured points', () => {
  // The decay of one classified main call, from the half-life of 32.
  const ALPHA = 1 - 2 ** (-1 / 32);

  test('keeps the stretch the post interrupts: the post is no measured point, so the next one closes the whole stretch, the nets of the first post and of the withdrawn request in it', async () => {
    const entries = zeroStockPostLog();
    const { rows } = await runRecall({ entries, innerModeOn: off });
    const after = rowOf(rows, 'P3').economy;
    // Nine calls stand between the first post, at rent 6500 over the baseline 3000, and P3, at 7800. The first post is committed when the withdrawn calls open and the withdrawn request when the call after it opens, and the points of the withdrawn calls and of the post that reported no tokens carry nothing that stands (a withdrawn call's point is gone, a point of no stock records no frame and the Engine holds what it carries): P3's point carries both nets, 7 ordinary slots at their mean 7150 and the nets 10000 and 10300, over K = 37500.
    assertClose(after.samples.at(-1)[0], (7 * 7150 + 10_000 + 10_300) / 37_500, 'the stretch with the nets of the first post and the withdrawn call');
    // 7000 of growth over the head's 8 calls and 800 over the 9 that follow; P3 is the first measured call with an estimate, so its expected recall stock is a base.
    assertClose(after.gBar, (7000 + 800) / 17, 'the rate at the first estimate');
    assert.deepEqual(after, (await coldAt(entries, 'P3', off)).economy, 'the cold read of the same cut');
    // The next stretch is one ordinary call between the rents 7800 and 7900: what the held nets were spent on does not come back.
    const next = rowOf(rows, 'P4').economy;
    assertClose(next.samples.at(-1)[0], 7850 / 37_500, 'the stretch after it');
    // From the first post the calls are classified in order: the post and the withdrawn request d3 are pure, the six others and the post Z that reported no tokens are other. P3 reads the share with Z counted and P4 with P3 too, so the share falls by one factor of 1 − α while both stand at stock 10800 and 10900, beyond B = 3000: 3000·(share at P4 − share at P3) is a signed difference of the expected recall stock, taken with the 100 of growth over 18 calls.
    const atP3 = ALPHA * (1 - ALPHA) ** 8 + ALPHA * (1 - ALPHA) ** 5;
    assertClose(next.gBar, (7000 + 800 + 100 + 3000 * ((1 - ALPHA) * atP3 - atP3)) / 18, 'the rate with the share falling');
    assert.deepEqual(next, (await coldAt(entries, 'P4', off)).economy, 'the cold read of the same cut');
  });
});

describe('a session whose inner mode is off, with the first call behind a seal that reported no usage', () => {
  test('leaves the rebuild the seal paid with that call and prices the recall request after it whole: the identity is the Source\'s, not the next call the report would mark', async () => {
    const entries = recallLog({ usageFirstBehind: false });
    const next = { event: assistantMessage({ text: 'work', model: MODEL, turn: 3, step: 1, usage: { inputTokens: 0, outputTokens: 100, cacheReadTokens: 10_100, cacheWriteTokens: 0 } }), tag: 'next' };
    const { rows } = await runRecall({ entries: [...entries, next], innerModeOn: off });
    // 9 calls span the interval to the request, the call with no usage among them; all are ordinary slots at rents 0 and 6500 over K = 37500, the request's net being carried by the call after it.
    assertClose(rowOf(rows, 'P-proof').economy.samples.at(-1)[0], 9 * 3250 / 37_500, 'the request holds as a slot until the next main call opens');
    // The call that carries it: 9500 + 12.5·500 = 15750 of bill with no rebuild taken off, were it the first call behind the seal it would be 10000.
    assertClose(rowOf(rows, 'next').economy.samples.at(-1)[0], 15_750 / 37_500, 'the recall request after the call with no usage, priced whole');
  });
});
