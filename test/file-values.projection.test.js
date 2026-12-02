// The per-point file values a Measurement Projection states, over the real matcher, interpreter and valuation and a
// working tree a test edits between calls: what each `file-values` record holds, which files it names, and the baseline
// the Engine reads off them. Texts and token counts are written out; with MODEL's pair a token is four ASCII characters,
// and the Engine's cache ratio of ten (`makeEngine`) prices every interval.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';

import { createDshMeasurementProjection } from '../lib/harness/dsh/measurement-projection.js';
import { FILE_FILL_THRESHOLDS } from '../lib/constants.js';
import {
  MODEL, OTHER_MODEL, dshObservations, dshRig, editableTree, makeEngine, readResultText, resolveModelPolicy, watchedTree,
} from './helpers/attribution-fixtures.js';

const F = '/repo/src/f.js';
const G = '/repo/src/g.js';
const S = '/repo/src/s.js';
const text = lines => `${lines.join('\n')}\n`;

// A Projection with the valuation over the tree a test edits, and the calls it makes: `read` completes a whole or
// partial read of a file and `edit` an edit of one, `usage` closes a step and answers the records the Projection states
// for it. `frameCtx` is what every observation is projected under, where a test keeps or recalls Attribution Records; `onDiagnostic`
// takes what the valuation reports beside `symbols`.
function sessionOf(files, { symbols = null, onDiagnostic, tree = editableTree(files), frameCtx, readings } = {}) {
  const rig = dshRig({ workingTree: tree.workingTree, symbols, onDiagnostic });
  const projection = createDshMeasurementProjection({
    cwd: '/repo', resolveModelPolicy, ...rig.interpreters, valueFiles: rig.valueFiles, readings,
  });
  let calls = 0;
  const records = [];
  const complete = (name, args, text, model) => {
    calls += 1;
    const { use, result } = dshObservations({ name, args, text, callId: `call_${calls}`, model });
    for (const observation of [use, result]) records.push(...projection.project(observation, frameCtx).records);
  };
  return {
    tree,
    records,
    set: next => tree.set(next),
    // A true epoch as the SessionWatcher takes it: the boundary, then the closed segment finished.
    epoch() {
      records.push(...projection.project({ type: 'epoch-boundary', sourceOrdinal: calls, provenance: 'harness' }, frameCtx).records);
      projection.finishSegment(null);
    },
    // The open epoch taken again from its start: the records it stated are gone and the calls are numbered from the
    // first again, so a call made again is the call it was.
    rewind() {
      projection.rewindEpoch();
      calls = 0;
      records.length = 0;
    },
    read(path, lines, { from = 1, to = lines.length, model = MODEL } = {}) {
      complete('read', { file_path: path, offset: from, limit: to - from + 1 }, readResultText(path, lines, { from, to }), model);
    },
    edit(path, before, after, { model = MODEL } = {}) {
      complete('edit', { file_path: path, old_string: before, new_string: after }, 'The file has been edited.', model);
    },
    // The `file-values` the usage states, or null where it states none.
    usage(id, { model = MODEL, stock = 100 } = {}) {
      const { records: stated } = projection.project({
        type: 'usage', messageId: id, model, timestamp: 1, provenance: 'assistant', sourceOrdinal: calls,
        usage: { input: 0, output: 1, cacheRead: stock, cacheWrite: 0 },
      }, frameCtx);
      records.push(...stated);
      return stated.find(record => record.type === 'file-values')?.values ?? null;
    },
  };
}

const valuesOf = (resourceKey, R, S = R, B = S, A = B) => ({ resourceKey, R, S, B, A });
// A structure model's items, as a port hands them out.
const code = (lines, ...bodies) => ({ lines, lowPriority: false, head: false, bodies });
const head = (lines, ...bodies) => ({ lines, lowPriority: false, head: true, bodies });

// The cache ratio `makeEngine` prices with, and the reads of its Engine a test compares with what it works out itself.
const CACHE_RATIO = 10;
const residentOf = (engine, path) => engine.getBucketData().paths.find(row => row.path === path)?.tokens;
const bDefaultsOf = engine => engine.getHistory().map(point => point.bDefault);
const gBarOf = engine => engine.getHandoffMeasurement().measurement.gBar;
function near(actual, expected, message) {
  assert.ok(Math.abs(actual - expected) < 1e-9, `${message ?? 'value'}: ${actual} is not ${expected}`);
}

