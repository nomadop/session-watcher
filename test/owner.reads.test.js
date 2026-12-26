// What the owner of `owner.js` answers the Mod's reads: the catch-up to a step checkpoint, the handoff a `prepare_handoff` freezes, the refusal
// of tools while a handoff is prepared, the model's tools and the status line it pushes. Each case speaks to a real process over its pipe.
import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, chmodSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';

import { PREPARED_HANDOFF_DENIAL } from '../lib/auto-handoff/ready.js';
import { scoringToolRefusal } from '../lib/auto-handoff/calibration.js';
import { ENTRY_NOTE, MARK_DATA } from '../lib/harness/claude-code/markers.js';
import { NO_HANDOFF_MESSAGE } from '../lib/turn-tool-recovery.js';
import { statusDigest } from '../lib/wire.js';
import { FAST_POLL, ownerHome, until } from './helpers/owner-pipe.js';
import {
  assistantObservation, assistantToolUse, compactSummary, sentNote, toolResult, ts, usage, userMessage,
} from './helpers/transcript-fixtures.js';

const HOLD_GRAMMARS = fileURLToPath(new URL('./helpers/hold-grammars.js', import.meta.url));
const FAIL_CLOSE = fileURLToPath(new URL('./helpers/fail-close.js', import.meta.url));
const SW = 'mcp__session-watcher__';
const AUTO = ['--auto-handoff', '--continue', 'auto'];

const jsonl = rows => rows.map(row => `${JSON.stringify(row)}\n`).join('');

