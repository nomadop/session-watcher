// lib/harness/dsh/input-source.js — what a DSH message is to an automatic handoff as an input: the one rule that classifies a user message by its source and structure, or an assistant message by its calls, and never by the text it renders.
// The reducer states the classification as an `input-source` observation (`lib/handoff-facts.js`).
import { HANDOFF_SKILL } from '../../resource-key.js';
import { SKILL_TOOL } from '../../member-rows.js';
import { INPUT_SOURCES } from '../../handoff-facts.js';
import { AUTO_HANDOFF_KIND } from './auto-entry.js';
import { isLoadPayload } from './load-message.js';

const SKILL_INVOCATION_KIND = 'skill-invocation';

/** Whether a message source is the host's injection of `HANDOFF_SKILL`'s instructions: the user's slash invocation of it. */
export const isHandoffSkillInvocation = source => source?.kind === SKILL_INVOCATION_KIND && source.name === HANDOFF_SKILL;

/** Whether a list of content blocks holds a call of the skill tool for `HANDOFF_SKILL`: the model's load of it. A call whose arguments are no JSON object loads nothing. */
export function callsHandoffSkill(blocks) {
  return blocks.some((block) => {
    if (block?.type !== 'tool-call' || block.name !== SKILL_TOOL) return false;
    try {
      return JSON.parse(block.arguments)?.name === HANDOFF_SKILL;
    } catch {
      return false;
    }
  });
}

/** Whether a user's own message is the gesture of `HANDOFF_SKILL` and nothing else: one line that is the command and its arguments, in text blocks alone. The host reads the gesture anywhere in a message, and a message that says more, or carries an image or a file, is the task's own words, so any doubt reads as no gesture and the handoff begins at the host's injection instead. */
export const holdsHandoffGesture = message => Array.isArray(message?.content)
  && message.content.every(block => block?.type === 'text' && typeof block.text === 'string')
  && new RegExp(`^/${HANDOFF_SKILL}([ \\t][^\\n]*)?$`, 'u').test(message.content.map(block => block.text).join('\n').trim());

/**
 * The input source of a `user/message`, its `data` being `message`: a user's own message is the gesture when it is that alone and its own words otherwise, the follow-up message of a handoff load among them; the auto handoff's entry, the host's injection of the handoff skill and a load's payload are each their own; a message of any other source is an injection.
 * The source and the content blocks decide, never a text the message renders.
 *
 * @param {object} message
 * @returns {'user'|'gesture'|'entry'|'skill'|'payload'|'injection'}
 */
export function userInputSourceOf(message) {
  const source = message?.source;
  if (source?.kind === 'user') return holdsHandoffGesture(message) ? INPUT_SOURCES.GESTURE : INPUT_SOURCES.USER;
  if (source?.kind === AUTO_HANDOFF_KIND) return INPUT_SOURCES.ENTRY;
  if (isHandoffSkillInvocation(source)) return INPUT_SOURCES.SKILL;
  return isLoadPayload(source) ? INPUT_SOURCES.PAYLOAD : INPUT_SOURCES.INJECTION;
}

/**
 * The input source of an `assistant/message`, its content `blocks`: the model's call to load the handoff skill, or null for a message that is none.
 *
 * @param {object[]} blocks
 * @returns {'skill-call'|null}
 */
export const assistantInputSourceOf = blocks => (callsHandoffSkill(blocks) ? INPUT_SOURCES.SKILL_CALL : null);
