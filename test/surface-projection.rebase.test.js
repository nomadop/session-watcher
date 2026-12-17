// The rebase of the Surface Projection (`lib/surface-projection.js`): at the point an inner seal's carrier completes its replacement, what the surface holds is the fold of the sources still on it (`foldCarried`), not what the replaced calls left; the projection states that as a `restatement` fact of the resources whose held lines changed, in the place of the frame the carrier's event stands in, and the calls after it fold into the new base. The sources are authored here (`frame.surface`); the cases over a real DSH driver and the host's own surface fold are skipped without `SW_DSH_CHECKOUT`.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';

import { createSurfaceProjection, UNKNOWN_VIEW } from '../lib/surface-projection.js';
import { foldCarried } from '../lib/carried-evidence.js';
import { fingerprintOf, normalizeLine } from '../lib/line-align.js';
import { createDshSourceDriver } from '../lib/harness/dsh/source-driver.js';
import { createSurfaceFacts } from '../lib/harness/dsh/surface-facts.js';
import { CWD, dshRig, editableTree, readResultText } from './helpers/attribution-fixtures.js';
import { SURFACE_KIT } from './helpers/dsh-mode-kit.js';
import { assistantMessage, innerSealCarrier, loadReads, sessionLog, toolResult, userMessage, imageMessage, imageOffload } from './helpers/dsh-events.js';
import {
  A, B, FILES, LINES_A, LINES_B, READ_A, READ_B, boundaryAt, callOf, item, rows, sessionOf, shown, source, textOf, usageAt, wrote,
} from './helpers/surface-frames.js';

const NEEDS_CHECKOUT = SURFACE_KIT === null ? { skip: 'SW_DSH_CHECKOUT is unset' } : {};

const C = '/repo/src/c.js';
const D = '/repo/src/d.js';
const E = '/repo/src/e.js';
const U = '/repo/src/u.js';
const X = '/repo/src/x.js';
const LINES_C = ['const 名 = "一";', 'const second = 2;'];
const LINES_D = ['const dee = 4;', 'const dum = 5;'];
const ALL = { ...FILES, [C]: textOf(LINES_C), [D]: textOf(LINES_D) };

const READ_C = { name: 'read', args: { file_path: 'src/c.js' }, text: readResultText(C, LINES_C), callId: 'c' };
const READ_D = { name: 'read', args: { file_path: 'src/d.js' }, text: readResultText(D, LINES_D), callId: 'd' };
const SKILL_TDD = { name: 'skill', args: { name: 'tdd' }, text: 'TDD body', callId: 's' };

const fp = text => fingerprintOf(normalizeLine(text));
const rowLength = (number, text) => `${number}: ${text}`.length;
const cjkOf = text => (text.match(/[\u3000-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF]/g) ?? []).length;
const restatementsOf = plan => plan.facts.filter(fact => fact.kind === 'restatement');
/** The entries a restatement states of a file whose lines are `lines`, from line 1: each as the row the carrier renders it. */
const entriesOf = (lines, keys = lines.map((_, index) => index + 1)) => keys.map(key => ({ key, chars: rowLength(key, lines[key - 1]), cjk: cjkOf(lines[key - 1]) }));
const sorted = keys => [...keys].sort((a, b) => a - b);

// What the surface holds of the files, as a value to compare: each path to its lines, the fingerprint and the mark of each.
const heldOf = view => [...view.heldPaths().keys()].sort().map(path => [path, view.heldOf(path).lines.map(({ key, fp: print, moved }) => [key, print, moved])]);

