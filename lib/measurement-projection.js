// lib/measurement-projection.js — shared Measurement Projection.
// Turns one ordered normalized observation, and the attribution facts the Surface Projection completes and the recall facts the
// Recall Projection states beside it, into MeasurementRecords, and owns the state that is nobody else's: the Segment Telemetry
// sidecar for the current segment, the count of main calls a Source has stated, the expected recall share those calls' verdicts
// give, the bill owed by the requests that were pure recalls and the per-point file estimates. All of it is Projection-local — no
// telemetry fact alters measurement, and the count, the share and the bill reach the Engine only as the ordinal, the share and
// the extra requests a usage step names. It holds no pairing of a call with its result and no
// attribution state: which tool use awaits which result, what a call attributed to which lines and which lines a file holds
// are the Surface Projection's, and a completed call arrives as a fact (`projectFact`) that this module prices. So does a restatement of
// the held lines: the resources whose content a seal changed (`entries`, null for one it removed), priced at the epoch's model, are one
// `restate-resident` record, which replaces what the Engine holds of them and counts no read, write or spend; a file it states is touched under
// the fact's base id, a file it removes leaves the touched set, and a Skill is no estimate. `rewindEpoch`
// takes the open epoch's observations again: its own state goes.
//
// With an injected `valueFiles`, each new usage (the first of its message id in the epoch, which is the Engine's
// measurement point) is preceded by a `file-values` record for the files effects have touched since the last new
// usage. A file is read from the Working Tree at the first point after the effect that touched it last, and that reading
// is kept in `readings` under that effect's tool use id (a restated file's, the restatement's base id) and the file; the lines it is valued over are the ones the surface
// held at that usage (`frameCtx.heldAt()`), so a completion that arrives after the point does not reach it. `readings` is the
// caller's and outlives this Projection, so a rebuild takes the reading of the same effect again whatever the disk has become
// and reads the disk only for an effect it holds none of; matching replays Attribution Records and reads nothing. The
// estimates and the restatements are priced under the model of the epoch's first new usage, whether or not that usage has stock and `valueFiles` is
// injected; before it a restatement is priced under the policy of no model. A revision
// states nothing and keeps the touched set; an epoch boundary and `finishSegment` end the touched set, not the readings.
//
// The frame context an observation or a fact is projected under carries `heldAt()` and `issued()`, the Surface Projection's
// answers at the position of that observation in its frame: the lines held when a usage was ingested, and whether a `tool-use` is
// the issue of its call (a use of a call already completed, or one waiting for its skill payload, is not). A frame context that carries `afterCommit(action)`, `defer({ wait, settle })` and the `frame` it
// stands for is a prepared frame: it is projected whole before the Engine has seen any of it, and what the Projection does for it outside this module's own
// working state waits for its commit. The Segment Telemetry of each observation and each fact, and the restart of the sidecar by a rewind, are staged
// with `afterCommit` and run in the order of the observations, so the sidecar a segment's `finishSegment` takes is what the frames committed before it and the observations of its own frame ahead of its boundary have merged;
// and a file's estimate that waits for a grammar is stated by `defer`, its `wait` a function the frame calls once it is projected whole and its record holding its values once `settle` has run.
// A frame context with none of these is applied at once.
//
// It speaks the Engine's record vocabulary as plain discriminant strings and imports nothing from
// `lib/measurement/`: the record Interface is local, trusted, unversioned data, so a shared constant would
// only re-couple the two owners. It holds no tool name, adapter, or result-parsing rule of its own: the one harness
// rule it needs, which tool loads a handoff, arrives as an injected function.

import { RECALL_SHARE_ALPHA, SKILL_FRAMING_TOKENS } from './constants.js';
import { isSkillKey } from './resource-key.js';
import { countsToTokens } from './token-estimate.js';
import { isVacated } from './tool-evidence.js';

// ─── Pricing ─────────────────────────────────────────────────────────────────

