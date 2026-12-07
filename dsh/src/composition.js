// dsh/src/composition.js — the one composition of a DSH session's `SessionWatcher`.
import { tmpdir } from 'node:os';
import nodePath, { join } from 'node:path';

import { SessionWatcher } from '../../lib/session-watcher.js';
import { createHandoffComposition } from '../../lib/handoff.js';
import { createMeasurementEngine } from '../../lib/measurement/engine.js';
import { createHeldView } from '../../lib/held-view.js';
import { modelPolicyFor } from '../../lib/model-policy.js';
import { loadPricingOverride } from '../../lib/pricing-store.js';
import { resolveProjectKey } from '../../lib/project-key.js';
import { PLUGIN_VERSION } from '../../lib/version.js';
import {
  ATTRIBUTION_LIMITS, WORKING_TREE_CACHE_CHARS, WORKING_TREE_CACHE_ENTRIES,
} from '../../lib/constants.js';
import { createNodeWorkingTree } from '../../lib/working-tree.js';
import { createResourceAttribution } from '../../lib/resource-attribution.js';
import { createToolEvidenceInterpreter } from '../../lib/tool-evidence.js';
import { createFileValues } from '../../lib/file-valuation.js';
import { readableTextOf } from '../../lib/working-tree-text.js';
import { createScratchView } from '../../lib/scratch-view.js';
import { createDshDialogueSource } from '../../lib/harness/dsh/dialogue-source.js';
import { createDshDialogueProjection } from '../../lib/harness/dsh/history-turn-rules.js';
import { loadedTokenOf } from './handoff-text.js';
import { createDshMeasurementProjection } from '../../lib/harness/dsh/measurement-projection.js';
import { reduceDshSnapshot } from '../../lib/harness/dsh/transcript-observation.js';
import { dshToolEvidenceProfile } from '../../lib/harness/dsh/tool-evidence-profile.js';

/** The Turn Notes root the host binds: under the system temp directory, which DSH's `workspace-write` sandbox admits. */
export const DSH_TURN_NOTES_ROOT = join(tmpdir(), 'session-watcher', 'turn-notes');

// One Node tree for every session of the process: it holds the DSH path namespace, where `~` is a directory name
// and not the home directory, and a bounded cache of file text. The base a relative path resolves against comes
// with each call, so the sessions' directories need no tree of their own. The matcher and the handoff load read
// through it alike (ADR 0030).
let sharedWorkingTree = null;

/** The process's Node tree of the DSH path namespace, built on first use. */
export function nodeWorkingTree() {
  sharedWorkingTree ??= createNodeWorkingTree({
    path: nodePath, homeDir: null, cacheEntries: WORKING_TREE_CACHE_ENTRIES, cacheChars: WORKING_TREE_CACHE_CHARS,
  });
  return sharedWorkingTree;
}

