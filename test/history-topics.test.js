// test/history-topics.test.js — `history_topics` (`CONTEXT.md` Topic Directory, Folder): a folder of the load page opened by its handle, and the whole table searched by words. The service runs over a real Store and
// a handoff the Store delivered, so the table and the next task it reads are the delivered row's, exactly as the load page reads them.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { openStore, closeStore } from '../lib/store.js';
import { bootTestServer } from './helpers/server-boot.js';
import { assistantObservation, chain, ts, userMessage, writeTranscript } from './helpers/transcript-fixtures.js';
import { createTurnReadService } from '../lib/turn-read-service.js';
import { buildLoadPage } from '../lib/history-notes.js';
import { forLoadedHandoff, fromHandoff } from '../lib/lineage.js';
import { createClaudeCodeDialogueSource } from '../lib/harness/claude-code/dialogue-source.js';
import { createClaudeCodeDialogueProjection } from '../lib/harness/claude-code/history-turn-rules.js';
import { HISTORY_TOPICS_RESULTS } from '../lib/constants.js';
import { HISTORY_QUERY_LITERALS } from '../lib/turn-history-budget.js';
import {
  HISTORY_UNREADABLE_MESSAGE, NO_HANDOFF_MESSAGE, topicNotFoundMessage,
} from '../lib/turn-tool-recovery.js';

// The sentences of the contract, written out so a drift of the exports is no change of the tests.
const EXCLUSIVE = 'Pass either folder or query, exactly one.';
const QUERY_SHAPE = `query takes 1 to ${HISTORY_QUERY_LITERALS} words or phrases, none blank, each short enough to print whole on one row.`;
const UNLISTED = 'The folders could not be listed this time; history_topics finds topics by query.';
const NO_TOPIC = 'No topic holds these words.';
const MORE = 'More topics match; more of the words they hold rank them.';
const notAFolder = folder => `${folder} is not a folder of this load; folders are the lines ending in / that the load page and history_topics print.`;

const dir = mkdtempSync(join(tmpdir(), 'sw-history-topics-'));
const store = openStore(join(dir, 't.sqlite'));
const transcriptPath = writeTranscript(dir, chain([
  userMessage({ uuid: 'u-1', text: 'a settled figure 2.36 asked', timestamp: ts(1) }),
  assistantObservation({ uuid: 'a-1', messageId: 'm-1', timestamp: ts(2), blocks: [{ type: 'text', text: 'a settled figure 9417.58 answered' }] }),
]));
after(() => { closeStore(store); rmSync(dir, { recursive: true, force: true }); });

let worlds = 0;
// A handoff the Store delivers into a session of its own, the table and the task as given, and the service that reads it; `group` is the grouping the service is given.
function world(keywords, { nextTask = null, group } = {}) {
  worlds += 1;
  const token = `tok-topics-${worlds}`;
  const session = `sid-topics-${worlds}`;
  store.insertHandoff({
    sessionId: `topics-src-${worlds}`, segment: 0, loadToken: token, createdAt: Date.now(), pathsToKeep: '[]', summary: 'topics test summary', summaryTokens: 1,
    projectId: 'proj-topics', transcriptPath, keywords: keywords === null ? null : JSON.stringify(keywords), nextTask,
  });
  const delivered = store.deliverHandoffByToken(token, { sessionId: session, loaderVersion: 'test', consumerSegment: 0 });
  assert.equal(delivered.claimResult, 'primary');
  const reads = createTurnReadService({
    store: () => store, sessionId: () => session,
    dialogueSource: createClaudeCodeDialogueSource(), dialogueProjection: createClaudeCodeDialogueProjection(), ...(group ? { group } : {}),
  });
  return { token, session, reads };
}

