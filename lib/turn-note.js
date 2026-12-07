// lib/turn-note.js — Turn Note capture: the current-epoch suffix, the note slots and Turns it covers, the validations a
// capture must pass, and the Turn Record rows a submission writes.
//
// One helper answers "which slots and Turns is this capture about", so the skeleton and the submission cannot see
// different ones. Nothing here reads a Source, a file or the Store: observations, the Source's sealed seqs, parsed note
// sections and the session's Turn Records all arrive as data, so a caller can order its own reads and writes around
// the validations below.
import { enumerateDialogueEntities, enumerateDialogueLines } from './dialogue-fold.js';
import { activePathOrdinals, buildSearchTerms, storedUText } from './turn.js';
import { charsToTokens } from './token-estimate.js';
import { DEFAULT_CTP, NOTE_TOKEN_LIMIT } from './constants.js';

/**
 * The note slots and History Turns of the current Context Epoch selected for handoff. The Epoch starts after the last
 * `epoch-boundary` whose ordinal is not above the upper bound, looked for among ALL observations: a new Claude Code
 * root row emits its `epoch-boundary` and its `turn-boundary` on one row, so cutting the observations at the bound first
 * would find the boundary before it and take the Epoch before in. The capture keeps the rows strictly before the upper
 * bound.
 *
 * With `upTo`, the auto handoff entry's `sourceOrdinal`, the bound is that entry: the capture keeps the conversation
 * strictly before it, including the last working turn up to that point. Without it, the manual capture, the bound is the
 * greatest ordinal of a History Turn head in the Epoch, which is the head of the turn asking for the capture — a head sits
 * on the row that carries the user's words, so parallel questions answered in the other order than they were asked are
 * why it is the greatest and not the last in line order — and an Epoch with no head holds nothing. From the bound on both
 * take one path, and so the question of a last head that is an answer stays inside the capture while the answer does not.
 * The skeleton and a later submission use the same bound.
 *
 * `records` are the session's Turn Records as the Store lists them. Those whose anchor the address table of the
 * observations places inside the capture are the stored boundaries `groupSlots` freezes; a frozen slot carries its
 * `stored` record. `sealedSeqs` are the Source's sealed rows, none for a harness with no seal.
 * When `resourceKeysOf` is given it supplies `pair.resourceKeys` for each paired call before grouping.
 *
 * @param {{ observations: object[], dialogueProjection: object, resourceKeysOf?: (pair: object) => string[], upTo?: number,
 *           records?: object[], sealedSeqs?: number[], params?: object }} args
 * @returns {{ turns: object[], slots: object[], entities: object[], sealed: Set<number> }} `turns` ordered by the ordinal
 *          of their heads, each keeping the lines it was grouped with; `slots` and `entities` as `groupSlots` and
 *          `enumerateDialogueEntities` give them, the frozen slots adding `stored`
 */
export function captureCurrentEpochTurns({
  observations, dialogueProjection, resourceKeysOf, upTo, records = [], sealedSeqs = [], params,
}) {
  let boundaryAt = -1;
  for (let i = 0; i < observations.length; i++) {
    const observation = observations[i];
    if (observation.type === 'epoch-boundary' && (upTo === undefined || observation.sourceOrdinal <= upTo)) boundaryAt = i;
  }
  const epoch = observations.slice(boundaryAt + 1);
  const lowerOrdinal = boundaryAt === -1 ? -Infinity : observations[boundaryAt].sourceOrdinal;
  let upper = upTo;
  if (upper === undefined) {
    const { folds } = dialogueProjection.project(epoch);
    const heads = dialogueProjection.groupTurns(enumerateDialogueLines(folds)).map(turn => turn.sourceOrdinal);
    upper = heads.length === 0 ? -Infinity : Math.max(...heads);
  }
  const { folds } = dialogueProjection.project(epoch.filter(observation => observation.sourceOrdinal < upper));
  if (resourceKeysOf) {
    for (const fold of folds) {
      for (const pair of fold.toolPairs) pair.resourceKeys = resourceKeysOf(pair);
    }
  }
  const entities = enumerateDialogueEntities(folds);

  const ordinals = activePathOrdinals(observations);
  const stored = [];
  const frozenAt = new Map();
  for (const record of records) {
    const ordinal = ordinals.get(record.anchorUuid);
    if (ordinal === undefined || ordinal < lowerOrdinal || ordinal >= upper) continue;
    stored.push({ sourceOrdinal: ordinal, slotEnd: record.slotEnd ?? null, hasNote: Boolean(record.note) });
    if (record.note) frozenAt.set(ordinal, record);
  }
  const grouped = dialogueProjection.groupSlots(enumerateDialogueLines(folds), { entities, stored, sealed: sealedSeqs, params });
  return {
    turns: grouped.turns.sort((a, b) => a.sourceOrdinal - b.sourceOrdinal),
    slots: grouped.slots.map(slot => (slot.frozen ? { ...slot, stored: frozenAt.get(slot.key) } : slot)),
    entities,
    sealed: new Set(sealedSeqs),
  };
}

