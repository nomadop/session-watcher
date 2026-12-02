import { isSkillKey } from '../resource-key.js';

// Frame scorer: what a scored fold reads of a recorded frame. A file's contribution to the baseline is its estimate in
// the tier it is scored at, bounded by the resident total attributed to it: the smaller of the two, so a file never
// counts for more than the context holds of it. The scorer replaces each file's resident total and resident delta in a
// frame with that contribution, and a skill is left as the frame has it. A file's growth over an interval is the signed
// difference of its contribution between the interval's two ends, so a tier's change moves no growth, and a change of
// either the resident total or the estimate is recomputed where the frame states it; a file the scorer has seen no
// estimate of stays out of the baseline and starts from zero. A file in tier N is taken at its A, held to its resident total
// like any other, and the fold's selector leaves it out. One scorer serves one fold: it remembers the latest resident total and
// estimate of each file, so a fold begun over again takes a scorer of its own.

const tokensAt = (value, tier) => (tier === 'N' ? value.A : value[tier]);

/**
 * @param {{ tierOf: (resourceKey: string) => 'N'|'R'|'S'|'B'|'A' }} options
 * @returns {{ score: (frame: object) => object }} `score` answers a new frame and changes neither the frame nor its maps
 */
export function createFrameScorer({ tierOf }) {
  const resident = new Map();
  const stated = new Map();
  const counted = new Map();
  return {
    score(frame) {
      const resourceTokens = new Map();
      const touched = new Set();
      for (const [resourceKey, tokens] of frame.resourceTokens) {
        if (isSkillKey(resourceKey)) resourceTokens.set(resourceKey, tokens);
        else {
          resident.set(resourceKey, tokens);
          touched.add(resourceKey);
        }
      }
      for (const value of frame.fileValues ?? []) {
        stated.set(value.resourceKey, value);
        touched.add(value.resourceKey);
      }
      const deltas = new Map();
      for (const resourceKey of touched) {
        const value = stated.get(resourceKey);
        if (value === undefined) continue;
        const tier = tierOf(resourceKey);
        const estimate = tokensAt(value, tier);
        const tokens = Math.min(estimate, resident.get(resourceKey) ?? 0);
        resourceTokens.set(resourceKey, tokens);
        deltas.set(resourceKey, tokens - (counted.get(resourceKey) ?? 0));
        counted.set(resourceKey, tokens);
      }
      if (!frame.growth) return { ...frame, resourceTokens };
      const resources = new Map();
      for (const [resourceKey, delta] of frame.growth.resources) if (isSkillKey(resourceKey)) resources.set(resourceKey, delta);
      for (const [resourceKey, delta] of deltas) if (delta !== 0) resources.set(resourceKey, delta);
      return { ...frame, resourceTokens, growth: { ...frame.growth, resources } };
    },
  };
}
