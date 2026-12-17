// test/topic-directory.test.js — the layout of the topic directory: the fragments a page is ranked by, the page the selector
// picks among the cuts it is given, and the tree a page opens into. The selector is judged by an exhaustive search of
// the legal pages of a small page, priced and keyed from the printed lines alone; the tree is judged page by page by the same
// search. The grouping is a stub throughout (the real one is run once, for the shape of what it hands over).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_CTP, TOPIC_PAGE_TOKENS, TOPIC_ROOT_TOKENS } from '../lib/constants.js';
import { OTHERS_FOLDER, folderLine, topicLine } from '../lib/history-render.js';
import { groupTopics } from '../lib/topic-grouping.js';
import { estimateTextTokens, lineWeight } from '../lib/turn-history-budget.js';
import { folderPage, fragmentsOf, pageCost, relevanceOf, rootPage, selectPage } from '../lib/topic-directory.js';

const topic = (position, title) => ({ position, title });
const group = (name, members, q = members.map(() => [1, 1])) => ({ name, members, q });
const tokensOf = lines => estimateTextTokens(lines.join('\n'), DEFAULT_CTP);

// ── The oracle ───────────────────────────────────────────────────────────────────

// The printed text of a row as the contract words it, written here and not by the producer's writers: a title with its white space
// as one space, and a folder's handle, the names from the root each followed by `/`. A name holds no `/`.
const OTHERS = '(others)';
const titleOf = title => title.split(/\s+/).filter(Boolean).join(' ');
const handleOf = names => `${names.join('/')}/`;

const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const bytes = (a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b));
const nameOrder = (a, b) => Buffer.byteLength(a) - Buffer.byteLength(b) || bytes(a, b);
const plus = ([a, b], [c, d]) => [a * d + c * b, b * d];
const compareFractions = ([a, b], [c, d]) => cmp(a * d, c * b);
const firstDifference = (a, b, by) => {
  for (let i = 0; i < Math.min(a.length, b.length); i++) { const sign = by(a[i], b[i]); if (sign) return sign; }
  return cmp(a.length, b.length);
};
const compareCodes = (a, b) => a[0] - b[0] || (a[0] === 1 ? nameOrder(a[1], b[1]) : 0);
// Positive when `x` is the better page: more primary, then more of the task's fragments, then the newer direct topics, then the
// smaller code (D, then a folder by its name, then the rest folder) read from the oldest topic on.
const better = (x, y) => compareFractions(x.primary, y.primary) || compareFractions(x.secondary, y.secondary)
  || firstDifference(x.newest, y.newest, cmp) || -firstDifference(x.code, y.code, compareCodes);

/**
 * The best page of a small page of topics by trying every label of every topic — direct, in the folder of its group, in the rest
 * folder — over every cut. Every row is written whole here and the page is priced from those lines alone. The words of the task
 * and of the titles are the white-space separated words with a letter or an underscore in them, which is all the fragments of
 * the pages this is given.
 * @returns {{ rows: { line: string, members: number[] }[], tokens: number, fits: boolean }}
 */
function brute({ topics, cuts, capacity, path = [], nextTask = '' }) {
  const ts = [...topics].sort((a, b) => a.position - b.position);
  const wanted = new Set(nextTask.split(/\s+/).filter(word => /[A-Za-z_]/.test(word)));
  const relevance = ({ title }) => (wanted.size ? [BigInt([...new Set(title.split(/\s+/))].filter(word => wanted.has(word)).length), BigInt(wanted.size)] : [0n, 1n]);
  let fit = null, rescue = null;
  for (const cut of cuts.length ? cuts : [[]]) {
    const groups = cut.filter(({ members }) => members.length >= 2);
    const owner = ts.map(({ position }) => groups.findIndex(({ members }) => members.includes(position)));
    const labels = [];
    const plan = () => {
      if (ts.length && labels.every(label => label === 'O')) return null;
      const folded = new Set();
      for (const [j, { name, members }] of groups.entries()) {
        const marked = owner.filter((k, i) => k === j && labels[i] === 'S').length;
        if (!marked) continue;
        if (marked !== members.length || marked === ts.length || folded.has(name)) return null;
        folded.add(name);
      }
      const rows = [], placed = new Set(), rest = [], newest = [], code = [];
      let primary = [0n, 1n], secondary = [0n, 1n];
      ts.forEach((t, i) => {
        if (labels[i] === 'D') {
          rows.push({ line: titleOf(t.title), members: [t.position] });
          primary = plus(primary, [1n, 1n]);
          secondary = plus(secondary, relevance(t));
          newest.push(t.position);
          code.push([0]);
        } else if (labels[i] === 'S') {
          const { name, members, q } = groups[owner[i]];
          primary = plus(primary, [BigInt(q[members.indexOf(t.position)][0]), BigInt(q[members.indexOf(t.position)][1])]);
          code.push([1, name]);
          if (!placed.has(name)) { placed.add(name); rows.push({ line: handleOf([...path, name]), members: [...members].sort((a, b) => a - b) }); }
        } else { rest.push(t.position); code.push([2]); }
      });
      if (rest.length) rows.push({ line: handleOf([...path, OTHERS]), members: rest });
      return { rows, tokens: tokensOf(rows.map(({ line }) => line)), primary, secondary, newest: newest.sort((a, b) => b - a), code };
    };
    const visit = i => {
      if (i < ts.length) {
        for (const label of owner[i] >= 0 ? 'DSO' : 'DO') { labels[i] = label; visit(i + 1); }
        return;
      }
      const found = plan();
      if (!found) return;
      if (found.tokens <= capacity && (!fit || better(found, fit) > 0)) fit = found;
      if (!rescue || found.tokens < rescue.tokens || (found.tokens === rescue.tokens && better(found, rescue) > 0)) rescue = found;
    };
    visit(0);
  }
  const chosen = fit ?? rescue;
  return { rows: chosen.rows, tokens: chosen.tokens, fits: Boolean(fit) };
}

