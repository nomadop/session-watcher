// The scoring tools through the shipped host entry of the checkout `SW_DSH_CHECKOUT` names, over the real DSH loop: the built entry is loaded through a temporary profile's runtime resolution in a fresh process (`test/helpers/dsh-shipped-entry.js`). Without the checkout the case skips.
import test from 'node:test';

import { runShippedScenario, shippedEntrySkip } from './helpers/dsh-shipped-entry.js';

const CHECKOUT = process.env.SW_DSH_CHECKOUT;
const SHIPPED = { skip: shippedEntrySkip(CHECKOUT), timeout: 120_000 };

test('the scoring tools through the real loop: the candidates the model reads are the keys it scores, a valid batch answers { changed } alone, each mixed batch (unknown key, symbol, line range, invalid tier, a skill at R beside an unknown key, an own __proto__ key) comes back as the structured rejection with nothing applied and measurement going on, a call without scores or with an others outside the tier vocabulary is the registry\'s parameter error, others of any tier sets every candidate scores leaves out as one batch refused or applied whole with an explicit score winning and an A skill reset by R and S, and a score made outside the loop signals its session while a read, an unchanged batch and a refused one signal nothing', SHIPPED, (t) => {
  runShippedScenario(t, 'tools-in-loop-and-outside', CHECKOUT, { child: 'dsh-score-tools-child.js', timeout: 120_000 });
});

test('the built entry with nothing saved has the periodic calibration on: both scoring tools answer its refusal', SHIPPED, (t) => {
  runShippedScenario(t, 'nothing-saved', CHECKOUT, { child: 'dsh-score-tools-child.js', timeout: 120_000 });
});
