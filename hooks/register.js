// hooks/register.js — the Claude Code Mod. At `session.start` it opens its owner (`owner.js`), a process that measures the session, and speaks
// to it over the child's pipes (`owner-rpc.js`). The view of the session and the state of the policies are the owner's, none the Mod's.
//
// One instance serves one load of the module: a new one comes where the host loads the module anew, whatever caused it, and the host ends the
// old one's child. The new instance opens an owner that reads the settings from its start arguments and the session from its log.
//
// A request yields `{ state: 'unknown' }` until the owner's `hello`. One unanswered past its deadline, or not sent, yields unknown alone: it is
// not sent again, a late answer finds no request, and the pipe stays in use. An owner that is not started, its exit, a failed read of its output
// and a session that a switch cannot read retire the pipe for the life of the instance: every request yields unknown, nothing is sent again, and
// whatever acts on a reading does not act. The status line then draws a notice of it, chosen by the exit code where the owner exited with one of
// `OWNER_EXIT`.
//
// The owner's session is switched at one place, to the id `$.session.id()` reads once a `session.load` has returned or rejected, a `skip`
// apart: a load this Mod runs itself switches when the call returns, anyone else's (`/clear`, an in-process `/resume`, another Mod's) in the
// `session.load` hook, and the host may run that hook for the Mod's own load too. The opening of the owner and the switches run one after
// another, each reading the session after the one before has used its reading: a switch that arrives while the owner is being opened is sent
// once the pipe is open, and a reading answered late does not undo a later switch. Where `$.session.id()`, read again once the `bind` is
// answered, is not the id a load answered, or cannot be read, the outcome of the switch is unknown to that load's caller. While the pipe is in
// use, the status line is the owner's reading of the session it was last started with or switched to, cached, and drawn by
// `lib/statusline-bar.js` in the palette of the user's theme, or with no colour under `NO_COLOR`, with `AUTO_HANDOFF_OFF_MARK` at the end of
// the first line while the user's switch of the automatic handoff is off.
//
// The model's tools are registered at `session.start`, and a call of one is run by the owner. Each call of the main loop's model, of any tool,
// is guarded: the owner says whether it is refused, and a call it cannot say of passes. The Mod records the ids of those calls, and at each
// `turn.step` and `turn.complete` of the main loop the ids recorded since the one before become the step checkpoint a `guard` and a `tool`
// request carry, the last one standing where none were recorded. A switch of the owner's session empties it.
//
// At each `turn.step` of the main loop, before its model request, the Mod runs the owner's `step` with that checkpoint, carrying out each
// instruction and reporting what came of it. The owner's order is: the wallet reminders' records appended, read back by the owner while the
// automatic handoff is on; the gate's fork; the verdict's record appended; the entry note appended; the calibration's fork. All of it comes
// before the request: a row appended after the request of a step that calls tools has no child and is off the chain of the log that is read.
// The Mod appends, forks and aborts nothing once it sees the turn stopping, and reports it with `stopped`. After a user's Stop the host rejects
// `$.process.send` from that step's dispatch: that report does not reach the owner, whose step is not resumed. A request with no answer ends
// the step's exchange, its effect unknown: the owner may have carried it out, so nothing is sent again.
//
// One delivery of a handoff is in flight at a time. What comes due meanwhile is taken once it has ended and its lines are written: the commands
// in the order typed, ahead of a stop point. A user's Esc or Ctrl+C cancels a `command.run`, so `/sw-load <token>` and `/sw-continue` ask
// nothing of the owner there: each sets a zero-delay timer that delivers, whatever the session reads. No key cancels that callback, an `idle` or a
// `turn.complete`.
// - The stop point: a turn of the main loop that answered registers itself at its `turn.complete`, with the session read before `next`. It is
//   delivered while the session reads idle, from that `turn.complete`, the `idle` or the delivery before it, and dropped where the session is
//   another by then; a turn begun before its switch takes it. The owner chooses the ready handoff (`stop`) and confirms it (`recheck`), and
//   `continueAtStop` switches into it: `stage`, `session.load` of the payload's note, the owner's `bind`, `commit` to the session loaded, the
//   kept reads appended, the prompt that resumes.
// - `/sw-continue` delivers the same way into the latest handoff of the session (`continuable`), confirmed by asking it again, whatever the
//   automatic handoff's switch.
// - `/sw-load <token>` loads into the session it was typed in, with no switch and no turn started: `stage`, the payload's note and the kept
//   reads appended, `commit`. A turn begun since the command, seen before the payload's append, takes nothing.
// Every request of a delivery names the session it delivers to, so the owner answers one of a session left since as unknown. Each outcome is
// written to the transcript, in a line the model does not read.
//
// A bare `/sw-load` loads nothing: within its `command.run` it asks the owner for the project's handoffs (`handoffs`) and draws them above the
// prompt. The keyboard stays at the prompt, and the list takes keys where its last draw showed it: the arrows move in it, Enter puts
// `/sw-load <token>` of the current handoff in the prompt for the user to submit, Esc closes it, and any other key closes it and goes on. A
// list not drawn yet, or one the band cannot show, takes none: any key closes it and goes on. One the band cannot show stays open meanwhile.
//
// The host loads the module only if its static scan can follow `$`: written `$.noun.event(...)` where it is called, or passed by name to a
// function declared at the top of this module. The bundle runs in the host's plugin environment and imports no Node built-in.

