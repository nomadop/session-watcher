// The Surface Projection (`lib/surface-projection.js`) through `stage` and `current`: the pairing of calls, the
// attribution each completion fixes, the records a frame offers the store, the view a frame leaves and the proof of
// the lines a read showed. Observations come from the DSH and Claude Code reducers through the attribution fixtures,
// with the ordinals each test sets; the interpreter is the real one over an in-memory working tree. The old reader of
// what a read left held, the scratch a test hands the interpreter call by call (`oldScratchOf`), is the oracle the shown
// proof is compared with.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';

import { createSurfaceProjection, UNKNOWN_VIEW } from '../lib/surface-projection.js';
import { isLineHeld } from '../lib/held-read.js';
import { fingerprintOf, normalizeLine } from '../lib/line-align.js';
import { readRecord } from '../lib/tool-evidence.js';
import { claudeCodeToolEvidenceProfile } from '../lib/harness/claude-code/tool-evidence-profile.js';
import { reduceDshSnapshot } from '../lib/harness/dsh/transcript-observation.js';
import {
  CWD, MODEL, OTHER_MODEL, ccObservations, ccRig, dshCallLog, dshObservations, dshRig, editableTree, readResultText, watchedTree,
} from './helpers/attribution-fixtures.js';
import {
  assistantMessage, compactCheckpoint, prunedResult, sessionLog, stepEnd, stepStart, toolResult, turnEnd, turnStart, userMessage,
} from './helpers/dsh-events.js';

const A = '/repo/src/a.js';
const B = '/repo/src/b.js';
const LINES_A = ['export const alpha = 1;', 'export const beta = 2;', 'export const gamma = 3;', 'export const delta = 4;', 'export const epsilon = 5;'];
const LINES_B = ['const one = "first";', 'const two = "second";', 'const three = "third";'];
const textOf = lines => `${lines.join('\n')}\n`;
const FILES = { [A]: textOf(LINES_A), [B]: textOf(LINES_B) };
const shown = (lines, from = 1) => lines.map((text, index) => ({ number: from + index, text }));
const fp = text => fingerprintOf(normalizeLine(text));
const numbers = (from, to) => Array.from({ length: to - from + 1 }, (_, index) => from + index);

const READ_A = { name: 'read', args: { file_path: 'src/a.js' }, text: readResultText(A, LINES_A), callId: 'a' };
const CAT_B = { name: 'bash', args: { command: 'cat src/b.js' }, text: textOf(LINES_B), callId: 'b' };
const SKILL_TDD = { name: 'skill', args: { name: 'tdd' }, text: 'TDD body', callId: 's' };

// ── Observations and frames ──────────────────────────────────────────────────

const at = (observation, sourceOrdinal) => ({ ...observation, sourceOrdinal });

/** The use and the result of a DSH call at the ordinals given. */
function callOf(spec, useAt, resultAt) {
  const { use, result } = dshObservations(spec);
  return { use: at(use, useAt), result: at(result, resultAt) };
}

const usageAt = (sourceOrdinal, messageId = `usage-${sourceOrdinal}`) => ({
  type: 'usage', messageId, model: MODEL, usage: { input: 3, output: 4, cacheRead: 0, cacheWrite: 100 },
  sourceOrdinal, sourceEntryId: String(sourceOrdinal), timestamp: 1, provenance: 'assistant',
});

const boundaryAt = sourceOrdinal => ({
  type: 'epoch-boundary', sourceOrdinal, sourceEntryId: String(sourceOrdinal), timestamp: 1, provenance: 'harness',
});

const frameOf = (batches, { transition = 'append', captureMode = 'live' } = {}) => ({ transition, captureMode, batches });

/** The Attribution Records a test keeps and recalls as the Store does: by their JSON, the first write of a call staying. */
function recordStore() {
  const kept = new Map();
  return {
    kept,
    recall: toolUseId => kept.get(toolUseId) ?? null,
    keep(plan) {
      for (const { toolUseId, record } of plan.records) if (!kept.has(toolUseId)) kept.set(toolUseId, JSON.parse(JSON.stringify(record)));
    },
  };
}

/** An `editableTree` that logs what is asked of it, as `[method, first argument]` in order. */
function loggedTree(files) {
  const inner = editableTree(files);
  const asked = [];
  const logged = method => (...args) => {
    asked.push([method, args[0]]);
    return inner.workingTree[method](...args);
  };
  return { workingTree: { resolve: logged('resolve'), stat: logged('stat'), readText: logged('readText') }, asked };
}

/** A projection over the real interpreter and a working tree, for either harness. */
function sessionOf({ files = FILES, workingTree, kind = 'dsh', recall, scope = 'session-watcher', sessionCwd = CWD } = {}) {
  const rig = kind === 'cc' ? ccRig({ files, workingTree }) : dshRig({ files, workingTree });
  const projection = createSurfaceProjection({
    scope,
    interpreter: rig.interpreter,
    skillPayload: kind === 'cc' ? claudeCodeToolEvidenceProfile.skillPayloadCounts : null,
    sessionCwd,
    recall,
  });
  return { rig, projection };
}

/** One frame staged and committed. */
function feed(projection, batches, options) {
  const plan = projection.stage(frameOf(batches, options));
  plan.commit();
  return plan;
}

/** What a view answers, as a value a test can compare. */
function snapshotOf(view, ordinals = []) {
  return {
    known: view.known,
    paths: [...view.heldPaths()],
    skills: [...view.heldSkills()],
    held: [...view.heldPaths().keys()].map(key => [key, view.heldOf(key)]),
    resources: [...view.resourcesOf(ordinals)].sort(),
    shown: view.shownOf(A, shown(LINES_A)),
  };
}

// A record that holds no line of its file: the keys it names are vacated, so the resource stays held with none.
const vacating = (resourceKey, keys) => ({
  v: 1,
  effects: [{ access: 'read', impacts: [{ resourceKey, kind: 'merge-fragments', entries: keys.map(key => ({ key, chars: 0, cjk: 0 })) }] }],
  residual: null,
});

// ── Pairing ──────────────────────────────────────────────────────────────────

