// The DSH translation of the surface the host folds (`lib/harness/dsh/surface-facts.js`): the facts one pushed event states of the model's main surface, as the host's own `foldSurface` and the message projections of its current session format give them. The folds are the checkout's real ones (`SW_DSH_CHECKOUT`); a case that needs none runs with a fold that fails the case when it is called, and the others are skipped without a checkout.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';

import { createSurfaceFacts } from '../lib/harness/dsh/surface-facts.js';
import { callIdOf } from '../lib/harness/dsh/transcript-observation.js';
import { SURFACE_KIT } from './helpers/dsh-mode-kit.js';
import {
  assistantMessage, compactCheckpoint, compactionPrune, imageMessage, imageOffload, innerAttempt, innerCall, innerEnd, innerSealCarrier,
  loadPayload, loadReads, prunedResult, sessionLog, systemMessage, systemReplacement, toolResult, userMessage,
} from './helpers/dsh-events.js';

const NEEDS_CHECKOUT = SURFACE_KIT === null ? { skip: 'SW_DSH_CHECKOUT is unset' } : {};

const SLOTS = [{ seqs: [] }];

/** A fold that is no fold to be asked: a case whose events state their facts without a fold fails if one is made. */
const NO_FOLD = Object.freeze({
  foldSurface: () => { throw new Error('the surface was folded'); },
  projections: [],
});

/** The checkout's fold, and a spy over it that records the prefix and the projections each call was given. */
function spiedKit(projections = SURFACE_KIT.projections) {
  const folds = [];
  return {
    folds,
    kit: {
      projections,
      foldSurface(events, given) {
        folds.push({ length: events.length, events: [...events], projections: given });
        return SURFACE_KIT.foldSurface(events, given);
      },
    },
  };
}

/** What each event of `log` states pushed one by one, aligned with the events. */
function statedBy(log, kit) {
  const facts = createSurfaceFacts(kit);
  return log.map(event => facts.push(event));
}

/** A carrier of `cited` replacing the surface from `first` through `last`, the least and greatest of the events by default. */
const carrier = (cited, { first = cited[0], last = cited.at(-1), slots = SLOTS } = {}) => innerSealCarrier({
  sourceEventSeqs: cited.map(event => event.seq), startSeq: first.seq, endSeq: last.seq, slots,
});

/** A compact-checkpoint over the nodes `first` through `last`, citing `cited`. */
const checkpoint = (cited, { first = cited[0], last = cited.at(-1) } = {}) => ({
  ...compactCheckpoint({ startSeq: first.seq, endSeq: last.seq }), sourceEventSeqs: cited.map(event => event.seq),
});

const sourceOf = event => event.data.source;

describe('the end points of a replacement are positions on the surface the fold gave', NEEDS_CHECKOUT, () => {
  test('a numeric range that holds a node outside the replaced span still keeps that node', () => {
    // After carrier A the surface is [u0, A, u3]; u5 follows. B replaces u3 through u5, and A's seq sits between them as a number only.
    const [u0, u1, u2, u3] = [0, 1, 2, 3].map(() => userMessage({ text: 'ask' }));
    const A = carrier([u1, u2]);
    const u5 = userMessage({ text: 'later' });
    const B = carrier([u3, u5]);
    const log = sessionLog([u0, u1, u2, u3, A, u5, B]);
    assert.ok(log[4].seq > log[3].seq && log[4].seq < log[5].seq, 'carrier A is numbered between the end points of B');
    const stated = statedBy(log, SURFACE_KIT);
    assert.equal(stated[4].at, 4);
    assert.deepEqual(stated[4].sources.map(source => source), [sourceOf(log[4])]);
    assert.equal(stated[6].at, 6);
    assert.equal(stated[6].sources.length, 2);
    assert.equal(stated[6].sources[0], sourceOf(log[4]), 'carrier A is still on the surface, ahead of B');
    assert.equal(stated[6].sources[1], sourceOf(log[6]));
  });

  test('the nodes a carrier replaces are the ones its end points frame, not the events its sourceEventSeqs cite', () => {
    // B cites carrier A, its own call record and its prune record beside the one node it replaces; A is not framed, so A stays.
    const [u0, u1, u2] = [0, 1, 2].map(() => userMessage({ text: 'ask' }));
    const A = carrier([u1]);
    const u4 = userMessage({ text: 'later' });
    const record = innerCall({ range: [] });
    const prune = compactionPrune(u4);
    const B = innerSealCarrier({ sourceEventSeqs: [record.seq, prune.seq, A.seq, u4.seq], startSeq: u4.seq, endSeq: u4.seq, slots: SLOTS });
    const log = sessionLog([u0, u1, u2, A, u4, record, prune, B]);
    const stated = statedBy(log, SURFACE_KIT);
    assert.equal(stated[7].sources.length, 2);
    assert.equal(stated[7].sources[0], sourceOf(log[3]), 'the cited carrier is not replaced');
    assert.equal(stated[7].sources[1], sourceOf(log[7]));
  });
});

