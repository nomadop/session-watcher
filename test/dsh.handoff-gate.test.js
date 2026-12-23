// The reads of the shared policy that the gate rests on (`lib/auto-handoff/phase.js`): the pending reminder, the handoff's phase and its start, read off a handoff view whose facts the table states (`test/helpers/handoff-scenarios.js`), and the DSH ports of the gate (`dsh/src/handoff-gate.js`): the call it sends through the `auxCall` port, the verdict it writes and what it does of each result of the call. What is due, with which tail, and what a reply decides are the gate's own policy (`test/auto-handoff.gate.test.js`); the gate's request, record and effects also run through the real loop (`dsh.auto-handoff-gate.integration.test.js`).
import test from 'node:test';
import assert from 'node:assert/strict';

import { nodesBefore, pendingAlertOf, phaseOf, startOf } from '../lib/auto-handoff/phase.js';
import { PREPARE_HANDOFF_TOOL, TURN_SKELETON_TOOL } from '../lib/member-rows.js';
import { GATE_TAIL } from '../lib/auto-handoff/gate.js';
import { createHandoffGate } from '../dsh/src/handoff-gate.js';
import { createAuxCall } from '../dsh/src/session-call.js';
import { alertAt, boundaryAt, exchangeAt, inputAt, proposalAt, verdictAt, viewOfFacts } from './helpers/handoff-scenarios.js';

const handoffAt = (seq, alertSeq) => verdictAt(seq, alertSeq, 'HANDOFF');
// The reminder pending, over the facts of a log.
const pendingOf = facts => pendingAlertOf(viewOfFacts(facts, []));
const pending = (alertSeq, lamp = 'green') => ({ alertSeq, lamp });

test('a session with no reminder, or only judged ones, has nothing pending', () => {
  assert.equal(pendingOf([]), null);
  assert.equal(pendingOf([inputAt(0), inputAt(1)]), null);
  assert.equal(pendingOf([alertAt(1), verdictAt(2, 1)]), null);
});

test('the newest reminder is pending until a verdict names it, with the lamp its own record states', () => {
  assert.deepEqual(pendingOf([alertAt(1)]), pending(1));
  assert.deepEqual(pendingOf([alertAt(1), verdictAt(2, 1), alertAt(5, { lap: 2, lamp: 'red' })]), pending(5, 'red'));
  assert.deepEqual(pendingOf([alertAt(1), alertAt(4, { lap: 4 }), inputAt(5)]), pending(4), 'a backlog is its newest reminder, whatever the count');
});

test('a verdict that names an older reminder, or a seq that is no reminder of the open epoch, consumes nothing', () => {
  assert.deepEqual(pendingOf([alertAt(1), alertAt(3, { lap: 2 }), verdictAt(4, 1)]), pending(3));
  assert.deepEqual(pendingOf([alertAt(1), verdictAt(4, 2)]), pending(1), 'a verdict of a seq that holds no reminder');
});

test('a reminder belongs to the epoch its own record states: one recorded after a boundary for the epoch that ended is not the open epoch\'s, and a judged reminder of the open epoch stays judged', () => {
  const late = [alertAt(1), boundaryAt(2), alertAt(3, { lap: 2 })];
  assert.equal(pendingOf(late), null, 'the late reminder of epoch 0 is no reminder of epoch 1');
  assert.deepEqual(pendingOf([...late, alertAt(4, { epoch: 1 })]), pending(4));
  assert.equal(pendingOf([...late, alertAt(4, { epoch: 1 }), verdictAt(5, 4)]), null);
  assert.deepEqual(pendingOf([...late, alertAt(4, { epoch: 1 }), verdictAt(5, 3)]), pending(4), 'a verdict of the late reminder is no verdict of the open one');
});

// ── The phase of a handoff ───────────────────────────────────────────────────────────────────────────────────

