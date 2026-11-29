// Source replacement end to end: what an inode change, a truncation, a rewind and a post-rotation replace do
// to LIVE measurement state and to what is already ARCHIVED.
//
// The shared application, the real portable Engine, the real Claude Code Projection, a real source driver and a
// real Store on a temp database, wired only through the host's own composition root. The frames are taken from
// `driver.advance()` and inspected directly, because the transition and its capture mode are the subject here —
// a test that only looked at the aftermath could not tell a `replace` from a rebuild that happened to agree.
import test, { afterEach, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, unlinkSync, statSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { openStore, closeStore, closeStoreGlobal, initStore } from '../lib/store.js';
import { advanceRateLampToCurrent, _resetRateLampManagerForTest } from '../lib/rate-lamp-manager.js';
import { createWatcherComposition } from '../server.js';
import { createClaudeCodeSourceDriver } from '../lib/harness/claude-code/source-driver.js';
import {
  assistantToolUse, chain, compactSummary, toolResult, ts, usage,
} from './helpers/transcript-fixtures.js';
import { CC_HOME, linesText, treeOf } from './helpers/attribution-fixtures.js';

const PROJECT = '/repo';
// The file every Read of this fixture shows, declared once: the Read results are numbered from it and the working
// tree the composition attributes against holds it.
const LINES = Array.from({ length: 12 }, (unused, i) => `const v${i} = ${i};`);
const numbered = (lines) => lines.map((line, i) => `${i + 1}\t${line}`).join('\n');

let dir;
let stores;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'sw-srcrepl-')); stores = []; });
afterEach(() => {
  for (const store of stores) { try { closeStore(store); } catch { /* already closed */ } }
  rmSync(dir, { recursive: true, force: true });
});

// One measured step whose tool use is a full Read, so the step carries BOTH step usage and a path event —
// which is what makes the archived telemetry tables non-empty and their primary-key sets worth asserting on.
const readStep = ({ tag, parent, absPath, cacheRead }) => [
  assistantToolUse({
    uuid: `u-${tag}`, parentUuid: parent, messageId: `m-${tag}`, toolUseId: `t-${tag}`, name: 'Read',
    input: { file_path: absPath }, timestamp: ts(2), model: 'claude-opus-4-8',
    usage: usage({ input: 100, output: 10, cacheRead, cacheWrite: 2000 }),
  }),
  toolResult({ uuid: `r-${tag}`, parentUuid: `u-${tag}`, toolUseId: `t-${tag}`, content: numbered(LINES) }),
];

// One persisted explicit epoch carrying step and path telemetry, followed by a POPULATED OPEN segment. The
// compact summary is a null-parent root with a call behind it, which is the only evidence that opens an epoch.
function baseRows(absPath, session = '') {
  return [
    ...readStep({ tag: `${session}a1`, parent: null, absPath, cacheRead: 100000 }),
    ...readStep({ tag: `${session}a2`, parent: `r-${session}a1`, absPath, cacheRead: 102000 }),
    compactSummary({ uuid: 'c1', timestamp: ts(3), text: 'summary one' }),
    ...readStep({ tag: `${session}b1`, parent: 'c1', absPath, cacheRead: 3000 }),
    ...readStep({ tag: `${session}b2`, parent: `r-${session}b1`, absPath, cacheRead: 5000 }),
  ];
}

const serialize = (rows) => rows.map(r => JSON.stringify(r) + '\n').join('');

function compose({ sessionId = 'sid-repl', sourceLocator }) {
  const store = openStore(join(dir, `store-${stores.length}.sqlite`));
  stores.push(store);
  const watcher = createWatcherComposition({
    sessionId, sourceLocator, projectId: PROJECT, projectRoot: PROJECT,
    stateDir: join(dir, 'state'), store,
    workingTree: treeOf({ [`${PROJECT}/alpha.js`]: linesText(LINES) }, CC_HOME),
  });
  return { store, watcher };
}

const revisionOf = (watcher) => watcher.readRateLampFrame(-1).streamRevision;

