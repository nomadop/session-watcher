// What the owner of `owner.js` answers the Mod at a step and at a stop point: the wallet reminders' records, the gate, the auto handoff's entry,
// the calibration, the choice of the handoff to continue, the two steps of a delivery, and the budget's follow of a restamp. Each case speaks to a
// real process over its pipe, the Mod's writes being the rows it appends to the transcript.
import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';

import { autoEntryText } from '../dsh/src/skills.js';
import { loadHandoffInto, loadedText } from '../dsh/src/load.js';
import { nodeWorkingTree } from '../dsh/src/node-working-tree.js';
import { readUnobserved } from '../dsh/src/observed-read.js';
import { GATE_TAIL, GATE_TAIL_STRICT } from '../lib/auto-handoff/gate.js';
import { NOT_FRESH } from '../lib/auto-handoff/load-plan.js';
import { ATTRIBUTION_LIMITS, CHECKPOINT_WAIT_MS } from '../lib/constants.js';
import { createHandoffComposition } from '../lib/handoff.js';
import { ENTRY_NOTE, MARK_DATA } from '../lib/harness/claude-code/markers.js';
import { BUCKET_SCORE_PURPOSE, GATE_PURPOSE } from '../lib/inner-seal/call-record.js';
import { ownerHome } from './helpers/owner-pipe.js';
import {
  assistantObservation, assistantToolUse, compactSummary, recordRow, sentNote, toolResult, ts, usage, userMessage,
} from './helpers/transcript-fixtures.js';

const SKILLS_DIR = fileURLToPath(new URL('../skills/', import.meta.url));
const SW = 'mcp__session-watcher__';
const AUTO = ['--auto-handoff', '--continue', 'auto'];
const CALIBRATION = ['--bucket-score-calibration'];

const jsonl = rows => rows.map(row => `${JSON.stringify(row)}\n`).join('');

// One session's log, grown row by row along one chain. Each method answers the rows it adds.
function writer(project) {
  let parent = null;
  let n = 0;
  const chained = (entry) => { parent = entry.uuid; return entry; };
  const next = () => { n += 1; return n; };
  return {
    user(text) {
      const at = next();
      return chained(userMessage({ uuid: `u${at}`, parentUuid: parent, text, timestamp: ts(at % 60) }));
    },
    // A call of `name` and its result; a call with no `measured` usage is a row the measurement counts no call for.
    call(toolUseId, name, input, content = 'ok', { measured = true } = {}) {
      const at = next();
      const use = chained(assistantToolUse({
        uuid: `a${at}`, parentUuid: parent, messageId: `m${at}`, toolUseId, name, input, timestamp: ts(at % 60),
        ...(measured ? { usage: usage({ input: 2, output: 40, cacheRead: 40_000 + at * 1_000, cacheWrite: 1_000 }) } : {}),
      }));
      return [use, chained(toolResult({ uuid: `r${at}`, parentUuid: use.uuid, toolUseId, content }))];
    },
    read(toolUseId, file, line) {
      return this.call(toolUseId, 'Read', { file_path: join(project, file) }, `1\t${line}`);
    },
    // `count` reads of a.js, each one measured call.
    reads(prefix, count) {
      return Array.from({ length: count }, (_, i) => this.read(`${prefix}${i}`, 'a.js', 'const a = 1;')).flat();
    },
    // The row `$.session.append` writes of an SW Record.
    record(data) {
      const at = next();
      return chained(recordRow({ uuid: `x${at}`, parentUuid: parent, data, timestamp: ts(at % 60) }));
    },
    note(rowUuid, name) {
      return chained(sentNote({ rowUuid, parentUuid: parent, name, data: MARK_DATA, text: 'note', timestamp: ts(1) }));
    },
    compact() {
      const at = next();
      const boundary = { type: 'system', subtype: 'compact_boundary', uuid: `b${at}`, parentUuid: null, isSidechain: false, timestamp: ts(at % 60) };
      parent = boundary.uuid;
      return [boundary, chained({ ...compactSummary({ uuid: `s${at}`, timestamp: ts(at % 60) }), parentUuid: boundary.uuid })];
    },
  };
}

// A temporary home with three files, and session `A` of `rows(writer)`.
function home(t, rows = w => [w.user('go'), ...w.read('t1', 'a.js', 'const a = 1;')]) {
  const box = ownerHome();
  t.after(() => box.close());
  for (const [file, text] of [['a.js', 'const a = 1;\n'], ['b.js', 'const b = 2;\n'], ['c.js', 'const c = 3;\n']]) {
    writeFileSync(join(box.project, file), text);
  }
  const log = writer(box.project);
  const path = box.transcript('A');
  writeFileSync(path, jsonl(rows(log).flat()));
  return { box, log, path, append: (...added) => appendFileSync(path, jsonl(added.flat())) };
}

