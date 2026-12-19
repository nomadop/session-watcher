// The state recall through DSH's real entries: a call the state item table identifies as a read of one item of the state block, whose original answer shows the value the block of its Context Epoch shows, is a recall of the request it is in. The monitor's settlement (`currentSettlement`, which prices the evidence of `settlementRecallOf`) and the Source's recall facts (the lane of `createDshSourceDriver`, judged by `createRecallProjection`) read it; the judge's own cases are `test/recall-judge.test.js`, the table's readings `test/dsh.carrier-table.test.js`.
// The logs are hand-made to the shapes DSH writes (`test/helpers/dsh-events.js`); the carrier of the first seal shows the state block `BLOCK`.
import test from 'node:test';
import assert from 'node:assert/strict';

import { createDshSourceDriver } from '../lib/harness/dsh/source-driver.js';
import { modelPolicyFor } from '../lib/model-policy.js';
import { charsToTokens } from '../lib/token-estimate.js';
import {
  SESSION, accessOver, opening, pricedSeal, stepOf,
} from './helpers/dsh-settlement.js';
import { verdictsOf } from './helpers/recall-stated.js';

const GIT_COMMAND = 'git status --short --branch && git log -1 --oneline';
const GIT_OUTPUT = '## main...origin/main\n M a.js\nabc1234 subject\n';
const blockOf = items => ({ asOfSeq: 9, items });
const BLOCK = blockOf({
  workingDirectory: { value: '/repo/app' },
  subagents: { value: [{ id: 'agent-1', label: 'review the parser' }] },
  jobs: { value: [{ id: 'bash-1a2b', label: 'npm run watch' }] },
  git: { value: '## main...origin/main\n M a.js\nabc1234 subject' },
});
// The call each item has and the answers of it: the block's own, and one that differs from it.
const ITEMS = {
  workingDirectory: { call: { name: 'working_directory', arguments: '{}' }, equal: '/repo/app', differs: '/repo/elsewhere' },
  subagents: { call: { name: 'list_agents', arguments: '{}' }, equal: 'agent-1 [running] — review the parser', differs: 'agent-1 [running] — review the lexer' },
  jobs: { call: { name: 'job_list', arguments: '{}' }, equal: 'bash-1a2b [bash] running — npm run watch', differs: 'bash-1a2b [bash] running — npm run watch\nbash-3c4d [bash] completed — npm test' },
  git: { call: { name: 'bash', arguments: JSON.stringify({ command: GIT_COMMAND }) }, equal: GIT_OUTPUT, differs: `${GIT_OUTPUT}[exit code: 1]` },
};

const driverOf = () => createDshSourceDriver({ sessionId: SESSION, onDiagnostics: () => {} });
const cold = events => [driverOf().install(events)];
const coldAt = (log, event) => cold(log.slice(0, log.indexOf(event) + 1));
const stateStep = (key, answer, { turn = 2, step = 1 } = {}) => stepOf({ turn, step, calls: [{ id: 'c', ...ITEMS[key].call }], answer });
const openingWith = block => opening({ carrier: { changes: { state: block } } });

test('S6 S7 an original answer that shows the value the block shows of the item is a recall of its request, for each item, and an answer that differs from it, or that a marker of the shell says did not run through, is none', () => {
  const log = openingWith(BLOCK);
  for (const [key, { equal, differs }] of Object.entries(ITEMS)) {
    const same = stateStep(key, equal);
    const other = stateStep(key, differs);
    assert.deepEqual(verdictsOf(cold([...log.events, ...same.events])), [[same.request.seq, 'pure']], `${key}: the same`);
    assert.deepEqual(verdictsOf(cold([...log.events, ...other.events])), [[other.request.seq, 'other']], `${key}: not the same`);
  }
});

test('S11 a state call waits unknown for its original answer, and the Source built live states what the one built cold does at the end, the cut of the request and of its answer included', () => {
  const log = openingWith(BLOCK);
  const step = stateStep('workingDirectory', ITEMS.workingDirectory.equal);
  const all = [...log.events, ...step.events];
  const driver = driverOf();
  const seen = [driver.install(log.events)];
  driver.drain();
  for (const event of step.events) {
    const frame = driver.feed(event);
    if (frame !== null) seen.push(frame);
  }
  const { seq } = step.request;

  assert.deepEqual(verdictsOf(coldAt(all, step.request)), [[seq, 'unknown']], 'the request');
  assert.deepEqual(verdictsOf(coldAt(all, step.dispatched[0])), [[seq, 'unknown']], 'dispatched');
  assert.deepEqual(verdictsOf(coldAt(all, step.answers[0])), [[seq, 'pure']], 'the answer shows the block\'s value');
  assert.deepEqual(verdictsOf(seen), verdictsOf(cold(all)));
});

test('S9 the block a request is compared with is the latest carrier\'s: an answer that equals what the second seal\'s block shows is a recall, and one that equals what the first seal\'s block showed is none', () => {
  const log = openingWith(blockOf({ workingDirectory: { value: '/repo/app' } }));
  const work = stepOf({ turn: 2, step: 1, text: 'work' });
  const second = pricedSeal([work.request], 1, { carrier: { changes: { state: blockOf({ workingDirectory: { value: '/repo/next' } }) } } });
  const current = stateStep('workingDirectory', '/repo/next', { turn: 3 });
  const earlier = stateStep('workingDirectory', '/repo/app', { turn: 3 });
  const base = [...log.events, ...work.events, ...second.events];

  assert.deepEqual(verdictsOf(cold([...base, ...current.events])).at(-1), [current.request.seq, 'pure']);
  assert.deepEqual(verdictsOf(cold([...base, ...earlier.events])).at(-1), [earlier.request.seq, 'other']);
});

const weight = text => charsToTokens(text, modelPolicyFor('deepseek-v4-pro').ctp);

test('S1 the settlement the host reads prices a request of state reads as a recall like any other: its whole price net of the rebuild its seal counted, its answer a copy that stays resident, no target and no pruned row, and the same request with an answer that differs from the block is an ordinary step', async () => {
  const log = openingWith(BLOCK);
  const recall = stateStep('workingDirectory', ITEMS.workingDirectory.equal);
  const work = stepOf({ turn: 2, step: 2, text: 'work' });
  const copy = weight(ITEMS.workingDirectory.equal);

  const { activity, report } = await accessOver([...log.events, ...recall.events, ...work.events]).currentSettlement(SESSION);

  assert.deepEqual(activity, { covered: true, judged: 2, pure: 1, targets: [] });
  assert.deepEqual(report.recall, { requests: 640, overlap: 20, writes: copy, withdrawn: 410, residence: copy, cutCredit: 0, partial: false });

  const other = stateStep('workingDirectory', ITEMS.workingDirectory.differs);
  const ordinary = await accessOver([...log.events, ...other.events]).currentSettlement(SESSION);
  assert.deepEqual(ordinary.activity, { covered: true, judged: 1, pure: 0, targets: [] });
  assert.equal(ordinary.report.recall, null);
});
