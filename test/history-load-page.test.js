// test/history-load-page.test.js — the page a handoff load injects (`CONTEXT.md` Turn Page Operation): the notes
// `history_notes` reads with no range, behind the notice, and for a DSH lineage the carrier region of the newest member
// after them. DSH logs come from the shared event builders over the real Dialogue seam, Claude Code logs from the shared
// transcript builders; the Store is a real one in a temp dir.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStore, closeStore } from '../lib/store.js';
import {
  buildLoadPage, newestMemberBlocks, readHistoryNotes, selectLoadPage,
} from '../lib/history-notes.js';
import { createTurnReadService } from '../lib/turn-read-service.js';
import { loadedHandoffPayload } from '../lib/wire.js';
import { estimateTextTokens, estimateWireTokens, HISTORY_TOKEN_BUDGET, CARRIER_TOKEN_BUDGET } from '../lib/turn-history-budget.js';
import { DEFAULT_CTP, HISTORY_ROW_TOKENS, LOADED_LEAD_MARK } from '../lib/constants.js';
import { createDshDialogueSource } from '../lib/harness/dsh/dialogue-source.js';
import { createDshDialogueProjection } from '../lib/harness/dsh/history-turn-rules.js';
import { createDshTurnRecovery } from '../lib/harness/dsh/turn-recovery.js';
import { createClaudeCodeDialogueSource } from '../lib/harness/claude-code/dialogue-source.js';
import { createClaudeCodeDialogueProjection } from '../lib/harness/claude-code/history-turn-rules.js';
import { TURN_NOTICE } from '../lib/harness/claude-code/turn-recovery.js';
import {
  assistantMessage, innerEnd, innerSealCarrier, sessionLog, systemMessage, toolResult, userMessage,
} from './helpers/dsh-events.js';
import {
  assistantObservation, ts, userMessage as claudeUser, writeTranscript,
} from './helpers/transcript-fixtures.js';
import { loadedLead, loadedTokenOf } from '../dsh/src/handoff-text.js';

const dir = mkdtempSync(join(tmpdir(), 'sw-history-load-page-'));
const store = openStore(join(dir, 't.sqlite'));
after(() => { closeStore(store); rmSync(dir, { recursive: true, force: true }); });

const { notice } = createDshTurnRecovery();
// The head of the page as the model reads it, written out: the notice both hosts share and each host's own sentence.
const SHARED_HEAD = 'Past work, oldest to newest. A line that opens with an address is a row of that session\'s log, readable at that '
  + 'address; a line that opens with | is a note written afterwards about the block it closes. history_notes reads more notes '
  + 'by range, history_locate finds blocks by what you remember, history_grep finds literal text in the log and the notes.';
const HEAD = `${SHARED_HEAD} Each session header names that session's id; read a row in full with sw_event_read(session_id, seq).`;
const CLAUDE_CODE_HEAD = `${SHARED_HEAD} Each session header names that session's transcript file; a row's number is that file's line as grep -n numbers it.`;
const dialogueProjection = createDshDialogueProjection({ loadedTokenOf });
const OPEN_WINDOW = { after: null, through: Number.MAX_SAFE_INTEGER };
const member = (sessionId, handoffId = 1, window = OPEN_WINDOW) => ({ sessionId, sourceLocator: sessionId, sourceLabel: sessionId, handoffId, window });
// A DialogueSource over the logs `logs` holds by session id, and what each read of it asked of the carrier rows.
function sourceOf(logs) {
  const asked = [];
  const source = createDshDialogueSource({
    readSession: async (sessionId) => {
      if (!(sessionId in logs)) throw new Error(`no log for ${sessionId}`);
      return { events: logs[sessionId] };
    },
  });
  return { asked, dialogueSource: { read: (locator, options) => { asked.push([locator, options?.carrierRows === true]); return source.read(locator, options); } } };
}
const pageOver = (logs, lineage) => buildLoadPage({ store, lineage, dialogueSource: sourceOf(logs).dialogueSource, dialogueProjection, notice });
const pageOf = (events, sessionId, window) => pageOver({ [sessionId]: events }, [member(sessionId, 1, window)]);
const notesOf = (events, sessionId) => readHistoryNotes({
  store, lineage: [member(sessionId)], dialogueSource: sourceOf({ [sessionId]: events }).dialogueSource, dialogueProjection,
});

// A record of the session at the event `seq`, as the write path stores one: a slot's head holds its note and last event,
// a user turn inside a slot only its words.
const record = (events, sessionId, seq, { u = '', note = null, end = null, originalChars = u.length } = {}) => store.upsertTurnNotes([{
  sourceSessionId: sessionId, anchorUuid: String(seq), uText: u, uOriginalChars: originalChars, note,
  searchTerms: '', sourceTimestamp: events[seq].time, slotEnd: end,
}]);

// The page as its groups: the head, then each group an empty line sets apart.
const groupsOf = page => page.split('\n\n');
const count = (text, part) => text.split(part).length - 1;

const big = tag => `${tag} ${'.'.repeat(2400)}`;
const R6 = big('r6');
const R8 = big('r8');
const R10 = big('r10');