describe('what each kind of event states', NEEDS_CHECKOUT, () => {
  test('only a carrier that completes its replacement is a rebase: the attempt, call and prune records and a summarize-only end state nothing', () => {
    const [u0, u1, u2] = [0, 1, 2].map(() => userMessage({ text: 'ask' }));
    const attempt = innerAttempt({ range: [] });
    const call = innerCall({ range: [] });
    const prune = compactionPrune(u2);
    const pause = innerEnd({ attempt: attempt.seq, outcome: 'summarized', reason: 'summarized only', slots: [], verbatimSeqs: [] });
    const seal = innerSealCarrier({ sourceEventSeqs: [call.seq, prune.seq, u1.seq, u2.seq], startSeq: u1.seq, endSeq: u2.seq, slots: SLOTS });
    const log = sessionLog([u0, u1, u2, attempt, call, prune, pause, seal]);
    const stated = statedBy(log, SURFACE_KIT);
    assert.deepEqual(stated.slice(0, 7), Array(7).fill(null));
    assert.deepEqual(stated[7], { at: 7, sources: [sourceOf(log[7])], pruned: [], rebase: true });
  });

  test('a compact checkpoint, a system replacement and a load read message with paths state a fold that is no rebase', () => {
    const head = systemMessage();
    const u1 = userMessage({ text: 'ask' });
    const reads = loadReads();
    const replaced = systemReplacement({ seq: head.seq });
    const clear = checkpoint([u1, reads]);
    const log = sessionLog([head, u1, reads, replaced, clear]);
    const stated = statedBy(log, SURFACE_KIT);
    assert.deepEqual(stated[0], null);
    assert.deepEqual(stated[1], null);
    assert.deepEqual(stated[2], { at: 2, sources: [sourceOf(log[2])], pruned: [], rebase: false });
    assert.deepEqual(stated[3], { at: 3, sources: [sourceOf(log[2])], pruned: [], rebase: false });
    assert.deepEqual(stated[4], { at: 4, sources: [], pruned: [], rebase: false }, 'a checkpoint puts none of the carriers on the surface');
  });

  test('a load payload message, which carries no evidence, and the events around the carrier are not folded', () => {
    const { folds, kit } = spiedKit();
    const log = sessionLog([
      userMessage({ text: 'ask' }), loadPayload(), assistantMessage({ text: 'ok' }), toolResult({ callId: 'c', text: 'x' }),
      innerCall({ range: [] }), compactionPrune(userMessage()),
    ]);
    assert.deepEqual(statedBy(log, kit), Array(log.length).fill(null));
    assert.equal(folds.length, 0);
  });

  test('the fold is made once for each carrier, load read with paths and non-pruner replacement, over the prefix kept so far', () => {
    const { folds, kit } = spiedKit();
    const head = systemMessage();
    const [u1, u2] = [1, 2].map(() => userMessage({ text: 'ask' }));
    const reads = loadReads();
    const seal = carrier([u1, u2]);
    const replaced = systemReplacement({ seq: head.seq });
    const pruneTarget = toolResult({ callId: 'p', text: 'text' });
    const pruned = prunedResult(pruneTarget);
    const log = sessionLog([head, reads, u1, u2, seal, pruneTarget, pruned, replaced]);
    statedBy(log, kit);
    assert.deepEqual(folds.map(fold => fold.length), [2, 5, 8], 'the load read, the carrier and the system replacement, none for the pruner');
    for (const fold of folds) {
      assert.deepEqual(fold.events, log.slice(0, fold.length));
      assert.ok(fold.events.every((event, index) => event === log[index]), 'the events are the ones pushed');
      assert.equal(fold.projections, kit.projections);
    }
  });
});

