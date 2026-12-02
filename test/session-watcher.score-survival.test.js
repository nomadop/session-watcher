// What a user's resource scores do across a `replace` frame, through both real compositions: the shared
// SessionWatcher over a real in-memory Store, one Source driver per host, and the Source files the host reads.
// A rebuild installs a fresh Engine, which holds no score; what the user chose is the watcher's to carry into
// the rebuilt segment when that is the segment the choice was made in, and a score read again of the rebuilt points
// asks the disk of nothing. The same compositions over one SQLite file the Store is closed and opened again on show
// what a watcher composed to keep scores (`persistResourceScores`) leaves for the next one, and what it deletes.
import test, { afterEach, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { composeWatcher } from '../dsh/src/composition.js';
import { createWatcherComposition } from '../server.js';
import { createDshSourceDriver } from '../lib/harness/dsh/source-driver.js';
import { createClaudeCodeSourceDriver } from '../lib/harness/claude-code/source-driver.js';
import { closeStore, openStore } from '../lib/store.js';
import { RESOURCE_SCORES_KEY } from '../lib/session-watcher.js';
import { FILE_FILL_THRESHOLDS } from '../lib/constants.js';
import {
  assistantMessage, compactCheckpoint, sessionLog, stepEnd, stepStart, toolResult as dshToolResult, turnStart,
  userMessage as dshUserMessage,
} from './helpers/dsh-events.js';
import {
  assistantObservation, assistantToolUse, chain, compactSummary, toolResult as ccToolResult, transcriptBytes, ts, usage,
  userMessage as ccUserMessage,
} from './helpers/transcript-fixtures.js';
import {
  CC_HOME, CWD, ccReadResultText, linesText, readResultText, watchedTree,
} from './helpers/attribution-fixtures.js';

const A = '/repo/vendor/a.js';
const B = '/repo/vendor/b.js';
const LINES = ['alpha', 'beta', 'gamma', 'delta'].map((name, index) => `const ${name} = ${index + 1};`);
// A text the ports give no tree of, whose lines are each wide enough that R, S and A hold different heads of them.
const NOTES = '/repo/vendor/notes.txt';
const WIDE = Array.from({ length: 12 }, (_, index) => `${'w'.repeat(100)}${index}`);
const READ = { [A]: LINES, [B]: LINES, [NOTES]: WIDE };
const FILES = { [A]: linesText(LINES), [B]: linesText(LINES), [NOTES]: linesText(WIDE) };

let dir;
let store;
let disk;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sw-score-survival-'));
  store = openStore(':memory:');
  disk = null;
});

afterEach(() => {
  closeStore(store);
  if (disk !== null) closeStore(disk.store);
  rmSync(dir, { recursive: true, force: true });
});

// The one SQLite file a case's lifetimes share: `restart()` closes the Store and opens the file again, which is all of a
// process ending and the next one starting that the scores can tell.
function lifetimes() {
  const path = join(dir, 'scores.sqlite');
  disk = { store: openStore(path) };
  disk.restart = () => {
    closeStore(disk.store);
    disk.store = openStore(path);
    return disk.store;
  };
  return disk;
}

// A Source is a list of segments, each the files its calls read, the compaction between two of them being the
// epoch the host's own marker makes.
function dshEvents(segments) {
  const events = [turnStart(), dshUserMessage({ text: 'Work on the module.' })];
  let step = 0;
  segments.forEach((files, index) => {
    if (index > 0) events.push(compactCheckpoint({ startSeq: events[0].seq, endSeq: events.at(-1).seq }));
    for (const file of files) {
      step += 1;
      const callId = `call_${step}`;
      const stock = 50_000 + step * 2_000;
      events.push(
        stepStart({ step }),
        assistantMessage({
          step,
          toolCalls: [{ id: callId, name: 'read', arguments: JSON.stringify({ file_path: file }) }],
          usage: { inputTokens: 2, outputTokens: 40, cacheReadTokens: stock, cacheWriteTokens: 2_000, totalTokens: stock + 2_042 },
        }),
        dshToolResult({ step, callId, text: readResultText(file, READ[file]) }),
        stepEnd({ step }),
      );
    }
    // A file is valued at the next usage after the call that read it, so each segment ends in a step that reads nothing.
    step += 1;
    const stock = 50_000 + step * 2_000;
    events.push(
      stepStart({ step }),
      assistantMessage({
        step, text: 'Done.',
        usage: { inputTokens: 2, outputTokens: 40, cacheReadTokens: stock, cacheWriteTokens: 2_000, totalTokens: stock + 2_042 },
      }),
      stepEnd({ step }),
    );
  });
  return sessionLog(events);
}

