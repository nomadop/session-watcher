// The model tools of the Claude Code Mod (`hooks/register.js`): their calls relayed to the owner with the step checkpoint, and the refusal of
// tool calls while a handoff is prepared. Each case drives the Mod through `helpers/cc-mod-host.js` with an owner it speaks for; the last runs the
// built Mod against the built owner over a real pipe.
import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, writeFileSync } from 'node:fs';

import { PREPARED_HANDOFF_DENIAL } from '../lib/auto-handoff/ready.js';
import { ENTRY_NOTE, MARK_DATA } from '../lib/harness/claude-code/markers.js';
import { OWNER_EXIT } from '../lib/harness/claude-code/owner-rpc.js';
import { BUILT_MOD, modHost, realChild, settle } from './helpers/cc-mod-host.js';
import { ownerHome, until } from './helpers/owner-pipe.js';
import { assistantToolUse, sentNote, toolResult, ts, usage, userMessage } from './helpers/transcript-fixtures.js';

const SW = 'mcp__session-watcher__';
const ON = { autoHandoff: true, bucketScoreCalibration: false };

// A Mod whose owner has said `hello`.
async function serving(t) {
  const host = modHost();
  t.after(() => host.unload());
  const mod = await host.load(ON);
  await host.start();
  host.child.hello();
  await settle();
  return { host, mod, owner: host.child };
}

// One call of a tool the Mod did not register, its guard answered `decision`: what the call was answered and what the guard was asked.
async function called(host, tool, options = {}, decision = { allow: true }) {
  const owner = host.child;
  const nth = owner.requests('guard').length + 1;
  const reply = host.toolCall(tool, options);
  const request = await owner.received('guard', nth);
  owner.answer(request, decision);
  return { reply: await reply, asked: request.params };
}

// The checkpoint the next call of the main loop is guarded at; the call is one of the step it is made in.
let probes = 0;
const checkpointNow = async host => (await called(host, 'Probe', { id: `probe-${probes += 1}` })).asked.checkpoint;

// One step of the main loop the owner has nothing to do at.
async function idleStep(host) {
  const owner = host.child;
  const nth = owner.requests('step').length + 1;
  const done = host.step();
  owner.answer(await owner.received('step', nth), { do: 'done' });
  await done;
}

// One call of a tool the Mod registered, its guard allowing it and its run answered `answer`.
async function ownCalled(host, name, options, answer) {
  const owner = host.child;
  const [guards, runs] = [owner.requests('guard').length + 1, owner.requests('tool').length + 1];
  const reply = host.toolCall(`${SW}${name}`, options);
  owner.answer(await owner.received('guard', guards), { allow: true });
  const request = await owner.received('tool', runs);
  owner.answer(request, answer);
  return { reply: await reply, asked: request.params };
}

test('a call of a model tool is run by the owner, which answers its result or its denial', async (t) => {
  const { host, owner } = await serving(t);
  const answered = await ownCalled(host, 'history_grep', { id: 't1', input: { q: 'x', range: 'S1' } }, { result: 'two rows' });
  assert.deepEqual(answered.asked, { name: `${SW}history_grep`, input: { q: 'x', range: 'S1' }, checkpoint: [], sessionId: 'A' });
  assert.deepEqual(answered.reply, { result: 'two rows' });
  const denied = await ownCalled(host, 'submit_turn_notes', { id: 't2' }, { deny: 'snapshot_id: Required' });
  assert.deepEqual(denied.reply, { deny: 'snapshot_id: Required' });

  // A subagent's call is run as any other: only the guard and the checkpoint leave it out.
  const nth = owner.requests('tool').length + 1;
  const reply = host.toolCall(`${SW}watcher_status`, { id: 's1', agentId: 'sub' });
  owner.answer(await owner.received('tool', nth), { result: 'status' });
  assert.deepEqual(await reply, { result: 'status' });
});

test('a model tool call an owner does not answer is denied with the retryable text, and past a retirement with the status line\'s notice', async (t) => {
  const host = modHost();
  t.after(() => host.unload());
  const mod = await host.load(ON);
  await host.start();
  const unready = { deny: mod.OWNER_UNREADY_DENIAL };
  assert.deepEqual(await host.toolCall(`${SW}watcher_status`, { id: 't1' }), unready, 'before hello');
  assert.deepEqual(host.child.sent, []);

  host.child.hello();
  await settle();
  assert.deepEqual((await ownCalled(host, 'watcher_status', { id: 't2' }, { state: 'unknown' })).reply, unready, 'a session not aligned');
  const nth = host.child.requests('tool').length + 1;
  const reply = host.toolCall(`${SW}watcher_status`, { id: 't3', agentId: 'sub' });
  host.child.refuse(await host.child.received('tool', nth), { code: 'internal', message: 'boom' });
  assert.deepEqual(await reply, unready, 'an owner that answers an error');
  host.child.exit(1);
  await settle();
  assert.deepEqual(await host.toolCall(`${SW}watcher_status`, { id: 't4' }), { deny: mod.PIPE_STOPPED_NOTICE }, 'a retired pipe');
});

