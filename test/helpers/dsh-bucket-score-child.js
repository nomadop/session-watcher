// test/helpers/dsh-bucket-score-child.js — the bucket score calibration of the shipped host entry over the real DSH loop (`dsh-shipped-loop.js`), run in a fresh Node process by `test/dsh.bucket-score.integration.test.js`.
// The process starts with `HOME`, `DSH_HOME` and `TMPDIR` inside the fixture the parent made. A scenario that fails an assertion exits non-zero with it on stderr; what it writes to stdout is the evidence the case reports.
// The model's tool calls go through the real tool runtime inside the loop, one directive per turn, and the session is kept in the JSONL persistence under the fixture so that a second and a third mount read it cold.
import assert from 'node:assert/strict';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { BUCKET_SCORE_INTERVAL_CALLS } from '../../dsh/src/bucket-score.js';
import { renderResourceList } from '../../lib/resource-list.js';
import { mountShippedLoop, settled, turnOf, untilLive } from './dsh-shipped-loop.js';

const [scenario] = process.argv.slice(2);
const ROOT = realpathSync(process.env.TMPDIR);
const ROUTE = { provider: 'mock', model: 'score-model' };
const SKILL = 'sw-explain';
const SKILL_KEY = `skill:${SKILL}`;

const lines = (label, count) => Array.from({ length: count }, (_, index) => `${label} line ${index + 1}`);
const textOf = rows => `${rows.join('\n')}\n`;
const textsIn = message => (message.content ?? []).filter(block => block.type === 'text').map(block => block.text).join('\n');

// A turn whose user text is `tool:<name> <arguments>` makes the model call that tool once with the text after the name as its raw arguments, then answer; any other turn is answered with text.
function reply(n, options) {
  const asked = options.messages.at(-1)?.role === 'user' ? options.messages.findLast(message => message.source?.kind === 'user') : undefined;
  const match = /^tool:(\w+) (.*)$/s.exec(textsIn(asked ?? {}));
  return match === null ? `reply ${n}` : { toolCalls: [{ id: `call-${n}`, name: match[1], arguments: match[2] }] };
}

// The main calls a session's log holds: each committed assistant message, whatever its usage says.
const callsIn = agent => agent.session.snapshotEvents().filter(event => event.type === 'assistant/message').length;
const scoreRequests = adapter => adapter.requests.filter(request => request.kind === 'score');

