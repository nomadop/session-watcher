#!/usr/bin/env node
// owner.js — the process the Claude Code Mod opens to measure its session:
// `node owner.js --session <id> [--auto-handoff] [--bucket-score-calibration] [--reminder-cadence <label>] [--continue auto|none]`, the user's two
// switches, the label of their reminder cadence (`lib/harness/claude-code/reminder-cadence.js`) and what the host can do
// (`lib/auto-handoff/capability.js`), fixed for the life of the Mod that starts it; `--continue` absent is `none`. It holds the
// Store, the Session Table through `session-binding.js` and the dashboard's HTTP, and answers the Mod over stdin and stdout
// (`owner-rpc.js`). It pushes `hello` once it serves, and publishes no discovery file.
//
// Methods: `bind` switches to the session `params.sessionId` and answers `{ ok: true, old_session_id, new_session_id }`, or
// `{ ok: true, noop: true }` for the bound one. Any other request whose `params.sessionId` is not the bound session answers
// `{ state: 'unknown' }` and does nothing.
// - `guard` `{ toolName, checkpoint }` answers `guardOf` (`lib/auto-handoff/ready.js`) of the handoff view at the checkpoint: whether the call
//   of `toolName`, SW's own tools named as the log names them, is refused. It allows every call while the automatic handoff is off, one that
//   revises the prepared handoff, and every call whose checkpoint is not reached.
// - `tool` `{ name, input, checkpoint }` runs one of the model's tools over the bound session and answers `{ result }`, the text the tool's
//   reply is, or `{ deny }`, the text of its failure. An `input` the tool's declaration (`lib/model-tool-inputs.js`) refuses is denied with the
//   validator's message before anything is read or written. `prepare_handoff` alone reads the checkpoint: its handoff is cut by the view there,
//   and one that is not reached is refused with `checkpoint_unavailable` and nothing stored.
// - `step` `{ turnId, checkpoint, stopped, appended, answer }` is one request of a turn step, which is a chain of them: the request that
//   reports neither `appended` nor `answer` opens the step, each later one reports what the Mod did with the instruction answered last, and the
//   owner keeps the step between them with the opening of the session it was opened over, under `turnId`, so a session left takes its steps with
//   it; a request of the step that fails drops it. `stopped` says the Mod has seen the user's Stop,
//   after which the step writes no verdict and no score, gives no entry and asks nothing. The catch-ups of one request share one wait of
//   `CHECKPOINT_WAIT_MS`. The instructions, in the order a step gives them:
//   - `{ do: 'record', records }`: append each SW Record; report `appended`, one `{ uuid }`, `{ deny }` or `{ error }` for each, in order.
//     The wallet reminders first; then, after the gate's question, its verdict. A reminder is handed out once, and a `{ deny }` alone puts it
//     back to be handed out again. A record appended is written once the handoff view holds the SW Record of its `uuid`, so one the view does
//     not hold is not acted on.
//   - `{ do: 'ask', purpose, tail }`: make the auxiliary call of `purpose`, the gate's or the calibration's, with `tail` as its last message;
//     report `answer`, `{ kind: 'answered', text }`, `{ kind: 'failed', reason, cancelled }` or `{ kind: 'skipped', reason }`. A gate answered
//     where the view cannot be read writes no verdict and aborts nothing, its reminder owed. The calibration's attempt is spent once its `ask`
//     is given: one the Mod abandons is not asked again.
//   - `{ do: 'entry', text }`: append the auto handoff's entry; report `appended`. A `{ deny }` is offered once more, at the next step.
//   - `{ do: 'abort', failure, cancelled }`: the gate failed, so end the turn, unless `cancelled` says it is ending already.
//   - `{ do: 'done' }`: the step is over, a step whose opening checkpoint cannot be read, or whose session has been switched away, included.
// - `stop` `{ checkpoint }` answers `{ token }`, the ready handoff (`readyOf`) to continue at this stop point, `{}` where there is none or the
//   automatic handoff is off.
// - `recheck` `{ token, checkpoint }` answers `{ ready }`, whether `token` still names the ready handoff.
// - `continuable` answers `continuableOf` over the session's latest prepared handoff, `{ token }` or `{ refusal }`, for `/sw-continue`: no
//   switch and no entry is asked for.
// - `handoffs` answers `{ items }`, `listHandoffCandidates` of the bound session: the rows a bare `/sw-load` lists. It reads the Store alone.
// - `stage` `{ token, manual }` answers the handoff `token` names, to load into this session, with
//   nothing recorded: `{ token, revision, payload, batch, followup, rules }`, the model's payload as text, the kept files read into blocks
//   (`batchOf`) and the follow-up's data and rules (`followupTextOf`). `manual` is `{ turnOpen }` for a `/sw-load`, which refuses a session
//   that has worked and has the rules present the state; without it the rules resume the task. A load that cannot be made answers
//   `{ failed: { reason } }`.
// - `commit` `{ token, revision }` records the delivery of the staged handoff to this session: `{ committed: true }` or `{ failed: { reason } }`.
// A `checkpoint` names the `tool_use_id`s of the previous step's tool uses, absent or empty where none. It is a lower bound, not a point of
// history: the owner merges the Source to the end of the file before it checks that their results have arrived (`advanceTo` of `server.js`).
// `stop`, `recheck`, `continuable`, `stage` and `commit` answer `{ state: 'unknown' }`, having written nothing, where the Source cannot be read
// on to their checkpoint, the empty one for the last three. `stage` and `commit` answer all the same where no transcript of the session has ever
// been found, such a session having done no work, and unknown where the session is switched, or a switch runs, when their wait ends.
//
// It pushes `{ push: 'statusLine', sessionId, reading }`, what the status line of the bound session is drawn from (`statusReading` of
// `server.js`), when the reading differs from the last it pushed of this binding: the first of each binding, and the first after each `bind` that succeeds, a noop included, is
// pushed whatever it reads.
//
// One owner at a time holds a session (`lib/owner-lock.js`): the lock of the session is taken before its watcher is opened, and a switch
// takes the new session's lock before it leaves the old one and gives the old one up after. The end of the pipe, SIGTERM and SIGINT run one
// synchronous shutdown, which archives the open segment and writes the Rate Lamp while the locks are held. An owner that cannot go on
// writes the Rate Lamp and archives nothing: the next owner reads the segment from the transcript.
//
// Static imports stay the built-ins and the codec: an older Node is refused before anything reaches `node:sqlite`.

