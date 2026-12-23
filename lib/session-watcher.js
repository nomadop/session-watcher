// lib/session-watcher.js — the shared SessionWatcher application.
//
// One Module owns frame application, the product operations, enriched-read composition,
// persistence coordination and handoff composition. It is shared: it imports nothing under
// `lib/harness/`, holds no native tool name and no row shape, and receives the concrete Measurement
// Projection and Surface Projection factories, and the Recall Projection factory where the harness has one, from host composition. The record and observation vocabularies cross that seam as plain
// discriminant strings, because the Interface between the two owners is local trusted data and a shared
// constant would only re-couple them.
//
// It holds the Surface Projection beside the Measurement Projection: a frame is staged on the surface before the measurement takes
// its first observation, and the plan that stage answers is what the application reads of it. The measurement takes each
// observation under the surface's answers at its position (the lines held at a usage, whether a use is the issue of its call) and the
// attribution facts the plan completes after it; the Attribution Records the plan chose to keep and its diagnostics are written
// ahead of the first observation's records. The view the stage leaves is published when the frame's application ends, so `surfaceView()` is the
// view as of the last frame applied. A frame that fails in any way retires the view and the source takes no increment until a
// `replace` builds it again.
//
// A harness whose frames carry a lane (`frame.lane`) also gives a Recall Projection, which is staged on the frame behind the surface and ahead of the measurement,
// and whose plan states the recall facts of the requests at their places among the observations, after the surface's facts of the same place. It judges the lane
// the surface fixed the evidence of, and hands the measurement what each request is as a recall; the watcher reads nothing of the lane or of the facts. It is committed with the surface and
// retires with it: a frame that fails leaves the next `replace` to build both over a lane of its own. Without one a source states no recall.
//
// Source mutation is one-way. `applyHarnessFrame` is the only operation that moves source state; it never
// calls back into host wiring and never asks a Harness to switch Source. Everything else is a read, a
// product operation, the user's scores or the one ratio mutation.
import { join } from 'node:path';
import { mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { isHandoffOwnSkillKey, isSkillKey, skillNameOf } from './resource-key.js';
import { UNKNOWN_VIEW } from './surface-projection.js';
import { formatAge } from './format-age.js';
import { phaseOf } from './auto-handoff/phase.js';
import {
  buildTurnNoteRows, captureCurrentEpochTurns, captureIsPersistable, collectNoteIssues, storedSlotNotes,
} from './turn-note.js';
import {
  buildSkeleton, parseNoteSections, readNoteDrafts, renderNoteSections, slotKeysOf, snapshotDigest, TURN_NOTE_PROTOCOL,
} from './turn.js';
import { HANDOFF_TTL_DAYS } from './constants.js';
import { createBlockReader } from './history-blocks.js';
import { receiveKeywords, settleKeywords } from './handoff-keywords.js';
import { forNewHandoff } from './lineage.js';
import { registerTopics } from './topic-register.js';
import { DEFAULT_WALLET_SCALE, walletCadenceIdOf, walletCadenceScaleOf } from './wallet-cadence.js';

const DIAGNOSTIC_SCOPE = 'session-watcher';

// The session `state` key the open Context Epoch's scores are kept under.
export const RESOURCE_SCORES_KEY = 'resource-scores';

// The session `state` key the wallet cadence the open Context Epoch locked is kept under, apart from the ledger.
export const WALLET_CADENCE_KEY = 'wallet-cadence';

function invariant(ok, message) {
  if (!ok) throw new Error(`session watcher invariant: ${message}`);
}

function diagnostic(code, message) {
  return { scope: DIAGNOSTIC_SCOPE, code, message };
}

// One filename segment, never a path: a `/`, a `\`, a NUL or a `..` in an identity would let the Turn Note
// directory escape the injected root. The sentinel reaches a consumer inside `skeleton_path` and
// `notes_path`, so it is the exact text those wire fields have always carried.
function safeSegment(value) {
  const text = String(value ?? '');
  if (!text || text === '.' || text === '..' || /[/\\\0]/.test(text) || text.includes('..')) return '__invalid_session__';
  return text;
}

// One model policy, or null when the resolver's answer cannot be used. The CTP pair is validated together
// with its calibration version, so a stored measurement always records which calibration produced it.
function readPolicy(modelPolicyFor, modelId) {
  let raw = null;
  try { raw = modelPolicyFor(modelId); } catch { return null; }
  if (raw === null || typeof raw !== 'object') return null;
  const { ctp } = raw;
  if (ctp === null || typeof ctp !== 'object') return null;
  for (const key of ['ascii', 'cjk', 'version']) {
    if (!(typeof ctp[key] === 'number' && Number.isFinite(ctp[key]))) return null;
  }
  return raw;
}

// What `applyFoldedCallSample` (`lib/rate-lamp-store.js`) reads of a Rate Lamp sample: the rest of one, its position, its L and its turn, is a reading of the latest facts and no part of the budget.
const BUDGET_FIELDS = ['seq', 'reliable', 'unavailableReason', 'deltaW', 'mf'];
const sameBudgetSample = (a, b) => BUDGET_FIELDS.every(field => a[field] === b[field]);

// The residual families the shared application names: bash, mcp, agent and tool. The Engine stores each
// candidate's metadata without interpreting it, so mapping a normalized `meta.kind` onto a display family
// is this layer's own step; a kind outside the set names no family and reaches no bucket.
const RESIDUAL_FAMILIES = new Set(['bash', 'mcp', 'agent', 'tool']);

function cacheTtlStateOf({ promptCacheIdleTtlMs: ttlMs, latestMeasuredAt, usage }, now) {
  if (!Number.isFinite(ttlMs) || ttlMs <= 0 || !Number.isFinite(latestMeasuredAt)
    || !(usage?.cacheRead > 0 || usage?.cacheWrite > 0)) return 'unknown';
  const idleMs = now - latestMeasuredAt;
  if (!Number.isFinite(idleMs) || idleMs < 0) return 'unknown';
  return idleMs >= ttlMs ? 'expired' : 'not_expired';
}

// The frame context an observation is projected under, bound to its position `{ batch, index }` in the frame: `heldAt()` and
// `issued()` are the surface plan's answers there, and `base` is what a frame prepared apart from its commit adds (`afterCommit`, `defer`).
const frameContextAt = (surface, base = {}) => (batch, index) => ({
  ...base,
  heldAt: () => surface.heldAt(batch, index),
  issued: () => surface.issued(batch, index),
});

// What a source with no Recall Projection states of a frame: no fact, and nothing to commit.
const NO_RECALL = Object.freeze({ lead: [], after: () => [], commit() {} });

// The facts a frame's plans state ahead of its first observation, and after the observation at a position: the surface's, then the Recall Projection's of the same place.
const leadFacts = (surface, recall) => [...surface.lead, ...recall.lead];
const afterFacts = (surface, recall) => (batch, index) => [...surface.after(batch, index), ...recall.after(batch, index)];

export class SessionWatcher {
  constructor({
    sessionId = null,
    sourceLocator = null,
    projectId = null,
    projectRoot = null,
    turnNotesRoot,
    handoffComposition,
    loaderVersion,
    store,
    dialogueSource,
    dialogueProjection,
    createEngine,
    createMeasurementProjection,
    createSurfaceProjection,
    createRecallProjection = null,
    modelPolicyFor,
    resourceKeysOf = null,
    canonicalSkillName = null,
    selectLines = null,
    readText = null,
    persistResourceScores = false,
    readWalletCadence = null,
    onBudgetRestamp = null,
    onSurface = null,
    syncTo = null,
    surfaceBefore = null,
    now = () => Date.now(),
  } = {}) {
    invariant(store !== null && typeof store === 'object', 'store is required');
    invariant(dialogueProjection !== null && typeof dialogueProjection === 'object', 'dialogueProjection is required');
    invariant(dialogueSource !== null && typeof dialogueSource === 'object'
      && typeof dialogueSource.read === 'function',
    'dialogueSource is required and exposes read');
    invariant(handoffComposition !== null && typeof handoffComposition === 'object', 'handoffComposition is required');
    invariant(typeof loaderVersion === 'string' && loaderVersion.length > 0, 'loaderVersion is required');
    invariant(typeof turnNotesRoot === 'string' && turnNotesRoot.length > 0, 'turnNotesRoot is required and has no fallback');
    invariant(typeof createEngine === 'function', 'createEngine must be a function');
    invariant(typeof createMeasurementProjection === 'function', 'createMeasurementProjection must be a function');
    invariant(typeof createSurfaceProjection === 'function', 'createSurfaceProjection must be a function');
    invariant(createRecallProjection === null || typeof createRecallProjection === 'function', 'createRecallProjection must be a function');
    invariant(typeof modelPolicyFor === 'function', 'modelPolicyFor must be a function');
    invariant(resourceKeysOf === null || typeof resourceKeysOf === 'function', 'resourceKeysOf must be a function');
    invariant(canonicalSkillName === null || typeof canonicalSkillName === 'function', 'canonicalSkillName must be a function');
    invariant(selectLines === null || typeof selectLines === 'function', 'selectLines must be a function');
    invariant(readText === null || typeof readText === 'function', 'readText must be a function');
    invariant(readWalletCadence === null || typeof readWalletCadence === 'function', 'readWalletCadence must be a function');
    invariant(onBudgetRestamp === null || typeof onBudgetRestamp === 'function', 'onBudgetRestamp must be a function');
    invariant(onSurface === null || typeof onSurface === 'function', 'onSurface must be a function');
    invariant((syncTo === null) === (surfaceBefore === null), 'syncTo and surfaceBefore are injected together');
    invariant(syncTo === null || (typeof syncTo === 'function' && typeof surfaceBefore === 'function'), 'syncTo and surfaceBefore must be functions');
    invariant(typeof now === 'function', 'now must be a function');

    // Immutable construction inputs.
    this._projectId = projectId;
    this._projectRoot = projectRoot;
    this._turnNotesRoot = turnNotesRoot;
    this._loaderVersion = loaderVersion;
    this._store = store;
    this._dialogueSource = dialogueSource;
    this._dialogueProjection = dialogueProjection;
    this._handoff = handoffComposition;
    this._createEngine = createEngine;
    this._createProjection = createMeasurementProjection;
    this._createSurface = createSurfaceProjection;
    this._createRecall = createRecallProjection;
    this._modelPolicyFor = modelPolicyFor;
    this._resourceKeysOf = resourceKeysOf;
    // The harness's map of a skill's name to the canonical one the handoff's own skills are named by (`isHandoffOwnSkillKey`); a harness whose skill names are the canonical ones passes the identity, and a construction that passes none compares the names as they are.
    this._canonicalSkillName = canonicalSkillName ?? (name => name);
    this._selectLines = selectLines;
    this._readText = readText;
    this._now = now;
    // Whether the Store keeps this watcher's resource scores (`CONTEXT.md` Resource Score). Off by default; only `createOwnerBinding`
    // (`server.js`, for the owners of `owner.js` and `index.js`) and the DSH host turn it on.
    this._persistResourceScores = persistResourceScores === true;
    // The host's synchronous read of the cadence its setting names now, as an id of `WALLET_CADENCES`, or null for a host that offers none: every epoch then settles at the default and the Store's wallet key is never touched.
    this._readWalletCadence = readWalletCadence;
    // The host's outlet for a restamp of the open segment (`_restamp`), null for a host whose wallet clock does not follow one.
    this._onBudgetRestamp = onBudgetRestamp;
    // The harness's readers of the checkpoint a handoff is prepared at, null for a host that gives none (`_cutAt`): `syncTo(checkpoint)` answers the handoff view of the log as the checkpoint stands (`lib/auto-handoff/reads.js`), null where it cannot be read, and `surfaceBefore(seq)` the surface view of the log ahead of `seq`, null where the session it reads is gone.
    this._syncTo = syncTo;
    this._surfaceBefore = surfaceBefore;
    this._onSurface = onSurface; // SW_SURFACE_TRACE_V1
    this._startMs = now();

    // Mutable application state.
    this._sessionId = sessionId;
    this._sourceLocator = sourceLocator;
    this._hasObservedSource = false;
    this._streamRevision = 0;
    // How many of the open epoch's leading calls the input qualifies for the Rate Lamp budget, as the last
    // frame applied stated it; null when it stated none, and every call counts.
    this._qualifiedCalls = null;
    this._applying = false;
    // The frame `prepareHarnessFrame` has made and its commit has not applied.
    this._prepared = null;
    this._liveMark = false;
    // The Source entry the open Context Epoch started at, null for the session's first epoch, which no entry starts.
    // With the session it is the identity of the epoch (`_epochIdentity`), the one thing a `replace` may carry scores by;
    // a `rewind` keeps it, its batches holding no boundary.
    this._epochStart = null;
    // The tiers the Engine holds off the default, as of the user's last valid write, with the identity of the epoch that
    // write was made in, kept here because a `replace` frame installs an Engine and a `rewind` resets the epoch, and
    // neither holds any. Null until the user writes one, and again once their epoch is left. A watcher that keeps scores in
    // the Store (`persistResourceScores`) starts a session from what the Store holds of it instead: the Store is read once
    // per session, when its Source is first observed, and every later rebuild restores from this copy.
    this._scoreSnapshot = null;
    this._scoresLoaded = false;
    // The cadence scale the open epoch locked, with that epoch's identity; null before the first lock. A scale of another epoch's is no lock of this one.
    this._walletCadence = null;
    // The readings of the files the Source's points were valued at (`readings` of `createMeasurementProjection`), kept here
    // because a `replace` frame builds a Projection that holds none. They belong to the Source's touches of a file, the tool use id of a call and the base id of a restatement.
    this._readings = new Map();
    // The Surface Projection of the Source, the view its last applied frame left, and whether a frame failed since the projection was built: a source whose frame failed takes no `append` or `rewind` frame (`_checkFrame`) and answers no known view.
    this._surface = null;
    this._surfaceView = null;
    this._surfaceDown = false;
    // The Recall Projection of the source, none for a harness that gives none. A `replace` and a `rewind` stage on a feed of their own that the commit puts in place of the one before, so the one projection serves the source the surface is rebuilt for.
    this._recall = createRecallProjection === null ? null : createRecallProjection();

    // The one model-policy resolver the Engine and every Projection share. The composition's `modelPolicyFor` owns every
    // value in it, the user's saved price included, and the watcher keeps none of its own.
    this._resolveModelPolicy = (modelId) => {
      const policy = readPolicy(this._modelPolicyFor, modelId);
      // Unusable policy data — including a CTP pair with no calibration version — falls back to the default
      // policy. A consumer supplies no version of its own, and the Engine's resolver contract already
      // reports an unusable result through its own diagnostic path.
      return policy ?? readPolicy(this._modelPolicyFor, null) ?? this._modelPolicyFor(null);
    };

    this._engine = this._createEngine({ resolveModelPolicy: this._resolveModelPolicy });
    this._projection = this._createProjection(this._sourceLocator, this._resolveModelPolicy, this._readings);
    this._installSurface(this._newSurface(this._sourceLocator, this._sessionId));
    this._surfaceView = this._surface.current();
  }

  // ── Frame application ──────────────────────────────────────────────────────

  /**
   * Apply one HarnessFrame. The only source-state mutation Interface.
   *
   * `surface`, when the frame states it, is the facts of the surface its harness reads beside the observations, ascending by `at` (`lib/surface-projection.js`): the Surface Projection takes them among the observations and the frame needs no batch to carry them.
   *
   * `lane`, when the frame states it, is the neutral recall entries of the events its source has read, ascending by `seq` (`lib/harness/dsh/source-driver.js` says what a frame carries by its transition). The watcher checks that it is an array and hands it, unread, to the Recall Projection it was given, which judges it behind the surface and states the recall facts the measurement takes (`lib/inner-seal/recall-projection.js`); a source with no Recall Projection leaves it unread, and states no recall. A lane that is no array is a misuse of the entry, refused where the frame is offered, before anything is staged, and it retires nothing. A frame needs no batch to carry it.
   *
   * `qualifiedCalls`, when the input states it, is how many of the open epoch's leading calls the Rate Lamp
   * budget may count at this frame's cut; the input is the authority on it, and a frame that omits it states
   * none, so every call counts (`readRateLampFrame`).
   *
   * `rewind` takes the open epoch's batches again over the state the epoch began from (`rewindEpoch` of the Engine and the
   * Projection): the epochs behind its boundary are not projected again, closed again or archived again. It moves the stream
   * revision unless the budget stays whole under it: the frame before it and the rewind both state a qualified count, and the
   * samples the budget read stand as they were, so the qualified prefix only grew (`_continuesBudget`).
   *
   * The Surface Projection stages the frame ahead of the measurement and its view is published when the application ends, after every batch
   * has reached the Engine (`surfaceView`). A frame that fails, wherever it does, retires the view: `surfaceView()` answers `UNKNOWN_VIEW`, the
   * `append` and `rewind` frames after it throw before anything is staged, and a `replace`, which builds the surface again, is what
   * restores it. The Engine, the log and the Store are not rolled back with it. A frame offered while another is being prepared, settled or applied, or
   * while one is prepared and waiting for its commit, is refused where it is offered: that is a misuse of the entry, no failure of a frame, and it retires nothing.
   *
   * `sourceLocator`, when an `append` states it, is where the Source is now: the watcher takes it and nothing else of the frame changes.
   *
   * @param {{ transition: 'append'|'replace'|'rewind', batches: object[][], sourceObserved: boolean,
   *           captureMode: 'live'|'replay', sourceLocator?: *, qualifiedCalls?: number, surface?: object[], lane?: object[] }} frame
   * @returns {{ changed: boolean, diagnostics: object[] }}
   */
  applyHarnessFrame(frame) {
    this._checkFrame(frame);
    return this._inFrame(() => this._apply(frame, null), frame);
  }

  /**
   * Apply one HarnessFrame in two steps, for an input whose points may wait for a symbol grammar that is not loaded yet.
   *
   * The frame is projected whole now, the Engine and everything a reader sees untouched: the surface stages it on its committed state,
   * its Attribution Records, its Segment Telemetry and its other effects outside the Projection wait for the commit, and a Projection or surface fault throws from here with nothing applied and no grammar asked for.
   * `wait` is null when no point of the frame waits for a grammar, and `commit()` may follow at once; else it settles once the loads of the grammars have ended, and a rejection is met by the caller as it meets a frame it cannot apply: the frame is dropped then.
   * `commit()` values the points that waited from what they took, before any record reaches the Engine, and applies the frame as `applyHarnessFrame` does, synchronously. One frame is prepared at a time, and closing the segment drops the one prepared.
   * The surface view is staged with the frame but published by `commit()` alone; a frame that fails to prepare, to settle, to commit or to apply retires it as `applyHarnessFrame` says, and the frame closing the segment drops is no failure.
   *
   * @param {object} frame as `applyHarnessFrame` takes it
   * @returns {{ wait: ?Promise<void>, commit: () => { changed: boolean, diagnostics: object[] } }}
   */
  prepareHarnessFrame(frame) {
    this._checkFrame(frame);
    const plan = this._inFrame(() => this._prepare(frame), frame);
    this._prepared = plan;
    return { wait: plan.wait, commit: () => this._commit(plan) };
  }

  _checkFrame(frame) {
    invariant(frame !== null && typeof frame === 'object', 'frame must be an object');
    invariant(['append', 'replace', 'rewind'].includes(frame.transition), `unsupported frame transition: ${String(frame.transition)}`);
    invariant(frame.qualifiedCalls === undefined || (Number.isSafeInteger(frame.qualifiedCalls) && frame.qualifiedCalls >= 0),
      'qualifiedCalls must be a non-negative integer');
    invariant(frame.lane === undefined || Array.isArray(frame.lane), 'lane must be an array');
    // One frame application is serialized and non-reentrant: a nested call would interleave two frames'
    // batches over one Engine, and the Engine is serial by contract.
    invariant(this._applying === false, 'reentrant applyHarnessFrame is not supported');
    invariant(this._prepared === null, 'a prepared frame is waiting to be committed');
    // The surface of a source whose frame failed is retired: an increment on it would reach the measurement with no staged surface, and only a
    // frame that builds the surface again restores it.
    invariant(!this._surfaceDown || (frame.transition !== 'append' && frame.transition !== 'rewind'),
      `a ${frame.transition} frame follows a frame that failed: the source is rebuilt by a replace`);
  }

  // The work a frame does with state behind it: the preparation, the settling of the points that waited and the application, each synchronous. It is one busy
  // period, so a call made from inside it, by a reader of the Projection or of the valuation, is refused by `_checkFrame` where it is made: the frame being
  // worked on would otherwise be overwritten by one that was staged after it. A throw out of it retires the surface view, for a frame that failed on the way is
  // applied in part. The checks of `_checkFrame` and `_commit` are outside it, where nothing has been touched.
  _inFrame(run, frame) {
    this._applying = true;
    try {
      return run();
    } catch (error) {
      this._deactivateSurface('frame', frame, error);
      throw error;
    } finally {
      this._applying = false;
    }
  }

  // The one place a failed frame retires the surface: the view reads as unknown and the increments that follow are refused.
  _deactivateSurface(site, frame, error) {
    this._surfaceDown = true;
    this._surfaceView = UNKNOWN_VIEW;
    this._onSurface?.({ state: 'down', site, transition: frame.transition, error }); // SW_SURFACE_TRACE_V1
  }

  /**
   * The view of what the main surface holds as of the last frame applied: a frame is part of it from the moment its application ends, and a frame
   * prepared and not committed is not. `UNKNOWN_VIEW` once a frame failed, until a `replace` rebuilds it.
   * @returns {object} a view of `lib/surface-projection.js`
   */
  surfaceView() {
    return this._surfaceView;
  }

  // The Surface Projection of a Source: `recall` reads the Attribution Record the Store holds under `sessionId`, which may throw (the projection turns
  // that into a diagnostic it does not publish here), and is null for a log with no session.
  _newSurface(sourceLocator, sessionId) {
    return this._createSurface(sourceLocator ?? null, {
      recall: sessionId ? (toolUseId) => this._store.recallAttribution(sessionId, toolUseId) : null,
    });
  }

  // A source with a new surface takes increments again. The view readers see is not touched: a frame's application publishes it when it ends (`_apply`),
  // so a reader inside the application of a rebuild still sees the view before it, an unknown one of a source whose frame failed included.
  _installSurface(surface) {
    const restored = this._surfaceDown;
    this._surface = surface;
    this._surfaceDown = false;
    if (restored) this._onSurface?.({ state: 'restored' }); // SW_SURFACE_TRACE_V1
  }

  // The staging of `frame` on the surface, the first thing either entry does with it: a `replace` stages on a surface built for it, the
  // other frames on the one the source holds (a `rewind` takes its own epoch again inside `stage`). Nothing is published, and the measurement is not asked.
  _stageSurface(frame) {
    const rebuilt = frame.transition === 'replace'
      ? this._newSurface(frame.sourceLocator, this._sessionId)
      : null;
    const surface = rebuilt ?? this._surface;
    return { surfaceNew: rebuilt, surface: surface.stage(frame) };
  }

  // The staging of `frame` on the Recall Projection, behind the surface's: the plan states the facts of the requests of the frame's lane at their places among the
  // observations. A source with none states none. An `append` advances the projection's own feed where it stands, and the commit puts the feed of any other frame in its place.
  _stageRecall(frame, surface) {
    return this._recall === null ? NO_RECALL : this._recall.stage(frame, surface);
  }

  // The projection of `frame` ahead of its commit: the Projection that takes its batches (the new one of a `replace`, the
  // epoch's own rewound for a `rewind`), and for each observation what it projected, what it projected of the facts the surface completed after it,
  // and the actions that wait for the commit. The facts the surface completed ahead of the first observation are `leadProjected`.
  _prepare(frame) {
    const staged = this._stageSurface(frame);
    const plan = {
      frame, steps: [], lead: [], leadProjected: [], projection: this._projection, wait: null, settled: false, deferrals: [],
      ...staged, recall: this._stageRecall(frame, staged.surface),
    };
    const factsAfter = afterFacts(plan.surface, plan.recall);
    let current = null;
    // What the Projection stages before the first observation waits for the commit's transition, and what it stages for an observation runs ahead of that observation's records.
    const frameCtx = {
      afterCommit: action => (current === null ? plan.lead : current.actions).push(action),
      defer: deferral => plan.deferrals.push(deferral),
    };
    const contextAt = frameContextAt(plan.surface, frameCtx);
    if (frame.transition === 'replace') {
      plan.projection = this._createProjection(frame.sourceLocator ?? null, this._resolveModelPolicy, this._readings);
    } else if (frame.transition === 'rewind') {
      this._projection.rewindEpoch(frameCtx);
    }
    plan.leadProjected = leadFacts(plan.surface, plan.recall).map(fact => plan.projection.projectFact(fact, frameCtx));
    (frame.batches ?? []).forEach((batch, batchIndex) => {
      batch.forEach((observation, index) => {
        current = { observation, actions: [], projected: null, facts: [] };
        const at = contextAt(batchIndex, index);
        current.projected = plan.projection.project(observation, at);
        current.facts = factsAfter(batchIndex, index).map(fact => plan.projection.projectFact(fact, at));
        plan.steps.push(current);
      });
    });
    // The grammars are asked for only now that the frame is projected whole, so a frame that faulted has asked for none; a wait that rejects releases the frame it belongs to.
    if (plan.deferrals.length > 0) {
      plan.wait = Promise.all(plan.deferrals.map(({ wait }) => wait())).then(() => { plan.settled = true; }, (error) => {
        if (this._prepared === plan) {
          this._prepared = null;
          this._deactivateSurface('grammar', plan.frame, error);
        }
        throw error;
      });
    }
    return plan;
  }

  _commit(plan) {
    invariant(this._prepared === plan, 'this is not the frame prepared');
    invariant(plan.wait === null || plan.settled === true, 'the wait of the prepared frame has not settled');
    this._prepared = null;
    return this._inFrame(() => {
      // The values the points that waited are priced at, from what they captured and before any record reaches the Engine.
      for (const { settle } of plan.deferrals) settle();
      return this._apply(plan.frame, plan);
    }, plan.frame);
  }

  // The one application of a frame behind both entries: `plan` is null for a frame applied at once, whose observations are projected as the
  // Engine takes them, else the plan `_prepare` made of it. Both entries run it inside `_inFrame`.
  _apply(frame, plan) {
    // The surface takes the frame first, whole, from the committed state: a frame it cannot stage reaches neither the measurement nor the Engine.
    const { surfaceNew, surface } = plan ?? this._stageSurface(frame);
    const recall = plan?.recall ?? this._stageRecall(frame, surface);
    const diagnostics = [];
    const captureMode = frame.captureMode === 'replay' ? 'replay' : 'live';
    let rebuilt = false;
    // A rewind is a discontinuity of the stream until the samples it leaves prove otherwise: the revision moves with it
    // and goes back when they do, so a frame that fails on the way leaves it moved.
    const revisionBefore = this._streamRevision;
    const budgetBefore = frame.transition === 'rewind' && this._qualifiedCalls !== null
      ? this._engine.readRateLampFrame(0, this._qualifiedCalls).samples : null;

    // The transition applies before its batches.
    if (frame.transition === 'replace') {
      this._installFreshRuntime(frame.sourceLocator, plan?.projection ?? null, surfaceNew);
      rebuilt = true;
      this._hasObservedSource = this._hasObservedSource || frame.sourceObserved === true;
      this._streamRevision += 1;
    } else if (frame.transition === 'rewind') {
      this._rewindEpoch(plan !== null);
      rebuilt = true;
      this._hasObservedSource = this._hasObservedSource || frame.sourceObserved === true;
      this._streamRevision += 1;
    } else {
      this._sourceLocator = frame.sourceLocator ?? this._sourceLocator;
      const observedBefore = this._hasObservedSource;
      this._hasObservedSource = observedBefore || frame.sourceObserved === true;
      // The Rate Lamp stream restarts when the application first has a Source to measure against; a later
      // append changes nothing about that continuity.
      if (!observedBefore && this._hasObservedSource) this._streamRevision += 1;
    }

    // What the Projection staged ahead of the first observation, after the transition it belongs to.
    for (const action of plan?.lead ?? []) action(diagnostics);

    const loaded = this._loadScores(diagnostics);
    // A frame that rebuilds the epoch or first reads the session's Source passes that history's boundaries on the way;
    // the epoch it ends in decides what the scores are.
    const settles = rebuilt || loaded;

    // What the surface owes the frame: its diagnostics, and the Attribution Records of the calls it completed for the first time, kept ahead of every
    // observation's records.
    for (const entry of surface.diagnostics) diagnostics.push(entry);
    this._keepAttribution(surface.records, diagnostics);

    let newCalls = 0;
    let revisedCalls = 0;
    // `observation` is the one a projected result follows, null for the facts the surface completed ahead of the first: those state no epoch.
    const ingest = (observation, projected) => {
      for (const entry of projected.diagnostics) diagnostics.push(entry);
      for (const record of projected.records) {
        const result = this._engine.ingest([record]);
        for (const entry of result.diagnostics) diagnostics.push(entry);
        newCalls += result.newCalls;
        revisedCalls += result.revisedCalls;
        if (record.type === 'epoch') {
          // The Engine has opened the epoch by now, so the identity follows it and no failure ahead of it moves it. A
          // replace's replay passes every boundary of the Source, and the snapshot is judged by the epoch it ends in.
          this._epochStart = observation.sourceEntryId ?? null;
          if (!settles && this._scoreSnapshot !== null) this._dropScores(diagnostics);
          this._consumeClosedSegment(result, captureMode, diagnostics);
        }
      }
    };
    if (plan === null) {
      const contextAt = frameContextAt(surface);
      const factsAfter = afterFacts(surface, recall);
      for (const fact of leadFacts(surface, recall)) ingest(null, this._projection.projectFact(fact, {}));
      (frame.batches ?? []).forEach((batch, batchIndex) => {
        batch.forEach((observation, index) => {
          // A Projection exception is an invariant failure: it propagates, and no later observation of this
          // frame is projected.
          const at = contextAt(batchIndex, index);
          ingest(observation, this._projection.project(observation, at));
          for (const fact of factsAfter(batchIndex, index)) ingest(observation, this._projection.projectFact(fact, at));
        });
      });
    } else {
      for (const projected of plan.leadProjected) ingest(null, projected);
      for (const { observation, actions, projected, facts } of plan.steps) {
        for (const action of actions) action(diagnostics);
        ingest(observation, projected);
        for (const stated of facts) ingest(observation, stated);
      }
    }

    // After the batches, so the rebuilt epoch's identity and the keys it holds are known, and before the
    // consumer takes a frame.
    if (settles) this._restoreScores(diagnostics);
    if (budgetBefore !== null && this._continuesBudget(budgetBefore, frame.qualifiedCalls ?? null)) this._streamRevision = revisionBefore;
    if (captureMode === 'live') this._liveMark = true;
    this._qualifiedCalls = frame.qualifiedCalls ?? null;
    // The last thing the application does: the view is the frame's once every batch has reached the Engine and nothing after it can fail.
    recall.commit();
    surface.commit();
    this._surfaceView = this._surface.current();
    return { changed: newCalls > 0 || revisedCalls > 0 || rebuilt, diagnostics };
  }

  // Whether the Rate Lamp samples at `qualifiedCalls` begin with `budgetBefore`, the ones the budget read before a rewind: no
  // sample it read is priced again and none went, so the qualified prefix only grew.
  _continuesBudget(budgetBefore, qualifiedCalls) {
    if (qualifiedCalls === null) return false;
    const { samples } = this._engine.readRateLampFrame(0, qualifiedCalls);
    return samples.length >= budgetBefore.length && budgetBefore.every((sample, index) => sameBudgetSample(sample, samples[index]));
  }

  /**
   * Close the current segment as a terminal application operation. It is not a Source transition and
   * synthesizes no epoch record. The segment archives as `live` when a live frame has completed since the
   * segment opened, where a `replace` counts as opening a segment, and as `replay` otherwise.
   *
   * @returns {{ diagnostics: object[] }}
   */
  closeCurrentSegment() {
    // The frame prepared and not committed is dropped: it is no part of what this segment archives.
    this._prepared = null;
    const captureMode = this._liveMark ? 'live' : 'replay';
    const diagnostics = [];
    // A blocking finalization failure throws: the open segment survives, the closing sidecar stays with the
    // Projection, and no artifact exists to lose.
    const result = this._engine.closeCurrentSegment();
    for (const entry of result.diagnostics) diagnostics.push(entry);
    this._consumeClosedSegment(result, captureMode, diagnostics);
    return { diagnostics };
  }

  // The Attribution Records the surface chose to keep, written under the session of the frame: a write that fails keeps nothing and is a diagnostic of the frame.
  _keepAttribution(records, diagnostics) {
    for (const { toolUseId, record } of records) {
      try {
        this._store.rememberAttribution(this._sessionId, toolUseId, record);
      } catch (error) {
        diagnostics.push(diagnostic('attribution_remember_failed',
          `attribution record for tool use ${toolUseId} could not be kept: ${error.message}`));
      }
    }
  }

  // The context a capture operation hands `resourceKeysOf`: a session-bound `recall` of the Attribution Record the Store holds of a call,
  // and no `remember`, because capture only reads what ingestion kept. Capture has no diagnostics exit, so a failed read is just a miss.
  // The store method is looked up at call time, so a store without it fails like any other read does.
  _captureContext() {
    const sessionId = this._sessionId;
    if (!sessionId) return {};
    return {
      recall: (toolUseId) => {
        try {
          return this._store.recallAttribution(sessionId, toolUseId);
        } catch {
          return null;
        }
      },
    };
  }

  _installFreshRuntime(sourceLocator, projection, surface) {
    // Stale measurement state is invalidated before the frame's batches reach anything.
    this._liveMark = false;
    this._epochStart = null;
    this._sourceLocator = sourceLocator ?? null;
    this._engine = this._createEngine({ resolveModelPolicy: this._resolveModelPolicy });
    this._projection = projection ?? this._createProjection(this._sourceLocator, this._resolveModelPolicy, this._readings);
    this._installSurface(surface);
  }

  // The open epoch alone is taken again: `_epochStart`, and with it the identity the scores are carried by, stays, since no
  // boundary is among the frame's batches.
  _rewindEpoch(projectionRewound) {
    this._liveMark = false;
    this._engine.rewindEpoch();
    if (!projectionRewound) this._projection.rewindEpoch();
  }

  // The identity of the open epoch, the session and the Source entry it started at, separated by a character neither holds.
  _epochIdentity() {
    return `${this._sessionId}\u0000${this._epochStart ?? ''}`;
  }

  // Whether the Store keeps this watcher's scores: a formal watcher opted in, for a session whose Source it has observed, since
  // what the Store holds of the session is read at that first observation and a write ahead of it would replace it unread.
  _keepsScores() {
    return this._persistResourceScores && Boolean(this._sessionId) && this._hasObservedSource;
  }

  // The snapshot the Store holds of the session whose Source has just been observed for the first time; true when this frame read it.
  _loadScores(diagnostics) {
    if (this._scoresLoaded || !this._keepsScores()) return false;
    this._scoresLoaded = true;
    try {
      const row = this._store.load(this._sessionId, RESOURCE_SCORES_KEY);
      this._scoreSnapshot = typeof row?.identity === 'string' && row.scores !== null && typeof row.scores === 'object' ? row : null;
    } catch (error) {
      diagnostics.push(diagnostic('resource_scores_load_failed',
        `resource scores of session ${this._sessionId} could not be read: ${error.message}`));
    }
    return true;
  }

  // The snapshot is no longer any epoch's to restore: dropped here and, for a session the Store keeps scores of, from the Store.
  _dropScores(diagnostics) {
    this._scoreSnapshot = null;
    if (!this._keepsScores()) return;
    try {
      this._store.delete(this._sessionId, RESOURCE_SCORES_KEY);
    } catch (error) {
      diagnostics.push(diagnostic('resource_scores_delete_failed',
        `resource scores of session ${this._sessionId} could not be deleted: ${error.message}`));
    }
  }

  // The Engine drops its tiers with their epoch, so only a rebuild that ends in the epoch they were written in carries
  // them forward, and only for the keys the rebuilt epoch holds. A snapshot of another epoch is dropped, so a later rebuild
  // back to that epoch takes nothing back. The batch goes through the Engine's own validation.
  _restoreScores(diagnostics) {
    const saved = this._scoreSnapshot;
    if (saved === null) return;
    if (saved.identity !== this._epochIdentity()) {
      this._dropScores(diagnostics);
      return;
    }
    const held = new Set(this._engine.scoreCandidates().map(({ key }) => key));
    this._engine.applyScores(Object.fromEntries(Object.entries(saved.scores).filter(([key]) => held.has(key))));
  }

  // The one closed-segment consumer behind a successful epoch and an explicit close.
  _consumeClosedSegment(result, captureMode, diagnostics) {
    this._liveMark = false;
    const closedSegment = result.closedSegments[0] ?? null;
    // Exactly once per successful transition, whether or not a segment was closed: the Projection installs a
    // fresh sidecar on this call, and a segment that closed empty must not leave its facts to be joined onto
    // the next one.
    const finished = this._projection.finishSegment(closedSegment, { captureMode });
    for (const entry of finished.diagnostics) diagnostics.push(entry);
    if (closedSegment == null) return;
    // A watcher with no session identity has nothing to key an archive row on.
    if (!this._sessionId) return;

    const archivedAt = captureMode === 'replay'
      ? (lastValidStepTimestamp(closedSegment) ?? this._now())
      : this._now();
    const snapshot = {
      ...closedSegment.metrics,
      model: closedSegment.epochModel,
      projectId: this._projectId,
      archiveSource: captureMode,
      archivedAt,
    };

    let profile;
    try {
      profile = this._store.archiveSegmentProfile(this._sessionId, closedSegment.segment, snapshot, closedSegment.paths);
    } catch (error) {
      // Profile archival failure is non-blocking after the Engine transition.
      diagnostics.push(diagnostic('segment_profile_persist_failed',
        `segment ${closedSegment.segment} profile persistence failed: ${error.message}`));
      return;
    }
    if (profile?.status !== 'archived' && profile?.status !== 'already_archived') return;
    if (!finished.artifact) return;
    try {
      const telemetry = this._store.archiveSegmentTelemetry(this._sessionId, closedSegment.segment, finished.artifact);
      if (telemetry?.status === 'failed_retryable') {
        diagnostics.push(diagnostic('segment_telemetry_persist_failed',
          `segment ${closedSegment.segment} telemetry persistence is retryable`));
      }
    } catch (error) {
      diagnostics.push(diagnostic('segment_telemetry_persist_failed',
        `segment ${closedSegment.segment} telemetry persistence failed: ${error.message}`));
    }
  }

  // ── Named reads ────────────────────────────────────────────────────────────

  // The C ratio a read reports. The Engine holds no epoch policy until the epoch's first measured step, so
  // it answers null until then; a read model resolves a policy for the model it is displaying, which is what
  // makes the ratio finite from the first poll and a saved price visible before any step has landed.
  // It fires ONLY on a null, so a resolved epoch policy is never masked.
  _readCRatio(engineCRatio, modelId) {
    if (engineCRatio != null) return engineCRatio;
    return this._resolveModelPolicy(modelId ?? '').cRatio;
  }

  // Where the ratio `_readCRatio` reports comes from, resolved for the model that ratio is read for: the epoch model once the
  // Engine holds an epoch policy, the displayed model until then.
  _readCRatioSource(engineCRatio, epochModel, latestMeasuredModel) {
    return this._resolveModelPolicy((engineCRatio != null ? epochModel : latestMeasuredModel) ?? '').cRatioSource;
  }

  getStatus() {
    const status = this._engine.getStatus();
    // The Engine reports only the unavailability it can see. Whether a Source was ever observed is the
    // application's own fact, so `no_transcript` is decided here.
    const rateLamp = status.rateLamp.reliable
      ? status.rateLamp
      : {
        ...status.rateLamp,
        unavailableReason: (status.apiCalls === 0 && !this._hasObservedSource) ? 'no_transcript' : 'insufficient_data',
      };
    const now = this._now();
    return {
      L: status.L, B: status.B, bDefault: status.bDefault, g: status.g,
      x: status.x, dhat: status.dhat, xSweet: status.xSweet, u: status.u, pp: status.pp,
      mf: status.mf, br: status.br,
      // The displayed model identity is the latest measured step's, while every policy value the reads
      // derive comes from the epoch model.
      model: status.latestMeasuredModel ?? '',
      cRatio: this._readCRatio(status.cRatio, status.latestMeasuredModel),
      cRatioSource: this._readCRatioSource(status.cRatio, status.model, status.latestMeasuredModel),
      cacheTtl: cacheTtlStateOf(status, now),
      segment: status.segment, apiCalls: status.apiCalls,
      uptime: Math.floor((now - this._startMs) / 1000),
      rateLamp,
      sourceLocator: this._sourceLocator,
    };
  }

  getHistory() {
    return this._engine.getHistory().map(point => ({
      // The Engine holds normalized integers so nothing but a number crosses the Harness seam; the retained
      // wire form is the source's own ISO text, which round-trips through this conversion.
      ts: point.ts == null ? null : new Date(point.ts).toISOString(),
      segment: point.segment, L: point.L, B: point.B, g: point.g,
      bDefault: point.bDefault, u: point.u, pp: point.pp,
      miss: point.miss, cacheRead: point.cacheRead, cacheCreation: point.cacheWrite,
      turnSeq: point.turnSeq, foldedSeq: point.foldedSeq,
      ...(point.amberStockL === undefined ? {} : { amberStockL: point.amberStockL }),
    }));
  }

  getBucketData() {
    const bucket = this._engine.getBucketData();
    const skills = [];
    const paths = [];
    for (const row of bucket.paths) {
      // `lineNumbers` and `fullSnapshot` are the Engine row's internal members, and the application's bucket read leaves them out.
      const { path, lineNumbers, fullSnapshot, ...common } = row;
      if (isSkillKey(path)) {
        skills.push({ name: skillNameOf(path), ...common });
        continue;
      }
      paths.push({ path, ...common });
    }
    const residual = { bash: [], mcp: [], agent: [], tool: [] };
    for (const group of bucket.residual) {
      const family = group.meta?.kind;
      if (!RESIDUAL_FAMILIES.has(family)) continue;
      const tokens = Math.round(group.tokens);
      if (tokens <= 0) continue;
      const common = { tokens, count: group.count, lastTurn: group.lastTurn, lastCallSeq: group.lastCallSeq, touchSeqs: group.touchSeqs };
      if (family === 'mcp') residual.mcp.push({ tool: group.groupKey, ...common });
      else residual[family].push({ name: group.groupKey, detail: group.meta.detail || '', ...common });
    }
    for (const family of Object.keys(residual)) residual[family].sort((a, b) => b.tokens - a.tokens);
    return {
      dead: bucket.dead,
      skills, paths, residual,
      totalB: bucket.totalB, totalL: bucket.totalL, bDefault: bucket.bDefault,
      totalResidualRaw: bucket.totalResidualRaw, totalResidual: bucket.totalResidual,
      currentTurnSeq: bucket.currentTurnSeq, segment: bucket.segment,
    };
  }

  // `view` where it can be read. A surface that could not be read holds no answer, which is no empty set, so the reader throws.
  _readableView(view) {
    if (!view.known) throw new Error('the surface of the session could not be read, so what it holds is unknown');
    return view;
  }

  // The line keys the surface view holds of one file, ascending: an empty list for a file held with no line, null when it holds no resource at that path and for a Skill
  // key, whose number key 1 is no line of any file; it throws where the view is unknown (`_readableView`).
  getHeldLines(path) {
    if (isSkillKey(path)) return null;
    const held = this._readableView(this._surfaceView).heldOf(path);
    return held === null ? null : held.lines.map(({ key }) => key);
  }

  // The lines of the file at `path` that its tier selects now, ascending. The composition's `selectLines` takes the lines the view holds and the tier the Engine scores the file at, and returns an empty list where the tier takes none of them. `text` is the caller's own read of the Working Tree, so nothing is read here and nothing is kept.
  // Null for a path the view does not hold, a Skill key, a watcher composed with no selection and a file with no held line `text` has; it throws where the view is unknown.
  selectHeldLines(path, text) {
    if (this._selectLines === null || isSkillKey(path)) return null;
    const lines = this.getHeldLines(path);
    if (lines === null) return null;
    const { tier } = this._engine.scoreCandidates().find(({ key }) => key === path);
    return this._selectLines({ resourceKey: path, text, lines, tier });
  }

  // The value host wiring persists unchanged as `profile_snapshot`. `b_total` is the UNCAPPED resident total:
  // the read-time cap belongs to the live dashboard, while persistence needs the belief its own path rows sum
  // into, or `dead + Σ paths` would exceed the total it is stored beside.
  getTerminalSnapshot() {
    const status = this._engine.getStatus();
    const bucket = this._engine.getBucketData();
    const paths = bucket.paths.map(({ path, tokens }) => ({ path, tokens }));
    let bTotal = bucket.dead;
    for (const { tokens } of paths) bTotal += tokens;
    return {
      b_total: bTotal,
      g_final: status.g,
      l_peak: status.L,
      c_ratio: this._readCRatio(status.cRatio, status.latestMeasuredModel),
      turns: status.turnSeq,
      mf: status.mf,
      br_exit: status.br,
      paths,
      model: status.latestMeasuredModel ?? '',
      segment: status.segment,
    };
  }

  getCurrentModel() {
    return this._engine.getStatus().latestMeasuredModel;
  }

  // The EPOCH model: the first measured step's model in the current epoch, which is what every
  // model-DEPENDENT value resolves its policy from. Distinct from `getCurrentModel()`, the latest measured
  // step's identity, which is what a status display shows. The two genuinely differ within one epoch, and a
  // consumer that keys persistent state on the model needs this one — keying on the latest identity would
  // move the key mid-epoch. Deliberately NOT a member of `getStatus()`: that result's shape is compared
  // key-for-key, so widening it would itself be a wire change.
  getEpochModel() {
    return this._engine.getStatus().model;
  }

  getCurrentCtp() {
    return this._resolveModelPolicy(this.getCurrentModel()).ctp;
  }

  // The scale the open epoch's wallet clock settles and shows at: the cadence it locked, the default before that and for a watcher whose host reads none. A read, never a lock.
  walletIntervalScale() {
    return this._walletCadence?.identity === this._epochIdentity() ? this._walletCadence.scale : DEFAULT_WALLET_SCALE;
  }

  // The Rate Lamp manager's one call, at the open epoch's first reliable frame, to fix the cadence the epoch settles at: the Store's record of this epoch where there is one, else what the host's reader names now, recorded. The lock is process memory afterwards, so an epoch asks the Store at most once. A record the Store cannot give, or one it cannot take, leaves the epoch at the default for this watcher's lifetime: the diagnostic is the one report, no record is overwritten and nothing is retried. A host with no reader, or a watcher with no session, settles at the default and touches nothing.
  lockWalletCadence() {
    const diagnostics = [];
    if (this._readWalletCadence === null || !this._sessionId) return { scale: DEFAULT_WALLET_SCALE, diagnostics };
    const identity = this._epochIdentity();
    if (this._walletCadence?.identity === identity) return { scale: this._walletCadence.scale, diagnostics };
    let scale = DEFAULT_WALLET_SCALE;
    let row = null;
    let loaded = true;
    try {
      row = this._store.load(this._sessionId, WALLET_CADENCE_KEY);
    } catch (error) {
      loaded = false;
      diagnostics.push(diagnostic('wallet_cadence_load_failed',
        `the wallet cadence of session ${this._sessionId} could not be read: ${error.message}`));
    }
    if (loaded && row?.identity === identity && typeof row.cadence === 'string') {
      scale = walletCadenceScaleOf(row.cadence);
    } else if (loaded) {
      try {
        // The record is the id of the table the host's answer resolves to, so a value off the table is recorded as the default and a later read finds a record to use.
        const cadence = walletCadenceIdOf(this._readWalletCadence());
        this._store.save(this._sessionId, WALLET_CADENCE_KEY, { identity, cadence });
        scale = walletCadenceScaleOf(cadence);
      } catch (error) {
        diagnostics.push(diagnostic('wallet_cadence_save_failed',
          `the wallet cadence of session ${this._sessionId} could not be locked: ${error.message}`));
      }
    }
    this._walletCadence = { identity, scale };
    return { scale, diagnostics };
  }

  // The Engine's frame under the qualification the input last stated, with the application-owned stream revision.
  readRateLampFrame(sinceFoldedSeq) {
    return { ...this._engine.readRateLampFrame(sinceFoldedSeq, this._qualifiedCalls), streamRevision: this._streamRevision };
  }

  // Whole-batch application of the user's tiers: the Engine takes a local update or refuses the batch, and only a valid
  // write is kept for the rebuilds that follow, as the whole set of tiers the Engine then holds. The Engine hands that set
  // over before any tier moves, so a Store that cannot take it leaves the live tiers as they were and the throw is the write's.
  applyScores(scores) {
    return this._restamp(() => this._engine.applyScores(scores, (tiers) => {
      const snapshot = { identity: this._epochIdentity(), scores: tiers };
      if (this._keepsScores()) this._store.save(this._sessionId, RESOURCE_SCORES_KEY, snapshot);
      this._scoreSnapshot = snapshot;
    }));
  }

  // The anchor an automatic write names: the identity of the Context Epoch it was asked in.
  epochAnchor() {
    return this._epochIdentity();
  }

  // The automatic write of a calibration (`applyScores` is the user's and names no anchor): taken, as `applyScores` takes a
  // batch, only while the epoch the anchor names is the open one; a write asked in an epoch since ended is dropped, and the
  // reply says so (`stale`) with nothing changed.
  applyCalibration(scores, anchor) {
    if (anchor !== this._epochIdentity()) return { changed: false, rejected: [], stale: true };
    return this.applyScores(scores);
  }

  // The keys the open epoch holds with the tier each is scored at, for a consumer to choose among: a file held with no line included, which the monitor's file list reads.
  scoreCandidates() {
    return this._engine.scoreCandidates();
  }

  // What a model scores from, `{ held, listed }`: `held` is `scoreCandidates()`, every key a write may name, and `listed` the held resources that hold a line, the ones the model is shown and `others` covers (a skill holds its text as line key 1, so it is listed). A file an inner prune left with no line is held and not listed.
  scoreChoices() {
    return this._engine.scoreChoices();
  }

  // The same fold under a CANDIDATE batch. It validates through the same parse Apply does and mutates nothing, so the
  // position a consumer previews is the position the Apply it may follow with then reads.
  readScenario(scores) {
    return this._engine.readScenario(scores);
  }

  // The resolver's inputs changed outside the watcher, a saved price among them, so the Engine re-reads them. A changed ratio
  // moves the policy signature, so the Engine re-stamps every step of the open segment under it; it recomputes no closed
  // segment's extremum, leaves the Rate Lamp ledger's integral as it stands and does not move `streamRevision`, so the ledger
  // keeps what it already integrated and the re-stamped increments reach it with the frames drained after the change. The
  // Engine finalizer freezes the close-time ratio in the closed segment.
  refreshReadPolicies() {
    return this._restamp(() => this._engine.refreshReadPolicies());
  }

  // The one entry of the public operations that restamp the open segment. With a host outlet, the Rate Lamp frame the
  // budget reads (`readRateLampFrame`) is read whole before and after the operation and both go to the outlet, with the
  // cadence scale the epoch settles at, in the same synchronous call; an operation that throws or changes nothing hands
  // it nothing. A rebuild's restore of the scores calls the Engine directly and is no restamp here.
  _restamp(operation) {
    if (this._onBudgetRestamp === null) return operation();
    const before = this.readRateLampFrame(0);
    const result = operation();
    if (result.changed) this._onBudgetRestamp({ before, after: this.readRateLampFrame(0), scale: this.walletIntervalScale() });
    return result;
  }

  // ── Handoff operations ─────────────────────────────────────────────────────

  // What the tiers in force keep, as the next session will read it: each non-N file read once from the Working Tree now, with
  // the lines its tier selects (`selectHeldLines`'s rule), none where it selects none, a file that cannot be read or holds none of its held lines left out; each skill at A, bar the handoff's own (`isHandoffOwnSkillKey`, by the harness's canonical name of the skill), which no handoff keeps and whose tokens the contribution leaves out; and
  // what the non-N resources contribute to the baseline at the last measurement point, zero before one. The disk may have
  // moved since that point, so the selection and the contribution can differ.
  // Only the resources the surface view holds count, in the selection and in the contribution alike: a file the view holds at no line is not held, and a file is selected by the lines the view holds of it, while the contribution of each counted resource stays its formal one.
  // `held` is the view of an earlier point of the log (a pause's cut, `_cutAt`), else the one the last applied frame left; one that is unknown throws (`_readableView`).
  _keptByTiers(held = null) {
    const view = this._readableView(held ?? this._surfaceView);
    const lines = view.heldPaths();
    const heldSkills = view.heldSkills();
    const inView = key => !isHandoffOwnSkillKey(key, this._canonicalSkillName) && (isSkillKey(key) ? heldSkills.has(skillNameOf(key)) : (lines.get(key)?.length ?? 0) > 0);
    const files = [];
    const skills = [];
    for (const { key, kind, tier } of this._engine.scoreCandidates()) {
      if (tier === 'N' || !inView(key)) continue;
      if (kind === 'skill') { skills.push(skillNameOf(key)); continue; }
      const text = this._selectLines === null || this._readText === null ? null : this._readText(key);
      const selected = text === null ? null : this._selectLines({ resourceKey: key, text, lines: lines.get(key), tier });
      if (selected != null) files.push({ path: key, lines: selected });
    }
    const keptTokens = this._engine.getBucketData().paths
      .reduce((sum, row) => (row.tier === 'N' || !inView(row.path) ? sum : sum + (row.bContribution ?? 0)), 0);
    return { files, skills, keptTokens };
  }

  // What a call's `keywords` make of the handoff that is being made: the rows to freeze into the topic table (`registerTopics`, over the last member of the lineage `lineageOf` gives, the segment the handoff closes) and,
  // from the verdicts, the answer's `report` (none where the call carried none). A call with no topic to judge reads no log, no note and no lineage: `lineageOf` is asked only where a topic has a literal to scan, inside the
  // boundary of the registration. A registration that throws (an unreadable lineage included) leaves no row, and every topic that had a literal to judge is reported as not stored. `reportStored()` is the answer when
  // the rows could not be written: the topics that had them are reported as not stored.
  async _registerKeywords({ keywords, handoff, lineageOf }) {
    const received = receiveKeywords(keywords);
    let registered = { rows: [], reasonOf: () => null };
    let failed = new Set();
    if (received.topics.length > 0) {
      try {
        const reader = createBlockReader({ store: this._store, lineage: lineageOf(), dialogueSource: this._dialogueSource, dialogueProjection: this._dialogueProjection });
        registered = await registerTopics({ handoff, reader, member: reader.members.length - 1, received });
      } catch (error) {
        if (process.env.SW_DEBUG) console.error('[topic-register]', error?.message || error);
        failed = new Set(received.topics.map(({ key }) => key));
      }
    }
    const reportOf = (failedKeys) => {
      const { added, rejected } = settleKeywords(received, registered.reasonOf, failedKeys);
      return keywords === undefined ? null : { added, ...(rejected.length > 0 ? { rejected } : {}) };
    };
    return {
      rows: registered.rows,
      report: reportOf(failed),
      reportStored: () => reportOf(new Set(registered.rows.map(row => row.topicKey))),
    };
  }

  // Writes the rows of a registration under the handoff `handoffId` that is stored by now and answers its report; a write that fails leaves none of the rows and answers as `reportStored` of the registration.
  _writeTopicRows(handoffId, registration) {
    if (registration.rows.length === 0) return registration.report;
    try {
      this._store.insertTopicRows(handoffId, registration.rows);
      return registration.report;
    } catch (error) {
      if (process.env.SW_DEBUG) console.error('[topic-rows-write]', error?.message || error);
      return registration.reportStored();
    }
  }

  // The lineage `forNewHandoff` gives the calling session at `createdAt`, whose last member is the segment that session has made so far: what a call's `keywords` are judged over, a revision's as a new
  // handoff's, whichever session made the handoff the call revises.
  _lineageOfCall(createdAt) {
    return forNewHandoff({
      store: this._store, projectId: this._projectId || null, sessionId: this._sessionId, sourceLocator: this._sourceLocator ?? null, createdAt,
    }).lineage;
  }

  // What a handoff prepared at `checkpoint` is cut by, `{ held }`, or null where the checkpoint cannot be read. `held` is the surface view of the log ahead of the pause the open Context Epoch is in (`pauseSeq` of `phaseOf` over the handoff view `syncTo` reads at the checkpoint, the log ahead of it read by `surfaceBefore`), null outside a pause, where `_keptByTiers` reads the surface the last applied frame left.
  // A host that injected no readers, and a call that names no checkpoint, cut nothing. A cut that cannot be read throws and is never replaced by the surface the last frame left.
  async _cutAt(checkpoint) {
    if (this._syncTo === null || checkpoint === undefined) return { held: null };
    const handoff = this._syncTo(checkpoint);
    if (handoff === null) return null;
    const { pauseSeq } = phaseOf(handoff);
    if (pauseSeq === null) return { held: null };
    const held = await this._surfaceBefore(pauseSeq);
    if (held === null) throw new Error(`session ${this._sessionId} has no entry to read what it held before the pause`);
    return { held };
  }

  // A registration scans the calling session's segment at the cutoff of that attempt. It resolves lineage only where a topic has a literal to scan. Topic rows are written after the handoff row, under its id and project; the legacy keywords column is not assigned.
  // The checkpoint is read before anything else: one that cannot be read refuses the call as a whole, a revision included, with nothing written and the same call free to be made again.
  async prepareHandoff({ summary, nextTask, loadToken, keywords, checkpoint } = {}) {
    const cut = await this._cutAt(checkpoint);
    if (cut === null) {
      return {
        status: 'error', error: 'checkpoint_unavailable', retryable: true,
        instruction: "No handoff was stored: this call's session state is not readable yet. prepare_handoff can be called again later.",
      };
    }
    const engineMeasurement = this._engine.getHandoffMeasurement();
    const measurement = {
      ...engineMeasurement,
      measurement: {
        ...engineMeasurement.measurement,
        cRatio: this._readCRatio(engineMeasurement.measurement.cRatio, engineMeasurement.epochModel),
      },
    };
    // Mode, read from the stored row before any input is judged: a token naming no row is an error whatever
    // else the call carries, an undelivered row is patched, and a delivered row or no token at all creates.
    const hasToken = typeof loadToken === 'string' && loadToken.length > 0;
    const stored = hasToken ? this._store.getHandoffByToken(loadToken) : null;
    if (hasToken && !stored) {
      return {
        status: 'error', error: 'token_not_found',
        instruction: 'The provided load_token does not exist. Omit it to create a new handoff.',
      };
    }

    const request = {
      input: { summary, nextTask },
      measurement,
      // Only file resources are bucket candidates; a Skill carries no path a consumer could re-read.
      filePaths: measurement.paths.filter(row => !isSkillKey(row.path)),
      kept: this._keptByTiers(cut.held),
      ctp: this._resolveModelPolicy(measurement.epochModel).ctp,
      projectRoot: this._projectRoot,
    };

    if (stored && stored.deliveredAt == null) {
      const invalid = this._handoff.checkInput(request.input, { creating: false });
      if (invalid) return invalid;
      const registration = await this._registerKeywords({
        keywords,
        handoff: { sessionId: this._sessionId, projectId: stored.projectId ?? null, transcriptPath: this._sourceLocator ?? null },
        lineageOf: () => this._lineageOfCall(this._handoff.createdAt()),
      });
      const patch = this._handoff.composePatched({
        ...request, stored, transcriptPath: this._sourceLocator ?? null, keywordsPatched: registration.report !== null,
      });
      if (patch.status === 'error') return patch;
      if (this._store.updateHandoff(loadToken, patch.row)) return this._readyReply(loadToken, patch, this._writeTopicRows(stored.handoffId, registration));
      // The guarded write found the row delivered since it was read: a delivered row is immutable, so the
      // call is a new handoff and answers to the create-mode checks.
    }

    const invalid = this._handoff.checkInput(request.input, { creating: true });
    if (invalid) return invalid;
    const projectId = this._projectId || null;
    const createdAt = this._handoff.createdAt();
    const composed = this._handoff.composePrepared(request);
    if (composed.status === 'error') return composed;
    const registration = await this._registerKeywords({
      keywords,
      handoff: { sessionId: this._sessionId, projectId, transcriptPath: this._sourceLocator ?? null },
      lineageOf: () => this._lineageOfCall(createdAt),
    });

    const row = {
      ...composed.row,
      sessionId: this._sessionId,
      segment: measurement.segment,
      projectId,
      transcriptPath: this._sourceLocator ?? null,
      createdAt,
    };
    const written = this._writeHandoffRow(row, composed);
    if (written.status === 'error') return written;
    return this._readyReply(written.loadToken, composed, this._writeTopicRows(written.handoffId, registration));
  }

  _readyReply(loadToken, composed, keywordsReport = null) {
    const out = { status: 'ready', load_token: loadToken, ...composed.response };
    if (keywordsReport !== null) out.keywords = keywordsReport;
    if (composed.patched) out.patched = composed.patched;
    out.instruction = this._handoff.instructionFor(loadToken);
    return out;
  }

  // Always an insert under a freshly minted token: a patch is `updateHandoff`'s, and a delivered row has
  // immutable telemetry, so it is never rewritten at a different instant than its recorded delivery.
  _writeHandoffRow(row, composed) {
    for (const candidate of this._handoff.candidateTokens(composed.tokenSeed)) {
      try {
        const { handoffId } = this._store.insertHandoff({ ...row, loadToken: candidate });
        return { loadToken: candidate, handoffId };
      } catch (error) {
        if (error.errcode !== 2067) throw error;   // 2067 is the UNIQUE collision this retry exists for
      }
    }
    return { status: 'error', error: 'token_collision' };
  }

  searchHandoffs({ query, queryMode } = {}) {
    if (!this._store.ftsAvailable) return { status: 'error', error: 'search_unavailable' };
    let results;
    try { results = this._store.searchHandoff(this._handoff.searchExpression(query, queryMode), { projectId: this._projectId }); }
    catch { return { status: 'error', error: 'invalid_query' }; }
    return this._handoff.searchResponse(results);
  }

  // The handoffs of this session's project a person may pick one from, the rows both hosts' pickers show,
  // `{ loadToken, age, nextTask, deliveredAt }` in the Store's browsing order. Unlike `deliverHandoff` it delivers
  // nothing and applies no auto-match window, producer exclusion or cap; a null project is an empty catalog, and a
  // Store failure propagates.
  listHandoffCandidates() {
    return this._store.listHandoffCandidatesByProject(this._projectId).map(({ loadToken, createdAt, nextTask, deliveredAt }) => ({
      loadToken, age: formatAge(createdAt), nextTask, deliveredAt,
    }));
  }

  // The handoff a delivery is of: `{ token }`, the one the caller names or the one pending for the project that this
  // session may auto-match, or `{ answer }`, what a delivery of no one handoff answers, none pending or several.
  // It writes nothing.
  _chooseHandoff(loadToken) {
    if (typeof loadToken === 'string' && loadToken.length > 0) return { token: loadToken };
    if (!this._projectId) return { answer: { found: false } };
    const pending = this._store.findPendingHandoffsByProject(this._projectId, this._sessionId, {
      ttlMs: HANDOFF_TTL_DAYS * 24 * 3600 * 1000,
    });
    if (pending.status === 'none') return { answer: { found: false } };
    // Nobody should be stamped while more than one candidate matches: the caller names one instead.
    if (pending.status === 'ambiguous') return { answer: this._handoff.ambiguityResponse(pending.rows) };
    return { token: pending.row.loadToken };
  }

  // The delivery of a handoff in one step, for a caller that reads nothing between the choice of the handoff and its
  // claim. One session, segment and project captured at entry, so the delivery describes the consumer that actually
  // claimed the row. A session-bound delivery reads the row and projects its payload in the claim's transaction,
  // ahead of the binding, so a keep list that cannot be parsed is refused before anything is bound or recorded; the
  // projection is answered, and the load hashes stamped, only once the delivery has committed. A delivery with no
  // session is a pure read: nothing is bound, recorded or stamped.
  async deliverHandoff({ loadToken } = {}) {
    const sessionId = this._sessionId;
    const consumerSegment = this._engine.getStatus().segment;

    const chosen = this._chooseHandoff(loadToken);
    if (chosen.answer) return chosen.answer;
    const { token } = chosen;

    let projection = null;
    const delivered = this._store.deliverHandoffByToken(token, {
      sessionId, loaderVersion: this._loaderVersion, consumerSegment,
      refuseIf: (row) => {
        projection = this._handoff.projectDelivered(row);
        return projection.found ? null : projection;
      },
    });
    if (!delivered) return { found: false };
    if (delivered.ok === false || delivered.found === false) return delivered;
    this._stampLoadHashes(delivered, sessionId);
    return projection;
  }

  // The first step of a delivery in two: the payload of the handoff a token names, with the revision it stands at.
  // Nothing is bound or recorded. What the caller does with the payload takes as long as it takes; `commitHandoff`
  // takes the revision back, so the delivery it records is of the content the caller read.
  stageHandoff({ loadToken }) {
    const row = this._store.getHandoffByToken(loadToken);
    return row ? this._handoff.projectStaged(row) : { found: false };
  }

  // The second step: record this session's delivery of the revision `stageHandoff` gave, the claim and the
  // load hashes as `deliverHandoff` makes them. A handoff revised since is refused as the delivery's own
  // unavailable answer (retryable) with none of its content, and a handoff another session has delivered at that
  // revision is a duplicate. The answer carries no content: the caller has it from `stageHandoff`.
  commitHandoff({ loadToken, revision } = {}) {
    const sessionId = this._sessionId;
    const delivered = this._store.commitHandoffByToken(loadToken, revision, {
      sessionId, loaderVersion: this._loaderVersion, consumerSegment: this._engine.getStatus().segment,
    });
    if (!delivered) return { found: false };
    if (delivered.ok === false) return delivered;
    this._stampLoadHashes(delivered, sessionId);
    return { found: true, handoff_id: delivered.handoffId, claim_result: delivered.claimResult };
  }

  // Re-hash each kept path on THIS machine so a consumer can tell a carried file that moved from one that
  // did not. Only the bound primary stamps, so a duplicate consumer can never clobber the primary's record,
  // and a failure is a display loss rather than a delivery one.
  _stampLoadHashes(delivered, sessionId) {
    const isBoundPrimary = delivered.deliveredSessionId != null && delivered.deliveredSessionId === sessionId;
    if (!delivered.claimedNow && !isBoundPrimary) return;
    try {
      const stamped = this._handoff.stampLoadHashes(delivered, {
        projectRoot: this._projectRoot,
        force: delivered.claimedNow === true,
      });
      if (stamped) this._store.stampContentHashLoad(delivered.handoffId, stamped);
    } catch (error) {
      if (process.env.SW_DEBUG) console.error('[content_hash_load]', error.message);
    }
  }

  // ── Turn Notes ─────────────────────────────────────────────────────────────

  // One capture behind both entry points, so the skeleton and the submission can never see different Turns or slots.
  // It is synchronous and takes a readable Source read: an unavailable Source has an empty capture, which is
  // indistinguishable from a genuinely empty epoch whose submission would commit nothing, so each caller checks the
  // read first. `records` are the session's Turn Records, which fix the stored boundaries here and serve the
  // caller's pre-fill, coverage check and rows after.
  //
  // The caller awaits the Source FIRST, then reads the Store once, then goes on with no `await` through its
  // validations and writes. A Store read taken before the await would let a commit land in that window and freeze
  // a boundary the capture never saw; here the records, the capture and the writes are one uninterrupted step.
  _captureTurns(read, records) {
    const context = this._captureContext();
    return captureCurrentEpochTurns({
      observations: read.observations,
      dialogueProjection: this._dialogueProjection,
      resourceKeysOf: this._resourceKeysOf ? (pair) => this._resourceKeysOf(pair, context) : undefined,
      records,
      sealedSeqs: read.sealedSeqs,
    });
  }

  // The two files' one address, derived here and nowhere else. The key is the Context Epoch — this session
  // plus the anchor of the epoch's first slot — so a re-fetch after the epoch grew still finds the notes
  // already written, where a content fingerprint would rename the file on every new slot.
  _turnNotePaths(slots) {
    const [first] = slots;
    const anchor = first === undefined ? 'empty' : (first.frozen ? first.stored.anchorUuid : first.head.sourceEntryId);
    const dir = join(this._turnNotesRoot, `${safeSegment(this._sessionId)}-${safeSegment(anchor)}`);
    return { dir, skeletonPath: join(dir, 'skeleton.txt'), notesPath: join(dir, 'notes.md') };
  }

  // This session's Turn Records. The Store is the durable copy of a committed epoch's notes: the notes file is
  // retired the moment those rows land, while the next handoff in the same session keeps the epoch key and
  // therefore lands on that same, now absent, path.
  _storedRecords() {
    return this._store.listTurnNotes(this._sessionId);
  }

  async getTurnSkeleton() {
    const read = await this._dialogueSource.read(this._sourceLocator);
    // Throwing rather than reporting: the success shape has no way to say "the source could not be read",
    // and a zero-slot skeleton reads as a legitimate empty epoch whose submission would commit nothing.
    if (read.status !== 'ok') throw new Error('transcript is not readable; no turn skeleton can be captured');
    const records = this._storedRecords();
    const capture = this._captureTurns(read, records);
    // Ahead of every write and of the directory itself: a capture whose heads carry no persistable identity
    // or time can never commit, so its files would be an unredacted projection nothing could retire.
    if (!captureIsPersistable(capture)) {
      throw new Error('captured turn heads carry no persistable identity; no turn skeleton can be captured');
    }
    const { dir, skeletonPath, notesPath } = this._turnNotePaths(capture.slots);
    mkdirSync(dir, { recursive: true });
    // The read happens before any write. Every write refreshes an mtime and the stale-notes sweep ages a
    // directory by the newest mtime inside it, so a fetch that threw after rewriting would make an
    // already-expired directory unreapable.
    let existing = null;
    try { existing = readFileSync(notesPath, 'utf8'); }
    catch (error) {
      // ENOENT is the only read failure that means "no notes yet".
      if (error?.code !== 'ENOENT') throw new Error(`turn notes file cannot be read: ${notesPath}`);
    }
    // Both files are this operation's own output, so each is written whole. The notes file is written from the
    // slot set the capture has now: the section of a slot key the file already holds is carried over, the Store
    // pre-fills a slot the file has no body for, and a heading no slot of this capture names is not.
    writeFileSync(skeletonPath, buildSkeleton(capture, this._sessionId));
    writeFileSync(notesPath, renderNoteSections(
      slotKeysOf(capture.slots), storedSlotNotes(capture.slots, records), readNoteDrafts(existing),
    ));
    return {
      snapshot_id: snapshotDigest(capture),
      skeleton_path: skeletonPath,
      notes_path: notesPath,
      protocol: TURN_NOTE_PROTOCOL,
    };
  }

  async submitTurnNotes({ snapshot_id: snapshotId } = {}) {
    const read = await this._dialogueSource.read(this._sourceLocator);
    // Ahead of the fingerprint on purpose: an unreadable source has an empty capture whose digest a caller
    // can reproduce, so checking identity first would let the empty submission through.
    if (read.status !== 'ok') return { committed: false, error: 'invalid_snapshot' };
    let records;
    // Guarded, unlike the skeleton's read of the same thing: this operation's failure set is closed, so a
    // read failure takes the retryable class the write failure already takes.
    try { records = this._storedRecords(); }
    catch (error) {
      if (process.env.SW_DEBUG) console.error('[turn-note-read]', error?.message || error);
      return { committed: false, error: 'storage_unavailable', retryable: true };
    }
    const capture = this._captureTurns(read, records);
    if (snapshotDigest(capture) !== snapshotId) return { committed: false, error: 'stale_snapshot' };
    if (!captureIsPersistable(capture)) return { committed: false, error: 'invalid_snapshot' };

    const { dir, notesPath } = this._turnNotePaths(capture.slots);
    let raw = null;
    try { raw = readFileSync(notesPath, 'utf8'); } catch { /* absent or unreadable yields no section */ }
    const { sections, issues } = parseNoteSections(raw, slotKeysOf(capture.slots));
    issues.push(...collectNoteIssues({ slots: capture.slots, sections, records }));
    if (issues.length > 0) return { committed: false, error: 'invalid_notes', issues };

    const rows = buildTurnNoteRows({ turns: capture.turns, slots: capture.slots, sections, records, sessionId: this._sessionId });
    try { this._store.upsertTurnNotes(rows); }
    catch (error) {
      if (process.env.SW_DEBUG) console.error('[turn-note-write]', error?.message || error);
      return { committed: false, error: 'storage_unavailable', retryable: true };
    }
    // Only after the rows are in. A skeleton is an unredacted Turn History projection, and because
    // storage_unavailable is retryable, deleting any earlier would destroy the notes the retry has to read.
    try { rmSync(dir, { recursive: true, force: true }); }
    catch (error) { if (process.env.SW_DEBUG) console.error('[turn-note-cleanup]', error?.message || error); }
    return { committed: true };
  }
}

// The replay archive time: the last step time the closing segment actually carries. A segment whose steps
// carry no usable time falls back to the injected clock.
function lastValidStepTimestamp(closedSegment) {
  for (let i = closedSegment.steps.length - 1; i >= 0; i--) {
    const timestamp = closedSegment.steps[i].timestamp;
    if (typeof timestamp === 'number' && Number.isFinite(timestamp)) return timestamp;
  }
  return null;
}