// One session's log, grown row by row along one chain. Each method answers the rows it adds.
function writer(project) {
  let parent = null;
  let n = 0;
  const chained = (entry) => { parent = entry.uuid; return entry; };
  const next = () => { n += 1; return n; };
  return {
    user(text, extra = {}) {
      const at = next();
      return chained(userMessage({ uuid: `u${at}`, parentUuid: parent, text, timestamp: ts(at % 60), extra }));
    },
    // A call of `name` and its result, the call a measured model request.
    call(toolUseId, name, input, content = 'ok') {
      const at = next();
      const use = chained(assistantToolUse({
        uuid: `a${at}`, parentUuid: parent, messageId: `m${at}`, toolUseId, name, input, timestamp: ts(at % 60),
        usage: usage({ input: 2, output: 40, cacheRead: 40_000 + at * 1_000, cacheWrite: 1_000 }),
      }));
      return [use, chained(toolResult({ uuid: `r${at}`, parentUuid: use.uuid, toolUseId, content }))];
    },
    read(toolUseId, file, line) {
      return this.call(toolUseId, 'Read', { file_path: join(project, file) }, `1\t${line}`);
    },
    skeleton(toolUseId = 'skel') {
      return this.call(toolUseId, `${SW}get_turn_skeleton`, {});
    },
    note(rowUuid, name) {
      return chained(sentNote({ rowUuid, parentUuid: parent, name, data: MARK_DATA, text: 'note', timestamp: ts(1) }));
    },
    // A boundary of a compaction, its summary row a root of its own.
    compact() {
      const at = next();
      const boundary = { type: 'system', subtype: 'compact_boundary', uuid: `b${at}`, parentUuid: null, isSidechain: false, timestamp: ts(at % 60) };
      parent = boundary.uuid;
      return [boundary, chained({ ...compactSummary({ uuid: `s${at}`, timestamp: ts(at % 60) }), parentUuid: boundary.uuid })];
    },
    from(uuid) { parent = uuid; },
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

async function serving(box, options) {
  const owner = box.start('A', options);
  await owner.ready();
  return owner;
}

const tool = async (owner, name, input = {}, checkpoint = []) => {
  const reply = await owner.request('tool', { sessionId: owner.sessionId, name: `${SW}${name}`, input, checkpoint });
  assert.equal(reply.error, undefined, reply.error?.message);
  return reply.result;
};
const answered = async (...args) => {
  const reply = await tool(...args);
  assert.equal(reply.deny, undefined, reply.deny);
  return reply.result;
};
const prepare = async (owner, checkpoint = [], input = { summary: 'the state' }) => JSON.parse(await answered(owner, 'prepare_handoff', input, checkpoint));
const guard = async (owner, toolName, checkpoint = []) => (await owner.request('guard', { sessionId: owner.sessionId, toolName, checkpoint })).result;

// The files of the handoff `token` names, and how many handoffs the Store holds.
const keptBy = (box, token) => {
  const { pathsToKeep } = box.stored(store => store.getHandoffByToken(token));
  return ['a.js', 'b.js', 'c.js'].filter(file => pathsToKeep.includes(file));
};
const handoffs = box => box.stored(store => store._db.prepare('SELECT COUNT(*) AS n FROM handoff').get().n);
const unavailable = { status: 'error', error: 'checkpoint_unavailable', retryable: true };
const refusedFor = ({ status, error, retryable }) => ({ status, error, retryable });

test('a checkpoint whose result rows are not all written is waited for, and the handoff takes what they brought', async (t) => {
  const { box, log, append } = home(t);
  const owner = await serving(box);
  const [use, result] = log.read('t2', 'b.js', 'const b = 2;');
  append(use);
  const prepared = prepare(owner, ['t1', 't2']);
  await sleep(150);
  append(result);
  const reply = await prepared;
  assert.equal(reply.status, 'ready');
  assert.deepEqual(keptBy(box, reply.load_token), ['a.js', 'b.js']);
});

test('a checkpoint that never arrives within the wait refuses the prepare with nothing stored, the other tools unaffected', async (t) => {
  const { box } = home(t);
  const owner = await serving(box);
  const started = performance.now();
  assert.deepEqual(refusedFor(await prepare(owner, ['t1', 'never'])), unavailable);
  assert.ok(performance.now() - started >= 500, 'the wait is taken before the refusal');
  assert.equal(handoffs(box), 0);
  assert.match(await answered(owner, 'get_bucket_summary'), /a\.js/);
});

test('the Source is read to its end, not to the rows of the checkpoint: a compaction written behind them opens a new epoch', async (t) => {
  const { box, log, append } = home(t);
  // No fast poll: the tick has not read what is written from here on.
  const owner = await serving(box, { preload: [] });
  append(log.skeleton(), log.compact(), log.read('t2', 'b.js', 'const b = 2;'));
  const reply = await prepare(owner, ['t1']);
  assert.equal(reply.status, 'ready');
  assert.deepEqual(keptBy(box, reply.load_token), ['b.js'], 'the pause of the closed epoch freezes nothing');
});

test('a result on a branch a rewind left has arrived all the same', async (t) => {
  const { box, log, append } = home(t);
  append(log.read('t2', 'b.js', 'const b = 2;'));
  log.from('u1');
  append(log.user('again'), log.read('t3', 'c.js', 'const c = 3;'));
  const owner = await serving(box);
  const reply = await prepare(owner, ['t1', 't2', 't3']);
  assert.equal(reply.status, 'ready');
  assert.deepEqual(keptBy(box, reply.load_token), ['c.js']);
});

test('a result only an api-request-blob row repeats has not arrived', async (t) => {
  const { box, append } = home(t);
  append({
    type: 'api-request-blob', hash: 'h1',
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't2', content: 'ok' }] },
  });
  const owner = await serving(box);
  assert.deepEqual(refusedFor(await prepare(owner, ['t2'])), unavailable);
  assert.equal(handoffs(box), 0);
});

test('a Source that cannot be read is retried within the wait, and is never taken as read to its end', async (t) => {
  const { box, path } = home(t);
  const owner = await serving(box);
  chmodSync(path, 0o000);
  assert.deepEqual(refusedFor(await prepare(owner, [])), unavailable);
  assert.deepEqual(await guard(owner, 'Read'), { allow: true });
  const prepared = prepare(owner, ['t1']);
  await sleep(150);
  chmodSync(path, 0o644);
  assert.equal((await prepared).status, 'ready');
});

