// The capture bound of an auto handoff (`lib/turn-note.js` `captureCurrentEpochTurns`, `lib/session-watcher.js`): the turn skeleton and the note submission take the conversation before the injected entry, the last real working turn included, while a capture with no bound stops at the head of the turn that asks. The watcher is the real DSH composition over a synthetic log; its two short turns fall in one note slot, which the first user message opens.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { composeWatcher } from '../dsh/src/composition.js';
import { openStore, closeStore } from '../lib/store.js';
import { AUTO_HANDOFF_KIND } from '../lib/harness/dsh/auto-entry.js';
import { foldInputOf, reduceDshSnapshot } from '../lib/harness/dsh/transcript-observation.js';
import {
  sessionLog, header, turnStart, userMessage, stepStart, assistantMessage, toolCall, toolResult, stepEnd, turnEnd,
} from './helpers/dsh-events.js';

const USAGE = { inputTokens: 3, outputTokens: 40, totalTokens: 9643, cacheWriteTokens: 9600 };
const readCall = (callId, step, turn) => [
  assistantMessage({ turn, step, toolCalls: [{ id: callId, name: 'read', arguments: '{"file_path":"src/a.js"}' }], usage: USAGE }),
  toolCall({ turn, step, callId, name: 'read', arguments: '{"file_path":"src/a.js"}' }),
  toolResult({ turn, step, callId, text: 'file text' }),
];

// Turn 1 answers after a read; turn 2 reads once, takes the auto entry in front of its second step, and goes on to pull the skeleton: the entry's seq is the bound, and the steps after it are the handoff's own.
function logOf() {
  const events = [
    turnStart({ turn: 1 }), userMessage({ text: 'implement the parser' }),
    stepStart({ turn: 1, step: 1 }), ...readCall('call-1', 1, 1), stepEnd({ turn: 1, step: 1 }),
    stepStart({ turn: 1, step: 2 }), assistantMessage({ turn: 1, step: 2, text: 'parser done', usage: USAGE }), stepEnd({ turn: 1, step: 2 }), turnEnd({ turn: 1 }),
    turnStart({ turn: 2 }), userMessage({ text: 'now the printer' }),
    stepStart({ turn: 2, step: 1 }), ...readCall('call-2', 1, 2), stepEnd({ turn: 2, step: 1 }),
    stepStart({ turn: 2, step: 2 }),
    userMessage({ text: 'handoff instructions', kind: AUTO_HANDOFF_KIND }),
  ];
  const entry = events.length - 1;
  events.push(
    assistantMessage({ turn: 2, step: 2, toolCalls: [{ id: 'call-3', name: 'get_turn_skeleton' }], usage: USAGE }),
    toolCall({ turn: 2, step: 2, callId: 'call-3', name: 'get_turn_skeleton' }),
    toolResult({ turn: 2, step: 2, callId: 'call-3', text: '{}' }), stepEnd({ turn: 2, step: 2 }), turnEnd({ turn: 2 }),
  );
  const log = sessionLog(events);
  return { events: log, entry, heads: log.filter(event => event.data?.source?.kind === 'user').map(event => event.seq) };
}

// The watcher over `events`, the log read at each capture so a scenario can grow it between two.
function watcherOver(events) {
  const dir = mkdtempSync(join(tmpdir(), 'sw-auto-capture-'));
  const store = openStore(join(dir, 'store.sqlite'));
  const session = header({ id: 's-auto-capture' });
  const { watcher } = composeWatcher({
    sessionId: session.id, cwd: session.cwd, store, turnNotesRoot: join(dir, 'turn-notes'),
    readSession: async () => ({ session, inheritedEventCount: 0, events: events() }), cacheTtl: () => null,
  });
  return { watcher, store, dispose: () => { closeStore(store); rmSync(dir, { recursive: true, force: true }); } };
}

