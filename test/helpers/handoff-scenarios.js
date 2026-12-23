// test/helpers/handoff-scenarios.js — the scenario table of the automatic handoff: the executable source of its functional requirements, which the shared policy and each host's translation are tested against.
// A scenario is a sequence of neutral facts and, at each checkpoint, the decisions expected there. A fact is an observation of the log reduced to the fields the handoff policy reads (`FACT_FIELDS`), under the observation's own names, so a policy that passes over the table reads a host's view as it reads the table. A scenario pins one rule; the rule is stated in its name.
// The decisions are the shared policy's (`lib/auto-handoff/`), and each host's translation test holds its native log to the same facts and the same decisions.
import assert from 'node:assert/strict';

import { autoHandoffEnabled, CONTINUE } from '../../lib/auto-handoff/capability.js';
import { calibrationAttempted, calibrationDue, calibrationEnabled } from '../../lib/auto-handoff/calibration.js';
import { GATE_TAIL_STRICT, gateDue } from '../../lib/auto-handoff/gate.js';
import { phaseOf, pendingAlertOf } from '../../lib/auto-handoff/phase.js';
import { guardOf, readyOf } from '../../lib/auto-handoff/ready.js';
import { PREPARE_HANDOFF_TOOL, TURN_SKELETON_TOOL } from '../../lib/member-rows.js';

/** The fields of each fact a scenario states beside its `type` and `sourceOrdinal`: the observations the handoff policy reads (`lib/handoff-facts.js` and the content observations it pairs with). */
export const FACT_FIELDS = Object.freeze({
  'epoch-boundary': [],
  'input-source': ['source'],
  'sw-record': ['record'],
  'tool-use': ['toolUseId'],
  'tool-execution': ['toolUseId', 'name'],
  'tool-answer': ['toolUseId', 'callSeqs', 'succeeded'],
  'tool-result': ['toolUseId', 'content', 'isError'],
});

/** The decisions a checkpoint states: the phase of the open Context Epoch's handoff and the seq of its pause, the seq of the wallet reminder still owed a verdict, the gate's request there (`{ alertSeq, tail }` with the tail `standard` or `strict`, null where it asks nothing), the ready handoff the session owns (`{ seq, token }`) and the tools of `GUARD_TOOLS` the guard refuses. */
export const DECISION_KEYS = Object.freeze(['phase', 'pauseSeq', 'pendingAlert', 'gate', 'ready', 'guard']);

/** The tools a checkpoint's `guard` is stated over: the one tool a ready handoff leaves open and one it refuses. */
export const GUARD_TOOLS = Object.freeze([PREPARE_HANDOFF_TOOL, 'read']);

/** What a checkpoint's `calibration` may state of the end of an attempt due there: the outcomes of the `auxCall` port, each of which returns to the host, so the clock restarts from it whichever it is. */
export const PORT_OUTCOMES = Object.freeze(['answered', 'failed', 'skipped']);

/** What a checkpoint states of the user's settings and the host's runtime when it states none: the automatic handoff switched on over a host that can continue. */
export const DEFAULT_SETTINGS = Object.freeze({ autoHandoff: true });
export const DEFAULT_RUNTIME = Object.freeze({ continue: CONTINUE.AUTO });

/** The rules a checkpoint's `calibration` names as due, null for none. */
const DUE_RULES = Object.freeze(['pause', 'clock', null]);

/**
 * The calibration clock of a host driven over a scenario's checkpoints that state a `calibration`: each of `calls` the main calls the epoch stands at, `reading` the clock's reading there (`null` for none) and, where an attempt is due, `port` the outcome the call port reports it with. Every host holds one clock of its own, which `viewAt(checkpoint)` reads the handoff from; the function answers the rule due at the checkpoint, null for none.
 * The function's `clock()` answers the clock as the host holds it.
 * @param {(checkpoint: object) => object} viewAt
 */
export function calibrationRunOf(viewAt) {
  let held = null;
  const run = (checkpoint) => {
    const { calls, reading = null, port } = checkpoint.calibration;
    // The calibration follows the effective switch of the checkpoint's settings and reads no runtime: a host that cannot continue still calibrates.
    if (!calibrationEnabled(checkpoint.settings ?? DEFAULT_SETTINGS)) return null;
    const judged = calibrationDue(held, viewAt(checkpoint), {
      epoch: 0, calls, seals: [], innerMode: false, cwd: '/repo', anchor: 'epoch-0', reading: () => reading, candidates: () => [{ key: '/repo/a.js', kind: 'file', tier: 'A' }],
    });
    held = judged.clock;
    if (judged.due === null) return null;
    assert.ok(PORT_OUTCOMES.includes(port), `the outcome of the attempt due at ${checkpoint.at}`);
    held = calibrationAttempted(held, () => reading);
    return judged.due.rule;
  };
  run.clock = () => held;
  return run;
}

/**
 * The delivery reader a checkpoint's `delivered` states: the tokens of the handoffs the Store holds as delivered, none by default, or `null` for a Store that cannot answer, which every token is unknown to.
 * @param {string[]|null} [delivered]
 * @returns {(token: string) => (boolean|null)}
 */
export const deliveryOf = (delivered = []) => token => (delivered === null ? null : delivered.includes(token));

