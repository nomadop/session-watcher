// lib/carrier-state-table.js — what the latest carrier that named a resource's line or a skill left it as: pruned, or carried; and, of what is pruned, the seal that pruned it and how many of its rows were read back.
// A carrier is the fact `{ seq, written: [{ path, lines }], skills, pruned: { files: [{ path, lines }], skills } }` (`seq` the seq of the carrier event, the seal's name; `lines` the text of the lines): `written` and `skills` what it writes, `pruned` what its seal left out. This module is the one definition of the state a carrier leaves; the recall judge (`lib/recall-judge.js`) reads and writes its table through it, and a reader that attributes a read of a pruned line to a seal reads the same table.
// The state of a line is kept by its fingerprint (`fingerprintOf(normalizeLine(text))`: the text with trailing space cut, whatever its line number), per resource key; the state of a skill by its name. A state is `pruned` where the latest carrier that named the line or skill left it out, `carried` where it wrote it, and there is none where no carrier named it. A later carrier overwrites an earlier one; within one carrier the pruned lines and skills are noted first and the written ones after, so that what one carrier both writes and prunes it carries.
// What the judge does not read belongs to the lines and skills in the `pruned` state alone. A pruned skill keeps the seal that pruned it; a pruned fingerprint keeps that seal, the rows of the fingerprint the seal pruned (`rows`, one per pruned line of that text) and how many of them a read counted as read back (`counted`). A carrier that prunes a fingerprint or skill again moves the seal to itself, with the rows it pruned and none counted; one that writes it carries it, and the seal and both counts go. A read is matched to the lines by fingerprint alone: the table holds no line number and no text, and a reader gives the fingerprints of the lines it returned (`fingerprintsOf` of their text, or those an Attribution Record holds), `null` for a line with none.
// The table is plain data, `{ files: { [resource key]: { states: { [fingerprint]: 'pruned'|'carried' }, seals: { [fingerprint]: { seal, rows, counted } }, pruned }, skills: { [name]: 'pruned'|'carried' }, skillSeals: { [name]: seal } }`, with `seals` held for the fingerprints that are `pruned` and `skillSeals` for the skills that are, and `pruned` the count of the resource's fingerprints that are `pruned` now, so that it survives a JSON round trip. A key is read only where the table owns it: a skill named `constructor` is no skill of every table.
// Every function is pure: `noteCarrier` answers a new table, `noteRead` a new one where it counted a row and the table it was given where it counted none, and neither changes the table or the fact it was given; `readOf` changes nothing. A carrier writes many lines of one resource, so the entry of a resource is copied once for the carrier and changed in that copy, not once per line; what the carrier does not name is shared with the table it came from.
import { fingerprintOf, normalizeLine } from './line-align.js';

/**
 * The fingerprints of the lines of a text, one for each line: the keys a carrier's lines are noted by and the reads of the table are given.
 * @param {string[]} lines
 * @returns {number[]}
 */
export const fingerprintsOf = lines => lines.map(text => fingerprintOf(normalizeLine(text)));

const own = (object, key) => (Object.hasOwn(object, key) ? object[key] : undefined);

// `object` with each `[key, value]` of `updates` set, and the key left out where the value is undefined. `fromEntries` defines each key as an own property, whatever it is called.
function merged(object, updates) {
  if (updates.length === 0) return object;
  const entries = new Map(Object.entries(object));
  for (const [key, value] of updates) {
    if (value === undefined) entries.delete(key);
    else entries.set(key, value);
  }
  return Object.fromEntries(entries);
}

/** The table no carrier has named anything in. */
export const emptyTable = () => ({ files: {}, skills: {}, skillSeals: {} });

/**
 * The table after a carrier, the lines and skills it names taking the state it gives them; a pruned one takes `seq` as its seal, with the rows of it the carrier pruned and none of them counted, and a written one has no seal.
 * @param {{ files: object, skills: object, skillSeals: object }} table
 * @param {{ seq: number, written: { path: string, lines: string[] }[], skills: string[], pruned: { files: { path: string, lines: string[] }[], skills: string[] } }} carrier
 * @returns {{ files: object, skills: object, skillSeals: object }}
 */
