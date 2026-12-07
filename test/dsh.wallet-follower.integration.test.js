// The wallet clock's follow of a restamped budget through the shipped host entry of the checkout `SW_DSH_CHECKOUT` names, over the real DSH loop: the built entry is loaded through a temporary profile's runtime resolution in a fresh process (`test/helpers/dsh-shipped-entry.js`). Without the checkout the case skips.
import test from 'node:test';

import { runShippedScenario, shippedEntrySkip } from './helpers/dsh-shipped-entry.js';

const CHECKOUT = process.env.SW_DSH_CHECKOUT;
const SHIPPED = { skip: shippedEntrySkip(CHECKOUT), timeout: 180_000 };

test('the calibration lowering a big resource to N brings the next reminder earlier than the same batch by RPC with the calibration off, over the same path, the same clock and the same replies, and the one record reads the call that fired it', SHIPPED, (t) => {
  runShippedScenario(t, 'follows-the-calibration', CHECKOUT, { child: 'dsh-wallet-follower-child.js', timeout: 180_000 });
});

test('the auto handoff on over a calibration switch saved off follows the same batch, its gate judging the reminder and answering not to hand off', SHIPPED, (t) => {
  runShippedScenario(t, 'follows-the-auto-handoff', CHECKOUT, { child: 'dsh-wallet-follower-child.js', timeout: 180_000 });
});
