// test/helpers/dsh-auto-handoff-inject-child.js — the auto handoff's entry of the shipped host entry over the real DSH loop (`dsh-shipped-loop.js`): how a recorded HANDOFF goes on from the log's facts, from the summary to the entry in the surface, run in a fresh Node process by `test/dsh.auto-handoff-inject.integration.test.js`.
// The process starts with `HOME`, `DSH_HOME` and `TMPDIR` inside the fixture the parent made, and the session works in that temp directory, not in the package's. A scenario that fails an assertion exits non-zero with it on stderr; what it writes to stdout is the evidence the case reports.
// The gate's requests are answered apart from the main requests (`gate` of `loopAdapter`) and counted by their `kind`, as the summary's are.
import assert from 'node:assert/strict';
import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { fileURLToPath } from 'node:url';
import { eventFactsOf } from '../../lib/harness/dsh/event-facts.js';
import { phaseOf as handoffPhaseOf } from '../../lib/auto-handoff/phase.js';
import { BUCKET_SCORE_INNER_INTERVAL_CALLS } from '../../lib/auto-handoff/calibration.js';
import { handoffViewOfSession } from './dsh-handoff-view.js';
import {
  fromCheckout, INNER_ATTEMPT_RECORD_TYPE, INNER_CALL_RECORD_TYPE, INNER_END_RECORD_TYPE, mountShippedLoop, pinCRatio, REPLY_PADDING, SEAL_STEPS, SEAL_TURNS, SEAL_WAIT_TURNS, slotNotes, turnOf, untilLive,
} from './dsh-shipped-loop.js';

const [scenario] = process.argv.slice(2);
const ROOT = realpathSync(process.env.TMPDIR);
const ROUTE = { provider: 'mock', model: 'inject-model' };
const REPO = fileURLToPath(new URL('../..', import.meta.url));
const CARRIER_KIND = 'session-watcher-inner-seal';
// The entry's source kind and the plugin record of a wallet reminder, as literals the scenarios hold independently of the host.
const ENTRY_KIND = 'session-watcher-auto-handoff';
const WALLET_RECORD = 'plugin:session-watcher/wallet-alert';

const textsIn = message => (message.content ?? []).filter(block => block.type === 'text').map(block => block.text).join('\n');
const requestsOf = (adapter, kind) => adapter.requests.filter(request => request.kind === kind);
const isEntry = message => message?.source?.kind === ENTRY_KIND;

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

const typed = (session, type) => session.snapshotEvents().filter(event => event.type === type);
const entriesOf = session => typed(session, 'user/message').filter(event => isEntry(event.data));
const verdictsOf = session => typed(session, INNER_CALL_RECORD_TYPE).filter(event => event.data.gateVerdict !== undefined);
const summaryAttempts = session => typed(session, INNER_ATTEMPT_RECORD_TYPE).filter(event => event.data.request.options.purpose === 'inner-compaction');
const carriersOf = session => session.snapshotEvents().filter(event => event.type === 'user/message' && event.data.source?.kind === CARRIER_KIND);
// The phase of the session's handoff as the log and the surface hold it now.
const phaseOf = session => handoffPhaseOf(handoffViewOfSession(session)).phase;
const kindsFrom = (adapter, session, from) => adapter.requests.slice(from).filter(request => request.sessionId === session.id).map(request => request.kind);

// The turn is cancelled as the committed record `match` says it is: the commit stands and the host ends the turn aborted. Answers the call that takes the hook off.
const cancelOn = (agent, match) => {
  const commit = agent.session.commit;
  agent.session.commit = function cancelling(event, entry) {
    const committed = commit.call(this, event, entry);
    if (match(event)) agent.cancel({ kind: 'user' });
    return committed;
  };
  return () => { delete agent.session.commit; };
};
// How the turn that began at the log's seq `at` ended: its `turn/end` reason's kind.
const endedAs = (agent, at) => agent.session.snapshotEvents().slice(at).findLast(event => event.type === 'turn/end').data.reason.kind;
const abortedAt = (agent, at) => endedAs(agent, at) === 'aborted';
const isVerdict = event => event.type === INNER_CALL_RECORD_TYPE && event.data.gateVerdict !== undefined;
const isSummarizedEnd = event => event.type === INNER_END_RECORD_TYPE && event.data.outcome === 'summarized';
const gatesOf = (adapter, session) => requestsOf(adapter, 'gate').filter(request => request.sessionId === session.id).length;
const checkpointsOf = session => typed(session, 'user/message').filter(event => event.data.source?.kind === 'compact-checkpoint');
const PREPARE_ARGUMENTS = JSON.stringify({ summary: 'The summary of the work so far.', next_task: 'Go on with the work.' });

// The rig of every scenario: the real loop with the tool runtime, the gate answering `behave()` and the main replies answering `script` where it holds a reply for the request and the plain reply otherwise.
async function rigOf({ settings = { autoHandoff: true }, ...options } = {}) {
  const state = { behave: () => 'DO NOT HANDOFF', script: null };
  const rig = await mountShippedLoop({
    tools: true, persistence: true, padding: REPLY_PADDING, settings,
    reply: (n, replyOptions) => state.script?.(n, replyOptions) ?? plainReply(n, replyOptions),
    summary,
    gate: gateOptions => state.behave(gateOptions),
    ...options,
  });
  const { appendPluginRecord } = await fromCheckout('packages/core/session-store/lib/index.js');
  const plant = session => appendPluginRecord(session, WALLET_RECORD, { v: 1, epoch: 0, lap: 1, lamp: 'green', L: 1, bDefault: 1, u: 1, br: 1 });
  // A session, in the inner mode or not, that has taken `turns` plain turns with a reminder pending since its second.
  const session = async (label, { inner, turns = inner ? SEAL_TURNS : 2 }) => {
    const agent = await rig.harness.create(`inject-${label}-${Date.now().toString(16)}`, ROUTE, { cwd: process.env.TMPDIR });
    await untilLive(rig.call, agent.session.id);
    if (inner) assert.deepEqual(await rig.call('inner-mode/select', { sessionId: agent.session.id, enabled: true }), { ok: true, value: {} });
    let alertSeq = null;
    for (let turn = 1; turn <= turns; turn += 1) {
      await turnOf(agent, rig.llm, `ask ${turn}`);
      if (turn === 2) alertSeq = plant(agent.session);
    }
    return { agent, alertSeq };
  };
  return { ...rig, state, session, plant };
}

