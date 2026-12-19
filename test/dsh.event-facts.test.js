// The semantic facts of DSH events (`lib/harness/dsh/event-facts.js`): what one event gives the seal's trigger and slots, and the originals a log's pruner replacements stand for.
import test from 'node:test';
import assert from 'node:assert/strict';

import { epochStartOf, eventFactOf, eventFactsOf, PREPARE_HANDOFF_TOOL, TURN_SKELETON_TOOL } from '../lib/harness/dsh/event-facts.js';
import { createTools } from '../dsh/src/tools.js';
import { AUTO_HANDOFF_KIND } from '../lib/harness/dsh/auto-entry.js';
import {
  userMessage, assistantMessage, toolResult, loadMessage, compactCheckpoint, innerSealCarrier, systemMessage, turnStart,
  attempt, toolCall, sessionLog, stepStart, stepEnd, unknownEvent, compactionPrune, prunedResult, requestHeader, innerEnd, innerCall, ignorableEvent,
} from './helpers/dsh-events.js';

// The facts of an event that is none of the kinds a fact names, with `rest` set; `owner` is the event's own turn and step.
const fact = (event, rest = {}) => ({
  system: false, header: false, marker: null, epoch: false, step: null, owner: { turn: event.data?.turn, step: event.data?.step }, assistant: false, answer: false, skeletonCall: null, summarized: false, walletAlert: null, gateVerdict: null, autoEntry: false, handoffLoad: false, userInput: event.type === 'user/message' && event.data?.source?.kind === 'user', handoffGesture: false, injection: event.type === 'user/message' && event.data?.source?.kind !== 'user', prepareCall: null, ready: null, succeeded: null, pruned: null, ...rest,
});
const factOf = (event, rest) => [eventFactOf(event), fact(event, rest)];

test('eventFactOf names the system head, the request header and the carrier and checkpoint markers', () => {
  for (const event of [userMessage({ text: 'hello' }), toolResult({ callId: 'c1', text: 'ok' })]) assert.deepEqual(...factOf(event));
  assert.deepEqual(...factOf(systemMessage(), { system: true }));
  assert.deepEqual(...factOf(requestHeader(), { header: true }));
  assert.deepEqual(...factOf(compactCheckpoint({ startSeq: 1, endSeq: 2 }), { marker: 'checkpoint', epoch: true }));
  assert.deepEqual(...factOf(innerSealCarrier({ sourceEventSeqs: [1, 2] }), { marker: 'carrier' }));
});

test('a marker holds of a user/message alone: another event whose message carries a marker\'s source is none', () => {
  const carrier = innerSealCarrier({ sourceEventSeqs: [1] });
  const checkpoint = compactCheckpoint({ startSeq: 1, endSeq: 2 });
  const payload = loadMessage({ calls: [call('load_handoff')] });
  for (const source of [carrier, checkpoint, payload].map(event => event.data.source)) {
    const reply = assistantMessage({ text: 'done' });
    const result = toolResult({ callId: 'c1', text: 'ok' });
    assert.equal(eventFactOf({ ...reply, data: { ...reply.data, message: { ...reply.data.message, source } } }).marker, null);
    assert.equal(eventFactOf({ ...result, data: { ...result.data, message: { ...result.data.message, source } } }).marker, null);
    assert.equal(eventFactOf({ type: 'developer/message', seq: 9, time: 0, data: { role: 'developer', content: [], source } }).marker, null);
  }
});

function call(name, id = `sw-load-${name}`) {
  return { id, name, arguments: '{}', text: `${name} result` };
}
const withSource = (event, source) => ({ ...event, data: { ...event.data, source } });

