// lib/wire.js — the wire payload shapers that depend only on `SessionWatcher` reads and injected values.
// The Claude Code host and the DSH host both call them, so each payload shape, a delivered load package and its page included, has one home and both hosts answer it byte for byte.
// Selecting the ledger (live or replay), reading the watcher, the 409/400 gates and SSE all stay with their caller.
import { mergeLedgerIntoStatus } from './rate-lamp-manager.js';
import { lampZone } from './bill-regret.js';
import { stateKeyForStatus } from './rate-lamp-store.js';
import { fromHandoff } from './lineage.js';
import { lineageHeadlines } from './turn-browse.js';
import { directoryInputOf } from './topic-rows.js';
import { boundLineageHeadlines } from './lineage-headlines.js';
import { runsOf } from './carried-evidence.js';
import { readTreeText, windowsOf } from './working-tree-text.js';
import { FILE_TIERS, SCORE_TIERS, SKILL_TIERS, skillKeyOf } from './resource-key.js';
import { renderResourceList, resolveScoreKeys } from './resource-list.js';
import { DEFAULT_CACHE_TTL, SHORT_CACHE_TTL, LONG_CACHE_TTL } from './constants.js';

/**
 * `POST /api/user-overrides`'s response shape: rename the application's opaque `sourceLocator` to
 * the retained `transcriptPath` wire field and stamp `lamp`, the statusline lamp's `lampZone` of a
 * reliable `rateLamp` and null while measuring — no ledger merge, no `rateLamp` field this status
 * did not already carry.
 */
export function statusWire(status) {
  const { sourceLocator, ...rest } = status;
  const rateLamp = status.rateLamp;
  const lamp = rateLamp?.reliable ? lampZone(rateLamp.br, { u: rateLamp.u, mf: rateLamp.mf }) : null;
  return { ...rest, transcriptPath: sourceLocator ?? null, lamp };
}

/**
 * `GET /api/status`'s own two steps, in the same order: `statusWire`'s rename and lamp, then merge the
 * given ledger in under the reliable status's own stateKey; the merge leaves `br`, `u` and `mf` as
 * they were, so the lamp agrees with the statusline. `ledger` is required and null is allowed —
 * that route merges whatever ledger it selected, a null one included, and a null ledger still stamps
 * the wallet defaults `mergeLedgerIntoStatus` always attaches. `scale` is the cadence scale of the watcher the
 * status was read from (`walletIntervalScale`), the default where none is given.
 */
export function statusWireWithLedger(status, ledger, scale) {
  const payload = statusWire(status);
  const currentKey = payload.rateLamp?.reliable ? stateKeyForStatus(payload) : null;
  mergeLedgerIntoStatus(payload, ledger, currentKey, scale);
  return payload;
}

/**
 * The reading `watcher_status` answers: the quantities `formatLine` (`lib/statusline-format.js`) draws the
 * statusline from, each taken the way `formatLine` takes it — `lamp` is the zone `statusWire` stamped, `phase`
 * the wallet clock's `depthProgress` while `rentMeter.depthActive` and null otherwise, `B` is `bDefault ?? B`,
 * `alert` the stop event's message or null. A measuring payload (`reliable` false) nulls `lamp`, `phase`, `br`,
 * `u`, `gEma` and `alert`; `model`, `L` and `B` stay. `mf` only decides the lamp, so it is not in the reading.
 * `payload` is a `statusWireWithLedger` result. `rateLamp.reliable` is read bare: a body
 * that is no status payload, a route's `{ error }` included, throws instead of passing for a measuring reading.
 * Every key is present, null where it has no value, so a JSON round trip keeps the key set.
 */
export function statusDigest(payload) {
  const rl = payload.rateLamp;
  const reliable = Boolean(rl.reliable);
  const base = { reliable, model: payload.model, L: payload.L, B: payload.bDefault ?? payload.B };
  if (!reliable) return { ...base, lamp: null, phase: null, br: null, u: null, gEma: null, alert: null };
  return {
    ...base,
    lamp: payload.lamp,
    phase: rl.rentMeter?.depthActive ? rl.rentMeter.depthProgress : null,
    br: rl.br, u: rl.u, gEma: rl.gEma,
    alert: rl.lastStopEvent?.message ?? null,
  };
}

