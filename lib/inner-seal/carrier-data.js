// lib/inner-seal/carrier-data.js — the field of an inner seal's carrier event that sits in its `data` beside `source`: the pruned record.
// This module owns its name, its shape, the construction of the record and the check of it; the writer builds it here and every reader decodes it here. It belongs to the carrier event, not to `source`: the surface fold, `isCarriedEvidenceSource` and the carrier's rendering do not read it, and it never enters the carrier's text.
// The field is written only where it is sound and non-empty, never as an explicit undefined, and it is a member of the extras of `kit.createUserMessage({ content, source, ...extras })`. A reader takes a field that fails its shape as no field: it checks the shape itself, whatever wrote it.
import { SCORE_TIERS } from '../resource-key.js';

/** The name of the pruned record in the carrier event's data. */
export const PRUNED_FIELD = 'pruned';

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const isNonEmptyString = value => typeof value === 'string' && value !== '';
// A line write is `[line number, text]`, the pair `source.paths[].write` holds; a pruned line is a line the seal chose not to write.
const isPrunedLine = pair => Array.isArray(pair) && pair.length === 2 && Number.isSafeInteger(pair[0]) && pair[0] >= 1 && typeof pair[1] === 'string';
const isPrunedFile = file => isObject(file) && isNonEmptyString(file.path) && SCORE_TIERS.includes(file.tier)
  && Array.isArray(file.lines) && file.lines.length > 0 && file.lines.every(isPrunedLine);
const isPrunedSkill = skill => isObject(skill) && isNonEmptyString(skill.name);

// The members of the shape and no others, so that an input's extra keys are not carried into the log.
const copyOf = ({ files, skills }) => ({
  files: files.map(({ path, tier, lines }) => ({ path, tier, lines: lines.map(([line, text]) => [line, text]) })),
  skills: skills.map(({ name }) => ({ name })),
});

/**
 * The pruned record of a seal: `{ files: [{ path, tier, lines: [[line, text], ...] }], skills: [{ name }] }`, `path` the resource key (the key space of `source.paths[].path`), `tier` the tier the file's pruning strategy gave it, `lines` the lines pruned with the text read at commit, `skills` the skills whose text was left out. The caller states the items it has already computed; this reads no disk and selects no line. Null where nothing was pruned, which writes no field. The answer is a copy.
 * @param {{ files: { path: string, tier: string, lines: [number, string][] }[], skills: { name: string }[] }} pruned
 */
export const prunedRecordOf = ({ files, skills }) => (files.length === 0 && skills.length === 0 ? null : copyOf({ files, skills }));

/**
 * The pruned record `data` carries, as a copy; null where it carries none or the field fails its shape in any part: an object of a `files` list and a `skills` list not both empty, each file with a non-empty `path`, a `tier` of `SCORE_TIERS` and non-empty `lines` of `[integer >= 1, text]`, each skill with a non-empty `name`. One bad item voids the whole field, not just the item.
 * @param {unknown} data the carrier event's data
 */
export function prunedOf(data) {
  const field = isObject(data) ? data[PRUNED_FIELD] : undefined;
  if (!isObject(field) || !Array.isArray(field.files) || !Array.isArray(field.skills)) return null;
  if (field.files.length === 0 && field.skills.length === 0) return null;
  return field.files.every(isPrunedFile) && field.skills.every(isPrunedSkill) ? copyOf(field) : null;
}
