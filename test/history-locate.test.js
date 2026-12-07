// test/history-locate.test.js — `locateHistory`, the read of the note layer behind `history_locate` (`CONTEXT.md` History Range
// Location): which blocks the remembered words reach, how they rank, what a miss says. DSH logs come from the shared event
// builders over the real Dialogue seam, one Claude Code log from the shared transcript builders; the Store is a real one in a
// temp dir, and a Source read is counted where a case is about which Sources a call opens.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStore, closeStore } from '../lib/store.js';
import { locateHistory } from '../lib/history-locate.js';
import {
  DEFAULT_CTP, LOADED_LEAD_MARK, LOCATE_CANDIDATES, NOTE_TOKEN_LIMIT, SLOT_CUE_CHARS, U_TEXT_TOKENS,
} from '../lib/constants.js';
import { cueText } from '../lib/cue.js';
import { charsToTokens } from '../lib/token-estimate.js';
import { storedUText } from '../lib/turn.js';
import { buildTurnNoteRows, captureCurrentEpochTurns } from '../lib/turn-note.js';
import { reduceDshSnapshot } from '../lib/harness/dsh/transcript-observation.js';
import { HISTORY_TOKEN_BUDGET, estimateTextTokens } from '../lib/turn-history-budget.js';
import { createDshDialogueSource } from '../lib/harness/dsh/dialogue-source.js';
import { createDshDialogueProjection } from '../lib/harness/dsh/history-turn-rules.js';
import { createClaudeCodeDialogueSource } from '../lib/harness/claude-code/dialogue-source.js';
import { createClaudeCodeDialogueProjection } from '../lib/harness/claude-code/history-turn-rules.js';
import { assistantMessage, sessionLog, systemMessage, toolResult, userMessage } from './helpers/dsh-events.js';
import { assistantObservation, ts, userMessage as claudeUser, writeTranscript } from './helpers/transcript-fixtures.js';
import { loadedLead, loadedTokenOf } from '../dsh/src/handoff-text.js';

const dir = mkdtempSync(join(tmpdir(), 'sw-history-locate-'));
const store = openStore(join(dir, 't.sqlite'));
after(() => { closeStore(store); rmSync(dir, { recursive: true, force: true }); });

const OPEN_WINDOW = { after: null, through: Number.MAX_SAFE_INTEGER };
const member = (sessionId, { window = OPEN_WINDOW, locator = sessionId } = {}) =>
  ({ sessionId, sourceLocator: locator, sourceLabel: locator, handoffId: 1, window });

const dshProjection = createDshDialogueProjection({ loadedTokenOf });
const dshLogs = new Map();
const dshSource = createDshDialogueSource({
  readSession: async (id) => {
    if (!dshLogs.has(id)) throw new Error(`no log for ${id}`);
    return { events: dshLogs.get(id) };
  },
});
// The Sources a call opened, by locator, in order.
const countingSource = (opened) => ({ read: async (locator, options) => { opened.push(locator); return dshSource.read(locator, options); } });
const locate = (lineage, literals, range = null, extra = {}) => locateHistory({
  store, lineage, literals, range, dialogueSource: dshSource, dialogueProjection: dshProjection, ...extra,
});

const lines = text => text.split('\n');
const BLOCK_HEADER = /^S\d+:\d+-\d+$/;
const blockHeaders = text => lines(text).filter(line => BLOCK_HEADER.test(line));

// A record of the session at the event `seq`, as the write path stores one: a block's head holds its note and last event.
const record = (events, sessionId, seq, { u = '', note = null, end = null } = {}) =>
  store.upsertTurnNotes([{
    sourceSessionId: sessionId, anchorUuid: String(seq), uText: u, uOriginalChars: u.length, note,
    searchTerms: '', sourceTimestamp: events[seq].time, slotEnd: end,
  }]);

