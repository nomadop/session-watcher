// dsh/src/host.js — the session watcher mounted on the Cordis context it is handed.
// Every DSH service is read through `ctx` and every path is handed in, so a fake context drives the host under `node:test` and the plugin face binds the production values.
import { initStore, getStore, closeStoreGlobal } from '../../lib/store.js';
import { cacheTtlForRetention } from '../../lib/harness/dsh/cache-ttl.js';
import { createDshDialogueSource } from '../../lib/harness/dsh/dialogue-source.js';
import { createDshDialogueProjection } from '../../lib/harness/dsh/history-turn-rules.js';
import { fromHandoff } from '../../lib/lineage.js';
import { newestMemberBlocks, selectLoadPage } from '../../lib/history-notes.js';
import { ATTRIBUTION_LIMITS } from '../../lib/constants.js';
import { modelPolicyFor } from '../../lib/model-policy.js';
import { defaultTierOf } from '../../lib/resource-key.js';
import { followRestampedBudget } from '../../lib/rate-lamp-manager.js';
import { composeWatcher, nodeWorkingTree, selectedLinesFor } from './composition.js';
import { readObserved, readUnobserved } from './observed-read.js';
import { attributionReaderOf } from './attribution-reader.js';
import { createWatcherTable, writeDiagnostic, handlerFailed, hostDiagnostic } from './watcher-table.js';
import { createModelNames } from './model-names.js';
import { createEpochModelName } from './epoch-model-name.js';
import { autoHandoffEnabled } from '../../lib/auto-handoff/capability.js';
import { calibrationEnabled, clockReadingOf } from '../../lib/auto-handoff/calibration.js';
import { createBucketScore } from './bucket-score.js';
import { createAuxCall, createSessionCall } from './session-call.js';
import { createRpcHandler } from './rpc.js';
import { CARRIER_EVIDENCE_SERVICE, CARRIER_PREFIX_SERVICE, CARRIER_SETTINGS_SERVICE, PI_AI_SERVICE } from './pi-ai-integration.js';
import { createCarrierEvidence } from './carrier-evidence.js';
import { carrierCacheDepsOf, createCarrierCacheSwitch } from './carrier-cache-switch.js';
import { createGrammarSwitch } from './grammar-switch.js';
import { createSignalHub } from './signal.js';
import { dshRuntimeOf } from './capability.js';
import { createHandoffDelivery, createHandoffStaging, createTools } from './tools.js';
import { createContinueCommand } from './continue.js';
import { createEventReadTool } from './event-read.js';
import { createLoadCommand } from './load.js';
import { autoEntryText, registerSkills } from './skills.js';
import { innerModeProjection, createModeSelection, createModeInheritance, createModeAccess, isModeInput } from './inner-mode.js';
import { createInnerSeal } from './inner-seal.js';
import { PRUNE_ARM_ENV, PRUNE_ARM_SETTINGS } from '../../lib/inner-seal/prune-arm.js';
import { STATE_GUIDANCE } from '../../lib/inner-seal/state-block.js';
import { createHandoffGate } from './handoff-gate.js';
import { createAutoContinuation } from './auto-continue.js';
import { carrierPrefixOf } from '../../lib/inner-seal/carrier.js';
import { CARRIER_TABLE } from '../../lib/harness/dsh/carrier-table.js';
import { createPreparedHandoffGuard } from './prepared-handoff-guard.js';
import { createReadGuard } from './read-guard.js';
import { readGitState } from '../../lib/inner-seal/git-state.js';
import { createInnerMonitor } from './inner-monitor.js';
import { heldInContext, innerMonitorProjection, createMonitorAccess, isMonitorInput } from './inner-monitor-read.js';
import { WALLET_ALERT_RECORD_TYPE, walletAlertPayloadOf } from '../../lib/harness/dsh/wallet-alert-record.js';

/** The services `applyHost` reads on `ctx` itself, which the plugin face injects. */
export const HOST_INJECT = ['sessions', 'sessionQuery', 'tools', 'skills', 'llm'];

/** The services the inner compaction feature's one child reads; the child waits for every one of them. */
const INNER_INJECT = ['sessionProjections', 'agents', 'fs', 'attachments', 'tokenMeter'];

/** The code the session query service rejects a read with for an id it neither holds live nor lists. */
const SESSION_NOT_FOUND = 'SESSION_QUERY_SESSION_NOT_FOUND';

