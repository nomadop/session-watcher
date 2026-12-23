// Loaded into a spawned owner through `--import`, it makes the close of the next transcript read after SIGUSR2 throw, once that read is done.
// The signal is acknowledged with one `[fail-close] armed` line on stderr.
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';

const { openSync, closeSync } = fs;
const transcripts = new Set();
let armed = false;

fs.openSync = (path, ...rest) => {
  const fd = openSync(path, ...rest);
  if (String(path).endsWith('.jsonl')) transcripts.add(fd);
  return fd;
};
fs.closeSync = (fd) => {
  const transcript = transcripts.delete(fd);
  closeSync(fd);
  if (transcript && armed) {
    armed = false;
    throw Object.assign(new Error('EIO: i/o error, close'), { code: 'EIO' });
  }
};
syncBuiltinESMExports();

process.on('SIGUSR2', () => {
  armed = true;
  process.stderr.write('[fail-close] armed\n');
});
