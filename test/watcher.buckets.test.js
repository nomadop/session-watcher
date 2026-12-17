// The bucket read as the shared SessionWatcher composes it: Engine rows split into Skills and files,
// residual groups mapped onto their display families, and the totals the panel reads. What is asserted here is
// the SHAPE the composition hands a consumer, driven through the real Engine and the real Claude Code Projection.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';

import { SessionWatcher } from '../lib/session-watcher.js';
import { bucketsPayload, bucketSummaryPayload } from '../lib/wire.js';
import { buildTree } from '../public/elements/bucketPanel.js';
import { createMeasurementEngine } from '../lib/measurement/engine.js';
import { createClaudeCodeMeasurementProjection } from '../lib/harness/claude-code/measurement-projection.js';
import { readClaudeCodeRows, reduceClaudeCodeSnapshot } from '../lib/harness/claude-code/transcript-observation.js';
import { modelPolicyFor } from '../lib/model-policy.js';
import {
  ts, chain, usage, userMessage, assistantObservation, toolResult, skillPayloadRow,
} from './helpers/transcript-fixtures.js';
import { ccRig, linesText } from './helpers/attribution-fixtures.js';

// The lines each Read below shows, declared once: the results are numbered from them and the working tree the
// interpreter attributes against holds the same files.
const repeated = (count, line) => Array.from({ length: count }, () => line);
const FILES = {
  '/p/a.js': linesText(repeated(2, 'const a = 1;')),
  '/project/src/app.js': linesText(repeated(50, 'const app = 1;')),
  '/project/node_modules/pkg/index.js': linesText(repeated(200, 'module.exports = {};')),
};
const LONG_PATH = '/project/src/long.js';
const LONG_LINES = Array.from({ length: 200 }, (_, at) => `export const row${at + 1} = ${at + 1};`);
const { interpreters, valueFiles, selectedLinesOf, createSurfaceProjection } = ccRig({ files: { ...FILES, [LONG_PATH]: linesText(LONG_LINES) } });

const INERT_STORE = {
  archiveSegmentProfile: () => ({ status: 'archived' }),
  archiveSegmentTelemetry: () => ({ status: 'complete' }),
  findPendingHandoffsByProject: () => ({ status: 'none' }),
  deliverHandoffByToken: () => null,
  listTurnNotes: () => [],
  upsertTurnNotes: () => {},
};

function compose({ projectRoot = null, policyFor = modelPolicyFor } = {}) {
  return new SessionWatcher({
    sessionId: 'sid-buckets',
    sourceLocator: '/t/session.jsonl',
    projectId: projectRoot,
    projectRoot,
    turnNotesRoot: '/state/turn-notes',
    handoffComposition: {},
    loaderVersion: '1.0.0',
    store: INERT_STORE,
    dialogueSource: { read: async () => ({ status: 'unavailable', observations: [] }) },
    dialogueProjection: {},
    createEngine: createMeasurementEngine,
    createSurfaceProjection,
    createMeasurementProjection: (_locator, resolveModelPolicy) => createClaudeCodeMeasurementProjection({
      resolveModelPolicy, ...interpreters, valueFiles,
    }),
    selectLines: selectedLinesOf,
    modelPolicyFor: policyFor,
    now: () => 1000,
  });
}

function apply(watcher, entries) {
  const buffer = Buffer.from(chain(entries).map(entry => JSON.stringify(entry) + '\n').join(''));
  const observations = reduceClaudeCodeSnapshot(readClaudeCodeRows(buffer, { atEof: true }).rows).observations;
  return watcher.applyHarnessFrame({ transition: 'append', batches: [observations], sourceObserved: true, captureMode: 'live' });
}

const SKILL_BODY = 'Base directory for this skill: /path\n\n# Brainstorming\n\n' + 'content '.repeat(100);
const numbered = (count, line) => repeated(count, line).map((text, i) => `${i + 1}\t${text}`).join('\n');

const step = (uuid, messageId, tokens, blocks = [], model = 'claude-opus-4-8') => assistantObservation({
  uuid, messageId, blocks, timestamp: ts(1), model, usage: usage(tokens),
});

