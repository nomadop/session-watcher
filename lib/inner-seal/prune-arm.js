// lib/inner-seal/prune-arm.js — the prune arm of a seal: which rule prunes the file evidence its carrier would newly write, the merged rule (`lib/inner-seal/merged-prune.js`) or the score-free mechanical rule (`lib/inner-seal/mechanical-prune.js`).
//
// The seal runs under `merged` unless the host is started with `SW_INNER_PRUNE_ARM` set to one of three values: `split` gives each Context Epoch one of the two arms, half each, by a hash of its key; `merged` and `mechanical` force that arm. Unset, or any other value (the empty string and the retired `score` included), the seal runs under `merged`. The plugin face (`dsh/src/index.js`) reads the variable once at mount and hands the value to the host, which validates it and hands it to the seal; this module reads no environment.
//
// The arm is a pure function of the setting and the key `${sessionId}\u0000${epochStart ?? ''}`, the session id and the seq of the Epoch's start boundary: it is computed afresh at each seal and held in no state, so a restart under another value can change the arm of an Epoch already open. `split` is the first byte of the key's SHA-256 digest, below 128 `merged`, else `mechanical`, with no salt, so the arm of an Epoch is recomputable offline from its session id and boundary seq.
import { createHash } from 'node:crypto';

/** The environment variable that selects the arm. */
export const PRUNE_ARM_ENV = 'SW_INNER_PRUNE_ARM';
/** The values of the variable, exact and case-sensitive. */
export const PRUNE_ARM_SETTINGS = ['split', 'merged', 'mechanical'];

/**
 * The arm a seal prunes by: `'merged'` or `'mechanical'`, which is also the rule name its attempts record; `'merged'` where `setting` is none of `PRUNE_ARM_SETTINGS`.
 * @param {(string|undefined)} setting
 * @param {{ sessionId: string, epochStart: () => (number|null) }} epoch the session and a function answering the seq of the open Context Epoch's start boundary, null where it has none; it is called only for `split`, the one setting that hashes the key
 * @returns {('merged'|'mechanical')}
 */
export function pruneArmOf(setting, { sessionId, epochStart }) {
  if (!PRUNE_ARM_SETTINGS.includes(setting)) return 'merged';
  if (setting !== 'split') return setting;
  const [first] = createHash('sha256').update(`${sessionId}\u0000${epochStart() ?? ''}`).digest();
  return first < 128 ? 'merged' : 'mechanical';
}