// A chain of two handoffs the Store delivers, as a lineage of a real session shapes: the ancestor is delivered to `mid`, which prepares the head, and `reader` loads the head. The lineage `reader` reads has both, the ancestor first,
// and each row holds the table and the task it was given.
let chains = 0;
function chainWorld({ ancestor, head, group }) {
  chains += 1;
  const mid = `sid-chain-mid-${chains}`;
  const reader = `sid-chain-reader-${chains}`;
  const base = { segment: 0, pathsToKeep: '[]', summary: 'chain summary', summaryTokens: 1, projectId: `proj-chain-${chains}`, transcriptPath };
  const now = Date.now();
  const first = store.insertHandoff({
    ...base, sessionId: `chain-src-${chains}`, loadToken: `tok-chain-a-${chains}`, createdAt: now - 3000, keywords: JSON.stringify(ancestor.keywords), nextTask: ancestor.nextTask,
  });
  store.insertHandoffLoad({ handoffId: first.handoffId, sessionId: mid, loadedAt: now - 2000, claimResult: 'primary' });
  store.insertHandoff({ ...base, sessionId: mid, loadToken: `tok-chain-b-${chains}`, createdAt: now - 1000, keywords: JSON.stringify(head.keywords), nextTask: head.nextTask });
  assert.equal(store.deliverHandoffByToken(`tok-chain-b-${chains}`, { sessionId: reader, loaderVersion: 'test', consumerSegment: 0 }).claimResult, 'primary');
  const reads = createTurnReadService({
    store: () => store, sessionId: () => reader, dialogueSource: createClaudeCodeDialogueSource(), dialogueProjection: createClaudeCodeDialogueProjection(), ...(group ? { group } : {}),
  });
  return { reads, lineage: forLoadedHandoff({ store, sessionId: reader }) };
}

const entries = (...rows) => rows.map(([topic, ...literals]) => ({ topic, literals }));
const linesOf = text => text.split('\n');
const askedGrouping = (answer) => {
  const asked = [];
  return { asked, group: (topics) => { asked.push(topics.map(({ position }) => position)); return answer(topics); } };
};
const permutations = list => (list.length < 2 ? [list] : list.flatMap((item, i) => permutations([...list.slice(0, i), ...list.slice(i + 1)]).map(rest => [item, ...rest])));

// More titles than a root page holds, that the real grouping folds, each with the literal `lit-<i>` which the transcript does not hold.
const THEMES = ['cache warmup', 'handoff keywords', 'wallet reminder', 'inner seal', 'load page'];
const FACETS = ['budget settled', 'figure measured', 'rule adopted', 'option rejected', 'limit chosen', 'name coined', 'order fixed', 'check added', 'bug found', 'fix landed'];
const MANY = Array.from({ length: 90 }, (_, i) => `${THEMES[i % 5]} ${FACETS[(i * 7 + Math.floor(i / 5)) % 10]} for ${['alpha', 'beta', 'gamma', 'delta', 'omega', 'sigma'][i % 6]} ${['zero', 'one', 'two', 'three'][i % 4]}`);
const MANY_TABLE = MANY.map((title, i) => ({ topic: title, literals: [`lit-${i}`] }));

// The whole tree under `root` rows as `history_topics` opens it: every folder of a page opened by its handle, the folders of that page in turn. The titles met, each a row, and the deepest the walk went.
async function walk(reads, rootLines) {
  const titles = [];
  let deepest = 0;
  const open = async (lines, depth) => {
    deepest = Math.max(deepest, depth);
    for (const line of lines) {
      if (!line.endsWith('/')) { titles.push(line); continue; }
      await open(linesOf(await reads.historyTopics({ folder: line })), depth + 1);
    }
  };
  await open(rootLines, 0);
  return { titles, deepest };
}

// ── the folder ─────────────────────────────────────────────────────────────────────

