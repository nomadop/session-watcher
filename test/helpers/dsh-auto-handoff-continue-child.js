// test/helpers/dsh-auto-handoff-continue-child.js — the auto handoff's continuation of the shipped host entry over the real DSH loop (`dsh-shipped-loop.js`): how a ready handoff the model prepared behind the entry is loaded at the stop point of the turn that prepared it, replaces the old surface and is admitted by the host's own next step, run in a fresh Node process by `test/dsh.auto-handoff-continue.integration.test.js`.
// The process starts with `HOME`, `DSH_HOME` and `TMPDIR` inside the fixture the parent made, and the session works in that temp directory, not in the package's. A scenario that fails an assertion exits non-zero with it on stderr; what it writes to stdout is the evidence the case reports.
// The model is a script over the real tool runtime: it calls the real `prepare_handoff`, and the host reads that tool's own result from the log, so nothing here writes a ready handoff of its own.
import assert from 'node:assert/strict';
import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';

import { eventFactsOf } from '../../lib/harness/dsh/event-facts.js';
import { defaultDbPath } from '../../lib/store.js';
import { BUCKET_SCORE_INTERVAL_CALLS } from '../../lib/auto-handoff/calibration.js';
import { fromCheckout, mountShippedLoop, REPLY_PADDING, SEAL_TURNS, slotNotes, turnOf, untilLive } from './dsh-shipped-loop.js';

const [scenario] = process.argv.slice(2);
const ROOT = realpathSync(process.env.TMPDIR);
const ROUTE = { provider: 'mock', model: 'continue-model' };
// The entry's and the load's source kinds and the plugin record of a wallet reminder, as literals the scenarios hold independently of the host.
const ENTRY_KIND = 'session-watcher-auto-handoff';
const LOAD_KIND = 'session-watcher-load';
const CHECKPOINT_KIND = 'compact-checkpoint';
const CARRIER_KIND = 'session-watcher-inner-seal';
const WALLET_RECORD = 'plugin:session-watcher/wallet-alert';
const PREPARE_CALL = 'prepare-call';

