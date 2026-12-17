// The list reading of a seal's pruned lines (`dsh/src/inner-monitor-read.js`): how many file lines a seal's carrier pruned, and how many of them a later call of any tool returned in the same Context Epoch.
// What a call returned is its Attribution Record, which the projection reads from the store one event after the call's answer (`awaiting`), ahead of that event's own fold, so the reading is the one of the table and the seals the answer arrived at. The store is a reader this file stands in for, an object of records by `toolUseId` it fills as the case wants; a log is built to the shapes DSH writes (`test/helpers/dsh-events.js`).
import test from 'node:test';
import assert from 'node:assert/strict';

import { createMonitorAccess, innerMonitorProjection, rowsOf } from '../dsh/src/inner-monitor-read.js';
import { prunedRecordOf } from '../lib/inner-seal/carrier-data.js';
import { callIdOf } from '../lib/harness/dsh/transcript-observation.js';
import { assistantMessage, header, innerSealCarrier, stepEnd, toolCall, turnStart, userMessage } from './helpers/dsh-events.js';
import { recordOf, unprinted } from './helpers/attribution-records.js';
import {
  PRUNED_CARRIER, PRUNED_FILE, PRUNED_LINES, REPO, SESSION, clear, kit, opening, pricedSeal, prunedCarrier, stepOf,
} from './helpers/dsh-settlement.js';

const HEADER = header({ id: SESSION, cwd: REPO });

// The call of the opening step every log below starts with, whose answer the store holds no record of and no case asks about.
const OPENING_CALL = callIdOf(1, 1, 'file');

// A projection whose reader of the attribution store answers from `held`, the records by `toolUseId` the case fills as it likes, and keeps each `[sessionId, toolUseId]` it was asked for, the opening call's apart.
function viewOf(held = {}, { reader } = {}) {
  const asked = [];
  const attributionOf = reader ?? (sessionId => (toolUseId) => {
    if (toolUseId !== OPENING_CALL) asked.push([sessionId, toolUseId]);
    return held[toolUseId] ?? null;
  });
  return { held, asked, definition: innerMonitorProjection(kit, { attributionOf }) };
}

// The state `events` fold to under `definition`, started from the header of the session as the registry's read and `readStored` do.
const foldOver = (definition, events, head = HEADER) => events.reduce((state, event) => definition.apply(state, event), definition.init(head));

let stepNumber = 0;
// The lines `pairs` of `PRUNED_FILE`, as a call's record returns them.
const of = (...pairs) => [{ path: PRUNED_FILE, lines: pairs }];

// A step of a later turn whose one call, of the tool `name` (a shell one unless said), is answered with plain text, and the Attribution Record of that call, which `files` (`{ path, lines }`) give: what the call returned. `records` is what the store holds of the step by `toolUseId`, none where `record` is null.
function printing(files, { name = 'bash', call = { command: 'cat a.js' }, record = recordOf({ read: files }), ...rest } = {}) {
  stepNumber += 1;
  const id = `call-${stepNumber}`;
  const step = stepOf({ turn: 2, step: stepNumber, calls: [{ id, name, arguments: JSON.stringify(call) }], answer: 'printed', ...rest });
  const toolUseId = callIdOf(2, stepNumber, id);
  return { ...step, id, toolUseId, records: record === null ? {} : { [toolUseId]: record } };
}

// A step whose calls, one for each of `filesPerCall`, are answered one after another, each with the Attribution Record of the files it returned.
function batching(...filesPerCall) {
  stepNumber += 1;
  const calls = filesPerCall.map((files, at) => ({ id: `batch-${stepNumber}-${at}`, name: 'bash', arguments: JSON.stringify({ command: 'cat a.js' }) }));
  const step = stepOf({ turn: 2, step: stepNumber, calls, answer: 'printed' });
  const toolUseIds = calls.map(({ id }) => callIdOf(2, stepNumber, id));
  return { ...step, toolUseIds, records: Object.fromEntries(toolUseIds.map((toolUseId, at) => [toolUseId, recordOf({ read: filesPerCall[at] })])) };
}

