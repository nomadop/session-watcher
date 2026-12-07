// test/dialogue-fold.entities.test.js — what the Dialogue Projection carries beyond its folds: the host turn
// and the main-call mark of a fold, an arriving message as a fold of its own, and the row entities —
// bodies, calls and results, each on the row that wrote it — that `enumerateDialogueEntities` lists in
// source order. DSH cases drive the real reducer over synthetic session events and Claude Code cases the
// real Source reduction over synthetic rows; the few cases that need a shape neither writes (several
// rows of one message with and without a host turn, one ordinal holding all three kinds) hand the
// projection observations directly.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  dialogueFoldLines, enumerateDialogueEntities, enumerateDialogueLines, projectDialogue,
} from '../lib/dialogue-fold.js';
import { activePathOrdinals } from '../lib/turn.js';
import { reduceDshSnapshot } from '../lib/harness/dsh/transcript-observation.js';
import {
  assistantMessage, loadMessage, sessionLog, stepStart, toolCall, toolResult as dshToolResult, turnStart,
  userMessage as dshUserMessage,
} from './helpers/dsh-events.js';
import {
  assistantObservation, assistantToolUse, chain, observationsOf, toolResult, ts, userMessage,
} from './helpers/transcript-fixtures.js';

const dshFolds = events => projectDialogue(reduceDshSnapshot(events).observations).folds;
const claudeFolds = entries => projectDialogue(observationsOf(entries)).folds;
const kindsOf = entities => entities.map(entity => [entity.kind, entity.sourceOrdinal]);

// One observation of a hand-written row: ordinal, identity and time come from the ordinal alone.
const at = (sourceOrdinal, observation) => ({
  sourceOrdinal, sourceEntryId: `e${sourceOrdinal}`, timestamp: 1000 + sourceOrdinal, ...observation,
});
const assistantText = (sourceOrdinal, messageId, extra = {}) =>
  at(sourceOrdinal, { type: 'text', role: 'assistant', text: `text ${sourceOrdinal}`, messageId, provenance: 'assistant', ...extra });
const assistantCall = (sourceOrdinal, messageId, toolUseId, extra = {}) =>
  at(sourceOrdinal, { type: 'tool-use', messageId, toolUseId, name: 'Read', input: {}, provenance: 'assistant', ...extra });
const resultOf = (sourceOrdinal, toolUseId) =>
  at(sourceOrdinal, { type: 'tool-result', toolUseId, content: `result ${sourceOrdinal}`, provenance: 'harness' });

describe('the host turn of a fold', () => {
  test('a DSH assistant fold carries the turn its message was written in, zero included', () => {
    const folds = dshFolds(sessionLog([
      dshUserMessage({ text: 'Where is parse defined?' }),
      assistantMessage({ text: 'In lib/parse.js.', turn: 0 }),
      assistantMessage({ text: 'And its tests are in test/parse.js.', turn: 3 }),
    ]));
    assert.deepEqual(folds.map(fold => fold.hostTurn), [null, 0, 3]);
  });

  test('a fold of several rows takes the first host turn any of its observations carries', () => {
    const folds = projectDialogue([
      assistantText(1, 'm1'),
      assistantCall(2, 'm1', 't1', { hostTurn: 4 }),
      assistantText(3, 'm1', { hostTurn: 9 }),
    ]).folds;
    assert.equal(folds.length, 1);
    assert.equal(folds[0].hostTurn, 4);
  });

  test('a fold no observation gave a host turn has none', () => {
    assert.equal(projectDialogue([assistantText(1, 'm1')]).folds[0].hostTurn, null);
    assert.deepEqual(claudeFolds(chain([
      userMessage({ uuid: 'u1', text: 'go', timestamp: ts(1) }),
      assistantObservation({ uuid: 'a1', messageId: 'm1', timestamp: ts(2), blocks: [{ type: 'text', text: 'ok' }] }),
    ])).map(fold => fold.hostTurn), [null, null]);
  });
});

