// What the Surface Projection takes of `frame.surface` (`lib/surface-projection.js`): the facts a harness states of the surface the observations alone do not say. An item is placed after the last observation whose ordinal is not above its `at`, or ahead of the first observation when none is, and is taken there in order; an `unknown` item makes the view the frame leaves unknown, for the rest of the epoch, and the facts the frame states and the lines it holds are what they are without it.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';

import { createSurfaceProjection, UNKNOWN_VIEW } from '../lib/surface-projection.js';
import {
  CWD, MODEL, dshObservations, dshRig, readResultText,
} from './helpers/attribution-fixtures.js';

const A = '/repo/src/a.js';
const LINES_A = ['export const alpha = 1;', 'export const beta = 2;', 'export const gamma = 3;'];
const FILES = { [A]: `${LINES_A.join('\n')}\n` };
const READ_A = { name: 'read', args: { file_path: 'src/a.js' }, text: readResultText(A, LINES_A), callId: 'a' };

const at = (observation, sourceOrdinal) => ({ ...observation, sourceOrdinal });

const usageAt = sourceOrdinal => ({
  type: 'usage', messageId: `usage-${sourceOrdinal}`, model: MODEL, usage: { input: 3, output: 4, cacheRead: 0, cacheWrite: 100 },
  sourceOrdinal, sourceEntryId: String(sourceOrdinal), timestamp: 1, provenance: 'assistant',
});

const boundaryAt = sourceOrdinal => ({
  type: 'epoch-boundary', sourceOrdinal, sourceEntryId: String(sourceOrdinal), timestamp: 1, provenance: 'harness',
});

const KNOWN = { sources: [], pruned: [], rebase: false };
const known = ordinal => ({ at: ordinal, ...KNOWN });
const unknown = ordinal => ({ at: ordinal, unknown: true });

const projectionOf = ({ recall } = {}) => createSurfaceProjection({
  scope: 'session-watcher', interpreter: dshRig({ files: FILES }).interpreter, skillPayload: null, sessionCwd: CWD, recall,
});

const frameOf = (batches, surface, transition = 'append') => ({
  transition, captureMode: 'live', batches, ...(surface === undefined ? {} : { surface }),
});

/** One frame staged and committed. */
function feed(projection, batches, surface, transition) {
  const plan = projection.stage(frameOf(batches, surface, transition));
  plan.commit();
  return plan;
}

const knownAfter = (batches, surface) => {
  const projection = projectionOf();
  return projection.stage(frameOf(batches, surface)).view.known;
};

describe('an unknown fact', () => {
  test('makes the view the frame leaves unknown and every question of it unanswered, and the committed view is that one', () => {
    const projection = projectionOf();
    assert.equal(projection.current().known, true);
    const plan = projection.stage(frameOf([[usageAt(1)]], [unknown(1)]));
    assert.equal(plan.view, UNKNOWN_VIEW);
    assert.equal(projection.current().known, true, 'nothing is published before the commit');
    plan.commit();
    assert.equal(projection.current(), UNKNOWN_VIEW);
    assert.equal(projection.current().heldOf(A), null);
    assert.equal(projection.current().shownOf(A, []), null);
  });

  test('changes nothing the frame states of its calls: the completions, the records, the lines held at a usage and the issue of a use', () => {
    const read = (() => {
      const { use, result } = dshObservations(READ_A);
      return { use: at(use, 1), result: at(result, 2) };
    })();
    const batches = [[read.use], [read.result, usageAt(3)]];
    const without = projectionOf({ recall: () => null }).stage(frameOf(batches, [known(1), known(2)]));
    const withIt = projectionOf({ recall: () => null }).stage(frameOf(batches, [unknown(1), unknown(3)]));
    assert.equal(without.view.known, true);
    assert.equal(withIt.view.known, false);
    assert.equal(withIt.facts.length, 1);
    assert.deepEqual(withIt.facts, without.facts);
    assert.deepEqual(withIt.records, without.records);
    assert.deepEqual(withIt.diagnostics, without.diagnostics);
    assert.deepEqual([...withIt.heldAt(1, 1)], [[A, [1, 2, 3]]]);
    assert.deepEqual(withIt.heldAt(1, 1), without.heldAt(1, 1));
    assert.deepEqual([withIt.issued(0, 0), withIt.issued(1, 0)], [true, false]);
  });

  test('holds for the rest of the epoch: a later frame with no fact of its own leaves the view unknown, though what it holds goes on being folded', () => {
    const projection = projectionOf();
    feed(projection, [[usageAt(1)]], [unknown(1)]);
    const { use, result } = dshObservations(READ_A);
    const later = projection.stage(frameOf([[at(use, 2), at(result, 3), usageAt(4)]]));
    assert.equal(later.view, UNKNOWN_VIEW);
    assert.equal(later.facts.length, 1, 'the read is attributed while the surface is unknown');
    assert.deepEqual([...later.heldAt(0, 2)], [[A, [1, 2, 3]]]);
  });

  test('is reset by the epoch boundary and its own epoch holds what it folded from there', () => {
    const projection = projectionOf();
    feed(projection, [[usageAt(1)]], [unknown(1)]);
    const { use, result } = dshObservations(READ_A);
    feed(projection, [[boundaryAt(2)], [at(use, 3), at(result, 4)]]);
    assert.equal(projection.current().known, true);
    assert.deepEqual([...projection.current().heldPaths()], [[A, [1, 2, 3]]]);
  });

  test('of the new epoch leaves it unknown again, though the epoch before was reset by the boundary', () => {
    const projection = projectionOf();
    feed(projection, [[usageAt(1)]], [unknown(1)]);
    feed(projection, [[boundaryAt(4)]], [unknown(4)]);
    assert.equal(projection.current(), UNKNOWN_VIEW);
    feed(projection, [[boundaryAt(7)]], []);
    assert.equal(projection.current().known, true);
  });

  test('is replayed by a rewind frame, which takes the open epoch again and is known where it states none', () => {
    const projection = projectionOf();
    feed(projection, [[usageAt(1)]], [unknown(1)]);
    assert.equal(projection.current(), UNKNOWN_VIEW);
    assert.equal(projection.stage(frameOf([[usageAt(5)]], [], 'rewind')).view.known, true);
    assert.equal(projection.stage(frameOf([[usageAt(5)]], [unknown(5)], 'rewind')).view, UNKNOWN_VIEW);
  });
});