test('a load message is a payload marker when its first call is the delivery, and a read message is none whatever the kind', () => {
  const payload = loadMessage({ calls: [call('load_handoff')] });
  const read = loadMessage({ calls: [call('read')] });
  assert.deepEqual(...factOf(payload, { marker: 'payload' }));
  assert.deepEqual(...factOf(read), 'a read message carries the load kind and is no marker');
  // `isLoadPayload` reads the first call: a pre-split message holding the delivery then a read is still the payload, and a delivery that is not the first call is not.
  assert.equal(eventFactOf(loadMessage({ calls: [call('load_handoff'), call('read')] })).marker, 'payload');
  assert.equal(eventFactOf(loadMessage({ calls: [call('read'), call('load_handoff')] })).marker, null);
  assert.equal(eventFactOf(withSource(payload, { kind: 'session-watcher-load' })).marker, null, 'no calls, no delivery');
  assert.equal(eventFactOf(withSource(payload, { ...payload.data.source, kind: 'user' })).marker, null, 'the delivery call outside the load kind');
});

test('only a non-empty assistant/message is a step, named by its turn and step; an attempt, an empty message and other events are not', () => {
  assert.deepEqual(...factOf(assistantMessage({ text: 'done', turn: 2, step: 3 }), { assistant: true, answer: true, step: { turn: 2, step: 3 } }));
  const calling = eventFactOf(assistantMessage({ toolCalls: [{ id: 'c1', name: 'read' }], turn: 5, step: 1 }));
  assert.deepEqual(calling.step, { turn: 5, step: 1 }, 'a message holding only a tool call is a step');
  const cut = eventFactOf(assistantMessage({ text: 'partial', interrupted: true, turn: 1, step: 4 }));
  assert.deepEqual(cut.step, { turn: 1, step: 4 }, 'an interrupted response keeps its prefix and is a step');
  const empty = eventFactOf(assistantMessage({ turn: 1, step: 2 }));
  assert.equal(empty.step, null, 'a message with no block is no step');
  assert.equal(empty.assistant, true, 'an empty message is still an assistant message');
  assert.deepEqual(...factOf(attempt({ turn: 1, step: 2 })), 'a failed attempt appended no message');
  assert.equal(eventFactOf(toolResult({ callId: 'c1', text: 'ok', turn: 1, step: 2 })).step, null, 'a tool result is no step of its own');
});

test('an assistant/message is an answer when its content holds a text block and no tool-call block: a reasoning block beside the text does not matter, a call beside it or no text does, and no other event is one', () => {
  const answerOf = event => eventFactOf(event).answer;
  const withContent = (content) => {
    const event = assistantMessage({ text: 'x' });
    return { ...event, data: { ...event.data, message: { ...event.data.message, content } } };
  };
  assert.equal(answerOf(assistantMessage({ text: 'done' })), true, 'text alone');
  assert.equal(answerOf(assistantMessage({ text: 'reading it', toolCalls: [{ id: 'c1', name: 'read' }] })), false, 'text beside a call');
  assert.equal(answerOf(withContent([{ type: 'reasoning', text: 'thinking' }, { type: 'text', text: 'done' }])), true, 'reasoning then text');
  assert.equal(answerOf(withContent([{ type: 'reasoning', text: 'thinking' }, { type: 'tool-call', id: 'c1', name: 'read', arguments: '{}' }])), false, 'reasoning and a call');
  assert.equal(answerOf(withContent([{ type: 'reasoning', text: 'thinking' }])), false, 'reasoning alone');
  assert.equal(answerOf(assistantMessage({ toolCalls: [{ id: 'c1', name: 'read' }] })), false, 'a call alone');
  assert.equal(answerOf(assistantMessage()), false, 'an empty message');
  assert.equal(answerOf(assistantMessage({ text: 'cut', interrupted: true })), true, 'an interrupted reply keeps its text and stands as the answer given');
  assert.equal(answerOf(withContent('done')), false, 'a content that is no list');
  assert.equal(answerOf(withContent([null, 3])), false, 'blocks that are no objects');
  for (const event of [userMessage({ text: 'done' }), toolResult({ callId: 'c1', text: 'done' }), systemMessage()]) assert.equal(answerOf(event), false);
});

test('the owner of an event is the turn and step its data names, whether or not it completes a step', () => {
  assert.deepEqual(eventFactOf(toolResult({ callId: 'c1', text: 'ok', turn: 3, step: 2 })).owner, { turn: 3, step: 2 });
  assert.deepEqual(eventFactOf(systemMessage({ turn: 2, step: 5 })).owner, { turn: 2, step: 5 });
  assert.deepEqual(eventFactOf(assistantMessage({ turn: 4, step: 1 })).owner, { turn: 4, step: 1 }, 'an empty message too');
  assert.deepEqual(eventFactOf(userMessage({ text: 'hello' })).owner, { turn: undefined, step: undefined }, 'a user message names none');
});