test('a frame in flight is waited for before the Source is read on', async (t) => {
  const { box, log, append } = home(t, w => [w.user('go'), w.call('t1', 'Bash', { command: 'ls' })]);
  const owner = await serving(box, { preload: [FAST_POLL, HOLD_GRAMMARS] });
  // The request behind the read is valued with c.js held, so its frame waits for the grammar.
  append(log.read('t2', 'c.js', 'const c = 3;'), log.call('t3', 'Bash', { command: 'ls' }));
  await until(() => owner.stderr.includes('[gate] held'), 'a frame waiting for its grammar');
  assert.deepEqual(refusedFor(await prepare(owner, ['t2'])), unavailable);
  const prepared = prepare(owner, ['t2']);
  await sleep(100);
  owner.child.kill('SIGUSR2');
  const reply = await prepared;
  assert.equal(reply.status, 'ready');
  assert.deepEqual(keptBy(box, reply.load_token), ['c.js']);
});

test('a catch-up whose read fails the session refuses the prepare with nothing stored, though the rows of the checkpoint were read', async (t) => {
  const { box, log, append } = home(t);
  // No fast poll: the fault is left to the read the prepare makes.
  const owner = await serving(box, { preload: [FAIL_CLOSE] });
  append(log.skeleton());
  owner.child.kill('SIGUSR2');
  await until(() => owner.stderr.includes('[fail-close] armed'), 'the fault armed');
  assert.deepEqual(refusedFor(await prepare(owner, ['t1', 'skel'])), unavailable);
  assert.equal(handoffs(box), 0);
});

test('a handoff prepared in a pause keeps what the log held before the skeleton was proposed, on a cold owner\'s first request too', async (t) => {
  const { box } = home(t, w => [w.user('go'), ...w.read('t1', 'a.js', 'const a = 1;'), ...w.skeleton(), ...w.read('t2', 'b.js', 'const b = 2;')]);
  const owner = await serving(box);
  const reply = await prepare(owner, []);
  assert.equal(reply.status, 'ready');
  assert.deepEqual(keptBy(box, reply.load_token), ['a.js']);
});

test('a prepare right behind the skeleton freezes it, though no poll has read it', async (t) => {
  const { box, log, append } = home(t);
  const owner = await serving(box, { preload: [] });
  append(log.skeleton(), log.read('t2', 'b.js', 'const b = 2;'));
  const reply = await prepare(owner, ['skel']);
  assert.equal(reply.status, 'ready');
  assert.deepEqual(keptBy(box, reply.load_token), ['a.js']);
});

test('two prepares at once each wait for their own checkpoint', async (t) => {
  const { box } = home(t);
  const owner = await serving(box);
  const [waiting, arrived] = await Promise.all([prepare(owner, ['never']), prepare(owner, ['t1'])]);
  assert.deepEqual(refusedFor(waiting), unavailable);
  assert.equal(arrived.status, 'ready');
  assert.equal(handoffs(box), 1);
});

