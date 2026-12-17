import {
  ALPHA_EMA, G_DELTA_CAP, G_FLOOR, RESERVED_OUTPUT, CTX_SAFETY_MARGIN,
} from '../constants.js';
import { classifyMiss } from '../l-measure.js';
import { settleDeferred } from '../settle.js';
import { nucleus } from '../landmarks.js';
import { BR_AMBER, wallPositionFor } from '../bill-regret.js';
import { amberStockOf, createPathFold, fitAffine, landmarksOf, mainCallsBetween } from './position.js';
import { createResidentLedger, resourceTokensOf } from './resident-ledger.js';
import { stockOf } from './usage.js';
import { createFrameScorer } from './frame-scorer.js';
import { SCORE_TIERS, defaultTierOf, isSkillKey } from '../resource-key.js';

// Portable Measurement Engine: calls, turns, epochs, resident content, resource scores, residuals,
// g estimation, named reads, and model-neutral segment closure. Resident content changes by effects, which
// count reads, writes, spend and touches, and by `restate-resident` records, which replace the lines of the
// listed resources and drop the removed ones and count nothing of the kind; the growth a restatement states
// joins the next settlement like an effect's.
// It consumes only the MeasurementRecord
// discriminants and opaque model identity, so its dependency closure holds no Node built-in, no I/O, no
// persistence, no HTTP, and nothing a Harness owns. The model policy arrives as an injected resolver; it runs after an
// accepted core transition and cannot roll one back. A `file-values` record states
// per-file estimates (`R`, `S`, `B`, `A` tokens): it is held until the next frame, which records those that differ from
// what the segment's frames hold. A file contributes to the rebuild baseline the estimate of its tier, held to its resident total (`CONTEXT.md`
// Resource Score), a skill its resident total at A; every fold reads its frames through a frame scorer, so a change of tier
// folds the open segment again from the frames and the estimates they hold, with no read of the disk.

const USAGE_KEYS = ['input', 'output', 'cacheRead', 'cacheWrite'];

// A skill has no structure to fill, so it counts at N or A: of the tiers a command may name, the others resolve to its default.
const SKILL_COUNTED_TIERS = new Set(['N', 'A']);
// The tiers a `file-values` entry states an estimate at: every tier but N, which counts nothing.
const VALUED_TIERS = SCORE_TIERS.filter(tier => tier !== 'N');
const effectiveTierOf = (resourceKey, tier) => (isSkillKey(resourceKey) && !SKILL_COUNTED_TIERS.has(tier) ? defaultTierOf(resourceKey) : tier);

// Settlement works in fractional token estimates, so the surplus/attribution comparison needs a floor
// below which a difference is float dust rather than unattributed resident growth.
const SETTLEMENT_EPSILON = 1e-6;

function invariant(ok, message) {
  if (!ok) throw new Error(`measurement engine invariant: ${message}`);
}

