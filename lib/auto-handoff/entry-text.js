// lib/auto-handoff/entry-text.js — the text of the auto handoff's entry, which each host makes from the `AUTO.md` it reads beside its own
// `sw-handoff` skill.

/**
 * The entry's text: the body of `AUTO.md` behind `directory`, the absolute path of the directory the file is in, which the instructions'
 * relative resources (`NOTES.md`, `SUMMARY.md`) resolve against.
 *
 * @param {{ directory: string, body: string }} file
 * @returns {string}
 */
export function entryTextOf({ directory, body }) {
  return [`Base directory for this handoff: ${directory}`, 'Resolve the relative paths below against the base directory before using them.', '', body.trim()].join('\n');
}
