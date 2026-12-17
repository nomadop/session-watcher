// The proof of the lines the model was shown (`lib/surface-projection.js`, `shownOf` of its view) as one state in the order of the surface: what an original call's Attribution Record showed, what a carrier or the read message of a load writes (`frame.surface`'s `sources`), what a pruner's replacement result may have cut (`pruned`), and the synthetic calls `/sw-load` replays. The surface items are authored here; the DSH translation that states them has its own cases (`test/dsh.surface-facts.test.js`).
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';

import { UNKNOWN_VIEW } from '../lib/surface-projection.js';
import { reduceDshEvent } from '../lib/harness/dsh/transcript-observation.js';
import { INNER_SEAL_KIND } from '../lib/inner-seal/carrier.js';
import { editableTree, readResultText } from './helpers/attribution-fixtures.js';
import { loadReads, sessionLog, userMessage } from './helpers/dsh-events.js';
import {
  A, B, FILES, LINES_A, LINES_B, READ_A, READ_B, at, boundaryAt, callOf, falseFor, idOf, item, rows, sessionOf, shown, source, textOf, trueFor, usageAt,
  wrote,
} from './helpers/surface-frames.js';

const shownOf = (view, path, lines) => view.shownOf(path, shown(lines));

describe('the proof of the lines a source writes', () => {
  test('a source shows each line it writes, at its number and as its text, and no other line of its file or of another', () => {
    const { feed, view } = sessionOf();
    feed([[usageAt(1)]], [item(1, [source(wrote(A, LINES_A))])]);
    assert.deepEqual(shownOf(view(), A, LINES_A), trueFor(5));
    assert.deepEqual(view().shownOf(A, [{ number: 2, text: 'export const beta = 22;' }, { number: 6, text: 'export const zeta = 6;' }]), [false, false]);
    assert.deepEqual(view().shownOf(A, [{ number: 3, text: LINES_A[1] }]), [false], 'the text is another line\'s: the same text at another number');
    assert.deepEqual(shownOf(view(), B, LINES_B), falseFor(3));
  });

  test('is of word for word: a line that differs by its trailing space is none, though the fingerprint of an original read\'s line ignores it', () => {
    const { feed, view } = sessionOf();
    feed([[usageAt(1)]], [item(1, [source(wrote(A, ['let a = 1;']))])]);
    assert.deepEqual(view().shownOf(A, [{ number: 1, text: 'let a = 1; ' }]), [false]);
    assert.deepEqual(view().shownOf(A, [{ number: 1, text: 'let a = 1;' }]), [true]);
  });

  test('a line holding the closing tag of a system reminder has none, whoever shows it, and the lines around it are as they were', () => {
    const TAGGED = [...LINES_A.slice(0, 2), "const closing = '</system-reminder>';", ...LINES_A.slice(3)];
    const { feed, view } = sessionOf();
    feed([[usageAt(1)]], [item(1, [source(wrote(A, TAGGED))])]);
    assert.deepEqual(shownOf(view(), A, TAGGED), [true, true, false, true, true]);
  });

  test('a source of a view whose surface is not known proves nothing: the view answers none', () => {
    const { feed, view } = sessionOf();
    feed([[usageAt(1)]], [item(1, [source(wrote(A, LINES_A))]), { at: 2, unknown: true }]);
    assert.equal(view(), UNKNOWN_VIEW);
    assert.equal(shownOf(view(), A, LINES_A), null);
  });
});

