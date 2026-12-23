// `createAutoContinuation` (`dsh/src/auto-continue.js`): what the stop point of a turn does once the session owns a ready handoff, over a recording session, a delivery that answers the handoff and a kit that stands in for the DSH values, and, where the readiness itself is under test, over the host's watcher table and the real Store; the faults of the load and the real loop are `test/dsh.auto-handoff-continue.integration.test.js`.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createAutoContinuation } from '../dsh/src/auto-continue.js';
import { composeWatcher } from '../dsh/src/composition.js';
import { ClearError } from '../dsh/src/continue.js';
import { createHandoffDelivery, createHandoffStaging } from '../dsh/src/tools.js';
import { createWatcherTable, writeDiagnostic } from '../dsh/src/watcher-table.js';
import { AUTO_HANDOFF_KIND } from '../lib/harness/dsh/auto-entry.js';
import { _resetRateLampManagerForTest } from '../lib/rate-lamp-manager.js';
import { PREPARE_HANDOFF_TOOL } from '../lib/member-rows.js';
import { resolveProjectKey } from '../lib/project-key.js';
import { closeStoreGlobal, getStore, initStore } from '../lib/store.js';
import { assistantMessage, sessionLog, systemMessage, toolCall, toolResult, userMessage } from './helpers/dsh-events.js';
import { handoffViewOfSession } from './helpers/dsh-handoff-view.js';
import { recordingSession, fakeTokenMeter } from './helpers/dsh-fake-context.js';

const TOKEN = 'amber-falcon';
const READY = JSON.stringify({ status: 'ready', load_token: TOKEN });
const TURN = 4;
const REVISION = 5;

let messages = 0;
const kit = {
  CompactionId: id => id,
  compactCheckpointSource: (compactionId, sourceCommandId) => Object.freeze({ kind: 'compact-checkpoint', compactionId, ...(sourceCommandId === undefined ? {} : { sourceCommandId }) }),
  createUserMessage: ({ content, source }) => ({ id: `message-${++messages}`, role: 'user', content, source }),
};

// The log of a session whose entry the model answered with a `prepare_handoff` call, `reply` its result's text, and everything on the surface; the result cites the host's row of the call, as the loop logs it, and the events are the handoff view's too, as the table's view holds the log's.
function logOf({ entry = true, reply = READY } = {}) {
  const call = toolCall({ callId: 'prepare-1', name: PREPARE_HANDOFF_TOOL, turn: 3, step: 1 });
  return sessionLog([
    systemMessage(),
    userMessage({ text: 'ask' }),
    ...(entry ? [userMessage({ text: 'the entry', kind: AUTO_HANDOFF_KIND })] : []),
    assistantMessage({ toolCalls: [{ id: 'prepare-1', name: PREPARE_HANDOFF_TOOL }], turn: 3, step: 1 }),
    call,
    { ...toolResult({ callId: 'prepare-1', text: reply, turn: 3, step: 1 }), sourceEventSeqs: [call.seq] },
  ]);
}

// The agent's next-step inbox as the host keeps it: `splice` is the host's own call, and a refusal of it is `refuse`.
function inboxOf({ held = [], refuse = false } = {}) {
  const nextStep = [...held];
  return {
    get nextStep() { return nextStep; },
    splice(target, start, deleteCount, inserted) {
      if (refuse) throw new Error('the inbox refused the splice');
      assert.equal(target, 'next-step');
      nextStep.splice(start, deleteCount, ...inserted);
      return [];
    },
  };
}

function continuation({ inheritedEventCount, enabled = () => true, stage, commit, inbox = inboxOf(), view, failAppend, ...options } = {}) {
  const events = logOf(options);
  const session = recordingSession({ events, inheritedEventCount, failAppend });
  // `staged` is what the load read, `delivered` the deliveries recorded, each with the revision it stood at and how much the session had appended by then.
  const staged = [];
  const delivered = [];
  const run = createAutoContinuation({
    handoffView: view ?? (target => handoffViewOfSession(target, events)),
    enabled,
    stage: stage ?? (async ({ args }) => {
      staged.push(args);
      return { found: true, load_token: args.load_token, handoff_id: 7, revision: REVISION, paths_to_keep: [], skills_to_keep: [] };
    }),
    commit: commit ?? (async ({ args, revision }) => {
      delivered.push({ ...args, revision, appended: session.appended.length });
      return { found: true, handoff_id: 7, claim_result: 'primary' };
    }),
    readFile: async () => assert.fail('the handoff keeps no path'),
    kit,
    meter: fakeTokenMeter(),
    cwdOf: () => '/repo',
  });
  const agent = { session, inbox, model: { current: () => ({ provider: 'mock', model: 'continue-model' }) } };
  const stop = (signal = new AbortController().signal) => run({ agent, signal, turn: TURN });
  return { session, inbox, staged, delivered, stop };
}

