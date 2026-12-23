// lib/harness/claude-code/members.js — the members of a Claude Code session's surface: the rows the model sees, in file order.
// Claude Code logs no surface, so the members are read off the reducer's topology: the rows of the live root's `activePath` that hold content
// (an `epoch-boundary` among it) or state an input source. A row that states a fact alone (an SW Record), a queued copy and any other row
// that says nothing are none, and neither is a parallel call or result the chain passes by, nor a boundary off the live root.
// Their readers are those of what the model sees: `phaseOf` for the epoch's opening and the entry on the surface, `readyOf` for a payload
// behind the entry (`lib/auto-handoff/`).
import { INPUT_SOURCE, isFactObservation } from '../../handoff-facts.js';

const saysSomething = observation => !isFactObservation(observation) || observation.type === INPUT_SOURCE;

/** The members of one reading of a Source: `take` the reducer's batches as it gives them, `membersOf` the seqs of the members on `activePath`. */
export function createClaudeCodeMembers() {
  const lines = new Map();
  return {
    take(batches) {
      for (const batch of batches) {
        for (const observation of batch) {
          if (observation.sourceEntryId !== null && saysSomething(observation)) lines.set(observation.sourceEntryId, observation.sourceOrdinal);
        }
      }
    },
    membersOf: activePath => activePath.flatMap(id => lines.get(id) ?? []).sort((a, b) => a - b),
  };
}
