// lib/held-read.js — whether a returned line is one a call showed the model word for word: the rule the surface view's `shownOf` applies (`lib/surface-projection.js`) to the proof a call left of a line, which the read guard judges by.
// A call's proof keeps no text, only what the matcher saw of each line: the fingerprint of the file's line with its trailing space cut, and the length of the line as the model was shown it. A returned line is the same as a shown one when both agree, so a line whose text differs, or whose trailing space changed in length, is not; an entry placed under the number of the line it moved to was shown at another number, so it is no line shown at this one. What the comparison does not tell apart is the backlog item `DSH-READ-BLOCK-LOOSE-EQUALITY` (`docs/2026-09-27-dsh-plugin-deferred-minors.md`).
import { fingerprintOf, normalizeLine } from './line-align.js';
import { escapeReminder } from './system-reminder.js';
import { rowOf } from './working-tree-text.js';

/**
 * Whether one returned line is held: the `entry` of its file at its number is a fingerprinted one whose text and length agree with the line, that did not move there, and whose line the reminder frame (`escapeReminder`) does not escape, the context holding such a line, where a carrier wrote it, in the escaped text.
 * @param {{ number: number, text: string }} line
 * @param {{ fp?: number, chars: number, moved?: boolean }|undefined} entry the proof a call left of the file at `line.number`
 */
export function isLineHeld(line, entry) {
  if (escapeReminder(line.text) !== line.text) return false;
  if (entry?.fp !== fingerprintOf(normalizeLine(line.text)) || entry.moved === true) return false;
  // A line another call showed as it stands carries no row number, one the `read` tool printed carries its row.
  return entry.chars === line.text.length || entry.chars === rowOf(line).length;
}
