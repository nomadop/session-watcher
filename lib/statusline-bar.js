// lib/statusline-bar.js — the status line Claude Code's Mod draws from the owner's reading: bars with their numbers inside them, or without
// colour, where a bar's ground would not show, the plain line of `lib/statusline-format.js`.
// Pure data in, pure data out: each line is a list of runs `{ text, color?, backgroundColor?, bold? }`, the link run also carrying `href`.
// The Mod's bundle holds this module, so it imports no `node:*`.

import { BR_AMBER, BR_RED, uAtBr, uLeftAtBr } from './bill-regret.js';
import { formatK, formatStatusText, renderBr, renderDelta } from './statusline-format.js';

const U_CELLS = 12;
const WALLET_CELLS = 10;
const LB_CELLS = 14;
// The u axis ends this far past the red zone's left edge, as the DSH dock's `TRACK_SPAN` has it.
const U_SPAN = 1.25;
// The alert count's cap: one digit.
const LAPS_CAP = 9;
const ZONES = ['white', 'green', 'amber', 'red'];

const ground = (backgroundColor, color, bold = true) => ({ backgroundColor, color, bold });
const lit = colours => colours.map(colour => ground(colour, '#ffffff'));

// By lamp zone: the lit and unlit u bar and the zone's text colour. L/B is grey alone: the lamp's colours mean state.
const PALETTES = {
  dark: {
    lit: lit(['#6e6e6e', '#2e7d46', '#97700a', '#a83a42']),
    dim: ['#353535', '#1d3526', '#3a2f12', '#3c1d20'].map(colour => ground(colour, '#ffffff')),
    track: ground('#2e2e2e', '#ffffff'),
    base: ground('#6b6b6b', '#ffffff'),
    work: ground('#333333', '#a8a8a8', false),
    text: ['#9a9a9a', '#3fae66', '#cc9a1a', '#e5606a'],
    muted: '#777777',
    link: '#4c96f0',
  },
  light: {
    lit: lit(['#808080', '#2e7d46', '#8a6608', '#a83a42']),
    dim: ['#e2e2e2', '#d9ebde', '#f1e7ca', '#f2dcdf'].map(colour => ground(colour, '#333333')),
    track: ground('#e2e2e2', '#333333'),
    base: ground('#b4b4b4', '#111111'),
    work: ground('#e6e6e6', '#666666', false),
    text: ['#777777', '#23753c', '#8a6408', '#b3333d'],
    muted: '#999999',
    link: '#1a5fc4',
  },
};

/**
 * Whether Claude Code's theme setting draws on a light ground: the light themes by name, and `auto` by the background the terminal states in
 * `COLORFGBG` (`foreground;background`, an ANSI colour index). Dark wherever neither says light.
 */
export function lightThemeOf(theme, colorfgbg) {
  if (theme !== 'auto') return String(theme).startsWith('light');
  const background = Number(String(colorfgbg).split(';').at(-1));
  return background === 7 || (background >= 9 && background <= 15);
}

const sameLook = (a, b) => a.color === b.color && a.backgroundColor === b.backgroundColor && a.bold === b.bold;

/**
 * A bar of `width` cells with numbers inside it. `segments`, `{ to, ...look }` in ascending `to` (a fraction of the bar), colour the cells;
 * each of `labels`, `{ at, text }`, stands left of the position `at` where it fits there and right of it otherwise, the whole number in the
 * text colour and weight of the cell it starts in, each cell keeping its ground. Answers the runs of equal look.
 */
export function inlineBar({ width, segments, labels }) {
  const cells = Array.from({ length: width }, (_, i) => {
    const { to, ...look } = segments.find(segment => i < Math.round(segment.to * width)) ?? segments.at(-1);
    return { ...look, text: ' ' };
  });
  for (const { at, text } of labels) {
    const position = Math.round(at * width);
    const start = position >= text.length ? position - text.length : position;
    const { color, bold } = cells[start];
    [...text].forEach((char, i) => { Object.assign(cells[start + i], { text: char, color, bold }); });
  }
  const runs = [];
  for (const cell of cells) {
    if (runs.length > 0 && sameLook(runs.at(-1), cell)) runs.at(-1).text += cell.text;
    else runs.push({ ...cell });
  }
  return runs;
}