// A session that reads two files of a project, one of them under `node_modules`, and loads a skill.
function readProjectFilesAndSkill(watcher) {
  apply(watcher, [
    userMessage({ uuid: 'u0', text: 'go', timestamp: ts(0) }),
    step('a1', 'm1', { input: 10000, output: 5 }, [
      { type: 'tool_use', id: 't1', name: 'Read', input: { file_path: '/project/src/app.js' } },
      { type: 'tool_use', id: 't2', name: 'Read', input: { file_path: '/project/node_modules/pkg/index.js' } },
      { type: 'tool_use', id: 't3', name: 'Skill', input: { skill: 'brainstorming' } },
    ]),
    toolResult({ uuid: 'r1', parentUuid: 'a1', toolUseId: 't1', content: numbered(50, 'const app = 1;'), timestamp: ts(2) }),
    toolResult({ uuid: 'r2', parentUuid: 'r1', toolUseId: 't2', content: numbered(200, 'module.exports = {};'), timestamp: ts(2) }),
    toolResult({ uuid: 'r3', parentUuid: 'r2', toolUseId: 't3', content: 'Launching skill: brainstorming', timestamp: ts(2) }),
    skillPayloadRow({ uuid: 'r4', parentUuid: 'r3', sourceToolUseID: 't3', text: SKILL_BODY, timestamp: ts(2) }),
    step('a2', 'm2', { cacheRead: 30000, output: 5 }),
  ]);
}

// What the formal baseline counts of a row, and which of its held lines the tier selects now, are two readings of one
// attribution: a change of tier moves them and leaves the attribution as it is.
describe('a row of a file read at a tier', () => {
  const numberedLong = LONG_LINES.map((text, i) => `${i + 1}\t${text}`).join('\n');
  function readLongFile(watcher, epochModel = 'claude-opus-4-8') {
    apply(watcher, [
      userMessage({ uuid: 'u0', text: 'go', timestamp: ts(0) }),
      step('a1', 'm1', { input: 10000, output: 5 }, [{ type: 'tool_use', id: 't1', name: 'Read', input: { file_path: LONG_PATH } }], epochModel),
      toolResult({ uuid: 'r1', parentUuid: 'a1', toolUseId: 't1', content: numberedLong, timestamp: ts(2) }),
      step('a2', 'm2', { cacheRead: 30000, output: 5 }, [], 'deepseek-v4-pro'),
    ]);
  }
  const textOf = linesText(LONG_LINES);

  test('line selection uses no model policy while the contribution prices the same rendering under the Epoch Model', () => {
    const rendered = '/project/src/long.js (total lines: 200)\n1: export const row1 = 1;\n2: export const row2 = 2;';
    const at = epochModel => {
      let selecting = false;
      const watcher = compose({ projectRoot: '/project', policyFor: model => {
        assert.ok(!selecting, 'reading the selected lines does not consult model policy');
        return modelPolicyFor(model);
      } });
      readLongFile(watcher, epochModel);
      assert.equal(watcher.getEpochModel(), epochModel);
      assert.equal(watcher.getCurrentModel(), 'deepseek-v4-pro');
      const held = watcher.getHeldLines(LONG_PATH);
      assert.equal(held.length, 200);
      assert.deepEqual(watcher.selectHeldLines(LONG_PATH, textOf), held, 'A: every held line');

      watcher.applyScores({ [LONG_PATH]: 'R' });
      selecting = true;
      assert.deepEqual(watcher.selectHeldLines(LONG_PATH, textOf), [1, 2]);
      selecting = false;
      const contribution = watcher.getBucketData().paths.find(({ path }) => path === LONG_PATH).bContribution;
      assert.equal(contribution, rendered.length / modelPolicyFor(epochModel).ctp.ascii);

      watcher.applyScores({ [LONG_PATH]: 'N' });
      assert.deepEqual(watcher.selectHeldLines(LONG_PATH, textOf), []);
      assert.equal(watcher.selectHeldLines('/project/never-read.js', textOf), null);
      return contribution;
    };
    assert.notEqual(at('claude-opus-4-8'), at('deepseek-v4-pro'));
  });

  test('a change of tier moves the contribution and the selection of the row, and leaves its attribution and every other row', () => {
    const watcher = compose({ projectRoot: '/project' });
    readLongFile(watcher);
    const rows = () => Object.fromEntries(watcher.getBucketData().paths.map(row => [row.path, row]));
    const asA = rows()[LONG_PATH];
    assert.ok(asA.bContribution > 0);
    const baseline = watcher.getBucketData();
    assert.ok(Math.abs(baseline.dead + asA.bContribution - baseline.bDefault) < 1e-6, 'the dead and the row are the baseline');

    watcher.applyScores({ [LONG_PATH]: 'R' });
    const asR = rows()[LONG_PATH];
    assert.deepEqual([asR.tokens, asR.lineNumbers, asR.tier], [asA.tokens, asA.lineNumbers, 'R']);
    assert.ok(asR.bContribution < asA.bContribution);
    assert.ok(Math.abs(watcher.getBucketData().dead + asR.bContribution - watcher.getBucketData().bDefault) < 1e-6);
  });

  test('a file attributed after the point the baseline was read at contributes zero to it', () => {
    const watcher = compose({ projectRoot: '/project' });
    apply(watcher, [
      userMessage({ uuid: 'u0', text: 'go', timestamp: ts(0) }),
      step('a1', 'm1', { input: 10000, output: 5 }, [{ type: 'tool_use', id: 't1', name: 'Read', input: { file_path: '/project/src/app.js' } }]),
      toolResult({ uuid: 'r1', parentUuid: 'a1', toolUseId: 't1', content: numbered(50, 'const app = 1;'), timestamp: ts(2) }),
    ]);
    const [row] = watcher.getBucketData().paths;
    assert.equal(row.path, '/project/src/app.js');
    assert.ok(row.tokens > 0);
    assert.equal(row.bContribution, 0);
    assert.equal(watcher.getBucketData().bDefault, watcher.getBucketData().dead);
  });
});

