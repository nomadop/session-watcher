// test/helpers/file-values.js — the `file-values` record a case states of its points when it has no valuation to run: each
// file's resident total at the point, as given by the case, as R, S, B and A alike, or its four estimates where the case has
// them tell the tiers apart. A total, not the increment of the effect that moved it, and a file that left the ledger is
// stated as zero, which replaces what the Engine holds of it.

/**
 * @param {Object<string, number | [number, number, number, number]>} totals file → resident tokens of that file at the point, or its
 *   `[R, S, B, A]` estimates
 * @returns {{ type: 'file-values', values: { resourceKey: string, R: number, S: number, B: number, A: number }[] }}
 */
export const fileValuesAt = totals => ({
  type: 'file-values',
  values: Object.entries(totals).map(([resourceKey, value]) => {
    const [R, S, B, A] = Array.isArray(value) ? value : [value, value, value, value];
    return { resourceKey, R, S, B, A };
  }),
});