describe('the values a point states of the files its effects touched', () => {
  test('lines the file has moved are valued where they are now, in the point of the effect that moved them and only for the file it touched, and the baseline takes the change in that point', () => {
    const session = sessionOf({ [F]: text(['a1', 'a2', 'a3', 'a4']), [G]: text(['g1', 'g2']) });
    const stocks = [1000, 1500, 2000, 2500, 3000];
    const cuts = [];
    const usage = (id, stock) => {
      const stated = session.usage(id, { stock });
      cuts.push(session.records.length);
      return stated;
    };
    session.read(F, ['a1', 'a2', 'a3', 'a4']);
    // '/repo/src/f.js (total lines: 4)\n1: a1\n2: a2\n3: a3\n4: a4' is 31 + 4 * 5 + 4 = 55 characters.
    assert.deepEqual(usage('u1', stocks[0]), [valuesOf(F, 55 / 4)]);

    session.set({ [F]: text(['n1', 'n2', 'a1', 'a2', 'a3', 'a4']), [G]: text(['g1', 'g2']) });
    session.read(G, ['g1', 'g2']);
    // The disk has changed under F, but no effect touched it: the point states G alone.
    // '/repo/src/g.js (total lines: 2)\n1: g1\n2: g2' is 31 + 2 * 5 + 2 = 43 characters.
    assert.deepEqual(usage('u2', stocks[1]), [valuesOf(G, 43 / 4)]);

    session.read(F, ['n1', 'n2', 'a1', 'a2', 'a3', 'a4'], { from: 1, to: 2 });
    // The four lines read before are held now at 3 to 6, with the two read: 31 + 6 * 5 + 6 = 67 characters.
    assert.deepEqual(usage('u3', stocks[2]), [valuesOf(F, 67 / 4)]);

    // Four lines more above them: the six held lines are at 5 to 10 and the two read again are lines 5 and 6, of the same
    // length as before, so the entries F holds weigh what they did. The header, whose count now has two digits, and the
    // row of line 10 are a character longer each: 32 + 5 * 5 + 6 + 6 = 69 characters.
    const shifted = ['m1', 'm2', 'm3', 'm4', 'n1', 'n2', 'a1', 'a2', 'a3', 'a4'];
    session.set({ [F]: text(shifted), [G]: text(['g1', 'g2']) });
    session.read(F, shifted, { from: 5, to: 6 });
    assert.deepEqual(usage('u4', stocks[3]), [valuesOf(F, 69 / 4)]);
    assert.equal(usage('u5', stocks[4]), null);

    // The Engine takes the records a point at a time, and reads the resident total of F after each.
    const engine = makeEngine();
    const resident = [];
    let from = 0;
    for (const cut of cuts) {
      engine.ingest(session.records.slice(from, cut));
      from = cut;
      resident.push(residentOf(engine, F));
    }
    // The resident total of F is 2.5 up at u3 and as it was at u4. Every estimate of F and G is above the rows held, whose
    // total each file counts at: F's four rows of five characters, then six, and G's two rows of five.
    assert.deepEqual(resident, [5, 5, 7.5, 7.5, 7.5]);
    assert.equal(residentOf(engine, G), 2.5);
    // The first stock less F's four rows, held before it.
    const dead = 1000 - 5;
    const baselines = [dead + 5, dead + 5 + 2.5, dead + 7.5 + 2.5, dead + 7.5 + 2.5, dead + 7.5 + 2.5];
    assert.deepEqual(bDefaultsOf(engine), baselines);

    // What grew outside the baseline in each interval is the stock's 500 less the signed change of what the point took in:
    // G entering with 2.5, then F's 2.5, then nothing, as the resident total of F does not move at u4. An interval is priced
    // at the baseline of its left point and at the rate the intervals before it left.
    const rates = [];
    let sum = 0;
    [500 - 2.5, 500 - 2.5, 500, 500].forEach((net, index) => {
      sum += net;
      rates.push(sum / (index + 1));
    });
    const phases = [0, 0];
    rates.slice(0, 3).forEach((rate, index) => {
      phases.push(phases[index + 1] + Math.sqrt(rate / (2 * CACHE_RATIO * baselines[index + 1])));
    });
    engine.getHistory().forEach((point, index) => near(point.u, phases[index], `the phase at u${index + 1}`));
    assert.equal(gBarOf(engine), rates[3]);
  });

  test('a file read again with content that changed under the lines it held is valued as the disk has it now', () => {
    const session = sessionOf({ [F]: text(['aa', 'bb']) });
    session.read(F, ['aa', 'bb']);
    // '/repo/src/f.js (total lines: 2)\n1: aa\n2: bb' is 43 characters.
    assert.deepEqual(session.usage('u1'), [valuesOf(F, 43 / 4)]);

    session.set({ [F]: text(['aa', '一二三四']) });
    session.read(F, ['aa', '一二三四'], { from: 2, to: 2 });
    // Line 2 is now 4 CJK characters, 2 to the token, and the 41 other characters 4 to the token.
    assert.deepEqual(session.usage('u2'), [valuesOf(F, 41 / 4 + 4 / 2)]);
  });

  test('the file read after another function of it is valued by the fill of its structure over the lines held, which takes each function whole here, and each tier\'s baseline takes the rows the point holds of it', () => {
    const lines = ['function x() {', '  return 1;', '}', '', 'function y() {', '  return 2;', '}'];
    const symbols = { supports: ext => ext === '.js', extract: () => [head([1, 3], [code([2])]), head([5, 7], [code([6])])] };
    assert.ok('2:   return 1;'.length <= FILE_FILL_THRESHOLDS.R, 'a body\'s one statement fits R');
    const session = sessionOf({ [S]: text(lines) }, { symbols });
    session.read(S, lines, { from: 1, to: 3 });
    // Every tier: '/repo/src/s.js (total lines: 7)' and the rows 1 to 3 are 31 + 17 + 14 + 4 + 3 = 69 characters.
    assert.deepEqual(session.usage('u1', { stock: 1000 }), [valuesOf(S, 69 / 4)]);

    session.read(S, lines, { from: 5, to: 7 });
    // Rows 1 to 3, '--' and rows 5 to 7 are 31 + 72 + 7 = 110 characters; the blank line 4 is not held.
    assert.deepEqual(session.usage('u2', { stock: 1500 }), [valuesOf(S, 110 / 4)]);
    assert.equal(session.usage('u3', { stock: 2000 }), null);

    const engine = makeEngine();
    engine.ingest(session.records);
    // The first stock less the rows 1 to 3 held before it: 17 + 14 + 4 = 35 characters.
    const dead = 1000 - 35 / 4;
    assert.equal(engine.getBucketData().dead, dead);
    // Rows 1 to 3 are 35 characters and the rows 5 to 7 the same 35 more, so the file holds 70 characters of rows after the
    // second read, 17.5 tokens; the estimates of every tier above stand over them, the header included, so each tier counts
    // the rows held.
    assert.equal(residentOf(engine, S), 70 / 4);
    for (const tier of ['R', 'S', 'B', 'A']) {
      engine.applyScores({ [S]: tier });
      assert.deepEqual(bDefaultsOf(engine), [dead + 35 / 4, dead + 70 / 4, dead + 70 / 4], tier);
      // The interval into the second point grew by 500 less the 35 / 4 more rows counted; the third point is priced at the
      // second point's baseline and at that rate.
      const rate = 500 - 35 / 4;
      assert.equal(gBarOf(engine), (rate + 500) / 2, tier);
      near(engine.getHistory()[2].u, Math.sqrt(rate / (2 * CACHE_RATIO * (dead + 70 / 4))), `${tier}: the phase at u3`);
    }
  });
});

