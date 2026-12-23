// dsh/src/composition.js — the one composition of a DSH session's `SessionWatcher`.
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { SessionWatcher } from '../../lib/session-watcher.js';
import { createHandoffComposition } from '../../lib/handoff.js';
import { createMeasurementEngine } from '../../lib/measurement/engine.js';
import { effectiveModelPolicyFor } from '../../lib/pricing-store.js';
import { resolveProjectKey } from '../../lib/project-key.js';
import { PLUGIN_VERSION } from '../../lib/version.js';
import { ATTRIBUTION_LIMITS } from '../../lib/constants.js';
import { createResourceAttribution } from '../../lib/resource-attribution.js';
import { createToolEvidenceInterpreter } from '../../lib/tool-evidence.js';
import { createSurfaceProjection } from '../../lib/surface-projection.js';
import { createRecallProjection } from '../../lib/inner-seal/recall-projection.js';
import { createFileValues } from '../../lib/file-valuation.js';
import { readableTextOf } from '../../lib/working-tree-text.js';
import { createDshDialogueSource } from '../../lib/harness/dsh/dialogue-source.js';
import { createDshDialogueProjection } from '../../lib/harness/dsh/history-turn-rules.js';
import { createDshMeasurementProjection } from '../../lib/harness/dsh/measurement-projection.js';
import { stateSameOf } from '../../lib/harness/dsh/carrier-table.js';
import { createDshSourceDriver } from '../../lib/harness/dsh/source-driver.js';
import { createSurfaceFacts } from '../../lib/harness/dsh/surface-facts.js';
import { dshToolEvidenceProfile } from '../../lib/harness/dsh/tool-evidence-profile.js';
import { nodeWorkingTree } from './node-working-tree.js';

export { nodeWorkingTree };

/** The Turn Notes root the host binds: under the system temp directory, which DSH's `workspace-write` sandbox admits. */
export const DSH_TURN_NOTES_ROOT = join(tmpdir(), 'session-watcher', 'turn-notes');

// What the two projections are built with and the capture-time keys of Turn History: the one attribution interpreter
// over a matcher that reads `workingTree`, the process's Node tree when none is handed over, which the Surface Projection
// matches calls with; the matcher and the interpreter take the same limits, and the keys at capture resolve a relative path against the
// session's directory as the interpreter does. The per-point file estimates read the same tree and take their structure model from `symbols`
// when a port is given (`createFileValues`), beside which `onDiagnostic` takes each tree the port could not give.
function interpretersFor({ workingTree, cwd, symbols, onDiagnostic }) {
  const tree = workingTree ?? nodeWorkingTree();
  const attribution = createResourceAttribution({ workingTree: tree, limits: ATTRIBUTION_LIMITS });
  const interpreter = createToolEvidenceInterpreter({
    attribution, profile: dshToolEvidenceProfile, limits: ATTRIBUTION_LIMITS,
  });
  const { valueFiles, lazy, selectedLinesOf } = createFileValues({ tree, symbols, limits: ATTRIBUTION_LIMITS, onDiagnostic });
  return {
    valueFiles,
    lazyValues: lazy,
    selectLines: selectedLinesOf,
    readText: path => readableTextOf(tree, path, ATTRIBUTION_LIMITS),
    surfaceInterpreter: { interpretCall: interpreter.interpretCall, completeCall: interpreter.completeCall },
    isLoadHandoffTool: dshToolEvidenceProfile.isLoadHandoffTool,
    canonicalSkillName: dshToolEvidenceProfile.canonicalSkillName,
    resourceKeysOf: (pair, capture) => interpreter.resourceKeysOf(pair, { ...capture, sessionCwd: cwd }),
  };
}