// The anchor a slot's Turn Record is stored under: the stored record's own for a frozen slot, else the row of its head.
const slotAnchorOf = slot => (slot.frozen ? slot.stored.anchorUuid : slot.head.sourceEntryId);
const slotTimestampOf = slot => (slot.frozen ? slot.stored.sourceTimestamp : slot.head.timestamp);

// The records a capture writes: one per slot, each carrying the History Turn whose head is the anchor it is stored
// under, and one per Turn no slot's record carries. A Turn whose anchor a slot's record holds is that record's
// words, not a second record; a second Turn on the same anchor stays one of its own, which is how a duplicate shows.
function planOf({ turns, slots }) {
  const slotRecords = slots.map(slot => ({ slot, anchor: slotAnchorOf(slot), timestamp: slotTimestampOf(slot), turn: null }));
  const recordOfAnchor = new Map(slotRecords.map(record => [record.anchor, record]));
  const turnRecords = [];
  for (const turn of turns) {
    const record = recordOfAnchor.get(turn.sourceEntryId);
    if (record !== undefined && record.turn === null) record.turn = turn;
    else turnRecords.push(turn);
  }
  return { slotRecords, turnRecords };
}

/**
 * Can this capture be persisted at all? A Turn Record is keyed on (session, `anchor_uuid`) and ordered on
 * `source_timestamp`, so a record whose anchor has no identity, no time, or an identity another record in the same
 * capture already claims makes the whole batch unstorable. The records are the ones a submission writes: a slot head
 * and the History Turn on the same anchor are one. The caller rejects such a capture before writing anything, rather
 * than letting the UNIQUE constraint decide halfway through.
 *
 * @param {{ turns: object[], slots: object[] }} capture - captureCurrentEpochTurns output
 * @returns {boolean}
 */
export function captureIsPersistable(capture) {
  const { slotRecords, turnRecords } = planOf(capture);
  const seen = new Set();
  const records = [...slotRecords, ...turnRecords.map(turn => ({ anchor: turn.sourceEntryId, timestamp: turn.timestamp }))];
  for (const { anchor, timestamp } of records) {
    if (!anchor || timestamp == null || seen.has(anchor)) return false;
    seen.add(anchor);
  }
  return true;
}

const recordsByAnchor = records => new Map(records.map(record => [record.anchorUuid, record]));

/**
 * The note each slot of a capture already has in the Store, by slot key: the notes it holds that are not empty.
 *
 * @param {object[]} slots - captureCurrentEpochTurns' slots
 * @param {object[]} records - the session's Turn Records
 * @returns {Map<string, string>}
 */
export function storedSlotNotes(slots, records) {
  const byAnchor = recordsByAnchor(records);
  const notes = new Map();
  for (const slot of slots) {
    const note = byAnchor.get(slotAnchorOf(slot))?.note;
    if (note) notes.set(String(slot.key), note);
  }
  return notes;
}