test('eventFactOf names the call a pruner replacement answers and no other event is one', () => {
  const original = toolResult({ callId: 'c1', text: 'a long result', turn: 3, step: 2 });
  assert.deepEqual(eventFactOf(prunedResult(original)).pruned, { turn: 3, step: 2, callId: 'c1' });
  assert.equal(eventFactOf(original).pruned, null, 'the result it replaces is an ordinary one');
  assert.equal(eventFactOf(assistantMessage({ text: 'done' })).pruned, null);
  assert.deepEqual(eventFactOf({ ...prunedResult(original), data: {} }).pruned, { turn: undefined, step: undefined, callId: undefined }, 'a malformed replacement is still one and names nothing');
});

test('only a logged tool/call naming get_turn_skeleton is a skeleton call, its call id the fact', () => {
  assert.deepEqual(...factOf(toolCall({ callId: 'c-skel', name: TURN_SKELETON_TOOL, turn: 2, step: 1 }), { skeletonCall: 'c-skel' }));
  assert.equal(eventFactOf(toolCall({ callId: 'c1', name: 'submit_turn_notes' })).skeletonCall, null, 'another tool');
  assert.equal(eventFactOf(assistantMessage({ toolCalls: [{ id: 'c-skel', name: TURN_SKELETON_TOOL }] })).skeletonCall, null, 'the model\'s request is no logged call');
  assert.equal(eventFactOf({ ...toolCall({ callId: 'c-skel', name: TURN_SKELETON_TOOL }), data: { name: TURN_SKELETON_TOOL } }).skeletonCall, null, 'a call with no id');
  assert.equal(eventFactOf(userMessage({ text: 'get_turn_skeleton' })).skeletonCall, null);
});

test('a tool/result that succeeded states the call id it names and the call seqs it cites; an error, a pruner\'s replacement and a result that cites nothing state none', () => {
  const cited = (result, seqs = [4]) => ({ ...result, sourceEventSeqs: seqs });
  assert.deepEqual(...factOf(cited(toolResult({ callId: 'c1', text: 'ok', turn: 2, step: 1 })), { succeeded: { callId: 'c1', callSeqs: [4] } }));
  assert.equal(eventFactOf(cited(toolResult({ callId: 'c1', text: 'Error: no', isError: true }))).succeeded, null, 'a result marked as an error');
  assert.equal(eventFactOf(toolResult({ callId: 'c1', text: 'ok' })).succeeded, null, 'a result that cites no call');
  const original = cited(toolResult({ callId: 'c1', text: 'a long result' }));
  assert.equal(eventFactOf({ ...prunedResult(original), sourceEventSeqs: [original.seq] }).succeeded, null, 'a pruner\'s replacement cites the result it replaces');
  assert.equal(eventFactOf({ ...cited(toolResult({ callId: 'c1', text: 'ok' })), data: {} }).succeeded, null, 'a result with no message');
  assert.equal(eventFactOf(cited(assistantMessage({ text: 'ok' }))).succeeded, null, 'another event type');
});

test('a malformed assistant/message gives the facts of an event with no step and no call, and throws nothing', () => {
  const messageWith = content => ({ role: 'assistant', content, source: { kind: 'model' } });
  const absent = { type: 'assistant/message', seq: 4, time: 0, data: { turn: 1, step: 1 } };
  const text = { type: 'assistant/message', seq: 5, time: 0, data: { turn: 1, step: 1, message: messageWith('text') } };
  const hollow = { type: 'assistant/message', seq: 6, time: 0, data: { turn: 1, step: 1, message: messageWith([null, 3]) } };

  for (const event of [absent, text]) assert.deepEqual(...factOf(event, { assistant: true }));
    assert.deepEqual(eventFactOf({ type: 'user/message', seq: 7, time: 0 }).marker, null, 'an event with no data is no marker');
});

