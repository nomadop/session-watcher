// test/turn-page.carriers.test.js — the carrier region of the page a handoff load injects, for a DSH lineage: the newest member's
// inner-seal carrier rows, and the rows of its pause's summary after the last carrier, take the place of its turn notes from the oldest row the carrier budget admits, over the real DSH
// Dialogue seam and a real store. Only the page a handoff load injects has the carrier region (`carrierRegion`): the tool and the routes page without it.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStore, closeStore } from '../lib/store.js';
import { buildTurnPage } from '../lib/turn-page.js';
import { createTurnReadService } from '../lib/turn-read-service.js';
import { loadedHandoffPayload } from '../lib/wire.js';
import { createDshDialogueSource } from '../lib/harness/dsh/dialogue-source.js';
import { createDshDialogueProjection } from '../lib/harness/dsh/history-turn-rules.js';
import { createDshTurnRecovery } from '../lib/harness/dsh/turn-recovery.js';
import {
  assistantMessage, ignorableEvent, innerEnd, innerSealCarrier, sessionLog, systemMessage, toolResult, userMessage,
} from './helpers/dsh-events.js';

const dir = mkdtempSync(join(tmpdir(), 'sw-turn-page-carriers-'));
const store = openStore(join(dir, 't.sqlite'));
after(() => { closeStore(store); rmSync(dir, { recursive: true, force: true }); });

const { notice } = createDshTurnRecovery();
const dialogueProjection = createDshDialogueProjection();
const OPEN_WINDOW = { after: null, through: Number.MAX_SAFE_INTEGER };
const member = (sessionId, handoffId = 1, window = OPEN_WINDOW) => ({ sessionId, sourceLocator: sessionId, sourceLabel: sessionId, handoffId, window });
// A DialogueSource over the logs `logs` holds by session id, and what each read of it asked of the carrier rows.
function sourceOf(logs) {
  const asked = [];
  const source = createDshDialogueSource({ readSession: async sessionId => ({ events: logs[sessionId] }) });
  return { asked, dialogueSource: { read: (locator, options) => { asked.push(options?.carrierRows === true); return source.read(locator, options); } } };
}
// The page of `lineage` over the logs `logs` holds by session id, the newest member the last, with the carrier region the load asks for unless `carrierRegion` is false.
const lineagePage = (logs, lineage, { before, carrierRegion = true } = {}) => buildTurnPage({
  store, before, lineage, carrierRegion, dialogueSource: sourceOf(logs).dialogueSource, dialogueProjection, notice,
});
const pageOf = (events, { sessionId, before, window, carrierRegion } = {}) => lineagePage({ [sessionId]: events }, [member(sessionId, 1, window)], { before, carrierRegion });

const big = tag => `${tag} ${'.'.repeat(2400)}`;
const R6 = big('r6');
const R8 = big('r8');
const R10 = big('r10');