// The step with its answer replaced by `answer`.
const answeredBy = (step, answer) => ({ ...step, events: step.events.map(event => (event === step.answers[0] ? answer : event)) });
// The events of a step up to its answer, the next event being the one after.
const through = step => step.events.slice(0, step.events.indexOf(step.answers.at(-1)) + 1);

const OPENED = opening({ carrier: PRUNED_CARRIER });
const sealed = [...OPENED.events];

const eventsOf = parts => parts.flatMap(part => (Array.isArray(part) ? part : part.events));
const recordsOf = parts => Object.assign({}, ...parts.map(part => (Array.isArray(part) ? {} : part.records)));
// What each seal row of the list shows of its pruned lines after the seal and `parts` (steps, or lists of events), over a store that holds the records of the steps.
const prunedAfter = (...parts) => {
  const { definition } = viewOf(recordsOf(parts));
  return rowsOf(foldOver(definition, [...sealed, ...eventsOf(parts)]), [], kit).map(row => row.pruned);
};

// ── What a seal pruned and what was read back ────────────────────────────────

test('a seal whose carrier pruned file lines lists how many it pruned and none read back before a read', () => {
  assert.deepEqual(prunedAfter(), [{ rows: 2, read: 0 }]);
});

test('a later call of any tool counts the rows its record returns that are pruned, and a row once only however often it is returned', () => {
  for (const name of ['bash', 'read', 'grep', 'sw_event_read']) {
    assert.deepEqual(prunedAfter(printing(of([2, 'beta']), { name })), [{ rows: 2, read: 1 }], name);
  }
  assert.deepEqual(prunedAfter(printing(of([2, 'beta'])), printing(of([2, 'beta']))), [{ rows: 2, read: 1 }], 'the same row again');
  assert.deepEqual(prunedAfter(printing(of([2, 'beta'])), printing(of([2, 'beta'], [3, 'gamma']))), [{ rows: 2, read: 2 }], 'a record that adds one');
});

test('a row is matched by the text of its line, whatever its number or its trailing space, and not by its number', () => {
  assert.deepEqual(prunedAfter(printing(of([40, 'beta   ']))), [{ rows: 2, read: 1 }], 'another number, the same text');
  assert.deepEqual(prunedAfter(printing(of([2, 'other'], [3, 'else']))), [{ rows: 2, read: 0 }], 'the pruned numbers, other texts');
});

test('a call counts as many rows of one text as its record returns at distinct file lines, never more than the seal pruned, and across calls the most one of them returned', () => {
  const duplicated = prunedCarrier({ files: [{ path: PRUNED_FILE, tier: 'S', lines: [[2, 'dup'], [3, 'dup'], [4, 'dup'], [5, 'other']] }] });
  const log = opening({ carrier: duplicated }).events;
  const afterCalls = (...records) => {
    const steps = records.map(pairs => printing(of(...pairs)));
    const { definition } = viewOf(recordsOf(steps));
    return rowsOf(foldOver(definition, [...log, ...eventsOf(steps)]), [], kit)[0].pruned;
  };

  assert.deepEqual(afterCalls([[2, 'dup']]), { rows: 4, read: 1 }, 'one of three rows of a text');
  assert.deepEqual(afterCalls([[2, 'dup'], [3, 'dup']]), { rows: 4, read: 2 }, 'two lines of one call at two file lines are two rows');
  assert.deepEqual(afterCalls([[2, 'dup'], [3, 'dup']], [[3, 'dup'], [4, 'dup']]), { rows: 4, read: 2 }, 'a later call that returns as many again adds nothing');
  assert.deepEqual(afterCalls([[2, 'dup'], [3, 'dup']], [[2, 'dup'], [3, 'dup'], [4, 'dup']]), { rows: 4, read: 3 }, 'a later call that returns more adds the excess');
  assert.deepEqual(afterCalls([[2, 'dup'], [3, 'dup'], [4, 'dup'], [8, 'dup']]), { rows: 4, read: 3 }, 'a call that returns more rows of the text than the seal pruned counts the pruned');
  assert.deepEqual(afterCalls([[2, 'dup'], [5, 'other']]), { rows: 4, read: 2 });
});

