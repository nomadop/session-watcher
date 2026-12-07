// test/turn.test.js — shared Turn grouping, the Turn Head constructor, and the read projections.
// Every case drives `groupTurns` with a SYNTHETIC rule list: shared grouping sees a classification and a
// text and never a Harness vocabulary, so the rules here key on markers the fixtures write themselves.
// The Claude Code rules and their own behaviour live in test/claude-code.history-turn-rules.test.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ABSORB, PASS, activePathOrdinals, admitsTurn, buildSkeleton, groupSlots, groupTurns, slotKeysOf,
  snapshotDigest,
} from '../lib/turn.js';
import { enumerateDialogueEntities, enumerateDialogueLines, projectDialogue } from '../lib/dialogue-fold.js';
import {
  assistantObservation, assistantToolUse, chain, observationsOf, toolResult, ts, userMessage,
} from './helpers/transcript-fixtures.js';

// A synthetic composition, ordered the way a real one is: the visible-line rule first, the tool rule
// second. `ACK:` and `ABSORB:` prefixes stand in for whatever a Harness reads to reach those classes.
const RULES = [
  (line) => {
    if (line.kind !== 'visible' || line.message.role !== 'human') return PASS;
    const text = String(line.message.text);
    if (text.startsWith('ACK:')) return { kind: 'ACK', text: text.slice(4) };
    if (text.startsWith('ABSORB:')) return ABSORB;
    return { kind: 'HEAD', text };
  },
  (line) => {
    if (line.kind !== 'tool' || line.tool.name !== 'Ratify') return PASS;
    return { kind: 'HEAD', text: String(line.tool.result ?? '') };
  },
];

const linesOf = (entries) => enumerateDialogueLines(projectDialogue(observationsOf(entries)).folds);
const turnsOf = (entries) => groupTurns(linesOf(entries), RULES);

// What a capture hands the skeleton and the digest: the Turns, the slots of the same rows and their entities.
const captureOfObservations = (observations) => {
  const { folds } = projectDialogue(observations);
  const entities = enumerateDialogueEntities(folds);
  const { turns, slots } = groupSlots(enumerateDialogueLines(folds), RULES, { entities });
  return { turns, slots, entities, sealed: new Set() };
};
const captureOf = (entries) => captureOfObservations(observationsOf(entries));

// U, A, an absorbed line, A, U — the shape that pins "every line after the first head lands in one span".
const spanEntries = chain([
  userMessage({ uuid: 'u1', text: '第一个问题', timestamp: ts(1) }),
  assistantObservation({ uuid: 'a1', messageId: 'm1', timestamp: ts(2),
    blocks: [{ type: 'text', text: '回答' }] }),
  userMessage({ uuid: 'i1', text: 'ABSORB:[Request interrupted by user]', timestamp: ts(3) }),
  assistantObservation({ uuid: 'a2', messageId: 'm2', timestamp: ts(4),
    blocks: [{ type: 'text', text: '续答' }] }),
  userMessage({ uuid: 'u2', text: '第二个问题', timestamp: ts(5) }),
]);

// A head-less opening: the first row is an assistant one, which is what a current-epoch suffix looks like
// when the boundary cut lands mid-turn.
const preHeadEntries = chain([
  assistantObservation({ uuid: 'a0', messageId: 'm0', timestamp: ts(1),
    blocks: [{ type: 'text', text: '第一个 head U 之前的行' }] }),
  userMessage({ uuid: 'u1', text: '第一个问题', timestamp: ts(2) }),
  assistantObservation({ uuid: 'a1', messageId: 'm1', timestamp: ts(3),
    blocks: [{ type: 'text', text: '回答' }] }),
]);

// ── Span grouping ──────────────────────────────────────────────────────────────

