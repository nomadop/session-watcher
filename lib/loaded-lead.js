// lib/loaded-lead.js — the opening sentence of a loaded handoff's follow-up message, which every host's writer and reader share: the sentence, the token a text opens by naming, what a history shows in place of such a text, and `quoted`, the quoting the sentence and a load's other values are written with.
import { LOADED_LEAD_MARK } from './constants.js';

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

/**
 * How a history shows a stored user text: one that opens with the sentence `loadedLead` writes, whoever wrote it, reads as `LOADED_LEAD_MARK` and the next task of the handoff its token names, or the token where that handoff is unknown or has no next task; every other text is its own.
 * @param {string} text
 * @param {{ getHandoffByToken: (token: string) => ({ nextTask?: string|null }|null|undefined) }} store
 */
export function loadedDisplayOf(text, store) {
  const token = loadedTokenOf(text);
  if (token === null) return text;
  return `${LOADED_LEAD_MARK} ${store.getHandoffByToken(token)?.nextTask || token}`;
}
