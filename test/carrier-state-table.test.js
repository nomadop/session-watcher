// The carrier state table (`lib/carrier-state-table.js`): the state the latest carrier that named a resource's line or a skill left it in, the seal that pruned a pruned line or skill, and the rows of it read back, each case built from hand-made carrier facts.
// The table and the facts are plain data, so each case runs three times: with them as they come, with every table and fact sent through JSON between steps, and with every table and fact frozen between steps, which fails a function that changes what it was given.
// The recall judge that reads and writes through the table is the cases of `test/recall-judge.test.js`.
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  emptyTable, fingerprintsOf, isTable, lineStateOf, noteCarrier, noteRead as noteReadOf, prunedCountOf, readOf as readFingerprintsOf, shareOf as shareFingerprintsOf, skillSealOf, skillStateOf,
} from '../lib/carrier-state-table.js';
import { fingerprintOf, normalizeLine } from '../lib/line-align.js';

const A = '/w/a.js';
const B = '/w/b.js';
const C = '/w/c.js';

// The reads of the table take the fingerprints of the lines a read returned; the cases give the lines by their text and the reads take their fingerprints (`fingerprintsOf`).
const shareOf = (table, path, lines) => shareFingerprintsOf(table, path, fingerprintsOf(lines));
const readOf = (table, path, lines) => readFingerprintsOf(table, path, fingerprintsOf(lines));
const noteRead = (table, path, lines) => noteReadOf(table, path, fingerprintsOf(lines));

// A carrier fact: the lists it leaves out are empty, and `seq` is the seq of the carrier event.
const fact = ({ seq = 0, written = [], skills = [], pruned = {} } = {}) => ({ seq, written, skills, pruned: { files: [], skills: [], ...pruned } });
const file = (path, ...lines) => ({ path, lines });

const frozen = (value) => {
  Object.freeze(value);
  for (const child of Object.values(value)) if (child !== null && typeof child === 'object' && !Object.isFrozen(child)) frozen(child);
  return value;
};

const MODES = [
  { name: 'as it comes', wire: value => value },
  { name: 'through JSON', wire: value => JSON.parse(JSON.stringify(value)) },
  { name: 'frozen', wire: frozen },
];

// The table the facts leave, folded onto an empty one in order.
const foldedBy = wire => facts => facts.reduce((table, each) => wire(noteCarrier(wire(table), wire(each))), emptyTable());

// A case that runs under each mode, given `tableOf(facts)` and `wire`.
function modal(title, body) {
  for (const { name, wire } of MODES) test(`${title} (${name})`, () => body(foldedBy(wire), wire));
}

// How many of the returned lines are carried: the lines that have a state and are not pruned.
const carriedIn = ({ returned, pruned, none }) => returned - pruned - none;

// `fresh` by seal: the order in which `noteRead` lists the seals is not part of what it answers.
const bySeal = fresh => [...fresh].sort((a, b) => a.seal - b.seal);

// ── noteCarrier: what a carrier leaves ───────────────────────────────────────

modal('a pruned line takes the pruned state and a written line the carried one, in the table of its own resource alone', (tableOf) => {
  const table = tableOf([fact({ written: [file(A, 'w1', 'w2')], pruned: { files: [file(A, 'p1'), file(B, 'p2')] } })]);

  assert.deepEqual(shareOf(table, A, ['p1']), { returned: 1, pruned: 1, none: 0 });
  assert.deepEqual(shareOf(table, A, ['w1', 'w2']), { returned: 2, pruned: 0, none: 0 });
  assert.deepEqual(shareOf(table, A, ['p1', 'w1', 'x']), { returned: 3, pruned: 1, none: 1 });
  assert.deepEqual(shareOf(table, B, ['p2', 'p1', 'w1']), { returned: 3, pruned: 1, none: 2 }, 'a line of a.js is no state of b.js');
  assert.deepEqual(shareOf(table, C, ['p1', 'p2', 'w1']), { returned: 3, pruned: 0, none: 3 }, 'a resource no carrier named');
});

modal('a fingerprint one carrier both prunes and writes is carried', (tableOf) => {
  const table = tableOf([fact({ written: [file(A, 'x')], pruned: { files: [file(A, 'x', 'y')] } })]);

  assert.deepEqual(shareOf(table, A, ['x']), { returned: 1, pruned: 0, none: 0 }, 'written wins, the write recorded after the cut');
  assert.deepEqual(shareOf(table, A, ['y']), { returned: 1, pruned: 1, none: 0 });
  assert.equal(prunedCountOf(table, A), 1);
});

modal('a later carrier overwrites an earlier one: a line pruned and then written is carried, one written and then pruned is pruned', (tableOf) => {
  const pruneXY = fact({ pruned: { files: [file(A, 'x', 'y')] } });
  const writeX = fact({ written: [file(A, 'x')] });
  const pruneAfterWrite = tableOf([writeX, pruneXY]);
  const writeAfterPrune = tableOf([pruneXY, writeX]);

  assert.deepEqual(shareOf(pruneAfterWrite, A, ['x']), { returned: 1, pruned: 1, none: 0 }, 'written, then pruned');
  assert.deepEqual(shareOf(writeAfterPrune, A, ['x']), { returned: 1, pruned: 0, none: 0 }, 'pruned, then written');
  assert.deepEqual(shareOf(writeAfterPrune, A, ['y']), { returned: 1, pruned: 1, none: 0 }, 'the line the later carrier does not name stays as it was');
  assert.equal(prunedCountOf(pruneAfterWrite, A), 2);
  assert.equal(prunedCountOf(writeAfterPrune, A), 1);
});

