// test/turn.slots.test.js — how an Epoch's rows divide into note slots: which rows a slot owns, where the
// gaps between main calls cut and at which tier, what each head is, and how stored boundaries freeze the rows
// before the cuts. Every case drives a bound Dialogue Adapter's `groupSlots` over synthetic logs: DSH cases the
// real reducer over events from the shared builders, Claude Code cases the real Source reduction over
// synthetic rows; the one case that needs a shape neither writes hands the projection observations directly. The
// cases that read a tier or a key pass parameters whose natural lengths are all one main call, so that every gap
// cuts and the slots show the tier of every gap; the cases that read the defaults say so.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { enumerateDialogueEntities, enumerateDialogueLines } from '../lib/dialogue-fold.js';
import { createClaudeCodeDialogueProjection } from '../lib/harness/claude-code/history-turn-rules.js';
import { createDshDialogueProjection } from '../lib/harness/dsh/history-turn-rules.js';
import { reduceDshSnapshot } from '../lib/harness/dsh/transcript-observation.js';
import { cueText } from '../lib/cue.js';
import { SLOT_SEGMENTATION } from '../lib/constants.js';
import { partitionSlots } from '../lib/slot-partition.js';
import { lastRowOf, legacySlotEnd } from '../lib/turn.js';
import {
  assistantMessage, sessionLog, stepStart, toolResult as dshToolResult, turnStart,
  userMessage as dshUserMessage,
} from './helpers/dsh-events.js';
import {
  assistantObservation, assistantToolUse, chain, compactSummary, observationsOf, toolResult, ts, usage, userMessage,
} from './helpers/transcript-fixtures.js';

const claude = createClaudeCodeDialogueProjection();
const dsh = createDshDialogueProjection();

// The slots of one log's observations under one adapter. `input` carries `stored`, `sealed` and `params`.
function slotsOf(projection, observations, input = {}) {
  const { folds } = projection.project(observations);
  return projection.groupSlots(enumerateDialogueLines(folds), { entities: enumerateDialogueEntities(folds), ...input });
}
const claudeSlots = (entries, input) => slotsOf(claude, observationsOf(entries), input);
const dshSlots = (events, input) => slotsOf(dsh, reduceDshSnapshot(events).observations, input);

// With a natural length of one call at every tier a gap always cuts, whatever its tier. The lookback is
// `lookbackShare` calls then, since `naturalLengths.distinct` is one.
const everyGap = (lookbackShare = 4) => ({
  naturalLengths: { user: 1, hostStop: 1, distinct: 1, indistinct: 1 }, lookbackShare, cueChars: SLOT_SEGMENTATION.cueChars,
});

const shapeOf = ({ slots }) => slots.map(slot => [slot.key, slot.end, slot.tier, slot.head.kind]);
const rowsOf = ({ slots }) => slots.map(slot => [...new Set(slot.entities.map(entity => entity.sourceOrdinal))]);

const say = (uuid, second, text) => assistantObservation({
  uuid, messageId: `m-${uuid}`, timestamp: ts(second), blocks: [{ type: 'text', text }],
});
const ask = (uuid, second, text) => userMessage({ uuid, text, timestamp: ts(second) });

