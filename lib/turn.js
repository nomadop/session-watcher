// lib/turn.js — where a History Turn begins, what it absorbs, how an Epoch's rows divide into note slots, and how
// text and evidence are stored. Pure helpers; no I/O. Consumes the line enumeration (lib/dialogue-fold.js
// enumerateDialogueLines) and the row entities (enumerateDialogueEntities) as data, and the classification of a
// line as one injected ordered rule list — so no Harness vocabulary, tool name or command syntax appears here.
//
// Two independent measurements live here and neither derives from the other: the production skeleton's
// fixed character guardrails (U_HEAD_CHARS / A_CUT_CHARS — they only have to make a note slot recognizable;
// ADR 0010 and `CONTEXT.md` Turn Skeleton fix them as guardrails rather than a token budget) and the
// consumer-side token truncation (U_TEXT_TOKENS).
import { basename } from 'node:path';
import { createHash } from 'node:crypto';
import { enumerateDialogueEntities, enumerateDialogueLines } from './dialogue-fold.js';
import { cjkBigrams } from './handoff.js';
import { stableStringify } from './dialogue-tool.js';
import { safePrefix, safeSuffix, truncateToTokens } from './turn-history-budget.js';
import { cueText, headCueOf } from './cue.js';
import { partitionSlots } from './slot-partition.js';
import { DEFAULT_CTP, SEALED_HEAD_MARK, SLOT_SEGMENTATION, U_TEXT_TOKENS } from './constants.js';

// ── Sizing constants ───────────────────────────────────────────────────────────

const U_HEAD_CHARS = 200;
// One value for both sampled assistant cuts: the first message's head and the last one's tail.
const A_CUT_CHARS = 128;
// Deduplicated basenames shown on a turn's aggregate row before the remainder is counted.
export const AGG_PATH_CAP = 6;

/**
 * The transient `S{k}` view of one Applicable Lineage: position supplies the label, so nothing is stored
 * and every Turn History consumer derives the same mapping from the same order.
 *
 * @param {Array<{ sessionId: string, sourceLocator: *, sourceLabel: *, handoffId: number|null,
 *        window: { after: number|null, through: number } }>} lineage
 *        Oldest → newest, as lib/lineage.js returns it
 * @returns {Array<object>} the same entries plus their `label` and lineage `index`
 */
export function labelHistorySources(lineage) {
  return lineage.map((entry, index) => ({ ...entry, label: `S${index + 1}`, index }));
}

/**
 * Whether one lineage member holds a turn (or a stored note, whose `source_timestamp` is its turn head's
 * time): inside `window`, `through` inclusive and `after` exclusive, `after: null` unbounded below. A
 * timestamp that is `null` or `undefined` places nothing, so every member that names the Source admits it.
 * This is the only spelling of the comparison; the lineage walk that sets the window is lib/lineage.js.
 *
 * @param {{ window: { after: number|null, through: number } }} entry
 * @param {number|null|undefined} timestamp - epoch-ms
 * @returns {boolean}
 */
export function admitsTurn({ window }, timestamp) {
  if (timestamp == null) return true;
  return timestamp <= window.through && (window.after === null || timestamp > window.after);
}

/**
 * Read one History Source and project it: the single composition of a DialogueSource read, the Harness
 * Adapter's Dialogue projection and its Turn grouping, and the address table of the observations it projected.
 * `sourceLocator` travels straight to the Adapter's `read` and is interpreted nowhere here, and an unavailable
 * read degrades to an unreadable, empty projection rather than an exception — every consumer decides for itself what
 * an unreadable Source means. `ordinals` is `activePathOrdinals` of the read's observations, so a consumer that places
 * a stored anchor reads it from the same read as the folds and turns. `carrierRows` are the finer-grained rows a
 * Source may hold of its own history, `{ time, seq, text, user }` in timeline order, which a caller asks the Source for
 * with `options.carrierRows`; a Source that holds none, a read that does not ask and an unreadable Source have none.
 * The projection is of the whole Source, every Context Epoch it holds: `entities` are its row entities in source order
 * (`enumerateDialogueEntities`), `lastRow` the row of the last of them (`lastRowOf`), and `rowFacts` one fact per row that
 * holds an entity (`rowFactsOf`).
 *
 * @param {{ dialogueSource: object, dialogueProjection: object }} history
 * @param {*} sourceLocator - opaque; captured by the caller before the read
 * @param {{ carrierRows?: boolean }} [options] - handed to the Source's `read` as they are
 * @returns {Promise<{ readable: boolean, folds: object[], turns: object[], ordinals: Map<string, number>, carrierRows: object[],
 *          entities: object[], lastRow: number, rowFacts: Array<{ row: number, time: number|null }> }>}
 */
export async function readHistorySource({ dialogueSource, dialogueProjection }, sourceLocator, options) {
  const read = await dialogueSource.read(sourceLocator, options);
  if (read.status !== 'ok') {
    return {
      readable: false, folds: [], turns: [], ordinals: new Map(), carrierRows: [], entities: [], lastRow: lastRowOf([]), rowFacts: [],
    };
  }
  const { folds } = dialogueProjection.project(read.observations);
  const entities = enumerateDialogueEntities(folds);
  return {
    readable: true,
    folds,
    turns: dialogueProjection.groupTurns(enumerateDialogueLines(folds)),
    ordinals: activePathOrdinals(read.observations),
    carrierRows: read.carrierRows ?? [],
    entities,
    lastRow: lastRowOf(entities),
    rowFacts: rowFactsOf(entities),
  };
}

/**
 * The row of the last of the ascending row entities, `-Infinity` when there are none: the last row a slot of an
 * Epoch can reach, not the last physical row of its log, which may hold no entity.
 *
 * @param {Array<{ sourceOrdinal: number }>} entities - `enumerateDialogueEntities`, ascending
 * @returns {number}
 */