test('only a replacing compact checkpoint opens a Context Epoch: an inner-seal carrier, a checkpoint that appends and a malformed replacement do not', () => {
  const checkpoint = compactCheckpoint({ startSeq: 1, endSeq: 2 });
  assert.equal(eventFactOf(checkpoint).epoch, true);
  assert.equal(eventFactOf(innerSealCarrier({ sourceEventSeqs: [1, 2] })).epoch, false);
  assert.equal(eventFactOf({ ...checkpoint, surfaceOp: 'append' }).epoch, false, 'an append replaces nothing');
  assert.equal(eventFactOf({ ...checkpoint, time: undefined }).epoch, false, 'the reducer states no boundary for a malformed envelope');
  assert.equal(eventFactOf(userMessage({ text: 'hello' })).epoch, false);
});

test('the Epoch start of a frozen log is the seq of its latest true boundary: none where no checkpoint replaces, and a checkpoint that appends is skipped', () => {
  const [head, ask, first, second, tail] = sessionLog([
    systemMessage(), userMessage({ text: 'task' }), compactCheckpoint({ startSeq: 1, endSeq: 1 }), compactCheckpoint({ startSeq: 1, endSeq: 2 }), userMessage({ text: 'next' }),
  ]);
  const appending = { ...second, surfaceOp: 'append' };
  const startOf = events => epochStartOf(events, eventFactsOf(events));

  assert.equal(startOf([head, ask, tail]), null, 'no boundary');
  assert.equal(startOf([head, ask, first, tail]), first.seq);
  assert.equal(startOf([head, ask, first, second, tail]), second.seq, 'the latest boundary');
  assert.equal(startOf([head, ask, first, appending, tail]), first.seq, 'a checkpoint that appends replaces nothing and opens no Epoch');
  assert.equal(startOf([head, ask, appending, tail]), null);
});

test('only an inner-end record of a summarized attempt that reads as one is summarized: another outcome, another record, another event type and a malformed summary are not', () => {
  const slots = [{ seqs: [3], text: 'user: fix it' }];
  const summarized = innerEnd({ attempt: 7, outcome: 'summarized', reason: '', slots, verbatimSeqs: [3] });
  assert.deepEqual(...factOf(summarized, { summarized: true }));
  assert.equal(eventFactOf(innerEnd({ attempt: 7, outcome: 'failed', reason: 'no' })).summarized, false, 'a failure');
  assert.equal(eventFactOf(innerEnd({ attempt: 7, outcome: 'cancelled', reason: 'user' })).summarized, false, 'a cancel');
  assert.equal(eventFactOf({ ...summarized, type: 'plugin:session-watcher/inner-call' }).summarized, false, 'another record');
  assert.equal(eventFactOf({ ...summarized, type: 'user/message' }).summarized, false, 'a message');
  assert.equal(eventFactOf(ignorableEvent({ type: summarized.type, data: { ...summarized.data, slots: [null] } })).summarized, false, 'a summary that is no list of slots');
  assert.equal(eventFactOf({ ...summarized, data: undefined }).summarized, false, 'no data');
});

test('only a wallet-alert record whose data reads as a reminder states its epoch, lap and lamp: another record, another event type and malformed readings state none', () => {
  const readings = { v: 1, epoch: 2, lap: 3, lamp: 'amber', L: 1, bDefault: 1, u: 1, br: 1 };
  const alert = ignorableEvent({ type: 'plugin:session-watcher/wallet-alert', data: readings });
  assert.deepEqual(...factOf(alert, { walletAlert: { epoch: 2, lap: 3, lamp: 'amber' } }));
  assert.equal(eventFactOf({ ...alert, type: 'plugin:session-watcher/inner-call' }).walletAlert, null, 'another record');
  assert.equal(eventFactOf({ ...alert, type: 'user/message' }).walletAlert, null, 'a message');
  for (const [label, data] of [['another version', { ...readings, v: 2 }], ['a lap of none', { ...readings, lap: 0 }], ['an epoch that is no index', { ...readings, epoch: -1 }], ['a lamp that is none', { ...readings, lamp: 'blue' }], ['a reading that is no number', { ...readings, br: 'high' }], ['no data', undefined]]) {
    assert.equal(eventFactOf({ ...alert, data }).walletAlert, null, label);
  }
});