/**
 * `GET /api/buckets`'s body: the bucket data spread with each path row's `lastTurn` also under the
 * wire's snake_case `last_active_turn`, beside the session identity and the metrics `/api/status`
 * already carries.
 */
export function bucketsPayload({ bucketData, status, sessionId, now }) {
  const paths = bucketData.paths.map(p => ({ ...p, last_active_turn: p.lastTurn }));
  return {
    ...bucketData, paths,
    session_id: sessionId,
    segment: bucketData.segment,
    current_turn: bucketData.currentTurnSeq,
    generated_at: now,
    metrics: { br: status.br, mf: status.mf, pp: status.pp, g: status.g, b_total: status.B, c_ratio: status.cRatio },
  };
}

/**
 * `get_bucket_summary`'s body over `bucketData` (`getBucketData`'s shape, or a `bucketsPayload`, which carries the same rows): the session id, the segment, and each file and skill with its identity and its token size rounded to whole tokens.
 * Every row is kept at every tier.
 */
export function bucketSummaryPayload(bucketData, sessionId) {
  return {
    session_id: sessionId, segment: bucketData.segment,
    paths: bucketData.paths.map(p => ({ path: p.path, tokens: Math.round(p.tokens) })),
    skills: bucketData.skills.map(s => ({ name: s.name, tokens: Math.round(s.tokens) })),
  };
}

/**
 * `get_bucket_summary`'s text over `bucketData` and `sessionId`: the session id and the segment, then one line for each file and skill of `bucketSummaryPayload`, with its rounded token size as the column (`renderResourceList`, a file written by `places`, `{ cwd, home }`).
 * Where the context holds none, the two identity lines alone.
 */
export function bucketSummaryText(bucketData, sessionId, places) {
  const { session_id, segment, paths, skills } = bucketSummaryPayload(bucketData, sessionId);
  const { files, skills: skillLines } = renderResourceList([
    ...paths.map(({ path, tokens }) => ({ key: path, column: tokens })),
    ...skills.map(({ name, tokens }) => ({ key: skillKeyOf(name), column: tokens })),
  ], places);
  return [`session_id: ${session_id}`, `segment: ${segment}`, ...files, ...skillLines].join('\n');
}

/**
 * What a model scores from, over `candidates` (the `listed` of `SessionWatcher.scoreChoices`): the tier lines of a file and a skill (`FILE_TIERS`, `SKILL_TIERS`), then one line for each candidate with its tier as the column, a file written by `places`.
 * It is `get_score_candidates`'s text in both hosts and the part of the bucket score's checkpoint that lists the resources; the one word `none` where there are no candidates, so a reply is never an empty text.
 */
export function scoreCandidatesText(candidates, places) {
  const { files, skills } = renderResourceList(candidates.map(({ key, tier }) => ({ key, column: tier })), places);
  const lines = [...files, ...skills];
  if (lines.length === 0) return 'none';
  return [FILE_TIERS, SKILL_TIERS, '', 'Held now, one per line: its key, then in brackets the tier it counts at now:', ...lines].join('\n');
}

const quotedTiers = separator => SCORE_TIERS.map(tier => `"${tier}"`).join(separator);

/** The message both hosts answer `invalid_body` with when a score or preview body's `scores` fails `isScoreMap`. */
export const INVALID_SCORES_MESSAGE = `Body must contain { scores: { key: ${quotedTiers('|')} } }`;

/**
 * The words of the `apply_scores` command, over the vocabulary `SCORE_TIERS` names: the tool's description and those of its two parameters, which the Claude Code tool and the DSH tool declare alike; what each tier holds is worded once, in `scoreCandidatesText`.
 * `others` is optional and takes any tier of the vocabulary; a skill's tier but A resolves to its default N wherever it is given.
 */
export const APPLY_SCORES_WORDS = {
  tool: 'Set the tier each resource counts at toward the context a restart rebuilds, which is also what a handoff keeps of it; get_score_candidates lists the resources and the tiers.',
  scores: `{ "<key>": ${quotedTiers(' | ')} } for each resource to set; a key is the text of a get_score_candidates line before its bracketed tier, or a file's whole path`,
  others: `${quotedTiers(' | ')}: the tier of every resource scores leaves out, a skill left out under any of them but A; omit to leave them unchanged`,
};

