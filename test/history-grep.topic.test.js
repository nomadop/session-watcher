// test/history-grep.topic.test.js — `history_grep({ topic })` (`CONTEXT.md` Handoff Keywords): a topic of the loaded handoff's table is searched by all its literals, a topic the table lacks is an expected error of its own, and `topic` and `q` are exactly one. The service runs over a real Store and a real Claude Code transcript behind a delivered handoff that carries the table.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { bootTestServer } from './helpers/server-boot.js';
import { _seedDeliveredHandoff } from './helpers/handoff-seed.js';
import { assistantObservation, chain, ts, userMessage, writeTranscript } from './helpers/transcript-fixtures.js';
import { HISTORY_QUERY_LITERALS } from '../lib/turn-history-budget.js';
import {
  GREP_EXCLUSIVE_MESSAGE, HISTORY_QUERY_MESSAGE, HISTORY_UNREADABLE_MESSAGE, INVALID_RANGE_MESSAGE, topicNotFoundMessage,
} from '../lib/turn-tool-recovery.js';

const sessionId = 'sid-grep-topic';
const WIDE = [...Array.from({ length: HISTORY_QUERY_LITERALS }, (_, i) => `absent-literal-${i}`), 'beyond-the-cap'];
const TABLE = [
  { topic: 'Alpha Matter', literals: ['alpha-one', 'alpha-two'] },
  { topic: 'Wide', literals: WIDE },
];

let ctx;
let dir;
let reads;

before(async () => {
  ctx = await bootTestServer({ sessionId });
  dir = mkdtempSync(join(tmpdir(), 'sw-grep-topic-'));
  const transcriptPath = writeTranscript(dir, chain([
    userMessage({ uuid: 'u-1', text: 'alpha-one asked', timestamp: ts(1) }),
    assistantObservation({ uuid: 'a-1', messageId: 'm-1', timestamp: ts(2), blocks: [{ type: 'text', text: 'alpha-two answered' }] }),
    userMessage({ uuid: 'u-2', text: 'unrelated beyond-the-cap asked', timestamp: ts(3) }),
  ]));
  _seedDeliveredHandoff(ctx.store, {
    sessionId, sourceSessionId: 'grep-topic-src', loadToken: 'tok-grep-topic', transcriptPath, keywords: JSON.stringify(TABLE),
  });
  await ctx.request('/api/handoff/load?load_token=tok-grep-topic', {});
  reads = ctx.turnReadService;
});

after(async () => {
  await ctx.teardown();
  rmSync(dir, { recursive: true, force: true });
});

test('a topic is searched by all its literals: the answer is the answer of q holding them, and it has hits', async () => {
  const byQ = await reads.historyGrep({ q: ['alpha-one', 'alpha-two'] });
  assert.ok(byQ.includes('alpha-one asked') && byQ.includes('alpha-two answered'), byQ);
  assert.equal(await reads.historyGrep({ topic: 'Alpha Matter' }), byQ);
});

test('a topic written in another spelling that normalizes to the stored one is the same topic', async () => {
  const exact = await reads.historyGrep({ topic: 'Alpha Matter' });
  for (const topic of ['alpha matter', '  ALPHA   Matter\n']) {
    assert.equal(await reads.historyGrep({ topic }), exact, JSON.stringify(topic));
  }
});

test('a topic holding more literals than a q takes is searched whole: the literal past the cap contributes its own hit', async () => {
  assert.ok(WIDE.length > HISTORY_QUERY_LITERALS);
  await assert.rejects(() => reads.historyGrep({ q: WIDE }), { message: HISTORY_QUERY_MESSAGE });
  const text = await reads.historyGrep({ topic: 'Wide' });
  assert.ok(text.includes('unrelated beyond-the-cap asked'), text);
});

test('a range narrows the topic search as it narrows q', async () => {
  const whole = await reads.historyGrep({ topic: 'Alpha Matter' });
  const narrowed = await reads.historyGrep({ topic: 'Alpha Matter', range: 'S1:1' });
  assert.notEqual(narrowed, whole);
  assert.ok(narrowed.includes('alpha-one asked'), narrowed);
  assert.equal(narrowed.includes('alpha-two answered'), false, narrowed);
  assert.equal(narrowed, await reads.historyGrep({ q: ['alpha-one', 'alpha-two'], range: 'S1:1' }));
  await assert.rejects(() => reads.historyGrep({ topic: 'Alpha Matter', range: '' }), { message: INVALID_RANGE_MESSAGE });
});