test('only a call record of the gate that carries a verdict of its shape states one: a call of another purpose that carries the member, another decision and another record state none', () => {
  const verdict = { alertSeq: 7, decision: 'HANDOFF' };
  const gate = innerCall({ purpose: 'handoff-gate', gateVerdict: verdict });
  assert.deepEqual(...factOf(gate, { gateVerdict: verdict }));
  assert.equal(eventFactOf(innerCall({ purpose: 'handoff-gate' })).gateVerdict, null, 'a gate call that decided nothing');
  assert.equal(eventFactOf(innerCall({ purpose: 'inner-compaction', gateVerdict: verdict })).gateVerdict, null, 'a call of another purpose');
  assert.equal(eventFactOf(innerCall({ purpose: 'bucket-score', gateVerdict: verdict })).gateVerdict, null, 'the calibration\'s call');
  for (const [label, gateVerdict] of [['a decision that is none', { alertSeq: 7, decision: 'WAIT' }], ['an alert that is no seq', { alertSeq: -1, decision: 'CONTINUE' }], ['no alert', { decision: 'CONTINUE' }], ['no object', 'CONTINUE']]) {
    assert.equal(eventFactOf(innerCall({ purpose: 'handoff-gate', gateVerdict })).gateVerdict, null, label);
  }
  assert.equal(eventFactOf({ ...gate, type: 'plugin:session-watcher/inner-end' }).gateVerdict, null, 'another record');
  assert.equal(eventFactOf({ ...gate, type: 'user/message' }).gateVerdict, null, 'a message');
});

// ── The facts of a log ───────────────────────────────────────────────────────────────────────────────────────

function mainStep(turn, step) {
  const callId = `call-${turn}-${step}`;
  const assistant = assistantMessage({ turn, step, text: `step ${step} of turn ${turn}`, toolCalls: [{ id: callId, name: 'read' }] });
  const result = toolResult({ callId, text: 'ok', turn, step });
  return { events: [stepStart({ turn, step }), assistant, result, stepEnd({ turn, step })], assistant, result };
}

test('eventFactsOf gives each event of a log its eventFactOf facts, the originals of a pruner replacement beside them and none beside any other', () => {
  const step = mainStep(1, 1);
  const prune = [compactionPrune(step.result), prunedResult(step.result)];
  const events = [systemMessage(), turnStart(), userMessage({ text: 'start' }), ...step.events, ...prune];
  const log = sessionLog(events);
  const seqOf = event => events.indexOf(event);

  const facts = eventFactsOf(log);

  assert.deepEqual([...facts.keys()], log.map(event => event.seq));
  for (const event of log) {
    const { originals, ...rest } = facts.get(event.seq);
    assert.deepEqual(rest, eventFactOf(event));
    assert.deepEqual(originals, event.seq === seqOf(prune[1]) ? [seqOf(step.result)] : []);
  }
});

test('the originals of a replacement of a replacement are the original result alone, not the replacement in between', () => {
  const step = mainStep(1, 1);
  // A pruner whose budget was tightened after a restart prunes the first replacement again.
  const first = [compactionPrune(step.result), prunedResult(step.result)];
  const second = [compactionPrune(first[1]), prunedResult(first[1])];
  const events = [systemMessage(), turnStart(), ...step.events, ...first, ...second];
  const seqOf = event => events.indexOf(event);

  const facts = eventFactsOf(sessionLog(events));

  assert.deepEqual(facts.get(seqOf(second[1])).originals, [seqOf(step.result)]);
  assert.deepEqual(facts.get(seqOf(first[1])).originals, [seqOf(step.result)]);
});

