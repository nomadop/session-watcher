// The load plan of the automatic handoff's shared policy (`lib/auto-handoff/load-plan.js`), over a staged delivery and the reads a host answered it with: what the plan asks, and what the batch states of what came back.
import test from 'node:test';
import assert from 'node:assert/strict';

import { ATTRIBUTION_LIMITS } from '../lib/constants.js';
import { windowsOf } from '../lib/working-tree-text.js';
import { NOT_FRESH, batchOf, discoveryRefusalOf, followupTextOf, freshRefusalOf, readPlanOf } from '../lib/auto-handoff/load-plan.js';

const NO_LINES = 'no line ranges kept; read it when a step needs it';

// The answer of the shared Working Tree read over `text`, as `readTreeWindows` gives it a readable file: its windows are `windowsOf`'s, the host's own and not a hand-made shape.
const readOf = (text, ranges) => ({ status: 'readable', ...windowsOf(text, ranges) });
const fileOf = count => Array.from({ length: count }, (_, index) => `line ${index + 1}\n`).join('');
const quote = JSON.stringify;

test('the plan asks one window per kept range in entry order, and states an entry that keeps no lines as never to be read', () => {
  const plan = readPlanOf({ paths_to_keep: [
    { path: 'a.js', lines: [[3, 5], [10, 12]] },
    { path: 'bare.js' },
    { path: 'old.js', symbols: ['first'], lines: [] },
  ] });
  assert.deepEqual(plan.entries, [
    { path: 'a.js', ranges: [{ offset: 3, limit: 3 }, { offset: 10, limit: 3 }] },
    { path: 'bare.js', ranges: [], skipped: NO_LINES },
    { path: 'old.js', ranges: [], skipped: NO_LINES },
  ]);
  assert.deepEqual(readPlanOf({}).entries, []);
});

// One file of 12 lines whose tenth is wider than a block may be, read over four windows: lines 1-3 fit, 10-12 hold the wide line so none of them fits, 20-25 lie past the end, and 5-6 fit.
const WIDE = Array.from({ length: 12 }, (_, index) => (index === 9 ? 'x'.repeat(ATTRIBUTION_LIMITS.sideChars) : `line ${index + 1}`)).join('\n');
const ASKED = [{ offset: 1, limit: 3 }, { offset: 10, limit: 3 }, { offset: 20, limit: 6 }, { offset: 5, limit: 2 }];
const WIDE_RESULT = { path: '/w/wide.js', displayPath: 'wide.js', ranges: ASKED, read: readOf(WIDE, ASKED) };

test('the batch states a file as read back: the windows that reached the block, the lines it shows and the reads it counts are what the read answered', () => {
  const { batch } = batchOf({}, [WIDE_RESULT]);
  assert.equal(batch.reads, 2, 'the windows of lines 1-3 and 5-6; not the four asked, nor the three that held a line');
  assert.equal(batch.blocks.length, 1);
  const [block] = batch.blocks;
  assert.equal(block.key, '/w/wide.js');
  assert.equal(block.displayPath, 'wide.js');
  assert.deepEqual(block.reached, [ASKED[0], ASKED[3]]);
  assert.deepEqual(block.read.windows.map(({ offset, lines }) => [offset, lines.map(line => line.number)]), [[1, [1, 2, 3]], [10, []], [5, [5, 6]]]);
  assert.equal(block.read.totalLines, 12);
  assert.match(block.text, /^wide\.js \(total lines: 12\)\n1: line 1\n2: line 2\n3: line 3\n--\n5: line 5\n6: line 6$/);
});

test('a range the read answered no window for is past the end, and one whose lines do not fit is unread to the end of the range as asked', () => {
  const { followup } = batchOf({}, [WIDE_RESULT]);
  assert.deepEqual(followup.skipped, [{ path: '/w/wide.js', reason: 'past-end' }]);
  assert.deepEqual(followup.unread, [{ path: '/w/wide.js', range: [10, 12] }]);
});

test('a file the read found unreadable is skipped once with the reason it answered, and shows no block; an entry never read is skipped before it, with its own reason', () => {
  const asked = [{ offset: 1, limit: 3 }, { offset: 9, limit: 3 }];
  const { batch, followup } = batchOf({}, [
    { path: '/w/gone.js', displayPath: 'gone.js', ranges: asked, read: { status: 'unreadable', reason: 'missing' } },
    { path: 'bare.js', reason: NO_LINES },
  ]);
  assert.deepEqual(batch.blocks, []);
  assert.equal(batch.reads, 0);
  assert.deepEqual(followup.skipped, [{ path: 'bare.js', reason: NO_LINES }, { path: '/w/gone.js', reason: 'missing' }]);
});