import { CONTINUE, autoHandoffEnabled } from '../lib/auto-handoff/capability.js';
import { CONTINUE_REFUSAL_TEXT, continueAtStop } from '../lib/auto-handoff/delivery.js';
import { LOAD_COMMAND_DESCRIPTION, NOT_FRESH, loadRuleOf, loadedSummaryOf } from '../lib/auto-handoff/load-plan.js';
import { CHECKPOINT_WAIT_MS, HANDOFF_TASK_PREVIEW_CHARS } from '../lib/constants.js';
import { ccRuntimeOf } from '../lib/harness/claude-code/capability.js';
import { MARK_DATA, loadReadNotesOf, ownToolFullNameOf } from '../lib/harness/claude-code/markers.js';
import { OWNER_EXIT, createLineReader, encodeLine } from '../lib/harness/claude-code/owner-rpc.js';
import { loadedLead } from '../lib/loaded-lead.js';
import { lightThemeOf, statusLineRuns } from '../lib/statusline-bar.js';
import {
  APPLY_SCORES_WORDS, BUCKET_SUMMARY_WORDS, HISTORY_GREP_WORDS, HISTORY_LOCATE_WORDS, HISTORY_NOTES_WORDS, HISTORY_TOPICS_WORDS,
  LINEAGE_HEADLINES_WORDS, PREPARE_HANDOFF_WORDS, SCORE_CANDIDATES_WORDS, SUBMIT_TURN_NOTES_WORDS, TURN_SKELETON_WORDS, WATCHER_STATUS_WORDS,
} from '../lib/model-tool-words.js';
import { TOOL_INPUT_SCHEMAS } from './tool-schemas.js';

const UNKNOWN = Object.freeze({ state: 'unknown' });

// What a `step` request reports of an append the Mod did not make: not a `deny`, which says the host refused one.
const NOT_APPENDED = Object.freeze({ error: 'not appended: the turn is stopping' });

// The model's tools and the words of each.
const TOOL_WORDS = {
  watcher_status: WATCHER_STATUS_WORDS,
  get_bucket_summary: BUCKET_SUMMARY_WORDS,
  get_score_candidates: SCORE_CANDIDATES_WORDS,
  apply_scores: APPLY_SCORES_WORDS,
  prepare_handoff: PREPARE_HANDOFF_WORDS,
  get_turn_skeleton: TURN_SKELETON_WORDS,
  submit_turn_notes: SUBMIT_TURN_NOTES_WORDS,
  history_notes: HISTORY_NOTES_WORDS,
  history_grep: HISTORY_GREP_WORDS,
  history_locate: HISTORY_LOCATE_WORDS,
  history_topics: HISTORY_TOPICS_WORDS,
  lineage_headlines: LINEAGE_HEADLINES_WORDS,
};

/** What the model is told when a call of its tool gets no answer from the owner and the pipe is not retired: a later call may be answered. */
export const OWNER_UNREADY_DENIAL = 'Session Watcher is not ready. Try this call again later.';

// What ends the first drawn line while the user's switch of the automatic handoff is off.
export const AUTO_HANDOFF_OFF_MARK = '[auto handoff off]';

// What the status line draws once the pipe is retired, and what a call of the model's tool that gets no answer is then told.
export const PIPE_STOPPED_NOTICE = 'Session Watcher stopped. Restart Claude Code to bring it back.';
export const UNSUPPORTED_NODE_NOTICE = 'Session Watcher needs Node 22.16 or later.';
export const LOCK_TIMEOUT_NOTICE = 'Session Watcher is off here: this session is open in another Claude Code.';
const NOTICE_OF_EXIT = { [OWNER_EXIT.UNSUPPORTED_NODE]: UNSUPPORTED_NODE_NOTICE, [OWNER_EXIT.LOCK_TIMEOUT]: LOCK_TIMEOUT_NOTICE };

// The transcript line for a turn a failed gate has ended: the host's abort gives no reason.
export const GATE_FAILED_NOTICE = 'Session Watcher ended this turn: the automatic handoff check failed. Send a message to try again, or turn off Automatic handoff in the plugin settings.';

// The delivery's copy. A notice is one line of the transcript the model does not read; `token` names the handoff.
export const CONTINUE_COMMAND_DESCRIPTION = 'Start a new session and resume from the last handoff';

/** Where a handoff that may already be in a session is loaded from (ADR 0033): never this one again. */
export const RELOAD_GUIDANCE = token => `To load it, run /sw-load ${token} in another new session.`;

export const CONTINUED_NOTICE = token => `Session Watcher continued from handoff ${token} in a new session.`;
export const DECLINED_NOTICE = token => `Session Watcher could not switch to a new session for handoff ${token}; nothing changed. ${RELOAD_GUIDANCE(token)}`;
export const PARTIAL_NOTICE = token => `Session Watcher did not finish switching to a new session; handoff ${token} may be only partly loaded. ${RELOAD_GUIDANCE(token)}`;
export const BIND_FAILED_NOTICE = token => `Session Watcher lost track of the new session, so it did not finish loading handoff ${token}. ${RELOAD_GUIDANCE(token)}`;
export const COMMIT_FAILED_NOTICE = token => `Session Watcher could not confirm the delivery of handoff ${token}, so it did not continue. ${RELOAD_GUIDANCE(token)}`;
export const FOLLOWUP_FAILED_NOTICE = token => `Session Watcher loaded handoff ${token} but could not send the message to continue. Send a message to continue.`;
export const KEPT_READ_FAILED_NOTICE = (token, paths) => `Session Watcher could not add ${paths.join(', ')} from handoff ${token}. Ask Claude to read what is missing.`;
export const LOAD_FAILED_NOTICE = (token, reason) => `Session Watcher did not load handoff ${token}: ${reason}`;

// What `/sw-continue` is told where it switches nothing, besides the refusals of `CONTINUE_REFUSAL_TEXT`.
export const CONTINUE_RETRY_NOTICE = 'Session Watcher could not check the handoff just now. Run /sw-continue again.';
export const CONTINUE_UNSUPPORTED_NOTICE = '/sw-continue needs an interactive Claude Code terminal.';

