// test/history-load-keywords.test.js — the keywords section of the page a handoff load injects (`CONTEXT.md` Turn Page Operation, Topic Directory): where it sits, what it
// prints (the root page of the directory, a function of the table, the handoff's next task and the constants, with no scan of the logs and the notes), and the
// boundary of its own that a grouping that fails is held to. DSH logs come from the shared event builders over the real Dialogue seam, Claude Code logs from the shared
// transcript builders; the Store is a real one in a temp dir.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStore, closeStore } from '../lib/store.js';
import { buildLoadPage, LOAD_PAGE_NOTICE, newestMemberBlocks, selectLoadPage } from '../lib/history-notes.js';
import { grepHistory } from '../lib/history-grep.js';
import { loadedHandoffPayload } from '../lib/wire.js';
import { groupTopics } from '../lib/topic-grouping.js';
import { createDshDialogueSource } from '../lib/harness/dsh/dialogue-source.js';
import { createDshDialogueProjection } from '../lib/harness/dsh/history-turn-rules.js';
import { createDshTurnRecovery } from '../lib/harness/dsh/turn-recovery.js';
import { createClaudeCodeDialogueSource } from '../lib/harness/claude-code/dialogue-source.js';
import { createClaudeCodeDialogueProjection } from '../lib/harness/claude-code/history-turn-rules.js';
import { TURN_NOTICE } from '../lib/harness/claude-code/turn-recovery.js';
import { assistantMessage, sessionLog, systemMessage, userMessage } from './helpers/dsh-events.js';
import { assistantObservation, ts, userMessage as claudeUser, writeTranscript } from './helpers/transcript-fixtures.js';
import { loadedTokenOf } from '../dsh/src/handoff-text.js';

const dir = mkdtempSync(join(tmpdir(), 'sw-history-load-keywords-'));
const store = openStore(join(dir, 't.sqlite'));
after(() => { closeStore(store); rmSync(dir, { recursive: true, force: true }); });

const { notice } = createDshTurnRecovery();
const HEAD = `${LOAD_PAGE_NOTICE} ${notice}`;
// The two sentences of the section, as the contract words them.
const HEADER = 'Topics settled in earlier sessions. When the work needs what one settled and nothing loaded here shows it, pass the topic to history_grep as `topic`, '
  + 'or a line ending in / (a folder of more topics) to history_topics as `folder`.';
const UNLISTED = 'Topics settled in earlier sessions could not be listed here this time. When the work needs what one settled and nothing loaded here shows it, '
  + 'find the topic with history_topics by `query` and pass it to history_grep as `topic`.';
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

const table = (...titles) => titles.map(title => ({ topic: title, literals: ['2.36'] }));
const groupsOf = page => page.split('\n\n');
// A grouping that is asked and answers nothing to group, and the pages it was asked for.
const askedGrouping = (answer = () => [[]]) => {
  const asked = [];
  return { asked, group: (topics) => { asked.push(topics.map(({ position }) => position)); return answer(topics); } };
};
const failing = () => askedGrouping(() => { throw new Error('the grouping fails'); });
const pageOver = (logs, lineage, keywords, extra = {}) => buildLoadPage({
  store, lineage, dialogueSource: sourceOf(logs).dialogueSource, dialogueProjection, notice, keywords, ...extra,
});

// Titles that cost a thousand characters each: a root page holds two of them beside the rest folder and not three.
const WIDE = 1000;
const wide = n => Array.from({ length: n }, (_, i) => `marker_${i} ${'x'.repeat(WIDE - `marker_${i} `.length)}`);
// More titles than the root page holds whole, that the real grouping folds.
const THEMES = ['cache warmup', 'handoff keywords', 'wallet reminder', 'inner seal', 'load page'];
const FACETS = ['budget settled', 'figure measured', 'rule adopted', 'option rejected', 'limit chosen', 'name coined', 'order fixed', 'check added', 'bug found', 'fix landed'];
const MANY = Array.from({ length: 90 }, (_, i) => `${THEMES[i % 5]} ${FACETS[(i * 7 + Math.floor(i / 5)) % 10]} for ${['alpha', 'beta', 'gamma', 'delta', 'omega', 'sigma'][i % 6]} ${['zero', 'one', 'two', 'three'][i % 4]}`);

