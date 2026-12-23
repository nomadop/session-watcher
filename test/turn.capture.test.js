// test/turn.capture.test.js — Turn Note capture: the current-epoch suffix, the note slots and Turns it holds, the skeleton a
// producer writes into, the notes-document grammar, the snapshot fingerprint, and the Turn Record rows a submission writes.
//
// The pure cases drive shared capture with a SYNTHETIC rule list bound to the shared projection, and supply each tool
// line's `resourceKeys` directly: resolving a native input is not shared capture's job, and it reads only the field a
// pair is handed. A capture stops before the call that pulls the skeleton (`pull`), a handoff frame, so a fixture with no
// such call is held to its end. The cases that need a real Adapter use the Claude Code or the DSH one. The three cases at the end drive the real in-process
// turn service, because what they pin is the ORDER of a validation against a file write.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  ABSORB, AGG_PATH_CAP, PASS, buildSearchTerms, buildSkeleton, groupSlots, groupTurns,
  parseNoteSections, readNoteDrafts, renderNoteSections, slotKeysOf, snapshotDigest, storedUText,
} from '../lib/turn.js';
import {
  buildTurnNoteRows, captureCurrentEpochTurns, captureIsPersistable, collectNoteIssues, storedSlotNotes,
} from '../lib/turn-note.js';
import { enumerateDialogueLines, projectDialogue } from '../lib/dialogue-fold.js';
import { createClaudeCodeDialogueProjection } from '../lib/harness/claude-code/history-turn-rules.js';
import { createClaudeCodeDialogueSource } from '../lib/harness/claude-code/dialogue-source.js';
import { createDshDialogueProjection } from '../lib/harness/dsh/history-turn-rules.js';
import { reduceDshSnapshot } from '../lib/harness/dsh/transcript-observation.js';
import { DEFAULT_CTP, SEALED_HEAD_MARK, SLOT_SEGMENTATION, U_TEXT_TOKENS } from '../lib/constants.js';
import { cueText } from '../lib/cue.js';
import { charsToTokens } from '../lib/token-estimate.js';
import { bootTestServer } from './helpers/server-boot.js';
import {
  assistantObservation, assistantToolUse, chain, compactSummary, observationsOf, toolResult, ts, usage,
  userMessage,
} from './helpers/transcript-fixtures.js';
import {
  assistantMessage, sessionLog, stepStart, turnStart, userMessage as dshUserMessage,
} from './helpers/dsh-events.js';

// The same synthetic composition shape a real one has: a visible-line rule, then a tool rule that heads a question
// whose answer the pair holds.
const RULES = [
  (line) => {
    if (line.kind !== 'visible' || line.message.role !== 'human') return PASS;
    const text = String(line.message.text);
    if (text.startsWith('ACK:')) return { kind: 'ACK', text: text.slice(4) };
    if (text.startsWith('ABSORB:')) return ABSORB;
    return { kind: 'HEAD', text };
  },
  (line) => {
    if (line.kind !== 'tool' || line.tool.name !== 'Ratify' || line.tool.resultSourceOrdinal == null) return PASS;
    return { kind: 'HEAD', text: String(line.tool.result ?? '') };
  },
];

// A synthetic Dialogue Adapter over the shared projection: capture takes the Adapter's operations, so this is what a
// composition hands it.
const PROJECTION = {
  project: (observations) => ({ folds: projectDialogue(observations).folds }),
  groupTurns: (lines) => groupTurns(lines, RULES),
  groupSlots: (lines, input) => groupSlots(lines, RULES, input),
};

// A natural length of one main call at every tier cuts every gap, so the slots show every gap of a log.
const EVERY_GAP = {
  naturalLengths: { user: 1, hostStop: 1, distinct: 1, indistinct: 1 }, lookbackShare: 4, cueChars: SLOT_SEGMENTATION.cueChars,
};

const capture = (entries, input = {}) => captureCurrentEpochTurns({
  observations: observationsOf(entries), dialogueProjection: PROJECTION, ...input,
});
const skeletonOf = (entries, input) => buildSkeleton(capture(entries, input), 'sess-A');
const linesOf = skeleton => skeleton.split('\n');
const shapeOf = ({ slots }) => slots.map(slot => [slot.key, slot.end]);

const ask = (uuid, second, text) => userMessage({ uuid, text, timestamp: ts(second) });
const say = (uuid, second, text) => assistantObservation({
  uuid, messageId: `m-${uuid}`, timestamp: ts(second), blocks: [{ type: 'text', text }],
});
const sayWithUsage = (uuid, second, text) => assistantObservation({
  uuid, messageId: `m-${uuid}`, timestamp: ts(second), blocks: [{ type: 'text', text }], usage: usage({ input: 2, output: 5, cacheRead: 10_000 }),
});
// The call that pulls the skeleton, by the name a Claude Code log carries: the row a capture stops before.
const SKELETON_TOOL = 'mcp__plugin_session-watcher_session-watcher__get_turn_skeleton';
const pull = (uuid, second, name = SKELETON_TOOL) => assistantToolUse({
  uuid, messageId: `m-${uuid}`, toolUseId: `tu-${uuid}`, name, input: {}, timestamp: ts(second),
});
// A Turn Record as the Store lists it.
const record = (anchorUuid, over = {}) => ({
  sourceSessionId: 'sess-R', anchorUuid, uText: `stored words of ${anchorUuid}`, uOriginalChars: 500,
  note: `stored note of ${anchorUuid}`, searchTerms: '', sourceTimestamp: 777, slotEnd: null, ...over,
});

// Shared path-cue fixtures supply `resourceKeys` directly; a value is one key or the pair's whole list.
const keysOf = (keys = {}) => pair => (Object.hasOwn(keys, pair.toolUseId) ? [].concat(keys[pair.toolUseId]) : []);

// ── The current-epoch suffix ───────────────────────────────────────────────────

describe('the Epoch of a capture', () => {
  test('without an epoch-boundary the whole log is the Epoch up to the call that pulls the skeleton, the Turn that asks inside it', () => {
    const entries = chain([ask('u1', 1, '第一问'), say('a1', 2, '第一答'), ask('u2', 3, '当前 handoff turn'), pull('p1', 4)]);
    assert.ok(!observationsOf(entries).some(o => o.type === 'epoch-boundary'), 'fixture self-proof: there is no epoch boundary');
    const { turns, slots } = capture(entries);
    assert.deepEqual(turns.map(t => t.cleanedU), ['第一问', '当前 handoff turn']);
    assert.deepEqual(shapeOf({ slots }), [[1, 3]]);
  });

  test('a log with no call that pulls the skeleton is held to its end', () => {
    const { turns, entities } = capture(chain([ask('u1', 1, '第一问'), say('a1', 2, '第一答'), ask('u2', 3, '最后一问')]));
    assert.deepEqual(turns.map(t => t.cleanedU), ['第一问', '最后一问']);
    assert.deepEqual(entities.map(entity => entity.sourceOrdinal), [1, 2, 3]);
  });

  test('only what follows the last epoch-boundary, the ordinals still those of the physical rows', () => {
    const entries = [
      ...chain([ask('u-pre', 1, 'pre-compact-u'), sayWithUsage('a-pre', 2, 'pre-compact-a')]),
      ...chain([
        compactSummary({ uuid: 'c-sum', timestamp: ts(3), text: 'summary of the epoch' }),
        ask('u-post', 4, 'post-compact-u'), say('a-post', 5, 'post-compact-a'), ask('u-cur', 6, 'current-handoff-u'), pull('p1', 7),
      ]),
    ];
    const { turns, slots, entities } = capture(entries);
    assert.deepEqual(turns.map(t => [t.cleanedU, t.sourceOrdinal]), [['post-compact-u', 4], ['current-handoff-u', 6]]);
    assert.deepEqual(shapeOf({ slots }), [[4, 6]]);
    assert.deepEqual(entities.map(entity => entity.sourceOrdinal), [4, 5, 6]);
  });

  test('every epoch-boundary counts, and the last one is the start', () => {
    const entries = [
      ...chain([ask('r1', 1, 'epoch one ask'), sayWithUsage('a1', 2, 'epoch one answer')]),
      ...chain([compactSummary({ uuid: 'c1', timestamp: ts(3) }), ask('u2', 4, 'epoch two ask')]),
      ...chain([
        compactSummary({ uuid: 'c2', timestamp: ts(5) }), ask('u3', 6, 'epoch three ask'), say('a3', 7, 'answered'),
        ask('u4', 8, 'current handoff'), pull('p1', 9),
      ]),
    ];
    assert.equal(observationsOf(entries).filter(o => o.type === 'epoch-boundary').length, 2);
    const { turns, slots } = capture(entries);
    assert.deepEqual(turns.map(t => t.cleanedU), ['epoch three ask', 'current handoff']);
    assert.deepEqual(slotKeysOf(slots), ['6']);
  });

  test('a log that starts at the call that pulls the skeleton holds nothing, and neither does an empty log', () => {
    const only = capture(chain([pull('p1', 1)]));
    assert.deepEqual([only.turns, only.slots, only.entities], [[], [], []]);
    const none = captureCurrentEpochTurns({ observations: [], dialogueProjection: PROJECTION });
    assert.deepEqual([none.turns, none.slots, none.entities], [[], [], []]);
  });

  test('the bound is the first call of the skeleton or the preparation: the rows strictly before it are held, the last working turn included', () => {
    const work = [ask('u1', 1, 'first'), say('a1', 2, 'one'), ask('u2', 3, 'second'), say('a2', 4, 'two')];
    for (const name of [SKELETON_TOOL, 'prepare_handoff', 'mcp__plugin_session-watcher_session-watcher__prepare_handoff']) {
      const held = capture(chain([...work, pull('p1', 5, name), say('a3', 6, 'after'), pull('p2', 7)]));
      assert.deepEqual(held.turns.map(t => t.cleanedU), ['first', 'second'], name);
      assert.deepEqual(held.entities.map(entity => entity.sourceOrdinal), [1, 2, 3, 4], name);
      assert.deepEqual(shapeOf(held), [[1, 4]], name);
    }
  });

  test('a call that pulled the skeleton in an earlier Epoch bounds nothing of the last one', () => {
    const entries = [
      ...chain([ask('u1', 1, 'before the first compaction'), sayWithUsage('a1', 2, 'a call with usage'), pull('p1', 3)]),
      ...chain([ask('root', 4, 'opens the second epoch'), sayWithUsage('a2', 5, 'in the second epoch'), say('a2b', 6, 'still in it')]),
    ];
    assert.equal(observationsOf(entries).filter(o => o.type === 'epoch-boundary').length, 1, 'fixture self-proof: one boundary');
    const held = capture(entries);
    assert.deepEqual(held.turns.map(t => t.sourceEntryId), ['root']);
    assert.deepEqual(shapeOf(held), [[4, 6]]);
  });

  describe('the row that opens an Epoch', () => {
    // A new root row emits the epoch-boundary and the turn-boundary on one row.
    const epochs = (...rest) => [
      ...chain([ask('u1', 1, 'before the compaction'), sayWithUsage('a1', 2, 'a call with usage')]),
      ...chain([ask('root', 3, 'opens the epoch'), ...rest]),
    ];

    test('an Epoch that is only that row holds it, and nothing of the Epoch before', () => {
      const held = capture(epochs());
      assert.deepEqual(held.turns.map(t => t.sourceOrdinal), [3]);
      assert.deepEqual(held.entities.map(entity => entity.sourceOrdinal), [3]);
    });

    test('a capture holds the rows of the last Epoch, keyed by their physical rows', () => {
      const held = capture(epochs(say('a2', 4, 'answer in the new epoch'), ask('u-cur', 5, 'the Turn that asks'), pull('p1', 6)));
      assert.deepEqual(held.turns.map(t => t.sourceOrdinal), [3, 5]);
      assert.deepEqual(shapeOf(held), [[3, 5]]);
    });
  });
});

