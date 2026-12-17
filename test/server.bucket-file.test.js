// `POST /api/bucket/file`: the lines the watcher holds of one path, read from the working tree at the moment of the request.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ATTRIBUTION_LIMITS, FILE_FILL_THRESHOLDS } from '../lib/constants.js';
import { prepareSymbolGrammars, symbolPort } from '../lib/symbol-outline.js';
import { bootTestServer } from './helpers/server-boot.js';
import { gatedPort } from './helpers/gated-port.js';

const CONTENT = 'alpha\nbeta\ngamma\n';

let ctx;
let held;
before(async () => {
  await prepareSymbolGrammars();
  ctx = await bootTestServer({ sessionId: 'sess-bucket-file', symbols: symbolPort });
  [held] = ctx.touchBucketPaths(['src/held.js'], { content: CONTENT });
});
after(async () => { await ctx.teardown(); });

const post = body => ctx.requestRaw('/api/bucket/file', { method: 'POST', body });
const rowCost = (number, text) => `${number}: ${text}`.length;

test('a held path answers its total and the lines it holds, numbered, as the file reads now', async () => {
  const response = await post({ path: held });
  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.equal(payload.path, held);
  assert.equal(payload.total, 3);
  assert.deepEqual(payload.runs, [{
    offset: 1, lines: [{ number: 1, text: 'alpha' }, { number: 2, text: 'beta' }, { number: 3, text: 'gamma' }],
  }]);
});

test('a path the watcher does not hold, a Skill key included, is 404 not_held', async () => {
  for (const path of [`${held}.other`, 'skill:tdd']) {
    const response = await post({ path });
    assert.equal(response.status, 404, path);
    assert.deepEqual(await response.json(), { error: 'not_held', message: 'The path is not held in the current context.' }, path);
  }
});

test('a watcher whose surface cannot be read answers 503 surface_unavailable, which is no refusal of the path: not_held is for a surface that holds no such path', async () => {
  const unreadable = await bootTestServer({ sessionId: 'sess-bucket-unreadable', symbols: symbolPort });
  try {
    const [path] = unreadable.touchBucketPaths(['src/held.js'], { content: CONTENT });
    const request = body => unreadable.requestRaw('/api/bucket/file', { method: 'POST', body });
    assert.equal((await request({ path })).status, 200, 'the surface reads before it fails');
    // A frame that fails on its way retires the watcher's view, which stays unknown until a frame builds the surface again: here an observation with no ordinal.
    assert.throws(() => unreadable.watcher.applyHarnessFrame({ transition: 'append', batches: [[{ type: 'epoch-boundary' }]] }));
    for (const asked of [path, `${path}.other`]) {
      const response = await request({ path: asked });
      assert.equal(response.status, 503, asked);
      assert.deepEqual(await response.json(), { error: 'surface_unavailable', message: 'What the current context holds could not be read.' }, asked);
    }
    // A Skill key is no file whatever the surface holds, so it is refused before the view is read.
    const skill = await request({ path: 'skill:tdd' });
    assert.equal(skill.status, 404);
    assert.equal((await skill.json()).error, 'not_held');
  } finally { await unreadable.teardown(); }
});

test('a body without a string path is 400 invalid_body', async () => {
  for (const body of [{}, { path: 7 }, { path: null }, []]) {
    const response = await post(body);
    assert.equal(response.status, 400, JSON.stringify(body));
    assert.deepEqual(await response.json(), { error: 'invalid_body', message: 'Body must contain { path: string }' }, JSON.stringify(body));
  }
});

test('a held file the disk lost answers its reason', async () => {
  const [lost] = ctx.touchBucketPaths(['src/lost.js'], { content: CONTENT });
  rmSync(lost);
  const response = await post({ path: lost });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { path: lost, reason: 'missing' });
});

