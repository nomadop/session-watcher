// The facts of an automatic handoff that the DSH reducer states beside the content observations (`lib/handoff-facts.js`): an execution apart from its proposal, what an answer cites, what a message is to a handoff as an input, and a record this plugin wrote.
// They are no content: the measurement input and the Dialogue snapshot leave them out here, the frames of the source driver (`test/dsh.source-driver.surface.test.js` `the facts of an automatic handoff`) and the addresses a member reads (`test/history-boundary.test.js` `a log that states facts after the cut`) hold the same.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  INPUT_SOURCE, INPUT_SOURCES, SW_RECORD, TOOL_ANSWER, TOOL_EXECUTION, isFactObservation,
} from '../lib/handoff-facts.js';
import { HANDOFF_SKILL } from '../lib/resource-key.js';
import { TURN_SKELETON_TOOL, PREPARE_HANDOFF_TOOL } from '../lib/member-rows.js';
import { CALL_RECORD_NAME, GATE_PURPOSE } from '../lib/inner-seal/call-record.js';
import { AUTO_HANDOFF_KIND, autoEntryInput } from '../lib/harness/dsh/auto-entry.js';
import { pluginRecordType } from '../lib/harness/dsh/plugin-record.js';
import { foldInputOf, reduceDshEvent, reduceDshSnapshot } from '../lib/harness/dsh/transcript-observation.js';
import { followupMessageOf } from '../dsh/src/load.js';
import {
  assistantMessage, compactCheckpoint, gateCallRecord, ignorableEvent, imageMessage, innerSealCarrier, loadPayload, loadReads, prunedResult,
  sessionLog, stepEnd, stepStart, toolCall, toolResult, turnStart, userMessage, walletAlertRecord,
} from './helpers/dsh-events.js';

const at = event => ({ sourceOrdinal: event.seq, sourceEntryId: String(event.seq), timestamp: event.time });
const typesOf = observations => observations.map(observation => observation.type);
const ofType = (observations, type) => observations.filter(observation => observation.type === type);
const NOTHING = { observations: [], diagnostics: [] };

// --- Execution and answer ---

test('a logged tool/call yields one tool-execution that names the call as its proposal does, with the name the row logs', () => {
  const proposal = assistantMessage({ turn: 2, step: 3, toolCalls: [{ id: 'c-skel', name: TURN_SKELETON_TOOL }] });
  const execution = toolCall({ turn: 2, step: 3, callId: 'c-skel', name: TURN_SKELETON_TOOL });
  const [use] = ofType(reduceDshEvent(proposal).observations, 'tool-use');
  assert.deepEqual(reduceDshEvent(execution), {
    observations: [{
      type: TOOL_EXECUTION, toolUseId: use.toolUseId, name: TURN_SKELETON_TOOL, ...at(execution), provenance: 'harness',
    }],
    diagnostics: [],
  });
});

test('the proposal and the execution of a call are two observations at two rows, and the answer cites the execution row, not the proposal row', () => {
  const read = { id: 'c-read', name: 'read', arguments: '{"file_path":"src/a.js"}' };
  const skeleton = { id: 'c-skel', name: TURN_SKELETON_TOOL };
  const events = [
    userMessage({ text: 'Hand off.' }),
    assistantMessage({ toolCalls: [read, skeleton] }),
    toolCall({ callId: read.id, name: read.name, arguments: read.arguments }),
    toolResult({ callId: read.id, text: 'export const a = 1;' }),
    toolCall({ callId: skeleton.id, name: skeleton.name }),
    toolResult({ callId: skeleton.id, text: 'skeleton' }),
  ];
  const [, , , , skeletonCall, skeletonResult] = events;
  skeletonResult.sourceEventSeqs = [skeletonCall.seq];
  const observations = sessionLog(events).flatMap(event => reduceDshEvent(event).observations);
  const [use] = ofType(observations, 'tool-use').filter(observation => observation.name === TURN_SKELETON_TOOL);
  const [execution] = ofType(observations, TOOL_EXECUTION).filter(observation => observation.name === TURN_SKELETON_TOOL);
  const [answer] = ofType(observations, TOOL_ANSWER);
  assert.equal(use.toolUseId, execution.toolUseId);
  assert.equal(use.sourceOrdinal, 1, 'the proposal is the assistant message');
  assert.equal(execution.sourceOrdinal, 4, 'the execution is its own row, behind the sibling result');
  assert.ok(ofType(observations, 'tool-result').some(({ sourceOrdinal }) => sourceOrdinal > use.sourceOrdinal && sourceOrdinal < execution.sourceOrdinal), 'a sibling result lies between them');
  assert.deepEqual(answer.callSeqs, [execution.sourceOrdinal]);
  assert.notEqual(answer.callSeqs[0], use.sourceOrdinal);
});