export const lastRowOf = entities => (entities.length === 0 ? -Infinity : entities[entities.length - 1].sourceOrdinal);

/**
 * The rows of a log that hold a row entity, ascending, each once with its time in epoch-ms: the time of the row's first
 * entity, or the time of the row before it when that has none, `null` where no row before has a time either. This is
 * the data `resolveHistoryRange` places rows by, which forward-fills the same way.
 *
 * @param {Array<{ sourceOrdinal: number, timestamp?: number|null }>} entities - `enumerateDialogueEntities`, ascending
 * @returns {Array<{ row: number, time: number|null }>}
 */
export function rowFactsOf(entities) {
  const facts = [];
  for (const entity of entities) {
    const previous = facts.at(-1);
    if (previous?.row === entity.sourceOrdinal) continue;
    facts.push({ row: entity.sourceOrdinal, time: entity.timestamp ?? previous?.time ?? null });
  }
  return facts;
}

/**
 * A reader of History Sources that reads each `sourceLocator` once, so members of one session, which name one
 * Source, read it once. The cache lives as long as the reader, so a caller never holds it across calls (a Source
 * grows between calls).
 *
 * @param {{ dialogueSource: object, dialogueProjection: object }} history
 * @param {{ carrierRows?: boolean }} [options] - `readHistorySource`'s, the same for every Source the reader reads
 * @returns {(sourceLocator: *) => Promise<{ readable: boolean, folds: object[], turns: object[], ordinals: Map<string, number>, carrierRows: object[],
 *          entities: object[], lastRow: number, rowFacts: Array<{ row: number, time: number|null }> }>}
 */
export function createHistoryReader(history, options) {
  const reads = new Map();
  return (sourceLocator) => {
    if (!reads.has(sourceLocator)) reads.set(sourceLocator, readHistorySource(history, sourceLocator, options));
    return reads.get(sourceLocator);
  };
}

// ── History Turn rules ─────────────────────────────────────────────────────────

// A rule that owns nothing on this line. Frozen and shared so a caller can compare identity as well as
// discriminant, and so no rule can mutate the value every other rule returns.
export const PASS = Object.freeze({ kind: 'PASS' });

// This line belongs to the Turn already open. Carries no text: an absorbed line's projection is empty by
// construction, and the skeleton renders such a line from its source text instead.
export const ABSORB = Object.freeze({ kind: 'ABSORB' });

/**
 * Classify one line through an ordered rule list. The first non-PASS result wins, so a rule that owns a
 * line shape shadows every later rule for that shape; rules return a classification and a text and
 * nothing else, and the Turn Head constructor below copies every source fact from the winning line.
 *
 * @param {object} line - one element of enumerateDialogueLines
 * @param {Array<function>} rules - fixed at composition; order is part of the contract
 * @returns {{ kind: 'PASS'|'ABSORB'|'ACK'|'HEAD', text?: string }}
 */
export function applyHeadRules(line, rules) {
  for (const rule of rules) {
    const result = rule(line);
    if (result.kind !== 'PASS') return result;
  }
  return PASS;
}

// The row that carries a head's user words, whose coordinates the Turn Head takes: a visible line is that row,
// and a ratified ask's words are its answer, which is the paired result of its tool line. A rule heads a tool
// line only after reading its result, so the pair holds one.
const headRowOf = line => (line.kind === 'tool'
  ? { sourceOrdinal: line.tool.resultSourceOrdinal, sourceEntryId: line.tool.resultSourceEntryId, timestamp: line.tool.resultTimestamp }
  : line);

/**
 * Divide the enumerated lines into Turns. Every line after the first head lands in exactly one span: a
 * head opens a new Turn, everything after it is absorbed into that Turn until the next head. Lines before
 * the first head belong to no span and are dropped — synthesizing one would manufacture an identity the
 * write path then persists.
 *
 * A Turn Head's coordinates are those of the row that carries the user's own words (`headRowOf`), copied from
 * it whole; the head line itself stays `lines[0]` with the coordinates of the row it was written on, so for a
 * ratified ask the two are the answering result's row and the asking call's.
 *
 * An `ACK` Turn is the harness acknowledging the user's own local command. It keeps its lines and still
 * persists a Turn Record, so the boundary stays visible; no note slot cuts at it or counts its folds as
 * main calls (`groupSlots`).
 *
 * @param {object[]} lines - output of enumerateDialogueLines
 * @param {Array<function>} rules - the composition's ordered History Turn rules
 * @returns {Array<{ sourceOrdinal: number, sourceEntryId: string|null, timestamp: number|null,
 *            cleanedU: string, classification: 'HEAD'|'ACK', lines: object[] }>} Turns in canonical order
 */
export function groupTurns(lines, rules) {
  const turns = [];
  for (const line of lines) {
    const result = applyHeadRules(line, rules);
    if (result.kind === 'HEAD' || result.kind === 'ACK') {
      const { sourceOrdinal, sourceEntryId, timestamp } = headRowOf(line);
      turns.push({
        sourceOrdinal,
        sourceEntryId,
        timestamp,
        cleanedU: result.text,
        classification: result.kind,
        lines: [line],
      });
      continue;
    }
    if (turns.length === 0) continue;          // 第一个 head 之前的行不属于任何 turn
    turns[turns.length - 1].lines.push(line);
  }
  return turns;
}

// ── Note slots ─────────────────────────────────────────────────────────────────