test('groupTurns: ABSORB 留在 span 内、不开 turn；第一个 head 之后每行恰好落一个 span', () => {
  const lines = linesOf(spanEntries);
  const turns = groupTurns(lines, RULES);
  assert.equal(turns.length, 2);
  assert.equal(turns[0].lines.length, 4);
  assert.equal(turns.reduce((n, t) => n + t.lines.length, 0), lines.length);
});

test('groupTurns: 第一个 head 之前的行不落任何 span —— 不为它造 identity', () => {
  const lines = linesOf(preHeadEntries);
  assert.equal(lines.length, 3);
  const turns = groupTurns(lines, RULES);
  assert.equal(turns.length, 1);
  assert.equal(turns.reduce((n, t) => n + t.lines.length, 0), lines.length - 1);
  assert.ok(!turns.some(t => t.lines.some(l => l.sourceEntryId === 'a0')),
    '被丢的行不得出现在任何 span 里');
  assert.ok(!turns.some(t => t.sourceEntryId === 'a0'), '被丢的行不得成为任何 turn 的持久化 identity');
});

test('groupTurns: a bare command is a Turn of its own head line and makes no slot', () => {
  const entries = [userMessage({ uuid: 'c1', text: '/clear', timestamp: ts(1) })];
  const turns = turnsOf(entries);
  assert.equal(turns.length, 1);
  assert.equal(turns[0].lines.length, 1);
  assert.deepEqual(captureOf(entries).slots, []);
});

test('groupTurns: a tool line is a line of the open Turn, and its call is what makes the slot the Turn heads', () => {
  const entries = chain([
    userMessage({ uuid: 'u1', text: '跑一下', timestamp: ts(1) }),
    assistantToolUse({ uuid: 'a1', messageId: 'm1', toolUseId: 'tu1', name: 'Bash',
      input: { command: 'ls' }, timestamp: ts(2) }),
    toolResult({ uuid: 'r1', toolUseId: 'tu1', content: 'ok' }),
  ]);
  const turns = turnsOf(entries);
  assert.equal(turns.length, 1);
  assert.deepEqual(turns[0].lines.map(line => line.kind), ['visible', 'tool']);
  assert.deepEqual(slotKeysOf(captureOf(entries).slots), ['1']);
});

// ── The Turn Head constructor ──────────────────────────────────────────────────

test('Turn Head: 三个 source fact 全部取自胜出那一行，text 取自规则', () => {
  const turns = turnsOf(chain([
    userMessage({ uuid: 'head-row', text: '第一个问题', timestamp: ts(4) }),
    assistantObservation({ uuid: 'a1', messageId: 'm1', timestamp: ts(5),
      blocks: [{ type: 'text', text: '回答' }] }),
  ]));
  assert.deepEqual(
    [turns[0].sourceOrdinal, turns[0].sourceEntryId, turns[0].timestamp, turns[0].cleanedU],
    [1, 'head-row', Date.parse(ts(4)), '第一个问题'],
  );
});

test('Turn Head: 工具行开出的 turn 整套取自它的结果行 —— 承载用户原话的行 —— 与调用行和它的 fold 无关', () => {
  const turns = turnsOf(chain([
    userMessage({ uuid: 'u1', text: '开始', timestamp: ts(1) }),
    assistantObservation({ uuid: 'body-row', messageId: 'm1', timestamp: ts(2),
      blocks: [{ type: 'text', text: '先说一句' }] }),
    assistantToolUse({ uuid: 'tool-row', messageId: 'm1', toolUseId: 'tu1', name: 'Ratify',
      input: {}, timestamp: ts(3) }),
    toolResult({ uuid: 'result-row', toolUseId: 'tu1', content: '裁定文本', timestamp: ts(9) }),
  ]));
  const ratified = turns[1];
  assert.deepEqual(
    [ratified.sourceOrdinal, ratified.sourceEntryId, ratified.timestamp, ratified.cleanedU],
    [4, 'result-row', Date.parse(ts(9)), '裁定文本'],
  );
  // The line itself still names the row that wrote the call: only the head's coordinates move.
  assert.deepEqual([ratified.lines[0].kind, ratified.lines[0].sourceOrdinal, ratified.lines[0].sourceEntryId],
    ['tool', 3, 'tool-row']);
});

