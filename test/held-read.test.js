// The read guard's line rule (`lib/held-read.js`) over a scratch the real tool-evidence interpreter keeps: what a call's text left in it, read through the view (`lib/scratch-view.js`) that wraps the interpreter a Projection is built with.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';

import { isLineHeld } from '../lib/held-read.js';
import { createScratchView } from '../lib/scratch-view.js';
import { createDshMeasurementProjection } from '../lib/harness/dsh/measurement-projection.js';
import { CWD, dshObservations, dshRig, editableTree, readResultText, resolveModelPolicy } from './helpers/attribution-fixtures.js';

const FILE = '/repo/src/a.js';
const LINES = ['export const alpha = 1;', 'export const beta = 2;', 'export const gamma = 3;', 'export const delta = 4;', 'export const epsilon = 5;'];
const textOf = lines => `${lines.join('\n')}\n`;
const shown = (lines, from = 1) => lines.map((text, index) => ({ number: from + index, text }));

// A Projection built over the view, fed the calls in order, and the scratch the view then reads. A call that carries `files` finds the tree as they say.
function scratchAfter(calls, files = { [FILE]: textOf(LINES) }) {
  const tree = editableTree(files);
  const rig = dshRig({ workingTree: tree.workingTree });
  const view = createScratchView();
  const projection = createDshMeasurementProjection({ cwd: CWD, resolveModelPolicy, ...view.observing(rig.interpreters) });
  calls.forEach((call, index) => {
    if (call.files !== undefined) tree.set(call.files);
    const { use, result } = dshObservations({ ...call, callId: `call_${index + 1}` });
    projection.project(use, {});
    projection.project(result, {});
  });
  return view.read();
}

const READ = { name: 'read', args: { file_path: 'src/a.js' }, text: readResultText(FILE, LINES) };
const entryAtOf = (scratch, key = FILE) => number => scratch.get(key)?.get(number);
// The numbers of the lines of a read that the scratch holds, in the order the read returned them.
const heldIn = (lines, entryAt) => lines.filter(line => isLineHeld(line, entryAt(line.number))).map(line => line.number);

describe('the scratch view', () => {
  test('it holds no scratch before a call and the Map a call was handed after it, whichever interpreter function took it', () => {
    const view = createScratchView();
    assert.equal(view.read(), null);
    const seen = [];
    const wrapped = view.observing({
      interpretToolUse: (...args) => { seen.push(args); return 'used'; },
      completeToolResult: (...args) => { seen.push(args); return 'completed'; },
    });
    const first = new Map();
    assert.equal(wrapped.interpretToolUse('a', 'b', { scratch: first }), 'used');
    assert.equal(view.read(), first);
    const second = new Map();
    assert.equal(wrapped.completeToolResult('p', 'o', 'c', { scratch: second }), 'completed');
    assert.equal(view.read(), second, 'a Projection that is built again hands the next call a new Map');
    assert.deepEqual(seen.map(args => args.length), [3, 4], 'each function is called with the arguments it was given');
    assert.equal(wrapped.interpretToolUse('a', 'b'), 'used');
    assert.equal(view.read(), second, 'a call handed no scratch leaves the view as it was');
  });

  test('over the real interpreter the scratch holds the lines a read returned', () => {
    const scratch = scratchAfter([READ]);
    assert.deepEqual([...scratch.get(FILE).keys()], [1, 2, 3, 4, 5]);
  });
});

describe('a read of lines the scratch holds', () => {
  const scratch = scratchAfter([READ]);

  test('every line held word for word is held, whatever window of them was read', () => {
    assert.deepEqual(heldIn(shown(LINES), entryAtOf(scratch)), [1, 2, 3, 4, 5]);
    assert.deepEqual(heldIn(shown(LINES.slice(1, 3), 2), entryAtOf(scratch)), [2, 3]);
  });

  test('a line past what the scratch holds, a line of other text and lines a line number off are each not held, and the lines around them are', () => {
    assert.deepEqual(heldIn(shown([...LINES, 'export const zeta = 6;']), entryAtOf(scratch)), [1, 2, 3, 4, 5]);
    assert.deepEqual(heldIn(shown([LINES[0], 'export const beta = 22;', ...LINES.slice(2)]), entryAtOf(scratch)), [1, 3, 4, 5]);
    assert.deepEqual(heldIn(shown(LINES.slice(1), 1), entryAtOf(scratch)), []);
  });

  test('a line whose trailing space changed in length is not the held line, though its fingerprint is', () => {
    const padded = [LINES[0], `${LINES[1]} `, ...LINES.slice(2)];
    assert.deepEqual(heldIn(shown(padded), entryAtOf(scratch)), [1, 3, 4, 5]);
  });

  test('a read with no line holds none, and nor does a file the scratch holds none of', () => {
    assert.deepEqual(heldIn([], entryAtOf(scratch)), []);
    assert.deepEqual(heldIn(shown(LINES), entryAtOf(scratch, '/repo/src/other.js')), []);
  });

  test('a long line the read cut is not the file\'s line', () => {
    const cut = [LINES[0], `${LINES[1].slice(0, 10)}... (line truncated to 10 chars)`, ...LINES.slice(2)];
    assert.deepEqual(heldIn(shown(cut), entryAtOf(scratch)), [1, 3, 4, 5]);
  });

  test('CJK text is compared as the scratch holds it', () => {
    const cjk = ['const 名 = "一";', 'const 姓 = "二";'];
    const held = scratchAfter([{ name: 'read', args: { file_path: 'src/a.js' }, text: readResultText(FILE, cjk) }], { [FILE]: textOf(cjk) });
    assert.deepEqual(heldIn(shown(cjk), entryAtOf(held)), [1, 2]);
    assert.deepEqual(heldIn(shown(['const 名 = "三";', cjk[1]]), entryAtOf(held)), [2]);
  });
});

