// test/helpers/dsh-auto-handoff-inject-child.js — the auto handoff's entry of the shipped host entry over the real DSH loop (`dsh-shipped-loop.js`): how a recorded HANDOFF goes on from the log's facts, from the summary to the entry in the surface, run in a fresh Node process by `test/dsh.auto-handoff-inject.integration.test.js`.
// The process starts with `HOME`, `DSH_HOME` and `TMPDIR` inside the fixture the parent made, and the session works in that temp directory, not in the package's. A scenario that fails an assertion exits non-zero with it on stderr; what it writes to stdout is the evidence the case reports.
// The gate's requests are answered apart from the main requests (`gate` of `loopAdapter`) and counted by their `kind`, as the summary's are.
import assert from 'node:assert/strict';
import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { fileURLToPath } from 'node:url';
import { BUCKET_SCORE_INTERVAL_CALLS } from '../../dsh/src/bucket-score.js';
import { eventFactsOf } from '../../lib/harness/dsh/event-facts.js';
import { innerSource } from '../../lib/inner-seal/source.js';
import {
  fromCheckout, INNER_ATTEMPT_RECORD_TYPE, INNER_CALL_RECORD_TYPE, INNER_END_RECORD_TYPE, mountShippedLoop, pinCRatio, REPLY_PADDING, SEAL_STEPS, SEAL_TURNS, slotNotes, turnOf, untilLive,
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
const pausedOf = session => innerSource(eventFactsOf(session.snapshotEvents()), session.surface.nodes).paused;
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
// The log refuses the record `match` says it is, before it enters the log, as the host's commit does when it throws. Answers the call that takes the hook off.
const refuseOn = (agent, match) => {
  const commit = agent.session.commit;
  agent.session.commit = function refusing(event, entry) {
    if (match(event)) throw new Error(`the log refused ${event.type}`);
    return commit.call(this, event, entry);
  };
  return () => { delete agent.session.commit; };
};
// How the turn that began at the log's seq `at` ended: its `turn/end` reason's kind.
const endedAs = (agent, at) => agent.session.snapshotEvents().slice(at).findLast(event => event.type === 'turn/end').data.reason.kind;
const abortedAt = (agent, at) => endedAs(agent, at) === 'aborted';
const isVerdict = event => event.type === INNER_CALL_RECORD_TYPE && event.data.gateVerdict !== undefined;
const isScoredCall = event => event.type === INNER_CALL_RECORD_TYPE && event.data.purpose === 'bucket-score';
const scoresOf = (adapter, session) => requestsOf(adapter, 'score').filter(request => request.sessionId === session.id);
const isCarrier = event => event.type === 'user/message' && event.data.source?.kind === CARRIER_KIND;
const isSummarizedEnd = event => event.type === INNER_END_RECORD_TYPE && event.data.outcome === 'summarized';

// The rig of every scenario: the real loop with the tool runtime, the gate answering `behave()` and the main replies answering `script` where it holds a reply for the request and the plain reply otherwise.
async function rigOf({ settings = { autoHandoff: true }, ...options } = {}) {
  const state = { behave: () => 'DO NOT HANDOFF', script: null, summarize: summary, score: () => 'null' };
  const rig = await mountShippedLoop({
    tools: true, persistence: true, padding: REPLY_PADDING, settings,
    reply: (n, replyOptions) => state.script?.(n, replyOptions) ?? plainReply(n, replyOptions),
    summary: (count, summaryOptions) => state.summarize(count, summaryOptions),
    gate: gateOptions => state.behave(gateOptions),
    score: scoreOptions => state.score(scoreOptions),
    ...options,
  });
  const { appendPluginRecord } = await fromCheckout('packages/core/session/lib/index.js');
  const plant = session => appendPluginRecord(session, WALLET_RECORD, { v: 1, epoch: 0, lap: 1, lamp: 'green', L: 1, bDefault: 1, u: 1, br: 1 });
  // A session, in the inner mode or not, that has taken `turns` plain turns with a reminder pending since its second. With `file`, its first turn reads that file, which the session then holds for a calibration to ask about.
  const session = async (label, { inner, turns = inner ? SEAL_TURNS : 2, file }) => {
    const agent = await rig.harness.create(`inject-${label}-${Date.now().toString(16)}`, ROUTE, { cwd: process.env.TMPDIR });
    await untilLive(rig.call, agent.session.id);
    if (inner) assert.deepEqual(await rig.call('inner-mode/select', { sessionId: agent.session.id, enabled: true }), { ok: true, value: {} });
    let alertSeq = null;
    for (let turn = 1; turn <= turns; turn += 1) {
      await turnOf(agent, rig.llm, turn === 1 && file !== undefined ? `tool:read ${JSON.stringify({ file_path: file })}` : `ask ${turn}`);
      if (turn === 2) alertSeq = plant(agent.session);
    }
    return { agent, alertSeq };
  };
  return { ...rig, state, session, plant };
}

const SCENARIOS = {
  // A HANDOFF the gate decides leaves the entry in the same step's request after the user's own message: under the inner mode behind the one summary the quote's step takes, and without it for a session that is not in the mode, whose gate asks after the downstream listeners.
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
      assert.deepEqual(kindsFrom(adapter, agent.session, from), ['gate', 'summary', 'main']);
      const [entry] = entriesOf(agent.session);
      assert.equal(entriesOf(agent.session).length, 1, 'one entry');
      const [verdict] = verdictsOf(agent.session);
      assert.deepEqual(verdict.data.gateVerdict, { alertSeq, decision: 'HANDOFF' });
      const [end] = typed(agent.session, INNER_END_RECORD_TYPE);
      const user = typed(agent.session, 'user/message').find(event => textsIn(event.data) === 'the step whose quote hands off');
      assert.ok(verdict.seq < end.seq && end.seq < user.seq && user.seq < entry.seq, `the verdict, the summary and the user's message come before the entry: ${[verdict.seq, end.seq, user.seq, entry.seq]}`);
      assert.equal(end.data.outcome, 'summarized');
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

  // A HANDOFF the log holds goes on at the next step with no second gate: under the mode a verdict whose summary was not taken has the summary taken alone, with no quote, and then the entry; a summary taken whose step did not enter leaves the entry alone to the next step.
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
      assert.deepEqual(kindsFrom(adapter, agent.session, from), ['summary', 'main'], 'the summary alone, then the step: no gate and no seal');
      const [attempt] = summaryAttempts(agent.session);
      assert.equal(attempt.data.quote, undefined, 'the summary taken a step later is no quote\'s');
      const [verdict] = verdictsOf(agent.session);
      assert.deepEqual(verdict.data.gateVerdict, { alertSeq, decision: 'HANDOFF' });
      const [end] = typed(agent.session, INNER_END_RECORD_TYPE);
      assert.ok(end.data.outcome === 'summarized' && end.seq > verdict.seq);
      assert.equal(entriesOf(agent.session).length, 1);
      assert.equal(requestsOf(adapter, 'main').at(-1).messages.filter(isEntry).length, 1);
      assert.equal(agent.session.snapshotEvents().filter(event => event.data?.source?.kind === 'session-watcher-inner-seal').length, 0);
      assert.equal(requestsOf(adapter, 'gate').filter(request => request.sessionId === agent.session.id).length, 1, 'the one gate request of the verdict');
      evidence.owed = kindsFrom(adapter, agent.session, from);
      state.behave = () => 'DO HANDOFF';
    }

    // The summary is committed and the turn cancelled behind it, before the step enters: the next step takes the entry alone.
    {
      const { agent } = await rig.session('summarized', { inner: true });
      const restore = cancelOn(agent, event => event.type === INNER_END_RECORD_TYPE && event.data.outcome === 'summarized');
      const at = agent.session.seq;
      await turnOf(agent, llm, 'the step whose summary is cancelled behind');
      restore();
      assert.ok(abortedAt(agent, at));
      assert.equal(typed(agent.session, INNER_END_RECORD_TYPE).length, 1);
      assert.equal(entriesOf(agent.session).length, 0, 'the step did not enter, so no entry');
      state.behave = () => { throw new Error('the gate asks no more of a verdict it holds'); };
      const from = adapter.requests.length;
      await turnOf(agent, llm, 'the message after');
      assert.deepEqual(kindsFrom(adapter, agent.session, from), ['main'], 'no gate, no second summary');
      assert.equal(summaryAttempts(agent.session).length, 1);
      assert.equal(typed(agent.session, INNER_END_RECORD_TYPE).length, 1, 'the one summarized end');
      assert.equal(entriesOf(agent.session).length, 1);
      assert.equal(requestsOf(adapter, 'main').at(-1).messages.filter(isEntry).length, 1);
      evidence.summarized = kindsFrom(adapter, agent.session, from);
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

  // The skeleton an auto handoff pulls is the conversation before the entry, the turn the entry came into the middle of included with its note slot, and a submission in a later host turn is validated against the same bound; a capture with no entry on the surface still drops the turn that asks.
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
    assert.deepEqual(kindsFrom(adapter, agent.session, from), ['main', 'gate', 'score', 'main', 'main', 'main', 'main'], 'the read, the gate and the calibration, then the entry\'s step pulls the skeleton, reads the notes file and writes it');
    const [entry] = entriesOf(agent.session);
    const working = typed(agent.session, 'user/message').find(event => textsIn(event.data).startsWith('tool:read'));
    assert.ok(skeleton !== null, 'the skeleton was pulled');
    const skeletonText = readFileSync(skeleton.skeleton_path, 'utf8');
    const heads = headsOf(skeletonText);
    assert.equal(heads.at(-1), working.seq, 'the turn the entry came into is the last block');
    assert.ok(slotsOf(readFileSync(skeleton.notes_path, 'utf8')).includes(working.seq), 'it has its note slot, which the turn that asks would not');
    assert.ok(entry.seq > working.seq && heads.every(head => head < entry.seq));

    // Another host turn goes on with the handoff: the submission is checked against the bound the entry holds, and the message of the new turn is no part of it.
    submit = true;
    await turnOf(agent, llm, 'go on');
    const submitted = typed(agent.session, 'tool/result').map(event => event.data.message).find(message => message.toolCallId === 'submit-call');
    const written = typed(agent.session, 'tool/result').map(event => event.data.message).find(message => message.toolCallId === 'write-call');
    assert.equal(resultOf(submitted).committed, true, `${textsIn(submitted)} after a write that answered ${textsIn(written)}`);
    evidence.auto = { heads, entry: entry.seq };

    // The same tools with no entry on the surface take the capture of the manual handoff: the turn that asks is dropped.
    state.script = null;
    const manual = await rig.session('manual', { inner: false, turns: 1 });
    await turnOf(manual.agent, llm, 'tool:get_turn_skeleton {}');
    const asked = typed(manual.agent.session, 'user/message').find(event => textsIn(event.data) === 'tool:get_turn_skeleton {}');
    const result = typed(manual.agent.session, 'tool/result').map(event => event.data.message).find(message => message.toolCallId.startsWith('call-'));
    const manualHeads = headsOf(readFileSync(resultOf(result).skeleton_path, 'utf8'));
    assert.ok(manualHeads.length > 0 && manualHeads.every(head => head < asked.seq), 'the turn that asks is no block of a manual skeleton');
    evidence.manual = manualHeads;
    console.log(JSON.stringify(evidence));
    await rig.ctx.fiber.dispose();
  },

  // The switch is read again before each action: turned off while the gate's request is out, the quote's seal is made as it was and the written verdict stands with no entry while the switch stays off, and on again the next step goes on with it; turned off while the summary's request is out, the summary is kept as the existing end record and no entry is added while the switch stays off.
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
      // On again, the verdict the seal did not take still stands: the next step takes the summary of what the seal left and then adds the entry, with no second gate.
      await rig.save({ autoHandoff: true });
      state.behave = () => { throw new Error('the gate asks no more of a verdict it holds'); };
      const next = adapter.requests.length;
      await turnOf(agent, llm, 'the next message');
      assert.deepEqual(kindsFrom(adapter, agent.session, next), ['summary', 'main'], 'the summary alone, then the step with the entry');
      assert.equal(summaryAttempts(agent.session).at(-1).data.quote, undefined, 'the summary of the next step is no quote\'s');
      assert.equal(typed(agent.session, INNER_END_RECORD_TYPE).filter(isSummarizedEnd).length, 1, 'the one summary of the handoff');
      assert.equal(entriesOf(agent.session).length, 1, 'the seal of the verdict\'s own step ends no handoff');
      assert.equal(carriersOf(agent.session).length, 1, 'the seal is the only one');
      assert.equal(requestsOf(adapter, 'gate').filter(request => request.sessionId === agent.session.id).length, 1, 'the one gate request of the verdict');
      evidence.gateWait = kindsFrom(adapter, agent.session, from);
    }

    {
      const { agent, alertSeq } = await rig.session('summary-wait', { inner: true });
      state.behave = () => 'DO HANDOFF';
      state.summarize = async function* summarizeAfterSave(count) {
        await rig.save({ autoHandoff: false });
        yield* summary(count);
      };
      const from = adapter.requests.length;
      await turnOf(agent, llm, 'the step whose summary waits');
      state.summarize = summary;
      assert.deepEqual(kindsFrom(adapter, agent.session, from), ['gate', 'summary', 'main']);
      assert.deepEqual(verdictsOf(agent.session).map(event => event.data.gateVerdict), [{ alertSeq, decision: 'HANDOFF' }]);
      assert.deepEqual(typed(agent.session, INNER_END_RECORD_TYPE).map(event => event.data.outcome), ['summarized'], 'the summary the request returned is kept');
      assert.equal(carriersOf(agent.session).length, 0, 'nothing is sealed');
      assert.equal(entriesOf(agent.session).length, 0, 'no entry');
      const next = adapter.requests.length;
      await turnOf(agent, llm, 'the next message with the switch still off');
      assert.equal(kindsFrom(adapter, agent.session, next).includes('gate'), false, 'the switch off, the gate asks nothing');
      assert.equal(entriesOf(agent.session).length, 0, 'no entry while the switch is off');
      evidence.summaryWait = kindsFrom(adapter, agent.session, from);
      await rig.save({ autoHandoff: true });
    }
    console.log(JSON.stringify(evidence));
    await rig.ctx.fiber.dispose();
  },

  // The summary's `summarized` end is the handoff's own commit: where the log refuses it the step ends before its request with the verdict standing and no entry, and the next step takes the summary alone and then the entry.
  async 'inject-summary-refused'() {
    const rig = await rigOf();
    const { adapter, state, llm } = rig;
    state.behave = () => 'DO HANDOFF';
    const { agent, alertSeq } = await rig.session('refused', { inner: true });
    const restore = refuseOn(agent, isSummarizedEnd);
    const at = agent.session.seq;
    const from = adapter.requests.length;
    await turnOf(agent, llm, 'the step whose summary the log refuses');
    restore();
    assert.deepEqual(kindsFrom(adapter, agent.session, from), ['gate', 'summary'], 'the step ends with no request of its own');
    assert.equal(endedAs(agent, at), 'error', 'the turn ends with the failure');
    assert.deepEqual(verdictsOf(agent.session).map(event => event.data.gateVerdict), [{ alertSeq, decision: 'HANDOFF' }], 'the verdict stands');
    assert.equal(typed(agent.session, INNER_END_RECORD_TYPE).length, 0, 'a refused summary end is not replaced by another end record');
    assert.equal(entriesOf(agent.session).length, 0, 'no entry');
    assert.equal(carriersOf(agent.session).length, 0, 'nothing sealed');

    state.behave = () => { throw new Error('the gate asks no more of a verdict it holds'); };
    const next = adapter.requests.length;
    await turnOf(agent, llm, 'the message after');
    assert.deepEqual(kindsFrom(adapter, agent.session, next), ['summary', 'main'], 'the summary alone, then the step: no gate and no seal');
    const attempts = summaryAttempts(agent.session);
    assert.equal(attempts.length, 2);
    assert.equal(attempts.at(-1).data.quote, undefined, 'the summary of the next step is no quote\'s');
    const ends = typed(agent.session, INNER_END_RECORD_TYPE).filter(isSummarizedEnd);
    assert.equal(ends.length, 1);
    assert.ok(ends[0].seq > verdictsOf(agent.session)[0].seq);
    assert.equal(entriesOf(agent.session).length, 1);
    assert.equal(requestsOf(adapter, 'main').at(-1).messages.filter(isEntry).length, 1);
    assert.equal(requestsOf(adapter, 'gate').filter(request => request.sessionId === agent.session.id).length, 1, 'the one gate request of the verdict');
    assert.equal(carriersOf(agent.session).length, 0);
    console.log(JSON.stringify({ refused: kindsFrom(adapter, agent.session, from), next: kindsFrom(adapter, agent.session, next) }));
    await rig.ctx.fiber.dispose();
  },

  // The switch decides whether an action begins, not whether a summary that began must commit: with the switch turned off while the summary's request is out and the log refusing its `summarized` end, the step still ends before its own request with the verdict standing, in the step the verdict was decided in and in a later step that took the summary alone; the switch on again, the next step takes the summary and then the entry.
  async 'inject-summary-refused-off'() {
    const rig = await rigOf();
    const { adapter, state, llm } = rig;
    state.behave = () => 'DO HANDOFF';
    state.summarize = async function* summarizeAfterSave(count) {
      await rig.save({ autoHandoff: false });
      yield* summary(count);
    };
    const evidence = {};
    const refusedStep = async (agent, label) => {
      const restore = refuseOn(agent, isSummarizedEnd);
      const at = agent.session.seq;
      const from = adapter.requests.length;
      await turnOf(agent, llm, label);
      restore();
      state.summarize = summary;
      assert.equal(endedAs(agent, at), 'error', 'the turn ends with the failure');
      assert.equal(typed(agent.session, INNER_END_RECORD_TYPE).filter(isSummarizedEnd).length, 0, 'no summarized end');
      assert.equal(entriesOf(agent.session).length, 0, 'no entry');
      assert.equal(carriersOf(agent.session).length, 0, 'nothing sealed');
      return kindsFrom(adapter, agent.session, from);
    };
    const resumed = async (agent, alertSeq) => {
      assert.deepEqual(verdictsOf(agent.session).map(event => event.data.gateVerdict), [{ alertSeq, decision: 'HANDOFF' }], 'the verdict stands');
      await rig.save({ autoHandoff: true });
      state.behave = () => { throw new Error('the gate asks no more of a verdict it holds'); };
      const next = adapter.requests.length;
      await turnOf(agent, llm, 'the message after');
      assert.deepEqual(kindsFrom(adapter, agent.session, next), ['summary', 'main'], 'the summary alone, then the step with the entry');
      assert.equal(typed(agent.session, INNER_END_RECORD_TYPE).filter(isSummarizedEnd).length, 1);
      assert.equal(entriesOf(agent.session).length, 1);
      assert.equal(requestsOf(adapter, 'gate').filter(request => request.sessionId === agent.session.id).length, 1, 'the one gate request of the verdict');
      state.behave = () => 'DO HANDOFF';
    };

    // The summary the verdict's own step took.
    {
      const { agent, alertSeq } = await rig.session('same-step', { inner: true });
      evidence.sameStep = await refusedStep(agent, 'the step whose summary the log refuses');
      assert.deepEqual(evidence.sameStep, ['gate', 'summary'], 'the step ends with no request of its own');
      await resumed(agent, alertSeq);
    }

    // The summary a later step took alone.
    state.summarize = async function* summarizeAfterSave(count) {
      await rig.save({ autoHandoff: false });
      yield* summary(count);
    };
    {
      const { agent, alertSeq } = await rig.session('later-step', { inner: true });
      const restore = cancelOn(agent, isVerdict);
      const at = agent.session.seq;
      await turnOf(agent, llm, 'the step whose verdict is cancelled');
      restore();
      assert.ok(abortedAt(agent, at));
      assert.equal(summaryAttempts(agent.session).length, 0, 'the summary was not taken');
      state.behave = () => { throw new Error('the gate asks no more of a verdict it holds'); };
      evidence.laterStep = await refusedStep(agent, 'the step whose summary the log refuses');
      assert.deepEqual(evidence.laterStep, ['summary'], 'the step ends with no request of its own');
      await resumed(agent, alertSeq);
    }
    console.log(JSON.stringify(evidence));
    await rig.ctx.fiber.dispose();
  },

  // A verdict whose summary is still owed gets no entry from a step that began with the switch off, with nothing asked of the log, and found it on again once the downstream listeners had decided; the next step, the switch on, takes the summary and then the entry.
  async 'inject-reopen-owed'() {
    const rig = await rigOf();
    const { adapter, state, llm } = rig;
    let reopen = false;
    rig.ctx.on('agent/pre-step', async (payload, next) => {
      if (reopen) {
        reopen = false;
        await rig.save({ autoHandoff: true });
      }
      return next();
    });
    state.behave = () => 'DO HANDOFF';
    const { agent, alertSeq } = await rig.session('reopen', { inner: true });
    const restore = cancelOn(agent, isVerdict);
    const at = agent.session.seq;
    await turnOf(agent, llm, 'the step whose verdict is cancelled');
    restore();
    assert.ok(abortedAt(agent, at));
    assert.equal(summaryAttempts(agent.session).length, 0, 'the summary was not taken');

    // The switch off, the quote seals as it would without a handoff; the range behind that seal is too short to ask anything.
    await rig.save({ autoHandoff: false });
    state.behave = () => { throw new Error('the gate asks nothing while the switch is off'); };
    const sealing = adapter.requests.length;
    await turnOf(agent, llm, 'the step of the ordinary seal');
    assert.deepEqual(kindsFrom(adapter, agent.session, sealing), ['summary', 'main']);
    assert.equal(carriersOf(agent.session).length, 1, 'the ordinary seal');
    assert.equal(innerSource(eventFactsOf(agent.session.snapshotEvents()), agent.session.surface.nodes).stepN < SEAL_STEPS, true, 'the source behind it asks nothing');

    // The step asks nothing of the log, and the switch is on again when its downstream listeners are done.
    reopen = true;
    const window = adapter.requests.length;
    await turnOf(agent, llm, 'the step whose switch comes back on');
    assert.equal(reopen, false, 'the downstream listener turned it on');
    assert.deepEqual(kindsFrom(adapter, agent.session, window), ['main']);
    assert.equal(entriesOf(agent.session).length, 0, 'the verdict owes its summary, so the step enters with no entry');
    assert.equal(typed(agent.session, INNER_END_RECORD_TYPE).filter(isSummarizedEnd).length, 0);

    const next = adapter.requests.length;
    await turnOf(agent, llm, 'the message after');
    assert.deepEqual(kindsFrom(adapter, agent.session, next), ['summary', 'main'], 'the summary alone, then the entry with the step');
    assert.equal(summaryAttempts(agent.session).at(-1).data.quote, undefined);
    const [end] = typed(agent.session, INNER_END_RECORD_TYPE).filter(isSummarizedEnd);
    assert.ok(end.seq > verdictsOf(agent.session)[0].seq);
    assert.deepEqual(verdictsOf(agent.session).map(event => event.data.gateVerdict), [{ alertSeq, decision: 'HANDOFF' }]);
    assert.equal(entriesOf(agent.session).length, 1);
    assert.equal(requestsOf(adapter, 'main').at(-1).messages.filter(isEntry).length, 1);
    assert.equal(carriersOf(agent.session).length, 1, 'the ordinary seal is the only one');
    console.log(JSON.stringify({ window: kindsFrom(adapter, agent.session, window), next: kindsFrom(adapter, agent.session, next) }));
    await rig.ctx.fiber.dispose();
  },

  // A handoff whose summary the log holds and whose entry no step added keeps standing behind an ordinary seal of a later step, which the switch off made as it would without a handoff: the switch on again, the next step adds the entry alone, with no gate and no second summary; the pause the skeleton call then opens is the source's own, which the seal left with no summary of its range, so it takes its own.
  async 'inject-off-state-seal'() {
    const rig = await rigOf();
    const { adapter, state, llm } = rig;
    state.behave = () => 'DO HANDOFF';
    const { agent, alertSeq } = await rig.session('off-seal', { inner: true });
    state.summarize = async function* summarizeAfterSave(count) {
      await rig.save({ autoHandoff: false });
      yield* summary(count);
    };
    await turnOf(agent, llm, 'the step whose summary waits');
    state.summarize = summary;
    assert.equal(typed(agent.session, INNER_END_RECORD_TYPE).filter(isSummarizedEnd).length, 1, 'the summary the request returned is kept');
    assert.equal(entriesOf(agent.session).length, 0, 'no entry');

    state.behave = () => { throw new Error('the gate asks nothing of a verdict it holds'); };
    const sealing = adapter.requests.length;
    await turnOf(agent, llm, 'the step of the ordinary seal');
    assert.deepEqual(kindsFrom(adapter, agent.session, sealing), ['summary', 'main'], 'the quote seals with the switch off');
    const [carrier] = carriersOf(agent.session);
    assert.ok(carrier !== undefined, 'a seal stands behind the verdict');
    assert.equal(entriesOf(agent.session).length, 0);

    await rig.save({ autoHandoff: true });
    const next = adapter.requests.length;
    await turnOf(agent, llm, 'the message after the switch is on');
    assert.deepEqual(kindsFrom(adapter, agent.session, next), ['main'], 'the entry alone: no gate, no second summary, no seal');
    const [entry] = entriesOf(agent.session);
    assert.equal(entriesOf(agent.session).length, 1);
    assert.ok(entry.seq > carrier.seq && agent.session.surface.nodes.includes(entry.seq), 'the entry stands on the surface behind the seal');
    assert.equal(requestsOf(adapter, 'main').at(-1).messages.filter(isEntry).length, 1);
    assert.equal(typed(agent.session, INNER_END_RECORD_TYPE).filter(isSummarizedEnd).length, 1, 'the one summary of the handoff');
    assert.deepEqual(verdictsOf(agent.session).map(event => event.data.gateVerdict), [{ alertSeq, decision: 'HANDOFF' }]);
    assert.equal(requestsOf(adapter, 'gate').filter(request => request.sessionId === agent.session.id).length, 1, 'the one gate request of the verdict');

    // The skeleton call is the pause, and the range the seal left holds no summary: the pause takes its own, once.
    state.script = (n, options) => (options.messages.at(-1)?.source?.kind === 'user' ? { toolCalls: [{ id: 'skeleton-call', name: 'get_turn_skeleton', arguments: '{}' }] } : undefined);
    const pausing = adapter.requests.length;
    await turnOf(agent, llm, 'the message that pulls the skeleton');
    state.script = null;
    assert.deepEqual(kindsFrom(adapter, agent.session, pausing), ['main', 'summary', 'main'], 'the pause\'s own summary behind the seal');
    assert.equal(pausedOf(agent.session), true);
    assert.equal(summaryAttempts(agent.session).length, 3, 'the handoff\'s, the ordinary seal\'s and the pause\'s');
    const after = adapter.requests.length;
    await turnOf(agent, llm, 'one more message');
    assert.deepEqual(kindsFrom(adapter, agent.session, after), ['main'], 'the paused source asks nothing once it holds its summary');
    assert.equal(summaryAttempts(agent.session).length, 3);
    assert.equal(carriersOf(agent.session).length, 1);
    console.log(JSON.stringify({ sealing: kindsFrom(adapter, agent.session, sealing).slice(0, 2), next: kindsFrom(adapter, agent.session, next).slice(0, 1), pausing: kindsFrom(adapter, agent.session, pausing).slice(0, 3), after: kindsFrom(adapter, agent.session, after) }));
    await rig.ctx.fiber.dispose();
  },

  // A verdict whose summary is owed has nothing to summarize behind an ordinary seal of a later step that was cancelled as soon as its carrier was committed: the next step, the switch on again, takes no summary request and adds no entry, goes on as it would, and the step after it, which the messages it left behind give a range, takes the summary and then the entry.
  async 'inject-owed-empty-range'() {
    const rig = await rigOf();
    const { adapter, state, llm } = rig;
    state.behave = () => 'DO HANDOFF';
    // The quote's steps come from a turn's second step: a seal ahead of a turn's first step leaves the previous turn's final answer on the surface behind its carrier.
    const { agent, alertSeq } = await rig.session('empty', { inner: true, turns: SEAL_STEPS - 1 });
    writeFileSync(join(ROOT, 'a.txt'), 'line one\n');
    const restore = cancelOn(agent, isVerdict);
    const at = agent.session.seq;
    await turnOf(agent, llm, `tool:read ${JSON.stringify({ file_path: join(ROOT, 'a.txt') })}`);
    restore();
    assert.ok(abortedAt(agent, at));
    assert.equal(summaryAttempts(agent.session).length, 0, 'the summary was not taken');

    // The switch off, the quote seals as it would without a handoff, and the turn is cancelled as the carrier is committed.
    await rig.save({ autoHandoff: false });
    state.behave = () => { throw new Error('the gate asks nothing of a verdict it holds'); };
    const restoreSeal = cancelOn(agent, isCarrier);
    const sealAt = agent.session.seq;
    await turnOf(agent, llm, 'the step of the ordinary seal');
    restoreSeal();
    assert.ok(abortedAt(agent, sealAt));
    const [carrier] = carriersOf(agent.session);
    assert.ok(carrier !== undefined, 'the seal is committed');
    assert.equal(agent.session.surface.nodes.at(-1), carrier.seq, 'nothing stands behind the carrier to summarize');
    assert.equal(summaryAttempts(agent.session).length, 1, 'the ordinary seal\'s own');

    await rig.save({ autoHandoff: true });
    const window = adapter.requests.length;
    const windowAt = agent.session.seq;
    await turnOf(agent, llm, 'the message after the cancelled seal');
    assert.equal(endedAs(agent, windowAt), 'completed', 'the step is not held back by a summary it cannot take');
    assert.deepEqual(kindsFrom(adapter, agent.session, window), ['main'], 'no summary request, no gate, no seal');
    assert.equal(summaryAttempts(agent.session).length, 1, 'no summary of nothing');
    assert.equal(typed(agent.session, INNER_END_RECORD_TYPE).filter(isSummarizedEnd).length, 0);
    assert.equal(entriesOf(agent.session).length, 0, 'the verdict still owes its summary, so no entry');

    const next = adapter.requests.length;
    await turnOf(agent, llm, 'the message after that');
    assert.deepEqual(kindsFrom(adapter, agent.session, next), ['score', 'summary', 'main'], 'the calibration the step before could not precede a summary, the summary of what the step left behind, then the entry with the step');
    assert.equal(summaryAttempts(agent.session).at(-1).data.quote, undefined);
    const [end] = typed(agent.session, INNER_END_RECORD_TYPE).filter(isSummarizedEnd);
    assert.ok(end.seq > verdictsOf(agent.session)[0].seq && end.seq > carrier.seq);
    assert.deepEqual(verdictsOf(agent.session).map(event => event.data.gateVerdict), [{ alertSeq, decision: 'HANDOFF' }]);
    assert.equal(entriesOf(agent.session).length, 1);
    assert.equal(requestsOf(adapter, 'main').at(-1).messages.filter(isEntry).length, 1);
    assert.equal(requestsOf(adapter, 'gate').filter(request => request.sessionId === agent.session.id).length, 1, 'the one gate request of the verdict');
    assert.equal(carriersOf(agent.session).length, 1, 'the ordinary seal is the only one');
    console.log(JSON.stringify({ window: kindsFrom(adapter, agent.session, window).slice(0, 1), next: kindsFrom(adapter, agent.session, next) }));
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
    assert.deepEqual(kinds.slice(0, 4), ['main', 'gate', 'score', 'summary'], kinds.join());
    assert.deepEqual(verdictsOf(agent.session).map(event => event.data.gateVerdict), [{ alertSeq, decision: 'HANDOFF' }]);
    assert.deepEqual(typed(agent.session, INNER_END_RECORD_TYPE).map(event => event.data.outcome), ['unscored', 'summarized'], 'the calibration, then the one summary');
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

  // The entry pauses nothing: the source stays unpaused behind it and a step that does not pull the skeleton still takes its quote, which seals. The skeleton call is the pause, the summary the handoff took stands for it, and the steps after it quote, seal and summarize nothing.
  async 'inject-pause'() {
    const rig = await rigOf();
    const { adapter, state, llm } = rig;
    state.behave = () => 'DO HANDOFF';
    const evidence = {};

    {
      const { agent } = await rig.session('skeleton', { inner: true });
      const seen = [];
      state.script = (n, options) => {
        const last = options.messages.at(-1);
        if (isEntry(last)) {
          seen.push(['entry', pausedOf(agent.session)]);
          return { toolCalls: [{ id: 'skeleton-call', name: 'get_turn_skeleton', arguments: '{}' }] };
        }
        if (last?.role === 'tool' && last.toolCallId === 'skeleton-call') {
          seen.push(['skeleton', pausedOf(agent.session)]);
          return 'the skeleton is pulled';
        }
        return undefined;
      };
      const from = adapter.requests.length;
      await turnOf(agent, llm, 'the step whose quote hands off');
      assert.deepEqual(seen, [['entry', false], ['skeleton', true]], 'the entry alone is no pause, the skeleton call is');
      assert.deepEqual(kindsFrom(adapter, agent.session, from), ['gate', 'summary', 'main', 'main'], 'no quote, seal or second summary after the skeleton call');
      assert.equal(typed(agent.session, INNER_END_RECORD_TYPE).length, 1);
      assert.equal(carriersOf(agent.session).length, 0);
      state.script = null;
      const next = adapter.requests.length;
      await turnOf(agent, llm, 'one more message');
      await turnOf(agent, llm, 'and another');
      assert.deepEqual(kindsFrom(adapter, agent.session, next), ['main', 'main'], 'the paused source asks nothing');
      assert.equal(summaryAttempts(agent.session).length, 1);
      assert.equal(carriersOf(agent.session).length, 0);
      assert.equal(entriesOf(agent.session).length, 1);
      evidence.skeleton = seen;
    }

    {
      const { agent } = await rig.session('no-skeleton', { inner: true });
      const from = adapter.requests.length;
      await turnOf(agent, llm, 'the step whose quote hands off');
      assert.equal(entriesOf(agent.session).length, 1);
      assert.equal(pausedOf(agent.session), false, 'the entry is no pause');
      const next = adapter.requests.length;
      await turnOf(agent, llm, 'the step that pulls no skeleton');
      assert.deepEqual(kindsFrom(adapter, agent.session, next), ['summary', 'main'], 'the quote is taken and seals');
      assert.equal(carriersOf(agent.session).length, 1);
      assert.equal(entriesOf(agent.session).length, 1, 'the sealed entry is not added again');
      evidence.noSkeleton = { first: kindsFrom(adapter, agent.session, from), next: kindsFrom(adapter, agent.session, next) };
    }
    console.log(JSON.stringify(evidence));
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

  // A HANDOFF is calibrated after its verdict and before its summary and entry: the calibration is the ordinary one over the step's own claimed message, not yet on the surface, and the verdict, the calibration, the summary and the entry stand in the log in that order.
  async 'inject-calibration-order'() {
    const file = join(ROOT, 'held.txt');
    writeFileSync(file, 'line one\nline two\n');
    const rig = await rigOf();
    const { adapter, state, llm } = rig;
    state.behave = () => 'DO HANDOFF';
    const evidence = {};
    for (const inner of [true, false]) {
      const label = inner ? 'inner' : 'plain';
      const { agent, alertSeq } = await rig.session(label, { inner, file, turns: inner ? SEAL_TURNS - 1 : 2 });
      assert.equal(scoresOf(adapter, agent.session).length + requestsOf(adapter, 'gate').filter(request => request.sessionId === agent.session.id).length, 0, `${label}: nothing is asked before the step`);
      assert.equal(summaryAttempts(agent.session).length, 0, `${label}: no summary before the step`);
      const text = `the step that hands off (${label})`;
      const from = adapter.requests.length;
      await turnOf(agent, llm, text);
      assert.deepEqual(kindsFrom(adapter, agent.session, from), inner ? ['gate', 'score', 'summary', 'main'] : ['gate', 'score', 'main'], `${label}: the verdict, the calibration, the summary where the mode has one, the step`);

      const [score] = scoresOf(adapter, agent.session);
      assert.equal(score.purpose, 'bucket-score');
      assert.equal(textsIn(score.messages.at(-2)), text, `${label}: the step's own message is the last before the tail`);
      assert.equal(score.messages.filter(message => textsIn(message) === text).length, 1, `${label}: once`);
      const user = typed(agent.session, 'user/message').find(event => textsIn(event.data) === text);
      const [verdict] = verdictsOf(agent.session);
      assert.deepEqual(verdict.data.gateVerdict, { alertSeq, decision: 'HANDOFF' });
      const [scored] = typed(agent.session, INNER_CALL_RECORD_TYPE).filter(isScoredCall);
      const [entry] = entriesOf(agent.session);
      assert.equal(entriesOf(agent.session).length, 1, `${label}: one entry`);
      const order = [verdict.seq, scored.seq, ...(inner ? [typed(agent.session, INNER_END_RECORD_TYPE).find(isSummarizedEnd).seq] : []), user.seq, entry.seq];
      assert.deepEqual([...order].sort((a, b) => a - b), order, `${label}: the log holds them in that order: ${order}`);
      assert.deepEqual(typed(agent.session, INNER_END_RECORD_TYPE).map(event => event.data.outcome), inner ? ['unscored', 'summarized'] : ['unscored'], `${label}: the calibration's end`);
      assert.equal(requestsOf(adapter, 'main').at(-1).messages.filter(message => textsIn(message) === text).length, 1, `${label}: the step's request carries the message once`);
      evidence[label] = kindsFrom(adapter, agent.session, from);
    }
    console.log(JSON.stringify(evidence));
    await rig.ctx.fiber.dispose();
  },

  // A handoff the log holds takes its calibration at the next step when the verdict's step ended first, with no second gate, and takes it once: a calibration whose record stands is not asked again, though the step ended behind it.
  async 'inject-calibration-recovery'() {
    const file = join(ROOT, 'held.txt');
    writeFileSync(file, 'line one\nline two\n');
    const rig = await rigOf();
    const { adapter, state, llm } = rig;
    const evidence = {};
    for (const inner of [true, false]) {
      const label = inner ? 'inner' : 'plain';
      const turns = inner ? SEAL_TURNS - 1 : 2;

      // The verdict is written and the turn cancelled before the calibration starts.
      {
        state.behave = () => 'DO HANDOFF';
        const { agent, alertSeq } = await rig.session(`${label}-owed`, { inner, file, turns });
        const restore = cancelOn(agent, isVerdict);
        const at = agent.session.seq;
        await turnOf(agent, llm, 'the step whose verdict is cancelled');
        restore();
        assert.ok(abortedAt(agent, at));
        assert.deepEqual([scoresOf(adapter, agent.session).length, entriesOf(agent.session).length], [0, 0], `${label}: the cancelled step calibrated and injected nothing`);
        state.behave = () => { throw new Error('the gate asks no more of a verdict it holds'); };
        const from = adapter.requests.length;
        await turnOf(agent, llm, 'the message after the verdict');
        assert.deepEqual(kindsFrom(adapter, agent.session, from), inner ? ['score', 'summary', 'main'] : ['score', 'main'], `${label}: the calibration first, no gate`);
        const [score] = scoresOf(adapter, agent.session);
        assert.equal(textsIn(score.messages.at(-2)), 'the message after the verdict', `${label}: over the message of the step that takes it`);
        assert.deepEqual(verdictsOf(agent.session).map(event => event.data.gateVerdict), [{ alertSeq, decision: 'HANDOFF' }]);
        assert.equal(entriesOf(agent.session).length, 1);
        evidence[`${label}Owed`] = kindsFrom(adapter, agent.session, from);
      }

      // The calibration's record is committed and the turn cancelled behind it: the next step asks it no more.
      {
        state.behave = () => 'DO HANDOFF';
        const { agent } = await rig.session(`${label}-scored`, { inner, file, turns });
        const restore = cancelOn(agent, isScoredCall);
        const at = agent.session.seq;
        const first = adapter.requests.length;
        await turnOf(agent, llm, 'the step whose calibration is cancelled');
        restore();
        assert.ok(abortedAt(agent, at));
        assert.deepEqual(kindsFrom(adapter, agent.session, first), ['gate', 'score'], `${label}: the step ends behind the calibration`);
        assert.equal(summaryAttempts(agent.session).length, 0, `${label}: no summary behind it`);
        assert.equal(entriesOf(agent.session).length, 0);
        state.behave = () => { throw new Error('the gate asks no more of a verdict it holds'); };
        const from = adapter.requests.length;
        await turnOf(agent, llm, 'the message after the calibration');
        assert.deepEqual(kindsFrom(adapter, agent.session, from), inner ? ['summary', 'main'] : ['main'], `${label}: no second calibration`);
        assert.equal(typed(agent.session, INNER_CALL_RECORD_TYPE).filter(isScoredCall).length, 1);
        assert.equal(entriesOf(agent.session).length, 1);
        evidence[`${label}Scored`] = kindsFrom(adapter, agent.session, from);
      }
    }
    console.log(JSON.stringify(evidence));
    await rig.ctx.fiber.dispose();
  },

  // Whatever the calibration comes to, the step goes on from it in the same step: an invalid reply, a request that fails and a reply that scores each leave the summary and the entry to the step that asked.
  async 'inject-calibration-outcomes'() {
    const file = join(ROOT, 'held.txt');
    writeFileSync(file, 'line one\nline two\n');
    const rig = await rigOf();
    const { adapter, state, llm } = rig;
    state.behave = () => 'DO HANDOFF';
    const evidence = {};
    for (const [outcome, answer] of [['invalid', () => 'not an object'], ['failed', () => { throw new Error('the scoring model refused'); }], ['applied', () => '{"scores":{},"others":"N"}']]) {
      for (const inner of [true, false]) {
        const label = `${inner ? 'inner' : 'plain'} ${outcome}`;
        state.score = answer;
        const { agent } = await rig.session(label.replace(' ', '-'), { inner, file, turns: inner ? SEAL_TURNS - 1 : 2 });
        const at = agent.session.seq;
        const from = adapter.requests.length;
        await turnOf(agent, llm, 'the step that hands off');
        assert.equal(endedAs(agent, at), 'completed', `${label}: the turn is not ended`);
        assert.deepEqual(kindsFrom(adapter, agent.session, from), inner ? ['gate', 'score', 'summary', 'main'] : ['gate', 'score', 'main'], `${label}: asked once and gone on`);
        assert.deepEqual(typed(agent.session, INNER_END_RECORD_TYPE).map(event => event.data.outcome), inner ? [outcome, 'summarized'] : [outcome], `${label}: the end the calibration came to`);
        assert.equal(entriesOf(agent.session).length, 1, `${label}: the entry`);
        evidence[label] = kindsFrom(adapter, agent.session, from);
      }
    }
    console.log(JSON.stringify(evidence));
    await rig.ctx.fiber.dispose();
  },

  // The calibration restarts the interval of the ordinary one, and the handoff is calibrated once: with the entry on the surface the next steps ask nothing of a newer reminder, and the ordinary calibration, which would have been due before, asks only once the interval has passed from the handoff's.
  async 'inject-calibration-restarts-the-interval'() {
    const file = join(ROOT, 'held.txt');
    writeFileSync(file, 'line one\nline two\n');
    const rig = await rigOf();
    const { adapter, state, llm } = rig;
    state.behave = () => 'DO HANDOFF';
    const agent = await rig.harness.create(`inject-interval-${Date.now().toString(16)}`, ROUTE, { cwd: process.env.TMPDIR });
    await untilLive(rig.call, agent.session.id);
    const mains = () => requestsOf(adapter, 'main').filter(request => request.sessionId === agent.session.id).length;
    await turnOf(agent, llm, `tool:read ${JSON.stringify({ file_path: file })}`);
    const HANDOFF_AT = BUCKET_SCORE_INTERVAL_CALLS - 8;
    while (mains() < HANDOFF_AT - 1) await turnOf(agent, llm, 'a plain turn');
    assert.equal(scoresOf(adapter, agent.session).length, 0, 'the ordinary calibration has not been due yet');
    rig.plant(agent.session);
    await turnOf(agent, llm, 'the step that hands off');
    assert.equal(mains(), HANDOFF_AT);
    assert.equal(scoresOf(adapter, agent.session).length, 1, 'the handoff\'s calibration');
    assert.equal(entriesOf(agent.session).length, 1);

    // A newer reminder asks nothing of the handoff that stands.
    state.behave = () => { throw new Error('the gate asks nothing while the handoff stands'); };
    rig.plant(agent.session);
    // The ordinary calibration would have been due at the step after the interval from the first step it saw.
    while (mains() < HANDOFF_AT + BUCKET_SCORE_INTERVAL_CALLS - 1) await turnOf(agent, llm, 'a plain turn');
    assert.ok(mains() > BUCKET_SCORE_INTERVAL_CALLS, 'the steps went past the interval of the first calibration');
    assert.equal(scoresOf(adapter, agent.session).length, 1, 'no ordinary calibration before the interval from the handoff\'s');
    assert.equal(typed(agent.session, INNER_CALL_RECORD_TYPE).filter(isScoredCall).length, 1);
    assert.equal(entriesOf(agent.session).length, 1, 'the entry is not added again');
    await turnOf(agent, llm, 'the step the interval ends at');
    assert.equal(scoresOf(adapter, agent.session).length, 2, 'the ordinary calibration asks once the interval has passed');
    console.log(JSON.stringify({ mains: mains() }));
    await rig.ctx.fiber.dispose();
  },

  // Under the mode the step that takes a recovered handoff's calibration is not asked a second time by the ordinary one, though the interval ends at that very step: the calibration comes ahead of the downstream listeners and restarts the count they read.
  async 'inject-calibration-inner-asks-once'() {
    const { appendPluginRecord } = await fromCheckout('packages/core/session/lib/index.js');
    const file = join(ROOT, 'held.txt');
    writeFileSync(file, 'line one\nline two\n');
    // With no padding the quote never seals, so the session goes on to the interval with no gate.
    const rig = await rigOf({ padding: undefined });
    const { adapter, state, llm } = rig;
    state.behave = () => { throw new Error('the gate asks nothing: the verdict is in the log'); };
    const { agent } = await rig.session('inner-interval', { inner: true, file, turns: 1 });
    const mains = () => requestsOf(adapter, 'main').filter(request => request.sessionId === agent.session.id).length;
    while (mains() < BUCKET_SCORE_INTERVAL_CALLS) await turnOf(agent, llm, 'a plain turn');
    assert.equal(scoresOf(adapter, agent.session).length, 0, 'the interval ends at the next step');
    const alertSeq = rig.plant(agent.session);
    appendPluginRecord(agent.session, INNER_CALL_RECORD_TYPE, {
      v: 1, purpose: 'handoff-gate', selection: ROUTE, input: { throughSeq: agent.session.seq - 1, headerSeq: null, tail: { role: 'user', content: [] } }, stream: [], endedAt: 0, gateVerdict: { alertSeq, decision: 'HANDOFF' },
    });
    const from = adapter.requests.length;
    await turnOf(agent, llm, 'the step that takes the calibration');
    assert.deepEqual(kindsFrom(adapter, agent.session, from), ['score', 'summary', 'main'], 'one calibration, ahead of the summary');
    assert.equal(entriesOf(agent.session).length, 1);
    console.log(JSON.stringify({ kinds: kindsFrom(adapter, agent.session, from) }));
    await rig.ctx.fiber.dispose();
  },

  // The switch is read again once the calibration is back, ahead of the summary: turned off while the calibration's request is out, the quote the gate triggered keeps its seal, a recovered handoff's step goes the path of one that began with the switch off and a session outside the mode adds no entry, the verdict and the calibration standing; on again, the next step goes on from the log with no second calibration.
  async 'inject-calibration-switch-off'() {
    const file = join(ROOT, 'held.txt');
    writeFileSync(file, 'line one\nline two\n');
    const rig = await rigOf();
    const { adapter, state, llm } = rig;
    const offWhileAsked = async () => {
      await rig.save({ autoHandoff: false });
      return 'null';
    };
    const evidence = {};
    const scoredCalls = session => typed(session, INNER_CALL_RECORD_TYPE).filter(isScoredCall).length;
    const noGate = () => { throw new Error('the gate asks no more of a verdict it holds'); };

    // The step the gate hands off: the quote that triggered it seals as it was.
    {
      state.behave = () => 'DO HANDOFF';
      const { agent, alertSeq } = await rig.session('quote', { inner: true, file, turns: SEAL_TURNS - 1 });
      state.score = offWhileAsked;
      const from = adapter.requests.length;
      await turnOf(agent, llm, 'the step whose calibration waits');
      state.score = () => 'null';
      assert.deepEqual(kindsFrom(adapter, agent.session, from), ['gate', 'score', 'summary', 'main']);
      assert.deepEqual(verdictsOf(agent.session).map(event => event.data.gateVerdict), [{ alertSeq, decision: 'HANDOFF' }], 'the verdict stands');
      assert.equal(scoredCalls(agent.session), 1, 'the calibration stands');
      assert.equal(carriersOf(agent.session).length, 1, 'the quote\'s seal is made as it was');
      assert.equal(summaryAttempts(agent.session).at(-1).data.quote === undefined, false, 'the summary is the quote\'s');
      assert.equal(typed(agent.session, INNER_END_RECORD_TYPE).filter(isSummarizedEnd).length, 0, 'no summary of the handoff');
      assert.equal(entriesOf(agent.session).length, 0, 'no entry');
      await rig.save({ autoHandoff: true });
      state.behave = noGate;
      const next = adapter.requests.length;
      await turnOf(agent, llm, 'the next message with the switch on');
      assert.deepEqual(kindsFrom(adapter, agent.session, next), ['summary', 'main'], 'the summary alone, then the step with the entry');
      assert.equal(scoredCalls(agent.session), 1, 'no second calibration');
      assert.equal(typed(agent.session, INNER_END_RECORD_TYPE).filter(isSummarizedEnd).length, 1);
      assert.equal(entriesOf(agent.session).length, 1);
      evidence.quote = kindsFrom(adapter, agent.session, from);
    }

    // A recovered handoff's step: the calibration is its first action. Turned off while it is out, the step goes the path of one that began with the switch off: the quote the source triggers seals, and the handoff's summary does not begin.
    {
      const recovered = async (label) => {
        state.behave = () => 'DO HANDOFF';
        const { agent } = await rig.session(label, { inner: true, file, turns: SEAL_TURNS - 1 });
        const restore = cancelOn(agent, isVerdict);
        const at = agent.session.seq;
        await turnOf(agent, llm, 'the step whose verdict is cancelled');
        restore();
        assert.ok(abortedAt(agent, at));
        state.behave = noGate;
        return agent;
      };
      const began = await recovered('recovered-off');
      await rig.save({ autoHandoff: false });
      const first = adapter.requests.length;
      await turnOf(began, llm, 'the step that began with the switch off');
      await rig.save({ autoHandoff: true });
      const ordinary = kindsFrom(adapter, began.session, first);
      assert.equal(carriersOf(began.session).length, 1, 'a step that began with the switch off seals');

      const agent = await recovered('recovered');
      state.score = offWhileAsked;
      const from = adapter.requests.length;
      await turnOf(agent, llm, 'the step whose calibration waits');
      state.score = () => 'null';
      assert.deepEqual(kindsFrom(adapter, agent.session, from), ['score', ...ordinary], 'the calibration, then the ordinary path');
      assert.equal(carriersOf(agent.session).length, 1, 'the quote seals');
      assert.equal(scoredCalls(agent.session), 1, 'the calibration stands');
      assert.equal(typed(agent.session, INNER_END_RECORD_TYPE).filter(isSummarizedEnd).length, 0, 'no summary of the handoff');
      assert.equal(entriesOf(agent.session).length, 0, 'no entry');
      await rig.save({ autoHandoff: true });
      const next = adapter.requests.length;
      await turnOf(agent, llm, 'the next message with the switch on');
      assert.deepEqual(kindsFrom(adapter, agent.session, next), ['summary', 'main'], 'the summary alone, then the step with the entry');
      assert.equal(scoredCalls(agent.session), 1, 'no second calibration');
      assert.equal(entriesOf(agent.session).length, 1);
      evidence.recovered = { ordinary, window: kindsFrom(adapter, agent.session, from) };
    }

    // Outside the mode the entry is the action after the calibration.
    {
      state.behave = () => 'DO HANDOFF';
      const { agent } = await rig.session('plain', { inner: false, file, turns: 2 });
      state.score = offWhileAsked;
      const from = adapter.requests.length;
      await turnOf(agent, llm, 'the step whose calibration waits');
      state.score = () => 'null';
      assert.deepEqual(kindsFrom(adapter, agent.session, from), ['gate', 'score', 'main']);
      assert.equal(scoredCalls(agent.session), 1, 'the calibration stands');
      assert.equal(entriesOf(agent.session).length, 0, 'no entry');
      await rig.save({ autoHandoff: true });
      state.behave = noGate;
      const next = adapter.requests.length;
      await turnOf(agent, llm, 'the next message with the switch on');
      assert.deepEqual(kindsFrom(adapter, agent.session, next), ['main'], 'the entry alone');
      assert.equal(scoredCalls(agent.session), 1, 'no second calibration');
      assert.equal(entriesOf(agent.session).length, 1);
      evidence.plain = kindsFrom(adapter, agent.session, from);
    }
    console.log(JSON.stringify(evidence));
    await rig.ctx.fiber.dispose();
  },

  // The handoff's progress is the log's own: a session read cold from the log as saved takes the calibration a verdict still owes before its summary and entry, and not the one whose record stands.
  async 'inject-calibration-cold'() {
    const file = join(ROOT, 'held.txt');
    writeFileSync(file, 'line one\nline two\n');
    let rig = await rigOf();
    const sessions = [];
    for (const inner of [true, false]) {
      for (const through of ['verdict', 'calibration']) {
        rig.state.behave = () => 'DO HANDOFF';
        const { agent } = await rig.session(`${inner ? 'inner' : 'plain'}-${through}`, { inner, file, turns: inner ? SEAL_TURNS - 1 : 2 });
        const restore = cancelOn(agent, through === 'verdict' ? isVerdict : isScoredCall);
        await turnOf(agent, rig.llm, 'the step that is cancelled');
        restore();
        sessions.push({ id: agent.session.id, inner, through });
        await rig.ctx.sessions.flush(agent.session);
      }
    }
    await rig.ctx.fiber.dispose();

    rig = await rigOf();
    const evidence = {};
    for (const { id, inner, through } of sessions) {
      const resumed = (await rig.ctx.agents.resume({ resumeSessionId: id, agentOptions: ROUTE })).agent;
      await untilLive(rig.call, id);
      rig.state.behave = () => { throw new Error('the gate asks no more of a verdict it holds'); };
      const from = rig.adapter.requests.length;
      await turnOf(resumed, rig.llm, 'the first message after the restart');
      const expected = through === 'verdict' ? (inner ? ['score', 'summary', 'main'] : ['score', 'main']) : (inner ? ['summary', 'main'] : ['main']);
      assert.deepEqual(kindsFrom(rig.adapter, resumed.session, from), expected, `${inner ? 'inner' : 'plain'} behind the ${through}`);
      assert.equal(entriesOf(resumed.session).length, 1);
      assert.equal(typed(resumed.session, INNER_CALL_RECORD_TYPE).filter(isScoredCall).length, 1);
      evidence[`${inner ? 'inner' : 'plain'} ${through}`] = kindsFrom(rig.adapter, resumed.session, from);
    }
    console.log(JSON.stringify(evidence));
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