// The phase over the facts of a log and the surface `nodes`.
const phase = (facts, nodes = []) => phaseOf(viewOfFacts(facts, nodes));
const NONE = { phase: 'none', pauseSeq: null };
const JUDGED = { phase: 'judged', pauseSeq: null };
const ENTERED = { phase: 'entered', pauseSeq: null };
// The skeleton fetched at `callSeq` and answered at `answerSeq`, the call named `id`; a preparation likewise, ready with a token or not.
const skeleton = (callSeq, answerSeq, id = '1:1:k', options = {}) => exchangeAt(callSeq, answerSeq, TURN_SKELETON_TOOL, { toolUseId: id, ...options });
const READY = JSON.stringify({ status: 'ready', load_token: 'amber-falcon' });
const prepared = (callSeq, answerSeq, id = '1:2:p', content = READY) => exchangeAt(callSeq, answerSeq, PREPARE_HANDOFF_TOOL, { toolUseId: id, content });

test('no HANDOFF of a reminder of the open epoch is no handoff: no verdict, a CONTINUE, a reminder of the epoch that ended and a verdict that names no reminder', () => {
  assert.deepEqual(phase([alertAt(1)]), NONE);
  assert.deepEqual(phase([alertAt(1), verdictAt(2, 1)]), NONE);
  assert.deepEqual(phase([alertAt(1), boundaryAt(2), handoffAt(3, 1)]), NONE);
  assert.deepEqual(phase([handoffAt(2, 1)]), NONE);
});

test('the newest verdict of the open epoch decides: a HANDOFF with no entry is judged, and a later CONTINUE leaves none', () => {
  assert.deepEqual(phase([alertAt(1), handoffAt(2, 1)]), JUDGED);
  assert.deepEqual(phase([alertAt(1), verdictAt(2, 1), alertAt(3, { lap: 2 }), handoffAt(4, 3)]), JUDGED);
  assert.deepEqual(phase([alertAt(1), handoffAt(2, 1), alertAt(3, { lap: 2 })]), JUDGED, 'a newer reminder leaves the handoff standing');
  assert.deepEqual(phase([alertAt(1), handoffAt(2, 1), alertAt(3, { lap: 2 }), verdictAt(4, 3)]), NONE);
});

test('an entry behind the verdict on the surface is entered, a load payload behind it included; one the surface no longer holds ends the handoff, and one of an earlier verdict is none of it', () => {
  const log = [alertAt(1), handoffAt(2, 1), inputAt(3, 'entry')];
  assert.deepEqual(phase(log, [1, 3]), ENTERED);
  assert.deepEqual(phase([...log, inputAt(4, 'payload')], [1, 3, 4]), ENTERED, 'the payload is not read');
  assert.deepEqual(phase(log, [1, 2]), NONE, 'the entry a seal took off the surface');
  assert.deepEqual(phase([inputAt(1, 'entry'), alertAt(2), handoffAt(3, 2)], [1]), JUDGED, 'an entry of an earlier handoff');
});

test('the skeleton execution answered with success is the pause, from the execution\'s seq, whatever the verdict or the entry', () => {
  assert.deepEqual(phase(skeleton(5, 6)), { phase: 'paused', pauseSeq: 5 }, 'a manual handoff');
  const auto = [alertAt(1), handoffAt(2, 1), inputAt(3, 'entry'), ...skeleton(5, 6)];
  assert.deepEqual(phase(auto, [1, 3]), { phase: 'paused', pauseSeq: 5 }, 'behind an entry');
  assert.deepEqual(phase(auto, [1]), { phase: 'paused', pauseSeq: 5 }, 'an entry a seal took after the pause began');
  assert.deepEqual(phase([...auto, alertAt(7, { lap: 2 }), verdictAt(8, 7)], [1, 3]), { phase: 'paused', pauseSeq: 5 }, 'a later verdict');
  assert.deepEqual(phase([...skeleton(5, 6), ...skeleton(7, 8, '1:1:j')]), { phase: 'paused', pauseSeq: 5 }, 'a skeleton fetched again stays in the pause the first opened');
});

