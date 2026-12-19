// The pure parts of the wallet reminders' gate (`dsh/src/handoff-gate.js`): the pending reminder and the handoff's phase read from the facts of a session's events, the tail the gate sends and the reply. The gate's request, record and effects run through the real loop (`dsh.auto-handoff-gate.integration.test.js`).
import test from 'node:test';
import assert from 'node:assert/strict';

import { createHandoffGate, GATE_TAIL, GATE_TAIL_STRICT, gateReplyOf } from '../dsh/src/handoff-gate.js';
import { handoffPhaseOf, handoffStartOf, nodesBefore, pendingAlertOf } from '../dsh/src/handoff-phase.js';

const none = { epoch: false, marker: null, summarized: false, autoEntry: false, walletAlert: null, gateVerdict: null, skeletonCall: null, prepareCall: null, succeeded: null, ready: null };
const alert = (epoch, lap, lamp = 'green') => ({ ...none, walletAlert: { epoch, lap, lamp } });
const verdict = (alertSeq, decision = 'CONTINUE') => ({ ...none, gateVerdict: { alertSeq, decision } });
const handoff = alertSeq => verdict(alertSeq, 'HANDOFF');
const summarized = { ...none, summarized: true };
const carrier = { ...none, marker: 'carrier' };
const payload = { ...none, marker: 'payload' };
const entry = { ...none, autoEntry: true };
const boundary = { ...none, epoch: true };
const indexOf = entries => new Map(entries);

test('a session with no reminder, or only judged ones, has nothing pending', () => {
  assert.equal(pendingAlertOf(indexOf([])), null);
  assert.equal(pendingAlertOf(indexOf([[0, none], [1, none]])), null);
  assert.equal(pendingAlertOf(indexOf([[1, alert(0, 1)], [2, verdict(1)]])), null);
});

test('the newest reminder is pending until a verdict names it', () => {
  assert.deepEqual(pendingAlertOf(indexOf([[1, alert(0, 1)]])), { alertSeq: 1 });
  assert.deepEqual(pendingAlertOf(indexOf([[1, alert(0, 1)], [2, verdict(1)], [5, alert(0, 2)]])), { alertSeq: 5 });
  assert.deepEqual(pendingAlertOf(indexOf([[1, alert(0, 1)], [4, alert(0, 4)], [5, none]])), { alertSeq: 4 }, 'a backlog is its newest reminder, whatever the count');
});

test('a verdict that names an older reminder, or a seq that is no reminder of the open epoch, consumes nothing', () => {
  assert.deepEqual(pendingAlertOf(indexOf([[1, alert(0, 1)], [3, alert(0, 2)], [4, verdict(1)]])), { alertSeq: 3 });
  assert.deepEqual(pendingAlertOf(indexOf([[1, alert(0, 1)], [4, verdict(2)]])), { alertSeq: 1 }, 'a verdict of a seq that holds no reminder');
});

test('a reminder belongs to the epoch its own record states: one recorded after a boundary for the epoch that ended is not the open epoch\'s, and a judged reminder of the open epoch stays judged', () => {
  const late = [[1, alert(0, 1)], [2, boundary], [3, alert(0, 2)]];
  assert.equal(pendingAlertOf(indexOf(late)), null, 'the late reminder of epoch 0 is no reminder of epoch 1');
  assert.deepEqual(pendingAlertOf(indexOf([...late, [4, alert(1, 1)]])), { alertSeq: 4 });
  assert.equal(pendingAlertOf(indexOf([...late, [4, alert(1, 1)], [5, verdict(4)]])), null);
  assert.deepEqual(pendingAlertOf(indexOf([...late, [4, alert(1, 1)], [5, verdict(3)]])), { alertSeq: 4 }, 'a verdict of the late reminder is no verdict of the open one');
});

test('the order the index holds its events in decides nothing: the newest reminder is the one of the highest seq', () => {
  assert.deepEqual(pendingAlertOf(indexOf([[5, alert(0, 2)], [1, alert(0, 1)], [2, verdict(1)]])), { alertSeq: 5 });
  assert.equal(pendingAlertOf(indexOf([[5, verdict(1)], [1, alert(0, 1)]])), null);
});

