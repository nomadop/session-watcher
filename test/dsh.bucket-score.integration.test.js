// The bucket score calibration through the shipped host entry of the checkout `SW_DSH_CHECKOUT` names, over the real DSH loop: the built entry is loaded through a temporary profile's runtime resolution in a fresh process (`test/helpers/dsh-shipped-entry.js`). Without the checkout the case skips.
import test from 'node:test';

import { runShippedScenario, shippedEntrySkip } from './helpers/dsh-shipped-entry.js';

const CHECKOUT = process.env.SW_DSH_CHECKOUT;
const SHIPPED = { skip: shippedEntrySkip(CHECKOUT), timeout: 180_000 };

test('the calibration through the real loop: a switch that is off makes no request, and with it on a session read from its log is calibrated once the interval of main calls has passed since the read, the request taking the step\'s route and the active history without the step\'s own user message, a sparse reply with others N setting the formal tiers and the baseline, and a cold read of the same epoch holding them', SHIPPED, (t) => {
  runShippedScenario(t, 'calibrates-in-loop', CHECKOUT, { child: 'dsh-bucket-score-child.js', timeout: 180_000 });
});

test('the reply decides the score through the real Engine: a null, an invalid command (an others outside the tier vocabulary, an extra key, no scores, a code fence) and a batch the score refuses whole (an unknown key, an invalid tier, an own __proto__ key) leave the tiers and the baseline as they were and the turn goes on, each ending as its own outcome; an empty scores with others N sets the whole bucket to N, others of R, S and A set the resources scores leaves out with an explicit score winning and an A skill reset by R and S, and a reply with no others moves only the keys it names', SHIPPED, (t) => {
  runShippedScenario(t, 'replies-through-the-score', CHECKOUT, { child: 'dsh-bucket-score-child.js', timeout: 180_000 });
});

test('a subagent counts for itself: through the real subagent runtime the child session asks once at the interval of its own main calls, and its parent, whose own calls with those of the child are past the interval, asks when its own have taken it', SHIPPED, (t) => {
  runShippedScenario(t, 'subagent-counts-alone', CHECKOUT, { child: 'dsh-bucket-score-child.js', timeout: 180_000 });
});

test('the calibration is one row of the SW Events list with changed tiers and recorded readings, including equal values, and has the same detail live or cold', SHIPPED, (t) => {
  runShippedScenario(t, 'shows-the-calibration', CHECKOUT, { child: 'dsh-bucket-score-child.js', timeout: 180_000 });
});

test('calibration on refuses both scoring tools without changing tiers; handoff uses the current tiers, a dashboard write is not part of the change the calibration records, and a calibration already dispatched when Stop lands still applies before turn/end without starting the main request', SHIPPED, (t) => {
  runShippedScenario(t, 'closes-the-row-it-opened', CHECKOUT, { child: 'dsh-bucket-score-child.js', timeout: 180_000 });
});