// Slots A (1–4), B (5–8) and C (9–14), the user turn at 13 inside C, one carrier over all of it, and the unsealed slot D
// (16–17) behind the carrier. Every seq is the event's place in the list.
function mainLog({ carrier = true } = {}) {
  return sessionLog([
    systemMessage(),                                                                       // 0
    userMessage({ text: 'Add retries to the client' }),                                    // 1  A
    assistantMessage({ text: 'reading', toolCalls: [{ id: 'c1', name: 'read' }] }),        // 2
    toolResult({ callId: 'c1', text: 'client.js' }),                                       // 3
    assistantMessage({ text: 'retries added' }),                                           // 4
    userMessage({ text: 'Make the timeout configurable' }),                                // 5  B
    assistantMessage({ text: 'editing', toolCalls: [{ id: 'c2', name: 'edit' }] }),        // 6
    toolResult({ callId: 'c2', text: 'edited' }),                                          // 7
    assistantMessage({ text: 'timeout option added' }),                                    // 8
    userMessage({ text: 'Ship it' }),                                                      // 9  C
    assistantMessage({ text: 'testing', toolCalls: [{ id: 'c3', name: 'bash' }] }),        // 10
    toolResult({ callId: 'c3', text: 'all pass' }),                                        // 11
    assistantMessage({ text: 'shipped' }),                                                 // 12
    userMessage({ text: 'write the handoff' }),                                            // 13 inside C
    assistantMessage({ text: 'writing' }),                                                 // 14
    carrier ? innerSealCarrier({
      sourceEventSeqs: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14],
      slots: [
        { seqs: [1], text: 'user: Add retries to the client' },
        { seqs: [2, 3], text: 'read client.js' },
        { seqs: [4], text: 'retries added' },
        { seqs: [5], text: 'user: Make the timeout configurable' },
        { seqs: [6, 7], text: R6 },
        { seqs: [8], text: R8 },
        { seqs: [9], text: 'user: Ship it' },
        { seqs: [10, 11], text: R10 },
        { seqs: [12], text: 'shipped\nall green' },
        { seqs: [13], text: 'user: write the handoff' },
        { seqs: [14], text: 'writing' },
      ],
      changes: { verbatimSeqs: [1, 5, 9, 13] },
    }) : assistantMessage({ text: 'no carrier' }),                                         // 15
    userMessage({ text: 'Check the tail' }),                                               // 16 D, unsealed
    assistantMessage({ text: 'checked' }),                                                 // 17
  ]);
}

function seedMain(sessionId, events, { inside = 'write the handoff', notes = {} } = {}) {
  record(events, sessionId, 1, { u: 'Add retries to the client', note: notes.A ?? 'note A', end: 4 });
  record(events, sessionId, 5, { u: 'Make the timeout configurable', note: 'note B', end: 8 });
  record(events, sessionId, 9, { u: 'Ship it', note: 'note C', end: 14 });
  if (inside !== null) record(events, sessionId, 13, { u: inside });
  record(events, sessionId, 16, { u: 'Check the tail', note: 'note D', end: 17 });
}

const MAIN_NOTES = [
  ['S1:1-4', 'S1:1 U: Add retries to the client', '| note A'].join('\n'),
  ['S1:5-8', 'S1:5 U: Make the timeout configurable', '| note B'].join('\n'),
  ['S1:16-17', 'S1:16 U: Check the tail', '| note D'].join('\n'),
];
const MAIN_REGION = [`| seq 8: ${R8}`, 'S1:9 U: Ship it', `| seq 10, 11: ${R10}`, '| seq 12: shipped', '| all green', 'S1:13 U: write the handoff', '| seq 14: writing'];

test('a block the carrier rows cover whole is left off the page and its history is the carrier region: a block across the oldest row and the unsealed one after the carrier keep their notes, the region follows under the newest member\'s header', async () => {
  const events = mainLog();
  seedMain('sess-main', events);

  const page = await pageOf(events, 'sess-main');

  assert.deepEqual(groupsOf(page), [HEAD, 'S1  sess-main', ...MAIN_NOTES, 'S1  sess-main', MAIN_REGION.join('\n')]);
  assert.equal(page.includes('note C'), false, 'the block between the oldest and the newest row taken is the region\'s');
  assert.equal(page.includes('seq 6, 7'), false, 'the row that does not fit the carrier budget, and every older one, is not taken');
});

test('the carrier rows are measured as plain text against the carrier budget: the page takes the rows whose lines fit it as written, which their JSON encoding would not', async () => {
  // Each sealed row is a run of quotes: as written it fills somewhat over a third of the budget, and JSON doubles every quote.
  const quotes = '"'.repeat(Math.floor(0.4 * CARRIER_TOKEN_BUDGET * DEFAULT_CTP.ascii));
  const events = sessionLog([
    systemMessage(),                                                                       // 0
    userMessage({ text: 'Quote it' }),                                                     // 1  A
    assistantMessage({ text: 'q2' }),                                                      // 2
    assistantMessage({ text: 'q3' }),                                                      // 3
    assistantMessage({ text: 'q4' }),                                                      // 4
    innerSealCarrier({
      sourceEventSeqs: range(1, 4),
      slots: [{ seqs: [1], text: 'user: Quote it' }, ...range(2, 4).map(seq => ({ seqs: [seq], text: quotes }))],
      changes: { verbatimSeqs: [1] },
    }),                                                                                    // 5
  ]);
  record(events, 'sess-quotes', 1, { u: 'Quote it', note: 'note A', end: 4 });

  const groups = groupsOf(await pageOf(events, 'sess-quotes'));

  const region = [`| seq 3: ${quotes}`, `| seq 4: ${quotes}`];
  assert.deepEqual(groups.slice(-2), ['S1  sess-quotes', region.join('\n')]);
  assert.equal(estimateWireTokens(region, DEFAULT_CTP) > CARRIER_TOKEN_BUDGET, true, 'the rows taken would not fit as JSON');
  assert.equal(estimateTextTokens([`| seq 2: ${quotes}`, ...region].join('\n'), DEFAULT_CTP) > CARRIER_TOKEN_BUDGET, true, 'the next older row does not fit as written');
});