describe('getBucketData', () => {
  test('splits skills from paths and uses the lastTurn field', () => {
    const watcher = compose();
    apply(watcher, [
      userMessage({ uuid: 'u0', text: 'go', timestamp: ts(0) }),
      step('a1', 'm1', { input: 10000, output: 5 }, [
        { type: 'tool_use', id: 't1', name: 'Read', input: { file_path: '/p/a.js' } },
        { type: 'tool_use', id: 't2', name: 'Skill', input: { skill: 'brainstorming' } },
      ]),
      toolResult({ uuid: 'r1', parentUuid: 'a1', toolUseId: 't1', content: numbered(2, 'const a = 1;'), timestamp: ts(2) }),
      toolResult({ uuid: 'r2', parentUuid: 'r1', toolUseId: 't2', content: 'Launching skill: brainstorming', timestamp: ts(2) }),
      skillPayloadRow({ uuid: 'r3', parentUuid: 'r2', sourceToolUseID: 't2', text: SKILL_BODY, timestamp: ts(2) }),
      step('a2', 'm2', { cacheRead: 20000, output: 5 }),
    ]);
    const bd = watcher.getBucketData();
    assert.ok(Array.isArray(bd.skills) && bd.skills.length === 1, 'one skill');
    assert.equal(bd.skills[0].name, 'brainstorming', 'the namespace prefix is stripped');
    assert.ok(bd.skills[0].tokens > 100, `skill tokens reflect real content, got ${bd.skills[0].tokens}`);
    assert.ok('lastTurn' in bd.skills[0], 'skills use lastTurn');
    // A skill row carries the same members a path row does, so a consumer reads one shape for both and the tier of a
    // `skill:` key has somewhere to surface. Nothing is scored yet, so each is at the default.
    assert.equal(bd.skills[0].tier, 'N', 'a skill is at N until scored');
    assert.equal(bd.paths[0].tier, 'A');
    assert.equal('userOverride' in bd.skills[0] || 'userOverride' in bd.paths[0], false, 'a row carries no override');
    assert.ok(bd.paths.every(p => !p.path.startsWith('skill:')), 'paths exclude the Skill namespace');
    assert.ok(bd.paths.some(p => p.path === '/p/a.js'), 'the file path is present');
    assert.ok('lastTurn' in bd.paths[0], 'paths use lastTurn');
    assert.equal(bd.paths[0].lastActiveTurn, undefined, 'lastActiveTurn is not a bucket field');
  });

  test('getHeldLines answers the lines a Read of a file holds, and null for a Skill and a path never read', () => {
    const watcher = compose();
    apply(watcher, [
      userMessage({ uuid: 'u0', text: 'go', timestamp: ts(0) }),
      step('a1', 'm1', { input: 10000, output: 5 }, [
        { type: 'tool_use', id: 't1', name: 'Read', input: { file_path: '/p/a.js' } },
        { type: 'tool_use', id: 't2', name: 'Skill', input: { skill: 'brainstorming' } },
      ]),
      toolResult({ uuid: 'r1', parentUuid: 'a1', toolUseId: 't1', content: numbered(2, 'const a = 1;'), timestamp: ts(2) }),
      toolResult({ uuid: 'r2', parentUuid: 'r1', toolUseId: 't2', content: 'Launching skill: brainstorming', timestamp: ts(2) }),
      skillPayloadRow({ uuid: 'r3', parentUuid: 'r2', sourceToolUseID: 't2', text: SKILL_BODY, timestamp: ts(2) }),
      step('a2', 'm2', { cacheRead: 20000, output: 5 }),
    ]);
    assert.deepEqual(watcher.getHeldLines('/p/a.js'), [1, 2]);
    assert.deepEqual(watcher.getHeldLines('/p/a.js'), watcher._engine.heldLines().get('/p/a.js'), 'with no seal the view holds what the Engine does');
    assert.equal(watcher.getHeldLines('/p/never-read.js'), null);
    assert.equal(watcher.getBucketData().skills.length, 1, 'the Skill is held');
    assert.equal(watcher.getHeldLines('skill:brainstorming'), null);

    // A frame that fails on its way retires the view, and what the watcher holds is then unknown, which is no empty surface: here an observation with no ordinal.
    assert.throws(() => watcher.applyHarnessFrame({ transition: 'append', batches: [[{ type: 'epoch-boundary' }]] }));
    assert.throws(() => watcher.getHeldLines('/p/a.js'), /surface/);
    assert.throws(() => watcher.selectHeldLines('/p/a.js', 'x'), /surface/);
    assert.equal(watcher.getHeldLines('skill:brainstorming'), null);
  });

  test('residual arrays carry name/detail and tool fields, never a raw command', () => {
    const watcher = compose();
    apply(watcher, [
      userMessage({ uuid: 'u0', text: 'go', timestamp: ts(0) }),
      step('a1', 'm1', { input: 10000, output: 5 }, [
        { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'npm test' } },
      ]),
      toolResult({ uuid: 'r1', parentUuid: 'a1', toolUseId: 't1', content: 'FAIL '.repeat(200), timestamp: ts(2) }),
      step('a2', 'm2', { cacheRead: 25000, output: 5 }),
    ]);
    const bd = watcher.getBucketData();
    assert.ok(Array.isArray(bd.residual.bash) && Array.isArray(bd.residual.mcp) && Array.isArray(bd.residual.agent));
    assert.ok(bd.residual.bash.some(b => b.name === 'npm test'), `bash uses the extracted feature name, got ${JSON.stringify(bd.residual.bash)}`);
    assert.ok(bd.residual.bash.every(b => b.cmd === undefined), 'no raw command crosses the wire');
    assert.ok(bd.residual.bash[0].tokens > 0);
    assert.ok('lastTurn' in bd.residual.bash[0] && 'detail' in bd.residual.bash[0]);
  });

  test('residual.tool is an empty array while every call is a Bash call', () => {
    const watcher = compose();
    apply(watcher, [
      userMessage({ uuid: 'u0', text: 'go', timestamp: ts(0) }),
      step('a1', 'm1', { input: 10000, output: 5 }, [
        { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'npm test' } },
      ]),
      toolResult({ uuid: 'r1', parentUuid: 'a1', toolUseId: 't1', content: 'FAIL '.repeat(200), timestamp: ts(2) }),
      step('a2', 'm2', { cacheRead: 25000, output: 5 }),
    ]);
    const bd = watcher.getBucketData();
    assert.ok(Array.isArray(bd.residual.tool), 'residual.tool is always an array');
    assert.equal(bd.residual.tool.length, 0, 'a Bash call is a bash-kind residual, not a tool-kind one');
  });

  test('exposes segment, currentTurnSeq and the totals', () => {
    const watcher = compose();
    apply(watcher, [
      userMessage({ uuid: 'u0', text: 'go', timestamp: ts(0) }),
      step('a1', 'm1', { input: 20000, output: 5 }),
      step('a2', 'm2', { cacheRead: 40000, cacheWrite: 3000, output: 5 }),
    ]);
    const bd = watcher.getBucketData();
    assert.equal(typeof bd.segment, 'number', 'segment is exposed for override GC');
    assert.equal(typeof bd.currentTurnSeq, 'number');
    assert.equal(bd.totalResidualRaw, 40000 + 3000 - bd.totalB,
      'raw is the signed stock − B, the channel residual candidates are drawn from');
    assert.equal(bd.totalResidual, Math.max(0, bd.totalResidualRaw), 'the display value is clamped');
    assert.equal(typeof bd.dead, 'number');
  });

  test('the default score is A for every file, whatever its path: a file under node_modules counts in the baseline until it is scored', () => {
    const watcher = compose({ projectRoot: '/project' });
    readProjectFilesAndSkill(watcher);
    const bd = watcher.getBucketData();
    assert.ok(bd.skills.length >= 1, 'at least one skill');

    const app = bd.paths.find(p => p.path === '/project/src/app.js');
    assert.ok(app, 'the in-project path is present');
    const vendored = bd.paths.find(p => p.path === '/project/node_modules/pkg/index.js');
    assert.ok(vendored, 'the vendored path is present');
    assert.deepEqual([app.tier, vendored.tier], ['A', 'A']);

    assert.equal(typeof bd.bDefault, 'number', 'bDefault is exposed');
    assert.equal(bd.bDefault, watcher.getStatus().bDefault, 'it is the stamped baseline');
    assert.ok(bd.bDefault > bd.dead, 'the files and the skill count beside the dead');
    watcher.applyScores({ '/project/node_modules/pkg/index.js': 'N' });
    const taken = watcher.getBucketData();
    assert.ok(taken.bDefault < bd.bDefault, 'the vendored path counted in the baseline it leaves at N');
    assert.ok(taken.bDefault > bd.dead);
  });

  test('a file row and a skill row state no default selection', () => {
    const watcher = compose({ projectRoot: '/project' });
    readProjectFilesAndSkill(watcher);
    const bd = watcher.getBucketData();
    const rows = [...bd.paths, ...bd.skills];
    assert.equal(rows.length, 3, 'both files and the skill are read');
    for (const row of rows) {
      for (const member of ['defaultSelected', 'defaultDiscardReason']) {
        assert.equal(member in row, false, `${row.path ?? row.name} carries no ${member}`);
      }
    }
  });

  test('the panel and the bucket summary read rows with no default selection without throwing: every file and skill row is a scoring object at its formal tier and the summary lists each', () => {
    const watcher = compose({ projectRoot: '/project' });
    readProjectFilesAndSkill(watcher);
    const payload = bucketsPayload({ bucketData: watcher.getBucketData(), status: watcher.getStatus(), sessionId: 'sid-buckets', now: 1000 });

    const leaves = [];
    const walk = nodes => { for (const node of nodes) { if (node.children) walk(node.children); else leaves.push(node); } };
    walk(buildTree(payload));
    const scored = leaves.filter(leaf => leaf.kind === 'file' || leaf.kind === 'skill');
    assert.equal(scored.length, 3);
    assert.deepEqual(scored.map(leaf => [leaf.scorable, leaf.tier]), scored.map(leaf => [true, leaf.kind === 'skill' ? 'N' : 'A']), 'each is at the default tier of its kind');
    assert.deepEqual(scored.map(leaf => Number.isFinite(leaf.contribution)), scored.map(() => true), 'and carries what the baseline counts of it');

    const summary = JSON.parse(JSON.stringify(bucketSummaryPayload(watcher.getBucketData(), 'sid-buckets')));
    assert.equal(summary.paths.length, 2);
    assert.equal(summary.skills.length, 1);
  });
});
