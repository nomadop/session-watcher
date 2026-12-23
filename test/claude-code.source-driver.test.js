// test/claude-code.source-driver.test.js — incremental Claude Code Source acquisition.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdtempSync, openSync, renameSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createClaudeCodeSourceDriver } from '../lib/harness/claude-code/source-driver.js';
import { createHandoffLog, handoffViewOf } from '../lib/harness/claude-code/handoff-view.js';
import { recordOf, WALLET_ALERT_RECORD } from '../lib/auto-handoff/record.js';
import { SW_RECORD } from '../lib/handoff-facts.js';
import {
  ts, userMessage, assistantObservation, assistantToolUse, compactSummary, recordRow, toolResult,
} from './helpers/transcript-fixtures.js';

function tmpDir() {
  return mkdtempSync(join(tmpdir(), 'sw-cc-source-'));
}

function usageRow({ uuid, parentUuid = null, messageId, timestamp, text = 'ok', cacheRead = 100 }) {
  const entry = assistantObservation({
    uuid, parentUuid, messageId, timestamp, blocks: [{ type: 'text', text }],
  });
  entry.message.usage = {
    input_tokens: 2, output_tokens: 5, cache_read_input_tokens: cacheRead, cache_creation_input_tokens: 0,
  };
  return entry;
}

function line(entry) {
  return JSON.stringify(entry) + '\n';
}

function newSource(entries = []) {
  const path = join(tmpDir(), 'session.jsonl');
  writeFileSync(path, entries.map(line).join(''));
  return path;
}

function typesOf(batches) {
  return batches.map(batch => batch.map(o => o.type));
}

const ORIGIN = userMessage({ uuid: 'u1', text: 'hi', timestamp: ts(1) });
const FIRST_CALL = usageRow({ uuid: 'a1', parentUuid: 'u1', messageId: 'msg_1', timestamp: ts(2) });

// --- First readable advance ---

test('the first readable advance is replace and carries the locator', () => {
  const path = newSource([ORIGIN, FIRST_CALL]);
  const driver = createClaudeCodeSourceDriver({ sourceLocator: path });

  const frame = driver.advance();

  assert.equal(frame.transition, 'replace');
  assert.equal(frame.sourceLocator, path);
  assert.equal(frame.sourceObserved, true);
  assert.equal(frame.captureMode, 'live');
  assert.equal(driver.sourceLocator, path);
  assert.deepEqual(typesOf(frame.batches), [['turn-boundary', 'text'], ['text', 'usage']]);
});

test('a first successful read emits a replace frame even with no complete valid row', () => {
  const cases = [
    ['empty', ''],
    ['incomplete only', JSON.stringify(ORIGIN)],
    ['all malformed', 'not-json\nalso-not-json\n'],
  ];
  for (const [label, content] of cases) {
    const path = join(tmpDir(), 'session.jsonl');
    writeFileSync(path, content);
    const driver = createClaudeCodeSourceDriver({ sourceLocator: path });

    const frame = driver.advance();

    assert.equal(frame.transition, 'replace', label);
    assert.equal(frame.sourceObserved, true, label);
    assert.deepEqual(frame.batches, [], label);
    assert.equal(frame.sourceLocator, path, `${label}: every frame carries the locator`);
  }
});

// The driver validates no capture mode: it passes the caller's mode through, and the only mode it
// originates is the replay a rewind owes. This test asserts the pass-through, which is all the code
// guarantees on its own.
test('a frame carries the caller live or replay capture mode unchanged', () => {
  const path = newSource([ORIGIN]);
  const byDefault = createClaudeCodeSourceDriver({ sourceLocator: path }).advance();
  const live = createClaudeCodeSourceDriver({ sourceLocator: path }).advance({ captureMode: 'live' });
  const replay = createClaudeCodeSourceDriver({ sourceLocator: path }).advance({ captureMode: 'replay' });

  assert.equal(byDefault.captureMode, 'live');
  assert.equal(live.captureMode, 'live');
  assert.equal(replay.captureMode, 'replay');
});

