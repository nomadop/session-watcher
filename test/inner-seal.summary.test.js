// The summary business of the inner seal (`lib/inner-seal/summary.js`), fed hand-written slot facts: the rows and the held list `planSummary` writes into the tail, the verbatim notes of a user's own slots, and the notes and scores `parseReply` recovers and `mergeNotes` places.
import test from 'node:test';
import assert from 'node:assert/strict';

import { mergeNotes, parseReply, planSummary } from '../lib/inner-seal/summary.js';
import { FILE_TIERS, SKILL_TIERS } from '../lib/resource-key.js';
import { renderResourceList } from '../lib/resource-list.js';

const NO_HELD = { paths: new Map(), skills: new Map() };

// The rows block of a tail text: the lines between the slot list's heading and the reply instruction.
const rowLinesOf = (text) => {
  const from = text.indexOf('Slots, oldest first:\n') + 'Slots, oldest first:\n'.length;
  return text.slice(from, text.indexOf('\n\nReply with')).split('\n');
};

const user = text => ({ own: true, kind: 'other', text });

test('a step row names its text and each call with its outcome and argument cue, a result row the call it answers, any other slot a harness row; a user slot keeps its place unnumbered', () => {
  const facts = [
    user('please  fix\nit'),
    {
      own: false, kind: 'step', text: 'ignored', assistantText: 'reading',
      calls: [
        { id: 'call-1', name: 'read', arguments: '{"path":"a.js","limit":5}', failed: false },
        { id: 'call-2', name: 'bash', arguments: 'not json', failed: true },
        { id: 'call-3', name: 'noop', arguments: '{"n":1}', failed: false },
      ],
    },
    { own: false, kind: 'step', text: '', assistantText: '', calls: [] },
    { own: false, kind: 'result', text: 'late', toolCallId: 'call-outside' },
    { own: false, kind: 'other', text: 'x'.repeat(70) },
  ];
  const { tailText, askedCount } = planSummary(facts, NO_HELD);
  assert.equal(askedCount, 4);
  assert.deepEqual(rowLinesOf(tailText), [
    'user, no note: "please fix it"',
    '[1] assistant step',
    '  text: "reading"',
    '  call call-1 read → ok: "a.js limit 5"',
    '  call call-2 bash → error: "not json"',
    '  call call-3 noop → ok: "n 1"',
    '[2] assistant step',
    '  text: none',
    '[3] tool result of call call-outside',
    `[4] harness: "${'x'.repeat(30)}…${'x'.repeat(30)}"`,
  ]);
  assert.equal(tailText.includes('"4"'), true, 'the asked count reaches the tail');
  assert.equal(/\{rows\}|\{N\}|\{held\}/u.test(tailText), false, 'no placeholder is left in the tail');
});

const HELD = { paths: new Map([['/repo/a.js', [1, 2]], ['/repo/b.js', [3]]]), skills: new Map([['tdd', 'body']]) };
const FILES_ONLY = { paths: HELD.paths, skills: new Map() };
const SKILLS_ONLY = { paths: new Map(), skills: HELD.skills };
const tailOf = (held, cwd = '/repo') => planSummary([user('hi')], held, cwd).tailText;

test('the summary\'s tail opens by telling the model the harness sent it and that no step above it is to go on, and does not end its format paragraph on an answer-in-text instruction (the user\'s ruling on the tail)', () => {
  const tail = tailOf(NO_HELD);
  assert.equal(tail.startsWith('Context checkpoint, sent by the harness and not by the user. Do not continue the work, including any step a skill or protocol above has under way, and call no tool. Write concise continuity notes'), true);
  assert.equal(tail.includes('Answer in text, without calling a tool.'), false);
});

