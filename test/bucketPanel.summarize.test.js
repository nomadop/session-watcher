import { test } from 'node:test';
import assert from 'node:assert/strict';
import { flattenLeaves, summarize, donutSegments } from '../public/elements/bucketPanel.js';

// Minimal hand-built tree with a directory whose aggregate MUST be excluded from totals.
const tree = [
  { kind: 'system', locked: true, tokens: 8500, children: null },
  { kind: 'skill', scorable: true, tier: 'A', tokens: 2000, children: null },
  { kind: 'dir', scorable: true, tokens: 9999 /* aggregate — must be ignored */, children: [
    { kind: 'file', scorable: true, tier: 'R', tokens: 5000, children: null },
    { kind: 'file', scorable: true, tier: 'N', tokens: 1000, children: null },
  ] },
  { kind: 'bash', scorable: false, tokens: 3000, children: null },
  { kind: 'others', locked: true, tokens: 4000, children: null },
];

test('flattenLeaves excludes directory rows', () => {
  const leaves = flattenLeaves(tree);
  assert.ok(!leaves.some(n => n.kind === 'dir'), 'no dir nodes among leaves');
  assert.equal(leaves.length, 6, 'system, skill, 2 files, bash, others — dir excluded');
});

test('summarize: the fixed item, what the formal baseline counts beside it, and the rest of what the leaves attribute', () => {
  // The formal baseline is the fixed item and 2000 of the skill and 3000 of the 5000 of the file at R.
  const s = summarize(tree, 8500 + 2000 + 3000);
  assert.equal(s.fixed, 8500, 'system prompt only');
  assert.equal(s.selected, 2000 + 3000, 'the baseline less the fixed item, not the attributed amount of any row');
  assert.equal(s.discarded, 2000 + 5000 + 1000 + 3000 + 4000 - 5000, 'all the leaves attribute, less what the baseline counts');
  assert.equal(s.total, s.fixed + s.selected + s.discarded);
  assert.equal(s.available, true);
  // Directory aggregate (9999) never contributes
  assert.notEqual(s.total, 8500 + 2000 + 9999 + 3000 + 4000);
});

test('summarize: counted beyond what is attributed leaves discarded at zero, not below', () => {
  const s = summarize([
    { kind: 'system', locked: true, tokens: 100, children: null },
    { kind: 'file', scorable: true, tier: 'A', tokens: 50, children: null },
  ], 100 + 70);
  assert.deepEqual([s.fixed, s.selected, s.discarded], [100, 70, 0]);
});

test('summarize: with no formal baseline nothing is said of what is counted', () => {
  for (const bDefault of [0, undefined, -1]) {
    const s = summarize(tree, bDefault);
    assert.deepEqual([s.fixed, s.selected, s.discarded, s.available], [8500, 0, 0, false], String(bDefault));
  }
});

test('donutSegments: three independent arcs summing to circumference', () => {
  const seg = donutSegments({ fixed: 10, selected: 30, discarded: 60 });
  const arc = (dash) => parseFloat(dash.dasharray.split(' ')[0]);
  const total = arc(seg.system) + arc(seg.selected) + arc(seg.discarded);
  assert.ok(Math.abs(total - 88) < 0.5, 'arcs sum to DONUT_CIRCUMFERENCE (88)');
  assert.equal(seg.system.dashoffset, 0);
});

test('donutSegments: total=0 → zero-length arcs (no NaN)', () => {
  const seg = donutSegments({ fixed: 0, selected: 0, discarded: 0 });
  assert.ok(!Number.isNaN(parseFloat(seg.selected.dasharray)), 'no NaN');
});
