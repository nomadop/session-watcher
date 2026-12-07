// lib/cue.js — the one writing of a cue: a text as a one-line JSON string, a tool call as its tool, outcome and argument text, and the head cue of calls that run in parallel. Takes only normalized input, text or already decoded arguments, and the width the caller owns.
import { safePrefix, safeSuffix } from './turn-history-budget.js';

/**
 * A text as one JSON string cue, so a row stays one line: its whitespace folded, then whole when within `width`, else its opening and ending, half the width each, around an ellipsis.
 * @param {string} text
 * @param {number} width
 * @returns {string}
 */
export function cueText(text, width) {
  const folded = text.replace(/\s+/gu, ' ');
  const half = width / 2;
  return JSON.stringify(folded.length <= width ? folded : `${safePrefix(folded, half)}…${safeSuffix(folded, half)}`);
}

// The string values of a decoded arguments value in order of appearance, nested ones included.
// A string as it is; a number or a boolean after `key`, the key it sits under, an array element taking its array's key; null nothing.
function valuesOf(value, key, found = []) {
  if (typeof value === 'string') found.push(value);
  else if (typeof value === 'number' || typeof value === 'boolean') found.push(key === undefined ? String(value) : `${key} ${value}`);
  else if (Array.isArray(value)) value.forEach(item => valuesOf(item, key, found));
  else if (value !== null && typeof value === 'object') Object.entries(value).forEach(([name, item]) => valuesOf(item, name, found));
  return found;
}

const outcomeOf = ({ name, failed }) => `${name} → ${failed ? 'error' : 'ok'}`;

// A call as its tool and outcome, then `: ` and `textOf` of its arguments' text; a call with no such text has no suffix.
function writeCall(call, textOf) {
  const text = valuesOf(call.args).join(' ').trim();
  return text === '' ? outcomeOf(call) : `${outcomeOf(call)}: ${textOf(text)}`;
}

/**
 * What a call is as a cue: its tool, its outcome and the text cue of its arguments' values (`valuesOf`) joined by spaces after `: `; a call with no such text has no suffix.
 * @param {{ name: string, args: unknown, failed: boolean }} call `args` is the decoded arguments value.
 * @param {number} width
 * @returns {string}
 */
export function callCueOf(call, width) {
  return writeCall(call, text => cueText(text, width));
}

/**
 * The head cue of the calls of one step: a single call by `callCueOf`, several by the parts of each call, tool, outcome and unfolded argument text, joined by `; ` and folded once as one text cue, so the cue's length does not grow with the calls.
 * @param {{ name: string, args: unknown, failed: boolean }[]} calls
 * @param {number} width
 * @returns {string}
 */
export function headCueOf(calls, width) {
  if (calls.length === 1) return callCueOf(calls[0], width);
  return cueText(calls.map(call => writeCall(call, text => text)).join('; '), width);
}