function ccEntries(segments) {
  const entries = [ccUserMessage({ uuid: 'u0', text: 'Work on the module.', timestamp: ts(0) })];
  let step = 0;
  segments.forEach((files, index) => {
    if (index > 0) entries.push(compactSummary({ uuid: `c${index}`, timestamp: ts(step) }));
    for (const file of files) {
      step += 1;
      entries.push(
        assistantToolUse({
          uuid: `a${step}`, messageId: `m${step}`, toolUseId: `t${step}`, name: 'Read', input: { file_path: file },
          timestamp: ts(step), usage: usage({ cacheRead: 20_000 + step * 1_000, output: 5 }),
        }),
        ccToolResult({ uuid: `r${step}`, parentUuid: `a${step}`, toolUseId: `t${step}`, content: ccReadResultText(READ[file]), timestamp: ts(step) }),
      );
    }
    // A file is valued at the next usage after the call that read it, so each segment ends in a step that reads nothing.
    step += 1;
    entries.push(assistantObservation({
      uuid: `a${step}`, messageId: `m${step}`, blocks: [{ type: 'text', text: 'Done.' }], timestamp: ts(step),
      usage: usage({ cacheRead: 20_000 + step * 1_000, output: 5 }),
    }));
  });
  return chain(entries);
}

// `persist` is the composition's `persistResourceScores`, which only the formal watchers of the two hosts switch on;
// `given` is the Store the watcher is composed over, the file one a restart reopens where a case has one.
const HOSTS = {
  'DSH': ({ tree = watchedTree(FILES), store: given = store, sessionId = 's-score', persist = false } = {}) => {
    const { watcher } = composeWatcher({
      sessionId, cwd: CWD, store: given, turnNotesRoot: join(dir, 'turn-notes'),
      readSession: async () => ({ events: [] }), cacheTtl: () => null,
      workingTree: tree.workingTree, ...(persist ? { persistResourceScores: true } : {}),
    });
    let driver = null;
    let fed = [];
    return {
      watcher, tree,
      // A rebuild of the Source: one fresh driver and the replace frame it installs.
      rebuild(segments) {
        driver = createDshSourceDriver({ sessionId, onDiagnostics: () => {} });
        fed = dshEvents(segments);
        const result = watcher.applyHarnessFrame(driver.install(fed));
        // The driver answers no event fed before its drain.
        for (const frame of driver.drain()) watcher.applyHarnessFrame(frame);
        return result;
      },
      // The Source grown to `segments` behind the driver the last rebuild made, each new event fed as the host feeds it.
      grow(segments) {
        const events = dshEvents(segments);
        const diagnostics = [];
        for (const event of events.slice(fed.length)) {
          const frame = driver.feed(event);
          if (frame !== null) diagnostics.push(...watcher.applyHarnessFrame(frame).diagnostics);
        }
        fed = events;
        return { diagnostics };
      },
    };
  },
  'Claude Code': ({ tree = watchedTree(FILES, CC_HOME), store: given = store, sessionId = 's-score', persist = false } = {}) => {
    const file = join(dir, `${sessionId}.jsonl`);
    const watcher = createWatcherComposition({
      sessionId, sourceLocator: file, projectId: 'p-score', projectRoot: CWD,
      stateDir: join(dir, 'state'), store: given, cacheTtl: null,
      workingTree: tree.workingTree, ...(persist ? { persistResourceScores: true } : {}),
    });
    let driver = null;
    return {
      watcher, tree,
      rebuild(segments) {
        writeFileSync(file, transcriptBytes(ccEntries(segments)));
        driver = createClaudeCodeSourceDriver({ sourceLocator: file, firstReadableTransition: 'replace' });
        return watcher.applyHarnessFrame(driver.advance({ captureMode: 'live' }));
      },
      grow(segments) {
        writeFileSync(file, transcriptBytes(ccEntries(segments)));
        const frame = driver.advance({ captureMode: 'live' });
        assert.equal(frame.transition, 'append', 'the longer Source is read on from where it was');
        return watcher.applyHarnessFrame(frame);
      },
    };
  },
};

