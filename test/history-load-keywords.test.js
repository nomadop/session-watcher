// test/history-load-keywords.test.js — the keywords section of the page a handoff load injects (`CONTEXT.md` Turn Page Operation): where it
// sits, what each literal is given for a range (the envelope of the places the shared scan finds it), which topics the page shows already, what the budget keeps and how the
// scan is held to one read of each Source. DSH logs come from the shared event builders over the real Dialogue seam, Claude Code logs from
// the shared transcript builders; the Store is a real one in a temp dir.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStore, closeStore } from '../lib/store.js';
import {
  buildLoadPage, LOAD_PAGE_NOTICE, newestMemberBlocks, selectKeywordTopics, selectLoadPage,
} from '../lib/history-notes.js';
import { grepHistory } from '../lib/history-grep.js';
import { fromHandoff } from '../lib/lineage.js';
import { renderKeywords } from '../lib/history-render.js';
import { loadedHandoffPayload } from '../lib/wire.js';
import { estimateTextTokens, HISTORY_TOKEN_BUDGET, truncationMarker } from '../lib/turn-history-budget.js';
import { DEFAULT_CTP, KEYWORDS_TOKEN_BUDGET, NOTE_TOKEN_LIMIT } from '../lib/constants.js';
import { createDshDialogueSource } from '../lib/harness/dsh/dialogue-source.js';
import { createDshDialogueProjection } from '../lib/harness/dsh/history-turn-rules.js';
import { createDshTurnRecovery } from '../lib/harness/dsh/turn-recovery.js';
import { createClaudeCodeDialogueSource } from '../lib/harness/claude-code/dialogue-source.js';
import { createClaudeCodeDialogueProjection } from '../lib/harness/claude-code/history-turn-rules.js';
import { TURN_NOTICE } from '../lib/harness/claude-code/turn-recovery.js';
import { assistantMessage, loadFollowUp, loadPayload, sessionLog, systemMessage, userMessage } from './helpers/dsh-events.js';
import { assistantObservation, ts, userMessage as claudeUser, writeTranscript } from './helpers/transcript-fixtures.js';
import { loadedTokenOf } from '../dsh/src/handoff-text.js';

const dir = mkdtempSync(join(tmpdir(), 'sw-history-load-keywords-'));
const store = openStore(join(dir, 't.sqlite'));
after(() => { closeStore(store); rmSync(dir, { recursive: true, force: true }); });

const { notice } = createDshTurnRecovery();
const HEAD = `${LOAD_PAGE_NOTICE} ${notice}`;
const KEYWORDS_HEADER = 'Topics settled in earlier sessions. When the work needs what one settled and nothing loaded here shows it, pass its literals to history_grep as `q`, with the range beside a literal as `range` where one is shown.';
const dialogueProjection = createDshDialogueProjection({ loadedTokenOf });
const OPEN_WINDOW = { after: null, through: Number.MAX_SAFE_INTEGER };
const member = (sessionId, handoffId = 1) => ({ sessionId, sourceLocator: sessionId, sourceLabel: sessionId, handoffId, window: OPEN_WINDOW });

// A DialogueSource over the logs `logs` holds by session id, and what each read of it asked for.
function sourceOf(logs) {
  const asked = [];
  const source = createDshDialogueSource({
    readSession: async (sessionId) => {
      if (!(sessionId in logs)) throw new Error(`no log for ${sessionId}`);
      return { events: logs[sessionId] };
    },
  });
  return { asked, dialogueSource: { read: (locator, options) => { asked.push(locator); return source.read(locator, options); } } };
}

const record = (events, sessionId, seq, { u = '', note = null, end = null } = {}) => store.upsertTurnNotes([{
  sourceSessionId: sessionId, anchorUuid: String(seq), uText: u, uOriginalChars: u.length, note,
  searchTerms: '', sourceTimestamp: events[seq].time, slotEnd: end,
}]);

