// lib/surface-projection.js — Surface Projection: what the model's main surface holds, as the observations of the log
// say. It owns what the measurement does not: which tool use is still waiting for which result, what a completed call
// attributed to which lines of which files (the Attribution Record the interpreter fixes at first ingestion), the lines
// each file holds as the epoch's calls left them, the text of each skill, and which lines the model was shown as they
// stand. It prices nothing and reads no model policy: a completion is a fact for the measurement to price.
//
// `stage(frame)` takes one frame's observations in log order and answers a plan without publishing it: the facts the
// observations complete, the lines held at each usage observation, the records to keep, the diagnostics owed and the
// view the frame leaves. `commit()` of the plan publishes that view and moves the cursor; until then `current()` is the
// view before. A frame is staged from the committed state, never from another staged one, so a history slice is a
// second instance staged over the observations of a prefix.
//
// The cursor is the greatest `sourceOrdinal` ingested so far: a completion above it is the first this log has seen, and
// only a first completion in a live frame is offered to the store. That judgement is the projection's own, never the
// replay label a frame wears, because a rewind frame carries completions that arrive for the first time among
// observations it takes again.
//
// A harness also states what the observations do not say of the surface itself, in `frame.surface`: items `{ at, sources, pruned, rebase, removed? }`, or `{ at, unknown: true }` where it could not read the surface. An item is taken after the last
// observation whose ordinal is not above its `at`, ahead of the first when none is, so each stands in the order of the log among the observations. `sources` are the
// carrier sources and the sources of a load's read message the surface holds, in its order, and `pruned` the calls whose result a pruner replaced and that is still on it; each item states them
// whole; `removed`, present only when non-empty, is the `sourceOrdinal`s of the rows of calls and results that the item's replacement took off the surface. An unknown one makes the view of the epoch unknown from there to its end (the next `epoch-boundary` observation), and is nothing to the calls: the facts, the records and the lines held
// at a usage are what the observations make of them, while the items behind it are no more read, so no restatement is stated over a base that cannot be told. A surface that cannot be read is no empty surface.
//
// The surface moves the evidence in two ways. A seal (`rebase`) is where the surface is restated: the lines held become the fold of the sources still on it (`foldCarried`), not
// what the replaced calls left, and every original read's proof is dropped with them, those results being off the surface; the resources whose held content changed (a file's lines by key and fingerprint, a skill's text, not the rows a carrier renders them in) are stated as one `restatement` fact at the seal's place, in the sizes of the new base, for the measurement
// to take up. Any other item only changes what is shown: a source added to the list is applied behind the proofs there are, one that left, or a row of a call or result taken off the surface (`removed`), is cause to fold the proof of the sources again, and the proofs of the calls with it.
// A source that is not in the shape of carried evidence (`isCarriedEvidenceSource`) takes part in neither the lines held nor the proof, and is a diagnostic. The calls `/sw-load` replays hold the lines they attributed like any other, and prove none: the read message of the load, a source of the surface, says what the model was shown.
//
// What a view says is coordinates only: the `sourceOrdinal` of an observation, a resource key, a line number, a
// fingerprint. It speaks no carrier, slot, node or `turn/step/callId`.

import { applyShown, foldCarried, foldShown, isCarriedEvidenceSource } from './carried-evidence.js';
import { isLineHeld } from './held-read.js';
import { fingerprintOf, normalizeLine } from './line-align.js';
import { REPLAY_FRAME } from './member-rows.js';
import { sideTextOf } from './resource-attribution.js';
import { skillKeyOf, skillNameOf } from './resource-key.js';
import { escapeReminder } from './system-reminder.js';
import { CJK_RE } from './token-estimate.js';
import { foldInto } from './tool-evidence.js';
import { rowOf } from './working-tree-text.js';

// The scope of the diagnostics the projection owes of what its own input says.
const SCOPE = 'surface-projection';

function invariant(ok, message) {
  if (!ok) throw new Error(`surface projection invariant: ${message}`);
}

// The line keys each resource holds, ascending: a resource held with no line answers an empty list.
const linesOf = scratch => new Map([...scratch].map(([resourceKey, held]) => [resourceKey, [...held.keys()].sort((a, b) => a - b)]));

