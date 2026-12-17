// What the settlement drawer shows of recall: the evidence an answer gives, the settlement the host priced and the view the drawers read of it, the cost composition, the share of pure recall steps and the target graph, `monitor-recall-model.js`.
// The answers are the host's own writing (`settlementValue`) of attempts and recall evidence written by hand, over the channel's JSON; the figures are worked out by hand.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { seriesOf } from '../dsh/src/client/monitor-context-model.js';
import {
  evidenceOf, settlementViewOf, compositionOf, shareOf, targetGraphOf, linkOf, selectionOf, rowOf, linesTextOf, excerptOf,
} from '../dsh/src/client/monitor-recall-model.js';
import { settlementForSegment } from '../lib/compaction-economics.js';
import { settlementWireOf } from '../lib/compaction-wire.js';
import { zh } from '../dsh/src/client/locales.js';
import { settlementValue } from './helpers/dsh-monitor-wire.js';

const t = (key, params) => zh[key].replace(/\{(\w+)\}/g, (_, name) => String(params?.[name]));

// A committed attempt as the answers carry it: a summary call that cost 100 + 2 × 50 = 200 read-price tokens priced at ratio 2, its first call after the seal missing 30 tokens (a rebuild of 30), and the cut it made.
const attempt = (id, { stepN, cut = 100, miss = 30, usage = { input: 50, output: 5, cacheRead: 100, cacheWrite: 0 } } = {}) => ({
  id, status: 'committed', epoch: 0, contextChange: { before: 1000, after: 1000 - cut, delta: -cut, miss }, call: { usage }, stepN, cRatio: 2,
});
const ACTIVITY = { covered: true, judged: 10, pure: 4, targets: [], pruned: [] };
// The segment's answer as the host sends it; `over` is the evidence it prices from. A key given as undefined is left out, which the case of a segment with no seal does for its `activity` (the host sends one beside every seal) and a test of the view's tolerance does with a seal.
const answer = (over = {}) => settlementValue({
  epoch: 1, attempts: [attempt(10, { stepN: 4 }), attempt(20, { stepN: 4 })], tailCalls: 2, cut: { segment: 0, through: 99 }, activity: ACTIVITY, ...over,
});
const ready = value => ({ kind: 'ready', value });
// The list's own settlement of a segment, as the host sends it.
const listedOf = (attempts, tailCalls) => settlementWireOf(settlementForSegment(attempts, { epoch: 1, tailCalls }));

// ── The evidence ─────────────────────────────────────────────────────────────

test('an answer is evidence by what it holds: none yet, a failure, or a ready answer, with the recall activity where the segment has it', () => {
  assert.deepEqual(evidenceOf(null), { state: 'pending' });
  assert.deepEqual(evidenceOf(undefined), { state: 'pending' });
  assert.deepEqual(evidenceOf({ kind: 'unavailable' }), { state: 'unavailable' });
  assert.deepEqual(evidenceOf({ kind: 'unreachable', message: 'x' }), { state: 'unavailable' });
  assert.deepEqual(evidenceOf(ready(answer())), { state: 'ready', activity: ACTIVITY });
  const unsealed = evidenceOf(ready(answer({ attempts: [], tailCalls: 0, activity: undefined })));
  assert.deepEqual([unsealed.state, unsealed.activity], ['ready', undefined], 'a segment with no seal has no activity, which is no failure');
});

test('the two drawers read one answer alike, its own base and never the listed settlement, which stands only where no answer is there', () => {
  const listed = listedOf([attempt(10, { stepN: 3 })], 1);
  const value = answer();

  assert.deepEqual(settlementViewOf(listed, ready(value)).base, value.base);
  assert.deepEqual(settlementViewOf(null, ready(value)).base, value.base, 'the current drawer has no list');
  assert.equal(settlementViewOf(listed, null).base, listed, 'before the answer');
  assert.equal(settlementViewOf(listed, { kind: 'unreachable', message: 'x' }).base, listed);
  assert.equal(settlementViewOf(null, ready(value)).priced, true);
  assert.equal(settlementViewOf(null, null).base, null);
  assert.equal(settlementViewOf(null, { kind: 'unavailable' }).priced, false);
  assert.equal(settlementViewOf(listed, null).priced, true, 'the list prices what it lists');
  assert.equal(settlementViewOf(listed, null).adjusted, false, 'and adjusts nothing');
});