test('no pause without the pair: a call with no result, a failed result, a result of another call or another id, and a pair before the open epoch\'s boundary', () => {
  const [call, result, answer] = skeleton(5, 6);
  assert.deepEqual(phase([call]), NONE, 'a call still running');
  assert.deepEqual(phase(skeleton(5, 6, '1:1:k', { isError: true })), NONE, 'a failed result states no success');
  assert.deepEqual(phase([call, result, { ...answer, callSeqs: [4] }]), NONE, 'a result of another call seq');
  assert.deepEqual(phase([call, { ...result, toolUseId: '1:1:j' }, { ...answer, toolUseId: '1:1:j' }]), NONE, 'a result of another id');
  assert.deepEqual(phase([call, { ...result, toolUseId: '2:1:k' }, { ...answer, toolUseId: '2:1:k' }]), NONE, 'the id of another turn');
  assert.deepEqual(phase(prepared(5, 6, '1:1:k')), NONE, 'a call of another tool');
  assert.deepEqual(phase([...skeleton(5, 6), boundaryAt(7)]), NONE, 'the pause of an epoch that ended');
  assert.deepEqual(phase([boundaryAt(7), ...skeleton(5, 6), ...skeleton(8, 9, '1:1:j')]), { phase: 'paused', pauseSeq: 8 }, 'the open epoch\'s own pause');
});

test('a ready preparation answering its execution inside the pause is ready; one before the pause or with no execution of its own is not', () => {
  const pause = skeleton(5, 6);
  assert.deepEqual(phase([...pause, ...prepared(7, 8)]), { phase: 'ready', pauseSeq: 5 });
  assert.deepEqual(phase([...prepared(2, 3), ...pause]), { phase: 'paused', pauseSeq: 5 }, 'a ready handoff before the pause');
  assert.deepEqual(phase([...pause, ...prepared(7, 8).slice(1)]), { phase: 'paused', pauseSeq: 5 }, 'a ready reply no execution of the preparation answers');
  assert.deepEqual(phase([...pause, ...prepared(7, 8, '1:2:p', JSON.stringify({ status: 'ready' }))]), { phase: 'paused', pauseSeq: 5 }, 'a reply with no token');
  assert.deepEqual(phase(prepared(7, 8)), NONE, 'a ready handoff with no pause');
});

// The start of a handoff: the first node of the surface the handoff's process begins with. A node's input source is what the start reads of it, the proposal the assistant node that proposes the skeleton, which the start falls back to.
const start = (facts, nodes) => startOf(viewOfFacts(facts, nodes));
const load = seq => inputAt(seq, 'skill');
const gesture = seq => inputAt(seq, 'gesture');
const injected = seq => inputAt(seq, 'injection');
// The assistant message at `from` that proposes the skeleton, fetched and answered behind it.
const pauseAfter = from => [proposalAt(from, '1:9:k'), ...skeleton(from + 1, from + 2, '1:9:k')];

test('the start of an auto handoff is its entry on the surface, the pause that follows being the skeleton fetched and answered with success', () => {
  const log = [boundaryAt(1), inputAt(3, 'entry'), proposalAt(4, '1:1:k'), ...skeleton(5, 6)];
  assert.equal(start(log, [1, 3, 4, 6]), 3);
});

test('the start of a manual handoff is the node that loads the sw-handoff skill: the user\'s slash invocation or the assistant message of the model\'s skill call', () => {
  const slash = [boundaryAt(1), load(2), proposalAt(3, '1:1:k'), ...skeleton(4, 5)];
  assert.equal(start(slash, [1, 2, 3, 5]), 2, 'the slash invocation');
  const called = [boundaryAt(1), inputAt(2, 'skill-call'), proposalAt(3, '1:2:k'), ...skeleton(4, 5, '1:2:k')];
  assert.equal(start(called, [1, 2, 3, 5]), 2, 'the model\'s call, the assistant message that holds it and not its result');
});

