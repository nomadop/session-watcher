// test/history-grep.read.test.js — `grepHistory`, the read of the log behind `history_grep`: which rows of which members it
// searches, which block each hit goes under, what the row budget takes in and the lines it closes with. DSH logs come from the
// shared event builders over the real Dialogue seam, one Claude Code log from the shared transcript builders; the Store is a
// real one in a temp dir.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStore, closeStore } from '../lib/store.js';
import { createBlockReader } from '../lib/history-blocks.js';
import { grepHistory, notePreview } from '../lib/history-grep.js';
import { readHistoryNotes } from '../lib/history-notes.js';
import { isWithinRowCap } from '../lib/history-render.js';
import {
  DEFAULT_CTP, HISTORY_GREP_NEIGHBOR_BLOCKS, HISTORY_GREP_ROWS, HISTORY_GREP_TOKENS, HISTORY_ROW_TOKENS, NOTE_PREVIEW_TOKENS, SLOT_CUE_CHARS,
} from '../lib/constants.js';
import { cueText } from '../lib/cue.js';
import { estimateTextTokens, truncateToTokens, truncationMarker } from '../lib/turn-history-budget.js';
import { createDshDialogueSource } from '../lib/harness/dsh/dialogue-source.js';
import { createDshDialogueProjection } from '../lib/harness/dsh/history-turn-rules.js';
import { createClaudeCodeDialogueSource } from '../lib/harness/claude-code/dialogue-source.js';
import { createClaudeCodeDialogueProjection } from '../lib/harness/claude-code/history-turn-rules.js';
import { assistantMessage, compactCheckpoint, sessionLog, systemMessage, toolResult, userMessage } from './helpers/dsh-events.js';
import {
  assistantObservation, assistantToolUse, chain, toolResult as claudeToolResult, ts, userMessage as claudeUser, writeTranscript,
} from './helpers/transcript-fixtures.js';
import { loadedTokenOf } from '../dsh/src/handoff-text.js';

const dir = mkdtempSync(join(tmpdir(), 'sw-history-grep-'));
const store = openStore(join(dir, 't.sqlite'));
after(() => { closeStore(store); rmSync(dir, { recursive: true, force: true }); });

const OPEN_WINDOW = { after: null, through: Number.MAX_SAFE_INTEGER };
const member = (sessionId, { window = OPEN_WINDOW, locator = sessionId } = {}) =>
  ({ sessionId, sourceLocator: locator, sourceLabel: locator, handoffId: 1, window });

const dshProjection = createDshDialogueProjection({ loadedTokenOf });
const dshLogs = new Map();
const dshSource = createDshDialogueSource({
  readSession: async (id) => {
    if (!dshLogs.has(id)) throw new Error(`no log for ${id}`);
    return { events: dshLogs.get(id) };
  },
});
// The Sources a call opened, by locator, in order.
const countingSource = (opened) => ({ read: async (locator, options) => { opened.push(locator); return dshSource.read(locator, options); } });
const grep = (lineage, literals, range = null, extra = {}) => grepHistory({
  store, lineage, literals, range, dialogueSource: dshSource, dialogueProjection: dshProjection, ...extra,
});

// A record of the session at the event `seq`, as the write path stores one: a block's head holds its note and last event.
const record = (events, sessionId, seq, { u = '', note = null, end = null, originalChars = u.length } = {}) =>
  store.upsertTurnNotes([{
    sourceSessionId: sessionId, anchorUuid: String(seq), uText: u, uOriginalChars: originalChars, note,
    searchTerms: '', sourceTimestamp: events[seq].time, slotEnd: end,
  }]);
const seed = (sessionId, events, records = [], options) => {
  dshLogs.set(sessionId, events);
  for (const [seq, fields] of records) record(events, sessionId, seq, fields);
  return member(sessionId, options);
};

const lines = text => text.split('\n');
const rowLinesOf = text => lines(text).filter(line => /^S\d+:\d+ [UHACR]( \(result S\d+:\d+\))?: /.test(line));
const BLOCK_HEADER = /^S\d+:\d+-\d+$/;
const blockHeaders = text => lines(text).filter(line => BLOCK_HEADER.test(line));
const NOTE_A = 'note A: parser fixed, tests run';

// ── The log most cases read: one block over rows 1 to 6, rows of no block after it ────────────────────────────────

const MAIN = (() => {
  const events = sessionLog([
    systemMessage(),                                                                                     // 0
    userMessage({ text: 'Fix the parser' }),                                                             // 1  block A, with its words
    assistantMessage({ text: 'Reading the parser', toolCalls: [{ id: 'c1', name: 'fetch_source', arguments: '{"path":"src/parser.js"}' }] }), // 2
    toolResult({ callId: 'c1', text: 'export function parse() { /* needle-one */ }' }),                 // 3
    userMessage({ text: 'Now the tests' }),                                                              // 4  a user row inside block A
    assistantMessage({ text: 'Running the tests, needle-two' }),                                         // 5
    assistantMessage({ text: 'All green' }),                                                             // 6  the block's last row
    userMessage({ text: 'Gap question needle-three' }),                                                  // 7  in no block
    assistantMessage({ text: 'gap answer needle-three' }),                                               // 8
    userMessage({ text: 'Unhit gap question' }),                                                         // 9
  ]);
  return seed('main', events, [
    [1, { u: 'Fix the parser', note: NOTE_A, end: 6 }],
    [4, { u: 'Now the tests' }],
    [7, { u: 'Gap question needle-three' }],
    [9, { u: 'Unhit gap question' }],
  ]);
})();

// ── Where a hit goes ───────────────────────────────────────────────────────────

test('a hit goes under the block that covers it, with the block\'s user rows in row order and its note last', async () => {
  assert.equal(await grep([MAIN], ['needle-one']), [
    'S1  main', '', 'S1:1-6', 'S1:1 U: Fix the parser', 'S1:3 R: export function parse() { /* needle-one */ }', 'S1:4 U: Now the tests', `| ${NOTE_A}`,
  ].join('\n'));
});

test('a hit in no block is a line of its own with no block header and no note, and a stored user message nothing hit is not listed', async () => {
  assert.equal(await grep([MAIN], ['needle-three']), [
    'S1  main', '', 'S1:7 U: Gap question needle-three', '', 'S1:8 A: gap answer needle-three',
  ].join('\n'));
});

test('the range is taken strictly by row: a hit of the same block outside it is not listed, and the block header keeps the block\'s whole interval', async () => {
  assert.equal(await grep([MAIN], ['needle'], 'S1:5-S1:8'), [
    'S1  main', '', 'S1:1-6', 'S1:1 U: Fix the parser', 'S1:4 U: Now the tests', 'S1:5 A: Running the tests, needle-two', `| ${NOTE_A}`,
    '', 'S1:7 U: Gap question needle-three', '', 'S1:8 A: gap answer needle-three',
  ].join('\n'));
});

test('a hit in the user\'s own words is one row, a U row, not one of the block\'s user rows and another of the hit', async () => {
  const text = await grep([MAIN], ['tests']);
  assert.equal(lines(text).filter(line => line.startsWith('S1:4 ')).length, 1);
  assert.deepEqual(rowLinesOf(text), ['S1:1 U: Fix the parser', 'S1:4 U: Now the tests', 'S1:5 A: Running the tests, needle-two']);
});

test('the same call on the same log gives the same text', async () => {
  const first = await grep([MAIN], ['needle', 'parser']);
  assert.equal(await grep([MAIN], ['needle', 'parser']), first);
});

// ── The kinds of row ───────────────────────────────────────────────────────────

test('a hit row is of the kind of the entity that holds the literal: U, H, A, C and R on a DSH log', async () => {
  const events = sessionLog([
    systemMessage(),                                                                                     // 0
    userMessage({ text: 'ask kindneedle' }),                                                             // 1
    userMessage({ text: 'report kindneedle', kind: 'subagent-report' }),                                 // 2
    assistantMessage({ text: 'body kindneedle' }),                                                       // 3
    assistantMessage({ toolCalls: [{ id: 'k9', name: 'kindneedle_tool', arguments: '{}' }] }),           // 4
    toolResult({ callId: 'k9', text: 'out kindneedle' }),                                                // 5
  ]);
  const text = await grep([seed('kinds', events, [[1, { u: 'ask kindneedle', note: 'kinds', end: 5 }]])], ['kindneedle']);
  assert.deepEqual(rowLinesOf(text), [
    'S1:1 U: ask kindneedle', 'S1:2 H: report kindneedle', 'S1:3 A: body kindneedle', 'S1:4 C (result S1:5): kindneedle_tool', 'S1:5 R: out kindneedle',
  ]);
});

test('a call is found by its name and by its input', async () => {
  assert.deepEqual(rowLinesOf(await grep([MAIN], ['fetch_source'])).filter(line => line.startsWith('S1:2 ')), ['S1:2 C (result S1:3): fetch_source']);
  assert.deepEqual(rowLinesOf(await grep([MAIN], ['src/parser.js'])).filter(line => line.startsWith('S1:2 ')), ['S1:2 C (result S1:3): {"path":"src/parser.js"}']);
});

test('a Claude Code log reads the same way: the user, the call, its result and the assistant\'s text', async () => {
  const entries = chain([
    claudeUser({ uuid: 'u1', text: 'Fix the parser', timestamp: ts(1) }),
    assistantToolUse({ uuid: 'a1', messageId: 'm1', toolUseId: 'toolu_1', name: 'Read', input: { file_path: '/src/parser.js' }, text: 'looking at it', timestamp: ts(2) }),
    claudeToolResult({ uuid: 'r1', toolUseId: 'toolu_1', content: 'export const needle = 1', timestamp: ts(3) }),
    assistantObservation({ uuid: 'a2', messageId: 'm2', blocks: [{ type: 'text', text: 'The needle is in parser.js' }], timestamp: ts(4) }),
    claudeUser({ uuid: 'u2', text: 'And the lexer', timestamp: ts(5) }),
  ]);
  const locator = writeTranscript(dir, entries);
  store.upsertTurnNotes([{
    sourceSessionId: 'cc-grep', anchorUuid: 'u1', uText: 'Fix the parser', uOriginalChars: 14, note: 'parser fixed', searchTerms: '',
    sourceTimestamp: Date.parse(ts(1)), slotEnd: 4,
  }]);
  const lineage = [member('cc-grep', { locator })];
  const run = (literals, range) => grepHistory({
    store, lineage, literals, range: range ?? null,
    dialogueSource: createClaudeCodeDialogueSource(), dialogueProjection: createClaudeCodeDialogueProjection(),
  });
  assert.equal(await run(['needle']), [
    `S1  ${locator}`, '', 'S1:1-4', 'S1:1 U: Fix the parser', 'S1:3 R: export const needle = 1', 'S1:4 A: The needle is in parser.js', '| parser fixed',
  ].join('\n'));
  assert.deepEqual(rowLinesOf(await run(['Read'])), ['S1:1 U: Fix the parser', 'S1:2 C (result S1:3): Read']);
  assert.deepEqual(rowLinesOf(await run(['fix the'])), ['S1:1 U: Fix the parser']);
});

// ── A call points at its result ────────────────────────────────────────────────

// The address a hit row's `(result …)` names, or null where the row has none.
const resultAddressOf = line => /\(result (S\d+:\d+)\)/.exec(line)?.[1] ?? null;

