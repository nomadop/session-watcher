// The readers of the recall judge over re-reads of pruned file lines and reloads of pruned skills: the monitor's settlement (`settlementRecallOf`) and the Source's recall facts (the lane of `createDshSourceDriver`, judged by `createRecallProjection`), each over a log whose first seal pruned lines of `a.js` and the skill `tidy`.
// The judge is the cases of `test/recall-judge.test.js` and the adapter that feeds it those of `test/dsh.recall-entries.test.js`; the logs here are hand-made to the shapes DSH writes (`test/helpers/dsh-events.js`).
import test from 'node:test';
import assert from 'node:assert/strict';

import { attributionReaderOf } from '../dsh/src/attribution-reader.js';
import { settlementRecallOf } from '../dsh/src/monitor-settlement-recall.js';
import { createDshSourceDriver } from '../lib/harness/dsh/source-driver.js';
import { prunedRecordOf } from '../lib/inner-seal/carrier-data.js';
import { modelPolicyFor } from '../lib/model-policy.js';
import { charsToTokens } from '../lib/token-estimate.js';
import {
  compactionPrune, prunedResult, readResult, skillResult, toolResult,
} from './helpers/dsh-events.js';
import { lookupOf, recordOf } from './helpers/attribution-records.js';
import { SESSION, opening, stepOf } from './helpers/dsh-settlement.js';
import { recallsOf, verdictsOf } from './helpers/recall-stated.js';

const A = '/repo/a.js';
// The seal's carrier: a.js has its first line carried and its second and third pruned, the skill `notes` is carried and `tidy` pruned.
const CARRIER = {
  changes: { paths: [{ path: A, write: [[1, 'alpha']] }], skills: [{ name: 'notes', text: 'body' }] },
  data: { pruned: prunedRecordOf({ files: [{ path: A, tier: 'S', lines: [[2, 'beta'], [3, 'gamma']] }], skills: [{ name: 'tidy' }] }) },
};
const readOf = (id, path = 'a.js') => ({ id, name: 'read', arguments: JSON.stringify({ file_path: path }) });
const skillOf = (id, name = 'tidy') => ({ id, name: 'skill', arguments: JSON.stringify({ name }) });
const otherOf = id => ({ id, name: 'grep', arguments: JSON.stringify({ pattern: 'x' }) });
const OTHER_TEXT = 'zzzzzzzzzzzzzzzzzzzzzzzz';
const PRUNED_LINES = [[2, 'beta'], [3, 'gamma']];

// One step whose calls are answered as DSH answers them: a read by the window `lines` of a.js, a skill load by its content, a call the guard blocked by its error, any other call by `OTHER_TEXT`. `records` are the Attribution Records of the calls that returned lines of a.js, by `toolUseId`: the reads the guard did not block.
function stepWith({ turn, step, calls, lines = PRUNED_LINES, blocked = [], usage }) {
  const answerOf = ({ id, name }) => {
    if (blocked.includes(id)) return toolResult({ turn, step, callId: id, text: 'Error: already in your context', isError: true });
    if (name === 'read') return readResult({ callId: id, turn, step, path: A, lines });
    if (name === 'skill') return skillResult({ callId: id, turn, step });
    return toolResult({ turn, step, callId: id, text: OTHER_TEXT });
  };
  const records = Object.fromEntries(calls.filter(({ id, name }) => name === 'read' && !blocked.includes(id)).map(({ id }) => [`${turn}:${step}:${id}`, recordOf({ read: [{ path: A, lines }] })]));
  return { ...stepOf({ turn, step, calls, blocked, answerOf, ...(usage === undefined ? {} : { usage }) }), records };
}

// What the settlement of `events` after the seal `sealed` makes of recall, where `post` is the request the seal's first call behind it is and `tailCalls` the steps after the seal, reading the Attribution Records `records` (by `toolUseId`) as the store answers them, or `recordOf` where one is given; with neither it reads none.
function settled(events, sealed, {
  post, tailCalls, records, recordOf: reader = records === undefined ? undefined : lookupOf(records), ...options
}) {
  const [start, call, carrier] = sealed.events;
  const attempt = { id: start.seq, carrier: { seq: carrier.seq }, call: { seq: call.seq }, quote: start.data.quote };
  return settlementRecallOf({
    events, log: new Map(events.map(event => [event.seq, event])), attempts: [attempt], postByAttempt: new Map(post === undefined ? [] : [[start.seq, post]]),
    tailCalls, sessionId: SESSION, isNoise: () => false, recordOf: reader, ...options,
  });
}

const weight = text => charsToTokens(text, modelPolicyFor('deepseek-v4-pro').ctp);
const textOf = event => event.data.message.content[0].text;
const USAGE = { input: 20, output: 5, cacheRead: 600, cacheWrite: 0 };