// ── The heads of a capture ─────────────────────────────────────────────────────

describe('the heads of a capture', () => {
  // 1 u1 · 2 q1 (tu1) · 3 q2 (tu2) · 4 answer to q2 · 5 answer to q1: the answers come in the other order.
  const parallelQuestions = () => chain([
    ask('u1', 1, '同时问两件事'),
    assistantToolUse({ uuid: 'q1', messageId: 'm1', toolUseId: 'tu1', name: 'Ratify', input: {}, timestamp: ts(2) }),
    assistantToolUse({ uuid: 'q2', messageId: 'm1', toolUseId: 'tu2', name: 'Ratify', input: {}, timestamp: ts(3) }),
    toolResult({ uuid: 'r2', toolUseId: 'tu2', content: '第二件的答复', timestamp: ts(4) }),
    toolResult({ uuid: 'r1', toolUseId: 'tu1', content: '第一件的答复', timestamp: ts(5) }),
  ]);

  test('are ordered by their ordinal, not by line order, and the call that pulls the skeleton is no head', () => {
    const entries = [...parallelQuestions(), ...chain([ask('u2', 6, '当前 handoff turn'), pull('p1', 7)])];
    const lines = enumerateDialogueLines(PROJECTION.project(observationsOf(entries)).folds);
    assert.deepEqual(PROJECTION.groupTurns(lines).map(turn => turn.sourceOrdinal), [1, 5, 4, 6],
      'fixture self-proof: in line order the answer to the first question comes after the answer to the second');
    const { turns } = capture(entries);
    assert.deepEqual(turns.map(turn => [turn.sourceOrdinal, turn.sourceEntryId, turn.cleanedU]), [
      [1, 'u1', '同时问两件事'], [4, 'r2', '第二件的答复'], [5, 'r1', '第一件的答复'], [6, 'u2', '当前 handoff turn'],
    ]);
    assert.deepEqual(turns.map(turn => turn.lines.map(line => line.sourceEntryId)), [['u1'], ['q2'], ['q1'], ['u2']]);
  });

  test('the rows after the call that pulls the skeleton do not change the capture', () => {
    const entries = [...parallelQuestions(), ...chain([pull('p1', 6)])];
    const before = capture(entries);
    const grown = capture([...entries, { ...say('a1', 7, '当前 turn 续写的输出'), parentUuid: 'p1' }]);
    assert.equal(snapshotDigest(grown), snapshotDigest(before));
    assert.deepEqual(slotKeysOf(grown.slots), slotKeysOf(before.slots));
  });
});

// ── Stored boundaries ──────────────────────────────────────────────────────────

describe('the stored boundaries of a capture', () => {
  const entries = () => chain([
    ask('u1', 1, 'first ask'), say('a1', 2, 'one'), say('a2', 3, 'two'), ask('u2', 4, 'second ask'), say('a3', 5, 'three'),
    pull('p1', 6),
  ]);

  test('a stored record with a note freezes the slot at its anchor, and the slot carries the record', () => {
    const stored = record('u1', { slotEnd: 3 });
    const { slots } = capture(entries(), { records: [stored], params: EVERY_GAP });
    assert.deepEqual(slots.map(slot => [slot.key, slot.end, slot.frozen]), [[1, 3, true], [4, 5, false]]);
    assert.equal(slots[0].stored, stored);
    assert.equal('stored' in slots[1], false);
  });

  test('a record with no note holds no slot, and one that is not on the active path is ignored', () => {
    const { slots } = capture(entries(), { records: [record('u1', { note: null, slotEnd: 3 }), record('elsewhere', { slotEnd: 3 })], params: EVERY_GAP });
    assert.deepEqual(slots.map(slot => slot.frozen), [false, false, false]);
  });

  test('only records inside the Epoch and before the bound count: one before the last boundary, one at the bound and one after it are ignored', () => {
    const log = [
      ...chain([ask('u-pre', 1, 'before the compaction'), sayWithUsage('a-pre', 2, 'a call with usage')]),
      ...chain([ask('root', 3, 'opens the epoch'), say('a-new', 4, 'answer'), pull('p1', 5), ask('u-after', 6, 'after the skeleton')]),
    ];
    const before = record('u-pre', { slotEnd: 2 });
    const atBound = record('p1', { slotEnd: 5 });
    const after = record('u-after', { slotEnd: 6 });
    const inside = record('root', { slotEnd: 4 });
    const ignored = capture(log, { records: [before, atBound, after] });
    assert.deepEqual(ignored.slots.map(slot => [slot.key, slot.end, slot.frozen]), [[3, 4, false]]);
    const frozen = capture(log, { records: [before, atBound, after, inside] });
    assert.deepEqual(frozen.slots.map(slot => [slot.key, slot.end, slot.frozen]), [[3, 4, true]]);
    assert.equal(frozen.slots[0].stored, inside);
  });

  test('the sealed rows are handed through, as a set', () => {
    assert.deepEqual(capture(entries(), { sealedSeqs: [2, 5] }).sealed, new Set([2, 5]));
    assert.deepEqual(capture(entries()).sealed, new Set());
  });
});

// ── Persistability ─────────────────────────────────────────────────────────────

describe('captureIsPersistable', () => {
  test('identity, time and uniqueness of every record the capture writes, over real captures', () => {
    const clean = [ask('u1', 1, 'a'), say('a1', 2, 'one'), ask('u2', 3, 'b'), say('a2', 4, 'two')];
    assert.equal(captureIsPersistable(capture(clean)), true);
    assert.equal(captureIsPersistable({ turns: [], slots: [] }), true);
    assert.equal(captureIsPersistable(capture(chain([ask(null, 1, 'no identity'), say('a1', 2, 'one')]))), false);
    assert.equal(captureIsPersistable(capture(chain([ask('u1', 1, 'no time'), say('a1', 2, 'one')]).map((entry, index) =>
      (index === 0 ? { ...entry, timestamp: undefined } : entry)))), false);
    assert.equal(captureIsPersistable(capture(chain([ask('dup', 1, 'first'), say('a1', 2, 'one'), ask('dup', 3, 'second'), say('a2', 4, 'two')]))), false);
  });

  test('a slot opened on a model call is judged on that row\'s identity and time', () => {
    assert.equal(captureIsPersistable(capture(chain([say('a1', 1, 'one'), say('a2', 2, 'two')]))), true);
    assert.equal(captureIsPersistable(capture(chain([say(null, 1, 'one'), say('a2', 2, 'two')]))), false);
  });

  test('a slot head and the Turn on its anchor are one record, a second Turn on that anchor is not, a Turn elsewhere is its own', () => {
    const turn = (sourceEntryId, timestamp = 10) => ({ sourceEntryId, timestamp, sourceOrdinal: 1 });
    const slot = (anchor, extra = {}) => ({ frozen: false, head: { sourceEntryId: anchor, timestamp: 10 }, ...extra });
    assert.equal(captureIsPersistable({ turns: [turn('a')], slots: [slot('a')] }), true);
    assert.equal(captureIsPersistable({ turns: [turn('a'), turn('a')], slots: [slot('a')] }), false);
    assert.equal(captureIsPersistable({ turns: [turn('b')], slots: [slot('a')] }), true);
    assert.equal(captureIsPersistable({ turns: [], slots: [slot('a'), slot('a')] }), false);
    assert.equal(captureIsPersistable({ turns: [turn('a', null)], slots: [] }), false);
  });

  test('a frozen slot is judged on its stored anchor, not on the row its head reads now', () => {
    const frozen = { frozen: true, stored: { anchorUuid: 'stored', sourceTimestamp: 5 }, head: { sourceEntryId: 'row', timestamp: 10 } };
    const turn = (sourceEntryId, timestamp = 10) => ({ sourceEntryId, timestamp, sourceOrdinal: 1 });
    assert.equal(captureIsPersistable({ turns: [turn('stored')], slots: [frozen] }), true);
    assert.equal(captureIsPersistable({ turns: [turn('row')], slots: [frozen] }), true, 'the Turn on the head row is a record of its own');
    assert.equal(captureIsPersistable({ turns: [], slots: [frozen, { frozen: false, head: { sourceEntryId: 'stored', timestamp: 10 } }] }), false);
  });
});

// ── The skeleton ───────────────────────────────────────────────────────────────

// A physical log row is not a dialogue row: meta rows and tool_result rows take an ordinal and produce no line. The
// skeleton fixtures keep that gap on purpose, because T is right only as the absolute file row, never as an index.
const lastUuid = (entries) => (entries.length ? entries[entries.length - 1].uuid : null);
const padTo = (entries, ordinal, tag) => {
  while (entries.length < ordinal) {
    entries.push(userMessage({
      uuid: `${tag}-meta-${entries.length}`, parentUuid: lastUuid(entries),
      text: 'meta', timestamp: ts(0), extra: { isMeta: true },
    }));
  }
  return entries;
};