test('a DSH call row names the row of its own result, not the neighbouring call\'s, and the address read as a range finds the result row', async () => {
  const events = sessionLog([
    systemMessage(),                                                                                     // 0
    userMessage({ text: 'run both' }),                                                                   // 1
    assistantMessage({ toolCalls: [                                                                      // 2  two calls on one row
      { id: 'c1', name: 'alpha_tool', arguments: '{}' }, { id: 'c2', name: 'beta_tool', arguments: '{}' },
    ] }),
    toolResult({ callId: 'c2', text: 'out-beta' }),                                                      // 3  the second call answers first
    toolResult({ callId: 'c1', text: 'out-alpha' }),                                                     // 4
    assistantMessage({ step: 2, toolCalls: [{ id: 'c3', name: 'gamma_tool', arguments: '{}' }] }),       // 5  never answered
    assistantMessage({ step: 3, text: 'done' }),                                                         // 6
  ]);
  const lineage = [seed('pair-dsh', events)];
  assert.deepEqual(rowLinesOf(await grep(lineage, ['alpha_tool'])), ['S1:2 C (result S1:4): alpha_tool']);
  assert.deepEqual(rowLinesOf(await grep(lineage, ['beta_tool'])), ['S1:2 C (result S1:3): beta_tool']);
  assert.deepEqual(rowLinesOf(await grep(lineage, ['gamma_tool'])), ['S1:5 C: gamma_tool']);
  assert.deepEqual(rowLinesOf(await grep(lineage, ['out-alpha'])), ['S1:4 R: out-alpha']);
  const address = resultAddressOf(rowLinesOf(await grep(lineage, ['alpha_tool']))[0]);
  assert.deepEqual(rowLinesOf(await grep(lineage, ['out-'], address)), ['S1:4 R: out-alpha']);
});

test('a Claude Code call row names the row of its own result, and a call with no result and a result row carry no mark', async () => {
  const entries = chain([
    claudeUser({ uuid: 'u1', text: 'run both', timestamp: ts(1) }),
    assistantToolUse({ uuid: 'a1', messageId: 'm1', toolUseId: 'toolu_a', name: 'ReadAlpha', input: { file_path: '/alpha.js' }, timestamp: ts(2) }),
    assistantToolUse({ uuid: 'a2', messageId: 'm1', toolUseId: 'toolu_b', name: 'ReadBeta', input: { file_path: '/beta.js' }, timestamp: ts(3) }),
    claudeToolResult({ uuid: 'r2', toolUseId: 'toolu_b', content: 'out-beta', timestamp: ts(4) }),
    claudeToolResult({ uuid: 'r1', toolUseId: 'toolu_a', content: 'out-alpha', timestamp: ts(5) }),
    assistantToolUse({ uuid: 'a3', messageId: 'm2', toolUseId: 'toolu_c', name: 'ReadGamma', input: { file_path: '/gamma.js' }, timestamp: ts(6) }),
  ]);
  const lineage = [member('cc-pair', { locator: writeTranscript(dir, entries) })];
  const run = (literals, range = null) => grepHistory({
    store, lineage, literals, range, dialogueSource: createClaudeCodeDialogueSource(), dialogueProjection: createClaudeCodeDialogueProjection(),
  });
  assert.deepEqual(rowLinesOf(await run(['ReadAlpha'])), ['S1:2 C (result S1:5): ReadAlpha']);
  assert.deepEqual(rowLinesOf(await run(['beta.js'])), ['S1:3 C (result S1:4): {"file_path":"/beta.js"}']);
  assert.deepEqual(rowLinesOf(await run(['ReadGamma'])), ['S1:6 C: ReadGamma']);
  assert.deepEqual(rowLinesOf(await run(['out-alpha'])), ['S1:5 R: out-alpha']);
  assert.deepEqual(rowLinesOf(await run(['out-'], resultAddressOf(rowLinesOf(await run(['ReadAlpha']))[0]))), ['S1:5 R: out-alpha']);
});

test('a call row names its result only where a member of the lineage holds the result row: a window that ends between them leaves the call alone', async () => {
  const events = sessionLog([
    systemMessage(),                                                                                     // 0
    userMessage({ text: 'run it' }),                                                                     // 1
    assistantMessage({ toolCalls: [{ id: 'w1', name: 'window_tool', arguments: '{}' }] }),               // 2  the last row the window holds
    toolResult({ callId: 'w1', text: 'out-window' }),                                                    // 3  after the window ends
    assistantMessage({ step: 2, text: 'done' }),                                                         // 4
  ]);
  const bounded = seed('pair-window', events, [], { window: { after: null, through: events[2].time } });
  assert.deepEqual(rowLinesOf(await grep([bounded], ['window_tool'])), ['S1:2 C: window_tool']);
  const whole = seed('pair-window-open', events);
  assert.deepEqual(rowLinesOf(await grep([whole], ['window_tool'])), ['S1:2 C (result S1:3): window_tool']);
});

// ── How a block opens ──────────────────────────────────────────────────────────

test('a block that opens on the model or on a delivered message keeps its opening line under the header, as `history_notes` shows it', async () => {
  const events = sessionLog([
    systemMessage(),                                                                                     // 0
    userMessage({ text: 'Plan the migration' }),                                                         // 1  a user head no record is stored at
    assistantMessage({ text: 'reading the schema' }),                                                    // 2
    assistantMessage({ text: 'patching open-needle' }),                                                  // 3  block P, opens on the model
    assistantMessage({ text: 'patched' }),                                                               // 4
    userMessage({ text: 'the subagent finished', kind: 'subagent-report' }),                             // 5  block D, opens on a delivered message
    assistantMessage({ text: 'noted delivered-needle' }),                                                // 6
    userMessage({ text: 'Now the tests open-needle' }),                                                  // 7  block U, opens on a user message
    assistantMessage({ text: 'running' }),                                                               // 8
  ]);
  const lineage = [seed('openings', events, [
    [3, { note: 'patched', end: 4 }], [5, { note: 'reported', end: 6 }], [7, { u: 'Now the tests open-needle', note: 'tests', end: 8 }],
  ])];
  const continues = `continues S1:1 U: ${cueText('Plan the migration', SLOT_CUE_CHARS)}`;
  assert.equal(await grep(lineage, ['patching open-needle']), ['S1  openings', '', 'S1:3-4', continues, 'S1:3 A: patching open-needle', '| patched'].join('\n'));
  assert.equal(await grep(lineage, ['delivered-needle']), [
    'S1  openings', '', 'S1:5-6', 'opens on a delivered message', 'S1:6 A: noted delivered-needle', '| reported',
  ].join('\n'));
  assert.equal(await grep(lineage, ['Now the tests']), ['S1  openings', '', 'S1:7-8', 'S1:7 U: Now the tests open-needle', '| tests'].join('\n'), 'a block that opens on a user message has none');
  // The same lines where the block is the second search's.
  assert.deepEqual(lines(await grep(lineage, ['patching open-needle'], 'S1:6')).slice(0, 7), ['no hit in S1:6', 'outside S1:6:', '', 'S1  openings', '', 'S1:3-4', continues]);
});

// ── What a row prints ──────────────────────────────────────────────────────────

const LONG = 'x'.repeat(3000);
const stripped = line => line.replace(/^S\d+:\d+ [UHACR]( \(result S\d+:\d+\))?: /, '').replace(/^…/, '').replace(/…$/, '');

test('a hit in the user\'s words that the store cut prints once, as the window around the hit in the log\'s own text', async () => {
  const text = `${LONG} user-needle ${LONG}`;
  const events = sessionLog([systemMessage(), userMessage({ text }), assistantMessage({ text: 'ok' })]);
  const cut = truncateToTokens(text, 200, DEFAULT_CTP);
  const out = await grep([seed('long-user', events, [[1, { u: cut, originalChars: text.length, note: 'long ask', end: 2 }]])], ['user-needle']);
  const rows = rowLinesOf(out);
  assert.equal(rows.length, 1);
  assert.ok(rows[0].startsWith('S1:1 U: …') && rows[0].endsWith('…'));
  assert.ok(rows[0].includes('user-needle'));
  assert.equal(rows[0].includes('[truncated'), false);
  assert.ok(isWithinRowCap(stripped(rows[0])));
});

test('a hit in a long result or a long call input prints the window around it, whole literal in, the rest of the row out', async () => {
  const events = sessionLog([
    systemMessage(),
    userMessage({ text: 'go' }),
    assistantMessage({ toolCalls: [{ id: 'l1', name: 'bash', arguments: JSON.stringify({ command: `${LONG}call-needle${LONG}` }) }] }),
    toolResult({ callId: 'l1', text: `${LONG}res-needle${LONG}` }),
  ]);
  const lineage = [seed('long-rows', events, [[1, { u: 'go', note: 'long rows', end: 3 }]])];
  const inCall = rowLinesOf(await grep(lineage, ['call-needle'])).filter(line => line.startsWith('S1:2 '));
  const inResult = rowLinesOf(await grep(lineage, ['res-needle'])).filter(line => line.startsWith('S1:3 '));
  for (const [rows, literal] of [[inCall, 'call-needle'], [inResult, 'res-needle']]) {
    assert.equal(rows.length, 1);
    assert.ok(rows[0].includes(literal));
    assert.ok(rows[0].includes('…'));
    assert.ok(isWithinRowCap(stripped(rows[0])));
    assert.ok(rows[0].length < LONG.length, 'not the whole row');
  }
});

test('line breaks in a printed text repeat the prefix of the row on every physical line, unescaped', async () => {
  const events = sessionLog([
    systemMessage(), userMessage({ text: 'go' }), assistantMessage({ toolCalls: [{ id: 'n1', name: 'bash', arguments: '{}' }] }),
    toolResult({ callId: 'n1', text: 'line one\nthe nl-needle line\nline three' }),
  ]);
  const out = await grep([seed('newlines', events, [[1, { u: 'go', note: 'nl', end: 3 }]])], ['nl-needle']);
  assert.ok(out.includes('S1:3 R: line one\nS1:3 R: the nl-needle line\nS1:3 R: line three'));
});

test('a user row prints the stored words, and a cut the store made carries its counted marker', async () => {
  const events = sessionLog([systemMessage(), userMessage({ text: 'a long question' }), assistantMessage({ text: 'reply with cutneedle' })]);
  const out = await grep([seed('cut-row', events, [[1, { u: 'a long qu', originalChars: 4000, note: 'answered', end: 2 }]])], ['cutneedle']);
  assert.ok(out.includes(`S1:1 U: a long qu${truncationMarker(4000)}`));
});

// A question the user answers: the answer's words are the stored user row and sit on the very row the result does.
test('a user row on the result row a hit is in is printed beside it, the same address once as U and once as R', async () => {
  const answer = 'answer-literal ship after the freeze';
  const events = sessionLog([
    systemMessage(),                                                                                     // 0
    userMessage({ text: 'Pick a plan' }),                                                                // 1
    assistantMessage({                                                                                   // 2
      text: 'asking', toolCalls: [{ id: 'ask1', name: 'ask_user_question', arguments: JSON.stringify({ questions: [{ id: 'plan', question: 'which?', options: [{ label: 'Ship' }] }] }) }],
    }),
    toolResult({ callId: 'ask1', text: JSON.stringify({ answers: [{ id: 'plan', selected: [], custom: answer }] }) }), // 3
    assistantMessage({ text: 'shipping' }),                                                              // 4
  ]);
  const out = await grep([seed('ask', events, [[1, { u: 'Pick a plan', note: 'one', end: 2 }], [3, { u: answer, note: 'two', end: 4 }]])], ['answer-literal']);
  assert.deepEqual(rowLinesOf(out).map(line => line.slice(0, 8)), ['S1:3 U: ', 'S1:3 R: ']);
  assert.ok(rowLinesOf(out)[0].startsWith(`S1:3 U: ${answer}`));
  assert.deepEqual(blockHeaders(out), ['S1:3-4']);
});

// ── The note ───────────────────────────────────────────────────────────────────

