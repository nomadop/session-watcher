// test/helpers/grammar-fixture.js — the one JavaScript file the grammar-readiness cases make resident, and what R and A of it are worth, written out.
// The file is read whole, so every line is attributed. Line 1 is a long comment over two functions. With a tree it is a low-priority item in the body of the first function, which R's remainder there does not hold, so R is the header over the rows of the two functions; with no tree it is the first item of the one layer of lines and its row is more UTF-16 code units than R holds, so R is the header alone.
// A file counts the smaller of its estimate and the rows it holds, which are the rows of the call's result as they stand there, a separator after each number and no newline. Both texts of R stand under the rows held, so the two count apart; A's text, every row under the header, stands over them.

import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { FILE_FILL_THRESHOLDS } from '../../lib/constants.js';
import { assistantObservation, assistantToolUse, chain, toolResult, ts, usage } from './transcript-fixtures.js';

/** The file's lines: a comment over two functions. */
export const GRAMMAR_FILE_LINES = [
  `// ${'c'.repeat(297)}`,
  'export function alpha() {',
  '  return 1;',
  '}',
  'export function beta() {',
  '  return 2;',
  '}',
];

/** The file's text as the disk holds it. */
export const GRAMMAR_FILE_TEXT = `${GRAMMAR_FILE_LINES.join('\n')}\n`;

const row = number => `${number}: ${GRAMMAR_FILE_LINES[number - 1]}`;

/**
 * The text R values the file at, under its absolute path `path`: `tree` the header and the rows of the two functions, `truncated` the header alone, as a file with no tree.
 * A text's tokens are its characters over the model's ASCII characters per token.
 */
export function grammarTexts(path) {
  const header = `${path} (total lines: ${GRAMMAR_FILE_LINES.length})`;
  return { tree: [header, ...[2, 3, 4, 5, 6, 7].map(row)].join('\n'), truncated: header };
}

/**
 * What the file counts, in tokens, at `perToken` ASCII characters per token: `treeR` and `truncatedR` R with a tree and with none, each its own text, which stands under the rows held, and `A` the rows held, which its text stands over.
 * `separator` is what the call's result puts after each row number: a tab in a Claude Code read, `: ` in a DSH one.
 * @returns {{ treeR: number, truncatedR: number, A: number }}
 */
export function grammarCounts(path, perToken, separator) {
  const held = GRAMMAR_FILE_LINES.map((line, index) => `${index + 1}${separator}${line}`).join('');
  const { tree, truncated } = grammarTexts(path);
  assert.ok(row(1).length > FILE_FILL_THRESHOLDS.R, 'the comment row is more than R holds');
  assert.ok(row(3).length <= FILE_FILL_THRESHOLDS.R, 'a function\'s statement fits R');
  assert.ok(truncated.length < tree.length && tree.length < held.length, 'both texts of R stand under the rows held');
  return { treeR: tree.length / perToken, truncatedR: truncated.length / perToken, A: held.length / perToken };
}

/** The Claude Code model the Source's calls run under; `CTP_TABLE` gives an id that carries "claude" 2.45 ASCII characters per token. */
export const CLAUDE_MODEL = 'claude-sonnet-4-20250514';
export const CLAUDE_ASCII_PER_TOKEN = 2.45;
/** The stock of the Source's first call, which holds nothing: the baseline the point opens at, whatever the tier. */
export const FIRST_STOCK = 42_000;

/**
 * The project under `dir` holding the file at `src/app.js`, and the Claude Code Source whose first call reads that file whole and whose second call is the first point that carries it, as the JSONL text of its rows.
 * @returns {{ project: string, file: string, source: string }}
 */
export function claudeCodeGrammarSource(dir) {
  const project = join(dir, 'proj');
  mkdirSync(join(project, 'src'), { recursive: true });
  const file = join(project, 'src', 'app.js');
  writeFileSync(file, GRAMMAR_FILE_TEXT);
  const numbered = GRAMMAR_FILE_LINES.map((line, index) => `${index + 1}\t${line}`).join('\n');
  const rows = chain([
    assistantToolUse({
      uuid: 'a1', parentUuid: null, messageId: 'm1', toolUseId: 't1', name: 'Read', input: { file_path: file }, timestamp: ts(1), model: CLAUDE_MODEL,
      usage: usage({ input: 560, output: 380, cacheRead: FIRST_STOCK - 560 }),
    }),
    toolResult({ uuid: 'r1', toolUseId: 't1', content: numbered }),
    assistantObservation({
      uuid: 'a2', messageId: 'm2', blocks: [{ type: 'text', text: 'Done.' }], timestamp: ts(2), model: CLAUDE_MODEL,
      usage: usage({ input: 560, output: 380, cacheRead: FIRST_STOCK + 3_000 - 560 }),
    }),
  ]);
  return { project, file, source: rows.map(row => `${JSON.stringify(row)}\n`).join('') };
}
