// lib/structure-model.js — a file's structure model (`CONTEXT.md` File Valuation): what the fill of `lib/structure-fill.js` reads, materialized from a syntax tree or from the Markdown sections, holding line numbers and no text or tree.
//
// A layer is an array of items in source order; an item is `{ lines, lowPriority, head, bodies }`: its own line numbers ascending, whether it is a low-priority item (a comment on lines of comments only, or an import declaration), whether it is a head, and its bodies, each the next layer. A body is a body node (a block function body, a type body, a data literal) or a control block, and it makes a layer only when it has an inner line; only a body node makes its item a head. A decorator is part of the item it decorates: its lines are lines of that item, and a literal with inner lines in it is a body of that item. Which node plays which part is the data of `DECLARATIONS`, one table per language, an entry narrowed by the type of the node's parent or by the types of the nodes in its fields where one type plays two parts; the traversal is one for every language.
//
// The lines of a standalone comment are set aside before any code item claims a line, and its layer follows from its position alone: inside the own lines of the innermost item that holds it, the first body of that item after it, else the item's own layer; inside a low-priority item, part of it; outside every item, the innermost layer it lies in. Then, once per layer in its source order, the low-priority items right above an item, without a line between, go with it: into its first body node when it is a head; an item that moved does not move again.

const JS_FUNCTIONS = [
  'function_declaration', 'function_expression', 'generator_function_declaration', 'generator_function',
  'arrow_function', 'method_definition',
];

const JAVASCRIPT = {
  bodyNodes: [
    { type: 'statement_block', parents: JS_FUNCTIONS },
    { type: 'class_body' }, { type: 'object' }, { type: 'array' },
  ],
  controlBlocks: [{ type: 'statement_block' }, { type: 'switch_body' }],
  // The JavaScript grammars give a first-line hashbang a node of its own; Python's `#!` line is an ordinary `comment`.
  comments: ['comment', 'html_comment', 'hash_bang_line'],
  imports: [{ type: 'import_statement' }],
  // Nodes the tree hangs before the item they decorate rather than inside it.
  leading: [],
};

const TYPESCRIPT = {
  ...JAVASCRIPT,
  bodyNodes: [
    ...JAVASCRIPT.bodyNodes,
    { type: 'statement_block', parents: ['internal_module', 'module', 'ambient_declaration'] },
    { type: 'interface_body' }, { type: 'object_type' }, { type: 'enum_body' },
  ],
  imports: [
    ...JAVASCRIPT.imports,
    { type: 'import_alias' },
    { type: 'export_statement', fields: { declaration: ['import_alias'] } },
  ],
  leading: [{ type: 'decorator', parents: ['class_body'] }],
};

const PYTHON = {
  bodyNodes: [
    { type: 'block', parents: ['function_definition', 'class_definition'] },
    { type: 'dictionary' }, { type: 'list' }, { type: 'set' }, { type: 'tuple' },
  ],
  controlBlocks: [{ type: 'block' }],
  comments: ['comment'],
  imports: [{ type: 'import_statement' }, { type: 'import_from_statement' }, { type: 'future_import_statement' }],
  leading: [],
};

const DECLARATIONS = { javascript: JAVASCRIPT, typescript: TYPESCRIPT, python: PYTHON };

const OPENERS = new Set(['{', '[', '(']);
const CLOSERS = new Set(['}', ']', ')']);

// An entry matches a node of its type, under a parent of one of its `parents` types when it names them, and holding in each of its `fields` a node of one of the types it names there.
const matches = (entries, node, parent) => entries.some(({ type, parents, fields }) =>
  node.type === type
  && (!parents || (parent !== null && parents.includes(parent.type)))
  && (!fields || Object.entries(fields).every(([name, types]) => types.includes(node.childForFieldName(name)?.type))));

const rowOf = position => position.row + 1;
const startRow = node => rowOf(node.startPosition);
const endRow = node => {
  const end = node.endPosition;
  // A half-open end at the start of a later row does not occupy that row.
  return rowOf(end) - (end.column === 0 && end.row > node.startPosition.row ? 1 : 0);
};

function namedChildren(node) {
  const children = [];
  for (let i = 0; i < node.namedChildCount; i++) children.push(node.namedChild(i));
  return children;
}