describe('a file whose tree could not be had at its point', () => {
  // R fits the function or the first comment, not both. The tree takes the function first; without it, the first comment comes first.
  const LINES = [...Array.from({ length: 4 }, () => `// ${'c'.repeat(40)}`), 'function a() { return 1; }'];
  const MODEL_OF_LINES = [...[1, 2, 3, 4].map(line => ({ lines: [line], lowPriority: true, head: false, bodies: [] })), code([5])];
  const rows = LINES.map((line, index) => `${index + 1}: ${line}`);
  const rendered = (path, numbers) => {
    const parts = [`${path} (total lines: 5)`];
    numbers.forEach((number, index) => {
      if (index > 0 && numbers[index - 1] !== number - 1) parts.push('--');
      parts.push(rows[number - 1]);
    });
    return parts.join('\n').length / 4;
  };
  const held = rows.join('').length / 4;
  // The port faults on the first tree it is asked for and gives every later one.
  const flakyPort = () => {
    let asked = 0;
    return {
      supports: ext => ext === '.js',
      extract() {
        asked += 1;
        if (asked === 1) throw new Error('injected symbol extraction fault');
        return MODEL_OF_LINES;
      },
    };
  };

  test('is valued as a file with no tree with a report, the next point that touches it asks for the tree again and values R by it, and a point that does not touch it keeps the reading', () => {
    const truncated = [1];
    const byTree = [5];
    assert.ok(rendered(F, truncated) < held && rendered(F, byTree) < held, 'precondition: both stand under the rows held');
    const reported = [];
    const session = sessionOf({ [F]: text(LINES), [G]: text(LINES) }, { symbols: flakyPort(), onDiagnostic: entry => reported.push(entry) });
    session.read(F, LINES);
    const [first] = session.usage('u1', { stock: 1000 });
    assert.equal(first.resourceKey, F);
    assert.equal(first.R, rendered(F, truncated), 'the point of the fault values F as a file with no tree');
    assert.deepEqual(reported, [{ scope: 'file-valuation', code: 'tree_unavailable', message: `${F}: injected symbol extraction fault` }]);

    session.read(G, LINES);
    const [second] = session.usage('u2', { stock: 1500 });
    assert.equal(second.resourceKey, G, 'F is not touched, so the point states G alone');
    assert.equal(second.R, rendered(G, byTree), 'G has its tree');

    session.read(F, LINES, { from: 5, to: 5 });
    const [third] = session.usage('u3', { stock: 2000 });
    assert.equal(third.resourceKey, F);
    assert.equal(third.R, rendered(F, byTree), 'touched again, F is valued through the tree');
    assert.equal(reported.length, 1);

    const engine = makeEngine();
    engine.ingest(session.records);
    const at = (tier) => {
      engine.applyScores({ [F]: tier });
      return bDefaultsOf(engine);
    };
    // A counts the rows held, which A's estimate stands over, so what R counts at a point is the rows held less its distance from A there.
    const [asR, asA] = [at('R'), at('A')];
    assert.deepEqual(asA.map((value, index) => held - (value - asR[index])), [first.R, first.R, third.R], 'the points before F was touched again keep the reading of the fault, and the point that took its tree reads by it');
  });
});