test('a tool/call that is malformed yields nothing and one shape-violation', () => {
  const valid = toolCall({ callId: 'c1', name: 'read' });
  for (const data of [{ ...valid.data, callId: '' }, { ...valid.data, turn: -1 }, { ...valid.data, name: undefined }, undefined]) {
    const { observations, diagnostics } = reduceDshEvent({ ...valid, data });
    assert.deepEqual(observations, []);
    assert.deepEqual(diagnostics.map(({ code }) => code), ['shape-violation']);
  }
});

test('a result that cites its call yields its tool-result and then a tool-answer with the executions it cites and whether it succeeded', () => {
  const answered = (isError, text = 'ok') => {
    const result = toolResult({ turn: 2, step: 3, callId: 'c1', text, isError });
    result.sourceEventSeqs = [4, 6];
    return result;
  };
  const ok = answered(false);
  assert.deepEqual(reduceDshEvent(ok), {
    observations: [
      {
        type: 'tool-result', toolUseId: '2:3:c1', content: 'ok', isError: false, resultMeta: { meta: null, error: null }, ...at(ok), provenance: 'harness',
      },
      {
        type: TOOL_ANSWER, toolUseId: '2:3:c1', callSeqs: [4, 6], succeeded: true, ...at(ok), provenance: 'harness',
      },
    ],
    diagnostics: [],
  });
  assert.equal(ofType(reduceDshEvent(answered(true, 'Error: no')).observations, TOOL_ANSWER)[0].succeeded, false, 'a result marked as an error');
});

test('a replacement result and a result that cites no call yield no answer', () => {
  const original = toolResult({ callId: 'c1', text: 'a long result' });
  original.sourceEventSeqs = [4];
  const replacement = { ...prunedResult(original), sourceEventSeqs: [original.seq] };
  assert.deepEqual(reduceDshEvent(replacement), NOTHING, 'a replacement rewrites a result and answers no call');
  const uncited = toolResult({ callId: 'c1', text: 'ok' });
  for (const sourceEventSeqs of [undefined, [], 'all', [4, '5'], [4, -1]]) {
    const observations = reduceDshEvent({ ...uncited, sourceEventSeqs }).observations;
    assert.deepEqual(typesOf(observations), ['tool-result'], JSON.stringify(sourceEventSeqs));
  }
});

// --- Input source ---

const sourceOf = event => ofType(reduceDshEvent(event).observations, INPUT_SOURCE).map(observation => observation.source);

test('a user/message is classified by its source and structure, whatever its text renders', () => {
  const loaded = { token: 'amber-falcon', skipped: [], unread: [], skills: [], empty: false, reads: 0 };
  const continuation = userMessage();
  continuation.data = followupMessageOf(loaded, { resume: true });
  const entry = userMessage();
  entry.data = { ...entry.data, ...autoEntryInput('say hello') };
  const cases = [
    ['a user message with no text', userMessage(), INPUT_SOURCES.USER],
    ['a user message with text', userMessage({ text: 'Fix the parser.' }), INPUT_SOURCES.USER],
    ['the continuation message of a handoff load', continuation, INPUT_SOURCES.USER],
    ['the command alone', userMessage({ text: '/sw-handoff' }), INPUT_SOURCES.GESTURE],
    ['the command with arguments', userMessage({ text: '  /sw-handoff next: keep the tests\n' }), INPUT_SOURCES.GESTURE],
    ['the command among other words', userMessage({ text: 'please /sw-handoff now' }), INPUT_SOURCES.USER],
    ['the command with an attachment', imageMessage({ text: '/sw-handoff' }), INPUT_SOURCES.USER],
    ['the auto handoff entry', entry, INPUT_SOURCES.ENTRY],
    ['the host injection of the handoff skill', userMessage({ text: 'x', kind: 'skill-invocation', name: HANDOFF_SKILL, form: 'instructions' }), INPUT_SOURCES.SKILL],
    ['the host injection of another skill', userMessage({ text: 'x', kind: 'skill-invocation', name: 'tidy', form: 'instructions' }), INPUT_SOURCES.INJECTION],
    ['the payload of a handoff load', loadPayload(), INPUT_SOURCES.PAYLOAD],
    ['the read message of a handoff load', loadReads(), INPUT_SOURCES.INJECTION],
    ['an injection of any other kind', userMessage({ text: 'A subagent settled.', kind: 'subagent-settled' }), INPUT_SOURCES.INJECTION],
    ['a command that an injection carries', userMessage({ text: '/sw-handoff', kind: 'agent-message' }), INPUT_SOURCES.INJECTION],
    ['an inner-seal carrier', innerSealCarrier({ sourceEventSeqs: [1, 2] }), INPUT_SOURCES.INJECTION],
    ['a compact checkpoint', compactCheckpoint({ startSeq: 1, endSeq: 2 }), INPUT_SOURCES.INJECTION],
  ];
  for (const [label, event, expected] of cases) assert.deepEqual(sourceOf(event), [expected], label);
});

