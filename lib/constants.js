// Ring/queue caps for ledger arrays.
export const RECENT_STOP_EVENTS_LIMIT = 32;
export const RECENT_PROCESSED_HOOK_IDS_LIMIT = 128;

// Recognized declaration keys, not idle window durations. Pricing alone falls back to DEFAULT_CACHE_TTL.
export const SHORT_CACHE_TTL = '5m';
export const LONG_CACHE_TTL = '1h';
export const DEFAULT_CACHE_TTL = SHORT_CACHE_TTL;

// First matching Epoch Model rule wins: { match: RegExp, ttlMs: { short?: number, long?: number } }. Only the declared tier's configured milliseconds count.
export const PROMPT_CACHE_IDLE_TTL_TABLE = [
  { match: /deepseek/i, ttlMs: { short: 23.5 * 60 * 60_000, long: 23.5 * 60 * 60_000 } },
  { match: /claude|opus|sonnet|haiku|fable/i, ttlMs: { short: 4.5 * 60_000, long: 54 * 60_000 } },
  { match: /gpt|luna|terra|sol|astra/i, ttlMs: { short: 27 * 60_000, long: 11.5 * 60 * 60_000 } },
];

// C_m/C_h = cache-write price ÷ cache-read price. Whether that quotient moves with the prompt-cache TTL is
// a per-provider fact, so a row carries the shape of its own pricing: a TTL-keyed map where the provider
// prices the cache lifetime, and a scalar where one cache-write price covers every lifetime. Unknown models
// fall back by tier substring, never zero.
export const C_RATIO_TABLE = [
  // A keyed row prices its longer lifetime's cache write above its DEFAULT_CACHE_TTL one — equal entries do
  // not express invariance, a scalar row does, and a provider whose price does not move with the lifetime
  // takes one.
  // The quotient divides out the base input price, so one row covers every model a provider bills at the same
  // cache-write and cache-read multipliers, however far apart their absolute prices are; a model earns a row of
  // its own only where one of those multipliers differs. The lookup takes the first match, so such a row
  // precedes the broader one whose pattern also matches its ids.
  { match: /fable.?5.?(1|2)/i, ratio: { [DEFAULT_CACHE_TTL]: 50, [LONG_CACHE_TTL]: 80 } },
  { match: /(opus|sonnet).?5.?5/i, ratio: { [DEFAULT_CACHE_TTL]: 25, [LONG_CACHE_TTL]: 40 } },
  { match: /claude|opus|sonnet|haiku|fable/i, ratio: { [DEFAULT_CACHE_TTL]: 12.5, [LONG_CACHE_TTL]: 20 } },
  { match: /6.?(1|2).?(sol|terra|astra)/i, ratio: { [DEFAULT_CACHE_TTL]: 25, [LONG_CACHE_TTL]: 50 } },
  { match: /deepseek.*pro/i, ratio: 30 },
  { match: /deepseek/i, ratio: 50 },
];
// The ratio of a model no C_RATIO_TABLE row matches.
export const DEFAULT_C_RATIO = 30;

