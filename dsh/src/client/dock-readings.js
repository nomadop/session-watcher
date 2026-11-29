/** The rebuildable and working parts of the same context stock, as the Dock displays them. */
export function contextStockOf({ L, bDefault, B }) {
  const baseline = bDefault ?? B;
  return { baseline, effective: Math.max(0, L - baseline) };
}