test('a fork\'s closing result cites the call\'s execution record and appends, so it stands for no original', () => {
  const open = assistantMessage({ text: 'reading', toolCalls: [{ id: 'call-open', name: 'read' }], turn: 1, step: 2 });
  const execution = toolCall({ callId: 'call-open', name: 'read', turn: 1, step: 2 });
  const closer = { ...toolResult({ callId: 'call-open', text: 'forked', isError: true, turn: 1, step: 2 }), sourceEventSeqs: [execution.seq] };
  const events = [systemMessage(), stepStart({ turn: 1, step: 2 }), open, execution, unknownEvent({ type: 'session/end-seed', data: { inherited: true } }), closer];

  assert.deepEqual(eventFactsOf(sessionLog(events)).get(events.indexOf(closer)).originals, []);
});

test('the pause names the tool the host registers', () => {
  const definitions = createTools({ defineTool: definition => definition, table: {}, store: {} });

  assert.ok(definitions.some(definition => definition.name === TURN_SKELETON_TOOL));
});

test('the auto handoff\'s entry is a fact of a user/message alone and is no marker: it moves no frontier, and an assistant or result message carrying its source is none', () => {
  const entry = userMessage({ text: 'handoff instructions', kind: AUTO_HANDOFF_KIND });
  assert.deepEqual(...factOf(entry, { autoEntry: true }));
  const { source } = entry.data;
  const reply = assistantMessage({ text: 'done' });
  const result = toolResult({ callId: 'c1', text: 'ok' });
  assert.equal(eventFactOf({ ...reply, data: { ...reply.data, message: { ...reply.data.message, source } } }).autoEntry, false);
  assert.equal(eventFactOf({ ...result, data: { ...result.data, message: { ...result.data.message, source } } }).autoEntry, false);
  assert.equal(eventFactOf(userMessage({ text: 'hello' })).autoEntry, false);
});

test('the load of the handoff skill is a fact of the user\'s slash invocation and of the model\'s skill call, and of no other skill, tool or message', () => {
  const slash = userMessage({ text: '<skill_content name="sw-handoff">', kind: 'skill-invocation', name: 'sw-handoff', form: 'instructions' });
  assert.deepEqual(...factOf(slash, { handoffLoad: true }));
  assert.equal(eventFactOf(userMessage({ text: 'x', kind: 'skill-invocation', name: 'tidy', form: 'instructions' })).handoffLoad, false, 'another skill');
  assert.equal(eventFactOf(userMessage({ text: 'sw-handoff', name: 'sw-handoff' })).handoffLoad, false, 'a message of another source kind');

  const call = assistantMessage({ toolCalls: [{ id: 'c1', name: 'skill', arguments: '{"name":"sw-handoff"}' }] });
  assert.equal(eventFactOf(call).handoffLoad, true);
  assert.equal(eventFactOf(assistantMessage({ toolCalls: [{ id: 'c0', name: 'read', arguments: '{}' }, { id: 'c1', name: 'skill', arguments: '{"name":"sw-handoff"}' }] })).handoffLoad, true, 'among other calls of its step');
  assert.equal(eventFactOf(assistantMessage({ toolCalls: [{ id: 'c1', name: 'skill', arguments: '{"name":"tidy"}' }] })).handoffLoad, false, 'another skill');
  assert.equal(eventFactOf(assistantMessage({ toolCalls: [{ id: 'c1', name: 'read', arguments: '{"name":"sw-handoff"}' }] })).handoffLoad, false, 'another tool');
  assert.equal(eventFactOf(assistantMessage({ toolCalls: [{ id: 'c1', name: 'skill', arguments: 'not json' }] })).handoffLoad, false, 'arguments that are no JSON');
  assert.equal(eventFactOf(toolCall({ callId: 'c1', name: 'skill', arguments: '{"name":"sw-handoff"}' })).handoffLoad, false, 'the logged call is the call of the message that holds it');
});

