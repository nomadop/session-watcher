// lib/dialogue-fold.js — shared Dialogue Projection over normalized observations.
// It owns logical-message revisions, tool pairing, line enumeration and the row entities — each body, call and
// result on the row that wrote it — which a reader that needs source coordinates apart from the folds lists.
//
// Its whole input is an ordered observation array and its whole output is plain data: no Source is read,
// no path is resolved, and no native row, content block or tool name is interpreted here. The one native
// value it carries is a tool use's own `input` and working directory, handed on uninterpreted so the
// Harness Adapter above can resolve a target from the same pair a consumer will read. A tool use marked
// as a replay frame (`lib/member-rows.js`) is no event of the session the dialogue is of, so it and its
// result are not in it; the mark is the only thing here that decides that.
import { REPLAY_FRAME } from './member-rows.js';

// The coordinates one native row gives whatever it wrote. Empty is not a usable key — capture rejects a head
// carrying one — so an empty identity reaches a fold or an entity as no identity.
const rowOf = observation => ({
  sourceOrdinal: observation.sourceOrdinal,
  sourceEntryId: observation.sourceEntryId || null,
  timestamp: observation.timestamp ?? null,
});

/**
 * A logical Dialogue Message group, keyed by normalized `messageId`.
 *
 * `sourceOrdinal`/`sourceEntryId`/`timestamp` follow the FIRST row whose accumulated text is non-empty,
 * because that is the row a reader opens to see the message; a group that stays tool-only keeps the
 * coordinates of the row that created it. `bodyRow` is a different fact: the row that wrote the body that
 * survived, so a later row that rewrites the text moves it while the fold's coordinates stay.
 */
function createGroup(role, observation) {
  return {
    role,
    ...rowOf(observation),
    // The first host turn any observation of the group carries, and whether any is a main call's: both are
    // read off the observations, which are their one source (`absorbOrigin`).
    hostTurn: null,
    mainCall: false,
    bodyRow: null,
    text: null,
    hasVisibleText: false,
    // The row currently accumulating text, and its accumulation. One native row writes each content
    // block as its own observation, so the row's visible text is the concatenation of its text blocks —
    // and a later row bearing text supersedes the group's text wholesale.
    textRowOrdinal: null,
    rowText: '',
    toolUseIds: [],
    toolByUseId: new Map(),
  };
}

// What a model-written observation says about where it came from: the host's turn number, where the host
// has one, and whether the harness marked it a main call. A harness-written call, such as the one a load
// message carries, is an assistant fold that is not a main call.
function absorbOrigin(group, observation) {
  if (group.hostTurn === null && observation.hostTurn != null) group.hostTurn = observation.hostTurn;
  if (observation.provenance === 'assistant') group.mainCall = true;
}

// A later row's text replaces the group's. A tool-only revision cannot erase text an earlier row supplied:
// it carries no text observation at all, so this never runs for it.
function absorbText(group, observation) {
  absorbOrigin(group, observation);
  if (group.textRowOrdinal !== observation.sourceOrdinal) {
    group.textRowOrdinal = observation.sourceOrdinal;
    group.rowText = '';
    group.bodyRow = rowOf(observation);
  }
  group.rowText += observation.text;
  group.text = group.rowText;
  if (!group.hasVisibleText) {
    group.hasVisibleText = true;
    // Position moves to the row that bears the body. Identity and time fall back to whatever the group
    // already holds, so a fold reached through an identified, timed row loses neither to a later row that
    // carries no usable identity or no readable time.
    group.sourceOrdinal = observation.sourceOrdinal;
    group.sourceEntryId = observation.sourceEntryId || group.sourceEntryId;
    group.timestamp = observation.timestamp ?? group.timestamp;
  }
}

// First-seen id order with last-written payload: a revision of one tool use carries the same id and the
// row a reader should open is the one that wrote the payload that survived.
function absorbToolUse(group, observation) {
  absorbOrigin(group, observation);
  const id = observation.toolUseId;
  if (!group.toolByUseId.has(id)) group.toolUseIds.push(id);
  group.toolByUseId.set(id, {
    name: observation.name,
    input: observation.input,
    cwd: observation.cwd ?? null,
    ...rowOf(observation),
  });
}

/**
 * Project one ordered observation array into ordered, anchor-free Dialogue folds.
 *
 * Human text is dialogue exactly where its row also emitted a `turn-boundary`: every other `human` text
 * observation belongs to a row the harness wrote back into the model's own turn, and the boundary
 * observation is the shared fact that says so. Nothing here re-derives that rule from a native field.
 * A `harness` text observation is a message that arrived in the model's own turn: each is a fold of its own
 * and a visible line with the role `harness`, opens no turn, and is keyed by no `messageId`.
 *
 * @param {object[]} observations - normalized observations in source order
 * @returns {{ folds: object[] }} folds in canonical order; each carries its own source coordinates
 */
