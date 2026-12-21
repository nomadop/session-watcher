// test/history-render.test.js — the one place history is rendered as text: the layout rules and the printed-row cap
// (`CONTEXT.md` History Block, the plan's 渲染 contract). Pure: every case hands `renderHistory` its input and reads the text.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HISTORY_ROW_TOKENS, NOTE_PREVIEW_TOKENS } from '../lib/constants.js';
import { truncationMarker } from '../lib/turn-history-budget.js';
import {
  CUT_LINE, OTHERS_FOLDER, folderLine, isWithinRowCap, itemLines, memberHeader, noHitLine, noNotesLine, noteLines, notReadLine, olderLine, outsideLine, printItem, renderHistory,
  rowLines, topicLine, unmatchedLiteralsLine,
} from '../lib/history-render.js';

const ASCII_CAP = HISTORY_ROW_TOKENS * 3;   // DEFAULT_CTP: three ASCII characters to a token
const CJK_CAP = HISTORY_ROW_TOKENS;         // and one CJK character
const NOTE_CAP = NOTE_PREVIEW_TOKENS * 3;   // the same, for the window of a note

const user = (row, text, extra = {}) => ({ row, kind: 'U', text, ...extra });
const block = (start, end, { rows = [], note = 'a note', opening, unavailable = false } = {}) => ({
  block: { start, end, rows, note, ...(opening ? { opening } : {}), unavailable },
});
const member = (label, items, sourceLabel = `${label}-source`) => ({ label, sourceLabel, items });
const lines = text => text.split('\n');

// ── Layout ─────────────────────────────────────────────────────────────────────

test('a call row with a result writes the result address of its own member behind the kind, on every physical line', () => {
  const text = renderHistory({ members: [member('S3', [{ row: { row: 5, kind: 'C', text: 'first\nsecond', result: 9 } }, { row: { row: 6, kind: 'C', text: 'open' } }])] });
  assert.deepEqual(lines(text).slice(2), ['S3:5 C (result S3:9): first', 'S3:5 C (result S3:9): second', '', 'S3:6 C: open']);
});

test('a member header, a block header, its rows and its note, then the trailer, each group apart by one empty line', () => {
  const text = renderHistory({
    members: [member('S6', [
      block(4064, 4173, { rows: [user(4064, '[handoff loaded] first'), user(4120, 'second')], note: 'one\ntwo' }),
      block(4405, 4494, { opening: { kind: 'continues', address: 'S6:4279', cue: '"the words"' }, note: 'noted' }),
    ], 'session-e33ef8ab-…')],
    trailer: ['older: S1-S6:4063'],
  });
  assert.equal(text, [
    'S6  session-e33ef8ab-…',
    '',
    'S6:4064-4173',
    'S6:4064 U: [handoff loaded] first',
    'S6:4120 U: second',
    '| one',
    '| two',
    '',
    'S6:4405-4494',
    'continues S6:4279 U: "the words"',
    '| noted',
    '',
    'older: S1-S6:4063',
  ].join('\n'));
});

test('a block header is always the interval form, a one-row block included', () => {
  assert.deepEqual(lines(renderHistory({ members: [member('S2', [block(7, 7)])] })).slice(2, 3), ['S2:7-7']);
});

test('a block shows its rows in row order whatever order they are given, and its note after them', () => {
  const text = renderHistory({ members: [member('S1', [block(1, 9, { rows: [user(9, 'c'), user(1, 'a'), user(5, 'b')], note: 'n' })])] });
  assert.deepEqual(lines(text).slice(3), ['S1:1 U: a', 'S1:5 U: b', 'S1:9 U: c', '| n']);
});

