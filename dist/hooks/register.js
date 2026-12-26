// lib/auto-handoff/capability.js
var CONTINUE = Object.freeze({ AUTO: "auto", NONE: "none" });
var autoHandoffEnabled = (settings, runtime) => settings?.autoHandoff === true && runtime.continue === CONTINUE.AUTO;

// lib/auto-handoff/delivery.js
async function continueAtStop({ order, token, signal, enabled: enabled2, load, stillReady, commit, continueInto, bound, followup }) {
  if (order !== "commit-first" && order !== "switch-first") throw new TypeError(`unknown delivery order: ${order}`);
  const loaded = await load({ token, signal });
  if (signal.aborted) return { kind: "cancelled" };
  if (loaded.failed) return { kind: "failed", reason: loaded.failed.reason };
  if (!enabled2()) return { kind: "off" };
  if (!stillReady({ token })) return { kind: "unready" };
  let outcome;
  if (order === "commit-first") {
    const delivery = await commit({ token, revision: loaded.revision });
    if (delivery.failed) return { kind: "failed", reason: delivery.failed.reason };
    outcome = await continueInto({ token });
    if (outcome.kind !== "continued") return outcome;
  } else {
    outcome = await continueInto({ token, messages: loaded.messages });
    if (outcome.kind !== "continued") return outcome;
    const { sessionId } = outcome;
    const binding = await bound({ token, sessionId });
    if (binding.failed) return { kind: "partial", sessionId, reason: binding.failed.reason };
    const delivery = await commit({ token, revision: loaded.revision, sessionId });
    if (delivery.failed) return { kind: "partial", sessionId, reason: delivery.failed.reason };
  }
  await followup([...loaded.messages, loaded.tail]);
  return outcome;
}
var CONTINUE_REFUSAL = Object.freeze({ NO_HANDOFF: "no-handoff", STALE_HANDOFF: "stale-handoff" });
var CONTINUE_REFUSAL_TEXT = Object.freeze({
  [CONTINUE_REFUSAL.NO_HANDOFF]: "No handoff has been prepared in this session. Run the sw-handoff skill first.",
  [CONTINUE_REFUSAL.STALE_HANDOFF]: "The last handoff was prepared before the session's latest context reset. Run the sw-handoff skill again."
});

// lib/constants.js
var SHORT_CACHE_TTL = "5m";
var LONG_CACHE_TTL = "1h";
var DEFAULT_CACHE_TTL = SHORT_CACHE_TTL;
var PROMPT_CACHE_IDLE_TTL_TABLE = [
  { match: /deepseek/i, ttlMs: { short: 23.5 * 60 * 6e4, long: 23.5 * 60 * 6e4 } },
  { match: /claude|opus|sonnet|haiku|fable/i, ttlMs: { short: 4.5 * 6e4, long: 54 * 6e4 } },
  { match: /gpt|luna|terra|sol|astra/i, ttlMs: { short: 27 * 6e4, long: 11.5 * 60 * 6e4 } }
];
var C_RATIO_TABLE = [
  // A keyed row prices its longer lifetime's cache write above its DEFAULT_CACHE_TTL one — equal entries do
  // not express invariance, a scalar row does, and a provider whose price does not move with the lifetime
  // takes one.
  // The quotient divides out the base input price, so one row covers every model a provider bills at the same
  // cache-write and cache-read multipliers, however far apart their absolute prices are; a model earns a row of
  // its own only where one of those multipliers differs. The lookup takes the first match, so such a row
  // precedes the broader one whose pattern also matches its ids.
  { match: /fable.?5.?(1|2)/i, ratio: { [DEFAULT_CACHE_TTL]: 50, [LONG_CACHE_TTL]: 80 } },
  { match: /(opus|sonnet).?5.?(5|6)/i, ratio: { [DEFAULT_CACHE_TTL]: 25, [LONG_CACHE_TTL]: 40 } },
  { match: /claude|opus|sonnet|haiku|fable/i, ratio: { [DEFAULT_CACHE_TTL]: 12.5, [LONG_CACHE_TTL]: 20 } },
  { match: /6.?(1|2|3).?(sol|terra|astra)/i, ratio: { [DEFAULT_CACHE_TTL]: 25, [LONG_CACHE_TTL]: 50 } },
  { match: /deepseek.*pro/i, ratio: 30 },
  { match: /deepseek/i, ratio: 50 }
];
var CHECKPOINT_WAIT_MS = 500;
var RECALL_SHARE_HALF_LIFE = 32;
var RECALL_SHARE_ALPHA = 1 - 2 ** (-1 / RECALL_SHARE_HALF_LIFE);
var HANDOFF_TASK_PREVIEW_CHARS = 200;
var ATTRIBUTION_LIMITS = {
  candidates: 64,
  fileBytes: 16e6,
  sideChars: 1e5,
  decodeDepth: 6,
  alignCells: 4e6,
  evidenceFloor: 3
};
var FILE_FILL_THRESHOLDS = Object.freeze({ R: 72, S: 360, B: 900 });
var C_CUE_TEXT_CHARS = 60;
var SLOT_CUE_CHARS = C_CUE_TEXT_CHARS;
var SLOT_SEGMENTATION = Object.freeze({
  naturalLengths: Object.freeze({ user: 6, hostStop: 12, distinct: 18, indistinct: 24 }),
  lookbackShare: 0.5,
  cueChars: SLOT_CUE_CHARS
});

// lib/auto-handoff/load-plan.js
var LOAD_COMMAND_DESCRIPTION = "Load a handoff into the session";
var loadedSummaryOf = (token, { reads, files, skipped }) => `Loaded handoff ${token}: ${reads} reads over ${files} files, ${skipped} skipped.`;
var loadRuleOf = (keptFiles) => keptFiles ? "Do not load the handoff or read those lines again; where a file's text says part of a range was cut, read the rest as it says." : "Do not load the handoff again.";
var NOT_FRESH = "/sw-load runs only in a new session; this one has already started a turn. Open a new session of this workspace and run it there.";
var BLOCK_CHARS = ATTRIBUTION_LIMITS.sideChars - 1;

// lib/harness/claude-code/capability.js
var ccRuntimeOf = ({ isInteractive }) => ({ continue: isInteractive === true ? CONTINUE.AUTO : CONTINUE.NONE });

// .claude-plugin/plugin.json
var plugin_default = {
  name: "session-watcher",
  description: "Stands watch over a long-running Claude Code session: says when the context costs more to carry than to rebuild, and hands off, by command or automatically, without rewriting it.",
  version: "0.14.2",
  author: {
    name: "nomad"
  },
  homepage: "https://github.com/nomadop/session-watcher",
  repository: "https://github.com/nomadop/session-watcher",
  license: "MIT",
  engines: {
    "claude-code": ">=2.1.336"
  },
  userConfig: {
    autoHandoff: {
      type: "boolean",
      title: "Automatic handoff",
      description: "After a reminder about the cost of carrying old context, the model decides whether to hand off; after a handoff, work continues in a new session with a leaner context. Works in the terminal. Makes extra model calls and keeps periodic calibration on. The handoff strategy is still being refined. Feedback is welcome.",
      default: false
    },
    bucketScoreCalibration: {
      type: "boolean",
      title: "Calibrate measurement periodically",
      description: "Periodically calibrates which files and skills a handoff or restart keeps, based on the session's current task. Makes extra model calls.",
      default: true
    },
    reminderCadence: {
      type: "string",
      title: "Reminder cadence",
      description: "How often you get reminders about the cost of older context. More aggressive means earlier, more frequent reminders; more conservative means later reminders.",
      options: ["Most aggressive", "Aggressive", "Balanced", "Conservative", "Most conservative"],
      default: "Balanced"
    }
  },
  keywords: [
    "claude-code",
    "long-running-sessions",
    "context-management",
    "session-handoff",
    "context-cost",
    "dashboard",
    "statusline",
    "mcp"
  ]
};

// lib/plugin-id.js
var PLUGIN_ID = plugin_default.name;

