// test/store.topic-row.test.js — the table of topic rows (`insertTopicRows`) and the rule of the handoff sweep that keeps it attributable: a row is written once,
// never changed, never taken with a handoff, and its `handoff_id` is never given to another handoff. What a row holds is `test/session-watcher.handoff-keywords.test.js`'s,
// and how the rows of a topic print is `test/history-topics.topic.test.js`'s; the SQL of the table is read here directly where a test needs a row as stored.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { openStore, closeStore } from '../lib/store.js';
import { GC_HANDOFF_MAX_AGE_DAYS } from '../lib/constants.js';

const DAY_MS = 24 * 3600 * 1000;
const maxAgeMs = 7 * DAY_MS;
const now = Date.now();
const expiredAt = now - (GC_HANDOFF_MAX_AGE_DAYS + 1) * DAY_MS;

let dir, dbPath, store;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sw-topic-row-'));
  dbPath = join(dir, 't.sqlite');
  store = openStore(dbPath);
});
afterEach(() => {
  closeStore(store);
  rmSync(dir, { recursive: true, force: true });
});

let tokenSeq = 0;
const handoff = (o = {}) => ({
  sessionId: 'sess-A', segment: 0, loadToken: `tok-${tokenSeq++}`, createdAt: now,
  pathsToKeep: '[]', summary: 'sum', summaryTokens: 1, projectId: 'proj-1', ...o,
});
const topicRow = (o = {}) => ({
  projectId: 'proj-1', topicKey: 'budget baseline', topicTitle: 'Budget baseline', sessionId: 'sess-A', sourceLocator: '/logs/a.jsonl',
  unitKind: 'block', unitAt: 5, content: { printed: true, row: { row: 5, kind: 'A', text: 'the figure' } }, literals: ['the figure'], ...o,
});
const rowsOf = () => store._db.prepare('SELECT * FROM topic_row ORDER BY seq').all();
const noteCount = sessionId => store._db.prepare('SELECT COUNT(*) AS c FROM turn_note WHERE source_session_id = ?').get(sessionId).c;
const note = sessionId => store.upsertTurnNotes([{
  sourceSessionId: sessionId, anchorUuid: 'a1', uText: 'u', uOriginalChars: 1, note: 'n', searchTerms: '', sourceTimestamp: 1000,
}]);

test('the table is added on every open, whatever the stamp says: a store that lost it gets it back and the stamp stays where it was', () => {
  const stamp = () => store._db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get().value;
  const before = stamp();
  store._db.exec('DROP TABLE topic_row');
  closeStore(store);
  store = openStore(dbPath);
  assert.deepEqual(rowsOf(), []);
  assert.equal(stamp(), before);
});

test('a row holds what it was given: the handoff, the project, the topic by its key and as it was written, the source, the unit, its content and the literals that chose it', () => {
  const { handoffId } = store.insertHandoff(handoff());
  store.insertTopicRows(handoffId, [topicRow()]);
  const [stored] = rowsOf();
  assert.equal(stored.handoff_id, handoffId);
  assert.equal(stored.project_id, 'proj-1');
  assert.equal(stored.topic_key, 'budget baseline');
  assert.equal(stored.topic_title, 'Budget baseline');
  assert.equal(stored.session_id, 'sess-A');
  assert.equal(stored.source_locator, '/logs/a.jsonl');
  assert.equal(stored.unit_kind, 'block');
  assert.equal(stored.unit_at, 5);
  assert.deepEqual(JSON.parse(stored.content), topicRow().content);
  assert.deepEqual(JSON.parse(stored.literals), ['the figure']);
});

test('a handoff of no project and a source with no locator are rows of no project and no locator', () => {
  const { handoffId } = store.insertHandoff(handoff({ projectId: null }));
  store.insertTopicRows(handoffId, [topicRow({ projectId: null, sourceLocator: null })]);
  const [stored] = rowsOf();
  assert.equal(stored.project_id, null);
  assert.equal(stored.source_locator, null);
});