test('rows of one row number keep the order they are given, and rows with no address come after the addressed ones in the order given', () => {
  const rows = [{ row: 5, kind: 'R', text: 'result' }, user(2, 'ask'), user(5, 'ask again'), user(null, 'x'), user(null, 'y')];
  const text = renderHistory({ members: [member('S1', [block(1, 9, { rows, note: 'n' })])] });
  assert.deepEqual(lines(text).slice(3), ['S1:2 U: ask', 'S1:5 R: result', 'S1:5 U: ask again', 'U: x', 'U: y', '| n']);
  const unavailable = renderHistory({ members: [member('S1', [block(null, null, { unavailable: true, rows: [user(null, 'second'), user(null, 'first')] })])] });
  assert.deepEqual(lines(unavailable).slice(3), ['U: second', 'U: first', '| a note']);
});

test('a row the caller gives to the renderer is not reordered in the caller\'s own array', () => {
  const rows = [user(9, 'c'), user(1, 'a')];
  renderHistory({ members: [member('S1', [block(1, 9, { rows })])] });
  assert.deepEqual(rows.map(({ row }) => row), [9, 1]);
});

test('a log row of no block stands apart from the blocks beside it, between them in the order given', () => {
  const text = renderHistory({
    members: [member('S1', [block(1, 3), { row: user(4, 'a quick question') }, block(6, 8)])],
  });
  assert.deepEqual(lines(text), [
    'S1  S1-source', '', 'S1:1-3', '| a note', '', 'S1:4 U: a quick question', '', 'S1:6-8', '| a note',
  ]);
});

test('every physical line of a text repeats the prefix, CRLF and a lone CR read as one line break each', () => {
  const text = renderHistory({ members: [member('S3', [{ row: user(10, 'first\r\nsecond\rthird\n\nfifth') }])] });
  assert.deepEqual(lines(text).slice(2), ['S3:10 U: first', 'S3:10 U: second', 'S3:10 U: third', 'S3:10 U: ', 'S3:10 U: fifth']);
});

test('an empty line of a note still carries the note prefix, and every physical line of it', () => {
  const text = renderHistory({ members: [member('S1', [block(1, 2, { note: 'first\r\n\r\nthird' })])] });
  assert.deepEqual(lines(text).slice(3), ['| first', '| ', '| third']);
  assert.deepEqual(noteLines('a\n\nb'), ['| a', '| ', '| b']);
});

test('the opening line comes after the block header and before the rows, and is shown whatever the blocks beside it', () => {
  const delivered = renderHistory({ members: [member('S1', [block(5, 6, { opening: { kind: 'delivered' }, rows: [user(5, 'x')] })])] });
  assert.deepEqual(lines(delivered).slice(2), ['S1:5-6', 'opens on a delivered message', 'S1:5 U: x', '| a note']);
  const continued = renderHistory({
    members: [member('S1', [
      block(1, 2, { opening: { kind: 'continues', address: 'S1:1', cue: '"a"' } }),
      block(3, 4, { opening: { kind: 'continues', address: 'S1:1', cue: '"a"' } }),
    ])],
  });
  assert.equal(lines(continued).filter(line => line === 'continues S1:1 U: "a"').length, 2, 'neither block leaves it to the other');
});

test('a member header opens each member that has content, once, and two members of one session each have their own', () => {
  const text = renderHistory({
    members: [
      member('S1', [block(1, 2)], 'log-a'),
      member('S2', [block(3, 4), block(6, 7)], 'log-a'),   // the same log as S1
      member('S3', [], 'log-b'),
    ],
  });
  assert.deepEqual(lines(text).filter(line => /^S\d  /.test(line)), ['S1  log-a', 'S2  log-a']);
  assert.equal(text.includes('S3'), false, 'a member with nothing to show has no header');
  assert.equal(memberHeader('S6', 'file.jsonl'), 'S6  file.jsonl');
  assert.equal(memberHeader('L2', ''), 'L2', 'a Source label of the empty string leaves the label alone');
});

test('an unavailable block names its member only, its rows carry no address and its note is kept', () => {
  const text = renderHistory({
    members: [member('S2', [
      block(null, null, { unavailable: true, rows: [user(null, 'asked this')], note: 'did that' }),
      { row: user(null, 'a lone question') },
    ])],
  });
  assert.deepEqual(lines(text), [
    'S2  S2-source', '', 'S2 (rows unavailable)', 'U: asked this', '| did that', '', 'U: a lone question',
  ]);
});