// The primary-key sets of the three archival tables. Their STABILITY is the claim: a replaced open segment
// must not archive, and a rebuild must not revise history.
function archivalKeys(store) {
  const keys = (sql) => store._db.prepare(sql).all().map(row => Object.values(row).join('|')).sort();
  return {
    profile: keys('SELECT session_id, segment FROM profile'),
    stepUsage: keys('SELECT session_id, segment, folded_seq FROM profile_step_usage'),
    pathEvent: keys('SELECT session_id, segment, folded_seq, event_ordinal FROM profile_path_event'),
  };
}

// What the Source on disk NOW says, computed by an INDEPENDENT reconstruction: a fresh application and a fresh
// driver over the same bytes. Comparing the live state to this is what "equal to the Source now on disk" means,
// rather than to a number written into the test.
function reconstructCounts(sourceLocator) {
  const { watcher } = compose({ sessionId: 'sid-oracle', sourceLocator });
  const driver = createClaudeCodeSourceDriver({ sourceLocator, firstReadableTransition: 'replace' });
  for (;;) {
    const frame = driver.advance({ captureMode: 'replay' });
    if (!frame) break;
    watcher.applyHarnessFrame(frame);
  }
  const status = watcher.getStatus();
  return { apiCalls: status.apiCalls, segment: status.segment };
}

test('[delta] inode replacement and truncation rebuild live state without creating a synthetic epoch or archiving the replaced open segment', () => {
  const absPath = join(PROJECT, 'alpha.js');
  const sourceLocator = join(dir, 'session.jsonl');
  const rows = baseRows(absPath);
  const fullBytes = serialize(rows);
  writeFileSync(sourceLocator, fullBytes);

  const { store, watcher } = compose({ sourceLocator });
  const driver = createClaudeCodeSourceDriver({ sourceLocator, firstReadableTransition: 'replace' });

  // Drive to the end of the Source: the explicit epoch archives, and the open segment is populated.
  for (;;) {
    const frame = driver.advance({ captureMode: 'replay' });
    if (!frame) break;
    watcher.applyHarnessFrame(frame);
  }
  const archivedBefore = archivalKeys(store);
  assert.ok(archivedBefore.profile.length >= 1, 'precondition: an explicit epoch archived');
  assert.ok(archivedBefore.stepUsage.length >= 1, 'precondition: it carried step telemetry');
  assert.ok(archivedBefore.pathEvent.length >= 1, 'precondition: and path telemetry');
  assert.ok(watcher.getStatus().apiCalls >= 1, 'precondition: the open segment is populated');

  // ── 1. INODE REPLACEMENT with identical bytes ───────────────────────────────
  // A different file at the same path. The bytes are identical, so nothing about the CONTENT changed; only the
  // Source's identity did, and a file-identity change never creates an epoch of its own.
  const inodeBefore = statSync(sourceLocator).ino;
  const swap = `${sourceLocator}.swap`;
  writeFileSync(swap, fullBytes);
  renameSync(swap, sourceLocator);
  assert.notEqual(statSync(sourceLocator).ino, inodeBefore, 'precondition: the inode really changed');

  const revisionBeforeInode = revisionOf(watcher);
  const inodeFrame = driver.advance({ captureMode: 'live' });
  assert.ok(inodeFrame, 'the rebuild produced a frame');
  assert.equal(inodeFrame.transition, 'replace', 'a file-identity change rebuilds rather than appending');
  assert.equal(inodeFrame.captureMode, 'live', 'and it retains the TRIGGERING capture mode');
  watcher.applyHarnessFrame(inodeFrame);

  assert.equal(revisionOf(watcher), revisionBeforeInode + 1, 'streamRevision advanced exactly once');
  assert.deepEqual(archivalKeys(store), archivedBefore,
    'the replaced open segment did not archive, and no archived row was revised');
  assert.deepEqual(
    { apiCalls: watcher.getStatus().apiCalls, segment: watcher.getStatus().segment },
    reconstructCounts(sourceLocator),
    'live call and epoch counts equal the Source now on disk — unchanged, because the bytes are identical');

  // ── 2. TRUNCATION to a shorter complete-row prefix ──────────────────────────
  // Cut at a row boundary, so the shortened Source is a valid prefix rather than a torn row.
  const prefixRows = rows.slice(0, 4);           // both steps of the closed epoch, plus its summary and one step
  const prefixBytes = serialize(prefixRows);
  assert.ok(prefixBytes.length < fullBytes.length, 'precondition: the prefix really is shorter');
  writeFileSync(sourceLocator, prefixBytes);

  const revisionBeforeTruncate = revisionOf(watcher);
  const truncFrame = driver.advance({ captureMode: 'live' });
  assert.ok(truncFrame, 'the truncation produced a frame');
  assert.equal(truncFrame.transition, 'replace');
  assert.equal(truncFrame.captureMode, 'live', 'it retains the triggering capture mode too');
  watcher.applyHarnessFrame(truncFrame);

  assert.equal(revisionOf(watcher), revisionBeforeTruncate + 1, 'streamRevision advanced exactly once');
  assert.deepEqual(archivalKeys(store), archivedBefore,
    'truncation archived nothing and revised nothing: the Source shrank, history did not');
  assert.deepEqual(
    { apiCalls: watcher.getStatus().apiCalls, segment: watcher.getStatus().segment },
    reconstructCounts(sourceLocator),
    'live counts are now exactly the PREFIX\'s');
});