// One session of three closed turns A (T 1), B (T 5) and C (T 9), a user message T 13 that opens no stored turn, one
// carrier over all of it and an unsealed turn D (T 16) behind the carrier. Every seq is the event's place in the list.
function fixture({ carrier = true } = {}) {
  const events = [
    systemMessage(),                                                       // 0
    userMessage({ text: 'Add retries to the client' }),                    // 1  A
    assistantMessage({ text: 'reading', toolCalls: [{ id: 'c1', name: 'read' }] }), // 2
    toolResult({ callId: 'c1', text: 'client.js' }),                       // 3
    assistantMessage({ text: 'retries added' }),                           // 4
    userMessage({ text: 'Make the timeout configurable' }),                // 5  B
    assistantMessage({ text: 'editing', toolCalls: [{ id: 'c2', name: 'edit' }] }), // 6
    toolResult({ callId: 'c2', text: 'edited' }),                          // 7
    assistantMessage({ text: 'timeout option added' }),                    // 8
    userMessage({ text: 'Ship it' }),                                      // 9  C
    assistantMessage({ text: 'testing', toolCalls: [{ id: 'c3', name: 'bash' }] }), // 10
    toolResult({ callId: 'c3', text: 'all pass' }),                        // 11
    assistantMessage({ text: 'shipped' }),                                 // 12
    userMessage({ text: 'write the handoff' }),                            // 13 not a stored turn
    assistantMessage({ text: 'writing' }),                                 // 14
    carrier ? innerSealCarrier({
      sourceEventSeqs: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14],
      slots: [
        { seqs: [1], text: 'user: Add retries to the client' },
        { seqs: [2, 3], text: 'read client.js' },
        { seqs: [4], text: 'retries added' },
        { seqs: [5], text: 'user: Make the timeout configurable' },
        { seqs: [6, 7], text: R6 },
        { seqs: [8], text: R8 },
        { seqs: [9], text: 'user: Ship it' },
        { seqs: [10, 11], text: R10 },
        { seqs: [12], text: 'shipped\nall green' },
        { seqs: [13], text: 'user: write the handoff' },
        { seqs: [14], text: 'writing' },
      ],
      changes: { verbatimSeqs: [1, 5, 9, 13] },
    }) : ignorableEvent(),                                                 // 15
    userMessage({ text: 'Check the tail' }),                               // 16 D, unsealed
    assistantMessage({ text: 'checked' }),                                 // 17
  ];
  return sessionLog(events);
}

const note = (events, sessionId, seq, uText, text, extra = {}) => store.upsertTurnNotes([{
  sourceSessionId: sessionId, anchorUuid: String(seq), uText, uOriginalChars: uText.length, note: text,
  searchTerms: '', sourceTimestamp: events[seq].time, ...extra,
}]);

function seed(sessionId, events, { turnA = 'note A' } = {}) {
  note(events, sessionId, 1, 'Add retries to the client', turnA);
  note(events, sessionId, 5, 'Make the timeout configurable', 'note B');
  note(events, sessionId, 9, 'Ship it', 'note C');
  note(events, sessionId, 16, 'Check the tail', 'note D');
}

// The page without its notice, as the blocks the notice, the member header and each record make.
const blocksOf = ({ turnPage }) => turnPage.split('\n\n').slice(1);

test('the newest page opens its carrier region at the oldest row the carrier budget admits: older turns stay turn records, that turn keeps its note and the rows from the row on, later turns show their user line and rows', async () => {
  const events = fixture();
  seed('sess-carriers', events);

  const page = await pageOf(events, { sessionId: 'sess-carriers' });

  assert.deepEqual(blocksOf(page), [
    'S1  sess-carriers',
    ['S1:1 | U: Add retries to the client', '     | A: note A'].join('\n'),
    ['S1:5 | U: Make the timeout configurable', '     | A: note B', `     | A: seq 8: ${R8}`].join('\n'),
    [
      'S1:9 | U: Ship it', `     | A: seq 10, 11: ${R10}`, '     | A: seq 12: shipped', '     | A: all green', '     | U: write the handoff',
      '     | A: seq 14: writing',
    ].join('\n'),
    ['S1:16 | U: Check the tail', '      | A: note D'].join('\n'),
  ]);
  assert.equal(page.nextBefore, null);
});

test('a session whose log holds no carrier gets the page of turn records', async () => {
  const events = fixture({ carrier: false });
  seed('sess-plain', events);

  assert.deepEqual(blocksOf(await pageOf(events, { sessionId: 'sess-plain' })), [
    'S1  sess-plain',
    ['S1:1 | U: Add retries to the client', '     | A: note A'].join('\n'),
    ['S1:5 | U: Make the timeout configurable', '     | A: note B'].join('\n'),
    ['S1:9 | U: Ship it', '     | A: note C'].join('\n'),
    ['S1:16 | U: Check the tail', '      | A: note D'].join('\n'),
  ]);
});

