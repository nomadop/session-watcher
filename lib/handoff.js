// lib/handoff.js — Handoff Composition: the application helper that turns one measurement snapshot plus what
// the resource scores keep into the payload a handoff row stores, and one stored row back into the package a
// consumer reads.
//
// It owns kept-to-bucket identity binding, selected-line counts, bucket snapshot assembly,
// search terms, stored payload projection, and the wording a handoff answers with. Every filesystem, hash,
// clock and token-randomness capability is injected, so the composition is drivable without a real project
// tree and reads nothing else from the process.
import { normalize, resolve as resolvePath } from 'node:path';
import { readFileSync, statSync } from 'node:fs';
import { createHash, randomInt as cryptoRandomInt } from 'node:crypto';
import { charsToTokens } from './token-estimate.js';
import {
  HANDOFF_MAX_SUMMARY_CHARS, HANDOFF_MAX_NEXT_TASK_CHARS,
  HANDOFF_TOKEN_MAX_RETRIES, HANDOFF_TASK_PREVIEW_CHARS, DEFAULT_CTP,
} from './constants.js';

export const STOP_WORDS = new Set([
  'the','a','an','is','are','was','were','be','been','being','have','has','had','do','does',
  'did','will','would','could','should','may','might','shall','can','need','must','let','to',
  'of','in','for','on','with','at','by','from','as','into','through','during','before','after',
  'above','below','between','under','over','out','up','down','off','then','once','here','there',
  'when','where','why','how','all','each','every','both','few','more','most','other','some','such',
  'no','not','only','own','same','so','than','too','very','just','because','but','and','or','if',
  'while','about','this','that','these','those','it','its','i','we','they','them','my','our','your',
  'his','her','what','which','implement','add','fix','update','refactor','create','make','use',
  'using','new','file','code','function','method',
]);

// 256 short concrete nouns — memorable, distinct, pronounceable, non-offensive.
export const SUFFIX_WORDS = [
  // animals (40)
  'fox','owl','elk','hare','wren','lynx','seal','moth','crab','toad',
  'hawk','deer','bass','crow','dove','frog','goat','lark','mule','newt',
  'puma','slug','swan','wasp','wolf','bear','colt','duck','finch','heron',
  'orca','pike','robin','stoat','crane','grebe','egret','bison','raven','shark',
  // colors (24)
  'blue','jade','rust','teal','plum','gold','ruby','sage','amber','coral',
  'ivory','peach','blush','azure','cedar','onyx','opal','mauve','wine','lilac',
  'mocha','khaki','cream','ebony',
  // materials (24)
  'iron','oak','clay','silk','tin','wax','jute','lime','flint','steel',
  'brass','hemp','linen','glass','stone','slate','pine','birch','maple','ash',
  'wool','suede','tweed','balsa',
  // weather & sky (24)
  'rain','mist','dusk','dawn','snow','hail','gale','frost','storm','sleet',
  'fog','cloud','dew','blaze','lunar','solar','comet','flare','wind','north',
  'south','east','west','gust',
  // nature & terrain (40)
  'reef','dune','moss','fern','peak','cove','glen','bay','cliff','ridge',
  'creek','lake','pond','marsh','brook','grove','vale','knoll','bluff','ledge',
  'shoal','delta','gorge','field','trail','basin','heath','scrub','peat','ford',
  'cape','isle','spur','mesa','falls','inlet','shore','gully','atoll','fjord',
  // food & plants (24)
  'mint','fig','plumb','seed','root','herb','grain','berry','olive','mango',
  'basil','thyme','pecan','cocoa','clove','acorn','gourd','kelp','lotus','tulip',
  'poppy','daisy','ivy','palm',
  // tools & objects (24)
  'axle','gear','reel','bell','lens','flag','coin','rope','knot','ring',
  'lamp','nail','hook','arch','hinge','lever','wheel','valve','gauge','lathe',
  'anvil','wedge','clamp','prism',
  // shapes & concepts (24)
  'cube','node','grid','mesh','link','loop','dome','arc','span','tier',
  'slab','core','edge','axis','plane','helix','facet','nexus','orbit','pulse',
  'surge','flux','drift','spark',
  // music & sound (16)
  'harp','lute','flute','horn','chime','tempo','chord','fife','lyric','hymn',
  'tune','note','gong','viola','cello','oboe',
  // misc (16)
  'latch','quill','torch','flask','pouch','staff','crown','badge','crest','manor',
  'forge','vault','haven','guild','helm','craft',
];

