// The turn step of the Claude Code Mod (`hooks/register.js`): the exchange with the owner's `step`, its instructions carried out and reported.
// Each case drives the Mod through `helpers/cc-mod-host.js` with an owner it speaks for; the last two run the built Mod against the built owner
// over a real pipe, the Mod's appends landing in the transcript.
import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { autoEntryText } from '../dsh/src/skills.js';
import { GATE_TAIL, GATE_TAIL_STRICT } from '../lib/auto-handoff/gate.js';
import { ENTRY_NOTE, MARK_DATA, RECORD_ROW } from '../lib/harness/claude-code/markers.js';
import { CHECKPOINT_WAIT_MS } from '../lib/constants.js';
import { BUILT_MOD, modHost, realChild, settle } from './helpers/cc-mod-host.js';
import { ownerHome, until } from './helpers/owner-pipe.js';
import { assistantToolUse, recordRow, sentNote, toolResult, ts, usage, userMessage } from './helpers/transcript-fixtures.js';

const ON = { autoHandoff: true, bucketScoreCalibration: false };
const USAGE = { input_tokens: 2, output_tokens: 4, cache_read_input_tokens: 100, cache_creation_input_tokens: 0 };
const answered = text => ({ isAnswered: true, text, usage: USAGE });
const alerts = [1, 2].map(lap => ({ name: 'wallet-alert', v: 1, data: { epoch: 0, lap, lamp: 'white' } }));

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

// The next request of the step the owner has not been asked before.
const stepped = owner => owner.received('step', (owner.stepsRead = (owner.stepsRead ?? 0) + 1));

// Answers the step's next request with each instruction in turn, and answers the params of each request.
async function instruct(owner, ...instructions) {
  const asked = [];
  for (const instruction of instructions) {
    const request = await stepped(owner);
    asked.push(request.params);
    owner.answer(request, instruction);
  }
  return asked;
}

const appendsOf = host => host.events.flatMap(event => (event.append === undefined ? [] : [event.append]));
const kindsOf = host => host.events.map(event => Object.keys(event)[0]);
const debugLog = host => host.logs.filter(({ to }) => to === 'debug').map(({ text }) => text).join('\n');

test('a step is a chain of requests: each instruction is carried out and reported, all of it before the model request', async (t) => {
  const { host, owner } = await serving(t);
  // One call of the step before, which is this step's checkpoint.
  const call = host.toolCall('Read', { id: 'c1' });
  owner.answer(await owner.received('guard'), { allow: true });
  await call;
  host.fork = async () => answered('DO HANDOFF');
  const verdict = { name: 'call', v: 1, data: { purpose: 'handoff-gate', gateVerdict: { alertSeq: 3, decision: 'HANDOFF' } } };

  const done = host.step();
  const [opened, recorded, asked, judged, entered] = await instruct(owner,
    { do: 'record', records: alerts },
    { do: 'ask', purpose: 'handoff-gate', tail: 'the question' },
    { do: 'record', records: [verdict] },
    { do: 'entry', text: 'the entry\n' },
    { do: 'done' });
  await done;

  const carried = { turnId: 'turn', checkpoint: ['c1'], stopped: false, sessionId: 'A' };
  assert.deepEqual(opened, carried);
  const [first, second, third, entry] = appendsOf(host);
  assert.deepEqual(first, { type: 'system', name: RECORD_ROW, content: [], data: alerts[0] });
  assert.deepEqual(second.data, alerts[1]);
  assert.deepEqual(third, { type: 'system', name: RECORD_ROW, content: [], data: verdict });
  assert.deepEqual(entry, { type: 'user', name: ENTRY_NOTE, content: [{ type: 'text', text: 'the entry\n' }], data: MARK_DATA });
  const [a, b, f, c, d] = host.events.map((_, i) => `row-${i + 1}`);
  assert.deepEqual(recorded, { ...carried, appended: [{ uuid: a }, { uuid: b }] });
  assert.deepEqual(asked, { ...carried, answer: { kind: 'answered', text: 'DO HANDOFF' } });
  assert.deepEqual(judged, { ...carried, appended: [{ uuid: c }] });
  assert.deepEqual(entered, { ...carried, appended: [{ uuid: d }] });
  assert.deepEqual(host.events.find(event => event.fork !== undefined).fork, { prompt: 'the question' }, String(f));
  assert.deepEqual(kindsOf(host), ['append', 'append', 'fork', 'append', 'append', 'request']);
});