test('an empty file read from its first line shows its header and counts a read', () => {
  const asked = [{ offset: 1, limit: 5 }];
  const { batch, followup } = batchOf({}, [{ path: '/w/empty.js', displayPath: 'empty.js', ranges: asked, read: readOf('', asked) }]);
  assert.equal(batch.reads, 1);
  assert.equal(batch.blocks[0].text, 'empty.js (total lines: 0)');
  assert.deepEqual(followup.skipped.concat(followup.unread), []);
});

test('what is skipped and read is the readResults\' and not the staged delivery\'s: one staged keep list over different results states different batches', () => {
  const staged = { paths_to_keep: [{ path: 'a.js', lines: [[1, 3]] }, { path: 'bare.js' }] };
  const asked = [{ offset: 1, limit: 3 }];
  const answered = batchOf(staged, [{ path: '/w/a.js', displayPath: 'a.js', ranges: asked, read: readOf(fileOf(5), asked) }]);
  assert.equal(answered.batch.reads, 1);
  assert.deepEqual(answered.followup.skipped, [], 'the entry that keeps no lines is skipped only where the results say it was never read');
  assert.equal(answered.followup.empty, false);
  const refused = batchOf(staged, [{ path: 'a.js', reason: 'no regular file at this path' }, { path: 'bare.js', reason: NO_LINES }]);
  assert.equal(refused.batch.reads, 0);
  assert.deepEqual(refused.batch.blocks, []);
  assert.deepEqual(refused.followup.skipped, [{ path: 'a.js', reason: 'no regular file at this path' }, { path: 'bare.js', reason: NO_LINES }]);
});

test('the follow-up data holds the delivery\'s skills and whether it keeps no paths, beside what the reads found', () => {
  const kept = batchOf({ skills_to_keep: ['tdd'], paths_to_keep: [{ path: 'a.js', lines: [[1, 1]] }] }, []).followup;
  assert.deepEqual(kept.skills, ['tdd']);
  assert.equal(kept.empty, false);
  const bare = batchOf({}, []).followup;
  assert.deepEqual(bare.skills, []);
  assert.equal(bare.empty, true);
});

for (const resume of [false, true]) {
  test(`the ${resume ? 'resume' : 'present'} follow-up rules state the skills, the skipped and unread entries and an empty keep list, each value through the host's quote`, () => {
    const followup = { skipped: [{ path: 'gone.js', reason: 'missing' }], unread: [{ path: 'big.js', range: [5, 9] }], skills: ['tdd', 'tdd-2'], empty: true };
    const text = followupTextOf(followup, { resume, quote });
    assert.match(text, /First invoke through the skill tool each of "tdd", "tdd-2"/);
    assert.match(text, /Skipped, not read:\n- "gone\.js": "missing"/);
    assert.match(text, /Not reached by its read; read the rest of the range:\n- "big\.js" lines 5-9/);
    assert.match(text, /The handoff keeps no paths: /);
    assert.equal(/stop and wait for the user/.test(text), !resume);
    assert.equal(/continue the task directly/.test(text), resume);
    assert.equal(followupTextOf({ skipped: [], unread: [], skills: [], empty: false }, { resume, quote }).includes('Skipped'), false);
  });
}

test('a session is fresh until a turn is open or has begun, and the refusal is the one text', () => {
  assert.equal(freshRefusalOf({ turnOpen: false, turnsBegun: false }), null);
  assert.equal(freshRefusalOf({ turnOpen: true, turnsBegun: false }), NOT_FRESH);
  assert.equal(freshRefusalOf({ turnOpen: false, turnsBegun: true }), NOT_FRESH);
  assert.match(NOT_FRESH, /^\/sw-load runs only in a new session; this one has already started a turn\./);
});

test('a delivery or stage answer that carries an error refuses the load with that error, ahead of saying that no handoff was found', () => {
  assert.equal(discoveryRefusalOf({ found: false, status: 'error', error: 'corrupt_handoff' }, 'amber-falcon'), 'Loading failed: corrupt_handoff');
});
