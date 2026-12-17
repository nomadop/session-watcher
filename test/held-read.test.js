// The read guard's line rule (`lib/held-read.js`) over the view the real Surface Projection leaves: what a call's text left the model shown, read through `shownOf`.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';

import { isLineHeld } from '../lib/held-read.js';
import { readResultText, surfaceViewAfter } from './helpers/attribution-fixtures.js';

const FILE = '/repo/src/a.js';
const LINES = ['export const alpha = 1;', 'export const beta = 2;', 'export const gamma = 3;', 'export const delta = 4;', 'export const epsilon = 5;'];
const textOf = lines => `${lines.join('\n')}\n`;
const shown = (lines, from = 1) => lines.map((text, index) => ({ number: from + index, text }));

// The view after the calls in order; a call that carries `files` finds the tree as they say.
const viewAfter = (calls, files = { [FILE]: textOf(LINES) }) => surfaceViewAfter(calls, files);

const READ = { name: 'read', args: { file_path: 'src/a.js' }, text: readResultText(FILE, LINES) };
// The numbers of the lines of a read that the view proves shown, in the order the read returned them.
const heldIn = (lines, view, key = FILE) => {
  const proven = view.shownOf(key, lines);
  return lines.filter((_, at) => proven[at]).map(line => line.number);
};

describe('the view', () => {
  test('over the real interpreter it holds the lines a read returned', () => {
    assert.deepEqual(viewAfter([READ]).heldOf(FILE).lines.map(({ key }) => key), [1, 2, 3, 4, 5]);
  });
});

describe('a read of lines the view proves', () => {
  const view = viewAfter([READ]);

  test('every line held word for word is held, whatever window of them was read', () => {
    assert.deepEqual(heldIn(shown(LINES), view), [1, 2, 3, 4, 5]);
    assert.deepEqual(heldIn(shown(LINES.slice(1, 3), 2), view), [2, 3]);
  });

  test('a line past what the view proves, a line of other text and lines a line number off are each not held, and the lines around them are', () => {
    assert.deepEqual(heldIn(shown([...LINES, 'export const zeta = 6;']), view), [1, 2, 3, 4, 5]);
    assert.deepEqual(heldIn(shown([LINES[0], 'export const beta = 22;', ...LINES.slice(2)]), view), [1, 3, 4, 5]);
    assert.deepEqual(heldIn(shown(LINES.slice(1), 1), view), []);
  });

  test('a line whose trailing space changed in length is not the held line, though its fingerprint is', () => {
    const padded = [LINES[0], `${LINES[1]} `, ...LINES.slice(2)];
    assert.deepEqual(heldIn(shown(padded), view), [1, 3, 4, 5]);
  });

  test('a read with no line holds none, and nor does a file the view proves none of', () => {
    assert.deepEqual(heldIn([], view), []);
    assert.deepEqual(heldIn(shown(LINES), view, '/repo/src/other.js'), []);
  });

  test('a long line the read cut is not the file\'s line', () => {
    const cut = [LINES[0], `${LINES[1].slice(0, 10)}... (line truncated to 10 chars)`, ...LINES.slice(2)];
    assert.deepEqual(heldIn(shown(cut), view), [1, 3, 4, 5]);
  });

  test('CJK text is compared as the view proves it', () => {
    const cjk = ['const 名 = "一";', 'const 姓 = "二";'];
    const held = viewAfter([{ name: 'read', args: { file_path: 'src/a.js' }, text: readResultText(FILE, cjk) }], { [FILE]: textOf(cjk) });
    assert.deepEqual(heldIn(shown(cjk), held), [1, 2]);
    assert.deepEqual(heldIn(shown(['const 名 = "三";', cjk[1]]), held), [2]);
  });
});

