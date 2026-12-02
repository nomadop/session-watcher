// test/helpers/grammar-corpus.js — the inputs an optional grammar group is compared with the baseline's on: declarations of every kind the structure model reads, a text with no body and one that does not parse, and for JavaScript and TSX the JSX bodies. Each entry is `[extension, lines]`; `GROUP_CORPUS` names each group's own.
// The TypeScript group's two grammars read different texts: a type assertion in angle brackets is TypeScript's and not TSX's, and a JSX body is TSX's and not TypeScript's.
export const CORPUS = [
  ['.js', [
    "import fs from 'node:fs';", '', 'export function plain(a, b) {', '  return a + b;', '}', '', 'export default function* generated() {', '  yield 1;', '  yield 2;', '}', '',
    'export class Box extends Base {', '  static #count = 0;', '  value = compute(', '    1,', '    2,', '  );', '  constructor(x) {', '    super(x);', '  }',
    '  get size() { return 1; }', '  async load(', '    path,', '  ) {', '    return path;', '  }', '}', '',
    'const arrow = (a) =>', '  a + 1;', '', 'const fn = async function named(', '  x,', ') {', '  return x;', '};', '', 'var table = {', '  a: 1,', '  b: 2,', '};',
  ]],
  ['.mjs', ['export const one = 1;', '', 'export async function two() {', '  return await one;', '}']],
  ['.jsx', [
    'export function Card({ title, children }) {', '  return (', '    <section className="card">', '      <h2>{title}</h2>', '      {children}', '    </section>', '  );', '}', '',
    'const List = ({ items }) => (', '  <ul>', '    {items.map(item => <li key={item}>{item}</li>)}', '  </ul>', ');', '',
    'export default class App extends React.Component {', '  render() {', '    return <Card title="x"><List items={[1, 2]} /></Card>;', '  }', '}',
  ]],
  ['.js', ['// nothing declared here', 'run();']],
  ['.js', ['export function broken( {', '  return', '}', 'class Half {', '  m() {']],
  ['.js', []],
];

export const TYPESCRIPT_CORPUS = [
  ['.ts', [
    "import type { Item } from './item';", '', 'export interface Shape {', '  area(): number;', '}', '', 'export type Pair<T> = {', '  left: T;', '  right: T;', '};', '',
    'export enum Color {', '  Red,', '  Green,', '}', '', 'export function overload(x: string): string;', 'export function overload(x: number): number;', 'export function overload(x: any) {', '  return x;', '}', '',
    'export abstract class Base<T> {', '  abstract run(): T;', '}', '', 'export class Box<T> extends Base<T> {', '  private value: T;', '  readonly items: string[] = [', "    'a',", "    'b',", '  ];',
    '  constructor(value: T) {', '    super();', '    this.value = value;', '  }', '  run(): T { return this.value; }', '  get size(): number {', '    return 1;', '  }', '}', '',
    'const asserted = <number>(', '  3', ');', '', 'export const arrow = <T>(a: T): T =>', '  a;', '', 'declare function ambient(x: number): void;', '', 'namespace Inner {', '  export const x = 1;', '}',
  ]],
  ['.mts', ['export const one: number = 1;', '', 'export async function two(): Promise<number> {', '  return await Promise.resolve(one);', '}']],
  ['.tsx', [
    'interface Props {', '  title: string;', '}', '', 'export function Card({ title }: Props) {', '  return (', '    <section className="card">', '      <h2>{title}</h2>', '    </section>', '  );', '}', '',
    'export const List = <T,>({ items }: { items: T[] }) => (', '  <ul>', '    {items.map((item, i) => <li key={i}>{String(item)}</li>)}', '  </ul>', ');', '',
    'export default class App extends React.Component<Props> {', '  render() {', '    return <Card title="x" />;', '  }', '}',
  ]],
  ['.ts', ['// nothing declared here', 'run();']],
  ['.ts', ['export function broken( {', '  return', '}', 'class Half {', '  m() {']],
  ['.tsx', ['export function broken( {', '  return <div>', '}']],
];

export const PYTHON_CORPUS = [
  ['.py', [
    'import os', '', 'def plain(a, b):', '    return a + b', '', 'async def fetch(url,', '                timeout=3):', '    return url', '', '@decorator', 'def decorated():', '    pass', '',
    'class Box(Base):', '    value = 1', '', '    def __init__(self, x):', '        self.x = x', '', '    @property', '    def size(self) -> int:', '        return 1', '',
    '    async def load(self,', '                   path):', '        return path', '', '@wrap', 'class Wrapped:', '    def run(self): return 1', '',
    'TABLE = {', "    'a': 1,", "    'b': 2,", '}', '', 'def one_liner(): return 1',
  ]],
  ['.py', ['# nothing declared here', 'run()']],
  ['.py', ['def broken(:', '    pass', 'class Half', '  x']],
];

/** The corpus of each group of `dsh/src/grammar-groups.js`, by id. */
export const GROUP_CORPUS = { javascript: CORPUS, typescript: TYPESCRIPT_CORPUS, python: PYTHON_CORPUS };
