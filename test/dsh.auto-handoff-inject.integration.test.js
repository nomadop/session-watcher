// The auto handoff's entry through the shipped host entry of the checkout `SW_DSH_CHECKOUT` names, over the real DSH loop: the built entry is loaded through a temporary profile's runtime resolution in a fresh process (`test/helpers/dsh-shipped-entry.js`). Without the checkout the case skips.
import test from 'node:test';

import { runShippedScenario, shippedEntrySkip } from './helpers/dsh-shipped-entry.js';

const CHECKOUT = process.env.SW_DSH_CHECKOUT;
const SHIPPED = { skip: shippedEntrySkip(CHECKOUT), timeout: 240_000 };
const INJECT = { child: 'dsh-auto-handoff-inject-child.js', timeout: 240_000 };

test('a HANDOFF the gate decides leaves the plugin\'s private entry in the same step\'s request after the user\'s own message, with nothing summarized or sealed under the inner mode and outside it', SHIPPED, (t) => {
  runShippedScenario(t, 'inject-same-step', CHECKOUT, INJECT);
});

test('under the inner mode a recorded HANDOFF whose step did not enter has the entry added alone at the next step, with no second gate, no summary and no quote', SHIPPED, (t) => {
  runShippedScenario(t, 'inject-resume-inner', CHECKOUT, INJECT);
});

test('outside the inner mode a HANDOFF whose step did not enter has the entry added alone at the next step, and an entry on the surface is not added again and leaves a newer reminder to no gate', SHIPPED, (t) => {
  runShippedScenario(t, 'inject-resume-plain', CHECKOUT, INJECT);
});

test('the skeleton an auto handoff pulls is the conversation before its entry with the turn the entry came into the middle of included in the last note slot, a submission in a later host turn is validated against the same bound, and a session with no entry is captured up to the call that pulls the skeleton, the turn that asks inside the last note slot', SHIPPED, (t) => {
  runShippedScenario(t, 'inject-capture', CHECKOUT, INJECT);
});

test('the switch is read again once the gate\'s verdict is back: turned off while the gate\'s request is out the quote\'s seal is made as it was and the verdict stands, and on again the next step adds the entry alone', SHIPPED, (t) => {
  runShippedScenario(t, 'inject-switch-windows', CHECKOUT, INJECT);
});

test('a stock compaction downstream that writes a new epoch after the HANDOFF leaves no entry, in the step or after it', SHIPPED, (t) => {
  runShippedScenario(t, 'inject-new-epoch', CHECKOUT, INJECT);
});

test('the built entry runs in a directory other than the package\'s and the model reads both shared formats from the directory the entry names with its own read tool, the entry adding no skill and no command', SHIPPED, (t) => {
  runShippedScenario(t, 'inject-resources', CHECKOUT, INJECT);
});

test('a handoff begun by hand pauses outside the inner mode with the switch on: a reminder after its skeleton and one after its ready preparation are asked nothing, and that ready handoff is not continued', SHIPPED, (t) => {
  runShippedScenario(t, 'pause-manual', CHECKOUT, INJECT);
});

test('a skeleton call that fails is no pause: under the inner mode nothing is summarized for it and a reminder after it is asked at the step whose quote triggers', SHIPPED, (t) => {
  runShippedScenario(t, 'pause-skeleton-failed', CHECKOUT, INJECT);
});

test('under the inner mode the HANDOFF step seals nothing and asks no summary, its entry entering with it, and the pre-step behind the skeleton call takes the pause\'s one summary and no other', SHIPPED, (t) => {
  runShippedScenario(t, 'pause-inner-handoff', CHECKOUT, INJECT);
});

test('a model that goes on without the skeleton leaves the entry to the seals: the next quote seals, the entry leaves the surface with the range and a newer reminder is asked about again', SHIPPED, (t) => {
  runShippedScenario(t, 'pause-entry-sealed', CHECKOUT, INJECT);
});

test('a session read cold from its saved log holds the phase it held live, judged, entered, paused or ready, and its next step acts on it with no gate', SHIPPED, (t) => {
  runShippedScenario(t, 'pause-cold', CHECKOUT, INJECT);
});

test('a host with no working directory service adds no entry to a judged HANDOFF its cold-read log holds, where a host with the service adds it at the next step', SHIPPED, (t) => {
  runShippedScenario(t, 'pause-cold-no-directory', CHECKOUT, INJECT);
});

test('under the inner mode the calibration comes once at the HANDOFF step, where its clock is exactly due and its start record names the clock, and once at the step behind the skeleton, where it names the pause', SHIPPED, (t) => {
  runShippedScenario(t, 'pause-calibration', CHECKOUT, INJECT);
});