/**
 * Mount the host on `ctx`: open the store at `storePath`, keep one watcher per session the context lists, creates or appends to, and build one on demand when the RPC channel, `watcher_status` or `get_bucket_summary` names a session the table lacks and the session listing holds, archive each on its session's disposal, and archive every live one and close the store when `ctx` unloads.
 * The agent tools answer each calling session from its watcher, `get_turn_skeleton` and `submit_turn_notes` capturing the rows of the current member of the log up to its first handoff frame (`memberRowInterval`, the same rows the history reads hold), `watcher_status` and `get_bucket_summary` any session the host has run or persisted, and the skills are registered from the `SKILL.md` files under `skillsDir`; with `connection` and `webServer` present, the `/session-watcher` RPC channel answers from the watcher table, and the `/api/session-watcher.events` route streams the id of each session whose entry changes state, applies a frame, has its readings changed over the channel or is announced by `session/created`, which signals whether or not the table already holds its entry.
 * Each model call is measured under the `llm` catalog name of its provider and model id once `llm.resolveModelInfo` has answered one, and under the id until then; a pair keeps the first name it resolves to until the plugin remounts. An `agent/pre-step` listener (`createEpochModelName`) holds a step whose session has no measured call in its open epoch until the name of the model the step captured is resolved or fails to resolve, so the call that fixes the Epoch Model is mapped under it. The plugin requires `llm`, and a re-provided `llm` remounts the whole host, as a re-provided `sessions` does.
 * With the `commands`, `workingDirectory`, `fs` and `agents` services present, the `/sw-load` command (`createLoadCommand`) is registered on their injection's child, which reads a session's turn boundary from `agents`, and with `tokenMeter` as well, the `/sw-continue` command (`createContinueCommand`) on its own injection's child; each leaves with any service its injection names. Both deliver through the one `createHandoffDelivery` over the table, the store and the title service, which titles the loading session when one is mounted, read the kept text with `readObserved` over their child's `fs` and the process's shared Working Tree (`nodeWorkingTree`, the one the watchers attribute against), resolve a session's directory through their child's `workingDirectory.get`, and build their messages and events from `commandKit`, the `CompactionId`, `compactCheckpointSource` and `createUserMessage` values, read only there, so a caller that mounts neither command omits it.
 * With `queryKit`, the `extractSessionEventText` value of `dsh-session-query` and the `HarnessError` value of `dsh-llm`, the `sw_event_read` tool (`createEventReadTool`) is registered beside the others and answers any session the caller's directory holds from `ctx.sessionQuery`, with no watcher, and refuses an event of the caller's own session that the monitor's projection names (`heldInContext`), refusing none while the monitor's access is unpublished.
 * With `innerKit`, the `appendPluginRecord` and `pluginRecordOf` values of `dsh-session-store`, the `AssistantStreamAccumulator`, `BlockAssembler`, `assembleAssistantStream`, `lastAssistantStreamChunk`, `errorChain`, `createUserMessage` and `resolveRetryPolicy` values of `dsh-llm`, the `toolPairingBalancedBefore` and `toolPairingBalancedAfter` values of `dsh-compaction` and the `loads` value of `ai-json-repair`, which the seal (`createInnerSeal`) and its auxiliary call (`summarizeSlots`) take as their `kit` and the monitor's projection (`innerMonitorProjection`) and rows read through it, `assembleAssistantStream` the monitor's alone and `loads` the auxiliary call's alone, which recovers a summary reply whose JSON syntax fails, and the `sessionProjections`, `agents`, `fs`, `attachments` and `tokenMeter` services present, the inner compaction feature's one child registers the session mode's projection (`innerModeProjection`) and awaits it before it publishes anything: the mode access the channel's `inner-mode` and `inner-mode/select` read (`createModeAccess`) and the watcher table's frames read as well, so a session whose mode is on has the qualified prefix of its Source for its Rate Lamp budget and one whose mode is off or invalid counts every call; the frames and the selection keep to the synchronous read of the instances the host holds, while the page's `inner-mode` answers through the access's `display`, which gives a session the host holds no instance of the state of its stored log, read once and folded under the registered projection (`readStored`), a `session/event` listener that publishes a session's id on a mode record, `turn/start`, an attempt record, an inner-seal carrier or a message of a handoff load, an `agent/created` listener that gives a plain subagent its parent's mode (`createModeInheritance`), which the serial creation awaits before the child's first turn, and the seal's `agent/pre-step` listener, registered with `prepend`, which reads the held text it quotes through `readUnobserved` over the child's `fs` and the shared tree, the C ratio of the session's live watcher (`getStatus`) and the calibrated pair of its epoch model (`getEpochModel`), each none without a live watcher, `attributionOf` (`attributionReaderOf` over the store), with which its quote reads the Attribution Record the recall feed's gate asks for (`lib/inner-seal/recall-feed.js`), the session's state items through `readState`, the adapter over the child's `sessionProjections.snapshot(session, ['todos', 'subagentCatalog'])`, its `agents`, and the context's `jobs` service where provided; a snapshot that reports a failure leaves out the whole state block, and `readGit` supplies the git state, which reads it in the directory the `workingDirectory` service shows (`readGitState`), and reads the registry of calls in flight of the host's one `createInnerMonitor`, built over `innerKit.appendPluginRecord` and the hub's `publish` and shared with the calibration's call entry, so a change of that registry signals as well; the read guard's `tools/post-execute` and `tools/result` listeners (`createReadGuard`) answer a native `read` of lines the session's context holds with an error once it has run, and record the block that took effect, over the live watcher's surface view (`table.surfaceView`), the entries' event facts, the shared Working Tree and the child's `fs`. Once those stand it registers the monitor's projection the same way and builds the monitor access the channel's `inner-monitor` endpoints read (`createMonitorAccess`) over the projection's state, the registry's entries, the host's `readSession`, which an attempt's and a handoff's details and a clear's settlement read the log through, the store's next task of a handoff (`nextTaskOf`, over `getHandoff`), and `readStored`, which supplies one log snapshot and its folded monitor state for sessions without a held instance and, whether or not the session is held, for the current settlement, a settlement target and a settlement's pruned lines, each of which reads from one snapshot, and `attributionOf` (`attributionReaderOf` over the store), through which a settlement reads the Attribution Records the recall feed's gate asks for. A rejected mode registration fails the child and publishes none of them; a monitor registration or access that fails is one `inner_monitor_register` stderr line that leaves the monitor access unpublished, nothing retried, until the child mounts again, and takes back nothing the mode wired. The seal's listener also asks the gate of the wallet reminders (`createHandoffGate`) while the automatic handoff is on (the `autoHandoff` switch on and a `workingDirectory` service present, `autoHandoffEnabled`; the guard and the continuation below read the same value), which reads a session's pending reminder from the watcher table's handoff view and so needs neither the monitor's projection nor its access, and goes on with the handoff a `HANDOFF` verdict starts: the handoff's entry, the text of `AUTO.md` beside the `sw-handoff` skill's `SKILL.md` under `skillsDir` (`autoEntryText`, read at each use), which registers no skill and no command. The seal's listener first tries to append each wallet reminder the watcher table still holds (`recordReminders`); a refused append is a diagnostic and the step goes on. Once the model has prepared the handoff behind that entry, the child's `agent/turn-stopping` listener continues it in the turn that reaches its stop point, which is not necessarily the turn that prepared it (`createAutoContinuation`, over `commandKit`'s values, the `stage` and `commit` of `createHandoffStaging`, the two steps of a delivery over the table, the store and the title service, the `readFile` of the commands, the child's token meter and the working directory service read at each use): at that stop point it reads the handoff and the files it keeps, records the delivery, clears the surface and queues the load's messages and its follow-up behind what the agent's next-step inbox holds, so the turn's next step admits them natively on the cleared surface, and its `tools/pre-execute` listener, the guard of a prepared handoff (`createPreparedHandoffGuard`), which the delivery lifts; the table reads whether a handoff is delivered from the store (`deliveredOf`); a caller that passes no `commandKit` has neither listener, so no continuation. The child's disposer withdraws both accesses, its listeners leave with it, and the appearance and the withdrawal of the accesses each publish every session `ctx.sessions` lists. With `innerKit` and the `systemPrompt` service as well, a child of its own registers `STATE_GUIDANCE` as a system prompt section shown while `innerModeOn` holds for the step's agent's session. A caller that mounts no feature omits `innerKit`.
 * With `innerKit` the host writes the watcher table's committed wallet reminders to the native log of their live session, whether or not Inner Mode is on. SW Events reads these records, not a reconstruction of the wallet clock.
 * With `innerKit` the host also registers the resource score calibration's `agent/pre-step` listener (`createBucketScore`), apart from the inner mode and its child: it reads the calibration's effective switch at each step (`bucketScoreCalibration` of `readSettings()`, or `autoHandoff`, which counts it as on and leaves the saved value as it is, and which the two scoring tools read the same way), takes the stream values of `innerKit`, the watcher the step finds ready in the table and the epoch's seals with the readings the table took on either side of each (`epochProgress`; the host sets the table's `sealReading` to the clock's own reading), and the session's handoff view (`handoffView`), which tells it whether a handoff has paused the session, and signals through the hub a session whose tiers it changed. Its request goes through the host's auxiliary-call entry (`createSessionCall`) with the seal's summary requests, so the monitor lists it whatever the inner mode is.
 * `readSettings()` answers the user's current settings, `{ preset, reminderCadence, fallbackModel, inheritInSubagents, carrierResponsesBreakpoint, bucketScoreCalibration, autoHandoff }`, the Config's volatile values as the plugin face reads them: the seal reads the policy and the backup model once per quote, the plain-subagent inheritance reads whether to give a child its parent's mode as the child is created, and `CARRIER_SETTINGS_SERVICE` answers the Responses breakpoint switch from `carrierResponsesBreakpoint` (off where the caller passes no `readSettings`) each time the pi-ai entry asks, so a save changes the next read and the host keeps no copy. A caller that passes `innerKit` passes it too.
 * A route's cache lifetime is the retention its profile declares: the service of the opt-in pi-ai entry (`pi-ai-integration.js`, read through `ctx.get` at each use) answers it from the configuration it read at startup while the entry is mounted and serves, and the Settings service answers it otherwise, an entry that reports a failure included. The channel's `pi-ai/status` answers that service's `failure` cause, null while the entry is not mounted.
 * The host provides `CARRIER_EVIDENCE_SERVICE` (`carrier-evidence.js`), which the opt-in pi-ai entry's wrapped payload hook reports each serialization's closed result to, `CARRIER_SETTINGS_SERVICE`, which the entry asks whether the owner's Responses breakpoint switch is on, and `CARRIER_PREFIX_SERVICE`, which it asks at each call of the hook what a carrier opens with (`carrierPrefixOf` over the DSH wording table); the seal takes a scope of the evidence service around each summary request's stream, and the request's call record keeps what the scope held. The channel's `carrier-cache/status` and `carrier-cache/set` answer the owner alone from the one switch (`carrier-cache-switch.js`) the host builds over the `pluginManager`, `loader` and `llm` services and the pi-ai entry's service, each read at the call.
 * `carrierInstallTarget()` is the install target of the official carrier cache bundle (`carrier-cache-switch.js`), `{ spec, version }` or null; the plugin face gives the bundle's name at the version of its own `package.json`, and a composition that passes none leaves a profile without the bundle with no switch.
 * `turnNotesRoot` is the Turn Notes root.
 * `pruneArmValue` is the value of the prune arm's environment variable (`PRUNE_ARM_ENV`, `lib/inner-seal/prune-arm.js`) as `dsh/src/index.js` read it, `undefined` where the variable is unset; the host validates it where the inner child mounts and a caller that passes none runs the merged arm.
 * `surfaceKit` is `{ foldSurface, projections }`, the surface fold of `@deepseek-ai/dsh-session-store` and the message projections of the current session format, which `dsh/src/index.js` imports and injects: the watcher table's drivers take each session's surface facts through them (`createSurfaceFacts`), so a frame may carry only the facts of the surface, and a surface the fold cannot read leaves the session's view unknown; the table's compositions take the same kit for the views of a log prefix (`surfaceAt` of `composeWatcher`). A caller that passes none, a test host that mounts no feature, states no surface fact: every view is known and holds what the calls left.
 * `surfaceTrace` (SW_SURFACE_TRACE_V1, temporary) is true when the process was started with the probe's switch on (`dsh/src/index.js` reads it once); the table then writes the lines of `surface-trace.js`.
 * `symbols` is a symbol port every watcher takes the structure model of a file from, or absent: a port that loads the grammar a file's point needs when the point needs it (`load` and `loaded`) makes an entry whose frame waits for one apply once the load has ended. Absent, no watcher has a port, so every file is valued as one with no tree, and no entry waits.
 * A file whose tree the port cannot give when a watcher values or selects it, its grammar not loaded or failing to load or its extraction throwing, is valued and selected as a file with no tree, and each time is one stderr line of the session (`writeDiagnostic`); the entry goes on.
 * `grammars` is the DSH symbol grammars (`createSymbolGrammars` of `symbol-grammars.js`) and takes the place of `symbols`: the port every watcher takes the structure model of a file from is the one it answers, synchronous and without a wait, which supports a format only while the optional grammar bundle that carries it stands validated, and the host mounts each group's provider injection on `ctx` and gives the owner's switch of the bundles to the channel's `grammar/status` and `grammar/set` over the `pluginManager` service, read at each call. A caller that passes none has neither.
 * No handler or disposer throws into the host: a failure is a watcher's diagnostic or a stderr line.
 *
 * @returns {{ table: ReturnType<typeof createWatcherTable> }}
 */