test('the held files are one line each as the shared list writes them, with no column, and the held skills follow as `skill:` lines: the very keys the model answers its scores under', () => {
  const held = { paths: new Map([['/repo/lib/a.js', [1]], ['/repo/b.js', [3]], ['/elsewhere/c.js', [2]]]), skills: new Map([['tdd', 'body'], ['code-review', 'body']]) };
  const { files, skills } = renderResourceList([...held.paths.keys(), 'skill:tdd', 'skill:code-review'].map(key => ({ key })), { cwd: '/repo' });
  const tail = tailOf(held);
  assert.ok(tail.includes(files.join('\n')), 'the files are the lines the shared renderer writes');
  assert.ok(tail.includes(skills.join('\n')), 'the skills are its lines, by name');
  assert.ok(tail.indexOf(files.join('\n')) < tail.indexOf(skills.join('\n')), 'files, then skills');
  assert.equal(tail.split('\n').includes('tdd'), false, 'a skill is never listed by its bare name');
  assert.equal(tail.includes('/repo/lib/a.js'), false, 'a path under the working directory is written from it');
  assert.ok(tail.includes('/elsewhere/c.js'), 'any other path is written whole');
  assert.ok(tailOf(held, null).includes('/repo/lib/a.js'), 'with no working directory every path is whole');
});

test('the tail words the tiers of each group it holds as the shared tier lines do, files first', () => {
  const lines = tail => tail.split('\n');
  assert.deepEqual(lines(tailOf(HELD)).filter(line => line === FILE_TIERS || line === SKILL_TIERS), [FILE_TIERS, SKILL_TIERS]);
  assert.deepEqual(lines(tailOf(FILES_ONLY)).filter(line => line === FILE_TIERS || line === SKILL_TIERS), [FILE_TIERS]);
  assert.deepEqual(lines(tailOf(SKILLS_ONLY)).filter(line => line === FILE_TIERS || line === SKILL_TIERS), [SKILL_TIERS]);
  assert.deepEqual(lines(tailOf(NO_HELD)).filter(line => line === FILE_TIERS || line === SKILL_TIERS), []);
});

test('a user slot takes its text whole as its note, however long it is and with no mark of its own, the label of its seq saying whose it is; any other slot is asked', () => {
  const long = 'word '.repeat(4000);
  const { verbatim } = planSummary([user('short ask'), { own: false, kind: 'other', text: 'note' }, user(long)], NO_HELD);
  assert.deepEqual(verbatim.slice(0, 2), ['short ask', null]);
  assert.equal(verbatim[2], long);
});

test('the user slots are those of a user\'s own message with text, which the seal records so the monitor knows what a carrier holds; a user\'s message with no text and every other slot are none', () => {
  const facts = [user('first'), { own: false, kind: 'other', text: 'note' }, user(''), user('word '.repeat(4000)), { own: false, kind: 'result', text: 'x', toolCallId: 'c' }];
  const plan = planSummary(facts, NO_HELD);
  assert.deepEqual(plan.userSlots, [0, 3]);
  assert.equal(plan.askedCount, 2, 'the empty user slot takes its verbatim note and no number');
});

// The reply object a model writes: its scores and its notes, one per asked slot keyed from "1".
const replyOf = (notes, scores = {}) => JSON.stringify({ scores, notes });

test('the notes are the `notes` object of the reply, keyed "1" to the asked count with a string under each key and no other key', () => {
  const loads = () => assert.fail('legal JSON never reaches loads');
  assert.deepEqual(parseReply(replyOf({ 2: 'b', 1: 'a' }), 2, loads).notes, ['a', 'b']);
  assert.equal(parseReply(replyOf({ 1: 'a' }), 2, loads), undefined);
  assert.equal(parseReply(replyOf({ 1: 'a', 2: 'b', 3: 'c' }), 2, loads), undefined);
  assert.equal(parseReply(replyOf({ 1: 'a', 3: 'c' }), 2, loads), undefined);
  assert.equal(parseReply(replyOf({ 1: 'a', 2: 2 }), 2, loads), undefined);
  assert.equal(parseReply(replyOf(['a', 'b']), 2, loads), undefined);
  assert.equal(parseReply(replyOf('a'), 1, loads), undefined);
  assert.equal(parseReply(replyOf(null), 1, loads), undefined);
  assert.deepEqual(parseReply(replyOf({}), 0, loads).notes, []);
});

test('a reply without a `notes` object is no reply, whatever else it holds: the flat object of the earlier format, an array, a string, null and an object that names its notes under another key', () => {
  const loads = () => assert.fail('legal JSON never reaches loads');
  assert.equal(parseReply('{"1":"a","2":"b"}', 2, loads), undefined);
  assert.equal(parseReply('{"scores":{}}', 0, loads), undefined);
  assert.equal(parseReply('{"scores":{},"note":{"1":"a"}}', 1, loads), undefined);
  assert.equal(parseReply('["a","b"]', 2, loads), undefined);
  assert.equal(parseReply('"a"', 1, loads), undefined);
  assert.equal(parseReply('null', 1, loads), undefined);
});

