// What names each seq of a seal slot (`lib/harness/dsh/slot-labels.js`): the label of its event, which a carrier writes beside the seq so the agent that recalls a slot knows which event it is.
import test from 'node:test';
import assert from 'node:assert/strict';

import { labelSlots } from '../lib/harness/dsh/slot-labels.js';
import { CARRIER_WORDING } from '../lib/inner-seal/carrier.js';
import {
  assistantMessage, loadMessage, prunedResult, sessionLog, systemMessage, toolRegistryMessage, toolResult, userMessage,
} from './helpers/dsh-events.js';

const L = CARRIER_WORDING.labels;

const bySeqOf = log => new Map(log.map(event => [event.seq, event]));

test('each seq of a slot is labelled by its event: a user\'s own message user, an assistant message assistant, a tool result the name of the tool its call id names, any other message harness', () => {
  const ask = userMessage({ text: 'fix it' });
  const step = assistantMessage({ text: 'reading', toolCalls: [{ id: 'c1', name: 'read' }, { id: 'c2', name: 'todo_write' }] });
  const [first, second] = [toolResult({ callId: 'c2', text: 'ok' }), toolResult({ callId: 'c1', text: 'file' })];
  const registry = toolRegistryMessage({ additions: ['grep'] });
  // The log's seqs, in this order: the system head 0, the user's message 1, the step 2 with its results 3 and 4, the tool registry's message 5.
  const log = sessionLog([systemMessage(), ask, step, first, second, registry]);
  const slots = [{ seqs: [1] }, { seqs: [2, 3, 4, 5], step: { turn: 1, step: 1 } }, { seqs: [0] }];

  assert.deepEqual(labelSlots(slots, bySeqOf(log)), [
    { seqs: [1], labels: [L.user] },
    { seqs: [2, 3, 4, 5], step: { turn: 1, step: 1 }, labels: [L.assistant, 'todo_write', 'read', L.harness] },
    { seqs: [0], labels: [L.harness] },
  ]);
});

test('a message of the user/message type whose source is not the user\'s own is harness', () => {
  const log = sessionLog([userMessage({ text: 'hello', kind: 'skill' }), loadMessage()]);

  assert.deepEqual(labelSlots([{ seqs: [0] }, { seqs: [1] }], bySeqOf(log)).map(slot => slot.labels), [[L.harness], [L.harness]]);
});

test('a tool result takes its name from the call in any message of the log, a slot of its own included, and a pruner\'s replacement takes the name of the original it stands for', () => {
  const step = assistantMessage({ text: 'two calls', toolCalls: [{ id: 'c1', name: 'bash' }] });
  const original = toolResult({ callId: 'c1', text: 'long output' });
  const replacement = prunedResult(original);
  const log = sessionLog([step, original, replacement]);

  assert.deepEqual(labelSlots([{ seqs: [1, 2] }], bySeqOf(log))[0].labels, ['bash', 'bash'], 'the original and its replacement');
  assert.deepEqual(labelSlots([{ seqs: [2] }], bySeqOf(log))[0].labels, ['bash'], 'the result alone, its call in no slot');
});

test('a call id that two steps reuse names the tool of the result\'s own step, whether the steps share a turn or not', () => {
  for (const [why, first, second] of [
    ['two steps of one turn', { turn: 1, step: 1 }, { turn: 1, step: 2 }],
    ['one step number in two turns', { turn: 1, step: 1 }, { turn: 2, step: 1 }],
  ]) {
    const log = sessionLog([
      assistantMessage({ text: 'reading', toolCalls: [{ id: 'call_0', name: 'read' }], ...first }),
      toolResult({ callId: 'call_0', text: 'file', ...first }),
      assistantMessage({ text: 'noting', toolCalls: [{ id: 'call_0', name: 'todo_write' }], ...second }),
      toolResult({ callId: 'call_0', text: 'ok', ...second }),
    ]);

    assert.deepEqual(labelSlots([{ seqs: [0, 1] }, { seqs: [2, 3] }], bySeqOf(log)).map(slot => slot.labels), [[L.assistant, 'read'], [L.assistant, 'todo_write']], why);
  }
});

test('an earlier step\'s original result and its pruner\'s replacement keep that step\'s tool name when a later step reuses the call id', () => {
  const original = toolResult({ callId: 'call_0', text: 'long output', step: 1 });
  const log = sessionLog([
    assistantMessage({ text: 'reading', toolCalls: [{ id: 'call_0', name: 'read' }], step: 1 }),
    original,
    assistantMessage({ text: 'noting', toolCalls: [{ id: 'call_0', name: 'todo_write' }], step: 2 }),
    toolResult({ callId: 'call_0', text: 'ok', step: 2 }),
    prunedResult(original),
  ]);

  assert.deepEqual(labelSlots([{ seqs: [1, 4] }], bySeqOf(log))[0].labels, ['read', 'read'], 'the original and its replacement');
  assert.deepEqual(labelSlots([{ seqs: [3] }], bySeqOf(log))[0].labels, ['todo_write'], 'the later step\'s own result');
});

test('the slots handed in are left as they were and each answer keeps the fields of its slot', () => {
  const log = sessionLog([userMessage({ text: 'fix it' })]);
  const slots = [{ seqs: [0], step: { turn: 1, step: 2 } }];
  const copy = structuredClone(slots);

  const labelled = labelSlots(slots, bySeqOf(log));

  assert.deepEqual(slots, copy);
  assert.deepEqual(labelled[0].step, { turn: 1, step: 2 });
  assert.deepEqual(labelled[0].seqs, [0]);
});
