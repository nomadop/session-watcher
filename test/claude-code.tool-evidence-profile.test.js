// Claude Code's profile of the Tool Evidence Interpreter: how a call that attributes to no file is named, which tool
// loads a handoff, which tool's resource is not a file, and the two rows only this harness has, the skill payload a
// Skill result promises and a sub-agent's completion notice. The real matcher meets the interpreter in the last
// group.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';

import { claudeCodeToolEvidenceProfile as profile } from '../lib/harness/claude-code/tool-evidence-profile.js';
import { bashFeature } from '../lib/bash-feature.js';
import { SKILL_FRAMING_TOKENS } from '../lib/constants.js';
import { createResourceAttribution } from '../lib/resource-attribution.js';
import { fingerprintOf, normalizeLine } from '../lib/line-align.js';
import {
  CWD, LIMITS, MODEL, OTHER_MODEL, ccRig, ccObservations, treeOf, makeEngine, stepOf, rowOf,
} from './helpers/attribution-fixtures.js';

// One call through the Surface Projection of `rig` and the Measurement Projection beside it: what the Engine takes of it (`effects`, `residuals`),
// the completion the surface stated (`fact`) and the Segment Telemetry the call gave its step (`telemetry`, `used` that of the use alone).
// `options` are those of `rig.paired`: the store of the surface.
function runCall({ use, result }, rig, options) {
  const alone = rig.paired();
  alone.project(use);
  const paired = rig.paired(options);
  const projected = [use, result].map(observation => paired.project(observation));
  const records = projected.flatMap(({ records: stated }) => stated);
  const strip = type => records.filter(record => record.type === type).map(({ type: _type, ...rest }) => rest);
  return {
    effects: strip('effect'),
    residuals: strip('residual'),
    fact: projected.flatMap(({ facts }) => facts).find(({ kind }) => kind === 'completion'),
    used: alone.sidecarOf(use.messageId),
    telemetry: paired.sidecarOf(use.messageId),
  };
}

// The same call over the rig `rigOptions` make: with no files, a tree that holds nothing, so no line is matched.
const currentOf = (call, rigOptions) => runCall(call, ccRig(rigOptions));

// The skill payload fact a call and the row after its result make, none when nothing awaits the row.
const payloadFactOf = ({ use, result, payload }) => {
  const paired = ccRig().paired();
  return [use, result, payload].flatMap(observation => paired.project(observation).facts).find(({ kind }) => kind === 'skill-payload');
};

const recordsOf = (projection, observations) => observations.flatMap(observation => projection.project(observation, {}).records);

const SKILL_LAUNCH = 'Launching skill: tdd';
const SKILL_BLOCKS = [
  { type: 'text', text: 'Launching skill: ' },
  { type: 'image', source: { data: 'x'.repeat(64) } },
  { type: 'text', text: 'tdd' },
];
const SKILL_BODY = ['Base directory for this skill: /skills/tdd', '', '# Test-Driven Development', 'Red, then green.'].join('\n');