const normalized = rows => rows.map(row => ({ line: row.line, members: row.kind === 'topic' ? [row.position] : row.members }));
const solve = (page, extra = {}) => selectPage({ topics: page.topics, group: () => page.cuts, capacity: page.capacity, path: page.path ?? [], nextTask: page.nextTask ?? '', ...extra });
const expectPage = (page, message) => {
  const expected = brute(page);
  assert.deepEqual(normalized(solve(page)), expected.rows, message);
  return expected;
};

// ── Random pages ─────────────────────────────────────────────────────────────────

const prng = seed => n => ((seed = Math.imul(seed, 1664525) + 1013904223 >>> 0) >>> 8) % n;
const VOCABULARY = ['alpha', 'beta', 'gamma', 'delta', 'eps_1', 'v2.3'];
const NAMES = ['甲', 'others', 'abc', '甲', 'é', 'zz', '乙乙'];
const PATHS = [[], [OTHERS], ['战役二'], ['甲', '甲']];

function randomPage(rand) {
  const n = rand(8);
  let position = rand(3);
  const topics = Array.from({ length: n }, (_, i) => {
    const words = Array.from({ length: rand(4) }, () => VOCABULARY[rand(VOCABULARY.length)]);
    if (rand(3)) words.push('界'.repeat(rand(7)));
    position += 1 + rand(4);
    return topic(position, [...words.filter(Boolean), `#${i}`].join(' '));
  });
  const cuts = Array.from({ length: 1 + rand(4) }, () => {
    const left = shuffle(topics.map(t => t.position), rand), groups = [];
    while (left.length >= 2 && rand(4) !== 0) {
      const members = left.splice(0, 2 + rand(left.length - 1));
      const dens = members.map(() => 1 + rand(23));
      groups.push(group(NAMES[rand(NAMES.length)], members, dens.map(den => [rand(den + 1), den])));
    }
    return groups;
  });
  const all = tokensOf(topics.map(t => titleOf(t.title)));
  return {
    topics, cuts, capacity: rand(all + 4), path: PATHS[rand(PATHS.length)],
    nextTask: rand(4) ? Array.from({ length: rand(4) }, () => VOCABULARY[rand(VOCABULARY.length)]).join(' ') : '',
  };
}

function shuffle(items, rand) {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) { const j = rand(i + 1); [out[i], out[j]] = [out[j], out[i]]; }
  return out;
}

function shuffled(page, rand) {
  return {
    ...page,
    topics: shuffle(page.topics, rand),
    cuts: shuffle(page.cuts, rand).map(cut => shuffle(cut, rand).map(({ name, members, q }) => {
      const order = shuffle(members.map((_, i) => i), rand);
      return group(name, order.map(i => members[i]), order.map(i => q[i]));
    })),
  };
}

test('the page is the exhaustive best of every labelling of every cut, whatever order the input comes in', () => {
  const rand = prng(0x150de5ca);
  const seen = { allDirect: 0, folded: 0, rest: 0, rescue: 0, noDirect: 0, atCapacity: 0, empty: 0 };
  for (let round = 0; round < 400; round++) {
    const page = randomPage(rand);
    const expected = expectPage(page, `round ${round}`);
    assert.deepEqual(normalized(solve(shuffled(page, rand))), expected.rows, `round ${round} shuffled`);
    const lines = expected.rows.map(({ line }) => line);
    seen.empty += +(page.topics.length === 0);
    seen.allDirect += +(page.topics.length > 0 && expected.rows.length === page.topics.length && lines.every((line, i) => line === titleOf(page.topics[i].title)));
    seen.folded += +expected.rows.some(({ line }) => line.endsWith('/') && !line.endsWith(`${OTHERS}/`));
    seen.rest += +lines.some(line => line.endsWith(`${OTHERS}/`));
    seen.rescue += +!expected.fits;
    seen.noDirect += +(expected.rows.length > 0 && lines.every(line => line.endsWith('/')));
    seen.atCapacity += +(expected.fits && expected.tokens === page.capacity);
  }
  for (const [kind, count] of Object.entries(seen)) assert.ok(count >= 10, `the random pages reach ${kind} only ${count} times`);
});

test('the page of a title padded with white space prints the title with its white space as one space', () => {
  const rows = solve({ topics: [topic(0, '  读  日志\n解析 ')], cuts: [[]], capacity: 100 });
  assert.deepEqual(rows, [{ kind: 'topic', position: 0, line: '读 日志 解析' }]);
});

// ── The fragments of a text ──────────────────────────────────────────────────────

const sorted = set => [...set].sort();

test('the fragments of a text are its ASCII strings with a letter or an underscore, kept in the case they are written', () => {
  assert.deepEqual(sorted(fragmentsOf('Fix parser-v2 bug in foo.bar_baz')), ['Fix', 'bug', 'foo.bar_baz', 'in', 'parser-v2']);
  assert.deepEqual(sorted(fragmentsOf('fix Fix FIX')), ['FIX', 'Fix', 'fix']);
  assert.deepEqual(sorted(fragmentsOf('__init__ _ v1.2 12-ab')), ['12-ab', '_', '__init__', 'v1.2']);
});