const SCENARIOS = {
  // A handoff the user began by hand pauses from its skeleton call outside the inner mode with the switch on: a reminder that arrives after the skeleton is asked nothing, nor one after the ready preparation, and that ready handoff is no auto handoff's to continue.
  async 'pause-manual'() {
    const rig = await rigOf();
    const { adapter, state, llm } = rig;
    state.behave = () => 'DO HANDOFF';
    const { agent } = await rig.session('manual', { inner: false, turns: 1 });
    const from = adapter.requests.length;
    await turnOf(agent, llm, 'tool:get_turn_skeleton {}');
    const skeleton = typed(agent.session, 'tool/result').map(event => event.data.message).find(message => message.toolCallId.startsWith('call-'));
    assert.equal(skeleton.isError, false, `the skeleton call succeeded: ${textsIn(skeleton)}`);
    assert.equal(phaseOf(agent.session), 'paused');
    rig.plant(agent.session);
    await turnOf(agent, llm, 'a message after the skeleton');
    assert.equal(gatesOf(adapter, agent.session), 0, 'no gate after the skeleton');
    await turnOf(agent, llm, `tool:prepare_handoff ${PREPARE_ARGUMENTS}`);
    const prepared = typed(agent.session, 'tool/result').map(event => event.data.message).findLast(message => message.toolCallId.startsWith('call-'));
    assert.equal(JSON.parse(textsIn(prepared)).status, 'ready', textsIn(prepared));
    assert.equal(phaseOf(agent.session), 'ready');
    rig.plant(agent.session);
    await turnOf(agent, llm, 'a message after the preparation');
    assert.equal(gatesOf(adapter, agent.session), 0, 'no gate after the preparation');
    assert.equal(entriesOf(agent.session).length, 0, 'no entry');
    assert.equal(checkpointsOf(agent.session).length, 0, 'the manual ready handoff is not continued');
    assert.deepEqual(kindsFrom(adapter, agent.session, from), Array(6).fill('main'));
    console.log(JSON.stringify({ kinds: kindsFrom(adapter, agent.session, from) }));
    await rig.ctx.fiber.dispose();
  },

  // A skeleton call that fails is no pause: under the inner mode nothing is summarized for it and the reminder that arrives after it is asked about at the step whose quote triggers.
  async 'pause-skeleton-failed'() {
    const rig = await rigOf();
    const { adapter, state, llm } = rig;
    const { agent } = await rig.session('failed', { inner: true, turns: 1 });
    await turnOf(agent, llm, 'tool:get_turn_skeleton not json');
    const failed = typed(agent.session, 'tool/result').map(event => event.data.message).find(message => message.toolCallId.startsWith('call-'));
    assert.equal(failed.isError, true, `the skeleton call failed: ${textsIn(failed)}`);
    assert.equal(phaseOf(agent.session), 'none');
    rig.plant(agent.session);
    for (let turn = 0; turn < SEAL_WAIT_TURNS && gatesOf(adapter, agent.session) === 0; turn += 1) await turnOf(agent, llm, `ask ${turn}`);
    assert.equal(gatesOf(adapter, agent.session), 1, 'the reminder goes to the gate');
    assert.equal(typed(agent.session, INNER_END_RECORD_TYPE).filter(isSummarizedEnd).length, 0, 'no summary of a pause');
    assert.equal(carriersOf(agent.session).length, 1, 'the CONTINUE leaves the quote\'s seal');
    console.log(JSON.stringify({ summaries: summaryAttempts(agent.session).length }));
    await rig.ctx.fiber.dispose();
  },

  // Under the inner mode the HANDOFF step seals nothing and asks no summary, its entry entering with it; the skeleton call the entry asks for pauses, and the pre-step behind it takes the pause's one summary and no other.
  async 'pause-inner-handoff'() {
    const rig = await rigOf();
    const { adapter, state, llm } = rig;
    state.behave = () => 'DO HANDOFF';
    const { agent } = await rig.session('inner', { inner: true });
    const seen = [];
    state.script = (n, options) => {
      const last = options.messages.at(-1);
      if (isEntry(last)) {
        seen.push(['entry', phaseOf(agent.session)]);
        return { toolCalls: [{ id: 'skeleton-call', name: 'get_turn_skeleton', arguments: '{}' }] };
      }
      if (last?.role === 'tool' && last.toolCallId === 'skeleton-call') {
        seen.push(['skeleton', phaseOf(agent.session)]);
        return 'the skeleton is pulled';
      }
      return undefined;
    };
    const from = adapter.requests.length;
    await turnOf(agent, llm, 'the step whose quote hands off');
    assert.deepEqual(seen, [['entry', 'entered'], ['skeleton', 'paused']]);
    assert.deepEqual(kindsFrom(adapter, agent.session, from), ['gate', 'main', 'summary', 'main'], 'the gate and the entry\'s step, then the pause\'s summary');
    const entryStep = requestsOf(adapter, 'main').filter(request => request.sessionId === agent.session.id).at(-2);
    assert.deepEqual(entryStep.messages.slice(-2).map(message => [message.source?.kind, isEntry(message)]), [['user', false], [ENTRY_KIND, true]], 'the entry enters with the HANDOFF step');
    const [attempt] = summaryAttempts(agent.session);
    assert.equal(attempt.data.quote, undefined, 'the pause\'s summary is no quote\'s');
    assert.equal(carriersOf(agent.session).length, 0, 'nothing is sealed');
    state.script = null;
    const next = adapter.requests.length;
    await turnOf(agent, llm, 'one more message');
    await turnOf(agent, llm, 'and another');
    assert.deepEqual(kindsFrom(adapter, agent.session, next), ['main', 'main'], 'the pause asks nothing more');
    assert.equal(typed(agent.session, INNER_END_RECORD_TYPE).filter(isSummarizedEnd).length, 1, 'the one summary');
    console.log(JSON.stringify({ kinds: kindsFrom(adapter, agent.session, from) }));
    await rig.ctx.fiber.dispose();
  },

  // A model that goes on without the skeleton leaves the entry to the seals: the next quote seals as it would, the entry goes off the surface with the range, the handoff is over and a newer reminder is asked again.
  async 'pause-entry-sealed'() {
    const rig = await rigOf();
    const { adapter, state, llm } = rig;
    state.behave = () => 'DO HANDOFF';
    const { agent } = await rig.session('sealed', { inner: true });
    const from = adapter.requests.length;
    await turnOf(agent, llm, 'the step whose quote hands off');
    assert.deepEqual(kindsFrom(adapter, agent.session, from), ['gate', 'main']);
    const [entry] = entriesOf(agent.session);
    assert.equal(phaseOf(agent.session), 'entered');
    const next = adapter.requests.length;
    await turnOf(agent, llm, 'the step that pulls no skeleton');
    assert.deepEqual(kindsFrom(adapter, agent.session, next), ['summary', 'main'], 'the quote seals with no gate');
    assert.equal(carriersOf(agent.session).length, 1);
    assert.equal(agent.session.surface.nodes.includes(entry.seq), false, 'the seal took the entry');
    assert.equal(phaseOf(agent.session), 'none');
    state.behave = () => 'DO NOT HANDOFF';
    rig.plant(agent.session);
    for (let turn = 0; turn < SEAL_WAIT_TURNS && gatesOf(adapter, agent.session) === 1; turn += 1) await turnOf(agent, llm, `ask ${turn}`);
    assert.equal(gatesOf(adapter, agent.session), 2, 'the newer reminder is asked about');
    assert.equal(entriesOf(agent.session).length, 1, 'the entry is not added again');
    console.log(JSON.stringify({ first: kindsFrom(adapter, agent.session, from).slice(0, 2) }));
    await rig.ctx.fiber.dispose();
  },

  // The phase is the saved log's: a session read cold from its JSONL log holds the phase it held live, judged, entered, paused or ready, and its next step acts on it, a judged handoff adding its entry and none asking the gate about a newer reminder.
  async 'pause-cold'() {
    let rig = await rigOf();
    const sessions = [];
    rig.state.behave = () => 'DO HANDOFF';
    {
      const { agent } = await rig.session('judged', { inner: false });
      const restore = cancelOn(agent, isVerdict);
      await turnOf(agent, rig.llm, 'the step whose verdict is cancelled');
      restore();
      sessions.push({ agent, phase: 'judged' });
    }
    {
      const { agent } = await rig.session('entered', { inner: false });
      await turnOf(agent, rig.llm, 'the step the gate hands off');
      sessions.push({ agent, phase: 'entered' });
    }
    {
      const { agent } = await rig.session('paused', { inner: false, turns: 1 });
      await turnOf(agent, rig.llm, 'tool:get_turn_skeleton {}');
      sessions.push({ agent, phase: 'paused' });
    }
    {
      const { agent } = await rig.session('ready', { inner: false, turns: 1 });
      await turnOf(agent, rig.llm, 'tool:get_turn_skeleton {}');
      await turnOf(agent, rig.llm, `tool:prepare_handoff ${PREPARE_ARGUMENTS}`);
      sessions.push({ agent, phase: 'ready' });
    }
    const live = [];
    for (const { agent, phase } of sessions) {
      assert.equal(phaseOf(agent.session), phase, `live: ${phase}`);
      live.push({ id: agent.session.id, phase, pauseSeq: handoffPhaseOf(handoffViewOfSession(agent.session)).pauseSeq });
      await rig.ctx.sessions.flush(agent.session);
    }
    await rig.ctx.fiber.dispose();

    rig = await rigOf();
    rig.state.behave = () => { throw new Error('the gate asks nothing while a handoff is under way'); };
    const evidence = {};
    for (const { id, phase, pauseSeq } of live) {
      const resumed = (await rig.ctx.agents.resume({ resumeSessionId: id, agentOptions: ROUTE })).agent;
      await untilLive(rig.call, id);
      const cold = handoffPhaseOf(handoffViewOfSession(resumed.session));
      assert.deepEqual(cold, { phase, pauseSeq }, `cold: ${phase}`);
      rig.plant(resumed.session);
      const from = rig.adapter.requests.length;
      await turnOf(resumed, rig.llm, 'the first message after the restart');
      assert.deepEqual(kindsFrom(rig.adapter, resumed.session, from), ['main'], `${phase}: no gate`);
      assert.equal(entriesOf(resumed.session).length, phase === 'judged' || phase === 'entered' ? 1 : 0, `${phase}: the entry`);
      assert.equal(checkpointsOf(resumed.session).length, 0, `${phase}: nothing continued`);
      evidence[phase] = cold;
    }
    console.log(JSON.stringify(evidence));
    await rig.ctx.fiber.dispose();
  },

  // A host with no working directory service cannot continue a handoff, so the automatic handoff is off for it whatever the switch says: a log that holds a judged HANDOFF no step has admitted, read cold by such a host, gets no entry at its next step, where a host with the service adds it (`pause-cold`).
  async 'pause-cold-no-directory'() {
    let rig = await rigOf();
    rig.state.behave = () => 'DO HANDOFF';
    const { agent } = await rig.session('judged-no-directory', { inner: false });
    const restore = cancelOn(agent, isVerdict);
    await turnOf(agent, rig.llm, 'the step whose verdict is cancelled');
    restore();
    assert.equal(phaseOf(agent.session), 'judged');
    assert.equal(entriesOf(agent.session).length, 0, 'the cancelled step admitted no entry');
    const { id } = agent.session;
    await rig.ctx.sessions.flush(agent.session);
    await rig.ctx.fiber.dispose();

    rig = await rigOf({ workingDirectory: false });
    assert.equal(rig.ctx.get('workingDirectory'), undefined, 'the composition mounts no working directory service');
    rig.state.behave = () => { throw new Error('the gate asks nothing where the automatic handoff is off'); };
    const resumed = (await rig.ctx.agents.resume({ resumeSessionId: id, agentOptions: ROUTE })).agent;
    await untilLive(rig.call, id);
    assert.equal(phaseOf(resumed.session), 'judged', 'the log holds the judged handoff');
    const from = rig.adapter.requests.length;
    await turnOf(resumed, rig.llm, 'the first message after the restart');
    assert.deepEqual(kindsFrom(rig.adapter, resumed.session, from), ['main'], 'no gate');
    assert.equal(entriesOf(resumed.session).length, 0, 'no entry');
    console.log(JSON.stringify({ kinds: kindsFrom(rig.adapter, resumed.session, from) }));
    await rig.ctx.fiber.dispose();
  },

  // A HANDOFF the gate decides leaves the entry in the same step's request after the user's own message: under the inner mode at the step whose quote triggered the gate, with nothing summarized or sealed, and without it for a session that is not in the mode, whose gate asks after the downstream listeners.
  async 'inject-same-step'() {
    const rig = await rigOf();
    const { adapter, state, llm } = rig;
    const evidence = {};
    state.behave = () => 'DO HANDOFF';

    // Under the inner mode.
    {
      const { agent, alertSeq } = await rig.session('inner', { inner: true });
      const from = adapter.requests.length;
      await turnOf(agent, llm, 'the step whose quote hands off');
      assert.deepEqual(kindsFrom(adapter, agent.session, from), ['gate', 'main'], 'no summary and no seal under the HANDOFF');
      const [entry] = entriesOf(agent.session);
      assert.equal(entriesOf(agent.session).length, 1, 'one entry');
      const [verdict] = verdictsOf(agent.session);
      assert.deepEqual(verdict.data.gateVerdict, { alertSeq, decision: 'HANDOFF' });
      const user = typed(agent.session, 'user/message').find(event => textsIn(event.data) === 'the step whose quote hands off');
      assert.ok(verdict.seq < user.seq && user.seq < entry.seq, `the verdict and the user's message come before the entry: ${[verdict.seq, user.seq, entry.seq]}`);
      assert.equal(typed(agent.session, INNER_END_RECORD_TYPE).length, 0, 'no summarized end');
      const [main] = requestsOf(adapter, 'main').slice(-1);
      assert.deepEqual(main.messages.slice(-2).map(message => [message.source?.kind, isEntry(message)]), [['user', false], [ENTRY_KIND, true]], 'the request ends with the user\'s message and the entry');
      assert.ok(agent.session.surface.nodes.includes(entry.seq), 'the entry is on the surface');
      assert.equal(agent.session.snapshotEvents().filter(event => event.data?.source?.kind === 'session-watcher-inner-seal').length, 0, 'nothing is sealed');
      evidence.inner = { kinds: kindsFrom(adapter, agent.session, from), entry: entry.seq };
    }

    // Not in the mode: no summary, and the entry stands in the request of the step the gate asked at.
    {
      const { agent, alertSeq } = await rig.session('plain', { inner: false });
      const from = adapter.requests.length;
      await turnOf(agent, llm, 'the step the gate hands off');
      assert.deepEqual(kindsFrom(adapter, agent.session, from), ['gate', 'main'], 'no summary outside the mode');
      assert.equal(entriesOf(agent.session).length, 1);
      assert.deepEqual(verdictsOf(agent.session).map(event => event.data.gateVerdict), [{ alertSeq, decision: 'HANDOFF' }]);
      assert.equal(typed(agent.session, INNER_END_RECORD_TYPE).length, 0, 'no summarized end');
      const main = requestsOf(adapter, 'main').at(-1);
      assert.equal(main.messages.filter(isEntry).length, 1);
      assert.ok(isEntry(main.messages.at(-1)) && textsIn(main.messages.at(-2)) === 'the step the gate hands off', 'after the user\'s own message');
      evidence.plain = kindsFrom(adapter, agent.session, from);
    }
    console.log(JSON.stringify(evidence));
    await rig.ctx.fiber.dispose();
  },

  // A HANDOFF the log holds whose step did not enter goes on at the next step under the mode with no second gate: the entry alone, with no summary and no quote.
  async 'inject-resume-inner'() {
    const rig = await rigOf();
    const { adapter, state, llm } = rig;
    state.behave = () => 'DO HANDOFF';
    const evidence = {};
    // The verdict is written and the turn cancelled before the summary starts.
    {
      const { agent, alertSeq } = await rig.session('owed', { inner: true });
      const restore = cancelOn(agent, event => event.type === INNER_CALL_RECORD_TYPE && event.data.gateVerdict !== undefined);
      const at = agent.session.seq;
      await turnOf(agent, llm, 'the step whose verdict is cancelled');
      restore();
      assert.ok(abortedAt(agent, at));
      assert.equal(summaryAttempts(agent.session).length, 0);
      assert.equal(entriesOf(agent.session).length, 0, 'the cancelled step injected nothing');
      state.behave = () => { throw new Error('the gate asks no more of a verdict it holds'); };
      const from = adapter.requests.length;
      await turnOf(agent, llm, 'the message after');
      assert.deepEqual(kindsFrom(adapter, agent.session, from), ['main'], 'the entry alone: no gate, no summary and no seal');
      assert.equal(summaryAttempts(agent.session).length, 0);
      const [verdict] = verdictsOf(agent.session);
      assert.deepEqual(verdict.data.gateVerdict, { alertSeq, decision: 'HANDOFF' });
      assert.equal(entriesOf(agent.session).length, 1);
      assert.equal(requestsOf(adapter, 'main').at(-1).messages.filter(isEntry).length, 1);
      assert.equal(agent.session.snapshotEvents().filter(event => event.data?.source?.kind === 'session-watcher-inner-seal').length, 0);
      assert.equal(requestsOf(adapter, 'gate').filter(request => request.sessionId === agent.session.id).length, 1, 'the one gate request of the verdict');
      evidence.owed = kindsFrom(adapter, agent.session, from);
      state.behave = () => 'DO HANDOFF';
    }

    console.log(JSON.stringify(evidence));
    await rig.ctx.fiber.dispose();
  },

  // Outside the mode a HANDOFF whose step did not enter has its entry added alone at the next step, and an entry on the surface neither repeats nor leaves a newer reminder to the gate.
  async 'inject-resume-plain'() {
    const rig = await rigOf();
    const { adapter, state, llm } = rig;
    state.behave = () => 'DO HANDOFF';
    const { agent, alertSeq } = await rig.session('plain', { inner: false });
    const commit = agent.session.commit;
    agent.session.commit = function cancelling(event, entry) {
      const committed = commit.call(this, event, entry);
      if (event.type === INNER_CALL_RECORD_TYPE && event.data.gateVerdict !== undefined) agent.cancel({ kind: 'user' });
      return committed;
    };
    const at = agent.session.seq;
    await turnOf(agent, llm, 'the step whose verdict is cancelled');
    delete agent.session.commit;
    assert.equal(agent.session.snapshotEvents().slice(at).findLast(event => event.type === 'turn/end').data.reason.kind, 'aborted');
    assert.equal(entriesOf(agent.session).length, 0);
    state.behave = () => { throw new Error('the gate asks no more of a verdict it holds'); };
    const from = adapter.requests.length;
    await turnOf(agent, llm, 'the message after');
    assert.deepEqual(kindsFrom(adapter, agent.session, from), ['main'], 'no gate: the verdict stands and the entry is added');
    assert.equal(entriesOf(agent.session).length, 1);
    assert.equal(requestsOf(adapter, 'main').at(-1).messages.filter(isEntry).length, 1);
    assert.deepEqual(verdictsOf(agent.session).map(event => event.data.gateVerdict), [{ alertSeq, decision: 'HANDOFF' }]);

    // The entry is on the surface: a newer reminder starts no gate, and the entry is not added again.
    rig.plant(agent.session);
    const next = adapter.requests.length;
    await turnOf(agent, llm, 'a turn with a newer reminder pending');
    await turnOf(agent, llm, 'and another');
    assert.deepEqual(kindsFrom(adapter, agent.session, next), ['main', 'main'], 'no gate for the newer reminder while the handoff stands');
    assert.equal(entriesOf(agent.session).length, 1, 'the entry is not added again');
    assert.equal(verdictsOf(agent.session).length, 1);
    console.log(JSON.stringify({ entries: entriesOf(agent.session).map(event => event.seq) }));
    await rig.ctx.fiber.dispose();
  },

  // The skeleton an auto handoff pulls is the conversation before the entry, the turn the entry came into the middle of included (its rows inside the last note slot), and a submission in a later host turn is validated against the same bound; a capture with no entry on the surface ends at the call that pulls the skeleton, the work of the turn that asks inside its last block.
  async 'inject-capture'() {
    const rig = await rigOf();
    const { adapter, state, llm } = rig;
    state.behave = () => 'DO HANDOFF';
    const evidence = {};
    writeFileSync(join(ROOT, 'a.txt'), 'line one\nline two\n');
    const readArguments = JSON.stringify({ file_path: join(ROOT, 'a.txt') });
    const lastTool = options => (options.messages.at(-1)?.role === 'tool' ? options.messages.at(-1) : undefined);
    const resultOf = message => JSON.parse(textsIn(message));
    const headsOf = text => [...text.matchAll(/^T\s+(\d+) \| U/gm)].map(match => Number(match[1]));
    const slotsOf = text => [...text.matchAll(/^## NOTE\[(\d+)\]/gm)].map(match => Number(match[1]));

    const { agent } = await rig.session('capture', { inner: false, turns: 1 });
    let target = null;
    let planted = false;
    let skeleton = null;
    let submit = false;
    state.script = (n, options) => {
      const last = options.messages.at(-1);
      if (isEntry(last)) return { toolCalls: [{ id: 'skeleton-call', name: 'get_turn_skeleton', arguments: '{}' }] };
      const tool = lastTool(options);
      if (tool?.toolCallId === 'skeleton-call') {
        skeleton = resultOf(tool);
        return { toolCalls: [{ id: 'read-notes-call', name: 'read', arguments: JSON.stringify({ file_path: skeleton.notes_path }) }] };
      }
      if (tool?.toolCallId === 'read-notes-call') {
        const slots = slotsOf(readFileSync(skeleton.notes_path, 'utf8'));
        const notes = slots.map(slot => `## NOTE[${slot}]\nnote of turn ${slot}\n`).join('\n');
        return { toolCalls: [{ id: 'write-call', name: 'write', arguments: JSON.stringify({ file_path: skeleton.notes_path, content: notes }) }] };
      }
      if (tool?.toolCallId === 'write-call') return 'the notes are written';
      if (tool?.toolCallId === 'submit-call') return 'the notes are submitted';
      if (submit && last?.source?.kind === 'user') return { toolCalls: [{ id: 'submit-call', name: 'submit_turn_notes', arguments: JSON.stringify({ snapshot_id: skeleton.snapshot_id }) }] };
      // The reminder rises while the turn works: the next step of the turn is the first the gate may ask at, in the middle of the turn.
      if (/^tool:read/.test(textsIn(options.messages.findLast(message => message.source?.kind === 'user') ?? {})) && !planted) {
        planted = true;
        rig.plant(target);
      }
      return undefined;
    };
    target = agent.session;
    const from = adapter.requests.length;
    await turnOf(agent, llm, `tool:read ${readArguments}`);
    assert.deepEqual(kindsFrom(adapter, agent.session, from), ['main', 'gate', 'main', 'score', 'main', 'main', 'main'], 'the read and the gate, then the entry\'s step pulls the skeleton, the pause\'s calibration comes before the step that reads the notes file, which writes it');
    const [entry] = entriesOf(agent.session);
    const working = typed(agent.session, 'user/message').find(event => textsIn(event.data).startsWith('tool:read'));
    assert.ok(skeleton !== null, 'the skeleton was pulled');
    const skeletonText = readFileSync(skeleton.skeleton_path, 'utf8');
    const heads = headsOf(skeletonText);
    assert.equal(heads.at(-1), working.seq, 'the turn the entry came into is the last user row');
    const covering = skeletonText.split('\n\n').find(block => block.includes(`T ${String(working.seq).padStart(4)} | U`));
    assert.match(covering ?? '', / · \d+ tools: a\.txt/, 'the note slot that covers the turn holds its read, which the turn that asks would not');
    assert.ok(entry.seq > working.seq && heads.every(head => head < entry.seq));

    // Another host turn goes on with the handoff: the submission is checked against the bound the entry holds, and the message of the new turn is no part of it.
    submit = true;
    await turnOf(agent, llm, 'go on');
    const submitted = typed(agent.session, 'tool/result').map(event => event.data.message).find(message => message.toolCallId === 'submit-call');
    const written = typed(agent.session, 'tool/result').map(event => event.data.message).find(message => message.toolCallId === 'write-call');
    assert.equal(resultOf(submitted).committed, true, `${textsIn(submitted)} after a write that answered ${textsIn(written)}`);
    evidence.auto = { heads, entry: entry.seq };

    // The same tools with no entry on the surface take the capture of the manual handoff: it ends at the row of the call that pulls the skeleton, so the work the asking turn did before the call is inside the last block, the asking message with it, and the call's row and the rows after it are not.
    state.script = null;
    const manual = await rig.session('manual', { inner: false, turns: 1 });
    state.script = (n, options) => {
      const last = options.messages.at(-1);
      if (last?.role === 'user' && textsIn(last) === 'read, then pull the skeleton') return { toolCalls: [{ id: 'manual-read', name: 'read', arguments: readArguments }] };
      const tool = lastTool(options);
      if (tool?.toolCallId === 'manual-read') return { toolCalls: [{ id: 'manual-skeleton', name: 'get_turn_skeleton', arguments: '{}' }] };
      if (tool?.toolCallId === 'manual-skeleton') return 'the skeleton is pulled';
      return undefined;
    };
    await turnOf(manual.agent, llm, 'read, then pull the skeleton');
    const asked = typed(manual.agent.session, 'user/message').find(event => textsIn(event.data) === 'read, then pull the skeleton');
    const pulling = typed(manual.agent.session, 'assistant/message').find(event => event.data.message.content.some(block => block.type === 'tool-call' && block.id === 'manual-skeleton'));
    const result = typed(manual.agent.session, 'tool/result').map(event => event.data.message).find(message => message.toolCallId === 'manual-skeleton');
    assert.ok(asked !== undefined && pulling !== undefined && pulling.seq > asked.seq, 'the asking message comes before the call that pulls');
    const manualText = readFileSync(resultOf(result).skeleton_path, 'utf8');
    const rowsOf = text => [...text.matchAll(/^\s*T\s+(\d+) \|/gm)].map(match => Number(match[1]));
    const blocks = manualText.split('\n\n').slice(1);
    assert.match(blocks.at(-1), new RegExp(`T ${String(asked.seq).padStart(4)} \\| U`), 'the message that asks is a row of the last block');
    assert.match(blocks.at(-1), / · \d+ tools: a\.txt/, 'the read the turn did before the call is in the last block');
    assert.ok(rowsOf(manualText).every(row => row < pulling.seq), 'the row of the call that pulls and the rows after it are in no block');
    const manualHeads = headsOf(manualText);
    evidence.manual = manualHeads;
    console.log(JSON.stringify(evidence));
    await rig.ctx.fiber.dispose();
  },

  // The switch is read again once the gate's verdict is back: turned off while the gate's request is out, the quote's seal is made as it was and the written verdict stands with no entry while the switch stays off, and on again the next step adds the entry alone.
  async 'inject-switch-windows'() {
    const rig = await rigOf();
    const { adapter, state, llm } = rig;
    const evidence = {};

    {
      const { agent, alertSeq } = await rig.session('gate-wait', { inner: true });
      state.behave = async () => {
        await rig.save({ autoHandoff: false });
        return 'DO HANDOFF';
      };
      const from = adapter.requests.length;
      await turnOf(agent, llm, 'the step whose gate waits');
      assert.deepEqual(kindsFrom(adapter, agent.session, from), ['gate', 'summary', 'main']);
      assert.deepEqual(verdictsOf(agent.session).map(event => event.data.gateVerdict), [{ alertSeq, decision: 'HANDOFF' }], 'the valid verdict was written');
      assert.equal(carriersOf(agent.session).length, 1, 'the quote\'s seal is made as it was');
      assert.equal(typed(agent.session, INNER_END_RECORD_TYPE).length, 0, 'no summarized end');
      assert.equal(entriesOf(agent.session).length, 0, 'no entry');
      // On again, the verdict the seal did not take still stands: the next step adds the entry, with no second gate and no summary.
      await rig.save({ autoHandoff: true });
      state.behave = () => { throw new Error('the gate asks no more of a verdict it holds'); };
      const next = adapter.requests.length;
      await turnOf(agent, llm, 'the next message');
      assert.deepEqual(kindsFrom(adapter, agent.session, next), ['main'], 'the step with the entry');
      assert.equal(entriesOf(agent.session).length, 1, 'the seal of the verdict\'s own step ends no handoff');
      assert.equal(carriersOf(agent.session).length, 1, 'the seal is the only one');
      assert.equal(requestsOf(adapter, 'gate').filter(request => request.sessionId === agent.session.id).length, 1, 'the one gate request of the verdict');
      evidence.gateWait = kindsFrom(adapter, agent.session, from);
    }

    console.log(JSON.stringify(evidence));
    await rig.ctx.fiber.dispose();
  },

  // A downstream stock compaction that writes a new epoch after the verdict leaves no entry: the handoff of the epoch that ended is not picked up, in the step or after it.
  async 'inject-new-epoch'() {
    const CONTEXT_WINDOW = 16_000;
    const THRESHOLD = 8_000;
    const big = Array.from({ length: 8_000 }, (_, index) => `word${index % 97}`).join(' ');
    writeFileSync(join(ROOT, 'a.txt'), 'line one\n');
    // The text ahead of the first step's tool call is the words that stand in the range the quote prices, and the stock compaction behind the seal finds the context over its threshold.
    const rig = await rigOf({
      padding: n => (n === SEAL_STEPS ? big : undefined), contextWindow: CONTEXT_WINDOW, usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 },
      stock: { compaction: { thresholdRatio: THRESHOLD / CONTEXT_WINDOW, headroomTokens: 0, maxTokens: 1_000, retainTokens: 500 } },
    });
    const { adapter, state, llm } = rig;
    pinCRatio([ROUTE.model], 10);
    state.behave = () => 'DO HANDOFF';
    const { agent, alertSeq } = await rig.session('epoch', { inner: true, turns: SEAL_STEPS - 1 });
    assert.deepEqual(typed(agent.session, 'compaction/start'), [], 'no stock compaction before the step');
    const from = adapter.requests.length;
    await turnOf(agent, llm, `tool:read ${JSON.stringify({ file_path: join(ROOT, 'a.txt') })}`);
    const kinds = kindsFrom(adapter, agent.session, from);
    assert.deepEqual(kinds.slice(0, 2), ['main', 'gate'], kinds.join());
    assert.equal(kinds.includes('summary'), false, 'the HANDOFF takes no summary');
    assert.deepEqual(verdictsOf(agent.session).map(event => event.data.gateVerdict), [{ alertSeq, decision: 'HANDOFF' }]);
    assert.deepEqual(typed(agent.session, INNER_END_RECORD_TYPE), [], 'nothing is summarized');
    const epochs = [...eventFactsOf(agent.session.snapshotEvents())].filter(([, fact]) => fact.epoch);
    assert.equal(epochs.length, 1, 'the stock compaction wrote a new epoch');
    assert.equal(entriesOf(agent.session).length, 0, 'and no entry stands in front of the new epoch');
    assert.ok(requestsOf(adapter, 'main').at(-1).messages.every(message => !isEntry(message)));
    const next = adapter.requests.length;
    await turnOf(agent, llm, 'the next message');
    await turnOf(agent, llm, 'and another');
    assert.equal(entriesOf(agent.session).length, 0, 'the handoff of the epoch that ended is not picked up');
    assert.equal(kindsFrom(adapter, agent.session, next).includes('gate'), false);
    console.log(JSON.stringify({ kinds, next: kindsFrom(adapter, agent.session, next) }));
    await rig.ctx.fiber.dispose();
  },

  // The built entry runs in the temp directory and the model reads the resources the entry's directory names with its own tool: the package's directory, from the outgoing request, holds both formats the two flows share; the entry adds no skill and no command.
  async 'inject-resources'() {
    const rig = await rigOf({ skills: true, commands: true });
    const { adapter, state, llm } = rig;
    state.behave = () => 'DO HANDOFF';
    const { agent } = await rig.session('resources', { inner: false });
    let directory = null;
    state.script = (n, options) => {
      const last = options.messages.at(-1);
      if (isEntry(last)) {
        directory = /^Base directory for this handoff: (.+)$/m.exec(textsIn(last))[1];
        return { toolCalls: [{ id: 'notes-call', name: 'read', arguments: JSON.stringify({ file_path: join(directory, 'NOTES.md') }) }] };
      }
      if (last?.role === 'tool' && last.toolCallId === 'notes-call') return { toolCalls: [{ id: 'summary-call', name: 'read', arguments: JSON.stringify({ file_path: join(directory, 'SUMMARY.md') }) }] };
      if (last?.role === 'tool' && last.toolCallId === 'summary-call') return 'both formats are read';
      return undefined;
    };
    await turnOf(agent, llm, 'the step the gate hands off');
    assert.notEqual(directory, null);
    assert.equal(realpathSync(directory), realpathSync(join(REPO, 'dsh', 'dist', 'skills', 'sw-handoff')), 'the package\'s own directory');
    assert.ok(!directory.startsWith(ROOT), 'and not the session\'s working directory');
    assert.equal(realpathSync(agent.session.header.cwd), ROOT);
    const resultOf = id => typed(agent.session, 'tool/result').map(event => event.data.message).find(message => message.toolCallId === id);
    for (const [id, file] of [['notes-call', 'NOTES.md'], ['summary-call', 'SUMMARY.md']]) {
      const text = textsIn(resultOf(id));
      assert.equal(resultOf(id).isError, false, text);
      const first = readFileSync(join(directory, file), 'utf8').split('\n')[0];
      assert.ok(text.includes(`1: ${first}`), `${file} is read through the real tool: ${text.slice(0, 120)}`);
    }
    const skills = (await rig.ctx.skills.list({ cwd: ROOT, scope: agent })).map(skill => skill.name).sort();
    const commands = rig.ctx.commands.list(agent).map(command => command.name).sort();
    assert.deepEqual(skills.filter(name => name.startsWith('sw-')), ['sw-explain', 'sw-handoff']);
    assert.deepEqual(commands.filter(name => /sw-/.test(name)), ['sw-continue', 'sw-load']);
    console.log(JSON.stringify({ directory, skills, commands }));
    await rig.ctx.fiber.dispose();
  },
  // Under the inner mode the calibration comes at the step its clock is due and at the step behind the skeleton, one request at each: the plain turns of the mode seal every few steps, and a host process that starts over mid-session counts its clock from the calls it finds, so the clock can be made due at the very step whose quote hands off. That step names the clock in its start record, and the step behind the skeleton names the pause, with the pause's one summary beside it and the clock, which restarted at the first attempt, judging nothing there.
  async 'pause-calibration'() {
    const file = join(ROOT, 'held.txt');
    writeFileSync(file, `${Array.from({ length: 8 }, (_, index) => `held line ${index + 1}`).join('\n')}\n`);
    let rig = await rigOf();
    const agent = await rig.harness.create(`inject-calibration-${Date.now().toString(16)}`, ROUTE, { cwd: ROOT });
    const sessionId = agent.session.id;
    await untilLive(rig.call, sessionId);
    assert.deepEqual(await rig.call('inner-mode/select', { sessionId, enabled: true }), { ok: true, value: {} });
    const callsIn = session => typed(session, 'assistant/message').length;
    const scores = () => requestsOf(rig.adapter, 'score').filter(request => request.sessionId === sessionId);
    await turnOf(agent, rig.llm, `tool:read ${JSON.stringify({ file_path: file })}`);
    // The plain turns of the mode seal at the steps `SEAL_STEPS` calls apart, the first after `SEAL_STEPS` calls: `quotedAt` is one of them, past the interval the mode's clock holds, and the clock of a host process that begins `BUCKET_SCORE_INNER_INTERVAL_CALLS` calls before it is due exactly there.
    const quotedAt = SEAL_STEPS * Math.ceil(BUCKET_SCORE_INNER_INTERVAL_CALLS / SEAL_STEPS + 1) + 1;
    const startAt = quotedAt - BUCKET_SCORE_INNER_INTERVAL_CALLS;
    while (callsIn(agent.session) < startAt) await turnOf(agent, rig.llm, 'a plain turn');
    assert.equal(callsIn(agent.session), startAt);
    await rig.ctx.sessions.flush(agent.session);
    await rig.ctx.fiber.dispose();

    rig = await rigOf();
    const resumed = (await rig.ctx.agents.resume({ resumeSessionId: sessionId, agentOptions: ROUTE })).agent;
    await untilLive(rig.call, sessionId);
    const { adapter, state, llm } = rig;
    // The first step sees the session where it stands, and nothing is pending for the gate until the step whose quote is to hand off.
    while (callsIn(resumed.session) < quotedAt) await turnOf(resumed, llm, 'a plain turn');
    assert.deepEqual([callsIn(resumed.session), scores().length, gatesOf(adapter, resumed.session)], [quotedAt, 0, 0], 'neither the clock nor the gate has asked before the step');
    rig.plant(resumed.session);
    state.behave = () => 'DO HANDOFF';
    state.script = (n, options) => {
      const last = options.messages.at(-1);
      if (isEntry(last)) return { toolCalls: [{ id: 'skeleton-call', name: 'get_turn_skeleton', arguments: '{}' }] };
      if (last?.role === 'tool' && last.toolCallId === 'skeleton-call') return 'the skeleton is pulled';
      return undefined;
    };
    const from = adapter.requests.length;
    await turnOf(resumed, llm, 'the step whose quote hands off');
    assert.deepEqual(kindsFrom(adapter, resumed.session, from), ['gate', 'score', 'main', 'summary', 'score', 'main'], 'one calibration at the HANDOFF step after its gate, one at the skeleton\'s step beside the pause\'s summary');
    const starts = typed(resumed.session, INNER_ATTEMPT_RECORD_TYPE).filter(event => event.data.request.options.purpose === 'bucket-score').map(event => event.data.score);
    assert.deepEqual(starts.map(({ calls, rule }) => ({ calls, rule })), [{ calls: quotedAt, rule: 'clock' }, { calls: quotedAt + 1, rule: 'pause' }]);
    // The clock record is the one the host's mode gave the judgement, and the pause's carries none.
    assert.equal(starts[0].clock.interval, BUCKET_SCORE_INNER_INTERVAL_CALLS);
    assert.equal(starts[1].clock, undefined);
    state.script = null;
    const next = adapter.requests.length;
    await turnOf(resumed, llm, 'one more message');
    await turnOf(resumed, llm, 'and another');
    assert.deepEqual(kindsFrom(adapter, resumed.session, next), ['main', 'main'], 'the pause asks nothing more');
    console.log(JSON.stringify({ kinds: kindsFrom(adapter, resumed.session, from), starts }));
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
