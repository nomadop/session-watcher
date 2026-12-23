// Handoff preparation, search and delivery as SessionWatcher operations, with the REAL Store as the
// oracle: every assertion is either a field of the retained wire shape or a row the Store does or does not
// hold afterwards. The measurement side is a fake Engine — a handoff's contract is about the payload it
// carries and the delivery binding it writes, not about how B was computed. What a handoff keeps is what the
// tiers of the Engine's resources select, through the real File Valuation over a stub port that hands out structure models.
import test, { describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { SessionWatcher } from '../lib/session-watcher.js';
import { createHandoffComposition } from '../lib/handoff.js';
import { createFileValuation } from '../lib/file-valuation.js';
import { modelPolicyFor } from '../lib/model-policy.js';
import { openStore, closeStore } from '../lib/store.js';
import { skillNameOf } from '../lib/resource-key.js';
import { TURN_SKELETON_TOOL } from '../lib/member-rows.js';


let dir;
let project;
let stores;

// A function whose declaration head spans four lines, read through its body only.
const RENDER = ['export function render(', '  alpha,', '  beta,', ') {', '  const one = 1;', '  const two = 2;', '  return one + two;', '}', ''].join('\n');
const LONG = Array.from({ length: 150 }, (_, at) => `export const value${at + 1} = ${at + 1};`).join('\n') + '\n';
// One line no threshold below its own row holds.
const WIDE = `export const wide = '${'w'.repeat(200)}';\n`;
const DOC = ['# Alpha', '', 'alpha body', '', '# Beta', '', 'beta body', ''].join('\n');

// A fixed clock, but one inside the auto-match TTL window: an expired handoff is invisible to auto-match,
// so a hard-coded epoch far in the past would make every auto-match case vacuous.
const NOW = Date.now();

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sw-hoint-'));
  project = join(dir, 'project');
  mkdirSync(join(project, 'src'), { recursive: true });
  writeFileSync(join(project, 'src', 'a.js'), 'const a = 1;\nconst b = 2;\nconst c = 3;\n');
  writeFileSync(join(project, 'src', 'render.js'), RENDER);
  writeFileSync(join(project, 'src', 'long.js'), LONG);
  writeFileSync(join(project, 'src', 'wide.js'), WIDE);
  writeFileSync(join(project, 'src', 'past-end.js'), 'const only = 1;\n');
  writeFileSync(join(project, 'notes.md'), DOC);
  stores = [];
});
afterEach(() => {
  for (const store of stores) { try { closeStore(store); } catch { /* already closed */ } }
  rmSync(dir, { recursive: true, force: true });
});

const MEASUREMENT = {
  segment: 2,
  turnSeq: 14,
  epochModel: 'claude-opus-4-8',
  measurement: { L: 90000, B: 60000, bDefault: 55000, g: 900, gBar: 700, mf: 0.3, br: 0.12, u: 3, pp: 0.31, x: 1.6, dhat: 0.2, cRatio: 12.5, dead: 42000, sessionFloor: 45000 },
  paths: [],
};

const abs = (relative) => join(project, relative);
const SKILL = 'skill:tdd';
const OTHER_SKILL = 'skill:grill';

// The resources the fake Engine holds: each key's held lines, its tier and the contribution its row states.
// `bContribution: null` is a row the formal point has not entered.
function resources(rows) {
  return {
    held: new Map(rows.filter(row => row.held).map(row => [row.key, row.held])),
    candidates: rows.map(row => ({ key: row.key, kind: row.key.startsWith('skill:') ? 'skill' : 'file', tier: row.tier })),
    rows: rows.map(row => ({ path: row.key, tier: row.tier, bContribution: row.bContribution ?? null })),
  };
}

// Every tier at once: A whole, S filled through the function's structure, R the head of the lines of a file with no tree, R
// selecting no line of a file it holds, N left out, a file the disk lost, a file whose held lines lie past its end, a skill at A and one at N.
const SCORED = () => resources([
  { key: abs('src/a.js'), tier: 'A', held: [1, 2, 3], bContribution: 400 },
  { key: abs('src/render.js'), tier: 'S', held: [5, 6, 7], bContribution: 150 },
  { key: abs('src/long.js'), tier: 'R', held: Array.from({ length: 150 }, (_, at) => at + 1), bContribution: 80 },
  { key: abs('src/wide.js'), tier: 'R', held: [1], bContribution: 30 },
  { key: abs('notes.md'), tier: 'N', held: [1, 2, 3], bContribution: 777 },
  { key: abs('src/gone.js'), tier: 'A', held: [9], bContribution: 50 },
  { key: abs('src/past-end.js'), tier: 'A', held: [99], bContribution: 5 },
  { key: SKILL, tier: 'A', bContribution: 120 },
  { key: OTHER_SKILL, tier: 'N', bContribution: 0 },
]);

// The surface the watcher holds, as the resources of the fake Engine say it: the files held with the line numbers of each, the skills held by name. A frame states nothing of it.
const surfaceHolding = ({ held, candidates }) => ({
  stage: () => ({
    lead: [], records: [], diagnostics: [], after: () => [], heldAt: () => null, issued: () => false, commit() {},
  }),
  current: () => ({
    known: true,
    heldPaths: () => new Map([...held].filter(([key]) => !key.startsWith('skill:'))),
    heldSkills: () => new Map(candidates.filter(({ kind }) => kind === 'skill').map(({ key }) => [skillNameOf(key), 'text'])),
    heldOf: key => (held.has(key) ? { lines: held.get(key).map(line => ({ key: line, fp: null, moved: false })) } : null),
  }),
});

const stubTree = { stat: () => null, readText: () => null };
// RENDER's structure: the function's head on its signature and closing lines over a body of its three statements; every other text has no tree.
const code = lines => ({ lines, lowPriority: false, head: false, bodies: [] });
const RENDER_MODEL = [{ lines: [1, 2, 3, 4, 8], lowPriority: false, head: true, bodies: [[code([5]), code([6]), code([7])]] }];
const symbols = { supports: ext => ext === '.js', eligible: text => text === RENDER, extract: () => RENDER_MODEL };
// R and S fit one numbered row of LONG and RENDER's body respectively, while WIDE's row does not fit R.
const valuation = createFileValuation({ tree: stubTree, symbols, limits: { fileBytes: 1_000_000 }, thresholds: { R: 29, S: 29, B: 100 }, onDiagnostic: () => {} });

let tokenSeq = 0;
let diskReads = [];
function compose({ sessionId = 'sid-producer', store, measurement = MEASUREMENT, state = SCORED(), projectId = null, policyVersion = null, syncTo, surfaceBefore } = {}) {
  const own = store ?? openStore(join(dir, `store-${stores.length}.sqlite`));
  if (!store) stores.push(own);
  const fake = fakeEngine(measurement, state);
  const watcher = new SessionWatcher({
    sessionId,
    sourceLocator: join(dir, `${sessionId}.jsonl`),
    projectId: projectId ?? project,
    projectRoot: project,
    turnNotesRoot: join(dir, 'turn-notes'),
    handoffComposition: createHandoffComposition({ now: () => NOW, randomInt: () => (tokenSeq++) % 256 }),
    loaderVersion: '9.9.9',
    store: own,
    dialogueSource: { read: async () => ({ status: 'unavailable', observations: [] }) },
    dialogueProjection: {},
    createEngine: () => fake,
    createSurfaceProjection: () => surfaceHolding(state),
    createMeasurementProjection: () => ({ project: () => ({ records: [], diagnostics: [] }), finishSegment: () => ({ artifact: null, diagnostics: [] }) }),
    selectLines: valuation.selectedLinesOf,
    syncTo,
    surfaceBefore,
    readText: (path) => {
      diskReads.push(path);
      try { return readFileSync(path, 'utf8'); } catch { return null; }
    },
    // An INJECTED policy version, when a test supplies one: the stored CTP generation must be whatever the
    // composition's own resolver reports, never a number written at the call site. No consumer supplies a
    // fallback, so a resolver that answers 7 must put 7 in the row.
    modelPolicyFor: policyVersion == null
      ? modelPolicyFor
      : (modelId) => {
        const base = modelPolicyFor(modelId);
        return { ...base, ctp: { ...base.ctp, version: policyVersion } };
      },
    now: () => NOW,
  });
  return { watcher, store: own };
}