test('only the one word is a reply, whatever white space surrounds it', () => {
  assert.equal(gateReplyOf('DO NOT HANDOFF'), 'CONTINUE');
  assert.equal(gateReplyOf('  DO HANDOFF\n'), 'HANDOFF');
  for (const text of ['CONTINUE', 'HANDOFF', 'do not handoff', 'DO HANDOFF.', 'DO  HANDOFF', '```\nDO HANDOFF\n```', '', undefined]) assert.equal(gateReplyOf(text), undefined, String(text));
});

// ── The phase of a handoff ───────────────────────────────────────────────────────────────────────────────────

// The phase over the index `entries` and the surface `nodes`.
const phaseOf = (entries, nodes = []) => handoffPhaseOf(indexOf(entries), nodes);
const NONE = { phase: 'none', pauseSeq: null };
const JUDGED = { phase: 'judged', pauseSeq: null };
const ENTERED = { phase: 'entered', pauseSeq: null };
// A logged `tool/call` of the skeleton or of the preparation, and a result that succeeded, naming the call it answers by its id and its seq.
const skeletonCall = callId => ({ ...none, skeletonCall: callId });
const prepareCall = callId => ({ ...none, prepareCall: callId });
const succeeded = (callId, callSeq, rest = {}) => ({ ...none, succeeded: { callId, callSeqs: [callSeq] }, ...rest });
const readyResult = (callId, callSeq) => succeeded(callId, callSeq, { ready: { callId, token: 'amber-falcon' } });

test('no HANDOFF of a reminder of the open epoch is no handoff: no verdict, a CONTINUE, a reminder of the epoch that ended and a verdict that names no reminder', () => {
  assert.deepEqual(phaseOf([[1, alert(0, 1)]]), NONE);
  assert.deepEqual(phaseOf([[1, alert(0, 1)], [2, verdict(1)]]), NONE);
  assert.deepEqual(phaseOf([[1, alert(0, 1)], [2, boundary], [3, handoff(1)]]), NONE);
  assert.deepEqual(phaseOf([[2, handoff(1)]]), NONE);
});

test('the newest verdict of the open epoch decides whatever the order of the index: a HANDOFF with no entry is judged, and a later CONTINUE leaves none', () => {
  assert.deepEqual(phaseOf([[1, alert(0, 1)], [2, handoff(1)]]), JUDGED);
  assert.deepEqual(phaseOf([[4, handoff(3)], [3, alert(0, 2)], [2, verdict(1)], [1, alert(0, 1)]]), JUDGED);
  assert.deepEqual(phaseOf([[1, alert(0, 1)], [2, handoff(1)], [3, alert(0, 2)]]), JUDGED, 'a newer reminder leaves the handoff standing');
  assert.deepEqual(phaseOf([[1, alert(0, 1)], [2, handoff(1)], [3, alert(0, 2)], [4, verdict(3)]]), NONE);
  assert.deepEqual(phaseOf([[1, alert(0, 1)], [2, handoff(1)], [3, carrier], [4, summarized]]), JUDGED, 'a seal or a summary behind the verdict ends nothing');
});

test('an entry behind the verdict on the surface is entered, a load payload behind it included; one the surface no longer holds ends the handoff, and one of an earlier verdict is none of it', () => {
  const entries = [[1, alert(0, 1)], [2, handoff(1)], [3, entry]];
  assert.deepEqual(phaseOf(entries, [1, 3]), ENTERED);
  assert.deepEqual(phaseOf([...entries, [4, payload]], [1, 3, 4]), ENTERED, 'the payload is not read');
  assert.deepEqual(phaseOf(entries, [1, 2]), NONE, 'the entry a seal took off the surface');
  assert.deepEqual(phaseOf([[3, entry], [2, handoff(1)], [1, alert(0, 1)]], [1, 2]), NONE, 'whatever the order of the index');
  assert.deepEqual(phaseOf([[1, entry], [2, alert(0, 1)], [3, handoff(2)]], [1]), JUDGED, 'an entry of an earlier handoff');
});