test('a model tool call whose wait ends in the pipe\'s retirement is told the notice of the exit code', async (t) => {
  const { host, mod, owner } = await serving(t);
  const running = host.toolCall(`${SW}watcher_status`, { id: 't1', agentId: 'sub' });
  await owner.received('tool');
  owner.exit(OWNER_EXIT.LOCK_TIMEOUT);
  assert.deepEqual(await running, { deny: mod.LOCK_TIMEOUT_NOTICE });
  assert.deepEqual(await host.toolCall(`${SW}watcher_status`, { id: 't2', agentId: 'sub' }), { deny: mod.LOCK_TIMEOUT_NOTICE });
});

test('a guard past its deadline behind a tool still running lets its call go on, and the pipe stays', async (t) => {
  const { host, mod, owner } = await serving(t);
  const running = host.toolCall(`${SW}history_grep`, { id: 't1', input: { q: 'x' } });
  owner.answer(await owner.received('guard'), { allow: true });
  const tool = await owner.received('tool');
  const read = host.toolCall('Read', { id: 't2' });
  const guard = await owner.received('guard', 2);
  await host.clock.advance(mod.REQUEST_DEADLINE_MS);
  assert.deepEqual(await read, { result: 'ran' });
  owner.answer(tool, { result: 'two rows' });
  assert.deepEqual(await running, { result: 'two rows' });

  owner.answer(guard, { allow: false, text: PREPARED_HANDOFF_DENIAL });
  assert.deepEqual((await ownCalled(host, 'watcher_status', { id: 't3' }, { result: 'status' })).reply, { result: 'status' });
  assert.equal(await host.statusLine(), 'engine');
  assert.deepEqual(host.logs.map(({ to }) => to), ['debug']);
});

test('the checkpoint is the main loop\'s calls of the step before: both of a parallel pair, a refused, a thrown and a failed one, no subagent\'s and no plugin\'s', async (t) => {
  const { host, owner } = await serving(t);
  await idleStep(host);
  const guardsBefore = owner.requests('guard').length;
  const pair = [host.toolCall('Read', { id: 't1' }), host.toolCall('Grep', { id: 't2' })];
  for (const request of [await owner.received('guard', guardsBefore + 1), await owner.received('guard', guardsBefore + 2)]) {
    owner.answer(request, { allow: true });
  }
  await Promise.all(pair);
  await called(host, 'Bash', { id: 't3' }, { allow: false, text: 'refused' });
  await assert.rejects(called(host, 'Bash', { id: 't4', ran: async () => { throw new Error('broke'); } }), /broke/);
  // An input the tool's own schema refuses is answered without the tool running, as an error.
  await called(host, 'Read', { id: 't5', ran: async () => ({ result: 'InputValidationError', text: 'InputValidationError', isError: true }) });

  const unguarded = owner.requests('guard').length;
  const others = [
    host.toolCall('Bash', { id: 's1', agentId: 'sub' }),
    host.toolCall('Bash', { id: 'p1', origin: 'another' }),
    // A command's own question to the user is a plugin's call, not the model's.
    host.toolCall('AskUserQuestion', { id: 'q1', origin: 'session-watcher' }),
  ];
  await settle();
  assert.equal(owner.requests('guard').length, unguarded, 'no guard is asked of a call that is not the main loop\'s');
  assert.deepEqual(await Promise.all(others), others.map(() => ({ result: 'ran' })));

  await host.step({ agentId: 'sub' });
  await host.complete({ agentId: 'sub' });
  const prepared = await ownCalled(host, 'prepare_handoff', { id: 't6', input: { summary: 's' } }, { result: 'ready' });
  assert.deepEqual(prepared.asked.checkpoint, [], 'the step is not over: nothing of it yet');

  await idleStep(host);
  const sealed = ['t1', 't2', 't3', 't4', 't5', 't6'];
  const next = await ownCalled(host, 'prepare_handoff', { id: 't7', input: { summary: 's' } }, { result: 'ready' });
  assert.deepEqual(next.asked.checkpoint, sealed);
  assert.deepEqual(owner.requests('guard').at(-1).params.checkpoint, sealed);
});

test('a step that recorded no call keeps the checkpoint before it, and the end of a turn takes the calls recorded as a step does', async (t) => {
  const { host } = await serving(t);
  await called(host, 'Read', { id: 't1' });
  await idleStep(host);
  // A call of no tool that exists raises no tool hook, so its step records nothing.
  await idleStep(host);
  await idleStep(host);
  assert.deepEqual(await checkpointNow(host), ['t1']);
  await idleStep(host);
  await called(host, 'Read', { id: 't2' });
  // A call refused at its dialog has no step after it, only the end of the turn.
  await host.complete({ reason: 'answer' });
  assert.deepEqual(await checkpointNow(host), ['t2']);
});