test('the newest page shows the rows of a pause\'s summary as the carrier region when the log holds no carrier', async () => {
  const events = sessionLog([
    systemMessage(),
    userMessage({ text: 'Add retries to the client' }),                        // 1
    assistantMessage({ text: 'retries added' }),                               // 2
    userMessage({ text: 'Ship it' }),                                          // 3
    assistantMessage({ text: 'shipped' }),                                     // 4
    innerEnd({
      attempt: 0, outcome: 'summarized', reason: '', verbatimSeqs: [1, 3],
      slots: [{ seqs: [1], text: 'user: Add retries to the client' }, { seqs: [2], text: 'client retries' }, { seqs: [3], text: 'user: Ship it' }, { seqs: [4], text: 'tests pass' }],
    }),
  ]);
  note(events, 'sess-summary', 1, 'Add retries to the client', 'note A');
  note(events, 'sess-summary', 3, 'Ship it', 'note B');

  const page = await pageOf(events, { sessionId: 'sess-summary' });

  assert.deepEqual(blocksOf(page), [
    'S1  sess-summary',
    ['S1:1 | U: Add retries to the client', '     | A: note A', '     | A: seq 2: client retries'].join('\n'),
    ['S1:3 | U: Ship it', '     | A: seq 4: tests pass'].join('\n'),
  ]);
});

test('a page that starts at a boundary has no carrier region, the switch notwithstanding', async () => {
  const events = fixture();
  seed('sess-before', events);
  const plain = fixture({ carrier: false });

  for (const before of ['S1:16', 'S1']) {
    const page = await pageOf(events, { sessionId: 'sess-before', before });

    assert.deepEqual(blocksOf(page), blocksOf(await pageOf(plain, { sessionId: 'sess-before', before })), before);
  }
});

test('a page built without the switch is the page of turn records, whatever the log holds, and no read asks for carrier rows', async () => {
  const events = fixture();
  seed('sess-off', events);
  const plain = fixture({ carrier: false });
  const { asked, dialogueSource } = sourceOf({ 'sess-off': events });

  const page = await buildTurnPage({ store, lineage: [member('sess-off')], dialogueSource, dialogueProjection, notice });

  assert.deepEqual(blocksOf(page), blocksOf(await pageOf(plain, { sessionId: 'sess-off', carrierRegion: false })));
  assert.deepEqual(asked, [false]);
});

test('a read of the Source asks for carrier rows only for a page that has a carrier region to build', async () => {
  const events = fixture();
  seed('sess-asks', events);
  const run = async options => {
    const { asked, dialogueSource } = sourceOf({ 'sess-asks': events });
    await buildTurnPage({ store, lineage: [member('sess-asks')], dialogueSource, dialogueProjection, notice, ...options });
    return asked;
  };

  assert.deepEqual(await run({ carrierRegion: true }), [true]);
  assert.deepEqual(await run({ carrierRegion: false }), [false]);
  assert.deepEqual(await run({ carrierRegion: true, before: 'S1' }), [false]);
});

test('a carrier sealed after the member\'s handoff is not read', async () => {
  const events = fixture();
  seed('sess-late', events);

  const page = await pageOf(events, { sessionId: 'sess-late', window: { after: null, through: events[14].time } });

  assert.deepEqual(blocksOf(page), [
    'S1  sess-late',
    ['S1:1 | U: Add retries to the client', '     | A: note A'].join('\n'),
    ['S1:5 | U: Make the timeout configurable', '     | A: note B'].join('\n'),
    ['S1:9 | U: Ship it', '     | A: note C'].join('\n'),
  ]);
});

test('the turn records of the page are filled from the turn the carrier region opens in, under the page budget the carrier rows do not use', async () => {
  const events = fixture();
  seed('sess-budget', events, { turnA: 'a'.repeat(15000) });

  const page = await pageOf(events, { sessionId: 'sess-budget' });

  assert.equal(blocksOf(page)[1].startsWith('S1:5 | U: Make the timeout configurable'), true);
  assert.equal(page.nextBefore, 'S1:5');
});