async function serving(box, args = AUTO) {
  const owner = box.start('A', { args });
  await owner.ready();
  return owner;
}

const ask = async (owner, method, params = {}) => {
  const reply = await owner.request(method, { sessionId: owner.sessionId, ...params });
  assert.equal(reply.error, undefined, reply.error?.message);
  return reply.result;
};
const step = (owner, params = {}) => ask(owner, 'step', { turnId: 'turn-1', checkpoint: [], ...params });
const prepare = async (owner, checkpoint = [], input = { summary: 'the state' }) => {
  const reply = await ask(owner, 'tool', { name: `${SW}prepare_handoff`, input, checkpoint });
  return reply.result;
};

// The Mod writing the records of a `record` instruction: each a row of the transcript, answered with its uuid.
function written({ log, append }, instruction) {
  assert.equal(instruction.do, 'record', JSON.stringify(instruction));
  return instruction.records.map((data) => {
    const row = log.record(data);
    append(row);
    return { uuid: row.uuid };
  });
}

// The session of `A` with wallet reminders fired and not yet recorded: the calls are written once the owner serves, for its first read reminds of
// nothing.
async function reminded(t, args = AUTO) {
  const rig = home(t);
  const owner = await serving(rig.box, args);
  rig.append(rig.log.reads('w', 58));
  return { ...rig, owner };
}

// A step that reports the records of `instruction` appended, their rows reaching the file only afterwards, as they do in a terminal.
async function reportedBeforeWritten({ owner, log, append }, instruction, params = {}) {
  assert.equal(instruction.do, 'record', JSON.stringify(instruction));
  const rows = instruction.records.map(data => log.record(data));
  const reply = step(owner, { ...params, appended: rows.map(({ uuid }) => ({ uuid })) });
  await sleep(150);
  append(rows);
  return reply;
}

const lastRead = 'w57';
const uuids = instruction => instruction.records.map((_, i) => ({ uuid: `never-written-${i}` }));

test('a fired reminder is handed out with the epoch of its own sample, and only a refused append sends it back to the queue', async (t) => {
  const { owner, log, append } = await reminded(t, CALIBRATION);
  // The reminder fires as the calls are read, and a compaction ends its epoch before it is written.
  assert.deepEqual(await step(owner, { checkpoint: ['never'] }), { do: 'done' });
  append(log.compact(), log.read('late', 'b.js', 'const b = 2;'));
  const first = await step(owner, { checkpoint: [lastRead, 'late'] });
  assert.equal(first.do, 'record');
  assert.deepEqual([...new Set(first.records.map(({ name, data }) => `${name}@${data.epoch}`))], ['wallet-alert@0']);

  await step(owner, { appended: first.records.map(() => ({ deny: 'another mod' })) });
  const again = await step(owner);
  assert.deepEqual(again.records, first.records, 'a refused append is written later');

  await step(owner, { appended: again.records.map(() => ({ error: 'the reply was lost' })) });
  assert.deepEqual(await step(owner), { do: 'done' }, 'an append that may have been made is not made again');
  assert.match(owner.stderr, /wallet_alert_unrecorded/);
});

test('a switch drops the reminders of the session it leaves', async (t) => {
  const { box, owner } = await reminded(t);
  writeFileSync(box.transcript('B'), jsonl(writer(box.project).read('b1', 'a.js', 'const a = 1;')));
  assert.deepEqual(await step(owner, { checkpoint: ['never'] }), { do: 'done' }, 'an unreached checkpoint hands nothing out');
  await owner.bind('B');
  await owner.bind('A');
  assert.deepEqual(await step(owner, { checkpoint: [lastRead] }), { do: 'done' });
});

test('a report of a step whose session has been switched away is done, and nothing of it reaches the session switched to', async (t) => {
  const { box, owner } = await reminded(t);
  writeFileSync(box.transcript('B'), jsonl(writer(box.project).read('b1', 'a.js', 'const a = 1;')));
  const reminder = await step(owner, { checkpoint: [lastRead] });
  assert.equal(reminder.do, 'record');
  await owner.bind('B');
  const appended = reminder.records.map(() => ({ deny: 'another mod' }));
  assert.deepEqual(await step(owner, { sessionId: 'B', checkpoint: ['b1'], appended }), { do: 'done' });
  assert.deepEqual(await step(owner, { sessionId: 'B', turnId: 'turn-2', checkpoint: ['b1'] }), { do: 'done' });
});