test('stored user rows of the region take none of the carrier budget, however many and long', async () => {
  const events = mainLog();
  const long = 'x'.repeat(4 * CARRIER_TOKEN_BUDGET * DEFAULT_CTP.ascii);
  seedMain('sess-long-stored', events, { inside: long });

  const region = groupsOf(await pageOf(events, 'sess-long-stored')).at(-1).split('\n');

  assert.deepEqual(region, MAIN_REGION.map(line => (line === 'S1:13 U: write the handoff' ? `S1:13 U: ${long}` : line)));
});

test('a carrier row of the user whose row no stored user row holds prints as a U row of the region, one that a stored row holds is not printed twice', async () => {
  const events = mainLog();
  seedMain('sess-unstored', events, { inside: null });

  const page = await pageOf(events, 'sess-unstored');

  assert.deepEqual(groupsOf(page).at(-1).split('\n'), MAIN_REGION);
  assert.equal(count(page, 'write the handoff'), 1);
  for (const words of ['Add retries to the client', 'Make the timeout configurable', 'Ship it', 'Check the tail']) assert.equal(count(page, words), 1, words);
});

test('with no carrier the page is the notice and the notes history_notes reads, word for word', async () => {
  const events = mainLog({ carrier: false });
  seedMain('sess-plain', events);

  const page = await pageOf(events, 'sess-plain');

  assert.equal(page, `${HEAD}\n\n${await notesOf(events, 'sess-plain')}`);
  assert.equal(page.includes('note C'), true);
});

test('a carrier sealed after the member\'s handoff is not read', async () => {
  const events = mainLog();
  seedMain('sess-late', events);

  const page = await pageOf(events, 'sess-late', { after: null, through: events[14].time });

  assert.deepEqual(groupsOf(page), [HEAD, 'S1  sess-late', MAIN_NOTES[0], MAIN_NOTES[1], ['S1:9-14', 'S1:9 U: Ship it', 'S1:13 U: write the handoff', '| note C'].join('\n')]);
});

test('the rows of a pause\'s summary are the carrier region when the log holds no carrier', async () => {
  const events = sessionLog([
    systemMessage(),
    userMessage({ text: 'Add retries to the client' }),                        // 1
    assistantMessage({ text: 'retries added' }),                               // 2
    userMessage({ text: 'Ship it' }),                                          // 3
    assistantMessage({ text: 'shipped' }),                                     // 4
    innerEnd({
      attempt: 0, outcome: 'summarized', reason: '', verbatimSeqs: [1, 3],
      slots: [{ seqs: [1], text: 'user: Add retries to the client' }, { seqs: [2], text: 'client retries' }, { seqs: [3], text: 'user: Ship it' }, { seqs: [4], text: 'tests pass' }],
    }),
  ]);
  record(events, 'sess-summary', 1, { u: 'Add retries to the client', note: 'note A', end: 2 });
  record(events, 'sess-summary', 3, { u: 'Ship it', note: 'note B', end: 4 });

  assert.deepEqual(groupsOf(await pageOf(events, 'sess-summary')), [
    HEAD, 'S1  sess-summary', ['S1:1-2', 'S1:1 U: Add retries to the client', '| note A'].join('\n'),
    'S1  sess-summary', ['| seq 2: client retries', 'S1:3 U: Ship it', '| seq 4: tests pass'].join('\n'),
  ]);
});

// A carrier over rows 1–2 and a pause's summary over rows 4–5; the skeleton call at row 7 ends the member at row 6, so rows
// 8–9 are the handoff's own and no row of the member. `extra` is a slot the summary adds behind the two it holds.
function pauseLog(extra = []) {
  return sessionLog([
    systemMessage(),
    userMessage({ text: 'Add retries to the client' }),                              // 1
    assistantMessage({ text: 'retries added' }),                                     // 2
    innerSealCarrier({
      sourceEventSeqs: [1, 2], slots: [{ seqs: [1], text: 'user: Add retries to the client' }, { seqs: [2], text: 'client retries' }],
      changes: { verbatimSeqs: [1] },
    }),                                                                              // 3
    userMessage({ text: 'Ship it' }),                                                // 4
    assistantMessage({ text: 'shipped' }),                                           // 5
    assistantMessage({ text: 'checked' }),                                           // 6
    assistantMessage({ text: 'handing off', toolCalls: [{ id: 'sk', name: 'get_turn_skeleton' }] }), // 7
    toolResult({ callId: 'sk', text: 'skeleton' }),                                  // 8
    assistantMessage({ text: 'pausing' }),                                           // 9
    innerEnd({
      attempt: 0, outcome: 'summarized', reason: '', verbatimSeqs: [4],
      slots: [{ seqs: [4], text: 'user: Ship it' }, { seqs: [5], text: 'tests pass' }, ...extra],
    }),                                                                              // 10
  ]);
}
const pauseNotes = (events) => {
  record(events, 'sess-pause', 1, { u: 'Add retries to the client', note: 'note A', end: 2 });
  record(events, 'sess-pause', 4, { u: 'Ship it', note: 'note B', end: 6 });
  return events;
};

