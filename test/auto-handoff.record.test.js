// The neutral SW Record (`lib/auto-handoff/record.js`): its names, its version and the check of its `data`, which every carrier's reader and every writer of the handoff policy share.
import test from 'node:test';
import assert from 'node:assert/strict';

import { CALL_RECORD, LAMP_ZONES, RECORD_VERSION, WALLET_ALERT_RECORD, isRecord, recordOf } from '../lib/auto-handoff/record.js';

const ALERT = { epoch: 0, lap: 1, lamp: 'green' };
const VERDICT = { purpose: 'handoff-gate', gateVerdict: { alertSeq: 1, decision: 'HANDOFF' } };

test('the names, the version and the lamp zones are what the carriers store', () => {
  assert.equal(WALLET_ALERT_RECORD, 'wallet-alert');
  assert.equal(CALL_RECORD, 'call');
  assert.equal(RECORD_VERSION, 1);
  assert.deepEqual(LAMP_ZONES, ['white', 'green', 'amber', 'red']);
});

test('a record is its name, the version and its data, whatever the data holds beside what the policy reads', () => {
  assert.deepEqual(recordOf(WALLET_ALERT_RECORD, ALERT), { name: 'wallet-alert', v: 1, data: ALERT });
  for (const record of [recordOf(WALLET_ALERT_RECORD, ALERT), recordOf(WALLET_ALERT_RECORD, { ...ALERT, L: 3, calls: 5 }), recordOf(CALL_RECORD, VERDICT)]) {
    assert.equal(isRecord(record), true, JSON.stringify(record));
  }
  for (const lamp of LAMP_ZONES) assert.equal(isRecord(recordOf(WALLET_ALERT_RECORD, { ...ALERT, lamp })), true, lamp);
  for (const decision of ['CONTINUE', 'HANDOFF']) assert.equal(isRecord(recordOf(CALL_RECORD, { ...VERDICT, gateVerdict: { alertSeq: 7, decision } })), true, decision);
});

test('a call is a record only as the gate\'s call with the verdict it settled to: no other purpose, and no gate call without its verdict', () => {
  assert.equal(isRecord(recordOf(CALL_RECORD, { purpose: 'handoff-gate' })), false, 'the gate\'s purpose with no verdict');
  assert.equal(isRecord(recordOf(CALL_RECORD, { purpose: 'bucket-score' })), false, 'a purpose with no verdict');
  assert.equal(isRecord(recordOf(CALL_RECORD, { purpose: 'a-purpose-no-reader-has' })), false, 'a purpose that is none the table knows');
  assert.equal(isRecord(recordOf(CALL_RECORD, { purpose: 'bucket-score', gateVerdict: VERDICT.gateVerdict })), false, 'a verdict only the gate\'s purpose can state');
});

test('a name the table does not name is refused, though it is an inherited member of an object', () => {
  for (const name of ['wallet', 'calls', 'constructor', 'toString', '__proto__', '', undefined, 1]) {
    assert.equal(isRecord({ name, v: RECORD_VERSION, data: ALERT }), false, String(name));
  }
});

test('a name that is no text is refused, whatever text it converts to, and refusing it throws nothing', () => {
  const names = {
    'a list of the name': [WALLET_ALERT_RECORD],
    'an object that converts to the name': { toString: () => WALLET_ALERT_RECORD },
    'an object with no prototype': Object.create(null),
    'an object that cannot be converted': { toString() { throw new Error('no text'); } },
    'a symbol': Symbol(WALLET_ALERT_RECORD),
  };
  for (const [label, name] of Object.entries(names)) assert.equal(isRecord({ name, v: RECORD_VERSION, data: ALERT }), false, label);
});

test('a version other than the one the policy reads is refused, whichever type it is', () => {
  for (const v of [0, 2, '1', 1.5, null, undefined]) {
    assert.equal(isRecord({ name: WALLET_ALERT_RECORD, v, data: ALERT }), false, String(v));
    assert.equal(isRecord({ name: CALL_RECORD, v, data: VERDICT }), false, String(v));
  }
});

test('data that is no object is refused, whatever the name', () => {
  for (const data of [null, undefined, [], 'x', 1, true]) {
    assert.equal(isRecord({ name: WALLET_ALERT_RECORD, v: RECORD_VERSION, data }), false, String(data));
    assert.equal(isRecord({ name: CALL_RECORD, v: RECORD_VERSION, data }), false, String(data));
  }
  assert.equal(isRecord(null), false);
  assert.equal(isRecord('wallet-alert'), false);
});

test('a wallet reminder states the epoch it fired in, a positive lap and a lamp zone', () => {
  const refused = {
    'no epoch': { ...ALERT, epoch: undefined },
    'a negative epoch': { ...ALERT, epoch: -1 },
    'a fractional epoch': { ...ALERT, epoch: 0.5 },
    'a text epoch': { ...ALERT, epoch: '0' },
    'lap zero': { ...ALERT, lap: 0 },
    'a negative lap': { ...ALERT, lap: -1 },
    'a fractional lap': { ...ALERT, lap: 1.5 },
    'no lap': { ...ALERT, lap: undefined },
    'a lamp that is no zone': { ...ALERT, lamp: 'blue' },
    'no lamp': { ...ALERT, lamp: undefined },
  };
  for (const [label, data] of Object.entries(refused)) assert.equal(isRecord(recordOf(WALLET_ALERT_RECORD, data)), false, label);
});

test('a call states the gate\'s purpose and the reminder its verdict answers with one of the two decisions', () => {
  const refused = {
    'no purpose': { gateVerdict: VERDICT.gateVerdict },
    'a purpose that is no text': { purpose: 1, gateVerdict: VERDICT.gateVerdict },
    'no verdict': { purpose: VERDICT.purpose },
    'a verdict that is no object': { ...VERDICT, gateVerdict: 'HANDOFF' },
    'a verdict with no reminder': { ...VERDICT, gateVerdict: { decision: 'HANDOFF' } },
    'a verdict of a negative reminder': { ...VERDICT, gateVerdict: { alertSeq: -1, decision: 'HANDOFF' } },
    'a verdict of a fractional reminder': { ...VERDICT, gateVerdict: { alertSeq: 0.5, decision: 'HANDOFF' } },
    'a verdict with a decision that is none of the two': { ...VERDICT, gateVerdict: { alertSeq: 1, decision: 'MAYBE' } },
    'a verdict with no decision': { ...VERDICT, gateVerdict: { alertSeq: 1 } },
    'a null verdict': { ...VERDICT, gateVerdict: null },
  };
  for (const [label, data] of Object.entries(refused)) assert.equal(isRecord(recordOf(CALL_RECORD, data)), false, label);
});
