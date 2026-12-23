// test/claude-code.load-read-attribution.test.js — what a handoff's kept reads hold once Claude Code has sent them: the notes the Mod appends for a
// read batch (`markers.js`), in the rows the host writes, through the real reducer, matcher, interpreter and Surface Projection over the tree.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { ATTRIBUTION_LIMITS } from '../lib/constants.js';
import { batchOf, readPlanOf } from '../lib/auto-handoff/load-plan.js';
import { phaseOf } from '../lib/auto-handoff/phase.js';
import { isFactObservation } from '../lib/handoff-facts.js';
import { readTreeWindows, rowOf } from '../lib/working-tree-text.js';
import { createHandoffLog, handoffViewOf } from '../lib/harness/claude-code/handoff-view.js';
import { LOAD_READ_NOTE, loadReadNotesOf } from '../lib/harness/claude-code/markers.js';
import { createClaudeCodeSourceDriver } from '../lib/harness/claude-code/source-driver.js';
import { readClaudeCodeRows, reduceClaudeCodeSnapshot } from '../lib/harness/claude-code/transcript-observation.js';
import { CC_HOME, CWD, ccRig, linesText, treeOf } from './helpers/attribution-fixtures.js';
import { assistantToolUse, chain, queuedNote, sentNote, toolResult, transcriptBytes, ts, userMessage } from './helpers/transcript-fixtures.js';

const KEPT = `${CWD}/src/kept.js`;
const BIG = `${CWD}/src/big.js`;
const SPACED = `${CWD}/my notes/kept two.js`;
const SPACED_LINES = ['export const first = 1;', 'export const second = 2;', 'export const third = 3;'];

// Lines that read like the block's own frame: a bare separator, a line that carries its own number, a blank, an indented line.
const KEPT_LINES = [
  'import base from "./src/base.js";',
  '--',
  'const one = base + 1;',
  '12: a line that reads like a numbered row already',
  '',
  '   -- an indented comment',
  'export default one;',
  'const unkeptEighth = 8;',
  'const unkeptNinth = 9;',
  'function tail() { return one; }',
  '// the end of the kept module',
];
// Long enough that its block is cut under the side limit, with a short last range behind the cut.
const BIG_LINES = [
  ...Array.from({ length: 2000 }, (_, i) => `export const value_${i + 1} = compute(${i + 1}); // a padding comment that is long enough`),
  ...Array.from({ length: 12 }, (_, i) => `z${i}`),
];
const FILES = {
  [KEPT]: linesText(KEPT_LINES),
  [BIG]: linesText(BIG_LINES),
  // A second file the kept text names, holding one of its lines at the same number.
  [`${CWD}/src/base.js`]: linesText(['export default 1;', 'const other = 2;', 'const one = base + 1;']),
  [SPACED]: linesText(SPACED_LINES),
  // A file a piece of the spaced name would name, holding the same lines.
  [`${CWD}/two.js`]: linesText(SPACED_LINES),
};

const STAGED = {
  paths_to_keep: [{ path: KEPT, lines: [[1, 4], [5, 7], [10, 11]] }, { path: BIG, lines: [[1, 2000], [2010, 2012]] }],
  skills_to_keep: [],
};

const tree = () => treeOf(FILES, CC_HOME);

/** The batch of the kept reads as the owner reads it, a block's path shown relative to the project for the first. */
function keptBatch(staged = STAGED) {
  const readResults = readPlanOf(staged).entries.map(({ path, ranges }) => ({
    path, displayPath: path === KEPT ? 'src/kept.js' : path, ranges, read: readTreeWindows(tree(), path, ranges, ATTRIBUTION_LIMITS),
  }));
  return batchOf(staged, readResults).batch;
}

/** The note copies of `batch`, each `{ rowUuid, name, data, text }`, as the Mod appends them. */
const notesOf = batch => loadReadNotesOf(batch).map(({ content, data }, index) => (
  { rowUuid: `k${index}`, name: LOAD_READ_NOTE, data, text: content, timestamp: ts(1) }));

/** The surface the kept reads leave: `{ observations, completions, view }`. */
function surfaceOf(entries) {
  const { batches, observations } = reduceClaudeCodeSnapshot(readClaudeCodeRows(transcriptBytes(chain(entries)), { atEof: true }).rows);
  const surface = ccRig({ workingTree: tree(), limits: ATTRIBUTION_LIMITS }).createSurfaceProjection(null);
  const plan = surface.stage({ transition: 'append', captureMode: 'live', batches });
  plan.commit();
  return { observations, completions: plan.facts.filter(({ kind }) => kind === 'completion'), view: surface.current() };
}

const shownOf = block => block.read.windows.flatMap(({ lines }) => lines);