// --- Incremental appends ---

test('later linear bytes produce append and preserve reducer batch boundaries', () => {
  const path = newSource([ORIGIN]);
  const driver = createClaudeCodeSourceDriver({ sourceLocator: path });
  assert.equal(driver.advance().transition, 'replace');

  appendFileSync(path, line(FIRST_CALL) + line(usageRow({
    uuid: 'a2', parentUuid: 'a1', messageId: 'msg_2', timestamp: ts(3), text: 'more',
  })));
  const frame = driver.advance();

  assert.equal(frame.transition, 'append');
  assert.equal(frame.sourceObserved, true);
  assert.deepEqual(typesOf(frame.batches), [['text', 'usage'], ['text', 'usage']]);
  assert.deepEqual(frame.batches.map(batch => batch[0].sourceOrdinal), [2, 3]);
});

test('after initialization no complete new row produces no frame', () => {
  const path = newSource([ORIGIN]);
  const driver = createClaudeCodeSourceDriver({ sourceLocator: path });
  driver.advance();

  assert.equal(driver.advance(), null);

  appendFileSync(path, JSON.stringify(FIRST_CALL)); // no LF yet
  assert.equal(driver.advance(), null, 'an incomplete final row stays pending');
});

test('an incomplete first row is parsed after its LF arrives', () => {
  const path = join(tmpDir(), 'session.jsonl');
  writeFileSync(path, JSON.stringify(ORIGIN));
  const driver = createClaudeCodeSourceDriver({ sourceLocator: path });

  assert.deepEqual(driver.advance().batches, []);
  appendFileSync(path, '\n');
  const frame = driver.advance();

  assert.equal(frame.transition, 'append');
  assert.deepEqual(typesOf(frame.batches), [['turn-boundary', 'text']]);
  assert.equal(frame.batches[0][0].sourceOrdinal, 1);
});

test('a multi-byte code point split across advances is emitted intact', () => {
  const path = join(tmpDir(), 'session.jsonl');
  const bytes = Buffer.from(line(userMessage({ uuid: 'u1', text: '你好世界', timestamp: ts(1) })), 'utf8');
  const cutInsideCodePoint = bytes.indexOf(Buffer.from('你', 'utf8')) + 2;
  writeFileSync(path, bytes.subarray(0, cutInsideCodePoint));
  const driver = createClaudeCodeSourceDriver({ sourceLocator: path });

  assert.deepEqual(driver.advance().batches, []);
  appendFileSync(path, bytes.subarray(cutInsideCodePoint));
  const frame = driver.advance();

  const text = frame.batches[0].find(o => o.type === 'text').text;
  assert.equal(text, '你好世界');
  assert.ok(!text.includes('�'), 'no replacement character');
});

test('malformed complete rows advance the cursor and ordinal and later valid rows are emitted', () => {
  const path = join(tmpDir(), 'session.jsonl');
  writeFileSync(path, 'not-json\n');
  const driver = createClaudeCodeSourceDriver({ sourceLocator: path });
  assert.deepEqual(driver.advance().batches, []);

  appendFileSync(path, 'still-not-json\n' + line(ORIGIN));
  const frame = driver.advance();

  assert.deepEqual(typesOf(frame.batches), [['turn-boundary', 'text']]);
  assert.equal(frame.batches[0][0].sourceOrdinal, 3, 'ordinals count every physical row');
});

test('an absolute limit ending at the first row LF commits only that row', () => {
  const first = line(ORIGIN);
  const path = newSource([ORIGIN, FIRST_CALL]);
  const driver = createClaudeCodeSourceDriver({ sourceLocator: path });

  const bounded = driver.advance({ limit: first.length });
  assert.deepEqual(typesOf(bounded.batches), [['turn-boundary', 'text']]);

  const rest = driver.advance();
  assert.deepEqual(typesOf(rest.batches), [['text', 'usage']]);
  assert.equal(rest.batches[0][0].sourceOrdinal, 2);
});

