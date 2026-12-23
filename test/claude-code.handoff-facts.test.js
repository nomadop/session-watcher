// test/claude-code.handoff-facts.test.js — the facts the Claude Code reducer states for the automatic handoff, the marks it reads them off (`markers.js`), and what the history and the measurement take of them.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { INPUT_SOURCE, SW_RECORD, TOOL_ANSWER, TOOL_EXECUTION, isFactObservation } from '../lib/handoff-facts.js';
import { REPLAY_FRAME, memberRowInterval } from '../lib/member-rows.js';
import { enumerateDialogueEntities, enumerateDialogueLines, projectDialogue } from '../lib/dialogue-fold.js';
import { loadedLead, quoted } from '../lib/loaded-lead.js';
import { followupTextOf } from '../lib/auto-handoff/load-plan.js';
import { recordOf, WALLET_ALERT_RECORD } from '../lib/auto-handoff/record.js';
import {
  createClaudeCodeObservationReducer, readClaudeCodeRows,
} from '../lib/harness/claude-code/transcript-observation.js';
import { createClaudeCodeDialogueSource } from '../lib/harness/claude-code/dialogue-source.js';
import { createClaudeCodeSourceDriver } from '../lib/harness/claude-code/source-driver.js';
import { createClaudeCodeDialogueProjection } from '../lib/harness/claude-code/history-turn-rules.js';
import {
  ENTRY_NOTE, LOAD_READ_NOTE, MARK_DATA, PAYLOAD_NOTE, RECORD_ROW, loadReadNotesOf, ownToolNameOf,
} from '../lib/harness/claude-code/markers.js';
import {
  assistantObservation, assistantToolUse, chain, compactSummary, observationsOf, pluginPromptRow, queuedNote,
  recordRow, sentNote, skillPayloadRow, toolResult, transcriptBytes, ts, usage, userMessage,
} from './helpers/transcript-fixtures.js';

const OWN = 'mcp__session-watcher__';

const rowsOf = entries => readClaudeCodeRows(transcriptBytes(entries), { atEof: true }).rows;
// Every observation the reducer states, the facts among them.
const reduced = entries => createClaudeCodeObservationReducer().append(rowsOf(entries)).batches.flat();
const ofType = (observations, type) => observations.filter(observation => observation.type === type);
const inputsOf = observations => ofType(observations, INPUT_SOURCE).map(({ sourceOrdinal, source }) => [sourceOrdinal, source]);

const user = (uuid, text, second = 1) => userMessage({ uuid, text, timestamp: ts(second) });
const answer = (uuid, text, second = 2) => assistantObservation({
  uuid, messageId: `m-${uuid}`, blocks: [{ type: 'text', text }], timestamp: ts(second), usage: usage({ input: 2, output: 5, cacheRead: 100 }),
});
const callOf = (uuid, id, name, second = 2) => assistantToolUse({ uuid, messageId: `m-${uuid}`, toolUseId: id, name, input: {}, timestamp: ts(second) });
const resultOf = (uuid, id, isError, second = 3) => toolResult({ uuid, toolUseId: id, content: 'out', isError, timestamp: ts(second) });

const note = (rowUuid, name, data, text = 'note text') => sentNote({ rowUuid, name, data, text, timestamp: ts(4) });