test('a note longer than the preview is cut to it with the counted marker, a shorter one is printed as it is', async () => {
  const note = 'n'.repeat(3000);
  const events = sessionLog([systemMessage(), userMessage({ text: 'ask' }), assistantMessage({ text: 'noteneedle' })]);
  const out = await grep([seed('long-note', events, [[1, { u: 'ask', note, end: 2 }]])], ['noteneedle']);
  assert.equal(lines(out).at(-1), `| ${truncateToTokens(note, NOTE_PREVIEW_TOKENS, DEFAULT_CTP)}${truncationMarker(note.length)}`);
  assert.equal(notePreview('short'), 'short');
  assert.equal(notePreview(note), `${truncateToTokens(note, NOTE_PREVIEW_TOKENS, DEFAULT_CTP)}${truncationMarker(note.length)}`);
});

// ── The budget counts hit rows ─────────────────────────────────────────────────

// One block: a user row and `count` assistant rows each holding `hit`, every row with `pad` characters more.
function hitsLog(tag, count, { pad = '', word = 'hit', note = 'note' } = {}) {
  const events = sessionLog([systemMessage(), userMessage({ text: `ask ${tag}` }), ...Array.from({ length: count }, (_, i) => assistantMessage({ text: `${word} ${tag} ${i} ${pad}` }))]);
  return seed(tag, events, [[1, { u: `ask ${tag}`, note, end: count + 1 }]]);
}

test('exactly HISTORY_GREP_ROWS hits are listed with no closing line; one more writes it, and the oldest is the one not listed', async () => {
  const exact = await grep([hitsLog('exact', HISTORY_GREP_ROWS)], ['hit']);
  assert.equal(rowLinesOf(exact).filter(line => / A: /.test(line)).length, HISTORY_GREP_ROWS);
  assert.equal(exact.includes('cut:'), false);
  const over = await grep([hitsLog('over', HISTORY_GREP_ROWS + 1)], ['hit']);
  const rows = rowLinesOf(over).filter(line => / A: /.test(line));
  assert.equal(rows.length, HISTORY_GREP_ROWS);
  assert.equal(rows.some(line => line.includes('hit over 0 ')), false, 'the oldest hit is dropped');
  assert.ok(rows.some(line => line.includes(`hit over ${HISTORY_GREP_ROWS} `)), 'the newest is kept');
  assert.equal(lines(over).at(-1), 'cut: more hits not listed; narrow range to list them');
});

test('Only hits count toward HISTORY_GREP_ROWS: a full set of hits still lists the block\'s context', async () => {
  const pad = 'p'.repeat(120);
  const events = sessionLog([
    systemMessage(), userMessage({ text: 'ask many' }),
    ...Array.from({ length: HISTORY_GREP_ROWS }, (_, i) => assistantMessage({ text: `hit many ${i} ${pad}` })),
    ...Array.from({ length: 40 }, (_, i) => userMessage({ text: `another question ${i} ${pad}` })),
  ]);
  const first = HISTORY_GREP_ROWS + 2;
  const records = [[1, { u: 'ask many', note: 'n'.repeat(3000), end: first + 39 }]];
  for (let i = 0; i < 40; i++) records.push([first + i, { u: `another question ${i} ${pad}` }]);
  const out = await grep([seed('many', events, records)], ['hit many']);
  assert.equal(rowLinesOf(out).filter(line => / A: /.test(line)).length, HISTORY_GREP_ROWS);
  assert.equal(rowLinesOf(out).filter(line => / U: /.test(line)).length, 41);
  assert.equal(out.includes('cut:'), false);
  assert.ok(estimateTextTokens(out, DEFAULT_CTP) <= HISTORY_GREP_TOKENS, 'precondition: the answer is within the token bound, so nothing but the row count could cut it');
});

// ── The answer is bounded by tokens ────────────────────────────────────────────

const tokensOf = text => estimateTextTokens(text, DEFAULT_CTP);
const ROW_CHARS = HISTORY_ROW_TOKENS * DEFAULT_CTP.ascii;
const printed = text => (text.length > ROW_CHARS ? `${text.slice(0, ROW_CHARS)}…` : text);

// `count` blocks, each a head (a user row, or for the blocks of `delivered` a message a subagent delivered), `quiet` rows that hit nothing, `perBlock` rows that hold `fat` and then `width` characters, and a note; after the
// last block, with `solo`, one row that holds `fat` and then `solo` characters and lies in no block. `more` gives the characters the first hit row of a block gets over `width`, `long` those its last gets (a row that is
// longer than a row prints is printed windowed, as `printed` gives it), `rare` the blocks whose first hit row also says `rare`. `item(i)` is the lines the block `i` prints as under `label`, `answer` the answer of the items
// `indexes` (oldest first, as printed), the row of no block after them with `lone`, and then the lines `trailer`.
function fatBlocks(tag, count, { perBlock = 1, quiet = 0, width = 1, more = {}, long = {}, rare = [], delivered = [], solo = null } = {}) {
  const start = i => 1 + (1 + quiet + perBlock) * i;
  const hitText = (i, j) => `fat ${tag} ${i} ${j}${j === 0 && rare.includes(i) ? ' rare' : ''} ${'x'.repeat(width + (j === 0 ? more[i] ?? 0 : 0) + (j === perBlock - 1 ? long[i] ?? 0 : 0))}`;
  const soloText = `fat ${tag} solo ${'x'.repeat(solo ?? 0)}`;
  const raw = [systemMessage()];
  const records = [];
  for (let i = 0; i < count; i++) {
    const delivers = delivered.includes(i);
    raw.push(userMessage(delivers ? { text: `report ${tag} ${i}`, kind: 'subagent-report' } : { text: `ask ${tag} ${i}` }));
    for (let q = 0; q < quiet; q++) raw.push(assistantMessage({ text: `quiet ${tag} ${i} ${q}` }));
    for (let j = 0; j < perBlock; j++) raw.push(assistantMessage({ text: hitText(i, j) }));
    records.push([start(i), { ...(delivers ? {} : { u: `ask ${tag} ${i}` }), note: `n ${tag} ${i}`, end: start(i) + quiet + perBlock }]);
  }
  if (solo !== null) raw.push(assistantMessage({ text: soloText }));
  const item = (i, label = 'S1') => [
    `${label}:${start(i)}-${start(i) + quiet + perBlock}`, delivered.includes(i) ? 'opens on a delivered message' : `${label}:${start(i)} U: ask ${tag} ${i}`,
    ...Array.from({ length: perBlock }, (_, j) => `${label}:${start(i) + 1 + quiet + j} A: ${printed(hitText(i, j))}`), `| n ${tag} ${i}`,
  ].join('\n');
  const answer = (indexes, { label = 'S1', lone = false, trailer = [] } = {}) => [
    `${label}  ${tag}`, ...indexes.map(i => item(i, label)), ...(lone ? [`${label}:${start(count)} A: ${printed(soloText)}`] : []), ...(trailer.length > 0 ? [trailer.join('\n')] : []),
  ].join('\n\n');
  return { member: seed(tag, sessionLog(raw), records), item, answer, start };
}
const upTo = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => from + i);
const CUT = 'cut: more hits not listed; narrow range to list them';

test('an answer keeps the newer items of the hits that HISTORY_GREP_TOKENS tokens print and lists them in the order of the log: the item that would take it past them is not listed at all, the cut line says hits were left, and the row cap was not reached', async () => {
  const fat = fatBlocks('bud', 9, { perBlock: 3, width: 455 });
  const kept = 8;
  const keeps = count => fat.answer(upTo(9 - count, 8));
  assert.ok(9 * 3 < HISTORY_GREP_ROWS, 'precondition: fewer hits than the row cap holds');
  assert.ok(tokensOf(keeps(kept)) <= HISTORY_GREP_TOKENS && tokensOf(keeps(kept + 1)) > HISTORY_GREP_TOKENS, `precondition: ${tokensOf(keeps(kept))} and ${tokensOf(keeps(kept + 1))} tokens`);
  assert.equal(await grep([fat.member], ['fat']), `${keeps(kept)}\n\n${CUT}`);
});

test('an item is listed whole or not at all: the block that would be listed up to a row of it is left out with every row, its header and its note', async () => {
  const fresh = fatBlocks('whole-new', 1, { perBlock: 15, width: 500 });
  const old = fatBlocks('whole-old', 1, { perBlock: 15, width: 500 });
  const room = HISTORY_GREP_TOKENS - tokensOf(fresh.answer([0], { label: 'S2' }));
  assert.ok(room > 1000 && tokensOf(old.item(0, 'S1')) > room, `precondition: the older block of ${tokensOf(old.item(0, 'S1'))} tokens would be listed up to some of its rows in the ${room} that are left`);
  assert.equal(await grep([old.member, fresh.member], ['fat']), `${fresh.answer([0], { label: 'S2' })}\n\n${CUT}`);
});

test('the answer stops at the item that does not fit and takes no item after it: an older block small enough for the room that is left is not listed either', async () => {
  const old = fatBlocks('stop-old', 1, { perBlock: 3, width: 20 });
  const big = fatBlocks('stop-big', 1, { perBlock: 22, width: 560 });
  const fresh = fatBlocks('stop-new', 1, { perBlock: 3, width: 20 });
  const room = HISTORY_GREP_TOKENS - tokensOf(fresh.answer([0], { label: 'S3' }));
  assert.ok(tokensOf(big.item(0, 'S2')) > room && tokensOf(old.item(0, 'S1')) < room, 'precondition: the middle block does not fit and the oldest would');
  assert.equal(await grep([old.member, big.member, fresh.member], ['fat']), `${fresh.answer([0], { label: 'S3' })}\n\n${CUT}`);
});

test('the first item is listed whole whatever it prints, and the cut line is there only where hits were left out: the one block that is over the budget alone has no cut line, one with an older block beside it has', async () => {
  const lone = fatBlocks('first-lone', 1, { perBlock: 22, width: 560 });
  assert.ok(tokensOf(lone.answer([0])) > HISTORY_GREP_TOKENS, `precondition: ${tokensOf(lone.answer([0]))} tokens`);
  assert.equal(await grep([lone.member], ['fat']), lone.answer([0]));

  const old = fatBlocks('first-old', 1, { perBlock: 3, width: 20 });
  const fresh = fatBlocks('first-new', 1, { perBlock: 22, width: 560 });
  assert.equal(await grep([old.member, fresh.member], ['fat']), `${fresh.answer([0], { label: 'S2' })}\n\n${CUT}`);
});

test('the row cap comes before the token bound, for one literal and for several: of more hits than it holds the oldest is left out first, and the hit it left out is no weight on the bound, so the older block keeps its newer hit where its two hits would take it past the bound', async () => {
  for (const [suffix, literals, rare] of [['', ['fat'], []], ['2', ['fat', 'rare'], [0]]]) {
    const fresh = fatBlocks(`rowcap-new${suffix}`, 1, { perBlock: HISTORY_GREP_ROWS - 1, width: 360, rare });
    const old = fatBlocks(`rowcap-old${suffix}`, 1, { perBlock: 2, width: 360, rare });
    const cutHit = lineOf => !lineOf.includes(`fat rowcap-old${suffix} 0 0 `);
    const kept = `${old.answer([0], { label: 'S1' }).split('\n').filter(cutHit).join('\n')}\n\n${fresh.answer([0], { label: 'S2' })}`;
    const whole = `${old.answer([0], { label: 'S1' })}\n\n${fresh.answer([0], { label: 'S2' })}`;
    assert.ok(2 + HISTORY_GREP_ROWS - 1 > HISTORY_GREP_ROWS, 'precondition: more hits than the row cap holds');
    assert.ok(tokensOf(kept) <= HISTORY_GREP_TOKENS && tokensOf(whole) > HISTORY_GREP_TOKENS, `precondition: the hits the row cap leaves print ${tokensOf(kept)} tokens and the older hit again ${tokensOf(whole)}`);
    const out = await grep([old.member, fresh.member], literals);
    assert.equal(out, `${kept}\n\n${CUT}`, literals.join());
    assert.equal(rowLinesOf(out).filter(line => / A: /.test(line)).length, HISTORY_GREP_ROWS, literals.join());
  }
});