// --- Replacement transitions ---

test('a canonical compact root appends an epoch-boundary rather than a stale-branch replace', () => {
  const path = newSource([ORIGIN, FIRST_CALL]);
  const driver = createClaudeCodeSourceDriver({ sourceLocator: path });
  driver.advance();

  appendFileSync(path, line(userMessage({ uuid: 'u2', text: 'after compact', timestamp: ts(3) })));
  const frame = driver.advance();

  assert.equal(frame.transition, 'append');
  assert.equal(frame.captureMode, 'live');
  assert.deepEqual(typesOf(frame.batches), [['epoch-boundary', 'turn-boundary', 'text']]);
});

test('a stale branch rewind produces replace with a fresh canonical snapshot in replay mode', () => {
  const path = newSource([ORIGIN, FIRST_CALL]);
  const driver = createClaudeCodeSourceDriver({ sourceLocator: path });
  driver.advance();

  // A sibling of the first call, written later: the branch the driver last saw is no longer canonical.
  appendFileSync(path, line(usageRow({
    uuid: 'a2', parentUuid: 'u1', messageId: 'msg_2', timestamp: ts(3), text: 'redone', cacheRead: 120,
  })));
  const frame = driver.advance();

  assert.equal(frame.transition, 'replace');
  assert.equal(frame.sourceLocator, path);
  assert.equal(frame.captureMode, 'replay', 'a rewind reconstructs already-written facts');
  assert.equal(frame.sourceObserved, true);
  assert.deepEqual(typesOf(frame.batches), [['turn-boundary', 'text'], ['text', 'usage']]);
  assert.deepEqual(frame.batches.map(batch => batch[0].sourceOrdinal), [1, 3],
    'the abandoned sibling is absent from the fresh snapshot');
  assert.equal(frame.batches.flat().filter(o => o.type === 'epoch-boundary').length, 0);
});

// One advance can both fork an existing root and open a compact root. The compact explains the new
// root, it does not explain the fork: the sibling written after `a1` leaves `a1` off every canonical
// branch, so the batch the consumer already holds has to be withdrawn.
test('an advance that both forks and compacts withdraws the branch the consumer holds', () => {
  const path = newSource([ORIGIN, FIRST_CALL]);
  const driver = createClaudeCodeSourceDriver({ sourceLocator: path });
  assert.deepEqual(typesOf(driver.advance().batches), [['turn-boundary', 'text'], ['text', 'usage']]);

  appendFileSync(path, line(usageRow({
    uuid: 'a2', parentUuid: 'u1', messageId: 'msg_2', timestamp: ts(3), text: 'redone', cacheRead: 120,
  })) + line(userMessage({ uuid: 'c1', text: 'after compact', timestamp: ts(4) })));
  const frame = driver.advance();

  assert.equal(frame.transition, 'replace');
  assert.equal(frame.captureMode, 'replay', 'a withdrawal reconstructs already-written facts');
  // `activePath` lands correctly even when the withdrawal is skipped, so the evidence is the frame
  // itself: a replaying frame carries the whole canonical Source, as a from-scratch read does.
  const fresh = createClaudeCodeSourceDriver({ sourceLocator: path }).advance();
  assert.deepEqual(frame.batches, fresh.batches);
  assert.deepEqual(frame.batches.map(batch => batch[0].sourceOrdinal), [1, 3, 4],
    'the abandoned sibling is absent and the surviving origin is back');
});

// A compaction's two rows: the boundary, a root of its own, and the summary under it.
const compaction = logicalParentUuid => [
  {
    type: 'system', subtype: 'compact_boundary', uuid: 'boundary', parentUuid: null, logicalParentUuid,
    isSidechain: false, content: 'Conversation compacted', timestamp: ts(8),
  },
  { ...compactSummary({ uuid: 'summary', timestamp: ts(8) }), parentUuid: 'boundary' },
];