import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';
import { parseArgs } from 'node:util';
import { OWNER_EXIT, encodeLine, createLineReader } from './lib/harness/claude-code/owner-rpc.js';

const say = line => process.stderr.write(`[session-watcher] ${line}\n`);

// How often the status line is compared with the last pushed.
const STATUS_LINE_MS = 1000;

async function main() {
  const [major, minor] = process.versions.node.split('.').map(Number);
  if (major < 22 || (major === 22 && minor < 16)) {
    say(`requires Node >=22.16.0 (node:sqlite), not ${process.versions.node}`);
    process.exit(OWNER_EXIT.UNSUPPORTED_NODE);
  }
  const { values } = parseArgs({
    options: {
      session: { type: 'string' }, 'auto-handoff': { type: 'boolean' }, 'bucket-score-calibration': { type: 'boolean' }, continue: { type: 'string' },
      'reminder-cadence': { type: 'string' },
    },
  });
  const sessionId = values.session;
  const settings = { autoHandoff: values['auto-handoff'] === true, bucketScoreCalibration: values['bucket-score-calibration'] === true };

  // What the shutdown ends, filled in as the owner comes up.
  const locks = new Map();
  let storeOpen = null;
  let serving = null;
  let statusTimer = null;
  let closed = false;

  const attempt = (label, step) => {
    try { step(); } catch (error) { if (process.env.SW_DEBUG) say(`${label}: ${error?.message ?? error}`); }
  };

  // One idempotent, synchronous shutdown. The locks go last, so nothing is written for a session this process no longer holds.
  function close({ finalize }) {
    if (closed) return;
    closed = true;
    clearInterval(statusTimer);
    if (serving !== null) {
      const { handle, binding } = serving;
      handle.stopTimers();
      for (const client of handle.sseClients) attempt('sse', () => client.end());
      handle.sseClients.clear();
      if (finalize) attempt('finalize', () => binding.disposeAll());
    }
    if (storeOpen !== null) {
      attempt('flush', storeOpen.flushAll);
      attempt('store', storeOpen.closeStoreGlobal);
    }
    for (const lock of locks.values()) lock.release();
  }

  function end(code, { finalize = true } = {}) {
    close({ finalize });
    process.exit(code);
  }

  const fatal = (what, error) => {
    say(`fatal: ${what} — ${error?.message ?? error}`);
    end(OWNER_EXIT.FATAL, { finalize: false });
  };

  process.on('SIGTERM', () => end(0));
  process.on('SIGINT', () => end(0));
  process.on('exit', () => close({ finalize: false }));
  // The pipe's end is the owner's: no grace period.
  process.stdin.on('end', () => end(0));
  process.stdout.on('error', () => {});

  // Requests are read from the start and answered once the owner serves. A caller matches an answer by its `id`, not by its place: `bind`s run
  // one at a time, and a request read after a `bind` that waits may be answered first.
  let serve;
  const served = new Promise((resolve) => { serve = resolve; });
  const read = createLineReader((request) => { served.then(answer => answer(request)); });
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', read);

  const { createServer, createOwnerBinding, createDiagnosticsOutlet, nodeWorkingTree, PORT_DIR } = await import('./server.js');
  const { initStore, closeStoreGlobal, getStore } = await import('./lib/store.js');
  const { flushAll, followRestampedBudget } = await import('./lib/rate-lamp-manager.js');
  const { acquireOwnerLock } = await import('./lib/owner-lock.js');
  const { resolveClaudeCodeCacheTtl } = await import('./lib/harness/claude-code/cache-ttl.js');
  const { CHECKPOINT_WAIT_MS } = await import('./lib/constants.js');
  const { symbolPort } = await import('./lib/symbol-outline.js');
  const { ownToolNameOf } = await import('./lib/harness/claude-code/markers.js');
  const { walletCadenceOfLabel } = await import('./lib/harness/claude-code/reminder-cadence.js');
  const { autoHandoffEnabled, CONTINUE } = await import('./lib/auto-handoff/capability.js');
  const { guardOf, readyOf, revisesPreparedHandoff } = await import('./lib/auto-handoff/ready.js');
  const {
    calibrationAttempted, calibrationBatchOf, calibrationDue, calibrationEnabled, calibrationSettle, clockReadingOf, scoringToolRefusal,
  } = await import('./lib/auto-handoff/calibration.js');
  const { gateDue, gateOutcomeOf } = await import('./lib/auto-handoff/gate.js');
  const { phaseOf } = await import('./lib/auto-handoff/phase.js');
  const { continuableOf } = await import('./lib/auto-handoff/delivery.js');
  const { entryTextOf } = await import('./lib/auto-handoff/entry-text.js');
  const {
    batchOf, discoveryRefusalOf, fileReadsOf, followupTextOf, freshRefusalOf, modelPayloadOf,
  } = await import('./lib/auto-handoff/load-plan.js');
  const { BUCKET_SCORE_PURPOSE, GATE_PURPOSE } = await import('./lib/inner-seal/call-record.js');
  const { keptFileOf } = await import('./lib/kept-file.js');
  const { readTreeWindows } = await import('./lib/working-tree-text.js');
  const { ATTRIBUTION_LIMITS } = await import('./lib/constants.js');
  const { quoted } = await import('./lib/loaded-lead.js');
  const { withPayloadRecovery } = await import('./lib/turn-tool-recovery.js');
  const { HANDOFF_SKILL } = await import('./lib/resource-key.js');
  const { bucketSummaryText, scoreBatchOf, scoreCandidatesText, statusDigest } = await import('./lib/wire.js');
  const { unknownPrepareParameters, unknownPrepareReply } = await import('./lib/handoff.js');
  const { realPathOf } = await import('./lib/real-path.js');
  const { z } = await import('zod');
  const { modelToolInputs } = await import('./lib/model-tool-inputs.js');

  const runtime = { continue: values.continue ?? CONTINUE.NONE };
  const recordDiagnostics = createDiagnosticsOutlet();
  const stateDir = process.env.SW_STATE_DIR || PORT_DIR;

  // The lock of one session, held until `releaseLock`; a holder that never ends ends this owner.
  async function acquireLock(id) {
    const lock = await acquireOwnerLock(stateDir, id);
    if (lock === null) {
      say(`session ${id} is held by another owner`);
      end(OWNER_EXIT.LOCK_TIMEOUT);
    }
    locks.set(id, lock);
  }

  function releaseLock(id) {
    locks.get(id)?.release();
    locks.delete(id);
  }

  let binding;
  let handle;
  try {
    await acquireLock(sessionId);
    initStore();
    storeOpen = { flushAll, closeStoreGlobal };
    const cacheTtl = resolveClaudeCodeCacheTtl();
    const cwd = process.cwd();
    const owned = createOwnerBinding({
      cwd, stateDir, store: getStore(), cacheTtl, symbols: symbolPort, recordDiagnostics, handoffs: true,
      readWalletCadence: () => walletCadenceOfLabel(values['reminder-cadence']),
      // The switch is read at each restamp, so the budget follows one while the calibration is on.
      onBudgetRestamp: (id, restamp) => { if (calibrationEnabled(settings)) followRestampedBudget(id, restamp); },
    });
    binding = owned.binding;
    handle = createServer({
      binding,
      sessionId,
      sourceLocator: binding.locate(sessionId),
      projectRoot: cwd,
      projectId: owned.projectId,
      stateDir,
      cacheTtl,
      recordDiagnostics,
      entryRoutes: false,
      onOwnerFatal: error => fatal('owner failed', error),
    });
    serving = { handle, binding };
    await handle.started;
    await new Promise((resolve, reject) => {
      handle.server.once('error', reject);
      handle.server.listen(0, '127.0.0.1', resolve);
    });
  } catch (error) {
    fatal('owner startup failed', error);
  }
  handle.startPolling();

  // The model's tools over the bound session, each taking an input its declaration has accepted and answering the text of its reply as the MCP
  // tools of `index.js` write it; what a tool throws is the call's failure.
  // A file is written from this process's working directory, the project root the watcher measures under, or from `~/`.
  const inputs = modelToolInputs(z);
  const places = { cwd: process.cwd(), home: homedir() };
  const json = JSON.stringify;
  const assertScoringAvailable = () => {
    const refusal = scoringToolRefusal(calibrationEnabled(settings));
    if (refusal !== null) throw new Error(refusal);
  };
  const tools = {
    watcher_status() {
      const status = handle.status();
      const url = `http://127.0.0.1:${handle.server.address().port}`;
      return json({ running: true, url, sessionId: binding.current().sessionId, reading: statusDigest(status), cacheTtl: status.cacheTtl });
    },
    get_bucket_summary() {
      const body = handle.buckets();
      return bucketSummaryText(body, body.session_id, places);
    },
    get_score_candidates() {
      assertScoringAvailable();
      const body = handle.scoreCandidates();
      return body.error ? json(body) : scoreCandidatesText(body.candidates, places);
    },
    apply_scores({ scores, others }) {
      assertScoringAvailable();
      const choices = handle.scoreCandidates();
      if (choices.error) return json(choices);
      const { batch, refusal } = scoreBatchOf(scores, others, { listed: choices.candidates, held: choices.held }, places, realPathOf);
      const body = handle.applyScores(batch);
      if (body.error === 'invalid_scores') return json(refusal(body.rejected));
      return json(body.error ? body : { changed: body.changed });
    },
    async prepare_handoff(input, checkpoint) {
      const unknown = unknownPrepareParameters(input);
      if (unknown) return json(unknownPrepareReply(unknown));
      // The watcher of the session the call was made in: a switch during the catch-up leaves the checkpoint unreached, so it writes nothing.
      const { watcher } = binding.current();
      const reached = await handle.advanceTo(checkpoint) !== null;
      const { summary, next_task: nextTask, load_token: loadToken, keywords } = input;
      // The checkpoint is always stated: a handoff prepared without one skips the pause (`SessionWatcher._cutAt`).
      return json(await watcher.prepareHandoff({
        summary, nextTask, loadToken, keywords, checkpoint: reached ? checkpoint : null,
      }));
    },
    get_turn_skeleton: async () => json(await handle.turnService.getTurnSkeleton()),
    submit_turn_notes: async input => json(await handle.turnService.submitTurnNotes(input)),
    history_notes: input => handle.turnReadService.historyNotes(input),
    history_grep: input => handle.turnReadService.historyGrep(input),
    history_locate: input => handle.turnReadService.historyLocate(input),
    history_topics: input => handle.turnReadService.historyTopics(input),
    lineage_headlines: async input => json(await handle.turnReadService.lineageHeadlines(input)),
  };

  async function guard({ toolName, checkpoint = [] }) {
    const name = ownToolNameOf(toolName);
    if (!autoHandoffEnabled(settings, runtime) || revisesPreparedHandoff(name)) return { allow: true };
    const view = await handle.advanceTo(checkpoint);
    return view === null ? { allow: true } : guardOf(view, name);
  }

  // ── The turn step ──
  // The calibration's clock of each watcher, and the epoch (`epochAnchor`) of each whose entry the host refused at its first offer.
  const clocks = new WeakMap();
  const refusedEntries = new WeakMap();
  // The steps open over each opening of the binding (`binding.current()`), by `turnId`. A step holds its watcher, and with it the session's log:
  // held by the opening alone, it goes with a session switched away, a step never reported again included.
  const steps = new WeakMap();
  const diagnose = (code, message) => recordDiagnostics([{ scope: 'owner', code, message }]);
  const outcomeAt = (request, index) => request.appended?.[index] ?? {};
  // The view read on to `request`'s checkpoint and to the SW Records of the uuids `records`, within the request's one wait.
  const viewFor = (request, records) => handle.advanceTo(request.checkpoint, records, request.deadline);

  // `AUTO.md` lies with the plugin's `sw-handoff` skill, at the plugin root: this file's directory, or the one above it for the bundle in `dist/`.
  const here = dirname(fileURLToPath(import.meta.url));
  const entryText = () => {
    const directory = [here, dirname(here)].map(root => join(root, 'skills', HANDOFF_SKILL)).find(path => existsSync(join(path, 'AUTO.md')));
    return entryTextOf({ directory, body: readFileSync(join(directory, 'AUTO.md'), 'utf8') });
  };

  const judgedAt = async (request, records) => {
    const view = await viewFor(request, records);
    return view !== null && phaseOf(view).phase === 'judged';
  };

  // The write of the tiers a calibration's answer states, in the Context Epoch it was asked in; anything else writes nothing.
  async function scoreAnswered(watcher, { candidates, anchor }, request) {
    const { answer } = request;
    if (answer.kind === 'skipped') return;
    if (answer.kind !== 'answered') return diagnose('bucket_score', `failed: ${answer.reason}`);
    const settled = calibrationSettle(anchor, answer.text);
    if (settled.kind === 'unscored') return;
    if (settled.kind === 'invalid') return diagnose('bucket_score', 'invalid reply');
    if (request.stopped) return;
    if (await viewFor(request) === null) return diagnose('bucket_score', 'the session cannot be read');
    const batch = calibrationBatchOf(settled.reply, { candidates, held: watcher.scoreCandidates(), cwd: places.cwd });
    const { stale, rejected } = handle.applyCalibration(batch, settled.anchor);
    if (stale) diagnose('bucket_score', 'the context epoch has ended');
    else if (rejected.length > 0) diagnose('bucket_score', `refused whole: ${rejected.map(({ code }) => code).join(', ')}`);
  }

  // One step, its instructions yielded and each resumed with the request that reports it: the reminders, the gate, the entry, the calibration.
  // Each read of the view is taken on the Source read on to the latest request's checkpoint, and used with no `await` behind it.
  async function* stepRun(opening) {
    const { watcher } = binding.current();
    const gated = autoHandoffEnabled(settings, runtime);
    let request = opening;
    if (await viewFor(request) === null) return undefined;

    const records = [];
    binding.recordReminders(record => records.push(record));
    // The uuids of the records appended, which the gate waits to read back.
    const appended = [];
    if (records.length > 0) {
      request = yield { do: 'record', records };
      const refused = [];
      records.forEach((record, index) => {
        const { uuid, deny, error } = outcomeAt(request, index);
        if (uuid !== undefined) { appended.push(uuid); return; }
        if (deny !== undefined) refused.push(record);
        diagnose('wallet_alert_unrecorded', deny ?? error);
      });
      binding.returnReminders(refused);
    }

    let first = false;
    if (gated && !request.stopped) {
      const written = await viewFor(request, appended);
      if (written === null && appended.length > 0) diagnose('wallet_alert_unrecorded', 'the record is not read back');
      const due = gateDue(written, true);
      if (due !== null) {
        request = yield { do: 'ask', purpose: GATE_PURPOSE, tail: due.tail };
        const view = await viewFor(request);
        // An answer with no view to settle it over says nothing of the reminder.
        const unsettled = view === null && request.answer.kind === 'answered';
        if (unsettled) diagnose('gate_unsettled', 'the session cannot be read');
        const outcome = unsettled ? { kind: 'skip' } : gateOutcomeOf(() => view, due.alert, request.answer);
        if (outcome.kind === 'abort') return { do: 'abort', failure: outcome.failure, cancelled: outcome.cancelled || request.stopped === true };
        if (outcome.kind === 'verdict' && !request.stopped) {
          request = yield { do: 'record', records: [outcome.record] };
          const { uuid, deny, error } = outcomeAt(request, 0);
          if (uuid === undefined) return { do: 'abort', failure: deny ?? error, cancelled: request.stopped === true };
          first = !request.stopped && await judgedAt(request, [uuid]);
          // A HANDOFF verdict this step gives no entry for has none offered later either: nothing was refused.
          if (outcome.decision === 'HANDOFF' && !first) diagnose('auto_entry_unsent', request.stopped ? 'stopped' : 'the verdict is not read back');
        }
      }
    }

    // The entry is offered by the step that wrote the verdict and read it back, and once more where that offer was refused. A verdict with no
    // entry and no refusal behind it reads as one whose entry is in flight.
    const again = !first && !request.stopped && refusedEntries.get(watcher) === watcher.epochAnchor() && await judgedAt(request);
    if (first || again) {
      const anchor = watcher.epochAnchor();
      refusedEntries.delete(watcher);
      request = yield { do: 'entry', text: entryText() };
      const { deny, error } = outcomeAt(request, 0);
      if (deny !== undefined && first) refusedEntries.set(watcher, anchor);
      else if (deny !== undefined) diagnose('auto_entry_refused', deny);
      else if (error !== undefined) diagnose('auto_entry_unconfirmed', error);
    }

    if (request.stopped || !calibrationEnabled(settings)) return undefined;
    const view = await viewFor(request);
    if (view === null) return undefined;
    // A request past the last call reads the progress with no sample.
    const { segment: epoch, measuredCalls: calls } = watcher.readRateLampFrame(Number.MAX_SAFE_INTEGER).progress;
    const reading = () => clockReadingOf(watcher);
    const { clock, due } = calibrationDue(clocks.get(watcher), view, {
      epoch, calls, seals: [], innerMode: false, cwd: places.cwd, anchor: watcher.epochAnchor(), reading, candidates: () => watcher.scoreChoices().listed,
    });
    clocks.set(watcher, clock);
    if (due === null) return undefined;
    if (due.tail !== null) {
      request = yield { do: 'ask', purpose: BUCKET_SCORE_PURPOSE, tail: due.tail };
      await scoreAnswered(watcher, due, request);
    }
    // An epoch that began while the attempt was out has its own clock.
    const latest = clocks.get(watcher);
    if (latest.epoch === epoch) clocks.set(watcher, calibrationAttempted(latest, reading));
    return undefined;
  }

  // A step is resumed only over the session it was opened over: one whose session has been switched away is done.
  async function step(params) {
    const request = { checkpoint: [], ...params, deadline: performance.now() + CHECKPOINT_WAIT_MS };
    const { turnId } = request;
    const bound = binding.current();
    if (!steps.has(bound)) steps.set(bound, new Map());
    const open = steps.get(bound);
    if (request.appended === undefined && request.answer === undefined) open.set(turnId, stepRun(request));
    const run = open.get(turnId);
    if (run === undefined) return { do: 'done' };
    try {
      const { value = { do: 'done' }, done } = await run.next(request);
      if (done && open.get(turnId) === run) open.delete(turnId);
      return value;
    } catch (error) {
      if (open.get(turnId) === run) open.delete(turnId);
      throw error;
    }
  }

  // ── The stop points and the delivery ──
  // The bound session read on to the end of its Source for a step of a delivery, `{ watcher, view }`: the watcher bound before the wait, and
  // `view` null where no transcript of the session has ever been found. Null where the Source cannot be read, or a switch has run or runs since.
  async function readBound() {
    const bound = binding.current();
    const view = await handle.advanceTo([]);
    if (binding.switching() || binding.current() !== bound) return null;
    // Claude Code creates the transcript with the first row it writes out, and holds an appended note in memory until then, so a session none
    // has ever been found for has done no work.
    if (view === null && bound.driver.sourceLocator !== null) return null;
    return { watcher: bound.watcher, view };
  }

  async function stop({ checkpoint = [] }) {
    if (!autoHandoffEnabled(settings, runtime)) return {};
    const view = await handle.advanceTo(checkpoint);
    if (view === null) return { state: 'unknown' };
    const ready = readyOf(view);
    return ready === null ? {} : { token: ready.token };
  }

  async function recheck({ token, checkpoint = [] }) {
    const view = await handle.advanceTo(checkpoint);
    return view === null ? { state: 'unknown' } : { ready: readyOf(view)?.token === token };
  }

  async function continuable() {
    if (await handle.advanceTo([]) === null) return { state: 'unknown' };
    const { sessionId: id, watcher } = binding.current();
    const handoff = getStore().loadHandoffBySession(id);
    return continuableOf(handoff, handoff === null ? null : watcher.getStatus().segment);
  }

  function handoffs() {
    return { items: binding.current().watcher.listHandoffCandidates() };
  }

  async function stage({ token, manual }) {
    const read = await readBound();
    if (read === null) return { state: 'unknown' };
    const { watcher, view } = read;
    // A manual load goes into a session that has done no work (ADR 0033): its view holds no assistant's observation.
    const notFresh = manual === undefined ? null : freshRefusalOf({
      turnOpen: manual.turnOpen === true, turnsBegun: view?.observations.some(({ provenance }) => provenance === 'assistant') === true,
    });
    if (notFresh !== null) return { failed: { reason: notFresh } };
    const staged = watcher.stageHandoff({ loadToken: String(token) });
    const refusal = discoveryRefusalOf(staged, token);
    if (refusal !== null) return { failed: { reason: refusal } };
    const payload = withPayloadRecovery(await handle.loadedPayload(staged));
    const { skipped: results, windowsByFile } = fileReadsOf(payload, path => keptFileOf(path, places.cwd, payload.project_dir));
    for (const [file, ranges] of windowsByFile) {
      // The batch states what the read answered, not the file text the windows were cut from.
      const { text: _text, ...read } = readTreeWindows(nodeWorkingTree(), file, ranges, { fileBytes: ATTRIBUTION_LIMITS.fileBytes });
      results.push({ path: file, displayPath: file, ranges, read });
    }
    const { batch, followup } = batchOf(payload, results);
    return {
      token: payload.load_token,
      revision: payload.revision,
      payload: JSON.stringify(modelPayloadOf(payload)),
      batch: { blocks: batch.blocks.map(({ key, text }) => ({ key, text })), reads: batch.reads },
      followup,
      rules: followupTextOf(followup, { resume: manual === undefined, quote: quoted }),
    };
  }

  // The delivery goes to the bound session, read to the end of its Source first: a session that was read once and cannot be read now takes none.
  async function commit({ token, revision }) {
    const read = await readBound();
    if (read === null) return { state: 'unknown' };
    const refusal = discoveryRefusalOf(read.watcher.commitHandoff({ loadToken: String(token), revision }), token);
    return refusal === null ? { committed: true } : { failed: { reason: refusal } };
  }

  const methods = { guard, step, stop, recheck, continuable, handoffs, stage, commit };

  // The binding and the serialized reading of the last push.
  let pushed = { bound: null, text: '' };

  async function replyTo({ method, params }) {
    if (method !== 'bind' && params?.sessionId !== binding.current().sessionId) return { result: { state: 'unknown' } };
    if (method === 'bind') {
      const result = await binding.bind(params.sessionId, { acquire: acquireLock, release: releaseLock });
      // The Mod cleared the line it drew when it sent the `bind`.
      if (result.ok) pushed = { bound: null, text: '' };
      return { result };
    }
    if (Object.hasOwn(methods, method)) return { result: await methods[method](params) };
    if (method === 'tool') {
      const name = ownToolNameOf(params.name);
      if (!Object.hasOwn(tools, name)) return { error: { code: 'unknown_method', message: `unknown tool: ${name}` } };
      const input = inputs[name].safeParse(params.input ?? {});
      if (!input.success) return { result: { deny: input.error.message } };
      try {
        return { result: { result: await tools[name](input.data, params.checkpoint ?? []) } };
      } catch (error) {
        return { result: { deny: error?.message ?? String(error) } };
      }
    }
    return { error: { code: 'unknown_method', message: `unknown method: ${method}` } };
  }

  const write = message => process.stdout.write(encodeLine(message));
  write({ push: 'hello', boot: randomUUID(), pid: process.pid, port: handle.server.address().port, sessionId });

  // Nothing is pushed while a switch runs, the bound session being the one it leaves.
  statusTimer = setInterval(() => attempt('status line', () => {
    if (binding.switching()) return;
    const bound = binding.current();
    const reading = handle.statusReading();
    const text = JSON.stringify(reading);
    if (pushed.bound === bound && pushed.text === text) return;
    pushed = { bound, text };
    write({ push: 'statusLine', sessionId: bound.sessionId, reading });
  }), STATUS_LINE_MS);
  serve(async (request) => {
    let reply;
    try { reply = await replyTo(request); }
    // A switch that fails is reported to the owner-fatal sink, which runs after this answer is written.
    catch (error) { reply = { error: { code: 'internal', message: error?.message ?? String(error) } }; }
    write({ id: request.id, ...reply });
  });
}

const selfPath = realpathSync(fileURLToPath(import.meta.url));
const argvPath = (() => { try { return realpathSync(process.argv[1]); } catch { return ''; } })();
if (selfPath === argvPath) await main();