describe('what a slot owns', () => {
  // 1 u1 · 2 one · 3 two · 4 two · 5 u2 · 6 four
  const entries = () => chain([
    ask('u1', 1, 'first ask'), say('a1', 2, 'one'), say('a2', 3, 'two'), say('a3', 4, 'two'),
    ask('u2', 5, 'second ask'), say('a4', 6, 'four'),
  ]);

  test('a user row cuts as `a`, a new cue as `c`, a repeated one as `d`, and each row lands in the slot it lies in', () => {
    const grouped = claudeSlots(entries(), { params: everyGap() });
    assert.deepEqual(shapeOf(grouped), [
      [1, 2, null, 'user'], [3, 3, 'c', 'assistant'], [4, 4, 'd', 'assistant'], [5, 6, 'a', 'user'],
    ]);
    assert.deepEqual(rowsOf(grouped), [[1, 2], [3], [4], [5, 6]]);
    assert.deepEqual(grouped.slots.map(slot => slot.frozen), [false, false, false, false]);
  });

  test('a head carries the coordinates of its own row and the words or the cue it prints', () => {
    const { slots } = claudeSlots(entries(), { params: everyGap() });
    assert.deepEqual(slots[0].head, {
      kind: 'user', sourceOrdinal: 1, sourceEntryId: 'u1', timestamp: Date.parse(ts(1)), text: 'first ask',
    });
    assert.deepEqual(slots[1].head, {
      kind: 'assistant', sourceOrdinal: 3, sourceEntryId: 'a2', timestamp: Date.parse(ts(3)), cue: cueText('two', 60),
    });
    assert.equal(slots[1].sealedHead, false);
  });

  test('Claude Code writes no host turn, so none of its gaps is a host stop', () => {
    const tiers = claudeSlots(entries(), { params: everyGap() }).slots.map(slot => slot.tier);
    assert.ok(!tiers.includes('b'));
  });

  test('the Turns are the ones groupTurns gives under the same rules', () => {
    const { folds } = claude.project(observationsOf(entries()));
    const lines = enumerateDialogueLines(folds);
    const grouped = claude.groupSlots(lines, { entities: enumerateDialogueEntities(folds) });
    assert.deepEqual(grouped.turns, claude.groupTurns(lines));
  });

  test('rows before the start belong to no slot, and the start is the first main call when no head or arrival precedes it', () => {
    const grouped = claudeSlots(chain([
      ask('x1', 1, '[Request interrupted by user]'), say('a1', 2, 'one'), ask('u1', 3, 'ask'), say('a2', 4, 'two'),
    ]), { params: everyGap() });
    assert.deepEqual(shapeOf(grouped), [[2, 2, null, 'assistant'], [3, 4, 'a', 'user']]);
    assert.deepEqual(rowsOf(grouped), [[2], [3, 4]]);
  });

  test('the earliest user head before the first main call wins even if a message arrived before it', () => {
    const grouped = dshSlots(sessionLog([
      turnStart(), dshUserMessage({ text: 'Context.', kind: 'runtime-context' }),
      dshUserMessage({ text: 'one' }), dshUserMessage({ text: 'two' }), assistantMessage({ text: 'answer' }),
    ]), { params: everyGap() });
    assert.deepEqual(shapeOf(grouped), [[2, 4, null, 'user']]);
    assert.equal(grouped.slots[0].head.text, 'one');
    assert.deepEqual(rowsOf(grouped), [[2, 3, 4]]);
  });

  test('with no main call there is no slot and the Turns are still given', () => {
    const grouped = claudeSlots(chain([ask('u1', 1, 'one'), ask('u2', 2, 'two')]));
    assert.deepEqual(grouped.slots, []);
    assert.deepEqual(grouped.turns.map(turn => turn.cleanedU), ['one', 'two']);
    assert.deepEqual(claudeSlots([]).slots, []);
  });
});

describe('the head of a main call', () => {
  const only = (entry, ...more) => claudeSlots(chain([entry, ...more])).slots[0].head;

  test('a main call that opens with its body is cued by the body, also when a call shares the row', () => {
    const head = only(assistantToolUse({
      uuid: 'a1', messageId: 'm1', toolUseId: 't1', name: 'Read', input: { file_path: '/a.js' }, text: 'Reading it', timestamp: ts(1),
    }));
    assert.equal(head.cue, cueText('Reading it', 60));
  });

  test('a main call that opens with a call is cued by its calls, the failed mark taken from the result', () => {
    const call = assistantToolUse({
      uuid: 'a1', messageId: 'm1', toolUseId: 't1', name: 'Read', input: { file_path: '/a.js' }, timestamp: ts(1),
    });
    assert.equal(only(call).cue, 'Read → ok: "/a.js"');
    const failed = claudeSlots(chain([call, toolResult({ uuid: 'r1', toolUseId: 't1', content: 'no', isError: true, timestamp: ts(2) })]));
    assert.equal(failed.slots[0].head.cue, 'Read → error: "/a.js"');
  });

  test('parallel calls of one step are joined unfolded and folded once', () => {
    const head = only(assistantObservation({
      uuid: 'a1', messageId: 'm1', timestamp: ts(1), blocks: [
        { type: 'tool_use', id: 't1', name: 'Read', input: { file_path: '/a.js' } },
        { type: 'tool_use', id: 't2', name: 'Read', input: { file_path: '/b.js' } },
      ],
    }));
    assert.equal(head.cue, cueText('Read → ok: /a.js; Read → ok: /b.js', 60));
  });

  test('a result row is never the first row of its main call, a call rewritten after its result included', () => {
    // Row 2 writes the call, row 3 its result, and row 4 writes the call again: the payload that survives is row 4's.
    const at = (sourceOrdinal, observation) => ({
      sourceOrdinal, sourceEntryId: `e${sourceOrdinal}`, timestamp: 1000 + sourceOrdinal, ...observation,
    });
    const call = (sourceOrdinal, input) => at(sourceOrdinal, {
      type: 'tool-use', messageId: 'm1', toolUseId: 't1', name: 'Read', input, provenance: 'assistant',
    });
    const { slots } = slotsOf(claude, [
      call(2, { file_path: '/old.js' }),
      at(3, { type: 'tool-result', toolUseId: 't1', content: 'ok', provenance: 'harness' }),
      call(4, { file_path: '/new.js' }),
    ]);
    assert.deepEqual(slots.map(slot => [slot.key, slot.head.cue]), [[4, 'Read → ok: "/new.js"']]);
  });

  test('the cue width is the parameter object\'s', () => {
    const text = 'a body long enough to be cut around its ellipsis';
    const params = { ...SLOT_SEGMENTATION, cueChars: 8 };
    const { slots } = claudeSlots(chain([say('a1', 1, text)]), { params });
    assert.equal(slots[0].head.cue, cueText(text, 8));
    assert.notEqual(slots[0].head.cue, cueText(text, 60));
  });
});