// The first advance ends at a compaction's summary; the second holds a rewind of the root ahead of it and a prompt back on the summary,
// so the live leaf stays where the first advance left it while the earlier root's branch changes.
test('a rewind under an earlier root withdraws its branch though the live leaf stands, and the replacement is a cold read', () => {
  const path = newSource([
    ORIGIN, FIRST_CALL,
    userMessage({ uuid: 'u2', parentUuid: 'a1', text: 'kept ask', timestamp: ts(3) }),
    usageRow({ uuid: 'a2', parentUuid: 'u2', messageId: 'msg_2', timestamp: ts(4) }),
    userMessage({ uuid: 'u3', parentUuid: 'a2', text: 'dropped ask', timestamp: ts(5) }),
    assistantToolUse({ uuid: 'a3', parentUuid: 'u3', messageId: 'msg_3', toolUseId: 'tu_1', name: 'Read', input: {}, timestamp: ts(6) }),
    toolResult({ uuid: 'r3', parentUuid: 'a3', toolUseId: 'tu_1', content: 'ok', timestamp: ts(7) }),
    usageRow({ uuid: 'a4', parentUuid: 'r3', messageId: 'msg_4', timestamp: ts(7) }),
    ...compaction('a4'),
  ]);
  const driver = createClaudeCodeSourceDriver({ sourceLocator: path });
  driver.advance();

  appendFileSync(path, line(userMessage({ uuid: 'u4', parentUuid: 'a2', text: 'asked again', timestamp: ts(9) }))
    + line(userMessage({ uuid: 'u5', parentUuid: 'summary', text: 'go on', timestamp: ts(10) })));
  const frame = driver.advance();

  assert.equal(frame.transition, 'replace');
  assert.deepEqual(frame.batches, createClaudeCodeSourceDriver({ sourceLocator: path }).advance().batches);
});

// The earlier root's newest write moves from one result of a parallel reply to the other, which leaves the first leaf observed
// off the canonical branch.
test('a late parallel result under an earlier root appends: the rows the reply keeps are still observed', () => {
  const call = (uuid, parentUuid, toolUseId) => assistantToolUse({
    uuid, parentUuid, messageId: 'msg_1', toolUseId, name: 'Read', input: {}, timestamp: ts(2),
  });
  const path = newSource([
    ORIGIN, call('a1', 'u1', 'tu_1'), call('a2', 'a1', 'tu_2'),
    toolResult({ uuid: 'r2', parentUuid: 'a2', toolUseId: 'tu_2', content: 'b', timestamp: ts(3) }),
    ...compaction('r2'),
  ]);
  const driver = createClaudeCodeSourceDriver({ sourceLocator: path });
  const first = driver.advance();

  appendFileSync(path, line(toolResult({ uuid: 'r1', parentUuid: 'a1', toolUseId: 'tu_1', content: 'a', timestamp: ts(9) }))
    + line(userMessage({ uuid: 'u2', parentUuid: 'summary', text: 'go on', timestamp: ts(10) })));
  const second = driver.advance();

  assert.equal(second.transition, 'append');
  assert.deepEqual([...first.batches, ...second.batches], createClaudeCodeSourceDriver({ sourceLocator: path }).advance().batches);
});

