// The translation of a Claude Code transcript into the handoff view (`lib/harness/claude-code/handoff-view.js`), over the scenario table
// (`test/helpers/handoff-scenarios.js`): the facts a native transcript (`test/helpers/cc-handoff-scenario-logs.js`) translates to are the
// scenario's, at the lines that state them, and the source read row by row and the source read at once give the decisions its checkpoints state
// over the same members.
// The adapter's own rules follow the table: which rows are members of the surface and in what order, and a result the policy does not read as
// a ready handoff.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createHandoffLog, handoffViewOf } from '../lib/harness/claude-code/handoff-view.js';
import { ENTRY_NOTE, MARK_DATA, PAYLOAD_NOTE } from '../lib/harness/claude-code/markers.js';
import { createClaudeCodeSourceDriver } from '../lib/harness/claude-code/source-driver.js';
import { phaseOf } from '../lib/auto-handoff/phase.js';
import { recordOf, WALLET_ALERT_RECORD } from '../lib/auto-handoff/record.js';
import { TURN_SKELETON_TOOL } from '../lib/member-rows.js';
import {
  calibrationRunOf, decisionsOf, deliveryOf, factsAt, neutralFactsOf, runScenario, scenariosOf,
} from './helpers/handoff-scenarios.js';
import { NATIVE, transcriptOf } from './helpers/cc-handoff-scenario-logs.js';
import {
  assistantObservation, assistantToolUse, compactSummary, queuedNote, recordRow, sentNote, toolResult, transcriptBytes, ts, userMessage,
} from './helpers/transcript-fixtures.js';

const SESSION_ID = 'session-scenario';

