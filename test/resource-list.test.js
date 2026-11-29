// The one rendering of the resources a model reads as a list and the parse of the keys it answers with (`lib/resource-list.js`): the places that shorten a path when it is written are the places that lengthen it when it is read, so each path a list shows is a key the batch accepts.
import test from 'node:test';
import assert from 'node:assert/strict';
import { symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { directoryKeyOf, renderResourceList, resolveScoreKeys } from '../lib/resource-list.js';
import { realPathOf } from '../lib/real-path.js';
import { partsOfLine } from './helpers/resource-list-text.js';
import { symlinkedDirectory } from './helpers/symlink-alias.js';

const linesOf = (resources, places) => {
  const { files, skills } = renderResourceList(resources, places);
  return [...files, ...skills];
};

const PLACES = { cwd: '/Users/x/repo', home: '/Users/x' };

test('a file under the working directory is its path relative to it, one under home outside it is written from ~/, any other its whole key', () => {
  const resources = [
    { key: '/Users/x/repo/lib/wire.js', column: 'N' },
    { key: '/Users/x/notes/todo.md', column: 'A' },
    { key: '/etc/hosts', column: 'A' },
    { key: '/Users/x/repo/dsh/src/bucket-score.js', column: 'S' },
    { key: 'skill:tdd', column: 'A' },
  ];
  assert.deepEqual(linesOf(resources, PLACES), [
    '/etc/hosts  [A]', 'dsh/src/bucket-score.js  [S]', 'lib/wire.js  [N]', '~/notes/todo.md  [A]', 'skill:tdd  [A]',
  ]);
});

test('the lines are sorted by the text as written, whatever order the keys come in, the files and then the skills', () => {
  const keys = ['/Users/x/repo/b.js', 'skill:tdd', '/Users/x/repo/a/z.js', '/Users/x/repo/a.js', 'skill:code-review', '/Users/x/repo/a-b.js', '/Users/x/repo/A.js'];
  const forward = linesOf(keys.map(key => ({ key })), PLACES);
  assert.deepEqual(forward, ['A.js', 'a-b.js', 'a.js', 'a/z.js', 'b.js', 'skill:code-review', 'skill:tdd']);
  assert.deepEqual(linesOf([...keys].reverse().map(key => ({ key })), PLACES), forward);
});

test('a column follows the key in brackets after the gap where one is given, so the key is everything before it, and an empty group has no line', () => {
  assert.deepEqual(renderResourceList([{ key: '/r/a.js', column: 1200 }, { key: 'skill:tdd' }], { cwd: '/r' }), { files: ['a.js  [1200]'], skills: ['skill:tdd'] });
  assert.deepEqual(renderResourceList([{ key: '/r/a.js' }], { cwd: '/r' }), { files: ['a.js'], skills: [] });
  assert.deepEqual(renderResourceList([{ key: 'skill:tdd', column: 'N' }], PLACES), { files: [], skills: ['skill:tdd  [N]'] });
  assert.deepEqual(renderResourceList([], PLACES), { files: [], skills: [] });
});

test('a directory counts only as a whole name: a sibling that shares the spelling is another place', () => {
  assert.deepEqual(linesOf([{ key: '/Users/x/repo-old/a.js' }, { key: '/Users/xavier/a.js' }, { key: '/Users/x/repo/a.js' }], PLACES),
    ['/Users/xavier/a.js', 'a.js', '~/repo-old/a.js']);
});

test('the working directory comes first where it lies under home, and with no place given every key is whole', () => {
  assert.deepEqual(linesOf([{ key: '/Users/x/repo/a.js' }, { key: '/Users/x/b.js' }], PLACES), ['a.js', '~/b.js']);
  assert.deepEqual(linesOf([{ key: '/Users/x/repo/a.js' }, { key: '/Users/x/b.js' }], {}), ['/Users/x/b.js', '/Users/x/repo/a.js']);
  assert.deepEqual(linesOf([{ key: '/Users/x/repo/a.js' }], { cwd: null, home: null }), ['/Users/x/repo/a.js']);
  assert.deepEqual(linesOf([{ key: '/Users/x/repo/a.js' }], { cwd: '', home: '' }), ['/Users/x/repo/a.js']);
});

test('a place is read in the form of a key: its separators are slashes and a trailing one is no part of it, a Windows drive included', () => {
  assert.equal(directoryKeyOf('C:\\Users\\x\\repo\\'), 'C:/Users/x/repo');
  assert.equal(directoryKeyOf('/Users/x/repo//'), '/Users/x/repo');
  assert.equal(directoryKeyOf('/'), '');
  assert.equal(directoryKeyOf(null), null);
  assert.deepEqual(linesOf([{ key: 'C:/Users/x/repo/lib/a.js' }, { key: 'D:/other/b.js' }], { cwd: 'C:\\Users\\x\\repo\\' }), ['D:/other/b.js', 'lib/a.js']);
});

test('a name that holds spaces, the gap and brackets itself leaves the key whole: it is everything before the last bracketed column', () => {
  const keys = ['/Users/x/repo/my notes/a  b.md', '/Users/x/repo/c [1].md', '/Users/x/repo/d  [2].md'];
  const { files } = renderResourceList(keys.map(key => ({ key, column: 'N' })), PLACES);
  assert.deepEqual(files, ['c [1].md  [N]', 'd  [2].md  [N]', 'my notes/a  b.md  [N]']);
  assert.deepEqual(files.map(line => partsOfLine(line)), [
    { written: 'c [1].md', column: 'N' }, { written: 'd  [2].md', column: 'N' }, { written: 'my notes/a  b.md', column: 'N' },
  ]);
  const { scores } = resolveScoreKeys(Object.fromEntries(files.map(line => [partsOfLine(line).written, 'A'])), keys, PLACES);
  assert.deepEqual(Object.keys(scores).sort(), [...keys].sort());
});

const WINDOWS = { cwd: 'C:\\Users\\x\\repo', home: 'C:\\Users\\x' };

test('with a Windows working directory and home, a list written from them is read back to the candidates it was written from, and a drive other than theirs stays whole', () => {
  const keys = ['C:/Users/x/repo/lib/a.js', 'C:/Users/x/notes/todo.md', 'C:/Users/xavier/c.js', 'D:/other/b.js', 'skill:tdd'];
  const { files, skills } = renderResourceList(keys.map(key => ({ key, column: 'A' })), WINDOWS);
  assert.deepEqual([...files, ...skills], ['C:/Users/xavier/c.js  [A]', 'D:/other/b.js  [A]', 'lib/a.js  [A]', '~/notes/todo.md  [A]', 'skill:tdd  [A]']);
  const written = [...files, ...skills].map(line => partsOfLine(line).written);
  const { scores, submittedKey } = resolveScoreKeys(Object.fromEntries(written.map(path => [path, 'N'])), keys, WINDOWS);
  assert.deepEqual(Object.keys(scores).sort(), [...keys].sort());
  assert.equal(submittedKey('C:/Users/x/repo/lib/a.js'), 'lib/a.js');
  assert.equal(submittedKey('C:/Users/x/notes/todo.md'), '~/notes/todo.md');
  assert.equal(submittedKey('D:/other/b.js'), 'D:/other/b.js');
});

const CANDIDATES = ['/Users/x/repo/lib/a.js', '/Users/x/repo/top.js', '/Users/x/notes/todo.md', '/etc/hosts', 'skill:tdd'];

test('a submitted key that is a candidate stays; a path from the working directory or from ~/ lengthens to the candidate it names, a leading ./ dropped', () => {
  const { scores } = resolveScoreKeys({ '/etc/hosts': 'N', 'lib/a.js': 'S', './top.js': 'R', '~/notes/todo.md': 'N', 'skill:tdd': 'A' }, CANDIDATES, PLACES);
  assert.deepEqual(scores, { '/etc/hosts': 'N', '/Users/x/repo/lib/a.js': 'S', '/Users/x/repo/top.js': 'R', '/Users/x/notes/todo.md': 'N', 'skill:tdd': 'A' });
});

test('every path a list shows is a key the batch accepts: the written line, read back, is the candidate it was written from', () => {
  const keys = CANDIDATES.filter(key => !key.startsWith('skill:'));
  const written = renderResourceList(keys.map(key => ({ key, column: 'A' })), PLACES).files.map(line => partsOfLine(line).written);
  assert.equal(written.length, keys.length);
  const { scores } = resolveScoreKeys(Object.fromEntries(written.map(path => [path, 'N'])), CANDIDATES, PLACES);
  assert.deepEqual(Object.keys(scores).sort(), [...keys].sort());
});

test('a key that names no candidate goes through as submitted, ~/ with no home and a skill key included, no .. is resolved and one leading ./ alone is dropped', () => {
  const batch = { 'lib/missing.js': 'N', '../x.js': 'A', 'lib/../lib/a.js': 'A', '././lib/a.js': 'A', 'skill:other': 'N', 'tdd': 'A', '/Users/x/nope.js': 'A' };
  assert.deepEqual(resolveScoreKeys(batch, CANDIDATES, PLACES).scores, batch);
  assert.deepEqual(resolveScoreKeys({ '~/notes/todo.md': 'N' }, CANDIDATES, { cwd: PLACES.cwd }).scores, { '~/notes/todo.md': 'N' });
  assert.deepEqual(resolveScoreKeys({ 'lib/a.js': 'N' }, CANDIDATES, {}).scores, { 'lib/a.js': 'N' }, 'with no working directory a relative key has nothing to join');
  assert.deepEqual(resolveScoreKeys({ 'skill:x': 'A' }, ['/Users/x/repo/skill:x'], PLACES).scores, { 'skill:x': 'A' }, 'a skill key is never joined');
});

test('two submitted keys that reach one candidate both go through as submitted, so the batch cannot pick one silently', () => {
  for (const batch of [{ 'lib/a.js': 'N', '/Users/x/repo/lib/a.js': 'A' }, { 'lib/a.js': 'N', './lib/a.js': 'A' }, { 'notes/todo.md': 'N', '~/notes/todo.md': 'A', '/Users/x/notes/todo.md': 'S' }]) {
    const resolved = resolveScoreKeys(batch, CANDIDATES, PLACES).scores;
    assert.deepEqual(resolved, batch);
  }
  assert.deepEqual(resolveScoreKeys({ 'lib/a.js': 'N', './lib/a.js': 'A', 'top.js': 'S' }, CANDIDATES, PLACES).scores,
    { 'lib/a.js': 'N', './lib/a.js': 'A', '/Users/x/repo/top.js': 'S' });
});

test('a key is given back as submitted: the lengthened one as the model wrote it, any other as it is', () => {
  const { submittedKey } = resolveScoreKeys({ 'lib/a.js': 'include', '~/notes/todo.md': 'N', '/etc/hosts': 'N', 'nope.js': 'A' }, CANDIDATES, PLACES);
  assert.equal(submittedKey('/Users/x/repo/lib/a.js'), 'lib/a.js');
  assert.equal(submittedKey('/Users/x/notes/todo.md'), '~/notes/todo.md');
  assert.equal(submittedKey('/etc/hosts'), '/etc/hosts');
  assert.equal(submittedKey('nope.js'), 'nope.js');
});

test('a batch with an own __proto__ key keeps it as an own key with its value, beside the lengthened ones', () => {
  const { scores } = resolveScoreKeys(JSON.parse('{"__proto__":"N","lib/a.js":"S"}'), CANDIDATES, PLACES);
  assert.deepEqual(Object.keys(scores), ['__proto__', '/Users/x/repo/lib/a.js']);
  assert.equal(Object.getPrototypeOf(scores), Object.prototype);
  assert.equal(Object.getOwnPropertyDescriptor(scores, '__proto__').value, 'N');
});

// A resolver over a table of real paths that records each path it is asked: a path the table lacks is unresolvable and throws, as does an Error a path maps to, and a path that maps to null has no real path.
const resolverOf = (table) => {
  const asked = [];
  const realOf = (path) => {
    asked.push(path);
    const real = path in table ? table[path] : new Error(`ENOENT: ${path}`);
    if (real instanceof Error) throw real;
    return real;
  };
  return { realOf, asked };
};

test('a key that is a symlink alias of a candidate, spelled either way, by a path from the working directory or from ~/, resolves to that candidate by real path', () => {
  const { link, real, remove } = symlinkedDirectory({ 'a.js': 'a\n', 'b.js': 'b\n' });
  try {
    const viaLink = [join(link, 'a.js'), join(link, 'b.js'), 'skill:tdd'];
    const viaReal = [join(real, 'a.js'), join(real, 'b.js'), 'skill:tdd'];
    const places = { cwd: link, home: link };
    const alias = (candidates, scores, where = {}) => resolveScoreKeys(scores, candidates, where, realPathOf);

    const forward = alias(viaLink, { [join(real, 'a.js')]: 'S', 'skill:tdd': 'A' });
    assert.deepEqual(forward.scores, { [join(link, 'a.js')]: 'S', 'skill:tdd': 'A' }, 'the real path of a file the list shows behind a symlink');
    assert.equal(forward.submittedKey(join(link, 'a.js')), join(real, 'a.js'), 'the key is given back as it was submitted');

    assert.deepEqual(alias(viaReal, { [join(link, 'a.js')]: 'R' }).scores, { [join(real, 'a.js')]: 'R' }, 'the symlink spelling of a file the list shows by its real path');
    assert.deepEqual(alias(viaReal, { 'a.js': 'S', './b.js': 'N' }, places).scores, { [join(real, 'a.js')]: 'S', [join(real, 'b.js')]: 'N' }, 'a path from a working directory that is a symlink');
    assert.deepEqual(alias(viaReal, { '~/a.js': 'S' }, places).scores, { [join(real, 'a.js')]: 'S' }, 'a path from a home directory that is a symlink');
    assert.deepEqual(alias(viaLink, { [join(real, 'missing.js')]: 'A' }).scores, { [join(real, 'missing.js')]: 'A' }, 'a path that is no file goes through as submitted');
  } finally {
    remove();
  }
});

test('without a resolver, or where it throws, a key that names no candidate through the keys alone goes through as submitted', () => {
  const candidates = ['/work/link/a.js', '/work/link/b.js'];
  const batch = { '/work/real/a.js': 'S', '/work/real/b.js': 'N' };
  assert.deepEqual(resolveScoreKeys(batch, candidates, PLACES).scores, batch, 'with no resolver the keys are read as they always were');

  const none = resolverOf({});
  assert.deepEqual(resolveScoreKeys(batch, candidates, PLACES, none.realOf).scores, batch, 'a resolver that resolves nothing');

  const table = { '/work/real/a.js': '/work/real/a.js', '/work/link/a.js': '/work/real/a.js', '/work/real/b.js': '/work/real/b.js', '/work/link/b.js': '/work/real/b.js' };
  const keyThrows = resolverOf({ ...table, '/work/real/a.js': new Error('EACCES') });
  assert.deepEqual(resolveScoreKeys(batch, candidates, PLACES, keyThrows.realOf).scores, { '/work/real/a.js': 'S', '/work/link/b.js': 'N' }, 'the key that has no real path alone goes as submitted');
  const candidateThrows = resolverOf({ ...table, '/work/link/b.js': new Error('ELOOP') });
  assert.deepEqual(resolveScoreKeys(batch, candidates, PLACES, candidateThrows.realOf).scores, { '/work/link/a.js': 'S', '/work/real/b.js': 'N' }, 'a candidate that has no real path is none to name');
});

test('where the resolver answers null, a key with no real path goes through as submitted and a candidate with none takes no part in the match', () => {
  const candidates = ['/work/link/a.js', '/work/link/b.js'];
  const keyNull = resolverOf({ '/work/real/a.js': null, '/work/link/a.js': '/work/real/a.js', '/work/link/b.js': '/work/real/b.js' });
  assert.deepEqual(resolveScoreKeys({ '/work/real/a.js': 'S' }, candidates, PLACES, keyNull.realOf).scores, { '/work/real/a.js': 'S' });
  assert.deepEqual(keyNull.asked, ['/work/real/a.js'], 'a key with no real path asks no candidate');

  const candidateNull = resolverOf({ '/work/also/a.js': '/work/link/a.js', '/work/link/a.js': null, '/work/real/b.js': '/work/real/b.js', '/work/link/b.js': '/work/real/b.js' });
  assert.deepEqual(resolveScoreKeys({ '/work/also/a.js': 'S', '/work/real/b.js': 'N' }, candidates, PLACES, candidateNull.realOf).scores, { '/work/also/a.js': 'S', '/work/link/b.js': 'N' }, 'a candidate with no real path is not the one its own path names');
});

test('two submitted keys that reach one candidate, the real path among them, both go through as submitted', () => {
  const candidates = ['/work/link/a.js', '/work/link/b.js'];
  const { realOf } = resolverOf({ '/work/real/a.js': '/work/real/a.js', '/work/also/a.js': '/work/real/a.js', '/work/link/a.js': '/work/real/a.js', '/work/link/b.js': '/work/real/b.js' });
  for (const batch of [
    { '/work/real/a.js': 'N', '/work/link/a.js': 'A' },
    { '/work/real/a.js': 'N', '/work/also/a.js': 'A' },
    { '/work/real/a.js': 'N', 'a.js': 'A' },
  ]) assert.deepEqual(resolveScoreKeys(batch, candidates, { cwd: '/work/link' }, realOf).scores, batch, JSON.stringify(batch));
  assert.deepEqual(resolveScoreKeys({ '/work/real/a.js': 'N', '/work/link/a.js': 'A', '/work/link/b.js': 'S' }, candidates, PLACES, realOf).submittedKey('/work/link/a.js'), '/work/link/a.js');
});

test('a real path that more than one candidate has names none of them', () => {
  const { realOf } = resolverOf({ '/work/real/a.js': '/work/real/a.js', '/work/link/a.js': '/work/real/a.js', '/work/also/a.js': '/work/real/a.js' });
  const batch = { '/work/real/a.js': 'S' };
  assert.deepEqual(resolveScoreKeys(batch, ['/work/link/a.js', '/work/also/a.js'], PLACES, realOf).scores, batch);
});

test('a real path is asked only where a key misses the candidates and the places, of each file candidate once and never of a skill', () => {
  const candidates = ['/Users/x/repo/lib/a.js', '/Users/x/notes/todo.md', 'skill:tdd'];
  const settled = resolverOf({});
  resolveScoreKeys({ '/Users/x/repo/lib/a.js': 'N', 'lib/a.js': 'N', '~/notes/todo.md': 'S', 'skill:tdd': 'A', 'skill:gone': 'A' }, candidates, PLACES, settled.realOf);
  assert.deepEqual(settled.asked, [], 'a key a candidate or a place settles asks nothing, and a skill key is never asked');

  const unresolved = resolverOf({});
  const batch = { '/p/alias.js': 'N', 'nope.js': 'A', 'skill:gone': 'A' };
  assert.deepEqual(resolveScoreKeys(batch, candidates, PLACES, unresolved.realOf).scores, batch);
  assert.deepEqual([...unresolved.asked].sort(), ['/Users/x/repo/nope.js', '/p/alias.js'],
    'a key with no real path is asked once, an absolute path as it is and a relative one joined to the working directory, and no candidate is asked for it; no skill is asked');

  const resolved = resolverOf({ '/p/alias.js': '/p/real.js', '/Users/x/repo/nope.js': '/p/real.js' });
  assert.deepEqual(resolveScoreKeys(batch, candidates, PLACES, resolved.realOf).scores, batch, 'no candidate has that real path');
  assert.deepEqual([...resolved.asked].sort(), ['/Users/x/notes/todo.md', '/Users/x/repo/lib/a.js', '/Users/x/repo/nope.js', '/p/alias.js'],
    'each file candidate is asked once however many keys have a real path, and no skill is');
});

test('where the host reads a drive path as relative, it is joined to the working directory before its real path is asked', { skip: process.platform === 'win32' }, () => {
  const { realOf, asked } = resolverOf({});
  resolveScoreKeys({ 'C:/p/alias.js': 'S' }, [], PLACES, realOf);
  assert.deepEqual(asked, ['/Users/x/repo/C:/p/alias.js']);
});

test('a path that is relative for the host is never asked for its real path, a key joined to a relative working directory and a candidate included', () => {
  const { realOf, asked } = resolverOf({ '/p/alias.js': '/p/real.js' });
  const candidates = ['relative/lib/a.js', '/Users/x/repo/lib/a.js'];
  const batch = { '/p/alias.js': 'S', 'nope.js': 'A' };
  assert.deepEqual(resolveScoreKeys(batch, candidates, { cwd: 'relative/repo' }, realOf).scores, batch);
  assert.deepEqual([...asked].sort(), ['/Users/x/repo/lib/a.js', '/p/alias.js'], 'the candidates are walked, for the key `/p/alias.js` has a real path');
});

test('a key whose .. follows a symlink is read by the real path the system gives it: it leads to the file beside the link target, never to the one beside the link', { skip: process.platform === 'win32' }, () => {
  const { real, remove } = symlinkedDirectory({ 'inner/a.js': 'a\n', 'x.js': 'beside the target\n' });
  try {
    // Behind `deep`, the system reads the `..` as `real`, where a fold of the text would read it as the directory `deep` is in.
    const deep = join(dirname(real), 'deep');
    symlinkSync(join(real, 'inner'), deep, 'dir');
    writeFileSync(join(dirname(real), 'x.js'), 'beside the link\n');
    const key = `${deep}/../x.js`;
    const besideTarget = join(real, 'x.js');
    const besideLink = join(dirname(real), 'x.js');
    assert.deepEqual(resolveScoreKeys({ [key]: 'S' }, [besideLink, besideTarget], {}, realPathOf).scores, { [besideTarget]: 'S' });
    assert.deepEqual(resolveScoreKeys({ [key]: 'S' }, [besideLink], {}, realPathOf).scores, { [key]: 'S' }, 'the file beside the link is no candidate the key leads to');
  } finally {
    remove();
  }
});