test('an append is reported as it was answered, deny only where it was denied, and the Mod appends none of them again', async (t) => {
  const { host, owner } = await serving(t);
  const answers = [async () => ({ uuid: 'r1' }), async () => ({ deny: 'another mod' }), async () => { throw new Error('the reply was lost'); }];
  host.append = () => answers.shift()();
  const done = host.step();
  const [, reported] = await instruct(owner, { do: 'record', records: [...alerts, alerts[0]] }, { do: 'done' });
  await done;
  assert.deepEqual(reported.appended, [{ uuid: 'r1' }, { deny: 'another mod' }, { error: 'the reply was lost' }]);
  assert.equal(appendsOf(host).length, 3);
});

test('what the fork came to is reported as answered, failed or skipped', async (t) => {
  const { host, owner } = await serving(t);
  const failed = (reason, cancelled) => ({ kind: 'failed', reason, usage: USAGE, cancelled });
  for (const [result, reported] of [
    [answered('{"scores": {}}'), { kind: 'answered', text: '{"scores": {}}' }],
    [{ isAnswered: false, reason: 'nothing-to-fork' }, { kind: 'skipped', reason: 'nothing-to-fork' }],
    [{ isAnswered: false, reason: 'api-error', status: 529, error: 'overloaded', usage: USAGE }, failed('api-error', false)],
    [{ isAnswered: false, reason: 'empty-reply', usage: USAGE }, failed('empty-reply', false)],
    [{ isAnswered: false, reason: 'aborted', usage: USAGE }, failed('aborted', true)],
    [new Error('refused'), { kind: 'failed', reason: 'refused', cancelled: false }],
  ]) {
    host.fork = async () => { if (result instanceof Error) throw result; return result; };
    const done = host.step();
    const [, asked] = await instruct(owner, { do: 'ask', purpose: 'bucket-score', tail: 'tail' }, { do: 'done' });
    await done;
    assert.deepEqual(asked.answer, reported, JSON.stringify(reported));
  }
});

test('a failed gate ends the turn unless it is ending already, the user told of the end it made, its failure logged, and the step goes on', async (t) => {
  const { host, mod, owner } = await serving(t);
  const shown = () => host.logs.filter(({ to }) => to === 'transcript').map(({ text }) => text);
  const run = async (instruction) => {
    host.events.length = 0;
    const done = host.step();
    await instruct(owner, instruction);
    await done;
    return host.events;
  };
  assert.deepEqual(await run({ do: 'abort', failure: 'the reply decides nothing', cancelled: false }), [{ abort: { turnId: 'turn' } }, { request: 0 }]);
  assert.match(debugLog(host), /the reply decides nothing/);
  assert.deepEqual(shown(), [mod.GATE_FAILED_NOTICE]);
  assert.deepEqual(await run({ do: 'abort', failure: 'cut', cancelled: true }), [{ request: 0 }]);
  assert.match(debugLog(host), /cut/);
  host.abort = async () => { throw new Error('not the running turn'); };
  assert.equal((await run({ do: 'abort', failure: 'again', cancelled: false })).at(-1).request, 0);
  assert.match(debugLog(host), /not the running turn/);
  assert.deepEqual(shown(), [mod.GATE_FAILED_NOTICE], 'nothing shown of a turn that was ending or that the host did not end');
  assert.equal(owner.requests('step').length, 3, 'an abort is not reported');
});

test('once a Stop is seen nothing more is appended, forked or aborted, and the owner is told what was done', async (t) => {
  const { host, owner } = await serving(t);
  // A step stopped while its request for `instruction` is out, which was answered `before`.
  const stopped = async (instruction, before = []) => {
    host.events.length = 0;
    const stop = new AbortController();
    const done = host.step({ signal: stop.signal });
    await instruct(owner, ...before);
    const request = await stepped(owner);
    stop.abort();
    owner.answer(request, instruction);
    const reported = instruction.do === 'abort' ? undefined : (await instruct(owner, { do: 'done' }))[0];
    await done;
    assert.deepEqual(kindsOf(host), ['request'], instruction.do);
    return reported;
  };
  const records = await stopped({ do: 'record', records: alerts });
  assert.equal(records.stopped, true);
  assert.deepEqual(records.appended.map(Object.keys), [['error'], ['error']], 'unmade, and not as a denial');
  const asked = await stopped({ do: 'ask', purpose: 'handoff-gate', tail: 'tail' });
  assert.equal(asked.stopped, true);
  assert.equal(asked.answer.kind, 'skipped');
  const entry = await stopped({ do: 'entry', text: 'entry' });
  assert.equal(entry.stopped, true);
  assert.deepEqual(entry.appended.map(Object.keys), [['error']]);
  await stopped({ do: 'abort', failure: 'failed', cancelled: false });

  // A Stop during one append leaves the next unmade, the made one reported as it was answered.
  host.events.length = 0;
  const stop = new AbortController();
  host.append = async () => { stop.abort(); return { uuid: 'made' }; };
  const done = host.step({ signal: stop.signal });
  const [, partly] = await instruct(owner, { do: 'record', records: alerts }, { do: 'done' });
  await done;
  assert.equal(partly.stopped, true);
  assert.deepEqual([partly.appended[0], Object.keys(partly.appended[1])], [{ uuid: 'made' }, ['error']]);
  assert.equal(appendsOf(host).length, 1);

  // A fork the Stop cut is told as cancelled.
  const cut = new AbortController();
  host.fork = async () => { cut.abort(); return { isAnswered: false, reason: 'api-error', status: null, error: 'unknown', usage: USAGE }; };
  const forking = host.step({ signal: cut.signal });
  const [, failed] = await instruct(owner, { do: 'ask', purpose: 'handoff-gate', tail: 'tail' }, { do: 'done' });
  await forking;
  assert.equal(failed.stopped, true);
  assert.equal(failed.answer.cancelled, true);
});