describe('pairing within an epoch', () => {
  test('a use then its result is one completion, at the ordinal of the result and after the result\'s position', () => {
    const { projection } = sessionOf();
    const read = callOf(READ_A, 1, 2);
    const plan = feed(projection, [[read.use], [read.result]]);
    assert.deepEqual(plan.facts.map(fact => [fact.kind, fact.at, fact.toolUseId]), [['completion', 2, read.use.toolUseId]]);
    assert.deepEqual(plan.lead, []);
    assert.deepEqual(plan.after(0, 0), []);
    assert.deepEqual(plan.after(1, 0), plan.facts);
    assert.deepEqual(plan.after(7, 7), []);
  });

  test('a result before its use is held, and the use that comes later releases the completion at the use\'s ordinal while the resource stays at the result\'s', () => {
    const { projection } = sessionOf();
    const read = callOf(READ_A, 6, 5);
    const early = feed(projection, [[read.result]]);
    assert.deepEqual(early.facts, []);
    assert.deepEqual(snapshotOf(projection.current()).paths, [], 'a held result holds nothing yet');
    const plan = feed(projection, [[read.use]]);
    assert.deepEqual(plan.facts.map(fact => [fact.at, fact.toolUseId]), [[6, read.use.toolUseId]]);
    assert.deepEqual([...projection.current().heldPaths()], [[A, numbers(1, 5)]]);
    assert.deepEqual([...projection.current().resourcesOf([5])], [A], 'the resource belongs to the result\'s ordinal');
    assert.equal(projection.current().resourcesOf([6]).size, 0, 'the use that releases it carries none');
  });

  test('a result and its use in one frame, the result first, complete once at the use\'s position', () => {
    const { projection } = sessionOf();
    const read = callOf(READ_A, 6, 5);
    const plan = feed(projection, [[read.result, read.use]]);
    assert.deepEqual(plan.after(0, 0), []);
    assert.equal(plan.after(0, 1).length, 1);
    assert.equal(plan.issued(0, 1), true, 'the use releases the result and is the call\'s issue');
  });

  test('a duplicate result, and a duplicate use of a completed call, produce no second fact', () => {
    const { projection } = sessionOf();
    const read = callOf(READ_A, 1, 2);
    const again = { ...callOf({ ...READ_A, text: readResultText(A, LINES_A.slice(0, 1)) }, 3, 4) };
    const plan = feed(projection, [[read.use, read.result, at(read.result, 3), at(read.use, 4), at(read.result, 5), again.result]]);
    assert.deepEqual(plan.facts.map(fact => fact.at), [2]);
    assert.deepEqual([...projection.current().heldPaths()], [[A, numbers(1, 5)]], 'the first completion alone attributed');
    assert.equal(plan.issued(0, 0), true);
    assert.equal(plan.issued(0, 3), false, 'a use of a call that completed issues nothing');
  });

  test('a duplicate use while the result is awaited is an issue again and the call completes once', () => {
    const { projection } = sessionOf();
    const read = callOf(READ_A, 1, 3);
    const plan = feed(projection, [[read.use, at(read.use, 2), read.result]]);
    assert.deepEqual([plan.issued(0, 0), plan.issued(0, 1), plan.issued(0, 2)], [true, true, false]);
    assert.deepEqual(plan.facts.map(fact => fact.at), [3]);
  });

  test('a result no use answers charges nothing, though the same epoch goes on', () => {
    const { projection } = sessionOf({ recall: () => null });
    const orphan = callOf(READ_A, 1, 2);
    const other = callOf(CAT_B, 3, 4);
    const plan = feed(projection, [[orphan.result, other.use, other.result]]);
    assert.deepEqual(plan.facts.map(fact => fact.toolUseId), [other.use.toolUseId]);
    assert.deepEqual([...projection.current().heldPaths().keys()], [B]);
    assert.deepEqual(plan.records.map(kept => kept.toolUseId), [other.use.toolUseId]);
  });

  test('a position that is no tool use is never an issue, and nor is one that is no observation', () => {
    const { projection } = sessionOf();
    const read = callOf(READ_A, 1, 2);
    const plan = feed(projection, [[read.use, read.result, usageAt(3)]]);
    assert.deepEqual([plan.issued(0, 1), plan.issued(0, 2), plan.issued(4, 0)], [false, false, false]);
  });

  test('a skill whose payload is awaited issues no second time', () => {
    const { projection } = sessionOf({ kind: 'cc' });
    const skill = ccObservations({ name: 'Skill', input: { skill: 'tdd' }, content: 'Launching skill: tdd', payload: 'body' });
    const plan = feed(projection, [[at(skill.use, 1), at(skill.result, 2), at(skill.use, 3), at(skill.payload, 4), at(skill.use, 5)]]);
    assert.deepEqual([0, 2, 4].map(index => plan.issued(0, index)), [true, false, false]);
    assert.deepEqual(plan.facts.map(fact => [fact.kind, fact.at]), [['completion', 2], ['skill-payload', 4]]);
  });
});

describe('an epoch boundary', () => {
  test('clears the pairing: a use pending before it has its result only held after it', () => {
    const { projection } = sessionOf();
    const read = callOf(READ_A, 1, 4);
    feed(projection, [[read.use], [boundaryAt(3)]]);
    const plan = feed(projection, [[read.result]]);
    assert.deepEqual(plan.facts, []);
    assert.deepEqual(snapshotOf(projection.current()).paths, []);
    // Its use arriving again in this epoch releases it.
    const released = feed(projection, [[at(read.use, 5)]]);
    assert.deepEqual(released.facts.map(fact => fact.at), [5]);
  });

  test('clears what the epoch held: the lines, the skills, the touched resources and the proof of what was shown', () => {
    const { projection } = sessionOf();
    const read = callOf(READ_A, 1, 2);
    const skill = callOf(SKILL_TDD, 3, 4);
    feed(projection, [[read.use, read.result, skill.use, skill.result]]);
    const view = projection.current();
    assert.deepEqual(snapshotOf(view, [2, 4]).resources, ['skill:tdd', A].sort());
    assert.deepEqual(view.shownOf(A, shown(LINES_A)), [true, true, true, true, true]);
    feed(projection, [[boundaryAt(5)]]);
    assert.deepEqual(snapshotOf(projection.current(), [2, 4]), {
      known: true, paths: [], skills: [], held: [], resources: [], shown: [false, false, false, false, false],
    });
    assert.deepEqual(snapshotOf(view, [2, 4]).paths, [[A, numbers(1, 5)]], 'the view before is as it was');
  });
});

// ── Attribution Records ──────────────────────────────────────────────────────

describe('the record of a call', () => {
  // A live run of two calls, whose records the store keeps.
  function liveRun() {
    const store = recordStore();
    const { projection } = sessionOf({ recall: store.recall });
    const read = callOf(READ_A, 1, 2);
    const cat = callOf(CAT_B, 3, 4);
    const plan = feed(projection, [[read.use, read.result], [cat.use, cat.result]]);
    store.keep(plan);
    return { store, plan, read, cat };
  }

  test('a record the store holds is replayed, and nothing of the working tree is read for it', () => {
    const { store, plan, read, cat } = liveRun();
    const tree = watchedTree(FILES);
    const { projection } = sessionOf({ workingTree: tree.workingTree, recall: store.recall });
    const replay = feed(projection, [[read.use, read.result], [cat.use, cat.result]], { transition: 'replace', captureMode: 'replay' });
    assert.deepEqual(replay.facts.map(fact => fact.record), plan.facts.map(fact => fact.record));
    assert.deepEqual(tree.calls, { resolve: 0, stat: 0, readText: 0 });
    assert.deepEqual(replay.records, []);
  });

  test('a call with no record, and one whose record this version cannot read, is matched again against the tree', () => {
    const { plan, read } = liveRun();
    const [good] = plan.facts;
    for (const recalled of [null, undefined, { v: 99, effects: [], residual: null }, { v: 1, effects: [{ access: 'nope' }], residual: null }]) {
      const tree = watchedTree(FILES);
      const { projection } = sessionOf({ workingTree: tree.workingTree, recall: () => recalled });
      const replay = feed(projection, [[read.use, read.result]], { transition: 'replace', captureMode: 'replay' });
      assert.ok(tree.calls.resolve > 0, `${JSON.stringify(recalled)}: the tree is asked`);
      assert.deepEqual(replay.facts[0].record, good.record, JSON.stringify(recalled));
    }
  });

  test('a record that cannot be read costs only its own call: the call after it replays its record, the tree no longer holding its file', () => {
    const { store, read, cat } = liveRun();
    const broken = new Map(store.kept);
    broken.set(read.use.toolUseId, { v: 1, effects: 'not a list', residual: null });
    // The file of the second call is gone: only its record can say what it attributed.
    const tree = loggedTree({ [A]: FILES[A] });
    const { projection } = sessionOf({ workingTree: tree.workingTree, recall: id => broken.get(id) ?? null });
    const plan = feed(projection, [[read.use, read.result], [cat.use, cat.result]], { transition: 'replace', captureMode: 'replay' });
    const [readFact, catFact] = plan.facts;
    assert.deepEqual(readFact.record, readRecord(store.kept.get(read.use.toolUseId)), 'the call with the bad record is matched again');
    assert.ok(tree.asked.some(([, asked]) => String(asked).includes('a.js')), 'the tree is asked for it');
    assert.deepEqual(catFact.record, readRecord(store.kept.get(cat.use.toolUseId)), 'the call after it replays its own');
    assert.deepEqual(tree.asked.filter(([, asked]) => String(asked).includes('b.js')), [], 'nothing of the good call is asked of the tree');
    assert.deepEqual([...projection.current().heldPaths()], [[A, numbers(1, 5)], [B, numbers(1, 3)]]);
  });

  test('a recall that throws is a miss and one diagnostic for that call, in the wording and scope the frames always had', () => {
    const { read, cat } = liveRun();
    const failing = new Set([read.use.toolUseId]);
    const store = recordStore();
    const { projection } = sessionOf({
      recall: (toolUseId) => {
        if (failing.has(toolUseId)) throw new Error('database is locked');
        return store.recall(toolUseId);
      },
    });
    const plan = feed(projection, [[read.use, read.result], [cat.use, cat.result]], { transition: 'replace', captureMode: 'replay' });
    assert.deepEqual(plan.diagnostics, [{
      scope: 'session-watcher',
      code: 'attribution_recall_failed',
      message: `attribution record for tool use ${read.use.toolUseId} could not be recalled: database is locked`,
    }]);
    assert.equal(plan.facts.length, 2, 'both calls complete');
    assert.equal(plan.facts[0].record.effects[0].impacts[0].resourceKey, A, 'the call whose recall threw was matched again');
    assert.equal(plan.facts[0].record.effects.length, 1);
  });

  test('the scope of the diagnostic is the one the projection was given', () => {
    const { read } = liveRun();
    const { projection } = sessionOf({ scope: 'elsewhere', recall: () => { throw new Error('gone'); } });
    const plan = feed(projection, [[read.use, read.result]]);
    assert.deepEqual(plan.diagnostics.map(({ scope, code }) => [scope, code]), [['elsewhere', 'attribution_recall_failed']]);
  });

  test('a recall that throws what is no Error is a miss and a diagnostic too, saying what was thrown', () => {
    const { read } = liveRun();
    for (const [thrown, text] of [['locked', 'locked'], [null, 'null'], [undefined, 'undefined']]) {
      const { projection } = sessionOf({ recall: () => { throw thrown; } });
      const plan = feed(projection, [[read.use, read.result]]);
      assert.equal(plan.facts.length, 1, text);
      assert.deepEqual(plan.diagnostics.map(({ code, message }) => [code, message]), [[
        'attribution_recall_failed', `attribution record for tool use ${read.use.toolUseId} could not be recalled: ${text}`,
      ]], text);
    }
  });
});