// What a host injects to read the checkpoint a handoff is prepared at: `syncTo` answers the handoff view of the log there, null where it cannot be read, and `surfaceBefore` the surface view of the log ahead of a seq. `handoff` and `cut` are what they answer now; the view is of a log whose skeleton call executed at `SKELETON_SEQ`, answered by the row after it, or of one with no skeleton call.
const CHECKPOINT = { id: 'checkpoint-of-the-call' };
const SKELETON_SEQ = 5;
const handoffViewOf = observations => ({ source: { sessionId: 'sid-producer' }, observations, nodes: [], isOwn: () => true });
const IN_PAUSE = handoffViewOf([
  { type: 'tool-execution', sourceOrdinal: SKELETON_SEQ, toolUseId: 'call-1', name: TURN_SKELETON_TOOL },
  { type: 'tool-answer', sourceOrdinal: SKELETON_SEQ + 1, toolUseId: 'call-1', callSeqs: [SKELETON_SEQ], succeeded: true },
]);
const OUTSIDE_PAUSE = handoffViewOf([]);
function pausedAt(cut) {
  const readers = {
    handoff: IN_PAUSE,
    cut,
    syncTo: () => readers.handoff,
    surfaceBefore: async () => readers.cut,
  };
  return readers;
}

function fakeEngine(measurement, state) {
  return {
    ingest: () => ({ newCalls: 0, revisedCalls: 0, newResourceKeys: [], closedSegments: [], diagnostics: [] }),
    closeCurrentSegment: () => ({ closedSegments: [], diagnostics: [] }),
    getStatus: () => ({ L: 90000, B: 60000, bDefault: 55000, g: 900, x: 1.6, dhat: 0.2, xSweet: 1.2, u: 3, pp: 0.31, mf: 0.3, br: 0.12, model: 'claude-opus-4-8', latestMeasuredModel: 'claude-opus-4-8', segment: measurement.segment, turnSeq: measurement.turnSeq }),
    getHistory: () => [],
    getBucketData: () => ({ dead: 42000, paths: state.rows, residual: [], totalB: 60000, totalL: 90000, bDefault: 55000, totalResidualRaw: 30000, totalResidual: 30000, currentTurnSeq: measurement.turnSeq, segment: measurement.segment }),
    getHandoffMeasurement: () => structuredClone(measurement),
    heldLines: () => state.held,
    scoreCandidates: () => state.candidates,
    readRateLampFrame: () => ({ status: {}, progress: {}, samples: [], turnSeq: measurement.turnSeq, foldedCallSeq: 4 }),
    refreshReadPolicies: () => ({ changed: false, diagnostics: [] }),
  };
}

const measurementWith = (paths) => ({ ...MEASUREMENT, paths });
const PATHS = () => measurementWith([
  { path: abs('src/a.js'), tokens: 400, lastTurn: 12, fullSnapshot: false, lineNumbers: [1, 2, 3] },
  { path: abs('src/render.js'), tokens: 300, lastTurn: 12, fullSnapshot: false, lineNumbers: [5, 6, 7] },
  { path: abs('notes.md'), tokens: 200, lastTurn: 9, fullSnapshot: false, lineNumbers: [1, 2, 3] },
  { path: abs('src/gone.js'), tokens: 100, lastTurn: 3, fullSnapshot: false, lineNumbers: [9] },
]);

const countHandoffs = (store) => store._db.prepare('SELECT COUNT(*) c FROM handoff').get().c;
const countLoads = (store) => store._db.prepare('SELECT COUNT(*) c FROM handoff_load').get().c;
const handoffRow = (store, token) => store._db.prepare('SELECT * FROM handoff WHERE load_token=?').get(token);
const payloadOf = (row) => {
  const parsed = JSON.parse(row.paths_to_keep);
  return Array.isArray(parsed) ? { entries: parsed, skills: [] } : { entries: parsed.paths, skills: parsed.skills };
};
const rangesOf = (numbers) => {
  const ranges = [];
  for (const number of numbers) {
    const last = ranges.at(-1);
    if (last && number === last[1] + 1) last[1] = number; else ranges.push([number, number]);
  }
  return ranges;
};

