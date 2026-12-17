// The text of the pruned lines a settlement shows a recall read back: the monitor access's `settlementPruned` and the owner-only route over it.
// The settlement names a row of `activity.pruned` by its carrier and the place of the file in that carrier's pruned record; the access confirms the row at the cut the answer named and answers the lines from the record in the log, never from the disk. A log is built to the shapes DSH writes (`test/helpers/dsh-events.js`).
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { nodeWorkingTree } from '../dsh/src/composition.js';
import { createRpcHandler } from '../dsh/src/rpc.js';
import { prunedRecordOf } from '../lib/inner-seal/carrier-data.js';
import { disksTouchedBy } from './helpers/dsh-disk.js';
import { skillResult } from './helpers/dsh-events.js';
import {
  PRUNED_CARRIER, PRUNED_FILE, REPO, SESSION, accessOver, clear, fileRead, opening, pricedSeal, prunedCarrier, readCall, rereadStep, stepOf,
} from './helpers/dsh-settlement.js';

const OWNER = { principal: { kind: 'owner' } };
const BLANKS = [[2, 'beta'], [3, ''], [4, ''], [5, ''], [6, 'gamma']];
const refused = (code, message) => ({ ok: false, error: { code, message, details: {} } });
const NOT_READ_BACK = refused('inner_monitor_not_recalled', 'The pruned file is not one a recall read back in this settlement at this cut.');
const askedAs = (handler, peer, body) => handler('inner-monitor/settlement/pruned', { sessionId: SESSION, ...body }, new AbortController().signal, peer);

// The segment of a seal that pruned lines of `PRUNED_FILE`, one step after it that reads `lines` back, and the pruned row it makes, as the access at the cut of the segment's end names it; `records` are the Attribution Records of its calls.
async function settled({ carrier = PRUNED_CARRIER, lines } = {}) {
  const { sealed, events } = opening({ carrier });
  const recall = rereadStep({ turn: 2, step: 1, calls: [fileRead('a', PRUNED_FILE)], lines });
  const log = [...events, ...recall.events];
  const { records } = recall;
  const { activity, cut } = await accessOver(log, { records }).currentSettlement(SESSION);
  return { sealed, recall, log, records, cut, row: activity.pruned?.[0] };
}
const addressOf = ({ cut, row }) => ({ ...cut, carrier: row.carrier, file: row.index });

test('the lines of a row are answered from the pruned record of its carrier, the lines its dots read back, with the number each had in the file and the tier the record gives the file', async () => {
  const { sealed, log, records, cut, row } = await settled({ carrier: prunedCarrier({ files: [{ path: PRUNED_FILE, tier: 'B', lines: BLANKS }] }), lines: [[4, ''], [6, 'gamma']] });

  assert.deepEqual(row.lines, [3, 6], 'precondition: the row reads the lowest blank line and the gamma line');
  assert.deepEqual(await accessOver(log, { records }).settlementPruned(SESSION, addressOf({ cut, row })), {
    carrier: sealed.carrier.seq, file: 0, path: PRUNED_FILE, tier: 'B', lines: [{ number: 3, text: '' }, { number: 6, text: 'gamma' }],
  });
});

test('the text is the record\'s and the disk is not read: the file at the key is absent, so a read of it that is not caught fails the answer, and one that is caught is seen, whatever is done with what it gives', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'sw-pruned-')));
  const path = join(root, 'a.js');
  const lines = [[2, 'beta'], [3, 'gamma']];
  const { sealed, events } = opening({ carrier: { changes: PRUNED_CARRIER.changes, data: { pruned: prunedRecordOf({ files: [{ path, tier: 'S', lines }], skills: [] }) } } });
  const recall = rereadStep({ turn: 2, step: 1, calls: [fileRead('a', path)], windows: { a: { path, lines } } });
  const log = [...events, ...recall.events];
  const access = accessOver(log, { records: recall.records });
  const { cut, activity } = await access.currentSettlement(SESSION);

  assert.deepEqual(activity.pruned.map(row => row.path), [path], 'precondition: the read is a recall of that key');
  assert.notDeepEqual(await disksTouchedBy(async () => { nodeWorkingTree().readText(path); }), [], 'precondition: a read of the absent file through the Working Tree, which answers null, is seen');
  let answer;
  assert.deepEqual(await disksTouchedBy(async () => { answer = await access.settlementPruned(SESSION, { ...cut, carrier: sealed.carrier.seq, file: 0 }); }), []);
  assert.deepEqual(answer, {
    carrier: sealed.carrier.seq, file: 0, path, tier: 'S', lines: [{ number: 2, text: 'beta' }, { number: 3, text: 'gamma' }],
  });
});

