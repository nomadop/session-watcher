import test from 'node:test';
import { runShippedScenario, shippedEntrySkip } from './helpers/dsh-shipped-entry.js';

const CHECKOUT = process.env.SW_DSH_CHECKOUT;

test('a reminder cadence saved in Settings sets the wallet of the next Context Epoch, with its reminder records, and leaves an epoch that had locked its cadence as it was', { skip: shippedEntrySkip(CHECKOUT) }, (t) => {
  runShippedScenario(t, 'reminder-cadence', CHECKOUT, { child: 'dsh-reminder-cadence-child.js' });
});
