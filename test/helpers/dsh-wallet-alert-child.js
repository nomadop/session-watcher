import assert from 'node:assert/strict';
import { clearSurface } from '../../dsh/src/continue.js';
import { fromCheckout, mountShippedLoop, turnOf, untilLive } from './dsh-shipped-loop.js';

const { CompactionId, compactCheckpointSource } = await fromCheckout('packages/compaction/compaction/lib/index.js');
const TURNS_PER_EPOCH = 14;
let callsBeforeClear = 0;
const mount = () => mountShippedLoop({
  persistence: true,
  reply: n => {
    const step = n - callsBeforeClear;
    // The final reply jumps far enough for one call to cross several laps.
    const stock = step === TURNS_PER_EPOCH ? 1_000_000 : 1_000 + (step - 1) * 10_000;
    return { chunks: [
      { type: 'block-start', index: 0, blockType: 'text' },
      { type: 'text-delta', index: 0, text: 'work' },
      { type: 'block-end', index: 0, block: { type: 'text', text: 'work' } },
      ...(step === 2 ? [] : [{ type: 'usage', usage: { inputTokens: 0, outputTokens: 10, cacheReadTokens: stock, cacheWriteTokens: 0 } }]),
      { type: 'finish', reason: { kind: 'stop' } },
    ] };
  },
});

let rig = await mount();
const agent = await rig.harness.create('wallet-events', { provider: 'mock', model: 'wallet-model' }, { cwd: process.env.TMPDIR });
const { session } = agent;
const sessionId = session.id;
const read = async endpoint => {
  const reply = await rig.call(endpoint, { sessionId });
  assert.equal(reply.ok, true, JSON.stringify(reply));
  return reply.value;
};
await untilLive(rig.call, sessionId);

const expected = [];
let leaps = 0;
for (const epoch of [0, 1]) {
  let lap = 0;
  for (let n = 0; n < TURNS_PER_EPOCH; n += 1) {
    await turnOf(agent, rig.llm, 'a new turn');
    if (n === 1) {
      const main = session.snapshotEvents().findLast(event => event.type === 'assistant/message');
      assert.equal(main.data.usage, undefined, 'the committed call reported no usage');
    }
    const { payload: { lamp, L, bDefault, segment, rateLamp } } = await read('status');
    assert.equal(segment, epoch);
    const pulse = rateLamp.lastStopEvent;
    if (pulse === undefined) continue;
    if (pulse.billCount > lap + 1) leaps += 1;
    lap = pulse.billCount;
    expected.push({ epoch, lap, lamp, L, bDefault, u: rateLamp.u, br: rateLamp.br, calls: n + 1 });
  }
  assert.ok(lap > 0, `the real wallet reminded in segment ${epoch}`);
  if (epoch === 0) {
    callsBeforeClear = rig.adapter.requests.length;
    assert.ok(clearSurface({ session, meter: rig.ctx.tokenMeter, kit: { CompactionId, compactCheckpointSource, createUserMessage: rig.llm.createUserMessage }, commandId: 'wallet-clear', token: 'new epoch' }));
  }
}
assert.ok(leaps > 0, 'at least one call crossed several laps');
const live = (await read('inner-monitor')).walletAlerts;
assert.ok(Array.isArray(live) && live.length > 0, 'SW Events includes the reminders the Dock received');
assert.deepEqual(live.map(({ id, time, ...readings }) => readings), expected, 'one row per real pulse, not per lap crossed');
assert.ok(live.every(({ id, time }, i) => Number.isFinite(time) && (i === 0 || id > live[i - 1].id)), 'the native log supplies time and sequence');
await rig.ctx.sessions.flush(session);
await rig.ctx.fiber.dispose();

rig = await mount();
assert.equal(rig.ctx.sessions.get(sessionId), undefined, 'the session is not held on the cold read');
assert.deepEqual((await read('inner-monitor')).walletAlerts, live, 'the cold list does not re-measure or fill in more reminders');
await untilLive(rig.call, sessionId);
assert.deepEqual((await read('inner-monitor')).walletAlerts, live, 'bootstrapping measurement does not backfill the log');
await rig.ctx.fiber.dispose();
