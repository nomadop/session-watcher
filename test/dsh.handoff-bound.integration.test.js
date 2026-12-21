// What a handoff prepared inside a Handoff Pause keeps, through the shipped host entry of the checkout `SW_DSH_CHECKOUT` names, over the real DSH loop: the built entry is loaded through a temporary profile's runtime resolution in a fresh process (`test/helpers/dsh-shipped-entry.js`). Without the checkout the case skips.
import test from 'node:test';

import { runShippedScenario, shippedEntrySkip } from './helpers/dsh-shipped-entry.js';

const CHECKOUT = process.env.SW_DSH_CHECKOUT;
const SHIPPED = { skip: shippedEntrySkip(CHECKOUT), timeout: 240_000 };
const BOUND = { child: 'dsh-handoff-bound-child.js', timeout: 240_000 };

test('a manual handoff keeps the files held before its skeleton and nothing the model read after it, the shared format documents among them, and its revision by token keeps the same', SHIPPED, (t) => {
  runShippedScenario(t, 'bound-manual', CHECKOUT, BOUND);
});

test('an automatic handoff keeps the files held before its skeleton whole, the one the model read again after it included, and nothing first read after it', SHIPPED, (t) => {
  runShippedScenario(t, 'bound-auto', CHECKOUT, BOUND);
});

test('a session the inner mode has sealed keeps the lines of a file whose read the seal took off the surface before its handoff\'s skeleton', SHIPPED, (t) => {
  runShippedScenario(t, 'bound-auto-sealed', CHECKOUT, BOUND);
});

test('a handoff prepared in the epoch a /sw-continue opened keeps nothing the epoch before it read, the file the new epoch read again after its skeleton included', SHIPPED, (t) => {
  runShippedScenario(t, 'bound-new-epoch', CHECKOUT, BOUND);
});

test('prepare_handoff through the registration the host ships takes a batch of a literal with a source and an item of no shape: it stores the one and refuses the other, and the handoff is ready', SHIPPED, (t) => {
  runShippedScenario(t, 'keywords-mixed', CHECKOUT, BOUND);
});

test('history_topics through the registration the host ships takes a topic alone, in a session that loaded the handoff and in one that loaded none, and answers the sentence of a topic the project lacks and of a call that gives topic with query or none of the three', SHIPPED, (t) => {
  runShippedScenario(t, 'keywords-topic', CHECKOUT, BOUND);
});