// ── The settlement ───────────────────────────────────────────────────────────

test('a request that only reads pruned lines of a file back is a pure recall step the settlement prices whole at the seal\'s ratio, with the file a read that names no event to place', () => {
  const log = opening({ carrier: CARRIER });
  const recall = stepWith({ turn: 2, step: 1, calls: [readOf('f')], lines: [[2, 'beta'], [1, 'alpha']] });

  const { recall: evidence, activity } = settled([...log.events, ...recall.events], log.sealed, { post: recall.request.seq, tailCalls: 1, records: recall.records });

  const { pruned, ...share } = activity;

  assert.deepEqual(evidence, { steps: [{ at: 2, seq: recall.request.seq, usage: USAGE, ratio: 2, post: log.sealed.start.seq }], cuts: [] });
  assert.deepEqual(share, { covered: true, judged: 1, pure: 1, targets: [] });
  assert.deepEqual(pruned.map(({ kind, path, lines }) => [kind, path, lines]), [['file', A, [2]]], 'the pruned line the window read back, the carried one beside it not');
});

test('the copy a file recall returns stays resident behind a later request until the pruner replaces it with its shorter text', () => {
  const log = opening({ carrier: CARRIER });
  const recall = stepWith({ turn: 2, step: 1, calls: [readOf('f')] });
  const work = stepOf({ turn: 2, step: 2, text: 'work' });
  const [original] = recall.answers;
  const prune = compactionPrune(original);
  const replacement = prunedResult(original, { text: 'abcdef' });
  const next = stepOf({ turn: 2, step: 3, text: 'more work' });

  const { recall: evidence } = settled([...log.events, ...recall.events, ...work.events, prune, replacement, ...next.events], log.sealed, { post: recall.request.seq, tailCalls: 3, records: recall.records });

  assert.deepEqual(evidence.steps, [
    { at: 2, seq: recall.request.seq, usage: USAGE, ratio: 2, post: log.sealed.start.seq },
    { at: 3, seq: work.request.seq, resident: weight(textOf(original)), fresh: weight(textOf(original)), ratio: 2 },
    { at: 4, seq: next.request.seq, resident: weight('abcdef'), fresh: 0, ratio: 2 },
  ]);
});

test('in a mixed request the copy of a file recall stays resident and the error a read block answers with, and the answer of a call that is no recall, do not', () => {
  const log = opening({ carrier: CARRIER });
  const mixed = stepWith({ turn: 2, step: 1, calls: [readOf('f'), readOf('b'), otherOf('o')], blocked: ['b'] });
  const work = stepOf({ turn: 2, step: 2, text: 'work' });
  const [recalled] = mixed.answers;

  const { recall: evidence, activity } = settled([...log.events, ...mixed.events, ...work.events], log.sealed, { post: mixed.request.seq, tailCalls: 2, records: mixed.records });

  assert.deepEqual(evidence, { steps: [{ at: 3, seq: work.request.seq, resident: weight(textOf(recalled)), fresh: weight(textOf(recalled)), ratio: 2 }], cuts: [] });
  assert.notEqual(weight(textOf(recalled)), weight(textOf(recalled) + OTHER_TEXT), 'the answer of the call that is none would have weighed');
  const { pruned, ...share } = activity;
  assert.deepEqual(share, { covered: true, judged: 2, pure: 0, targets: [] });
  assert.deepEqual(pruned.map(({ kind, path, lines, reads }) => [kind, path, lines, reads.map(read => read.seq)]), [['file', A, [2, 3], [mixed.request.seq]]], 'only the call that read lines draws, not the one the guard blocked');
});

test('a skill reload of a pruned skill is a pure recall step whose content stays resident behind it, and a skill the carrier wrote is an ordinary step', () => {
  const log = opening({ carrier: CARRIER });
  const reload = stepWith({ turn: 2, step: 1, calls: [skillOf('s')] });
  const work = stepOf({ turn: 2, step: 2, text: 'work' });
  const [content] = reload.answers;

  const { recall: evidence, activity } = settled([...log.events, ...reload.events, ...work.events], log.sealed, { post: reload.request.seq, tailCalls: 2, records: reload.records });

  assert.deepEqual(evidence.steps, [
    { at: 2, seq: reload.request.seq, usage: USAGE, ratio: 2, post: log.sealed.start.seq },
    { at: 3, seq: work.request.seq, resident: weight(textOf(content)), fresh: weight(textOf(content)), ratio: 2 },
  ]);
  const { pruned, ...share } = activity;
  assert.deepEqual(share, { covered: true, judged: 2, pure: 1, targets: [] });
  assert.deepEqual(pruned.map(({ kind, name, reads }) => [kind, name, reads.map(read => read.seq)]), [['skill', 'tidy', [reload.request.seq]]]);

  const carried = stepWith({ turn: 2, step: 1, calls: [skillOf('s', 'notes')] });
  const ordinary = settled([...log.events, ...carried.events], log.sealed, { post: carried.request.seq, tailCalls: 1, records: carried.records });
  assert.equal(ordinary.recall, undefined);
  assert.deepEqual(ordinary.activity, { covered: true, judged: 1, pure: 0, targets: [] });
});