// `CONTEXT.md` Turn Page Operation: the carrier region is made of the rows of the member; an entry whose source seqs are not all rows the newest member holds is no row of it.
test('a summary entry whose source seqs the newest member does not all hold changes nothing the page delivers, whether none of them or only the first is a row of the member', async () => {
  const baseline = await pageOf(pauseNotes(pauseLog()), 'sess-pause');
  assert.deepEqual(groupsOf(baseline), [
    HEAD, 'S1  sess-pause', ['S1:1-2', 'S1:1 U: Add retries to the client', '| note A'].join('\n'),
    ['S1:4-6', 'S1:4 U: Ship it', '| note B'].join('\n'),
    'S1  sess-pause', ['| seq 2: client retries', '| seq 5: tests pass'].join('\n'),
  ]);
  assert.equal(await pageOf(pauseNotes(pauseLog([{ seqs: [8, 9], text: 'skeleton read' }])), 'sess-pause'), baseline, 'no seq is a row of the member');
  assert.equal(await pageOf(pauseNotes(pauseLog([{ seqs: [6, 8], text: 'checked, skeleton read' }])), 'sess-pause'), baseline, 'only the first seq is');
});

// Slot P (1–2) opens on the user; row 3 is in no slot; Q (4–7) and R (8–10) open on the model; one carrier seals `seqs`,
// each row a slot of its own; the user turn at 12 is unsealed.
function boundsLog(seqs) {
  return sessionLog([
    systemMessage(),                                                                       // 0
    userMessage({ text: 'Open the work' }),                                                // 1  P
    assistantMessage({ text: 'p2' }),                                                      // 2
    assistantMessage({ text: 'between' }),                                                 // 3  no slot
    assistantMessage({ text: 'q4' }),                                                      // 4  Q
    assistantMessage({ text: 'q5' }),                                                      // 5
    assistantMessage({ text: 'q6' }),                                                      // 6
    assistantMessage({ text: 'q7' }),                                                      // 7
    assistantMessage({ text: 'r8' }),                                                      // 8  R
    assistantMessage({ text: 'r9' }),                                                      // 9
    assistantMessage({ text: 'r10' }),                                                     // 10
    innerSealCarrier({
      sourceEventSeqs: seqs, slots: seqs.map(seq => ({ seqs: [seq], text: seq === 1 ? 'user: Open the work' : `sealed ${seq}` })),
      changes: { verbatimSeqs: seqs.includes(1) ? [1] : [] },
    }),                                                                                    // 11
    userMessage({ text: 'The tail' }),                                                     // 12
    assistantMessage({ text: 'tail answer' }),                                             // 13
  ]);
}
const range = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => from + i);
const P = ['S1:1-2', 'S1:1 U: Open the work', '| note P'].join('\n');
const Q = ['S1:4-7', 'continues S1:1 U: "Open the work"', '| note Q'].join('\n');
const R = ['S1:8-10', 'continues S1:1 U: "Open the work"', '| note R'].join('\n');
const sealedLines = seqs => seqs.map(seq => `| seq ${seq}: sealed ${seq}`).join('\n');

for (const [title, seqs, notes, region] of [
  ['the oldest row taken is a block\'s first and the newest its last: both blocks are the region\'s, and the taking stops at the row no block covers', range(1, 10), [P], range(4, 10)],
  ['the oldest row taken is inside a block: that block keeps its note', range(5, 10), [P, Q], range(5, 10)],
  ['the newest row taken is inside a block: that block keeps its note', range(1, 9), [P, R], range(4, 9)],
  ['the newest row taken is a block\'s last: the block after it is shown as the notes show it', range(1, 7), [P, R], range(4, 7)],
]) {
  test(`blocks at the two ends of the carrier rows: ${title}`, async () => {
    const sessionId = `sess-bounds-${seqs[0]}-${seqs.at(-1)}`;
    const events = boundsLog(seqs);
    record(events, sessionId, 1, { u: 'Open the work', note: 'note P', end: 2 });
    record(events, sessionId, 4, { note: 'note Q', end: 7 });
    record(events, sessionId, 8, { note: 'note R', end: 10 });

    assert.deepEqual(groupsOf(await pageOf(events, sessionId)), [HEAD, `S1  ${sessionId}`, ...notes, `S1  ${sessionId}`, sealedLines(region)]);
  });
}

test('a carrier row of the user that a stored row in a gap holds is no candidate, so the taking passes it and reaches the older summaries', async () => {
  const events = sessionLog([
    systemMessage(),                                                                       // 0
    userMessage({ text: 'Add retries' }),                                                  // 1  A
    assistantMessage({ text: 'reading', toolCalls: [{ id: 'c1', name: 'read' }] }),        // 2
    toolResult({ callId: 'c1', text: 'client.js' }),                                       // 3
    userMessage({ text: 'A quick question' }),                                             // 4  the gap, a user turn alone
    assistantMessage({ text: 'back to the work', toolCalls: [{ id: 'c2', name: 'edit' }] }), // 5  C, no user text
    toolResult({ callId: 'c2', text: 'edited' }),                                          // 6
    assistantMessage({ text: 'finished' }),                                                // 7
    innerSealCarrier({
      sourceEventSeqs: range(1, 7),
      slots: range(1, 7).map(seq => ({ seqs: [seq], text: seq === 1 ? 'user: Add retries' : seq === 4 ? 'user: A quick question' : `sealed ${seq}` })),
      changes: { verbatimSeqs: [1, 4] },
    }),                                                                                    // 8
  ]);
  record(events, 'sess-gap', 1, { u: 'Add retries', note: 'note A', end: 3 });
  record(events, 'sess-gap', 4, { u: 'A quick question' });
  record(events, 'sess-gap', 5, { note: 'note C', end: 7 });

  const page = await pageOf(events, 'sess-gap');

  assert.deepEqual(groupsOf(page), [
    HEAD, 'S1  sess-gap', ['S1:1-3', 'S1:1 U: Add retries', '| note A'].join('\n'), 'S1:4 U: A quick question',
    'S1  sess-gap', sealedLines([2, 3, 5, 6, 7]),
  ]);
  assert.equal(count(page, 'A quick question'), 1);
});