describe('which completions are offered to the store', () => {
  const read = callOf(READ_A, 1, 2);
  const cat = callOf(CAT_B, 3, 4);
  const offered = plan => plan.records.map(kept => kept.toolUseId);

  test('in a live append, the completions above the cursor, each with the record of its fact', () => {
    const { projection } = sessionOf({ recall: () => null });
    const plan = feed(projection, [[read.use, read.result, cat.use, cat.result]]);
    assert.deepEqual(offered(plan), [read.use.toolUseId, cat.use.toolUseId]);
    plan.records.forEach((kept, index) => assert.equal(kept.record, plan.facts[index].record));
    assert.equal(plan.records[0].record.v, 1);
  });

  test('a completion at or under the cursor is not offered, though the frame is live', () => {
    const { projection } = sessionOf({ recall: () => null });
    feed(projection, [[read.use, read.result]]);
    assert.deepEqual(offered(feed(projection, [[read.use, read.result]])), []);
    assert.deepEqual(offered(feed(projection, [[cat.use, cat.result]])), [cat.use.toolUseId]);
  });

  test('a replace, a rotate, a replay append and an append that names no capture mode offer nothing', () => {
    for (const frame of [
      { transition: 'replace', captureMode: 'live' },
      { transition: 'rotate', captureMode: 'live' },
      { transition: 'append', captureMode: 'replay' },
      { transition: 'append' },
    ]) {
      const { projection } = sessionOf({ recall: () => null });
      const plan = projection.stage({ ...frame, batches: [[read.use, read.result]] });
      assert.equal(plan.facts.length, 1, JSON.stringify(frame));
      assert.deepEqual(plan.records, [], JSON.stringify(frame));
    }
  });

  test('a rewind offers the completions above the cursor and none at or under it, whatever replay label it wears', () => {
    const { projection } = sessionOf({ recall: () => null });
    feed(projection, [[read.use, read.result]]);
    const plan = feed(projection, [[read.use], [read.result], [cat.use], [cat.result]], { transition: 'rewind', captureMode: 'replay' });
    assert.deepEqual(plan.facts.map(fact => fact.at), [2, 4]);
    assert.deepEqual(offered(plan), [cat.use.toolUseId]);
  });

  test('a result that first arrives in a rewind frame is offered though the frame is labelled replay', () => {
    const { projection } = sessionOf({ recall: () => null });
    const plan = feed(projection, [[read.use, read.result]], { transition: 'rewind', captureMode: 'replay' });
    assert.deepEqual(offered(plan), [read.use.toolUseId]);
  });

  test('a log with no session keeps no record, and recalls none', () => {
    const { projection } = sessionOf();
    const plan = feed(projection, [[read.use, read.result]]);
    assert.equal(plan.facts.length, 1);
    assert.deepEqual(plan.records, []);
    assert.deepEqual(plan.diagnostics, []);
  });

  test('a skill and a call whose record was replayed have none to offer', () => {
    const store = recordStore();
    const first = sessionOf({ recall: store.recall });
    store.keep(feed(first.projection, [[read.use, read.result]]));
    const skill = callOf(SKILL_TDD, 5, 6);
    const { projection } = sessionOf({ recall: store.recall });
    const plan = feed(projection, [[read.use, read.result, skill.use, skill.result]]);
    assert.deepEqual(plan.facts.map(fact => fact.kind), ['completion', 'completion']);
    assert.deepEqual(plan.records, [], 'the first call replayed and the second is no file');
  });
});

// ── Staging and committing ───────────────────────────────────────────────────

describe('stage and commit', () => {
  const read = callOf(READ_A, 1, 2);
  const cat = callOf(CAT_B, 3, 4);

  test('stage publishes nothing, and a second stage is over the committed state, not the first', () => {
    const { projection } = sessionOf({ recall: () => null });
    const before = projection.current();
    // Two candidates for the same ordinals: different calls, each a first completion there.
    const rival = callOf(CAT_B, 1, 2);
    const first = projection.stage(frameOf([[read.use, read.result]]));
    assert.equal(projection.current(), before);
    assert.deepEqual([...first.view.heldPaths().keys()], [A]);
    const second = projection.stage(frameOf([[rival.use, rival.result]]));
    assert.equal(projection.current(), before);
    assert.deepEqual([...second.view.heldPaths().keys()], [B], 'the second does not carry the first\'s lines');
    assert.deepEqual([...before.heldPaths()], []);
    assert.deepEqual([first, second].map(plan => plan.records.length), [1, 1], 'staging the first moved no cursor for the second');
  });

  test('commit replaces the view and moves the cursor, which only then filters the completions of a frame taken again', () => {
    const { projection } = sessionOf({ recall: () => null });
    const again = { transition: 'rewind', captureMode: 'replay' };
    const rival = callOf(CAT_B, 1, 2);
    const plan = projection.stage(frameOf([[read.use, read.result]]));
    assert.equal(plan.records.length, 1);
    // A rewind starts the pairing over, so the same ordinals complete again: the cursor alone says whether they are new.
    assert.equal(projection.stage(frameOf([[rival.use, rival.result]], again)).records.length, 1, 'not committed, so no cursor');
    plan.commit();
    assert.equal(projection.current(), plan.view);
    assert.deepEqual([...projection.current().heldPaths().keys()], [A]);
    assert.deepEqual(projection.stage(frameOf([[rival.use, rival.result]], again)).records, [], 'the cursor moved past those ordinals');
    assert.equal(projection.stage(frameOf([[cat.use, cat.result]], again)).records.length, 1, 'and not past the calls above them');
    assert.throws(() => plan.commit(), /invariant/);
  });

  test('the first view is the empty known one', () => {
    const { projection } = sessionOf();
    const view = projection.current();
    assert.equal(view.known, true);
    assert.deepEqual(snapshotOf(view, [1]), {
      known: true, paths: [], skills: [], held: [], resources: [], shown: [false, false, false, false, false],
    });
    assert.equal(view.heldOf(A), null);
    assert.ok(Object.isFrozen(view));
  });

  test('a frame that is no object is refused before anything is staged', () => {
    const { projection } = sessionOf();
    assert.throws(() => projection.stage(null), /invariant/);
  });

  test('the factory refuses an interpreter without the core and a recall that is no function', () => {
    assert.throws(() => createSurfaceProjection({ scope: 's', interpreter: {}, skillPayload: null, sessionCwd: null }), /invariant/);
    const { rig } = sessionOf();
    assert.throws(() => createSurfaceProjection({ scope: 's', interpreter: rig.interpreter, skillPayload: null, sessionCwd: null, recall: 7 }), /invariant/);
    assert.throws(() => createSurfaceProjection({ scope: 's', interpreter: rig.interpreter, skillPayload: {}, sessionCwd: null }), /invariant/);
  });
});