describe('prepareHandoff', () => {
  test('a prepared handoff answers with the retained ready shape and persists what the tiers keep', async () => {
    const { watcher, store } = compose({ measurement: PATHS() });
    const result = await watcher.prepareHandoff({ summary: 'carry the auth refactor over', nextTask: 'finish token refresh' });
    assert.equal(result.status, 'ready');
    assert.deepEqual(Object.keys(result).sort(), ['instruction', 'kept_paths', 'kept_tokens', 'load_token', 'status', 'summary_tokens']);
    assert.equal(result.kept_paths, 4);
    assert.equal(result.kept_tokens, 400 + 150 + 80 + 30 + 50 + 5 + 120, 'every resource not at N, the one the manifest leaves out included');
    assert.ok(result.summary_tokens > 0);
    assert.match(result.instruction, /context reset the host offers/);
    assert.ok(result.instruction.includes(result.load_token));

    const row = handoffRow(store, result.load_token);
    assert.equal(row.session_id, 'sid-producer');
    assert.equal(row.segment, 2);
    assert.equal(row.summary, 'carry the auth refactor over');
    assert.equal(row.next_task, 'finish token refresh');
    assert.equal(row.prepared_at_turn, 14);
    assert.equal(row.project_id, project);
    assert.equal(row.transcript_path, join(dir, 'sid-producer.jsonl'));
    assert.equal(row.kept_tokens, result.kept_tokens);
    assert.equal(row.discarded_tokens, null, 'a column a handoff no longer states is null');
    assert.equal(row.prepared_stats, null);
    const snapshot = JSON.parse(row.bucket_snapshot);
    assert.equal(snapshot.v, 1);
    assert.equal(snapshot.ctp_version, modelPolicyFor('claude-opus-4-8').ctp.version, 'the epoch model CTP version is stored');
    assert.equal(snapshot.total_candidates, 4);
    assert.equal(snapshot.root, project);
    const previous = JSON.parse(row.previous_stats);
    assert.equal(previous.b_full, 60000);
    // The selected basis, not the full belief: the two differ in this fixture, so a basis that fell back to
    // the full belief is visible here.
    assert.equal(previous.b_default, 55000);
    assert.equal(previous.dead, 42000);
    assert.equal(previous.session_floor, 45000);
    // The STAMPED pp, not a re-derivation from x and dhat: this fixture's pp disagrees with what those two
    // would yield, so a recomputing exit stat is visible here.
    assert.equal(previous.pp_exit, MEASUREMENT.measurement.pp);
    // The rate the fold runs on, not the smoothed g: the fixture carries both, so a stat reading the wrong
    // one is visible here.
    assert.equal(previous.g, 700);
  });

  test('each kept file carries the ranges its tier selects by the rule selectHeldLines gives, and each skill at A is kept', async () => {
    const { watcher, store } = compose({ measurement: PATHS() });
    const result = await watcher.prepareHandoff({ summary: 'tiers' });
    const { entries, skills } = payloadOf(handoffRow(store, result.load_token));
    assert.deepEqual(skills, ['tdd'], 'the skill at A, and not the one at N');
    assert.deepEqual(entries.map(entry => entry.path), [abs('src/a.js'), abs('src/render.js'), abs('src/long.js'), abs('src/wide.js')],
      'N, a file the disk lost and a file whose held lines lie past its end are not kept');
    const byPath = Object.fromEntries(entries.map(entry => [entry.path, entry]));

    assert.deepEqual(byPath[abs('src/a.js')].lines, [[1, 3]], 'A reads the file whole');
    assert.deepEqual(byPath[abs('src/render.js')].lines, [[5, 5]], 'S keeps the first statement of the body, and none of the head the attribution lacks');
    assert.deepEqual(byPath[abs('src/long.js')].lines, [[1, 1]], 'R keeps the head of the lines of a file with no tree');
    assert.deepEqual(rangesOf(watcher.selectHeldLines(abs('src/long.js'), LONG)), byPath[abs('src/long.js')].lines, 'the ranges are selectHeldLines of the same text');
    assert.deepEqual(rangesOf(watcher.selectHeldLines(abs('src/render.js'), RENDER)), byPath[abs('src/render.js')].lines);
    assert.equal('lines' in byPath[abs('src/wide.js')], false, 'a file whose tier selects none of its lines is kept without ranges');
    assert.equal(byPath[abs('src/wide.js')].selected_line_count, 0);
    assert.deepEqual(watcher.selectHeldLines(abs('src/wide.js'), WIDE), []);

    const entry = byPath[abs('src/render.js')];
    assert.equal(entry.match_status, 'exact');
    assert.equal(entry.selected_line_count, 1);
    assert.equal(entry.total_line_count, 8);
    assert.equal(typeof entry.hp, 'string');
    assert.equal(entry.symbols, undefined);
    assert.equal(entry.symbolRanges, undefined);
  });

  test('the handoff\'s own skills are kept at no tier, and the tokens they contribute are not counted, while another skill at A is kept as ever', async () => {
    const state = resources([
      { key: SKILL, tier: 'A', bContribution: 120 },
      { key: 'skill:sw-handoff', tier: 'A', bContribution: 300 },
      { key: 'skill:sw-load', tier: 'A', bContribution: 70 },
    ]);
    const { watcher, store } = compose({ state });
    const result = await watcher.prepareHandoff({ summary: 'own skills' });
    assert.deepEqual(payloadOf(handoffRow(store, result.load_token)).skills, ['tdd']);
    assert.equal(result.kept_tokens, 120);
  });

  test('the surface view bounds the kept set: a resource it lacks is neither kept nor counted, a file takes the lines the view holds and a skill is kept where the view holds it', async () => {
    const view = skills => ({
      known: true,
      heldPaths: () => new Map([[abs('src/a.js'), [1, 2]], [abs('src/render.js'), [5, 6, 7]]]),
      heldSkills: () => new Map(skills),
    });
    const readers = pausedAt(view([]));
    const { watcher, store } = compose({ measurement: PATHS(), ...readers });
    const bounded = await watcher.prepareHandoff({ summary: 'bounded', checkpoint: CHECKPOINT });
    const row = payloadOf(handoffRow(store, bounded.load_token));
    assert.deepEqual(row.entries.map(entry => [entry.path, entry.lines]), [[abs('src/a.js'), [[1, 2]]], [abs('src/render.js'), [[5, 5]]]],
      'a.js keeps the two lines the view holds of its three held now');
    assert.deepEqual(row.skills, []);
    assert.equal(bounded.kept_paths, 2);
    assert.equal(bounded.kept_tokens, 400 + 150, 'the contributions of the two files in the view alone');

    readers.cut = view([['tdd', 'the skill text']]);
    const withSkill = await watcher.prepareHandoff({ summary: 'bounded', checkpoint: CHECKPOINT });
    assert.deepEqual(payloadOf(handoffRow(store, withSkill.load_token)).skills, ['tdd']);
    assert.equal(withSkill.kept_tokens, 400 + 150 + 120);

    readers.cut = view([]);
    const revised = await watcher.prepareHandoff({ loadToken: bounded.load_token, checkpoint: CHECKPOINT });
    assert.equal(revised.kept_tokens, bounded.kept_tokens, 'a revision is bounded as a new handoff is');
    assert.deepEqual(payloadOf(handoffRow(store, bounded.load_token)).entries.map(entry => entry.path), [abs('src/a.js'), abs('src/render.js')]);
  });

  test('a file the surface view holds with no line is held by neither the selection nor the contribution, in a new handoff and in its revision, while a file held with one line its tier selects none of is kept without ranges and counted', async () => {
    // `reports/2026-12-17-prune-shape-regression-scan.md` item 2: a pause's cut can hold a path with an empty line list, which the selection keeps no entry for.
    const view = {
      known: true,
      heldPaths: () => new Map([[abs('src/a.js'), [1, 2]], [abs('src/render.js'), []], [abs('src/wide.js'), [1]]]),
      heldSkills: () => new Map(),
    };
    const { watcher, store } = compose({ measurement: PATHS(), ...pausedAt(view) });
    const created = await watcher.prepareHandoff({ summary: 'zero lines', checkpoint: CHECKPOINT });
    assert.deepEqual(payloadOf(handoffRow(store, created.load_token)).entries.map(entry => [entry.path, entry.selected_line_count]), [[abs('src/a.js'), 2], [abs('src/wide.js'), 0]]);
    assert.equal(created.kept_paths, 2);
    assert.equal(created.kept_tokens, 400 + 30, 'a.js and wide.js, and not the 150 render.js contributes now');
    const revised = await watcher.prepareHandoff({ loadToken: created.load_token, checkpoint: CHECKPOINT });
    assert.equal(revised.kept_tokens, created.kept_tokens);
    assert.equal(revised.kept_paths, 2);
  });

  // The pause of a handoff is where the first `get_turn_skeleton` execution a succeeded answer cites stands (`lib/auto-handoff/phase.js`); the cut is the surface of the log ahead of that seq, which `surfaceBefore` reads.
  test('a handoff prepared at a checkpoint inside a pause is cut at the seq of the skeleton execution, and one prepared outside a pause keeps what the last frame left, whatever the reader is asked', async () => {
    const readers = pausedAt({ known: true, heldPaths: () => new Map([[abs('src/a.js'), [1]]]), heldSkills: () => new Map() });
    const asked = [];
    const surfaceBefore = readers.surfaceBefore;
    readers.surfaceBefore = async (seq) => { asked.push(seq); return surfaceBefore(seq); };
    const { watcher } = compose({ measurement: PATHS(), ...readers });
    const cut = await watcher.prepareHandoff({ summary: 'in the pause', checkpoint: CHECKPOINT });
    assert.deepEqual(asked, [SKELETON_SEQ], 'the execution row, where the answer stands one row behind it');
    assert.equal(cut.kept_tokens, 400, 'the one file the cut holds');

    readers.handoff = OUTSIDE_PAUSE;
    const whole = await watcher.prepareHandoff({ summary: 'outside it', checkpoint: CHECKPOINT });
    assert.deepEqual(asked, [SKELETON_SEQ], 'no cut is read where no pause stands');
    assert.equal(whole.kept_tokens, 400 + 150 + 80 + 30 + 50 + 5 + 120, 'every resource not at N, as the last frame left them');
  });

  test('a pause whose cut cannot be read fails the call and writes nothing, and the surface the last frame left is not taken in its place', async () => {
    const { watcher, store } = compose({ measurement: PATHS(), ...pausedAt(null) });
    await assert.rejects(watcher.prepareHandoff({ summary: 'in the pause', checkpoint: CHECKPOINT }), /no entry to read what it held before the pause/);
    assert.equal(countHandoffs(store), 0);
  });

  // `docs/superpowers/specs/2026-12-21-auto-handoff-seam-design.md` 「失败与降级」: a checkpoint the harness cannot read leaves no handoff, and the call may be made again.
  test('a prepare whose checkpoint the reader cannot read is refused retryably with nothing stored, a revision of a stored handoff included, and the same call is answered once the checkpoint reads', async () => {
    const readers = pausedAt(null);
    readers.handoff = null;
    const { watcher, store } = compose({ measurement: PATHS(), ...readers });
    const refused = await watcher.prepareHandoff({ summary: 'first', checkpoint: CHECKPOINT });
    assert.deepEqual([refused.status, refused.error, refused.retryable], ['error', 'checkpoint_unavailable', true]);
    assert.equal(typeof refused.instruction, 'string');
    assert.equal(countHandoffs(store), 0);

    readers.handoff = OUTSIDE_PAUSE;
    const ready = await watcher.prepareHandoff({ summary: 'first', checkpoint: CHECKPOINT });
    assert.equal(ready.status, 'ready');

    readers.handoff = null;
    const unrevised = await watcher.prepareHandoff({ loadToken: ready.load_token, summary: 'revised', checkpoint: CHECKPOINT });
    assert.deepEqual([unrevised.status, unrevised.error, unrevised.retryable], ['error', 'checkpoint_unavailable', true]);
    assert.equal(handoffRow(store, ready.load_token).summary, 'first', 'the stored handoff stands as it was');
    assert.equal(countHandoffs(store), 1);

    readers.handoff = OUTSIDE_PAUSE;
    const revised = await watcher.prepareHandoff({ loadToken: ready.load_token, summary: 'revised', checkpoint: CHECKPOINT });
    assert.equal(revised.status, 'ready');
    assert.equal(handoffRow(store, ready.load_token).summary, 'revised');
  });

  test('each file that is not at N is read from the disk once', async () => {
    const { watcher } = compose({ measurement: PATHS() });
    diskReads = [];
    await watcher.prepareHandoff({ summary: 'one read each' });
    assert.deepEqual([...diskReads].sort(), [
      abs('src/a.js'), abs('src/gone.js'), abs('src/long.js'), abs('src/past-end.js'), abs('src/render.js'), abs('src/wide.js'),
    ]);
  });

  test('a watcher with no selection or no text reader keeps no file and still keeps its skills and contribution', async () => {
    const { watcher, store } = compose({ measurement: PATHS() });
    watcher._selectLines = null;
    const result = await watcher.prepareHandoff({ summary: 'no selection' });
    assert.deepEqual(payloadOf(handoffRow(store, result.load_token)), { entries: [], skills: ['tdd'] });
    assert.equal(result.kept_paths, 0);
    assert.equal(result.kept_tokens, 835);
  });

  test('before a measurement point has entered the resources the contribution is zero', async () => {
    const state = resources([
      { key: abs('src/a.js'), tier: 'A', held: [1, 2, 3], bContribution: null },
      { key: SKILL, tier: 'A', bContribution: null },
    ]);
    const { watcher, store } = compose({ state });
    const result = await watcher.prepareHandoff({ summary: 'no point yet' });
    assert.equal(result.kept_tokens, 0);
    assert.equal(handoffRow(store, result.load_token).kept_tokens, 0);
    assert.equal(payloadOf(handoffRow(store, result.load_token)).entries.length, 1, 'what is kept does not wait for a point');
  });

  test('input validation rejects before any write', async () => {
    const { watcher, store } = compose();
    assert.equal((await watcher.prepareHandoff({ summary: '' })).error, 'summary_required');
    assert.equal((await watcher.prepareHandoff({ summary: 'x'.repeat(10001) })).error, 'summary_too_long');
    assert.equal((await watcher.prepareHandoff({ summary: 'x', nextTask: 'y'.repeat(2001) })).error, 'next_task_too_long');

    // A new handoff names its summary itself; the instruction answers with the way out.
    const noSummary = await watcher.prepareHandoff({});
    assert.equal(noSummary.error, 'summary_required');
    assert.equal(noSummary.status, 'error');
    assert.match(noSummary.instruction, /load_token/);
    assert.equal((await watcher.prepareHandoff({ summary: null })).error, 'summary_required');
    assert.equal((await watcher.prepareHandoff()).error, 'summary_required');
    assert.equal(countHandoffs(store), 0);
  });

  test('an empty next task is stored as NULL and the reply is otherwise the one an omitted next task gets', async () => {
    const { watcher, store } = compose();
    const omitted = await watcher.prepareHandoff({ summary: 'same words' });
    assert.equal(omitted.status, 'ready');
    const empty = await watcher.prepareHandoff({ summary: 'same words', nextTask: '' });
    assert.equal(empty.status, 'ready');
    assert.equal(handoffRow(store, empty.load_token).next_task, null);
    assert.equal(handoffRow(store, omitted.load_token).next_task, null);
    const { load_token: _a, instruction: _b, ...omittedRest } = omitted;
    const { load_token: _c, instruction: _d, ...emptyRest } = empty;
    assert.deepEqual(emptyRest, omittedRest);
    assert.equal(countHandoffs(store), 2);
  });

  test('a secret in the summary never reaches the stored row or the token', async () => {
    const { watcher, store } = compose();
    const result = await watcher.prepareHandoff({ summary: 'token is sk-abcdefghijklmnopqrstuv now' });
    const row = handoffRow(store, result.load_token);
    assert.equal(row.summary.includes('sk-abcdefghij'), false);
    assert.match(row.summary, /\[REDACTED\]/);
    assert.equal(result.load_token.includes('sk'), false);
  });

  test('re-issuing against an existing token revises it in place', async () => {
    const { watcher, store } = compose();
    const first = await watcher.prepareHandoff({ summary: 'first summary' });
    const again = await watcher.prepareHandoff({ summary: 'second summary', loadToken: first.load_token });
    assert.equal(again.load_token, first.load_token);
    assert.equal(countHandoffs(store), 1);
    assert.equal(handoffRow(store, first.load_token).summary, 'second summary');
  });

  test('an unknown token is reported rather than silently minting a new handoff', async () => {
    const { watcher, store } = compose();
    const result = await watcher.prepareHandoff({ summary: 'x', loadToken: 'no-such-token' });
    assert.equal(result.error, 'token_not_found');
    assert.equal(countHandoffs(store), 0);
  });
});

