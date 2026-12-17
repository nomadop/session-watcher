// test/helpers/dsh-disk.js — the observation of reads of the disk for a code path that has no seam to receive a reader.
import { mock } from 'node:test';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';

const DISK_READS = ['readFileSync', 'statSync', 'lstatSync', 'existsSync', 'readdirSync', 'openSync', 'accessSync', 'realpathSync', 'readFile', 'stat', 'lstat', 'access', 'readdir', 'open'];
const DISK_PROMISES = ['readFile', 'stat', 'lstat', 'access', 'readdir', 'open', 'realpath'];

/**
 * The names of the reads of file content and metadata that `run` made, whole-module and promise and callback forms alike: while `run` is awaited each of them is recorded and refused, with the error a failed read raises, so a caller that swallows the failure (the Working Tree's `readText` answers null) is seen all the same.
 * @param {() => Promise<void>} run
 * @returns {Promise<string[]>}
 */
export async function disksTouchedBy(run) {
  const touched = [];
  const refuse = name => () => { touched.push(name); throw new Error(`the disk was read: ${name}`); };
  for (const name of DISK_READS) mock.method(fs, name, refuse(name));
  for (const name of DISK_PROMISES) mock.method(fs.promises, name, refuse(`promises.${name}`));
  syncBuiltinESMExports();
  try {
    await run();
  } finally {
    mock.restoreAll();
    syncBuiltinESMExports();
  }
  return touched;
}