test('the start is the first node of the process that the surface holds: a load before the entry, or an entry before the load, the earlier one on the surface', () => {
  const log = [boundaryAt(1), load(2), inputAt(3, 'entry'), proposalAt(4, '1:1:k'), ...skeleton(5, 6)];
  assert.equal(start(log, [1, 2, 3, 4, 6]), 2);
  assert.equal(start(log, [1, 3, 2, 4, 6]), 3, 'the surface\'s order decides, not the seq');
});

test('the start of a slash handoff is the user\'s own message that holds the gesture, the harness\'s injections beside it and the skill\'s instructions after it going with it', () => {
  const log = [boundaryAt(1), gesture(2), injected(3), load(4), injected(5), ...pauseAfter(6)];
  assert.equal(start(log, [1, 2, 3, 4, 5, 6, 8]), 2);
  const other = [boundaryAt(1), inputAt(2), injected(3), load(4), ...pauseAfter(5)];
  assert.equal(start(other, [1, 2, 3, 4, 5, 7]), 4, 'a user\'s message with no gesture is the work\'s, and the instructions alone begin the handoff');
  const apart = [boundaryAt(1), gesture(2), load(4), ...pauseAfter(5)];
  assert.equal(start(apart, [1, 2, 3, 4, 5, 7]), 4, 'a message of the work between them is no part of the gesture\'s message');
});

test('the start is of the attempt that got the pause: an earlier attempt joins only with no user message of the work between, and the work between two attempts stays ahead of the start', () => {
  const retried = [boundaryAt(1), gesture(2), load(3), inputAt(5), gesture(7), load(8), ...pauseAfter(9)];
  assert.equal(start(retried, [1, 2, 3, 4, 5, 6, 7, 8, 9, 11]), 7, 'a failed attempt, ordinary work and the attempt that succeeded');
  const loaded = [boundaryAt(1), inputAt(2, 'entry'), inputAt(3, 'skill-call'), ...pauseAfter(4)];
  assert.equal(start(loaded, [1, 2, 3, 4, 6]), 2, 'the entry and the model\'s load behind it are one attempt');
  const twice = [boundaryAt(1), gesture(2), load(3), gesture(5), load(6), ...pauseAfter(7)];
  assert.equal(start(twice, [1, 2, 3, 4, 5, 6, 7, 9]), 2, 'a message that is a beginning\'s own gesture does not part attempts');
});

test('a load the epoch does not own is no start: a load before the epoch\'s boundary and one after the pause began leave the node of the skeleton\'s own proposal as the start', () => {
  const pause = [proposalAt(4, '1:2:k'), ...skeleton(5, 6, '1:2:k')];
  assert.equal(start([load(1), boundaryAt(2), ...pause], [2, 1, 3, 4, 6]), 4, 'a load of the epoch that ended, kept on the surface by a checkpoint\'s tail');
  assert.equal(start([boundaryAt(1), ...pause, load(7)], [1, 3, 4, 6, 7]), 4, 'a load behind the pause');
});

test('a handoff in a session that was loaded starts as in any other: the load payload and its follow-up begin nothing, and the first handoff load or entry behind them does', () => {
  const loaded = [boundaryAt(1), inputAt(2, 'payload'), inputAt(3)];
  assert.equal(start([...loaded, ...pauseAfter(5)], [1, 2, 3, 4, 5, 7]), 5, 'work resumed at once leaves the skeleton\'s own proposal');
  assert.equal(start([...loaded, gesture(5), load(6), ...pauseAfter(7)], [1, 2, 3, 4, 5, 6, 7, 9]), 5, 'a slash handoff');
  assert.equal(start([...loaded, inputAt(5, 'entry'), ...pauseAfter(6)], [1, 2, 3, 4, 5, 6, 8]), 5, 'an auto handoff');
});

