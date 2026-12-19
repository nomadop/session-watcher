// The DSH adapter of the recall judge (`lib/harness/dsh/recall-entries.js`): the neutral entry each session event translates to, which the seal chain (`test/inner-seal.seal-chain.test.js`) and the recall feed (`test/inner-seal.recall-feed.test.js`) read.
// The judge the entries feed is the cases of `test/recall-judge.test.js`; the readers that put the adapter and the neutral layer to use are those of `test/dsh.source-driver.test.js` and `test/dsh.inner-monitor-settlement-recall.test.js`.
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  callIdentityOf, carrierFactOf, createFoldInputs, createRecallEntries, isOriginalSuccess, recallReadOf, requestFactOf, stepKey,
} from '../lib/harness/dsh/recall-entries.js';
import { callUsageOf, foldInputOf, reduceDshEvent } from '../lib/harness/dsh/transcript-observation.js';
import { createRecallFeed } from '../lib/inner-seal/recall-feed.js';
import { createSealChain } from '../lib/inner-seal/seal-chain.js';
import { judgeOf } from '../lib/recall-judge.js';
import { fingerprintsOf, lineStateOf } from '../lib/carrier-state-table.js';
import {
  assistantMessage, continueCheckpoint, ignorableEvent, innerAttempt, innerCall, innerSealCarrier, prunedResult, readBlockRecord, readOverlapRecord, readResult, skillResult, toolCall, toolResult, userMessage,
} from './helpers/dsh-events.js';
import { PRUNED_CARRIER, PRUNED_FILE, PRUNED_LINES, SESSION, clear, fileRead, opening, pricedSeal, readCall, rereadStep, stepOf } from './helpers/dsh-settlement.js';
import { lookupOf, recordOf } from './helpers/attribution-records.js';
import { attributionReaderOf } from '../dsh/src/attribution-reader.js';
import { prunedRecordOf } from '../lib/inner-seal/carrier-data.js';

// The adapter and the seal chain over its entries: each event's translation with what the chain says of it.
const adapterOf = () => {
  const entries = createRecallEntries({ sessionId: SESSION });
  const chain = createSealChain();
  return (event) => {
    const { entry } = entries.push(event, foldInputOf(event));
    return { entry, ...chain.push(entry) };
  };
};
// What each event of `events` translates to, as `{ entry, sealed, seal }` in order.
const pushed = (events) => {
  const push = adapterOf();
  return events.map(push);
};
const entryOf = event => pushed([event])[0].entry;
// The entries of `events` fed to a feed whose Attribution Records are `recordOf`'s, answering the judge's touch of each in order.
const feedOver = ({ recordOf: recordFor } = {}) => {
  const entries = createRecallEntries({ sessionId: SESSION });
  const feed = createRecallFeed({ recordOf: recordFor });
  return event => feed.push(entries.push(event, foldInputOf(event)).entry).touched;
};
const file = id => ({ id, name: 'read', arguments: JSON.stringify({ file_path: 'a.js' }) });
// The carrier a seal of these fixtures translates to: one that writes no line and no skill and prunes none.
const NO_CHANGE = { written: [], skills: [], pruned: { files: [], skills: [] } };

// A committed seal over `range` whose attempt record is given by `attempt`: the three events a seal leaves, with the call record and the carrier made to cite one another.
function sealOf(range, { attempt = innerAttempt({ range: range.map(event => event.seq) }) } = {}) {
  const seqs = range.map(event => event.seq);
  const call = innerCall({ range: seqs, attempt: attempt.seq, endedAt: 1_700_000_100_000 });
  const carrier = innerSealCarrier({ sourceEventSeqs: [call.seq, ...seqs], slots: [{ seqs: [seqs[0]], text: 'summary' }] });
  return { start: attempt, call, carrier, events: [attempt, call, carrier] };
}

test('stepKey names the step by its turn and step', () => {
  assert.equal(stepKey({ turn: 2, step: 3 }), '2:3');
  assert.notEqual(stepKey({ turn: 2, step: 3 }), stepKey({ turn: 3, step: 2 }));
});

test('a main call translates to its request: the step it is in and each tool-call block with the event an event read names, the same session\'s only', () => {
  const calls = [
    readCall('a', 7), readCall('b', 8, { name: 'session_event_read' }), readCall('c', 9, { sessionId: SESSION }), readCall('d', 10, { sessionId: 'another-session' }),
    file('e'), { id: 'f', name: 'sw_event_read', arguments: '{' }, { id: 'g', name: 'sw_event_read', arguments: JSON.stringify({ seq: -1 }) },
  ];
  const request = assistantMessage({ text: 'reading', turn: 2, step: 3, toolCalls: calls });

  const entry = entryOf(request);

  assert.deepEqual(entry, {
    seq: request.seq,
    request: { step: '2:3', calls: [{ id: 'a', event: 7 }, { id: 'b', event: 8 }, { id: 'c', event: 9 }, { id: 'd' }, { id: 'e' }, { id: 'f' }, { id: 'g' }] },
  });
});

test('a main call with no tool-call block is a request of no call, and any other event is its seq alone', () => {
  assert.deepEqual(entryOf(assistantMessage({ text: 'plain' })).request.calls, []);
  for (const event of [userMessage({ text: 'ask' }), ignorableEvent({ type: 'plugin:session-watcher/inner-mode', data: { v: 1 } })]) {
    assert.deepEqual(entryOf(event), { seq: event.seq });
  }
});

test('a tool dispatch translates to its step and call id, and an answer to the same, the id its observations carry, its skip and whether it is ok: only the code the loop gives a call it never dispatched makes a skip', () => {
  const dispatch = toolCall({ turn: 2, step: 3, callId: 'a', name: 'read', arguments: '{}' });
  const answer = toolResult({ turn: 2, step: 3, callId: 'a', text: 'text' });
  const skipped = toolResult({ turn: 2, step: 3, callId: 'b', text: 'aborted', isError: true, error: { name: 'AbortError', code: 'ABORTED_BEFORE_DISPATCH' } });
  const failed = toolResult({ turn: 2, step: 3, callId: 'c', text: 'failed', isError: true, error: { name: 'Error', code: 'EXEC_FAILED' } });

  assert.deepEqual(entryOf(dispatch), { seq: dispatch.seq, dispatch: { step: '2:3', callId: 'a' } });
  assert.deepEqual(entryOf(answer), { seq: answer.seq, result: { step: '2:3', callId: 'a', toolUseId: '2:3:a', ok: true, text: 'text' } });
  assert.deepEqual(entryOf(skipped), { seq: skipped.seq, result: { step: '2:3', callId: 'b', toolUseId: '2:3:b', skipped: true } });
  assert.deepEqual(entryOf(failed), { seq: failed.seq, result: { step: '2:3', callId: 'c', toolUseId: '2:3:c' } });
  assert.equal('skipped' in entryOf(answer).result, false);
});