test('a string of digits only is no fragment, with the dots and hyphens that join them', () => {
  assert.equal(fragmentsOf('2026 3.14 1-2 007').size, 0);
  assert.deepEqual(sorted(fragmentsOf('2026 abc')), ['abc']);
});

test('a dot or a hyphen joins two runs and a doubled or a trailing one ends the string', () => {
  assert.deepEqual(sorted(fragmentsOf('a.b-c')), ['a.b-c']);
  assert.deepEqual(sorted(fragmentsOf('a--b')), ['a', 'b']);
  assert.deepEqual(sorted(fragmentsOf('foo. -bar-')), ['bar', 'foo']);
  assert.deepEqual(sorted(fragmentsOf('foo/bar foo:bar')), ['bar', 'foo']);
});

test('the fragments of consecutive Han characters are each adjacent pair of them', () => {
  assert.deepEqual(sorted(fragmentsOf('目录选页')), ['录选', '目录', '选页']);
  assert.deepEqual(sorted(fragmentsOf('日志日志')), ['志日', '日志']);
});

test('a single Han character, and a Han character that punctuation, white space or another script parts from the next, pair with nothing', () => {
  assert.equal(fragmentsOf('读').size, 0);
  assert.deepEqual(sorted(fragmentsOf('读，日志')), ['日志']);
  assert.deepEqual(sorted(fragmentsOf('读 日志')), ['日志']);
  assert.deepEqual(sorted(fragmentsOf('あい')), []);
  assert.deepEqual(sorted(fragmentsOf('读あ日志')), ['日志']);
});

test('a Han character outside the basic plane is one character in a pair', () => {
  assert.deepEqual(sorted(fragmentsOf('\u{20000}\u{20001}\u{20002}')), ['\u{20000}\u{20001}', '\u{20001}\u{20002}']);
});

test('a text of Han and ASCII gives both kinds of fragment, the pairs not crossing into the ASCII', () => {
  assert.deepEqual(sorted(fragmentsOf('Lingo分组器')), ['Lingo', '分组', '组器']);
});

test('a text with no fragment gives the empty set', () => {
  assert.equal(fragmentsOf('').size, 0);
  assert.equal(fragmentsOf('  。，- 12 3.4 读').size, 0);
});

test('R is the share of the fragments of the task that a title holds, with no substring matching', () => {
  const wanted = fragmentsOf('fix parser bug');
  assert.deepEqual(relevanceOf(wanted, 'parser bug notes'), [2, 3]);
  assert.deepEqual(relevanceOf(wanted, 'parse'), [0, 3]);
  assert.deepEqual(relevanceOf(wanted, 'fix fix fix'), [1, 3]);
  assert.deepEqual(relevanceOf(wanted, 'Fix Parser'), [0, 3]);
  assert.deepEqual(relevanceOf(fragmentsOf('读日志'), '日志分析'), [1, 2]);
  assert.deepEqual(relevanceOf(fragmentsOf('读日志'), '日志读日志'), [2, 2]);
});

test('the share is zero when the task has no fragment, and the denominator is then one', () => {
  assert.deepEqual(relevanceOf(fragmentsOf('2026 。'), 'anything 2026'), [0, 1]);
  assert.deepEqual(relevanceOf(fragmentsOf(''), ''), [0, 1]);
});

// ── The cost of a page ───────────────────────────────────────────────────────────

test('the cost of a page is the estimate of the whole text of its lines, whatever the lines are', () => {
  const alphabet = ['a', 'b', ' ', '/', '日', '志', '战', '(', ')', '😀', 'あ', '한'];
  const rand = prng(11);
  for (let round = 0; round < 300; round++) {
    const lines = Array.from({ length: rand(7) }, () => Array.from({ length: rand(14) }, () => alphabet[rand(alphabet.length)]).join(''));
    assert.equal(pageCost(lines), estimateTextTokens(lines.join('\n'), DEFAULT_CTP), JSON.stringify(lines));
  }
});

test('a page of no line costs nothing, and a line is priced as the writer of line weights prices it', () => {
  assert.equal(pageCost([]), 0);
  assert.equal(pageCost(['a'.repeat(5)]), Math.floor(lineWeight('a'.repeat(5)) / DEFAULT_CTP.ascii));
});

// ── The page: directed pages ─────────────────────────────────────────────────────

const long = n => Array.from({ length: n }, (_, i) => topic(i, `${'题'.repeat(12)}${i}`));

// A title whose line weighs `weight`: one unit an ASCII character and one for the newline, so that a token is three units. Four of
// weight 20 stand whole at 26 tokens; the folders `甲/`, `乙乙/` and `(others)/` weigh 5, 8 and 10 on the root page.
const sized = (weight, tag) => `${tag}${'x'.repeat(weight - 1 - tag.length)}`;
const four = ['a', 'b', 'c', 'd'].map((tag, i) => topic(i, sized(20, tag)));
const lineOf = t => topicLine(t.title);
const linesOf = rows => rows.map(({ line }) => line);
const REST_LINE = `${OTHERS_FOLDER}/`;

test('a page of no topic and a page of one topic stand as they are, whatever the capacity', () => {
  assert.deepEqual(solve({ topics: [], cuts: [[]], capacity: 0 }), []);
  assert.deepEqual(solve({ topics: [], cuts: [[]], capacity: -1 }), []);
  assert.deepEqual(linesOf(solve({ topics: long(1), cuts: [[]], capacity: 0 })), [topicLine(long(1)[0].title)]);
  assert.deepEqual(linesOf(solve({ topics: long(1), cuts: [[]], capacity: 100 })), [topicLine(long(1)[0].title)]);
});