// A carrying Turn (an ABSORB interrupt row inside it) and a bare command Turn, then both heads follow the 12 padding rows.
const skeletonEntries = (answer) => {
  const e = padTo([], 12, 'sk');
  e.push(userMessage({ uuid: 'sk-u1', parentUuid: lastUuid(e), text: '第一个问题', timestamp: ts(1) }));
  e.push(assistantObservation({ uuid: 'sk-a1', parentUuid: lastUuid(e), messageId: 'sk-m1', timestamp: ts(2),
    blocks: [{ type: 'text', text: answer }] }));
  e.push(userMessage({ uuid: 'sk-i1', parentUuid: lastUuid(e), text: 'ABSORB:[Request interrupted by user]', timestamp: ts(3) }));
  e.push(assistantObservation({ uuid: 'sk-a2', parentUuid: lastUuid(e), messageId: 'sk-m2', timestamp: ts(4),
    blocks: [{ type: 'text', text: '续答' }] }));
  e.push(userMessage({ uuid: 'sk-c1', parentUuid: lastUuid(e), text: '/clear', timestamp: ts(5) }));
  return e;
};

describe('buildSkeleton', () => {
  test('a block per slot: the head row, the rows by their own T, the aggregate row and the NOTE slot keyed by the head', () => {
    assert.equal(skeletonOf(skeletonEntries('回答')), [
      'CONTEXT EPOCH  session sess-A   notes 1',
      '',
      'T   13 | U   : 第一个问题',
      'T   14 | A   : 回答',
      'T   15 | U   : ABSORB:[Request interrupted by user]',
      'T   16 | A   : 续答',
      'T   17 | U   : /clear',
      '      | A×2',
      '      | NOTE[13]: ____',
    ].join('\n'));
  });

  test('every slot gets an aggregate row and a NOTE slot, whatever its rows are', () => {
    const entries = chain([ask('u1', 1, '第一问'), say('a1', 2, '答'), ask('u2', 3, '第二问'), say('a2', 4, '答')]);
    const skeleton = skeletonOf(entries, { params: EVERY_GAP });
    assert.match(skeleton, /^CONTEXT EPOCH {2}session sess-A {3}notes 2\n\nT /);
    assert.equal((skeleton.match(/NOTE\[\d+\]: ____/g) || []).length, 2);
    assert.equal((skeleton.match(/^ {6}\| A×1$/gm) || []).length, 2);
  });

  test('a capture with no main call holds no block, though its Turns are still captured', () => {
    const grouped = capture([ask('c1', 1, '/clear')]);
    assert.deepEqual(grouped.turns.map(turn => turn.cleanedU), ['/clear']);
    assert.equal(buildSkeleton(grouped, 'sess-A'), 'CONTEXT EPOCH  session sess-A   notes 0');
  });

  test('a row that is not a head and an interrupt row are listed by their source text, an absorbed row never as empty', () => {
    const skeleton = skeletonOf(skeletonEntries('回答'));
    assert.ok(skeleton.includes('[Request interrupted by user]'));
    assert.equal((skeleton.match(/NOTE\[\d+\]: ____/g) || []).length, 1);
  });

  describe('the head row', () => {
    test('an assistant head prints the cue of its main call, and the sampling leaves the head\'s own row out', () => {
      const skeleton = skeletonOf(chain([say('a1', 1, '回答一'), say('a2', 2, 'F'.repeat(200) + 'x'.repeat(200)), say('a3', 3, 'y'.repeat(200) + 'L'.repeat(200))]));
      assert.deepEqual(linesOf(skeleton).slice(2), [
        `T    1 | A   : ${cueText('回答一', 60)}`,
        `T    2 | A   : ${'F'.repeat(128)}…`,
        `T    3 | A   : …${'L'.repeat(128)}`,
        '      | A×3',
        '      | NOTE[1]: ____',
      ], 'the first row left is cut at its head and the last at its tail, as if the head row were not there');
    });

    test('a delegated task opens the first note slot as an arrival, not a History Turn', () => {
      const log = sessionLog([
        turnStart(), stepStart(),
        dshUserMessage({ text: 'Agent lead sent a message: Check the parser.', kind: 'agent-message', form: 'relay' }),
        dshUserMessage({ text: 'Workspace context.', kind: 'runtime-context' }),
        assistantMessage({ text: 'I found the failing case.' }),
      ]);
      const grouped = captureCurrentEpochTurns({
        observations: reduceDshSnapshot(log).observations, dialogueProjection: createDshDialogueProjection(),
      });
      assert.deepEqual(linesOf(buildSkeleton(grouped, 'sess-D')).slice(2), [
        'T    2 | H   : "Agent lead sent a message: Check the parser."',
        'T    4 | A   : I found the failing case.',
        '      | A×1',
        '      | NOTE[2]: ____',
      ]);
      assert.deepEqual(grouped.turns, []);
    });

    test('a message the host delivered heads a slot as an H row with its cue, and the others it delivered are not listed', () => {
      const log = sessionLog([
        turnStart({ turn: 0 }), dshUserMessage({ text: 'Run the checks.' }), stepStart({ turn: 0 }),
        assistantMessage({ text: 'Running them.', turn: 0 }),
        dshUserMessage({ text: 'Two failures.', kind: 'subagent-report' }), dshUserMessage({ text: 'A second report.', kind: 'subagent-report' }),
        assistantMessage({ text: 'Fixing them.', turn: 1, step: 2 }),
      ]);
      const grouped = captureCurrentEpochTurns({
        observations: reduceDshSnapshot(log).observations, dialogueProjection: createDshDialogueProjection(), params: EVERY_GAP,
      });
      assert.deepEqual(linesOf(buildSkeleton(grouped, 'sess-D')), [
        'CONTEXT EPOCH  session sess-D   notes 2',
        '',
        'T    1 | U   : Run the checks.',
        'T    3 | A   : Running them.',
        '      | A×1',
        '      | NOTE[1]: ____',
        '',
        `T    4 | H   : ${cueText('Two failures.', 60)}`,
        'T    6 | A   : Fixing them.',
        '      | A×1',
        '      | NOTE[4]: ____',
      ]);
    });

    test('a message the host delivered that heads no slot is neither listed nor counted', () => {
      const log = sessionLog([
        turnStart(), dshUserMessage({ text: 'Go.' }), stepStart(),
        assistantMessage({ text: 'One.', turn: 1 }), dshUserMessage({ text: 'MID-REPORT', kind: 'subagent-report' }),
        assistantMessage({ text: 'Two.', turn: 1, step: 2 }),
      ]);
      const grouped = captureCurrentEpochTurns({
        observations: reduceDshSnapshot(log).observations, dialogueProjection: createDshDialogueProjection(),
      });
      const skeleton = buildSkeleton(grouped, 'sess-D');
      assert.ok(!skeleton.includes('MID-REPORT'));
      assert.match(skeleton, /^ {6}\| A×2$/m);
      assert.equal(grouped.slots[0].entities.some(entity => entity.role === 'harness'), true, 'the row is a row of the slot all the same');
    });

    test('a sealed head prints its ordinal and the mark in place of its cue, and a sealed row is not sampled', () => {
      const entries = chain([say('a1', 1, 'SEALED HEAD TEXT'), say('a2', 2, 'F'.repeat(200) + 'x'.repeat(200)), say('a3', 3, 'SEALED LAST')]);
      const skeleton = skeletonOf(entries, { sealedSeqs: [1, 3] });
      assert.equal(linesOf(skeleton)[2], `T    1 | A   : ${SEALED_HEAD_MARK}`);
      assert.ok(!skeleton.includes('SEALED HEAD TEXT') && !skeleton.includes('SEALED LAST'));
      assert.match(skeleton, /^T +2 \| A {3}: …x{128}$/m, 'with the sealed rows out the one left is the last and takes its tail');
      assert.ok(!skeleton.includes('F'.repeat(10)));
      assert.match(skeleton, /^ {6}\| A×3$/m, 'a sealed row is still a row of the block');
    });

    test('a sealed message the host delivered prints the mark on an H row, a sealed user head its words', () => {
      const log = sessionLog([
        turnStart({ turn: 0 }), dshUserMessage({ text: 'Run the checks.' }), stepStart({ turn: 0 }),
        assistantMessage({ text: 'Running them.', turn: 0 }),
        dshUserMessage({ text: 'Two failures.', kind: 'subagent-report' }),
        assistantMessage({ text: 'Fixing them.', turn: 1, step: 2 }),
      ]);
      const rows = linesOf(buildSkeleton(captureCurrentEpochTurns({
        observations: reduceDshSnapshot(log).observations, dialogueProjection: createDshDialogueProjection(),
        params: EVERY_GAP, sealedSeqs: [1, 4],
      }), 'sess-D'));
      assert.ok(rows.includes(`T    4 | H   : ${SEALED_HEAD_MARK}`));
      assert.ok(rows.includes('T    1 | U   : Run the checks.'));
    });

    test('a frozen head that holds no cue prints its ordinal alone, and a frozen slot with no rows still has its block', () => {
      const entries = chain([
        ask('u1', 1, 'ask'),
        assistantToolUse({ uuid: 'a1', messageId: 'm1', toolUseId: 'tu1', name: 'Read', input: { file_path: 'lib/store.js' }, timestamp: ts(2) }),
        toolResult({ uuid: 'r1', toolUseId: 'tu1', content: 'ok', timestamp: ts(3) }),
        say('a2', 4, 'done'),
      ]);
      // A record anchored on the result row: no body or call stands on it.
      const grouped = capture(entries, { records: [record('r1', { slotEnd: 4 })] });
      assert.deepEqual(grouped.slots.map(slot => [slot.key, slot.frozen, slot.head.cue]), [[3, true, null]]);
      assert.deepEqual(linesOf(buildSkeleton(grouped, 'sess-A')).slice(2), [
        'T    3 | A   :', 'T    4 | A   : done', '      | A×1', '      | NOTE[3]: ____',
      ]);
      const empty = { turns: [], sealed: new Set(), slots: [{ key: 7, end: 9, entities: [], frozen: true, sealedHead: false, head: { kind: 'assistant', sourceOrdinal: 7, cue: null } }] };
      assert.deepEqual(linesOf(buildSkeleton(empty, 'sess-A')).slice(2), ['T    7 | A   :', '      | A×0', '      | NOTE[7]: ____']);
    });
  });

  describe('a question the user answered', () => {
    const entries = () => chain([
      ask('u1', 1, '开始'),
      assistantObservation({ uuid: 'a1', messageId: 'm1', timestamp: ts(2), blocks: [{ type: 'text', text: '先确认一件事' }] }),
      assistantToolUse({ uuid: 'ask1', messageId: 'm1', toolUseId: 'tu1', name: 'Ratify', input: {}, timestamp: ts(3) }),
      toolResult({ uuid: 'ans1', toolUseId: 'tu1', content: '裁定文本', timestamp: ts(9) }),
      say('after-a', 10, '开始执行'),
    ]);

    test('is a U row at the ordinal of its result when it lies inside a slot, and the question is a call of the block', () => {
      const skeleton = skeletonOf(entries());
      assert.deepEqual(linesOf(skeleton).slice(2), [
        'T    1 | U   : 开始', 'T    2 | A   : 先确认一件事', 'T    4 | U   : 裁定文本', 'T    5 | A   : 开始执行',
        '      | A×2 · 1 tools', '      | NOTE[1]: ____',
      ]);
      assert.ok(!skeleton.includes('Ratify'));
    });

    test('heads a slot of its own when the cut is there, the head row and the NOTE slot printing the result\'s ordinal', () => {
      const grouped = capture(entries(), { params: EVERY_GAP });
      assert.deepEqual(grouped.slots.map(slot => [slot.key, slot.head.kind]), [[1, 'user'], [4, 'user']], 'not the asking call\'s row 3 or the fold\'s body row 2');
      const rows = linesOf(buildSkeleton(grouped, 'sess-A'));
      assert.ok(rows.includes('T    4 | U   : 裁定文本'));
      assert.ok(rows.includes('      | NOTE[4]: ____'));
      assert.equal(rows.filter(row => row.includes('裁定文本')).length, 1, 'once, not again as a tool row');
      assert.ok(rows.includes('      | A×1 · 1 tools'), 'the question is counted in the block it was asked in');
    });
  });

  describe('sampling', () => {
    const slotOf = (...rows) => skeletonOf(chain([ask('u', 1, '问'), ...rows]));

    test('a single assistant message takes its tail, never its head', () => {
      const aRows = linesOf(slotOf(say('a', 2, 'H'.repeat(200) + 'T'.repeat(200)))).filter(row => / \| A {3}: /.test(row));
      assert.equal(aRows.length, 1);
      assert.match(aRows[0], /^T +\d+ \| A {3}: …T{128}$/);
    });

    test('from two messages up the first takes its head and the last its tail, and the ones between do not appear', () => {
      const skeleton = slotOf(
        say('a1', 2, 'F'.repeat(200) + 'x'.repeat(200)), say('a2', 3, 'MIDDLE-MESSAGE'), say('a3', 4, 'y'.repeat(200) + 'L'.repeat(200)));
      assert.match(skeleton, /^T +\d+ \| A {3}: F{128}…$/m);
      assert.match(skeleton, /^T +\d+ \| A {3}: …L{128}$/m);
      assert.ok(!skeleton.includes('MIDDLE-MESSAGE'));
      assert.match(skeleton, /^ +\| A×3$/m);
    });
  });

  test('骨架省略：头截 U 尾随裸 …、尾截 A 前置裸 …，无计数；两个护栏各自定尺', () => {
    const s = skeletonOf(chain([
      ask('lu-u', 1, 'x'.repeat(500)), assistantObservation({ uuid: 'lu-a', messageId: 'lu-m', timestamp: ts(2), blocks: [{ type: 'text', text: 'y'.repeat(600) }] }),
    ]));
    assert.ok(!s.includes('[truncated'));
    assert.match(s, /^T +\d+ \| U {3}: x{200}…$/m);
    assert.match(s, /^T +\d+ \| A {3}: …y{128}$/m);
  });

  test('the aggregate row: the assistant messages, the calls, the distinct basenames up to the cap and the rest counted', () => {
    const entries = [
      ask('mt-u', 1, '干活'),
      assistantObservation({ uuid: 'mt-a', parentUuid: 'mt-u', messageId: 'mt-m', timestamp: ts(2), blocks: [{ type: 'text', text: '开始' }] }),
    ];
    const keys = {};
    for (const [i, rel] of ['a.js', 'b.js', 'c.js', 'd.js', 'e.js', 'f.js', 'g.js', 'h.js', 'a.js'].entries()) {
      entries.push(assistantToolUse({ uuid: `mt-t${i}`, parentUuid: lastUuid(entries), messageId: `mt-tm${i}`, toolUseId: `tok-mt${i}`,
        name: 'Read', input: { file_path: `lib/${rel}` }, timestamp: ts(3 + i) }));
      entries.push(toolResult({ uuid: `mt-r${i}`, parentUuid: lastUuid(entries), toolUseId: `tok-mt${i}`, content: 'ok' }));
      keys[`tok-mt${i}`] = `/project/lib/${rel}`;
    }
    entries.push(assistantToolUse({ uuid: 'mt-np', parentUuid: lastUuid(entries), messageId: 'mt-npm', toolUseId: 'tok-mt-np',
      name: 'Bash', input: { command: 'ls' }, timestamp: ts(20) }));
    entries.push(toolResult({ uuid: 'mt-npr', parentUuid: lastUuid(entries), toolUseId: 'tok-mt-np', content: 'ok' }));
    const s = skeletonOf(entries, { resourceKeysOf: keysOf(keys) });
    assert.match(s, /^ +\| A×1 · 10 tools: a\.js,b\.js,c\.js,d\.js,e\.js,f\.js \+2$/m);
    assert.ok(!/\| A · : /.test(s), 'no row per call');
    assert.ok(!s.includes('/project/lib/'), 'a basename only: the whole key is the search terms\'');
    assert.equal(AGG_PATH_CAP, 6, 'fixture self-proof: the cap is what prints six basenames');
    // The aggregate row follows the text and the NOTE slot closes the block.
    const rows = linesOf(s);
    assert.match(rows.at(-1), /^ +\| NOTE\[\d+\]: ____$/);
    assert.match(rows.at(-2), /^ +\| A×\d+ · \d+ tools/);
  });

  test('the aggregate row: no key, no dangling colon; exactly the cap, no remainder; two keys of one call, both basenames', () => {
    const call = (n, name, input) => [
      assistantToolUse({ uuid: `c${n}`, messageId: `cm${n}`, toolUseId: `tok${n}`, name, input, timestamp: ts(n + 1) }),
      toolResult({ uuid: `cr${n}`, toolUseId: `tok${n}`, content: 'ok' }),
    ];
    assert.match(skeletonOf(chain([ask('nb-u', 1, '跑一下'), ...call(1, 'Bash', { command: 'ls' })])), /^ {6}\| A×0 · 1 tools$/m);
    const six = ['a.js', 'b.js', 'c.js', 'd.js', 'e.js', 'f.js'];
    const sixKeys = Object.fromEntries(six.map((rel, i) => [`tok${i + 1}`, `/project/lib/${rel}`]));
    assert.match(
      skeletonOf(chain([ask('cap-u', 1, '读六个'), ...six.flatMap((rel, i) => call(i + 1, 'Read', { file_path: `lib/${rel}` }))]), { resourceKeysOf: keysOf(sixKeys) }),
      /^ {6}\| A×0 · 6 tools: a\.js,b\.js,c\.js,d\.js,e\.js,f\.js$/m);
    assert.match(
      skeletonOf(chain([ask('tk-u', 1, 'compare'), ...call(1, 'Bash', { command: 'diff lib/a.js test/b.js' })]),
        { resourceKeysOf: keysOf({ tok1: ['/project/lib/a.js', '/project/test/b.js'] }) }),
      /^ {6}\| A×0 · 1 tools: a\.js,b\.js$/m);
  });

  test('newlines are normalized before the cut, so CRLF does not spend the guardrail, and each physical line repeats its T and role', () => {
    const crlf = skeletonOf(chain([ask('cb-u', 1, 'a' + '\r\n'.repeat(150) + 'z'.repeat(100)), say('cb-a', 2, 'ok')]));
    assert.match(crlf, /^T +\d+ \| U {3}: z+…$/m);
    assert.ok(!crlf.includes('\r'));
    const entries = padTo([], 12, 'ml');
    entries.push(userMessage({ uuid: 'ml-u', parentUuid: lastUuid(entries), text: 'u-first\r\nu-second', timestamp: ts(1) }));
    padTo(entries, 18, 'ml');
    entries.push(assistantObservation({ uuid: 'ml-a', parentUuid: lastUuid(entries), messageId: 'ml-m', timestamp: ts(2), blocks: [{ type: 'text', text: 'a-first\ra-second' }] }));
    const s = skeletonOf(entries);
    assert.match(s, /^T +13 \| U {3}: u-first$/m);
    assert.match(s, /^T +13 \| U {3}: u-second$/m);
    assert.match(s, /^T +19 \| A {3}: a-first$/m);
    assert.match(s, /^T +19 \| A {3}: a-second$/m);
    assert.ok(!s.includes('\r'));
  });

  test('the cut never splits a UTF-16 surrogate pair', () => {
    const s = skeletonOf(chain([
      ask('ab-u', 1, 'a'.repeat(199) + '😀'.repeat(10)),
      assistantObservation({ uuid: 'ab-a', messageId: 'ab-m', timestamp: ts(2), blocks: [{ type: 'text', text: '😀'.repeat(300) + 'z' }] }),
    ]));
    for (const ch of s) {
      const cp = ch.codePointAt(0);
      assert.ok(cp < 0xD800 || cp > 0xDFFF, 'no lone surrogate is printed');
    }
  });
});