describe('a ratified question', () => {
  test('cuts at its answering row, which heads the slot with the words of the answer (Claude Code)', () => {
    const grouped = claudeSlots(chain([
      ask('u1', 1, 'plan it'),
      assistantToolUse({
        uuid: 'q1', messageId: 'mq', toolUseId: 'tq', name: 'AskUserQuestion', input: { questions: [] }, text: 'Which path?', timestamp: ts(2),
      }),
      toolResult({ uuid: 'r1', toolUseId: 'tq', content: 'the short one', timestamp: ts(3) }),
      say('a1', 4, 'done'),
    ]), { params: everyGap() });
    assert.deepEqual(shapeOf(grouped), [[1, 2, null, 'user'], [3, 4, 'a', 'user']]);
    assert.deepEqual(grouped.slots[1].head, {
      kind: 'user', sourceOrdinal: 3, sourceEntryId: 'r1', timestamp: Date.parse(ts(3)), text: 'the short one',
    });
    // The question stays with the slot it was asked in, the answer starts the next.
    assert.deepEqual(grouped.slots[0].entities.map(entity => entity.kind), ['body', 'body', 'call']);
    assert.deepEqual(grouped.slots[1].entities.map(entity => entity.kind), ['result', 'body']);
  });

  test('cuts at the result event of DSH, whose seq is the head\'s coordinate', () => {
    const log = sessionLog([
      turnStart(), dshUserMessage({ text: 'Go.' }), stepStart(),
      assistantMessage({
        text: 'Which?', toolCalls: [{ id: 'call_ask', name: 'ask_user_question', arguments: '{"questions":[]}' }], turn: 1,
      }),
      dshToolResult({ callId: 'call_ask', text: JSON.stringify({ answers: [{ id: 'plan', selected: ['Ship now'] }] }) }),
      assistantMessage({ text: 'Shipping.', turn: 1, step: 2 }),
    ]);
    const grouped = dshSlots(log, { params: everyGap() });
    assert.deepEqual(shapeOf(grouped), [[1, 3, null, 'user'], [4, 5, 'a', 'user']]);
    assert.deepEqual(grouped.slots[1].head, {
      kind: 'user', sourceOrdinal: 4, sourceEntryId: '4', timestamp: log[4].time, text: 'Ship now',
    });
  });
});