describe('after a seal the surface holds what the chain of its sources carries', () => {
  // Reads of four files and a skill, then two seals over the sources still on the surface.
  const LOAD = source(wrote(A, LINES_A), wrote(B, LINES_B), wrote(C, LINES_C), wrote(X, ['const ex = 1;']));
  const FIRST = source(
    { path: A, displayPath: A, withdraw: [2], write: [[3, 'GAMMA changed']] },
    { path: C, displayPath: C, write: rows(LINES_C), omit: [1, 2] },
    { path: U, displayPath: U, state: 'unreadable', reason: 'gone' },
    { path: E, displayPath: E, state: 'empty' },
    { path: X, displayPath: X, state: 'readable' },
  );
  const FIRST_WITH_REMOVAL = { ...FIRST, removed: [B], skills: [{ name: 'tdd', text: 'TDD new body' }, { name: 'grill', text: 'Grill' }] };
  const SECOND = { ...source(wrote(A, ['again'], { omit: [1] }), { path: A, displayPath: A, withdraw: [4] }), removed: [C], skills: [{ name: 'grill', removed: true }] };

  const readAll = () => [callOf(READ_A, 1, 2), callOf(READ_B, 3, 4), callOf(READ_C, 5, 6), callOf(READ_D, 7, 8), callOf(SKILL_TDD, 9, 10)];

  function heldAfterSeals() {
    const rig = sessionOf({ files: ALL });
    rig.feed(readAll());
    return rig;
  }

  test('the lines of each path of the chain, in the fingerprints of their carried text, whatever the replaced reads held; a path outside the chain is not held', () => {
    const rig = heldAfterSeals();
    const chain = foldCarried([LOAD, FIRST_WITH_REMOVAL]);
    rig.feed([[usageAt(11)]], [item(11, [LOAD, FIRST_WITH_REMOVAL], { rebase: true })]);
    const view = rig.view();
    assert.deepEqual([...view.heldPaths()].sort(), [...chain.paths].map(([path, { lines }]) => [path, sorted(lines.keys())]).sort());
    for (const [path, { lines }] of chain.paths) {
      assert.deepEqual(view.heldOf(path).lines, sorted(lines.keys()).map(key => ({ key, fp: fp(lines.get(key)), moved: false })), path);
    }
    assert.deepEqual([...view.heldPaths().keys()].sort(), [A, C, E, U, X], 'B was removed by the chain, D was never in it');
    assert.equal(view.heldOf(B), null);
    assert.equal(view.heldOf(D), null);
    assert.deepEqual(view.heldOf(A).lines.map(line => line.key), [1, 3, 4, 5], 'a withdrawn line is not held');
    assert.deepEqual(view.heldOf(E), { lines: [] }, 'an empty file is held with no line');
    assert.deepEqual(view.heldOf(U), { lines: [] }, 'an unreadable path is held with no line');
    assert.deepEqual([...view.heldSkills()], [...chain.skills], 'the skills of the chain, the earlier skill call\'s text with them replaced');
  });

  test('the chain again at a second seal: a path a later source removed is gone and the skills follow the last entry', () => {
    const rig = heldAfterSeals();
    rig.feed([[usageAt(11)]], [item(11, [LOAD, FIRST_WITH_REMOVAL], { rebase: true })]);
    rig.feed([[usageAt(12)]], [item(12, [LOAD, FIRST_WITH_REMOVAL, SECOND], { rebase: true })]);
    const chain = foldCarried([LOAD, FIRST_WITH_REMOVAL, SECOND]);
    assert.deepEqual([...rig.view().heldPaths().keys()].sort(), [...chain.paths.keys()].sort());
    assert.equal(rig.view().heldOf(C), null);
    assert.deepEqual(rig.view().heldOf(A).lines.map(line => line.key), [1, 3, 5], 'again at 1, 2 withdrawn, 4 withdrawn');
    assert.deepEqual([...rig.view().heldSkills()], [['tdd', 'TDD new body']]);
  });

  test('a read of a file the chain holds after the seal is folded into the base: the lines it returns replace the chain\'s of those numbers and the rest stay carried', () => {
    const tree = editableTree(ALL);
    const rig = sessionOf({ workingTree: tree.workingTree });
    rig.feed(readAll());
    const chain = source(wrote(A, LINES_A));
    rig.feed([[usageAt(11)]], [item(11, [chain], { rebase: true })]);
    const edited = ['export const alpha = 100;', ...LINES_A.slice(1)];
    tree.set({ ...ALL, [A]: textOf(edited) });
    rig.feed([callOf({ ...READ_A, callId: 'again', args: { file_path: 'src/a.js', offset: 1, limit: 1 }, text: readResultText(A, edited, { from: 1, to: 1 }) }, 12, 13)]);
    assert.deepEqual(rig.view().heldOf(A).lines.map(({ key, fp: print, moved }) => [key, print, moved]),
      [[1, fp(edited[0]), false], ...LINES_A.slice(1).map((text, index) => [index + 2, fp(text), false])]);
  });

  test('carried lines take part in the relocation of a later read: a file that gained a line above them holds them where they are now, marked as moved', () => {
    const tree = editableTree(ALL);
    const rig = sessionOf({ workingTree: tree.workingTree });
    rig.feed(readAll());
    rig.feed([[usageAt(11)]], [item(11, [source(wrote(A, LINES_A))], { rebase: true })]);
    const inserted = ['export const zero = 0;', ...LINES_A];
    tree.set({ ...ALL, [A]: textOf(inserted) });
    rig.feed([callOf({ ...READ_A, callId: 'top', args: { file_path: 'src/a.js', offset: 1, limit: 1 }, text: readResultText(A, inserted, { from: 1, to: 1 }) }, 12, 13), [usageAt(14)]]);
    assert.deepEqual(rig.view().heldOf(A).lines.map(({ key, fp: print, moved }) => [key, print, moved]), [
      [1, fp(inserted[0]), false], ...LINES_A.map((text, index) => [index + 2, fp(text), true]),
    ]);
  });
});