const textsIn = message => message.content.map(block => block.text).join('\n');
const kindsOf = session => session.appended.map(event => event.type);

test('a ready handoff the session owns is loaded at the stop point, the surface cleared in the open turn and the payload, then the resuming tail, queued behind what the next-step inbox holds', async () => {
  const taken = { id: 'taken-1', role: 'user', content: [{ type: 'text', text: 'the input the host took' }], source: { kind: 'user' } };
  const { session, inbox, staged, delivered, stop } = continuation({ inbox: inboxOf({ held: [taken] }) });
  await stop();

  assert.deepEqual(staged, [{ load_token: TOKEN }]);
  assert.deepEqual(delivered, [{ load_token: TOKEN, revision: REVISION, appended: 0 }], 'recorded once, at the revision the load read, ahead of the clear');
  assert.equal(inbox.nextStep.length, 3);
  assert.equal(inbox.nextStep[0], taken, 'what the host held stays first, untouched');
  assert.equal(JSON.parse(textsIn(inbox.nextStep[1])).load_token, TOKEN, 'then the payload');
  const tail = inbox.nextStep[2];
  assert.equal(tail.source.kind, 'user', 'the tail is the user\'s own message, so it opens a History Turn');
  assert.match(textsIn(tail), /continue the task directly from its next step/);
  const [start, , , end] = session.appended;
  assert.deepEqual([start.type, end.type], ['compaction/start', 'compaction/end']);
  assert.equal(start.data.turn, TURN, 'the clear is owned by the turn the stop point closes');
  assert.equal(Object.hasOwn(start.data, 'sourceCommandId'), false, 'and by no command');
});

test('a session that owns no ready handoff gets no continuation: nothing is read, delivered, written or queued', async () => {
  for (const options of [{ entry: false }, { reply: JSON.stringify({ status: 'error', error: 'token_not_found' }) }]) {
    const { session, inbox, staged, delivered, stop } = continuation(options);
    await stop();
    assert.deepEqual([staged, delivered], [[], []]);
    assert.deepEqual(session.appended, []);
    assert.deepEqual(inbox.nextStep, []);
  }
});

test('a session the table holds no handoff view of has no continuation: nothing is read, delivered, written or queued', async () => {
  const { session, inbox, staged, delivered, stop } = continuation({ view: () => null });
  await stop();
  assert.deepEqual([staged, delivered], [[], []]);
  assert.deepEqual(session.appended, []);
  assert.deepEqual(inbox.nextStep, []);
});

test('a ready handoff of the prefix a fork inherited is the parent\'s, so the session has none and nothing is delivered, written or queued; its own preparation behind that prefix is continued', async () => {
  // The log's events 0-5: the prefix through the parent's result (5) and through its call (4).
  for (const inheritedEventCount of [6, 5]) {
    const { session, inbox, staged, delivered, stop } = continuation({ inheritedEventCount });
    await stop();
    assert.deepEqual([staged, delivered], [[], []], `inherited through ${inheritedEventCount - 1}`);
    assert.deepEqual(session.appended, []);
    assert.deepEqual(inbox.nextStep, []);
  }
  const { staged, stop } = continuation({ inheritedEventCount: 3 });
  await stop();
  assert.deepEqual(staged, [{ load_token: TOKEN }], 'a pair behind the cut is the session\'s own');
});

test('a switch that is off at the stop point, or a turn already cancelled, begins nothing; one turned off while the load runs delivers nothing and writes and queues nothing', async () => {
  for (const [label, enabled, signal] of [['off', () => false, undefined], ['cancelled', () => true, AbortSignal.abort(new Error('cancelled'))]]) {
    const { session, inbox, staged, delivered, stop } = continuation({ enabled });
    await stop(signal);
    assert.deepEqual([staged, delivered], [[], []], label);
    assert.deepEqual(session.appended, [], label);
    assert.deepEqual(inbox.nextStep, [], label);
  }

  let on = true;
  const { session, inbox, delivered, stop } = continuation({
    enabled: () => on,
    stage: async ({ args }) => {
      on = false;
      return { found: true, load_token: args.load_token, revision: REVISION, paths_to_keep: [], skills_to_keep: [] };
    },
  });
  await stop();
  assert.deepEqual(delivered, [], 'the handoff was read and is not delivered');
  assert.deepEqual(session.appended, [], 'no clear');
  assert.deepEqual(inbox.nextStep, [], 'and no payload');
});