describe('one returned line against the entry the scratch holds at its number', () => {
  const entryAt = entryAtOf(scratchAfter([READ]));

  test('is held where the text and the entry agree, and is not where the text, the entry, its move or the reminder frame differ', () => {
    const [first] = shown(LINES);
    assert.equal(isLineHeld(first, entryAt(1)), true);
    assert.equal(isLineHeld({ number: 1, text: 'export const alpha = 10;' }, entryAt(1)), false);
    assert.equal(isLineHeld(first, undefined), false);
    assert.equal(isLineHeld(first, { ...entryAt(1), moved: true }), false);
    const reminder = { number: 1, text: 'a </system-reminder> b' };
    assert.equal(isLineHeld(reminder, { fp: entryAt(1).fp, chars: reminder.text.length }), false, 'a line the reminder frame escapes');
  });
});

describe('a line with the reminder\'s closing tag', () => {
  // A carrier writes the closing tag escaped, so the context holds that line in another text than the file's, though the scratch holds the line the file has.
  const TAGGED = [...LINES.slice(0, 2), "const closing = '</system-reminder>';", ...LINES.slice(3)];
  const scratch = scratchAfter([{ name: 'read', args: { file_path: 'src/a.js' }, text: readResultText(FILE, TAGGED) }], { [FILE]: textOf(TAGGED) });

  test('that line is not held, whichever lines a read returns besides, and the lines around it still are', () => {
    assert.deepEqual(heldIn(shown(TAGGED), entryAtOf(scratch)), [1, 2, 4, 5]);
    assert.deepEqual(heldIn(shown(TAGGED.slice(2, 3), 3), entryAtOf(scratch)), []);
    assert.deepEqual(heldIn(shown(TAGGED.slice(1, 4), 2), entryAtOf(scratch)), [2, 4]);
    assert.deepEqual(heldIn(shown(TAGGED.slice(0, 2)), entryAtOf(scratch)), [1, 2]);
    assert.deepEqual(heldIn(shown(TAGGED.slice(3), 4), entryAtOf(scratch)), [4, 5]);
  });

  test('the same lines with the tag written as the carrier escapes it are held as any line is', () => {
    const escaped = TAGGED.map(line => line.replace('</system-reminder>', '<\\/system-reminder>'));
    const held = scratchAfter([{ name: 'read', args: { file_path: 'src/a.js' }, text: readResultText(FILE, escaped) }], { [FILE]: textOf(escaped) });
    assert.deepEqual(heldIn(shown(escaped), entryAtOf(held)), [1, 2, 3, 4, 5]);
  });
});

describe('what another tool left in the scratch', () => {
  test('lines a `cat` showed as they stand, with no row number, are held as the read returns them', () => {
    const scratch = scratchAfter([{ name: 'bash', args: { command: 'cat src/a.js' }, text: textOf(LINES) }]);
    assert.deepEqual(heldIn(shown(LINES), entryAtOf(scratch)), [1, 2, 3, 4, 5]);
  });

  test('a file rewritten after it was read has other fingerprints at the lines it changed, so those lines are not held', () => {
    const scratch = scratchAfter([READ]);
    const changed = [LINES[0], 'export const beta = 20;', ...LINES.slice(2)];
    assert.deepEqual(heldIn(shown(changed), entryAtOf(scratch)), [1, 3, 4, 5]);
    assert.deepEqual(heldIn(shown(changed.slice(2), 3), entryAtOf(scratch)), [3, 4, 5], 'the lines it left alone still are');
  });
});

describe('lines that moved since they were shown', () => {
  const ABOVE = 'export const zero = 0;';
  const inserted = [ABOVE, ...LINES];
  // The whole file is read, a line is put above it, and a read of that line alone touches the file: the lines the model was shown move down one number.
  const scratch = scratchAfter([
    READ,
    { files: { [FILE]: textOf(inserted) }, name: 'read', args: { file_path: 'src/a.js', offset: 1, limit: 1 }, text: readResultText(FILE, inserted, { from: 1, to: 1 }) },
  ]);

  test('a moved line is not held, though it shows as many characters at its new number as at its old one', () => {
    assert.deepEqual(heldIn(shown(inserted), entryAtOf(scratch)), [1]);
    assert.deepEqual(heldIn(shown(LINES, 2), entryAtOf(scratch)), []);
  });

  test('the line the touching call showed at its own number is held', () => {
    assert.deepEqual(heldIn(shown([ABOVE]), entryAtOf(scratch)), [1]);
  });

  test('a moved line shown again at its new number is held from then on', () => {
    const again = scratchAfter([
      READ,
      { files: { [FILE]: textOf(inserted) }, name: 'read', args: { file_path: 'src/a.js' }, text: readResultText(FILE, inserted) },
    ]);
    assert.deepEqual(heldIn(shown(inserted), entryAtOf(again)), [1, 2, 3, 4, 5, 6]);
  });
});
