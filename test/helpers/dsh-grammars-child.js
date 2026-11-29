// test/helpers/dsh-grammars-child.js — the symbol grammars of the packaged DSH host, run in a fresh Node process by `test/dsh.packaged-grammars.test.js` against the package copy its parent handed the profile.
// The host is as cold as a process can make it: nothing has loaded a grammar, no session is live, and the first entry the table makes is a persisted session's, rebuilt from its stored Source through the listing and the read (`mountShipped`), with no call of that log arriving after the rebuild.
// The process starts with `HOME`, `DSH_HOME` and `TMPDIR` inside the fixture the parent made. A scenario that fails an assertion exits non-zero with it on stderr; what it writes to stdout is the evidence the case reports.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { GRAMMAR_FILE_LINES, grammarCounts } from './grammar-fixture.js';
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

// The host over the persisted `sessions`, with nothing else mounted: no live session, no warm-up of any grammar.
function coldHost(sessions) {
  return mountShipped({
    provided: {},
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
  '@deepseek-ai/dsh-session': 'packages/core/session',
  '@deepseek-ai/dsh-session-query': 'packages/session-query/session-query',
  '@deepseek-ai/dsh-tools': 'packages/core/tools',
};

// What the loaded entry is and what its peers resolve to: the package the profile's runtime resolution answers for the entry, the artifact it holds against the repository's build, and each peer of its manifest through `packageOf` from the entry's own URL, those the rig reads by file path against the checkout's directory.
function resolutionEvidence(ctx) {
  const entryFile = realpathSync(join(PROFILE_DIR, 'node_modules', '@nomadop', 'session-watcher-dsh', 'dist', 'index.js'));
  const entryUrl = pathToFileURL(entryFile).href;
  const manifest = JSON.parse(readFileSync(join(entryFile, '..', '..', 'package.json'), 'utf8'));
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

const SCENARIOS = {
  // The first entry the cold host makes rebuilds a stored Source that reads the file, the package holding no Python grammar: its first point that holds the file loads the JavaScript grammar and reads each tier at the baseline its text prices, S apart from R, and nothing arrives after the rebuild.
  async 'cold-positive'() {
    const stored = persisted('s-cold');
    const rig = await coldHost([stored]);
    const { call } = rig;
    assert.deepEqual(await call('status', { sessionId: stored.id }), { ok: true, value: { state: 'bootstrapping' } }, 'the listing makes the first entry');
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
    const expected = tier => STOCK + counts[tier];
    const atR = await atTier('R');
    const atS = await atTier('S');
    assert.ok(Math.abs(atR - expected('R')) < 1e-6, `R: ${atR} is not ${expected('R')}`);
    assert.ok(Math.abs(atS - expected('S')) < 1e-6, `S: ${atS} is not ${expected('S')}`);
    assert.notEqual(atS, atR, 'S is not R once the grammars are loaded');
    console.log(JSON.stringify({ atR, atS, resolution: resolutionEvidence(rig.ctx) }));
    await rig.finish();
  },

  // The package holds no JavaScript grammar: the first entry fails at the frame whose point needs it, with the cause, no point is measured, a second persisted session fails the same way, and the host answers on.
  async 'cold-negative'() {
    const first = persisted('s-cold-first');
    const second = persisted('s-cold-second');
    const rig = await coldHost([first, second]);
    const { call } = rig;
    const failed = await (async () => { await call('status', { sessionId: first.id }); return settled(call, 'history', first.id); })();
    assert.equal(failed.state, 'failed', JSON.stringify(failed));
    assert.equal(failed.diagnostic.code, 'frame_application_failed');
    assert.match(failed.diagnostic.message, /symbol grammars not loaded: tree-sitter-javascript\.wasm/);
    assert.equal(failed.payload, undefined, 'no point is served');

    await call('status', { sessionId: second.id });
    const again = await settled(call, 'history', second.id);
    assert.equal(again.state, 'failed');
    assert.equal(again.diagnostic.message, failed.diagnostic.message);
    assert.equal(again.payload, undefined);
    assert.deepEqual(await call('pi-ai/status', {}), { ok: true, value: { failure: null } });
    assert.deepEqual(await call('status', { sessionId: 's-nobody' }), { ok: true, value: { state: 'unobserved' } }, 'the channel answers for a session it does not hold');
    console.log(JSON.stringify({ diagnostic: failed.diagnostic, resolution: resolutionEvidence(rig.ctx) }));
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