const UNPRICED = { ...attempt(10, { stepN: 3 }), contextChange: null };

test('an answer that prices nothing prices nothing: the list\'s figures of another cut are not shown beside its evidence, and its adjustments are not applied to them', () => {
  const listed = listedOf([attempt(10, { stepN: 3 })], 1);
  const recall = { steps: [{ at: 7, seq: 70, usage: { input: 20, output: 3, cacheRead: 40, cacheWrite: 0 }, ratio: 2 }], cuts: [] };
  const targets = [{ seq: 5, type: 'user/message', at: 2, reads: [{ at: 7, seq: 70 }] }];
  const value = answer({ attempts: [UNPRICED], tailCalls: 1, recall, activity: { covered: true, judged: 4, pure: 1, targets } });
  const view = settlementViewOf(listed, ready(value));

  assert.equal(listed.rows[0].saved === null, false, 'the list has figures for it');
  assert.equal(view.evidence.state, 'ready');
  assert.deepEqual([view.priced, view.adjusted, view.curve, value.report, value.status], [false, false, null, null, { sealed: true, priced: false, partial: false }]);
  assert.equal(view.report, view.base, 'nothing to adjust');
  assert.equal(view.report.recall, undefined, 'no recall cost counted over compactions with no cost');
  assert.deepEqual(view.base.rows.map(({ id, ordinal, saved, cost }) => [id, ordinal, saved, cost]), [[10, listed.rows[0].ordinal, null, null]], 'the compaction of the list stays, its figures are the answer\'s: none');
  assert.deepEqual(shareOf(view.evidence), { pure: 1, judged: 4, percent: '25.0%' }, 'the rate does not wait for the figures');
  assert.equal(targetGraphOf(view, null, 392, t).rows.length, 1, 'the target stays usable');
});

test('a ready answer adjusts the report by its recall evidence and, with none to adjust by, shows the base as the report', () => {
  const recall = { steps: [{ at: 7, seq: 70, usage: { input: 20, output: 3, cacheRead: 40, cacheWrite: 0 }, ratio: 2 }], cuts: [] };
  const adjusted = settlementViewOf(null, ready(answer({ recall })));
  const plain = settlementViewOf(null, ready(answer()));

  assert.equal(adjusted.report.cost - plain.report.cost, 40 + 2 * 20);
  assert.equal(plain.report, plain.base, 'a ready answer with nothing to adjust by: the wire says so with a null recall, the view with the base itself, after the channel as before it');
  assert.equal(plain.curve.steps, 10);
  assert.deepEqual([adjusted.adjusted, plain.adjusted], [true, true]);
  assert.deepEqual(adjusted.curve, answer({ recall }).curve);
  assert.equal(adjusted.curve.steps, 10);
});

test('an answer written with figures and no activity, which the host does not send beside a seal, has no report and no curve, and adjusts nothing', () => {
  const recall = { steps: [{ at: 7, seq: 70, usage: { input: 20, output: 3, cacheRead: 40, cacheWrite: 0 }, ratio: 2 }], cuts: [] };
  const bare = settlementViewOf(null, ready(answer({ activity: undefined, recall })));

  assert.equal(bare.adjusted, false);
  assert.deepEqual([bare.priced, bare.curve], [true, null], 'priced, and no unadjusted curve is drawn');
  assert.equal(bare.report, bare.base, 'recall without activity is not applied');
});

// ── The composition ──────────────────────────────────────────────────────────