test('a stale-branch rewind produces replace with captureMode replay', () => {
  const absPath = join(PROJECT, 'alpha.js');
  const sourceLocator = join(dir, 'rewind.jsonl');
  // Two steps on one chain, then a row that re-parents onto the FIRST — the branch the consumer holds stops
  // being canonical, so the increment is unusable and the whole Source is reconstructed.
  const rows = [
    ...readStep({ tag: 'w1', parent: null, absPath, cacheRead: 100000 }),
    ...readStep({ tag: 'w2', parent: 'r-w1', absPath, cacheRead: 102000 }),
  ];
  writeFileSync(sourceLocator, serialize(rows));
  const { watcher } = compose({ sessionId: 'sid-rewind', sourceLocator });
  const driver = createClaudeCodeSourceDriver({ sourceLocator, firstReadableTransition: 'replace' });
  for (;;) {
    const frame = driver.advance({ captureMode: 'replay' });
    if (!frame) break;
    watcher.applyHarnessFrame(frame);
  }

  writeFileSync(sourceLocator, serialize([
    ...rows,
    ...readStep({ tag: 'w3', parent: 'r-w1', absPath, cacheRead: 4000 }),   // re-parents onto the first step
  ]));
  // The caller asks for LIVE capture. A reconstruction reads already-written facts, so the frame it owes is
  // replay whatever the caller was doing — a frame built from history may not be labelled live capture.
  const frame = driver.advance({ captureMode: 'live' });
  assert.ok(frame, 'the rewind produced a frame');
  assert.equal(frame.transition, 'replace');
  assert.equal(frame.captureMode, 'replay', 'a rewind is a reconstruction, so its capture mode is replay');
});

