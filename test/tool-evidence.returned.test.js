// What a call returned of files, read off its Attribution Record (`returnedOf` of `lib/tool-evidence.js`): the fingerprints of the file lines on the output side, and whether the call sent file lines too.
import test from 'node:test';
import assert from 'node:assert/strict';

import { fingerprintsOf } from '../lib/carrier-state-table.js';
import { readRecord, returnedOf } from '../lib/tool-evidence.js';
import { moved, recordOf, unprinted, vacated } from './helpers/attribution-records.js';

const A = '/repo/a.js';
const B = '/repo/b.js';

test('the fingerprint of each line a call returned, of each resource and in the order of its entries, where the call sent no line', () => {
  const record = recordOf({ read: [{ path: A, lines: ['one', 'two', 'one'] }, { path: B, lines: ['three'], first: 7 }] });

  assert.deepEqual(returnedOf(record), {
    wrote: false,
    reads: [{ path: A, fingerprints: fingerprintsOf(['one', 'two', 'one']) }, { path: B, fingerprints: fingerprintsOf(['three']) }],
  });
});

test('a moved entry and a vacated key are no line the call returned, and a line that has no fingerprint is returned as null', () => {
  const record = recordOf({ read: [{ path: A, lines: [vacated(), moved('shifted'), 'kept', unprinted('plain'), vacated()] }] });

  assert.deepEqual(returnedOf(record).reads, [{ path: A, fingerprints: [...fingerprintsOf(['kept']), null] }]);
});

test('a blank line the call returned is a line: it has the fingerprint the file read it with and its key is not vacated', () => {
  const record = recordOf({ read: [{ path: A, lines: ['', 'x'] }] });

  assert.deepEqual(returnedOf(record).reads, [{ path: A, fingerprints: fingerprintsOf(['', 'x']) }]);
});

test('a call that sent lines of a file wrote, whatever it returned, and one that sent none did not', () => {
  const sent = { path: A, lines: ['sent'] };
  const returned = { path: A, lines: ['back'] };

  assert.equal(returnedOf(recordOf({ read: [returned], write: [sent] })).wrote, true);
  assert.deepEqual(returnedOf(recordOf({ read: [returned], write: [sent] })).reads, [{ path: A, fingerprints: fingerprintsOf(['back']) }], 'what it returned is still given');
  assert.deepEqual(returnedOf(recordOf({ write: [sent] })), { wrote: true, reads: [] }, 'a call that only sent');
  assert.equal(returnedOf(recordOf({ read: [returned] })).wrote, false);
});

test('no record and a record with no effect return nothing, and neither wrote', () => {
  assert.deepEqual(returnedOf(null), { wrote: false, reads: [] });
  assert.deepEqual(returnedOf(readRecord({ v: 1, effects: [], residual: null })), { wrote: false, reads: [] }, 'a valid record that attributed nothing');
});

test('a record read back from the store gives what the record made by the interpreter gives', () => {
  const record = recordOf({ read: [{ path: A, lines: ['x', moved('y'), unprinted('z')] }], write: [{ path: B, lines: ['w'] }] });

  assert.deepEqual(returnedOf(readRecord(JSON.parse(JSON.stringify(record)))), returnedOf(record));
  assert.deepEqual(returnedOf(record), { wrote: true, reads: [{ path: A, fingerprints: [...fingerprintsOf(['x']), null] }] });
});
