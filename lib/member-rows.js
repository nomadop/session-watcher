// lib/member-rows.js — the rows of a log that one Lineage Session holds (`CONTEXT.md` Lineage Session), and the frames
// of the log that bound them.
//
// A member is one Context Epoch (ADR 0033): its rows run from the row that opens the epoch to the row of its handoff
// start, and the read surface stops there, whatever the same Epoch went on to do. Both hosts' Transcript Observation
// reducers mark the two kinds of frame that decide this, and nothing else reads a host's native rows for it:
// - a handoff frame (`HANDOFF_FRAME`) is where a handoff begins: the auto handoff's entry, and a call of
//   `get_turn_skeleton` or `prepare_handoff`;
// - a replay frame (`REPLAY_FRAME`) is a tool-use the host wrote back into the context from what was stored, which is
//   no event of this session: `projectDialogue` leaves it and its result out, while the measurement reads it as any call.
// The mark is the observation's `frame`, and a handoff frame also states which it is as its `frameKind`: the entry, a
// skeleton call or a preparation call. Only the mark decides the member's rows; the kind is the handoff policy's fact.
// The tool names live here, a module that imports nothing, so both reducers and the DSH event facts can name them
// without a cycle.

/** The name of the tool whose call opens a handoff's note capture. */
export const TURN_SKELETON_TOOL = 'get_turn_skeleton';

/** The name of the tool that stores a handoff. */
export const PREPARE_HANDOFF_TOOL = 'prepare_handoff';

/** The registered name of DSH's skill load tool. */
export const SKILL_TOOL = 'skill';

/** The `frame` of an observation that begins a handoff. */
export const HANDOFF_FRAME = 'handoff';

/** The `frame` of a tool-use observation the host replayed from what a handoff stored. */
export const REPLAY_FRAME = 'replay';

/** The `frameKind` of the handoff frame that is the auto handoff's entry. */
export const ENTRY_FRAME_KIND = 'entry';

/** The `frameKind` of the handoff frame that is a call of `get_turn_skeleton`. */
export const SKELETON_FRAME_KIND = 'skeleton';

/** The `frameKind` of the handoff frame that is a call of `prepare_handoff`. */
export const PREPARE_FRAME_KIND = 'prepare';

/**
 * The `frameKind` of the handoff frame a call of tool `name` is, as the host names it: the bare name, or the
 * MCP-qualified name a Claude Code log carries, which ends in it; null for a call that begins no handoff.
 *
 * @param {string} name
 * @returns {'skeleton'|'prepare'|null}
 */
export function handoffFrameKindOf(name) {
  if (name.endsWith(TURN_SKELETON_TOOL)) return SKELETON_FRAME_KIND;
  return name.endsWith(PREPARE_HANDOFF_TOOL) ? PREPARE_FRAME_KIND : null;
}

/**
 * Whether a tool name is a call that begins a handoff (`handoffFrameKindOf`).
 *
 * @param {string} name
 * @returns {boolean}
 */
export const isHandoffFrameCall = name => handoffFrameKindOf(name) !== null;

/**
 * The rows of a log a lineage member holds, `{ from, to }`, both inclusive and either infinite.
 *
 * The log is all of `observations`, or with `createdAt` (epoch-ms, a historical member's handoff creation) the prefix
 * whose observations are not later than it. `from` is the row of the last `epoch-boundary` of that log, `-Infinity`
 * when it has none. `to` is the row before the first handoff frame after the boundary, so the row of the frame is
 * not held; with no frame it is the row before the first observation later than `createdAt`, and `Infinity` where
 * the log is held to its end. A row between the `to` of one member and the `from` of the next belongs to neither.
 *
 * @param {Array<{ type: string, sourceOrdinal: number, timestamp?: number|null, frame?: string }>} observations - in source order
 * @param {{ createdAt?: number }} [options]
 * @returns {{ from: number, to: number }}
 */
export function memberRowInterval(observations, { createdAt } = {}) {
  const late = createdAt === undefined ? -1 : observations.findIndex(observation => observation.timestamp != null && observation.timestamp > createdAt);
  const end = late < 0 ? observations.length : late;
  let boundary = -1;
  for (let i = 0; i < end; i++) if (observations[i].type === 'epoch-boundary') boundary = i;
  const frame = observations.slice(boundary + 1, end).find(observation => observation.frame === HANDOFF_FRAME);
  const stop = Math.min(frame?.sourceOrdinal ?? Infinity, late < 0 ? Infinity : observations[late].sourceOrdinal);
  return { from: boundary < 0 ? -Infinity : observations[boundary].sourceOrdinal, to: stop - 1 };
}

/**
 * Whether an interval holds a row.
 *
 * @param {{ from: number, to: number }} interval - `memberRowInterval`'s
 * @param {number} row
 * @returns {boolean}
 */
export const holdsRow = ({ from, to }, row) => from <= row && row <= to;
