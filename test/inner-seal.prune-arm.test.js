// The prune arm of a seal (`lib/inner-seal/prune-arm.js`): the arm a setting and a Context Epoch's key give.
import test from 'node:test';
import assert from 'node:assert/strict';

import { PRUNE_ARM_ENV, PRUNE_ARM_SETTINGS, pruneArmOf } from '../lib/inner-seal/prune-arm.js';

test('M1 M2 a forced setting names its arm whatever the key, `split` answers by the hash of the Epoch key, which the literal keys below pin so the arm of an Epoch stays recomputable offline, and a missing setting or a word outside the three is read as unset, the merged arm', () => {
  assert.equal(PRUNE_ARM_ENV, 'SW_INNER_PRUNE_ARM');
  assert.deepEqual(PRUNE_ARM_SETTINGS, ['split', 'merged', 'mechanical']);
  for (const key of [{ sessionId: 'prune-arm-a', epochStart: () => 3 }, { sessionId: 'prune-arm-a', epochStart: () => 5 }, { sessionId: 'any', epochStart: () => null }]) {
    assert.equal(pruneArmOf('merged', key), 'merged');
    assert.equal(pruneArmOf('mechanical', key), 'mechanical');
  }

  // Each key hashes (SHA-256 of `${sessionId}\u0000${epochStart ?? ''}`, first byte below 128 for `merged`) as written: two keys for each arm, one of them with no boundary.
  assert.equal(pruneArmOf('split', { sessionId: 'prune-arm-a', epochStart: () => 3 }), 'mechanical');
  assert.equal(pruneArmOf('split', { sessionId: 'prune-arm-a', epochStart: () => 4 }), 'mechanical');
  assert.equal(pruneArmOf('split', { sessionId: 'prune-arm-a', epochStart: () => 5 }), 'merged');
  assert.equal(pruneArmOf('split', { sessionId: 'prune-arm-a', epochStart: () => null }), 'merged');
  assert.equal(pruneArmOf('split', { sessionId: 'arm-a', epochStart: () => null }), 'mechanical', 'a key with no boundary is its session id alone');

  for (const setting of [undefined, '', 'score', 'Mechanical', 'SPLIT', 'random', ' merged']) {
    assert.equal(pruneArmOf(setting, { sessionId: 'prune-arm-a', epochStart: () => 3 }), 'merged', `${JSON.stringify(setting)} is read as unset`);
  }
});