describe('the skill call', () => {
  // The launch confirmation is 20 characters, or 21 as the content blocks join: 5 and 5.25 tokens at a divisor of 4,
  // 10 at a divisor of 2. The 40 framing tokens are charged beside them, and the spend is both.
  const LAUNCH_EFFECT = (tokens, spentTokens) => [{
    access: 'read',
    overheadTokens: 40,
    spentTokens,
    impacts: [{ resourceKey: 'skill:tdd', mutation: { kind: 'replace-fragments', fragments: [{ key: 1, tokens }] } }],
  }];

  test('is priced, gets its path event, and awaits the payload row it promises, for the model that issued it', () => {
    const call = ccObservations({ name: 'Skill', input: { skill: 'tdd' }, content: SKILL_LAUNCH, payload: SKILL_BODY });
    const current = currentOf(call);
    assert.equal(current.effects[0].impacts[0].resourceKey, 'skill:tdd');
    assert.deepEqual(current.effects, LAUNCH_EFFECT(5, 45));
    assert.deepEqual(current.residuals, []);
    assert.deepEqual([current.fact.toolUseId, current.fact.issuingStepId], [call.use.toolUseId, call.use.messageId]);
    assert.deepEqual(current.telemetry, {
      toolCalls: 1,
      loadToken: null,
      pathEvents: [{ path: 'skill:tdd', rawPath: 'skill:tdd', toolType: 'Skill', isFullRead: 1 }],
    });
    assert.deepEqual(current.used, { toolCalls: 1, loadToken: null, pathEvents: [] });
    const payload = payloadFactOf(call);
    assert.deepEqual([payload.resourceKey, payload.model, payload.toolUseId], ['skill:tdd', MODEL, call.use.toolUseId]);
  });

  test('a result given as content blocks is priced as the string of the same text', () => {
    const call = ccObservations({ name: 'Skill', input: { skill: 'tdd' }, content: SKILL_BLOCKS });
    const asString = ccObservations({ name: 'Skill', input: { skill: 'tdd' }, content: 'Launching skill: \ntdd' });
    const current = currentOf(call);
    assert.deepEqual(current.effects, LAUNCH_EFFECT(5.25, 45.25));
    assert.deepEqual(current.effects, currentOf(asString).effects);
    assert.equal(payloadFactOf({ ...call, payload: ccObservations({ name: 'Skill', input: { skill: 'tdd' }, content: SKILL_BLOCKS, payload: SKILL_BODY }).payload }).model, MODEL);
  });

  test('is priced under the policy of the model that issued it', () => {
    const call = ccObservations({ name: 'Skill', input: { skill: 'tdd' }, content: SKILL_LAUNCH, model: OTHER_MODEL });
    assert.deepEqual(currentOf(call).effects, LAUNCH_EFFECT(10, 50));
    assert.notDeepEqual(currentOf(call).effects, currentOf({ ...call, use: { ...call.use, model: MODEL } }).effects,
      'the two models price the same text differently');
    const withPayload = ccObservations({ name: 'Skill', input: { skill: 'tdd' }, content: SKILL_LAUNCH, model: OTHER_MODEL, payload: SKILL_BODY });
    assert.equal(payloadFactOf(withPayload).model, OTHER_MODEL);
  });

  test('an errored skill call produces no effect or residual, and awaits no payload row', () => {
    const call = ccObservations({
      name: 'Skill', input: { skill: 'nope' }, content: 'Unknown skill: nope', isError: true, payload: SKILL_BODY,
    });
    const current = currentOf(call);
    assert.deepEqual([current.effects, current.residuals], [[], []]);
    assert.deepEqual(current.telemetry.pathEvents, []);
    assert.equal(payloadFactOf(call), undefined);
  });

  test('never reaches the matcher and neither recalls nor writes a record', () => {
    const asked = [];
    const rig = ccRig({ attribute: (args) => { asked.push(args); throw new Error('the matcher was asked'); } });
    const touched = [];
    for (const content of [SKILL_LAUNCH, SKILL_BLOCKS]) {
      const current = runCall(ccObservations({ name: 'Skill', input: { skill: 'tdd' }, content }), rig, {
        recall: (toolUseId) => { touched.push(['recall', toolUseId]); return null; },
        remember: (toolUseId) => touched.push(['remember', toolUseId]),
      });
      assert.equal(current.effects.length, 1, 'the call is completed');
    }
    assert.deepEqual([asked, touched], [[], []]);
  });

  test('the call and its payload row give the call\'s record and then the payload\'s, for a string and a content-block result', () => {
    // The body is 86 characters: 21.5 tokens at a divisor of 4. The launch confirmation carried the spend.
    const effect = (spentTokens, tokens) => ({
      type: 'effect',
      access: 'read',
      overheadTokens: 40,
      spentTokens,
      impacts: [{ resourceKey: 'skill:tdd', mutation: { kind: 'replace-fragments', fragments: [{ key: 1, tokens }] } }],
    });
    for (const [content, launch] of [[SKILL_LAUNCH, effect(45, 5)], [SKILL_BLOCKS, effect(45.25, 5.25)]]) {
      const { use, result, payload } = ccObservations({ name: 'Skill', input: { skill: 'tdd' }, content, payload: SKILL_BODY });
      assert.equal(payload.type, 'skill-payload', 'precondition: the Source reduced the harness row');
      const expected = [launch, effect(0, 21.5)];
      const records = recordsOf(ccRig().projection, [use, result, payload]);
      assert.deepEqual(records, expected);
      assert.equal(JSON.stringify(records), JSON.stringify(expected));
    }
  });

  test('a payload is priced under the policy of the model that issued the call, with the framing overhead', () => {
    // Priced at the divisors of the two models: the body is 86 characters, the CJK text 100 characters of CJK, and
    // the mixed text 10 characters of ASCII and 3 of CJK. Empty text and none are a payload of nothing: the surface
    // states no fact of it.
    const priced = tokens => [{
      type: 'effect',
      access: 'read',
      overheadTokens: 40,
      spentTokens: 0,
      impacts: [{ resourceKey: 'skill:tdd', mutation: { kind: 'replace-fragments', fragments: [{ key: 1, tokens }] } }],
    }];
    const EXPECTED = [
      [SKILL_BODY, { [MODEL]: priced(21.5), [OTHER_MODEL]: priced(43) }],
      ['好'.repeat(100), { [MODEL]: priced(50), [OTHER_MODEL]: priced(200) }],
      [`${'é'.repeat(9)} ${'好'.repeat(3)}`, { [MODEL]: priced(4), [OTHER_MODEL]: priced(11) }],
    ];
    const pricedBy = (text, model) => {
      const counts = profile.skillPayloadCounts({ type: 'skill-payload', toolUseId: 'toolu_1', text, sourceOrdinal: 3 });
      const fact = { kind: 'skill-payload', at: 3, toolUseId: 'toolu_1', model, resourceKey: 'skill:tdd', ...counts };
      return ccRig().projection.measurement.projectFact(fact, { heldAt: () => null, issued: () => false }).records;
    };
    for (const [text, byModel] of EXPECTED) {
      for (const model of [MODEL, OTHER_MODEL]) assert.deepEqual(pricedBy(text, model), byModel[model], `${JSON.stringify(text)} under ${model}`);
    }
    for (const text of ['', undefined]) {
      assert.equal(profile.skillPayloadCounts({ type: 'skill-payload', toolUseId: 'toolu_1', text }), null, `${JSON.stringify(text)} has no counts`);
    }
    const [effect] = pricedBy(SKILL_BODY, MODEL);
    assert.equal(effect.overheadTokens, SKILL_FRAMING_TOKENS);
    assert.equal(effect.spentTokens, 0, 'the launch confirmation carried the spend');
    assert.deepEqual(effect.impacts[0].mutation, {
      kind: 'replace-fragments', fragments: [{ key: 1, tokens: SKILL_BODY.length / 4 }],
    });
  });

  test('the counts of a payload are its characters and the CJK among them, and empty text has none', () => {
    const counts = text => profile.skillPayloadCounts({ type: 'skill-payload', toolUseId: 'toolu_1', text });
    assert.deepEqual(counts(SKILL_BODY), { chars: SKILL_BODY.length, cjk: 0 });
    assert.deepEqual(counts('好'.repeat(100)), { chars: 100, cjk: 100 });
    assert.deepEqual(counts(`${'é'.repeat(9)} ${'好'.repeat(3)}`), { chars: 13, cjk: 3 });
    assert.equal(counts(''), null);
    assert.equal(counts(undefined), null);
    assert.equal(counts(7), null);
  });

  test('a skill call that names no skill has no resource, so its text is residual like any other tool\'s', () => {
    const call = ccObservations({ name: 'Skill', input: {}, content: 'Unknown skill' });
    const current = currentOf(call);
    assert.deepEqual(current.effects, []);
    assert.deepEqual(current.residuals, [{
      groupKey: 'Skill', weight: '{}'.length + 'Unknown skill'.length, hadError: false, meta: { kind: 'tool', detail: '' },
    }]);
    assert.equal(payloadFactOf({ ...call, payload: ccObservations({ name: 'Skill', input: {}, content: 'Unknown skill', payload: SKILL_BODY }).payload }), undefined);
    assert.equal(profile.nonFileResource({ name: 'Skill', input: { skill: '' } }), null);
  });
});