export function noteCarrier(table, { seq, written, skills, pruned }) {
  // The fingerprints of each resource the carrier prunes, with the rows it pruned of each: resource key → fingerprint → rows. A resource of a carrier's entry with no line is not named.
  const cuts = new Map();
  for (const { path, lines } of pruned.files) {
    const rows = cuts.get(path) ?? new Map();
    for (const fingerprint of fingerprintsOf(lines)) rows.set(fingerprint, (rows.get(fingerprint) ?? 0) + 1);
    if (rows.size > 0) cuts.set(path, rows);
  }
  // The resources the carrier names: resource key → a copy of its entry, made at its first line.
  const copies = new Map();
  const copyOf = (path) => {
    if (!copies.has(path)) {
      const entry = own(table.files, path);
      copies.set(path, { states: { ...entry?.states }, seals: { ...entry?.seals }, pruned: entry?.pruned ?? 0 });
    }
    return copies.get(path);
  };

  for (const [path, rows] of cuts) {
    const copy = copyOf(path);
    for (const [fingerprint, count] of rows) {
      if (own(copy.states, fingerprint) !== 'pruned') copy.pruned += 1;
      copy.states[fingerprint] = 'pruned';
      copy.seals[fingerprint] = { seal: seq, rows: count, counted: 0 };
    }
  }
  for (const { path, lines } of written) {
    const fingerprints = fingerprintsOf(lines);
    if (fingerprints.length === 0) continue;
    const copy = copyOf(path);
    for (const fingerprint of fingerprints) {
      if (own(copy.states, fingerprint) === 'pruned') {
        copy.pruned -= 1;
        delete copy.seals[fingerprint];
      }
      copy.states[fingerprint] = 'carried';
    }
  }

  const skillStates = [...pruned.skills.map(name => [name, 'pruned']), ...skills.map(name => [name, 'carried'])];
  const skillSeals = [...pruned.skills.map(name => [name, seq]), ...skills.map(name => [name, undefined])];
  return {
    files: merged(table.files, [...copies]),
    skills: merged(table.skills, skillStates),
    skillSeals: merged(table.skillSeals, skillSeals),
  };
}

// The state of a returned line in the entry: none for a line with no fingerprint (`null`) and for one the entry does not name.
const stateIn = (entry, fingerprint) => (fingerprint === null ? undefined : own(entry?.states ?? {}, fingerprint));

// How many of the fingerprints a read returned are pruned in the entry and how many have no state; the rest are carried.
function shareFrom(entry, fingerprints) {
  let pruned = 0;
  let none = 0;
  for (const fingerprint of fingerprints) {
    const state = stateIn(entry, fingerprint);
    if (state === undefined) none += 1;
    else if (state === 'pruned') pruned += 1;
  }
  return { returned: fingerprints.length, pruned, none };
}

// The fingerprints a read returned that are pruned in the entry, each with its seal and the rows of it the read returned, in the order they first appear.
function hitsFrom(entry, fingerprints) {
  const returned = new Map();
  for (const fingerprint of fingerprints) {
    if (stateIn(entry, fingerprint) === 'pruned') returned.set(fingerprint, (returned.get(fingerprint) ?? 0) + 1);
  }
  return [...returned].map(([fingerprint, rows]) => ({ seal: own(entry.seals, fingerprint).seal, fingerprint, rows }));
}

/**
 * What the table says of the lines a read of a resource returned, given by their fingerprints (`null` for a line that has none): how many lines, and how many of them are pruned and how many have no state, which a line with no fingerprint has; the rest are carried.
 * @param {object} table
 * @param {string} path the resource key
 * @param {(number|null)[]} fingerprints
 * @returns {{ returned: number, pruned: number, none: number }}
 */
export const shareOf = (table, path, fingerprints) => shareFrom(own(table.files, path), fingerprints);

/**
 * What the table says of a read of a resource, and changes nothing: `share` as `shareOf`, and `hits`, the returned lines that are pruned now, one `{ seal, fingerprint, rows }` for each fingerprint in the order its first line was returned, `seal` the seal that last pruned it and `rows` the lines the read returned of it, whether they were counted as read back before or not.
 * @param {object} table
 * @param {string} path the resource key
 * @param {(number|null)[]} fingerprints
 * @returns {{ share: { returned: number, pruned: number, none: number }, hits: { seal: number, fingerprint: number, rows: number }[] }}
 */
export function readOf(table, path, fingerprints) {
  const entry = own(table.files, path);
  return { share: shareFrom(entry, fingerprints), hits: hitsFrom(entry, fingerprints) };
}

