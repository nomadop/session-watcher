// The pure parts of the panel's scoring: which tier a click takes a control to, what a directory stands at, which keys a draft
// delivers, and the readings and minibar fill of a row. The mounted panel's own behaviour is `test/e2e/bucket-scoring.spec.js`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nextTier, dirTierOf, dirTargetTier, scoresOf, solidShare, readingOf } from '../public/elements/bucketPanel.js';

const file = (label, tier, over = {}) => ({ kind: 'file', label, tier, scorable: true, tokens: 1200, contribution: 380, children: null, ...over });
const skill = (label, tier) => ({ kind: 'skill', label, tier, scorable: true, tokens: 3000, contribution: 3000, children: null });

test('nextTier: a file goes A, N, R, S, B and A again; a skill A and N', () => {
  assert.deepEqual(['A', 'N', 'R', 'S', 'B'].map(tier => nextTier('file', tier)), ['N', 'R', 'S', 'B', 'A']);
  assert.deepEqual(['A', 'N'].map(tier => nextTier('skill', tier)), ['N', 'A']);
});

test('dirTierOf: A when every file is at A, N when every one is at N, mixed otherwise, over the files under it at any depth', () => {
  const dir = children => ({ kind: 'dir', scorable: true, children });
  const tiers = { 'a.js': 'A', 'b.js': 'A', 'c.js': 'N', 'd.js': 'R' };
  const tierOf = leaf => tiers[leaf.label];
  assert.equal(dirTierOf(dir([file('a.js'), file('b.js')]), tierOf), 'A');
  assert.equal(dirTierOf(dir([file('c.js')]), tierOf), 'N');
  assert.equal(dirTierOf(dir([file('a.js'), file('c.js')]), tierOf), 'mixed');
  assert.equal(dirTierOf(dir([file('d.js'), file('d.js')]), tierOf), 'mixed', 'all at R is neither solid nor hollow');
  assert.equal(dirTierOf(dir([file('a.js'), dir([file('b.js'), file('c.js')])]), tierOf), 'mixed', 'a grandchild counts');
  assert.equal(dirTierOf(dir([dir([file('a.js')]), file('b.js')]), tierOf), 'A');
});

test('dirTargetTier: N from all A, A from anything else', () => {
  assert.deepEqual(['A', 'N', 'mixed'].map(dirTargetTier), ['N', 'A', 'A']);
});

test('scoresOf: the drafted tiers that differ from the formal one, by resource key, of the rows that are scored', () => {
  const tree = [
    skill('skill:tdd', 'A'),
    { kind: 'dir', scorable: true, children: [file('/repo/a.js', 'A'), file('/repo/b.js', 'R'), file('/repo/c.js', 'N')] },
    { kind: 'bash', label: 'npm test', scorable: false, tier: undefined, tokens: 10, children: null },
  ];
  const draft = new Map([
    ['skill:tdd', 'N'], ['/repo/a.js', 'A'], ['/repo/b.js', 'S'], ['/repo/gone.js', 'N'], ['npm test', 'N'], ['dir', 'N'],
  ]);
  assert.deepEqual(scoresOf(tree, draft), { 'skill:tdd': 'N', '/repo/b.js': 'S' });
  assert.deepEqual(scoresOf(tree, new Map()), {});
});

test('solidShare: B over what is attributed, no more than all of it, and none where there is nothing counted or no reading', () => {
  assert.equal(solidShare(380, 1200), 380 / 1200);
  assert.equal(solidShare(1500, 900), 1, 'only the colour is clamped');
  assert.equal(solidShare(900, 900), 1);
  for (const contribution of [0, null, undefined, -5, NaN]) assert.equal(solidShare(contribution, 900), 0, String(contribution));
  assert.equal(solidShare(100, 0), 0);
});

test('readingOf: B/attributed for a file, and the attributed amount alone for the rest', () => {
  assert.equal(readingOf(file('/repo/a.js', 'S')), '380/1.2k');
  assert.equal(readingOf(file('/repo/a.js', 'N', { contribution: 0 })), '0/1.2k');
  assert.equal(readingOf(file('/repo/a.js', 'A', { contribution: 1500, tokens: 900 })), '1.5k/900');
  assert.equal(readingOf(file('/repo/a.js', 'A', { contribution: null })), '—/1.2k', 'with no formal reading no B is made up');
  assert.equal(readingOf(skill('skill:tdd', 'A')), '3.0k');
  assert.equal(readingOf({ kind: 'dir', tokens: 35000 }), '35.0k');
  assert.equal(readingOf({ kind: 'bash', tokens: 12 }), '12');
});