// ── The slot set ───────────────────────────────────────────────────────────────

describe('slotKeysOf', () => {
  test('the keys of the slots, as strings, in the order of the slots', () => {
    // A literal on purpose: recomputing it from the same grouping would only repeat the implementation.
    const entries = chain([ask('u1', 1, '第一问'), say('a1', 2, '第一答'), ask('c', 3, '/clear'), ask('u2', 4, '第二问'), say('a2', 5, '第二答')]);
    assert.deepEqual(slotKeysOf(capture(entries, { params: EVERY_GAP }).slots), ['1', '3']);
    assert.deepEqual(slotKeysOf(capture([ask('c', 1, '/clear')]).slots), []);
    assert.deepEqual(slotKeysOf([]), []);
  });
});

// ── notes file grammar ─────────────────────────────────────────────────────────
// The delimiter is a whole line and nothing else, which is what makes a note's own prose harmless: a body may contain
// `NOTE[9]:`, a `|` row, colons and newlines and still belong to one slot.

describe('the notes file', () => {
  test('renderNoteSections: the headings are written by the server, one blank line between slots', () => {
    assert.equal(renderNoteSections(['12', '31']), '## NOTE[12]\n\n## NOTE[31]\n');
    assert.equal(renderNoteSections([]), '');
    assert.equal(renderNoteSections(['12', '31'], new Map([['31', 'body']])), '## NOTE[12]\n\n## NOTE[31]\n\nbody\n');
  });

  test('renderNoteSections: a draft is written as it was read; a generated section is followed by a blank line, a carried one by nothing', () => {
    const drafts = new Map([['12', '\r\n  a\r\n  b  \r\n\r\n'], ['31', '\n\n   indented\n'], ['44', '\nno newline at the end'], ['55', '\nlast\t']]);
    assert.equal(renderNoteSections(['12', '31'], undefined, drafts), '## NOTE[12]\n\r\n  a\r\n  b  \r\n\r\n## NOTE[31]\n\n\n   indented\n');
    assert.equal(renderNoteSections(['31', '44', '55'], undefined, drafts),
      '## NOTE[31]\n\n\n   indented\n## NOTE[44]\n\nno newline at the end\n## NOTE[55]\n\nlast\t', 'a line end only where the next heading would not start a line; the last draft is not closed');
    for (const body of ['\nx\n', '\r\nx\r\n', '\rx\r']) {
      assert.equal(renderNoteSections(['12', '31'], undefined, new Map([['12', body]])), `## NOTE[12]\n${body}## NOTE[31]\n`, 'a body ending in a line terminator is not touched');
    }
    assert.equal(renderNoteSections(['12', '31'], new Map([['12', 'stored'], ['31', 'stored']]), new Map([['31', '\ndraft\n']])),
      '## NOTE[12]\n\nstored\n\n## NOTE[31]\n\ndraft\n', 'a draft wins over a stored note');
    assert.equal(renderNoteSections(['12', '31'], new Map([['12', 'stored']]), new Map([['12', '']])), '## NOTE[12]\n\nstored\n\n## NOTE[31]\n', 'an empty draft leaves the stored note');
  });

  test('renderNoteSections: adjacent sections of every line ending come back with the same bodies, and another fetch changes nothing', () => {
    const file = '## NOTE[1]\nA\n## NOTE[2]\r\nB\r\n## NOTE[3]\rC\r## NOTE[4]\nD';
    const keys = ['1', '2', '3', '4'];
    const original = readNoteDrafts(file);
    assert.deepEqual([...original], [['1', 'A\n'], ['2', 'B\r\n'], ['3', 'C\r'], ['4', 'D']]);
    const once = renderNoteSections(keys, undefined, original);
    assert.equal(once, '## NOTE[1]\nA\n## NOTE[2]\nB\r\n## NOTE[3]\nC\r## NOTE[4]\nD', 'only the heading lines are the server\'s own');
    assert.deepEqual([...readNoteDrafts(once)], [...original]);
    assert.equal(renderNoteSections(keys, undefined, readNoteDrafts(once)), once);
    // A slot after the last section: that section, which ended with no line terminator, gains one line end, once.
    const grown = renderNoteSections([...keys, '5'], undefined, original);
    assert.equal(grown, `${once}\n## NOTE[5]\n`);
    assert.deepEqual([...readNoteDrafts(grown)].slice(0, 3), [...original].slice(0, 3));
    assert.equal(renderNoteSections([...keys, '5'], undefined, readNoteDrafts(grown)), grown);
  });

  test('parseNoteSections: everything between headings is the body, newlines, colons, `|` and inline NOTE text included', () => {
    const body = '第一行 · 结论: 砍掉\n第二行 NOTE[9]: 这是正文不是标题\n| 表格行';
    const { sections, issues } = parseNoteSections(`## NOTE[12]\n\n${body}\n\n## NOTE[31]\n\nb\n`, ['12', '31']);
    assert.deepEqual(issues, []);
    assert.deepEqual([...sections], [['12', body], ['31', 'b']]);
  });

  test('parseNoteSections: the heading is strictly `## `, any other level falls into the body above', () => {
    const { sections } = parseNoteSections('## NOTE[12]\n\nbody\n\n### NOTE[31]\n\nsub\n', ['12', '31']);
    assert.deepEqual([...sections.keys()], ['12']);
    assert.ok(sections.get('12').includes('### NOTE[31]'));
  });

  // The delimiter is the label of a slot of THIS capture, not any numeric label: a note whose prose holds a `## NOTE[N]` line
  // keeps its tail, and a heading no slot has cannot give a note to a row that has none.
  test('parseNoteSections: the heading of a key that is no slot of the capture is body text, and the second half is not lost', () => {
    const { sections, issues } = parseNoteSections('## NOTE[12]\n\nheading grammar: server prewrites\n## NOTE[31]\nand the producer fills bodies\n', ['12']);
    assert.deepEqual(issues, []);
    assert.deepEqual([...sections.keys()], ['12']);
    assert.ok(sections.get('12').endsWith('and the producer fills bodies'));
    assert.deepEqual([...parseNoteSections('## NOTE[999]\n\nINVENTED\n\n## NOTE[12]\n\nreal\n', ['12']).sections], [['12', 'real']]);
  });

  test('parseNoteSections: the same bytes read differently under a different slot set, so a returning slot gets its body back', () => {
    const text = '## NOTE[12]\n\na\n\n## NOTE[31]\n\nb\n';
    assert.equal(parseNoteSections(text, ['12']).sections.get('12'), 'a\n\n## NOTE[31]\n\nb');
    assert.equal(parseNoteSections(text, ['12', '31']).sections.get('31'), 'b');
  });

  test('parseNoteSections: prose before the first heading belongs to no slot', () => {
    const { sections, issues } = parseNoteSections('preamble prose\n\n## NOTE[12]\n\nbody\n', ['12']);
    assert.deepEqual(issues, []);
    assert.deepEqual([...sections], [['12', 'body']]);
  });

  test('parseNoteSections: an empty section reads as an empty string, a repeated slot heading is an issue each time', () => {
    assert.equal(parseNoteSections('## NOTE[12]\n\n## NOTE[31]\n\nb\n', ['12', '31']).sections.get('12'), '');
    assert.deepEqual(parseNoteSections('## NOTE[12]\n\na\n\n## NOTE[12]\n\nb\n', ['12']).issues,
      [{ t: 12, message: 'duplicate NOTE section for this T' }]);
    assert.deepEqual(parseNoteSections('## NOTE[12]\n\na\n\n## NOTE[41]\n\nb\n\n## NOTE[41]\n\nc\n', ['12']).issues, [], 'a repeat of a non-slot label is no issue');
  });

  test('parseNoteSections: a label too big for a Number is neither a heading nor an issue', () => {
    const huge = '9'.repeat(309);
    const { sections, issues } = parseNoteSections(`## NOTE[0]\n\nbody\n\n## NOTE[${huge}]\n\nx\n\n## NOTE[${huge}]\n\ny\n`, ['0']);
    assert.deepEqual(issues, []);
    assert.deepEqual([...sections.keys()], ['0']);
  });

  test('parseNoteSections: an absent file is zero sections; the label is read as a number and trailing blanks on a heading are ignored', () => {
    assert.deepEqual(parseNoteSections(null, ['12']), { sections: new Map(), issues: [] });
    assert.deepEqual([...parseNoteSections('## NOTE[00]\n\nbody\n', ['0']).sections], [['0', 'body']]);
    assert.deepEqual(parseNoteSections('## NOTE[0]\n\na\n\n## NOTE[00]\n\nb\n', ['0']).issues, [{ t: 0, message: 'duplicate NOTE section for this T' }]);
    assert.deepEqual([...parseNoteSections('## NOTE[0]  \n\nbody\n', ['0']).sections], [['0', 'body']]);
  });

  describe('readNoteDrafts: a re-fetch reads every heading', () => {
    test('each heading opens a section of its own, so what follows one that names no slot is not the body of the slot before it', () => {
      const text = '## NOTE[12]\n\na\n\n## NOTE[999]\n\norphan\n\n## NOTE[31]\n\nb\n';
      assert.deepEqual([...readNoteDrafts(text)], [['12', '\na\n\n'], ['999', '\norphan\n\n'], ['31', '\nb\n']]);
      assert.equal(parseNoteSections(text, ['12', '31']).sections.get('12'), 'a\n\n## NOTE[999]\n\norphan', 'a submission reads the same bytes by the slot set');
    });

    test('of several sections for one key the last stands, an empty body is an empty string, the label is read as a number', () => {
      assert.deepEqual([...readNoteDrafts('## NOTE[7]\n\nfirst\n\n## NOTE[8]\n\n## NOTE[007]\n\nsecond\n')], [['7', '\nsecond\n'], ['8', '']]);
    });

    test('a body is the text between its heading line and the next heading, byte for byte: only an empty one is judged by trimming', () => {
      const body = '\n\n   \n    an indented first line\n  two spaces after  \n\ttab-led last line\t\n \t\n\n';
      assert.deepEqual([...readNoteDrafts(`## NOTE[7]\n${body}## NOTE[8]\n   \n\t\n`)], [['7', body], ['8', '']]);
      assert.deepEqual([...readNoteDrafts('## NOTE[7]\r\n\r\n  a\r\n  b  \r\n\r\n## NOTE[8]\r\r  c\r')], [['7', '\r\n  a\r\n  b  \r\n\r\n'], ['8', '\r  c\r']],
        'a heading ends at \\r\\n, \\r or \\n, and what follows it is not rewritten');
      assert.deepEqual([...readNoteDrafts('## NOTE[7]\n\nno newline at the end')], [['7', '\nno newline at the end']]);
    });

    test('a submission reads the same section normalized and trimmed', () => {
      const text = '## NOTE[7]\n\n    an indented first line\n  two spaces after  \n\n';
      assert.equal(parseNoteSections(text, ['7']).sections.get('7'), 'an indented first line\n  two spaces after');
      assert.equal(readNoteDrafts(text).get('7'), '\n    an indented first line\n  two spaces after  \n\n');
      assert.equal(parseNoteSections('## NOTE[7]\r\n\r\n  a\r\n  b  \r\n', ['7']).sections.get('7'), 'a\n  b');
    });

    test('prose before the first heading is no section, another heading level is body, and a missing file holds nothing', () => {
      assert.deepEqual([...readNoteDrafts('prose\n\n## NOTE[7]\n\nbody\n### NOTE[8]\nstays\n')], [['7', '\nbody\n### NOTE[8]\nstays\n']]);
      assert.deepEqual([...readNoteDrafts(null)], []);
      assert.deepEqual([...readNoteDrafts('')], []);
    });
  });
});