test('both bounds cut the same answer: of more hits than the row cap holds, the newest ones are left and the tokens cut those again, item by item, and no hit the row cap left out takes the place of an item the tokens left out', async () => {
  const fat = fatBlocks('both', 8, { perBlock: 4, width: 500 });
  const kept = upTo(3, 7);
  assert.ok(8 * 4 > HISTORY_GREP_ROWS, 'precondition: more hits than the row cap holds');
  assert.ok(tokensOf(fat.answer(upTo(1, 7))) > HISTORY_GREP_TOKENS, `precondition: the blocks the row cap leaves whole print ${tokensOf(fat.answer(upTo(1, 7)))} tokens`);
  assert.ok(tokensOf(fat.answer(kept)) <= HISTORY_GREP_TOKENS && tokensOf(fat.answer([2, ...kept])) > HISTORY_GREP_TOKENS, `precondition: ${tokensOf(fat.answer(kept))} and ${tokensOf(fat.answer([2, ...kept]))} tokens`);
  const out = await grep([fat.member], ['fat']);
  assert.equal(out, `${fat.answer(kept)}\n\n${CUT}`);
  assert.equal(rowLinesOf(out).filter(line => / A: /.test(line)).length, kept.length * 4);
});

test('exactly HISTORY_GREP_TOKENS tokens are listed with no cut line, the lines of the literals no hit holds and of what was not read after the items not counted, and a row that prints windowed counts as the window; one token more takes the oldest item out and writes the cut line', async () => {
  const width = 350;
  const long = { 5: 400 };
  const base = fatBlocks('exact-0', 10, { perBlock: 3, width, long });
  const every = upTo(0, 9);
  const slack = HISTORY_GREP_TOKENS * DEFAULT_CTP.ascii - base.answer(every).length;
  assert.ok(slack >= 0 && slack < 100, `precondition: ${slack} characters to the budget`);
  const fits = fatBlocks('exact-1', 10, { perBlock: 3, width, long, more: { 0: slack } });
  assert.equal(tokensOf(fits.answer(every)), HISTORY_GREP_TOKENS);
  assert.ok(width + 400 > ROW_CHARS, 'precondition: a row of the answer is longer than a row prints');
  const trailer = ['no hit in the rows scanned: "absent"', 'not read: S1'];
  const gone = member('exact-gone', { locator: 'no-such-log' });
  assert.equal(await grep([fits.member], ['fat']), fits.answer(every), 'exactly the budget: nothing is left out');
  assert.equal(await grep([gone, fits.member], ['fat', 'absent']), fits.answer(every, { label: 'S2', trailer }), 'the lines after the items are of no cost');

  const over = fatBlocks('exact-2', 10, { perBlock: 3, width, long, more: { 0: slack + 2 } });
  assert.equal(tokensOf(over.answer(every)), HISTORY_GREP_TOKENS + 1);
  assert.equal(await grep([over.member], ['fat']), `${over.answer(upTo(1, 9))}\n\n${CUT}`);
});

test('the cut line costs nothing: items that print exactly HISTORY_GREP_TOKENS tokens are listed with an older item left out, and the cut line and the lines after it follow them', async () => {
  const width = 459;
  const base = fatBlocks('edge-0', 9, { perBlock: 3, width });
  const kept = upTo(1, 8);
  const slack = HISTORY_GREP_TOKENS * DEFAULT_CTP.ascii - base.answer(kept, { label: 'S2' }).length;
  assert.ok(slack >= 0 && slack < 100, `precondition: ${slack} characters to the budget`);
  const fat = fatBlocks('edge-1', 9, { perBlock: 3, width, more: { 8: slack } });
  assert.equal(tokensOf(fat.answer(kept, { label: 'S2' })), HISTORY_GREP_TOKENS);
  assert.ok(tokensOf(fat.answer(upTo(0, 8), { label: 'S2' })) > HISTORY_GREP_TOKENS, 'precondition: the oldest item does not fit');
  const gone = member('edge-gone', { locator: 'no-such-log' });
  assert.equal(await grep([gone, fat.member], ['fat', 'absent']), fat.answer(kept, { label: 'S2', trailer: [CUT, 'no hit in the rows scanned: "absent"', 'not read: S1'] }));
});

test('the answer is counted as the one text it prints, whatever it is made of: one token over HISTORY_GREP_TOKENS the oldest item is left out, though without the opening line of a block, without the row of no block, without the blank line between two members or with each member estimated alone it would fit', async () => {
  const width = 440;
  const all = upTo(0, 2);
  const probeA = fatBlocks('tip-a0', 3, { perBlock: 4, width, delivered: [1] });
  const probeB = fatBlocks('tip-b0', 3, { perBlock: 4, width, solo: width });
  const shiftA = (1 - probeA.answer(all).length % 3 + 3) % 3;
  const shiftB = HISTORY_GREP_TOKENS * DEFAULT_CTP.ascii - probeA.answer(all).length - shiftA - probeB.answer(all, { label: 'S2', lone: true }).length;
  assert.ok(shiftB >= 0 && shiftB < 100, `precondition: ${shiftB} characters to the budget`);
  const a = fatBlocks('tip-a1', 3, { perBlock: 4, width, delivered: [1], more: { 2: shiftA } });
  const b = fatBlocks('tip-b1', 3, { perBlock: 4, width, solo: width, more: { 2: shiftB } });
  const whole = `${a.answer(all)}\n\n${b.answer(all, { label: 'S2', lone: true })}`;
  assert.equal(whole.length, HISTORY_GREP_TOKENS * DEFAULT_CTP.ascii + 2, 'precondition: the one text is two characters over the budget, the blank line between the members');
  assert.equal(tokensOf(whole), HISTORY_GREP_TOKENS + 1);
  assert.equal(a.answer(all).length % 3, 1, 'precondition: the first member alone rounds down, the second up, so that the two estimated apart come to the budget');
  assert.equal(tokensOf(a.answer(all)) + tokensOf(b.answer(all, { label: 'S2', lone: true })), HISTORY_GREP_TOKENS);
  const kept = `${a.answer([1, 2])}\n\n${b.answer(all, { label: 'S2', lone: true })}`;
  assert.equal(await grep([a.member, b.member], ['fat']), `${kept}\n\n${CUT}`);
});

test('several literals take the units best first, as they are selected and not as they are printed: the older block that holds both is listed, the newest of the others are, and the oldest of the others is the one left out', async () => {
  const fat = fatBlocks('rank', 9, { perBlock: 3, width: 455, rare: [0] });
  const kept = [0, ...upTo(2, 8)];
  assert.ok(9 * 3 < HISTORY_GREP_ROWS, 'precondition: fewer hits than the row cap holds');
  assert.ok(tokensOf(fat.answer(kept)) <= HISTORY_GREP_TOKENS && tokensOf(fat.answer(upTo(0, 8))) > HISTORY_GREP_TOKENS, `precondition: ${tokensOf(fat.answer(kept))} and ${tokensOf(fat.answer(upTo(0, 8)))} tokens`);
  assert.equal(await grep([fat.member], ['fat', 'rare']), `${fat.answer(kept)}\n\n${CUT}`);
});

test('the search of the blocks around a range that holds no hit is bounded the same: the lines that say so are not counted, so the blocks that print exactly HISTORY_GREP_TOKENS tokens are listed, the neighbour block that would take it over is left out whole, and the cut line follows', async () => {
  const width = 567;
  const base = fatBlocks('around-0', 5, { perBlock: 10, quiet: 1, width });
  const kept = [2, 3];
  const slack = HISTORY_GREP_TOKENS * DEFAULT_CTP.ascii - base.answer(kept).length;
  assert.ok(slack >= 0 && slack < 30, `precondition: ${slack} characters to the budget`);
  const fat = fatBlocks('around-1', 5, { perBlock: 10, quiet: 1, width, more: { 3: slack } });
  const quiet = fat.start(2) + 1;
  const lead = [`no hit in S1:${quiet}`, `outside S1:${quiet}:`, ''].join('\n');
  assert.equal(tokensOf(fat.answer(kept)), HISTORY_GREP_TOKENS);
  assert.ok(tokensOf(`${lead}\n${fat.answer(kept)}`) > HISTORY_GREP_TOKENS && tokensOf(fat.answer([1, ...kept])) > HISTORY_GREP_TOKENS, 'precondition: the lines that say so would take the blocks over the budget');
  assert.equal(await grep([fat.member], ['fat'], `S1:${quiet}`), [`no hit in S1:${quiet}`, `outside S1:${quiet}:`, '', `${fat.answer(kept)}\n\n${CUT}`].join('\n'));
});

// ── A single literal reads newest to oldest and stops ──────────────────────────

test('a single literal opens the older Source only when the newer one has not filled the page, and stops at the first hit that proves a cut', async () => {
  const old = hitsLog('es-old', 3, { word: 'needle' });
  const fresh = hitsLog('es-new', HISTORY_GREP_ROWS + 1, { word: 'needle' });
  const opened = [];
  const out = await grep([old, fresh], ['needle'], null, { dialogueSource: countingSource(opened) });
  assert.equal(lines(out).at(-1), 'cut: more hits not listed; narrow range to list them');
  assert.equal(opened.includes('es-old'), false, 'the older Source is never opened');
  assert.deepEqual(blockHeaders(out), [`S2:1-${HISTORY_GREP_ROWS + 2}`]);

  // Exactly a page in the newer Source: one hit more is needed to prove a cut, and it is in the older Source.
  const exact = hitsLog('es-new-exact', HISTORY_GREP_ROWS, { word: 'needle' });
  const opened2 = [];
  const proven = await grep([old, exact], ['needle'], null, { dialogueSource: countingSource(opened2) });
  assert.ok(opened2.includes('es-old'));
  assert.equal(lines(proven).at(-1), 'cut: more hits not listed; narrow range to list them');
  assert.equal(proven.includes('es-old'), false, 'its hit is not listed');

  // Fewer than a page in the newer: the older fills in and there is no cut.
  const few = hitsLog('es-new-few', 2, { word: 'needle' });
  const all = await grep([old, few], ['needle']);
  assert.equal(rowLinesOf(all).filter(line => / A: /.test(line)).length, 5);
  assert.equal(all.includes('cut:'), false);
});

// ── Several literals read the whole range and rank the blocks ──────────────────

// An older block holding two literals in one row each, then a newer block of `count` rows of the one.
function rankLog(tag, count) {
  const events = sessionLog([
    systemMessage(),
    userMessage({ text: 'old ask' }),                                                                    // 1
    assistantMessage({ text: 'alpha old' }),                                                             // 2
    assistantMessage({ text: 'beta old' }),                                                              // 3
    assistantMessage({ text: 'old done' }),                                                              // 4
    userMessage({ text: 'new ask' }),                                                                    // 5
    ...Array.from({ length: count }, (_, i) => assistantMessage({ text: `alpha new ${i}` })),
  ]);
  return seed(tag, events, [[1, { u: 'old ask', note: 'note old', end: 4 }], [5, { u: 'new ask', note: 'note new', end: 5 + count }]]);
}

