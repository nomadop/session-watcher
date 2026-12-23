// test/helpers/dsh-handoff-bound-child.js — what a handoff prepared inside a Handoff Pause keeps, over the real DSH loop of the shipped host entry (`dsh-shipped-loop.js`): the files the model reads after the skeleton call, the shared format documents the entry names among them, are no part of the handoff, in a manual and an automatic one, a new one and a revised one, with and without a seal behind the session, run in a fresh Node process by `test/dsh.handoff-bound.integration.test.js`.
// The keywords of a handoff go through the same registration, a batch of a literal with a source and an item of no shape (`keywords-mixed`), and a topic of them is handed whole to `history_topics` in the session that loads the handoff and in one that loaded none (`keywords-topic`).
// A table of more titles than the root page holds is loaded into a session, whose load message shows a folder of the compiled Lingo's, which `history_topics` opens to a title that it takes as a topic (`keywords-directory`).
// The process starts with `HOME`, `DSH_HOME` and `TMPDIR` inside the fixture the parent made, and the session works in that temp directory. A scenario that fails an assertion exits non-zero with it on stderr; what it writes to stdout is the evidence the case reports.
// The model is a script over the real tool runtime: it calls the real tools and the host reads their results from the log.
import assert from 'node:assert/strict';
import { existsSync, realpathSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { defaultDbPath } from '../../lib/store.js';
import { KEYWORD_REASONS } from '../../lib/handoff-keywords.js';
import { TOPIC_OUTSIDE_LINE } from '../../lib/history-render.js';
import { TOPICS_EXCLUSIVE_MESSAGE, topicNotFoundMessage } from '../../lib/turn-tool-recovery.js';
import {
  CARRIER_KIND, fromCheckout, mountShippedLoop, REPLY_PADDING, SEAL_WAIT_TURNS, slotNotes, turnOf, untilLive,
} from './dsh-shipped-loop.js';

const [scenario] = process.argv.slice(2);
const ROOT = realpathSync(process.env.TMPDIR);
const ROUTE = { provider: 'mock', model: 'bound-model' };
// The entry's source kind and the plugin record of a wallet reminder, as literals the scenarios hold independently of the host.
const ENTRY_KIND = 'session-watcher-auto-handoff';
const WALLET_RECORD = 'plugin:session-watcher/wallet-alert';
// The directory of the two format documents the manual skill and the entry share: the built package's for a manual handoff, the one the entry's text names for an automatic one.
const SKILL_DIR = fileURLToPath(new URL('../../dsh/dist/skills/sw-handoff/', import.meta.url));
const formatDocumentsOf = ({ directory }) => [join(directory, 'NOTES.md'), join(directory, 'SUMMARY.md')];
const KEPT = join(ROOT, 'kept.txt');
const LATE = join(ROOT, 'late.txt');
const KEPT_LINES = 12;
const PREPARE = { summary: 'The summary of the work so far.', next_task: 'Go on with the work.' };

const textsIn = message => (message.content ?? []).filter(block => block.type === 'text').map(block => block.text).join('\n');
const isEntry = message => message?.source?.kind === ENTRY_KIND;
const typed = (session, type) => session.snapshotEvents().filter(event => event.type === type);
const resultOf = (session, callId) => typed(session, 'tool/result').map(event => event.data.message).find(message => message.toolCallId === callId);
const carriersOf = session => session.snapshotEvents().filter(event => event.type === 'user/message' && event.data.source?.kind === CARRIER_KIND);

// A turn whose user text is `tool:<name> <arguments>` makes the model call that tool once with the text after the name as its raw arguments, then answer; any other turn is answered with text.
function plainReply(n, options) {
  const asked = options.messages.at(-1)?.role === 'user' ? options.messages.findLast(message => message.source?.kind === 'user') : undefined;
  const match = /^tool:(\w+) (.*)$/s.exec(textsIn(asked ?? {}));
  return match === null ? `reply ${n}` : { toolCalls: [{ id: `call-${n}`, name: match[1], arguments: match[2] }] };
}

// A summary that answers each slot with its index.
async function* summary(count) {
  const text = slotNotes(count, 'summary of slot');
  yield { type: 'block-start', index: 0, blockType: 'text' };
  yield { type: 'text-delta', index: 0, text };
  yield { type: 'block-end', index: 0, block: { type: 'text', text } };
  yield { type: 'usage', usage: { inputTokens: 100, outputTokens: 9, cacheReadTokens: 900, cacheWriteTokens: 0 } };
  yield { type: 'finish', reason: { kind: 'stop' } };
}

// The rig of every scenario: the real loop with the tool runtime, the gate answering `behave()` and the main replies answering `script` where it holds a reply for the request and the plain reply otherwise.
async function rigOf(options = {}) {
  const state = { behave: () => 'DO NOT HANDOFF', script: null };
  const rig = await mountShippedLoop({
    tools: true, persistence: true, settings: { autoHandoff: true },
    reply: (n, replyOptions) => state.script?.(n, replyOptions) ?? plainReply(n, replyOptions),
    gate: gateOptions => state.behave(gateOptions),
    summary,
    ...options,
  });
  const { appendPluginRecord } = await fromCheckout('packages/core/session-store/lib/index.js');
  const plant = session => appendPluginRecord(session, WALLET_RECORD, { v: 1, epoch: 0, lap: 1, lamp: 'green', L: 1, bDefault: 1, u: 1, br: 1 });
  writeFileSync(KEPT, Array.from({ length: KEPT_LINES }, (_, index) => `kept line ${index + 1}`).join('\n') + '\n');
  writeFileSync(LATE, Array.from({ length: 6 }, (_, index) => `late line ${index + 1}`).join('\n') + '\n');
  const create = async (label) => {
    const agent = await rig.harness.create(`bound-${label}-${Date.now().toString(16)}`, ROUTE, { cwd: process.env.TMPDIR });
    await untilLive(rig.call, agent.session.id);
    return agent;
  };
  return { ...rig, state, plant, create };
}

const readOf = file => ({ name: 'read', arguments: JSON.stringify({ file_path: file }) });
// The calls of a handoff after its entry or its manual start, each made from the text of the result before it and the results by label: the skeleton and the files it names, the format documents the entry's text points to, the file read before the skeleton once more (`again`), one read for the first time, the preparation and, with `revise`, its revision by token. A call's id is `bound-` and its label.
const handoffSteps = ({ context, again = true, revise = false }) => [
  { label: 'skeleton', make: () => ({ name: 'get_turn_skeleton', arguments: '{}' }) },
  { label: 'skeleton-file', make: previous => readOf(JSON.parse(previous).skeleton_path) },
  { label: 'notes-file', make: (_previous, results) => readOf(JSON.parse(results.get('skeleton')).notes_path) },
  { label: 'notes', make: () => readOf(formatDocumentsOf(context)[0]) },
  { label: 'summary', make: () => readOf(formatDocumentsOf(context)[1]) },
  ...(again ? [{ label: 'again', make: () => readOf(KEPT) }] : []),
  { label: 'late', make: () => readOf(LATE) },
  { label: 'prepare', make: () => ({ name: 'prepare_handoff', arguments: JSON.stringify(PREPARE) }) },
  ...(revise ? [{ label: 'revise', make: previous => ({ name: 'prepare_handoff', arguments: JSON.stringify({ ...PREPARE, load_token: JSON.parse(previous).load_token }) }) }] : []),
];

// The newest tool or assistant message of a request, when it is a tool result: the model is answering one.
const answeredOf = (options) => {
  const newest = options.messages.findLast(message => message.role === 'tool' || message.role === 'assistant');
  return newest?.role === 'tool' ? newest : undefined;
};

// The model script of the steps after the entry of `session`: the request that holds the entry is answered with the first call, and each request after a call's result, which the log holds whatever a seal has done to the surface, with the next; once the steps are done the plain reply answers. The entry's own text gives the directory of the format documents, taken into `context` as the model reads it. Answers the results by label.
function scriptOf(state, steps, session, context) {
  let taken = 0;
  const results = new Map();
  state.script = (_n, options) => {
    if (taken === 0) {
      const entry = options.messages.find(isEntry);
      if (entry === undefined) return undefined;
      context.directory = /^Base directory for this handoff: (.+)$/m.exec(textsIn(entry))[1];
    }
    if (taken > 0) {
      const result = resultOf(session, `bound-${steps[taken - 1].label}`);
      if (result === undefined) return undefined;
      results.set(steps[taken - 1].label, textsIn(result));
    }
    const step = steps[taken];
    if (step === undefined) return undefined;
    taken += 1;
    const call = step.make(taken > 1 ? results.get(steps[taken - 2].label) : '', results);
    return { toolCalls: [{ id: `bound-${step.label}`, name: call.name, arguments: call.arguments }] };
  };
  return results;
}

// What the resources contribute at the moment each `prepare_handoff` is about to run, which the reply's kept_tokens is held against: `calls` the preparations seen, `paths` the resources not at N, `all` the contribution of every resource not at N and `of(keys)` that of the ones named.
function beforePrepare(rig, sessionId, onPrepare = () => {}) {
  const taken = { calls: 0 };
  rig.ctx.on('tools/pre-execute', async (exec, next) => {
    if (exec.name === 'prepare_handoff' && exec.agent?.session.id === sessionId) {
      const { payload } = (await rig.call('buckets', { sessionId })).value;
      const rows = [...payload.paths, ...payload.skills.map(({ name, ...row }) => ({ path: `skill:${name}`, ...row }))].filter(row => row.tier !== 'N');
      taken.calls += 1;
      onPrepare();
      taken.paths = rows.map(row => row.path);
      taken.all = rows.reduce((sum, row) => sum + (row.bContribution ?? 0), 0);
      taken.of = keys => rows.filter(row => keys.includes(row.path)).reduce((sum, row) => sum + (row.bContribution ?? 0), 0);
    }
    return next();
  });
  return taken;
}

// The switch goes off at the stop point of `agent`'s turn ahead of the continuation's own listener once the returned `arm` is called, so the ready handoff stays where it was made. Answers `arm`.
function offAtStop(rig, agent) {
  let armed = false;
  rig.ctx.on('agent/turn-stopping', async (payload) => {
    if (armed && payload.agent === agent) {
      armed = false;
      await rig.save({ autoHandoff: false });
    }
  }, { prepend: true });
  return () => { armed = true; };
}

// The handoff row of `token` from the store the host reads, by a second connection.
function storedOf(token) {
  const db = new DatabaseSync(defaultDbPath());
  try {
    const row = db.prepare('SELECT paths_to_keep, kept_tokens FROM handoff WHERE load_token = ?').get(token);
    const parsed = JSON.parse(row.paths_to_keep);
    const { paths, skills } = Array.isArray(parsed) ? { paths: parsed, skills: [] } : parsed;
    return { files: Object.fromEntries(paths.map(entry => [entry.path, entry.lines])), skills, keptTokens: row.kept_tokens };
  } finally {
    db.close();
  }
}

const covers = (ranges, lines) => lines.every(line => ranges.some(([from, to]) => from <= line && line <= to));
const WHOLE = Array.from({ length: KEPT_LINES }, (_, index) => index + 1);

// What every handoff of these scenarios is held to: the format documents, the skeleton, the notes file and the late file were resources the session held, readable on the disk they are still on and among the candidates the bound has not filtered, and the payload holds none of them but the one file read before the skeleton, whole; the reply's kept_tokens is that file's contribution alone.
function assertBounded({ token, reply, taken, results, context }) {
  const { skeleton_path: skeleton, notes_path: notes } = JSON.parse(results.get('skeleton'));
  for (const file of [...formatDocumentsOf(context), LATE, skeleton, notes]) {
    assert.ok(existsSync(file), `precondition: ${file} is on the disk`);
    assert.ok(taken.paths.includes(file), `precondition: ${file} is a resource the session holds at a tier: ${taken.paths}`);
  }
  const stored = storedOf(token);
  assert.deepEqual(Object.keys(stored.files), [KEPT], 'only the file held before the skeleton');
  assert.ok(covers(stored.files[KEPT], WHOLE), `no line held before the skeleton is lost: ${JSON.stringify(stored.files[KEPT])}`);
  assert.equal(reply.kept_paths, 1);
  const expected = taken.of([KEPT]);
  assert.ok(expected > 0 && taken.all > expected, 'precondition: the resources the pause leaves out have a contribution to leave out');
  assert.equal(reply.kept_tokens, expected);
  assert.equal(stored.keptTokens, expected);
}

// The handoff of an automatic session, its steps run by the script behind the entry: the gate hands off at the step `trigger` ends, and the ready result is the log's.
async function autoHandoff({ rig, agent, steps, context, trigger }) {
  const { state } = rig;
  const taken = beforePrepare(rig, agent.session.id, offAtStop(rig, agent));
  const results = scriptOf(state, steps, agent.session, context);
  await trigger();
  const entries = typed(agent.session, 'user/message').filter(event => isEntry(event.data));
  assert.equal(entries.length, 1, 'the gate handed off once');
  const prepared = resultOf(agent.session, 'bound-prepare');
  assert.notEqual(prepared, undefined, `the model prepared the handoff: ${typed(agent.session, 'tool/result').map(event => `${event.data.message.toolCallId}${event.data.message.isError ? '!' + textsIn(event.data.message).slice(0, 200) : ''}`).join()}`);
  const reply = JSON.parse(textsIn(prepared));
  assert.equal(reply.status, 'ready', JSON.stringify(reply));
  assertBounded({ token: reply.load_token, reply, taken, results, context });
  console.log(JSON.stringify({ stored: storedOf(reply.load_token), kept_tokens: reply.kept_tokens, all: taken.all }));
}

// The `keywords` column of the row of `token`, which no registration writes now: its value as the host's store holds it.
function keywordsColumnOf(token) {
  const db = new DatabaseSync(defaultDbPath());
  try {
    return db.prepare('SELECT keywords FROM handoff WHERE load_token = ?').get(token).keywords;
  } finally {
    db.close();
  }
}

// The id of the handoff row of `token` and the rows of the topic table the host's store holds, each as its handoff and its topic.
function topicRowsOf(token) {
  const db = new DatabaseSync(defaultDbPath());
  try {
    return {
      handoffId: db.prepare('SELECT handoff_id FROM handoff WHERE load_token = ?').get(token).handoff_id,
      rows: db.prepare('SELECT handoff_id, topic_key FROM topic_row ORDER BY seq').all().map(row => [row.handoff_id, row.topic_key]),
    };
  } finally {
    db.close();
  }
}

const SCENARIOS = {
  // A handoff the user began by hand: each step is a turn of the user's, and the preparation is then revised by its token.
  async 'bound-manual'() {
    const rig = await rigOf();
    const agent = await rig.create('manual');
    await turnOf(agent, rig.llm, `tool:read ${JSON.stringify({ file_path: KEPT })}`);
    const taken = beforePrepare(rig, agent.session.id);
    const results = new Map();
    const context = { directory: SKILL_DIR };
    for (const step of handoffSteps({ context, revise: true })) {
      const call = step.make([...results.values()].at(-1), results);
      rig.state.script = (_n, options) => (answeredOf(options) === undefined ? { toolCalls: [{ id: `bound-${step.label}`, name: call.name, arguments: call.arguments }] } : undefined);
      await turnOf(agent, rig.llm, `step ${step.label}`);
      results.set(step.label, textsIn(resultOf(agent.session, `bound-${step.label}`)));
    }
    const created = JSON.parse(results.get('prepare'));
    const revised = JSON.parse(results.get('revise'));
    assert.equal(created.status, 'ready', results.get('prepare'));
    assert.equal(revised.load_token, created.load_token, 'the revision is in place');
    assert.equal(taken.calls, 2);
    assertBounded({ token: created.load_token, reply: created, taken, results, context });
    assertBounded({ token: revised.load_token, reply: revised, taken, results, context });
    console.log(JSON.stringify({ stored: storedOf(created.load_token), kept_tokens: revised.kept_tokens, all: taken.all }));
    await rig.ctx.fiber.dispose();
  },

  // A handoff prepared in a Context Epoch a `/sw-continue` opened, over a file the epoch before it had read: the late file was read before the clear and again after the skeleton, so neither the epoch's records nor the pause's bound may count it as held before the pause.
  async 'bound-new-epoch'() {
    const rig = await rigOf({ commands: true });
    const agent = await rig.create('epoch');
    const sessionId = agent.session.id;
    const callTurn = async (label, name, args) => {
      rig.state.script = (_n, options) => (answeredOf(options) === undefined ? { toolCalls: [{ id: `bound-${label}`, name, arguments: JSON.stringify(args) }] } : undefined);
      await turnOf(agent, rig.llm, `step ${label}`);
      return textsIn(resultOf(agent.session, `bound-${label}`));
    };
    // The first epoch reads the late file, which its own handoff leaves out, so the clear loads nothing of it.
    await callTurn('first-late', 'read', { file_path: LATE });
    assert.equal((await rig.call('user-overrides', { sessionId, scores: { [LATE]: 'N' } })).ok, true);
    assert.equal(JSON.parse(await callTurn('first-prepare', 'prepare_handoff', PREPARE)).status, 'ready');
    const continued = await rig.ctx.commands.execute(agent, '/sw-continue', [], new AbortController().signal);
    await agent.whenIdle();
    assert.equal(continued?.result?.kind, 'success', JSON.stringify(continued?.result));
    assert.equal(typed(agent.session, 'compaction/start').length, 1, 'the clear opened a new epoch');

    // The new epoch holds the kept file before its skeleton and reads the late file only after it.
    await callTurn('kept', 'read', { file_path: KEPT });
    const skeleton = await callTurn('skeleton', 'get_turn_skeleton', {});
    assert.equal(JSON.parse(skeleton).skeleton_path !== undefined, true, skeleton);
    await callTurn('late', 'read', { file_path: LATE });
    const taken = beforePrepare(rig, sessionId);
    const reply = JSON.parse(await callTurn('prepare', 'prepare_handoff', PREPARE));
    assert.equal(reply.status, 'ready', JSON.stringify(reply));
    assert.ok(existsSync(LATE), 'precondition: the late file is on the disk');
    assert.ok(taken.paths.includes(LATE), `precondition: the late file is a candidate the bound has not filtered: ${taken.paths}`);
    const stored = storedOf(reply.load_token);
    assert.deepEqual(Object.keys(stored.files), [KEPT], 'only the file held before the skeleton');
    assert.ok(covers(stored.files[KEPT], WHOLE));
    const expected = taken.of([KEPT]);
    assert.ok(expected > 0 && taken.all > expected, 'precondition: the late file has a contribution to leave out');
    assert.equal(reply.kept_tokens, expected);
    assert.equal(stored.keptTokens, expected);
    console.log(JSON.stringify({ stored, kept_tokens: reply.kept_tokens, all: taken.all }));
    await rig.ctx.fiber.dispose();
  },

  // The keywords of a handoff through the registration the host ships: the loop's schema check lets a batch of a literal with a source and an item of no shape through, and the handoff stores the one and answers the refusal of the other. The literal is printed by a result of the log and by no user row, so the proof finds it where the session printed it and not in the text that drove the call.
  async 'keywords-mixed'() {
    const rig = await rigOf();
    const agent = await rig.create('keywords');
    const FIGURE = 'settled figure 2.36x';
    writeFileSync(KEPT, `${FIGURE}\nsecond line\n`);
    await turnOf(agent, rig.llm, `tool:read ${JSON.stringify({ file_path: KEPT })}`);
    const prepare = async (label, args) => {
      rig.state.script = (_n, options) => (answeredOf(options) === undefined ? { toolCalls: [{ id: `bound-${label}`, name: 'prepare_handoff', arguments: JSON.stringify(args) }] } : undefined);
      await turnOf(agent, rig.llm, `step ${label}`);
      const result = resultOf(agent.session, `bound-${label}`);
      assert.notEqual(result, undefined, `the model prepared: ${label}`);
      assert.notEqual(result.isError, true, textsIn(result));
      return JSON.parse(textsIn(result));
    };
    const mixed = await prepare('mixed', { ...PREPARE, keywords: [{ topic: 'the figure', literals: [FIGURE] }, 'an item of no shape', { topic: 'lost', literals: ['printed nowhere at all'] }] });
    assert.equal(mixed.status, 'ready', JSON.stringify(mixed));
    assert.equal(mixed.keywords.added, 1);
    assert.deepEqual(mixed.keywords.rejected.map(({ topic, literal }) => [topic, literal]), [[undefined, undefined], ['lost', 'printed nowhere at all'], ['lost', undefined]]);
    assert.equal(keywordsColumnOf(mixed.load_token), null, 'the column of the handoff row is not written');
    const frozen = topicRowsOf(mixed.load_token);
    assert.ok(frozen.rows.length > 0, 'the kept literal froze a row');
    assert.deepEqual(frozen.rows, frozen.rows.map(() => [frozen.handoffId, 'the figure']), 'the rows are of the topic that kept the literal and of the handoff of the reply, none of the topic that kept nothing');
    const notAnArray = await prepare('not-array', { ...PREPARE, keywords: 'a string where the array goes' });
    assert.equal(notAnArray.status, 'ready', JSON.stringify(notAnArray));
    assert.equal(notAnArray.keywords.rejected.length, 1);
    const nulled = await prepare('null', { ...PREPARE, keywords: null });
    assert.equal(nulled.status, 'ready', JSON.stringify(nulled));
    assert.deepEqual(nulled.keywords.rejected, [{ reason: KEYWORD_REASONS.notArray }], 'null reaches the watcher as a value that is no array');
    for (const message of typed(agent.session, 'user/message').map(event => textsIn(event.data))) {
      assert.equal(message.includes(FIGURE), false, 'no user row echoes the literal, so only the printed result can prove it');
    }
    console.log(JSON.stringify({ mixed: mixed.keywords, rows: topicRowsOf(mixed.load_token).rows.length }));
    await rig.ctx.fiber.dispose();
  },

  // `history_topics` through the registration the host ships: a call that gives only `topic` passes the loop's schema check and reads the row the registration froze for the literal, in the session that loaded the handoff and in one that loaded nothing, which prints the row as work outside the lineage; `history_grep` given a topic and no q is refused by the loop's own check as a missing q, and the two expected refusals, a topic the project lacks and a call of `topic` with `query` or of none of the three, are answered as their own sentences.
  async 'keywords-topic'() {
    const rig = await rigOf({ commands: true });
    const agent = await rig.create('topic-source');
    const FIGURE = 'settled figure 2.36x';
    writeFileSync(KEPT, `${FIGURE}\nsecond line\n`);
    await turnOf(agent, rig.llm, `tool:read ${JSON.stringify({ file_path: KEPT })}`);
    rig.state.script = (_n, options) => (answeredOf(options) === undefined
      ? { toolCalls: [{ id: 'bound-topic-prepare', name: 'prepare_handoff', arguments: JSON.stringify({ ...PREPARE, keywords: [{ topic: 'the figure', literals: [FIGURE] }] }) }] }
      : undefined);
    await turnOf(agent, rig.llm, 'step topic-prepare');
    rig.state.script = null;
    const prepared = JSON.parse(textsIn(resultOf(agent.session, 'bound-topic-prepare')));
    assert.equal(prepared.status, 'ready', JSON.stringify(prepared));

    const fresh = await rig.create('topic-fresh');
    const loaded = await rig.ctx.commands.execute(fresh, `/sw-load ${prepared.load_token}`, [], new AbortController().signal);
    assert.equal(loaded.result.kind, 'success', JSON.stringify(loaded));
    await fresh.whenIdle();
    const call = async (session, name, args) => {
      await turnOf(session, rig.llm, `tool:${name} ${JSON.stringify(args)}`);
      const message = typed(session.session, 'tool/result').at(-1).data.message;
      return { isError: message.isError === true, text: textsIn(message) };
    };
    const topics = (args, session = fresh) => call(session, 'history_topics', args);
    const found = await topics({ topic: 'The  FIGURE' });
    assert.equal(found.isError, false, found.text);
    assert.ok(found.text.includes(FIGURE), found.text);
    assert.equal(found.text.includes(TOPIC_OUTSIDE_LINE), false, 'the row is of the handoff the session loaded');
    assert.ok(found.text.startsWith('S1  '), found.text);
    const grepped = await call(fresh, 'history_grep', { q: [FIGURE] });
    assert.equal(grepped.isError, false, grepped.text);
    assert.ok(grepped.text.includes(FIGURE), 'history_grep still searches the log behind the handoff');
    assert.deepEqual(await call(fresh, 'history_grep', { topic: 'the figure' }), { isError: true, text: 'Error: invalid arguments: missing required property "q"' }, 'history_grep takes no topic, and the loop\'s own check refuses a call without q');
    const unloaded = await topics({ topic: 'the figure' }, await rig.create('topic-unloaded'));
    assert.equal(unloaded.isError, false, unloaded.text);
    assert.ok(unloaded.text.startsWith(TOPIC_OUTSIDE_LINE), unloaded.text);
    assert.ok(unloaded.text.includes(FIGURE), unloaded.text);
    const missing = await topics({ topic: 'no such topic' });
    assert.equal(missing.isError, true);
    assert.ok(missing.text.includes(topicNotFoundMessage({ topic: 'no such topic' })), missing.text);
    for (const args of [{}, { topic: 'the figure', query: [FIGURE] }]) {
      const refused = await topics(args);
      assert.equal(refused.isError, true, JSON.stringify(args));
      assert.ok(refused.text.includes(TOPICS_EXCLUSIVE_MESSAGE), refused.text);
    }
    console.log(JSON.stringify({ found: found.text, unloaded: unloaded.text, missing: missing.text }));
    await rig.ctx.fiber.dispose();
  },

  // The directory through the registration and the build the host ships: the titles of `SW_TOPIC_TITLES`, each with a literal the first session printed, are the table of a handoff, which the load message of a fresh session
  // shows as its root page; a folder the real grouping made opens by its handle to a page that holds a title, which `history_topics` takes as a topic and finds its literal by, and finds again by that literal as a query.
  async 'keywords-directory'() {
    const titles = JSON.parse(process.env.SW_TOPIC_TITLES);
    const literalOf = i => `lit-${String(i).padStart(3, '0')}`;
    const rig = await rigOf({ commands: true });
    const agent = await rig.create('directory-source');
    writeFileSync(KEPT, `${titles.map((_, i) => literalOf(i)).join('\n')}\n`);
    await turnOf(agent, rig.llm, `tool:read ${JSON.stringify({ file_path: KEPT })}`);
    rig.state.script = (_n, options) => (answeredOf(options) === undefined
      ? { toolCalls: [{ id: 'bound-directory-prepare', name: 'prepare_handoff', arguments: JSON.stringify({ ...PREPARE, keywords: titles.map((topic, i) => ({ topic, literals: [literalOf(i)] })) }) }] }
      : undefined);
    await turnOf(agent, rig.llm, 'step directory-prepare');
    rig.state.script = null;
    const prepared = JSON.parse(textsIn(resultOf(agent.session, 'bound-directory-prepare')));
    assert.equal(prepared.status, 'ready', JSON.stringify(prepared));
    assert.equal(prepared.keywords.added, titles.length, JSON.stringify(prepared.keywords));

    const fresh = await rig.create('directory-fresh');
    const loaded = await rig.ctx.commands.execute(fresh, `/sw-load ${prepared.load_token}`, [], new AbortController().signal);
    assert.equal(loaded.result.kind, 'success', JSON.stringify(loaded));
    await fresh.whenIdle();
    // The payload message's JSON holds `history_notes`, the page.
    const page = typed(fresh.session, 'user/message').flatMap((event) => {
      try { return [JSON.parse(textsIn(event.data)).history_notes]; } catch { return []; }
    }).find(text => typeof text === 'string' && text.includes('Topics settled in earlier sessions.'));
    assert.notEqual(page, undefined, 'the payload message of the session carries the section');
    const section = page.split('\n\n').find(group => group.startsWith('Topics settled in earlier sessions. '));
    const root = section.split('\n').slice(1);
    const folder = root.find(line => line.endsWith('/') && line !== '(others)/');
    assert.notEqual(folder, undefined, `the root page has a folder the grouping named:\n${root.join('\n')}`);
    assert.ok(root.every(line => line.endsWith('/') || titles.includes(line)), root.join('\n'));

    const toolOf = session => async (name, args) => {
      await turnOf(session, rig.llm, `tool:${name} ${JSON.stringify(args)}`);
      const result = typed(session.session, 'tool/result').at(-1).data.message;
      return { isError: result.isError === true, text: textsIn(result) };
    };
    const tool = toolOf(fresh);
    // The query is the project's: a session that loaded nothing asks it, every title holding the word `lit` of its literal, so the reply is a page with a folder and the line that opens it, and the folder with the same query opens to a title the topic read takes.
    const asker = toolOf(await rig.create('directory-asker'));
    const asked = await asker('history_topics', { query: ['lit'] });
    assert.equal(asked.isError, false, asked.text);
    const queryFolder = asked.text.split('\n').find(line => line.endsWith('/') && line !== '(others)/');
    assert.notEqual(queryFolder, undefined, `the tree of the query has a folder the grouping named:\n${asked.text}`);
    assert.equal(asked.text.split('\n').at(-1), 'Open a folder by passing it as folder with the same query.');
    const queryPage = await asker('history_topics', { folder: queryFolder, query: ['lit'] });
    assert.equal(queryPage.isError, false, queryPage.text);
    const queryTitle = queryPage.text.split('\n').find(line => titles.includes(line));
    assert.notEqual(queryTitle, undefined, `the folder of the query opens to a title:\n${queryPage.text}`);
    const queryRead = await asker('history_topics', { topic: queryTitle });
    assert.equal(queryRead.isError, false, queryRead.text);
    assert.ok(queryRead.text.includes(literalOf(titles.indexOf(queryTitle))), queryRead.text);
    const opened = await tool('history_topics', { folder });
    assert.equal(opened.isError, false, opened.text);
    const title = opened.text.split('\n').find(line => titles.includes(line));
    assert.notEqual(title, undefined, `the folder opens to a title:\n${opened.text}`);
    const literal = literalOf(titles.indexOf(title));
    const read = await tool('history_topics', { topic: title });
    assert.equal(read.isError, false, read.text);
    assert.ok(read.text.includes(literal), read.text);
    const found = await tool('history_topics', { query: [literal] });
    assert.ok(found.text.split('\n').includes(title), found.text);
    console.log(JSON.stringify({ folder, title, rootLines: root.length, queryFolder, queryTitle }));
    await rig.ctx.fiber.dispose();
  },

  // An automatic handoff outside the inner mode: the file read before the skeleton is read again after it and stays whole.
  async 'bound-auto'() {
    const rig = await rigOf();
    rig.state.behave = () => 'DO HANDOFF';
    const agent = await rig.create('auto');
    await turnOf(agent, rig.llm, `tool:read ${JSON.stringify({ file_path: KEPT })}`);
    await turnOf(agent, rig.llm, 'ask 2');
    rig.plant(agent.session);
    const context = { directory: null };
    await autoHandoff({ rig, agent, steps: handoffSteps({ context }), context, trigger: () => turnOf(agent, rig.llm, 'the step the gate hands off') });
    await rig.ctx.fiber.dispose();
  },

  // An automatic handoff of a session the inner mode has sealed: the read before the skeleton is out of the surface behind a carrier, and the handoff holds its lines all the same.
  async 'bound-auto-sealed'() {
    const rig = await rigOf({ padding: REPLY_PADDING });
    const agent = await rig.create('sealed');
    assert.deepEqual(await rig.call('inner-mode/select', { sessionId: agent.session.id, enabled: true }), { ok: true, value: {} });
    await turnOf(agent, rig.llm, `tool:read ${JSON.stringify({ file_path: KEPT })}`);
    const read = typed(agent.session, 'tool/result')[0].seq;
    for (let turn = 0; turn < SEAL_WAIT_TURNS && carriersOf(agent.session).length === 0; turn += 1) await turnOf(agent, rig.llm, `ask ${turn}`);
    assert.equal(carriersOf(agent.session).length, 1, 'the session was sealed');
    assert.equal(agent.session.surface.nodes.includes(read), false, 'the read of the file is out of the surface');
    rig.state.behave = () => 'DO HANDOFF';
    rig.plant(agent.session);
    const trigger = async () => {
      for (let turn = 0; turn < 2 * SEAL_WAIT_TURNS && resultOf(agent.session, 'bound-prepare') === undefined; turn += 1) await turnOf(agent, rig.llm, `later ${turn}`);
    };
    const context = { directory: null };
    await autoHandoff({ rig, agent, steps: handoffSteps({ context, again: false }), context, trigger });
    await rig.ctx.fiber.dispose();
  },
};

if (SCENARIOS[scenario] === undefined) throw new Error(`no scenario ${scenario}`);
await SCENARIOS[scenario]();