test('a held file over the size limit answers too-large', async () => {
  const [big] = ctx.touchBucketPaths(['src/big.js'], { content: CONTENT });
  writeFileSync(big, 'x'.repeat(ATTRIBUTION_LIMITS.fileBytes + 1));
  const response = await post({ path: big });
  assert.deepEqual(await response.json(), { path: big, reason: 'too-large' });
});

test('the lines a path holds are shown whatever its score, so a path at N is read as it was', async () => {
  const [scored] = ctx.touchBucketPaths(['src/scored.js'], { content: CONTENT });
  const shown = async () => {
    const { selectedLines, ...rest } = await (await post({ path: scored })).json();
    return rest;
  };
  const before = await shown();
  for (const tier of ['N', 'R', 'S', 'B', 'A']) {
    const scores = await ctx.requestRaw('/api/user-overrides', { method: 'POST', body: { scores: { [scored]: tier } } });
    assert.equal(scores.status, 200, tier);
    assert.deepEqual(await shown(), before, tier);
  }
  assert.equal(before.total, 3);
});

// A file of top-level declarations, one a line, more than the B threshold holds.
const LONG_LINES = Array.from({ length: 150 }, (_, at) => `export const value${at + 1} = ${at + 1};`);
const LONG = `${LONG_LINES.join('\n')}\n`;
const stateOf = () => JSON.stringify({ status: ctx.watcher.getStatus(), history: ctx.watcher.getHistory(), bucket: ctx.watcher.getBucketData() });
// The first lines whose items, one a line, add up to no more than `threshold`: the top-level code a fill takes, in order, until the first that does not fit.
function headWithin(lines, threshold) {
  const taken = [];
  let spent = 0;
  for (const [index, text] of lines.entries()) {
    spent += rowCost(index + 1, text);
    if (spent > threshold) break;
    taken.push(index + 1);
  }
  return taken;
}

test('selectedLines is the held lines the tier selects now: every one at A, none at N, and at R, S and B the top-level code in order up to each threshold', async () => {
  const [long] = ctx.touchBucketPaths(['src/long.js'], { content: LONG });
  const held = Array.from({ length: 150 }, (_, at) => at + 1);
  const selectedAt = async tier => {
    const set = await ctx.requestRaw('/api/user-overrides', { method: 'POST', body: { scores: { [long]: tier } } });
    assert.equal(set.status, 200, tier);
    const payload = await (await post({ path: long })).json();
    assert.equal(payload.total, 150, 'what the drawer shows of the file does not follow the tier');
    return payload.selectedLines;
  };
  assert.deepEqual(await selectedAt('A'), held);
  assert.deepEqual(await selectedAt('N'), []);
  const expected = ['R', 'S', 'B'].map(tier => headWithin(LONG_LINES, FILE_FILL_THRESHOLDS[tier]));
  assert.ok(expected[0].length < expected[1].length && expected[1].length < expected[2].length && expected[2].length < held.length, 'precondition: the thresholds tell the tiers apart on this file');
  for (const [index, tier] of ['R', 'S', 'B'].entries()) assert.deepEqual(await selectedAt(tier), expected[index], tier);
  assert.deepEqual(await selectedAt('A'), held, 'back at A, the lines are those the file holds');
});

// A function whose declaration head spans four lines, of which a call read only the body: the head is no held line.
const RENDER = ['export function render(', '  alpha,', '  beta,', ') {', '  const one = 1;', '  const two = 2;', '  return one + two;', '}', ''].join('\n');

test('no tier selects a line the session does not hold: a body read without its head selects the body alone, and none of the head', async () => {
  const [render] = ctx.touchBucketPaths(['src/render.js'], { content: RENDER, shown: [5, 6, 7] });
  const at = async tier => {
    assert.equal((await ctx.requestRaw('/api/user-overrides', { method: 'POST', body: { scores: { [render]: tier } } })).status, 200, tier);
    return (await (await post({ path: render })).json());
  };
  const asS = await at('S');
  assert.deepEqual(asS.runs.flatMap(run => run.lines.map(({ number }) => number)), [5, 6, 7], 'the lines the call showed are the lines held');
  // The body's three statements together cost less than the R threshold, so every tier takes them whole.
  assert.ok(rowCost(5, '  const one = 1;') + rowCost(6, '  const two = 2;') + rowCost(7, '  return one + two;') <= FILE_FILL_THRESHOLDS.R, 'precondition');
  assert.deepEqual(asS.selectedLines, [5, 6, 7]);
  for (const tier of ['R', 'B', 'A']) assert.deepEqual((await at(tier)).selectedLines, [5, 6, 7], tier);
  assert.deepEqual((await at('N')).selectedLines, []);
});

