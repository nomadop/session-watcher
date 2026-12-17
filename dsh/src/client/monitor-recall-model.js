// dsh/src/client/monitor-recall-model.js — what the settlement drawer shows of recall, from the one answer both drawers read: the evidence an answer gives, the settlement the host priced from it, the cost composition, the pure recall share and the target graph on the settlement axis.
import { formatTokenCount } from '../../../public/lib/format.js';

const PERCENT = 100;
export const percentText = ratio => `${(Math.round(ratio * PERCENT * 10) / 10).toFixed(1)}%`;

/**
 * What a settlement answer is evidence of, `{ state, activity? }`: `pending` while no answer came, `unavailable` for an answer that failed and `ready` for one that came, whose `activity` is the recall activity of the segment, absent where the segment holds no committed seal.
 * `result` is a resource's or the one-shot read's result.
 */
export function evidenceOf(result) {
  if (result === null || result === undefined) return { state: 'pending' };
  if (result.kind !== 'ready') return { state: 'unavailable' };
  return { state: 'ready', activity: result.value?.activity };
}

const hasFigures = settlement => settlement.rows.some(row => row.saved !== null);

/**
 * The settlement a drawer shows, `{ base, evidence, report, priced, adjusted, curve, response, status }`, from the answer the host priced (its `base`, `report`, `curve` and `status`) and, where none is there, from `listed`, the list's settlement of a closed segment (the current drawer has none).
 * A ready answer is read whole: `base` is its own, never `listed`, so figures of another cut are not shown beside its evidence, and `priced` is its `status.priced`. `adjusted` is whether the host adjusted the settlement by the recall evidence, which needs figures to adjust and the segment's activity; `report` is then the answer's report and `curve` its curve, and where the answer says there is no recall to adjust by (`report.recall` is `null`) `report` is `base` itself, which the pages read as a report with no correction. Where `adjusted` is false `report` is `base` and `curve` null, so no page can draw an unadjusted curve.
 * Without a ready answer `base` is `listed`, null where there is none, and `priced` is whether it has figures; `status` and `response` are null.
 */
export function settlementViewOf(listed, result) {
  const evidence = evidenceOf(result);
  const answer = result?.kind === 'ready' ? result.value : undefined;
  if (answer === undefined) {
    const base = listed ?? null;
    return {
      base, evidence, report: base, priced: base !== null && hasFigures(base), adjusted: false, curve: null, response: null, status: null,
    };
  }
  const { base, status } = answer;
  const adjusted = status.priced && answer.report !== null;
  return {
    base,
    evidence,
    report: adjusted && answer.report.recall !== null ? answer.report : base,
    priced: status.priced,
    adjusted,
    curve: adjusted ? answer.curve : null,
    response: answer,
    status,
  };
}

/**
 * The cost composition of a report, `{ total, items }`: the summary calls and the cache rebuilds of the priced compactions, and what the recall costs beyond the rebuild already counted: the pure requests' own price and the write premium of the copies they and other requests return; each item is `{ key, value, text, share, percent }`, `value` the unrounded figure, `text` the whole number shown and `share` and `percent` its share of the report's cost, null where that cost is no trusted total.
 * Without evidence the recall item and the total are none and no share is given: the compactions' own cost is not the report's. The shown total is the rounded cost and the summary is what is left of it after the other two, so the whole numbers add up.
 * A report that is partial lacks adjustment evidence, so its cost is a subtotal and no total to give shares of: the figures stand, the shares do not.
 * `adjusted` is whether the report is adjusted by evidence of recall (`settlementViewOf`'s).
 */
export function compositionOf(report, adjusted) {
  const known = report.rows.filter(row => row.saved !== null);
  const rebuild = known.reduce((sum, row) => sum + row.costRebuild, 0);
  const summary = known.reduce((sum, row) => sum + row.cost - row.costRebuild, 0);
  const recall = adjusted ? (report.recall?.requests ?? 0) - (report.recall?.overlap ?? 0) + (report.recall?.writes ?? 0) : null;
  const total = adjusted ? report.cost : null;
  const trusted = adjusted && Number.isFinite(total) && total > 0 && !report.recall?.partial;
  const shown = { rebuild: Math.round(rebuild), recall: recall === null ? null : Math.round(recall) };
  shown.summary = total === null ? Math.round(summary) : Math.round(total) - shown.rebuild - shown.recall;
  const item = (key, value) => ({
    key,
    value,
    text: value === null ? null : formatTokenCount(shown[key]),
    share: value === null || !trusted ? null : value / total,
    percent: value === null || !trusted ? null : percentText(value / total),
  });
  return {
    total: total === null ? null : { value: total, text: formatTokenCount(Math.round(total)) },
    items: [item('summary', summary), item('rebuild', rebuild), item('recall', recall)],
  };
}

