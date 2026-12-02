// lib/harness/dsh/cache-ttl.js — translate pi-ai's declared cache retention to the model policy's declaration keys, without substituting the pricing default.
import { SHORT_CACHE_TTL, LONG_CACHE_TTL } from '../../constants.js';

export function cacheTtlForRetention(retention) {
  if (retention === 'short') return SHORT_CACHE_TTL;
  return retention === 'long' ? LONG_CACHE_TTL : null;
}
