// test/member-rows.test.js — the rows a lineage member holds (`lib/member-rows.js`): the last epoch-boundary opens them, the
// first handoff frame after it ends them (its own row not held), and a historical member reads its log only to its
// `createdAt`. The function is pure over normalized observations, so each case hands it the observations a reducer gives.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  HANDOFF_FRAME, REPLAY_FRAME, holdsRow, isHandoffFrameCall, memberRowInterval,
} from '../lib/member-rows.js';

const text = (sourceOrdinal, timestamp = sourceOrdinal * 10) => ({ type: 'text', role: 'assistant', sourceOrdinal, timestamp });
const boundary = (sourceOrdinal, timestamp = sourceOrdinal * 10) => ({ type: 'epoch-boundary', sourceOrdinal, timestamp });
const frame = (sourceOrdinal, timestamp = sourceOrdinal * 10) => ({ type: 'tool-use', frame: HANDOFF_FRAME, sourceOrdinal, timestamp });

describe('where the rows of a member begin', () => {
  test('a log with no epoch-boundary is held from its start', () => {
    assert.deepEqual(memberRowInterval([text(1), text(2)]), { from: -Infinity, to: Infinity });
  });

  test('the last epoch-boundary opens the member, and a handoff frame before it is the earlier Epoch\'s', () => {
    const observations = [text(1), frame(2), boundary(3), text(4), boundary(5), text(6)];
    assert.deepEqual(memberRowInterval(observations), { from: 5, to: Infinity });
  });

  test('the row of the boundary is held, with whatever else it wrote', () => {
    const observations = [text(1), boundary(2), text(2), text(3)];
    assert.equal(holdsRow(memberRowInterval(observations), 2), true);
    assert.equal(holdsRow(memberRowInterval(observations), 1), false);
  });
});

describe('where the rows of a member end', () => {
  test('the first handoff frame after the boundary ends them, and its own row is not held', () => {
    const observations = [boundary(1), text(2), text(3), frame(4), text(5), frame(6)];
    const interval = memberRowInterval(observations);
    assert.deepEqual(interval, { from: 1, to: 3 });
    assert.equal(holdsRow(interval, 3), true);
    assert.equal(holdsRow(interval, 4), false);
  });

  test('a replay frame ends nothing', () => {
    const replayed = { type: 'tool-use', frame: REPLAY_FRAME, sourceOrdinal: 2, timestamp: 20 };
    assert.deepEqual(memberRowInterval([text(1), replayed, text(3)]), { from: -Infinity, to: Infinity });
  });

  test('a log with no handoff frame is held to its end', () => {
    assert.equal(memberRowInterval([boundary(1), text(2), text(9)]).to, Infinity);
  });

  test('every observation of the frame\'s row is outside, those written after it on the row included', () => {
    const observations = [text(1), text(2), frame(3), text(3), text(4)];
    assert.equal(memberRowInterval(observations).to, 2);
  });
});

describe('a historical member', () => {
  test('reads its log only to its createdAt, so rows written after it are not held and no later member\'s frame is borrowed', () => {
    const observations = [boundary(1), text(2), text(3), text(4), frame(5)];
    assert.deepEqual(memberRowInterval(observations, { createdAt: 30 }), { from: 1, to: 3 });
  });

  test('a frame inside the prefix still ends it earlier than createdAt does', () => {
    const observations = [boundary(1), text(2), frame(3), text(4), text(5)];
    assert.equal(memberRowInterval(observations, { createdAt: 40 }).to, 2);
  });

  test('an epoch-boundary after createdAt is not where it begins, and one at it is', () => {
    const observations = [boundary(1), text(2), boundary(4), text(5)];
    assert.equal(memberRowInterval(observations, { createdAt: 30 }).from, 1);
    assert.equal(memberRowInterval(observations, { createdAt: 40 }).from, 4);
  });

  test('a log read to its end by createdAt has no row after the last one it holds', () => {
    assert.deepEqual(memberRowInterval([text(1), text(2)], { createdAt: 1_000 }), { from: -Infinity, to: Infinity });
  });

  test('an observation with no time is no cut', () => {
    const observations = [text(1), { type: 'text', sourceOrdinal: 2, timestamp: null }, text(3)];
    assert.equal(memberRowInterval(observations, { createdAt: 25 }).to, 2);
  });
});

describe('the name of a call that begins a handoff', () => {
  test('is the bare tool name or the MCP-qualified one, for the skeleton and the preparation alike', () => {
    for (const name of ['get_turn_skeleton', 'prepare_handoff', 'mcp__plugin_session-watcher_session-watcher__get_turn_skeleton', 'mcp__session-watcher__prepare_handoff']) {
      assert.equal(isHandoffFrameCall(name), true, name);
    }
    for (const name of ['submit_turn_notes', 'load_handoff', 'read', 'prepare_handoff_all']) assert.equal(isHandoffFrameCall(name), false, name);
  });
});