test('S13 a dispatch names the state item its call stands for and whether it reads or writes it, with the reading bound to the call where it reads: the table\'s identification, a git read by its wide shape included, and no item for any other call', () => {
  const stateOf = (name, args) => {
    const { state } = entryOf(toolCall({ callId: 'a', name, arguments: JSON.stringify(args) })).dispatch;
    return state === undefined ? undefined : { key: state.key, operation: state.operation, reads: typeof state.read === 'function' };
  };

  assert.deepEqual(stateOf('working_directory', {}), { key: 'workingDirectory', operation: 'read', reads: true });
  assert.deepEqual(stateOf('working_directory', { cd: '/repo' }), { key: 'workingDirectory', operation: 'write', reads: false });
  assert.deepEqual(stateOf('list_agents', {}), { key: 'subagents', operation: 'read', reads: true });
  assert.deepEqual(stateOf('list_agents', { scope: 'descendants' }), { key: 'subagents', operation: 'read', reads: true }, 'the reading refuses a listing it cannot prove, the identification keeps the call');
  assert.deepEqual(stateOf('job_list', {}), { key: 'jobs', operation: 'read', reads: true });
  assert.deepEqual(stateOf('todo_write', { todos: [] }), { key: 'todos', operation: 'write', reads: false });
  assert.deepEqual(stateOf('bash', { command: 'git status -sb' }), { key: 'git', operation: 'read', reads: true });
  for (const [name, args] of [['bash', { command: 'ls' }], ['bash', { command: 'git commit -m x' }], ['read', { file_path: 'a.js' }], ['grep', {}]]) assert.equal(stateOf(name, args), undefined, name);
});

test('S13 an original answer gives its single text block as its text, and no other answer gives one: an answer the host marked an error, one of several blocks and one whose block is no text have none', () => {
  const textOf = event => entryOf(event).result.text;
  const failed = toolResult({ callId: 'f', text: 'failed', isError: true, error: { name: 'Error', code: 'EXEC_FAILED' } });
  const several = toolResult({ callId: 's', text: 'one' });
  several.data.message.content.push({ type: 'text', text: 'two' });
  const image = toolResult({ callId: 'i', text: 'one' });
  image.data.message.content = [{ type: 'image', data: 'AAAA', mimeType: 'image/png' }];

  assert.equal(textOf(toolResult({ callId: 'a', text: 'the answer' })), 'the answer');
  for (const [why, event] of [['an error', failed], ['two blocks', several], ['an image block', image]]) assert.equal('text' in entryOf(event).result, false, why);
});

test('a read block record translates to its step and call id where it is an ignorable event of the shape the guard writes, and no other record does', () => {
  const record = readBlockRecord({ callId: 'a', turn: 2, step: 3 });
  const unreadable = readBlockRecord({ callId: 'a' });
  delete unreadable.data.last;
  const unwritten = { ...readBlockRecord({ callId: 'a' }), ignorable: undefined };

  assert.deepEqual(entryOf(record), { seq: record.seq, block: { step: '2:3', callId: 'a' } });
  for (const [why, event] of [['a record that does not read as one', unreadable], ['an event no plugin wrote', unwritten], ['a read overlap record', readOverlapRecord({ callId: 'a' })]]) {
    assert.deepEqual(entryOf(event), { seq: event.seq }, why);
  }
});

// The entries of `events` after an opening seal, fed to a judge: whether the last event touched a request, and the verdict on the latest request touched.
function judgedAfterSeal(events) {
  const push = feedOver();
  const answers = [...opening().events, ...events].map(push);
  return { touched: answers.at(-1) !== undefined, verdict: judgeOf(answers.findLast(answer => answer !== undefined).sample) };
}

test('the judge follows a block record that names the latest request\'s step and turn alone, through the entries the adapter gives it', () => {
  const calls = [file('a')];
  const judged = record => judgedAfterSeal([assistantMessage({ toolCalls: calls }), toolCall({ callId: 'a', name: 'read', arguments: calls[0].arguments }), record]);

  assert.deepEqual(judged(readBlockRecord({ callId: 'a' })), { touched: true, verdict: 'pure' });
  assert.deepEqual(judged(readBlockRecord({ callId: 'a', step: 2 })), { touched: false, verdict: 'unknown' }, 'another step');
  assert.deepEqual(judged(readBlockRecord({ callId: 'a', turn: 2 })), { touched: false, verdict: 'unknown' }, 'another turn');
});

test('a read overlap record is no block: the request it names is judged as it was without it, beside the blocks that make it pure or the one that leaves the other call unsettled', () => {
  const calls = [file('a'), file('b')];
  const request = assistantMessage({ toolCalls: calls });
  const dispatched = calls.map(({ id, name, arguments: args }) => toolCall({ callId: id, name, arguments: args }));
  const overlaps = calls.map(({ id }) => readOverlapRecord({ callId: id }));
  const blocks = calls.map(({ id }) => readBlockRecord({ callId: id }));

  assert.deepEqual(judgedAfterSeal([request, ...dispatched, ...overlaps]), { touched: false, verdict: 'unknown' });
  assert.equal(judgedAfterSeal([request, ...dispatched, ...blocks, ...overlaps]).verdict, 'pure', 'beside the blocks that make it pure');
  assert.equal(judgedAfterSeal([request, ...dispatched, blocks[0], ...overlaps]).verdict, 'unknown', 'one call blocked and the other only overlapped');
});

test('an event that opens an epoch translates with the mark, and an ordinary one without it', () => {
  const checkpoint = continueCheckpoint({ token: 'amber-falcon', startSeq: 0, endSeq: 0 });
  assert.deepEqual(entryOf(checkpoint), { seq: checkpoint.seq, epochStart: true });
  assert.equal('epochStart' in entryOf(assistantMessage({ text: 'plain' })), false);
});

test('the records of a seal translate to the entry fields the chain reads, the carrier giving commit where it has the shape a seal commits, and no entry says it is sealed', () => {
  const work = assistantMessage({ text: 'work' });
  const sealed = sealOf([work]);
  const slotless = innerSealCarrier({ sourceEventSeqs: [sealed.call.seq, work.seq] });
  const noTail = innerAttempt({ range: [work.seq] });
  noTail.data.request.messages.tail = { role: 'user', content: 'not a list of blocks' };
  const unwritten = { ...innerAttempt({ range: [work.seq] }), ignorable: undefined };
  const unreadable = { ...innerCall({ range: [work.seq], attempt: sealed.start.seq }), ignorable: undefined };

  assert.deepEqual(entryOf(sealed.start), { seq: sealed.start.seq, attempt: true }, 'an attempt record');
  assert.deepEqual(entryOf(sealed.call), { seq: sealed.call.seq, call: { attempt: sealed.start.seq } });
  assert.deepEqual(entryOf(sealed.carrier), { seq: sealed.carrier.seq, commit: { call: sealed.call.seq }, carrier: NO_CHANGE });
  assert.deepEqual(entryOf(slotless), { seq: slotless.seq }, 'a carrier with no slots commits nothing');
  assert.deepEqual(entryOf(noTail), { seq: noTail.seq }, 'an attempt with a tail that is no message');
  assert.deepEqual(entryOf(unwritten), { seq: unwritten.seq }, 'an attempt no plugin wrote');
  assert.deepEqual(entryOf(unreadable), { seq: unreadable.seq }, 'a call record no plugin wrote');
  assert.equal(pushed([work, ...sealed.events]).every(({ entry }) => !('sealed' in entry)), true);
});