describe('a host stop', () => {
  const stopLog = (between = []) => sessionLog([
    turnStart({ turn: 0 }), dshUserMessage({ text: 'Run the checks.' }), stepStart({ turn: 0 }),
    assistantMessage({ text: 'Running them.', turn: 0 }),
    ...between,
    assistantMessage({ text: 'Fixing them.', turn: 1, step: 2 }),
  ]);
  const report = text => dshUserMessage({ text, kind: 'subagent-report' });

  test('cuts at the first message that arrived in the gap, which heads the slot by its cue; the others are rows of it', () => {
    const grouped = dshSlots(stopLog([report('Two failures.'), report('A second report.')]), { params: everyGap() });
    assert.deepEqual(shapeOf(grouped), [[1, 3, null, 'user'], [4, 6, 'b', 'arrival']]);
    assert.equal(grouped.slots[1].head.cue, cueText('Two failures.', 60));
    assert.deepEqual(rowsOf(grouped)[1], [4, 5, 6]);
  });

  test('cuts at the later call\'s first row when nothing arrived, the host turn zero counting as one', () => {
    const grouped = dshSlots(stopLog(), { params: everyGap() });
    assert.deepEqual(shapeOf(grouped), [[1, 3, null, 'user'], [4, 4, 'b', 'assistant']]);
    assert.equal(grouped.slots[1].head.cue, cueText('Fixing them.', 60));
  });

  test('is outranked by a user row in the gap, and needs the two host turns to differ', () => {
    const user = dshSlots(stopLog([dshUserMessage({ text: 'Again, please.' })]), { params: everyGap() });
    assert.deepEqual(shapeOf(user), [[1, 3, null, 'user'], [4, 5, 'a', 'user']]);
    const sameTurn = sessionLog([
      turnStart(), dshUserMessage({ text: 'Go.' }), stepStart(),
      assistantMessage({ text: 'One.', turn: 1 }), report('A report.'), assistantMessage({ text: 'Two.', turn: 1, step: 2 }),
    ]);
    assert.deepEqual(shapeOf(dshSlots(sameTurn, { params: everyGap() })), [[1, 4, null, 'user'], [5, 5, 'c', 'assistant']]);
  });

  test('keeps its tier when the head is sealed, the head holding no cue', () => {
    const grouped = dshSlots(stopLog([report('Two failures.')]), { params: everyGap(), sealed: [4] });
    assert.deepEqual(shapeOf(grouped), [[1, 3, null, 'user'], [4, 5, 'b', 'arrival']]);
    assert.equal(grouped.slots[1].sealedHead, true);
    assert.equal(grouped.slots[1].head.cue, null);
  });
});

describe('what is no main call', () => {
  test('an arrival between calls in the same host turn counts no length and does not anchor a cut', () => {
    const log = sessionLog([
      turnStart(), dshUserMessage({ text: 'Continue.' }), stepStart(),
      assistantMessage({ text: 'First.', turn: 1 }), dshUserMessage({ text: 'A note the harness wrote.', kind: 'harness-note' }), assistantMessage({ text: 'Second.', turn: 1, step: 2 }),
    ]);
    const grouped = dshSlots(log, { params: everyGap() });
    assert.deepEqual(shapeOf(grouped), [[1, 4, null, 'user'], [5, 5, 'c', 'assistant']]);
    assert.ok(rowsOf(grouped)[0].includes(4), 'the harness row is a row of the slot it lies in');
  });

  test('an assistant row inside an ACK Turn counts no length, and the ACK head is no cut', () => {
    // 1 q · 2 ans · 3 caveat · 4 /exit echo · 5 stdout · 6 reply inside the ACK Turn · 7 resume · 8 ok
    const grouped = claudeSlots(chain([
      ask('u1', 1, 'deploy it'), say('a1', 2, 'deployed'),
      ask('cav', 3, '<local-command-caveat>Caveat: generated while running local commands.</local-command-caveat>'),
      ask('cmd', 4, '<command-name>/exit</command-name>\n<command-message>exit</command-message>\n<command-args></command-args>'),
      ask('out', 5, '<local-command-stdout>Catch you later!</local-command-stdout>'),
      say('a2', 6, 'No response requested.'),
      ask('u2', 7, 'resume'), say('a3', 8, 'ok'),
    ]), { params: everyGap() });
    assert.deepEqual(grouped.turns.map(turn => turn.classification), ['HEAD', 'ACK', 'HEAD']);
    assert.deepEqual(shapeOf(grouped), [[1, 6, null, 'user'], [7, 8, 'a', 'user']]);
  });
});

