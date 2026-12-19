// test/dsh.dialogue-source.test.js — the DSH DialogueSource Adapter: one complete `readSession` per read,
// its snapshot reduced through the same reducer Measurement reads.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDshDialogueSource } from '../lib/harness/dsh/dialogue-source.js';
import { CARRIER_WORDING } from '../lib/inner-seal/carrier.js';
import { reduceDshSnapshot } from '../lib/harness/dsh/transcript-observation.js';
import {
  assistantMessage, innerEnd, innerSealCarrier, sessionLog, toolResult, userMessage,
} from './helpers/dsh-events.js';

test('read calls readSession once per call and reduces the snapshot', async () => {
  const events = sessionLog([userMessage({ text: 'Where is parse defined?' })]);
  const calls = [];
  const source = createDshDialogueSource({
    readSession: async sessionId => { calls.push(sessionId); return { events }; },
  });

  const result = await source.read('session-a');

  assert.deepEqual(calls, ['session-a']);
  assert.deepEqual(result, { status: 'ok', observations: reduceDshSnapshot(events).observations, sealedSeqs: [] });

  await source.read('session-a');
  assert.deepEqual(calls, ['session-a', 'session-a'], 'no cache: a second read calls readSession again');
});

test('a rejected readSession reads as unavailable', async () => {
  const source = createDshDialogueSource({ readSession: () => Promise.reject(new Error('unreachable')) });

  assert.deepEqual(await source.read('session-a'), { status: 'unavailable', observations: [] });
});

test('a thrown readSession reads as unavailable', async () => {
  const source = createDshDialogueSource({ readSession: () => { throw new Error('unreachable'); } });

  assert.deepEqual(await source.read('session-a'), { status: 'unavailable', observations: [] });
});

test('a reducer failure rejects', async () => {
  // A read that throws inside the reducer, before any shape check: `data.source` is accessed as the very
  // first field `reduceDshEvent` reads for a `user/message`.
  const malformed = {
    type: 'user/message', seq: 0, time: 0,
    data: { get source() { throw new Error('malformed source'); } },
  };
  const source = createDshDialogueSource({ readSession: async () => ({ events: [malformed] }) });

  await assert.rejects(() => source.read('session-a'), /malformed source/);
});

// The carriers of the log as the rows the Turn Page shows of them, on request: one row per slot, in log order, each with the time of its carrier and the seq it opens with.
test('read lists each inner-seal carrier slot as a row when asked: an A row is the carrier\'s own line, a slot of a user\'s own message is that message whole', async () => {
  const events = sessionLog([
    userMessage({ text: 'Fix the parser' }),
    assistantMessage({ text: 'Looking at it' }),
    toolResult({ callId: 'c1', text: 'file text' }),
    innerSealCarrier({
      sourceEventSeqs: [0, 1, 2],
      slots: [{ seqs: [0], text: 'user: Fix the parser' }, { seqs: [1, 2], text: 'read the parser\nfound the bug' }],
      changes: { verbatimSeqs: [0] },
    }),
    innerSealCarrier({ sourceEventSeqs: [], text: 'sealed' }),
  ]);
  const source = createDshDialogueSource({ readSession: async () => ({ events }) });

  const { carrierRows } = await source.read('session-a', { carrierRows: true });

  assert.deepEqual(carrierRows, [
    { time: events[3].time, seq: 0, seqs: [0], text: 'Fix the parser', user: true },
    { time: events[3].time, seq: 1, seqs: [1, 2], text: 'seq 1, 2: read the parser\nfound the bug', user: false },
  ]);
});

test('read lists the slots of a carrier whose slots carry labels as the carrier writes them: each seq beside its label, a slot of a user\'s own message that message whole as its note stands', async () => {
  const L = CARRIER_WORDING.labels;
  const events = sessionLog([
    userMessage({ text: 'Fix the parser' }),
    assistantMessage({ text: 'Looking at it' }),
    toolResult({ callId: 'c1', text: 'file text' }),
    innerSealCarrier({
      sourceEventSeqs: [0, 1, 2],
      slots: [
        { seqs: [0], labels: [L.user], text: 'Fix the parser' },
        { seqs: [1, 2], labels: [L.assistant, 'read'], text: 'read the parser\nfound the bug' },
      ],
      changes: { verbatimSeqs: [0] },
    }),
  ]);
  const source = createDshDialogueSource({ readSession: async () => ({ events }) });

  const { carrierRows } = await source.read('session-a', { carrierRows: true });

  assert.deepEqual(carrierRows, [
    { time: events[3].time, seq: 0, seqs: [0], text: 'Fix the parser', user: true },
    { time: events[3].time, seq: 1, seqs: [1, 2], text: `${CARRIER_WORDING.slotLine([1, 2], [L.assistant, 'read'])}read the parser\nfound the bug`, user: false },
  ]);
});

test('read lists no carrier row for a log with no carrier', async () => {
  const events = sessionLog([userMessage({ text: 'Where is parse defined?' })]);
  const source = createDshDialogueSource({ readSession: async () => ({ events }) });

  assert.deepEqual((await source.read('session-a', { carrierRows: true })).carrierRows, []);
});

test('read lists no carrier row unless asked, so a carrier the rows cannot be made of fails a read that asks for them alone', async () => {
  const events = sessionLog([userMessage({ text: 'ask' }), assistantMessage({ text: 'answer' }), innerSealCarrier({ sourceEventSeqs: [0, 1], slots: [null] })]);
  const source = createDshDialogueSource({ readSession: async () => ({ events }) });

  assert.equal('carrierRows' in await source.read('session-a'), false);
  assert.equal('carrierRows' in await source.read('session-a', {}), false);
  await assert.rejects(() => source.read('session-a', { carrierRows: true }), TypeError);
});