test('Turn Head: 规则只给分类与文本 —— 一个只回 text 的规则不能改任何 source fact', () => {
  const lines = linesOf([userMessage({ uuid: 'only-row', text: '问', timestamp: ts(2) })]);
  const [turn] = groupTurns(lines, [() => ({
    kind: 'HEAD', text: 'projected', sourceOrdinal: 999, sourceEntryId: 'invented', timestamp: 1,
  })]);
  assert.equal(turn.cleanedU, 'projected');
  assert.deepEqual([turn.sourceOrdinal, turn.sourceEntryId, turn.timestamp],
    [1, 'only-row', Date.parse(ts(2))]);
});

test('Turn Head: 没有 identity 或时间的行照旧开 turn —— 只有捕获才要求它们', () => {
  const [turn] = groupTurns(linesOf([
    userMessage({ uuid: null, text: '问', timestamp: 'not-a-timestamp' }),
  ]), RULES);
  assert.equal(turn.sourceEntryId, null);
  assert.equal(turn.timestamp, null);
  assert.equal(turn.cleanedU, '问');
});

// ── ACK ────────────────────────────────────────────────────────────────────────

// One synthetic-ACK seam case: the classification, not any Harness echo, is what keeps its folds from counting as main
// calls of a note slot.
test('ACK turn 保留全部行与 Turn Record，它的行落在所在的槽里', () => {
  const entries = chain([
    userMessage({ uuid: 'u1', text: '干活', timestamp: ts(1) }),
    assistantObservation({ uuid: 'a1', messageId: 'm1', timestamp: ts(2),
      blocks: [{ type: 'text', text: '做完了' }] }),
    userMessage({ uuid: 'ack', text: 'ACK:/exit', timestamp: ts(3) }),
    userMessage({ uuid: 'out', text: 'ABSORB:Catch you later!', timestamp: ts(4) }),
    assistantObservation({ uuid: 'a2', messageId: 'm2', timestamp: ts(5),
      blocks: [{ type: 'text', text: 'No response requested.' }] }),
    userMessage({ uuid: 'u2', text: '接着干', timestamp: ts(6) }),
    assistantObservation({ uuid: 'a3', messageId: 'm3', timestamp: ts(7),
      blocks: [{ type: 'text', text: 'ok' }] }),
  ]);
  const turns = turnsOf(entries);
  assert.deepEqual(turns.map(t => t.classification), ['HEAD', 'ACK', 'HEAD']);
  // Its lines are all retained, so a Turn Record and its rows in a skeleton block still exist for it.
  assert.deepEqual(turns[1].lines.map(l => l.sourceEntryId), ['ack', 'out', 'a2']);
  assert.equal(turns[1].cleanedU, '/exit');
  // The three short turns fall in the one slot the first message opens: the head of an ACK turn is no cut, and its
  // echo is the user's own row in that block.
  const capture = captureOf(entries);
  assert.deepEqual(slotKeysOf(capture.slots), ['1']);
  const skeleton = buildSkeleton(capture, 'sess-A');
  assert.ok(skeleton.includes('Catch you later!'), 'the absorbed line is still visible to a producer');
  assert.ok(skeleton.includes('T    3 | U   : /exit'), 'the head of an ACK turn is a user row of the block');
  assert.deepEqual(skeleton.match(/NOTE\[\d+\]: ____/g), ['NOTE[1]: ____']);
});

// ── Arriving messages ──────────────────────────────────────────────────────────

// Hand-written observations, because only DSH writes an arriving message and the shared Turn code reads
// no host: an ordinal alone gives a row its identity and time.
const rowAt = (ordinal, observation) =>
  ({ sourceOrdinal: ordinal, sourceEntryId: `e${ordinal}`, timestamp: 1000 + ordinal, ...observation });