const table = (...entries) => entries.map(([topic, ...literals]) => ({ topic, literals }));
// Blocks of notes as long as a note may be, more than the notes budget holds, appended to `events` from `from` on, a user row and an
// answer each, the answer of the last one `lastAnswer`: the page shows the newest of them in place of every older block of the log.
const CROWD = Math.ceil(HISTORY_TOKEN_BUDGET / NOTE_TOKEN_LIMIT) + 1;
const crowdEvents = (lastAnswer = 'crowd work') => Array.from({ length: CROWD }, (_, i) => [
  userMessage({ text: `crowd ask ${i}` }), assistantMessage({ text: i === CROWD - 1 ? lastAnswer : 'crowd work' }),
]).flat();
const recordCrowd = (events, sessionId, from) => {
  for (let i = 0; i < CROWD; i++) {
    const row = from + 2 * i;
    record(events, sessionId, row, { u: `crowd ask ${i}`, note: `crowd ${'c'.repeat(Math.floor(NOTE_TOKEN_LIMIT * DEFAULT_CTP.ascii) - 10)}`, end: row + 1 });
  }
};
const groupsOf = page => page.split('\n\n');
const pageOver = (logs, lineage, keywords) => buildLoadPage({
  store, lineage, dialogueSource: sourceOf(logs).dialogueSource, dialogueProjection, notice, keywords,
});
// The section of a page: the group after the head, up to the notes.
const sectionOf = page => groupsOf(page)[1];
// What a section prints per line, the lines after the header.
const bodyOf = page => sectionOf(page).split('\n').slice(1);

// S1 holds 2.36 in a block (rows 1 to 4, its note holds NOTE-ONLY-FIG) and 9417.58 in a row of no block (5), then the crowd of blocks the
// page shows in place of every older one; S2 holds 9417.58 in a row of no block (2). S3, a member nothing was discussed in, holds neither.
const LOGS = {
  'kw-a': sessionLog([
    systemMessage(),                                                          // 0
    userMessage({ text: 'ask A' }),                                           // 1  block
    assistantMessage({ text: 'the baseline is 2.36 today' }),                 // 2
    assistantMessage({ text: 'continuing' }),                                 // 3
    assistantMessage({ text: 'the block ends' }),                             // 4
    assistantMessage({ text: 'loose 9417.58 outside any block' }),            // 5
    assistantMessage({ text: 'nothing here' }),                               // 6
    ...crowdEvents(),                                                         // 7 on, blocks
  ]),
  'kw-b': sessionLog([
    systemMessage(),                                                          // 0
    userMessage({ text: 'ask B' }),                                           // 1  block
    assistantMessage({ text: 'again 9417.58, settled' }),                     // 2
    assistantMessage({ text: 'nothing here' }),                               // 3
  ]),
  'kw-c': sessionLog([systemMessage(), userMessage({ text: 'ask C' }), assistantMessage({ text: 'nothing here' })]),
};
record(LOGS['kw-a'], 'kw-a', 1, { u: 'ask A', note: 'the note holds NOTE-ONLY-FIG', end: 4 });
recordCrowd(LOGS['kw-a'], 'kw-a', 7);
record(LOGS['kw-b'], 'kw-b', 1, { u: 'ask B', note: 'plain', end: 1 });
record(LOGS['kw-c'], 'kw-c', 1, { u: 'ask C', note: 'plain', end: 2 });
const LINEAGE = [member('kw-a', 1), member('kw-b', 2)];

test('the section sits before the notes in a group of its own, the one-line description first, each topic a line and under it each literal with its range, in the order stored and unsorted', async () => {
  const page = await pageOver(LOGS, LINEAGE, table(['zeta figures', '9417.58', '2.36'], ['alpha idea', 'NOTE-ONLY-FIG']));

  assert.deepEqual(groupsOf(page).slice(0, 3), [
    HEAD,
    [KEYWORDS_HEADER, 'zeta figures', '  9417.58  S1:5-S2:2', '  2.36  S1:1-4', 'alpha idea', '  NOTE-ONLY-FIG  S1:1-4'].join('\n'),
    'S1  kw-a',
  ]);
});

test('a literal\'s range is the envelope of the places the scan finds it: a block is its interval, a row of no block its own row, and a note alone is the block\'s place', async () => {
  const [block, loose, onlyNote] = bodyOf(await pageOver(LOGS, [member('kw-a')], table(['t', '2.36', '9417.58', 'NOTE-ONLY-FIG']))).filter(line => line.startsWith('  '));

  assert.equal(block, '  2.36  S1:1-4', 'the row at 2 is in the block, whose interval is the unit');
  assert.equal(loose, '  9417.58  S1:5', 'a row no block covers is a unit at its own row');
  assert.equal(onlyNote, '  NOTE-ONLY-FIG  S1:1-4', 'the note of an addressable block is a place');
});