describe('stored boundaries', () => {
  // 1 u1 · 2 one · 3 two · 4 u2 · 5 three · 6 four · 7 five · 8 u3 · 9 six · 10 seven
  const entries = () => chain([
    ask('u1', 1, 'first'), say('a1', 2, 'one'), say('a2', 3, 'two'),
    ask('u2', 4, 'second'), say('a3', 5, 'three'), say('a4', 6, 'four'), say('a5', 7, 'five'),
    ask('u3', 8, 'third'), say('a6', 9, 'six'), say('a7', 10, 'seven'),
  ]);
  const record = (sourceOrdinal, slotEnd, hasNote = true) => ({ sourceOrdinal, slotEnd, hasNote });

  test('a record with a stored end and one of the earlier shape each freeze, and the cuts continue after the last', () => {
    const grouped = claudeSlots(entries(), { params: everyGap(), stored: [record(1, 3), record(4, null)] });
    assert.deepEqual(shapeOf(grouped), [
      [1, 3, null, 'user'], [4, 7, null, 'user'], [8, 9, null, 'user'], [10, 10, 'c', 'assistant'],
    ]);
    assert.deepEqual(grouped.slots.map(slot => slot.frozen), [true, true, false, false]);
    assert.deepEqual(rowsOf(grouped), [[1, 2, 3], [4, 5, 6, 7], [8, 9], [10]]);
    assert.equal(grouped.slots[1].head.text, 'second');
  });

  test('a stored end is read as stored, not recomputed from the next head', () => {
    const grouped = claudeSlots(entries(), { params: everyGap(), stored: [record(4, 5)] });
    assert.deepEqual(grouped.slots.slice(0, 2).map(slot => [slot.key, slot.end, slot.frozen]), [[4, 5, true], [6, 6, false]]);
  });

  test('the start after a frozen slot skips arrivals at or before its stored end', () => {
    const grouped = dshSlots(sessionLog([
      turnStart(), dshUserMessage({ text: 'Original task.', kind: 'agent-message' }),
      assistantMessage({ text: 'Found the file.' }),
      dshUserMessage({ text: 'Frozen context.', kind: 'runtime-context' }),
      dshUserMessage({ text: 'Check the tests too.', kind: 'agent-message' }),
      assistantMessage({ text: 'The tests pass.', step: 2 }),
    ]), { stored: [record(2, 3)] });
    assert.deepEqual(shapeOf(grouped), [[2, 3, null, 'assistant'], [4, 5, null, 'arrival']]);
    assert.deepEqual(grouped.slots.map(slot => slot.frozen), [true, false]);
  });

  test('a record of the earlier shape ends before the next stored record, with a note or without, when that comes first', () => {
    const grouped = claudeSlots(entries(), { params: everyGap(), stored: [record(4, null), record(6, null, false)] });
    assert.deepEqual(grouped.slots.slice(0, 2).map(slot => [slot.key, slot.end, slot.frozen]), [[4, 5, true], [6, 6, false]]);
  });

  test('a record without a note freezes nothing', () => {
    const grouped = claudeSlots(entries(), { params: everyGap(), stored: [record(1, 3, false)] });
    assert.deepEqual(grouped, claudeSlots(entries(), { params: everyGap() }));
  });

  test('a record whose anchor is not on the active path is ignored', () => {
    const grouped = claudeSlots(entries(), { params: everyGap(), stored: [record(null, 3), record(null, null)] });
    assert.deepEqual(grouped, claudeSlots(entries(), { params: everyGap() }));
  });

  test('a record whose anchor the address table places freezes its slot, whatever its row heads now', () => {
    // Row 1 is a user row the head rule absorbs: no Turn head, an anchor all the same.
    const rows = () => chain([
      ask('x1', 1, '[Request interrupted by user]'), say('a1', 2, 'one'), ask('u1', 3, 'ask'), say('a2', 4, 'two'),
    ]);
    const grouped = claudeSlots(rows(), { params: everyGap(), stored: [record(1, 2)] });
    assert.deepEqual(shapeOf(grouped), [[1, 2, null, 'assistant'], [3, 4, null, 'user']]);
    assert.deepEqual(grouped.slots.map(slot => slot.frozen), [true, false]);
    assert.deepEqual(rowsOf(grouped), [[1, 2], [3, 4]]);
    // Nothing on that row gives a cue, and nothing is borrowed from another row.
    assert.deepEqual(grouped.slots[0].head, {
      kind: 'assistant', sourceOrdinal: 1, sourceEntryId: 'x1', timestamp: Date.parse(ts(1)), cue: null,
    });
    assert.equal(grouped.slots[0].sealedHead, false);
  });

  describe('the head of a frozen slot', () => {
    // 1 u1 · 2 the question's text row · 3 its call row · 4 the answer · 5 done
    const split = () => chain([
      ask('u1', 1, 'plan it'),
      assistantObservation({ uuid: 'q-text', messageId: 'mq', timestamp: ts(2), blocks: [{ type: 'text', text: 'Which path?' }] }),
      assistantObservation({
        uuid: 'q-call', messageId: 'mq', timestamp: ts(3),
        blocks: [{ type: 'tool_use', id: 'tq', name: 'AskUserQuestion', input: { questions: [] } }],
      }),
      toolResult({ uuid: 'r1', toolUseId: 'tq', content: 'the short one', timestamp: ts(4) }),
      say('a1', 5, 'done'),
    ]);
    const frozenAt3 = input => claudeSlots(split(), { params: everyGap(), stored: [record(3, null)], ...input });

    test('is read off the stored anchor row, not the first row of the call that row belongs to', () => {
      const grouped = frozenAt3();
      assert.deepEqual(shapeOf(grouped), [[3, 3, null, 'assistant'], [4, 5, null, 'user']]);
      assert.deepEqual(grouped.slots[0].head, {
        kind: 'assistant', sourceOrdinal: 3, sourceEntryId: 'q-call', timestamp: Date.parse(ts(3)), cue: 'AskUserQuestion → ok',
      });
    });

    // 1 the first of one message's two tools · 2 the second · 3 the first's result · 4 the second's · 5 done
    const parallel = () => chain([
      assistantToolUse({ uuid: 'p1', messageId: 'mp', toolUseId: 'tp1', name: 'read', input: { file_path: 'file1' }, timestamp: ts(1) }),
      assistantToolUse({ uuid: 'p2', messageId: 'mp', toolUseId: 'tp2', name: 'write', input: { file_path: 'file2' }, timestamp: ts(2) }),
      toolResult({ uuid: 'pr1', toolUseId: 'tp1', content: 'one', timestamp: ts(3) }),
      toolResult({ uuid: 'pr2', toolUseId: 'tp2', content: 'two', timestamp: ts(4) }),
      say('a1', 5, 'done'),
    ]);

    test('is the cue of the whole step where the anchor is its first row, the cue a slot cut there holds', () => {
      const cut = claudeSlots(parallel(), { params: everyGap() }).slots[0].head;
      const frozen = claudeSlots(parallel(), { params: everyGap(), stored: [record(1, 4)] }).slots[0];
      assert.equal(frozen.frozen, true);
      assert.deepEqual(frozen.head, cut);
      assert.match(frozen.head.cue, /file1.*file2/);
    });

    test('is the cue of the entities on the row alone where the anchor is a later row of its call', () => {
      const frozen = claudeSlots(parallel(), { params: everyGap(), stored: [record(2, 4)] }).slots[0];
      assert.equal(frozen.head.cue, 'write → ok: "file2"');
    });

    test('takes its sealed state from that row alone', () => {
      assert.equal(frozenAt3({ sealed: [2] }).slots[0].sealedHead, false);
      assert.equal(frozenAt3({ sealed: [2] }).slots[0].head.cue, 'AskUserQuestion → ok');
      const sealed = frozenAt3({ sealed: [3] }).slots[0];
      assert.deepEqual([sealed.sealedHead, sealed.head.cue, sealed.head.sourceOrdinal], [true, null, 3]);
    });

    test('is an arrival when the anchor row is an arriving message', () => {
      const log = sessionLog([
        turnStart({ turn: 0 }), dshUserMessage({ text: 'Run the checks.' }), stepStart({ turn: 0 }),
        assistantMessage({ text: 'Running them.', turn: 0 }), dshUserMessage({ text: 'Two failures.', kind: 'subagent-report' }),
        assistantMessage({ text: 'Fixing them.', turn: 1, step: 2 }),
      ]);
      const { slots } = dshSlots(log, { params: everyGap(), stored: [record(4, 5)] });
      assert.deepEqual(shapeOf({ slots }), [[4, 5, null, 'arrival']]);
      assert.equal(slots[0].head.cue, cueText('Two failures.', 60));
    });

    test('has no cue for an anchor row that holds no entity of its own, such as a row a later row of its message rewrote', () => {
      const rows = chain([ask('u1', 1, 'go'), say('w1', 2, 'old'), assistantObservation({
        uuid: 'w2', messageId: 'm-w1', timestamp: ts(3), blocks: [{ type: 'text', text: 'new' }],
      })]);
      const grouped = claudeSlots(rows, { params: everyGap(), stored: [record(2, 3)] });
      assert.deepEqual(grouped.slots[0].head, { kind: 'assistant', sourceOrdinal: 2, sourceEntryId: null, timestamp: null, cue: null });
      assert.deepEqual(rowsOf(grouped), [[3]]);
    });
  });

  test('a record of the earlier shape keeps the whole remainder while no Turn head or record follows it', () => {
    const grouped = claudeSlots(chain([ask('u1', 1, 'only'), say('a1', 2, 'one'), say('a2', 3, 'two')]), {
      params: everyGap(), stored: [record(1, null)],
    });
    assert.deepEqual(shapeOf(grouped), [[1, 3, null, 'user']]);
    assert.equal(grouped.slots[0].frozen, true);
  });

  test('an earlier-shape ask record anchored on its call ends before the answer, which then opens a new slot', () => {
    const rows = () => chain([
      ask('u1', 1, 'plan it'),
      assistantToolUse({
        uuid: 'q1', messageId: 'mq', toolUseId: 'tq', name: 'AskUserQuestion', input: { questions: [] }, text: 'Which path?', timestamp: ts(2),
      }),
      toolResult({ uuid: 'r1', toolUseId: 'tq', content: 'the short one', timestamp: ts(3) }),
      say('a1', 4, 'done'),
    ]);
    const grouped = claudeSlots(rows(), { params: everyGap(), stored: [record(2, null)] });
    assert.deepEqual(shapeOf(grouped), [[2, 2, null, 'assistant'], [3, 4, null, 'user']]);
    assert.deepEqual(grouped.slots.map(slot => slot.frozen), [true, false]);
    assert.equal(grouped.slots[0].head.cue, cueText('Which path?', 60));
  });

  test('the rows between the last frozen row and the start belong to no slot', () => {
    const grouped = claudeSlots(chain([
      ask('u1', 1, 'first'), say('a1', 2, 'one'), ask('x1', 3, '[Request interrupted by user]'), say('a2', 4, 'two'),
    ]), { params: everyGap(), stored: [record(1, 2)] });
    assert.deepEqual(shapeOf(grouped), [[1, 2, null, 'user'], [4, 4, null, 'assistant']]);
    assert.deepEqual(rowsOf(grouped), [[1, 2], [4]]);
  });
});

