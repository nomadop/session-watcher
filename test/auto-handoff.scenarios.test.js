// The scenario table of the automatic handoff (`test/helpers/handoff-scenarios.js`) as the shared policy reads it: neutral facts and the decisions expected at each checkpoint, no host in sight.
// The table is the data a policy is run over: this file holds the shape every row keeps and runs the shared policy over each row's facts, and each host's translation test (`test/dsh.handoff-translation.test.js`) holds the table to the host's own log.
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  SCENARIOS, assertScenarioShape, calibrationRunOf, decisionsOf, factsAt, runScenario, viewOfFacts,
} from './helpers/handoff-scenarios.js';
import { BUCKET_SCORE_INTERVAL_CALLS } from '../lib/auto-handoff/calibration.js';

for (const scenario of SCENARIOS) {
  test(`scenario ${scenario.id} is a row of the table: known facts in log order, ascending checkpoints and the decisions the table names`, () => {
    assertScenarioShape(scenario);
  });
}

for (const scenario of SCENARIOS) {
  test(`scenario ${scenario.id} is the decisions of the shared policy over its facts: ${scenario.name}`, () => {
    const viewAt = checkpoint => viewOfFacts(factsAt(scenario, checkpoint), checkpoint.nodes, { inherited: checkpoint.inherited, delivered: checkpoint.delivered });
    runScenario(scenario, {
      decide: checkpoint => decisionsOf(viewAt(checkpoint), { eligible: checkpoint.eligible, settings: checkpoint.settings, runtime: checkpoint.runtime }),
      calibrate: calibrationRunOf(viewAt),
    });
  });
}

test('a fall in the main calls of an epoch keeps the progress the calibration clock has made: neither cleared nor due any earlier, and nothing runs backwards after it', () => {
  const view = viewOfFacts([], [], {});
  // A clock taken to 10 calls of its epoch with growth it has not judged, then stepped at the calls asked for.
  const clockAtTen = () => {
    const run = calibrationRunOf(() => view);
    const at = (calls, resources = 21_000) => run({ at: calls, calibration: { calls, reading: { B: 10_000 + resources, resources, L: 80_000, cRatio: 12.5, mfLocal: 0.5 }, port: 'answered' } });
    assert.equal(at(0, 20_000), null);
    assert.equal(at(10), null);
    const share = () => run.clock().judged - run.clock().anchor;
    return { at, share, progress: () => ({ share: share(), extra: run.clock().extra, unscored: run.clock().unscored }) };
  };
  // The calls a clock at `calls` still takes to be due, at most the interval, nothing it holds running backwards on the way.
  const callsToDue = ({ at, progress }, calls) => {
    for (let taken = 1; taken <= BUCKET_SCORE_INTERVAL_CALLS; taken += 1) {
      const before = progress();
      if (at(calls + taken) === 'clock') return taken;
      assert.ok(progress().extra >= before.extra && progress().unscored >= before.unscored, `nothing runs backwards at ${calls + taken}`);
    }
    assert.fail(`not due within ${BUCKET_SCORE_INTERVAL_CALLS} calls after ${calls}`);
  };

  const fallen = clockAtTen();
  const before = fallen.progress();
  assert.ok(before.share === 10 && before.extra > 0 && before.unscored > 0, `the growth fills the clock: ${JSON.stringify(before)}`);
  assert.equal(fallen.at(7), null);
  assert.deepEqual(fallen.progress(), before);
  const owed = callsToDue(clockAtTen(), 10);
  assert.ok(owed > 1, `not yet due at the fall: ${owed}`);
  assert.equal(callsToDue(fallen, 7), owed, 'due after as many calls as without the fall');
});

test('the scenarios are told apart by id', () => {
  assert.equal(new Set(SCENARIOS.map(({ id }) => id)).size, SCENARIOS.length);
});

test('a row that is not shaped as the table says is refused', () => {
  const row = SCENARIOS[1];
  const refused = {
    'a fact of a type the policy does not read': { ...row, facts: [{ type: 'text', sourceOrdinal: 0, text: 'x' }] },
    'a fact with a field its type does not name': { ...row, facts: [{ type: 'epoch-boundary', sourceOrdinal: 0, extra: true }] },
    'facts out of log order': { ...row, facts: [row.facts[1], row.facts[0]] },
    'checkpoints out of order': { ...row, checkpoints: [row.checkpoints[1], row.checkpoints[0]] },
    'a surface node past the checkpoint': { ...row, checkpoints: [{ ...row.checkpoints[0], nodes: [row.checkpoints[0].at + 1] }] },
    'a decision the table does not name': { ...row, checkpoints: [{ ...row.checkpoints[0], expect: { phase: 'none' } }] },
    'an inherited prefix that is no count': { ...row, checkpoints: [{ ...row.checkpoints[0], inherited: -1 }] },
    'no host named': { ...row, hosts: undefined },
    'a host the table does not name': { ...row, hosts: 'codex' },
  };
  for (const [label, scenario] of Object.entries(refused)) assert.throws(() => assertScenarioShape(scenario), label);
});
