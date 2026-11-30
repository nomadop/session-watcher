// The archive each optional grammar bundle publishes, as the real `pnpm pack` makes it from `dsh/grammars/<group>/`: its parsed manifest and the bytes of its entries, and the provider its entry gives the host, over the tracked artifacts the build copies from this repository's lockfile inputs (`test/dsh.grammar-bundle-assets.test.js` holds those current).
// No registry, profile or DSH checkout is involved; what installing the archive does is the release path's (`test/dsh.grammar-release.test.js`). The cases skip only without pnpm.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { GRAMMAR_GROUPS } from '../dsh/src/grammar-groups.js';
import { pnpmSkip, packOffline } from './helpers/dsh-pi-ai-fixture.js';
import { fixtureBytes, upstreamDirOf } from './helpers/grammar-assets.js';

const REPO = fileURLToPath(new URL('..', import.meta.url));
const bundleDir = group => join(REPO, 'dsh', 'grammars', group.id);
/** A manifest key that would make a bundle depend on, build, run or ship something besides its own files. */
const FORBIDDEN = new Set(['dependencies', 'optionalDependencies', 'peerDependencies', 'bundledDependencies', 'bundleDependencies', 'scripts', 'bin', 'gypfile', 'binary', 'os', 'cpu']);
/** What every bundle's archive holds besides its grammar files and notice. */
const COMMON = ['LICENSE', 'README.md', 'cordis.patch.yml', 'icon.svg', 'index.js', 'locale/en.json', 'locale/zh.json', 'package.json'];

const tar = (args, options = {}) => {
  const result = spawnSync('tar', args, { maxBuffer: 64 * 1024 * 1024, ...options });
  assert.equal(result.status, 0, `tar ${args.join(' ')}: ${result.stderr}`);
  return result.stdout;
};
/** The entries of a packed tarball, files only and relative to its `package/` root, and a reader of their bytes. */
const archiveOf = file => ({
  names: tar(['-tzf', file]).toString().split('\n').filter(line => line !== '' && !line.endsWith('/')).map((line) => {
    assert.ok(line.startsWith('package/'), `${line} is outside package/`);
    return line.slice('package/'.length);
  }),
  read: name => tar(['-xOzf', file, `package/${name}`]),
});

/** The distinct npm packages the assets of `group` are copied from. */
const upstreamsOf = group => [...new Set(group.assets.map(asset => upstreamDirOf(asset)))];

for (const group of GRAMMAR_GROUPS) {
  test(`the archive of the ${group.id} bundle carries its own grammar files byte for byte as the Claude Code build ships them, the upstream license and source beside them, and no dependency, script, native file or other group's grammar`, { skip: pnpmSkip(), timeout: 120_000 }, (t) => {
    const scratch = mkdtempSync(join(tmpdir(), 'sw-grammar-pack-'));
    t.after(() => { rmSync(scratch, { recursive: true, force: true }); });
    const archive = archiveOf(packOffline(bundleDir(group), scratch).spec);
    const manifest = JSON.parse(archive.read('package.json'));

    assert.deepEqual([manifest.name, manifest.version], [group.bundle, group.version]);
    assert.deepEqual(Object.keys(manifest).filter(key => FORBIDDEN.has(key)), []);
    assert.deepEqual(archive.names.filter(name => name.endsWith('.wasm')).sort(), group.assets.map(asset => `dist/${asset}`).sort(), 'the grammar files are the group\'s own and nothing else');
    for (const asset of group.assets) {
      const packed = archive.read(`dist/${asset}`);
      assert.ok(packed.equals(fixtureBytes(asset)), `${asset}: the lockfile input`);
      assert.ok(packed.equals(readFileSync(join(REPO, 'dist', asset))), `${asset}: the Claude Code delivery`);
    }
    assert.deepEqual([...archive.names].sort(), [...COMMON, 'dist/NOTICE', ...group.assets.map(asset => `dist/${asset}`)].sort(), 'the archive holds the bundle\'s own files and the grammar files alone');

    const notice = archive.read('dist/NOTICE');
    for (const dir of upstreamsOf(group)) {
      const upstream = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
      assert.ok(notice.includes(readFileSync(join(dir, 'LICENSE'))), `${upstream.name}: its license text`);
      assert.ok(notice.includes(`${upstream.name}@${upstream.version}`), `${upstream.name}: its identity`);
    }
  });

  test(`the entry of the ${group.id} bundle provides the host's service for the grammar files the host asks it for as their bytes, and for no other name`, async () => {
    const provided = [];
    const { apply } = await import(pathToFileURL(join(bundleDir(group), 'index.js')).href);
    apply({ provide: (name, service) => provided.push([name, service]) });
    assert.deepEqual(provided.map(([name]) => name), [group.service]);
    const [[, service]] = provided;
    for (const asset of group.assets) assert.ok((await service.asset(asset)).equals(fixtureBytes(asset)), asset);
    const others = GRAMMAR_GROUPS.flatMap(other => other.assets).filter(asset => !group.assets.includes(asset));
    for (const name of [...others, '../index.js', 'dist/NOTICE', '../package.json', '']) await assert.rejects(service.asset(name), name);
  });
}