// A row that says nothing moves the chain onto the first call's result, which the reply keeps observed: the members change and no batch does.
test('an advance that only moves the members makes a frame, and one that moves neither makes none', () => {
  const call = (uuid, parentUuid, toolUseId) => assistantToolUse({
    uuid, parentUuid, messageId: 'msg_1', toolUseId, name: 'Read', input: {}, timestamp: ts(2),
  });
  const path = newSource([
    ORIGIN, call('a1', 'u1', 'tu_1'), call('a2', 'a1', 'tu_2'),
    toolResult({ uuid: 'r1', parentUuid: 'a1', toolUseId: 'tu_1', content: 'a', timestamp: ts(3) }),
    toolResult({ uuid: 'r2', parentUuid: 'a2', toolUseId: 'tu_2', content: 'b', timestamp: ts(3) }),
  ]);
  const driver = createClaudeCodeSourceDriver({ sourceLocator: path });
  const log = createHandoffLog();
  const first = driver.advance();
  assert.deepEqual(first.nodes, [1, 2, 3, 5]);
  log.take(first);
  const observations = [...handoffViewOf({ log, sessionId: 's' }).observations];

  appendFileSync(path, line({ type: 'mode', mode: 'normal' }));
  assert.equal(driver.advance(), null);
  appendFileSync(path, line({ type: 'system', subtype: 'turn_duration', uuid: 'end', parentUuid: 'r1', isSidechain: false, timestamp: ts(4) }));
  const frame = driver.advance();

  assert.deepEqual([frame.transition, frame.batches, frame.nodes], ['append', [], [1, 2, 4]]);
  log.take(frame);
  const view = handoffViewOf({ log, sessionId: 's' });
  assert.deepEqual([view.nodes, view.observations], [[1, 2, 4], observations]);
});

test('a rewind snapshot re-emits every canonical epoch of the Source', () => {
  const secondOrigin = userMessage({ uuid: 'u2', text: 'after compact', timestamp: ts(3) });
  const path = newSource([ORIGIN, FIRST_CALL, secondOrigin, usageRow({
    uuid: 'b1', parentUuid: 'u2', messageId: 'msg_2', timestamp: ts(4), text: 'kept',
  })]);
  const driver = createClaudeCodeSourceDriver({ sourceLocator: path });
  assert.equal(driver.advance().batches.flat().filter(o => o.type === 'epoch-boundary').length, 1);

  appendFileSync(path, line(usageRow({
    uuid: 'b2', parentUuid: 'u2', messageId: 'msg_3', timestamp: ts(5), text: 'redone',
  })));
  const frame = driver.advance();

  assert.equal(frame.transition, 'replace');
  const epochs = frame.batches.flat().filter(o => o.type === 'epoch-boundary');
  assert.deepEqual(epochs.map(o => o.sourceEntryId), ['u2'], 'the fresh snapshot carries its epoch again');
  assert.deepEqual(frame.batches.map(batch => batch[0].sourceOrdinal), [1, 2, 3, 5]);
});

test('inode replacement rebuilds, produces replace, retains the capture mode, and emits no epoch', () => {
  const dir = tmpDir();
  const path = join(dir, 'session.jsonl');
  writeFileSync(path, [ORIGIN, FIRST_CALL].map(line).join(''));
  const driver = createClaudeCodeSourceDriver({ sourceLocator: path });
  driver.advance();

  const replacement = join(dir, 'replacement.jsonl');
  const freshOrigin = userMessage({ uuid: 'v1', text: 'new session', timestamp: ts(5) });
  writeFileSync(replacement, [freshOrigin, usageRow({
    uuid: 'b1', parentUuid: 'v1', messageId: 'msg_9', timestamp: ts(6),
  })].map(line).join(''));
  renameSync(replacement, path);

  const frame = driver.advance({ captureMode: 'live' });

  assert.equal(frame.transition, 'replace');
  assert.equal(frame.captureMode, 'live', 'the triggering capture mode is retained');
  assert.deepEqual(typesOf(frame.batches), [['turn-boundary', 'text'], ['text', 'usage']]);
  assert.equal(frame.batches.flat().filter(o => o.type === 'epoch-boundary').length, 0);
  assert.equal(frame.batches[0][0].sourceEntryId, 'v1');
});