const SECRET_PATTERNS = [
  /sk-[A-Za-z0-9]{16,}/g,
  /ghp_[A-Za-z0-9]{20,}/g,
  /github_pat_[A-Za-z0-9_]{20,}/g,
  /AKIA[0-9A-Z]{16}/g,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/g,
  /Bearer\s+eyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_.-]*/g,
  /xox[baprs]-[A-Za-z0-9-]+/g,
  /^[A-Z_]{2,}=[^\s]{4,}$/gm,
];

export function redactSecrets(text) {
  if (typeof text !== 'string') return text;
  let out = text;
  for (const re of SECRET_PATTERNS) {
    re.lastIndex = 0;
    out = out.replace(re, '[REDACTED]');
  }
  return out;
}

export function generateLoadToken(summary, nextTask, randomInt) {
  const source = (nextTask && nextTask.trim()) || String(summary || '').split('\n')[0] || '';
  const words = (source.toLowerCase().match(/[a-z][a-z0-9_-]{2,}/g) || [])
    .filter(w => !STOP_WORDS.has(w) && w.length > 3)
    .slice(0, 2);
  // R1-G: pad to exactly 2 leading words
  while (words.length < 2) words.push(SUFFIX_WORDS[randomInt(SUFFIX_WORDS.length)]);
  const suffix = SUFFIX_WORDS[randomInt(SUFFIX_WORDS.length)];
  return [...words, suffix].join('-').toLowerCase();
}

const isCjk = (ch) => {
  const c = ch.codePointAt(0);
  return (c >= 0x3400 && c <= 0x9FFF) || (c >= 0x3040 && c <= 0x30FF) || (c >= 0xAC00 && c <= 0xD7A3) || (c >= 0xF900 && c <= 0xFAFF);
};

export function cjkBigrams(text) {
  const out = [];
  const s = String(text || '');
  let run = '';
  const flush = () => {
    for (let i = 0; i + 1 < run.length; i++) out.push(run.slice(i, i + 2));
    run = '';
  };
  for (const ch of s) { if (isCjk(ch)) run += ch; else flush(); }
  flush();
  return out.join(' ');
}

export function buildFtsMatch(query, mode = 'plain') {
  const q = String(query || '');
  if (mode === 'advanced') return q;
  const terms = q.split(/\s+/).filter(Boolean);
  const parts = [];
  for (const t of terms) {
    // Split t into maximal same-script segments so every segment contributes tokens. Without
    // segmentation a mixed-script term would take the CJK branch whole and its non-CJK run would be
    // dropped in silence — the expression would match on CJK bigrams alone, leaving the Latin half
    // with no constraint against the index.
    let seg = '', segCjk = null;
    const emit = (s, isCjkSeg) => {
      const bg = isCjkSeg && cjkBigrams(s);
      if (bg) parts.push(...bg.split(' ').map(b => `"${b.replace(/"/g, '')}"`));
      // A segment that yields no bigrams — a non-CJK segment, or a CJK segment too short to pair —
      // falls back to its quoted text, because an empty FTS5 MATCH expression is a syntax error rather
      // than an empty result: a query made only of such segments has to come back a miss, not a throw.
      else parts.push(`"${s.replace(/"/g, '')}"`);
    };
    for (const ch of t) {
      const c = isCjk(ch);
      if (segCjk === null) { seg = ch; segCjk = c; }
      else if (c !== segCjk) { emit(seg, segCjk); seg = ch; segCjk = c; }
      else seg += ch;
    }
    if (seg) emit(seg, segCjk);
  }
  return parts.join(' ');
}

// Max bytes hashFileContent will read. A kept path may be any file a session read, so without a guard a
// multi-GB or special file would make readFileSync buffer unboundedly and OOM the process that runs it: an
// owner, which also serves the dashboard, or the DSH host.
export const HASH_MAX_BYTES = 8 * 1024 * 1024;

// sha256 hex of a file's bytes. Returns null on ANY fs error (ENOENT, permission), on a NON-REGULAR
// file (device/fifo/dir — never read it), or on a file over HASH_MAX_BYTES — so a missing/unreadable/
// pathological carried path never aborts prepare/load and never hangs the process. The caller treats
// null as "not-comparable" telemetry (spec decision 6 degradation). The statSync gate runs BEFORE any
// read, so an over-cap or special file is never buffered. (Chunked/streaming hashing of huge files is
// deliberately out of scope — ≤50 source-file carries; see §Considered & rejected.)
export function hashFileContent(absPath) {
  try {
    const st = statSync(absPath);
    if (!st.isFile() || st.size > HASH_MAX_BYTES) return null;
    return createHash('sha256').update(readFileSync(absPath)).digest('hex');
  } catch {
    return null;
  }
}