describe('the view of a surface that cannot be read', () => {
  test('is not known, answers null to every question and cannot be changed', () => {
    assert.equal(UNKNOWN_VIEW.known, false);
    assert.equal(UNKNOWN_VIEW.heldPaths(), null);
    assert.equal(UNKNOWN_VIEW.heldSkills(), null);
    assert.equal(UNKNOWN_VIEW.heldOf(A), null);
    assert.equal(UNKNOWN_VIEW.shownOf(A, shown(LINES_A)), null);
    assert.equal(UNKNOWN_VIEW.resourcesOf([1, 2]), null);
    assert.ok(Object.isFrozen(UNKNOWN_VIEW));
    assert.throws(() => { UNKNOWN_VIEW.known = true; }, TypeError);
  });
});

describe('the history slice', () => {
  // Calls in log order, one batch each, and the record store a live run keeps.
  const calls = [
    [callOf(READ_A, 1, 2), usageAt(3)],
    [callOf(CAT_B, 4, 5), usageAt(6)],
    [callOf(SKILL_TDD, 7, 8), usageAt(9)],
    [callOf({ ...READ_A, callId: 'a2', args: { file_path: 'src/a.js', offset: 2, limit: 2 }, text: readResultText(A, LINES_A, { from: 2, to: 3 }) }, 10, 11), usageAt(12)],
  ];
  const batches = calls.map(([{ use, result }, usage]) => [use, result, usage]);
  const ORDINALS = numbers(1, 12);

  test('an instance staged over a prefix answers what the frames fed one at a time answered at that prefix, with records', () => {
    const store = recordStore();
    const { projection: live } = sessionOf({ recall: store.recall });
    const liveViews = batches.map((batch) => {
      store.keep(feed(live, [batch]));
      return snapshotOf(live.current(), ORDINALS);
    });
    assert.deepEqual(liveViews.at(-1).skills, [['tdd', 'TDD body']]);
    for (let length = 1; length <= batches.length; length += 1) {
      const tree = watchedTree(FILES);
      const { projection } = sessionOf({ workingTree: tree.workingTree, recall: store.recall });
      const plan = feed(projection, batches.slice(0, length), { transition: 'replace', captureMode: 'replay' });
      assert.deepEqual(snapshotOf(projection.current(), ORDINALS), liveViews[length - 1], `prefix of ${length}`);
      assert.deepEqual(tree.calls, { resolve: 0, stat: 0, readText: 0 }, `prefix of ${length}: records replay without the tree`);
      assert.deepEqual(plan.records, [], `prefix of ${length}`);
    }
  });
});

// ── Views ────────────────────────────────────────────────────────────────────