describe('the skill key at capture', () => {
  test('a Skill pair answers its skill key, with the matcher never asked', () => {
    const pair = {
      toolUseId: 'toolu_1', name: 'Skill', input: { skill: 'tdd' }, cwd: null, result: SKILL_LAUNCH, isError: false,
    };
    const stored = { v: 1, effects: [], residual: null };
    for (const recall of [undefined, () => null, () => stored]) {
      const asked = [];
      const { interpreter } = ccRig({ attribute: (args) => { asked.push(args); throw new Error('the matcher was asked'); } });
      assert.deepEqual(interpreter.resourceKeysOf(pair, { recall, sessionCwd: CWD }), ['skill:tdd']);
      assert.deepEqual(asked, []);
    }
  });
});

describe('residual naming', () => {
  const COMMAND = 'cd /repo && npm test -- --grep parser';
  // The names an MCP tool is shown under, as literals.
  const MCP_NAMES = [
    ['mcp__serena__onboarding', 'serena onboarding'],
    ['mcp__serena__list_memories', 'serena list_memories'],
    ['mcp__serena__initial_instructions', 'serena initial_instructions'],
    ['mcp__plugin_playwright_playwright__browser_evaluate', 'playwright browser_evaluate'],
    ['mcp__plugin_session-watcher_session-watcher__watcher_status', 'session-watcher watcher_status'],
    ['mcp__github__search_issues', 'github search_issues'],
  ];
  // A residual weighs the serialized input and the result text: `{"q":"x"}` is 9 characters, beside 300 of result.
  const residual = (groupKey, weight, kind, detail = '', hadError = false) => ({ groupKey, weight, hadError, meta: { kind, detail } });
  const CALLS = [
    { name: 'Bash', input: { command: 'npm test', description: 'Run the tests' }, content: 'ok 1 - parser\n', expected: residual('npm test', 66, 'bash') },
    { name: 'Bash', input: { command: 'git status --short' }, content: ' M src/a.js\n?? notes.txt\n', expected: residual('git status', 57, 'bash') },
    { name: 'Bash', input: { command: 'sudo env PATH=/bin make build' }, content: 'done', expected: residual('make', 47, 'bash', 'build') },
    { name: 'Bash', input: {}, content: 'ok', expected: residual('(bash)', 4, 'bash') },
    { name: 'Bash', input: { command: 'npm test' }, content: 'Error: spawn /bin/bash ENOENT', isError: true, expected: residual('npm test', 51, 'bash', '', true) },
    ...MCP_NAMES.map(([name, groupKey]) => ({ name, input: { q: 'x' }, content: 'y'.repeat(300), expected: residual(groupKey, 309, 'mcp') })),
    { name: 'mcp__serena__onboarding', input: {}, content: 'broke', isError: true, expected: residual('serena onboarding', 7, 'mcp', '', true) },
  ];

  test('names the group, kind, detail and weight of Bash and MCP calls', () => {
    for (const { expected, ...call } of CALLS) {
      const observations = ccObservations(call);
      const current = currentOf(observations);
      const label = `${call.name}: ${JSON.stringify(call.input)}`;
      assert.deepEqual(current.residuals, [expected], label);
      assert.deepEqual(current.effects, [], label);
      const { toolUseId, messageId } = observations.use;
      assert.deepEqual([current.fact.toolUseId, current.fact.issuingStepId], [toolUseId, messageId], label);
      const telemetry = { toolCalls: 1, loadToken: null, pathEvents: [] };
      assert.deepEqual(current.telemetry, telemetry, label);
      assert.deepEqual(current.used, telemetry, label);
    }
  });

  test('gives each family its group, kind and detail', () => {
    const identity = (name, input = {}) => profile.residualIdentity(name, input);
    const feature = bashFeature(COMMAND);
    assert.notEqual(feature.name, '(bash)', 'precondition: the command names a feature');
    assert.deepEqual(identity('Bash', { command: COMMAND }), { groupKey: feature.name, kind: 'bash', detail: feature.detail });
    assert.deepEqual(identity('Bash', {}), { groupKey: '(bash)', kind: 'bash', detail: '' });
    for (const [name, groupKey] of MCP_NAMES) {
      assert.deepEqual(identity(name), { groupKey, kind: 'mcp', detail: '' }, name);
    }
    for (const name of ['Read', 'Write', 'Edit', 'Grep', 'Glob', 'WebFetch', 'Task', 'TodoWrite', 'Skill', 'bash']) {
      assert.deepEqual(identity(name), { groupKey: name, kind: 'tool', detail: '' }, name);
    }
  });

  test('a call of any other tool is a residual group named for the tool', () => {
    const fetched = ccObservations({ name: 'WebFetch', input: { url: 'https://example.com' }, content: 'Example Domain' });
    assert.deepEqual(currentOf(fetched).residuals, [{
      groupKey: 'WebFetch',
      weight: JSON.stringify({ url: 'https://example.com' }).length + 'Example Domain'.length,
      hadError: false,
      meta: { kind: 'tool', detail: '' },
    }]);

    const failed = ccObservations({ name: 'Read', input: { file_path: 'src/gone.js' }, content: 'File does not exist.', isError: true });
    const [residual] = currentOf(failed).residuals;
    assert.deepEqual([residual.groupKey, residual.meta.kind, residual.hadError], ['Read', 'tool', true]);
    assert.deepEqual(currentOf(failed).effects, []);
  });
});