test('the trailer is the last lines, after one empty line, and with nothing before it it is the whole text', () => {
  const text = renderHistory({ members: [member('S1', [block(1, 2)])], trailer: ['cut: x', 'second'] });
  assert.deepEqual(lines(text).slice(-4), ['| a note', '', 'cut: x', 'second']);
  assert.equal(renderHistory({ members: [], trailer: [noNotesLine('S4-S2')] }), 'no notes in S4-S2');
  assert.equal(renderHistory({ members: [member('S1', [])], trailer: [olderLine('S1-S1:9')] }), 'older: S1-S1:9');
});

test('the text is the same on every call', () => {
  const input = { members: [member('S1', [block(1, 2, { rows: [user(1, 'a\nb')] })])], trailer: ['older: S1'] };
  assert.equal(renderHistory(input), renderHistory(input));
});

// ── The row cap ────────────────────────────────────────────────────────────────

const printedOf = (row, label = 'S1') => {
  const [, , ...rest] = lines(renderHistory({ members: [member(label, [{ row }])] }));
  return rest.map(line => line.slice(`${label}:${row.row} ${row.kind}: `.length)).join('\n');
};

test('a row at the cap is printed whole, one character past it is cut from the start with the count of the original', () => {
  const atCap = 'a'.repeat(ASCII_CAP);
  assert.equal(printedOf(user(1, atCap)), atCap);
  const past = 'a'.repeat(ASCII_CAP + 1);
  assert.equal(printedOf(user(1, past)), atCap + truncationMarker(ASCII_CAP + 1));
});

test('the cap is measured in tokens: a CJK row holds one character to a token', () => {
  assert.equal(printedOf(user(1, '字'.repeat(CJK_CAP))), '字'.repeat(CJK_CAP));
  assert.equal(printedOf(user(1, '字'.repeat(CJK_CAP + 1))), '字'.repeat(CJK_CAP) + truncationMarker(CJK_CAP + 1));
});

test('a cut text puts its marker on the last physical line only', () => {
  const printed = printedOf({ row: 1, kind: 'R', text: `${'x'.repeat(ASCII_CAP - 1)}\n${'y'.repeat(50)}` });
  const parts = printed.split('\n');
  assert.equal(parts.length, 2);
  assert.equal(parts[0].includes('truncated'), false);
  assert.ok(parts[1].endsWith(truncationMarker(ASCII_CAP - 1 + 1 + 50)));
});

test('isWithinRowCap draws the line at the cap for ASCII and for CJK', () => {
  assert.equal(isWithinRowCap('a'.repeat(ASCII_CAP)), true);
  assert.equal(isWithinRowCap('a'.repeat(ASCII_CAP + 1)), false);
  assert.equal(isWithinRowCap('字'.repeat(CJK_CAP)), true);
  assert.equal(isWithinRowCap('字'.repeat(CJK_CAP + 1)), false);
  assert.equal(isWithinRowCap(''), true);
});

const FOCUSED = (text, at, length) => printedOf({ row: 3, kind: 'R', text, focus: { at, length } });

test('a focus keeps its whole segment and the window fills the cap around it, with … on each side that was cut', () => {
  const text = `${'a'.repeat(1500)}NEEDLE${'b'.repeat(1500)}`;
  const printed = FOCUSED(text, 1500, 6);
  assert.ok(printed.startsWith('…') && printed.endsWith('…'));
  const window = printed.slice(1, -1);
  assert.equal(window.length, ASCII_CAP, 'the window is as wide as the cap allows');
  assert.ok(window.includes('NEEDLE'));
  assert.ok(text.includes(window), 'it is a stretch of the text itself');
  assert.equal(printed.includes('truncated'), false, 'no counted marker where the row is windowed');
});