// Two priced compactions cost 200 + 30 = 230 each (a rebuild of 30 at ratio 2: (2 − 1) × 30); a third has no figures.
test('the composition is the summary calls, the cache rebuilds and the recall requests beyond the rebuild already counted with the write premium of the recall copies, each over the report\'s cost', () => {
  const recall = {
    steps: [{ at: 9, seq: 90, usage: { input: 20, output: 3, cacheRead: 40, cacheWrite: 10 }, ratio: 2, post: 10 }, { at: 10, seq: 100, resident: 8, fresh: 5, ratio: 2 }], cuts: [],
  };
  const view = settlementViewOf(null, ready(answer({ attempts: [attempt(10, { stepN: 4 }), attempt(20, { stepN: 4 }), { ...attempt(30, { stepN: 1 }), contextChange: null }], recall })));
  const composition = compositionOf(view.report, true);

  // Summary calls: 100 + 2 × 50 = 200 each. The recall request costs 40 + 2 × (20 + 10) = 100 and its seal's rebuild of 30 is already counted; the 5 tokens of copy a later step carries first are written at the ratio 2, 5 × (2 − 1).
  assert.deepEqual(composition.items.map(({ key, value }) => [key, value]), [['summary', 400], ['rebuild', 60], ['recall', 75]]);
  assert.equal(composition.total.value, 535, 'the report\'s cost');
  assert.equal(view.report.cost, 535);
  assert.deepEqual(composition.items.map(({ text }) => text), ['400', '60', '75']);
  assert.equal(composition.total.text, '535');
  assert.deepEqual(composition.items.map(({ percent }) => percent), ['74.8%', '11.2%', '14.0%']);
});

test('a partial report is a subtotal: its figures and total stand and no share of it is given', () => {
  const recall = { steps: [{ at: 9, seq: 90, usage: { input: 20, output: 3, cacheRead: 40, cacheWrite: 10 }, ratio: 2, post: 10 }, { at: 10, seq: 100, usage: null, ratio: 2 }], cuts: [] };
  const view = settlementViewOf(null, ready(answer({ recall })));
  const composition = compositionOf(view.report, view.adjusted);

  assert.equal(view.report.recall.partial, true);
  assert.deepEqual(composition.items.map(({ key, text }) => [key, text]), [['summary', '400'], ['rebuild', '60'], ['recall', '70']]);
  assert.equal(composition.total.text, '530');
  assert.deepEqual(composition.items.map(({ share, percent }) => [share, percent]), [[null, null], [null, null], [null, null]]);
  const complete = settlementViewOf(null, ready(answer({ recall: { ...recall, steps: recall.steps.slice(0, 1) } })));
  assert.equal(compositionOf(complete.report, complete.adjusted).items[0].percent, '75.5%', 'the same steps without the one that could not be priced');
});

test('the shown numbers of the composition add up to the shown total whichever way the figures round, and the shares are of the unrounded ones', () => {
  const report = {
    cost: 301.2, rows: [{ saved: 1, cost: 200.8, costRebuild: 100.4 }], recall: { requests: 50.2, overlap: 0, writes: 50.2 },
  };

  const composition = compositionOf(report, true);

  assert.deepEqual([composition.total.text, ...composition.items.map(({ text }) => text)], ['301', '101', '100', '100'], 'the rebuild and the recall round as they are and the summary is what the rounded total leaves');
  assert.equal(composition.items.reduce((sum, { text }) => sum + Number(text), 0), Number(composition.total.text));
  assert.deepEqual(composition.items.map(({ percent }) => percent), ['33.3%', '33.3%', '33.3%'], 'the shares are of the unrounded figures');
});