test('the text a message renders decides nothing: a source that contradicts its text is read by the source', () => {
  const entryText = userMessage({ text: '/sw-handoff', kind: AUTO_HANDOFF_KIND });
  assert.deepEqual(sourceOf(entryText), [INPUT_SOURCES.ENTRY], 'the entry that renders as the command');
  const payloadText = userMessage({ text: JSON.stringify({ found: true, load_token: 'amber-falcon' }) });
  assert.deepEqual(sourceOf(payloadText), [INPUT_SOURCES.USER], 'a user message that renders as a payload');
  const skillText = userMessage({ text: '<skill_content name="sw-handoff">\nHand off.\n</skill_content>' });
  assert.deepEqual(sourceOf(skillText), [INPUT_SOURCES.USER], 'a user message that renders as the skill\'s instructions');
});

test('a message of the model that calls the handoff skill is classified as that call, and no other message is', () => {
  const call = (name, args) => assistantMessage({ text: 'Loading.', toolCalls: [{ id: 'c1', name, arguments: args }] });
  assert.deepEqual(sourceOf(call('skill', `{"name":"${HANDOFF_SKILL}"}`)), [INPUT_SOURCES.SKILL_CALL]);
  assert.deepEqual(sourceOf(call('skill', '{"name":"tidy"}')), [], 'another skill');
  assert.deepEqual(sourceOf(call('read', `{"name":"${HANDOFF_SKILL}"}`)), [], 'another tool');
  assert.deepEqual(sourceOf(call('skill', 'not json')), [], 'arguments that are no JSON');
  assert.deepEqual(sourceOf(assistantMessage({ text: '/sw-handoff' })), [], 'text of the model');
  const [source] = reduceDshEvent(call('skill', `{"name":"${HANDOFF_SKILL}"}`)).observations.slice(-1);
  assert.equal(source.type, INPUT_SOURCE, 'after the content observations of its message');
});

test('a message the reducer refuses carries no input source, and the diagnostic stays the one it was', () => {
  const event = userMessage({ text: 'Fix the parser.' });
  const { observations, diagnostics } = reduceDshEvent({ ...event, data: { ...event.data, content: 'text' } });
  assert.deepEqual(observations, []);
  assert.deepEqual(diagnostics.map(({ code }) => code), ['shape-violation']);
  assert.deepEqual(sourceOf({ ...event, data: { ...event.data, source: {} } }), []);
});

test('an input source is the last observation of its message and leaves the observations before it as they were', () => {
  const human = userMessage({ text: 'Fix the parser.' });
  assert.deepEqual(typesOf(reduceDshEvent(human).observations), ['turn-boundary', 'text', INPUT_SOURCE]);
  const arrival = userMessage({ text: 'A subagent settled.', kind: 'subagent-settled' });
  assert.deepEqual(reduceDshEvent(arrival).observations.map(({ type, role }) => [type, role]), [['text', 'harness'], [INPUT_SOURCE, undefined]]);
  const replaced = { ...arrival, surfaceOp: { op: 'replace', endSeq: 4 } };
  assert.deepEqual(reduceDshEvent(replaced), {
    observations: [{ type: INPUT_SOURCE, source: INPUT_SOURCES.INJECTION, ...at(replaced), provenance: 'harness' }],
    diagnostics: [],
  }, 'a node the surface holds is a node whether its text arrived or was rewritten');
});

// --- SW Record ---