/**
 * The view of the neutral `facts` of a scenario: `nodes` the surface's seqs, a seq below `inherited` a seq of the prefix the session inherited, which is not its own, and `delivered` the tokens the Store holds as delivered (`deliveryOf`).
 * @param {object[]} facts
 * @param {number[]} nodes
 * @param {{ inherited?: number, sessionId?: string, delivered?: string[]|null }} [options]
 */
export const viewOfFacts = (facts, nodes, { inherited = 0, sessionId = 'scenario', delivered } = {}) => ({
  source: { sessionId }, observations: facts, nodes, isOwn: seq => seq >= inherited, delivered: deliveryOf(delivered),
});

/**
 * The decisions of the shared policy over `view`, in the keys of `DECISION_KEYS`; `eligible` is the host's fact of whether the step at the checkpoint may ask the gate, `settings` and `runtime` the user's settings and the host's capability there. Where the automatic handoff is not enabled (`autoHandoffEnabled`) the gate asks nothing and the guard refuses nothing, and a ready handoff stays what the log says it is.
 * @param {object} view
 * @param {{ eligible?: boolean, settings?: object, runtime?: object }} [options]
 */
export function decisionsOf(view, { eligible = true, settings = DEFAULT_SETTINGS, runtime = DEFAULT_RUNTIME } = {}) {
  const enabled = autoHandoffEnabled(settings, runtime);
  const { phase, pauseSeq } = phaseOf(view);
  const due = enabled ? gateDue(view, eligible) : null;
  return {
    phase,
    pauseSeq,
    pendingAlert: pendingAlertOf(view)?.alertSeq ?? null,
    gate: due === null ? null : { alertSeq: due.alert.alertSeq, tail: due.tail === GATE_TAIL_STRICT ? 'strict' : 'standard' },
    ready: readyOf(view),
    guard: enabled ? GUARD_TOOLS.filter(name => !guardOf(view, name).allow) : [],
  };
}

// The facts a hand-made view states, under the observations' own names.
export const inputAt = (seq, source = 'user') => ({ type: 'input-source', sourceOrdinal: seq, source });
export const alertAt = (seq, { epoch = 0, lap = 1, lamp = 'green' } = {}) => ({ type: 'sw-record', sourceOrdinal: seq, record: { name: 'wallet-alert', v: 1, data: { epoch, lap, lamp } } });
export const verdictAt = (seq, alertSeq, decision = 'CONTINUE') => ({
  type: 'sw-record', sourceOrdinal: seq, record: { name: 'call', v: 1, data: { purpose: 'handoff-gate', gateVerdict: { alertSeq, decision } } },
});
export const boundaryAt = seq => ({ type: 'epoch-boundary', sourceOrdinal: seq });
/** The assistant message at `seq` that proposes the call `toolUseId`. */
export const proposalAt = (seq, toolUseId) => ({ type: 'tool-use', sourceOrdinal: seq, toolUseId });
/**
 * The facts of one call as the native log translates it: the execution row at `callSeq`, then the result at `answerSeq` and the answer that cites the execution, which succeeded unless the result is an error.
 * @param {number} callSeq
 * @param {number} answerSeq
 * @param {string} name the tool's name
 * @param {{ toolUseId?: string, content?: string, isError?: boolean }} [options] `toolUseId` names the call by its turn, step and call id, as `1:1:call-1`
 */
export const exchangeAt = (callSeq, answerSeq, name, { toolUseId = `1:1:${name}`, content = '{}', isError = false } = {}) => [
  { type: 'tool-execution', sourceOrdinal: callSeq, toolUseId, name },
  { type: 'tool-result', sourceOrdinal: answerSeq, toolUseId, content, isError },
  { type: 'tool-answer', sourceOrdinal: answerSeq, toolUseId, callSeqs: [callSeq], succeeded: !isError },
];

/** The reply of `prepare_handoff` that holds the handoff `token` names ready. */
export const readyReply = token => JSON.stringify({ status: 'ready', load_token: token });
/** The reply of `prepare_handoff` that holds a handoff ready. */
export const READY_REPLY = readyReply('amber-falcon');
/** The reply of `prepare_handoff` that holds none ready. */
export const NOT_READY_REPLY = JSON.stringify({ status: 'error', error: 'token_not_found' });
/** The block of a kept read a load appends. */
export const KEPT_READ = '/repo/src/a.js (total lines: 1)\n1: const a = 1;';

const NONE = { phase: 'none', pauseSeq: null, gate: null, ready: null, guard: [] };
// The gate asking for the reminder at `alertSeq`, with the tail the lamp zone of the reminder takes.
const asks = (alertSeq, tail = 'standard') => ({ alertSeq, tail });
const RED = { lap: 3, lamp: 'red' };
const READY = (seq, token = 'amber-falcon') => ({ seq, token });