test('a call whose record names two files one seal pruned counts the rows of both toward that seal', () => {
  const other = `${REPO}/b.js`;
  const both = prunedCarrier({ files: [{ path: PRUNED_FILE, tier: 'S', lines: PRUNED_LINES }, { path: other, tier: 'S', lines: [[1, 'x'], [2, 'y'], [3, 'z']] }] });
  const read = printing([{ path: PRUNED_FILE, lines: [[2, 'beta']] }, { path: other, lines: [[1, 'x'], [2, 'y']] }]);
  const { definition } = viewOf(read.records);

  assert.deepEqual(rowsOf(foldOver(definition, [...opening({ carrier: both }).events, ...read.events]), [], kit)[0].pruned, { rows: 5, read: 3 });
});

test('a resource the seal did not prune is read back by no text it shares with one that was', () => {
  assert.deepEqual(prunedAfter(printing([{ path: `${REPO}/b.js`, lines: [[2, 'beta'], [3, 'gamma']] }])), [{ rows: 2, read: 0 }]);
});

test('a record that also holds a line no carrier named counts the rows it does hold', () => {
  assert.deepEqual(prunedAfter(printing(of([2, 'beta'], [9, 'never named']))), [{ rows: 2, read: 1 }]);
});

test('the resource a row is read back of is the key the record names, not the path the call names', () => {
  const named = { command: 'cat ./nowhere/../a.js' };

  assert.deepEqual(prunedAfter(printing(of([2, 'beta']), { call: named })), [{ rows: 2, read: 1 }], 'the call names the file by a path the record does not repeat');
  assert.deepEqual(prunedAfter(printing([{ path: `${REPO}/b.js`, lines: [[2, 'beta']] }], { name: 'read', call: { file_path: PRUNED_FILE } })), [{ rows: 2, read: 0 }], 'the call names the pruned file and its record another');
});

test('a line the record gives no fingerprint hits nothing, and the other lines of the record are counted all the same', () => {
  assert.deepEqual(prunedAfter(printing(of([2, 'beta'], unprinted('gamma')))), [{ rows: 2, read: 1 }]);
  assert.deepEqual(prunedAfter(printing(of(unprinted('beta')))), [{ rows: 2, read: 0 }]);
});

// ── What a call does not count ───────────────────────────────────────────────

test('an answer the host marked as an error, a replacement of an answer, one that is no append, a call with no record, an empty record and a record that only wrote read nothing back, where the same call answered as it was does', () => {
  const pairs = of([2, 'beta'], [3, 'gamma']);
  const original = printing(pairs);
  const [answer] = original.answers;
  const errors = [
    ['an error answer', printing(pairs, { isError: true })],
    ['an answer that carries an error', printing(pairs, { error: { name: 'FsError', code: 'FS_NOT_FOUND' } })],
    ['a replacement', answeredBy(original, { ...answer, surfaceOp: { op: 'replace', startSeq: answer.seq, endSeq: answer.seq } })],
    ['an answer that is no append', answeredBy(original, { ...answer, surfaceOp: undefined })],
    ['no record', printing(pairs, { record: null })],
    ['an empty record', printing(pairs, { record: recordOf() })],
    ['a record that only wrote', printing(pairs, { record: recordOf({ write: pairs }) })],
  ];

  for (const [why, step] of errors) assert.deepEqual(prunedAfter(step), [{ rows: 2, read: 0 }], why);
  assert.deepEqual(prunedAfter(original), [{ rows: 2, read: 2 }]);
});

// ── Which seal a row is read back of ─────────────────────────────────────────

// A second seal over `range`, which pruned the text lines of `PRUNED_FILE` (`lines`) and wrote what `write` gives.
const reseal = (range, { lines = [], write = [], tier = 'S' } = {}) => pricedSeal(range, 1, {
  carrier: prunedCarrier({ files: lines.length === 0 ? [] : [{ path: PRUNED_FILE, tier, lines }], write }),
}).events;