describe('the restatement a seal states', () => {
  const LOAD = source(wrote(A, LINES_A), wrote(B, LINES_B), wrote(C, LINES_C));
  const SEAL = {
    ...source(
      { path: A, displayPath: A, withdraw: [2] },
      { path: U, displayPath: U, state: 'unreadable', reason: 'gone' },
      { path: E, displayPath: E, state: 'empty' },
    ),
    removed: [B],
    skills: [{ name: 'tdd', text: 'TDD 新 body' }, { name: 'grill', text: 'Grill' }],
  };
  const readsAndSkill = () => [callOf(READ_A, 1, 2), callOf(READ_B, 3, 4), callOf(READ_D, 5, 6), callOf(SKILL_TDD, 7, 8)];

  test('names the resources whose held lines changed, each with the size of its lines as the carrier renders them: empty for a file held with no line, null for one the chain no longer holds', () => {
    const rig = sessionOf({ files: ALL });
    rig.feed(readsAndSkill());
    const plan = rig.feed([[usageAt(9)]], [item(9, [LOAD, SEAL], { rebase: true })]);
    const [fact] = restatementsOf(plan);
    assert.equal(restatementsOf(plan).length, 1);
    assert.deepEqual(fact, {
      kind: 'restatement',
      at: 9,
      baseId: 'base:9',
      resources: [
        { resourceKey: A, entries: entriesOf(LINES_A, [1, 3, 4, 5]) },
        { resourceKey: B, entries: null },
        { resourceKey: C, entries: entriesOf(LINES_C) },
        { resourceKey: D, entries: null },
        { resourceKey: E, entries: [] },
        { resourceKey: U, entries: [] },
        { resourceKey: 'skill:grill', entries: [{ key: 1, chars: 'Grill'.length, cjk: 0 }] },
        { resourceKey: 'skill:tdd', entries: [{ key: 1, chars: 'TDD 新 body'.length, cjk: 1 }] },
      ],
    });
    assert.equal(fact.resources[2].entries[0].cjk, 2, 'the CJK count is that of the line\'s text, not of the row\'s number');
  });

  test('has none of the resources a second seal leaves as the first left them, and none at all when the held lines did not change', () => {
    const rig = sessionOf({ files: ALL });
    rig.feed(readsAndSkill());
    rig.feed([[usageAt(9)]], [item(9, [LOAD, SEAL], { rebase: true })]);
    const second = source(wrote(A, ['export const again = 1;'], { withdraw: [3] }));
    const plan = rig.feed([[usageAt(10)]], [item(10, [LOAD, SEAL, second], { rebase: true })]);
    assert.deepEqual(restatementsOf(plan).map(fact => fact.resources), [[{ resourceKey: A, entries: entriesOf(['export const again = 1;', ...LINES_A.slice(1)], [1, 4, 5]) }]]);
    const same = rig.feed([[usageAt(11)]], [item(11, [LOAD, SEAL, second], { rebase: true })]);
    assert.deepEqual(restatementsOf(same), [], 'a seal over the same chain states nothing');
    assert.equal(same.facts.length, 0);
  });

  describe('tells what the held lines are by their content, and by the sizes of the rows a carrier renders only what it states', () => {
    const CHANGED = ['export const alpha = 9;', ...LINES_A.slice(1)];
    const sealOf = (...paths) => [item(3, [source(...paths)], { rebase: true })];

    test('a file read, changed on the disk to lines of the same lengths and written by the carrier as they are now is stated: the sizes are those it held, the fingerprints are not', () => {
      assert.equal(CHANGED[0].length, LINES_A[0].length, 'the premise: the same length');
      const rig = sessionOf({ files: ALL });
      rig.feed([callOf(READ_A, 1, 2)]);
      const before = heldOf(rig.view());
      const plan = rig.feed([[usageAt(3)]], sealOf(wrote(A, CHANGED)));
      assert.notDeepEqual(heldOf(rig.view()), before, 'the view holds other lines');
      assert.deepEqual(restatementsOf(plan).map(fact => fact.resources), [[{ resourceKey: A, entries: entriesOf(CHANGED) }]]);
    });

    test('a skill read and written by the carrier as a text of the same length is stated', () => {
      const rig = sessionOf({ files: ALL });
      rig.feed([callOf(SKILL_TDD, 1, 2)]);
      assert.equal('TDD bady'.length, SKILL_TDD.text.length, 'the premise: the same length');
      const plan = rig.feed([[usageAt(3)]], [item(3, [{ ...source(), skills: [{ name: 'tdd', text: 'TDD bady' }] }], { rebase: true })]);
      assert.deepEqual(restatementsOf(plan).map(fact => fact.resources), [[{ resourceKey: 'skill:tdd', entries: [{ key: 1, chars: 'TDD bady'.length, cjk: 0 }] }]]);
    });

    test('a file whose lines a call showed with no row number and the carrier writes as the same lines at the same numbers is not stated: the rows it renders carry the numbers, which is no change of what is held', () => {
      const rig = sessionOf({ files: ALL });
      rig.feed([callOf({ name: 'bash', args: { command: 'cat src/a.js' }, text: textOf(LINES_A), callId: 'cat' }, 1, 2)]);
      const before = heldOf(rig.view());
      assert.equal(before[0][1].length, LINES_A.length, 'the premise: the lines of the file are held');
      const plan = rig.feed([[usageAt(3)]], sealOf(wrote(A, LINES_A)));
      assert.deepEqual(heldOf(rig.view()), before, 'the view holds the same lines');
      assert.deepEqual(restatementsOf(plan), []);
      assert.equal(plan.facts.length, 0);
    });

    test('a skill the carrier writes as the text it held is not stated', () => {
      const rig = sessionOf({ files: ALL });
      rig.feed([callOf(SKILL_TDD, 1, 2)]);
      const plan = rig.feed([[usageAt(3)]], [item(3, [{ ...source(), skills: [{ name: 'tdd', text: SKILL_TDD.text }] }], { rebase: true })]);
      assert.deepEqual(restatementsOf(plan), []);
    });
  });

  test('has the base id of the point the seal stands at', () => {
    const rig = sessionOf({ files: ALL });
    rig.feed(readsAndSkill());
    const plan = rig.feed([[usageAt(31)]], [item(31, [LOAD], { rebase: true })]);
    assert.deepEqual(restatementsOf(plan).map(({ at, baseId }) => [at, baseId]), [[31, 'base:31']]);
  });

  test('is none for an item that is not a rebase: a source added, or a result a pruner replaced, restates nothing', () => {
    const rig = sessionOf({ files: ALL });
    rig.feed(readsAndSkill());
    const plan = rig.feed([[usageAt(9)]], [item(9, [LOAD], { rebase: false })]);
    assert.deepEqual(plan.facts.filter(fact => fact.kind === 'restatement'), []);
    assert.deepEqual([...rig.view().heldPaths().keys()].sort(), [A, B, D], 'what the reads held stands');
  });
});

