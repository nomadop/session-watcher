// test/helpers/session-lifecycle-scenarios.js — the scenarios of the session lifecycle: what a host's session table must answer to a sequence of identity facts (`ensure`, `appear`, `dispose`, a switch as `dispose` then `ensure`, repeats, an abort). Each host's test runs them over its own native logs and its own rig; `hosts` says which (`scenariosOf`).
//
// Logs: each host holds the native log of sessions `A` and `B` under the scenario's `id`, in parts. A rig reads the parts grown so far; `grow(name)` adds the next one.
// - `SHAPE.EPOCHS`: part 0 reads the file `shared` and replies, passes a compact boundary (the same in both sessions), reads `shared` and then the session's own file (`onlyA` in A, `onlyB` in B) and replies; parts 1 and 2 each read once more, the own file and then `shared`, and reply. The two sessions use the same tool use ids.
// - `SHAPE.PENDING_CALL`: part 0 is a call reading `shared` with no result yet; part 1 is its result and two calls more, so that the second of the measured ones confirms what the first absorbed.
//
// Rig: `ensure(name)`, `appear(name)`, `grow(name)`, `block(name)`, `unblock(name)`, `rebuild(name)` (the Source is rebuilt under a live entry), `release()` (the grammars a gated rig holds back load), `restart()` (the process ends in order and another takes up the same store), `abort()` (it ends with nothing disposed) and `settle()` resolve once the host has done what it can with them; `dispose(name)` answers the table's promise. `state`, `read`, `ledger`, `archives` and `score` answer or resolve to their value, so a rig behind a process boundary can ask for it. `state(name)` is the entry's state; `read(name)` the reading of a live entry, `{ segment, ledger, continuable, tiers, held, bDefault }` with files by name; `ledger(name)` the session's ledger, live or stored; `archives(name)` its archived segments `{ segment, source, totalTokensRead, paths }`, `source` `live` or `replay`; `cold(name)` opens a session never seen before that holds `name`'s log as it stands and answers its name; `score(name, file, tier)`, `prepare(name)` (a handoff at the session's present) and `lengthen(file)` (the file grows on disk) do what a user or the model would.
import assert from 'node:assert/strict';

export const SHAPE = Object.freeze({ EPOCHS: 'epochs', PENDING_CALL: 'pending-call' });

const spendOf = ledger => ledger.billCycleCount + ledger.billProgress;

const isSettled = async (rig, promise) => {
  let done = false;
  promise.then(() => { done = true; }, () => { done = true; });
  await rig.settle();
  return done;
};