test('the skeleton call paired with its succeeded result is the pause, from the call\'s seq, whatever the verdict, the entry or the order of the index', () => {
  assert.deepEqual(phaseOf([[5, skeletonCall('k')], [6, succeeded('k', 5)]]), { phase: 'paused', pauseSeq: 5 }, 'a manual handoff');
  assert.deepEqual(phaseOf([[6, succeeded('k', 5)], [5, skeletonCall('k')]]), { phase: 'paused', pauseSeq: 5 });
  const auto = [[1, alert(0, 1)], [2, handoff(1)], [3, entry], [5, skeletonCall('k')], [6, succeeded('k', 5)]];
  assert.deepEqual(phaseOf(auto, [1, 3]), { phase: 'paused', pauseSeq: 5 }, 'behind an entry');
  assert.deepEqual(phaseOf(auto, [1]), { phase: 'paused', pauseSeq: 5 }, 'an entry a seal took after the pause began');
  assert.deepEqual(phaseOf([...auto, [7, alert(0, 2)], [8, verdict(7)]], [1, 3]), { phase: 'paused', pauseSeq: 5 }, 'a later verdict');
  assert.deepEqual(phaseOf([[5, skeletonCall('k')], [6, succeeded('k', 5)], [7, skeletonCall('j')], [8, succeeded('j', 7)]]), { phase: 'paused', pauseSeq: 5 }, 'a skeleton fetched again stays in the pause the first opened');
});

test('no pause without the pair: a call with no result, a failed result, a result of another call or another id, and a pair before the open epoch\'s boundary', () => {
  assert.deepEqual(phaseOf([[5, skeletonCall('k')]]), NONE, 'a call still running');
  assert.deepEqual(phaseOf([[5, skeletonCall('k')], [6, none]]), NONE, 'a failed result states no success');
  assert.deepEqual(phaseOf([[5, skeletonCall('k')], [6, succeeded('k', 4)]]), NONE, 'a result of another call seq');
  assert.deepEqual(phaseOf([[5, skeletonCall('k')], [6, succeeded('j', 5)]]), NONE, 'a result of another id');
  assert.deepEqual(phaseOf([[5, prepareCall('k')], [6, succeeded('k', 5)]]), NONE, 'a call of another tool');
  assert.deepEqual(phaseOf([[5, skeletonCall('k')], [6, succeeded('k', 5)], [7, boundary]]), NONE, 'the pause of an epoch that ended');
  assert.deepEqual(phaseOf([[7, boundary], [5, skeletonCall('k')], [6, succeeded('k', 5)], [8, skeletonCall('j')], [9, succeeded('j', 8)]]), { phase: 'paused', pauseSeq: 8 }, 'the open epoch\'s own pause');
});

test('a ready preparation paired with its call inside the pause is ready; one before the pause or with no call of its own is not', () => {
  const pause = [[5, skeletonCall('k')], [6, succeeded('k', 5)]];
  assert.deepEqual(phaseOf([...pause, [7, prepareCall('p')], [8, readyResult('p', 7)]]), { phase: 'ready', pauseSeq: 5 });
  assert.deepEqual(phaseOf([[8, readyResult('p', 7)], [7, prepareCall('p')], ...pause]), { phase: 'ready', pauseSeq: 5 }, 'whatever the order of the index');
  assert.deepEqual(phaseOf([[2, prepareCall('p')], [3, readyResult('p', 2)], ...pause]), { phase: 'paused', pauseSeq: 5 }, 'a ready handoff before the pause');
  assert.deepEqual(phaseOf([...pause, [8, readyResult('p', 7)]]), { phase: 'paused', pauseSeq: 5 }, 'a ready reply no call of the preparation answers');
  assert.deepEqual(phaseOf([[7, prepareCall('p')], [8, readyResult('p', 7)]]), NONE, 'a ready handoff with no pause');
});

// The start of a handoff: the first node of the surface the handoff's process begins with, so the facts a node carries are the ones the start reads (`handoffLoad`, `autoEntry`, and the step an assistant node completes).
const stepOf = (turn, step, rest = {}) => ({ ...none, step: { turn, step }, owner: { turn, step }, ...rest });
const skeletonAt = (callId, turn, step) => ({ ...skeletonCall(callId), owner: { turn, step } });
const load = { ...none, handoffLoad: true };
const startOf = (entries, nodes) => handoffStartOf(indexOf(entries), nodes);

test('the start of an auto handoff is its entry on the surface, the pause that follows being the skeleton call answered with success', () => {
  const log = [[1, boundary], [3, entry], [4, stepOf(1, 1)], [5, skeletonAt('k', 1, 1)], [6, succeeded('k', 5)]];
  assert.equal(startOf(log, [1, 3, 4, 6]), 3);
  assert.equal(startOf([...log].reverse(), [1, 3, 4, 6]), 3, 'whatever the order of the index');
});

