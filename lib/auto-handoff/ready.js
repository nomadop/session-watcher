// lib/auto-handoff/ready.js — the handoff an auto handoff's model has prepared and not yet delivered, and the refusal of every tool call but its revision while it stands, read off a handoff view (`reads.js`).
// The continuation reads it to deliver the handoff at a stop point and the guard of the tools reads it to keep the model from keeping the stop point away. It is not the `ready` phase of `phase.js`: that one is a pause's, read from the first skeleton call, and this one asks for no pause.
import { INPUT_SOURCES } from '../handoff-facts.js';
import { PREPARE_HANDOFF_TOOL } from '../member-rows.js';
import { executionsAnswered, factsOf, readyTokenOf } from './reads.js';

const { ENTRY, PAYLOAD } = INPUT_SOURCES;

/** What the model is told when its call is refused: the reason the host shows as the call's error. */
export const PREPARED_HANDOFF_DENIAL = 'A handoff is prepared and not yet loaded: end the turn with one short line. To revise it, call prepare_handoff with the same load_token.';

/**
 * The handoff an owned auto entry has been answered with and nothing has delivered, `{ seq, token }`, or null: the newest result behind the entry whose reply reads as a ready handoff and answers a logged execution of `prepare_handoff`, the row it cites (`executionsAnswered`), as a pause's ready handoff does. `seq` is the result's own.
 * The entry is the newest one of the whole log, when it stands behind the last epoch the log opened. It asks nothing of the surface for the entry itself, so an entry a seal replaced with its carrier is read as one still on it; the surface only answers whether the entry is owned, which it is not once a load payload of a higher seq than the entry is a node of it. A result that answers no such execution, a reply that is no ready handoff, one that comes before the entry and a session with no owned entry give none; a session whose epoch changed after the entry owns none, so a handoff that has been continued is never continued again.
 * Only the session's own events count, the execution and the result both: the log holds the whole logical log, a fork's inherited prefix among it, and a preparation of that prefix is its parent's, so a session forked from a log that holds a ready handoff has none until it prepares its own. The entry is the log's and is not filtered: an inherited one owns the epoch all the same.
 * Whether that handoff has been delivered is the view's to say (`delivered`), asked of the newest one alone: a delivered handoff is no ready handoff, and an older preparation the Store holds undelivered does not become the ready one for it, since `prepare_handoff` without a token makes another handoff beside the first. A delivery the view cannot state leaves none ready, so nothing is delivered or refused on a guess.
 * Nothing is kept: the view is the log's own, the surface's order, the session's own boundary and the Store's delivery record, so a live read and a cold one answer alike.
 *
 * @param {object} view the handoff view
 * @returns {{ seq: number, token: string }|null}
 */
export function readyOf(view) {
  const facts = factsOf(view);
  const { epochs, inputs, answers, results } = facts;
  let entry = -1;
  for (const [seq, source] of inputs) if (source === ENTRY && seq > entry) entry = seq;
  if (entry < 0 || entry < (epochs.at(-1) ?? -1)) return null;
  if (view.nodes.some(seq => seq > entry && inputs.get(seq) === PAYLOAD)) return null;
  let ready = null;
  for (const answer of answers) {
    const seq = answer.sourceOrdinal;
    if (seq <= entry || !answer.succeeded || !view.isOwn(seq) || !results.has(seq)) continue;
    if (!executionsAnswered(facts, answer, PREPARE_HANDOFF_TOOL).some(callSeq => view.isOwn(callSeq))) continue;
    const token = readyTokenOf(results.get(seq));
    if (token !== null) ready = { seq, token };
  }
  return ready !== null && view.delivered(ready.token) === false ? ready : null;
}

/** Whether a call of the tool `toolName` revises the prepared handoff, which `prepare_handoff` with its token does and leaves it ready: the one call a ready handoff does not refuse, whatever the view holds. */
export const revisesPreparedHandoff = toolName => toolName === PREPARE_HANDOFF_TOOL;

/**
 * The decision on a call of the tool `toolName` while the session owns a ready handoff (`readyOf`): `{ allow: true }`, or `{ allow: false, text }` with the model's `PREPARED_HANDOFF_DENIAL`. Only a call that revises the handoff passes (`revisesPreparedHandoff`); the continuation delivers a ready handoff only at a stop point, which a model that keeps calling tools keeps away. The delivery of the handoff ends it, and so does a new Context Epoch, so every call is allowed again.
 *
 * @param {object} view the handoff view
 * @param {string} toolName
 * @returns {{ allow: true }|{ allow: false, text: string }}
 */
export function guardOf(view, toolName) {
  return revisesPreparedHandoff(toolName) || readyOf(view) === null ? { allow: true } : { allow: false, text: PREPARED_HANDOFF_DENIAL };
}
