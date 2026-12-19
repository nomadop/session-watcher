// lib/harness/dsh/dialogue-source.js — DSH DialogueSource Adapter.
// A read-only pull path: one call reads the complete Source, and resolves to a detached canonical
// multi-epoch observation snapshot. The Adapter is the only interpreter of `sourceLocator`; DSH uses the
// session id. `readSession` is the host's acquisition, injected so this module reads no store and no
// process-level session registry.

import { reduceDshSnapshot } from './transcript-observation.js';
import { CARRIER_WORDING, INNER_SEAL_KIND, userTextOf } from '../../inner-seal/carrier.js';
import { isSummarizedEnd } from './event-facts.js';

// The rows of the slots of a carrier's source or of a summary's end record (`{ slots, verbatimSeqs }`): the seqs of its source events, the first of them the seq it opens with, and the time of its event. A slot of a user's own message is that message whole, and any other slot is the line the carrier renders for it. The note of a slot with labels is the user's text as it is; an older slot's holds it behind a mark.
function slotRowsOf({ slots, verbatimSeqs }, time) {
  const verbatim = new Set(verbatimSeqs);
  return slots.map(({ seqs, labels, text }) => {
    const user = verbatim.has(seqs[0]) ? (labels === undefined ? userTextOf(text) : text) : null;
    return { time, seq: seqs[0], seqs: [...seqs], text: user ?? `${CARRIER_WORDING.slotLine(seqs, labels)}${text}`, user: user !== null };
  });
}

const isCarrier = event => event.type === 'user/message' && event.data?.source?.kind === INNER_SEAL_KIND;

// The slots of every inner-seal carrier of the log as rows, in log order, then those of the newest summary (`isSummarizedEnd`) when it stands after the last carrier: the summary covers the tail after the last seal, so its rows follow the carriers' end to end.
function carrierRowsOf(events) {
  const rows = events.flatMap(event => (isCarrier(event) && Array.isArray(event.data.source.slots) ? slotRowsOf(event.data.source, event.time) : []));
  const summary = events.findLast(isSummarizedEnd);
  const sealed = events.findLast(isCarrier);
  return summary !== undefined && (sealed === undefined || summary.seq > sealed.seq) ? [...rows, ...slotRowsOf(summary.data, summary.time)] : rows;
}

/**
 * @param {{ readSession: (sessionId: string) => Promise<{ events: object[] }> }} options - `readSession`
 *        resolves to a DSH v4 snapshot; only its `events` are read, since the header is the composition
 *        root's business (`projectId` via `lib/project-key.js`)
 * @returns {{ read: (sessionId: string, options?: { carrierRows?: boolean }) => Promise<{ status: 'ok', observations: object[], sealedSeqs: number[],
 *   carrierRows?: { time: number, seq: number, seqs: number[], text: string, user: boolean }[] }
 *   | { status: 'unavailable', observations: [] }> }} `read` answers `carrierRows` only where `options.carrierRows` asks
 *        for them: the rows are formatted from the carriers of the log and the summary of its pause that no carrier follows, so a
 *        read that does not ask never meets a carrier they cannot be made of. `sealedSeqs` are the seqs every inner-seal carrier of the whole log cites, ascending and each once, whatever bound a caller reads the observations under
 */
export function createDshDialogueSource({ readSession }) {
  return {
    async read(sessionId, { carrierRows = false } = {}) {
      let snapshot;
      // Acquisition failure is a read result, not application health, and not a reducer invariant
      // failure: only the acquisition itself is guarded here, so a reducer throw still propagates.
      try { snapshot = await readSession(sessionId); }
      catch { return { status: 'unavailable', observations: [] }; }
      const { observations, sealed } = reduceDshSnapshot(snapshot.events);
      return { status: 'ok', observations, sealedSeqs: sealed, ...(carrierRows ? { carrierRows: carrierRowsOf(snapshot.events) } : {}) };
    },
  };
}