// The index of the first element of ascending `items` whose ordinal is at least `value`.
function lowerBound(items, ordinalOf, value) {
  let low = 0;
  let high = items.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (ordinalOf(items[middle]) < value) low = middle + 1;
    else high = middle;
  }
  return low;
}
const itself = ordinal => ordinal;
const ordinalOfEntity = entity => entity.sourceOrdinal;
// The first of ascending integer `ordinals` above `value`, or undefined.
const firstAbove = (ordinals, value) => ordinals[lowerBound(ordinals, itself, value + 1)];

/**
 * The last row of the slot a record of the shape before slots holds, which stored none: the row before the nearer of
 * the next stored record's key and the next History Turn head after `key`, or `lastRow` when neither follows. The
 * write side freezes such a record with it (`groupSlots`) and the read side shows its interval by it, so a record reads
 * as the slot it was frozen as.
 *
 * @param {number} key - the record's row
 * @param {number[]} placedOrdinals - ascending rows of every stored record the address table places, with a note or without
 * @param {number[]} turnOrdinals - ascending rows of every History Turn head, `ACK` ones included
 * @param {number} lastRow - `lastRowOf` the Source's row entities
 * @returns {number}
 */
export function legacySlotEnd(key, placedOrdinals, turnOrdinals, lastRow) {
  const bound = Math.min(firstAbove(placedOrdinals, key) ?? Infinity, firstAbove(turnOrdinals, key) ?? Infinity);
  return bound === Infinity ? lastRow : bound - 1;
}

// The cue a main call's head row would print: its body's when the body is its first row, else its calls' together.
function mainCallCue(first, calls, width) {
  if (first.kind === 'body') return cueText(first.message.text, width);
  return headCueOf(calls.map(({ tool }) => ({ name: tool.name, args: tool.input, failed: tool.isError === true })), width);
}

// The main calls of an Epoch in order of their first rows: the folds the harness marked `mainCall`, less those inside
// an `ACK` Turn. A sealed one holds no cue: the model reads its ordinal, not its text.
function mainCallsOf(entities, ackFolds, sealed, width) {
  const folds = new Map();
  for (const entity of entities) {
    if (entity.kind === 'result') continue;
    // The entities ascend and a body precedes a call on one row, so the first one met is the first row.
    if (!folds.has(entity.foldOrdinal)) {
      folds.set(entity.foldOrdinal, {
        foldOrdinal: entity.foldOrdinal, first: entity, hostTurn: entity.hostTurn, mainCall: entity.mainCall, calls: [],
      });
    }
    if (entity.kind === 'call') folds.get(entity.foldOrdinal).calls.push(entity);
  }
  return [...folds.values()].filter(fold => fold.mainCall && !ackFolds.has(fold.foldOrdinal)).map(fold => {
    const isSealed = sealed.has(fold.first.sourceOrdinal);
    return { ...fold, sealed: isSealed, cue: isSealed ? null : mainCallCue(fold.first, fold.calls, width) };
  });
}

/**
 * Divide the rows of an Epoch into note slots: the contiguous intervals of source ordinals a note is written for. A
 * slot is keyed by the ordinal of its first row and runs through its last; a row belongs to the nearest slot whose
 * key is not above its own ordinal when it lies within that slot's last row, so the rows between one slot's last
 * row and the next one's key belong to none. Where the cuts go is `partitionSlots`'s choice over the Epoch's main
 * calls; this function only reads the log into what it needs and hands the cuts back as slots.
 *
 * A main call is a fold the harness marked so and that does not sit in an `ACK` Turn (a message the harness wrote
 * itself, such as a load's calls, is not one). Its first row is the lowest-ordinal body or call entity of its fold,
 * a body first on a tie, and a result never counts. The gap between the first rows of two adjacent main calls has
 * the tier of the first of these to hold: `a` a row a head rule judged `HEAD` (the key is the earliest such row, the
 * row that carries the user's words, which for a ratified ask is its result), `b` both calls carry a host turn and
 * the two differ (the key is the first arriving message of the gap, else the later call's first row), `c` the later
 * call's cue differs from the cue of every main call within its lookback, the `naturalLengths.distinct` times
 * `lookbackShare` main calls before it, rounded down and at least one, on whichever side of a stored boundary or the
 * start they lie, `d` it does not. The cue compared is the string the head row prints, so a call is recognizable by
 * the one thing the model reads; a sealed call holds none, is never distinct, and still takes up a place in the
 * lookback.
 *
 * A stored record holding a non-empty note freezes a slot when the address table places its anchor
 * (`sourceOrdinal` not null), whatever that row heads now: `[key, slotEnd]` when it carries `slotEnd`, else, for a
 * record of the earlier shape, up to the end `legacySlotEnd` derives. A record
 * whose anchor the table does not place is ignored. The solution starts after the last frozen row: at the earliest
 * `HEAD` row before the first main call from there, else at that call's first row, and with no main call from there
 * on makes no slot. The rows between the last frozen row and the start belong to no slot. A cut slot ends before the
 * next one's key, the last one at the Epoch's last row; a frozen slot keeps its own end.
 *
 * @param {object[]} lines - the Epoch's `enumerateDialogueLines`, from which the Turns and the `ACK` folds are read
 * @param {Array<function>} rules - the composition's ordered History Turn rules
 * @param {object} input
 * @param {object[]} input.entities - the same folds' `enumerateDialogueEntities`, ascending
 * @param {{ sourceOrdinal: number|null, slotEnd: number|null, hasNote: boolean }[]} [input.stored] - the stored
 *        boundaries: every Turn Record of this Epoch placed by the address table, `sourceOrdinal` null for an anchor
 *        the table does not hold, `slotEnd` null for a record of the earlier shape, `hasNote` whether its note is non-empty
 * @param {Iterable<number>} [input.sealed] - the ordinals of the sealed rows, none for a harness with no seal
 * @param {object} [input.params] - the segmentation parameters, defaulting to `SLOT_SEGMENTATION`
 * @returns {{ turns: object[], slots: Array<{
 *   key: number, end: number, entities: object[], frozen: boolean, tier: 'a'|'b'|'c'|'d'|null, sealedHead: boolean,
 *   head: { kind: 'user', sourceOrdinal: number, sourceEntryId: string|null, timestamp: number|null, text: string }
 *     | { kind: 'arrival'|'assistant', sourceOrdinal: number, sourceEntryId: string|null, timestamp: number|null,
 *         cue: string|null } }> }}
 *   `turns` is `groupTurns(lines, rules)`. A slot's `entities` are its rows ascending; `tier` is the tier of the
 *   gap it was cut at, null for the one the start opens and for a frozen slot; a `user` head's `text` is its Turn's
 *   cleaned words; a head of the other two kinds holds the cue its row prints. `sealedHead` is set for a non-user head
 *   whose anchor row's ordinal is sealed, whatever the row holds, and the fixed sealed-head mark follows `sealedHead`
 *   alone: a sealed head's row prints its ordinal and the mark, and its `cue` is null. A `cue` can be null on its own
 *   too, with `sealedHead` unset, and that row prints its ordinal alone. A head's `sourceOrdinal` is the slot's `key`,
 *   and a frozen slot's head is read off that stored anchor row: a Turn head there is a `user` head, an
 *   arriving message an `arrival`, and any other row an `assistant` head, whose cue is the main call's own when the row
 *   is the call's first row, else comes from the entities of that row alone when they belong to a main call, and is
 *   otherwise null.
 */
