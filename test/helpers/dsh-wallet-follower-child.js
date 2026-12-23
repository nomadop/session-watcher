// test/helpers/dsh-wallet-follower-child.js — the wallet clock's follow of a restamped budget through the shipped host entry over the real DSH loop (`dsh-shipped-loop.js`), run in a fresh Node process by `test/dsh.wallet-follower.integration.test.js`.
// The process starts with `HOME`, `DSH_HOME` and `TMPDIR` inside the fixture the parent made. A scenario that fails an assertion exits non-zero with it on stderr; what it writes to stdout is the evidence the case reports.
// A scenario runs two arms, each a session of its own over the same path and the same scripted replies: the arm whose switch is on takes its scores from the calibration's frozen reply at the call the calibration chose; the other takes the same batch through the real `user-overrides` RPC at that same call boundary, with the follow off. The batch lowers the one big resource to N, so every call before it is re-priced against a far smaller baseline.
import assert from 'node:assert/strict';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { mountShippedLoop, turnOf, untilLive } from './dsh-shipped-loop.js';

const [scenario] = process.argv.slice(2);
const ROOT = realpathSync(process.env.TMPDIR);
const ROUTE = { provider: 'mock', model: 'follower-model' };
const DIR = join(ROOT, 'follower');
const BIG = join(DIR, 'big.txt');
mkdirSync(DIR, { recursive: true });
writeFileSync(BIG, `${Array.from({ length: 1000 }, (_, index) => `big line ${index + 1} ${'x'.repeat(30)}`).join('\n')}\n`);

// The stock each main call reports: the dead weight on the first, the file's own weight on the call after its read, and a fixed growth on every call after.
const DEAD_STOCK = 3_000;
const FILE_STOCK = 16_000;
const GROWTH = 800;
const stockAt = n => (n === 1 ? DEAD_STOCK : DEAD_STOCK + FILE_STOCK + (n - 2) * GROWTH);
// The calls the session takes before the switch is saved on: the calibration then counts its interval from its first judgement, so the batch lands on a long history of settled calls.
const SAVED_AFTER = 10;
// The most calls an arm takes after the batch before its first reminder; an arm that reaches none fails.
const CALLS_AFTER_AT_MOST = 40;
const BATCH = { [BIG]: 'N' };
const FROZEN_REPLY = JSON.stringify({ scores: BATCH });

const textsIn = message => (message.content ?? []).filter(block => block.type === 'text').map(block => block.text).join('\n');
const usageChunk = n => ({ type: 'usage', usage: { inputTokens: 0, outputTokens: 10, cacheReadTokens: stockAt(n), cacheWriteTokens: 0 } });

// The first turn asks to read the big file; every other turn answers with text.
function reply(n, options) {
  const asked = options.messages.findLast(message => message.source?.kind === 'user');
  if (n === 1 && /^read /.test(textsIn(asked ?? {}))) {
    const args = JSON.stringify({ file_path: BIG });
    return { chunks: [
      { type: 'block-start', index: 0, blockType: 'tool-call' },
      { type: 'tool-call-delta', index: 0, id: 'read-big', name: 'read', argumentsDelta: args },
      { type: 'block-end', index: 0, block: { type: 'tool-call', id: 'read-big', name: 'read', arguments: args } },
      usageChunk(n),
      { type: 'finish', reason: { kind: 'tool-calls' } },
    ] };
  }
  return { chunks: [
    { type: 'block-start', index: 0, blockType: 'text' },
    { type: 'text-delta', index: 0, text: 'work' },
    { type: 'block-end', index: 0, block: { type: 'text', text: 'work' } },
    usageChunk(n),
    { type: 'finish', reason: { kind: 'stop' } },
  ] };
}

const requestsOf = (adapter, kind) => adapter.requests.filter(request => request.kind === kind);
const GATE_RECORD = 'plugin:session-watcher/inner-call';
const gateVerdictsOf = session => session.snapshotEvents().filter(event => event.type === GATE_RECORD && event.data.purpose === 'handoff-gate').map(event => event.data.gateVerdict);

