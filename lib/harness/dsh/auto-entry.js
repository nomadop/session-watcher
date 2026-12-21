// lib/harness/dsh/auto-entry.js — the plugin's private user message that opens an auto handoff: its source kind, the input the host builds it from, the entry a session's surface owns and the ready handoff behind the entry its epoch owns.

/** The message's source kind, the plugin's own: no DSH producer writes it, and the DSH reducer reads it as any other kind, an arriving message observed as a `harness` text. */
export const AUTO_HANDOFF_KIND = 'session-watcher-auto-handoff';

/** The input of an entry message, as `createUserMessage` takes it: one text block holding `text`, whose source is the plugin's own kind and nothing else. */
export const autoEntryInput = text => ({ content: [{ type: 'text', text }], source: { kind: AUTO_HANDOFF_KIND } });

/**
 * The auto handoff's entry the session's current Context Epoch owns, `{ seq, owned }`, or null: the newest entry (`autoEntry`) that is still a node of the surface and stands behind the surface's newest epoch-opening node, so one a stock checkpoint kept in its tail is no entry of this epoch. It is `owned` while no load payload (`marker: 'payload'`) follows it on the surface; a handoff that is owned is the one the session's steps, its skeleton and its note submission go on with across host turns.
 * Nothing is kept: both arguments are the log's facts and the surface's order, so a live read and a cold one answer alike.
 * @param {Map<number, { epoch: boolean, marker: (string|null), autoEntry: boolean }>} facts the `seq → fact` Map of the session's events
 * @param {number[]} nodes the surface's seqs in model-visible order
 * @returns {{ seq: number, owned: boolean }|null}
 */
export function autoEntryOf(facts, nodes) {
  let openedAt = -1;
  for (const seq of nodes) {
    if (facts.get(seq).epoch && seq > openedAt) openedAt = seq;
  }
  let at = -1;
  nodes.forEach((seq, index) => {
    if (facts.get(seq).autoEntry && seq > openedAt && (at < 0 || seq > nodes[at])) at = index;
  });
  if (at < 0) return null;
  return { seq: nodes[at], owned: !nodes.slice(at + 1).some(seq => facts.get(seq).marker === 'payload') };
}

/**
 * The auto handoff's entry the log holds in the session's current Context Epoch, `{ seq, owned }`, or null: the newest entry (`autoEntry`) of all the facts, when it stands behind the newest epoch-opening fact (`epoch`). Unlike `autoEntryOf` it asks nothing of the surface for the entry itself, so an entry a seal replaced with its carrier is read as one still on it; the surface only answers `owned`, which is false once a load payload (`marker: 'payload'`) of a higher seq than the entry is a node of it.
 * @param {Map<number, { epoch: boolean, marker: (string|null), autoEntry: boolean }>} facts the `seq → fact` Map of the session's events
 * @param {number[]} nodes the surface's seqs in model-visible order
 * @returns {{ seq: number, owned: boolean }|null}
 */
function loggedEntryOf(facts, nodes) {
  let openedAt = -1;
  let entryAt = -1;
  for (const [seq, fact] of facts) {
    if (fact.epoch && seq > openedAt) openedAt = seq;
    if (fact.autoEntry && seq > entryAt) entryAt = seq;
  }
  if (entryAt < 0 || entryAt < openedAt) return null;
  return { seq: entryAt, owned: !nodes.some(seq => seq > entryAt && facts.get(seq).marker === 'payload') };
}

/**
 * The handoff an owned auto entry has been answered with, `{ seq, token }`, or null: the newest `tool/result` behind the entry (`loggedEntryOf`, `owned`) whose reply reads as a ready handoff (`ready`) and meets, by `owner` (its turn and step) and call id, a logged `tool/call` of `prepare_handoff` before it (`prepareCall`). `seq` is the result's own. A result that meets no such call, a reply that is no ready handoff, one that comes before the entry and a session with no owned entry give none; a session whose epoch changed after the entry owns none, so a handoff that has been continued is never continued again.
 * Only the session's own events count, the call and the result both: the facts hold the whole logical log, a fork's inherited prefix among it, and a preparation of that prefix is its parent's, so a session forked from a log that holds a ready handoff has none until it prepares its own. The entry is the log's and is not filtered, nor must its node still be on the surface: one a seal took off with the range it stood in, and an inherited one, own the epoch all the same.
 * Nothing is kept: the arguments are the log's facts, the surface's order and the session's own boundary, so a live read and a cold one answer alike.
 * @param {Map<number, { epoch: boolean, marker: (string|null), autoEntry: boolean, owner: { turn: unknown, step: unknown }, prepareCall: (string|null), ready: ({ callId: string, token: string }|null) }>} facts the `seq → fact` Map of the session's events
 * @param {number[]} nodes the surface's seqs in model-visible order
 * @param {(seq: number) => boolean} isOwn whether the event at `seq` is the session's own and not of the prefix a fork inherited, as `Session.isOwnSeq` answers
 * @returns {{ seq: number, token: string }|null}
 */
export function autoReadyOf(facts, nodes, isOwn) {
  const entry = loggedEntryOf(facts, nodes);
  if (entry === null || !entry.owned) return null;
  const calls = new Set();
  let ready = null;
  for (const [seq, fact] of facts) {
    if (!isOwn(seq)) continue;
    const at = JSON.stringify([fact.owner.turn, fact.owner.step]);
    if (fact.prepareCall !== null) calls.add(JSON.stringify([at, fact.prepareCall]));
    if (seq > entry.seq && fact.ready !== null && calls.has(JSON.stringify([at, fact.ready.callId])) && (ready === null || seq > ready.seq)) {
      ready = { seq, token: fact.ready.token };
    }
  }
  return ready;
}