test('a request with no answer ends the step\'s exchange: nothing is sent again, and the step goes on to the model request', async (t) => {
  const { host, mod, owner } = await serving(t);
  for (const [name, answer] of [
    ['past its deadline', () => host.clock.advance(mod.REQUEST_DEADLINE_MS)],
    ['of a session not aligned', request => owner.answer(request, { state: 'unknown' })],
    ['the owner failed', request => owner.refuse(request, { code: 'internal', message: 'no such table' })],
  ]) {
    host.events.length = 0;
    const done = host.step();
    await instruct(owner, { do: 'record', records: [alerts[0]] });
    const report = await stepped(owner);
    await answer(report);
    await done;
    assert.deepEqual(kindsOf(host), ['append', 'request'], name);
  }
  assert.match(debugLog(host), /no such table/);
  const nth = owner.requests('step').length;

  // The answer of a request given up on, arriving late, is dropped.
  host.events.length = 0;
  const done = host.step();
  const opened = await stepped(owner);
  await host.clock.advance(mod.REQUEST_DEADLINE_MS);
  await done;
  owner.answer(opened, { do: 'record', records: alerts });
  await settle();
  assert.deepEqual(kindsOf(host), ['request']);
  assert.equal(owner.requests('step').length, nth + 1);
});

test('the answer to a cancelled step is not reported once a later step of the turn has opened', async (t) => {
  const { host, owner } = await serving(t);
  const stop = new AbortController();
  const first = host.step({ index: 0, signal: stop.signal });
  const opened = await stepped(owner);
  stop.abort();
  const second = host.step({ index: 1 });
  await stepped(owner);
  owner.answer(opened, { do: 'record', records: alerts });
  await first;
  assert.equal(owner.requests('step').length, 2, 'the report would be read as the second step\'s');
  assert.deepEqual(appendsOf(host), []);

  // Superseded while the report is on its way: the Mod reads the session id before it sends.
  const late = new AbortController();
  const id = host.$.session.id;
  const third = host.step({ turnId: 'other', index: 0, signal: late.signal });
  await instruct(owner);
  const held = await owner.received('step', 3);
  let release;
  host.$.session.id = () => { host.$.session.id = id; return new Promise((resolve) => { release = () => resolve(id()); }); };
  owner.answer(held, { do: 'record', records: [alerts[0]] });
  await settle();
  late.abort();
  const fourth = host.step({ turnId: 'other', index: 1 });
  await owner.received('step', 4);
  release();
  await third;
  assert.equal(owner.requests('step').length, 4);

  for (const request of [owner.requests('step')[1], owner.requests('step')[3]]) owner.answer(request, { do: 'done' });
  await Promise.all([second, fourth]);
});

test('a subagent\'s step, and a step before the owner serves, go on with the owner asked nothing', async (t) => {
  const { host, owner } = await serving(t);
  await host.step({ agentId: 'sub' });
  assert.deepEqual(owner.requests('step'), []);
  await host.load(ON);
  await host.start();
  await host.step();
  assert.deepEqual(host.child.sent, []);
  assert.deepEqual(kindsOf(host), ['request', 'request']);
});

test('a failure of the exchange is logged and the step goes on to the model request', async (t) => {
  const { host } = await serving(t);
  host.$.session.id = async () => { throw new Error('no session'); };
  await host.step();
  assert.deepEqual(kindsOf(host), ['request']);
  assert.match(debugLog(host), /no session/);
});