// ── Coverage validation ────────────────────────────────────────────────────────

describe('collectNoteIssues', () => {
  const { slots } = capture(chain([ask('cv-u', 1, '问'), say('cv-a', 2, '答')]));

  test('a slot with no section and no stored note is missing, a section or a stored note covers it', () => {
    assert.deepEqual(collectNoteIssues({ slots, sections: new Map(), records: [] }), [{ t: 1, message: 'missing note for this NOTE slot' }]);
    assert.deepEqual(collectNoteIssues({ slots, sections: new Map([['1', 'a body']]), records: [] }), []);
    assert.deepEqual(collectNoteIssues({ slots, sections: new Map(), records: [record('cv-u')] }), []);
    assert.deepEqual(collectNoteIssues({ slots, sections: new Map([['1', '']]), records: [record('cv-u')] }), [], 'an empty section leaves the stored note');
  });

  test('a stored record whose note is null or empty covers nothing, whether or not the row exists', () => {
    for (const note of [null, '']) {
      assert.deepEqual(collectNoteIssues({ slots, sections: new Map(), records: [record('cv-u', { note })] }),
        [{ t: 1, message: 'missing note for this NOTE slot' }]);
    }
  });

  test('a record under another anchor covers nothing, one under the slot\'s own anchor covers it though it is no user record', () => {
    assert.equal(collectNoteIssues({ slots, sections: new Map(), records: [record('elsewhere')] }).length, 1);
    const modelHeaded = capture(chain([say('a1', 1, 'one'), say('a2', 2, 'two')])).slots;
    assert.deepEqual(collectNoteIssues({ slots: modelHeaded, sections: new Map(), records: [record('a1', { uText: '', uOriginalChars: 0 })] }), []);
  });

  test('a frozen slot is covered by the note stored at its stored anchor', () => {
    const frozen = capture(chain([ask('u1', 1, 'ask'), say('a1', 2, 'one')]), { records: [record('u1', { slotEnd: 2 })] }).slots;
    assert.equal(frozen[0].frozen, true);
    assert.deepEqual(collectNoteIssues({ slots: frozen, sections: new Map(), records: [record('u1', { slotEnd: 2 })] }), []);
  });

  test('a note over the limit is refused and measured only when it comes from the file; the one in the Store passed it once', () => {
    const atLimit = '中'.repeat(800);
    assert.equal(Math.round(charsToTokens(atLimit, DEFAULT_CTP)), 800, 'fixture self-proof: exactly at the limit');
    assert.deepEqual(collectNoteIssues({ slots, sections: new Map([['1', atLimit]]), records: [] }), []);
    assert.deepEqual(collectNoteIssues({ slots, sections: new Map([['1', '中'.repeat(801)]]), records: [] }),
      [{ t: 1, message: 'note exceeds 800 tokens' }]);
    assert.deepEqual(collectNoteIssues({ slots, sections: new Map(), records: [record('cv-u', { note: '中'.repeat(5000) })] }), []);
  });

  test('a capture with no slot has nothing to cover', () => {
    assert.deepEqual(collectNoteIssues({ slots: [], sections: new Map(), records: [] }), []);
  });

  test('storedSlotNotes: the non-empty note stored at each slot\'s anchor, by key', () => {
    const two = capture(chain([ask('u1', 1, 'a'), say('a1', 2, 'one'), ask('u2', 3, 'b'), say('a2', 4, 'two')]), { params: EVERY_GAP }).slots;
    assert.deepEqual([...storedSlotNotes(two, [record('u1', { note: 'n1' }), record('u2', { note: null })])], [['1', 'n1']]);
  });
});

