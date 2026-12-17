// lib/harness/dsh/measurement-projection.js — DSH Measurement Projection.
// A thin Adapter: the Segment Telemetry sidecar, the pricing of the attribution facts and the mapping to MeasurementRecords
// live in `lib/measurement-projection.js`. What it adds is this host's own — which tool loads a handoff, the model policy it
// prices under, and its diagnostic scope and capture labels.

import { createMeasurementProjection } from '../../measurement-projection.js';

function invariant(ok, message) {
  if (!ok) throw new Error(`dsh measurement projection invariant: ${message}`);
}

export function createDshMeasurementProjection({
  resolveModelPolicy,
  isLoadHandoffTool,
  valueFiles,
  lazyValues = null,
  readings,
} = {}) {
  invariant(typeof isLoadHandoffTool === 'function', 'isLoadHandoffTool must be a function');

  return createMeasurementProjection({
    scope: 'dsh-measurement-projection',
    context: { resolveModelPolicy },
    captureSources: { live: 'dsh-live', replay: 'dsh-replay' },
    isLoadHandoffTool,
    valueFiles,
    lazyValues,
    readings,
  });
}