test('the same cut answers alike whether the segment is still open or a clear has cut it off, and the log running on changes no answer of a row it already had', async () => {
  const first = opening({ carrier: prunedCarrier({ files: [{ path: PRUNED_FILE, tier: 'S', lines: BLANKS }] }) });
  const recall = rereadStep({ turn: 2, step: 1, calls: [fileRead('a', PRUNED_FILE)], lines: [[3, '']] });
  const open = [...first.events, ...recall.events];
  const cleared = clear('amber-falcon', { from: first.ask, to: recall.request });
  const closed = [...open, ...cleared.events];
  const later = rereadStep({ turn: 2, step: 2, calls: [fileRead('b', PRUNED_FILE)], lines: [[2, 'beta'], [3, ''], [4, '']] });
  const grown = [...open, ...later.events];
  const records = recall.records;
  const grownRecords = { ...records, ...later.records };

  const current = await accessOver(open, { records }).currentSettlement(SESSION);
  const history = await accessOver(closed, { records }).settlement(SESSION, cleared.payload.seq);
  const address = { ...current.cut, carrier: first.sealed.carrier.seq, file: 0 };
  const expected = { carrier: address.carrier, file: 0, path: PRUNED_FILE, tier: 'S', lines: [{ number: 3, text: '' }] };

  assert.deepEqual(history.cut, current.cut, 'precondition: both read the segment up to its last event');
  assert.deepEqual(await accessOver(open, { records }).settlementPruned(SESSION, address), expected);
  assert.deepEqual(await accessOver(closed, { records }).settlementPruned(SESSION, address), expected);
  assert.deepEqual(await accessOver(closed, { records, held: true }).settlementPruned(SESSION, address), expected, 'a held session answers as a stored one');
  assert.deepEqual(await accessOver(grown, { records: grownRecords }).settlementPruned(SESSION, address), expected, 'a read that came after the cut adds no line to it');
  const wider = (await accessOver(grown, { records: grownRecords }).currentSettlement(SESSION)).cut;
  assert.deepEqual((await accessOver(grown, { records: grownRecords }).settlementPruned(SESSION, { ...address, ...wider })).lines.map(({ number }) => number), [2, 3, 4], 'the later cut does');
});

test('a row the cut does not confirm is not a target: after the cut, of another segment, of a carrier that is no seal, and of a file of the record that no recall read', async () => {
  const first = opening({ carrier: prunedCarrier({ files: [{ path: PRUNED_FILE, tier: 'S', lines: BLANKS }, { path: `${REPO}/b.js`, tier: 'S', lines: [[2, 'other']] }] }) });
  const reread = rereadStep({ turn: 2, step: 1, calls: [fileRead('a', PRUNED_FILE)], lines: [[2, 'beta']] });
  const access = accessOver([...first.events, ...reread.events], { records: reread.records });
  const { cut, activity } = await access.currentSettlement(SESSION);
  const carrier = first.sealed.carrier.seq;
  const notTarget = { kind: 'not_target' };

  assert.deepEqual(activity.pruned.map(({ kind, index }) => [kind, index]), [['file', 0]], 'precondition: the first file is read back and the second is not');
  assert.deepEqual((await access.settlementPruned(SESSION, { ...cut, carrier, file: 0 })).lines, [{ number: 2, text: 'beta' }]);
  assert.deepEqual(await access.settlementPruned(SESSION, { ...cut, carrier, file: 1 }), notTarget, 'a file of the record that no read read back');
  assert.deepEqual(await access.settlementPruned(SESSION, { ...cut, carrier, file: 2 }), notTarget, 'a place the record does not have');
  assert.deepEqual(await access.settlementPruned(SESSION, { ...cut, carrier: first.ask.seq, file: 0 }), notTarget, 'an event that is no carrier');
  assert.deepEqual(await access.settlementPruned(SESSION, { ...cut, carrier: carrier + 1, file: 0 }), notTarget, 'an event that is another');
  assert.deepEqual(await access.settlementPruned(SESSION, { ...cut, segment: cut.segment + 1, carrier, file: 0 }), notTarget, 'another segment');
  assert.deepEqual(await access.settlementPruned(SESSION, { ...cut, through: reread.request.seq - 1, carrier, file: 0 }), notTarget, 'a cut before the read');
  assert.equal(await access.settlementPruned('s-elsewhere', { ...cut, carrier, file: 0 }), undefined, 'a session the host holds none of');
});

