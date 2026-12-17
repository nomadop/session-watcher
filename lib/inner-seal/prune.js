// lib/inner-seal/prune.js — the pruning of a seal's evidence: which of the lines and skills a carrier would newly write it leaves out, by the strategy it is given for the files and by the seal's own score for the skills, and the pruned record (`lib/inner-seal/carrier-data.js`) of what it left out.
//
// Only what the carrier is about to write is a candidate: a written line that its entry's `omit` leaves out is already shown by an earlier carrier, stays in `write` and `omit` and is never pruned, and a skill is a candidate only as a write, not as a removal. A strategy answers, for a file entry with candidates, which candidate lines stay and at which tier the rest are recorded, or that the file is not pruned. The score strategy (`scoringStrategy`) is the seal's own score: the model's, checked against the tiers of the formal Resource Score (`SCORE_TIERS`) and never stored as one. A file with a legal tier takes the lines the tier selects of its candidates, by the selector of the handoff tiers (`selectedLinesOf` of `lib/file-valuation.js`), given the whole text the commit read the file's windows from and the candidate line numbers alone, so the structure comes from the whole file and the fill spends its budget on candidates only. A skill is pruned only at `N`, by the seal's score whatever the strategy; the formal score's reading of a skill at `R`, `S` or `B` as `N` does not apply.
//
// Pruning takes nothing back from the chain: the lines and skills the earlier carriers hold stay held, a pruned line that replaces a numbered line leaves the base's old text for it, and no withdraw or removal is made. A file for which the strategy answers null, or that has no candidate (every written line is one its `omit` leaves out), keeps every candidate; under the score strategy that is a file that is not scored, whose tier is not one of the tiers, or for which the selector answers null (it has no usable candidate line). A strategy keeping no candidate prunes every candidate, and the entry then writes none of them: its `path`, `displayPath`, `state`, `totalLines`, `withdraw` and `omit` stay, and so do the omitted lines of its `write`, with no `write` at all where it held no others.
import { SCORE_TIERS, skillKeyOf } from '../resource-key.js';
import { prunedRecordOf } from './carrier-data.js';

const isTier = value => SCORE_TIERS.includes(value);

// The lines of an entry's `write` that its `omit` does not leave out: the candidates of a strategy, where the executor prunes and where `zeroKeptOf` asks whether it left any.
const candidatesOf = (entry) => {
  const left = new Set(entry.omit);
  return (entry.write ?? []).filter(([number]) => !left.has(number));
};

// The entry with `write` as given, with no `write` key where nothing is left to write.
function writing(entry, write) {
  const { write: _written, ...rest } = entry;
  return write.length > 0 ? { ...rest, write } : rest;
}

/**
 * The seal's own score as a strategy: the file's tier is `scores[entry.path]`; where it is not one of `SCORE_TIERS` the file is not pruned and neither its text nor the selector is touched. Otherwise the file's whole text is taken from `current.paths.get(entry.path).read.text`, which a file the carrier writes lines of has as a readable `readTreeWindows` answer, and `selectLines({ resourceKey, text, lines, tier })` is asked once for the lines of that tier among the candidate line numbers; its answer is the lines kept, at that tier, and `null` leaves the file as it is. A throw of `selectLines` is not caught.
 * @param {{ scores?: object, selectLines: (request: { resourceKey: string, text: string, lines: number[], tier: string }) => ?number[] }} options
 * @returns {(request: { entry: object, candidates: Array<[number, string]>, current: object }) => ?{ keep: number[], tier: string }}
 */
export function scoringStrategy({ scores, selectLines }) {
  return ({ entry, candidates, current }) => {
    const tier = scores?.[entry.path];
    if (!isTier(tier)) return null;
    const keep = selectLines({ resourceKey: entry.path, text: current.paths.get(entry.path).read.text, lines: candidates.map(([number]) => number), tier });
    return keep === null ? null : { keep, tier };
  };
}

/**
 * The paths of the entries of `changes` whose every candidate `pruned` records: the files the strategy kept no line of, from the `changes` before they were pruned and the record `pruneChanges` answered for them. An entry with no candidate has none to prune and is not among them.
 * @param {{ paths: object[] }} changes the `changes` handed to `pruneChanges`
 * @param {?{ files: { path: string, lines: Array<[number, string]> }[] }} pruned the `pruned` it answered
 * @returns {string[]}
 */
export function zeroKeptOf(changes, pruned) {
  const prunedAt = new Map((pruned?.files ?? []).map(({ path, lines }) => [path, new Set(lines.map(([number]) => number))]));
  return changes.paths.filter((entry) => {
    const dropped = prunedAt.get(entry.path);
    const candidates = candidatesOf(entry);
    return dropped !== undefined && candidates.length > 0 && candidates.every(([number]) => dropped.has(number));
  }).map(({ path }) => path);
}

/**
 * `changes` (a `carriedOf` answer) with the lines and skills the seal prunes from what it would newly write, and the pruned record of them.
 * The entry of a file is handed to `strategy({ entry, candidates, current })` only where it has a written line its `omit` does not leave out, `candidates` being those lines as `[number, text]` pairs in `write` order. An answer of `null` leaves the entry as it is; an answer `{ keep, tier }` prunes the candidates whose number `keep` does not hold, from `write` into the file's record under `tier`, in `write` order; the executor adds no tier of its own and does not check it, so `tier` must be one of `SCORE_TIERS`, which the pruned record's readers require (`lib/inner-seal/carrier-data.js`). A skill that is written, not removed, is pruned where `scores[skillKeyOf(name)]` is `N`. A throw of the strategy is not caught. Neither argument is changed.
 * @param {{ changes: { paths: object[], removed?: string[], skills?: object[] }, current: { paths: Map<string, { read: object }> }, scores?: object,
 *   strategy: (request: { entry: object, candidates: Array<[number, string]>, current: object }) => ?{ keep: number[], tier: string } }} request
 * @returns {{ changes: object, pruned: ?{ files: object[], skills: object[] } }} `pruned` is null where nothing was pruned.
 */
export function pruneChanges({ changes, current, scores, strategy }) {
  const prunedFiles = [];
  const paths = changes.paths.map((entry) => {
    const candidates = candidatesOf(entry);
    if (candidates.length === 0) return entry;
    const answer = strategy({ entry, candidates, current });
    if (answer === null) return entry;
    const kept = new Set(answer.keep);
    const pruned = candidates.filter(([number]) => !kept.has(number));
    if (pruned.length === 0) return entry;
    prunedFiles.push({ path: entry.path, tier: answer.tier, lines: pruned });
    const dropped = new Set(pruned.map(([number]) => number));
    return writing(entry, entry.write.filter(([number]) => !dropped.has(number)));
  });

  const prunedSkills = [];
  const skills = changes.skills?.filter((skill) => {
    if (skill.removed === true || scores?.[skillKeyOf(skill.name)] !== 'N') return true;
    prunedSkills.push({ name: skill.name });
    return false;
  });
  const { skills: _carried, ...rest } = changes;
  return {
    changes: { ...rest, paths, ...(skills?.length > 0 ? { skills } : {}) },
    pruned: prunedRecordOf({ files: prunedFiles, skills: prunedSkills }),
  };
}
