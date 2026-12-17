// lib/inner-seal/carrier.js — the inner-seal carrier: the message an inner seal appends in place of the source it seals.
//
// Its `source` is the one recoverable representation of what the carrier says: the C slots, each holding beside its note
// the questions its step asked the user and the user's answers as `questions`, `{ question, user, seqs }` in the order they were
// asked, each text whole as the model wrote the question and the user gave the answer and `seqs` those of the event that holds the answer; B, the evidence it carries
// (`lib/carried-evidence.js`); and the session state block (`lib/inner-seal/state-block.js`) as its `state` field.
// A slot may also keep `sourceTokens`, a fact for the monitor's usage page alone; no rendering or summary request reads it.
// The tool names and the sentences that depend on the harness are the harness's wording table, handed to `renderCarrier`.
// A slot may also keep `labels`, one for each of its seqs, naming what its event is, so that the line of a slot says which of its events is which; a slot of an older source has none and is read as it was written.
// The carrier is one reminder holding everything but the user's own words: those, and the answers to the questions its slots hold, follow the reminder's closing tag as lines of their own, each pointed to from its place inside by an anchor.
import { renderCarried } from '../carried-evidence.js';
import { REMINDER_OPEN, frameReminder } from '../system-reminder.js';
import { renderState } from './state-block.js';

/** The carrier's source kind, the plugin's own: no host writes it, and a harness adapter reads it as the replacement of the events its `sourceEventSeqs` cite. */
export const INNER_SEAL_KIND = 'session-watcher-inner-seal';

/**
 * The events a carrier cites as its `sourceEventSeqs`, in order: the seal's call record, its prune, then `replaced`, the
 * events the carrier replaces, as given.
 * @param {{ callSeq: number, pruneSeq: number, replaced: number[] }} seqs
 * @returns {number[]}
 */
export const sourceEventSeqsOf = ({ callSeq, pruneSeq, replaced }) => [callSeq, pruneSeq, ...replaced];

/** The seq of the call record among a carrier's `sourceEventSeqs` (`sourceEventSeqsOf`). */
export const callSeqOf = seqs => seqs[0];

/**
 * A carrier's `source` from the values a seal took: each slot of `slots` with its seqs and the summary of `summaries` at
 * its position, its `questions` and `attachments` at that position where it has any, then `changes`, the B a
 * `carriedOf` answer gives, and `state` where it is not null. A slot's `labels`, where it has them, and each question's `seqs`, the seqs of the event that holds the user's answer, which every question has, are kept as they are given. `verbatimSeqs` records the first seq of each slot that holds a user's own text whole and the seqs of the results of injected questions: the monitor's slot warning reads all of them as text already in context, while `userSlotSeqsOf` picks out the slots whose first seq is among them, which `renderCarrier` renders after the reminder as the user's own and the monitor's refusal of a read takes for held in context.
 * `sourceTokens` is each slot's estimate of the tokens of its original text the summary call saw, kept on the slot as it was computed for the monitor's usage page, never rendered or summarized; a zero is an estimate, and a slot whose entry is no finite number holds no field.
 * @param {{ slots: { seqs: number[], labels?: string[] }[], summaries: string[], questions: { question: string, user: string, seqs: number[] }[][], attachments: object[][], sourceTokens?: (number|undefined)[], verbatimSeqs?: number[], changes: object, state: (object|null) }} parts
 */
export function assembleCarrierSource({ slots, summaries, questions, attachments, sourceTokens = [], verbatimSeqs = [], changes, state }) {
  const injected = [...new Set([...verbatimSeqs, ...questions.flat().flatMap(({ seqs }) => seqs)])];
  return {
    kind: INNER_SEAL_KIND, v: 1,
    slots: slots.map(({ seqs, labels }, index) => ({
      seqs, ...(labels === undefined ? {} : { labels }), text: summaries[index],
      ...(questions[index].length > 0 ? { questions: questions[index].map(({ question, user, seqs: answered }) => ({ question, user, seqs: answered })) } : {}),
      ...(attachments[index].length > 0 ? { attachments: attachments[index] } : {}),
      ...(Number.isFinite(sourceTokens[index]) ? { sourceTokens: sourceTokens[index] } : {}),
    })),
    ...(injected.length > 0 ? { verbatimSeqs: injected } : {}),
    ...changes,
    ...(state === null ? {} : { state }),
  };
}

