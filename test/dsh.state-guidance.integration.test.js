// The state guidance over the real DSH loop of the checkout `SW_DSH_CHECKOUT` names, through the built host entry (`test/helpers/dsh-shipped-entry.js`). Without the checkout the case skips.
import test from 'node:test';
import { runShippedScenario, shippedEntrySkip } from './helpers/dsh-shipped-entry.js';

const CHECKOUT = process.env.SW_DSH_CHECKOUT;

test('the main request of a session with the inner mode on carries the state guidance in its system prompt, and that of a session with it off carries none', { skip: shippedEntrySkip(CHECKOUT) }, (t) => {
  runShippedScenario(t, 'state-guidance', CHECKOUT, { child: 'dsh-state-guidance-child.js' });
});