test('a truncation to an empty file produces replace in the same advance, with no batches, and retains the capture mode', () => {
  const path = newSource([ORIGIN, FIRST_CALL]);
  const driver = createClaudeCodeSourceDriver({ sourceLocator: path });
  driver.advance();

  writeFileSync(path, '');
  const frame = driver.advance({ captureMode: 'replay' });

  assert.deepEqual([frame?.transition, frame?.captureMode, frame?.batches], ['replace', 'replay', []]);
});

// --- Independence ---

test('two drivers read independent locators without mutating each other', () => {
  const current = newSource([ORIGIN, FIRST_CALL]);
  const candidate = newSource([userMessage({ uuid: 'z1', text: 'candidate', timestamp: ts(1) })]);
  const installed = createClaudeCodeSourceDriver({ sourceLocator: current });
  const next = createClaudeCodeSourceDriver({ sourceLocator: candidate });

  installed.advance();
  const candidateFrame = next.advance();
  appendFileSync(current, line(usageRow({
    uuid: 'a2', parentUuid: 'a1', messageId: 'msg_2', timestamp: ts(3), text: 'more',
  })));
  const installedFrame = installed.advance();

  assert.equal(candidateFrame.transition, 'replace');
  assert.equal(next.sourceLocator, candidate);
  assert.equal(installed.sourceLocator, current);
  assert.equal(installedFrame.transition, 'append');
  assert.deepEqual(typesOf(installedFrame.batches), [['text', 'usage']]);
  assert.equal(installedFrame.batches[0][0].sourceOrdinal, 3);
});

// --- Location ---

const SECOND_CALL = usageRow({ uuid: 'a2', parentUuid: 'a1', messageId: 'msg_2', timestamp: ts(3), text: 'more' });

test('a path that no longer opens is located again, and the same file is read on from where the driver stood', () => {
  const path = newSource([ORIGIN, FIRST_CALL]);
  const moved = join(tmpDir(), 'session.jsonl');
  const driver = createClaudeCodeSourceDriver({ sourceLocator: path, locate: () => moved });
  driver.advance();

  // Written to the old path before the move, and unread at it.
  appendFileSync(path, line(SECOND_CALL));
  renameSync(path, moved);
  const frame = driver.advance({ captureMode: 'live' });

  assert.equal(frame.transition, 'append');
  assert.equal(frame.captureMode, 'live');
  assert.equal(frame.sourceLocator, moved);
  assert.equal(driver.sourceLocator, moved);
  assert.deepEqual(frame.batches.map(batch => batch[0].sourceOrdinal), [3]);
  assert.equal(driver.advance(), null, 'the move alone makes no frame');
});

test('a located file of another inode is rebuilt from its start', () => {
  const path = newSource([ORIGIN, FIRST_CALL]);
  const moved = join(tmpDir(), 'session.jsonl');
  const driver = createClaudeCodeSourceDriver({ sourceLocator: path, locate: () => moved });
  driver.advance();

  writeFileSync(moved, [ORIGIN, FIRST_CALL, SECOND_CALL].map(line).join(''));
  renameSync(path, `${path}.old`);
  const frame = driver.advance();

  assert.equal(frame.transition, 'replace');
  assert.equal(frame.sourceLocator, moved);
  assert.deepEqual(frame.batches.map(batch => batch[0].sourceOrdinal), [1, 2, 3]);
});

test('a Source found nowhere yields no frame and keeps its place, and a driver given no path locates its first', () => {
  const path = newSource([ORIGIN, FIRST_CALL]);
  const away = `${path}.away`;
  let found = null;
  const driver = createClaudeCodeSourceDriver({ locate: () => found });
  assert.equal(driver.advance(), null);
  assert.equal(driver.sourceLocator, null);

  found = path;
  assert.equal(driver.advance().transition, 'replace');
  found = null;
  renameSync(path, away);
  assert.equal(driver.advance(), null);

  appendFileSync(away, line(SECOND_CALL));
  renameSync(away, path);
  const frame = driver.advance();
  assert.equal(frame.transition, 'append');
  assert.deepEqual(frame.batches.map(batch => batch[0].sourceOrdinal), [3]);
});