/**
 * The first seq of each slot of `source` that holds a user's own text whole, in slot order: the slots whose first seq `source.verbatimSeqs` names. A seq `verbatimSeqs` names that heads no slot, as the result of a question does not, names none; a source with no `verbatimSeqs` has none.
 * The one definition of a user's slot, which `renderCarrier` and the monitor's refusal of a read share.
 * @param {{ slots: { seqs: number[] }[], verbatimSeqs?: number[] }} source
 * @returns {number[]}
 */
export function userSlotSeqsOf({ slots, verbatimSeqs }) {
  const named = new Set(verbatimSeqs);
  return slots.map(({ seqs }) => seqs[0]).filter(first => named.has(first));
}

// ── The body ─────────────────────────────────────────────────────────────────

/**
 * What the first text block of every carrier `renderCarrier` renders opens with: the reminder's opening, then the wording's address sentence. It is what a carrier is told by.
 * @param {{ addresses: string }} wording the harness's wording table
 * @returns {string}
 */
export const carrierPrefixOf = wording => `${REMINDER_OPEN}${wording.addresses}`;

// A slot's line opens with its seqs, each followed by its label where the slot has labels.
const slotLine = (seqs, labels) => `seq ${labels === undefined ? seqs.join(', ') : seqs.map((seq, at) => `${seq} ${labels[at]}`).join(', ')}: `;
const USER_MARK = 'user: ';
const LABELS = Object.freeze({ user: 'user', assistant: 'assistant', harness: 'harness' });
const BELOW = '[below]';

/**
 * The carrier's provisional model-visible wording that no harness's tool names. Each entry carries a required meaning and may be reworded
 * without changing it: an image saved as a file is not in the current context and the named
 * tool can read the file below; a line marked question holds a question the step asked the user as the model wrote it (`questionMark`). The user's whole answer to it, the selected labels and the custom text, is the line after the reminder that the anchor under the question points to, and neither is part of the summary.
 * `labels` are the names a seq takes that are no tool's: `user` for an event of the user's own words, `assistant` for the model's message, `harness` for any other message a harness wrote; a tool result takes its tool's name. `slotLine` writes each seq of a slot beside its label.
 * `userAnchor` stands inside the reminder where the user's message or an answer would be and says that the text is below; that text follows the reminder as the line `slotLine` opens for the same seqs and labels. `closing` is the last line inside a reminder that has such lines after it: it says that each of them came after the message whose mark stands above, and that no seq labelled `user` is worth reading back.
 * A slot with no labels is an older carrier's: its user's own words carry `userLine`'s mark in the note, an anchor stands in the place of the slot (`userAnchor` without labels) or of an answer (`answerAnchor`), and an answer follows as `userLine` under the seqs of its slot, which its question mark (`legacyQuestionMark`) says; `userTextOf` reads the note.
 */
export const CARRIER_WORDING = {
  slotLine,
  labels: LABELS,
  imageSaved: (name, tool) => `The image ${name} is not in the current context; ${tool} can read the file below when it is needed.`,
  questionMark: 'A line marked question: holds the question as it was asked.',
  legacyQuestionMark: 'A line marked question: holds the question as it was asked; the user\'s whole answer is given below under the same seq.',
  questionLine: question => `question: ${question}`,
  userLine: user => `${USER_MARK}${user}`,
  userAnchor: (seqs, labels) => (labels === undefined ? `${slotLine(seqs)}[user message, below]` : `${slotLine(seqs, labels)}${BELOW}`),
  answerAnchor: 'user: [answer, below]',
  closing: `The user's messages below are written in full where their \`${LABELS.user}: ${BELOW}\` marks stand above: each line after a mark came after its message. Do not read back a seq marked ${LABELS.user}.`,
};

/** The user's text of a note `CARRIER_WORDING.userLine` wrote into a slot with no labels, null for any other note. */
export const userTextOf = note => (note.startsWith(USER_MARK) ? note.slice(USER_MARK.length) : null);

