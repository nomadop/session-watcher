// test/helpers/dsh-handoff-view.js — the handoff view of a session as the host's table holds it, built from the session's own log.
import { createHandoffLog, handoffViewOf } from '../../lib/harness/dsh/handoff-view.js';

/**
 * The handoff view of `session` over `events`, its whole log by default: the translation the table runs, with the surface and the ownership the session itself states.
 * @param {object} session a `Session` or a double that holds `id`, `surface.nodes` and `isOwnSeq`
 * `delivered(token)` is the view's delivery reader (`handoffViewOf`): the handoff of no token is delivered by default.
 * @param {object[]} [events]
 * @param {{ delivered?: (token: string) => (boolean|null) }} [options]
 */
export function handoffViewOfSession(session, events = session.snapshotEvents(), { delivered = () => false } = {}) {
  return handoffViewOf({ log: createHandoffLog(events), nodes: session.surface.nodes, isOwnSeq: seq => session.isOwnSeq(seq), sessionId: session.id, delivered });
}