test('a literal found in two members is the envelope from the earliest start to the latest end, written across the members', async () => {
  const [line] = bodyOf(await pageOver(LOGS, LINEAGE, table(['t', '9417.58']))).filter(each => each.startsWith('  '));
  assert.equal(line, '  9417.58  S1:5-S2:2');
});

test('the range written is a History Range history_grep takes as it stands, and lists the hits of the literal in it', async () => {
  const page = await pageOver(LOGS, LINEAGE, table(['t', '9417.58', '2.36']));
  const { dialogueSource } = sourceOf(LOGS);
  for (const [literal, rows] of [['9417.58', ['loose 9417.58 outside any block', 'again 9417.58, settled']], ['2.36', ['the baseline is 2.36 today']]]) {
    const range = new RegExp(`^  ${literal.replace('.', '\\.')}  (\\S+)$`, 'm').exec(page)[1];
    const listed = await grepHistory({ store, lineage: LINEAGE, literals: [literal], range, dialogueSource, dialogueProjection });
    for (const row of rows) assert.ok(listed.includes(row), `${range} lists ${row}`);
  }
});

test('a member that only loaded the handoff of the one that settled a literal leaves the range of the literal where it was, though its log holds the payload the literal came back in', async () => {
  const table2 = table(['t', '2.36', 'NOTE-ONLY-FIG']);
  const settled = store.insertHandoff({
    sessionId: 'kw-a', segment: 1, loadToken: 'kw-load-1', createdAt: Date.UTC(2026, 9, 1), pathsToKeep: '[]', summary: 's', summaryTokens: 1,
    projectId: 'kw-p', transcriptPath: 'kw-a',
  }).handoffId;
  const before = await pageOver(LOGS, fromHandoff({ store, handoffId: settled }), table2);

  const payload = loadPayload({ token: 'kw-load-1', handoffId: settled, historyNotes: before });
  const loaded = sessionLog([
    systemMessage(), payload, loadFollowUp({ token: 'kw-load-1' }), assistantMessage({ text: 'nothing about it here' }),
  ]);
  assert.ok(payload.data.content[0].text.includes('2.36') && payload.data.content[0].text.includes('NOTE-ONLY-FIG'), 'the payload the second member loaded carries both literals');
  store.insertHandoffLoad({ handoffId: settled, sessionId: 'kw-s2', loadedAt: Date.UTC(2026, 9, 1) + 1000, claimResult: 'primary' });
  const worked = store.insertHandoff({
    sessionId: 'kw-s2', segment: 1, loadToken: 'kw-load-2', createdAt: Date.UTC(2026, 9, 1) + 5000, pathsToKeep: '[]', summary: 's', summaryTokens: 1,
    projectId: 'kw-p', transcriptPath: 'kw-s2',
  }).handoffId;
  const lineage = fromHandoff({ store, handoffId: worked });
  const after = await pageOver({ ...LOGS, 'kw-s2': loaded }, lineage, table2);

  assert.deepEqual(lineage.map(({ sessionId }) => sessionId), ['kw-a', 'kw-s2']);
  assert.deepEqual(bodyOf(before).filter(line => line.startsWith('  ')), ['  2.36  S1:1-4', '  NOTE-ONLY-FIG  S1:1-4']);
  assert.deepEqual(bodyOf(after).filter(line => line.startsWith('  ')), ['  2.36  S1:1-4', '  NOTE-ONLY-FIG  S1:1-4'], 'the places are the ones before the second member loaded');
});

test('a literal with no place on this load is printed alone, with no range and no complaint: one nothing holds, and one only a block of an unreadable Source holds', async () => {
  record(LOGS['kw-a'], 'kw-gone', 1, { note: 'the note of an unreadable one holds GONE-FIG' });
  const page = await pageOver(LOGS, [member('kw-a'), member('kw-gone', 2)], table(['t', 'never-written', 'GONE-FIG', '2.36']));

  assert.deepEqual(bodyOf(page), ['t', '  never-written', '  GONE-FIG', '  2.36  S1:1-4']);
});

