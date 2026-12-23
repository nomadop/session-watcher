// test/history-boundary.test.js — what the read tools and the capture take of a log, whole: the rows a Lineage Session holds
// (`lib/member-rows.js`), through the real Dialogue seam of each host and a real Store. A handoff frame ends a member, a
// replay frame is no dialogue, a historical member is read to its `createdAt` alone, and the rows between two members of
// one log are no member's. The pure function has its own cases (`test/member-rows.test.js`), the marks of the reducers
// theirs (`test/handoff-frame.test.js`); here the literals are looked for the way a model looks for them.
import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStore, closeStore } from '../lib/store.js';
import { createBlockReader } from '../lib/history-blocks.js';
import { grepHistory } from '../lib/history-grep.js';
import { locateHistory } from '../lib/history-locate.js';
import { readHistoryNotes } from '../lib/history-notes.js';
import { parseHistoryRange, resolveHistoryRange } from '../lib/history-range.js';
import { captureCurrentEpochTurns } from '../lib/turn-note.js';
import { snapshotDigest } from '../lib/turn.js';
import { rowUnplacedMessage } from '../lib/turn-tool-recovery.js';
import { AUTO_HANDOFF_KIND } from '../lib/harness/dsh/auto-entry.js';
import { createDshDialogueSource } from '../lib/harness/dsh/dialogue-source.js';
import { createDshDialogueProjection } from '../lib/harness/dsh/history-turn-rules.js';
import { createClaudeCodeDialogueSource } from '../lib/harness/claude-code/dialogue-source.js';
import { createClaudeCodeDialogueProjection } from '../lib/harness/claude-code/history-turn-rules.js';
import {
  assistantMessage, compactCheckpoint, gateCallRecord, ignorableEvent, loadFollowUp, loadPayload, loadReads, sessionLog,
  systemMessage, toolCall, toolResult, userMessage, walletAlertRecord,
} from './helpers/dsh-events.js';
import {
  assistantToolUse, chain, observationsOf, toolResult as claudeToolResult, ts, userMessage as claudeUser, writeTranscript,
} from './helpers/transcript-fixtures.js';

const dir = mkdtempSync(join(tmpdir(), 'sw-history-boundary-'));
const store = openStore(join(dir, 't.sqlite'));
after(() => { closeStore(store); rmSync(dir, { recursive: true, force: true }); });

const OPEN_WINDOW = { after: null, through: Number.MAX_SAFE_INTEGER };
const member = (sessionId, { window = OPEN_WINDOW, locator = sessionId } = {}) =>
  ({ sessionId, sourceLocator: locator, sourceLabel: locator, handoffId: 1, window });
// A window that ends where the handoff of the member was stored: between the event `seq` and the one after it.
const endingAfter = (events, seq, after = null) => ({ after, through: events[seq].time + 1 });

const dshProjection = createDshDialogueProjection();
const dshLogs = new Map();
const dshSource = createDshDialogueSource({
  readSession: async (id) => {
    if (!dshLogs.has(id)) throw new Error(`no log for ${id}`);
    return { events: dshLogs.get(id) };
  },
});
const seed = (sessionId, events, options) => {
  dshLogs.set(sessionId, events);
  return member(sessionId, options);
};
const ccSource = createClaudeCodeDialogueSource();
const ccProjection = createClaudeCodeDialogueProjection();

const grep = (lineage, literals, range = null, host = { dialogueSource: dshSource, dialogueProjection: dshProjection }) =>
  grepHistory({ store, lineage, literals, range, ...host });
const notes = (lineage, range = null) => readHistoryNotes({ store, lineage, range, dialogueSource: dshSource, dialogueProjection: dshProjection });
const readerOf = lineage => createBlockReader({ store, lineage, dialogueSource: dshSource, dialogueProjection: dshProjection });
const lines = text => text.split('\n');
const rowLinesOf = text => lines(text).filter(line => /^S\d+:\d+ [UHACR]( \(result S\d+:\d+\))?: /.test(line));
// The address and the kind of each row a read printed.
const placesOf = text => rowLinesOf(text).map(line => /^S\d+:\d+ [UHACR]/.exec(line)[0]);
// The rows of a read that hold a needle, which leaves out the user rows a block lists beside its hits.
const hitsOf = text => rowLinesOf(text).filter(line => line.includes('NEEDLE')).map(line => /^S\d+:\d+ [UHACR]/.exec(line)[0]);