describe('task notification', () => {
  const text = [
    '<task-notification>',
    '<task-id>abcdef1234567890</task-id>',
    '<summary>Agent "Explore" finished</summary>',
    '</task-notification>',
  ].join('\n');
  const notice = body => ({ type: 'task-notification', text: body, sourceOrdinal: 4, sourceEntryId: 'u4', timestamp: 4000 });

  test('one generic residual candidate with the agent group key and normalized detail', () => {
    assert.deepEqual(profile.interpretTaskNotification(notice(text)), {
      effects: [],
      residuals: [{ groupKey: 'agent:abcdef12', weight: text.length, hadError: false, meta: { kind: 'agent', detail: 'Explore' } }],
      telemetry: null,
    });
  });

  test('a summary that is not the finished phrase is kept verbatim', () => {
    const other = '<task-notification><task-id>0123456789</task-id><summary>ran the sweep</summary></task-notification>';
    const [residual] = profile.interpretTaskNotification(notice(other)).residuals;
    assert.equal(residual.meta.detail, 'ran the sweep');
    assert.equal(residual.groupKey, 'agent:01234567');
  });

  test('a notification without a summary falls back to the task id prefix as detail', () => {
    const bare = '<task-notification><task-id>fedcba9876543210</task-id></task-notification>';
    const [residual] = profile.interpretTaskNotification(notice(bare)).residuals;
    assert.equal(residual.meta.detail, 'fedcba98');
    assert.equal(residual.groupKey, 'agent:fedcba98');
  });

  test('a notification without a task id still produces one candidate', () => {
    const bare = '<task-notification><summary>done</summary></task-notification>';
    const out = profile.interpretTaskNotification(notice(bare));
    assert.equal(out.residuals.length, 1);
    assert.equal(out.residuals[0].groupKey, 'agent:');
    assert.equal(out.residuals[0].weight, bare.length);
  });

  test('weighs the characters of a notice and nothing for one without text', () => {
    const answer = (groupKey, weight, detail) => ({
      effects: [], residuals: [{ groupKey, weight, hadError: false, meta: { kind: 'agent', detail } }], telemetry: null,
    });
    for (const [body, expected] of [
      [text, answer('agent:abcdef12', 120, 'Explore')],
      ['<task-notification></task-notification>', answer('agent:', 39, '')],
      [undefined, answer('agent:', 0, '')],
    ]) {
      assert.deepEqual(profile.interpretTaskNotification(notice(body)), expected, String(body));
    }
  });

  test('the Projection answers a notice with the profile\'s record before it delegates to the shared Projection', () => {
    const { records, diagnostics } = ccRig().projection.project(notice(text));
    assert.deepEqual({ records, diagnostics }, {
      records: [{ type: 'residual', groupKey: 'agent:abcdef12', weight: text.length, hadError: false, meta: { kind: 'agent', detail: 'Explore' } }],
      diagnostics: [],
    });
  });
});