test('the topic is printed with its white space as one space and cut when it is longer than a row, the stored text left as it is', async () => {
  const stored = table(['  a \n  b\t c ', '2.36'], [`${'word '.repeat(3000)}end`, '2.36']);
  const page = await pageOver(LOGS, [member('kw-a')], stored);
  const topics = bodyOf(page).filter(line => !line.startsWith('  '));

  assert.equal(topics[0], 'a b c');
  assert.ok(topics[1].startsWith('word word word') && topics[1].endsWith(truncationMarker(`${'word '.repeat(3000)}end`.length)), topics[1].slice(-60));
  assert.ok(topics[1].length < 4000);
  assert.equal(stored[0].topic, '  a \n  b\t c ');
});

test('the same literal under two topics, spelt ABC and abc, is given the same range', async () => {
  const events = sessionLog([systemMessage(), userMessage({ text: 'ask' }), assistantMessage({ text: 'the abc figure' }), ...crowdEvents()]);
  record(events, 'kw-case', 1, { u: 'ask', note: 'plain', end: 2 });
  recordCrowd(events, 'kw-case', 3);
  const page = await pageOver({ 'kw-case': events }, [member('kw-case')], table(['first', 'ABC'], ['second', 'abc']));

  assert.deepEqual(bodyOf(page), ['first', '  ABC  S1:1-2', 'second', '  abc  S1:1-2']);
});

test('a table over the budget drops its oldest topics whole and names how many, the topic lines within the budget and one topic more over it', async () => {
  const topics = Array.from({ length: 14 }, (_, i) => [`topic ${String(i).padStart(2, '0')}`, `${'x'.repeat(500)}${i}`]);
  const page = await pageOver(LOGS, [member('kw-a')], table(...topics));
  const section = sectionOf(page);
  const lines = section.split('\n');
  const shown = lines.filter(line => /^topic \d\d$/.test(line));
  const omitted = 14 - shown.length;

  assert.ok(shown.length > 0 && omitted > 0, 'some are kept and some dropped');
  assert.deepEqual(shown, topics.slice(omitted).map(([topic]) => topic), 'the newest, in the order stored');
  assert.equal(lines.at(-1), `${omitted} older topics not shown.`);
  const kept = lines.slice(1, -1);
  assert.ok(estimateTextTokens(kept.join('\n'), DEFAULT_CTP) <= KEYWORDS_TOKEN_BUDGET, 'what the budget measures is the lines of the topics');
  const oneMore = [topics[omitted - 1][0], `  ${topics[omitted - 1][1]}`, ...kept].join('\n');
  assert.ok(estimateTextTokens(oneMore, DEFAULT_CTP) > KEYWORDS_TOKEN_BUDGET, 'the topic after the last one kept did not fit');
  assert.equal(lines.filter(line => line.startsWith('  ')).length, shown.length, 'a topic is kept whole with its literal');
});

test('the seam that chooses the topics takes the whole table and a budget, and keeps the newest whole topics whose lines fit it, the description and the closing line no part of what it measures', () => {
  const topics = ['a', 'b', 'c'].map(topic => ({ topic, literals: [{ literal: 'x'.repeat(400), range: 'S1:1' }] }));
  const linesTokens = list => estimateTextTokens(list.flatMap(({ topic, literals }) => [topic, ...literals.map(({ literal, range }) => `  ${literal}  ${range}`)]).join('\n'), DEFAULT_CTP);
  assert.deepEqual(selectKeywordTopics({ topics, budget: 1e6 }), { topics, omitted: 0 });
  assert.deepEqual(selectKeywordTopics({ topics, budget: 1 }), { topics: [], omitted: 3 }, 'nothing fits a budget the first topic alone overruns');
  assert.deepEqual(selectKeywordTopics({ topics, budget: linesTokens(topics.slice(1)) }), { topics: topics.slice(1), omitted: 1 });
  assert.deepEqual(selectKeywordTopics({ topics, budget: linesTokens(topics.slice(1)) - 1 }), { topics: topics.slice(2), omitted: 2 }, 'a token short of the topic lines drops a topic more');
});

test('a table whose topic lines fit the budget is printed whole with no closing line even when its description would not: the wrapping is no part of what the budget measures', () => {
  const topics = ['a', 'b'].map(topic => ({ topic, literals: [{ literal: 'x'.repeat(400), range: 'S1:1' }] }));
  const lines = topics.flatMap(({ topic, literals }) => [topic, ...literals.map(({ literal, range }) => `  ${literal}  ${range}`)]).join('\n');
  const budget = estimateTextTokens(lines, DEFAULT_CTP);

  assert.ok(estimateTextTokens(renderKeywords({ topics }), DEFAULT_CTP) > budget, 'the section as printed is over the budget, only by its description');
  assert.deepEqual(selectKeywordTopics({ topics, budget }), { topics, omitted: 0 });
});