test('while an owned handoff is prepared, every tool but SW\'s own prepare_handoff is refused; with no view, no auto continuation or the switch off, none is', async (t) => {
  const { box, log, path, append } = home(t, w => [w.user('go'), w.note('entry', ENTRY_NOTE)]);
  const owner = await serving(box, { args: AUTO });
  assert.deepEqual(await guard(owner, 'Read'), { allow: true });
  const reply = await answered(owner, 'prepare_handoff', { summary: 'the state' });
  append(log.call('p1', `${SW}prepare_handoff`, { summary: 'the state' }, [{ type: 'text', text: reply }]));
  const denied = { allow: false, text: PREPARED_HANDOFF_DENIAL };
  assert.deepEqual(await guard(owner, 'Read', ['p1']), denied);
  assert.deepEqual(await guard(owner, `${SW}get_bucket_summary`, ['p1']), denied);
  assert.deepEqual(await guard(owner, 'mcp__other__prepare_handoff', ['p1']), denied);
  assert.deepEqual(await guard(owner, `${SW}prepare_handoff`, ['p1']), { allow: true });
  chmodSync(path, 0o000);
  assert.deepEqual(await guard(owner, 'Read', ['p1']), { allow: true });
  chmodSync(path, 0o644);
  await owner.end();

  for (const args of [['--auto-handoff', '--continue', 'none'], ['--continue', 'auto']]) {
    const other = await serving(box, { args });
    assert.deepEqual(await guard(other, 'Read', ['p1']), { allow: true }, args.join(' '));
    await other.end();
  }
});

test('the model\'s tools answer over the bound session', async (t) => {
  const { box } = home(t);
  const owner = await serving(box);
  const status = JSON.parse(await answered(owner, 'watcher_status'));
  assert.deepEqual([status.running, status.url, status.sessionId, status.reading.L], [true, owner.url(''), 'A', 42_000]);
  assert.match(await answered(owner, 'get_bucket_summary'), /session_id: A[\s\S]*a\.js/);
  assert.match(await answered(owner, 'get_score_candidates'), /a\.js/);
  assert.deepEqual(JSON.parse(await answered(owner, 'apply_scores', { scores: { 'a.js': 'N' } })), { changed: true });
  assert.equal(JSON.parse(await answered(owner, 'apply_scores', { scores: { 'nope.js': 'N' } })).error, 'invalid_scores');
  assert.deepEqual(JSON.parse(await answered(owner, 'prepare_handoff', { paths: [] })).error, 'unknown_parameters');
  const skeleton = JSON.parse(await answered(owner, 'get_turn_skeleton'));
  assert.equal(typeof skeleton.snapshot_id, 'string');
  assert.equal(JSON.parse(await answered(owner, 'submit_turn_notes', { snapshot_id: 'stale' })).committed, false);
  for (const [name, input] of [['history_notes', {}], ['history_grep', { q: 'x' }], ['history_locate', { q: 'x' }]]) {
    assert.deepEqual(await tool(owner, name, input), { deny: NO_HANDOFF_MESSAGE }, name);
  }
  assert.equal(typeof await answered(owner, 'history_topics', { query: 'x' }), 'string');
  assert.equal(JSON.parse(await answered(owner, 'lineage_headlines', { k: '1' })).error, 'no_handoff_loaded');
  assert.equal((await owner.request('tool', { sessionId: 'A', name: 'load_handoff', input: {} })).error.code, 'unknown_method');
});

test('an input the tool\'s declaration refuses is denied, naming the parameter, with nothing stored', async (t) => {
  const { box } = home(t);
  const owner = await serving(box);
  const { load_token: token } = await prepare(owner, ['t1']);
  const replies = [
    await tool(owner, 'prepare_handoff', { load_token: token, next_task: { unexpected: 'a task' } }, ['t1']),
    await tool(owner, 'prepare_handoff', { load_token: [token], summary: 'revised' }, ['t1']),
    await tool(owner, 'submit_turn_notes'),
  ];
  const { summary, nextTask } = box.stored(store => store.getHandoffByToken(token));
  assert.deepEqual(
    { named: replies.map(reply => reply.deny?.match(/"(next_task|load_token|snapshot_id)"/)?.[1]), stored: [handoffs(box), summary, nextTask] },
    { named: ['next_task', 'load_token', 'snapshot_id'], stored: [1, 'the state', null] },
  );
});