test('a reminder read back is asked about, a HANDOFF verdict read back gives the entry, and the entry\'s text is DSH\'s', async (t) => {
  const rig = await reminded(t);
  const { owner } = rig;
  const reminder = await step(owner, { checkpoint: [lastRead] });
  const asked = await reportedBeforeWritten(rig, reminder, { checkpoint: [lastRead] });
  assert.equal(asked.do, 'ask');
  assert.equal(asked.purpose, GATE_PURPOSE);
  assert.ok([GATE_TAIL, GATE_TAIL_STRICT].includes(asked.tail), asked.tail);

  const verdict = await step(owner, { answer: { kind: 'answered', text: 'DO HANDOFF' } });
  assert.equal(verdict.do, 'record');
  assert.equal(verdict.records[0].data.gateVerdict.decision, 'HANDOFF');

  const entry = await reportedBeforeWritten(rig, verdict);
  assert.deepEqual(entry, { do: 'entry', text: autoEntryText({ skillsDir: SKILLS_DIR }) });
  assert.deepEqual(await step(owner, { appended: [{ uuid: 'entry-row' }] }), { do: 'done' });
  assert.deepEqual(await step(owner), { do: 'done' }, 'an entry in flight is neither offered nor asked about again');
});

test('with the automatic handoff off, or on a host that cannot continue, a reminder is written without a read back and nothing is asked', async (t) => {
  for (const args of [[], ['--auto-handoff', '--continue', 'none']]) {
    const rig = await reminded(t, args);
    const reminder = await step(rig.owner, { checkpoint: [lastRead] });
    const started = performance.now();
    assert.deepEqual(await step(rig.owner, { checkpoint: [lastRead], appended: uuids(reminder) }), { do: 'done' }, args.join(' '));
    assert.ok(performance.now() - started < CHECKPOINT_WAIT_MS, 'no row is waited for');
    assert.doesNotMatch(rig.owner.stderr, /wallet_alert_unrecorded/, 'nothing waited for a read back');
    await rig.owner.end();
  }
});

test('a reminder whose row is not read back is diagnosed, and is neither written again nor asked about in that step', async (t) => {
  const { owner } = await reminded(t);
  const reminder = await step(owner, { checkpoint: [lastRead] });
  assert.deepEqual(await step(owner, { checkpoint: [lastRead], appended: uuids(reminder) }), { do: 'done' });
  assert.match(owner.stderr, /wallet_alert_unrecorded/);
  assert.deepEqual(await step(owner, { checkpoint: [lastRead] }), { do: 'done' });
});

test('the catch-ups of one request share one wait, the gate\'s and the calibration\'s', async (t) => {
  const { owner, path } = await reminded(t);
  const reminder = await step(owner, { checkpoint: [lastRead] });
  renameSync(path, `${path}.away`);
  const started = performance.now();
  assert.deepEqual(await step(owner, { checkpoint: [lastRead], appended: uuids(reminder) }), { do: 'done' });
  const took = performance.now() - started;
  assert.ok(took < 2 * CHECKPOINT_WAIT_MS, `${took} ms`);
});

// The session of `A` with its reminder written and the gate's question out.
async function askedGate(t) {
  const rig = await reminded(t);
  const reminder = await step(rig.owner, { checkpoint: [lastRead] });
  const asked = await step(rig.owner, { checkpoint: [lastRead], appended: written(rig, reminder) });
  assert.equal(asked.purpose, GATE_PURPOSE);
  return rig;
}

test('a record counts as written once the view holds it: a row whose data another hook removed is not acted on', async (t) => {
  const { owner, log, append } = await askedGate(t);
  await step(owner, { answer: { kind: 'skipped', reason: 'nothing-to-fork' } });
  append(log.reads('v', 60));
  const reminder = await step(owner, { checkpoint: ['v59'] });
  assert.equal(reminder.do, 'record', JSON.stringify(reminder));
  const rows = reminder.records.map(data => log.record(data));
  for (const row of rows) delete row.pluginRow.data;
  append(rows);
  // The calibration, due as well, still reads the view once the wait is used up.
  const reply = await step(owner, { checkpoint: ['v59'], appended: rows.map(({ uuid }) => ({ uuid })) });
  assert.equal(reply.purpose, BUCKET_SCORE_PURPOSE, 'the older reminder is not asked about in this step');
  assert.match(owner.stderr, /wallet_alert_unrecorded/);
  assert.equal((await step(owner)).purpose, GATE_PURPOSE, 'the older reminder is still owed');
});

test('a gate answered while the Source cannot be read writes no verdict and aborts nothing, a failed call still aborting', async (t) => {
  const { owner, path } = await askedGate(t);
  renameSync(path, `${path}.away`);
  assert.deepEqual(await step(owner, { answer: { kind: 'answered', text: 'DO HANDOFF' } }), { do: 'done' });
  assert.match(owner.stderr, /gate_unsettled/);
  renameSync(`${path}.away`, path);
  assert.equal((await step(owner)).purpose, GATE_PURPOSE, 'the reminder is still owed');
  renameSync(path, `${path}.away`);
  assert.equal((await step(owner, { answer: { kind: 'failed', reason: 'overloaded' } })).do, 'abort');
});

