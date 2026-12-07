// test/helpers/dsh-reminder-cadence-child.js — the shipped entry's reminder cadence setting over the real loop, one scenario of `test/dsh.reminder-cadence.integration.test.js`: a control session never sees a save; a subject session starts under the default cadence, the user saves another mid-epoch, and its next Context Epoch is compared with the control's, call by call, over the same replies.
import assert from 'node:assert/strict';
import { clearSurface } from '../../dsh/src/continue.js';
import { fromCheckout, mountShippedLoop, turnOf, untilLive } from './dsh-shipped-loop.js';

const { CompactionId, compactCheckpointSource } = await fromCheckout('packages/compaction/compaction/lib/index.js');
const TURNS_PER_EPOCH = 14;
const SAVED_AFTER = 7;
const AGGRESSIVE = { id: 'F200', scale: 1 / 2 };
const callsBeforeClear = new Map();
const rig = await mountShippedLoop({
  persistence: true,
  reply: (n, { sessionId }) => {
    const stock = 1_000 + (n - (callsBeforeClear.get(sessionId) ?? 0) - 1) * 10_000;
    return { chunks: [
      { type: 'block-start', index: 0, blockType: 'text' },
      { type: 'text-delta', index: 0, text: 'work' },
      { type: 'block-end', index: 0, block: { type: 'text', text: 'work' } },
      { type: 'usage', usage: { inputTokens: 0, outputTokens: 10, cacheReadTokens: stock, cacheWriteTokens: 0 } },
      { type: 'finish', reason: { kind: 'stop' } },
    ] };
  },
});
const kit = { CompactionId, compactCheckpointSource, createUserMessage: rig.llm.createUserMessage };

const read = async (sessionId, endpoint) => {
  const reply = await rig.call(endpoint, { sessionId });
  assert.equal(reply.ok, true, JSON.stringify(reply));
  return reply.value;
};

// A live session on the mock route.
async function newSession(name) {
  const agent = await rig.harness.create(name, { provider: 'mock', model: 'wallet-model' }, { cwd: process.env.TMPDIR });
  await untilLive(rig.call, agent.session.id);
  return agent;
}

// `count` turns of `agent`, each followed by what the status shows: the epoch, the lap the last reminder reached, the interval the rent meter shows and the clock's phase, the laps it has completed and the fraction of the next.
async function turns(agent, count, readings) {
  for (let i = 0; i < count; i += 1) {
    await turnOf(agent, rig.llm, 'a new turn');
    const { payload: { segment, rateLamp } } = await read(agent.session.id, 'status');
    const { backstopInterval, backstopLapCount, depthProgress } = rateLamp.rentMeter;
    readings.push({ segment, lap: rateLamp.lastStopEvent?.billCount ?? 0, interval: backstopInterval, phase: backstopLapCount + depthProgress });
  }
}

const newEpoch = (agent, commandId) => {
  callsBeforeClear.set(agent.session.id, rig.adapter.requests.filter(request => request.kind === 'main' && request.sessionId === agent.session.id).length);
  assert.ok(clearSurface({ session: agent.session, meter: rig.ctx.tokenMeter, kit, commandId, token: 'new epoch' }));
};

const control = await newSession('cadence-control');
const first = [];
const second = [];
await turns(control, TURNS_PER_EPOCH, first);
newEpoch(control, 'control-clear');
await turns(control, TURNS_PER_EPOCH, second);

const subject = await newSession('cadence-subject');
const before = [];
const during = [];
const after = [];
await turns(subject, SAVED_AFTER, before);
assert.ok(before.at(-1).interval !== null, 'the epoch has measured a reliable frame before the save');
await rig.save({ reminderCadence: AGGRESSIVE.id });
await turns(subject, TURNS_PER_EPOCH - SAVED_AFTER, during);
assert.deepEqual([...before, ...during], first, 'an epoch that had locked its cadence before the save is unchanged by it');
newEpoch(subject, 'subject-clear');
await turns(subject, TURNS_PER_EPOCH, after);

assert.ok(after.every(({ segment }) => segment === 1) && second.every(({ segment }) => segment === 1));
for (const [i, reading] of after.entries()) {
  if (reading.interval === null || second[i].interval === null) continue;
  assert.ok(Math.abs(reading.interval - AGGRESSIVE.scale * second[i].interval) < 1e-9, `call ${i}: the new epoch shows the saved cadence's interval`);
}
// The same replies settled at half the interval fill the clock twice as fast, so the phase the epoch has reached at each call is the control's times the cadence's frequency.
let compared = 0;
for (const [i, reading] of after.entries()) {
  if (reading.phase === 0 || second[i].phase === 0) continue;
  compared += 1;
  assert.ok(Math.abs(reading.phase / second[i].phase - 1 / AGGRESSIVE.scale) < 1e-6, `call ${i}: the new epoch settles at the saved cadence's interval, ${reading.phase} against ${second[i].phase}`);
}
assert.ok(compared > 0, 'some call has a phase to compare');
const firstLap = readings => readings.findIndex(({ lap }) => lap > 0);
assert.ok(second.some(({ lap }) => lap > 0), 'the control epoch reminds');
assert.ok(firstLap(after) !== -1 && firstLap(after) <= firstLap(second), 'the first reminder comes no later under the saved cadence');
assert.ok(after.at(-1).lap > second.at(-1).lap, 'the saved cadence crosses more laps over the same replies');

const alerts = (await read(subject.session.id, 'inner-monitor')).walletAlerts;
const logged = alerts.filter(({ epoch }) => epoch === 1).map(({ lap }) => lap);
const reached = [...new Set(after.map(({ lap }) => lap).filter(lap => lap > 0))];
assert.deepEqual(logged, reached, 'the new epoch wrote one reminder record for each pulse it reached');
await rig.ctx.fiber.dispose();
