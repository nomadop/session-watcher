// lib/kept-file.js — the file a path of a handoff's keep list names on the Node tree, which each host's load reads.
import { statSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';

/** The first regular file among the candidates of `path`, or null: itself when absolute, else under `cwd`, then `projectDir`. */
export function keptFileOf(path, cwd, projectDir) {
  const candidates = isAbsolute(path) ? [path] : [resolve(cwd, path), ...(projectDir ? [resolve(projectDir, path)] : [])];
  return candidates.find(candidate => statSync(candidate, { throwIfNoEntry: false })?.isFile()) ?? null;
}