test('a carrier whose call record names an attempt of its own epoch is a seal, and so is a later one', () => {
  const { head, events: first, sealed } = opening();
  const second = pricedSeal([assistantMessage({ text: 'work', turn: 2, step: 1 })], 1);
  const out = pushed([...first, ...second.events]);
  const at = event => out[[...first, ...second.events].indexOf(event)];

  assert.equal(at(sealed.start).sealed, false, 'the attempt record is no seal');
  assert.equal(at(sealed.carrier).sealed, true);
  assert.equal(at(second.carrier).sealed, true, 'a later seal');
  assert.equal(at(head.request).sealed, false, 'a request before a seal is none');
});

test('a seal is none where its chain is not whole: an attempt that holds no message tail or no plugin wrote, a call record before its attempt, a carrier of no slots or that cites another call first', () => {
  const work = assistantMessage({ text: 'work' });
  const noTail = innerAttempt({ range: [work.seq] });
  noTail.data.request.messages.tail = { role: 'user', content: 'not a list of blocks' };
  const unwritten = { ...innerAttempt({ range: [work.seq] }), ignorable: undefined };
  const orphan = sealOf([work]);
  const whole = sealOf([work]);
  const slotless = innerSealCarrier({ sourceEventSeqs: [whole.call.seq, work.seq] });
  const citing = innerSealCarrier({ sourceEventSeqs: [work.seq, whole.call.seq], slots: [{ seqs: [work.seq], text: 'summary' }] });

  assert.equal(pushed([work, ...sealOf([work], { attempt: noTail }).events]).at(-1).sealed, false, 'an attempt with a tail that is no message');
  assert.equal(pushed([work, ...sealOf([work], { attempt: unwritten }).events]).at(-1).sealed, false, 'an attempt no plugin wrote');
  assert.equal(pushed([work, orphan.call, orphan.carrier]).at(-1).sealed, false, 'a call record before its attempt');
  assert.deepEqual(pushed([work, whole.start, whole.call, slotless]).at(-1), { entry: { seq: slotless.seq }, sealed: false }, 'a carrier with no slots');
  assert.equal(pushed([work, whole.start, whole.call, citing]).at(-1).sealed, false, 'a carrier that cites another call first');
  assert.equal(pushed([work, ...whole.events]).at(-1).sealed, true, 'the whole chain');
});

test('a call record that names an attempt a second time takes the seal from the carrier that cites it alone', () => {
  const work = assistantMessage({ text: 'work' });
  const sealed = sealOf([work]);
  const again = innerCall({ range: [work.seq], attempt: sealed.start.seq, endedAt: 1_700_000_200_000 });
  const first = innerSealCarrier({ sourceEventSeqs: [sealed.call.seq, work.seq], slots: [{ seqs: [work.seq], text: 'summary' }] });
  const second = innerSealCarrier({ sourceEventSeqs: [again.seq, work.seq], slots: [{ seqs: [work.seq], text: 'summary' }] });

  assert.equal(pushed([work, sealed.start, sealed.call, again, first]).at(-1).sealed, false);
  assert.equal(pushed([work, sealed.start, sealed.call, again, second]).at(-1).sealed, true);
});

test('an epoch boundary clears the chain: the attempt of one epoch has no carrier in the next', () => {
  const work = assistantMessage({ text: 'work' });
  const sealed = sealOf([work]);
  const checkpoint = continueCheckpoint({ token: 'amber-falcon' });
  const next = assistantMessage({ text: 'next', turn: 2 });
  const after = pushed([work, ...sealed.events, checkpoint, next]);

  assert.deepEqual(after.at(-2), { entry: { seq: checkpoint.seq, epochStart: true }, sealed: false });
  assert.equal(after.at(-1).sealed, false);

  const split = sealOf([work]);
  assert.equal(pushed([work, split.start, checkpoint, split.call, split.carrier]).at(-1).sealed, false, 'a carrier of the epoch after its attempt');
  const fresh = sealOf([next]);
  assert.equal(pushed([work, split.start, checkpoint, next, ...fresh.events]).at(-1).sealed, true, 'a whole chain of the new epoch');
});

// ── Calls and answers ────────────────────────────────────────────────────────

const readOf = (id, filePath = 'a.js', extra = {}) => ({ id, name: 'read', arguments: JSON.stringify({ file_path: filePath, ...extra }) });
const skillOf = (id, name = 'tidy') => ({ id, name: 'skill', arguments: JSON.stringify({ name }) });
const LINES = [[4, 'alpha'], [5, 'beta']];
// The answer entry `make()` translates to after a request of `calls` in step 1:1, built after the request so the seqs run in log order.
function answerEntry(calls, make) {
  const request = assistantMessage({ toolCalls: calls });
  return pushed([request, make()]).at(-1).entry.result;
}

test('a call of the skill tool names the skill it loads, and a call of any other tool names no resource: a read names no file whatever path it gives, and arguments that name no skill name none', () => {
  const request = assistantMessage({
    toolCalls: [
      readOf('a', 'a.js', { offset: 3 }), readOf('b', '/abs/b.js'), skillOf('d'), skillOf('e', 'other-skill'),
      { id: 'f', name: 'grep', arguments: JSON.stringify({ file_path: 'a.js', name: 'tidy' }) },
      { id: 'g', name: 'read', arguments: '{' }, { id: 'h', name: 'read', arguments: 'null' }, { id: 'i', name: 'read', arguments: '{}' },
      { id: 'j', name: 'skill', arguments: '{}' }, { id: 'k', name: 'skill', arguments: JSON.stringify({ name: '' }) },
      { id: 'l', name: 'skill', arguments: JSON.stringify({ name: 3 }) },
    ],
  });

  assert.deepEqual(entryOf(request).request.calls, [
    { id: 'a' }, { id: 'b' }, { id: 'd', skill: 'tidy' }, { id: 'e', skill: 'other-skill' }, { id: 'f' }, { id: 'g' }, { id: 'h' }, { id: 'i' }, { id: 'j' }, { id: 'k' }, { id: 'l' },
  ]);
});

test('an answer translates to the call it names, the id the observations of the call carry, ok and its text, and to nothing else of what it returned: a read, a skill load and another tool\'s answer name no file and no window', () => {
  const calls = [readOf('r'), skillOf('s'), { id: 'w', name: 'grep', arguments: '{}' }];
  const answers = [readResult({ callId: 'r', path: '/repo/a.js', lines: LINES }), skillResult({ callId: 's' }), toolResult({ callId: 'w', text: 'plain' })];

  const results = pushed([assistantMessage({ toolCalls: calls }), ...answers]).slice(1).map(({ entry }) => entry.result);

  assert.deepEqual(results.map(({ text, ...identity }) => identity), ['r', 's', 'w'].map(callId => ({ step: '1:1', callId, toolUseId: `1:1:${callId}`, ok: true })));
  assert.deepEqual(results.map(({ text }) => text), answers.map(answer => answer.data.message.content[0].text));
});

