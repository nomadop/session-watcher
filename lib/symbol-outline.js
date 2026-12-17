// lib/symbol-outline.js — a file's structure model (`lib/structure-model.js`) from its syntax tree or its Markdown headings, and
// the parser and grammar lifecycle it stands on.
//
// `extractStructure` gives the model: Markdown from the one heading scanner, which numbers lines with `splitLines`, the numbering
// Resource Attribution gives a file's lines (`CONTEXT.md` Resource Attribution), and a grammar's format from its tree.
//
// `symbolPort` is the consumer entry. Its `extract` throws for a grammar that is not loaded rather than answer with no model.
// `load` loads the one grammar an extension names, where `loaded` says whether `extract` can answer now, so a consumer waits only
// for the grammar a file needs; the aliases of one WASM file and every caller share its in-flight load. `eligible` is whether the
// port reads a text at all, which a text longer than `MAX_SYMBOL_FILE_BYTES` UTF-16 code units is not. `prepareSymbolGrammars` loads every grammar and
// refuses to resolve while one is missing.
//
// A host whose grammars arrive as assets rather than as files beside the bundle (DSH) loads one from its bytes with
// `loadGrammarBytes` and hands the result to `extractStructure` as `language`: the parser core is then the one
// the npm package of `web-tree-sitter` locates for itself, and nothing here keeps the grammar.
import { Parser, Language } from 'web-tree-sitter';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync, existsSync } from 'node:fs';
import nodeModule from 'node:module'; // not `createRequire` by name: the bundle banner already declares that binding
import { splitLines } from './line-align.js';
import { structureOfSections, structureOfTree } from './structure-model.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const requireFromHere = nodeModule.createRequire(import.meta.url);

export const MAX_SYMBOL_FILE_BYTES = 8_000_000; // UTF-16 code units of the text (`code.length`, as `isOutlinable` compares), not bytes on disk; the port reads no text longer than this

// Extension → grammar WASM filename
const EXT_TO_GRAMMAR = {
  '.js': 'tree-sitter-javascript.wasm',
  '.mjs': 'tree-sitter-javascript.wasm',
  '.cjs': 'tree-sitter-javascript.wasm',
  '.jsx': 'tree-sitter-javascript.wasm',
  '.ts': 'tree-sitter-typescript.wasm',
  '.mts': 'tree-sitter-typescript.wasm',
  '.tsx': 'tree-sitter-tsx.wasm',
  '.py': 'tree-sitter-python.wasm',
};

// Extension → language key (the node declarations of `lib/structure-model.js`)
const EXT_TO_LANG = {
  '.js': 'javascript', '.mjs': 'javascript', '.cjs': 'javascript', '.jsx': 'javascript',
  '.ts': 'typescript', '.mts': 'typescript', '.tsx': 'typescript',
  '.py': 'python',
};

let parser = null;
let parserReady = false;
let initPromise = null;
const grammarPromises = new Map(); // grammarFile → Promise
const grammars = new Map(); // grammarFile → Language

// Extensions handled by regex (no tree-sitter grammar needed)
// SYNC: when adding entries, also add the extraction branch in extractStructure()
export const REGEX_EXTS = new Set(['.md']);

export function isGrammarLoaded(ext) { return grammars.has(EXT_TO_GRAMMAR[ext]); }
/** The extensions, lower case, that the grammar WASM file `file` serves. */
export function grammarExtensions(file) { return Object.keys(EXT_TO_GRAMMAR).filter(ext => EXT_TO_GRAMMAR[ext] === file); }
export function isSupported(ext) { ext = ext.toLowerCase(); return ext in EXT_TO_GRAMMAR || REGEX_EXTS.has(ext); }
export function canExtract(ext) {
  ext = ext.toLowerCase();
  if (REGEX_EXTS.has(ext)) return true;
  return parserReady && isGrammarLoaded(ext);
}

let _wasmDir = __dirname; // default: co-located in dist/ (bundle); overridable for tests