export function groupSlots(lines, rules, { entities, stored = [], sealed = [], params = SLOT_SEGMENTATION }) {
  const turns = groupTurns(lines, rules);
  const sealedRows = new Set(sealed);
  const { cueChars } = params;

  const ackLines = new Set(turns.filter(turn => turn.classification === 'ACK').flatMap(turn => turn.lines));
  const firstLineOf = new Map();
  for (const line of lines) if (!firstLineOf.has(line.foldOrdinal)) firstLineOf.set(line.foldOrdinal, line);
  const ackFolds = new Set([...firstLineOf].filter(([, line]) => ackLines.has(line)).map(([ordinal]) => ordinal));

  const mainCalls = mainCallsOf(entities, ackFolds, sealedRows, cueChars);
  const mainCallOfFold = new Map(mainCalls.map(call => [call.foldOrdinal, call]));
  const turnAt = new Map();
  for (const turn of turns) if (!turnAt.has(turn.sourceOrdinal)) turnAt.set(turn.sourceOrdinal, turn);
  const ascending = (a, b) => a - b;
  const headOrdinals = turns.filter(turn => turn.classification === 'HEAD').map(turn => turn.sourceOrdinal).sort(ascending);
  const turnOrdinals = turns.map(turn => turn.sourceOrdinal).sort(ascending);
  const arrivals = entities.filter(entity => entity.kind === 'body' && entity.role === 'harness');
  const lastRow = lastRowOf(entities);

  const userHead = turn => ({
    kind: 'user', sourceOrdinal: turn.sourceOrdinal, sourceEntryId: turn.sourceEntryId, timestamp: turn.timestamp,
    text: turn.cleanedU,
  });
  const arrivalHead = entity => ({
    kind: 'arrival', sourceOrdinal: entity.sourceOrdinal, sourceEntryId: entity.sourceEntryId, timestamp: entity.timestamp,
    cue: sealedRows.has(entity.sourceOrdinal) ? null : cueText(entity.message.text, cueChars),
  });
  const assistantHead = call => ({
    kind: 'assistant', sourceOrdinal: call.first.sourceOrdinal, sourceEntryId: call.first.sourceEntryId,
    timestamp: call.first.timestamp, cue: call.cue,
  });
  // The head of a frozen slot: what its stored anchor row is. A Turn head there is a user head and an arriving message
  // an arrival. Any other row is an assistant head: on the first row of its main call it holds the cue the call's whole
  // step gives, the one a slot cut there prints, so the head reads the same before and after its record is stored; on a
  // later row of the call the cue of the entities on that row alone, nothing borrowed from the rest of the call; null
  // when the row holds no main call's entity.
  const frozenHeadAt = (key) => {
    if (turnAt.has(key)) return userHead(turnAt.get(key));
    const row = [];
    for (let at = lowerBound(entities, ordinalOfEntity, key); at < entities.length && entities[at].sourceOrdinal === key; at++) {
      row.push(entities[at]);
    }
    const [first] = row;
    if (first?.role === 'harness') return arrivalHead(first);
    const call = first === undefined ? undefined : mainCallOfFold.get(first.foldOrdinal);
    if (call?.first.sourceOrdinal === key) return assistantHead(call);
    const own = call === undefined ? [] : row.filter(entity => entity.foldOrdinal === first.foldOrdinal && entity.kind !== 'result');
    return {
      kind: 'assistant', sourceOrdinal: key, sourceEntryId: first?.sourceEntryId ?? null, timestamp: first?.timestamp ?? null,
      cue: own.length === 0 || sealedRows.has(key) ? null : mainCallCue(own[0], own.filter(entity => entity.kind === 'call'), cueChars),
    };
  };
  const slotOf = (key, end, head, tier, frozen) => ({
    key, end, entities: [], head, tier, frozen,
    sealedHead: head.kind !== 'user' && sealedRows.has(head.sourceOrdinal),
  });

  // The frozen slots, and the row after which the cuts are chosen. A record freezes its slot when the address table
  // places its anchor and its note is non-empty, whatever its anchor row heads now.
  const placed = stored.filter(record => record.sourceOrdinal != null).sort((a, b) => a.sourceOrdinal - b.sourceOrdinal);
  const placedOrdinals = placed.map(record => record.sourceOrdinal);
  const frozenSlots = [];
  for (const record of placed) {
    if (!record.hasNote) continue;
    const key = record.sourceOrdinal;
    const end = record.slotEnd ?? legacySlotEnd(key, placedOrdinals, turnOrdinals, lastRow);
    frozenSlots.push(slotOf(key, end, frozenHeadAt(key), null, true));
  }
  const frozenEnd = frozenSlots.reduce((last, slot) => Math.max(last, slot.end), -Infinity);

  // The calls after the frozen rows, and the tier and key of the cut before each of them.
  const lookback = Math.max(1, Math.floor(params.naturalLengths.distinct * params.lookbackShare));
  // A sealed call holds no cue, so it is neither distinct nor equal to any call it is compared with.
  const distinctAt = (at) => {
    if (mainCalls[at].sealed) return false;
    for (let before = Math.max(0, at - lookback); before < at; before++) {
      if (mainCalls[before].cue === mainCalls[at].cue) return false;
    }
    return true;
  };
  const gapBefore = (at) => {
    const lower = mainCalls[at - 1].first.sourceOrdinal;
    const upper = mainCalls[at].first.sourceOrdinal;
    const userRow = firstAbove(headOrdinals, lower);
    if (userRow !== undefined && userRow < upper) return { tier: 'a', key: userRow, head: userHead(turnAt.get(userRow)) };
    const [from, to] = [mainCalls[at - 1].hostTurn, mainCalls[at].hostTurn];
    if (from != null && to != null && from !== to) {
      const arrival = arrivals[lowerBound(arrivals, ordinalOfEntity, lower + 1)];
      if (arrival !== undefined && arrival.sourceOrdinal < upper) return { tier: 'b', key: arrival.sourceOrdinal, head: arrivalHead(arrival) };
      return { tier: 'b', key: upper, head: assistantHead(mainCalls[at]) };
    }
    return { tier: distinctAt(at) ? 'c' : 'd', key: upper, head: assistantHead(mainCalls[at]) };
  };

  const firstAt = mainCalls.findIndex(call => call.first.sourceOrdinal > frozenEnd);
  const cutSlots = [];
  if (firstAt !== -1) {
    const calls = mainCalls.slice(firstAt);
    const gaps = calls.map((_, index) => (index === 0 ? null : gapBefore(firstAt + index)));
    const userRow = firstAbove(headOrdinals, frozenEnd);
    const opener = calls[0].first.sourceOrdinal;
    const startsOnUser = userRow !== undefined && userRow < opener;
    const starts = [startsOnUser
      ? { key: userRow, head: userHead(turnAt.get(userRow)), tier: null }
      : { key: opener, head: assistantHead(calls[0]), tier: null }];
    for (const index of partitionSlots(gaps.map(gap => ({ gap: gap?.tier })), params)) starts.push(gaps[index]);
    starts.forEach(({ key, head, tier }, index) => {
      cutSlots.push(slotOf(key, index + 1 < starts.length ? starts[index + 1].key - 1 : lastRow, head, tier, false));
    });
  }

  const slots = [...frozenSlots, ...cutSlots].sort((a, b) => a.key - b.key);
  let at = -1;
  for (const entity of entities) {
    while (at + 1 < slots.length && slots[at + 1].key <= entity.sourceOrdinal) at++;
    if (at >= 0 && entity.sourceOrdinal <= slots[at].end) slots[at].entities.push(entity);
  }
  return { turns, slots };
}

