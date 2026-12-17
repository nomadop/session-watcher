// dsh/src/node-working-tree.js — the DSH path namespace's Node tree.
// A leaf: it imports no module that loads the host's storage, so a reader of session logs that only keys paths (`scripts/mechanical-rule-replay.mjs`) loads none. `dsh/src/composition.js` re-exports it.
import nodePath from 'node:path';

import { WORKING_TREE_CACHE_CHARS, WORKING_TREE_CACHE_ENTRIES } from '../../lib/constants.js';
import { createNodeWorkingTree } from '../../lib/working-tree.js';

// One Node tree for every session of the process: it holds the DSH path namespace, where `~` is a directory name
// and not the home directory, and a bounded cache of file text. The base a relative path resolves against comes
// with each call, so the sessions' directories need no tree of their own. The matcher and the handoff load read
// through it alike (ADR 0030).
let sharedWorkingTree = null;

/** The process's Node tree of the DSH path namespace, built on first use. */
export function nodeWorkingTree() {
  sharedWorkingTree ??= createNodeWorkingTree({
    path: nodePath, homeDir: null, cacheEntries: WORKING_TREE_CACHE_ENTRIES, cacheChars: WORKING_TREE_CACHE_CHARS,
  });
  return sharedWorkingTree;
}
