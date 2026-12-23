// test/helpers/dsh-sqlite-cold-child.js — the two scenarios of `test/dsh.sqlite-cold-read.integration.test.js`, each run in a fresh Node process over one fixture, so the second starts on the DSH_HOME the first left: `sqlite-write` creates a session that uses the shipped host entry over the real loop with the SQLite persistence, flushes it and disposes the context; `sqlite-read` mounts a new context on the same home, which holds no live session, and reads the session cold through the real session-query service and through the entry's own channel.
// The tool registry is the native or the PTC one by `SW_TOOL_MODE`, as the testkit mounts it; the PTC registry runs no program here.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';

import {
  DSH_HOME, INNER_ATTEMPT_RECORD_TYPE, INNER_CALL_RECORD_TYPE, mountShippedLoop, REPLY_PADDING, SEAL_TURNS, settled, slotNotes, turnOf, untilLive,
} from './dsh-shipped-loop.js';

const [scenario] = process.argv.slice(2);
const MODE = process.env.SW_TOOL_MODE;
assert.ok(MODE === 'native' || MODE === 'ptc', `SW_TOOL_MODE is "${MODE}"`);

const EXPECTATION = join(DSH_HOME, 'sqlite-cold-expect.json');
const SESSIONS = join(DSH_HOME, 'sessions');
// The state guidance of the shipped entry, and the PTC registry's instruction that run_code is the one tool to call, as literals the scenario holds independently of either package's constant.
const GUIDANCE = 'The latest `Session state:` block in this conversation shows each value as of the point it stands at.';
const PTC_ONLY = '`run_code` is the only tool you can call directly';
const CARRIER_KIND = 'session-watcher-inner-seal';

// The same composition in both processes: the real loop on the SQLite persistence, the file tools and the registry of the mode.
const mount = () => mountShippedLoop({
  persistence: 'sqlite',
  toolMode: MODE,
  tools: true,
  padding: REPLY_PADDING,
  async* summary(count) {
    const text = slotNotes(count);
    yield { type: 'block-start', index: 0, blockType: 'text' };
    yield { type: 'text-delta', index: 0, text };
    yield { type: 'block-end', index: 0, block: { type: 'text', text } };
    yield { type: 'usage', usage: { inputTokens: 100, outputTokens: 9, cacheReadTokens: 900, cacheWriteTokens: 0 } };
    yield { type: 'finish', reason: { kind: 'stop' } };
  },
});

// What the persistence holds under its root: each file's path and size.
function filesUnder(directory) {
  return readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile())
    .map((entry) => {
      const path = join(entry.parentPath, entry.name);
      return { path: relative(directory, path), size: statSync(path).size };
    });
}

const textsOf = content => (content ?? []).filter(block => block.type === 'text').map(block => block.text);
const systemTexts = events => events.filter(event => event.type === 'system/message').flatMap(event => textsOf(event.data.message.content));
const toolNames = tools => (tools ?? []).map(tool => tool.name);

// The prompt of the mode as a log or a request shows it: the guidance in both, the PTC instruction only under the PTC registry, and the tools it declares.
function assertPrompt({ texts, tools, where }) {
  assert.ok(texts.some(text => text.includes(GUIDANCE)), `${where}: the system prompt holds the state guidance`);
  assert.equal(texts.some(text => text.includes(PTC_ONLY)), MODE === 'ptc', `${where}: the PTC instruction is present under the PTC registry alone`);
  if (MODE === 'ptc') assert.deepEqual(tools, ['run_code'], `${where}: the one tool declared is run_code`);
  else assert.ok(['read', 'edit', 'write'].every(name => tools.includes(name)) && !tools.includes('run_code'), `${where}: the native tools are declared: ${JSON.stringify(tools)}`);
}