test('without evidence the recall item and the total are not known and no share is given, and a total that is none gives none either', () => {
  // Figures and no activity: written so that the report is not adjusted, which the host sends beside no seal.
  const view = settlementViewOf(null, ready(answer({ activity: undefined })));
  const composition = compositionOf(view.report, view.adjusted);

  assert.equal(composition.total, null);
  assert.deepEqual(composition.items.map(({ key, value, text, percent }) => [key, value, text, percent]), [['summary', 400, '400', null], ['rebuild', 60, '60', null], ['recall', null, null, null]]);
  const none = compositionOf({ cost: 0, rows: [], recall: undefined }, true);
  assert.deepEqual(none.items.map(({ value, percent }) => [value, percent]), [[0, null], [0, null], [0, null]], 'a cost of nothing is no total to give shares of, and no share is zero');
  assert.equal(compositionOf({ cost: Number.NaN, rows: [], recall: undefined }, true).items[0].percent, null);
});

// ── The share ────────────────────────────────────────────────────────────────

test('the share is the pure steps over the judged steps once the axis is proved covered, and 0% only for a segment that is confirmed to hold none', () => {
  const evidence = (activity, state = 'ready') => ({ state, activity });
  assert.deepEqual(shareOf(evidence({ covered: true, judged: 8, pure: 3, targets: [] })), { pure: 3, judged: 8, percent: '37.5%' });
  assert.deepEqual(shareOf(evidence({ covered: true, judged: 8, pure: 0, targets: [] })), { pure: 0, judged: 8, percent: '0.0%' });
  assert.equal(shareOf(evidence({ covered: false, judged: 8, pure: 3, targets: [] })), null, 'coverage not proved');
  assert.equal(shareOf(evidence({ covered: true, judged: 0, pure: 0, targets: [] })), null, 'no judged step to share over');
  for (const state of ['pending', 'unavailable']) assert.equal(shareOf({ state }), null, state);
  assert.equal(shareOf({ state: 'ready', activity: undefined }), null, 'a segment with no activity has no share');
});

test('missing prices leave the share alone: it rests on the evidence of the steps, not on the figures', () => {
  const view = settlementViewOf(null, ready(answer({ attempts: [{ ...attempt(10, { stepN: 4 }), contextChange: null }] })));
  assert.equal(view.priced, false);
  assert.deepEqual(shareOf(view.evidence), { pure: 4, judged: 10, percent: '40.0%' });
});

// ── The target graph ─────────────────────────────────────────────────────────

// Three seals over a segment of 80 steps, at 10, 25 and 60: step 10 and before is `#0`. The plot is 368 wide at 392 and lies 12 from the left, so step n is at 12 + (n − 0.5) × 4.6 and a seal after step n at 12 + n × 4.6.
const SEALED = [10, 25, 60];
const sealedAnswer = (targets, over = {}) => answer({
  attempts: SEALED.map((end, at) => attempt(10 * (at + 1), { stepN: end - (SEALED[at - 1] ?? 0) })),
  tailCalls: 20,
  activity: { covered: true, judged: 40, pure: 6, targets },
  ...over,
});
const target = (seq, type, at, reads) => ({ seq, type, at, reads: reads.map(read => ({ at: read, seq: seq * 10 + read })) });
const graphOf = (targets, { width = 392, series = null, over } = {}) => targetGraphOf(settlementViewOf(null, ready(sealedAnswer(targets, over))), series, width, t);

test('the graph has a row for each target on the settlement axis, the seals as its lines and `#0` as the band before the first, from any count of seals', () => {
  const graph = graphOf([target(128, 'user/message', 3, [30, 66]), target(241, 'tool/result', null, [12])]);

  assert.deepEqual([graph.width, graph.plotLeft, graph.plotWidth], [392, 12, 368]);
  assert.deepEqual(graph.seals.map(({ ordinal, at, x }) => [ordinal, at, x]), [[1, 10, 58], [2, 25, 127], [3, 60, 288]]);
  assert.deepEqual(graph.zero, { x0: 12, x1: 58, label: '#0' });
  assert.deepEqual(graph.zones.map(({ label, x }) => [label, x]), [['#0', 12], ['#1', 58], ['#2', 127], ['#3', 288]]);
  assert.deepEqual(graph.rows.map(({ seq, name, count }) => [seq, name, count]), [[128, '用户消息', 2], [241, '工具结果', 1]]);
  assert.deepEqual(graph.rows[0].ring, { at: 3, x: 23.5, zero: true });
  assert.deepEqual(graph.rows[0].dots.map(({ at, seq, x }) => [at, seq, x]), [[30, 1310, 147.7], [66, 1346, 313.3]]);
  assert.equal(graph.rows[1].ring, null, 'no evidence of where the original stands: no mark, none guessed from its seq');
});