test('only a side that was cut is marked: a focus at the start has no … before it, one at the end none after it', () => {
  const text = `NEEDLE${'b'.repeat(3000)}`;
  const head = FOCUSED(text, 0, 6);
  assert.equal(head.startsWith('…'), false);
  assert.equal(head.endsWith('…'), true);
  assert.equal(head.slice(0, -1).length, ASCII_CAP);
  const tail = FOCUSED(`${'b'.repeat(3000)}NEEDLE`, 3000, 6);
  assert.equal(tail.startsWith('…'), true);
  assert.equal(tail.endsWith('…'), false);
  assert.ok(tail.endsWith('NEEDLE'));
  assert.equal(tail.slice(1).length, ASCII_CAP);
});

test('a window never splits a surrogate pair, whichever side of a pair its cap falls on, and stays within the cap', () => {
  const LONE_HALF = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
  // One ASCII character on either side of the focus moves the pairs against the window's edges by an odd step.
  for (const before of ['', 'z']) {
    for (const after of ['', 'w']) {
      const text = `${'😀'.repeat(400)}${before}NEEDLE${after}${'😀'.repeat(400)}`;
      const printed = FOCUSED(text, 800 + before.length, 6);
      const window = printed.slice(1, -1);
      const label = JSON.stringify({ before, after });
      assert.ok(window.includes('NEEDLE'), label);
      assert.equal(isWithinRowCap(window), true, label);
      assert.equal(LONE_HALF.test(window), false, `no lone half ${label}`);
    }
  }
});

test('a row within the cap is printed whole whatever its focus', () => {
  assert.equal(FOCUSED('short NEEDLE text', 6, 6), 'short NEEDLE text');
});

test('a text the caller already cut is not cut again and carries the one marker of its original length', () => {
  const cut = 'a'.repeat(ASCII_CAP - 10);
  assert.equal(printedOf(user(1, cut, { cutFrom: 900 })), cut + truncationMarker(900));
  // Even a text past the cap is the caller's: the interface adds the marker and nothing else.
  const wide = 'b'.repeat(ASCII_CAP + 40);
  assert.equal(printedOf(user(1, wide, { cutFrom: 5000 })), wide + truncationMarker(5000));
});

// ── The window of a note ───────────────────────────────────────────────────────

const noteOf = (note, noteFocus) => {
  const text = renderHistory({ members: [member('S1', [{ block: { start: 1, end: 2, rows: [], unavailable: false, note, ...(noteFocus ? { noteFocus } : {}) } }])] });
  return lines(text).slice(3).map(line => line.slice(2)).join('\n');
};

test('a note with a focus prints the window around it, the whole focus in, as wide as the note preview, with … on each side that was cut', () => {
  const note = `${'a'.repeat(1500)}NEEDLE${'b'.repeat(1500)}`;
  const printed = noteOf(note, { at: 1500, length: 6 });
  assert.ok(printed.startsWith('…') && printed.endsWith('…'));
  assert.equal(printed.slice(1, -1).length, NOTE_CAP, 'the note preview is narrower than the row cap');
  assert.ok(note.includes(printed.slice(1, -1)) && printed.includes('NEEDLE'));
  assert.equal(printed.includes('truncated'), false);
  const head = noteOf(`NEEDLE${'b'.repeat(3000)}`, { at: 0, length: 6 });
  assert.equal(head.startsWith('…'), false);
  assert.equal(head.slice(0, -1).length, NOTE_CAP);
  const tail = noteOf(`${'b'.repeat(3000)}NEEDLE`, { at: 3000, length: 6 });
  assert.equal(tail.endsWith('…'), false);
  assert.equal(tail.slice(1).length, NOTE_CAP);
});

test('a note that fits the note preview prints whole with a focus, and as given without one however long it is', () => {
  assert.equal(noteOf('short NEEDLE note', { at: 6, length: 6 }), 'short NEEDLE note');
  const long = 'x'.repeat(NOTE_CAP * 5);
  assert.equal(noteOf(long), long, 'the renderer cuts no note: the caller does');
});