// One call as the native log translates it: the assistant message at `proposal` that proposes it, the execution row at `call` and the result and answer at `answer`, under the call id `id` of turn `turn`, step 1.
const callAt = (proposal, call, answer, name, { id, turn = 1, ...rest }) => {
  const toolUseId = `${turn}:1:${id}`;
  return [proposalAt(proposal, toolUseId), ...exchangeAt(call, answer, name, { toolUseId, ...rest })];
};
const skeletonAt = (proposal, call, answer, rest = {}) => callAt(proposal, call, answer, TURN_SKELETON_TOOL, { id: 'skeleton-1', content: '{"turns":[]}', ...rest });
const prepareAt = (proposal, call, answer, rest = {}) => callAt(proposal, call, answer, PREPARE_HANDOFF_TOOL, { id: 'prepare-1', content: READY_REPLY, ...rest });
// The log up to an entry: the user's ask, the reminder of epoch 0 at seq 1, the gate's HANDOFF verdict on it and the entry.
const judgedAt = () => [inputAt(0), alertAt(1, RED), verdictAt(2, 1, 'HANDOFF')];
const enteredAt = () => [...judgedAt(), inputAt(3, 'entry')];
const ENTERED = { ...NONE, phase: 'entered', pendingAlert: null };
const JUDGED = { ...NONE, phase: 'judged', pendingAlert: null };

/**
 * The scenarios. A checkpoint that states a `calibration` (`calibrationRunOf`) also states the rule the calibration is due by there. `facts` ascend by `sourceOrdinal`, the seq of the log row that states them; a checkpoint `at` is the last seq of the log it reads, `nodes` the surface's seqs at that point in model-visible order, `inherited` (none by default) the count of the log's first seqs that are a prefix the session inherited and does not own, and `eligible` (true by default) whether the step at the checkpoint may ask the gate, which the host states.
 * `delivered` (none by default) states the tokens the Store holds as delivered at the checkpoint, or `null` for a Store that cannot answer.
 * `id` names the scenario's native log in each host's translation test, and `hosts` says which hosts' tests run it (`SCENARIO_HOSTS`); each host binds the seqs to its own log.
 */
