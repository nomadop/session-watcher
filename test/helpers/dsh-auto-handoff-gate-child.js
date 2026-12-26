// test/helpers/dsh-auto-handoff-gate-child.js — the auto handoff switch and the wallet reminder's semantic gate of the shipped host entry over the real DSH loop (`dsh-shipped-loop.js`), run in a fresh Node process by `test/dsh.auto-handoff-gate.integration.test.js`.
// The process starts with `HOME`, `DSH_HOME` and `TMPDIR` inside the fixture the parent made. A scenario that fails an assertion exits non-zero with it on stderr; what it writes to stdout is the evidence the case reports.
// The model's tool calls go through the real tool runtime inside the loop, one directive per turn; the gate's own requests are answered apart from the main requests (`gate` of `loopAdapter`) and counted by their `kind`.
import assert from 'node:assert/strict';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { BUCKET_SCORE_INTERVAL_CALLS } from '../../lib/auto-handoff/calibration.js';
import { clearSurface } from '../../dsh/src/continue.js';
import { GATE_TAIL, GATE_TAIL_STRICT } from '../../lib/auto-handoff/gate.js';
import {
  CARRIER_KIND, fromCheckout, INNER_ATTEMPT_RECORD_TYPE, INNER_CALL_RECORD_TYPE, INNER_END_RECORD_TYPE, mountShippedLoop, REPLY_PADDING, SEAL_TURNS, settled, slotNotes, sleep, turnOf, untilLive,
} from './dsh-shipped-loop.js';

const [scenario] = process.argv.slice(2);
const ROOT = realpathSync(process.env.TMPDIR);
const ROUTE = { provider: 'mock', model: 'gate-model' };

const textOf = rows => `${rows.join('\n')}\n`;
const textsIn = message => (message.content ?? []).filter(block => block.type === 'text').map(block => block.text).join('\n');

// A turn whose user text is `tool:<name> <arguments>` makes the model call that tool once with the text after the name as its raw arguments, then answer; any other turn is answered with text.
function reply(n, options) {
  const asked = options.messages.at(-1)?.role === 'user' ? options.messages.findLast(message => message.source?.kind === 'user') : undefined;
  const match = /^tool:(\w+) (.*)$/s.exec(textsIn(asked ?? {}));
  return match === null ? `reply ${n}` : { toolCalls: [{ id: `call-${n}`, name: match[1], arguments: match[2] }] };
}

// A gate reply that calls a tool and says no word of a decision.
const TOOL_CALL_REPLY = { chunks: [
  { type: 'block-start', index: 0, blockType: 'tool-call' },
  { type: 'tool-call-delta', index: 0, id: 'gate-call', name: 'read', argumentsDelta: '{}' },
  { type: 'block-end', index: 0, block: { type: 'tool-call', id: 'gate-call', name: 'read', arguments: '{}' } },
  { type: 'usage', usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 } },
  { type: 'finish', reason: { kind: 'tool-calls' } },
] };

const requestsOf = (adapter, kind) => adapter.requests.filter(request => request.kind === kind);

const GATE_RECORD = 'plugin:session-watcher/inner-call';
const ATTEMPT_RECORD = 'plugin:session-watcher/inner-attempt';
const WALLET_RECORD = 'plugin:session-watcher/wallet-alert';

// A main reply whose usage grows by a fixed stock each call, so the real wallet clock fires a reminder every few calls of a session; `n` counts the calls of the open epoch.
function workReply(n) {
  const stock = 1_000 + (n - 1) * 10_000;
  return { chunks: [
    { type: 'block-start', index: 0, blockType: 'text' },
    { type: 'text-delta', index: 0, text: 'work' },
    { type: 'block-end', index: 0, block: { type: 'text', text: 'work' } },
    { type: 'usage', usage: { inputTokens: 0, outputTokens: 10, cacheReadTokens: stock, cacheWriteTokens: 0 } },
    { type: 'finish', reason: { kind: 'stop' } },
  ] };
}

// The turn-by-turn drive of one session through the real loop: `turn()` runs one plain turn and answers the gate requests that turn made, `untilAlerts(count)` runs turns until the session's log holds that many wallet reminders.
function driveOf({ rig, agent }) {
  const sessionId = agent.session.id;
  const alerts = async () => (await rig.call('inner-monitor', { sessionId })).value.walletAlerts;
  let turns = 0;
  const turn = async (text = `turn ${turns + 1}`) => {
    turns += 1;
    assert.ok(turns <= 80, 'the scenario\'s turns stay bounded');
    const before = requestsOf(rig.adapter, 'gate').length;
    await turnOf(agent, rig.llm, text);
    return requestsOf(rig.adapter, 'gate').slice(before);
  };
  const untilAlerts = async (count, epoch) => {
    const made = [];
    while ((await alerts()).filter(alert => epoch === undefined || alert.epoch === epoch).length < count) made.push(...await turn());
    return made;
  };
  return { alerts, turn, untilAlerts, turns: () => turns };
}
const tailOf = request => textsIn(request.messages.at(-1));
const gateRecordsOf = session => session.snapshotEvents().filter(event => event.type === GATE_RECORD && event.data.purpose === 'handoff-gate');

// A summary that answers each slot with its index.
async function* summary(count) {
  const text = slotNotes(count, 'summary of slot');
  yield { type: 'block-start', index: 0, blockType: 'text' };
  yield { type: 'text-delta', index: 0, text };
  yield { type: 'block-end', index: 0, block: { type: 'text', text } };
  yield { type: 'usage', usage: { inputTokens: 100, outputTokens: 9, cacheReadTokens: 900, cacheWriteTokens: 0 } };
  yield { type: 'finish', reason: { kind: 'stop' } };
}