describe('a file read in two places at the thresholds the composition runs with', () => {
  // With no tree R fits two of the shorter numbered rows or one longer row.
  const payloadOf = (number, width) => `v${number}`.padEnd(width, 'x');
  const LINES = Array.from({ length: 99 }, (_, index) => (index + 1 < 50 ? payloadOf(index + 1, 61) : payloadOf(index + 1, 32)));
  const rowOf = number => `${number}: ${LINES[number - 1]}`;
  const HEADER = '/repo/src/f.js (total lines: 99)';
  const tokens = parts => parts.join('\n').length / 4;
  const range = (from, to) => Array.from({ length: to - from + 1 }, (_, index) => from + index);

  test('R follows the lines held across the two reads: the head of the union, not the first point\'s and not the sum', () => {
    const session = sessionOf({ [F]: text(LINES) });
    session.read(F, LINES, { from: 70, to: 99 });
    const [first] = session.usage('u1');
    assert.equal(first.R, tokens([HEADER, rowOf(70), rowOf(71)]));
    assert.equal(first.A, tokens([HEADER, ...range(70, 99).map(rowOf)]));

    session.read(F, LINES, { from: 10, to: 49 });
    const [second] = session.usage('u2');
    assert.equal(second.R, tokens([HEADER, rowOf(10)]));
    assert.equal(second.A, tokens([HEADER, ...range(10, 49).map(rowOf), '--', ...range(70, 99).map(rowOf)]));

    const only = sessionOf({ [F]: text(LINES) });
    only.read(F, LINES, { from: 10, to: 49 });
    const [earlier] = only.usage('u1');
    assert.equal(second.R, earlier.R, 'the earlier lines are the head whatever was read before them');
    assert.notEqual(second.R, first.R);
    assert.notEqual(second.R, first.R + earlier.R);
    assert.ok(first.R < first.A && second.R < second.A);
  });
});

