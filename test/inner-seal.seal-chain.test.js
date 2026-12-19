// The seal chain (`lib/inner-seal/seal-chain.js`): which carrier of a log is a seal it shows whole, read from neutral entries alone.
import test from 'node:test';
import assert from 'node:assert/strict';

import { createSealChain } from '../lib/inner-seal/seal-chain.js';

// The entries of a log fed to one chain, the answer of each in order.
const run = (entries) => {
  const chain = createSealChain();
  return entries.map(entry => chain.push(entry));
};
const attempt = seq => ({ seq, attempt: true });
const call = (seq, of) => ({ seq, call: { attempt: of } });
const commit = (seq, of) => ({ seq, commit: { call: of } });
const start = seq => ({ seq, epochStart: true });

test('a carrier whose call record names an attempt of its own epoch is a seal, and no entry before it is', () => {
  const out = run([attempt(1), call(2, 1), commit(3, 2)]);

  assert.deepEqual(out, [{ sealed: false }, { sealed: false }, { sealed: true }]);
});

test('a carrier whose call record belongs to an attempt of another epoch is no seal', () => {
  const out = run([attempt(1), call(2, 1), start(3), commit(4, 2)]);

  assert.deepEqual(out.at(-1), { sealed: false });
});

test('a carrier that cites a call record other than the one its attempt last recorded is no seal: of a second call record of one attempt, the one that stands takes it', () => {
  const entries = [attempt(1), call(2, 1), call(3, 1)];

  assert.deepEqual(run([...entries, commit(4, 2)]).at(-1), { sealed: false }, 'the first call record');
  assert.deepEqual(run([...entries, commit(4, 3)]).at(-1), { sealed: true }, 'the second');
});

test('a call record that names no attempt the chain holds is ignored: a carrier citing it is no seal', () => {
  assert.deepEqual(run([call(1, 99), commit(2, 1)]).at(-1), { sealed: false }, 'an attempt never registered');
  assert.deepEqual(run([call(1, 2), attempt(2), commit(3, 1)]).at(-1), { sealed: false }, 'an attempt that comes after the call record');
});

test('a carrier that cites no call record the chain holds, or an entry with no commit, is no seal', () => {
  assert.deepEqual(run([attempt(1), call(2, 1), commit(3, 7)]).at(-1), { sealed: false });
  assert.deepEqual(run([attempt(1), call(2, 1), { seq: 3, carrier: { written: [], skills: [], pruned: { files: [], skills: [] } } }]).at(-1), { sealed: false });
});

test('the epoch counts after the entry it starts is judged: one entry that starts an epoch and commits a carrier whose attempt and call record the chain holds is a seal, and the next epoch holds no attempt of this one', () => {
  const first = run([attempt(1), call(2, 1), { seq: 3, epochStart: true, commit: { call: 2 } }]);

  assert.deepEqual(first.at(-1), { sealed: true }, 'the entry is judged in the epoch it ends');
  assert.deepEqual(run([attempt(1), call(2, 1), { seq: 3, epochStart: true, commit: { call: 2 } }, commit(4, 2)]).at(-1), { sealed: false }, 'the epoch has advanced: the attempt is of the one before');
});

test('the entry that starts an epoch registers an attempt and a call record in the epoch it ends', () => {
  const out = run([
    attempt(1), call(2, 1), commit(3, 2),
    { seq: 4, epochStart: true, attempt: true }, call(5, 4), commit(6, 5),
  ]);

  assert.deepEqual(out[3], { sealed: false });
  assert.deepEqual(out[5], { sealed: false }, 'an attempt of the epoch before, called and committed in the next');
});