describe('what a source\'s omit leaves out', () => {
  test('is its own writes alone: a line another source writes stands, and so does the proof an earlier read gave it', () => {
    const { feed, view } = sessionOf();
    feed([callOf(READ_A, 1, 2)]);
    feed([[usageAt(3)]], [item(3, [source(wrote(A, LINES_A, { omit: [2, 3] }))])]);
    assert.deepEqual(shownOf(view(), A, LINES_A), trueFor(5), 'the read showed 2 and 3, the source only omitted its own text of them');
    const other = sessionOf();
    other.feed([[usageAt(1)]], [item(1, [source(wrote(A, LINES_A.slice(0, 3))), source(wrote(A, LINES_A, { omit: [1, 2, 3] }))])]);
    assert.deepEqual(shownOf(other.view(), A, LINES_A), trueFor(5), 'the first source shows 1-3, the second writes 4-5');
  });

  test('is a line nobody else shows: no proof, whatever the chain of the file holds of it', () => {
    const { feed, view } = sessionOf();
    feed([[usageAt(1)]], [item(1, [source(wrote(A, LINES_A, { omit: [2, 4] }))])]);
    assert.deepEqual(shownOf(view(), A, LINES_A), [true, false, true, false, true]);
  });

  test('is read per source: a line every source that writes it omits has none, and one source that does not omit it proves it', () => {
    const both = sessionOf();
    both.feed([[usageAt(1)]], [item(1, [source(wrote(A, LINES_A, { omit: [2] })), source(wrote(A, LINES_A.slice(0, 3), { omit: [2] }))])]);
    assert.deepEqual(shownOf(both.view(), A, LINES_A), [true, false, true, true, true]);
    const one = sessionOf();
    one.feed([[usageAt(1)]], [item(1, [source(wrote(A, LINES_A, { omit: [2] })), source(wrote(A, LINES_A.slice(0, 3), { omit: [1, 3] }))])]);
    assert.deepEqual(shownOf(one.view(), A, LINES_A), trueFor(5), 'the second source does not omit line 2');
  });
});

describe('what clears the proof of a file', () => {
  const READ_THEN = [callOf(READ_A, 1, 2)];

  test('a withdrawn line has none, an original read\'s included, and a read that shows it again proves it again', () => {
    const { feed, view } = sessionOf();
    feed(READ_THEN);
    feed([[usageAt(3)]], [item(3, [source({ path: A, displayPath: A, withdraw: [2, 4] })])]);
    assert.deepEqual(shownOf(view(), A, LINES_A), [true, false, true, false, true]);
    feed([callOf({ ...READ_A, callId: 'again', args: { file_path: 'src/a.js', offset: 2, limit: 1 }, text: readResultText(A, LINES_A, { from: 2, to: 2 }) }, 4, 5)]);
    assert.deepEqual(shownOf(view(), A, LINES_A), [true, true, true, false, true], 'line 2 only: the read showed no other');
  });

  test('a state of unreadable or empty clears every line, one the chain wrote and one a read showed, and a later write proves again', () => {
    for (const state of ['unreadable', 'empty']) {
      const { feed, view } = sessionOf();
      feed(READ_THEN);
      feed([[usageAt(3)]], [item(3, [source(wrote(A, ['x'])), source({ path: A, displayPath: A, state, ...(state === 'unreadable' ? { reason: 'missing' } : {}) })])]);
      assert.deepEqual(shownOf(view(), A, LINES_A), falseFor(5), state);
      assert.deepEqual(shownOf(view(), A, ['x']), [false], state);
      feed([[usageAt(4)]], [item(4, [source(wrote(A, ['x'])), source({ path: A, displayPath: A, state }), source(wrote(A, LINES_A.slice(0, 2)))])]);
      assert.deepEqual(shownOf(view(), A, LINES_A), [true, true, false, false, false], `${state}: what the source after it writes`);
    }
  });

  test('a path a later source removes has none, and the other path is as it was', () => {
    const { feed, view } = sessionOf();
    feed([callOf(READ_A, 1, 2), callOf(READ_B, 3, 4)]);
    feed([[usageAt(5)]], [item(5, [{ ...source(), removed: [A] }])]);
    assert.deepEqual(shownOf(view(), A, LINES_A), falseFor(5));
    assert.deepEqual(shownOf(view(), B, LINES_B), trueFor(3));
  });

  test('a read is no stranger to a line a source wrote: it shows it again as the read returned it', () => {
    const { feed, view } = sessionOf();
    feed([[usageAt(1)]], [item(1, [source(wrote(A, ['stale text', ...LINES_A.slice(1)]))])]);
    assert.deepEqual(shownOf(view(), A, LINES_A), [false, true, true, true, true]);
    feed([callOf(READ_A, 2, 3)]);
    assert.deepEqual(shownOf(view(), A, LINES_A), trueFor(5), 'the read shows line 1 as the file has it');
  });
});

