// test/helpers/dsh-handoff-scenario-logs.js — the DSH log of each scenario of the handoff table (`handoff-scenarios.js`): the events the host writes where the scenario's facts stand, under the scenario's id. A seq a record names (the reminder a verdict answers) is the index the event stands at.
import { AUTO_HANDOFF_KIND } from '../../lib/harness/dsh/auto-entry.js';
import { PREPARE_HANDOFF_TOOL, TURN_SKELETON_TOOL } from '../../lib/member-rows.js';
import { NOT_READY_REPLY, READY_REPLY, readyReply } from './handoff-scenarios.js';
import {
  assistantMessage, compactCheckpoint, gateCallRecord, innerAttempt, innerCall, innerEnd, innerSealCarrier, loadMessage, sessionLog, stepEnd,
  stepStart, toolCall, toolResult, turnEnd, turnStart, userMessage, walletAlertRecord,
} from './dsh-events.js';

const ask = () => userMessage({ text: 'Where is parse defined?' });
const entry = () => userMessage({ text: 'Prepare the handoff.', kind: AUTO_HANDOFF_KIND });
const payload = () => loadMessage({ calls: [{ id: 'sw-load-0', name: 'load_handoff', arguments: '{}', text: '{}' }] });
// The reminder of epoch 0 at lap 3 and the verdict of the gate on it, as its writers build them: the reminder stands at seq 1 of the logs below.
const reminder = () => walletAlertRecord({ segment: 0, lap: 3 });
const verdict = (decision, alertSeq = 1) => gateCallRecord({ alertSeq, decision });

// The calls of one step: the message that proposes them, then for each the row the host logs when it starts it and the result that answers it, the answer citing the row. `text` is the result's text and `isError` its failure.
function stepOf({ calls, turn = 1, step = 1 }) {
  const proposal = assistantMessage({ toolCalls: calls.map(({ id, name }) => ({ id, name })), turn, step });
  const rows = calls.map(({ id, name }) => toolCall({ callId: id, name, turn, step }));
  const results = calls.map(({ id, text = '{}', isError = false }, at) => {
    const result = toolResult({ callId: id, text, isError, turn, step });
    result.sourceEventSeqs = [rows[at].seq];
    return result;
  });
  return { proposal, rows, results };
}

// One call proposed, started and answered in a row.
function exchangeOf({ id, name, text, isError, turn, step }) {
  const { proposal, rows, results } = stepOf({ calls: [{ id, name, text, isError }], turn, step });
  return [proposal, rows[0], results[0]];
}

const skeleton = ({ id = 'skeleton-1', ...rest } = {}) => exchangeOf({ id, name: TURN_SKELETON_TOOL, text: '{"turns":[]}', ...rest });
const prepare = ({ id = 'prepare-1', text = READY_REPLY, ...rest } = {}) => exchangeOf({ id, name: PREPARE_HANDOFF_TOOL, text, ...rest });

const judged = () => [ask(), reminder(), verdict('HANDOFF')];
const entered = () => [...judged(), entry()];