test('a table that fits has no closing line, and an old topic a literal was added to later keeps its place', async () => {
  const page = await pageOver(LOGS, [member('kw-a')], table(['old', '2.36', '9417.58'], ['new', 'NOTE-ONLY-FIG']));
  assert.deepEqual(bodyOf(page), ['old', '  2.36  S1:1-4', '  9417.58  S1:5', 'new', '  NOTE-ONLY-FIG  S1:1-4']);
});

test('an empty table has no section and the page is the page without keywords, and its scan is never made', async () => {
  const lineage = [member('kw-a', 1), member('kw-c', 2), member('kw-nothing', 3)];
  const withNone = sourceOf(LOGS);
  const none = await buildLoadPage({ store, lineage, dialogueSource: withNone.dialogueSource, dialogueProjection, notice });
  const empty = sourceOf(LOGS);
  const emptyPage = await buildLoadPage({ store, lineage, dialogueSource: empty.dialogueSource, dialogueProjection, notice, keywords: [] });
  const scanned = sourceOf(LOGS);
  await buildLoadPage({ store, lineage, dialogueSource: scanned.dialogueSource, dialogueProjection, notice, keywords: table(['t', '2.36']) });

  assert.equal(emptyPage, none);
  assert.equal(groupsOf(none).some(group => group.startsWith(KEYWORDS_HEADER)), false);
  assert.equal(empty.asked.includes('kw-nothing'), false, 'a Source the notes have no record of is not read without a table');
  assert.equal(scanned.asked.includes('kw-nothing'), true, 'a table is scanned over every member, the ones the notes never read among them');
});

test('the selection the monitor panel lists the blocks of scans nothing: it asks for no keywords and reads no Source the notes do not', async () => {
  const reads = sourceOf(LOGS);
  const page = await selectLoadPage({ store, lineage: [member('kw-a', 1), member('kw-c', 2), member('kw-nothing', 3)], dialogueSource: reads.dialogueSource, dialogueProjection });

  assert.equal(page.keywords, null);
  assert.deepEqual([...new Set(reads.asked)].sort(), ['kw-a', 'kw-c']);
  assert.deepEqual(newestMemberBlocks(page), []);
});

test('one load reads each Source once, for the notes and for the scan of every literal', async () => {
  const reads = sourceOf(LOGS);
  const lineage = [member('kw-a', 1), member('kw-b', 2), member('kw-c', 3)];
  const page = await buildLoadPage({ store, lineage, dialogueSource: reads.dialogueSource, dialogueProjection, notice, keywords: table(['t', '2.36', '9417.58', 'NOTE-ONLY-FIG'], ['u', 'abc']) });

  assert.ok(page.includes('  9417.58  S1:5-S2:2'));
  assert.deepEqual([...reads.asked].sort(), ['kw-a', 'kw-b', 'kw-c']);
});

test('the delivered payload prints the keywords its core carries and carries the table nowhere else', async () => {
  const delivered = Object.assign(Object.create(store), {
    findLatestDeliveryInSession: () => ({ handoffId: 1 }), findParentDelivery: () => null,
    getHandoff: () => ({ handoffId: 1, projectId: 'p', sessionId: 'kw-a', transcriptPath: 'kw-a', createdAt: Number.MAX_SAFE_INTEGER }),
  });
  const loaded = await loadedHandoffPayload({ found: true, handoff_id: 1, keywords: table(['figures', '2.36', '9417.58']) }, {
    store: delivered, historyNotesBuilder: buildLoadPage, dialogueSource: sourceOf(LOGS).dialogueSource, dialogueProjection, notice,
  });

  assert.deepEqual(groupsOf(loaded.history_notes).slice(0, 2), [HEAD, [KEYWORDS_HEADER, 'figures', '  2.36  S1:1-4', '  9417.58  S1:5'].join('\n')]);
  assert.equal('keywords' in loaded, false, 'the stored table is no field of the payload');
  assert.equal(JSON.stringify(loaded).includes('"literals"'), false);
});