/**
 * One arm, whose rig is disposed before it answers. `saveAt` is the switch the arm saves on after `SAVED_AFTER` calls, none for the arm whose switch stays off. `cut` is the number of main calls the batch follows: the arm whose calibration chooses it leaves it null and reports it, and with a `cut` the arm applies the batch through the RPC at that boundary.
 * With `judged` the arm takes one more turn after its first reminder, the step at which the gate judges it.
 * It answers the reading just before the batch, the reading after each call from the batch on, the position of the first reminder among them, the records and tiers it holds there and, with `judged`, what the gate did.
 */
// An arm saves the calibration off unless its settings say otherwise, so only the switch a scenario turns on follows.
async function arm({ name, settings = { bucketScoreCalibration: false }, saveAt = null, cut = null, judged = false }) {
  let chosen = null;
  let before = null;
  let rig;
  let sessionId;
  const mains = () => requestsOf(rig.adapter, 'main').length;
  const read = async () => {
    const { payload } = (await rig.call('status', { sessionId })).value;
    const { rentMeter, lastStopEvent } = payload.rateLamp;
    return {
      segment: payload.segment, L: payload.L, bDefault: payload.bDefault, lamp: payload.lamp,
      interval: rentMeter.backstopInterval, phase: rentMeter.backstopLapCount + rentMeter.depthProgress, lap: lastStopEvent?.billCount ?? 0,
    };
  };
  const alertsOf = async () => (await rig.call('inner-monitor', { sessionId })).value.walletAlerts;
  // The calibration's request is made at the step before main call `chosen + 1`: what the session reads then is what its batch lands on.
  rig = await mountShippedLoop({
    tools: true, persistence: true, settings, reply,
    score: async () => {
      chosen = mains();
      before = await read();
      return FROZEN_REPLY;
    },
  });
  const agent = await rig.harness.create(`follower-${name}-${Date.now().toString(16)}`, ROUTE, { cwd: DIR });
  sessionId = agent.session.id;
  await untilLive(rig.call, sessionId);
  await turnOf(agent, rig.llm, 'read the big file');
  while (mains() < SAVED_AFTER) await turnOf(agent, rig.llm, 'a plain turn');
  if (saveAt !== null) await rig.save(saveAt);

  if (cut === null) {
    // The turn the request falls in is the first call after the batch.
    for (let turns = 0; chosen === null; turns += 1) {
      assert.ok(turns <= 2 * SAVED_AFTER + 40, `${name}: the calibration asked within its interval`);
      await turnOf(agent, rig.llm, 'a plain turn');
    }
    assert.equal(requestsOf(rig.adapter, 'score').length, 1, `${name}: one calibration request`);
  } else {
    while (mains() < cut) {
      await turnOf(agent, rig.llm, 'a plain turn');
      assert.equal(requestsOf(rig.adapter, 'score').length, 0, `${name}: no calibration request with the switch off`);
    }
    before = await read();
    const { payload } = (await rig.call('user-overrides', { sessionId, scores: BATCH })).value;
    assert.equal(payload.changed, true, `${name}: the RPC applied the batch`);
    chosen = cut;
    await turnOf(agent, rig.llm, 'a plain turn');
  }
  assert.equal(before.lap, 0, `${name}: no reminder before the batch`);
  assert.ok(before.phase > 0, `${name}: the clock has history before the batch`);

  const after = [];
  for (;;) {
    const reading = await read();
    after.push(reading);
    if (reading.lap > 0) break;
    assert.ok(after.length < CALLS_AFTER_AT_MOST, `${name}: a reminder within ${CALLS_AFTER_AT_MOST} calls of the batch`);
    await turnOf(agent, rig.llm, 'a plain turn');
  }
  assert.equal(mains(), chosen + after.length, `${name}: the readings are the calls from the batch on`);
  const alerts = await alertsOf();
  const tiers = (await rig.call('score-candidates', { sessionId })).value.payload.candidates.map(({ key, tier }) => [key, tier]);
  const gate = { requests: requestsOf(rig.adapter, 'gate').length, verdicts: [] };
  if (judged) {
    await turnOf(agent, rig.llm, 'the step that judges the reminder');
    gate.requests = requestsOf(rig.adapter, 'gate').length;
    gate.verdicts = gateVerdictsOf(agent.session).map(({ decision }) => decision);
  }
  await rig.ctx.fiber.dispose();
  return { cut: chosen, before, after, first: after.length, alerts, tiers, gate };
}