// The root page of a table, as the load page prints it: the lines after its description.
const rootOf = async (keywords, options = {}) => {
  const { reads, token, session } = world(keywords, options);
  const row = store.getHandoffByToken(token);
  const page = await buildLoadPage({
    store, lineage: fromHandoff({ store, handoffId: row.handoffId }), dialogueSource: createClaudeCodeDialogueSource(),
    dialogueProjection: createClaudeCodeDialogueProjection(), notice: 'notice', keywords, nextTask: options.nextTask ?? null, ...(options.group ? { group: options.group } : {}),
  });
  const section = page.split('\n\n').find(group => group.startsWith('Topics settled in earlier sessions'));
  return { reads, session, root: linesOf(section).slice(1) };
};

test('every folder of the root page opens to its page, and opening every folder of every page meets each topic of the table exactly once', async () => {
  const { reads, root } = await rootOf(MANY_TABLE);
  const folders = root.filter(line => line.endsWith('/'));
  assert.ok(folders.length > 0, 'the real grouping folds a table this size');
  const { titles } = await walk(reads, root);

  assert.deepEqual([...titles].sort(), [...MANY].sort());
});

test('a folder opens to the rows of its page: the titles it holds and the handles of its own folders, and nothing else', async () => {
  const { reads, root } = await rootOf(MANY_TABLE);
  const [folder] = root.filter(line => line.endsWith('/'));
  const page = await reads.historyTopics({ folder });

  assert.ok(page.length > 0);
  for (const line of linesOf(page)) assert.ok(line.endsWith('/') ? line.startsWith(folder) : MANY.includes(line), line);
  assert.equal(page.includes('Topics settled'), false, 'a page carries no description line');
});

test('a handle with its trailing / left out opens the same page, and any other spelling of it is no folder', async () => {
  const { reads, root } = await rootOf(MANY_TABLE);
  const [folder] = root.filter(line => line.endsWith('/'));
  assert.equal(await reads.historyTopics({ folder: folder.slice(0, -1) }), await reads.historyTopics({ folder }));
  assert.notEqual(folder.toUpperCase(), folder);
  for (const wrong of [`${folder}nope/`, `x${folder}`, folder.toUpperCase(), '', '/', `${folder} `]) {
    await assert.rejects(() => reads.historyTopics({ folder: wrong }), { message: notAFolder(wrong) }, JSON.stringify(wrong));
  }
});

test('a folder that holds folders of its own opens to them and they open in turn, down to titles alone, each topic of the table met once', async () => {
  const wide = n => Array.from({ length: n }, (_, i) => ({ topic: `marker_${i} ${'x'.repeat(1000)}`, literals: [`lit-${i}`] }));
  // A grouping that folds the first half of every page of four or more, and names the fold after how many it holds.
  const halves = topics => (topics.length < 4 ? [[]] : [[{
    name: `half${topics.length / 2 | 0}`, members: topics.slice(0, topics.length / 2 | 0).map(({ position }) => position), q: topics.slice(0, topics.length / 2 | 0).map(() => [1, 1]),
  }]]);
  const { reads, root } = await rootOf(wide(12), { group: halves });
  const { titles, deepest } = await walk(reads, root);

  assert.ok(deepest >= 2, `a folder of a folder is reached (deepest ${deepest})`);
  assert.deepEqual([...titles].sort(), wide(12).map(({ topic }) => topic).sort());
});

test('a folder that is no folder of this load, whatever it is, is the sentence of facts for it, and not the unreadable one', async () => {
  const { reads } = world(entries(['one', 'a'], ['two', 'b']));
  for (const folder of ['one', 'one/', 'nope/', '(others)/']) {
    await assert.rejects(() => reads.historyTopics({ folder }), { message: notAFolder(folder) }, folder);
  }
});

test('a table that is empty or absent has no folder to open: the same sentence, and a query finds nothing', async () => {
  for (const keywords of [[], null]) {
    const { reads } = world(keywords);
    await assert.rejects(() => reads.historyTopics({ folder: 'any/' }), { message: notAFolder('any/') });
    assert.equal(await reads.historyTopics({ query: 'any' }), NO_TOPIC);
    await assert.rejects(() => reads.historyGrep({ topic: 'any' }), { message: topicNotFoundMessage({ topic: 'any' }) });
  }
});