test('the stored user rows of a block the region holds are its U rows with their addresses, the answer to an ask inside the slot among them, by row with the carrier rows', async () => {
  const asks = JSON.stringify({ questions: [{ id: 'plan', question: 'Which plan?', options: [{ label: 'Ship now' }, { label: 'Wait' }] }] });
  const events = sessionLog([
    systemMessage(),                                                                       // 0
    userMessage({ text: 'Open' }),                                                         // 1  A
    assistantMessage({ text: 'a2' }),                                                      // 2
    assistantMessage({ text: 'b3' }),                                                      // 3  B, no user text
    assistantMessage({ toolCalls: [{ id: 'q1', name: 'ask_user_question', arguments: asks }] }), // 4
    toolResult({ callId: 'q1', text: JSON.stringify({ answers: [{ id: 'plan', selected: ['Ship now'] }] }) }), // 5  the answer
    assistantMessage({ text: 'b6' }),                                                      // 6
    innerSealCarrier({ sourceEventSeqs: range(1, 6), slots: range(1, 6).map(seq => ({ seqs: [seq], text: seq === 1 ? 'user: Open' : `sealed ${seq}` })), changes: { verbatimSeqs: [1] } }), // 7
  ]);
  record(events, 'sess-ask', 1, { u: 'Open', note: 'note A', end: 2 });
  record(events, 'sess-ask', 3, { note: 'note B', end: 6 });
  record(events, 'sess-ask', 5, { u: 'Which plan? → Ship now' });

  assert.deepEqual(groupsOf(await pageOf(events, 'sess-ask')).slice(-2), [
    'S1  sess-ask', ['| seq 2: sealed 2', '| seq 3: sealed 3', '| seq 4: sealed 4', 'S1:5 U: Which plan? → Ship now', '| seq 5: sealed 5', '| seq 6: sealed 6'].join('\n'),
  ]);
});

test('a stored user row moved into the region shows the text the dialogue shows: a follow-up its next task, a cut text its one marker, and a long user row of the carrier alone is printed whole', async () => {
  store.insertHandoff({ sessionId: 'sess-origin', segment: 1, loadToken: 'region-owl', createdAt: 1, pathsToKeep: '[]', summary: 's', summaryTokens: 1, nextTask: 'Task in the region' });
  const followUp = `${loadedLead('region-owl')} The message before this one is the handoff's \`load_handoff\` call.`;
  const long = 'L'.repeat(HISTORY_ROW_TOKENS * DEFAULT_CTP.ascii * 3);
  const events = sessionLog([
    systemMessage(),                                                                       // 0
    userMessage({ text: 'Open' }),                                                         // 1  A
    assistantMessage({ text: 'a2' }),                                                      // 2
    assistantMessage({ text: 'b3' }),                                                      // 3  B, no user text
    userMessage({ text: followUp }),                                                       // 4  a stored follow-up
    userMessage({ text: 'cut words and more' }),                                           // 5  a stored text the store cut
    userMessage({ text: long }),                                                           // 6  the carrier's alone
    assistantMessage({ text: 'b7' }),                                                      // 7
    innerSealCarrier({
      sourceEventSeqs: range(1, 7),
      slots: range(1, 7).map(seq => ({ seqs: [seq], text: seq === 6 ? `user: ${long}` : [1, 4, 5].includes(seq) ? 'user: stored' : `sealed ${seq}` })),
      changes: { verbatimSeqs: [1, 4, 5, 6] },
    }),                                                                                    // 8
  ]);
  record(events, 'sess-texts', 1, { u: 'Open', note: 'note A', end: 2 });
  record(events, 'sess-texts', 3, { note: 'note B', end: 7 });
  record(events, 'sess-texts', 4, { u: followUp });
  record(events, 'sess-texts', 5, { u: 'cut words', originalChars: 999 });

  const page = await pageOf(events, 'sess-texts');

  assert.deepEqual(groupsOf(page).at(-1).split('\n'), [
    '| seq 2: sealed 2', '| seq 3: sealed 3', `S1:4 U: ${LOADED_LEAD_MARK} Task in the region`, 'S1:5 U: cut words [truncated; 999 chars]',
    `S1:6 U: ${long}`, '| seq 7: sealed 7',
  ]);
  assert.equal(count(page, '[truncated;'), 1);
});

// Seven older blocks whose notes overflow the budget, a block the carrier covers whole whose note is over the budget by
// itself, and the unsealed tail.
function crowdedLog() {
  const events = [systemMessage()];
  for (let i = 0; i < 7; i++) events.push(userMessage({ text: `older ${i}` }), assistantMessage({ text: `answer ${i}` })); // 1..14
  events.push(assistantMessage({ text: 'huge work' }), assistantMessage({ text: 'more huge work' }));                     // 15, 16
  events.push(innerSealCarrier({ sourceEventSeqs: [15, 16], slots: [{ seqs: [15], text: 'huge one' }, { seqs: [16], text: 'huge two' }] })); // 17
  events.push(userMessage({ text: 'The tail' }), assistantMessage({ text: 'tail answer' }));                               // 18, 19
  return sessionLog(events);
}