describe('the calls and results a replacement took off the surface', NEEDS_CHECKOUT, () => {
  // A replacement no kind of the host's own makes: it takes off the nodes its end points frame, and cites the events those nodes stand for.
  const replacing = (cited, { first = cited[0], last = cited.at(-1) } = {}) => ({
    ...userMessage({ text: 'note', kind: 'plugin-note' }),
    surfaceOp: { op: 'replace', startSeq: first.seq, endSeq: last.seq },
    sourceEventSeqs: cited.map(event => event.seq),
  });
  const callOf = (id, step = 1) => assistantMessage({ step, toolCalls: [{ id, name: 'read' }] });

  test('are the rows of the calls and results the fold says it took off, stated by their ordinals: the call and its result both, whatever else the range holds', () => {
    const u0 = userMessage({ text: 'ask' });
    const call = callOf('a');
    const result = toolResult({ callId: 'a', text: 'long' });
    const u3 = userMessage({ text: 'more' });
    const note = replacing([call, result, u3]);
    const log = sessionLog([u0, call, result, u3, note]);
    const stated = statedBy(log, SURFACE_KIT);
    assert.deepEqual(stated[4], { at: 4, sources: [], pruned: [], rebase: false, removed: [1, 2] });
  });

  test('are none where the replacement took off no call and no result: the fact has no `removed` at all', () => {
    const u0 = userMessage({ text: 'ask' });
    const said = assistantMessage({ text: 'thinking aloud' });
    const u2 = userMessage({ text: 'more' });
    const log = sessionLog([u0, said, u2, replacing([said, u2])]);
    const stated = statedBy(log, SURFACE_KIT);
    assert.deepEqual(stated[3], { at: 3, sources: [], pruned: [], rebase: false });
    assert.equal(Object.hasOwn(stated[3], 'removed'), false);
  });

  test('count the node of a pruner\'s replacement as the result it stands for, and the original result it cites beside it as none: only what the surface held is taken off', () => {
    const u0 = userMessage({ text: 'ask' });
    const call = callOf('a');
    const result = toolResult({ callId: 'a', text: 'long' });
    const prune = prunedResult(result);
    const note = replacing([call, result, prune], { first: call, last: prune });
    const log = sessionLog([u0, call, result, prune, note]);
    const stated = statedBy(log, SURFACE_KIT);
    assert.deepEqual(stated[4].removed, [1, 3]);
  });

  test('are stated by a fold of a carrier\'s replacement as well, and by a checkpoint\'s: the translation does not tell the kinds apart', () => {
    const u0 = userMessage({ text: 'ask' });
    const call = callOf('a');
    const result = toolResult({ callId: 'a', text: 'long' });
    const seal = carrier([call, result]);
    const clear = checkpoint([seal]);
    const log = sessionLog([u0, call, result, seal, clear]);
    const stated = statedBy(log, SURFACE_KIT);
    assert.deepEqual(stated[3].removed, [1, 2]);
    assert.equal(Object.hasOwn(stated[4], 'removed'), false, 'a checkpoint over a carrier took off no call');
  });

  test('state the surface unknown where the fold gives no account of the replacement it took, the translation not throwing', () => {
    const facts = createSurfaceFacts({ foldSurface: () => ({ nodes: [] }), projections: [] });
    const u0 = userMessage({ text: 'ask' });
    const log = sessionLog([u0, replacing([u0])]);
    assert.equal(facts.push(log[0]), null);
    assert.deepEqual(facts.push(log[1]), { at: 1, unknown: true });
  });
});