test('a title that costs no token stands whole at no capacity', () => {
  assert.deepEqual(linesOf(solve({ topics: [topic(4, '')], cuts: [[]], capacity: 0 })), ['']);
});

test('two topics over the capacity stand as the newer one and the rest folder when nothing tells them apart', () => {
  const page = { topics: four.slice(0, 2), cuts: [[]], capacity: 10 };
  assert.deepEqual(linesOf(solve(page)), [lineOf(four[1]), REST_LINE]);
  assert.deepEqual(solve(page)[1].members, [0]);
  expectPage(page, 'two over the capacity');
});

test('the rest folder never takes the whole page, and a group of the whole page or of one topic is no folder', () => {
  const whole = { topics: four.slice(0, 2), cuts: [[group('甲', [0, 1])]], capacity: 1 };
  assert.deepEqual(linesOf(solve(whole)), [lineOf(four[1]), REST_LINE]);
  expectPage(whole, 'a group of the whole page');
  const single = { topics: four.slice(0, 2), cuts: [[group('甲', [0])]], capacity: 8 };
  assert.deepEqual(linesOf(solve(single)), [lineOf(four[1]), REST_LINE]);
  expectPage(single, 'a group of one topic');
});

test('a cut whose folds hold more of the members it names wins, over rationals no float tells apart', () => {
  const page = { topics: four, cuts: [[group('甲', [0, 1], [[1, 2], [1, 2]])], [group('乙乙', [0, 1], [[3, 4], [3, 4]])]], capacity: 16 };
  assert.deepEqual(linesOf(solve(page)), ['乙乙/', lineOf(four[2]), lineOf(four[3])]);
  expectPage(page, 'q of 3/4 against 1/2');
  const near = 10n ** 60n;
  const close = { topics: four, cuts: [[group('甲', [0, 1], [[near, 3n * near + 1n], [near, 3n * near + 1n]])], [group('乙乙', [0, 1], [[1n, 3n], [1n, 3n]])]], capacity: 16 };
  assert.deepEqual(linesOf(solve(close)), ['乙乙/', lineOf(four[2]), lineOf(four[3])]);
  expectPage(close, 'q a hair under a third against a third');
});

test('a member of q zero adds nothing to a fold and one of q one adds as much as standing alone', () => {
  const cuts = [[group('甲', [0, 1], [[0, 1], [0, 1]]), group('乙乙', [2, 3], [[1, 1], [1, 1]])]];
  const roomy = { topics: four, cuts, capacity: 16 };
  assert.deepEqual(linesOf(solve(roomy)), [lineOf(four[0]), lineOf(four[1]), '乙乙/']);
  expectPage(roomy, 'the fold of q one');
  const tight = { topics: four, cuts, capacity: 15 };
  assert.deepEqual(linesOf(solve(tight)), [lineOf(four[1]), '乙乙/', REST_LINE], 'one token less than the winner takes: the fold of q one stays and one direct topic goes');
  expectPage(tight, 'one token less');
  const folds = { topics: four, cuts, capacity: 4 };
  assert.deepEqual(linesOf(solve(folds)), ['甲/', '乙乙/']);
  assert.ok(solve(folds).every(row => row.kind === 'folder'), 'a page with no direct topic');
  expectPage(folds, 'two folds and nothing direct');
});

test('the primary key comes before the fragments of the task, and these before how new the direct topics are', () => {
  const topics = [topic(0, `alpha ${sized(14, 'x')}`), four[1], four[2]];
  const fold = { topics, cuts: [[group('甲', [0, 1])]], capacity: 10, nextTask: 'alpha' };
  assert.deepEqual(linesOf(solve(fold)), ['甲/', lineOf(four[2])]);
  expectPage(fold, 'primary against R');
  const pair = { topics: [topic(0, `alpha ${sized(13, 'x')}`), four[1]], cuts: [[]], capacity: 10 };
  assert.deepEqual(linesOf(solve({ ...pair, nextTask: 'alpha' })), [topicLine(pair.topics[0].title), REST_LINE]);
  assert.deepEqual(linesOf(solve({ ...pair, nextTask: '' })), [topicLine(pair.topics[1].title), REST_LINE]);
  expectPage({ ...pair, nextTask: 'alpha' }, 'R against newer');
});

// The oracle cuts the task and the titles at white space and keeps the words with a letter in them, so it cannot judge a page ranked by
// Han fragments: this one is judged by hand. The two titles weigh the same, so each stands beside the rest folder, and both do not.
test('the Han fragments of the task rank the direct titles: the older of two that cost alike stands when only it shares a pair of Han characters with the task', () => {
  const older = topic(0, '日志解析'), newer = topic(1, sized(lineWeight(older.title), 'b'));
  assert.equal(lineWeight(older.title), lineWeight(newer.title));
  const page = { topics: [older, newer], cuts: [[]], capacity: 7 };
  assert.equal(tokensOf([lineOf(older), lineOf(newer)]), 8, 'both direct is one token over');
  assert.deepEqual(solve({ ...page, nextTask: '日志' }), [
    { kind: 'topic', position: 0, line: '日志解析' },
    { kind: 'folder', name: OTHERS_FOLDER, line: REST_LINE, members: [1] },
  ]);
  assert.deepEqual(solve({ ...page, nextTask: '' }), [
    { kind: 'topic', position: 1, line: lineOf(newer) },
    { kind: 'folder', name: OTHERS_FOLDER, line: REST_LINE, members: [0] },
  ], 'with no task the newer one stands');
  assert.deepEqual(linesOf(solve({ ...page, nextTask: '目录' })), [lineOf(newer), REST_LINE], 'a task that shares no pair leaves the newer one');
});