// A session of one block per spec, three rows each from row 1: the user's words, a reply, a reply. A spec with `inner` holds a
// second user message in place of the first reply, stored as a user record inside the block.
function blocks(sessionId, specs, options) {
  const raw = [systemMessage()];
  specs.forEach((spec, k) => {
    raw.push(userMessage({ text: spec.u ?? `ask ${sessionId} ${k}` }));
    raw.push(spec.inner === undefined ? assistantMessage({ text: `reply ${k}` }) : userMessage({ text: spec.inner.u }));
    raw.push(assistantMessage({ text: `done ${k}` }));
  });
  const events = sessionLog(raw);
  dshLogs.set(sessionId, events);
  specs.forEach((spec, k) => {
    record(events, sessionId, 1 + 3 * k, { u: spec.u ?? `ask ${sessionId} ${k}`, note: spec.note ?? `note ${sessionId} ${k}`, end: 3 + 3 * k });
    if (spec.inner !== undefined) record(events, sessionId, 2 + 3 * k, { u: spec.inner.u });
  });
  return member(sessionId, options);
}
// A one-block session the write path itself stores: the log goes through capture and `buildTurnNoteRows`, so the indexed words are
// what the writer gives a slot that read a file, `path` as `resourceKeysOf` resolves it.
function written(sessionId, { u, note, path }) {
  const events = sessionLog([
    systemMessage(), userMessage({ text: u }),
    assistantMessage({ text: 'reading it', toolCalls: [{ id: 'c1', name: 'read', arguments: JSON.stringify({ file_path: path }) }] }),
    toolResult({ callId: 'c1', text: 'export const w = 1;' }), assistantMessage({ text: 'done' }),
  ]);
  dshLogs.set(sessionId, events);
  const grouped = captureCurrentEpochTurns({
    observations: reduceDshSnapshot(events).observations, dialogueProjection: dshProjection, upTo: Infinity,
    resourceKeysOf: pair => [`/project/${pair.input.file_path}`],
  });
  const rows = buildTurnNoteRows({ turns: grouped.turns, slots: grouped.slots, sections: new Map([[String(grouped.slots[0].key), note]]), records: [], sessionId });
  store.upsertTurnNotes(rows);
  return { member: member(sessionId), rows };
}
// What a block of `blocks` reads as: its header, its user rows and its note.
const shown = (label, sessionId, k, { u = `ask ${sessionId} ${k}`, note = `note ${sessionId} ${k}`, inner } = {}) => [
  `${label}:${1 + 3 * k}-${3 + 3 * k}`, `${label}:${1 + 3 * k} U: ${u}`, ...(inner ? [`${label}:${2 + 3 * k} U: ${inner}`] : []), `| ${note}`,
].join('\n');

// ── What matches ───────────────────────────────────────────────────────────────

test('a literal is an ASCII-case-folded substring of the words, not a token: one CJK character, a piece an index would cut, a piece with a space, any case', async () => {
  const lineage = [blocks('sub', [{ u: '重构登录流程', note: 'The authentication layer was rewritten' }])];
  const text = shown('S1', 'sub', 0, { u: '重构登录流程', note: 'The authentication layer was rewritten' });
  const expected = `S1  sub\n\n${text}`;
  for (const q of ['登', '构登', 'enticat', 'AUTHENTICATION', 'ion layer', 'Was Rewr']) {
    assert.equal(await locate(lineage, [q]), expected, q);
  }
  assert.equal(await locate(lineage, ['layer authentication']), 'no stored note mentions these; notes cover S1', 'the words are one string, not a set of tokens');
});

test('a block that holds any one of the literals is listed: the words need not occur together', async () => {
  const lineage = [blocks('any', [{ note: 'about alpha only' }, { note: 'about beta only' }, { note: 'about neither' }])];
  assert.deepEqual(blockHeaders(await locate(lineage, ['alpha', 'beta'])), ['S1:1-3', 'S1:4-6']);
  assert.deepEqual(blockHeaders(await locate(lineage, ['alpha', 'absent'])), ['S1:1-3']);
});

test('the three surfaces each reach a block: the note, the stored user words and the path the writer indexed', async () => {
  const first = blocks('face', [{ u: 'first ask', note: 'surface-note here' }, { u: 'surface-user ask', note: 'second note' }]);
  const { member: second, rows } = written('face-path', { u: 'tidy the widget', note: 'tidied it', path: 'src/surface/widget.js' });
  assert.equal(rows[0].searchTerms, '/project/src/surface/widget.js', 'the writer indexed the path of the read');
  const lineage = [first, second];
  assert.deepEqual(blockHeaders(await locate(lineage, ['surface-note'])), ['S1:1-3']);
  assert.deepEqual(blockHeaders(await locate(lineage, ['surface-user'])), ['S1:4-6']);
  const text = await locate(lineage, ['surface/widget']);
  assert.deepEqual(blockHeaders(text), ['S2:1-4'], 'a path only the index holds');
  assert.equal(text.includes('widget.js'), false, 'neither the note nor the user words name it');
});