// ── Production capture: skeleton + snapshot fingerprint ────────────────────────

// Both guardrails cut through the safe UTF-16 slices, so a boundary that lands inside a surrogate pair
// backs off instead of emitting a lone half. The marker is bare here: this is the `CONTEXT.md` Turn
// Skeleton, while the counted form is rendered by truncationMarker and reaches the consumer pages.
// test/turn.capture.test.js `骨架省略` pins the bare form.
const headCut = (s, n) => (s.length > n ? safePrefix(s, n) + '…' : s);
const tailCut = (s, n) => (s.length > n ? '…' + safeSuffix(s, n) : s);

const rowLabel = ordinal => `T ${String(ordinal).padStart(4)}`;
const framed = (ordinal, role, text) => text.split('\n').map(part => `${rowLabel(ordinal)} | ${role}   : ${part}`);
const normalizedNewlines = text => text.replace(/\r\n?/g, '\n');

// The head row of a slot: the user's words for a user head, else what the head row cues, the fixed mark for a sealed
// one, and the ordinal alone for a head that has none. Roles: `U` the user, `H` a message the host delivered, `A` the
// assistant.
function headRows(slot) {
  const { head } = slot;
  if (head.kind === 'user') return framed(head.sourceOrdinal, 'U', headCut(normalizedNewlines(head.text), U_HEAD_CHARS));
  const role = head.kind === 'arrival' ? 'H' : 'A';
  const text = slot.sealedHead ? SEALED_HEAD_MARK : head.cue;
  return text == null ? [`${rowLabel(head.sourceOrdinal)} | ${role}   :`] : [`${rowLabel(head.sourceOrdinal)} | ${role}   : ${text}`];
}