export const SCENARIOS = Object.freeze([
  {
    id: 'no-reminder',
    hosts: 'shared',
    name: 'a log with no wallet reminder owes no verdict and is in no handoff phase',
    facts: [inputAt(1)],
    checkpoints: [
      { at: 1, nodes: [1], expect: { ...NONE, pendingAlert: null } },
      { at: 3, nodes: [1, 3], expect: { ...NONE, pendingAlert: null } },
    ],
  },
  {
    id: 'new-epoch-clears',
    hosts: 'shared',
    name: 'a HANDOFF verdict does not carry across a new Context Epoch',
    facts: [inputAt(0), alertAt(1, RED), verdictAt(2, 1, 'HANDOFF'), boundaryAt(3), inputAt(3, 'injection')],
    checkpoints: [
      { at: 1, nodes: [0], expect: { ...NONE, pendingAlert: 1, gate: asks(1, 'strict') } },
      { at: 2, nodes: [0], expect: JUDGED },
      { at: 3, nodes: [3], expect: { ...NONE, pendingAlert: null } },
    ],
  },
  {
    id: 'continue-verdict',
    hosts: 'shared',
    name: 'a CONTINUE verdict settles the reminder it answers and starts no handoff',
    facts: [inputAt(0), alertAt(1, RED), verdictAt(2, 1, 'CONTINUE')],
    checkpoints: [
      { at: 1, nodes: [0], expect: { ...NONE, pendingAlert: 1, gate: asks(1, 'strict') } },
      { at: 2, nodes: [0], expect: { ...NONE, pendingAlert: null } },
    ],
  },
  {
    id: 'handoff-to-entry',
    hosts: 'shared',
    name: 'a HANDOFF verdict is judged until the entry stands on the surface after it, and then the handoff is entered',
    facts: enteredAt(),
    checkpoints: [
      { at: 2, nodes: [0], expect: JUDGED },
      { at: 3, nodes: [0, 3], expect: ENTERED },
    ],
  },
  {
    id: 'entry-not-admitted',
    hosts: 'shared',
    name: 'a HANDOFF verdict whose entry no step admitted stays judged however many steps go on without it, and is entered when the entry comes',
    facts: [...judgedAt(), inputAt(4, 'entry')],
    checkpoints: [
      { at: 2, nodes: [0], expect: JUDGED },
      { at: 3, nodes: [0, 3], expect: JUDGED },
      { at: 4, nodes: [0, 3, 4], expect: ENTERED },
    ],
  },
  {
    id: 'user-after-entry',
    hosts: 'shared',
    name: 'a user message after the entry neither ends the handoff nor the readiness of the preparation behind it',
    facts: [...enteredAt(), inputAt(4), ...prepareAt(5, 6, 7)],
    checkpoints: [
      { at: 3, nodes: [0, 3], expect: ENTERED },
      { at: 4, nodes: [0, 3, 4], expect: ENTERED },
      { at: 7, nodes: [0, 3, 4, 5, 7], expect: { ...ENTERED, ready: READY(7), guard: ['read'] } },
    ],
  },
  {
    id: 'payload-after-entry',
    hosts: 'shared',
    name: 'a load payload after the entry ends the readiness of the preparation behind it, and the handoff stays entered',
    facts: [
      ...enteredAt(), ...prepareAt(4, 5, 6),
      { type: 'tool-use', sourceOrdinal: 7, toolUseId: 'sw-load-0' },
      { type: 'tool-result', sourceOrdinal: 7, toolUseId: 'sw-load-0', content: '{}', isError: false },
      inputAt(7, 'payload'),
    ],
    checkpoints: [
      { at: 6, nodes: [0, 3, 4, 6], expect: { ...ENTERED, ready: READY(6), guard: ['read'] } },
      { at: 7, nodes: [0, 3, 4, 6, 7], expect: ENTERED },
    ],
  },
  {
    id: 'prepare-without-skeleton',
    hosts: 'shared',
    name: 'a preparation the entry preceded is ready with no skeleton fetched before it, and it is ready only when its result has come',
    facts: [...enteredAt(), ...prepareAt(4, 5, 6)],
    checkpoints: [
      { at: 5, nodes: [0, 3, 4], expect: ENTERED },
      { at: 6, nodes: [0, 3, 4, 6], expect: { ...ENTERED, ready: READY(6), guard: ['read'] } },
    ],
  },
  {
    id: 'parent-prepare-ignored',
    hosts: 'dsh',
    name: 'a preparation of the prefix a fork inherited is its parent\'s: the fork has no ready handoff until its own preparation is answered',
    facts: [...enteredAt(), ...prepareAt(4, 5, 6), ...prepareAt(7, 8, 9, { id: 'prepare-2', turn: 2 })],
    checkpoints: [
      { at: 6, nodes: [0, 3, 4, 6], inherited: 7, expect: ENTERED },
      { at: 9, nodes: [0, 3, 4, 6, 7, 9], inherited: 7, expect: { ...ENTERED, ready: READY(9), guard: ['read'] } },
    ],
  },
  {
    id: 'paused-not-ready',
    hosts: 'shared',
    name: 'a pause whose preparation after it did not come out ready is paused, with no ready handoff and no tool refused',
    facts: [...enteredAt(), ...skeletonAt(4, 5, 6), ...prepareAt(7, 8, 9, { content: NOT_READY_REPLY })],
    checkpoints: [
      { at: 6, nodes: [0, 3, 4, 6], expect: { ...NONE, phase: 'paused', pauseSeq: 5, pendingAlert: null } },
      { at: 9, nodes: [0, 3, 4, 6, 7, 9], expect: { ...NONE, phase: 'paused', pauseSeq: 5, pendingAlert: null } },
    ],
  },
  {
    id: 'ready-refuses-tools',
    hosts: 'shared',
    name: 'a pause whose preparation came out ready is ready, and the guard refuses every tool but prepare_handoff',
    facts: [...enteredAt(), ...skeletonAt(4, 5, 6), ...prepareAt(7, 8, 9)],
    checkpoints: [
      { at: 8, nodes: [0, 3, 4, 6, 7], expect: { ...NONE, phase: 'paused', pauseSeq: 5, pendingAlert: null } },
      { at: 9, nodes: [0, 3, 4, 6, 7, 9], expect: { phase: 'ready', pauseSeq: 5, pendingAlert: null, gate: null, ready: READY(9), guard: ['read'] } },
    ],
  },
  {
    id: 'ready-revised',
    hosts: 'shared',
    name: 'a revision of the prepared handoff is the ready handoff once it is answered, and the earlier one stands until then',
    facts: [...enteredAt(), ...skeletonAt(4, 5, 6), ...prepareAt(7, 8, 9), ...prepareAt(10, 11, 12, { id: 'prepare-2', turn: 2 })],
    checkpoints: [
      { at: 11, nodes: [0, 3, 4, 6, 7, 9, 10], expect: { phase: 'ready', pauseSeq: 5, pendingAlert: null, gate: null, ready: READY(9), guard: ['read'] } },
      { at: 12, nodes: [0, 3, 4, 6, 7, 9, 10, 12], expect: { phase: 'ready', pauseSeq: 5, pendingAlert: null, gate: null, ready: READY(12), guard: ['read'] } },
    ],
  },
  {
    id: 'sealed-entry-back-to-none',
    hosts: 'dsh',
    name: 'a HANDOFF whose entry a seal took off the surface is no handoff of the epoch any more',
    facts: [...enteredAt(), inputAt(5, 'injection')],
    checkpoints: [
      { at: 4, nodes: [0, 3, 4], expect: ENTERED },
      { at: 5, nodes: [5], expect: { ...NONE, pendingAlert: null } },
    ],
  },
  {
    id: 'pause-over-verdict',
    hosts: 'shared',
    name: 'a pause stands over the verdict before it and the verdict after it, and the reminder that comes during it is still owed its verdict',
    facts: [...judgedAt(), ...skeletonAt(3, 4, 5), alertAt(6, RED), verdictAt(7, 6, 'CONTINUE')],
    checkpoints: [
      { at: 2, nodes: [0], expect: JUDGED },
      { at: 5, nodes: [0, 3, 5], expect: { ...NONE, phase: 'paused', pauseSeq: 4, pendingAlert: null } },
      { at: 6, nodes: [0, 3, 5], expect: { ...NONE, phase: 'paused', pauseSeq: 4, pendingAlert: 6 } },
      { at: 7, nodes: [0, 3, 5], expect: { ...NONE, phase: 'paused', pauseSeq: 4, pendingAlert: null } },
    ],
  },
  {
    id: 'sibling-result-before-skeleton-execution',
    hosts: 'dsh',
    name: 'the pause is the row where the skeleton\'s execution began, not the message that proposed it, when a sibling tool\'s result lands between them',
    facts: [
      inputAt(0), proposalAt(1, '1:1:read-1'), proposalAt(1, '1:1:skeleton-1'),
      ...exchangeAt(2, 3, 'read', { toolUseId: '1:1:read-1', content: 'a line' }),
      ...exchangeAt(4, 5, TURN_SKELETON_TOOL, { toolUseId: '1:1:skeleton-1', content: '{"turns":[]}' }),
    ],
    checkpoints: [
      { at: 3, nodes: [0, 1, 3], expect: { ...NONE, pendingAlert: null } },
      { at: 5, nodes: [0, 1, 3, 5], expect: { ...NONE, phase: 'paused', pauseSeq: 4, pendingAlert: null } },
    ],
  },
  {
    id: 'pause-at-earliest-call',
    hosts: 'shared',
    name: 'the pause is the earliest execution of a skeleton the log answers with success, though a later call was answered first',
    facts: (() => {
      const [first, firstResult, firstAnswer] = exchangeAt(2, 5, TURN_SKELETON_TOOL, { toolUseId: '1:1:skeleton-1' });
      const [second, secondResult, secondAnswer] = exchangeAt(3, 4, TURN_SKELETON_TOOL, { toolUseId: '1:1:skeleton-2' });
      return [inputAt(0), proposalAt(1, '1:1:skeleton-1'), proposalAt(1, '1:1:skeleton-2'), first, second, secondResult, secondAnswer, firstResult, firstAnswer];
    })(),
    checkpoints: [
      { at: 4, nodes: [0, 1, 4], expect: { ...NONE, phase: 'paused', pauseSeq: 3, pendingAlert: null } },
      { at: 5, nodes: [0, 1, 4, 5], expect: { ...NONE, phase: 'paused', pauseSeq: 2, pendingAlert: null } },
    ],
  },
  {
    id: 'gate-call-failed',
    hosts: 'shared',
    name: 'a gate call that failed leaves its reminder owed, and the gate asks for the same reminder again at the next step',
    facts: [inputAt(0), alertAt(1, RED)],
    checkpoints: [
      { at: 1, nodes: [0], expect: { ...NONE, pendingAlert: 1, gate: asks(1, 'strict') } },
      { at: 4, nodes: [0], expect: { ...NONE, pendingAlert: 1, gate: asks(1, 'strict') } },
    ],
  },
  {
    id: 'late-reminder-keeps-its-epoch',
    hosts: 'shared',
    name: 'a reminder whose record the log took after a new Context Epoch began is the epoch it fired in\'s, so the epoch open owes it no verdict',
    facts: [inputAt(0), boundaryAt(1), inputAt(1, 'injection'), alertAt(2, { epoch: 0, ...RED })],
    checkpoints: [
      { at: 1, nodes: [1], expect: { ...NONE, pendingAlert: null } },
      { at: 2, nodes: [1], expect: { ...NONE, pendingAlert: null } },
    ],
  },
  {
    id: 'stop-lands-verdict-without-entry',
    hosts: 'shared',
    name: 'a verdict that lands as its turn stops, with no input unadmitted, stands as judged: the next step asks the gate nothing and the entry is still to come',
    facts: [...judgedAt(), inputAt(3)],
    checkpoints: [
      { at: 1, nodes: [0], expect: { ...NONE, pendingAlert: 1, gate: asks(1, 'strict') } },
      { at: 2, nodes: [0], eligible: false, expect: JUDGED },
      { at: 3, nodes: [0, 3], expect: JUDGED },
    ],
  },
  {
    id: 'pause-skipped-asked-once',
    hosts: 'shared',
    name: 'a pause whose calibration the call port skipped is attempted for good: the clock asks for it once and no later step asks again',
    facts: [...enteredAt(), ...skeletonAt(4, 5, 6)],
    checkpoints: [
      { at: 3, nodes: [0, 3], expect: ENTERED, calibration: { calls: 1, due: null } },
      { at: 6, nodes: [0, 3, 4, 6], expect: { ...NONE, phase: 'paused', pauseSeq: 5, pendingAlert: null }, calibration: { calls: 2, port: 'skipped', due: 'pause' } },
      { at: 7, nodes: [0, 3, 4, 6], expect: { ...NONE, phase: 'paused', pauseSeq: 5, pendingAlert: null }, calibration: { calls: 3, due: null } },
      { at: 8, nodes: [0, 3, 4, 6], expect: { ...NONE, phase: 'paused', pauseSeq: 5, pendingAlert: null }, calibration: { calls: 4, due: null } },
    ],
  },
  {
    id: 'delivery-closes-ready',
    hosts: 'shared',
    name: 'a ready handoff no delivery has closed stands behind whatever follows it, a load cancelled while it read among it, and a delivery of its token closes it and lifts the refusal, the epoch and the phase as they were',
    facts: [...enteredAt(), ...skeletonAt(4, 5, 6), ...prepareAt(7, 8, 9), inputAt(10), inputAt(11)],
    checkpoints: [
      { at: 9, nodes: [0, 3, 4, 6, 7, 9], expect: { phase: 'ready', pauseSeq: 5, pendingAlert: null, gate: null, ready: READY(9), guard: ['read'] } },
      { at: 10, nodes: [0, 3, 4, 6, 7, 9, 10], delivered: [], expect: { phase: 'ready', pauseSeq: 5, pendingAlert: null, gate: null, ready: READY(9), guard: ['read'] } },
      { at: 11, nodes: [0, 3, 4, 6, 7, 9, 10, 11], delivered: ['amber-falcon'], expect: { phase: 'ready', pauseSeq: 5, pendingAlert: null, gate: null, ready: null, guard: [] } },
    ],
  },
  {
    id: 'delivered-later-prepare-not-revived',
    hosts: 'shared',
    name: 'of two preparations the latest is the ready one, and its delivery closes readiness: the earlier preparation, which the Store holds undelivered, is not ready again',
    facts: [...enteredAt(), ...prepareAt(4, 5, 6), ...prepareAt(7, 8, 9, { id: 'prepare-2', turn: 2, content: readyReply('bright-heron') }), inputAt(10)],
    checkpoints: [
      { at: 6, nodes: [0, 3, 4, 6], expect: { ...ENTERED, ready: READY(6), guard: ['read'] } },
      { at: 9, nodes: [0, 3, 4, 6, 7, 9], delivered: [], expect: { ...ENTERED, ready: READY(9, 'bright-heron'), guard: ['read'] } },
      { at: 10, nodes: [0, 3, 4, 6, 7, 9, 10], delivered: ['bright-heron'], expect: { ...ENTERED, ready: null, guard: [] } },
    ],
  },
  {
    id: 'delivery-unreadable',
    hosts: 'shared',
    name: 'a delivery the Store cannot answer for leaves the ready handoff unknown, which nothing continues and nothing refuses for, until the Store answers',
    facts: [...enteredAt(), ...prepareAt(4, 5, 6), inputAt(7)],
    checkpoints: [
      { at: 6, nodes: [0, 3, 4, 6], delivered: null, expect: ENTERED },
      { at: 7, nodes: [0, 3, 4, 6, 7], delivered: [], expect: { ...ENTERED, ready: READY(6), guard: ['read'] } },
    ],
  },
  {
    id: 'continued-handoff-done',
    hosts: 'dsh',
    name: 'a handoff continued at its stop point leaves a new Context Epoch behind its checkpoint, the payload and the resuming message, which is the user\'s input: nothing is ready or refused in it',
    facts: [
      ...enteredAt(), ...prepareAt(4, 5, 6),
      boundaryAt(7), inputAt(7, 'injection'),
      { type: 'tool-use', sourceOrdinal: 8, toolUseId: 'sw-load-0' },
      { type: 'tool-result', sourceOrdinal: 8, toolUseId: 'sw-load-0', content: '{}', isError: false },
      inputAt(8, 'payload'), inputAt(9),
    ],
    checkpoints: [
      { at: 6, nodes: [0, 3, 4, 6], expect: { ...ENTERED, ready: READY(6), guard: ['read'] } },
      { at: 9, nodes: [7, 8, 9], delivered: ['amber-falcon'], expect: { ...NONE, pendingAlert: null } },
    ],
  },
  {
    id: 'runtime-none-stops-auto-handoff',
    hosts: 'shared',
    name: 'a host that cannot continue (`runtime.continue` none) with the automatic handoff switched on asks no gate and refuses no tool whatever the log holds, where the same log is asked and refused as soon as it can or the switch is off, and the calibration, which follows the settings alone, keeps its clock',
    facts: [
      ...enteredAt(), ...prepareAt(4, 5, 6),
      boundaryAt(7), inputAt(7, 'injection'), alertAt(8, { epoch: 1, ...RED }), inputAt(9), inputAt(10), inputAt(11),
    ],
    checkpoints: [
      { at: 6, nodes: [0, 3, 4, 6], runtime: { continue: 'none' }, expect: { ...ENTERED, ready: READY(6), guard: [] } },
      { at: 8, nodes: [7], runtime: { continue: 'none' }, expect: { ...NONE, pendingAlert: 8, gate: null }, calibration: { calls: 1, due: null } },
      { at: 9, nodes: [7, 9], runtime: { continue: 'none' }, expect: { ...NONE, pendingAlert: 8, gate: null }, calibration: { calls: 21, port: 'answered', due: 'clock' } },
      { at: 10, nodes: [7, 9, 10], expect: { ...NONE, pendingAlert: 8, gate: asks(8, 'strict') } },
      { at: 11, nodes: [7, 9, 10, 11], settings: { autoHandoff: false }, expect: { ...NONE, pendingAlert: 8, gate: null }, calibration: { calls: 41, due: null } },
    ],
  },
  {
    id: 'inner-debt-waits-for-seal',
    hosts: 'dsh',
    name: 'a reminder owed while the mode is on stays owed across the ordinary steps, which may not ask, until the step whose seal triggers asks for it',
    facts: [inputAt(0), alertAt(1, RED), inputAt(2), inputAt(3)],
    checkpoints: [
      { at: 1, nodes: [0], eligible: false, expect: { ...NONE, pendingAlert: 1 } },
      { at: 2, nodes: [0, 2], eligible: false, expect: { ...NONE, pendingAlert: 1 } },
      { at: 3, nodes: [0, 2, 3], expect: { ...NONE, pendingAlert: 1, gate: asks(1, 'strict') } },
    ],
  },
  {
    id: 'cc-resume-keeps-ready',
    hosts: 'cc',
    name: 'a ready handoff of a session left and resumed stands until it is delivered',
    facts: [inputAt(1), alertAt(2, RED), verdictAt(3, 2, 'HANDOFF'), inputAt(4, 'entry'), ...prepareAt(5, 5, 6), inputAt(10), inputAt(11)],
    checkpoints: [
      { at: 6, nodes: [1, 4, 5, 6], expect: { ...ENTERED, ready: READY(6), guard: ['read'] } },
      { at: 10, nodes: [1, 4, 5, 6, 10], expect: { ...ENTERED, ready: READY(6), guard: ['read'] } },
      { at: 11, nodes: [1, 4, 5, 6, 10, 11], delivered: ['amber-falcon'], expect: { ...ENTERED, ready: null, guard: [] } },
    ],
  },
  {
    id: 'cc-continued-session-starts-clean',
    hosts: 'cc',
    name: 'the session a stop point switched into opens on the payload, its kept reads and the resuming message, which is the user\'s input: it is in no handoff phase and nothing is ready or refused in it',
    facts: [
      inputAt(4),
      { type: 'tool-use', sourceOrdinal: 7, toolUseId: 'kept-read-1' },
      { type: 'tool-result', sourceOrdinal: 7, toolUseId: 'kept-read-1', content: KEPT_READ, isError: false },
    ],
    checkpoints: [
      { at: 4, nodes: [4], delivered: ['amber-falcon'], expect: { ...NONE, pendingAlert: null } },
      { at: 7, nodes: [4, 7], delivered: ['amber-falcon'], expect: { ...NONE, pendingAlert: null } },
      { at: 8, nodes: [4, 7, 8], delivered: ['amber-falcon'], expect: { ...NONE, pendingAlert: null } },
    ],
  },
  {
    id: 'cc-compact-keeps-records-rewind-drops',
    hosts: 'cc',
    name: 'a record ahead of a compaction stays in the log, and one on a branch a rewind left does not count',
    facts: [inputAt(1), alertAt(2, RED), boundaryAt(3), inputAt(5), inputAt(9)],
    checkpoints: [
      { at: 2, nodes: [1], expect: { ...NONE, pendingAlert: 2, gate: asks(2, 'strict') } },
      { at: 9, nodes: [3, 5, 6, 9], expect: { ...NONE, pendingAlert: null } },
    ],
  },
  {
    id: 'cc-sidechain-filtered',
    hosts: 'cc',
    name: 'the calls, answers and records of a sub-agent are none of the session\'s',
    facts: [inputAt(1), alertAt(2, RED), inputAt(9)],
    checkpoints: [
      { at: 9, nodes: [1, 9], expect: { ...NONE, pendingAlert: 2, gate: asks(2, 'strict') } },
    ],
  },
  {
    id: 'cc-entry-queued-sent-once',
    hosts: 'cc',
    name: 'an entry is admitted by the copy the model was sent, not by its queued copy, and once however many copies are sent',
    facts: [inputAt(1), alertAt(2, RED), verdictAt(3, 2, 'HANDOFF'), inputAt(5, 'entry')],
    checkpoints: [
      { at: 3, nodes: [1], expect: JUDGED },
      { at: 5, nodes: [1, 5], expect: ENTERED },
    ],
  },
  {
    id: 'cc-entry-queued-only',
    hosts: 'cc',
    name: 'an entry the log holds only the queued copy of leaves the handoff judged',
    facts: [inputAt(1), alertAt(2, RED), verdictAt(3, 2, 'HANDOFF'), inputAt(6)],
    checkpoints: [
      { at: 3, nodes: [1], expect: JUDGED },
      { at: 6, nodes: [1, 5, 6], expect: JUDGED },
    ],
  },
  {
    id: 'cc-compact-onto-preserved',
    hosts: 'cc',
    name: 'a compaction whose later rows hang off a preserved row still opens a Context Epoch, which nothing before it is ready or refused in',
    facts: [inputAt(1), alertAt(2, RED), verdictAt(3, 2, 'HANDOFF'), inputAt(4, 'entry'), ...prepareAt(5, 5, 6), boundaryAt(8), inputAt(10)],
    checkpoints: [
      { at: 6, nodes: [1, 4, 5, 6], expect: { ...ENTERED, ready: READY(6), guard: ['read'] } },
      { at: 11, nodes: [1, 4, 5, 6, 10, 11], expect: { ...NONE, pendingAlert: null } },
    ],
  },
]);

