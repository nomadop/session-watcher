// dsh/src/handoff-text.js — the text of the DSH handoff checkpoint, whose producer (`continue.js`) and reader (the monitor, `inner-monitor-read.js`) share its wording.
// The opening sentence of the follow-up a load supplies is every host's (`lib/loaded-lead.js`).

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