test('a skill row has no lines to answer: its place among the skills of the record is no place among the files', async () => {
  const first = opening({ carrier: prunedCarrier({ files: [{ path: PRUNED_FILE, tier: 'S', lines: BLANKS }], skills: [{ name: 'tidy' }] }) });
  const skill = stepOf({ turn: 2, step: 1, calls: [{ id: 's', name: 'skill', arguments: JSON.stringify({ name: 'tidy' }) }], answerOf: ({ id }) => skillResult({ callId: id, turn: 2, step: 1 }) });
  const access = accessOver([...first.events, ...skill.events]);
  const { cut, activity } = await access.currentSettlement(SESSION);

  assert.deepEqual(activity.pruned.map(({ kind, index }) => [kind, index]), [['skill', 0]], 'precondition: the skill is read back at place 0, the file at the same place is not');
  assert.deepEqual(await access.settlementPruned(SESSION, { ...cut, carrier: first.sealed.carrier.seq, file: 0 }), { kind: 'not_target' });
});

test('the line a later seal pruned again is the later seal\'s to answer, and the first seal\'s row answers the lines it still holds', async () => {
  const first = opening({ carrier: PRUNED_CARRIER });
  const early = rereadStep({ turn: 2, step: 1, calls: [fileRead('a', PRUNED_FILE)], lines: [[2, 'beta']] });
  const plain = stepOf({ turn: 2, step: 2, text: 'between' });
  const second = pricedSeal([...early.events, ...plain.events], 2, { carrier: prunedCarrier({ files: [{ path: PRUNED_FILE, tier: 'A', lines: [[4, 'beta'], [5, 'delta']] }], write: [] }) });
  const after = rereadStep({ turn: 3, step: 1, calls: [fileRead('b', PRUNED_FILE)], lines: [[2, 'beta'], [3, 'gamma'], [5, 'delta']] });
  const access = accessOver([...first.events, ...early.events, ...plain.events, ...second.events, ...after.events], { records: { ...early.records, ...after.records } });
  const { cut } = await access.currentSettlement(SESSION);

  assert.deepEqual(await access.settlementPruned(SESSION, { ...cut, carrier: first.sealed.carrier.seq, file: 0 }), {
    carrier: first.sealed.carrier.seq, file: 0, path: PRUNED_FILE, tier: 'S', lines: [{ number: 2, text: 'beta' }, { number: 3, text: 'gamma' }],
  });
  assert.deepEqual(await access.settlementPruned(SESSION, { ...cut, carrier: second.carrier.seq, file: 0 }), {
    carrier: second.carrier.seq, file: 0, path: PRUNED_FILE, tier: 'A', lines: [{ number: 4, text: 'beta' }, { number: 5, text: 'delta' }],
  });
});

// ── The route ────────────────────────────────────────────────────────────────

async function routed() {
  const { sealed, log, records, cut, row } = await settled({ lines: [[3, 'gamma']] });
  const reads = [];
  const access = accessOver(log, { records });
  const spy = { ...access, settlementPruned: (...args) => { reads.push(args); return access.settlementPruned(...args); } };
  return { sealed, cut, row, reads, handler: createRpcHandler({ innerMonitor: () => spy }), body: addressOf({ cut, row }) };
}