test('the number of seals is the answer\'s, never a fixed one, and labels keep to the seals that leave them room', () => {
  const none = targetGraphOf(settlementViewOf(null, ready(answer({ attempts: [], activity: { covered: true, judged: 0, pure: 0, targets: [] } }))), null, 392, t);
  assert.equal(none, null, 'no priced compaction, no axis');
  const many = Array.from({ length: 30 }, (_, at) => attempt(10 * (at + 1), { stepN: 2 }));
  const graph = targetGraphOf(settlementViewOf(null, ready(answer({ attempts: many, tailCalls: 20, activity: { covered: true, judged: 40, pure: 0, targets: [target(5, 'user/message', 1, [])] } }))), null, 392, t);

  assert.equal(graph.seals.length, 30);
  assert.ok(graph.zones.length < 31 && graph.zones.length > 1);
  assert.deepEqual(graph.zones.map(zone => zone.x), [...graph.zones.map(zone => zone.x)].sort((a, b) => a - b));
  graph.zones.slice(1).forEach((zone, at) => assert.ok(zone.x - graph.zones[at].x >= 18, 'room for the label before'));
  const one = targetGraphOf(settlementViewOf(null, ready(answer({ attempts: [attempt(10, { stepN: 4 })], tailCalls: 6, activity: ACTIVITY }))), null, 392, t);
  assert.deepEqual(one.seals.map(({ at }) => at), [4]);
  assert.deepEqual(one.zones.map(({ label }) => label), ['#0', '#1']);
});

test('a narrow chart keeps every x inside the plot and its width at least the plot\'s minimum', () => {
  const graph = graphOf([target(1, 'user/message', 80, [80])], { width: 200 });
  assert.equal(graph.plotWidth, 176);
  assert.ok(graph.rows[0].dots[0].x <= graph.plotLeft + graph.plotWidth);
  const tiny = graphOf([target(1, 'user/message', 1, [1])], { width: 60 });
  assert.equal(tiny.plotWidth, 150, 'never narrower than the plot can draw');
});

test('a read links to the call of the stock chart that has the same request and a stock, and to no other: not the nearest call, not one with no stock', () => {
  const series = seriesOf([], [{ seq: 1310, stock: 500, post: false }, { seq: 1346, stock: null, post: false }, { seq: 7, stock: 90, post: false }]);
  const graph = graphOf([target(128, 'user/message', 3, [4, 30, 66])], { series });

  assert.deepEqual(graph.rows[0].dots.map(({ at, call }) => [at, call]), [[4, null], [30, 1], [66, null]], 'a request of no call of the chart, and one whose call reports no stock');
  assert.equal(linkOf({ at: 30, seq: 1310 }, null), null, 'no chart, no call');
  assert.equal(linkOf({ at: 30, seq: 1311 }, series), null, 'a seq one off is no match');
});

test('the graph counts the targets that are read after more than one seal and gives every row an accessible name', () => {
  const graph = graphOf([target(1, 'user/message', 2, [11, 12]), target(2, 'user/message', 2, [12, 30]), target(3, 'assistant/message', 2, [30, 31, 70])]);

  assert.equal(graph.count, 3);
  assert.equal(graph.repeated, 2, 'the reads of two targets stand in the steps of more than one seal');
  assert.equal(graph.rows[0].label, '事件 #1 用户消息，回读 2 步');
  assert.equal(graph.rows[2].name, '助手消息');
  assert.equal(graphOf([target(9, 'plugin/other', null, [])]).rows[0].name, 'plugin/other', 'a type with no name is its own');
});