/**
 * A `SessionWatcher` for one DSH session and the Dialogue pair it reads through.
 * The session id is its Source locator, and a null id, the replay route's, archives no profile row; `cwd` is the session header's, the project root and the base a relative tool target resolves against, and `projectId` derives from it through `lib/project-key.js`; Turn Notes live under `turnNotesRoot`; `readSession` is the host's snapshot acquisition.
 * The host, `server.js`'s replay route and the tests compose through it.
 * `persistResourceScores` makes the store keep the user's resource scores of the session's open epoch and restore them (`CONTEXT.md` Resource Score); the host passes it for every session it composes, the replay route does not.
 * `readWalletCadence()` answers the id of the wallet cadence the user's settings name now (`lib/wallet-cadence.js`), which the watcher reads where it locks an epoch's cadence (`SessionWatcher.lockWalletCadence`); a composition that passes none, the replay route's, leaves the wallet at the default cadence and records nothing.
 * `onBudgetRestamp({ before, after, scale })` is the watcher's outlet for a restamp of the open segment (`SessionWatcher` `onBudgetRestamp`): the host binds the wallet's follower to it, and a composition that passes none, the replay route's, follows none.
 * The model policy is `effectiveModelPolicyFor` (`lib/pricing-store.js`), the resolver the Claude Code composition shares, under `cacheTtl()` as the landed route's declaration: a saved pricing override sets the ratio and names its source.
 * A call's text is attributed to the lines of the files it holds, matched against `workingTree` (the Node tree of the DSH namespace the process shares, unless one is handed over), and each live call keeps its record.
 * `symbols` is the port the file estimates take their structure model from (`createFileValues`), and `onDiagnostic` the callback a composition given one must pass beside it: the valuation reports through it each tree the port could not give, as a measurement point and as a reader's selection alike.
 *
 * `surfaceKit` is `{ foldSurface, projections }`, the surface fold and the message projections the host's table translates the surface facts of the live log through (`createSurfaceFacts`); a composition given none states no surface fact, the replay route's.
 * `syncTo(checkpoint)` and `surfaceBefore(seq)` are the readers of the checkpoint a handoff is prepared at, given together or not at all (`SessionWatcher`): `syncTo` is the watcher table's `handoffView(session)`, the handoff view of the session handed in as the checkpoint, and `surfaceBefore` the Surface Projection of the log ahead of a seq, the one of the two bound to the id of the session its entry is assembled for; a composition that passes none, the replay route's, cuts no handoff at its pause.
 * `surfaceAt(events)` answers the view of a raw event prefix, apart from the watcher and whatever its state: a Surface Projection of its own over the frame of a DSH source driver installed with the prefix, which takes its surface facts through a translation of the same `surfaceKit` as the live driver's, so the prefix reads as the live log read at that point. It recalls the session's saved records, none for a null session id, and keeps none.
 *
 * @param {{ sessionId: string|null, cwd: string|null, store: object, turnNotesRoot: string,
 *   readSession: (sessionId: string) => Promise<{ events: object[] }>,
 *   cacheTtl: () => string|null, readWalletCadence?: () => string, onBudgetRestamp?: (restamp: object) => void,
 *   syncTo?: (checkpoint: object) => (object|null), surfaceBefore?: (seq: number) => Promise<(object|null)>,
 *   workingTree?: object, symbols?: ?object, onDiagnostic?: (diagnostic: object) => void, persistResourceScores?: boolean,
 *   surfaceKit?: { foldSurface: Function, projections: object[] } }} options
 * @returns {{ watcher: SessionWatcher, dialogueSource: object, dialogueProjection: object,
 *   surfaceAt: (events: object[]) => object }} `surfaceAt` answers a view of `lib/surface-projection.js`
 */
