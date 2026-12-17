// `touchedOf` (`lib/inner-seal/touched.js`): the held files and skills the resources a seal's replaced events touched name, the
// resource keys a surface view's `resourcesOf` gives (`test/surface-projection.test.js` holds how a view attributes them). The held
// set here is written by hand, the way the view's `heldPaths` and `heldSkills` answer it.
import test from 'node:test';
import assert from 'node:assert/strict';

import { touchedOf } from '../lib/inner-seal/touched.js';

const A = '/repo/src/a.js';
const B = '/repo/src/b.js';
const C = '/repo/src/c.js';

// Held: three files and two skills.
const held = {
  paths: new Map([[A, [2, 3, 4]], [B, [1, 2, 3]], [C, [1, 2]]]),
  skills: new Map([['tdd', 'TDD again'], ['grill', 'Grill body']]),
};

test('a file is touched when its key is among the resources, and keeps the lines it is held over', () => {
  assert.deepEqual(touchedOf(held, new Set([B, C])), { paths: new Map([[B, [1, 2, 3]], [C, [1, 2]]]), skills: new Map() });
  assert.deepEqual(touchedOf(held, new Set([A])), { paths: new Map([[A, [2, 3, 4]]]), skills: new Map() });
});

test('no resources touch nothing', () => {
  assert.deepEqual(touchedOf(held, new Set()), { paths: new Map(), skills: new Map() });
});

test('a skill is touched when its prefixed key is among the resources, and keeps its held text', () => {
  assert.deepEqual(touchedOf(held, new Set(['skill:tdd', 'skill:grill'])), { paths: new Map(), skills: new Map([['tdd', 'TDD again'], ['grill', 'Grill body']]) });
  assert.deepEqual(touchedOf(held, new Set(['skill:grill'])), { paths: new Map(), skills: new Map([['grill', 'Grill body']]) });
});

test('a file and a skill of one name are two keys: a skill\'s key touches no file of its name, nor a file\'s key a skill', () => {
  const named = { paths: new Map([['tdd', [1]]]), skills: new Map([['tdd', 'TDD body']]) };
  assert.deepEqual(touchedOf(named, new Set(['skill:tdd'])), { paths: new Map(), skills: new Map([['tdd', 'TDD body']]) });
  assert.deepEqual(touchedOf(named, new Set(['tdd'])), { paths: new Map([['tdd', [1]]]), skills: new Map() });
});

test('a key no longer held is no result, and the held order stands whatever order the resources come in', () => {
  const later = {
    paths: new Map([[B, [1, 2, 3]], [A, [2, 3, 4]]]),
    skills: new Map([['grill', 'Grill body']]),
  };
  const touched = touchedOf(later, new Set([A, C, B, 'skill:tdd', 'skill:grill']));
  assert.deepEqual([...touched.paths], [[B, [1, 2, 3]], [A, [2, 3, 4]]]);
  assert.deepEqual([...touched.skills], [['grill', 'Grill body']]);
});