test('a skipped call leaves the reminder owed, and a reply that decides nothing fails the gate with no verdict', async (t) => {
  const { owner } = await askedGate(t);
  assert.deepEqual(await step(owner, { answer: { kind: 'skipped', reason: 'nothing-to-fork' } }), { do: 'done' });
  assert.equal((await step(owner)).purpose, GATE_PURPOSE);
  const failed = await step(owner, { answer: { kind: 'answered', text: 'maybe' } });
  assert.equal(failed.do, 'abort');
  assert.equal(failed.cancelled, false);
  assert.equal((await step(owner)).purpose, GATE_PURPOSE);
  assert.equal((await step(owner, { answer: { kind: 'failed', reason: 'aborted', cancelled: true } })).cancelled, true);
});

test('a verdict for a reminder whose epoch has ended meanwhile fails the gate', async (t) => {
  const { owner, log, append } = await askedGate(t);
  append(log.compact(), log.read('late', 'b.js', 'const b = 2;'));
  assert.equal((await step(owner, { checkpoint: ['late'], answer: { kind: 'answered', text: 'DO HANDOFF' } })).do, 'abort');
});

test('a Stop seen before the verdict is written leaves it unwritten, and one seen after it gives no entry and no second abort', async (t) => {
  const stopped = await askedGate(t);
  assert.deepEqual(await step(stopped.owner, { stopped: true, answer: { kind: 'answered', text: 'DO HANDOFF' } }), { do: 'done' });
  assert.equal((await step(stopped.owner)).purpose, GATE_PURPOSE, 'the reminder is still owed');
  await stopped.owner.end();

  const rig = await askedGate(t);
  const verdict = await step(rig.owner, { answer: { kind: 'answered', text: 'DO HANDOFF' } });
  assert.deepEqual(await step(rig.owner, { stopped: true, appended: written(rig, verdict) }), { do: 'done' });
  assert.deepEqual(await step(rig.owner), { do: 'done' });
  assert.match(rig.owner.stderr, /auto_entry_unsent/);
});

test('a verdict that cannot be recorded fails the gate', async (t) => {
  const { owner } = await askedGate(t);
  await step(owner, { answer: { kind: 'answered', text: 'DO HANDOFF' } });
  assert.deepEqual(await step(owner, { appended: [{ deny: 'another mod' }] }), { do: 'abort', failure: 'another mod', cancelled: false });
});

test('a verdict appended and not read back gives no entry, then or once its row is there', async (t) => {
  const { owner, log, append } = await askedGate(t);
  const verdict = await step(owner, { answer: { kind: 'answered', text: 'DO HANDOFF' } });
  const row = log.record(verdict.records[0]);
  assert.deepEqual(await step(owner, { appended: [{ uuid: row.uuid }] }), { do: 'done' });
  append(row);
  assert.deepEqual(await step(owner), { do: 'done' });
  assert.match(owner.stderr, /auto_entry_unsent/);
});

test('an entry the host refuses is offered once more, at the next step, and a second refusal ends it with a diagnostic', async (t) => {
  const rig = await askedGate(t);
  const { owner } = rig;
  const verdict = await step(owner, { answer: { kind: 'answered', text: 'DO HANDOFF' } });
  const offered = await step(owner, { appended: written(rig, verdict) });
  assert.equal(offered.do, 'entry');
  assert.deepEqual(await step(owner, { appended: [{ deny: 'another mod' }] }), { do: 'done' });
  assert.deepEqual(await step(owner), offered);
  assert.deepEqual(await step(owner, { appended: [{ deny: 'another mod' }] }), { do: 'done' });
  assert.deepEqual(await step(owner), { do: 'done' });
  assert.match(owner.stderr, /auto_entry_refused/);
  await owner.end();

  // A process that was refused nothing reads a judged log with no entry as one in flight.
  const cold = await serving(rig.box);
  assert.deepEqual(await step(cold), { do: 'done' });
});

test('an entry whose append may have been made is not offered again', async (t) => {
  const rig = await askedGate(t);
  const verdict = await step(rig.owner, { answer: { kind: 'answered', text: 'DO HANDOFF' } });
  assert.equal((await step(rig.owner, { appended: written(rig, verdict) })).do, 'entry');
  assert.deepEqual(await step(rig.owner, { appended: [{ error: 'the reply was lost' }] }), { do: 'done' });
  assert.deepEqual(await step(rig.owner), { do: 'done' });
  assert.match(rig.owner.stderr, /auto_entry_unconfirmed/);
});

const tierOf = async (owner, file) => (await owner.json('/api/buckets')).paths.find(row => row.path.endsWith(`/${file}`))?.tier;
const allNone = { kind: 'answered', text: '{"scores": {}, "others": "N"}' };

