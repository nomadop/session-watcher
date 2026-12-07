// lib/turn-browse.js — the human browse snapshot over the stored Turn Records of one Applicable
// Lineage. It shares the lineage walk with the agent page and nothing below it: no Source is read, so
// there is no active-path ordinal to address a row by and no abandoned-identity judgement to make. A
// person gets every row that was stored in the member's window; an agent's page gets every such row still
// on the active path, addressed by its ordinal. The two answer different questions, so that divergence is
// the design rather than a gap.
import { admitsTurn, labelHistorySources, userDisplayOf } from './turn.js';

// Separates the turns a root section's wayfinder is built from. The parts are whole sentences a
// person wrote, so a comma would read as their own punctuation instead of as the seam between them.
const ROOT_HEADLINE_JOIN = ' · ';

// The rows of the lineage root's own opening: the leading run of turns nothing was noted against, plus the first
// noted one, which is where an opening stops being an opening. A row whose note is empty counts as
// unnoted here, the same test the drawer applies to decide whether a row has assistant text at all. A
// record that holds no user text (the head of a note slot that opens on none) adds nothing to the run.
function rootOpening(rows) {
  const end = rows.findIndex(row => (row.note ?? '') !== '');
  return end < 0 ? rows : rows.slice(0, end + 1);
}

/**
 * Build the whole-lineage browse snapshot, one section per lineage member whose window holds rows.
 *
 * Ordering is established here because listTurnNotes carries no ORDER BY. `turnNoteId` is the key:
 * it is unique and the store assigns it in submission order, which is the conversation's order within a capture
 * because `buildTurnNoteRows` writes a capture's records in the order of the rows they anchor to, where
 * source_timestamp is neither unique nor an order the store guarantees.
 *
 * A section exists exactly where its member's window holds rows. A segment whose turns are not captured yet is
 * never represented by a synthesised section, because there is nothing stored to represent, and the
 * drawer's search rests on that: a section it cannot fill is a section it cannot match. The drawer
 * states that fixed horizon with static client copy; it is not browse-response state.
 *
 * `headline` is the wayfinder a collapsed section shows in place of its rows, and it is always a
 * string. A non-root section carries the assignment it was handed — the `nextTask` of the handoff its
 * PREDECESSOR produced, already secret-redacted at prepare time, so nothing is redacted again here.
 * Where that handoff is out of reach (the predecessor holds no id, its row was swept between lineage
 * assembly and this read, or the task is null) the headline degrades to empty rather than to a
 * synthesised stand-in, in one expression rather than a branch per cause. The root has no
 * predecessor, so it speaks for itself, and its run stops at the first noted turn so that a trailing
 * harness command cannot join the wayfinder (test/turn-browse.test.js `第一条有 note 之后`).
 *
 * @param {object} args
 * @param {object} args.store - Store instance (turn_note reads + handoff point lookups)
 * @param {object} args.dialogueProjection - the Harness-bound Dialogue Adapter, whose `displayUser` shows each user text, in the entries and in the root's opening
 * @param {Array<{ sessionId: string, handoffId: number|null,
 *        window: { after: number|null, through: number } }>} args.lineage
 *   Oldest → newest, as lib/lineage.js returns it
 * @returns {{ sections: Array<{ label: string, headline: string,
 *             entries: Array<{ u_text: string, note?: string }> }> }} `u_text` is empty for a record that holds no
 *          user text; the drawer draws no user row for it

 */
export function buildTurnBrowse(args) {
  return { sections: sectionsOf(args, { entries: true }) };
}

// The one reading of the lineage, `buildTurnBrowse`'s and `lineageHeadlines`' alike: the sections are judged on the stored rows, which no
// display touches, and a user text is shown only where it reaches the output — each row's text where the entries are asked for, and the
// root's opening, which the headline is made of — so a read of the headlines shows no text beyond that opening.
function sectionsOf({ store, lineage, dialogueProjection }, { entries: withEntries }) {
  const sources = labelHistorySources(lineage);
  const showUser = userDisplayOf(store, dialogueProjection);
  const shown = row => (row.uText === '' ? '' : showUser(row.uText));
  const sections = [];
  sources.forEach((entry, i) => {
    const rows = store.listTurnNotes(entry.sessionId)
      .filter(row => admitsTurn(entry, row.sourceTimestamp))
      .sort((a, b) => a.turnNoteId - b.turnNoteId);
    if (rows.length === 0) return;
    const headline = i === 0
      ? rootOpening(rows).map(shown).filter(text => text !== '').join(ROOT_HEADLINE_JOIN)
      : (store.getHandoff(sources[i - 1].handoffId)?.nextTask ?? '');
    sections.push({
      label: entry.label,
      headline,
      ...(withEntries && {
        entries: rows.map((row) => {
          const out = { u_text: shown(row) };
          if (row.note != null) out.note = row.note;
          return out;
        }),
      }),
    });
  });
  return sections;
}

/**
 * The lineage's headlines alone, without the rows under them.
 *
 * It reads the lineage as the browse snapshot does, so the drawer and a Handoff Delivery show the same wayfinder, and a
 * second spelling of the root's opening or of a predecessor's handed task is what would let those two answers diverge.
 * Section existence carries over with it, so a member whose window holds no rows contributes no entry while the labels
 * of the members after it stay put.
 *
 * @param {object} args - as buildTurnBrowse takes them
 * @returns {Array<{ label: string, headline: string }>} oldest → newest
 */
export function lineageHeadlines(args) {
  return sectionsOf(args, { entries: false });
}