test('[delta] post-rotation replace clears retained live measurement history without changing archives', () => {
  const absPath = join(PROJECT, 'alpha.js');
  const firstLocator = join(dir, 'first.jsonl');
  writeFileSync(firstLocator, serialize(baseRows(absPath)));

  const { store, watcher } = compose({ sessionId: 'sid-rot-a', sourceLocator: firstLocator });
  const firstDriver = createClaudeCodeSourceDriver({ sourceLocator: firstLocator, firstReadableTransition: 'replace' });
  for (;;) {
    const frame = firstDriver.advance({ captureMode: 'replay' });
    if (!frame) break;
    watcher.applyHarnessFrame(frame);
  }
  const historyBeforeRotation = watcher.getHistory().length;
  assert.ok(historyBeforeRotation >= 2, 'precondition: the first Source produced live history');

  // Rotate to a POPULATED second Source. A rotate retains the Engine and its history in a fresh segment.
  const secondLocator = join(dir, 'second.jsonl');
  const secondRows = [
    ...readStep({ tag: 'c1', parent: null, absPath, cacheRead: 20000 }),
    ...readStep({ tag: 'c2', parent: 'r-c1', absPath, cacheRead: 22000 }),
  ];
  writeFileSync(secondLocator, serialize(secondRows));
  const secondDriver = createClaudeCodeSourceDriver({ sourceLocator: secondLocator, firstReadableTransition: 'append' });
  const initial = secondDriver.advance({ captureMode: 'live' });
  watcher.applyHarnessFrame({
    transition: 'rotate', sessionId: 'sid-rot-b', sourceLocator: secondLocator,
    batches: initial ? initial.batches : [], sourceObserved: Boolean(initial), captureMode: 'live',
  });
  const archivedAfterRotation = archivalKeys(store);
  assert.ok(watcher.getHistory().length > historyBeforeRotation,
    'precondition: the rotation RETAINED the old history alongside the new Source\'s calls');

  // Now REPLACE the rotated-in Source. A replace rebuilds a fresh Engine from its own batches, which clears
  // the live history an earlier rotate retained — while persisted archives are untouched.
  const revisionBefore = revisionOf(watcher);
  const swap = `${secondLocator}.swap`;
  writeFileSync(swap, serialize(secondRows));
  renameSync(swap, secondLocator);
  const replaceFrame = secondDriver.advance({ captureMode: 'live' });
  assert.ok(replaceFrame, 'the identity change produced a frame');
  assert.equal(replaceFrame.transition, 'replace');
  watcher.applyHarnessFrame(replaceFrame);

  assert.equal(revisionOf(watcher), revisionBefore + 1, 'streamRevision advanced exactly once');
  // The rebuilt live state contains ONLY the replacement Source: the pre-rotation history is gone.
  assert.deepEqual(
    { apiCalls: watcher.getStatus().apiCalls, segment: watcher.getStatus().segment },
    reconstructCounts(secondLocator),
    'the rebuilt live state is exactly the replacement Source');
  assert.equal(watcher.getHistory().length, reconstructCounts(secondLocator).apiCalls,
    'the retained pre-rotation history was cleared, leaving only the replacement Source\'s calls');
  assert.deepEqual(archivalKeys(store), archivedAfterRotation,
    'and no archived profile or telemetry row changed');
});

