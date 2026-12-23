// Loaded into a spawned owner through `--import`, it holds back every grammar but the Markdown one until SIGUSR2, so a frame that needs one waits
// for it. Each load held back writes one `[gate] held` line to stderr.
import { symbolPort } from '../../lib/symbol-outline.js';

const { loaded, load, extract } = symbolPort;
let open = false;
let release;
const gate = new Promise((resolve) => { release = resolve; });
const held = ext => ext.toLowerCase() !== '.md' && !open;

symbolPort.loaded = ext => loaded(ext) && !held(ext);
symbolPort.load = (ext) => {
  if (!held(ext)) return load(ext);
  process.stderr.write('[gate] held\n');
  return gate.then(() => load(ext));
};
symbolPort.extract = (code, ext) => {
  if (held(ext)) throw new Error(`symbol grammar for ${ext} is not loaded`);
  return extract(code, ext);
};

process.on('SIGUSR2', () => {
  open = true;
  release();
});