// What `/sw-load` is told, besides the owner's own refusals.
export const LOADED_NOTICE = (token, counts) => `${loadedSummaryOf(token, counts)} Send a message to continue.`;
export const LOAD_RETRY_NOTICE = 'Session Watcher could not load the handoff just now. Run /sw-load again.';
export const LOAD_REFUSED_NOTICE = reason => `Session Watcher did not load the handoff: ${reason}. Run /sw-load again.`;
export const LOAD_PARTIAL_NOTICE = token => `Handoff ${token} may be only partly loaded here. ${RELOAD_GUIDANCE(token)}`;
export const NOT_DELIVERED_NOTICE = (token, reason) => `Handoff ${token} is loaded here but was not recorded as delivered (${reason}). ${RELOAD_GUIDANCE(token)}`;
export const DELIVERY_UNKNOWN_NOTICE = token => `Handoff ${token} is loaded here, but Session Watcher cannot tell whether the delivery was recorded. ${RELOAD_GUIDANCE(token)}`;

// What a bare `/sw-load` draws, and what it is told where there is nothing to list or no room to draw it.
export const PICKER_HEADING = 'Choose a handoff to load. Enter puts its /sw-load command in the prompt; Esc closes this list.';
export const PICKER_UNDELIVERED = 'Undelivered';
export const PICKER_DELIVERED = 'Delivered';
export const PICKER_POSITION = (at, total) => `${at} of ${total}`;
export const PICKER_HIDDEN_NOTICE = 'The handoff list has no room above the prompt. Close the survey there, or press Ctrl+X Ctrl+A to expand that area, then run /sw-load again.';
export const NO_HANDOFFS_NOTICE = 'No handoffs available for this project.';

/** What the model reads of where a load's content is, ahead of the payload and of the rules: `files` where kept files are loaded with it. */
export const LOAD_PLACE_TEXT = (token, files) => `${loadedLead(token)} ${files
  ? 'Session Watcher\'s notes in this conversation carry the handoff\'s payload and the kept files, one note per file, each the file\'s current text.'
  : 'Session Watcher\'s note in this conversation carries the handoff\'s payload.'} ${loadRuleOf(files)}`;

// A wait for the owner's answer is the asking hook's own time, which the host bounds (`HookBudget`), so each deadline is under that bound.
// A `tool.run` hook on a tool of this plugin has none: it is the tool's body. Past its deadline a request is unknown to its caller, though the
// owner may still carry it out.
/** How long a request waits for its answer: the owner's one wait at a checkpoint (`CHECKPOINT_WAIT_MS`), and its reads and work on top. */
export const REQUEST_DEADLINE_MS = CHECKPOINT_WAIT_MS + 4500;
/** A `bind` may wait for the new session's lock, up to the owner's `OWNER_LOCK_WAIT_MS`, before it reads the session. */
export const BIND_DEADLINE_MS = 8000;
/** A `stage` reads the history of the handoff and the files it keeps. */
export const STAGE_DEADLINE_MS = 8000;
/** A `tool` request runs a model tool, a read of the whole history among them. */
export const TOOL_DEADLINE_MS = 120_000;
const DEADLINES = { bind: BIND_DEADLINE_MS, stage: STAGE_DEADLINE_MS, tool: TOOL_DEADLINE_MS };

// The state of this instance.
let mod;

// The step checkpoint of one session: `ids`, the calls recorded since the last turn boundary, and `checkpoint`, those in force.
const stepOf = () => ({ ids: [], checkpoint: [] });

const instanceOf = options => ({
  options,
  runtime: { continue: CONTINUE.NONE },
  // The owner's pipe: `token` once the child is open, `ready` from its `hello` until the pipe is retired, which gives it its `notice`.
  token: null,
  ready: false,
  notice: null,
  pending: new Map(),
  lastId: 0,
  // The opening of the owner and the switches of its session, one after another; it never rejects.
  chain: Promise.resolve(),
  // The session the owner was last started with or switched to, and the outcome of that switch, unknown until a child is open.
  sessionId: null,
  switched: Promise.resolve(UNKNOWN),
  // The reading the owner last pushed of `sessionId`, and the look of the terminal the status line draws it in.
  reading: null,
  look: { light: false, color: true },
  // The list a bare `/sw-load` has open, `{ items, at, shown }` with `at` the index of the current handoff and `shown` whether its last draw
  // showed it, null before the first, or null.
  list: null,
  // Replaced at a switch, so a call that began before one records its id where nothing reads it.
  step: stepOf(),
  // The `step` exchange of the main loop's latest `turn.step`.
  exchange: null,
  // How many turns of the main loop have begun, and whether the session reads idle.
  turns: 0,
  idle: false,
  // What is due: the commands, each from its timer on, ahead of the stop point of the latest turn. `delivering` while one is in flight.
  commands: [],
  stop: null,
  delivering: false,
});

function clearStatusLine($, state) {
  if (state.reading === null) return;
  state.reading = null;
  $.ui.invalidate('ui.render');
}

// No answer can come any more, or the session is not known: the pipe is not used again. The first failure gives the notice.
function retire($, state, reason, notice = PIPE_STOPPED_NOTICE) {
  if (state.notice !== null) return;
  state.notice = notice;
  state.ready = false;
  for (const answer of [...state.pending.values()]) answer(UNKNOWN);
  state.reading = null;
  $.ui.invalidate('ui.render');
  $.ui.log(`owner pipe retired: ${reason}`, { to: 'debug' });
}

function take($, state, message) {
  if (state.notice !== null) return;
  if (message.push === 'hello') {
    state.ready = true;
  } else if (message.push === 'statusLine') {
    if (message.sessionId !== state.sessionId) return;
    state.reading = message.reading;
    $.ui.invalidate('ui.render');
    void readLook($, state);
  } else {
    state.pending.get(message.id)?.(message.error === undefined ? message.result : { ...UNKNOWN, error: message.error });
  }
}

// The child's output, read for its life, past a retirement too, so the owner is never held on a full pipe.
async function readOwner($, state) {
  const feed = createLineReader(message => take($, state, message));
  try {
    for (;;) {
      const piece = await $.process.read({ token: state.token });
      if (piece.exit !== undefined) {
        retire($, state, `the owner exited ${piece.exit.code ?? piece.exit.signal}`, NOTICE_OF_EXIT[piece.exit.code]);
        return;
      }
      if (piece.stream === 'stderr') $.ui.log(piece.text, { to: 'debug' });
      else feed(piece.text);
    }
  } catch (error) {
    retire($, state, `read failed: ${error?.message ?? error}`);
  }
}