describe('where the restatement stands in the frame', () => {
  const SEAL = source(wrote(A, LINES_A.slice(0, 2)));
  // The frame of one read of A and what a seal leaves, after a read of B the committed state has.
  const base = () => {
    const rig = sessionOf({ files: ALL });
    rig.feed([callOf(READ_B, 1, 2)]);
    return rig;
  };
  const expectedResources = [{ resourceKey: A, entries: entriesOf(LINES_A.slice(0, 2)) }, { resourceKey: B, entries: null }];

  test('ahead of the first observation when the seal\'s event stands before it: in the lead, and the observations after it hold the new base', () => {
    const rig = base();
    const plan = rig.feed([[usageAt(10)]], [item(5, [SEAL], { rebase: true })]);
    assert.deepEqual(plan.lead.map(fact => [fact.kind, fact.at]), [['restatement', 5]]);
    assert.deepEqual(plan.after(0, 0), []);
    assert.deepEqual([...plan.heldAt(0, 0)], [[A, [1, 2]]], 'the usage after the seal holds the carried lines');
    assert.deepEqual(plan.lead[0].resources, expectedResources);
  });

  test('between observations, after the last one whose ordinal is not above the seal\'s, and the snapshot before it is as it was', () => {
    const rig = base();
    const plan = rig.feed([[usageAt(3), ...callOf(READ_A, 4, 5)], [usageAt(6), usageAt(12)]], [item(8, [SEAL], { rebase: true })]);
    assert.deepEqual(plan.lead, []);
    assert.deepEqual(plan.after(0, 2).map(fact => [fact.kind, fact.at]), [['completion', 5]]);
    assert.deepEqual(plan.after(1, 0).map(fact => [fact.kind, fact.at]), [['restatement', 8]], 'the usage at 6 is the last observation not above 8, the one at 12 is above it');
    assert.deepEqual(plan.after(1, 1), []);
    assert.deepEqual([...plan.heldAt(0, 0)], [[B, [1, 2, 3]]], 'a usage ahead of the seal is of the old base');
    assert.deepEqual([...plan.heldAt(1, 0)], [[B, [1, 2, 3]], [A, [1, 2, 3, 4, 5]]], 'a usage behind it, before the seal\'s item, still the old base plus the read');
    assert.deepEqual(plan.facts.map(fact => fact.kind), ['completion', 'restatement'], 'the facts stand in the order of their places');
  });

  test('after the last observation of the frame, and in a frame with no observation at all', () => {
    const rig = base();
    const tail = rig.feed([[usageAt(3)], [usageAt(6)]], [item(20, [SEAL], { rebase: true })]);
    assert.deepEqual(tail.lead, []);
    assert.deepEqual(tail.after(1, 0).map(fact => fact.kind), ['restatement']);
    assert.deepEqual([...tail.heldAt(1, 0)], [[B, [1, 2, 3]]], 'the snapshot of a usage ahead of the seal is the old base');
    const empty = base();
    const none = empty.feed([], [item(20, [SEAL], { rebase: true })]);
    assert.deepEqual(none.lead.map(fact => fact.kind), ['restatement']);
    assert.deepEqual(none.facts, none.lead);
    const behind = empty.feed([[usageAt(30)]]);
    assert.deepEqual([...behind.heldAt(0, 0)], [[A, [1, 2]]], 'a later frame holds what the seal left');
  });

  test('at the ordinal of its own event: after the observations of that event and ahead of the next', () => {
    const rig = base();
    const plan = rig.feed([[usageAt(5), usageAt(5)], [usageAt(9)]], [item(5, [SEAL], { rebase: true })]);
    assert.deepEqual(plan.after(0, 1).map(fact => fact.kind), ['restatement']);
    assert.deepEqual([...plan.heldAt(0, 0)], [[B, [1, 2, 3]]]);
    assert.deepEqual([...plan.heldAt(1, 0)], [[A, [1, 2]]]);
  });
});