test('a Claude Code page has the section too, the range of a literal one history_grep takes over the transcript', async () => {
  const transcriptPath = writeTranscript(dir, [
    claudeUser({ uuid: 'kc-u1', text: 'first ask', timestamp: ts(1) }),
    assistantObservation({ uuid: 'kc-a1', parentUuid: 'kc-u1', messageId: 'kc-m1', timestamp: ts(2), blocks: [{ type: 'text', text: 'the figure is 7.77 now' }] }),
  ]);
  const lineage = [{ sessionId: 'sess-kc', sourceLocator: transcriptPath, sourceLabel: transcriptPath, handoffId: 1, window: OPEN_WINDOW }];
  const cc = { store, lineage, dialogueSource: createClaudeCodeDialogueSource(), dialogueProjection: createClaudeCodeDialogueProjection() };
  const page = await buildLoadPage({ ...cc, notice: TURN_NOTICE, keywords: table(['figures', '7.77']) });

  const [, section] = groupsOf(page);
  const range = /^  7\.77  (\S+)$/m.exec(section)[1];
  assert.ok(section.startsWith(KEYWORDS_HEADER));
  assert.ok((await grepHistory({ ...cc, literals: ['7.77'], range })).includes('the figure is 7.77 now'));
});

// A log whose one block the page shows: ON-PAGE in a row of it, NOTE-ON-PAGE in its note, and a user row of no block the page shows too.
const SHOWN = sessionLog([
  systemMessage(),                                                            // 0
  userMessage({ text: 'ask shown' }),                                         // 1  block
  assistantMessage({ text: 'the ON-PAGE figure' }),                           // 2
  userMessage({ text: 'a loose LOOSE-ASK ask' }),                           // 3  no block
]);
record(SHOWN, 'kw-shown', 1, { u: 'ask shown', note: 'the note holds NOTE-ON-PAGE', end: 2 });
record(SHOWN, 'kw-shown', 3, { u: 'a loose LOOSE-ASK ask' });
const shownPage = keywords => pageOver({ ...LOGS, 'kw-shown': SHOWN }, [member('kw-a', 1), member('kw-shown', 2)], keywords);

test('a topic every literal of which lies only where the page shows it is left out; one with a literal off the page or with no place is printed whole', async () => {
  const page = await shownPage(table(
    ['off', '2.36'], ['shown', 'ON-PAGE', 'NOTE-ON-PAGE', 'LOOSE-ASK'], ['mixed', 'ON-PAGE', '9417.58'], ['unplaced', 'ON-PAGE', 'never-written'],
  ));

  assert.deepEqual(bodyOf(page), [
    'off', '  2.36  S1:1-4', 'mixed', '  ON-PAGE  S2:1-2', '  9417.58  S1:5', 'unplaced', '  ON-PAGE  S2:1-2', '  never-written',
  ]);
});

test('a table every topic of which the page shows has no section, the page then the page without keywords', async () => {
  const page = await shownPage(table(['shown', 'ON-PAGE'], ['noted', 'NOTE-ON-PAGE']));
  assert.equal(page, await shownPage([]));
});

test('the topics the page shows take none of the budget: the topics off the page are kept as if they were not there', async () => {
  const off = Array.from({ length: 14 }, (_, i) => [`topic ${String(i).padStart(2, '0')}`, `${'x'.repeat(500)}${i}`]);
  const shown = Array.from({ length: 14 }, (_, i) => [`shown ${i} ${'y'.repeat(500)}`, 'ON-PAGE']);
  const alone = sectionOf(await shownPage(table(...off)));
  const mixed = sectionOf(await shownPage(table(...off, ...shown)));

  assert.ok(alone.endsWith('older topics not shown.'), 'the topics off the page are over the budget by themselves');
  assert.equal(mixed, alone);
});

test('a literal with one place off the page and one on it keeps its topic, the range running across both', async () => {
  const events = sessionLog([systemMessage(), userMessage({ text: 'ask' }), assistantMessage({ text: 'TWICE-FIG first' }), ...crowdEvents('TWICE-FIG again')]);
  record(events, 'kw-twice', 1, { u: 'ask', note: 'plain', end: 2 });
  recordCrowd(events, 'kw-twice', 3);
  const page = await pageOver({ 'kw-twice': events }, [member('kw-twice')], table(['twice', 'TWICE-FIG']));

  assert.equal(page.includes('S1:1-2'), false, 'the older block is off the page');
  assert.deepEqual(bodyOf(page), ['twice', `  TWICE-FIG  S1:1-${events.length - 1}`]);
});