test('a switch empties the checkpoint, and a call begun before it that ends after it is not recorded', async (t) => {
  const { host, owner } = await serving(t);
  await called(host, 'Read', { id: 't1' });
  await idleStep(host);
  const { promise, resolve } = Promise.withResolvers();
  const slow = called(host, 'Bash', { id: 't2', ran: () => promise });
  await settle();

  const switched = host.emit('session.load', { id: 'B' }, host.core);
  owner.answer(await owner.received('bind'), { ok: true });
  await switched;
  resolve({ result: 'ran' });
  await slow;

  await idleStep(host);
  const probe = await called(host, 'Probe', { id: 'b1' });
  assert.deepEqual([probe.asked.sessionId, probe.asked.checkpoint], ['B', []]);
});

test('a refused call is answered the owner\'s text and does not run, the owner asked by the name the call bears', async (t) => {
  const { host } = await serving(t);
  let ran = 0;
  const run = async () => { ran += 1; return { result: 'ran' }; };
  for (const tool of ['Bash', 'mcp__other__prepare_handoff', `${SW}get_bucket_summary`]) {
    const { reply, asked } = await called(host, tool, { id: tool, ran: run }, { allow: false, text: PREPARED_HANDOFF_DENIAL });
    assert.deepEqual(reply, { deny: PREPARED_HANDOFF_DENIAL }, tool);
    assert.equal(asked.toolName, tool);
  }
  assert.equal(ran, 0);
  assert.equal(host.child.requests('tool').length, 0, 'a refused model tool is not run by the owner');
  assert.equal((await called(host, 'Bash', { id: 'allowed', ran: run })).reply.result, 'ran');
  assert.equal(ran, 1);
});

test('a call passes where no decision can be had, and a failure to ask is logged', async (t) => {
  const host = modHost();
  t.after(() => host.unload());
  await host.load(ON);
  await host.start();
  const passed = { result: 'ran' };
  assert.deepEqual(await host.toolCall('Read', { id: 't1' }), passed, 'before hello');

  host.child.hello();
  await settle();
  assert.deepEqual((await called(host, 'Read', { id: 't2' }, { state: 'unknown' })).reply, passed, 'a view the owner cannot read');

  const logged = () => host.logs.filter(({ text }) => text.startsWith('guard of Read')).map(({ to }) => to);
  const nth = host.child.requests('guard').length + 1;
  const refused = host.toolCall('Read', { id: 't3' });
  host.child.refuse(await host.child.received('guard', nth), { code: 'internal', message: 'boom' });
  assert.deepEqual(await refused, passed);
  assert.deepEqual(logged(), ['debug']);

  const id = host.$.session.id;
  host.$.session.id = async () => { throw new Error('session.id refused'); };
  assert.deepEqual(await host.toolCall('Read', { id: 't4' }), passed);
  assert.deepEqual(logged(), ['debug', 'debug']);
  host.$.session.id = id;

  host.child.exit(1);
  await settle();
  assert.deepEqual(await host.toolCall('Read', { id: 't5' }), passed, 'a retired pipe');
});

test('through the built Mod and owner, a prepared handoff refuses every tool but its revision', async (t) => {
  const box = ownerHome();
  const host = modHost({ entry: BUILT_MOD, spawnChild: realChild, clock: 'real', env: box.env(), cwd: box.project });
  t.after(async () => { await host.unload(); await host.child?.exited; await box.close(); });
  const path = box.transcript('A');
  const jsonl = rows => rows.map(row => `${JSON.stringify(row)}\n`).join('');
  const go = userMessage({ uuid: 'u1', parentUuid: null, text: 'go', timestamp: ts(1) });
  const entry = sentNote({ rowUuid: 'entry', parentUuid: 'u1', name: ENTRY_NOTE, data: MARK_DATA, text: 'note', timestamp: ts(2) });
  writeFileSync(path, jsonl([go, entry]));

  const mod = await host.load(ON);
  await host.start();
  await until(() => mod.enabled(), 'hello');
  const input = { summary: 'the state' };
  const prepared = await host.toolCall(`${SW}prepare_handoff`, { id: 'p1', input });
  assert.equal(JSON.parse(prepared.result).status, 'ready');

  const use = assistantToolUse({
    uuid: 'a1', parentUuid: entry.uuid, messageId: 'm1', toolUseId: 'p1', name: `${SW}prepare_handoff`, input, timestamp: ts(3),
    usage: usage({ input: 2, output: 40, cacheRead: 40_000, cacheWrite: 1_000 }),
  });
  appendFileSync(path, jsonl([use, toolResult({ uuid: 'r1', parentUuid: 'a1', toolUseId: 'p1', content: [{ type: 'text', text: prepared.result }] })]));
  await host.step();

  let ran = 0;
  const run = async () => { ran += 1; return { result: 'ran' }; };
  for (const tool of ['Read', 'mcp__other__prepare_handoff', `${SW}watcher_status`]) {
    assert.deepEqual(await host.toolCall(tool, { id: tool, ran: run }), { deny: PREPARED_HANDOFF_DENIAL }, tool);
  }
  assert.equal(ran, 0);
  const revised = await host.toolCall(`${SW}prepare_handoff`, { id: 'p2', input: { load_token: JSON.parse(prepared.result).load_token } });
  assert.equal(JSON.parse(revised.result).status, 'ready');
});