export const NATIVE = {
  'no-reminder': () => sessionLog([
    turnStart(),
    ask(),
    stepStart({ step: 1 }),
    assistantMessage({ step: 1, text: 'In src/parse.js.' }),
    stepEnd({ step: 1 }),
    turnEnd(),
  ]),
  'new-epoch-clears': () => {
    const first = ask();
    return sessionLog([first, reminder(), verdict('HANDOFF'), compactCheckpoint({ startSeq: first.seq, endSeq: first.seq })]);
  },
  'continue-verdict': () => sessionLog([ask(), reminder(), verdict('CONTINUE')]),
  'handoff-to-entry': () => sessionLog(entered()),
  'entry-not-admitted': () => sessionLog([...judged(), assistantMessage({ step: 1, text: 'In src/parse.js.' }), entry()]),
  'user-after-entry': () => sessionLog([...entered(), userMessage({ text: 'Go on.' }), ...prepare()]),
  'payload-after-entry': () => sessionLog([...entered(), ...prepare(), payload()]),
  'prepare-without-skeleton': () => sessionLog([...entered(), ...prepare()]),
  'parent-prepare-ignored': () => sessionLog([...entered(), ...prepare(), ...prepare({ id: 'prepare-2', turn: 2 })]),
  'paused-not-ready': () => sessionLog([...entered(), ...skeleton(), ...prepare({ text: NOT_READY_REPLY })]),
  'ready-refuses-tools': () => sessionLog([...entered(), ...skeleton(), ...prepare()]),
  'ready-revised': () => sessionLog([...entered(), ...skeleton(), ...prepare(), ...prepare({ id: 'prepare-2', turn: 2 })]),
  'delivery-closes-ready': () => sessionLog([...entered(), ...skeleton(), ...prepare(), userMessage({ text: 'Go on.' }), userMessage({ text: 'And on.' })]),
  'delivered-later-prepare-not-revived': () => sessionLog([...entered(), ...prepare(), ...prepare({ id: 'prepare-2', turn: 2, text: readyReply('bright-heron') }), userMessage({ text: 'Go on.' })]),
  'delivery-unreadable': () => sessionLog([...entered(), ...prepare(), userMessage({ text: 'Go on.' })]),
  'continued-handoff-done': () => sessionLog([...entered(), ...prepare(), compactCheckpoint({ startSeq: 0, endSeq: 6 }), payload(), userMessage({ text: 'Continue the task from its next step.' })]),
  'sealed-entry-back-to-none': () => {
    const events = [...entered(), assistantMessage({ step: 1, text: 'Preparing.' })];
    return sessionLog([...events, innerSealCarrier({ sourceEventSeqs: [events[0].seq, events[3].seq, events[4].seq] })]);
  },
  'pause-skipped-asked-once': () => sessionLog([...entered(), ...skeleton()]),
  'pause-over-verdict': () => sessionLog([...judged(), ...skeleton(), reminder(), verdict('CONTINUE', 6)]),
  'sibling-result-before-skeleton-execution': () => {
    const proposal = assistantMessage({ toolCalls: [{ id: 'read-1', name: 'read' }, { id: 'skeleton-1', name: TURN_SKELETON_TOOL }] });
    const read = toolCall({ callId: 'read-1', name: 'read' });
    const readResult = toolResult({ callId: 'read-1', text: 'a line' });
    readResult.sourceEventSeqs = [read.seq];
    const run = toolCall({ callId: 'skeleton-1', name: TURN_SKELETON_TOOL });
    const runResult = toolResult({ callId: 'skeleton-1', text: '{"turns":[]}' });
    runResult.sourceEventSeqs = [run.seq];
    return sessionLog([ask(), proposal, read, readResult, run, runResult]);
  },
  'pause-at-earliest-call': () => {
    const { proposal, rows, results } = stepOf({ calls: [{ id: 'skeleton-1', name: TURN_SKELETON_TOOL }, { id: 'skeleton-2', name: TURN_SKELETON_TOOL }] });
    return sessionLog([ask(), proposal, ...rows, results[1], results[0]]);
  },
  // The attempt, its call whose stream threw and its end, as the monitor leaves them at seqs 2 to 4: no verdict among them.
  'gate-call-failed': () => sessionLog([
    ask(), reminder(), innerAttempt(),
    innerCall({ purpose: 'handoff-gate', attempt: 2, endedAt: 1, thrown: 'the stream threw' }),
    innerEnd({ attempt: 2, outcome: 'failed', reason: 'the handoff gate failed: the stream threw' }),
  ]),
  // The reminder of epoch 0, whose first append the log refused, written once the compaction began epoch 1.
  'late-reminder-keeps-its-epoch': () => {
    const first = ask();
    return sessionLog([first, compactCheckpoint({ startSeq: first.seq, endSeq: first.seq }), reminder()]);
  },
  'stop-lands-verdict-without-entry': () => sessionLog([...judged(), userMessage({ text: 'Go on.' })]),
  // The reminder of epoch 1, which the compaction at seq 7 began, and three user messages behind it.
  'runtime-none-stops-auto-handoff': () => sessionLog([
    ...entered(), ...prepare(), compactCheckpoint({ startSeq: 0, endSeq: 6 }), walletAlertRecord({ segment: 1, lap: 3 }),
    userMessage({ text: 'Go on.' }), userMessage({ text: 'And on.' }), userMessage({ text: 'And then?' }),
  ]),
  'inner-debt-waits-for-seal': () => sessionLog([ask(), reminder(), userMessage({ text: 'Go on.' }), userMessage({ text: 'And then?' })]),
};
