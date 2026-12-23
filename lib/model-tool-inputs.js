// lib/model-tool-inputs.js — the input of each model tool as one zod declaration: `index.js` registers it with its tool, and the owner of
// `owner.js`, whose host checks no input, parses a call's input by it before it acts. `z` is the caller's zod.
import { queryLiteralsOf } from './history-grep.js';
import { HISTORY_RANGE_PATTERN } from './history-range.js';
import { parseLineagePositions } from './lineage-headlines.js';
import {
  APPLY_SCORES_WORDS, HISTORY_GREP_WORDS, HISTORY_LOCATE_WORDS, HISTORY_RANGE_WORDS, HISTORY_TOPICS_WORDS, LINEAGE_HEADLINES_WORDS,
  PREPARE_HANDOFF_WORDS, SUBMIT_TURN_NOTES_WORDS,
} from './model-tool-words.js';
import { SCORE_TIERS } from './resource-key.js';
import { HISTORY_QUERY_MESSAGE, INVALID_RANGE_MESSAGE, TOPICS_QUERY_MESSAGE, UNUSABLE_POSITIONS_MESSAGE } from './turn-tool-recovery.js';

export function modelToolInputs(z) {
  const range = () => z.string().regex(HISTORY_RANGE_PATTERN, INVALID_RANGE_MESSAGE).optional().describe(HISTORY_RANGE_WORDS);
  const query = message => z.union([z.string(), z.array(z.string())]).refine(v => queryLiteralsOf(v) !== null, { message });
  return {
    watcher_status: z.object({}),
    get_bucket_summary: z.object({}),
    get_score_candidates: z.object({}),
    // `z.any()` keeps the dynamic keys, an own `__proto__` among them, for the check of the scoring entry.
    apply_scores: z.object({
      scores: z.any().describe(APPLY_SCORES_WORDS.scores),
      others: z.enum(SCORE_TIERS).optional().describe(APPLY_SCORES_WORDS.others),
    }),
    // Passthrough, so a name `prepare_handoff` no longer takes reaches the check that refuses it.
    prepare_handoff: z.object({
      load_token: z.string().optional().describe(PREPARE_HANDOFF_WORDS.load_token),
      summary: z.string().optional().describe(PREPARE_HANDOFF_WORDS.summary),
      next_task: z.string().optional().describe(PREPARE_HANDOFF_WORDS.next_task),
      // Any value: what has no shape is refused item by item in the answer, never by this schema.
      keywords: z.any().optional().describe(PREPARE_HANDOFF_WORDS.keywords),
    }).passthrough(),
    get_turn_skeleton: z.object({}),
    submit_turn_notes: z.object({
      snapshot_id: z.string().describe(SUBMIT_TURN_NOTES_WORDS.snapshot_id),
    }),
    history_notes: z.object({ range: range() }),
    history_grep: z.object({ q: query(HISTORY_QUERY_MESSAGE).describe(HISTORY_GREP_WORDS.q), range: range() }),
    history_locate: z.object({ q: query(HISTORY_QUERY_MESSAGE).describe(HISTORY_LOCATE_WORDS.q), range: range() }),
    history_topics: z.object({
      query: query(TOPICS_QUERY_MESSAGE).optional().describe(HISTORY_TOPICS_WORDS.query),
      folder: z.string().optional().describe(HISTORY_TOPICS_WORDS.folder),
      topic: z.string().optional().describe(HISTORY_TOPICS_WORDS.topic),
    }),
    lineage_headlines: z.object({
      k: z.string().refine(v => parseLineagePositions(v) !== null, { message: UNUSABLE_POSITIONS_MESSAGE }).describe(LINEAGE_HEADLINES_WORDS.k),
    }),
  };
}