// Single-flight parser init — concurrent calls share one promise; retry on failure. `packageCore` leaves the core
// WASM to the `web-tree-sitter` package, which finds the file of its own version beside its own code.
export function initParser({ wasmDir, packageCore = false } = {}) {
  if (parserReady) return Promise.resolve();
  if (initPromise) return initPromise;
  if (wasmDir) _wasmDir = wasmDir;
  initPromise = Parser.init(packageCore ? undefined : { locateFile: (file) => join(_wasmDir, file) })
    .then(() => { parser = new Parser(); parserReady = true; })
    .catch(err => { initPromise = null; throw err; }); // allow retry
  return initPromise;
}

// Single-flight grammar load — chains on parser init; retry on failure
export function loadGrammar(ext, { wasmDir } = {}) {
  const file = EXT_TO_GRAMMAR[ext];
  if (!file) return Promise.resolve();
  if (grammars.has(file)) return Promise.resolve();
  if (grammarPromises.has(file)) return grammarPromises.get(file);
  const dir = wasmDir || _wasmDir;
  const promise = initParser() // never forward grammar-specific wasmDir to parser init (#5)
    .then(() => Language.load(join(dir, file)))
    .then(lang => { grammars.set(file, lang); })
    .catch(err => { grammarPromises.delete(file); throw err; }); // allow retry
  grammarPromises.set(file, promise);
  return promise;
}

/**
 * A grammar from its WASM bytes, on the parser core the `web-tree-sitter` package locates for itself, checked against that core's ABI range as `Parser.setLanguage` does: the `Language` for `extractStructure`, or a rejection for bytes that are no grammar or whose ABI the core does not take.
 * @param {Uint8Array} bytes
 * @returns {Promise<Language>}
 */
export async function loadGrammarBytes(bytes) {
  await initParser({ packageCore: true });
  const language = await Language.load(bytes);
  parser.setLanguage(language);
  return language;
}

const CORE_WASM = 'web-tree-sitter.wasm';
const GRAMMAR_PACKAGE = {
  'tree-sitter-javascript.wasm': 'tree-sitter-javascript',
  'tree-sitter-typescript.wasm': 'tree-sitter-typescript',
  'tree-sitter-tsx.wasm': 'tree-sitter-typescript',
  'tree-sitter-python.wasm': 'tree-sitter-python',
};

// Where the source layout keeps a WASM file; null when the package does not resolve from here.
function packageWasmDir(specifier) {
  try { return dirname(requireFromHere.resolve(specifier)); } catch { return null; }
}

// Directories to try for one WASM file, in order: the bundle layout (beside this module, or the given
// directory), then the package that ships it. A directory that lacks the file is skipped without spending a
// load attempt.
function wasmCandidates(file, sameDir, packageSpecifier) {
  const dirs = [sameDir, packageWasmDir(packageSpecifier)];
  return dirs.filter((dir, i) => dir && dirs.indexOf(dir) === i && existsSync(join(dir, file)));
}

// The in-flight candidate walk of one WASM file, the parser core included, shared by every caller until it settles: a
// settled walk is forgotten, so a failed one is walked again by the next caller.
const walks = new Map();
function shared(key, walk) {
  const inFlight = walks.get(key);
  if (inFlight) return inFlight;
  const promise = walk().finally(() => walks.delete(key));
  walks.set(key, promise);
  return promise;
}

const GRAMMAR_EXT = Object.fromEntries(Object.entries(EXT_TO_GRAMMAR).reverse().map(([ext, file]) => [file, ext]));

// The parser core, from the first candidate that loads; rejects when none does.
function prepareCore(sameDir) {
  if (parserReady) return Promise.resolve();
  return shared(CORE_WASM, async () => {
    let coreError = null;
    for (const dir of wasmCandidates(CORE_WASM, sameDir, 'web-tree-sitter/web-tree-sitter.wasm')) {
      try { await initParser({ wasmDir: dir }); } catch (err) { coreError = err; }
      if (parserReady) return;
    }
    throw new Error(`symbol parser core ${CORE_WASM} could not be loaded from ${sameDir} or its package${coreError ? `: ${coreError.message}` : ''}`);
  });
}

