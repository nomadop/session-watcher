// test/helpers/grammar-fixture.js — the one JavaScript file the grammar-readiness cases make resident, and what each tier of its value is worth, written out.
// The file is read whole, so every line is attributed. Line 1 sits outside any symbol, so S leaves it out and gives each function its own group under a name line; R is the header over every row, as the body is far under its budget.
// A file counts the smaller of its estimate and the rows it holds, which are the rows of the call's result as they stand there, a separator after each number and no newline. Line 1 is a long comment, so S's estimate is under the rows held and R's, with its header, is over them: the two tiers count apart.

import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { assistantObservation, assistantToolUse, chain, toolResult, ts, usage } from './transcript-fixtures.js';

/** The file's lines, one function per group after a comment no symbol holds. */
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
 * The text each tier values the file at, under its absolute path `path`: R the header and every row, S the header and one group per function, the name line over its rows.
 * A tier's tokens are its text's characters over the model's ASCII characters per token.
 */
export function grammarTexts(path) {
  const header = `${path} (total lines: ${GRAMMAR_FILE_LINES.length})`;
  return {
    R: [header, ...[1, 2, 3, 4, 5, 6, 7].map(row)].join('\n'),
    S: [header, 'alpha (lines 2–4)', ...[2, 3, 4].map(row), 'beta (lines 5–7)', ...[5, 6, 7].map(row)].join('\n'),
  };
}

/**
 * What the file counts at each tier, in tokens, at `perToken` ASCII characters per token: R the rows held, which its header and rows stand over, and S its own text, which stands under them.
 * `separator` is what the call's result puts after each row number: a tab in a Claude Code read, `: ` in a DSH one.
 * @returns {{ R: number, S: number }}
 */
export function grammarCounts(path, perToken, separator) {
  const held = GRAMMAR_FILE_LINES.map((line, index) => `${index + 1}${separator}${line}`).join('');
  const { R, S } = grammarTexts(path);
  assert.ok(S.length < held.length && held.length < R.length, 'the estimate of S is below the rows held and that of R above them');
  return { R: held.length / perToken, S: S.length / perToken };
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