// ── A user's scores across a rotate and a real replace ───────────────────────
// Session A is read to its end and rotated to session B, whose Source holds the same compact boundary UUID as A's and
// the same file; B's driver has read it by then, and its inode changes under it, which is the driver's own `replace`
// frame, rebuilt and renumbered by the Source it now reads. The first read the Rate Lamp manager takes of the rebuilt
// watcher is taken straight after that frame, and the formal `B_default` it finds is held against the one a fresh
// watcher over the same Source reads, scored and unscored.
describe('scores across a session rotation and a Claude Code replace', () => {
  const ALPHA = join(PROJECT, 'alpha.js');

  beforeEach(() => {
    initStore(join(dir, 'global.sqlite'));
    _resetRateLampManagerForTest();
  });
  afterEach(() => {
    _resetRateLampManagerForTest();
    closeStoreGlobal();
  });

  function rotatedOntoB({ scoredInA }) {
    const first = join(dir, 'a.jsonl');
    writeFileSync(first, serialize(baseRows(ALPHA, 'A-')));
    const { watcher } = compose({ sessionId: 'sid-score-a', sourceLocator: first });
    const driverA = createClaudeCodeSourceDriver({ sourceLocator: first, firstReadableTransition: 'replace' });
    for (let frame = driverA.advance({ captureMode: 'replay' }); frame; frame = driverA.advance({ captureMode: 'replay' })) {
      watcher.applyHarnessFrame(frame);
    }
    assert.equal(watcher.getStatus().segment, 1, 'precondition: A\'s open segment follows its compact boundary');
    if (scoredInA) assert.deepEqual(watcher.applyScores({ [ALPHA]: 'N' }).rejected, []);

    const second = join(dir, 'b.jsonl');
    writeFileSync(second, serialize(baseRows(ALPHA, 'B-')));
    const driver = createClaudeCodeSourceDriver({ sourceLocator: second, firstReadableTransition: 'append' });
    const initial = driver.advance({ captureMode: 'live' });
    watcher.applyHarnessFrame({
      transition: 'rotate', sessionId: 'sid-score-b', sourceLocator: second,
      batches: initial.batches, sourceObserved: true, captureMode: 'live',
    });
    return { watcher, driver, second };
  }

  // The inode of B's Source changes under the driver that has read it.
  function replaceB({ watcher, driver, second }) {
    const swap = `${second}.swap`;
    writeFileSync(swap, serialize(baseRows(ALPHA, 'B-')));
    renameSync(swap, second);
    const frame = driver.advance({ captureMode: 'live' });
    assert.equal(frame.transition, 'replace');
    watcher.applyHarnessFrame(frame);
  }

  // What a fresh watcher over `locator` reads of the first frame, scored on alpha.js or not.
  function firstReadOf(locator, { scored, sessionId }) {
    const { watcher } = compose({ sessionId, sourceLocator: locator });
    const driver = createClaudeCodeSourceDriver({ sourceLocator: locator, firstReadableTransition: 'replace' });
    watcher.applyHarnessFrame(driver.advance({ captureMode: 'replay' }));
    if (scored) assert.deepEqual(watcher.applyScores({ [ALPHA]: 'N' }).rejected, []);
    return advanceRateLampToCurrent(watcher, sessionId).status.B_default;
  }

  const tierOf = watcher => watcher.getBucketData().paths.find(row => row.path === ALPHA).tier;

  test('a replace of B does not give it the scores A held, though its rebuilt segment has the number A\'s scores were written in', () => {
    const rotated = rotatedOntoB({ scoredInA: true });
    assert.equal(tierOf(rotated.watcher), 'A', 'the rotate left A\'s scores with A\'s segment');
    assert.equal(rotated.watcher.getStatus().segment, 3, 'precondition: B\'s live segment number is past the rebuilt Source\'s');

    replaceB(rotated);

    assert.equal(rotated.watcher.getStatus().segment, 1, 'precondition: the rebuilt number is the one A\'s scores were written under');
    assert.equal(tierOf(rotated.watcher), 'A');
    const bDefault = advanceRateLampToCurrent(rotated.watcher, 'sid-score-b').status.B_default;
    const unscored = firstReadOf(rotated.second, { scored: false, sessionId: 'sid-score-control-default' });
    const scored = firstReadOf(rotated.second, { scored: true, sessionId: 'sid-score-control-scored' });
    assert.notEqual(scored, unscored, 'precondition: scoring alpha.js moves the formal B');
    assert.equal(bDefault, unscored, 'the first read after the replace is at the default tiers');
  });

  test('scores written in B survive its replace, which renumbers the segment they were written in', () => {
    const rotated = rotatedOntoB({ scoredInA: false });
    assert.deepEqual(rotated.watcher.applyScores({ [ALPHA]: 'N' }).rejected, []);
    assert.equal(rotated.watcher.getStatus().segment, 3, 'precondition: B\'s live segment number is not the rebuilt Source\'s');

    replaceB(rotated);

    assert.equal(rotated.watcher.getStatus().segment, 1);
    assert.equal(tierOf(rotated.watcher), 'N');
    const bDefault = advanceRateLampToCurrent(rotated.watcher, 'sid-score-b').status.B_default;
    const unscored = firstReadOf(rotated.second, { scored: false, sessionId: 'sid-score-control-default' });
    const scored = firstReadOf(rotated.second, { scored: true, sessionId: 'sid-score-control-scored' });
    assert.notEqual(scored, unscored, 'precondition: scoring alpha.js moves the formal B');
    assert.equal(bDefault, scored, 'the first read after the replace is at the scored tiers');
  });
});
