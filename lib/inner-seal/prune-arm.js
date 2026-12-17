// lib/inner-seal/prune-arm.js — the prune arm of a seal: a developer experiment on how the inner seal prunes the file evidence its carrier would newly write.
//
// To turn the experiment on, start the host with `SW_INNER_PRUNE_ARM` set to one of three values: `split` gives each Context Epoch one of the two arms, half each, by a hash of its key; `score` forces the seal's own score (the arm of a seal with the variable unset) and `mechanical` forces the score-free rule (`lib/inner-seal/mechanical-prune.js`). Unset, or any other value, is no experiment: the seal prunes by its own score and records no rule name. The host reads the variable once where the inner child mounts and hands the value to the seal; this module reads no environment.
//
// The arm is a pure function of the setting and the key `${sessionId}\u0000${epochStart ?? ''}`, the session id and the seq of the Epoch's start boundary: it is computed afresh at each seal and held in no state, so a restart under another value can change the arm of an Epoch already open. `split` is the first byte of the key's SHA-256 digest, below 128 `score`, else `mechanical`, with no salt, so the arm of an Epoch is recomputable offline from its session id and boundary seq.
import { createHash } from 'node:crypto';

/** The environment variable that switches the experiment. */
export const PRUNE_ARM_ENV = 'SW_INNER_PRUNE_ARM';
/** The values of the variable, exact and case-sensitive. */
export const PRUNE_ARM_SETTINGS = ['split', 'score', 'mechanical'];

/**
 * The arm a seal prunes by: `'score'` or `'mechanical'`, which is also the rule name its attempt records; null where `setting` is none of `PRUNE_ARM_SETTINGS`, which is no experiment.
 * @param {(string|undefined)} setting
 * @param {{ sessionId: string, epochStart: () => (number|null) }} epoch the session and a function answering the seq of the open Context Epoch's start boundary, null where it has none; it is called only for `split`, the one setting that hashes the key
 * @returns {('score'|'mechanical'|null)}
 */
export function pruneArmOf(setting, { sessionId, epochStart }) {
  if (!PRUNE_ARM_SETTINGS.includes(setting)) return null;
  if (setting !== 'split') return setting;
  const [first] = createHash('sha256').update(`${sessionId}\u0000${epochStart() ?? ''}`).digest();
  return first < 128 ? 'score' : 'mechanical';
}