const SCENARIOS = {
  async 'sqlite-write'() {
    const rig = await mount();
    const { ctx, call, adapter, harness, llm } = rig;
    const agent = await harness.create(`cold-${Date.now().toString(16)}`, { provider: 'mock', model: 'loop-model' }, { cwd: process.env.TMPDIR });
    const { session } = agent;
    await untilLive(call, session.id);
    assert.deepEqual(await call('inner-mode/select', { sessionId: session.id, enabled: true }), { ok: true, value: {} });
    for (let turn = 1; turn <= SEAL_TURNS; turn += 1) await turnOf(agent, llm, `ask ${turn}`);
    await turnOf(agent, llm, 'the sealing turn');
    const factsOf = type => session.snapshotEvents().filter(event => event.type === type);
    assert.equal(factsOf(INNER_ATTEMPT_RECORD_TYPE).length, 1, 'one attempt');
    assert.equal(factsOf(INNER_CALL_RECORD_TYPE).length, 1, 'its call is recorded');
    assert.ok(session.snapshotEvents().some(event => event.data?.source?.kind === CARRIER_KIND), 'the seal committed a carrier');

    const [request] = adapter.requests.filter(each => each.kind === 'main' && each.sessionId === session.id).slice(-1);
    assertPrompt({
      texts: request.messages.filter(message => message.role === 'system').flatMap(message => textsOf(message.content)),
      tools: toolNames(request.tools),
      where: 'the live main request',
    });

    await ctx.sessions.flush(session);
    const monitor = await call('inner-monitor', { sessionId: session.id });
    assert.equal(monitor.ok, true, JSON.stringify(monitor));
    assert.ok(monitor.value.attempts.some(row => row.status === 'committed'), 'the live monitor reads a committed attempt');
    // Through JSON as the stored log comes back: the live events hold no value JSON would change, and what differs shows in the cold read's comparison.
    writeFileSync(EXPECTATION, JSON.stringify({
      mode: MODE, sessionId: session.id, header: session.header, events: session.snapshotEvents(), tools: toolNames(request.tools), monitor,
    }));
    const files = filesUnder(SESSIONS);
    assert.ok(files.some(file => file.path.endsWith('sessions.sqlite')), `the SQLite database is written and flushed: ${JSON.stringify(files)}`);
    await ctx.fiber.dispose();
  },

  async 'sqlite-read'() {
    const expected = JSON.parse(readFileSync(EXPECTATION, 'utf8'));
    assert.equal(expected.mode, MODE);
    const files = filesUnder(SESSIONS);
    const database = files.find(file => file.path.endsWith('sessions.sqlite'));
    assert.ok(database !== undefined && database.size > 0, `the home holds the database the first process wrote: ${JSON.stringify(files)}`);
    assert.deepEqual(files.filter(file => /\.jsonl(\.|$)/u.test(file.path)), [], 'no JSONL log stands beside it');

    const rig = await mount();
    const { ctx, call } = rig;
    const id = expected.sessionId;
    assert.equal(ctx.sessions.get(id), undefined, 'the new process holds no live session');
    const record = (await ctx.sessionQuery.listSessions()).find(each => each.header.id === id);
    assert.ok(record !== undefined, 'the listing holds the session');
    assert.deepEqual([record.live, record.persisted], [false, true]);

    const snapshot = await ctx.sessionQuery.readSession(id);
    // The stored header is the normalized one: it may hold fields (`delegationDepth`) the live header leaves out.
    for (const field of ['id', 'cwd', 'createdAt', 'isSeeded']) assert.equal(snapshot.session[field], expected.header[field], `the stored header's ${field}`);
    assert.deepEqual(JSON.parse(JSON.stringify(snapshot.events)), expected.events, 'the cold read returns the log the first process wrote');
    assert.equal(ctx.sessions.get(id), undefined, 'the read made no session live');

    const header = snapshot.events.findLast(event => event.type === 'request/header').data.header;
    assert.deepEqual(toolNames(header.tools), expected.tools, 'the stored request header declares the tools the live request did');
    assertPrompt({ texts: systemTexts(snapshot.events), tools: toolNames(header.tools), where: 'the stored log' });

    // The entry's own reads of a session it never held: its table bootstraps from the same cold read.
    assert.equal((await settled(call, 'status', id)).state, 'live');
    assert.deepEqual(await call('inner-monitor', { sessionId: id }), expected.monitor, 'the monitor reads the stored attempts as the live process did');
    await ctx.fiber.dispose();
  },
};

if (!Object.hasOwn(SCENARIOS, scenario)) {
  console.error(`unknown scenario ${scenario}`);
  process.exit(2);
}
try {
  await SCENARIOS[scenario]();
  process.exit(0);
} catch (error) {
  console.error(error);
  process.exit(1);
}