test('a read of carried lines only is an ordinary step, and so is a read whose record the settlement cannot read, however it is lost: no record, a store that throws, one that holds a record of another version, no reader', () => {
  const log = opening({ carrier: CARRIER });
  const carried = stepWith({ turn: 2, step: 1, calls: [readOf('f')], lines: [[1, 'alpha']] });
  const onlyCarried = settled([...log.events, ...carried.events], log.sealed, { post: carried.request.seq, tailCalls: 1, records: carried.records });
  assert.equal(onlyCarried.recall, undefined);
  assert.deepEqual(onlyCarried.activity, { covered: true, judged: 1, pure: 0, targets: [] });

  const pruned = stepWith({ turn: 2, step: 1, calls: [readOf('f')] });
  const readerOf = recallAttribution => ({ recordOf: attributionReaderOf({ recallAttribution })(SESSION) });
  const stored = [...Object.values(pruned.records)][0];
  const lost = [
    ['no record', { records: {} }],
    ['a store that holds none', readerOf(() => null)],
    ['a store that throws', readerOf(() => { throw new Error('the store is closed'); })],
    ['a record of another version', readerOf(() => ({ ...stored, v: 2 }))],
    ['no reader', {}],
  ];
  const found = settled([...log.events, ...pruned.events], log.sealed, { post: pruned.request.seq, tailCalls: 1, ...readerOf(() => stored) });
  assert.notEqual(found.recall, undefined, 'the store that holds the record settles it');
  for (const [why, options] of lost) {
    const answer = settled([...log.events, ...pruned.events], log.sealed, { post: pruned.request.seq, tailCalls: 1, ...options });
    assert.equal(answer.recall, undefined, why);
    assert.deepEqual(answer.activity, { covered: true, judged: 1, pure: 0, targets: [] }, why);
  }
});

test('a call of any tool is a recall by its record: a `bash` that printed the pruned lines is a pure step whose copy stays resident and whose lines the activity draws, and one that sent lines of the file too is not', () => {
  const log = opening({ carrier: CARRIER });
  const shell = { id: 'b', name: 'bash', arguments: JSON.stringify({ command: 'sed -n 2,3p a.js' }) };
  const printed = stepOf({ turn: 2, step: 1, calls: [shell], answer: 'beta\ngamma' });
  const work = stepOf({ turn: 2, step: 2, text: 'work' });
  const records = { '2:1:b': recordOf({ read: [{ path: A, lines: PRUNED_LINES }] }) };
  const sent = { '2:1:b': recordOf({ read: [{ path: A, lines: PRUNED_LINES }], write: [{ path: A, lines: [[2, 'beta']] }] }) };
  const events = [...log.events, ...printed.events, ...work.events];

  const { recall: evidence, activity } = settled(events, log.sealed, { post: printed.request.seq, tailCalls: 2, records });
  const { pruned, ...share } = activity;

  assert.deepEqual(evidence.steps, [
    { at: 2, seq: printed.request.seq, usage: USAGE, ratio: 2, post: log.sealed.start.seq },
    { at: 3, seq: work.request.seq, resident: weight(textOf(printed.answers[0])), fresh: weight(textOf(printed.answers[0])), ratio: 2 },
  ]);
  assert.deepEqual(share, { covered: true, judged: 2, pure: 1, targets: [] });
  assert.deepEqual(pruned.map(({ kind, path, lines, reads }) => [kind, path, lines, reads.map(read => read.seq)]), [['file', A, [2, 3], [printed.request.seq]]]);
  assert.equal(settled(events, log.sealed, { post: printed.request.seq, tailCalls: 2, records: sent }).recall, undefined, 'a call that sent lines too');
});

// ── The Source ───────────────────────────────────────────────────────────────

const driverOf = () => createDshSourceDriver({ sessionId: SESSION, onDiagnostics: () => {} });
const cold = events => [driverOf().install(events)];
// What the log holds up to and including the event `event`, read as the cut installed whole: the entry of an event that makes no frame is owed to the next one.
const coldAt = (log, event) => cold(log.slice(0, log.indexOf(event) + 1));