// lib/harness/claude-code/markers.js
var ENTRY_NOTE = `${PLUGIN_ID}.entry`;
var PAYLOAD_NOTE = `${PLUGIN_ID}.payload`;
var LOAD_READ_NOTE = `${PLUGIN_ID}.loadRead`;
var RECORD_ROW = `${PLUGIN_ID}.record`;
var NOTE_VERSION = 1;
var MARK_DATA = Object.freeze({ v: NOTE_VERSION });
var isMarkData = (data) => data !== null && typeof data === "object" && data.v === NOTE_VERSION;
var NOTE_CHECKS = {
  [ENTRY_NOTE]: isMarkData,
  [PAYLOAD_NOTE]: isMarkData,
  [LOAD_READ_NOTE]: (data) => isMarkData(data) && typeof data.path === "string" && data.path !== ""
};
var loadReadNotesOf = ({ blocks }) => blocks.map(({ key, text }) => ({ content: text, data: { v: NOTE_VERSION, path: key } }));
var OWN_TOOL_PREFIX = `mcp__${PLUGIN_ID}__`;
var ownToolFullNameOf = (name) => `${OWN_TOOL_PREFIX}${name}`;

// lib/harness/claude-code/owner-rpc.js
var OWNER_EXIT = Object.freeze({ FATAL: 1, UNSUPPORTED_NODE: 3, LOCK_TIMEOUT: 4 });
var encodeLine = (message) => `${JSON.stringify(message)}
`;
function createLineReader(onMessage) {
  let partial = [];
  return (text) => {
    let start = 0;
    for (let end = text.indexOf("\n"); end !== -1; end = text.indexOf("\n", start)) {
      partial.push(text.slice(start, end));
      const line = partial.join("");
      partial = [];
      start = end + 1;
      onMessage(JSON.parse(line));
    }
    if (start < text.length) partial.push(text.slice(start));
  };
}

