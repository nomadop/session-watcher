// A real `SessionWatcher` over the DSH interpreter on an in-memory tree, a Store in memory and an Engine that lists the records it takes; the frames and the surface items are authored.
import { SessionWatcher } from '../../lib/session-watcher.js';
import { createMeasurementEngine } from '../../lib/measurement/engine.js';
import { createDshMeasurementProjection } from '../../lib/harness/dsh/measurement-projection.js';
import { modelPolicyFor } from '../../lib/model-policy.js';
import { openStore } from '../../lib/store.js';
import { CWD, MODEL, dshRig, resolveModelPolicy } from './attribution-fixtures.js';
import { FILES } from './surface-frames.js';

export const usage = (sourceOrdinal, stock, model = MODEL) => ({
  type: 'usage', messageId: `usage-${sourceOrdinal}`, model, usage: { input: 3, output: 4, cacheRead: stock - 100, cacheWrite: 100 },
  sourceOrdinal, sourceEntryId: String(sourceOrdinal), timestamp: 1, provenance: 'assistant',
});

export function build({ files = FILES, workingTree } = {}) {
  const rig = dshRig({ files, workingTree });
  const store = openStore(':memory:');
  const ingested = [];
  const watcher = new SessionWatcher({
    sessionId: 'sid-restate', sourceLocator: 'sid-restate', projectId: CWD, projectRoot: CWD, turnNotesRoot: '/state/turn-notes',
    handoffComposition: {}, loaderVersion: '1.0.0', store,
    dialogueSource: { read: async () => ({ status: 'unavailable', observations: [] }) }, dialogueProjection: {},
    createEngine: ({ resolveModelPolicy }) => {
      const engine = createMeasurementEngine({ resolveModelPolicy });
      return new Proxy(engine, {
        get(target, property) {
          if (property === 'ingest') return (records) => { ingested.push(...records); return target.ingest(records); };
          const member = target[property];
          return typeof member === 'function' ? member.bind(target) : member;
        },
      });
    },
    createMeasurementProjection: (_locator, resolveModelPolicy, readings) => createDshMeasurementProjection({
      resolveModelPolicy, ...rig.interpreters, valueFiles: rig.valueFiles, lazyValues: rig.lazyValues, readings,
    }),
    createSurfaceProjection: rig.createSurfaceProjection,
    // The ctp of each model of the rig, with the calibration version the watcher asks of a policy.
    modelPolicyFor: (model) => {
      const policy = modelPolicyFor(model);
      return { ...policy, ctp: { ...policy.ctp, ...resolveModelPolicy(model).ctp } };
    },
    now: () => 1000,
  });
  const frame = (batches, surface = []) => ({ transition: 'append', batches, surface, sourceObserved: true, captureMode: 'live' });
  // What the Engine took while `run` applied one frame, in order.
  const recordsOf = async (run) => {
    const before = ingested.length;
    await run();
    return ingested.slice(before);
  };
  // A frame applied at once, or prepared and committed as the host does with a frame whose points may wait for a grammar.
  const apply = (batches, surface) => watcher.applyHarnessFrame(frame(batches, surface));
  const applyPrepared = async (batches, surface) => {
    const { wait, commit } = watcher.prepareHarnessFrame(frame(batches, surface));
    await wait;
    return commit();
  };
  return { watcher, store, rig, ingested, frame, recordsOf, apply, applyPrepared };
}