describe('a rebuild of the same Source', () => {
  // The call log is what a store keeps of a live session: a record per call, without file text.
  const storeOf = () => {
    const kept = new Map();
    return {
      kept,
      live: { remember: (toolUseId, record) => { if (!kept.has(toolUseId)) kept.set(toolUseId, JSON.parse(JSON.stringify(record))); } },
      replay: { recall: toolUseId => (kept.has(toolUseId) ? JSON.parse(JSON.stringify(kept.get(toolUseId))) : null) },
    };
  };
  const FILES = { [F]: text(['a1', 'a2', 'a3', 'a4']), [G]: text(['g1', 'g2']) };
  const run = (session) => {
    session.read(F, ['a1', 'a2', 'a3', 'a4']);
    session.usage('u1');
    session.read(G, ['g1', 'g2']);
    session.read(F, ['a1', 'a2', 'a3', 'a4'], { from: 2, to: 3 });
    session.usage('u2');
    return session.records;
  };
  const kinds = (records, type) => records.filter(record => record.type === type);

  test('replaying the records over the disk the live run saw states the values the live run did, and matches nothing', () => {
    const store = storeOf();
    const liveTree = watchedTree(FILES);
    const live = run(sessionOf(FILES, { tree: liveTree, frameCtx: store.live }));
    assert.ok(liveTree.calls.resolve > 0, 'the live run matches the calls against the tree');
    assert.equal(store.kept.size, 3);

    const replayTree = watchedTree(FILES);
    const replayed = run(sessionOf(FILES, { tree: replayTree, frameCtx: store.replay }));
    assert.equal(replayTree.calls.resolve, 0, 'the records stand in for matching');
    assert.ok(replayTree.calls.stat > 0, 'the values are read from the disk');
    assert.equal(kinds(live, 'file-values').length, 2);
    assert.deepEqual(kinds(replayed, 'file-values'), kinds(live, 'file-values'));
    assert.deepEqual(kinds(replayed, 'effect'), kinds(live, 'effect'));
  });

  test('over a disk that has changed, the attribution stays and the values are those of the disk at the rebuild', () => {
    const store = storeOf();
    const live = run(sessionOf(FILES, { frameCtx: store.live }));

    // F has lost its last line and grown a longer second one since: the held keys are the recorded 1 to 4, of which 1 to 3 are
    // lines the file has now. '/repo/src/f.js (total lines: 3)\n1: a1\n2: zz22\n3: a3' is 31 + 5 + 7 + 5 + 3 = 51 characters.
    const changed = { ...FILES, [F]: text(['a1', 'zz22', 'a3']) };
    const replayed = run(sessionOf(changed, { frameCtx: store.replay }));
    assert.deepEqual(kinds(replayed, 'effect'), kinds(live, 'effect'), 'the attribution is the recorded one');
    const [first, second] = kinds(replayed, 'file-values').map(record => record.values);
    assert.deepEqual(first, [valuesOf(F, 51 / 4)]);
    assert.deepEqual(second, [valuesOf(G, 43 / 4), valuesOf(F, 51 / 4)]);
    assert.notDeepEqual(kinds(replayed, 'file-values'), kinds(live, 'file-values'));
  });
});