describe('the retained tail', () => {
  test('the first call after the carrier folds into the new base in the order of the log: a call of the sealed range, behind it in the log, is no part of what the carrier carries', () => {
    const rig = sessionOf({ files: ALL });
    rig.feed([callOf(READ_B, 1, 2)]);
    const plan = rig.feed([callOf(READ_D, 8, 9), [usageAt(10)]], [item(5, [source(wrote(A, LINES_A.slice(0, 2)))], { rebase: true })]);
    assert.deepEqual([...plan.heldAt(1, 0)], [[A, [1, 2]], [D, [1, 2]]], 'the carrier\'s lines, then what the call after it read');
    assert.deepEqual([...rig.view().heldPaths().keys()].sort(), [A, D]);
  });
});

describe('a source of a shape the fold cannot read, at a seal', () => {
  const GOOD = () => source(wrote(C, LINES_C));
  const BAD = {
    'a source that is no object': 'carrier',
    'paths that are no array': { kind: 'x', paths: {} },
    'an entry without a string path': source({ displayPath: A, write: rows(LINES_A) }),
    'an entry whose path is the empty string': source({ path: '', displayPath: A, write: rows(LINES_A) }),
    'a write entry that is no [number, string]': source({ path: A, write: [[1, 7]] }),
    'a withdraw that is no list of numbers': source({ path: A, write: rows(LINES_A), withdraw: ['1'] }),
    'an omit that is no list of numbers': source({ path: A, write: rows(LINES_A), omit: 'all' }),
    'a removed that is no list of strings': { ...source(wrote(A, LINES_A)), removed: [1] },
    'skills of no shape': { ...source(wrote(A, LINES_A)), skills: 'tdd' },
    'a source of the kind and nothing else': { kind: 'session-watcher-inner-seal' },
    'a source with a sound entry and an unsound one': source(wrote(A, LINES_A), { path: B, write: 'lines' }),
  };

  for (const [label, bad] of Object.entries(BAD)) {
    test(`${label}: nothing of it is held or shown, the source beside it is, and nothing throws`, () => {
      const rig = sessionOf({ files: ALL });
      rig.feed([callOf(READ_A, 1, 2), callOf(READ_B, 3, 4)]);
      const plan = rig.feed([[usageAt(5)]], [item(5, [bad, GOOD()], { rebase: true })]);
      assert.deepEqual([...rig.view().heldPaths()], [[C, [1, 2]]], 'the new base is the good source alone');
      assert.deepEqual(rig.view().shownOf(C, shown(LINES_C)), [true, true]);
      assert.deepEqual(rig.view().shownOf(A, shown(LINES_A)), [false, false, false, false, false]);
      assert.deepEqual(plan.diagnostics.map(({ scope, code }) => [scope, code]), [['surface-projection', 'carrier_source_unrecognized']]);
      assert.deepEqual(restatementsOf(plan).map(fact => fact.resources.map(resource => resource.resourceKey)), [[A, B, C]]);
    });
  }

  test('a bad source ahead of a good one leaves the good one as it would have been alone', () => {
    const alone = sessionOf({ files: ALL });
    alone.feed([[usageAt(1)]], [item(1, [source(wrote(A, LINES_A, { withdraw: [1] }))], { rebase: true })]);
    const beside = sessionOf({ files: ALL });
    beside.feed([[usageAt(1)]], [item(1, [{ paths: [{ path: A, write: [[1, 'ignored']] }, 5] }, source(wrote(A, LINES_A, { withdraw: [1] }))], { rebase: true })]);
    assert.deepEqual(heldOf(beside.view()), heldOf(alone.view()));
  });
});

describe('the calls that carry no record, or one that cannot be read', () => {
  test('a call with no record and a call with a record this version cannot read are matched again, and a seal after them is the chain, whatever they held', () => {
    const records = new Map([['1:1:b', { v: 99, effects: 'broken' }]]);
    const rig = sessionOf({ files: ALL, recall: toolUseId => records.get(toolUseId) ?? null });
    const plan = rig.feed([callOf(READ_A, 1, 2), callOf(READ_B, 3, 4)]);
    assert.equal(plan.facts.length, 2);
    rig.feed([[usageAt(5)]], [item(5, [source(wrote(C, LINES_C))], { rebase: true })]);
    assert.deepEqual([...rig.view().heldPaths()], [[C, [1, 2]]]);
  });
});