test('the start of a manual handoff is the node that loads the sw-handoff skill: the user\'s slash invocation or the assistant message of the model\'s skill call', () => {
  const slash = [[1, boundary], [2, load], [3, stepOf(1, 1)], [4, skeletonAt('k', 1, 1)], [5, succeeded('k', 4)]];
  assert.equal(startOf(slash, [1, 2, 3, 5]), 2, 'the slash invocation');
  const called = [[1, boundary], [2, stepOf(1, 1, { handoffLoad: true })], [3, stepOf(1, 2)], [4, skeletonAt('k', 1, 2)], [5, succeeded('k', 4)]];
  assert.equal(startOf(called, [1, 2, 3, 5]), 2, 'the model\'s call, the assistant message that holds it and not its result');
});

test('the start is the first node of the process that the surface holds: a load before the entry, or an entry before the load, the earlier one on the surface', () => {
  const log = [[1, boundary], [2, load], [3, entry], [4, stepOf(1, 1)], [5, skeletonAt('k', 1, 1)], [6, succeeded('k', 5)]];
  assert.equal(startOf(log, [1, 2, 3, 4, 6]), 2);
  assert.equal(startOf(log, [1, 3, 2, 4, 6]), 3, 'the surface\'s order decides, not the seq');
});

const gesture = { ...none, userInput: true, handoffGesture: true };
const input = { ...none, userInput: true };
const injected = { ...none, injection: true };
const injectedLoad = { ...none, injection: true, handoffLoad: true };
const pauseAfter = (from, step = 9) => [[from, stepOf(1, step)], [from + 1, skeletonAt('k', 1, step)], [from + 2, succeeded('k', from + 1)]];

test('the start of a slash handoff is the user\'s own message that holds the gesture, the harness\'s injections beside it and the skill\'s instructions after it going with it', () => {
  const log = [[1, boundary], [2, gesture], [3, injected], [4, injectedLoad], [5, injected], ...pauseAfter(6)];
  assert.equal(startOf(log, [1, 2, 3, 4, 5, 6, 8]), 2);
  const other = [[1, boundary], [2, input], [3, injected], [4, injectedLoad], ...pauseAfter(5)];
  assert.equal(startOf(other, [1, 2, 3, 4, 5, 7]), 4, 'a user\'s message with no gesture is the work\'s, and the instructions alone begin the handoff');
  const apart = [[1, boundary], [2, gesture], [3, stepOf(1, 1)], [4, injectedLoad], ...pauseAfter(5)];
  assert.equal(startOf(apart, [1, 2, 3, 4, 5, 7]), 4, 'a message of the work between them is no part of the gesture\'s message');
});

test('the start is of the attempt that got the pause: an earlier attempt joins only with no user message of the work between, and the work between two attempts stays ahead of the start', () => {
  const retried = [[1, boundary], [2, gesture], [3, injectedLoad], [4, stepOf(1, 1)], [5, input], [6, stepOf(1, 2)], [7, gesture], [8, injectedLoad], ...pauseAfter(9)];
  assert.equal(startOf(retried, [1, 2, 3, 4, 5, 6, 7, 8, 9, 11]), 7, 'a failed attempt, ordinary work and the attempt that succeeded');
  const loaded = [[1, boundary], [2, entry], [3, stepOf(1, 1, { handoffLoad: true })], ...pauseAfter(4)];
  assert.equal(startOf(loaded, [1, 2, 3, 4, 6]), 2, 'the entry and the model\'s load behind it are one attempt');
  const twice = [[1, boundary], [2, gesture], [3, injectedLoad], [4, stepOf(1, 1)], [5, gesture], [6, injectedLoad], ...pauseAfter(7)];
  assert.equal(startOf(twice, [1, 2, 3, 4, 5, 6, 7, 9]), 2, 'a message that is a beginning\'s own gesture does not part attempts');
});

test('a load the epoch does not own is no start: a load before the epoch\'s boundary and one after the pause began leave the node of the skeleton call\'s own step as the start', () => {
  const pause = [[4, stepOf(1, 2)], [5, skeletonAt('k', 1, 2)], [6, succeeded('k', 5)]];
  assert.equal(startOf([[1, load], [2, boundary], [3, stepOf(1, 1)], ...pause], [2, 1, 3, 4, 6]), 4, 'a load of the epoch that ended, kept on the surface by a checkpoint\'s tail');
  assert.equal(startOf([[1, boundary], [3, stepOf(1, 1)], ...pause, [7, load]], [1, 3, 4, 6, 7]), 4, 'a load behind the pause');
});