test('the graph is no graph without ready evidence, and a segment confirmed to hold no target has none to draw', () => {
  const view = settlementViewOf(null, ready(sealedAnswer([])));
  assert.deepEqual(targetGraphOf(view, null, 392, t).rows, []);
  for (const result of [null, { kind: 'unreachable', message: 'x' }, ready(answer({ attempts: [], tailCalls: 0, activity: undefined }))]) {
    assert.equal(targetGraphOf(settlementViewOf(null, result), null, 392, t), null);
  }
});

test('a chosen target is described by where its original stands and where it was read, a read pointing at its call only where the chart has it', () => {
  const series = seriesOf([], [{ seq: 1310, stock: 500, post: false }]);
  const graph = graphOf([target(128, 'user/message', 3, [30, 66]), target(241, 'tool/result', null, []), target(7, 'tool/result', 40, [66])], { series });

  assert.deepEqual(selectionOf(graph, 128, t), { seq: 128, title: '事件 #128 用户消息', landing: '原事件在第 3 步（#0 首封存前）', reads: [{ at: 30, label: '第 30 步', call: 1 }, { at: 66, label: '第 66 步', call: null }] });
  assert.deepEqual(selectionOf(graph, 241, t), { seq: 241, title: '事件 #241 工具结果', landing: '原事件位置不明', reads: [] });
  assert.equal(selectionOf(graph, 7, t).landing, '原事件在第 40 步（#2）');
  assert.equal(selectionOf(graph, 999, t), null, 'a seq that is no row of the graph');
  assert.equal(selectionOf(graph, null, t), null);
});

test('a text is shown by an excerpt first and the whole on request, and none where the event holds none', () => {
  assert.deepEqual(excerptOf('short', 10), { text: 'short', hidden: 0 });
  assert.deepEqual(excerptOf('abcdefghij', 10), { text: 'abcdefghij', hidden: 0 }, 'a text of exactly the limit is whole');
  assert.deepEqual(excerptOf('abcdefghijk', 10), { text: 'abcdefghij', hidden: 1 });
  assert.deepEqual(excerptOf('\u{1F600}'.repeat(4), 3), { text: '\u{1F600}'.repeat(3), hidden: 1 }, 'cut between characters, not inside one');
  assert.equal(excerptOf(null, 10), null);
  assert.equal(excerptOf('', 10), null);
});

// ── The files and skills a seal pruned ───────────────────────────────────────

// The seals of SEALED are attempts 10, 20 and 30 (ordinals 1, 2, 3, at the steps 10, 25 and 60). A row of the answer's `pruned` is `{ kind, attempt, carrier, index, path | name, at, reads, lines? }`, `at` the step of the seal.
const reads = steps => steps.map(at => ({ at, seq: 1000 + at }));
const fileRow = (attempt, carrier, index, path, at, steps, lines) => ({ kind: 'file', attempt, carrier, index, path, at, reads: reads(steps), lines });
const skillRow = (attempt, carrier, index, name, at, steps) => ({ kind: 'skill', attempt, carrier, index, name, at, reads: reads(steps) });
const prunedGraphOf = (pruned, { targets = [], series = null, width = 392 } = {}) => targetGraphOf(settlementViewOf(null, ready(sealedAnswer(targets, { activity: { covered: true, judged: 40, pure: 6, targets, pruned } }))), series, width, t);
const MIXED = [
  fileRow(10, 41, 0, '/w/a.js', 10, [12, 30], [3]),
  skillRow(10, 41, 0, 'tidy', 10, [40]),
  fileRow(20, 77, 1, '/w/a.js', 25, [30, 66], [3, 4]),
];