test('a row read back after a later seal pruned it again is the later seal\'s, and the earlier seal\'s reading stops where it was', () => {
  const first = printing(of([2, 'beta']));
  const second = reseal([first.request], { lines: [[2, 'beta'], [3, 'gamma']], write: [] });
  const again = printing(of([2, 'beta']));

  assert.deepEqual(prunedAfter(first, second), [{ rows: 2, read: 1 }, { rows: 2, read: 0 }], 'a text the later seal pruned counts afresh');
  assert.deepEqual(prunedAfter(first, second, again), [{ rows: 2, read: 1 }, { rows: 2, read: 1 }]);
});

test('a line a later carrier wrote back has no seal, so a read of it that follows reads nothing back, and the carrier prunes nothing to list', () => {
  const back = reseal([OPENED.head.request], { write: [[2, 'beta']] });

  assert.deepEqual(prunedAfter(back, printing(of([2, 'beta']))), [{ rows: 2, read: 0 }, null], 'beta was written back');
  assert.deepEqual(prunedAfter(back, printing(of([3, 'gamma']))), [{ rows: 2, read: 1 }, null], 'gamma still pruned');
});

test('a carrier that no attempt of the monitor names still changes the table, so what it pruned is read back of no row', () => {
  const orphan = innerSealCarrier({
    sourceEventSeqs: [OPENED.head.request.seq], slots: [{ seqs: [OPENED.head.request.seq], text: 'summary' }],
    changes: { paths: [] }, data: { pruned: prunedRecordOf({ files: [{ path: PRUNED_FILE, tier: 'S', lines: [[2, 'beta']] }], skills: [] }) },
  });

  assert.deepEqual(prunedAfter([orphan], printing(of([2, 'beta']))), [{ rows: 2, read: 0 }], 'beta belongs to the orphan seal now');
  assert.deepEqual(prunedAfter([orphan], printing(of([3, 'gamma']))), [{ rows: 2, read: 1 }], 'gamma is still the first seal\'s');
});

test('a new Context Epoch clears the table: what is read after the boundary reads nothing back, and the seal\'s reading stands where the boundary found it', () => {
  const before = printing(of([2, 'beta']));
  const boundary = clear('amber-falcon', { from: OPENED.ask, to: before.request });

  assert.deepEqual(prunedAfter(before, boundary, printing(of([3, 'gamma']))), [{ rows: 2, read: 1 }]);
});

// ── What a list row shows of a record that is not file lines ──────────────────

test('a seal that pruned no file line shows none: a carrier with no pruned record, one that pruned a skill alone and one whose record fails its shape', () => {
  const rowsOfLog = events => rowsOf(foldOver(viewOf().definition, events), [], kit).map(row => row.pruned);
  const bare = opening({ carrier: prunedCarrier({ files: [] }) }).events;
  const skillsOnly = opening({ carrier: prunedCarrier({ files: [], skills: [{ name: 'tidy' }] }) }).events;
  const misshapen = opening({ carrier: { changes: PRUNED_CARRIER.changes, data: { pruned: { files: [{ path: PRUNED_FILE, tier: 'S', lines: [[0, 'beta']] }], skills: [] } } } }).events;

  assert.deepEqual(rowsOfLog(bare), [null]);
  assert.deepEqual(rowsOfLog(skillsOnly), [null]);
  assert.deepEqual(rowsOfLog(misshapen), [null]);
});

test('a seal that pruned files and skills counts the file lines alone, whatever else the record holds', () => {
  const both = prunedCarrier({ files: [{ path: PRUNED_FILE, tier: 'S', lines: PRUNED_LINES }, { path: `${REPO}/b.js`, tier: 'R', lines: [[1, 'x'], [2, 'y'], [3, 'z']] }], skills: [{ name: 'tidy' }] });

  assert.deepEqual(rowsOf(foldOver(viewOf().definition, opening({ carrier: both }).events), [], kit).map(row => row.pruned), [{ rows: 5, read: 0 }]);
});

// ── When the store is read ───────────────────────────────────────────────────

