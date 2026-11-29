// Loaded into a spawned owner through `--import`, it makes the symbol port's `extract` throw while the file SW_TEST_SYMBOL_FAULT names exists, so a case chooses the point at which the grammars, loaded, fail to parse: a file present before the owner starts faults the startup rebuild, one created afterwards the next frame.
import { existsSync } from 'node:fs';
import { symbolPort } from '../../lib/symbol-outline.js';

const extract = symbolPort.extract.bind(symbolPort);
symbolPort.extract = (code, ext) => {
  if (existsSync(process.env.SW_TEST_SYMBOL_FAULT)) throw new Error('injected symbol extraction fault');
  return extract(code, ext);
};
