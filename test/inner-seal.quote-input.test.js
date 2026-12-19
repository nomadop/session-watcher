// The inner seal's quote input (`lib/inner-seal/quote-input.js`): the estimate over the request texts of a range and the B the carrier would carry, from the carrier sources the request holds and the read of the held set. The expected values are worked from the pair's power-of-two price and from the composition the host's quote used to make inline.
import test from 'node:test';
import assert from 'node:assert/strict';

import { carriedOf, renderCarried } from '../lib/carried-evidence.js';
import { estimateInnerA, INNER_QUOTE } from '../lib/inner-seal/quote.js';
import { quoteEstimateOf } from '../lib/inner-seal/quote-input.js';

// A power of two, so every token count is exact.
const CTP = { ascii: 1 / 1024, cjk: 1 / 1024, version: 1 };
const N = 12;
const TEXTS = ['a'.repeat(3000), 'b'.repeat(2000)];

const carrier = paths => ({ kind: 'test-carrier', v: 1, slots: [], paths });
const written = (path, lines) => ({ path, displayPath: path, totalLines: lines.length, state: 'readable', write: lines.map((text, at) => [at + 1, text]) });
const readOf = lines => ({ status: 'readable', totalLines: lines.length, windows: [{ offset: 1, lines: lines.map((text, at) => ({ number: at + 1, text })) }] });
const currentOf = (paths, skills = []) => ({ paths: new Map(paths), skills: new Map(skills) });
// A prune that leaves the changes as they are: the arms' own prunes are pinned where they are built.
const prune = changes => changes;

// The composition the host's quote made inline before the estimate moved here.
const inlineOf = ({ earlier, current, texts = TEXTS }) => {
  const bText = renderCarried(carriedOf(earlier, current));
  return estimateInnerA({ n: N, texts, bText, ctp: CTP });
};

test('the estimate is the request texts priced under the pair beside the B the changes against the earlier carriers render', () => {
  const earlier = [carrier([written('/r/a.txt', ['alpha', 'beta'])])];
  const current = currentOf([['/r/a.txt', { displayPath: '/r/a.txt', read: readOf(['alpha', 'BETA']) }]], [['tdd', 'Test first.']]);
  const answer = quoteEstimateOf({ n: N, texts: TEXTS, earlier, current, ctp: CTP, prune });
  assert.deepEqual(answer, inlineOf({ earlier, current }));
  const rendered = renderCarried(carriedOf(earlier, current));
  assert.ok(rendered.includes('BETA') && rendered.includes('Test first.') && !rendered.includes('alpha'), 'only what changed is carried');
  assert.equal(answer.n, N);
  assert.equal(answer.lA, 5000 / CTP.ascii);
  assert.equal(answer.bEst, rendered.length / CTP.ascii);
  assert.ok(answer.bEst > 0);
  assert.equal(answer.cEst, INNER_QUOTE.cPerStep * N);
  assert.equal(answer.sEst, answer.lA - answer.bEst - answer.cEst);
});

test('a held file the read cannot read is stated unreadable, and a file the earlier carriers hold that the held set no longer has is removed, which B does not print', () => {
  const earlier = [carrier([written('/r/a.txt', ['alpha']), written('/r/gone.txt', ['gone'])])];
  const unreadable = currentOf([
    ['/r/a.txt', { displayPath: '/r/a.txt', read: { status: 'unreadable', reason: 'missing' } }],
  ]);
  const withUnreadable = quoteEstimateOf({ n: N, texts: TEXTS, earlier, current: unreadable, ctp: CTP, prune });
  assert.deepEqual(withUnreadable, inlineOf({ earlier, current: unreadable }));
  assert.ok(withUnreadable.bEst > 0, 'the unreadable state is carried');

  const dropped = currentOf([['/r/a.txt', { displayPath: '/r/a.txt', read: readOf(['alpha']) }]]);
  const withRemoved = quoteEstimateOf({ n: N, texts: TEXTS, earlier, current: dropped, ctp: CTP, prune });
  assert.deepEqual(withRemoved, inlineOf({ earlier, current: dropped }));
  assert.equal(withRemoved.bEst, 0);
  assert.equal(withRemoved.sEst, withRemoved.lA - withRemoved.cEst);
});

test('a held file that cannot be read leaves the other held files their changes: B carries the unreadable state and the changed lines, priced beside the request texts', () => {
  const earlier = [carrier([written('/r/a.txt', ['alpha']), written('/r/b.txt', ['one', 'two'])])];
  const current = currentOf([
    ['/r/a.txt', { displayPath: '/r/a.txt', read: { status: 'unreadable', reason: 'missing' } }],
    ['/r/b.txt', { displayPath: '/r/b.txt', read: readOf(['one', 'TWO']) }],
  ]);
  // The B the changes say, written out by hand: the first file turned unreadable and gave up its line, the second rewrote its second line.
  const expected = {
    paths: [
      { path: '/r/a.txt', displayPath: '/r/a.txt', state: 'unreadable', reason: 'missing', withdraw: [1] },
      { path: '/r/b.txt', displayPath: '/r/b.txt', totalLines: 2, write: [[2, 'TWO']] },
    ],
  };
  const bText = renderCarried(expected);
  assert.ok(bText.includes('TWO') && bText.includes('/r/a.txt') && !bText.includes('one'), 'the unreadable file is stated and the readable one carries only its changed line');
  const answer = quoteEstimateOf({ n: N, texts: TEXTS, earlier, current, ctp: CTP, prune });
  const lA = 5000 / CTP.ascii;
  const bEst = bText.length / CTP.ascii;
  const cEst = INNER_QUOTE.cPerStep * N;
  assert.deepEqual(answer, { n: N, lA, bEst, cEst, sEst: lA - bEst - cEst });
  assert.deepEqual(answer, inlineOf({ earlier, current }));
  const alone = quoteEstimateOf({ n: N, texts: TEXTS, earlier, current: currentOf([current.paths.entries().next().value]), ctp: CTP, prune });
  assert.ok(alone.bEst < answer.bEst, 'the readable file adds its own tokens');
});

test('no earlier carrier and nothing held leaves B no tokens, and no request text leaves A none', () => {
  const none = quoteEstimateOf({ n: N, texts: [], earlier: [], current: currentOf([]), ctp: CTP, prune });
  assert.deepEqual(none, { n: N, lA: 0, bEst: 0, cEst: INNER_QUOTE.cPerStep * N, sEst: -INNER_QUOTE.cPerStep * N });
});