test('a keep list that cannot be parsed or a handoff the delivery cannot be recorded for ends the stop point with its reason and the token, and a load the turn\'s cancel interrupted with the cancel\'s own reason, nothing delivered, the surface untouched and nothing queued', async () => {
  const unrecorded = { ok: false, error: 'handoff_delivery_unavailable', retryable: true };
  for (const [options, pattern] of [
    [{ stage: async () => ({ found: false, status: 'error', error: 'corrupt_handoff' }) }, /the auto handoff amber-falcon could not be loaded: Loading failed: corrupt_handoff/],
    [{ commit: async () => unrecorded }, /the auto handoff amber-falcon could not be loaded: Loading failed: handoff_delivery_unavailable/],
  ]) {
    const failed = continuation(options);
    await assert.rejects(failed.stop(), pattern);
    assert.deepEqual(failed.delivered, []);
    assert.deepEqual(failed.session.appended, []);
    assert.deepEqual(failed.inbox.nextStep, []);
  }

  const controller = new AbortController();
  const reason = new Error('cancelled while it loads');
  const cancelled = continuation({
    stage: async ({ args }) => {
      controller.abort(reason);
      return { found: true, load_token: args.load_token, revision: REVISION, paths_to_keep: [], skills_to_keep: [] };
    },
  });
  await assert.rejects(cancelled.stop(controller.signal), error => error === reason);
  assert.deepEqual(cancelled.delivered, []);
  assert.deepEqual(cancelled.session.appended, []);
  assert.deepEqual(cancelled.inbox.nextStep, []);
});

test('a queueing the inbox refuses after the clear was written leaves the checkpoint with the token and ends the stop point with the refusal', async () => {
  const { session, inbox, delivered, stop } = continuation({ inbox: inboxOf({ refuse: true }) });
  await assert.rejects(stop(), /the inbox refused the splice/);
  assert.deepEqual(kindsOf(session), ['compaction/start', 'compaction/summary', 'user/message', 'compaction/end']);
  assert.ok(textsIn(session.appended[2].data).includes(TOKEN), 'the checkpoint carries the token');
  assert.deepEqual(inbox.nextStep, []);
  assert.equal(delivered.length, 1);
});

test('a clear the log refuses to close ends the stop point with the clear\'s own error and queues nothing', async () => {
  const refusal = new Error('the close was refused');
  const { inbox, delivered, stop } = continuation({ failAppend: (type) => { if (type === 'compaction/end') throw refusal; } });
  await assert.rejects(stop(), error => error instanceof ClearError && error.cause === refusal);
  assert.deepEqual(inbox.nextStep, []);
  assert.equal(delivered.length, 1, 'the delivery was recorded ahead of the clear and stands');
});

// The readiness the stop point reads, over the host's own table and the real Store: `session` is the old session, whose log holds the ready handoff of `TOKEN` and the model's reply to its result, and `other` a fresh session of the same workspace, both entries merged and live; the Store holds the handoff undelivered, keeping one file, and `breakEntry` fails the entry of `session` as a frame that cannot be applied does. `readFile` is the continuation's, over which a test makes the load wait.
const NEXT_TASK = 'Write the continued file.';
const FRAME_BROKE = 'frame broke';
const settled = () => new Promise(resolve => setImmediate(resolve));

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