const byKey = rows => [...rows].sort((x, y) => x.key.localeCompare(y.key));
const tierOf = (watcher, path) => watcher.getBucketData().paths.find(row => row.path === path)?.tier ?? null;
const baselines = watcher => watcher.getHistory().map(point => point.bDefault);

for (const [host, open] of Object.entries(HOSTS)) {
  describe(`${host}: a user's scores across a replace frame`, () => {
    test('a rebuild of the same segment keeps them in force and takes the new file at the default', () => {
      const { watcher, rebuild } = open();
      rebuild([[A]]);
      watcher.applyScores({ [A]: 'N' });
      assert.equal(tierOf(watcher, A), 'N');

      rebuild([[A, B]]);

      assert.equal(watcher.getStatus().segment, 0);
      assert.equal(tierOf(watcher, A), 'N', 'the choice made before the rebuild is still in force');
      assert.equal(tierOf(watcher, B), 'A', 'the file under the ignored directory is at A, as any file is');
      // The rebuilt reading is taken before the frame returns: the consumer that takes the frame next reads it.
      const afterA = baselines(watcher);
      assert.equal(afterA.at(-1), watcher.readRateLampFrame(0).status.B_default);
      watcher.applyScores({ [A]: 'A' });
      assert.ok(watcher.getHistory().at(-1).bDefault > afterA.at(-1), 'A counts again once it is scored at A');
    });

    test('a rebuild that lands in another segment drops them', () => {
      const { watcher, rebuild } = open();
      rebuild([[A]]);
      watcher.applyScores({ [A]: 'N' });

      rebuild([[A], [A, B]]);

      assert.equal(watcher.getStatus().segment, 1, 'the rebuilt Source ends in its second segment');
      assert.equal(tierOf(watcher, A), 'A');
      assert.equal(tierOf(watcher, B), 'A');
    });

    test('a watcher no user has scored rebuilds with every file at A', () => {
      const { watcher, rebuild } = open();
      rebuild([[A]]);

      rebuild([[A, B]]);

      assert.equal(tierOf(watcher, A), 'A');
      assert.equal(tierOf(watcher, B), 'A');
    });

    test('the scores the user holds are the ones a rebuild restores, those the rebuilt Source no longer holds left out', () => {
      const { watcher, rebuild } = open();
      rebuild([[A, B]]);
      watcher.applyScores({ [A]: 'N' });
      watcher.applyScores({ [B]: 'N' });
      watcher.applyScores({ [B]: 'A' });
      const rejected = watcher.applyScores({ [A]: 'N', '/repo/vendor/missing.js': 'N' }).rejected;
      assert.equal(rejected.length, 1, 'a refused batch writes nothing, so what the user holds is A at N');

      rebuild([[A, B]]);
      assert.equal(tierOf(watcher, A), 'N');
      assert.equal(tierOf(watcher, B), 'A', 'B was scored back to A, which is the default');

      watcher.applyScores({ [B]: 'N' });
      assert.doesNotThrow(() => rebuild([[A]]), 'B is no longer held, and a score of a key not held is skipped');
      assert.equal(tierOf(watcher, A), 'N');

      // What the user holds outlives a refused write made while the rebuilt Source holds less of it.
      assert.equal(watcher.applyScores({ [A]: 'N', '/repo/vendor/missing.js': 'N' }).rejected.length, 1);
      rebuild([[A, B]]);
      assert.equal(tierOf(watcher, B), 'N', 'a refused write left B in what the user holds');
    });

    test('tiers written in separate batches both survive a rebuild of their segment', () => {
      const { watcher, rebuild } = open();
      rebuild([[A, B]]);
      watcher.applyScores({ [A]: 'N' });
      watcher.applyScores({ [B]: 'R' });

      rebuild([[A, B]]);

      assert.deepEqual([tierOf(watcher, A), tierOf(watcher, B)], ['N', 'R']);
    });

    test('scores written in a later segment survive a rebuild whose replay passes the boundary into it', () => {
      const { watcher, rebuild } = open();
      rebuild([[A], [A, B]]);
      watcher.applyScores({ [B]: 'N' });

      rebuild([[A], [A, B, A]]);

      assert.equal(watcher.getStatus().segment, 1);
      assert.equal(tierOf(watcher, B), 'N');
    });

    test('entering the next segment drops them, and a rebuild back to the segment they were written in revives nothing', () => {
      const { watcher, rebuild, grow } = open();
      rebuild([[A]]);
      watcher.applyScores({ [A]: 'N' });
      grow([[A], [A, B]]);
      assert.equal(watcher.getStatus().segment, 1);
      assert.equal(tierOf(watcher, A), 'A', 'the Engine dropped them with their segment');

      rebuild([[A]]);

      assert.equal(tierOf(watcher, A), 'A');
    });

    test('a rebuild that ends in another segment drops them for good, so one back to their segment takes none back', () => {
      const { watcher, rebuild } = open();
      rebuild([[A]]);
      watcher.applyScores({ [A]: 'N' });
      rebuild([[A], [A, B]]);
      assert.equal(tierOf(watcher, A), 'A');

      rebuild([[A]]);

      assert.equal(tierOf(watcher, A), 'A');
    });

    test('a score read again of the rebuilt points asks the disk of nothing and reads the estimates the rebuild took', () => {
      const { watcher, rebuild, tree } = open();
      rebuild([[A, B]]);
      const rebuilt = baselines(watcher);
      assert.ok(tree.calls.stat > 0 && tree.calls.readText > 0, 'the rebuild valued the files from the disk of its time');

      // The disk changes under both files with no attribution to follow, and the user scores.
      tree.set({});
      const asked = { ...tree.calls };
      assert.deepEqual(watcher.applyScores({ [A]: 'N', [B]: 'N' }), { changed: true, rejected: [] });
      assert.notDeepEqual(baselines(watcher), rebuilt, 'precondition: the scores moved the baselines');
      assert.deepEqual(watcher.applyScores({ [A]: 'A', [B]: 'A' }), { changed: true, rejected: [] });
      assert.deepEqual(baselines(watcher), rebuilt, 'the baselines are the ones of the rebuild again, not those of the emptied disk');
      assert.deepEqual(tree.calls, asked);

      // The scores a rebuild restored stand over its points the same way: a score read again afterwards is neither refused
      // for want of an estimate from before the rebuild nor valued from the disk now.
      tree.set(FILES);
      watcher.applyScores({ [A]: 'N' });
      rebuild([[A, B]]);
      assert.equal(tierOf(watcher, A), 'N');
      const restored = baselines(watcher);
      tree.set({});
      const askedAfterRestore = { ...tree.calls };
      assert.deepEqual(watcher.applyScores({ [B]: 'N' }), { changed: true, rejected: [] });
      assert.notDeepEqual(baselines(watcher), restored, 'precondition: the second score moved the baselines');
      assert.deepEqual(watcher.applyScores({ [B]: 'A' }), { changed: true, rejected: [] });
      assert.deepEqual(baselines(watcher), restored, 'the points of the restored rebuild, whatever the disk now holds');
      assert.deepEqual(tree.calls, askedAfterRestore);
    });
  });
}