describe('the kept reads Claude Code has sent', () => {
  const batch = keptBatch();
  const notes = notesOf(batch);
  const entries = () => [
    ...notes.map(queuedNote), userMessage({ uuid: 'f1', text: 'continue', timestamp: ts(2) }), ...notes.map(sentNote),
  ];

  test('the blocks under test cover a separator-like line, a line that numbers itself, separate runs and a cut block', () => {
    const [kept, big] = batch.blocks;
    assert.deepEqual(shownOf(kept).map(({ number }) => number), [1, 2, 3, 4, 5, 6, 7, 10, 11]);
    assert.ok(kept.text.includes('\n2: --\n') && kept.text.includes('\n4: 12: a line') && kept.text.includes('\n--\n10: '));
    const cut = shownOf(big).filter(({ number }) => number <= 2000).length;
    assert.ok(cut > 0 && cut < 2000, `the first run is cut, after line ${cut}`);
    assert.ok(big.text.includes(`(Output capped after line ${cut}. Use offset=${cut + 1} to continue.)\n--\n2010: z9`));
  });

  test('every line a block shows is held at its own number, no other line is, and each record is the one the surface holds', () => {
    const { observations, completions, view } = surfaceOf(entries());
    const rows = observations.filter(({ type }) => type === 'tool-use').map(({ sourceOrdinal }) => sourceOrdinal);
    assert.deepEqual(completions.map(({ toolUseId }) => toolUseId), ['k0', 'k1']);

    batch.blocks.forEach((block, index) => {
      const { record } = completions[index];
      const shown = shownOf(block);
      assert.deepEqual(record.effects.map(({ access, impacts }) => [access, impacts.map(({ resourceKey }) => resourceKey)]),
        [['read', [block.key]]], `${block.key}: the record holds the reading of this file alone`);
      const [{ entries: held }] = record.effects[0].impacts;
      assert.deepEqual(held.map(({ key, chars }) => [key, chars]), shown.map(line => [line.number, rowOf(line).length]));
      assert.deepEqual(view.heldOf(block.key).lines.map(({ key, fp }) => [key, fp]), held.map(({ key, fp }) => [key, fp]));
      assert.deepEqual(view.resourcesOf([rows[index]]), new Set([block.key]));
    });
    assert.deepEqual([...view.heldPaths().keys()], [KEPT, BIG]);
  });

  test('a kept read of a path with spaces holds its lines on the file it is, and none on the file a piece of the name would name', () => {
    const { view } = surfaceOf(notesOf(keptBatch({ paths_to_keep: [{ path: SPACED, lines: [[1, 3]] }], skills_to_keep: [] })).map(sentNote));
    assert.deepEqual([...view.heldPaths().keys()], [SPACED]);
    assert.deepEqual(view.heldOf(SPACED).lines.map(({ key }) => key), [1, 2, 3]);
  });

  test('read row by row, cut at a pause and read at once, the surface holds the same lines on the same rows', (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'sw-cc-kept-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const path = join(dir, 'session.jsonl');
    const rows = chain([
      ...entries(),
      assistantToolUse({ uuid: 'a1', messageId: 'msg_1', toolUseId: 'tu-1', name: 'mcp__session-watcher__get_turn_skeleton', input: {}, timestamp: ts(3) }),
      toolResult({ uuid: 'r1', toolUseId: 'tu-1', content: '{"turns":[]}', timestamp: ts(4) }),
    ]);
    writeFileSync(path, transcriptBytes(rows));

    const surfaceOfFrames = (frames) => {
      const surface = ccRig({ workingTree: tree(), limits: ATTRIBUTION_LIMITS }).createSurfaceProjection(null);
      for (const frame of frames) surface.stage(frame).commit();
      return surface.current();
    };
    const framesOf = (limits) => {
      const driver = createClaudeCodeSourceDriver({ sourceLocator: path });
      return limits.map(limit => driver.advance({ limit })).filter(frame => frame !== null);
    };
    let end = 0;
    const byRow = framesOf(rows.map(row => (end += transcriptBytes([row]).length)));
    const atOnce = framesOf([Infinity]);

    const log = createHandoffLog();
    for (const frame of byRow) log.take(frame);
    const view = handoffViewOf({ log, sessionId: 's' });
    const { pauseSeq } = phaseOf(view);
    assert.ok(pauseSeq !== null);
    const before = view.observations.filter(observation => observation.sourceOrdinal < pauseSeq && !isFactObservation(observation));
    const cut = [...Map.groupBy(before, observation => observation.sourceOrdinal).values()];

    const reads = notes.map((_, index) => atOnce[0].batches.flat().find(({ type, toolUseId }) => type === 'tool-use' && toolUseId === `k${index}`).sourceOrdinal);
    const held = surface => ({
      paths: [...surface.heldPaths().keys()],
      lines: batch.blocks.map(({ key }) => surface.heldOf(key).lines.map(line => [line.key, line.fp])),
      resources: reads.map(seq => [...surface.resourcesOf([seq])]),
    });
    const whole = held(surfaceOfFrames(atOnce));
    assert.deepEqual(whole.lines.map(lines => lines.map(([number]) => number)), batch.blocks.map(block => shownOf(block).map(({ number }) => number)));
    assert.deepEqual(held(surfaceOfFrames(byRow)), whole);
    assert.deepEqual(held(surfaceOfFrames([{ transition: 'replace', captureMode: 'replay', batches: cut }])), whole);
  });

  test('a queued copy, another plugin\'s note and a misshapen one hold nothing', () => {
    const { completions, view } = surfaceOf([
      ...notes.map(queuedNote),
      ...notes.map(note => sentNote({ ...note, rowUuid: `foreign-${note.rowUuid}`, plugin: 'sw-other', name: 'sw-other.loadRead' })),
      ...notes.map(note => sentNote({ ...note, rowUuid: `bad-${note.rowUuid}`, data: { v: 1 } })),
    ]);
    assert.deepEqual(completions, []);
    assert.equal(view.heldPaths().size, 0);
  });
});