const SCENARIOS = {
  // A session whose files and skill the model has read, run as the switch is off, then mounted again and resumed from its log with the switch on and calibrated once the interval has passed since the log was read, the request it sends over the same route and the history the next main request carries and the reply it gets applied, and a third mount that reads the session cold and holds the scored tiers.
  async 'calibrates-in-loop'() {
    const dir = join(ROOT, 'scores');
    mkdirSync(dir, { recursive: true });
    const [a, b] = ['a.txt', 'b.txt'].map(file => join(dir, file));
    writeFileSync(a, textOf(lines('alpha', 8)));
    writeFileSync(b, textOf(lines('bravo', 8)));
    const mount = settings => mountShippedLoop({ tools: true, skills: true, persistence: true, settings, reply, score: () => 'null' });

    // The switch is off: the interval passes and no request is made.
    let rig = await mount({});
    const agent = await rig.harness.create(`calibration-${Date.now().toString(16)}`, ROUTE, { cwd: dir });
    const sessionId = agent.session.id;
    await untilLive(rig.call, sessionId);
    await turnOf(agent, rig.llm, `tool:read ${JSON.stringify({ file_path: a })}`);
    await turnOf(agent, rig.llm, `tool:read ${JSON.stringify({ file_path: b })}`);
    await turnOf(agent, rig.llm, `tool:skill ${JSON.stringify({ name: SKILL })}`);
    while (callsIn(agent) < 2 * BUCKET_SCORE_INTERVAL_CALLS + 2) await turnOf(agent, rig.llm, 'a plain turn');
    assert.deepEqual(scoreRequests(rig.adapter), [], 'a switch that is off makes no request');
    const tiersOf = async (call) => {
      const { payload: { candidates } } = (await call('score-candidates', { sessionId })).value;
      return Object.fromEntries(candidates.map(({ key, tier }) => [key, tier]));
    };
    const bDefaultOf = async call => (await call('buckets', { sessionId })).value.payload.bDefault;
    assert.deepEqual(await tiersOf(rig.call), { [a]: 'A', [b]: 'A', [SKILL_KEY]: 'N' });
    const before = await bDefaultOf(rig.call);
    const loggedCalls = callsIn(agent);
    await rig.ctx.fiber.dispose();

    // The switch is on and the session is read from its log: its calls so far are where the counting starts, so it takes the interval from here to the first request.
    const answers = [JSON.stringify({ scores: { [a]: 'R', [SKILL_KEY]: 'A' }, others: 'N' })];
    rig = await mountShippedLoop({ tools: true, skills: true, persistence: true, settings: { bucketScoreCalibration: true }, reply, score: () => answers.shift() ?? 'null' });
    const resumed = (await rig.ctx.agents.resume({ resumeSessionId: sessionId, agentOptions: ROUTE })).agent;
    await untilLive(rig.call, sessionId);
    assert.equal(callsIn(resumed), loggedCalls);
    while (callsIn(resumed) < loggedCalls + BUCKET_SCORE_INTERVAL_CALLS) {
      await turnOf(resumed, rig.llm, 'a plain turn');
      assert.deepEqual(scoreRequests(rig.adapter), [], `no request before the interval has passed (${callsIn(resumed) - loggedCalls} calls since the read)`);
    }
    const mainsBefore = rig.adapter.requests.filter(request => request.kind === 'main').length;
    await turnOf(resumed, rig.llm, 'the turn the checkpoint falls in');
    assert.equal(scoreRequests(rig.adapter).length, 1, 'one request at the checkpoint');
    const [request] = scoreRequests(rig.adapter);
    assert.deepEqual([request.sessionId, request.provider, request.model], [sessionId, ROUTE.provider, ROUTE.model], 'the request takes the route of the step');
    const next = rig.adapter.requests.filter(request => request.kind === 'main')[mainsBefore];
    // The request is the active history, the message the step took and the tail; the step's own request opens with the first two.
    const prefix = request.messages.slice(0, -1);
    const [carried] = prefix.slice(-1);
    assert.deepEqual([carried.role, textsIn(carried)], ['user', 'the turn the checkpoint falls in'], 'the request carries the message the step took after the history and before its tail');
    assert.deepEqual(next.messages.slice(0, prefix.length), prefix, 'the request carries the active history and that message as the step\'s own request opens with them');
    const tail = textsIn(request.messages.at(-1));
    // Each is one line as the shared list writes it, a file from the session's working directory, its tier as the column.
    const tailLines = tail.split('\n');
    for (const [key, column] of [[a, 'A'], [b, 'A'], [SKILL_KEY, 'N']]) {
      const { files, skills } = renderResourceList([{ key, column }], { cwd: dir });
      assert.ok(tailLines.includes([...files, ...skills][0]), `the tail lists ${key}`);
    }
    assert.equal(tail.includes(dir), false, 'a file under the working directory is written from it');

    // The reply is applied: the keys it names take its tiers and every other the `others`, the baseline moves, and the turn went on to its own answer.
    assert.deepEqual(await tiersOf(rig.call), { [a]: 'R', [b]: 'N', [SKILL_KEY]: 'A' });
    const after = await bDefaultOf(rig.call);
    assert.notEqual(after, before, 'the baseline is the scored one');
    assert.equal(resumed.session.snapshotEvents().findLast(event => event.type === 'assistant/message').data.message.content.some(block => block.type === 'text' && block.text.startsWith('reply')), true);
    await rig.ctx.fiber.dispose();

    // A third mount reads the session cold, in the same epoch: the scored tiers and the baseline are back, and no request was made for it.
    rig = await mountShippedLoop({ tools: true, skills: true, persistence: true, settings: { bucketScoreCalibration: true }, reply, score: () => 'null' });
    await settled(rig.call, 'status', sessionId);
    assert.deepEqual(await tiersOf(rig.call), { [a]: 'R', [b]: 'N', [SKILL_KEY]: 'A' }, 'the cold read holds the scored tiers');
    assert.equal(await bDefaultOf(rig.call), after, 'and the scored baseline');
    assert.deepEqual(scoreRequests(rig.adapter), []);
    console.log(JSON.stringify({ loggedCalls, callsAtCheckpoint: callsIn(resumed), before, after }));
    await rig.ctx.fiber.dispose();
  },

  // The reply the model gives decides the score through the real Engine: a null, a command envelope that is invalid (an others outside the tier vocabulary, an extra key, no scores, a reply that is no JSON) and a batch the score refuses whole (an unknown key, an invalid tier, an own __proto__ key) each leave the tiers and the baseline as they were with the turn going on to its own answer, each ending as its own outcome; an empty scores with others N sets the whole bucket to N, a sparse one sets the keys it names and every other to what its others says, and without others the keys it leaves out keep their tier.
  async 'replies-through-the-score'() {
    const dir = join(ROOT, 'replies');
    mkdirSync(dir, { recursive: true });
    const [a, b] = ['a.txt', 'b.txt'].map(file => join(dir, file));
    writeFileSync(a, textOf(lines('alpha', 8)));
    writeFileSync(b, textOf(lines('bravo', 8)));
    const answers = [];
    const { ctx, call, harness, llm, adapter } = await mountShippedLoop({ tools: true, skills: true, settings: { bucketScoreCalibration: true }, reply, score: () => answers.shift() ?? 'null' });
    const agent = await harness.create(`replies-${Date.now().toString(16)}`, ROUTE, { cwd: dir });
    const sessionId = agent.session.id;
    await untilLive(call, sessionId);
    await turnOf(agent, llm, `tool:read ${JSON.stringify({ file_path: a })}`);
    await turnOf(agent, llm, `tool:read ${JSON.stringify({ file_path: b })}`);
    await turnOf(agent, llm, `tool:skill ${JSON.stringify({ name: SKILL })}`);
    const tiers = async () => {
      const { payload: { candidates } } = (await call('score-candidates', { sessionId })).value;
      return Object.fromEntries(candidates.map(({ key, tier }) => [key, tier]));
    };
    const readings = async () => ({ tiers: await tiers(), bDefault: (await call('buckets', { sessionId })).value.payload.bDefault });
    const statuses = async () => (await call('inner-monitor', { sessionId })).value.scores.map(({ status }) => status);
    // The attempt `answer` is given to, reached by plain turns, and what the session reads after it, beside the status its row ended as.
    const attempt = async (label, answer) => {
      const before = scoreRequests(adapter).length;
      answers.push(answer);
      for (let turns = 0; scoreRequests(adapter).length === before; turns += 1) {
        assert.ok(turns <= BUCKET_SCORE_INTERVAL_CALLS + 2, `${label}: no request within the interval`);
        await turnOf(agent, llm, `a plain turn of ${label}`);
      }
      assert.equal(scoreRequests(adapter).length, before + 1, `${label}: one request`);
      const answered = agent.session.snapshotEvents().findLast(event => event.type === 'assistant/message').data.message.content.some(block => block.type === 'text' && block.text.startsWith('reply'));
      assert.equal(answered, true, `${label}: the turn went on to its own answer`);
      const ended = await statuses();
      assert.equal(ended.length, before + 1, `${label}: one row`);
      return { ...await readings(), status: ended.at(-1) };
    };
    const start = await readings();
    assert.deepEqual(start.tiers, { [a]: 'A', [b]: 'A', [SKILL_KEY]: 'N' });
    const refused = {
      'a null': ['null', 'unscored'],
      'an unknown key': [JSON.stringify({ scores: { '/work/nope.js': 'A', [a]: 'R' }, others: 'N' }), 'rejected'],
      'an invalid tier': [JSON.stringify({ scores: { [a]: 'include' }, others: 'N' }), 'rejected'],
      'an invalid tier beside a skill at R': [JSON.stringify({ scores: { [SKILL_KEY]: 'R', [a]: 'include' }, others: 'N' }), 'rejected'],
      'an own __proto__ key': [`{"scores":{"__proto__":"N","${a}":"N"},"others":"N"}`, 'rejected'],
      'an others outside the tier vocabulary': [JSON.stringify({ scores: { [a]: 'N' }, others: 'X' }), 'invalid'],
      'an others of null': [JSON.stringify({ scores: { [a]: 'N' }, others: null }), 'invalid'],
      'an extra key': [JSON.stringify({ scores: { [a]: 'N' }, others: 'N', notes: {} }), 'invalid'],
      'no scores': [JSON.stringify({ others: 'N' }), 'invalid'],
      'a reply in a code fence': [`\`\`\`json\n${JSON.stringify({ scores: { [a]: 'N' }, others: 'N' })}\n\`\`\``, 'invalid'],
    };
    for (const [label, [answer, status]] of Object.entries(refused)) {
      const read = await attempt(label, answer);
      assert.deepEqual({ tiers: read.tiers, bDefault: read.bDefault }, start, `${label}: the tiers and the baseline stand`);
      assert.equal(read.status, status, `${label}: the row ends as ${status}`);
    }
    const cleared = await attempt('an empty scores', '{"scores":{},"others":"N"}');
    assert.deepEqual(cleared.tiers, { [a]: 'N', [b]: 'N', [SKILL_KEY]: 'N' }, 'an empty scores with others N sets the whole bucket to N');
    assert.ok(cleared.bDefault < start.bDefault, 'and the baseline with it');
    const sparse = await attempt('a sparse reply', JSON.stringify({ scores: { [b]: 'S', [SKILL_KEY]: 'A' }, others: 'N' }));
    assert.deepEqual(sparse.tiers, { [a]: 'N', [b]: 'S', [SKILL_KEY]: 'A' }, 'a sparse reply sets the keys it names and every other to its others');
    assert.notEqual(sparse.bDefault, cleared.bDefault);
    // An others R: the file it leaves out is taken from N to R, the skill that was at A is reset to N, and the key named keeps its own tier over it.
    const toR = await attempt('others R', JSON.stringify({ scores: { [b]: 'A' }, others: 'R' }));
    assert.deepEqual(toR.tiers, { [a]: 'R', [b]: 'A', [SKILL_KEY]: 'N' }, 'others R sets a file to R, resets an A skill to N, and an explicit score wins');
    // No others: the keys the reply leaves out keep their tier, a file at R among them, which is no default of a file.
    const named = await attempt('a reply with no others', JSON.stringify({ scores: { [SKILL_KEY]: 'A' } }));
    assert.deepEqual(named.tiers, { [a]: 'R', [b]: 'A', [SKILL_KEY]: 'A' }, 'without others only the named key moves');
    assert.equal(named.status, 'applied');
    // An S named for the A skill resets it, beside an others S that the files take.
    const toS = await attempt('others S', JSON.stringify({ scores: { [SKILL_KEY]: 'S' }, others: 'S' }));
    assert.deepEqual(toS.tiers, { [a]: 'S', [b]: 'S', [SKILL_KEY]: 'N' }, 'a skill named at S counts at N, and others S sets the files it leaves out');
    // An others A takes what was not at A to A, the skill included, and an explicit N stays.
    const toA = await attempt('others A', JSON.stringify({ scores: { [a]: 'N' }, others: 'A' }));
    assert.deepEqual(toA.tiers, { [a]: 'N', [b]: 'A', [SKILL_KEY]: 'A' }, 'others A takes the resources left out from S and N to A, and an explicit N wins');
    // A reply that changes nothing is its own outcome.
    const same = await attempt('a repeat', JSON.stringify({ scores: { [a]: 'N' }, others: 'A' }));
    assert.deepEqual(same.tiers, toA.tiers);
    assert.equal(same.status, 'unchanged');
    console.log(JSON.stringify({ attempts: scoreRequests(adapter).length, start: start.bDefault, cleared: cleared.bDefault, sparse: sparse.bDefault, toA: toA.bDefault }));
    await ctx.fiber.dispose();
  },

  // SW Events reads the changed tiers, file and skill tokens counted in the baseline, and position from the calibration's own apply, live or cold.
  async 'shows-the-calibration'() {
    const dir = join(ROOT, 'events');
    mkdirSync(dir, { recursive: true });
    const [a, b] = ['a.txt', 'b.txt'].map(file => join(dir, file));
    writeFileSync(a, textOf(lines('alpha', 8)));
    writeFileSync(b, textOf(lines('bravo', 8)));
    const answers = [];
    const mount = () => mountShippedLoop({ tools: true, skills: true, persistence: true, settings: { bucketScoreCalibration: true }, reply, score: () => answers.shift() ?? 'null' });
    let rig = await mount();
    const agent = await rig.harness.create(`events-${Date.now().toString(16)}`, ROUTE, { cwd: dir });
    const sessionId = agent.session.id;
    await untilLive(rig.call, sessionId);
    await turnOf(agent, rig.llm, `tool:read ${JSON.stringify({ file_path: a })}`);
    await turnOf(agent, rig.llm, `tool:read ${JSON.stringify({ file_path: b })}`);
    await turnOf(agent, rig.llm, `tool:skill ${JSON.stringify({ name: SKILL })}`);
    const monitor = async (call, endpoint, address = {}) => {
      const answer = await call(endpoint, { sessionId, ...address });
      assert.equal(answer.ok, true, JSON.stringify(answer));
      return answer.value;
    };
    const readings = async (call) => {
      const { payload: { dead, paths, skills } } = (await call('buckets', { sessionId })).value;
      return {
        dead,
        files: paths.reduce((sum, { bContribution }) => sum + bContribution, 0),
        skills: skills.reduce((sum, { bContribution }) => sum + bContribution, 0),
        u: (await call('status', { sessionId })).value.payload.u,
      };
    };
    assert.deepEqual((await monitor(rig.call, 'inner-monitor')).scores, [], 'a session not calibrated yet lists no score');

    const proposal = { scores: { [a]: 'R', [SKILL_KEY]: 'A' }, others: 'N' };
    const batch = { [a]: 'R', [b]: 'N', [SKILL_KEY]: 'A' };
    answers.push(JSON.stringify(proposal));
    let before;
    let callsAtStart;
    for (let turns = 0; scoreRequests(rig.adapter).length === 0; turns += 1) {
      assert.ok(turns <= BUCKET_SCORE_INTERVAL_CALLS + 2, 'no request within the interval');
      before = await readings(rig.call);
      callsAtStart = callsIn(agent);
      await turnOf(agent, rig.llm, 'a plain turn');
    }
    const previewed = (await rig.call('preview', { sessionId, scores: batch })).value.payload.scenario;
    const after = await readings(rig.call);
    assert.ok(before.dead > 0 && before.files > 0 && before.skills === 0 && after.skills > 0, 'the fixture distinguishes the dead, files, and skills');
    assert.equal(before.u !== null, true, 'the position was readable before the calibration');

    const { scores } = await monitor(rig.call, 'inner-monitor');
    assert.equal(scores.length, 1, 'one row for the one request');
    const [row] = scores;
    assert.deepEqual([row.status, row.calls, row.epoch], ['applied', callsAtStart, 0]);
    assert.deepEqual(row.change.tiers.map(({ key, from, to }) => ({ key, from, to })).sort((x, y) => x.key.localeCompare(y.key)), [
      { key: a, from: 'A', to: 'R' }, { key: b, from: 'A', to: 'N' }, { key: SKILL_KEY, from: 'N', to: 'A' },
    ].sort((x, y) => x.key.localeCompare(y.key)), 'the tiers the apply changed, the key the reply left to others among them');
    const resourceTokens = { before: before.files + before.skills, after: after.files + after.skills };
    assert.deepEqual(row.change.resources, resourceTokens, 'the readout counts the files and skills in the baseline, without the dead');
    assert.equal(previewed.u, before.u, 'the position stays where it was in this session');
    assert.deepEqual(row.change.u, { before: before.u, after: before.u }, 'recorded position readings are shown even when equal');
    assert.equal(row.call.state, 'received');
    assert.deepEqual(row.call.usage, { input: 1000, output: 4, cacheRead: 0, cacheWrite: 0 });

    const [request] = scoreRequests(rig.adapter);
    const detail = await monitor(rig.call, 'inner-monitor/score', { score: row.id });
    assert.deepEqual(detail.request.options, { provider: ROUTE.provider, model: ROUTE.model, purpose: 'bucket-score', sessionId });
    assert.equal(detail.request.messages.count, request.messages.length - 1, 'the request\'s history is counted without the tail');
    assert.equal(textsIn(detail.request.messages.tail), textsIn(request.messages.at(-1)), 'and its tail is whole');
    assert.equal(detail.response.blocks.map(block => block.text).join(''), JSON.stringify(proposal));
    assert.deepEqual(detail.usage.folded, { input: 1000, output: 4, cacheRead: 0, cacheWrite: 0 });
    assert.deepEqual(detail.row.change, row.change);
    await rig.ctx.fiber.dispose();

    // A cold read of the same session: the row and the detail come from the log alone.
    rig = await mount();
    await settled(rig.call, 'status', sessionId);
    const cold = await monitor(rig.call, 'inner-monitor');
    assert.deepEqual(cold.scores, scores, 'the cold list is the live one');
    assert.deepEqual(await monitor(rig.call, 'inner-monitor/score', { score: row.id }), detail, 'and so is the cold detail');
    assert.equal(scoreRequests(rig.adapter).length, 0, 'no request was made for the read');
    console.log(JSON.stringify({ id: row.id, calls: row.calls, resources: row.change.resources, u: row.change.u }));
    await rig.ctx.fiber.dispose();
  },

  // While the calibration switch is on, only the agent's scoring tools are refused. A user write while a request is out is no part of the change the calibration records.
  async 'closes-the-row-it-opened'() {
    const dir = join(ROOT, 'pending');
    mkdirSync(dir, { recursive: true });
    const [a, b] = ['a.txt', 'b.txt'].map(file => join(dir, file));
    writeFileSync(a, textOf(lines('alpha', 8)));
    writeFileSync(b, textOf(lines('bravo', 8)));
    const answers = [];
    let gate = null;
    const { ctx, call, harness, llm, adapter } = await mountShippedLoop({
      tools: true, skills: true, settings: { bucketScoreCalibration: true }, reply,
      score: async () => {
        await gate?.promise;
        return answers.shift() ?? 'null';
      },
    });
    const agent = await harness.create(`pending-${Date.now().toString(16)}`, ROUTE, { cwd: dir });
    const sessionId = agent.session.id;
    await untilLive(call, sessionId);
    const scoresOf = async () => (await call('inner-monitor', { sessionId })).value.scores;
    const readings = async () => {
      const { payload: { candidates } } = (await call('score-candidates', { sessionId })).value;
      const { payload: { paths, skills } } = (await call('buckets', { sessionId })).value;
      return {
        tiers: Object.fromEntries(candidates.map(({ key, tier }) => [key, tier])),
        resources: [...paths, ...skills].reduce((sum, { bContribution }) => sum + bContribution, 0),
      };
    };
    await turnOf(agent, llm, `tool:read ${JSON.stringify({ file_path: a })}`);
    await turnOf(agent, llm, `tool:read ${JSON.stringify({ file_path: b })}`);
    await turnOf(agent, llm, `tool:skill ${JSON.stringify({ name: SKILL })}`);

    assert.equal((await call('user-overrides', { sessionId, scores: { [a]: 'S' } })).ok, true);
    const toolResult = async (name, args) => {
      const before = agent.session.seq;
      await turnOf(agent, llm, `tool:${name} ${JSON.stringify(args)}`);
      return agent.session.snapshotEvents().slice(before).findLast(event => event.type === 'tool/result').data.message;
    };
    const refused = [
      await toolResult('get_score_candidates', {}),
      await toolResult('apply_scores', { scores: { [a]: 'A' }, others: 'N' }),
    ];
    assert.deepEqual(refused.map(result => result.isError), [true, true]);
    for (const result of refused) assert.match(textsIn(result), /automatic resource scoring is enabled.*skip.*do not retry.*current resource tiers/i);
    assert.deepEqual((await readings()).tiers, { [a]: 'S', [b]: 'A', [SKILL_KEY]: 'N' });
    assert.deepEqual([scoreRequests(adapter).length, await scoresOf()], [0, []]);

    // Held, the request is one row generating, and its detail is the request as it went.
    const proposal = { scores: { [a]: 'R', [SKILL_KEY]: 'A' }, others: 'N' };
    gate = Promise.withResolvers();
    answers.push(JSON.stringify(proposal));
    const drive = async () => {
      for (let turns = 0; scoreRequests(adapter).length === (drive.asked ?? 0); turns += 1) {
        assert.ok(turns <= BUCKET_SCORE_INTERVAL_CALLS + 2, 'no request within the interval');
        await turnOf(agent, llm, 'a plain turn');
      }
    };
    const untilRow = async (count) => {
      for (let waited = 0; waited < 5_000; waited += 20) {
        const rows = await scoresOf();
        if (rows.length === count) return rows;
        await new Promise(resolve => setTimeout(resolve, 20));
      }
      return assert.fail(`no ${count} row`);
    };
    const driving = drive();
    const [pending] = await untilRow(1);
    assert.deepEqual([pending.status, pending.endedAt, pending.change], ['generating', null, null]);
    const live = (await call('inner-monitor/score', { sessionId, score: pending.id })).value;
    assert.deepEqual([live.row.status, live.request.options.purpose], ['generating', 'bucket-score']);

    // A write of the user's meanwhile: the reading the calibration's apply starts from is after it.
    assert.equal((await call('user-overrides', { sessionId, scores: { [b]: 'N' } })).ok, true);
    const meanwhile = await readings();
    gate.resolve();
    await driving;
    const [closed] = await untilRow(1);
    assert.deepEqual([closed.id, closed.status], [pending.id, 'applied'], 'the same row, closed');
    const after = await readings();
    assert.deepEqual(closed.change.tiers.map(({ key, from, to }) => ({ key, from, to })).sort((x, y) => x.key.localeCompare(y.key)), [
      { key: a, from: 'S', to: 'R' }, { key: SKILL_KEY, from: 'N', to: 'A' },
    ].sort((x, y) => x.key.localeCompare(y.key)), 'only what the calibration\'s own apply moved');
    assert.deepEqual(closed.change.resources, { before: meanwhile.resources, after: after.resources });

    const prepared = await toolResult('prepare_handoff', { summary: 'Use the tiers already in force.' });
    assert.equal(prepared.isError, false);
    const handoff = JSON.parse(textsIn(prepared));
    assert.deepEqual([handoff.status, handoff.kept_paths], ['ready', 1], 'the file now at N stays out');

    // Stop lands while a request is out and the reply is held: the turn's own end follows what the request comes to, and no main request follows it.
    const stopped = async (count, running) => {
      const row = (await untilRow(count)).at(-1);
      assert.equal(row.status, 'generating');
      const at = agent.session.seq;
      const requestsAt = adapter.requests.length;
      agent.cancel({ kind: 'user' }, { keepInbox: true });
      assert.deepEqual(await readings(), after, 'nothing is applied while the reply is held');
      assert.ok(!agent.session.snapshotEvents().slice(at).some(event => event.type === 'turn/end'));
      gate.resolve();
      await running;
      const [scoreEnd, end] = agent.session.snapshotEvents().slice(at).filter(event => ['plugin:session-watcher/inner-end', 'turn/end'].includes(event.type));
      assert.equal(end.data.reason.kind, 'aborted');
      assert.deepEqual(adapter.requests.slice(requestsAt), [], 'no main request follows the calibration');
      return { row, outcome: scoreEnd.data.outcome };
    };

    // The request of a step that took the user's message carries it, so Stop ends the request cancelled and applies nothing.
    drive.asked = 1;
    gate = Promise.withResolvers();
    answers.push(JSON.stringify({ scores: { [a]: 'N' }, others: 'N' }));
    const cancelled = await stopped(2, drive());
    assert.equal(cancelled.outcome, 'cancelled');
    assert.deepEqual(await readings(), after, 'the cancelled reply is not applied');

    // The request of the second step of a turn took no message, so it is settled whatever the user does and its reply is applied before the turn ends.
    const aligned = cancelled.row.calls + BUCKET_SCORE_INTERVAL_CALLS - 1;
    while (callsIn(agent) < aligned) await turnOf(agent, llm, 'a plain turn');
    assert.deepEqual([callsIn(agent), scoreRequests(adapter).length], [aligned, 2], 'the clock is one call short of the third request');
    gate = Promise.withResolvers();
    answers.push(JSON.stringify({ scores: { [a]: 'N' }, others: 'N' }));
    const settled = await stopped(3, turnOf(agent, llm, 'tool:get_score_candidates {}'));
    assert.equal(settled.outcome, 'applied');
    assert.deepEqual((await readings()).tiers, { [a]: 'N', [b]: 'N', [SKILL_KEY]: 'N' });
    const rows = await scoresOf();
    assert.deepEqual(rows.map(({ id, status }) => [id, status]), [[pending.id, 'applied'], [cancelled.row.id, 'cancelled'], [settled.row.id, 'applied']]);
    console.log(JSON.stringify({ rows: rows.map(({ id, status, calls }) => ({ id, status, calls })) }));
    await ctx.fiber.dispose();
  },

  // A subagent is a session of its own with a count of its own: it makes its request at the interval of its own calls whatever its parent has taken, and the parent's count is not moved by the child's calls.
  async 'subagent-counts-alone'() {
    const dir = join(ROOT, 'subagent');
    mkdirSync(dir, { recursive: true });
    const file = join(dir, 'a.txt');
    writeFileSync(file, textOf(lines('alpha', 8)));
    // A user text `chain:<k>` makes the session call `read` until its k-th call and answer with the next.
    const chain = (n, options) => {
      const asked = options.messages.filter(message => message.role === 'user').map(textsIn).join('\n');
      const limit = Number(/chain:(\d+)/.exec(asked)?.[1]);
      return Number.isInteger(limit) ? (n < limit ? { toolCalls: [{ id: `call-${n}`, name: 'read', arguments: JSON.stringify({ file_path: file }) }] } : `reply ${n}`) : reply(n, options);
    };
    const { ctx, call, harness, llm, adapter } = await mountShippedLoop({ tools: true, subagents: true, settings: { bucketScoreCalibration: true }, reply: chain, score: () => 'null' });
    const parent = await harness.create(`parent-${Date.now().toString(16)}`, ROUTE, { cwd: dir });
    await untilLive(call, parent.session.id);
    await turnOf(parent, llm, `tool:read ${JSON.stringify({ file_path: file })}`);
    const created = new Map();
    ctx.on('agent/created', ({ agent }) => { created.set(agent.id, agent); });
    const activation = await ctx.subagents.startActivation({
      provider: 'spawn', label: 'chain', delivery: 'caller', signal: new AbortController().signal,
      request: { parent, prompt: [{ type: 'text', text: `chain:${BUCKET_SCORE_INTERVAL_CALLS + 2}` }], signal: new AbortController().signal },
    });
    await activation.result;
    const child = created.get(activation.childId);
    assert.ok(child !== undefined && child.session.id !== parent.session.id, 'the runtime made the child a session of its own');
    assert.ok(callsIn(child) > BUCKET_SCORE_INTERVAL_CALLS, `the child took ${callsIn(child)} calls`);
    const requestsOf = session => scoreRequests(adapter).filter(request => request.sessionId === session.id).length;
    assert.equal(requestsOf(child.session), 1, 'the child asks once, at the interval of its own calls');
    assert.ok(callsIn(parent) < BUCKET_SCORE_INTERVAL_CALLS && callsIn(parent) + callsIn(child) > BUCKET_SCORE_INTERVAL_CALLS, 'the calls of both together are past the interval, the parent\'s own are not');
    while (requestsOf(parent.session) === 0) {
      assert.ok(callsIn(parent) <= BUCKET_SCORE_INTERVAL_CALLS, 'the parent asks within its own interval, the child\'s calls not among them');
      await turnOf(parent, llm, 'a plain turn of the parent');
    }
    assert.equal(callsIn(parent) - 1, BUCKET_SCORE_INTERVAL_CALLS, 'the parent asked at the interval of its own calls, the one it is answering not yet taken');
    assert.equal(requestsOf(child.session), 1, 'and the child is not asked again by it');
    console.log(JSON.stringify({ childCalls: callsIn(child), parentCalls: callsIn(parent) }));
    await ctx.fiber.dispose();
  },
  // A handoff begun by hand, with the auto handoff switch on and the calibration saved off, is calibrated once at the step behind its skeleton: the step carries a message typed while the skeleton ran, which the request holds after the history and before its tail, and the pause's clock is not judged afterwards however long the pause lasts.
  async 'calibrates-at-the-pause'() {
    const dir = join(ROOT, 'pause');
    mkdirSync(dir, { recursive: true });
    const [a] = ['a.txt'].map(file => join(dir, file));
    writeFileSync(a, textOf(lines('alpha', 8)));
    const state = { onSkeleton: null };
    const pauseReply = (n, options) => {
      const answer = reply(n, options);
      if (answer.toolCalls?.[0].name === 'get_turn_skeleton') state.onSkeleton?.();
      return answer;
    };
    const { ctx, call, harness, llm, adapter } = await mountShippedLoop({ tools: true, skills: true, settings: { autoHandoff: true, bucketScoreCalibration: false }, reply: pauseReply, score: () => 'null' });
    const agent = await harness.create(`pause-${Date.now().toString(16)}`, ROUTE, { cwd: dir });
    const sessionId = agent.session.id;
    await untilLive(call, sessionId);
    await turnOf(agent, llm, `tool:read ${JSON.stringify({ file_path: a })}`);
    await turnOf(agent, llm, 'a plain turn');
    assert.deepEqual(scoreRequests(adapter), [], 'the interval has not passed');
    const typed = 'typed while the skeleton ran';
    state.onSkeleton = () => agent.steer(llm.createUserMessage({ content: [{ type: 'text', text: typed }], source: { kind: 'user' } }));
    const callsBefore = callsIn(agent);
    await turnOf(agent, llm, 'tool:get_turn_skeleton {}');
    const skeleton = agent.session.snapshotEvents().filter(event => event.type === 'tool/result').map(event => event.data.message).find(message => message.toolCallId.startsWith('call-') && !message.isError);
    assert.ok(skeleton !== undefined, 'the skeleton call succeeded');
    const [request] = scoreRequests(adapter);
    assert.equal(scoreRequests(adapter).length, 1, 'one request behind the skeleton');
    const asked = request.messages.slice(0, -1).map(textsIn);
    assert.ok(asked.at(-1).includes(typed), `the request holds the message the step took after the history and before its tail: ${JSON.stringify(asked.slice(-2))}`);
    const [start] = agent.session.snapshotEvents().filter(event => event.type === 'plugin:session-watcher/inner-attempt').map(event => event.data.score);
    assert.deepEqual(start, { calls: callsBefore + 1, rule: 'pause' }, 'asked at the step behind the skeleton call');
    // The clock is not judged in a pause: the interval passes twice over, and the calibration saved off has nothing of its own to ask.
    while (callsIn(agent) < start.calls + 2 * BUCKET_SCORE_INTERVAL_CALLS + 2) await turnOf(agent, llm, 'a plain turn');
    assert.equal(scoreRequests(adapter).length, 1, 'no second request in the pause');
    console.log(JSON.stringify({ start }));
    await ctx.fiber.dispose();
  },
  // The pause is remembered by the host process alone: a process that reads the session cold from its saved log, whose records hold the first attempt, asks once more at the first step it admits, and no more behind it.
  async 'pause-asked-again-after-restart'() {
    const dir = join(ROOT, 'restart');
    mkdirSync(dir, { recursive: true });
    const [a] = ['a.txt'].map(file => join(dir, file));
    writeFileSync(a, textOf(lines('alpha', 8)));
    const mount = () => mountShippedLoop({ tools: true, skills: true, persistence: true, settings: { autoHandoff: true }, reply, score: () => 'null' });
    let rig = await mount();
    const agent = await rig.harness.create(`restart-${Date.now().toString(16)}`, ROUTE, { cwd: dir });
    const sessionId = agent.session.id;
    await untilLive(rig.call, sessionId);
    await turnOf(agent, rig.llm, `tool:read ${JSON.stringify({ file_path: a })}`);
    await turnOf(agent, rig.llm, 'tool:get_turn_skeleton {}');
    assert.equal(scoreRequests(rig.adapter).length, 1, 'the first process asked behind the skeleton');
    await rig.ctx.sessions.flush(agent.session);
    await rig.ctx.fiber.dispose();

    rig = await mount();
    const resumed = (await rig.ctx.agents.resume({ resumeSessionId: sessionId, agentOptions: ROUTE })).agent;
    await untilLive(rig.call, sessionId);
    assert.deepEqual(scoreRequests(rig.adapter), [], 'the read itself asks nothing');
    await turnOf(resumed, rig.llm, 'the first message after the restart');
    assert.equal(scoreRequests(rig.adapter).length, 1, 'the new process asks once at its first step');
    await turnOf(resumed, rig.llm, 'a second message');
    assert.equal(scoreRequests(rig.adapter).length, 1, 'and not again');
    const starts = resumed.session.snapshotEvents().filter(event => event.type === 'plugin:session-watcher/inner-attempt').map(event => event.data.score.rule);
    assert.deepEqual(starts, ['pause', 'pause'], 'the log holds both attempts');
    console.log(JSON.stringify({ starts }));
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