describe('the readings a rebuild takes again', () => {
  const FILES = { [F]: text(['a1', 'a2', 'a3', 'a4']), [G]: text(['g1', 'g2']) };
  // What a store keeps of a live session, which the same session also replays from: a call's record is kept at its first
  // pass and recalled at every later one.
  const recordsOf = () => {
    const kept = new Map();
    return {
      remember: (toolUseId, record) => { if (!kept.has(toolUseId)) kept.set(toolUseId, JSON.parse(JSON.stringify(record))); },
      recall: toolUseId => (kept.has(toolUseId) ? JSON.parse(JSON.stringify(kept.get(toolUseId))) : null),
    };
  };
  const stated = session => session.records.filter(record => record.type === 'file-values').map(record => record.values);
  // F read, a point, G read, a point: the values the points state are F's, then G's.
  const run = (session) => {
    session.read(F, ['a1', 'a2', 'a3', 'a4']);
    session.usage('u1');
    session.read(G, ['g1', 'g2']);
    session.usage('u2');
    return stated(session);
  };
  // '/repo/src/f.js (total lines: 4)\n1: a1\n2: a2\n3: a3\n4: a4' is 55 characters, g.js's 43.
  const FIRST_PASS = [[valuesOf(F, 55 / 4)], [valuesOf(G, 43 / 4)]];

  test('a rewind in place states the values of the first pass over a disk that has changed since, the files it reads again being the files of the same calls', () => {
    const session = sessionOf(FILES, { frameCtx: recordsOf() });
    assert.deepEqual(run(session), FIRST_PASS);

    session.set({ [F]: text(['a1', 'a2', 'a3', 'a4', 'a5', 'a6']), [G]: text(['g1']) });
    session.rewind();
    assert.deepEqual(run(session), FIRST_PASS);
  });

  test('a Projection built after another over the same readings states the values of the first one, and reads the disk for a call the readings lack, keeping that reading for the next rebuild', () => {
    const readings = new Map();
    const frameCtx = recordsOf();
    const first = sessionOf(FILES, { frameCtx, readings });
    assert.deepEqual(run(first), FIRST_PASS);

    // The files read since have grown longer. The second Projection takes the calls of the first and one more, a read of a
    // third file.
    const grown = { [F]: text(['a1 grown', 'a2 grown', 'a3 grown', 'a4 grown']), [G]: text(['g1 grown', 'g2 grown']), [S]: text(['s1']) };
    const second = sessionOf(grown, { frameCtx, readings });
    second.read(F, ['a1', 'a2', 'a3', 'a4']);
    second.usage('u1');
    second.read(G, ['g1', 'g2']);
    second.read(S, ['s1']);
    // '/repo/src/s.js (total lines: 1)\n1: s1' is 31 + 5 + 1 = 37 characters.
    second.usage('u2');
    assert.deepEqual(stated(second), [[valuesOf(F, 55 / 4)], [valuesOf(G, 43 / 4), valuesOf(S, 37 / 4)]]);

    second.set({ [F]: text(['a1']), [G]: text(['g1']), [S]: text(['s1', 's2']) });
    second.rewind();
    second.read(F, ['a1', 'a2', 'a3', 'a4']);
    second.usage('u1');
    second.read(G, ['g1', 'g2']);
    second.read(S, ['s1']);
    second.usage('u2');
    assert.deepEqual(stated(second), [[valuesOf(F, 55 / 4)], [valuesOf(G, 43 / 4), valuesOf(S, 37 / 4)]]);
  });

  test('every epoch a replace projects again takes the readings of its own points, an epoch boundary and the segment it closes leaving the readings of the epochs before', () => {
    const readings = new Map();
    const frameCtx = recordsOf();
    const play = (session) => {
      session.read(F, ['a1', 'a2', 'a3', 'a4']);
      session.usage('u1');
      session.epoch();
      session.read(G, ['g1', 'g2']);
      session.usage('u2');
      return stated(session);
    };
    assert.deepEqual(play(sessionOf(FILES, { frameCtx, readings })), FIRST_PASS);

    const grown = { [F]: text(['a1 grown', 'a2 grown', 'a3 grown', 'a4 grown']), [G]: text(['g1 grown', 'g2 grown']) };
    assert.deepEqual(play(sessionOf(grown, { frameCtx, readings })), FIRST_PASS);
    assert.notDeepEqual(play(sessionOf(grown, { frameCtx, readings: new Map() })), FIRST_PASS, 'precondition: the grown disk is worth more');
  });

  test('the values of a point keep the order its files were first touched in, a file read now ahead of one whose reading is kept', () => {
    const readings = new Map();
    const first = sessionOf(FILES, { frameCtx: recordsOf(), readings });
    first.read(F, ['a1', 'a2', 'a3', 'a4']);
    first.read(G, ['g1', 'g2']);
    first.usage('u1');

    const second = sessionOf({ ...FILES, [S]: text(['s1']) }, { frameCtx: recordsOf(), readings });
    second.read(S, ['s1']);
    second.read(G, ['g1', 'g2']);
    assert.deepEqual(second.usage('u1'), [valuesOf(S, 37 / 4), valuesOf(G, 43 / 4)]);
  });

  test('a point left out takes the reading it had for the files only its interval touched, and the reading of the last effect for a file two calls touched', () => {
    const readings = new Map();
    const live = sessionOf(FILES, { frameCtx: recordsOf(), readings });
    live.read(F, ['a1', 'a2', 'a3', 'a4'], { from: 1, to: 2 });
    live.read(G, ['g1', 'g2']);
    // '/repo/src/f.js (total lines: 4)\n1: a1\n2: a2' is 31 + 10 + 2 = 43 characters.
    assert.deepEqual(live.usage('u1'), [valuesOf(F, 43 / 4), valuesOf(G, 43 / 4)]);
    live.set({ [F]: text(['a1', 'a2', 'a3', 'a4', 'a5', 'a6']), [G]: text(['g1', 'g2']) });
    live.read(F, ['a1', 'a2', 'a3', 'a4', 'a5', 'a6'], { from: 5, to: 6 });
    // F holds 1, 2, 5 and 6 of six lines, the two runs apart by '--': 31 + 4 * 5 + 2 + 5 = 58 characters.
    assert.deepEqual(live.usage('u2'), [valuesOf(F, 58 / 4)]);

    // The disk changes again, and a seal takes the point u1 away: the calls stand, and u2 states what u1 and u2 stated.
    live.set({ [F]: text(['a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7', 'a8']), [G]: text(['g1']) });
    live.rewind();
    live.read(F, ['a1', 'a2', 'a3', 'a4'], { from: 1, to: 2 });
    live.read(G, ['g1', 'g2']);
    live.read(F, ['a1', 'a2', 'a3', 'a4', 'a5', 'a6'], { from: 5, to: 6 });
    assert.deepEqual(live.usage('u2'), [valuesOf(F, 58 / 4), valuesOf(G, 43 / 4)],
      'F by the second read, which touched it last, and G by the point the first interval ended at');
  });
});