modal('a fingerprint is the text of the line with trailing space cut, whatever its position: leading space makes another line', (tableOf) => {
  const table = tableOf([fact({ pruned: { files: [file(A, 'first  ', 'second\t')] }, written: [file(A, ' third')] })]);

  assert.deepEqual(shareOf(table, A, ['first', 'second']), { returned: 2, pruned: 2, none: 0 });
  assert.deepEqual(shareOf(table, A, ['first \t', 'second  ']), { returned: 2, pruned: 2, none: 0 });
  assert.deepEqual(shareOf(table, A, [' first', 'second']), { returned: 2, pruned: 1, none: 1 }, 'space before the line is part of it');
  assert.deepEqual(shareOf(table, A, [' third  ']), { returned: 1, pruned: 0, none: 0 });
  assert.deepEqual(shareOf(table, A, ['third']), { returned: 1, pruned: 0, none: 1 });
});

modal('a skill takes the state of the latest carrier that named it: written carries it, pruned prunes it, and one carrier that does both carries it', (tableOf) => {
  const cut = fact({ pruned: { skills: ['tidy', 'notes'] } });
  const write = fact({ skills: ['tidy'] });
  const both = fact({ skills: ['lint'], pruned: { skills: ['lint'] } });
  const table = tableOf([cut, write, both]);

  assert.equal(skillStateOf(table, 'tidy'), 'carried', 'pruned, then written');
  assert.equal(skillStateOf(table, 'notes'), 'pruned');
  assert.equal(skillStateOf(table, 'lint'), 'carried', 'written and pruned by one carrier');
  assert.equal(skillStateOf(tableOf([write, cut]), 'tidy'), 'pruned', 'written, then pruned');
  assert.equal(skillStateOf(table, 'other'), undefined, 'a name no carrier named');
});

// M7 of the merged prune arm (`docs/superpowers/plans/2026-12-19-merged-prune-arm.md`): a candidate line is a reread line where its fingerprint under the entry's path is `pruned`; this is the state source it reads.
modal('lineStateOf answers the state of one fingerprint under one resource: pruned, carried, or none where no carrier named it there', (tableOf) => {
  const table = tableOf([fact({ written: [file(A, 'w1')], pruned: { files: [file(A, 'p1'), file(B, 'p2')] } })]);
  const [p1, p2, w1, never] = fingerprintsOf(['p1', 'p2', 'w1', 'never']);

  assert.equal(lineStateOf(table, A, p1), 'pruned');
  assert.equal(lineStateOf(table, A, w1), 'carried');
  assert.equal(lineStateOf(table, A, never), undefined, 'a line no carrier named');
  assert.equal(lineStateOf(table, A, p2), undefined, 'a line of b.js is no state of a.js');
  assert.equal(lineStateOf(table, C, p1), undefined, 'a resource no carrier named');
  assert.equal(lineStateOf(emptyTable(), A, p1), undefined);
});

modal('a skill and a file never share a state, and a carrier that names no resource leaves the table as it was', (tableOf, wire) => {
  const table = tableOf([fact({ skills: ['a.js'], pruned: { files: [file('tidy', 'x')] } })]);

  assert.equal(skillStateOf(table, 'tidy'), undefined);
  assert.equal(prunedCountOf(table, 'a.js'), 0);
  assert.deepEqual(shareOf(table, 'a.js', ['x']), { returned: 1, pruned: 0, none: 1 });
  assert.deepEqual(wire(noteCarrier(table, fact())), wire(table));
});

// ── Reading: shareOf, prunedCountOf, skillStateOf ────────────────────────────

modal('shareOf answers the lines of the window, those pruned and those with no state, so that the lines carried are what is left', (tableOf) => {
  const table = tableOf([fact({ written: [file(A, 'c1', 'c2')], pruned: { files: [file(A, 'p1', 'p2')] } })]);
  const share = shareOf(table, A, ['p1', 'c1', 'c2', 'never', 'p2', 'p1', 'never']);

  assert.deepEqual(share, { returned: 7, pruned: 3, none: 2 }, 'a line returned twice is counted twice');
  assert.equal(carriedIn(share), 2);
  assert.deepEqual(shareOf(table, A, []), { returned: 0, pruned: 0, none: 0 });
  assert.deepEqual(shareOf(emptyTable(), A, ['p1', 'c1']), { returned: 2, pruned: 0, none: 2 }, 'no resource named at all');
});

modal('prunedCountOf follows the state transitions of a resource\'s fingerprints and counts a state noted again once', (tableOf) => {
  const prune = fact({ pruned: { files: [file(A, 'x', 'y', 'x ')] } });
  const write = fact({ written: [file(A, 'x')] });

  assert.equal(prunedCountOf(emptyTable(), A), 0);
  assert.equal(prunedCountOf(tableOf([prune]), A), 2, 'x and "x " are one fingerprint');
  assert.equal(prunedCountOf(tableOf([prune, prune]), A), 2, 'pruned again');
  assert.equal(prunedCountOf(tableOf([prune, write]), A), 1, 'one written back');
  assert.equal(prunedCountOf(tableOf([prune, write, write]), A), 1, 'written again');
  assert.equal(prunedCountOf(tableOf([prune, write, prune]), A), 2, 'pruned again after being carried');
  assert.equal(prunedCountOf(tableOf([prune, fact({ written: [file(A, 'x', 'y')] })]), A), 0, 'all written back');
  assert.equal(prunedCountOf(tableOf([prune]), B), 0, 'another resource');
});

