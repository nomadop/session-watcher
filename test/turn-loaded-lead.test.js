// test/turn-loaded-lead.test.js — the follow-up message a handoff load supplies, shown as its next task on every read of a
// stored user text: the load page, search, locate, the drawer's browse and the lineage headline, under either harness. The
// stored text is left as it was, and a checkpoint's text or a typed command is no follow-up.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStore, closeStore } from '../lib/store.js';
import { LOADED_LEAD_MARK } from '../lib/constants.js';
import { buildLoadPage, readHistoryNotes } from '../lib/history-notes.js';
import { buildTurnBrowse, lineageHeadlines } from '../lib/turn-browse.js';
import { locateHistory } from '../lib/history-locate.js';
import { grepHistory } from '../lib/history-grep.js';
import { createDshDialogueSource } from '../lib/harness/dsh/dialogue-source.js';
import { createDshDialogueProjection } from '../lib/harness/dsh/history-turn-rules.js';
import { createClaudeCodeDialogueProjection } from '../lib/harness/claude-code/history-turn-rules.js';
import { createDshTurnRecovery } from '../lib/harness/dsh/turn-recovery.js';
import { composeWatcher } from '../dsh/src/composition.js';
import {
  assistantMessage, header, loadFollowUp, sessionLog, stepEnd, stepStart, systemMessage, turnStart, userMessage,
} from './helpers/dsh-events.js';
import { checkpointText } from '../dsh/src/handoff-text.js';
import { loadedLead } from '../lib/loaded-lead.js';

const dir = mkdtempSync(join(tmpdir(), 'sw-turn-loaded-lead-'));
const store = openStore(join(dir, 't.sqlite'));
after(() => { closeStore(store); rmSync(dir, { recursive: true, force: true }); });

const { notice } = createDshTurnRecovery();
const dialogueProjection = createDshDialogueProjection();
const OPEN_WINDOW = { after: null, through: Number.MAX_SAFE_INTEGER };
const member = (sessionId, handoffId = 1) => ({ sessionId, sourceLocator: sessionId, sourceLabel: sessionId, handoffId, window: OPEN_WINDOW });
const history = events => ({ dialogueSource: createDshDialogueSource({ readSession: async () => ({ events }) }), dialogueProjection });

const handoff = (loadToken, nextTask) => store.insertHandoff({
  sessionId: 'sess-origin', segment: 0, loadToken, createdAt: 1, pathsToKeep: '[]', summary: 's', summaryTokens: 1, nextTask,
}).handoffId;
const followUp = token => `${loadedLead(token)} The message before this one is the handoff's \`load_handoff\` call with its payload.`;

const events = sessionLog([
  systemMessage(),                                                                       // 0
  userMessage({ text: 'the follow-up' }),                                                // 1
  assistantMessage({ text: 'follow-literal answer' }),                                   // 2
]);
let n = 0;
// One stored record at the event 1 of its own session, as the write path stores a slot head.
const stored = (u, { uOriginalChars = u.length } = {}) => {
  const sessionId = `sess-${++n}`;
  store.upsertTurnNotes([{
    sourceSessionId: sessionId, anchorUuid: '1', uText: u, uOriginalChars, note: 'the note follow-literal',
    searchTerms: '', sourceTimestamp: events[1].time, slotEnd: 2,
  }]);
  return sessionId;
};

// Every read of the stored text, as the display shows it.
async function shownOn(sessionId, adapter = dialogueProjection) {
  const lineage = [member(sessionId)];
  const args = { store, lineage, dialogueSource: history(events).dialogueSource, dialogueProjection: adapter };
  const page = await buildLoadPage({ ...args, notice });
  const searched = await grepHistory({ ...args, literals: ['follow-literal'], range: null });
  const located = await locateHistory({ ...args, literals: ['follow-literal'] });
  const { sections } = buildTurnBrowse({ store, lineage, dialogueProjection: adapter });
  return {
    page: page.split('\n\n')[2],
    search: searched.split('\n').find(line => line.startsWith('S1:1 U: ')).slice('S1:1 U: '.length),
    locate: located.split('\n').find(line => line.startsWith('S1:1 U: ')).slice('S1:1 U: '.length),
    browse: sections[0].entries[0].u_text,
    headline: lineageHeadlines({ store, lineage, dialogueProjection: adapter })[0].headline,
  };
}

