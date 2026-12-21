// test/lineage.walk-columns.test.js — the parent edge a lineage walk steps along answers the columns the walk and its callers read, and no other.
// Every ancestor of a long lineage is one such row, so the columns the walk never reads (the summary, the kept paths) are not fetched with it.
// Real Store in a temp dir; the rows are observed through a mock of the public method, which sees what it returns.
import { describe, test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStore, closeStore } from '../lib/store.js';
import { forLoadedHandoff, forNewHandoff, fromHandoff } from '../lib/lineage.js';
import { _seedTopicRows } from './helpers/handoff-seed.js';

const PROJECT = 'project-1';
let dir;
let store;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sw-lineage-columns-'));
  store = openStore(join(dir, 'lineage.sqlite'));
});
afterEach(() => {
  closeStore(store);
  rmSync(dir, { recursive: true, force: true });
});

// Handoffs of sess-A, sess-B and sess-C, each loaded into the session that made the next; sess-D has loaded the last. Every handoff holds the columns and the topic rows a walk has no use for.
function seedChain() {
  const ids = ['sess-A', 'sess-B', 'sess-C'].map((sessionId, i) => {
    const { handoffId } = store.insertHandoff({
      sessionId, segment: 0, loadToken: `token-${sessionId}`, createdAt: 1000 * (i + 1), pathsToKeep: '[{"path":"a.js"}]', summary: `summary of ${sessionId}`, summaryTokens: 3,
      projectId: PROJECT, transcriptPath: `/log/${sessionId}`, nextTask: `task after ${sessionId}`,
    });
    _seedTopicRows(store, handoffId, [{ topic: `topic ${i}`, literals: [`literal ${i}`] }], { projectId: PROJECT });
    return handoffId;
  });
  ids.forEach((handoffId, i) => store.insertHandoffLoad({ handoffId, sessionId: ['sess-B', 'sess-C', 'sess-D'][i], loadedAt: 1000 * (i + 1) + 500, claimResult: 'primary' }));
  return ids;
}

// What a row of the parent edge holds, by the fields a caller can read off it.
const fieldsOf = row => Object.keys(row).filter(field => row[field] !== undefined).sort();

describe('the parent edge', () => {
  test('answers the identity, the time and the log of the handoff it names, and the summary, the kept paths and the rows of its topics are no part of it', () => {
    const [, bId] = seedChain();

    const parent = store.findParentDelivery(PROJECT, 'sess-C', 3000);

    assert.deepEqual(fieldsOf(parent), ['createdAt', 'handoffId', 'sessionId', 'transcriptPath']);
    assert.deepEqual([parent.handoffId, parent.sessionId, parent.createdAt, parent.transcriptPath], [bId, 'sess-B', 2000, '/log/sess-B']);
    assert.equal(store.findParentDelivery(PROJECT, 'sess-A', 3000), null, 'no edge into a session that loaded nothing');
  });

  test('is all every walk of the lineage takes from the store along the chain, and the walks come out as before', (t) => {
    const [, , headId] = seedChain();
    const edges = t.mock.method(store, 'findParentDelivery');

    const lineage = fromHandoff({ store, handoffId: headId });
    const { lineage: forNew } = forNewHandoff({ store, projectId: PROJECT, sessionId: 'sess-D', sourceLocator: '/log/sess-D', createdAt: 5000 });
    const loaded = forLoadedHandoff({ store, sessionId: 'sess-D' });

    assert.deepEqual(lineage.map(({ sessionId, sourceLocator }) => [sessionId, sourceLocator]), [['sess-A', '/log/sess-A'], ['sess-B', '/log/sess-B'], ['sess-C', '/log/sess-C']]);
    assert.deepEqual(forNew.map(({ sessionId }) => sessionId), ['sess-A', 'sess-B', 'sess-C', 'sess-D']);
    assert.deepEqual(loaded, lineage);
    const rows = edges.mock.calls.map(({ result }) => result).filter(row => row !== null);
    assert.ok(rows.length >= 4, 'the walks asked for the parent of the handoffs along the chain');
    assert.deepEqual([...new Set(rows.flatMap(fieldsOf))].sort(), ['createdAt', 'handoffId', 'sessionId', 'transcriptPath']);
  });
});