modal('a name or resource key that is a property of every object answers as any other unnamed key, and answers its own state once named', (tableOf) => {
  const odd = ['constructor', 'toString', 'hasOwnProperty', '__proto__'];
  const bare = tableOf([fact({ skills: ['tidy'], written: [file(A, 'x')] })]);

  for (const name of odd) {
    assert.equal(skillStateOf(bare, name), undefined, `skill ${name} unnamed`);
    assert.equal(prunedCountOf(bare, name), 0, `resource ${name} unnamed`);
    assert.deepEqual(shareOf(bare, name, ['x']), { returned: 1, pruned: 0, none: 1 }, `resource ${name} unnamed`);
  }
  const named = tableOf([fact({ skills: ['tidy'], pruned: { skills: odd, files: odd.map(path => file(path, 'x')) } })]);
  for (const name of odd) {
    assert.equal(skillStateOf(named, name), 'pruned', `skill ${name}`);
    assert.equal(prunedCountOf(named, name), 1, `resource ${name}`);
    assert.deepEqual(shareOf(named, name, ['x', 'y']), { returned: 2, pruned: 1, none: 1 }, `resource ${name}`);
  }
  assert.equal(skillStateOf(named, 'tidy'), 'carried', 'the names beside them keep theirs');
});

// ── Copy on write ────────────────────────────────────────────────────────────

modal('noteCarrier leaves the table and the fact it was given as they were, and the earlier table reads the earlier states after the later one was made', (tableOf, wire) => {
  const lines = Array.from({ length: 64 }, (_, index) => `line ${index}`);
  const first = tableOf([fact({ written: [file(A, ...lines.slice(0, 32)), file(B, 'b')], skills: ['tidy'], pruned: { files: [file(A, ...lines.slice(32))], skills: ['notes'] } })]);
  const before = structuredClone(first);
  const next = wire(fact({
    written: [file(A, ...lines.slice(40)), file(C, 'c')],
    skills: ['notes'],
    pruned: { files: [file(A, ...lines.slice(0, 8)), file(A, ...lines.slice(8, 16)), file(B, 'b')], skills: ['tidy'] },
  }));
  const nextBefore = structuredClone(next);

  const second = noteCarrier(first, next);

  assert.notEqual(second, first);
  assert.deepEqual(first, before, 'the table it was given');
  assert.deepEqual(next, nextBefore, 'the fact it was given');
  assert.deepEqual(shareOf(first, A, lines), { returned: 64, pruned: 32, none: 0 }, 'the earlier table, read after the later one was made');
  assert.equal(prunedCountOf(first, A), 32);
  assert.equal(skillStateOf(first, 'tidy'), 'carried');
  assert.equal(skillStateOf(first, 'notes'), 'pruned');
  assert.deepEqual(shareOf(first, B, ['b']), { returned: 1, pruned: 0, none: 0 });
  assert.equal(prunedCountOf(first, C), 0);
  assert.equal(prunedCountOf(second, A), 24, 'the later table holds the later states');
});

modal('a state the prototype chain holds under a fingerprint is no state of the resource, and the pruned count does not read it', (tableOf) => {
  const fingerprint = fingerprintOf(normalizeLine('x'));
  Object.prototype[fingerprint] = 'pruned';
  try {
    const table = tableOf([fact({ written: [file(A, 'x')] }), fact({ written: [file(A, 'x')] })]);

    assert.equal(prunedCountOf(table, A), 0, 'x was never pruned');
    assert.deepEqual(shareOf(table, A, ['x']), { returned: 1, pruned: 0, none: 0 });
  } finally {
    delete Object.prototype[fingerprint];
  }
});

modal('a carrier that names the same resource in many entries and many lines leaves each line as the entries in order say', (tableOf) => {
  const lines = Array.from({ length: 200 }, (_, index) => `line ${index}`);
  const table = tableOf([
    fact({ written: [file(A, ...lines)] }),
    fact({ pruned: { files: [file(A, ...lines.slice(0, 120)), file(A, ...lines.slice(100, 160))] }, written: [file(A, ...lines.slice(150, 170))] }),
  ]);
  const expected = lines.map((_, index) => (index >= 150 ? 'carried' : 'pruned'));

  assert.deepEqual(
    lines.map(text => shareOf(table, A, [text])),
    expected.map(state => ({ returned: 1, pruned: state === 'pruned' ? 1 : 0, none: 0 })),
    'every line has a state, none lost',
  );
  assert.equal(prunedCountOf(table, A), expected.filter(state => state === 'pruned').length);
});

// ── Attribution: the seal that last pruned a line or a skill ─────────────────

const fp = text => fingerprintOf(normalizeLine(text));
// A hit as `readOf` answers it: the seal, the fingerprint of the text and the rows of it the read returned.
const hit = (seal, text, rows) => ({ seal, fingerprint: fp(text), rows });