const humanAt = (ordinal, text) => [
  rowAt(ordinal, { type: 'turn-boundary', provenance: 'human' }),
  rowAt(ordinal, { type: 'text', role: 'human', text, messageId: `h${ordinal}`, provenance: 'human' }),
];
const assistantAt = (ordinal, text) =>
  rowAt(ordinal, { type: 'text', role: 'assistant', text, messageId: `m${ordinal}`, provenance: 'assistant' });
const arrivalAt = (ordinal, text) =>
  rowAt(ordinal, { type: 'text', role: 'harness', text, messageId: `x${ordinal}`, provenance: 'harness' });
const turnsOfObservations = observations =>
  groupTurns(enumerateDialogueLines(projectDialogue(observations).folds), RULES);

// The same turn with and without an arriving message in it, the arrival once amid its assistant lines and
// once after the last: neither may change what a producer or a fingerprint sees.
const ARRIVAL_SHAPES = [
  ['amid the assistant lines',
    [...humanAt(1, '问'), assistantAt(2, '第一条'), assistantAt(4, '第二条'), assistantAt(5, '第三条')],
    [...humanAt(1, '问'), assistantAt(2, '第一条'), arrivalAt(3, 'ARRIVAL-MARKER'), assistantAt(4, '第二条'), assistantAt(5, '第三条')]],
  ['after the only assistant line',
    [...humanAt(1, '问'), assistantAt(2, '唯一一条')],
    [...humanAt(1, '问'), assistantAt(2, '唯一一条'), arrivalAt(3, 'ARRIVAL-MARKER')]],
];

test('arriving message: 它是 turn 内的一行，不开 turn', () => {
  const turns = turnsOfObservations([...humanAt(1, '问'), arrivalAt(2, 'ARRIVAL-MARKER')]);
  assert.equal(turns.length, 1);
  assert.deepEqual(turns[0].lines.map(line => line.message.role), ['human', 'harness']);
  assert.deepEqual(captureOfObservations([...humanAt(1, '问'), arrivalAt(2, 'ARRIVAL-MARKER')]).slots, [], 'no main call, no slot');
});

test('arriving message: 第一个 head 之前的到达消息不属于任何 turn', () => {
  const turns = turnsOfObservations([arrivalAt(1, 'ARRIVAL-MARKER'), ...humanAt(2, '问')]);
  assert.equal(turns.length, 1);
  assert.deepEqual(turns[0].lines.map(line => line.message.role), ['human']);
});

for (const [shape, without, withArrival] of ARRIVAL_SHAPES) {
  test(`arriving message ${shape}: 骨架不印它，不计入 A 的条数与采样`, () => {
    const skeleton = buildSkeleton(captureOfObservations(withArrival), 'sess-A');
    assert.ok(!skeleton.includes('ARRIVAL-MARKER'));
    assert.equal(skeleton, buildSkeleton(captureOfObservations(without), 'sess-A'));
  });

  test(`arriving message ${shape}: 它是捕获里的一行，进快照摘要`, () => {
    assert.notEqual(snapshotDigest(captureOfObservations(withArrival)), snapshotDigest(captureOfObservations(without)));
  });
}

// ── The address table ──────────────────────────────────────────────────────────

test('activePathOrdinals: 投影输入里每条观测的 identity → 它的 source ordinal，非头行也可查', () => {
  const ordinals = activePathOrdinals(observationsOf(chain([
    userMessage({ uuid: 'u1', text: '问', timestamp: ts(1) }),
    assistantObservation({ uuid: 'a1', messageId: 'm1', timestamp: ts(2),
      blocks: [{ type: 'text', text: '答' }] }),
    assistantToolUse({ uuid: 'a2', messageId: 'm2', toolUseId: 'tu1', name: 'Read', input: {}, timestamp: ts(3) }),
    toolResult({ uuid: 'r1', toolUseId: 'tu1', content: 'ok', timestamp: ts(4) }),
  ])));
  assert.deepEqual([...ordinals.entries()], [['u1', 1], ['a1', 2], ['a2', 3], ['r1', 4]]);
});