test('the handles of one table are laid out by its next task: two tasks give the root page different direct titles, and a handle of either opens in its own load', async () => {
  const wide = Array.from({ length: 5 }, (_, i) => ({ topic: `marker_${i} ${'x'.repeat(990)}`, literals: [`lit-${i}`] }));
  const fold = () => [[]];
  const first = await rootOf(wide, { nextTask: 'work on marker_0', group: fold });
  const second = await rootOf(wide, { nextTask: 'work on marker_1', group: fold });

  assert.ok(first.root.includes(wide[0].topic) && !first.root.includes(wide[1].topic));
  assert.ok(second.root.includes(wide[1].topic) && !second.root.includes(wide[0].topic));
  assert.deepEqual(linesOf(await first.reads.historyTopics({ folder: '(others)/' })), [1, 2, 3].map(i => wide[i].topic));
  assert.deepEqual(linesOf(await second.reads.historyTopics({ folder: '(others)/' })), [0, 2, 3].map(i => wide[i].topic));
});

// ── the error boundary of the folders ──────────────────────────────────────────────

test('a grouping that fails is the sentence for folders that could not be listed, on the folder alone: a query and a topic of history_grep are answered as they are', async () => {
  const failing = askedGrouping(() => { throw new Error('the grouping fails'); });
  const table = Array.from({ length: 5 }, (_, i) => ({ topic: `marker_${i} ${'x'.repeat(1000)}`, literals: ['2.36'] }));
  const { reads } = world(table, { group: failing.group });

  await assert.rejects(() => reads.historyTopics({ folder: '(others)/' }), { message: UNLISTED });
  assert.ok(failing.asked.length > 0, 'the grouping was asked');
  assert.match(linesOf(await reads.historyTopics({ query: 'marker_3' }))[0], /^marker_3 x+$/);
  assert.ok((await reads.historyGrep({ topic: table[0].topic })).includes('a settled figure 2.36 asked'));
});

test('a real read that fails is the unreadable sentence still, not the sentence of the folders: the table\'s row cannot be read', async () => {
  const { reads } = world(entries(['one', 'a']));
  const read = store.getHandoff.bind(store);
  let calls = 0;
  store.getHandoff = (...args) => {
    if (++calls > 1) throw new Error('database is locked');
    return read(...args);
  };
  try {
    await assert.rejects(() => reads.historyTopics({ folder: 'any/' }), { message: HISTORY_UNREADABLE_MESSAGE });
    assert.ok(calls > 1);
  } finally {
    delete store.getHandoff;
  }
});

test('a session that loaded nothing is told so, whatever it asked', async () => {
  const lonely = createTurnReadService({
    store: () => store, sessionId: () => 'sid-topics-lonely', dialogueSource: createClaudeCodeDialogueSource(), dialogueProjection: createClaudeCodeDialogueProjection(),
  });
  await assert.rejects(() => lonely.historyTopics({ query: 'any' }), { message: NO_HANDOFF_MESSAGE });
  await assert.rejects(() => lonely.historyTopics({ folder: 'any/' }), { message: NO_HANDOFF_MESSAGE });
});

// ── the arguments ──────────────────────────────────────────────────────────────────

test('folder and query given together, or neither, are the one sentence, before any read', async () => {
  const { reads } = world(entries(['one', 'a']));
  for (const args of [{}, { folder: 'x/', query: 'one' }, { folder: 'x/', query: null }, { query: 'one', folder: null }, undefined]) {
    await assert.rejects(() => reads.historyTopics(args), { message: EXCLUSIVE }, JSON.stringify(args));
  }
});