// The look of the terminal as it stands now: colour unless `NO_COLOR` is non-empty, the host then drawing none, and with colour the ground of
// the theme.
// A look that cannot be read leaves the one held: the colours alone are wrong then.
async function readLook($, state) {
  let look;
  try {
    const color = !(await $.env.get('NO_COLOR'));
    look = { color, light: color && lightThemeOf(await $.settings.read({ key: 'theme' }), await $.env.get('COLORFGBG')) };
  } catch (error) {
    $.ui.log(`the terminal's look is not read: ${error?.message ?? error}`, { to: 'debug' });
    return;
  }
  if (look.light === state.look.light && look.color === state.look.color) return;
  state.look = look;
  $.ui.invalidate('ui.render');
}

async function startOwner($, state) {
  try {
    state.sessionId = await $.session.id();
    const argv = ['node', `${$.plugin.root}/dist/owner.js`, '--session', state.sessionId, '--continue', state.runtime.continue];
    if (state.options?.autoHandoff === true) argv.push('--auto-handoff');
    if (state.options?.bucketScoreCalibration === true) argv.push('--bucket-score-calibration');
    if (typeof state.options?.reminderCadence === 'string') argv.push('--reminder-cadence', state.options.reminderCadence);
    await readLook($, state);
    const { token } = await $.process.open({ argv, env: await $.process.hookEnv() });
    state.token = token;
    state.switched = Promise.resolve({ ok: true, noop: true });
  } catch (error) {
    retire($, state, `the owner is not started: ${error?.message ?? error}`);
    return;
  }
  void readOwner($, state);
}

// One request that gets no answer: unknown, unless it was answered already.
function giveUp($, state, id, reason) {
  const answer = state.pending.get(id);
  if (answer === undefined) return;
  answer(UNKNOWN);
  $.ui.log(reason, { to: 'debug' });
}

function send($, state, method, params) {
  if (state.notice !== null || state.token === null) return Promise.resolve(UNKNOWN);
  state.lastId += 1;
  const id = state.lastId;
  return new Promise((resolve) => {
    const deadline = $.clock.after(DEADLINES[method] ?? REQUEST_DEADLINE_MS, () => giveUp($, state, id, `no answer to ${method} in time`));
    state.pending.set(id, (answer) => {
      deadline.cancel();
      state.pending.delete(id);
      resolve(answer);
    });
    $.process.send({ token: state.token, text: encodeLine({ id, method, params }) })
      .catch(error => giveUp($, state, id, `${method} not sent: ${error?.message ?? error}`));
  });
}

/**
 * One request to the owner, of the session `params.sessionId` or without one of that the Mod reads now: its result, or `{ state: 'unknown' }`
 * before `hello`, once the pipe is retired, unanswered past its deadline or not sent, from an owner bound to another session, where `wanted()`
 * says no once the id is read, and, with its `error`, where the owner answered one. `bind` is not sent through here.
 */
export async function request($, method, params, wanted = () => true) {
  const state = mod;
  if (!state.ready) return UNKNOWN;
  const sessionId = params.sessionId ?? await $.session.id();
  return wanted() ? send($, state, method, { ...params, sessionId }) : UNKNOWN;
}

// The session the host has bound, or null where it cannot be read.
async function readSessionId($) {
  try {
    return await $.session.id();
  } catch {
    return null;
  }
}

// The one switch of the owner's session, to the session the host has bound now, as a link of the chain: it ends once the `bind` is sent, its
// answer awaited by the callers. The `bind` is sent before `hello` too: the owner reads it once it serves.
async function switchSession($, state) {
  let sessionId;
  try {
    sessionId = await $.session.id();
  } catch (error) {
    retire($, state, `the session is not read: ${error?.message ?? error}`);
    return;
  }
  if (sessionId === state.sessionId) return;
  state.sessionId = sessionId;
  state.step = stepOf();
  clearStatusLine($, state);
  closeList($, state);
  state.switched = send($, state, 'bind', { sessionId });
}

// The switch a `session.load` calls for, and its outcome: both arrivals of one switch take it. The outcome is unknown where the session the host
// has bound once the `bind` is answered is not `answered`, the id the load answered, or is not read: the owner may not have been sent a later
// switch yet.
async function rebind($, state, answered) {
  state.chain = state.chain.then(() => switchSession($, state));
  await state.chain;
  const outcome = await state.switched;
  const bound = await readSessionId($);
  return bound === answered ? outcome : UNKNOWN;
}

// One `session.load`, and the owner switched to the session bound once it is over: a load can reject after the session has switched.
async function loadThenSwitch($, state, load) {
  let result;
  try {
    result = await load();
  } catch (error) {
    await rebind($, state);
    throw error;
  }
  if (result.skip !== undefined) return { result };
  return { result, bound: await rebind($, state, result.id) };
}

/**
 * A `session.load` of this Mod's own: `{ result, bound }`, what the host answered and the outcome of the owner's switch, `{ ok: true, … }` or
 * `{ state: 'unknown' }`, the latter too where `$.session.id()`, read again once the `bind` is answered, is not the answered id or cannot be
 * read, none for a `skip`. It rejects as the load does, the owner switched all the same where the session was.
 */
export function loadSession($, args) {
  return loadThenSwitch($, mod, () => $.session.load(args));
}

/** The effective switch of the automatic handoff, as the delivery protocol's `enabled()` reads it: off while the pipe is not `ready`. */
export function enabled() {
  return mod.ready && autoHandoffEnabled(mod.options, mod.runtime);
}