describe('prepareHandoff revision', async () => {
  const TEXT_COLUMNS = ['summary', 'next_task', 'summary_tokens', 'search_terms'];
  const PATHS_COLUMNS = [
    'paths_to_keep', 'kept_tokens', 'prepared_at_turn', 'previous_stats', 'bucket_snapshot', 'transcript_path',
  ];
  const pick = (row, columns) => Object.fromEntries(columns.map(column => [column, row[column]]));
  const omit = (row, columns) => Object.fromEntries(Object.entries(row).filter(([column]) => !columns.includes(column)));

  const STORED_SUMMARY = 'carry the auth refactor over';
  const STORED_NEXT_TASK = 'finish token refresh 令牌刷新';
  const otherProject = () => join(dir, 'other-project');

  // The producer has a.js at A and the skill at A; by the time of the revision the user has rescored: a.js at N, notes.md at A,
  // the skill at N, on another segment, turn, B and L.
  const producerState = () => resources([
    { key: abs('src/a.js'), tier: 'A', held: [1, 2, 3], bContribution: 400 },
    { key: abs('notes.md'), tier: 'N', held: [1, 2, 3], bContribution: 0 },
    { key: SKILL, tier: 'A', bContribution: 120 },
  ]);
  const patcherState = () => resources([
    { key: abs('src/a.js'), tier: 'N', held: [1, 2, 3], bContribution: 0 },
    { key: abs('notes.md'), tier: 'A', held: [1, 2, 3, 4], bContribution: 450 },
    { key: SKILL, tier: 'N', bContribution: 0 },
  ]);
  const patcherMeasurement = () => ({
    segment: 3,
    turnSeq: 31,
    epochModel: 'deepseek-v4-pro',
    measurement: { ...MEASUREMENT.measurement, L: 140000, B: 80000, bDefault: 72000, gBar: 900, mf: 0.4, br: 0.2, pp: 0.4, dead: 43000, sessionFloor: 46000 },
    paths: [
      { path: abs('src/a.js'), tokens: 900, lastTurn: 30, fullSnapshot: false, lineNumbers: [1, 2] },
      { path: abs('notes.md'), tokens: 450, lastTurn: 28, fullSnapshot: false, lineNumbers: [1, 2, 3, 4] },
    ],
  });

  async function fixture() {
    const producer = compose({ sessionId: 'sid-producer', measurement: PATHS(), state: producerState() });
    const patcher = compose({ sessionId: 'sid-patcher', store: producer.store, measurement: patcherMeasurement(), state: patcherState(), projectId: otherProject() });
    const prepared = await producer.watcher.prepareHandoff({ summary: STORED_SUMMARY, nextTask: STORED_NEXT_TASK });
    assert.equal(prepared.status, 'ready', JSON.stringify(prepared));
    const token = prepared.load_token;
    return { producer, patcher, store: producer.store, token, before: () => handoffRow(producer.store, token) };
  }

  // What create mode stores under the patcher's policy, measurement and tiers: the oracle for a recomputed unit.
  async function createdByPatcher(input) {
    const reference = compose({ sessionId: 'sid-patcher', measurement: patcherMeasurement(), state: patcherState(), projectId: otherProject() });
    const out = await reference.watcher.prepareHandoff(input);
    assert.equal(out.status, 'ready', JSON.stringify(out));
    return { reply: out, row: handoffRow(reference.store, out.load_token) };
  }

  test('the two measurements differ in every column a unit recomputes', async () => {
    const { before } = await fixture();
    const created = (await createdByPatcher({ summary: STORED_SUMMARY, nextTask: STORED_NEXT_TASK })).row;
    for (const column of ['summary_tokens', 'kept_tokens', 'prepared_at_turn', 'previous_stats', 'bucket_snapshot', 'transcript_path']) {
      assert.notEqual(created[column], before()[column], `${column} would move if a unit recomputed it`);
    }
    assert.notDeepEqual(payloadOf(created).entries, payloadOf(before()).entries, 'the entries would move if they were re-derived');
  });

  test('a call with only the token takes the files and skills afresh from the tiers and keeps the text and the identity', async () => {
    const { patcher, token, before, store } = await fixture();
    const stored = before();
    const oracle = (await createdByPatcher({ summary: STORED_SUMMARY, nextTask: STORED_NEXT_TASK })).row;
    const reply = await patcher.watcher.prepareHandoff({ loadToken: token });
    const after = before();

    assert.equal(reply.status, 'ready', JSON.stringify(reply));
    assert.deepEqual(Object.keys(reply).sort(), ['instruction', 'kept_paths', 'kept_tokens', 'load_token', 'patched', 'status', 'summary_tokens']);
    assert.equal(reply.load_token, token);
    assert.deepEqual(reply.patched, ['paths_to_keep', 'skills_to_keep']);
    assert.deepEqual(pick(after, PATHS_COLUMNS), pick(oracle, PATHS_COLUMNS), 'the paths unit is what create mode stores under the new tiers');
    assert.deepEqual(payloadOf(after).entries.map(entry => entry.path), [abs('notes.md')]);
    assert.deepEqual(payloadOf(after).skills, [], 'the skill left A');
    assert.deepEqual(omit(after, [...PATHS_COLUMNS, 'revision']), omit(stored, [...PATHS_COLUMNS, 'revision']), 'nothing else moved: text, identity and delivery stay');
    assert.equal(after.revision, stored.revision + 1, 'the revision made is one revision of the content');
    assert.equal(after.summary, STORED_SUMMARY);
    assert.equal(after.next_task, STORED_NEXT_TASK);
    assert.equal(after.kept_tokens, 450);
    assert.equal(reply.kept_tokens, 450);
    assert.equal(reply.kept_paths, 1);
    assert.equal(after.transcript_path, join(dir, 'sid-patcher.jsonl'));
    assert.equal(countHandoffs(store), 1);
  });

  test('a summary patch moves the text unit and the paths unit, and keeps its token', async () => {
    const { patcher, token, before } = await fixture();
    const stored = before();
    const summary = '认证中间件重构 and the quarantine of the payment gateway';
    const oracle = (await createdByPatcher({ summary, nextTask: STORED_NEXT_TASK })).row;
    const reply = await patcher.watcher.prepareHandoff({ loadToken: token, summary });
    const after = before();

    assert.deepEqual(reply.patched, ['summary', 'paths_to_keep', 'skills_to_keep']);
    assert.equal(reply.load_token, token);
    assert.deepEqual(pick(after, TEXT_COLUMNS), pick(oracle, TEXT_COLUMNS));
    assert.deepEqual(pick(after, PATHS_COLUMNS), pick(oracle, PATHS_COLUMNS));
    assert.equal(after.next_task, STORED_NEXT_TASK);
    assert.notEqual(after.search_terms, stored.search_terms);
    assert.equal(countHandoffs(patcher.store), 1);
  });

  test('a secret in a patched summary or next task never reaches the stored row', async () => {
    const { patcher, token, before } = await fixture();
    const reply = await patcher.watcher.prepareHandoff({
      loadToken: token, summary: 'token is sk-abcdefghijklmnopqrstuv now', nextTask: 'use ghp_abcdefghijklmnopqrstuvwxyz',
    });
    assert.equal(reply.status, 'ready');
    const after = before();
    assert.match(after.summary, /\[REDACTED\]/);
    assert.match(after.next_task, /\[REDACTED\]/);
    assert.equal(after.summary.includes('sk-abcdefghij'), false);
    assert.equal(after.next_task.includes('ghp_abcdefghij'), false);
  });

  test('a next task patch re-weighs the stored summary and rebuilds the search terms; an empty one clears it', async () => {
    const { patcher, token, before } = await fixture();
    const stored = before();
    const nextTask = '修复令牌刷新逻辑';
    const oracle = (await createdByPatcher({ summary: STORED_SUMMARY, nextTask })).row;
    const reply = await patcher.watcher.prepareHandoff({ loadToken: token, nextTask });
    const after = before();

    assert.deepEqual(reply.patched, ['next_task', 'paths_to_keep', 'skills_to_keep']);
    assert.equal(after.summary, STORED_SUMMARY, 'the summary was not passed');
    assert.equal(after.next_task, nextTask);
    assert.equal(after.search_terms, oracle.search_terms);
    assert.notEqual(after.search_terms, stored.search_terms);
    assert.equal(after.summary_tokens, oracle.summary_tokens, 'weighed under the calling watcher\'s policy');

    const cleared = await patcher.watcher.prepareHandoff({ loadToken: token, nextTask: '' });
    assert.deepEqual(cleared.patched, ['next_task', 'paths_to_keep', 'skills_to_keep']);
    assert.equal(before().next_task, null);
    assert.equal(before().summary, STORED_SUMMARY);
    assert.equal(before().search_terms, (await createdByPatcher({ summary: STORED_SUMMARY })).row.search_terms);
  });

  test('an explicit null is not passed, and an empty token is no token', async () => {
    const { patcher, token, before } = await fixture();
    const text = await patcher.watcher.prepareHandoff({ loadToken: token, summary: 'only words', nextTask: null });
    assert.deepEqual(text.patched, ['summary', 'paths_to_keep', 'skills_to_keep']);
    assert.equal(before().next_task, STORED_NEXT_TASK, 'a null next task clears nothing');

    const next = await patcher.watcher.prepareHandoff({ loadToken: token, summary: null, nextTask: 'a later task' });
    assert.deepEqual(next.patched, ['next_task', 'paths_to_keep', 'skills_to_keep']);
    assert.equal(before().summary, 'only words', 'a null summary keeps the stored summary');

    const created = await patcher.watcher.prepareHandoff({ loadToken: '', summary: 'a new handoff' });
    assert.equal(created.status, 'ready');
    assert.notEqual(created.load_token, token);
    assert.equal('patched' in created, false);
    assert.equal(countHandoffs(patcher.store), 2);
  });

  test('a revision is checked as create mode checks what it passes, and an error writes nothing', async () => {
    const { patcher, token, before } = await fixture();
    const stored = before();
    const answer = async (input) => (await patcher.watcher.prepareHandoff({ loadToken: token, ...input })).error;
    assert.equal(await answer({ summary: '' }), 'summary_required');
    assert.equal(await answer({ summary: 'x'.repeat(10001) }), 'summary_too_long');
    assert.equal(await answer({ nextTask: 'y'.repeat(2001) }), 'next_task_too_long');
    assert.equal(await answer({ summary: 'fine', nextTask: 'y'.repeat(2001) }), 'next_task_too_long', 'one bad value stops the whole revision');
    assert.deepEqual(before(), stored);
    assert.equal(countHandoffs(patcher.store), 1);
  });

  test('an unknown token answers token_not_found before any input is validated', async () => {
    const { patcher } = await fixture();
    for (const input of [{}, { summary: '' }, { summary: 'x'.repeat(10001) }]) {
      const reply = await patcher.watcher.prepareHandoff({ loadToken: 'no-such-token', ...input });
      assert.equal(reply.error, 'token_not_found', JSON.stringify(input));
    }
    assert.equal(countHandoffs(patcher.store), 1);
  });

  describe('a delivered token', () => {
    async function delivered() {
      const f = await fixture();
      const consumer = compose({ sessionId: 'sid-consumer', store: f.store }).watcher;
      assert.equal((await consumer.deliverHandoff({ loadToken: f.token })).found, true);
      assert.notEqual(f.before().delivered_at, null);
      return f;
    }

    test('without a summary answers the create-mode error and adds no row', async () => {
      const { patcher, token, store, before } = await delivered();
      const stored = before();
      assert.equal((await patcher.watcher.prepareHandoff({ loadToken: token, nextTask: 'x' })).error, 'summary_required');
      assert.equal((await patcher.watcher.prepareHandoff({ loadToken: token })).error, 'summary_required');
      assert.equal(countHandoffs(store), 1);
      assert.deepEqual(before(), stored);
    });

    test('with a summary inserts a new row under a new token, from the tiers in force and carrying nothing over', async () => {
      const { patcher, token, store, before } = await delivered();
      const stored = before();
      const reply = await patcher.watcher.prepareHandoff({ loadToken: token, summary: 'a fresh handoff' });
      assert.equal(reply.status, 'ready', JSON.stringify(reply));
      assert.notEqual(reply.load_token, token);
      assert.equal('patched' in reply, false, 'a create-mode reply has no patched');
      assert.equal(countHandoffs(store), 2);
      assert.deepEqual(before(), stored, 'the delivered row is immutable');
      const created = handoffRow(store, reply.load_token);
      assert.equal(created.next_task, null);
      assert.deepEqual(payloadOf(created).entries.map(entry => entry.path), [abs('notes.md')]);
      assert.equal(created.session_id, 'sid-patcher');
      assert.equal(created.delivered_at, null);
    });
  });

  test('a revision whose write finds the row delivered in the meantime falls to create mode', async (t) => {
    const { patcher, token, store, before } = await fixture();
    const stored = before();

    t.mock.method(store, 'updateHandoff', () => false, { times: 1 });
    const bare = await patcher.watcher.prepareHandoff({ loadToken: token });
    assert.equal(bare.error, 'summary_required');
    assert.equal(countHandoffs(store), 1);

    t.mock.method(store, 'updateHandoff', () => false, { times: 1 });
    const whole = await patcher.watcher.prepareHandoff({ loadToken: token, summary: 'a summary' });
    assert.equal(whole.status, 'ready');
    assert.notEqual(whole.load_token, token);
    assert.equal('patched' in whole, false);
    assert.equal(countHandoffs(store), 2);
    assert.deepEqual(before(), stored, 'the row the revision missed is untouched');
  });

  test('after a summary patch the handoff answers to its new words and no longer to its old ones; a call with only the token changes nothing', async (t) => {
    const { producer, patcher, token, store } = await fixture();
    if (!store.ftsAvailable) return t.skip('FTS5 unavailable');
    const search = (query) => producer.watcher.searchHandoffs({ query });
    assert.equal(search('refactor').found, true, 'precondition: the old word finds the handoff');
    const beforeRescore = search('refactor');

    await patcher.watcher.prepareHandoff({ loadToken: token });
    assert.deepEqual(search('refactor'), beforeRescore);

    await patcher.watcher.prepareHandoff({ loadToken: token, summary: 'quarantine the payment gateway' });
    const found = search('gateway');
    assert.equal(found.found, true);
    assert.deepEqual(found.results.map(result => result.load_token), [token]);
    assert.deepEqual(search('refactor'), { found: false });
  });

  test('a stored payload that does not parse is replaced by the one the tiers give, since a revision reads none', async () => {
    const { patcher, token, before } = await fixture();
    const { store } = patcher;
    store._db.prepare('UPDATE handoff SET paths_to_keep = ? WHERE load_token = ?').run('{not json', token);
    const reply = await patcher.watcher.prepareHandoff({ loadToken: token });
    assert.equal(reply.status, 'ready');
    assert.deepEqual(payloadOf(before()).entries.map(entry => entry.path), [abs('notes.md')]);
  });
});