/**
 * The carrier's content blocks, rendered from its `source` alone: C, the address sentence and one line per slot, each
 * slot's questions to the user with an anchor for each answer as lines after its line, its attachments as file blocks after them, an image saved as a file behind its sentence naming `wording.imageReadTool`; then B, when
 * `renderCarried` has text, as one text block; then the state block of `wording.stateItems`, when the source has a `state` field.
 * Joined with nothing between them, the blocks keep every line and each later section apart. These blocks are one reminder (`frameReminder`), so the closing tag in any of their text is escaped.
 * A slot whose first seq `source.verbatimSeqs` names holds a user's own text: the seal recorded that from the slot's own message, so a model's note that opens as a user line is not taken for one. Such a slot is an anchor in its place, and its note and each answer follow the closing tag in one more text block, unframed and in carrier order, a line for each, with a break of its own at its start.
 * That block is not escaped: no frame is left for a closing tag in it to end, and the user's words stay as the user wrote them. A source with no such line renders no more blocks. Nothing is read from disk.
 * A slot with `labels` writes each seq beside its label, and the user's words are the slot's note and each answer's text as they are: the line that holds them opens with their seq and the label `user`, an answer's with the seqs its question records, and an anchor under the same seqs stands in their place inside. A source with such a line ends its reminder, after B and the state block, with the closing sentence. A slot with none is an older carrier's, rendered as it was.
 * @param {object} source
 * @param {{ addresses: string, imageReadTool: string, stateItems: object[] }} wording the harness's wording table, whose `addresses` sentence opens the carrier
 * @returns {({ type: 'text', text: string } | { type: 'file', attachment: object })[]}
 */
export function renderCarrier(source, wording) {
  const W = CARRIER_WORDING;
  const blocks = [];
  const labelled = source.slots.some(({ labels }) => labels !== undefined);
  let lines = [source.slots.some(({ questions }) => questions !== undefined) ? `${wording.addresses} ${labelled ? W.questionMark : W.legacyQuestionMark}` : wording.addresses];
  const flush = () => {
    if (lines.length > 0) blocks.push({ type: 'text', text: lines.join('\n') });
    lines = [];
  };
  const user = new Set(userSlotSeqsOf(source));
  const outside = [];
  for (const { seqs, labels, text, questions = [], attachments = [] } of source.slots) {
    if (user.has(seqs[0])) {
      lines.push(W.userAnchor(seqs, labels));
      outside.push(`${W.slotLine(seqs, labels)}${text}`);
    } else lines.push(`${W.slotLine(seqs, labels)}${text}`);
    for (const { question, user, seqs: answered } of questions) {
      lines.push(W.questionLine(question));
      if (labels === undefined) {
        lines.push(W.answerAnchor);
        outside.push(`${W.slotLine(seqs)}${W.userLine(user)}`);
      } else {
        const own = answered.map(() => W.labels.user);
        lines.push(W.userAnchor(answered, own));
        outside.push(`${W.slotLine(answered, own)}${user}`);
      }
    }
    for (const { file, image } of attachments) {
      if (image !== undefined) lines.push(W.imageSaved(image.name ?? image.attachmentId, wording.imageReadTool));
      flush();
      blocks.push({ type: 'file', attachment: file });
    }
  }
  flush();
  const carried = renderCarried(source);
  const carriedBlock = carried === null ? null : { type: 'text', text: carried };
  const stateBlock = Object.hasOwn(source, 'state') ? { type: 'text', text: renderState(source.state, wording.stateItems) } : null;
  const closingBlock = outside.length > 0 && labelled ? { type: 'text', text: W.closing } : null;
  for (const block of [carriedBlock, stateBlock, closingBlock]) if (block !== null) blocks.push(block);
  // A route that sends a user message as one string joins its blocks with nothing between them, a file block by then its
  // handle text, so each text block carries its own break from the block before it and to a file block after it, and B,
  // the state block and the closing sentence, the sections behind C, each open after a blank line.
  const framed = frameReminder(blocks.map((block, index) => {
    if (block.type !== 'text') return block;
    const before = index === 0 ? '' : block === carriedBlock || block === stateBlock || block === closingBlock ? '\n\n' : '\n';
    const after = blocks[index + 1]?.type === 'file' ? '\n' : '';
    return { type: 'text', text: `${before}${block.text}${after}` };
  }));
  return outside.length === 0 ? framed : [...framed, { type: 'text', text: `\n${outside.join('\n')}` }];
}