test('the id of an answer is the id the observation of its result carries, and the one a call of the same step in another turn has otherwise', () => {
  const answer = toolResult({ turn: 3, step: 2, callId: 'a', text: 'text' });
  const [observation] = reduceDshEvent(answer).observations;

  assert.equal(entryOf(answer).result.toolUseId, observation.toolUseId);
  assert.notEqual(entryOf(toolResult({ turn: 4, step: 2, callId: 'a', text: 'text' })).result.toolUseId, observation.toolUseId);
  assert.notEqual(entryOf(toolResult({ turn: 3, step: 3, callId: 'a', text: 'text' })).result.toolUseId, observation.toolUseId);
});

test('an answer is ok only as the original success of its call: not where the host marked it an error or it carries an error, and one that a shell gave with a non-zero exit is, as the host does not mark it', () => {
  const meta = { path: '/repo/a.js', offset: 4, lines: [{ number: 4, text: 'alpha' }], totalLines: 5 };
  const cases = [
    ['an answer', toolResult({ callId: 'r', text: 'alpha', meta }), true],
    ['an answer with no meta', toolResult({ callId: 'r', text: 'alpha' }), true],
    ['a shell answer of a non-zero exit the host did not mark', toolResult({ callId: 'r', text: 'exit 2', meta: { exitCode: 2 } }), true],
    ['an error that is null', toolResult({ callId: 'r', text: 'alpha', error: null }), true],
    ['an answer marked as an error', toolResult({ callId: 'r', text: 'Error: not found', isError: true, meta }), false],
    ['an answer that carries an error', toolResult({ callId: 'r', text: 'alpha', error: { name: 'FsError', code: 'FS_NOT_FOUND' }, meta }), false],
    ['the answer of a call the loop never dispatched', toolResult({ callId: 'r', text: 'aborted', isError: true, error: { name: 'AbortError', code: 'ABORTED_BEFORE_DISPATCH' } }), false],
  ];

  for (const [why, event, ok] of cases) {
    assert.equal('ok' in entryOf(event).result, ok, why);
    assert.equal(isOriginalSuccess(event), ok, `${why}, as the decoder the other readers share`);
  }
});

test('a replacement of a result is no answer: it gives no result entry, and its decoder says it is no original success', () => {
  const answer = readResult({ callId: 'r', path: '/repo/a.js', lines: LINES });
  const replaced = prunedResult(answer);

  assert.deepEqual(entryOf(replaced), { seq: replaced.seq });
  assert.equal(isOriginalSuccess(replaced), false);
  assert.equal(isOriginalSuccess(answer), true);
});

test('an event that names no valid call gives no dispatch, block or result, and keeps its seq: a turn or step that is no index, a call id that is missing, empty or no text', () => {
  const sources = [
    ['a tool result', toolResult({ callId: 'a', text: 'text' }), data => data.message, 'toolCallId', 'result'],
    ['a tool call', toolCall({ callId: 'a', name: 'read' }), data => data, 'callId', 'dispatch'],
    ['a read block record', readBlockRecord({ callId: 'a' }), data => data, 'callId', 'block'],
  ];
  const altered = (event, change) => {
    const copy = structuredClone(event);
    change(copy.data);
    return copy;
  };
  const ids = [['no call id', undefined], ['an empty call id', ''], ['a call id that is no text', 7]];
  const indexes = [['no turn', 'turn', undefined], ['a turn that is no integer', 'turn', 1.5], ['a negative step', 'step', -1], ['a step that is text', 'step', '1'], ['no step', 'step', undefined]];

  for (const [what, event, holder, field, key] of sources) {
    assert.ok(key in entryOf(event), `${what} as it is`);
    for (const [why, value] of ids) {
      const bad = altered(event, (data) => { if (value === undefined) delete holder(data)[field]; else holder(data)[field] = value; });
      assert.deepEqual(entryOf(bad), { seq: bad.seq }, `${what} with ${why}`);
    }
    for (const [why, name, value] of indexes) {
      const bad = altered(event, (data) => { if (value === undefined) delete data[name]; else data[name] = value; });
      assert.deepEqual(entryOf(bad), { seq: bad.seq }, `${what} with ${why}`);
    }
  }
});

test('a hand-made tool call with no call id gives no dispatch, and the judge follows no call by an event that names none: two events of fields that join to one text are not one call', () => {
  const request = assistantMessage({ toolCalls: [readOf('a')] });
  delete request.data.turn;
  const handMade = toolCall({ callId: 'a', name: 'read', arguments: readOf('a').arguments });
  delete handMade.data.callId;
  const unkeyed = toolResult({ callId: 'a', text: 'plain' });
  delete unkeyed.data.turn;
  const emptyRequest = assistantMessage({ toolCalls: [{ id: '', name: 'read', arguments: '{}' }], step: 2 });
  const emptyId = toolResult({ callId: '', text: 'plain', step: 2 });

  assert.equal(entryOf(request).request.step, 'undefined:1', 'the step the request and the answer without a turn would both join to');
  assert.deepEqual(entryOf(handMade), { seq: handMade.seq });
  const push = feedOver();
  for (const event of opening().events) push(event);
  assert.notEqual(push(request), undefined, 'the request is followed');
  assert.equal(push(handMade), undefined, 'a call with no id');
  assert.equal(push(unkeyed), undefined, 'an answer with no turn');
  assert.notEqual(push(emptyRequest), undefined, 'a request with a call of no id');
  assert.equal(push(emptyId), undefined, 'an answer with an empty call id');
});

test('the adapter keeps nothing between events: the entry of an event is the same alone, after a request that names its call and in any order', () => {
  const calls = [readOf('r'), skillOf('s')];
  const request = assistantMessage({ toolCalls: calls });
  const dispatched = calls.map(({ id, name, arguments: args }) => toolCall({ callId: id, name, arguments: args }));
  const answers = [readResult({ callId: 'r', path: '/repo/a.js', lines: LINES }), skillResult({ callId: 's' })];
  const events = [request, ...dispatched, ...answers, prunedResult(answers[0])];
  const alone = events.map(event => entryOf(event));

  assert.deepEqual(pushed(events).map(({ entry }) => entry), alone);
  assert.deepEqual(pushed([...events].reverse()).map(({ entry }) => entry).reverse(), alone);
  assert.deepEqual(events.map(createFoldInputs({ sessionId: SESSION })).map(({ lane }) => lane), alone, 'the lane the Source driver makes of each');
});