// The element the status line draws of the owner's reading. The mark goes by the setting alone, on the first line, a reminder being on the second.
function drawnReading($, state, e) {
  const { Text, Link } = $.ui.resolve(e);
  const [first, ...rest] = statusLineRuns(state.reading, state.look);
  if (state.options?.autoHandoff !== true) first.push({ text: ` ${AUTO_HANDOFF_OFF_MARK}` });
  const element = ({ text, href, ...look }) => Text({ ...look, children: href === undefined ? text : [Link({ href, children: text })] });
  return Text({ children: [first, ...rest].flatMap((runs, i) => [...(i === 0 ? [] : ['\n']), ...runs.map(element)]) });
}

// The turn boundary of the main loop: the calls recorded since the last become the checkpoint, the last one standing where there are none.
function takeCheckpoint(step) {
  if (step.ids.length === 0) return;
  step.checkpoint = step.ids;
  step.ids = [];
}

// A new exchange of the main loop's step. The one before it of the same turn is superseded: the owner keeps a step under its turn's id, so a
// report of the earlier one would be read as this one's.
function openExchange(state, turnId) {
  if (state.exchange?.turnId === turnId) state.exchange.superseded = true;
  state.exchange = { turnId, superseded: false };
  return state.exchange;
}

// The receipt of one append as the owner reads it: an append that fails, at the call too, may have been made.
async function receiptOf(append) {
  try {
    const { uuid, deny } = await append();
    return deny === undefined ? { uuid } : { deny };
  } catch (error) {
    return { error: String(error?.message ?? error) };
  }
}

// Each append writes its row's name as a literal at the call, where the host's scan reads it.
function appendRecord($, next, record) {
  if (next.signal.aborted) return NOT_APPENDED;
  return receiptOf(() => $.session.append({ message: { type: 'system', name: 'session-watcher.record', content: [], data: record } }));
}

function appendEntry($, next, text) {
  if (next.signal.aborted) return NOT_APPENDED;
  return receiptOf(() => $.session.append({
    message: { type: 'user', name: 'session-watcher.entry', content: [{ type: 'text', text }], data: MARK_DATA },
  }));
}

// The auxiliary call the owner asks for, over the main thread's last request. `cancelled` tells a call the turn's end cut from one that failed.
async function askFork($, next, prompt) {
  if (next.signal.aborted) return { kind: 'skipped', reason: 'stopped' };
  try {
    const result = await $.model.fork({ prompt });
    if (result.isAnswered) return { kind: 'answered', text: result.text };
    // No request was made, so there is nothing that failed.
    if (result.reason === 'nothing-to-fork') return { kind: 'skipped', reason: result.reason };
    return { kind: 'failed', reason: result.reason, usage: result.usage, cancelled: result.reason === 'aborted' || next.signal.aborted };
  } catch (error) {
    return { kind: 'failed', reason: String(error?.message ?? error), cancelled: next.signal.aborted };
  }
}

// The gate failed, so the turn is ended, unless it is ending already, and the user is told of the end made here. A throw would end nothing: the
// host skips a hook that fails.
async function abortTurn($, e, next, { failure, cancelled }) {
  $.ui.log(`the handoff gate failed: ${failure}`, { to: 'debug' });
  if (cancelled || next.signal.aborted) return;
  try {
    await $.turn.abort({ turnId: e.turnId });
  } catch (error) {
    $.ui.log(`the turn is not aborted: ${error?.message ?? error}`, { to: 'debug' });
    return;
  }
  $.ui.log(GATE_FAILED_NOTICE);
}

// The owner's step at one `turn.step`: a chain of requests, each reporting the instruction answered before it, until an answer ends the step or
// none comes.
async function runStep($, e, next, checkpoint, exchange) {
  let report = {};
  for (;;) {
    const answer = await request($, 'step', { turnId: e.turnId, checkpoint, stopped: next.signal.aborted, ...report }, () => !exchange.superseded);
    if (answer.do === 'record') {
      const appended = [];
      for (const record of answer.records) appended.push(await appendRecord($, next, record));
      report = { appended };
    } else if (answer.do === 'ask') {
      report = { answer: await askFork($, next, answer.tail) };
    } else if (answer.do === 'entry') {
      report = { appended: [await appendEntry($, next, answer.text)] };
    } else {
      if (answer.do === 'abort') await abortTurn($, e, next, answer);
      if (answer.error !== undefined) $.ui.log(`step failed: ${answer.error.message}`, { to: 'debug' });
      return;
    }
  }
}

// The text the owner refuses the model's call of `toolName` with, or null. The host skips a hook that throws, so a failure to ask is caught
// and logged here, and refuses nothing.
async function refusalOf($, toolName, checkpoint) {
  let failure;
  try {
    const answer = await request($, 'guard', { toolName, checkpoint });
    if (answer.allow === false) return answer.text;
    failure = answer.error?.message;
  } catch (error) {
    failure = error?.message ?? error;
  }
  if (failure !== undefined) $.ui.log(`guard of ${toolName} failed: ${failure}`, { to: 'debug' });
  return null;
}

// One call of a tool as the model's loops and the plugins raise it. The main loop's model's alone is guarded and recorded: a subagent's facts
// are not the session's, and a plugin's call has no row in the transcript for the checkpoint to reach.
async function guardCall($, state, e, next) {
  if (e.agentId !== undefined || next.origin.plugin !== 'engine') return next(e);
  const { step } = state;
  try {
    const refusal = await refusalOf($, e.tool, step.checkpoint);
    return refusal === null ? await next(e) : { deny: refusal };
  } finally {
    step.ids.push(e.tool_use_id);
  }
}

// One call of a tool of this Mod, run by the owner. The host spreads the tool's arguments beside its own keys.
async function runTool($, state, e) {
  const { tool, tool_use_id: _id, agentId: _agent, consent: _consent, requestMeta: _meta, ...input } = e;
  const answer = await request($, 'tool', { name: tool, input, checkpoint: state.step.checkpoint });
  if (answer.result !== undefined) return { result: answer.result };
  // The notice is read once the answer is in: the wait for it may have retired the pipe.
  return { deny: answer.deny ?? state.notice ?? OWNER_UNREADY_DENIAL };
}