// ── The snapshot fingerprint ───────────────────────────────────────────────────

describe('snapshotDigest', () => {
  const digestOf = (entries, input) => snapshotDigest(capture(entries, input));

  test('is a lowercase sha256 hex digest, the same for the same capture, and an empty capture has one of its own', () => {
    const digest = digestOf(skeletonEntries('回答'));
    assert.match(digest, /^[0-9a-f]{64}$/);
    assert.equal(digest, digestOf(skeletonEntries('回答')));
    assert.equal(snapshotDigest({ turns: [], slots: [], entities: [] }), snapshotDigest({ turns: [], slots: [], entities: [] }));
    assert.notEqual(snapshotDigest({ turns: [], slots: [], entities: [] }), digest);
  });

  test('changes with the text of a row, the slot set staying the same', () => {
    const [a, b] = [skeletonEntries('回答'), skeletonEntries('回荅')];
    assert.deepEqual(slotKeysOf(capture(a).slots), slotKeysOf(capture(b).slots));
    assert.notEqual(digestOf(a), digestOf(b));
  });

  test('changes with a resource key of a call, every key of a pair counting', () => {
    const entries = chain([
      ask('rk-u', 1, 'read'),
      assistantToolUse({ uuid: 'rk-a', messageId: 'rk-m', toolUseId: 'tok-rk', name: 'Read', input: { file_path: 'lib/store.js' }, timestamp: ts(2) }),
      toolResult({ uuid: 'rk-r', toolUseId: 'tok-rk', content: 'ok' }),
    ]);
    const digests = [['/project/lib/store.js'], ['/other/lib/store.js'], ['/project/lib/store.js', '/project/lib/a.js'], []]
      .map(keys => digestOf(entries, { resourceKeysOf: () => keys }));
    assert.equal(new Set(digests).size, 4);
  });

  test('covers a row that is in no slot and no Turn, and one the host delivered', () => {
    const [x, y] = [chain([ask('ab1', 1, 'ABSORB:one'), say('a1', 2, 'answer')]), chain([ask('ab1', 1, 'ABSORB:another'), say('a1', 2, 'answer')])];
    assert.deepEqual(slotKeysOf(capture(x).slots), ['2'], 'fixture self-proof: the first row is before the slot');
    assert.deepEqual(capture(x).turns, [], 'and in no Turn');
    assert.notEqual(digestOf(x), digestOf(y));
    // One log with the text of the arriving message swapped, so that nothing else differs between the two captures.
    const log = sessionLog([
      turnStart(), dshUserMessage({ text: 'Go.' }), stepStart(), assistantMessage({ text: 'One.', turn: 1 }),
      dshUserMessage({ text: 'a report', kind: 'subagent-report' }), assistantMessage({ text: 'Two.', turn: 1, step: 2 }),
    ]);
    // The message comes from the helper that builds one, its identity (the row's `seq` and time, the message's id) staying the log's own.
    const arrival = text => log.map((event, index) => (index === 4
      ? { ...event, data: { ...dshUserMessage({ text, kind: 'subagent-report' }).data, id: event.data.id } }
      : event));
    const dshDigest = text => snapshotDigest(captureCurrentEpochTurns({
      observations: reduceDshSnapshot(arrival(text)).observations, dialogueProjection: createDshDialogueProjection(),
    }));
    assert.equal(dshDigest('first report'), dshDigest('first report'));
    assert.notEqual(dshDigest('first report'), dshDigest('second report'));
  });

  test('changes with the cut of the same rows, and with the stored boundaries that move it', () => {
    const entries = chain([ask('u1', 1, 'a'), say('a1', 2, 'one'), ask('u2', 3, 'b'), say('a2', 4, 'two')]);
    const [uncut, cut] = [capture(entries), capture(entries, { params: EVERY_GAP })];
    assert.notDeepEqual(slotKeysOf(uncut.slots), slotKeysOf(cut.slots));
    assert.notEqual(snapshotDigest(uncut), snapshotDigest(cut));
    const frozen = capture(entries, { records: [record('u1', { slotEnd: 2 })] });
    assert.notEqual(snapshotDigest(frozen), snapshotDigest(uncut));
    assert.notEqual(snapshotDigest(frozen), snapshotDigest(capture(entries, { records: [record('u1', { slotEnd: 3 })] })));
  });

  test('is the same under another cue width, which changes what a head prints and no cut', () => {
    const entries = chain([say('a1', 1, 'x'.repeat(100)), say('a2', 2, 'two')]);
    const narrow = { ...SLOT_SEGMENTATION, cueChars: 20 };
    const [wide, thin] = [capture(entries), capture(entries, { params: narrow })];
    assert.notEqual(buildSkeleton(wide, 's'), buildSkeleton(thin, 's'), 'fixture self-proof: the printed cue is not the same');
    assert.equal(snapshotDigest(wide), snapshotDigest(thin));
  });
});

// ── Row construction ───────────────────────────────────────────────────────────