describe('one returned line against the entry the view\'s proof holds at its number', () => {
  // The entry the proof of line `number` holds: the fingerprint the view keeps of it, and the length it was shown at.
  const held = viewAfter([READ]).heldOf(FILE).lines;
  const entryAt = number => ({ fp: held.find(({ key }) => key === number).fp, chars: LINES[number - 1].length });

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
  // A carrier writes the closing tag escaped, so the context holds that line in another text than the file's, though the view holds the line the file has.
  const TAGGED = [...LINES.slice(0, 2), "const closing = '</system-reminder>';", ...LINES.slice(3)];
  const view = viewAfter([{ name: 'read', args: { file_path: 'src/a.js' }, text: readResultText(FILE, TAGGED) }], { [FILE]: textOf(TAGGED) });

  test('that line is not held, whichever lines a read returns besides, and the lines around it still are', () => {
    assert.deepEqual(heldIn(shown(TAGGED), view), [1, 2, 4, 5]);
    assert.deepEqual(heldIn(shown(TAGGED.slice(2, 3), 3), view), []);
    assert.deepEqual(heldIn(shown(TAGGED.slice(1, 4), 2), view), [2, 4]);
    assert.deepEqual(heldIn(shown(TAGGED.slice(0, 2)), view), [1, 2]);
    assert.deepEqual(heldIn(shown(TAGGED.slice(3), 4), view), [4, 5]);
  });

  test('the same lines with the tag written as the carrier escapes it are held as any line is', () => {
    const escaped = TAGGED.map(line => line.replace('</system-reminder>', '<\\/system-reminder>'));
    const held = viewAfter([{ name: 'read', args: { file_path: 'src/a.js' }, text: readResultText(FILE, escaped) }], { [FILE]: textOf(escaped) });
    assert.deepEqual(heldIn(shown(escaped), held), [1, 2, 3, 4, 5]);
  });
});

describe('what another tool left in the view', () => {
  test('lines a `cat` showed as they stand, with no row number, are held as the read returns them', () => {
    const view = viewAfter([{ name: 'bash', args: { command: 'cat src/a.js' }, text: textOf(LINES) }]);
    assert.deepEqual(heldIn(shown(LINES), view), [1, 2, 3, 4, 5]);
  });

  test('a file rewritten after it was read has other fingerprints at the lines it changed, so those lines are not held', () => {
    const view = viewAfter([READ]);
    const changed = [LINES[0], 'export const beta = 20;', ...LINES.slice(2)];
    assert.deepEqual(heldIn(shown(changed), view), [1, 3, 4, 5]);
    assert.deepEqual(heldIn(shown(changed.slice(2), 3), view), [3, 4, 5], 'the lines it left alone still are');
  });
});

describe('lines that moved since they were shown', () => {
  const ABOVE = 'export const zero = 0;';
  const inserted = [ABOVE, ...LINES];
  // The whole file is read, a line is put above it, and a read of that line alone touches the file: the lines the model was shown move down one number.
  const view = viewAfter([
    READ,
    { files: { [FILE]: textOf(inserted) }, name: 'read', args: { file_path: 'src/a.js', offset: 1, limit: 1 }, text: readResultText(FILE, inserted, { from: 1, to: 1 }) },
  ]);

  test('a moved line is not held, though it shows as many characters at its new number as at its old one', () => {
    assert.deepEqual(heldIn(shown(inserted), view), [1]);
    assert.deepEqual(heldIn(shown(LINES, 2), view), []);
  });

  test('the line the touching call showed at its own number is held', () => {
    assert.deepEqual(heldIn(shown([ABOVE]), view), [1]);
  });

  test('a moved line shown again at its new number is held from then on', () => {
    const again = viewAfter([
      READ,
      { files: { [FILE]: textOf(inserted) }, name: 'read', args: { file_path: 'src/a.js' }, text: readResultText(FILE, inserted) },
    ]);
    assert.deepEqual(heldIn(shown(inserted), again), [1, 2, 3, 4, 5, 6]);
  });
});