// Two functions and a blank line between them, every line held: the second statement line of `f` costs more than the S threshold and no more than the B one, so S leaves it out of a body it fills whole, B takes it, and only A takes the blank line, which no item holds.
const WIDE_STATEMENT = (() => {
  const { S, B } = FILE_FILL_THRESHOLDS;
  const prefix = "  const s = '";
  const filler = Math.floor((S + B) / 2) - '2: '.length - prefix.length - "';".length;
  return `${prefix}${'x'.repeat(filler)}';`;
})();
const B_SAMPLE_LINES = ['function f() {', WIDE_STATEMENT, '}', '', 'function g() {', '  return 1;', '}'];
const B_SAMPLE = `${B_SAMPLE_LINES.join('\n')}\n`;

test('a file at B shows in the drawer the lines B selects, apart from those of S and of A', async () => {
  assert.ok(rowCost(2, WIDE_STATEMENT) > FILE_FILL_THRESHOLDS.S && rowCost(2, WIDE_STATEMENT) <= FILE_FILL_THRESHOLDS.B, 'precondition: the wide statement fits B and not S');
  const [path] = ctx.touchBucketPaths(['src/b-drawer.js'], { content: B_SAMPLE });
  const at = async tier => {
    assert.equal((await ctx.requestRaw('/api/user-overrides', { method: 'POST', body: { scores: { [path]: tier } } })).status, 200, tier);
    return (await (await post({ path })).json()).selectedLines;
  };
  assert.deepEqual(await at('S'), [1, 3, 5, 6, 7]);
  assert.deepEqual(await at('B'), [1, 2, 3, 5, 6, 7]);
  assert.deepEqual(await at('A'), [1, 2, 3, 4, 5, 6, 7]);
});

test('a file at B is kept by a prepared handoff at the ranges B selects, apart from those of S and of A', async () => {
  const [path] = ctx.touchBucketPaths(['src/b-handoff.js'], { content: B_SAMPLE });
  const keptAt = async tier => {
    assert.equal((await ctx.requestRaw('/api/user-overrides', { method: 'POST', body: { scores: { [path]: tier } } })).status, 200, tier);
    const { token } = await ctx.prepareHandoffFull({ summary: `kept at ${tier}` });
    return JSON.parse(ctx.store.getHandoffByToken(token).pathsToKeep).find(entry => entry.path === path).lines;
  };
  assert.deepEqual(await keptAt('S'), [[1, 1], [3, 3], [5, 7]]);
  assert.deepEqual(await keptAt('B'), [[1, 3], [5, 7]]);
  assert.deepEqual(await keptAt('A'), [[1, 7]]);
});

test('opening the drawer moves no formal reading, and a change of tier changes the selection and the contribution, not the attribution', async () => {
  const [long] = ctx.touchBucketPaths(['src/long-readings.js'], { content: LONG });
  ctx.touchBucketPaths(['src/next.js'], { content: CONTENT });
  const rowOf = () => ctx.watcher.getBucketData().paths.find(row => row.path === long);
  const asA = rowOf();
  assert.ok(asA.bContribution > 0, 'a later point has taken the file in');

  const before = stateOf();
  const selectedA = (await (await post({ path: long })).json()).selectedLines;
  assert.equal(stateOf(), before, 'the read of the disk and the projection write nothing');

  await ctx.requestRaw('/api/user-overrides', { method: 'POST', body: { scores: { [long]: 'R' } } });
  const asR = rowOf();
  const selectedR = (await (await post({ path: long })).json()).selectedLines;
  assert.deepEqual([asR.tokens, asR.lineNumbers, asR.tier], [asA.tokens, asA.lineNumbers, 'R'], 'the attribution stays');
  assert.ok(asR.bContribution < asA.bContribution, 'the formal contribution is the tier\'s');
  assert.ok(selectedR.length < selectedA.length, 'and so is the selection');
  const afterR = stateOf();
  await post({ path: long });
  assert.equal(stateOf(), afterR);
});