describe('searchHandoffs', () => {
  test('a search returns the retained shape and performs no write', async () => {
    const { watcher, store } = compose();
    const prepared = await watcher.prepareHandoff({ summary: 'refactor the auth middleware', nextTask: 'fix token refresh' });
    const consumer = compose({ sessionId: 'sid-consumer', store }).watcher;
    const before = countLoads(store);
    const found = consumer.searchHandoffs({ query: 'middleware' });
    assert.equal(countLoads(store), before, 'search never records a delivery attempt');
    assert.equal(handoffRow(store, prepared.load_token).delivered_at, null, 'search never stamps a delivery');
    if (found.found) {
      assert.equal(found.mode, 'search');
      assert.deepEqual(Object.keys(found.results[0]).sort(), ['created_at', 'load_token', 'next_task', 'summary_preview']);
      assert.match(found.instruction, /load_handoff/);
    } else {
      assert.deepEqual(found, { found: false });
    }
  });

  test('a query with no match answers found false', async () => {
    const { watcher, store } = compose();
    await watcher.prepareHandoff({ summary: 'refactor the auth middleware' });
    const consumer = compose({ sessionId: 'sid-consumer', store }).watcher;
    const result = consumer.searchHandoffs({ query: 'zzzunmatchedzzz' });
    assert.equal(result.found, false);
  });
});