// The transcript of `entries` on disk: its path and `ends`, the byte offset each line ends at.
function sourceOf(t, entries) {
  const dir = mkdtempSync(join(tmpdir(), 'sw-cc-handoff-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'session.jsonl');
  writeFileSync(path, transcriptBytes(entries));
  let end = 0;
  return { path, ends: entries.map(entry => (end += transcriptBytes([entry]).length)) };
}

// A reading of the transcript at `path`: its driver and the log its frames feed.
function readingOf(path) {
  const driver = createClaudeCodeSourceDriver({ sourceLocator: path });
  const log = createHandoffLog();
  return {
    advance(limit) {
      const frame = driver.advance({ limit });
      if (frame !== null) log.take(frame);
      return frame;
    },
    view: delivered => handoffViewOf({ log, sessionId: SESSION_ID, delivered }),
  };
}

const viewAtOnce = (t, entries) => {
  const reading = readingOf(sourceOf(t, entries).path);
  reading.advance();
  return reading.view();
};

// The count of the lines the transcript holds as of the scenario seq `at`: all ahead of the first line that states a later one.
function linesAsOf(lines, at) {
  const later = lines.findIndex(({ seqs }) => seqs.length > 0 && Math.min(...seqs) > at);
  return later === -1 ? lines.length : later;
}

// The lines that state the scenario seqs `nodes`: the surface's members where the host logs them.
const linesStating = (lines, nodes) => lines.flatMap(({ seqs }, index) => (seqs.some(seq => nodes.includes(seq)) ? [index + 1] : []));

// The facts of a scenario as its transcript states them. Claude Code writes no injection of its own for a new epoch and no call row for a
// load: a scenario's facts of those two have no row.
function factsAtLines(scenario, checkpoint, lineOf) {
  return factsAt(scenario, checkpoint)
    .filter(fact => fact.source !== 'injection' && fact.toolUseId !== 'sw-load-0')
    .map(fact => {
      const translated = { ...fact, sourceOrdinal: lineOf(fact.sourceOrdinal, fact.toolUseId) };
      if (fact.callSeqs) translated.callSeqs = fact.callSeqs.map(seq => lineOf(seq, fact.toolUseId));
      const verdict = fact.record?.data.gateVerdict;
      if (verdict) {
        const data = { ...fact.record.data, gateVerdict: { ...verdict, alertSeq: lineOf(verdict.alertSeq) } };
        translated.record = { ...fact.record, data };
      }
      return translated;
    })
    .sort((a, b) => a.sourceOrdinal - b.sourceOrdinal);
}

function decisionsAtLines(expect, lineOf) {
  const at = seq => (seq === null ? null : lineOf(seq));
  return {
    ...expect,
    pauseSeq: at(expect.pauseSeq),
    pendingAlert: at(expect.pendingAlert),
    gate: expect.gate && { ...expect.gate, alertSeq: at(expect.gate.alertSeq) },
    ready: expect.ready && { ...expect.ready, seq: at(expect.ready.seq) },
  };
}

for (const scenario of scenariosOf('cc')) {
  test(`scenario ${scenario.id}: its transcript translates to its facts, and the source read row by row and at once give its decisions over the same members`, (t) => {
    const { rows, nodes: moved = {}, replaces = [] } = NATIVE[scenario.id];
    const { lines, lineOf, entries } = transcriptOf(rows);
    const source = sourceOf(t, entries);
    const live = readingOf(source.path);
    let fed = 0;
    let views = null;
    const replaced = [];
    const hot = calibrationRunOf(() => views.live);
    const cold = calibrationRunOf(() => views.cold);
    const checkpoints = scenario.checkpoints.map(checkpoint => ({ ...checkpoint, expect: decisionsAtLines(checkpoint.expect, lineOf) }));
    runScenario({ ...scenario, checkpoints }, {
      calibrate(checkpoint) {
        const due = hot(checkpoint);
        assert.equal(cold(checkpoint), due, 'the calibration due is the same on the source read row by row and at once');
        return due;
      },
      decide(checkpoint) {
        const count = linesAsOf(lines, checkpoint.at);
        for (; fed < count; fed += 1) {
          if (live.advance(source.ends[fed])?.transition === 'replace' && fed > 0) replaced.push(fed + 1);
        }
        const atOnce = readingOf(source.path);
        atOnce.advance(source.ends[count - 1]);
        const delivered = deliveryOf(checkpoint.delivered);
        views = { live: live.view(delivered), cold: atOnce.view(delivered) };
        assert.deepEqual(views.live.observations, views.cold.observations, 'the source read row by row is the source read at once');
        assert.deepEqual(views.live.nodes, views.cold.nodes);
        assert.ok(lines.every((_, index) => views.cold.isOwn(index + 1)), 'every row is the session\'s own');
        const members = scenario.hosts === 'cc' ? checkpoint.nodes : moved[checkpoint.at] ?? linesStating(lines, checkpoint.nodes);
        assert.deepEqual(views.cold.nodes, members, `the members at ${checkpoint.at}`);
        assert.deepEqual(neutralFactsOf(views.cold.observations), factsAtLines(scenario, checkpoint, lineOf), 'the facts the transcript translates to');
        const state = { eligible: checkpoint.eligible, settings: checkpoint.settings, runtime: checkpoint.runtime };
        const decisions = decisionsOf(views.live, state);
        assert.deepEqual(decisions, decisionsOf(views.cold, state), 'the decisions of the source read row by row are those of the source read at once');
        return decisions;
      },
    });
    assert.deepEqual(replaced, replaces, 'the rows whose advance replaced what was read ahead of them');
  });
}

const compactBoundary = uuid => ({
  type: 'system', subtype: 'compact_boundary', uuid, parentUuid: null, isSidechain: false, content: 'Conversation compacted', timestamp: ts(8),
});
const summaryOn = (uuid, parentUuid) => ({ ...compactSummary({ uuid, timestamp: ts(8) }), parentUuid });
const textRow = (uuid, parentUuid) => assistantObservation({
  uuid, parentUuid, messageId: `msg-${uuid}`, blocks: [{ type: 'text', text: 'ok' }], timestamp: ts(9),
});
const readRow = (uuid, parentUuid, toolUseId) => assistantToolUse({
  uuid, parentUuid, messageId: 'msg-reply', toolUseId, name: 'Read', input: { file_path: '/repo/a.js' }, timestamp: ts(9),
});

// The rows of an entry turn as CC 2.1.354 writes them, whose request holds the summary, the prompt, the reply with its parallel calls and
// their results, the entry note, the next reply, the payload and the prompt it came with.
test('the members are the live root\'s rows that say something, in file order: a boundary off the live root, a record, a queued copy and a parallel call the chain passes by are none', (t) => {
  const note = (rowUuid, parentUuid, name) => sentNote({ rowUuid, parentUuid, name, data: MARK_DATA, text: 'Prepare the handoff.', timestamp: ts(9) });
  const view = viewAtOnce(t, [
    userMessage({ uuid: 'u1', text: 'go', timestamp: ts(1) }),
    textRow('a1', 'u1'),
    compactBoundary('b-off'),
    summaryOn('s-off', 'b-off'),
    userMessage({ uuid: 'u2', parentUuid: 'a1', text: 'on the kept row', timestamp: ts(2) }),
    compactBoundary('b'),
    summaryOn('s', 'b'),
    userMessage({ uuid: 'u3', parentUuid: 's', text: 'read both', timestamp: ts(9) }),
    recordRow({ uuid: 'alert', parentUuid: 'u3', data: recordOf(WALLET_ALERT_RECORD, { epoch: 2, lap: 1, lamp: 'red' }), timestamp: ts(9) }),
    readRow('p1', 'alert', 'tu-1'),
    readRow('p2', 'p1', 'tu-2'),
    toolResult({ uuid: 'r2', parentUuid: 'p2', toolUseId: 'tu-2', content: 'b', timestamp: ts(9) }),
    toolResult({ uuid: 'r1', parentUuid: 'p1', toolUseId: 'tu-1', content: 'a', timestamp: ts(9) }),
    note('n1', 'r1', ENTRY_NOTE),
    textRow('a2', 'n1'),
    queuedNote({ rowUuid: 'n2', parentUuid: 'a2', name: PAYLOAD_NOTE, data: MARK_DATA, text: 'payload', timestamp: ts(9) }),
    userMessage({ uuid: 'u4', parentUuid: 'n2-queued', text: 'and on', timestamp: ts(9) }),
    note('n2', 'u4', PAYLOAD_NOTE),
    textRow('a3', 'n2'),
  ]);

  assert.deepEqual(view.nodes, [6, 8, 10, 13, 14, 15, 17, 18, 19]);
  const facts = neutralFactsOf(view.observations);
  assert.deepEqual(facts.filter(({ type }) => type === 'epoch-boundary').map(({ sourceOrdinal }) => sourceOrdinal), [3, 6]);
  assert.deepEqual(facts.filter(({ source }) => source === 'entry' || source === 'payload').map(({ sourceOrdinal, source }) => [sourceOrdinal, source]),
    [[14, 'entry'], [18, 'payload']]);
});

test('a log no frame has fed gives no view', () => {
  assert.equal(handoffViewOf({ log: createHandoffLog(), sessionId: SESSION_ID }), null);
});

test('the answer of another tool whose result is content blocks leaves a paused handoff paused', (t) => {
  const view = viewAtOnce(t, [
    userMessage({ uuid: 'u1', text: 'go', timestamp: ts(1) }),
    assistantToolUse({ uuid: 'a1', parentUuid: 'u1', messageId: 'msg-1', toolUseId: 'tu-1', name: `mcp__session-watcher__${TURN_SKELETON_TOOL}`, input: {}, timestamp: ts(2) }),
    toolResult({ uuid: 'r1', parentUuid: 'a1', toolUseId: 'tu-1', content: '{"turns":[]}', timestamp: ts(3) }),
    readRow('a2', 'r1', 'tu-2'),
    toolResult({ uuid: 'r2', parentUuid: 'a2', toolUseId: 'tu-2', content: [{ type: 'text', text: 'a line' }], timestamp: ts(4) }),
  ]);

  assert.deepEqual(phaseOf(view), { phase: 'paused', pauseSeq: 2 });
});