export function applyHost(ctx, { storePath, turnNotesRoot, defineTool, skillsDir, commandKit, queryKit, innerKit, surfaceKit, readSettings, carrierInstallTarget, symbols, grammars, pruneArmValue, surfaceTrace }) {
  const store = initStore(storePath);
  // Registered right after the store opens, so a disposal after a later throw in `apply` still closes it.
  ctx.effect(() => () => {
    try { table.disposeAll(); } catch (error) { writeDiagnostic(null, handlerFailed(error)); }
    try { closeStoreGlobal(); } catch (error) { writeDiagnostic(null, handlerFailed(error)); }
  });

  // The retention a route's profile declares, read from the Settings service for the Harness's own adapter.
  let readSettingsRetention = () => null;
  // A mounted opt-in pi-ai entry that serves (`pi-ai-integration.js`) answers from the configuration it read at startup, none of its routes' profiles being in Settings, and is read at each use so a remount or an unmount is followed. An entry that reports a failure holds no retention, and the Settings service answers as it does with no entry: the original adapter serves the routes when its row is still on.
  const readCacheRetention = (route) => {
    const piAi = ctx.get(PI_AI_SERVICE);
    return piAi?.failure === null ? piAi.cacheRetention(route) : readSettingsRetention(route);
  };
  // `readSession` reads its service's own state, so it is called on the service and never passed bare.
  const readSession = sessionId => ctx.sessionQuery.readSession(sessionId);
  // Read a session log and fold the page's projection over that same snapshot. The mode and monitor use this without a held projection; the current settlement uses it even for a held session.
  // Any other failure of the read or of the fold propagates. It makes no watcher, no session and no record, and keeps nothing: each call reads again.
  // The reader of the Attribution Records the watchers fixed, for the cold readers of the recall judge: the quote and the settlements.
  const attributionOf = sessionId => attributionReaderOf(store)(sessionId);
  const readStored = async (definition, sessionId) => {
    let snapshot;
    try {
      snapshot = await readSession(sessionId);
    } catch (error) {
      if (error?.code === SESSION_NOT_FOUND) return undefined;
      throw error;
    }
    const { session, inheritedEventCount, events } = snapshot;
    return { state: events.reduce((state, event) => definition.apply(state, event), definition.init(session, inheritedEventCount)), events };
  };
  // The one effective value of the calibration (`calibrationEnabled`), for its listener, both scoring tools and the wallet's follow of a restamped budget.
  const bucketScoreEnabled = () => calibrationEnabled(readSettings?.());
  // Async, so a synchronous throw from the service is a rejection the warm-up settles rather than a throw on the feed path (test/dsh.host.lifecycle.test.js `throws synchronously leaves the entry live`).
  const modelNames = createModelNames({ resolve: async (provider, id) => ctx.llm.resolveModelInfo(provider, id) });
  const workingTree = nodeWorkingTree();
  // The session mode's access, published by the inner child once its projection is registered and withdrawn with the child; the channel and the table's frames read it at each use.
  let modeAccess = null;
  // The mode the child's projection answers, the one authority of whether a session's inner mode is on; a host without the child has no mode to read. The table's budget and the calibration's interval both read it, each at its own use.
  const innerModeOn = sessionId => modeAccess?.read(sessionId)?.mode === 'on';
  const table = createWatcherTable({
    readSession,
    modelNames,
    surfaceKit,
    surfaceTrace, // SW_SURFACE_TRACE_V1
    onWalletReminders: innerKit === undefined ? undefined : (sessionId) => {
      // Append to the original Session after publication. DSH rejects both reentry and writes to detached sessions.
      queueMicrotask(() => guarded(sessionId, () => recordReminders(sessionId)));
    },
    innerModeOn,
    // The calibration clock's own reading, on either side of each inner seal.
    sealReading: clockReadingOf,
    cacheTtlFor: route => cacheTtlForRetention(readCacheRetention(route)),
    // Whether a handoff is delivered, as the Store holds it, for the handoff view's readiness: none for a token the Store has no row of.
    deliveredOf: token => getStore().handoffDelivered(token),
    // A host that passes neither `symbols` nor `grammars` has no port, so every file is valued as one with no tree and no entry waits.
    compose: ({ sessionId, cwd, cacheTtl, onSurface, syncTo, surfaceBefore }) => composeWatcher({
      sessionId, cwd, cacheTtl, syncTo, surfaceBefore, store: getStore(), turnNotesRoot, readSession, workingTree, symbols: grammars?.port ?? symbols, surfaceKit, onSurface,
      onDiagnostic: diagnostic => writeDiagnostic(sessionId, diagnostic), persistResourceScores: true,
      readWalletCadence: readSettings === undefined ? undefined : () => readSettings().reminderCadence,
      // The ledger is the one the table advances under this id; the switch is read at each restamp, and a debt taken stays when it turns off.
      onBudgetRestamp: restamp => { if (bucketScoreEnabled()) followRestampedBudget(sessionId, restamp); },
    }),
  });
  // The optional grammar bundles stand as their providers appear and leave; the port the watchers value through answers for what stands at each call.
  grammars?.mount(ctx);
  // The one resolution of a session the table has not observed, for the RPC channel and the tools: it ensures the listing's record for `sessionId`, whose id is only in its header, and answers the record or null; `signal` aborts the listing, and a throw from the listing or the ensure propagates.
  const resolvePersisted = async (sessionId, signal) => {
    const record = (await ctx.sessionQuery.listSessions(signal)).find(each => each.header.id === sessionId) ?? null;
    if (record !== null) table.ensure({ id: record.header.id, header: record.header });
    return record;
  };
  // What the opt-in pi-ai entry's wrapped payload hook reports, filed under the scope of the summary request whose stream is being iterated, and the owner's saved Responses breakpoint switch it asks at each request; the entry reads each service at each use, and the seal takes the scopes.
  const carrierEvidence = createCarrierEvidence();
  ctx.provide(CARRIER_EVIDENCE_SERVICE, carrierEvidence.service);
  ctx.provide(CARRIER_SETTINGS_SERVICE, { responsesBreakpoint: () => readSettings?.().carrierResponsesBreakpoint === true });
  ctx.provide(CARRIER_PREFIX_SERVICE, { carrierPrefix: () => carrierPrefixOf(CARRIER_TABLE) });
  const hub = createSignalHub();
  table.onChange(sessionId => hub.publish(sessionId));
  // The one production entry of the host's auxiliary calls and the monitor that records them as they go: the seal's summary requests and the calibration's request go through it, and a call added later does too, recorded whatever its caller.
  const monitor = innerKit === undefined ? null : createInnerMonitor({ appendPluginRecord: innerKit.appendPluginRecord, publish: hub.publish });
  const sessionCall = innerKit === undefined ? null : createSessionCall({ llm: ctx.llm, kit: innerKit, monitor, carrier: carrierEvidence, readSession });
  // The shared policy's auxiliary-call port over that entry, which the gate and the calibration ask through; the seal's summary reads the entry's native answer and stays on it.
  const auxCall = innerKit === undefined ? null : createAuxCall({ sessionCall, eventFacts: sessionId => table.eventFacts(sessionId), kit: innerKit });
  // It reads the epoch model after `next()`, so a boundary a listener inside it writes has cleared it by then.
  ctx.on('agent/pre-step', createEpochModelName({
    awaitsEpochModel: (sessionId) => {
      const entry = table.get(sessionId);
      return entry.state === 'live' && entry.watcher.getEpochModel() === null;
    },
    warm: pairs => modelNames.warm(pairs),
  }));
  // The calibration stands apart from the inner mode: it reads the watcher the step finds ready and waits for no bootstrap, so it needs the stream values alone, which `innerKit` holds whether or not the mode's child mounts.
  // Whether the automatic handoff is on, read at each use: the user's switch with the capability the host has at that moment (`autoHandoffEnabled`). The gate reads it before it asks, the seal again once a `HANDOFF` is back and before it adds the entry, the guard of a prepared handoff before it refuses and the continuation before it loads.
  const autoHandoffOn = () => autoHandoffEnabled(readSettings?.(), dshRuntimeOf(ctx.get('workingDirectory')));
  // The calibration listener.
  const bucketScore = innerKit === undefined ? null : createBucketScore({
    enabled: bucketScoreEnabled,
    innerModeOn,
    progressOf: sessionId => table.epochProgress(sessionId),
    handoffView: session => table.handoffView(session),
    auxCall, kit: innerKit, publish: hub.publish,
  });
  if (bucketScore !== null) ctx.on('agent/pre-step', bucketScore);

  const guarded = (sessionId, body) => {
    try { body(); } catch (error) { writeDiagnostic(sessionId, handlerFailed(error)); }
  };
  // Appends the wallet reminders the table holds for a session to its log, oldest first, each as the plugin record its neutral SW Record is carried by. A refused append stays with the table for the next call and, through `guarded`, is a diagnostic.
  const recordReminders = (sessionId) => {
    const session = ctx.sessions.get(sessionId);
    if (session === undefined) return;
    table.recordReminders(sessionId, (record) => {
      innerKit.appendPluginRecord(session, WALLET_ALERT_RECORD_TYPE, walletAlertPayloadOf(record));
    });
  };

  for (const session of ctx.sessions.list()) guarded(session.id, () => table.ensure(session));
  // The instance's appearance rebuilds the table's entry for the session, and is a signal of its own: what a page read as unavailable before it, a mode's or a monitor's, is read again, whether or not the table held an entry or composing one failed.
  ctx.on('session/created', (session) => {
    guarded(session.id, () => table.appear(session));
    guarded(session.id, () => hub.publish(session.id));
  }, { global: true });
  // No `await` here: the bootstrap queue takes events in feed order.
  ctx.on('session/event', (session, event) => guarded(session.id, () => {
    table.ensure(session);
    table.feed(session.id, event);
  }));
  // The disposal settles once its entry is removed, which may be behind frames in flight, and rejects with a failed archival, the same diagnostic a throwing body writes.
  ctx.on('session/disposed', session => guarded(session.id, () => {
    table.dispose(session.id).catch(error => writeDiagnostic(session.id, handlerFailed(error)));
  }));
  // Read at each call: a deployment without a title service mounts the host all the same, and titles nothing.
  const sessionTitle = () => ctx.get('sessionTitle');
  const resolveAgentName = (agent, name, signal) => ctx.get('subagents')?.resolveName(agent, name, signal);
  for (const definition of createTools({ defineTool, table, store: getStore(), publish: hub.publish, resolvePersisted, resolveAgentName, bucketScoreEnabled })) ctx.tools.register(definition);
  // The monitor's answer of whether an event is in a session's context whole, published with the monitor's access and withdrawn with it; the event read asks it at each call and refuses nothing while it is unpublished.
  let heldOf = null;
  // The event read answers from the session query service alone, so it stands outside the watcher table and every gate the other tools wait on; a caller without `queryKit` mounts none.
  if (queryKit !== undefined) {
    ctx.tools.register(createEventReadTool({ defineTool, ctx, ...queryKit, heldInContext: (sessionId, seq) => heldOf?.(sessionId, seq) === true }));
  }
  const deliver = createHandoffDelivery({ table, store: getStore(), sessionTitle });
  const { stage, commit } = createHandoffStaging({ table, store: getStore(), sessionTitle });
  registerSkills(ctx, { skillsDir });
  // The kept text of a load, read from the shared tree and recorded as the agent's observation through the `fs` of the child that registers the command.
  const readFileThrough = fs => (agent, key, ranges, signal) => readObserved({
    fs, emit: (...args) => ctx.emit(...args), agent, tree: workingTree, key, ranges, fileBytes: ATTRIBUTION_LIMITS.fileBytes, signal,
  });
  // The held text a quote reads from the same tree, recording no observation.
  const readUnobservedThrough = fs => (_agent, key, ranges, signal) => readUnobserved({
    fs, tree: workingTree, key, ranges, fileBytes: ATTRIBUTION_LIMITS.fileBytes, signal,
  });
  // The inner seal's read of a session's state, the DSH adapter of the carrier's state items: the cut and, for each item, a read of its value, none for an item whose source the host does not hold (an unregistered unit, a service that is not provided).
  // The todo list and subagent catalog share one snapshot and its cut. A failed snapshot can contain older values; fail the whole read so the seal reports it and omits the state block.
  const stateOf = ({ sessionProjections, agents }) => (session) => {
    const snapshot = sessionProjections.snapshot(session, ['todos', 'subagentCatalog']);
    if (Object.hasOwn(snapshot, 'error')) throw snapshot.error;
    const { asOfSeq, values } = snapshot;
    const projected = (key, valueOf = value => value) => (Object.hasOwn(values, key) ? () => valueOf(values[key]) : undefined);
    const jobs = ctx.get('jobs');
    const subagents = ctx.get('subagents');
    return {
      asOfSeq,
      items: {
        subagents: projected('subagentCatalog', catalog => catalog.flatMap(({ id, label, mode }) => {
          const agent = mode === 'continuable' ? agents.get(id) : undefined;
          if (agent?.status !== 'running') return [];
          const name = subagents?.namesOf(agent).self ?? id;
          return [name === id ? { id, label } : { id, label, name }];
        })),
        jobs: jobs === undefined ? undefined : () => jobs.list(session.id)
          .filter(({ status }) => status === 'running' || status === 'stopping')
          .map(({ id, label }) => ({ id, label })),
        todos: projected('todos'),
      },
    };
  };
  // Git state reads the Session's directory asynchronously. Without the working directory service there is no Git state; a directory that cannot be read rejects.
  const gitStateOf = async (session, signal) => {
    const workingDirectory = ctx.get('workingDirectory');
    return workingDirectory === undefined ? null : readGitState({ cwd: workingDirectory.get(session), signal });
  };
  // The C ratio a session's live watcher reads, its model policy's default and a saved override included; null while the session has no live watcher.
  const ratioOf = (sessionId) => {
    const entry = table.get(sessionId);
    return entry.state === 'live' ? entry.watcher.getStatus().cRatio : null;
  };
  // The calibrated pair of the epoch model of a session's live watcher, the model every model-dependent value of the epoch resolves from; null while the session has no live watcher.
  const ctpOf = (sessionId) => {
    const entry = table.get(sessionId);
    return entry.state === 'live' ? modelPolicyFor(entry.watcher.getEpochModel() ?? '').ctp : null;
  };
  // The formal tier a session's live watcher scores each file at now, a file it does not list at `defaultTierOf`; null while the session has no live watcher.
  const formalTiersOf = (sessionId) => {
    const entry = table.get(sessionId);
    if (entry.state !== 'live') return null;
    const tiers = new Map(entry.watcher.scoreCandidates().map(({ key, tier }) => [key, tier]));
    return key => tiers.get(key) ?? defaultTierOf(key);
  };
  // `commands.register` is an effect of the child that reads it, so a registration leaves when any service its injection names does.
  ctx.inject(['commands', 'tokenMeter', 'workingDirectory', 'fs'], (child) => {
    child.commands.register(createContinueCommand({
      table, store: getStore(), kit: commandKit, meter: child.tokenMeter, flush: session => ctx.sessions.flush(session),
      deliver, readFile: readFileThrough(child.fs), cwdOf: session => child.workingDirectory.get(session),
    }));
  });
  ctx.inject(['commands', 'workingDirectory', 'fs', 'agents'], (child) => {
    child.commands.register(createLoadCommand({
      deliver, readFile: readFileThrough(child.fs), kit: commandKit, cwdOf: session => child.workingDirectory.get(session),
      turnBoundaryOf: session => child.agents.turnBoundaryOf(session),
    }));
  });

  // The monitor's access, published by the same child once the monitor's projection is registered, and left unpublished when that registration fails; the channel reads it at each request.
  let monitorAccess = null;
  // The mode's availability reaches every page for every session the host lists, whatever its measurement says.
  const publishListed = () => guarded(null, () => { for (const session of ctx.sessions.list()) hub.publish(session.id); });
  // With `innerKit` the inner compaction feature's one child: the mode's projection is registered and awaited before anything is published, the monitor's after the mode's wiring, and what the child publishes leaves with it.
  if (innerKit !== undefined) {
    // The section belongs to a `systemPrompt` child of its own, so its lifecycle is apart from the inner child's: once that child unmounts, `innerModeOn` is false and the text is empty. A session no live instance holds reads as off; a read that throws surfaces from the assembly.
    ctx.inject(['systemPrompt'], (child) => {
      child.systemPrompt.section({
        name: 'session-state-guidance',
        order: child.systemPrompt.getSectionOrder('TOOL_SESSION_QUERY'),
        text: ({ agent }) => (agent !== undefined && innerModeOn(agent.session.id) ? STATE_GUIDANCE : ''),
      });
    });
    ctx.inject(INNER_INJECT, async (child) => {
      const modeProjection = innerModeProjection(innerKit);
      const handle = await child.sessionProjections.register(modeProjection);
      const sessionOf = id => ctx.sessions.get(id);
      const inherit = createModeInheritance({
        sessionOf, readMode: session => handle.stateOf(session), readSettings, readSession, appendPluginRecord: innerKit.appendPluginRecord,
      });
      // The mode's and the monitor's own signal: their inputs reach the page whether or not the session's measurement is live.
      child.on('session/event', (session, event) => guarded(session.id, () => { if (isModeInput(event) || isMonitorInput(event)) hub.publish(session.id); }));
      // The serial creation awaits this listener and releases the child's first turn after it, so the record stands before it; a throw or rejection from the listener would fail the agent's creation.
      child.on('agent/created', async (payload) => {
        try { await inherit(payload); } catch (error) { writeDiagnostic(payload.agent.session.id, handlerFailed(error)); }
      });
      // The gate over a session's pending wallet reminder, which the seal's listener asks (`createInnerSeal`); the reminder is read from the table's handoff view, so the monitor's projection has no part in it.
      const gate = createHandoffGate({ enabled: autoHandoffOn, handoffView: session => table.handoffView(session), auxCall, sourceCalls: table.sourceCalls, kit: innerKit });
      // The prune arm's variable (`lib/inner-seal/prune-arm.js` says what it selects) arrives as `pruneArmValue`, which `dsh/src/index.js` reads once from the process environment, so a later export reaches no running host. A supplied value outside `PRUNE_ARM_SETTINGS`, an empty string included, is read as unset beside one `prune_arm_invalid` line per inner-child mount.
      const pruneSetting = PRUNE_ARM_SETTINGS.includes(pruneArmValue) ? pruneArmValue : undefined;
      if (pruneArmValue !== undefined && pruneSetting === undefined) {
        writeDiagnostic(null, hostDiagnostic('prune_arm_invalid', `${PRUNE_ARM_ENV}=${JSON.stringify(pruneArmValue)} is none of ${PRUNE_ARM_SETTINGS.join(', ')}; read as unset, the merged arm`));
      }
      // Prepended, so the seal runs ahead of every other pre-step listener, a stock compaction's included, and they read the sealed surface.
      child.on('agent/pre-step', createInnerSeal({
        readMode: session => handle.stateOf(session),
        handoffView: session => table.handoffView(session),
        eventFacts: sessionId => table.eventFacts(sessionId),
        readSession,
        surfaceView: sessionId => table.surfaceView(sessionId),
        readFile: readFileThrough(child.fs),
        readUnobserved: readUnobservedThrough(child.fs),
        // The selector of the handoff tiers uses the current symbol port the watchers value through when it is requested, at the quote and at the commit, and writes the diagnostics of a tree the port cannot give under the session being quoted or sealed.
        selectLinesFor: sessionId => selectedLinesFor({ workingTree, symbols: grammars?.port ?? symbols, onDiagnostic: diagnostic => writeDiagnostic(sessionId, diagnostic) }),
        readState: stateOf(child),
        readGit: gitStateOf,
        cRatio: ratioOf,
        ctpOf,
        formalTiersOf,
        attributionOf,
        readSettings,
        attachments: child.attachments, meter: child.tokenMeter, kit: innerKit, sessionCall, gate, autoHandoffEnabled: autoHandoffOn,
        recordReminders: sessionId => guarded(sessionId, () => recordReminders(sessionId)),
        autoEntryText: () => autoEntryText({ skillsDir }), pruneSetting,
      }), { prepend: true });
      // The continuation of a ready handoff over the command kit's DSH values, which a caller that mounts neither command omits with it.
      // It runs at the stop point of the turn that reaches it, not necessarily the one that prepared the handoff, so the clear lands ahead of the next step's native admission and the context producers that dedupe against the surface read the cleared one. The load reads the session's working directory after the handoff is staged and before its delivery is recorded, so the service is taken here, ahead of the load: a host that holds none at the stop point begins no continuation, and the turn closes as it would.
      if (commandKit !== undefined) {
        child.on('agent/turn-stopping', async (payload) => {
          // The service the load reads is the one present at the stop point; with none the switch is off and nothing reads it.
          const directory = ctx.get('workingDirectory');
          await createAutoContinuation({
            handoffView: session => table.handoffView(session), enabled: autoHandoffOn, stage, commit, readFile: readFileThrough(child.fs), kit: commandKit, meter: child.tokenMeter,
            cwdOf: session => directory.get(session),
          })(payload);
        });
        child.on('tools/pre-execute', createPreparedHandoffGuard({
          handoffView: session => table.handoffView(session),
          active: autoHandoffOn,
        }));
      }
      // A native `read` of lines the session's context holds word for word is answered with an error after it has run, and the block is recorded as the result stands.
      const readGuard = createReadGuard({
        readMode: session => handle.stateOf(session),
        surfaceView: sessionId => table.surfaceView(sessionId),
        eventFacts: sessionId => table.eventFacts(sessionId),
        workingTree,
        fsOf: () => child.fs,
        appendPluginRecord: innerKit.appendPluginRecord,
      });
      child.on('tools/post-execute', readGuard.postExecute);
      child.on('tools/result', readGuard.observeResult);
      modeAccess = createModeAccess({
        sessionOf,
        readMode: session => handle.stateOf(session),
        select: createModeSelection({ agents: child.agents, appendPluginRecord: innerKit.appendPluginRecord }),
        readStored: sessionId => readStored(modeProjection, sessionId),
      });
      // The mode, the inheritance and the seal stand by now: a monitor that cannot be registered or built costs its own access alone, with one line and no retry, until the child mounts again.
      try {
        // The folded read-back of a seal's pruned lines and the overlap warning read the Attribution Record of an original success from the store when the next admitted event settles it, so the last answer of a log is not asked.
        const monitorProjection = innerMonitorProjection(innerKit, { attributionOf });
        const monitorHandle = await child.sessionProjections.register(monitorProjection);
        monitorAccess = createMonitorAccess({
          sessionOf, readMonitor: session => monitorHandle.stateOf(session), live: sessionId => monitor.live(sessionId), kit: innerKit, readSession,
          readStored: sessionId => readStored(monitorProjection, sessionId),
          // The settlements read from the store the Attribution Record of the call the recall judge asks about, as the quote does.
          attributionOf,
          // The store answers null for an id it holds no row of, so an absent handoff reads as no next task.
          nextTaskOf: handoffId => getStore().getHandoff(handoffId)?.nextTask ?? null,
          // The lineage of an id the store holds no row of is empty, so an absent handoff reads as no blocks. The page is the load's, carrier region and all.
          turnsOf: async (handoffId) => {
            const lineage = fromHandoff({ store: getStore(), handoffId });
            if (lineage.length === 0) return [];
            return newestMemberBlocks(await selectLoadPage({
              store: getStore(), lineage, dialogueSource: createDshDialogueSource({ readSession }), dialogueProjection: createDshDialogueProjection(),
            }));
          },
        });
        heldOf = (sessionId, seq) => {
          const session = sessionOf(sessionId);
          return session !== undefined && heldInContext(monitorHandle.stateOf(session), seq);
        };
      } catch (error) {
        writeDiagnostic(null, hostDiagnostic('inner_monitor_register', error));
      }
      publishListed();
      return () => {
        modeAccess = null;
        monitorAccess = null;
        heldOf = null;
        publishListed();
      };
    });
  }

  // The owner's switch of the carrier cache bundle over the services of this context, read at each call; the one instance holds the request in flight.
  const carrierCacheSwitch = createCarrierCacheSwitch(carrierCacheDepsOf(ctx, { installTarget: carrierInstallTarget }));

  // The owner's switch of the optional grammar bundles over the plugin manager read at each call; a host given no grammars has none.
  const grammarSwitch = grammars === undefined ? null : createGrammarSwitch({ groups: grammars.groups, manager: () => ctx.get('pluginManager'), grammars });

  // The cause the mounted pi-ai entry gives for serving no route, and nothing of what the entry holds beyond it; null while none is mounted.
  const piAiFailure = () => {
    const failure = ctx.get(PI_AI_SERVICE)?.failure;
    return failure == null ? null : { cause: failure.cause };
  };

  // rc.1's `rpc.handle` reads `owner.webServer` through Connection's own fiber, which does not inject it, so under the Loader's sibling composition the read throws and the channel and the route after it go missing; the own `webServer` that `extend` puts on the child wins over that lookup (`DSH-RPC-HANDLE-ROOT-READ`).
  // `rpc.handle` and `fetch.register` are effects of the context that reads them, so the channel and the route leave with this child, and the streams it served close with it.
  ctx.inject(['connection', 'webServer'], (child) => {
    child.extend({ webServer: child.webServer }).connection.rpc.handle('/session-watcher', createRpcHandler({
      table, store: getStore(), workingTree, publish: hub.publish, resolvePersisted, innerMode: () => modeAccess, innerMonitor: () => monitorAccess, piAiFailure,
      carrierCache: () => carrierCacheSwitch, grammarSwitch: () => grammarSwitch,
    }));
    child.connection.fetch.register(hub.route());
    child.effect(() => () => hub.closeAll());
  });
  // A service read on an unloaded child throws, and inside a frame that throw would fail the watcher, so the child's disposer restores the default.
  ctx.inject(['settings'], (child) => {
    child.effect(() => {
      readSettingsRetention = (route) => {
        const provider = ctx.llm.listConfigurableProviders().find(entry => entry.provider === route);
        if (provider === undefined) return null;
        let profile = child.settings.describe().find(entry => entry.ns === provider.settingsNs)?.value;
        for (const key of provider.settingsPath) profile = profile?.[key];
        return profile?.cacheRetention ?? null;
      };
      return () => { readSettingsRetention = () => null; };
    });
  });

  return { table };
}