// The parameters `prepare_handoff` takes. What a handoff keeps is the tier of each resource (`apply_scores`), so a call
// that names files, skills or a segment is refused by the one reply every host gives.
export const PREPARE_PARAMETERS = ['summary', 'next_task', 'load_token', 'keywords'];

/** The names in `args` that `prepare_handoff` does not take, or null when there are none. */
export function unknownPrepareParameters(args) {
  const unknown = Object.keys(args ?? {}).filter(name => !PREPARE_PARAMETERS.includes(name));
  return unknown.length > 0 ? unknown : null;
}

export const unknownPrepareReply = (unknown) => ({
  status: 'error', error: 'unknown_parameters', parameters: unknown,
  instruction: `prepare_handoff takes ${PREPARE_PARAMETERS.join(', ')}; what a handoff keeps is set with apply_scores.`,
});

// ── Handoff Composition ──────────────────────────────────────────────────────

// The agent sees only what it needs to reload a file. Every per-entry telemetry key stays server-side —
// the stored row keeps the full record, and projection is RESPONSE-only.
const AGENT_ENTRY_KEYS = ['path', 'lines'];

function projectEntry(entry) {
  if (!entry || typeof entry !== 'object') return entry;
  const out = {};
  for (const key of AGENT_ENTRY_KEYS) if (entry[key] !== undefined) out[key] = entry[key];
  return out;
}

// The forward-slashed form of one resource key, which is already absolute, so applying it again is idempotent.
function canonicalResourcePath(rawPath) {
  return normalize(rawPath).split('\\').join('/');
}

// Sorted inclusive [start, end] runs over a line-number set.
function collapseLineRanges(lineNumbers) {
  const sorted = [...lineNumbers].sort((a, b) => a - b);
  if (sorted.length === 0) return undefined;
  const ranges = [];
  let start = sorted[0];
  let end = sorted[0];
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i] <= end + 1) { end = sorted[i]; continue; }
    ranges.push([start, end]);
    start = sorted[i];
    end = sorted[i];
  }
  ranges.push([start, end]);
  return ranges;
}

/**
 * Handoff Composition.
 *
 * @param {{ readBytes?: function, statFile?: function, hashFile?: function,
 *           now?: function, randomInt?: function }} capabilities
 */
