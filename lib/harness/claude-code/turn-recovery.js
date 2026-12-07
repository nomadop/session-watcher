// lib/harness/claude-code/turn-recovery.js — the sentence that names what a Claude Code locator and a row number denote: the
// load page's host sentence.
//
// It names the Source's own file and the row numbering a reader will use, so it belongs to the Harness that decides what a
// locator and a row denote: shared Turn History prints the Source label it was handed and describes neither. The consumer is
// an LLM reading text, which is why the payload is a sentence rather than a code or a boolean.

// The load page's host sentence, after `LOAD_PAGE_NOTICE`.
export const TURN_NOTICE = 'Each session header names that session\'s transcript file; a row\'s number is that file\'s line as grep -n numbers it.';
