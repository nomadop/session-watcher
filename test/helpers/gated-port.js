// test/helpers/gated-port.js — the real symbol port with its grammars held back until a test lets them through, so a frame that needs one waits as it would in a cold process, whatever an earlier case in the process has loaded.
import { symbolPort } from '../../lib/symbol-outline.js';

/**
 * `supports`, `loaded`, `load` and `extract` of `symbolPort`, the parser behind them real. Until `release()` every grammar but Markdown's is unloaded to the consumer: `loaded` says so, `load` hands out the one gate, and `extract` refuses as the real port does for a grammar that is not loaded.
 * `fail(error)` rejects the gate instead. `asked` lists the extension of each `load`.
 */
export function gatedPort() {
  let open = false;
  let release;
  let reject;
  const gate = new Promise((resolve, fail) => { release = resolve; reject = fail; });
  gate.catch(() => {});
  const asked = [];
  const held = ext => ext.toLowerCase() !== '.md' && !open;
  return {
    asked,
    release: () => { open = true; release(); },
    fail: error => reject(error),
    supports: ext => symbolPort.supports(ext),
    loaded: ext => symbolPort.loaded(ext) && !held(ext),
    load: (ext) => {
      asked.push(ext);
      return held(ext) ? gate.then(() => symbolPort.load(ext)) : symbolPort.load(ext);
    },
    extract(code, ext) {
      if (held(ext)) throw Object.assign(new Error(`symbol grammar for ${ext} is not loaded`), { code: 'symbol_grammar_not_loaded' });
      return symbolPort.extract(code, ext);
    },
  };
}
