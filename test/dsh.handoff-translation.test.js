// The translation of a DSH log into the handoff view (`lib/harness/dsh/handoff-view.js`), over the scenario table (`test/helpers/handoff-scenarios.js`): the facts a native log translates to are the scenario's, the log fed event by event and the log read at once give the decisions its checkpoints state, and the surface of each checkpoint is the one the real session folds from its native log.
// The adapter's own rules follow the table: the log holds an event once and in seq order, the whole log is read beside a surface that has dropped part of it, and a fork's prefix is read but is not its own.
import test from 'node:test';
import assert from 'node:assert/strict';

import { createHandoffLog, handoffViewOf } from '../lib/harness/dsh/handoff-view.js';
import { PREPARE_HANDOFF_TOOL } from '../lib/member-rows.js';
import { AUTO_HANDOFF_KIND } from '../lib/harness/dsh/auto-entry.js';
import {
  SCENARIOS, calibrationRunOf, decisionsOf, deliveryOf, factsAt, neutralFactsOf, runScenario, scenariosOf,
} from './helpers/handoff-scenarios.js';
import { NATIVE } from './helpers/dsh-handoff-scenario-logs.js';
import { recordingSession } from './helpers/dsh-fake-context.js';
import { REAL_KIT, forkSeedOf, newSession } from './helpers/dsh-mode-kit.js';
import {
  assistantMessage, innerSealCarrier, reusedCallIdAcrossSteps, sessionLog, stepStart,
  toolCall, toolResult, turnStart, userMessage,
} from './helpers/dsh-events.js';

const NEEDS_CHECKOUT = REAL_KIT ? {} : { skip: 'SW_DSH_CHECKOUT is unset' };
const SESSION_ID = 'session-scenario';

const viewOf = (log, nodes, inherited = 0, delivered) => handoffViewOf({ log, nodes, isOwnSeq: seq => seq >= inherited, sessionId: SESSION_ID, delivered: deliveryOf(delivered) });

// A row of Claude Code alone has no DSH native log: the one here has none, so a loop that took it would fail.
const DSH_SCENARIOS = scenariosOf('dsh', [...SCENARIOS, { id: 'claude-code-alone', hosts: 'cc' }]);

for (const scenario of DSH_SCENARIOS) {
  test(`scenario ${scenario.id}: its native log translates to its facts, and the log fed event by event and the log read at once give its decisions`, () => {
    const events = NATIVE[scenario.id]();
    const live = createHandoffLog();
    let fed = 0;
    let views = null;
    // Each reading of the log keeps a calibration clock of its own, both started alike and given the same inputs: the one that is fed event by event and the one that reads the log at once.
    const hot = calibrationRunOf(() => views.live);
    const cold = calibrationRunOf(() => views.cold);
    runScenario(scenario, {
      calibrate(checkpoint) {
        const due = hot(checkpoint);
        assert.equal(cold(checkpoint), due, 'the calibration due is the same on the log fed event by event and the log read at once');
        return due;
      },
      decide(checkpoint) {
        for (; fed < events.length && events[fed].seq <= checkpoint.at; fed += 1) live.push(events[fed]);
        const cold = createHandoffLog(events.filter(event => event.seq <= checkpoint.at));
        const view = log => viewOf(log, checkpoint.nodes, checkpoint.inherited, checkpoint.delivered);
        views = { live: view(live), cold: view(cold) };
        assert.deepEqual(view(live).observations, view(cold).observations, 'the log fed event by event is the log read at once');
        assert.deepEqual(neutralFactsOf(view(cold).observations), factsAt(scenario, checkpoint), 'the facts the log translates to');
        const state = { eligible: checkpoint.eligible, settings: checkpoint.settings, runtime: checkpoint.runtime };
        const decisions = decisionsOf(view(live), state);
        assert.deepEqual(decisions, decisionsOf(view(cold), state), 'the decisions of the log fed event by event are those of the log read at once');
        return decisions;
      },
    });
  });
}

for (const scenario of DSH_SCENARIOS) {
  test(`scenario ${scenario.id}: the surface it states at each checkpoint is the one the real session folds from its native log`, NEEDS_CHECKOUT, () => {
    const events = NATIVE[scenario.id]();
    for (const { at, nodes } of scenario.checkpoints) {
      const session = newSession(`session-${scenario.id}-${at}`, { seed: events.filter(event => event.seq <= at) });
      assert.deepEqual([...session.surface.nodes], nodes, `at ${at}`);
    }
  });
}