/**
 * Render the capture skeleton the note producer writes into: one block per note slot, whose rows each repeat the T of
 * the row they show — the head row the slot's key, the rows after it their own ordinals, which for a ratified ask's
 * answer is its result's row — closed by an aggregate row and the labelled NOTE slot, every block with both. A block
 * lists, in the order of the rows' ordinals, the user's words (the Turn heads inside the slot and the absorbed human
 * rows, each by the text it carries, an answer at its result's row) and the assistant text SAMPLED by message, never
 * projected per message (ADR 0010): of the messages not sealed and not the head row's own the first is cut at its head
 * and the last at its tail, a single one counting as the last. An arriving message other than the head is neither
 * listed nor counted, a call is only counted, and a sealed row's text is neither printed nor sampled.
 *
 * It invokes no History Turn rule: a Turn head renders `turn.cleanedU`, which the winning rule already produced, and
 * every absorbed human row renders its source text — an absorbed row's projection is empty by construction, so
 * rendering the projection would make an interrupt or a local command's output vanish from the skeleton while its
 * slot still claims those rows.
 *
 * @param {{ turns: object[], slots: object[], sealed: Set<number> }} capture - captureCurrentEpochTurns output
 * @param {string} sessionId - the capturing session, rendered in the epoch header
 * @returns {string} Epoch header, then one block per slot, blocks separated by a blank line
 */
export function buildSkeleton({ turns, slots, sealed }, sessionId) {
  // The Turn whose words a body or a result row carries, by the very message or pair its line holds.
  const turnOfRow = new Map();
  const firstTurnAt = new Map();
  for (const turn of turns) {
    const [line] = turn.lines;
    turnOfRow.set(line.kind === 'tool' ? line.tool : line.message, turn);
    if (!firstTurnAt.has(turn.sourceOrdinal)) firstTurnAt.set(turn.sourceOrdinal, turn);
  }
  const blocks = slots.map(slot => {
    const headTurn = slot.head.kind === 'user' ? firstTurnAt.get(slot.key) : null;
    // Sampling decides on MESSAGES, so the picks are made before any row is rendered: with two or more the first is
    // head-cut and the last tail-cut, and with one the single message is still the last — its tail carries the
    // conclusion, while its opening restates the words the head row already has.
    const assistantBodies = slot.entities.filter(entity => entity.kind === 'body' && entity.role === 'assistant');
    const sampled = assistantBodies.filter(entity => entity.sourceOrdinal !== slot.key && !sealed.has(entity.sourceOrdinal));
    const shown = new Set(sampled.length > 1 ? [sampled[0], sampled.at(-1)] : sampled);
    const headCutAt = sampled.length > 1 ? sampled[0] : null;

    let toolCalls = 0;
    const basenames = new Set();
    const rows = headRows(slot);
    for (const entity of slot.entities) {
      // Aggregated, never one row per call: every resolved path reaches the index through buildSearchTerms with or
      // without the skeleton, so the row carries recognition only.
      if (entity.kind === 'call') {
        toolCalls++;
        for (const key of entity.tool.resourceKeys) basenames.add(basename(key));
        continue;
      }
      if (entity.kind === 'result') {
        const turn = turnOfRow.get(entity.tool);
        // The answer to a question is the user's words at its result's row; the head's own is the head row.
        if (turn !== undefined && turn !== headTurn) rows.push(...framed(entity.sourceOrdinal, 'U', headCut(normalizedNewlines(turn.cleanedU), U_HEAD_CHARS)));
        continue;
      }
      if (entity.sourceOrdinal === slot.key) continue;
      if (entity.role === 'human') {
        const turn = turnOfRow.get(entity.message);
        rows.push(...framed(entity.sourceOrdinal, 'U', headCut(normalizedNewlines(turn ? turn.cleanedU : entity.message.text), U_HEAD_CHARS)));
      } else if (shown.has(entity)) {
        const text = normalizedNewlines(entity.message.text);
        rows.push(...framed(entity.sourceOrdinal, 'A', entity === headCutAt ? headCut(text, A_CUT_CHARS) : tailCut(text, A_CUT_CHARS)));
      }
    }
    const names = [...basenames];
    const shownNames = names.slice(0, AGG_PATH_CAP).join(',');
    const more = names.length > AGG_PATH_CAP ? ` +${names.length - AGG_PATH_CAP}` : '';
    const tools = toolCalls === 0 ? '' : ` · ${toolCalls} tools${shownNames ? `: ${shownNames}${more}` : ''}`;
    rows.push(`${' '.repeat(6)}| A×${assistantBodies.length}${tools}`);
    rows.push(`${' '.repeat(6)}| NOTE[${slot.key}]: ____`);
    return rows.join('\n');
  });
  return [`CONTEXT EPOCH  session ${sessionId}   notes ${slots.length}`, ...blocks].join('\n\n');
}

// ── notes document grammar ─────────────────────────────────────────────────────

// The delimiter is a whole line and nothing else, which is what makes a note's own prose harmless: a
// body may contain `NOTE[9]:`, a `|` row, colons and newlines and still belong to one slot. Exactly
// two hashes — a deeper heading is a note's own subheading and stays in the body. The server writes one
// form; the reader tolerates trailing whitespace and a label spelled with other digits for the same
// value, because a heading that fails to match is not reported — it becomes body text a note absorbs.
const NOTE_SECTION_RE = /^## NOTE\[(\d+)\]\s*$/;

// A line of a document: its text, then the terminator that ends it (`\r\n`, `\r` or `\n`; none on the last one).
const LINE_RE = /([^\r\n]*)(\r\n|\r|\n|$)/g;

