// Seed a handoff whose legacy delivery columns are bound to `sessionId`. Tests that need the append-only
// delivery fact call the real load route afterward; that route is what writes `handoff_load` atomically.
// Shared by the load-page tests and the read-tool tests.
import { keywordTopicKey } from '../../lib/handoff-keywords.js';

// The topic rows of a table `[{ topic, literals }]` for the handoff `handoffId`: one row to a topic, in the order of the table, each a unit of a log row at the place of its order. The page and the query read the topic and its literals alone, so the unit is the least a row can be.
export function _seedTopicRows(store, handoffId, table, { projectId = 'proj-boot', sessionId = 'seed-source', sourceLocator = null } = {}) {
  store.insertTopicRows(handoffId, table.map(({ topic, literals }, at) => ({
    projectId, topicKey: keywordTopicKey(topic), topicTitle: topic, sessionId, sourceLocator,
    unitKind: 'row', unitAt: at + 1, content: { printed: true, row: { row: at + 1, kind: 'A', text: `seed row of ${topic}` } }, literals,
  })));
}

export function _seedDeliveredHandoff(store, { sessionId, sourceSessionId, loadToken, transcriptPath, projectId = 'proj-boot', keywords = null }) {
  const { handoffId } = store.insertHandoff({
    sessionId: sourceSessionId, segment: 0, loadToken,
    createdAt: Date.now(), pathsToKeep: '[]', summary: 'turn page test summary',
    summaryTokens: 10, projectId, transcriptPath,
  });
  if (keywords !== null) _seedTopicRows(store, handoffId, keywords, { projectId, sessionId: sourceSessionId, sourceLocator: transcriptPath });
  store._db.prepare('UPDATE handoff SET delivered_at=?, delivered_session_id=? WHERE handoff_id=?')
    .run(Date.now(), sessionId, handoffId);
  return handoffId;
}