test('activePathOrdinals: 旧发问锚点（提问行）与新发问头（结果行）都可寻址', () => {
  const observations = observationsOf(chain([
    userMessage({ uuid: 'u1', text: '开始', timestamp: ts(1) }),
    assistantObservation({ uuid: 'a1', messageId: 'm1', timestamp: ts(2),
      blocks: [{ type: 'text', text: '先确认一件事' }] }),
    assistantToolUse({ uuid: 'ask1', messageId: 'm1', toolUseId: 'tu1', name: 'Ratify',
      input: {}, timestamp: ts(3) }),
    toolResult({ uuid: 'ans1', toolUseId: 'tu1', content: '裁定', timestamp: ts(9) }),
  ]));
  const ordinals = activePathOrdinals(observations);
  const ratified = groupTurns(enumerateDialogueLines(projectDialogue(observations).folds), RULES)
    .find(turn => turn.cleanedU === '裁定');
  assert.equal(ordinals.get('ans1'), ratified.sourceOrdinal);
  assert.equal(ordinals.get('ans1'), 4);
  assert.equal(ordinals.get('ask1'), 3);
});

test('activePathOrdinals: 被同一 message.id 的后一行改写、不再是任何实体坐标的行仍在表里', () => {
  const observations = observationsOf(chain([
    userMessage({ uuid: 'u1', text: '问', timestamp: ts(1) }),
    assistantObservation({ uuid: 'a1', messageId: 'm1', timestamp: ts(2),
      blocks: [{ type: 'text', text: '初稿' }] }),
    assistantObservation({ uuid: 'a2', messageId: 'm1', timestamp: ts(3),
      blocks: [{ type: 'text', text: '终稿' }] }),
  ]));
  const entities = enumerateDialogueEntities(projectDialogue(observations).folds);
  assert.equal(entities.some(entity => entity.sourceEntryId === 'a1'), false);
  assert.equal(activePathOrdinals(observations).get('a1'), 2);
});

test('activePathOrdinals: 无 identity 的观测不进 map，重复 identity 首见者胜', () => {
  const ordinals = activePathOrdinals([
    { type: 'usage', sourceEntryId: null, sourceOrdinal: 1 },
    { type: 'text', sourceEntryId: '', sourceOrdinal: 1 },
    { type: 'text', sourceEntryId: 'dup', sourceOrdinal: 2 },
    { type: 'usage', sourceEntryId: 'dup', sourceOrdinal: 2 },
    { type: 'text', sourceEntryId: 'dup', sourceOrdinal: 9 },
  ]);
  assert.deepEqual([...ordinals.entries()], [['dup', 2]]);
});

test('admitsTurn: through 含端点，after 不含端点，after 为 null 时下界开放', () => {
  const bounded = { window: { after: 100, through: 200 } };
  assert.equal(admitsTurn(bounded, 200), true);      // through inclusive
  assert.equal(admitsTurn(bounded, 201), false);
  assert.equal(admitsTurn(bounded, 100), false);     // after exclusive
  assert.equal(admitsTurn(bounded, 101), true);
  assert.equal(admitsTurn(bounded, 99), false);
  const unbounded = { window: { after: null, through: 200 } };
  assert.equal(admitsTurn(unbounded, 0), true);
  assert.equal(admitsTurn(unbounded, -5), true);
  assert.equal(admitsTurn(unbounded, 201), false);
});

test('admitsTurn: null 与 undefined 的时间戳被任何窗口接纳', () => {
  const bounded = { window: { after: 100, through: 200 } };
  assert.equal(admitsTurn(bounded, null), true);
  assert.equal(admitsTurn(bounded, undefined), true);
});
