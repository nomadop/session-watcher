// test/helpers/symlink-alias.js — a real directory beside a real symlink to it, so a test names one file by two spellings that only the filesystem knows to be one.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

/**
 * A fresh temp directory with `real/` holding `files` (path relative to it → text) and `link`, a symlink to `real/`.
 * `real` and `link` are written from the temp directory's real path, so no part of either is behind a symlink but `link` itself.
 * @param {Object<string, string>} [files]
 * @returns {{ real: string, link: string, remove: () => void }}
 */
export function symlinkedDirectory(files = {}) {
  const root = mkdtempSync(join(tmpdir(), 'sw-alias-'));
  const rootReal = realpathSync(root);
  const real = join(rootReal, 'real');
  const link = join(rootReal, 'link');
  for (const [relative, text] of Object.entries(files)) {
    mkdirSync(dirname(join(real, relative)), { recursive: true });
    writeFileSync(join(real, relative), text);
  }
  mkdirSync(real, { recursive: true });
  symlinkSync(real, link, 'dir');
  return { real, link, remove: () => rmSync(root, { recursive: true, force: true }) };
}
