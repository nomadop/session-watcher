// lib/measurement-projection.js — shared Measurement Projection.
// Turns one ordered normalized observation into MeasurementRecords, and owns the state that is nobody
// else's: the native tool correlation (which tool use is still waiting for which result), the per-epoch
// scratch native interpretation keeps between calls, the Segment Telemetry sidecar for the current
// segment, the count of main calls a Source has stated, the expected recall share those calls' verdicts give and the
// per-point file estimates. All of it is Projection-local — a pending correlation reaches no Engine record, scratch is
// opaque here, no telemetry fact alters measurement, and the count and the share reach the Engine only as the ordinal
// and the share a usage step names. `rewindEpoch` takes the open epoch's observations again: its own state goes.
//
// With an injected `valueFiles`, each new usage (the first of its message id in the epoch, which is the Engine's
// measurement point) is preceded by a `file-values` record for the files effects have touched since the last new
// usage. A file is read from the Working Tree at the first point after the effect that touched it last, and that reading
// is kept in `readings` under that effect's tool use id and the file. `readings` is the caller's and outlives this
// Projection, so a rebuild takes the reading of the same effect again whatever the disk has become and reads the disk
// only for an effect it holds none of; matching replays Attribution Records and reads nothing. The estimates are priced
// under the model of the epoch's first new usage, whether or not that usage has stock. A revision states nothing and
// keeps the touched set; an epoch boundary and `finishSegment` end the touched set, not the readings.
//
// A frame context that carries `afterCommit(action)`, `defer({ wait, settle })` and the `frame` it stands for is a prepared frame: it is projected whole before the
// Engine has seen any of it, and what the Projection and its interpreters do for it outside this module's own working state waits for its
// commit. The scratch it works in is a copy of the epoch's, which the interpreter does not edit in place (`foldInto`
// of `lib/tool-evidence.js`), so what a reader holds of the scratch stays as it was; the Segment Telemetry of each observation, and the restart of the sidecar by a rewind, are staged
// with `afterCommit` and run in the order of the observations, so the sidecar a segment's `finishSegment` takes is what the frames committed before it and the observations of its own frame ahead of its boundary have merged;
// and a file's estimate that waits for a grammar is stated by `defer`, its `wait` a function the frame calls once it is projected whole and its record holding its values once `settle` has run.
// The Projection keeps the id of the frame it copied the scratch for and nothing else of it. A frame context with none of these is applied at once, as before.
//
// It speaks the Engine's record vocabulary as plain discriminant strings and imports nothing from
// `lib/measurement/`: the record Interface is local, trusted, unversioned data, so a shared constant would
// only re-couple the two owners. Native interpretation arrives as injected functions, so this module holds
// no tool name, adapter, or result-parsing rule of its own, and the frame context it hands them is the
// caller's, passed through untouched.

import { RECALL_SHARE_ALPHA } from './constants.js';
import { isSkillKey } from './resource-key.js';

// ─── Segment Telemetry sidecar ───────────────────────────────────────────────

function emptyFacts() {
  return { toolUseIds: new Set(), loadToken: null, pathEvents: [] };
}

// The archived storage shape, per closed step. `cacheCreation` is the stored name for the cacheWrite bucket.
function stepRowFor(step, facts) {
  return {
    foldedSeq: step.foldedSeq,
    ts: step.timestamp,
    input: step.usage.input,
    output: step.usage.output,
    cacheRead: step.usage.cacheRead,
    cacheCreation: step.usage.cacheWrite,
    toolCalls: facts ? facts.toolUseIds.size : 0,
    loadToken: facts ? facts.loadToken : null,
  };
}

// One join of the detached closing facts to the closed segment's steps, by step id. `eventOrdinal` restarts
// per step and follows the order the events arrived in, which is the only order that exists: the sidecar
// records arrival, not any native position.
function joinFacts(factsByStepId, closedSegment) {
  const steps = [];
  const events = [];
  for (const step of closedSegment.steps) {
    const facts = factsByStepId.get(step.id) ?? null;
    steps.push(stepRowFor(step, facts));
    if (!facts) continue;
    let eventOrdinal = 0;
    for (const event of facts.pathEvents) {
      events.push({
        foldedSeq: step.foldedSeq,
        eventOrdinal: eventOrdinal++,
        path: event.path,
        rawPath: event.rawPath,
        toolType: event.toolType,
        isFullRead: event.isFullRead,
      });
    }
  }
  return { steps, events };
}