test('a block the region holds takes none of the notes budget: the older blocks are read as if it were not there, and older names the next block not read', async () => {
  const events = crowdedLog();
  const sessionId = 'sess-crowded';
  const noteChars = Math.ceil(HISTORY_TOKEN_BUDGET * DEFAULT_CTP.ascii / 3);
  for (let i = 0; i < 7; i++) record(events, sessionId, 1 + 2 * i, { u: `older ${i}`, note: `older note ${i} ${'n'.repeat(noteChars)}`, end: 2 + 2 * i });
  record(events, sessionId, 15, { note: `huge ${'h'.repeat(HISTORY_TOKEN_BUDGET * 4)}`, end: 16 });
  record(events, sessionId, 18, { u: 'The tail', note: 'tail note', end: 19 });

  const page = await pageOf(events, sessionId);
  const groups = groupsOf(page);

  assert.equal(page.includes('huge h'), false);
  assert.equal(page.includes('older note 6'), true, 'the block before the huge one is read');
  const oldest = Number(/^S1:(\d+)-/.exec(groups[2])[1]);
  assert.equal(groups.at(-3), `older: S1-S1:${oldest - 2}`, 'older names the block before the oldest shown');
  assert.deepEqual(groups.slice(-2), ['S1  sess-crowded', '| seq 15: huge one\n| seq 16: huge two']);
});

test('the region is the newest member\'s alone, and only the newest member\'s Source is asked for carrier rows', async () => {
  const older = mainLog();
  const newer = mainLog();
  seedMain('sess-older', older);
  seedMain('sess-newer', newer);
  const { asked, dialogueSource } = sourceOf({ 'sess-older': older, 'sess-newer': newer });

  const page = await buildLoadPage({ store, lineage: [member('sess-older', 1), member('sess-newer', 2)], dialogueSource, dialogueProjection, notice });

  const groups = groupsOf(page);
  assert.equal(groups.includes('S1  sess-older'), true);
  assert.equal(page.includes('S1:9-14'), true, 'the older member\'s carrier leaves its notes as they are');
  assert.deepEqual(groups.slice(-2), ['S2  sess-newer', MAIN_REGION.join('\n').replaceAll('S1:', 'S2:')]);
  assert.deepEqual(asked, [['sess-newer', true], ['sess-older', false]]);
});

test('two members of one Source read it once, with its carrier rows', async () => {
  const events = mainLog();
  seedMain('sess-shared', events);
  const { asked, dialogueSource } = sourceOf({ 'sess-shared': events });
  const split = events[4].time;

  const page = await buildLoadPage({
    store, dialogueSource, dialogueProjection, notice,
    lineage: [member('sess-shared', 1, { after: null, through: split }), member('sess-shared', 2, { after: split, through: Number.MAX_SAFE_INTEGER })],
  });

  assert.deepEqual(groupsOf(page), [
    HEAD, 'S1  sess-shared', MAIN_NOTES[0], 'S2  sess-shared', ...MAIN_NOTES.slice(1).map(text => text.replaceAll('S1:', 'S2:')),
    'S2  sess-shared', MAIN_REGION.join('\n').replaceAll('S1:', 'S2:'),
  ]);
  assert.deepEqual(asked, [['sess-shared', true]]);
});

test('a row only an older member\'s block covers stops the taking, though both members read one Source', async () => {
  const seqs = [1, 2, ...range(4, 10)];
  const events = boundsLog(seqs);
  record(events, 'sess-split', 1, { u: 'Open the work', note: 'note P', end: 2 });
  record(events, 'sess-split', 4, { note: 'note Q', end: 7 });
  record(events, 'sess-split', 8, { note: 'note R', end: 10 });
  const split = events[3].time;

  const page = await pageOver({ 'sess-split': events }, [
    member('sess-split', 1, { after: null, through: split }), member('sess-split', 2, { after: split, through: Number.MAX_SAFE_INTEGER }),
  ]);

  assert.deepEqual(groupsOf(page), [HEAD, 'S1  sess-split', P, 'S2  sess-split', sealedLines(range(4, 10)).replaceAll('S1:', 'S2:')]);
});

// One log, two members: S1 holds block P (1–5), S2 blocks Q (3–4) and R (6–7) and the user turn at 5, which S2 admits and
// P's interval holds. One carrier seals every row.
function sharedLog() {
  return sessionLog([
    systemMessage(),                                                                       // 0
    userMessage({ text: 'Open' }),                                                         // 1  P
    assistantMessage({ text: 'p2' }),                                                      // 2
    assistantMessage({ text: 'q3' }),                                                      // 3  Q
    assistantMessage({ text: 'q4' }),                                                      // 4
    userMessage({ text: 'Inside' }),                                                       // 5  S2's, in P
    assistantMessage({ text: 'r6' }),                                                      // 6  R
    assistantMessage({ text: 'r7' }),                                                      // 7
    innerSealCarrier({
      sourceEventSeqs: range(1, 7),
      slots: range(1, 7).map(seq => ({ seqs: [seq], text: seq === 1 ? 'user: Open' : seq === 5 ? 'user: Inside' : `sealed ${seq}` })),
      changes: { verbatimSeqs: [1, 5] },
    }),                                                                                    // 8
  ]);
}
function seedShared(sessionId, events) {
  record(events, sessionId, 1, { u: 'Open', note: 'note P', end: 5 });
  record(events, sessionId, 3, { note: 'note Q', end: 4 });
  record(events, sessionId, 5, { u: 'Inside' });
  record(events, sessionId, 6, { note: 'note R', end: 7 });
  const split = events[2].time;
  return [member(sessionId, 1, { after: null, through: split }), member(sessionId, 2, { after: split, through: Number.MAX_SAFE_INTEGER })];
}