// The lines of `text` that hold something besides comments, from the comment nodes' character ranges.
function codeRowsOf(text, comments) {
  let masked = '';
  let at = 0;
  for (const { startIndex, endIndex } of comments) {
    masked += text.slice(at, startIndex) + text.slice(startIndex, endIndex).replace(/[^\n]/g, ' ');
    at = endIndex;
  }
  masked += text.slice(at);
  const rows = new Set();
  masked.split('\n').forEach((line, index) => { if (line.trim() !== '') rows.add(index + 1); });
  return rows;
}

/**
 * The structure model of the syntax tree whose root is `root`, parsed from `text`.
 * @param {object} root a `web-tree-sitter` root node
 * @param {string} text
 * @param {'javascript'|'typescript'|'python'} language
 * @returns {import('./structure-fill.js').Item[]}
 */
export function structureOfTree(root, text, language) {
  const table = DECLARATIONS[language];
  const comments = [];
  const collect = node => {
    if (table.comments.includes(node.type)) comments.push(node);
    else namedChildren(node).forEach(collect);
  };
  collect(root);
  comments.sort((a, b) => a.startIndex - b.startIndex);
  const codeRows = codeRowsOf(text, comments);
  const reserved = new Set();
  const standalone = [];
  for (const node of comments) {
    const start = startRow(node);
    const end = endRow(node);
    const rows = rangeOf(start, end);
    if (rows.some(row => codeRows.has(row))) continue;
    standalone.push({ at: node.startIndex, start, end, lines: rows.filter(row => !reserved.has(row)) });
    rows.forEach(row => reserved.add(row));
  }
  const claimed = new Set();
  // The lines from `from` to `to` that no item has claimed yet, outside the inner lines of `bodies` (in source order) and, unless `withComments`, outside the standalone comments.
  const claim = (from, to, bodies, withComments) => {
    const lines = [];
    let body = 0;
    for (let row = from; row <= to; row++) {
      while (body < bodies.length && bodies[body].to < row) body++;
      if (body < bodies.length && bodies[body].from <= row) { row = bodies[body].to; continue; }
      if (claimed.has(row) || (!withComments && reserved.has(row))) continue;
      claimed.add(row);
      lines.push(row);
    }
    return lines;
  };

  const roleOf = (node, parent) => {
    if (matches(table.bodyNodes, node, parent)) return 'body';
    if (matches(table.controlBlocks, node, parent)) return 'control';
    return null;
  };
  // The bodies with an inner line reachable from `node` without passing through another body, in source order. A body without one is no body, and what it holds is searched like any other part of the item.
  const bodiesFrom = (node, parent, found) => {
    const role = roleOf(node, parent);
    const interior = role === null ? null : interiorOf(node);
    if (interior !== null && interior.from <= interior.to) { found.push({ node, role, ...interior }); return found; }
    for (const child of namedChildren(node)) bodiesFrom(child, node, found);
    return found;
  };

  // One layer of the items `container` holds directly, each a run of leading nodes and the node they lead; the standalone comments placed in it come later.
  const layerOf = container => {
    const groups = [];
    let pending = [];
    for (const child of namedChildren(container)) {
      if (table.comments.includes(child.type)) continue;
      pending.push(child);
      if (!matches(table.leading, child, container)) { groups.push(pending); pending = []; }
    }
    if (pending.length) groups.push(pending);
    return { items: groups.map(nodes => itemOf(nodes, container)), comments: [], next: 0 };
  };
  const itemOf = (nodes, container) => {
    const start = startRow(nodes[0]);
    const end = endRow(nodes.at(-1));
    const at = nodes[0].startIndex;
    if (nodes.length === 1 && matches(table.imports, nodes[0], container)) {
      return { at, start, end, lines: claim(start, end, [], true), lowPriority: true, head: false, bodies: [] };
    }
    const bodies = nodes.flatMap(node => bodiesFrom(node, container, []));
    const lines = claim(start, end, bodies, false);
    return {
      at, start, end, lines, lowPriority: false, head: bodies.some(({ role }) => role === 'body'), next: 0,
      bodies: bodies.map(({ node, role, from, to }) => ({ start: startRow(node), from, to, role, layer: layerOf(node) })),
    };
  };

  const model = layerOf(root);
  for (const comment of standalone) place(model, comment);
  return finish(model);
}

