import test from 'node:test';
import assert from 'node:assert/strict';
import { cacheTtlForRetention } from '../lib/harness/dsh/cache-ttl.js';
import { SHORT_CACHE_TTL, LONG_CACHE_TTL } from '../lib/constants.js';

test('preserves explicit short and long retention without guessing a lifetime', () => {
  assert.equal(cacheTtlForRetention('short'), SHORT_CACHE_TTL);
  assert.equal(cacheTtlForRetention('long'), LONG_CACHE_TTL);
  for (const retention of ['none', 'unrecognised', undefined, null]) {
    assert.equal(cacheTtlForRetention(retention), null, String(retention));
  }
});