test('a carrier translates to the lines it writes, the ones it leaves out of its text with them, the text of each line as written, the skills it writes and what it pruned', () => {
  const carrier = innerSealCarrier({
    sourceEventSeqs: [0, 1],
    slots: [{ seqs: [0], text: 'summary' }],
    changes: {
      paths: [{ path: '/repo/a.js', write: [[7, 'one'], [8, 'two  ']], omit: [8] }, { path: '/repo/b.js', write: [[3, 'three']] }],
      skills: [{ name: 'kept', text: 'body' }, { name: 'gone', removed: true }],
    },
    data: { pruned: prunedRecordOf({ files: [{ path: '/repo/a.js', tier: 'S', lines: [[9, 'cut one'], [12, 'cut two']] }], skills: [{ name: 'tidy' }] }) },
  });

  assert.deepEqual(entryOf(carrier).carrier, {
    written: [{ path: '/repo/a.js', lines: ['one', 'two  '] }, { path: '/repo/b.js', lines: ['three'] }],
    skills: ['kept'],
    pruned: { files: [{ path: '/repo/a.js', lines: ['cut one', 'cut two'] }], skills: ['tidy'] },
  });
});

test('S9 a carrier translates to the state block it shows as it stands, whatever its shape, and one that shows none to none: the judge reads what the block holds', () => {
  const state = { asOfSeq: 9, items: { workingDirectory: { value: '/repo' }, jobs: { value: [], unchanged: true } } };
  const carrierOf = changes => innerSealCarrier({ sourceEventSeqs: [0, 1], slots: [{ seqs: [0], text: 'summary' }], changes });

  assert.equal(entryOf(carrierOf({ state })).carrier.state, state);
  assert.equal(entryOf(carrierOf({ state: 'malformed' })).carrier.state, 'malformed');
  assert.equal('state' in entryOf(carrierOf({})).carrier, false);
});

test('a carrier with no pruned record, or one whose field fails its shape, translates with two empty lists of pruned, and one with no skill of its own with no skill', () => {
  const empty = { written: [{ path: '/repo/a.js', lines: ['one'] }], skills: [], pruned: { files: [], skills: [] } };
  const badTier = { files: [{ path: '/repo/a.js', tier: 'Z', lines: [[1, 'x']] }], skills: [] };
  const oneBad = { files: [{ path: '/repo/a.js', tier: 'S', lines: [[1, 'x']] }, { path: '/repo/b.js', tier: 'S', lines: [] }], skills: [{ name: 'tidy' }] };
  for (const data of [{}, { pruned: { files: [], skills: [] } }, { pruned: badTier }, { pruned: oneBad }, { pruned: 'oops' }, { pruned: null }]) {
    const carrier = innerSealCarrier({ sourceEventSeqs: [0, 1], slots: [{ seqs: [0], text: 'summary' }], changes: { paths: [{ path: '/repo/a.js', write: [[1, 'one']] }] }, data });
    assert.deepEqual(entryOf(carrier).carrier, empty, JSON.stringify(data));
  }
});

test('only a committed replacement of the carrier shape updates the tables: an append, a source that is no carried evidence and a message that is no carrier translate with no carrier', () => {
  const changes = { paths: [{ path: '/repo/a.js', write: [[1, 'one']] }] };
  const make = fields => innerSealCarrier({ sourceEventSeqs: [0, 1], slots: [{ seqs: [0], text: 'summary' }], changes, ...fields });
  const cases = [
    ['a carrier that appends', { ...make(), surfaceOp: 'append' }],
    ['a carrier with no paths', innerSealCarrier({ sourceEventSeqs: [0, 1] })],
    ['a path entry with no path', make({ changes: { paths: [{ path: '', write: [[1, 'one']] }] } })],
    ['a line that is no text', make({ changes: { paths: [{ path: '/repo/a.js', write: [[1, 5]] }] } })],
    ['a skill with no text', make({ changes: { paths: [], skills: [{ name: 'kept' }] } })],
    ['a user message', userMessage({ text: 'ask' })],
    ['a checkpoint', continueCheckpoint({ token: 'amber-falcon' })],
  ];
  assert.ok('carrier' in entryOf(make()), 'the sound shape is one');
  for (const [why, event] of cases) assert.equal('carrier' in entryOf(event), false, why);
});

// ── The decoders and the entries they make ───────────────────────────────────

// A log with a seal that pruned lines of a file, then a request of every call the adapter tells apart (a file read, a skill load, an event read, another tool) and its answers: the reads and the load succeed, one read fails, the load of a second skill fails, and the answer of a call no request names follows.
function decodedLog() {
  const log = opening({ carrier: PRUNED_CARRIER });
  const calls = [fileRead('f', PRUNED_FILE), fileRead('g', 'b.js'), fileRead('u', 'unresolvable.js'), skillOf('s'), skillOf('t', 'notes'), readCall('e', log.ask.seq), { id: 'w', name: 'grep', arguments: '{}' }];
  const answerOf = ({ id }) => {
    if (id === 'f') return readResult({ callId: id, turn: 2, step: 1, path: PRUNED_FILE, lines: PRUNED_LINES });
    if (id === 'g') return toolResult({ turn: 2, step: 1, callId: id, text: 'Error: not found', isError: true });
    if (id === 's') return skillResult({ callId: id, turn: 2, step: 1 });
    if (id === 't') return skillResult({ callId: id, turn: 2, step: 1, ok: false });
    return toolResult({ turn: 2, step: 1, callId: id, text: 'plain' });
  };
  const step = stepOf({ turn: 2, step: 1, calls, answerOf });
  const stray = toolResult({ turn: 2, step: 1, callId: 'unnamed', text: 'plain' });
  const plain = userMessage({ text: 'ask' });
  return { log, step, events: [...log.events, plain, ...step.events, stray] };
}

test('the decoders the other readers share give each event the facts the adapter\'s entry holds, over a log that has every kind of call, answer and carrier: the carrier, the request, the call of an answer and its id, and whether the answer proves anything', () => {
  const { events } = decodedLog();
  const entries = createRecallEntries({ sessionId: SESSION });
  const seen = { carrier: 0, noCarrier: 0, request: 0, result: 0, ok: 0 };

  for (const event of events) {
    const { entry } = entries.push(event, foldInputOf(event));
    const carrier = carrierFactOf(event);
    assert.deepEqual('carrier' in entry ? entry.carrier : null, carrier, `the carrier of ${event.type} ${event.seq}`);
    seen[carrier === null ? 'noCarrier' : 'carrier'] += 1;
    if (entry.request !== undefined) {
      assert.deepEqual(entry.request, requestFactOf(event, { sessionId: SESSION }), 'the request');
      seen.request += 1;
    }
    if (entry.result !== undefined) {
      const { toolUseId, ok, text: _text, ...call } = entry.result;
      const identity = callIdentityOf(event.data, event.data.message.toolCallId);
      assert.deepEqual(call, { step: identity.step, callId: identity.callId }, `the call of the answer of ${call.callId}`);
      assert.equal(toolUseId, reduceDshEvent(event).observations[0].toolUseId, 'the id');
      assert.equal(toolUseId, identity.toolUseId, 'the id the decoder gives');
      assert.equal(ok === true, isOriginalSuccess(event), 'ok');
      seen.result += 1;
      seen.ok += ok === true ? 1 : 0;
    }
  }
  assert.deepEqual(seen.carrier, 1);
  assert.ok(seen.noCarrier > 1 && seen.request === 2 && seen.result > 4 && seen.result - seen.ok === 2, `the log holds each kind of fact ${JSON.stringify(seen)}`);
});