// ── State ────────────────────────────────────────────────────────────────────

const cjkOf = text => (text.match(CJK_RE) ?? []).length;

// One epoch's state, none of it edited in place once a view holds it: the Maps are copied by `stage`, and what a Map
// holds is replaced under its key, so a view of an earlier state keeps what it held. `calls` is one entry per tool use
// id, with one phase per id: `held` (a result seen before any use — the Source does not order a result after its use),
// `await-result`, `await-skill-payload`, `completed`. `scratch` is the interpreter's: resource key to line key to the
// counts and fingerprint of the entry. `skills` is the text of each skill, by resource key. `touchedBy` is the resource
// keys by the ordinal of the row that touched them (the contract of the view's `resourcesOf`), and `resourcesOf` those each completed call touched, by its id. `shown` is the proof of each line the model was
// shown as it stands: resource key to line key to `{ fp, chars }` where a call showed it, or `{ text }` where a source on the surface wrote it. `surface` is what the harness last stated of the
// surface, `{ sources, pruned }`, replaced as a whole by each item; `unknown` is whether an item stated the surface unreadable since the epoch began.
const emptyEpoch = () => ({
  calls: new Map(),
  scratch: new Map(),
  skills: new Map(),
  touchedBy: new Map(),
  resourcesOf: new Map(),
  shown: new Map(),
  surface: { sources: [], pruned: [] },
  unknown: false,
});

const copyEpoch = ({ calls, scratch, skills, touchedBy, resourcesOf, shown, surface, unknown }) => ({
  calls: new Map(calls),
  scratch: new Map(scratch),
  skills: new Map(skills),
  touchedBy: new Map(touchedBy),
  resourcesOf: new Map(resourcesOf),
  shown: new Map(shown),
  surface,
  unknown,
});

// What the entries of a record say a call showed: a line with a fingerprint that no relocation moved is shown as it
// stands, whether the call returned it or carried it in its arguments, so its proof is the fingerprint and the length
// it was shown at; a vacated key, an entry that moved and an entry with no fingerprint have none, and a resource a call
// replaced whole starts over. What replaces a key replaces the proof a source gave it as well.
function foldRead(shown, effects) {
  for (const { impacts } of effects) {
    for (const { resourceKey, kind, entries } of impacts) {
      const proofs = kind === 'replace-fragments' ? new Map() : new Map(shown.get(resourceKey));
      for (const { key, chars, fp, moved } of entries) {
        if (fp !== undefined && moved !== true) proofs.set(key, { fp, chars });
        else proofs.delete(key);
      }
      shown.set(resourceKey, proofs);
    }
  }
}

// What a resource holds, as a restatement tells one held from another: `same` is the content of it, a file's line keys with the fingerprint of each and a skill's text, which the rows a carrier renders do not change; `sizes` are
// the entries the restatement states, a file's lines by key, ascending, and a skill one entry of its text.
function heldSetOf(scratch, skills) {
  const held = new Map();
  for (const [resourceKey, lines] of scratch) {
    const ascending = [...lines].sort(([a], [b]) => a - b);
    held.set(resourceKey, {
      same: ascending.map(([key, { fp }]) => `${key}:${fp}`).join(','),
      sizes: ascending.map(([key, { chars, cjk }]) => ({ key, chars, cjk })),
    });
  }
  for (const [resourceKey, text] of skills) held.set(resourceKey, { same: text, sizes: [{ key: 1, chars: text.length, cjk: cjkOf(text) }] });
  return held;
}

// The restatement of the set held `after` against the one held `before`: the resources whose content differs, a resource held before and not after as `null` and one held with no line as an empty list, each stated in the sizes of the new base;
// null where none differs, for a held set that did not change is no statement.
function restatementOf(at, before, after) {
  const resources = [];
  for (const resourceKey of [...new Set([...before.keys(), ...after.keys()])].sort()) {
    const now = after.get(resourceKey);
    const was = before.get(resourceKey);
    if (now === undefined ? was !== undefined : was === undefined || was.same !== now.same) resources.push({ resourceKey, entries: now?.sizes ?? null });
  }
  return resources.length === 0 ? null : { kind: 'restatement', at, baseId: `base:${at}`, resources };
}