// One grammar file, from the first candidate that loads: null once loaded, else the text that names it as unloaded.
function prepareGrammarFile(file, sameDir) {
  const ext = GRAMMAR_EXT[file];
  if (grammars.has(file)) return Promise.resolve(null);
  return shared(file, async () => {
    let lastError = null;
    for (const dir of wasmCandidates(file, sameDir, `${GRAMMAR_PACKAGE[file]}/package.json`)) {
      try { await loadGrammar(ext, { wasmDir: dir }); } catch (err) { lastError = err; }
      if (isGrammarLoaded(ext)) return null;
    }
    return `${file}${lastError ? ` (${lastError.message})` : ''}`;
  });
}

/**
 * Load the parser core and the one grammar `ext` names, resolving only when both are ready; an extension that names no grammar, Markdown included, resolves at once.
 *
 * A failed or absent candidate falls through to the next one. The aliases of a WASM file and concurrent callers share one load, and a failed load is walked again by the next call.
 *
 * @param {string} ext
 * @param {{ wasmDir?: string }} [options] `wasmDir` is the bundle-layout directory; defaults to the one beside this module
 * @returns {Promise<void>}
 */
export function prepareSymbolGrammar(ext, { wasmDir } = {}) {
  const file = EXT_TO_GRAMMAR[ext.toLowerCase()];
  if (file === undefined || (parserReady && grammars.has(file))) return Promise.resolve();
  const sameDir = wasmDir ?? _wasmDir;
  return shared(`grammar:${file}`, async () => {
    await prepareCore(sameDir);
    const failure = await prepareGrammarFile(file, sameDir);
    if (failure !== null) throw new Error(`symbol grammars not loaded: ${failure}`);
  });
}

/**
 * Load the parser core and every grammar, resolving only when all of them are ready.
 *
 * Every grammar is tried before the rejection, which names each one that stayed unloaded.
 *
 * @param {{ wasmDir?: string }} [options] `wasmDir` is the bundle-layout directory; defaults to the one beside this module
 * @returns {Promise<void>}
 */
export async function prepareSymbolGrammars({ wasmDir } = {}) {
  const sameDir = wasmDir ?? _wasmDir;
  await prepareCore(sameDir);
  const failures = [];
  for (const file of new Set(Object.values(EXT_TO_GRAMMAR))) {
    const failure = await prepareGrammarFile(file, sameDir);
    if (failure !== null) failures.push(failure);
  }
  if (failures.length) throw new Error(`symbol grammars not loaded: ${failures.join(', ')}`);
}

function getLanguage(ext) {
  const file = EXT_TO_GRAMMAR[ext];
  return file ? grammars.get(file) : undefined;
}

// INVARIANT: parse is synchronous. setLanguage + parse must not be separated by an await.
// The single parser instance is safe only because Node's event loop cannot interleave
// synchronous calls. If this is ever made async, introduce per-call parser instances.
function parse(code, ext, language) {
  const lang = language ?? getLanguage(ext);
  if (!lang) return null;
  parser.setLanguage(lang);
  return parser.parse(code);
}

// Wrapper that ensures tree.delete() is always called after use
function withTree(code, ext, language, fn) {
  const tree = parse(code, ext, language);
  if (!tree) return null;
  try { return fn(tree); }
  finally { tree.delete(); }
}

// ── Markdown Extraction (regex fast-path) ──