const call = (id, name, args = {}) => ({ id, name, arguments: JSON.stringify(args) });
const record = (events, sessionId, seq, { u = '', note = null, end = null } = {}) => store.upsertTurnNotes([{
  sourceSessionId: sessionId, anchorUuid: String(seq), uText: u, uOriginalChars: u.length, note, searchTerms: '',
  sourceTimestamp: events[seq].time, slotEnd: end,
}]);

const MCP = 'mcp__plugin_session-watcher_session-watcher__';

// ── The replayed frames ────────────────────────────────────────────────────────────────────────────────────────────────

describe('a handoff that is loaded is not searched', () => {
  test('DSH: the payload of a load, the file reads it carries and the calls that name them are found by no literal, and the message that follows is', async () => {
    const events = sessionLog([
      systemMessage(),                                                                                     // 0
      userMessage({ text: 'start the work' }),                                                             // 1
      loadPayload({ text: '{"found":true,"summary":"PAYLOAD-NEEDLE"}' }),                                  // 2
      loadReads({ files: [{
        path: '/repo/src/a.js', ranges: [{ offset: 1, limit: 2 }], text: '/repo/src/a.js (total lines: 2)\n1: RETAINED-NEEDLE\n2: b\n',
        totalLines: 2, windows: [{ offset: 1, lines: [{ number: 1, text: 'RETAINED-NEEDLE' }, { number: 2, text: 'b' }] }],
      }] }),                                                                                               // 3
      loadFollowUp({ token: 'amber-falcon' }),                                                             // 4
      assistantMessage({ text: 'back to the work' }),                                                      // 5
    ]);
    const lineage = [seed('loaded-dsh', events)];
    assert.equal(await grep(lineage, ['PAYLOAD-NEEDLE', 'RETAINED-NEEDLE', 'load_handoff', '/repo/src/a.js']), 'no hit in S1');
    assert.deepEqual(placesOf(await grep(lineage, ['is loaded'])), ['S1:4 U']);
    assert.deepEqual(rowLinesOf(await grep(lineage, ['back to the work'])), ['S1:5 A: back to the work']);
  });

  test('Claude Code: the call and the result of load_handoff are found by no literal, whatever the call asked, and what the model reads afterwards is', async () => {
    const entries = chain([
      claudeUser({ uuid: 'u1', text: 'start the work', timestamp: ts(1) }),
      assistantToolUse({ uuid: 'a1', messageId: 'm1', toolUseId: 't1', name: `${MCP}load_handoff`, input: { load_token: 'amber-falcon' }, timestamp: ts(2) }),
      claudeToolResult({ uuid: 'r1', toolUseId: 't1', content: 'LOADED-NEEDLE the payload', timestamp: ts(3) }),
      assistantToolUse({ uuid: 'a2', messageId: 'm2', toolUseId: 't2', name: `${MCP}load_handoff`, input: { query: 'QUERY-NEEDLE' }, timestamp: ts(4) }),
      claudeToolResult({ uuid: 'r2', toolUseId: 't2', content: '{"found":false,"MISS-NEEDLE":true}', timestamp: ts(5) }),
      assistantToolUse({ uuid: 'a3', messageId: 'm3', toolUseId: 't3', name: 'Read', input: { file_path: '/repo/src/a.js' }, timestamp: ts(6) }),
      claudeToolResult({ uuid: 'r3', toolUseId: 't3', content: 'READ-BY-THE-MODEL-NEEDLE', timestamp: ts(7) }),
    ]);
    const lineage = [member('loaded-cc', { locator: writeTranscript(dir, entries) })];
    const host = { dialogueSource: ccSource, dialogueProjection: ccProjection };
    assert.equal(await grep(lineage, ['LOADED-NEEDLE', 'QUERY-NEEDLE', 'MISS-NEEDLE', 'load_handoff', 'amber-falcon'], null, host), 'no hit in S1');
    assert.deepEqual(rowLinesOf(await grep(lineage, ['READ-BY-THE-MODEL-NEEDLE'], null, host)), ['S1:7 R: READ-BY-THE-MODEL-NEEDLE']);
  });
});

// ── Where a member ends ────────────────────────────────────────────────────────────────────────────────────────────────

