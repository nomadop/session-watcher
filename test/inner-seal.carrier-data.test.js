// The carrier event's field beside `source` (`lib/inner-seal/carrier-data.js`): the pruned record, built by its writer and decoded by its readers from one module. A reader checks the shape itself, and a field that fails it is no field.
import test from 'node:test';
import assert from 'node:assert/strict';

import { PRUNED_FIELD, prunedOf, prunedRecordOf } from '../lib/inner-seal/carrier-data.js';
import { SCORE_TIERS } from '../lib/resource-key.js';
import { innerSealCarrier } from './helpers/dsh-events.js';

const FILE = { path: '/repo/a.js', tier: 'S', lines: [[3, 'const a = 1;'], [9, '']] };
const OTHER_FILE = { path: '/repo/b.js', tier: 'N', lines: [[1, 'export {};']] };
const SKILL = { name: 'tdd' };

// A pruned record as the data holds it, with `change` made to a copy of it.
const dataWith = (change) => {
  const record = structuredClone(prunedRecordOf({ files: [FILE, OTHER_FILE], skills: [SKILL] }));
  change(record);
  return { [PRUNED_FIELD]: record };
};

test('the field is named as the carrier data keys it', () => {
  assert.equal(PRUNED_FIELD, 'pruned');
});

test('prunedRecordOf answers the files and the skills as given', () => {
  assert.deepEqual(prunedRecordOf({ files: [FILE, OTHER_FILE], skills: [SKILL] }), { files: [FILE, OTHER_FILE], skills: [SKILL] });
});

test('prunedRecordOf answers the shape with an empty list where only files or only skills were pruned', () => {
  assert.deepEqual(prunedRecordOf({ files: [FILE], skills: [] }), { files: [FILE], skills: [] });
  assert.deepEqual(prunedRecordOf({ files: [], skills: [SKILL] }), { files: [], skills: [SKILL] });
});

test('prunedRecordOf answers null where nothing was pruned, so no field is written', () => {
  assert.equal(prunedRecordOf({ files: [], skills: [] }), null);
});

test('prunedRecordOf answers a copy: changing it leaves the arguments as they were', () => {
  const files = [structuredClone(FILE)];
  const skills = [{ ...SKILL }];
  const record = prunedRecordOf({ files, skills });
  record.files[0].lines[0][1] = 'changed';
  record.files[0].lines.push([4, 'more']);
  record.files.push(OTHER_FILE);
  record.skills[0].name = 'changed';
  assert.deepEqual(files, [FILE]);
  assert.deepEqual(skills, [SKILL]);
});

test('prunedOf decodes a sound field', () => {
  const data = { [PRUNED_FIELD]: prunedRecordOf({ files: [FILE, OTHER_FILE], skills: [SKILL] }) };
  assert.deepEqual(prunedOf(data), { files: [FILE, OTHER_FILE], skills: [SKILL] });
});

test('prunedOf decodes a field with only files or only skills', () => {
  assert.deepEqual(prunedOf({ [PRUNED_FIELD]: prunedRecordOf({ files: [FILE], skills: [] }) }), { files: [FILE], skills: [] });
  assert.deepEqual(prunedOf({ [PRUNED_FIELD]: prunedRecordOf({ files: [], skills: [SKILL] }) }), { files: [], skills: [SKILL] });
});

test('prunedOf decodes every tier a score may name', () => {
  for (const tier of SCORE_TIERS) {
    assert.deepEqual(prunedOf({ [PRUNED_FIELD]: prunedRecordOf({ files: [{ ...FILE, tier }], skills: [] }) })?.files[0].tier, tier);
  }
});

test('prunedOf answers a copy: changing it leaves the data as it was', () => {
  const data = { [PRUNED_FIELD]: prunedRecordOf({ files: [FILE], skills: [SKILL] }) };
  const before = structuredClone(data);
  const decoded = prunedOf(data);
  decoded.files[0].lines[0][1] = 'changed';
  decoded.files.push(OTHER_FILE);
  decoded.skills[0].name = 'changed';
  assert.deepEqual(data, before);
});

