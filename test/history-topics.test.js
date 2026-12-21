// Exercise history_topics over a real Store: a folder alone opens the loaded lineage's directory; a query lays out the caller's project, and a folder with it opens that tree.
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
import { loadedHandoffPayload } from '../lib/wire.js';
import { keywordTopicKey } from '../lib/handoff-keywords.js';
import { forLoadedHandoff } from '../lib/lineage.js';
import { _seedTopicRows } from './helpers/handoff-seed.js';
import { createClaudeCodeDialogueSource } from '../lib/harness/claude-code/dialogue-source.js';
import { createClaudeCodeDialogueProjection } from '../lib/harness/claude-code/history-turn-rules.js';
import { HISTORY_QUERY_LITERALS } from '../lib/turn-history-budget.js';
import { TOPIC_PAGE_TOKENS, TOPIC_ROOT_TOKENS } from '../lib/constants.js';
import { topicLine } from '../lib/history-render.js';
import { pageCost } from '../lib/topic-directory.js';
import {
  HISTORY_UNREADABLE_MESSAGE, NO_HANDOFF_MESSAGE, topicNotFoundMessage,
} from '../lib/turn-tool-recovery.js';

// The sentences of the contract, written out so a drift of the exports is no change of the tests.
const EXCLUSIVE = 'Pass topic, query or folder; only folder and query go together.';
const QUERY_SHAPE = `query takes 1 to ${HISTORY_QUERY_LITERALS} words or phrases, none blank, each short enough to print whole on one row.`;
const UNLISTED = 'The folders could not be listed this time; history_topics finds topics by query.';
const NO_TOPIC = 'No topic holds these words.';
const QUERY_OPEN = 'Open a folder by passing it as folder with the same query.';
const QUERY_UNLISTED = 'The topics this query matches could not be listed this time; pass other words.';
const notInQuery = folder => `${folder} is not a folder of this query now; pass the query alone to list its folders again.`;
const notAFolder = folder => `${folder} is not a folder of this load; folders are the lines ending in / that the load page and history_topics print.`;

const dir = mkdtempSync(join(tmpdir(), 'sw-history-topics-'));
const store = openStore(join(dir, 't.sqlite'));
const transcriptPath = writeTranscript(dir, chain([
  userMessage({ uuid: 'u-1', text: 'a settled figure 2.36 asked', timestamp: ts(1) }),
  assistantObservation({ uuid: 'a-1', messageId: 'm-1', timestamp: ts(2), blocks: [{ type: 'text', text: 'a settled figure 9417.58 answered' }] }),
]));
after(() => { closeStore(store); rmSync(dir, { recursive: true, force: true }); });

let worlds = 0;
// The rows a registration of `table` wrote: each topic a row of its own, under a session that no `freeze` uses.
const seed = (handoffId, table, projectId) => _seedTopicRows(store, handoffId, table, { projectId, sessionId: 'topics-seed', sourceLocator: transcriptPath });

// A handoff the Store delivers into a session of its own, the topics it registered (null or none: no row) and the task as given, and the service that reads it; `group` is the grouping the service is given. Each world is a project of its
// own, since a query reads the project.
function world(keywords, { nextTask = null, group } = {}) {
  worlds += 1;
  const token = `tok-topics-${worlds}`;
  const session = `sid-topics-${worlds}`;
  const projectId = `proj-topics-${worlds}`;
  const { handoffId } = store.insertHandoff({
    sessionId: `topics-src-${worlds}`, segment: 0, loadToken: token, createdAt: Date.now(), pathsToKeep: '[]', summary: 'topics test summary', summaryTokens: 1,
    projectId, transcriptPath, nextTask,
  });
  if (keywords !== null) seed(handoffId, keywords, projectId);
  const delivered = store.deliverHandoffByToken(token, { sessionId: session, loaderVersion: 'test', consumerSegment: 0 });
  assert.equal(delivered.claimResult, 'primary');
  const reads = createTurnReadService({
    store: () => store, sessionId: () => session, projectId: () => projectId,
    dialogueSource: createClaudeCodeDialogueSource(), dialogueProjection: createClaudeCodeDialogueProjection(), ...(group ? { group } : {}),
  });
  return { token, session, reads, handoffId, projectId };
}

// The row a registration freezes for `title` under a handoff: one row of the transcript, so that reading the topic prints `text`.
function freeze(handoffId, title, text) {
  store.insertTopicRows(handoffId, [{
    projectId: store.getHandoff(handoffId).projectId, topicKey: keywordTopicKey(title), topicTitle: title, sessionId: 'topics-src', sourceLocator: transcriptPath, unitKind: 'row', unitAt: 1,
    content: { printed: true, row: { row: 1, kind: 'U', text } }, literals: [text],
  }]);
}

