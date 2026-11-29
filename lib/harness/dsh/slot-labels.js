// lib/harness/dsh/slot-labels.js — what each seq of a seal slot is, as a carrier writes it beside the seq: the label of its event.
import { CARRIER_WORDING } from '../../inner-seal/carrier.js';
import { callIdOf } from './transcript-observation.js';

const { labels } = CARRIER_WORDING;

const messageOf = event => event.data?.message ?? event.data;

// The names of the tool calls of the log's assistant messages, by call id as `callIdOf` qualifies it: DSH keeps a provider call id unique within one step only.
function callNamesOf(bySeq) {
  const names = new Map();
  for (const event of bySeq.values()) {
    if (event.type !== 'assistant/message') continue;
    const content = messageOf(event)?.content;
    for (const block of Array.isArray(content) ? content : []) if (block?.type === 'tool-call') names.set(callIdOf(event.data?.turn, event.data?.step, block.id), block.name);
  }
  return names;
}

// A user/message is the user's only where its source says so; any other message a harness wrote.
function labelOf(event, names) {
  if (event.type === 'user/message') return messageOf(event)?.source?.kind === 'user' ? labels.user : labels.harness;
  if (event.type === 'assistant/message') return labels.assistant;
  if (event.type === 'tool/result') return names.get(callIdOf(event.data?.turn, event.data?.step, messageOf(event)?.toolCallId)) ?? labels.harness;
  return labels.harness;
}

/**
 * The `slots` of a seal each with its `labels` beside its `seqs`, one label for each seq: the user's own `user/message` is `user`, an `assistant/message` `assistant`, a `tool/result` the name of the tool its call, as its turn, step and call id name it, has in any assistant message of the log (a pruner's replacement as the original it stands for), and any other event, a result with no such call included, `harness`. Each slot keeps its other fields.
 * @param {{ seqs: number[] }[]} slots
 * @param {Map<number, { seq: number, type: string, data?: object }>} bySeq the frozen raw log the slots were taken over, by seq
 * @returns {{ seqs: number[], labels: string[] }[]}
 */
export function labelSlots(slots, bySeq) {
  const names = callNamesOf(bySeq);
  return slots.map(slot => ({ ...slot, labels: slot.seqs.map(seq => labelOf(bySeq.get(seq), names)) }));
}
