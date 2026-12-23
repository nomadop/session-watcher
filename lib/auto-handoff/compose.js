// lib/auto-handoff/compose.js — what an auxiliary call of the handoff policy is asked over: the point of the session's history it stops at, with the purpose, the tail and the route its caller gives.
// The call's transport and the meaning of its answer are not here: the host's `auxCall` port sends it, and the caller reads the answer.
import { startOf } from './phase.js';

/**
 * The request of an auxiliary call over the session `view` reads: `{ purpose, cut, tail, selection }`, where `cut` is the surface node a handoff in its pause began with, the history ending before it (`startOf`), and null with no handoff in its pause, the history then being the whole surface. A call made while a handoff is in its pause leaves out the handoff's own process, which a model asked something else would take up, and one made before the pause reads the surface whole; the point is read from the view as it stands where the caller composes, so a caller composes at the moment it takes its history from.
 *
 * @param {object} view the handoff view
 * @param {{ purpose: string, tail: string, selection: { provider: string, model: string, reasoningEffort?: string } }} call what only the caller knows
 * @returns {{ purpose: string, cut: number|null, tail: string, selection: object }}
 */
export function compose(view, { purpose, tail, selection }) {
  return { purpose, cut: startOf(view), tail, selection };
}