// ─── Projection ──────────────────────────────────────────────────────────────

export function createMeasurementProjection({
  scope,
  context,
  captureSources,
  interpretToolUse,
  completeToolResult,
  interpretSkillPayload,
  valueFiles,
  lazyValues = null,
  readings = new Map(),
}) {
  const invariantPrefix = `${scope.replaceAll('-', ' ')} invariant`;

  function invariant(ok, message) {
    if (!ok) throw new Error(`${invariantPrefix}: ${message}`);
  }

  function diagnostic(code, message) {
    return { scope, code, message };
  }

  invariant(valueFiles === undefined || typeof valueFiles === 'function', 'valueFiles must be a function');
  invariant(lazyValues === null || (valueFiles !== undefined && typeof lazyValues.warm === 'function' && typeof lazyValues.prepare === 'function'),
    'lazyValues must be { warm, prepare } beside valueFiles');

  // One call per tool use id per epoch, charged at its first result, with one phase per id: `held` (a
  // result seen before any use — the Source does not order a result after its use), `issued` (a use with
  // nothing to await), `await-result`, `await-skill-payload`, `completed`. A use whose call is past its
  // result is a revision of that call and arms nothing.
  let callByToolUseId = new Map();
  // One epoch's, created and cleared beside the calls above; what it holds is the interpreter's own.
  let scratch = new Map();
  let sidecarByStepId = new Map();
  // How many boundaries of a prepared frame have ended their epoch's working state already and whose `epoch` record the Engine has not taken yet: that record's `finishSegment` ends no epoch again.
  let projectedBoundaries = 0;
  // The main calls this Projection has been told of, for its whole life: a usage step reads its own call's place
  // in it. A Source with no such facts leaves it at zero.
  let mainCalls = 0;
  // What the main calls since the last usage step state of themselves as extra requests that only read events back: how
  // many have a bill and the sum of those bills. A step carries it with the calls it follows, a call that reported no
  // usage included. A step whose stock is zero records no frame, so the Engine keeps what it carries for the next one;
  // the first frame of an epoch closes no interval, so what reaches it from before the boundary is read by none.
  let recallSince = { priced: 0, net: 0 };
  // The share of the main calls of the open epoch that are pure recall, an exponential average over the calls a Source
  // classifies (`pure` counts 1, `other` 0, `unknown` none) in the order it states them, from a prior of zero; null
  // until the first classified call. A usage step reads the share as it stood before its own call's verdict, so no
  // measured point sees the classification of its own request, whenever that arrives.
  let share = null;
  let shareAtCall = null;
  // The per-point file estimates (`valueFiles` injected): the files effects have touched since the last new usage, each
  // with the tool use id of the effect that touched it last, and the ids of the epoch's usages end with the epoch. The
  // chars-per-token pair of the model of the epoch's first new usage, which the Engine fixes the epoch's model by too, a
  // usage with no stock included, is set by that usage of every epoch. `readings`, tool use id → file key → the entry
  // `valueFiles` answered, is the caller's: it outlives the Projection and every epoch, and the SessionWatcher replaces it
  // at a rotate only.
  let touched = new Map();
  let usageIds = new Set();
  let epochCtp = null;
  // The id of the prepared frame whose scratch copy is in use.
  let stagedFor = null;

  function endEpoch() {
    callByToolUseId = new Map();
    scratch = new Map();
    touched = new Map();
    usageIds = new Set();
  }

  // The expected share restarts with a true epoch or a rewind of the epoch, whose replay of the epoch's main-call facts,
  // which an inner seal keeps whole, states it again: `endEpoch`, which `finishSegment` runs as well, leaves it
  // (`test/measurement-projection.test.js` `finishing a segment alone does not`).
  function restartEpoch() {
    endEpoch();
    share = null;
    shareAtCall = null;
  }

  // The sidecar of the epoch so far, replaced by a new one.
  function takeFacts() {
    const facts = sidecarByStepId;
    sidecarByStepId = new Map();
    return facts;
  }

  function factsFor(stepId) {
    let facts = sidecarByStepId.get(stepId);
    if (!facts) { facts = emptyFacts(); sidecarByStepId.set(stepId, facts); }
    return facts;
  }

  // The facts of one observation reach the sidecar when the observation is applied: at once in a frame applied at once, at the commit, in order, in a prepared one.
  function noteTelemetry(telemetry, frameCtx, diagnostics) {
    if (isPrepared(frameCtx)) frameCtx.afterCommit(into => mergeTelemetry(telemetry, into));
    else mergeTelemetry(telemetry, diagnostics);
  }

  // Native facts arrive independently of usage acceptance, so an entry may exist before its step's usage
  // observation and may be filled by a revision the Engine ignores. A fact with no issuing step names no
  // archive row and is dropped here rather than joined to an arbitrary one.
  function mergeTelemetry(telemetry, diagnostics) {
    if (!telemetry) return;
    const stepId = telemetry.issuingStepId;
    if (typeof stepId !== 'string' || stepId.length === 0) return;
    const facts = factsFor(stepId);
    if (telemetry.toolUseId != null) facts.toolUseIds.add(telemetry.toolUseId);
    if (typeof telemetry.loadToken === 'string' && telemetry.loadToken.length > 0) {
      if (facts.loadToken === null) facts.loadToken = telemetry.loadToken;
      else if (facts.loadToken !== telemetry.loadToken) {
        // One step carries one load: the first token is the one whose handoff this step actually loaded, and
        // a second one is reported rather than silently replacing it.
        diagnostics.push(diagnostic('multiple_load_tokens',
          `step ${stepId} keeps its first load token`));
      }
    }
    for (const event of telemetry.pathEvents ?? []) facts.pathEvents.push(event);
  }

  // Native interpretation returns effects and residuals in the Engine's own shape minus its discriminant,
  // and they are forwarded unchanged: the Projection interprets no fragment key, reprices nothing, and
  // classifies no completion. An `effectsOnly` result is a call whose context a seal replaced: what it did to
  // its resources stays, and the text that was its residual is no longer carried.
  function pushRecords(interpreted, records, { toolUseId, effectsOnly = false }) {
    for (const effect of interpreted.effects) {
      records.push({ type: 'effect', ...effect });
      if (valueFiles) {
        for (const { resourceKey } of effect.impacts) {
          touched.set(resourceKey, toolUseId);
          if (!isSkillKey(resourceKey)) lazyValues?.warm(resourceKey);
        }
      }
    }
    if (effectsOnly) return;
    for (const residual of interpreted.residuals) records.push({ type: 'residual', ...residual });
  }

  function projectToolUse(observation, frameCtx, records, diagnostics) {
    const id = observation.toolUseId;
    const entry = callByToolUseId.get(id);
    if (entry && (entry.phase === 'await-skill-payload' || entry.phase === 'completed')) return;
    const interpreted = interpretToolUse(observation, context, { scratch, frameCtx });
    noteTelemetry(interpreted.telemetry, frameCtx, diagnostics);
    callByToolUseId.set(id, interpreted.pending
      ? { phase: 'await-result', pending: interpreted.pending }
      : { phase: 'issued' });
    pushRecords(interpreted, records, { toolUseId: id });
    // A held result completes under the frame of the use that releases it; the frame it arrived in is not kept.
    if (entry && entry.phase === 'held') projectToolResult(entry.result, frameCtx, records, diagnostics);
  }

  function projectToolResult(observation, frameCtx, records, diagnostics) {
    const id = observation.toolUseId;
    const entry = callByToolUseId.get(id);
    if (!entry) { callByToolUseId.set(id, { phase: 'held', result: observation }); return; }
    // The answer to a use that carried no correlation completes its call and charges nothing.
    if (entry.phase === 'issued') { callByToolUseId.set(id, { phase: 'completed' }); return; }
    // Every other phase but `await-result` makes this a duplicate result, which completes nothing.
    if (entry.phase !== 'await-result') return;
    const completed = completeToolResult(entry.pending, observation, context, { scratch, frameCtx });
    noteTelemetry(completed.telemetry, frameCtx, diagnostics);
    callByToolUseId.set(id, completed.skillContinuation
      ? {
        phase: 'await-skill-payload',
        resourceKey: completed.skillContinuation.resourceKey,
        issuingPolicy: completed.skillContinuation.issuingPolicy,
      }
      : { phase: 'completed' });
    pushRecords(completed, records, { toolUseId: id, effectsOnly: observation.effectsOnly === true });
  }

  function projectSkillPayload(observation, frameCtx, records, diagnostics) {
    const entry = callByToolUseId.get(observation.toolUseId);
    if (!entry || entry.phase !== 'await-skill-payload') return;
    callByToolUseId.set(observation.toolUseId, { phase: 'completed' });
    const interpreted = interpretSkillPayload(
      { resourceKey: entry.resourceKey, issuingPolicy: entry.issuingPolicy }, observation,
    );
    noteTelemetry(interpreted.telemetry, frameCtx, diagnostics);
    pushRecords(interpreted, records, { toolUseId: observation.toolUseId });
  }

  // The `file-values` record of each touched file in the order of its first touch: the reading kept under the effect that touched it
  // last, else one read of the Working Tree now for every file with none, kept under that effect. A file the scratch holds
  // no line of has no entry, and no entry at all states no record. In a prepared frame a read that needs a grammar not yet loaded captures the
  // files now and states its entries once the load of the grammar has ended, loaded or not: the record stands in the frame's records with its values to come.
  function fileValuesOf(files, frameCtx) {
    const keptOf = (resourceKey, toolUseId) => readings.get(toolUseId)?.get(resourceKey);
    const missing = [];
    for (const [resourceKey, toolUseId] of files) if (keptOf(resourceKey, toolUseId) === undefined) missing.push(resourceKey);
    const keep = (read) => {
      for (const value of read) {
        const toolUseId = files.get(value.resourceKey);
        if (!readings.has(toolUseId)) readings.set(toolUseId, new Map());
        readings.get(toolUseId).set(value.resourceKey, value);
      }
    };
    const entries = () => [...files].map(([resourceKey, toolUseId]) => keptOf(resourceKey, toolUseId)).filter(value => value !== undefined);
    const request = { scratch, resourceKeys: missing, ctp: epochCtp };
    if (missing.length > 0 && lazyValues && isPrepared(frameCtx)) {
      const prepared = lazyValues.prepare(request);
      if (prepared.wait !== null) {
        const values = [];
        frameCtx.defer({ wait: prepared.wait, settle: () => { keep(prepared.settle()); values.push(...entries()); } });
        return { type: 'file-values', values };
      }
      keep(prepared.settle());
    } else if (missing.length > 0) {
      keep(valueFiles(request));
    }
    const values = entries();
    return values.length > 0 ? { type: 'file-values', values } : null;
  }

  const isPrepared = frameCtx => typeof frameCtx?.afterCommit === 'function' && typeof frameCtx.defer === 'function';

  function project(observation, frameCtx) {
    invariant(observation !== null && typeof observation === 'object', 'observation must be an object');
    const records = [];
    const diagnostics = [];
    if (isPrepared(frameCtx) && stagedFor !== frameCtx.frame) {
      scratch = new Map(scratch);
      stagedFor = frameCtx.frame;
    }
    switch (observation.type) {
      case 'epoch-boundary':
        // Clearing ends every call the closing epoch issued: a result arriving afterwards finds no use and is
        // held, completing nothing unless its use comes again in this epoch.
        // A prepared frame goes on projecting into the new epoch before the Engine closes the old one: the working state restarts now, the sidecar of the old epoch stays until the boundary's `epoch` record is applied.
        if (isPrepared(frameCtx)) projectedBoundaries += 1;
        restartEpoch();
        records.push({ type: 'epoch' });
        break;
      case 'turn-boundary':
        records.push({ type: 'turn-boundary' });
        break;
      case 'main-call':
        mainCalls += 1;
        shareAtCall = share;
        if (Number.isFinite(observation.recall?.net) && observation.recall.net >= 0) {
          recallSince = { priced: recallSince.priced + 1, net: recallSince.net + observation.recall.net };
        }
        if (observation.verdict === 'pure' || observation.verdict === 'other') {
          share = (1 - RECALL_SHARE_ALPHA) * (share ?? 0) + (observation.verdict === 'pure' ? RECALL_SHARE_ALPHA : 0);
        }
        break;
      case 'usage': {
        // A usage whose id the epoch has seen is a revision: the Engine moves no point for it, so it states no values and
        // leaves the touched set for the next new usage.
        if (valueFiles && !usageIds.has(observation.messageId)) {
          usageIds.add(observation.messageId);
          if (usageIds.size === 1) epochCtp = context.resolveModelPolicy(observation.model ?? null).ctp;
          if (touched.size > 0) {
            const stated = fileValuesOf(touched, frameCtx);
            touched = new Map();
            if (stated !== null) records.push(stated);
          }
        }
        const recall = recallSince;
        recallSince = { priced: 0, net: 0 };
        records.push({
          type: 'step',
          id: observation.messageId,
          model: observation.model ?? null,
          timestamp: observation.timestamp ?? null,
          usage: {
            input: observation.usage.input,
            output: observation.usage.output,
            cacheRead: observation.usage.cacheRead,
            cacheWrite: observation.usage.cacheWrite,
          },
          mainCallOrdinal: mainCalls,
          ...(observation.epochCalls === undefined ? {} : { epochCalls: observation.epochCalls }),
          ...(recall.priced > 0 ? { recall } : {}),
          ...(shareAtCall === null ? {} : { p: shareAtCall }),
        });
        break;
      }
      case 'tool-use':
        projectToolUse(observation, frameCtx, records, diagnostics);
        break;
      case 'tool-result':
        projectToolResult(observation, frameCtx, records, diagnostics);
        break;
      case 'skill-payload':
        projectSkillPayload(observation, frameCtx, records, diagnostics);
        break;
      case 'text':
        break;
      default:
        invariant(false, `unsupported observation type: ${String(observation.type)}`);
    }
    return { records, diagnostics };
  }

  // The sidecar's whole lifecycle: every successful epoch, rotate, or explicit close calls this once. The
  // new sidecar is installed before the join runs, so a join failure loses only the closing facts and later
  // observations keep accumulating into a live sidecar. The call state and the scratch go with it: a segment
  // boundary that arrives as this call rather than as an `epoch` record ends the epoch every armed correlation
  // was issued in, and a result completed afterwards would grow the new segment's belief.
  function finishSegment(closedSegment, { captureMode = 'live' } = {}) {
    // The boundary of a prepared frame ended the epoch's working state when it was projected.
    const closing = takeFacts();
    if (projectedBoundaries > 0) projectedBoundaries -= 1;
    else endEpoch();
    const diagnostics = [];
    if (closedSegment == null) return { artifact: null, diagnostics };
    let payload;
    try {
      payload = joinFacts(closing, closedSegment);
    } catch (error) {
      // Telemetry is archival, and the Engine transition it follows already completed: the failure is
      // reported and the flow continues without it.
      diagnostics.push(diagnostic('segment_telemetry_join_failed', `telemetry join failed: ${error.message}`));
      return { artifact: null, diagnostics };
    }
    return {
      artifact: {
        captureSource: captureMode === 'replay' ? captureSources.replay : captureSources.live,
        payload,
      },
      diagnostics,
    };
  }

  // The open epoch again as it began, to take its observations again: what the epoch held of its own goes, its Segment
  // Telemetry with it. The count of main calls and the bill owed to the next usage step run on from the first pass: the
  // position reads ordinal differences, and the first frame of an epoch reads no bill (`createPathFold`).
  function rewindEpoch(frameCtx) {
    restartEpoch();
    if (isPrepared(frameCtx)) frameCtx.afterCommit(() => { sidecarByStepId = new Map(); });
    else sidecarByStepId = new Map();
  }

  return { project, finishSegment, rewindEpoch };
}