describe('a line that moved', () => {
  const ABOVE = 'export const zero = 0;';
  const inserted = [ABOVE, ...LINES_A];

  test('has no proof once a read of the file moves it, whoever showed it at the number it left, and the line the read shows at its own number has', () => {
    const tree = editableTree(FILES);
    const { feed, view } = sessionOf({ workingTree: tree.workingTree });
    // A carrier shows the five lines of the file, and the file gains one above them; the read shows the first line only.
    feed([[usageAt(1)]], [item(1, [source(wrote(A, LINES_A))], { rebase: true })]);
    assert.deepEqual(shownOf(view(), A, LINES_A), trueFor(5));
    tree.set({ ...FILES, [A]: textOf(inserted) });
    feed([callOf({ ...READ_A, callId: 'top', args: { file_path: 'src/a.js', offset: 1, limit: 1 }, text: readResultText(A, inserted, { from: 1, to: 1 }) }, 2, 3)]);
    assert.deepEqual(shownOf(view(), A, inserted), [true, false, false, false, false, false], 'the five lines moved down: shown at the numbers they left, never at the ones they are on');
    assert.deepEqual(view().heldOf(A).lines.map(line => [line.key, line.moved]), [[1, false], [2, true], [3, true], [4, true], [5, true], [6, true]]);
  });
});

describe('a result a pruner replaced', () => {
  const surfaceWith = (pruned, sources = [source(wrote(A, LINES_A), wrote(B, LINES_B))]) => [item(5, sources, { pruned })];

  test('leaves no proof of the files its call was attributed to, whoever shows their lines, and no other file is touched', () => {
    const { feed, view } = sessionOf();
    feed([callOf(READ_A, 1, 2), callOf(READ_B, 3, 4)]);
    feed([[usageAt(5)]], surfaceWith([idOf('a')]));
    assert.deepEqual(shownOf(view(), A, LINES_A), falseFor(5), 'the carrier writes A, and the read of A was replaced');
    assert.deepEqual(shownOf(view(), B, LINES_B), trueFor(3));
  });

  test('is the one the last item states: an item that names none gives the proof back', () => {
    const { feed, view } = sessionOf();
    feed([callOf(READ_A, 1, 2)]);
    feed([[usageAt(3)]], [item(3, [], { pruned: [idOf('a')] })]);
    assert.deepEqual(shownOf(view(), A, LINES_A), falseFor(5));
    feed([[usageAt(4)]], [item(4, [], { pruned: [] })]);
    assert.deepEqual(shownOf(view(), A, LINES_A), trueFor(5), 'the item states the surface as it is, and no replacement stands on it');
  });

  test('a replaced call the epoch has no fact of gives no proof for any file, and gives it back with the fact', () => {
    const { feed, view } = sessionOf();
    feed([callOf(READ_A, 1, 2), callOf(READ_B, 3, 4)]);
    feed([[usageAt(5)]], surfaceWith([idOf('lost')]));
    assert.deepEqual(shownOf(view(), A, LINES_A), falseFor(5));
    assert.deepEqual(shownOf(view(), B, LINES_B), falseFor(3));
    feed([callOf({ ...READ_A, callId: 'lost', args: { file_path: 'src/c.js' }, text: 'nothing' }, 6, 7)]);
    assert.deepEqual(shownOf(view(), B, LINES_B), trueFor(3), 'the call has its fact, and attributes nothing');
    assert.deepEqual(shownOf(view(), A, LINES_A), trueFor(5));
  });

  test('a replaced call of an epoch before the boundary is no fact of this one', () => {
    const { feed, view } = sessionOf();
    feed([callOf(READ_A, 1, 2), [boundaryAt(3)], callOf(READ_B, 4, 5)], [item(3, [source(wrote(A, LINES_A))], { pruned: [idOf('a')] })]);
    assert.deepEqual(shownOf(view(), A, LINES_A), falseFor(5));
    assert.deepEqual(shownOf(view(), B, LINES_B), falseFor(3), 'the surface still holds a replacement of a result this epoch has no fact of');
  });
});