describe('a surface that cannot be read', () => {
  test('is no base to restate over: no restatement is stated after it, the lines go on being folded, and only the epoch boundary reads the surface again', () => {
    const rig = sessionOf({ files: ALL });
    rig.feed([callOf(READ_A, 1, 2)]);
    const first = rig.feed([[usageAt(3)]], [item(3, [source(wrote(C, LINES_C))], { rebase: true })]);
    assert.equal(restatementsOf(first).length, 1, 'known until the item that says otherwise');
    const lost = rig.feed([[usageAt(4)]], [{ at: 4, unknown: true }]);
    assert.equal(lost.view, UNKNOWN_VIEW);
    const behind = rig.feed([callOf(READ_B, 5, 6), [usageAt(7)]], [item(6, [source(wrote(D, LINES_D))], { rebase: true })]);
    assert.equal(behind.view, UNKNOWN_VIEW, 'the surface stays unreadable for the epoch');
    assert.deepEqual(restatementsOf(behind), [], 'no base to restate over');
    assert.deepEqual(behind.facts.map(fact => fact.kind), ['completion'], 'the calls are attributed as they were');
    assert.deepEqual([...behind.heldAt(1, 0)], [[C, [1, 2]], [B, [1, 2, 3]]], 'and hold what the seal before the loss left, and what the call added; the seal behind the loss changed nothing');
    const again = rig.feed([[boundaryAt(8)], [usageAt(9)]]);
    assert.equal(again.view.known, true, 'the epoch boundary resets it');
    const next = rig.feed([[usageAt(10)]], [{ at: 10, unknown: true }]);
    assert.equal(next.view, UNKNOWN_VIEW, 'the new epoch states it unreadable again');
    assert.equal(rig.view(), UNKNOWN_VIEW);
  });
});

// ── The calls and the carriers of a real DSH log ─────────────────────────────

const USAGE = { inputTokens: 5, outputTokens: 80, totalTokens: 9_725, cacheReadTokens: 9_600, cacheWriteTokens: 40 };
const NEW_A = ['export const alpha = 10;', ...LINES_A.slice(1, 4), 'export const omega = 99;'];

const readCall = (callId, step, file) => assistantMessage({ turn: 1, step, toolCalls: [{ id: callId, name: 'read', arguments: JSON.stringify({ file_path: file }) }], usage: USAGE });
const carrierOver = (events, paths) => innerSealCarrier({
  sourceEventSeqs: events.map(event => event.seq), slots: [{ seqs: [] }], changes: { paths },
});

/** The Attribution Records a log's frames keep, as the Store keeps them: by their JSON, the first write of a call staying. */
function recordStore() {
  const kept = new Map();
  return {
    recall: toolUseId => kept.get(toolUseId) ?? null,
    get size() { return kept.size; },
    keep(plan) {
      for (const { toolUseId, record } of plan.records) if (!kept.has(toolUseId)) kept.set(toolUseId, JSON.parse(JSON.stringify(record)));
    },
  };
}

const driverOf = kit => createDshSourceDriver({ sessionId: 'session-rebase', onDiagnostics: () => {}, ...(kit === null ? {} : { surface: createSurfaceFacts(kit) }) });

/** The frames of the log fed one event at a time after its first, over one surface projection that keeps the records it states. */
function live(events, files = ALL) {
  const store = recordStore();
  const { rig } = sessionOf({ files, recall: store.recall });
  const projection = createSurfaceProjection({
    scope: 'session-watcher', interpreter: rig.interpreter, skillPayload: null, sessionCwd: CWD, recall: store.recall,
  });
  const driver = driverOf(SURFACE_KIT);
  const stage = (frame) => {
    const plan = projection.stage(frame);
    store.keep(plan);
    plan.commit();
    return plan;
  };
  const frames = [driver.install(events.slice(0, 1))];
  driver.drain();
  const plans = [stage(frames[0])];
  for (const event of events.slice(1)) {
    const frame = driver.feed(event);
    if (frame !== null) {
      frames.push(frame);
      plans.push(stage(frame));
    }
  }
  return { projection, store, frames, plans };
}

/** What a view answers, as a value: the held lines, the skills and the proof of the lines asked, by file. */
function answersOf(view, asked) {
  return {
    known: view.known,
    held: heldOf(view),
    skills: [...view.heldSkills()],
    shown: asked.map(([path, lines]) => [path, view.shownOf(path, shown(lines))]),
  };
}