// ── The deliveries ──

// Each append names its row as a literal at the call, where the host's scan reads it.
function appendPayload($, text) {
  return receiptOf(() => $.session.append({ message: { type: 'user', name: 'session-watcher.payload', content: [{ type: 'text', text }], data: MARK_DATA } }));
}

// The kept reads, one note each: the paths of those not confirmed appended.
async function appendKeptReads($, notes) {
  const missing = [];
  for (const { content, data } of notes) {
    const { uuid } = await receiptOf(() => $.session.append({
      message: { type: 'user', name: 'session-watcher.loadRead', content: [{ type: 'text', text: content }], data },
    }));
    if (uuid === undefined) missing.push(data.path);
  }
  return missing;
}

// The prompt that resumes: the reason it did not enter, or nothing.
async function submitFollowup($, text) {
  try {
    return (await $.prompt.submit({ text, wait: false })).drop;
  } catch (error) {
    return String(error?.message ?? error);
  }
}

const placeOf = staged => LOAD_PLACE_TEXT(staged.token, staged.batch.blocks.length > 0);

// A switch from the session `sessionId` into its handoff `token` (`continueAtStop`, the target named by the change of the context), and the
// lines of what came of it. `confirmed()` reads whether `token` is still the handoff to continue; `retry` is the line of a delivery that could
// not be checked, none where the next stop point tries it.
async function switchInto($, { sessionId, token, enabled, confirmed, retry }) {
  // The reason of a stage that was not answered, which no refusal of the owner's reads as.
  const unanswered = Symbol('unanswered');
  let ready = false;
  let rebound = UNKNOWN;
  // The line of the failure a port has found, past the outcome's own.
  let failure = null;
  let missing = [];
  let dropped;
  const outcome = await continueAtStop({
    order: 'switch-first',
    token,
    // No key cancels what a delivery runs in. Past a hook's budget the host goes on without the hook while it runs on, its `$` calls answered.
    signal: new AbortController().signal,
    enabled,
    load: async () => {
      const staged = await request($, 'stage', { token, sessionId });
      if (staged.token === undefined) return { failed: { reason: staged.failed?.reason ?? unanswered } };
      ready = await confirmed() && await readSessionId($) === sessionId;
      return {
        messages: [`${placeOf(staged)}\n\n${staged.payload}`, ...loadReadNotesOf(staged.batch)],
        tail: `${placeOf(staged)}\n\n${staged.rules}`,
        revision: staged.revision,
      };
    },
    stillReady: () => ready,
    // The payload's note alone opens the new session: `session.load` keeps no note's name or data.
    continueInto: async ({ messages: [payload] }) => {
      try {
        const { result, bound } = await loadSession($, { messages: [{ role: 'user', text: payload, toolUses: [] }] });
        if (result.skip !== undefined) return { kind: 'declined', reason: result.skip };
        rebound = bound;
        return { kind: 'continued', sessionId: result.id };
      } catch (error) {
        // A load can reject after the session has switched.
        const reason = String(error?.message ?? error);
        const now = await readSessionId($);
        if (now === sessionId) return { kind: 'declined', reason };
        return { kind: 'partial', sessionId: now, reason: now === null ? `the session is not read after: ${reason}` : reason };
      }
    },
    bound: () => {
      if (rebound.ok === true) return { bound: true };
      failure = BIND_FAILED_NOTICE(token);
      return { failed: { reason: 'the switch of the owner is unconfirmed' } };
    },
    commit: async ({ revision, sessionId: loaded }) => {
      const answer = await request($, 'commit', { token, revision, sessionId: loaded });
      if (answer.committed === true) return { committed: true };
      failure = COMMIT_FAILED_NOTICE(token);
      return { failed: { reason: answer.failed?.reason ?? 'unconfirmed' } };
    },
    followup: async (batch) => {
      missing = await appendKeptReads($, batch.slice(1, -1));
      dropped = await submitFollowup($, batch.at(-1));
    },
  });

  if (outcome.kind !== 'continued') $.ui.log(`handoff ${token} is not continued: ${outcome.kind} ${String(outcome.reason ?? '')}`, { to: 'debug' });
  if (dropped !== undefined) $.ui.log(`the prompt is not submitted: ${dropped}`, { to: 'debug' });
  const lines = {
    continued: () => {
      const failed = [
        ...(missing.length > 0 ? [KEPT_READ_FAILED_NOTICE(token, missing)] : []),
        ...(dropped !== undefined ? [FOLLOWUP_FAILED_NOTICE(token)] : []),
      ];
      return failed.length > 0 ? failed : [CONTINUED_NOTICE(token)];
    },
    declined: () => [DECLINED_NOTICE(token)],
    partial: () => [failure ?? PARTIAL_NOTICE(token)],
    failed: () => [outcome.reason === unanswered ? retry : LOAD_FAILED_NOTICE(token, outcome.reason)],
    unready: () => [retry],
    off: () => [retry],
  }[outcome.kind]();
  for (const line of lines) {
    if (line !== null) $.ui.log(line);
  }
}

// The stop point of a turn: the owner chooses the ready handoff at the turn's checkpoint and confirms it. A turn begun since, seen before the
// switch, takes it: the delivery reads as off.
async function continueStop($, state, { sessionId, checkpoint, turns }) {
  // A session switched from since the turn has no stop point to run.
  if (await readSessionId($) !== sessionId) return;
  const { token } = await request($, 'stop', { checkpoint, sessionId });
  if (token === undefined) return;
  const confirmed = async () => (await request($, 'recheck', { token, checkpoint, sessionId })).ready === true;
  await switchInto($, { sessionId, token, enabled: () => enabled() && state.turns === turns, confirmed, retry: null });
}