// The lines of the files a chain carries, as the impacts that write them into a scratch: each file whole, and every entry of the size and the fingerprint of the row a carrier renders for it.
const carriedImpacts = paths => [...paths].map(([resourceKey, { lines }]) => ({
  resourceKey,
  kind: 'replace-fragments',
  entries: [...lines].map(([key, text]) => ({ key, chars: rowOf({ number: key, text }).length, cjk: cjkOf(text), fp: fingerprintOf(normalizeLine(text)) })),
}));

// Whether `next` is `previous` with sources added behind them, the very sources.
const extendsSources = (previous, next) => next.length >= previous.length && previous.every((source, at) => next[at] === source);

// ── Views ────────────────────────────────────────────────────────────────────

const noAnswer = () => null;

/** The view of a surface that could not be read: every question is unanswered, which is not an empty surface. */
export const UNKNOWN_VIEW = Object.freeze({
  known: false,
  heldPaths: noAnswer,
  heldSkills: noAnswer,
  heldOf: noAnswer,
  shownOf: noAnswer,
  resourcesOf: noAnswer,
});

// The files a pruner's replacement result may have cut: those the calls whose results it replaced were attributed to; null
// when the epoch holds no completion of one of those calls, for then the files cannot be named.
function cutBy(pruned, resourcesOf) {
  const resourceKeys = new Set();
  for (const toolUseId of pruned) {
    const named = resourcesOf.get(toolUseId);
    if (named === undefined) return null;
    for (const resourceKey of named) resourceKeys.add(resourceKey);
  }
  return resourceKeys;
}

// Whether the proof of a line, if there is one, says the model was shown `line` as it stands: a line with the reminder's closing tag was written escaped, whoever showed it; the text of a source's line is the line's own, the proof of a call's the
// fingerprint and the length the call showed it at.
function isShown(line, proof) {
  if (proof === undefined || escapeReminder(line.text) !== line.text) return false;
  return typeof proof.text === 'string' ? proof.text === line.text : isLineHeld(line, proof);
}

function viewOf({ scratch, skills, touchedBy, resourcesOf, shown, surface }) {
  const cut = cutBy(surface.pruned, resourcesOf);
  return Object.freeze({
    known: true,
    /** @returns {Map<string, number[]>} each file held, to the line keys it holds, ascending: a file with no line to `[]`, a file not held absent. */
    heldPaths: () => linesOf(scratch),
    /** @returns {Map<string, string>} each skill held by name, to its text. */
    heldSkills: () => new Map([...skills].map(([resourceKey, text]) => [skillNameOf(resourceKey), text])),
    /**
     * The lines held of one file: `fp` the fingerprint of the line, null where there is none, `moved` whether the entry
     * was placed under the key of the line it is on now, which no call showed at that key.
     * @returns {{ lines: { key: number, fp: ?number, moved: boolean }[] } | null} null for a file not held; `lines` is empty for one held with none.
     */
    heldOf: (resourceKey) => {
      const held = scratch.get(resourceKey);
      if (held === undefined) return null;
      return { lines: [...held].sort(([a], [b]) => a - b).map(([key, entry]) => ({ key, fp: entry.fp ?? null, moved: entry.moved === true })) };
    },
    /**
     * Whether each of `lines` (`{ number, text }`) is one the model was shown word for word at its number, by a call on the surface or a source it holds, and not since taken away.
     * A file a pruner's replacement result may have cut proves nothing, and none does while a replaced result's call has no completion in the epoch: the files it covered cannot be named.
     * @returns {boolean[]} one per line, all false for a file nothing proves.
     */
    shownOf: (resourceKey, lines) => {
      const proofs = cut === null || cut.has(resourceKey) ? undefined : shown.get(resourceKey);
      return lines.map(line => proofs !== undefined && isShown(line, proofs.get(line.number)));
    },
    /**
     * The resource keys the rows at `sourceOrdinals` touched, a skill's with its `skill:` prefix: for a completed call, the row that carries its result, which a use releasing it later does not move; for a Claude Code skill whose payload has text, also the row that carries the payload. A row is known once committed.
     * @returns {Set<string>}
     */
    resourcesOf: (sourceOrdinals) => {
      const resourceKeys = new Set();
      for (const ordinal of sourceOrdinals) for (const resourceKey of touchedBy.get(ordinal) ?? []) resourceKeys.add(resourceKey);
      return resourceKeys;
    },
  });
}