// ── A record is a part of its block ────────────────────────────────────────────

test('a user record inside a block that holds the literal brings the block, whole with its user rows and note, and no neighbour', async () => {
  const lineage = [blocks('inner', [
    { note: 'plain neighbour before' },
    { u: 'head ask', note: 'the whole note of the block', inner: { u: 'inner-needle question' } },
    { note: 'plain neighbour after' },
  ])];
  assert.equal(await locate(lineage, ['inner-needle']), [
    'S1  inner', '', shown('S1', 'inner', 1, { u: 'head ask', note: 'the whole note of the block', inner: 'inner-needle question' }),
  ].join('\n'));
});

test('a literal in one record and another in a second record of the block both count for that block', async () => {
  const lineage = [blocks('union', [
    { note: 'only alpha' },
    { note: 'has alpha', inner: { u: 'and beta' } },
    { note: 'only beta' },
  ])];
  assert.deepEqual(blockHeaders(await locate(lineage, ['alpha', 'beta'])), ['S1:1-3', 'S1:4-6', 'S1:7-9'], 'all three are in');
  // The block holding both comes before the ones holding one, whatever their times: the cap shows it.
  const crowd = [blocks('union-many', [
    { note: 'has alpha', inner: { u: 'and beta' } },
    ...Array.from({ length: LOCATE_CANDIDATES }, (_, i) => ({ note: `only alpha ${i}` })),
  ])];
  const headers = blockHeaders(await locate(crowd, ['alpha', 'beta']));
  assert.equal(headers.length, LOCATE_CANDIDATES);
  assert.equal(headers[0], 'S1:1-3', 'the oldest block is kept for holding two of the literals');
});

test('a stored user message that lies in no block is not looked at', async () => {
  const events = sessionLog([systemMessage(), userMessage({ text: 'ask' }), assistantMessage({ text: 'r' }), assistantMessage({ text: 'r' }), userMessage({ text: 'gap-needle ask' })]);
  dshLogs.set('gap', events);
  record(events, 'gap', 1, { u: 'ask', note: 'a note', end: 3 });
  record(events, 'gap', 4, { u: 'gap-needle ask' });
  assert.equal(await locate([member('gap')], ['gap-needle']), 'no stored note mentions these; notes cover S1');
});

// ── Which blocks, in which order ───────────────────────────────────────────────

test('blocks come by the number of distinct literals they hold, the newer first among equals, at most LOCATE_CANDIDATES of them, and are written oldest first', async () => {
  const lineage = [blocks('rank', [
    { note: 'alpha' }, { note: 'alpha beta' }, { note: 'alpha' }, { note: 'alpha' }, { note: 'alpha' }, { note: 'alpha beta' }, { note: 'alpha' }, { note: 'alpha' },
  ])];
  // Both literals: the two blocks that hold both come first, then the newest of those that hold one.
  assert.deepEqual(blockHeaders(await locate(lineage, ['alpha', 'beta'])), ['S1:4-6', 'S1:13-15', 'S1:16-18', 'S1:19-21', 'S1:22-24']);
  // One literal: the newest LOCATE_CANDIDATES.
  assert.deepEqual(blockHeaders(await locate(lineage, ['alpha'])), ['S1:10-12', 'S1:13-15', 'S1:16-18', 'S1:19-21', 'S1:22-24']);
});

test('more blocks than LOCATE_CANDIDATES hold the word and exactly LOCATE_CANDIDATES are listed, the newest', async () => {
  const lineage = [blocks('cap', Array.from({ length: LOCATE_CANDIDATES + 3 }, (_, i) => ({ note: `cap-word ${i}` })))];
  const text = await locate(lineage, ['cap-word']);
  assert.equal(blockHeaders(text).length, LOCATE_CANDIDATES);
  assert.ok(text.includes(`| cap-word ${LOCATE_CANDIDATES + 2}`));
  assert.equal(text.includes('| cap-word 2'), false);
});