test('a load\'s follow-up reads as the mark and the next task of its handoff on the page, in search, in locate, in the drawer and in the headline', async () => {
  handoff('amber-falcon', 'Fix the parser');
  const sessionId = stored(followUp('amber-falcon'));

  const shown = `${LOADED_LEAD_MARK} Fix the parser`;
  assert.deepEqual(await shownOn(sessionId), {
    page: `S1:1-2\nS1:1 U: ${shown}\n| the note follow-literal`, search: shown, locate: shown, browse: shown, headline: shown,
  });
});

test('a handoff with no next task, or no handoff of that token, reads as the mark and the token', async () => {
  handoff('quiet-owl', '');
  handoff('nulled-newt', null);
  for (const token of ['quiet-owl', 'nulled-newt', 'no-such-token']) {
    const shown = `${LOADED_LEAD_MARK} ${token}`;
    const sessionId = stored(followUp(token));
    const { page, ...rest } = await shownOn(sessionId);
    assert.deepEqual(rest, { search: shown, locate: shown, browse: shown, headline: shown }, token);
    assert.equal(page.split('\n')[1].endsWith(`U: ${shown}`), true, token);
  }
});

test('a replaced text carries no truncation marker, and the stored text is as it was', async () => {
  handoff('cut-crane', 'Fix the parser');
  const text = followUp('cut-crane');
  const sessionId = stored(text, { uOriginalChars: text.length + 500 });

  const shown = await shownOn(sessionId);
  assert.equal(shown.search, `${LOADED_LEAD_MARK} Fix the parser`);
  assert.equal(shown.page.split('\n')[1].endsWith('U: [handoff loaded] Fix the parser'), true);
  const [row] = store.listTurnNotes(sessionId);
  assert.deepEqual({ uText: row.uText, uOriginalChars: row.uOriginalChars }, { uText: text, uOriginalChars: text.length + 500 });
});

test('a Claude Code history reads a follow-up as the DSH history does and a plain message as it is, and keeps both as stored', async () => {
  handoff('plain-pika', 'Fix the parser');
  const text = followUp('plain-pika');
  const sessionId = stored(text);

  const claudeCode = createClaudeCodeDialogueProjection();
  const { page, ...rest } = await shownOn(sessionId, claudeCode);
  const shown = `${LOADED_LEAD_MARK} Fix the parser`;
  assert.deepEqual(rest, { search: shown, locate: shown, browse: shown, headline: shown });
  assert.equal(page.split('\n')[1].endsWith(`U: ${shown}`), true);
  assert.equal(store.listTurnNotes(sessionId)[0].uText, text);

  const { sections } = buildTurnBrowse({ store, lineage: [member(stored('Fix the parser first'))], dialogueProjection: claudeCode });
  assert.equal(sections[0].entries[0].u_text, 'Fix the parser first');
});

test('a checkpoint\'s text and a command the user typed are no follow-up', async () => {
  handoff('typed-tern', 'Fix the parser');
  for (const text of [checkpointText('typed-tern'), checkpointText('typed-tern', { automatic: true }), '/sw-handoff typed-tern', `/sw-load ${followUp('typed-tern')}`]) {
    const { sections } = buildTurnBrowse({ store, lineage: [member(stored(text))], dialogueProjection });
    assert.equal(sections[0].entries[0].u_text, text);
  }
});

// ── What the display does not reach ────────────────────────────────────────────

const countingLookups = (t) => t.mock.method(store, 'getHandoffByToken');
const tokensLookedUp = spy => spy.mock.calls.map(call => call.arguments[0]);