describe('where an item of a frame takes effect', () => {
  // The epoch boundary of a frame resets what stands before it, so whether an unknown item survives it tells which side of it the item was taken on.
  test('ahead of the first observation, when no observation has an ordinal at or below its own', () => {
    assert.equal(knownAfter([[boundaryAt(5)]], [unknown(0)]), true, 'the item stood before the boundary and the boundary reset it');
    assert.equal(knownAfter([[usageAt(5)]], [unknown(0)]), false);
  });

  test('between batches, after the last observation at or below its own ordinal', () => {
    const batches = [[usageAt(1)], [boundaryAt(4)], [usageAt(6)]];
    assert.equal(knownAfter(batches, [unknown(2)]), true, 'between 1 and the boundary');
    assert.equal(knownAfter(batches, [unknown(5)]), false, 'between the boundary and 6');
    assert.equal(knownAfter(batches, [unknown(4)]), false, 'at the boundary\'s own ordinal it follows it');
  });

  test('inside a batch the same way, and an event with no observation of its own follows the last observation before it', () => {
    const batch = [[usageAt(1), boundaryAt(3), usageAt(5)]];
    assert.equal(knownAfter(batch, [unknown(2)]), true);
    assert.equal(knownAfter(batch, [unknown(4)]), false);
    assert.equal(knownAfter([[usageAt(3)], [boundaryAt(9)]], [unknown(7)]), true, 'a carrier at 7 has no observation, so it stands after 3 and ahead of the boundary at 9');
  });

  test('after every observation of its own event, when an event has several', () => {
    assert.equal(knownAfter([[usageAt(4), boundaryAt(4)]], [unknown(4)]), false);
    assert.equal(knownAfter([[boundaryAt(4), usageAt(4)]], [unknown(4)]), false);
    assert.equal(knownAfter([[usageAt(4), boundaryAt(4)]], [unknown(3)]), true, 'ahead of both');
  });

  test('at the end of the frame when no observation has an ordinal above its own, and in a frame with no observation', () => {
    assert.equal(knownAfter([[boundaryAt(4)]], [unknown(9)]), false, 'after the boundary');
    assert.equal(knownAfter([[boundaryAt(4)]], [unknown(0)]), true, 'before it');
    assert.equal(knownAfter([], [unknown(3)]), false);
    assert.equal(knownAfter([[]], [unknown(3)]), false);
  });

  test('in order, so a known item behind an unknown one leaves it unknown and one ahead of the boundary leaves the epoch known', () => {
    const batches = [[usageAt(1)], [boundaryAt(4)], [usageAt(6)]];
    assert.equal(knownAfter(batches, [unknown(2), known(5)]), true);
    assert.equal(knownAfter(batches, [known(2), unknown(5), known(7)]), false);
  });
});

describe('the items of a frame', () => {
  test('are taken as facts of the harness: an item that states a surface without a seal leaves the lines held as they were, and a seal holds what the sources carry', () => {
    const projection = projectionOf();
    const { use, result } = dshObservations(READ_A);
    feed(projection, [[at(use, 1), at(result, 2)]]);
    const before = JSON.stringify([...projection.current().heldPaths()]);
    const plain = projection.stage(frameOf([[usageAt(3)]], [known(3), { at: 4, sources: [{ paths: [{ path: A, write: [[1, 'x']] }] }], pruned: ['1:1:a'], rebase: false }]));
    assert.equal(plain.view.known, true);
    assert.equal(JSON.stringify([...plain.view.heldPaths()]), before);
    const sealed = projection.stage(frameOf([[usageAt(3)]], [known(3), { at: 4, sources: [{ paths: [{ path: A, write: [[1, 'x']] }] }], pruned: ['1:1:a'], rebase: true }]));
    assert.equal(sealed.view.known, true);
    assert.equal(JSON.stringify([...sealed.view.heldPaths()]), JSON.stringify([[A, [1]]]));
  });

  test('must ascend by `at`: a frame whose items do not is the caller\'s breach and `stage` throws before it publishes anything', () => {
    const projection = projectionOf();
    feed(projection, [[usageAt(1)]]);
    const view = projection.current();
    for (const surface of [[known(5), known(3)], [known(3), known(3)], [{ ...KNOWN, at: 1.5 }], [{ ...KNOWN, at: undefined }]]) {
      assert.throws(() => projection.stage(frameOf([[usageAt(9)]], surface)), /surface projection invariant/, JSON.stringify(surface));
    }
    assert.equal(projection.current(), view);
    assert.equal(projection.stage(frameOf([[usageAt(9)]], [known(3), known(5)])).view.known, true, 'a frame that follows is staged from the committed state');
  });
});