// The inner lines of a body: those strictly between the lines of its delimiters, or for a body without delimiters all of its lines but the one it shares with the head of its item.
function interiorOf(node) {
  const first = node.child(0);
  const last = node.child(node.childCount - 1);
  if (first && last && first !== last && OPENERS.has(first.type) && CLOSERS.has(last.type)) {
    return { from: endRow(first) + 1, to: startRow(last) - 1 };
  }
  const before = node.previousSibling;
  return { from: startRow(node) + (before && endRow(before) === startRow(node) ? 1 : 0), to: endRow(node) };
}

const rangeOf = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => from + i);

const holds = (item, { start, end }) => item.start <= start && end <= item.end;

// Puts a standalone comment into the layer its position gives it, as part of a low-priority item there that holds it. Comments arrive in source order, so each layer and each item keeps a cursor past the items and bodies that end before the comment.
function place(layer, comment) {
  const { items } = layer;
  while (layer.next < items.length && items[layer.next].end < comment.start) layer.next++;
  const item = items[layer.next];
  if (item === undefined || !holds(item, comment)) { settle(layer, comment); return; }
  if (item.lowPriority) return;
  const { bodies } = item;
  while (item.next < bodies.length && bodies[item.next].to < comment.start) item.next++;
  const body = bodies[item.next];
  if (body !== undefined && body.from <= comment.start && comment.end <= body.to) place(body.layer, comment);
  else if (body !== undefined && body.start > comment.end) settle(body.layer, comment);
  else settle(layer, comment);
}

function settle(layer, comment) {
  const last = layer.comments.at(-1);
  if (last === undefined || !holds(last, comment)) layer.comments.push(comment);
}

// The items of a layer and the comments placed in it, merged in source order.
function inOrder({ items, comments }) {
  const merged = [];
  let i = 0;
  let c = 0;
  while (i < items.length || c < comments.length) {
    if (c === comments.length || (i < items.length && items[i].at < comments[c].at)) merged.push(items[i++]);
    else merged.push({ ...comments[c++], lowPriority: true, head: false, bodies: [] });
  }
  return merged;
}

const lowItem = ({ lines }) => ({ lines, lowPriority: true, head: false, bodies: [] });

// The model of a layer, its bodies first. Then, in its own source order, a run of low-priority items without a line between them or below them goes with the item below: into its first body node when it is a head, else into its layer. A body's model is final before the items above its item join it, so an item moves once.
function finish(layer) {
  const out = [];
  let run = [];
  let runEnd = 0;
  const keep = () => { for (const low of run) out.push(lowItem(low)); run = []; };
  for (const item of inOrder(layer)) {
    if (item.lowPriority) {
      if (run.length > 0 && item.start > runEnd + 1) keep();
      run.push(item);
      runEnd = run.length === 1 ? item.end : Math.max(runEnd, item.end);
      continue;
    }
    const bodies = item.bodies.map(body => finish(body.layer));
    if (item.head && run.length > 0 && runEnd === item.start - 1) {
      const first = item.bodies.findIndex(({ role }) => role === 'body');
      bodies[first] = run.map(lowItem).concat(bodies[first]);
      run = [];
    }
    keep();
    out.push({ lines: item.lines, lowPriority: false, head: item.head, bodies });
  }
  keep();
  return out;
}

/**
 * The structure model of a Markdown text from its sections, each `{ startLine, endLine }` as the heading scan of `lib/symbol-outline.js` gives them, in line order and each inside any section it lies in: every line outside a heading is an item of the innermost section holding it, or of the root, and each section is a head on its heading line whose body holds the rest of its lines and its subsections.
 * @param {{ startLine: number, endLine: number }[]} sections
 * @param {number} lineCount
 * @returns {import('./structure-fill.js').Item[]}
 */
export function structureOfSections(sections, lineCount) {
  const line = number => ({ lines: [number], lowPriority: false, head: false, bodies: [] });
  let next = 0;
  // The items from line `from` to `to`; the sections that start there are the next ones in line order, and each takes its own subsections from the same cursor.
  const layerOf = (from, to) => {
    const items = [];
    let at = from;
    while (next < sections.length && sections[next].startLine <= to) {
      const { startLine, endLine } = sections[next++];
      while (at < startLine) items.push(line(at++));
      items.push({ lines: [startLine], lowPriority: false, head: true, bodies: [layerOf(startLine + 1, endLine)] });
      at = endLine + 1;
    }
    while (at <= to) items.push(line(at++));
    return items;
  };
  return layerOf(1, lineCount);
}
