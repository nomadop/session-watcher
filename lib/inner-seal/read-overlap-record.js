// lib/inner-seal/read-overlap-record.js — the read overlap record: the plugin record the read guard leaves when a `read` result it let through returned mostly lines the context already holds.
// This module owns its name, its shape, its construction and its check; the writer (`dsh/src/read-guard.js`) builds the record here and its one reader, the inner monitor's fold (`dsh/src/inner-monitor-read.js`), applies `isReadOverlapRecord`. The host adapter puts the log's plugin-record namespace before the name to make the record's type.
// It names the call the way the log does, by turn, step and the model's call id, and holds neither a share, a path nor file text. It is no read block record: the read answered with its text, and the recall judge does not read it.

/** The read overlap record's name, without the log's plugin-record namespace. */
export const READ_OVERLAP_RECORD_NAME = 'inner-read-overlap';

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const isIndex = value => Number.isSafeInteger(value) && value >= 0;
const isText = value => typeof value === 'string' && value !== '';

/**
 * The data of a read overlap record: its version and the `turn`, `step` and `callId` of the call.
 * @param {{ turn: number, step: number, callId: string }} call
 */
export const readOverlapRecordOf = ({ turn, step, callId }) => ({ v: 1, turn, step, callId });

/** Whether `data` is a read overlap record's data: its version, a turn and a step, and a call id. */
export const isReadOverlapRecord = data => isObject(data) && data.v === 1 && isIndex(data.turn) && isIndex(data.step) && isText(data.callId);