// The one scanner of a notes document, whichever way it is read: the heading grammar above, and a section running from
// its heading to the next heading that `delimits`. A section's body is the text between those two lines, exactly as
// the file holds it: each reader decides what to normalize or trim. A heading that does not delimit is part of the
// body of the section it falls in, and prose ahead of the first section belongs to none. The label is read as the
// number it is, so a zero-padded `## NOTE[…]` addresses the slot its digits denote rather than a key that matches no
// slot while leaving that slot unfilled.
function scanNoteSections(text, delimits) {
  const source = String(text);
  const sections = [];
  let open = null;
  const close = (end) => { if (open !== null) sections.push({ key: open.key, body: source.slice(open.from, end) }); };
  for (const line of source.matchAll(LINE_RE)) {
    const heading = NOTE_SECTION_RE.exec(line[1]);
    const key = heading ? String(Number(heading[1])) : null;
    if (key === null || !delimits(key)) continue;
    close(line.index);
    open = { key, from: line.index + line[0].length };
  }
  close(source.length);
  return sections;
}

// What get_turn_skeleton answers with. It states the mechanism as well as the step, because a bare
// instruction to use Edit does not tell the producer why a whole-file Write is destructive here.
export const TURN_NOTE_PROTOCOL =
  'Read skeleton_path, then write one note into each `## NOTE[T]` section of notes_path. The headings '
  + 'are already written; put each note under its own heading and leave the heading lines exactly as '
  + 'they are. On a first pass one Write of the whole file is enough. After a re-fetch, the file still '
  + 'holds the notes you wrote: Edit the empty sections and the note of any block that grew, not the '
  + 'whole file. Then call submit_turn_notes with snapshot_id alone: it reads notes_path itself and '
  + 'accepts no note text.';

// A text that ends with a line terminator: the heading after it already starts a line.
const ENDS_IN_LINE = /(?:\r\n|\r|\n)$/;

/**
 * The notes document for one slot set: each slot's heading line, then what stands under it. A draft the file already
 * held is carried exactly as `readNoteDrafts` read it, and only when it ends without a line terminator and a heading
 * follows does the document add one line end, so that heading starts a line. A slot with no draft is generated: its
 * stored note, else its heading alone, followed by a blank line when another section follows.
 *
 * @param {string[]} slotKeys - NOTE slot T values as strings, in the order they should appear
 * @param {Map<string, string>} [notes] - The stored note per slot key, rendered as `\n{note}\n` under its heading
 * @param {Map<string, string>} [drafts] - `readNoteDrafts`' text per slot key; an empty one is no draft
 * @returns {string} '' for an empty slot set
 */
export function renderNoteSections(slotKeys, notes, drafts) {
  return slotKeys.map((key, index) => {
    const followed = index < slotKeys.length - 1;
    const draft = drafts?.get(key);
    if (draft) return `## NOTE[${key}]\n${draft}${followed && !ENDS_IN_LINE.test(draft) ? '\n' : ''}`;
    const note = notes?.get(key);
    return `${note ? `## NOTE[${key}]\n\n${note}\n` : `## NOTE[${key}]\n`}${followed ? '\n' : ''}`;
  }).join('');
}

/**
 * The slot keys of one capture, in the order of the slots. One set decides both the headings the notes file is written
 * with and the keys a submission must carry a note for, so the two cannot drift apart.
 *
 * @param {object[]} slots - captureCurrentEpochTurns' slots
 * @returns {string[]} the keys as strings, matching the labels buildSkeleton emits
 */
export function slotKeysOf(slots) {
  return slots.map(slot => String(slot.key));
}

/**
 * The bodies of a notes document read by EVERY heading line, whichever key it names: the drafts a re-fetch carries into
 * the file it writes anew. Each heading opens a section of its own that runs to the next heading, so what follows a
 * heading that names no slot is that section's and never the body of the slot before it; of several sections for one
 * key the last one stands. Prose ahead of the first heading belongs to no section.
 *
 * A draft is the producer's own working copy and is carried untouched: the text between its heading line and the next
 * one, its line endings, blank lines and indentation as they are. Trimming only judges whether there is one. A
 * submission reads the same section normalized and trimmed (`parseNoteSections`).
 *
 * @param {string|null} text - File contents, or null when the file does not exist
 * @returns {Map<string, string>} the text under each key's heading, '' for one holding nothing but whitespace
 */
export function readNoteDrafts(text) {
  const drafts = new Map();
  if (text == null) return drafts;
  for (const { key, body } of scanNoteSections(text, () => true)) drafts.set(key, body.trim() === '' ? '' : body);
  return drafts;
}

/**
 * Split a notes document into one body per slot. Prose ahead of the first heading belongs to no slot
 * and is dropped: a mangled first heading therefore surfaces as that slot's missing note rather than
 * as a second failure class of its own. Every issue carries a numeric `t`, so the submission's issue
 * list has one shape whether the fault is in the file's structure or in a note's content.
 *
 * A section boundary is a function of the CAPTURE, not of the file alone: only a current slot's heading
 * delimits one, so the same bytes yield different sections to different captures. A submission reads the file
 * this way so that a heading line inside a note stays the note's own; a re-fetch reads it with `readNoteDrafts`.
 *
 * @param {string|null} text - File contents, or null when the file does not exist
 * @param {string[]} slotKeys - This capture's slot keys, from slotKeysOf; the only headings that delimit
 * @returns {{ sections: Map<string, string>, issues: {t: number, message: string}[] }}
 */
export function parseNoteSections(text, slotKeys) {
  const slots = new Set(slotKeys);
  const sections = new Map();
  const issues = [];
  if (text == null) return { sections, issues };
  // ONLY a current slot's heading delimits a section; anything else is body text. The capture decides what a
  // section is, the same way it decides which headings get prewritten, so the producer cannot invent a
  // delimiter any more than it can invent a slot. That one rule carries three faults: a note whose prose holds
  // a `## NOTE[N]` line keeps its tail instead of committing truncated; a heading no current slot names cannot
  // smuggle a note onto a slot this capture does not have; and every issue's `t` is a real slot key rather
  // than whatever digits the file happened to carry.
  for (const { key, body } of scanNoteSections(text, label => slots.has(label))) {
    if (sections.has(key)) issues.push({ t: Number(key), message: 'duplicate NOTE section for this T' });
    sections.set(key, body.replace(/\r\n?/g, '\n').trim());
  }
  return { sections, issues };
}