describe('buildTurnNoteRows', () => {
  const rowsFor = (entries, input = {}) => {
    const { sections = new Map(), records = [], params, resourceKeysOf } = input;
    const grouped = capture(entries, { params, records, resourceKeysOf });
    return {
      grouped,
      rows: buildTurnNoteRows({ turns: grouped.turns, slots: grouped.slots, sections, records, sessionId: 'sess-R' }),
    };
  };
  const byAnchor = rows => Object.fromEntries(rows.map(row => [row.anchorUuid, row]));

  test('storedUText: the truncation is derived from the cleaned length against the stored length', () => {
    const { uText, uOriginalChars } = storedUText('中'.repeat(500));
    assert.equal(uOriginalChars, 500);
    assert.ok(uOriginalChars > uText.length);
    assert.ok(charsToTokens(uText, DEFAULT_CTP) <= U_TEXT_TOKENS);
  });

  test('a slot opened by a user head is one record with its words, its time, its note and its last row', () => {
    const { rows } = rowsFor(chain([ask('row-u', 4, '中'.repeat(500)), say('row-a', 5, '答'), ask('row-c', 6, '/clear')]), { sections: new Map([['1', 'the note']]) });
    const head = byAnchor(rows)['row-u'];
    assert.equal(head.sourceSessionId, 'sess-R');
    assert.equal(head.sourceTimestamp, Date.parse(ts(4)));
    assert.equal(head.note, 'the note');
    assert.equal(head.uOriginalChars, 500);
    assert.ok(head.uOriginalChars > head.uText.length);
    assert.equal(head.slotEnd, 3, 'the last row of the slot, the /clear row inside it');
  });

  test('a slot opened by anything else has no words, and a Turn inside a slot has a record of its own with no note and no last row', () => {
    const { rows } = rowsFor(chain([say('a1', 1, 'one'), ask('inside', 2, 'a question'), say('a2', 3, 'two')]), { sections: new Map([['1', 'the note']]) });
    assert.deepEqual(rows.map(row => row.anchorUuid).sort(), ['a1', 'inside']);
    const { a1, inside } = byAnchor(rows);
    assert.deepEqual([a1.uText, a1.uOriginalChars, a1.note, a1.slotEnd, a1.sourceTimestamp], ['', 0, 'the note', 3, Date.parse(ts(1))]);
    assert.deepEqual([inside.uText, inside.note, inside.slotEnd, inside.sourceTimestamp], ['a question', null, null, Date.parse(ts(2))]);
  });

  test('a Turn with no slot at all still has its record, the note null', () => {
    const { rows } = rowsFor(chain([ask('c1', 1, '/clear')]));
    assert.deepEqual(rows.map(row => [row.anchorUuid, row.uText, row.note, row.slotEnd]), [['c1', '/clear', null, null]]);
  });

  test('the Store is the base and the file the edit: a slot the Store alone covers keeps its note, one in the file replaces it', () => {
    const entries = chain([ask('row-u', 1, '问'), say('row-a', 2, '答')]);
    assert.equal(rowsFor(entries, { records: [record('row-u', { slotEnd: null, note: 'durable body' })] }).rows[0].note, 'durable body');
    assert.equal(rowsFor(entries, { sections: new Map([['1', 'incoming edit']]), records: [record('row-u', { note: 'durable body' })] }).rows[0].note, 'incoming edit');
  });

  describe('a frozen slot', () => {
    const entries = () => chain([ask('u1', 1, '问'), say('a1', 2, '答'), say('a2', 3, '又答'), ask('u2', 4, 'second')]);

    test('is written back as stored: its words, original length, time and last row are the Store\'s, the note the file\'s when it has one', () => {
      const stored = record('u1', { slotEnd: 3, uText: 'stored words', uOriginalChars: 12, sourceTimestamp: 4_242 });
      const kept = rowsFor(entries(), { records: [stored] }).rows[0];
      assert.deepEqual([kept.anchorUuid, kept.uText, kept.uOriginalChars, kept.sourceTimestamp, kept.slotEnd, kept.note],
        ['u1', 'stored words', 12, 4_242, 3, 'stored note of u1']);
      const edited = rowsFor(entries(), { records: [stored], sections: new Map([['1', 'edited']]) }).rows[0];
      assert.equal(edited.note, 'edited');
      assert.equal(edited.uText, 'stored words');
      const empty = rowsFor(entries(), { records: [stored], sections: new Map([['1', '']]) }).rows[0];
      assert.equal(empty.note, 'stored note of u1', 'an empty section leaves the stored note');
    });

    test('of the earlier shape stays so: no last row is written, and the words an ask record stored are not cleared', () => {
      // The earlier shape anchored a question on the asking row, its words the answer.
      const log = chain([
        ask('u1', 1, 'start'), say('a1', 2, 'before'),
        assistantToolUse({ uuid: 'q1', messageId: 'mq', toolUseId: 'tq', name: 'Ratify', input: {}, timestamp: ts(3) }),
        toolResult({ uuid: 'ans', toolUseId: 'tq', content: 'the answer', timestamp: ts(4) }),
        say('a2', 5, 'after'),
      ]);
      const old = [record('u1', { uText: 'start', uOriginalChars: 5 }), record('q1', { uText: 'the answer as stored', uOriginalChars: 20 })];
      const { rows, grouped } = rowsFor(log, { records: old, sections: new Map([['4', 'a new note']]) });
      const anchors = byAnchor(rows);
      assert.deepEqual(grouped.slots.map(slot => [slot.key, slot.frozen]), [[1, true], [3, true], [4, false]]);
      assert.deepEqual([anchors.q1.uText, anchors.q1.uOriginalChars, anchors.q1.slotEnd, anchors.q1.note],
        ['the answer as stored', 20, null, 'stored note of q1']);
      assert.deepEqual([anchors.ans.uText, anchors.ans.note, anchors.ans.slotEnd !== null], ['the answer', 'a new note', true]);
    });
  });

  describe('search terms', () => {
    const entries = chain([
      ask('st-u', 1, '中文问题'),
      assistantToolUse({ uuid: 'st-a', messageId: 'st-m', toolUseId: 'tok-st', name: 'Read', input: { file_path: 'lib/store.js' }, timestamp: ts(2) }),
      toolResult({ uuid: 'st-r', toolUseId: 'tok-st', content: 'ok' }),
      ask('inside', 4, '内部问题'),
    ]);
    const KEYS = { 'tok-st': ['/project/lib/store.js', '/project/lib/a.js'] };

    test('the slot\'s record takes the keys of every call in the slot and the bigrams of its words and note; a Turn inside takes its words alone', () => {
      const { rows } = rowsFor(entries, { sections: new Map([['1', '笔记正文']]), resourceKeysOf: keysOf(KEYS) });
      const terms = byAnchor(rows)['st-u'].searchTerms.split(' ');
      assert.ok(terms.includes('/project/lib/store.js') && terms.includes('/project/lib/a.js'));
      assert.ok(terms.includes('中文') && terms.includes('笔记'));
      assert.ok(!terms.includes('内部'), 'the words of a Turn inside belong to its own record');
      assert.equal(byAnchor(rows).inside.searchTerms, '内部 部问 问题');
    });

    test('a resource key is taken once, a tool name never, and nothing resolved is no term', () => {
      const terms = buildSearchTerms({ uText: '', note: null, entities: capture(entries, { resourceKeysOf: keysOf({ 'tok-st': ['/project/lib/store.js', '/project/lib/store.js'] }) }).slots[0].entities });
      assert.equal(terms, '/project/lib/store.js');
      assert.ok(!terms.includes('Read'));
      assert.equal(buildSearchTerms({ uText: '', note: null, entities: capture(entries).slots[0].entities }), '');
      assert.equal(buildSearchTerms({ uText: '', note: null }), '');
    });
  });
});

// ── Resource keys on the capture path ──────────────────────────────────────────

// The same Source captured with the Adapter attaching no keys and the keys arriving through the capture-time
// `resourceKeysOf`.
const keyedCapture = () => {
  const observations = observationsOf(chain([
    userMessage({ uuid: 'kc-u', text: 'read the store and the helper', timestamp: ts(1) }),
    assistantToolUse({ uuid: 'kc-t1', messageId: 'kc-m1', toolUseId: 'tok-kc1', name: 'Read', input: { file_path: 'lib/store.js' }, timestamp: ts(2) }),
    toolResult({ uuid: 'kc-r1', toolUseId: 'tok-kc1', content: 'export const x = 1;' }),
    assistantToolUse({ uuid: 'kc-t2', messageId: 'kc-m2', toolUseId: 'tok-kc2', name: 'Bash', input: { command: 'npm test' }, timestamp: ts(3) }),
    toolResult({ uuid: 'kc-r2', toolUseId: 'tok-kc2', content: 'ok' }),
    assistantToolUse({ uuid: 'kc-t3', messageId: 'kc-m3', toolUseId: 'tok-kc3', name: 'Read', input: { file_path: 'lib/a.js' }, timestamp: ts(4) }),
    toolResult({ uuid: 'kc-r3', toolUseId: 'tok-kc3', content: 'export const a = 1;' }),
    assistantObservation({ uuid: 'kc-a', messageId: 'kc-m4', timestamp: ts(5), blocks: [{ type: 'text', text: 'both read' }] }),
    pull('kc-cur', 6),
  ]));
  const seen = [];
  const resourceKeysOf = (pair) => {
    seen.push(pair);
    return pair.name === 'Read' ? [`/project/${pair.input.file_path}`] : [];
  };
  const dialogueProjection = createClaudeCodeDialogueProjection();
  return {
    seen,
    unkeyed: dialogueProjection.project(observations).folds.flatMap(fold => fold.toolPairs),
    injected: captureCurrentEpochTurns({ observations, dialogueProjection, resourceKeysOf }),
    plain: captureCurrentEpochTurns({ observations, dialogueProjection }),
  };
};

test('keys from an injected resourceKeysOf fill the skeleton row, the search terms and the digest', () => {
  const { seen, unkeyed, injected, plain } = keyedCapture();
  // Fixture self-proof: the keys came from the injected function, the Adapter having attached none.
  assert.deepEqual(seen.map(pair => pair.toolUseId), ['tok-kc1', 'tok-kc2', 'tok-kc3']);
  assert.deepEqual(unkeyed.map(pair => pair.resourceKeys), [[], [], [], []], 'the three calls and the one that pulls the skeleton');
  assert.equal(buildSkeleton(injected, 'sess'), 'CONTEXT EPOCH  session sess   notes 1\n\nT    1 | U   : read the store and the helper\n'
    + 'T    8 | A   : both read\n      | A×1 · 3 tools: store.js,a.js\n      | NOTE[1]: ____');
  assert.deepEqual(buildSearchTerms({ uText: '', note: null, entities: injected.slots[0].entities }).split(' '),
    ['/project/lib/store.js', '/project/lib/a.js']);
  assert.notEqual(snapshotDigest(injected), snapshotDigest(plain), 'the digest covers the keys a call carries');
});