test('equal counts go to the newer block across members, and members are written oldest first, each under its own header once', async () => {
  const lineage = [
    blocks('older-member', Array.from({ length: LOCATE_CANDIDATES }, (_, i) => ({ note: `shared-word old ${i}` }))),
    blocks('newer-member', [{ note: 'shared-word new 0' }, { note: 'shared-word new 1' }]),
  ];
  const text = await locate(lineage, ['shared-word']);
  assert.deepEqual(lines(text).filter(line => line.startsWith('S') && !line.includes(':')), ['S1  older-member', 'S2  newer-member']);
  assert.deepEqual(blockHeaders(text), ['S1:7-9', 'S1:10-12', 'S1:13-15', 'S2:1-3', 'S2:4-6']);
});

test('a set of whole blocks larger than HISTORY_TOKEN_BUDGET is listed whole: no budget cuts a note or drops a block', async () => {
  const tokens = text => Math.round(charsToTokens(text, DEFAULT_CTP));
  // The longest note the write path accepts, and user messages as it stores them, at their cap.
  const note = (index) => {
    let words = `budget-word ${index}`;
    while (tokens(`${words} lorem`) <= NOTE_TOKEN_LIMIT) words += ' lorem';
    return words;
  };
  const asked = tag => storedUText(`${tag} ${'a long question about the parser '.repeat(80)}`).uText;
  const specs = Array.from({ length: LOCATE_CANDIDATES }, (_, i) => ({ u: asked(`head ${i}`), note: note(i), inner: { u: asked(`inner ${i}`) } }));
  for (const spec of specs) assert.ok(tokens(spec.note) <= NOTE_TOKEN_LIMIT && tokens(spec.u) <= U_TEXT_TOKENS && tokens(spec.inner.u) <= U_TEXT_TOKENS, 'every note and user text is one the writer stores');
  const text = await locate([blocks('budget', specs)], ['budget-word']);
  assert.ok(estimateTextTokens(text, DEFAULT_CTP) > HISTORY_TOKEN_BUDGET, 'the text is over the budget the notes read');
  assert.equal(blockHeaders(text).length, LOCATE_CANDIDATES);
  specs.forEach((spec, i) => assert.ok(text.includes(`| ${spec.note}`), `note ${i} whole`));
});

test('the same call on the same store and logs gives the same text', async () => {
  const lineage = [blocks('again', [{ note: 'repeat-word one' }, { note: 'repeat-word two' }])];
  const first = await locate(lineage, ['repeat-word']);
  assert.equal(await locate(lineage, ['repeat-word']), first);
});

// ── Which Sources are opened ───────────────────────────────────────────────────

test('only the Sources of members that hold a matching record are opened', async () => {
  const lineage = [blocks('opened-a', [{ note: 'open-word' }]), blocks('opened-b', [{ note: 'something else' }]), blocks('opened-c', [{ note: 'open-word again' }])];
  const opened = [];
  const text = await locate(lineage, ['open-word'], null, { dialogueSource: countingSource(opened) });
  assert.deepEqual(blockHeaders(text), ['S1:1-3', 'S3:1-3']);
  assert.deepEqual(opened.toSorted(), ['opened-a', 'opened-c']);
});

test('a miss with no range opens no Source and says which members hold notes', async () => {
  const lineage = [
    member('cover-empty', { locator: 'cover-empty' }),
    blocks('cover-a', [{ note: 'quiet' }]),
    blocks('cover-b', [{ note: 'quiet' }]),
    member('cover-user-only', { locator: 'cover-user-only' }),
  ];
  store.upsertTurnNotes([{ sourceSessionId: 'cover-user-only', anchorUuid: '1', uText: 'a lone ask', uOriginalChars: 10, note: null, searchTerms: '', sourceTimestamp: 1, slotEnd: null }]);
  const opened = [];
  assert.equal(await locate(lineage, ['absent-word'], null, { dialogueSource: countingSource(opened) }), 'no stored note mentions these; notes cover S2-S3');
  assert.deepEqual(opened, []);
});