// The Engine's effects for a record's: every entry priced from its counts under `ctp`. The spend is the sum of the
// entries the call sent: one that moved from another key was in context before, and its tokens are not spend.
function priced(effects, ctp) {
  return effects.map(({ access, impacts }) => {
    let spentTokens = 0;
    const pricedImpacts = impacts.map(({ resourceKey, kind, entries }) => ({
      resourceKey,
      mutation: {
        kind,
        fragments: entries.map(({ key, chars, cjk, fp, moved }) => {
          const tokens = countsToTokens({ chars, cjk }, ctp);
          if (moved !== true) spentTokens += tokens;
          return isVacated({ chars, cjk, fp, moved }) ? { key, tokens, vacate: true } : { key, tokens };
        }),
      },
    }));
    return { access, overheadTokens: 0, spentTokens, impacts: pricedImpacts };
  });
}

// A resource of one fragment holding a text whole, as a skill is: `spentTokens` is what the call is charged for it.
function wholeResource(resourceKey, tokens, spentTokens) {
  return [{
    access: 'read',
    overheadTokens: SKILL_FRAMING_TOKENS,
    spentTokens,
    impacts: [{ resourceKey, mutation: { kind: 'replace-fragments', fragments: [{ key: 1, tokens }] } }],
  }];
}