/** A transcript file holding `entries`, a driver over it that has read them, and `append(more)`. */
function liveSource(t, entries) {
  const dir = mkdtempSync(join(tmpdir(), 'sw-cc-facts-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'session.jsonl');
  const lines = list => list.map(entry => `${JSON.stringify(entry)}\n`).join('');
  writeFileSync(path, lines(entries));
  const driver = createClaudeCodeSourceDriver({ sourceLocator: path });
  const first = driver.advance();
  return { driver, first, append: more => appendFileSync(path, lines(more)) };
}

describe('markers', () => {
  test('the marks are this plugin\'s names, and only this plugin\'s own Mod tools read by their bare name', () => {
    assert.deepEqual([ENTRY_NOTE, PAYLOAD_NOTE, LOAD_READ_NOTE, RECORD_ROW],
      ['session-watcher.entry', 'session-watcher.payload', 'session-watcher.loadRead', 'session-watcher.record']);
    assert.deepEqual([
      `${OWN}prepare_handoff`, 'mcp__plugin_session-watcher_session-watcher__prepare_handoff', 'mcp__other__prepare_handoff', 'Read',
    ].map(ownToolNameOf), ['prepare_handoff', 'mcp__plugin_session-watcher_session-watcher__prepare_handoff', 'mcp__other__prepare_handoff', 'Read']);
  });

  test('a kept-read batch gives one note per block, its content the block and its data the file it is', () => {
    const batch = { blocks: [{ key: '/repo/a.js', text: 'A' }, { key: '/repo/b.js', text: 'B' }], reads: 2 };
    assert.deepEqual(loadReadNotesOf(batch), [
      { content: 'A', data: { v: 1, path: '/repo/a.js' } }, { content: 'B', data: { v: 1, path: '/repo/b.js' } },
    ]);
  });
});

describe('calls and their answers', () => {
  test('a proposal row states the execution of its call, under the bare name for this plugin\'s own Mod tool alone', () => {
    const names = [`${OWN}get_turn_skeleton`, `${OWN}prepare_handoff`, 'mcp__other__prepare_handoff', 'Read'];
    const observations = reduced(chain([user('u0', 'go'), ...names.map((name, i) => callOf(`a${i}`, `t${i}`, name))]));

    assert.deepEqual(ofType(observations, TOOL_EXECUTION).map(({ sourceOrdinal, toolUseId, name }) => [sourceOrdinal, toolUseId, name]),
      [[2, 't0', 'get_turn_skeleton'], [3, 't1', 'prepare_handoff'], [4, 't2', 'mcp__other__prepare_handoff'], [5, 't3', 'Read']]);
    assert.deepEqual(ofType(observations, 'tool-use').map(({ name }) => name), names, 'the call itself keeps the name the log gives it');
  });

  test('a result answers the proposal row of its call by its native is_error, and no result answers it after its first success', () => {
    const observations = reduced(chain([
      user('u0', 'go'), callOf('a1', 't1', 'Read'), callOf('a2', 't2', 'Read'),
      resultOf('r1', 't1', true), resultOf('r2', 't1', false), resultOf('r3', 't1', false), resultOf('r4', 't2'), resultOf('r5', 'unproposed'),
    ]));

    assert.deepEqual(ofType(observations, TOOL_ANSWER).map(({ sourceOrdinal, toolUseId, callSeqs, succeeded }) => [sourceOrdinal, toolUseId, callSeqs, succeeded]),
      [[4, 't1', [2], false], [5, 't1', [2], true], [7, 't2', [3], true]]);
  });

  test('a result whose proposal row is on an abandoned branch answers nothing', () => {
    const observations = reduced([
      user('u0', 'go'),
      { ...callOf('a1', 't1', 'Read'), parentUuid: 'u0' },
      { ...user('u2', 'instead'), parentUuid: 'u0' },
      { ...resultOf('r1', 't1'), parentUuid: 'u2' },
    ]);
    assert.deepEqual(ofType(observations, TOOL_EXECUTION), []);
    assert.deepEqual(ofType(observations, TOOL_ANSWER), []);
  });
});

describe('input sources', () => {
  test('a user\'s own row is a user input, and a row the harness feeds back is none', () => {
    const observations = reduced(chain([
      user('u0', 'go'),
      callOf('a1', 't1', 'Skill'),
      resultOf('r1', 't1'),
      skillPayloadRow({ uuid: 's1', sourceToolUseID: 't1', text: 'skill body', timestamp: ts(3) }),
      user('n1', '<task-notification>done</task-notification>'),
    ]));
    assert.deepEqual(inputsOf(observations), [[1, 'user']]);
  });

  test('the sent copy of an entry note is the entry, its queued copy none, and one rowUuid states it once', () => {
    const mark = { rowUuid: 'e1', name: ENTRY_NOTE, data: MARK_DATA, text: 'prepare the handoff', timestamp: ts(2) };
    const queuedOnly = reduced(chain([user('u0', 'go'), queuedNote(mark)]));
    assert.deepEqual(inputsOf(queuedOnly), [[1, 'user']]);

    const sent = reduced(chain([user('u0', 'go'), queuedNote(mark), answer('a1', 'ok'), sentNote(mark), sentNote({ ...mark, uuid: 'e1-again' })]));
    assert.deepEqual(inputsOf(sent), [[1, 'user'], [4, 'entry']]);
  });

  test('a marked payload note is a payload, and an unmarked, foreign or misshapen note is none', () => {
    const observations = reduced(chain([
      note('p1', PAYLOAD_NOTE, MARK_DATA),
      note('p2', null, undefined),
      sentNote({ rowUuid: 'p3', plugin: 'sw-other', name: 'sw-other.entry', data: MARK_DATA, text: 'x', timestamp: ts(4) }),
      note('p4', ENTRY_NOTE, { v: 2 }),
      note('p5', PAYLOAD_NOTE, 'payload'),
      note('p6', LOAD_READ_NOTE, { v: 1 }),
      note('p7', 'session-watcher.unknown', MARK_DATA),
    ]));
    assert.deepEqual(inputsOf(observations), [[1, 'payload']]);
    assert.deepEqual(ofType(observations, 'tool-use'), []);
  });

  test('the classification reads a note\'s marks and never its text', () => {
    const rendered = sentNote({ rowUuid: 'x', text: 'prepare the handoff', timestamp: ts(1) }).rendered[0].content;
    const observations = reduced(chain([
      user('u0', rendered),
      note('e1', ENTRY_NOTE, MARK_DATA, 'the payload of a handoff load'),
      note('p1', PAYLOAD_NOTE, MARK_DATA, 'prepare the handoff'),
    ]));
    assert.deepEqual(inputsOf(observations), [[1, 'user'], [2, 'entry'], [3, 'payload']]);
  });
});

describe('SW Records', () => {
  const wallet = lap => recordOf(WALLET_ALERT_RECORD, { epoch: 0, lap, lamp: 'amber' });

  test('a system row of this plugin\'s record name whose data is a record is an sw-record, and any other none', () => {
    const observations = reduced(chain([
      user('u0', 'go'),
      recordRow({ uuid: 'x1', data: wallet(1), timestamp: ts(2) }),
      recordRow({ uuid: 'x2', data: { ...wallet(2), v: 2 }, timestamp: ts(3) }),
      recordRow({ uuid: 'x3', data: wallet(3), plugin: 'sw-other', name: 'sw-other.record', timestamp: ts(4) }),
      recordRow({ uuid: 'x4', data: wallet(4), name: 'session-watcher.other', timestamp: ts(5) }),
    ]));
    assert.deepEqual(ofType(observations, SW_RECORD).map(({ sourceOrdinal, record }) => [sourceOrdinal, record]), [[2, wallet(1)]]);
  });

  test('a record before a compact stays, one on a rewound branch goes, and the replaced live reading equals a cold read', (t) => {
    const before = chain([
      user('u0', 'go'), answer('a1', 'ok'), recordRow({ uuid: 'x1', data: wallet(1), timestamp: ts(3) }),
      compactSummary({ uuid: 'c1', timestamp: ts(4) }), user('u2', 'on', 5), answer('a2', 'ok', 6),
      recordRow({ uuid: 'x2', data: wallet(2), timestamp: ts(7) }),
    ]);
    const source = liveSource(t, before);
    const lapsOf = facts => ofType(facts, SW_RECORD).map(({ record }) => record.data.lap);
    assert.deepEqual(lapsOf(source.first.facts), [1, 2]);

    const rewound = [{ ...user('u3', 'back', 8), parentUuid: 'c1' }];
    source.append(rewound);
    const frame = source.driver.advance();

    assert.equal(frame.transition, 'replace');
    assert.deepEqual(lapsOf(frame.facts), [1]);
    assert.deepEqual(lapsOf(reduced([...before, ...rewound])), [1]);
  });

  test('a record written after a member was created leaves what its address reads unchanged', async () => {
    const entries = chain([user('u0', 'go'), answer('a1', 'ok'), user('u2', 'more', 3)]);
    const later = [...entries, { ...recordRow({ uuid: 'x1', data: wallet(1), timestamp: ts(30) }), parentUuid: 'u2' }];
    const readOf = async rows => (await createClaudeCodeDialogueSource({ readFile: () => transcriptBytes(rows) }).read('s')).observations;
    const createdAt = Date.parse(ts(10));

    const [before, after] = [await readOf(entries), await readOf(later)];
    assert.deepEqual(after, before);
    assert.deepEqual(memberRowInterval(after, { createdAt }), memberRowInterval(before, { createdAt }));
  });
});

describe('the entry frame', () => {
  const transcript = entryName => chain([
    user('u0', 'go'), answer('a1', 'first'),
    note('e1', entryName, entryName === null ? undefined : MARK_DATA, 'prepare the handoff'),
    answer('a2', 'second', 5), user('u3', 'after', 6),
  ]);

  test('the sent entry note cuts the member and adds no dialogue row, History Turn or measurement batch', (t) => {
    const marked = observationsOf(transcript(ENTRY_NOTE));
    const unmarked = observationsOf(transcript(null));
    const dialogue = createClaudeCodeDialogueProjection();
    const read = (observations) => {
      const { folds } = projectDialogue(observations);
      return { folds, rows: enumerateDialogueEntities(folds), turns: dialogue.groupTurns(enumerateDialogueLines(folds)) };
    };

    assert.deepEqual(memberRowInterval(marked), { from: -Infinity, to: 2 });
    assert.deepEqual(memberRowInterval(unmarked), { from: -Infinity, to: Infinity });
    assert.deepEqual(read(marked), read(unmarked));
    assert.deepEqual(liveSource(t, transcript(ENTRY_NOTE)).first.batches, liveSource(t, transcript(null)).first.batches);
  });

  test('a measurement frame holds no fact of the log, which the frame states beside its batches', (t) => {
    const { first } = liveSource(t, transcript(ENTRY_NOTE));
    assert.deepEqual(first.batches.flat().filter(isFactObservation), []);
    assert.deepEqual(first.facts.map(({ type, sourceOrdinal }) => [type, sourceOrdinal]), [[INPUT_SOURCE, 1], [INPUT_SOURCE, 3], [INPUT_SOURCE, 5]]);
  });
});

describe('kept reads', () => {
  const data = { v: 1, path: '/repo/src/a.js' };
  const text = '/repo/src/a.js (total lines: 2)\n1: const a = 1;\n2: export default a;';
  const kept = { rowUuid: 'k1', name: LOAD_READ_NOTE, data, text, timestamp: ts(2) };

  test('the sent copy of a kept-read note is a replayed read call and its result, once per rowUuid', () => {
    const observations = reduced(chain([queuedNote(kept), sentNote(kept), sentNote({ ...kept, uuid: 'k1-again' })]));

    const pair = observations.map(({ type, sourceOrdinal, toolUseId, name, input, frame, content, isError }) => (
      type === 'tool-use' ? { type, sourceOrdinal, toolUseId, name, input, frame } : { type, sourceOrdinal, toolUseId, content, isError }));
    assert.deepEqual(pair, [
      { type: 'tool-use', sourceOrdinal: 2, toolUseId: 'k1', name: 'read', input: { file_path: data.path }, frame: REPLAY_FRAME },
      { type: 'tool-result', sourceOrdinal: 2, toolUseId: 'k1', content: text, isError: false },
    ]);
  });

  test('a queued, foreign or misshapen note gives no call', () => {
    const observations = reduced(chain([
      queuedNote(kept),
      sentNote({ ...kept, rowUuid: 'k2', plugin: 'sw-other', name: 'sw-other.loadRead' }),
      sentNote({ ...kept, rowUuid: 'k3', data: { v: 1, path: '' } }),
      sentNote({ ...kept, rowUuid: 'k4', data: { v: 2, path: data.path } }),
    ]));
    assert.deepEqual(observations.filter(({ type }) => type === 'tool-use' || type === 'tool-result'), []);
  });

  test('the measurement batches hold the pair and the dialogue leaves it out', (t) => {
    const entries = chain([sentNote(kept), user('u1', 'go', 3), answer('a1', 'ok', 4)]);
    assert.deepEqual(liveSource(t, entries).first.batches[0].map(({ type }) => type), ['tool-use', 'tool-result']);

    const rows = enumerateDialogueEntities(projectDialogue(observationsOf(entries)).folds);
    assert.deepEqual(rows.map(({ kind, sourceOrdinal }) => [kind, sourceOrdinal]), [['body', 2], ['body', 3]]);
  });
});

describe('the follow-up message', () => {
  const submitted = `${loadedLead('tok-1')}\n\n${followupTextOf({ skipped: [], unread: [], skills: [], empty: false }, { resume: true, quote: quoted })}`;
  const texts = observations => ofType(observations, 'text').map(({ role, text }) => [role, text]);

  test('this plugin\'s own prompt reads as the text it submitted and opens a turn', () => {
    const observations = reduced([pluginPromptRow({ uuid: 'f1', text: submitted, timestamp: ts(1) })]);
    assert.deepEqual(texts(observations), [['human', submitted]]);
    assert.equal(ofType(observations, 'turn-boundary').length, 1);
    assert.deepEqual(inputsOf(observations), [[1, 'user']]);
  });

  test('typed words that read like the host\'s frame, and another plugin\'s prompt, keep their text and open a turn', () => {
    const typed = `The session-watcher plugin sent a message:\n${submitted}`;
    const foreign = pluginPromptRow({ uuid: 'f2', text: submitted, plugin: 'sw-other', timestamp: ts(2) });
    const observations = reduced(chain([user('u0', typed), foreign]));
    assert.deepEqual(texts(observations), [['human', typed], ['human', foreign.message.content]]);
    assert.equal(ofType(observations, 'turn-boundary').length, 2);
  });

  test('a live reading gives the prompt as a cold read does', (t) => {
    const source = liveSource(t, [user('u0', 'go')]);
    const row = { ...pluginPromptRow({ uuid: 'f1', text: submitted, timestamp: ts(2) }), parentUuid: 'u0' };
    source.append([row]);
    const live = source.driver.advance().batches.flat();
    const cold = observationsOf([user('u0', 'go'), row]).filter(({ sourceOrdinal }) => sourceOrdinal === 2);
    assert.deepEqual(live, cold);
    assert.deepEqual(texts(live), [['human', submitted]]);
  });

});
