// The auto handoff's continuation through the shipped host entry of the checkout `SW_DSH_CHECKOUT` names, over the real DSH loop: the built entry is loaded through a temporary profile's runtime resolution in a fresh process (`test/helpers/dsh-shipped-entry.js`). Without the checkout the case skips.
import test from 'node:test';

import { runShippedScenario, shippedEntrySkip } from './helpers/dsh-shipped-entry.js';

const CHECKOUT = process.env.SW_DSH_CHECKOUT;
const SHIPPED = { skip: shippedEntrySkip(CHECKOUT), timeout: 240_000 };
const CONTINUE = { child: 'dsh-auto-handoff-continue-child.js', timeout: 240_000 };

test('the handoff the model prepared behind the entry is loaded at the stop point of the turn that prepared it, after the model\'s own reply to the ready result on the old surface, replaces the old surface behind the system head and is admitted by the turn\'s next step, and the model works on from the tail message in the same turn with no wait for the user', SHIPPED, (t) => {
  runShippedScenario(t, 'continue-main', CHECKOUT, CONTINUE);
});

test('a load that began and did not come to its end, by a failure, a cancel or the switch turned off while it reads, writes no clear, queues no payload and records no delivery, the ready handoff stands on the old surface and the next message, admitted there once as the host admits any, has its stop point continue it', SHIPPED, (t) => {
  runShippedScenario(t, 'continue-load-faults', CHECKOUT, CONTINUE);
});

test('the delivery is recorded ahead of the clear, once the files are read: one the store cannot record ends the stop point with the token and its reason and leaves the surface and the store as they were, and the next message continues the handoff; a clear refused before its checkpoint leaves the delivery recorded and the surface as it was, with the readiness closed so that nothing loads or clears again and no tool is refused', SHIPPED, (t) => {
  runShippedScenario(t, 'continue-commit-faults', CHECKOUT, CONTINUE);
});

test('only an owned entry\'s ready handoff is continued: a preparation with no entry, one that failed and a switch that is off at the stop point continue nothing, the user\'s request to continue has the model prepare again and that ready handoff continues, and an input the host took while the preparation\'s step ran is admitted once on the old surface with the continuation waiting for that step\'s stop point and no gate asked', SHIPPED, (t) => {
  runShippedScenario(t, 'continue-gates', CHECKOUT, CONTINUE);
});

test('the continuation opens a new Context Epoch the measurement and the capture read: the segment advances, the work the tail message started with no user input is the skeleton\'s last turn with its note slot, and the real log of the clear is accepted by the V4 reader from JSONL and refused once its automatic compaction names no turn', SHIPPED, (t) => {
  runShippedScenario(t, 'continue-capture', CHECKOUT, CONTINUE);
});

test('a clear committed with its payload refused by the log leaves the checkpoint with the token, the steps after it load and clear nothing again and `/sw-load` by that token in a new session of the workspace loads it by hand, the original session left as it was', SHIPPED, (t) => {
  runShippedScenario(t, 'continue-payload-gap', CHECKOUT, CONTINUE);
});

test('a new Context Epoch the stock compaction wrote behind the ready handoff ends it: nothing is loaded at the stop point behind it or after it', SHIPPED, (t) => {
  runShippedScenario(t, 'continue-new-epoch', CHECKOUT, CONTINUE);
});

test('under the inner mode the ready handoff is continued as well: the gate and the entry are the step the quote hands off in, the pause behind its skeleton call takes the one summary, and the turn that prepared it goes on with the new epoch and its tail, with nothing sealed', SHIPPED, (t) => {
  runShippedScenario(t, 'continue-inner', CHECKOUT, CONTINUE);
});

test('under the inner mode a model that takes a step of other work before the skeleton has the entry taken off the surface by the seal, and the handoff it then prepares is loaded and cleared at the stop point of its turn once, the work going on from the tail message', SHIPPED, (t) => {
  runShippedScenario(t, 'continue-sealed-entry', CHECKOUT, CONTINUE);
});

test('a local subagent continues its own ready handoff the same way: the clear and the payload land in its log and its parent\'s log is as it was', SHIPPED, (t) => {
  runShippedScenario(t, 'continue-subagent', CHECKOUT, CONTINUE);
});

test('a host with no working directory service cannot continue a handoff, so the automatic handoff is off for it whatever the switch says: no gate is asked, no entry is added and nothing is prepared, delivered, loaded or cleared', SHIPPED, (t) => {
  runShippedScenario(t, 'continue-no-directory', CHECKOUT, CONTINUE);
});

test('a session whose log holds a ready handoff nothing has delivered stays as it is under a host with no working directory service, no tool refused and no stop point delivering or clearing, while a session owed a reminder is asked for no gate and the calibration still asks at its interval', SHIPPED, (t) => {
  runShippedScenario(t, 'continue-no-directory-ready', CHECKOUT, CONTINUE);
});

test('from the ready result to its load every tool but prepare_handoff is refused with the settled reason in the call\'s error result, prepare_handoff with the token goes through and the handoff stays ready, the tools of the work after the load run, and with the switch off at the stop point the ready handoff stays and refuses nothing', SHIPPED, (t) => {
  runShippedScenario(t, 'continue-prepared-gate', CHECKOUT, CONTINUE);
});

test('a session forked from a log holding a ready handoff the parent had not continued continues nothing of the parent\'s: no delivery, load or clear at its first message, and the handoff the fork prepares itself is continued with its own token', SHIPPED, (t) => {
  runShippedScenario(t, 'continue-fork', CHECKOUT, CONTINUE);
});

test('the first request of the continued segment holds the workspace rules as the file stands then and the skill catalog, committed after the new checkpoint and ahead of that request\'s header, in the turn that prepared the handoff, after the one request that carried the ready result to the model on the old surface', SHIPPED, (t) => {
  runShippedScenario(t, 'continue-native-rules', CHECKOUT, CONTINUE);
});

test('under the inner mode the continued segment\'s first request holds the same native rules and catalog, behind the checkpoint and the payload, in the one turn', SHIPPED, (t) => {
  runShippedScenario(t, 'continue-native-rules-inner', CHECKOUT, CONTINUE);
});