test('only the newest member of the lineage has a carrier region', async () => {
  const older = fixture();
  const newer = fixture();
  seed('sess-older', older);
  seed('sess-newer', newer);

  const blocks = blocksOf(await lineagePage({ 'sess-older': older, 'sess-newer': newer }, [member('sess-older', 1), member('sess-newer', 2)]));

  const ordinary = blocksOf(await pageOf(fixture({ carrier: false }), { sessionId: 'sess-older' }));
  assert.deepEqual(blocks.slice(0, ordinary.length), ordinary);
  assert.equal(blocks[ordinary.length], 'S2  sess-newer');
  assert.deepEqual(blocks[ordinary.length + 2].split('\n').slice(0, 2), ['S2:5 | U: Make the timeout configurable', '     | A: note B']);
  assert.equal(blocks[ordinary.length + 2].split('\n')[2], `     | A: seq 8: ${R8}`);
});

test('a Source that two members of the lineage name is read once, with the carrier rows of the newest member', async () => {
  const events = fixture();
  seed('sess-shared', events);
  const { asked, dialogueSource } = sourceOf({ 'sess-shared': events });
  const split = events[4].time;

  const page = await buildTurnPage({
    store, carrierRegion: true, dialogueSource, dialogueProjection, notice,
    lineage: [member('sess-shared', 1, { after: null, through: split }), member('sess-shared', 2, { after: split, through: Number.MAX_SAFE_INTEGER })],
  });

  assert.deepEqual(blocksOf(page), [
    'S1  sess-shared',
    ['S1:1 | U: Add retries to the client', '     | A: note A'].join('\n'),
    'S2  sess-shared',
    ['S2:5 | U: Make the timeout configurable', '     | A: note B', `     | A: seq 8: ${R8}`].join('\n'),
    [
      'S2:9 | U: Ship it', `     | A: seq 10, 11: ${R10}`, '     | A: seq 12: shipped', '     | A: all green', '     | U: write the handoff',
      '     | A: seq 14: writing',
    ].join('\n'),
    ['S2:16 | U: Check the tail', '      | A: note D'].join('\n'),
  ]);
  assert.deepEqual(asked, [true]);
});

// The real store with its delivery lookups stubbed to one handoff per session of `sessionIds`, oldest first, each the parent of the next; the newest heads the lineage.
const deliveredStore = (...sessionIds) => {
  const handoffs = sessionIds.map((sessionId, i) => ({
    handoffId: i + 1, projectId: 'p', sessionId, transcriptPath: sessionId, createdAt: Number.MAX_SAFE_INTEGER - (sessionIds.length - 1 - i),
  }));
  return Object.assign(Object.create(store), {
    findLatestDeliveryInSession: () => ({ handoffId: handoffs.length }),
    getHandoff: handoffId => handoffs[handoffId - 1],
    findParentDelivery: (_projectId, sessionId) => handoffs[handoffs.findIndex(handoff => handoff.sessionId === sessionId) - 1] ?? null,
  });
};

test('the page of a handoff load has the carrier region and the pages of the turn_page tool have none, with a before or without', async () => {
  const events = fixture();
  seed('sess-faces', events);
  const plain = fixture({ carrier: false });
  const { asked, dialogueSource } = sourceOf({ 'sess-faces': events });
  const history = { dialogueSource, dialogueProjection, notice };
  const delivered = deliveredStore('sess-faces');

  const loaded = await loadedHandoffPayload({ found: true, handoff_id: 1 }, { store: delivered, turnPageBuilder: buildTurnPage, ...history });

  assert.deepEqual(blocksOf({ turnPage: loaded.turn_page }), blocksOf(await pageOf(events, { sessionId: 'sess-faces' })));
  assert.notDeepEqual(blocksOf({ turnPage: loaded.turn_page }), blocksOf(await pageOf(plain, { sessionId: 'sess-faces', carrierRegion: false })));
  assert.deepEqual(asked, [true]);

  asked.length = 0;
  const reads = createTurnReadService({ store: () => delivered, sessionId: () => 'dst', ...history, recovery: { notice, searchHit: '', locateHit: '' } });
  for (const before of [undefined, 'S1', 'S1:16']) {
    const { turn_page: turnPage } = await reads.turnPage({ before });

    assert.deepEqual(blocksOf({ turnPage }), blocksOf(await pageOf(plain, { sessionId: 'sess-faces', before, carrierRegion: false })), `before ${before}`);
  }
  await reads.turnSearch({ q: 'retries' });
  await reads.turnLocate({ q: 'retries' });
  assert.equal(asked.length > 0 && asked.every(ask => ask === false), true, 'no read of the tool asks for carrier rows');
});