test('a folder comes before the rest folder when nothing else tells them apart', () => {
  const page = { topics: four, cuts: [[group('甲', [0, 1], [[0, 1], [0, 1]])]], capacity: 16 };
  assert.deepEqual(linesOf(solve(page)), ['甲/', lineOf(four[2]), lineOf(four[3])]);
  expectPage(page, 'S before O');
});

test('the code is read from the oldest topic on', () => {
  const page = { topics: four, cuts: [[group('甲', [0, 1], [[0, 1], [0, 1]])], [group('乙乙', [1, 2], [[0, 1], [0, 1]])]], capacity: 12 };
  assert.deepEqual(linesOf(solve(page)), ['甲/', lineOf(four[3]), REST_LINE]);
  expectPage(page, 'oldest first');
});

test('of two names for one folder the shorter in UTF-8 bytes wins, then the smaller in bytes', () => {
  for (const [first, second, winner] of [['z', 'ab', 'z'], ['ac', 'ab', 'ab'], ['乙', 'zz', 'zz']]) {
    const page = { topics: four, cuts: [[group(first, [0, 1])], [group(second, [0, 1])]], capacity: 15 };
    assert.deepEqual(linesOf(solve(page)), [`${winner}/`, lineOf(four[2]), lineOf(four[3])], `${first} against ${second}`);
    expectPage(page, `${first} against ${second}`);
  }
});

test('a folder and a direct topic may bear one name, and so may a semantic folder and the rest folder when the one is the bare word', () => {
  const same = { topics: [topic(0, '甲'), ...four.slice(1)], cuts: [[group('甲', [1, 2])]], capacity: 9 };
  assert.deepEqual(linesOf(solve(same)), ['甲', '甲/', lineOf(four[3])]);
  expectPage(same, 'a title and a folder of one name');
  const bare = { topics: [...four, topic(4, sized(20, 'e'))], cuts: [[group('others', [0, 1])]], capacity: 12 };
  assert.deepEqual(linesOf(solve(bare)), ['others/', lineOf(bare.topics[4]), REST_LINE]);
  expectPage(bare, 'others and (others)');
});

test('two groups of one name in a cut are never both folded, and groups of one name in two cuts are two choices', () => {
  const both = { topics: four, cuts: [[group('甲', [0, 1]), group('甲', [2, 3])]], capacity: 4 };
  assert.deepEqual(linesOf(solve(both)), ['甲/', REST_LINE]);
  assert.deepEqual(solve(both).map(row => row.members), [[0, 1], [2, 3]]);
  expectPage(both, 'same name in one cut');
  const apart = { topics: four, cuts: [[group('甲', [0, 1])], [group('甲', [2, 3])]], capacity: 15 };
  assert.deepEqual(linesOf(solve(apart)), ['甲/', lineOf(four[2]), lineOf(four[3])]);
  expectPage(apart, 'same name across cuts');
});

test('groups of one name are never both folded, whatever groups of other names lie between them', () => {
  const topics = ['a', 'b', 'c', 'd', 'e', 'f'].map((tag, i) => topic(i, sized(20, tag)));
  const page = { topics, cuts: [[group('甲', [0, 1]), group('乙乙', [2, 3]), group('甲', [4, 5])]], capacity: 6 };
  const rows = solve(page);
  assert.deepEqual(linesOf(rows), ['甲/', REST_LINE]);
  assert.deepEqual(rows.map(row => row.members), [[0, 1], [2, 3, 4, 5]]);
  expectPage(page, 'same name apart');
});

test('the members of a folder are storage positions, which need not be next to each other', () => {
  const topics = four.map((t, i) => topic([3, 10, 11, 50][i], t.title));
  const page = { topics, cuts: [[group('甲', [10, 50])]], capacity: 15 };
  const rows = solve(page);
  assert.deepEqual(linesOf(rows), [lineOf(four[0]), '甲/', lineOf(four[2])]);
  assert.deepEqual(rows.map(row => (row.kind === 'topic' ? [row.position] : row.members)), [[3], [10, 50], [11]]);
  expectPage(page, 'positions apart');
});

test('a page that no layout fits is laid out in the fewest tokens, and of pages of as many the better by the keys even where it weighs more', () => {
  const page = { topics: [topic(0, sized(20, 'a')), topic(1, sized(21, 'b'))], cuts: [[]], capacity: 0 };
  const rows = solve(page);
  assert.deepEqual(rows, [
    { kind: 'topic', position: 1, line: lineOf(page.topics[1]) },
    { kind: 'folder', name: OTHERS_FOLDER, line: REST_LINE, members: [0] },
  ], 'the rows of a rescue page are the rows of any other, with nothing to say it was one');
  const rival = [lineOf(page.topics[0]), REST_LINE];
  assert.equal(tokensOf(linesOf(rows)), tokensOf(rival), 'the same estimate');
  assert.ok(rows.reduce((weight, { line }) => weight + lineWeight(line), 0) > rival.reduce((weight, line) => weight + lineWeight(line), 0), 'a heavier page');
  expectPage(page, 'rescue ties on tokens');
  const cheaper = { topics: [topic(0, sized(20, 'a')), topic(1, sized(20, 'b')), topic(2, sized(20, 'c'))], cuts: [[]], capacity: 0 };
  assert.deepEqual(solve(cheaper), [
    { kind: 'topic', position: 2, line: lineOf(cheaper.topics[2]) },
    { kind: 'folder', name: OTHERS_FOLDER, line: REST_LINE, members: [0, 1] },
  ]);
  expectPage(cheaper, 'rescue is the cheapest');
});

