// test/helpers/dsh-score-tools-child.js — the scoring tools of the shipped host entry over the real DSH loop (`dsh-shipped-loop.js`), run in a fresh Node process by `test/dsh.score-tools.integration.test.js`.
// The process starts with `HOME`, `DSH_HOME` and `TMPDIR` inside the fixture the parent made. A scenario that fails an assertion exits non-zero with it on stderr; what it writes to stdout is the evidence the case reports.
// The model's tool calls go through the real tool runtime inside the loop, one directive per turn; the notification case calls the real `ctx.tools.execute` outside the loop, so that the events route carries no frame of the loop's own beside it.
import assert from 'node:assert/strict';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { scoringToolRefusal } from '../../lib/auto-handoff/calibration.js';
import { mountShippedLoop, turnOf, untilLive } from './dsh-shipped-loop.js';

const [scenario] = process.argv.slice(2);
const ROOT = realpathSync(process.env.TMPDIR);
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

// One call through the real tool runtime, outside the loop, as `agent`: that call's result.
async function runTool(ctx, agent, name, args) {
  const id = `probe-${name}-${Math.random().toString(16).slice(2)}`;
  const batch = await ctx.tools.execute({ calls: [{ type: 'tool-call', id, name, arguments: JSON.stringify(args) }], signal: new AbortController().signal, agent });
  const { result } = batch.results[0];
  assert.equal(result.isError, false, `${name} failed outside the loop: ${JSON.stringify(result.content)}`);
  return result.value;
}