test('the page of a handoff load fills older members whose carriers the rows cannot be made of, and shows the newest member\'s carrier rows', async () => {
  const events = fixture();
  seed('sess-newest', events);
  const ancestor = sessionLog([
    systemMessage(), userMessage({ text: 'Add retries to the client' }), assistantMessage({ text: 'retries added' }),
    innerSealCarrier({ sourceEventSeqs: [1, 2], slots: [null] }),
  ]);
  note(ancestor, 'sess-ancestor', 1, 'Add retries to the client', 'ancestor note');
  const { asked, dialogueSource } = sourceOf({ 'sess-ancestor': ancestor, 'sess-newest': events });

  const loaded = await loadedHandoffPayload({ found: true, handoff_id: 2 }, {
    store: deliveredStore('sess-ancestor', 'sess-newest'), turnPageBuilder: buildTurnPage, dialogueSource, dialogueProjection, notice,
  });

  assert.equal(loaded.turn_page_error, undefined);
  assert.deepEqual(blocksOf({ turnPage: loaded.turn_page }), [
    'S1  sess-ancestor',
    ['S1:1 | U: Add retries to the client', '     | A: ancestor note'].join('\n'),
    'S2  sess-newest',
    ['S2:1 | U: Add retries to the client', '     | A: note A'].join('\n'),
    ['S2:5 | U: Make the timeout configurable', '     | A: note B', `     | A: seq 8: ${R8}`].join('\n'),
    [
      'S2:9 | U: Ship it', `     | A: seq 10, 11: ${R10}`, '     | A: seq 12: shipped', '     | A: all green', '     | U: write the handoff',
      '     | A: seq 14: writing',
    ].join('\n'),
    ['S2:16 | U: Check the tail', '      | A: note D'].join('\n'),
  ]);
  assert.deepEqual(asked, [true, false]);
});

test('a carrier the rows cannot be made of fails the load\'s page alone: the tool\'s pages, the search and the locate read the log as before', async () => {
  const events = sessionLog([
    systemMessage(), userMessage({ text: 'Add retries to the client' }), assistantMessage({ text: 'retries added' }),
    innerSealCarrier({ sourceEventSeqs: [1, 2], slots: [null] }),
  ]);
  note(events, 'sess-bad', 1, 'Add retries to the client', 'note A');
  const history = { dialogueSource: sourceOf({ 'sess-bad': events }).dialogueSource, dialogueProjection, notice };
  const delivered = deliveredStore('sess-bad');

  const loaded = await loadedHandoffPayload({ found: true, handoff_id: 1 }, { store: delivered, turnPageBuilder: buildTurnPage, ...history });

  assert.equal(loaded.turn_page_error, 'turn_page_unavailable');
  assert.equal('turn_page' in loaded, false);
  const reads = createTurnReadService({ store: () => delivered, sessionId: () => 'dst', ...history, recovery: { notice, searchHit: '', locateHit: '' } });
  assert.deepEqual(blocksOf({ turnPage: (await reads.turnPage()).turn_page }), ['S1  sess-bad', ['S1:1 | U: Add retries to the client', '     | A: note A'].join('\n')]);
  assert.equal((await reads.turnSearch({ q: 'retries' })).found, true);
  assert.equal('error' in await reads.turnLocate({ q: 'retries' }), false);
});