test('capture hands resourceKeysOf each paired tool pair of the Epoch suffix and nothing from before it', () => {
  const pairOf = (name, toolUseId, input, result, n) => [
    assistantToolUse({ uuid: `${toolUseId}-a`, messageId: `${toolUseId}-m`, toolUseId, name, input, timestamp: ts(n) }),
    toolResult({ uuid: `${toolUseId}-r`, toolUseId, content: result }),
  ];
  const observations = observationsOf([
    ...chain([
      userMessage({ uuid: 'sf-pre-u', text: 'before the compact', timestamp: ts(1) }),
      ...pairOf('Read', 'tok-pre', { file_path: 'lib/old.js' }, 'old', 2),
      assistantObservation({ uuid: 'sf-pre-a', messageId: 'sf-pre-m', timestamp: ts(3), blocks: [{ type: 'text', text: 'done' }], usage: usage({ input: 2, output: 5, cacheRead: 10_000 }) }),
    ]),
    ...chain([
      compactSummary({ uuid: 'sf-sum', timestamp: ts(4) }),
      userMessage({ uuid: 'sf-u', text: 'after the compact', timestamp: ts(5) }),
      ...pairOf('Read', 'tok-post', { file_path: 'lib/new.js' }, 'new', 6),
      pull('sf-cur', 8),
    ]),
  ]);
  const seen = [];
  const { slots } = captureCurrentEpochTurns({
    observations,
    dialogueProjection: createClaudeCodeDialogueProjection(),
    resourceKeysOf: (pair) => { seen.push(pair); return ['/project/' + pair.input.file_path]; },
  });
  assert.deepEqual(seen.map(pair => [pair.toolUseId, pair.result]), [['tok-post', 'new']],
    'the pair arrives paired with its result, and only the current epoch is asked about');
  assert.deepEqual(buildSearchTerms({ uText: '', note: null, entities: slots[0].entities }).split(' '), ['/project/lib/new.js']);
});

// ── The three capture pins that need the real service ──────────────────────────

let ctx;
before(async () => { ctx = await bootTestServer({ sessionId: 'sess-capture' }); });
after(async () => { await ctx.teardown(); });

const serialize = (entries) => entries.map(e => JSON.stringify(e) + '\n').join('');
const writeEntries = (path, entries) => { writeFileSync(path, serialize(entries)); return path; };
const turnNotesRoot = () => join(ctx.stateDir, 'turn-notes');
const epochDirs = () => (existsSync(turnNotesRoot()) ? readdirSync(turnNotesRoot()) : []);

test('[delta] Turn Head sourceEntryId persists as anchor_uuid', async () => {
  // The head row's own identity, not a fold identity: the asking message's body row, its tool-use row and the answering
  // row are different rows, and it is the answering row, which carries the user's words, that the ratified Turn takes its
  // identity from. The answer is a Turn inside the slot of the ask that precedes it, so it has a record of its own.
  const path = writeEntries(join(dirname(ctx.transcriptPath), 'anchor-delta.jsonl'), chain([
    userMessage({ uuid: 'ad-head', text: 'an ordinary ask', timestamp: ts(1) }),
    assistantObservation({ uuid: 'ad-body', messageId: 'ad-m', timestamp: ts(2), blocks: [{ type: 'text', text: 'let me confirm' }] }),
    assistantToolUse({ uuid: 'ad-question', messageId: 'ad-m', toolUseId: 'ad-tu', name: 'AskUserQuestion', input: { questions: [] }, timestamp: ts(3) }),
    toolResult({ uuid: 'ad-answer', toolUseId: 'ad-tu', content: 'envelope', timestamp: ts(4),
      toolUseResult: { questions: [{ question: 'Q', header: 'H' }], answers: { Q: 'A' } } }),
    assistantObservation({ uuid: 'ad-after', messageId: 'ad-m2', timestamp: ts(5), blocks: [{ type: 'text', text: 'done' }] }),
    pull('ad-cur', 6),
  ]));
  ctx.switchSource(path);
  const { snapshot_id, notes_path } = await ctx.turnService.getTurnSkeleton();
  const keys = [...readFileSync(notes_path, 'utf8').matchAll(/^## NOTE\[(\d+)\]$/gm)].map(m => m[1]);
  assert.deepEqual(keys, ['1'], 'one slot: the answer cuts nowhere under the default segmentation');
  writeFileSync(notes_path, keys.map(k => `## NOTE[${k}]\n\nbody ${k}\n`).join('\n'));
  // The stored set belongs to the session every case here shares, so the identities are read as this submission's own
  // delta: every identity the store gained, naming no expected identity, so an extra row still reddens.
  const identitiesBefore = new Set(ctx.store.listTurnNotes('sess-capture').map(r => r.anchorUuid));
  assert.deepEqual(await ctx.turnService.submitTurnNotes({ snapshot_id }), { committed: true });

  const stored = ctx.store.listTurnNotes('sess-capture')
    .map(r => r.anchorUuid).filter(uuid => !identitiesBefore.has(uuid)).sort();
  assert.deepEqual(stored, ['ad-answer', 'ad-head']);
  // The fold's body row is NOT what persists, and neither is the asking call's row.
  assert.ok(!stored.includes('ad-body'));
  assert.ok(!stored.includes('ad-question'));
  const ratified = ctx.store.listTurnNotes('sess-capture').find(r => r.anchorUuid === 'ad-answer');
  assert.equal(ratified.sourceTimestamp, Date.parse(ts(4)), 'the answering row supplies the time too');
  assert.equal(ratified.note, null, 'the note is the slot head\'s');
  assert.equal(ctx.store.listTurnNotes('sess-capture').find(r => r.anchorUuid === 'ad-head').note, 'body 1');
});

test('[delta] malformed Turn Head fails before skeleton or notes files are written', async () => {
  // Two heads share one native identity, so the capture can never be persisted. The rejection lands before any directory
  // is created: a skeleton is an unredacted Turn History Projection, and one written for a capture no submission can ever
  // commit would sit on disk with nothing able to retire it.
  const path = writeEntries(join(dirname(ctx.transcriptPath), 'malformed-head.jsonl'), chain([
    userMessage({ uuid: 'dup-head', text: 'first ask', timestamp: ts(1) }),
    assistantObservation({ uuid: 'mh-a1', messageId: 'mh-m1', timestamp: ts(2), blocks: [{ type: 'text', text: 'answer one' }] }),
    userMessage({ uuid: 'dup-head', text: 'second ask', timestamp: ts(3) }),
    assistantObservation({ uuid: 'mh-a2', messageId: 'mh-m2', timestamp: ts(4), blocks: [{ type: 'text', text: 'answer two' }] }),
    pull('mh-cur', 5),
  ]));
  ctx.switchSource(path);
  const before = epochDirs();
  await assert.rejects(() => ctx.turnService.getTurnSkeleton(), /identity/i);
  assert.deepEqual(epochDirs(), before, 'no epoch directory, no skeleton and no notes file were written');

  // The same fault on the submission side is still a snapshot rejection rather than a partial write.
  const rows = ctx.store.listTurnNotes('sess-capture');
  assert.deepEqual(await ctx.turnService.submitTurnNotes({ snapshot_id: 'whatever' }), { committed: false, error: 'stale_snapshot' });
  assert.deepEqual(ctx.store.listTurnNotes('sess-capture'), rows);

  // The gate's other branch, on the same side of the same writes: a head the Source could give no identity at all. A human
  // row is its own fold, so it reaches capture with the identity its own row carried and nothing to fall back to.
  const headless = writeEntries(join(dirname(ctx.transcriptPath), 'headless-identity.jsonl'), chain([
    userMessage({ uuid: null, text: 'an ask with no identity', timestamp: ts(1) }),
    assistantObservation({ uuid: 'hi-a', messageId: 'hi-m', timestamp: ts(2), blocks: [{ type: 'text', text: 'answered' }] }),
    pull('hi-cur', 3),
  ]));
  ctx.switchSource(headless);
  const captured = captureCurrentEpochTurns({
    observations: (await createClaudeCodeDialogueSource().read(headless)).observations,
    dialogueProjection: createClaudeCodeDialogueProjection(),
  });
  assert.deepEqual(captured.turns.map(t => t.sourceEntryId), [null], 'fixture self-proof: the capture holds a head with no identity');
  assert.deepEqual(captured.slots.map(slot => slot.head.sourceEntryId), [null], 'and the slot it opens');
  const beforeHeadless = epochDirs();
  await assert.rejects(() => ctx.turnService.getTurnSkeleton(), /identity/i);
  assert.deepEqual(epochDirs(), beforeHeadless);
});

test('rows written after the call that pulled the skeleton do not change the capture snapshot', async () => {
  const path = writeEntries(join(dirname(ctx.transcriptPath), 'growth.jsonl'), chain([
    userMessage({ uuid: 'gr-head', text: 'an ask', timestamp: ts(1) }),
    assistantObservation({ uuid: 'gr-a', messageId: 'gr-m', timestamp: ts(2), blocks: [{ type: 'text', text: 'answered' }] }),
    pull('gr-cur', 3),
  ]));
  ctx.switchSource(path);
  const { snapshot_id, notes_path } = await ctx.turnService.getTurnSkeleton();
  const keys = [...readFileSync(notes_path, 'utf8').matchAll(/^## NOTE\[(\d+)\]$/gm)].map(m => m[1]);
  writeFileSync(notes_path, keys.map(k => `## NOTE[${k}]\n\nbody ${k}\n`).join('\n'));
  // The rows after the skeleton call grow a whole tool pair while the producer writes notes.
  writeFileSync(path, readFileSync(path, 'utf8') + serialize(chain([
    { ...assistantToolUse({ uuid: 'gr-tool', messageId: 'gr-tm', toolUseId: 'gr-tu', name: 'Read', input: { file_path: 'lib/store.js' }, timestamp: ts(4) }), parentUuid: 'gr-cur' },
    toolResult({ uuid: 'gr-res', toolUseId: 'gr-tu', content: 'export const x = 1;' }),
  ])));
  assert.deepEqual(await ctx.turnService.submitTurnNotes({ snapshot_id }), { committed: true });
});