test('a focus longer than the note preview is printed whole with no context around it, one inside it gets the whole preview', () => {
  const focus = 'F'.repeat(NOTE_CAP + 50);
  assert.ok(isWithinRowCap(focus));
  assert.equal(noteOf(`${'a'.repeat(900)}${focus}${'b'.repeat(900)}`, { at: 900, length: focus.length }), `…${focus}…`);
  assert.equal(noteOf(`${'a'.repeat(900)}${focus}`, { at: 900, length: focus.length }), `…${focus}`);
  const exact = 'E'.repeat(NOTE_CAP);
  assert.equal(noteOf(`${'a'.repeat(900)}${exact}${'b'.repeat(900)}`, { at: 900, length: exact.length }), `…${exact}…`, 'a focus the width of the preview leaves no room either');
});

test('a windowed note keeps the note prefix on every physical line, an empty one included', () => {
  const note = `${'a'.repeat(1000)}\nNEEDLE\r\n\n${'b'.repeat(1000)}`;
  const printed = renderHistory({ members: [member('S1', [{ block: { start: 1, end: 2, rows: [], unavailable: false, note, noteFocus: { at: 1001, length: 6 } } }])] });
  const noteLinesOut = lines(printed).slice(3);
  assert.equal(noteLinesOut.length, 4);
  assert.ok(noteLinesOut[0].startsWith('| …a') && noteLinesOut[3].endsWith('b…'));
  assert.deepEqual(noteLinesOut.slice(1, 3), ['| NEEDLE', '| ']);
});

test('a note window never splits a surrogate pair', () => {
  const LONE_HALF = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
  for (const before of ['', 'z']) {
    const note = `${'😀'.repeat(400)}${before}NEEDLE${'😀'.repeat(400)}`;
    const printed = noteOf(note, { at: 800 + before.length, length: 6 }).slice(1, -1);
    assert.ok(printed.includes('NEEDLE'));
    assert.equal(LONE_HALF.test(printed), false);
  }
});

// ── The row writer shared with the carrier region ──────────────────────────────

test('the row writer writes the prefix on the text it is given and applies no cap', () => {
  const long = 'z'.repeat(ASCII_CAP * 4);
  assert.deepEqual(rowLines({ address: 'S4:12', kind: 'U', text: long }), [`S4:12 U: ${long}`]);
  assert.deepEqual(rowLines({ address: 'S4:12', kind: 'R', text: 'a\r\nb' }), ['S4:12 R: a', 'S4:12 R: b']);
  assert.deepEqual(rowLines({ address: null, kind: 'U', text: 'a\nb' }), ['U: a', 'U: b']);
});

// ── The fixed lines of a search ────────────────────────────────────────────────

test('the closing lines of a search are written here: the cut, the literals without a hit, a miss, the range outside, the members not read', () => {
  assert.equal(CUT_LINE, 'cut: more hits not listed; narrow range to list them');
  assert.equal(unmatchedLiteralsLine(['a b', 'say "hi"', 'new\nline']), 'no hit in the rows scanned: "a b", "say \\"hi\\"", "new\\nline"');
  assert.equal(noHitLine('S2:880-S6:4063'), 'no hit in S2:880-S6:4063');
  assert.equal(outsideLine('S2:880-S6:4063'), 'outside S2:880-S6:4063:');
  assert.equal(notReadLine(['S1', 'S4']), 'not read: S1, S4');
});

// ── The lines of a topic directory page ────────────────────────────────────────

test('a topic that stands alone on a page is its title with its white space as one space, whole', () => {
  assert.equal(topicLine('读 日志'), '读 日志');
  assert.equal(topicLine('  two\t words \n and  more  '), 'two words and more');
  const long = 'z'.repeat(ASCII_CAP * 4);
  assert.equal(topicLine(long), long, 'no cut');
});

test('a folder line is the handle: the names from the root, each followed by a slash, no space between', () => {
  assert.equal(folderLine(['战役二']), '战役二/');
  assert.equal(folderLine(['战役二', OTHERS_FOLDER]), '战役二/(others)/');
  assert.equal(folderLine(['a b', 'c d']), 'a b/c d/');
  assert.equal(OTHERS_FOLDER, '(others)');
});

