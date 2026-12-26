// The plain-text status line of a reading (`statusDigest` of `lib/wire.js`), its level and zone told in characters: what `/api/status?fmt=line`,
// the replay CLI and a Claude Code terminal without colour show. And the field formatters `lib/statusline-bar.js` draws its bars with.
// Pure render, no DOM/IO, no `node:*` import. Runs under `node --test`.

// The meter's bar cells. Shared so the empty bar the inactive branch prints stays the width of the
// filled one it stands in for.
const BAR_WIDTH = 10;

// ── Model tag (unchanged) ──────────────────────────────────────────────────────────────────────────
export const tagOf = (model) => {
  const m = model || "";
  return m ? m.match(/opus|sonnet|haiku|deepseek/i)?.[0] || m : "model";
};

// ── Compact number formatter ───────────────────────────────────────────────────────────────────────
export const formatK = (n) => {
  if (!Number.isFinite(n)) return "—";
  if (n >= 1000) return (n / 1000).toFixed(0) + "k";
  return String(n);
};

// ── The lamp's zone as emoji ───────────────────────────────────────────────────────────────────────
const LAMP_EMOJI = { white: "⚪", green: "🟢", amber: "🟡", red: "🔴" };

// ── renderBr: br decimal → fixed-width display string ─────────────────────────────────────────────
export function renderBr(br) {
  if (!Number.isFinite(br) || br < 0) return "b---%";
  const pct = Math.floor(br * 100);
  if (pct > 99) return "b+99%";
  return `b+${String(pct).padStart(2, '0')}%`;
}

// ── renderMeterV3: BAR_WIDTH bar cells + padded percent ───────────────────────────────────────────
// Total visual: `▓▓▓▓▓▓░░░░63%` — the bar abuts the percent, right-padded to a fixed field.
// The clamp bounds an out-of-range phase and passes NaN through. Upstream, `validateLedgerState`
// admits only a finite phase in [0, 1) and `validateRateLampSample` only finite increments.
export function renderMeterV3(walletPhase) {
  const phase = Math.min(0.999999, Math.max(0, walletPhase ?? 0));
  const pct = Math.floor(phase * 100);
  const filled = Math.floor(phase * BAR_WIDTH);
  const bar = "▓".repeat(filled) + "░".repeat(BAR_WIDTH - filled);
  return `${bar}${(pct + '%').padEnd(3)}`;
}

// ── renderBackstopProgress: the wallet clock's phase, rendered by renderMeterV3's own bar+percent ──
// A null phase, the clock inactive (no reliable merge or no matching ledger) → the same bar, held empty, with the percent slot blanked
// rather than showing a stale or fabricated phase.
export function renderBackstopProgress(phase) {
  if (phase === null) return `${"░".repeat(BAR_WIDTH)}--%`;
  return renderMeterV3(phase);
}

// ── renderU: the stamped causal u; never derived from the instantaneous read ──────────────────────
export function renderU(rl) {
  const u = rl?.u;
  if (!Number.isFinite(u)) return "u---";
  return `u${u.toFixed(1)}`;
}

// ── renderDelta: g_ema only; no kAvg fallback (v3 anchors delta to g_ema from fold stream B) ──────
export function renderDelta(gEma) {
  const d = Number.isFinite(gEma) && gEma >= 1 ? gEma : null;
  if (d === null) return 'Δ----';
  let val;
  if (d >= 1000) {
    const k = d / 1000;
    val = k >= 100 ? `${Math.min(Math.round(k), 999)}k` : `${k.toFixed(1)}k`;
  } else {
    val = String(Math.round(d));
  }
  return (`Δ${val}`).padEnd(5);
}

// ── renderLB: L and B (baseline) as compact numbers; "b" prefix denotes B denominator ────────────
export function renderLB(L, B) {
  return (`L${formatK(L)}/b${formatK(B)}`).padEnd(11);
}

// ── formatLine: the line of a reading, a wallet reminder on a second one ──────────────────────────
export function formatLine(reading) {
  if (!reading.reliable) {
    // v3: no calibrating carousel — a neutral measuring line until B>0 and g anchored.
    return `⚪ measuring… · ${tagOf(reading.model)}`;
  }
  const lamp = LAMP_EMOJI[reading.lamp];
  const meter = renderBackstopProgress(reading.phase);
  const br = renderBr(reading.br);
  const u = renderU(reading);
  const delta = renderDelta(reading.gEma);
  const lb = renderLB(reading.L, reading.B);
  const tag = tagOf(reading.model);
  let line = `${lamp} ${meter} · ${br} ${u} · ${delta} ${lb} · ${tag}`;
  if (reading.alert) line += `\n↻ ${reading.alert}`;
  return line;
}

/** `formatLine` with the URL of the Dashboard at `port`, null for none, at the end of its first line. */
export function formatStatusText(reading, port) {
  const [first, ...rest] = formatLine(reading).split('\n');
  return [port ? `${first} http://127.0.0.1:${port}` : first, ...rest].join('\n');
}

// ── Test reset helpers ────────────────────────────────────────────────────────────────────────────
export function _resetRenderState() {
  // no stateful render state remains (perTurnBillCount removed in v3)
}