test('callIdentityOf is the identity of a call by the parts the reducer checks, and null where one of them fails: no key is made of a part that is no index or no id', () => {
  assert.deepEqual(callIdentityOf({ turn: 2, step: 3 }, 'a'), { step: '2:3', callId: 'a', toolUseId: '2:3:a' });
  assert.deepEqual(callIdentityOf({ turn: 0, step: 0 }, 'a'), { step: '0:0', callId: 'a', toolUseId: '0:0:a' });
  for (const [data, id] of [[{ step: 3 }, 'a'], [{ turn: 2 }, 'a'], [{ turn: -1, step: 3 }, 'a'], [{ turn: 2, step: 3.5 }, 'a'], [{ turn: '2', step: 3 }, 'a'], [{ turn: 2, step: 3 }, ''], [{ turn: 2, step: 3 }, undefined], [{ turn: 2, step: 3 }, 4], [undefined, 'a']]) {
    assert.equal(callIdentityOf(data, id), null, JSON.stringify({ data, id }));
  }
});

test('the carrier decoder holds no state: a carrier reads the same where no other event came before it', () => {
  assert.deepEqual(carrierFactOf(decodedLog().log.sealed.carrier), {
    written: [{ path: PRUNED_FILE, lines: ['alpha'] }], skills: [], pruned: { files: [{ path: PRUNED_FILE, lines: ['beta', 'gamma'] }], skills: [] },
  });
});

// The verdict on the latest request `build(sealed)` ends with, after a seal whose carrier carries `carrier`, the log fed through the adapter and a feed whose Attribution Records are those `recordOf` answers.
function verdictAfterSealing(carrier, build, options) {
  const sealed = opening({ carrier });
  const push = feedOver(options);
  const answers = [...sealed.events, ...build(sealed)].map(push);
  return judgeOf(answers.findLast(answer => answer !== undefined).sample);
}
const PRUNED_A = {
  changes: { paths: [{ path: '/repo/a.js', write: [[1, 'carried']] }], skills: [{ name: 'notes', text: 'body' }] },
  data: { pruned: prunedRecordOf({ files: [{ path: '/repo/a.js', tier: 'S', lines: [[7, 'cut']] }], skills: [{ name: 'tidy' }] }) },
};
// A request of one call and its dispatch and answer, in step 1 of turn 2.
const asking = (call, answer) => [assistantMessage({ turn: 2, step: 1, toolCalls: [call] }), toolCall({ turn: 2, step: 1, callId: call.id, name: call.name, arguments: call.arguments }), answer()];
const plainAnswer = () => toolResult({ turn: 2, step: 1, callId: 'r', text: 'text' });

test('the judge reads an answer by the Attribution Record of its call, asked by the id the adapter gives it, whatever the tool: a pruned line returned is a recall, and the lines of another file, a line of no state, a write, no record and no reader are none', () => {
  const verdict = (record, { tool = readOf('r'), at = '2:1:r', answer = plainAnswer, withReader = true } = {}) => verdictAfterSealing(
    PRUNED_A, () => asking(tool, answer), withReader ? { recordOf: lookupOf({ [at]: record }) } : undefined,
  );
  const returned = (...lines) => recordOf({ read: [{ path: '/repo/a.js', lines, first: 2 }] });
  const bash = { id: 'r', name: 'bash', arguments: JSON.stringify({ command: 'sed -n 2p a.js' }) };

  assert.equal(verdict(returned('cut')), 'pure', 'the pruned line at a number of its own');
  assert.equal(verdict(returned('carried', 'cut')), 'pure', 'with a carried line');
  assert.equal(verdict(returned('cut'), { tool: bash }), 'pure', 'a call of the shell');
  assert.equal(verdict(returned('carried')), 'other', 'carried lines only');
  assert.equal(verdict(returned('cut', 'cut and more')), 'other', 'a line the tables do not hold');
  assert.equal(verdict(recordOf({ read: [{ path: '/repo/b.js', lines: ['cut'] }] })), 'other', 'another file');
  assert.equal(verdict(recordOf({ read: [{ path: '/repo/a.js', lines: ['cut'] }], write: [{ path: '/repo/a.js', lines: ['cut'] }] })), 'other', 'a call that sent lines too');
  assert.equal(verdict(recordOf()), 'other', 'an empty record');
  assert.equal(verdict(null), 'other', 'no record');
  assert.equal(verdict(returned('cut'), { at: '2:1:other' }), 'other', 'the record of another call');
  assert.equal(verdict(returned('cut'), { at: '2:2:r' }), 'other', 'the record of the call id of another step');
  assert.equal(verdict(returned('cut'), { withReader: false }), 'other', 'no reader of records');
  assert.equal(verdict(returned('cut'), { answer: () => toolResult({ turn: 2, step: 1, callId: 'r', text: 'Error: no', isError: true }) }), 'other', 'an answer the host marked as an error');
  assert.equal(verdict(returned('cut'), { answer: () => toolResult({ turn: 2, step: 1, callId: 'r', text: 'Error: no', error: { name: 'Error', code: 'EXEC_FAILED' } }) }), 'other', 'an answer that carries an error');
  assert.equal(verdict(returned('cut'), { tool: bash, answer: () => toolResult({ turn: 2, step: 1, callId: 'r', text: 'exit 1', meta: { exitCode: 1 } }) }), 'pure', 'a shell answer of a non-zero exit the host did not mark');
});

test('a call waits for its answer and a replacement of its result is no answer: the verdict is unknown before it, and the pruner\'s replacement of a failed answer settles nothing the answer did not', () => {
  const returned = recordOf({ read: [{ path: '/repo/a.js', lines: ['cut'], first: 2 }] });
  const options = { recordOf: lookupOf({ '2:1:r': returned }) };
  const failed = () => toolResult({ turn: 2, step: 1, callId: 'r', text: 'Error: no', isError: true });
  const call = readOf('r');

  assert.equal(verdictAfterSealing(PRUNED_A, () => asking(call, plainAnswer).slice(0, 2), options), 'unknown', 'dispatched, not answered');
  assert.equal(verdictAfterSealing(PRUNED_A, () => { const [request, dispatch, answer] = asking(call, failed); return [request, dispatch, answer, prunedResult(answer)]; }, options), 'other', 'the error answer, then its replacement');
  assert.equal(verdictAfterSealing(PRUNED_A, () => { const [request, dispatch, answer] = asking(call, plainAnswer); return [request, dispatch, prunedResult(answer), answer]; }, options), 'pure', 'a replacement that comes first answers nothing');
});