test('the rows of GET /api/buckets state the contribution the formal baseline counts of each, and with the dead they add up to bDefault', async () => {
  const [long] = ctx.touchBucketPaths(['src/long-rows.js'], { content: LONG });
  ctx.touchBucketPaths(['src/next-rows.js'], { content: CONTENT });
  const read = async () => (await ctx.requestRaw('/api/buckets')).json();
  const reconciled = payload => {
    const rows = [...payload.paths, ...payload.skills];
    assert.ok(rows.every(row => Number.isFinite(row.bContribution)), 'every row has a contribution once a formal point stands');
    const counted = payload.dead + rows.reduce((sum, row) => sum + row.bContribution, 0);
    assert.ok(Math.abs(counted - payload.bDefault) < 1e-6, `${counted} against ${payload.bDefault}`);
  };
  const first = await read();
  reconciled(first);
  await ctx.requestRaw('/api/user-overrides', { method: 'POST', body: { scores: { [long]: 'N' } } });
  const taken = await read();
  reconciled(taken);
  assert.equal(taken.paths.find(row => row.path === long).bContribution, 0);
  assert.equal(taken.paths.find(row => row.path === long).tokens, first.paths.find(row => row.path === long).tokens);
  assert.ok(taken.bDefault < first.bDefault);
  await ctx.requestRaw('/api/user-overrides', { method: 'POST', body: { scores: { [long]: 'A' } } });
});

test('a held line whose grammar is not loaded is selected as a file with no tree, reporting the tree it could not have, and by the tree once the grammar is in', async () => {
  const port = gatedPort();
  const reported = [];
  const gated = await bootTestServer({ sessionId: 'sess-bucket-gated', symbols: port, onDiagnostic: entry => reported.push(entry) });
  try {
    // The one held line now opens a function, a head the tree takes whatever the threshold; as a line of a file with no tree it is an item that costs more than R holds.
    const opening = join(gated.cwd, 'opening.js');
    const head = `export function render(${'a'.repeat(FILE_FILL_THRESHOLDS.R)}) {`;
    assert.ok(rowCost(1, head) > FILE_FILL_THRESHOLDS.R, 'precondition');
    writeFileSync(opening, `${head}\n  go();\n}\n`);
    const read = async (tier) => {
      assert.equal((await gated.requestRaw('/api/user-overrides', { method: 'POST', body: { scores: { [opening]: tier } } })).status, 200, tier);
      const response = await gated.requestRaw('/api/bucket/file', { method: 'POST', body: { path: opening } });
      assert.equal(response.status, 200, tier);
      return response.json();
    };
    assert.deepEqual((await read('A')).selectedLines, [1]);
    assert.deepEqual(reported, [], 'A needs no tree');
    const unloaded = await read('R');
    assert.deepEqual(unloaded.runs, [{ offset: 1, lines: [{ number: 1, text: head }] }]);
    assert.deepEqual(unloaded.selectedLines, [], 'the head of the lines within R holds none');
    assert.deepEqual(reported, [{ scope: 'file-valuation', code: 'tree_unavailable', message: `${opening}: symbol grammar for .js is not loaded` }]);

    port.release();
    assert.deepEqual((await read('R')).selectedLines, [1], 'the function head');
    assert.equal(reported.length, 1);
  } finally { await gated.teardown(); }
});