test('a handoff with no load or entry on the surface starts at the assistant message that proposed its skeleton, where the execution is no node by itself and its message stays with its result', () => {
  const log = [boundaryAt(1), proposalAt(3, '1:2:k'), ...skeleton(4, 5, '1:2:k')];
  assert.equal(start(log, [1, 2, 3, 5]), 3);
  assert.equal(start(log, [1, 2, 5]), null, 'a message the surface no longer holds is no start');
});

test('no start while no pause stands: an entry or a load on the surface with no skeleton answered with success, and a surface with none of them', () => {
  assert.equal(start([boundaryAt(1), inputAt(2, 'entry')], [1, 2]), null, 'an entered handoff');
  assert.equal(start([boundaryAt(1), load(2), proposalAt(3, '1:1:k'), skeleton(4, 5)[0]], [1, 2, 3]), null, 'a call with no result');
  assert.equal(start([boundaryAt(1)], [1, 2]), null);
});

test('the surface before a start is its nodes ahead of it in the surface\'s order, the whole surface for no start', () => {
  assert.deepEqual(nodesBefore([1, 5, 3, 7], 3), [1, 5]);
  assert.deepEqual(nodesBefore([1, 5, 3, 7], null), [1, 5, 3, 7]);
});

// ── The gate's ports ─────────────────────────────────────────────────────────────────────────────────────────

const kit = { errorChain: error => error.message };
const request = (signal, eligible = true) => ({ session: { id: 's-1', surface: { nodes: [] } }, signal, modelSelection: { provider: 'p', model: 'm' }, claimedMessages: [], eligible });
const VERDICT_BYTES = '{"v":1,"purpose":"handoff-gate","selection":{"provider":"p","model":"m"},"input":{"throughSeq":1,"headerSeq":null,"tail":{"role":"user","content":[]}},"stream":[],"endedAt":0,"gateVerdict":{"alertSeq":1,"decision":"HANDOFF"}}';

test('the gate asks nothing without the switch, a handoff view to read, a step that may ask or a due reminder: it answers null and sends no request', async () => {
  const facts = [alertAt(1)];
  const cases = [
    ['the switch off', { enabled: () => false }, true],
    ['no handoff view', { handoffView: () => null }, true],
    ['a step that may not ask, whose view is never read', { handoffView: () => { throw new Error('the view of a step that may not ask is read'); } }, false],
    ['a handoff under way', { handoffView: () => viewOfFacts([alertAt(1), handoffAt(2, 1), alertAt(3, { lap: 2 })], []) }, true],
  ];
  for (const [label, services, eligible] of cases) {
    const sent = [];
    const gate = createHandoffGate({
      enabled: () => true, handoffView: () => viewOfFacts(facts, []), auxCall: async (call) => { sent.push(call); throw new Error('no request'); }, kit, ...services,
    });
    assert.equal(await gate(request(new AbortController().signal, eligible)), null, label);
    assert.deepEqual(sent, [], label);
  }
});