test('a query that is no query is the sentence for its shape: none, blank, an empty list, too many words, one too long for a row', async () => {
  const { reads } = world(entries(['one', 'a']));
  const many = Array.from({ length: HISTORY_QUERY_LITERALS + 1 }, (_, i) => `word${i}`);
  for (const query of [null, '', '   ', [], [''], ['one', ' '], many, 'x'.repeat(5000), [1], {}]) {
    await assert.rejects(() => reads.historyTopics({ query }), { message: QUERY_SHAPE }, JSON.stringify(query)?.slice(0, 40));
  }
  assert.ok(!QUERY_SHAPE.includes('"'));
});

// ── the query ──────────────────────────────────────────────────────────────────────

test('a query finds a topic by the words of its title and by those of its literals, and prints the titles, one on a line', async () => {
  const { reads } = world(entries(['wallet reminder budget', 'LIT-ONE'], ['cache warmup rule', 'the wallet literal', 'second'], ['unrelated matter', 'nothing']));

  assert.equal(await reads.historyTopics({ query: 'reminder' }), 'wallet reminder budget');
  assert.equal(await reads.historyTopics({ query: ['lit-one'] }), 'wallet reminder budget', 'a literal, case folded');
  assert.deepEqual(linesOf(await reads.historyTopics({ query: 'wallet' })).sort(), ['cache warmup rule', 'wallet reminder budget']);
  assert.equal(await reads.historyTopics({ query: 'absent' }), NO_TOPIC);
});

test('a query that remembers only the number in a literal finds the topic, and a title is found by the same rule in a table of one topic', async () => {
  const { reads } = world(entries(['the figures', '2.36', '9417.58'], ['another matter', 'plain words']));
  for (const query of ['9417', '58', '9417.58', ['2.36'], '2']) {
    assert.equal(await reads.historyTopics({ query }), 'the figures', JSON.stringify(query));
  }

  const single = world(entries(['only matter', 'lit']));
  assert.equal(await single.reads.historyTopics({ query: 'only matter' }), 'only matter');
  assert.equal(await single.reads.historyTopics({ query: 'matter' }), 'only matter');
});

test('the words of a Han title are found by its characters in pairs and by its words', async () => {
  const { reads } = world(entries(['日志解析的结果', 'lit'], ['缓存预算', 'lit']));
  assert.equal(await reads.historyTopics({ query: '志解' }), '日志解析的结果');
  assert.equal(await reads.historyTopics({ query: '解析' }), '日志解析的结果');
  assert.equal(await reads.historyTopics({ query: '预算' }), '缓存预算');
});

test('topics that rank the same are listed newest first', async () => {
  const { reads } = world(entries(['red apple', 'x'], ['red pear', 'x'], ['red plum', 'x']));
  assert.deepEqual(linesOf(await reads.historyTopics({ query: 'red' })), ['red plum', 'red pear', 'red apple']);
});

test('a word one span of a title gives twice, as a word and as a pair of characters, counts once: it is the ranking that shows it', async () => {
  // Counted once, `交接 日志 交接` leads `日志 缓存` for 日志: a word that twice-counting would give the other title.
  const { reads } = world(entries(['日志 缓存', 'x'], ['交接 日志 交接', 'x'], ['交接', 'x']));
  assert.deepEqual(linesOf(await reads.historyTopics({ query: '日志' })), ['交接 日志 交接', '日志 缓存']);
});

test('the order of the words of a query and their repetition do not change the answer', async () => {
  const { reads } = world(entries(['wallet reminder budget', 'a'], ['reminder of the wallet', 'b'], ['budget only', 'c'], ['wallet alone', 'd'], ['cache', 'e']));
  const base = await reads.historyTopics({ query: ['wallet', 'budget'] });

  assert.equal(base, await reads.historyTopics({ query: ['budget', 'wallet'] }));
  assert.equal(base, await reads.historyTopics({ query: ['wallet', 'budget', 'WALLET', 'budget'] }));
  assert.equal(base, await reads.historyTopics({ query: ['wallet budget'] }));
  assert.equal(base, await reads.historyTopics({ query: 'budget wallet budget' }));
  assert.ok(linesOf(base).length >= 3);
});

