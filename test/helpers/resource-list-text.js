// test/helpers/resource-list-text.js — a resource list a tool answers (`lib/resource-list.js`) read back as keys, so a test checks what the text names without restating its layout.
// A line is a path written from `cwd`, from `~/` (`home`) or whole, or a skill's key, and where it has a column, the column in brackets after the gap: the key is everything before the last bracketed column; a path written from a place is joined to it.

const COLUMN_AT_END = /^(.*) {2}\[(.*)\]$/u;

/** The `{ written, column? }` of one line: what it writes of the key, and the column inside its brackets. @param {string} line */
export function partsOfLine(line) {
  const match = COLUMN_AT_END.exec(line);
  return match === null ? { written: line } : { written: match[1], column: match[2] };
}

/** The `{ key, column? }` rows of a list's text. @param {string} text @param {string} [cwd] @param {string} [home] */
export function rowsOfText(text, cwd = '/repo', home = undefined) {
  return text.split('\n').map((line) => {
    const { written, column } = partsOfLine(line);
    let key = `${cwd}/${written}`;
    if (written.startsWith('/') || written.startsWith('skill:')) key = written;
    else if (written.startsWith('~/')) key = `${home}/${written.slice(2)}`;
    return { key, ...(column === undefined ? {} : { column }) };
  });
}

/** The candidates a `get_score_candidates` text lists, as `{ key, column }` rows: the lines that end in a bracketed tier, which leaves out the tier lines and the heading above them. @param {string} text @param {string} [cwd] @param {string} [home] */
export function candidateRowsOfText(text, cwd, home) {
  const listed = text.split('\n').filter(line => partsOfLine(line).column !== undefined);
  return listed.length === 0 ? [] : rowsOfText(listed.join('\n'), cwd, home);
}

/** The tiers a `get_score_candidates` text gives, by key. @param {string} text @param {string} [cwd] @param {string} [home] */
export const tiersOfText = (text, cwd, home) => Object.fromEntries(candidateRowsOfText(text, cwd, home).map(({ key, column }) => [key, column]));