test('a user\'s own message that is the handoff skill\'s command and its arguments alone is its gesture, and a message the harness injected beside it is an injection, which the user\'s own and the model\'s are not', () => {
  assert.deepEqual(...factOf(userMessage({ text: '/sw-handoff' }), { handoffGesture: true }));
  assert.equal(eventFactOf(userMessage({ text: '  /sw-handoff next: keep the tests\n' })).handoffGesture, true, 'the command with arguments');
  for (const text of ['before the work is done, /sw-handoff please', '/sw-handoff\nthen the rest of the task', '/sw-handoffs', 'see /sw-handoff']) assert.equal(eventFactOf(userMessage({ text })).handoffGesture, false, text);
  assert.equal(eventFactOf(userMessage({ text: '/tidy' })).handoffGesture, false, 'another skill');
  const attached = userMessage({ text: '/sw-handoff' });
  for (const block of [{ type: 'image', attachment: {} }, { type: 'file', attachment: {} }]) {
    attached.data.content.push(block);
    assert.equal(eventFactOf(attached).handoffGesture, false, `a message that carries ${block.type} content is the task's own`);
    attached.data.content.pop();
  }
  assert.equal(eventFactOf(userMessage({ text: '/sw-handoff', kind: 'agent-message' })).handoffGesture, false, 'a gesture only a user\'s own message makes');
  assert.equal(eventFactOf(userMessage({ text: 'x', kind: 'skill-catalog' })).injection, true);
  assert.equal(eventFactOf(userMessage({ text: 'x' })).injection, false);
  assert.equal(eventFactOf(assistantMessage({ text: '/sw-handoff' })).handoffGesture, false);
  assert.equal(eventFactOf(assistantMessage({ text: 'x' })).userInput, false);
});

test('the pause and the handoff\'s preparation name the tools the host registers', () => {
  const definitions = createTools({ defineTool: definition => definition, table: {}, store: {} });

  assert.ok(definitions.some(definition => definition.name === PREPARE_HANDOFF_TOOL));
});

test('only a tool/call event naming prepare_handoff states its call id: another tool, another event type and a malformed call state none', () => {
  assert.deepEqual(...factOf(toolCall({ callId: 'p1', name: PREPARE_HANDOFF_TOOL, turn: 2, step: 3 }), { prepareCall: 'p1' }));
  assert.deepEqual(...factOf(toolCall({ callId: 'p2', name: 'read' })));
  assert.equal(eventFactOf(assistantMessage({ toolCalls: [{ id: 'p3', name: PREPARE_HANDOFF_TOOL }] })).prepareCall, null, 'the model\'s request is no logged call');
  assert.equal(eventFactOf({ ...toolCall({ callId: 'p4', name: PREPARE_HANDOFF_TOOL }), data: { name: PREPARE_HANDOFF_TOOL } }).prepareCall, null, 'a call with no id');
  assert.equal(eventFactOf({ ...toolCall({ callId: 'p5', name: PREPARE_HANDOFF_TOOL }), data: undefined }).prepareCall, null);
});

test('only a tool/result whose reply reads as a ready handoff states its call id and token: an error, another status, a missing or empty token and a text that is no object state none', () => {
  const ready = text => eventFactOf(toolResult({ callId: 'p1', text, turn: 2, step: 3 })).ready;
  assert.deepEqual(ready(JSON.stringify({ status: 'ready', load_token: 'amber-falcon', instruction: 'x' })), { callId: 'p1', token: 'amber-falcon' });
  assert.equal(ready(JSON.stringify({ status: 'error', error: 'token_not_found' })), null);
  assert.equal(ready(JSON.stringify({ status: 'ready' })), null, 'no token');
  assert.equal(ready(JSON.stringify({ status: 'ready', load_token: '' })), null, 'an empty token');
  assert.equal(ready(JSON.stringify({ status: 'ready', load_token: 7 })), null, 'a token that is no text');
  for (const text of ['not json', '[1]', 'null', '"ready"', '{"status":"ready"', '']) assert.equal(ready(text), null, text);
  assert.equal(eventFactOf(toolResult({ callId: 'p1', text: JSON.stringify({ status: 'ready', load_token: 't' }), isError: true })).ready, null, 'a result marked as an error');
  assert.equal(eventFactOf(toolResult({ callId: 'p1' })).ready, null, 'a result with no text');
  const reply = assistantMessage({ text: JSON.stringify({ status: 'ready', load_token: 't' }) });
  assert.equal(eventFactOf(reply).ready, null, 'another event type');
  assert.equal(eventFactOf({ ...toolResult({ callId: 'p1', text: 'x' }), data: undefined }).ready, null);
});
