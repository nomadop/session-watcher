// lib/harness/claude-code/measurement-projection.js — Claude Code Measurement Projection.
// A thin Adapter: the Segment Telemetry sidecar, the pricing of the attribution facts and the mapping to MeasurementRecords
// live in `lib/measurement-projection.js`. What it adds is this host's own — the checks on the functions its composition
// injects, the model policy it prices under, the task-notification observation it answers before delegating, and its
// diagnostic scope and capture labels.

import { createMeasurementProjection } from '../../measurement-projection.js';

function invariant(ok, message) {
  if (!ok) throw new Error(`claude code measurement projection invariant: ${message}`);
}

export function createClaudeCodeMeasurementProjection({
  resolveModelPolicy,
  isLoadHandoffTool,
  interpretTaskNotification,
  valueFiles,
  lazyValues = null,
  readings,
} = {}) {
  invariant(typeof resolveModelPolicy === 'function', 'resolveModelPolicy must be a function');
  invariant(typeof isLoadHandoffTool === 'function', 'isLoadHandoffTool must be a function');
  invariant(typeof interpretTaskNotification === 'function', 'interpretTaskNotification must be a function');

  const shared = createMeasurementProjection({
    scope: 'claude-code-measurement-projection',
    context: { resolveModelPolicy },
    captureSources: { live: 'cc-live', replay: 'cc-replay' },
    isLoadHandoffTool,
    valueFiles,
    lazyValues,
    readings,
  });

  function project(observation, frameCtx) {
    if (observation?.type === 'task-notification') {
      // A sub-agent completion notice is residual evidence on its own, with no tool use to correlate and
      // no step whose telemetry it belongs to.
      const interpreted = interpretTaskNotification(observation);
      return {
        records: [
          ...interpreted.effects.map(effect => ({ type: 'effect', ...effect })),
          ...interpreted.residuals.map(residual => ({ type: 'residual', ...residual })),
        ],
        diagnostics: [],
      };
    }
    return shared.project(observation, frameCtx);
  }

  return { project, projectFact: shared.projectFact, finishSegment: shared.finishSegment };
}