test('a word a query repeats weighs no more for it: the terms of the words are a set, within a word, across words and across the items of the list', async () => {
  const { reads } = world(entries(['alpha x', 'a'], ['beta y', 'b'], ['gamma z', 'c']));
  const once = await reads.historyTopics({ query: 'alpha beta' });

  assert.deepEqual(linesOf(once), ['beta y', 'alpha x'], 'the scores are equal, the newer first');
  assert.equal(await reads.historyTopics({ query: 'alpha alpha beta' }), once);
  assert.equal(await reads.historyTopics({ query: ['alpha beta', 'alpha'] }), once);
});

test('the words of a query in any order give one answer, also where topics score the same from the same contributions added in another order: three words, every order, as a list and as one string', async () => {
  // The first two topics are one length and hold `cache` and `wallet` three times and once, the other way about, so their scores are the same numbers; the third holds `budget` alone.
  const { reads } = world(entries(
    ['Cache warmup', 'wallet cache cache budget'], ['Wallet reminder', 'wallet wallet cache budget'], ['Budget detail detail detail detail detail detail', 'budget'],
  ));
  const expected = ['Wallet reminder', 'Cache warmup', 'Budget detail detail detail detail detail detail'];

  for (const words of permutations(['cache', 'wallet', 'budget'])) {
    assert.deepEqual(linesOf(await reads.historyTopics({ query: words })), expected, `${words.join(' ')} as a list`);
    assert.deepEqual(linesOf(await reads.historyTopics({ query: words.join(' ') })), expected, `${words.join(' ')} as a string`);
  }
});

test('four words in each of their orders: two topics that score the same stand newer first whatever the order, among terms of one weight, in the order the terms came in and in the order of their text', async () => {
  // Each pair of topics holds the same four counts in another order, in topics of one length, so the contributions are the same four numbers.
  const fixtures = [
    { table: entries(['x1', 'aa aa aa bb cc cc dd'], ['y1', 'aa bb bb bb cc dd dd'], ['z1', 'ee']), expected: ['y1', 'x1'] },
    // The numbers added in the order of the terms' text (`aa`, `bb`, `cc`, `dd`) differ in the last digit between the two topics, and the older one is the larger.
    { table: entries(['y1', 'aa bb cc cc cc dd dd'], ['x1', 'aa bb cc cc dd dd dd'], ['z1', 'ee']), expected: ['x1', 'y1'] },
  ];
  for (const { table, expected } of fixtures) {
    const { reads } = world(table);
    for (const words of permutations(['aa', 'bb', 'cc', 'dd'])) {
      assert.deepEqual(linesOf(await reads.historyTopics({ query: words })), expected, words.join(' '));
    }
  }
});

test('a title weighs no more than a literal: the word of a title and the word of a literal, the topics otherwise alike, are the same score and the newer is first', async () => {
  const { reads } = world(entries(['alpha', 'filler'], ['beta', 'alpha']));
  assert.deepEqual(linesOf(await reads.historyTopics({ query: 'alpha' })), ['beta', 'alpha']);
});

test('a pair of Han characters is made within a run of them and not across the end of a field or across a mark or a space: only the run holds the pair that straddles two of its words', async () => {
  const { reads } = world(entries(['日志', '解析'], ['日志，解析', 'x'], ['日志 解析', 'y'], ['日志解析', 'z']));
  assert.equal(await reads.historyTopics({ query: '志解' }), '日志解析');
});

test('the same word at the same place of two fields of a topic counts in each: the topic that holds it in its title and in a literal leads one that holds it once, though the newer', async () => {
  // Each field is its own text, so the `alpha` that begins the title and the `alpha` that is the literal are two terms of the first topic and the one term of the second, which is newer.
  const { reads } = world(entries(['alpha one', 'alpha', 'coal iron tin'], ['alpha two', 'coal iron tin']));
  assert.deepEqual(linesOf(await reads.historyTopics({ query: 'alpha' })), ['alpha one', 'alpha two']);
});

