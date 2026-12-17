// dsh/src/rpc.js — the `/session-watcher` RPC channel: the DSH tab's endpoints, answered from the watcher table.
// Every payload but `handoff/list`'s comes from the shapers and reads the express routes call, so a live session answers what its route answers; the handoff catalog has no route.
import { getLiveLedger } from '../../lib/rate-lamp-manager.js';
import {
  statusWire, statusWireWithLedger, bucketsPayload, pricingResponse, isScoreMap, INVALID_SCORES_MESSAGE, scoreRejection,
  heldFilePayload, INVALID_BUCKET_FILE_MESSAGE, NOT_HELD_MESSAGE, SURFACE_UNAVAILABLE_MESSAGE,
} from '../../lib/wire.js';
import { buildTurnBrowse } from '../../lib/turn-browse.js';
import { createDshDialogueProjection } from '../../lib/harness/dsh/history-turn-rules.js';
import { loadedTokenOf } from './handoff-text.js';
import { forLoadedHandoff } from '../../lib/lineage.js';
import { formatAge } from '../../lib/handoff-discovery.js';
import {
  loadPricingOverride, savePricingOverride, deletePricingOverride, validatePricingInput, sanitizePresetId, NO_MODEL_MESSAGE,
} from '../../lib/pricing-store.js';
import { modelPolicyFor } from '../../lib/model-policy.js';
import { ATTRIBUTION_LIMITS, CTP_TABLE } from '../../lib/constants.js';
import { writeDiagnostic, handlerFailed, hostDiagnostic } from './watcher-table.js';

const failure = (code, message) => ({ ok: false, error: { code, message, details: {} } });
const live = payload => ({ ok: true, value: { state: 'live', payload } });
const MODE_UNAVAILABLE = failure('inner_mode_unavailable', 'The inner compaction mode is not available in this host.');
const MONITOR_UNAVAILABLE = failure('inner_monitor_unavailable', 'The inner compaction monitor is not available in this host.');
const FORBIDDEN = failure('forbidden', 'Only the owner of this host can manage the carrier cache.');
const CARRIER_CACHE_UNAVAILABLE = failure('carrier_cache_unavailable', 'The carrier cache switch is not available in this host.');
const GRAMMAR_FORBIDDEN = failure('forbidden', 'Only the owner of this host can manage the grammar bundles.');
const GRAMMAR_UNAVAILABLE = failure('grammar_unavailable', 'The grammar bundle switch is not available in this host.');
const GRAMMAR_BODY = failure('invalid_body', 'Body must contain { group: string, enabled: boolean }');
const GRAMMAR_FAILED = failure('grammar_switch_failed', 'The grammar bundle switch failed. See the host log.');
const MONITOR_NOT_COMMITTED = failure('inner_monitor_not_committed', 'The inner compaction attempt has no committed seal, so it has no slots.');
const TARGET_FORBIDDEN = failure('forbidden', 'Only the owner of this host can read the text of a recalled event.');
const TARGET_NOT_RECALLED = failure('inner_monitor_not_recalled', 'The event is not a recall target of this settlement at this cut.');
const PRUNED_FORBIDDEN = failure('forbidden', 'Only the owner of this host can read the pruned lines a recall read back.');
const PRUNED_NOT_READ_BACK = failure('inner_monitor_not_recalled', 'The pruned file is not one a recall read back in this settlement at this cut.');
// The closed answers of the monitor's access, by the `kind` it gives them, that a read answers as the failure and not as a value; an attempt with no carrier is the one most reads have.
const NO_CARRIER = { not_committed: MONITOR_NOT_COMMITTED };