/**
 * Content fingerprint of one capture, used to detect that what the producer saw moved between reading the
 * skeleton and submitting notes. It covers every row of the capture, the ones in no slot and no Turn too, each by
 * the facts the skeleton and the index read of it — its role and source text, a call's tool name and resolved
 * resource keys, a result's identity — and the Turns it holds (identity, time, projected words) and the slots it cuts,
 * each by its key and last row. The cut is in it because the same rows give another one when the stored boundaries or
 * the parameters change, which moves the headings the notes file is written with.
 *
 * Not in the digest: the session id, the capture boundary, or the cues the head rows print, so a fingerprint promises
 * no cross-session uniqueness. A call's `resourceKeys` arrive on the pair already resolved, so the digest covers the same path cue
 * the skeleton and search_terms carry without resolving one here.
 *
 * @param {{ turns: object[], slots: object[], entities: object[] }} capture - captureCurrentEpochTurns output
 * @returns {string} sha256 hex
 */
export function snapshotDigest({ turns, slots, entities }) {
  const rowOf = (entity) => {
    const row = { o: entity.sourceOrdinal, a: entity.sourceEntryId };
    if (entity.kind === 'body') return { ...row, k: 'v', r: entity.role, x: entity.message.text };
    if (entity.kind === 'call') return { ...row, k: 't', n: entity.tool.name, p: entity.tool.resourceKeys };
    return { ...row, k: 'r' };
  };
  const canonical = {
    turns: turns.map(turn => ({ t: turn.sourceOrdinal, anchor: turn.sourceEntryId, ts: turn.timestamp, u: turn.cleanedU })),
    slots: slots.map(slot => ({ key: slot.key, end: slot.end })),
    rows: entities.map(rowOf),
  };
  return createHash('sha256').update(stableStringify(canonical)).digest('hex');
}

/**
 * The stored form of one turn's user text. uOriginalChars is the CLEANED length in UTF-16 code
 * units — the same unit as uText.length, so truncation is derivable (uOriginalChars > uText.length)
 * instead of persisted as its own flag.
 *
 * @param {string} cleanedU - the winning rule's projection
 * @returns {{ uText: string, uOriginalChars: number }}
 */
export function storedUText(cleanedU) {
  return { uText: truncateToTokens(cleanedU, U_TEXT_TOKENS, DEFAULT_CTP), uOriginalChars: cleanedU.length };
}

// ── search_terms projection ────────────────────────────────────────────────────

/**
 * The FTS side-channel for one stored record: CJK bigrams of the human-written text plus the resource keys the
 * calls of its slot touched, a record that holds no slot's rows (a user record inside a slot) only the bigrams of
 * its words. Resource keys only — a tool NAME is never a search term.
 *
 * Two CJK definitions coexist in this file and are NOT interchangeable: cjkBigrams' own ranges cut
 * the index, while the token estimator's ranges drive `storedUText`'s accounting. The column is matched as
 * text by `history_locate`.
 *
 * The keys arrive on the call's pair as `resourceKeys`: nothing here resolves a native input, so the
 * skeleton's basenames, the snapshot digest and this index all read one list per call.
 *
 * @param {{ uText: string, note: string|null, entities?: object[] }} args - `entities`: the row entities of the record's slot
 * @returns {string} Space-joined terms; '' when there is neither CJK text nor a resolved key
 */
export function buildSearchTerms({ uText, note, entities = [] }) {
  const bigrams = cjkBigrams(`${uText}\n${note ?? ''}`);
  const keys = new Set();
  for (const entity of entities) {
    if (entity.kind !== 'call') continue;
    for (const key of entity.tool.resourceKeys) keys.add(key);
  }
  return [bigrams, ...keys].filter(Boolean).join(' ');
}

// ── Display of stored user text ───────────────────────────────────────────────

/**
 * The display of the stored user texts for one read: the Dialogue Adapter's `displayUser` over `store`, answering a text once.
 *
 * @param {object} store
 * @param {{ displayUser: (text: string, store: object) => string }} dialogueProjection
 * @returns {(text: string) => string}
 */
export function userDisplayOf(store, dialogueProjection) {
  const shown = new Map();
  return (text) => {
    if (!shown.has(text)) shown.set(text, dialogueProjection.displayUser(text, store));
    return shown.get(text);
  };
}

/**
 * Entry identity → source ordinal of every observation the projection was handed, for one Source: the address table
 * a stored anchor is placed by. The observations are the complete multi-epoch read, which keeps every compact epoch
 * and drops abandoned sibling branches — exactly the active path a stored `anchor_uuid` has to be checked against —
 * and `CONTEXT.md` Transcript Line Ordinal (T) assigns an ordinal before any branch selection, so this map is where
 * the branch judgement lands. The production capture side selects the current-epoch suffix instead — the two modes
 * serve different questions.
 *
 * It is a table of rows, not of heads or of entities: an anchor stays addressable when a head rule changes, and when
 * a later row of one message rewrote the row it sat on, so an older anchor, a new head's and an entity's all resolve.
 *
 * @param {object[]} observations - a Dialogue Source read's observations, in source order
 * @returns {Map<string, number>} First occurrence wins; an observation with no identity is left out
 */
export function activePathOrdinals(observations) {
  const map = new Map();
  for (const { sourceEntryId, sourceOrdinal } of observations) {
    if (sourceEntryId && !map.has(sourceEntryId)) map.set(sourceEntryId, sourceOrdinal);
  }
  return map;
}