// ── Through the built Mod and owner ──

const jsonl = rows => rows.map(row => `${JSON.stringify(row)}\n`).join('');
const SKILLS_DIR = fileURLToPath(new URL('../skills/', import.meta.url));

// The built Mod and owner over session `A` with wallet reminders fired, `host.append` writing each row as the host would: `rows` holds those not
// yet in the file.
async function reminded(t, options) {
  const box = ownerHome();
  const host = modHost({ entry: BUILT_MOD, spawnChild: realChild, clock: 'real', env: box.env(), cwd: box.project });
  t.after(async () => { await host.unload(); await host.child?.exited; await box.close(); });
  writeFileSync(join(box.project, 'a.js'), 'const a = 1;\n');
  const path = box.transcript('A');
  let parent = null;
  let n = 0;
  const chained = (row) => { parent = row.uuid; return row; };
  const call = (id) => {
    n += 1;
    const use = chained(assistantToolUse({
      uuid: `a${n}`, parentUuid: parent, messageId: `m${n}`, toolUseId: id, name: 'Read', input: { file_path: join(box.project, 'a.js') },
      timestamp: ts(n % 60), usage: usage({ input: 2, output: 40, cacheRead: 40_000 + n * 1_000, cacheWrite: 1_000 }),
    }));
    return [use, chained(toolResult({ uuid: `r${n}`, parentUuid: use.uuid, toolUseId: id, content: '1\tconst a = 1;' }))];
  };
  writeFileSync(path, jsonl([chained(userMessage({ uuid: 'u1', parentUuid: null, text: 'go', timestamp: ts(1) })), ...call('t1')]));

  const rows = [];
  host.append = async ({ message }) => {
    const uuid = `x${n += 1}`;
    rows.push(chained(message.type === 'system'
      ? recordRow({ uuid, parentUuid: parent, data: message.data, name: message.name, timestamp: ts(n % 60) })
      : sentNote({ rowUuid: uuid, parentUuid: parent, name: message.name, data: message.data, text: message.content[0].text, timestamp: ts(n % 60) })));
    return { message, uuid };
  };
  const mod = await host.load(options);
  await host.start();
  await until(() => options.autoHandoff ? mod.enabled() : host.invalidations.length > 0, 'the owner serves');
  appendFileSync(path, jsonl(Array.from({ length: 58 }, (_, i) => call(`w${i}`)).flat()));
  const flush = () => appendFileSync(path, jsonl(rows.splice(0)));
  return { host, rows, flush };
}

test('through the built Mod and owner, a fired reminder is written and read back, the gate asked, and its HANDOFF gives the entry', async (t) => {
  const { host, flush } = await reminded(t, ON);
  const written = host.append;
  host.append = async (args) => { const receipt = await written(args); flush(); return receipt; };
  host.fork = async () => answered('DO HANDOFF');
  await host.step();

  const names = appendsOf(host).map(({ name }) => name);
  assert.ok(names.length >= 3, names.join(' '));
  assert.deepEqual(names.slice(-2), [RECORD_ROW, ENTRY_NOTE]);
  const [fork] = host.events.filter(event => event.fork !== undefined);
  assert.ok([GATE_TAIL, GATE_TAIL_STRICT].includes(fork.fork.prompt), fork.fork.prompt);
  assert.equal(appendsOf(host).at(-2).data.data.gateVerdict.decision, 'HANDOFF');
  assert.equal(appendsOf(host).at(-1).content[0].text, autoEntryText({ skillsDir: SKILLS_DIR }));
  assert.equal(host.events.at(-1).request, 0);

  // The next step offers no entry and asks nothing.
  host.events.length = 0;
  await host.step({ index: 1 });
  assert.deepEqual(kindsOf(host), ['request']);
});

test('through the built Mod and owner, with the automatic handoff off the step waits for no row', async (t) => {
  const { host, rows, flush } = await reminded(t, { autoHandoff: false, bucketScoreCalibration: false });
  const started = performance.now();
  await host.step();
  assert.ok(performance.now() - started < CHECKPOINT_WAIT_MS, 'no row is waited for');
  assert.ok(rows.length > 0, 'a reminder was appended, its row landing after the hook returned');
  assert.deepEqual(host.events.filter(event => event.fork !== undefined), []);
  flush();
  await host.step({ index: 1 });
  assert.doesNotMatch(debugLog(host), /wallet_alert_unrecorded/);
});