test('a folder line is priced by its whole handle, so a page of a deep folder may no longer fit where a shallow one does', () => {
  const folds = { topics: four, cuts: [[group('甲', [0, 1]), group('乙乙', [2, 3])]], capacity: 4 };
  const shallow = solve(folds);
  assert.deepEqual(linesOf(shallow), ['甲/', '乙乙/']);
  assert.ok(tokensOf(linesOf(shallow)) <= 4);
  const deep = solve({ ...folds, path: ['战役二'] });
  assert.deepEqual(deep, [
    { kind: 'folder', name: '甲', line: '战役二/甲/', members: [0, 1] },
    { kind: 'folder', name: '乙乙', line: '战役二/乙乙/', members: [2, 3] },
  ]);
  assert.ok(tokensOf(linesOf(deep)) > 4, 'it no longer fits');
  expectPage({ ...folds, path: ['战役二'] }, 'deep and over');
});

// ── The tree: stubs of the grouping ──────────────────────────────────────────────

// Every page of the stub gives one cut, a group of its first topics named alike on every page, so that a folder opens into a page
// holding a folder of the same name.
const FIXED_NAME = '甲';
const nestedGroup = page => {
  const members = page.slice(0, page.length - 2 === 1 ? 2 : 3).map(t => t.position);
  return [page.length < 3 ? [] : [group(FIXED_NAME, members)]];
};

const directoryOf = (n, extra = {}) => ({ topics: long(n), nextTask: '', group: nestedGroup, rootTokens: 12, pageTokens: 12, ...extra });

function walkTree(directory) {
  const pages = [{ handle: null, rows: rootPage(directory) }];
  for (const { rows } of pages) {
    for (const row of rows) if (row.kind === 'folder') pages.push({ handle: row.line, rows: folderPage(directory, row.line) });
  }
  return pages;
}

function bruteTree(directory) {
  const pages = new Map();
  const visit = (topics, path, capacity) => {
    const { rows } = brute({ topics, cuts: directory.group(topics), capacity, path, nextTask: directory.nextTask });
    const handle = path.length ? handleOf(path) : '';
    pages.set(handle || null, rows);
    for (const row of rows) {
      if (row.line.endsWith('/')) visit(topics.filter(t => row.members.includes(t.position)), [...path, row.line.slice(handle.length, -1)], directory.pageTokens);
    }
  };
  visit(directory.topics, [], directory.rootTokens);
  return pages;
}

test('every page of the tree is the best page of its topics at its depth, under the capacity of the root or of the others', () => {
  for (const [rootTokens, pageTokens] of [[12, 12], [40, 6], [6, 40], [0, 0], [30, 14]]) {
    const directory = directoryOf(7, { rootTokens, pageTokens });
    const expected = bruteTree(directory);
    const tree = walkTree(directory);
    assert.equal(tree.length, expected.size, `${rootTokens}/${pageTokens}`);
    for (const { handle, rows } of tree) assert.deepEqual(normalized(rows), expected.get(handle), `${rootTokens}/${pageTokens} ${handle}`);
  }
});

test('a folder whose page holds a folder of its own name is reached by the handle that repeats it', () => {
  const directory = directoryOf(7, { rootTokens: 12, pageTokens: 12 });
  const handles = walkTree(directory).map(({ handle }) => handle);
  assert.ok(handles.includes(`${FIXED_NAME}/${FIXED_NAME}/`), handles.join(' | '));
});

test('every topic stands direct on exactly one page of the whole tree', () => {
  for (const n of [0, 1, 2, 5, 7]) {
    for (const [rootTokens, pageTokens] of [[12, 12], [40, 6], [0, 0]]) {
      const tree = walkTree(directoryOf(n, { rootTokens, pageTokens }));
      const direct = tree.flatMap(({ rows }) => rows.filter(row => row.kind === 'topic').map(row => row.position)).sort((a, b) => a - b);
      assert.deepEqual(direct, Array.from({ length: n }, (_, i) => i), `${n} topics at ${rootTokens}/${pageTokens}`);
    }
  }
});

test('the members of a folder are exactly the topics of the page it opens', () => {
  const directory = directoryOf(7, { rootTokens: 12, pageTokens: 12 });
  const tree = walkTree(directory);
  assert.ok(tree.length > 1, 'the root page has folders to open');
  for (const { rows } of tree) {
    for (const row of rows.filter(r => r.kind === 'folder')) {
      const child = tree.find(({ handle }) => handle === row.line).rows;
      const inChild = child.flatMap(r => (r.kind === 'topic' ? [r.position] : r.members)).sort((a, b) => a - b);
      assert.deepEqual(inChild, row.members);
    }
  }
});

test('a folder opens with its handle with or without the trailing slash, and an unknown handle opens nothing', () => {
  const directory = directoryOf(7);
  const [{ rows }] = walkTree(directory);
  const handle = rows.find(row => row.kind === 'folder').line;
  assert.ok(handle.endsWith('/'));
  assert.deepEqual(folderPage(directory, handle.slice(0, -1)), folderPage(directory, handle));
  for (const unknown of ['', '/', 'nope/', `${handle}nope/`, `${handle}/`, `/${handle}`]) {
    assert.equal(folderPage(directory, unknown), null, JSON.stringify(unknown));
  }
});