test('with no stored note at all the miss line says only that none mentions them', async () => {
  store.upsertTurnNotes([{ sourceSessionId: 'noteless', anchorUuid: '1', uText: 'a lone ask', uOriginalChars: 10, note: null, searchTerms: '', sourceTimestamp: 1, slotEnd: null }]);
  assert.equal(await locate([member('noteless')], ['absent-word']), 'no stored note mentions these');
});

// ── Rows that are not of the history ───────────────────────────────────────────

test('a record whose anchor left the active path of a Claude Code log is not listed, the live ones are', async () => {
  const entries = [
    claudeUser({ uuid: 'u1', text: 'Fix the parser', timestamp: ts(1) }),
    assistantObservation({ uuid: 'a1', parentUuid: 'u1', messageId: 'm1', blocks: [{ type: 'text', text: 'looking at it' }], timestamp: ts(2) }),
    claudeUser({ uuid: 'u-lost', parentUuid: 'a1', text: 'the lost instruction', timestamp: ts(3) }),
    assistantObservation({ uuid: 'a-lost', parentUuid: 'u-lost', messageId: 'm-lost', blocks: [{ type: 'text', text: 'lost answer' }], timestamp: ts(4) }),
    claudeUser({ uuid: 'u-kept', parentUuid: 'a1', text: 'the kept instruction', timestamp: ts(5) }),
    assistantObservation({ uuid: 'a-kept', parentUuid: 'u-kept', messageId: 'm-kept', blocks: [{ type: 'text', text: 'kept answer' }], timestamp: ts(6) }),
  ];
  const locator = writeTranscript(dir, entries);
  const stored = (anchorUuid, uText, note, at, slotEnd) => store.upsertTurnNotes([{
    sourceSessionId: 'cc-branch', anchorUuid, uText, uOriginalChars: uText.length, note, searchTerms: '', sourceTimestamp: Date.parse(ts(at)), slotEnd,
  }]);
  stored('u1', 'Fix the parser', 'parser fixed, kept-word', 1, 2);
  stored('u-lost', 'the lost instruction', 'lost-word note', 3, 4);
  stored('u-kept', 'the kept instruction', 'kept-word note', 5, 6);
  const lineage = [member('cc-branch', { locator })];
  const run = literals => locateHistory({
    store, lineage, literals, dialogueSource: createClaudeCodeDialogueSource(), dialogueProjection: createClaudeCodeDialogueProjection(),
  });
  assert.equal(await run(['lost-word']), 'no stored note mentions these; notes cover S1');
  assert.deepEqual(blockHeaders(await run(['kept-word'])), ['S1:1-2', 'S1:5-6']);
});

test('a block of a member whose Source cannot be read is listed with no address, as the notes give it', async () => {
  const lineage = [blocks('addr-ok', [{ note: 'quiet' }]), member('addr-gone', { locator: 'addr-gone-log' })];
  store.upsertTurnNotes([{ sourceSessionId: 'addr-gone', anchorUuid: 'x1', uText: 'asked once', uOriginalChars: 10, note: 'gone-word note', searchTerms: '', sourceTimestamp: 1, slotEnd: null }]);
  assert.equal(await locate(lineage, ['gone-word']), ['S2  addr-gone-log', '', 'S2 (rows unavailable)', 'U: asked once', '| gone-word note'].join('\n'));
});

// ── A range ────────────────────────────────────────────────────────────────────

const ranged = () => [blocks('rng-a', [{ note: 'range-word 0' }, { note: 'range-word 1' }, { note: 'range-word 2' }]), blocks('rng-b', [{ note: 'range-word b0' }])];

test('a range takes the blocks that meet it, a block whole whatever part of it the range holds', async () => {
  assert.deepEqual(blockHeaders(await locate(ranged(), ['range-word'], 'S1:5-S1:5')), ['S1:4-6']);
  assert.deepEqual(blockHeaders(await locate(ranged(), ['range-word'], 'S1:3-S1:4')), ['S1:1-3', 'S1:4-6']);
  assert.deepEqual(blockHeaders(await locate(ranged(), ['range-word'], 'S2')), ['S2:1-3']);
  assert.deepEqual(blockHeaders(await locate(ranged(), ['range-word'], 'S1:7-S2')), ['S1:7-9', 'S2:1-3']);
  const opened = [];
  await locate(ranged(), ['range-word'], 'S2', { dialogueSource: countingSource(opened) });
  assert.deepEqual(opened, ['rng-b'], 'a Source no member of the range holds is not opened');
});