export const LIFECYCLE_SCENARIOS = Object.freeze([
  {
    id: 'switch-back-is-cold',
    name: 'A, B and A again in one process reads A as a cold start of A over the same store does: the wallet is not reset',
    hosts: 'shared', shape: SHAPE.EPOCHS,
    async run(rig) {
      await rig.ensure('A');
      await rig.grow('A');
      await rig.prepare('A');
      await rig.score('A', 'shared', 'R');
      const left = await rig.read('A');
      assert.ok(spendOf(left.ledger) > 0, 'precondition: the wallet integrated A\'s live call');
      assert.equal(typeof left.continuable.token, 'string', 'precondition: A has a handoff to continue into');

      await rig.dispose('A');
      await rig.ensure('B');
      await rig.dispose('B');
      await rig.ensure('A');
      const back = await rig.read('A');
      assert.deepEqual(back, left);

      await rig.restart();
      await rig.ensure('A');
      assert.deepEqual(await rig.read('A'), back);
    },
  },
  {
    id: 'b-reads-its-own-log',
    name: 'B is measured by its own log alone: it holds none of A\'s files, and a tool use id A used is valued at what B read',
    hosts: 'shared', shape: SHAPE.EPOCHS,
    async run(rig) {
      await rig.ensure('A');
      await rig.score('A', 'shared', 'R');
      const a = await rig.read('A');
      await rig.dispose('A');
      rig.lengthen('shared');
      await rig.ensure('B');
      await rig.score('B', 'shared', 'R');
      const b = await rig.read('B');
      assert.deepEqual(a.held, ['onlyA', 'shared']);
      assert.deepEqual(b.held, ['onlyB', 'shared']);
      assert.notEqual(b.bDefault, a.bDefault, 'precondition: the longer file is worth more, and the two own files are alike');

      const cold = await rig.cold('B');
      await rig.score(cold, 'shared', 'R');
      assert.deepEqual(b, await rig.read(cold));
    },
  },
  {
    id: 'scores-leave-and-return',
    name: 'a session\'s scores leave with it and come back with it, though its history passes a compact boundary',
    hosts: 'shared', shape: SHAPE.EPOCHS,
    async run(rig) {
      await rig.ensure('A');
      assert.equal((await rig.read('A')).segment, 1, 'precondition: the log ends in its second epoch');
      await rig.score('A', 'shared', 'N');
      await rig.dispose('A');

      await rig.ensure('B');
      assert.equal((await rig.read('B')).tiers.shared, 'A', 'B inherits none');
      await rig.score('B', 'shared', 'R');
      await rig.dispose('B');

      await rig.ensure('A');
      const back = await rig.read('A');
      assert.equal(back.tiers.shared, 'N');
      await rig.dispose('A');
      await rig.ensure('B');
      assert.equal((await rig.read('B')).tiers.shared, 'R');

      await rig.restart();
      await rig.ensure('A');
      assert.deepEqual(await rig.read('A'), back);
    },
  },
  {
    id: 'same-boundary-inherits-nothing',
    name: 'two sessions whose logs share a compact boundary share no score, and B\'s own survive the rebuild of its Source',
    hosts: 'shared', shape: SHAPE.EPOCHS,
    async run(rig) {
      await rig.ensure('A');
      await rig.score('A', 'shared', 'N');
      await rig.dispose('A');
      await rig.ensure('B');
      const unscored = await rig.read(await rig.cold('B'));
      const scored = await rig.cold('B');
      await rig.score(scored, 'shared', 'N');
      assert.notEqual((await rig.read(scored)).bDefault, unscored.bDefault, 'precondition: scoring the file moves B_default');
      assert.equal((await rig.read('B')).tiers.shared, 'A');
      assert.equal((await rig.read('B')).bDefault, unscored.bDefault);

      await rig.rebuild('B');
      assert.equal((await rig.read('B')).tiers.shared, 'A');
      assert.equal((await rig.read('B')).bDefault, unscored.bDefault);

      await rig.score('B', 'onlyB', 'N');
      const ownScored = await rig.read('B');
      await rig.rebuild('B');
      assert.deepEqual((await rig.read('B')).tiers, { onlyB: 'N', shared: 'A' });
      assert.equal((await rig.read('B')).bDefault, ownScored.bDefault);
    },
  },
  {
    id: 'switch-anchors-the-ledger',
    name: 'the ledger of a session switched to is anchored under it as its frame lands: the calls its log already held are not integrated, the ones after are',
    hosts: 'shared', shape: SHAPE.EPOCHS,
    async run(rig) {
      await rig.ensure('A');
      await rig.grow('A');
      await rig.dispose('A');
      await rig.grow('B');
      await rig.ensure('B');
      const anchored = await rig.read('B');
      assert.equal(anchored.ledger.billProgress, 0);
      assert.equal(anchored.ledger.billCycleCount, 0);
      assert.equal(anchored.ledger.walletLapCount, 0);
      assert.deepEqual(anchored, await rig.read(await rig.cold('B')));

      await rig.grow('B');
      assert.ok(spendOf((await rig.read('B')).ledger) > 0);
    },
  },
  {
    id: 'leaving-archives-once',
    name: 'the segment open as a session is left is archived by its entry\'s disposal, once, and what follows in another session leaves it',
    hosts: 'shared', shape: SHAPE.EPOCHS,
    async run(rig) {
      await rig.ensure('A');
      await rig.grow('A');
      const before = await rig.archives('A');
      await rig.dispose('A');
      await rig.dispose('A');
      const after = await rig.archives('A');
      assert.equal(after.length, before.length + 1);
      assert.equal(after.at(-1).source, 'live');
      assert.equal(after.at(-1).segment, 1);

      await rig.ensure('B');
      await rig.grow('B');
      assert.deepEqual(await rig.archives('A'), after);
    },
  },
  {
    id: 'leaving-waits-for-the-frame',
    name: 'the disposal of a session waits for the frame that waits for its grammar, and the segment it archives holds the file that frame holds',
    hosts: 'shared', shape: SHAPE.PENDING_CALL, gated: true,
    async run(rig) {
      await rig.ensure('A');
      await rig.grow('A');
      const leaving = rig.dispose('A');
      assert.equal(await isSettled(rig, leaving), false);
      assert.deepEqual(await rig.archives('A'), []);

      await rig.release();
      await leaving;
      assert.equal(await rig.state('A'), 'unobserved');
      assert.deepEqual((await rig.archives('A')).map(({ source, paths }) => ({ source, paths })), [{ source: 'live', paths: ['shared'] }]);
    },
  },
  {
    id: 'unreadable-b-leaves-a-archive',
    name: 'B whose Source cannot be read yet is not ready and is read from the start once it can, and neither touches A\'s archive, nor does B\'s later rebuild',
    hosts: 'shared', shape: SHAPE.EPOCHS,
    async run(rig) {
      await rig.ensure('A');
      await rig.grow('A');
      await rig.dispose('A');
      const archived = await rig.archives('A');

      rig.block('B');
      await rig.ensure('B');
      assert.equal(await rig.state('B'), 'bootstrapping');
      assert.equal(await rig.ledger('B'), null);
      assert.deepEqual(await rig.archives('A'), archived);

      await rig.unblock('B');
      assert.deepEqual(await rig.read('B'), await rig.read(await rig.cold('B')));
      await rig.rebuild('B');
      assert.deepEqual(await rig.archives('A'), archived);
    },
  },
  {
    id: 'repeats-are-no-ops',
    name: 'a repeated ensure, a repeated dispose and a dispose of a session never seen change nothing, and an ensure after a disposal reopens the session as it was left',
    hosts: 'shared', shape: SHAPE.EPOCHS,
    async run(rig) {
      await rig.ensure('A');
      await rig.grow('A');
      const first = await rig.read('A');
      await rig.ensure('A');
      assert.deepEqual(await rig.read('A'), first);

      await rig.dispose('A');
      const archived = await rig.archives('A');
      const ledger = await rig.ledger('A');
      await rig.dispose('A');
      await rig.dispose('never');
      assert.deepEqual(await rig.archives('A'), archived);
      assert.deepEqual(await rig.ledger('A'), ledger);
      assert.deepEqual(await rig.archives('never'), []);

      await rig.ensure('A');
      assert.deepEqual(await rig.read('A'), first);
    },
  },
  {
    id: 'abort-rebuilds-from-the-log',
    name: 'a session whose process ended with nothing disposed is rebuilt from its log, the segment it had not archived with it',
    hosts: 'shared', shape: SHAPE.EPOCHS,
    async run(rig) {
      await rig.ensure('A');
      await rig.grow('A');
      await rig.score('A', 'shared', 'N');
      const archived = await rig.archives('A');

      await rig.abort();
      await rig.ensure('A');
      const { ledger, ...rebuilt } = await rig.read('A');
      const cold = await rig.cold('A');
      await rig.score(cold, 'shared', 'N');
      const { ledger: coldLedger, ...reference } = await rig.read(cold);
      assert.deepEqual(rebuilt, reference);
      assert.deepEqual(await rig.archives('A'), archived, 'nothing archived by the abort');

      await rig.dispose('A');
      assert.deepEqual((await rig.archives('A')).map(({ segment }) => segment), [0, 1]);
    },
  },
  {
    id: 'leaving-again-overwrites-the-live-archive',
    name: 'a session left, taken up again and left again archives the same segment twice, the later live archive replacing the earlier',
    hosts: 'shared', shape: SHAPE.EPOCHS,
    async run(rig) {
      await rig.ensure('A');
      await rig.grow('A');
      await rig.dispose('A');
      const [, first] = await rig.archives('A');

      await rig.ensure('A');
      await rig.grow('A');
      await rig.dispose('A');
      const [, second, ...rest] = await rig.archives('A');
      assert.deepEqual(rest, []);
      assert.equal(second.source, 'live');
      assert.equal(second.segment, first.segment);
      assert.ok(second.totalTokensRead > first.totalTokensRead, 'the later value');
    },
  },
  {
    id: 'cold-reopen-keeps-the-live-archive',
    name: 'a session taken up again only to be read back does not turn its segment\'s live archive into a replay one, nor overwrite it',
    hosts: 'shared', shape: SHAPE.EPOCHS,
    async run(rig) {
      await rig.ensure('A');
      await rig.grow('A');
      await rig.dispose('A');
      const live = await rig.archives('A');
      await rig.grow('A');

      const cold = await rig.cold('A');
      await rig.dispose(cold);
      assert.equal((await rig.archives(cold))[1].source, 'replay');
      assert.ok((await rig.archives(cold))[1].totalTokensRead > live[1].totalTokensRead, 'precondition: the log as it stands reads more');

      await rig.ensure('A');
      await rig.dispose('A');
      assert.deepEqual(await rig.archives('A'), live);
    },
  },
  {
    id: 'ended-entry-completes-late',
    name: 'the frame an ended entry still waits on lands nowhere once the session appears anew: the fresh entry reads its log alone',
    hosts: 'dsh', shape: SHAPE.PENDING_CALL, gated: true,
    async run(rig) {
      await rig.ensure('A');
      await rig.grow('A');
      await rig.appear('A');
      await rig.release();
      assert.equal(await rig.state('A'), 'live');
      assert.deepEqual(await rig.read('A'), await rig.read(await rig.cold('A')));
      assert.deepEqual(await rig.archives('A'), []);
    },
  },
]);
