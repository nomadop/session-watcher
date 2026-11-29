// `createAutoContinuation` (`dsh/src/auto-continue.js`): what the stop point of a turn does once the session owns a ready handoff, over a recording session, a delivery that answers the handoff and a kit that stands in for the DSH values; the faults of the load and the real loop are `test/dsh.auto-handoff-continue.integration.test.js`.
import test from 'node:test';
import assert from 'node:assert/strict';

import { createAutoContinuation } from '../dsh/src/auto-continue.js';
import { AUTO_HANDOFF_KIND } from '../lib/harness/dsh/auto-entry.js';
import { eventFactsOf, PREPARE_HANDOFF_TOOL } from '../lib/harness/dsh/event-facts.js';
import { assistantMessage, systemMessage, toolCall, toolResult, userMessage } from './helpers/dsh-events.js';
import { recordingSession, fakeTokenMeter } from './helpers/dsh-fake-context.js';

const TOKEN = 'amber-falcon';
const READY = JSON.stringify({ status: 'ready', load_token: TOKEN });
const TURN = 4;

let messages = 0;
const kit = {
  CompactionId: id => id,
  compactCheckpointSource: (compactionId, sourceCommandId) => Object.freeze({ kind: 'compact-checkpoint', compactionId, ...(sourceCommandId === undefined ? {} : { sourceCommandId }) }),
  createUserMessage: ({ content, source }) => ({ id: `message-${++messages}`, role: 'user', content, source }),
};

// The log of a session whose entry the model answered with a `prepare_handoff` call, `reply` its result's text, and everything on the surface; the events are the facts' too, as the table's index holds the log's.
const logOf = ({ entry = true, reply = READY } = {}) => [
  systemMessage(),
  userMessage({ text: 'ask' }),
  ...(entry ? [userMessage({ text: 'the entry', kind: AUTO_HANDOFF_KIND })] : []),
  assistantMessage({ toolCalls: [{ id: 'prepare-1', name: PREPARE_HANDOFF_TOOL }], turn: 3, step: 1 }),
  toolCall({ callId: 'prepare-1', name: PREPARE_HANDOFF_TOOL, turn: 3, step: 1 }),
  toolResult({ callId: 'prepare-1', text: reply, turn: 3, step: 1 }),
].map((event, seq) => ({ ...event, seq }));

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

function continuation({ inheritedEventCount, enabled = () => true, deliver, inbox = inboxOf(), ...options } = {}) {
  const events = logOf(options);
  const session = recordingSession({ events, inheritedEventCount });
  const delivered = [];
  const run = createAutoContinuation({
    eventFacts: () => eventFactsOf(events),
    enabled,
    deliver: deliver ?? (async ({ args }) => {
      delivered.push(args);
      return { found: true, load_token: args.load_token, paths_to_keep: [], skills_to_keep: [] };
    }),
    readFile: async () => assert.fail('the handoff keeps no path'),
    kit,
    meter: fakeTokenMeter(),
    cwdOf: () => '/repo',
  });
  const agent = { session, inbox, model: { current: () => ({ provider: 'mock', model: 'continue-model' }) } };
  const stop = (signal = new AbortController().signal) => run({ agent, signal, turn: TURN });
  return { session, inbox, delivered, stop };
}

const textsIn = message => message.content.map(block => block.text).join('\n');
const kindsOf = session => session.appended.map(event => event.type);

test('a ready handoff the session owns is loaded at the stop point, the surface cleared in the open turn and the payload, then the resuming tail, queued behind what the next-step inbox holds', async () => {
  const taken = { id: 'taken-1', role: 'user', content: [{ type: 'text', text: 'the input the host took' }], source: { kind: 'user' } };
  const { session, inbox, delivered, stop } = continuation({ inbox: inboxOf({ held: [taken] }) });
  await stop();

  assert.deepEqual(delivered, [{ load_token: TOKEN }]);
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

test('a session that owns no ready handoff gets no continuation: nothing is delivered, written or queued', async () => {
  for (const options of [{ entry: false }, { reply: JSON.stringify({ status: 'error', error: 'token_not_found' }) }]) {
    const { session, inbox, delivered, stop } = continuation(options);
    await stop();
    assert.deepEqual(delivered, []);
    assert.deepEqual(session.appended, []);
    assert.deepEqual(inbox.nextStep, []);
  }
});

test('a ready handoff of the prefix a fork inherited is the parent\'s, so the session has none and nothing is delivered, written or queued; its own preparation behind that prefix is continued', async () => {
  // The log's events 0-5: the prefix through the parent's result (5) and through its call (4).
  for (const inheritedEventCount of [6, 5]) {
    const { session, inbox, delivered, stop } = continuation({ inheritedEventCount });
    await stop();
    assert.deepEqual(delivered, [], `inherited through ${inheritedEventCount - 1}`);
    assert.deepEqual(session.appended, []);
    assert.deepEqual(inbox.nextStep, []);
  }
  const { delivered, stop } = continuation({ inheritedEventCount: 3 });
  await stop();
  assert.deepEqual(delivered, [{ load_token: TOKEN }], 'a pair behind the cut is the session\'s own');
});

test('a switch that is off at the stop point, or a turn already cancelled, begins nothing; one turned off while the load runs leaves the delivery as it was and writes and queues nothing', async () => {
  for (const [label, enabled, signal] of [['off', () => false, undefined], ['cancelled', () => true, AbortSignal.abort(new Error('cancelled'))]]) {
    const { session, inbox, delivered, stop } = continuation({ enabled });
    await stop(signal);
    assert.deepEqual(delivered, [], label);
    assert.deepEqual(session.appended, [], label);
    assert.deepEqual(inbox.nextStep, [], label);
  }

  let on = true;
  const delivered = [];
  const { session, inbox, stop } = continuation({
    enabled: () => on,
    deliver: async ({ args }) => {
      delivered.push(args);
      on = false;
      return { found: true, load_token: args.load_token, paths_to_keep: [], skills_to_keep: [] };
    },
  });
  await stop();
  assert.deepEqual(delivered, [{ load_token: TOKEN }], 'the load was under way and is not undone');
  assert.deepEqual(session.appended, [], 'no clear');
  assert.deepEqual(inbox.nextStep, [], 'and no payload');
});

test('a load that failed ends the stop point with its reason and a load the turn\'s cancel interrupted with the cancel\'s own reason, the surface untouched and nothing queued', async () => {
  const failed = continuation({ deliver: async () => ({ found: false }) });
  await assert.rejects(failed.stop(), /the auto handoff amber-falcon could not be loaded: No handoff found for amber-falcon/);
  assert.deepEqual(failed.session.appended, []);
  assert.deepEqual(failed.inbox.nextStep, []);

  const controller = new AbortController();
  const reason = new Error('cancelled while it loads');
  const cancelled = continuation({
    deliver: async ({ args }) => {
      controller.abort(reason);
      return { found: true, load_token: args.load_token, paths_to_keep: [], skills_to_keep: [] };
    },
  });
  await assert.rejects(cancelled.stop(controller.signal), error => error === reason);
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
