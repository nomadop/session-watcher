// The calibration clock across an inner seal, through the production seam: the watcher table over the DSH composition (real surface facts, the calls its Source qualifies under the inner mode, the clock's own reading taken on either side of each seal) fed an authored log whose carrier withdraws the calls it replaces, and `createBucketScore` judging at each step's start over the table's own `epochProgress`.
// A seal lowers the resources the watcher reads, and the file the model reads again afterwards raises them back: the rise is no growth the calibration has not judged (`CONTEXT.md` Resource Calibration). The clock's own rules for the seals it is given are `test/dsh.bucket-score.test.js` `The fall of an inner seal`; the table's record of them is `test/dsh.host.watcher-table.test.js`.
import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { BUCKET_SCORE_INNER_INTERVAL_CALLS, clockReadingOf } from '../lib/auto-handoff/calibration.js';
import { createBucketScore } from '../dsh/src/bucket-score.js';
import { composeWatcher } from '../dsh/src/composition.js';
import { createWatcherTable } from '../dsh/src/watcher-table.js';
import { closeStoreGlobal, getStore, initStore } from '../lib/store.js';
import { _resetRateLampManagerForTest } from '../lib/rate-lamp-manager.js';
import {
  assistantMessage, innerSealCarrier, sessionLog, stepEnd, stepStart, toolResult, turnEnd, turnStart, userMessage,
} from './helpers/dsh-events.js';
import { SURFACE_KIT } from './helpers/dsh-mode-kit.js';
import { editableTree, linesText, readResultText } from './helpers/attribution-fixtures.js';

const skip = SURFACE_KIT === null ? 'SW_DSH_CHECKOUT is unset' : false;

const SESSION = 's-rebound';
const file = (name, count) => ({ path: `/repo/src/${name}.js`, lines: Array.from({ length: count }, (_, index) => `export const ${name}${index + 1} = '${'x'.repeat(40)}';`) });
const SMALL = file('small', 1);
const MID = file('mid', 100);
const BIG = file('big', 200);
const DISK = Object.fromEntries([SMALL, MID, BIG].map(({ path, lines }) => [path, linesText(lines)]));

// The stock a step's request reports is the system's own, `DEAD_STOCK`, and what the files read before it hold; it is read as cache with the small write of the step's own turn.
const DEAD_STOCK = 900;
const usageOf = held => ({ inputTokens: 2, outputTokens: 20, cacheReadTokens: DEAD_STOCK + held, cacheWriteTokens: 100, totalTokens: DEAD_STOCK + held + 122 });
// What the files read before a step add to the stock its request reports, a little over what the Engine estimates of their lines.
const HELD_SMALL = 10;
const HELD_BIG = 4300;
const HELD_MID = 1700;

let dir;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sw-rebound-'));
  initStore(join(dir, 'store.sqlite'));
  _resetRateLampManagerForTest();
});

afterEach(() => {
  _resetRateLampManagerForTest();
  closeStoreGlobal();
  rmSync(dir, { recursive: true, force: true });
});

/**
 * A log of one turn made of `plan`: a step `{ held, read }` is one main call that reads the file `read` and reports a stock of `held` tokens over the dead; `{ idle: n, held }` is n steps that read the small file again; `{ seal: [step numbers] }` is the carrier that withdraws the events of those steps and states no file the context holds from then on.
 * @returns {object[]} the events
 */
function logOf(plan) {
  const events = [turnStart(), userMessage({ text: 'Work on the module.' })];
  const eventsOfStep = new Map();
  let step = 0;
  const call = ({ held, read }) => {
    step += 1;
    const id = `call_${step}`;
    const own = [
      stepStart({ step }),
      assistantMessage({ step, toolCalls: [{ id, name: 'read', arguments: JSON.stringify({ file_path: read.path }) }], usage: usageOf(held) }),
      toolResult({ step, callId: id, text: readResultText(read.path, read.lines) }),
      stepEnd({ step }),
    ];
    eventsOfStep.set(step, own);
    events.push(...own);
  };
  for (const part of plan) {
    if (part.seal !== undefined) {
      const own = part.seal.flatMap(member => eventsOfStep.get(member));
      // The range the carrier replaces on the surface runs from the first message of the first step to the last result of the last.
      events.push(innerSealCarrier({ sourceEventSeqs: own.map(event => event.seq), startSeq: own[1].seq, endSeq: own.at(-2).seq, slots: [{ seqs: [] }] }));
    } else if (part.idle !== undefined) for (let index = 0; index < part.idle; index += 1) call({ held: part.held, read: SMALL });
    else call(part);
  }
  events.push(turnEnd());
  return sessionLog(events);
}

/**
 * The start records of the calibration's attempts over a table fed `plan`'s log and judged before each step's start as the pre-step does, with the inner mode on.
 * @returns {Promise<{ asked: object[] }>}
 */
async function askedOver(plan) {
  const { workingTree } = editableTree(DISK);
  const table = createWatcherTable({
    readSession: async () => ({ session: {}, inheritedEventCount: 0, events: [] }),
    innerModeOn: () => true,
    surfaceKit: SURFACE_KIT,
    sealReading: clockReadingOf,
    compose: ({ sessionId, cwd, cacheTtl }) => composeWatcher({
      sessionId, cwd, cacheTtl, store: getStore(), turnNotesRoot: join(dir, 'turn-notes'), readSession: async () => ({ events: [] }), workingTree, surfaceKit: SURFACE_KIT,
    }),
  });
  const session = { id: SESSION, header: { cwd: '/repo' }, surface: { nodes: [] } };
  table.ensure(session);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(table.get(SESSION).state, 'live');
  const asked = [];
  const listener = createBucketScore({
    enabled: () => true,
    innerModeOn: () => true,
    progressOf: sessionId => table.epochProgress(sessionId),
    handoffView: target => table.handoffView(target),
    auxCall: async ({ start }) => { asked.push(start.score); return { outcome: 'applied', usage: null }; },
    kit: { errorChain: String },
    publish: () => {},
  });
  for (const event of logOf(plan)) {
    if (event.type === 'step/start') {
      await listener({ agent: { session }, signal: new AbortController().signal, modelSelection: undefined, messages: [] }, async () => ({ kind: 'enter', messages: [] }));
    }
    table.feed(SESSION, event);
  }
  table.dispose(SESSION);
  return { asked };
}

const INTERVAL = BUCKET_SCORE_INNER_INTERVAL_CALLS;

test('the files the model reads again after an inner seal are no growth: the calibration the big file\'s read asked comes once and the next at the interval after it, though the first readings behind the seal stand above what the clock last read', { skip }, async () => {
  const { asked } = await askedOver([
    { read: SMALL, held: 0 }, { read: BIG, held: HELD_SMALL }, { idle: 6, held: HELD_BIG },
    // The mid file read in the ninth step is measured by the tenth call, which the clock has not read when the seal withdraws all ten steps.
    { read: MID, held: HELD_BIG }, { idle: 1, held: HELD_BIG + HELD_MID },
    { seal: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] },
    // Read again, the big file stands under what the clock last read, and the mid file takes the resources above that and under the level the seal left.
    { read: BIG, held: 0 }, { read: MID, held: HELD_BIG }, { idle: INTERVAL + 2, held: HELD_BIG + HELD_MID },
  ]);
  const [first, ...later] = asked.map(({ calls }) => calls);
  assert.ok(first < INTERVAL, `the big file's read asks before the interval: ${asked.map(({ calls }) => calls)}`);
  assert.deepEqual(later, [first + INTERVAL]);
});