describe('what a view holds', () => {
  test('heldPaths answers the lines of each file held, an empty list for a file held with none, and has no file not held', () => {
    const { projection } = sessionOf({ recall: id => (id === 'gone' ? vacating(B, [1, 2]) : null) });
    const read = callOf(READ_A, 1, 2);
    const emptied = callOf({ ...CAT_B, callId: 'gone' }, 3, 4);
    emptied.use.toolUseId = 'gone';
    emptied.result.toolUseId = 'gone';
    feed(projection, [[read.use, read.result, emptied.use, emptied.result]]);
    const view = projection.current();
    assert.deepEqual([...view.heldPaths()], [[A, numbers(1, 5)], [B, []]]);
    assert.equal(view.heldPaths().has('/repo/src/other.js'), false);
    assert.deepEqual(view.heldOf(B), { lines: [] });
    assert.equal(view.heldOf('/repo/src/other.js'), null);
    assert.deepEqual(view.shownOf(B, shown(LINES_B)), [false, false, false]);
  });

  test('heldOf gives each line its key and fingerprint, and marks the entries a relocation placed', () => {
    const tree = editableTree(FILES);
    const { projection } = sessionOf({ workingTree: tree.workingTree });
    const read = callOf(READ_A, 1, 2);
    feed(projection, [[read.use, read.result]]);
    assert.deepEqual(projection.current().heldOf(A), {
      lines: LINES_A.map((text, index) => ({ key: index + 1, fp: fp(text), moved: false })),
    });
    // A line is put above the file and the first line alone is read: the five lines move down, and the call shows its own.
    const ABOVE = 'export const zero = 0;';
    const inserted = [ABOVE, ...LINES_A];
    tree.set({ ...FILES, [A]: textOf(inserted) });
    const top = callOf({ ...READ_A, callId: 'a2', args: { file_path: 'src/a.js', offset: 1, limit: 1 }, text: readResultText(A, inserted, { from: 1, to: 1 }) }, 3, 4);
    feed(projection, [[top.use, top.result]]);
    assert.deepEqual(projection.current().heldOf(A), {
      lines: inserted.map((text, index) => ({ key: index + 1, fp: fp(text), moved: index > 0 })),
    });
    assert.deepEqual(projection.current().heldPaths().get(A), numbers(1, 6));
  });

  test('heldSkills gives a skill the full text of its latest successful result, DSH having no payload', () => {
    const { projection } = sessionOf();
    feed(projection, [[...Object.values(callOf(SKILL_TDD, 1, 2))]]);
    assert.deepEqual([...projection.current().heldSkills()], [['tdd', 'TDD body']]);
    feed(projection, [[...Object.values(callOf({ ...SKILL_TDD, callId: 's2', text: 'TDD body, revised' }, 3, 4))]]);
    assert.deepEqual([...projection.current().heldSkills()], [['tdd', 'TDD body, revised']]);
    const failed = callOf({ ...SKILL_TDD, callId: 's3', text: 'Error: gone', isError: true }, 5, 6);
    const plan = feed(projection, [[failed.use, failed.result]]);
    assert.deepEqual([...projection.current().heldSkills()], [['tdd', 'TDD body, revised']], 'a failed call holds nothing');
    assert.deepEqual(plan.facts.map(fact => [fact.isError, fact.resourceKeys, fact.nonFile]), [[true, [], null]]);
    assert.equal(projection.current().resourcesOf([5, 6]).size, 0, 'a failed skill touched no resource');
  });

  test('a Claude Code skill is held as its launch text until the payload row replaces it, and an empty payload does not', () => {
    const { projection } = sessionOf({ kind: 'cc' });
    const body = 'Base directory for this skill: /skills/tdd\n\n# Test-Driven Development';
    const skill = ccObservations({ name: 'Skill', input: { skill: 'tdd' }, content: 'Launching skill: tdd', payload: body });
    feed(projection, [[at(skill.use, 1), at(skill.result, 2)]]);
    assert.deepEqual([...projection.current().heldSkills()], [['tdd', 'Launching skill: tdd']]);
    const plan = feed(projection, [[at(skill.payload, 3)]]);
    assert.deepEqual([...projection.current().heldSkills()], [['tdd', body]]);
    assert.deepEqual(plan.facts, [{
      kind: 'skill-payload', at: 3, toolUseId: skill.use.toolUseId, model: MODEL, resourceKey: 'skill:tdd', chars: body.length, cjk: 0,
    }]);
    assert.deepEqual([...projection.current().resourcesOf([3])], ['skill:tdd']);

    const bare = ccObservations({ name: 'Skill', input: { skill: 'other' }, content: 'Launching skill: other', payload: '', toolUseId: 'toolu_2' });
    const empty = feed(projection, [[at(bare.use, 4), at(bare.result, 5), at(bare.payload, 6)]]);
    assert.deepEqual([...projection.current().heldSkills()].at(-1), ['other', 'Launching skill: other']);
    assert.deepEqual(empty.facts.map(fact => fact.kind), ['completion'], 'an empty payload states nothing');
    assert.equal(projection.current().resourcesOf([6]).size, 0);
  });

  test('a payload with no skill call awaiting it, or one the call already took, is ignored', () => {
    const { projection } = sessionOf({ kind: 'cc' });
    const skill = ccObservations({ name: 'Skill', input: { skill: 'tdd' }, content: 'Launching skill: tdd', payload: 'body' });
    assert.deepEqual(feed(projection, [[at(skill.payload, 1)]]).facts, []);
    const plan = feed(projection, [[at(skill.use, 2), at(skill.result, 3), at(skill.payload, 4), at(skill.payload, 5)]]);
    assert.deepEqual(plan.facts.map(fact => [fact.kind, fact.at]), [['completion', 3], ['skill-payload', 4]]);
  });

  test('resourcesOf answers the resources of the completions at the ordinals given, as a Set, whatever the ordinals are', () => {
    const { projection } = sessionOf();
    const read = callOf(READ_A, 1, 2);
    const cat = callOf(CAT_B, 3, 4);
    const skill = callOf(SKILL_TDD, 6, 5);
    feed(projection, [[read.use, read.result, cat.use, cat.result, skill.result, skill.use]]);
    const view = projection.current();
    const keys = ordinals => [...view.resourcesOf(ordinals)].sort();
    assert.ok(view.resourcesOf([2]) instanceof Set);
    assert.deepEqual(keys([2]), [A]);
    assert.deepEqual(keys([4]), [B]);
    assert.deepEqual(keys([1, 3]), [], 'a use alone completes nothing');
    assert.deepEqual(keys([2, 4]), [A, B]);
    assert.deepEqual(keys(new Set([5])), ['skill:tdd'], 'a result before its use is at its own ordinal');
    assert.deepEqual(keys([6, 99]), []);
    assert.deepEqual(keys([]), []);
  });

  test('a view stays as it was when later frames are committed', () => {
    const { projection } = sessionOf();
    const read = callOf(READ_A, 1, 2);
    feed(projection, [[read.use, read.result]]);
    const view = projection.current();
    const before = snapshotOf(view, [2, 4]);
    const cat = callOf(CAT_B, 3, 4);
    const skill = callOf(SKILL_TDD, 5, 6);
    feed(projection, [[cat.use, cat.result, skill.use, skill.result]]);
    assert.deepEqual(snapshotOf(view, [2, 4]), before);
    // A frame that moves lines of a file already held does not edit the held set the earlier view reads.
    const tree = editableTree(FILES);
    const rig = sessionOf({ workingTree: tree.workingTree });
    feed(rig.projection, [[read.use, read.result]]);
    const kept = rig.projection.current();
    const lines = kept.heldPaths().get(A);
    tree.set({ ...FILES, [A]: textOf(['new', ...LINES_A]) });
    const top = callOf({ ...READ_A, callId: 'a2', text: readResultText(A, ['new', ...LINES_A], { from: 1, to: 1 }) }, 7, 8);
    feed(rig.projection, [[top.use, top.result]]);
    assert.deepEqual(kept.heldPaths().get(A), lines);
    assert.deepEqual(kept.heldPaths().get(A), numbers(1, 5));
  });

  test('a view names coordinates alone: no carrier, slot, node, turn, step or call id', () => {
    const { projection } = sessionOf();
    const read = callOf(READ_A, 1, 2);
    feed(projection, [[read.use, read.result]]);
    const view = projection.current();
    const keysOf = value => (value instanceof Map ? [...value.keys(), ...[...value.values()].flatMap(keysOf)]
      : Array.isArray(value) ? value.flatMap(keysOf)
        : value !== null && typeof value === 'object' ? [...Object.keys(value), ...Object.values(value).flatMap(keysOf)] : []);
    const named = [
      Object.keys(view), keysOf(view.heldOf(A)), keysOf(view.heldPaths()).filter(key => typeof key !== 'number'), keysOf(view.heldSkills()),
    ].flat().map(String);
    assert.deepEqual(Object.keys(view).sort(), ['heldOf', 'heldPaths', 'heldSkills', 'known', 'resourcesOf', 'shownOf']);
    assert.deepEqual([...new Set(keysOf(view.heldOf(A)))].sort(), ['fp', 'key', 'lines', 'moved']);
    for (const name of named) assert.doesNotMatch(name, /carrier|slot|node|turn|step|callId/i);
  });
});

describe('the facts of a completion', () => {
  test('carry the position, the call, the issuing step and model, the outcome and the attribution fixed for it', () => {
    const { projection } = sessionOf();
    const bash = callOf({ name: 'bash', args: { command: 'cat src/b.js' }, text: `${textOf(LINES_B)}and a remark no file holds\n`, callId: 'b', model: OTHER_MODEL }, 1, 2);
    const plan = feed(projection, [[bash.use, bash.result]]);
    const [fact] = plan.facts;
    assert.deepEqual(Object.keys(fact).sort(), [
      'at', 'effectsOnly', 'isError', 'issuingStepId', 'kind', 'loadToken', 'model', 'name', 'nonFile', 'record', 'resourceKeys', 'toolUseId',
    ]);
    assert.deepEqual({ ...fact, record: undefined }, {
      kind: 'completion',
      at: 2,
      toolUseId: bash.use.toolUseId,
      name: 'bash',
      issuingStepId: bash.use.messageId,
      model: OTHER_MODEL,
      isError: false,
      effectsOnly: false,
      resourceKeys: [B],
      record: undefined,
      nonFile: null,
      loadToken: null,
    });
    assert.deepEqual(readRecord(JSON.parse(JSON.stringify(fact.record))), fact.record, 'the record is one the store reads back');
    const [effect] = fact.record.effects;
    assert.equal(effect.access, 'read');
    assert.deepEqual(effect.impacts[0].entries.map(entry => ({ key: entry.key, chars: entry.chars, cjk: entry.cjk, fp: entry.fp })),
      LINES_B.map((text, index) => ({ key: index + 1, chars: text.length, cjk: 0, fp: fp(text) })));
    assert.deepEqual(fact.record.residual, {
      groupKey: fact.record.residual.groupKey, kind: fact.record.residual.kind, detail: fact.record.residual.detail, weight: fact.record.residual.weight,
    });
    assert.ok(fact.record.residual.weight > 0, 'the remark and the command are what no line explains');
  });

  test('say that a result failed, and that its context was sealed, from the result and nothing else', () => {
    const { projection } = sessionOf();
    const failed = callOf({ ...READ_A, text: 'Error: no such file', isError: true }, 1, 2);
    const sealed = callOf({ ...CAT_B }, 3, 4);
    sealed.result.effectsOnly = true;
    const plan = feed(projection, [[failed.use, failed.result, sealed.use, sealed.result]]);
    assert.deepEqual(plan.facts.map(fact => [fact.isError, fact.effectsOnly]), [[true, false], [false, true]]);
    assert.deepEqual([...projection.current().heldPaths().keys()], [B], 'a sealed result still holds what it attributed');
  });

  test('of a skill have the resource, the counts of its text and no record', () => {
    const { projection } = sessionOf();
    const skill = callOf({ ...SKILL_TDD, text: 'TDD 好' }, 1, 2);
    const [fact] = feed(projection, [[skill.use, skill.result]]).facts;
    assert.deepEqual([fact.resourceKeys, fact.record, fact.nonFile], [['skill:tdd'], null, { resourceKey: 'skill:tdd', chars: 5, cjk: 1 }]);
  });

  test('carry the token a load named in its result, for a call that gave none', () => {
    const { projection } = sessionOf();
    const load = callOf({ name: 'load_handoff', args: {}, text: JSON.stringify({ load_token: 'tok-1' }), callId: 'l' }, 1, 2);
    const given = callOf({ name: 'load_handoff', args: { load_token: 'tok-2' }, text: JSON.stringify({ load_token: 'tok-2' }), callId: 'm' }, 3, 4);
    const plan = feed(projection, [[load.use, load.result, given.use, given.result]]);
    assert.deepEqual(plan.facts.map(fact => fact.loadToken), ['tok-1', null]);
  });
});

