// lib/harness/dsh/history-turn-rules.js — the DSH History Turn rules and the Dialogue Adapter that binds
// them.
//
// Each rule answers with a classification and a text; the shared Turn Head constructor copies every source
// fact from the line the rule won on, so no coordinate is chosen here.

import { ABSORB, PASS, groupSlots, groupTurns, storedUText } from '../../turn.js';
import { LOADED_LEAD_MARK, SLOT_CUE_CHARS } from '../../constants.js';
import { cueText } from '../../cue.js';
import { projectDialogue } from '../../dialogue-fold.js';
import { askAnswersOf } from './ask-result.js';

// ─── The human rule ──────────────────────────────────────────────────────────

/**
 * The DSH rule for a visible human line: `HEAD` with its trimmed text, `ABSORB` when that is empty, `PASS` on
 * every other line. The reducer gives a turn boundary and a human text to a `kind: 'user'` message alone
 * (test/dsh.transcript-observation.test.js `of any other kind yields one harness text and no turn-boundary`), so the rule reads
 * no `source.kind`; DSH echoes no session-ending command, so it answers no `ACK`.
 *
 * @returns {function} a HistoryTurnHeadRule
 */
export function createDshHumanHeadRule() {
  return (line) => {
    if (line.kind !== 'visible' || line.message.role !== 'human') return PASS;
    const text = line.message.text.trim();
    return text === '' ? ABSORB : { kind: 'HEAD', text };
  };
}

// ─── The Ask rule ────────────────────────────────────────────────────────────

/** The tool whose answered calls head a History Turn. */
export const ASK_TOOL_NAME = 'ask_user_question';

// The label of the question an answer's `id` names in the call's input: its `header`, else its `question`, as one cue so
// no one label takes the stored words alone (the rule drops every label when the labels together would); null where the input names no such question or it has
// neither as a non-blank string.
function labelOf(input, id) {
  const asked = typeof id === 'string' && Array.isArray(input?.questions) ? input.questions.find(item => item?.id === id) : undefined;
  const label = [asked?.header, asked?.question].find(text => typeof text === 'string' && text.trim() !== '');
  return label === undefined ? null : cueText(label, SLOT_CUE_CHARS);
}

// An answer's words as one line: each selected entry and the custom text trimmed and its interior line breaks folded to
// a space, those left blank dropped, the rest joined by ` · `. Judged here, before any label is written: no words is `''`.
function wordsOf({ selected, custom }) {
  return [...selected, ...(custom ? [custom] : [])]
    .map(piece => piece.trim().replace(/\s*[\r\n]\s*/g, ' '))
    .filter(piece => piece !== '')
    .join(' · ');
}

/**
 * The DSH rule for an answered question. An `ask_user_question` tool line `HEAD`s with its answers, one line each
 * in answer order, as `askAnswersOf` reads the result: `<label> → <words>`, the words the answer's `selected` entries
 * and its non-empty `custom` joined by ` · ` each folded onto one line (`wordsOf`). The label is that of the question
 * the call's input gives for the answer's `id` (`labelOf`); an answer whose question the input does not give is its
 * words alone, and an answer with no words writes no line, so no line is a label alone. When the labelled head would
 * be cut where it is stored (`storedUText`), the head is the answers alone, so no answer is lost to a label. An error
 * result, a result that reads as no answer (a malformed answer voids the whole result) and an answer set with no
 * words `ABSORB`: the question ratified nothing, so it is `CONTEXT.md` Absorbed Harness Evidence. Every other line
 * `PASS`es.
 *
 * It runs after pairing, so the line it judges carries the answering result; the Turn Head takes its
 * coordinates from that result's own event, the row that carries the user's words, and the line keeps those
 * of the `assistant/message` that asked.
 *
 * @returns {function} a HistoryTurnHeadRule
 */
export function createDshAskHeadRule() {
  return (line) => {
    if (line.kind !== 'tool' || line.tool.name !== ASK_TOOL_NAME) return PASS;
    if (line.tool.isError === true) return ABSORB;
    const answers = askAnswersOf(line.tool.result)
      .map(answer => ({ id: answer.id, words: wordsOf(answer) }))
      .filter(({ words }) => words !== '');
    if (answers.length === 0) return ABSORB;
    const plain = answers.map(({ words }) => words).join('\n');
    const labelled = answers.map(({ id, words }) => {
      const label = labelOf(line.tool.input, id);
      return label === null ? words : `${label} → ${words}`;
    }).join('\n');
    const cut = storedUText(labelled).uText.length < labelled.length;
    return { kind: 'HEAD', text: cut ? plain : labelled };
  };
}

// ─── The bound Dialogue Adapter ──────────────────────────────────────────────

/**
 * The one DSH Dialogue Adapter, its rule order fixed here: the human rule, then the Ask rule.
 *
 * It attaches no resource key: every pair leaves `project` with empty `resourceKeys`, which Turn History fills at
 * capture through the injected `resourceKeysOf`.
 *
 * Its `displayUser(text, store)` is how a read shows a stored user text: the follow-up message a handoff load
 * supplies reads as `LOADED_LEAD_MARK` and the next task of the handoff its token names, or the token where that
 * handoff is unknown or has no next task; every other text, a checkpoint's and a typed command's included, is its own.
 * The host hands in `loadedTokenOf`, the one reader of that message's lead (`dsh/src/handoff-text.js`), which `lib/`
 * does not import.
 *
 * @param {{ loadedTokenOf: (text: string) => (string|null) }} deps
 * @returns {{ project: function, groupTurns: function, groupSlots: function, displayUser: function }}
 */
export function createDshDialogueProjection({ loadedTokenOf }) {
  const rules = [
    createDshHumanHeadRule(),
    createDshAskHeadRule(),
  ];
  return {
    project(observations) {
      return projectDialogue(observations);
    },
    groupTurns(lines) {
      return groupTurns(lines, rules);
    },
    groupSlots(lines, input) {
      return groupSlots(lines, rules, input);
    },
    displayUser(text, store) {
      const token = loadedTokenOf(text);
      if (token === null) return text;
      return `${LOADED_LEAD_MARK} ${store.getHandoffByToken(token)?.nextTask || token}`;
    },
  };
}