test('the fold of an original success reads nothing and waits for the call; the next event, whatever it is, reads the record, counts it and clears the wait', () => {
  const nexts = {
    'the end of the step': step => step.end,
    'a user message': () => userMessage({ text: 'more' }),
    'a dispatch': () => toolCall({ turn: 2, step: stepNumber + 1, callId: 'later', name: 'bash', arguments: '{}' }),
    'a main call': () => assistantMessage({ turn: 2, step: stepNumber + 1, text: 'next' }),
    'an event that is no concern of the monitor': () => turnStart({ turn: 3 }),
  };

  for (const [why, nextOf] of Object.entries(nexts)) {
    const step = printing(of([2, 'beta']));
    const view = viewOf(step.records);
    const waiting = foldOver(view.definition, [...sealed, ...through(step)]);
    assert.equal(waiting.awaiting, step.toolUseId, `${why}: the answer waits`);
    assert.deepEqual(rowsOf(waiting, [], kit)[0].pruned, { rows: 2, read: 0 }, `${why}: nothing is counted at the answer`);
    assert.deepEqual(view.asked, [], `${why}: the store is not asked at the answer`);

    const settled = view.definition.apply(waiting, nextOf(step));
    assert.equal(settled.awaiting, null, `${why}: the wait is cleared`);
    assert.deepEqual(rowsOf(settled, [], kit)[0].pruned, { rows: 2, read: 1 }, `${why}: the next event counts it`);
    assert.deepEqual(view.asked, [[SESSION, step.toolUseId]], `${why}: the store is asked once, for that call`);
    view.definition.apply(view.definition.apply(settled, userMessage({ text: 'later' })), assistantMessage({ turn: 2, step: 99, text: 'later' }));
    assert.equal(view.asked.length, 1, `${why}: no later event asks for it again`);
  }
});

test('a batch of answers is read one event behind each: all but the last at the next answer, the last at the event after them, and the total is that of the same calls each answered and followed by an event of its own', () => {
  const returns = [of([2, 'beta']), of([40, 'other']), of([3, 'gamma'])];
  const batch = batching(...returns);
  const view = viewOf(batch.records);
  const waiting = foldOver(view.definition, [...sealed, ...through(batch)]);

  assert.equal(waiting.awaiting, batch.toolUseIds.at(-1), 'the last answer waits');
  assert.deepEqual(rowsOf(waiting, [], kit)[0].pruned, { rows: 2, read: 1 }, 'the answers before it were read at the one after each');
  assert.deepEqual(view.asked.map(([, toolUseId]) => toolUseId), batch.toolUseIds.slice(0, -1));
  const folded = view.definition.apply(waiting, batch.end);
  assert.deepEqual(rowsOf(folded, [], kit)[0].pruned, { rows: 2, read: 2 });
  assert.deepEqual(view.asked.map(([, toolUseId]) => toolUseId), batch.toolUseIds, 'each call is asked for once, in the order of its answer');
  assert.equal(folded.awaiting, null);

  const steps = returns.map(files => printing(files));
  assert.deepEqual(prunedAfter(...steps), rowsOf(folded, [], kit).map(row => row.pruned), 'as the calls each followed by its own event');
});

test('an event the fold refuses settles nothing and keeps the wait for the next event it admits', () => {
  const step = printing(of([2, 'beta']));
  const view = viewOf(step.records);
  const waiting = foldOver(view.definition, [...sealed, ...through(step)]);

  for (const bad of [{ ...step.end, seq: -1 }, { ...step.end, seq: 1.5 }, { ...step.end, time: Number.NaN }, { ...step.end, time: undefined }]) {
    assert.equal(view.definition.apply(waiting, bad), waiting, `${bad.seq} ${bad.time}: the state it was given`);
  }
  assert.deepEqual(view.asked, [], 'the store was not asked');
  const settled = view.definition.apply(waiting, step.end);
  assert.deepEqual(rowsOf(settled, [], kit)[0].pruned, { rows: 2, read: 1 });
  assert.deepEqual(view.asked, [[SESSION, step.toolUseId]]);
});