test('a group of rows is written in one transaction: one that cannot be written leaves none of the group', () => {
  const { handoffId } = store.insertHandoff(handoff());
  const circular = {};
  circular.self = circular;
  assert.throws(() => store.insertTopicRows(handoffId, [topicRow(), topicRow({ unitAt: 6, content: circular })]));
  assert.deepEqual(rowsOf(), []);
  store.insertTopicRows(handoffId, [topicRow()]);
  assert.equal(rowsOf().length, 1, 'the failure left the store able to write');
});

test('a group that cannot be written throws its own error even where the rollback fails too, and the store is left able to write', (t) => {
  const { handoffId } = store.insertHandoff(handoff());
  const circular = {};
  circular.self = circular;
  const exec = store._db.exec.bind(store._db);
  let rollbacks = 0;
  t.mock.method(store._db, 'exec', (sql) => {
    if (sql !== 'ROLLBACK') return exec(sql);
    rollbacks++;
    exec(sql);
    throw new Error('the rollback failed');
  });
  assert.throws(() => store.insertTopicRows(handoffId, [topicRow(), topicRow({ unitAt: 6, content: circular })]), /circular/i);
  assert.equal(rollbacks, 1);
  t.mock.restoreAll();
  assert.deepEqual(rowsOf(), []);
  store.insertTopicRows(handoffId, [topicRow()]);
  assert.equal(rowsOf().length, 1);
});

test('one row to a handoff, topic, session of the source, kind of unit and place: a second write of the key is ignored and the first stays, a row that differs in any of them is a row of its own', () => {
  const a = store.insertHandoff(handoff()).handoffId;
  const b = store.insertHandoff(handoff({ sessionId: 'sess-B' })).handoffId;
  store.insertTopicRows(a, [topicRow()]);
  store.insertTopicRows(a, [
    topicRow({ content: { printed: true, row: { row: 5, kind: 'A', text: 'rewritten' } }, literals: ['other'] }),
    topicRow({ unitKind: 'row' }),
    topicRow({ unitAt: 6 }),
    topicRow({ topicKey: 'other topic', topicTitle: 'Other topic' }),
    topicRow({ sessionId: 'sess-B', sourceLocator: '/logs/b.jsonl' }),
  ]);
  store.insertTopicRows(b, [topicRow()]);
  const rows = rowsOf();
  assert.equal(rows.length, 6);
  assert.deepEqual(JSON.parse(rows[0].content), topicRow().content, 'the first write of the key is the row');
  assert.deepEqual(JSON.parse(rows[0].literals), ['the figure']);
  assert.deepEqual(rows.map(row => row.handoff_id), [a, a, a, a, a, b]);
  assert.deepEqual(rows.map(row => row.session_id), ['sess-A', 'sess-A', 'sess-A', 'sess-A', 'sess-B', 'sess-A'], 'the unit of another session at the same place of the same topic is a row beside the first');
  assert.deepEqual(rows.map(row => row.seq), [...rows.map(row => row.seq)].sort((x, y) => x - y), 'the write order is a column of its own and only grows');
  assert.equal(new Set(rows.map(row => row.seq)).size, rows.length);
});

test('the rows of a topic in a project come by the greater handoff id first, whatever the time of the handoff and of the write, then the place of the unit from the greatest, then the write from the last, and no row of another project, another topic or no project', () => {
  const a = store.insertHandoff(handoff()).handoffId;
  const b = store.insertHandoff(handoff({ sessionId: 'sess-B', createdAt: now - DAY_MS })).handoffId;
  store.insertTopicRows(b, [topicRow({ unitAt: 2 }), topicRow({ unitAt: 4, sessionId: 'sess-B' })]);
  store.insertTopicRows(a, [topicRow({ unitAt: 4 }), topicRow({ unitAt: 9 }), topicRow({ unitAt: 9, unitKind: 'row' })]);
  store.insertTopicRows(a, [topicRow({ topicKey: 'other topic' }), topicRow({ projectId: 'proj-2', unitAt: 7 }), topicRow({ projectId: null, unitAt: 8 })]);
  const rows = store.topicRowsOfTopic('proj-1', 'budget baseline');
  assert.deepEqual(rows.map(row => [row.handoffId, row.unitKind, row.unitAt, row.sessionId]), [
    [b, 'block', 4, 'sess-B'], [b, 'block', 2, 'sess-A'], [a, 'row', 9, 'sess-A'], [a, 'block', 9, 'sess-A'], [a, 'block', 4, 'sess-A'],
  ]);
  assert.deepEqual(store.topicRowsOfTopic('proj-2', 'budget baseline').map(row => row.unitAt), [7], 'the same title in another project is a topic of its own');
});