test('a log holds an event once and the events in seq order, whatever order they came in: the events fed before a snapshot arrived, and the snapshot that overlaps them', () => {
  const log = reusedCallIdAcrossSteps();
  const whole = createHandoffLog(log).observations();
  assert.ok(whole.length > 0);
  const overlapped = createHandoffLog();
  for (const event of [...log.slice(8), ...log, ...log.slice(3, 6)]) overlapped.push(event);
  assert.deepEqual(overlapped.observations(), whole);
  const reversed = createHandoffLog();
  for (const event of [...log].reverse()) reversed.push(event);
  assert.deepEqual(reversed.observations(), whole);
});

test('an event that yields no observation, a malformed one among them, is no row of the log', () => {
  const log = createHandoffLog();
  const malformed = userMessage({ text: 'Where is parse defined?' });
  malformed.data.content = 'text';
  for (const event of [turnStart(), stepStart({ step: 1 }), malformed]) log.push(event);
  assert.deepEqual(log.observations(), []);
});

test('an entry a seal took off the surface is still among the observations and is no node: the whole log is read beside the surface\'s order', () => {
  const ask = userMessage({ text: 'Where is parse defined?' });
  const entry = userMessage({ text: 'Prepare the handoff.', kind: AUTO_HANDOFF_KIND });
  const reply = assistantMessage({ step: 1, text: 'Preparing.' });
  const events = sessionLog([ask, entry, reply, innerSealCarrier({ sourceEventSeqs: [entry.seq] })]);
  const session = recordingSession({ events });
  const view = handoffViewOf({ log: createHandoffLog(events), nodes: session.surface.nodes, isOwnSeq: seq => session.isOwnSeq(seq), sessionId: session.id });
  assert.deepEqual(view.nodes, [0, 3, 2], 'the seal\'s carrier stands where the entry stood');
  assert.ok(neutralFactsOf(view.observations).some(fact => fact.type === 'input-source' && fact.source === 'entry' && fact.sourceOrdinal === 1));
  assert.equal(view.nodes.includes(1), false);
});

test('the view is of the session it is made for: its identity, its surface and which seqs are its own', () => {
  const events = NATIVE['no-reminder']();
  const session = recordingSession({ id: 'session-forked', events, inheritedEventCount: 3 });
  const view = handoffViewOf({ log: createHandoffLog(events), nodes: session.surface.nodes, isOwnSeq: seq => session.isOwnSeq(seq), sessionId: session.id });
  assert.deepEqual(view.source, { sessionId: 'session-forked' });
  assert.deepEqual(view.nodes, [1, 3]);
  assert.deepEqual(events.map(({ seq }) => view.isOwn(seq)), [false, false, false, true, true, true]);
});

test('a fork\'s view holds the facts of the prefix it inherited, none of them its own, and the real session says which is whose', NEEDS_CHECKOUT, () => {
  const ask = userMessage({ text: 'Hand off.' });
  const prepare = { id: 'c-prepare', name: PREPARE_HANDOFF_TOOL };
  const call = assistantMessage({ step: 1, toolCalls: [prepare] });
  const execution = toolCall({ step: 1, callId: prepare.id, name: prepare.name });
  const result = toolResult({ step: 1, callId: prepare.id, text: '{"status":"ready","load_token":"amber-falcon"}' });
  result.sourceEventSeqs = [execution.seq];
  const parentLog = sessionLog([ask, call, execution, result]);
  const parent = newSession('parent-session', { seed: parentLog });
  const through = parentLog.length - 1;
  const fork = newSession('fork-session', {
    header: { isSeeded: true, origin: 'subagent', parentSession: parent.id }, seed: forkSeedOf(parent, through), inheritedEventCount: through + 1,
  });
  const view = handoffViewOf({ log: createHandoffLog(fork.snapshotEvents()), nodes: fork.surface.nodes, isOwnSeq: seq => fork.isOwnSeq(seq), sessionId: fork.id });
  const inherited = neutralFactsOf(view.observations).filter(fact => fact.sourceOrdinal <= through);
  assert.deepEqual(inherited.map(({ type, sourceOrdinal }) => [type, sourceOrdinal]), [
    ['input-source', 0], ['tool-use', 1], ['tool-execution', 2], ['tool-result', 3], ['tool-answer', 3],
  ]);
  assert.deepEqual(inherited.map(({ sourceOrdinal }) => view.isOwn(sourceOrdinal)), [false, false, false, false, false]);
  assert.equal(view.isOwn(through + 1), true, 'the fork\'s own first event');
});