describe('the sources of the surface', () => {
  test('are kept as the surface states them: one that extends the last states only what it adds, and the proof an original read gave stands', () => {
    const { feed, view } = sessionOf();
    feed([callOf(READ_A, 1, 2)]);
    const first = source(wrote(B, LINES_B));
    feed([[usageAt(3)]], [item(3, [first])]);
    feed([[usageAt(4)]], [item(4, [first, source(wrote(B, ['const extra = 1;'], { withdraw: [3] }))])]);
    assert.deepEqual(shownOf(view(), A, LINES_A), trueFor(5));
    assert.deepEqual(view().shownOf(B, [{ number: 1, text: 'const extra = 1;' }, { number: 2, text: LINES_B[1] }, { number: 3, text: LINES_B[2] }]), [true, true, false]);
  });

  test('that no longer extend the last are the whole proof afresh: a source off the surface takes its lines and the original reads with it', () => {
    const { feed, view } = sessionOf();
    feed([callOf(READ_A, 1, 2)]);
    const first = source(wrote(B, LINES_B));
    const second = source(wrote(A, LINES_A.slice(0, 2)));
    feed([[usageAt(3)]], [item(3, [first, second])]);
    assert.deepEqual(shownOf(view(), A, LINES_A), trueFor(5), 'read and source');
    assert.deepEqual(shownOf(view(), B, LINES_B), trueFor(3));
    feed([[usageAt(4)]], [item(4, [second])]);
    assert.deepEqual(shownOf(view(), B, LINES_B), falseFor(3), 'the source that left shows nothing');
    assert.deepEqual(shownOf(view(), A, LINES_A), [true, true, false, false, false], 'the read\'s proof went with the replacement: only the source that remains shows');
    // The same read, and the same source that stays as the only one: a list that extends keeps the read.
    const kept = sessionOf();
    kept.feed([callOf(READ_A, 1, 2)]);
    kept.feed([[usageAt(3)]], [item(3, [second])]);
    kept.feed([[usageAt(4)]], [item(4, [second])]);
    assert.deepEqual(shownOf(kept.view(), A, LINES_A), trueFor(5));
  });

  test('are told apart by identity: a copy of the source that was there is another source, and the list is no extension of the last', () => {
    const { feed, view } = sessionOf();
    feed([callOf(READ_B, 1, 2)]);
    const first = source(wrote(A, LINES_A.slice(0, 2)));
    feed([[usageAt(3)]], [item(3, [first])]);
    feed([[usageAt(4)]], [item(4, [structuredClone(first)])]);
    assert.deepEqual(shownOf(view(), B, LINES_B), falseFor(3), 'the proof begins again from the sources the item names, and the original read of B is not among them');
    assert.deepEqual(shownOf(view(), A, LINES_A), [true, true, false, false, false]);
  });

  test('an epoch boundary takes them: the epoch begins with no source and its first item states the surface as it is', () => {
    const { feed, view } = sessionOf();
    feed([[usageAt(1)]], [item(1, [source(wrote(A, LINES_A))])]);
    feed([[boundaryAt(2)]]);
    assert.deepEqual(shownOf(view(), A, LINES_A), falseFor(5));
    feed([[usageAt(3)]], [item(3, [source(wrote(B, LINES_B))])]);
    assert.deepEqual(shownOf(view(), B, LINES_B), trueFor(3));
    assert.deepEqual(shownOf(view(), A, LINES_A), falseFor(5));
  });
});