test('a topic the table does not hold is its own sentence, not the unreadable one, whatever the spelling; an empty topic is not one either', async () => {
  assert.equal(topicNotFoundMessage({ topic: 'nope' }), 'nope is not a topic of this lineage; history_topics finds topics by query.');
  for (const topic of ['nope', 'Alpha', '', 'alpha-one']) {
    await assert.rejects(() => reads.historyGrep({ topic }), { message: topicNotFoundMessage({ topic }) }, JSON.stringify(topic));
  }
});

test('topic and q given together, or neither, are refused with the one sentence, before any read', async () => {
  assert.equal(GREP_EXCLUSIVE_MESSAGE, 'Pass either topic or q, exactly one.');
  await assert.rejects(() => reads.historyGrep({ topic: 'Alpha Matter', q: ['alpha-one'] }), { message: GREP_EXCLUSIVE_MESSAGE });
  await assert.rejects(() => reads.historyGrep({ topic: 'Alpha Matter', q: null }), { message: GREP_EXCLUSIVE_MESSAGE });
  await assert.rejects(() => reads.historyGrep({}), { message: GREP_EXCLUSIVE_MESSAGE });
  await assert.rejects(() => reads.historyGrep(), { message: GREP_EXCLUSIVE_MESSAGE });
});

test('a q that is no query is still refused with the query sentence when no topic is given', async () => {
  for (const q of [null, [], [''], '  ']) {
    await assert.rejects(() => reads.historyGrep({ q }), { message: HISTORY_QUERY_MESSAGE }, JSON.stringify(q));
  }
});

test('a real store failure while the table is read stays the unreadable sentence', async () => {
  const read = ctx.store.getHandoff;
  let calls = 0;
  // The first read resolves the lineage; the failure is the later one that reads the table.
  ctx.store.getHandoff = (...args) => {
    if (++calls > 1) throw new Error('database is locked');
    return read.apply(ctx.store, args);
  };
  try {
    await assert.rejects(() => reads.historyGrep({ topic: 'Alpha Matter' }), { message: HISTORY_UNREADABLE_MESSAGE });
    assert.ok(calls > 1, 'the table read ran');
  } finally {
    delete ctx.store.getHandoff;
  }
});

test('the table is the lineage head\'s, not an ancestor\'s: a literal only the head handoff holds for the same topic is found, beside the ancestor\'s', async () => {
  const lineageSession = 'sid-grep-topic-lineage';
  const fresh = await bootTestServer({ sessionId: lineageSession });
  try {
    const rowsOf = (userText) => writeTranscript(dir, chain([
      userMessage({ uuid: `u-${userText}`, text: userText, timestamp: ts(1) }),
      assistantObservation({ uuid: `a-${userText}`, messageId: `m-${userText}`, timestamp: ts(2), blocks: [{ type: 'text', text: 'answered' }] }),
    ]));
    const earlier = Date.now() - 10_000;
    // The ancestor is produced in one session and loaded into the session that produces the head, the edge the lineage walk takes.
    const ancestor = fresh.store.insertHandoff({
      sessionId: 'lineage-src-1', segment: 0, loadToken: 'tok-lineage-1', createdAt: earlier, pathsToKeep: '[]', summary: 'ancestor',
      summaryTokens: 1, projectId: 'proj-boot', transcriptPath: rowsOf('ancestor-only-literal asked'),
      keywords: JSON.stringify([{ topic: 'Shared', literals: ['ancestor-only-literal'] }]),
    });
    fresh.store.insertHandoffLoad({
      handoffId: ancestor.handoffId, sessionId: 'lineage-src-2', loadedAt: earlier + 1, loaderVersion: 'test', claimResult: 'primary',
      primarySessionId: 'lineage-src-2', consumerSegment: 0,
    });
    _seedDeliveredHandoff(fresh.store, {
      sessionId: lineageSession, sourceSessionId: 'lineage-src-2', loadToken: 'tok-lineage-2', transcriptPath: rowsOf('head-only-literal asked'),
      keywords: JSON.stringify([{ topic: 'Shared', literals: ['ancestor-only-literal', 'head-only-literal'] }]),
    });
    await fresh.request('/api/handoff/load?load_token=tok-lineage-2', {});

    const text = await fresh.turnReadService.historyGrep({ topic: 'Shared' });
    assert.ok(text.includes('S1  ') && text.includes('S2  '), `a lineage of two members: ${text}`);
    assert.ok(text.includes('head-only-literal asked'), text);
    assert.ok(text.includes('ancestor-only-literal asked'), text);
  } finally {
    await fresh.teardown();
  }
});