test('the scores never decide the reply: they are the model\'s object as it came when it is one, whatever its keys and values, and none otherwise, and a key beside `scores` and `notes` is ignored', () => {
  const loads = () => assert.fail('legal JSON never reaches loads');
  const notes = { 1: 'a' };
  const given = { '/repo/a.js': 'S', 'skill:tdd': 'N', 'unlisted': 'Q', 'x': 3 };
  assert.deepEqual(parseReply(replyOf(notes, given), 1, loads), { notes: ['a'], scores: given });
  assert.deepEqual(parseReply(replyOf(notes, {}), 1, loads), { notes: ['a'], scores: {} });
  for (const scores of [undefined, null, 'S', 3, ['S'], true]) {
    const reply = parseReply(JSON.stringify({ ...(scores === undefined ? {} : { scores }), notes }), 1, loads);
    assert.deepEqual(reply, { notes: ['a'], scores: undefined }, JSON.stringify(scores));
  }
  assert.deepEqual(parseReply(JSON.stringify({ notes, scores: {}, remark: 'x' }), 1, loads), { notes: ['a'], scores: {} });
});

test('only text whose JSON syntax fails goes to `loads`, once, and its answer is read by the same rule; a throwing `loads` leaves no reply', () => {
  const seen = [];
  const recovering = (text) => { seen.push(text); return { scores: { 'skill:tdd': 'A' }, notes: { 1: 'a' } }; };
  assert.deepEqual(parseReply('{"scores": {}, "notes": {"1": "a",}', 1, recovering), { notes: ['a'], scores: { 'skill:tdd': 'A' } });
  assert.deepEqual(seen, ['{"scores": {}, "notes": {"1": "a",}']);
  assert.equal(parseReply('{"scores": {}, "notes": {"1": "a",}', 2, recovering), undefined);
  assert.equal(parseReply('broken', 1, () => ({ 1: 'a' })), undefined, 'the flat object is no reply');
  assert.equal(parseReply('broken', 1, () => { throw new Error('no'); }), undefined);
});

test('the notes fill the asked slots in order and a user slot keeps its verbatim note', () => {
  assert.deepEqual(mergeNotes(['user: hi', null, 'user: go', null], ['a', 'b'], ['cue a', 'cue b']), ['user: hi', 'a', 'user: go', 'b']);
});

test('an empty note takes the cue of its own slot, whichever slots precede it; a note that is not empty and a user slot are never touched, and an empty cue leaves the note empty', () => {
  assert.deepEqual(mergeNotes(['user: hi', null, null, 'user: go', null, null], ['', 'kept', ' ', ''], ['cue 1', 'cue 2', 'cue 3', '']), ['user: hi', 'cue 1', 'kept', 'user: go', ' ', '']);
});

test('the cues of the asked slots, a user slot having none, in their order are the action of each: each call of a step as its call row names it without the id, joined by `; `, else the step\'s text cue, a tool result as `tool result`, any other slot its text cue', () => {
  const facts = [
    user('please fix it'),
    {
      own: false, kind: 'step', text: 'ignored', assistantText: 'reading',
      calls: [
        { id: 'call-1', name: 'read', arguments: '{"path":"lib/held-view.js"}', failed: false },
        { id: 'call-2', name: 'bash', arguments: 'not json', failed: true },
        { id: 'call-3', name: 'noop', arguments: '{}', failed: false },
      ],
    },
    { own: false, kind: 'step', text: '', assistantText: 'thinking  aloud', calls: [] },
    { own: false, kind: 'step', text: '', assistantText: '', calls: [] },
    { own: false, kind: 'result', text: 'late', toolCallId: 'call-outside' },
    { own: false, kind: 'other', text: 'sub\nagent says' },
    { own: false, kind: 'other', text: '' },
  ];
  const { askedCues } = planSummary(facts, NO_HELD);
  assert.deepEqual(askedCues, [
    'read → ok: "lib/held-view.js"; bash → error: "not json"; noop → ok',
    '"thinking aloud"',
    '',
    'tool result',
    '"sub agent says"',
    '',
  ]);
});