/**
 * The share of pure recall steps among the judged steps after the first seal, `{ pure, judged, percent }`, null unless the evidence is ready with an activity, proves the axis covered and judges at least one step: it is then 0% only for a segment confirmed to hold no pure step.
 */
export function shareOf(evidence) {
  if (evidence.state !== 'ready' || evidence.activity === undefined) return null;
  const { covered, judged, pure } = evidence.activity;
  return covered && judged > 0 ? { pure, judged, percent: percentText(pure / judged) } : null;
}

// ── The target graph ─────────────────────────────────────────────────────────

// The graph's margin and least plot width, in pixels, and the width of a zone label as estimated from its characters.
const PAD = 12;
const PLOT_WIDTH_MIN = 150;
const CHAR_PX = 6.2;
const LABEL_PAD = 6;
const round1 = value => Math.round(value * 10) / 10;

const NAME_KEYS = {
  'user/message': 'user', 'assistant/message': 'assistant', 'tool/result': 'toolResult', 'tool/call': 'toolCall', 'system/message': 'system', 'developer/message': 'developer',
};
// The name of an event type; a type with no name is its own.
const nameOf = (type, t) => (Object.hasOwn(NAME_KEYS, type) ? t(`monitor.recall.name.${NAME_KEYS[type]}`) : type);

/** The `at` of the call of `series` that is the request `read` names and has a stock to draw, null where the chart has none: a read links to its own call, never to the nearest. */
export function linkOf(read, series) {
  return series?.calls.find(call => call.seq === read.seq && call.stock !== null)?.at ?? null;
}

/**
 * The graph of the targets on the settlement axis, or null without ready evidence that holds an activity or a compaction to take the axis from. The axis is the report's steps and its lines the seals of every compaction row, so the number of seals is the segment's; `#0` is the band before the first.
 * `{ count, repeated, width, plotLeft, plotWidth, seals, zero, zones, rows }`: `seals` are `{ ordinal, at, x }`, `zero` the band `{ x0, x1, label }`, `zones` the labels `{ label, x }` that the seals leave room for.
 * A row is `{ key, kind, name, title, count, ring, dots, label }` and its `kind` is `event` (an original event, `seq` and `type` besides, the key its seq), `file` or `skill` (a resource the activity's `pruned` rows name, read back after the seal that pruned it; `carrier`, `index`, `ordinal` and `at` of the seal besides, `lines` the pruned line numbers for a file and the key `file:{carrier}:{index}` or `skill:{carrier}:{index}`, so that an event and a carrier of one number are two rows). The event rows come first, in the activity's order, then the pruned rows in the order the activity gives them.
 * `ring` is the mark of the original `{ at, x, zero }`: an event's step on the axis, null where the answer gives no landing, and for a pruned row the line of its seal, never the band of `#0`. `dots` are the reads `{ at, seq, x, call }`, one dot for the reads of one step, `call` the `linkOf` of the read, and `count` is their number. `repeated` counts the rows read in the steps of more than one zone. A pruned row of a seal the report does not hold is no row.
 * `view` is `settlementViewOf`'s, `series` `seriesOf`'s or null, `t` the translate.
 */
