// The shared rules of the wallet reminders' gate (`lib/auto-handoff/gate.js`): when it is due and with which tail, what a reply decides and the verdict it is recorded as, and what each of the three results of an auxiliary call comes to. The gate's request, record and effects over a host run through the real loop (`dsh.auto-handoff-gate.integration.test.js`); its wiring to the DSH port is `dsh.handoff-gate.test.js`.
import test from 'node:test';
import assert from 'node:assert/strict';

import { GATE_TAIL, GATE_TAIL_STRICT, gateDue, gateOutcomeOf, gateReplyOf, gateSettle } from '../lib/auto-handoff/gate.js';
import { isRecord } from '../lib/auto-handoff/record.js';
import { TURN_SKELETON_TOOL } from '../lib/member-rows.js';
import { alertAt, boundaryAt, exchangeAt, inputAt, verdictAt, viewOfFacts } from './helpers/handoff-scenarios.js';

const handoffAt = (seq, alertSeq) => verdictAt(seq, alertSeq, 'HANDOFF');
const alert = (alertSeq, lamp = 'green') => ({ alertSeq, lamp });
const due = (facts, { nodes = [], eligible = true } = {}) => gateDue(viewOfFacts(facts, nodes), eligible);

test('only the one word is a reply, whatever white space surrounds it', () => {
  assert.equal(gateReplyOf('DO NOT HANDOFF'), 'CONTINUE');
  assert.equal(gateReplyOf('  DO HANDOFF\n'), 'HANDOFF');
  for (const text of ['CONTINUE', 'HANDOFF', 'do not handoff', 'DO HANDOFF.', 'DO  HANDOFF', '```\nDO HANDOFF\n```', '', undefined]) assert.equal(gateReplyOf(text), undefined, String(text));
});

test('a reminder reached in the white or green zone is asked with the tail it always was, and the strict tail replaces only its condition', () => {
  assert.equal(GATE_TAIL, `Handoff checkpoint. Do not continue the work and call no tool. Reply DO NOT HANDOFF if the end of the line of work the user's requests ask of this conversation is in view: the stage at hand is its last, as the user, a plan or a brief says, and only its closing steps are left, such as a verification, a result still awaited or the final report. Otherwise reply DO HANDOFF, and nothing else.`);
  assert.equal(GATE_TAIL_STRICT, `Handoff checkpoint. Do not continue the work and call no tool. Reply DO NOT HANDOFF if the line of work the user's requests ask of this conversation is done: all that is left is to report what it has established. Work whose verification, review or other result is still awaited is not done. Otherwise reply DO HANDOFF, and nothing else.`);
});

test('the gate is due for the newest reminder owed a verdict, with the tail of the lamp zone its own record states, whatever its lap', () => {
  const cases = [
    [{ lap: 1, lamp: 'white' }, GATE_TAIL], [{ lap: 1, lamp: 'green' }, GATE_TAIL], [{ lap: 3, lamp: 'green' }, GATE_TAIL],
    [{ lap: 1, lamp: 'amber' }, GATE_TAIL_STRICT], [{ lap: 2, lamp: 'amber' }, GATE_TAIL_STRICT], [{ lap: 1, lamp: 'red' }, GATE_TAIL_STRICT], [{ lap: 4, lamp: 'red' }, GATE_TAIL_STRICT],
  ];
  for (const [reading, tail] of cases) assert.deepEqual(due([alertAt(1, reading)]), { alert: alert(1, reading.lamp), tail }, `lap ${reading.lap}, ${reading.lamp}`);
  assert.deepEqual(due([alertAt(1), verdictAt(2, 1), alertAt(5, { lap: 2, lamp: 'red' })]), { alert: alert(5, 'red'), tail: GATE_TAIL_STRICT }, 'the newest reminder, with its own lamp');
});

test('the gate asks nothing without a reminder owed a verdict, or at a step that has no right to ask', () => {
  assert.equal(due([]), null, 'no reminder');
  assert.equal(due([alertAt(1), verdictAt(2, 1)]), null, 'a judged reminder');
  assert.equal(due([alertAt(1), boundaryAt(2)]), null, 'a reminder of the epoch that ended');
  assert.equal(due([alertAt(1)], { eligible: false }), null, 'a step that is not eligible');
  assert.notEqual(due([alertAt(1)], { eligible: true }), null);
});

test('the gate asks nothing while a handoff is under way: judged, entered or paused, whatever reminder a newer lap fired', () => {
  for (const [label, facts, nodes] of [
    ['judged', [alertAt(1), handoffAt(2, 1), alertAt(3, { lap: 2 })], []],
    ['entered', [alertAt(1), handoffAt(2, 1), inputAt(3, 'entry'), alertAt(4, { lap: 2 })], [3]],
    ['paused', [...exchangeAt(5, 6, TURN_SKELETON_TOOL, { toolUseId: '1:1:k' }), alertAt(7)], []],
  ]) assert.equal(due(facts, { nodes }), null, label);
});

const VIEW = viewOfFacts([alertAt(1)], []);
const verdictOf = (alertSeq, decision) => ({ decision, record: { name: 'call', v: 1, data: { purpose: 'handoff-gate', gateVerdict: { alertSeq, decision } } } });