// An owner with the calibration on over `A`, its clock started.
async function calibrating(t, args = CALIBRATION) {
  const rig = home(t, w => [w.user('go'), ...w.read('t1', 'a.js', 'const a = 1;'), ...w.read('t2', 'b.js', 'const b = 2;')]);
  const owner = await serving(rig.box, args);
  assert.deepEqual(await step(owner), { do: 'done' }, 'the clock starts at the first step');
  return { ...rig, owner };
}

// Drive one step to the calibration's question, or to its end: the reminders on the way are appended and not read back, the calibration alone
// being on.
async function toScoring(owner, checkpoint) {
  let reply = await step(owner, { checkpoint });
  if (reply.do === 'record') reply = await step(owner, { checkpoint, appended: uuids(reply) });
  return reply;
}

test('the calibration is due after its interval of measured calls, and its answer is written as the tiers of the session', async (t) => {
  const { owner, log, append } = await calibrating(t);
  append(log.reads('m', 19), ...Array.from({ length: 5 }, (_, i) => log.call(`n${i}`, 'Bash', { command: 'ls' }, 'ok', { measured: false })));
  assert.deepEqual(await toScoring(owner, ['n4']), { do: 'done' }, 'a call with no usage does not move the clock');
  append(log.read('m19', 'a.js', 'const a = 1;'));
  const asked = await toScoring(owner, ['m19']);
  assert.equal(asked.do, 'ask');
  assert.equal(asked.purpose, BUCKET_SCORE_PURPOSE);
  assert.match(asked.tail, /a\.js[\s\S]*b\.js|b\.js[\s\S]*a\.js/);
  const kept = await tierOf(owner, 'a.js');
  assert.notEqual(kept, 'N');

  assert.deepEqual(await step(owner, { checkpoint: ['m19'], answer: allNone }), { do: 'done' });
  assert.deepEqual([await tierOf(owner, 'a.js'), await tierOf(owner, 'b.js')], ['N', 'N']);
  const { ledger } = await owner.json('/api/debug/rate-lamp/A');
  assert.ok(Number.isFinite(ledger.walletDebt), 'the budget follows the calibration\'s restamp');
});

test('an answer asked in an epoch that has ended writes no tier', async (t) => {
  const { owner, log, append } = await calibrating(t);
  append(log.reads('m', 20));
  assert.equal((await toScoring(owner, ['m19'])).purpose, BUCKET_SCORE_PURPOSE);
  // The new epoch holds both files the request listed, so the batch would be taken whole but for its anchor.
  append(log.compact(), log.read('late-a', 'a.js', 'const a = 1;'), log.read('late-b', 'b.js', 'const b = 2;'));
  assert.deepEqual(await step(owner, { checkpoint: ['late-b'], answer: allNone }), { do: 'done' });
  assert.notEqual(await tierOf(owner, 'a.js'), 'N');
  assert.notEqual(await tierOf(owner, 'b.js'), 'N');
});

test('an answer handed back after a Stop writes no tier, and its attempt is spent', async (t) => {
  const { owner, log, append } = await calibrating(t);
  append(log.reads('m', 20));
  assert.equal((await toScoring(owner, ['m19'])).purpose, BUCKET_SCORE_PURPOSE);
  assert.deepEqual(await step(owner, { checkpoint: ['m19'], stopped: true, answer: allNone }), { do: 'done' });
  assert.notEqual(await tierOf(owner, 'a.js'), 'N');
  assert.deepEqual(await toScoring(owner, ['m19']), { do: 'done' });
});

test('an answer handed back while the Source cannot be read writes no tier', async (t) => {
  const { box, owner, log, append } = await calibrating(t);
  append(log.reads('m', 20));
  assert.equal((await toScoring(owner, ['m19'])).purpose, BUCKET_SCORE_PURPOSE);
  const path = box.transcript('A');
  renameSync(path, `${path}.away`);
  assert.deepEqual(await step(owner, { checkpoint: ['m19'], answer: allNone }), { do: 'done' });
  renameSync(`${path}.away`, path);
  assert.notEqual(await tierOf(owner, 'a.js'), 'N');
});

test('a session switched to and back has a clock of its own entry', async (t) => {
  const { box, owner, log, append } = await calibrating(t);
  writeFileSync(box.transcript('B'), jsonl(writer(box.project).read('b1', 'a.js', 'const a = 1;')));
  append(log.reads('m', 25));
  await owner.bind('B');
  await owner.bind('A');
  assert.deepEqual(await toScoring(owner, ['m24']), { do: 'done' });
});