// --- Acquisition failures ---

// One scripted Source: `content` and `ino` are mutable so a test can truncate or replace the file, and
// `failReadsAt` names the read call numbers that throw, which is how a rebuild trigger and its failing
// read land inside one advance.
function scriptedSource({ content = '', ino = 1 } = {}) {
  const state = { content, ino, statError: null, closeError: null, failReadsAt: new Set() };
  const calls = { read: 0, close: 0 };
  return {
    state,
    calls,
    fs: {
      open: () => 7,
      stat: () => {
        if (state.statError) throw state.statError;
        return { size: Buffer.byteLength(state.content), ino: state.ino };
      },
      read: (fd, buffer, offset, length, position) => {
        calls.read++;
        if (state.failReadsAt.has(calls.read)) throw new Error('EIO');
        return Buffer.from(state.content, 'utf8').copy(buffer, offset, position, position + length);
      },
      close: () => { calls.close++; if (state.closeError) throw state.closeError; },
    },
  };
}

test('open failure produces no frame, advances no state, and does not consume the transition', () => {
  const path = newSource([ORIGIN]);
  let openError = new Error('ENOENT');
  const driver = createClaudeCodeSourceDriver({
    sourceLocator: path,
    open: (...args) => { if (openError) throw openError; return openSync(...args); },
  });

  assert.equal(driver.advance(), null);
  openError = null;
  const frame = driver.advance();

  assert.equal(frame.transition, 'replace', 'the first readable transition was not consumed');
  assert.deepEqual(typesOf(frame.batches), [['turn-boundary', 'text']]);
});

test('stat failure produces no frame, closes once, and advances no driver state', () => {
  const { state, calls, fs } = scriptedSource({ content: line(ORIGIN) + line(FIRST_CALL) });
  state.statError = new Error('EIO');
  const driver = createClaudeCodeSourceDriver({ sourceLocator: '/fake', ...fs });

  assert.equal(driver.advance(), null);
  assert.equal(calls.close, 1);
  assert.equal(calls.read, 0);

  state.statError = null;
  const frame = driver.advance();

  assert.equal(frame.transition, 'replace', 'the first readable transition was not consumed');
  assert.deepEqual(typesOf(frame.batches), [['turn-boundary', 'text'], ['text', 'usage']],
    'the cursor never moved, so the whole Source is still ahead of it');
});

test('read failure produces no frame and closes the descriptor exactly once', () => {
  const { state, calls, fs } = scriptedSource({ content: line(ORIGIN) });
  state.failReadsAt = new Set([1]);
  const driver = createClaudeCodeSourceDriver({ sourceLocator: '/fake', ...fs });

  assert.equal(driver.advance(), null);
  assert.equal(calls.close, 1);
});

test('a read failure leaves the cursor and first transition intact for the next advance', () => {
  const { state, fs } = scriptedSource({ content: line(ORIGIN) + line(FIRST_CALL) });
  state.failReadsAt = new Set([1]);
  const driver = createClaudeCodeSourceDriver({ sourceLocator: '/fake', ...fs });

  assert.equal(driver.advance(), null);
  const frame = driver.advance();

  assert.equal(frame.transition, 'replace');
  assert.deepEqual(typesOf(frame.batches), [['turn-boundary', 'text'], ['text', 'usage']]);
});

