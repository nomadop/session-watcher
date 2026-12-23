// lib/harness/claude-code/handoff-view.js — the handoff view of a Claude Code session: the whole log as Observations, the members of the
// surface and the reader of what the Store holds as delivered, put together as the automatic handoff's policy reads them at one moment.
// One translation serves the live feed and a cold read: the frames of the source driver feed the log, row by row or the Source at once.
// The view keeps the log's two readings apart, for their consumers differ: `observations` is the whole log by seq, which the readers of what
// happened read (a pause, a verdict, a preparation, the entry of an epoch, wherever it stands now); `nodes` is the members in model-visible
// order (`members.js`), which the readers of what the model sees read (the entry still on the surface, a payload that invalidates it). A
// Claude Code session inherits no prefix, so every seq is its own.
// A result is given as the policy reads it: the host answers a Mod tool with content blocks, so a `prepare_handoff` result is the text of its
// blocks.
import { TOOL_EXECUTION } from '../../handoff-facts.js';
import { PREPARE_HANDOFF_TOOL } from '../../member-rows.js';
import { sideTextOf } from '../../resource-attribution.js';

/**
 * The log of one session's Observations: `take(frame)` adds a frame of the source driver, a `replace` in place of all it held, and keeps the
 * frame's members. `observations()` is the log's Observations in seq order, the array the log's own, and `nodes()` the members of the last
 * frame, null before any.
 *
 * @returns {{ take: (frame: object) => void, observations: () => object[], nodes: () => (number[]|null) }}
 */
export function createHandoffLog() {
  let observations = [];
  let nodes = null;
  let preparations = new Set();
  function take({ transition, batches, facts, nodes: members }) {
    if (transition === 'replace') {
      observations = [];
      preparations = new Set();
    }
    // The facts ride beside the batches, and a fact of a row follows its content, as the reducer gave them.
    const taken = [...batches.flat(), ...facts].sort((a, b) => a.sourceOrdinal - b.sourceOrdinal);
    for (const observation of taken) {
      if (observation.type === TOOL_EXECUTION && observation.name === PREPARE_HANDOFF_TOOL) preparations.add(observation.toolUseId);
    }
    for (const observation of taken) {
      if (observation.type !== 'tool-result') {
        observations.push(observation);
        continue;
      }
      const content = preparations.has(observation.toolUseId) ? sideTextOf(observation.content) : observation.content;
      observations.push({ ...observation, content, isError: observation.isError === true });
    }
    nodes = members;
  }
  return { take, observations: () => observations, nodes: () => nodes };
}

/**
 * The handoff view of the session `sessionId` over `log`, `{ source: { sessionId }, observations, nodes, isOwn, delivered }` as
 * `lib/harness/dsh/handoff-view.js` gives it, or null while no frame has fed the log, whose members are not known.
 * The view borrows the log's arrays and copies neither: it serves the synchronous read it is taken for, and a reader takes a new one after
 * the next frame.
 *
 * @param {{ log: ReturnType<typeof createHandoffLog>, sessionId: string, delivered?: (token: string) => (boolean|null) }} parts
 * @returns {{ source: { sessionId: string }, observations: object[], nodes: number[], isOwn: (seq: number) => boolean, delivered: (token: string) => (boolean|null) }|null}
 */
export function handoffViewOf({ log, sessionId, delivered = () => null }) {
  const nodes = log.nodes();
  return nodes === null ? null : { source: { sessionId }, observations: log.observations(), nodes, isOwn: () => true, delivered };
}
