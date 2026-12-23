// test/helpers/dsh-grammars-child.js — the symbol grammars of the packaged DSH host, run in a fresh Node process by `test/dsh.packaged-grammars.test.js` against the package copy its parent handed the profile: the copy holds the host and its one dependency, the parser core, and no grammar.
// The host is as cold as a process can make it: nothing has loaded a grammar, no session is live, and the first entry the table makes is a persisted session's, rebuilt from its stored Source through the listing and the read (`mountShipped`), with no call of that log arriving after the rebuild. A grammar reaches it only as a bundle's provider does.
// The process starts with `HOME`, `DSH_HOME` and `TMPDIR` inside the fixture the parent made. A scenario that fails an assertion exits non-zero with it on stderr; what it writes to stdout is the evidence the case reports.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { GRAMMAR_GROUPS } from '../../dsh/src/grammar-groups.js';
import { GRAMMAR_FILE_LINES, grammarCounts } from './grammar-fixture.js';
import { JS_ASSET, fixtureBytes, fixtureProvider } from './grammar-assets.js';
import { reusedCallIdAcrossSteps } from './dsh-events.js';
import { writeFilesUnder } from './attribution-fixtures.js';
import { CHECKOUT, IMPORTER, mountShipped, PROFILE_DIR, settled } from './dsh-shipped-loop.js';

const [scenario] = process.argv.slice(2);
const ROOT = realpathSync(process.env.TMPDIR);
// The log's model id carries "deepseek", whose `CTP_TABLE` row prices 3.24 ASCII characters to a token.
const ASCII_PER_TOKEN = 3.24;
// What the log's first call reports: 3 uncached input tokens and 9600 written to the cache, the stock of a point that holds nothing yet.
const STOCK = 9603;
const FILES = { 'src/a.js': GRAMMAR_FILE_LINES, 'src/b.js': ['export const b = 2;'] };

// The persisted session of `id`: its directory holds the files its stored log reads, the listing names it, and the read answers that log, which the table rebuilds when the first RPC names the session.
function persisted(id) {
  const cwd = join(ROOT, id);
  writeFilesUnder(cwd, FILES);
  const log = reusedCallIdAcrossSteps({ files: FILES });
  return { id, cwd, file: join(cwd, 'src', 'a.js'), log, listed: { header: { version: 4, id, createdAt: 1, isSeeded: false, cwd }, live: false, persisted: true } };
}

const JAVASCRIPT = GRAMMAR_GROUPS.find(group => group.id === 'javascript');

// The plugin manager of a profile that holds the JavaScript bundle selected, as far as the host reads it.
const managerWithBundle = () => ({
  async listBundles() {
    return [{ name: JAVASCRIPT.bundle, version: JAVASCRIPT.version, availability: 'profile', enabled: true, installed: true, rows: [], overrides: [] }];
  },
});

// The host over the persisted `sessions`, with nothing else mounted but what `provided` names: no live session, no warm-up of any grammar.
function coldHost(sessions, provided = {}) {
  return mountShipped({
    provided,
    settings: {},
    listSessions: async () => sessions.map(({ listed }) => listed),
    readSession: async (sessionId) => {
      const stored = sessions.find(({ id }) => id === sessionId);
      assert.ok(stored, `the table read ${sessionId}, which the listing does not hold`);
      return { session: {}, inheritedEventCount: 0, events: stored.log };
    },
  });
}

const sha256 = path => createHash('sha256').update(readFileSync(path)).digest('hex');

// The directory of the checkout each peer the rig reads by file path lives in, which the runtime resolution must answer for the entry's own imports.
const CHECKOUT_PEER_DIRS = {
  '@deepseek-ai/dsh-compaction': 'packages/compaction/compaction',
  '@deepseek-ai/dsh-llm': 'packages/llm/llm',
  '@deepseek-ai/dsh-session-store': 'packages/core/session-store',
  '@deepseek-ai/dsh-session-query': 'packages/session-query/session-query',
  '@deepseek-ai/dsh-tools': 'packages/core/tools',
};

// What the loaded entry is and what its peers resolve to: the package the profile's runtime resolution answers for the entry, the artifact it holds against the repository's build, and each peer of its manifest through `packageOf` from the entry's own URL, those the rig reads by file path against the checkout's directory.
function resolutionEvidence(ctx) {
  const entryFile = realpathSync(join(PROFILE_DIR, 'node_modules', '@nomadop', 'session-watcher-dsh', 'dist', 'index.js'));
  const entryUrl = pathToFileURL(entryFile).href;
  const manifest = JSON.parse(readFileSync(join(entryFile, '..', '..', 'package.json'), 'utf8'));
  // The parser core, the package's one dependency, resolves from the copy's own `node_modules`.
  const core = realpathSync(createRequire(entryFile).resolve('web-tree-sitter/web-tree-sitter.wasm'));
  assert.ok(core.startsWith(join(realpathSync(join(entryFile, '..', '..')), 'node_modules', 'web-tree-sitter')), `the parser core resolves from ${core}`);
  assert.deepEqual(Object.keys(manifest.dependencies), ['web-tree-sitter']);
  const own = ctx.pluginPackages.packageOf(manifest.name, pathToFileURL(IMPORTER).href);
  assert.ok(own, 'the table answers for the entry package');
  assert.equal(realpathSync(own.dir), realpathSync(join(entryFile, '..', '..')), 'the table resolves the entry to the copy the profile links');
  const repoEntry = fileURLToPath(new URL('../../dsh/dist/index.js', import.meta.url));
  const peers = {};
  for (const name of Object.keys(manifest.peerDependencies)) {
    const found = ctx.pluginPackages.packageOf(name, entryUrl);
    peers[name] = found ? { version: found.version, dir: realpathSync(found.dir) } : null;
    if (Object.hasOwn(CHECKOUT_PEER_DIRS, name)) {
      assert.ok(found, `${name} resolves from the entry`);
      assert.equal(realpathSync(found.dir), realpathSync(join(CHECKOUT, CHECKOUT_PEER_DIRS[name])), `${name} resolves to the checkout directory the rig reads by path`);
    }
  }
  return {
    entry: { name: own.name ?? manifest.name, version: own.version, dir: realpathSync(own.dir), sha256: sha256(entryFile), repoSha256: sha256(repoEntry) },
    peers,
  };
}

