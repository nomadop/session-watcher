// Attribution Records (v1, `lib/tool-evidence.js` `readRecord`) for the recall tests, made of `{ path, lines }` as a carrier's lines are: what a call returned (`read`) and what it sent (`write`) of the lines of the files it held.
// A line is the text of one line of the file, at the file line its place gives it (`first` and on), or a pair `[number, text]`, a line at the file line `number`, or an entry made by `moved`, `vacated` or `unprinted`: the three shapes of an entry that are no line the call returned with its fingerprint.
import { fingerprintsOf } from '../../lib/carrier-state-table.js';
import { CJK_RE } from '../../lib/token-estimate.js';

const cjkOf = text => (text.match(CJK_RE) ?? []).length;

const entryOf = (key, text, extra = {}) => ({ key, chars: text.length, cjk: cjkOf(text), fp: fingerprintsOf([text])[0], ...extra });

/** A line of an impact the call placed again under the key of the line it is on now (`moved`): its counts and fingerprint, marked. */
export const moved = text => ({ moved: text });

/** The key a relocation left empty (`isVacated` of `lib/tool-evidence.js`): no characters, no fingerprint, no mark. */
export const vacated = () => ({ vacated: true });

/** A line the call returned that the matcher gave no fingerprint (its file's lines were not read whole): the counts alone. */
export const unprinted = text => ({ unprinted: text });

// An impact of one resource on one side: the lines at the file lines `first`, `first + 1` and on.
function impactOf({ path, lines, first = 1 }) {
  const entries = lines.map((line, index) => {
    const key = first + index;
    if (typeof line === 'string') return entryOf(key, line);
    if (Array.isArray(line)) return entryOf(line[0], line[1]);
    if (line.moved !== undefined) return entryOf(key, line.moved, { moved: true });
    if (line.vacated === true) return { key, chars: 0, cjk: 0 };
    const { fp, ...counts } = entryOf(key, line.unprinted);
    return counts;
  });
  return { resourceKey: path, kind: 'merge-fragments', entries };
}

/**
 * The record of a call that returned the lines of the files in `read` and sent those in `write`, each `{ path, lines, first? }` made one impact on its side, the sent side ahead of the returned one as the interpreter makes them. A call with neither gives the empty record, which `readRecord` reads as valid.
 * @param {{ read?: { path: string, lines: (string|object)[], first?: number }[], write?: { path: string, lines: (string|object)[], first?: number }[] }} [sides]
 * @returns {{ v: 1, effects: object[], residual: null }}
 */
export function recordOf({ read = [], write = [] } = {}) {
  const effects = [
    ...(write.length === 0 ? [] : [{ access: 'write', impacts: write.map(impactOf) }]),
    ...(read.length === 0 ? [] : [{ access: 'read', impacts: read.map(impactOf) }]),
  ];
  return { v: 1, effects, residual: null };
}

/**
 * The answer a reader of the attribution store gives, over the records of `tables`, each an object by the id of the call (`toolUseId`, `callIdOf`) that holds its record: that id's record, null for an id none holds.
 * @param {...Record<string, object>} tables
 * @returns {(toolUseId: string) => (object|null)}
 */
export function lookupOf(...tables) {
  const held = Object.assign({}, ...tables);
  return toolUseId => held[toolUseId] ?? null;
}