describe('a member ends where its handoff begins', () => {
  // A: a user ask, work, the skeleton call, the notes, the preparation. The tail of the preparation and the wrap-up reply are of no
  // member: B opens on the checkpoint of the clear that follows, and A's handoff was stored while `prepare_handoff` ran.
  const TWO = (() => {
    const events = sessionLog([
      systemMessage(),                                                                                     // 0
      userMessage({ text: 'A asks for the parser' }),                                                      // 1
      assistantMessage({ text: 'A fixes the parser', toolCalls: [call('a-read', 'read', { file_path: '/repo/p.js' })] }),   // 2
      toolResult({ callId: 'a-read', text: 'A-READ-NEEDLE parser source' }),                              // 3
      assistantMessage({ toolCalls: [call('a-skel', 'get_turn_skeleton')] }),                              // 4
      toolResult({ callId: 'a-skel', text: 'SKELETON-RETURN-NEEDLE' }),                                    // 5
      assistantMessage({ toolCalls: [call('a-prep', 'prepare_handoff', { summary: 'ARGS-NEEDLE', keywords: ['KEYWORD-NEEDLE'] })] }),   // 6
      toolResult({ callId: 'a-prep', text: 'PREPARE-RETURN-NEEDLE ready' }),                               // 7
      assistantMessage({ text: 'WRAPUP-NEEDLE the handoff is ready' }),                                    // 8
      compactCheckpoint({ startSeq: 0, endSeq: 8, text: 'CHECKPOINT-NEEDLE cleared' }),                   // 9
      loadPayload({ text: '{"found":true,"summary":"B-PAYLOAD-NEEDLE"}' }),                               // 10
      userMessage({ text: 'B asks for the tests' }),                                                       // 11
      assistantMessage({ text: 'B runs the tests', toolCalls: [call('b-read', 'read', { file_path: '/repo/t.js' })] }),   // 12
      toolResult({ callId: 'b-read', text: 'B-READ-NEEDLE test source' }),                                 // 13
    ]);
    const a = seed('twin', events, { window: endingAfter(events, 6) });
    const b = member('twin', { window: { after: a.window.through, through: Number.MAX_SAFE_INTEGER } });
    record(events, 'twin', 1, { u: 'A asks for the parser', note: 'note A: the parser', end: 3 });
    record(events, 'twin', 11, { u: 'B asks for the tests', note: 'note B: the tests', end: 13 });
    return { events, lineage: [a, b] };
  })();

  test('the rows of the handoff\'s own steps and what follows them are searched under neither member', async () => {
    const miss = ['SKELETON-RETURN-NEEDLE', 'ARGS-NEEDLE', 'KEYWORD-NEEDLE', 'PREPARE-RETURN-NEEDLE', 'WRAPUP-NEEDLE', 'get_turn_skeleton', 'prepare_handoff'];
    assert.equal(await grep(TWO.lineage, miss), 'no hit in S1-S2');
    assert.deepEqual(hitsOf(await grep(TWO.lineage, ['A-READ-NEEDLE', 'B-READ-NEEDLE', 'B-PAYLOAD-NEEDLE'])), ['S1:3 R', 'S2:13 R']);
  });

  test('the member before the checkpoint stops at its skeleton call and the one after it begins at the checkpoint', async () => {
    const reader = readerOf(TWO.lineage);
    const [a, b] = await Promise.all([reader.intervalOf(0), reader.intervalOf(1)]);
    assert.deepEqual([a.from, a.to, a.covers], [-Infinity, 3, { from: 1, to: 3 }]);
    assert.deepEqual([b.from, b.to, b.covers], [9, Infinity, { from: 11, to: 13 }]);
  });

  test('a row address of the tail is no member\'s, in every read that takes an address', async () => {
    for (const address of ['S1:4', 'S1:7', 'S1:8', 'S2:8', 'S1:8-S2:11']) {
      for (const read of [
        () => grep(TWO.lineage, ['NEEDLE'], address),
        () => notes(TWO.lineage, address),
        () => locateHistory({ store, lineage: TWO.lineage, literals: ['note'], range: address, dialogueSource: dshSource, dialogueProjection: dshProjection }),
      ]) {
        await assert.rejects(read, error => error.code === 'row_unplaced', address);
      }
    }
    await assert.rejects(() => grep(TWO.lineage, ['NEEDLE'], 'S1:8'), error => /^S1:8 belongs to no session of this lineage/.test(rowUnplacedMessage(error)) && error.covers.to === 3);
  });

  test('every address a read tool prints, given back as the range, is read as the member that printed it', async () => {
    const lineage = TWO.lineage;
    const printed = [
      await notes(lineage),
      await grep(lineage, ['A-READ-NEEDLE', 'B-READ-NEEDLE', 'tests', 'parser']),
      await grep(lineage, ['read']),
      await locateHistory({ store, lineage, literals: ['note A', 'note B'], dialogueSource: dshSource, dialogueProjection: dshProjection }),
    ].flatMap(text => lines(text).flatMap(line => [...line.matchAll(/\bS(\d+):(\d+)(?:-(\d+))?/g)].map(match => ({ label: `S${match[1]}`, text: match[0] }))));
    assert.ok(printed.length >= 8, 'the reads printed addresses of both members');
    assert.deepEqual([...new Set(printed.map(({ label }) => label))].sort(), ['S1', 'S2']);
    const reader = readerOf(lineage);
    for (const { label, text } of printed) {
      const { from, to } = await resolveHistoryRange(parseHistoryRange(text), reader.members, member => reader.intervalOf(member.index));
      assert.equal(from.label, label, text);
      assert.equal(to.label, label, text);
    }
  });
});

