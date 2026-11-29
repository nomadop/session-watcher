// The auto handoff's entry through the shipped host entry of the checkout `SW_DSH_CHECKOUT` names, over the real DSH loop: the built entry is loaded through a temporary profile's runtime resolution in a fresh process (`test/helpers/dsh-shipped-entry.js`). Without the checkout the case skips.
import test from 'node:test';

import { runShippedScenario, shippedEntrySkip } from './helpers/dsh-shipped-entry.js';

const CHECKOUT = process.env.SW_DSH_CHECKOUT;
const SHIPPED = { skip: shippedEntrySkip(CHECKOUT), timeout: 240_000 };
const INJECT = { child: 'dsh-auto-handoff-inject-child.js', timeout: 240_000 };

test('a HANDOFF the gate decides leaves the plugin\'s private entry in the same step\'s request after the user\'s own message, behind the one summary under the inner mode and with none outside it', SHIPPED, (t) => {
  runShippedScenario(t, 'inject-same-step', CHECKOUT, INJECT);
});

test('a recorded HANDOFF goes on at the next step with no second gate: under the inner mode a verdict whose summary was not taken has the summary taken alone with no quote and then the entry, and a summary whose step did not enter leaves the entry alone to the next step', SHIPPED, (t) => {
  runShippedScenario(t, 'inject-resume-inner', CHECKOUT, INJECT);
});

test('outside the inner mode a HANDOFF whose step did not enter has the entry added alone at the next step, and an entry on the surface is not added again and leaves a newer reminder to no gate', SHIPPED, (t) => {
  runShippedScenario(t, 'inject-resume-plain', CHECKOUT, INJECT);
});

test('the skeleton an auto handoff pulls is the conversation before its entry with the turn the entry came into the middle of and its note slot, a submission in a later host turn is validated against the same bound, and a session with no entry still drops the turn that asks', SHIPPED, (t) => {
  runShippedScenario(t, 'inject-capture', CHECKOUT, INJECT);
});

test('the switch is read again before each action: turned off while the gate\'s request is out the quote\'s seal is made as it was and the verdict stands for the next step with the switch on, turned off while the summary\'s request is out the summary is kept, and neither adds an entry while the switch is off', SHIPPED, (t) => {
  runShippedScenario(t, 'inject-switch-windows', CHECKOUT, INJECT);
});

test('a summary whose `summarized` end the log refuses ends the step before its request with the verdict standing and no entry, and the next step takes the summary alone and then the entry', SHIPPED, (t) => {
  runShippedScenario(t, 'inject-summary-refused', CHECKOUT, INJECT);
});

test('the switch turned off while the summary\'s request is out does not excuse the summary from committing: with the log refusing its `summarized` end the step ends before its own request, the verdict standing, in the verdict\'s step and in a later step alike, and the next step with the switch on takes the summary and then the entry', SHIPPED, (t) => {
  runShippedScenario(t, 'inject-summary-refused-off', CHECKOUT, INJECT);
});

test('a verdict whose summary is owed gets no entry from a step that began with the switch off and found it on again behind the downstream listeners, and the next step takes the summary and then the entry', SHIPPED, (t) => {
  runShippedScenario(t, 'inject-reopen-owed', CHECKOUT, INJECT);
});

test('a handoff with its summary and no entry stands behind an ordinary seal a later step made with the switch off, and the switch on again the next step adds the entry alone, after which the skeleton call\'s pause takes the summary of its own range as the source decides', SHIPPED, (t) => {
  runShippedScenario(t, 'inject-off-state-seal', CHECKOUT, INJECT);
});

test('a verdict whose summary is owed and that has nothing to summarize, behind a carrier whose step was cancelled as it committed, holds the next step back by no summary request and no entry, and the step after it takes the summary the messages in between give and then the entry', SHIPPED, (t) => {
  runShippedScenario(t, 'inject-owed-empty-range', CHECKOUT, INJECT);
});

test('a stock compaction downstream that writes a new epoch after the HANDOFF leaves no entry, in the step or after it', SHIPPED, (t) => {
  runShippedScenario(t, 'inject-new-epoch', CHECKOUT, INJECT);
});

test('the entry pauses nothing and the skeleton call pauses as it does for the manual handoff: behind it no quote, seal or second summary is made', SHIPPED, (t) => {
  runShippedScenario(t, 'inject-pause', CHECKOUT, INJECT);
});

test('the built entry runs in a directory other than the package\'s and the model reads both shared formats from the directory the entry names with its own read tool, the entry adding no skill and no command', SHIPPED, (t) => {
  runShippedScenario(t, 'inject-resources', CHECKOUT, INJECT);
});

test('a HANDOFF is calibrated after its verdict and before its summary and entry: the ordinary request over the step\'s own claimed message, with the verdict, the calibration, the summary where the mode has one and the entry standing in the log in that order', SHIPPED, (t) => {
  runShippedScenario(t, 'inject-calibration-order', CHECKOUT, INJECT);
});

test('a handoff the log holds is calibrated at the next step when the verdict\'s step ended before it, with no second gate, and once: a calibration whose record stands is not asked again though the step ended behind it', SHIPPED, (t) => {
  runShippedScenario(t, 'inject-calibration-recovery', CHECKOUT, INJECT);
});

test('whatever the calibration comes to, an invalid reply, a request that fails or a reply that scores, the step goes on from it with the summary and the entry', SHIPPED, (t) => {
  runShippedScenario(t, 'inject-calibration-outcomes', CHECKOUT, INJECT);
});

test('the calibration restarts the interval of the ordinary one: a handoff is calibrated once, the entry on the surface leaves a newer reminder to no gate, and the ordinary calibration asks only once the interval has passed from the handoff\'s', SHIPPED, (t) => {
  runShippedScenario(t, 'inject-calibration-restarts-the-interval', CHECKOUT, INJECT);
});

test('under the mode the step that takes a recovered handoff\'s calibration is not asked again by the ordinary one although the interval ends at that very step', SHIPPED, (t) => {
  runShippedScenario(t, 'inject-calibration-inner-asks-once', CHECKOUT, INJECT);
});

test('a session read cold from the log as saved takes the calibration a verdict still owes before its summary and entry, and not the one whose record stands', SHIPPED, (t) => {
  runShippedScenario(t, 'inject-calibration-cold', CHECKOUT, INJECT);
});

test('the switch is read again once the calibration is back: turned off while its request is out the quote the gate triggered keeps its seal, a recovered handoff\'s step goes the path of one that began with the switch off and a session outside the mode adds no entry, and the switch on again the next step takes the summary and the entry with no second calibration', SHIPPED, (t) => {
  runShippedScenario(t, 'inject-calibration-switch-off', CHECKOUT, INJECT);
});