// Pricing presets — structure defined here, data maintained by user (spec §10.1).
// Each entry: { id, label, readPrice: $/1M cache-read, writePrice: $/1M cache-write (5min) }
// ratio = writePrice / readPrice = C_RATIO used by the EOQ model.
// At least one entry required for tests to validate preset source/drift detection.
export const MODEL_PRICING_PRESETS = [
  {
    id: "opus-5.5",
    label: "Claude Opus 5.5",
    readPrice: 0.2,
    writePrice: 5.0,
  },
  {
    id: "opus-4.8",
    label: "Claude Opus 4.8",
    readPrice: 0.5,
    writePrice: 6.25,
  },
  { id: "sonnet-5.5", label: "Claude Sonnet 5.5", readPrice: 0.1, writePrice: 2.5 },
  { id: "sonnet-5", label: "Claude Sonnet 5", readPrice: 0.2, writePrice: 2.5 },
  {
    id: "sonnet-4.6",
    label: "Claude Sonnet 4.6",
    readPrice: 0.3,
    writePrice: 3.75,
  },
  {
    id: "haiku-5.5",
    label: "Claude Haiku 5.5",
    readPrice: 0.05,
    writePrice: 0.625,
  },
  {
    id: "haiku-4.5",
    label: "Claude Haiku 4.5",
    readPrice: 0.1,
    writePrice: 1.25,
  },
  { id: "fable-5.2", label: "Claude Fable 5.2", readPrice: 0.2, writePrice: 10.0 },
  { id: "fable-5.1", label: "Claude Fable 5.1", readPrice: 0.25, writePrice: 12.5 },
  { id: "fable-5", label: "Claude Fable 5", readPrice: 1.0, writePrice: 12.5 },
  { id: "gpt-6.2-astra", label: "GPT 6.2 Astra", readPrice: 0.4, writePrice: 10.0 },
  { id: "gpt-6-astra", label: "GPT 6 Astra", readPrice: 1.0, writePrice: 12.5 },
  { id: "gpt-6.2-sol", label: "GPT 6.2 Sol", readPrice: 0.1, writePrice: 2.5 },
  { id: "gpt-6-sol", label: "GPT 6 Sol", readPrice: 0.2, writePrice: 2.5 },
  { id: "gpt-5.6-sol", label: "GPT 5.6 Sol", readPrice: 0.5, writePrice: 6.25 },
  { id: "gpt-6.1-terra", label: "GPT 6.1 Terra", readPrice: 0.05, writePrice: 1.25 },
  { id: "gpt-5.6-terra", label: "GPT 5.6 Terra", readPrice: 0.2, writePrice: 2.5 },
  { id: "gpt-6-luna", label: "GPT 6 Luna", readPrice: 0.01, writePrice: 0.125 },
  { id: "gpt-5.6-luna", label: "GPT 5.6 Luna", readPrice: 0.02, writePrice: 0.25 },
  {
    id: "deepseek-v4-flash",
    label: "DeepSeek v4 Flash",
    readPrice: 0.02,
    writePrice: 1.0,
  },
  {
    id: "deepseek-v4-pro",
    label: "DeepSeek v4 Pro",
    readPrice: 0.15,
    writePrice: 4.5,
  },
];

// Max context window in tokens by model family. 1M for extended-context models.
export const CONTEXT_WINDOW_TABLE = [
  { match: /test-short-window/i, window: 200_000 }, // test-only vehicle for cap-binding tests
  { match: /1m|-1m|opus-4-8/i, window: 1_000_000 },
  { match: /claude|opus|sonnet|haiku/i, window: 1_000_000 },
  { match: /deepseek/i, window: 1_000_000 },
];
export const DEFAULT_CONTEXT_WINDOW = 1_000_000;

export const RESERVED_OUTPUT = 32_000; // tokens reserved for model output
export const CTX_SAFETY_MARGIN = 8_000; // headroom before hard window cap

// v2.2-C5a: coalesced write-behind flush interval. The reader path schedules a dirty sid for
// flushing; the coalesced timer fires at most this often and re-reads the LIVE ledger at flush
// time (red line #5: never a captured snapshot). 2s balances disk I/O reduction (~30x fewer
// writes at 1Hz polling) against staleness window on crash.
export const COALESCED_PERSIST_MS = 2000;

// v2.2-C5b: adaptive keepalive idle gate threshold (monotonic, performance.now()).
// When no SSE clients are connected AND the last advance happened less than this many ms ago,
// the poll timer tick early-returns (skips redundant work). When SSE clients ARE connected the
// tick always runs (they need push updates). 5s chosen: longer than the 1s poll interval (so
// the gate fires after >=5 idle ticks), short enough that a reconnecting dashboard sees fresh
// data within one gate window.
export const IDLE_HEARTBEAT_MS = 5000;