test('a handoff in a session that was loaded starts as in any other: the load payload and its follow-up begin nothing, and the first handoff load or entry behind them does', () => {
  const loaded = [[1, boundary], [2, payload], [3, input]];
  assert.equal(startOf([...loaded, [4, stepOf(1, 1)], ...pauseAfter(5)], [1, 2, 3, 4, 5, 7]), 5, 'work resumed at once leaves the skeleton call\'s own step');
  assert.equal(startOf([...loaded, [4, stepOf(1, 1)], [5, gesture], [6, injectedLoad], ...pauseAfter(7)], [1, 2, 3, 4, 5, 6, 7, 9]), 5, 'a slash handoff');
  assert.equal(startOf([...loaded, [4, stepOf(1, 1)], [5, entry], ...pauseAfter(6)], [1, 2, 3, 4, 5, 6, 8]), 5, 'an auto handoff');
});

test('a handoff with no load or entry on the surface starts at the assistant message of its skeleton call, where the call is no node by itself and its message stays with its result', () => {
  const log = [[1, boundary], [2, stepOf(1, 1)], [3, stepOf(1, 2)], [4, skeletonAt('k', 1, 2)], [5, succeeded('k', 4)]];
  assert.equal(startOf(log, [1, 2, 3, 5]), 3);
  assert.equal(startOf(log, [1, 2, 5]), null, 'a message the surface no longer holds is no start');
});

test('no start while no pause stands: an entry or a load on the surface with no skeleton call answered with success, and a surface with none of them', () => {
  assert.equal(startOf([[1, boundary], [2, entry]], [1, 2]), null, 'an entered handoff');
  assert.equal(startOf([[1, boundary], [2, load], [3, stepOf(1, 1)], [4, skeletonAt('k', 1, 1)]], [1, 2, 3]), null, 'a call with no result');
  assert.equal(startOf([[1, boundary], [2, stepOf(1, 1)]], [1, 2]), null);
});

test('the surface before a start is its nodes ahead of it in the surface\'s order, the whole surface for no start', () => {
  assert.deepEqual(nodesBefore([1, 5, 3, 7], 3), [1, 5]);
  assert.deepEqual(nodesBefore([1, 5, 3, 7], null), [1, 5, 3, 7]);
});

test('the gate asks nothing while a handoff is under way: judged, entered or paused, it answers null and sends no request', async () => {
  for (const [label, entries, nodes] of [
    ['judged', [[1, alert(0, 1)], [2, handoff(1)], [3, alert(0, 2)]], []],
    ['entered', [[1, alert(0, 1)], [2, handoff(1)], [3, entry], [4, alert(0, 2)]], [3]],
    ['paused', [[5, skeletonCall('k')], [6, succeeded('k', 5)], [7, alert(0, 1)]], []],
  ]) {
    const sent = [];
    const gate = createHandoffGate({
      enabled: () => true,
      eventFacts: () => indexOf(entries),
      sessionCall: async (call) => { sent.push(call); throw new Error('no request'); },
      kit: { errorChain: error => error.message },
    });
    assert.equal(await gate({ ...request(new AbortController().signal), session: { id: 's-1', surface: { nodes } } }), null, label);
    assert.deepEqual(sent, [], label);
  }
});

// ── What a call that finished comes to ───────────────────────────────────────────────────────────────────────