// The causal position on its own axis, lit up to where it stands, each zone between the roots `lampZone` reads. Where mf gives no root
// (a segment's first stamped call) the bar is a plain track.
function uBar({ u, mf }, palette) {
  const end = U_SPAN * uAtBr(mf, BR_RED);
  const at = Number.isFinite(u) ? Math.min(u / end, 1) : 0;
  let segments = [{ to: 1, ...palette.track }];
  if (Number.isFinite(end)) {
    const ends = [uLeftAtBr(mf, BR_AMBER), uAtBr(mf, BR_AMBER), uAtBr(mf, BR_RED), end].map(x => x / end);
    segments = ends.flatMap((to, zone) => {
      const from = zone === 0 ? 0 : ends[zone - 1];
      return [
        ...(at > from ? [{ to: Math.min(to, at), ...palette.lit[zone] }] : []),
        ...(at < to ? [{ to, ...palette.dim[zone] }] : []),
      ];
    });
  }
  return inlineBar({ width: U_CELLS, segments, labels: Number.isFinite(u) ? [{ at, text: u.toFixed(1) }] : [] });
}

// The wallet clock's phase in the lamp's colour; an inactive clock holds the track empty.
function walletBar({ phase }, zone, palette) {
  const at = Math.min(0.999999, Math.max(0, phase ?? 0));
  const text = phase === null ? '--%' : `${Math.floor(at * 100)}%`;
  return inlineBar({ width: WALLET_CELLS, segments: [{ to: at, ...palette.lit[zone] }, { to: 1, ...palette.track }], labels: [{ at, text }] });
}

// The alerts of this segment's wallet clock, red where the DSH dock's badge is highlighted.
function lapCount({ laps, hot }, palette) {
  const text = `+${Math.min(laps, LAPS_CAP)}`;
  if (hot) return { text, color: palette.text[3] };
  return laps > 0 ? { text } : { text, color: palette.muted };
}

// The baseline's share of the stock: B at the left end, L at the right. The baseline keeps one cell however small its share.
function stockBar({ L, B }, palette) {
  return inlineBar({
    width: LB_CELLS, segments: [{ to: Math.max(1 / LB_CELLS, Math.min(1, B / L)), ...palette.base }, { to: 1, ...palette.work }],
    labels: [{ at: 0, text: formatK(B) }, { at: 1, text: formatK(L) }],
  });
}

// What a bar measures, told by a mark before it in the terminal's own text colour: the position `➤`, the wallet clock `◷`, the stock `≣`. Each is one cell wide.
const marked = (mark, bar) => [{ text: `${mark} ` }, ...bar];

const spaced = groups => groups.flatMap((group, i) => (i === 0 ? group : [{ text: ' ' }, ...group]));

/**
 * The status line of the owner's `reading` (`statusDigest` of `lib/wire.js` with `mf`, the wallet clock's `laps` and `hot`, and the
 * dashboard's `port`): the u bar, br, the wallet bar, the alert count, the L/B bar, Δ and the dashboard link, and a reminder as a second
 * line. A measuring reading has the notice and the link alone. Where `color` is false, the lines of `formatStatusText` instead.
 */
export function statusLineRuns(reading, { light, color = true }) {
  if (!color) return formatStatusText(reading, reading.port).split('\n').map(text => [{ text }]);
  const palette = light ? PALETTES.light : PALETTES.dark;
  const { port } = reading;
  const link = port === null ? [] : [[{ text: `:${port}`, href: `http://127.0.0.1:${port}`, color: palette.link }]];
  if (!reading.reliable) return [spaced([[{ text: 'measuring…', color: palette.muted }], ...link])];
  const zone = ZONES.indexOf(reading.lamp);
  const line = spaced([
    marked('➤', uBar(reading, palette)),
    [{ text: renderBr(reading.br), color: palette.text[zone] }],
    marked('◷', walletBar(reading, zone, palette)),
    [lapCount(reading, palette)],
    marked('≣', stockBar(reading, palette)),
    [{ text: renderDelta(reading.gEma).trimEnd() }],
    ...link,
  ]);
  return reading.alert === null ? [line] : [line, [{ text: `↻ ${reading.alert}` }]];
}
