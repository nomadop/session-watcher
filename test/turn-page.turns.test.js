// test/turn-page.turns.test.js — the structure of a page: `selectTurnPage` chooses the page's entries, `buildTurnPage` builds the page of those and the cursor
// they give, and `newestMemberTurns` reads the newest lineage member's turns off the entries, without the page's text.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStore, closeStore } from '../lib/store.js';
import { buildTurnPage, newestMemberTurns, selectTurnPage } from '../lib/turn-page.js';
import { createDshDialogueSource } from '../lib/harness/dsh/dialogue-source.js';
import { createDshDialogueProjection } from '../lib/harness/dsh/history-turn-rules.js';
import {
  assistantMessage, innerSealCarrier, sessionLog, userMessage,
} from './helpers/dsh-events.js';

const dir = mkdtempSync(join(tmpdir(), 'sw-turn-page-turns-'));
const store = openStore(join(dir, 't.sqlite'));
after(() => { closeStore(store); rmSync(dir, { recursive: true, force: true }); });

const entry = (index, label, record) => ({ index, label, sessionId: `sess-${index}`, sourceLabel: `/logs/${index}.jsonl`, record, anchorUuid: String(record.t) });

test('the newest lineage member\'s turns are its entries as structure: the address, the user text and the note with newlines unified, no note as null, an unaddressed record without an address, and the rows', () => {
  const rows = [{ text: 'seq 8: edited\r\nthe file', user: false }, { text: 'write the handoff', user: true }];
  const turns = newestMemberTurns([
    entry(0, 'S1', { t: 4, u: 'older ask', note: 'older note' }),
    entry(1, 'S2', { t: 3, u: 'first\r\nsecond\n\nfourth', note: 'a\rb' }),
    entry(1, 'S2', { t: 9, u: 'only the user' }),
    entry(1, 'S2', { t: 12, u: 'asked', note: '', rows }),
    entry(1, 'S2', { t: null, u: 'unaddressed', note: 'its note' }),
  ]);

  assert.deepEqual(turns, [
    { address: 'S2:3', user: 'first\nsecond\n\nfourth', note: 'a\nb', rows: [] },
    { address: 'S2:9', user: 'only the user', note: null, rows: [] },
    { address: 'S2:12', user: 'asked', note: '', rows: [{ text: 'seq 8: edited\nthe file', user: false }, { text: 'write the handoff', user: true }] },
    { address: null, user: 'unaddressed', note: 'its note', rows: [] },
  ]);
});

test('two lineage members of one session are two members: the turns are the newer one\'s alone', () => {
  const turns = newestMemberTurns([
    entry(0, 'S1', { t: 2, u: 'earlier' }),
    { ...entry(1, 'S2', { t: 5, u: 'later' }), sessionId: 'sess-0', sourceLabel: '/logs/0.jsonl' },
  ]);

  assert.deepEqual(turns.map(({ address }) => address), ['S2:5']);
});

test('a page with no entry has no turns', () => {
  assert.deepEqual(newestMemberTurns([]), []);
});

test('the entries `selectTurnPage` chose are the structure of the page `buildTurnPage` builds: the cursor is the same and the newest member\'s turns are read off them', async () => {
  const events = sessionLog([
    userMessage({ text: 'first ask' }), assistantMessage({ text: 'reply' }), userMessage({ text: 'second ask' }), assistantMessage({ text: 'again' }),
    innerSealCarrier({ sourceEventSeqs: [0, 1, 2, 3], slots: [{ seqs: [0], text: 'user: first ask' }, { seqs: [1], text: 'replied' }, { seqs: [2], text: 'user: second ask' }, { seqs: [3], text: 'answered' }], changes: { verbatimSeqs: [0, 2] } }),
  ]);
  for (const [seq, u, note] of [[0, 'first ask', 'note 1'], [2, 'second ask', 'note 2']]) {
    store.upsertTurnNotes([{ sourceSessionId: 'sess-sel', anchorUuid: String(seq), uText: u, uOriginalChars: u.length, note, searchTerms: '', sourceTimestamp: events[seq].time }]);
  }
  const args = {
    store, notice: 'the notice', carrierRegion: true, dialogueProjection: createDshDialogueProjection(),
    dialogueSource: createDshDialogueSource({ readSession: async () => ({ events }) }),
    lineage: [{ sessionId: 'sess-sel', sourceLocator: 'sess-sel', sourceLabel: 'sess-sel', handoffId: 1, window: { after: null, through: Number.MAX_SAFE_INTEGER } }],
  };

  const { entries, nextBefore } = await selectTurnPage(args);
  const built = await buildTurnPage(args);

  assert.equal(built.nextBefore, nextBefore);
  assert.deepEqual(newestMemberTurns(entries), [
    { address: 'S1:0', user: 'first ask', note: 'note 1', rows: [{ text: 'seq 1: replied', user: false }] },
    { address: 'S1:2', user: 'second ask', note: null, rows: [{ text: 'seq 3: answered', user: false }] },
  ]);
});