test('a miss in the range says so, then lists what the whole lineage holds after outside, at most LOCATE_CANDIDATES blocks', async () => {
  const lineage = [blocks('out-a', Array.from({ length: LOCATE_CANDIDATES + 2 }, (_, i) => ({ note: `out-word ${i}` }))), blocks('out-b', [{ note: 'quiet' }])];
  const text = await locate(lineage, ['out-word'], 'S2');
  assert.deepEqual(lines(text).slice(0, 2), ['no stored note in S2 mentions these', 'outside S2:']);
  assert.equal(lines(text)[2], '');
  assert.equal(lines(text)[3], 'S1  out-a');
  assert.equal(blockHeaders(text).length, LOCATE_CANDIDATES);
  assert.deepEqual(blockHeaders(await locate(lineage, ['out-word'], 'S1:1-S1:3')), ['S1:1-3'], 'a hit in the range is listed with no outside part');
});

test('a miss in the range that the whole lineage shares says only that the range holds none, with no outside part', async () => {
  assert.equal(await locate(ranged(), ['absent-word'], 'S1:1-S1:3'), 'no stored note in S1:1-S1:3 mentions these');
});

// ── The index is not read ──────────────────────────────────────────────────────

test('the answer does not depend on the full-text index: with its table and triggers dropped the same blocks come back', async () => {
  const lineage = [blocks('no-fts', [{ note: 'fts-word note' }]), written('no-fts-path', { u: 'tidy the widget', note: 'tidied it', path: 'src/fts-path.js' }).member];
  const before = await locate(lineage, ['fts-word', 'fts-path']);
  for (const name of ['turn_note_fts_insert', 'turn_note_fts_delete', 'turn_note_fts_update']) store._db.exec(`DROP TRIGGER ${name}`);
  store._db.exec('DROP TABLE turn_note_fts');
  assert.equal(await locate(lineage, ['fts-word', 'fts-path']), before);
  assert.deepEqual(blockHeaders(before), ['S1:1-3', 'S2:1-4']);
});

// ── What counts for a block, and how it shows ──────────────────────────────────

test('literals that fold to one count once: a block is not ranked higher for holding a literal written twice', async () => {
  const lineage = [blocks('dup', [{ note: 'only alpha' }, ...Array.from({ length: LOCATE_CANDIDATES }, (_, i) => ({ note: `only beta ${i}` }))])];
  const headers = blockHeaders(await locate(lineage, ['Alpha', 'alpha', 'beta']));
  assert.equal(headers.length, LOCATE_CANDIDATES);
  assert.equal(headers.includes('S1:1-3'), false, 'the oldest block holds one distinct literal, as each of the others does, so it goes');
});

test('one literal in several records of a block counts once for the block', async () => {
  const raw = [systemMessage(), userMessage({ text: 'head ask' }), userMessage({ text: 'many-needle one' }), userMessage({ text: 'many-needle two' }), assistantMessage({ text: 'done' })];
  for (let k = 0; k < LOCATE_CANDIDATES; k++) raw.push(userMessage({ text: `ask ${k}` }), assistantMessage({ text: `reply ${k}` }));
  const events = sessionLog(raw);
  dshLogs.set('many', events);
  record(events, 'many', 1, { u: 'head ask', note: 'many-needle head', end: 4 });
  record(events, 'many', 2, { u: 'many-needle one' });
  record(events, 'many', 3, { u: 'many-needle two' });
  for (let k = 0; k < LOCATE_CANDIDATES; k++) record(events, 'many', 5 + 2 * k, { u: `ask ${k}`, note: `many-needle ${k}`, end: 6 + 2 * k });
  const headers = blockHeaders(await locate([member('many')], ['many-needle']));
  assert.equal(headers.length, LOCATE_CANDIDATES);
  assert.equal(headers.includes('S1:1-4'), false, 'four records hold the literal and the oldest block still ties with the newer ones, one literal each');
});