modal('readOf gives each pruned line a read returned the seal that pruned it, merged by fingerprint in the order the lines first appear, with the rows returned of it counted or not', (tableOf) => {
  const table = tableOf([fact({ seq: 10, written: [file(A, 'w')], pruned: { files: [file(A, 'p1', 'p2', 'p2 ')] } })]);
  const window = ['p2', 'w', 'p1', 'never', 'p2'];

  assert.deepEqual(readOf(table, A, window), { share: { returned: 5, pruned: 3, none: 1 }, hits: [hit(10, 'p2', 2), hit(10, 'p1', 1)] });
  assert.deepEqual(readOf(table, A, window).share, shareOf(table, A, window));
  assert.deepEqual(readOf(table, A, ['w', 'never']), { share: { returned: 2, pruned: 0, none: 1 }, hits: [] }, 'no pruned line returned');
  assert.deepEqual(readOf(table, A, []), { share: { returned: 0, pruned: 0, none: 0 }, hits: [] });
  assert.deepEqual(readOf(table, B, ['p1']), { share: { returned: 1, pruned: 0, none: 1 }, hits: [] }, 'a resource no carrier named');
  assert.deepEqual(readOf(emptyTable(), A, ['p1']).hits, []);
});

modal('a read is given by fingerprints, and a line with none (`null`) is returned and has no state: it counts in `none`, hits no seal and counts no row, whatever the table holds', (tableOf) => {
  const table = tableOf([fact({ seq: 10, written: [file(A, 'c')], pruned: { files: [file(A, 'p', 'p')] } })]);
  const prints = [...fingerprintsOf(['p', 'c']), null, null];

  assert.deepEqual(fingerprintsOf(['x', 'x  ', ' x']), [fp('x'), fp('x'), fp(' x')], 'the text with trailing space cut');
  assert.deepEqual(fingerprintsOf([]), []);
  assert.deepEqual(shareFingerprintsOf(table, A, prints), { returned: 4, pruned: 1, none: 2 });
  assert.deepEqual(readFingerprintsOf(table, A, prints), { share: { returned: 4, pruned: 1, none: 2 }, hits: [hit(10, 'p', 1)] });
  assert.deepEqual(noteReadOf(table, A, prints).fresh, [{ seal: 10, rows: 1 }], 'the pruned row counts, the lines with no fingerprint do not');
  assert.deepEqual(shareFingerprintsOf(table, A, [null]), { returned: 1, pruned: 0, none: 1 });
  assert.deepEqual(readFingerprintsOf(table, A, [null]), { share: { returned: 1, pruned: 0, none: 1 }, hits: [] });
  assert.deepEqual(readFingerprintsOf(emptyTable(), A, [null, ...fingerprintsOf(['p'])]), { share: { returned: 2, pruned: 0, none: 2 }, hits: [] });
});

modal('a line is matched by its normalized fingerprint alone: another position or space after it still hits, space before it, another text or another resource do not, and no text is stored', (tableOf) => {
  const table = tableOf([fact({ seq: 10, pruned: { files: [file(A, 'first  ', 'second', 'third')] } })]);

  assert.deepEqual(readOf(table, A, ['x', 'y', 'z', 'third', 'first']).hits, [hit(10, 'third', 1), hit(10, 'first', 1)], 'at positions of its own');
  assert.deepEqual(readOf(table, A, ['first\t', 'second ']).hits, [hit(10, 'first', 1), hit(10, 'second', 1)], 'other space after the line');
  assert.deepEqual(readOf(table, A, [' first']).hits, [], 'space before the line is part of it');
  assert.deepEqual(readOf(table, A, ['firsts']).hits, [], 'another text');
  assert.deepEqual(readOf(table, B, ['first']).hits, [], 'another resource');
  assert.ok(!JSON.stringify(table).includes('second'), 'no line of text is kept');
});

modal('a later carrier that prunes a fingerprint again moves its seal to itself and takes the rows it pruned of it, with none counted; what it does not name keeps its seal, in its resource and in the others', (tableOf, wire) => {
  const first = fact({ seq: 10, pruned: { files: [file(A, 'x', 'x', 'y'), file(B, 'x')] } });
  const second = fact({ seq: 20, pruned: { files: [file(A, 'x')] } });
  const counted = noteRead(tableOf([first]), A, ['x', 'x', 'y']);
  assert.deepEqual(counted.fresh, [{ seal: 10, rows: 3 }], 'the first seal\'s rows, all counted before the later carrier comes');

  const again = wire(noteCarrier(wire(counted.table), wire(second)));

  assert.deepEqual(readOf(again, A, ['x', 'y']).hits, [hit(20, 'x', 1), hit(10, 'y', 1)], 'x is the later seal\'s, y is still the first\'s');
  assert.deepEqual(readOf(again, B, ['x']).hits, [hit(10, 'x', 1)], 'another resource keeps its seal');
  assert.deepEqual(noteRead(again, A, ['x', 'x', 'y']).fresh, [{ seal: 20, rows: 1 }], 'x counts again for the later seal, which pruned one row of it; y was counted for the first');
  assert.deepEqual(noteRead(again, B, ['x']).fresh, [{ seal: 10, rows: 1 }], 'the other resource was never read');
});

modal('a line a later carrier writes is carried: no seal and no rows, no hit and nothing counted, and the table is as if the carrier it was pruned by had never named it', (tableOf) => {
  const prune = fact({ seq: 10, pruned: { files: [file(A, 'x', 'y')], skills: ['tidy', 'notes'] } });
  const write = fact({ seq: 20, written: [file(A, 'x')], skills: ['tidy'] });
  const table = tableOf([prune, write]);

  assert.deepEqual(readOf(table, A, ['x', 'y']).hits, [hit(10, 'y', 1)], 'only the line the later carrier did not name');
  assert.deepEqual(noteRead(table, A, ['x']).fresh, []);
  assert.deepEqual(noteRead(table, A, ['x']).share, { returned: 1, pruned: 0, none: 0 });
  assert.equal(skillSealOf(table, 'tidy'), null);
  assert.equal(skillSealOf(table, 'notes'), 10);
  const never = tableOf([fact({ seq: 10, pruned: { files: [file(A, 'y')], skills: ['notes'] } }), write]);
  assert.deepEqual(table, never, 'what the write cleared leaves no trace of the seal in the table');
});