describe('a sealed row', () => {
  const rows = () => chain([ask('u1', 1, 'go'), say('a1', 2, 'x'), say('a2', 3, 'x'), say('a3', 4, 'x')]);

  test('a sealed main call is an indistinct gap whatever its cue, and its head holds no cue', () => {
    const open = claudeSlots(rows(), { params: everyGap(1) });
    const sealed = claudeSlots(rows(), { params: everyGap(1), sealed: [3] });
    assert.deepEqual(open.slots.map(slot => slot.tier), [null, 'd', 'd']);
    assert.deepEqual(sealed.slots.map(slot => slot.tier), [null, 'd', 'c']);
    assert.deepEqual(sealed.slots.map(slot => slot.sealedHead), [false, true, false]);
    assert.equal(sealed.slots[1].head.cue, null);
    assert.equal(sealed.slots[1].head.sourceOrdinal, 3);
  });

  test('it still holds a place in the lookback, and its cue is not compared with the cues after it', () => {
    // Without the sealed call the lookback of one call would reach back to the unsealed `x` before it.
    const { slots } = claudeSlots(rows(), { params: everyGap(1), sealed: [3] });
    assert.equal(slots[2].tier, 'c');
  });

  test('a sealed user row still prints its words', () => {
    const { slots } = claudeSlots(rows(), { params: everyGap(1), sealed: [1] });
    assert.equal(slots[0].sealedHead, false);
    assert.equal(slots[0].head.text, 'go');
  });

  test('the sealed rows may come as a set', () => {
    assert.deepEqual(claudeSlots(rows(), { params: everyGap(1), sealed: new Set([3]) }), claudeSlots(rows(), { params: everyGap(1), sealed: [3] }));
  });
});