// The first entry the cold host makes, rebuilt from `stored`, whose points measure at `STOCK` and then at the stock plus what the file counts at the tier it is scored: the baselines of R and A once the entry is live.
async function tiers(call, stored) {
  await call('status', { sessionId: stored.id });
  assert.equal((await settled(call, 'status', stored.id)).state, 'live');
  const held = (await call('history', { sessionId: stored.id })).value.payload;
  assert.equal(held.length, 2, 'the rebuilt log measures its two calls and the log has no third');
  assert.equal(held[0].bDefault, STOCK, 'the first call opens at the stock alone');
  const key = (await call('score-candidates', { sessionId: stored.id })).value.payload.candidates.find(({ key: candidate }) => candidate === stored.file)?.key;
  assert.ok(key, 'the file the first call read is a candidate');
  const atTier = async (tier) => {
    const written = await call('user-overrides', { sessionId: stored.id, scores: { [key]: tier } });
    assert.equal(written.ok, true, JSON.stringify(written));
    const points = (await call('history', { sessionId: stored.id })).value.payload;
    assert.equal(points.length, 2, `${tier} adds no point`);
    return points[1].bDefault;
  };
  const counts = grammarCounts(stored.file, ASCII_PER_TOKEN, ': ');
  return { atR: await atTier('R'), atA: await atTier('A'), expected: { treeR: STOCK + counts.treeR, truncatedR: STOCK + counts.truncatedR, A: STOCK + counts.A } };
}

const SCENARIOS = {
  // The first entry rebuilds a stored Source that reads a JavaScript file, the grammar bundle's provider mounted and validated before it: the first point that holds the file reads R at the baseline the text of its tree prices and A at the rows held, and nothing arrives after the rebuild.
  async 'cold-bundle'() {
    const stored = persisted('s-cold');
    const rig = await coldHost([stored], { pluginManager: managerWithBundle(), [JAVASCRIPT.service]: fixtureProvider({ [JS_ASSET]: fixtureBytes(JS_ASSET) }) });
    const { call } = rig;
    const ready = async () => (await call('grammar/status', {})).value.groups.find(group => group.id === 'javascript').state;
    for (let waited = 0; waited < 15_000 && await ready() !== 'ready'; waited += 25) await new Promise(resolve => setTimeout(resolve, 25));
    assert.equal(await ready(), 'ready', 'the grammar validated before the first entry');
    const { atR, atA, expected } = await tiers(call, stored);
    assert.ok(Math.abs(atR - expected.treeR) < 1e-6, `R: ${atR} is not the tree's ${expected.treeR}`);
    assert.ok(Math.abs(atA - expected.A) < 1e-6, `A: ${atA} is not ${expected.A}`);
    console.log(JSON.stringify({ atR, atA, resolution: resolutionEvidence(rig.ctx) }));
    await rig.finish();
  },

  // The package holds no grammar and no bundle is mounted: the first entry is live with the file valued as one with no tree, as the second persisted session's is, and nothing fails for want of a grammar.
  async 'cold-no-bundle'() {
    const first = persisted('s-cold-first');
    const second = persisted('s-cold-second');
    const rig = await coldHost([first, second]);
    const { call } = rig;
    const one = await tiers(call, first);
    assert.ok(Math.abs(one.atR - one.expected.truncatedR) < 1e-6, `R: ${one.atR} is not the head of the lines, ${one.expected.truncatedR}`);
    const two = await tiers(call, second);
    assert.ok(Math.abs(two.atR - two.expected.truncatedR) < 1e-6, `R: ${two.atR} is not the head of the lines, ${two.expected.truncatedR}`);
    assert.deepEqual(await call('grammar/status', {}), { ok: true, value: { groups: ['javascript', 'typescript', 'python'].map(id => ({ id, state: 'unavailable' })) } }, 'a profile with no plugin manager offers nothing to install, whichever group');
    assert.deepEqual(await call('pi-ai/status', {}), { ok: true, value: { failure: null } });
    assert.deepEqual(await call('status', { sessionId: 's-nobody' }), { ok: true, value: { state: 'unobserved' } }, 'the channel answers for a session it does not hold');
    assert.deepEqual(rig.errors(), [], 'the host logged no error');
    console.log(JSON.stringify({ atR: one.atR, resolution: resolutionEvidence(rig.ctx) }));
    await rig.finish();
  },
};

if (!Object.hasOwn(SCENARIOS, scenario)) {
  console.error(`unknown scenario ${scenario}`);
  process.exit(2);
}
try {
  await SCENARIOS[scenario]();
  process.exit(0);
} catch (error) {
  console.error(error);
  process.exit(1);
}