/** Whether `scores` is the key-keyed object a score or preview body carries: an object, not an array or null. */
export function isScoreMap(scores) {
  return Boolean(scores) && typeof scores === 'object' && !Array.isArray(scores);
}

/**
 * The batch `apply_scores` hands the scoring entry when it is given `others`: `scores` with each of `candidates` it leaves out set to `others`, so the entry judges one whole batch.
 * Without `others`, or with a `scores` that is no score map, `scores` itself comes back and the entry answers as it would have; every key of `scores` stays in the batch as it is, whether or not it is a candidate.
 * `others` covers `candidates` alone.
 * @param {*} scores
 * @param {?string} others a tier of `SCORE_TIERS`, or undefined
 * @param {{ key: string }[]} candidates the resources `others` covers, the `listed` of `SessionWatcher.scoreChoices`
 */
export function expandOthers(scores, others, candidates) {
  if (others === undefined || !isScoreMap(scores)) return scores;
  const batch = { ...scores };
  for (const { key } of candidates) if (!Object.hasOwn(scores, key)) batch[key] = others;
  return batch;
}

/**
 * The batch `apply_scores` hands the scoring entry, and the refusal that names its entries as the caller submitted them: `scores` with its file keys resolved to a held resource (`resolveScoreKeys`), then `others` laid over the listed resources it leaves out (`expandOthers`); `refusal(rejected)` is `scoreRejection` of the Engine's `rejected` with each key as it was submitted.
 * A `scores` that is no score map comes back as it is, for the entry to refuse as before.
 * @param {*} scores
 * @param {?string} others a tier of `SCORE_TIERS`, or undefined
 * @param {{ listed: { key: string }[], held: { key: string }[] }} choices as `SessionWatcher.scoreChoices` answers them
 * @param {{ cwd?: ?string, home?: ?string }} places the ones the caller's lists are written by
 * @param {(path: string) => (string|null)} [realOf] as `resolveScoreKeys` takes it
 */
export function scoreBatchOf(scores, others, { listed, held }, places, realOf) {
  if (!isScoreMap(scores)) return { batch: scores, refusal: scoreRejection };
  const { scores: resolved, submittedKey } = resolveScoreKeys(scores, held.map(({ key }) => key), places, realOf);
  return {
    batch: expandOthers(resolved, others, listed),
    refusal: rejected => scoreRejection(rejected.map(entry => ({ ...entry, key: submittedKey(entry.key) }))),
  };
}

/**
 * The body both hosts answer a refused score batch with: `{ error: 'invalid_scores', message, rejected }`, where `rejected` is
 * the Engine's `{ code, key, value }` of each entry that failed and `message` names them, because the DSH failure envelope
 * carries no field beside its message. The wording is a wire fact and the Engine has no wire.
 */
export function scoreRejection(rejected) {
  const detail = rejected.map(({ code, key, value }) => `${code} ${JSON.stringify(key)} ${JSON.stringify(value)}`).join('; ');
  return { error: 'invalid_scores', message: `The batch was refused whole: ${detail}`, rejected };
}

/**
 * `GET /api/pricing`'s body: the effective ratio and where it comes from, beside the table's own answer and the preset table
 * `policy` (the model's `modelPolicyFor`, with no saved value laid over it) already resolved. The source is `saved`, or `preset`
 * where the saved prices still match the preset they were saved from, and else the table's own: `table` for a model a row
 * matches, `default` for the fallback ratio. `ttl` is the lifetime a reader looks the model's cache-write price up under: the
 * host's declaration `cacheTtl` where the table knows it as a key, `DEFAULT_CACHE_TTL` otherwise.
 */