// ── A printed item ─────────────────────────────────────────────────────────────

const overlong = () => 'x'.repeat(ASCII_CAP * 3);
const rawItems = () => [
  { row: user(9, `needle ${overlong()}`, { focus: { at: 0, length: 6 } }) },
  { row: { row: 5, kind: 'C', text: overlong(), result: 6 } },
  {
    block: {
      ...block(2, 8, {
        rows: [user(7, 'later'), user(2, `${overlong()} needle`, { focus: { at: ASCII_CAP * 3 + 1, length: 6 } }), user(4, 'cut from', { cutFrom: 90 })],
        note: `${'n'.repeat(NOTE_CAP * 2)} needle ${'m'.repeat(NOTE_CAP * 2)}`,
        opening: { kind: 'continues', address: 'S1:1', row: 1, cue: '"ask"' },
      }).block,
      noteFocus: { at: NOTE_CAP * 2 + 1, length: 6 },
    },
  },
];

test('a printed item shows as the raw item it was printed from does, every text cut or windowed once: the printed item is the shown text and nothing is left to cut', () => {
  const raw = rawItems();
  const shown = renderHistory({ members: [member('S1', raw)] });
  assert.equal(renderHistory({ members: [member('S1', raw.map(printItem))] }), shown);
  const noteLine = lines(shown).find(line => line.startsWith('| '));
  assert.ok(noteLine.startsWith('| …') && noteLine.endsWith('…') && noteLine.includes('needle') && noteLine.length <= NOTE_CAP + 5, 'the note is the window around its focus');
  assert.equal(lines(shown).filter(line => line.includes('x'.repeat(ASCII_CAP + 1))).length, 0, 'no row is longer than the cap');
  for (const item of raw.map(printItem)) {
    assert.equal(item.printed, true);
    const texts = item.row ? [item.row] : [...item.block.rows, { text: item.block.note }];
    for (const entry of texts) assert.equal('focus' in entry || 'cutFrom' in entry, false);
    assert.equal('noteFocus' in (item.block ?? {}), false);
  }
});

test('a printed item is not cut or windowed again: a text over the row cap that a printed item holds prints as it is, whole, and a note over the preview as it is', () => {
  const whole = overlong();
  const wholeNote = 'n'.repeat(NOTE_CAP * 2);
  const item = { printed: true, block: { start: 1, end: 3, unavailable: false, rows: [{ row: 2, kind: 'A', text: whole }], note: wholeNote } };
  assert.deepEqual(itemLines('S1', item), ['S1:1-3', `S1:2 A: ${whole}`, `| ${wholeNote}`]);
  assert.deepEqual(itemLines('S1', { printed: true, row: { row: 4, kind: 'U', text: whole } }), [`S1:4 U: ${whole}`]);
});

test('printing is done once: a printed item printed again is the same item, and a raw item\'s own rows are not reordered or changed in the caller\'s item', () => {
  const raw = rawItems();
  const before = JSON.stringify(raw);
  const printed = raw.map(printItem);
  assert.deepEqual(printed.map(printItem), printed);
  assert.equal(JSON.stringify(raw), before);
  assert.deepEqual(printed[2].block.rows.map(({ row }) => row), [2, 4, 7], 'the rows in the order they print');
});

test('the opening of a printed item is as it was given: with an address it prints that, with only the row number it prints that row of the member the block is listed under', () => {
  const printed = (opening) => ({ printed: true, block: { start: 5, end: 6, unavailable: false, opening, rows: [], note: null } });
  assert.deepEqual(itemLines('S3', printed({ kind: 'continues', address: 'S1:1', row: 1, cue: '"a"' })), ['S3:5-6', 'continues S1:1 U: "a"']);
  assert.deepEqual(itemLines('S3', printed({ kind: 'continues', row: 1, cue: '"a"' })), ['S3:5-6', 'continues S3:1 U: "a"']);
  assert.deepEqual(itemLines('S9', printed({ kind: 'delivered' })), ['S9:5-6', 'opens on a delivered message']);
});