const headsOf = skeleton => [...readFileSync(skeleton.skeleton_path, 'utf8').matchAll(/^T\s+(\d+) \| U/gm)].map(match => Number(match[1]));
const slotsOf = skeleton => [...readFileSync(skeleton.notes_path, 'utf8').matchAll(/^## NOTE\[(\d+)\]/gm)].map(match => Number(match[1]));

const toolRowOf = skeleton => readFileSync(skeleton.skeleton_path, 'utf8').match(/^ +\| A×\d+ · (\d+) tools/m)[1];

test('a bound at the injected entry keeps the last working turn and its rows, which an unbounded capture stops short of as the turn that asks', async () => {
  const { events, entry, heads } = logOf();
  const { watcher, dispose } = watcherOver(() => events);
  try {
    const manual = await watcher.getTurnSkeleton();
    assert.deepEqual(headsOf(manual), [heads[0]], 'the unbounded capture ends before the head of the turn that asks');
    assert.deepEqual(slotsOf(manual), [heads[0]]);
    assert.equal(toolRowOf(manual), '1');
    const bounded = await watcher.getTurnSkeleton({ upTo: entry });
    assert.deepEqual(headsOf(bounded), heads);
    assert.deepEqual(slotsOf(bounded), [heads[0]], 'the two short turns are one slot');
    assert.equal(toolRowOf(bounded), '2', 'the call that read before the entry is a call of the slot');
    assert.doesNotMatch(readFileSync(bounded.skeleton_path, 'utf8'), /get_turn_skeleton/, 'the handoff\'s own steps are no part of the capture');
  } finally {
    dispose();
  }
});

test('the bounded capture is stable while the log grows past the entry, and a submission against the same bound commits both turns', async () => {
  const { events, entry, heads } = logOf();
  let log = events.slice(0, entry + 1);
  const { watcher, store, dispose } = watcherOver(() => log);
  try {
    const first = await watcher.getTurnSkeleton({ upTo: entry });
    log = events;
    const second = await watcher.getTurnSkeleton({ upTo: entry });
    assert.equal(second.snapshot_id, first.snapshot_id, 'the steps appended after the entry move nothing');
    writeFileSync(second.notes_path, `## NOTE[${heads[0]}]\nparser: read a.js, done; printer: read a.js\n`);
    const committed = await watcher.submitTurnNotes({ snapshot_id: first.snapshot_id }, { upTo: entry });
    assert.equal(committed.committed, true, JSON.stringify(committed));
    const rows = Object.fromEntries(store.listTurnNotes('s-auto-capture').map(row => [row.anchorUuid, row]));
    assert.deepEqual(Object.keys(rows).sort(), heads.map(String).sort(), 'a record for each user message');
    assert.equal(rows[heads[0]].note, 'parser: read a.js, done; printer: read a.js');
    assert.equal(rows[heads[1]].note, null);
    assert.equal(rows[heads[1]].uText, 'now the printer');
    const stale = await watcher.submitTurnNotes({ snapshot_id: first.snapshot_id });
    assert.equal(stale.error, 'stale_snapshot', 'a submission with no bound sees the capture without the last turn');
  } finally {
    dispose();
  }
});

test('the entry opens no Turn and no measurement turn: it is a harness text the measurement never sees, so the Turns are the user\'s own and the measurement turn count is the user messages\'', () => {
  const { events, entry, heads } = logOf();
  assert.deepEqual(foldInputOf(events[entry]).observations, [], 'the measurement input of a message of the entry\'s kind has no observation');
  const { observations } = reduceDshSnapshot(events);
  assert.equal(observations.filter(observation => observation.type === 'turn-boundary').length, heads.length, 'a turn boundary opens each measurement turn, and only a user message gives one');
  assert.deepEqual(observations.filter(observation => observation.type === 'text' && observation.role === 'human').map(observation => observation.sourceOrdinal), heads, 'a human line, which a Turn Head is, is the user\'s own only');
  assert.deepEqual(observations.filter(observation => observation.sourceOrdinal === entry).map(observation => [observation.type, observation.role]), [['text', 'harness']]);
});