const textsIn = message => (message.content ?? []).filter(block => block.type === 'text').map(block => block.text).join('\n');
const requestsOf = (adapter, kind) => adapter.requests.filter(request => request.kind === kind);
const isEntry = message => message?.source?.kind === ENTRY_KIND;
const kindOf = message => (message.role === 'system' ? 'system' : message.role === 'user' ? message.source.kind : message.role);
// The kinds of a request's messages, the host's own runtime context left out: it follows the first request of a series wherever the surface stands.
const kindsOfRequest = request => request.messages.map(kindOf).filter(kind => kind !== 'runtime-context');
// The user's own message the model answers: the newest one the user's source states, which is the loaded handoff's tail once it has been admitted.
const askedOf = options => options.messages.findLast(message => message.source?.kind === 'user');
const kindsFrom = (adapter, session, from) => adapter.requests.slice(from).filter(request => request.sessionId === session.id).map(request => request.kind);
const typed = (session, type) => session.snapshotEvents().filter(event => event.type === type);
const entriesOf = session => typed(session, 'user/message').filter(event => isEntry(event.data));
const resultOf = (session, callId) => typed(session, 'tool/result').map(event => event.data.message).find(message => message.toolCallId === callId);
const headsOf = text => [...text.matchAll(/^T\s+(\d+) \| U/gm)].map(match => Number(match[1]));
const slotsOf = text => [...text.matchAll(/^## NOTE\[(\d+)\]/gm)].map(match => Number(match[1]));
const lastTool = options => (options.messages.at(-1)?.role === 'tool' ? options.messages.at(-1) : undefined);

// A turn whose user text is `tool:<name> <arguments>` makes the model call that tool once with the text after the name as its raw arguments, then answer; any other turn is answered with text.
function plainReply(n, options) {
  const asked = options.messages.at(-1)?.role === 'user' ? options.messages.findLast(message => message.source?.kind === 'user') : undefined;
  const match = /^tool:(\w+) (.*)$/s.exec(textsIn(asked ?? {}));
  return match === null ? `reply ${n}` : { toolCalls: [{ id: `call-${n}`, name: match[1], arguments: match[2] }] };
}

// The action runs as the committed record `match` says it is, synchronously, once the commit stands. Answers the call that takes the hook off.
const onCommit = (agent, match, action) => {
  const commit = agent.session.commit;
  agent.session.commit = function acting(event, entry) {
    const committed = commit.call(this, event, entry);
    if (match(event)) action(event);
    return committed;
  };
  return () => { delete agent.session.commit; };
};
// The log refuses the record `match` says it is, before it enters the log, as the host's commit does when it throws. Answers the call that takes the hook off.
const refuseOn = (agent, match) => {
  const commit = agent.session.commit;
  agent.session.commit = function refusing(event, entry) {
    if (match(event)) throw new Error(`the log refused ${event.type}`);
    return commit.call(this, event, entry);
  };
  return () => { delete agent.session.commit; };
};
const isPrepareResult = event => event.type === 'tool/result' && event.data.message.toolCallId === PREPARE_CALL;
const tokenOf = event => JSON.parse(textsIn(event.data.message)).load_token;
// The turn that began at the log's seq `at` ended as its `turn/end` reason's kind.
const endedAs = (agent, at) => agent.session.snapshotEvents().slice(at).findLast(event => event.type === 'turn/end').data.reason;
// The keep list of the handoff of `token` made one that cannot be parsed, in the store the host reads, and put back: the load then finds the handoff and answers `corrupt_handoff`, as it does for a row a writer left broken. The store is the host's own file under the fixture's home, opened by a second connection.
function corruptKeep(token) {
  const db = new DatabaseSync(defaultDbPath());
  const { paths_to_keep: kept } = db.prepare('SELECT paths_to_keep FROM handoff WHERE load_token = ?').get(token);
  assert.equal(db.prepare('UPDATE handoff SET paths_to_keep = ? WHERE load_token = ?').run('{', token).changes, 1);
  return () => {
    assert.equal(db.prepare('UPDATE handoff SET paths_to_keep = ? WHERE load_token = ?').run(kept, token).changes, 1);
    db.close();
  };
}
// Writing a load row of the store refused, as a store that cannot be written does: the delivery is then unavailable and records nothing. The trigger is dropped by the call this answers.
function refuseLoadRows() {
  const db = new DatabaseSync(defaultDbPath());
  db.exec("CREATE TRIGGER sw_refuse_load BEFORE INSERT ON handoff_load BEGIN SELECT RAISE(ABORT, 'the store refused the load row'); END");
  return () => {
    db.exec('DROP TRIGGER sw_refuse_load');
    db.close();
  };
}
// Whether the kept paths of the handoff of `token` carry the hashes a delivery stamps, read from the host's own store file by a second connection.
function loadHashed(token) {
  const db = new DatabaseSync(defaultDbPath());
  try {
    return db.prepare('SELECT paths_to_keep FROM handoff WHERE load_token = ?').get(token).paths_to_keep.includes('"hl"');
  } finally {
    db.close();
  }
}
// The tokens of the handoffs the store holds as delivered, in the order they were prepared: what a load that reached the delivery leaves, read from the host's own store file by a second connection.
function deliveredTokens() {
  const db = new DatabaseSync(defaultDbPath());
  try {
    return db.prepare('SELECT load_token FROM handoff WHERE delivered_at IS NOT NULL ORDER BY handoff_id').all().map(row => row.load_token);
  } finally {
    db.close();
  }
}
// The id the store gave the handoff of `token`, read from the host's own store file by a second connection.
function handoffIdOf(token) {
  const db = new DatabaseSync(defaultDbPath());
  try {
    return db.prepare('SELECT handoff_id FROM handoff WHERE load_token = ?').get(token).handoff_id;
  } finally {
    db.close();
  }
}
// The load rows the store holds, `{ token, sessionId, claim }` by the handoff's token and the loading session, in the order of their `loaded_at`, read from the host's own store file by a second connection: the persisted record of a load, whatever the handoff's delivered stamp says.
function loadAttempts() {
  const db = new DatabaseSync(defaultDbPath());
  try {
    return db.prepare('SELECT h.load_token AS token, l.session_id AS sessionId, l.claim_result AS claim FROM handoff_load AS l JOIN handoff AS h ON h.handoff_id = l.handoff_id ORDER BY l.loaded_at').all().map(row => ({ ...row }));
  } finally {
    db.close();
  }
}
// `action` runs ahead of each stat of the kept file through the real `fs` service, the version the load's observation is taken at, so a scenario acts while the load is under way; `reads` holds the targets asked for. Answers `reads` and the call that takes the hook off.
function beforeLoadRead(rig, action) {
  const { fs } = rig.ctx;
  const { stat } = fs;
  const reads = [];
  fs.stat = async function acting(target, ...rest) {
    if (target.displayPath.endsWith('kept.txt')) {
      reads.push(target);
      await action(target);
    }
    return stat.call(this, target, ...rest);
  };
  return { reads, restore: () => { delete fs.stat; } };
}
// The switch goes off at the stop point of `agent`'s turn, ahead of the continuation's own listener, once `arm` is called: the preparation stays ready on the surface behind a turn that completes. Answers `arm` and the call that takes the hook off.
function offAtStop(rig, agent) {
  let armed = false;
  const stop = rig.ctx.on('agent/turn-stopping', async (payload) => {
    if (armed && payload.agent === agent) {
      armed = false;
      await rig.save({ autoHandoff: false });
    }
  }, { prepend: true });
  return { arm: () => { armed = true; }, fired: () => !armed, stop };
}
// The user's own message `text` and the kinds of the surface's nodes in order: the head, what the clear left, and what the step admitted.
const surfaceKinds = session => session.surface.nodes.map(seq => {
  const event = session.eventAt(seq);
  return event.type === 'user/message' ? event.data.source.kind : event.type;
});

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
async function rigOf({ settings = { autoHandoff: true }, ...options } = {}) {
  const state = { behave: () => 'DO NOT HANDOFF', script: null };
  const rig = await mountShippedLoop({
    tools: true, persistence: true, settings,
    reply: (n, replyOptions) => state.script?.(n, replyOptions) ?? plainReply(n, replyOptions),
    gate: gateOptions => state.behave(gateOptions),
    summary,
    ...options,
  });
  // The title service of a deployment that mounts one: each rename is recorded, so a load that names the session after its handoff's next task shows.
  const titled = [];
  rig.ctx.provide('sessionTitle', { rename(session, title) { titled.push({ id: session.id, title }); return { title, messageSeqs: [], source: { kind: 'user' }, eventSeq: titled.length, updatedAt: titled.length }; } });
  const { appendPluginRecord } = await fromCheckout('packages/core/session-store/lib/index.js');
  const plant = (session, epoch = 0) => appendPluginRecord(session, WALLET_RECORD, { v: 1, epoch, lap: 1, lamp: 'green', L: 1, bDefault: 1, u: 1, br: 1 });
  // A session that has read `kept.txt` in its first turn and taken `turns - 1` plain turns after it, with a reminder pending since its second turn; one under the inner mode (`inner`) takes `turns` plain turns and reads nothing, and so does one of a composition with no native file tools (`reads: false`).
  const session = async (label, { inner = false, reads = !inner, turns = inner ? SEAL_TURNS : 2 } = {}) => {
    const agent = await rig.harness.create(`continue-${label}-${Date.now().toString(16)}`, ROUTE, { cwd: process.env.TMPDIR });
    await untilLive(rig.call, agent.session.id);
    if (inner) assert.deepEqual(await rig.call('inner-mode/select', { sessionId: agent.session.id, enabled: true }), { ok: true, value: {} });
    else if (reads) await turnOf(agent, rig.llm, `tool:read ${JSON.stringify({ file_path: join(ROOT, 'kept.txt') })}`);
    let alertSeq = null;
    for (let turn = reads ? 2 : 1; turn <= turns; turn += 1) {
      await turnOf(agent, rig.llm, `ask ${turn}`);
      if (turn === 2) alertSeq = plant(agent.session);
    }
    return { agent, alertSeq };
  };
  writeFileSync(join(ROOT, 'kept.txt'), Array.from({ length: 12 }, (_, index) => `kept line ${index + 1}`).join('\n') + '\n');
  return { ...rig, state, session, plant, titled };
}

// The model script of a handoff run: the entry has it prepare the handoff for real, the request that carries the loaded handoff has it write a file with the real tool and then answer, and any other request is left to the plain reply. `seen` collects what the script saw of the requests it answered.
function handoffScript(state, { prepare = { summary: 'The summary of the work so far.', next_task: 'Write the continued file.' }, seen = [], onEntry = () => {} } = {}) {
  state.script = (n, options) => {
    const last = options.messages.at(-1);
    if (isEntry(last)) {
      onEntry();
      return { toolCalls: [{ id: PREPARE_CALL, name: 'prepare_handoff', arguments: JSON.stringify(prepare) }] };
    }
    if (last?.role !== 'tool' && /established current state of the task/.test(textsIn(askedOf(options) ?? {}))) {
      seen.push(kindsOfRequest(options));
      return { toolCalls: [{ id: 'write-call', name: 'write', arguments: JSON.stringify({ file_path: join(ROOT, 'continued.txt'), content: 'the work is carried on\n' }) }] };
    }
    if (lastTool(options)?.toolCallId === 'write-call') return 'the work is carried on';
    return undefined;
  };
  return seen;
}

const RULES = { old: 'Workspace rule of the segment the handoff leaves.', next: 'Workspace rule the handoff continues under.' };
const CATALOG_KIND = 'skill-catalog';
const RULES_KIND = 'agent-instructions';

// The tool result the request ends in, ignoring the context messages the native producers fold in behind it; none where a model message follows the newest result.
const pendingResult = (options) => {
  const newest = options.messages.findLast(message => message.role === 'tool' || message.role === 'model');
  return newest?.role === 'tool' ? newest : undefined;
};

// The one request that carries the ready result to the model, which the host sends as it sends any result: the old surface's request, holding no checkpoint and no payload yet.
const answeringOf = (requests) => {
  const answering = requests.filter(request => pendingResult(request)?.toolCallId === PREPARE_CALL);
  assert.equal(answering.length, 1, 'one request carries the ready result to the model');
  assert.equal(kindsOfRequest(answering[0]).some(kind => kind === CHECKPOINT_KIND || kind === LOAD_KIND), false, `on the old surface, before any checkpoint or payload: ${kindsOfRequest(answering[0]).join()}`);
  return answering[0];
};

// One session through a handoff whose workspace rules change on the way, the real rule and skill producers mounted: the first request of the new segment is read for the rules and the catalog it carries, and the log for where they were committed.
async function nativeRulesOf({ inner }) {
  const rulesFile = join(ROOT, 'AGENTS.md');
  writeFileSync(rulesFile, `${RULES.old}\n`);
  const rig = await rigOf({ contexts: true, skills: true, ...(inner ? { padding: REPLY_PADDING } : {}) });
  const { adapter, state, llm } = rig;
  state.behave = () => 'DO HANDOFF';
  const { agent } = await rig.session('rules', { inner });
  const sessionId = agent.session.id;
  const mains = () => requestsOf(adapter, 'main').filter(request => request.sessionId === sessionId);
  const ruleOf = request => request.messages.find(message => message.source?.kind === RULES_KIND);
  const leaving = ruleOf(mains().at(-1));
  assert.ok(leaving !== undefined && textsIn(leaving).includes(RULES.old), 'the segment the handoff leaves holds the rules as they were');

  const prepare = { id: PREPARE_CALL, name: 'prepare_handoff', arguments: JSON.stringify({ summary: 'The summary of the work so far.', next_task: 'Write the continued file.' }) };
  state.script = (n, options) => {
    if (isEntry(options.messages.at(-1))) {
      writeFileSync(rulesFile, `${RULES.next}\n`);
      return { toolCalls: [inner ? { id: 'skeleton-call', name: 'get_turn_skeleton', arguments: '{}' } : prepare] };
    }
    const result = pendingResult(options);
    if (result?.toolCallId === 'skeleton-call') return { toolCalls: [prepare] };
    if (result?.toolCallId === 'write-call') return 'the work is carried on';
    if (result === undefined && /established current state of the task/.test(textsIn(askedOf(options) ?? {}))) {
      return { toolCalls: [{ id: 'write-call', name: 'write', arguments: JSON.stringify({ file_path: join(ROOT, 'continued.txt'), content: 'the work is carried on\n' }) }] };
    }
    return undefined;
  };
  const turns = typed(agent.session, 'turn/start').length;
  const from = adapter.requests.length;
  await turnOf(agent, llm, 'the step the gate hands off');

  assert.equal(JSON.parse(textsIn(resultOf(agent.session, PREPARE_CALL))).status, 'ready', 'the real tool prepared the handoff');
  answeringOf(mains());
  const continued = mains().find(request => request.messages.some(message => message.source?.kind === LOAD_KIND));
  const seen = kindsOfRequest(continued);
  // The inner session read no file, so its load is the payload alone.
  const loads = inner ? [LOAD_KIND] : [LOAD_KIND, LOAD_KIND];
  const claimed = ['system', CHECKPOINT_KIND, ...loads, 'user'];
  assert.deepEqual(seen.slice(0, claimed.length), claimed, `the head, the checkpoint, the payload, the reads and the tail keep their order: ${seen.join()}`);
  assert.deepEqual(seen.slice(claimed.length).sort(), [RULES_KIND, CATALOG_KIND].sort(), `the native rules and the catalog follow: ${seen.join()}`);
  assert.match(textsIn(askedOf(continued)), /continue the task directly from its next step/);
  assert.doesNotMatch(textsIn(askedOf(continued)), /wait for the user to confirm/);
  const rules = ruleOf(continued);
  assert.equal(rules.source.baseline, true, 'the rules are the baseline the producer reads for the new surface');
  assert.ok(textsIn(rules).includes(RULES.next), 'the file as it stands at the continuation');
  assert.ok(!textsIn(rules).includes(RULES.old), 'not the old segment\'s bytes');
  assert.match(textsIn(continued.messages.find(message => message.source?.kind === CATALOG_KIND)), /sw-handoff/, 'the catalog lists the skills the session has');

  const events = agent.session.snapshotEvents();
  const checkpoint = events.findLast(event => event.type === 'user/message' && event.data.source?.kind === CHECKPOINT_KIND);
  const header = events.find(event => event.type === 'request/header' && event.seq > checkpoint.seq);
  for (const kind of [RULES_KIND, CATALOG_KIND]) {
    const committed = events.find(event => event.type === 'user/message' && event.data.source?.kind === kind && event.seq > checkpoint.seq);
    assert.ok(committed !== undefined && committed.seq < header.seq, `${kind} is committed after the checkpoint and before the request's header`);
  }
  const ready = events.find(isPrepareResult);
  const start = typed(agent.session, 'compaction/start').at(-1);
  // The model's own answer to the result is in the log before the clear: the stop point it reached is the one that continues.
  const reply = events.find(event => event.type === 'assistant/message' && event.seq > ready.seq);
  assert.ok(reply !== undefined && reply.seq < start.seq, 'the natural reply is committed before the clear');
  assert.equal(reply.data.message.content.some(block => block.type === 'tool-call'), false, 'a reply that stops the turn');
  assert.equal(reply.data.turn, ready.data.turn, 'in the turn that prepared the handoff');
  assert.ok(reply.data.step > ready.data.step, 'in a step of its own, after the one that prepared it');
  assert.equal(start.data.turn, ready.data.turn, 'cleared in the turn that prepared it');
  assert.equal(events.some(event => event.type === 'turn/end' && event.seq > ready.seq && event.seq < checkpoint.seq), false, 'no turn ended between the preparation and the clear');
  assert.equal(typed(agent.session, 'turn/start').length, turns + 1, 'the handoff and the work after it are one host turn');
  assert.equal(events.filter(event => event.type === 'turn/end').at(-1).data.reason.kind, 'completed');
  const kinds = kindsFrom(adapter, agent.session, from);
  assert.equal(kinds.filter(kind => kind === 'main').length, inner ? 5 : 4, `the preparation's steps, the reply to its result, the continued step and its work: ${kinds.join()}`);
  console.log(JSON.stringify({ inner, kinds, continued: seen }));
  await rig.ctx.fiber.dispose();
}

const SCENARIOS = {
  // The handoff the model prepared behind the entry is continued at the stop point of the turn that prepared it: the host sends the ready result to the model on the old surface as any result, and once the model's own reply stops the turn the handoff is loaded, replaces the old surface behind the system head and is admitted by the turn's next step, after which the model works on from the tail message with no new input and no wait for the user, in the same host turn.
  async 'continue-main'() {
    const rig = await rigOf();
    const { adapter, state, llm } = rig;
    state.behave = () => 'DO HANDOFF';
    const { agent } = await rig.session('main');
    const seen = handoffScript(state);
    const from = adapter.requests.length;
    await turnOf(agent, llm, 'the step the gate hands off');

    assert.deepEqual(kindsFrom(adapter, agent.session, from), ['gate', 'main', 'main', 'main', 'main'], 'the entry\'s step, the reply to the preparation\'s result, the continued step and the work after it');
    const prepared = JSON.parse(textsIn(resultOf(agent.session, PREPARE_CALL)));
    assert.equal(prepared.status, 'ready', 'the real tool prepared the handoff');
    const token = prepared.load_token;
    const [, continued] = requestsOf(adapter, 'main').slice(-3);
    answeringOf(requestsOf(adapter, 'main'));
    const ready = agent.session.snapshotEvents().find(isPrepareResult);
    const reply = agent.session.snapshotEvents().find(event => event.type === 'assistant/message' && event.seq > ready.seq);
    assert.ok(reply !== undefined && reply.seq < typed(agent.session, 'compaction/start')[0].seq, 'the model\'s own reply to the result is in the log before the clear');
    assert.deepEqual(kindsOfRequest(continued), ['system', CHECKPOINT_KIND, LOAD_KIND, LOAD_KIND, 'user'], 'nothing of the old surface is in the request: the head, the checkpoint, the load and the tail');
    const [, checkpoint, payload] = continued.messages;
    const tail = askedOf(continued);
    assert.ok(textsIn(checkpoint).includes(token), 'the checkpoint carries the token');
    const delivered = JSON.parse(textsIn(payload));
    assert.equal(delivered.load_token, token, 'the payload is the delivery of that token');
    assert.deepEqual(Object.keys(delivered).sort(), ['handoff_id', 'history_notes', 'lineage', 'load_token', 'summary'], 'the payload holds what the handoff resumes from and its id, not what the host plans the reads by');
    assert.equal(delivered.handoff_id, handoffIdOf(token), 'the id of the stored handoff');
    assert.equal(delivered.summary, 'The summary of the work so far.');
    assert.deepEqual(delivered.lineage, [], 'the lineage of a handoff prepared in its first session');
    assert.match(delivered.history_notes, /^Past work, oldest to newest\..*\n\nno notes in S1$/s, 'the notes page as the delivery builds it, text whole');
    assert.match(textsIn(continued.messages[3]), /kept line 1\b/, 'the read message holds the lines the host read');
    const monitor = await rig.call('inner-monitor', { sessionId: agent.session.id });
    assert.equal(monitor.ok, true);
    assert.deepEqual(monitor.value.handoffs.map(({ type, token }) => ({ type, token })), [{ type: 'continue', token }], 'the automatic checkpoint identifies the load as a continuation');
    assert.deepEqual(monitor.value.handoffs.map(({ createdAt, kept, skills, nextTask }) => ({ createdAt, kept, skills, nextTask })), [{ createdAt: null, kept: null, skills: 0, nextTask: 'Write the continued file.' }], 'the id the payload carries finds the handoff\'s next task; what it no longer carries reads as the monitor\'s defaults');
    const [row] = monitor.value.handoffs;
    const detail = await rig.call('inner-monitor/handoff', { sessionId: agent.session.id, handoff: row.id });
    assert.equal(detail.ok, true, JSON.stringify(detail));
    assert.deepEqual([detail.value.summary, detail.value.historyNotes, detail.value.turns], ['The summary of the work so far.', delivered.history_notes, []], 'the detail keeps the notes text; the handoff of the first session has no notes blocks to look up by its id');
    assert.match(textsIn(tail), /continue the task directly from its next step/);
    assert.doesNotMatch(textsIn(tail), /wait for the user to confirm/);
    assert.deepEqual(seen, [kindsOfRequest(continued)]);

    const [start] = typed(agent.session, 'compaction/start');
    const [end] = typed(agent.session, 'compaction/end');
    assert.equal(typed(agent.session, 'compaction/start').length, 1, 'one clear');
    assert.ok(Number.isInteger(start.data.turn) && start.data.turn === end.data.turn, 'owned by the turn it was made in');
    assert.equal(Object.hasOwn(start.data, 'sourceCommandId'), false, 'no command made it');
    const epochs = [...eventFactsOf(agent.session.snapshotEvents())].filter(([, fact]) => fact.epoch);
    assert.equal(epochs.length, 1, 'the clear opened a new Context Epoch');
    assert.equal(resultOf(agent.session, 'write-call').isError, false);
    assert.equal(agent.session.snapshotEvents().filter(event => event.type === 'turn/end').at(-1).data.reason.kind, 'completed');
    console.log(JSON.stringify({ kinds: kindsFrom(adapter, agent.session, from), continued: kindsOfRequest(continued), entries: entriesOf(agent.session).length }));
    await rig.ctx.fiber.dispose();
  },

  // A load that began and did not come to its end changes nothing of the surface: it fails, is cancelled, or finds the switch off by the time it returns, and in each case no clear is written and no payload is queued; the model has answered the ready result on the old surface, the handoff stands there, and the next message goes the same way and continues it, its own message in the surface once and ahead of the payload.
  async 'continue-load-faults'() {
    const rig = await rigOf();
    const { adapter, state, llm } = rig;
    state.behave = () => 'DO HANDOFF';
    const evidence = {};
    // The faulty step: the turn that makes the handoff ready and ends with the fault. `fault` is told the token and answers what the load runs ahead of its reads.
    const faulty = async (label, fault) => {
      const { agent } = await rig.session(label);
      handoffScript(state);
      const restores = [];
      const loadReads = { reads: [] };
      restores.push(onCommit(agent, isPrepareResult, (event) => {
        const armed = fault(tokenOf(event), agent);
        Object.assign(loadReads, armed.hook);
        restores.push(armed.restore);
      }));
      const at = agent.session.seq;
      const from = adapter.requests.length;
      await turnOf(agent, llm, 'the step the gate hands off');
      return { agent, at, from, loadReads, restore: () => restores.forEach(restore => restore()) };
    };
    // Nothing of the continuation stands on the surface of a session whose load did not come to its end, and nothing of the delivery in the store: no delivery, no load row, no hashes, no title.
    const undelivered = (token) => {
      assert.equal(deliveredTokens().includes(token), false, 'no delivery');
      assert.deepEqual(loadAttempts().filter(attempt => attempt.token === token), [], 'no load row');
      assert.equal(loadHashed(token), false, 'no load hashes');
      assert.deepEqual(rig.titled, [], 'no title');
    };
    const untouched = (agent, loadReads, token) => {
      assert.ok(loadReads.reads.length > 0, 'the load reached the observed read of the kept file');
      undelivered(token);
      assert.equal(typed(agent.session, 'compaction/start').length, 0, 'no clear is written');
      assert.equal(agent.session.snapshotEvents().filter(event => event.type === 'user/message' && [LOAD_KIND, CHECKPOINT_KIND].includes(event.data.source?.kind)).length, 0, 'no payload and no checkpoint');
      assert.equal(entriesOf(agent.session).length, 1, 'the entry stands');
      assert.equal(JSON.parse(textsIn(resultOf(agent.session, PREPARE_CALL))).status, 'ready', 'and the ready handoff behind it');
    };
    // The next message with nothing in the way: the host admits it as it admits any, once and on the old surface, and the stop point after the step it starts continues the handoff, whose clear shadows the message with the rest of the old surface.
    const resumed = async (agent, token, label) => {
      const next = adapter.requests.length;
      await turnOf(agent, llm, label);
      assert.deepEqual(kindsFrom(adapter, agent.session, next), ['main', 'main', 'main'], 'the message\'s own step, the continued step and the work after it');
      assert.equal(typed(agent.session, 'compaction/start').length, 1);
      const kinds = surfaceKinds(agent.session);
      assert.deepEqual(kinds.slice(0, 5), ['system/message', CHECKPOINT_KIND, LOAD_KIND, LOAD_KIND, 'user'], kinds.join());
      const users = typed(agent.session, 'user/message').filter(event => textsIn(event.data) === label);
      assert.equal(users.length, 1, 'the message is in the log once');
      assert.equal(agent.session.surface.nodes.includes(users[0].seq), false, 'admitted on the old surface, which the clear shadows');
      const [own, continued] = requestsOf(adapter, 'main').slice(-3);
      assert.ok(own.messages.some(message => message.source?.kind === 'user' && textsIn(message) === label), 'the message was in the request of its own step');
      assert.equal(typed(agent.session, 'tool/result').filter(event => event.data.message.toolCallId === PREPARE_CALL).length, 1);
      assert.ok(textsIn(continued.messages.find(message => message.source?.kind === CHECKPOINT_KIND)).includes(token));
      // The retry is the delivery: recorded once, by the session, with the hashes, and the session named after the handoff's next task once.
      assert.equal(deliveredTokens().filter(delivered => delivered === token).length, 1, 'the one delivery');
      assert.deepEqual(loadAttempts().filter(attempt => attempt.token === token), [{ token, sessionId: agent.session.id, claim: 'primary' }], 'the one load row');
      assert.equal(loadHashed(token), true, 'with its hashes');
      assert.deepEqual(rig.titled, [{ id: agent.session.id, title: 'Write the continued file.' }], 'and the one title');
      rig.titled.length = 0;
    };

    // The load fails: the keep list of the handoff cannot be parsed when the delivery reads it.
    {
      let restoreRow;
      let token;
      const run = await faulty('fail', (prepared) => {
        token = prepared;
        restoreRow = corruptKeep(prepared);
        return { hook: {}, restore: () => {} };
      });
      const { agent } = run;
      const ended = endedAs(agent, run.at);
      assert.equal(ended.kind, 'error');
      assert.match(ended.error.message, new RegExp(`the auto handoff ${token} could not be loaded: Loading failed: corrupt_handoff`), 'the delivery\'s own failure ends the turn, with the token');
      undelivered(token);
      assert.deepEqual(kindsFrom(adapter, agent.session, run.from), ['gate', 'main', 'main'], 'the entry\'s step and the reply to the preparation\'s result, the load at the stop point behind it ending the turn');
      assert.equal(typed(agent.session, 'compaction/start').length, 0);
      assert.equal(agent.session.snapshotEvents().filter(event => event.type === 'user/message' && [LOAD_KIND, CHECKPOINT_KIND].includes(event.data.source?.kind)).length, 0);
      assert.equal(entriesOf(agent.session).length, 1);
      assert.equal(JSON.parse(textsIn(resultOf(agent.session, PREPARE_CALL))).status, 'ready', 'the ready handoff stands');
      restoreRow();
      run.restore();
      await resumed(agent, token, 'go on after the failed load');
      evidence.failed = ended.error.message;
    }

    // The load is cancelled while it reads.
    {
      let token;
      const run = await faulty('cancel', (prepared, agent) => {
        token = prepared;
        const hook = beforeLoadRead(rig, () => agent.cancel({ kind: 'user' }));
        return { hook, restore: hook.restore };
      });
      const { agent } = run;
      assert.equal(endedAs(agent, run.at).kind, 'aborted');
      untouched(agent, run.loadReads, token);
      assert.deepEqual(kindsFrom(adapter, agent.session, run.from), ['gate', 'main', 'main'], 'the entry\'s step and the reply to the preparation\'s result');
      run.restore();
      await resumed(agent, token, 'go on after the cancelled load');
      evidence.cancelled = run.loadReads.reads.length;
    }

    // The switch is turned off while the load reads: the load comes back, nothing is cleared or queued, and the turn closes at its stop point with the model's reply to the preparation's result as its last message.
    {
      let token;
      const run = await faulty('off', (prepared) => {
        token = prepared;
        const hook = beforeLoadRead(rig, () => rig.save({ autoHandoff: false }));
        return { hook, restore: hook.restore };
      });
      const { agent } = run;
      assert.equal(endedAs(agent, run.at).kind, 'completed', 'the turn closes as it would');
      assert.deepEqual(kindsFrom(adapter, agent.session, run.from), ['gate', 'main', 'main'], 'the entry\'s step and the reply to the preparation\'s result');
      untouched(agent, run.loadReads, token);
      run.restore();
      await rig.save({ autoHandoff: true });
      await resumed(agent, token, 'go on with the switch on again');
      evidence.off = run.loadReads.reads.length;
    }
    console.log(JSON.stringify(evidence));
    await rig.ctx.fiber.dispose();
  },

  // The delivery is recorded once the files are read and ahead of the clear, and what it leaves is the store's: a delivery the store cannot record ends the stop point with its reason and the token and leaves the surface and the store as they were, and the next message continues the handoff; a clear refused before its checkpoint leaves the delivery recorded and the surface as it was, and the delivery has closed the readiness, so nothing loads or clears again and no tool is refused.
  async 'continue-commit-faults'() {
    const rig = await rigOf();
    const { adapter, state, llm } = rig;
    state.behave = () => 'DO HANDOFF';
    const deliveriesOf = token => ({
      delivered: deliveredTokens().filter(delivered => delivered === token),
      rows: loadAttempts().filter(attempt => attempt.token === token),
    });
    const loadedKinds = session => session.snapshotEvents().filter(event => event.type === 'user/message' && [LOAD_KIND, CHECKPOINT_KIND].includes(event.data.source?.kind)).length;
    const evidence = {};

    // The store refuses the load row: nothing is recorded, hashed or titled.
    {
      const { agent } = await rig.session('unrecorded');
      handoffScript(state);
      let restoreStore;
      let token;
      const restoreHook = onCommit(agent, isPrepareResult, (event) => {
        token = tokenOf(event);
        restoreStore = refuseLoadRows();
      });
      const at = agent.session.seq;
      const from = adapter.requests.length;
      await turnOf(agent, llm, 'the step the gate hands off');
      restoreHook();
      const ended = endedAs(agent, at);
      assert.equal(ended.kind, 'error');
      assert.match(ended.error.message, new RegExp(`the auto handoff ${token} could not be loaded: Loading failed: handoff_delivery_unavailable`), 'the delivery\'s own failure ends the turn, with the token');
      assert.deepEqual(deliveriesOf(token), { delivered: [], rows: [] });
      assert.equal(loadHashed(token), false, 'no load hashes');
      assert.deepEqual(rig.titled, [], 'no title');
      assert.equal(typed(agent.session, 'compaction/start').length, 0, 'no clear');
      assert.equal(loadedKinds(agent.session), 0, 'no payload and no checkpoint');
      assert.deepEqual(kindsFrom(adapter, agent.session, from), ['gate', 'main', 'main'], 'the entry\'s step and the reply to the preparation\'s result');
      restoreStore();

      const next = adapter.requests.length;
      await turnOf(agent, llm, 'go on once the store takes writes');
      assert.deepEqual(kindsFrom(adapter, agent.session, next), ['main', 'main', 'main'], 'the message\'s own step, the continued step and the work after it');
      assert.equal(typed(agent.session, 'compaction/start').length, 1);
      assert.deepEqual(deliveriesOf(token), { delivered: [token], rows: [{ token, sessionId: agent.session.id, claim: 'primary' }] });
      assert.deepEqual(rig.titled, [{ id: agent.session.id, title: 'Write the continued file.' }]);
      rig.titled.length = 0;
      evidence.unrecorded = ended.error.message;
    }

    // The log refuses the checkpoint of the clear: the delivery stands, the surface is as it was and the ready handoff is closed.
    {
      const { agent } = await rig.session('declined');
      handoffScript(state);
      const restore = refuseOn(agent, event => event.type === 'user/message' && event.data.source?.kind === CHECKPOINT_KIND);
      const at = agent.session.seq;
      await turnOf(agent, llm, 'the step the gate hands off');
      restore();
      const token = tokenOf({ data: { message: resultOf(agent.session, PREPARE_CALL) } });
      const ended = endedAs(agent, at);
      assert.equal(ended.kind, 'error');
      assert.match(ended.error.message, /clearing did not finish: the log refused user\/message/, 'the clear\'s own error ends the turn');
      assert.deepEqual(deliveriesOf(token), { delivered: [token], rows: [{ token, sessionId: agent.session.id, claim: 'primary' }] }, 'the delivery stands');
      assert.deepEqual(rig.titled, [{ id: agent.session.id, title: 'Write the continued file.' }], 'and the session is named after the handoff');
      rig.titled.length = 0;
      const [end] = typed(agent.session, 'compaction/end');
      assert.equal(typed(agent.session, 'compaction/start').length, 1, 'the one attempt');
      assert.equal(typeof end.data.error, 'string', 'closed as failed');
      assert.equal(loadedKinds(agent.session), 0, 'no checkpoint and no payload');
      assert.equal(agent.session.surface.nodes.includes(entriesOf(agent.session)[0].seq), true, 'the surface is as it was, the entry on it');

      const next = adapter.requests.length;
      await turnOf(agent, llm, 'go on');
      await turnOf(agent, llm, 'tool:watcher_status {}');
      assert.equal(kindsFrom(adapter, agent.session, next).includes('gate'), false);
      assert.equal(typed(agent.session, 'compaction/start').length, 1, 'no second clear');
      assert.deepEqual(deliveriesOf(token).delivered, [token], 'and no second delivery');
      assert.equal(typed(agent.session, 'tool/result').at(-1).data.message.isError, false, 'a tool call runs: the delivery lifted the refusal');
      assert.deepEqual(rig.titled, []);
      evidence.declined = ended.error.message;
    }
    console.log(JSON.stringify(evidence));
    await rig.ctx.fiber.dispose();
  },

  // A stop point continues the handoff only where the log says the session owns one that is ready: a preparation with no entry before it, one the model made that failed, and a switch that is off at the stop point each give no continuation; a preparation that failed is made again when the user asks the model to continue, and that new turn's ready handoff continues; an input the host took while the preparation's step ran is admitted once, on the old surface, and the continuation waits for the stop point of the step it started, a pending reminder asking no gate.
  async 'continue-gates'() {
    const rig = await rigOf();
    const { adapter, state, llm } = rig;
    state.behave = () => 'DO HANDOFF';
    const gateRequests = session => requestsOf(adapter, 'gate').filter(request => request.sessionId === session.id).length;
    const evidence = {};

    // A handoff the model prepared with no entry before it, as the manual flow does, is nobody's to continue.
    {
      const { agent } = await rig.session('manual');
      state.behave = () => 'DO NOT HANDOFF';
      const from = adapter.requests.length;
      await turnOf(agent, llm, `tool:prepare_handoff ${JSON.stringify({ summary: 'A summary the user asked for.' })}`);
      await turnOf(agent, llm, 'go on');
      const prepared = JSON.parse(textsIn(typed(agent.session, 'tool/result').at(-1).data.message));
      assert.equal(prepared.status, 'ready', 'a real preparation');
      assert.equal(entriesOf(agent.session).length, 0, 'no entry');
      assert.equal(typed(agent.session, 'compaction/start').length, 0);
      assert.deepEqual(kindsFrom(adapter, agent.session, from), ['gate', 'main', 'main', 'main'], 'the one gate request judged the reminder CONTINUE');
      evidence.manual = kindsFrom(adapter, agent.session, from);
      state.behave = () => 'DO HANDOFF';
    }

    // A preparation that failed leaves the entry and its result on the surface and continues nothing; the user asks to continue, the model prepares it again, and the ready handoff of that new turn is continued, the clear owned by that turn.
    {
      const { agent } = await rig.session('failed-then-ready');
      let attempts = 0;
      state.script = (n, options) => {
        const last = options.messages.at(-1);
        if (isEntry(last) || (last?.role !== 'tool' && /^please continue the handoff$/.test(textsIn(askedOf(options) ?? {})))) {
          attempts += 1;
          return { toolCalls: [{ id: `prepare-${attempts}`, name: 'prepare_handoff', arguments: JSON.stringify(attempts === 1 ? { next_task: 'no summary' } : { summary: 'The summary.' }) }] };
        }
        return undefined;
      };
      const from = adapter.requests.length;
      await turnOf(agent, llm, 'the step the gate hands off');
      assert.deepEqual(kindsFrom(adapter, agent.session, from), ['gate', 'main', 'main'], 'the failed preparation is answered by the model, not continued');
      assert.equal(JSON.parse(textsIn(resultOf(agent.session, 'prepare-1'))).status, 'error');
      assert.equal(typed(agent.session, 'compaction/start').length, 0);
      assert.equal(entriesOf(agent.session).length, 1);

      const next = adapter.requests.length;
      const second = typed(agent.session, 'turn/start').length + 1;
      await turnOf(agent, llm, 'please continue the handoff');
      assert.deepEqual(kindsFrom(adapter, agent.session, next), ['main', 'main', 'main'], 'the model prepares again, answers the ready result and the next step continues');
      assert.equal(JSON.parse(textsIn(resultOf(agent.session, 'prepare-2'))).status, 'ready');
      const [start] = typed(agent.session, 'compaction/start');
      assert.equal(typed(agent.session, 'compaction/start').length, 1);
      assert.equal(start.data.turn, second, 'owned by the turn the ready handoff was continued in');
      assert.equal(gateRequests(agent.session), 1, 'the one gate request of the verdict');
      evidence.failed = { first: kindsFrom(adapter, agent.session, from), second: kindsFrom(adapter, agent.session, next) };
      state.script = null;
    }

    // The switch goes off between the model's reply to the preparation's result and the stop point behind it: no load is asked for and the turn closes with that reply as its last message; the switch on again, the next message continues the ready handoff.
    {
      const { agent } = await rig.session('off-at-stop');
      handoffScript(state);
      const off = offAtStop(rig, agent);
      const reads = beforeLoadRead(rig, () => {});
      off.arm();
      const at = agent.session.seq;
      const from = adapter.requests.length;
      await turnOf(agent, llm, 'the step the gate hands off');
      off.stop();
      assert.equal(off.fired(), true, 'the switch went off at the stop point');
      assert.equal(endedAs(agent, at).kind, 'completed');
      assert.deepEqual(kindsFrom(adapter, agent.session, from), ['gate', 'main', 'main'], 'the entry\'s step and the reply to the preparation\'s result');
      assert.equal(reads.reads.length, 0, 'the load asked for nothing');
      assert.equal(typed(agent.session, 'compaction/start').length, 0);
      assert.equal(entriesOf(agent.session).length, 1);
      await rig.save({ autoHandoff: true });
      await turnOf(agent, llm, 'go on once the switch is on');
      reads.restore();
      assert.ok(reads.reads.length > 0, 'the next message loads the handoff');
      assert.equal(typed(agent.session, 'compaction/start').length, 1, 'a ready handoff of an earlier host turn continues');
      evidence.offAtStop = reads.reads.length;
    }

    // An input the host took for the turn while the step that prepared the handoff ran is admitted once, as the host admits it, on the old surface, in the step the turn goes on with; the continuation waits for that step's stop point, queues behind nothing it did not queue, and a pending reminder of the turn asks no gate.
    {
      const { agent } = await rig.session('priority');
      const steered = llm.createUserMessage({ content: [{ type: 'text', text: 'the input the host takes for the step' }], source: { kind: 'user' } });
      handoffScript(state, { onEntry: () => { rig.plant(agent.session); agent.steer(steered); } });
      const from = adapter.requests.length;
      await turnOf(agent, llm, 'the step the gate hands off');
      assert.deepEqual(kindsFrom(adapter, agent.session, from), ['gate', 'main', 'main', 'main', 'main'], 'the preparation, the input\'s step that carries its result too, the continued step and its work, the newer reminder asking no gate');
      assert.equal(gateRequests(agent.session), 1);
      assert.equal(typed(agent.session, 'plugin:session-watcher/wallet-alert').length, 2, 'the newer reminder is pending');
      const users = typed(agent.session, 'user/message').filter(event => textsIn(event.data) === 'the input the host takes for the step');
      assert.equal(users.length, 1, 'the input is in the log once');
      assert.equal(agent.session.surface.nodes.includes(users[0].seq), false, 'on the old surface, which the clear shadowed');
      const [, own, continued] = requestsOf(adapter, 'main').slice(-4);
      assert.ok(own.messages.some(message => textsIn(message) === 'the input the host takes for the step'), 'the input was in the request of its own step');
      assert.ok(own.messages.some(message => message.role === 'tool' && message.toolCallId === PREPARE_CALL), 'which carried the ready result as well');
      assert.deepEqual(kindsOfRequest(continued), ['system', CHECKPOINT_KIND, LOAD_KIND, LOAD_KIND, 'user'], 'the new surface holds the payload and the tail');
      assert.equal(typed(agent.session, 'compaction/start').length, 1);
      evidence.priority = kindsFrom(adapter, agent.session, from);
    }
    console.log(JSON.stringify(evidence));
    await rig.ctx.fiber.dispose();
  },

  // The clear is committed and the payload is not admitted, as the log refuses it: the checkpoint keeps the token, nothing is loaded or cleared again by the steps after it, and the handoff is loaded by hand from the checkpoint's token in a new session of the same workspace, the original session left as it was.
  async 'continue-payload-gap'() {
    const rig = await rigOf({ commands: true });
    const { adapter, state, llm } = rig;
    state.behave = () => 'DO HANDOFF';
    const { agent } = await rig.session('gap');
    handoffScript(state);
    const restore = refuseOn(agent, event => event.type === 'user/message' && event.data.source?.kind === LOAD_KIND);
    const at = agent.session.seq;
    const from = adapter.requests.length;
    await turnOf(agent, llm, 'the step the gate hands off');
    restore();
    const ended = endedAs(agent, at);
    assert.equal(ended.kind, 'error', 'the turn ends with the refusal');
    assert.match(ended.error.message, /the log refused user\/message/);
    assert.deepEqual(kindsFrom(adapter, agent.session, from), ['gate', 'main', 'main'], 'the entry\'s step and the reply to the preparation\'s result, the step after the clear ending before its request');
    const token = tokenOf({ data: { message: resultOf(agent.session, PREPARE_CALL) } });
    assert.equal(typed(agent.session, 'compaction/start').length, 1, 'the clear is committed');
    assert.equal(Object.hasOwn(typed(agent.session, 'compaction/end')[0].data, 'error'), false, 'and closed without an error');
    assert.deepEqual(surfaceKinds(agent.session), ['system/message', CHECKPOINT_KIND], 'the surface is the head and the checkpoint, no payload');
    const checkpoint = typed(agent.session, 'user/message').find(event => event.data.source?.kind === CHECKPOINT_KIND);
    assert.ok(textsIn(checkpoint.data).includes(token), 'the checkpoint keeps the token');

    const next = adapter.requests.length;
    await turnOf(agent, llm, 'go on');
    await turnOf(agent, llm, 'and on');
    assert.deepEqual(kindsFrom(adapter, agent.session, next), ['main', 'main'], 'no load and no gate');
    assert.equal(typed(agent.session, 'compaction/start').length, 1, 'no second clear');
    assert.equal(typed(agent.session, 'user/message').filter(event => event.data.source?.kind === LOAD_KIND).length, 0, 'and no automatic load');
    assert.deepEqual(kindsOfRequest(requestsOf(adapter, 'main').at(-1)), ['system', CHECKPOINT_KIND, 'user', 'assistant', 'user']);

    // The token the checkpoint keeps is the way back, in a new session of the same workspace: `/sw-load` takes it there and the payload reaches that session's surface, while the original session is not touched.
    const original = agent.session.snapshotEvents().length;
    const fresh = await rig.harness.create(`continue-gap-load-${Date.now().toString(16)}`, ROUTE, { cwd: process.env.TMPDIR });
    await untilLive(rig.call, fresh.session.id);
    const loaded = await rig.ctx.commands.execute(fresh, `/sw-load ${/Handoff token: (\S+)/.exec(textsIn(checkpoint.data))[1]}`, [], new AbortController().signal);
    assert.equal(loaded.result.kind, 'success', JSON.stringify(loaded));
    await fresh.whenIdle();
    assert.equal(typed(fresh.session, 'user/message').filter(event => event.data.source?.kind === LOAD_KIND).length, 2, 'the payload and the kept read are in the new session\'s log by hand');
    assert.equal(surfaceKinds(fresh.session).includes(LOAD_KIND), true, 'and on its surface');
    assert.equal(typed(fresh.session, 'compaction/start').length, 0, 'the new session was not cleared');
    assert.equal(agent.session.snapshotEvents().length, original, 'the original session\'s log is as it was: no second clear, no payload');
    assert.equal(typed(agent.session, 'compaction/start').length, 1);
    assert.equal(typed(agent.session, 'user/message').filter(event => event.data.source?.kind === LOAD_KIND).length, 0, 'and no automatic load');
    console.log(JSON.stringify({ ended: ended.error.message, next: kindsFrom(adapter, agent.session, next) }));
    await rig.ctx.fiber.dispose();
  },

  // A new Context Epoch the stock compaction wrote behind the ready handoff ends it: the entry the epoch before held is no entry of the new one, so the stop point behind the step that ran in the new epoch loads nothing, now or later. The compaction acts in the pre-step of the step that carries the ready result to the model, ahead of the stop point.
  async 'continue-new-epoch'() {
    const CONTEXT_WINDOW = 16_000;
    const THRESHOLD = 8_000;
    const big = Array.from({ length: 8_000 }, (_, index) => `word${index % 97}`).join(' ');
    const rig = await rigOf({
      contextWindow: CONTEXT_WINDOW, usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 },
      padding: (n, options) => (isEntry(options.messages.at(-1)) ? big : undefined),
      stock: { compaction: { thresholdRatio: THRESHOLD / CONTEXT_WINDOW, headroomTokens: 0, maxTokens: 1_000, retainTokens: 500 } },
    });
    const { adapter, state, llm } = rig;
    state.behave = () => 'DO HANDOFF';
    const { agent } = await rig.session('epoch');
    assert.deepEqual(typed(agent.session, 'compaction/start'), [], 'no stock compaction before the step');
    handoffScript(state);
    const from = adapter.requests.length;
    await turnOf(agent, llm, 'the step the gate hands off');
    assert.equal(JSON.parse(textsIn(resultOf(agent.session, PREPARE_CALL))).status, 'ready');
    const summaries = typed(agent.session, 'compaction/summary');
    assert.deepEqual(summaries.map(event => event.data.model), [ROUTE.model], 'the one compaction is the stock one: the route\'s summary, not the command\'s');
    assert.equal([...eventFactsOf(agent.session.snapshotEvents())].filter(([, fact]) => fact.epoch).length, 1, 'it wrote a new epoch');
    assert.equal(agent.session.snapshotEvents().filter(event => event.type === 'user/message' && event.data.source?.kind === LOAD_KIND).length, 0, 'nothing is loaded at the stop point behind it');
    const next = adapter.requests.length;
    await turnOf(agent, llm, 'go on');
    await turnOf(agent, llm, 'and on');
    assert.equal(typed(agent.session, 'compaction/summary').filter(event => event.data.model === 'sw-continue').length, 0, 'no clear of ours, now or later');
    assert.equal(agent.session.snapshotEvents().filter(event => event.type === 'user/message' && event.data.source?.kind === LOAD_KIND).length, 0);
    assert.equal(kindsFrom(adapter, agent.session, next).includes('gate'), false);
    assert.equal(kindsFrom(adapter, agent.session, next).filter(kind => kind === 'main').length, 2, 'one request for each message');
    console.log(JSON.stringify({ kinds: kindsFrom(adapter, agent.session, from), next: kindsFrom(adapter, agent.session, next) }));
    await rig.ctx.fiber.dispose();
  },

  // Under the inner mode the continuation is the same: the gate and the entry are the step the quote hands off in, the skeleton call pauses sealing as it does for the manual handoff and the step behind it takes the pause's one summary, and the turn that prepared the ready handoff goes on with the new epoch's tail.
  async 'continue-inner'() {
    const rig = await rigOf({ padding: REPLY_PADDING });
    const { adapter, state, llm } = rig;
    state.behave = () => 'DO HANDOFF';
    const { agent } = await rig.session('inner', { inner: true });
    state.script = (n, options) => {
      const last = options.messages.at(-1);
      if (isEntry(last)) return { toolCalls: [{ id: 'skeleton-call', name: 'get_turn_skeleton', arguments: '{}' }] };
      const tool = lastTool(options);
      if (tool?.toolCallId === 'skeleton-call') return { toolCalls: [{ id: PREPARE_CALL, name: 'prepare_handoff', arguments: JSON.stringify({ summary: 'The summary of the work so far.', next_task: 'Write the continued file.' }) }] };
      if (tool?.toolCallId === 'write-call') return 'the work is carried on';
      if (tool === undefined && /established current state of the task/.test(textsIn(askedOf(options) ?? {}))) {
        return { toolCalls: [{ id: 'write-call', name: 'write', arguments: JSON.stringify({ file_path: join(ROOT, 'continued.txt'), content: 'the work is carried on\n' }) }] };
      }
      return undefined;
    };
    const from = adapter.requests.length;
    await turnOf(agent, llm, 'the step whose quote hands off');
    assert.deepEqual(kindsFrom(adapter, agent.session, from).slice(0, 3), ['gate', 'main', 'summary'], 'the quote\'s step asks the gate and enters with the entry, and the step behind the skeleton call takes the pause\'s summary');
    assert.equal(JSON.parse(textsIn(resultOf(agent.session, PREPARE_CALL))).status, 'ready');
    assert.equal(typed(agent.session, 'compaction/start').length, 1, 'one clear');
    const [continued] = requestsOf(adapter, 'main').slice(-2);
    assert.deepEqual(kindsOfRequest(continued), ['system', CHECKPOINT_KIND, LOAD_KIND, 'user'], 'the head, the checkpoint, the load and the tail');
    assert.equal(agent.session.snapshotEvents().filter(event => event.type === 'user/message' && event.data.source?.kind === 'session-watcher-inner-seal').length, 0, 'nothing was sealed');
    assert.equal(resultOf(agent.session, 'write-call').isError, false);
    assert.equal(agent.session.snapshotEvents().filter(event => event.type === 'turn/end').at(-1).data.reason.kind, 'completed');
    console.log(JSON.stringify({ kinds: kindsFrom(adapter, agent.session, from), continued: kindsOfRequest(continued) }));
    await rig.ctx.fiber.dispose();
  },

  // A model that takes one step of other work before it pulls the skeleton leaves the entry to the seal of the step behind it: the seal replaces the range holding the entry with its carrier, and the handoff the model then prepares is continued at the stop point of its turn all the same, once.
  async 'continue-sealed-entry'() {
    const rig = await rigOf({ padding: REPLY_PADDING });
    const { adapter, state, llm } = rig;
    state.behave = () => 'DO HANDOFF';
    const { agent } = await rig.session('sealed-entry', { inner: true });
    const { session } = agent;
    const seen = { entryOnSurface: [] };
    state.script = (n, options) => {
      const last = options.messages.at(-1);
      if (isEntry(last)) return { toolCalls: [{ id: 'other-call', name: 'read', arguments: JSON.stringify({ file_path: join(ROOT, 'kept.txt') }) }] };
      const tool = lastTool(options);
      // The seal's carrier ends the request: it replaced the range holding the entry and the step of other work.
      if (last?.source?.kind === CARRIER_KIND) return { toolCalls: [{ id: 'skeleton-call', name: 'get_turn_skeleton', arguments: '{}' }] };
      if (tool?.toolCallId === 'skeleton-call') {
        seen.entryOnSurface.push(session.surface.nodes.includes(entriesOf(session)[0].seq));
        return { toolCalls: [{ id: PREPARE_CALL, name: 'prepare_handoff', arguments: JSON.stringify({ summary: 'The summary of the work so far.', next_task: 'Write the continued file.' }) }] };
      }
      if (tool?.toolCallId === 'write-call') return 'the work is carried on';
      if (tool === undefined && /established current state of the task/.test(textsIn(askedOf(options) ?? {}))) {
        return { toolCalls: [{ id: 'write-call', name: 'write', arguments: JSON.stringify({ file_path: join(ROOT, 'continued.txt'), content: 'the work is carried on\n' }) }] };
      }
      return undefined;
    };
    const from = adapter.requests.length;
    await turnOf(agent, llm, 'the step whose quote hands off');
    assert.equal(entriesOf(session).length, 1, 'one entry');
    assert.equal(resultOf(session, 'other-call').isError, false, 'the step of other work ran');
    assert.deepEqual(seen.entryOnSurface, [false], 'a seal took the entry off the surface before the skeleton was pulled');
    assert.equal(typed(session, 'user/message').filter(event => event.data.source?.kind === CARRIER_KIND).length, 1, 'the carrier of the one seal');
    assert.equal(resultOf(session, 'skeleton-call').isError, false, 'the skeleton call succeeded');
    assert.equal(JSON.parse(textsIn(resultOf(session, PREPARE_CALL))).status, 'ready');
    assert.equal(typed(session, 'compaction/start').length, 1, 'one clear');
    // The step of other work read a file, so the load is the handoff's payload and the file's.
    assert.equal(typed(session, 'user/message').filter(event => event.data.source?.kind === LOAD_KIND).length, 2, 'one load, its payload and the file read');
    assert.equal(deliveredTokens().length, 1, 'one delivery');
    const [token] = deliveredTokens();
    assert.deepEqual(loadAttempts(), [{ token, sessionId: session.id, claim: 'primary' }], 'one load of the handoff, by the session');
    const [continued] = requestsOf(adapter, 'main').slice(-2);
    assert.deepEqual(kindsOfRequest(continued), ['system', CHECKPOINT_KIND, LOAD_KIND, LOAD_KIND, 'user'], 'the head, the checkpoint, the payload, the file read and the tail');
    assert.equal(resultOf(session, 'write-call').isError, false);
    assert.equal(session.snapshotEvents().filter(event => event.type === 'turn/end').at(-1).data.reason.kind, 'completed');
    await turnOf(agent, llm, 'one more message');
    assert.equal(typed(session, 'compaction/start').length, 1, 'the next stop point clears nothing again');
    assert.equal(deliveredTokens().length, 1, 'and delivers nothing again');
    assert.equal(loadAttempts().length, 1, 'and loads nothing again');
    console.log(JSON.stringify({ kinds: kindsFrom(adapter, session, from), continued: kindsOfRequest(continued) }));
    await rig.ctx.fiber.dispose();
  },

  // A local subagent takes the same path in its own session: its reminder, its gate, its entry and its ready handoff are its own, the clear and the payload land in its log, and its parent's is as it was.
  async 'continue-subagent'() {
    const rig = await rigOf({ subagents: true });
    const { ctx, adapter, state, llm } = rig;
    state.behave = () => 'DO HANDOFF';
    const { agent: parent } = await rig.session('parent', { turns: 1 });
    const created = new Map();
    ctx.on('agent/created', ({ agent }) => { created.set(agent.id, agent); });
    const activation = await ctx.subagents.startActivation({
      provider: 'spawn', label: 'worker', delivery: 'caller', signal: new AbortController().signal,
      parent, prompt: [{ type: 'text', text: 'ask the worker 1' }],
    });
    await activation.result;
    const child = created.get(activation.childId);
    assert.ok(child !== undefined && child.session.id !== parent.session.id, 'the runtime made the child a session of its own');
    await untilLive(rig.call, child.session.id);
    const parentEvents = parent.session.snapshotEvents().length;
    // The child's session takes appends only while its agent works, so the reminder rises in the step the message starts.
    let planted = false;
    ctx.on('agent/pre-step', (payload, next) => {
      if (!planted && payload.agent.id === child.id) {
        planted = true;
        rig.plant(payload.agent.session);
      }
      return next();
    });
    handoffScript(state);

    // A message to the idle child is taken by the agent the runtime makes of its session again, which is the live one then.
    const liveChild = () => ctx.agents.get(child.id) ?? created.get(child.id);
    const ended = agent => agent.session.snapshotEvents().filter(event => event.type === 'turn/end').length;
    const before = ended(child);
    const from = adapter.requests.length;
    // The turn the message starts ends in the child's own log: the host's `session/event` of that session carries the `turn/end` it appends, taken from the seq the send begins at, and the agent the runtime made is idle once it has handled it.
    const sent = child.session.seq;
    let release;
    const turnEnded = new Promise((resolve) => { release = resolve; });
    const stopListening = ctx.on('session/event', (session, event) => {
      if (session.id === child.session.id && event.type === 'turn/end' && event.seq >= sent) release(event);
    });
    try {
      await ctx.subagents.sendMessage(parent, child.id, [{ type: 'text', text: 'the step the gate hands off' }], { signal: new AbortController().signal });
      await turnEnded;
    } finally {
      stopListening();
    }
    await liveChild().whenIdle();
    const agent = liveChild();
    assert.equal(ended(agent), before + 1, 'the child took its turn');
    assert.deepEqual(kindsFrom(adapter, agent.session, from), ['gate', 'main', 'main', 'main', 'main'], 'the child\'s gate, entry, reply to the preparation\'s result, continued step and work');
    assert.equal(JSON.parse(textsIn(resultOf(agent.session, PREPARE_CALL))).status, 'ready');
    assert.equal(typed(agent.session, 'compaction/start').length, 1, 'the child\'s clear');
    const [, continued] = requestsOf(adapter, 'main').filter(request => request.sessionId === agent.session.id).slice(-3);
    assert.deepEqual(kindsOfRequest(continued).slice(0, 3), ['system', CHECKPOINT_KIND, LOAD_KIND]);
    assert.equal(agent.session.snapshotEvents().filter(event => event.type === 'turn/end').at(-1).data.reason.kind, 'completed');
    assert.equal(parent.session.snapshotEvents().length, parentEvents, 'the parent\'s log is as it was');
    assert.equal(typed(parent.session, 'compaction/start').length, 0);
    console.log(JSON.stringify({ kinds: kindsFrom(adapter, agent.session, from), continued: kindsOfRequest(continued) }));
    await rig.ctx.fiber.dispose();
  },

  // A host whose composition mounts no working directory service cannot continue a handoff, so the automatic handoff is off for it whatever the switch says: the gate asks nothing, no entry is added, the model prepares nothing and no later message fails or begins a load, the turns going on as they would with the switch off.
  async 'continue-no-directory'() {
    const rig = await rigOf({ workingDirectory: false });
    const { adapter, state, llm } = rig;
    assert.equal(rig.ctx.get('workingDirectory'), undefined, 'the composition mounts no working directory service');
    state.behave = () => 'DO HANDOFF';
    const { agent } = await rig.session('no-directory', { reads: false });
    handoffScript(state);
    const at = agent.session.seq;
    const from = adapter.requests.length;
    await turnOf(agent, llm, 'the step the gate would hand off');

    assert.deepEqual(kindsFrom(adapter, agent.session, from), ['main'], 'no gate is asked and no step follows the entry');
    assert.equal(entriesOf(agent.session).length, 0, 'no entry');
    assert.equal(typed(agent.session, 'tool/call').filter(event => event.data.name === 'prepare_handoff').length, 0, 'the model prepared nothing');
    const ended = endedAs(agent, at);
    assert.equal(ended.kind, 'completed', JSON.stringify(ended));

    // The next messages go the same way, and no tool is refused on the handoff's account.
    const next = adapter.requests.length;
    await turnOf(agent, llm, 'go on');
    await turnOf(agent, llm, 'and on');
    assert.deepEqual(kindsFrom(adapter, agent.session, next), ['main', 'main'], 'one request for each message and no gate');
    await turnOf(agent, llm, 'tool:watcher_status {}');
    assert.equal(typed(agent.session, 'tool/result').at(-1).data.message.isError, false, 'a tool call runs');
    assert.deepEqual(deliveredTokens(), []);
    assert.equal(typed(agent.session, 'compaction/start').length, 0);
    assert.equal(entriesOf(agent.session).length, 0);
    console.log(JSON.stringify({ ended: ended.kind, kinds: kindsFrom(adapter, agent.session, from), next: kindsFrom(adapter, agent.session, next) }));
    await rig.ctx.fiber.dispose();
  },

  // A session whose log holds a ready handoff nothing has delivered, read by a host with no working directory service, stays as it is: the stop point delivers and clears nothing and no tool is refused for the handoff, and a session with no handoff under way, owed a reminder, is asked for no gate while the calibration, which follows the settings alone, asks at its interval.
  async 'continue-no-directory-ready'() {
    const callsIn = agent => typed(agent.session, 'assistant/message').length;
    // The host that can continue prepares the handoff and leaves it ready, and owes a second session a reminder it has not asked about.
    let rig = await rigOf();
    rig.state.behave = () => 'DO HANDOFF';
    const { agent: ready } = await rig.session('no-directory-ready');
    handoffScript(rig.state);
    const stopOff = offAtStop(rig, ready);
    stopOff.arm();
    await turnOf(ready, rig.llm, 'the step the gate hands off');
    stopOff.stop();
    assert.equal(stopOff.fired(), true, 'the switch went off at the stop point, which leaves the handoff ready');
    assert.equal(JSON.parse(textsIn(resultOf(ready.session, PREPARE_CALL))).status, 'ready');
    rig.state.behave = () => 'DO NOT HANDOFF';
    rig.state.script = null;
    const { agent: owed } = await rig.session('no-directory-owed');
    for (const agent of [ready, owed]) await rig.ctx.sessions.flush(agent.session);
    const ids = { ready: ready.session.id, owed: owed.session.id, owedCalls: callsIn(owed) };
    await rig.ctx.fiber.dispose();

    rig = await rigOf({ workingDirectory: false });
    const { adapter, llm } = rig;
    assert.equal(rig.ctx.get('workingDirectory'), undefined, 'the composition mounts no working directory service');
    rig.state.behave = () => 'DO HANDOFF';
    const scoresOf = id => requestsOf(adapter, 'score').filter(request => request.sessionId === id);
    const resumedReady = (await rig.ctx.agents.resume({ resumeSessionId: ids.ready, agentOptions: ROUTE })).agent;
    await untilLive(rig.call, ids.ready);
    const from = adapter.requests.length;
    const at = resumedReady.session.snapshotEvents().length;
    await turnOf(resumedReady, llm, 'the first message after the restart');
    assert.equal(endedAs(resumedReady, at).kind, 'completed', 'the stop point begins no continuation, which with no directory would fail the turn');
    await turnOf(resumedReady, llm, 'tool:watcher_status {}');
    assert.equal(typed(resumedReady.session, 'tool/result').at(-1).data.message.isError, false, 'a tool call runs: nothing refuses it for a handoff nothing would load');
    assert.deepEqual(kindsFrom(adapter, resumedReady.session, from), ['main', 'main', 'main'], 'no gate, one request for the first message and two for the tool call');
    assert.deepEqual(deliveredTokens(), [], 'no stop point delivered the handoff');
    assert.equal(typed(resumedReady.session, 'compaction/start').length, 0, 'and none cleared');

    // A session with no handoff under way is owed a reminder the gate would answer with HANDOFF, and is calibrated at the interval of its calls.
    const resumedOwed = (await rig.ctx.agents.resume({ resumeSessionId: ids.owed, agentOptions: ROUTE })).agent;
    await untilLive(rig.call, ids.owed);
    const owedFrom = adapter.requests.length;
    while (callsIn(resumedOwed) < ids.owedCalls + BUCKET_SCORE_INTERVAL_CALLS) {
      await turnOf(resumedOwed, llm, 'a plain turn');
      assert.deepEqual(scoresOf(ids.owed), [], `no request before the interval has passed (${callsIn(resumedOwed) - ids.owedCalls} calls since the read)`);
    }
    await turnOf(resumedOwed, llm, 'the turn the checkpoint falls in');
    assert.equal(scoresOf(ids.owed).length, 1, 'one calibration request at the interval, over the same entry as with the service');
    assert.equal(kindsFrom(adapter, resumedOwed.session, owedFrom).includes('gate'), false, 'the gate asked nothing');
    assert.equal(entriesOf(resumedOwed.session).length, 0, 'and no entry was added');
    console.log(JSON.stringify({ ready: kindsFrom(adapter, resumedReady.session, from), owed: kindsFrom(adapter, resumedOwed.session, owedFrom) }));
    await rig.ctx.fiber.dispose();
  },

  // From the ready result to the load every tool but `prepare_handoff` is refused with the settled reason, which reaches the model as the call's error result; `prepare_handoff` with the token goes through and the handoff stays ready; once the continuation has loaded it the tools run again, the work after the load among them. With the switch off at the stop point the ready handoff stays on the surface and nothing is refused.
  async 'continue-prepared-gate'() {
    const DENIAL = 'A handoff is prepared and not yet loaded: end the turn with one short line. To revise it, call prepare_handoff with the same load_token.';
    const rig = await rigOf();
    const { adapter, state, llm } = rig;
    state.behave = () => 'DO HANDOFF';
    const { agent } = await rig.session('prepared-gate');
    const reading = { file_path: join(ROOT, 'kept.txt') };
    const seen = {};
    handoffScript(state);
    const carryOn = state.script;
    state.script = (n, options) => {
      const result = pendingResult(options);
      if (result?.toolCallId === PREPARE_CALL) return { toolCalls: [{ id: 'refused-call', name: 'read', arguments: JSON.stringify(reading) }] };
      if (result?.toolCallId === 'refused-call') {
        seen.refused = textsIn(result);
        const { load_token: token } = JSON.parse(textsIn(resultOf(agent.session, PREPARE_CALL)));
        return { toolCalls: [{ id: 'revise-call', name: 'prepare_handoff', arguments: JSON.stringify({ load_token: token }) }] };
      }
      if (result?.toolCallId === 'revise-call') return 'the handoff is prepared';
      return carryOn(n, options);
    };
    const from = adapter.requests.length;
    await turnOf(agent, llm, 'the step the gate hands off');

    const prepared = JSON.parse(textsIn(resultOf(agent.session, PREPARE_CALL)));
    assert.equal(prepared.status, 'ready');
    const refused = resultOf(agent.session, 'refused-call');
    assert.equal(refused.isError, true, 'the call is refused');
    assert.ok(seen.refused?.includes(DENIAL), `the model's request carries the reason: ${seen.refused}`);
    assert.ok(textsIn(refused).includes(DENIAL), 'and so does the log\'s result');
    const revised = resultOf(agent.session, 'revise-call');
    assert.equal(revised.isError, false, 'prepare_handoff is not refused');
    assert.equal(JSON.parse(textsIn(revised)).load_token, prepared.load_token, 'the revision keeps the token');
    assert.equal(JSON.parse(textsIn(revised)).status, 'ready', 'and the handoff stays ready');
    assert.deepEqual(deliveredTokens(), [prepared.load_token], 'it is loaded under that token');
    assert.equal(typed(agent.session, 'compaction/start').length, 1, 'one clear');
    assert.equal(resultOf(agent.session, 'write-call').isError, false, 'a tool of the continued work runs once the handoff is loaded');
    const calls = typed(agent.session, 'tool/call').map(event => event.data.callId);
    assert.deepEqual(calls.slice(-4), [PREPARE_CALL, 'refused-call', 'revise-call', 'write-call'], 'the refused call stands between the preparation, its revision and the work after the load');
    assert.equal(agent.session.snapshotEvents().filter(event => event.type === 'turn/end').at(-1).data.reason.kind, 'completed');

    // The switch off at the stop point leaves the handoff ready and unloaded, and no tool is refused on its account.
    const { agent: off } = await rig.session('prepared-gate-off');
    handoffScript(state);
    const stopOff = offAtStop(rig, off);
    stopOff.arm();
    await turnOf(off, llm, 'the step the gate hands off');
    stopOff.stop();
    assert.equal(stopOff.fired(), true, 'the switch went off at the stop point');
    assert.equal(typed(off.session, 'compaction/start').length, 0, 'the handoff stays ready');
    state.behave = () => 'DO NOT HANDOFF';
    state.script = null;
    await turnOf(off, llm, `tool:read ${JSON.stringify(reading)}`);
    const read = typed(off.session, 'tool/result').map(event => event.data.message).findLast(message => message.toolCallId !== PREPARE_CALL);
    assert.equal(read.isError, false, 'with the switch off a tool call runs');
    console.log(JSON.stringify({ kinds: kindsFrom(adapter, agent.session, from), refused: seen.refused }));
    await rig.ctx.fiber.dispose();
  },

  // A session forked from a log that holds a ready handoff its parent had not continued carries the parent's preparation in its prefix, which is not its own: its first message delivers, loads and clears nothing and its turn goes on as it came; a handoff the fork prepares itself is continued as any session's own is, with its own token.
  async 'continue-fork'() {
    const rig = await rigOf();
    const { ctx, adapter, state, llm } = rig;
    state.behave = () => 'DO HANDOFF';
    const { agent: parent } = await rig.session('fork-parent');
    handoffScript(state);
    // The switch goes off at the stop point that would continue, which leaves the ready handoff on the parent's surface behind a turn that completes.
    const off = offAtStop(rig, parent);
    off.arm();
    await turnOf(parent, llm, 'the step the gate hands off');
    off.stop();
    assert.equal(off.fired(), true, 'the switch went off at the stop point');
    await rig.save({ autoHandoff: true });
    const parentToken = JSON.parse(textsIn(resultOf(parent.session, PREPARE_CALL))).load_token;
    const parentEvents = parent.session.snapshotEvents();
    const parentResult = parentEvents.find(event => event.type === 'tool/result' && event.data.message.toolCallId === PREPARE_CALL);
    assert.equal(typed(parent.session, 'compaction/start').length, 0, 'the parent has not continued it');
    assert.deepEqual(deliveredTokens(), [], 'and nothing is delivered');

    // The host's fork of a session, as its fork command makes it: the exact prefix to the boundary of the last completed turn, seeded with the inherited marker and the closers.
    const { buildForkSeed } = await fromCheckout('packages/core/session/lib/index.js');
    const boundary = parentEvents.findLast(event => event.type === 'turn/end').seq;
    const sessionId = `continue-fork-child-${Date.now().toString(16)}`;
    await ctx.agents.create({
      sessionId, seed: buildForkSeed(parentEvents, boundary), inheritedEventCount: boundary + 1,
      meta: { cwd: process.env.TMPDIR, isSeeded: true }, agentOptions: ROUTE,
    });
    const fork = ctx.agents.get(sessionId);
    await untilLive(rig.call, sessionId);
    assert.equal(fork.session.inheritedEventCount, boundary + 1);
    assert.equal(fork.session.isOwnSeq(parentResult.seq), false, 'the parent\'s ready result is inherited, not the fork\'s');
    assert.equal(entriesOf(fork.session).length, 1, 'the entry is in the prefix as well');

    // The fork's first message: nothing of the parent's handoff is delivered, loaded or cleared.
    const at = fork.session.seq;
    const from = adapter.requests.length;
    await turnOf(fork, llm, 'the fork goes on');
    assert.deepEqual(deliveredTokens(), [], 'the parent\'s handoff is not delivered to the fork');
    assert.equal(typed(fork.session, 'compaction/start').length, 0, 'nothing is cleared');
    assert.equal(endedAs(fork, at).kind, 'completed');
    assert.deepEqual(kindsFrom(adapter, fork.session, from), ['main'], 'the step goes on as it came');
    assert.equal(fork.session.snapshotEvents().filter(event => event.type === 'user/message' && [LOAD_KIND, CHECKPOINT_KIND].includes(event.data.source?.kind)).length, 0);
    assert.equal(typed(parent.session, 'compaction/start').length, 0);

    // The fork prepares its own: that ready handoff is its own, continued with its own token.
    state.script = (n, options) => {
      const last = options.messages.at(-1);
      if (last?.role !== 'tool' && /^prepare again$/.test(textsIn(askedOf(options) ?? {}))) {
        return { toolCalls: [{ id: 'fork-prepare', name: 'prepare_handoff', arguments: JSON.stringify({ summary: 'The summary of the fork.', next_task: 'Carry on.' }) }] };
      }
      return undefined;
    };
    const next = adapter.requests.length;
    await turnOf(fork, llm, 'prepare again');
    const forkToken = JSON.parse(textsIn(resultOf(fork.session, 'fork-prepare'))).load_token;
    assert.notEqual(forkToken, parentToken, 'a handoff of its own');
    assert.deepEqual(kindsFrom(adapter, fork.session, next), ['main', 'main', 'main'], 'the preparation, the reply to its result and the continued step');
    assert.deepEqual(deliveredTokens(), [forkToken], 'the fork\'s own handoff alone is delivered');
    assert.equal(typed(fork.session, 'compaction/start').length, 1, 'and cleared once');
    const [, continued] = requestsOf(adapter, 'main').filter(request => request.sessionId === sessionId).slice(-2);
    assert.deepEqual(kindsOfRequest(continued).slice(0, 3), ['system', CHECKPOINT_KIND, LOAD_KIND]);
    assert.ok(textsIn(continued.messages.find(message => message.source?.kind === CHECKPOINT_KIND)).includes(forkToken));
    assert.equal(typed(parent.session, 'compaction/start').length, 0, 'the parent is as it was');
    console.log(JSON.stringify({ boundary, first: kindsFrom(adapter, fork.session, from).length, own: kindsFrom(adapter, fork.session, next) }));
    await rig.ctx.fiber.dispose();
  },

  // The first request after the clear holds the workspace's own rules and the skill catalog, the native producers having read them for the surface the clear left: the rules are the file's text as it stands then, not the old segment's bytes, and both are committed after the new checkpoint and ahead of that request's header, in the turn the handoff was prepared in. The request before it is the old surface's, which carried the ready result to the model.
  async 'continue-native-rules'() {
    await nativeRulesOf({ inner: false });
  },

  // The inner mode runs the same assembly: the verdict and the skeleton call come first, the pause's one summary follows the skeleton's step, and the continuation at the stop point behind the preparation finds the native context of the new surface the same way.
  async 'continue-native-rules-inner'() {
    await nativeRulesOf({ inner: true });
  },

  // The continuation opens the new Context Epoch the measurement and the capture read: the Engine's segment advances, the work the tail message starts, which no user input began, is the last working turn of the skeleton the handoff that follows pulls and has its note slot, the notes are committed against that bound, and the real log of the clear is accepted by the V4 reader when reopened from JSONL, which refuses the same log once its automatic compaction names no turn.
  async 'continue-capture'() {
    const rig = await rigOf();
    const { adapter, state, llm } = rig;
    state.behave = () => 'DO HANDOFF';
    const { agent } = await rig.session('capture');
    const sessionId = agent.session.id;
    const segmentOf = async () => (await rig.call('status', { sessionId })).value.payload.segment;
    const before = await segmentOf();
    assert.ok(Number.isInteger(before), JSON.stringify((await rig.call('status', { sessionId })).value));

    let entries = 0;
    let skeleton = null;
    let skeletonText = null;
    let slots = null;
    let tail = null;
    state.script = (n, options) => {
      const last = options.messages.at(-1);
      if (isEntry(last)) {
        entries += 1;
        return entries === 1
          ? { toolCalls: [{ id: PREPARE_CALL, name: 'prepare_handoff', arguments: JSON.stringify({ summary: 'The summary of the work so far.', next_task: 'Write the continued file.' }) }] }
          : { toolCalls: [{ id: 'skeleton-call', name: 'get_turn_skeleton', arguments: '{}' }] };
      }
      const tool = lastTool(options);
      if (tool?.toolCallId === 'skeleton-call') {
        skeleton = JSON.parse(textsIn(tool));
        // The files are retired once the notes are committed, so they are read as the model is handed them.
        skeletonText = readFileSync(skeleton.skeleton_path, 'utf8');
        slots = slotsOf(readFileSync(skeleton.notes_path, 'utf8'));
        return { toolCalls: [{ id: 'read-notes-call', name: 'read', arguments: JSON.stringify({ file_path: skeleton.notes_path }) }] };
      }
      if (tool?.toolCallId === 'read-notes-call') {
        const notes = slots.map(slot => `## NOTE[${slot}]\nnote of turn ${slot}\n`).join('\n');
        return { toolCalls: [{ id: 'write-notes-call', name: 'write', arguments: JSON.stringify({ file_path: skeleton.notes_path, content: notes }) }] };
      }
      if (tool?.toolCallId === 'write-notes-call') return { toolCalls: [{ id: 'submit-call', name: 'submit_turn_notes', arguments: JSON.stringify({ snapshot_id: skeleton.snapshot_id }) }] };
      if (tool?.toolCallId === 'submit-call') return 'the notes are submitted';
      if (tool?.toolCallId === 'write-call') return 'the work is carried on';
      // The loaded handoff's tail is the model's only prompt: it works on, and a reminder rises of the new epoch while it works.
      if (tool === undefined && /established current state of the task/.test(textsIn(askedOf(options) ?? {}))) {
        tail = askedOf(options);
        rig.plant(agent.session, 1);
        return { toolCalls: [{ id: 'write-call', name: 'write', arguments: JSON.stringify({ file_path: join(ROOT, 'continued.txt'), content: 'the work is carried on\n' }) }] };
      }
      return undefined;
    };
    await turnOf(agent, llm, 'the step the gate hands off');

    assert.equal(await segmentOf(), before + 1, 'the Engine\'s segment advanced with the clear');
    assert.equal(entries, 2, 'the new epoch has its own handoff');
    const events = agent.session.snapshotEvents();
    const tailEvent = events.findLast(event => event.type === 'user/message' && event.data.id === tail.id);
    assert.ok(tailEvent !== undefined, 'the tail message is in the log');
    const secondEntry = entriesOf(agent.session).at(-1);
    const heads = headsOf(skeletonText);
    assert.deepEqual(heads, [tailEvent.seq], 'the skeleton of the new epoch is the work the tail message started, and nothing of the epoch before');
    assert.ok(tailEvent.seq < secondEntry.seq);
    assert.deepEqual(slots, [tailEvent.seq], 'it has its note slot');
    const submitted = JSON.parse(textsIn(resultOf(agent.session, 'submit-call')));
    assert.equal(submitted.committed, true, JSON.stringify(submitted));

    // The real log of the clear, reopened from JSONL by the V4 reader.
    await rig.ctx.sessions.flush(agent.session);
    const { sessionPersistence } = rig.ctx;
    const reopen = async (header, events) => {
      if (events !== undefined) {
        const writer = await sessionPersistence.create(header);
        await writer.append(events);
        await writer.close();
      }
      const reader = await sessionPersistence.open(header.id, 'read');
      try {
        return (await reader.read()).events;
      } finally {
        await reader.close();
      }
    };
    const { header } = agent.session;
    const live = events.map(event => structuredClone(event));
    const written = await reopen(header);
    assert.deepEqual(written.map(event => event.type), live.map(event => event.type), 'the log the loop wrote reopens as it was');
    const copy = await reopen({ ...header, id: `${header.id}-copy` }, live);
    assert.deepEqual(copy.map(event => event.type), live.map(event => event.type), 'and so does a copy of it');
    const autoLifecycle = event => (event.type === 'compaction/start' || event.type === 'compaction/end') && event.data.sourceCommandId === undefined;
    assert.equal(live.filter(autoLifecycle).length, 2, 'the clear is the log\'s one automatic compaction');
    const turnless = live.map(event => (autoLifecycle(event) ? { ...event, data: { ...event.data, turn: null } } : event));
    await assert.rejects(reopen({ ...header, id: `${header.id}-turnless` }, turnless), /compaction\/start does not match the open turn/, 'the same log, its automatic compaction owned by no turn, is refused');
    console.log(JSON.stringify({ before, after: await segmentOf(), heads, slots, tail: tailEvent.seq, entry: secondEntry.seq, requests: kindsFrom(adapter, agent.session, 0).length }));
    await rig.ctx.fiber.dispose();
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