test('the reading is settled before the next event is folded: a carrier that follows is not the seal the row is read back of, and a boundary that follows has not yet emptied the table', () => {
  const step = printing(of([2, 'beta']));
  const orphan = innerSealCarrier({
    sourceEventSeqs: [OPENED.head.request.seq], slots: [{ seqs: [OPENED.head.request.seq], text: 'summary' }],
    changes: { paths: [] }, data: { pruned: prunedRecordOf({ files: [{ path: PRUNED_FILE, tier: 'S', lines: [[2, 'beta']] }], skills: [] }) },
  });
  assert.deepEqual(prunedAfter({ events: [...through(step), orphan], records: step.records }), [{ rows: 2, read: 1 }], 'the carrier that follows pruned the line again, and it was read before that');

  const boundary = clear('amber-falcon', { from: OPENED.ask, to: step.request });
  const cleared = foldOver(viewOf(step.records).definition, [...sealed, ...through(step), ...boundary.events]);
  assert.deepEqual(rowsOf(cleared, [], kit)[0].pruned, { rows: 2, read: 1 }, 'the epoch it was read in');
  assert.deepEqual(cleared.carrierTable.files, {}, 'and the boundary then emptied the table');
});

// ── The store gives no record ────────────────────────────────────────────────

test('where the store has no record at the next event the call counts nothing and the wait is over: a record that comes later is not counted, and one that came before the next event is', () => {
  const step = printing(of([2, 'beta']));
  const view = viewOf();
  const waiting = foldOver(view.definition, [...sealed, ...through(step)]);

  const missed = view.definition.apply(waiting, step.end);
  assert.equal(missed.awaiting, null, 'the wait is over');
  Object.assign(view.held, step.records);
  const later = [userMessage({ text: 'more' }), assistantMessage({ turn: 2, step: 90, text: 'more' }), stepEnd({ turn: 2, step: 90 })].reduce((state, event) => view.definition.apply(state, event), missed);
  assert.deepEqual(rowsOf(later, [], kit)[0].pruned, { rows: 2, read: 0 }, 'the record that came after is not counted');
  assert.deepEqual(view.asked, [[SESSION, step.toolUseId]], 'the call was asked for once');

  const early = viewOf();
  const awaiting = foldOver(early.definition, [...sealed, ...through(step)]);
  Object.assign(early.held, step.records);
  assert.deepEqual(rowsOf(early.definition.apply(awaiting, step.end), [], kit)[0].pruned, { rows: 2, read: 1 }, 'the record that came before the next event is');
});

test('a store that fails to read, no reader and a session with no id read as no record: nothing is counted, nothing is thrown and the wait is over', () => {
  const step = printing(of([2, 'beta']));
  const throwing = viewOf({}, { reader: () => () => { throw new Error('the store is gone'); } }).definition;
  const failingFactory = viewOf({}, { reader: () => { throw new Error('no store'); } }).definition;
  const bare = innerMonitorProjection(kit);
  const anonymous = viewOf(step.records);

  for (const [why, definition, head] of [['a reader that throws', throwing, HEADER], ['a reader that fails to be made', failingFactory, HEADER], ['no reader', bare, HEADER], ['no session id', anonymous.definition, null]]) {
    const state = foldOver(definition, [...sealed, ...step.events], head);
    assert.deepEqual(rowsOf(state, [], kit)[0].pruned, { rows: 2, read: 0 }, why);
    assert.equal(state.awaiting, null, why);
  }
  assert.deepEqual(anonymous.asked, [], 'a session with no id asks for nothing');
});

// ── The state and the paths that read it ─────────────────────────────────────

test('the state folds alike event by event and through a JSON round trip at every event, whatever waits at the cut, and the schema accepts each state it reaches', () => {
  const first = printing(of([2, 'beta']));
  const second = reseal([first.request], { lines: [[2, 'beta'], [3, 'gamma']], write: [] });
  const again = printing(of([2, 'beta'], [3, 'gamma']));
  const last = printing(of([2, 'beta']));
  const events = [...sealed, ...first.events, ...second, ...again.events, ...clear('amber-falcon', { from: OPENED.ask, to: first.request }).events, ...last.events];
  const records = recordsOf([first, again, last]);

  const whole = viewOf(records).definition;
  const wire = viewOf(records).definition;
  let resumed = wire.init(HEADER);
  let state = whole.init(HEADER);
  let waited = 0;
  events.forEach((event, at) => {
    resumed = wire.apply(wire.stateSchema.parse(JSON.parse(JSON.stringify(resumed))), event);
    state = whole.apply(state, event);
    waited += state.awaiting === null ? 0 : 1;
    assert.deepEqual(resumed, state, `after ${at + 1} events`);
  });
  assert.ok(waited >= 2, 'the log is cut with an answer waiting');
  assert.deepEqual(rowsOf(resumed, [], kit).map(row => row.pruned), [{ rows: 2, read: 1 }, { rows: 2, read: 2 }]);
});