describe('the lookback', () => {
  const calls = texts => chain([ask('u1', 1, 'go'), ...texts.map((text, at) => say(`a${at}`, at + 2, text))]);
  const tiersOf = (texts, lookbackShare) => claudeSlots(calls(texts), { params: everyGap(lookbackShare) }).slots.map(slot => slot.tier);

  test('reaches back the main calls the share of the distinct natural length makes, a repeat inside it being indistinct', () => {
    assert.deepEqual(tiersOf(['x', 'y', 'z', 'x'], 2), [null, 'c', 'c', 'c']);
    assert.deepEqual(tiersOf(['x', 'y', 'z', 'x'], 3), [null, 'c', 'c', 'd']);
  });

  test('reaches back one call at least', () => {
    assert.deepEqual(tiersOf(['x', 'x'], 0.1), [null, 'd']);
    assert.deepEqual(tiersOf(['x', 'y', 'x'], 0.1), [null, 'c', 'c']);
  });

  test('does not reach back past the rows it is given, so an Epoch\'s own rows keep it inside the Epoch', () => {
    const entries = [
      // The call the compact replaces: a root with no measured call behind it is session-start preamble, no boundary.
      ...chain([ask('u0', 1, 'earlier'), assistantObservation({
        uuid: 'p0', messageId: 'm-p0', timestamp: ts(2), blocks: [{ type: 'text', text: 'same' }], usage: usage({ input: 2, output: 5, cacheRead: 10_000 }),
      })]),
      ...chain([compactSummary({ uuid: 'c1', timestamp: ts(3) }), ask('u1', 4, 'go'), say('p1', 5, 'other'), say('p2', 6, 'same')]),
    ];
    const observations = observationsOf(entries);
    const boundary = observations.findLastIndex(observation => observation.type === 'epoch-boundary');
    assert.notEqual(boundary, -1);
    const params = everyGap(3);
    assert.equal(slotsOf(claude, observations, { params }).slots.at(-1).tier, 'd');
    assert.equal(slotsOf(claude, observations.slice(boundary + 1), { params }).slots.at(-1).tier, 'c');
  });
});