describe('the calls and results an item took off the surface', () => {
  const S = () => source(wrote(A, LINES_A.slice(0, 2)));

  test('take the proof of the original reads with them, though the sources are the ones there were: the proof is folded from the sources again', () => {
    const { feed, view } = sessionOf();
    feed([callOf(READ_A, 1, 2), callOf(READ_B, 3, 4), [usageAt(5)]], [item(5, [])]);
    assert.deepEqual(shownOf(view(), A, LINES_A), trueFor(5));
    feed([[usageAt(6)]], [item(6, [], { removed: [1, 2] })]);
    assert.deepEqual(shownOf(view(), A, LINES_A), falseFor(5));
    assert.deepEqual(shownOf(view(), B, LINES_B), falseFor(3), 'the proof of a read that stayed goes too: only what the sources prove is left');
  });

  test('leave the proof as it was where an item took none off: the same item states nothing removed', () => {
    const { feed, view } = sessionOf();
    feed([callOf(READ_A, 1, 2), callOf(READ_B, 3, 4), [usageAt(5)]], [item(5, [])]);
    feed([[usageAt(6)]], [item(6, [], { removed: [] })]);
    feed([[usageAt(7)]], [item(7, [])]);
    assert.deepEqual(shownOf(view(), A, LINES_A), trueFor(5));
    assert.deepEqual(shownOf(view(), B, LINES_B), trueFor(3));
  });

  test('leave the sources standing as they would fold alone, an extension of them included, and the lines held and the facts as they were', () => {
    const { feed, view } = sessionOf();
    feed([callOf(READ_A, 1, 2), callOf(READ_B, 3, 4), [usageAt(5)]], [item(5, [S()])]);
    const held = [...view().heldPaths()];
    const first = S();
    const taken = feed([[usageAt(6)]], [item(6, [first, source(wrote(B, LINES_B.slice(0, 1)))], { removed: [3, 4] })]);
    assert.deepEqual(shownOf(view(), A, LINES_A), [true, true, false, false, false], 'the source ahead of the removal');
    assert.deepEqual(shownOf(view(), B, LINES_B), [true, false, false], 'the source the item added, and no read');
    assert.deepEqual([...view().heldPaths()], held, 'what is held is what the reads left');
    assert.deepEqual(taken.facts, [], 'no restatement or any other fact is stated');
  });

  test('take the proof of a file a pruner replaced no more than they take any other: the cut stays with the call whose result it replaced', () => {
    const { feed, view } = sessionOf();
    feed([callOf(READ_A, 1, 2), callOf(READ_B, 3, 4), [usageAt(5)]], [item(5, [], { pruned: [idOf('a')] })]);
    feed([[usageAt(6)]], [item(6, [], { pruned: [idOf('a')], removed: [3, 4] })]);
    assert.deepEqual(shownOf(view(), A, LINES_A), falseFor(5));
    assert.deepEqual(shownOf(view(), B, LINES_B), falseFor(3));
  });
});

describe('a source of a shape the fold cannot read', () => {
  const GOOD = () => source(wrote(B, LINES_B));
  const BAD = {
    'a source that is no object': 'a carrier',
    'paths that are no array': { kind: INNER_SEAL_KIND, paths: 'a.js' },
    'an entry without a string path': source({ path: 3, write: rows(LINES_A) }),
    'a write entry that is no [number, string]': source({ path: A, write: [['1', LINES_A[0]]] }),
    'a withdraw that is no list of numbers': source({ path: A, write: rows(LINES_A), withdraw: 'all' }),
    'an omit that is no list of numbers': source({ path: A, write: rows(LINES_A), omit: [null] }),
    'a removed that is no list of strings': { ...source(wrote(A, LINES_A)), removed: [7] },
    'skills of no shape': { ...source(wrote(A, LINES_A)), skills: [{ text: 'no name' }] },
    'a source with no field the fold reads': { kind: INNER_SEAL_KIND },
  };

  for (const [label, bad] of Object.entries(BAD)) {
    test(`${label} is left out whole, with one diagnostic of the surface projection, and the source beside it is as it would be alone`, () => {
      const { feed, view } = sessionOf();
      const plan = feed([[usageAt(1)]], [item(1, [bad, GOOD()])]);
      assert.deepEqual(shownOf(view(), A, LINES_A), falseFor(5), 'no part of it proves');
      assert.deepEqual(shownOf(view(), B, LINES_B), trueFor(3));
      assert.deepEqual(plan.diagnostics.map(({ scope, code }) => [scope, code]), [['surface-projection', 'carrier_source_unrecognized']]);
      assert.equal(typeof plan.diagnostics[0].message, 'string');
    });
  }

  test('judged unrecognized in a frame is one diagnostic there, however many items of the frame name it, and it takes nothing from the good source ahead of it', () => {
    const { feed, view } = sessionOf();
    const good = GOOD();
    const bad = source({ path: B, withdraw: 'all', write: rows(['replacing text']) });
    const plan = feed([[usageAt(1)]], [item(1, [good, bad]), item(2, [good, bad])]);
    assert.deepEqual(shownOf(view(), B, LINES_B), trueFor(3));
    assert.equal(plan.diagnostics.filter(({ code }) => code === 'carrier_source_unrecognized').length, 1);
  });
});