modal('a line one carrier both prunes and writes is carried with no seal, and so is a skill', (tableOf) => {
  const table = tableOf([fact({ seq: 10, written: [file(A, 'x')], skills: ['lint'], pruned: { files: [file(A, 'x', 'x', 'y')], skills: ['lint', 'notes'] } })]);

  assert.deepEqual(readOf(table, A, ['x', 'y']), { share: { returned: 2, pruned: 1, none: 0 }, hits: [hit(10, 'y', 1)] });
  assert.equal(skillSealOf(table, 'lint'), null);
  assert.equal(skillSealOf(table, 'notes'), 10);
  assert.deepEqual(table, tableOf([fact({ seq: 10, written: [file(A, 'x')], skills: ['lint'], pruned: { files: [file(A, 'y')], skills: ['notes'] } })]));
});

modal('a line pruned again after it was carried takes the later seal with none of its rows counted', (tableOf) => {
  const table = tableOf([
    fact({ seq: 10, pruned: { files: [file(A, 'x', 'x')] } }),
    fact({ seq: 20, written: [file(A, 'x')] }),
    fact({ seq: 30, pruned: { files: [file(A, 'x')] } }),
  ]);

  assert.deepEqual(readOf(table, A, ['x']).hits, [hit(30, 'x', 1)]);
  assert.deepEqual(noteRead(table, A, ['x', 'x']).fresh, [{ seal: 30, rows: 1 }], 'one row pruned by the later seal, however many are returned');
});

// ── noteRead: the rows read back ─────────────────────────────────────────────

modal('noteRead counts of each pruned fingerprint the smaller of the rows returned and the rows pruned, and answers the rows newly counted by the seal that pruned them', (tableOf) => {
  const table = tableOf([fact({ seq: 10, pruned: { files: [file(A, 'two', 'two', 'one')] } }), fact({ seq: 20, pruned: { files: [file(A, 'later', 'later')] } })]);

  const reading = noteRead(table, A, ['two', 'two', 'two', 'one', 'one', 'later', 'never']);

  assert.deepEqual(bySeal(reading.fresh), [{ seal: 10, rows: 3 }, { seal: 20, rows: 1 }], 'three returned, two pruned: two; one returned of one pruned; one of the later seal\'s two');
  assert.deepEqual(reading.hits, [hit(10, 'two', 3), hit(10, 'one', 2), hit(20, 'later', 1)]);
  assert.deepEqual(reading.share, shareOf(table, A, ['two', 'two', 'two', 'one', 'one', 'later', 'never']));
  assert.deepEqual(reading.share, { returned: 7, pruned: 6, none: 1 });
  assert.deepEqual(noteRead(table, B, ['two']), { table, share: { returned: 1, pruned: 0, none: 1 }, hits: [], fresh: [] }, 'a resource no carrier named');
});

modal('a row counts once: the same row returned by a second read is not counted again, a read that returns more of the rows counts the rest, and the largest run is what counts, not the sum', (tableOf, wire) => {
  let table = tableOf([fact({ seq: 10, pruned: { files: [file(A, 'x', 'x ')] } })]);
  const read = (lines) => {
    const answered = noteRead(table, A, lines);
    table = wire(answered.table);
    return answered;
  };

  assert.deepEqual(read(['x']).fresh, [{ seal: 10, rows: 1 }], 'the first read of one of two rows');
  assert.deepEqual(read(['x']).fresh, [], 'another read of one row is the same row');
  assert.deepEqual(read(['x', 'y']).fresh, [], 'a window that returns it again');
  assert.deepEqual(read(['x', 'x']).fresh, [{ seal: 10, rows: 1 }], 'a read of both rows counts the second');
  assert.deepEqual(read(['x', 'x', 'x']).fresh, [], 'every pruned row is counted');
  assert.deepEqual(read(['y']), { table, share: { returned: 1, pruned: 0, none: 1 }, hits: [], fresh: [] });
});

modal('a read that counts nothing still gives its hits, and answers the table it was given', (tableOf, wire) => {
  const table = wire(noteRead(tableOf([fact({ seq: 10, pruned: { files: [file(A, 'x')] } })]), A, ['x']).table);

  const again = noteRead(table, A, ['x', 'w']);

  assert.deepEqual(again.fresh, []);
  assert.deepEqual(again.hits, [hit(10, 'x', 1)], 'the hit is given though the row is counted');
  assert.deepEqual(again.share, { returned: 2, pruned: 1, none: 1 });
  assert.equal(again.table, table);
});

modal('readOf changes no table, and noteRead leaves the table it was given as it was and answers a new one that holds the count', (tableOf) => {
  const table = tableOf([fact({ seq: 10, pruned: { files: [file(A, 'x', 'x', 'y')], skills: ['tidy'] } })]);
  const before = structuredClone(table);

  const read = readOf(table, A, ['x', 'y']);
  assert.deepEqual(table, before, 'readOf');
  assert.deepEqual(readOf(table, A, ['x', 'y']), read, 'readOf answers the same each time');

  const counted = noteRead(table, A, ['x', 'x']);
  assert.deepEqual(table, before, 'noteRead\'s input');
  assert.notEqual(counted.table, table);
  assert.deepEqual(noteRead(table, A, ['x', 'x']).fresh, [{ seal: 10, rows: 2 }], 'the table it was given counts as it did');
  assert.deepEqual(noteRead(counted.table, A, ['x', 'x', 'y']).fresh, [{ seal: 10, rows: 1 }], 'the table it answered counts the two rows of x and one of y');
  assert.equal(skillSealOf(counted.table, 'tidy'), 10);
  assert.deepEqual(readOf(counted.table, A, ['x', 'y']), read, 'the count changes no read');
});