// lib/loaded-lead.js
var quoted = (value) => JSON.stringify(value).replace(/(?<=\s)\//g, "\\/");
var loadedLead = (token) => `Handoff ${quoted(token)} is loaded.`;

// lib/bill-regret.js
var BR_AMBER = 0.1;
var BR_RED = 0.25;
function uAtBr(mf, brTarget) {
  if (!Number.isFinite(mf) || mf <= 0) return Infinity;
  if (!Number.isFinite(brTarget)) return Infinity;
  if (brTarget <= 0) return 1;
  const a = mf;
  const b = -(2 * mf + 2 * brTarget);
  const c = mf;
  const disc = b * b - 4 * a * c;
  if (disc < 0) return Infinity;
  return (-b + Math.sqrt(disc)) / (2 * a);
}
function uLeftAtBr(mf, brTarget) {
  return 1 / uAtBr(mf, brTarget);
}

// lib/statusline-format.js
var BAR_WIDTH = 10;
var tagOf = (model) => {
  const m = model || "";
  return m ? m.match(/opus|sonnet|haiku|deepseek/i)?.[0] || m : "model";
};
var formatK = (n) => {
  if (!Number.isFinite(n)) return "\u2014";
  if (n >= 1e3) return (n / 1e3).toFixed(0) + "k";
  return String(n);
};
var LAMP_EMOJI = { white: "\u26AA", green: "\u{1F7E2}", amber: "\u{1F7E1}", red: "\u{1F534}" };
function renderBr(br) {
  if (!Number.isFinite(br) || br < 0) return "b---%";
  const pct = Math.floor(br * 100);
  if (pct > 99) return "b+99%";
  return `b+${String(pct).padStart(2, "0")}%`;
}
function renderMeterV3(walletPhase) {
  const phase = Math.min(0.999999, Math.max(0, walletPhase ?? 0));
  const pct = Math.floor(phase * 100);
  const filled = Math.floor(phase * BAR_WIDTH);
  const bar = "\u2593".repeat(filled) + "\u2591".repeat(BAR_WIDTH - filled);
  return `${bar}${(pct + "%").padEnd(3)}`;
}
function renderBackstopProgress(phase) {
  if (phase === null) return `${"\u2591".repeat(BAR_WIDTH)}--%`;
  return renderMeterV3(phase);
}
function renderU(rl) {
  const u = rl?.u;
  if (!Number.isFinite(u)) return "u---";
  return `u${u.toFixed(1)}`;
}
function renderDelta(gEma) {
  const d = Number.isFinite(gEma) && gEma >= 1 ? gEma : null;
  if (d === null) return "\u0394----";
  let val;
  if (d >= 1e3) {
    const k = d / 1e3;
    val = k >= 100 ? `${Math.min(Math.round(k), 999)}k` : `${k.toFixed(1)}k`;
  } else {
    val = String(Math.round(d));
  }
  return `\u0394${val}`.padEnd(5);
}
function renderLB(L, B) {
  return `L${formatK(L)}/b${formatK(B)}`.padEnd(11);
}
function formatLine(reading) {
  if (!reading.reliable) {
    return `\u26AA measuring\u2026 \xB7 ${tagOf(reading.model)}`;
  }
  const lamp = LAMP_EMOJI[reading.lamp];
  const meter = renderBackstopProgress(reading.phase);
  const br = renderBr(reading.br);
  const u = renderU(reading);
  const delta = renderDelta(reading.gEma);
  const lb = renderLB(reading.L, reading.B);
  const tag = tagOf(reading.model);
  let line = `${lamp} ${meter} \xB7 ${br} ${u} \xB7 ${delta} ${lb} \xB7 ${tag}`;
  if (reading.alert) line += `
\u21BB ${reading.alert}`;
  return line;
}
function formatStatusText(reading, port) {
  const [first, ...rest] = formatLine(reading).split("\n");
  return [port ? `${first} http://127.0.0.1:${port}` : first, ...rest].join("\n");
}

// lib/statusline-bar.js
var U_CELLS = 12;
var WALLET_CELLS = 10;
var LB_CELLS = 14;
var U_SPAN = 1.25;
var LAPS_CAP = 9;
var ZONES = ["white", "green", "amber", "red"];
var ground = (backgroundColor, color, bold = true) => ({ backgroundColor, color, bold });
var lit = (colours) => colours.map((colour) => ground(colour, "#ffffff"));
var PALETTES = {
  dark: {
    lit: lit(["#6e6e6e", "#2e7d46", "#97700a", "#a83a42"]),
    dim: ["#353535", "#1d3526", "#3a2f12", "#3c1d20"].map((colour) => ground(colour, "#ffffff")),
    track: ground("#2e2e2e", "#ffffff"),
    base: ground("#6b6b6b", "#ffffff"),
    work: ground("#333333", "#a8a8a8", false),
    text: ["#9a9a9a", "#3fae66", "#cc9a1a", "#e5606a"],
    muted: "#777777",
    link: "#4c96f0"
  },
  light: {
    lit: lit(["#808080", "#2e7d46", "#8a6608", "#a83a42"]),
    dim: ["#e2e2e2", "#d9ebde", "#f1e7ca", "#f2dcdf"].map((colour) => ground(colour, "#333333")),
    track: ground("#e2e2e2", "#333333"),
    base: ground("#b4b4b4", "#111111"),
    work: ground("#e6e6e6", "#666666", false),
    text: ["#777777", "#23753c", "#8a6408", "#b3333d"],
    muted: "#999999",
    link: "#1a5fc4"
  }
};
function lightThemeOf(theme, colorfgbg) {
  if (theme !== "auto") return String(theme).startsWith("light");
  const background = Number(String(colorfgbg).split(";").at(-1));
  return background === 7 || background >= 9 && background <= 15;
}
var sameLook = (a, b) => a.color === b.color && a.backgroundColor === b.backgroundColor && a.bold === b.bold;
function inlineBar({ width, segments, labels }) {
  const cells = Array.from({ length: width }, (_, i) => {
    const { to, ...look } = segments.find((segment) => i < Math.round(segment.to * width)) ?? segments.at(-1);
    return { ...look, text: " " };
  });
  for (const { at, text } of labels) {
    const position = Math.round(at * width);
    const start = position >= text.length ? position - text.length : position;
    const { color, bold } = cells[start];
    [...text].forEach((char, i) => {
      Object.assign(cells[start + i], { text: char, color, bold });
    });
  }
  const runs = [];
  for (const cell of cells) {
    if (runs.length > 0 && sameLook(runs.at(-1), cell)) runs.at(-1).text += cell.text;
    else runs.push({ ...cell });
  }
  return runs;
}
function uBar({ u, mf }, palette) {
  const end = U_SPAN * uAtBr(mf, BR_RED);
  const at = Number.isFinite(u) ? Math.min(u / end, 1) : 0;
  let segments = [{ to: 1, ...palette.track }];
  if (Number.isFinite(end)) {
    const ends = [uLeftAtBr(mf, BR_AMBER), uAtBr(mf, BR_AMBER), uAtBr(mf, BR_RED), end].map((x) => x / end);
    segments = ends.flatMap((to, zone) => {
      const from = zone === 0 ? 0 : ends[zone - 1];
      return [
        ...at > from ? [{ to: Math.min(to, at), ...palette.lit[zone] }] : [],
        ...at < to ? [{ to, ...palette.dim[zone] }] : []
      ];
    });
  }
  return inlineBar({ width: U_CELLS, segments, labels: Number.isFinite(u) ? [{ at, text: u.toFixed(1) }] : [] });
}
function walletBar({ phase }, zone, palette) {
  const at = Math.min(0.999999, Math.max(0, phase ?? 0));
  const text = phase === null ? "--%" : `${Math.floor(at * 100)}%`;
  return inlineBar({ width: WALLET_CELLS, segments: [{ to: at, ...palette.lit[zone] }, { to: 1, ...palette.track }], labels: [{ at, text }] });
}
function lapCount({ laps, hot }, palette) {
  const text = `+${Math.min(laps, LAPS_CAP)}`;
  if (hot) return { text, color: palette.text[3] };
  return laps > 0 ? { text } : { text, color: palette.muted };
}
function stockBar({ L, B }, palette) {
  return inlineBar({
    width: LB_CELLS,
    segments: [{ to: Math.max(1 / LB_CELLS, Math.min(1, B / L)), ...palette.base }, { to: 1, ...palette.work }],
    labels: [{ at: 0, text: formatK(B) }, { at: 1, text: formatK(L) }]
  });
}
var marked = (mark, bar) => [{ text: `${mark} ` }, ...bar];
var spaced = (groups) => groups.flatMap((group, i) => i === 0 ? group : [{ text: " " }, ...group]);
function statusLineRuns(reading, { light, color = true }) {
  if (!color) return formatStatusText(reading, reading.port).split("\n").map((text) => [{ text }]);
  const palette = light ? PALETTES.light : PALETTES.dark;
  const { port } = reading;
  const link = port === null ? [] : [[{ text: `:${port}`, href: `http://127.0.0.1:${port}`, color: palette.link }]];
  if (!reading.reliable) return [spaced([[{ text: "measuring\u2026", color: palette.muted }], ...link])];
  const zone = ZONES.indexOf(reading.lamp);
  const line = spaced([
    marked("\u27A4", uBar(reading, palette)),
    [{ text: renderBr(reading.br), color: palette.text[zone] }],
    marked("\u25F7", walletBar(reading, zone, palette)),
    [lapCount(reading, palette)],
    marked("\u2263", stockBar(reading, palette)),
    [{ text: renderDelta(reading.gEma).trimEnd() }],
    ...link
  ]);
  return reading.alert === null ? [line] : [line, [{ text: `\u21BB ${reading.alert}` }]];
}

// lib/resource-key.js
var SCORE_TIERS = Object.freeze(["N", "R", "S", "B", "A"]);
var quotedTiers = (separator) => SCORE_TIERS.map((tier) => `"${tier}"`).join(separator);

// lib/model-tool-words.js
var WATCHER_STATUS_WORDS = Object.freeze({
  tool: "Report whether the Session Watcher is running, the dashboard URL where the host serves one, and one session's current reading: lamp, phase (the wallet clock's), br, u, gEma (smoothed context growth, tokens per call), L, B, model and alert."
});
var BUCKET_SUMMARY_WORDS = Object.freeze({
  tool: "List what the session's current context holds: each file and skill with its token size, beside the session id and the segment."
});
var SCORE_CANDIDATES_WORDS = Object.freeze({
  tool: "List the resources the session holds and the tier each counts at."
});
var APPLY_SCORES_WORDS = {
  tool: "Set the tier each resource counts at toward the context a restart rebuilds, which is also what a handoff keeps of it; get_score_candidates lists the resources and the tiers.",
  scores: `{ "<key>": ${quotedTiers(" | ")} } for each resource to set; a key is the text of a get_score_candidates line before its bracketed tier, or a file's whole path`,
  others: `${quotedTiers(" | ")}: the tier of every resource scores leaves out, a skill left out under any of them but A; omit to leave them unchanged`
};
var ARRAY_WORDS = "Keywords mark what this segment settled that a later session may need again and no file holds: a figure found, a standard or property set, a direction rejected, a term coined, a verbal authorization. Leave out commits, files, plans and progress. Pass none when nothing qualifies. Earlier handoffs' keywords carry over on their own; pass only new topics and new literals. A rejected literal may be resubmitted with the load_token, or left out.";
var TOPIC_WORDS = "The matter its literals settle, named in words that read without this conversation; or a topic as the load page or history_topics prints it, to add to it.";
var LITERALS_WORDS = "Short strings copied exactly as the conversation printed them, distinctive enough to turn up only where it was settled: a figure, a term, the user's own phrase, the decisive fragment of an error.";
var KEYWORDS_WORDS = Object.freeze({
  keywords: `${ARRAY_WORDS} Pass an array of { topic, literals } objects. topic: ${TOPIC_WORDS} literals: an array of strings. ${LITERALS_WORDS}`
});
var PREPARE_HANDOFF_WORDS = Object.freeze({
  tool: "Store a handoff of the current work before the context reset the host offers. It keeps the files and skills the tiers set by apply_scores give, and returns the load token the next segment restores it by.",
  load_token: "Token of a handoff to revise. Its kept files and skills are always taken afresh from the current tiers, so the token alone is a complete call after a rescore; summary and next_task change only where passed. An undelivered handoff keeps its token; a delivered one is immutable, so the revision is a new handoff under a new token. Omit to create one.",
  summary: "Structured summary of the current work state",
  next_task: `The task the handoff carries on, in one line, such as the user's request under way; handoffs are listed and found by it. On a revision "" clears it`,
  keywords: KEYWORDS_WORDS.keywords
});
var TURN_SKELETON_WORDS = Object.freeze({
  tool: "Write the current context epoch to a skeleton file and a notes file with one `## NOTE[T]` heading per block to fill, and return both paths, the snapshot id to submit against, and the protocol for filling them."
});
var SUBMIT_TURN_NOTES_WORDS = Object.freeze({
  tool: "Commit the notes file the latest get_turn_skeleton wrote. Session Watcher locates that file itself, so no note text crosses the wire. All-or-nothing: every NOTE section must hold a note \u2014 in the notes file or stored by an earlier submission \u2014 and the snapshot must still be current.",
  snapshot_id: "snapshot_id from get_turn_skeleton"
});
var HISTORY_NOTES_WORDS = Object.freeze({
  tool: "Read the notes of the history behind the loaded handoff. A block is a stretch of one session's log: the user's messages in it and a note of what the assistant did there. Without a range it reads the newest blocks."
});
var HISTORY_GREP_WORDS = Object.freeze({
  tool: "Find rows of the log and the notes behind the loaded handoff by literal text, as grep -F -i -n would.",
  q: "Literals to find; a row holding any of them is a hit. Give several short fragments you are sure the log holds word for word rather than one long phrase."
});
var HISTORY_LOCATE_WORDS = Object.freeze({
  tool: "Find the blocks whose notes, user messages or touched paths mention what you remember, when the exact wording is unknown. The blocks holding the most of them come back.",
  q: "Words or short fragments you remember; a block need not hold all of them."
});
var HISTORY_TOPICS_WORDS = Object.freeze({
  tool: "Find what earlier sessions of this project settled, by topic: list the titles a query matches or a folder holds, or read the rows a topic was settled in.",
  folder: "A line ending in / as the load page or history_topics prints it.",
  query: "Words of the matter you look for; topics whose title or literals hold them come back, best match first.",
  topic: "A title as the load page or history_topics prints it; returns the rows it was settled in, newest first."
});
var LINEAGE_HEADLINES_WORDS = Object.freeze({
  tool: "Read the headlines of chosen sessions of the lineage behind the handoff loaded into this session, such as an omitted run of the load reply's lineage. Returns one entry per chosen lineage member, oldest to newest.",
  k: 'Positions in the lineage, as numbers and closed ranges separated by commas, such as "3", "2-5" or "1,4-6". Each number is the k of an S{k} label and must name a session that has a headline.'
});

// hooks/tool-schemas.js
var TOOL_INPUT_SCHEMAS = { "watcher_status": { "type": "object", "properties": {}, "additionalProperties": false, "$schema": "http://json-schema.org/draft-07/schema#" }, "get_bucket_summary": { "type": "object", "properties": {}, "additionalProperties": false, "$schema": "http://json-schema.org/draft-07/schema#" }, "get_score_candidates": { "type": "object", "properties": {}, "additionalProperties": false, "$schema": "http://json-schema.org/draft-07/schema#" }, "apply_scores": { "type": "object", "properties": { "scores": { "description": `{ "<key>": "N" | "R" | "S" | "B" | "A" } for each resource to set; a key is the text of a get_score_candidates line before its bracketed tier, or a file's whole path` }, "others": { "type": "string", "enum": ["N", "R", "S", "B", "A"], "description": '"N" | "R" | "S" | "B" | "A": the tier of every resource scores leaves out, a skill left out under any of them but A; omit to leave them unchanged' } }, "additionalProperties": false, "$schema": "http://json-schema.org/draft-07/schema#" }, "prepare_handoff": { "type": "object", "properties": { "load_token": { "type": "string", "description": "Token of a handoff to revise. Its kept files and skills are always taken afresh from the current tiers, so the token alone is a complete call after a rescore; summary and next_task change only where passed. An undelivered handoff keeps its token; a delivered one is immutable, so the revision is a new handoff under a new token. Omit to create one." }, "summary": { "type": "string", "description": "Structured summary of the current work state" }, "next_task": { "type": "string", "description": `The task the handoff carries on, in one line, such as the user's request under way; handoffs are listed and found by it. On a revision "" clears it` }, "keywords": { "description": "Keywords mark what this segment settled that a later session may need again and no file holds: a figure found, a standard or property set, a direction rejected, a term coined, a verbal authorization. Leave out commits, files, plans and progress. Pass none when nothing qualifies. Earlier handoffs' keywords carry over on their own; pass only new topics and new literals. A rejected literal may be resubmitted with the load_token, or left out. Pass an array of { topic, literals } objects. topic: The matter its literals settle, named in words that read without this conversation; or a topic as the load page or history_topics prints it, to add to it. literals: an array of strings. Short strings copied exactly as the conversation printed them, distinctive enough to turn up only where it was settled: a figure, a term, the user's own phrase, the decisive fragment of an error." } }, "additionalProperties": true, "$schema": "http://json-schema.org/draft-07/schema#" }, "get_turn_skeleton": { "type": "object", "properties": {}, "additionalProperties": false, "$schema": "http://json-schema.org/draft-07/schema#" }, "submit_turn_notes": { "type": "object", "properties": { "snapshot_id": { "type": "string", "description": "snapshot_id from get_turn_skeleton" } }, "required": ["snapshot_id"], "additionalProperties": false, "$schema": "http://json-schema.org/draft-07/schema#" }, "history_notes": { "type": "object", "properties": { "range": { "type": "string", "pattern": "^(?:S\\d+(?::\\d+)?(?:-S\\d+(?::\\d+)?)?|S\\d+:\\d+-\\d+)$", "description": "`S{k}` a whole session of the lineage, `S{k}:{n}` one log row, `S{k}:{a}-{b}` rows a through b; the two ends may sit in different sessions, as in `S2:880-S6:4063` or `S2-S6`. Every address a history tool prints can be passed here as it is. Omit it to cover the whole lineage." } }, "additionalProperties": false, "$schema": "http://json-schema.org/draft-07/schema#" }, "history_grep": { "type": "object", "properties": { "q": { "anyOf": [{ "type": "string" }, { "type": "array", "items": { "type": "string" } }], "description": "Literals to find; a row holding any of them is a hit. Give several short fragments you are sure the log holds word for word rather than one long phrase." }, "range": { "type": "string", "pattern": "^(?:S\\d+(?::\\d+)?(?:-S\\d+(?::\\d+)?)?|S\\d+:\\d+-\\d+)$", "description": "`S{k}` a whole session of the lineage, `S{k}:{n}` one log row, `S{k}:{a}-{b}` rows a through b; the two ends may sit in different sessions, as in `S2:880-S6:4063` or `S2-S6`. Every address a history tool prints can be passed here as it is. Omit it to cover the whole lineage." } }, "required": ["q"], "additionalProperties": false, "$schema": "http://json-schema.org/draft-07/schema#" }, "history_locate": { "type": "object", "properties": { "q": { "anyOf": [{ "type": "string" }, { "type": "array", "items": { "type": "string" } }], "description": "Words or short fragments you remember; a block need not hold all of them." }, "range": { "type": "string", "pattern": "^(?:S\\d+(?::\\d+)?(?:-S\\d+(?::\\d+)?)?|S\\d+:\\d+-\\d+)$", "description": "`S{k}` a whole session of the lineage, `S{k}:{n}` one log row, `S{k}:{a}-{b}` rows a through b; the two ends may sit in different sessions, as in `S2:880-S6:4063` or `S2-S6`. Every address a history tool prints can be passed here as it is. Omit it to cover the whole lineage." } }, "required": ["q"], "additionalProperties": false, "$schema": "http://json-schema.org/draft-07/schema#" }, "history_topics": { "type": "object", "properties": { "query": { "anyOf": [{ "type": "string" }, { "type": "array", "items": { "type": "string" } }], "description": "Words of the matter you look for; topics whose title or literals hold them come back, best match first." }, "folder": { "type": "string", "description": "A line ending in / as the load page or history_topics prints it." }, "topic": { "type": "string", "description": "A title as the load page or history_topics prints it; returns the rows it was settled in, newest first." } }, "additionalProperties": false, "$schema": "http://json-schema.org/draft-07/schema#" }, "lineage_headlines": { "type": "object", "properties": { "k": { "type": "string", "description": 'Positions in the lineage, as numbers and closed ranges separated by commas, such as "3", "2-5" or "1,4-6". Each number is the k of an S{k} label and must name a session that has a headline.' } }, "required": ["k"], "additionalProperties": false, "$schema": "http://json-schema.org/draft-07/schema#" } };

// hooks/register.js
var UNKNOWN = Object.freeze({ state: "unknown" });
var NOT_APPENDED = Object.freeze({ error: "not appended: the turn is stopping" });
var TOOL_WORDS = {
  watcher_status: WATCHER_STATUS_WORDS,
  get_bucket_summary: BUCKET_SUMMARY_WORDS,
  get_score_candidates: SCORE_CANDIDATES_WORDS,
  apply_scores: APPLY_SCORES_WORDS,
  prepare_handoff: PREPARE_HANDOFF_WORDS,
  get_turn_skeleton: TURN_SKELETON_WORDS,
  submit_turn_notes: SUBMIT_TURN_NOTES_WORDS,
  history_notes: HISTORY_NOTES_WORDS,
  history_grep: HISTORY_GREP_WORDS,
  history_locate: HISTORY_LOCATE_WORDS,
  history_topics: HISTORY_TOPICS_WORDS,
  lineage_headlines: LINEAGE_HEADLINES_WORDS
};
var OWNER_UNREADY_DENIAL = "Session Watcher is not ready. Try this call again later.";
var AUTO_HANDOFF_OFF_MARK = "[auto handoff off]";
var PIPE_STOPPED_NOTICE = "Session Watcher stopped. Restart Claude Code to bring it back.";
var UNSUPPORTED_NODE_NOTICE = "Session Watcher needs Node 22.16 or later.";
var LOCK_TIMEOUT_NOTICE = "Session Watcher is off here: this session is open in another Claude Code.";
var NOTICE_OF_EXIT = { [OWNER_EXIT.UNSUPPORTED_NODE]: UNSUPPORTED_NODE_NOTICE, [OWNER_EXIT.LOCK_TIMEOUT]: LOCK_TIMEOUT_NOTICE };
var GATE_FAILED_NOTICE = "Session Watcher ended this turn: the automatic handoff check failed. Send a message to try again, or turn off Automatic handoff in the plugin settings.";
var CONTINUE_COMMAND_DESCRIPTION = "Start a new session and resume from the last handoff";
var RELOAD_GUIDANCE = (token) => `To load it, run /sw-load ${token} in another new session.`;
var CONTINUED_NOTICE = (token) => `Session Watcher continued from handoff ${token} in a new session.`;
var DECLINED_NOTICE = (token) => `Session Watcher could not switch to a new session for handoff ${token}; nothing changed. ${RELOAD_GUIDANCE(token)}`;
var PARTIAL_NOTICE = (token) => `Session Watcher did not finish switching to a new session; handoff ${token} may be only partly loaded. ${RELOAD_GUIDANCE(token)}`;
var BIND_FAILED_NOTICE = (token) => `Session Watcher lost track of the new session, so it did not finish loading handoff ${token}. ${RELOAD_GUIDANCE(token)}`;
var COMMIT_FAILED_NOTICE = (token) => `Session Watcher could not confirm the delivery of handoff ${token}, so it did not continue. ${RELOAD_GUIDANCE(token)}`;
var FOLLOWUP_FAILED_NOTICE = (token) => `Session Watcher loaded handoff ${token} but could not send the message to continue. Send a message to continue.`;
var KEPT_READ_FAILED_NOTICE = (token, paths) => `Session Watcher could not add ${paths.join(", ")} from handoff ${token}. Ask Claude to read what is missing.`;
var LOAD_FAILED_NOTICE = (token, reason) => `Session Watcher did not load handoff ${token}: ${reason}`;
var CONTINUE_RETRY_NOTICE = "Session Watcher could not check the handoff just now. Run /sw-continue again.";
var CONTINUE_UNSUPPORTED_NOTICE = "/sw-continue needs an interactive Claude Code terminal.";
var LOADED_NOTICE = (token, counts) => `${loadedSummaryOf(token, counts)} Send a message to continue.`;
var LOAD_RETRY_NOTICE = "Session Watcher could not load the handoff just now. Run /sw-load again.";
var LOAD_REFUSED_NOTICE = (reason) => `Session Watcher did not load the handoff: ${reason}. Run /sw-load again.`;
var LOAD_PARTIAL_NOTICE = (token) => `Handoff ${token} may be only partly loaded here. ${RELOAD_GUIDANCE(token)}`;
var NOT_DELIVERED_NOTICE = (token, reason) => `Handoff ${token} is loaded here but was not recorded as delivered (${reason}). ${RELOAD_GUIDANCE(token)}`;
var DELIVERY_UNKNOWN_NOTICE = (token) => `Handoff ${token} is loaded here, but Session Watcher cannot tell whether the delivery was recorded. ${RELOAD_GUIDANCE(token)}`;
var PICKER_HEADING = "Choose a handoff to load. Enter puts its /sw-load command in the prompt; Esc closes this list.";
var PICKER_UNDELIVERED = "Undelivered";
var PICKER_DELIVERED = "Delivered";
var PICKER_POSITION = (at, total) => `${at} of ${total}`;
var PICKER_HIDDEN_NOTICE = "The handoff list has no room above the prompt. Close the survey there, or press Ctrl+X Ctrl+A to expand that area, then run /sw-load again.";
var NO_HANDOFFS_NOTICE = "No handoffs available for this project.";
var LOAD_PLACE_TEXT = (token, files) => `${loadedLead(token)} ${files ? "Session Watcher's notes in this conversation carry the handoff's payload and the kept files, one note per file, each the file's current text." : "Session Watcher's note in this conversation carries the handoff's payload."} ${loadRuleOf(files)}`;
var REQUEST_DEADLINE_MS = CHECKPOINT_WAIT_MS + 4500;
var BIND_DEADLINE_MS = 8e3;
var STAGE_DEADLINE_MS = 8e3;
var TOOL_DEADLINE_MS = 12e4;
var DEADLINES = { bind: BIND_DEADLINE_MS, stage: STAGE_DEADLINE_MS, tool: TOOL_DEADLINE_MS };
var mod;
var stepOf = () => ({ ids: [], checkpoint: [] });
var instanceOf = (options) => ({
  options,
  runtime: { continue: CONTINUE.NONE },
  // The owner's pipe: `token` once the child is open, `ready` from its `hello` until the pipe is retired, which gives it its `notice`.
  token: null,
  ready: false,
  notice: null,
  pending: /* @__PURE__ */ new Map(),
  lastId: 0,
  // The opening of the owner and the switches of its session, one after another; it never rejects.
  chain: Promise.resolve(),
  // The session the owner was last started with or switched to, and the outcome of that switch, unknown until a child is open.
  sessionId: null,
  switched: Promise.resolve(UNKNOWN),
  // The reading the owner last pushed of `sessionId`, and the look of the terminal the status line draws it in.
  reading: null,
  look: { light: false, color: true },
  // The list a bare `/sw-load` has open, `{ items, at, shown }` with `at` the index of the current handoff and `shown` whether its last draw
  // showed it, null before the first, or null.
  list: null,
  // Replaced at a switch, so a call that began before one records its id where nothing reads it.
  step: stepOf(),
  // The `step` exchange of the main loop's latest `turn.step`.
  exchange: null,
  // How many turns of the main loop have begun, and whether the session reads idle.
  turns: 0,
  idle: false,
  // What is due: the commands, each from its timer on, ahead of the stop point of the latest turn. `delivering` while one is in flight.
  commands: [],
  stop: null,
  delivering: false
});
function clearStatusLine($, state) {
  if (state.reading === null) return;
  state.reading = null;
  $.ui.invalidate("ui.render");
}
function retire($, state, reason, notice = PIPE_STOPPED_NOTICE) {
  if (state.notice !== null) return;
  state.notice = notice;
  state.ready = false;
  for (const answer of [...state.pending.values()]) answer(UNKNOWN);
  state.reading = null;
  $.ui.invalidate("ui.render");
  $.ui.log(`owner pipe retired: ${reason}`, { to: "debug" });
}
function take($, state, message) {
  if (state.notice !== null) return;
  if (message.push === "hello") {
    state.ready = true;
  } else if (message.push === "statusLine") {
    if (message.sessionId !== state.sessionId) return;
    state.reading = message.reading;
    $.ui.invalidate("ui.render");
    void readLook($, state);
  } else {
    state.pending.get(message.id)?.(message.error === void 0 ? message.result : { ...UNKNOWN, error: message.error });
  }
}
async function readOwner($, state) {
  const feed = createLineReader((message) => take($, state, message));
  try {
    for (; ; ) {
      const piece = await $.process.read({ token: state.token });
      if (piece.exit !== void 0) {
        retire($, state, `the owner exited ${piece.exit.code ?? piece.exit.signal}`, NOTICE_OF_EXIT[piece.exit.code]);
        return;
      }
      if (piece.stream === "stderr") $.ui.log(piece.text, { to: "debug" });
      else feed(piece.text);
    }
  } catch (error) {
    retire($, state, `read failed: ${error?.message ?? error}`);
  }
}
async function readLook($, state) {
  let look;
  try {
    const color = !await $.env.get("NO_COLOR");
    look = { color, light: color && lightThemeOf(await $.settings.read({ key: "theme" }), await $.env.get("COLORFGBG")) };
  } catch (error) {
    $.ui.log(`the terminal's look is not read: ${error?.message ?? error}`, { to: "debug" });
    return;
  }
  if (look.light === state.look.light && look.color === state.look.color) return;
  state.look = look;
  $.ui.invalidate("ui.render");
}
async function startOwner($, state) {
  try {
    state.sessionId = await $.session.id();
    const argv = ["node", `${$.plugin.root}/dist/owner.js`, "--session", state.sessionId, "--continue", state.runtime.continue];
    if (state.options?.autoHandoff === true) argv.push("--auto-handoff");
    if (state.options?.bucketScoreCalibration === true) argv.push("--bucket-score-calibration");
    if (typeof state.options?.reminderCadence === "string") argv.push("--reminder-cadence", state.options.reminderCadence);
    await readLook($, state);
    const { token } = await $.process.open({ argv, env: await $.process.hookEnv() });
    state.token = token;
    state.switched = Promise.resolve({ ok: true, noop: true });
  } catch (error) {
    retire($, state, `the owner is not started: ${error?.message ?? error}`);
    return;
  }
  void readOwner($, state);
}
function giveUp($, state, id, reason) {
  const answer = state.pending.get(id);
  if (answer === void 0) return;
  answer(UNKNOWN);
  $.ui.log(reason, { to: "debug" });
}
function send($, state, method, params) {
  if (state.notice !== null || state.token === null) return Promise.resolve(UNKNOWN);
  state.lastId += 1;
  const id = state.lastId;
  return new Promise((resolve) => {
    const deadline = $.clock.after(DEADLINES[method] ?? REQUEST_DEADLINE_MS, () => giveUp($, state, id, `no answer to ${method} in time`));
    state.pending.set(id, (answer) => {
      deadline.cancel();
      state.pending.delete(id);
      resolve(answer);
    });
    $.process.send({ token: state.token, text: encodeLine({ id, method, params }) }).catch((error) => giveUp($, state, id, `${method} not sent: ${error?.message ?? error}`));
  });
}
async function request($, method, params, wanted = () => true) {
  const state = mod;
  if (!state.ready) return UNKNOWN;
  const sessionId = params.sessionId ?? await $.session.id();
  return wanted() ? send($, state, method, { ...params, sessionId }) : UNKNOWN;
}
async function readSessionId($) {
  try {
    return await $.session.id();
  } catch {
    return null;
  }
}
async function switchSession($, state) {
  let sessionId;
  try {
    sessionId = await $.session.id();
  } catch (error) {
    retire($, state, `the session is not read: ${error?.message ?? error}`);
    return;
  }
  if (sessionId === state.sessionId) return;
  state.sessionId = sessionId;
  state.step = stepOf();
  clearStatusLine($, state);
  closeList($, state);
  state.switched = send($, state, "bind", { sessionId });
}
async function rebind($, state, answered) {
  state.chain = state.chain.then(() => switchSession($, state));
  await state.chain;
  const outcome = await state.switched;
  const bound = await readSessionId($);
  return bound === answered ? outcome : UNKNOWN;
}
async function loadThenSwitch($, state, load) {
  let result;
  try {
    result = await load();
  } catch (error) {
    await rebind($, state);
    throw error;
  }
  if (result.skip !== void 0) return { result };
  return { result, bound: await rebind($, state, result.id) };
}
function loadSession($, args) {
  return loadThenSwitch($, mod, () => $.session.load(args));
}
function enabled() {
  return mod.ready && autoHandoffEnabled(mod.options, mod.runtime);
}
function drawnReading($, state, e) {
  const { Text, Link } = $.ui.resolve(e);
  const [first, ...rest] = statusLineRuns(state.reading, state.look);
  if (state.options?.autoHandoff !== true) first.push({ text: ` ${AUTO_HANDOFF_OFF_MARK}` });
  const element = ({ text, href, ...look }) => Text({ ...look, children: href === void 0 ? text : [Link({ href, children: text })] });
  return Text({ children: [first, ...rest].flatMap((runs, i) => [...i === 0 ? [] : ["\n"], ...runs.map(element)]) });
}
function takeCheckpoint(step) {
  if (step.ids.length === 0) return;
  step.checkpoint = step.ids;
  step.ids = [];
}
function openExchange(state, turnId) {
  if (state.exchange?.turnId === turnId) state.exchange.superseded = true;
  state.exchange = { turnId, superseded: false };
  return state.exchange;
}
async function receiptOf(append) {
  try {
    const { uuid, deny } = await append();
    return deny === void 0 ? { uuid } : { deny };
  } catch (error) {
    return { error: String(error?.message ?? error) };
  }
}
function appendRecord($, next, record) {
  if (next.signal.aborted) return NOT_APPENDED;
  return receiptOf(() => $.session.append({ message: { type: "system", name: "session-watcher.record", content: [], data: record } }));
}
function appendEntry($, next, text) {
  if (next.signal.aborted) return NOT_APPENDED;
  return receiptOf(() => $.session.append({
    message: { type: "user", name: "session-watcher.entry", content: [{ type: "text", text }], data: MARK_DATA }
  }));
}
async function askFork($, next, prompt) {
  if (next.signal.aborted) return { kind: "skipped", reason: "stopped" };
  try {
    const result = await $.model.fork({ prompt });
    if (result.isAnswered) return { kind: "answered", text: result.text };
    if (result.reason === "nothing-to-fork") return { kind: "skipped", reason: result.reason };
    return { kind: "failed", reason: result.reason, usage: result.usage, cancelled: result.reason === "aborted" || next.signal.aborted };
  } catch (error) {
    return { kind: "failed", reason: String(error?.message ?? error), cancelled: next.signal.aborted };
  }
}
async function abortTurn($, e, next, { failure, cancelled }) {
  $.ui.log(`the handoff gate failed: ${failure}`, { to: "debug" });
  if (cancelled || next.signal.aborted) return;
  try {
    await $.turn.abort({ turnId: e.turnId });
  } catch (error) {
    $.ui.log(`the turn is not aborted: ${error?.message ?? error}`, { to: "debug" });
    return;
  }
  $.ui.log(GATE_FAILED_NOTICE);
}
async function runStep($, e, next, checkpoint, exchange) {
  let report = {};
  for (; ; ) {
    const answer = await request($, "step", { turnId: e.turnId, checkpoint, stopped: next.signal.aborted, ...report }, () => !exchange.superseded);
    if (answer.do === "record") {
      const appended = [];
      for (const record of answer.records) appended.push(await appendRecord($, next, record));
      report = { appended };
    } else if (answer.do === "ask") {
      report = { answer: await askFork($, next, answer.tail) };
    } else if (answer.do === "entry") {
      report = { appended: [await appendEntry($, next, answer.text)] };
    } else {
      if (answer.do === "abort") await abortTurn($, e, next, answer);
      if (answer.error !== void 0) $.ui.log(`step failed: ${answer.error.message}`, { to: "debug" });
      return;
    }
  }
}
async function refusalOf($, toolName, checkpoint) {
  let failure;
  try {
    const answer = await request($, "guard", { toolName, checkpoint });
    if (answer.allow === false) return answer.text;
    failure = answer.error?.message;
  } catch (error) {
    failure = error?.message ?? error;
  }
  if (failure !== void 0) $.ui.log(`guard of ${toolName} failed: ${failure}`, { to: "debug" });
  return null;
}
async function guardCall($, state, e, next) {
  if (e.agentId !== void 0 || next.origin.plugin !== "engine") return next(e);
  const { step } = state;
  try {
    const refusal = await refusalOf($, e.tool, step.checkpoint);
    return refusal === null ? await next(e) : { deny: refusal };
  } finally {
    step.ids.push(e.tool_use_id);
  }
}
async function runTool($, state, e) {
  const { tool, tool_use_id: _id, agentId: _agent, consent: _consent, requestMeta: _meta, ...input } = e;
  const answer = await request($, "tool", { name: tool, input, checkpoint: state.step.checkpoint });
  if (answer.result !== void 0) return { result: answer.result };
  return { deny: answer.deny ?? state.notice ?? OWNER_UNREADY_DENIAL };
}
function appendPayload($, text) {
  return receiptOf(() => $.session.append({ message: { type: "user", name: "session-watcher.payload", content: [{ type: "text", text }], data: MARK_DATA } }));
}
async function appendKeptReads($, notes) {
  const missing = [];
  for (const { content, data } of notes) {
    const { uuid } = await receiptOf(() => $.session.append({
      message: { type: "user", name: "session-watcher.loadRead", content: [{ type: "text", text: content }], data }
    }));
    if (uuid === void 0) missing.push(data.path);
  }
  return missing;
}
async function submitFollowup($, text) {
  try {
    return (await $.prompt.submit({ text, wait: false })).drop;
  } catch (error) {
    return String(error?.message ?? error);
  }
}
var placeOf = (staged) => LOAD_PLACE_TEXT(staged.token, staged.batch.blocks.length > 0);
async function switchInto($, { sessionId, token, enabled: enabled2, confirmed, retry }) {
  const unanswered = /* @__PURE__ */ Symbol("unanswered");
  let ready = false;
  let rebound = UNKNOWN;
  let failure = null;
  let missing = [];
  let dropped;
  const outcome = await continueAtStop({
    order: "switch-first",
    token,
    // No key cancels what a delivery runs in. Past a hook's budget the host goes on without the hook while it runs on, its `$` calls answered.
    signal: new AbortController().signal,
    enabled: enabled2,
    load: async () => {
      const staged = await request($, "stage", { token, sessionId });
      if (staged.token === void 0) return { failed: { reason: staged.failed?.reason ?? unanswered } };
      ready = await confirmed() && await readSessionId($) === sessionId;
      return {
        messages: [`${placeOf(staged)}

${staged.payload}`, ...loadReadNotesOf(staged.batch)],
        tail: `${placeOf(staged)}

${staged.rules}`,
        revision: staged.revision
      };
    },
    stillReady: () => ready,
    // The payload's note alone opens the new session: `session.load` keeps no note's name or data.
    continueInto: async ({ messages: [payload] }) => {
      try {
        const { result, bound } = await loadSession($, { messages: [{ role: "user", text: payload, toolUses: [] }] });
        if (result.skip !== void 0) return { kind: "declined", reason: result.skip };
        rebound = bound;
        return { kind: "continued", sessionId: result.id };
      } catch (error) {
        const reason = String(error?.message ?? error);
        const now = await readSessionId($);
        if (now === sessionId) return { kind: "declined", reason };
        return { kind: "partial", sessionId: now, reason: now === null ? `the session is not read after: ${reason}` : reason };
      }
    },
    bound: () => {
      if (rebound.ok === true) return { bound: true };
      failure = BIND_FAILED_NOTICE(token);
      return { failed: { reason: "the switch of the owner is unconfirmed" } };
    },
    commit: async ({ revision, sessionId: loaded }) => {
      const answer = await request($, "commit", { token, revision, sessionId: loaded });
      if (answer.committed === true) return { committed: true };
      failure = COMMIT_FAILED_NOTICE(token);
      return { failed: { reason: answer.failed?.reason ?? "unconfirmed" } };
    },
    followup: async (batch) => {
      missing = await appendKeptReads($, batch.slice(1, -1));
      dropped = await submitFollowup($, batch.at(-1));
    }
  });
  if (outcome.kind !== "continued") $.ui.log(`handoff ${token} is not continued: ${outcome.kind} ${String(outcome.reason ?? "")}`, { to: "debug" });
  if (dropped !== void 0) $.ui.log(`the prompt is not submitted: ${dropped}`, { to: "debug" });
  const lines = {
    continued: () => {
      const failed = [
        ...missing.length > 0 ? [KEPT_READ_FAILED_NOTICE(token, missing)] : [],
        ...dropped !== void 0 ? [FOLLOWUP_FAILED_NOTICE(token)] : []
      ];
      return failed.length > 0 ? failed : [CONTINUED_NOTICE(token)];
    },
    declined: () => [DECLINED_NOTICE(token)],
    partial: () => [failure ?? PARTIAL_NOTICE(token)],
    failed: () => [outcome.reason === unanswered ? retry : LOAD_FAILED_NOTICE(token, outcome.reason)],
    unready: () => [retry],
    off: () => [retry]
  }[outcome.kind]();
  for (const line of lines) {
    if (line !== null) $.ui.log(line);
  }
}
async function continueStop($, state, { sessionId, checkpoint, turns }) {
  if (await readSessionId($) !== sessionId) return;
  const { token } = await request($, "stop", { checkpoint, sessionId });
  if (token === void 0) return;
  const confirmed = async () => (await request($, "recheck", { token, checkpoint, sessionId })).ready === true;
  await switchInto($, { sessionId, token, enabled: () => enabled() && state.turns === turns, confirmed, retry: null });
}
async function continueCommand($, { sessionId }) {
  const choose = () => request($, "continuable", { sessionId });
  const { token, refusal } = await choose();
  if (refusal !== void 0) return $.ui.log(CONTINUE_REFUSAL_TEXT[refusal]);
  if (token === void 0) return $.ui.log(CONTINUE_RETRY_NOTICE);
  const confirmed = async () => (await choose()).token === token;
  return switchInto($, { sessionId, token, enabled: () => true, confirmed, retry: CONTINUE_RETRY_NOTICE });
}
async function loadCommand($, state, { sessionId, token, turns }) {
  const staged = await request($, "stage", { token, manual: { turnOpen: state.turns !== turns }, sessionId });
  if (await readSessionId($) !== sessionId) return $.ui.log(LOAD_RETRY_NOTICE);
  if (state.turns !== turns) return $.ui.log(NOT_FRESH);
  if (staged.failed !== void 0) return $.ui.log(staged.failed.reason);
  if (staged.token === void 0) return $.ui.log(LOAD_RETRY_NOTICE);
  const payload = await appendPayload($, `${placeOf(staged)}

${staged.payload}

${staged.rules}`);
  if (payload.deny !== void 0) return $.ui.log(LOAD_REFUSED_NOTICE(payload.deny));
  if (payload.uuid === void 0) return $.ui.log(LOAD_PARTIAL_NOTICE(staged.token));
  if ((await appendKeptReads($, loadReadNotesOf(staged.batch))).length > 0) return $.ui.log(LOAD_PARTIAL_NOTICE(staged.token));
  const delivery = await request($, "commit", { token: staged.token, revision: staged.revision, sessionId });
  if (delivery.committed === true) {
    const counts = { reads: staged.batch.reads, files: staged.batch.blocks.length, skipped: staged.followup.skipped.length };
    return $.ui.log(LOADED_NOTICE(staged.token, counts));
  }
  if (delivery.failed === void 0) return $.ui.log(DELIVERY_UNKNOWN_NOTICE(staged.token));
  return $.ui.log(NOT_DELIVERED_NOTICE(staged.token, delivery.failed.reason));
}
function closeList($, state) {
  if (state.list === null) return;
  state.list = null;
  $.ui.invalidate("ui.render");
}
async function browseHandoffs($, state) {
  closeList($, state);
  try {
    const { items } = await request($, "handoffs", {});
    if (items !== void 0) {
      if (items.length === 0) return $.ui.log(NO_HANDOFFS_NOTICE);
      state.list = { items, at: 0, shown: null };
      return $.ui.invalidate("ui.render");
    }
  } catch (error) {
    $.ui.log(`the handoffs are not listed: ${error?.message ?? error}`, { to: "debug" });
  }
  $.ui.log(LOAD_RETRY_NOTICE);
}
function pressKey($, state, e, next) {
  const { list } = state;
  if (list === null) return next(e);
  const takes = list.shown === true && !e.ctrl && !e.meta && !e.shift;
  if (takes && (e.key === "up" || e.key === "down")) {
    list.at = Math.min(list.items.length - 1, Math.max(0, list.at + (e.key === "down" ? 1 : -1)));
    $.ui.invalidate("ui.render");
    return {};
  }
  closeList($, state);
  if (takes && e.key === "return") {
    $.prompt.fill({ text: `/sw-load ${list.items[list.at].loadToken}` }).catch((error) => $.ui.log(`the prompt is not filled: ${error?.message ?? error}`, { to: "debug" }));
    return {};
  }
  return takes && e.key === "escape" ? {} : next(e);
}
function linesOfHeading(width) {
  const lines = [];
  for (const word of PICKER_HEADING.split(" ")) {
    const line = lines.at(-1);
    if (line !== void 0 && line.length + 1 + word.length <= width) lines[lines.length - 1] = `${line} ${word}`;
    else lines.push(word);
  }
  return lines;
}
var groupOf = ({ deliveredAt }) => deliveredAt === null ? PICKER_UNDELIVERED : PICKER_DELIVERED;
function rowOf({ loadToken, age, nextTask }) {
  const task = (nextTask ?? "").replace(/[\s\p{Cc}]+/gu, " ").trim().slice(0, HANDOFF_TASK_PREVIEW_CHARS);
  return [loadToken, age, task].filter(Boolean).join(" \xB7 ");
}
function listRows({ items, at }, width, budget) {
  const lines = linesOfHeading(width);
  const heading = budget >= lines.length + 3 ? lines : [];
  const position = budget >= 3;
  const room = budget - heading.length - (position ? 1 : 0);
  const named = room >= 2;
  const cost = (from2, to2) => to2 - from2 + 1 + (named ? groupOf(items[from2]) === groupOf(items[to2]) ? 1 : 2 : 0);
  let from = at;
  while (from > 0 && cost(from - 1, at) <= room) from -= 1;
  let to = at;
  while (to < items.length - 1 && cost(from, to + 1) <= room) to += 1;
  const rows = heading.map((text) => ({ children: text }));
  for (let i = from; i <= to; i += 1) {
    if (named && (i === from || groupOf(items[i]) !== groupOf(items[i - 1]))) rows.push({ bold: true, children: groupOf(items[i]) });
    rows.push({ inverse: i === at, children: `${i === at ? "\u276F" : " "} ${rowOf(items[i])}` });
  }
  if (position) rows.push({ dimColor: true, children: PICKER_POSITION(at + 1, items.length) });
  return rows;
}
function drawList($, state, e, next) {
  const { list } = state;
  if (list === null) return next(e);
  const { maxRows, bodyColumns, isCollapsed, hasSurvey } = e.props;
  const budget = Math.min(maxRows, Math.floor((e.viewport?.rows ?? Infinity) / 2));
  const shown = !isCollapsed && !hasSurvey && budget >= 1;
  if (!shown && list.shown !== false) $.ui.log(PICKER_HIDDEN_NOTICE);
  list.shown = shown;
  if (hasSurvey || budget < 1) return next(e);
  const { Box, Text } = $.ui.resolve(e);
  return Box({ flexDirection: "column", children: listRows(list, bodyColumns, budget).map((row) => Text({ ...row, wrap: "truncate" })) });
}
async function deliver($, state) {
  if (state.delivering) return;
  state.delivering = true;
  try {
    for (; ; ) {
      const command = state.commands.shift();
      const due = command ?? (state.idle ? state.stop : null);
      if (due === null) return;
      if (command === void 0) state.stop = null;
      try {
        if (due.kind === "load") await loadCommand($, state, due);
        else if (due.kind === "continue") await continueCommand($, due);
        else await continueStop($, state, due);
      } catch (error) {
        $.ui.log(`delivery failed: ${error?.message ?? error}`, { to: "debug" });
      }
    }
  } finally {
    state.delivering = false;
  }
}
function deliverSoon($, state, due) {
  $.clock.after(0, () => {
    state.commands.push(due);
    void deliver($, state);
  });
}
async function registerCommands($) {
  await $.command.register({ name: "sw-load", description: LOAD_COMMAND_DESCRIPTION, argumentHint: "[token]", isTerminalOnly: true });
  await $.command.register({ name: "sw-continue", description: CONTINUE_COMMAND_DESCRIPTION, isTerminalOnly: true });
}
async function registerTools($) {
  for (const [name, words] of Object.entries(TOOL_WORDS)) {
    await $.tool.register({ name, description: words.tool, inputSchema: TOOL_INPUT_SCHEMAS[name] });
  }
}
function register(on, options) {
  const state = instanceOf(options);
  mod = state;
  on("session.start", async ($, e, next) => {
    state.runtime = ccRuntimeOf(e);
    state.chain = state.chain.then(() => startOwner($, state));
    await state.chain;
    await registerTools($);
    await registerCommands($);
    return next(e);
  });
  on("session.load", async ($, e, next) => (await loadThenSwitch($, state, () => next(e))).result);
  on("tool.call", ($, e, next) => guardCall($, state, e, next));
  on("tool.run", { tool: Object.keys(TOOL_WORDS).map(ownToolFullNameOf) }, ($, e) => runTool($, state, e));
  on("turn.step", async function* ($, e, next) {
    if (e.agentId !== void 0) return yield* next(e);
    takeCheckpoint(state.step);
    const exchange = openExchange(state, e.turnId);
    try {
      await runStep($, e, next, state.step.checkpoint, exchange);
    } catch (error) {
      $.ui.log(`step failed: ${error?.message ?? error}`, { to: "debug" });
    }
    return yield* next(e);
  });
  on("turn.start", ($, e, next) => {
    if (e.agentId === void 0) {
      state.turns += 1;
      state.idle = false;
      state.stop = null;
    }
    return next(e);
  });
  on("turn.complete", async ($, e, next) => {
    if (e.agentId !== void 0) return next(e);
    takeCheckpoint(state.step);
    const { turns } = state;
    const { checkpoint } = state.step;
    const sessionId = e.reason === "answer" && state.runtime.continue === CONTINUE.AUTO ? await readSessionId($) : null;
    const result = await next(e);
    if (sessionId !== null && state.turns === turns) {
      state.stop = { kind: "stop", sessionId, checkpoint, turns };
      await deliver($, state);
    }
    return result;
  });
  on("session.state", async ($, e, next) => {
    state.idle = e.status === "idle";
    const result = await next(e);
    if (state.idle) await deliver($, state);
    return result;
  });
  on("command.run", { command: "sw-load" }, async ($, e) => {
    const { turns } = state;
    const token = e.args.trim();
    if (token === "") await browseHandoffs($, state);
    else deliverSoon($, state, { kind: "load", sessionId: await $.session.id(), token, turns });
    return {};
  });
  on("ui.render", { component: "AbovePrompt", surface: "terminal" }, ($, e, next) => drawList($, state, e, next));
  on("ui.key", { component: "Prompt" }, ($, e, next) => pressKey($, state, e, next));
  on("command.run", { command: "sw-continue" }, async ($) => {
    if (state.runtime.continue !== CONTINUE.AUTO) return { text: CONTINUE_UNSUPPORTED_NOTICE, isTextDisplayOnly: true };
    deliverSoon($, state, { kind: "continue", sessionId: await $.session.id() });
    return {};
  });
  on("ui.render", { component: "StatusLine" }, ($, e, next) => {
    if (state.notice !== null) return next({ ...e, props: { ...e.props, text: state.notice } });
    return state.reading === null ? next(e) : drawnReading($, state, e);
  });
}
export {
  AUTO_HANDOFF_OFF_MARK,
  BIND_DEADLINE_MS,
  BIND_FAILED_NOTICE,
  COMMIT_FAILED_NOTICE,
  CONTINUED_NOTICE,
  CONTINUE_COMMAND_DESCRIPTION,
  CONTINUE_RETRY_NOTICE,
  CONTINUE_UNSUPPORTED_NOTICE,
  DECLINED_NOTICE,
  DELIVERY_UNKNOWN_NOTICE,
  FOLLOWUP_FAILED_NOTICE,
  GATE_FAILED_NOTICE,
  KEPT_READ_FAILED_NOTICE,
  LOADED_NOTICE,
  LOAD_FAILED_NOTICE,
  LOAD_PARTIAL_NOTICE,
  LOAD_PLACE_TEXT,
  LOAD_REFUSED_NOTICE,
  LOAD_RETRY_NOTICE,
  LOCK_TIMEOUT_NOTICE,
  NOT_DELIVERED_NOTICE,
  NO_HANDOFFS_NOTICE,
  OWNER_UNREADY_DENIAL,
  PARTIAL_NOTICE,
  PICKER_DELIVERED,
  PICKER_HEADING,
  PICKER_HIDDEN_NOTICE,
  PICKER_POSITION,
  PICKER_UNDELIVERED,
  PIPE_STOPPED_NOTICE,
  RELOAD_GUIDANCE,
  REQUEST_DEADLINE_MS,
  STAGE_DEADLINE_MS,
  TOOL_DEADLINE_MS,
  UNSUPPORTED_NODE_NOTICE,
  enabled,
  loadSession,
  register,
  request
};