describe('load handoff', () => {
  const LOAD = 'mcp__plugin_session-watcher_session-watcher__load_handoff';
  const LOADS = [
    [{ name: LOAD, input: { load_token: 'amber-otter' }, content: 'Handoff loaded.' }, { atUse: 'amber-otter', atResult: null }],
    [{ name: LOAD, input: {}, content: JSON.stringify({ load_token: 'amber-otter', summary: 'x' }) }, { atUse: null, atResult: 'amber-otter' }],
    [{ name: LOAD, input: {}, content: 'not json at all' }, { atUse: null, atResult: null }],
    [{ name: LOAD, input: {}, content: '{"load_token": ' }, { atUse: null, atResult: null }],
    [{ name: 'load_handoff', input: {}, content: JSON.stringify({ load_token: 'lt-bare' }) }, { atUse: null, atResult: 'lt-bare' }],
    [{ name: 'Bash', input: { command: 'ls' }, content: JSON.stringify({ load_token: 'lt-bash' }) }, { atUse: null, atResult: null }],
  ];

  test('registers an explicit load_token at use, resolves an auto-matched one from a JSON result and leaves a non-JSON result unresolved', () => {
    for (const [call, expected] of LOADS) {
      const observations = ccObservations(call);
      const current = currentOf(observations);
      const label = `${call.name}: ${call.content}`;
      assert.deepEqual({ atUse: current.used.loadToken, atResult: current.fact.loadToken }, expected, label);
    }
  });

  test('a result given as content blocks resolves the token of the string form of the same text', () => {
    const asString = ccObservations({ name: LOAD, input: {}, content: '{"load_token":"lt-block",\n"paths":[]}' });
    const blocks = ccObservations({
      name: LOAD,
      input: {},
      content: [
        { type: 'text', text: '{"load_token":"lt-block",' },
        { type: 'image', source: { data: 'x'.repeat(64) } },
        { type: 'text', text: '"paths":[]}' },
      ],
    });
    assert.equal(currentOf(asString).fact.loadToken, 'lt-block');
    assert.equal(currentOf(blocks).fact.loadToken, 'lt-block');
  });

  test('isLoadHandoffTool takes the bare tool and the namespaced one', () => {
    const { isLoadHandoffTool } = profile;
    assert.equal(isLoadHandoffTool('load_handoff'), true);
    assert.equal(isLoadHandoffTool(LOAD), true);
    assert.equal(isLoadHandoffTool('load_handoff_all'), false);
    assert.equal(isLoadHandoffTool('Read'), false);
  });
});

