// lib/history-blocks.js — the block projection (`CONTEXT.md` History Block): the stored Turn Records of a lineage and
// the logs they anchor in, read as the blocks the history tools show.
//
// A record that holds a note is a block over the rows it covers; a user record is a row of the block whose interval
// holds it, of whichever member, else a row of the gap list of the member that admits it. The projection is the one place
// that decides which block a row is in, where a block ends, how it opens and what an unreadable Source leaves of it, so
// the tools that read the note layer share it. It also gives the row facts of a log, which `resolveHistoryRange` places a
// range by.
//
// A Source is read when a question needs it and once for every question about it: members of one session name one Source,
// are projected together, and a reader holds its reads only as long as the call that made it, so a Source that grew since
// is read afresh by the next call.

import { SLOT_CUE_CHARS } from './constants.js';
import { cueText } from './cue.js';
import { formatAddress, holderOfRow, holdersOf } from './history-range.js';
import { admitsTurn, createHistoryReader, labelHistorySources, legacySlotEnd, userDisplayOf } from './turn.js';

const ascending = (a, b) => a - b;
// The order of records no log places: by the time they were stored for, and by anchor where that is one, a number as a
// number (a DSH anchor is a decimal seq) before any other text, which stays as stored.
const NUMBER = /^\d+$/;
const byAnchor = (a, b) => (NUMBER.test(b.anchorUuid) - NUMBER.test(a.anchorUuid))
  || (NUMBER.test(a.anchorUuid) ? Number(a.anchorUuid) - Number(b.anchorUuid) : (a.anchorUuid < b.anchorUuid ? -1 : a.anchorUuid > b.anchorUuid ? 1 : 0));
const byTime = (a, b) => a.sourceTimestamp - b.sourceTimestamp || byAnchor(a, b);

/**
 * The block, among `blocks` ascending by `key`, whose interval holds the row, the one with the greatest key where several
 * do, or null. The only place that judges which block covers a row.
 *
 * @param {object[]} blocks
 * @param {number} row
 * @returns {object|null}
 */
export const coveringBlock = (blocks, row) => blocks.findLast(({ key, end }) => key <= row && row <= end) ?? null;

// What a member answers: its blocks and its gap rows each in their own order, the one sequence of both, and the rows of
// the user records it admits, whichever block holds them.
const viewOf = (entries, userRows = []) => ({
  blocks: entries.flatMap(entry => (entry.block ? [entry.block] : [])),
  gaps: entries.flatMap(entry => (entry.gap ? [entry.gap] : [])),
  entries,
  userRows,
});

// One stored user text as a row at `row`: the words as the dialogue shows them, and where the store cut them and the
// display left them as they were, the length they had before. A text the display replaced is whole as shown.
function userRowOf(record, row, showUser) {
  const text = showUser(record.uText);
  if (text !== record.uText || record.uOriginalChars <= record.uText.length) return { row, text };
  return { row, text, cutFrom: record.uOriginalChars };
}

// A Source read, with what the projection asks of it more than once: the History Turn heads, which of them are user
// intents, the first entity on each row and the member that holds each row fact.
function describeSource(read, members) {
  const entityAt = new Map();
  for (const entity of read.entities) if (!entityAt.has(entity.sourceOrdinal)) entityAt.set(entity.sourceOrdinal, entity);
  return {
    read,
    turnOrdinals: read.turns.map(turn => turn.sourceOrdinal).sort(ascending),
    heads: read.turns.filter(turn => turn.classification === 'HEAD')
      .map(turn => ({ row: turn.sourceOrdinal, text: turn.cleanedU })).sort((a, b) => a.row - b.row),
    entityAt,
    holders: holdersOf(members, read.rowFacts),
  };
}