test('in a pause the calibration is asked once, a skipped call and a reply that scores nothing included, though the host cannot continue and nothing is gated', async (t) => {
  for (const answer of [{ kind: 'skipped', reason: 'nothing-to-fork' }, { kind: 'answered', text: 'Keep a.js.' }]) {
    const { box } = home(t, w => [w.user('go'), ...w.read('t1', 'a.js', 'const a = 1;'), ...w.call('skel', `${SW}get_turn_skeleton`, {})]);
    const owner = await serving(box, ['--auto-handoff', '--continue', 'none']);
    assert.equal((await step(owner)).purpose, BUCKET_SCORE_PURPOSE);
    const kept = await tierOf(owner, 'a.js');
    assert.notEqual(kept, 'N');
    assert.deepEqual(await step(owner, { answer }), { do: 'done' });
    assert.equal(await tierOf(owner, 'a.js'), kept, answer.kind);
    assert.deepEqual(await step(owner), { do: 'done' }, answer.kind);
  }
});

// The handoff `A` prepares through its tool, and the rows the Mod's tool call and its answer leave in the log.
async function prepared(owner, log, toolUseId, checkpoint = []) {
  const reply = await prepare(owner, checkpoint);
  return {
    token: JSON.parse(reply).load_token,
    rows: log.call(toolUseId, `${SW}prepare_handoff`, { summary: 'the state' }, [{ type: 'text', text: reply }]),
  };
}

test('a stop point continues the ready handoff of the log at its checkpoint: unknown until the last answer is written, then the newest', async (t) => {
  const { box, log, append } = home(t, w => [w.user('go'), w.note('entry', ENTRY_NOTE)]);
  const owner = await serving(box);
  const first = await prepared(owner, log, 'p1');
  assert.deepEqual(await ask(owner, 'stop', { checkpoint: ['p1'] }), { state: 'unknown' });
  append(first.rows);
  assert.deepEqual(await ask(owner, 'stop', { checkpoint: ['p1'] }), { token: first.token });

  const second = await prepared(owner, log, 'p2', ['p1']);
  assert.deepEqual(await ask(owner, 'stop', { checkpoint: ['p2'] }), { state: 'unknown' }, 'the older one is not chosen');
  assert.deepEqual(await ask(owner, 'recheck', { token: second.token, checkpoint: ['p2'] }), { state: 'unknown' });
  append(second.rows);
  assert.deepEqual(await ask(owner, 'stop', { checkpoint: ['p2'] }), { token: second.token });
  assert.deepEqual(await ask(owner, 'recheck', { token: second.token, checkpoint: ['p2'] }), { ready: true });
  assert.deepEqual(await ask(owner, 'recheck', { token: first.token, checkpoint: ['p2'] }), { ready: false });

  // Delivered elsewhere: nothing is left to continue.
  box.stored(store => store.deliverHandoffByToken(second.token, { sessionId: 'elsewhere' }));
  assert.deepEqual(await ask(owner, 'recheck', { token: second.token, checkpoint: ['p2'] }), { ready: false });
  assert.deepEqual(await ask(owner, 'stop', { checkpoint: ['p2'] }), {});
});

test('/sw-continue takes the latest handoff of the current segment, whatever the switch and with no entry, where a stop point takes none', async (t) => {
  const { box, log, append } = home(t);
  const owner = await serving(box, []);
  assert.deepEqual(await ask(owner, 'continuable'), { refusal: 'no-handoff' });
  const { token, rows } = await prepared(owner, log, 'p1');
  append(rows);
  assert.deepEqual(await ask(owner, 'continuable'), { token });
  assert.deepEqual(await ask(owner, 'stop', { checkpoint: ['p1'] }), {});
  await owner.end();

  const auto = await serving(box);
  assert.deepEqual(await ask(auto, 'stop', { checkpoint: ['p1'] }), {}, 'a handoff with no entry is no ready handoff');
  assert.deepEqual(await ask(auto, 'continuable'), { token });
  append(log.compact(), log.read('late', 'a.js', 'const a = 1;'));
  assert.deepEqual(await ask(auto, 'continuable'), { refusal: 'stale-handoff' });
});

// A handoff of another session in the Store, keeping `pathsToKeep`, with one turn note in its lineage.
function seeded(box, token, { pathsToKeep = '[]', projectId = null } = {}) {
  box.stored((store) => {
    store.insertHandoff({
      sessionId: 'source', segment: 0, loadToken: token, createdAt: Date.now(), pathsToKeep, summary: 'the walnut plan', summaryTokens: 1,
      projectId, transcriptPath: box.transcript('source'),
    });
    store.upsertTurnNotes([{
      sourceSessionId: 'source', anchorUuid: 'u1', uText: 'the walnut plan', uOriginalChars: 15, note: 'walnut turn note',
      searchTerms: 'walnut', sourceTimestamp: Date.parse(ts(1)),
    }]);
  });
  writeFileSync(box.transcript('source'), jsonl([
    userMessage({ uuid: 'u1', text: 'the walnut plan', timestamp: ts(1) }),
    assistantObservation({ uuid: 'a1', parentUuid: 'u1', messageId: 'm1', timestamp: ts(2), blocks: [{ type: 'text', text: 'done' }] }),
  ]));
}