describe('the parameter object', () => {
  // Twelve main calls of one cue and no user row: every gap is indistinct.
  const repeats = () => chain(Array.from({ length: 12 }, (_, at) => say(`a${at}`, at + 1, 'same')));

  test('replaces the constants, which are the default', () => {
    const byDefault = claudeSlots(repeats());
    assert.deepEqual(byDefault, claudeSlots(repeats(), { params: SLOT_SEGMENTATION }));
    assert.deepEqual(byDefault.slots.map(slot => slot.key), [1]);
    const params = { ...SLOT_SEGMENTATION, naturalLengths: { ...SLOT_SEGMENTATION.naturalLengths, indistinct: 3 } };
    const cuts = partitionSlots(Array.from({ length: 12 }, (_, at) => ({ gap: at === 0 ? null : 'd' })), params);
    assert.ok(cuts.length > 0);
    assert.deepEqual(claudeSlots(repeats(), { params }).slots.map(slot => slot.key), [1, ...cuts.map(at => at + 1)]);
  });
});

describe('what the read side shares with the frozen slots', () => {
  test('the end of an earlier-shape record is the row before the nearer of the next stored record and the next History Turn head', () => {
    assert.equal(legacySlotEnd(1, [1, 5, 9], [1, 7], 20), 4);
    assert.equal(legacySlotEnd(1, [1, 9], [1, 7], 20), 6);
    assert.equal(legacySlotEnd(1, [1, 5], [1, 5], 20), 4, 'a record and a head on one row');
  });

  test('nothing after the key takes the last row; a record or head at the key itself bounds nothing', () => {
    assert.equal(legacySlotEnd(9, [1, 9], [1, 7, 9], 20), 20);
    assert.equal(legacySlotEnd(1, [1], [1], 12), 12);
  });

  test('the last row is the row of the last row entity, none when there is no entity', () => {
    assert.equal(lastRowOf([{ sourceOrdinal: 3 }, { sourceOrdinal: 3 }, { sourceOrdinal: 8 }]), 8);
    assert.equal(lastRowOf([]), -Infinity);
  });
});