export function composeWatcher({
  sessionId, cwd, store, turnNotesRoot, readSession, cacheTtl, workingTree, symbols = null, onDiagnostic, persistResourceScores = false, readWalletCadence, onBudgetRestamp, surfaceKit, onSurface, syncTo, surfaceBefore,
}) {
  const dialogueSource = createDshDialogueSource({ readSession });
  const dialogueProjection = createDshDialogueProjection();
  const { surfaceInterpreter, isLoadHandoffTool, canonicalSkillName, resourceKeysOf, valueFiles, lazyValues, selectLines, readText } = interpretersFor({ workingTree, cwd, symbols, onDiagnostic });
  const policyFor = (modelId) => effectiveModelPolicyFor(modelId, cacheTtl());
  const watcher = new SessionWatcher({
    sessionId,
    sourceLocator: sessionId,
    projectId: resolveProjectKey({ cwd }),
    projectRoot: cwd,
    turnNotesRoot,
    handoffComposition: createHandoffComposition(),
    loaderVersion: PLUGIN_VERSION,
    store,
    dialogueSource,
    dialogueProjection,
    createEngine: createMeasurementEngine,
    createMeasurementProjection: (_locator, resolveModelPolicy, readings) => createDshMeasurementProjection({
      resolveModelPolicy, isLoadHandoffTool, valueFiles, lazyValues, readings,
    }),
    // The Surface Projection is rebuilt per `replace` like the Measurement Projection. Its diagnostics carry the scope
    // `attribution_recall_failed` has always had, and the watcher states no recall for a log with no session.
    createSurfaceProjection: (_locator, { recall }) => createSurfaceProjection({
      scope: 'session-watcher',
      interpreter: surfaceInterpreter,
      skillPayload: null,
      sessionCwd: cwd,
      recall: recall ?? undefined,
    }),
    // The Recall Projection judges the lane of each frame behind the surface and states what each request is as a recall for the Measurement Projection; the one projection serves every `replace` and `rewind` of the source.
    createRecallProjection: () => createRecallProjection({ same: stateSameOf }),
    resourceKeysOf,
    canonicalSkillName,
    selectLines,
    readText,
    modelPolicyFor: policyFor,
    persistResourceScores,
    readWalletCadence,
    onBudgetRestamp,
    syncTo,
    surfaceBefore,
    onSurface, // SW_SURFACE_TRACE_V1
  });
  const surfaceAt = (events) => {
    // The prefix is folded as the live log is, one frame of its own whose reducer diagnostics, like the plan's, were reported when the live driver and projection took the same events.
    const driver = createDshSourceDriver({
      sessionId, onDiagnostics: () => {}, surface: surfaceKit === undefined ? undefined : createSurfaceFacts(surfaceKit),
    });
    const surface = createSurfaceProjection({
      scope: 'session-watcher',
      interpreter: surfaceInterpreter,
      skillPayload: null,
      sessionCwd: cwd,
      recall: sessionId ? toolUseId => store.recallAttribution(sessionId, toolUseId) : undefined,
    });
    surface.stage(driver.install(events)).commit();
    return surface.current();
  };
  return { watcher, dialogueSource, dialogueProjection, surfaceAt };
}

/**
 * The selector a seal prunes its candidate lines by: the file valuation's `selectedLinesOf` over `workingTree` (the process's Node tree when none is handed over), with the thresholds and the structure port `symbols` the handoff tiers take, so a seal and a handoff select alike. A caller given a port passes `onDiagnostic` beside it, which takes each tree the port could not give.
 * @param {{ workingTree?: object, symbols?: ?object, onDiagnostic?: (diagnostic: object) => void }} options
 * A request gives `threshold`, `tier` or both: `threshold` selects the fill at that threshold and `tier` is then not read and may be omitted; without `threshold`, `tier` is required (`selectedLinesOf` of `lib/file-valuation.js`).
 * @returns {(request: { resourceKey: string, text: string, lines: number[], tier?: string, threshold?: number }) => ?number[]}
 */
export function selectedLinesFor({ workingTree, symbols = null, onDiagnostic }) {
  return createFileValues({ tree: workingTree ?? nodeWorkingTree(), symbols, limits: ATTRIBUTION_LIMITS, onDiagnostic }).selectedLinesOf;
}