// What the two arms share: the cut, the clock before the batch, the stock and baseline each call after it settles at, and the tiers the batch left.
function assertSameBatch(on, off) {
  assert.equal(off.cut, on.cut, 'the arms take the batch at the same main call');
  assert.deepEqual(off.before, on.before, 'the arms hold the same clock before the batch');
  const common = Math.min(on.after.length, off.after.length);
  const settledOf = ({ after }) => after.slice(0, common).map(({ L, bDefault, interval }) => ({ L, bDefault, interval }));
  assert.deepEqual(settledOf(off), settledOf(on), 'the calls after the batch settle the same stock against the same baseline');
  assert.deepEqual([on.tiers, off.tiers], [[[BIG, 'N']], [[BIG, 'N']]]);
}

// The same batch at the same boundary brings the first reminder earlier on the arm that follows, its clock ahead of the other's at every call until it, and each arm's one record at its first reminder reads the firing call.
function assertFollows(on, off) {
  assertSameBatch(on, off);
  assert.ok(on.first < off.first, `the arm that follows reminds at call ${on.first} after the batch, the other at ${off.first}`);
  for (let i = 0; i < on.first; i += 1) assert.ok(on.after[i].phase > off.after[i].phase, `call ${i + 1} after the batch: the following clock is ahead`);
  for (const { alerts, after, first } of [on, off]) {
    assert.equal(alerts.length, 1, 'one record for the first reminder');
    const at = after[first - 1];
    assert.deepEqual(
      { epoch: alerts[0].epoch, lap: alerts[0].lap, lamp: alerts[0].lamp, L: alerts[0].L, bDefault: alerts[0].bDefault },
      { epoch: at.segment, lap: at.lap, lamp: at.lamp, L: at.L, bDefault: at.bDefault },
      'the record reads the firing call',
    );
  }
}

const SCENARIOS = {
  // The calibration's own reply with the switch saved on, against the same batch by RPC with it off.
  async 'follows-the-calibration'() {
    const on = await arm({ name: 'on', saveAt: { bucketScoreCalibration: true } });
    const off = await arm({ name: 'off', cut: on.cut });
    assertFollows(on, off);
    console.log(JSON.stringify({ cut: on.cut, on: on.first, off: off.first }));
  },

  // The auto handoff on over a saved calibration switch that is off follows the same. Its gate judges the reminder at the next step and answers not to hand off, the policy of the arm that has no gate.
  async 'follows-the-auto-handoff'() {
    const on = await arm({ name: 'auto', settings: { bucketScoreCalibration: false }, saveAt: { autoHandoff: true }, judged: true });
    const off = await arm({ name: 'off', cut: on.cut });
    assertFollows(on, off);
    assert.deepEqual(on.gate, { requests: 1, verdicts: ['CONTINUE'] }, 'the gate judged the reminder once and answered not to hand off');
    assert.equal(off.gate.requests, 0, 'the arm with the switch off has no gate');
    console.log(JSON.stringify({ cut: on.cut, on: on.first, off: off.first }));
  },
};

const run = SCENARIOS[scenario];
assert.ok(run, `unknown scenario ${scenario}`);
await run();