function isTokenCount(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

// g's smoothing step. β = 0 by construction: the output is a convex combination of prevG and the input,
// so g can never leave the range of its inputs — no trend momentum to overshoot a settling burst and
// drive g below the arrival rate it tracks. G_DELTA_CAP bounds |Δg| per call, which suppresses the
// one-off spikes a level filter alone would forecast forward.
function emaStep(prevG, gInput) {
  const level = ALPHA_EMA * gInput + (1 - ALPHA_EMA) * prevG;
  return Math.max(prevG - G_DELTA_CAP, Math.min(prevG + G_DELTA_CAP, level));
}

// Every read of the smoothed g applies the same floor, so the Δ readout is finite from the first step. The
// position fold and dhat run on the scenario's realized mean growth and never see it.
function effectiveG(gEma) {
  return Math.max(Number.isFinite(gEma) ? gEma : G_FLOOR, G_FLOOR);
}

// The instantaneous read behind `x_display` and the diagnostics `dhat`/`uInst`. `bDefault` is the position
// basis.
function deriveQuantities({ L, bDefault, cRatio, g }) {
  const baselineValid = bDefault > 0 && cRatio > 0;
  const x = baselineValid ? L / bDefault : 1;
  const dhat = baselineValid ? nucleus(cRatio, g, bDefault) : null;
  return { baselineValid, x, dhat };
}

function diagnostic(code, message) {
  return { scope: 'measurement-engine', code, message };
}

export function createMeasurementEngine({ resolveModelPolicy } = {}) {
  invariant(typeof resolveModelPolicy === 'function', 'resolveModelPolicy must be a function');

  // Process-local authorities: they survive every epoch in this Engine's lifetime.
  let segmentSeq = 0;
  let turnSeq = 0;
  let pendingTurn = false;
  let foldedSeq = 0;
  let calls = [];
  // What those authorities stood at when the open epoch began, the segment number aside, which a rewind of the epoch keeps.
  let origin = originOf();

  // Current-epoch authorities.
  let epochModel = null;
  let latestMeasuredModel = null;
  let epochPolicy = null;
  let stepsById = new Map();
  let segmentSteps = [];
  let pendingResiduals = [];
  let gEma = null;
  let ledger = createResidentLedger();
  let dead = 0;
  let sessionFloor = 0;
  // The previous accepted new step's L, total stock, uncapped resident total and the per-resource totals
  // behind it. It exists only from the first positive-stock step of the epoch, which is also what anchors
  // `dead` and `sessionFloor`.
  let settlementCursor = null;
  let deferred = { total: 0, byPath: new Map() };
  let resourceGrowth = new Map();
  // The tier of each resource scored off its default (`defaultTierOf`); a resource not in it is at its default.
  let tiers = new Map();
  // Position ledger: one frame per accepted step with stock, from the first such step that opens the cursor —
  // the interval it closes, the resource totals that changed and the ordinal of the main call the step belongs to
  // — and the tokens each frame last recorded per resource so a frame carries only what changed.
  let frames = [];
  // What steps that recorded no frame stated of the main calls they follow: the next frame closes the stretch they lie in, so it takes their recall with its own.
  let heldRecall = null;
  let recordedTokens = new Map();
  // The per-file estimates (`R`, `S`, `A`) the Projection has stated since the last frame, and those the frames have
  // recorded: a frame carries the entries that differ from the recorded ones, so a step with no stock leaves the
  // pending ones for the next frame. Nothing reads them yet.
  let pendingFileValues = new Map();
  let recordedFileValues = new Map();
  // The default scenario's live fold, advanced one interval per accepted step. Null while the epoch policy
  // has resolved no positive ratio; Apply and refresh rebuild it over the recorded frames.
  let defaultFold = null;

  // Segment accumulators and extrema. Anything derivable from these is derived at close, not stored.
  let segmentStartTurn = 0;
  let segmentOutputSum = 0;
  let segmentUsageCount = 0;
  let segmentInputSum = 0;
  let segmentFirstTs = null;
  let segmentLastTs = null;
  let segmentLPeak = 0;
  let segmentGMin = Infinity;

  function originOf() {
    return { calls: calls.length, turnSeq, pendingTurn, foldedSeq };
  }

  function openFreshSegment() {
    segmentSeq += 1;
    resetEpoch();
    origin = originOf();
  }

  function resetEpoch() {
    epochModel = null;
    latestMeasuredModel = null;
    epochPolicy = null;
    stepsById = new Map();
    segmentSteps = [];
    pendingResiduals = [];
    gEma = G_FLOOR;
    ledger = createResidentLedger();
    dead = 0;
    sessionFloor = 0;
    settlementCursor = null;
    deferred = { total: 0, byPath: new Map() };
    resourceGrowth = new Map();
    tiers = new Map();
    frames = [];
    heldRecall = null;
    recordedTokens = new Map();
    pendingFileValues = new Map();
    recordedFileValues = new Map();
    defaultFold = null;
    segmentStartTurn = turnSeq;
    segmentOutputSum = 0;
    segmentUsageCount = 0;
    segmentInputSum = 0;
    segmentFirstTs = null;
    segmentLastTs = null;
    segmentLPeak = 0;
    segmentGMin = Infinity;
  }

  // ── Policy resolution ──────────────────────────────────────────────────────

  function readModelPolicy(raw) {
    if (raw === null || typeof raw !== 'object') return null;
    const { cRatio, contextCapacity, promptCacheIdleTtlMs = null } = raw;
    if (!(typeof cRatio === 'number' && Number.isFinite(cRatio) && cRatio > 0)) return null;
    if (!(typeof contextCapacity === 'number' && Number.isFinite(contextCapacity) && contextCapacity > 0)) return null;
    return { cRatio, contextCapacity, promptCacheIdleTtlMs };
  }

  // Resolves the epoch model's policy once per epoch and on refresh. An unusable result falls back to the
  // resolver's own default policy — the composition owns every value, so the Engine asks the same resolver
  // rather than carrying a second table. A default that is also unusable leaves the reads unreliable.
  function resolveEpochPolicy(modelId, diagnostics) {
    let raw = null;
    try {
      raw = resolveModelPolicy(modelId);
    } catch (error) {
      diagnostics.push(diagnostic('model_policy_failed', `model policy resolver threw: ${error.message}`));
    }
    const policy = readModelPolicy(raw);
    if (policy) return policy;
    diagnostics.push(diagnostic('model_policy_invalid',
      `model policy for ${String(modelId)} is unusable; falling back to the resolver default`));
    let fallback = null;
    try {
      fallback = readModelPolicy(resolveModelPolicy(null));
    } catch (error) {
      diagnostics.push(diagnostic('model_policy_failed', `default model policy resolver threw: ${error.message}`));
    }
    return fallback;
  }

  // Policy inputs to the measurement fold. The idle window is read-only and does not restamp a point.
  function foldPolicySignature() {
    const parts = [epochPolicy ? epochPolicy.cRatio : null, epochPolicy ? epochPolicy.contextCapacity : null];
    for (const [resourceKey, tier] of tiers) parts.push(resourceKey, tier);
    return JSON.stringify(parts);
  }

  const tierIn = (scores, resourceKey) => scores.get(resourceKey) ?? defaultTierOf(resourceKey);

  function recordFrame(step, growth, mainCallOrdinal, recall, p) {
    const resourceTokens = new Map();
    const totals = ledger.residentTotals();
    const present = new Set();
    for (const { resourceKey, tokens } of totals) {
      present.add(resourceKey);
      if (recordedTokens.get(resourceKey) === tokens) continue;
      resourceTokens.set(resourceKey, tokens);
      recordedTokens.set(resourceKey, tokens);
    }
    // A resource read down past zero leaves the resident totals entirely, and that departure is itself a
    // change the frame has to carry: recorded as zero, it stops every later fold charging its last value.
    for (const [resourceKey, tokens] of recordedTokens) {
      if (!(tokens > 0) || present.has(resourceKey)) continue;
      resourceTokens.set(resourceKey, 0);
      recordedTokens.set(resourceKey, 0);
    }
    const fileValues = [];
    for (const [resourceKey, value] of pendingFileValues) {
      const recorded = recordedFileValues.get(resourceKey);
      if (recorded !== undefined && VALUED_TIERS.every(tier => recorded[tier] === value[tier])) continue;
      recordedFileValues.set(resourceKey, value);
      fileValues.push({ resourceKey, ...value });
    }
    pendingFileValues = new Map();
    const frame = {
      seq: step.foldedSeq, L: step.L, growth, resourceTokens, mainCallOrdinal, S: stockOf(step.usage),
      ...(recall === null ? {} : { recall }), ...(p === null ? {} : { p }),
      ...(fileValues.length === 0 ? {} : { fileValues }),
    };
    frames.push(frame);
    return frame;
  }

  // The position fold under the tiers of `scores`, reading each frame through a scorer of its own: a file at N rides the
  // frames at its A estimate and the selector leaves it out. A fold keeps the Map it is built with, and a change of tier
  // replaces the Map and builds the fold again.
  function foldFor(scores) {
    if (!epochPolicy) return null;
    const scorer = createFrameScorer({ tierOf: resourceKey => tierIn(scores, resourceKey) });
    const fold = createPathFold({
      dead, R: epochPolicy.cRatio, selector: resourceKey => tierIn(scores, resourceKey) !== 'N',
    });
    return { push: frame => fold.push(scorer.score(frame)), rate: fold.rate, physicalRate: fold.physicalRate, contributions: fold.contributions };
  }

  function stampOf(point) {
    return {
      bDefault: point.bDefault, x: point.x, u: point.u, pp: point.pp, mf: point.mf, mfLocal: point.mfLocal, br: point.br,
      deltaW: point.deltaW,
    };
  }

  function scenarioPoints(scores) {
    const fold = foldFor(scores);
    return fold ? { points: frames.map(frame => fold.push(frame)), gBar: fold.rate(), gPhys: fold.physicalRate() } : { points: [], gBar: 0, gPhys: 0 };
  }

  // The live fold prices the new frame's interval only; the first frame of the segment creates it under the
  // epoch policy and the tiers in force. A zero-stock step, which has no frame, or a segment whose epoch policy resolved no
  // positive ratio, carries no stamp.
  function stampNewFrame(step, frame) {
    if (frames.length === 1) defaultFold = foldFor(tiers);
    step.stamp = defaultFold ? stampOf(defaultFold.push(frame)) : null;
  }

  // Every step of the segment takes the default scenario's point of its own seq under the current tiers
  // and epoch policy. The rebuilt fold is pushed every recorded frame and then stays as the live fold, so the
  // next accepted step continues from the segment tail.
  function restampSegment() {
    defaultFold = foldFor(tiers);
    const bySeq = new Map(segmentSteps.map(step => [step.foldedSeq, step]));
    for (const step of segmentSteps) step.stamp = null;
    if (!defaultFold) return;
    for (const frame of frames) bySeq.get(frame.seq).stamp = stampOf(defaultFold.push(frame));
  }

  function stampedPoints() {
    const points = [];
    for (const step of segmentSteps) if (step.stamp) points.push(step.stamp);
    return points;
  }

  // The read-side summary of one scenario's points: the last point's quantities, the whole-trajectory
  // reference and the landmarks it implies. Arm state is read from u_T, never inferred from the pp roots.
  function describeScenario(points) {
    const last = points[points.length - 1];
    // The reference is a current-frame object: every point's excess is read in the last frame's baseline,
    // so a baseline arrival rescales every earlier coordinate by the same factor instead of stepping the
    // frames after it left of the ones before, and the slope stays the segment's dq/du in that unit.
    const relabelled = points.map(p => ({ u: p.u, pp: p.pp, x: 1 + (p.x - 1) * p.bDefault / last.bDefault }));
    const fit = fitAffine(relabelled);
    return {
      u: last.u, pp: last.pp, mf: last.mf, mfLocal: last.mfLocal, br: last.br, bDefault: last.bDefault,
      reference: fit ? { a: fit.a, d: fit.d, provisional: last.u < 1 } : null,
      ...landmarksOf(fit, last.mf),
    };
  }

  function residentTotalOf(totals) {
    let sum = dead;
    for (const { tokens } of totals) sum += tokens;
    return sum;
  }

  // ── Record ingest ──────────────────────────────────────────────────────────

  function readUsage(raw) {
    invariant(raw !== null && typeof raw === 'object', 'step usage must be an object');
    for (const key of USAGE_KEYS) {
      invariant(isTokenCount(raw[key]), `step usage ${key} must be a non-negative finite number`);
    }
    return { input: raw.input, output: raw.output, cacheRead: raw.cacheRead, cacheWrite: raw.cacheWrite };
  }

  // The extra requests a step states of the main calls since the step before it: how many have a bill and those bills' sum; none where it states none. A frame carries them as the interval it closes holds them.
  function readRecall(raw) {
    if (raw === undefined) return null;
    invariant(raw !== null && typeof raw === 'object', 'step recall must be an object');
    invariant(Number.isSafeInteger(raw.priced) && raw.priced >= 0, 'step recall count must be a non-negative integer');
    invariant(isTokenCount(raw.net), 'step recall net must be a non-negative finite number');
    return { priced: raw.priced, net: raw.net };
  }

  function mergedRecall(held, recall) {
    if (held === null || recall === null) return held ?? recall;
    return { priced: held.priced + recall.priced, net: held.net + recall.net };
  }

  // The share of the main calls up to the step that are pure recall, where the Source gives an estimate; none where it states none.
  function readShare(raw) {
    if (raw === undefined) return null;
    invariant(typeof raw === 'number' && raw >= 0 && raw <= 1, 'step share must be a number between 0 and 1');
    return raw;
  }

  function readTimestamp(raw) {
    if (raw === undefined || raw === null) return null;
    invariant(typeof raw === 'number' && Number.isFinite(raw), 'step timestamp must be a finite number or null');
    return raw;
  }

  // A later entry of a key replaces the pending one, a zero included.
  function ingestFileValues(record) {
    invariant(Array.isArray(record.values), 'file-values requires a list of values');
    for (const value of record.values) {
      invariant(value !== null && typeof value === 'object', 'a file value must be an object');
      invariant(typeof value.resourceKey === 'string' && value.resourceKey.length > 0, 'a file value resourceKey must be a non-empty string');
      for (const tier of VALUED_TIERS) {
        invariant(isTokenCount(value[tier]), `a file value ${tier} must be a non-negative finite number`);
      }
    }
    for (const value of record.values) pendingFileValues.set(value.resourceKey, Object.fromEntries(VALUED_TIERS.map(tier => [tier, value[tier]])));
  }

  function ingestResidual(record) {
    invariant(typeof record.groupKey === 'string' && record.groupKey.length > 0,
      'residual groupKey must be a non-empty string');
    invariant(isTokenCount(record.weight), 'residual weight must be a non-negative finite number');
    pendingResiduals.push({
      groupKey: record.groupKey,
      weight: record.weight,
      hadError: record.hadError === true,
      meta: record.meta ?? null,
      turn: turnSeq,
      foldedSeq,
    });
  }

  function ingestEffect(record, result) {
    const applied = ledger.applyEffect(record, { turn: turnSeq, foldedSeq });
    for (const { resourceKey, growth } of applied.positiveResourceDeltas) {
      resourceGrowth.set(resourceKey, (resourceGrowth.get(resourceKey) || 0) + growth);
    }
    for (const resourceKey of applied.newResourceKeys) result.newResourceKeys.push(resourceKey);
    for (const entry of applied.diagnostics) result.diagnostics.push(entry);
  }

  // A restatement is no access, so it leaves the counts, the spend, the touches, the residual candidates, the
  // frames and the settlement cursor alone. What it raises of a resource's resident total joins the growth the
  // next point settles, as an effect's does, and a removed file's waiting estimate goes with it.
  function ingestRestatement(record) {
    const { changes } = ledger.restate(record);
    for (const { resourceKey, before, after } of changes) {
      if (after > before) resourceGrowth.set(resourceKey, (resourceGrowth.get(resourceKey) || 0) + (after - before));
    }
    for (const resourceKey of record.removed) pendingFileValues.delete(resourceKey);
  }

  function reviseStep(existing, record, usage, usageTotal, timestamp, result) {
    if (record.model !== undefined && record.model !== existing.model) {
      result.diagnostics.push(diagnostic('step_model_conflict',
        `step ${existing.id} keeps its accepted model ${String(existing.model)}`));
    }
    if (usageTotal < existing.usageTotal) {
      result.diagnostics.push(diagnostic('usage_revision_ignored',
        `step ${existing.id} keeps its higher-total usage`));
      return;
    }
    // Aggregates take the complete signed component delta; the fixed measurement point does not move.
    segmentOutputSum += usage.output - existing.usage.output;
    segmentInputSum += usage.input - existing.usage.input;
    existing.usage = usage;
    existing.usageTotal = usageTotal;
    existing.timestamp = timestamp;
    if (Number.isFinite(timestamp)) segmentLastTs = timestamp;
    result.revisedCalls += 1;
  }

  function settle({ L, totalStock, residentTotal, totals }) {
    const cursor = settlementCursor;
    const deltaResident = residentTotal - cursor.residentTotal;
    // The same delta by resource, for the frame: a scenario fold takes out the growth of the resources it
    // carries and leaves the rest as excess, so the frame has to say which resource grew by how much.
    const resourceDeltas = new Map();
    const present = new Set();
    for (const { resourceKey, tokens } of totals) {
      present.add(resourceKey);
      const delta = tokens - (cursor.resourceTotals.get(resourceKey) ?? 0);
      if (delta !== 0) resourceDeltas.set(resourceKey, delta);
    }
    for (const [resourceKey, tokens] of cursor.resourceTotals) {
      if (!present.has(resourceKey)) resourceDeltas.set(resourceKey, -tokens);
    }
    let deltaL = L - cursor.L;
    // Warm-up floor: while the cursor's L sits below `sessionFloor`, part of its growth is the first call's
    // stock arriving in cacheRead, which the belief already carries as `dead` and as the resident content
    // read before that call. Only growth above the floor is new content.
    if (cursor.L < sessionFloor && deltaL > 0) deltaL = Math.max(0, L - sessionFloor);

    // Settle against a copy of the deferred ledger, so the invariant below decides before any state has
    // moved: on a shortfall the ledger, the per-resource delta map, g and the pending residuals are all
    // still what they were, and the record that raised it moved nothing.
    const pathDeltas = resourceGrowth;
    let attributable = 0;
    for (const d of pathDeltas.values()) if (d > 0) attributable += d;
    const trialDeferred = { total: deferred.total, byPath: new Map(deferred.byPath) };
    const settled = settleDeferred(deltaL, deltaResident, pathDeltas, trialDeferred);
    // Every accepted effect contributes each affected resource's positive growth, so what settlement banks
    // this interval is always placeable on the resources that grew. A shortfall means resident content grew
    // through some path that recorded no growth — an internal failure, not a tolerance to absorb.
    const escaped = settled.banked - attributable;
    invariant(escaped <= SETTLEMENT_EPSILON,
      `resident growth of ${escaped} escaped per-resource attribution and cannot be banked`);
    deferred = trialDeferred;
    resourceGrowth = new Map();

    // Every growth reader — the smoothed g, the residual candidates and the frame — takes ΔtotalStock rather
    // than the settled ΔL: cacheRead only advances when the cache prefix advances, so new content parks in
    // cacheWrite first and ΔcacheRead arrives in blocks. Total stock has no such lag, so the candidates
    // completed in this interval meet the growth this interval produced. The smoothed g and the candidates
    // subtract the whole Δresident, because rebuildable growth enters the br family through the belief
    // itself and charging either for it would double-count; the frame carries the stock increment and the
    // per-resource deltas apart, so each scenario's fold subtracts only the resources it carries.
    let deltaStock = totalStock - cursor.totalStock;
    if (cursor.totalStock < sessionFloor && deltaStock > 0) deltaStock = Math.max(0, totalStock - sessionFloor);
    const unplacedGrowth = Math.max(0, deltaStock - deltaResident);
    gEma = emaStep(gEma, unplacedGrowth);

    distributeResidual(unplacedGrowth);
    return { stock: deltaStock, resources: resourceDeltas };
  }

  function distributeResidual(residual) {
    if (pendingResiduals.length === 0) return;
    const candidates = pendingResiduals;
    pendingResiduals = [];
    if (!(residual > 0)) return;   // a zero-growth interval only clears the pending set
    let totalWeight = 0;
    for (const candidate of candidates) totalWeight += candidate.weight;
    for (const candidate of candidates) {
      const tokens = totalWeight > 0
        ? residual * (candidate.weight / totalWeight)
        : residual / candidates.length;
      if (!(tokens > 0)) continue;
      ledger.applyResidualAllocation({
        groupKey: candidate.groupKey,
        tokens,
        turn: candidate.turn,
        foldedSeq: candidate.foldedSeq,
        hadError: candidate.hadError,
        meta: candidate.meta,
      });
    }
  }

  function updateSegmentExtrema(L) {
    segmentLPeak = Math.max(segmentLPeak, L);
    segmentGMin = Math.min(segmentGMin, effectiveG(gEma));
  }

  function acceptNewStep(record, usage, usageTotal, timestamp, result) {
    const totalStock = stockOf(usage);
    const model = record.model ?? null;
    const firstOfEpoch = segmentSteps.length === 0;
    const share = readShare(record.p);

    // The frame this step records closes an interval over the main calls since the previous frame's; none spanned
    // is a stream the fold cannot weigh, refused before any state below moves.
    if (totalStock > 0 && frames.length > 0) {
      invariant(mainCallsBetween(frames.at(-1).mainCallOrdinal, record.mainCallOrdinal) >= 1,
        'a frame\'s main call must come after the previous frame\'s');
    }

    // The first positive-stock step of an unanchored epoch fixes the belief floor and the session floor
    // before anything reads the belief: `dead` is part of the resident total the cursor snapshots. The floor
    // is what the call carries and a restart must rebuild — the session prompt however the buckets split it
    // (a cold start carries it as input; a prefix cached across sessions arrives as cacheRead beside the
    // cacheWrite of the rest) and, after a compact, the summary the harness carried over — so a single bucket
    // would leave the other part in q for the whole epoch. What the call carries and the ledger can re-read,
    // the resident content that effects ingested before it put there, is not the floor: `dead` is the stock
    // less that resident, never below zero, so the stock is not counted twice. The session floor is the whole
    // stock, which the warm-up clamp in `settle` reads. Residuals queued before the call are dropped with its
    // pre-cursor resource growth.
    const totals = ledger.residentTotals();
    if (settlementCursor === null && totalStock > 0) {
      // `dead` is still zero here, so this total is the ledger's tokens alone.
      dead = totalStock - Math.min(totalStock, residentTotalOf(totals));
      sessionFloor = totalStock;
      pendingResiduals = [];
    }

    const residentTotal = residentTotalOf(totals);

    const miss = settlementCursor !== null && classifyMiss({ cacheRead: usage.cacheRead, prevL: settlementCursor.L });
    const L = miss ? totalStock : usage.cacheRead;

    let growth = null;
    if (settlementCursor !== null) {
      growth = settle({ L, totalStock, residentTotal, totals });
    } else {
      if (gEma === null) gEma = G_FLOOR;
      resourceGrowth = new Map();   // pre-cursor growth belongs to no settlement interval
    }

    if (pendingTurn || turnSeq === 0) { turnSeq += 1; pendingTurn = false; }
    foldedSeq += 1;
    if (firstOfEpoch) {
      epochModel = model;
      epochPolicy = resolveEpochPolicy(model, result.diagnostics);
    }
    latestMeasuredModel = model;

    const step = {
      id: record.id,
      model,
      timestamp,
      usage,
      usageTotal,
      segment: segmentSeq,
      L,
      miss,
      // Read-time cap for the display point: the belief may lead total stock during the cache-warm lag,
      // and the invariant-safe value is what a chart may show. The cursor below keeps the uncapped belief
      // so the next step's Δresident stays correct.
      bAtCall: Math.min(residentTotal, totalStock),
      gAtCall: effectiveG(gEma),
      turn: turnSeq,
      foldedSeq,
      epochCalls: record.epochCalls,
      stamp: null,
    };
    stepsById.set(step.id, step);
    segmentSteps.push(step);
    calls.push(step);

    segmentOutputSum += usage.output;
    segmentUsageCount += 1;
    segmentInputSum += usage.input;
    if (Number.isFinite(timestamp)) {
      if (segmentFirstTs === null) segmentFirstTs = timestamp;
      segmentLastTs = timestamp;
    }
    updateSegmentExtrema(L);

    // One gate, because a frame prices the interval the cursor closes: a step whose own stock is zero moves
    // no cursor, so it has no interval to carry and takes no stamp.
    const recall = mergedRecall(heldRecall, readRecall(record.recall));
    if (totalStock > 0) {
      settlementCursor = { L, totalStock, residentTotal, resourceTotals: new Map(totals.map(t => [t.resourceKey, t.tokens])) };
      heldRecall = null;
      stampNewFrame(step, recordFrame(step, growth, record.mainCallOrdinal, recall, share));
    } else {
      heldRecall = recall;
    }
    result.newCalls += 1;
  }

  function ingestStep(record, result) {
    invariant(typeof record.id === 'string' && record.id.length > 0, 'step id must be a non-empty string');
    const usage = readUsage(record.usage);
    const timestamp = readTimestamp(record.timestamp);
    let usageTotal = 0;
    for (const key of USAGE_KEYS) usageTotal += usage[key];
    const existing = stepsById.get(record.id);
    if (existing) {
      reviseStep(existing, record, usage, usageTotal, timestamp, result);
      return;
    }
    acceptNewStep(record, usage, usageTotal, timestamp, result);
  }

  function ingest(records) {
    invariant(Array.isArray(records), 'ingest requires an array of records');
    const result = {
      newCalls: 0, revisedCalls: 0, newResourceKeys: [], closedSegments: [], diagnostics: [],
    };
    for (const record of records) {
      invariant(record !== null && typeof record === 'object', 'record must be an object');
      switch (record.type) {
        case 'turn-boundary':
          pendingTurn = true;
          break;
        case 'epoch': {
          const closed = finalizeSegment();
          if (closed) result.closedSegments.push(closed);
          break;
        }
        case 'residual':
          ingestResidual(record);
          break;
        case 'effect':
          ingestEffect(record, result);
          break;
        case 'file-values':
          ingestFileValues(record);
          break;
        case 'restate-resident':
          ingestRestatement(record);
          break;
        case 'step':
          ingestStep(record, result);
          break;
        default:
          invariant(false, `unsupported record type: ${String(record.type)}`);
      }
    }
    return result;
  }

  // ── Segment closure ────────────────────────────────────────────────────────

  // The one finalizer behind both `epoch` and `closeCurrentSegment()`. It resolves every correction and
  // derived metric on a detached closing snapshot, so a failure anywhere in it throws before any live
  // state moves and the open segment survives intact.
  function finalizeSegment() {
    if (segmentSteps.length === 0) {
      openFreshSegment();
      return null;
    }
    const closing = ledger.snapshot();
    const corrections = new Map(deferred.byPath);
    const steps = segmentSteps.map(step => ({
      id: step.id, foldedSeq: step.foldedSeq, timestamp: step.timestamp, usage: { ...step.usage },
    }));
    const closingDead = dead;

    // Credit that L never confirmed is a genuine estimate overshoot: correct the resources down by the
    // un-retired per-resource remainder, then read the belief from the corrected totals.
    const paths = [];
    // Summed in ledger order, before the sort: tokens can be fractional, so a reordered addition would
    // move the belief's last bit.
    let bTotal = closingDead;
    for (const resource of closing.resources) {
      const tokens = resourceTokensOf(resource, corrections.get(resource.resourceKey) || 0);
      if (!(tokens > 0)) continue;
      paths.push({ path: resource.resourceKey, tokens });
      bTotal += tokens;
    }
    paths.sort((a, b) => b.tokens - a.tokens);

    const cRatio = epochPolicy ? epochPolicy.cRatio : null;
    const g = effectiveG(gEma);
    // The exit values are the last stamp's own reading, and the peaks span both arms. The amber turn is
    // narrower: it records the first right-arm step whose stamped br reaches BR_AMBER, so the stamped u
    // picks the arm the way `reference.provisional` does and the left arm's cold-start br is not that crossing.
    let brPeak = 0, ppPeak = 0, turnAtBrAmber = null, last = null;
    for (const step of segmentSteps) {
      if (!step.stamp) continue;
      last = step.stamp;
      brPeak = Math.max(brPeak, step.stamp.br);
      if (turnAtBrAmber === null && step.stamp.u >= 1 && step.stamp.br >= BR_AMBER) {
        turnAtBrAmber = step.turn - segmentStartTurn;
      }
      ppPeak = Math.max(ppPeak, step.stamp.pp);
    }
    const oAvg = segmentUsageCount > 0 ? segmentOutputSum / segmentUsageCount : null;
    const durationMs = (Number.isFinite(segmentFirstTs) && Number.isFinite(segmentLastTs))
      ? segmentLastTs - segmentFirstTs
      : null;

    const closed = {
      segment: segmentSeq,
      epochModel,
      steps,
      metrics: {
        lFloor: closingDead,
        bTotal,
        lPeak: segmentLPeak,
        gFinal: g,
        oAvg,
        cRatio,
        turns: turnSeq - segmentStartTurn,
        durationMs,
        totalTokensRead: Number.isFinite(segmentInputSum) ? segmentInputSum : null,
        mf: last ? last.mf : null,
        ppExit: last ? last.pp : null,
        brExit: last ? last.br : null,
        brPeak,
        ppPeak,
        p0: (cRatio > 0 && g > 0) ? closingDead / (cRatio * g) : null,
        bAxis: (g > 0 && segmentUsageCount > 0) ? 2 * oAvg / g : null,
        xAxis: closingDead > 0 ? segmentLPeak / closingDead : null,
        gMin: Number.isFinite(segmentGMin) ? segmentGMin : null,
        turnAtBrAmber,
      },
      paths,
    };
    // `readView` still describes the closing segment. The segment's last call carries its fit's amber exit in stock
    // units, anchored at the stock the call plots and read under the resource selection and pricing policy in force
    // when the segment closes; a fit still on the left arm (`provisional`) and a lamp with no fit carry null.
    const { rateLamp } = readView();
    const lastStep = segmentSteps.at(-1);
    lastStep.amberStockL = rateLamp.reference?.provisional ? null : amberStockOf(rateLamp, stockOf(lastStep.usage));
    openFreshSegment();
    return closed;
  }

  function closeCurrentSegment() {
    const closed = finalizeSegment();
    return { closedSegments: closed ? [closed] : [], diagnostics: [] };
  }

  // The open epoch back to where it began, to take its records again: the authorities that outlive an epoch return to their
  // origin, and what the epoch held of its own goes, its tiers with it. The segment keeps its number and no closed epoch is
  // closed again.
  function rewindEpoch() {
    calls.length = origin.calls;
    ({ turnSeq, pendingTurn, foldedSeq } = origin);
    resetEpoch();
  }

  // ── Named reads ────────────────────────────────────────────────────────────

  // One coherent view behind every named read: the last step's L, its capped belief and its stamps, the
  // current g and the epoch-model policy. Resident totals are read live only by getBucketData.
  function readView() {
    const lastStep = segmentSteps.length ? segmentSteps[segmentSteps.length - 1] : null;
    const stamp = lastStep ? lastStep.stamp : null;
    const L = lastStep ? lastStep.L : 0;
    const B = lastStep ? lastStep.bAtCall : 0;
    const bDefault = stamp ? stamp.bDefault : 0;
    const g = effectiveG(gEma);
    const cRatio = epochPolicy ? epochPolicy.cRatio : null;
    // The characteristic scale reads the default fold's rate against the default baseline, the same pair the
    // position runs on; the smoothed g reaches the wire as `g` and `gEma` for the readout alone.
    const q = deriveQuantities({ L, bDefault, cRatio: cRatio ?? 0, g: defaultFold ? defaultFold.rate() : 0 });
    const lCap = epochPolicy ? epochPolicy.contextCapacity - RESERVED_OUTPUT - CTX_SAFETY_MARGIN : null;
    const scenario = (q.baselineValid && stamp) ? describeScenario(stampedPoints()) : null;
    const rateLamp = scenario
      ? {
        reliable: true, basis: 'fullCarry',
        L_read: L, L_cap: lCap, B_post: B, B_rebuild: B, B_default: bDefault, C_RATIO: cRatio,
        x_display: q.x, dhat: q.dhat, uInst: q.dhat > 0 ? (q.x - 1) / q.dhat : null, gEma: g,
        ...scenario,
      }
      // Physical unavailability the Engine can see. Whether the application ever observed a Source is its
      // own fact, so it owns the `no_transcript` case.
      : { reliable: false, unavailableReason: 'insufficient_data' };
    return {
      x: q.x, dhat: q.dhat, L, B, bDefault, g, cRatio, rateLamp,
      u: scenario ? scenario.u : null, pp: scenario ? scenario.pp : null,
      mf: scenario ? scenario.mf : null, br: scenario ? scenario.br : null,
      xSweet: scenario ? scenario.xSweet : null,
      totalStock: settlementCursor ? settlementCursor.totalStock : 0,
      usage: lastStep ? { ...lastStep.usage } : null,
      latestMeasuredAt: lastStep?.timestamp ?? null,
    };
  }

  function getStatus() {
    const view = readView();
    return {
      L: view.L, B: view.B, bDefault: view.bDefault, g: view.g,
      x: view.x, dhat: view.dhat, xSweet: view.xSweet,
      u: view.u, pp: view.pp, mf: view.mf, br: view.br,
      model: epochModel, latestMeasuredModel, cRatio: view.cRatio,
      segment: segmentSeq, apiCalls: segmentSteps.length, turnSeq,
      usage: view.usage, latestMeasuredAt: view.latestMeasuredAt,
      promptCacheIdleTtlMs: epochPolicy?.promptCacheIdleTtlMs ?? null, rateLamp: view.rateLamp,
    };
  }

  // A history point is a pure read of one folded step: appending a later step never changes an earlier
  // point. Closing a segment adds `amberStockL` to the segment's last point and to no other.
  function getHistory() {
    return calls.map((step) => {
      const B = step.bAtCall;
      // Total stock, not the fixed L: it is the true context volume of the row, so a parallel-tool
      // plateau or a cacheWrite-less miss does not flatten the curve. A revision moves this point.
      const L = stockOf(step.usage);
      return {
        ts: step.timestamp, segment: step.segment, L, B,
        x: step.stamp ? step.stamp.x : 1,
        bDefault: step.stamp ? step.stamp.bDefault : null,
        u: step.stamp ? step.stamp.u : null,
        pp: step.stamp ? step.stamp.pp : null,
        g: step.gAtCall,
        miss: step.miss === true,
        cacheRead: step.usage.cacheRead, cacheWrite: step.usage.cacheWrite,
        turnSeq: step.turn, foldedSeq: step.foldedSeq,
        ...(step.amberStockL === undefined ? {} : { amberStockL: step.amberStockL }),
      };
    });
  }

  function lineNumbersOf(resource) {
    const out = [];
    for (const key of resource.fragments.keys()) if (typeof key === 'number' && Number.isFinite(key)) out.push(key);
    return out.sort((a, b) => a - b);
  }

  // Every resource's line keys, a resource whose lines all weigh nothing included: the lines it holds, not its size.
  function heldLines() {
    return new Map(ledger.snapshot().resources.map(resource => [resource.resourceKey, lineNumbersOf(resource)]));
  }

  function getBucketData() {
    const totals = ledger.residentTotals();
    const residentTotal = residentTotalOf(totals);
    const totalStock = settlementCursor ? settlementCursor.totalStock : 0;
    // The physical invariant is that the belief is a subset of the stock, so the reported total is capped by
    // the settlement cursor's stock while the per-resource rows keep their full belief. The cap self-releases
    // as total stock catches up.
    const B = settlementCursor ? Math.min(residentTotal, totalStock) : residentTotal;
    const lastStep = segmentSteps.length ? segmentSteps[segmentSteps.length - 1] : null;
    // What `bDefault` counts of each resource: the default fold has pushed every frame up to the stamp's own, so its
    // carried totals are the point's. A resource the point has not entered counts nothing, and with no stamp no
    // resource has a contribution to state.
    const counted = lastStep?.stamp ? defaultFold.contributions() : null;
    const closing = ledger.snapshot();
    const paths = [];
    for (const resource of closing.resources) {
      const tokens = resourceTokensOf(resource);
      if (!(tokens > 0)) continue;
      // Invariant: churn >= 1 and efficiency <= 100. A first observation with no accumulated spend reads
      // as churn exactly one; rounding drift can never push it below.
      const totalSpent = Math.max(tokens, Math.round(resource.accumulatedSpend));
      paths.push({
        path: resource.resourceKey,
        tokens,
        lastTurn: resource.lastTurn,
        lastCallSeq: resource.lastCallSeq,
        totalSpent,
        churn: totalSpent / tokens,
        efficiency: Math.round(tokens / totalSpent * 100),
        readCount: resource.readCount,
        editCount: resource.editCount,
        touchSeqs: resource.touches,
        pureRereads: resource.pureRereads,
        tier: tierIn(tiers, resource.resourceKey),
        bContribution: counted === null ? null : (counted.get(resource.resourceKey) ?? 0),
        lineNumbers: lineNumbersOf(resource),
        fullSnapshot: resource.fullSnapshot,
      });
    }
    paths.sort((a, b) => b.tokens - a.tokens);
    const residual = closing.residuals.map(group => ({
      groupKey: group.groupKey,
      tokens: group.tokens,
      count: group.count,
      lastTurn: group.lastTurn,
      lastCallSeq: group.lastCallSeq,
      touchSeqs: group.touches,
      meta: group.meta,
    })).sort((a, b) => b.tokens - a.tokens);
    return {
      dead,
      paths,
      residual,
      totalB: B,
      totalL: lastStep ? lastStep.L : 0,
      bDefault: lastStep?.stamp ? lastStep.stamp.bDefault : 0,
      // Read off the same cursor stock the residual candidates are drawn from, not off L: the
      // remainder a consumer derives by subtracting the allocated groups from this total then sits
      // on the channel those groups came from, where a cacheRead-channel total would fall short by
      // a tool result the stock already carries.
      totalResidualRaw: totalStock - B,
      totalResidual: Math.max(0, totalStock - B),
      currentTurnSeq: turnSeq,
      segment: segmentSeq,
    };
  }

  function getHandoffMeasurement() {
    const view = readView();
    const closing = ledger.snapshot();
    const paths = [];
    for (const resource of closing.resources) {
      const tokens = resourceTokensOf(resource);
      if (!(tokens > 0)) continue;
      paths.push({
        path: resource.resourceKey,
        tokens,
        lastTurn: resource.lastTurn,
        fullSnapshot: resource.fullSnapshot,
        lineNumbers: lineNumbersOf(resource),
      });
    }
    paths.sort((a, b) => b.tokens - a.tokens);
    return {
      segment: segmentSeq,
      turnSeq,
      epochModel,
      measurement: {
        L: view.L, B: view.B, bDefault: view.bDefault, g: view.g, gBar: defaultFold ? defaultFold.rate() : 0, mf: view.mf, br: view.br,
        u: view.u, pp: view.pp, x: view.x, dhat: view.dhat, cRatio: view.cRatio, dead, sessionFloor,
      },
      paths,
    };
  }

  // One coherent frame for the rate lamp: the same status the named reads show, how far measurement has
  // advanced, and each folded call after `sinceFoldedSeq` with the rent increment and movable fraction its
  // own interval was stamped with. A stamped sample in a reliable frame also carries its own `position`, for readers that need the readings at that call rather than at the frame tail. Stream continuity is process-local to the application, so no revision counter appears here.
  //
  // `qualifiedCalls` is the input's count of the segment's leading calls that its budget may count. Only
  // those calls are samples and the frame's cursor ends at the last of them, so a call beyond the prefix is
  // neither read nor skipped; the status stays the whole path's, which the budget does not move. A frame read
  // without a count is the whole segment and says nothing of it.
  function readRateLampFrame(sinceFoldedSeq, qualifiedCalls = null) {
    const view = readView();
    const qualified = qualifiedCalls !== null;
    const steps = qualified ? segmentSteps.slice(0, qualifiedCalls) : segmentSteps;
    const samples = [];
    for (const step of steps) {
      if (!(step.foldedSeq > sinceFoldedSeq)) continue;
      const sample = { seq: step.foldedSeq, reliable: view.rateLamp.reliable, turnSeq: step.turn, L_read: step.L };
      if (view.rateLamp.reliable) {
        sample.deltaW = step.stamp ? step.stamp.deltaW : null;
        // The ledger's `mf` is the sample's own exchange rate: the interval's local fraction, not the
        // path-weighted mf the lamp reads.
        sample.mf = step.stamp ? step.stamp.mfLocal : null;
        if (step.stamp) {
          const { bDefault, u, br, mf } = step.stamp;
          sample.position = { bDefault, u, br, mf };
          if (step.epochCalls !== undefined) sample.epochCalls = step.epochCalls;
        }
      } else {
        sample.unavailableReason = view.rateLamp.unavailableReason;
      }
      samples.push(sample);
    }
    // The seq the segment's first call follows, read off the first call so an Engine that has folded earlier
    // segments' calls consumes none of the open one by an empty prefix.
    const beforeSegment = (segmentSteps.length > 0 ? segmentSteps[0].foldedSeq : foldedSeq + 1) - 1;
    return {
      status: view.rateLamp,
      progress: { segment: segmentSeq, measuredCalls: segmentSteps.length, sinceFoldedSeq },
      samples,
      turnSeq,
      foldedCallSeq: qualified ? (steps.length > 0 ? steps.at(-1).foldedSeq : beforeSegment) : foldedSeq,
      ...(qualified ? { qualified: true } : {}),
    };
  }

  // One validation for Apply and Preview, over the keys the epoch holds, a resource whose lines weigh nothing among them. A
  // key is taken as it was given, so a symbol, a line range or `__proto__` is a key no resource has. A batch is refused
  // whole: `rejected` holds each entry that fails and nothing is applied while it holds any. A valid entry stands at the tier it
  // counts at (`effectiveTierOf`), so Apply, Preview and what is persisted read one tier.
  function parseScores(scores) {
    invariant(scores !== null && typeof scores === 'object' && !Array.isArray(scores), 'resource scores must be a plain object');
    const held = heldLines();
    const entries = [];
    const rejected = [];
    for (const [key, value] of Object.entries(scores)) {
      if (!held.has(key)) {
        rejected.push({ code: 'unknown_resource', key, value });
      } else if (!SCORE_TIERS.includes(value)) {
        rejected.push({ code: 'invalid_tier', key, value });
      } else {
        entries.push([key, effectiveTierOf(key, value)]);
      }
    }
    return { entries, rejected, held };
  }

  // The tiers in force with `entries` laid over them: a resource's default tier leaves the Map.
  function laidOver(entries) {
    const next = new Map(tiers);
    for (const [key, tier] of entries) {
      if (tier === defaultTierOf(key)) next.delete(key);
      else next.set(key, tier);
    }
    return next;
  }

  // Local update over the open epoch's tiers: a key the batch omits keeps its tier. Stamps are a function of the frames,
  // the tiers and the epoch policy, so a change of tier stamps every step again and an unchanged batch leaves them.
  // `persist`, when given, takes the keys the epoch holds off their default tier as the batch leaves them, after the
  // validation and before any tier moves, and what it throws leaves the tiers, the stamps and every reading as they were.
  function applyScores(scores, persist) {
    const { entries, rejected, held } = parseScores(scores);
    if (rejected.length > 0) return { changed: false, rejected };
    const next = laidOver(entries);
    persist?.(Object.fromEntries([...next].filter(([key]) => held.has(key))));
    const changed = next.size !== tiers.size || [...next].some(([key, tier]) => tiers.get(key) !== tier);
    if (changed) {
      tiers = next;
      restampSegment();
    }
    return { changed, rejected };
  }

  const candidateOf = key => ({ key, kind: isSkillKey(key) ? 'skill' : 'file', tier: tierIn(tiers, key) });

  // The tiers of every key the epoch holds, for a consumer to choose from.
  function scoreCandidates() {
    return [...heldLines().keys()].map(candidateOf);
  }

  // `held` is `scoreCandidates()` and `listed` the part of it that holds at least one line, both read from one pass over the ledger.
  function scoreChoices() {
    const held = [];
    const listed = [];
    for (const [key, lines] of heldLines()) {
      const candidate = candidateOf(key);
      held.push(candidate);
      if (lines.length > 0) listed.push(candidate);
    }
    return { held, listed };
  }

  // The signature covers the ratio and the tiers, so an unchanged signature leaves the stamps as they are and a resolved
  // ratio stamps a segment recorded without one.
  function refreshReadPolicies() {
    const diagnostics = [];
    const before = foldPolicySignature();
    const previousTtl = epochPolicy?.promptCacheIdleTtlMs;
    if (segmentSteps.length > 0) epochPolicy = resolveEpochPolicy(epochModel, diagnostics);
    const foldChanged = foldPolicySignature() !== before;
    if (foldChanged) restampSegment();
    return { changed: foldChanged || previousTtl !== epochPolicy?.promptCacheIdleTtlMs, diagnostics };
  }

  // The same fold under a candidate batch laid over the tiers in force. It mutates nothing; L and R are the same in every
  // scenario, and the rate is the scenario's own. A batch that fails the validation is `{ rejected }` whatever the
  // reading, and a valid one waits for the reading the formal lamp has.
  function readScenario(scores) {
    const { entries, rejected } = parseScores(scores);
    if (rejected.length > 0) return { rejected };
    const view = readView();
    if (!view.rateLamp.reliable) return { reliable: false };
    const { points, gBar, gPhys } = scenarioPoints(laidOver(entries));
    return {
      reliable: true,
      gBar,
      gPhys,
      trajectory: points.filter(p => p.pp !== null).map(p => ({ seq: p.seq, x: p.x, u: p.u, pp: p.pp })),
      ...describeScenario(points),
      wallP: wallPositionFor(view.cRatio),
    };
  }

  return {
    ingest,
    closeCurrentSegment,
    rewindEpoch,
    getStatus,
    getHistory,
    getBucketData,
    heldLines,
    scoreCandidates,
    scoreChoices,
    getHandoffMeasurement,
    readRateLampFrame,
    readScenario,
    applyScores,
    refreshReadPolicies,
  };
}