// The gate over one pending reminder (seq 1, the `lap` and `lamp` its record states), its call entry a function of the request answering a call that finished; `recording` keeps what the gate wrote of the attempt, in order, and `log.facts` is what the gate reads its reminder from, which a call may change before its settlement; `unloadAfterDue` makes the view unreadable once the gate has read it for its request, as a projection unloaded while the call was out does.
function gateOf(call, { lap = 1, lamp = 'green', eventFacts = () => new Map(), recordFails = false, unloadAfterDue = false } = {}) {
  const written = [];
  const recording = {
    recordCall: (data) => {
      if (recordFails) throw new Error('the log refused the write');
      written.push(['call', data]);
      return 5;
    },
    end: end => { written.push(['end', end]); },
    failed: (error) => { written.push(['failed', error.message]); },
    committed: () => { written.push(['committed']); },
  };
  const answer = (text, extra) => ({
    chosen: { provider: 'p', model: 'm' }, input: { throughSeq: 1, headerSeq: null, tail: { role: 'user', content: [] } }, stream: [], endedAt: 0,
    text, finish: { reason: { kind: 'stop' } }, blocks: [], recording, ...extra,
  });
  const log = { facts: [alertAt(1, { lap, lamp })] };
  const sessionCall = async (sent, settle) => settle(await call(sent, answer, log), sent.signal);
  const gate = createHandoffGate({
    enabled: () => true,
    handoffView: () => {
      if (log.unloaded) throw new Error('the projection is unloaded');
      log.unloaded = unloadAfterDue;
      return viewOfFacts(log.facts, []);
    },
    auxCall: createAuxCall({ sessionCall, eventFacts, kit }),
    kit,
  });
  const callsOf = kind => written.filter(([each]) => each === kind).map(([, data]) => data);
  return { gate, written, callsOf, verdicts: () => callsOf('call').filter(data => data.gateVerdict !== undefined).map(data => data.gateVerdict) };
}

test('a call that finished with a decision is written as the verdict of the reminder before the attempt leaves the registry, and its decision goes back', async () => {
  const { gate, written, verdicts } = gateOf(async (_request, answer) => answer(' DO HANDOFF\n'));
  assert.deepEqual(await gate(request(new AbortController().signal)), { decision: 'HANDOFF' });
  assert.deepEqual(verdicts(), [{ alertSeq: 1, decision: 'HANDOFF' }]);
  assert.deepEqual(written.map(([kind]) => kind), ['call', 'committed']);
});

test('the verdict is the call record the log has always held: the bytes of the data the gate hands the attempt\'s recording', async () => {
  const { gate, callsOf } = gateOf(async (_request, answer) => answer('DO HANDOFF'));
  await gate(request(new AbortController().signal));
  assert.deepEqual(callsOf('call').map(data => JSON.stringify(data)), [VERDICT_BYTES]);
});

test('a host cancel that lands after the call finished, before the gate settles it, ends the call as cancelled with the host\'s own reason and writes no verdict', async () => {
  const host = new AbortController();
  const { gate, written, verdicts } = gateOf(async (_request, answer) => { host.abort(new Error('the user cancelled')); return answer('DO HANDOFF'); });
  await assert.rejects(gate(request(host.signal)), error => error === host.signal.reason);
  assert.deepEqual(verdicts(), []);
  assert.deepEqual(written.filter(([kind]) => kind === 'end').map(([, end]) => end.outcome), ['cancelled']);
});

test('the gate composes its call over the policy\'s tail and no cut, and passes the step signal and the claimed inputs to the call entry', async () => {
  const host = new AbortController();
  const sent = [];
  const { gate } = gateOf(async (call, answer) => { sent.push(call); return answer('DO NOT HANDOFF'); });
  await gate(request(host.signal));
  assert.equal(sent.length, 1);
  assert.equal(sent[0].signal, host.signal);
  assert.equal(sent[0].tailText, GATE_TAIL);
  assert.equal(sent[0].purpose, 'handoff-gate');
  assert.equal(sent[0].cut, null);
  assert.deepEqual(sent[0].selection, { provider: 'p', model: 'm' });
  assert.deepEqual(sent[0].claimedMessages, []);
});

test('a failed call ends the turn with its reason, its attempt closed as failed and no verdict written', async () => {
  const { gate, written, verdicts } = gateOf(async (_request, answer) => answer('DO HANDOFF', { finish: { reason: { kind: 'error' } } }));
  await assert.rejects(gate(request(new AbortController().signal)), /the handoff gate of session s-1 failed: the stream finished with error/);
  assert.deepEqual(verdicts(), []);
  assert.deepEqual(written.filter(([kind]) => kind === 'end').map(([, end]) => [end.outcome, end.reason]), [['failed', 'the stream finished with error']]);
});

