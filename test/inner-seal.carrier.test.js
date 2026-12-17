// The inner-seal carrier's `source` and its one renderer: the content a stored `source` renders to, where its B and its
// state block stand, the order of the events a carrier cites, and what the carrier's own read of the working tree stores.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';

import { existsSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import nodePath, { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  CARRIER_WORDING, INNER_SEAL_KIND, assembleCarrierSource, callSeqOf, carrierPrefixOf, renderCarrier, sourceEventSeqsOf, userSlotSeqsOf,
} from '../lib/inner-seal/carrier.js';
import { renderState } from '../lib/inner-seal/state-block.js';
import { CARRIED_WORDING, carriedNote, carryChanges, foldCarried, renderCarried } from '../lib/carried-evidence.js';
import { CARRIER_TABLE } from '../lib/harness/dsh/carrier-table.js';
import { createNodeWorkingTree } from '../lib/working-tree.js';
import { readObserved } from '../dsh/src/observed-read.js';
import { splitFrame, unframed } from './helpers/reminder-frame.js';

const carrier = ({ paths = [], removed, skills } = {}) => ({
  kind: INNER_SEAL_KIND, v: 1, slots: [], paths,
  ...(removed === undefined ? {} : { removed }), ...(skills === undefined ? {} : { skills }),
});

const FILE_BYTES = 10_000;

const joined = blocks => blocks.map(block => (block.type === 'text' ? block.text : '[file]')).join('');

// One seal over `view`: the changes against the fold of the carriers before it, made into the next carrier.
const sealed = (chain, view) => ({ kind: INNER_SEAL_KIND, v: 1, slots: [], ...carryChanges(foldCarried(chain), view) });

const BODY = ['alpha line of some length to show', 'beta line of some length to show', 'gamma line of some length to show'];
const entryOf = (path, first, texts, extra = {}) => ({
  path, displayPath: path, totalLines: 40, state: 'readable', write: texts.map((text, at) => [first + at, text]), ...extra,
});

// ── The body ─────────────────────────────────────────────────────────────────

const FILE = { attachmentId: 'att-file', name: 'notes.txt', bytes: 12 };
const SAVED = { attachmentId: 'att-saved', name: 'shot.png', bytes: 40 };

const SOURCE = {
  kind: INNER_SEAL_KIND, v: 1,
  slots: [
    { seqs: [4, 5], text: 'The user asked for the parser.', attachments: [{ file: FILE }] },
    { seqs: [7], text: 'The agent read the module.', attachments: [{ file: SAVED, image: { attachmentId: 'att-image', name: 'screen.png' } }] },
    { seqs: [9, 10], text: '' },
  ],
  paths: [
    { path: '/r/a.txt', displayPath: '/shown/a.txt', totalLines: 9, state: 'readable', write: [[1, 'one'], [2, 'two'], [5, 'five']], withdraw: [3, 4, 7] },
    { path: '/r/e.txt', displayPath: '/shown/e.txt', state: 'empty', withdraw: [1] },
    { path: '/r/m.txt', displayPath: '/shown/m.txt', state: 'unreadable', reason: 'missing' },
    { path: '/r/back.txt', displayPath: '/shown/back.txt', state: 'readable' },
  ],
  removed: ['/r/gone.txt'],
  skills: [{ name: 'tdd', text: 'Test first.' }, { name: 'grill', removed: true }],
};

describe('the body', () => {
  test('renders C slot by slot under the address sentence with each slot\'s attachments after its line, then B entry by entry, written runs under their seal-time path and line count shown once per file, each text block breaking from the block before it and to a file after it, B after a blank line', () => {
    const W = CARRIER_WORDING;
    assert.deepEqual(unframed(renderCarrier(SOURCE, CARRIER_TABLE)), [
      { type: 'text', text: `${[CARRIER_TABLE.addresses, `${W.slotLine([4, 5])}The user asked for the parser.`].join('\n')}\n` },
      { type: 'file', attachment: FILE },
      { type: 'text', text: `\n${[`${W.slotLine([7])}The agent read the module.`, W.imageSaved('screen.png', CARRIER_TABLE.imageReadTool)].join('\n')}\n` },
      { type: 'file', attachment: SAVED },
      { type: 'text', text: `\n${W.slotLine([9, 10])}` },
      {
        type: 'text',
        text: `\n\n${[
          carriedNote(),
          '/shown/a.txt (total lines: 9)\n1: one\n2: two\n--\n5: five',
          CARRIED_WORDING.empty('/shown/e.txt'),
          CARRIED_WORDING.unreadable('/shown/m.txt', 'missing'),
          CARRIED_WORDING.skill('tdd', 'Test first.'),
        ].join('\n\n')}`,
      },
    ]);
  });

  test('a line in omit is left out of the body with nothing in its place: the lines that remain are runs of their own under the path, and no omitted row is in the body', () => {
    const DELTA = 'delta line of some length to show';
    const entry = entryOf('/r/a.txt', 6, [...BODY, DELTA], { displayPath: '/shown/a.txt' });
    const source = carrier({ paths: [{ ...entry, write: [...entry.write, [12, 'twelfth line']], omit: [7, 8, 9] }] });
    const body = unframed(renderCarrier(source, CARRIER_TABLE)).at(-1).text;
    assert.equal(body, `\n\n${[carriedNote(), `/shown/a.txt (total lines: 40)\n6: ${BODY[0]}\n--\n12: twelfth line`].join('\n\n')}`);
    for (const text of [BODY[1], BODY[2], DELTA]) assert.ok(!body.includes(text), text);
  });

  test('a file whose written lines are all in omit has no path header and no run, whatever else its entry holds; a carrier with nothing else in B renders C alone', () => {
    const omitting = (extra = {}) => ({ ...entryOf('/r/a.txt', 6, BODY, { displayPath: '/shown/a.txt', omit: [6, 7, 8], ...extra }) });
    for (const extra of [{}, { withdraw: [1, 2, 3] }]) {
      const blocks = unframed(renderCarrier({ ...carrier({ paths: [omitting(extra)] }), slots: [{ seqs: [3], text: 'Done.' }] }, CARRIER_TABLE));
      assert.deepEqual(blocks, [{ type: 'text', text: [CARRIER_TABLE.addresses, `${CARRIER_WORDING.slotLine([3])}Done.`].join('\n') }]);
    }
  });

  describe('what a carrier no longer carries', () => {
    const withdrawing = { path: '/r/a.txt', displayPath: '/shown/a.txt', withdraw: [3, 4, 7] };
    const readable = { path: '/r/back.txt', displayPath: '/shown/back.txt', state: 'readable' };

    test('is no part of B: a source that withdraws lines, removes paths or skills or turns a path readable with no line to write renders C alone', () => {
      const only = [
        carrier({ paths: [withdrawing] }),
        carrier({ paths: [readable] }),
        carrier({ removed: ['/r/gone.txt', '/r/other.txt'] }),
        carrier({ skills: [{ name: 'grill', removed: true }] }),
        carrier({ paths: [withdrawing, readable], removed: ['/r/gone.txt'], skills: [{ name: 'grill', removed: true }] }),
      ];
      for (const source of only) {
        assert.deepEqual(renderCarrier({ ...source, slots: [{ seqs: [3], text: 'Done.' }] }, CARRIER_TABLE).map(block => block.type), ['text'], 'C alone');
      }
    });
  });

  test('renderCarried is the text of the carrier\'s B block without the break that block opens with', () => {
    const body = unframed(renderCarrier(SOURCE, CARRIER_TABLE)).at(-1).text;
    assert.ok(body.startsWith('\n\n'));
    assert.equal(renderCarried(SOURCE), body.slice(2));
  });

  test('a carrier that changes no B evidence renders C alone', () => {
    const blocks = unframed(renderCarrier({ kind: INNER_SEAL_KIND, v: 1, slots: [{ seqs: [3], text: 'Done.' }], paths: [] }, CARRIER_TABLE));
    assert.deepEqual(blocks, [{ type: 'text', text: [CARRIER_TABLE.addresses, `${CARRIER_WORDING.slotLine([3])}Done.`].join('\n') }]);
  });

  // The raw call and result of an ask an older source holds as `asks` are no part of what a carrier renders.
  test('a slot\'s `asks` render nothing: the source with them renders as the same slots without them, the raw texts nowhere in the body', () => {
    const W = CARRIER_WORDING;
    const ask = {
      call: { id: 'a', name: 'ask_user_question', arguments: '{"questions":[{"id":"q-a","question":"Which raw question?"}]}' },
      result: { text: '{"answers":[{"id":"q-a","selected":["Yes"]}]}', isError: false },
    };
    const slots = [{ seqs: [3, 4], text: 'Asked twice.\nThe note has two lines.', attachments: [{ file: FILE }] }, { seqs: [5], text: 'Next.' }];
    const source = { kind: INNER_SEAL_KIND, v: 1, paths: [] };
    const blocks = renderCarrier({ ...source, slots: slots.map((slot, at) => (at === 0 ? { ...slot, asks: [ask] } : slot)) }, CARRIER_TABLE);
    assert.deepEqual(blocks, renderCarrier({ ...source, slots }, CARRIER_TABLE));
    assert.deepEqual(unframed(blocks), [
      { type: 'text', text: `${[CARRIER_TABLE.addresses, `${W.slotLine([3, 4])}Asked twice.\nThe note has two lines.`].join('\n')}\n` },
      { type: 'file', attachment: FILE },
      { type: 'text', text: `\n${W.slotLine([5])}Next.` },
    ]);
    assert.equal(blocks.some(block => block.type === 'text' && (block.text.includes('Which raw question?') || block.text.includes('Original'))), false);
  });

  // The question and answer texts as a model and a user may write them: multi-line, and long past any cut of a user's text.
  const LONG_QUESTION = `Which plan?\nPick one.\n${'A long sentence of the question. '.repeat(120)}`;
  const LONG_USER = `Ship now\nSplit\nShip the API,\nhold the UI. ${'A long custom answer. '.repeat(120)}`;

  test('the questions of a slot follow its note, each as a question line and an anchor for the user\'s answer under it, ahead of the slot\'s attachments and the next slot\'s line, the question whole; the answers follow the frame whole; the address sentence names the question lines only for a carrier that has some, and the same slots without them render as they did', () => {
    const W = CARRIER_WORDING;
    const questions = [{ question: LONG_QUESTION, user: LONG_USER }, { question: 'Who owns it?', user: 'Platform' }];
    const slots = [
      { seqs: [3, 4], text: 'Asked twice.\nThe note has two lines.', questions, attachments: [{ file: FILE }] },
      { seqs: [5], text: 'Next.' },
    ];
    const source = { kind: INNER_SEAL_KIND, v: 1, paths: [], slots };
    const note = `${W.slotLine([3, 4])}Asked twice.\nThe note has two lines.`;
    const { inside, outside } = splitFrame(renderCarrier(source, CARRIER_TABLE));
    assert.deepEqual(inside, [
      { type: 'text', text: `${[`${CARRIER_TABLE.addresses} ${W.legacyQuestionMark}`, note, W.questionLine(LONG_QUESTION), W.answerAnchor, W.questionLine('Who owns it?'), W.answerAnchor].join('\n')}\n` },
      { type: 'file', attachment: FILE },
      { type: 'text', text: `\n${W.slotLine([5])}Next.` },
    ]);
    assert.deepEqual(outside, [{ type: 'text', text: `\n${[`${W.slotLine([3, 4])}${W.userLine(LONG_USER)}`, `${W.slotLine([3, 4])}${W.userLine('Platform')}`].join('\n')}` }]);
    // Independent of the wording: the originals stand whole, the note and the questions inside the frame, the answers after it, in order.
    const text = joined(renderCarrier(source, CARRIER_TABLE));
    const places = ['The note has two lines.', LONG_QUESTION, LONG_USER, 'Platform'].map(part => text.indexOf(part));
    assert.ok(places.every((at, index) => at >= 0 && (index === 0 || at > places[index - 1])), 'the note, each question whole, then each answer whole, in order');
    assert.ok(places[2] > text.indexOf('</system-reminder>'), 'the answers follow the closing tag');
    assert.deepEqual(unframed(renderCarrier({ ...source, slots: slots.map(({ questions: _, ...rest }) => rest) }, CARRIER_TABLE)), [
      { type: 'text', text: `${[CARRIER_TABLE.addresses, note].join('\n')}\n` },
      { type: 'file', attachment: FILE },
      { type: 'text', text: `\n${W.slotLine([5])}Next.` },
    ]);
  });

  // The state block a source shows (`test/inner-seal.state-block.test.js` holds its text).
  const W = CARRIER_WORDING;
  const STATE = {
    asOfSeq: 41,
    items: {
      workingDirectory: { value: '/repo/app' },
      subagents: { value: [{ id: 'agent-1', label: 'review the parser' }] },
      jobs: { value: [] },
      todos: { value: [{ content: 'Announce', status: 'pending' }], unchanged: true },
    },
  };
  const stateOf = state => unframed(renderCarrier({ kind: INNER_SEAL_KIND, v: 1, slots: [{ seqs: [3], text: 'Done.' }], paths: [], state }, CARRIER_TABLE));

  test('a source with a state renders its state block last as its own text block, the block opening after a blank line', () => {
    assert.deepEqual(stateOf(STATE), [
      { type: 'text', text: [CARRIER_TABLE.addresses, `${W.slotLine([3])}Done.`].join('\n') },
      { type: 'text', text: `\n\n${renderState(STATE, CARRIER_TABLE.stateItems)}` },
    ]);
  });

  test('the state opens after the blank line whichever section stands before it, every earlier block keeping its break, and a source with no state renders as it did', () => {
    const withState = { ...SOURCE, state: STATE };
    const block = stateOf(STATE).at(-1);
    assert.deepEqual(unframed(renderCarrier(withState, CARRIER_TABLE)), [...unframed(renderCarrier(SOURCE, CARRIER_TABLE)), block], 'B stays where it was, the state behind it');
    const lastFile = { kind: INNER_SEAL_KIND, v: 1, slots: SOURCE.slots.slice(0, 1), paths: [], state: STATE };
    assert.deepEqual(unframed(renderCarrier(lastFile, CARRIER_TABLE)), [
      { type: 'text', text: `${[CARRIER_TABLE.addresses, `${W.slotLine([4, 5])}The user asked for the parser.`].join('\n')}\n` },
      { type: 'file', attachment: FILE },
      block,
    ], 'a file block last: the state breaks from its handle by a blank line');
    const bare = { kind: INNER_SEAL_KIND, v: 1, slots: [{ seqs: [3], text: 'Done.' }], paths: [] };
    assert.deepEqual(unframed(renderCarrier({ ...bare, state: STATE }, CARRIER_TABLE)), [...unframed(renderCarrier(bare, CARRIER_TABLE)), block]);
  });
});

// ── The reminder frame ───────────────────────────────────────────────────────

describe('the reminder frame', () => {
  const TAG = '</system-reminder>';
  const bare = { kind: INNER_SEAL_KIND, v: 1, slots: [{ seqs: [3], text: 'Done.' }], paths: [] };

  test('carrierPrefixOf is the reminder\'s opening and the wording\'s address sentence, and every carrier\'s first text block opens with it, with or without questions', () => {
    assert.equal(carrierPrefixOf({ addresses: 'ADDRESSES' }), '<system-reminder>\nADDRESSES');
    const asking = { ...bare, slots: [{ seqs: [3], text: 'Done.', questions: [{ question: 'Which?', user: 'This' }] }] };
    for (const source of [SOURCE, bare, asking, { ...bare, slots: SOURCE.slots.slice(0, 1) }]) {
      const blocks = renderCarrier(source, CARRIER_TABLE);
      assert.equal(blocks[0].type, 'text');
      assert.ok(blocks[0].text.startsWith(carrierPrefixOf(CARRIER_TABLE)));
    }
  });

  test('the carrier is one reminder: the frame opens in the first block and closes in the last, the other blocks as they were, and a file block last has a text block after it that closes the frame', () => {
    const lastFile = { ...bare, slots: SOURCE.slots.slice(0, 1) };
    const blocks = renderCarrier(lastFile, CARRIER_TABLE);
    assert.equal(blocks.length, 3);
    assert.deepEqual(blocks.map(block => block.type), ['text', 'file', 'text']);
    assert.equal(blocks[2].text, `\n${TAG}`);
    assert.equal(joined(blocks).startsWith('<system-reminder>\n'), true);
    assert.equal(joined(blocks).endsWith(`[file]\n${TAG}`), true);
    const whole = renderCarrier({ ...SOURCE, state: { asOfSeq: 41, items: { workingDirectory: { value: '/repo/app' } } } }, CARRIER_TABLE);
    assert.equal(joined(whole).split(TAG).length - 1, 1, 'one closing tag, at the end');
    assert.equal(joined(whole).endsWith(`\n${TAG}`), true);
    assert.deepEqual(whole.map(block => block.type), ['text', 'file', 'text', 'file', 'text', 'text', 'text']);
  });

  test('the closing tag is escaped wherever the carrier\'s text inside the frame has it, a summary line, a question, a held file line, a skill and a state value alike, and the source keeps what it holds', () => {
    const slots = [{ seqs: [3], text: `Summary ${TAG} line`, questions: [{ question: `Ask ${TAG}`, user: 'Answer' }] }];
    const paths = [{ path: '/r/a.txt', displayPath: '/shown/a.txt', totalLines: 1, state: 'readable', write: [[1, `held ${TAG} line`]] }];
    const source = { ...bare, slots, paths, skills: [{ name: 'tdd', text: `skill ${TAG} text` }], state: { asOfSeq: 41, items: { workingDirectory: { value: `/dir/${TAG}` } } } };
    const copy = structuredClone(source);
    const text = joined(renderCarrier(source, CARRIER_TABLE));
    assert.equal(text.split(TAG).length - 1, 1, 'only the frame\'s own closing tag is left');
    assert.equal(text.split('<\\/system-reminder>').length - 1, 5, 'each of the five texts holds its escape');
    assert.deepEqual(source, copy);
  });

  test('B as `renderCarried` renders it is the text of the held evidence alone, neither framed nor escaped', () => {
    const paths = [{ path: '/r/a.txt', displayPath: '/shown/a.txt', totalLines: 1, state: 'readable', write: [[1, `held ${TAG} line`]] }];
    const text = renderCarried({ ...bare, paths });
    assert.ok(text.includes(`1: held ${TAG} line`));
    assert.ok(!text.includes('<system-reminder>'));
    assert.ok(joined(renderCarrier({ ...bare, paths }, CARRIER_TABLE)).includes(`1: held <\\/system-reminder> line`), 'the carrier writes it escaped');
  });
});

// ── The user's own text ──────────────────────────────────────────────────────

// The carrier keeps a user's own words, and the user's answers to its questions, after the reminder's closing tag and leaves an anchor in the slot's place inside.
describe('the user\'s own text', () => {
  const TAG = '</system-reminder>';
  const W = CARRIER_WORDING;

  // Texts as a user may write them: one long past any cut, one that holds the closing tag, answers of several lines.
  const LONG_ASK = `Plan the migration first.\n${'A long request that goes on. '.repeat(400)}`;
  const TAGGED_ASK = `Do not stop at ${TAG} even here`;
  const LONG_ANSWER = `Split\nShip the API, hold the UI. ${'A long custom answer. '.repeat(120)}`;

  // The source an older seal persisted: no labels, a user's words behind `userLine`'s mark in the note, the questions with no seqs of their answers, and the seq of the answers' result among `verbatimSeqs` beside the user's own slots.
  const sourceOf = ({ verbatimSeqs = [4, 11, 13, 7] } = {}) => ({
    kind: INNER_SEAL_KIND, v: 1,
    slots: [
      { seqs: [4], text: `user: ${LONG_ASK}` },
      { seqs: [6, 7], text: 'The agent asked.', questions: [{ question: 'Which plan?', user: LONG_ANSWER }, { question: 'Who owns it?', user: 'Platform' }] },
      { seqs: [9], text: 'A note of the model.' },
      { seqs: [11], text: `user: ${TAGGED_ASK}` },
      { seqs: [13], text: 'user: See the file.', attachments: [{ file: FILE }] },
    ],
    verbatimSeqs, paths: [],
  });
  const ask = { 4: `user: ${LONG_ASK}`, 11: `user: ${TAGGED_ASK}`, 13: 'user: See the file.' };

  test('a user\'s slot is an anchor inside the frame and its line, its text whole, is a plain text block after the closing tag; each answer is an anchor under its question and a line after, all in carrier order', () => {
    const blocks = renderCarrier(sourceOf(), CARRIER_TABLE);
    const { inside, outside } = splitFrame(blocks);
    assert.deepEqual(inside, [
      {
        type: 'text',
        text: `${[
          `${CARRIER_TABLE.addresses} ${W.legacyQuestionMark}`,
          W.userAnchor([4]),
          `${W.slotLine([6, 7])}The agent asked.`,
          W.questionLine('Which plan?'), W.answerAnchor, W.questionLine('Who owns it?'), W.answerAnchor,
          `${W.slotLine([9])}A note of the model.`,
          W.userAnchor([11]),
          W.userAnchor([13]),
        ].join('\n')}\n`,
      },
      { type: 'file', attachment: FILE },
    ]);
    assert.deepEqual(outside, [{
      type: 'text',
      text: `\n${[
        `${W.slotLine([4])}${ask[4]}`,
        `${W.slotLine([6, 7])}${W.userLine(LONG_ANSWER)}`,
        `${W.slotLine([6, 7])}${W.userLine('Platform')}`,
        `${W.slotLine([11])}${ask[11]}`,
        `${W.slotLine([13])}${ask[13]}`,
      ].join('\n')}`,
    }]);
  });

  test('every user text stands once, whole, after the closing tag and nowhere inside; the frame opens and closes once, and a route that joins the blocks with nothing between them keeps the first line after the closing tag apart from it', () => {
    const text = joined(renderCarrier(sourceOf(), CARRIER_TABLE));
    const closing = text.indexOf(TAG);
    assert.equal(text.split('<system-reminder>').length - 1, 1);
    assert.ok(text.startsWith('<system-reminder>\n'));
    for (const part of [LONG_ASK, LONG_ANSWER, 'Platform', 'See the file.']) {
      assert.equal(text.split(part).length - 1, 1, `${part.slice(0, 20)} once`);
      assert.ok(text.indexOf(part) > closing, `${part.slice(0, 20)} after the closing tag`);
    }
    assert.equal(text.slice(closing + TAG.length).startsWith('\n'), true);
    assert.equal(text.slice(closing - 1, closing), '\n', 'the closing tag stands on its own line');
  });

  test('the outside text is not escaped: the frame it would end is closed already, so a closing tag in it stays as the user wrote it, while the frame holds one closing tag and the notes inside it are escaped as before', () => {
    const source = sourceOf();
    source.slots[2].text = `A note holding ${TAG}`;
    const blocks = renderCarrier(source, CARRIER_TABLE);
    const { inside, outside } = splitFrame(blocks);
    assert.equal(joined(inside).includes(TAG), false, 'no closing tag is left inside');
    assert.ok(joined(inside).includes('<\\/system-reminder>'), 'the note holding it is escaped');
    assert.ok(outside[0].text.includes(ask[11]), 'the user\'s own words keep the tag');
  });

  test('a user\'s slot with a file keeps its file block inside the frame, a file block last takes the closing tag in a text block of its own, and the outside block follows it', () => {
    const lastFile = { ...sourceOf(), slots: sourceOf().slots.slice(4) };
    const blocks = renderCarrier(lastFile, CARRIER_TABLE);
    assert.deepEqual(blocks.map(block => block.type), ['text', 'file', 'text', 'text']);
    assert.equal(blocks[2].text, `\n${TAG}`);
    assert.equal(blocks[3].text, `\n${W.slotLine([13])}${ask[13]}`);
  });

  test('a slot is a user\'s by `verbatimSeqs` naming its first seq, not by what its note says: a note that opens as a user line, and a source naming only the result of a question, have no user slot, and the answers still follow the frame', () => {
    const impostor = sourceOf({ verbatimSeqs: [] });
    impostor.slots[2].text = `user: ${LONG_ASK}`;
    const answers = [`\n${[`${W.slotLine([6, 7])}${W.userLine(LONG_ANSWER)}`, `${W.slotLine([6, 7])}${W.userLine('Platform')}`].join('\n')}`];
    for (const source of [impostor, sourceOf({ verbatimSeqs: [7] })]) {
      const { inside, outside } = splitFrame(renderCarrier(source, CARRIER_TABLE));
      assert.deepEqual(outside.map(block => block.text), answers);
      assert.ok(joined(inside).includes(`${W.slotLine([4])}user: ${LONG_ASK}`), 'a user\'s slot no `verbatimSeqs` names stays a line of the reminder');
    }
    assert.ok(joined(splitFrame(renderCarrier(impostor, CARRIER_TABLE)).inside).includes(`${W.slotLine([9])}user: ${LONG_ASK}`));
  });

  test('a carrier with no user line renders as it did: every slot a line of the frame, nothing after the closing tag', () => {
    const source = sourceOf({ verbatimSeqs: [] });
    // The slots that hold no closing tag, which the frame would escape.
    source.slots = source.slots.filter(({ seqs }) => ![6, 11].includes(seqs[0]));
    const blocks = renderCarrier(source, CARRIER_TABLE);
    assert.deepEqual(unframed(blocks), [
      { type: 'text', text: `${[CARRIER_TABLE.addresses, ...source.slots.map(({ seqs, text }) => `${W.slotLine(seqs)}${text}`)].join('\n')}\n` },
      { type: 'file', attachment: FILE },
    ]);
    assert.equal(joined(blocks).endsWith(`[file]\n${TAG}`), true);
  });
});

// ── The user's own slots ─────────────────────────────────────────────────────

describe('userSlotSeqsOf', () => {
  const slotsOf = () => [
    { seqs: [4], text: 'user: Plan it.' },
    { seqs: [6, 7], text: 'The agent asked.', questions: [{ question: 'Which plan?', user: 'Split' }] },
    { seqs: [9], text: 'user: A note of the model that opens as a user line.' },
    { seqs: [11, 12], text: 'The agent ran the build.' },
  ];
  const sourceOf = verbatimSeqs => ({ kind: INNER_SEAL_KIND, v: 1, slots: slotsOf(), ...(verbatimSeqs === undefined ? {} : { verbatimSeqs }), paths: [] });

  test('answers the first seq of each slot whose first seq `verbatimSeqs` names, in the order of the slots whatever order `verbatimSeqs` lists them in', () => {
    assert.deepEqual(userSlotSeqsOf(sourceOf([4, 11])), [4, 11]);
    assert.deepEqual(userSlotSeqsOf(sourceOf([11, 9, 4])), [4, 9, 11]);
  });

  test('a seq `verbatimSeqs` names that is no slot\'s first seq, the result of a question or a later seq of a slot, is no user slot', () => {
    assert.deepEqual(userSlotSeqsOf(sourceOf([4, 7, 12])), [4]);
    assert.deepEqual(userSlotSeqsOf(sourceOf([7])), []);
    assert.deepEqual(userSlotSeqsOf(sourceOf([3])), [], 'a seq of no slot at all');
  });

  test('a slot whose first seq `verbatimSeqs` does not name is no user slot, whatever its note opens with', () => {
    assert.deepEqual(userSlotSeqsOf(sourceOf([4])), [4], 'the note of slot 9 opens as a user line and is not taken for one');
    assert.deepEqual(userSlotSeqsOf(sourceOf([])), []);
  });

  test('a source with no `verbatimSeqs` has no user slot, and a source with no slot none to name', () => {
    assert.deepEqual(userSlotSeqsOf(sourceOf(undefined)), []);
    assert.deepEqual(userSlotSeqsOf({ ...sourceOf([4]), slots: [] }), []);
  });

  test('over the source a seal assembles, the question\'s result seq `assembleCarrierSource` adds to `verbatimSeqs` is no user slot, and the slot of the user\'s own text is', () => {
    const source = assembleCarrierSource({
      slots: [{ seqs: [4], labels: [CARRIER_WORDING.labels.user] }, { seqs: [6, 7], labels: [CARRIER_WORDING.labels.assistant, 'ask_user_question'] }],
      summaries: ['Plan it.', 'The agent asked.'],
      questions: [[], [{ question: 'Which plan?', user: 'Split', seqs: [7] }]],
      attachments: [[], []],
      verbatimSeqs: [4], changes: { paths: [] }, state: null,
    });
    assert.deepEqual(source.verbatimSeqs, [4, 7]);
    assert.deepEqual(userSlotSeqsOf(source), [4]);
  });
});

// ── Labelled seqs ────────────────────────────────────────────────────────────

// A source a seal assembles over labelled slots: the labels name each seq's event, the user's own words live in the slot's note as they are, and each answer records the seq of its own event.
describe('a carrier whose slots carry labels', () => {
  const TAG = '</system-reminder>';
  const W = CARRIER_WORDING;
  const L = W.labels;
  const ASK = `Plan the migration first.\n${'A long request that goes on. '.repeat(400)}`;
  const ANSWER = 'Split\nShip the API, hold the UI.';

  const slotsOf = () => [
    { seqs: [4], labels: [L.user] },
    { seqs: [6, 7, 8], labels: [L.assistant, 'ask_user_question', 'todo_write'], step: { turn: 1, step: 1 } },
    { seqs: [10, 11], labels: [L.assistant, 'bash'], step: { turn: 1, step: 2 } },
  ];
  const sourceOf = ({ verbatimSeqs = [4], state = null, slots = slotsOf() } = {}) => assembleCarrierSource({
    slots,
    summaries: [ASK, 'The agent asked and noted.', 'The agent ran the build.'],
    questions: [[], [{ question: 'Which plan?', user: ANSWER, seqs: [7] }, { question: 'Who owns it?', user: 'Platform', seqs: [7] }], []],
    attachments: [[], [], []],
    verbatimSeqs, changes: { paths: [] }, state,
  });

  test('assembleCarrierSource keeps each slot\'s labels beside its seqs and each question\'s seqs, and a slot without labels holds no field', () => {
    const source = sourceOf();
    assert.deepEqual(source.slots.map(({ seqs, labels }) => [seqs, labels]), slotsOf().map(({ seqs, labels }) => [seqs, labels]));
    assert.deepEqual(source.slots[1].questions, [{ question: 'Which plan?', user: ANSWER, seqs: [7] }, { question: 'Who owns it?', user: 'Platform', seqs: [7] }]);
    assert.deepEqual(source.verbatimSeqs, [4, 7], 'the seq of an answer is still held in context whole');
    const bare = assembleCarrierSource({ slots: [{ seqs: [3] }], summaries: ['a'], questions: [[]], attachments: [[]], changes: { paths: [] }, state: null });
    assert.equal(Object.hasOwn(bare.slots[0], 'labels'), false);
  });

  test('every slot line names each seq with its label: a step of several events is one line, each of its seqs followed by what it is', () => {
    const { inside } = splitFrame(renderCarrier(sourceOf(), CARRIER_TABLE));
    const text = joined(inside);
    assert.ok(text.includes(`${W.slotLine([6, 7, 8], [L.assistant, 'ask_user_question', 'todo_write'])}The agent asked and noted.`));
    assert.ok(text.includes(`${W.slotLine([10, 11], [L.assistant, 'bash'])}The agent ran the build.`));
    // Independent of the wording: on that line each seq is followed by its own label, in the order of the seqs.
    const line = text.split('\n').find(each => each.includes('The agent asked and noted.'));
    const places = ['6', L.assistant, '7', 'ask_user_question', '8', 'todo_write'].map(part => line.indexOf(part));
    assert.ok(places.every((at, index) => at >= 0 && (index === 0 || at > places[index - 1])), line);
  });

  test('a user\'s slot is an anchor inside that names its seq as the user\'s, and its note, the user\'s text and no mark of its own, is the line after the closing tag under the same seq and label', () => {
    const source = sourceOf();
    assert.equal(source.slots[0].text, ASK, 'the note is the text as it is');
    const { inside, outside } = splitFrame(renderCarrier(source, CARRIER_TABLE));
    const text = joined(inside);
    assert.ok(text.includes(W.userAnchor([4], [L.user])));
    assert.ok(!text.includes(ASK) && !text.includes(W.userAnchor([4])), 'neither the text nor the anchor of a carrier without labels');
    assert.equal(outside[0].text.split('\n')[1], `${W.slotLine([4], [L.user])}${ASK.split('\n')[0]}`, 'the line opens with the seq and its label and the text follows');
    assert.ok(outside[0].text.includes(`${W.slotLine([4], [L.user])}${ASK}`), 'whole');
  });

  test('each answer is an anchor under its question that names the answer\'s own seq as the user\'s, and its line after the closing tag carries that seq and the user label, the answer whole', () => {
    const { inside, outside } = splitFrame(renderCarrier(sourceOf(), CARRIER_TABLE));
    const text = joined(inside);
    const anchor = W.userAnchor([7], [L.user]);
    assert.ok(text.includes(`${W.questionLine('Which plan?')}\n${anchor}\n${W.questionLine('Who owns it?')}\n${anchor}`));
    assert.ok(!text.includes(W.answerAnchor), 'not the anchor of a carrier without labels');
    assert.ok(joined(outside).includes(`${W.slotLine([7], [L.user])}${ANSWER}\n${W.slotLine([7], [L.user])}Platform`));
  });

  test('the user\'s lines are written in order after the closing tag, whole and apart from the slots\' lines', () => {
    const { outside } = splitFrame(renderCarrier(sourceOf(), CARRIER_TABLE));
    assert.equal(outside.length, 1);
    assert.equal(outside[0].text, `\n${[
      `${W.slotLine([4], [L.user])}${ASK}`,
      `${W.slotLine([7], [L.user])}${ANSWER}`,
      `${W.slotLine([7], [L.user])}Platform`,
    ].join('\n')}`);
  });

  test('a carrier with a line after the closing tag ends its reminder with the closing sentence: after B and the state block, in a section of its own and the last line inside the frame, the frame\'s closing tag on the next line; one with no such line has none', () => {
    const state = { asOfSeq: 41, items: { workingDirectory: { value: '/repo/app' } } };
    const source = { ...sourceOf({ state }), paths: [entryOf('/r/a.txt', 1, BODY)] };
    const blocks = renderCarrier(source, CARRIER_TABLE);
    const texts = splitFrame(blocks).inside.map(block => block.text);
    const [carriedAt, stateAt, closingAt] = [renderCarried(source), renderState(state, CARRIER_TABLE.stateItems), W.closing].map(text => texts.indexOf(`\n\n${text}`));
    assert.ok(carriedAt > 0 && carriedAt < stateAt && stateAt < closingAt, 'B, the state block, then the closing sentence, each a block of its own');
    assert.equal(closingAt, texts.length - 1, 'the last block inside the frame');
    assert.ok(joined(blocks).includes(`${W.closing}\n${TAG}`), 'the frame\'s closing tag follows it on the next line');
    const none = renderCarrier({ ...sourceOf(), slots: sourceOf().slots.slice(2) }, CARRIER_TABLE);
    assert.ok(!joined(none).includes(W.closing), 'no line after the closing tag, no sentence');
    assert.equal(splitFrame(none).outside.length, 0);
  });

  test('a carrier without labels has no closing sentence, whatever stands after its closing tag', () => {
    const old = {
      kind: INNER_SEAL_KIND, v: 1,
      slots: [{ seqs: [4], text: W.userLine(ASK) }, { seqs: [6, 7], text: 'The agent asked.', questions: [{ question: 'Which plan?', user: ANSWER }] }],
      verbatimSeqs: [4, 7], paths: [],
    };
    const { inside, outside } = splitFrame(renderCarrier(old, CARRIER_TABLE));
    assert.ok(outside.length > 0);
    assert.ok(!joined(inside).includes(W.closing));
  });

  test('the address sentence of a carrier that holds questions names the question line with the question mark of its kind: a carrier with labels the one that tells the question alone, one without them the one that points to its answer under the same seq, and a carrier with no question names none', () => {
    const questions = [{ question: 'Which plan?', user: ANSWER }];
    const labelled = splitFrame(renderCarrier(sourceOf(), CARRIER_TABLE)).inside[0].text;
    assert.ok(labelled.startsWith(`${CARRIER_TABLE.addresses} ${W.questionMark}\n`));
    assert.ok(!labelled.includes(W.legacyQuestionMark));
    const old = { kind: INNER_SEAL_KIND, v: 1, slots: [{ seqs: [6, 7], text: 'The agent asked.', questions }], paths: [] };
    assert.ok(splitFrame(renderCarrier(old, CARRIER_TABLE)).inside[0].text.startsWith(`${CARRIER_TABLE.addresses} ${W.legacyQuestionMark}\n`));
    assert.notEqual(W.questionMark, W.legacyQuestionMark);
    const unasking = splitFrame(renderCarrier({ ...sourceOf(), slots: sourceOf().slots.slice(2) }, CARRIER_TABLE)).inside[0].text;
    assert.ok(unasking.startsWith(`${CARRIER_TABLE.addresses}\n`) && !unasking.includes(W.questionMark));
  });
});

// ── The source a seal assembles ──────────────────────────────────────────────

describe('assembleCarrierSource', () => {
  const SLOTS = [{ seqs: [4, 5], step: { turn: 1, step: 1 } }, { seqs: [6] }];
  const CHANGES = { paths: [entryOf('/r/a.txt', 1, BODY)], removed: ['/r/gone.txt'], skills: [{ name: 'tdd', text: 'Test first.' }] };
  const QUESTION = { question: 'Which parser?', user: 'The fast one', seqs: [5] };
  const STATE = { asOfSeq: 9, items: { todos: [] } };

  test('holds each slot\'s seqs and summary, with its questions and attachments where it has any, then the changes and the state, under the carrier\'s kind', () => {
    const source = assembleCarrierSource({
      slots: SLOTS, summaries: ['first', 'second'], questions: [[QUESTION], []], attachments: [[], [{ file: FILE }]], changes: CHANGES, state: STATE,
    });
    assert.deepEqual(source, {
      kind: INNER_SEAL_KIND, v: 1,
      slots: [{ seqs: [4, 5], text: 'first', questions: [QUESTION] }, { seqs: [6], text: 'second', attachments: [{ file: FILE }] }],
      verbatimSeqs: QUESTION.seqs,
      ...CHANGES,
      state: STATE,
    });
  });

  test('a null state is no field, and a slot with no question and no attachment holds neither field', () => {
    const source = assembleCarrierSource({
      slots: SLOTS, summaries: ['first', 'second'], questions: [[], []], attachments: [[], []], changes: { paths: [] }, state: null,
    });
    assert.deepEqual(source, { kind: INNER_SEAL_KIND, v: 1, slots: [{ seqs: [4, 5], text: 'first' }, { seqs: [6], text: 'second' }], paths: [] });
    assert.equal(Object.hasOwn(source, 'state'), false);
  });
});

// ── The events a carrier cites ───────────────────────────────────────────────

describe('the events a carrier cites', () => {
  test('sourceEventSeqsOf cites the call record, then the prune, then the replaced events in the order given, neither sorted nor deduplicated', () => {
    assert.deepEqual(sourceEventSeqsOf({ callSeq: 30, pruneSeq: 31, replaced: [12, 13, 14, 7, 13] }), [30, 31, 12, 13, 14, 7, 13]);
    assert.deepEqual(sourceEventSeqsOf({ callSeq: 5, pruneSeq: 6, replaced: [] }), [5, 6]);
  });

  test('callSeqOf reads the call record\'s seq, the first a carrier cites', () => {
    assert.equal(callSeqOf([30, 31, 12, 13]), 30);
    assert.equal(callSeqOf(sourceEventSeqsOf({ callSeq: 9, pruneSeq: 4, replaced: [2, 3] })), 9);
  });
});

// ── Over the real `fs` ───────────────────────────────────────────────────────

const CHECKOUT = process.env.SW_DSH_CHECKOUT;
const CORDIS = 'vendor/cordis/lib/index.js';
const skipReal = !CHECKOUT ? 'SW_DSH_CHECKOUT is unset'
  : !existsSync(join(CHECKOUT, CORDIS)) ? `SW_DSH_CHECKOUT names no ${CORDIS}`
  : false;
const fromCheckout = path => import(pathToFileURL(join(CHECKOUT, path)).href);

test('over a symlinked path the source keeps the Working Tree key, its rendered path is the realpath its seal read, and the stored source alone renders the same content after the link and the file change', { skip: skipReal }, async (t) => {
  const [{ Context }, fsLocal] = await Promise.all([CORDIS, 'packages/fs/fs-local/lib/index.js'].map(fromCheckout));
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'sw-inner-seal-carrier-')));
  const ctx = new Context();
  t.after(async () => {
    await ctx.fiber.dispose();
    rmSync(cwd, { recursive: true, force: true });
  });
  await ctx.plugin(fsLocal.default, { cwd });
  writeFileSync(join(cwd, 'real.txt'), 'one\ntwo\nthree\n');
  symlinkSync(join(cwd, 'real.txt'), join(cwd, 'link.txt'));
  const key = join(cwd, 'link.txt');
  const tree = createNodeWorkingTree({ path: nodePath, homeDir: null, cacheEntries: 16, cacheChars: 1_000_000 });
  const { read, displayPath } = await readObserved({
    fs: ctx.fs, emit: () => {}, agent: {}, tree, key, ranges: [{ offset: 1, limit: 2 }], fileBytes: FILE_BYTES,
    signal: new AbortController().signal,
  });
  const source = sealed([], { paths: new Map([[key, { displayPath, read }]]), skills: new Map() });
  assert.equal(source.paths[0].path, key);
  assert.equal(source.paths[0].displayPath, join(cwd, 'real.txt'));

  const stored = JSON.parse(JSON.stringify(source));
  assert.deepEqual(stored, source, 'the source is plain JSON with no absent key');
  const rendered = renderCarrier(source, CARRIER_TABLE);
  writeFileSync(join(cwd, 'other.txt'), 'other\n');
  rmSync(key);
  symlinkSync(join(cwd, 'other.txt'), key);
  writeFileSync(join(cwd, 'real.txt'), 'changed\n');
  assert.deepEqual(renderCarrier(stored, CARRIER_TABLE), rendered);
  assert.ok(rendered.at(-1).text.includes(`${join(cwd, 'real.txt')} (total lines: 3)\n1: one\n2: two`));
});