export function pricingResponse({ model, saved, policy, cacheTtl }) {
  const modelRatio = policy.cRatio;
  const presets = policy.pricing.presets;

  let effectiveRatio, source, effectiveRead = null, effectiveWrite = null;
  if (saved) {
    effectiveRatio = saved.ratio; source = 'saved';
    effectiveRead = saved.readPrice; effectiveWrite = saved.writePrice;

    if (saved.presetId) {
      const preset = presets.find(p => p.id === saved.presetId);
      if (preset && preset.readPrice === saved.readPrice && preset.writePrice === saved.writePrice) {
        source = 'preset';
      }
    }
  } else {
    effectiveRatio = modelRatio; source = policy.cRatioSource;
  }

  return {
    effective: { ratio: effectiveRatio, readToWrite: 1 / effectiveRatio, source, readPrice: effectiveRead, writePrice: effectiveWrite },
    saved: saved || null,
    modelDefault: { model, ratio: modelRatio, source: policy.cRatioSource, readPrice: policy.pricing.readPrice, writePrice: policy.pricing.writePrice },
    presets,
    ttl: cacheTtl === SHORT_CACHE_TTL || cacheTtl === LONG_CACHE_TTL ? cacheTtl : DEFAULT_CACHE_TTL,
  };
}

/** The messages of `POST /api/bucket/file`'s refusals, shared by the hosts that serve it. */
export const INVALID_BUCKET_FILE_MESSAGE = 'Body must contain { path: string }';
export const NOT_HELD_MESSAGE = 'The path is not held in the current context.';
export const SURFACE_UNAVAILABLE_MESSAGE = 'What the current context holds could not be read.';

/**
 * `POST /api/bucket/file`'s body for a held path: the lines `lineNumbers` of `path` as `workingTree` reads them now,
 * `{ path, total, runs: [{ offset, lines: [{ number, text }] }], selectedLines? }`, a held line past the file's end dropped (`lines` is
 * empty only for a run at line 1 of an empty file), or
 * `{ path, reason }` when the file cannot be read (`readTreeText`'s reasons). The text is the tree's, not the text the
 * attribution matched, so it follows the disk. `select` is asked once, of that one text, for the line numbers the
 * file's tier selects now (`SessionWatcher.selectHeldLines`), which go out as `selectedLines`; it is not asked of a file that
 * cannot be read, and an answer of null leaves the field out.
 * @param {string} path
 * @param {number[]} lineNumbers ascending, as `SessionWatcher.getHeldLines` answers them
 * @param {object} workingTree
 * @param {{ fileBytes: number }} limits
 * @param {?((text: string) => ?number[])} [select]
 */
export function heldFilePayload(path, lineNumbers, workingTree, { fileBytes }, select = null) {
  const read = readTreeText(workingTree, path, { fileBytes });
  if (read.status !== 'readable') return { path, reason: read.reason };
  const ranges = runsOf(lineNumbers).map(([first, last]) => ({ offset: first, limit: last - first + 1 }));
  const { totalLines, windows } = windowsOf(read.text, ranges);
  const selectedLines = select === null ? null : select(read.text);
  return { path, total: totalLines, runs: windows, ...(selectedLines === null ? {} : { selectedLines }) };
}

/**
 * Enrich a delivered package with its lineage headlines, cut to the load's budget, and its page as `history_notes`, the text `historyNotesBuilder` builds from the lineage, the topics its handoffs registered and the next task the core carries, or attach `history_notes_error` on failure. Both projections sit inside the same try and share its error name, so a fault in either drops both: the reply keeps the core handoff and carries neither. `store` is the instance, resolved by the caller.
 * The topics are read from the topic table after the delivery, over the lineage's own handoffs, and the next task rides in the core as an ordinary field; both are the page's alone: the directory the page prints is a function of them, so the reply, built or failed, never carries either.
 * The read and the composition of the topics have their own boundary (`directoryInputOf`): a table that cannot be read leaves the page its sentence for a directory that could not be listed, not the failure of the page.
 */
export async function loadedHandoffPayload(core, { store, historyNotesBuilder, dialogueSource, dialogueProjection, notice }) {
  const { next_task: nextTask = null, ...delivered } = core;
  try {
    const sessions = fromHandoff({ store, handoffId: core.handoff_id });
    return {
      ...delivered,
      lineage: boundLineageHeadlines(lineageHeadlines({ store, lineage: sessions, dialogueProjection })),
      history_notes: await historyNotesBuilder({ store, lineage: sessions, dialogueSource, dialogueProjection, notice, topics: directoryInputOf({ store, lineage: sessions }), nextTask }),
    };
  } catch (err) {
    if (process.env.SW_DEBUG) console.error('[history_notes_load]', err);
    return { ...delivered, history_notes_error: 'history_notes_unavailable' };
  }
}
