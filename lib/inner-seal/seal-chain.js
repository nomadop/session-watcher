// lib/inner-seal/seal-chain.js — the seal chain: the one definition, for every reader of a session log, of which carrier is a seal the log shows whole.
// A seal is the chain the monitor shows: an attempt record with a message tail, the call record that names the attempt, and the carrier that cites that call record, all of one Context Epoch. A harness adapter translates what its events say into the neutral entry fields this module reads and decides nothing of the chain: `epochStart` (the event opens the next Context Epoch), `attempt: true` (an attempt record, the event's own `seq` its id), `call: { attempt }` (a call record naming the attempt's seq) and `commit: { call }` (the event is a carrier of the shape a seal commits, `call` the seq of the call record it cites first).
// The Epoch is counted here from the entries' own `epochStart`, so a reader that keeps no source fold has the same count. An entry is read in this order: the entry's attempt and call record are registered, its commit is judged, and only then does the epoch count one more, so that an entry that starts an epoch is registered and judged in the epoch it ends.
// The attempt a call record names must be one the chain holds, and a second call record of one attempt replaces the first: a carrier is a seal only where it cites the call record the attempt last recorded.

/**
 * A chain over one session's entries, fed in log order.
 * `push(entry)` answers `{ sealed }`: whether the entry is a carrier that completes a seal.
 * @returns {{ push: (entry: { seq: number, epochStart?: true, attempt?: true, call?: { attempt: number }, commit?: { call: number } }) => { sealed: boolean } }}
 */
export function createSealChain() {
  // attempt record seq → { epoch, callSeq }
  const attempts = new Map();
  // call record seq → the attempt it names
  const callAttempt = new Map();
  // The count of epoch starts before the entry in hand.
  let epoch = 0;

  function push({ seq, epochStart, attempt, call, commit }) {
    if (attempt !== undefined) attempts.set(seq, { epoch, callSeq: null });
    if (call !== undefined) {
      const named = attempts.get(call.attempt);
      if (named !== undefined) {
        named.callSeq = seq;
        callAttempt.set(seq, call.attempt);
      }
    }
    let sealed = false;
    if (commit !== undefined) {
      const holder = attempts.get(callAttempt.get(commit.call));
      sealed = holder !== undefined && holder.epoch === epoch && holder.callSeq === commit.call;
    }
    if (epochStart === true) epoch += 1;
    return { sealed };
  }

  return { push };
}