// The interpreters the Measurement Projection is built with and the capture-time keys of Turn History: the one
// interpreter over a matcher that reads `workingTree`, the process's Node tree when none is handed over; the
// matcher and the interpreter take the same limits, and the keys at capture resolve a relative path against the
// session's directory as the interpreter does. The per-point file estimates read the same tree and take their structure model from `symbols`
// when a port is given (`createFileValues`), beside which `onDiagnostic` takes each tree the port could not give.
function interpretersFor({ workingTree, cwd, symbols, onDiagnostic }) {
  const tree = workingTree ?? nodeWorkingTree();
  const attribution = createResourceAttribution({ workingTree: tree, limits: ATTRIBUTION_LIMITS });
  const interpreter = createToolEvidenceInterpreter({
    attribution, profile: dshToolEvidenceProfile, limits: ATTRIBUTION_LIMITS,
  });
  const { valueFiles, lazy, selectedLinesOf } = createFileValues({ interpreter, tree, symbols, limits: ATTRIBUTION_LIMITS, onDiagnostic });
  return {
    valueFiles,
    lazyValues: lazy,
    selectLines: selectedLinesOf,
    readText: path => readableTextOf(tree, path, ATTRIBUTION_LIMITS),
    interpretToolUse: interpreter.interpretToolUse,
    completeToolResult: interpreter.completeToolResult,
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
 * The model policy takes `cacheTtl()` as the landed route's declaration, and replaces only `cRatio` when the store has a saved pricing override.
 * A call's text is attributed to the lines of the files it holds, matched against `workingTree` (the Node tree of the DSH namespace the process shares, unless one is handed over), and each live call keeps its record.
 * `symbols` is the port the file estimates take their structure model from (`createFileValues`), and `onDiagnostic` the callback a composition given one must pass beside it: the valuation reports through it each tree the port could not give, as a measurement point and as a reader's selection alike.
 *
 * @param {{ sessionId: string|null, cwd: string|null, store: object, turnNotesRoot: string,
 *   readSession: (sessionId: string) => Promise<{ events: object[] }>,
 *   cacheTtl: () => string|null, readWalletCadence?: () => string, onBudgetRestamp?: (restamp: object) => void,
 *   workingTree?: object, symbols?: ?object, onDiagnostic?: (diagnostic: object) => void, persistResourceScores?: boolean }} options
 * `heldView(events)` answers what a raw event slice holds, apart from the watcher and whatever its state (`lib/held-view.js`): each held file's line keys, each held skill's text, and the event each effect belongs to. The slice is reduced as the Dialogue side reads it (`reduceDshSnapshot`), and projected under a frame context that recalls the session's saved records, none for a null session id, and keeps none.
 * @returns {{ watcher: SessionWatcher, dialogueSource: object, dialogueProjection: object,
 *   heldView: (events: object[]) => { paths: Map<string, number[]>, skills: Map<string, string>,
 *     effects: { seq: number, kind: 'path'|'skill', key: string }[] },
 *   heldScratch: () => (Map<string, Map<number, object>>|null) }}
 * `heldScratch()` answers the scratch the watcher's Projection keeps of its open epoch, as the latest call the interpreter took was handed it (`lib/scratch-view.js`), null before the first: the read guard reads it, and nothing writes it.
 */
export function composeWatcher({
  sessionId, cwd, store, turnNotesRoot, readSession, cacheTtl, workingTree, symbols = null, onDiagnostic, persistResourceScores = false, readWalletCadence, onBudgetRestamp,
}) {
  const dialogueSource = createDshDialogueSource({ readSession });
  const dialogueProjection = createDshDialogueProjection({ loadedTokenOf });
  const { interpretToolUse, completeToolResult, resourceKeysOf, valueFiles, lazyValues, selectLines, readText } = interpretersFor({ workingTree, cwd, symbols, onDiagnostic });
  // Only the watcher's own Projection is observed: the held view's passes each build a scratch of their own.
  const scratchView = createScratchView();
  const policyFor = (modelId) => {
    const policy = modelPolicyFor(modelId, cacheTtl());
    const saved = loadPricingOverride(modelId);
    if (saved) policy.cRatio = saved.ratio;
    return policy;
  };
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
      cwd, projectRoot: cwd, resolveModelPolicy, ...scratchView.observing({ interpretToolUse, completeToolResult }), valueFiles, lazyValues, readings,
    }),
    resourceKeysOf,
    selectLines,
    readText,
    modelPolicyFor: policyFor,
    persistResourceScores,
    readWalletCadence,
    onBudgetRestamp,
  });
  const recall = (toolUseId) => {
    try {
      return store.recallAttribution(sessionId, toolUseId);
    } catch {
      return null;
    }
  };
  const view = createHeldView({
    createProjection: ({ completeToolResult: recording }) => createDshMeasurementProjection({
      cwd, projectRoot: cwd, resolveModelPolicy: policyFor, interpretToolUse, completeToolResult: recording,
    }),
    completeToolResult,
    resolveModelPolicy: policyFor,
    frameCtx: sessionId ? { recall } : {},
  });
  const heldView = events => view(reduceDshSnapshot(events).observations);
  return { watcher, dialogueSource, dialogueProjection, heldView, heldScratch: scratchView.read };
}