describe('the lines held at a usage observation', () => {
  test('are those of the completions before it, whatever arrives after, and answered by position', () => {
    const { projection } = sessionOf();
    const read = callOf(READ_A, 1, 2);
    const cat = callOf(CAT_B, 3, 4);
    const plan = feed(projection, [[read.use, read.result, usageAt(5)], [cat.use, cat.result, usageAt(6)]]);
    assert.deepEqual([...plan.heldAt(0, 2)], [[A, numbers(1, 5)]]);
    assert.deepEqual([...plan.heldAt(1, 2)], [[A, numbers(1, 5)], [B, numbers(1, 3)]]);
    assert.equal(plan.heldAt(0, 0), null, 'a position that is no usage');
    assert.equal(plan.heldAt(9, 9), null);
  });

  test('count a file held with no lines, with no keys', () => {
    const { projection } = sessionOf({ recall: () => vacating(A, [1, 2]) });
    const read = callOf(READ_A, 1, 2);
    const plan = feed(projection, [[read.use, read.result, usageAt(3)]]);
    assert.deepEqual([...plan.heldAt(0, 2)], [[A, []]]);
  });

  test('keep the observations of one ordinal apart: each completion is after its own observation', () => {
    const { projection } = sessionOf();
    const read = callOf(READ_A, 7, 7);
    const cat = callOf(CAT_B, 7, 7);
    // One load message states several calls under one ordinal, and a usage may stand among them.
    const plan = feed(projection, [[read.use, read.result, usageAt(7, 'u1'), cat.use, cat.result, usageAt(7, 'u2')]]);
    assert.deepEqual(plan.facts.map(fact => fact.resourceKeys), [[A], [B]]);
    assert.deepEqual(plan.after(0, 1).map(fact => fact.resourceKeys), [[A]]);
    assert.deepEqual(plan.after(0, 4).map(fact => fact.resourceKeys), [[B]]);
    assert.deepEqual([0, 2, 3, 5].map(index => plan.after(0, index)), [[], [], [], []]);
    assert.deepEqual([...plan.heldAt(0, 2)], [[A, numbers(1, 5)]], 'the later completion is not in the earlier usage');
    assert.deepEqual([...plan.heldAt(0, 5)], [[A, numbers(1, 5)], [B, numbers(1, 3)]]);
    assert.deepEqual([...projection.current().resourcesOf([7])].sort(), [A, B]);
  });

  test('answer alike for copies of the same observations, the objects being others', () => {
    const read = callOf(READ_A, 1, 2);
    const cat = callOf(CAT_B, 3, 4);
    const batches = [[read.use, read.result, usageAt(5)], [cat.use, cat.result, usageAt(6)]];
    const answers = (given) => {
      const { projection } = sessionOf();
      const plan = feed(projection, given);
      return [plan.after(0, 1), plan.after(1, 1), plan.heldAt(0, 2), plan.heldAt(1, 2), plan.issued(0, 0), plan.facts];
    };
    const copied = batches.map(batch => batch.map(observation => structuredClone(observation)));
    assert.notEqual(copied[0][0], batches[0][0]);
    assert.deepEqual(answers(copied), answers(batches));
  });

  test('a rewind takes the open epoch again in the staged copy, and the epochs behind it are not projected', () => {
    const { projection } = sessionOf({ recall: () => null });
    const early = callOf(READ_A, 1, 2);
    const cat = callOf(CAT_B, 5, 6);
    const skill = callOf(SKILL_TDD, 7, 8);
    feed(projection, [[early.use, early.result], [boundaryAt(4)], [cat.use, cat.result, skill.use, skill.result]]);
    const before = projection.current();
    assert.deepEqual([...before.heldPaths().keys()], [B]);
    assert.deepEqual([...before.heldSkills().keys()], ['tdd']);
    // The epoch is taken again with one call fewer.
    const plan = projection.stage(frameOf([[cat.use, cat.result, usageAt(9)]], { transition: 'rewind', captureMode: 'replay' }));
    assert.deepEqual(plan.facts.map(fact => fact.toolUseId), [cat.use.toolUseId]);
    assert.deepEqual([...plan.view.heldPaths().keys()], [B]);
    assert.deepEqual([...plan.view.heldSkills()], [], 'the skill the epoch no longer holds is gone from the staged view');
    assert.equal(projection.current(), before, 'nothing is published by the stage');
    assert.deepEqual([...before.heldSkills().keys()], ['tdd']);
    plan.commit();
    assert.deepEqual([...projection.current().heldSkills()], []);
    assert.deepEqual([...plan.heldAt(0, 2)], [[B, numbers(1, 3)]]);
  });
});

// ── The proof of what a read showed ──────────────────────────────────────────

// The scratch the unpriced interpreter core keeps of a call it completes, which `isLineHeld` reads as the read guard did before the view
// stood in its place: the epoch's entries, resource key to line key to the counts and fingerprint of the entry. The calls are fed to the core
// itself, the scratch being the one the core folds into, so this rule is what the view's proof is compared with and no production surface keeps it.
function oldScratchOf(interpreter) {
  const scratch = new Map();
  return {
    call(use, result) {
      interpreter.completeCall(interpreter.interpretCall(use, { sessionCwd: CWD }), result, { scratch });
    },
    read: () => scratch,
  };
}

// The same calls fed to the core behind that scratch, and to the Surface Projection: what each says of the lines of a file shown again is compared.
// A call that carries `files` finds the tree as it says.
function bothAfter(calls, files = FILES) {
  const tree = editableTree(files);
  const old = dshRig({ workingTree: tree.workingTree });
  const tap = oldScratchOf(old.interpreter);
  const { projection } = sessionOf({ workingTree: tree.workingTree });
  calls.forEach((call, index) => {
    if (call.files !== undefined) tree.set(call.files);
    const { use, result } = callOf({ ...call, callId: `call_${index + 1}` }, 2 * index + 1, 2 * index + 2);
    tap.call(use, result);
    feed(projection, [[use, result]]);
  });
  const scratch = tap.read();
  return {
    surface: projection.current(),
    heldBefore: (resourceKey, lines) => lines.map(line => isLineHeld(line, scratch.get(resourceKey)?.get(line.number))),
  };
}