export function projectDialogue(observations) {
  const groups = [];
  const assistantGroups = new Map();
  // Keyed by tool use id so a repeated result overwrites the earlier payload — same id is last-wins. A
  // list plus findIndex would take the first occurrence instead.
  const pendingResults = new Map();
  // The row of the most recent `turn-boundary`. Observations of one native row are contiguous and the
  // boundary precedes that row's content, so equality of `sourceOrdinal` is what makes a human text
  // observation part of a human turn.
  let turnBoundaryOrdinal = null;
  let openHumanGroup = null;

  for (const observation of observations) {
    if (observation.type === 'turn-boundary') {
      turnBoundaryOrdinal = observation.sourceOrdinal;
      continue;
    }
    if (observation.type === 'text') {
      if (observation.role === 'assistant') {
        openHumanGroup = null;
        let group = assistantGroups.get(observation.messageId);
        if (!group) {
          group = createGroup('assistant', observation);
          assistantGroups.set(observation.messageId, group);
          groups.push(group);
        }
        absorbText(group, observation);
        continue;
      }
      if (observation.role === 'harness') {
        openHumanGroup = null;
        const arrival = createGroup('harness', observation);
        arrival.hasVisibleText = true;
        arrival.text = observation.text;
        arrival.bodyRow = rowOf(observation);
        groups.push(arrival);
        continue;
      }
      if (observation.sourceOrdinal !== turnBoundaryOrdinal) continue;
      if (!openHumanGroup || openHumanGroup.sourceOrdinal !== observation.sourceOrdinal) {
        openHumanGroup = createGroup('human', observation);
        // A human row is its own fold: revisions belong to the model's streaming snapshots, so a human
        // group is never keyed by `messageId` and never reopened by a later row.
        openHumanGroup.hasVisibleText = true;
        openHumanGroup.text = '';
        openHumanGroup.bodyRow = rowOf(observation);
        groups.push(openHumanGroup);
      }
      openHumanGroup.rowText += observation.text;
      openHumanGroup.text = openHumanGroup.rowText;
      continue;
    }
    if (observation.type === 'tool-use') {
      openHumanGroup = null;
      if (observation.frame === REPLAY_FRAME) continue;
      let group = assistantGroups.get(observation.messageId);
      if (!group) {
        group = createGroup('assistant', observation);
        assistantGroups.set(observation.messageId, group);
        groups.push(group);
      }
      absorbToolUse(group, observation);
      continue;
    }
    if (observation.type === 'tool-result') {
      openHumanGroup = null;
      pendingResults.set(observation.toolUseId, observation);
    }
  }

  const folds = groups.map((group, ordinal) => ({
    ordinal,
    role: group.role,
    sourceOrdinal: group.sourceOrdinal,
    sourceEntryId: group.sourceEntryId,
    timestamp: group.timestamp,
    hostTurn: group.hostTurn,
    mainCall: group.mainCall,
    // message===null is how a tool-only fold says "no visible body here". Its tool evidence still
    // travels, and every line consumer walks it the same way.
    message: group.hasVisibleText ? { role: group.role, text: group.text } : null,
    // The row that wrote the body that survived; null exactly where `message` is.
    bodyRow: group.hasVisibleText ? group.bodyRow : null,
    toolPairs: group.toolUseIds.map(id => pairFor(id, group.toolByUseId.get(id), pendingResults)),
  }));

  return { folds };
}

function pairFor(toolUseId, use, pendingResults) {
  const result = pendingResults.get(toolUseId);
  // A result is consumed by the first fold that claims its id; a later fold carrying the same id holds a
  // revision of that one call and pairs with nothing, so the result is shown once.
  if (result !== undefined) pendingResults.delete(toolUseId);
  return {
    toolUseId,
    name: use.name,
    input: use.input,
    // The row that issued the surviving payload — the row `T` names for this line.
    sourceOrdinal: use.sourceOrdinal,
    sourceEntryId: use.sourceEntryId,
    timestamp: use.timestamp,
    // A tool use's own working directory, carried uninterpreted: whatever resolves a pair's resources does it
    // from this pair. `resourceKeys` is the one list shared Turn History reads.
    cwd: use.cwd,
    resourceKeys: [],
    // null means "no result row paired with this tool use", which is not the same as a result row that
    // carried no annotation — that one has a `resultMeta` whose annotation is absent.
    result: result === undefined ? null : result.content,
    // undefined means "no native is_error to report"; an unpaired tool use has none either.
    isError: result === undefined ? undefined : result.isError,
    resultMeta: result === undefined ? null : result.resultMeta,
    resultSourceOrdinal: result === undefined ? null : result.sourceOrdinal,
    resultSourceEntryId: result === undefined ? null : (result.sourceEntryId || null),
    resultTimestamp: result === undefined ? null : (result.timestamp ?? null),
  };
}