// ── Projection ───────────────────────────────────────────────────────────────

const positionKey = (batch, index) => `${batch}:${index}`;

/**
 * @param {object} options
 * @param {string} options.scope the scope of the diagnostics it owes
 * @param {{ interpretCall: function, completeCall: function }} options.interpreter the unpriced core of the tool evidence interpreter (`lib/tool-evidence.js`)
 * @param {function|null} options.skillPayload the counts of a skill payload observation, null for a harness with none
 * @param {?string} options.sessionCwd the directory a relative path resolves against when a row names none
 * @param {function} [options.recall] `recall(toolUseId)` the Attribution Record the store holds of a call, which may throw; absent for a log with no session, whose frames keep no record
 * @returns {{ stage: function, current: function }}
 */
export function createSurfaceProjection({ scope, interpreter, skillPayload, sessionCwd, recall }) {
  invariant(typeof interpreter?.interpretCall === 'function' && typeof interpreter.completeCall === 'function',
    'interpreter must provide interpretCall and completeCall');
  invariant(skillPayload === null || typeof skillPayload === 'function', 'skillPayload must be a function or null');
  invariant(recall === undefined || typeof recall === 'function', 'recall must be a function');

  const first = emptyEpoch();
  let committed = { epoch: first, cursor: -1, view: viewOf(first) };

  /**
   * The plan of one frame over the committed state; nothing is published until `plan.commit()`.
   * `facts` are the completions, skill payloads and restatements in the order of their places; `lead` those before the
   * first observation; `after(batch, index)` those that stand after the observation at that position (the facts it completed, and the restatement of a seal whose place it is); `heldAt(batch, index)` the
   * lines held, resource key to ascending line keys, when the usage observation at that position was ingested, null
   * for a position that is none; `issued(batch, index)` whether the `tool-use` there was taken as the issue of its call,
   * which a use of a call already completed or awaiting its skill payload is not; `records` the Attribution Records to
   * keep, `{ toolUseId, record }`; `diagnostics`; `view` the view the frame leaves, `UNKNOWN_VIEW` when the surface of the epoch was stated unreadable. A position is the observation's
   * `{ batch, index }` in `frame.batches`. A `replace` or a `rotate` frame is staged on an instance made for it. The observations of a frame ascend by `sourceOrdinal`, and the
   * `at` of the items of `frame.surface` ascend strictly: a frame whose items do not is refused before anything is staged.
   * @param {{ transition: string, captureMode?: string, batches?: object[][], surface?: ({ at: number, sources: object[], pruned: string[], rebase: boolean, removed?: number[] } | { at: number, unknown: true })[] }} frame
   */
  function stage(frame) {
    invariant(frame !== null && typeof frame === 'object', 'frame must be an object');
    const before = committed;
    // A rewind takes the open epoch again from its first observation; the epochs behind it are not projected again.
    let epoch = frame.transition === 'rewind' ? emptyEpoch() : copyEpoch(before.epoch);
    let cursor = before.cursor;
    // A rewind frame is live by what it is: the completions above the cursor in it have not been seen before, whatever
    // replay label its observations came under.
    const live = frame.transition === 'rewind' || (frame.transition === 'append' && frame.captureMode === 'live');
    const facts = [];
    const lead = [];
    const afterAt = new Map();
    const heldAt = new Map();
    const issuedAt = new Set();
    const records = [];
    const diagnostics = [];

    const items = frame.surface ?? [];
    items.reduce((previous, item) => {
      invariant(Number.isInteger(item?.at) && item.at > previous, 'the items of frame.surface must ascend by an integer `at`');
      return item.at;
    }, -Infinity);
    let taken = 0;

    // Whether a source of the surface has the shape of carried evidence, judged once in a frame: one that has not is left out whole and owes one diagnostic.
    const judged = new Map();
    const isSound = (source) => {
      if (!judged.has(source)) {
        const sound = isCarriedEvidenceSource(source);
        judged.set(source, sound);
        if (!sound) {
          diagnostics.push({
            scope: SCOPE,
            code: 'carrier_source_unrecognized',
            message: 'a source of the surface is not in the shape of carried evidence and is left out of the lines held and shown',
          });
        }
      }
      return judged.get(source);
    };

    // The sizes the epoch holds are restated at a seal: the fold of the sources still on the surface replaces what the calls left.
    function rebase(item, good) {
      const before = heldSetOf(epoch.scratch, epoch.skills);
      const chain = foldCarried(good);
      const scratch = new Map();
      foldInto(scratch, [{ impacts: carriedImpacts(chain.paths) }], false);
      epoch.scratch = scratch;
      epoch.skills = new Map([...chain.skills].map(([name, text]) => [skillKeyOf(name), text]));
      epoch.shown = foldShown(good);
      const fact = restatementOf(item.at, before, heldSetOf(epoch.scratch, epoch.skills));
      if (fact !== null) emit(fact);
    }

    // An item states the surface whole. A source added behind the ones there are is applied to the proof; a list that is no extension of the last, or an item that took the rows of calls and results off the surface, is the proof afresh, the original reads' with it.
    function takeItem(item) {
      const { sources, pruned } = item;
      const previous = epoch.surface;
      if (item.rebase === true) {
        rebase(item, sources.filter(isSound));
      } else if (extendsSources(previous.sources, sources) && !(item.removed?.length > 0)) {
        for (const source of sources.slice(previous.sources.length).filter(isSound)) applyShown(epoch.shown, source);
      } else {
        epoch.shown = foldShown(sources.filter(isSound));
      }
      epoch.surface = { sources, pruned };
    }

    // The items whose `at` is below `ordinal` stand after the last observation ingested and ahead of the one at `ordinal`. Once the surface is unreadable the epoch reads no item again.
    function takeSurface(below) {
      for (; taken < items.length && items[taken].at < below; taken += 1) {
        const item = items[taken];
        if (epoch.unknown) continue;
        if (item.unknown === true) epoch.unknown = true;
        else takeItem(item);
      }
    }

    // A recall that fails is a miss and a diagnostic of the frame, never an exception: the call is matched again.
    const recalled = recall === undefined ? undefined : (toolUseId) => {
      try {
        return recall(toolUseId);
      } catch (error) {
        diagnostics.push({
          scope,
          code: 'attribution_recall_failed',
          message: `attribution record for tool use ${toolUseId} could not be recalled: ${error instanceof Error ? error.message : String(error)}`,
        });
        return null;
      }
    };

    // The position of the observation last ingested and its ordinal, which the facts it produces are at; no position yet is the lead.
    let position = '';
    let ordinal = -1;

    // The ordinals the view's `resourcesOf` documents.
    function touch(resourceKeys, at) {
      if (resourceKeys.length === 0) return;
      epoch.touchedBy.set(at, new Set([...(epoch.touchedBy.get(at) ?? []), ...resourceKeys]));
    }

    function emit(fact) {
      facts.push(fact);
      if (position === '') lead.push(fact);
      else afterAt.set(position, [...(afterAt.get(position) ?? []), fact]);
    }

    // A call completes once, at the ordinal of the observation that completes it: its result, or the use that releases
    // a result seen before it.
    function complete(pending, result, replay) {
      const done = interpreter.completeCall(pending, result, { scratch: epoch.scratch, recall: recalled, copy: true });
      epoch.calls.set(pending.toolUseId, done.nonFile !== null && skillPayload !== null
        ? { phase: 'await-skill-payload', resourceKey: done.nonFile.resourceKey, model: pending.model }
        : { phase: 'completed' });
      // A call `/sw-load` replayed holds its lines, and the read message of the load says what the model was shown.
      if (done.record !== null && !replay) foldRead(epoch.shown, done.record.effects);
      if (done.nonFile !== null) epoch.skills.set(done.nonFile.resourceKey, sideTextOf(result.content));
      const resourceKeys = done.nonFile !== null
        ? [done.nonFile.resourceKey]
        : [...new Set((done.record?.effects ?? []).flatMap(({ impacts }) => impacts.map(impact => impact.resourceKey)))];
      epoch.resourcesOf.set(pending.toolUseId, resourceKeys);
      touch(resourceKeys, result.sourceOrdinal);
      if (live && done.fresh && recall !== undefined && ordinal > before.cursor) {
        records.push({ toolUseId: pending.toolUseId, record: done.record });
      }
      emit({
        kind: 'completion',
        at: ordinal,
        toolUseId: pending.toolUseId,
        name: pending.name,
        issuingStepId: pending.issuingStepId,
        model: pending.model,
        isError: result.isError === true,
        effectsOnly: result.effectsOnly === true,
        resourceKeys,
        record: done.record,
        nonFile: done.nonFile,
        loadToken: done.loadToken,
      });
    }

    function ingestUse(observation) {
      const entry = epoch.calls.get(observation.toolUseId);
      if (entry !== undefined && (entry.phase === 'await-skill-payload' || entry.phase === 'completed')) return;
      const pending = interpreter.interpretCall(observation, { sessionCwd });
      const replay = observation.frame === REPLAY_FRAME;
      epoch.calls.set(observation.toolUseId, { phase: 'await-result', pending, replay });
      issuedAt.add(position);
      // A held result completes at the use that releases it; the frame it arrived in is not kept.
      if (entry !== undefined && entry.phase === 'held') complete(pending, entry.result, replay);
    }

    function ingestResult(observation) {
      const entry = epoch.calls.get(observation.toolUseId);
      if (entry === undefined) {
        epoch.calls.set(observation.toolUseId, { phase: 'held', result: observation });
        return;
      }
      // Every other phase makes this a duplicate result, which completes nothing.
      if (entry.phase === 'await-result') complete(entry.pending, observation, entry.replay);
    }

    // The payload a Claude Code skill result promised restates the skill at its real size and replaces its text; one
    // of no text states nothing.
    function ingestPayload(observation) {
      const entry = epoch.calls.get(observation.toolUseId);
      if (entry === undefined || entry.phase !== 'await-skill-payload') return;
      epoch.calls.set(observation.toolUseId, { phase: 'completed' });
      const counts = skillPayload(observation);
      if (counts === null) return;
      epoch.skills.set(entry.resourceKey, observation.text);
      touch([entry.resourceKey], ordinal);
      emit({
        kind: 'skill-payload',
        at: ordinal,
        toolUseId: observation.toolUseId,
        model: entry.model,
        resourceKey: entry.resourceKey,
        chars: counts.chars,
        cjk: counts.cjk,
      });
    }

    (frame.batches ?? []).forEach((batch, batchIndex) => {
      batch.forEach((observation, index) => {
        invariant(Number.isInteger(observation.sourceOrdinal), 'an observation must name the ordinal of its row');
        takeSurface(observation.sourceOrdinal);
        position = positionKey(batchIndex, index);
        ordinal = observation.sourceOrdinal;
        switch (observation.type) {
          case 'epoch-boundary':
            // Clearing ends every call the closing epoch issued: a result arriving afterwards finds no use and is held.
            epoch = emptyEpoch();
            break;
          case 'tool-use':
            ingestUse(observation);
            break;
          case 'tool-result':
            ingestResult(observation);
            break;
          case 'skill-payload':
            ingestPayload(observation);
            break;
          case 'usage':
            heldAt.set(position, new Map(epoch.scratch));
            break;
          default:
            break;
        }
        cursor = Math.max(cursor, ordinal);
      });
    });

    takeSurface(Infinity);
    const next = { epoch, cursor, view: epoch.unknown ? UNKNOWN_VIEW : viewOf(epoch) };
    let committedOnce = false;
    return {
      facts,
      lead,
      records,
      diagnostics,
      view: next.view,
      after: (batch, index) => afterAt.get(positionKey(batch, index)) ?? [],
      heldAt: (batch, index) => {
        const scratch = heldAt.get(positionKey(batch, index));
        return scratch === undefined ? null : linesOf(scratch);
      },
      issued: (batch, index) => issuedAt.has(positionKey(batch, index)),
      commit() {
        invariant(!committedOnce, 'a plan commits once');
        committedOnce = true;
        committed = next;
      },
    };
  }

  return { stage, current: () => committed.view };
}