/**
 * Reads the stored records of a lineage as blocks.
 *
 * A block is `{ index, label, key, end, note, rows, records, opening?, unavailable }`: `index` and `label` name its member
 * (`labelHistorySources`), the one that admits its record (`admitsTurn` on the stored timestamp), whichever member holds its
 * rows by their time: the block is listed, addressed and met by a range through that member alone. `key` is its first row
 * and `end` its last, the stored `slotEnd` or, for a record stored before slots, the end `legacySlotEnd` derives over the
 * whole Source, never written back. `note` is the record's note. `rows`
 * are the user rows of the block ascending by row, `{ row, text, cutFrom? }`: the head record's own words at `key` where
 * it has any, then every user record stored inside the interval, whichever member of the Source admits that record;
 * `text` is as the dialogue shows it, `cutFrom` the length a text the store cut had before and no display replaced.
 * `records` are the stored records that make the block, as the store holds them: its own record first, then each user
 * record that `rows` takes from the interval, whichever member admits it. A reader that asks what a block holds of a
 * record's fields (`history_locate` matches words in the note, the stored words and the indexed words) reads them here,
 * so which record belongs to which block is decided in this module alone.
 * `opening` is how a block begins whose head record holds no user words, whatever user records lie inside it, and is
 * absent otherwise: `{ kind: 'delivered' }` when a message the host delivered opens it, `{ kind: 'continues', address,
 * cue }` when the model does, `address` the row of the nearest user head before it in the Source (`S{k}:{n}`, `k` the
 * member that holds that row) and `cue` that head's words shown and cut to `SLOT_CUE_CHARS`; the property is absent too
 * where no user head comes before, or the nearest one is held by no member. `unavailable` is set when the member's
 * Source gives no addresses: then `key` and `end` are null, every row has `row: null`, and `opening` is absent.
 *
 * @param {object} args
 * @param {object} args.store - Store instance (Turn Record reads only)
 * @param {Array<object>} args.lineage - Oldest → newest, as lib/lineage.js returns it
 * @param {object} args.dialogueSource - the Harness DialogueSource Adapter
 * @param {object} args.dialogueProjection - the Harness-bound Dialogue Adapter
 * @param {boolean} [args.carrierRows=false] - whether the newest member's Source is read with its carrier rows
 * @returns {{
 *   members: Array<object>,
 *   blocksOf: (index: number) => Promise<{
 *     blocks: object[],
 *     gaps: Array<{ row: number|null, text: string, cutFrom?: number }>,
 *     entries: Array<{ block: object }|{ gap: { row: number|null, text: string, cutFrom?: number } }>,
 *     userRows: number[],
 *   }>,
 *   adjacent: (block: object, step: 1|-1) => Promise<object|null>,
 *   blockCovering: (index: number, row: number) => Promise<object|null>,
 *   unreadMembers: () => number[],
 *   logFacts: (index: number) => Promise<Array<{ row: number, time: number|null }>>,
 *   entitiesOf: (index: number) => Promise<object[]>,
 *   carrierRows: () => Promise<Array<{ time: number, seq: number, text: string, user: boolean }>>,
 * }}
 *   `members` is `labelHistorySources(lineage)`. `blocksOf(index)` is the member's blocks ascending by `key` (by the time
 *   they were stored for, then by anchor, when unavailable), its gap list, the user rows no block's interval holds, and `entries`, both in the one sequence the
 *   member shows them in, by row (by that time and anchor when unavailable, where a gap row has no row to place it by), each entry
 *   `{ block }` or `{ gap }`; the three hold the same objects, and all four are the same on every call. `userRows` is the row of
 *   every user record with words the member admits, ascending, whichever member's block holds it, and none where its
 *   Source gives no addresses. `adjacent` is the block before (`-1`) or after (`1`) one, in the member's order and then
 *   across members, passing those that hold none.
 *   `blockCovering` is the block whose `[key, end]` holds the row among the blocks of every member that names the Source
 *   of member `index`, the one with the greatest `key` where several do, or null: `index` only names the Source, and the
 *   block can be another member's (`block.index`).
 *   `unreadMembers` is the index of every member a question was put about (`blocksOf`, `adjacent`, `blockCovering`,
 *   `logFacts`, `entitiesOf`) whose Source a read of this reader found unreadable so far, ascending: members that name one
 *   Source share its read, and one nobody asked about is not listed; a Source that reads and gives no addresses is not
 *   unreadable.
 *   `logFacts` is the row facts of the member's Source for `resolveHistoryRange`: one `{ row, time }` per row that holds
 *   a row entity, ascending, a row with no time of its own taking the time of the one before; it rejects with
 *   `code: 'source_unreadable'` (carrying the member's `label`) when the Source cannot be read.
 *   `entitiesOf` is the row entities of the member's Source (`enumerateDialogueEntities`, ascending by row), from the read the
 *   other answers about the Source share; it rejects as `logFacts` does.
 *   `carrierRows` is the carrier rows of the newest member's Source (`readHistorySource`), read in the same read as its
 *   blocks where the reader was made with `carrierRows`, and none otherwise; no other Source is asked for them.
 */