test('several literals read every member, and a block holding more of the distinct literals comes before a newer block holding fewer', async () => {
  const opened = [];
  const old = hitsLog('ml-old', 2, { word: 'alpha' });
  const lineage = [old, rankLog('ml-rank', HISTORY_GREP_ROWS)];
  const out = await grep(lineage, ['alpha', 'beta'], null, { dialogueSource: countingSource(opened) });
  assert.deepEqual([...new Set(opened)].sort(), ['ml-old', 'ml-rank'], 'the whole range is scanned');
  const rows = rowLinesOf(out);
  assert.ok(rows.includes('S2:2 A: alpha old') && rows.includes('S2:3 A: beta old'), 'the older block, two literals, is in');
  const fresh = rows.filter(line => / A: alpha new /.test(line));
  assert.equal(fresh.length, HISTORY_GREP_ROWS - 2, 'the newer block is cut where the page is full');
  assert.ok(fresh[0].includes('alpha new 2') && fresh.at(-1).includes(`alpha new ${HISTORY_GREP_ROWS - 1}`), 'its newest rows are the ones kept');
  assert.equal(lines(out).at(-1), 'cut: more hits not listed; narrow range to list them');
  assert.equal(rows.some(line => line.includes('ml-old')), false);
  assert.equal(rowLinesOf(out).filter(line => line.startsWith('S1:')).length, 0, 'the oldest member has fewer literals and the page is full');
});

test('blocks with as many of the literals as each other are taken newest first', async () => {
  const events = sessionLog([
    systemMessage(), userMessage({ text: 'older ask' }), ...Array.from({ length: HISTORY_GREP_ROWS }, (_, i) => assistantMessage({ text: `alpha ${i}` })),
    userMessage({ text: 'newer ask' }), ...Array.from({ length: HISTORY_GREP_ROWS }, (_, i) => assistantMessage({ text: `beta ${i}` })),
  ]);
  const firstEnd = HISTORY_GREP_ROWS + 1;
  const out = await grep([seed('tie', events, [[1, { u: 'older ask', note: 'o', end: firstEnd }], [firstEnd + 1, { u: 'newer ask', note: 'n', end: firstEnd + 1 + HISTORY_GREP_ROWS }]])], ['alpha', 'beta']);
  assert.equal(rowLinesOf(out).filter(line => / A: beta /.test(line)).length, HISTORY_GREP_ROWS);
  assert.equal(rowLinesOf(out).some(line => / A: alpha /.test(line)), false);
  assert.equal(lines(out).at(-1), 'cut: more hits not listed; narrow range to list them');
  assert.equal(out.includes('no hit in the rows scanned'), false, 'both literals have a hit in the range, listed or not');
});

test('a row of no block ranks by the distinct literals it holds alone, against the blocks', async () => {
  const events = sessionLog([
    systemMessage(),
    assistantMessage({ text: 'alpha beta gamma together' }),                                             // 1  in no block
    userMessage({ text: 'new ask' }),                                                                    // 2
    ...Array.from({ length: HISTORY_GREP_ROWS }, (_, i) => assistantMessage({ text: `alpha new ${i}` })),
  ]);
  const out = await grep([seed('gap-rank', events, [[2, { u: 'new ask', note: 'n', end: 2 + HISTORY_GREP_ROWS }]])], ['alpha', 'beta', 'gamma']);
  const rows = rowLinesOf(out);
  assert.ok(rows.includes('S1:1 A: alpha beta gamma together'));
  assert.equal(rows.filter(line => / A: alpha new /.test(line)).length, HISTORY_GREP_ROWS - 1);
  assert.ok(lines(out).indexOf('S1:1 A: alpha beta gamma together') < lines(out).indexOf('S1:2-' + (2 + HISTORY_GREP_ROWS)), 'chronological in the text');
});

test('the literals with no hit anywhere in the range are named, only when several were asked for', async () => {
  const some = await grep([MAIN], ['needle-one', 'absent-one', 'NEEDLE-TWO', 'absent-two']);
  assert.equal(lines(some).at(-1), 'no hit in the rows scanned: "absent-one", "absent-two"');
  const all = await grep([MAIN], ['needle-one', 'needle-two']);
  assert.equal(all.includes('no hit in the rows scanned'), false);
  const single = await grep([hitsLog('single-cut', HISTORY_GREP_ROWS + 1)], ['hit']);
  assert.equal(single.includes('no hit in the rows scanned'), false);
  const dedup = await grep([MAIN], ['needle-one', 'Needle-One']);
  assert.equal(dedup.includes('no hit in the rows scanned'), false, 'literals that fold to one are one literal');
});

// ── Members that cannot be read ────────────────────────────────────────────────

test('a member whose log cannot be read is listed last, whether the others hit or not; none is listed when all are read', async () => {
  const gone = member('nr-gone', { locator: 'no-such-log' });
  const hit = await grep([gone, MAIN], ['needle-one', 'absent']);
  assert.equal(lines(hit).at(-1), 'not read: S1');
  assert.ok(lines(hit).includes('no hit in the rows scanned: "absent"'));
  const miss = await grep([gone, MAIN], ['not-in-the-log']);
  assert.equal(miss, 'no hit in S1-S2\nnot read: S1');
  assert.equal((await grep([MAIN], ['needle-one'])).includes('not read'), false);
  const early = await grep([gone, hitsLog('nr-full', HISTORY_GREP_ROWS + 1, { word: 'needle' })], ['needle']);
  assert.equal(early.includes('not read'), false, 'a member the page was filled before is not read, so not listed');
});

// ── A miss ─────────────────────────────────────────────────────────────────────

test('a miss with no range says so of the whole lineage', async () => {
  assert.equal(await grep([MAIN], ['nowhere']), 'no hit in S1');
  assert.equal(await grep([MAIN, seed('miss-two', sessionLog([systemMessage(), userMessage({ text: 'x' })]))], ['nowhere']), 'no hit in S1-S2');
});

// Five blocks of four rows (key 1 + 4i): a user row, a reply, the row that holds the literal, the last row.
function blocksLog(tag, count = 5) {
  const raw = [systemMessage()];
  const records = [];
  for (let i = 0; i < count; i++) {
    raw.push(userMessage({ text: `ask ${tag}${i}` }), assistantMessage({ text: `reply ${tag}${i}` }), assistantMessage({ text: `mark ${tag}${i}` }), assistantMessage({ text: `done ${tag}${i}` }));
    records.push([1 + 4 * i, { u: `ask ${tag}${i}`, note: `note ${tag}${i}`, end: 4 + 4 * i }]);
  }
  return { events: sessionLog(raw), records };
}
const seedBlocks = (tag, count) => { const { events, records } = blocksLog(tag, count); return seed(tag, events, records); };

test('a miss under a range says so, then the same search over the blocks that cover it and one block either side, outside the range', async () => {
  const lineage = [seedBlocks('nb', 5)];
  const out = await grep(lineage, ['mark'], 'S1:14');
  assert.equal(out, [
    'no hit in S1:14', 'outside S1:14:', '',
    'S1  nb', '',
    'S1:9-12', 'S1:9 U: ask nb2', 'S1:11 A: mark nb2', '| note nb2', '',
    'S1:13-16', 'S1:13 U: ask nb3', 'S1:15 A: mark nb3', '| note nb3', '',
    'S1:17-20', 'S1:17 U: ask nb4', 'S1:19 A: mark nb4', '| note nb4',
  ].join('\n'));
});

test('the neighbours are HISTORY_GREP_NEIGHBOR_BLOCKS blocks, the second one out is not searched', async () => {
  assert.equal(HISTORY_GREP_NEIGHBOR_BLOCKS, 1);
  const out = await grep([seedBlocks('nb2', 5)], ['mark'], 'S1:14');
  assert.equal(out.includes('mark nb20') || out.includes('mark nb21'), false);
  assert.equal(out.includes('mark nb23'), true, 'the block that covers the range is searched whole');
});

test('the neighbour across a member boundary is taken from the member beside it', async () => {
  const lineage = [seedBlocks('xm-a', 3), seedBlocks('xm-b', 3)];
  const out = await grep(lineage, ['mark'], 'S2:2');
  assert.deepEqual(blockHeaders(out), ['S1:9-12', 'S2:1-4', 'S2:5-8']);
  assert.ok(out.includes('S1  xm-a') && out.includes('S2  xm-b'));
  assert.equal(out.includes('mark xm-a0'), false);
  assert.equal(out.includes('mark xm-a1'), false);
});

test('a range that lies in rows of no block takes the nearest block on either side', async () => {
  const raw = [systemMessage()];
  raw.push(userMessage({ text: 'ask first' }), assistantMessage({ text: 'mark first' }), assistantMessage({ text: 'done first' }));   // 1-3
  raw.push(assistantMessage({ text: 'between a' }), assistantMessage({ text: 'between b' }), assistantMessage({ text: 'between c' }));   // 4-6
  raw.push(userMessage({ text: 'ask second' }), assistantMessage({ text: 'mark second' }), assistantMessage({ text: 'done second' }));  // 7-9
  raw.push(userMessage({ text: 'ask third' }), assistantMessage({ text: 'mark third' }), assistantMessage({ text: 'done third' }));    // 10-12
  const events = sessionLog(raw);
  const lineage = [seed('gaprange', events, [
    [1, { u: 'ask first', note: 'one', end: 3 }], [7, { u: 'ask second', note: 'two', end: 9 }], [10, { u: 'ask third', note: 'three', end: 12 }],
  ])];
  const out = await grep(lineage, ['mark'], 'S1:5');
  assert.deepEqual(blockHeaders(out), ['S1:1-3', 'S1:7-9']);
  assert.ok(out.startsWith('no hit in S1:5\noutside S1:5:'));
});

test('the search outside the range is held to the row budget, and a miss there says only that of the range', async () => {
  const lineage = [seedBlocks('bud', 3)];
  assert.equal(await grep(lineage, ['absent'], 'S1:6'), 'no hit in S1:6');
  const events = sessionLog([
    systemMessage(), userMessage({ text: 'ask one' }), assistantMessage({ text: 'quiet' }),
    userMessage({ text: 'ask two' }), ...Array.from({ length: HISTORY_GREP_ROWS + 1 }, (_, i) => assistantMessage({ text: `mark ${i}` })),
  ]);
  const out = await grep([seed('bud-cap', events, [[1, { u: 'ask one', note: 'a', end: 2 }], [3, { u: 'ask two', note: 'b', end: 3 + HISTORY_GREP_ROWS + 1 }]])], ['mark'], 'S1:2');
  assert.equal(rowLinesOf(out).filter(line => / A: mark /.test(line)).length, HISTORY_GREP_ROWS);
  assert.equal(lines(out).at(-1), 'cut: more hits not listed; narrow range to list them');
});

test('the range that is found to hold a hit is not searched wider, and one that is a whole member has nothing outside it', async () => {
  const lineage = [seedBlocks('wide', 3)];
  assert.equal((await grep(lineage, ['mark'], 'S1:3')).includes('outside'), false);
  assert.equal(await grep(lineage, ['absent'], 'S1'), 'no hit in S1');
});

// ── Ranges that name nothing ───────────────────────────────────────────────────

test('a label outside the lineage, a row of no member and a log that cannot be read at a row address are errors of the range', async () => {
  const lineage = [WINDOWED, member('err-gone', { locator: 'err-gone' })];
  await assert.rejects(() => grep(lineage, ['x'], 'S9'), error => error.code === 'label_out_of_range' && error.count === 2);
  await assert.rejects(() => grep(lineage, ['x'], 'S1:2'), error => error.code === 'row_unplaced');
  await assert.rejects(() => grep(lineage, ['x'], 'S1:7'), error => error.code === 'row_unplaced');
  await assert.rejects(() => grep(lineage, ['x'], 'S2:5'), error => error.code === 'source_unreadable' && error.label === 'S2');
  await assert.rejects(() => grep(lineage, ['x'], 'nonsense'), error => error.code === 'invalid_range');
});

// ── Members that name one log, and members whose log cannot be read ────────────────