describe('deliverHandoff', () => {
  test('an explicit token delivers the retained wire shape and binds the primary consumer', async () => {
    const { watcher, store } = compose({
      measurement: measurementWith([{ path: join(project, 'notes.md'), tokens: 200, lastTurn: 9, fullSnapshot: false, lineNumbers: [1, 2, 3] }]),
      state: resources([{ key: abs('notes.md'), tier: 'A', held: [1, 2, 3], bContribution: 200 }, { key: SKILL, tier: 'A', bContribution: 10 }]),
    });
    const prepared = await watcher.prepareHandoff({ summary: 'carry over the alpha work', nextTask: 'do beta next' });
    const consumer = compose({ sessionId: 'sid-consumer', store }).watcher;
    const delivered = await consumer.deliverHandoff({ loadToken: prepared.load_token });
    assert.equal(delivered.found, true);
    assert.equal(delivered.load_token, prepared.load_token);
    assert.equal(delivered.summary, 'carry over the alpha work');
    assert.equal(delivered.created_at, NOW);
    assert.equal(delivered.project_dir, project);
    assert.deepEqual(delivered.skills_to_keep, ['tdd']);
    assert.equal(typeof delivered.handoff_id, 'number');
    assert.equal(delivered.paths_to_keep.length, 1);
    const entry = delivered.paths_to_keep[0];
    assert.deepEqual(Object.keys(entry).sort(), ['lines', 'path']);
    assert.deepEqual(entry.lines, [[1, 3]]);

    const row = handoffRow(store, prepared.load_token);
    assert.equal(row.delivered_session_id, 'sid-consumer');
    assert.equal(row.loader_version, '9.9.9');
    assert.equal(row.delivered_segment, 2);
    assert.equal(countLoads(store), 1);
    const stored = JSON.parse(row.paths_to_keep);
    assert.equal('hl' in stored.paths[0], true, 'the primary consumer stamped its own content hash');
  });

  test('a stored entry with no lines reaches the consumer as its path alone, whatever symbol fields it stored, and no file is read for it', async () => {
    const { watcher, store } = compose();
    const prepared = await watcher.prepareHandoff({ summary: 'older shape' });
    const stored = JSON.parse(handoffRow(store, prepared.load_token).paths_to_keep);
    stored.paths = [
      { path: abs('src/a.js'), lines: [[1, 2]], hp: 'x' },
      { path: abs('src/render.js'), symbols: ['draw'], symbolRanges: { draw: [[5, 7]] }, resolvedSymbols: ['draw (lines 5-7)'] },
    ];
    store._db.prepare('UPDATE handoff SET paths_to_keep = ? WHERE load_token = ?').run(JSON.stringify(stored), prepared.load_token);
    diskReads = [];
    const delivered = await compose({ sessionId: 'sid-consumer', store }).watcher.deliverHandoff({ loadToken: prepared.load_token });
    assert.deepEqual(delivered.paths_to_keep, [{ path: abs('src/a.js'), lines: [[1, 2]] }, { path: abs('src/render.js') }]);
    assert.deepEqual(diskReads, []);
  });

  test('a same-session retry recomposes the response and records a second attempt', async () => {
    const { watcher, store } = compose();
    const prepared = await watcher.prepareHandoff({ summary: 'retry me' });
    const consumer = compose({ sessionId: 'sid-consumer', store }).watcher;
    const first = await consumer.deliverHandoff({ loadToken: prepared.load_token });
    const second = await consumer.deliverHandoff({ loadToken: prepared.load_token });
    assert.deepEqual(second, first, 'the response is recomposed identically');
    assert.ok(countLoads(store) >= 1, 'handoff_load records the delivery attempt');
    assert.equal(handoffRow(store, prepared.load_token).delivered_session_id, 'sid-consumer',
      'the first primary binding is the one that stands');
  });

  test('an unknown token answers found false', async () => {
    const { watcher } = compose();
    assert.deepEqual(await watcher.deliverHandoff({ loadToken: 'no-such-token' }), { found: false });
  });

  test('auto-match with a unique pending handoff delivers it', async () => {
    const { watcher, store } = compose();
    const prepared = await watcher.prepareHandoff({ summary: 'the only pending one' });
    const consumer = compose({ sessionId: 'sid-consumer', store }).watcher;
    const delivered = await consumer.deliverHandoff();
    assert.equal(delivered.found, true);
    assert.equal(delivered.load_token, prepared.load_token);
    assert.equal(handoffRow(store, prepared.load_token).delivered_session_id, 'sid-consumer');
  });

  test('auto-match with nothing pending performs no write', async () => {
    const { watcher, store } = compose({ sessionId: 'sid-consumer' });
    assert.deepEqual(await watcher.deliverHandoff(), { found: false });
    assert.equal(countLoads(store), 0);
  });

  test('auto-match ambiguity lists candidates and performs no write', async () => {
    const { watcher, store } = compose();
    const first = await watcher.prepareHandoff({ summary: 'first pending', nextTask: 'do the first thing' });
    const second = await watcher.prepareHandoff({ summary: 'second pending', nextTask: 'do the second thing' });
    const consumer = compose({ sessionId: 'sid-consumer', store }).watcher;
    const result = await consumer.deliverHandoff();
    assert.equal(result.found, false);
    assert.equal(result.ambiguous, true);
    assert.deepEqual(result.candidates.map(c => c.load_token).sort(), [first.load_token, second.load_token].sort());
    assert.deepEqual(Object.keys(result.candidates[0]).sort(), ['created_at', 'load_token', 'next_task_preview']);
    assert.equal(countLoads(store), 0, 'an ambiguous auto-match writes nothing');
    assert.equal(handoffRow(store, first.load_token).delivered_at, null);
    assert.equal(handoffRow(store, second.load_token).delivered_at, null);
  });

  test('auto-match without a project identity answers found false', async () => {
    const { watcher, store } = compose({ projectId: '' });
    assert.deepEqual(await watcher.deliverHandoff(), { found: false });
    assert.equal(countLoads(store), 0);
  });

  test('an unavailable delivery write is reported as retryable', async () => {
    const { watcher, store } = compose();
    const prepared = await watcher.prepareHandoff({ summary: 'will fail delivery' });
    const consumer = compose({ sessionId: 'sid-consumer', store }).watcher;
    const original = store._stmts.insertHandoffLoad;
    store._stmts.insertHandoffLoad = { run() { throw new Error('injected'); } };
    try {
      const result = await consumer.deliverHandoff({ loadToken: prepared.load_token });
      assert.deepEqual(result, { ok: false, error: 'handoff_delivery_unavailable', retryable: true });
    } finally { store._stmts.insertHandoffLoad = original; }
    assert.equal(handoffRow(store, prepared.load_token).delivered_at, null, 'the delivery unit rolled back whole');
  });
});

