// lib/harness/dsh/turn-recovery.js — the sentence that names what a DSH locator and a row number denote: the load page's host sentence.
//
// It names the Source's own id and the row numbering a reader will use, so it belongs to the Harness that decides what a locator and a row denote: shared Turn History prints the Source label it was handed and describes neither.
// Each session's row number is that session's event `seq`, the address `EVENT_READ_TOOL` dereferences with the session id.

import { EVENT_READ_TOOL } from './event-read.js';

const NOTICE = `Each session header names that session's id; read a row in full with ${EVENT_READ_TOOL}(session_id, seq).`;

/**
 * The DSH turn-recovery sentences: `notice` follows `LOAD_PAGE_NOTICE` at the head of the load page and names `EVENT_READ_TOOL` as the way to dereference an address this harness's rows carry.
 *
 * @returns {{ notice: string }}
 */
export function createDshTurnRecovery() {
  return { notice: NOTICE };
}