test('a reply that decides is the verdict of the reminder it answered, as the call record states it', () => {
  assert.deepEqual(gateSettle(() => VIEW, alert(1), 'DO NOT HANDOFF'), verdictOf(1, 'CONTINUE'));
  assert.deepEqual(gateSettle(() => VIEW, alert(1), ' DO HANDOFF\n'), verdictOf(1, 'HANDOFF'));
  assert.equal(isRecord(gateSettle(() => VIEW, alert(1), 'DO HANDOFF').record), true);
});

test('a reply that decides nothing is a failure, whatever the log has become', () => {
  const failure = { failure: 'the reply is neither DO HANDOFF nor DO NOT HANDOFF' };
  assert.deepEqual(gateSettle(() => VIEW, alert(1), 'Maybe.'), failure);
  assert.deepEqual(gateSettle(() => VIEW, alert(1), undefined), failure);
  assert.deepEqual(gateSettle(() => null, alert(1), 'Maybe.'), failure, 'the reply is read before the log');
});

test('a reply is settled only for the reminder still owed: one the log no longer holds, one judged meanwhile, one of an epoch that ended and one a newer reminder replaced are a failure', () => {
  const stale = { failure: 'the reminder is no longer pending' };
  assert.deepEqual(gateSettle(() => null, alert(1), 'DO HANDOFF'), stale, 'no view to read');
  assert.deepEqual(gateSettle(() => viewOfFacts([alertAt(1), verdictAt(2, 1)], []), alert(1), 'DO HANDOFF'), stale, 'the reminder has its verdict');
  assert.deepEqual(gateSettle(() => viewOfFacts([alertAt(1), boundaryAt(2)], []), alert(1), 'DO HANDOFF'), stale, 'the epoch ended');
  assert.deepEqual(gateSettle(() => viewOfFacts([alertAt(1), alertAt(3, { lap: 2 })], []), alert(1), 'DO HANDOFF'), stale, 'a newer reminder is the one owed');
  assert.deepEqual(gateSettle(() => viewOfFacts([alertAt(1), alertAt(3, { lap: 2 })], []), alert(3), 'DO HANDOFF'), verdictOf(3, 'HANDOFF'));
});

test('the three results of an auxiliary call: an answer is settled, a failure ends the step with its reason, and a call the port skipped asks nothing and leaves the reminder owed', () => {
  const usage = { input: 1 };
  assert.deepEqual(gateOutcomeOf(() => VIEW, alert(1), { kind: 'answered', text: 'DO HANDOFF', usage }), { kind: 'verdict', ...verdictOf(1, 'HANDOFF') });
  assert.deepEqual(gateOutcomeOf(() => VIEW, alert(1), { kind: 'failed', reason: 'the stream threw: boom' }), { kind: 'abort', failure: 'the stream threw: boom', cancelled: false });
  assert.deepEqual(gateOutcomeOf(() => VIEW, alert(1), { kind: 'failed', reason: 'user', usage, cancelled: true }), { kind: 'abort', failure: 'user', cancelled: true });
  assert.deepEqual(gateOutcomeOf(() => VIEW, alert(1), { kind: 'skipped', reason: 'nothing to fork' }), { kind: 'skip' });
});

test('an answer that cannot be settled is a failure and no verdict: an invalid reply and a reminder no longer owed', () => {
  assert.deepEqual(gateOutcomeOf(() => VIEW, alert(1), { kind: 'answered', text: 'Maybe.', usage: null }), { kind: 'abort', failure: 'the reply is neither DO HANDOFF nor DO NOT HANDOFF', cancelled: false });
  assert.deepEqual(gateOutcomeOf(() => null, alert(1), { kind: 'answered', text: 'DO HANDOFF', usage: null }), { kind: 'abort', failure: 'the reminder is no longer pending', cancelled: false });
});

test('a skipped call leaves the reminder owed to the next step: the same view asks again', () => {
  const facts = [alertAt(1)];
  assert.equal(gateOutcomeOf(() => viewOfFacts(facts, []), alert(1), { kind: 'skipped', reason: 'x' }).kind, 'skip');
  assert.deepEqual(due(facts), { alert: alert(1), tail: GATE_TAIL });
});

test('the view is read for a reply that decides and for no other result: a call that did not answer and a reply that decides nothing leave it unread', () => {
  const unread = () => assert.fail('the view was read');
  assert.equal(gateSettle(unread, alert(1), 'Maybe.').failure, 'the reply is neither DO HANDOFF nor DO NOT HANDOFF');
  assert.equal(gateOutcomeOf(unread, alert(1), { kind: 'answered', text: 'Maybe.', usage: null }).kind, 'abort');
  assert.equal(gateOutcomeOf(unread, alert(1), { kind: 'failed', reason: 'the stream threw: boom' }).kind, 'abort');
  assert.equal(gateOutcomeOf(unread, alert(1), { kind: 'skipped', reason: 'x' }).kind, 'skip');
  let reads = 0;
  gateOutcomeOf(() => { reads += 1; return VIEW; }, alert(1), { kind: 'answered', text: 'DO HANDOFF', usage: null });
  assert.equal(reads, 1, 'the one read of a reply that decides');
});