describe('the baseline the Engine scores from the points a Projection states', () => {
  // Each numbered row has the same length for selection. MODEL and OTHER_MODEL price those rows at different token rates.
  const lineOf = number => `L${number}`.padEnd(40 - `${number}: `.length, '.');
  const LINES = Array.from({ length: 60 }, (_, index) => lineOf(index + 1));
  const rowAt = number => `${number}: ${LINES[number - 1]}`;
  const tokens = parts => parts.join('\n').length / 4;
  const range = (from, to) => Array.from({ length: to - from + 1 }, (_, index) => from + index);
  // Two functions split the file, each a head on its first and last lines over a body of one statement a line, and the port knows them as the real one would.
  const SYMBOLS = {
    supports: ext => ext === '.js',
    extract: () => [head([1, 30], range(2, 29).map(line => code([line]))), head([31, 60], range(32, 59).map(line => code([line])))],
  };
  // The rendering of the lines `numbers`, ascending: the header, their rows, and a gap marker between runs.
  const rendered = (path, numbers) => {
    const parts = [`${path} (total lines: 60)`];
    numbers.forEach((number, index) => {
      if (index > 0 && numbers[index - 1] !== number - 1) parts.push('--');
      parts.push(rowAt(number));
    });
    return tokens(parts);
  };

  // What the whole file is worth at MODEL's pair: each tier takes both heads and a prefix of the 40-character rows in each body.
  const estimatesOf = (path) => {
    const at = (threshold) => {
      const taken = Math.min(28, Math.floor(threshold / 40));
      return rendered(path, [1, ...range(2, 1 + taken), 30, 31, ...range(32, 31 + taken), 60]);
    };
    return { R: at(FILE_FILL_THRESHOLDS.R), S: at(FILE_FILL_THRESHOLDS.S), B: at(FILE_FILL_THRESHOLDS.B), A: rendered(path, range(1, 60)) };
  };

  test('R, S and B by the structure are valued at the Epoch Model the zero-stock first usage fixed, whichever model read the file or reports the point, and each point and interval follows the tier, the file left alone taking nothing out of the growth', () => {
    const session = sessionOf({ [F]: text(LINES), [G]: text(LINES) }, { symbols: SYMBOLS });
    // The first usage has no stock and is MODEL's, which fixes it; every usage after it is OTHER_MODEL's. F is read by MODEL
    // and valued at the first usage with stock, G is read by OTHER_MODEL and valued at the next: both at MODEL's four
    // characters to the token, so a pricing fixed by the first usage with stock, or by the usage of each point, is told.
    assert.equal(session.usage('u0', { stock: 0 }), null);
    session.read(F, LINES);
    const f = estimatesOf(F);
    assert.deepEqual(session.usage('u1', { model: OTHER_MODEL, stock: 5000 }), [valuesOf(F, f.R, f.S, f.B, f.A)]);
    session.read(G, LINES, { model: OTHER_MODEL });
    const g = estimatesOf(G);
    assert.deepEqual(session.usage('u2', { model: OTHER_MODEL, stock: 9000 }), [valuesOf(G, g.R, g.S, g.B, g.A)], 'G alone, which F is not touched by');
    assert.ok(f.R < f.S && f.S < f.A, 'the tiers read differently');

    const engine = makeEngine();
    engine.ingest(session.records);
    assert.equal(engine.getStatus().model, MODEL, 'the later usages of the other model move no Epoch Model');
    // The resident totals are the rows at the model of the call that read them, 600 tokens at four characters and 1200 at two.
    assert.equal(residentOf(engine, F), 600);
    assert.equal(residentOf(engine, G), 1200);
    const dead = 5000 - 600;
    assert.equal(engine.getBucketData().dead, dead);

    // A file counts the smaller of its estimate and its resident total. R and S of F stand under the 600 its rows come to, and no estimate of G reaches its 1200.
    assert.ok(f.R < 600 && f.S < 600 && g.A < 1200, 'the estimates sit either side of the resident totals');
    // F is scored at one tier and G at another, so a tier read for the wrong file or an S that fell back to R is told.
    for (const [fTier, gTier] of [['A', 'A'], ['R', 'S'], ['S', 'R'], ['B', 'B']]) {
      engine.applyScores({ [F]: fTier, [G]: gTier });
      const counted = Math.min(f[fTier], 600);
      assert.deepEqual(bDefaultsOf(engine), [null, dead + counted, dead + counted + g[gTier]], `${fTier}, ${gTier}`);
      // The interval grew by 4000 and only G's estimate, which entered it, comes out of it.
      assert.equal(gBarOf(engine), 4000 - g[gTier], `${fTier}, ${gTier}`);
    }
  });

  test('a file whose lines the next edit of the step took off the disk is valued at zero in the point, which takes its old contribution out of the baseline and puts it into the growth, the file staying a candidate', () => {
    const HELD = ['alpha one', 'alpha two', 'alpha three', 'alpha four', 'alpha five', 'alpha six'];
    const GAMMA = ['gamma one', 'gamma two'];
    const WRITTEN = ['beta new line one', 'beta new line two'];
    const session = sessionOf({ [F]: text(HELD), [G]: text(GAMMA) });
    const usage = (id, stock) => {
      const stated = session.usage(id, { stock });
      return { stated, cut: session.records.length };
    };
    session.read(F, HELD, { from: 5, to: 6 });
    session.read(G, GAMMA);
    // '/repo/src/f.js (total lines: 6)\n5: alpha five\n6: alpha six' is 31 + 14 + 13 = 58 characters, and the same of g.js 31 + 13 + 13 = 57.
    const first = usage('u1', 1000);
    assert.deepEqual(first.stated, [valuesOf(F, 58 / 4), valuesOf(G, 57 / 4)]);

    // One step runs two edits. The first writes lines 5 and 6 of F anew, and what it wrote is on the disk where it is matched.
    session.set({ [F]: text([...HELD.slice(0, 4), ...WRITTEN]), [G]: text(GAMMA) });
    session.edit(F, `${HELD[4]}\n${HELD[5]}\n`, `${WRITTEN.join('\n')}\n`);
    // The second takes those lines out of the file. What it carries is no longer on the disk, so it matches nothing of F.
    session.set({ [F]: text(HELD.slice(0, 4)), [G]: text(GAMMA) });
    session.edit(F, `${WRITTEN.join('\n')}\n`, '');
    const between = session.records.slice(first.cut);
    assert.deepEqual(between.map(record => record.type), ['effect', 'residual', 'residual'], 'two edits and no usage between them');
    assert.deepEqual(between[0].impacts.map(impact => [impact.resourceKey, impact.mutation.fragments.map(fragment => fragment.key)]),
      [[F, [5, 6]]], 'the first edit alone is an effect of F, and the second has none');

    // The lines F is held at, 5 and 6, are past the 4 lines it has now, so the point values it at nothing, G unchanged.
    const second = usage('u2', 1500);
    assert.deepEqual(second.stated, [valuesOf(F, 0)]);
    usage('u3', 2000);

    const engine = makeEngine();
    engine.ingest(session.records.slice(0, first.cut));
    // F and G hold 25 and 24 characters of rows before the first stock, which their estimates stand over: each counts its rows.
    const dead = 1000 - 49 / 4;
    assert.deepEqual(bDefaultsOf(engine), [dead + 25 / 4 + 24 / 4], 'the contribution F had');
    engine.ingest(session.records.slice(first.cut));
    assert.deepEqual(bDefaultsOf(engine), [dead + 25 / 4 + 24 / 4, dead + 24 / 4, dead + 24 / 4], 'and the points after it have none');
    assert.deepEqual(engine.scoreCandidates().map(({ key, tier }) => [key, tier]).sort(), [[F, 'A'], [G, 'A']], 'F is still a candidate');
    assert.equal(residentOf(engine, F), 8.5, 'with what the first edit wrote resident');

    // The interval grew by 500 while what F counted fell by 25 / 4: a signed fall adds to what grew outside the baseline,
    // where a fall dropped would leave the 500 as it was. The next interval is priced at the baseline of the point before it
    // and at the rate the first one left.
    const rate = 500 + 25 / 4;
    assert.equal(gBarOf(engine), (rate + 500) / 2);
    near(engine.getHistory()[1].u, 0, 'the point that took the fall is priced at the rate before it');
    near(engine.getHistory()[2].u, Math.sqrt(rate / (2 * CACHE_RATIO * (dead + 24 / 4))), 'the phase one point after');
  });
});