describe('the calls /sw-load replays', () => {
  // The read message of a load over the first `count` lines of file A, as `renderFileEvidence` and `carryChanges` write it: the call's text and the message's `paths` state the same lines. The Source reduces it to a use of the replay frame and its result, at the ordinal of the message.
  function loadOf({ lines = LINES_A, count = 3 } = {}) {
    const stated = lines.slice(0, count);
    const [, message] = sessionLog([userMessage({ text: 'ask' }), loadReads({
      files: [{
        path: A, ranges: [{ offset: 1, limit: count }],
        text: `${A} (total lines: ${lines.length})\n${stated.map((text, index) => `${index + 1}: ${text}`).join('\n')}\n`,
        totalLines: lines.length, windows: [{ offset: 1, lines: shown(stated) }],
      }],
    })]);
    const observations = reduceDshEvent(message).observations;
    return { observations, message, ordinal: message.seq, surface: item(message.seq, [message.data.source]) };
  }

  test('keep the lines they attributed in the held set, and the message\'s own paths prove the lines it shows and no other', () => {
    const { feed, view } = sessionOf();
    const load = loadOf({ count: 2 });
    assert.equal(load.observations[0].frame, 'replay');
    feed([load.observations], [load.surface]);
    assert.deepEqual(view().heldPaths().get(A), [1, 2]);
    assert.deepEqual(shownOf(view(), A, LINES_A), [true, true, false, false, false]);
  });

  test('a file that moved before the load was attributed holds the lines where the tree has them, and the call proves none of them: the message shows the lines at the numbers the load stated, and no line of the moved file at its own', () => {
    const ABOVE = 'export const zero = 0;';
    const moved = [ABOVE, ...LINES_A];
    const { feed, view } = sessionOf({ files: { ...FILES, [A]: textOf(moved) } });
    const load = loadOf();
    feed([load.observations], [load.surface]);
    assert.deepEqual(view().heldPaths().get(A), [2, 3, 4], 'the call\'s lines are matched where the tree has them now');
    assert.deepEqual(shownOf(view(), A, LINES_A.slice(0, 3)), trueFor(3), 'the load showed these at 1 to 3');
    assert.deepEqual(shownOf(view(), A, moved.slice(0, 4)), falseFor(4), 'the lines at the numbers the call was matched at are no line the load showed there');
  });

  test('a line edited since the load was prepared is no line the call matched, and the message proves the line as it showed it, not the line the file has now', () => {
    const STALE = 'export const beta = 99;';
    const edited = [LINES_A[0], STALE, ...LINES_A.slice(2)];
    const { feed, view } = sessionOf({ files: { ...FILES, [A]: textOf(edited) } });
    const load = loadOf();
    feed([load.observations], [load.surface]);
    assert.deepEqual(view().heldPaths().get(A), [1, 3], 'the held set is what the call\'s text matched');
    assert.deepEqual(shownOf(view(), A, LINES_A.slice(0, 3)), trueFor(3), 'the proof is the message\'s');
    assert.deepEqual(view().shownOf(A, [{ number: 2, text: STALE }]), [false], 'the edited line is another text at the number the message showed it at');
  });

  test('a file that moved between the load and the reread has no proof for a line whose number is not the original\'s', () => {
    const tree = editableTree(FILES);
    const { feed, view } = sessionOf({ workingTree: tree.workingTree });
    const load = loadOf();
    feed([load.observations], [load.surface]);
    const ABOVE = 'export const zero = 0;';
    const moved = [ABOVE, ...LINES_A];
    tree.set({ ...FILES, [A]: textOf(moved) });
    assert.deepEqual(shownOf(view(), A, moved.slice(0, 4)), falseFor(4), 'every line stands at a number the load did not show it at');
    assert.deepEqual(shownOf(view(), A, LINES_A.slice(0, 3)), trueFor(3), 'the load showed these at 1 to 3 whatever the file says now');
  });

  test('a read result that shows a line after the load proves it again, whether or not the load showed it', () => {
    const { feed, view } = sessionOf();
    const load = loadOf({ count: 2 });
    feed([load.observations], [load.surface]);
    assert.deepEqual(view().shownOf(A, [{ number: 3, text: LINES_A[2] }]), [false]);
    feed([callOf({ ...READ_A, callId: 'rest', args: { file_path: 'src/a.js', offset: 3, limit: 3 }, text: readResultText(A, LINES_A, { from: 3, to: 5 }) }, load.ordinal + 1, load.ordinal + 2)]);
    assert.deepEqual(shownOf(view(), A, LINES_A), trueFor(5));
  });
});