/**
 * The channel's handler over `table`.
 * Every payload carries `sessionId`; a session whose entry is not `live` answers its state, and a `failed` one its diagnostic, without reaching a watcher.
 * A session the table has not observed goes through `resolvePersisted(sessionId)`, which ensures the persisted record it finds and answers it or null; the request answers what the table then holds for the id, `bootstrapping` for the entry just ensured and `unobserved` when no record was found.
 * A throw from that call is written as a `handler_failed` line under the session and answered as `{ ok: false }` under `handler_failed`, leaving no entry.
 * A `live` entry answers its endpoint's payload, or the route's 4xx as a failure under the route's code and message.
 * A pricing read, save or delete is refused as `no_model` while the epoch has no model. A save or delete under the caller's epoch model refreshes the read policies of every live watcher, writes each refresh diagnostic to stderr under its session and publishes each of those sessions.
 * A user-overrides apply publishes the caller's session; no other endpoint publishes, and a refused batch publishes nothing.
 * `score-candidates` answers `{ candidates }`, the watcher's `scoreCandidates()`: each held key with its kind and tier, a file held with no line included, for the monitor's file list.
 * `inner-mode` and `inner-mode/select` answer from the session mode's access (`innerMode()`, null while none is published) straight after the body check, before the table and the persisted listing, so a bootstrapping, failed or unobserved measurement changes neither: `inner-mode` awaits the access's `display` and answers `{ mode, locked }`, and `inner_mode_unavailable` when no access is published or the session is neither held nor stored with a turn started; a throw or a rejection from the read is one `inner_mode_read_failed` line under the session and the same failure as an envelope, never a failed request. `inner-mode/select` with a boolean `enabled` answers from the held instance alone, synchronously, `{}` once it has appended the record, `inner_mode_locked` once a turn has started, and `inner_mode_unavailable` at once when no access is published or the host holds no such live session. Their notification is the session/event listener's, so neither publishes.
 * `inner-monitor` answers from the monitor's access (`innerMonitor()`, null while none is published) at the same place, so the measurement's state changes nothing there either: it answers the access's `rows` as `{ attempts, handoffs, scores, gates, walletAlerts, payback, settlements }`, and `inner_monitor_unavailable` when no access is published or the access answers `undefined` for a session that is neither held nor stored. Every method of the access is awaited, and a throw or a rejection from it is one `inner_monitor_read_failed` line under the session and the same failure as an envelope, never a failed request. It publishes nothing.
 * The monitor's detail endpoints read the named `attempt`, `slot`, `score`, `gate` or `handoff` by seq. An address that is not a non-negative safe integer is `invalid_body` without consulting the access. An absent address or record in the log is `inner_monitor_read_failed`; an absent access or a session neither held nor stored is `inner_monitor_unavailable`. A slots read for an attempt without a carrier is `inner_monitor_not_committed`.
 * `inner-monitor/settlement` and `inner-monitor/settlement/current` answer the access's `settlement` and `currentSettlement`, the shape of whose answers `createMonitorAccess` (`inner-monitor-read.js`) defines; `current` takes only a `sessionId`, no handoff.
 * `inner-monitor/settlement/target` answers the access's `settlementTarget`, the text of one original event that a settlement shows as a recall target, `{ seq, type, text }`, `text` null where the event holds none. The body names the cut the settlement answered, `{ segment, through }`, and the `seq`, each a non-negative integer. Like the carrier cache it answers the owner alone, the peer checked before the body: a peer whose `principal.kind` is not `owner`, or none, is `forbidden` with the access not consulted. A `seq` that is no confirmed target at that cut is `inner_monitor_not_recalled`.
 * `inner-monitor/settlement/pruned` answers the access's `settlementPruned`, the pruned lines a settlement shows a recall read back from one seal's file, `{ carrier, file, path, tier, lines: [{ number, text }] }`, the text from the carrier's pruned record in the log and never the disk. The body names the cut the settlement answered, `{ segment, through }`, and the row, `carrier` the seq of the seal's carrier and `file` the place of the file in the carrier's pruned record (`index` of a `pruned` row of the settlement's activity), each a non-negative integer. It answers the owner alone, as the target text does, the peer checked before the body. A row the cut does not show is `inner_monitor_not_recalled`.
 * `pi-ai/status` names no session and answers before any session is looked up: `{ failure }`, null or the `{ cause }` of the opt-in pi-ai entry (`pi-ai-integration.js`) that `piAiFailure()` reads at each call, null while that entry is not mounted or serves its routes.
 * `model-policy/calibrated` names no session either and answers `{ families }`, the `family` of each `CTP_TABLE` row in its order.
 * `carrier-cache/status` and `carrier-cache/set` name no session and answer for the owner of the host alone: the fourth argument of the channel's handler is the `PeerScope` the connection layer admitted the call for, and a call whose `peer.principal.kind` is not `owner` (or that has no peer) is `forbidden` before the switch (`carrierCache()`, null where the host holds none, `carrier_cache_unavailable`) is read. The bundles the switch acts on and the one package it may install are fixed in the switch; the body of `set` is `{ enabled: boolean, confirmInstall?: boolean }` and nothing else is read, `confirmInstall` counting only as the literal `true`.
 * `grammar/status` and `grammar/set` name no session and answer for the owner alone, as the carrier cache's do, from the grammar bundle switch (`grammar-switch.js`) that `grammarSwitch()` answers, null where the host holds none (`grammar_unavailable`). `grammar/status` answers `{ groups }`. The body of `grammar/set` is `{ group: string, enabled: boolean, confirmInstall?: boolean, version?: string }`, a group the host does not know being `invalid_body`: only a first install reads `confirmInstall`, which counts as the literal `true` and only for the `version` of the package the status offered; nothing else is read, and a failure of the switch is one stderr line and an answer that tells none of it.
 * `bucket/file` answers `heldFilePayload` of the watcher's held lines of the body's `path`, read from `workingTree`, with the lines its tier selects (`selectHeldLines`); a `path` that is no string is `invalid_body`, one the watcher has no resource at is `not_held` and a watcher whose surface cannot be read is `surface_unavailable`.
 * `store` is the store the lineage and the turn browse read; `workingTree` is the tree `bucket/file` reads; `now` stamps the buckets payload; `publish(sessionId)` tells the subscribers of a session to read it again.
 *
 * @param {{ table: { get: Function, live: Function }, store: object, workingTree: object, now?: () => number, publish?: (sessionId: string) => void,
 *   piAiFailure?: () => ({ cause: string }|null),
 *   carrierCache?: () => ({ status: () => Promise<object>, set: (enabled: boolean, options: { confirmInstall: boolean }) => Promise<object> } | null),
 *   grammarSwitch?: () => ({ has: (id: string) => boolean, status: () => Promise<object>, set: (id: string, enabled: boolean, options: { confirmInstall: boolean, version?: string }) => Promise<object> } | null),
 *   resolvePersisted?: (sessionId: string) => Promise<object|null>,
 *   innerMode?: () => ({ display: (sessionId: string) => Promise<object|undefined>, select: (sessionId: string, enabled: boolean) => string } | null),
 *   innerMonitor?: () => ({ rows: (sessionId: string) => Reply, call: (sessionId: string, attempt: number) => Reply, slots: (sessionId: string, attempt: number) => Reply,
 *     slot: (sessionId: string, attempt: number, slot: number) => Reply, score: (sessionId: string, score: number) => Reply,
 *     gate: (sessionId: string, gate: number) => Reply, handoff: (sessionId: string, handoff: number) => Reply,
 *     settlement: (sessionId: string, handoff: number) => Reply, currentSettlement: (sessionId: string) => Reply,
 *     settlementTarget: (sessionId: string, cut: { segment: number, through: number, seq: number }) => Reply,
 *     settlementPruned: (sessionId: string, row: { segment: number, through: number, carrier: number, file: number }) => Reply } | null) }} options `Reply` is `(object|undefined|Promise<object|undefined>)`, the payload of the endpoint, `{ kind: 'not_committed' }` or `undefined`
 * @returns {(endpoint: string, payload: unknown, signal?: AbortSignal, peer?: { principal: { kind: string } }) => Promise<object>}
 */