// ── skillSealOf ──────────────────────────────────────────────────────────────

modal('skillSealOf answers the seal that pruned a skill that is pruned, null for one that was written, never named or pruned and then written, and the later seal for one pruned again', (tableOf) => {
  const table = tableOf([
    fact({ seq: 10, pruned: { skills: ['tidy', 'notes', 'lint'] }, skills: ['lint'] }),
    fact({ seq: 20, skills: ['tidy'], pruned: { skills: ['other'] } }),
    fact({ seq: 30, pruned: { skills: ['notes'] } }),
  ]);

  assert.equal(skillSealOf(table, 'notes'), 30, 'pruned again');
  assert.equal(skillSealOf(table, 'other'), 20);
  assert.equal(skillSealOf(table, 'tidy'), null, 'pruned and then written');
  assert.equal(skillSealOf(table, 'lint'), null, 'pruned and written by one carrier');
  assert.equal(skillSealOf(table, 'unnamed'), null);
  assert.equal(skillSealOf(emptyTable(), 'notes'), null);
  assert.equal(skillSealOf(tableOf([fact({ seq: 0, pruned: { skills: ['zero'] } })]), 'zero'), 0, 'a seal that is the integer zero is a seal');
});

modal('a skill named as a property of every object has no seal until a carrier prunes it, and then its own', (tableOf) => {
  const odd = ['constructor', 'toString', '__proto__'];

  for (const name of odd) assert.equal(skillSealOf(tableOf([fact({ seq: 1, skills: ['tidy'] })]), name), null, name);
  const table = tableOf([fact({ seq: 7, pruned: { skills: odd } }), fact({ seq: 8, skills: ['toString'] })]);
  assert.equal(skillSealOf(table, 'constructor'), 7);
  assert.equal(skillSealOf(table, '__proto__'), 7);
  assert.equal(skillSealOf(table, 'toString'), null);
});

// ── isTable ──────────────────────────────────────────────────────────────────

const heldTable = () => noteRead(
  [
    fact({ seq: 3, written: [file(A, 'w')], skills: ['tidy', 'kept'], pruned: { files: [file(A, 'x', 'x', 'y'), file(B, 'z')], skills: ['notes'] } }),
    fact({ seq: 9, written: [file(B, 'z2')], pruned: { files: [file(A, 'y')], skills: ['tidy'] } }),
  ].reduce((table, each) => noteCarrier(table, each), emptyTable()),
  A, ['x', 'y'],
).table;
const mended = change => change(structuredClone(heldTable()));
const aFile = table => table.files[A];
const aSeal = table => Object.values(aFile(table).seals)[0];

test('isTable accepts the empty table, a table that went through JSON and a table the judge\'s carriers made, whatever the resource or skill is called', () => {
  assert.equal(isTable(emptyTable()), true);
  assert.equal(isTable(heldTable()), true);
  assert.equal(isTable(JSON.parse(JSON.stringify(heldTable()))), true);
  const odd = ['constructor', '__proto__', 'toString'];
  const named = noteCarrier(emptyTable(), fact({ seq: 1, written: [file('hasOwnProperty', 'q')], pruned: { files: odd.map(path => file(path, 'x')), skills: odd } }));
  assert.equal(isTable(named), true);
  assert.equal(isTable(JSON.parse(JSON.stringify(named))), true);
});

test('isTable rejects what is no table: a missing member, a state that is neither pruned nor carried, a seal or a count that is no integer, and a count or a seal the states do not bear out', () => {
  const rejected = [
    ['no table', null], ['an array', []], ['a string', 'table'], ['no files', mended(({ files, ...rest }) => rest)],
    ['no skills', (({ skills, ...rest }) => rest)(heldTable())], ['no skill seals', (({ skillSeals, ...rest }) => rest)(heldTable())],
    ['files that are a list', { ...heldTable(), files: [] }],
    ['a resource that is no object', { ...heldTable(), files: { [A]: 'a.js' } }],
    ['a resource with no states', mended((table) => { delete aFile(table).states; return table; })],
    ['a resource with no seals', mended((table) => { delete aFile(table).seals; return table; })],
    ['a resource with no pruned count', mended((table) => { delete aFile(table).pruned; return table; })],
    ['a state that is neither', mended((table) => { aFile(table).states[Object.keys(aFile(table).states)[0]] = 'removed'; return table; })],
    ['a skill state that is neither', mended((table) => { table.skills.tidy = 'removed'; return table; })],
    ['a seal that is a fraction', mended((table) => { aSeal(table).seal = 1.5; return table; })],
    ['a seal that is text', mended((table) => { aSeal(table).seal = '3'; return table; })],
    ['a seal that is null', mended((table) => { aSeal(table).seal = null; return table; })],
    ['a seal below zero', mended((table) => { aSeal(table).seal = -1; return table; })],
    ['rows that are a fraction', mended((table) => { aSeal(table).rows = 1.5; return table; })],
    ['no rows', mended((table) => { delete aSeal(table).rows; return table; })],
    ['rows that are none', mended((table) => { aSeal(table).rows = 0; return table; })],
    ['counted rows that are text', mended((table) => { aSeal(table).counted = '0'; return table; })],
    ['counted rows below zero', mended((table) => { aSeal(table).counted = -1; return table; })],
    ['more rows counted than pruned', mended((table) => { aSeal(table).counted = aSeal(table).rows + 1; return table; })],
    ['a pruned count that is a fraction', mended((table) => { aFile(table).pruned = 0.5; return table; })],
    ['a pruned count the states do not bear out', mended((table) => { aFile(table).pruned += 1; return table; })],
    ['a skill seal that is a fraction', mended((table) => { table.skillSeals.notes = 0.5; return table; })],
    ['a skill seal that is text', mended((table) => { table.skillSeals.notes = '3'; return table; })],
    ['a pruned line with no seal', mended((table) => { delete aFile(table).seals[Object.keys(aFile(table).seals)[0]]; return table; })],
    ['a carried line that has a seal', mended((table) => { aFile(table).seals[fp('w')] = { seal: 1, rows: 1, counted: 0 }; return table; })],
    ['a pruned skill with no seal', mended((table) => { delete table.skillSeals.notes; return table; })],
    ['a carried skill that has a seal', mended((table) => { table.skillSeals.kept = 9; return table; })],
  ];
  assert.equal(isTable(heldTable()), true, 'the table they are made of');
  for (const [why, value] of rejected) assert.equal(isTable(value), false, why);
});

