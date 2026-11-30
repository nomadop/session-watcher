// The grammar bundles' tracked `dist/` against what the build copies from the lockfile inputs now (`scripts/grammar-bundles.js`): the release branch packs what is committed and does not rebuild, so a stale artifact is a failure here, not a surprise in a published tarball.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { GRAMMAR_GROUPS } from '../dsh/src/grammar-groups.js';
import { grammarBundleFiles } from '../scripts/grammar-bundles.js';

const REPO = fileURLToPath(new URL('..', import.meta.url));

for (const group of GRAMMAR_GROUPS) {
  test(`the tracked dist of the ${group.id} bundle holds the files the build copies from the lockfile inputs, byte for byte and nothing else`, () => {
    const produced = grammarBundleFiles(REPO, group);
    const dist = join(REPO, 'dsh', 'grammars', group.id, 'dist');
    assert.deepEqual(readdirSync(dist).sort(), [...produced.keys()].sort());
    for (const [name, bytes] of produced) assert.ok(readFileSync(join(dist, name)).equals(bytes), name);
  });
}
