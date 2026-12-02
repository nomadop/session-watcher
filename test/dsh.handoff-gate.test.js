// The pure parts of the wallet reminders' gate (`dsh/src/handoff-gate.js`): the pending reminder read from the facts of a session's events, the tail the gate sends and the reply. The gate's request, record and effects run through the real loop (`dsh.auto-handoff-gate.integration.test.js`).
import test from 'node:test';
import assert from 'node:assert/strict';

import { advanceOf, createHandoffGate, GATE_TAIL, GATE_TAIL_STRICT, gateReplyOf, pendingAlertOf } from '../dsh/src/handoff-gate.js';

const none = { epoch: false, marker: null, summarized: false, scored: false, autoEntry: false, walletAlert: null, gateVerdict: null };
const alert = (epoch, lap, lamp = 'green') => ({ ...none, walletAlert: { epoch, lap, lamp } });
const verdict = (alertSeq, decision = 'CONTINUE') => ({ ...none, gateVerdict: { alertSeq, decision } });
const handoff = alertSeq => verdict(alertSeq, 'HANDOFF');
const summarized = { ...none, summarized: true };
const scored = { ...none, scored: true };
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

// ── The handoff a verdict started ────────────────────────────────────────────────────────────────────────────

// The advance over the index `entries` and the surface `nodes`.
const advance = (entries, nodes = []) => advanceOf(indexOf(entries), nodes);

test('only a HANDOFF verdict of a reminder of the open epoch starts a handoff, which stands as the verdict\'s own seq and the reminder it names', () => {
  assert.equal(advance([[1, alert(0, 1)]]), null, 'a reminder with no verdict');
  assert.equal(advance([[1, alert(0, 1)], [2, verdict(1)]]), null, 'a CONTINUE');
  assert.deepEqual(advance([[1, alert(0, 1)], [2, handoff(1)]]), { alertSeq: 1, verdictSeq: 2, scored: false, summarized: false, injected: false });
  assert.equal(advance([[1, alert(0, 1)], [2, boundary], [3, handoff(1)]]), null, 'a reminder of the epoch that ended');
  assert.equal(advance([[2, handoff(1)]]), null, 'a verdict that names no reminder');
});

test('the newest verdict of the open epoch decides, whatever the order of the index, and a reminder newer than the verdict leaves the handoff standing', () => {
  assert.equal(advance([[1, alert(0, 1)], [2, handoff(1)], [3, alert(0, 2)], [4, verdict(3)]]), null, 'a later CONTINUE');
  assert.deepEqual(advance([[1, alert(0, 1)], [2, verdict(1)], [3, alert(0, 2)], [4, handoff(3)]]), { alertSeq: 3, verdictSeq: 4, scored: false, summarized: false, injected: false });
  assert.deepEqual(advance([[4, handoff(3)], [3, alert(0, 2)], [2, verdict(1)], [1, alert(0, 1)]]), { alertSeq: 3, verdictSeq: 4, scored: false, summarized: false, injected: false });
  assert.deepEqual(advance([[1, alert(0, 1)], [2, handoff(1)], [3, alert(0, 2)]]), { alertSeq: 1, verdictSeq: 2, scored: false, summarized: false, injected: false }, 'the newer reminder is pending but the handoff stands');
});

test('a summary counts only behind the verdict: one before it is another handoff\'s', () => {
  assert.equal(advance([[1, summarized], [2, alert(0, 1)], [3, handoff(2)]]).summarized, false);
  assert.equal(advance([[1, alert(0, 1)], [2, handoff(1)], [3, summarized]]).summarized, true);
});