test('a block that opens on the model or on a delivered message is listed with how it opens, and a user-opened one without', async () => {
  const events = sessionLog([
    systemMessage(),                                                                     // 0
    userMessage({ text: 'Review the parser' }),                                          // 1  block U
    assistantMessage({ text: 'looking' }),                                               // 2
    assistantMessage({ text: 'patching the parser' }),                                   // 3  block P, opens on the model
    userMessage({ text: 'the subagent finished', kind: 'subagent-report' }),             // 4  block D, opens on a delivered message
    assistantMessage({ text: 'noted' }),                                                 // 5
  ]);
  dshLogs.set('openings', events);
  record(events, 'openings', 1, { u: 'Review the parser', note: 'opening-word reviewed', end: 2 });
  record(events, 'openings', 3, { note: 'opening-word patched', end: 3 });
  record(events, 'openings', 4, { note: 'opening-word reported', end: 5 });
  assert.equal(await locate([member('openings')], ['opening-word']), [
    'S1  openings', '',
    'S1:1-2', 'S1:1 U: Review the parser', '| opening-word reviewed', '',
    'S1:3-3', `continues S1:1 U: ${cueText('Review the parser', SLOT_CUE_CHARS)}`, '| opening-word patched', '',
    'S1:4-5', 'opens on a delivered message', '| opening-word reported',
  ].join('\n'));
});

// ── Members of one Source ──────────────────────────────────────────────────────

test('members of one session own the blocks their windows admit, each under its own header, and a record in no window is no hit', async () => {
  const [first] = [blocks('twin', Array.from({ length: 4 }, (_, i) => ({ note: `twin-word ${i}` })))];
  const events = dshLogs.get('twin');
  // Windows that split at the end of the second block: two members, each with the blocks of its own part.
  const split = [
    { ...first, window: { after: null, through: events[6].time } },
    member('twin', { window: { after: events[6].time, through: Number.MAX_SAFE_INTEGER } }),
  ];
  const owned = await locate(split, ['twin-word']);
  assert.deepEqual(lines(owned).filter(line => /^S\d  /.test(line)), ['S1  twin', 'S2  twin']);
  assert.deepEqual(blockHeaders(owned), ['S1:1-3', 'S1:4-6', 'S2:7-9', 'S2:10-12']);
  // Windows that leave the middle blocks out of every member: they are not listed, and a word only they hold is a miss.
  const gapped = [
    { ...first, window: { after: null, through: events[3].time } },
    member('twin', { window: { after: events[9].time, through: Number.MAX_SAFE_INTEGER } }),
  ];
  assert.deepEqual(blockHeaders(await locate(gapped, ['twin-word'])), ['S1:1-3', 'S2:10-12']);
  const opened = [];
  assert.equal(await locate(gapped, ['twin-word 1'], null, { dialogueSource: countingSource(opened) }), 'no stored note mentions these; notes cover S1-S2');
  assert.deepEqual(opened, [], 'a record off every window names no Source to read');
});

// ── Outside the range ──────────────────────────────────────────────────────────

test('the outside part ranks the whole lineage together, not the Source beside the range: the best block of an older Source is in', async () => {
  const lineage = [
    blocks('rank-out-a', [{ note: 'rank-x rank-y both' }]),
    blocks('rank-out-b', Array.from({ length: LOCATE_CANDIDATES }, (_, i) => ({ note: `rank-x only ${i}` }))),
    blocks('rank-out-c', [{ note: 'quiet' }]),
  ];
  const text = await locate(lineage, ['rank-x', 'rank-y'], 'S3');
  assert.deepEqual(lines(text).slice(0, 2), ['no stored note in S3 mentions these', 'outside S3:']);
  assert.deepEqual(blockHeaders(text), ['S1:1-3', 'S2:4-6', 'S2:7-9', 'S2:10-12', 'S2:13-15'], 'the two-literal block of S1, then the newest of S2');
});

// ── Each call reads afresh ─────────────────────────────────────────────────────

