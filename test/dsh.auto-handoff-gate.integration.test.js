// The auto handoff switch and the wallet reminder's semantic gate through the shipped host entry of the checkout `SW_DSH_CHECKOUT` names, over the real DSH loop: the built entry is loaded through a temporary profile's runtime resolution in a fresh process (`test/helpers/dsh-shipped-entry.js`). Without the checkout the case skips.
import test from 'node:test';

import { runShippedScenario, shippedEntrySkip } from './helpers/dsh-shipped-entry.js';

const CHECKOUT = process.env.SW_DSH_CHECKOUT;
const SHIPPED = { skip: shippedEntrySkip(CHECKOUT), timeout: 180_000 };
const GATE = { child: 'dsh-auto-handoff-gate-child.js', timeout: 180_000 };

test('the auto handoff switch decides the calibration\'s effective value: on, the calibration asks at its interval and both scoring tools refuse whether the calibration was saved off or on, and off again the saved value stands and is not rewritten', SHIPPED, (t) => {
  runShippedScenario(t, 'switch-drives-calibration', CHECKOUT, GATE);
});

test('a pending wallet reminder is judged once by the gate: none while the switch is off, one request at the first pre-step once it is on, with the tail its lamp zone chooses and whatever the backlog, and the same reminder is not judged again while a new one is', SHIPPED, (t) => {
  runShippedScenario(t, 'gate-judges-each-reminder', CHECKOUT, GATE);
});

test('the gate\'s request carries the user messages its step has taken from the queue and not yet put on the surface, after the history and before the tail, in the order taken and once each, and the step\'s own request then carries the same messages', SHIPPED, (t) => {
  runShippedScenario(t, 'gate-carries-the-claimed-inputs', CHECKOUT, GATE);
});

test('a gate whose stream ends in a transient transport failure is asked again over the same request and the turn goes on with the verdict, each request an attempt of its own', SHIPPED, (t) => {
  runShippedScenario(t, 'gate-transport-retried', CHECKOUT, GATE);
});

test('a gate that fails ends the host turn with its error before the step\'s request: a stream that throws, a reply that is no decision and a verdict the log refuses each leave the step not entered, the input it took off the surface and the reminder pending, and the next user message asks over the same reminder', SHIPPED, (t) => {
  runShippedScenario(t, 'gate-failures', CHECKOUT, GATE);
});

test('Stop cancels a gate over an unadmitted user message: even a valid reply records no verdict, and the next user message judges the same reminder', SHIPPED, (t) => {
  runShippedScenario(t, 'gate-cancelled', CHECKOUT, GATE);
});

test('Stop during a gate over committed history lets the verdict settle before turn/end, but never starts the handoff', SHIPPED, (t) => {
  runShippedScenario(t, 'gate-stop-over-history', CHECKOUT, GATE);
});

test('the monitor reads each gate call back from the records of the log, its verdict or the reason it failed, live and cold alike, and a gate whose start record cannot be written still writes the verdict that consumes the reminder', SHIPPED, (t) => {
  runShippedScenario(t, 'gate-monitor-rows', CHECKOUT, GATE);
});

test('a reminder belongs to the epoch its own sample states: one recorded after the boundary for the epoch that ended is not asked about while the open epoch\'s reminder is, and a session read cold from the log as saved holds the same pending state', SHIPPED, (t) => {
  runShippedScenario(t, 'gate-epoch-and-cold', CHECKOUT, GATE);
});

test('under the inner mode the gate asks at the step whose quote seals, before the summary: a CONTINUE leaves the seal, a HANDOFF summarizes and seals nothing while the switch stands, a switch turned off meanwhile leaves the quote\'s seal, a cancel that comes with the verdict ends the turn before any summary and leaves the verdict, a failing gate ends the turn before any summary, and a paused skeleton\'s summary asks nothing', SHIPPED, (t) => {
  runShippedScenario(t, 'gate-inner', CHECKOUT, GATE);
});

test('the pending reminder is the log\'s alone: with the monitor\'s projection refused at registration the gate still judges each reminder the session wrote, once, and writes the verdict that consumes it while the monitor answers unavailable', SHIPPED, (t) => {
  runShippedScenario(t, 'gate-without-monitor', CHECKOUT, GATE);
});

test('a verdict consumes a reminder only as a record of the gate that names a reminder of the open epoch: a call of another purpose carrying the member, a gate record naming no reminder and one with no decision leave it pending until the gate\'s own verdict', SHIPPED, (t) => {
  runShippedScenario(t, 'gate-verdict-validity', CHECKOUT, GATE);
});

test('a wallet reminder whose append the log refuses is tried again at each pre-step, ahead of the gate: a refused retry leaves the step to go on, and the one the log takes is judged by the gate and stands once', SHIPPED, (t) => {
  runShippedScenario(t, 'reminder-record-retried', CHECKOUT, GATE);
});

test('a wallet reminder the log took at the first append is not appended again by a later pre-step', SHIPPED, (t) => {
  runShippedScenario(t, 'reminder-record-not-repeated', CHECKOUT, GATE);
});