test('the handle of a folder is the names from the root to it, each followed by a slash, and the rest folder is a name like the others', () => {
  const directory = directoryOf(7, { rootTokens: 12, pageTokens: 12 });
  const tree = walkTree(directory);
  assert.ok(tree.length > 1, 'the root page has folders to open');
  for (const { handle, rows } of tree) {
    for (const row of rows.filter(r => r.kind === 'folder')) {
      assert.equal(row.line, `${handle ?? ''}${row.name}/`);
      assert.ok(row.name === OTHERS_FOLDER || row.name === FIXED_NAME);
    }
  }
});

test('the same input gives the same tree to the byte, however often it is asked', () => {
  const directory = directoryOf(7);
  const first = JSON.stringify(walkTree(directory));
  assert.ok(walkTree(directory).length > 1, 'the root page has folders to open');
  assert.equal(JSON.stringify(walkTree(directory)), first);
  assert.equal(JSON.stringify(walkTree({ ...directory, topics: [...directory.topics].reverse() })), first);
});

// A stable grouping that records the positions of every page it is asked about: the first half of a page of four or more is a folder.
function recordingHalves() {
  const asked = [];
  const group = page => {
    asked.push(page.map(({ position }) => position));
    return [page.length < 4 ? [] : [{ name: FIXED_NAME, members: page.slice(0, page.length / 2).map(t => t.position), q: page.slice(0, page.length / 2).map(() => [1, 1]) }]];
  };
  return { asked, group };
}
const range = (from, to) => Array.from({ length: to - from }, (_, i) => from + i);

test('every open lays the pages out again from the root along the handle, and asks the grouping about no page off that path', () => {
  const { asked, group } = recordingHalves();
  const directory = directoryOf(16, { group });
  const deep = `${FIXED_NAME}/${FIXED_NAME}/${FIXED_NAME}/`, other = `${FIXED_NAME}/${REST_LINE}`;
  const onTheWay = [range(0, 16), range(0, 8), range(0, 4), range(0, 2)];
  const deepLines = [lineOf(directory.topics[1]), `${deep}${REST_LINE}`];

  assert.deepEqual(linesOf(rootPage(directory)), [`${FIXED_NAME}/`, REST_LINE]);
  assert.deepEqual(asked.splice(0), [range(0, 16)], 'the root page is laid out alone, none of the folders under it');
  assert.deepEqual(linesOf(folderPage(directory, deep)), deepLines);
  assert.deepEqual(asked.splice(0), onTheWay, 'the root and each page on the way down, none beside them');
  assert.deepEqual(linesOf(folderPage(directory, deep)), deepLines);
  assert.deepEqual(asked.splice(0), onTheWay, 'the same handle opened again lays the same pages out again');
  assert.deepEqual(linesOf(folderPage(directory, other)), [`${other}${FIXED_NAME}/`, `${other}${REST_LINE}`]);
  assert.deepEqual(asked.splice(0), [range(0, 16), range(0, 8), range(4, 8)], 'another handle starts from the root, and takes nothing of the first');
  assert.deepEqual(linesOf(folderPage(directory, deep.slice(0, -1))), deepLines);
  assert.deepEqual(asked.splice(0), onTheWay, 'the first handle opened again, with its slash left out, is laid out from the root as before');
});

test('a page whose titles all fit is laid out whole and the grouping is not asked', () => {
  let calls = 0;
  const group = () => { calls++; return [[]]; };
  const topics = [topic(5, 'b'), topic(2, 'a'), topic(9, 'c')];
  const rows = rootPage({ topics, nextTask: '', group, rootTokens: 100, pageTokens: 100 });
  assert.deepEqual(rows.map(({ kind, position, line }) => [kind, position, line]), [['topic', 2, 'a'], ['topic', 5, 'b'], ['topic', 9, 'c']]);
  assert.equal(calls, 0);
});

// The weights of a page's lines come from the Han weight read off `DEFAULT_CTP` when the pricing loaded, and the estimate of its text reads
// `DEFAULT_CTP` as it stands; a Han character valued otherwise afterwards parts the two, which is the fault the page's check is there for.
function withHanTokens(perToken, run) {
  const was = DEFAULT_CTP.cjk;
  DEFAULT_CTP.cjk = perToken;
  try { return run(); } finally { DEFAULT_CTP.cjk = was; }
}
const hanTopics = [topic(0, '读日志'.repeat(5)), topic(1, '解析流程'.repeat(4))];

test('a page whose titles all fit is held to the estimate of its whole text, and one the pricing parts from it fails, the grouping not asked', () => {
  let asked = 0;
  const directory = { topics: hanTopics, nextTask: '', group: () => { asked++; return [[]]; }, rootTokens: 1000, pageTokens: 1000 };
  assert.deepEqual(linesOf(rootPage(directory)), hanTopics.map(lineOf), 'the page stands whole');
  withHanTokens(2, () => assert.throws(() => rootPage(directory), /priced differently/));
  assert.equal(asked, 0);
});

test('a page the grouping cut is held to the estimate of its whole text as well', () => {
  const directory = { topics: hanTopics, nextTask: '', group: () => [[]], rootTokens: 25, pageTokens: 25 };
  assert.deepEqual(linesOf(rootPage(directory)), [lineOf(hanTopics[1]), REST_LINE], 'the page is cut');
  withHanTokens(2, () => assert.throws(() => rootPage(directory), /priced differently/));
});