test('a row of the topic reads back as it was written: the content and the literals parsed, the project, the source and the key', () => {
  const { handoffId } = store.insertHandoff(handoff());
  store.insertTopicRows(handoffId, [topicRow({ sourceLocator: null })]);
  const [row] = store.topicRowsOfTopic('proj-1', 'budget baseline');
  assert.deepEqual(row, {
    seq: row.seq, handoffId, projectId: 'proj-1', topicKey: 'budget baseline', topicTitle: 'Budget baseline', sessionId: 'sess-A', sourceLocator: null,
    unitKind: 'block', unitAt: 5, content: topicRow().content, literals: ['the figure'],
  });
});

test('the rows of the handoffs asked for come by the smaller handoff id first and, within one, by the write from the first, whatever order the ids come in, the project of the row and the topic; an id no row has and an empty list are no failure', () => {
  const a = store.insertHandoff(handoff()).handoffId;
  const b = store.insertHandoff(handoff({ sessionId: 'sess-B', createdAt: now - DAY_MS })).handoffId;
  const c = store.insertHandoff(handoff({ sessionId: 'sess-C' })).handoffId;
  store.insertTopicRows(b, [topicRow({ topicKey: 'second', topicTitle: 'Second', unitAt: 9 }), topicRow({ topicKey: 'first', topicTitle: 'First', unitAt: 2, literals: ['x', 'y'] })]);
  store.insertTopicRows(a, [topicRow({ projectId: 'proj-2', topicKey: 'other', topicTitle: 'Other' }), topicRow({ projectId: null, topicKey: 'none', topicTitle: 'None', unitAt: 1 })]);
  store.insertTopicRows(c, [topicRow({ topicKey: 'third', topicTitle: 'Third' })]);
  const asked = store.topicRowsOfHandoffs([c, b, a, 9999]);
  assert.deepEqual(asked.map(row => [row.handoffId, row.topicKey, row.topicTitle, row.literals]), [
    [a, 'other', 'Other', ['the figure']], [a, 'none', 'None', ['the figure']], [b, 'second', 'Second', ['the figure']], [b, 'first', 'First', ['x', 'y']], [c, 'third', 'Third', ['the figure']],
  ]);
  assert.ok(asked.every((row, at) => at === 0 || asked[at - 1].handoffId !== row.handoffId || asked[at - 1].seq < row.seq), 'within a handoff the write order is the order');
  assert.deepEqual(store.topicRowsOfHandoffs([b]).map(row => row.topicKey), ['second', 'first']);
  assert.deepEqual(store.topicRowsOfHandoffs([9999]), []);
  assert.deepEqual(store.topicRowsOfHandoffs([]), []);
  assert.equal('content' in asked[0], false, 'the directory and the query read titles and literals: the frozen unit is not carried');
});