describe('a log read as it is written and read cold', NEEDS_CHECKOUT, () => {
  // A read of A and of B, a carrier that replaces them and writes other lines of A, then a read of C and of A again in the same epoch.
  function logOf() {
    const open = userMessage({ text: 'ask' });
    const load = loadReads({
      files: [{
        path: C, ranges: [{ offset: 1, limit: 2 }], text: `${C} (total lines: 2)\n1: ${LINES_C[0]}\n2: ${LINES_C[1]}\n`,
        totalLines: 2, windows: [{ offset: 1, lines: shown(LINES_C) }],
      }],
    });
    const callA = readCall('a', 1, 'src/a.js');
    const resultA = toolResult({ callId: 'a', step: 1, text: readResultText(A, LINES_A) });
    const callB = readCall('b', 2, 'src/b.js');
    const resultB = toolResult({ callId: 'b', step: 2, text: readResultText(B, LINES_B) });
    const seal = carrierOver([callA, resultA, callB, resultB], [
      { path: A, displayPath: A, totalLines: NEW_A.length, state: 'readable', write: rows(NEW_A) },
    ]);
    const callD = readCall('d', 3, 'src/d.js');
    const resultD = toolResult({ callId: 'd', step: 3, text: readResultText(D, LINES_D) });
    const callA2 = readCall('a2', 4, 'src/a.js');
    const resultA2 = toolResult({ callId: 'a2', step: 4, text: readResultText(A, LINES_A) });
    return sessionLog([open, load, callA, resultA, callB, resultB, seal, callD, resultD, callA2, resultA2]);
  }
  const ASKED = [[A, LINES_A], [A, NEW_A], [B, LINES_B], [C, LINES_C], [D, LINES_D]];
  // A disk none of whose files is what the calls of the log read: a cold run that matched the calls afresh would hold other lines, and only one that recalls the records the live run kept holds what it held.
  const OTHER_DISK = {
    [A]: textOf(NEW_A), [B]: textOf(['other one', 'other two', 'other three']), [C]: textOf(['other c1', 'other c2']), [D]: textOf(['other d1', 'other d2']),
  };

  function cold(events, store, files = ALL) {
    const { rig } = sessionOf({ files });
    const projection = createSurfaceProjection({
      scope: 'session-watcher', interpreter: rig.interpreter, skillPayload: null, sessionCwd: CWD, recall: store.recall,
    });
    const frame = driverOf(SURFACE_KIT).install(events);
    projection.stage(frame).commit();
    return { projection, frame };
  }

  test('hold the same lines, skills and proof, the seal included, and the live frame of the seal was a rewind', () => {
    const events = logOf();
    const liveRun = live(events);
    assert.deepEqual(liveRun.frames.map(frame => frame.transition), ['replace', 'append', 'append', 'append', 'append', 'append', 'rewind', 'append', 'append', 'append', 'append']);
    assert.ok(liveRun.store.size > 0, 'the live run kept the records of its calls');
    const coldRun = cold(events, liveRun.store, OTHER_DISK);
    assert.equal(coldRun.frame.transition, 'replace');
    const answers = answersOf(liveRun.projection.current(), ASKED);
    assert.deepEqual(answersOf(coldRun.projection.current(), ASKED), answers, 'over another disk, the records are what the cold run holds');
    assert.notDeepEqual(answersOf(cold(events, recordStore(), OTHER_DISK).projection.current(), ASKED), answers, 'and with no record over that disk it holds other lines');
    // The run did rebase: the carrier's lines and the load's are held, and what the sealed reads held of B is not.
    assert.deepEqual(answers.held.map(([path]) => path), [A, C, D]);
    // A was reread after the seal, which proves its lines as the read returned them; the carrier's text of A is proven where it agrees with them.
    assert.deepEqual(answers.shown.map(([, proof]) => proof), [
      [true, true, true, true, true], [false, true, true, true, false], [false, false, false], [true, true], [true, true],
    ]);
  });

  test('also at every prefix: a log cut after each event holds what the same events fed one at a time held there', () => {
    const events = logOf();
    const store = live(events).store;
    for (let end = 2; end <= events.length; end += 1) {
      const prefix = events.slice(0, end);
      const liveRun = live(prefix);
      assert.deepEqual(answersOf(cold(prefix, store, OTHER_DISK).projection.current(), ASKED), answersOf(liveRun.projection.current(), ASKED), `${end} events`);
    }
  });
});

describe('a replacement that takes the original reads off the surface, over a real DSH log', NEEDS_CHECKOUT, () => {
  // A replacement of a plugin's, no seal and no pruner, that carries no source: the surface before it and after it holds none.
  const replacing = (cited, { first = cited[0], last = cited.at(-1) } = {}) => ({
    ...userMessage({ text: 'note', kind: 'plugin-note' }),
    surfaceOp: { op: 'replace', startSeq: first.seq, endSeq: last.seq },
    sourceEventSeqs: cited.map(event => event.seq),
  });
  const readsOf = () => {
    const callA = readCall('a', 1, 'src/a.js');
    const resultA = toolResult({ callId: 'a', step: 1, text: readResultText(A, LINES_A) });
    const callB = readCall('b', 2, 'src/b.js');
    const resultB = toolResult({ callId: 'b', step: 2, text: readResultText(B, LINES_B) });
    return [callA, resultA, callB, resultB];
  };
  const ASKED = [[A, LINES_A], [B, LINES_B]];

  test('the reads it took off take the proof they gave with them, the lines held stay as the reads left them, and no restatement is stated', () => {
    const open = userMessage({ text: 'ask' });
    const reads = readsOf();
    const note = replacing(reads);
    const events = sessionLog([open, ...reads, note]);
    const before = live(events.slice(0, -1));
    assert.deepEqual(answersOf(before.projection.current(), ASKED).shown.map(([, proof]) => proof), [[true, true, true, true, true], [true, true, true]]);
    const after = live(events);
    const answers = answersOf(after.projection.current(), ASKED);
    assert.deepEqual(answers.shown.map(([, proof]) => proof), [[false, false, false, false, false], [false, false, false]]);
    assert.deepEqual(answers.held, answersOf(before.projection.current(), ASKED).held, 'what is held is not restated');
    assert.deepEqual(after.plans.flatMap(restatementsOf), []);
  });

  test('one that took off no call and no result leaves the proof of the reads standing', () => {
    const open = userMessage({ text: 'ask' });
    const reads = readsOf();
    const later = userMessage({ text: 'more' });
    const note = replacing([later]);
    const events = sessionLog([open, ...reads, later, note]);
    const answers = answersOf(live(events).projection.current(), ASKED);
    assert.deepEqual(answers.shown.map(([, proof]) => proof), [[true, true, true, true, true], [true, true, true]]);
  });
});