for (const [host, open] of Object.entries(HOSTS)) {
  describe(`${host}: a user's scores across a restart`, () => {
    test('a score written before the Store closed is in force when a fresh watcher rebuilds the Source over the reopened Store', () => {
      const lives = lifetimes();
      const first = open({ store: lives.store, persist: true });
      first.rebuild([[A, B]]);
      const unscored = first.watcher.getStatus().bDefault;
      first.watcher.applyScores({ [A]: 'N', [B]: 'R' });
      const scored = first.watcher.getStatus().bDefault;
      assert.notEqual(scored, unscored, 'precondition: the scores move the formal baseline');

      const second = open({ store: lives.restart(), persist: true });
      second.rebuild([[A, B]]);

      assert.deepEqual(byKey(second.watcher.scoreCandidates()), byKey(first.watcher.scoreCandidates()));
      assert.deepEqual([tierOf(second.watcher, A), tierOf(second.watcher, B)], ['N', 'R']);
      assert.equal(second.watcher.getStatus().bDefault, scored, 'the formal reading is the scored one from the first frame');
    });

    test('a stored S is in force for a fresh watcher at what S means now: the fill at the S threshold, apart from R and A', () => {
      // With no tree each numbered row is an item in line order, taken while its length fits what the threshold leaves.
      const headWithin = (threshold) => {
        let spent = 0;
        return WIDE.map((_, index) => index + 1).filter(number => (spent += `${number}: ${WIDE[number - 1]}`.length) <= threshold);
      };
      const [atR, atS, atA] = [headWithin(FILE_FILL_THRESHOLDS.R), headWithin(FILE_FILL_THRESHOLDS.S), WIDE.map((_, index) => index + 1)];
      assert.equal(new Set([atR, atS, atA].map(String)).size, 3, 'precondition: R, S and A select apart on this file');

      const lives = lifetimes();
      const first = open({ store: lives.store, persist: true });
      first.rebuild([[A, NOTES]]);
      first.watcher.applyScores({ [NOTES]: 'S' });
      const scored = first.watcher.getStatus().bDefault;

      const second = open({ store: lives.restart(), persist: true });
      second.rebuild([[A, NOTES]]);
      assert.equal(tierOf(second.watcher, NOTES), 'S');
      assert.equal(second.watcher.getStatus().bDefault, scored);
      assert.deepEqual(second.watcher.selectHeldLines(NOTES, FILES[NOTES]), atS);
    });

    test('a save that fails leaves the live tiers and the readings, and a cold open, where the last write that held put them', () => {
      const lives = lifetimes();
      let failing = false;
      const flaky = Object.create(lives.store);
      flaky.save = (...args) => {
        if (failing) throw new Error('disk I/O error');
        return lives.store.save(...args);
      };
      const first = open({ store: flaky, persist: true });
      first.rebuild([[A, B]]);
      first.watcher.applyScores({ [A]: 'N' });
      const held = { candidates: byKey(first.watcher.scoreCandidates()), status: first.watcher.getStatus(), baselines: baselines(first.watcher) };

      failing = true;
      assert.throws(() => first.watcher.applyScores({ [B]: 'N' }), /disk I\/O error/);

      assert.deepEqual(byKey(first.watcher.scoreCandidates()), held.candidates, 'the live tiers are the ones before the write');
      assert.deepEqual(first.watcher.getStatus(), held.status, 'and so is the formal reading');
      assert.deepEqual(baselines(first.watcher), held.baselines, 'with every point as it was');
      const cold = open({ store: lives.restart(), persist: true });
      cold.rebuild([[A, B]]);
      assert.deepEqual(byKey(cold.watcher.scoreCandidates()), held.candidates, 'a cold open reads the write before it');
    });

    test('a refused batch and a preview write nothing, so a cold open reads what the last valid write left', () => {
      const lives = lifetimes();
      const saved = [];
      const counting = Object.create(lives.store);
      counting.save = (...args) => { saved.push(args[1]); return lives.store.save(...args); };
      const first = open({ store: counting, persist: true });
      first.rebuild([[A, B]]);
      first.watcher.applyScores({ [A]: 'N' });
      const written = saved.length;
      assert.ok(written > 0, 'precondition: a valid write reaches the Store');

      assert.equal(first.watcher.applyScores({ [B]: 'N', '/repo/vendor/missing.js': 'N' }).rejected.length, 1);
      assert.equal(first.watcher.applyScores({ [B]: 'include' }).rejected.length, 1);
      assert.equal('rejected' in first.watcher.readScenario({ [B]: 'N' }), false, 'precondition: the preview of a valid batch is answered');
      assert.equal(first.watcher.readScenario({ [B]: 'include' }).rejected.length, 1);

      assert.equal(saved.length, written, 'nothing reached the Store');
      const cold = open({ store: lives.restart(), persist: true });
      cold.rebuild([[A, B]]);
      assert.deepEqual([tierOf(cold.watcher, A), tierOf(cold.watcher, B)], ['N', 'A']);
    });

    // Only a Claude Code Source file can be replaced by a shorter one; a DSH committed log does not return to an epoch it left.
    if (host === 'Claude Code') {
      test('a rebuild that ends in another epoch deletes the stored scores, so neither a rebuild back nor a cold open revives them', () => {
        const lives = lifetimes();
        const first = open({ store: lives.store, persist: true });
        first.rebuild([[A]]);
        first.watcher.applyScores({ [A]: 'N' });

        first.rebuild([[A], [A, B]]);
        assert.equal(tierOf(first.watcher, A), 'A', 'precondition: the epoch they were written in is not the one the rebuild ends in');
        first.rebuild([[A]]);
        assert.equal(tierOf(first.watcher, A), 'A', 'a rebuild back to their epoch takes none back');

        const cold = open({ store: lives.restart(), persist: true });
        cold.rebuild([[A]]);
        assert.equal(tierOf(cold.watcher, A), 'A', 'and a cold open of that epoch finds none');
      });

      test('entering the next epoch live deletes the stored scores, so a cold open of the epoch they were written in finds none', () => {
        const lives = lifetimes();
        const first = open({ store: lives.store, persist: true });
        first.rebuild([[A]]);
        first.watcher.applyScores({ [A]: 'N' });

        first.grow([[A], [A, B]]);
        assert.equal(first.watcher.getStatus().segment, 1);
        assert.equal(tierOf(first.watcher, A), 'A', 'precondition: the Engine dropped them with their epoch');

        const cold = open({ store: lives.restart(), persist: true });
        cold.rebuild([[A]]);
        assert.equal(tierOf(cold.watcher, A), 'A');
      });
    }

    test('a session of another id over the same Source inherits none of them, and the session they were written for still reads its own', () => {
      const lives = lifetimes();
      const first = open({ store: lives.store, persist: true });
      first.rebuild([[A, B]]);
      first.watcher.applyScores({ [A]: 'N' });

      const fork = open({ store: lives.restart(), persist: true, sessionId: 's-fork' });
      fork.rebuild([[A, B]]);
      assert.deepEqual([tierOf(fork.watcher, A), tierOf(fork.watcher, B)], ['A', 'A']);

      const same = open({ store: lives.store, persist: true });
      same.rebuild([[A, B]]);
      assert.equal(tierOf(same.watcher, A), 'N');
    });

    test('a watcher not composed to persist keeps nothing for a cold open', () => {
      const lives = lifetimes();
      const first = open({ store: lives.store });
      first.rebuild([[A, B]]);
      first.watcher.applyScores({ [A]: 'N' });
      assert.equal(tierOf(first.watcher, A), 'N');

      const cold = open({ store: lives.restart(), persist: true });
      cold.rebuild([[A, B]]);
      assert.equal(tierOf(cold.watcher, A), 'A');
    });

    test('the sweep that deletes an expired session takes its scores, so a cold open reads the defaults', () => {
      const lives = lifetimes();
      const first = open({ store: lives.store, persist: true });
      first.rebuild([[A, B]]);
      first.watcher.applyScores({ [A]: 'N' });

      assert.notEqual(lives.store.load('s-score', RESOURCE_SCORES_KEY), null, 'precondition: the Store holds the scores');

      assert.equal(lives.store.sweep(1, { now: Date.now() + 60_000, isLiveSession: () => false }), 1, 'precondition: the session is swept');

      const cold = open({ store: lives.restart(), persist: true });
      cold.rebuild([[A, B]]);
      assert.equal(tierOf(cold.watcher, A), 'A');
    });

    test('a restore writes and deletes nothing, so what a rebuilt Source no longer holds is restored when a later one holds it again', () => {
      const lives = lifetimes();
      const first = open({ store: lives.store, persist: true });
      first.rebuild([[A, B]]);
      first.watcher.applyScores({ [A]: 'N', [B]: 'N' });

      const reopened = lives.restart();
      const touched = [];
      const watching = Object.create(reopened);
      watching.save = (...args) => { touched.push('save'); return reopened.save(...args); };
      watching.delete = (...args) => { touched.push('delete'); return reopened.delete(...args); };
      const second = open({ store: watching, persist: true });
      second.rebuild([[A]]);
      assert.equal(tierOf(second.watcher, A), 'N');
      assert.deepEqual(touched, []);

      const third = open({ store: lives.restart(), persist: true });
      third.rebuild([[A, B]]);
      assert.deepEqual([tierOf(third.watcher, A), tierOf(third.watcher, B)], ['N', 'N']);
    });

    test('the Store is read once for a session, a replace of its epoch restoring from the scores the watcher holds', () => {
      const lives = lifetimes();
      const first = open({ store: lives.store, persist: true });
      first.rebuild([[A, B]]);
      first.watcher.applyScores({ [A]: 'N' });

      const reopened = lives.restart();
      let reads = 0;
      const counting = Object.create(reopened);
      counting.load = (...args) => { reads += 1; return reopened.load(...args); };
      const second = open({ store: counting, persist: true });
      second.rebuild([[A, B]]);
      assert.equal(reads, 1);
      second.watcher.applyScores({ [B]: 'N' });
      second.rebuild([[A, B]]);

      assert.deepEqual([tierOf(second.watcher, A), tierOf(second.watcher, B)], ['N', 'N'], 'the write since the first read is restored too');
      assert.equal(reads, 1);
    });

    test('a Store that cannot be read at the first observation leaves the defaults and a diagnostic on the frame, and the next write is the session\'s own', () => {
      const lives = lifetimes();
      const first = open({ store: lives.store, persist: true });
      first.rebuild([[A, B]]);
      first.watcher.applyScores({ [A]: 'N' });

      const reopened = lives.restart();
      const unreadable = Object.create(reopened);
      unreadable.load = () => { throw new Error('disk I/O error'); };
      const second = open({ store: unreadable, persist: true });
      const result = second.rebuild([[A, B]]);

      assert.deepEqual(result.diagnostics.map(({ scope, code }) => [scope, code]), [['session-watcher', 'resource_scores_load_failed']]);
      assert.match(result.diagnostics[0].message, /disk I\/O error/);
      assert.deepEqual([tierOf(second.watcher, A), tierOf(second.watcher, B)], ['A', 'A']);
      assert.ok(second.watcher.getStatus().apiCalls > 0, 'the Source is measured');
      second.watcher.applyScores({ [B]: 'N' });
      second.rebuild([[A, B]]);
      assert.deepEqual([tierOf(second.watcher, A), tierOf(second.watcher, B)], ['A', 'N']);
    });

    test('a Store that cannot delete the scores of a left epoch leaves a diagnostic on the frame, the defaults in force and measurement going on', () => {
      const lives = lifetimes();
      const stuck = Object.create(lives.store);
      stuck.delete = () => { throw new Error('disk I/O error'); };
      const first = open({ store: stuck, persist: true });
      first.rebuild([[A]]);
      first.watcher.applyScores({ [A]: 'N' });

      const live = first.grow([[A], [A, B]]);
      assert.deepEqual(live.diagnostics.map(({ code }) => code), ['resource_scores_delete_failed'], 'entering the next epoch');
      assert.equal(tierOf(first.watcher, A), 'A');

      // The row the failed delete left is read by a watcher that opens the longer Source.
      const next = open({ store: stuck, persist: true });
      const rebuilt = next.rebuild([[A], [A, B]]);
      assert.deepEqual(rebuilt.diagnostics.map(({ code }) => code), ['resource_scores_delete_failed'], 'a rebuild into the next epoch');
      assert.equal(tierOf(next.watcher, A), 'A');
      assert.ok(next.watcher.getStatus().apiCalls > 0, 'the Source is measured');
    });

    test('a write before the Source is observed leaves the stored scores for the first frame to restore', () => {
      const lives = lifetimes();
      const first = open({ store: lives.store, persist: true });
      first.rebuild([[A, B]]);
      first.watcher.applyScores({ [A]: 'N' });

      const second = open({ store: lives.restart(), persist: true });
      assert.deepEqual(second.watcher.applyScores({}), { changed: false, rejected: [] }, 'a valid batch, though the watcher holds no resource yet');
      second.rebuild([[A, B]]);

      assert.equal(tierOf(second.watcher, A), 'N');
    });
  });
}

describe('DSH: the segment a rebuild ends in is told by the entry it started at', () => {
  test('a rebuild whose last segment started at another entry restores nothing though it counts the same segment', () => {
    const { watcher, rebuild } = HOSTS.DSH();
    rebuild([[A], [A, B]]);
    watcher.applyScores({ [B]: 'N' });

    // One more call in the first segment moves the checkpoint to a later entry; both segments hold B.
    rebuild([[A, A], [A, B]]);

    assert.equal(watcher.getStatus().segment, 1, 'precondition: the same local segment number');
    assert.equal(tierOf(watcher, B), 'A');
  });
});