describe('a historical member is read to its createdAt', () => {
  // A has no handoff frame of its own in the prefix its handoff was stored at; the later member B opens at a checkpoint and
  // pulls its skeleton further on. Reading the whole log for A would take B's boundary for A's start and B's call for its end.
  const LATE = (() => {
    const events = sessionLog([
      systemMessage(),                                                                                     // 0
      userMessage({ text: 'A asks' }),                                                                     // 1
      assistantMessage({ text: 'A works' }),                                                               // 2
      userMessage({ text: 'AFTER-CREATED-NEEDLE a message after the handoff was stored' }),                // 3
      assistantMessage({ text: 'AFTER-CREATED-REPLY' }),                                                   // 4
      compactCheckpoint({ startSeq: 0, endSeq: 4, text: 'checkpoint' }),                                   // 5
      userMessage({ text: 'B asks' }),                                                                     // 6
      assistantMessage({ text: 'B works' }),                                                               // 7
      assistantMessage({ toolCalls: [call('b-skel', 'get_turn_skeleton')] }),                              // 8
      toolResult({ callId: 'b-skel', text: 'B-SKELETON-NEEDLE' }),                                         // 9
      assistantMessage({ text: 'B-LATE-NEEDLE after its skeleton' }),                                      // 10
    ]);
    const a = seed('late', events, { window: endingAfter(events, 2) });
    const b = member('late', { window: { after: a.window.through, through: Number.MAX_SAFE_INTEGER } });
    return { events, lineage: [a, b] };
  })();

  test('its rows run from the log\'s start to its createdAt, whatever a later member of the log opens and calls', async () => {
    const reader = readerOf(LATE.lineage);
    const [a, b] = await Promise.all([reader.intervalOf(0), reader.intervalOf(1)]);
    assert.deepEqual([a.from, a.to], [-Infinity, 2]);
    assert.deepEqual([b.from, b.to], [5, 7]);
    assert.equal(await grep(LATE.lineage, ['AFTER-CREATED-NEEDLE', 'AFTER-CREATED-REPLY', 'B-SKELETON-NEEDLE', 'B-LATE-NEEDLE']), 'no hit in S1-S2');
    assert.deepEqual(placesOf(await grep(LATE.lineage, ['A works', 'B works'])), ['S1:2 A', 'S2:7 A']);
    await assert.rejects(() => grep(LATE.lineage, ['A'], 'S1:3'), error => error.code === 'row_unplaced');
  });

  // The facts an automatic handoff reads (`lib/handoff-facts.js`) are no rows. The same log is made twice from the same events: one states a call's execution, two records and an injection that holds no text at the rows after the member's createdAt, the other has an event that states nothing at each of those rows. Were a fact a row, it would be the first row after createdAt and end the member before the rows it holds.
  test('a log that states facts after the cut reads at every address as the log that states none there', async () => {
    const head = [systemMessage(), userMessage({ text: 'A asks' }), assistantMessage({ text: 'A works' })];
    const facts = [
      toolCall({ callId: 'c1', name: 'read' }),
      walletAlertRecord(),
      gateCallRecord({ alertSeq: 4, decision: 'HANDOFF' }),
      userMessage({ kind: 'agent-message' }),
    ];
    const silent = facts.map(() => ignorableEvent());
    const tail = [assistantMessage({ text: 'AFTER-CUT-NEEDLE a message after the handoff was stored' })];
    const [stating, quiet] = [facts, silent].map((rows, i) => {
      const events = sessionLog([...head, ...rows, ...tail]);
      return [seed(`facts-${i}`, events, { window: endingAfter(events, 2) })];
    });

    // A read names its session by the label of its log, which the two logs do not share.
    const readAt = async (lineage, address) => (await grep(lineage, ['A'], address)).replaceAll(/facts-\d/g, 'facts');
    for (const address of ['S1:2', 'S1:3', 'S1:4', 'S1:5', 'S1:6', 'S1:1-S1:6']) {
      assert.equal(await readAt(stating, address), await readAt(quiet, address), address);
    }
    assert.deepEqual(placesOf(await grep(stating, ['A asks', 'A works'])), ['S1:1 U', 'S1:2 A']);
    for (const lineage of [stating, quiet]) {
      assert.equal(await grep(lineage, ['AFTER-CUT-NEEDLE']), 'no hit in S1');
      await assert.rejects(() => grep(lineage, ['A'], 'S1:7'), error => error.code === 'row_unplaced');
    }
  });
});

