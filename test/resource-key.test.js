// The vocabulary of resource keys (`lib/resource-key.js`): the skill namespace every producer and reader of a skill's key goes through.
import test from 'node:test';
import assert from 'node:assert/strict';

import { defaultTierOf, isSkillKey, skillKeyOf, skillNameOf } from '../lib/resource-key.js';

test('a skill key is built from a name and read back to it, and only such a key is a skill\'s', () => {
  for (const name of ['tdd', 'code-review', 'a:b', '']) {
    const key = skillKeyOf(name);
    assert.equal(isSkillKey(key), true, name);
    assert.equal(skillNameOf(key), name);
  }
  assert.equal(isSkillKey('/repo/skill:tdd'), false);
  assert.equal(isSkillKey('tdd'), false);
});

test('a skill is at N and a file at A until either is scored', () => {
  assert.equal(defaultTierOf(skillKeyOf('tdd')), 'N');
  assert.equal(defaultTierOf('/repo/a.js'), 'A');
});