test('a wallet reminder record is read as the neutral record the policy reads: its epoch, lap and lamp', () => {
  const event = walletAlertRecord({ segment: 2, lap: 3 });
  assert.deepEqual(reduceDshEvent(event), {
    observations: [{
      type: SW_RECORD, record: { name: 'wallet-alert', v: 1, data: { epoch: 2, lap: 3, lamp: 'red' } }, ...at(event), provenance: 'harness',
    }],
    diagnostics: [],
  });
});

test('a gate call record that carries a verdict is read as a neutral call record with the verdict; one with none, another purpose and a record of any other name are not', () => {
  const event = gateCallRecord({ alertSeq: 5, decision: 'HANDOFF' });
  assert.deepEqual(reduceDshEvent(event), {
    observations: [{
      type: SW_RECORD,
      record: { name: 'call', v: 1, data: { purpose: GATE_PURPOSE, gateVerdict: { alertSeq: 5, decision: 'HANDOFF' } } },
      ...at(event), provenance: 'harness',
    }],
    diagnostics: [],
  });
  assert.deepEqual(reduceDshEvent(gateCallRecord({ alertSeq: 5, decision: 'HANDOFF', purpose: 'bucket-score' })), NOTHING, 'a call of another purpose that carries the member');
  const unjudged = ignorableEvent({ type: pluginRecordType(CALL_RECORD_NAME), data: { ...gateCallRecord({ alertSeq: 5, decision: 'CONTINUE' }).data, gateVerdict: undefined } });
  assert.deepEqual(reduceDshEvent(unjudged), NOTHING, 'a gate call that decided nothing');
  assert.deepEqual(reduceDshEvent(ignorableEvent({ type: pluginRecordType('inner-end'), data: { v: 1, attempt: 1, outcome: 'failed', reason: 'x' } })), NOTHING);
});

test('a record that is not valid yields no observation and no diagnostic', () => {
  const alert = walletAlertRecord();
  const verdict = gateCallRecord({ alertSeq: 5, decision: 'HANDOFF' });
  const invalid = [
    { ...alert, data: { ...alert.data, v: 2 } },
    { ...alert, data: { ...alert.data, lamp: 'blue' } },
    { ...alert, data: null },
    { ...verdict, data: { ...verdict.data, gateVerdict: { alertSeq: 5, decision: 'MAYBE' } } },
    { ...verdict, data: { ...verdict.data, gateVerdict: { alertSeq: -1, decision: 'HANDOFF' } } },
    { ...verdict, data: { ...verdict.data, v: 2 } },
    { ...alert, seq: undefined },
  ];
  for (const event of invalid) assert.deepEqual(reduceDshEvent(event), NOTHING, JSON.stringify(event.data));
});

// --- Not content ---

test('the measurement input and the Dialogue snapshot leave the facts out', () => {
  const read = { id: 'c-read', name: 'read', arguments: '{"file_path":"src/a.js"}' };
  const events = sessionLog([
    turnStart(),
    userMessage({ text: 'Where is parse defined?' }),
    stepStart({ step: 1 }),
    assistantMessage({ step: 1, text: 'Looking.', toolCalls: [read, { id: 'c-skel', name: TURN_SKELETON_TOOL }, { id: 'c-prep', name: PREPARE_HANDOFF_TOOL }] }),
    toolCall({ step: 1, callId: read.id, name: read.name, arguments: read.arguments }),
    toolResult({ step: 1, callId: read.id, text: 'export const a = 1;' }),
    stepEnd({ step: 1 }),
    walletAlertRecord(),
    gateCallRecord({ alertSeq: 7, decision: 'HANDOFF' }),
    userMessage({ text: 'A subagent settled.', kind: 'subagent-settled' }),
  ]);
  events[5].sourceEventSeqs = [4];

  const whole = events.flatMap(event => reduceDshEvent(event).observations);
  assert.ok(whole.some(isFactObservation), 'precondition: the log states facts');
  assert.deepEqual(new Set(whole.filter(isFactObservation).map(({ type }) => type)), new Set([TOOL_EXECUTION, TOOL_ANSWER, INPUT_SOURCE, SW_RECORD]));

  const folded = events.flatMap(event => foldInputOf(event).observations);
  assert.equal(folded.some(isFactObservation), false, 'the measurement input');
  assert.deepEqual(typesOf(folded), typesOf(whole.filter(observation => !isFactObservation(observation) && !(observation.type === 'text' && observation.role === 'harness'))));

  assert.deepEqual(reduceDshSnapshot(events).observations, whole.filter(observation => !isFactObservation(observation)), 'the Dialogue side\'s reading of the log');
});