const delivery = (box, token) => box.stored(store => store.getHandoffByToken(token).deliveredSessionId ?? null);

test('a manual load into the session switched to reads the kept files as DSH does, and its commit delivers to that session', async (t) => {
  const { box } = home(t);
  const paths = [
    { path: join(box.project, 'a.js'), lines: [[1, 1]] }, { path: join(box.project, 'gone.js'), lines: [[1, 2]] },
    { path: join(box.project, 'b.js') }, { path: 'c.js', lines: [[1, 9]] },
  ];
  seeded(box, 'seed', { pathsToKeep: JSON.stringify({ paths, skills: ['tdd'] }) });
  // Only a local command has run in B.
  writeFileSync(box.transcript('B'), jsonl([userMessage({ uuid: 'c1', text: '<command-name>/config</command-name>', timestamp: ts(3) })]));
  const owner = await serving(box);

  const manual = { turnOpen: false };
  assert.deepEqual(await ask(owner, 'stage', { token: 'seed', manual }), { failed: { reason: NOT_FRESH } }, 'A has worked');
  await owner.bind('B');
  owner.sessionId = 'B';
  const staged = await ask(owner, 'stage', { token: 'seed', manual });
  assert.equal(staged.token, 'seed');
  assert.equal(delivery(box, 'seed'), null, 'a stage records nothing');
  const payload = JSON.parse(staged.payload);
  assert.deepEqual(Object.keys(payload), ['summary', 'load_token', 'lineage', 'history_notes', 'handoff_id']);
  assert.match(payload.history_notes, /walnut turn note/);

  // DSH's load of the same stored handoff over the same files.
  const dsh = await loadHandoffInto({
    agent: { model: { current: () => ({ provider: 'p', model: 'm' }) } }, session: {}, token: 'seed',
    deliver: async () => createHandoffComposition().projectStaged(box.stored(store => store.getHandoffByToken('seed'))),
    readFile: (_agent, key, ranges) => readUnobserved({
      fs: { processPathFromHostPath: () => undefined }, tree: nodeWorkingTree(), key, ranges, fileBytes: ATTRIBUTION_LIMITS.fileBytes,
    }),
    kit: { createUserMessage: input => input }, cwdOf: () => box.project,
  });
  assert.equal(staged.batch.blocks.length, 2);
  assert.deepEqual(staged.batch.blocks.map(block => `${block.text}\n`), dsh.loaded.messages[1].content.map(part => part.text));
  assert.deepEqual([staged.batch.reads, staged.followup.skipped, staged.followup.skills], [dsh.loaded.reads, dsh.loaded.skipped, ['tdd']]);
  assert.ok(loadedText(dsh.loaded).endsWith(`\n\n${staged.rules}`), staged.rules);
  const resumed = await ask(owner, 'stage', { token: 'seed' });
  assert.ok(loadedText(dsh.loaded, { resume: true }).endsWith(`\n\n${resumed.rules}`), 'a continuation resumes');

  assert.deepEqual(await ask(owner, 'commit', { token: 'seed', revision: staged.revision + 1 }), { failed: { reason: 'Loading failed: handoff_delivery_unavailable' } });
  assert.equal(delivery(box, 'seed'), null);
  assert.deepEqual(await ask(owner, 'commit', { token: 'seed', revision: staged.revision }), { committed: true });
  assert.equal(delivery(box, 'seed'), 'B');
  const history = await ask(owner, 'tool', { name: `${SW}history_notes`, input: {} });
  assert.match(history.result, /walnut turn note/);
});

test('handoffs answers the catalog of the bound session\'s project and writes nothing, and a corrupt keep list is refused with no claim', async (t) => {
  const { box } = home(t);
  writeFileSync(box.transcript('B'), jsonl([userMessage({ uuid: 'c1', text: 'hi', timestamp: ts(3) })]));
  const owner = await serving(box);
  assert.deepEqual(await ask(owner, 'handoffs'), { items: [] });
  // The project id the owner gives its handoffs.
  const token = JSON.parse(await prepare(owner, ['t1'], { summary: 'the state', next_task: 'ship it' })).load_token;
  const projectId = box.stored(store => store.getHandoffByToken(token).projectId);
  seeded(box, 'unprojected');
  await owner.bind('B');
  owner.sessionId = 'B';
  const { items } = await ask(owner, 'handoffs');
  assert.deepEqual(items.map(({ age: _age, ...row }) => row), [{ loadToken: token, nextTask: 'ship it', deliveredAt: null }]);
  assert.equal(typeof items[0].age, 'string');
  seeded(box, 'torn', { pathsToKeep: '{', projectId });
  assert.match((await ask(owner, 'stage', { token: 'torn' })).failed.reason, /corrupt_handoff/);
  assert.equal(delivery(box, 'torn'), null);
});