// One event per impact of every effect, from the Engine's effects and the name of the tool that made the call. A
// write has no `isFullRead`; a read is whole when it replaced the resource's fragments.
function pathEventsFor(effects, toolType) {
  return effects.flatMap(({ access, impacts }) => impacts.map(({ resourceKey, mutation }) => ({
    path: resourceKey,
    rawPath: resourceKey,
    toolType,
    isFullRead: access === 'write' ? null : mutation.kind === 'replace-fragments' ? 1 : 0,
  })));
}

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
  isLoadHandoffTool,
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

  invariant(typeof isLoadHandoffTool === 'function', 'isLoadHandoffTool must be a function');
  invariant(valueFiles === undefined || typeof valueFiles === 'function', 'valueFiles must be a function');
  invariant(lazyValues === null || (valueFiles !== undefined && typeof lazyValues.warm === 'function' && typeof lazyValues.prepare === 'function'),
    'lazyValues must be { warm, prepare } beside valueFiles');

  let sidecarByStepId = new Map();
  // How many boundaries of a prepared frame have ended their epoch's working state already and whose `epoch` record the Engine has not taken yet: that record's `finishSegment` ends no epoch again.
  let projectedBoundaries = 0;
  // The main calls this Projection has been told of, for its whole life: a usage step reads its own call's place
  // in it. A Source with no such facts leaves it at zero.
  let mainCalls = 0;
  // The extra requests that are pure recall requests, committed since the last usage step: how many have a bill and the sum of
  // those bills. A step carries what was committed before it, a request that reported no usage included. A step whose stock is
  // zero records no frame, so the Engine keeps what it carries for the next one; the first frame of an epoch closes no interval,
  // so what reaches it from before the boundary is read by none.
  let recallSince = { priced: 0, net: 0 };
  // The share of the main calls of the open epoch that are pure recall, an exponential average over the requests a Source
  // classifies (`pure` counts 1, `other` 0, `unknown` none) in the order it commits them, from a prior of zero; null until the
  // first classified request.
  let share = null;
  // The latest request, `{ seq, verdict, recall }`, with what the recall facts stated of it last (null for none), until the
  // next main call opens and commits it: a request is committed once, as it then stands, so a classification that changes
  // while it is the latest is no sample of its own and one that is still `unknown` is skipped. A usage step reads the share as it
  // stands when it is projected, which holds the requests before its own and never its own.
  let pending = null;
  // The chars-per-token pair of the model of the epoch's first new usage, which the Engine fixes the epoch's model by too, a
  // usage with no stock included, is set by that usage of every epoch, `valueFiles` injected or not, and the ids of the epoch's usages end with
  // the epoch, the pair with them: before the first new usage of an epoch it is null, and a restatement is priced then under the policy of no model.
  // The per-point file estimates (`valueFiles` injected): the files effects or a restatement have touched since the last new
  // usage, each with the tool use id of the effect that touched it last, or the base id of the restatement. `readings`, that id →
  // file key → the entry `valueFiles` answered, is the caller's: it outlives the Projection and every epoch, and the SessionWatcher
  // replaces it at a rotate only.
  let touched = new Map();
  let usageIds = new Set();
  let epochCtp = null;

  function endEpoch() {
    touched = new Map();
    usageIds = new Set();
    epochCtp = null;
  }

  // The expected share restarts with a true epoch or a rewind of the epoch, whose replay of the epoch's main-call facts,
  // which an inner seal keeps whole, and of the recall facts states it again, and the request not yet committed goes with it:
  // the last request of an epoch is committed by no main call, so its classification and its bill are none of the next epoch's.
  // `endEpoch`, which `finishSegment` runs as well, leaves both
  // (`test/measurement-projection.test.js` `finishing a segment alone keeps`).
  function restartEpoch() {
    endEpoch();
    share = null;
    pending = null;
  }

  // The latest request enters the share and the bill as it stands now: `pure` counts 1 and `other` 0, `unknown` and a request
  // the Source classified not at all none, and a bill known and not negative is one more priced request and its net.
  function commitPending() {
    if (pending === null) return;
    const { verdict, recall } = pending;
    if (verdict === 'pure' || verdict === 'other') {
      share = (1 - RECALL_SHARE_ALPHA) * (share ?? 0) + (verdict === 'pure' ? RECALL_SHARE_ALPHA : 0);
    }
    if (Number.isFinite(recall?.net) && recall.net >= 0) {
      recallSince = { priced: recallSince.priced + 1, net: recallSince.net + recall.net };
    }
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

  // Effects and residuals in the Engine's own shape minus its discriminant are forwarded unchanged: the Projection
  // interprets no fragment key and classifies no completion. An `effectsOnly` result is a call whose context a seal
  // replaced: what it did to its resources stays, and the text that was its residual is no longer carried.
  function pushRecords(priced, records, { toolUseId, effectsOnly = false }) {
    for (const effect of priced.effects) {
      records.push({ type: 'effect', ...effect });
      if (valueFiles) {
        for (const { resourceKey } of effect.impacts) {
          if (isSkillKey(resourceKey)) continue;
          touched.set(resourceKey, toolUseId);
          lazyValues?.warm(resourceKey);
        }
      }
    }
    if (effectsOnly) return;
    for (const residual of priced.residuals) records.push({ type: 'residual', ...residual });
  }

  // The load token a call gave in its input, which only a call that loads a handoff can: an auto-matched load carries
  // none, and the one its result resolves is the completion fact's.
  function explicitTokenOf({ name, input }) {
    return isLoadHandoffTool(name) && typeof (input ?? {}).load_token === 'string' ? input.load_token : null;
  }

  // What a completed call charges, priced under the policy of the model that issued it: its record's effects, and the
  // residual the record fixed, with the result's own success. A resource that is not a file holds the text of its
  // result whole; a failed result charges nothing.
  function pricedCompletion(fact) {
    if (fact.nonFile !== null) {
      const { ctp } = context.resolveModelPolicy(fact.model);
      const tokens = countsToTokens(fact.nonFile, ctp);
      return { effects: wholeResource(fact.nonFile.resourceKey, tokens, tokens + SKILL_FRAMING_TOKENS), residuals: [] };
    }
    if (fact.record === null) return { effects: [], residuals: [] };
    const effects = priced(fact.record.effects, context.resolveModelPolicy(fact.model).ctp);
    const { residual } = fact.record;
    const residuals = residual === null ? [] : [{
      groupKey: residual.groupKey,
      weight: residual.weight,
      hadError: fact.isError === true,
      meta: { kind: residual.kind, detail: residual.detail },
    }];
    return { effects, residuals };
  }

  function projectCompletion(fact, frameCtx, records, diagnostics) {
    const charged = pricedCompletion(fact);
    noteTelemetry({
      toolUseId: fact.toolUseId,
      issuingStepId: fact.issuingStepId,
      loadToken: fact.loadToken,
      pathEvents: pathEventsFor(charged.effects, fact.name),
    }, frameCtx, diagnostics);
    pushRecords(charged, records, { toolUseId: fact.toolUseId, effectsOnly: fact.effectsOnly === true });
  }

  // The payload a Claude Code skill result promised restates the skill at its real size, which the launch confirmation
  // already paid for: it buys nothing further.
  function projectSkillPayload(fact, records) {
    const tokens = countsToTokens(fact, context.resolveModelPolicy(fact.model).ctp);
    pushRecords({ effects: wholeResource(fact.resourceKey, tokens, 0), residuals: [] }, records, { toolUseId: fact.toolUseId });
  }

  // The held lines the surface restated at a seal's place, as one record that replaces what the Engine holds of each listed resource and drops the
  // removed ones, priced under the epoch's pair. A file now held, with no line included, is touched under the fact's base id so the next point values it
  // over the lines of the new base, and a file removed leaves the touched set; a Skill has no estimate and is not touched.
  function projectRestatement(fact, records) {
    const ctp = epochCtp ?? context.resolveModelPolicy(null).ctp;
    const resources = [];
    const removed = [];
    for (const { resourceKey, entries } of fact.resources) {
      if (entries === null) {
        removed.push(resourceKey);
        touched.delete(resourceKey);
        continue;
      }
      resources.push({ resourceKey, fragments: entries.map(({ key, chars, cjk }) => ({ key, tokens: countsToTokens({ chars, cjk }, ctp) })) });
      if (valueFiles && !isSkillKey(resourceKey)) {
        touched.set(resourceKey, fact.baseId);
        lazyValues?.warm(resourceKey);
      }
    }
    records.push({ type: 'restate-resident', resources, removed });
  }

  // The `file-values` record of each touched file in the order of its first touch: the reading kept under the effect that touched it
  // last, else one read of the Working Tree now for every file with none, kept under that effect, over the lines the surface held of it at this
  // usage; a Skill is never in the touched set, and the surface is asked, once and for every resource it holds, only when some touched file has no reading, of whose answer only those files' entries are read. A file the surface held no entry of then is not asked of the tree and has no entry, one held with no line is worth zero, and no entry at
  // all states no record. In a prepared frame a read that needs a grammar not yet loaded captures the
  // files now and states its entries once the load of the grammar has ended, loaded or not: the record stands in the frame's records with its values to come.
  function fileValuesOf(files, frameCtx) {
    const keptOf = (resourceKey, toolUseId) => readings.get(toolUseId)?.get(resourceKey);
    const unread = [...files].filter(([resourceKey, toolUseId]) => keptOf(resourceKey, toolUseId) === undefined);
    const heldAt = unread.length > 0 ? frameCtx.heldAt() : null;
    const resources = [];
    for (const [resourceKey] of unread) {
      if (heldAt.has(resourceKey)) resources.push({ resourceKey, lines: heldAt.get(resourceKey) });
    }
    const keep = (read) => {
      for (const value of read) {
        const toolUseId = files.get(value.resourceKey);
        if (!readings.has(toolUseId)) readings.set(toolUseId, new Map());
        readings.get(toolUseId).set(value.resourceKey, value);
      }
    };
    const entries = () => [...files].map(([resourceKey, toolUseId]) => keptOf(resourceKey, toolUseId)).filter(value => value !== undefined);
    const request = { resources, ctp: epochCtp };
    if (resources.length > 0 && lazyValues && isPrepared(frameCtx)) {
      const prepared = lazyValues.prepare(request);
      if (prepared.wait !== null) {
        const values = [];
        frameCtx.defer({ wait: prepared.wait, settle: () => { keep(prepared.settle()); values.push(...entries()); } });
        return { type: 'file-values', values };
      }
      keep(prepared.settle());
    } else if (resources.length > 0) {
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
    switch (observation.type) {
      case 'epoch-boundary':
        // A prepared frame goes on projecting into the new epoch before the Engine closes the old one: the working state restarts now, the sidecar of the old epoch stays until the boundary's `epoch` record is applied.
        if (isPrepared(frameCtx)) projectedBoundaries += 1;
        restartEpoch();
        records.push({ type: 'epoch' });
        break;
      case 'turn-boundary':
        records.push({ type: 'turn-boundary' });
        break;
      case 'main-call':
        // A request is judged on what follows it, so it is committed by the next main call that opens, and its own step, which
        // follows its own main call, reads the share of the requests before it alone.
        commitPending();
        mainCalls += 1;
        pending = { seq: observation.sourceOrdinal, verdict: null, recall: null };
        break;
      case 'usage': {
        // A usage whose id the epoch has seen is a revision: the Engine moves no point for it, so it states no values and
        // leaves the touched set for the next new usage.
        if (!usageIds.has(observation.messageId)) {
          usageIds.add(observation.messageId);
          if (usageIds.size === 1) epochCtp = context.resolveModelPolicy(observation.model ?? null).ctp;
          if (valueFiles && touched.size > 0) {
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
          ...(share === null ? {} : { p: share }),
        });
        break;
      }
      case 'tool-use':
        // The Surface Projection pairs the calls: only the use it took as the issue of its call opens telemetry here.
        if (frameCtx.issued()) {
          noteTelemetry({ toolUseId: observation.toolUseId, issuingStepId: observation.messageId, loadToken: explicitTokenOf(observation) }, frameCtx, diagnostics);
        }
        break;
      case 'tool-result':
      case 'skill-payload':
      case 'text':
        break;
      default:
        invariant(false, `unsupported observation type: ${String(observation.type)}`);
    }
    return { records, diagnostics };
  }

  // What a completed call, a skill payload or a restatement the Surface Projection states charges, as records: `completion`,
  // `skill-payload` and `restatement` facts are read, any other kind is not this Projection's and states nothing. The fact is projected
  // under the frame context of the observation it follows, so its telemetry and its touched files are staged as that
  // observation's are.
  // A `recall` fact (`lib/inner-seal/recall-projection.js`) states what the request at its `seq` is as a recall, `{ kind, seq, recall, verdict }`,
  // and charges nothing: it is the latest request's classification and bill where its `seq` is the `sourceOrdinal` of the latest main call, as that
  // request stands now, and the next main call commits it. A fact for any other request states nothing, for a request is not rewritten once the main call
  // after it has opened.
  function projectFact(fact, frameCtx) {
    invariant(fact !== null && typeof fact === 'object', 'fact must be an object');
    const records = [];
    const diagnostics = [];
    switch (fact.kind) {
      case 'completion':
        projectCompletion(fact, frameCtx, records, diagnostics);
        break;
      case 'skill-payload':
        projectSkillPayload(fact, records);
        break;
      case 'restatement':
        projectRestatement(fact, records);
        break;
      case 'recall':
        if (pending !== null && fact.seq === pending.seq) pending = { seq: pending.seq, verdict: fact.verdict ?? null, recall: fact.recall ?? null };
        break;
      default:
        break;
    }
    return { records, diagnostics };
  }

  // The sidecar's whole lifecycle: every successful epoch, rotate, or explicit close calls this once. The
  // new sidecar is installed before the join runs, so a join failure loses only the closing facts and later
  // observations keep accumulating into a live sidecar. The touched set goes with it: a segment boundary that
  // arrives as this call rather than as an `epoch` record ends the epoch those files were touched in.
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
  // Telemetry and the request not yet committed with it. The count of main calls and the bill committed and owed to the next
  // usage step run on from the first pass: the position reads ordinal differences, and the first frame of an epoch reads no
  // bill (`createPathFold`).
  function rewindEpoch(frameCtx) {
    restartEpoch();
    if (isPrepared(frameCtx)) frameCtx.afterCommit(() => { sidecarByStepId = new Map(); });
    else sidecarByStepId = new Map();
  }

  return { project, projectFact, finishSegment, rewindEpoch };
}