export function createHandoffComposition({
  readBytes = (absPath) => readFileSync(absPath),
  statFile = statSync,
  hashFile = hashFileContent,
  now = Date.now,
  randomInt = (bound) => cryptoRandomInt(bound),
} = {}) {

  // Logical line count without allocating a UTF-8 string or array, gated on the same cap hashing uses so a
  // binary, huge or special file is never buffered. A file ending in a newline is not inflated by it.
  function countFileLinesBounded(absPath) {
    try {
      const stat = statFile(absPath);
      if (!stat.isFile() || stat.size > HASH_MAX_BYTES) return null;
      if (stat.size === 0) return 0;
      const buffer = readBytes(absPath);
      let newlines = 0;
      for (let i = 0; i < buffer.length; i++) if (buffer[i] === 0x0A) newlines++;
      return buffer[buffer.length - 1] === 0x0A ? newlines : newlines + 1;
    } catch { return null; }
  }

  // The stored payload shape: a plain array of entries, or `{ paths, skills }` once skills are kept.
  function payloadOf(entries, skills) {
    return skills.length ? { paths: entries, skills } : entries;
  }

  // The stored form of a next task in both modes: secrets redacted, an empty or absent one null.
  const redactNextTask = (nextTask) => nextTask != null && String(nextTask) !== '' ? redactSecrets(String(nextTask)) : null;

  // The input checks both modes share. A new handoff must pass a summary; a patch checks only the values the call passed.
  function checkInput({ summary, nextTask }, { creating }) {
    if (summary != null || creating) {
      if (typeof summary !== 'string' || summary.length === 0) {
        return { status: 'error', error: 'summary_required', instruction: newHandoffInstruction };
      }
      if (summary.length > HANDOFF_MAX_SUMMARY_CHARS) {
        return {
          status: 'error', error: 'summary_too_long', max_chars: HANDOFF_MAX_SUMMARY_CHARS,
          actual_chars: summary.length, instruction: 'Compress the summary and call prepare_handoff again.',
        };
      }
    }
    if (nextTask != null && String(nextTask).length > HANDOFF_MAX_NEXT_TASK_CHARS) {
      return {
        status: 'error', error: 'next_task_too_long', max_chars: HANDOFF_MAX_NEXT_TASK_CHARS,
        actual_chars: String(nextTask).length,
      };
    }
    return null;
  }

  /**
   * The text unit: token estimate and search terms of a summary and a next task.
   *
   * @param {{ summary: string, nextTask: string|null, ctp: object }} request both texts already redacted
   * @returns {{ summaryTokens: number, searchTerms: string }}
   */
  function composeText({ summary, nextTask, ctp }) {
    return {
      summaryTokens: Math.round(charsToTokens(summary, ctp || DEFAULT_CTP)),
      searchTerms: [cjkBigrams(summary), nextTask ? cjkBigrams(nextTask) : ''].filter(Boolean).join(' '),
    };
  }

  /**
   * The paths unit: what the resource scores keep, bound to the bucket snapshot, and the stats measured against
   * `measurement`. A kept file is a bucket candidate by its own key, so binding is exact; the one with no candidate
   * (a resource that holds no token) is `unmatched`.
   *
   * @param {{ kept: { files: { path: string, lines: number[] }[], skills: string[], keptTokens: number },
   *           measurement: object, filePaths: object[], ctp: object, projectRoot: string|null }} request
   *   `kept.files` is each non-N file with the ascending line numbers its tier selects, an entry of none stored without `lines`, `kept.skills` the skills at A and
   *   `kept.keptTokens` what the non-N resources contribute to the baseline now.
   * @returns {{ payload: string, keptPaths: number, keptTokens: number, preparedAtTurn: number, previousStats: string,
   *             bucketSnapshot: string }}
   */
  function composePaths({ kept, measurement, filePaths, ctp, projectRoot }) {
    // The candidate universe, frozen server-side. Every candidate is persisted un-truncated because a
    // truncated set would leave a stored `bucket_id` dangling; only a candidate a kept path resolves to pays
    // for a stat.
    const snapshotPaths = filePaths.map((row, index) => ({
      id: 'b' + index,
      raw_path: row.path,
      canonical_path: null,
      whole_ctp: row.tokens,     // a scope-labelled estimate, not a bound
      whole_bytes: null,
      lastTurn: row.lastTurn ?? null,
    }));

    const entries = kept.files.map(({ path, lines: numbers }) => {
      const lines = collapseLineRanges(numbers);
      const candidate = snapshotPaths.find(row => row.raw_path === path);
      const entry = { path, lines, bucket_id: candidate?.id ?? null, match_status: candidate ? 'exact' : 'unmatched' };
      if (candidate) {
        candidate.canonical_path = canonicalResourcePath(path);
        try { const stat = statFile(candidate.canonical_path); if (stat.isFile()) candidate.whole_bytes = stat.size; }
        catch { /* leave null */ }
      }
      entry.hp = hashFile(path);
      entry.total_line_count = countFileLinesBounded(path);
      // The ranges are already disjoint and sorted, so summing the inclusive spans double-counts nothing.
      entry.selected_line_count = (lines ?? []).reduce((n, [a, b]) => n + (b - a + 1), 0);
      return entry;
    });

    // Serialized only now: the loop above filled `canonical_path` and `whole_bytes` on the kept candidates.
    const bucketSnapshot = JSON.stringify({
      v: 1, ctp_version: ctp.version, root: projectRoot || null,
      total_candidates: snapshotPaths.length, paths: snapshotPaths,
    });

    const m = measurement.measurement;
    const bDefault = (m.B > 0 && m.cRatio > 0) ? m.bDefault : m.B;
    const dead = m.dead;
    const sessionFloor = m.sessionFloor || dead;
    const previousStats = {
      b_full: m.B, b_default: bDefault, g: m.gBar, mf: m.mf, br_exit: m.br,
      pp_exit: m.pp, turns: measurement.turnSeq, total_l: m.L,
      dead, session_floor: sessionFloor, residual: Math.max(0, m.L - m.B),
    };

    return {
      payload: JSON.stringify(payloadOf(entries, kept.skills)),
      keptPaths: entries.length,
      keptTokens: kept.keptTokens,
      preparedAtTurn: measurement.turnSeq,
      previousStats: JSON.stringify(previousStats),
      bucketSnapshot,
    };
  }

  // The columns a handoff no longer states: written null, never migrated.
  const RETIRED_COLUMNS = { discardedTokens: null, preparedStats: null };

  /**
   * One prepared handoff: the row a Store write takes and the response the producer reads.
   *
   * @param {{ input: { summary: string, nextTask?: string }, measurement: object, filePaths: object[], kept: object,
   *           ctp: object, projectRoot: string|null }} request
   *   `input.summary` is required: an omitted one is an error, answered before the text unit (`composeText`) and the
   *   paths unit (`composePaths`) run.
   * @returns {{ status: 'error', error: string } | { row: object, response: object, tokenSeed: object }}
   */
  function composePrepared({ input, measurement, filePaths, kept, ctp, projectRoot }) {
    const { summary, nextTask } = input ?? {};
    const invalid = checkInput({ summary, nextTask }, { creating: true });
    if (invalid) return invalid;

    // Redact FIRST: a secret must never reach the token, the search terms, or the stored row.
    const redSummary = redactSecrets(summary);
    const redNext = redactNextTask(nextTask);

    const text = composeText({ summary: redSummary, nextTask: redNext, ctp });
    const paths = composePaths({ kept, measurement, filePaths, ctp, projectRoot });

    return {
      row: {
        pathsToKeep: paths.payload, summary: redSummary, nextTask: redNext,
        summaryTokens: text.summaryTokens, keptTokens: paths.keptTokens, ...RETIRED_COLUMNS,
        preparedAtTurn: paths.preparedAtTurn,
        previousStats: paths.previousStats,
        searchTerms: text.searchTerms, bucketSnapshot: paths.bucketSnapshot,
      },
      response: { kept_paths: paths.keptPaths, kept_tokens: paths.keptTokens, summary_tokens: text.summaryTokens },
      tokenSeed: { summary: redSummary, nextTask: redNext },
    };
  }

  /**
   * A revision of an undelivered handoff: the paths unit is always taken afresh from `kept`, the text unit only where
   * the call passes a summary or a next task, and every other column of the stored row is written back as it was.
   *
   * @param {{ stored: object, input: object, measurement: object, filePaths: object[], kept: object, ctp: object,
   *           projectRoot: string|null, transcriptPath: string|null, keywordsPatched?: boolean }} request
   *   `stored` is the row `Store.getHandoffByToken` answers. `transcriptPath` is the calling watcher's. `keywordsPatched` says the call carried keywords, which the reply names among `patched`;
   *   the rows they register are the caller's to write (`lib/topic-register.js`), and the row has no column for them.
   * @returns {{ status: 'error', error: string } | { row: object, response: object, patched: string[] }}
   */
  function composePatched({ stored, input, measurement, filePaths, kept, ctp, projectRoot, transcriptPath, keywordsPatched = false }) {
    const { summary, nextTask } = input ?? {};
    const invalid = checkInput({ summary, nextTask }, { creating: false });
    if (invalid) return invalid;
    const patched = [['summary', summary], ['next_task', nextTask], ['keywords', keywordsPatched ? true : null]]
      .filter(([, value]) => value != null)
      .map(([name]) => name)
      .concat(['paths_to_keep', 'skills_to_keep']);

    const row = {
      summary: stored.summary, nextTask: stored.nextTask, summaryTokens: stored.summaryTokens,
      searchTerms: stored.searchTerms,
    };
    if (summary != null || nextTask != null) {
      // A passed value is redacted like a new one; a stored one already was.
      const effective = {
        summary: summary != null ? redactSecrets(summary) : stored.summary,
        nextTask: nextTask != null ? redactNextTask(nextTask) : stored.nextTask,
      };
      Object.assign(row, effective, composeText({ ...effective, ctp }));
    }

    const paths = composePaths({ kept, measurement, filePaths, ctp, projectRoot });
    Object.assign(row, {
      pathsToKeep: paths.payload, keptTokens: paths.keptTokens, ...RETIRED_COLUMNS,
      preparedAtTurn: paths.preparedAtTurn, previousStats: paths.previousStats,
      bucketSnapshot: paths.bucketSnapshot, transcriptPath,
    });

    const response = { kept_paths: paths.keptPaths, kept_tokens: paths.keptTokens, summary_tokens: row.summaryTokens };
    return { row, response, patched };
  }

  // Every token the insert path may try, in order. A UNIQUE collision is the only reason a later one is
  // reached, so the sequence is finite and the caller reports exhaustion rather than looping.
  function* candidateTokens(tokenSeed) {
    for (let attempt = 0; attempt < HANDOFF_TOKEN_MAX_RETRIES; attempt++) {
      yield generateLoadToken(tokenSeed.summary, tokenSeed.nextTask, randomInt);
    }
  }

  // The `instruction` of `summary_required`.
  const newHandoffInstruction = 'A new handoff needs a summary; to revise an undelivered handoff, pass its load_token with only the parameters to change.';

  const instructionFor = (loadToken) => `Handoff prepared. Token: ${loadToken}. Please use the context reset the host offers when ready.`;

  const searchExpression = (query, queryMode) => buildFtsMatch(String(query ?? ''), queryMode === 'advanced' ? 'advanced' : 'plain');

  function searchResponse(results) {
    if (!results.length) return { found: false };
    return {
      found: true, mode: 'search',
      results: results.map(row => ({
        load_token: row.loadToken, created_at: row.createdAt, next_task: row.nextTask,
        summary_preview: row.summaryPreview,
      })),
      instruction: 'Multiple matches. Call load_handoff with the desired load_token for the full package.',
    };
  }

  // The auto-match ambiguity list: this project has more than one undelivered handoff, so none of them may
  // be stamped and the caller names one instead.
  function ambiguityResponse(rows) {
    return {
      found: false, ambiguous: true,
      candidates: rows.map(row => ({
        load_token: row.loadToken, created_at: row.createdAt,
        next_task_preview: row.nextTask ? row.nextTask.slice(0, HANDOFF_TASK_PREVIEW_CHARS) : null,
      })),
    };
  }

  /**
   * One stored handoff row as the package a consumer reads. An entry is its path and kept `lines`; an entry the row
   * stored without `lines` reaches the consumer as its path alone.
   *
   * @param {object} row detached handoff row
   * @returns {object}
   */
  function projectDelivered(row) {
    let parsed;
    // A single corrupt row must not take the whole operation down.
    try { parsed = JSON.parse(row.pathsToKeep || '{}'); }
    catch { return { found: false, status: 'error', error: 'corrupt_handoff' }; }
    const rawPaths = Array.isArray(parsed) ? parsed : (parsed.paths || []);
    const paths = (Array.isArray(rawPaths) ? rawPaths : []).map(projectEntry);
    const skills = Array.isArray(parsed) ? undefined : (parsed.skills?.length ? parsed.skills : undefined);
    const out = {
      found: true, handoff_id: row.handoffId, load_token: row.loadToken, created_at: row.createdAt,
      summary: row.summary, paths_to_keep: paths,
    };
    if (row.projectId) out.project_dir = row.projectId;
    if (skills) out.skills_to_keep = skills;
    if (row.nextTask) out.next_task = row.nextTask;
    return out;
  }

  /**
   * The package `projectDelivered` gives, with the revision the row stands at: what a consumer commits against.
   *
   * @param {object} row detached handoff row
   * @returns {object}
   */
  function projectStaged(row) {
    const projected = projectDelivered(row);
    return projected.found ? { ...projected, revision: row.revision } : projected;
  }

  /**
   * The stored payload with each kept path re-hashed on THIS machine, or null when nothing needs stamping.
   *
   * A `hl` already present — the legitimate null of an unreadable file included — counts as stamped, so a
   * retry never re-hashes what was already judged not-comparable.
   *
   * @param {object} row detached handoff row
   * @param {{ projectRoot: string|null, force: boolean }} options
   * @returns {string|null} the JSON to store
   */
  function stampLoadHashes(row, { projectRoot, force }) {
    let payload;
    try { payload = JSON.parse(row.pathsToKeep || 'null'); } catch { return null; }
    const entries = Array.isArray(payload) ? payload : (payload && Array.isArray(payload.paths) ? payload.paths : null);
    if (!entries) return null;
    const missing = entries.some(entry => entry && typeof entry.path === 'string' && !('hl' in entry));
    if (!force && !missing) return null;
    for (const entry of entries) {
      if (!entry || typeof entry.path !== 'string') continue;
      entry.hl = hashFile(resolvePath(projectRoot || process.cwd(), entry.path));
    }
    return JSON.stringify(payload);
  }

  return {
    composePrepared,
    composePatched,
    checkInput,
    candidateTokens,
    createdAt: () => now(),
    instructionFor,
    searchExpression,
    searchResponse,
    ambiguityResponse,
    projectDelivered,
    projectStaged,
    stampLoadHashes,
    countFileLinesBounded,
  };
}