// The end record of an attempt that only summarized: the slots of its summary as rows, like a carrier's, after the carriers.
const summaryEnd = (slots, verbatimSeqs = []) => innerEnd({ attempt: 0, outcome: 'summarized', reason: '', slots, verbatimSeqs });

test('read lists the slots of the newest summary after the last carrier as rows after the carriers\' own, with the time of its end record and a user\'s own slot as that message whole', async () => {
  const events = sessionLog([
    userMessage({ text: 'Fix the parser' }),
    assistantMessage({ text: 'Looking at it' }),
    innerSealCarrier({ sourceEventSeqs: [0, 1], slots: [{ seqs: [0, 1], text: 'looked at the parser' }] }),
    userMessage({ text: 'Now the lexer' }),
    assistantMessage({ text: 'Reading it' }),
    summaryEnd([{ seqs: [3], text: 'user: Now the lexer' }, { seqs: [4], text: 'read the lexer' }], [3]),
  ]);
  const source = createDshDialogueSource({ readSession: async () => ({ events }) });

  const { carrierRows } = await source.read('session-a', { carrierRows: true });

  assert.deepEqual(carrierRows, [
    { time: events[2].time, seq: 0, seqs: [0, 1], text: 'seq 0, 1: looked at the parser', user: false },
    { time: events[5].time, seq: 3, seqs: [3], text: 'Now the lexer', user: true },
    { time: events[5].time, seq: 4, seqs: [4], text: 'seq 4: read the lexer', user: false },
  ]);
});

test('read lists the slots of a summary whose slots carry labels as rows the same way a carrier\'s are', async () => {
  const L = CARRIER_WORDING.labels;
  const events = sessionLog([
    userMessage({ text: 'Now the lexer' }),
    assistantMessage({ text: 'Reading it' }),
    summaryEnd([{ seqs: [0], labels: [L.user], text: 'Now the lexer' }, { seqs: [1], labels: [L.assistant], text: 'read the lexer' }], [0]),
  ]);
  const source = createDshDialogueSource({ readSession: async () => ({ events }) });

  const { carrierRows } = await source.read('session-a', { carrierRows: true });

  assert.deepEqual(carrierRows, [
    { time: events[2].time, seq: 0, seqs: [0], text: 'Now the lexer', user: true },
    { time: events[2].time, seq: 1, seqs: [1], text: `${CARRIER_WORDING.slotLine([1], [L.assistant])}read the lexer`, user: false },
  ]);
});

test('read lists the rows of a summary in a log with no carrier, and only those of the newest summary', async () => {
  const events = sessionLog([
    userMessage({ text: 'Fix the parser' }),
    summaryEnd([{ seqs: [0], text: 'an older summary' }]),
    assistantMessage({ text: 'Looking at it' }),
    summaryEnd([{ seqs: [0, 2], text: 'the newest summary' }]),
  ]);
  const source = createDshDialogueSource({ readSession: async () => ({ events }) });

  const { carrierRows } = await source.read('session-a', { carrierRows: true });

  assert.deepEqual(carrierRows, [{ time: events[3].time, seq: 0, seqs: [0, 2], text: 'seq 0, 2: the newest summary', user: false }]);
});

test('read lists no row of a summary that lies before the last carrier, one that did not summarize, or one that reads as no summary', async () => {
  const summary = summaryEnd([{ seqs: [0], text: 'a summary' }]);
  const events = sessionLog([
    userMessage({ text: 'Fix the parser' }),
    summary,
    innerSealCarrier({ sourceEventSeqs: [0], slots: [{ seqs: [0], text: 'sealed' }] }),
    innerEnd({ attempt: 0, outcome: 'failed', reason: 'no' }),
    { ...summaryEnd([null]), type: 'plugin:session-watcher/inner-end' },
    { ...summary, type: 'plugin:session-watcher/inner-call' },
  ]);
  const source = createDshDialogueSource({ readSession: async () => ({ events }) });

  const { carrierRows } = await source.read('session-a', { carrierRows: true });

  assert.deepEqual(carrierRows, [{ time: events[2].time, seq: 0, seqs: [0], text: 'seq 0: sealed', user: false }]);
});

test('read lists no row of a summary unless asked', async () => {
  const events = sessionLog([userMessage({ text: 'Fix the parser' }), summaryEnd([{ seqs: [0], text: 'a summary' }])]);
  const source = createDshDialogueSource({ readSession: async () => ({ events }) });

  assert.equal('carrierRows' in await source.read('session-a'), false);
});

test('read answers the seqs every inner-seal carrier of the log cites as sealedSeqs, once each in ascending order, whatever a later capture\'s bound lies before', async () => {
  const events = sessionLog([
    userMessage({ text: 'Fix the parser' }),
    assistantMessage({ text: 'Looking at it' }),
    toolResult({ callId: 'c1', text: 'file text' }),
    innerSealCarrier({ sourceEventSeqs: [0] }),
    userMessage({ text: 'Now the lexer' }),
    innerSealCarrier({ sourceEventSeqs: [0] }),
  ]);
  events[3].sourceEventSeqs = [2, 0, 3];
  events[5].sourceEventSeqs = [2, 4];
  const source = createDshDialogueSource({ readSession: async () => ({ events }) });

  assert.deepEqual((await source.read('session-a')).sealedSeqs, [0, 2, 3, 4]);
  assert.deepEqual((await source.read('session-a', { carrierRows: false })).sealedSeqs, [0, 2, 3, 4]);
});

test('an unreadable read answers no sealedSeqs', async () => {
  const source = createDshDialogueSource({ readSession: () => Promise.reject(new Error('unreachable')) });

  assert.equal('sealedSeqs' in await source.read('session-a'), false);
});