test('a carrier row of the user whose row the newest member admits as a stored row is no candidate, though an older member\'s block holds that row', async () => {
  const events = sharedLog();
  const lineage = seedShared('sess-held', events);

  const page = await pageOver({ 'sess-held': events }, lineage);

  assert.deepEqual(groupsOf(page), [
    HEAD, 'S1  sess-held', ['S1:1-5', 'S1:1 U: Open', 'S1:5 U: Inside', '| note P'].join('\n'),
    'S2  sess-held', sealedLines([3, 4, 6, 7]).replaceAll('S1:', 'S2:'),
  ]);
  assert.equal(count(page, 'Inside'), 1);
});

test('a newest member the page shows only in its carrier region has no blocks on the page', async () => {
  const events = sharedLog();
  const lineage = seedShared('sess-region-only', events);

  const page = await selectLoadPage({ store, lineage, dialogueSource: sourceOf({ 'sess-region-only': events }).dialogueSource, dialogueProjection });

  assert.deepEqual(newestMemberBlocks(page), []);
});

test('a Claude Code page is its notice and the notes history_notes reads, word for word, with the body filling the budget the notice is no part of', async () => {
  const transcriptPath = writeTranscript(dir, [
    claudeUser({ uuid: 'cc-u1', text: 'first ask', timestamp: ts(1) }),
    assistantObservation({ uuid: 'cc-a1', parentUuid: 'cc-u1', messageId: 'cc-m1', timestamp: ts(2), blocks: [{ type: 'text', text: 'one' }] }),
    claudeUser({ uuid: 'cc-u2', parentUuid: 'cc-a1', text: 'second ask', timestamp: ts(3) }),
    assistantObservation({ uuid: 'cc-a2', parentUuid: 'cc-u2', messageId: 'cc-m2', timestamp: ts(4), blocks: [{ type: 'text', text: 'two' }] }),
  ]);
  const ccLineage = [{ sessionId: 'sess-cc', sourceLocator: transcriptPath, sourceLabel: transcriptPath, handoffId: 1, window: OPEN_WINDOW }];
  const cc = { store, lineage: ccLineage, dialogueSource: createClaudeCodeDialogueSource(), dialogueProjection: createClaudeCodeDialogueProjection() };
  const put = (anchorUuid, u, note) => store.upsertTurnNotes([{
    sourceSessionId: 'sess-cc', anchorUuid, uText: u, uOriginalChars: u.length, note, searchTerms: '', sourceTimestamp: 1000, slotEnd: null,
  }]);
  put('cc-u1', 'first ask', 'first note');
  // The longest newer note with which both blocks still fit: the notes then fill the budget, and the notice would overflow it.
  let [low, high] = [0, HISTORY_TOKEN_BUDGET * 4];
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    put('cc-u2', 'second ask', 'n'.repeat(mid));
    if ((await readHistoryNotes(cc)).includes('first note')) low = mid; else high = mid - 1;
  }
  put('cc-u2', 'second ask', 'n'.repeat(low));

  const notes = await readHistoryNotes(cc);
  const page = await buildLoadPage({ ...cc, notice: TURN_NOTICE });

  assert.equal(page, `${CLAUDE_CODE_HEAD}\n\n${notes}`);
  assert.equal(notes.includes('first note'), true);
  assert.equal(estimateTextTokens(page, DEFAULT_CTP) > HISTORY_TOKEN_BUDGET, true, 'the page with its notice is over the budget the notes fill');
});

test('the explicit history_notes over the same lineage has no carrier region and shows the blocks the page leaves to it', async () => {
  const events = mainLog();
  seedMain('sess-faces', events);
  const handoffs = [{ handoffId: 1, projectId: 'p', sessionId: 'sess-faces', transcriptPath: 'sess-faces', createdAt: Number.MAX_SAFE_INTEGER }];
  const delivered = Object.assign(Object.create(store), {
    findLatestDeliveryInSession: () => ({ handoffId: 1 }), getHandoff: handoffId => handoffs[handoffId - 1], findParentDelivery: () => null,
  });
  const { asked, dialogueSource } = sourceOf({ 'sess-faces': events });
  const history = { dialogueSource, dialogueProjection, notice };

  const loaded = await loadedHandoffPayload({ found: true, handoff_id: 1 }, { store: delivered, historyNotesBuilder: buildLoadPage, ...history });
  assert.equal(loaded.history_notes, await pageOf(events, 'sess-faces'));
  assert.deepEqual(Object.keys(loaded).filter(key => key.includes('before')), []);

  asked.length = 0;
  const reads = createTurnReadService({ store: () => delivered, sessionId: () => 'dst', dialogueSource, dialogueProjection });
  const text = await reads.historyNotes();
  assert.equal(text, await notesOf(events, 'sess-faces'));
  assert.equal(text.includes('note C') && !text.includes('seq 8'), true);
  assert.deepEqual(asked, [['sess-faces', false]]);
});

