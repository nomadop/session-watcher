// The seal chain (`lib/inner-seal/seal-chain.js`): which carrier of a log is a seal it shows whole, read from neutral entries alone.
import test from 'node:test';
import assert from 'node:assert/strict';

import { createSealChain } from '../lib/inner-seal/seal-chain.js';

// The entries of a log fed to one chain, the answer of each in order.
const run = (entries) => {
  const chain = createSealChain();
  return entries.map(entry => chain.push(entry));
};
const attempt = (seq, ratio) => ({ seq, attempt: { ratio } });
const call = (seq, of) => ({ seq, call: { attempt: of } });
const commit = (seq, of) => ({ seq, commit: { call: of } });
const start = seq => ({ seq, epochStart: true });

test('a carrier whose call record names an attempt of its own epoch is a seal, with the price ratio of that attempt\'s quote, and no entry before it is', () => {
  const out = run([attempt(1, 2), call(2, 1), commit(3, 2)]);

  assert.deepEqual(out.slice(0, 2), [{ sealed: false, seal: null }, { sealed: false, seal: null }]);
  assert.deepEqual(out[2], { sealed: true, seal: { carrier: 3, ratio: 2 } });
});

test('the seal takes the ratio of the attempt its call record names, not of the latest attempt, and an entry after the carrier reports the seal that stands', () => {
  const out = run([attempt(1, 2), attempt(2, 5), call(3, 1), commit(4, 3), { seq: 5 }]);

  assert.deepEqual(out[3], { sealed: true, seal: { carrier: 4, ratio: 2 } });
  assert.deepEqual(out[4], { sealed: false, seal: { carrier: 4, ratio: 2 } }, 'the seal stands until another replaces it or an epoch clears it');
});

test('a seal whose attempt records no price ratio has none, whether the attempt gives null or leaves it out', () => {
  assert.deepEqual(run([attempt(1, null), call(2, 1), commit(3, 2)]).at(-1).seal, { carrier: 3, ratio: null });
  assert.deepEqual(run([{ seq: 1, attempt: {} }, call(2, 1), commit(3, 2)]).at(-1).seal, { carrier: 3, ratio: null });
});

test('a carrier whose call record belongs to an attempt of another epoch is no seal', () => {
  const out = run([attempt(1, 2), call(2, 1), start(3), commit(4, 2)]);

  assert.deepEqual(out.at(-1), { sealed: false, seal: null });
});

test('a carrier that cites a call record other than the one its attempt last recorded is no seal: of a second call record of one attempt, the one that stands takes it', () => {
  const entries = [attempt(1, 2), call(2, 1), call(3, 1)];

  assert.deepEqual(run([...entries, commit(4, 2)]).at(-1), { sealed: false, seal: null }, 'the first call record');
  assert.deepEqual(run([...entries, commit(4, 3)]).at(-1), { sealed: true, seal: { carrier: 4, ratio: 2 } }, 'the second');
});

test('a call record that names no attempt the chain holds is ignored: a carrier citing it is no seal', () => {
  assert.deepEqual(run([call(1, 99), commit(2, 1)]).at(-1), { sealed: false, seal: null }, 'an attempt never registered');
  assert.deepEqual(run([call(1, 2), attempt(2, 2), commit(3, 1)]).at(-1), { sealed: false, seal: null }, 'an attempt that comes after the call record');
});

test('a carrier that cites no call record the chain holds, or an entry with no commit, is no seal', () => {
  assert.deepEqual(run([attempt(1, 2), call(2, 1), commit(3, 7)]).at(-1), { sealed: false, seal: null });
  assert.deepEqual(run([attempt(1, 2), call(2, 1), { seq: 3, carrier: { written: [], skills: [], pruned: { files: [], skills: [] } } }]).at(-1), { sealed: false, seal: null });
});

test('an epoch start clears the seal, and a seal of the epoch before does not stand in the next', () => {
  const out = run([attempt(1, 2), call(2, 1), commit(3, 2), { seq: 4 }, start(5), { seq: 6 }]);

  assert.deepEqual(out[3].seal, { carrier: 3, ratio: 2 });
  assert.deepEqual(out[4], { sealed: false, seal: null }, 'the entry that opens the epoch');
  assert.deepEqual(out[5], { sealed: false, seal: null });
});

test('the epoch counts after the entry it starts is judged: one entry that starts an epoch and commits a carrier whose attempt and call record the chain holds is a seal, and the next epoch holds no attempt of this one', () => {
  const first = run([attempt(1, 2), call(2, 1), { seq: 3, epochStart: true, commit: { call: 2 } }]);

  assert.deepEqual(first.at(-1), { sealed: true, seal: { carrier: 3, ratio: 2 } }, 'the clear comes before the judgement and keeps the seal it commits');
  assert.deepEqual(run([attempt(1, 2), call(2, 1), { seq: 3, epochStart: true, commit: { call: 2 } }, commit(4, 2)]).at(-1), { sealed: false, seal: { carrier: 3, ratio: 2 } }, 'the epoch has advanced: the attempt is of the one before');
});

test('the entry that starts an epoch registers an attempt and a call record in the epoch it ends, and clears a seal before it registers anything', () => {
  const out = run([
    attempt(1, 2), call(2, 1), commit(3, 2),
    { seq: 4, epochStart: true, attempt: { ratio: 3 } }, call(5, 4), commit(6, 5),
  ]);

  assert.deepEqual(out[3], { sealed: false, seal: null });
  assert.deepEqual(out[5], { sealed: false, seal: null }, 'an attempt of the epoch before, called and committed in the next');
});

test('a later seal replaces the seal and leaves the one reported earlier as it was', () => {
  const out = run([attempt(1, 2), call(2, 1), commit(3, 2), attempt(4, 5), call(5, 4), commit(6, 5)]);

  assert.deepEqual(out[2].seal, { carrier: 3, ratio: 2 });
  assert.deepEqual(out[5].seal, { carrier: 6, ratio: 5 });
  assert.notEqual(out[2].seal, out[5].seal);
});