// `/sw-continue`: a handoff prepared by hand has no entry, so it is chosen and confirmed by `continuable`, whatever the automatic switch.
async function continueCommand($, { sessionId }) {
  const choose = () => request($, 'continuable', { sessionId });
  const { token, refusal } = await choose();
  if (refusal !== undefined) return $.ui.log(CONTINUE_REFUSAL_TEXT[refusal]);
  if (token === undefined) return $.ui.log(CONTINUE_RETRY_NOTICE);
  const confirmed = async () => (await choose()).token === token;
  return switchInto($, { sessionId, token, enabled: () => true, confirmed, retry: CONTINUE_RETRY_NOTICE });
}

// `/sw-load`: the handoff appended to the session it was typed in, then its delivery recorded to it.
async function loadCommand($, state, { sessionId, token, turns }) {
  const staged = await request($, 'stage', { token, manual: { turnOpen: state.turns !== turns }, sessionId });
  if (await readSessionId($) !== sessionId) return $.ui.log(LOAD_RETRY_NOTICE);
  // The user can submit while the owner stages, and a turn begun takes no load: no wait lies between this and the append.
  if (state.turns !== turns) return $.ui.log(NOT_FRESH);
  if (staged.failed !== undefined) return $.ui.log(staged.failed.reason);
  if (staged.token === undefined) return $.ui.log(LOAD_RETRY_NOTICE);
  const payload = await appendPayload($, `${placeOf(staged)}\n\n${staged.payload}\n\n${staged.rules}`);
  if (payload.deny !== undefined) return $.ui.log(LOAD_REFUSED_NOTICE(payload.deny));
  if (payload.uuid === undefined) return $.ui.log(LOAD_PARTIAL_NOTICE(staged.token));
  if ((await appendKeptReads($, loadReadNotesOf(staged.batch))).length > 0) return $.ui.log(LOAD_PARTIAL_NOTICE(staged.token));
  const delivery = await request($, 'commit', { token: staged.token, revision: staged.revision, sessionId });
  if (delivery.committed === true) {
    const counts = { reads: staged.batch.reads, files: staged.batch.blocks.length, skipped: staged.followup.skipped.length };
    return $.ui.log(LOADED_NOTICE(staged.token, counts));
  }
  if (delivery.failed === undefined) return $.ui.log(DELIVERY_UNKNOWN_NOTICE(staged.token));
  return $.ui.log(NOT_DELIVERED_NOTICE(staged.token, delivery.failed.reason));
}

// ── The list of a bare `/sw-load` ──

function closeList($, state) {
  if (state.list === null) return;
  state.list = null;
  $.ui.invalidate('ui.render');
}

async function browseHandoffs($, state) {
  closeList($, state);
  try {
    const { items } = await request($, 'handoffs', {});
    if (items !== undefined) {
      if (items.length === 0) return $.ui.log(NO_HANDOFFS_NOTICE);
      state.list = { items, at: 0, shown: null };
      return $.ui.invalidate('ui.render');
    }
  } catch (error) {
    $.ui.log(`the handoffs are not listed: ${error?.message ?? error}`, { to: 'debug' });
  }
  $.ui.log(LOAD_RETRY_NOTICE);
}

// One key at the prompt. The host takes no answer past 50 ms, so nothing here is waited for.
function pressKey($, state, e, next) {
  const { list } = state;
  if (list === null) return next(e);
  // A list the user does not see takes no key.
  const takes = list.shown === true && !e.ctrl && !e.meta && !e.shift;
  if (takes && (e.key === 'up' || e.key === 'down')) {
    list.at = Math.min(list.items.length - 1, Math.max(0, list.at + (e.key === 'down' ? 1 : -1)));
    $.ui.invalidate('ui.render');
    return {};
  }
  closeList($, state);
  if (takes && e.key === 'return') {
    $.prompt.fill({ text: `/sw-load ${list.items[list.at].loadToken}` })
      .catch(error => $.ui.log(`the prompt is not filled: ${error?.message ?? error}`, { to: 'debug' }));
    return {};
  }
  return takes && e.key === 'escape' ? {} : next(e);
}

// The heading in lines of at most `width` cells, broken at spaces: each row drawn is one element, so the rows of the list are counted.
function linesOfHeading(width) {
  const lines = [];
  for (const word of PICKER_HEADING.split(' ')) {
    const line = lines.at(-1);
    if (line !== undefined && line.length + 1 + word.length <= width) lines[lines.length - 1] = `${line} ${word}`;
    else lines.push(word);
  }
  return lines;
}

const groupOf = ({ deliveredAt }) => (deliveredAt === null ? PICKER_UNDELIVERED : PICKER_DELIVERED);

// One handoff's row: a single line, the host refusing a control character.
function rowOf({ loadToken, age, nextTask }) {
  const task = (nextTask ?? '').replace(/[\s\p{Cc}]+/gu, ' ').trim().slice(0, HANDOFF_TASK_PREVIEW_CHARS);
  return [loadToken, age, task].filter(Boolean).join(' · ');
}

// The rows of the list, at most `budget` of them, the current handoff's always among them. A small budget drops the heading first, then the
// position line, then the group names; the handoffs before the current one, and then those after it, take what is left.
function listRows({ items, at }, width, budget) {
  const lines = linesOfHeading(width);
  const heading = budget >= lines.length + 3 ? lines : [];
  const position = budget >= 3;
  const room = budget - heading.length - (position ? 1 : 0);
  const named = room >= 2;
  // The groups follow one another, so the ends of a range say how many names it takes.
  const cost = (from, to) => to - from + 1 + (named ? (groupOf(items[from]) === groupOf(items[to]) ? 1 : 2) : 0);
  let from = at;
  while (from > 0 && cost(from - 1, at) <= room) from -= 1;
  let to = at;
  while (to < items.length - 1 && cost(from, to + 1) <= room) to += 1;
  const rows = heading.map(text => ({ children: text }));
  for (let i = from; i <= to; i += 1) {
    if (named && (i === from || groupOf(items[i]) !== groupOf(items[i - 1]))) rows.push({ bold: true, children: groupOf(items[i]) });
    rows.push({ inverse: i === at, children: `${i === at ? '❯' : ' '} ${rowOf(items[i])}` });
  }
  if (position) rows.push({ dimColor: true, children: PICKER_POSITION(at + 1, items.length) });
  return rows;
}