/**
 * Everything wrong with one submission, as the issue list its wire carries.
 *
 * Validation is COVERAGE, not correspondence: every slot this capture asks for must carry a note, and the
 * notes file may hold anything else. A slot is covered by a section in the file OR by a note the Store already
 * holds under its key's anchor — which is what makes a re-submitted epoch commit once its directory has been
 * retired. No slot may be without a note, so it is the stored NOTE's content that counts and not the row's existence.
 *
 * A file that is absent, unreadable or structurally wrong needs no failure class of its own: it yields no
 * section for a slot, and that is already a missing note.
 *
 * @param {{ slots: object[], sections: Map<string, string>, records: object[] }} args
 * @returns {{t: number, message: string}[]}
 */
export function collectNoteIssues({ slots, sections, records }) {
  const stored = storedSlotNotes(slots, records);
  const issues = [];
  for (const slot of slots) {
    const key = String(slot.key);
    const note = sections.get(key);
    if (!note) {
      if (!stored.has(key)) issues.push({ t: slot.key, message: 'missing note for this NOTE slot' });
      continue;
    }
    // Over the cap the submission is rejected whole; a note is never truncated. Only a note arriving from
    // the file is measured — a stored one passed this same gate when it was first stored.
    if (Math.round(charsToTokens(note, DEFAULT_CTP)) > NOTE_TOKEN_LIMIT) {
      issues.push({ t: slot.key, message: `note exceeds ${NOTE_TOKEN_LIMIT} tokens` });
    }
  }
  return issues;
}

/**
 * The Turn Record rows one submission writes: one for each slot and one for each History Turn no slot's record
 * carries, in the order of the rows they anchor to. The Store numbers a record in the order it is written and the
 * readers that order by that number show the conversation, so a user message inside a slot is written before the
 * slots after it. The head's `sourceEntryId` and timestamp are what the Turn Note columns `anchor_uuid` and
 * `source_timestamp` hold, and `slotEnd` is the slot's last row on a slot's record and null on a user record.
 *
 * - A slot opened by a user head, whose anchor is also that Turn's, keeps the Turn's words; a slot opened by anything
 *   else has none (`uText` empty, `uOriginalChars` zero), its record only carrying the note. A History Turn inside a
 *   slot keeps its words in a record of its own with no note.
 * - A frozen slot is written back as stored: the words, their original length, the time and the last row are the
 *   Store's, not recomputed by the present rules — the record of an ask put on the asking row stores the answer as its
 *   words, which a rewrite as a head with no words would clear.
 * - The note is the file's section where it has one, else whatever is already stored: the file is the incoming edit and
 *   the Store is the base, so a slot the Store alone covers keeps its note instead of being blanked by a re-submission —
 *   idempotent rather than lossy.
 *
 * @param {{ turns: object[], slots: object[], sections: Map<string, string>, records: object[], sessionId: string }} args
 * @returns {object[]} rows for upsertTurnNotes
 */
export function buildTurnNoteRows({ turns, slots, sections, records, sessionId }) {
  const byAnchor = recordsByAnchor(records);
  const { slotRecords, turnRecords } = planOf({ turns, slots });
  const rows = slotRecords.map(({ slot, anchor, turn }) => {
    const key = String(slot.key);
    const note = sections.get(key) || byAnchor.get(anchor)?.note || null;
    const words = slot.frozen
      ? { uText: slot.stored.uText, uOriginalChars: slot.stored.uOriginalChars }
      : (turn ? storedUText(turn.cleanedU) : { uText: '', uOriginalChars: 0 });
    return {
      at: slot.key,
      row: {
        sourceSessionId: sessionId,
        anchorUuid: anchor,
        ...words,
        note,
        searchTerms: buildSearchTerms({ uText: words.uText, note, entities: slot.entities }),
        sourceTimestamp: slotTimestampOf(slot),
        slotEnd: slot.frozen ? (slot.stored.slotEnd ?? null) : slot.end,
      },
    };
  });
  for (const turn of turnRecords) {
    const words = storedUText(turn.cleanedU);
    rows.push({
      at: turn.sourceOrdinal,
      row: {
        sourceSessionId: sessionId,
        anchorUuid: turn.sourceEntryId,
        ...words,
        note: null,
        searchTerms: buildSearchTerms({ uText: words.uText, note: null }),
        sourceTimestamp: turn.timestamp,
        slotEnd: null,
      },
    });
  }
  return rows.sort((a, b) => a.at - b.at).map(({ row }) => row);
}