describe('a member that holds no handoff frame is held to the end of its log', () => {
  test('its rows run past the last row, a row address after it is its own, and the last row is searched', async () => {
    const events = sessionLog([
      systemMessage(),
      userMessage({ text: 'ask' }),
      assistantMessage({ text: 'work' }),
      assistantMessage({ text: 'LAST-ROW-NEEDLE' }),
    ]);
    const lineage = [seed('unframed', events)];
    const interval = await readerOf(lineage).intervalOf(0);
    assert.deepEqual([interval.from, interval.to], [-Infinity, Infinity]);
    assert.deepEqual(rowLinesOf(await grep(lineage, ['LAST-ROW-NEEDLE'])), ['S1:3 A: LAST-ROW-NEEDLE']);
    assert.equal(await grep(lineage, ['LAST-ROW-NEEDLE'], 'S1:90'), 'no hit in S1:90');
  });
});

// ── The calls that begin a handoff ─────────────────────────────────────────────────────────────────────────────────────

describe('the call that begins a handoff', () => {
  test('DSH: a prepare_handoff with no skeleton before it is where the member ends, and its arguments are not searched', async () => {
    const events = sessionLog([
      systemMessage(),                                                                                     // 0
      userMessage({ text: 'ask' }),                                                                        // 1
      assistantMessage({ text: 'WORK-NEEDLE done' }),                                                      // 2
      assistantMessage({ toolCalls: [call('prep', 'prepare_handoff', { summary: 'ARGS-NEEDLE', next_task: 'next' })] }),   // 3
      toolResult({ callId: 'prep', text: 'ready' }),                                                       // 4
    ]);
    const lineage = [seed('direct-prepare', events, { window: endingAfter(events, 3) })];
    assert.equal(await grep(lineage, ['ARGS-NEEDLE', 'prepare_handoff']), 'no hit in S1');
    assert.deepEqual(rowLinesOf(await grep(lineage, ['WORK-NEEDLE'])), ['S1:2 A: WORK-NEEDLE done']);
    const { to } = await readerOf(lineage).intervalOf(0);
    assert.equal(to, 2);
    const capture = captureCurrentEpochTurns({ observations: (await dshSource.read('direct-prepare')).observations, dialogueProjection: dshProjection });
    assert.deepEqual([...new Set(capture.entities.map(entity => entity.sourceOrdinal))], [1, 2]);
  });

  test('DSH: the entry of an auto handoff is where its member ends, for the capture and for a historical read of the log alike', async () => {
    const events = sessionLog([
      systemMessage(),                                                                                     // 0
      userMessage({ text: 'ask' }),                                                                        // 1
      assistantMessage({ text: 'WORK-NEEDLE done', toolCalls: [call('w', 'read', { file_path: '/repo/a.js' })] }),   // 2
      toolResult({ callId: 'w', text: 'READ-NEEDLE' }),                                                    // 3
      userMessage({ text: 'ENTRY-NEEDLE prepare the handoff', kind: AUTO_HANDOFF_KIND }),                  // 4
      assistantMessage({ toolCalls: [call('skel', 'get_turn_skeleton')] }),                                // 5
      toolResult({ callId: 'skel', text: 'SKELETON-NEEDLE' }),                                             // 6
    ]);
    const lineage = [seed('auto-entry', events, { window: endingAfter(events, 6) })];
    assert.equal(await grep(lineage, ['ENTRY-NEEDLE', 'SKELETON-NEEDLE']), 'no hit in S1');
    assert.deepEqual(placesOf(await grep(lineage, ['WORK-NEEDLE', 'READ-NEEDLE'])), ['S1:2 A', 'S1:3 R']);
    const capture = captureCurrentEpochTurns({ observations: (await dshSource.read('auto-entry')).observations, dialogueProjection: dshProjection });
    assert.deepEqual([...new Set(capture.entities.map(entity => entity.sourceOrdinal))], [1, 2, 3]);
  });

  test('Claude Code: a skeleton call named with the MCP-qualified name cuts the member, and the rows before the call are held whether the call is on disk or not', async () => {
    const before = [
      claudeUser({ uuid: 'u1', text: 'ask', timestamp: ts(1) }),
      assistantToolUse({ uuid: 'a1', messageId: 'm1', toolUseId: 't1', name: 'Read', input: { file_path: '/repo/a.js' }, text: 'WORK-NEEDLE', timestamp: ts(2) }),
      claudeToolResult({ uuid: 'r1', toolUseId: 't1', content: 'READ-NEEDLE', timestamp: ts(3) }),
    ];
    const pull = [
      assistantToolUse({ uuid: 'a2', messageId: 'm2', toolUseId: 't2', name: `${MCP}get_turn_skeleton`, input: {}, timestamp: ts(4) }),
      claudeToolResult({ uuid: 'r2', toolUseId: 't2', content: 'SKELETON-NEEDLE', timestamp: ts(5) }),
      assistantToolUse({ uuid: 'a3', messageId: 'm3', toolUseId: 't3', name: 'Read', input: { file_path: '/repo/b.js' }, text: 'AFTER-NEEDLE', timestamp: ts(6) }),
    ];
    const lineage = [member('cc-cut', { locator: writeTranscript(dir, chain([...before, ...pull])) })];
    const host = { dialogueSource: ccSource, dialogueProjection: ccProjection };
    assert.equal(await grep(lineage, ['SKELETON-NEEDLE', 'AFTER-NEEDLE', 'get_turn_skeleton'], null, host), 'no hit in S1');
    assert.deepEqual(placesOf(await grep(lineage, ['WORK-NEEDLE', 'READ-NEEDLE'], null, host)), ['S1:2 A', 'S1:3 R']);
    const digestOf = entries => snapshotDigest(captureCurrentEpochTurns({ observations: observationsOf(entries), dialogueProjection: ccProjection }));
    assert.equal(digestOf(chain([...before, ...pull])), digestOf(chain(before)), 'the call row, written or not, bounds the same snapshot');
  });
});