function drawList($, state, e, next) {
  const { list } = state;
  if (list === null) return next(e);
  const { maxRows, bodyColumns, isCollapsed, hasSurvey } = e.props;
  // The band's own limit, and half the terminal, which outside fullscreen the band does not hold to.
  const budget = Math.min(maxRows, Math.floor((e.viewport?.rows ?? Infinity) / 2));
  const shown = !isCollapsed && !hasSurvey && budget >= 1;
  if (!shown && list.shown !== false) $.ui.log(PICKER_HIDDEN_NOTICE);
  list.shown = shown;
  // A collapsed band still takes the tree: the chord that expands it does nothing on an empty one.
  if (hasSurvey || budget < 1) return next(e);
  const { Box, Text } = $.ui.resolve(e);
  return Box({ flexDirection: 'column', children: listRows(list, bodyColumns, budget).map(row => Text({ ...row, wrap: 'truncate' })) });
}

// The deliveries due, one after another, none where one is in flight: that one takes what has come due when it ends. The stop point stays while
// the session does not read idle. No wait lies between the choice of a delivery and its taking.
async function deliver($, state) {
  if (state.delivering) return;
  state.delivering = true;
  try {
    for (;;) {
      const command = state.commands.shift();
      const due = command ?? (state.idle ? state.stop : null);
      if (due === null) return;
      if (command === undefined) state.stop = null;
      try {
        if (due.kind === 'load') await loadCommand($, state, due);
        else if (due.kind === 'continue') await continueCommand($, due);
        else await continueStop($, state, due);
      } catch (error) {
        $.ui.log(`delivery failed: ${error?.message ?? error}`, { to: 'debug' });
      }
    }
  } finally {
    state.delivering = false;
  }
}

// A command's delivery, run by a timer of its own: the dispatch of the command is one a key cancels.
function deliverSoon($, state, due) {
  $.clock.after(0, () => {
    state.commands.push(due);
    void deliver($, state);
  });
}

async function registerCommands($) {
  await $.command.register({ name: 'sw-load', description: LOAD_COMMAND_DESCRIPTION, argumentHint: '[token]', isTerminalOnly: true });
  await $.command.register({ name: 'sw-continue', description: CONTINUE_COMMAND_DESCRIPTION, isTerminalOnly: true });
}

async function registerTools($) {
  for (const [name, words] of Object.entries(TOOL_WORDS)) {
    await $.tool.register({ name, description: words.tool, inputSchema: TOOL_INPUT_SCHEMAS[name] });
  }
}

export function register(on, options) {
  const state = instanceOf(options);
  mod = state;

  on('session.start', async ($, e, next) => {
    state.runtime = ccRuntimeOf(e);
    state.chain = state.chain.then(() => startOwner($, state));
    await state.chain;
    await registerTools($);
    await registerCommands($);
    return next(e);
  });

  on('session.load', async ($, e, next) => (await loadThenSwitch($, state, () => next(e))).result);

  on('tool.call', ($, e, next) => guardCall($, state, e, next));

  on('tool.run', { tool: Object.keys(TOOL_WORDS).map(ownToolFullNameOf) }, ($, e) => runTool($, state, e));

  on('turn.step', async function* ($, e, next) {
    if (e.agentId !== undefined) return yield* next(e);
    takeCheckpoint(state.step);
    const exchange = openExchange(state, e.turnId);
    try {
      await runStep($, e, next, state.step.checkpoint, exchange);
    } catch (error) {
      $.ui.log(`step failed: ${error?.message ?? error}`, { to: 'debug' });
    }
    return yield* next(e);
  });

  on('turn.start', ($, e, next) => {
    if (e.agentId === undefined) {
      state.turns += 1;
      state.idle = false;
      state.stop = null;
    }
    return next(e);
  });

  on('turn.complete', async ($, e, next) => {
    if (e.agentId !== undefined) return next(e);
    takeCheckpoint(state.step);
    const { turns } = state;
    const { checkpoint } = state.step;
    // The stop point's session is the one the turn ran in: a switch may come while `next` is under way.
    const sessionId = e.reason === 'answer' && state.runtime.continue === CONTINUE.AUTO ? await readSessionId($) : null;
    const result = await next(e);
    if (sessionId !== null && state.turns === turns) {
      state.stop = { kind: 'stop', sessionId, checkpoint, turns };
      await deliver($, state);
    }
    return result;
  });

  on('session.state', async ($, e, next) => {
    state.idle = e.status === 'idle';
    const result = await next(e);
    if (state.idle) await deliver($, state);
    return result;
  });

  on('command.run', { command: 'sw-load' }, async ($, e) => {
    const { turns } = state;
    const token = e.args.trim();
    if (token === '') await browseHandoffs($, state);
    else deliverSoon($, state, { kind: 'load', sessionId: await $.session.id(), token, turns });
    return {};
  });

  on('ui.render', { component: 'AbovePrompt', surface: 'terminal' }, ($, e, next) => drawList($, state, e, next));

  on('ui.key', { component: 'Prompt' }, ($, e, next) => pressKey($, state, e, next));

  on('command.run', { command: 'sw-continue' }, async ($) => {
    if (state.runtime.continue !== CONTINUE.AUTO) return { text: CONTINUE_UNSUPPORTED_NOTICE, isTextDisplayOnly: true };
    deliverSoon($, state, { kind: 'continue', sessionId: await $.session.id() });
    return {};
  });

  on('ui.render', { component: 'StatusLine' }, ($, e, next) => {
    if (state.notice !== null) return next({ ...e, props: { ...e.props, text: state.notice } });
    return state.reading === null ? next(e) : drawnReading($, state, e);
  });
}