describe('the main-call mark of a fold', () => {
  test('a DSH assistant message is a main call and the calls of a load message are not', () => {
    const folds = dshFolds(sessionLog([
      dshUserMessage({ text: 'Continue.' }),
      loadMessage(),
      assistantMessage({ text: 'Loaded.', toolCalls: [{ id: 'call_1', name: 'bash' }] }),
    ]));
    assert.deepEqual(folds.map(fold => [fold.role, fold.mainCall]), [
      ['human', false], ['assistant', false], ['assistant', true],
    ]);
    assert.equal(folds[1].toolPairs.length, 1, 'the load message is a fold holding its call');
  });

  test('every Claude Code assistant fold is a main call and its human folds are not', () => {
    const folds = claudeFolds(chain([
      userMessage({ uuid: 'u1', text: 'go', timestamp: ts(1) }),
      assistantObservation({ uuid: 'a1', messageId: 'm1', timestamp: ts(2), blocks: [{ type: 'text', text: 'ok' }] }),
      assistantToolUse({ uuid: 'a2', messageId: 'm2', toolUseId: 't1', name: 'Read', input: {}, timestamp: ts(3) }),
    ]));
    assert.deepEqual(folds.map(fold => [fold.role, fold.mainCall]), [
      ['human', false], ['assistant', true], ['assistant', true],
    ]);
  });
});

describe('an arriving message', () => {
  const events = () => sessionLog([
    turnStart(),
    dshUserMessage({ text: 'Run the checks.' }),
    stepStart(),
    assistantMessage({ text: 'Running them.', turn: 1 }),
    dshUserMessage({ text: 'The subagent reported two failures.', kind: 'subagent-report' }),
    assistantMessage({ text: 'Fixing them.', turn: 1, step: 2 }),
  ]);

  test('is a fold of its own with the role harness and a visible line', () => {
    const log = events();
    const folds = dshFolds(log);
    assert.deepEqual(folds.map(fold => fold.role), ['human', 'assistant', 'harness', 'assistant']);
    const arrival = folds[2];
    const report = log.find(event => event.data?.source?.kind === 'subagent-report');
    assert.deepEqual(arrival.message, { role: 'harness', text: 'The subagent reported two failures.' });
    assert.deepEqual([arrival.sourceOrdinal, arrival.sourceEntryId, arrival.timestamp],
      [report.seq, String(report.seq), report.time]);
    assert.deepEqual([arrival.hostTurn, arrival.mainCall, arrival.toolPairs], [null, false, []]);
    assert.deepEqual(dialogueFoldLines(arrival).map(line => [line.kind, line.message.role, line.foldOrdinal]),
      [['visible', 'harness', 2]]);
  });

  test('is one visible line among the enumerated lines, ahead of the assistant text that follows', () => {
    const lines = enumerateDialogueLines(dshFolds(events()));
    assert.deepEqual(lines.map(line => line.message.role), ['human', 'assistant', 'harness', 'assistant']);
  });

  test('stays its own fold per observation, whatever message id two of them share, and splits no assistant fold', () => {
    const folds = projectDialogue([
      assistantText(1, 'm1'),
      at(2, { type: 'text', role: 'harness', text: 'first arrival', messageId: 'shared', provenance: 'harness' }),
      at(3, { type: 'text', role: 'harness', text: 'second arrival', messageId: 'shared', provenance: 'harness' }),
      assistantCall(4, 'm1', 't1'),
    ]).folds;
    assert.deepEqual(folds.map(fold => [fold.role, fold.sourceOrdinal]),
      [['assistant', 1], ['harness', 2], ['harness', 3]]);
    assert.equal(folds[0].toolPairs.length, 1, 'the later row of the assistant message still joins its fold');
  });

  test('opens no turn and joins no human fold: the row before it keeps its own', () => {
    const folds = projectDialogue([
      at(1, { type: 'turn-boundary', provenance: 'human' }),
      at(1, { type: 'text', role: 'human', text: 'ask', messageId: 'h1', provenance: 'human' }),
      at(2, { type: 'text', role: 'harness', text: 'arrival', messageId: 'x', provenance: 'harness' }),
    ]).folds;
    assert.deepEqual(folds.map(fold => fold.role), ['human', 'harness']);
  });
});