test('the graph lists the files and skills a seal pruned after the event rows, as many rows as the seals pruned each, whichever resource of whichever seal, with a key that names the seal\'s carrier and the place in its record', () => {
  const graph = prunedGraphOf(MIXED, { targets: [target(128, 'user/message', 3, [30])] });

  assert.deepEqual(graph.rows.map(({ key, kind, name, count }) => [key, kind, name, count]), [
    [128, 'event', '用户消息', 1], ['file:41:0', 'file', '/w/a.js', 2], ['skill:41:0', 'skill', 'tidy', 1], ['file:77:1', 'file', '/w/a.js', 2],
  ], 'the same file under two seals is two rows');
  assert.deepEqual(graph.rows.map(({ key, seq }) => [key, seq]).slice(0, 1), [[128, 128]], 'an event row keeps its seq as its key');
  assert.deepEqual(graph.rows[1].label, '文件 /w/a.js，被封存 #1 剪掉，回读 2 步');
  assert.deepEqual(graph.rows[2].label, 'skill tidy，被封存 #1 剪掉，回读 1 步');
  assert.equal(graph.count, 4);
});

test('the origin of a pruned row is the line of its seal, never the band before the first seal, and its dots are the reads of its steps shaped as an event row\'s, a read linking to its call', () => {
  const series = seriesOf([], [{ seq: 1030, stock: 500, post: false }, { seq: 1012, stock: null, post: false }]);
  const graph = prunedGraphOf(MIXED, { series });

  const [first, , third] = graph.rows;
  assert.deepEqual(first.ring, { at: 10, x: 58, zero: false }, 'the first seal\'s line, which is the band\'s end and no part of it');
  assert.deepEqual(third.ring, { at: 25, x: 127, zero: false });
  assert.equal(third.ring.x, graph.seals.find(seal => seal.ordinal === 2).x, 'the line of the seal with that ordinal');
  assert.deepEqual(third.dots.map(({ at, seq, x }) => [at, seq, x]), [[30, 1030, 147.7], [66, 1066, 313.3]]);
  assert.deepEqual(first.dots.map(({ at, call }) => [at, call]), [[12, null], [30, 1]], 'a request of no stock draws no call');
});

test('the reads of one step are one dot, whichever requests they come from', () => {
  const graph = prunedGraphOf([{ ...fileRow(10, 41, 0, '/w/a.js', 10, [12], [3]), reads: [{ at: 12, seq: 5 }, { at: 12, seq: 6 }, { at: 30, seq: 7 }] }]);
  assert.deepEqual(graph.rows[0].dots.map(({ at, seq }) => [at, seq]), [[12, 5], [30, 7]]);
  assert.equal(graph.rows[0].count, 2, 'the steps that read it');
});

test('a segment with no pruned row, one whose answer holds none and one whose answer leaves the field out have the graph of its events alone', () => {
  const events = [target(128, 'user/message', 3, [30])];
  for (const pruned of [undefined, []]) {
    const graph = prunedGraphOf(pruned, { targets: events });
    assert.deepEqual(graph.rows.map(({ key }) => key), [128]);
    assert.equal(graph.count, 1);
  }
});

test('a segment of no event target and a pruned row has the graph, and no graph is drawn without ready evidence, an activity or a seal to place it on', () => {
  const graph = prunedGraphOf(MIXED);
  assert.deepEqual(graph.rows.map(({ key }) => key), ['file:41:0', 'skill:41:0', 'file:77:1']);
  assert.equal(graph.count, 3);
  assert.equal(targetGraphOf(settlementViewOf(null, null), null, 392, t), null);
  assert.equal(targetGraphOf(settlementViewOf(null, ready(answer({ attempts: [], tailCalls: 0, activity: undefined }))), null, 392, t), null, 'no activity');
  assert.equal(targetGraphOf(settlementViewOf(null, ready(answer({ attempts: [], activity: { covered: true, judged: 0, pure: 0, targets: [], pruned: MIXED } }))), null, 392, t), null, 'no seal');
});

test('a pruned row of a seal the report does not hold is no row, and the rows of the seals it holds stay', () => {
  const graph = prunedGraphOf([fileRow(99, 5, 0, '/w/x.js', 25, [30], [1]), ...MIXED]);
  assert.deepEqual(graph.rows.map(({ key }) => key), ['file:41:0', 'skill:41:0', 'file:77:1']);
});