test('two members of one log each list the rows of their own Epoch, and a row is listed once, under its holder', async () => {
  const events = sessionLog([
    systemMessage(),                                                                                     // 0
    assistantMessage({ text: 'shared needle first' }),                                                   // 1
    assistantMessage({ text: 'shared needle second' }),                                                  // 2
    compactCheckpoint(),                                                                                 // 3  opens the Epoch of S2
    assistantMessage({ text: 'shared needle third' }),                                                   // 4
  ]);
  dshLogs.set('shared', events);
  const lineage = [
    member('shared', { window: { after: null, through: events[2].time } }),
    member('shared', { window: { after: events[2].time, through: Number.MAX_SAFE_INTEGER } }),
  ];
  const out = await grep(lineage, ['needle']);
  assert.deepEqual(rowLinesOf(out), ['S1:1 A: shared needle first', 'S1:2 A: shared needle second', 'S2:4 A: shared needle third']);
  assert.deepEqual(lines(out).filter(line => /^S\d  /.test(line)), ['S1  shared', 'S2  shared']);
});

// A member whose log is gone and whose store holds a note: its block has no rows to search.
const goneMember = (tag) => {
  store.upsertTurnNotes([{
    sourceSessionId: tag, anchorUuid: '1', uText: 'older ask', uOriginalChars: 9, note: 'older note', searchTerms: '', sourceTimestamp: 1, slotEnd: 5,
  }]);
  return member(tag, { locator: `${tag}-log` });
};

test('a block whose rows cannot be read is not taken as a neighbour, and the member that holds it is listed where the neighbour search had to pass it', async () => {
  const gone = goneMember('ua-gone');
  assert.equal(await grep([gone, MAIN], ['absent'], 'S2:2'), 'no hit in S2:2\nnot read: S1');
  assert.equal(await grep([gone, MAIN], ['absent']), 'no hit in S1-S2\nnot read: S1');
});

test('the search outside the range opens no member beyond the neighbours it takes: the quota full, the unreadable member further out is never reached', async () => {
  const gone = goneMember('far-gone');
  const opened = [];
  const out = await grep([gone, seedBlocks('far-near', 1), MAIN], ['absent-lit'], 'S3:2', { dialogueSource: countingSource(opened) });
  assert.equal(out, 'no hit in S3:2');
  assert.equal(opened.includes('far-gone-log'), false);
  assert.ok(opened.includes('far-near'), 'the neighbour itself is read');
});

// A log of rows that hold no block: `hits` rows of the literal, then one that does not.
const gapLog = (tag, hits) => seed(tag, sessionLog([systemMessage(), ...Array.from({ length: hits }, () => assistantMessage({ text: 'zz row' })), assistantMessage({ text: 'plain' })]));

test('where no block covers the range, the nearest block is looked for member by member outward and no further than it', async () => {
  const opened = [];
  const out = await grep([goneMember('nearest-gone'), seedBlocks('nearest-near', 1), gapLog('nearest-gap', 3)], ['absent-lit'], 'S3:4', { dialogueSource: countingSource(opened) });
  assert.equal(out, 'no hit in S3:4');
  assert.equal(opened.includes('nearest-gone-log'), false, 'the member behind the nearest block is not opened');
});

test('a member whose Source cannot be read, passed on the way to the nearest block, is listed as not read', async () => {
  const lineage = [seedBlocks('pass-near', 1), goneMember('pass-gone'), gapLog('pass-gap', 3)];
  assert.equal(await grep(lineage, ['absent-lit'], 'S3:4'), 'no hit in S3:4\nnot read: S2');
});

test('an unreadable block is passed to the usable block beyond it, which is searched', async () => {
  const out = await grep([seedBlocks('beyond', 1), goneMember('beyond-gone'), MAIN], ['mark beyond0'], 'S3:2');
  assert.equal(out, ['no hit in S3:2', 'outside S3:2:', '', 'S1  beyond', '', 'S1:1-4', 'S1:1 U: ask beyond0', 'S1:3 A: mark beyond0', '| note beyond0', '', 'not read: S2'].join('\n'));
});

test('a member is listed as not read when its log cannot be read, whether its stored records hold a note or a user message alone, and not when its log reads and has no anchors', async () => {
  store.upsertTurnNotes([{ sourceSessionId: 'user-only', anchorUuid: '1', uText: 'older ask', uOriginalChars: 9, note: null, searchTerms: '', sourceTimestamp: 1, slotEnd: null }]);
  assert.equal(await grep([member('user-only', { locator: 'user-only-log' }), MAIN], ['absent'], 'S2:2'), 'no hit in S2:2\nnot read: S1');
  dshLogs.set('no-anchors', sessionLog([systemMessage()]));
  store.upsertTurnNotes([{ sourceSessionId: 'no-anchors', anchorUuid: '1', uText: 'x', uOriginalChars: 1, note: 'n', searchTerms: '', sourceTimestamp: 1, slotEnd: 2 }]);
  assert.equal(await grep([member('no-anchors'), MAIN], ['absent'], 'S2:2'), 'no hit in S2:2');
});

// Two members of one log that is gone, the first window ending where the second begins.
const gonePair = tag => [
  member(tag, { locator: `${tag}-log`, window: { after: null, through: 10 } }),
  member(tag, { locator: `${tag}-log`, window: { after: 10, through: Number.MAX_SAFE_INTEGER } }),
];

test('only the members a search asked about are listed as not read: one that shares the missing log with them and lies outside the range is not', async () => {
  const hits = hitsLog('pair-hit', 2, { word: 'needle' });
  const ranged = await grep([...gonePair('pair-a'), hits], ['needle'], 'S2-S3');
  assert.equal(lines(ranged).at(-1), 'not read: S2');
  assert.equal((await grep([...gonePair('pair-b'), hits], ['needle'], 'S3')).includes('not read'), false, 'the range holds no member of the missing log');
  assert.equal(lines(await grep([...gonePair('pair-c'), hits], ['needle'])).at(-1), 'not read: S1, S2', 'both are in the range when there is none');
  const several = await grep([...gonePair('pair-d'), hits], ['needle', 'absent'], 'S2-S3');
  assert.deepEqual(lines(several).slice(-2), ['no hit in the rows scanned: "absent"', 'not read: S2']);
});

test('the search for neighbour blocks lists the members it walked through on its way, the members of the missing log among them', async () => {
  const hits = hitsLog('pair-walk', 2, { word: 'needle' });
  assert.equal(await grep([...gonePair('pair-walked'), hits], ['absent-lit'], 'S2-S3'), 'no hit in S2-S3\nnot read: S1, S2');
});

// ── A block that ends in rows the next member holds ────────────────────────────

// One log, two members: the first holds the rows through 6 by their time, the second the rows after. The block S1:5-10 is the
// first member's, its record being stored at row 5, and rows 7 to 10 of it are the second member's by their time.
const STRADDLE = (() => {
  const events = sessionLog([
    systemMessage(),                                                                                     // 0
    userMessage({ text: 'ask one' }),                                                                    // 1  block A
    assistantMessage({ text: 'reply one' }),                                                             // 2
    assistantMessage({ text: 'done one' }),                                                              // 3
    assistantMessage({ text: 'done one again' }),                                                        // 4
    userMessage({ text: 'ask two' }),                                                                    // 5  block B, the first member's
    assistantMessage({ text: 'working' }),                                                               // 6
    userMessage({ text: 'also this' }),                                                                  // 7  a user row of B, the second member's by its time
    assistantMessage({ text: 'late needle' }),                                                           // 8
    assistantMessage({ text: 'more work' }),                                                             // 9
    assistantMessage({ text: 'done two' }),                                                              // 10 B's last row
    userMessage({ text: 'ask three' }),                                                                  // 11 block C, the second member's
    assistantMessage({ text: 'ok' }),                                                                    // 12
  ]);
  const first = seed('straddle', events, [
    [1, { u: 'ask one', note: 'note A', end: 4 }], [5, { u: 'ask two', note: 'note B', end: 10 }], [7, { u: 'also this' }], [11, { u: 'ask three', note: 'note C', end: 12 }],
  ], { window: { after: null, through: events[6].time } });
  return [first, member('straddle', { window: { after: events[6].time, through: Number.MAX_SAFE_INTEGER } })];
})();
const readNotes = range => readHistoryNotes({ store, lineage: STRADDLE, range, dialogueSource: dshSource, dialogueProjection: dshProjection });

test('a block that ends in rows the next member holds is listed once, under its own member, every row of it addressed by that member', async () => {
  const block = ['S1:5-10', 'S1:5 U: ask two', 'S1:7 U: also this'];
  assert.equal(await readNotes(), [
    'S1  straddle', '', 'S1:1-4', 'S1:1 U: ask one', '| note A', '', ...block, '| note B', '', 'S2  straddle', '', 'S2:11-12', 'S2:11 U: ask three', '| note C',
  ].join('\n'));
  assert.equal(await readNotes('S2'), ['S2  straddle', '', 'S2:11-12', 'S2:11 U: ask three', '| note C'].join('\n'), 'the next member reads its own blocks');
  // A hit in a row the second member holds, under a range of the second member: the row is the range's, the block is the first member's.
  const hit = ['S1  straddle', '', ...block, 'S1:8 A: late needle', '| note B'].join('\n');
  assert.equal(await grep(STRADDLE, ['late needle']), hit);
  assert.equal(await grep(STRADDLE, ['late needle'], 'S2'), hit);
  assert.equal(await grep(STRADDLE, ['also this'], 'S2'), ['S1  straddle', '', ...block, '| note B'].join('\n'));
  // The search outside a range takes the rows of a block whichever member holds them, and lists the hit under that block.
  assert.equal(await grep(STRADDLE, ['late needle'], 'S1:2'), ['no hit in S1:2', 'outside S1:2:', '', hit].join('\n'));
});

// ── What the search outside the range takes in ─────────────────────────────────

test('a range across two Sources is widened over the blocks of both, a neighbour on each end', async () => {
  const out = await grep([seedBlocks('cl-a', 2), seedBlocks('cl-b', 2)], ['mark'], 'S1:8-S2:1');
  assert.deepEqual(rowLinesOf(out).filter(line => / A: /.test(line)), ['S1:3 A: mark cl-a0', 'S1:7 A: mark cl-a1', 'S2:3 A: mark cl-b0', 'S2:7 A: mark cl-b1']);
});

test('the search outside the range takes the rows of the blocks it chose and no row of no block between them', async () => {
  const raw = [systemMessage()];
  const records = [];
  const block = (at, tag) => {
    raw.push(userMessage({ text: `ask ${tag}` }), assistantMessage({ text: `mark ${tag}` }), assistantMessage({ text: `done ${tag}` }));
    records.push([at, { u: `ask ${tag}`, note: `note ${tag}`, end: at + 2 }]);
  };
  block(1, 'before');                                                                                    // 1-3
  raw.push(assistantMessage({ text: 'mark gap-before' }), assistantMessage({ text: 'plain' }));         // 4-5  rows of no block
  block(6, 'range');                                                                                     // 6-8
  raw.push(assistantMessage({ text: 'plain' }), assistantMessage({ text: 'mark gap-after' }));          // 9-10 rows of no block
  block(11, 'after');                                                                                    // 11-13
  block(14, 'beyond');                                                                                   // 14-16
  const out = await grep([seed('chosen', sessionLog(raw), records)], ['mark'], 'S1:8');
  assert.deepEqual(rowLinesOf(out).filter(line => / A: /.test(line)), ['S1:2 A: mark before', 'S1:7 A: mark range', 'S1:12 A: mark after']);
  assert.deepEqual(blockHeaders(out), ['S1:1-3', 'S1:6-8', 'S1:11-13']);
});

// ── Hits of rows that are not of the history ───────────────────────────────────