test('the rows of a project come by the smaller handoff id first and, within one, by the write from the first, whatever the time of the handoff and of the write, and no row of another project or of none, including a handoff never loaded; a project of none and one with no row are no failure', () => {
  const a = store.insertHandoff(handoff({ createdAt: now - DAY_MS })).handoffId;
  const b = store.insertHandoff(handoff({ sessionId: 'sess-B', createdAt: now - 2 * DAY_MS })).handoffId;
  const c = store.insertHandoff(handoff({ sessionId: 'sess-C', projectId: 'proj-2' })).handoffId;
  const d = store.insertHandoff(handoff({ sessionId: 'sess-D', projectId: null })).handoffId;
  store.insertTopicRows(b, [topicRow({ topicKey: 'second', topicTitle: 'Second', unitAt: 9 }), topicRow({ topicKey: 'first', topicTitle: 'First', unitAt: 2, literals: ['x', 'y'] })]);
  store.insertTopicRows(a, [topicRow({ topicKey: 'third', topicTitle: 'Third', unitAt: 5 })]);
  store.insertTopicRows(c, [topicRow({ projectId: 'proj-2', topicKey: 'other', topicTitle: 'Other' })]);
  store.insertTopicRows(d, [topicRow({ projectId: null, topicKey: 'none', topicTitle: 'None' })]);
  store.insertTopicRows(a, [topicRow({ topicKey: 'second', topicTitle: 'SECOND', unitAt: 1 })]);
  const asked = store.topicRowsOfProject('proj-1');
  assert.deepEqual(asked.map(row => [row.handoffId, row.topicKey, row.topicTitle, row.literals]), [
    [a, 'third', 'Third', ['the figure']], [a, 'second', 'SECOND', ['the figure']], [b, 'second', 'Second', ['the figure']], [b, 'first', 'First', ['x', 'y']],
  ]);
  assert.ok(asked.every((row, at) => at === 0 || asked[at - 1].handoffId < row.handoffId || (asked[at - 1].handoffId === row.handoffId && asked[at - 1].seq < row.seq)), 'by handoff id, within one by the write');
  assert.equal('content' in asked[0], false, 'the query reads titles and literals: the frozen unit is not carried');
  assert.deepEqual(store.topicRowsOfProject('proj-2').map(row => row.topicKey), ['other']);
  assert.deepEqual(store.topicRowsOfProject('proj-without-rows'), []);
  assert.deepEqual(store.topicRowsOfProject(null), [], 'rows of no project belong to none');
  assert.deepEqual(store.topicRowsOfProject(undefined), []);
});

test('a project of none has no topic: nothing is read for it, whatever rows hold no project', () => {
  const { handoffId } = store.insertHandoff(handoff({ projectId: null }));
  store.insertTopicRows(handoffId, [topicRow({ projectId: null })]);
  assert.deepEqual(store.topicRowsOfTopic(null, 'budget baseline'), []);
  assert.deepEqual(store.topicRowsOfTopic(undefined, 'budget baseline'), []);
});

test('GC: the rows of a handoff the sweep deletes stay', () => {
  const old = store.insertHandoff(handoff({ createdAt: expiredAt })).handoffId;
  store.insertHandoff(handoff({ sessionId: 'sess-B', createdAt: now }));
  store.insertTopicRows(old, [topicRow()]);
  store.sweep(maxAgeMs, { now });
  assert.equal(store._db.prepare('SELECT COUNT(*) AS c FROM handoff WHERE handoff_id = ?').get(old).c, 0, 'the handoff is collected');
  assert.equal(rowsOf().length, 1);
});

test('GC: of handoffs that are all expired the sweep keeps the one with the greatest id, so a handoff stored after it has an id above every id a row holds', () => {
  const ids = [1, 2, 3].map(at => store.insertHandoff(handoff({ sessionId: `sess-${at}`, createdAt: expiredAt - at })).handoffId);
  store.insertTopicRows(ids[2], [topicRow()]);
  store.sweep(maxAgeMs, { now });
  assert.deepEqual(store._db.prepare('SELECT handoff_id FROM handoff ORDER BY handoff_id').all().map(row => row.handoff_id), [ids[2]]);
  const next = store.insertHandoff(handoff({ sessionId: 'sess-next' })).handoffId;
  assert.ok(next > Math.max(...rowsOf().map(row => row.handoff_id)));
});

test('GC: the notes of the session of the handoff the sweep keeps stay, those of a session whose last handoff it deletes go', () => {
  store.insertHandoff(handoff({ sessionId: 'sess-gone', createdAt: expiredAt }));
  store.insertHandoff(handoff({ sessionId: 'sess-kept', createdAt: expiredAt }));
  note('sess-gone');
  note('sess-kept');
  store.sweep(maxAgeMs, { now });
  assert.equal(noteCount('sess-gone'), 0);
  assert.equal(noteCount('sess-kept'), 1);
});
