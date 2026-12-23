// The shipped Host's state and tool guidance as the adapter sees it, with inner mode on and off and with the read tool excluded.
import assert from 'node:assert/strict';
import { mountShippedLoop, turnOf, untilLive } from './dsh-shipped-loop.js';

// The finished text, as a literal the scenario holds independently of the host's constant.
const GUIDANCE = 'The latest `Session state:` block in this conversation shows each value as of the point it stands at. Take a value from it instead of running the tool or command its line names; run that tool or command when the task needs a value the block does not show, or when a call after the block changed it.';
const EVENT_READ_HINT = 'Use sw_event_read when you need exact data from an earlier event.';

const rig = await mountShippedLoop({ persistence: true });

async function requestOf(name, enabled, denied = []) {
  const agent = await rig.harness.create(name, { provider: 'mock', model: 'guidance-model' }, { cwd: process.env.TMPDIR });
  if (denied.length > 0) agent.ctx.tools.restrict({ deny: denied });
  assert.deepEqual(await rig.call('inner-mode/select', { sessionId: agent.session.id, enabled }), { ok: true, value: {} });
  await untilLive(rig.call, agent.session.id);
  await turnOf(agent, rig.llm, 'a turn');
  const [request] = rig.adapter.requests.filter(each => each.kind === 'main' && each.sessionId === agent.session.id);
  assert.ok(request, 'the session sent a main request');
  const text = request.messages.filter(message => message.role === 'system')
    .flatMap(message => message.content.filter(block => block.type === 'text').map(block => block.text)).join('\n');
  assert.ok(text, 'the request carries a system prompt');
  return { text, toolNames: (request.tools ?? []).map(tool => tool.name) };
}

const on = await requestOf('guidance-on', true);
const off = await requestOf('guidance-off', false);
const restricted = await requestOf('guidance-restricted', false, ['sw_event_read']);
assert.ok(on.text.includes(GUIDANCE), 'the session with the mode on carries the guidance verbatim');
assert.ok(!off.text.includes('Session state:'), 'the session with the mode off carries none');
for (const { text, toolNames } of [on, off]) {
  assert.ok(toolNames.includes('sw_event_read'), 'the request offers sw_event_read');
  assert.equal(text.split(EVENT_READ_HINT).length - 1, 1, 'the request carries the event-read guidance once');
}
assert.ok(!restricted.toolNames.includes('sw_event_read'), 'the restricted request does not offer sw_event_read');
assert.ok(!restricted.text.includes(EVENT_READ_HINT), 'the restricted request carries no event-read guidance');
await rig.ctx.fiber.dispose();