test('a request that only re-reads pruned lines of a file, or reloads a pruned skill, is a pure request on its recall fact with the net bill an event read has', () => {
  const log = opening({ carrier: CARRIER });
  const file = stepWith({ turn: 2, step: 1, calls: [readOf('f')] });
  const skill = stepWith({ turn: 2, step: 2, calls: [skillOf('s')] });
  const frames = cold([...log.events, ...file.events, ...skill.events]);

  // The seal's recorded ratio is 2: 600 cached and 20 uncached tokens cost 600 + 2·20, and the call behind the seal paid its (2 − 1)·20 rebuild with the seal.
  assert.deepEqual(verdictsOf(frames, file.records), [[file.request.seq, 'pure'], [skill.request.seq, 'pure']]);
  assert.deepEqual(recallsOf(frames, file.records), [[file.request.seq, { net: 620 }], [skill.request.seq, { net: 640 }]]);
});

test('a request that is a file read or a skill load and no recall states no recall fact: a mixed one, carried lines only, a skill that is carried, a file read with no record or none that answers', () => {
  const log = opening({ carrier: CARRIER });
  const steps = [
    stepWith({ turn: 2, step: 1, calls: [readOf('a'), otherOf('o')] }),
    stepWith({ turn: 2, step: 2, calls: [readOf('b')], lines: [[1, 'alpha']] }),
    stepWith({ turn: 2, step: 3, calls: [skillOf('c', 'notes')] }),
    stepWith({ turn: 2, step: 4, calls: [readOf('d')] }),
  ];
  const events = [...log.events, ...steps.flatMap(step => step.events)];
  const records = Object.assign({}, ...steps.map(step => step.records));
  const [mixed, carried, skill, reread] = steps;

  // The fourth step reads pruned lines of a.js: with its record it is a recall, and with none its answer proves nothing.
  assert.deepEqual(verdictsOf(cold(events), records), [[mixed.request.seq, 'other'], [carried.request.seq, 'other'], [skill.request.seq, 'other'], [reread.request.seq, 'pure']]);
  assert.deepEqual(recallsOf(cold(events), records), [[reread.request.seq, { net: 640 }]]);
  for (const none of [{}, undefined]) {
    assert.deepEqual(verdictsOf(cold(events), none), steps.map(step => [step.request.seq, 'other']), 'with no record of any call');
    assert.deepEqual(recallsOf(cold(events), none), []);
  }
});

test('a file re-read waits as unknown until its answer proves its lines, and the Source built live states what the one built cold does at the end, the cut of the request and of its answer included', () => {
  const log = opening({ carrier: CARRIER });
  const recall = stepWith({ turn: 2, step: 1, calls: [readOf('f')] });
  const all = [...log.events, ...recall.events];
  const { records } = recall;
  const driver = driverOf();
  const seen = [driver.install(log.events)];
  driver.drain();
  for (const event of recall.events) {
    const frame = driver.feed(event);
    if (frame !== null) seen.push(frame);
  }
  const seq = recall.request.seq;
  const heldAt = event => [verdictsOf(coldAt(all, event), records), recallsOf(coldAt(all, event), records)];

  assert.deepEqual(heldAt(recall.request), [[[seq, 'unknown']], [[seq, { net: null }]]], 'the request, pruned lines standing');
  assert.deepEqual(heldAt(recall.dispatched[0]), [[[seq, 'unknown']], [[seq, { net: null }]]], 'dispatched');
  assert.deepEqual(heldAt(recall.answers[0]), [[[seq, 'pure']], [[seq, { net: 620 }]]], 'the answer proves the lines');
  assert.deepEqual(verdictsOf(seen, records), verdictsOf(cold(all), records));
  assert.deepEqual(recallsOf(seen, records), recallsOf(cold(all), records));
  assert.deepEqual(seen.filter(frame => frame.transition === 'rewind'), [], 'the answer replays nothing');
});

test('a file read whose lines no seal pruned waits as unknown at its request and is none by its answer, live as cold', () => {
  const log = opening({ carrier: { ...CARRIER, data: {} } });
  const recall = stepWith({ turn: 2, step: 1, calls: [readOf('f')] });
  const all = [...log.events, ...recall.events];
  const { records } = recall;
  const driver = driverOf();
  const seen = [driver.install(log.events)];
  driver.drain();
  for (const event of recall.events) {
    const frame = driver.feed(event);
    if (frame !== null) seen.push(frame);
  }

  assert.deepEqual(verdictsOf(coldAt(all, recall.request), records), [[recall.request.seq, 'unknown']], 'waiting at the request');
  assert.deepEqual(verdictsOf(coldAt(all, recall.answers[0]), records), [[recall.request.seq, 'other']], 'none by the answer');
  assert.deepEqual(verdictsOf(seen, records), [[recall.request.seq, 'other']]);
  assert.deepEqual(recallsOf(seen, records), []);
});
