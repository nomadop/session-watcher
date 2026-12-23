// The SQLite persistence of the checkout `SW_DSH_CHECKOUT` names under the shipped host entry, across two processes on one home (`test/helpers/dsh-shipped-entry.js`): the first creates a session that uses the entry over the real loop and flushes it, the second reads it cold through the session-query service and the entry's channel. Without the checkout the cases skip.
import test from 'node:test';
import { runShippedScenarios, shippedEntrySkip } from './helpers/dsh-shipped-entry.js';

const CHECKOUT = process.env.SW_DSH_CHECKOUT;
const skip = shippedEntrySkip(CHECKOUT);

for (const [mode, label] of [['native', 'native'], ['ptc', 'PTC']]) {
  test(`a session the shipped entry used on the SQLite persistence, flushed by one process under the ${label} tool registry, is read cold by a new process through the real session query and the entry's channel, with the mode's prompt and tools in the stored log`, { skip, timeout: 240_000 }, (t) => {
    runShippedScenarios(t, ['sqlite-write', 'sqlite-read'], CHECKOUT, {
      child: 'dsh-sqlite-cold-child.js',
      timeout: 90_000,
      env: { SW_TOOL_MODE: mode, NODE_OPTIONS: '--disable-warning=ExperimentalWarning' },
    });
  });
}