describe('the proof of the lines a read showed', () => {
  const READ = READ_A;
  const ABOVE = 'export const zero = 0;';
  const inserted = [ABOVE, ...LINES_A];
  const TAGGED = [...LINES_A.slice(0, 2), "const closing = '</system-reminder>';", ...LINES_A.slice(3)];
  const CJK = ['const 名 = "一";', 'const 姓 = "二";'];

  // Each case: the calls, the file the lines are asked of and the lines asked, as `test/held-read.test.js` asks them of the scratch.
  const CASES = [
    ['a whole read, whole and in windows', [READ], A, [shown(LINES_A), shown(LINES_A.slice(1, 3), 2), []]],
    ['a line past the end, a line of other text, lines a number off', [READ], A, [
      shown([...LINES_A, 'export const zeta = 6;']),
      shown([LINES_A[0], 'export const beta = 22;', ...LINES_A.slice(2)]),
      shown(LINES_A.slice(1), 1),
    ]],
    ['a line whose trailing space changed in length', [READ], A, [shown([LINES_A[0], `${LINES_A[1]} `, ...LINES_A.slice(2)])]],
    ['a long line the read cut', [READ], A, [shown([LINES_A[0], `${LINES_A[1].slice(0, 10)}... (line truncated to 10 chars)`, ...LINES_A.slice(2)])]],
    ['a file the call never showed', [READ], '/repo/src/other.js', [shown(LINES_A)]],
    ['CJK text', [{ files: { [A]: textOf(CJK) }, name: 'read', args: { file_path: 'src/a.js' }, text: readResultText(A, CJK) }], A, [
      shown(CJK), shown(['const 名 = "三";', CJK[1]]),
    ]],
    ['a line with the reminder\'s closing tag', [{ files: { [A]: textOf(TAGGED) }, name: 'read', args: { file_path: 'src/a.js' }, text: readResultText(A, TAGGED) }], A, [
      shown(TAGGED), shown(TAGGED.slice(2, 3), 3), shown(TAGGED.slice(1, 4), 2),
    ]],
    ['lines a cat showed as they stand', [{ name: 'bash', args: { command: 'cat src/a.js' }, text: textOf(LINES_A) }], A, [shown(LINES_A)]],
    ['a file rewritten after it was read', [READ], A, [shown([LINES_A[0], 'export const beta = 20;', ...LINES_A.slice(2)])]],
    ['lines that moved since they were shown', [
      READ,
      { files: { [A]: textOf(inserted) }, name: 'read', args: { file_path: 'src/a.js', offset: 1, limit: 1 }, text: readResultText(A, inserted, { from: 1, to: 1 }) },
    ], A, [shown(inserted), shown(LINES_A, 2), shown([ABOVE])]],
    ['a moved line shown again at its new number', [
      READ,
      { files: { [A]: textOf(inserted) }, name: 'read', args: { file_path: 'src/a.js' }, text: readResultText(A, inserted) },
    ], A, [shown(inserted)]],
  ];

  for (const [label, calls, resourceKey, queries] of CASES) {
    test(`${label}: each line is shown exactly where isLineHeld holds it`, () => {
      const { surface, heldBefore } = bothAfter(calls);
      for (const lines of queries) assert.deepEqual(surface.shownOf(resourceKey, lines), heldBefore(resourceKey, lines), JSON.stringify(lines.map(line => line.number)));
    });
  }

  test('a call that only wrote a file shows the lines it wrote: they are its own arguments, in the context', () => {
    const C = '/repo/src/c.js';
    const LINES_C = ['export const first = 1;', 'export const second = 2;'];
    const { surface, heldBefore } = bothAfter([{
      files: { ...FILES, [C]: textOf(LINES_C) },
      name: 'write',
      args: { file_path: 'src/c.js', content: textOf(LINES_C) },
      text: 'Wrote 2 lines to src/c.js',
    }]);
    assert.deepEqual(surface.shownOf(C, shown(LINES_C)), [true, true]);
    assert.deepEqual(surface.shownOf(C, shown(LINES_C)), heldBefore(C, shown(LINES_C)));
    assert.deepEqual(surface.shownOf(C, shown(['export const first = 10;', LINES_C[1]])), [false, true]);
    assert.deepEqual(surface.heldPaths().get(C), [1, 2]);
  });

  test('a read shows the lines it returned as they stand, and only those', () => {
    const { surface } = bothAfter([READ]);
    assert.deepEqual(surface.shownOf(A, shown(LINES_A)), [true, true, true, true, true]);
    assert.deepEqual(surface.shownOf(A, shown([LINES_A[0], 'export const beta = 22;', ...LINES_A.slice(2)])), [true, false, true, true, true]);
    assert.deepEqual(surface.shownOf(A, shown(LINES_A.slice(1))), [false, false, false, false]);
    assert.deepEqual(surface.shownOf(A, []), []);
    assert.deepEqual(surface.shownOf(B, shown(LINES_B)), [false, false, false], 'a file nothing showed');
  });

  test('a line a relocation moved or vacated is no longer shown, and the lines beside it still are', () => {
    // The third line is cut from the file and the first is read again: the lines below it move up one, the key left empty.
    const cut = LINES_A.filter((_, index) => index !== 2);
    const { surface } = bothAfter([
      READ,
      { files: { [A]: textOf(cut) }, name: 'read', args: { file_path: 'src/a.js', offset: 1, limit: 1 }, text: readResultText(A, cut, { from: 1, to: 1 }) },
    ]);
    assert.deepEqual(surface.shownOf(A, shown(LINES_A)), [true, true, false, false, false]);
    assert.deepEqual(surface.shownOf(A, shown(cut)), [true, true, false, false], 'the moved lines were never shown at their new numbers');
    assert.deepEqual(surface.heldOf(A).lines.map(line => [line.key, line.moved]), [[1, false], [2, false], [3, true], [4, true]]);
  });

  test('a read of the whole file replaces what an earlier one showed of it, so lines the file lost have no proof', () => {
    const shorter = LINES_A.slice(0, 3);
    const { surface } = bothAfter([
      READ,
      { files: { [A]: textOf(shorter) }, name: 'read', args: { file_path: 'src/a.js' }, text: readResultText(A, shorter) },
    ]);
    assert.deepEqual(surface.shownOf(A, shown(LINES_A)), [true, true, true, false, false]);
    assert.deepEqual([...surface.heldPaths()], [[A, [1, 2, 3]]]);
  });

  test('an entry with no fingerprint holds a line but proves none, and removes a proof the key had', () => {
    const record = id => (id === 'c2'
      ? { v: 1, effects: [{ access: 'read', impacts: [{ resourceKey: A, kind: 'merge-fragments', entries: [{ key: 2, chars: LINES_A[1].length, cjk: 0 }] }] }], residual: null }
      : null);
    const { projection } = sessionOf({ recall: record });
    const read = callOf(READ_A, 1, 2);
    feed(projection, [[read.use, read.result]]);
    assert.equal(projection.current().shownOf(A, shown(LINES_A))[1], true);
    const second = callOf({ ...READ_A, callId: 'c2' }, 3, 4);
    second.use.toolUseId = 'c2';
    second.result.toolUseId = 'c2';
    feed(projection, [[second.use, second.result]]);
    assert.deepEqual(projection.current().shownOf(A, shown(LINES_A)), [true, false, true, true, true]);
    assert.deepEqual(projection.current().heldPaths().get(A), numbers(1, 5), 'the line is still held');
  });

  test('the epoch boundary ends every proof, and the view of a surface that could not be read gives none', () => {
    const { projection } = sessionOf();
    const read = callOf(READ_A, 1, 2);
    feed(projection, [[read.use, read.result]]);
    assert.deepEqual(projection.current().shownOf(A, shown(LINES_A)), [true, true, true, true, true]);
    feed(projection, [[boundaryAt(3)]]);
    assert.deepEqual(projection.current().shownOf(A, shown(LINES_A)), [false, false, false, false, false]);
    assert.equal(UNKNOWN_VIEW.shownOf(A, shown(LINES_A)), null);
  });

  test('the proof is the log\'s own: an instance staged over the same observations with the records says the same', () => {
    const store = recordStore();
    const { projection: live } = sessionOf({ recall: store.recall });
    const read = callOf(READ_A, 1, 2);
    store.keep(feed(live, [[read.use, read.result]]));
    const { projection } = sessionOf({ recall: store.recall });
    feed(projection, [[read.use, read.result]], { transition: 'replace', captureMode: 'replay' });
    assert.deepEqual(projection.current().shownOf(A, shown(LINES_A)), live.current().shownOf(A, shown(LINES_A)));
    assert.deepEqual(projection.current().shownOf(A, shown(LINES_A)), [true, true, true, true, true]);
  });
});