test('the owner reads the lines of a row at the cut an answer named, and the closed answer of a row the cut does not confirm is the failure that says so', async () => {
  const { sealed, body, handler } = await routed();

  assert.deepEqual(await askedAs(handler, OWNER, body), {
    ok: true, value: { carrier: sealed.carrier.seq, file: 0, path: PRUNED_FILE, tier: 'S', lines: [{ number: 3, text: 'gamma' }] },
  });
  assert.deepEqual(await askedAs(handler, OWNER, { ...body, file: 1 }), NOT_READ_BACK);
  assert.deepEqual(await askedAs(handler, OWNER, { ...body, through: 0 }), NOT_READ_BACK);
});

test('only the owner reads them and the access is not consulted for any other peer: another kind, none, and a peer that carries its kind outside the principal', async () => {
  const { reads, body, handler } = await routed();
  const forbidden = refused('forbidden', 'Only the owner of this host can read the pruned lines a recall read back.');

  for (const peer of [{ principal: { kind: 'operator' } }, { principal: { kind: 'guest' } }, { kind: 'owner' }, { principal: {} }, null, undefined]) {
    assert.deepEqual(await askedAs(handler, peer, body), forbidden, JSON.stringify(peer));
    assert.deepEqual(await askedAs(handler, peer, undefined), forbidden, 'the peer is checked before the body');
    for (const payload of [undefined, null, {}, { sessionId: 7 }]) assert.deepEqual(await handler('inner-monitor/settlement/pruned', payload, undefined, peer), forbidden, `before the session is named: ${JSON.stringify(payload)}`);
  }
  assert.deepEqual(reads, []);
});

test('the body names a session, the cut, the carrier and the file, each an address, and the access is not consulted for a body that does not', async () => {
  const { reads, body, handler } = await routed();
  const invalid = refused('invalid_body', 'Body must contain { sessionId: string, segment: non-negative integer, through: non-negative integer, carrier: non-negative integer, file: non-negative integer }');

  assert.deepEqual(await handler('inner-monitor/settlement/pruned', undefined, undefined, OWNER), refused('invalid_body', 'Body must contain { sessionId: string }'));
  for (const name of ['segment', 'through', 'carrier', 'file']) {
    for (const value of [undefined, null, '1', -1, 1.5, Number.NaN, true]) {
      assert.deepEqual(await askedAs(handler, OWNER, { ...body, [name]: value }), invalid, `${name} ${String(value)}`);
    }
  }
  assert.deepEqual(reads, []);
  assert.deepEqual(await handler('inner-monitor/settlement/pruned', { ...body, sessionId: 's-elsewhere' }, undefined, OWNER), refused('inner_monitor_unavailable', 'The inner compaction monitor is not available in this host.'));
});

test('a failed read of the log is a read failure with one line under the session, never lines', async (t) => {
  const written = [];
  t.mock.method(console, 'error', (...args) => { written.push(args.map(String).join(' ')); });
  const failing = { settlementPruned: async () => { throw new Error('the stored log is corrupt'); } };
  const handler = createRpcHandler({ innerMonitor: () => failing });

  assert.deepEqual(await askedAs(handler, OWNER, { segment: 0, through: 1, carrier: 2, file: 0 }), refused('inner_monitor_read_failed', 'the stored log is corrupt'));
  assert.deepEqual(written, [`${SESSION} [dsh-host] inner_monitor_read_failed: the stored log is corrupt`]);
});

test('a carrier whose seal pruned a file that no recall read back has no row to answer', async () => {
  const { ask, events } = opening({ carrier: PRUNED_CARRIER });
  const event = stepOf({ turn: 2, step: 1, calls: [readCall('a', ask.seq)] });
  const access = accessOver([...events, ...event.events]);
  const { cut, activity } = await access.currentSettlement(SESSION);

  assert.equal(activity.pruned, undefined, 'precondition: no pruned line was read back');
  assert.deepEqual(await access.settlementPruned(SESSION, { ...cut, carrier: events.find(each => each.surfaceOp?.op === 'replace').seq, file: 0 }), { kind: 'not_target' });
});