// ── The capture of a manual handoff ────────────────────────────────────────────────────────────────────────────────────

describe('the capture of a manual handoff', () => {
  // The turn that asks reads a file, then pulls the skeleton; the skeleton is pulled again after more work.
  const PULLS = sessionLog([
    systemMessage(),                                                                                       // 0
    userMessage({ text: 'earlier ask' }),                                                                  // 1
    assistantMessage({ text: 'earlier work' }),                                                            // 2
    userMessage({ text: 'ASKING-NEEDLE prepare the handoff' }),                                            // 3
    assistantMessage({ text: 'the work before the call', toolCalls: [call('w', 'read', { file_path: '/repo/a.js' })] }),   // 4
    toolResult({ callId: 'w', text: 'READ-NEEDLE' }),                                                      // 5
    assistantMessage({ toolCalls: [call('skel-1', 'get_turn_skeleton')] }),                                // 6
    toolResult({ callId: 'skel-1', text: 'FIRST-NEEDLE' }),                                                // 7
    assistantMessage({ text: 'work between the two pulls' }),                                              // 8
    assistantMessage({ toolCalls: [call('skel-2', 'get_turn_skeleton')] }),                                // 9
    toolResult({ callId: 'skel-2', text: 'SECOND-NEEDLE' }),                                               // 10
  ]);
  const captureOf = async (events) => {
    dshLogs.set('pulls', events);
    return captureCurrentEpochTurns({ observations: (await dshSource.read('pulls')).observations, dialogueProjection: dshProjection });
  };

  test('holds the work between the request and the call in its last block, and the call\'s own row and what follows it in none', async () => {
    const capture = await captureOf(PULLS);
    const rows = [...new Set(capture.entities.map(entity => entity.sourceOrdinal))];
    assert.deepEqual(rows, [1, 2, 3, 4, 5]);
    assert.deepEqual(capture.turns.map(turn => turn.sourceOrdinal), [1, 3], 'the asking turn is a turn of the capture');
    const last = capture.slots.at(-1);
    assert.ok(last.entities.some(entity => entity.sourceOrdinal === 4 && entity.kind === 'call'), 'the call of the work before the pull is in the last block');
    assert.ok(last.entities.every(entity => entity.sourceOrdinal <= 5));
  });

  test('a skeleton pulled again is bounded by the first call: the same snapshot, whatever the log holds after it', async () => {
    const first = snapshotDigest(await captureOf(PULLS.slice(0, 7)));
    assert.equal(snapshotDigest(await captureOf(PULLS.slice(0, 8))), first);
    assert.equal(snapshotDigest(await captureOf(PULLS)), first);
  });
});

