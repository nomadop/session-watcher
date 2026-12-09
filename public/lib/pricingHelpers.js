// Pure pricing preset logic — no DOM. Shared by pricingChip.js and tests.

export function resolveActivePresetId(effectiveSource, savedPresetId) {
  return (effectiveSource === 'preset' && savedPresetId) ? savedPresetId : null;
}

export function isDriftedFromPreset(inputRead, inputWrite, preset) {
  if (!preset) return true;
  const r = parseFloat(inputRead);
  const w = parseFloat(inputWrite);
  return !Number.isFinite(r) || !Number.isFinite(w)
    || Math.abs(r - preset.readPrice) > 1e-9
    || Math.abs(w - preset.writePrice) > 1e-9;
}

// The chip's label for where the ratio comes from: a model the fixed table prices shows its name, the default is
// `estimated`, and a saved or preset price is `custom`.
export function pricingSourceLabel(source, modelName) {
  if (source === 'table') return modelName || 'built-in';
  if (source === 'default') return 'estimated';
  if (source === 'saved' || source === 'preset') return 'custom';
  return source || '—';
}