describe('the pruner replacement of one result', () => {
  test('is registered with the qualified identity of the call it answers and states the call without a fold', () => {
    const facts = createSurfaceFacts(NO_FOLD);
    const first = toolResult({ callId: 'read-1', turn: 2, step: 3, text: 'long' });
    const prune = prunedResult(first);
    const events = sessionLog([first, prune]);
    assert.equal(facts.push(events[0]), null);
    assert.deepEqual(facts.push(events[1]), { at: 1, sources: [], pruned: [callIdOf(2, 3, 'read-1')], rebase: false });
  });

  test('keeps every call it has registered, once, and a replacement of a replacement answers the same call', () => {
    const facts = createSurfaceFacts(NO_FOLD);
    const a = toolResult({ callId: 'a', text: 'long' });
    const b = toolResult({ callId: 'b', step: 2, text: 'long' });
    const pruneA = prunedResult(a);
    const pruneAgain = prunedResult(pruneA, { text: 'shorter' });
    const pruneB = prunedResult(b);
    const log = sessionLog([a, b, pruneA, pruneAgain, pruneB]);
    const stated = log.map(event => facts.push(event));
    assert.deepEqual(stated[2].pruned, [callIdOf(1, 1, 'a')]);
    assert.deepEqual(stated[3].pruned, [callIdOf(1, 1, 'a')]);
    assert.deepEqual(stated[4].pruned, [callIdOf(1, 1, 'a'), callIdOf(1, 2, 'b')]);
  });

  test('states the sources of the last fold, copied: a later fact does not change a fact already handed out', { ...NEEDS_CHECKOUT }, () => {
    const facts = createSurfaceFacts(SURFACE_KIT);
    const [u0, u1] = [0, 1].map(() => userMessage({ text: 'ask' }));
    const seal = carrier([u1]);
    const target = toolResult({ callId: 'a', text: 'long' });
    const prune = prunedResult(target);
    const log = sessionLog([u0, u1, seal, target, prune]);
    const stated = log.map(event => facts.push(event));
    assert.equal(stated[4].sources[0], sourceOf(log[2]));
    assert.notEqual(stated[4].sources, stated[2].sources);
    stated[4].sources.push('edited');
    assert.equal(stated[2].sources.length, 1);
  });

  test('stays registered until a fold finds the replacement off the surface: pruning A, a carrier that replaces it, then pruning B leaves B alone', { ...NEEDS_CHECKOUT }, () => {
    const facts = createSurfaceFacts(SURFACE_KIT);
    const u0 = userMessage({ text: 'ask' });
    const callA = assistantMessage({ step: 1, toolCalls: [{ id: 'a', name: 'read' }] });
    const resultA = toolResult({ callId: 'a', step: 1, text: 'long A' });
    const callB = assistantMessage({ step: 2, toolCalls: [{ id: 'b', name: 'read' }] });
    const resultB = toolResult({ callId: 'b', step: 2, text: 'long B' });
    const pruneA = prunedResult(resultA);
    const seal = carrier([callA, pruneA]);
    const pruneB = prunedResult(resultB);
    const log = sessionLog([u0, callA, resultA, callB, resultB, pruneA, seal, pruneB]);
    const stated = log.map(event => facts.push(event));
    assert.deepEqual(stated[5].pruned, [callIdOf(1, 1, 'a')]);
    assert.deepEqual(stated[6].pruned, [], 'the carrier took the replacement off the surface');
    assert.deepEqual(stated[7].pruned, [callIdOf(1, 2, 'b')], 'it does not come back with the next pruner replacement');
  });

  test('is the one a fold keeps on the surface when its node stays', { ...NEEDS_CHECKOUT }, () => {
    const facts = createSurfaceFacts(SURFACE_KIT);
    const [u0, u1] = [0, 1].map(() => userMessage({ text: 'ask' }));
    const target = toolResult({ callId: 'a', text: 'long' });
    const prune = prunedResult(target);
    const seal = carrier([u1]);
    const log = sessionLog([u0, target, u1, prune, seal]);
    const stated = log.map(event => facts.push(event));
    assert.deepEqual(stated[4].pruned, [callIdOf(1, 1, 'a')], 'the carrier replaced another node');
  });
});

