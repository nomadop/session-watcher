// lib/resource-list.js — the one rendering of the resources a model reads as a list, and the one parse of the keys it answers with. A file is one line, written as short as the places allow: relative to the working directory, else from `~/` under the home directory, else its whole key; a skill is one line of its resource key; an optional column follows the key after `COLUMN_GAP`, in brackets, so the key is everything before the bracketed column.
// The parse lengthens a path by the same places, so each path a list shows is a key the batch accepts. It is pure: the keys are normalized absolute paths (a Windows key opens with its drive, as in `C:/`) and the skills' resource keys, and it reads no file itself; a key that no place lengthens is last compared with the candidates by real path, which the host's `realOf` answers.
import { isAbsolute } from 'node:path';
import { isSkillKey } from './resource-key.js';

const COLUMN_GAP = '  ';
const HOME_MARK = '~/';
const LEADING_DOT_SLASH = /^\.\//u;

const withColumn = (name, column) => (column === undefined ? name : `${name}${COLUMN_GAP}[${column}]`);

// Lines compare by code unit, so the order is the same wherever it is written.
const byLine = (a, b) => (a.line < b.line ? -1 : a.line > b.line ? 1 : 0);

/**
 * A place (the working directory, the home directory) in the form of a key: its separators are slashes and no trailing one is part of it, so a Windows `C:\repo\` is `C:/repo`, and the filesystem root is `''`.
 * Anything that is no string is `null`.
 * @param {*} directory
 * @returns {?string}
 */
export function directoryKeyOf(directory) {
  if (typeof directory !== 'string') return null;
  return directory.replaceAll('\\', '/').replace(/\/+$/u, '');
}

// The places as keys; a place that is none, the filesystem root included, is left out: no key is written relative to it.
function placesOf({ cwd, home }) {
  return { cwd: directoryKeyOf(cwd) || null, home: directoryKeyOf(home) || null };
}

// How a file is written: under the working directory its path from it, else under home its path after `~/`, else its key. A place counts only as a whole name.
function writtenOf(key, { cwd, home }) {
  if (cwd !== null && key.startsWith(`${cwd}/`)) return key.slice(cwd.length + 1);
  if (home !== null && key.startsWith(`${home}/`)) return `${HOME_MARK}${key.slice(home.length + 1)}`;
  return key;
}

/**
 * The lines of two groups of resources, each `{ key, column? }` where a key is a file's path or a skill's resource key and a given `column` follows after `COLUMN_GAP`, in brackets.
 * A file is written by `places`, `{ cwd, home }` as the host gives them, either left out where the host has none; each group is in order of its lines as written, and a group with no resource has no line, which leaves the headings to the caller.
 * @param {{ key: string, column?: (string|number) }[]} resources
 * @param {{ cwd?: ?string, home?: ?string }} places
 * @returns {{ files: string[], skills: string[] }}
 */
export function renderResourceList(resources, places) {
  const known = placesOf(places);
  const lines = (group, written) => group.map(({ key, column }) => ({ line: written(key), column })).sort(byLine).map(({ line, column }) => withColumn(line, column));
  return {
    files: lines(resources.filter(({ key }) => !isSkillKey(key)), key => writtenOf(key, known)),
    skills: lines(resources.filter(({ key }) => isSkillKey(key)), key => key),
  };
}

/**
 * The score batch `scores` with each file key written by `places` lengthened to the candidate it names, and `submittedKey`, which gives a key of the result back as it was submitted.
 * A key that is a candidate stays; a key that is not a skill's and starts `~/` is joined to the home directory, any other to the working directory, after one leading `./` is dropped (no `..` is resolved), and replaced by the candidate it names.
 * Where `realOf` is given, a file key that is neither (joined as above unless it is absolute) is replaced by the one candidate with the same real path, so a path through a symlink is the file it leads to; a path `realOf` has no real path for (it answers `null` or throws), or a real path no candidate or more than one has, leaves the key as it is. A path that is not absolute for the host is never asked, and each file candidate is asked once, when the first key has a real path to compare.
 * Any other key goes through as submitted, for the Engine to reject. Two submitted keys that name one candidate, by whichever way, both go through as submitted, so the batch is refused whole and none is picked.
 * `scores` is a plain object; the result is a new one that keeps an own `__proto__` key as it is.
 * @param {object} scores
 * @param {Iterable<string>} candidateKeys
 * @param {{ cwd?: ?string, home?: ?string }} places the ones the list was written by
 * @param {(path: string) => (string|null)} [realOf] the real path of an absolute path, or `null` where there is none; omitted, no key is read by real path
 * @returns {{ scores: object, submittedKey: (key: string) => string }}
 */
export function resolveScoreKeys(scores, candidateKeys, places, realOf) {
  const { cwd, home } = placesOf(places);
  const candidates = new Set(candidateKeys);
  const joinedOf = (key) => {
    if (home !== null && key.startsWith(HOME_MARK)) return `${home}/${key.slice(HOME_MARK.length)}`;
    return cwd === null ? null : `${cwd}/${key.replace(LEADING_DOT_SLASH, '')}`;
  };
  const realOfSafely = (path) => {
    if (!isAbsolute(path)) return null;
    try {
      return realOf(path);
    } catch {
      return null;
    }
  };
  let soleAtRealPath = null;
  const candidateAt = (real) => {
    if (soleAtRealPath === null) {
      soleAtRealPath = new Map();
      for (const candidate of candidates) {
        const own = isSkillKey(candidate) ? null : realOfSafely(candidate);
        if (own !== null) soleAtRealPath.set(own, soleAtRealPath.has(own) ? null : candidate);
      }
    }
    return soleAtRealPath.get(real) ?? null;
  };
  const aliasOf = (key) => {
    const path = isAbsolute(key) ? key : joinedOf(key);
    const real = path === null ? null : realOfSafely(path);
    return real === null ? null : candidateAt(real);
  };
  const submitted = Object.keys(scores);
  const targets = submitted.map((key) => {
    if (candidates.has(key)) return key;
    if (isSkillKey(key)) return null;
    const joined = joinedOf(key);
    if (joined !== null && candidates.has(joined)) return joined;
    return realOf ? aliasOf(key) : null;
  });
  const claims = new Map();
  for (const target of targets) if (target !== null) claims.set(target, (claims.get(target) ?? 0) + 1);
  const submittedAs = new Map();
  const entries = submitted.map((key, at) => {
    const resolved = targets[at] !== null && claims.get(targets[at]) === 1 ? targets[at] : key;
    if (resolved !== key) submittedAs.set(resolved, key);
    return [resolved, scores[key]];
  });
  return { scores: Object.fromEntries(entries), submittedKey: key => submittedAs.get(key) ?? key };
}