async function overStore(t, { readFile = async () => assert.fail('the handoff keeps no path'), breakEntry = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'sw-auto-continue-'));
  initStore(join(dir, 'store.sqlite'));
  _resetRateLampManagerForTest();
  t.mock.method(console, 'error', () => {});
  t.after(() => {
    _resetRateLampManagerForTest();
    closeStoreGlobal();
    rmSync(dir, { recursive: true, force: true });
  });
  writeFileSync(join(dir, 'kept.txt'), 'kept line 1\n');
  getStore().insertHandoff({
    sessionId: 'session-prepared', segment: 0, loadToken: TOKEN, createdAt: Date.now(), pathsToKeep: JSON.stringify([{ path: 'kept.txt', lines: [[1, 1]] }]),
    summary: 'The work so far.', nextTask: NEXT_TASK, summaryTokens: 10, projectId: resolveProjectKey({ cwd: dir }),
  });

  const log = logOf();
  const reply = { ...assistantMessage({ text: 'ending the turn', turn: 3, step: 2 }), seq: log.length };
  const session = recordingSession({ id: 'session-old', cwd: dir, events: [...log, reply] });
  const other = recordingSession({ id: 'session-other', cwd: dir });
  const logs = new Map([[session.id, log], [other.id, []]]);
  const broken = new Set();
  const readSession = async sessionId => ({ session: {}, inheritedEventCount: 0, events: logs.get(sessionId) });
  const table = createWatcherTable({
    readSession,
    deliveredOf: (token) => {
      const row = getStore().getHandoffByToken(token);
      return row === null ? null : row.deliveredAt != null;
    },
    compose: ({ sessionId, cwd, cacheTtl, onSurface }) => {
      const composition = composeWatcher({
        sessionId, cwd, cacheTtl, store: getStore(), turnNotesRoot: join(dir, 'turn-notes'), readSession, onSurface,
        onDiagnostic: diagnostic => writeDiagnostic(sessionId, diagnostic),
      });
      const { watcher } = composition;
      const apply = watcher.prepareHarnessFrame.bind(watcher);
      watcher.prepareHarnessFrame = (frame) => {
        if (broken.has(sessionId)) throw new Error(FRAME_BROKE);
        return apply(frame);
      };
      return composition;
    },
  });
  for (const { id } of [session, other]) {
    table.ensure({ id, header: { cwd: dir } });
    await settled();
    assert.equal(table.get(id).state, 'live');
  }
  if (breakEntry) broken.add(session.id);
  table.feed(session.id, reply);
  assert.equal(table.get(session.id).state, breakEntry ? 'failed' : 'live');

  const titled = [];
  const sessionTitle = () => ({ rename: (target, title) => { titled.push({ id: target.id, title }); } });
  const { stage, commit } = createHandoffStaging({ table, store: getStore(), sessionTitle });
  const inbox = inboxOf();
  const run = createAutoContinuation({
    handoffView: target => table.handoffView(target), enabled: () => true, stage, commit, readFile, kit, meter: fakeTokenMeter(), cwdOf: () => dir,
  });
  const agent = { session, inbox, model: { current: () => ({ provider: 'mock', model: 'continue-model' }) } };
  return {
    session, inbox, titled,
    stop: () => run({ agent, signal: new AbortController().signal, turn: TURN }),
    // What the command `/sw-load` with no token does in the new session: the one handoff pending for the workspace is delivered to it.
    loadBare: () => createHandoffDelivery({ table, store: getStore(), sessionTitle })({ agent: { session: other }, signal: new AbortController().signal, args: {} }),
    // The load rows the Store holds for the handoff, by the session that wrote each and the claim it was, in the order of the session ids.
    loads: () => getStore()._db.prepare('SELECT l.session_id AS sessionId, l.claim_result AS claim FROM handoff_load AS l JOIN handoff AS h ON h.handoff_id = l.handoff_id WHERE h.load_token = ? ORDER BY l.session_id')
      .all(TOKEN).map(row => ({ ...row })),
  };
}

test('a handoff another session delivers while the stop point reads its files is no longer the ready one: no delivery is recorded for this session, the surface is not cleared and nothing is queued', async (t) => {
  const reading = deferred();
  const release = deferred();
  const rig = await overStore(t, {
    readFile: async () => {
      reading.resolve();
      await release.promise;
      return { read: { status: 'unreadable', reason: 'no regular file at this path' }, displayPath: 'kept.txt' };
    },
  });
  const stopping = rig.stop();
  await reading.promise;
  assert.equal((await rig.loadBare()).load_token, TOKEN, 'the bare command of the new session takes the one handoff pending for the workspace');
  release.resolve();
  await stopping;

  assert.deepEqual(rig.loads(), [{ sessionId: 'session-other', claim: 'primary' }], 'the one delivery is the other session\'s, with no repeated delivery of this one beside it');
  assert.deepEqual(rig.session.appended, [], 'no clear');
  assert.deepEqual(rig.inbox.nextStep, [], 'nothing queued');
  assert.deepEqual(rig.titled, [{ id: 'session-other', title: NEXT_TASK }], 'and this session is not renamed');
});

test('a ready handoff the Store holds undelivered whose session\'s table entry has failed after the log was merged ends the stop point with the token and the entry\'s diagnostic: nothing is delivered, cleared or queued', async (t) => {
  const rig = await overStore(t, { breakEntry: true });
  await assert.rejects(rig.stop(), new RegExp(`the auto handoff ${TOKEN} could not be loaded: Loading failed: ${FRAME_BROKE}`));
  assert.deepEqual(rig.loads(), []);
  assert.deepEqual(rig.session.appended, []);
  assert.deepEqual(rig.inbox.nextStep, []);
  assert.deepEqual(rig.titled, []);
});