test('a later call sees what the store holds by then: the same q answers a note as it is revised between the calls', async () => {
  const lineage = [blocks('fresh', [{ note: 'quiet' }])];
  const revise = note => record(dshLogs.get('fresh'), 'fresh', 1, { u: 'ask fresh 0', note, end: 3 });
  assert.equal(await locate(lineage, ['fresh-word']), 'no stored note mentions these; notes cover S1');
  revise('fresh-word first');
  assert.ok((await locate(lineage, ['fresh-word'])).includes('| fresh-word first'), 'a note that came to hold the word is a hit');
  revise('fresh-word revised');
  const revised = await locate(lineage, ['fresh-word']);
  assert.ok(revised.includes('| fresh-word revised') && !revised.includes('fresh-word first'), 'a note revised is read as revised');
  revise('quiet');
  assert.equal(await locate(lineage, ['fresh-word']), 'no stored note mentions these; notes cover S1', 'a revision that drops the word is a miss');
});

// ── What the words are matched in ──────────────────────────────────────────────

test('only the ASCII letters fold: a letter with an accent keeps its case', async () => {
  const lineage = [blocks('fold', [{ note: 'An Éclair at the café' }])];
  assert.deepEqual(blockHeaders(await locate(lineage, ['ÉCLAIR'])), ['S1:1-3'], 'the ASCII letters of the literal fold, the accented one is itself');
  assert.equal(await locate(lineage, ['éclair']), 'no stored note mentions these; notes cover S1');
  assert.equal(await locate(lineage, ['CAFÉ']), 'no stored note mentions these; notes cover S1');
});

test('a literal is looked for in the user words as stored, whatever the display shows in their place', async () => {
  store.insertHandoff({ sessionId: 'sess-origin', segment: 0, loadToken: 'raw-token', createdAt: 1, pathsToKeep: '[]', summary: 's', summaryTokens: 1, nextTask: 'Shown-only task' });
  const stored = loadedLead('raw-token');
  const lineage = [blocks('raw', [{ u: stored, note: 'quiet' }])];
  const text = await locate(lineage, [stored.slice(0, 24)]);
  assert.ok(text.includes(`S1:1 U: ${LOADED_LEAD_MARK} Shown-only task`), 'the row shows the next task of its handoff');
  assert.equal(await locate(lineage, ['Shown-only task']), 'no stored note mentions these; notes cover S1', 'a word only the display holds is no hit');
});

// ── A member whose log cannot be read ──────────────────────────────────────────

// The records of a session no log backs, stored as the write path stores them: an anchor and a time each, in no order the store keeps.
const strays = (sessionId, specs) => specs.forEach(([anchorUuid, time], i) => store.upsertTurnNotes([{
  sourceSessionId: sessionId, anchorUuid, uText: `asked ${anchorUuid}`, uOriginalChars: 8 + anchorUuid.length, note: `${sessionId}-word ${anchorUuid}`,
  searchTerms: '', sourceTimestamp: time, slotEnd: null,
}]));
const notesOf = text => lines(text).filter(line => line.startsWith('| ')).map(line => line.slice(2));

test('blocks of an unreadable member rank and print by their time, past LOCATE_CANDIDATES of them: ten comes after nine', async () => {
  const anchors = Array.from({ length: 12 }, (_, i) => String(i + 1));
  strays('gone-many', anchors.toReversed().map(anchor => [anchor, 1_000 + Number(anchor)]));
  const text = await locate([member('gone-many', { locator: 'gone-many-log' })], ['gone-many-word']);
  assert.deepEqual(notesOf(text), anchors.slice(-LOCATE_CANDIDATES).map(anchor => `gone-many-word ${anchor}`));
});

test('records of one time in an unreadable member keep their anchors in order: a number as a number, any other text as stored', async () => {
  strays('gone-num', [['10', 5], ['9', 5], ['2', 5]]);
  assert.deepEqual(notesOf(await locate([member('gone-num', { locator: 'gone-num-log' })], ['gone-num-word'])), ['gone-num-word 2', 'gone-num-word 9', 'gone-num-word 10']);
  strays('gone-text', [['b', 5], ['a', 5], ['c', 4]]);
  assert.deepEqual(notesOf(await locate([member('gone-text', { locator: 'gone-text-log' })], ['gone-text-word'])), ['gone-text-word c', 'gone-text-word a', 'gone-text-word b']);
});
