// lib/line-clip.js — clips attributed lines to a soft token budget and returns them as display rows, with the numbers of
// the lines the rows show.
//
// A line carries its `number` (the label shown, the disk's) and its `position` (default the number; what
// adjacency is judged by, so a caller whose labels and logical positions differ states both). The rows are
// `N: text`, a gap row where positions are not consecutive, and an omission marker where the middle of the body
// is cut. A line is shown whole or not at all. The budget bounds the body only, and is soft: the first and the last
// line are kept whatever it is, and lines are then taken in from both ends alternately while the rows are still under
// it, so the line that carries them past it stays. `lead` lines, which the caller needs shown whatever the budget
// cuts, are added outside it.

export const GAP_ROW = '--';
export const omittedRow = count => `(… ${count} lines omitted)`;

const isBlank = line => line.text.trim() === '';
const positionOf = line => line.position ?? line.number;

function trimBlank(lines) {
  let start = 0;
  let end = lines.length;
  while (start < end && isBlank(lines[start])) start++;
  while (end > start && isBlank(lines[end - 1])) end--;
  return lines.slice(start, end);
}

// A gap row stands wherever the logical position jumps between two shown lines; an omission marker, when
// `count` is positive, stands before shown line `at` and already says the lines are not adjacent.
function rowsOf(lines, { at = 0, count = 0 } = {}) {
  const rows = [];
  for (let i = 0; i <= lines.length; i++) {
    const marked = i === at && count > 0;
    if (marked) rows.push(omittedRow(count));
    if (i === lines.length) break;
    if (i > 0 && !marked && positionOf(lines[i]) !== positionOf(lines[i - 1]) + 1) rows.push(GAP_ROW);
    rows.push(`${lines[i].number}: ${lines[i].text}`);
  }
  return rows;
}

// Clips the body to `budget`, answering the rows and the lines they show. The cost of a rendering is
// `tokensOf` over the whole text, each row with its newline, and every candidate is priced that way: a sum
// of per-line prices need not equal the price of the text they make up.
function clipBody(lines, budget, tokensOf) {
  const costOf = rows => tokensOf(rows.map(row => `${row}\n`).join(''));
  const all = rowsOf(lines);
  if (lines.length < 3 || costOf(all) <= budget) return { rows: all, shown: lines };

  const rowsWith = (head, tail) => rowsOf([...lines.slice(0, head), ...lines.slice(lines.length - tail)], {
    at: head,
    count: lines.length - head - tail,
  });
  let head = 1;
  let tail = 1;
  let rows = rowsWith(head, tail);
  for (let takeHead = true; costOf(rows) < budget && head + tail < lines.length; takeHead = !takeHead) {
    if (takeHead) head++;
    else tail++;
    rows = rowsWith(head, tail);
  }
  return { rows, shown: [...lines.slice(0, head), ...lines.slice(lines.length - tail)] };
}

/**
 * @returns {{ rows: string[], shown: number[] }} the display rows, and the numbers of the lines they show: the `lead` lines
 *   the clip does not show, then the body lines it does.
 */
export function clipLines(lines, { budget, tokensOf, lead = [] }) {
  const body = trimBlank(lines);
  const { rows, shown } = clipBody(body, budget, tokensOf);
  const shownNumbers = new Set(shown.map(line => line.number));
  const missing = lead.filter(line => !shownNumbers.has(line.number));
  const head = rowsOf(missing);
  // Whatever the clip shows, it starts at the first body line: either that line or the marker standing for it.
  const apart = missing.length > 0 && rows.length > 0
    && positionOf(body[0]) !== positionOf(missing[missing.length - 1]) + 1;
  return {
    rows: [...head, ...(apart ? [GAP_ROW] : []), ...rows],
    shown: [...missing, ...shown].map(line => line.number),
  };
}