// ── v3 continuous-B measurement layer (spec §9) ──────────────────────────────
// Model-id → chars-per-token lookup. Two-CTP: ASCII and CJK have different
// tokenizer efficiency. Empirically calibrated (reports/2026-07-14-ctp-cross-provider-measurement.md):
// a flat 3.2 underestimates B by 28% on Claude and 50%+ on CJK-heavy content.
// One `{ match, family, ascii, cjk }` row per calibrated tokenizer, or per family priced at one pair, its name the pattern, so an id that carries a
// vendor prefix before the name matches the row the bare id does; the lookup takes the first match. `family` is the row's display name.
// New rows: calibrate on the footing of docs/research/2026-11-02-post-attribution-read-edit-residual-analysis.md
// and docs/research/2026-11-25-gpt-deepseek-ctp-calibration.md.
export const CTP_TABLE = [
  { match: /claude/i, family: 'Claude', ascii: 2.45, cjk: 0.59 }, // Anthropic tokenizer (n=5881)
  { match: /deepseek/i, family: 'DeepSeek', ascii: 3.24, cjk: 0.94 }, // DeepSeek tokenizer (n=5265)
  { match: /gpt/i, family: 'GPT', ascii: 4.08, cjk: 1.0 }, // GPT family, pooled, CJK fixed (docs/research/2026-11-25-gpt-deepseek-ctp-calibration.md)
];
export const DEFAULT_CTP = { ascii: 3.0, cjk: 1.0 }; // conservative fallback for uncalibrated models

// Framing tokens a skill call's result is charged beside the tokens of the skill body it carries.
export const SKILL_FRAMING_TOKENS = 40;

// Known-ASCII extensions: charsToTokens skips the CJK regex scan (fast path). Spec §2.3.
export const ASCII_EXTS = ['.js', '.ts', '.tsx', '.jsx', '.css', '.scss', '.json', '.yaml', '.toml', '.env'];

export const DEPTH_HOT_LAP_COUNT = 3;   // backstop lap count at which depth bar → coral (display, spec §5)
export const MAG_VISIBLE_TICKS = 5;     // magazine tick slots; overflow shown as +N (display, spec §5)

// v3 churn tier thresholds (spec §2.3 — struggling detection, display gates).
export const CHURN_ELEVATED_THRESHOLD = 3.0;    // display: amber tier (path name + minibar)
export const CHURN_STRUGGLING_THRESHOLD = 5.0;   // display: coral tier + dir propagation
export const CHURN_STRUGGLING_REREADS = 2;       // display: min pure re-reads for struggling
export const WASTE_FLOOR = 2500;                 // display: absolute token-waste gate for coral tier + dir propagation

export const ALPHA_EMA = 0.06;            // g level smoothing (window ≈ 17 calls). |Δg|/g p50 ≈ α.
export const G_DELTA_CAP = 250;           // absolute per-call bound on |Δg|, in tokens/call
export const G_FLOOR = 100;               // lower clamp on the smoothed g the reads expose — keeps the Δ readout finite at cold start
export const MISS_CR_DROP = 0.95;         // classifyMiss: cacheRead < prevL × this → cache evicted
export const READ_OVERLAP_SHARE = 0.9;      // read guard: share of a read's returned lines the context holds word for word at which the monitor is told, inclusive; display only
export const RECALL_SHARE_HALF_LIFE = 32;   // classified main calls over which a call's weight in the expected recall share halves
export const RECALL_SHARE_ALPHA = 1 - 2 ** (-1 / RECALL_SHARE_HALF_LIFE);   // the share's per-call smoothing step

// ── post-v3 handoff + segment-GC constants (spec §11) ────────────────────────
export const GC_BATCH_LIMIT = 3;               // max expired sessions processed per GC sweep (per session-start)
export const GC_REPLAY_MAX_FILE_BYTES = 50_000_000;  // transcripts larger than this skip replay → snapshot fallback
export const GC_HANDOFF_MAX_AGE_DAYS = 90;     // handoff rows older than this are deleted during sweep
export const HANDOFF_MAX_SUMMARY_CHARS = 10000; // hard cap on summary length (reject)
export const HANDOFF_MAX_NEXT_TASK_CHARS = 2000; // hard cap on next_task length (reject)
export const LINEAGE_HEADLINE_TOKEN_BUDGET = 3000; // token budget of the headlines a load's `lineage` field keeps, the omitted
                                                   // runs not counted; must cover one entry carrying a CJK next_task of
                                                   // HANDOFF_MAX_NEXT_TASK_CHARS characters
