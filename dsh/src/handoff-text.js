// dsh/src/handoff-text.js — the handoff checkpoint and the lead of the follow-up a load supplies.
// The producers (`continue.js`, `load.js`) and the monitor (`inner-monitor-read.js`) share their wording.

const COMMAND_CHECKPOINT_LEAD = '[Session Watcher] Context cleared by /sw-continue. Handoff token: ';
const AUTO_CHECKPOINT_LEAD = '[Session Watcher] Context cleared for automatic handoff. Handoff token: ';

/** The text replacing the cleared surface, attributed to the command or to automatic handoff. */
export const checkpointText = (token, { automatic = false } = {}) => `${automatic ? AUTO_CHECKPOINT_LEAD : COMMAND_CHECKPOINT_LEAD}${token}`;

/** The token named by either form of handoff checkpoint, or null when absent. */
export function checkpointTokenOf(text) {
  if (typeof text !== 'string') return null;
  const lead = [COMMAND_CHECKPOINT_LEAD, AUTO_CHECKPOINT_LEAD].find(each => text.startsWith(each));
  if (lead === undefined) return null;
  return text.slice(lead.length) || null;
}

/** A value as a JSON string, so it reads back whole, with each slash that follows whitespace escaped (`\/` is `/` in JSON): inside such a string only that slash can begin a whitespace-bounded `/name` token. */
export const quoted = value => JSON.stringify(value).replace(/(?<=\s)\//g, '\\/');

/** The opening sentence of a loaded handoff's follow-up message. */
export const loadedLead = token => `Handoff ${quoted(token)} is loaded.`;

const LEAD_PATTERN = /^Handoff ("(?:[^"\\]|\\.)*") is loaded\./;

/** The token a follow-up message opens by naming, or null for any text that does not open with the sentence `loadedLead` writes. */
export function loadedTokenOf(text) {
  const match = typeof text === 'string' ? LEAD_PATTERN.exec(text) : null;
  if (match === null) return null;
  try {
    const token = JSON.parse(match[1]);
    return typeof token === 'string' ? token : null;
  } catch {
    return null;
  }
}