test('with the calibration on, the scoring tools answer its refusal and the Dashboard\'s Apply is taken', async (t) => {
  const { box } = home(t);
  for (const args of [['--bucket-score-calibration'], AUTO]) {
    const owner = await serving(box, { args });
    const refusal = { deny: scoringToolRefusal(true) };
    assert.deepEqual(await tool(owner, 'get_score_candidates'), refusal);
    assert.deepEqual(await tool(owner, 'apply_scores', { scores: { 'a.js': 'N' } }), refusal);
    const res = await owner.http('/api/user-overrides', { method: 'POST', body: { scores: { [join(box.project, 'a.js')]: 'N' } } });
    assert.equal(res.status, 200);
    await owner.end();
  }
});

test('a history tool reads a session whose stored path no longer opens from the project directory that now holds it', async (t) => {
  const { box } = home(t);
  writeFileSync(box.transcript('source'), jsonl([userMessage({ uuid: 'u1', text: 'the walnut plan', timestamp: ts(1) })]));
  const owner = await serving(box);
  box.stored((store) => {
    store.insertHandoff({
      sessionId: 'source', segment: 0, loadToken: 'seed', createdAt: Date.now(), pathsToKeep: '[]', summary: 'walnut', summaryTokens: 1,
      projectId: null, transcriptPath: join(box.projects, 'worktree', 'source.jsonl'),
    });
    store.deliverHandoffByToken('seed', { sessionId: 'A' });
  });
  assert.match(await answered(owner, 'history_grep', { q: 'walnut' }), /the walnut plan/);
});

const statusLines = owner => owner.pushes.filter(push => push.push === 'statusLine');
// The reading `/api/status` gives now, as the push carries it.
const readingOf = async owner => {
  const status = await (await owner.http('/api/status')).json();
  const { mf, rentMeter } = status.rateLamp;
  return { ...statusDigest(status), mf: mf ?? null, laps: rentMeter.backstopLapCount, hot: rentMeter.depthHot, port: owner.hello.port };
};

test('the status line\'s reading is pushed when it changes, and again after a switch though the new session reads the same', async (t) => {
  const { box, log, append, path } = home(t);
  writeFileSync(box.transcript('B'), jsonl(writer(box.project).read('t1', 'a.js', 'const a = 1;')));
  writeFileSync(path, jsonl(writer(box.project).read('t1', 'a.js', 'const a = 1;')));
  const owner = await serving(box);
  await until(() => statusLines(owner).length === 1, 'the first line');
  await sleep(300);
  assert.equal(statusLines(owner).length, 1, 'a reading that does not change is not pushed');
  const [first] = statusLines(owner);
  assert.deepEqual([first.sessionId, first.reading], ['A', await readingOf(owner)]);

  await owner.bind('B');
  await until(() => statusLines(owner).length === 2, 'the line of the session switched to');
  const [, second] = statusLines(owner);
  assert.deepEqual([second.sessionId, second.reading], ['B', first.reading]);
  await owner.bind('A');
  await until(() => statusLines(owner).length === 3, 'the line after the switch back');

  log.from('r1');
  for (let i = 2; i < 60; i += 1) append(log.read(`t${i}`, 'a.js', 'const a = 1;'));
  await until(() => statusLines(owner).at(-1).reading.alert !== null, 'the wallet reminder', 5_000);
  const last = statusLines(owner).at(-1);
  assert.match(last.reading.alert, /Carry rent reminder/);
  assert.deepEqual(last.reading, await readingOf(owner));
});

test('a bind of the session already bound has its status line pushed again, the Mod having cleared the one it drew', async (t) => {
  const { box, path } = home(t);
  writeFileSync(path, jsonl(writer(box.project).read('t1', 'a.js', 'const a = 1;')));
  const owner = await serving(box);
  await until(() => statusLines(owner).length === 1, 'the first line');

  assert.deepEqual(await owner.bind('A'), { ok: true, noop: true });
  await until(() => statusLines(owner).length === 2, 'the line pushed again', 3_000);
  const [first, second] = statusLines(owner);
  assert.deepEqual(second, first);
});