export const HANDOFF_HOOK_TTL_DAYS = 7;        // Hook + auto-match ignore handoffs older than this
export const HANDOFF_HOOK_MAX_DISPLAY = 3;     // Max handoffs shown in additionalContext
export const HANDOFF_HOOK_QUERY_LIMIT = HANDOFF_HOOK_MAX_DISPLAY + 1; // 4th row = "more available" signal
export const HANDOFF_HOOK_TASK_PREVIEW_CHARS = 200; // Max chars of next_task shown in hook context
export const HANDOFF_HOOK_SOURCES = ['startup', 'clear']; // Hook only runs for these source values
export const NOTE_TOKEN_LIMIT = 800;           // hard per-note cap, scored as Math.round(charsToTokens(note, DEFAULT_CTP))
                                               // over the cap the whole submission is rejected — a note is never truncated
export const NOTE_PREVIEW_TOKENS = 100;        // per-note cap for a note a search of the log shows, whose job is recognition rather
                                               // than reading; the cut carries the same ` [truncated; N chars]` suffix a
                                               // projected u_text does, so the wire has one truncation idiom
export const LOCATE_CANDIDATES = 5;            // the most blocks one `history_locate` answer lists, the whole of each
export const HANDOFF_TOKEN_MAX_RETRIES = 5;    // load_token UNIQUE-collision retry attempts before double-suffix
export const SUFFIX_WORDS_COUNT = 256;         // size of curated noun list for token suffixes

// ── Working Tree cache bounds (Resource Attribution) ─────────────────────────
// Both bounds hold at once, and each is read by `createNodeWorkingTree`, which throws without them. The
// character bound counts UTF-16 code units of cached file text, so it is what limits resident memory; a
// text longer than the bound by itself is read but never cached.
export const WORKING_TREE_CACHE_ENTRIES = 256;
export const WORKING_TREE_CACHE_CHARS = 64_000_000;

// ── Structure cache bounds (File Valuation) ──────────────────────────────────
// Each is read by `cachedExtract` (`lib/structure-cache.js`), which throws without it; the entry bound and the character
// bound hold at once. An entry weighs the UTF-16 code units of its text plus `STRUCTURE_CACHE_LINE_CHARS` for each line of
// it, standing for the model the line expands into (an item with its line-number and body arrays), counted in code units
// of the same two bytes. The character bound counts that weight, so it limits resident memory as the Working Tree cache's
// does, and a result that weighs more than the bound by itself is extracted but never cached.
export const STRUCTURE_CACHE_ENTRIES = 256;
export const STRUCTURE_CACHE_CHARS = 128_000_000;
export const STRUCTURE_CACHE_LINE_CHARS = 256;

// ── Resource Attribution limits ──────────────────────────────────────────────
// What each member bounds; `createResourceAttribution` throws without every one, and
// `createToolEvidenceInterpreter` without `alignCells` and `evidenceFloor`. In one `attribute` call,
// `candidates`: files read; `fileBytes`: size of one file, by `stat`; `sideChars`: length of one side's
// text, beyond which the side is neither scanned nor matched; `decodeDepth`: container nesting followed
// when a side is JSON; `alignCells`: the call's whole budget of alignment work, its searches, its look for
// a longer run and its scan for ties together; `evidenceFloor`: the fewest consecutive lines a run needs
// to be placed by alignment. In a key relocation `alignCells` caps the cells of one alignment table and
// `evidenceFloor` is its `minTrim`: below 2 an equal last line would pin the recorded lines to the end of
// their file.
export const ATTRIBUTION_LIMITS = {
  candidates: 64,
  fileBytes: 16_000_000,
  sideChars: 100_000,
  decodeDepth: 6,
  alignCells: 4_000_000,
  evidenceFloor: 3,
};

// ── File Valuation thresholds ────────────────────────────────────────────────
// The UTF-16 code units a fill may spend on any path of nested layers at R, S and B, in nondecreasing order (`CONTEXT.md` File Valuation).
export const FILE_FILL_THRESHOLDS = Object.freeze({ R: 72, S: 360, B: 900 });

