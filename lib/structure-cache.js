// lib/structure-cache.js — a bounded memory of the structure models an extraction gave (`CONTEXT.md` File Valuation).
//
// The model of the same text and normalized extension is handed back, as the very object the first call got, for as long as the stamp stays the same and the entry has not been evicted; a changed stamp or a `release()` empties the cache, and a text or extension that is not held is extracted. A throw and a null are never stored, so a failed extraction is asked again by the next caller. Models are read, never written.

/**
 * @param {(code: string, ext: string) => (?import('./structure-fill.js').Item[])} extract
 * @param {{ stamp: () => unknown, maxEntries: number, maxChars: number, lineChars: number }} limits
 *   `stamp` must answer a different value whenever a model held may no longer be what `extract` would give now; it may also change when none would be. `maxEntries` and `maxChars` both bound the cache at once, the least recently used entry going first. An entry weighs, in UTF-16 code units, the length of its text plus `lineChars` for each line of it, the memory of the model that line expands into; `maxChars` bounds the weight of the entries held, and a result that weighs more than `maxChars` by itself is extracted and not held.
 * @returns {((code: string, ext: string) => (?import('./structure-fill.js').Item[])) & { release: () => void }}
 *   `release()` drops every entry held now, as a changed stamp does at the next call.
 */
export function cachedExtract(extract, { stamp, maxEntries, maxChars, lineChars }) {
  if (typeof stamp !== 'function' || !(maxEntries > 0) || !(maxChars > 0) || !(lineChars > 0)) throw new TypeError('cachedExtract needs a stamp and positive maxEntries, maxChars and lineChars');
  // Normalized extension → text → entry, so a lookup hashes the text itself and copies none; `recency` holds every entry, the least recently used first.
  const index = new Map();
  const recency = new Set();
  let weight = 0;
  let stamped = stamp();

  const release = () => {
    index.clear();
    recency.clear();
    weight = 0;
    stamped = stamp();
  };
  const weightOf = (code) => {
    let lines = 1;
    for (let at = code.indexOf('\n'); at !== -1; at = code.indexOf('\n', at + 1)) lines += 1;
    return code.length + lineChars * lines;
  };
  const drop = (entry) => {
    recency.delete(entry);
    weight -= entry.weight;
    const texts = index.get(entry.language);
    texts.delete(entry.code);
    if (texts.size === 0) index.delete(entry.language);
  };

  const cached = (code, ext) => {
    if (stamp() !== stamped) release();
    const language = ext.toLowerCase();
    const held = index.get(language)?.get(code);
    if (held !== undefined) {
      recency.delete(held);
      recency.add(held);
      return held.model;
    }
    const model = extract(code, ext);
    if (model == null) return model;
    const entryWeight = weightOf(code);
    if (entryWeight > maxChars) return model;
    const entry = { language, code, model, weight: entryWeight };
    if (!index.has(language)) index.set(language, new Map());
    index.get(language).set(code, entry);
    recency.add(entry);
    weight += entryWeight;
    for (const oldest of recency) {
      if (recency.size <= maxEntries && weight <= maxChars) break;
      drop(oldest);
    }
    return model;
  };
  return Object.assign(cached, { release });
}