test('a word said twice in one field counts twice, where one span counts once: the topic that says it twice leads one that says it once and is a word shorter, though the newer', async () => {
  const { reads } = world(entries(['alpha alpha', 'coal iron tin'], ['alpha beta', 'coal iron']));
  assert.deepEqual(linesOf(await reads.historyTopics({ query: 'alpha' })), ['alpha alpha', 'alpha beta']);
});

test('a title with more of the words and fewer others leads, and a rarer word weighs more than a common one', async () => {
  const { reads } = world(entries(['common rare', 'x'], ['common alone', 'x'], ['common again here', 'x'], ['common once more', 'x']));
  assert.equal(linesOf(await reads.historyTopics({ query: ['common', 'rare'] }))[0], 'common rare');
});

test('a topic that says a word more often, and one that says it in fewer words, ranks above an otherwise equal one that is newer', async () => {
  const { reads } = world(entries(['alpha alpha', 'x'], ['alpha beta', 'y']));
  assert.deepEqual(linesOf(await reads.historyTopics({ query: 'alpha' })), ['alpha alpha', 'alpha beta'], 'the word twice, the length alike');

  const short = world(entries(['alpha', 'x'], ['alpha with a good many other words in the title', 'y']));
  assert.deepEqual(linesOf(await short.reads.historyTopics({ query: 'alpha' })), ['alpha', 'alpha with a good many other words in the title'], 'the word once, in fewer words');
});

test('the repeats of a word saturate and the length of a topic weighs in part: two words, the one topic says the second four times in six words, the newer says it twice in four, and the older leads', async () => {
  const { reads } = world(entries(['old', 'aa bb bb bb bb'], ['new', 'aa bb bb']));
  assert.deepEqual(linesOf(await reads.historyTopics({ query: 'aa bb' })), ['old', 'new']);
});

test('a query lists at most the cap of titles and says so when more match, and exactly at the cap it says nothing', async () => {
  const over = Array.from({ length: HISTORY_TOPICS_RESULTS + 1 }, (_, i) => [`shared word ${String(i).padStart(3, '0')}`, 'x']);
  const { reads } = world(entries(...over));
  const cut = linesOf(await reads.historyTopics({ query: 'shared' }));
  assert.equal(cut.length, HISTORY_TOPICS_RESULTS + 1);
  assert.equal(cut.at(-1), MORE);
  assert.deepEqual(cut.slice(0, -1), over.slice(1).map(([title]) => title).reverse(), 'the newest first, the oldest not listed');

  const exact = world(entries(...over.slice(1)));
  const all = linesOf(await exact.reads.historyTopics({ query: 'shared' }));
  assert.equal(all.length, HISTORY_TOPICS_RESULTS);
  assert.equal(all.includes(MORE), false);
});

test('a query never asks the grouping, and a title is printed with its white space as one space and whole', async () => {
  const grouping = askedGrouping(() => [[]]);
  const long = `${'word '.repeat(2000)}end`;
  const { reads } = world([{ topic: '  spaced \n  out\t title ', literals: ['x'] }, { topic: long, literals: ['x'] }], { group: grouping.group });

  assert.equal(await reads.historyTopics({ query: 'spaced' }), 'spaced out title');
  assert.equal(await reads.historyTopics({ query: 'end' }), long);
  assert.deepEqual(grouping.asked, []);
});

test('a title the load page prints is a topic history_grep takes whole: the long one and the one with more white space than one space', async () => {
  const long = `${'figure '.repeat(400)}end`;
  const { reads, root } = await rootOf([{ topic: '  a \n  settled\t figure ', literals: ['2.36'] }, { topic: long, literals: ['9417.58'] }]);

  assert.deepEqual(root, ['a settled figure', long]);
  assert.ok((await reads.historyGrep({ topic: root[0] })).includes('a settled figure 2.36 asked'));
  assert.ok((await reads.historyGrep({ topic: root[1] })).includes('a settled figure 9417.58 answered'));
});

