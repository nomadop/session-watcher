// lib/handoff-facts.js — the facts of a log that an automatic handoff reads and that are no content (`CONTEXT.md` Automatic Handoff): the observation types a host's Transcript Observation reducer states them in, and the values an input source takes.
// The names live here so that the reducers state, and the handoff policy reads, one vocabulary that no host owns. A fact observation is neither a Dialogue line nor a Measurement step, and `isFactObservation` is what each of those inputs leaves out; the values of `frameKind`, which rides on the observations of a handoff frame, are `lib/member-rows.js`'s.

/** An observation of the row the host logs for a call it started, which the model's proposal of it (the `tool-use`) is not: `{ toolUseId, name }`, `name` the name the row logs, `toolUseId` the call's qualified identity the proposal and its answer carry. The row is written before the host prepares the call, so a call it then skips has one. */
export const TOOL_EXECUTION = 'tool-execution';

/** An observation of the answer a result gives the call rows it cites: `{ toolUseId, callSeqs, succeeded }`, `callSeqs` the `sourceOrdinal`s of the `tool-execution`s it answers. The result's own content is its `tool-result`. */
export const TOOL_ANSWER = 'tool-answer';

/** An observation of what a message is to a handoff as an input: `{ source }`, one of `INPUT_SOURCES`, stated by the message's source and content blocks, never by a text the message renders. */
export const INPUT_SOURCE = 'input-source';

/** An observation of a record this plugin wrote into the log, in the neutral form: `{ record: { name, v, data } }`. */
export const SW_RECORD = 'sw-record';

/**
 * The values of an input source: `user` is a user's own message, whatever it holds, and a handoff's follow-up message too; `gesture` is a user's own message that is the handoff command alone; `entry` is the auto handoff's entry; `skill` is the host's injection of the handoff skill's instructions; `skill-call` is a model message that calls to load that skill; `payload` is a handoff load's payload message; `injection` is a message of any other kind the harness injected.
 */
export const INPUT_SOURCES = Object.freeze({
  USER: 'user',
  GESTURE: 'gesture',
  ENTRY: 'entry',
  SKILL: 'skill',
  SKILL_CALL: 'skill-call',
  PAYLOAD: 'payload',
  INJECTION: 'injection',
});

const FACT_TYPES = new Set([TOOL_EXECUTION, TOOL_ANSWER, INPUT_SOURCE, SW_RECORD]);

/**
 * Whether an observation states a fact of the log and no content.
 *
 * @param {{ type: string }} observation
 * @returns {boolean}
 */
export const isFactObservation = observation => FACT_TYPES.has(observation.type);