export function createRpcHandler({
  table, store, workingTree, now = Date.now, publish = () => {}, resolvePersisted = async () => null, innerMode = () => null, innerMonitor = () => null,
  piAiFailure = () => null, carrierCache = () => null, grammarSwitch = () => null,
}) {
  // The turn browse shows user texts as the DSH Dialogue Adapter does.
  const dialogueProjection = createDshDialogueProjection({ loadedTokenOf });
  // The policy is the one the watcher meters under, priced at the lifetime its entry declares.
  function pricing({ cacheTtl }, model) {
    return pricingResponse({
      model, saved: loadPricingOverride(model), policy: modelPolicyFor(model, cacheTtl), cacheTtl,
    });
  }

  // A read or a write names the epoch model; an epoch that has none yet, as a new session or a compact checkpoint leaves it, is refused.
  function atEpochModel(entry, answer) {
    const model = entry.watcher.getEpochModel() ?? '';
    return model ? answer(model) : failure('no_model', NO_MODEL_MESSAGE);
  }

  // A price write may change only the source, which the Engine's `changed` does not cover, so every refreshed session is published.
  function refreshLive() {
    for (const { sessionId, watcher } of table.live()) {
      for (const diagnostic of watcher.refreshReadPolicies().diagnostics) writeDiagnostic(sessionId, diagnostic);
      publish(sessionId);
    }
  }

  function writePricing(entry, write) {
    return atEpochModel(entry, (model) => {
      write(model);
      refreshLive();
      return live(pricing(entry, model));
    });
  }

  const endpoints = {
    status: ({ watcher }, { sessionId }) => live(statusWireWithLedger(watcher.getStatus(), getLiveLedger(sessionId), watcher.walletIntervalScale())),
    history: ({ watcher }) => live(watcher.getHistory()),
    buckets: ({ watcher }, { sessionId }) => live(bucketsPayload({
      bucketData: watcher.getBucketData(), status: watcher.getStatus(), sessionId, now: now(),
    })),
    // The held lines of one path, read from the host's working tree now; a path the watcher has no resource at is refused, so the endpoint reads no file the session never held.
    'bucket/file': ({ watcher }, { path }) => {
      if (typeof path !== 'string') return failure('invalid_body', INVALID_BUCKET_FILE_MESSAGE);
      let lineNumbers;
      try {
        lineNumbers = watcher.getHeldLines(path);
      } catch {
        return failure('surface_unavailable', SURFACE_UNAVAILABLE_MESSAGE);
      }
      if (lineNumbers === null) return failure('not_held', NOT_HELD_MESSAGE);
      return live(heldFilePayload(path, lineNumbers, workingTree, { fileBytes: ATTRIBUTION_LIMITS.fileBytes }, text => watcher.selectHeldLines(path, text)));
    },
    'turn/browse': (_entry, { sessionId }) => {
      const { sections } = buildTurnBrowse({ store, lineage: forLoadedHandoff({ store, sessionId }), dialogueProjection });
      return live({ sections });
    },
    // The scores of the session, applied whole or refused whole as `invalid_scores`, whose message names each entry that failed.
    'user-overrides': ({ watcher }, { sessionId, scores }) => {
      if (!isScoreMap(scores)) return failure('invalid_body', INVALID_SCORES_MESSAGE);
      const { changed, rejected } = watcher.applyScores(scores);
      if (rejected.length > 0) return failure('invalid_scores', scoreRejection(rejected).message);
      const reply = live({ ...statusWire(watcher.getStatus()), changed });
      publish(sessionId);
      return reply;
    },
    // The keys the session's epoch holds with the tier each is scored at, which the monitor's file list reads.
    'score-candidates': ({ watcher }) => live({ candidates: watcher.scoreCandidates() }),
    preview: ({ watcher }, { scores }) => {
      if (!isScoreMap(scores)) return failure('invalid_body', INVALID_SCORES_MESSAGE);
      const scenario = watcher.readScenario(scores);
      if (scenario.rejected) return failure('invalid_scores', scoreRejection(scenario.rejected).message);
      return live({ scenario });
    },
    pricing: entry => atEpochModel(entry, model => live(pricing(entry, model))),
    'pricing/save': (entry, { readPrice, writePrice, presetId }) => {
      try {
        validatePricingInput({ readPrice, writePrice });
      } catch (error) {
        return failure('invalid_input', error.message);
      }
      return writePricing(entry, model => savePricingOverride(model, { readPrice, writePrice, presetId: sanitizePresetId(presetId) }));
    },
    'pricing/delete': entry => writePricing(entry, deletePricingOverride),
    // A Store failure rejects the call, which the carrier answers as a transport failure; no empty catalog stands in for it.
    // The Host shapes each item's age, since the Client imports no `lib/`.
    'handoff/list': ({ watcher }) => live({
      items: watcher.listHandoffCandidates().map(({ loadToken, createdAt, nextTask, deliveredAt }) => ({
        loadToken, age: formatAge(createdAt), nextTask, deliveredAt,
      })),
    }),
  };

  // The selection answers synchronously from the call, so its lock check and append share one stretch; the read awaits, which no selection waits on.
  const modeEndpoints = {
    'inner-mode': async ({ sessionId }) => {
      try {
        const state = await innerMode()?.display(sessionId);
        return state === undefined ? MODE_UNAVAILABLE : { ok: true, value: { mode: state.mode, locked: state.locked } };
      } catch (error) {
        const diagnostic = hostDiagnostic('inner_mode_read_failed', error);
        writeDiagnostic(sessionId, diagnostic);
        return failure(diagnostic.code, diagnostic.message);
      }
    },
    'inner-mode/select': ({ sessionId, enabled }) => {
      if (typeof enabled !== 'boolean') return failure('invalid_body', 'Body must contain { sessionId: string, enabled: boolean }');
      const outcome = innerMode()?.select(sessionId, enabled);
      if (outcome === 'selected') return { ok: true, value: {} };
      if (outcome === 'locked') return failure('inner_mode_locked', 'The inner compaction mode can no longer be chosen once the session has started a turn.');
      return MODE_UNAVAILABLE;
    },
  };

  // Each names the addresses its body carries and reads its access method. `undefined` is what the access answers for a session that is neither held nor stored, and what no published access amounts to. `closed` is the closed answers of the read where they are not `NO_CARRIER`, and `owner` the failure that refuses, before the body is read, a peer that is not the owner; no other read has it.
  const monitorEndpoints = {
    'inner-monitor': { addresses: [], read: (access, { sessionId }) => access?.rows(sessionId) },
    'inner-monitor/call': { addresses: ['attempt'], read: (access, { sessionId, attempt }) => access?.call(sessionId, attempt) },
    'inner-monitor/slots': { addresses: ['attempt'], read: (access, { sessionId, attempt }) => access?.slots(sessionId, attempt) },
    'inner-monitor/slot': { addresses: ['attempt', 'slot'], read: (access, { sessionId, attempt, slot }) => access?.slot(sessionId, attempt, slot) },
    'inner-monitor/score': { addresses: ['score'], read: (access, { sessionId, score }) => access?.score(sessionId, score) },
    'inner-monitor/gate': { addresses: ['gate'], read: (access, { sessionId, gate }) => access?.gate(sessionId, gate) },
    'inner-monitor/handoff': { addresses: ['handoff'], read: (access, { sessionId, handoff }) => access?.handoff(sessionId, handoff) },
    'inner-monitor/settlement': { addresses: ['handoff'], read: (access, { sessionId, handoff }) => access?.settlement(sessionId, handoff) },
    'inner-monitor/settlement/current': { addresses: [], read: (access, { sessionId }) => access?.currentSettlement(sessionId) },
    'inner-monitor/settlement/target': {
      addresses: ['segment', 'through', 'seq'],
      owner: TARGET_FORBIDDEN,
      closed: { not_target: TARGET_NOT_RECALLED },
      read: (access, { sessionId, segment, through, seq }) => access?.settlementTarget(sessionId, { segment, through, seq }),
    },
    'inner-monitor/settlement/pruned': {
      addresses: ['segment', 'through', 'carrier', 'file'],
      owner: PRUNED_FORBIDDEN,
      closed: { not_target: PRUNED_NOT_READ_BACK },
      read: (access, { sessionId, segment, through, carrier, file }) => access?.settlementPruned(sessionId, { segment, through, carrier, file }),
    },
  };
  const isAddress = value => Number.isSafeInteger(value) && value >= 0;

  // Awaited whatever the access method is, so a throw and a rejection take the one conversion.
  async function answerMonitor(endpoint, body) {
    const { addresses, read, closed = NO_CARRIER } = monitorEndpoints[endpoint];
    if (!addresses.every(name => isAddress(body[name]))) {
      return failure('invalid_body', `Body must contain { sessionId: string${addresses.map(name => `, ${name}: non-negative integer`).join('')} }`);
    }
    try {
      const value = await read(innerMonitor(), body);
      if (value === undefined) return MONITOR_UNAVAILABLE;
      return Object.hasOwn(closed, value.kind) ? closed[value.kind] : { ok: true, value };
    } catch (error) {
      const diagnostic = hostDiagnostic('inner_monitor_read_failed', error);
      writeDiagnostic(body.sessionId, diagnostic);
      return failure(diagnostic.code, diagnostic.message);
    }
  }

  // Each reads the switch and answers its value; a throw from it is one line and the failure envelope, never a failed request.
  const carrierEndpoints = {
    'carrier-cache/status': (access) => access.status(),
    'carrier-cache/set': (access, body) => access.set(body.enabled, { confirmInstall: body.confirmInstall === true }),
  };

  async function answerCarrierCache(endpoint, payload, peer) {
    if (peer?.principal?.kind !== 'owner') return FORBIDDEN;
    const body = payload || {};
    if (endpoint === 'carrier-cache/set' && typeof body.enabled !== 'boolean') return failure('invalid_body', 'Body must contain { enabled: boolean }');
    const access = carrierCache();
    if (access === null) return CARRIER_CACHE_UNAVAILABLE;
    try {
      return { ok: true, value: await carrierEndpoints[endpoint](access, body) };
    } catch (error) {
      const diagnostic = hostDiagnostic('carrier_cache_failed', error);
      writeDiagnostic(null, diagnostic);
      return failure(diagnostic.code, diagnostic.message);
    }
  }

  async function answerGrammar(endpoint, payload, peer) {
    if (peer?.principal?.kind !== 'owner') return GRAMMAR_FORBIDDEN;
    const access = grammarSwitch();
    if (access === null) return GRAMMAR_UNAVAILABLE;
    const body = payload || {};
    if (endpoint === 'grammar/set' && (typeof body.enabled !== 'boolean' || typeof body.group !== 'string' || !access.has(body.group))) return GRAMMAR_BODY;
    try {
      const value = endpoint === 'grammar/status'
        ? await access.status()
        : await access.set(body.group, body.enabled, { confirmInstall: body.confirmInstall === true, version: body.version });
      return { ok: true, value };
    } catch (error) {
      writeDiagnostic(null, hostDiagnostic('grammar_switch_failed', error));
      return GRAMMAR_FAILED;
    }
  }

  return async (endpoint, payload, _signal, peer) => {
    if (endpoint === 'pi-ai/status') return { ok: true, value: { failure: piAiFailure() } };
    if (endpoint === 'model-policy/calibrated') return { ok: true, value: { families: CTP_TABLE.map(row => row.family) } };
    if (Object.hasOwn(carrierEndpoints, endpoint)) return answerCarrierCache(endpoint, payload, peer);
    if (endpoint === 'grammar/status' || endpoint === 'grammar/set') return answerGrammar(endpoint, payload, peer);
    if (!Object.hasOwn(endpoints, endpoint) && !Object.hasOwn(modeEndpoints, endpoint) && !Object.hasOwn(monitorEndpoints, endpoint)) {
      return failure('unknown_endpoint', `unknown endpoint ${endpoint}`);
    }
    const owner = monitorEndpoints[endpoint]?.owner;
    if (owner !== undefined && peer?.principal?.kind !== 'owner') return owner;
    const body = payload || {};
    if (typeof body.sessionId !== 'string') return failure('invalid_body', 'Body must contain { sessionId: string }');
    if (Object.hasOwn(modeEndpoints, endpoint)) return modeEndpoints[endpoint](body);
    if (Object.hasOwn(monitorEndpoints, endpoint)) return answerMonitor(endpoint, body);
    let entry = table.get(body.sessionId);
    if (entry.state === 'unobserved') {
      // A rejected handler reaches the client as a transport failure, so a failure here is answered as an envelope.
      try {
        await resolvePersisted(body.sessionId);
      } catch (error) {
        const diagnostic = handlerFailed(error);
        writeDiagnostic(body.sessionId, diagnostic);
        return failure(diagnostic.code, diagnostic.message);
      }
      entry = table.get(body.sessionId);
    }
    if (entry.state !== 'live') return { ok: true, value: entry };
    return endpoints[endpoint](entry, body);
  };
}