test('a literal that lies only on an abandoned branch of a Claude Code log is no hit, the rows of the live branch are', async () => {
  // The user row 'u-lost' and the row 'u-kept' are siblings under 'a1'; 'u-kept' is written last, so the conversation went on from it.
  const entries = [
    claudeUser({ uuid: 'u1', text: 'Fix the parser', timestamp: ts(1) }),
    assistantObservation({ uuid: 'a1', parentUuid: 'u1', messageId: 'm1', blocks: [{ type: 'text', text: 'looking at it' }], timestamp: ts(2) }),
    claudeUser({ uuid: 'u-lost', parentUuid: 'a1', text: 'the lost-needle instruction', timestamp: ts(3) }),
    assistantObservation({ uuid: 'a-lost', parentUuid: 'u-lost', messageId: 'm-lost', blocks: [{ type: 'text', text: 'lost-needle answer' }], timestamp: ts(4) }),
    claudeUser({ uuid: 'u-kept', parentUuid: 'a1', text: 'the kept-needle instruction', timestamp: ts(5) }),
    assistantObservation({ uuid: 'a-kept', parentUuid: 'u-kept', messageId: 'm-kept', blocks: [{ type: 'text', text: 'kept answer' }], timestamp: ts(6) }),
  ];
  const locator = writeTranscript(dir, entries);
  store.upsertTurnNotes([{
    sourceSessionId: 'cc-branch', anchorUuid: 'u1', uText: 'Fix the parser', uOriginalChars: 14, note: 'parser fixed', searchTerms: '',
    sourceTimestamp: Date.parse(ts(1)), slotEnd: 6,
  }]);
  const lineage = [member('cc-branch', { locator })];
  const run = (literals, range) => grepHistory({
    store, lineage, literals, range: range ?? null,
    dialogueSource: createClaudeCodeDialogueSource(), dialogueProjection: createClaudeCodeDialogueProjection(),
  });
  const kept = ['S1  ' + locator, '', 'S1:1-6', 'S1:1 U: Fix the parser', 'S1:5 U: the kept-needle instruction', '| parser fixed'];
  assert.equal(await run(['kept-needle']), kept.join('\n'), 'the live branch is read');
  assert.equal(await run(['lost-needle']), 'no hit in S1', 'neither the abandoned instruction nor the answer under it');
  assert.equal(await run(['lost-needle'], 'S1'), 'no hit in S1');
  assert.equal(await run(['kept-needle', 'lost-needle']), [...kept, '', 'no hit in the rows scanned: "lost-needle"'].join('\n'));
});

// One member whose Epoch opens at the checkpoint of row 3 and whose handoff was prepared after row 6: it holds the rows 3 to 6
// of the log, and the rows before and after are held by no member of the lineage.
const WINDOWED = (() => {
  const events = sessionLog([
    systemMessage(),                                                                                     // 0
    userMessage({ text: 'early needle ask' }),                                                           // 1  before the member's Epoch
    assistantMessage({ text: 'early needle reply' }),                                                    // 2
    compactCheckpoint(),                                                                                 // 3  opens the member's Epoch
    userMessage({ text: 'inside ask' }),                                                                 // 4  the member's block
    assistantMessage({ text: 'inside needle' }),                                                         // 5
    assistantMessage({ text: 'inside done' }),                                                           // 6
    userMessage({ text: 'late needle ask' }),                                                            // 7  after the handoff was prepared
    assistantMessage({ text: 'late needle reply' }),                                                     // 8
  ]);
  return seed('windowed', events, [[4, { u: 'inside ask', note: 'inside note', end: 6 }]], { window: { after: events[2].time, through: events[6].time } });
})();

test('a hit on a row that no member of the lineage holds, before the first Epoch or after the handoff, is not listed', async () => {
  const inside = ['S1  windowed', '', 'S1:4-6', 'S1:4 U: inside ask', 'S1:5 A: inside needle', '| inside note'];
  assert.equal(await grep([WINDOWED], ['needle']), inside.join('\n'));
  assert.equal(await grep([WINDOWED], ['needle', 'ask']), inside.join('\n'), 'several literals read the same rows');
  assert.equal(await grep([WINDOWED], ['early needle']), 'no hit in S1', 'a literal only the rows before the Epoch hold');
  assert.equal(await grep([WINDOWED], ['late needle']), 'no hit in S1', 'a literal only the rows after the handoff hold');
  assert.equal(await grep([WINDOWED], ['inside needle', 'late needle']), [...inside, '', 'no hit in the rows scanned: "late needle"'].join('\n'));
});

// ── Several literals, none found ───────────────────────────────────────────────

test('literals that all miss give the miss line alone, the named literals only where something is listed', async () => {
  assert.equal(await grep([MAIN], ['absent-a', 'absent-b']), 'no hit in S1');
  assert.equal(await grep([MAIN], ['absent-a', 'absent-b'], 'S1:2'), 'no hit in S1:2');
});

// ── A very large number of hits ────────────────────────────────────────────────

test('hits past the argument limit of a call are collected, several literals', async () => {
  const count = 150000;
  const events = sessionLog([systemMessage(), userMessage({ text: 'ask many' }), ...Array.from({ length: count }, () => assistantMessage({ text: 'alpha row' }))]);
  const out = await grep([seed('huge', events, [[1, { u: 'ask many', note: 'many', end: count + 1 }]])], ['alpha', 'beta']);
  assert.equal(rowLinesOf(out).filter(line => / A: /.test(line)).length, HISTORY_GREP_ROWS);
  assert.equal(lines(out).at(-1), 'no hit in the rows scanned: "beta"');
  assert.ok(lines(out).includes('cut: more hits not listed; narrow range to list them'));
});

// ── The notes are searched with the log ────────────────────────────────────────

const noteLineOf = text => lines(text).find(line => line.startsWith('| '));
// One block of an ask and a quiet reply, whose note is `note`.
const noteLog = (tag, note) => seed(tag, sessionLog([systemMessage(), userMessage({ text: `ask ${tag}` }), assistantMessage({ text: 'quiet' })]), [[1, { u: `ask ${tag}`, note, end: 2 }]]);
const NOTE_WINDOW_CHARS = NOTE_PREVIEW_TOKENS * DEFAULT_CTP.ascii;

test('a block whose note alone holds the literal is listed with its header, the user rows and the note', async () => {
  const events = sessionLog([
    systemMessage(),                                                                                     // 0
    userMessage({ text: 'Fix the lexer' }),                                                              // 1
    assistantMessage({ text: 'reading the lexer' }),                                                     // 2
    userMessage({ text: 'Now the tokenizer' }),                                                          // 3  a user row inside the block
    assistantMessage({ text: 'done' }),                                                                  // 4
  ]);
  const lineage = [seed('note-only', events, [
    [1, { u: 'Fix the lexer', note: 'Lexer patched; the note-needle sat in the tokenizer', end: 4 }], [3, { u: 'Now the tokenizer' }],
  ])];
  assert.equal(await grep(lineage, ['note-needle']), [
    'S1  note-only', '', 'S1:1-4', 'S1:1 U: Fix the lexer', 'S1:3 U: Now the tokenizer', '| Lexer patched; the note-needle sat in the tokenizer',
  ].join('\n'));
  assert.equal(await grep(lineage, ['NOTE-NEEDLE', 'absent']), [
    'S1  note-only', '', 'S1:1-4', 'S1:1 U: Fix the lexer', 'S1:3 U: Now the tokenizer', '| Lexer patched; the note-needle sat in the tokenizer', '',
    'no hit in the rows scanned: "absent"',
  ].join('\n'), 'several literals read the notes too');
});

test('a block that opens on the model and whose note alone holds the literal keeps its opening line', async () => {
  const events = sessionLog([
    systemMessage(),                                                                                     // 0
    userMessage({ text: 'Plan the migration' }),                                                         // 1  a user head no record is stored at
    assistantMessage({ text: 'reading the schema' }),                                                    // 2
    assistantMessage({ text: 'patched' }),                                                               // 3  the block opens on the model
    assistantMessage({ text: 'done' }),                                                                  // 4
  ]);
  const lineage = [seed('note-opening', events, [[3, { note: 'patched with opening-needle', end: 4 }]])];
  assert.equal(await grep(lineage, ['opening-needle']), [
    'S1  note-opening', '', 'S1:3-4', `continues S1:1 U: ${cueText('Plan the migration', SLOT_CUE_CHARS)}`, '| patched with opening-needle',
  ].join('\n'));
});

test('a note that holds the literal prints the window around it, the whole literal in, `…` where it was cut, as wide as the note preview', async () => {
  const middle = await grep([noteLog('win-mid', `${'a'.repeat(1000)} note-needle ${'b'.repeat(1000)}`)], ['note-needle']);
  const printed = noteLineOf(middle).slice(2);
  assert.ok(printed.startsWith('…') && printed.endsWith('…'));
  assert.ok(printed.includes('note-needle'));
  assert.equal(printed.slice(1, -1).length, NOTE_WINDOW_CHARS);
  const head = noteLineOf(await grep([noteLog('win-head', `note-needle ${'c'.repeat(1000)}`)], ['note-needle']));
  assert.equal(head, `| note-needle ${'c'.repeat(NOTE_WINDOW_CHARS - 'note-needle '.length)}…`);
  const tail = noteLineOf(await grep([noteLog('win-tail', `${'d'.repeat(1000)} note-needle`)], ['note-needle']));
  assert.equal(tail, `| …${'d'.repeat(NOTE_WINDOW_CHARS - ' note-needle'.length)} note-needle`);
});

test('a literal longer than the note preview is printed whole with no context around it', async () => {
  const long = 'L'.repeat(450);
  assert.ok(isWithinRowCap(long) && long.length > NOTE_WINDOW_CHARS);
  const out = await grep([noteLog('win-long', `${'x'.repeat(500)}${long}${'y'.repeat(500)}`)], [long]);
  assert.equal(noteLineOf(out), `| …${long}…`);
});

test('a note that holds several literals is windowed around the one nearest its start, the literal listed first where two start together', async () => {
  const note = `${'a'.repeat(800)} beta-needle ${'c'.repeat(200)} alpha-needle ${'d'.repeat(800)}`;
  const nearest = noteLineOf(await grep([noteLog('win-multi', note)], ['alpha-needle', 'beta-needle']));
  assert.ok(nearest.includes('beta-needle') && !nearest.includes('alpha-needle'));
  const long = `P${'x'.repeat(449)}`;
  const body = `${'a'.repeat(500)}${long}${'b'.repeat(500)}`;
  assert.equal(noteLineOf(await grep([noteLog('win-tie-a', body)], [long, 'P'])), `| …${long}…`, 'the listed first is the long literal');
  const short = noteLineOf(await grep([noteLog('win-tie-b', body)], ['P', long]));
  assert.equal(short.slice(2).replaceAll('…', '').length, NOTE_WINDOW_CHARS, 'the listed first is the one character, so the window is the preview');
});

// A block of `rows` rows that hold `hit`, its note holding it after a long lead: a window shows it, a preview does not.
function hitNoteLog(tag, rows) {
  const note = `${'n'.repeat(1000)} hit ${'m'.repeat(1000)} zeta`;
  const events = sessionLog([systemMessage(), userMessage({ text: `ask ${tag}` }), ...Array.from({ length: rows }, (_, i) => assistantMessage({ text: `hit ${tag} ${i}` }))]);
  return { lineage: [seed(tag, events, [[1, { u: `ask ${tag}`, note, end: rows + 1 }]])], note };
}

test('a note that holds the literal is one hit however many literals it holds: a page of exactly HISTORY_GREP_ROWS hits writes no cut line, one more does', async () => {
  const { lineage: exact, note } = hitNoteLog('count-exact', HISTORY_GREP_ROWS - 1);
  const full = await grep(exact, ['hit']);
  assert.equal(full.includes('cut:'), false);
  assert.equal(rowLinesOf(full).filter(line => / A: /.test(line)).length, HISTORY_GREP_ROWS - 1);
  assert.ok(noteLineOf(full).startsWith('| …'), 'the note is a hit of the page');
  const both = await grep(exact, ['hit', 'zeta']);
  assert.equal(both.includes('cut:'), false, 'the note holds two of the literals and is one hit');
  const over = hitNoteLog('count-over', HISTORY_GREP_ROWS);
  const cut = await grep(over.lineage, ['hit']);
  assert.equal(lines(cut).at(-1), 'cut: more hits not listed; narrow range to list them');
  assert.equal(rowLinesOf(cut).filter(line => / A: /.test(line)).length, HISTORY_GREP_ROWS, 'every row is listed, the oldest hit is the note');
  assert.equal(noteLineOf(cut), `| ${truncateToTokens(over.note, NOTE_PREVIEW_TOKENS, DEFAULT_CTP)}${truncationMarker(over.note.length)}`, 'a note that is not a hit of the page is the preview from its start');
  assert.equal(lines(await grep(over.lineage, ['hit', 'zeta'])).at(-1), 'cut: more hits not listed; narrow range to list them', 'several literals count the note as a hit too');
});

