// The read overlap record (`lib/inner-seal/read-overlap-record.js`): what the read guard writes for a read that returned mostly lines the context already holds, and what its reader accepts.
import test from 'node:test';
import assert from 'node:assert/strict';

import { isReadOverlapRecord, READ_OVERLAP_RECORD_NAME, readOverlapRecordOf } from '../lib/inner-seal/read-overlap-record.js';
import { READ_BLOCK_RECORD_NAME, isReadBlockRecord } from '../lib/inner-seal/read-block-record.js';

const CALL = { turn: 2, step: 1, callId: 'call-3' };

test('the record the writer builds is the one the reader accepts, and holds the call alone', () => {
  const record = readOverlapRecordOf({ ...CALL, path: 'src/a.js', first: 1, last: 9, text: 'file text that must not be kept' });
  assert.deepEqual(record, { v: 1, ...CALL });
  assert.ok(isReadOverlapRecord(record));
  assert.notEqual(READ_OVERLAP_RECORD_NAME, READ_BLOCK_RECORD_NAME);
});

test('a record of another version or shape is no read overlap record, and a read block record is none either', () => {
  const record = readOverlapRecordOf(CALL);
  for (const broken of [
    { ...record, v: 2 }, { ...record, turn: -1 }, { ...record, step: 1.5 }, { ...record, callId: '' }, { ...record, callId: 7 },
    { v: 1, turn: 1, step: 1 }, null, [], 'record',
  ]) assert.equal(isReadOverlapRecord(broken), false, JSON.stringify(broken));
  assert.equal(isReadOverlapRecord({ ...record, path: 'a.js', first: 1, last: 2 }), true, 'a field the reader does not know is ignored');
  assert.equal(isReadBlockRecord(record), false);
});