describe('Claude Code through the same module', () => {
  test('a Read result completes with the tree\'s lines and holds them, as a DSH read does', () => {
    const tree = editableTree({ [A]: textOf(LINES_A) }, '/home/dev');
    const { projection } = sessionOf({ kind: 'cc', workingTree: tree.workingTree });
    const read = ccObservations({
      name: 'Read', input: { file_path: A }, content: LINES_A.map((text, index) => `${index + 1}\t${text}`).join('\n'),
    });
    const plan = feed(projection, [[at(read.use, 1)], [at(read.result, 2)]]);
    assert.deepEqual(plan.facts.map(fact => [fact.kind, fact.name, fact.resourceKeys]), [['completion', 'Read', [A]]]);
    assert.deepEqual([...projection.current().heldPaths()], [[A, numbers(1, 5)]]);
    assert.equal(projection.current().heldOf(A).lines[0].fp, fp(LINES_A[0]));
  });
});

// ── A DSH log through the module ─────────────────────────────────────────────

describe('the held set and the resources of a DSH log, reduced to one replace frame', () => {
  const C = '/repo/src/c.js';
  const LINES_C = ['export const first = 1;', 'export const second = 2;'];

  /** The view the observations of `events` leave as one `replace` frame, which writes no record. */
  function viewOver(events, files = { ...FILES, [C]: textOf(LINES_C) }) {
    const { projection } = sessionOf({ files });
    feed(projection, [reduceDshSnapshot(events).observations], { transition: 'replace', captureMode: 'replay' });
    return projection.current();
  }

  // A read of lines 2 to 4 of a.js, a `cat` of b.js, a write of c.js and the first read of a.js again, unchanged.
  const READ_MIDDLE = { name: 'read', args: { file_path: 'src/a.js', offset: 2, limit: 3 }, text: readResultText(A, LINES_A, { from: 2, to: 4 }) };
  const CALLS = [
    READ_MIDDLE,
    { name: 'bash', args: { command: 'cat src/b.js' }, text: textOf(LINES_B) },
    { name: 'write', args: { file_path: 'src/c.js', content: textOf(LINES_C) }, text: 'Wrote 2 lines to src/c.js' },
    READ_MIDDLE,
  ];

  const USAGE = { inputTokens: 3, outputTokens: 40, cacheWriteTokens: 9600 };
  const skillCall = (step, callId, name, turn = 1) => assistantMessage({ turn, step, usage: USAGE, toolCalls: [{ id: callId, name: 'skill', arguments: JSON.stringify({ name }) }] });
  const skillResult = (step, callId, text, isError = false, turn = 1) => toolResult({ turn, step, callId, text, isError });
  const steps = (...list) => sessionLog([turnStart(), userMessage({ text: 'Work.' }), ...list.flat(), turnEnd()]);
  const loading = (step, callId, name, text, isError = false) => [stepStart({ step }), skillCall(step, callId, name), skillResult(step, callId, text, isError), stepEnd({ step })];

  /** The tool result event of a step, whose seq the resources of the step's call belong to. */
  const resultOf = (events, step) => events.find(event => event.type === 'tool/result' && event.data.step === step);

  test('heldPaths gives the files and their line keys, and no skill key is one of them', () => {
    const { events } = dshCallLog(CALLS.slice(0, 2));
    assert.deepEqual(viewOver(events).heldPaths(), new Map([[A, [2, 3, 4]], [B, [1, 2, 3]]]));
    const loaded = viewOver(steps(loading(1, 'c1', 'tdd', 'TDD body')));
    assert.deepEqual(loaded.heldPaths(), new Map());
    assert.deepEqual([...loaded.heldSkills()], [['tdd', 'TDD body']]);
  });

  test('a skill\'s text is the one its latest successful load answered, and a failed load answers none', () => {
    const events = steps(
      loading(1, 'c1', 'tdd', 'TDD v1'), loading(2, 'c2', 'tdd', 'TDD v2'), loading(3, 'c3', 'grill', 'Grill body'), loading(4, 'c4', 'tdd', 'tdd failed', true),
    );
    assert.deepEqual(viewOver(events).heldSkills(), new Map([['tdd', 'TDD v2'], ['grill', 'Grill body']]));
  });

  test('an epoch boundary leaves only the skills loaded after it', () => {
    const before = [turnStart(), userMessage({ text: 'Work.' }), ...loading(1, 'c1', 'tdd', 'TDD v1'), ...loading(2, 'c2', 'grill', 'Grill body'), turnEnd()];
    assert.deepEqual(viewOver(sessionLog(before)).heldSkills(), new Map([['tdd', 'TDD v1'], ['grill', 'Grill body']]));
    const events = sessionLog([
      ...before,
      compactCheckpoint({ startSeq: before[1].seq, endSeq: before.at(-2).seq }),
      turnStart({ turn: 2 }), userMessage({ text: 'Go on.' }),
      stepStart({ turn: 2, step: 1 }), skillCall(1, 'c9', 'domain', 2), skillResult(1, 'c9', 'Domain body', false, 2), stepEnd({ turn: 2, step: 1 }), turnEnd({ turn: 2 }),
    ]);
    assert.deepEqual(viewOver(events).heldSkills(), new Map([['domain', 'Domain body']]));
  });

  test('a skill\'s text is the result behind its call: a result that comes before its call counts', () => {
    const events = steps([stepStart({ step: 1 }), skillResult(1, 'c1', 'Domain body'), skillCall(1, 'c1', 'domain'), stepEnd({ step: 1 })], loading(2, 'c2', 'unread', 'never loaded', true));
    assert.deepEqual(viewOver(events).heldSkills(), new Map([['domain', 'Domain body']]));
  });

  test('resourcesOf belongs to the result that completes a call, a read, a write and an unchanged re-read alike, and the call\'s own message has none', () => {
    const { events } = dshCallLog(CALLS);
    const view = viewOver(events);
    assert.deepEqual([1, 2, 3, 4].map(step => [...view.resourcesOf([resultOf(events, step).seq])]), [[A], [B], [C], [A]]);
    const calls = events.filter(event => event.type === 'assistant/message').map(event => event.seq);
    assert.equal(view.resourcesOf(calls).size, 0, 'no call message has a resource');
  });

  test('a result the pruner replaced belongs to the original\'s seq, and the replacement\'s own seq has none', () => {
    const { events } = dshCallLog(CALLS);
    const original = resultOf(events, 2);
    const replacement = prunedResult(original, { text: 'pruned' });
    const at = events.indexOf(original) + 1;
    const log = sessionLog([...events.slice(0, at), replacement, ...events.slice(at)]);
    assert.equal(log[at].surfaceOp.startSeq, original.seq, 'the replacement stands for the original');
    const view = viewOver(log);
    assert.deepEqual([...view.resourcesOf([original.seq])], [B]);
    assert.equal(view.resourcesOf([log[at].seq]).size, 0);
  });

  test('a result that comes before its call belongs to its own seq, and the call that releases it has none', () => {
    const events = steps([stepStart({ step: 1 }), skillResult(1, 'c1', 'Domain body'), skillCall(1, 'c1', 'domain'), stepEnd({ step: 1 })]);
    const result = events.find(event => event.type === 'tool/result');
    const call = events.find(event => event.type === 'assistant/message');
    assert.ok(result.seq < call.seq, 'the result stands ahead of its call');
    const view = viewOver(events);
    assert.deepEqual([...view.resourcesOf([result.seq])], ['skill:domain']);
    assert.equal(view.resourcesOf([call.seq]).size, 0);
  });

  test('each successful skill load touches its skill key behind the prefix, a repeated load included, and a failed load touches none', () => {
    const events = steps(
      loading(1, 'c1', 'tdd', 'TDD body'), loading(2, 'c2', 'grill', 'Grill body'), loading(3, 'c3', 'tdd', 'TDD again'), loading(4, 'c4', 'domain', 'no such skill', true),
    );
    const view = viewOver(events);
    assert.deepEqual([1, 2, 3, 4].map(step => [...view.resourcesOf([resultOf(events, step).seq])]), [['skill:tdd'], ['skill:grill'], ['skill:tdd'], []]);
  });
});