test('a calibration counts only behind the verdict: one before it is the ordinary one\'s, and it stands apart from the summary', () => {
  assert.equal(advance([[1, scored], [2, alert(0, 1)], [3, handoff(2)]]).scored, false, 'a calibration before the verdict');
  assert.equal(advance([[1, alert(0, 1)], [2, handoff(1)]]).scored, false, 'no calibration');
  assert.equal(advance([[1, alert(0, 1)], [2, handoff(1)], [3, scored]]).scored, true);
  assert.deepEqual(advance([[1, alert(0, 1)], [2, handoff(1)], [3, scored], [4, summarized]]), { alertSeq: 1, verdictSeq: 2, scored: true, summarized: true, injected: false });
  assert.equal(advance([[3, scored], [2, handoff(1)], [1, alert(0, 1)]]).scored, true, 'whatever the order of the index');
});

test('the entry counts when it is on the surface behind the verdict, and a handoff whose entry a payload follows is over', () => {
  const entries = [[1, alert(0, 1)], [2, handoff(1)], [3, summarized], [4, entry]];
  assert.equal(advance(entries, [1, 3, 4]).injected, true);
  assert.equal(advance([[1, entry], [2, alert(0, 1)], [3, handoff(2)]], [1]).injected, false, 'an entry of an earlier handoff is none of this one');
  assert.equal(advance([...entries, [5, payload]], [1, 4, 5]), null, 'a load payload behind the entry');
  assert.equal(advance([...entries, [5, payload]], [1, 5, 4])?.injected, true, 'a payload before the entry');
});

test('an entry the verdict\'s handoff added and the surface no longer holds is lost, and the handoff is over: it is not added a second time', () => {
  const entries = [[1, alert(0, 1)], [2, handoff(1)], [3, summarized], [4, entry]];
  assert.equal(advance(entries, [1, 2, 3]), null, 'an entry that is not on the surface');
  assert.equal(advance([...entries, [5, carrier]], [1, 5]), null, 'the entry a later seal took out of the surface');
  assert.equal(advance([...entries, [5, carrier]], [4, 5])?.injected, true, 'an entry a later seal left standing');
  assert.equal(advance([[4, entry], [3, summarized], [2, handoff(1)], [1, alert(0, 1)]], [1, 2, 3]), null, 'whatever the order of the index');
});

test('a seal behind the verdict, whichever pre-step made it, ends no handoff: the summary and the entry it holds stand as they are, and a seal before the verdict is none of it', () => {
  const verdictOf = [[1, alert(0, 1)], [2, handoff(1)]];
  assert.deepEqual(advance([...verdictOf, [3, carrier]]), { alertSeq: 1, verdictSeq: 2, scored: false, summarized: false, injected: false });
  assert.deepEqual(advance([...verdictOf, [3, summarized], [4, carrier]]), { alertSeq: 1, verdictSeq: 2, scored: false, summarized: true, injected: false }, 'with its summary taken');
  assert.deepEqual(advance([...verdictOf, [3, carrier], [4, summarized], [5, carrier]]), { alertSeq: 1, verdictSeq: 2, scored: false, summarized: true, injected: false }, 'a summary behind a seal counts, and so does a second seal');
  assert.deepEqual(advance([[5, carrier], [4, summarized], [3, carrier], [2, handoff(1)], [1, alert(0, 1)]]), { alertSeq: 1, verdictSeq: 2, scored: false, summarized: true, injected: false }, 'whatever the order of the index');
  assert.deepEqual(advance([[1, carrier], [2, alert(0, 1)], [3, handoff(2)]]), { alertSeq: 2, verdictSeq: 3, scored: false, summarized: false, injected: false }, 'a seal before the verdict');
});

test('a handoff stands while the gate asks nothing for another reminder: the gate answers null and sends no request', async () => {
  const sent = [];
  const gate = createHandoffGate({
    enabled: () => true,
    eventFacts: () => indexOf([[1, alert(0, 1)], [2, handoff(1)], [3, alert(0, 2)]]),
    sessionCall: async (call) => { sent.push(call); throw new Error('no request'); },
    kit: { errorChain: error => error.message },
  });
  assert.equal(await gate(request(new AbortController().signal)), null);
  assert.deepEqual(sent, []);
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
