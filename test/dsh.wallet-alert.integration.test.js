import test from 'node:test';
import { runShippedScenario, shippedEntrySkip } from './helpers/dsh-shipped-entry.js';

const CHECKOUT = process.env.SW_DSH_CHECKOUT;

test('SW Events keeps one row per live wallet reminder, with its own segment and readings unchanged after reopening', { skip: shippedEntrySkip(CHECKOUT) }, (t) => {
  runShippedScenario(t, 'wallet-alerts', CHECKOUT, { child: 'dsh-wallet-alert-child.js' });
});