test('prunedOf answers null for data that carries no field or no data', () => {
  assert.equal(prunedOf({}), null);
  assert.equal(prunedOf({ source: { kind: 'session-watcher-inner-seal' } }), null);
  assert.equal(prunedOf(undefined), null);
  assert.equal(prunedOf(null), null);
  assert.equal(prunedOf('pruned'), null);
});

// The reader checks the shape itself: whatever the writer was, a field that fails is as good as none, and one bad item leaves no good item behind.
test('prunedOf answers null for a field that is not an object of two lists', () => {
  for (const field of [null, 'pruned', 7, [], {}, { files: [FILE] }, { skills: [SKILL] }, { files: FILE, skills: [] }, { files: [FILE], skills: SKILL }]) {
    assert.equal(prunedOf({ [PRUNED_FIELD]: field }), null, JSON.stringify(field));
  }
});

test('prunedOf answers null where both lists are empty', () => {
  assert.equal(prunedOf({ [PRUNED_FIELD]: { files: [], skills: [] } }), null);
});

test('prunedOf answers null where a file has no path or an empty one', () => {
  assert.equal(prunedOf(dataWith((record) => { record.files[1].path = ''; })), null);
  assert.equal(prunedOf(dataWith((record) => { delete record.files[1].path; })), null);
  assert.equal(prunedOf(dataWith((record) => { record.files[1].path = 3; })), null);
});

test('prunedOf answers null where a file tier is no tier of SCORE_TIERS', () => {
  for (const tier of ['a', 'X', '', undefined, 1]) {
    assert.equal(prunedOf(dataWith((record) => { record.files[1].tier = tier; })), null, String(tier));
  }
});

test('prunedOf answers null where a file has no lines or an element is no line write', () => {
  assert.equal(prunedOf(dataWith((record) => { record.files[1].lines = []; })), null);
  assert.equal(prunedOf(dataWith((record) => { delete record.files[1].lines; })), null);
  assert.equal(prunedOf(dataWith((record) => { record.files[1].lines = 'x'; })), null);
  for (const line of [[0, 'x'], [-1, 'x'], [1.5, 'x'], ['1', 'x'], [1, 2], [1], [1, 'x', 'y'], 'x', null, { 0: 1, 1: 'x' }]) {
    assert.equal(prunedOf(dataWith((record) => { record.files[1].lines.push(line); })), null, JSON.stringify(line));
  }
});

test('prunedOf answers null where a skill has no name or an empty one', () => {
  assert.equal(prunedOf(dataWith((record) => { record.skills[0].name = ''; })), null);
  assert.equal(prunedOf(dataWith((record) => { delete record.skills[0].name; })), null);
  assert.equal(prunedOf(dataWith((record) => { record.skills[0].name = 3; })), null);
  assert.equal(prunedOf(dataWith((record) => { record.skills.push(null); })), null);
});

test('prunedOf answers null for the whole field where one item is bad, not for the good ones', () => {
  const bad = dataWith((record) => { record.files[1].tier = 'X'; });
  assert.equal(prunedOf(bad), null);
  assert.notEqual(prunedOf(dataWith(() => {})), null);
});

test('innerSealCarrier lays the pruned record on the carrier data beside source, where the decoder finds it', () => {
  const carrier = innerSealCarrier({
    sourceEventSeqs: [1, 2],
    data: { [PRUNED_FIELD]: prunedRecordOf({ files: [FILE], skills: [] }) },
  });
  assert.deepEqual(prunedOf(carrier.data), { files: [FILE], skills: [] });
  assert.equal(carrier.data.source.kind, 'session-watcher-inner-seal');
  assert.equal(innerSealCarrier({ sourceEventSeqs: [1] }).data.pruned, undefined);
});