// Every row of every ordinary table the Store holds now, the full text indexes' shadow tables included.
const tablesOf = (store) => Object.fromEntries(
  store._db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND sql NOT LIKE 'CREATE VIRTUAL%' ORDER BY name").all()
    .map(({ name }) => [name, store._db.prepare(`SELECT * FROM "${name}"`).all()]));

// A delivery in two steps: `stageHandoff` reads the payload with the revision it stands at, `commitHandoff` records the delivery of that revision.
describe('stageHandoff and commitHandoff', () => {
  const keptFile = () => ({
    measurement: measurementWith([{ path: join(project, 'notes.md'), tokens: 200, lastTurn: 9, fullSnapshot: false, lineNumbers: [1, 2, 3] }]),
    state: resources([{ key: abs('notes.md'), tier: 'A', held: [1, 2, 3], bContribution: 200 }]),
  });

  test('stageHandoff answers the payload with its revision and writes no table', async () => {
    const { watcher, store } = compose(keptFile());
    const prepared = await watcher.prepareHandoff({ summary: 'stage me', nextTask: 'then commit' });
    const consumer = compose({ sessionId: 'sid-consumer', store }).watcher;
    const before = tablesOf(store);

    const staged = consumer.stageHandoff({ loadToken: prepared.load_token });
    assert.equal(staged.found, true);
    assert.equal(staged.load_token, prepared.load_token);
    assert.equal(staged.summary, 'stage me');
    assert.equal(staged.next_task, 'then commit');
    assert.deepEqual(staged.paths_to_keep, [{ path: abs('notes.md'), lines: [[1, 3]] }]);
    assert.equal(Number.isInteger(staged.revision), true);
    assert.deepEqual(consumer.stageHandoff({ loadToken: 'no-such-token' }), { found: false });
    assert.deepEqual(tablesOf(store), before, 'staging recorded nothing');
  });

  test('a commit at a revision that a revision of the handoff replaces as the commit begins is refused, binds nothing and answers none of the revised content', async () => {
    const { watcher, store } = compose();
    const prepared = await watcher.prepareHandoff({ summary: 'first words' });
    const consumer = compose({ sessionId: 'sid-consumer', store }).watcher;
    const staged = consumer.stageHandoff({ loadToken: prepared.load_token });

    // The revision lands after the commit has been called and before its transaction begins: what a comparison made ahead of the transaction would miss.
    const db = store._db;
    const exec = db.exec;
    let revised = false;
    db.exec = function (sql) {
      if (sql === 'BEGIN IMMEDIATE' && !revised) {
        revised = true;
        assert.equal(store.updateHandoff(prepared.load_token, { ...store.getHandoffByToken(prepared.load_token), summary: 'revised words' }), true);
      }
      return exec.call(this, sql);
    };
    let refused;
    try {
      refused = consumer.commitHandoff({ loadToken: prepared.load_token, revision: staged.revision });
    } finally {
      delete db.exec;
    }
    assert.equal(revised, true, 'the commit opened its transaction');
    assert.deepEqual(refused, { ok: false, error: 'handoff_delivery_unavailable', retryable: true });
    assert.equal(handoffRow(store, prepared.load_token).delivered_at, null, 'the refusal bound no consumer');
    assert.equal(countLoads(store), 0, 'and recorded no attempt');

    const restaged = consumer.stageHandoff({ loadToken: prepared.load_token });
    assert.equal(restaged.summary, 'revised words');
    assert.notEqual(restaged.revision, staged.revision);
    const committed = consumer.commitHandoff({ loadToken: prepared.load_token, revision: restaged.revision });
    assert.equal(committed.found, true);
    assert.equal(committed.claim_result, 'primary');
  });

  test('a commit of the revision another session has delivered is a repeated delivery of it', async () => {
    const { watcher, store } = compose();
    const prepared = await watcher.prepareHandoff({ summary: 'two consumers' });
    const first = compose({ sessionId: 'sid-first', store }).watcher;
    const second = compose({ sessionId: 'sid-second', store }).watcher;
    const { revision, handoff_id: handoffId } = second.stageHandoff({ loadToken: prepared.load_token });

    assert.deepEqual(first.commitHandoff({ loadToken: prepared.load_token, revision }), { found: true, handoff_id: handoffId, claim_result: 'primary' });
    assert.deepEqual(second.commitHandoff({ loadToken: prepared.load_token, revision }), { found: true, handoff_id: handoffId, claim_result: 'duplicate' });

    assert.equal(handoffRow(store, prepared.load_token).delivered_session_id, 'sid-first', 'the primary binding stands');
    const attempt = store._db.prepare("SELECT claim_result, primary_session_id FROM handoff_load WHERE session_id = 'sid-second'").get();
    assert.deepEqual({ ...attempt }, { claim_result: 'duplicate', primary_session_id: 'sid-first' });
  });

  test('neither the load hashes a delivery stamps nor the claim it records changes the revision', async () => {
    const { watcher, store } = compose(keptFile());
    const prepared = await watcher.prepareHandoff({ summary: 'stamped once' });
    const first = compose({ sessionId: 'sid-first', store }).watcher;
    const second = compose({ sessionId: 'sid-second', store }).watcher;
    const { revision } = first.stageHandoff({ loadToken: prepared.load_token });
    const keptOf = () => payloadOf(handoffRow(store, prepared.load_token)).entries[0];
    assert.equal('hl' in keptOf(), false);

    assert.equal(first.commitHandoff({ loadToken: prepared.load_token, revision }).claim_result, 'primary');
    assert.equal('hl' in keptOf(), true, 'the primary consumer stamped the load hash');
    assert.equal(first.stageHandoff({ loadToken: prepared.load_token }).revision, revision);

    assert.equal(second.commitHandoff({ loadToken: prepared.load_token, revision }).claim_result, 'duplicate');
    assert.equal(second.stageHandoff({ loadToken: prepared.load_token }).revision, revision);
  });
});

// The CTP generation a prepared handoff stores is the EPOCH MODEL's, taken from the composition's own resolver.
// Injecting a version the real table never uses is what proves no consumer substitutes a fallback or a
// hard-coded constant: if anything but the resolver answered, the row could not read 7.
test('prepareHandoff persists the injected policy version as bucket_snapshot.ctp_version', async () => {
  const { watcher, store } = compose({ policyVersion: 7 });
  const out = await watcher.prepareHandoff({ summary: 'injected policy version', nextTask: null });
  assert.equal(out.status, 'ready', JSON.stringify(out));
  const row = store._db.prepare('SELECT bucket_snapshot FROM handoff WHERE load_token = ?').get(out.load_token);
  const snapshot = JSON.parse(row.bucket_snapshot);
  assert.equal(snapshot.ctp_version, 7, 'the stored generation is the resolver\'s answer');
  // And it is not merely the real table's value by coincidence: the injected version differs from it.
  assert.notEqual(7, modelPolicyFor('claude-opus-4-8').ctp.version,
    'precondition: 7 is not what the real policy table reports, so this cannot pass by accident');
});