// The gate over one pending reminder (seq 1, the `lap` and `lamp` its record states), its call entry a function of the request's signal answering a call that finished with `text`; `recording` keeps what the gate wrote of the attempt, in order.
function gateOf(call, { lap = 1, lamp = 'green' } = {}) {
  const written = [];
  const recording = {
    recordCall: data => { written.push(['call', data]); return 5; },
    end: end => { written.push(['end', end]); },
    failed: (error) => { written.push(['failed', error.message]); },
    committed: () => { written.push(['committed']); },
  };
  const answer = text => ({
    chosen: { provider: 'p', model: 'm' }, input: { throughSeq: 1, headerSeq: null, tail: { role: 'user', content: [] } }, stream: [], endedAt: 0,
    text, finish: { reason: { kind: 'stop' } }, blocks: [], recording,
  });
  const gate = createHandoffGate({
    enabled: () => true,
    eventFacts: () => new Map([[1, { epoch: false, walletAlert: { epoch: 0, lap, lamp }, gateVerdict: null }]]),
    sessionCall: async (request, settle) => settle(await call(request, answer), request.signal),
    kit: { errorChain: error => error.message },
  });
  return { gate, written, verdicts: () => written.filter(([kind, data]) => kind === 'call' && data.gateVerdict !== undefined).map(([, data]) => data.gateVerdict) };
}
const request = signal => ({ session: { id: 's-1', surface: { nodes: [] } }, signal, modelSelection: { provider: 'p', model: 'm' }, claimedMessages: [] });

test('a call that finished with a decision is written as the verdict of the reminder before the attempt leaves the registry, and its decision goes back', async () => {
  const { gate, written, verdicts } = gateOf(async (_request, answer) => answer(' DO HANDOFF\n'));
  assert.deepEqual(await gate(request(new AbortController().signal)), { decision: 'HANDOFF' });
  assert.deepEqual(verdicts(), [{ alertSeq: 1, decision: 'HANDOFF' }]);
  assert.deepEqual(written.map(([kind]) => kind), ['call', 'committed']);
});

test('a host cancel that lands after the call finished, before the gate settles it, ends the call as cancelled with the host\'s own reason and writes no verdict', async () => {
  const host = new AbortController();
  const { gate, written, verdicts } = gateOf(async (_request, answer) => { host.abort(new Error('the user cancelled')); return answer('DO HANDOFF'); });
  await assert.rejects(gate(request(host.signal)), error => error === host.signal.reason);
  assert.deepEqual(verdicts(), []);
  assert.deepEqual(written.filter(([kind]) => kind === 'end').map(([, end]) => end.outcome), ['cancelled']);
});

test('the gate passes the step signal and its tail to the shared call entry and closes its verdict', async () => {
  const host = new AbortController();
  const sent = [];
  const { gate } = gateOf(async (call, answer) => { sent.push(call); return answer('DO NOT HANDOFF'); });
  await gate(request(host.signal));
  assert.equal(sent.length, 1);
  assert.equal(sent[0].signal, host.signal);
  assert.equal(sent[0].tailText, GATE_TAIL);
});

test('a reminder reached in the white or green zone is asked with the tail it always was, and the strict tail replaces only its condition', () => {
  assert.equal(GATE_TAIL, `Handoff checkpoint. Do not continue the work and call no tool. Reply DO NOT HANDOFF if the end of the line of work the user's requests ask of this conversation is in view: the stage at hand is its last, as the user, a plan or a brief says, and only its closing steps are left, such as a verification, a result still awaited or the final report. Otherwise reply DO HANDOFF, and nothing else.`);
  assert.equal(GATE_TAIL_STRICT, `Handoff checkpoint. Do not continue the work and call no tool. Reply DO NOT HANDOFF if the line of work the user's requests ask of this conversation is done: all that is left is to report what it has established. Work whose verification, review or other result is still awaited is not done. Otherwise reply DO HANDOFF, and nothing else.`);
});

test('the tail follows the lamp zone of the pending reminder, whatever its lap: white and green send the first tail, amber and red the strict one', async () => {
  const cases = [
    [{ lap: 1, lamp: 'white' }, GATE_TAIL], [{ lap: 1, lamp: 'green' }, GATE_TAIL], [{ lap: 3, lamp: 'green' }, GATE_TAIL],
    [{ lap: 1, lamp: 'amber' }, GATE_TAIL_STRICT], [{ lap: 2, lamp: 'amber' }, GATE_TAIL_STRICT], [{ lap: 1, lamp: 'red' }, GATE_TAIL_STRICT], [{ lap: 4, lamp: 'red' }, GATE_TAIL_STRICT],
  ];
  for (const [reading, tail] of cases) {
    const sent = [];
    const { gate } = gateOf(async (call, answer) => { sent.push(call); return answer('DO NOT HANDOFF'); }, reading);
    await gate(request(new AbortController().signal));
    assert.equal(sent[0].tailText, tail, `lap ${reading.lap}, ${reading.lamp}`);
  }
});