test('the display looks up only the follow-ups a read shows: not an abandoned record, on the load page and in the notes alike', async (t) => {
  const log = sessionLog([
    systemMessage(),                                                                     // 0
    userMessage({ text: 'older' }),                                                      // 1
    assistantMessage({ text: 'older answer' }),                                          // 2
    userMessage({ text: 'the follow-up' }),                                              // 3
    assistantMessage({ text: 'follow-literal answer' }),                                 // 4
    userMessage({ text: 'newer' }),                                                      // 5
    assistantMessage({ text: 'newer answer' }),                                          // 6
  ]);
  const sessionId = `sess-${++n}`;
  const put = (anchorUuid, token) => store.upsertTurnNotes([{
    sourceSessionId: sessionId, anchorUuid, uText: followUp(token), uOriginalChars: followUp(token).length, note: 'a note',
    searchTerms: '', sourceTimestamp: log[1].time, slotEnd: null,
  }]);
  put('1', 'token-older');
  put('3', 'token-shown');
  put('5', 'token-newest');
  put('99', 'token-abandoned');
  const args = { store, dialogueProjection, lineage: [member(sessionId)], dialogueSource: history(log).dialogueSource };

  const spy = countingLookups(t);
  const page = await buildLoadPage({ ...args, notice });
  assert.equal(page.includes('token-shown'), true);
  assert.deepEqual(tokensLookedUp(spy).sort(), ['token-newest', 'token-older', 'token-shown']);

  spy.mock.resetCalls();
  const notes = await readHistoryNotes(args);
  assert.equal(notes.includes('token-shown'), true);
  assert.deepEqual(tokensLookedUp(spy).sort(), ['token-newest', 'token-older', 'token-shown']);
});

test('a headline-only read looks up the follow-ups of the root\'s opening and no other: not a row past its first noted one, not a later member\'s', async (t) => {
  const putRoot = (sessionId, anchorUuid, token, note) => store.upsertTurnNotes([{
    sourceSessionId: sessionId, anchorUuid, uText: followUp(token), uOriginalChars: followUp(token).length, note,
    searchTerms: '', sourceTimestamp: events[1].time, slotEnd: null,
  }]);
  const root = `sess-${++n}`;
  putRoot(root, '1', 'token-unnoted', '');
  putRoot(root, '2', 'token-noted', 'a note');
  putRoot(root, '3', 'token-past-noted', 'a later note');
  const later = stored(followUp('token-later-member'));
  const lineage = [member(root, handoff('handed-on', 'Carry on')), member(later)];
  const spy = countingLookups(t);

  const headlines = lineageHeadlines({ store, lineage, dialogueProjection });

  assert.deepEqual(headlines.map(({ headline }) => headline), [`${LOADED_LEAD_MARK} token-unnoted · ${LOADED_LEAD_MARK} token-noted`, 'Carry on']);
  assert.deepEqual(tokensLookedUp(spy), ['token-unnoted', 'token-noted']);
});

test('the skeleton prints the follow-up as it was typed, and the record a submission stores keeps it, whatever the next task says', async () => {
  const sessionId = 'sess-follow-up';
  const dshDir = join(dir, 'dsh');
  const session = header({ id: sessionId });
  const log = [];
  log.push(turnStart({ turn: 1 }), loadFollowUp({ token: 'zebra-token' }), stepStart({ turn: 1, step: 1 }),
    assistantMessage({ turn: 1, step: 1, text: 'working' }), stepEnd({ turn: 1, step: 1 }),
    turnStart({ turn: 2 }), userMessage({ text: 'prepare the handoff' }));
  handoff('zebra-token', 'quokkaword only the next task says');
  const { watcher } = composeWatcher({
    sessionId, cwd: session.cwd, store, turnNotesRoot: dshDir,
    readSession: async () => ({ session, inheritedEventCount: 0, events: sessionLog(log) }), cacheTtl: () => null,
  });

  const fetched = await watcher.getTurnSkeleton();

  const original = 'Handoff "zebra-token" is loaded. The harness placed two messages before this one.';
  assert.equal(readFileSync(fetched.skeleton_path, 'utf8').includes(`U   : ${original}`), true);
  assert.equal(readFileSync(fetched.skeleton_path, 'utf8').includes(LOADED_LEAD_MARK), false);
  writeFileSync(fetched.notes_path, [...readFileSync(fetched.notes_path, 'utf8').matchAll(/^## NOTE\[(\d+)\]$/gm)]
    .map(([, key]) => `## NOTE[${key}]\n\nnote ${key}\n`).join('\n'));
  assert.deepEqual(await watcher.submitTurnNotes({ snapshot_id: fetched.snapshot_id }), { committed: true });
  assert.deepEqual(store.listTurnNotes(sessionId).map(row => row.uText).filter(text => text.includes('is loaded')), [original]);
  assert.equal(store.listTurnNotes(sessionId).some(row => row.searchTerms.includes('quokkaword')), false);
});