// The UTF-16 code units a fill may spend where a selection takes a threshold in place of a tier (`selectedLinesOf` of `lib/file-valuation.js`), in the unit of `FILE_FILL_THRESHOLDS`.
export const MERGED_FILL_CAP = 600;

// ── Cue width ────────────────────────────────────────────────────────────────
// The width of a text cue (`lib/cue.js`): what an inner seal row repeats of a slot's text, and what a note slot's head row repeats of its calls.
export const C_CUE_TEXT_CHARS = 60;
export const SLOT_CUE_CHARS = C_CUE_TEXT_CHARS;

// ── Note slot segmentation ───────────────────────────────────────────────────
// The parameters of the segmentation that cuts an Epoch's main calls into note slots. `naturalLengths` is the natural slot length, in main calls, of each class of the gap a slot may start after: `user`, `hostStop`, `distinct` and `indistinct`. `lookbackShare` is the share of `naturalLengths.distinct` that a cue is compared back over. `cueChars` is the width of the head cue.
export const SLOT_SEGMENTATION = Object.freeze({
  naturalLengths: Object.freeze({ user: 6, hostStop: 12, distinct: 18, indistinct: 24 }),
  lookbackShare: 0.5,
  cueChars: SLOT_CUE_CHARS,
});

// The fixed text a skeleton head row prints in place of the cue of a sealed row: the model reads that row's ordinal in
// the carrier that replaced it, not its text.
export const SEALED_HEAD_MARK = '(summarized)';

// The short mark a history display writes in place of the follow-up message a handoff load supplies, ahead of the handoff's
// next task (or, where that is unavailable, its token).
export const LOADED_LEAD_MARK = '[handoff loaded]';

// ── History read caps ────────────────────────────────────────────────────────
// The token cap on what a stored user text keeps and a printed log row shows. One cap serves both, so a stored text is
// never cut again by the interface that prints it.
export const U_TEXT_TOKENS = 200;
export const HISTORY_ROW_TOKENS = U_TEXT_TOKENS;
// The most hits `history_grep` lists in one answer, a hit row (a user row that is a hit among them) or the hit of a block's note each counting one; block headers, user rows printed as context rather than selected as hits, and the notes that were no hit are not counted.
export const HISTORY_GREP_ROWS = 30;
// How many blocks either side of the blocks that cover a range `history_grep` also searches when the range holds no hit.
export const HISTORY_GREP_NEIGHBOR_BLOCKS = 1;

// ── Handoff keywords ─────────────────────────────────────────────────────────
// The most distinct places (a block, or a row no block covers) a literal may turn up in for `prepare_handoff` to keep it. A literal is the pointer to where a thing was settled, so one that
// turns up in more places than this points at none of them. A literal over the limit is refused and never stored. The bound limits the number of places, as a share of
// `HISTORY_GREP_ROWS`, and guarantees no fit of their hits in one answer of `history_grep`: one block can take the whole of it. Where a literal is more common than that the fault is the
// fragment, and the reason it is refused with says to use a rarer one.
export const KEYWORD_MAX_UNITS = HISTORY_GREP_ROWS / 3;

// ── Topic directory ──────────────────────────────────────────────────────────
// The most differently grouped cuts of one page that `groupTopics` hands the page selector, which solves each of them exactly: the cost of laying out a page grows with it. A page may yield fewer; the cuts are what the priority orders of `lib/topic-grouping.js` produce, near-duplicates dropped.
export const TOPIC_CUTS = 3;
// The tokens the lines of the root page of the topic directory may take, and those of every page below it, each measured on the lines as printed (a folder line is its whole handle); the line that describes the section is no part of either. A page no layout fits in is still laid out, as cheaply as it can be, and may then exceed its capacity.
export const TOPIC_ROOT_TOKENS = 1000;
export const TOPIC_PAGE_TOKENS = 1000;
// The most titles one answer of a `history_topics` query lists, a title to a line; the topics that match beyond it are left out, and a closing line says so.
export const HISTORY_TOPICS_RESULTS = 20;