describe('row entities', () => {
  test('a body, a call and its result are three entities on their own rows, in source order', () => {
    const log = sessionLog([
      turnStart(),
      dshUserMessage({ text: 'List the files.' }),
      stepStart(),
      assistantMessage({ text: 'Listing.', toolCalls: [{ id: 'call_ls', name: 'bash', arguments: '{"command":"ls"}' }], turn: 1 }),
      toolCall({ callId: 'call_ls', name: 'bash', arguments: '{"command":"ls"}' }),
      dshToolResult({ callId: 'call_ls', text: 'a.js' }),
    ]);
    const folds = dshFolds(log);
    const entities = enumerateDialogueEntities(folds);
    const [user, message, result] = [log[1], log[3], log[5]];
    assert.deepEqual(entities.map(entity => entity.kind), ['body', 'body', 'call', 'result']);
    assert.deepEqual(entities.map(entity => [entity.sourceOrdinal, entity.sourceEntryId, entity.timestamp]), [
      [user.seq, String(user.seq), user.time],
      [message.seq, String(message.seq), message.time],
      [message.seq, String(message.seq), message.time],
      [result.seq, String(result.seq), result.time],
    ]);
    // Each entity is its fold's: the role, the host turn and the main-call mark are read off the fold.
    assert.deepEqual(entities.map(entity => [entity.role, entity.hostTurn, entity.mainCall]), [
      ['human', null, false], ['assistant', 1, true], ['assistant', 1, true], ['assistant', 1, true],
    ]);
    assert.deepEqual(entities.map(entity => entity.foldOrdinal), [0, 1, 1, 1]);
  });

  test('a body carries its fold\'s message and a call or a result its pair, the one the lines hand out', () => {
    const folds = claudeFolds(chain([
      userMessage({ uuid: 'u1', text: 'go', timestamp: ts(1) }),
      assistantToolUse({ uuid: 'a1', messageId: 'm1', toolUseId: 't1', name: 'Read', input: { file_path: 'x' }, timestamp: ts(2), text: 'reading' }),
      toolResult({ uuid: 'r1', toolUseId: 't1', content: 'x contents', timestamp: ts(3) }),
    ]));
    const entities = enumerateDialogueEntities(folds);
    const [, body, call, result] = entities;
    assert.deepEqual(entities.map(entity => entity.kind), ['body', 'body', 'call', 'result']);
    assert.equal(body.message, folds[1].message);
    assert.equal(body.tool, null);
    assert.equal(call.tool, folds[1].toolPairs[0]);
    assert.equal(result.tool, folds[1].toolPairs[0]);
    assert.equal(call.message, null);
    assert.equal(result.message, null);
    const lines = enumerateDialogueLines(folds);
    assert.equal(call.tool, lines.find(line => line.kind === 'tool').tool);
  });

  test('a later row that rewrites the body carries the body entity while the fold stays on its first body row', () => {
    const entries = chain([
      userMessage({ uuid: 'u1', text: 'go', timestamp: ts(1) }),
      assistantObservation({ uuid: 'a1', messageId: 'm1', timestamp: ts(2), blocks: [{ type: 'text', text: 'provisional' }] }),
      assistantToolUse({ uuid: 'a2', messageId: 'm1', toolUseId: 't1', name: 'Read', input: {}, timestamp: ts(3) }),
      toolResult({ uuid: 'r1', toolUseId: 't1', content: 'ok', timestamp: ts(4) }),
      assistantObservation({ uuid: 'a3', messageId: 'm1', timestamp: ts(5), blocks: [{ type: 'text', text: 'final' }] }),
    ]);
    const observations = observationsOf(entries);
    const folds = projectDialogue(observations).folds;
    assert.deepEqual([folds[1].sourceOrdinal, folds[1].sourceEntryId], [2, 'a1'], 'the fold keeps its first body row');
    assert.equal(folds[1].message.text, 'final');
    const entities = enumerateDialogueEntities(folds);
    assert.deepEqual(entities.map(entity => [entity.kind, entity.sourceOrdinal, entity.sourceEntryId, entity.timestamp]), [
      ['body', 1, 'u1', Date.parse(ts(1))],
      ['call', 3, 'a2', Date.parse(ts(3))],
      ['result', 4, 'r1', Date.parse(ts(4))],
      ['body', 5, 'a3', Date.parse(ts(5))],
    ]);
    // The row the rewrite replaced is no entity's coordinate, and the address table still reaches it.
    assert.equal(entities.some(entity => entity.sourceEntryId === 'a1'), false);
    assert.equal(activePathOrdinals(observations).get('a1'), 2);
  });

  test('a body row with no identity of its own gives its entity none instead of another row\'s', () => {
    const folds = claudeFolds(chain([
      assistantToolUse({ uuid: 'a1', messageId: 'm1', toolUseId: 't1', name: 'Read', input: {}, timestamp: ts(1) }),
      assistantObservation({ uuid: null, messageId: 'm1', timestamp: ts(2), blocks: [{ type: 'text', text: 'now visible' }] }),
    ]));
    assert.equal(folds[0].sourceEntryId, 'a1', 'the fold falls back to the identity its group held');
    const body = enumerateDialogueEntities(folds).find(entity => entity.kind === 'body');
    assert.deepEqual([body.sourceOrdinal, body.sourceEntryId, body.timestamp], [2, null, Date.parse(ts(2))]);
  });

  test('a call revised on a later row sits on the row that wrote the payload that survived', () => {
    const entities = enumerateDialogueEntities(claudeFolds(chain([
      assistantToolUse({ uuid: 'a1', messageId: 'm1', toolUseId: 't1', name: 'Read', input: { file_path: 'partial' }, timestamp: ts(1) }),
      assistantToolUse({ uuid: 'a2', messageId: 'm1', toolUseId: 't1', name: 'Read', input: { file_path: '/repo/a.js' }, timestamp: ts(2) }),
    ])));
    assert.deepEqual(entities.map(entity => [entity.kind, entity.sourceOrdinal, entity.sourceEntryId]), [['call', 2, 'a2']]);
  });

  test('parallel calls answered in the other order are listed by row, the results after their calls', () => {
    const entities = enumerateDialogueEntities(claudeFolds(chain([
      userMessage({ uuid: 'u1', text: 'ask both', timestamp: ts(1) }),
      assistantToolUse({ uuid: 'q1', messageId: 'm1', toolUseId: 't1', name: 'Ask', input: {}, timestamp: ts(2) }),
      assistantToolUse({ uuid: 'q2', messageId: 'm1', toolUseId: 't2', name: 'Ask', input: {}, timestamp: ts(3) }),
      toolResult({ uuid: 'r2', toolUseId: 't2', content: 'second answered first', timestamp: ts(4) }),
      toolResult({ uuid: 'r1', toolUseId: 't1', content: 'first answered last', timestamp: ts(5) }),
    ])));
    assert.deepEqual(entities.map(entity => [entity.kind, entity.sourceEntryId, entity.tool?.toolUseId ?? null]), [
      ['body', 'u1', null], ['call', 'q1', 't1'], ['call', 'q2', 't2'], ['result', 'r2', 't2'], ['result', 'r1', 't1'],
    ]);
  });

  test('one ordinal lists its body, then its call, then its result, whatever order the folds hold them in', () => {
    const folds = projectDialogue([
      assistantCall(5, 'm1', 't1'),
      resultOf(8, 't1'),
      assistantText(5, 'm2'),
      resultOf(5, 't2'),
      assistantCall(5, 'm3', 't2'),
    ]).folds;
    assert.deepEqual(kindsOf(enumerateDialogueEntities(folds)), [
      ['body', 5], ['call', 5], ['call', 5], ['result', 5], ['result', 8],
    ]);
  });

  test('the calls and the result of a load message share one row, the call first', () => {
    const entities = enumerateDialogueEntities(dshFolds(sessionLog([loadMessage()])));
    assert.deepEqual(entities.map(entity => [entity.kind, entity.role, entity.mainCall]), [
      ['call', 'assistant', false], ['result', 'assistant', false],
    ]);
    assert.equal(entities[0].sourceOrdinal, entities[1].sourceOrdinal);
  });

  test('a call with no result is still an entity, and a result with no call is none', () => {
    const entities = enumerateDialogueEntities(claudeFolds(chain([
      userMessage({ uuid: 'u1', text: 'go', timestamp: ts(1) }),
      assistantToolUse({ uuid: 'a1', messageId: 'm1', toolUseId: 't1', name: 'Read', input: {}, timestamp: ts(2) }),
      toolResult({ uuid: 'r-ghost', toolUseId: 'no-such-call', content: 'orphan', timestamp: ts(3) }),
    ])));
    assert.deepEqual(entities.map(entity => [entity.kind, entity.sourceEntryId]), [['body', 'u1'], ['call', 'a1']]);
  });

  test('a bound that cuts the answer off keeps the asking call inside the capture', () => {
    const entries = chain([
      userMessage({ uuid: 'u1', text: 'go', timestamp: ts(1) }),
      assistantToolUse({ uuid: 'q1', messageId: 'm1', toolUseId: 't1', name: 'Ask', input: {}, timestamp: ts(2) }),
      toolResult({ uuid: 'r1', toolUseId: 't1', content: 'answered', timestamp: ts(3) }),
    ]);
    const upTo = 3;
    const bounded = observationsOf(entries).filter(observation => observation.sourceOrdinal < upTo);
    const entities = enumerateDialogueEntities(projectDialogue(bounded).folds);
    assert.deepEqual(entities.map(entity => [entity.kind, entity.sourceEntryId]), [['body', 'u1'], ['call', 'q1']]);
    assert.equal(entities[1].tool.result, null);
  });

  test('anything but an array of folds lists nothing', () => {
    assert.deepEqual(enumerateDialogueEntities(undefined), []);
    assert.deepEqual(enumerateDialogueEntities([]), []);
  });
});
