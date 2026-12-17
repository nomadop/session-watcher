// lib/inner-seal/touched.js — the held files and skills a seal's replaced events touched.
import { skillKeyOf } from '../resource-key.js';

/**
 * The entries of a held set that the resources a seal's replaced events touched name: a read or a write of a file, one that leaves its text unchanged included, and a load of a skill, a repeated load included (`resourcesOf` of the surface view says which).
 * Only an entry the held set holds is answered, whatever else `resourceKeys` names, in the order the held set has it.
 * @param {{ paths: Map<string, number[]>, skills: Map<string, string> }} held the view's `heldPaths()` and `heldSkills()`
 * @param {Set<string>} resourceKeys resource keys, a skill's with its `skill:` prefix
 * @returns {{ paths: Map<string, number[]>, skills: Map<string, string> }}
 */
export function touchedOf({ paths, skills }, resourceKeys) {
  return {
    paths: new Map([...paths].filter(([key]) => resourceKeys.has(key))),
    skills: new Map([...skills].filter(([name]) => resourceKeys.has(skillKeyOf(name)))),
  };
}

/**
 * A held set without the files `dropped` names, its skills as they are; the held set itself where `dropped` names none.
 * @param {{ paths: Map<string, number[]>, skills: Map<string, string> }} held
 * @param {Iterable<string>} dropped file keys
 * @returns {{ paths: Map<string, number[]>, skills: Map<string, string> }}
 */
export function withoutPaths(held, dropped) {
  const gone = new Set(dropped);
  if (gone.size === 0) return held;
  const { paths, skills } = held;
  return { paths: new Map([...paths].filter(([key]) => !gone.has(key))), skills };
}