export function createBlockReader({ store, lineage, dialogueSource, dialogueProjection, carrierRows = false }) {
  const members = labelHistorySources(lineage);
  const newestLocator = members.at(-1)?.sourceLocator;
  const readPlain = createHistoryReader({ dialogueSource, dialogueProjection });
  const readWithRows = createHistoryReader({ dialogueSource, dialogueProjection }, { carrierRows: true });
  // The Sources a read of this reader found unreadable: where a Source is read is where that is known, whatever asked for it.
  const unreadable = new Set();
  // The members a question was put about: of the members that name an unreadable Source, only these are reported unread.
  const asked = new Set();
  async function readSource(locator) {
    const read = await (carrierRows && locator === newestLocator ? readWithRows : readPlain)(locator);
    if (!read.readable) unreadable.add(locator);
    return read;
  }
  const showUser = userDisplayOf(store, dialogueProjection);

  // The Source a member names, read and described. A reader reads each locator once, so members of one session share it.
  async function sourceOf(entry) {
    const read = await readSource(entry.sourceLocator);
    return describeSource(read, members.filter(member => member.sourceLocator === entry.sourceLocator));
  }

  // How a block whose head record holds no user words begins: a delivered message, or the model's own call after the
  // nearest user head. The head is looked for in this Source only, across its members and Context Epochs; its row is
  // addressed by the member that holds it. A head no member holds leaves the block with no opening, as a block with no
  // head before it has none; no older head is looked for in its place.
  function openingOf(source, key) {
    if (source.entityAt.get(key)?.role === 'harness') return { kind: 'delivered' };
    const head = source.heads.findLast(({ row }) => row < key);
    const holder = head && holderOfRow(source.holders, source.read.rowFacts, head.row);
    if (!holder) return undefined;
    return { kind: 'continues', address: formatAddress(holder.label, head.row), cue: cueText(showUser(head.text), SLOT_CUE_CHARS) };
  }

  // The members of one Source with an address: the records whose anchor the Source's active path holds, a note-bearing
  // one a block of its member and a user one a row of the block that covers its row, of any member, or else a gap row of
  // each member that admits it. An anchor off the active path is dropped. `stored` is every record of the Source, which
  // bounds the end of a record stored before slots whichever member admits the record that ends it.
  function addressed(group, stored, admitted, source) {
    const { ordinals, lastRow } = source.read;
    const placed = stored.flatMap(record => (ordinals.has(record.anchorUuid) ? [ordinals.get(record.anchorUuid)] : [])).sort(ascending);
    const held = admitted.map(records => records.filter(record => ordinals.has(record.anchorUuid))
      .map(record => ({ record, at: ordinals.get(record.anchorUuid) })).sort((a, b) => a.at - b.at));
    const blockMaps = group.map((entry, i) => new Map(held[i].filter(({ record }) => record.note).map(({ record, at }) => {
      const opening = record.uText === '' ? openingOf(source, at) : undefined;
      return [record, {
        index: entry.index,
        label: entry.label,
        key: at,
        end: record.slotEnd ?? legacySlotEnd(at, placed, source.turnOrdinals, lastRow),
        note: record.note,
        rows: record.uText === '' ? [] : [userRowOf(record, at, showUser)],
        records: [record],
        ...(opening ? { opening } : {}),
        unavailable: false,
      }];
    })));
    const blocks = blockMaps.flatMap(map => [...map.values()]).sort((a, b) => a.key - b.key);
    const users = new Map(held.flat().filter(({ record }) => !record.note && record.uText !== '').map(({ record, at }) => [record, at]));
    const gapOf = new Map();
    for (const [record, at] of [...users].sort((a, b) => a[1] - b[1])) {
      const row = userRowOf(record, at, showUser);
      const block = coveringBlock(blocks, at);
      if (block) {
        block.rows.push(row);
        block.records.push(record);
      } else {
        gapOf.set(record, row);
      }
    }
    const views = held.map((each, i) => viewOf(each.flatMap(({ record }) => {
      if (record.note) return [{ block: blockMaps[i].get(record) }];
      return gapOf.has(record) ? [{ gap: gapOf.get(record) }] : [];
    }), each.filter(({ record }) => record.uText !== '').map(({ at }) => at)));
    return { byIndex: new Map(group.map((entry, i) => [entry.index, views[i]])), blocks };
  }

  // Without addresses nothing places a user record in a block, so each is a row of its own, and the time a record was stored
  // for, then its anchor, is the only order the records of a member have.
  function unaddressed(entry, admitted) {
    return viewOf([...admitted].sort(byTime).flatMap((record) => {
      if (record.note) {
        return [{
          block: {
            index: entry.index,
            label: entry.label,
            key: null,
            end: null,
            note: record.note,
            rows: record.uText === '' ? [] : [userRowOf(record, null, showUser)],
            records: [record],
            unavailable: true,
          },
        }];
      }
      return record.uText === '' ? [] : [{ gap: userRowOf(record, null, showUser) }];
    }));
  }

  // The members that name one Source, projected together: a user record is placed by the blocks of them all. A Source
  // that no member admits a record of is not read. Addresses need a Source that reads and holds identities.
  // `blocks` are the Source's blocks of every member, ascending by `key`.
  async function projectGroup(group) {
    const stored = new Map(group.map(({ sessionId }) => [sessionId, store.listTurnNotes(sessionId)]));
    const admitted = group.map(entry => stored.get(entry.sessionId).filter(record => admitsTurn(entry, record.sourceTimestamp)));
    const source = admitted.some(records => records.length > 0) ? await sourceOf(group[0]) : null;
    if (source === null) return { byIndex: new Map(group.map(entry => [entry.index, viewOf([])])), blocks: [] };
    if (source.read.readable && source.read.ordinals.size > 0) return addressed(group, [...stored.values()].flat(), admitted, source);
    return { byIndex: new Map(group.map((entry, i) => [entry.index, unaddressed(entry, admitted[i])])), blocks: [] };
  }

  const groups = new Map();
  const groupOf = (index) => {
    asked.add(index);
    const { sourceLocator } = members[index];
    if (!groups.has(sourceLocator)) groups.set(sourceLocator, projectGroup(members.filter(member => member.sourceLocator === sourceLocator)));
    return groups.get(sourceLocator);
  };
  const blocksOf = async index => (await groupOf(index)).byIndex.get(index);

  // The read of a member's Source, rejecting where it cannot be read.
  async function readableSource(index) {
    asked.add(index);
    const read = await readSource(members[index].sourceLocator);
    if (!read.readable) throw Object.assign(new Error('source_unreadable'), { code: 'source_unreadable', label: members[index].label });
    return read;
  }

  return {
    members,
    blocksOf,
    async adjacent(block, step) {
      const { blocks } = await blocksOf(block.index);
      const at = blocks.indexOf(block) + step;
      if (at >= 0 && at < blocks.length) return blocks[at];
      for (let index = block.index + step; index >= 0 && index < members.length; index += step) {
        const { blocks: others } = await blocksOf(index);
        if (others.length > 0) return step > 0 ? others[0] : others.at(-1);
      }
      return null;
    },
    async blockCovering(index, row) {
      return coveringBlock((await groupOf(index)).blocks, row);
    },
    async logFacts(index) {
      return (await readableSource(index)).rowFacts;
    },
    async entitiesOf(index) {
      return (await readableSource(index)).entities;
    },
    unreadMembers() {
      return [...asked].filter(index => unreadable.has(members[index].sourceLocator)).sort(ascending);
    },
    async carrierRows() {
      return carrierRows ? (await readSource(newestLocator)).carrierRows : [];
    },
  };
}