test('one literal takes the hits newest first, the note of a block among them by its key: the note of an older block is the hit not taken', async () => {
  const events = sessionLog([
    systemMessage(),                                                                                     // 0
    userMessage({ text: 'older ask' }),                                                                  // 1  block A, only its note holds the literal
    assistantMessage({ text: 'older reply' }),                                                           // 2
    userMessage({ text: 'newer ask' }),                                                                  // 3  block B, rows that hold it
    ...Array.from({ length: HISTORY_GREP_ROWS }, (_, i) => assistantMessage({ text: `needle ${i}` })),
  ]);
  const lineage = [seed('single-order', events, [
    [1, { u: 'older ask', note: 'older note holds the needle', end: 2 }], [3, { u: 'newer ask', note: 'newer note', end: 3 + HISTORY_GREP_ROWS }],
  ])];
  const out = await grep(lineage, ['needle']);
  assert.equal(lines(out).at(-1), 'cut: more hits not listed; narrow range to list them');
  assert.deepEqual(blockHeaders(out), [`S1:3-${3 + HISTORY_GREP_ROWS}`]);
  assert.equal(rowLinesOf(out).filter(line => / A: needle /.test(line)).length, HISTORY_GREP_ROWS);
});

test('a note hit proves the cut where the newer Source holds a page of rows, and the older Source is not opened', async () => {
  const older = hitsLog('note-cut-old', 3, { word: 'needle' });
  const events = sessionLog([systemMessage(), userMessage({ text: 'ask note-cut-new' }), ...Array.from({ length: HISTORY_GREP_ROWS }, (_, i) => assistantMessage({ text: `needle ${i}` }))]);
  const newer = seed('note-cut-new', events, [[1, { u: 'ask note-cut-new', note: 'the note holds the needle', end: HISTORY_GREP_ROWS + 1 }]]);
  const opened = [];
  const out = await grep([older, newer], ['needle'], null, { dialogueSource: countingSource(opened) });
  assert.equal(lines(out).at(-1), 'cut: more hits not listed; narrow range to list them');
  assert.deepEqual([...new Set(opened)], ['note-cut-new'], 'the older Source is never opened');
  assert.equal(noteLineOf(out), '| the note holds the needle', 'the note is a hit not listed, a short note shows as it is');
});

test('several literals count the literals a note holds into its block: a block holding the second literal only in its note comes before a newer block holding one', async () => {
  const note = `${'n'.repeat(900)} beta ${'m'.repeat(900)}`;
  const events = sessionLog([
    systemMessage(),                                                                                     // 0
    userMessage({ text: 'old ask' }),                                                                    // 1
    assistantMessage({ text: 'alpha old' }),                                                             // 2
    assistantMessage({ text: 'old done' }),                                                              // 3
    userMessage({ text: 'new ask' }),                                                                    // 4
    ...Array.from({ length: HISTORY_GREP_ROWS }, (_, i) => assistantMessage({ text: `alpha new ${i}` })),
  ]);
  const out = await grep([seed('note-score', events, [[1, { u: 'old ask', note, end: 3 }], [4, { u: 'new ask', note: 'note new', end: 4 + HISTORY_GREP_ROWS }]])], ['alpha', 'beta']);
  assert.deepEqual(blockHeaders(out).slice(0, 1), ['S1:1-3'], 'the older block is in, and first');
  assert.ok(rowLinesOf(out).includes('S1:2 A: alpha old'));
  assert.ok(noteLineOf(out).startsWith('| …') && noteLineOf(out).includes(' beta '));
  assert.equal(rowLinesOf(out).filter(line => / A: alpha new /.test(line)).length, HISTORY_GREP_ROWS - 2, 'the newer block is cut by the two hits of the older');
  assert.equal(lines(out).at(-1), 'cut: more hits not listed; narrow range to list them');
});

test('a range takes the rows strictly and the notes of the blocks that meet it: the note of a block the range only touches is a hit, a block it does not reach is not', async () => {
  const events = sessionLog([
    systemMessage(),                                                                                     // 0
    userMessage({ text: 'ask range' }),                                                                  // 1  block A, rows 1 to 6
    assistantMessage({ text: 'range-needle early' }),                                                    // 2  a hit outside the range
    assistantMessage({ text: 'filler' }),                                                                // 3
    assistantMessage({ text: 'filler again' }),                                                          // 4
    assistantMessage({ text: 'filler once more' }),                                                      // 5
    assistantMessage({ text: 'done' }),                                                                  // 6
    userMessage({ text: 'ask other' }),                                                                  // 7  block B, rows 7 to 9
    assistantMessage({ text: 'plain' }),                                                                 // 8
    assistantMessage({ text: 'done too' }),                                                              // 9
  ]);
  const lineage = [seed('note-range', events, [
    [1, { u: 'ask range', note: 'A holds the range-needle', end: 6 }], [7, { u: 'ask other', note: 'B holds the range-needle', end: 9 }],
  ])];
  assert.equal(await grep(lineage, ['range-needle'], 'S1:5-S1:6'), [
    'S1  note-range', '', 'S1:1-6', 'S1:1 U: ask range', '| A holds the range-needle',
  ].join('\n'));
  assert.equal(await grep(lineage, ['range-needle'], 'S1:8'), ['S1  note-range', '', 'S1:7-9', 'S1:7 U: ask other', '| B holds the range-needle'].join('\n'));
  assert.equal(await grep(lineage, ['range-needle'], 'S1:2'), [
    'S1  note-range', '', 'S1:1-6', 'S1:1 U: ask range', 'S1:2 A: range-needle early', '| A holds the range-needle',
  ].join('\n'));
});

test('a miss in the range searches the notes of the blocks the search outside it chose and no other note', async () => {
  const raw = [systemMessage()];
  const records = [];
  for (let i = 0; i < 5; i++) {
    raw.push(userMessage({ text: `ask wide${i}` }), assistantMessage({ text: `reply wide${i}` }), assistantMessage({ text: `mark wide${i}` }), assistantMessage({ text: `done wide${i}` }));
    records.push([1 + 4 * i, { u: `ask wide${i}`, note: `note wide${i} wide-needle`, end: 4 + 4 * i }]);
  }
  records[3][1].note = 'the covering block says nothing';
  const out = await grep([seed('note-wide', sessionLog(raw), records)], ['wide-needle'], 'S1:14');
  assert.equal(out, [
    'no hit in S1:14', 'outside S1:14:', '',
    'S1  note-wide', '',
    'S1:9-12', 'S1:9 U: ask wide2', '| note wide2 wide-needle', '',
    'S1:17-20', 'S1:17 U: ask wide4', '| note wide4 wide-needle',
  ].join('\n'));
});

test('a member whose log cannot be read still has its notes searched, each block under the header of an unavailable one, oldest first, the note as the window around the literal', async () => {
  const lead = 'x'.repeat(1000);
  const trail = 'y'.repeat(1000);
  for (const [anchor, time, note] of [['1', 1, `first ${lead} gone-needle ${trail}`], ['5', 2, 'second note gone-needle too'], ['9', 3, 'third note has none']]) {
    store.upsertTurnNotes([{
      sourceSessionId: 'gone-notes', anchorUuid: anchor, uText: `ask ${anchor}`, uOriginalChars: `ask ${anchor}`.length, note, searchTerms: '', sourceTimestamp: time, slotEnd: null,
    }]);
  }
  const lineage = [member('gone-notes', { locator: 'gone-notes-log' })];
  const out = await grep(lineage, ['gone-needle']);
  const [first, second] = lines(out).filter(line => line.startsWith('| '));
  assert.ok(first.startsWith('| …') && first.endsWith('…') && first.includes(' gone-needle '), 'the window of the first note, not its start');
  assert.equal(first.slice(3, -1).length, NOTE_WINDOW_CHARS);
  assert.equal(second, '| second note gone-needle too');
  assert.deepEqual(lines(out).filter(line => !line.startsWith('| …')), [
    'S1  gone-notes-log', '', 'S1 (rows unavailable)', 'U: ask 1', '', 'S1 (rows unavailable)', 'U: ask 5', '| second note gone-needle too', '', 'not read: S1',
  ]);
  const missing = lines(await grep(lineage, ['gone-needle', 'absent']));
  assert.deepEqual(missing.slice(-2), ['no hit in the rows scanned: "absent"', 'not read: S1']);
  assert.equal(missing.filter(line => line.startsWith('| …')).length, 1);
});

test('each Source is read once however many members and searches ask for it, notes and log rows alike', async () => {
  const opened = [];
  await grep(STRADDLE, ['late needle', 'note B'], null, { dialogueSource: countingSource(opened) });
  assert.deepEqual(opened, ['straddle'], 'two literals, two members of one Source');
  const widened = [];
  await grep(STRADDLE, ['absent-needle'], 'S1:2', { dialogueSource: countingSource(widened) });
  assert.deepEqual(widened, ['straddle'], 'the search outside the range reuses the read');
});

// ── The work of a search is in the hits it takes, not in every hit of the members it scans ────────────────

// The block reader of a call with its placement calls counted: the single-row calls, and the rows each batch call was asked about.
function countedReader(lineage) {
  const reader = createBlockReader({ store, lineage, dialogueSource: dshSource, dialogueProjection: dshProjection });
  const counts = { single: 0, batches: [] };
  return {
    counts,
    reader: {
      ...reader,
      blockCovering: (...args) => { counts.single++; return reader.blockCovering(...args); },
      blocksCovering: (index, rows) => { counts.batches.push(rows.length); return reader.blocksCovering(index, rows); },
    },
  };
}

// `blocks` blocks of `perBlock` rows that hold the literal, one user row heading each.
function manyHitsLog(tag, blocks, perBlock) {
  const raw = [systemMessage()];
  const records = [];
  for (let i = 0; i < blocks; i++) {
    raw.push(userMessage({ text: `ask ${tag} ${i}` }), ...Array.from({ length: perBlock }, (_, j) => assistantMessage({ text: `freq-needle ${i} ${j}` })));
    records.push([1 + i * (perBlock + 1), { u: `ask ${tag} ${i}`, note: `note ${i}`, end: (i + 1) * (perBlock + 1) }]);
  }
  return seed(tag, sessionLog(raw), records);
}

test('a literal that hits thousands of rows files them in one call for the member and no row alone, one literal or several', async () => {
  const lineage = [manyHitsLog('freq-old', 1, 3), manyHitsLog('freq-new', 20, 150)];
  for (const [literals, batches] of [[['freq-needle'], [20 * 150]], [['freq-needle', 'absent-needle'], [3, 20 * 150]]]) {
    const { reader, counts } = countedReader(lineage);
    const out = await grepHistory({ store, lineage, literals, dialogueSource: dshSource, dialogueProjection: dshProjection, reader });
    assert.equal(rowLinesOf(out).filter(line => / A: /.test(line)).length, HISTORY_GREP_ROWS, literals.join());
    assert.equal(counts.single, 0, 'no hit is filed on its own');
    assert.deepEqual(counts.batches, batches, 'one call for each member scanned, over the rows it hit; the older member is not scanned for one literal');
  }
});