// S1 holds a block (rows 1 to 4) and a row of no block (5); S2 a block; S3, a member nothing was discussed in, holds nothing the notes know.
const LOGS = {
  'kw-a': sessionLog([
    systemMessage(),                                                          // 0
    userMessage({ text: 'ask A' }),                                           // 1  block
    assistantMessage({ text: 'the baseline is 2.36 today' }),                 // 2
    assistantMessage({ text: 'continuing' }),                                 // 3
    assistantMessage({ text: 'the block ends' }),                             // 4
    assistantMessage({ text: 'loose 9417.58 outside any block' }),            // 5
    assistantMessage({ text: 'nothing here' }),                               // 6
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
record(LOGS['kw-b'], 'kw-b', 1, { u: 'ask B', note: 'plain', end: 1 });
record(LOGS['kw-c'], 'kw-c', 1, { u: 'ask C', note: 'plain', end: 2 });
const LINEAGE = [member('kw-a', 1), member('kw-b', 2)];

test('the section sits after the sentences of the page and before its notes, in a group of its own: the description, then the titles of the table in the order stored, and no literal, range or count', async () => {
  const page = await pageOver(LOGS, LINEAGE, table('zeta figures', 'alpha idea'));

  assert.deepEqual(groupsOf(page).slice(0, 3), [HEAD, [HEADER, 'zeta figures', 'alpha idea'].join('\n'), 'S1  kw-a']);
  assert.equal(page.includes('2.36'), false, 'the literals of a topic are not printed');
  assert.equal(page.includes('older topics not shown'), false);
});

test('a title is printed whole with its white space as one space, the long one too, and the stored text is left as it is', async () => {
  // Past the cap of a log row, within the capacity of the root page.
  const long = `${'word '.repeat(300)}end`;
  const stored = [{ topic: '  a \n  b\t c ', literals: ['2.36'] }, { topic: long, literals: ['2.36'] }];
  const page = await pageOver(LOGS, [member('kw-a')], stored);
  const lines = groupsOf(page)[1].split('\n').slice(1);

  assert.deepEqual(lines, ['a b c', long]);
  assert.equal(stored[0].topic, '  a \n  b\t c ');
});

test('a topic the page shows already is listed all the same: a topic whose literal sits in a block the notes print, and one whose literal sits in a row of no block they print', async () => {
  const shown = sessionLog([
    systemMessage(),                                                          // 0
    userMessage({ text: 'ask shown' }),                                       // 1  block
    assistantMessage({ text: 'the ON-PAGE figure' }),                         // 2
    userMessage({ text: 'a loose LOOSE-ASK ask' }),                           // 3  no block
  ]);
  record(shown, 'kw-shown', 1, { u: 'ask shown', note: 'the note holds NOTE-ON-PAGE', end: 2 });
  record(shown, 'kw-shown', 3, { u: 'a loose LOOSE-ASK ask' });
  const keywords = [
    { topic: 'in a block', literals: ['ON-PAGE'] }, { topic: 'in a note', literals: ['NOTE-ON-PAGE'] }, { topic: 'in a row', literals: ['LOOSE-ASK'] },
  ];
  const page = await pageOver({ ...LOGS, 'kw-shown': shown }, [member('kw-shown', 1)], keywords);

  assert.deepEqual(groupsOf(page)[1].split('\n'), [HEADER, 'in a block', 'in a note', 'in a row']);
  assert.ok(page.includes('ask shown') && page.includes('the note holds NOTE-ON-PAGE'), 'the block is on the page, and the topic is printed beside it');
});

test('an empty table has no section and the page is the page without keywords, and the grouping is never asked', async () => {
  const lineage = [member('kw-a', 1), member('kw-c', 2), member('kw-nothing', 3)];
  const none = await buildLoadPage({ store, lineage, dialogueSource: sourceOf(LOGS).dialogueSource, dialogueProjection, notice });
  const grouping = askedGrouping();
  const emptyPage = await pageOver(LOGS, lineage, [], { group: grouping.group });

  assert.equal(emptyPage, none);
  assert.equal(groupsOf(none).some(group => group.startsWith('Topics settled')), false);
  assert.deepEqual(grouping.asked, []);
});

test('a table whose titles stand whole in the root page prints them as they are and asks the grouping nothing', async () => {
  const grouping = askedGrouping();
  const page = await pageOver(LOGS, LINEAGE, table('first', 'second', 'third'), { group: grouping.group });

  assert.deepEqual(groupsOf(page)[1].split('\n'), [HEADER, 'first', 'second', 'third']);
  assert.deepEqual(grouping.asked, []);
});

test('a table over the root page is the root page of the directory: the grouping asked once over the whole table, a folder printed as its handle, and each direct title as it is', async () => {
  const grouping = askedGrouping(topics => [[{ name: 'fold', members: [topics[0].position, topics[1].position], q: [[1, 2], [1, 2]] }]]);
  const titles = wide(5);
  const page = await pageOver(LOGS, LINEAGE, table(...titles), { group: grouping.group });
  const lines = groupsOf(page)[1].split('\n');

  assert.deepEqual(grouping.asked, [[0, 1, 2, 3, 4]]);
  assert.equal(lines[0], HEADER);
  assert.ok(lines.length > 2 && lines.every((line, i) => i === 0 || titles.includes(line) || /\/$/.test(line)), lines.map(line => line.slice(0, 30)).join('|'));
  assert.ok(lines.some(line => line === 'fold/' || line === '(others)/'), 'a folder is a handle that ends in /');
});

test('two loads of one table that differ in the next task alone print different direct titles when the page holds some of them and not all', async () => {
  const titles = wide(5);
  const direct = async (nextTask) => {
    const page = await pageOver(LOGS, LINEAGE, table(...titles), { group: () => [[]], nextTask });
    return groupsOf(page)[1].split('\n').slice(1).filter(line => titles.includes(line));
  };

  assert.deepEqual(await direct(null), [titles[3], titles[4]], 'the newest, with no task to prefer');
  assert.deepEqual(await direct('work on marker_0'), [titles[0], titles[4]], 'the one the task names, and the newest beside it');
  assert.deepEqual(await direct('work on marker_1'), [titles[1], titles[4]]);
});

test('the layout of one table and one task is the same to the byte on every load', async () => {
  const first = await pageOver(LOGS, LINEAGE, table(...MANY), { nextTask: 'wallet reminder budget' });
  const second = await pageOver(LOGS, LINEAGE, table(...MANY), { nextTask: 'wallet reminder budget' });

  assert.equal(first, second);
  assert.ok(groupsOf(first)[1].split('\n').some(line => line.endsWith('/')), 'the real grouping folds a table this size');
});

test('a load scans neither the logs nor the notes for a literal: a member only the scan would open is not read, with a table or without', async () => {
  const lineage = [member('kw-a', 1), member('kw-c', 2), member('kw-nothing', 3)];
  const withNone = sourceOf(LOGS);
  await buildLoadPage({ store, lineage, dialogueSource: withNone.dialogueSource, dialogueProjection, notice });
  const withTable = sourceOf(LOGS);
  const page = await buildLoadPage({
    store, lineage, dialogueSource: withTable.dialogueSource, dialogueProjection, notice, keywords: [{ topic: 'figure', literals: ['2.36', 'never-written'] }],
  });

  assert.equal(groupsOf(page)[1], [HEADER, 'figure'].join('\n'), 'the table is read, as it was');
  assert.equal(withTable.asked.includes('kw-nothing'), false, 'no literal is looked for in a Source the notes never read');
  assert.deepEqual([...withTable.asked].sort(), [...withNone.asked].sort(), 'the reads are the notes\' alone');
});

test('a grouping that fails replaces the section alone by its one sentence: the titles and the notes of the page are the page without keywords', async () => {
  const none = await buildLoadPage({ store, lineage: LINEAGE, dialogueSource: sourceOf(LOGS).dialogueSource, dialogueProjection, notice });
  const grouping = failing();
  const page = await pageOver(LOGS, LINEAGE, table(...wide(5)), { group: grouping.group });

  assert.deepEqual(grouping.asked, [[0, 1, 2, 3, 4]], 'the grouping was asked and failed');
  assert.deepEqual(groupsOf(page), [groupsOf(none)[0], UNLISTED, ...groupsOf(none).slice(1)]);
  assert.ok(page.includes('ask A') && page.includes('the note holds NOTE-ONLY-FIG'), 'the notes are the notes');
});

test('the sentence of an unlisted section is the boundary of the directory alone: a Store read that fails is no section sentence, and a delivered payload whose grouping fails still carries its page', async () => {
  const unreadable = Object.assign(Object.create(store), { listTurnNotes: () => { throw new Error('store unavailable'); } });
  await assert.rejects(() => buildLoadPage({
    store: unreadable, lineage: LINEAGE, dialogueSource: sourceOf(LOGS).dialogueSource, dialogueProjection, notice, keywords: table('first'),
  }), { message: 'store unavailable' });

  const delivered = Object.assign(Object.create(store), {
    findLatestDeliveryInSession: () => ({ handoffId: 1 }), findParentDelivery: () => null,
    getHandoff: () => ({ handoffId: 1, projectId: 'p', sessionId: 'kw-a', transcriptPath: 'kw-a', createdAt: Number.MAX_SAFE_INTEGER }),
  });
  const grouping = failing();
  const loaded = await loadedHandoffPayload({ found: true, handoff_id: 1, keywords: table(...wide(5)), next_task: 'do the work' }, {
    store: delivered, historyNotesBuilder: args => buildLoadPage({ ...args, group: grouping.group }),
    dialogueSource: sourceOf(LOGS).dialogueSource, dialogueProjection, notice,
  });

  assert.equal('history_notes_error' in loaded, false, 'the page is built');
  assert.deepEqual(groupsOf(loaded.history_notes).slice(0, 2), [HEAD, UNLISTED]);
  assert.ok(loaded.history_notes.includes('ask A'));
  assert.equal(grouping.asked.length, 1);
});

test('the selection the monitor panel lists the blocks of asks for no directory: it takes no table, asks no grouping and reads no Source the notes do not', async () => {
  const reads = sourceOf(LOGS);
  const grouping = askedGrouping();
  const page = await selectLoadPage({
    store, lineage: [member('kw-a', 1), member('kw-c', 2), member('kw-nothing', 3)], dialogueSource: reads.dialogueSource, dialogueProjection, group: grouping.group,
  });

  assert.equal(page.keywords, null);
  assert.deepEqual(grouping.asked, []);
  assert.deepEqual([...new Set(reads.asked)].sort(), ['kw-a', 'kw-c']);
  assert.deepEqual(newestMemberBlocks(page), []);
});

test('the delivered payload prints the directory its core carries, hands the builder the table and the next task, and carries neither anywhere else', async () => {
  const delivered = Object.assign(Object.create(store), {
    findLatestDeliveryInSession: () => ({ handoffId: 1 }), findParentDelivery: () => null,
    getHandoff: () => ({ handoffId: 1, projectId: 'p', sessionId: 'kw-a', transcriptPath: 'kw-a', createdAt: Number.MAX_SAFE_INTEGER }),
  });
  const keywords = table('figures', 'a second matter');
  const built = [];
  const loaded = await loadedHandoffPayload({ found: true, handoff_id: 1, keywords, next_task: 'the task of the handoff' }, {
    store: delivered, historyNotesBuilder: (args) => { built.push(args); return buildLoadPage(args); },
    dialogueSource: sourceOf(LOGS).dialogueSource, dialogueProjection, notice,
  });

  assert.deepEqual(groupsOf(loaded.history_notes).slice(0, 2), [HEAD, [HEADER, 'figures', 'a second matter'].join('\n')]);
  assert.deepEqual(built.map(({ keywords: table, nextTask }) => [table, nextTask]), [[keywords, 'the task of the handoff']]);
  assert.equal('keywords' in loaded, false, 'the stored table is no field of the payload');
  assert.equal('next_task' in loaded, false, 'nor is the next task');
  assert.equal(JSON.stringify(loaded).includes('"literals"'), false);
  assert.equal(JSON.stringify(loaded).includes('the task of the handoff'), false);
});

test('a Claude Code page has the section too, a title the model gives to history_grep as a topic: the root page of the directory over the transcript', async () => {
  const transcriptPath = writeTranscript(dir, [
    claudeUser({ uuid: 'kc-u1', text: 'first ask', timestamp: ts(1) }),
    assistantObservation({ uuid: 'kc-a1', parentUuid: 'kc-u1', messageId: 'kc-m1', timestamp: ts(2), blocks: [{ type: 'text', text: 'the figure is 7.77 now' }] }),
  ]);
  const lineage = [{ sessionId: 'sess-kc', sourceLocator: transcriptPath, sourceLabel: transcriptPath, handoffId: 1, window: OPEN_WINDOW }];
  const cc = { store, lineage, dialogueSource: createClaudeCodeDialogueSource(), dialogueProjection: createClaudeCodeDialogueProjection() };
  const page = await buildLoadPage({ ...cc, notice: TURN_NOTICE, keywords: [{ topic: 'figures', literals: ['7.77'] }] });

  const [, section] = groupsOf(page);
  assert.equal(section, [HEADER, 'figures'].join('\n'));
  assert.ok((await grepHistory({ ...cc, literals: ['7.77'] })).includes('the figure is 7.77 now'));
});

test('the real grouping gives the root page folders whose handles end in / and each other line is a title of the table', async () => {
  const grouping = { calls: 0, group(topics) { grouping.calls += 1; return groupTopics(topics); } };
  const page = await pageOver(LOGS, LINEAGE, table(...MANY), { group: grouping.group });
  const lines = groupsOf(page)[1].split('\n').slice(1);

  assert.equal(grouping.calls, 1);
  assert.ok(lines.some(line => line.endsWith('/')));
  for (const line of lines) assert.ok(line.endsWith('/') || MANY.includes(line), line);
});