test('the targets read after more than one seal count the pruned rows too: a file read before and after a seal is one of them, a row read in one zone is none', () => {
  const none = prunedGraphOf([fileRow(10, 41, 0, '/w/a.js', 10, [12, 20], [3])]);
  assert.equal(none.repeated, 0);
  const some = prunedGraphOf(MIXED, { targets: [target(1, 'user/message', 2, [11, 12])] });
  assert.equal(some.repeated, 2, 'the file under the first seal read in the zones of #1 and #2, and the file under the second read in the zones of #2 and #3');
  assert.equal(some.count, 4);
});

test('a chosen file row is described by the seal that pruned it and the step it stood on, the steps that read it back with their calls, and the pruned lines it read back; a skill row has no lines', () => {
  const series = seriesOf([], [{ seq: 1030, stock: 500, post: false }]);
  const graph = prunedGraphOf(MIXED, { series, targets: [target(128, 'user/message', 3, [30])] });

  assert.deepEqual(selectionOf(graph, 'file:77:1', t), {
    seq: 'file:77:1',
    title: '文件 /w/a.js，被封存 #2 剪掉',
    landing: '封存 #2 在第 25 步剪掉',
    reads: [{ at: 30, label: '第 30 步', call: 1 }, { at: 66, label: '第 66 步', call: null }],
    lines: { label: '被读回的行', numbers: [3, 4] },
  });
  const skill = selectionOf(graph, 'skill:41:0', t);
  assert.deepEqual(skill, { seq: 'skill:41:0', title: 'skill tidy，被封存 #1 剪掉', landing: '封存 #1 在第 10 步剪掉', reads: [{ at: 40, label: '第 40 步', call: null }] });
  assert.equal('lines' in skill, false);
  assert.equal(selectionOf(graph, 'file:41:9', t), null, 'a key that is no row');
  assert.equal(selectionOf(graph, 'file:77', t), null);
  assert.equal(selectionOf(graph, 99, t), null);
  assert.equal(selectionOf(graph, null, t), null);
});

test('an event and a carrier of one number are two rows that never stand for each other: the number is the event, the key is the file', () => {
  const graph = prunedGraphOf([fileRow(10, 128, 0, '/w/a.js', 10, [12], [3])], { targets: [target(128, 'user/message', 3, [30])] });
  assert.deepEqual(graph.rows.map(({ key, kind }) => [key, kind]), [[128, 'event'], ['file:128:0', 'file']]);
  assert.equal(selectionOf(graph, 128, t).title, '事件 #128 用户消息');
  assert.equal(selectionOf(graph, 'file:128:0', t).title, '文件 /w/a.js，被封存 #1 剪掉');
  assert.equal('lines' in selectionOf(graph, 128, t), false);
});

test('the lines a file row read back are one text, each numbered to the width of the greatest number, and none where the host gave none', () => {
  assert.equal(linesTextOf([{ number: 3, text: 'let a;' }, { number: 12, text: '  return a;' }]), ' 3  let a;\n12    return a;');
  assert.equal(linesTextOf([{ number: 7, text: '' }]), '7  ');
  assert.equal(linesTextOf([]), null);
  assert.equal(linesTextOf(undefined), null);
});

test('a key names the row it is of and no other: an event\'s seq is the event, however a carrier of that number is named', () => {
  const graph = prunedGraphOf([fileRow(10, 128, 0, '/w/a.js', 10, [12], [3])], { targets: [target(128, 'user/message', 3, [30])] });
  assert.equal(rowOf(graph, 128).kind, 'event');
  assert.equal(rowOf(graph, 'file:128:0').kind, 'file');
  assert.equal(rowOf(graph, '128'), undefined);
  assert.equal(rowOf(graph, null), undefined);
  assert.equal(rowOf(null, 128), undefined);
});
