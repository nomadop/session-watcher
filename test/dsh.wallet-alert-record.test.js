// A wallet reminder's record keeps the position of the sample that fired it, not the status of the frame that delivered it: a frame of several samples whose tail sits in another lamp zone still writes the zone of the firing sample.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { lampZone } from '../lib/bill-regret.js';
import { walletAlertRecordOf } from '../lib/auto-handoff/record.js';
import { walletAlertPayloadOf } from '../lib/harness/dsh/wallet-alert-record.js';
import { advanceRateLampToCurrent, _resetRateLampManagerForTest } from '../lib/rate-lamp-manager.js';
import { closeStoreGlobal, initStore } from '../lib/store.js';

const SID = 'sid-alert-record';

let dir;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sw-alert-record-'));
  initStore(join(dir, 'test.sqlite'));
  _resetRateLampManagerForTest();
});
afterEach(() => {
  _resetRateLampManagerForTest();
  closeStoreGlobal();
  rmSync(dir, { recursive: true, force: true });
});

const MF = 0.3;
const GREEN = { u: 1.2, br: 0.006, mf: MF, bDefault: 250000 };
const RED = { u: 3, br: 0.9, mf: MF, bDefault: 250000 };
const sample = (seq, deltaW, position, L) => ({ seq, reliable: true, deltaW, mf: MF, L_read: L, turnSeq: 1, position });

function frameSource({ foldedSeq, samples = [], tail }) {
  return {
    lockWalletCadence: () => ({ scale: 1, diagnostics: [] }),
    readRateLampFrame: sinceFoldedSeq => ({
      status: { reliable: true, C_RATIO: 10, B_default: 250000, bDefault: 250000, mf: MF, ...tail },
      progress: { segment: 0, measuredCalls: samples.length, sinceFoldedSeq },
      samples,
      turnSeq: 1,
      foldedCallSeq: foldedSeq,
      streamRevision: 1,
    }),
  };
}

test('a frame whose first sample fires a reminder and whose tail sits in another lamp zone writes the zone of the firing sample', () => {
  advanceRateLampToCurrent(frameSource({ foldedSeq: 1, tail: GREEN }), SID);
  const { fired } = advanceRateLampToCurrent(frameSource({
    foldedSeq: 3, tail: RED, samples: [sample(2, 50, GREEN, 300_000), sample(3, 0.001, RED, 310_000)],
  }), SID);
  assert.equal(fired.length, 1, 'the one reminder of the frame');
  assert.equal(fired[0].event.seq, 2, 'the first sample fired it');
  assert.notEqual(lampZone(RED.br, RED), lampZone(GREEN.br, GREEN), 'precondition: the frame tail reads another zone');
  const data = { epoch: 0, lap: fired[0].event.billCount, lamp: lampZone(GREEN.br, GREEN), L: 300_000, bDefault: GREEN.bDefault, u: GREEN.u, br: GREEN.br };
  assert.deepEqual(walletAlertRecordOf(fired[0]), { name: 'wallet-alert', v: 1, data });
  assert.deepEqual(walletAlertPayloadOf(walletAlertRecordOf(fired[0])), { v: 1, ...data });
});

test('the plugin record a reminder is carried by is the bytes the log has always held: its version first, then the epoch of its own sample, and the calls of its epoch where the sample counted them', () => {
  const reminder = { event: { billCount: 3 }, segment: 2, sample: { L_read: 300_000, epochCalls: 5, position: { u: 1.2, br: 0.4, mf: 0.3, bDefault: 250_000 } } };
  const bytes = reminder => JSON.stringify(walletAlertPayloadOf(walletAlertRecordOf(reminder)));
  assert.equal(bytes(reminder), '{"v":1,"epoch":2,"lap":3,"lamp":"red","L":300000,"bDefault":250000,"u":1.2,"br":0.4,"calls":5}');
  assert.equal(bytes({ ...reminder, sample: { ...reminder.sample, epochCalls: undefined } }), '{"v":1,"epoch":2,"lap":3,"lamp":"red","L":300000,"bDefault":250000,"u":1.2,"br":0.4}');
});