test('a truncation whose read fails owes a replace that still takes the caller capture mode', () => {
  const { state, fs } = scriptedSource({ content: line(ORIGIN) + line(FIRST_CALL) });
  const driver = createClaudeCodeSourceDriver({ sourceLocator: '/fake', ...fs });
  assert.equal(driver.advance().transition, 'replace');

  // The truncation fires on the advance whose read then fails, so neither trigger can fire again: the
  // cursor is already back at the start and the inode never changed. The two advances pass different
  // modes, so the frame's mode names which one an identity-change rebuild retains.
  state.content = line(userMessage({ uuid: 'w1', text: 'shorter', timestamp: ts(7) }));
  state.failReadsAt = new Set([2]);
  assert.equal(driver.advance({ captureMode: 'replay' }), null);

  const frame = driver.advance({ captureMode: 'live' });

  assert.equal(frame.transition, 'replace', 'the owed rebuild survives the failed advance');
  assert.equal(frame.captureMode, 'live', 'an identity-change rebuild owes no mode of its own');
  assert.equal(frame.sourceLocator, '/fake');
  assert.deepEqual(typesOf(frame.batches), [['turn-boundary', 'text']]);
  assert.equal(frame.batches[0][0].sourceEntryId, 'w1');
});

test('a rewind whose whole-Source read fails owes a replace that still reconstructs in replay mode', () => {
  const { state, fs } = scriptedSource({ content: line(ORIGIN) + line(FIRST_CALL) });
  const driver = createClaudeCodeSourceDriver({ sourceLocator: '/fake', ...fs });
  assert.equal(driver.advance().transition, 'replace');

  // Read two is the increment that reveals the stale branch; read three is the reconstruction it needs.
  state.content += line(usageRow({
    uuid: 'a2', parentUuid: 'u1', messageId: 'msg_2', timestamp: ts(3), text: 'redone', cacheRead: 120,
  }));
  state.failReadsAt = new Set([3]);
  assert.throws(() => driver.advance(), /EIO/);

  state.failReadsAt = new Set();
  const frame = driver.advance({ captureMode: 'live' });

  assert.equal(frame.transition, 'replace', 'the owed rebuild survives the failed reconstruction');
  assert.equal(frame.captureMode, 'replay',
    'the frame that finally carries already-written rows is not labelled live capture');
  assert.deepEqual(frame.batches.map(batch => batch[0].sourceOrdinal), [1, 3]);
});

test('close failure throws and prevents later Source reads', () => {
  const { state, calls, fs } = scriptedSource({ content: line(ORIGIN) });
  state.closeError = new Error('EBADF');
  const driver = createClaudeCodeSourceDriver({ sourceLocator: '/fake', ...fs });

  assert.throws(() => driver.advance(), /EBADF/);
  const readsAfterFailure = calls.read;

  assert.throws(() => driver.advance(), /EBADF/);
  assert.equal(calls.read, readsAfterFailure, 'no Source read follows a close failure');
});

// --- No lane ---

test('the frames of the Claude Code driver, replace and append alike, state no lane: only the DSH Source has entries to carry', () => {
  const path = newSource([ORIGIN, FIRST_CALL]);
  const driver = createClaudeCodeSourceDriver({ sourceLocator: path });
  const first = driver.advance();
  appendFileSync(path, line(usageRow({ uuid: 'a2', parentUuid: 'a1', messageId: 'msg_2', timestamp: ts(3) })));
  const next = driver.advance();

  assert.deepEqual([first.transition, next.transition], ['replace', 'append']);
  assert.equal('lane' in first, false);
  assert.equal('lane' in next, false);
});

test('an advance that brings only facts of the log still makes a frame, whose batches hold none', () => {
  const path = newSource([ORIGIN, FIRST_CALL]);
  const driver = createClaudeCodeSourceDriver({ sourceLocator: path });
  driver.advance();
  const record = recordOf(WALLET_ALERT_RECORD, { epoch: 0, lap: 1, lamp: 'amber' });
  appendFileSync(path, line(recordRow({ uuid: 'x1', parentUuid: 'a1', data: record, timestamp: ts(3) })));

  const frame = driver.advance();

  assert.equal(frame.transition, 'append');
  assert.deepEqual(frame.batches, []);
  assert.deepEqual(frame.facts.map(({ type, sourceOrdinal }) => [type, sourceOrdinal]), [[SW_RECORD, 3]]);
});