describe('a surface the host cannot fold, over a real DSH log', NEEDS_CHECKOUT, () => {
  test('after the seal that the fold found it unreadable at, the view is unknown, no restatement is stated, and the calls go on being attributed', () => {
    const open = userMessage({ text: 'ask' });
    const callA = readCall('a', 1, 'src/a.js');
    const resultA = toolResult({ callId: 'a', step: 1, text: readResultText(A, LINES_A) });
    const sealOne = carrierOver([callA, resultA], [{ path: B, displayPath: B, totalLines: LINES_B.length, state: 'readable', write: rows(LINES_B) }]);
    const callB = readCall('b', 2, 'src/b.js');
    const resultB = toolResult({ callId: 'b', step: 2, text: readResultText(B, LINES_B) });
    const image = imageMessage({ images: 1 });
    const offload = imageOffload({ targets: [{ seq: image.seq, imageIndexes: [0] }] });
    const sealTwo = carrierOver([callB, resultB], [{ path: D, displayPath: D, totalLines: LINES_D.length, state: 'readable', write: rows(LINES_D) }]);
    const callD = readCall('d', 3, 'src/d.js');
    const resultD = toolResult({ callId: 'd', step: 3, text: readResultText(D, LINES_D) });
    const events = sessionLog([open, callA, resultA, sealOne, callB, resultB, image, offload, sealTwo, callD, resultD]);
    const kit = { ...SURFACE_KIT, projections: [] };
    const { rig } = sessionOf({ files: ALL });
    const projection = createSurfaceProjection({ scope: 'session-watcher', interpreter: rig.interpreter, skillPayload: null, sessionCwd: CWD, recall: () => null });
    const driver = driverOf(kit);
    const plans = [];
    const first = driver.install(events.slice(0, 1));
    driver.drain();
    plans.push(projection.stage(first));
    plans[0].commit();
    for (const event of events.slice(1)) {
      const frame = driver.feed(event);
      if (frame === null) continue;
      const plan = projection.stage(frame);
      plan.commit();
      plans.push({ frame, plan });
    }
    const [sealFrame] = plans.filter(entry => entry.frame?.surface?.some(fact => fact.rebase === true)).slice(0, 1);
    assert.equal(restatementsOf(sealFrame.plan).length, 1, 'the first seal, found known');
    const lostFrame = plans.find(entry => entry.frame?.surface?.some(fact => fact.unknown === true));
    assert.ok(lostFrame, 'a frame states the surface unreadable');
    assert.equal(lostFrame.plan.view, UNKNOWN_VIEW);
    assert.deepEqual(restatementsOf(lostFrame.plan).map(fact => fact.at), [sealFrame.frame.surface.find(fact => fact.rebase === true).at], 'the rewind that carries the loss takes the open epoch again, the first seal with it, and the second seal is not stated');
    const last = plans.at(-1).plan;
    assert.equal(last.view, UNKNOWN_VIEW, 'it stays unreadable behind it');
    assert.equal(last.facts.filter(fact => fact.kind === 'completion').length, 1, 'the call after the loss is attributed');
    assert.equal(projection.current(), UNKNOWN_VIEW);
  });
});

// ── What a rewind and a rebuild hold of a log without the host ───────────────

describe('the frames of the projection by hand: a rewind takes the open epoch again, rebase and all', () => {
  test('a rewind frame that carries the batches and the items of the open epoch ends in the view the frames one at a time did', () => {
    const items = [item(3, [source(wrote(A, LINES_A.slice(0, 3)))], { rebase: true }), item(9, [source(wrote(A, LINES_A.slice(0, 3))), source(wrote(B, LINES_B))], { rebase: true })];
    const batches = [callOf(READ_D, 1, 2), [usageAt(3)], callOf(READ_A, 4, 5), [usageAt(6)]];
    const stepwise = sessionOf({ files: ALL });
    stepwise.feed(batches.slice(0, 2), items.slice(0, 1));
    stepwise.feed(batches.slice(2), items.slice(1));
    const rewound = sessionOf({ files: ALL });
    rewound.feed(batches.slice(0, 2), items.slice(0, 1));
    rewound.feed(batches, items, { transition: 'rewind' });
    const asked = [[A, LINES_A], [B, LINES_B], [D, LINES_D]];
    assert.deepEqual(answersOf(rewound.view(), asked), answersOf(stepwise.view(), asked));
  });

  test('a read of the reduced facts shows the state of the open epoch alone: epochs before the rewind\'s first observation are not projected again', () => {
    const rig = sessionOf({ files: ALL });
    rig.feed([callOf(READ_D, 1, 2), [boundaryAt(3)]]);
    rig.feed([callOf(READ_B, 4, 5)]);
    rig.feed([callOf(READ_B, 4, 5)], [], { transition: 'rewind' });
    assert.deepEqual([...rig.view().heldPaths().keys()], [B]);
  });
});