describe('the non-file resource', () => {
  test('is the skill a Skill call names, in the skill namespace, and nothing for any other call', () => {
    const { nonFileResource } = profile;
    assert.deepEqual(nonFileResource({ name: 'Skill', input: { skill: 'tdd' } }), { resourceKey: 'skill:tdd' });
    assert.equal(nonFileResource({ name: 'Skill', input: {} }), null);
    assert.equal(nonFileResource({ name: 'Skill', input: { skill: '' } }), null);
    assert.equal(nonFileResource({ name: 'Read', input: { skill: 'tdd', file_path: 'a.js' } }), null);
    assert.equal(nonFileResource({ name: 'Bash', input: { command: 'skill tdd' } }), null);
    assert.equal(nonFileResource({ name: 'skill', input: { skill: 'tdd' } }), null, 'the tool is named Skill');
  });
});

describe('over the real matcher', () => {
  const A_JS = '/repo/src/a.js';
  const FILE = 'const a = 1;\nexport default a;\n';
  // `Read`'s result for the two lines of the file, each numbered with a tab.
  const READ_TEXT = '1\tconst a = 1;\n2\texport default a;';
  const READ_INPUT = { file_path: 'src/a.js' };

  // The Read call run once against `rig`, offering what it records to `kept`.
  function readOnce(rig, kept = [], recalled = null) {
    const call = ccObservations({ name: 'Read', input: READ_INPUT, content: READ_TEXT });
    const current = runCall(call, rig, { recall: () => recalled, remember: (toolUseId, record) => kept.push([toolUseId, record]) });
    return { ...current, pathEvents: current.telemetry.pathEvents };
  }

  test('a Read result attributes to the lines of the file it names, the input and the line breaks staying residual', () => {
    const kept = [];
    const done = readOnce(ccRig({ files: { [A_JS]: FILE } }), kept);
    // '1\tconst a = 1;' is 14 characters and '2\texport default a;' is 19, at a divisor of 4.
    assert.deepEqual(done.effects, [{
      access: 'read',
      overheadTokens: 0,
      spentTokens: 8.25,
      impacts: [{ resourceKey: A_JS, mutation: { kind: 'replace-fragments', fragments: [{ key: 1, tokens: 3.5 }, { key: 2, tokens: 4.75 }] } }],
    }]);
    assert.deepEqual(done.residuals, [{
      groupKey: 'Read',
      weight: JSON.stringify(READ_INPUT).length + READ_TEXT.length - 14 - 19,
      hadError: false,
      meta: { kind: 'tool', detail: '' },
    }]);
    assert.deepEqual(done.pathEvents, [{ path: A_JS, rawPath: A_JS, toolType: 'Read', isFullRead: 1 }]);
    const [fpOne, fpTwo] = ['const a = 1;', 'export default a;'].map(line => fingerprintOf(normalizeLine(line)));
    assert.deepEqual(kept[0][1].effects, [{
      access: 'read',
      impacts: [{
        resourceKey: A_JS,
        kind: 'replace-fragments',
        entries: [{ key: 1, chars: 14, cjk: 0, fp: fpOne }, { key: 2, chars: 19, cjk: 0, fp: fpTwo }],
      }],
    }]);
  });

  test('a record replays after the tree has lost the file, as the live partition emitted it and reading nothing', () => {
    const kept = [];
    const live = readOnce(ccRig({ files: { [A_JS]: FILE } }), kept);
    assert.equal(live.effects.length, 1, 'precondition: the live partition attributed the read');

    const reads = [];
    const emptied = treeOf({});
    const watched = {
      resolve: (...args) => { reads.push('resolve'); return emptied.resolve(...args); },
      stat: (...args) => { reads.push('stat'); return emptied.stat(...args); },
      readText: (...args) => { reads.push('readText'); return emptied.readText(...args); },
    };
    const attribution = createResourceAttribution({ workingTree: watched, limits: LIMITS });
    const rebuilt = ccRig({ attribute: attribution.attribute });

    const replayed = readOnce(rebuilt, [], kept[0][1]);
    assert.deepEqual(reads, []);
    assert.deepEqual(replayed.effects, live.effects);
    assert.deepEqual(replayed.residuals, live.residuals);
    assert.deepEqual(replayed.pathEvents, live.pathEvents);

    // Without the record the same rig matches against the tree it has, which no longer holds the file.
    const unrecorded = readOnce(rebuilt);
    assert.notDeepEqual(reads, []);
    assert.deepEqual(unrecorded.effects, []);
  });

  test('the keys of a pair at capture come from its record without a read of the tree, and from the tree without one', () => {
    const kept = [];
    readOnce(ccRig({ files: { [A_JS]: FILE } }), kept);
    const pair = {
      toolUseId: 'toolu_1', name: 'Read', input: READ_INPUT, cwd: null, result: READ_TEXT, isError: false,
    };

    const reads = [];
    const tree = treeOf({ [A_JS]: FILE });
    const watched = {
      resolve: (...args) => { reads.push('resolve'); return tree.resolve(...args); },
      stat: (...args) => { reads.push('stat'); return tree.stat(...args); },
      readText: (...args) => { reads.push('readText'); return tree.readText(...args); },
    };
    const { interpreter } = ccRig({ attribute: createResourceAttribution({ workingTree: watched, limits: LIMITS }).attribute });

    assert.deepEqual(interpreter.resourceKeysOf(pair, { recall: () => kept[0][1], sessionCwd: CWD }), [A_JS]);
    assert.deepEqual(reads, [], 'a record answers without a read');
    assert.deepEqual(interpreter.resourceKeysOf(pair, { recall: () => null, sessionCwd: CWD }), [A_JS]);
    assert.notDeepEqual(reads, [], 'a miss reads the tree');
    // A relative path needs a base: a pair that names its file only so has the file when the session has a
    // directory and none when it has not.
    const cat = { toolUseId: 'toolu_2', name: 'Bash', input: { command: 'cat src/a.js' }, cwd: null, result: FILE };
    assert.deepEqual(interpreter.resourceKeysOf(cat, { recall: () => null, sessionCwd: CWD }), [A_JS]);
    assert.deepEqual(interpreter.resourceKeysOf(cat, { recall: () => null, sessionCwd: null }), []);
    assert.deepEqual(interpreter.resourceKeysOf({ ...cat, cwd: '/repo' }, { recall: () => null, sessionCwd: null }), [A_JS],
      'a base the row names is enough');
  });

  test('a heredoc that writes a file and the cat that shows it count one edit and one read', () => {
    const NOTES = 'alpha\nbeta\ngamma\ndelta\n';
    const rig = ccRig({ files: { '/repo/notes.txt': NOTES } });
    const engine = makeEngine();
    engine.ingest([stepOf('m1', 100_000)]);
    const command = `cat > notes.txt <<'EOF'\n${NOTES}EOF\ncat notes.txt`;
    const { use, result } = ccObservations({ name: 'Bash', input: { command }, content: NOTES });
    engine.ingest([use, result].flatMap(observation => rig.projection.project(observation, {}).records));
    const row = rowOf(engine, '/repo/notes.txt');
    assert.deepEqual(
      [row.readCount, row.editCount, row.pureRereads, row.lineNumbers],
      [1, 1, 0, [1, 2, 3, 4]],
    );
  });

  test('an MCP result that wraps file lines in JSON attributes them to the file, the wrapper staying in the MCP call\'s group', () => {
    const BODY = [
      'export function parseHeader(text) {', '  const [name, value] = text.split(":");', '  return { name, value };', '}',
    ];
    const FILE_LINES = ['// parser', ...BODY, '// end of file'];
    const result = JSON.stringify({
      result: JSON.stringify([{ relative_path: 'src/p.js', body_location: { start_line: 1, end_line: 4 }, body: BODY.join('\n') }]),
    });
    const input = { name_path: 'parseHeader', relative_path: 'src/p.js', include_body: true };
    const { use, result: observed } = ccObservations({ name: 'mcp__serena__find_symbol', input, content: result });
    const rig = ccRig({ files: { '/repo/src/p.js': `${FILE_LINES.join('\n')}\n` } });
    const done = runCall({ use, result: observed }, rig);

    assert.deepEqual(
      done.effects.map(effect => [effect.access, effect.impacts.map(impact => [impact.resourceKey, impact.mutation.fragments.map(f => f.key)])]),
      [['read', [['/repo/src/p.js', [2, 3, 4, 5]]]]],
    );
    // The call's text less the four lines is the wrapper, and the input, which names the file but holds no line.
    assert.deepEqual(done.residuals, [{
      groupKey: 'serena find_symbol',
      weight: JSON.stringify(input).length + result.length - BODY.join('').length,
      hadError: false,
      meta: { kind: 'mcp', detail: '' },
    }]);
  });
});
