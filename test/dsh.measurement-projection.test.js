// DSH Measurement Projection: the thin Adapter over the shared Measurement Projection, driven beside the Surface Projection that
// completes its calls, over the DSH profile and the observations the DSH reducer produces from synthetic event sequences.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';

import { reduceDshEvent, reduceDshSnapshot } from '../lib/harness/dsh/transcript-observation.js';
import { modelPolicyFor } from '../lib/model-policy.js';
import { DEFAULT_CACHE_TTL } from '../lib/constants.js';
import { assistantMessage, toolResult, reusedCallIdAcrossSteps, REUSED_CALL_ID_FILES } from './helpers/dsh-events.js';
import {
  MODEL, dshObservations, dshRig, filesUnder, readResultText,
} from './helpers/attribution-fixtures.js';

// The files the log of the reused call id reads, under the session directory the Projection is built with.
const rig = dshRig({ files: filesUnder('/repo', REUSED_CALL_ID_FILES), cwd: '/repo' });
const resolveModelPolicy = modelId => modelPolicyFor(modelId, DEFAULT_CACHE_TTL);

const makeProjection = () => rig.paired({ resolveModelPolicy });

const recordsOf = (projection, observations) =>
  observations.flatMap(observation => projection.project(observation).records);

const SKILL_TEXT = ['<skill_content name="tdd">', '# Test-Driven Development', 'Red, then green.', '</skill_content>']
  .join('\n');

describe('DSH Measurement Projection', () => {
  test('finishSegment stamps dsh-live and dsh-replay', () => {
    const closed = { segment: 0, steps: [] };
    assert.equal(makeProjection().finishSegment(closed, { captureMode: 'live' }).artifact.captureSource, 'dsh-live');
    assert.equal(makeProjection().finishSegment(closed, { captureMode: 'replay' }).artifact.captureSource,
      'dsh-replay');
  });

  test('a task-notification observation is an invariant failure here', () => {
    assert.throws(() => makeProjection().measurement.project({ type: 'task-notification', text: 'finished' }),
      /^Error: dsh measurement projection invariant: unsupported observation type: task-notification$/);
  });

  test('a skill result completes its call and a later skill payload observation produces nothing', () => {
    const projection = makeProjection();
    const issued = reduceDshEvent(assistantMessage({
      toolCalls: [{ id: 'call_skill', name: 'skill', arguments: JSON.stringify({ name: 'tdd' }) }],
    })).observations;
    const answered = reduceDshEvent(toolResult({ callId: 'call_skill', text: SKILL_TEXT })).observations;
    const effects = recordsOf(projection, [...issued, ...answered]).filter(record => record.type === 'effect');
    assert.deepEqual(effects.flatMap(effect => effect.impacts.map(impact => impact.resourceKey)), ['skill:tdd']);

    const { toolUseId } = issued.find(observation => observation.type === 'tool-use');
    const late = projection.project({ type: 'skill-payload', toolUseId, text: 'late payload', sourceOrdinal: 1e6 });
    assert.deepEqual([late.records, late.diagnostics, late.facts], [[], [], []], 'a payload no call awaits states no fact either');
  });

  test('a provider call id reused across steps completes two calls', () => {
    const projection = makeProjection();
    const observations = reduceDshSnapshot(reusedCallIdAcrossSteps()).batches.flat();
    const effects = recordsOf(projection, observations).filter(record => record.type === 'effect');
    assert.deepEqual(effects.flatMap(effect => effect.impacts.map(impact => impact.resourceKey)),
      ['/repo/src/a.js', '/repo/src/b.js']);
  });

  test('the diagnostic scope is dsh-measurement-projection', () => {
    const { artifact, diagnostics } = makeProjection().finishSegment({ segment: 0, steps: null });
    assert.equal(artifact, null);
    assert.deepEqual(diagnostics.map(({ scope, code }) => ({ scope, code })),
      [{ scope: 'dsh-measurement-projection', code: 'segment_telemetry_join_failed' }]);
  });

  test('the tool a profile names as loading a handoff gives its step the token its input carries', () => {
    const projection = makeProjection();
    const issued = reduceDshEvent(assistantMessage({
      toolCalls: [{ id: 'call_load', name: 'mcp__plugin_session-watcher_session-watcher__load_handoff', arguments: JSON.stringify({ load_token: 'tk-1' }) }],
    })).observations;
    const stepId = issued.find(observation => observation.type === 'tool-use').messageId;
    recordsOf(projection, issued);
    const { payload } = projection.finishSegment({ segment: 1, steps: [{ id: stepId, foldedSeq: 1, timestamp: 1, usage: { input: 1, output: 1, cacheRead: 1, cacheWrite: 1 } }] }, { captureMode: 'live' }).artifact;
    assert.deepEqual(payload.steps.map(step => [step.toolCalls, step.loadToken]), [[1, 'tk-1']]);
  });

  describe('per-point file values', () => {
    const FILES = { 'src/a.js': ['one', 'two', 'three'] };
    const usage = { type: 'usage', messageId: 'step-1', model: MODEL, timestamp: 1, sourceOrdinal: 1e6, usage: { input: 1, output: 1, cacheRead: 1, cacheWrite: 1 } };

    test('a read and a skill load make one file-values record before the step, which holds the file and not the skill', () => {
      const valued = dshRig({ files: filesUnder('/repo', FILES), cwd: '/repo' });
      const projection = valued.paired({ resolveModelPolicy: valued.context.resolveModelPolicy, valueFiles: valued.valueFiles });
      const read = dshObservations({
        name: 'read', args: { file_path: 'src/a.js' }, text: readResultText('/repo/src/a.js', FILES['src/a.js']), callId: 'call_1',
      });
      const skill = dshObservations({ name: 'skill', args: { name: 'tdd' }, text: SKILL_TEXT, callId: 'call_2' });
      const records = recordsOf(projection, [read.use, read.result, skill.use, skill.result, usage]);

      assert.deepEqual(records.map(record => record.type), ['effect', 'residual', 'effect', 'file-values', 'step']);
      const { values } = records.find(record => record.type === 'file-values');
      // '/repo/src/a.js (total lines: 3)\n1: one\n2: two\n3: three' is 54 characters, at MODEL's 4 to the token.
      assert.deepEqual(values, [{ resourceKey: '/repo/src/a.js', R: 54 / 4, S: 54 / 4, B: 54 / 4, A: 54 / 4 }]);
    });
  });
});
