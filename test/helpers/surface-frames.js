// test/helpers/surface-frames.js — what a test of the Surface Projection's facts of the surface (`frame.surface`) authors: observations at the ordinals it sets, the sources a carrier or a load's read message states (the evidence shape `lib/carried-evidence.js` folds), the items that state them, and a projection over a rig that stages and commits one live frame at a time.
// The sources are authored as the log's own JSON: the kind is the inner-seal carrier's, and nothing here reads a log or a host.
import { createSurfaceProjection } from '../../lib/surface-projection.js';
import { INNER_SEAL_KIND } from '../../lib/inner-seal/carrier.js';
import { CWD, MODEL, dshObservations, dshRig, readResultText } from './attribution-fixtures.js';

export const A = '/repo/src/a.js';
export const B = '/repo/src/b.js';
export const LINES_A = ['export const alpha = 1;', 'export const beta = 2;', 'export const gamma = 3;', 'export const delta = 4;', 'export const epsilon = 5;'];
export const LINES_B = ['const one = "first";', 'const two = "second";', 'const three = "third";'];
export const textOf = lines => `${lines.join('\n')}\n`;
export const FILES = { [A]: textOf(LINES_A), [B]: textOf(LINES_B) };

/** Lines as the `{ number, text }` a read returns, numbered from `from`. */
export const shown = (lines, from = 1) => lines.map((text, index) => ({ number: from + index, text }));
/** Lines as the `[number, text]` pairs a source writes, numbered from 1. */
export const rows = lines => lines.map((text, index) => [index + 1, text]);
export const trueFor = count => Array.from({ length: count }, () => true);
export const falseFor = count => Array.from({ length: count }, () => false);

export const READ_A = { name: 'read', args: { file_path: 'src/a.js' }, text: readResultText(A, LINES_A), callId: 'a' };
export const READ_B = { name: 'read', args: { file_path: 'src/b.js' }, text: readResultText(B, LINES_B), callId: 'b' };
/** The identity a call of `callId` has in the first step of the first turn, as a pruner's replacement of its result names it. */
export const idOf = callId => `1:1:${callId}`;

export const at = (observation, sourceOrdinal) => ({ ...observation, sourceOrdinal });

/** The use and the result of a DSH call, as a batch, at the ordinals given. */
export function callOf(spec, useAt, resultAt) {
  const { use, result } = dshObservations(spec);
  return [at(use, useAt), at(result, resultAt)];
}

export const usageAt = sourceOrdinal => ({
  type: 'usage', messageId: `usage-${sourceOrdinal}`, model: MODEL, usage: { input: 3, output: 4, cacheRead: 0, cacheWrite: 100 },
  sourceOrdinal, sourceEntryId: String(sourceOrdinal), timestamp: 1, provenance: 'assistant',
});

export const boundaryAt = sourceOrdinal => ({
  type: 'epoch-boundary', sourceOrdinal, sourceEntryId: String(sourceOrdinal), timestamp: 1, provenance: 'harness',
});

/** A source of carried evidence over the path entries given. */
export const source = (...paths) => ({ kind: INNER_SEAL_KIND, v: 1, slots: [], paths });
/** The entry of a file an inner prune kept no line of: the lines it was read in, and no `write`. */
export const prunedAway = (path, totalLines) => ({ path, displayPath: path, totalLines, state: 'readable' });
/** A path entry that writes `lines` from line 1, `extra` adding to it or replacing a field. */
export const wrote = (path, lines, extra = {}) => ({ path, displayPath: path, totalLines: lines.length, state: 'readable', write: rows(lines), ...extra });
/** The item of `frame.surface` that states `sources` after the event at `at`; `rebase` marks the replacement of an inner seal's carrier, `removed` the ordinals of the rows of calls and results the item took off the surface, none where it is not given. */
export const item = (itemAt, sources, { pruned = [], rebase = false, removed } = {}) => ({ at: itemAt, sources, pruned, rebase, ...(removed === undefined ? {} : { removed }) });

/**
 * A DSH projection over the real interpreter and an in-memory tree, with `feed(batches, surface)` staging and committing one live append frame
 * (the plan it answers is the staged one, committed) and `view()` the committed view.
 * @param {{ files?: object, workingTree?: object, recall?: function }} [options] `recall` is the store's, answering no record unless given
 */
export function sessionOf({ files = FILES, workingTree, recall = () => null } = {}) {
  const rig = dshRig({ files, workingTree });
  const projection = createSurfaceProjection({
    scope: 'session-watcher', interpreter: rig.interpreter, skillPayload: null, sessionCwd: CWD, recall,
  });
  const feed = (batches, surface = [], { transition = 'append', captureMode = 'live' } = {}) => {
    const plan = projection.stage({ transition, captureMode, batches, surface });
    plan.commit();
    return plan;
  };
  return { rig, projection, feed, view: () => projection.current() };
}