// ── The tools that read history ────────────────────────────────────────────────────────────────────────────────────────

describe('the result of a history tool is dialogue', () => {
  // What `history_grep`, `history_notes` and `history_locate` recalled is searched like the result of any tool, so a literal
  // the model recalled is found again at the row of the result that brought it back.
  const TOOLS = ['history_grep', 'history_notes', 'history_locate'];

  test('DSH: a literal a history tool returned is found at the row of its result', async () => {
    const events = sessionLog([
      systemMessage(),                                                                                     // 0
      userMessage({ text: 'recall the parser work' }),                                                    // 1
      ...TOOLS.flatMap(name => [
        assistantMessage({ toolCalls: [call(`${name}-call`, name, { q: ['parser'] })] }),
        toolResult({ callId: `${name}-call`, text: `${name.toUpperCase()}-ECHO-NEEDLE recalled` }),
      ]),                                                                                                  // 2-7
      assistantMessage({ text: 'back to the work' }),                                                      // 8
    ]);
    const lineage = [seed('echo-dsh', events)];
    const text = await grep(lineage, TOOLS.map(name => `${name.toUpperCase()}-ECHO-NEEDLE`));
    assert.deepEqual(hitsOf(text), ['S1:3 R', 'S1:5 R', 'S1:7 R']);
    assert.deepEqual(rowLinesOf(await grep(lineage, ['back to the work'])), ['S1:8 A: back to the work']);
  });

  test('Claude Code: the same under the MCP-qualified names', async () => {
    const pairs = TOOLS.flatMap((name, i) => [
      assistantToolUse({ uuid: `a${i}`, messageId: `m${i}`, toolUseId: `t${i}`, name: `${MCP}${name}`, input: { q: ['parser'] }, timestamp: ts(2 + 2 * i) }),
      claudeToolResult({ uuid: `r${i}`, toolUseId: `t${i}`, content: `${name.toUpperCase()}-ECHO-NEEDLE recalled`, timestamp: ts(3 + 2 * i) }),
    ]);
    const entries = chain([claudeUser({ uuid: 'u1', text: 'recall the parser work', timestamp: ts(1) }), ...pairs]);
    const lineage = [member('echo-cc', { locator: writeTranscript(dir, entries) })];
    const host = { dialogueSource: ccSource, dialogueProjection: ccProjection };
    const text = await grep(lineage, TOOLS.map(name => `${name.toUpperCase()}-ECHO-NEEDLE`), null, host);
    assert.deepEqual(hitsOf(text), ['S1:3 R', 'S1:5 R', 'S1:7 R']);
  });
});