test('a page whose titles do not fit asks the grouping once, for its topics as they are printed, in the order of their positions', () => {
  const asked = [];
  const group = page => { asked.push(page); return [[]]; };
  const topics = [topic(9, '  c  c '), topic(2, 'a'), topic(5, 'b b b b b b b b b b')];
  rootPage({ topics, nextTask: '', group, rootTokens: 3, pageTokens: 3 });
  assert.deepEqual(asked, [[{ position: 2, title: 'a' }, { position: 5, title: 'b b b b b b b b b b' }, { position: 9, title: 'c c' }]]);
});

test('the capacity is the cost of the lines, and the page whose titles take exactly that stands whole while one token more does not', () => {
  const titleOf = weight => 'x'.repeat(weight - 1);
  for (const capacity of [3, 9, 40]) {
    const calls = [];
    const group = page => { calls.push(page.length); return [[]]; };
    const fits = [topic(0, titleOf(DEFAULT_CTP.ascii * capacity - 2)), topic(1, 'a')];
    assert.equal(pageCost(fits.map(t => topicLine(t.title))), capacity);
    rootPage({ topics: fits, nextTask: '', group, rootTokens: capacity, pageTokens: 1 });
    assert.deepEqual(calls, [], `${capacity} fits`);
    const over = [topic(0, titleOf(DEFAULT_CTP.ascii * capacity - 2 + DEFAULT_CTP.ascii)), topic(1, 'a')];
    assert.equal(pageCost(over.map(t => topicLine(t.title))), capacity + 1);
    rootPage({ topics: over, nextTask: '', group, rootTokens: capacity, pageTokens: 1 });
    assert.deepEqual(calls, [2], `${capacity} over by one`);
  }
});

// Titles of `n` topics whose lines weigh `total` together, as even as they go.
const weighing = (total, n) => Array.from({ length: n }, (_, i) => topic(i, sized(Math.floor(total / n) + (i < total % n ? 1 : 0), String.fromCharCode(97 + i))));

test('the root page is held to TOPIC_ROOT_TOKENS, and the page of a folder to TOPIC_PAGE_TOKENS, unless the caller says otherwise', () => {
  const asked = [];
  const group = page => { asked.push(page.length); return [[{ name: '甲', members: page.slice(0, -1).map(t => t.position), q: page.slice(0, -1).map(() => [1, 1]) }]]; };
  const rootCost = DEFAULT_CTP.ascii * TOPIC_ROOT_TOKENS;
  rootPage({ topics: weighing(rootCost, 3), nextTask: '', group });
  assert.deepEqual(asked, [], 'a page at exactly the capacity stands whole');
  rootPage({ topics: weighing(rootCost + DEFAULT_CTP.ascii, 3), nextTask: '', group });
  assert.deepEqual(asked, [3], 'a page one token over is grouped');

  // The root page is 'abc' and a folder of the three titles that fill the capacity of a page; the root capacity is the caller's.
  const inner = weighing(DEFAULT_CTP.ascii * TOPIC_PAGE_TOKENS, 3);
  const topics = [...inner, topic(3, 'abc')];
  asked.length = 0;
  assert.deepEqual(linesOf(folderPage({ topics, nextTask: '', group, rootTokens: 5 }, '甲/')), inner.map(lineOf));
  assert.deepEqual(asked, [4], 'the folder page at exactly the capacity stands whole');
  asked.length = 0;
  const over = [...weighing(DEFAULT_CTP.ascii * TOPIC_PAGE_TOKENS + DEFAULT_CTP.ascii, 3), topic(3, 'abc')];
  folderPage({ topics: over, nextTask: '', group, rootTokens: 5 }, '甲/');
  assert.deepEqual(asked, [4, 3], 'the folder page one token over is grouped');
});

test('a handoff with no next task lays out as one whose task has no fragment', () => {
  const directory = { topics: four, nextTask: null, group: () => [[group('甲', [0, 1])]], rootTokens: 15, pageTokens: 15 };
  assert.deepEqual(rootPage(directory), rootPage({ ...directory, nextTask: '' }));
  assert.deepEqual(rootPage(directory), rootPage({ ...directory, nextTask: undefined }));
});

test('a group that names a topic the page does not hold, or one that another group holds, is refused', () => {
  const page = { topics: four, cuts: [[group('甲', [0, 9])]], capacity: 4 };
  assert.throws(() => solve(page), /group "甲"/);
  assert.throws(() => solve({ ...page, cuts: [[group('甲', [0, 1]), group('乙乙', [1, 2])]] }), /group "乙乙"/);
});

test('the shape of what the real grouping hands over lays out: every topic once, and every folder opens', () => {
  const titles = [
    '读日志 解析 流程', '读日志 缓存 策略', '读日志 报警 规则', '读日志 合并 规则', 'Fold Tree 目录 选页', 'Fold Tree 目录 句柄',
    'Fold Tree 目录 行序', 'Fold Tree 目录 容量', '调用 工具 报错', '调用 工具 超时', '调用 工具 重试', '备份 恢复 校验',
  ];
  const directory = { topics: titles.map((title, i) => topic(3 * i + 1, title)), nextTask: 'Fold Tree 目录 选页', group: groupTopics, rootTokens: 20, pageTokens: 12 };
  const tree = walkTree(directory);
  assert.ok(tree.length > 1, 'the root page is too small to hold every title');
  const direct = tree.flatMap(({ rows }) => rows.filter(row => row.kind === 'topic').map(row => row.position)).sort((a, b) => a - b);
  assert.deepEqual(direct, directory.topics.map(t => t.position));
});