// A chain of two handoffs the Store delivers, as a lineage of a real session shapes: the ancestor is delivered to `mid`, which prepares the head, and `reader` loads the head. The lineage `reader` reads has both, the ancestor first,
// and each registered the topics it was given and holds the task it was given.
let chains = 0;
function chainWorld({ ancestor, head, group }) {
  chains += 1;
  const mid = `sid-chain-mid-${chains}`;
  const reader = `sid-chain-reader-${chains}`;
  const base = { segment: 0, pathsToKeep: '[]', summary: 'chain summary', summaryTokens: 1, projectId: `proj-chain-${chains}`, transcriptPath };
  const now = Date.now();
  const first = store.insertHandoff({
    ...base, sessionId: `chain-src-${chains}`, loadToken: `tok-chain-a-${chains}`, createdAt: now - 3000, nextTask: ancestor.nextTask,
  });
  seed(first.handoffId, ancestor.keywords, base.projectId);
  store.insertHandoffLoad({ handoffId: first.handoffId, sessionId: mid, loadedAt: now - 2000, claimResult: 'primary' });
  const second = store.insertHandoff({ ...base, sessionId: mid, loadToken: `tok-chain-b-${chains}`, createdAt: now - 1000, nextTask: head.nextTask });
  seed(second.handoffId, head.keywords, base.projectId);
  assert.equal(store.deliverHandoffByToken(`tok-chain-b-${chains}`, { sessionId: reader, loaderVersion: 'test', consumerSegment: 0 }).claimResult, 'primary');
  const reads = createTurnReadService({
    store: () => store, sessionId: () => reader, projectId: () => base.projectId, dialogueSource: createClaudeCodeDialogueSource(), dialogueProjection: createClaudeCodeDialogueProjection(), ...(group ? { group } : {}),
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

// The root page of the topics a handoff registered, as the load page prints it: the lines after its description.
const rootOf = async (keywords, options = {}) => {
  const { reads, session, handoffId } = world(keywords, options);
  const loaded = await loadedHandoffPayload({ found: true, handoff_id: handoffId, next_task: options.nextTask ?? null }, {
    store, historyNotesBuilder: args => buildLoadPage({ ...args, ...(options.group ? { group: options.group } : {}) }),
    dialogueSource: createClaudeCodeDialogueSource(), dialogueProjection: createClaudeCodeDialogueProjection(), notice: 'notice',
  });
  const section = loaded.history_notes.split('\n\n').find(group => group.startsWith('Topics settled in earlier sessions'));
  return { reads, session, handoffId, root: linesOf(section).slice(1) };
};

test('every folder of the root page opens to its page, and opening every folder of every page meets each topic exactly once', async () => {
  const { reads, root } = await rootOf(MANY_TABLE);
  const folders = root.filter(line => line.endsWith('/'));
  assert.ok(folders.length > 0, 'the real grouping folds as many topics as this');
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

test('a folder that holds folders of its own opens to them and they open in turn, down to titles alone, each topic met once', async () => {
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

test('a lineage that registered no topic has no folder to open: the same sentence, and a query finds nothing', async () => {
  for (const keywords of [[], null]) {
    const { reads } = world(keywords);
    await assert.rejects(() => reads.historyTopics({ folder: 'any/' }), { message: notAFolder('any/') });
    assert.equal(await reads.historyTopics({ query: 'any' }), NO_TOPIC);
    await assert.rejects(() => reads.historyTopics({ topic: 'any' }), { message: topicNotFoundMessage({ topic: 'any' }) });
  }
});

test('the handles of the topics of one handoff are laid out by its next task: two tasks give the root page different direct titles, and a handle of either opens in its own load', async () => {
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

test('a grouping that fails is the sentence for folders that could not be listed, for the folder alone: a topic read is answered as it is', async () => {
  const failing = askedGrouping(() => { throw new Error('the grouping fails'); });
  const table = Array.from({ length: 5 }, (_, i) => ({ topic: `marker_${i} ${'x'.repeat(1000)}`, literals: ['2.36'] }));
  const { reads, handoffId } = world(table, { group: failing.group });
  freeze(handoffId, table[0].topic, 'a settled figure 2.36 asked');

  await assert.rejects(() => reads.historyTopics({ folder: '(others)/' }), { message: UNLISTED });
  assert.ok(failing.asked.length > 0, 'the grouping was asked');
  assert.ok((await reads.historyTopics({ topic: table[0].topic })).includes('a settled figure 2.36 asked'));
});

test('a real read that fails is the unreadable sentence still, not the sentence of the folders: the row of the head handoff, whose task lays the folders out, cannot be read, and neither can the rows of the lineage', async (t) => {
  const { reads } = world(entries(['one', 'a']));
  const read = store.getHandoff.bind(store);
  let calls = 0;
  const failing = t.mock.method(store, 'getHandoff', (...args) => {
    if (++calls > 1) throw new Error('database is locked');
    return read(...args);
  });
  await assert.rejects(() => reads.historyTopics({ folder: 'any/' }), { message: HISTORY_UNREADABLE_MESSAGE });
  assert.ok(calls > 1);
  failing.mock.restore();

  t.mock.method(store, 'topicRowsOfHandoffs', () => { throw new Error('database is locked'); });
  await assert.rejects(() => reads.historyTopics({ folder: 'any/' }), { message: HISTORY_UNREADABLE_MESSAGE });
});

test('a session that loaded nothing is told so by a folder alone: a query, with a folder or without, is the project\'s', async () => {
  const lonely = createTurnReadService({
    store: () => store, sessionId: () => 'sid-topics-lonely', projectId: () => 'proj-topics-none', dialogueSource: createClaudeCodeDialogueSource(), dialogueProjection: createClaudeCodeDialogueProjection(),
  });
  await assert.rejects(() => lonely.historyTopics({ folder: 'any/' }), { message: NO_HANDOFF_MESSAGE });
  assert.equal(await lonely.historyTopics({ query: 'any' }), NO_TOPIC);
  await assert.rejects(() => lonely.historyTopics({ folder: 'any/', query: 'any' }), { message: notInQuery('any/') });
});

// ── the arguments ──────────────────────────────────────────────────────────────────

test('none of topic, query and folder, or a topic with another of them, are the one sentence, before the topic table is read; a folder goes with a query', async (t) => {
  const { reads } = world(entries(['one', 'a']));
  const asked = [t.mock.method(store, 'topicRowsOfProject'), t.mock.method(store, 'topicRowsOfHandoffs'), t.mock.method(store, 'topicRowsOfTopic')];
  for (const args of [{}, { topic: 'x', folder: 'x/' }, { topic: 'x', query: 'one' }, { topic: 'x', folder: 'x/', query: 'one' }, undefined]) {
    await assert.rejects(() => reads.historyTopics(args), { message: EXCLUSIVE }, JSON.stringify(args));
  }
  assert.deepEqual(asked.map(each => each.mock.callCount()), [0, 0, 0]);
  assert.equal(await reads.historyTopics({ folder: 'x/', query: 'one' }).catch(error => error.message), notInQuery('x/'), 'a folder with a query is a call');
});

test('a query that is no query is the sentence for its shape: none, blank, an empty list, too many words, one too long for a row, alone or with a folder', async () => {
  const { reads } = world(entries(['one', 'a']));
  const many = Array.from({ length: HISTORY_QUERY_LITERALS + 1 }, (_, i) => `word${i}`);
  for (const query of [null, '', '   ', [], [''], ['one', ' '], many, 'x'.repeat(5000), [1], {}]) {
    await assert.rejects(() => reads.historyTopics({ query }), { message: QUERY_SHAPE }, JSON.stringify(query)?.slice(0, 40));
    await assert.rejects(() => reads.historyTopics({ folder: 'x/', query }), { message: QUERY_SHAPE }, `with a folder, ${JSON.stringify(query)?.slice(0, 40)}`);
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

test('a query that remembers only the number in a literal finds the topic, and a title is found by the same rule among one topic', async () => {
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

test('the rows of one title are one topic of the query: its literals are the union over its rows with those that differ by the fold of ASCII letters counted once, and it is printed as its earliest row wrote it', async () => {
  // Alone in its row of each, `beta` ties `alpha` and `gamma` in score, the newer first; counted twice, the repeat gives `alpha` the lead.
  const { reads } = world(entries(['alpha', 'Beta'], ['alpha', 'beta'], ['gamma', 'beta']));
  assert.deepEqual(linesOf(await reads.historyTopics({ query: 'beta' })), ['gamma', 'alpha']);

  const written = world(entries(['Alpha  Topic', 'first'], ['alpha topic', 'later']));
  assert.equal(await written.reads.historyTopics({ query: 'later' }), 'Alpha Topic', 'a literal of the later row finds the topic under the writing of the earliest');
  assert.equal(await written.reads.historyTopics({ query: 'first' }), 'Alpha Topic');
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

test('a rarer word weighs more than a common one: of topics of one length that each say one of the two words once, the one with the rarer leads though it is the oldest', async () => {
  const { reads } = world(entries(['rarity aa bb', 'x'], ['common cc dd', 'x'], ['common ee ff', 'x']));
  assert.deepEqual(linesOf(await reads.historyTopics({ query: ['rarity', 'common'] })), ['rarity aa bb', 'common ee ff', 'common cc dd']);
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

test('a query lists every topic that matches, none cut, as long as the page holds them: the more than the old cap of titles, newest first among equals, no line about more and none about folders; the grouping is not asked', async () => {
  const grouping = askedGrouping(() => [[]]);
  const topics = Array.from({ length: 40 }, (_, i) => [`shared word ${String(i).padStart(3, '0')}`, 'x']);
  const { reads } = world(entries(...topics), { group: grouping.group });
  const all = linesOf(await reads.historyTopics({ query: 'shared' }));
  assert.deepEqual(all, topics.map(([title]) => title).reverse(), 'every one, the newest first');
  assert.deepEqual(grouping.asked, []);
});

test('a title is printed with its white space as one space and whole, and a query that every match of fits the root page never asks the grouping', async () => {
  const grouping = askedGrouping(() => [[]]);
  const long = `${'word '.repeat(300)}end`;
  const { reads } = world([{ topic: '  spaced \n  out\t title ', literals: ['x'] }, { topic: long, literals: ['x'] }], { group: grouping.group });

  assert.equal(await reads.historyTopics({ query: 'spaced' }), 'spaced out title');
  assert.equal(await reads.historyTopics({ query: 'end' }), long);
  assert.deepEqual(grouping.asked, []);
});

test('a title the load page prints is a topic history_topics takes whole: the long one and the one with more white space than one space', async () => {
  const long = `${'figure '.repeat(400)}end`;
  const spaced = '  a \n  settled\t figure ';
  const { reads, root, handoffId } = await rootOf([{ topic: spaced, literals: ['2.36'] }, { topic: long, literals: ['9417.58'] }]);
  freeze(handoffId, spaced, 'a settled figure 2.36 asked');
  freeze(handoffId, long, 'a settled figure 9417.58 answered');

  assert.deepEqual(root, ['a settled figure', long]);
  assert.ok((await reads.historyTopics({ topic: root[0] })).includes('a settled figure 2.36 asked'));
  assert.ok((await reads.historyTopics({ topic: root[1] })).includes('a settled figure 9417.58 answered'));
});

test('the real grouping stands behind each handle: a title of a folder is a topic history_topics reads the rows of', async () => {
  const { reads, root, handoffId } = await rootOf(MANY_TABLE.map((entry, i) => ({ ...entry, literals: i === 0 ? ['2.36'] : entry.literals })));
  freeze(handoffId, MANY[0], 'a settled figure 2.36 asked');
  const { titles } = await walk(reads, root);
  assert.ok(titles.includes(MANY[0]));
  assert.ok((await reads.historyTopics({ topic: MANY[0] })).includes('a settled figure 2.36 asked'));
});

// ── the row the load reads ─────────────────────────────────────────────────────────

test('a handoff revised as the delivery begins is the row the load page and history_topics read alike: the revised one, the rows of its revision with it', async () => {
  const sessionId = 'sid-topics-revised';
  const ctx = await bootTestServer({ sessionId });
  try {
    const token = 'tok-topics-revised';
    const base = { sessionId: 'topics-src-r', segment: 0, loadToken: token, createdAt: Date.now(), pathsToKeep: '[]', summary: 's', summaryTokens: 1, projectId: 'proj-boot', transcriptPath };
    const { handoffId } = ctx.store.insertHandoff({ ...base, nextTask: 'the first task' });
    _seedTopicRows(ctx.store, handoffId, entries(['the first topic', 'a settled figure 2.36']), { projectId: 'proj-boot', sessionId: 'topics-src-r', sourceLocator: transcriptPath });
    const revise = () => {
      const patched = ctx.store.updateHandoff(token, { pathsToKeep: '[]', summary: 's', nextTask: 'the revised task', summaryTokens: 1 });
      ctx.store.insertTopicRows(handoffId, [{
        projectId: 'proj-boot', topicKey: 'the revised topic', topicTitle: 'the revised topic', sessionId: 'topics-src-r', sourceLocator: transcriptPath, unitKind: 'row', unitAt: 2,
        content: { printed: true, row: { row: 2, kind: 'A', text: 'a settled figure 9417.58' } }, literals: ['a settled figure 9417.58'],
      }]);
      return patched;
    };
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
    // The server of the harness knows no project, so the reader of the project is made here over its store.
    const project = createTurnReadService({
      store: () => ctx.store, sessionId: () => sessionId, projectId: () => 'proj-boot', dialogueSource: createClaudeCodeDialogueSource(), dialogueProjection: createClaudeCodeDialogueProjection(),
    });
    assert.equal(await project.historyTopics({ query: 'revised' }), 'the revised topic');
    assert.equal('next_task' in loaded || 'keywords' in loaded, false);
  } finally {
    await ctx.teardown();
  }
});

test('the topics are those of every handoff of the lineage and the task is the head\'s, not an ancestor\'s: a chain whose ancestor registered four topics under one task and whose head registered the fifth under another is read by the head\'s task', async () => {
  const wide = Array.from({ length: 5 }, (_, i) => ({ topic: `marker${'abcde'[i]} ${'x'.repeat(990)}`, literals: [i === 4 ? '2.36' : `lit-${i}`] }));
  const { reads, lineage } = chainWorld({
    ancestor: { keywords: wide.slice(0, 4), nextTask: 'work on markera' }, head: { keywords: wide.slice(4), nextTask: 'work on markerb' }, group: () => [[]],
  });

  assert.equal(lineage.length, 2, 'the session reads a lineage of two handoffs');
  assert.notEqual(lineage[0].handoffId, lineage[1].handoffId);
  assert.equal(await reads.historyTopics({ query: 'markere' }), wide[4].topic, 'a topic only the head registered');
  assert.equal(await reads.historyTopics({ query: 'markerc' }), wide[2].topic, 'a topic only the ancestor registered');
  assert.deepEqual(linesOf(await reads.historyTopics({ folder: '(others)/' })), [0, 2, 3].map(i => wide[i].topic), 'the page of the head\'s task, not of the ancestor\'s');
});

// ── the query of the project: its pages and the folders of its tree ─────────────────────

// Topics that the title `shared` reaches, each title a line of about a thousand characters, so that few of them stand on the root page: the even ones say `shared` twice and so rank above every odd one, whichever was registered later.
const sharedWide = n => Array.from({ length: n }, (_, i) => ({ topic: `shared ${i % 2 === 0 ? 'shared ' : ''}marker_${i} ${'x'.repeat(970)}`, literals: ['common'] }));
const markerOf = title => Number(/marker_(\d+)/.exec(title)[1]);
const rankOf = title => (markerOf(title) % 2 === 0 ? 1000 : 0) + markerOf(title);

// The tree of a query as `history_topics` opens it: each page its lines as printed, each folder of it opened by its handle together with the query.
async function treeOf(reads, query) {
  const pages = [];
  const open = async (lines, handle) => {
    const rows = lines.filter(line => line !== QUERY_OPEN);
    const folders = rows.filter(line => line.endsWith('/'));
    const page = { handle, lines, rows, folders, titles: rows.filter(line => !line.endsWith('/')), children: [] };
    pages.push(page);
    for (const folder of folders) page.children.push(await open(linesOf(await reads.historyTopics({ folder, query })), folder));
    return page;
  };
  return { root: await open(linesOf(await reads.historyTopics({ query })), null), pages };
}
const titlesUnder = page => [...page.titles, ...page.children.flatMap(titlesUnder)];
const OTHERS = '(others)/';

// What a page of a query is: the titles it holds directly, the best first, then its folders, the one with the best member first and `(others)/` last, and the line about opening a folder where there is a folder and not otherwise.
function assertPageOrder(page) {
  assert.match(page.rows.map(line => (line.endsWith('/') ? 'f' : 't')).join(''), /^t*f*$/, `the titles come before the folders: ${page.rows.map(line => line.slice(0, 24))}`);
  assert.deepEqual(page.titles.map(rankOf), page.titles.map(rankOf).sort((a, b) => b - a), 'the titles of a page best first');
  const named = page.children.filter(child => !child.handle.endsWith(OTHERS));
  assert.deepEqual(named.map(child => Math.max(...titlesUnder(child).map(rankOf))), named.map(child => Math.max(...titlesUnder(child).map(rankOf))).sort((a, b) => b - a), 'the folders by their best member');
  if (page.folders.some(folder => folder.endsWith(OTHERS))) assert.ok(page.folders.at(-1).endsWith(OTHERS), '(others)/ is the last folder');
  assert.equal(page.lines.at(-1) === QUERY_OPEN, page.folders.length > 0, 'the line about opening a folder is the last line of a page that has one, and only of that');
  assert.equal(page.lines.filter(line => line === QUERY_OPEN).length, page.folders.length > 0 ? 1 : 0);
}

// A grouping that makes two named folders of the lowest four topics of any page of five or more, the lowest two in `low` and the next two in `mid`.
const twoFolders = (topics) => (topics.length < 5 ? [[]] : [[
  { name: 'low', members: topics.slice(0, 2).map(({ position }) => position), q: [[1, 1], [1, 1]] },
  { name: 'mid', members: topics.slice(2, 4).map(({ position }) => position), q: [[1, 1], [1, 1]] },
]]);

test('topics a query reaches that the root page cannot hold are a page of titles, folders and the line that says how to open one: the better the match the earlier, the folders after the titles and (others)/ last, and every topic is on the tree once', async () => {
  const table = sharedWide(12);
  const { reads } = world(table, { group: twoFolders });
  const { root, pages } = await treeOf(reads, 'shared');

  assert.ok(root.titles.length > 0 && root.folders.length > 0, 'a page of both');
  assert.ok(pages.some(page => page.folders.some(folder => !folder.endsWith(OTHERS))), 'a folder of a name of its own');
  for (const page of pages) assertPageOrder(page);
  assert.deepEqual(titlesUnder(root).sort(), table.map(({ topic }) => topic.replace(/\s+/g, ' ')).sort(), 'each topic that matches once');
  assert.equal(await reads.historyTopics({ query: 'shared' }), root.lines.join('\n'), 'the page is the same on every call');
});

test('a score ranks before the registration: of two topics the better match is first though it is the older, and equals are the newer first', async () => {
  const table = sharedWide(12);
  const { reads } = world(table, { group: twoFolders });
  const { root } = await treeOf(reads, 'shared');
  const direct = root.titles.map(markerOf);
  const byRank = (a, b) => rankOf(`marker_${b}`) - rankOf(`marker_${a}`);
  assert.ok(direct.length > 1);
  assert.equal(direct[0], 10, 'the even topics say the word twice and lead, the newest of them first, though the odd 11 was registered after the even 10');
  assert.deepEqual(direct, [...direct].sort(byRank), 'a better match before a worse one and, of equals, the newer first');
});

test('the folders of a page stand by the best member each holds, not by the worst: of two folders, the one that holds the better topic leads though the other holds the lowest of the four', async () => {
  // Of the lowest four topics of any page of six or more, the folder `outer` holds the first and the fourth place and `inner` the second and the third, `inner` named after the folder it should not lead.
  const interleaved = topics => {
    if (topics.length < 6) return [[]];
    const places = topics.map(({ position }) => position);
    return [[
      { name: 'inner', members: [places[1], places[2]], q: [[1, 1], [1, 1]] },
      { name: 'outer', members: [places[0], places[3]], q: [[1, 1], [1, 1]] },
    ]];
  };
  const { reads } = world(sharedWide(12), { group: interleaved });
  const { root } = await treeOf(reads, 'shared');
  const named = root.folders.filter(folder => folder !== OTHERS);

  assert.deepEqual(named, ['outer/', 'inner/'], `the folder of the better member is first, though the other holds the lowest topic of the two (${root.folders})`);
  assert.equal(root.folders.at(-1), OTHERS);
});

test('the query is the next task of its pages: topics that score alike are laid out as a load whose next task is the query lays them out, the words of a list joined by a space', async () => {
  // Topics whose titles the words of the query meet whole or in part: the first three say `foo-bar`, the last three `foo bar`, and both say `baz`, so the three and the three score alike and the later registered ranks above the older.
  const table = Array.from({ length: 6 }, (_, i) => ({ topic: `${i < 3 ? 'foo-bar' : 'foo bar'} baz marker_${i} ${'x'.repeat(970)}`, literals: ['common'] }));
  const { reads } = world(table, { group: () => [[]] });
  const direct = lines => lines.filter(line => !line.endsWith('/') && line !== QUERY_OPEN);

  const asList = linesOf(await reads.historyTopics({ query: ['foo-bar', 'baz'] }));
  assert.ok(direct(asList).length > 0 && asList.some(line => line.endsWith('/')), 'precondition: the root page holds some of the topics and a folder the rest');
  assert.ok(direct(asList).every(line => line.startsWith('foo-bar ')), `the topics that hold the word of the task whole stand on the page, though they were registered first: ${direct(asList).map(line => line.slice(0, 24))}`);
  assert.deepEqual(linesOf(await reads.historyTopics({ query: 'foo-bar baz' })), asList, 'a list is the words joined by a space');
});

test('a folder with the query opens the page its handle names, the trailing / of the handle left out or not, the titles of it best first, and a folder of its own on it opens again, down to titles alone', async () => {
  // A grouping that folds the lower half of every page of four or more, named by how many it folds, so that a page holds folders in folders.
  const halves = topics => (topics.length < 4 ? [[]] : [[{
    name: `half${topics.length / 2 | 0}`, members: topics.slice(0, topics.length / 2 | 0).map(({ position }) => position), q: topics.slice(0, topics.length / 2 | 0).map(() => [1, 1]),
  }]]);
  const table = sharedWide(14);
  const { reads } = world(table, { group: halves });
  const { root, pages } = await treeOf(reads, 'shared');
  const deepest = Math.max(...pages.map(page => (page.handle ?? '').split('/').filter(Boolean).length));

  assert.ok(deepest >= 2, `a folder of a folder is reached (deepest ${deepest})`);
  for (const page of pages) assertPageOrder(page);
  assert.deepEqual(titlesUnder(root).map(markerOf).sort((a, b) => a - b), table.map((_, i) => i), 'every topic once');
  const [folder] = root.folders;
  assert.equal(await reads.historyTopics({ folder: folder.slice(0, -1), query: 'shared' }), await reads.historyTopics({ folder, query: 'shared' }));
});

// Titles of one length: three of `FIT` x print as many tokens as a page holds, three of `OVER` x one token more.
const FIT = 983;
const OVER = 984;
const snug = (count, width) => Array.from({ length: count }, (_, i) => ({ topic: `shared marker_${i} ${'x'.repeat(width)}`, literals: ['common'] }));
const costOf = table => pageCost(table.map(({ topic }) => topicLine(topic)));
// A grouping that folds the lowest three of a page of six into `low` and asks nothing more of a page of fewer.
const low = topics => (topics.length < 6 ? [[]] : [[{ name: 'low', members: topics.slice(0, 3).map(({ position }) => position), q: [[1, 1], [1, 1], [1, 1]] }]]);

test('the root page of a query holds exactly the titles that TOPIC_ROOT_TOKENS tokens print: three that print that many stand on it and the grouping is not asked, three that print one token more are cut and the rest stands in (others)/', async () => {
  const fitting = snug(3, FIT);
  assert.equal(costOf(fitting), TOPIC_ROOT_TOKENS, 'precondition: the three titles print exactly what the root page holds');
  const grouping = askedGrouping(() => [[]]);
  const { reads } = world(fitting, { group: grouping.group });
  assert.deepEqual(linesOf(await reads.historyTopics({ query: 'shared' })).map(markerOf), [2, 1, 0]);
  assert.deepEqual(grouping.asked, []);

  const over = snug(3, OVER);
  assert.equal(costOf(over), TOPIC_ROOT_TOKENS + 1, 'precondition: the three titles print one token more than the root page holds');
  const { reads: cut } = world(over, { group: () => [[]] });
  const root = linesOf(await cut.historyTopics({ query: 'shared' }));
  assert.ok(root.includes(OTHERS), `the root page cannot hold the three: ${root.map(line => line.slice(0, 24))}`);
  const opened = linesOf(await cut.historyTopics({ folder: OTHERS, query: 'shared' }));
  assert.deepEqual([...root, ...opened].filter(line => /marker_/.test(line)).map(markerOf).sort(), [0, 1, 2], 'each of the three stands once, on the root page or in the folder');
});

test('the page of a folder of a query holds exactly the titles that TOPIC_PAGE_TOKENS tokens print: the folder of three that print that many opens to the three, the folder of three that print one token more opens to a page with (others)/ inside it', async () => {
  const fitting = snug(6, FIT);
  assert.equal(costOf(fitting.slice(0, 3)), TOPIC_PAGE_TOKENS, 'precondition: three titles print exactly what a page holds');
  const { reads } = world(fitting, { group: low });
  assert.ok(linesOf(await reads.historyTopics({ query: 'shared' })).includes('low/'), 'precondition: the lowest three are a folder');
  const opened = linesOf(await reads.historyTopics({ folder: 'low/', query: 'shared' }));
  assert.deepEqual(opened.map(markerOf), [2, 1, 0], 'the three titles stand on the page of the folder: no folder holds one of them');

  const over = snug(6, OVER);
  assert.equal(costOf(over.slice(0, 3)), TOPIC_PAGE_TOKENS + 1, 'precondition: three titles print one token more than a page holds');
  const { reads: cut } = world(over, { group: low });
  assert.ok(linesOf(await cut.historyTopics({ query: 'shared' })).includes('low/'), 'precondition: the lowest three are a folder');
  const page = linesOf(await cut.historyTopics({ folder: 'low/', query: 'shared' }));
  assert.ok(page.includes('low/(others)/'), `the page of the folder cannot hold the three: ${page.map(line => line.slice(0, 24))}`);
  const inner = linesOf(await cut.historyTopics({ folder: 'low/(others)/', query: 'shared' }));
  assert.deepEqual([...page, ...inner].filter(line => /marker_/.test(line)).map(markerOf).sort(), [0, 1, 2], 'each of the three stands once, on the page or in the folder inside it');
});

test('a handle that the tree of this query lacks now is the one sentence for it, not the topics of the query and not a folder close to it: another spelling, a folder of another query, a query that nothing matches, and a folder the tree has no longer after a registration', async () => {
  const size = topics => (topics.length < 4 ? [[]] : [[{
    name: `half${topics.length / 2 | 0}`, members: topics.slice(0, topics.length / 2 | 0).map(({ position }) => position), q: topics.slice(0, topics.length / 2 | 0).map(() => [1, 1]),
  }]]);
  // The first eight say `early` and the rest `late`, so that the query `early` has a tree of eight topics beside the tree of twelve of `shared`, and the folders of the two are named by how many they fold.
  const { reads, projectId } = world(sharedWide(12).map((entry, i) => ({ ...entry, literals: [...entry.literals, i < 8 ? 'early' : 'late'] })), { group: size });
  const root = linesOf(await reads.historyTopics({ query: 'shared' })).filter(line => line.endsWith('/') && !line.endsWith(OTHERS));
  assert.ok(root.length > 0, 'precondition: a folder of a name of its own');
  const [old] = root;

  for (const wrong of [`${old}nope/`, `x${old}`, old.toUpperCase(), '', '/', `${old} `]) {
    await assert.rejects(() => reads.historyTopics({ folder: wrong, query: 'shared' }), { message: notInQuery(wrong) }, JSON.stringify(wrong));
  }
  await assert.rejects(() => reads.historyTopics({ folder: old, query: 'absent' }), { message: notInQuery(old) }, 'a query that no topic matches has no tree: this sentence, not the line for no topic');
  assert.ok(linesOf(await reads.historyTopics({ query: 'early' })).some(line => line.endsWith('/') && !line.endsWith(OTHERS) && line !== old), 'precondition: the tree of another query has a folder of another name');
  await assert.rejects(() => reads.historyTopics({ folder: old, query: 'early' }), { message: notInQuery(old) }, 'a handle of the tree of another query');

  // A registration of two more topics changes the names the tree is laid out with: the handle printed before is no folder now and the one beside it is.
  const next = store.insertHandoff({ sessionId: 'topics-later', segment: 0, loadToken: `tok-topics-later-${projectId}`, createdAt: Date.now(), pathsToKeep: '[]', summary: 's', summaryTokens: 1, projectId, transcriptPath });
  seed(next.handoffId, sharedWide(14).slice(12).map(({ topic, literals }, at) => ({ topic: `${topic} later ${at}`, literals })), projectId);
  const now = linesOf(await reads.historyTopics({ query: 'shared' })).filter(line => line.endsWith('/') && !line.endsWith(OTHERS));
  assert.ok(now.length > 0 && !now.includes(old), `precondition: the names of the folders changed (${old} -> ${now})`);
  await assert.rejects(() => reads.historyTopics({ folder: old, query: 'shared' }), { message: notInQuery(old) });
  assert.ok((await reads.historyTopics({ folder: now[0], query: 'shared' })).length > 0, 'the folder of the tree now opens');
});

test('a query reads the project, a folder alone the lineage: a topic the lineage lacks is on the tree of the query and not in a folder alone', async () => {
  const wide = sharedWide(6);
  const { reads, projectId } = world(wide.slice(0, 4), { group: () => [[]] });
  const other = store.insertHandoff({ sessionId: 'topics-other', segment: 0, loadToken: `tok-topics-other-${projectId}`, createdAt: Date.now(), pathsToKeep: '[]', summary: 's', summaryTokens: 1, projectId, transcriptPath });
  seed(other.handoffId, wide.slice(4), projectId);

  const { root } = await treeOf(reads, 'shared');
  assert.deepEqual(titlesUnder(root).map(markerOf).sort((a, b) => a - b), [0, 1, 2, 3, 4, 5], 'the topics of a handoff outside the lineage are the query\'s');
  const lineage = linesOf(await reads.historyTopics({ folder: OTHERS }));
  assert.ok(lineage.every(line => markerOf(line) < 4), 'a folder alone lists the lineage');
  assert.equal(await reads.historyTopics({ query: '5' }), wide[5].topic.replace(/\s+/g, ' '), 'the number 5 is a word of one title');
});

test('the topics a query finds of other projects and of no project are not found, and a session of no project finds none', async () => {
  const mine = world(entries(['wallet reminder', 'x']));
  world(entries(['wallet of another project', 'x']));
  const none = store.insertHandoff({ sessionId: 'topics-no-project', segment: 0, loadToken: 'tok-topics-no-project', createdAt: Date.now(), pathsToKeep: '[]', summary: 's', summaryTokens: 1, projectId: null, transcriptPath });
  _seedTopicRows(store, none.handoffId, entries(['wallet of no project', 'x']), { projectId: null, sessionId: 'topics-seed', sourceLocator: transcriptPath });

  assert.equal(await mine.reads.historyTopics({ query: 'wallet' }), 'wallet reminder');
  const lost = createTurnReadService({
    store: () => store, sessionId: () => 'sid-no-project', projectId: () => null, dialogueSource: createClaudeCodeDialogueSource(), dialogueProjection: createClaudeCodeDialogueProjection(),
  });
  assert.equal(await lost.historyTopics({ query: 'wallet' }), NO_TOPIC);
  await assert.rejects(() => lost.historyTopics({ folder: 'any/', query: 'wallet' }), { message: notInQuery('any/') });
});

test('topics that score alike are ranked by their first registration, and a later registration of an older topic leaves them where they were', async () => {
  const { reads, projectId } = world(entries(['red apple', 'x'], ['red pear', 'x'], ['red plum', 'x']));
  const before = await reads.historyTopics({ query: 'red' });
  assert.equal(before, ['red plum', 'red pear', 'red apple'].join('\n'));

  const later = store.insertHandoff({ sessionId: 'topics-later-apple', segment: 0, loadToken: `tok-topics-apple-${projectId}`, createdAt: Date.now(), pathsToKeep: '[]', summary: 's', summaryTokens: 1, projectId, transcriptPath });
  seed(later.handoffId, entries(['Red  Apple', 'X']), projectId);
  assert.equal(await reads.historyTopics({ query: 'red' }), before, 'the title is the writing of the first row, its place that of its first registration, and its literal the one it held');
});

test('a grouping that fails is the sentence for the topics of the query that could not be listed, for a query and for a folder with it; a folder alone has its own sentence, and a topic read and a query that the grouping is not asked for are answered as they are', async () => {
  const failing = askedGrouping(() => { throw new Error('the grouping fails'); });
  const table = sharedWide(5);
  const { reads, handoffId } = world(table, { group: failing.group });
  freeze(handoffId, table[0].topic, 'a settled figure 2.36 asked');

  await assert.rejects(() => reads.historyTopics({ query: 'shared' }), { message: QUERY_UNLISTED });
  await assert.rejects(() => reads.historyTopics({ query: 'shared', folder: OTHERS }), { message: QUERY_UNLISTED });
  await assert.rejects(() => reads.historyTopics({ folder: OTHERS }), { message: UNLISTED });
  assert.ok(failing.asked.length > 0, 'the grouping was asked');
  assert.ok((await reads.historyTopics({ topic: table[0].topic })).includes('a settled figure 2.36 asked'));
  assert.match(await reads.historyTopics({ query: '3' }), /^shared marker_3 x+$/, 'one topic stands on the root page, and the grouping is not asked for it');
});

test('a score that cannot be made is the unreadable sentence, not that of the topics that could not be listed: only laying the pages out is the listing that failed', async (t) => {
  const { reads } = world(entries(['one title', 'a'], ['another', 'b']));
  const segment = Intl.Segmenter.prototype.segment;
  t.mock.method(Intl.Segmenter.prototype, 'segment', function (text) {
    if (text === 'one title') throw new Error('the tokenizer fails on one title');
    return segment.call(this, text);
  });
  for (const args of [{ query: 'one' }, { query: 'one', folder: 'any/' }]) {
    await assert.rejects(() => reads.historyTopics(args), { message: HISTORY_UNREADABLE_MESSAGE }, JSON.stringify(args));
  }
});

test('a read of the topics of the project that fails is the unreadable sentence, for a query and for a folder with it', async (t) => {
  const { reads } = world(entries(['one', 'a']));
  t.mock.method(store, 'topicRowsOfProject', () => { throw new Error('database is locked'); });
  for (const args of [{ query: 'one' }, { query: 'one', folder: 'any/' }]) {
    await assert.rejects(() => reads.historyTopics(args), { message: HISTORY_UNREADABLE_MESSAGE }, JSON.stringify(args));
  }
});