// ── Against a reference model ────────────────────────────────────────────────

// The two tables the judge kept before the module took them over, as Maps: the oracle the table is compared with, a line keyed by its fingerprint.
function referenceOf() {
  const files = new Map();
  const skills = new Map();
  const fingerprintsOf = lines => lines.map(text => fingerprintOf(normalizeLine(text)));
  function markLine(path, fingerprint, state) {
    const entry = files.get(path) ?? { states: new Map(), pruned: 0 };
    files.set(path, entry);
    const before = entry.states.get(fingerprint);
    if (before === state) return;
    entry.states.set(fingerprint, state);
    entry.pruned += (state === 'pruned' ? 1 : 0) - (before === 'pruned' ? 1 : 0);
  }
  return {
    note({ written, skills: writtenSkills, pruned }) {
      for (const { path, lines } of pruned.files) for (const fingerprint of fingerprintsOf(lines)) markLine(path, fingerprint, 'pruned');
      for (const name of pruned.skills) skills.set(name, 'pruned');
      for (const { path, lines } of written) for (const fingerprint of fingerprintsOf(lines)) markLine(path, fingerprint, 'carried');
      for (const name of writtenSkills) skills.set(name, 'carried');
    },
    share(path, lines) {
      const states = fingerprintsOf(lines).map(fingerprint => files.get(path)?.states.get(fingerprint));
      return { returned: states.length, pruned: states.filter(state => state === 'pruned').length, none: states.filter(state => state === undefined).length };
    },
    prunedCount: path => files.get(path)?.pruned ?? 0,
    skillState: name => skills.get(name),
  };
}