const SCENARIOS = {
  // The entry's own Config with nothing saved: the periodic calibration is on, so both scoring tools refuse.
  async 'nothing-saved'() {
    const { ctx, call, harness } = await mountShippedLoop({ tools: true, skills: true, reply });
    const agent = await harness.create(`scores-default-${Date.now().toString(16)}`, { provider: 'mock', model: 'score-model' }, { cwd: ROOT });
    await untilLive(call, agent.session.id);
    for (const [name, args] of [['get_score_candidates', {}], ['apply_scores', { scores: {} }]]) {
      const id = `probe-${name}`;
      const batch = await ctx.tools.execute({ calls: [{ type: 'tool-call', id, name, arguments: JSON.stringify(args) }], signal: new AbortController().signal, agent });
      const { result } = batch.results[0];
      assert.equal(result.isError, true, `${name}: ${JSON.stringify(result.content)}`);
      assert.ok(textsIn(result).includes(scoringToolRefusal(true)), textsIn(result));
    }
    await ctx.fiber.dispose();
  },
  async 'tools-in-loop-and-outside'() {
    // A saved `false` stays off, so the model's own scoring tools are free.
    const { ctx, call, harness, llm, events } = await mountShippedLoop({ tools: true, skills: true, events: true, settings: { bucketScoreCalibration: false }, reply });
    const dir = join(ROOT, 'scores');
    mkdirSync(dir, { recursive: true });
    const [a, b] = ['a.txt', 'b.txt'].map(file => join(dir, file));
    writeFileSync(a, textOf(lines('alpha', 8)));
    writeFileSync(b, textOf(lines('bravo', 8)));
    const agent = await harness.create(`scores-${Date.now().toString(16)}`, { provider: 'mock', model: 'score-model' }, { cwd: dir });
    await untilLive(call, agent.session.id);
    const { session } = agent;
    const sessionId = session.id;

    const turn = async (text) => {
      const at0 = session.seq;
      await turnOf(agent, llm, text);
      return session.snapshotEvents().slice(at0);
    };
    // The one tool result of a turn: whether it is an error and the text the model reads.
    const outcome = (appended) => {
      const result = appended.findLast(event => event.type === 'tool/result');
      assert.ok(result !== undefined, 'the turn ran a tool');
      return { isError: result.data.message.isError, text: textsIn(result.data.message) };
    };
    const dataOf = (appended) => {
      const { isError, text } = outcome(appended);
      assert.equal(isError, false, `the tool answered: ${text}`);
      return JSON.parse(text);
    };
    // The text the model reads of a tool that answers a list.
    const listedOf = (appended) => {
      const { isError, text } = outcome(appended);
      assert.equal(isError, false, `the tool answered: ${text}`);
      return text;
    };
    const buckets = async () => (await call('buckets', { sessionId })).value.payload;
    const history = async () => (await call('history', { sessionId })).value.payload;
    const tiers = async () => {
      const { payload: { candidates } } = (await call('score-candidates', { sessionId })).value;
      return Object.fromEntries(candidates.map(({ key, tier }) => [key, tier]));
    };
    const byKey = rows => [...rows].sort((x, y) => x.key.localeCompare(y.key));

    await turn(`tool:read ${JSON.stringify({ file_path: a })}`);
    await turn(`tool:read ${JSON.stringify({ file_path: b })}`);
    await turn(`tool:skill ${JSON.stringify({ name: SKILL })}`);
    await turn('a plain turn, whose usage values the files the calls before it read');

    // The candidates the model reads through the loop are the keys it then scores: one line each under the tier lines, the files written from the working directory the agent was created in.
    assert.deepEqual(listedOf(await turn('tool:get_score_candidates {}')).split('\n').slice(-3), ['a.txt  [A]', 'b.txt  [A]', `${SKILL_KEY}  [N]`], 'no symbol, line range or reading beside the key');

    const base = (await buckets()).bDefault;
    assert.ok(base > 0, 'the session has a baseline to move');

    // A valid batch answers { changed } alone and moves the tiers and the formal reading.
    assert.deepEqual(dataOf(await turn(`tool:apply_scores ${JSON.stringify({ scores: { [a]: 'N' } })}`)), { changed: true });
    assert.deepEqual(await tiers(), { [a]: 'N', [b]: 'A', [SKILL_KEY]: 'N' });
    assert.ok((await buckets()).bDefault < base, 'the scored resource leaves the baseline');

    // A key as the list writes it is the candidate it names, and a refusal gives each key back as the model wrote it.
    assert.deepEqual(dataOf(await turn(`tool:apply_scores ${JSON.stringify({ scores: { 'a.txt': 'A' } })}`)), { changed: true });
    assert.deepEqual(await tiers(), { [a]: 'A', [b]: 'A', [SKILL_KEY]: 'N' });
    const written = dataOf(await turn(`tool:apply_scores ${JSON.stringify({ scores: { 'a.txt': 'N', 'b.txt': 'include' } })}`));
    assert.deepEqual(written.rejected, [{ code: 'invalid_tier', key: 'b.txt', value: 'include' }]);
    assert.ok(written.message.includes('"b.txt"'));
    assert.deepEqual(await tiers(), { [a]: 'A', [b]: 'A', [SKILL_KEY]: 'N' });
    assert.deepEqual(dataOf(await turn(`tool:apply_scores ${JSON.stringify({ scores: { [a]: 'N' } })}`)), { changed: true });

    // `prepare_handoff` takes a summary, a next task and a token: a name it no longer takes is refused as data through the real registry, and a call without one keeps what the tiers set.
    const refused = dataOf(await turn(`tool:prepare_handoff ${JSON.stringify({ summary: 'x', paths_to_keep: [{ path: a }] })}`));
    assert.deepEqual([refused.status, refused.error, refused.parameters], ['error', 'unknown_parameters', ['paths_to_keep']]);
    const prepared = dataOf(await turn(`tool:prepare_handoff ${JSON.stringify({ summary: 'tiers decide' })}`));
    assert.equal(prepared.status, 'ready');
    assert.equal(prepared.kept_paths, 1, 'the file at A is kept and the one scored to N is not');

    // Each mixed batch comes back as the structured rejection, as data. The valid entry beside the refused ones takes no effect: the points the batch would have re-stamped read as they did, and measurement goes on.
    const held = { tiers: await tiers(), points: await history() };
    const mixed = [
      [JSON.stringify({ scores: { [b]: 'N', '/work/nope.js': 'A' } }), [{ code: 'unknown_resource', key: '/work/nope.js', value: 'A' }]],
      [JSON.stringify({ scores: { [b]: 'N', [`${a}#render`]: 'S' } }), [{ code: 'unknown_resource', key: `${a}#render`, value: 'S' }]],
      [JSON.stringify({ scores: { [b]: 'N', [`${a}:2-4`]: 'R' } }), [{ code: 'unknown_resource', key: `${a}:2-4`, value: 'R' }]],
      [JSON.stringify({ scores: { [b]: 'N', [a]: 'include' } }), [{ code: 'invalid_tier', key: a, value: 'include' }]],
      [JSON.stringify({ scores: { [b]: 'N', [SKILL_KEY]: 'include' } }), [{ code: 'invalid_tier', key: SKILL_KEY, value: 'include' }]],
      // A skill at R or S is a valid entry: it takes no part in the refusal beside the entry that fails.
      [JSON.stringify({ scores: { [b]: 'N', [SKILL_KEY]: 'R', '/work/nope.js': 'A' } }), [{ code: 'unknown_resource', key: '/work/nope.js', value: 'A' }]],
      // The raw text of the arguments makes `__proto__` a key of the batch's own.
      [`{"scores":{"__proto__":"N","${b}":"N"}}`, [{ code: 'unknown_resource', key: '__proto__', value: 'N' }]],
    ];
    for (const [raw, rejected] of mixed) {
      const reply = dataOf(await turn(`tool:apply_scores ${raw}`));
      assert.equal(reply.error, 'invalid_scores', raw);
      assert.deepEqual(reply.rejected, rejected, raw);
      for (const { key } of rejected) assert.ok(reply.message.includes(JSON.stringify(key)), `the message names ${key}`);
      assert.equal('changed' in reply, false, raw);
      assert.deepEqual(await tiers(), held.tiers, raw);
      assert.deepEqual((await history()).slice(0, held.points.length), held.points, `${raw}: the points before the call read as they did`);
    }
    const measured = (await history()).length;
    await turn('a plain turn after the refusals');
    assert.equal((await history()).length, measured + 1, 'measurement goes on');

    // A call with no `scores` is the registry's parameter error, answered before the tool runs.
    const missing = outcome(await turn('tool:apply_scores {}'));
    assert.equal(missing.isError, true);
    assert.ok(missing.text.includes('scores'), missing.text);
    const badShapes = [];
    for (const raw of ['{"scores":[]}', '{"scores":"N"}', '{"scores":null}']) {
      const shape = outcome(await turn(`tool:apply_scores ${raw}`));
      badShapes.push({ raw, isError: shape.isError, text: shape.text.slice(0, 120) });
      assert.equal(shape.isError, true, `${raw}: ${shape.text}`);
    }
    assert.deepEqual(await tiers(), held.tiers);

    // `others` through the real registry: any tier of the vocabulary sets every candidate `scores` leaves out, a batch without it leaves them, an explicit score wins, and a value outside the vocabulary is the registry's parameter error.
    const applied = async (args) => dataOf(await turn(`tool:apply_scores ${JSON.stringify(args)}`));
    const restore = { [a]: 'N', [b]: 'A', [SKILL_KEY]: 'N' };
    assert.deepEqual(await tiers(), restore, 'precondition');
    assert.deepEqual(await applied({ scores: { [a]: 'R' }, others: 'N' }), { changed: true });
    assert.deepEqual(await tiers(), { [a]: 'R', [b]: 'N', [SKILL_KEY]: 'N' });
    assert.deepEqual(await applied({ scores: { [a]: 'R' }, others: 'A' }), { changed: true });
    assert.deepEqual(await tiers(), { [a]: 'R', [b]: 'A', [SKILL_KEY]: 'A' });
    // R and S are tiers of a file, and a skill left to them counts at its default N: the A skill is reset.
    assert.deepEqual(await applied({ scores: { [a]: 'N' }, others: 'S' }), { changed: true });
    assert.deepEqual(await tiers(), { [a]: 'N', [b]: 'S', [SKILL_KEY]: 'N' }, 'an explicit N wins over others S, a file takes S and the A skill is reset');
    assert.deepEqual(await applied({ scores: { [SKILL_KEY]: 'A' } }), { changed: true });
    assert.deepEqual(await applied({ scores: { [a]: 'A' }, others: 'R' }), { changed: true });
    assert.deepEqual(await tiers(), { [a]: 'A', [b]: 'R', [SKILL_KEY]: 'N' }, 'a file takes R and the A skill is reset');
    assert.deepEqual(await applied({ scores: { [SKILL_KEY]: 'A' } }), { changed: true });
    assert.deepEqual(await applied({ scores: { [SKILL_KEY]: 'S' } }), { changed: true });
    assert.deepEqual(await tiers(), { [a]: 'A', [b]: 'R', [SKILL_KEY]: 'N' }, 'an S named for an A skill resets it to N');
    assert.deepEqual(await applied({ scores: { [a]: 'N' } }), { changed: true });
    assert.deepEqual(await tiers(), { [a]: 'N', [b]: 'R', [SKILL_KEY]: 'N' }, 'without others the keys scores leaves out keep their tier, a file at R among them');
    assert.deepEqual(await applied({ scores: { [SKILL_KEY]: 'A' } }), { changed: true });
    assert.deepEqual(await applied({ scores: { [b]: 'N' } }), { changed: true });
    assert.deepEqual(await tiers(), { [a]: 'N', [b]: 'N', [SKILL_KEY]: 'A' }, 'without others an A skill is not restored to its default');
    const beforeOthers = { tiers: await tiers(), points: await history() };
    for (const others of ['n', '', 1, 'include']) {
      const refusedOthers = outcome(await turn(`tool:apply_scores ${JSON.stringify({ scores: { [a]: 'A' }, others })}`));
      assert.equal(refusedOthers.isError, true, `others ${JSON.stringify(others)}: ${refusedOthers.text}`);
      assert.ok(refusedOthers.text.includes('others'), refusedOthers.text);
    }
    for (const scores of [{ [a]: 'A', '/work/nope.js': 'A' }, { [a]: 'include' }, { [SKILL_KEY]: 'include' }, { [SKILL_KEY]: 'R', '/work/nope.js': 'A' }]) {
      for (const others of ['N', 'R', 'S', 'B', 'A']) {
        const reply = await applied({ scores, others });
        assert.equal(reply.error, 'invalid_scores', JSON.stringify(scores));
        assert.equal('changed' in reply, false);
      }
    }
    assert.deepEqual(await tiers(), beforeOthers.tiers, 'a batch refused whole with others applies none of it');
    assert.deepEqual((await history()).slice(0, beforeOthers.points.length), beforeOthers.points);
    assert.deepEqual(await applied({ scores: restore }), { changed: true });
    assert.deepEqual(await tiers(), restore);

    // The notification: the loop is idle, and what the events route carries is read dry first. A loop turn writes the session's own frame, which is why a call in the loop cannot tell a score's frame from the loop's.
    assert.ok((await events.quiet(300)).length >= 0);
    await turn('a plain turn');
    const loopFrames = await events.quiet(300);
    assert.ok(loopFrames.length > 0 && loopFrames.every(id => id === sessionId), 'precondition: the loop\'s own turn signals the session');
    assert.deepEqual(await events.quiet(300), [], 'the route is dry again');

    assert.equal(typeof await runTool(ctx, agent, 'get_score_candidates', {}), 'string');
    assert.deepEqual(await runTool(ctx, agent, 'apply_scores', { scores: { [a]: 'N' } }), { changed: false });
    assert.equal((await runTool(ctx, agent, 'apply_scores', { scores: { [b]: 'N', '/work/nope.js': 'A' } })).error, 'invalid_scores');
    assert.deepEqual(await events.quiet(400), [], 'a read, a batch that changes no tier and a refused batch signal nothing');

    assert.deepEqual(await runTool(ctx, agent, 'apply_scores', { scores: { [b]: 'N' } }), { changed: true });
    const scoreFrames = await events.quiet(400);
    assert.ok(scoreFrames.length > 0 && scoreFrames.every(id => id === sessionId), `the score signals its session: ${JSON.stringify(scoreFrames)}`);
    assert.deepEqual(await tiers(), { [a]: 'N', [b]: 'N', [SKILL_KEY]: 'N' });

    console.log(JSON.stringify({ badShapes, loopFrames: loopFrames.length, scoreFrames: scoreFrames.length }));
    events.close();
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