test('an event read of another session, and one whose arguments name no target, is judged by the record of its call as another tool\'s is, and an event read of this session by its target alone', () => {
  const returned = recordOf({ read: [{ path: '/repo/a.js', lines: ['cut'], first: 2 }] });
  const mixed = recordOf({ read: [{ path: '/repo/a.js', lines: ['cut', 'unnamed'], first: 2 }] });
  const verdict = (call, record) => verdictAfterSealing(PRUNED_A, () => asking(call, plainAnswer), { recordOf: lookupOf({ '2:1:r': record }) });
  const here = ({ ask }) => asking(readCall('r', ask.seq), plainAnswer);
  const elsewhere = readCall('r', 0, { sessionId: 'another-session' });
  const unusable = { id: 'r', name: 'sw_event_read', arguments: '{' };

  assert.equal(verdict(elsewhere, returned), 'pure');
  assert.equal(verdict(elsewhere, mixed), 'other');
  assert.equal(verdict(elsewhere, null), 'other');
  assert.equal(verdict(unusable, returned), 'pure');
  assert.equal(verdict(unusable, mixed), 'other');
  assert.equal(verdictAfterSealing(PRUNED_A, here, { recordOf: lookupOf({ '2:1:r': mixed }) }), 'pure', 'this session\'s by its target, whatever its record');
  assert.equal(verdictAfterSealing(PRUNED_A, here), 'pure', 'and with no reader');
});

test('the judge takes a skill load from the adapter: a pruned skill loaded again is a recall, a carried one, a failed load and an answer of the wrong step are none, and no record is asked', () => {
  const asked = [];
  const options = { recordOf: (toolUseId) => { asked.push(toolUseId); return null; } };
  const load = (name, answer) => verdictAfterSealing(PRUNED_A, () => asking(skillOf('r', name), answer), options);

  assert.equal(load('tidy', () => skillResult({ callId: 'r', turn: 2, step: 1 })), 'pure');
  assert.equal(load('notes', () => skillResult({ callId: 'r', turn: 2, step: 1 })), 'other', 'a skill the carrier wrote');
  assert.equal(load('tidy', () => skillResult({ callId: 'r', turn: 2, step: 1, ok: false })), 'other', 'a load that failed');
  assert.equal(load('tidy', () => skillResult({ callId: 'r', turn: 2, step: 2 })), 'unknown', 'an answer of another step leaves the call waiting');
  assert.deepEqual(asked, []);
});

// ── The quote's reading of a log ─────────────────────────────────────────────

// A segment after a seal that pruned two lines of `PRUNED_FILE`, one request to a step: a pure event read, one that mixes an event read with another tool and follows a message the host injected (a skill invocation, whose source is not the user's), a pure re-read of the pruned lines, an ordinary one, and one still unknown whose answered call is an event read and whose other call has not been dispatched.
function quoteLog() {
  const log = opening({ carrier: PRUNED_CARRIER });
  const pure = stepOf({ turn: 2, step: 1, calls: [readCall('e', log.ask.seq)] });
  const injected = userMessage({ text: 'the skill\'s instructions', kind: 'skill-invocation', form: 'instructions' });
  injected.data.source.name = 'tidy';
  const mixed = stepOf({ turn: 2, step: 2, calls: [readCall('m', log.ask.seq), { id: 'g', name: 'grep', arguments: '{}' }] });
  const reread = rereadStep({ turn: 2, step: 3, calls: [fileRead('f', PRUNED_FILE)] });
  const ordinary = stepOf({ turn: 2, step: 4, text: 'work', calls: [{ id: 'w', name: 'grep', arguments: '{}' }] });
  const unknown = stepOf({ turn: 2, step: 5, calls: [readCall('a', log.ask.seq), readCall('b', log.ask.seq)], dispatch: false, results: false });
  const dispatched = toolCall({ turn: 2, step: 5, callId: 'a', name: 'sw_event_read', arguments: unknown.request.data.message.content[0].arguments });
  const answered = toolResult({ turn: 2, step: 5, callId: 'a', text: 'the event' });
  const events = [...log.events, ...pure.events, injected, ...mixed.events, ...reread.events, ...ordinary.events, unknown.start, unknown.request, dispatched, answered, unknown.end];
  // The pruner's replacements of a recall's result and of an ordinary one, logged after everything they stand for.
  const replacedRecall = prunedResult(pure.answers[0]);
  const replacedOrdinary = prunedResult(ordinary.answers[0]);
  return {
    log, pure, injected, mixed, reread, ordinary, unknown, answered, replacedRecall, replacedOrdinary, records: reread.records, events: [...events, replacedRecall, replacedOrdinary],
  };
}
// The quote's reading of `events`, the records of the calls of the log (by `toolUseId`) read as the store answers them.
const quoteReadOf = (events, records = {}) => recallReadOf(events, { sessionId: SESSION, recordOf: lookupOf(records) });

test('the quote\'s read answers the verdict of each main call the log judges at its end: the pure, other and unknown requests, and none for a request no seal precedes and for an event that is no main call', () => {
  const { log, pure, mixed, reread, ordinary, unknown, records, events } = quoteLog();
  const { verdictOf } = quoteReadOf(events, records);

  assert.equal(verdictOf(pure.request.seq), 'pure');
  assert.equal(verdictOf(mixed.request.seq), 'other', 'a call that is none');
  assert.equal(verdictOf(reread.request.seq), 'pure', 'a re-read of pruned lines');
  assert.equal(verdictOf(ordinary.request.seq), 'other');
  assert.equal(verdictOf(unknown.request.seq), 'unknown');
  assert.equal(verdictOf(log.head.request.seq), null, 'the request before the first seal is not judged');
  assert.equal(verdictOf(log.ask.seq), null, 'a user message');
  assert.equal(verdictOf(pure.answers[0].seq), null, 'a result');
  assert.equal(verdictOf(-1), null, 'a seq the log never held');
});

test('the quote\'s read omits the results of recall calls whatever request holds them, the replacements of those results, and the assistant messages of pure requests: no user message, no other injected message, no result of another call, no assistant message of a mixed, an ordinary or an unknown request', () => {
  const {
    log, pure, injected, mixed, reread, ordinary, unknown, answered, replacedRecall, replacedOrdinary, records, events,
  } = quoteLog();
  const { omits } = quoteReadOf(events, records);

  assert.equal(omits(pure.answers[0]), true, 'the result of a pure request\'s event read');
  assert.equal(omits(pure.request), true, 'the assistant message of a pure request');
  assert.equal(omits(reread.answers[0]), true, 'the result of a re-read of pruned lines');
  assert.equal(omits(reread.request), true);
  assert.equal(omits(mixed.answers[0]), true, 'the result of a recall call in a mixed request');
  assert.equal(omits(mixed.answers[1]), false, 'the result of the other tool in it');
  assert.equal(omits(mixed.request), false, 'the assistant message of a mixed request');
  assert.equal(omits(log.ask), false, 'the user\'s own message');
  assert.equal(omits(injected), false, 'a message the host injected, of a source other than the user');
  assert.equal(omits(ordinary.request), false);
  assert.equal(omits(ordinary.answers[0]), false);
  assert.equal(omits(unknown.request), false, 'the assistant message of a request still unknown');
  assert.equal(omits(answered), true, 'the result of a call already a recall, in a request still unknown');
  assert.equal(omits(replacedRecall), true, 'the pruner\'s replacement of a recall\'s result, by the call it answers');
  assert.equal(omits(replacedOrdinary), false, 'the replacement of another call\'s result');
  assert.equal(omits(log.head.request), false, 'a request no seal precedes');
  assert.equal(omits(log.head.answers[0]), false, 'the result of a call of a request no seal precedes, a file read the judge never followed');
});