test('a reply that decides nothing ends the turn, its attempt closed as failed and no verdict written', async () => {
  const { gate, written, verdicts } = gateOf(async (_request, answer) => answer('I would keep going'));
  await assert.rejects(gate(request(new AbortController().signal)), /the handoff gate of session s-1 failed: the reply is neither DO HANDOFF nor DO NOT HANDOFF/);
  assert.deepEqual(verdicts(), []);
  assert.deepEqual(written.filter(([kind]) => kind === 'end').map(([, end]) => end.outcome), ['failed']);
});

test('a reminder that is no longer pending when the reply is read ends the turn with no verdict written: the view is read again at the settlement', async () => {
  const { gate, written, verdicts } = gateOf(async (_request, answer, log) => { log.facts = [alertAt(1), verdictAt(2, 1)]; return answer('DO HANDOFF'); });
  await assert.rejects(gate(request(new AbortController().signal)), /the handoff gate of session s-1 failed: the reminder is no longer pending/);
  assert.deepEqual(verdicts(), []);
  assert.deepEqual(written.filter(([kind]) => kind === 'end').map(([, end]) => end.outcome), ['failed']);
});

test('a verdict the log refuses ends the turn, its attempt failed and never committed', async () => {
  const { gate, written } = gateOf(async (_request, answer) => answer('DO HANDOFF'), { recordFails: true });
  await assert.rejects(gate(request(new AbortController().signal)), /the handoff gate of session s-1 could not record its verdict: the log refused the write/);
  assert.deepEqual(written, [['failed', 'the log refused the write']]);
});

test('a call the port skipped asks nothing and leaves the reminder owed: the gate answers null, sends no request and writes nothing', async () => {
  const asked = [];
  const { gate, written } = gateOf(async (call, answer) => { asked.push(call); return answer('DO NOT HANDOFF'); }, { eventFacts: () => null });
  assert.equal(await gate(request(new AbortController().signal)), null);
  assert.deepEqual(written, []);
  assert.deepEqual(asked, []);
});

test('a view that cannot be read at the settlement hides nothing of how the call ended: a failed stream, a reply that decides nothing and a cancelled settlement are read first, each ending its attempt as it does with a readable view', async () => {
  const unloaded = { unloadAfterDue: true };
  const failed = gateOf(async (_request, answer) => answer('DO HANDOFF', { finish: { reason: { kind: 'error' } } }), unloaded);
  await assert.rejects(failed.gate(request(new AbortController().signal)), /the handoff gate of session s-1 failed: the stream finished with error/);
  assert.deepEqual(failed.written.filter(([kind]) => kind === 'end').map(([, end]) => [end.outcome, end.reason]), [['failed', 'the stream finished with error']]);
  const undecided = gateOf(async (_request, answer) => answer('I would keep going'), unloaded);
  await assert.rejects(undecided.gate(request(new AbortController().signal)), /the handoff gate of session s-1 failed: the reply is neither DO HANDOFF nor DO NOT HANDOFF/);
  assert.deepEqual(undecided.written.filter(([kind]) => kind === 'end').map(([, end]) => end.outcome), ['failed']);
  const host = new AbortController();
  const cancelled = gateOf(async (_request, answer) => { host.abort(new Error('the user cancelled')); return answer('DO HANDOFF'); }, unloaded);
  await assert.rejects(cancelled.gate(request(host.signal)), error => error === host.signal.reason);
  assert.deepEqual(cancelled.written.filter(([kind]) => kind === 'end').map(([, end]) => end.outcome), ['cancelled']);
});

test('a call the port skipped reads no view at its settlement either: the gate answers null and writes nothing', async () => {
  const { gate, written } = gateOf(async (_request, answer) => answer('DO HANDOFF'), { eventFacts: () => null, unloadAfterDue: true });
  assert.equal(await gate(request(new AbortController().signal)), null);
  assert.deepEqual(written, []);
});