const SCENARIOS = {
  // A pending wallet reminder is judged once by the gate, at the next pre-step and only while the switch is on: a reminder that rose while it was off is judged at its first on step, a backlog of reminders is one judgement, a judged reminder is not judged again and a new one is.
  async 'gate-judges-each-reminder'() {
    const rig = await mountShippedLoop({ persistence: true, reply: workReply });
    const agent = await rig.harness.create(`gate-${Date.now().toString(16)}`, ROUTE, { cwd: process.env.TMPDIR });
    const sessionId = agent.session.id;
    await untilLive(rig.call, sessionId);
    const drive = driveOf({ rig, agent });
    const judged = [];
    // The turn after which the gate must have asked exactly once, with the `tail` of the zone the newest reminder was reached in (`lamp`), whatever its lap.
    const judgedTurn = async (label, lamp, tail) => {
      const [{ lap, id, lamp: stamped }] = (await drive.alerts()).slice(-1);
      assert.equal(stamped, lamp, `${label}: the newest reminder was reached in the ${lamp} zone`);
      const made = await drive.turn();
      assert.equal(made.length, 1, `${label}: exactly one gate request at the first pre-step`);
      assert.equal(tailOf(made[0]), tail, `${label}: the tail at lap ${lap} in the ${lamp} zone`);
      assert.deepEqual([made[0].sessionId, made[0].provider, made[0].model], [sessionId, ROUTE.provider, ROUTE.model], `${label}: the step's own route`);
      judged.push({ lap, id });
    };

    // Off: a reminder is pending and no request is made, however many steps pass.
    assert.deepEqual(await drive.untilAlerts(1), []);
    assert.deepEqual([await drive.turn(), await drive.turn()], [[], []], 'a switch that is off makes no gate request');
    // On: the first pre-step asks, and a reminder that has been judged is not judged again.
    await rig.save({ autoHandoff: true });
    await judgedTurn('lap one', 'green', GATE_TAIL);
    assert.equal((await drive.alerts()).length, 2, 'the step that was judged raised the next reminder');
    await judgedTurn('lap two', 'green', GATE_TAIL);
    assert.deepEqual(await drive.turn(), [], 'a judged reminder is not judged again');
    // Off again: two reminders rise and nothing is asked; on, they are one judgement.
    await rig.save({ autoHandoff: false });
    assert.deepEqual(await drive.untilAlerts(4), []);
    assert.deepEqual(await drive.turn(), [], 'still off');
    const backlog = (await drive.alerts()).slice(2);
    assert.equal(backlog.length, 2, 'two reminders are pending');
    await rig.save({ autoHandoff: true });
    await judgedTurn('backlog', 'amber', GATE_TAIL_STRICT);
    await judgedTurn('the reminder the judged step raised', 'amber', GATE_TAIL_STRICT);

    // Every judgement is a CONTINUE verdict on the reminder it judged, in the log; the turns went on to their own answers.
    const verdicts = gateRecordsOf(agent.session).map(event => event.data.gateVerdict);
    assert.deepEqual(verdicts, judged.map(({ id }) => ({ alertSeq: id, decision: 'CONTINUE' })));
    assert.equal(requestsOf(rig.adapter, 'main').length, drive.turns(), 'every turn made its one main request; the gate\'s are counted apart');
    console.log(JSON.stringify({ turns: drive.turns(), judged }));
    await rig.ctx.fiber.dispose();
  },

  // The gate's request carries what the step has taken from the queue and not yet put on the surface: after the history and before the tail, in the order taken, each message once, while the log still holds none of them; the step's own request then carries them as the gate's did.
  // The reminder is raised by the first step of a turn that calls a tool, and two messages are queued while that step runs, so they are what the next step of the turn takes.
  async 'gate-carries-the-claimed-inputs'() {
    const file = join(ROOT, 'claimed.txt');
    writeFileSync(file, textOf(['one', 'two']));
    const asked = ['steer one', 'steer two'];
    const seen = [];
    let agent;
    let rig;
    let reminderStep = null;
    const user = text => rig.llm.createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } });
    rig = await mountShippedLoop({
      tools: true, persistence: true, settings: { autoHandoff: true },
      reply: (n, options) => {
        const answer = workReply(n);
        if (n !== reminderStep) return answer;
        for (const text of asked) agent.steer(user(text));
        const usage = answer.chunks.find(chunk => chunk.type === 'usage');
        return { chunks: [
          { type: 'block-start', index: 0, blockType: 'tool-call' },
          { type: 'tool-call-delta', index: 0, id: 'call-claimed', name: 'read', argumentsDelta: JSON.stringify({ file_path: file }) },
          { type: 'block-end', index: 0, block: { type: 'tool-call', id: 'call-claimed', name: 'read', arguments: JSON.stringify({ file_path: file }) } },
          usage,
          { type: 'finish', reason: { kind: 'tool-calls' } },
        ] };
      },
      gate: () => {
        seen.push(agent.session.snapshotEvents().filter(event => event.type === 'user/message').map(event => textsIn(event.data)));
        return 'DO NOT HANDOFF';
      },
    });
    agent = await rig.harness.create(`claimed-${Date.now().toString(16)}`, ROUTE, { cwd: ROOT });
    await untilLive(rig.call, agent.session.id);
    const drive = driveOf({ rig, agent });
    // The main call that raises the first reminder is the one the wallet clock reaches at this stock; the turns before it are plain.
    const FIRST_REMINDER_CALL = 9;
    reminderStep = FIRST_REMINDER_CALL;
    for (let n = 1; n < FIRST_REMINDER_CALL; n += 1) assert.deepEqual(await drive.turn(), [], 'no reminder is pending before the first one');
    assert.equal((await drive.alerts()).length, 0);
    const mains = requestsOf(rig.adapter, 'main').length;
    await drive.turn('the turn whose first step raises the reminder');
    assert.equal((await drive.alerts()).length, 1, 'the step raised the reminder');

    const gates = requestsOf(rig.adapter, 'gate');
    assert.equal(gates.length, 1, 'one gate request for the one pending reminder, at the step after it');
    const [gate] = gates;
    const [first, second] = requestsOf(rig.adapter, 'main').slice(mains);
    const at = gate.messages.findIndex(message => textsIn(message) === asked[0]);
    assert.ok(at > 0, 'the claimed messages are in the request');
    assert.deepEqual(gate.messages.slice(at, at + 2).map(textsIn), asked, 'in the order the step took them');
    assert.equal(at + 2, gate.messages.length - 1, 'the tail follows them directly');
    assert.equal(tailOf(gate), GATE_TAIL, 'the tail is the gate\'s');
    for (const text of asked) assert.equal(gate.messages.filter(message => textsIn(message) === text).length, 1, `${text}: once`);
    assert.deepEqual(gate.messages.slice(0, at), second.messages.slice(0, at), 'after the history the step\'s own request opens with');
    assert.deepEqual(second.messages.slice(at, at + 2).map(textsIn), asked, 'which then carries the same messages');
    assert.ok(first.messages.length < at, 'the history is what the first step left');
    assert.deepEqual(seen.map(texts => asked.filter(text => texts.includes(text))), [[]], 'none of them was on the surface when the gate asked');
    assert.deepEqual(agent.session.snapshotEvents().filter(event => event.type === 'user/message').map(event => textsIn(event.data)).slice(-2), asked, 'and the step then put them there, once');
    console.log(JSON.stringify({ at, gateMessages: gate.messages.length, secondMessages: second.messages.length }));
    await rig.ctx.fiber.dispose();
  },

  async 'gate-stop-over-history'() {
    const { appendPluginRecord } = await fromCheckout('packages/core/session-store/lib/index.js');
    const file = join(ROOT, 'committed.txt');
    writeFileSync(file, 'committed input\n');
    const started = Promise.withResolvers();
    const release = Promise.withResolvers();
    let agent;
    let alertSeq;
    const { ctx, harness, llm, call, adapter } = await mountShippedLoop({
      tools: true, settings: { autoHandoff: true },
      reply: (n, options) => {
        const response = reply(n, options);
        if (response.toolCalls) alertSeq = appendPluginRecord(agent.session, WALLET_RECORD, { v: 1, epoch: 0, lap: 1, lamp: 'green', L: 1, bDefault: 1, u: 1, br: 1 });
        return response;
      },
      gate: async ({ signal, messages }) => {
        started.resolve(messages);
        await release.promise;
        signal.throwIfAborted();
        return 'DO HANDOFF';
      },
    });
    agent = await harness.create('stop-gate', ROUTE, { cwd: ROOT });
    const { session } = agent;
    await untilLive(call, session.id);
    const stopped = turnOf(agent, llm, `tool:read ${JSON.stringify({ file_path: file })}`);
    const messages = await started.promise;
    assert.deepEqual(messages.slice(0, -1), session.deriveMessages(), 'the gate reads committed history only');
    assert.equal(messages.at(-2).role, 'tool');
    const at = session.seq;
    agent.cancel({ kind: 'user' }, { keepInbox: true });
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(session.snapshotEvents().slice(at), []);
    release.resolve();
    await stopped;

    const [verdict] = gateRecordsOf(session);
    const after = session.snapshotEvents().slice(at);
    const end = after.find(event => event.type === 'turn/end');
    assert.deepEqual(verdict.data.gateVerdict, { alertSeq, decision: 'HANDOFF' });
    assert.ok(verdict.seq < end.seq);
    assert.equal(end.data.reason.kind, 'aborted');
    assert.ok(after.every(event => event.type !== 'user/message' && event.type !== 'step/start'));
    assert.deepEqual(adapter.requests.map(request => request.kind), ['main', 'gate']);
    await ctx.fiber.dispose();
  },

  // A gate whose stream ends in a transient transport failure of the provider is asked again over the same request, each request an attempt of its own, and the verdict of the one that answers stands.
  async 'gate-transport-retried'() {
    const { LlmError } = await fromCheckout('packages/llm/llm/lib/index.js');
    let failures = 1;
    const gate = () => {
      if (failures === 0) return 'DO NOT HANDOFF';
      failures -= 1;
      throw new LlmError('DeepSeek Messages transport failed', 'TRANSPORT');
    };
    const rig = await mountShippedLoop({ persistence: true, settings: { autoHandoff: true }, reply: workReply, gate });
    const agent = await rig.harness.create(`retried-${Date.now().toString(16)}`, ROUTE, { cwd: process.env.TMPDIR });
    const { session } = agent;
    await untilLive(rig.call, session.id);
    const drive = driveOf({ rig, agent });
    assert.deepEqual(await drive.untilAlerts(1), []);
    const [alert] = await drive.alerts();
    const at = session.seq;
    const asked = await drive.turn();
    const end = session.snapshotEvents().slice(at).findLast(event => event.type === 'turn/end');
    assert.equal(end.data.reason.kind, 'completed', 'the turn goes on');
    assert.equal(asked.length, 2, 'the gate asked again');
    assert.deepEqual(asked[1].messages, asked[0].messages, 'the same request');
    assert.deepEqual(gateRecordsOf(session).flatMap(event => event.data.gateVerdict ?? []), [{ alertSeq: alert.id, decision: 'CONTINUE' }]);
    const { gates } = (await rig.call('inner-monitor', { sessionId: session.id })).value;
    assert.deepEqual(gates.map(row => row.status), ['failed', 'continue'], 'the monitor lists each request, the one that failed and the one that decided');
    console.log(JSON.stringify({ alert: alert.id, asked: asked.length }));
    await rig.ctx.fiber.dispose();
  },

  // A gate that fails ends the host turn with the error before the step's request: its stream throwing, a reply that is no decision and a verdict the log refuses are each an error turn with the step not entered, the user's input not on the surface and handed back to the inbox, and the turns that follow ask over the same reminder until a verdict is written.
  async 'gate-failures'() {
    let behave = () => 'DO NOT HANDOFF';
    const rig = await mountShippedLoop({ persistence: true, settings: { autoHandoff: true }, reply: workReply, gate: options => behave(options) });
    const agent = await rig.harness.create(`failures-${Date.now().toString(16)}`, ROUTE, { cwd: process.env.TMPDIR });
    const { session } = agent;
    await untilLive(rig.call, session.id);
    const drive = driveOf({ rig, agent });
    assert.deepEqual(await drive.untilAlerts(1), []);
    const [alert] = await drive.alerts();
    const userTexts = () => session.snapshotEvents().filter(event => event.type === 'user/message').map(event => textsIn(event.data));
    const verdicts = () => gateRecordsOf(session).filter(event => event.data.gateVerdict !== undefined);
    const commit = session.commit;

    const cases = [
      ['its stream ends in an error', () => { behave = () => { throw new Error('the gate model refused'); }; }, /handoff gate .* failed: the stream finished with error/],
      ['its reply is a tool call', () => { behave = () => TOOL_CALL_REPLY; }, /handoff gate .* failed: the stream finished with tool-calls/],
      ['its reply is no decision', () => { behave = () => 'I would keep going'; }, /neither DO HANDOFF nor DO NOT HANDOFF/],
      ['its reply adds words to the decision', () => { behave = () => 'DO HANDOFF, since little is left'; }, /neither DO HANDOFF nor DO NOT HANDOFF/],
      ['its decision is lower case', () => { behave = () => 'do not handoff'; }, /neither DO HANDOFF nor DO NOT HANDOFF/],
      ['its verdict cannot be written', () => {
        behave = () => 'DO HANDOFF';
        session.commit = function refuse(event, entry) {
          if (event.type === GATE_RECORD && event.data.gateVerdict !== undefined) throw new Error('the log refused the write');
          return commit.call(this, event, entry);
        };
      }, /could not record its verdict: .*the log refused the write/],
    ];
    const evidence = [];
    for (const [label, arm, message] of cases) {
      arm();
      const text = `the user's message while ${label}`;
      const at = session.seq;
      const mains = requestsOf(rig.adapter, 'main').length;
      const gates = requestsOf(rig.adapter, 'gate').length;
      const alerts = (await drive.alerts()).length;
      await turnOf(agent, rig.llm, text);
      delete session.commit;
      const end = session.snapshotEvents().slice(at).findLast(event => event.type === 'turn/end');
      assert.equal(end.data.reason.kind, 'error', `${label}: the turn ends with the error`);
      assert.match(end.data.reason.error.message, message, label);
      assert.equal(requestsOf(rig.adapter, 'gate').length, gates + 1, `${label}: the gate asked once`);
      assert.equal(requestsOf(rig.adapter, 'main').length, mains, `${label}: the step is not entered`);
      assert.equal(userTexts().includes(text), false, `${label}: the input the step took is not on the surface`);
      assert.deepEqual(verdicts(), [], `${label}: no verdict stands`);
      assert.equal((await drive.alerts()).length, alerts, `${label}: no reminder was added`);
      evidence.push({ label, error: end.data.reason.error.message.slice(0, 80) });
    }

    // A turn that ends before its step starts returns the input it claimed to the head of the inbox (`ReactLoopInbox.returnClaims`), so each failed case left its input queued, in the order sent, and the later cases' new input queued behind it.
    const held = cases.map(([label]) => `the user's message while ${label}`);
    assert.deepEqual(agent.inbox.nextTurn.map(message => textsIn(message)), held, 'every failed turn\'s input is back in the inbox');
    // The next user message queues behind them: the turns that follow replay each held input as a turn of its own, the first of them asks over the same reminder, and a reminder is judged once.
    const next = 'the user\'s message after the failures';
    behave = () => 'DO NOT HANDOFF';
    const asked = await drive.turn(next);
    assert.deepEqual(userTexts().slice(-held.length - 1), [...held, next], 'the held input enters in the order sent, the new message last');
    assert.equal(agent.inbox.nextTurn.length, 0, 'the inbox is drained');
    const judged = verdicts().map(event => event.data.gateVerdict);
    assert.deepEqual(judged[0], { alertSeq: alert.id, decision: 'CONTINUE' }, 'the first replayed turn judges the same reminder');
    assert.equal(new Set(judged.map(verdict => verdict.alertSeq)).size, judged.length, 'no reminder is judged twice');
    assert.equal(asked.length, judged.length, 'each gate request ended in its verdict');
    assert.deepEqual(await drive.turn(), [], 'and nothing is asked again');
    console.log(JSON.stringify({ alert: alert.id, evidence }));
    await rig.ctx.fiber.dispose();
  },

  async 'gate-cancelled'() {
    let behave;
    const arrived = Promise.withResolvers();
    const release = Promise.withResolvers();
    const rig = await mountShippedLoop({
      persistence: true, settings: { autoHandoff: true }, reply: workReply,
      gate: options => behave(options),
    });
    const agent = await rig.harness.create(`cancelled-${Date.now().toString(16)}`, ROUTE, { cwd: process.env.TMPDIR });
    const { session } = agent;
    await untilLive(rig.call, session.id);
    const drive = driveOf({ rig, agent });
    assert.deepEqual(await drive.untilAlerts(1), []);
    const [alert] = await drive.alerts();
    const userTexts = () => session.snapshotEvents().filter(event => event.type === 'user/message').map(event => textsIn(event.data));
    const verdicts = () => gateRecordsOf(session).filter(event => event.data.gateVerdict !== undefined);

    behave = async (options) => {
      arrived.resolve(options);
      await release.promise;
      return 'DO HANDOFF';
    };
    const text = 'the user\'s message while the host cancels the turn';
    const at = session.seq;
    const mains = requestsOf(rig.adapter, 'main').length;
    const running = turnOf(agent, rig.llm, text);
    const { signal, messages } = await arrived.promise;
    assert.equal(textsIn(messages.at(-2)), text, 'the gate saw the unadmitted user message');
    agent.cancel({ kind: 'user' }, { keepInbox: true });
    assert.equal(signal.aborted, true, 'the adapter was told to cancel');
    release.resolve();
    await running;
    const end = session.snapshotEvents().slice(at).findLast(event => event.type === 'turn/end');
    assert.equal(end.data.reason.kind, 'aborted', 'the host\'s cancel ends the turn as aborted');
    assert.deepEqual(verdicts(), [], 'no verdict was written');
    assert.equal(requestsOf(rig.adapter, 'main').length, mains, 'the step was not entered');
    assert.equal(userTexts().includes(text), false, 'the input the step took is not on the surface');
    assert.deepEqual((await rig.call('inner-monitor', { sessionId: session.id })).value.gates.map(row => row.status), ['cancelled'], 'the monitor reads the cancel from the end record of the log');

    // No reminder was added meanwhile, and the next user message judges the same one.
    assert.equal((await drive.alerts()).length, 1);
    behave = () => 'DO NOT HANDOFF';
    assert.equal((await drive.turn('the user\'s message after the cancel')).length, 1);
    assert.deepEqual(verdicts().map(event => event.data.gateVerdict), [{ alertSeq: alert.id, decision: 'CONTINUE' }]);
    console.log(JSON.stringify({ alert: alert.id, reason: end.data.reason.kind }));
    await rig.ctx.fiber.dispose();
  },

  // Under the inner mode the gate asks at the step whose quote triggers the seal, before the summary and with no other trigger: a reminder pending earlier waits until then, a `CONTINUE` leaves the seal as quoted, a `HANDOFF` summarizes and seals nothing while the switch stands and leaves the quote's seal where it is off by then, a cancel that comes with the verdict's commit ends the turn before any summary and leaves the verdict, and a gate that fails ends the turn before any summary; a paused skeleton's summary asks nothing.
  async 'gate-inner'() {
    const { appendPluginRecord } = await fromCheckout('packages/core/session-store/lib/index.js');
    let behave = () => 'DO NOT HANDOFF';
    const rig = await mountShippedLoop({ tools: true, persistence: true, padding: REPLY_PADDING, settings: { autoHandoff: true }, reply, summary, gate: options => behave(options) });
    const { adapter, call, harness, llm } = rig;
    const isCarrier = event => event.type === 'user/message' && event.data?.source?.kind === CARRIER_KIND;
    const kindsFrom = (session, from) => adapter.requests.slice(from).filter(request => request.sessionId === session.id).map(request => request.kind);
    const typed = (session, type) => session.snapshotEvents().filter(event => event.type === type);
    const plant = session => appendPluginRecord(session, WALLET_RECORD, { v: 1, epoch: 0, lap: 1, lamp: 'green', L: 1, bDefault: 1, u: 1, br: 1 });
    // A session in the inner mode that has taken the steps a quote needs, with a reminder pending since its second turn.
    const session = async (label) => {
      const agent = await harness.create(`inner-${label}-${Date.now().toString(16)}`, ROUTE, { cwd: process.env.TMPDIR });
      await untilLive(call, agent.session.id);
      assert.deepEqual(await call('inner-mode/select', { sessionId: agent.session.id, enabled: true }), { ok: true, value: {} });
      let alertSeq = null;
      for (let turn = 1; turn <= SEAL_TURNS; turn += 1) {
        await turnOf(agent, llm, `ask ${turn}`);
        if (turn === 2) alertSeq = plant(agent.session);
      }
      assert.equal(requestsOf(adapter, 'gate').filter(request => request.sessionId === agent.session.id).length, 0, `${label}: a pending reminder waits while the quote does not trigger`);
      assert.equal(summaryAttempts(agent.session).length, 0, `${label}: no summary was asked before the quote`);
      return { agent, alertSeq };
    };
    const summaryAttempts = target => typed(target, INNER_ATTEMPT_RECORD_TYPE).filter(event => event.data.request.options.purpose === 'inner-compaction');
    const verdictsOf = target => typed(target, INNER_CALL_RECORD_TYPE).filter(event => event.data.gateVerdict !== undefined).map(event => event.data.gateVerdict);
    const evidence = {};

    // CONTINUE: the gate asks first, then the summary and the main request, and the seal is the quote's own.
    {
      const { agent, alertSeq } = await session('continue');
      const from = adapter.requests.length;
      await turnOf(agent, llm, 'the step whose quote seals');
      assert.deepEqual(kindsFrom(agent.session, from), ['gate', 'summary', 'main'], 'the gate before the summary, which is before the step');
      assert.equal(typed(agent.session, 'compaction/prune').length, 1);
      assert.equal(agent.session.snapshotEvents().filter(isCarrier).length, 1, 'a CONTINUE leaves the seal as the quote asked');
      assert.deepEqual(verdictsOf(agent.session), [{ alertSeq, decision: 'CONTINUE' }]);
      const records = typed(agent.session, INNER_CALL_RECORD_TYPE);
      assert.deepEqual(records.map(event => event.data.purpose), ['handoff-gate', 'inner-compaction'], 'the verdict is in the log ahead of the summary');
      const [gate] = adapter.requests.slice(from).filter(request => request.kind === 'gate');
      assert.equal(tailOf(gate), GATE_TAIL);
      assert.ok(gate.messages.some(message => textsIn(message) === 'the step whose quote seals'), 'the step\'s claimed input is in the gate\'s request');
      assert.equal(typed(agent.session, 'user/message').filter(event => textsIn(event.data) === 'the step whose quote seals').length, 1);
      evidence.continue = kindsFrom(agent.session, from);
    }

    // HANDOFF with the switch on: nothing summarized and nothing sealed.
    {
      const { agent, alertSeq } = await session('handoff');
      const nodes = [...agent.session.surface.nodes];
      behave = () => 'DO HANDOFF';
      const from = adapter.requests.length;
      await turnOf(agent, llm, 'the step whose quote seals');
      assert.deepEqual(kindsFrom(agent.session, from), ['gate', 'main']);
      assert.equal(agent.session.snapshotEvents().filter(isCarrier).length, 0, 'nothing is sealed');
      assert.equal(typed(agent.session, 'compaction/prune').length, 0);
      assert.deepEqual(agent.session.surface.nodes.slice(0, nodes.length), nodes, 'the range stands as it was');
      assert.deepEqual(verdictsOf(agent.session), [{ alertSeq, decision: 'HANDOFF' }]);
      assert.deepEqual(summaryAttempts(agent.session), [], 'nothing is summarized');
      const rows = (await call('inner-monitor', { sessionId: agent.session.id })).value;
      assert.deepEqual(rows.attempts, []);
      assert.deepEqual(rows.gates.map(row => row.status), ['handoff']);
      behave = () => 'DO NOT HANDOFF';
      const next = adapter.requests.length;
      await turnOf(agent, llm, 'the step after');
      assert.equal(kindsFrom(agent.session, next).includes('gate'), false, 'the judged reminder is not asked about again');
      evidence.handoff = { kinds: kindsFrom(agent.session, from) };
    }

    // HANDOFF while the switch goes off meanwhile: the verdict stands, the quote's seal is made and the gate does not ask again.
    {
      const { agent, alertSeq } = await session('switch-off');
      // The save lands while the gate's own request is in flight, through the Loader's volatile update: the running seal reads the switch off the references it holds.
      behave = async () => {
        await rig.save({ autoHandoff: false });
        return 'DO HANDOFF';
      };
      const from = adapter.requests.length;
      await turnOf(agent, llm, 'the step whose quote seals');
      await rig.save({ autoHandoff: true });
      behave = () => 'DO NOT HANDOFF';
      assert.deepEqual(kindsFrom(agent.session, from), ['gate', 'summary', 'main']);
      assert.equal(agent.session.snapshotEvents().filter(isCarrier).length, 1, 'with the switch off the quote\'s seal is made');
      assert.deepEqual(verdictsOf(agent.session), [{ alertSeq, decision: 'HANDOFF' }], 'the written verdict is not taken back');
      assert.equal(typed(agent.session, INNER_END_RECORD_TYPE).length, 0, 'and no summarized end stands');
    }

    // A cancel that comes with the verdict's commit: the verdict stands, the turn ends as aborted before any summary starts, and the reminder is not asked about again.
    {
      const { agent, alertSeq } = await session('cancel-at-verdict');
      behave = () => 'DO HANDOFF';
      const commit = agent.session.commit;
      agent.session.commit = function cancelling(event, entry) {
        const committed = commit.call(this, event, entry);
        if (event.type === INNER_CALL_RECORD_TYPE && event.data.gateVerdict !== undefined) agent.cancel({ kind: 'user' });
        return committed;
      };
      const from = adapter.requests.length;
      const at = agent.session.seq;
      await turnOf(agent, llm, 'the step whose verdict is cancelled');
      delete agent.session.commit;
      assert.equal(agent.session.snapshotEvents().slice(at).findLast(event => event.type === 'turn/end').data.reason.kind, 'aborted');
      assert.deepEqual(kindsFrom(agent.session, from), ['gate'], 'no summary and no step after the cancel');
      assert.equal(summaryAttempts(agent.session).length, 0, 'no summary attempt was begun');
      assert.deepEqual(verdictsOf(agent.session), [{ alertSeq, decision: 'HANDOFF' }], 'the committed verdict is not taken back');
      assert.equal(typed(agent.session, INNER_END_RECORD_TYPE).length, 0);
      behave = () => 'DO NOT HANDOFF';
      const next = adapter.requests.length;
      await turnOf(agent, llm, 'the next message');
      assert.equal(kindsFrom(agent.session, next).includes('gate'), false, 'the judged reminder is not asked about again');
    }

    // A gate that fails ends the turn before any summary, with the reminder pending and the turn's message handed back to the inbox: the next message runs that held message first, which asks again and then seals, and its own step follows.
    {
      const { agent, alertSeq } = await session('failure');
      behave = () => 'maybe';
      const from = adapter.requests.length;
      const at = agent.session.seq;
      await turnOf(agent, llm, 'the step whose gate fails');
      assert.deepEqual(kindsFrom(agent.session, from), ['gate'], 'no summary and no step');
      assert.equal(agent.session.snapshotEvents().slice(at).findLast(event => event.type === 'turn/end').data.reason.kind, 'error');
      assert.equal(summaryAttempts(agent.session).length, 0, 'no summary attempt');
      assert.deepEqual(verdictsOf(agent.session), []);
      assert.deepEqual(agent.inbox.nextTurn.map(message => textsIn(message)), ['the step whose gate fails'], 'the failed turn\'s message is held for the next turn');
      behave = () => 'DO NOT HANDOFF';
      const next = adapter.requests.length;
      await turnOf(agent, llm, 'the next message');
      assert.deepEqual(kindsFrom(agent.session, next), ['gate', 'summary', 'main', 'main'], 'the held message\'s turn asks and seals, then the next message\'s step');
      assert.deepEqual(verdictsOf(agent.session), [{ alertSeq, decision: 'CONTINUE' }], 'the same reminder is judged');
      assert.equal(agent.session.snapshotEvents().filter(isCarrier).length, 1);
    }

    // A paused skeleton's summary is no quote's, and asks nothing of the gate.
    {
      const agent = await harness.create(`inner-paused-${Date.now().toString(16)}`, ROUTE, { cwd: process.env.TMPDIR });
      await untilLive(call, agent.session.id);
      assert.deepEqual(await call('inner-mode/select', { sessionId: agent.session.id, enabled: true }), { ok: true, value: {} });
      await turnOf(agent, llm, 'ask 1');
      plant(agent.session);
      const from = adapter.requests.length;
      await turnOf(agent, llm, `tool:get_turn_skeleton {}`);
      assert.deepEqual(kindsFrom(agent.session, from), ['main', 'summary', 'main'], 'the skeleton call, then the step over it takes the pause\'s summary with no gate before it');
      assert.equal(summaryAttempts(agent.session)[0].data.quote, undefined, 'and no quote on it');
      assert.equal(requestsOf(adapter, 'gate').filter(request => request.sessionId === agent.session.id).length, 0);
    }
    console.log(JSON.stringify(evidence));
    await rig.ctx.fiber.dispose();
  },

  // A reminder belongs to the epoch its own sample states: one recorded for an epoch that has ended, after the boundary, is not asked about, while the open epoch's own reminder is; and a session read cold from the log as saved holds the same pending state, a reminder still pending asked once and a judged one not asked again.
  async 'gate-epoch-and-cold'() {
    const { CompactionId, compactCheckpointSource } = await fromCheckout('packages/compaction/compaction/lib/index.js');
    const { appendPluginRecord } = await fromCheckout('packages/core/session-store/lib/index.js');
    let base = 0;
    const mount = () => mountShippedLoop({ persistence: true, settings: { autoHandoff: true }, reply: n => workReply(n - base) });
    let rig = await mount();
    const agent = await rig.harness.create(`epoch-${Date.now().toString(16)}`, ROUTE, { cwd: process.env.TMPDIR });
    const { session } = agent;
    const sessionId = session.id;
    await untilLive(rig.call, sessionId);
    let drive = driveOf({ rig, agent });
    const verdicts = () => gateRecordsOf(session).filter(event => event.data.gateVerdict !== undefined).map(event => event.data.gateVerdict);

    // Epoch 0: its reminder is judged.
    assert.deepEqual(await drive.untilAlerts(1), []);
    const [first] = await drive.alerts();
    assert.equal((await drive.turn()).length, 1);
    assert.deepEqual(verdicts(), [{ alertSeq: first.id, decision: 'CONTINUE' }]);

    // The boundary, then a reminder of epoch 0 recorded after it: it is in the log and is asked about by nobody.
    base = requestsOf(rig.adapter, 'main').length;
    assert.ok(clearSurface({ session, meter: rig.ctx.tokenMeter, kit: { CompactionId, compactCheckpointSource, createUserMessage: rig.llm.createUserMessage }, commandId: 'epoch-clear', token: 'new epoch' }));
    const boundary = session.seq;
    const late = appendPluginRecord(session, WALLET_RECORD, { v: 1, epoch: 0, lap: 2, lamp: 'amber', L: 1, bDefault: 1, u: 1, br: 1 });
    assert.ok(late >= boundary, 'the late reminder is recorded after the boundary');
    assert.deepEqual((await drive.alerts()).map(({ id, epoch }) => [id, epoch]), [[first.id, 0], [late, 0]]);
    assert.equal((await drive.alerts()).at(-1).calls, undefined, 'a reminder recorded without a step is not backfilled');
    assert.deepEqual(await drive.turn(), [], 'a reminder of the epoch that ended is not pending in the next one');

    // Epoch 1's own reminder is asked about.
    assert.deepEqual(await drive.untilAlerts(1, 1), []);
    const own = (await drive.alerts()).find(alert => alert.epoch === 1);
    const asked = await drive.turn();
    assert.equal(asked.length, 1, 'the open epoch\'s reminder is accepted');
    assert.equal(tailOf(asked[0]), GATE_TAIL);
    assert.deepEqual(verdicts().at(-1), { alertSeq: own.id, decision: 'CONTINUE' });
    assert.equal(verdicts().length, 2, 'the late reminder was never judged');

    // A second reminder of epoch 1 is left pending, and a newer one reached in the red zone follows it: a session read cold from the log as saved asks about the newest once, with the strict tail, and none of the older one. The gate adds no flush, so the store is flushed here for the log that is read to be the saved one.
    assert.deepEqual(await drive.untilAlerts(2, 1), []);
    const red = appendPluginRecord(session, WALLET_RECORD, { v: 1, epoch: 1, lap: 3, lamp: 'red', L: 1, bDefault: 1, u: 1, br: 1 });
    const pending = (await drive.alerts()).filter(alert => alert.epoch === 1).at(-1);
    assert.deepEqual([pending.id, pending.lamp], [red, 'red'], 'the newest reminder of epoch 1 is the red one');
    await rig.ctx.sessions.flush(session);
    await rig.ctx.fiber.dispose();
    const judgedOf = target => gateRecordsOf(target).filter(event => event.data.gateVerdict !== undefined).map(event => event.data.gateVerdict.alertSeq);
    for (const [label, expected] of [['a reminder still pending', [pending.id]], ['a reminder already judged', []]]) {
      rig = await mount();
      base = 0;
      const resumed = (await rig.ctx.agents.resume({ resumeSessionId: sessionId, agentOptions: ROUTE })).agent;
      await untilLive(rig.call, sessionId);
      drive = driveOf({ rig, agent: resumed });
      const before = judgedOf(resumed.session).length;
      const made = await drive.turn();
      assert.equal(made.length, expected.length, `${label}: cold, the first pre-step asks ${expected.length} time(s)`);
      if (made.length === 1) assert.equal(tailOf(made[0]), GATE_TAIL_STRICT, `${label}: the pending reminder was reached in the red zone`);
      assert.deepEqual(judgedOf(resumed.session).slice(before), expected, label);
      await rig.ctx.sessions.flush(resumed.session);
      await rig.ctx.fiber.dispose();
    }
    console.log(JSON.stringify({ first: first.id, late, own: own.id, pending: pending.id }));
  },

  // The monitor reads each gate call back from the records of the log, its verdict or the reason it failed, live and cold alike; a gate whose own start record cannot be written still writes its verdict, which consumes the reminder, and has no row.
  async 'gate-monitor-rows'() {
    let answer = 'DO NOT HANDOFF';
    let hold = null;
    const mount = () => mountShippedLoop({ persistence: true, settings: { autoHandoff: true }, reply: workReply, gate: () => {
      if (hold === null) return answer;
      hold.started.resolve();
      return hold.reply.promise;
    } });
    let rig = await mount();
    const agent = await rig.harness.create(`monitor-${Date.now().toString(16)}`, ROUTE, { cwd: process.env.TMPDIR });
    const { session } = agent;
    const sessionId = session.id;
    await untilLive(rig.call, sessionId);
    const drive = driveOf({ rig, agent });
    const gatesOf = async call => (await call('inner-monitor', { sessionId })).value.gates;
    const verdicts = () => gateRecordsOf(session).filter(event => event.data.gateVerdict !== undefined).map(event => event.data.gateVerdict);

    const detailOf = async (call, gate) => {
      const reply = await call('inner-monitor/gate', { sessionId, gate });
      assert.equal(reply.ok, true, JSON.stringify(reply));
      return reply.value;
    };
    assert.deepEqual(await drive.untilAlerts(1), []);
    assert.deepEqual(await gatesOf(rig.call), [], 'a session that asked nothing lists no gate');
    hold = { started: Promise.withResolvers(), reply: Promise.withResolvers() };
    const running = drive.turn();
    await hold.started.promise;
    try {
      const [pending] = await gatesOf(rig.call);
      assert.equal(pending.status, 'generating');
      const detail = await detailOf(rig.call, pending.id);
      const [request] = requestsOf(rig.adapter, 'gate');
      assert.equal(detail.row.status, 'generating');
      assert.deepEqual(detail.request.options, { ...ROUTE, purpose: 'handoff-gate', sessionId });
      assert.equal(detail.request.messages.count, request.messages.length - 1);
      assert.equal(textsIn(detail.request.messages.tail), tailOf(request));
      assert.equal(detail.response.live, true);
      assert.deepEqual(detail.response.stream, []);
    } finally {
      hold.reply.resolve('maybe');
      hold = null;
      assert.equal((await running).length, 1);
    }
    answer = 'DO NOT HANDOFF';
    assert.deepEqual((await drive.turn()).length, 1);
    assert.deepEqual(await drive.untilAlerts(2), []);
    // The start record of the second gate cannot be written: its verdict still stands and consumes the reminder.
    const commit = session.commit;
    session.commit = function refuse(event, entry) {
      if (event.type === ATTEMPT_RECORD) throw new Error('the log refused the start record');
      return commit.call(this, event, entry);
    };
    assert.equal((await drive.turn()).length, 1);
    delete session.commit;
    assert.deepEqual(await drive.turn(), [], 'the reminder whose gate left no start record is judged all the same');
    assert.deepEqual(await drive.untilAlerts(3), []);
    // A HANDOFF is the last verdict: the handoff it starts leaves a newer reminder to no gate.
    answer = 'DO HANDOFF';
    const mains = requestsOf(rig.adapter, 'main').length;
    assert.deepEqual((await drive.turn()).length, 1);
    assert.equal(requestsOf(rig.adapter, 'main').length, mains + 1, 'a HANDOFF records and the step goes on');
    const alerts = await drive.alerts();
    assert.deepEqual(verdicts(), [
      { alertSeq: alerts[0].id, decision: 'CONTINUE' }, { alertSeq: alerts[1].id, decision: 'CONTINUE' }, { alertSeq: alerts[2].id, decision: 'HANDOFF' },
    ]);

    const live = await gatesOf(rig.call);
    assert.deepEqual(live.map(({ status, verdict }) => [status, verdict]), [
      ['failed', null], ['continue', { alertSeq: alerts[0].id, decision: 'CONTINUE' }], ['handoff', { alertSeq: alerts[2].id, decision: 'HANDOFF' }],
    ], 'one row per gate whose start record stands, a verdict or the failure');
    assert.match(live[0].reason, /neither DO HANDOFF nor DO NOT HANDOFF/, 'a failure shows its reason');
    assert.equal(live[1].reason, null);
    assert.deepEqual(live.map(row => [row.call.state, row.call.output, row.epoch]), [['received', 'maybe', 0], ['received', 'DO NOT HANDOFF', 0], ['received', 'DO HANDOFF', 0]]);
    assert.deepEqual(live.map(row => row.endedAt !== null), [true, false, false], 'only a failure has an end record');
    assert.equal(live.at(-1).calls, mains, 'the check keeps the step before its request, also after the next main call commits');
    const details = await Promise.all(live.map(row => detailOf(rig.call, row.id)));
    // The reminders the rows asked about: the failed gate left the first one pending, so the next gate judged it, and the third reminder's gate is the last; the first was reached in the green zone and the third in the amber one.
    assert.deepEqual([alerts[0], alerts[0], alerts[2]].map(({ lamp }) => lamp), ['green', 'green', 'amber']);
    const tails = [GATE_TAIL, GATE_TAIL, GATE_TAIL_STRICT];
    for (const [at, detail] of details.entries()) {
      const { row, ids, request, response, usage, timing } = detail;
      assert.equal(ids.start, live[at].id);
      assert.equal(ids.call, gateRecordsOf(session).find(event => event.data.attempt === ids.start).seq);
      assert.deepEqual(row.verdict, live[at].verdict);
      assert.equal(row.reason, live[at].reason);
      assert.equal(textsIn(request.messages.tail), tails[at]);
      assert.equal(response.live, false);
      assert.equal(response.blocks.map(block => block.text).join(''), live[at].call.output);
      assert.deepEqual(response.finish.reason, { kind: 'stop' });
      assert.ok(response.stream.length > 0 && Number.isFinite(response.firstAt));
      assert.deepEqual(usage.folded, live[at].call.usage);
      assert.equal(usage.raw.usage.outputTokens, usage.folded.output);
      assert.deepEqual(timing.call, { startedAt: live[at].startedAt, endedAt: live[at].call.endedAt });
      assert.equal(timing.attempt.endedAt, live[at].endedAt);
    }
    await rig.ctx.fiber.dispose();

    rig = await mount();
    await settled(rig.call, 'status', sessionId);
    assert.deepEqual(await gatesOf(rig.call), live, 'the cold rows are the live ones');
    assert.deepEqual(await Promise.all(live.map(row => detailOf(rig.call, row.id))), details, 'the cold details are the same');
    assert.equal(requestsOf(rig.adapter, 'gate').length, 0);
    console.log(JSON.stringify({ rows: live.map(({ id, status, epoch }) => ({ id, status, epoch })) }));
    await rig.ctx.fiber.dispose();
  },

  // The pending reminder is the log's alone: a host whose monitor projection was refused at registration still judges the wallet reminders its session wrote, once each, and writes the verdicts that consume them, while the monitor answers unavailable.
  async 'gate-without-monitor'() {
    const rig = await mountShippedLoop({ persistence: true, settings: { autoHandoff: true }, reply: workReply, refuseProjection: 'session-watcher/inner-monitor' });
    const agent = await rig.harness.create(`unmonitored-${Date.now().toString(16)}`, ROUTE, { cwd: process.env.TMPDIR });
    const { session } = agent;
    await untilLive(rig.call, session.id);
    assert.equal((await rig.call('inner-monitor', { sessionId: session.id })).error?.code, 'inner_monitor_unavailable', 'the monitor was never published');
    const alerts = () => session.snapshotEvents().filter(event => event.type === WALLET_RECORD);
    const verdicts = () => gateRecordsOf(session).filter(event => event.data.gateVerdict !== undefined).map(event => event.data.gateVerdict);
    let turns = 0;
    const turn = async () => {
      turns += 1;
      assert.ok(turns <= 80, 'the scenario\'s turns stay bounded');
      const before = requestsOf(rig.adapter, 'gate').length;
      await turnOf(agent, rig.llm, `turn ${turns}`);
      return requestsOf(rig.adapter, 'gate').length - before;
    };
    const until = async (count) => {
      const asked = [];
      while (alerts().length < count) asked.push(await turn());
      return asked;
    };
    assert.deepEqual((await until(1)).filter(Boolean), [], 'no reminder, nothing to judge');
    assert.equal(await turn(), 1, 'the first pre-step after the reminder asks, though the monitor has no state');
    assert.deepEqual(verdicts(), [{ alertSeq: alerts()[0].seq, decision: 'CONTINUE' }]);
    assert.equal(await turn(), 0, 'the judged reminder is not asked about again');
    assert.deepEqual((await until(2)).filter(Boolean).length, 0, 'the next reminder rises while the first is judged');
    assert.equal(await turn(), 1, 'and the next reminder is judged');
    assert.deepEqual(verdicts().map(({ alertSeq }) => alertSeq), alerts().map(event => event.seq));
    console.log(JSON.stringify({ turns, alerts: alerts().map(event => event.seq), verdicts: verdicts() }));
    await rig.ctx.fiber.dispose();
  },

  // A verdict consumes a reminder only as the gate's own call record that names a reminder of the open epoch: a call of another purpose that carries the member, and a gate record that names a seq no reminder stands at, leave the reminder pending; the gate's own verdict then consumes it.
  async 'gate-verdict-validity'() {
    const { appendPluginRecord } = await fromCheckout('packages/core/session-store/lib/index.js');
    const rig = await mountShippedLoop({ persistence: true, settings: { autoHandoff: true }, reply: workReply });
    const agent = await rig.harness.create(`validity-${Date.now().toString(16)}`, ROUTE, { cwd: process.env.TMPDIR });
    const { session } = agent;
    await untilLive(rig.call, session.id);
    const drive = driveOf({ rig, agent });
    assert.deepEqual(await drive.untilAlerts(1), []);
    const [{ id: alertSeq }] = await drive.alerts();
    const record = (purpose, gateVerdict) => appendPluginRecord(session, GATE_RECORD, {
      v: 1, purpose, selection: ROUTE, input: { throughSeq: session.seq - 1, headerSeq: null, tail: { role: 'user', content: [] } }, stream: [], endedAt: 0, gateVerdict,
    });
    record('bucket-score', { alertSeq, decision: 'CONTINUE' });
    record('handoff-gate', { alertSeq: 0, decision: 'CONTINUE' });
    record('handoff-gate', { alertSeq, decision: 'WAIT' });
    const asked = await drive.turn();
    assert.equal(asked.length, 1, 'the planted records consumed nothing: the reminder is still asked about');
    assert.equal(tailOf(asked[0]), GATE_TAIL);
    assert.deepEqual(await drive.turn(), [], 'and the gate\'s own verdict consumed it');
    assert.equal(gateRecordsOf(session).filter(event => event.data.gateVerdict?.alertSeq === alertSeq && event.data.gateVerdict.decision === 'CONTINUE').length, 1, 'the gate\'s own record is the one verdict on the reminder');
    console.log(JSON.stringify({ alertSeq }));
    await rig.ctx.fiber.dispose();
  },

  // A wallet reminder whose record the log refused at the microtask append stays with its session's entry, and so does one whose retry at a pre-step the log refuses again, which costs that step nothing: the step's request is made and its turn ends as any other. The next pre-step writes the record ahead of the gate, which then judges the reminder, and the record stands once.
  async 'reminder-record-retried'() {
    const rig = await mountShippedLoop({ persistence: true, settings: { autoHandoff: true }, reply: workReply });
    const agent = await rig.harness.create(`retried-${Date.now().toString(16)}`, ROUTE, { cwd: process.env.TMPDIR });
    const { session } = agent;
    await untilLive(rig.call, session.id);
    const drive = driveOf({ rig, agent });
    const commit = session.commit;
    const attempts = [];
    session.commit = function refusingTwice(event, entry) {
      if (event.type === WALLET_RECORD) {
        attempts.push(event.data.lap);
        if (attempts.length <= 2) throw new Error('the log refused the write');
      }
      return commit.call(this, event, entry);
    };
    while (attempts.length === 0) assert.deepEqual(await drive.turn(), [], 'no reminder is recorded, so the gate asks nothing');
    assert.deepEqual(await drive.alerts(), [], 'the refused record is not in the log');
    const [lap] = attempts;

    // The retry at this step's pre-step is refused again: the step goes on.
    const at = session.seq;
    const mains = requestsOf(rig.adapter, 'main').length;
    assert.deepEqual(await drive.turn(), [], 'no record stands, so the gate asks nothing');
    assert.deepEqual(attempts.slice(0, 2), [lap, lap], 'the refused reminder was appended again at the pre-step');
    assert.equal(session.snapshotEvents().slice(at).findLast(event => event.type === 'turn/end').data.reason.kind, 'completed', 'the turn ends as any other');
    assert.equal(requestsOf(rig.adapter, 'main').length, mains + 1, 'the step\'s request was made');

    // The pre-step after it writes the record and the gate judges the reminder.
    const made = await drive.turn();
    assert.equal(made.length, 1, 'the gate asked at the next pre-step');
    const [first] = await drive.alerts();
    assert.equal(first.lap, lap, 'the reminder was written by that pre-step');
    assert.deepEqual(gateRecordsOf(session).map(event => event.data.gateVerdict), [{ alertSeq: first.id, decision: 'CONTINUE' }], 'the gate judged it');
    const { gates } = (await rig.call('inner-monitor', { sessionId: session.id })).value;
    assert.deepEqual([first.calls, gates[0].calls], [mains, mains + 1], 'the reminder keeps its firing step and the check keeps its own request step');
    await drive.turn();
    const laps = (await drive.alerts()).map(alert => alert.lap);
    assert.deepEqual(laps, [...new Set(laps)], 'each reminder is recorded once');
    assert.equal(laps.filter(each => each === lap).length, 1);
    assert.equal(attempts.filter(each => each === lap).length, 3, 'the refused reminder was appended three times, the last written');
    console.log(JSON.stringify({ lap, laps }));
    await rig.ctx.fiber.dispose();
  },

  // A reminder the log took at the first append is not appended again by a later pre-step, and the first append is the microtask's: the record stands in the log when the turn that fired it ends, ahead of any pre-step.
  async 'reminder-record-not-repeated'() {
    const rig = await mountShippedLoop({ persistence: true, settings: { autoHandoff: true }, reply: workReply });
    const agent = await rig.harness.create(`once-${Date.now().toString(16)}`, ROUTE, { cwd: process.env.TMPDIR });
    const { session } = agent;
    await untilLive(rig.call, session.id);
    const drive = driveOf({ rig, agent });
    const commit = session.commit;
    const attempts = [];
    session.commit = function counting(event, entry) {
      if (event.type === WALLET_RECORD) attempts.push(event.data.lap);
      return commit.call(this, event, entry);
    };
    const lapsInLog = () => session.snapshotEvents().filter(event => event.type === WALLET_RECORD).map(event => event.data.lap);
    let fired = 0;
    for (let turn = 0; lapsInLog().length < 3; turn += 1) {
      assert.ok(turn < 30, 'the scenario\'s turns stay bounded');
      await drive.turn();
      const pulse = (await rig.call('status', { sessionId: session.id })).value.payload.rateLamp.lastStopEvent;
      if (pulse === undefined) continue;
      fired = pulse.billCount;
      assert.equal(lapsInLog().at(-1), fired, 'the reminder the turn fired is in the log when the turn ends');
    }
    assert.ok(fired > 0);
    await drive.turn();
    const laps = lapsInLog();
    assert.deepEqual(laps, [...new Set(laps)], 'each reminder is recorded once');
    assert.deepEqual(attempts, laps, 'and appended once');
    console.log(JSON.stringify({ laps }));
    await rig.ctx.fiber.dispose();
  },

  // The auto handoff switch decides the calibration's effective value: with it on the calibration asks at its interval and both scoring tools refuse whatever the user saved for the calibration, and with it off again the user's saved value is what stands, whether it was saved off or on.
  async 'switch-drives-calibration'() {
    const evidence = {};
    for (const saved of [false, true]) {
      const dir = join(ROOT, `switch-${saved}`);
      mkdirSync(dir, { recursive: true });
      const file = join(dir, 'a.txt');
      writeFileSync(file, textOf(['alpha line 1', 'alpha line 2']));
      const rig = await mountShippedLoop({ tools: true, skills: true, settings: { bucketScoreCalibration: saved, autoHandoff: true }, reply, score: () => 'null' });
      const { adapter, harness, llm } = rig;
      const agent = await harness.create(`switch-${saved}-${Date.now().toString(16)}`, ROUTE, { cwd: dir });
      await untilLive(rig.call, agent.session.id);
      await turnOf(agent, llm, `tool:read ${JSON.stringify({ file_path: file })}`);
      const toolResult = async (name, args) => {
        const before = agent.session.seq;
        await turnOf(agent, llm, `tool:${name} ${JSON.stringify(args)}`);
        return agent.session.snapshotEvents().slice(before).findLast(event => event.type === 'tool/result').data.message;
      };
      const asked = async (label, turns) => {
        const before = requestsOf(adapter, 'score').length;
        for (let turn = 0; turn < turns; turn += 1) await turnOf(agent, llm, `a plain turn of ${label}`);
        return requestsOf(adapter, 'score').length - before;
      };

      // On: the interval of main calls brings one request, and both tools refuse, whatever was saved.
      assert.equal(await asked('the switch on', BUCKET_SCORE_INTERVAL_CALLS + 2), 1, `saved ${saved}: one request at the interval with the auto handoff on`);
      for (const [name, args] of [['get_score_candidates', {}], ['apply_scores', { scores: { [file]: 'N' }, others: 'N' }]]) {
        assert.equal((await toolResult(name, args)).isError, true, `saved ${saved}: ${name} refuses with the auto handoff on`);
      }

      // Off again, by the one field alone: the saved calibration value is not written, and it is the value that stands.
      await rig.save({ autoHandoff: false });
      const after = await asked('the switch off', 2 * BUCKET_SCORE_INTERVAL_CALLS + 2);
      const tools = [];
      for (const [name, args] of [['get_score_candidates', {}], ['apply_scores', { scores: { [file]: 'N' }, others: 'N' }]]) tools.push([name, (await toolResult(name, args)).isError]);
      if (saved) {
        assert.ok(after >= 1, 'a saved calibration keeps asking at its interval');
        assert.deepEqual(tools, [['get_score_candidates', true], ['apply_scores', true]], 'and both tools keep refusing');
      } else {
        assert.equal(after, 0, 'a calibration saved off asks no more');
        assert.deepEqual(tools, [['get_score_candidates', false], ['apply_scores', false]], 'and both tools answer again');
      }
      evidence[`saved ${saved}`] = { afterOff: after };
      await rig.ctx.fiber.dispose();
    }
    console.log(JSON.stringify(evidence));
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
