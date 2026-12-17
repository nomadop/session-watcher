// test/helpers/recall-stated.js — what the recall projection states of the requests of the frames a DSH source driver makes: the classification and the bill of each request as a receiver holds them once it has applied the frames in order.
import { createRecallProjection } from '../../lib/inner-seal/recall-projection.js';

/**
 * The completions the surface states of `frame` where `records` are the Attribution Records of its calls (by `toolUseId`): each `tool-result` observation of a call that has one completes it, at the ordinal of that observation.
 * @param {object} frame
 * @param {Record<string, object>} records
 * @returns {{ kind: 'completion', at: number, toolUseId: string, record: object }[]}
 */
export const completionsOf = (frame, records) => (frame.batches ?? []).flat()
  .filter(observation => observation.type === 'tool-result' && records[observation.toolUseId] !== undefined)
  .map(observation => ({ kind: 'completion', at: observation.sourceOrdinal, toolUseId: observation.toolUseId, record: records[observation.toolUseId] }));

/**
 * The facts a receiver holds once it has applied `frames` in order, the last fact of each request standing: a replace frame starts over and a rewind frame takes its epoch's again. `records` (by `toolUseId`) are the Attribution Records the surface fixes of the calls of the frames: each frame is staged with the completions of its own `tool-result` observations (`completionsOf`).
 * @param {object[]} frames
 * @param {Record<string, object>} [records]
 * @returns {Map<number, { kind: 'recall', seq: number, recall: (object|null), verdict: string }>} by the seq of the request
 */
export function statedOf(frames, records = {}) {
  const projection = createRecallProjection();
  let stated = new Map();
  for (const frame of frames) {
    if (frame.transition === 'replace') stated = new Map();
    if (frame.transition === 'rewind') stated = new Map([...stated].filter(([seq]) => seq < frame.lane[0].seq));
    const plan = projection.stage(frame, { facts: completionsOf(frame, records) });
    plan.commit();
    const facts = [...plan.lead, ...frame.batches.flatMap((batch, at) => batch.flatMap((_, index) => plan.after(at, index)))];
    for (const fact of facts) stated.set(fact.seq, fact);
  }
  return stated;
}

/** Every request of `frames` that states a recall, as `[seq, recall]`. */
export const recallsOf = (frames, records) => [...statedOf(frames, records).values()].filter(fact => fact.recall !== null).map(fact => [fact.seq, fact.recall]);

/** Every request of `frames` that states what it is, as `[seq, verdict]`. */
export const verdictsOf = (frames, records) => [...statedOf(frames, records).values()].map(fact => [fact.seq, fact.verdict]);