test('the real grouping stands behind each handle: a title of a folder is a topic history_grep finds the literals of', async () => {
  const { reads, root } = await rootOf(MANY_TABLE.map((entry, i) => ({ ...entry, literals: i === 0 ? ['2.36'] : entry.literals })));
  const { titles } = await walk(reads, root);
  assert.ok(titles.includes(MANY[0]));
  assert.ok((await reads.historyGrep({ topic: MANY[0] })).includes('a settled figure 2.36 asked'));
});

// ── the row the load reads ─────────────────────────────────────────────────────────

test('a handoff revised as the delivery begins is the row the load page and history_topics read alike: the revised one', async () => {
  const sessionId = 'sid-topics-revised';
  const ctx = await bootTestServer({ sessionId });
  try {
    const token = 'tok-topics-revised';
    const base = { sessionId: 'topics-src-r', segment: 0, loadToken: token, createdAt: Date.now(), pathsToKeep: '[]', summary: 's', summaryTokens: 1, projectId: 'proj-boot', transcriptPath };
    ctx.store.insertHandoff({ ...base, nextTask: 'the first task', keywords: JSON.stringify(entries(['the first topic', 'a settled figure 2.36'])) });
    const revise = () => ctx.store.updateHandoff(token, {
      pathsToKeep: '[]', summary: 's', nextTask: 'the revised task', summaryTokens: 1,
      keywords: JSON.stringify(entries(['the first topic', 'a settled figure 2.36'], ['the revised topic', 'a settled figure 9417.58'])),
    });
    // The revision a concurrent `prepare_handoff` makes lands as the delivery's transaction begins, not before the delivery was called.
    const exec = ctx.store._db.exec.bind(ctx.store._db);
    let revised = 0;
    ctx.store._db.exec = (sql) => {
      if (sql === 'BEGIN IMMEDIATE' && revised === 0) { revised += 1; assert.equal(revise(), true); }
      return exec(sql);
    };
    const loaded = await ctx.request(`/api/handoff/load?load_token=${token}`, {});

    assert.equal(revised, 1, 'the revision was made at the begin of the transaction');
    assert.equal(loaded.found, true);
    const section = loaded.history_notes.split('\n\n').find(group => group.startsWith('Topics settled'));
    assert.deepEqual(linesOf(section).slice(1), ['the first topic', 'the revised topic']);
    assert.equal(await ctx.turnReadService.historyTopics({ query: 'revised' }), 'the revised topic');
    assert.equal('next_task' in loaded || 'keywords' in loaded, false);
  } finally {
    await ctx.teardown();
  }
});

test('the table and the task are those of the lineage\'s head handoff and not of an ancestor: a chain whose ancestor holds a shorter table and another task is read by the head\'s', async () => {
  const wide = Array.from({ length: 5 }, (_, i) => ({ topic: `marker${'abcde'[i]} ${'x'.repeat(990)}`, literals: [i === 4 ? '2.36' : `lit-${i}`] }));
  const { reads, lineage } = chainWorld({
    ancestor: { keywords: wide.slice(0, 4), nextTask: 'work on markera' }, head: { keywords: wide, nextTask: 'work on markerb' }, group: () => [[]],
  });

  assert.equal(lineage.length, 2, 'the session reads a lineage of two handoffs');
  assert.notEqual(lineage[0].handoffId, lineage[1].handoffId);
  assert.equal(await reads.historyTopics({ query: 'markere' }), wide[4].topic, 'a topic only the head\'s table holds');
  assert.ok((await reads.historyGrep({ topic: wide[4].topic })).includes('a settled figure 2.36 asked'), 'and only the head\'s table answers to history_grep');
  assert.deepEqual(linesOf(await reads.historyTopics({ folder: '(others)/' })), [0, 2, 3].map(i => wide[i].topic), 'the page of the head\'s task, not of the ancestor\'s');
});