/**
 * The facts of `observations`: those of a type in `FACT_FIELDS`, each reduced to its `type`, `sourceOrdinal` and the fields its type names.
 * @param {object[]} observations
 * @returns {object[]}
 */
export function neutralFactsOf(observations) {
  return observations
    .filter(observation => Object.hasOwn(FACT_FIELDS, observation.type))
    .map(observation => ({
      type: observation.type,
      sourceOrdinal: observation.sourceOrdinal,
      ...Object.fromEntries(FACT_FIELDS[observation.type].map(field => [field, observation[field]])),
    }));
}

/** The facts of `scenario` that stand in the log as of `checkpoint`. */
export const factsAt = (scenario, checkpoint) => scenario.facts.filter(fact => fact.sourceOrdinal <= checkpoint.at);

/** The values of a row's `hosts`: `shared` for a rule of the shared policy, which every host's translation test holds, else the one host whose translation test holds it. */
export const SCENARIO_HOSTS = Object.freeze(['shared', 'dsh', 'cc']);

/**
 * The rows the translation test of `host` runs.
 * @param {'dsh'|'cc'} host
 * @param {readonly { hosts: string }[]} [rows]
 */
export const scenariosOf = (host, rows = SCENARIOS) => rows.filter(({ hosts }) => hosts === 'shared' || hosts === host);

