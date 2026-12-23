// `createPreparedHandoffGuard` (`dsh/src/prepared-handoff-guard.js`): which calls the `tools/pre-execute` listener refuses while the session owns a ready auto handoff, over a recording session and the handoff view of its log; the loop's real dispatch, the revision and the load are `test/dsh.auto-handoff-continue.integration.test.js`.
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';

import { createPreparedHandoffGuard } from '../dsh/src/prepared-handoff-guard.js';
import { AUTO_HANDOFF_KIND } from '../lib/harness/dsh/auto-entry.js';
import { PREPARE_HANDOFF_TOOL } from '../lib/member-rows.js';
import { assistantMessage, sessionLog, systemMessage, toolCall, toolResult, userMessage } from './helpers/dsh-events.js';
import { handoffViewOfSession } from './helpers/dsh-handoff-view.js';
import { recordingSession } from './helpers/dsh-fake-context.js';

const READY = JSON.stringify({ status: 'ready', load_token: 'amber-falcon' });
const ALLOWED = { kind: 'allow' };
// The words the model is told, as the user settled them.
const DENIAL = 'A handoff is prepared and not yet loaded: end the turn with one short line. To revise it, call prepare_handoff with the same load_token.';

// A session whose entry the model answered with a `prepare_handoff` call that returned a ready handoff, the result citing the host's row of the call.
function sessionOf() {
  const call = toolCall({ callId: 'prepare-1', name: PREPARE_HANDOFF_TOOL, turn: 3, step: 1 });
  const events = sessionLog([
    systemMessage(),
    userMessage({ text: 'ask' }),
    userMessage({ text: 'the entry', kind: AUTO_HANDOFF_KIND }),
    assistantMessage({ toolCalls: [{ id: 'prepare-1', name: PREPARE_HANDOFF_TOOL }], turn: 3, step: 1 }),
    call,
    { ...toolResult({ callId: 'prepare-1', text: READY, turn: 3, step: 1 }), sourceEventSeqs: [call.seq] },
  ]);
  return { events, session: recordingSession({ events }) };
}

function guardOf() {
  const { events, session } = sessionOf();
  const guard = createPreparedHandoffGuard({ handoffView: target => handoffViewOfSession(target, events), active: () => true });
  const call = async (name, agent = { session }) => guard({ name, agent }, async () => ALLOWED);
  return { call, session };
}

test('while the session owns a ready auto handoff every tool but prepare_handoff is refused with the settled reason, and prepare_handoff goes on to the listeners behind', async () => {
  const { call } = guardOf();
  for (const name of ['read', 'bash', 'apply_scores', 'get_turn_skeleton', 'subagent']) {
    assert.deepEqual(await call(name), { kind: 'deny', reason: DENIAL }, name);
  }
  assert.deepEqual(await call(PREPARE_HANDOFF_TOOL), ALLOWED);
});

test('a session the table holds no handoff view of is refused nothing, and no line is written', async () => {
  const lines = mock.method(console, 'error', () => {});
  const { session } = sessionOf();
  const guard = createPreparedHandoffGuard({ handoffView: () => null, active: () => true });
  assert.deepEqual(await guard({ name: 'read', agent: { session } }, async () => ALLOWED), ALLOWED);
  assert.equal(lines.mock.callCount(), 0);
  mock.restoreAll();
});

test('a read that throws lets the call through', async () => {
  mock.method(console, 'error', () => {});
  const { session } = sessionOf();
  const guard = createPreparedHandoffGuard({ handoffView: () => { throw new Error('the view is gone'); }, active: () => true });
  assert.deepEqual(await guard({ name: 'read', agent: { session } }, async () => ALLOWED), ALLOWED);
  mock.restoreAll();
});