/**
 * The lines of ONE fold — the single definition of what counts as a line: one `visible` line when the
 * fold has a body, then one `tool` line per pair in `toolPairs` order.
 *
 * Every line carries its OWN source coordinates. A body's are its fold's; a tool line's are the tool
 * use's own row, because a message spreads its content blocks over rows and the row a reader opens for a
 * call is the one the call was written on.
 *
 * @param {object} fold - one element of projectDialogue's folds
 * @returns {object[]}
 */
export function dialogueFoldLines(fold) {
  const lines = [];
  if (fold.message) {
    lines.push({
      kind: 'visible',
      foldOrdinal: fold.ordinal,
      sourceOrdinal: fold.sourceOrdinal,
      sourceEntryId: fold.sourceEntryId,
      timestamp: fold.timestamp,
      message: fold.message,
      tool: null,
    });
  }
  for (const tool of fold.toolPairs || []) {
    lines.push({
      kind: 'tool',
      foldOrdinal: fold.ordinal,
      sourceOrdinal: tool.sourceOrdinal,
      sourceEntryId: tool.sourceEntryId,
      timestamp: tool.timestamp,
      message: null,
      tool,
    });
  }
  return lines;
}

/**
 * Enumerate a whole projection as lines: dialogueFoldLines over folds, in canonical order. A line is a fold's
 * own, so a reader that works per fold, Turn grouping and search among them, resolves a fold through this one
 * traversal. A reader that needs the rows in source order asks `enumerateDialogueEntities`, which lists the
 * same bodies, calls and results as independent entities, each on the row that wrote it.
 *
 * @param {object[]} folds - projectDialogue's folds
 * @returns {object[]}
 */
export function enumerateDialogueLines(folds) {
  if (!Array.isArray(folds)) return [];
  return folds.flatMap(fold => dialogueFoldLines(fold));
}

// At one ordinal a body is listed before a call and a call before a result: the order an assistant message
// is written in.
const ENTITY_RANK = { body: 0, call: 1, result: 2 };

/**
 * The row entities of a whole projection in source order: each fold's body, each of its calls and each call's
 * paired result is an entity of its own, placed by the row that wrote it. A fold's coordinates are therefore not
 * its body entity's when a later row rewrote the body, and a result is on its own row, not its call's. Entities
 * sharing an ordinal keep `ENTITY_RANK` order, then the folds' own order.
 *
 * - `body`: the fold's message, on `bodyRow`. A fold with no message has none.
 * - `call`: every call the fold holds, on the row that wrote the payload that survived, whether or not a result
 *   was paired — a bound that cuts an answer off leaves the call in.
 * - `result`: the result paired with a call, on its own row. A result with no call in the projection is no pair
 *   and no entity; it is related to its call through `tool.toolUseId`.
 *
 * Each entity also carries its fold's `foldOrdinal`, `role`, `hostTurn` and `mainCall`, and either `message` (a
 * body) or `tool` (a call or a result: the very pair `dialogueFoldLines` hands out, so a key a caller sets on it
 * is seen here too) with the other null.
 *
 * @param {object[]} folds - projectDialogue's folds
 * @returns {{ kind: 'body'|'call'|'result', foldOrdinal: number, role: string, hostTurn: number|null,
 *   mainCall: boolean, sourceOrdinal: number, sourceEntryId: string|null, timestamp: number|null,
 *   message: object|null, tool: object|null }[]}
 */
export function enumerateDialogueEntities(folds) {
  if (!Array.isArray(folds)) return [];
  const entities = [];
  for (const fold of folds) {
    const owner = { foldOrdinal: fold.ordinal, role: fold.role, hostTurn: fold.hostTurn, mainCall: fold.mainCall };
    if (fold.message) {
      const { sourceOrdinal, sourceEntryId, timestamp } = fold.bodyRow;
      entities.push({ kind: 'body', ...owner, sourceOrdinal, sourceEntryId, timestamp, message: fold.message, tool: null });
    }
    for (const pair of fold.toolPairs || []) {
      entities.push({
        kind: 'call', ...owner, message: null, tool: pair,
        sourceOrdinal: pair.sourceOrdinal, sourceEntryId: pair.sourceEntryId, timestamp: pair.timestamp,
      });
      if (pair.resultSourceOrdinal == null) continue;
      entities.push({
        kind: 'result', ...owner, message: null, tool: pair,
        sourceOrdinal: pair.resultSourceOrdinal, sourceEntryId: pair.resultSourceEntryId, timestamp: pair.resultTimestamp,
      });
    }
  }
  return entities.sort((a, b) => a.sourceOrdinal - b.sourceOrdinal || ENTITY_RANK[a.kind] - ENTITY_RANK[b.kind]);
}