/** Asserts that `scenario` has the shape of a table row. */
export function assertScenarioShape(scenario) {
  assert.match(scenario.id, /^[a-z][a-z-]*$/u, 'id');
  assert.equal(typeof scenario.name, 'string', `${scenario.id}: name`);
  assert.ok(SCENARIO_HOSTS.includes(scenario.hosts), `${scenario.id}: hosts`);
  let seq = -1;
  for (const fact of scenario.facts) {
    assert.ok(Object.hasOwn(FACT_FIELDS, fact.type), `${scenario.id}: fact type ${fact.type}`);
    assert.deepEqual(Object.keys(fact).sort(), ['sourceOrdinal', 'type', ...FACT_FIELDS[fact.type]].sort(), `${scenario.id}: fields of ${fact.type}`);
    assert.ok(Number.isSafeInteger(fact.sourceOrdinal) && fact.sourceOrdinal >= seq, `${scenario.id}: facts ascend by sourceOrdinal`);
    seq = fact.sourceOrdinal;
  }
  assert.ok(scenario.checkpoints.length > 0, `${scenario.id}: checkpoints`);
  let at = -1;
  for (const checkpoint of scenario.checkpoints) {
    assert.ok(Number.isSafeInteger(checkpoint.at) && checkpoint.at > at, `${scenario.id}: checkpoints ascend by at`);
    at = checkpoint.at;
    assert.ok(checkpoint.nodes.every(node => Number.isSafeInteger(node) && node <= checkpoint.at), `${scenario.id}: nodes of the surface at ${checkpoint.at}`);
    assert.deepEqual(Object.keys(checkpoint.expect).sort(), [...DECISION_KEYS].sort(), `${scenario.id}: decisions at ${checkpoint.at}`);
    assert.ok(checkpoint.inherited === undefined || (Number.isSafeInteger(checkpoint.inherited) && checkpoint.inherited >= 0), `${scenario.id}: inherited prefix at ${checkpoint.at}`);
    assert.ok(checkpoint.eligible === undefined || typeof checkpoint.eligible === 'boolean', `${scenario.id}: eligibility at ${checkpoint.at}`);
    assert.ok(checkpoint.settings === undefined || Object.values(checkpoint.settings).every(value => typeof value === 'boolean'), `${scenario.id}: settings at ${checkpoint.at}`);
    assert.ok(checkpoint.runtime === undefined || Object.values(CONTINUE).includes(checkpoint.runtime.continue), `${scenario.id}: runtime at ${checkpoint.at}`);
    assert.ok(checkpoint.delivered === undefined || checkpoint.delivered === null || (Array.isArray(checkpoint.delivered) && checkpoint.delivered.every(token => typeof token === 'string')), `${scenario.id}: deliveries at ${checkpoint.at}`);
    if (checkpoint.calibration === undefined) continue;
    const { calls, reading, port, due, ...rest } = checkpoint.calibration;
    assert.deepEqual(rest, {}, `${scenario.id}: calibration keys at ${checkpoint.at}`);
    assert.ok(Number.isSafeInteger(calls), `${scenario.id}: calls of the calibration at ${checkpoint.at}`);
    assert.ok(reading === undefined || reading === null || typeof reading === 'object', `${scenario.id}: reading of the calibration at ${checkpoint.at}`);
    assert.ok(DUE_RULES.includes(due), `${scenario.id}: rule due at ${checkpoint.at}`);
    assert.equal(port === undefined, due === null, `${scenario.id}: the port outcome is stated where an attempt is due, at ${checkpoint.at}`);
    assert.ok(port === undefined || PORT_OUTCOMES.includes(port), `${scenario.id}: port outcome at ${checkpoint.at}`);
  }
}

/**
 * Runs `scenario` through a policy: at each checkpoint, in order, `decide(checkpoint)` answers the decisions the policy gives there, which are the checkpoint's `expect`, and where the checkpoint states a `calibration`, `calibrate(checkpoint)` answers the rule due there, which is its `due`.
 * @param {object} scenario
 * @param {{ decide: (checkpoint: object) => object, calibrate?: (checkpoint: object) => (string|null) }} policy
 */
export function runScenario(scenario, { decide, calibrate }) {
  for (const checkpoint of scenario.checkpoints) {
    assert.deepEqual(decide(checkpoint), checkpoint.expect, `${scenario.id} at ${checkpoint.at}: ${scenario.name}`);
    if (checkpoint.calibration === undefined) continue;
    assert.equal(calibrate(checkpoint), checkpoint.calibration.due, `${scenario.id} at ${checkpoint.at}: the calibration due`);
  }
}