test('a session whose Source cannot be read now is neither staged nor committed to, though it was read before', async (t) => {
  const { box } = home(t);
  seeded(box, 'seed');
  const pathB = box.transcript('B');
  writeFileSync(pathB, jsonl([userMessage({ uuid: 'c1', text: 'hi', timestamp: ts(3) })]));
  const owner = await serving(box);
  await owner.bind('B');
  owner.sessionId = 'B';
  const { revision } = await ask(owner, 'stage', { token: 'seed' });
  unlinkSync(pathB);
  assert.deepEqual(await ask(owner, 'stage', { token: 'seed' }), { state: 'unknown' });
  assert.deepEqual(await ask(owner, 'commit', { token: 'seed', revision }), { state: 'unknown' });
  assert.equal(delivery(box, 'seed'), null);
});

test('a session no transcript of which has been found yet takes a manual load and its commit unless a turn is open, one whose transcript cannot be read takes neither', async (t) => {
  const { box } = home(t);
  seeded(box, 'seed');
  const { revision } = box.stored(store => store.getHandoffByToken('seed'));
  const owner = await serving(box);
  // A directory at the transcript's path: found, and no read of it completes.
  mkdirSync(box.transcript('B'));
  await owner.bind('B');
  owner.sessionId = 'B';
  assert.deepEqual(await ask(owner, 'stage', { token: 'seed', manual: { turnOpen: false } }), { state: 'unknown' });
  assert.deepEqual(await ask(owner, 'commit', { token: 'seed', revision }), { state: 'unknown' });
  assert.equal(delivery(box, 'seed'), null);
  await owner.bind('C');
  owner.sessionId = 'C';
  assert.deepEqual(await ask(owner, 'stage', { token: 'seed', manual: { turnOpen: true } }), { failed: { reason: NOT_FRESH } });
  const staged = await ask(owner, 'stage', { token: 'seed', manual: { turnOpen: false } });
  assert.equal(staged.token, 'seed');
  assert.deepEqual(await ask(owner, 'commit', { token: 'seed', revision: staged.revision }), { committed: true });
  assert.equal(delivery(box, 'seed'), 'C');
});

test('a stage that a switch overtakes while it waits is unknown, though the session left has no transcript', async (t) => {
  const { box } = home(t);
  seeded(box, 'seed');
  const owner = await serving(box);
  await owner.bind('C');
  // A has worked. The bind is written behind the stage, which is waiting for C's transcript.
  const staging = owner.request('stage', { sessionId: 'C', token: 'seed', manual: { turnOpen: false } });
  await owner.bind('A');
  assert.deepEqual((await staging).result, { state: 'unknown' });
  assert.equal(delivery(box, 'seed'), null);
});

// The wallet debt the budget of `A` states, once a price is saved over an owner that no Mod request has reached.
async function debtAfterRepricing(t, args) {
  const { box } = home(t, w => [w.user('go'), ...w.read('t1', 'a.js', 'const a = 1;'), ...w.reads('m', 6)]);
  const owner = await serving(box, args);
  const res = await owner.http('/api/pricing', { method: 'POST', body: { readPrice: 1, writePrice: 40 } });
  assert.equal(res.status, 200);
  return (await owner.json('/api/debug/rate-lamp/A')).ledger.walletDebt;
}

test('a repricing is followed by the budget while the owner\'s calibration switch is on, and not otherwise', async (t) => {
  for (const args of [CALIBRATION, AUTO]) {
    const debt = await debtAfterRepricing(t, args);
    assert.ok(Number.isFinite(debt) && debt !== 0, `${args.join(' ')}: ${debt}`);
  }
  assert.equal(await debtAfterRepricing(t, []), undefined);
});

// The wallet interval the dashboard of a new owner over `rig` reads once it has measured the calls written to its end.
async function intervalOf({ box }, setting, added = () => {}) {
  const owner = await serving(box, setting === null ? [] : ['--reminder-cadence', setting]);
  added();
  await step(owner);
  const { rateLamp } = await owner.json('/api/status');
  await owner.end();
  return rateLamp.rentMeter.backstopInterval;
}

test('the reminder cadence of the settings scales the wallet interval of the epoch that locks it, which keeps it under an owner started with another', async (t) => {
  const measured = async (setting) => {
    const rig = home(t);
    return { rig, interval: await intervalOf(rig, setting, () => rig.append(rig.log.reads('w', 58))) };
  };
  const unset = await measured(null);
  const balanced = await measured('Balanced');
  const aggressive = await measured('Most aggressive');
  assert.ok(unset.interval > 0, String(unset.interval));
  assert.equal(balanced.interval, unset.interval);
  assert.equal(aggressive.interval, unset.interval / 2);
  assert.equal(await intervalOf(aggressive.rig, 'Most conservative'), aggressive.interval);
});
