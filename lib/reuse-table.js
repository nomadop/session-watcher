import { rebuildPremiumOf } from '../public/lib/requestPrice.js';

/** The shares of the bucket a next task may need, as `[label, fraction]`; the label is the key of `continueAtShare`. */
const REUSE_SHARES = [['25%', 0.25], ['50%', 0.5], ['75%', 0.75], ['100%', 1]];
const REUSE_WARMUP_CALLS = 15;

/**
 * Compare minimum EOQ average costs per share of the bucket, each side amortizing its own setup. For an expired window the incumbent assumes a full cold write and adds only the premium above the warm read already in `L`.
 * @param {{ L: number, g: number, cRatio: number, dead: number, rows: { tokens: number }[], cacheTtl?: 'expired'|'not_expired'|'unknown' }} input
 *   `L` is the measured stock, `g` the unscored growth estimate, and `cRatio` the cache-write price in cache-read units. `dead` and `rows` (paths and skills at every tier) come from the bucket.
 * @returns {{ bucketTokens: number, continueAtShare: Object<string, boolean> } | null} null for unusable quote inputs or an empty bucket.
 */
export function reuseTable({ L, g, cRatio, dead, rows, cacheTtl }) {
  if (![L, g, cRatio, dead].every(Number.isFinite)
    || L <= 0 || dead < 0 || L < dead || g <= 0 || cRatio <= 0) return null;
  const bucketTokens = rows.reduce((sum, row) => sum + Math.round(row.tokens), 0);
  if (!(bucketTokens > 0)) return null;
  const coldPremium = cacheTtl === 'expired' ? Math.max(0, rebuildPremiumOf(L, cRatio)) : 0;
  const incumbentEoqPremium = coldPremium > 0 ? Math.sqrt(2 * g * coldPremium) : 0;
  const continueAtShare = {};
  for (const [label, share] of REUSE_SHARES) {
    const B_r = Math.min(dead + share * bucketTokens, L);
    const warmupRent = REUSE_WARMUP_CALLS * (dead + B_r) / 2;
    const setupCost = cRatio * B_r + warmupRent;
    continueAtShare[label] = L - B_r + incumbentEoqPremium < Math.sqrt(2 * g * setupCost);
  }
  return { bucketTokens, continueAtShare };
}