test('the quote\'s read looks the call of an answer up by its turn, step and call id as the host gives each, and an answer with one of them missing or malformed omits nothing', () => {
  const { pure, events } = quoteLog();
  const { omits } = quoteReadOf(events);
  const variant = (change) => {
    const answer = structuredClone(pure.answers[0]);
    change(answer.data);
    return answer;
  };

  assert.equal(omits(pure.answers[0]), true, 'the answer as it is');
  assert.equal(omits(variant((data) => { delete data.turn; })), false, 'no turn');
  assert.equal(omits(variant((data) => { data.step = '1'; })), false, 'a step that is no number');
  assert.equal(omits(variant((data) => { delete data.message.toolCallId; })), false, 'no call id');
  assert.equal(omits(variant((data) => { data.message.toolCallId = ''; })), false, 'an empty call id');
  assert.equal(omits(variant((data) => { data.step = 2; })), false, 'another step');
});

// A segment after a seal that pruned two lines of `PRUNED_FILE`, then a step whose one call is a `bash` that printed them (the call `b` of step 1 of turn 2) and one whose request has no call.
function shellLog() {
  const log = opening({ carrier: PRUNED_CARRIER });
  const shell = { id: 'b', name: 'bash', arguments: JSON.stringify({ command: 'sed -n 2,3p a.js' }) };
  const step = stepOf({ turn: 2, step: 1, calls: [shell], answer: 'beta\ngamma' });
  const work = stepOf({ turn: 2, step: 2, text: 'work' });
  return { step, work, events: [...log.events, ...step.events, ...work.events] };
}
const PRINTED = recordOf({ read: [{ path: PRUNED_FILE, lines: ['beta', 'gamma'], first: 2 }] });

test('the quote\'s read judges a call of any tool by its Attribution Record: a `bash` that printed the pruned lines is a recall whose result and request it omits, and one whose record holds a line no carrier named, sent lines too or is missing is none', () => {
  const { step, events } = shellLog();
  const read = (record) => {
    const { verdictOf, omits } = quoteReadOf(events, record === null ? {} : { '2:1:b': record });
    return [verdictOf(step.request.seq), omits(step.answers[0]), omits(step.request)];
  };

  assert.deepEqual(read(PRINTED), ['pure', true, true]);
  assert.deepEqual(read(recordOf({ read: [{ path: PRUNED_FILE, lines: ['beta', 'delta'], first: 2 }] })), ['other', false, false], 'a line no carrier named');
  assert.deepEqual(read(recordOf({ read: [{ path: PRUNED_FILE, lines: ['beta', 'gamma'], first: 2 }], write: [{ path: PRUNED_FILE, lines: ['beta'], first: 2 }] })), ['other', false, false], 'a call that sent lines too');
  assert.deepEqual(read(null), ['other', false, false], 'no record');
});

test('the quote\'s read of a call with no usable record is one miss however the record is lost: the store holds none, it throws, holds a record this version does not read, or no reader is given', () => {
  const { step, events } = shellLog();
  const readOver = (recordFor) => {
    const { verdictOf, omits } = recallReadOf(events, { sessionId: SESSION, recordOf: recordFor });
    return [verdictOf(step.request.seq), omits(step.answers[0]), omits(step.request)];
  };
  const readerOf = recallAttribution => attributionReaderOf({ recallAttribution })(SESSION);
  const asked = [];

  assert.deepEqual(readOver(readerOf((sessionId, toolUseId) => { asked.push([sessionId, toolUseId]); return toolUseId === '2:1:b' ? PRINTED : null; })), ['pure', true, true], 'the store holds it');
  assert.deepEqual(asked, [[SESSION, '2:1:b']], 'asked by the session and the id of the call, once');
  const miss = ['other', false, false];
  assert.deepEqual(readOver(readerOf(() => null)), miss, 'the store holds none');
  assert.deepEqual(readOver(readerOf(() => { throw new Error('the store is closed'); })), miss, 'the store throws');
  assert.deepEqual(readOver(readerOf(() => ({ v: 2, effects: [], residual: null }))), miss, 'a record of another version');
  assert.deepEqual(readOver(undefined), miss, 'no reader');
});

test('the quote\'s read folds the log\'s last epoch alone: the requests and results of an epoch before its start have no verdict and are left in, the kept tail of a checkpoint among them, and the epoch\'s own seal judges its own requests', () => {
  const { log, pure, ordinary, events } = quoteLog();
  const cleared = clear('amber-falcon', { from: log.ask, to: ordinary.request });
  const before = quoteReadOf([...events, ...cleared.events]);
  assert.equal(before.verdictOf(pure.request.seq), null);
  assert.equal(before.omits(pure.answers[0]), false);
  assert.equal(before.omits(pure.request), false);

  const first = stepOf({ turn: 3, step: 1, text: 'new epoch work', calls: [{ id: 'n', name: 'grep', arguments: '{}' }] });
  const sealed = pricedSeal([first.request], 1);
  const second = stepOf({ turn: 3, step: 2, calls: [readCall('r', first.request.seq)] });
  const after = quoteReadOf([...events, ...cleared.events, ...first.events, ...sealed.events, ...second.events]);
  assert.equal(after.verdictOf(first.request.seq), null, 'no seal of the epoch precedes it');
  assert.equal(after.verdictOf(second.request.seq), 'pure');
  assert.equal(after.omits(second.request), true);
  assert.equal(after.omits(second.answers[0]), true);
  assert.equal(after.verdictOf(pure.request.seq), null, 'an earlier epoch\'s pure request is not folded');
  assert.equal(after.omits(pure.answers[0]), false);
});

// M7 of the merged prune arm (`docs/superpowers/plans/2026-12-19-merged-prune-arm.md`): the seam by which the table the recall judge holds reaches the seal, over real DSH events.
test('the quote\'s read answers the open epoch\'s carrier state table: a line the carrier pruned is `pruned` in it, and past an epoch start the table names nothing', () => {
  const { log, ordinary, events } = quoteLog();
  const [beta] = fingerprintsOf(['beta']);
  assert.equal(lineStateOf(quoteReadOf(events).table(), PRUNED_FILE, beta), 'pruned');

  const cleared = clear('amber-falcon', { from: log.ask, to: ordinary.request });
  assert.equal(lineStateOf(quoteReadOf([...events, ...cleared.events]).table(), PRUNED_FILE, beta), undefined, 'the table of the epoch before is gone');
});

test('the quote\'s read of a log holding no seal and no epoch start has no verdict and omits nothing', () => {
  const work = stepOf({ turn: 1, step: 1, admit: ['please work'], calls: [{ id: 'g', name: 'grep', arguments: '{}' }] });
  const { verdictOf, omits } = quoteReadOf(work.events);

  assert.equal(verdictOf(work.request.seq), null);
  for (const event of work.events) assert.equal(omits(event), false, event.type);
});