export function targetGraphOf({ evidence, report }, series, width, t) {
  if (evidence.state !== 'ready' || evidence.activity === undefined || report === null || report.rows.length === 0) return null;
  const plotWidth = Math.max(PLOT_WIDTH_MIN, width - 2 * PAD);
  const span = Math.max(1, report.steps);
  const stepX = step => round1(PAD + Math.max(step - 0.5, 0) / span * plotWidth);
  const lineX = step => round1(PAD + Math.min(step, span) / span * plotWidth);
  const seals = report.rows.map(row => ({ ordinal: row.ordinal, at: row.sealAt, x: lineX(row.sealAt) })).sort((a, b) => a.at - b.at);
  const firstEnd = seals[0]?.at ?? 0;
  const zoneOf = at => seals.filter(seal => seal.at < at).length;
  const zones = [];
  for (const zone of [{ label: '#0', x: PAD }, ...seals.map(seal => ({ label: `#${seal.ordinal}`, x: seal.x }))]) {
    const last = zones.at(-1);
    if (last === undefined || zone.x - last.x >= last.label.length * CHAR_PX + LABEL_PAD) zones.push(zone);
  }
  const dotsOf = (reads) => {
    const steps = new Map();
    for (const read of reads) if (!steps.has(read.at)) steps.set(read.at, { at: read.at, seq: read.seq, x: stepX(read.at), call: linkOf(read, series) });
    return [...steps.values()];
  };
  const events = evidence.activity.targets.map((target) => {
    const name = nameOf(target.type, t);
    const dots = dotsOf(target.reads);
    return {
      key: target.seq,
      kind: 'event',
      seq: target.seq,
      type: target.type,
      name,
      title: t('monitor.recall.title', { seq: target.seq, name }),
      count: dots.length,
      ring: target.at === null ? null : { at: target.at, x: stepX(target.at), zero: target.at <= firstEnd },
      dots,
      label: t('monitor.recall.row.label', { seq: target.seq, name, count: dots.length }),
    };
  });
  const pruned = (evidence.activity.pruned ?? []).flatMap((each) => {
    const ordinal = report.rows.find(row => row.id === each.attempt)?.ordinal;
    const seal = seals.find(line => line.ordinal === ordinal);
    if (seal === undefined) return [];
    const isFile = each.kind === 'file';
    const name = isFile ? each.path : each.name;
    const dots = dotsOf(each.reads);
    const params = isFile ? { path: name, ordinal } : { name, ordinal };
    return [{
      key: `${each.kind}:${each.carrier}:${each.index}`,
      kind: each.kind,
      name,
      carrier: each.carrier,
      index: each.index,
      ordinal,
      at: seal.at,
      ...(isFile ? { lines: each.lines } : {}),
      count: dots.length,
      ring: { at: seal.at, x: seal.x, zero: false },
      dots,
      label: t(`monitor.recall.row.label.${each.kind}`, { ...params, count: dots.length }),
      title: t(`monitor.recall.title.${each.kind}`, params),
    }];
  });
  const rows = [...events, ...pruned];
  const repeated = rows.filter(row => new Set(row.dots.map(dot => zoneOf(dot.at))).size > 1).length;
  return {
    count: rows.length, repeated, width: plotWidth + 2 * PAD, plotLeft: PAD, plotWidth, seals,
    zero: { x0: PAD, x1: lineX(firstEnd), label: '#0' }, zones, rows,
  };
}

/** The row of `graph` that `key` names, undefined where it names none: a key is an event row's seq or a pruned row's `file:{carrier}:{index}` or `skill:{carrier}:{index}`, and a seq never stands for a carrier of the same number. */
export const rowOf = (graph, key) => graph?.rows.find(row => row.key === key);

/**
 * What the panel of a chosen row says, `{ seq, title, landing, reads }`, or null for a key that is no row of the graph; `seq` is the key, an event's seq or a pruned row's key. `landing` is where the original stands (the step, and the zone it lies in) or that no evidence says, or, for a pruned row, the seal that pruned it and its step; `reads` the steps that read it, each with the `call` of the stock chart it links to.
 * A file row also has `lines: { label, numbers }`, the pruned lines its reads read back, whose text is the host's to give (`settlementPruned`); an event and a skill have none.
 */
export function selectionOf(graph, seq, t) {
  const row = rowOf(graph, seq);
  if (row === undefined) return null;
  const reads = row.dots.map(({ at, call }) => ({ at, label: t('monitor.recall.read', { at }), call }));
  if (row.kind !== 'event') {
    return {
      seq, title: row.title, landing: t('monitor.recall.landing.sealed', { ordinal: row.ordinal, at: row.at }), reads, ...(row.kind === 'file' ? { lines: { label: t('monitor.recall.lines'), numbers: row.lines } } : {}),
    };
  }
  let landing = t('monitor.recall.landing.unknown');
  if (row.ring !== null) {
    const { at } = row.ring;
    const zone = graph.seals.filter(seal => seal.at < at).length;
    landing = row.ring.zero ? t('monitor.recall.landing.zero', { at }) : t('monitor.recall.landing.at', { at, zone: graph.seals[zone - 1].ordinal });
  }
  return { seq, title: row.title, landing, reads };
}

/**
 * The text a chosen file row shows of the lines the host answered, `[{ number, text }]`: one line each as its number, padded to the widest, and the text; null for none, which there is nothing to expand of.
 */
export function linesTextOf(lines) {
  if (!Array.isArray(lines) || lines.length === 0) return null;
  const width = Math.max(...lines.map(({ number }) => String(number).length));
  return lines.map(({ number, text }) => `${String(number).padStart(width)}  ${text}`).join('\n');
}

/** The first `limit` characters of `text` and how many it leaves out, cut between characters; null for a text that is none or empty, which there is nothing to expand of. */
export function excerptOf(text, limit) {
  if (typeof text !== 'string' || text === '') return null;
  if (text.length <= limit) return { text, hidden: 0 };
  let end = 0;
  let kept = 0;
  for (const character of text) {
    if (kept === limit) break;
    end += character.length;
    kept += 1;
  }
  let hidden = 0;
  for (const _ of text.slice(end)) hidden += 1;
  return { text: text.slice(0, end), hidden };
}