// The monitor access over one session's events: the held session answers from the state the registry folded, the stored one from a snapshot folded as the host's `readStored` does, each from the store as it stood.
function accessOver(events, definition, live, { held }) {
  return createMonitorAccess({
    sessionOf: id => (held && id === SESSION ? { header: { cwd: REPO } } : undefined),
    readMonitor: () => live,
    live: () => [],
    kit,
    readSession: async () => { throw new Error('the list read the log'); },
    readStored: async id => (id === SESSION ? { state: foldOver(definition, events), events } : undefined),
    nextTaskOf: () => null,
  });
}

test('the list of a held session is what its fold read when the next event came, and a stored session folds the log again over the store as it is then: a record the watcher committed in between is counted by the second alone', async () => {
  const step = printing(of([2, 'beta']));
  const events = [...sealed, ...step.events];
  const view = viewOf();
  const live = foldOver(view.definition, events);
  Object.assign(view.held, step.records);

  const held = await accessOver(events, view.definition, live, { held: true }).rows(SESSION);
  const stored = await accessOver(events, view.definition, live, { held: false }).rows(SESSION);

  assert.deepEqual(held.attempts.map(row => row.pruned), [{ rows: 2, read: 0 }], 'the live fold found no record at the next event');
  assert.deepEqual(stored.attempts.map(row => row.pruned), [{ rows: 2, read: 1 }], 'the stored one reads the store as it stands');
});

test('the answer that ends a log is counted by neither a held nor a stored session, until an event follows it', async () => {
  const step = printing(of([2, 'beta']));
  const view = viewOf(step.records);
  const last = [...sealed, ...through(step)];
  const live = foldOver(view.definition, last);

  assert.deepEqual((await accessOver(last, view.definition, live, { held: true }).rows(SESSION)).attempts.map(row => row.pruned), [{ rows: 2, read: 0 }]);
  assert.deepEqual((await accessOver(last, view.definition, live, { held: false }).rows(SESSION)).attempts.map(row => row.pruned), [{ rows: 2, read: 0 }]);
  const next = [...last, step.end];
  assert.deepEqual((await accessOver(next, view.definition, view.definition.apply(live, step.end), { held: true }).rows(SESSION)).attempts.map(row => row.pruned), [{ rows: 2, read: 1 }]);
});

test('the seal\'s call detail carries no pruned reading, and a read back changes nothing of it', async () => {
  const step = printing(of([2, 'beta']));
  const view = viewOf(step.records);
  const unreadEvents = [...sealed, ...step.events.filter(event => !step.answers.includes(event))];
  const readEvents = [...sealed, ...step.events];
  const unread = accessOver(unreadEvents, view.definition, foldOver(view.definition, unreadEvents), { held: false });
  const read = accessOver(readEvents, view.definition, foldOver(view.definition, readEvents), { held: false });
  const [listedUnread] = (await unread.rows(SESSION)).attempts;
  const [listedRead] = (await read.rows(SESSION)).attempts;

  assert.deepEqual([listedUnread.pruned, listedRead.pruned], [{ rows: 2, read: 0 }, { rows: 2, read: 1 }], 'the list shows the reading');
  assert.equal(listedUnread.revision, listedRead.revision, 'the answer moves no revision, so a detail kept by it would be stale');
  const detailUnread = await unread.call(SESSION, listedUnread.id);
  const detailRead = await read.call(SESSION, listedRead.id);
  assert.equal('pruned' in detailUnread.row, false);
  assert.equal('pruned' in detailRead.row, false);
  assert.deepEqual(detailRead, detailUnread, 'the same payload before and after the read back');
});