const MD_HEADING_RE = /^ {0,3}(#{1,3})\s+(.+?)(?:\s+#+\s*)?$/;
const MD_FENCE_OPEN_RE = /^ {0,3}(`{3,}|~{3,})/;
const MD_FENCE_CLOSE_RE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/;

// The one Markdown scanner: the sections of `sourceLines`, each `{ startLine, endLine }` of its heading, in line order. `sourceLines` fixes the coordinates.
function _scanMarkdown(sourceLines) {
  // A BOM belongs to no line's text; it would hide a first-line heading.
  const lines = sourceLines.length ? [sourceLines[0].replace(/^\uFEFF/, ''), ...sourceLines.slice(1)] : sourceLines;
  const headings = []; // { level, startLine }
  let inFence = false;
  let fenceChar = null;  // '`' or '~'
  let fenceLen = 0;      // minimum length needed to close
  let startIdx = 0;

  // Skip YAML frontmatter: if first line is '---', skip until closing '---' (max 50 lines)
  if (lines[0] && lines[0].trim() === '---') {
    const fmLimit = Math.min(lines.length, 50);
    for (let i = 1; i < fmLimit; i++) {
      if (lines[i].trim() === '---') { startIdx = i + 1; break; }
    }
    // If no close found within 50 lines, not frontmatter — parse from start (startIdx stays 0)
  }

  for (let i = startIdx; i < lines.length; i++) {
    const line = lines[i];

    // Fence state machine
    if (!inFence) {
      const openMatch = line.match(MD_FENCE_OPEN_RE);
      if (openMatch) {
        const ch = openMatch[1][0];
        // CommonMark §4.5: backtick fence info string must not contain backticks
        if (ch === '`') {
          const afterFence = line.slice(line.indexOf(openMatch[1]) + openMatch[1].length);
          if (afterFence.includes('`')) { /* not a valid fence opening — fall through to heading check */ }
          else {
            inFence = true;
            fenceChar = ch;
            fenceLen = openMatch[1].length;
            continue;
          }
        } else {
          inFence = true;
          fenceChar = ch;
          fenceLen = openMatch[1].length;
          continue;
        }
      }
    } else {
      // Only close if same char, sufficient length, AND nothing but whitespace after
      const closeMatch = line.match(MD_FENCE_CLOSE_RE);
      if (closeMatch && closeMatch[1][0] === fenceChar && closeMatch[1].length >= fenceLen) {
        inFence = false;
        fenceChar = null;
        fenceLen = 0;
      }
      continue; // whether we closed or not, this line is consumed by the fence
    }

    const match = line.match(MD_HEADING_RE);
    if (match) {
      const level = match[1].length; // 1, 2, or 3
      if (!match[2].trim()) continue;
      headings.push({ level, startLine: i + 1 }); // 1-indexed
    }
  }

  // A section runs to the line before the next heading of its level or above, or to the last line of the file.
  return headings.map((heading, i) => {
    let endLine = lines.length;
    for (let j = i + 1; j < headings.length; j++) {
      if (headings[j].level <= heading.level) { endLine = headings[j].startLine - 1; break; }
    }
    return { startLine: heading.startLine, endLine };
  });
}

// Whether the port reads `code` at all, before any grammar is asked.
export function isOutlinable(code) { return code.length <= MAX_SYMBOL_FILE_BYTES; }

/**
 * The structure model of `code` (`lib/structure-model.js`): Markdown from the heading scan, a grammar's format from its tree, parsed with `language` when given in place of the loaded grammar `ext` names; null when no grammar answers for `ext`.
 * @returns {?import('./structure-fill.js').Item[]}
 */
export function extractStructure(code, ext, language) {
  ext = ext.toLowerCase();
  if (ext === '.md') {
    const lines = splitLines(code);
    return structureOfSections(_scanMarkdown(lines), lines.length);
  }
  return withTree(code, ext, language, tree => structureOfTree(tree.rootNode, code, EXT_TO_LANG[ext]));
}

// The consumer entry: `extract` gives the structure model, and refuses a grammar that is not loaded rather than answer with no model.
export const symbolPort = {
  supports: isSupported,
  loaded: canExtract,
  load: prepareSymbolGrammar,
  eligible: isOutlinable,
  extract(code, ext) {
    if (!isSupported(ext)) throw new Error(`symbol extraction does not support ${ext}`);
    if (!canExtract(ext)) throw new Error(`symbol grammar for ${ext} is not loaded`);
    return extractStructure(code, ext);
  },
};