test('a carrier the rows cannot be made of fails the load\'s notes alone: the payload keeps its core and names the failure, and history_notes reads the log as before', async () => {
  const events = sessionLog([
    systemMessage(), userMessage({ text: 'Add retries to the client' }), assistantMessage({ text: 'retries added' }),
    innerSealCarrier({ sourceEventSeqs: [1, 2], slots: [null] }),
  ]);
  record(events, 'sess-bad', 1, { u: 'Add retries to the client', note: 'note A', end: 2 });
  const history = { dialogueSource: sourceOf({ 'sess-bad': events }).dialogueSource, dialogueProjection, notice };
  const delivered = Object.assign(Object.create(store), {
    findLatestDeliveryInSession: () => ({ handoffId: 1 }),
    getHandoff: () => ({ handoffId: 1, projectId: 'p', sessionId: 'sess-bad', transcriptPath: 'sess-bad', createdAt: Number.MAX_SAFE_INTEGER }),
    findParentDelivery: () => null,
  });

  const loaded = await loadedHandoffPayload({ found: true, handoff_id: 1 }, { store: delivered, historyNotesBuilder: buildLoadPage, ...history });

  assert.deepEqual(loaded, { found: true, handoff_id: 1, history_notes_error: 'history_notes_unavailable' });
  const reads = createTurnReadService({ store: () => delivered, sessionId: () => 'dst', ...history });
  assert.equal(await reads.historyNotes(), ['S1  sess-bad', ['S1:1-2', 'S1:1 U: Add retries to the client', '| note A'].join('\n')].join('\n\n'));
});

test('the newest member\'s blocks on the page are the page\'s: the interval, the user texts as printed and the note, none of the blocks the region holds', async () => {
  const events = mainLog();
  seedMain('sess-blocks', events);
  const page = await selectLoadPage({ store, lineage: [member('sess-blocks')], dialogueSource: sourceOf({ 'sess-blocks': events }).dialogueSource, dialogueProjection });

  assert.deepEqual(newestMemberBlocks(page), [
    { address: 'S1:1-4', users: ['Add retries to the client'], note: 'note A' },
    { address: 'S1:5-8', users: ['Make the timeout configurable'], note: 'note B' },
    { address: 'S1:16-17', users: ['Check the tail'], note: 'note D' },
  ]);
});

test('a block with no user row has none, a cut text carries its marker, a block of an unreadable Source has no address, and a newest member with no block on the page has none, whatever an older member shows', async () => {
  const events = boundsLog([2]);
  record(events, 'sess-shapes', 1, { u: 'Open the work', note: 'note P', end: 2, originalChars: 99 });
  record(events, 'sess-shapes', 4, { note: 'note Q', end: 7 });
  const read = lineage => selectLoadPage({ store, lineage, dialogueSource: sourceOf({ 'sess-shapes': events }).dialogueSource, dialogueProjection })
    .then(newestMemberBlocks);

  assert.deepEqual(await read([member('sess-shapes')]), [
    { address: 'S1:1-2', users: ['Open the work [truncated; 99 chars]'], note: 'note P' },
    { address: 'S1:4-7', users: [], note: 'note Q' },
  ]);
  assert.deepEqual(await read([member('sess-shapes'), member('sess-gone', 2)]), []);
  record(events, 'sess-gone-notes', 4, { note: 'note gone', end: 7 });
  assert.deepEqual(await read([member('sess-gone-notes')]), [{ address: null, users: [], note: 'note gone' }]);
  assert.deepEqual(newestMemberBlocks({ notes: { members: [], trailer: ['no notes in S1'] }, region: null, newest: 'S1' }), []);
});

test('a carrier row a record stored before slots covers is taken: the block\'s interval is the one the read derives for it', async () => {
  const events = sessionLog([
    systemMessage(),                                                                       // 0
    userMessage({ text: 'First ask' }),                                                    // 1  earlier shape
    assistantMessage({ text: 'working', toolCalls: [{ id: 'c1', name: 'read' }] }),        // 2
    toolResult({ callId: 'c1', text: 'client.js' }),                                       // 3
    assistantMessage({ text: 'the old reply' }),                                           // 4
    innerSealCarrier({ sourceEventSeqs: range(1, 4), slots: range(1, 4).map(seq => ({ seqs: [seq], text: seq === 1 ? 'user: First ask' : `sealed ${seq}` })), changes: { verbatimSeqs: [1] } }), // 5
    userMessage({ text: 'Next ask' }),                                                     // 6
    assistantMessage({ text: 'next reply' }),                                              // 7
  ]);
  record(events, 'sess-old', 1, { u: 'First ask', note: 'old note' });

  assert.deepEqual(groupsOf(await pageOf(events, 'sess-old')), [
    HEAD, 'S1  sess-old', ['S1:1-5', 'S1:1 U: First ask', '| old note'].join('\n'), 'S1  sess-old', sealedLines([2, 3, 4]),
  ]);
});

test('a topic whose literals lie only in a block the carrier region holds, or the notes show, is listed all the same, before the notes: the rest of the page is the page without keywords', async () => {
  const events = mainLog();
  seedMain('sess-region-kw', events);
  const keywords = [{ topic: 'region', literals: ['all pass'] }, { topic: 'notes', literals: ['client.js'] }];
  const page = await buildLoadPage({
    store, lineage: [member('sess-region-kw')], dialogueSource: sourceOf({ 'sess-region-kw': events }).dialogueSource, dialogueProjection, notice, keywords,
  });
  const [head, ...rest] = groupsOf(await pageOf(events, 'sess-region-kw'));

  assert.deepEqual(groupsOf(page), [head, [
    'Topics settled in earlier sessions. When the work needs what one settled and nothing loaded here shows it, pass the topic to history_grep as `topic`, '
      + 'or a line ending in / (a folder of more topics) to history_topics as `folder`.',
    'region', 'notes',
  ].join('\n'), ...rest]);
});
