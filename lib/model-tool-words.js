// lib/model-tool-words.js — the words of the model tools: a tool's description under `tool` and each parameter's under its name, in the
// `*_WORDS` of each tool and `HISTORY_RANGE_WORDS`, the `range` of the history tools. Every host registers them as they stand. A leaf: neither it
// nor what it imports reaches a `node:*` module, so a bundle for a host without them takes the words from here.
import { quotedTiers } from './resource-key.js';

export const WATCHER_STATUS_WORDS = Object.freeze({
  tool: "Report whether the Session Watcher is running, the dashboard URL where the host serves one, and one session's current reading: lamp, phase (the wallet clock's), br, u, gEma (smoothed context growth, tokens per call), L, B, model and alert.",
});

export const BUCKET_SUMMARY_WORDS = Object.freeze({
  tool: "List what the session's current context holds: each file and skill with its token size, beside the session id and the segment.",
});

export const SCORE_CANDIDATES_WORDS = Object.freeze({
  tool: 'List the resources the session holds and the tier each counts at.',
});

/**
 * The words of the `apply_scores` command, over the vocabulary `SCORE_TIERS` names: the tool's description and those of its two parameters, which the Claude Code tool and the DSH tool declare alike; what each tier holds is worded once, in `scoreCandidatesText` of `wire.js`.
 * `others` is optional and takes any tier of the vocabulary; a skill's tier but A resolves to its default N wherever it is given.
 */
export const APPLY_SCORES_WORDS = {
  tool: 'Set the tier each resource counts at toward the context a restart rebuilds, which is also what a handoff keeps of it; get_score_candidates lists the resources and the tiers.',
  scores: `{ "<key>": ${quotedTiers(' | ')} } for each resource to set; a key is the text of a get_score_candidates line before its bracketed tier, or a file's whole path`,
  others: `${quotedTiers(' | ')}: the tier of every resource scores leaves out, a skill left out under any of them but A; omit to leave them unchanged`,
};

const ARRAY_WORDS = "Keywords mark what this segment settled that a later session may need again and no file holds: a figure found, a standard or property set, a direction rejected, a term coined, a verbal authorization. Leave out commits, files, plans and progress. Pass none when nothing qualifies. Earlier handoffs' keywords carry over on their own; pass only new topics and new literals. A rejected literal may be resubmitted with the load_token, or left out.";
const TOPIC_WORDS = "The matter its literals settle, named in words that read without this conversation; or a topic as the load page or history_topics prints it, to add to it.";
const LITERALS_WORDS = "Short strings copied exactly as the conversation printed them, distinctive enough to turn up only where it was settled: a figure, a term, the user's own phrase, the decisive fragment of an error.";

/**
 * The words both hosts register for the parameter `keywords`: one text, since the schema each registers takes any value (a batch is refused item by item by `settleKeywords` of
 * `handoff-keywords.js`, never by the tool's own check) and so carries no description of its items.
 */
export const KEYWORDS_WORDS = Object.freeze({
  keywords: `${ARRAY_WORDS} Pass an array of { topic, literals } objects. topic: ${TOPIC_WORDS} literals: an array of strings. ${LITERALS_WORDS}`,
});

export const PREPARE_HANDOFF_WORDS = Object.freeze({
  tool: 'Store a handoff of the current work before the context reset the host offers. It keeps the files and skills the tiers set by apply_scores give, and returns the load token the next segment restores it by.',
  load_token: 'Token of a handoff to revise. Its kept files and skills are always taken afresh from the current tiers, so the token alone is a complete call after a rescore; summary and next_task change only where passed. An undelivered handoff keeps its token; a delivered one is immutable, so the revision is a new handoff under a new token. Omit to create one.',
  summary: 'Structured summary of the current work state',
  next_task: 'The task the handoff carries on, in one line, such as the user\'s request under way; handoffs are listed and found by it. On a revision "" clears it',
  keywords: KEYWORDS_WORDS.keywords,
});

export const TURN_SKELETON_WORDS = Object.freeze({
  tool: 'Write the current context epoch to a skeleton file and a notes file with one `## NOTE[T]` heading per block to fill, and return both paths, the snapshot id to submit against, and the protocol for filling them.',
});

export const SUBMIT_TURN_NOTES_WORDS = Object.freeze({
  tool: 'Commit the notes file the latest get_turn_skeleton wrote. Session Watcher locates that file itself, so no note text crosses the wire. All-or-nothing: every NOTE section must hold a note — in the notes file or stored by an earlier submission — and the snapshot must still be current.',
  snapshot_id: 'snapshot_id from get_turn_skeleton',
});

// What the `range` parameter of every history tool says of itself, the one text the three tools and both hosts read.
export const HISTORY_RANGE_WORDS = '`S{k}` a whole session of the lineage, `S{k}:{n}` one log row, `S{k}:{a}-{b}` rows a through b; '
  + 'the two ends may sit in different sessions, as in `S2:880-S6:4063` or `S2-S6`. Every address a history tool prints can be '
  + 'passed here as it is. Omit it to cover the whole lineage.';

export const HISTORY_NOTES_WORDS = Object.freeze({
  tool: 'Read the notes of the history behind the loaded handoff. A block is a stretch of one session\'s log: the user\'s '
    + 'messages in it and a note of what the assistant did there. Without a range it reads the newest blocks.',
});

export const HISTORY_GREP_WORDS = Object.freeze({
  tool: 'Find rows of the log and the notes behind the loaded handoff by literal text, as grep -F -i -n would.',
  q: 'Literals to find; a row holding any of them is a hit. Give several short fragments you are sure the log holds word for word rather than one long phrase.',
});

export const HISTORY_LOCATE_WORDS = Object.freeze({
  tool: 'Find the blocks whose notes, user messages or touched paths mention what you remember, when the exact wording is unknown. The blocks holding the most of them come back.',
  q: 'Words or short fragments you remember; a block need not hold all of them.',
});

/** The words both hosts register for `history_topics` and its parameters. */
export const HISTORY_TOPICS_WORDS = Object.freeze({
  tool: 'Find what earlier sessions of this project settled, by topic: list the titles a query matches or a folder holds, or read the rows a topic was settled in.',
  folder: 'A line ending in / as the load page or history_topics prints it.',
  query: 'Words of the matter you look for; topics whose title or literals hold them come back, best match first.',
  topic: 'A title as the load page or history_topics prints it; returns the rows it was settled in, newest first.',
});

export const LINEAGE_HEADLINES_WORDS = Object.freeze({
  tool: 'Read the headlines of chosen sessions of the lineage behind the handoff loaded into this session, such as an omitted run of the load reply\'s lineage. Returns one entry per chosen lineage member, oldest to newest.',
  k: 'Positions in the lineage, as numbers and closed ranges separated by commas, such as "3", "2-5" or "1,4-6". Each number is the k of an S{k} label and must name a session that has a headline.',
});
