import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

describe('the bundle that holds the compiled Lingo is shipped with a NOTICE of its licenses', () => {
  let dir;
  let lingoLicenses;
  const bundle = (name, source, options = {}) => {
    const entry = join(dir, `${name}.entry.js`);
    writeFileSync(entry, source);
    return build({
      entryPoints: [entry], outfile: join(dir, name, 'out.js'), bundle: true, platform: 'node', format: 'esm',
      external: ['node:*'], metafile: true, logLevel: 'silent', plugins: [lingoLicenses], ...options,
    });
  };

  before(async () => {
    dir = mkdtempSync(join(tmpdir(), 'sw-lingo-notice-'));
    ({ lingoLicenses } = await import(pathToFileURL(join(ROOT, 'scripts', 'lingo-licenses.js')).href));
  });
  after(() => rmSync(dir, { recursive: true, force: true }));

  it('a bundle that bundles the grouping gets a NOTICE beside its file', async () => {
    await bundle('with', `export { groupTopics } from ${JSON.stringify(join(ROOT, 'lib', 'topic-grouping.js'))};`);
    assert.ok(existsSync(join(dir, 'with', 'NOTICE')));
  });

  it('a bundle that does not bundle it gets none', async () => {
    await bundle('without', 'export const answer = 42;');
    assert.ok(!existsSync(join(dir, 'without', 'NOTICE')));
  });

  it('the NOTICE of a directory names every bundle in it that holds the grouping', async () => {
    const grouping = `export { groupTopics } from ${JSON.stringify(join(ROOT, 'lib', 'topic-grouping.js'))};`;
    for (const name of ['first.js', 'second.js']) await bundle('pair', grouping, { outfile: join(dir, 'pair', name) });
    assert.match(readFileSync(join(dir, 'pair', 'NOTICE'), 'utf8'), /^The code of Carrot2 bundled in first\.js and second\.js is under this license:$/m);
  });

  it('a build the plugin cannot read the inputs of fails instead of shipping no NOTICE', async () => {
    await assert.rejects(bundle('blind', 'export const answer = 42;', { metafile: false }), /metafile/);
  });
});
