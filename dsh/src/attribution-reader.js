// dsh/src/attribution-reader.js — the reader of the attribution store for the readers of the recall judge and of the pruned readback that fold a log without the surface: the inner quote, the settlement report and the live inner monitor.
// A cold reader reads a log whole and asks, for the call a result answers, the Attribution Record the watcher fixed for it when the result arrived (`lib/store.js` `recallAttribution`); the live path takes the same record off the surface's completion of that frame (`lib/inner-seal/recall-projection.js`). It reads and decodes and never writes, and answers nothing it cannot read: a record this version does not read, no record and a store that fails to read are one and the same answer, null, which the judge takes as no evidence.
import { readRecord } from '../../lib/tool-evidence.js';

/**
 * The reader of the Attribution Records of `store`: `reader(sessionId)(toolUseId)` answers the record of that call of that session as `readRecord` decodes it, or null where the store holds none, the record is not one this version reads, or the read throws.
 * @param {{ recallAttribution: (sessionId: string, toolUseId: string) => (object|null) }} store
 * @returns {(sessionId: string) => ((toolUseId: string) => (object|null))}
 */
export const attributionReaderOf = store => sessionId => (toolUseId) => {
  try {
    return readRecord(store.recallAttribution(sessionId, toolUseId));
  } catch {
    return null;
  }
};