describe('a content projection event', NEEDS_CHECKOUT, () => {
  // An image offload, a pruner replacement behind it and a carrier behind that; `more` events follow the carrier.
  const eventsOf = () => {
    const image = imageMessage({ images: 2 });
    const offload = imageOffload({ targets: [{ seq: image.seq, imageIndexes: [0] }] });
    const target = toolResult({ callId: 'a', text: 'long' });
    const prune = prunedResult(target);
    const [u2, u3] = [2, 3].map(() => userMessage({ text: 'ask' }));
    return [image, target, offload, prune, u2, u3, carrier([u2, u3])];
  };
  const logOf = () => sessionLog(eventsOf());

  test('that is registered changes no source and no pruned call, states nothing itself and does not make the surface unknown', () => {
    const log = logOf();
    const { folds, kit } = spiedKit();
    const stated = statedBy(log, kit);
    assert.equal(stated[2], null, 'the offload states nothing');
    assert.deepEqual(stated[3], { at: 3, sources: [], pruned: [callIdOf(1, 1, 'a')], rebase: false });
    assert.deepEqual(stated[6], { at: 6, sources: [sourceOf(log[6])], pruned: [callIdOf(1, 1, 'a')], rebase: true });
    assert.deepEqual(folds.map(fold => fold.length), [7]);
  });

  test('that no projection is given for fails the next fold alone: nothing before it states unknown, and the fold that finds it does', () => {
    const log = logOf();
    const { kit } = spiedKit([]);
    const stated = statedBy(log, kit);
    assert.equal(stated[2], null, 'the event itself is no fold');
    assert.deepEqual(stated[3], { at: 3, sources: [], pruned: [callIdOf(1, 1, 'a')], rebase: false }, 'a pruner replacement between folds is still known');
    assert.deepEqual(stated[6], { at: 6, unknown: true });
  });

  test('that no projection is given for is found again by each fold after the first that found it, and no fold is made for the events between', () => {
    const [u7, u8] = [userMessage({ text: 'again' }), userMessage({ text: 'more' })];
    const log = sessionLog([...eventsOf(), u7, u8, carrier([u7, u8])]);
    const { folds, kit } = spiedKit([]);
    const stated = statedBy(log, kit);
    assert.deepEqual(stated.slice(7, 9), [null, null]);
    assert.deepEqual(stated[6], { at: 6, unknown: true });
    assert.deepEqual(stated[9], { at: 9, unknown: true });
    assert.equal(folds.length, 2, 'one fold for each carrier, none for the events between');
  });
});

describe('a fold that throws', NEEDS_CHECKOUT, () => {
  test('states unknown at its event and the translation does not throw, whatever the fold threw', () => {
    const u0 = userMessage({ text: 'ask' });
    const ghost = userMessage({ text: 'no such node' });
    const seal = innerSealCarrier({ sourceEventSeqs: [ghost.seq], startSeq: ghost.seq, endSeq: ghost.seq, slots: SLOTS });
    const log = sessionLog([u0, seal]);
    const facts = createSurfaceFacts(SURFACE_KIT);
    assert.equal(facts.push(log[0]), null);
    assert.deepEqual(facts.push(log[1]), { at: 1, unknown: true });
  });

  test('is a throw of the prefix: a later event that would fold alone is unknown as well, and a pruner replacement states its call with the sources of the last fold that held', () => {
    const u0 = userMessage({ text: 'ask' });
    const u1 = userMessage({ text: 'ask' });
    const seal = carrier([u1]);
    const ghost = userMessage({ text: 'no such node' });
    const bad = innerSealCarrier({ sourceEventSeqs: [ghost.seq], startSeq: ghost.seq, endSeq: ghost.seq, slots: SLOTS });
    const u4 = userMessage({ text: 'ask' });
    const again = carrier([u4]);
    const earlier = toolResult({ callId: 'z', text: 'long' });
    const target = toolResult({ callId: 'a', text: 'long' });
    const log = sessionLog([u0, u1, seal, earlier, prunedResult(earlier), bad, u4, again, target, prunedResult(target)]);
    const stated = statedBy(log, SURFACE_KIT);
    assert.deepEqual(stated[2], { at: 2, sources: [sourceOf(log[2])], pruned: [], rebase: true });
    assert.deepEqual(stated[5], { at: 5, unknown: true });
    assert.deepEqual(stated[7], { at: 7, unknown: true });
    assert.deepEqual(stated[9], { at: 9, sources: [sourceOf(log[2])], pruned: [callIdOf(1, 1, 'z'), callIdOf(1, 1, 'a')], rebase: false });
  });
});

describe('an event the translation reads', () => {
  test('may be malformed and the translation does not throw', () => {
    const facts = createSurfaceFacts(NO_FOLD);
    for (const event of [{}, { type: 'user/message' }, { type: 'user/message', seq: 0, data: null }, { type: 'tool/result', seq: 1, data: {}, surfaceOp: { op: 'replace', startSeq: 0, endSeq: 0 } }]) {
      assert.doesNotThrow(() => facts.push(event));
    }
  });
});