/**
 * `readOf` that counts the read: of each pruned fingerprint the read returned, the smaller of the rows it returned and the rows the seal pruned is the rows read back, and the table answered holds it as that fingerprint's counted rows where it is more than was counted. Across reads the count is the largest run any one of them returned, not their sum. `fresh` is the rows the read newly counted, one `{ seal, rows }` for each seal that has any, empty where it counted none; where it counted none the table answered is the table given.
 * @param {object} table
 * @param {string} path the resource key
 * @param {(number|null)[]} fingerprints
 * @returns {{ table: object, share: { returned: number, pruned: number, none: number }, hits: { seal: number, fingerprint: number, rows: number }[], fresh: { seal: number, rows: number }[] }}
 */
export function noteRead(table, path, fingerprints) {
  const { share, hits } = readOf(table, path, fingerprints);
  const entry = own(table.files, path);
  const fresh = new Map();
  let seals;
  for (const { seal, fingerprint, rows } of hits) {
    const held = own(entry.seals, fingerprint);
    const counted = Math.min(rows, held.rows);
    if (counted <= held.counted) continue;
    seals ??= { ...entry.seals };
    seals[fingerprint] = { ...held, counted };
    fresh.set(seal, (fresh.get(seal) ?? 0) + counted - held.counted);
  }
  return {
    table: seals === undefined ? table : { ...table, files: merged(table.files, [[path, { ...entry, seals }]]) },
    share,
    hits,
    fresh: [...fresh].map(([seal, rows]) => ({ seal, rows })),
  };
}

/** The count of the resource's fingerprints that are pruned now. */
export const prunedCountOf = (table, path) => own(table.files, path)?.pruned ?? 0;

/**
 * The state of one line of a resource by its fingerprint: `'pruned'`, `'carried'`, or `undefined` where no carrier named it under that resource.
 * @param {object} table
 * @param {string} path the resource key
 * @param {number} fingerprint
 * @returns {'pruned'|'carried'|undefined}
 */
export const lineStateOf = (table, path, fingerprint) => stateIn(own(table.files, path), fingerprint);

/**
 * The state of a skill: `'pruned'`, `'carried'`, or `undefined` where no carrier named it.
 * @returns {'pruned'|'carried'|undefined}
 */
export const skillStateOf = (table, name) => own(table.skills, name);

/**
 * The seal that last pruned a skill, null where the skill is not pruned now: no carrier named it, or a later one wrote it.
 * @returns {number|null}
 */
export const skillSealOf = (table, name) => own(table.skillSeals, name) ?? null;

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const isCount = value => Number.isSafeInteger(value) && value >= 0;
const isState = value => value === 'pruned' || value === 'carried';

// The seal of a pruned fingerprint: a seal, the rows the seal pruned of it (one at least) and how many of them were counted.
const isSealRecord = value => isRecord(value) && isCount(value.seal) && isCount(value.rows) && value.rows >= 1 && isCount(value.counted) && value.counted <= value.rows;

// A resource's entry: a state for each fingerprint, a seal for each pruned one and for no other, and the count of the pruned.
function isFileEntry(entry) {
  if (!isRecord(entry) || !isRecord(entry.states) || !isRecord(entry.seals) || !isCount(entry.pruned)) return false;
  let pruned = 0;
  for (const [fingerprint, state] of Object.entries(entry.states)) {
    if (!isState(state)) return false;
    const seal = own(entry.seals, fingerprint);
    if (state === 'carried') {
      if (seal !== undefined) return false;
    } else if (isSealRecord(seal)) {
      pruned += 1;
    } else {
      return false;
    }
  }
  return pruned === entry.pruned && Object.keys(entry.seals).length === pruned;
}

/**
 * Whether `value` is a table in the shape this module keeps, as it reads after a JSON round trip: the members, a state of each line and skill that is `pruned` or `carried`, a seal and counts that are integers and held for the pruned alone, and a pruned count the states bear out. A reader that takes a table from outside checks it here.
 * @param {unknown} value
 * @returns {boolean}
 */
export function isTable(value) {
  if (!isRecord(value) || !isRecord(value.files) || !isRecord(value.skills) || !isRecord(value.skillSeals)) return false;
  if (!Object.values(value.files).every(isFileEntry)) return false;
  let pruned = 0;
  for (const [name, state] of Object.entries(value.skills)) {
    if (!isState(state)) return false;
    const seal = own(value.skillSeals, name);
    if (state === 'carried') {
      if (seal !== undefined) return false;
    } else if (isCount(seal)) {
      pruned += 1;
    } else {
      return false;
    }
  }
  return Object.keys(value.skillSeals).length === pruned;
}
