// Structure model: the layers `structureOfTree` builds from a syntax tree and `structureOfSections` from Markdown sections, called directly on trees this file parses itself. An item is written `code(lines, ...bodies)`, `head(lines, ...bodies)` or `low(lines)`, each body the array of the next layer's items.
import test, { describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { Parser, Language } from 'web-tree-sitter';

import { structureOfSections, structureOfTree } from '../lib/structure-model.js';
import { fillStructure } from '../lib/structure-fill.js';
import { splitLines } from '../lib/line-align.js';
import { JS_ASSET, PYTHON_ASSET, TSX_ASSET, TS_ASSET, fixtureBytes } from './helpers/grammar-assets.js';

const GRAMMARS = {
  '.js': { asset: JS_ASSET, language: 'javascript' },
  '.ts': { asset: TS_ASSET, language: 'typescript' },
  '.tsx': { asset: TSX_ASSET, language: 'typescript' },
  '.py': { asset: PYTHON_ASSET, language: 'python' },
};
const parsers = {};
before(async () => {
  await Parser.init();
  for (const [ext, { asset }] of Object.entries(GRAMMARS)) {
    parsers[ext] = new Parser();
    parsers[ext].setLanguage(await Language.load(fixtureBytes(asset)));
  }
});

const code = (lines, ...bodies) => ({ lines, lowPriority: false, head: false, bodies });
const head = (lines, ...bodies) => ({ lines, lowPriority: false, head: true, bodies });
const low = lines => ({ lines, lowPriority: true, head: false, bodies: [] });
const modelOf = (text, ext) => {
  const tree = parsers[ext].parse(text);
  try { return structureOfTree(tree.rootNode, text, GRAMMARS[ext].language); }
  finally { tree.delete(); }
};
const structure = (ext, ...lines) => modelOf(lines.join('\n'), ext);

describe('bodies and layers', () => {
  test('nested containers: a class, its method, and the literal the method returns are each a layer', () => {
    assert.deepEqual(structure('.js',
      'class A {',
      '  m() {',
      '    return {',
      '      a: 1,',
      '    };',
      '  }',
      '}',
    ), [head([1, 7], [head([2, 6], [head([3, 5], [code([4])])])])]);
  });

  test('a factory function: the function inside it is a head of its layer, the other statements are code', () => {
    assert.deepEqual(structure('.js',
      'export function make() {',
      '  const x = 1;',
      '  function inner() {',
      '    return x;',
      '  }',
      '  return { inner };',
      '}',
    ), [head([1, 7], [code([2]), head([3, 5], [code([4])]), code([6])])]);
  });

  test('a test group: the callbacks passed to describe and it are bodies of their calls', () => {
    assert.deepEqual(structure('.js',
      "describe('g', () => {",
      "  it('a', () => {",
      '    expect(1);',
      '  });',
      '});',
    ), [head([1, 5], [head([2, 4], [code([3])])])]);
  });

  test('a literal with inner lines is a body node; one on a line, or with nothing between its delimiter lines, is not', () => {
    assert.deepEqual(structure('.js',
      'const one = { a: 1 };',
      'const many = [',
      '  1,',
      '  2,',
      '];',
      'const two = { a: 1,',
      '  b: 2 };',
    ), [code([1]), head([2, 5], [code([3]), code([4])]), code([6, 7])]);
  });

  test('a function whose body has no inner line is a code item, however its signature wraps', () => {
    assert.deepEqual(structure('.js',
      'function one() { return 1; }',
      'function sig(',
      '  a,',
      ') { return a; }',
      'function two() { a();',
      '  b(); }',
      'function empty() {',
      '}',
      'class E {}',
    ), [code([1]), code([2, 3, 4]), code([5, 6]), code([7, 8]), code([9])]);
  });

  test('control blocks are layers that make no head; a branch without a block is no layer', () => {
    assert.deepEqual(structure('.js',
      'function f(x) {',
      '  if (x) {',
      '    a();',
      '  } else if (y) b();',
      '  else {',
      '    c();',
      '  }',
      '  for (const i of x) d(i);',
      '}',
    ), [head([1, 9], [code([2, 4, 5, 7], [code([3])], [code([6])]), code([8])])]);
  });

  test('a switch body is a control block whose cases are its items, each without a layer of its own', () => {
    assert.deepEqual(structure('.js',
      'switch (k) {',
      '  case 1:',
      '    go();',
      '    break;',
      '  default:',
      '    stop();',
      '}',
    ), [code([1, 7], [code([2, 3, 4]), code([5, 6])])]);
  });

  test('a class static block is a control block and does not make its member a head', () => {
    assert.deepEqual(structure('.js',
      'class A {',
      '  static {',
      '    init();',
      '  }',
      '}',
    ), [head([1, 5], [code([2, 4], [code([3])])])]);
  });

  test('an expression body makes no layer, but a literal with inner lines inside it does', () => {
    assert.deepEqual(structure('.js',
      'const g = (x) =>',
      '  x + 1;',
      'const h = (x) => ({',
      '  v: x,',
      '});',
    ), [code([1, 2]), head([3, 5], [code([4])])]);
  });

  test('a line shared by two items goes to the first in source order', () => {
    assert.deepEqual(structure('.js',
      'foo(() => {',
      '  x();',
      '}); bar(() => {',
      '  y();',
      '});',
    ), [head([1, 3], [code([2])]), head([5], [code([4])])]);
  });

  test('a TypeScript import alias is an import, exported or not; a require call, an exported declaration and a declaration without a block are code', () => {
    assert.deepEqual(structure('.ts',
      'import X = NS.X;',
      'export import Y = NS.Y;',
      "import Z = require('z');",
      "const w = require('w');",
      'export const v = 1;',
      'declare const q: number;',
      'namespace N {',
      '  import A = M.A;',
      '  export import B = M.B;',
      '  const c = 1;',
      '}',
    ), [low([1]), low([2]), low([3]), code([4]), code([5]), code([6]), head([7, 11], [low([8]), low([9]), code([10])])]);
  });

  test('`declare global` holds a type body; a bare block in a function stays a control block', () => {
    assert.deepEqual(structure('.ts',
      'declare global {',
      '  interface W {}',
      '}',
      'function g() {',
      '  {',
      '    inner();',
      '  }',
      '}',
    ), [head([1, 3], [code([2])]), head([4, 8], [code([5, 7], [code([6])])])]);
  });

  test('TypeScript type bodies: interface, enum, namespace and object type', () => {
    assert.deepEqual(structure('.ts',
      'interface I {',
      '  a: string;',
      '}',
      'enum E {',
      '  A,',
      '}',
      'namespace N {',
      '  const q = 1;',
      '}',
      'type T = {',
      '  b: number;',
      '};',
    ), [head([1, 3], [code([2])]), head([4, 6], [code([5])]), head([7, 9], [code([8])]), head([10, 12], [code([11])])]);
  });

  test('a JSX element makes no layer; a function body inside it does', () => {
    assert.deepEqual(structure('.tsx',
      'const a = (',
      '  <div>',
      '    {xs.map(x => {',
      '      return x;',
      '    })}',
      '  </div>',
      ');',
    ), [head([1, 2, 3, 5, 6, 7], [code([4])])]);
  });

  test('a decorator is an own line of the member it decorates, whether the tree puts it inside or before it', () => {
    const lines = ['class A {', '  @log()', '  run() {', '    go();', '  }', '}'];
    const expected = [head([1, 6], [head([2, 3, 5], [code([4])])])];
    assert.deepEqual(structure('.ts', ...lines), expected);
    assert.deepEqual(structure('.js', ...lines), expected);
  });

  test('a literal with inner lines in a decorator is a body of the decorated member, which is then a head', () => {
    const lines = ['class A {', '  @dec({', '    a: 1,', '  })', '  f() {}', '}'];
    const expected = [head([1, 6], [head([2, 4, 5], [code([3])])])];
    assert.deepEqual(structure('.ts', ...lines), expected);
    assert.deepEqual(structure('.js', ...lines), expected);
    assert.deepEqual(structure('.js', '@dec({', '  a: 1,', '})', 'class B {}'), [head([1, 3, 4], [code([2])])]);
  });
});

describe('Python', () => {
  test('a standalone line continuation leaves the following definition line in its head', () => {
    assert.deepEqual(structure('.py', '\\', 'def f():', '    pass'), [code([1]), head([2], [code([3])])]);
  });

  test('an indented block is wholly inside its body; a docstring is the first code item of it', () => {
    assert.deepEqual(structure('.py',
      'def f(a):',
      '    """Doc."""',
      '    if a:',
      '        b = 1',
      '        return b',
      '    return 2',
    ), [head([1], [code([2]), code([3], [code([4]), code([5])]), code([6])])]);
  });

  test('a block of one line under its head has an inner line; one on the line of its head has none', () => {
    assert.deepEqual(structure('.py',
      'def f(x):',
      '    return x * 2',
      'class E(Exception):',
      '    pass',
      'if a:',
      '    run()',
      'def g(): return 1',
      'if not x: stop()',
    ), [head([1], [code([2])]), head([3], [code([4])]), code([5], [code([6])]), code([7]), code([8])]);
  });

  test('a block that starts on the line of its head leaves that line to the item and holds the rest', () => {
    assert.deepEqual(structure('.py',
      'if x: foo(',
      '    1)',
      'def f(): foo(',
      '    1)',
    ), [code([1], [code([2])]), head([3], [code([4])])]);
  });

  test('decorators are head lines of the definition they decorate', () => {
    assert.deepEqual(structure('.py',
      '@dec',
      'def f():',
      '    return 1',
    ), [head([1, 2], [code([3])])]);
  });

  test('a literal with inner lines in a decorator is a body of the decorated definition, which is then a head', () => {
    assert.deepEqual(structure('.py',
      '@dec({',
      '    "a": 1,',
      '})',
      'def f(): return 1',
    ), [head([1, 3, 4], [code([2])])]);
  });

  test('data literals with inner lines are body nodes', () => {
    assert.deepEqual(structure('.py',
      'CONFIG = {',
      '    "a": [',
      '        1,',
      '        2,',
      '    ],',
      '    "b": 3,',
      '}',
    ), [head([1, 7], [head([2, 5], [code([3]), code([4])]), code([6])])]);
  });

  test('imports are low-priority items whole, comments inside them included', () => {
    assert.deepEqual(structure('.py',
      'import os',
      'from x import (',
      '    a,',
      '    # the second',
      '    b,',
      ')',
      '',
      'run()',
    ), [low([1]), low([2, 3, 4, 5, 6]), code([8])]);
  });
});

describe('low-priority items', () => {
  test('a comment sharing a line with code goes with that line', () => {
    assert.deepEqual(structure('.js',
      'x(); // trailing',
      '/* lead */ y();',
    ), [code([1]), code([2])]);
  });

  test('a line of comments only is a standalone comment line, however many comments it holds, and they are one item', () => {
    assert.deepEqual(structure('.js',
      '/* a */ /* b */',
      '',
      'x();',
    ), [low([1]), code([3])]);
    assert.deepEqual(structure('.js',
      'function f(',
      '  /* a */ /* b */',
      '  x,',
      ') {',
      '  run(x);',
      '}',
    ), [head([1, 3, 4, 6], [low([2]), code([5])])]);
  });

  test('a hashbang line is a standalone comment line, whichever the language', () => {
    for (const ext of ['.js', '.ts', '.tsx']) {
      assert.deepEqual(structure(ext, '#!/usr/bin/env node', 'run();'), [low([1]), code([2])], ext);
    }
    assert.deepEqual(structure('.py', '#!/usr/bin/env python3', 'run()'), [low([1]), code([2])]);
  });

  test('an import is low-priority and whole: its attributes make no layer, a comment inside it is part of it', () => {
    assert.deepEqual(structure('.js',
      "import data from './d.json' with {",
      "  type: 'json',",
      '};',
      "import one from './o.json' with { type: 'json' };",
      'import {',
      '  // the first',
      '  a,',
      "} from 'a';",
    ), [low([1, 2, 3]), low([4]), low([5, 6, 7, 8])]);
  });

  test('low-priority items right above a head go into its first body node; above other code they stay in its layer', () => {
    assert.deepEqual(structure('.js',
      "import a from 'a';",
      '// about b',
      "import b from 'b';",
      '',
      '// about f',
      'function f() {',
      '  x();',
      '}',
      '// about y',
      'y();',
    ), [low([1]), low([2]), low([3]), head([6, 8], [low([5]), code([7])]), low([9]), code([10])]);
  });

  test('imports right above a head go into its first body node too', () => {
    assert.deepEqual(structure('.js',
      "import a from 'a';",
      'export function main() {',
      '  run();',
      '}',
    ), [head([2, 4], [low([1]), code([3])])]);
  });

  test('low-priority items go with the item right below them in their own layer, once', () => {
    assert.deepEqual(structure('.js',
      '// describes the object',
      'const o = { m() {',
      '  return 1;',
      '} };',
    ), [head([2, 4], [low([1]), head([], [code([3])])])]);
    assert.deepEqual(structure('.js',
      '// note',
      'first(); function f() {',
      '  second();',
      '}',
    ), [low([1]), code([2]), head([4], [code([3])])]);
  });

  test('a run of low-priority items without a line between them goes whole into the first body node, past a control block before it', () => {
    assert.deepEqual(structure('.js',
      '// one',
      "import a from 'a';",
      '// two',
      'if (x) {',
      '  a();',
      '} else run(() => {',
      '  b();',
      '});',
    ), [head([4, 6, 8], [code([5])], [low([1]), low([2]), low([3]), code([7])])]);
  });

  test('a comment at the start of an indented block goes to that block', () => {
    assert.deepEqual(structure('.py',
      'def f():',
      '    # lead',
      '    a = 1',
      '    return a',
    ), [head([1], [low([2]), code([3]), code([4])])]);
  });

  test('comments in a parameter list and between the head and its delimiter go to the body after them', () => {
    assert.deepEqual(structure('.js',
      'function f(',
      '  // the arg',
      '  a,',
      ')',
      '// before brace',
      '{',
      '  return a;',
      '}',
    ), [head([1, 3, 4, 6, 8], [low([2]), low([5]), code([7])])]);
  });

  test('a comment in an inheritance clause goes to the class body', () => {
    assert.deepEqual(structure('.py',
      'class A(',
      '    # base',
      '    Base,',
      '):',
      '    x = 1',
      '    y = 2',
    ), [head([1, 3, 4], [low([2]), code([5]), code([6])])]);
  });

  test('a comment between branches goes to the branch after it', () => {
    assert.deepEqual(structure('.js',
      'if (a) {',
      '  x();',
      '}',
      '// otherwise',
      'else {',
      '  y();',
      '}',
    ), [code([1, 3, 5, 7], [code([2])], [low([4]), code([6])])]);
  });

  test('a comment in the own lines of an item goes to the nearest of the bodies after it', () => {
    assert.deepEqual(structure('.js',
      'if (a) {',
      '  x();',
      '}',
      '// otherwise',
      'else if (b) {',
      '  y();',
      '} else {',
      '  z();',
      '}',
    ), [code([1, 3, 5, 7, 9], [code([2])], [low([4]), code([6])], [code([8])])]);
    assert.deepEqual(structure('.js',
      'run(',
      '  // first',
      '  () => {',
      '    a();',
      '  },',
      '  () => {',
      '    b();',
      '  },',
      ');',
    ), [head([1, 3, 5, 6, 8, 9], [low([2]), code([4])], [code([7])])]);
  });

  test('a comment inside a statement with no body after it stays in the layer of that statement', () => {
    assert.deepEqual(structure('.js',
      'const x = foo(',
      '  // why',
      '  1,',
      ');',
    ), [code([1, 3, 4]), low([2])]);
    assert.deepEqual(structure('.py',
      'result = compute(',
      '    # why',
      '    1,',
      ')',
    ), [code([1, 3, 4]), low([2])]);
  });

  test('a comment above a method and one in its parameters both end in the method body', () => {
    assert.deepEqual(structure('.js',
      'class A {',
      '  // about m',
      '  m(',
      '    // the arg',
      '    a,',
      '  ) {',
      '    return a;',
      '  }',
      '}',
    ), [head([1, 9], [head([3, 5, 6, 8], [low([2]), low([4]), code([7])])])]);
  });

  test('a comment in no item belongs to the innermost layer it lies in', () => {
    assert.deepEqual(structure('.js',
      'function f() {',
      '  a();',
      '',
      '  // tail',
      '}',
    ), [head([1, 5], [code([2]), low([4])])]);
  });
});

describe('a tree with syntax errors', () => {
  test('gives the model of the tree the parser recovered, an error node an item where it lies', () => {
    const erroneous = (...lines) => {
      const tree = parsers['.js'].parse(lines.join('\n'));
      try { assert.ok(tree.rootNode.hasError); } finally { tree.delete(); }
      return structure('.js', ...lines);
    };
    assert.deepEqual(erroneous('function f() {', '  a(;', '}', 'g();'), [head([1, 3], [code([2])]), code([4])]);
    assert.deepEqual(erroneous('const x = {', '  a: 1,', '  b: @@,', '};', 'g();'), [head([1, 4], [code([2]), code([3])]), code([5])]);
  });
});

// More items than a call takes as arguments.
const LARGE = 1 << 18;

describe('a layer of any size', () => {
  test('holds every one of its statements as an item', () => {
    const model = modelOf(Array.from({ length: LARGE }, () => 'a').join('\n'), '.js');
    assert.equal(model.length, LARGE);
    assert.ok(model.every((item, index) => item.lines.length === 1 && item.lines[0] === index + 1 && !item.head && !item.lowPriority));
  });
});

describe('Markdown sections', () => {
  const section = (startLine, endLine, depth) => ({ startLine, endLine, depth });

  test('the root layer and every section hold their lines as items, a section heads its body, a subsection is the next layer', () => {
    assert.deepEqual(structureOfSections([section(3, 6, 0), section(5, 6, 1), section(7, 9, 0)], 9), [
      code([1]), code([2]),
      head([3], [code([4]), head([5], [code([6])])]),
      head([7], [code([8]), code([9])]),
    ]);
  });

  test('sibling subsections each make a layer of the section that holds them, a deeper one a layer of its own section', () => {
    assert.deepEqual(structureOfSections([section(1, 6, 0), section(2, 3, 1), section(4, 6, 1), section(5, 6, 2), section(7, 7, 0)], 8), [
      head([1], [head([2], [code([3])]), head([4], [head([5], [code([6])])])]),
      head([7], []),
      code([8]),
    ]);
  });
});

// ── Properties of the fill over these formats ──

const SAMPLES = {
  '.js': [
    "import a from 'a';",
    '// lead',
    'export function make(opts = {',
    '  size: 1,',
    '}) {',
    '  const x = [',
    '    1,',
    '    2,',
    '  ];',
    '  // between',
    '  if (x.length) {',
    '    run(x);',
    '  } else stop();',
    '  return {',
    '    get() {',
    '      return x;',
    '    },',
    '  };',
    '}',
    '',
    "describe('g', () => {",
    "  it('a', () => {",
    '    expect(make()).toBeTruthy();',
    '  });',
    '});',
  ].join('\n'),
  '.ts': [
    'interface Shape {',
    '  // the area',
    '  area(): number;',
    '}',
    'export class Square implements Shape {',
    '  @memo()',
    '  area(): number {',
    '    return this.side ** 2;',
    '  }',
    '}',
  ].join('\n'),
  '.py': [
    'import os',
    '',
    '@dataclass',
    'class Box:',
    '    """A box."""',
    '    items = {',
    '        "a": 1,',
    '    }',
    '',
    '    def open(self):',
    '        # first',
    '        for item in self.items:',
    '            print(item)',
    '            yield item',
    '        return None',
  ].join('\n'),
  '.tsx': [
    "import { Row } from './row';",
    'export function List({ items }) {',
    '  const count = items.length;',
    '  // one row per item',
    '  return (',
    '    <ul>',
    '      {items.map(item => {',
    '        const label = item.name;',
    '        return <Row key={item.id}>{label}</Row>;',
    '      })}',
    '    </ul>',
    '  ) && count;',
    '}',
  ].join('\n'),
  '.md': ['# Title', 'intro', '', '## Part', 'body', 'more', '### Deep', 'last'].join('\n'),
};
// The sections the heading scan gives the Markdown sample.
const MD_SECTIONS = [{ startLine: 1, endLine: 8, depth: 0 }, { startLine: 4, endLine: 8, depth: 1 }, { startLine: 7, endLine: 8, depth: 2 }];

const textOf = ext => SAMPLES[ext];
const sampleModel = ext => ext === '.md' ? structureOfSections(MD_SECTIONS, splitLines(SAMPLES[ext]).length) : modelOf(SAMPLES[ext], ext);
const lineCost = text => lines => lines.reduce((sum, line) => sum + splitLines(text)[line - 1].length + 1, 0);

// The most any path of nested layers counts: a layer's selected code and low-priority items, plus the largest such count among its bodies.
function pathCost(layer, selected, costOf) {
  let own = 0;
  let below = 0;
  for (const item of layer) {
    const taken = item.lines.filter(line => selected.has(line));
    if (!item.head && taken.length > 0) own += costOf(taken);
    for (const body of item.bodies) below = Math.max(below, pathCost(body, selected, costOf));
  }
  return own + below;
}

describe('fill over the models of these formats', () => {
  for (const ext of Object.keys(SAMPLES)) {
    const text = textOf(ext);
    const count = splitLines(text).length;
    const costOf = lineCost(text);
    const attributions = {
      every: Array.from({ length: count }, (_, i) => i + 1),
      odd: Array.from({ length: count }, (_, i) => i + 1).filter(line => line % 2 === 1),
    };
    for (const [name, lines] of Object.entries(attributions)) {
      test(`${ext}, ${name} line attributed: a larger threshold only adds lines, and no path counts more than the threshold`, () => {
        const model = sampleModel(ext);
        const attributed = new Set(lines);
        let previous = new Set();
        for (let threshold = 0; threshold <= 400; threshold += 5) {
          const selected = new Set(fillStructure(model, attributed, threshold, costOf));
          for (const line of previous) assert.ok(selected.has(line), `line ${line} lost at ${threshold}`);
          for (const line of selected) assert.ok(attributed.has(line), `line ${line} is not attributed`);
          assert.ok(pathCost(model, selected, costOf) <= threshold, `a path counts over ${threshold}`);
          previous = selected;
        }
        assert.ok(previous.size > 0);
      });
    }
  }
});