// A seeded generator (mulberry32), so that a failing sequence reruns as it ran.
function randomOf(seed) {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

const VOCABULARY = ['alpha', 'alpha  ', 'beta', 'beta\t', 'gamma', ' gamma', '', '  ', 'delta', 'epsilon', 'zeta ', 'eta'];
const PATHS = [A, B, C, 'constructor'];
const SKILLS = ['notes', 'tidy', 'lint', 'toString', '__proto__'];

for (const { name, wire } of MODES) {
  for (const seed of [7, 20261216]) {
    test(`over a seeded run of carriers the table reads as the Map model of the judge's former tables at every carrier (seed ${seed}, ${name})`, () => {
      const random = randomOf(seed);
      const pick = list => list[Math.floor(random() * list.length)];
      const some = (list, most) => Array.from({ length: Math.floor(random() * (most + 1)) }, () => pick(list));
      const filesOf = () => some(PATHS, 2).map(path => file(path, ...some(VOCABULARY, 6)));
      const reference = referenceOf();
      const seen = { pruned: 0, carried: 0, none: 0 };
      let table = emptyTable();

      for (let index = 0; index < 300; index++) {
        const carrier = fact({ written: filesOf(), skills: some(SKILLS, 2), pruned: { files: filesOf(), skills: some(SKILLS, 2) } });
        table = wire(noteCarrier(wire(table), wire(carrier)));
        reference.note(carrier);

        for (const path of PATHS) {
          const windows = [VOCABULARY, ...VOCABULARY.map(text => [text]), some(VOCABULARY, 8), some(VOCABULARY, 3)];
          for (const window of windows) {
            const share = shareOf(table, path, window);
            assert.deepEqual(share, reference.share(path, window), `carrier ${index}: ${path} window ${JSON.stringify(window)}`);
            seen.pruned += share.pruned;
            seen.none += share.none;
            seen.carried += carriedIn(share);
          }
          assert.equal(prunedCountOf(table, path), reference.prunedCount(path), `carrier ${index}: pruned count of ${path}`);
        }
        for (const skill of SKILLS) assert.equal(skillStateOf(table, skill), reference.skillState(skill), `carrier ${index}: skill ${skill}`);
      }
      assert.ok(seen.pruned > 0 && seen.carried > 0 && seen.none > 0, `the run reads lines in every state ${JSON.stringify(seen)}`);
    });
  }
}

// The attribution and the rows read back, as a model of their own: each line of a resource and each skill in a Map, written the way the contract says it rather than the way the table keeps it.
function attributionModelOf() {
  const lines = new Map();
  const skills = new Map();
  const keyOf = (path, fingerprint) => `${JSON.stringify(path)}:${fingerprint}`;
  const fingerprintsOf = texts => texts.map(text => fingerprintOf(normalizeLine(text)));
  return {
    note({ seq, written, skills: carried, pruned }) {
      const rows = new Map();
      for (const { path, lines: texts } of pruned.files) for (const fingerprint of fingerprintsOf(texts)) rows.set(keyOf(path, fingerprint), (rows.get(keyOf(path, fingerprint)) ?? 0) + 1);
      for (const [key, count] of rows) lines.set(key, { state: 'pruned', seal: seq, rows: count, counted: 0 });
      for (const name of pruned.skills) skills.set(name, { state: 'pruned', seal: seq });
      for (const { path, lines: texts } of written) for (const fingerprint of fingerprintsOf(texts)) lines.set(keyOf(path, fingerprint), { state: 'carried' });
      for (const name of carried) skills.set(name, { state: 'carried' });
    },
    // The hits of a read, and the rows it newly counts where `count` is given.
    read(path, texts, count) {
      const returned = new Map();
      for (const fingerprint of fingerprintsOf(texts)) if (lines.get(keyOf(path, fingerprint))?.state === 'pruned') returned.set(fingerprint, (returned.get(fingerprint) ?? 0) + 1);
      const hits = [...returned].map(([fingerprint, rows]) => ({ seal: lines.get(keyOf(path, fingerprint)).seal, fingerprint, rows }));
      const fresh = new Map();
      if (count) {
        for (const { seal, fingerprint, rows } of hits) {
          const line = lines.get(keyOf(path, fingerprint));
          const taken = Math.min(rows, line.rows);
          if (taken <= line.counted) continue;
          fresh.set(seal, (fresh.get(seal) ?? 0) + taken - line.counted);
          line.counted = taken;
        }
      }
      return { hits, fresh: [...fresh].map(([seal, rows]) => ({ seal, rows })) };
    },
    skillSeal: name => (skills.get(name)?.state === 'pruned' ? skills.get(name).seal : null),
  };
}

for (const { name, wire } of MODES) {
  for (const seed of [11, 20261217]) {
    test(`over a seeded run of carriers and reads the table's seals, hits and counted rows are those of the Map model at every step, and it stays a table (seed ${seed}, ${name})`, () => {
      const random = randomOf(seed);
      const pick = list => list[Math.floor(random() * list.length)];
      const some = (list, most) => Array.from({ length: Math.floor(random() * (most + 1)) }, () => pick(list));
      const filesOf = () => some(PATHS, 2).map(path => file(path, ...some(VOCABULARY, 6)));
      const model = attributionModelOf();
      const seen = { hits: 0, fresh: 0, held: 0, moved: 0 };
      let table = emptyTable();
      const sealOf = (path, text) => model.read(path, [text], false).hits[0]?.seal;

      for (let index = 0; index < 300; index++) {
        const carrier = fact({ seq: index * 3 + 1, written: filesOf(), skills: some(SKILLS, 2), pruned: { files: filesOf(), skills: some(SKILLS, 2) } });
        const sealsBefore = PATHS.flatMap(path => VOCABULARY.map(text => sealOf(path, text)));
        table = wire(noteCarrier(wire(table), wire(carrier)));
        model.note(carrier);
        seen.moved += PATHS.flatMap(path => VOCABULARY.map(text => sealOf(path, text))).filter((seal, at) => seal !== undefined && sealsBefore[at] !== undefined && seal !== sealsBefore[at]).length;

        for (let reading = 0; reading < 4; reading++) {
          const path = pick(PATHS);
          const prunedNow = VOCABULARY.filter(text => sealOf(path, text) !== undefined);
          const window = reading % 2 === 0 || prunedNow.length === 0 ? some(VOCABULARY, 8) : some(prunedNow, 5);
          const expected = model.read(path, window, false);
          assert.deepEqual(readOf(table, path, window), { share: shareOf(table, path, window), hits: expected.hits }, `carrier ${index}: readOf ${path} ${JSON.stringify(window)}`);

          const counted = model.read(path, window, true);
          const answered = noteRead(table, path, window);
          assert.deepEqual({ hits: answered.hits, fresh: bySeal(answered.fresh) }, { hits: counted.hits, fresh: bySeal(counted.fresh) }, `carrier ${index}: noteRead ${path} ${JSON.stringify(window)}`);
          assert.deepEqual(answered.share, shareOf(table, path, window));
          table = wire(answered.table);
          seen.hits += counted.hits.length;
          seen.fresh += counted.fresh.length;
          seen.held += counted.hits.length > 0 && counted.fresh.length === 0 ? 1 : 0;
        }
        for (const skill of SKILLS) assert.equal(skillSealOf(table, skill), model.skillSeal(skill), `carrier ${index}: seal of skill ${skill}`);
        assert.equal(isTable(table), true, `carrier ${index}: the table is a table`);
        assert.equal(isTable(JSON.parse(JSON.stringify(table))), true);
      }
      assert.ok(seen.hits > 0 && seen.fresh > 0 && seen.held > 0 && seen.moved > 0, `the run reads hits, counts rows, re-reads counted rows and moves seals ${JSON.stringify(seen)}`);
    });
  }
}
