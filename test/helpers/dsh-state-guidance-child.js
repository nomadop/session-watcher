// test/helpers/dsh-state-guidance-child.js — the state guidance of the shipped host entry over the real loop, one scenario of `test/dsh.state-guidance.integration.test.js`: two sessions, one selecting the inner mode on and one selecting it off, each run one turn, and the system messages of each one's main request are read at the adapter.
import assert from 'node:assert/strict';
import { mountShippedLoop, turnOf, untilLive } from './dsh-shipped-loop.js';

// The finished text, as a literal the scenario holds independently of the host's constant.
const GUIDANCE = 'The latest `Session state:` block in this conversation shows each value as of the point it stands at. Take a value from it instead of running the tool or command its line names; run that tool or command when the task needs a value the block does not show, or when a call after the block changed it.';

const rig = await mountShippedLoop({ persistence: true });

// The system messages of the main request one turn of a new session sent, as text.
async function systemTextOf(name, enabled) {
  const agent = await rig.harness.create(name, { provider: 'mock', model: 'guidance-model' }, { cwd: process.env.TMPDIR });
  assert.deepEqual(await rig.call('inner-mode/select', { sessionId: agent.session.id, enabled }), { ok: true, value: {} });
  await untilLive(rig.call, agent.session.id);
  await turnOf(agent, rig.llm, 'a turn');
  const [request] = rig.adapter.requests.filter(each => each.kind === 'main' && each.sessionId === agent.session.id);
  assert.ok(request, 'the session sent a main request');
  return request.messages.filter(message => message.role === 'system').flatMap(message => message.content.filter(block => block.type === 'text').map(block => block.text));
}

const on = await systemTextOf('guidance-on', true);
const off = await systemTextOf('guidance-off', false);
assert.ok(on.length > 0 && off.length > 0, 'both requests carry a system prompt');
assert.ok(on.some(text => text.includes(GUIDANCE)), 'the session with the mode on carries the guidance verbatim');
assert.ok(!off.some(text => text.includes('Session state:')), 'the session with the mode off carries none');
await rig.ctx.fiber.dispose();
