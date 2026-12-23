// The session lifecycle scenarios (`test/helpers/session-lifecycle-scenarios.js`) over `owner.js`: real processes, switched over their pipe and read
// over their HTTP. The owner holds one session, so a disposal is a switch to a session with no transcript, and a cold session is another owner of
// the same Store. A handoff is written to the Store, the owner having no method that prepares one.
import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, chmodSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';

import { continuableOf } from '../lib/auto-handoff/delivery.js';
import { ccReadResultText } from './helpers/attribution-fixtures.js';
import { scenariosOf } from './helpers/handoff-scenarios.js';
import { FAST_POLL, ownerHome, until } from './helpers/owner-pipe.js';
import { LIFECYCLE_SCENARIOS, SHAPE } from './helpers/session-lifecycle-scenarios.js';
import { assistantObservation, assistantToolUse, compactSummary, toolResult, ts, usage, userMessage } from './helpers/transcript-fixtures.js';

const HOLD_GRAMMARS = fileURLToPath(new URL('./helpers/hold-grammars.js', import.meta.url));

// ── The native logs ─────────────────────────────────────────────────────────

const FILES = { shared: 'shared.js', onlyA: 'only-a.js', onlyB: 'only-b.js' };
const linesOf = count => Array.from({ length: count }, (_, at) => `export const value${at} = ${at};`);
const LINES = { shared: linesOf(4), onlyA: linesOf(3), onlyB: linesOf(3) };
const LENGTHENED = linesOf(12);
const textOf = lines => `${lines.join('\n')}\n`;
const jsonl = rows => rows.map(row => `${JSON.stringify(row)}\n`).join('');

// One log, its rows chained in the order written, each read answering the `lines` of its file; a large cached stock, so each live call moves the wallet.
function writer(project, lines) {
  let last = null;
  const chained = (entry) => {
    const row = { ...entry, parentUuid: entry.isCompactSummary ? null : last };
    last = row.uuid;
    return row;
  };
  const stamped = step => ({
    uuid: `a${step}`, messageId: `m${step}`, timestamp: ts(step),
    usage: usage({ input: 2, output: 40, cacheRead: 100_000 + step * 20_000, cacheWrite: 20_000 }),
  });
  const issued = (step, file) => [chained(assistantToolUse({
    ...stamped(step), toolUseId: `toolu_${step}`, name: 'Read', input: { file_path: join(project, FILES[file]) },
  }))];
  const answered = (step, file) => [chained(toolResult({ uuid: `r${step}`, toolUseId: `toolu_${step}`, content: ccReadResultText(lines[file]) }))];
  return {
    opening: () => [chained(userMessage({ uuid: 'u0', text: 'Work on the module.', timestamp: ts(0) }))],
    issued,
    answered,
    read: (step, file) => [...issued(step, file), ...answered(step, file)],
    reply: step => [chained(assistantObservation({ ...stamped(step), blocks: [{ type: 'text', text: 'Done.' }] }))],
    checkpoint: () => [chained(compactSummary({ uuid: 'c1', timestamp: ts(2) }))],
  };
}

const epochs = own => (project, lines) => {
  const { opening, read, reply, checkpoint } = writer(project, lines);
  return [
    [...opening(), ...read(1, 'shared'), ...reply(2), ...checkpoint(), ...read(3, 'shared'), ...read(4, own), ...reply(5)],
    [...read(6, own), ...reply(7)],
    [...read(8, 'shared'), ...reply(9)],
  ];
};

const pendingCall = (project, lines) => {
  const { opening, issued, answered, read, reply } = writer(project, lines);
  return [[...opening(), ...issued(1, 'shared')], [...answered(1, 'shared'), ...read(2, 'shared'), ...reply(3)]];
};

const SHAPES = {
  [SHAPE.EPOCHS]: { A: epochs('onlyA'), B: epochs('onlyB') },
  [SHAPE.PENDING_CALL]: { A: pendingCall, B: pendingCall },
};

// ── The rig ──────────────────────────────────────────────────────────────────

const json = async (entry, path) => entry.owner.json(path);
const apiCalls = async entry => (await json(entry, '/api/status')).apiCalls;
const holds = entry => entry.owner.stderr.split('[gate] held').length - 1;

function createRig(box, { shape, gated = false }) {
  const pathOf = file => join(box.project, FILES[file]);
  const nameOf = path => Object.keys(FILES).find(file => pathOf(file) === path) ?? path;
  const lines = { ...LINES };
  for (const file of Object.keys(lines)) writeFileSync(pathOf(file), textOf(lines[file]));

  // A session's log is written when the session is first named, its reads answering the files as they then stand: one opened after a file grew
  // read the longer file. `grown` counts the parts its transcript holds.
  const logs = new Map();
  const logOf = (name) => {
    if (!logs.has(name) && Object.hasOwn(SHAPES[shape], name)) {
      logs.set(name, { parts: SHAPES[shape][name](box.project, lines), grown: 1 });
      writeFileSync(box.transcript(name), jsonl(logs.get(name).parts[0]));
    }
    return logs.get(name);
  };

  // The owner the scenario switches, and the owner of each cold twin, each with the session it is bound to.
  let main = null;
  const colds = new Map();
  let idles = 0;
  let twins = 0;

  async function launch(name) {
    const owner = box.start(name, { preload: gated ? [FAST_POLL, HOLD_GRAMMARS] : [FAST_POLL] });
    await owner.ready();
    // A client on the stream makes every poll tick read the Source.
    await owner.stream();
    return { owner, bound: name };
  }
  async function switchTo(entry, name) {
    entry.bound = name;
    await entry.owner.bind(name);
  }
  const ownerOf = name => colds.get(name) ?? (main?.bound === name ? main : null);
  const owners = () => [main, ...colds.values()].filter(Boolean);
  async function stop(how) {
    await Promise.all(owners().map(({ owner }) => how(owner)));
    main = null;
    colds.clear();
  }
  const ledgerAt = async (entry, name) => (await json(entry, `/api/debug/rate-lamp/${name}`)).ledger;

  const rig = {
    settle: () => sleep(200),
    async ensure(name) {
      logOf(name);
      if (main === null) main = await launch(name);
      else await switchTo(main, name);
    },
    async dispose(name) {
      const entry = ownerOf(name);
      if (entry === null) return;
      colds.delete(name);
      await switchTo(entry, `idle-${idles += 1}`);
    },
    async grow(name) {
      const log = logOf(name);
      const entry = ownerOf(name);
      const before = entry && await apiCalls(entry);
      const held = entry && holds(entry);
      appendFileSync(box.transcript(name), jsonl(log.parts[log.grown]));
      log.grown += 1;
      // The frame lands, or waits for a grammar that is held back.
      if (entry) await until(async () => holds(entry) > held || (await apiCalls(entry)) > before, `grow ${name}`);
    },
    block(name) {
      logOf(name);
      chmodSync(box.transcript(name), 0o000);
    },
    async unblock(name) {
      chmodSync(box.transcript(name), 0o644);
      const entry = ownerOf(name);
      await until(async () => (await apiCalls(entry)) > 0, `unblock ${name}`);
    },
    async rebuild(name) {
      const path = box.transcript(name);
      writeFileSync(`${path}.next`, readFileSync(path));
      renameSync(`${path}.next`, path);
      await (await ownerOf(name).owner.stream()).next('tick', 2);
    },
    async release() { for (const { owner } of owners()) owner.child.kill('SIGUSR2'); },
    restart: () => stop(owner => owner.end()),
    abort: () => stop(owner => owner.kill('SIGKILL')),
    async state(name) {
      const entry = ownerOf(name);
      if (entry === null) return 'unobserved';
      return (await apiCalls(entry)) > 0 ? 'live' : 'bootstrapping';
    },
    async read(name) {
      const entry = ownerOf(name);
      assert.notEqual(entry, null, name);
      const buckets = await json(entry, '/api/buckets');
      assert.equal(buckets.session_id, name);
      const { candidates } = await json(entry, '/api/score-candidates');
      const { stateKey, billProgress, billCycleCount, walletPhase, walletLapCount } = await ledgerAt(entry, name);
      return {
        segment: buckets.segment,
        ledger: { stateKey, billProgress, billCycleCount, walletPhase, walletLapCount },
        continuable: continuableOf(box.stored(store => store.loadHandoffBySession(name)), buckets.segment),
        tiers: Object.fromEntries(candidates.map(({ key, tier }) => [nameOf(key), tier])),
        held: buckets.paths.map(({ path }) => nameOf(path)).sort(),
        bDefault: buckets.bDefault,
      };
    },
    async ledger(name) {
      const entry = ownerOf(name);
      return (entry ? await ledgerAt(entry, name) : box.stored(store => store.load(name, 'ledger'))) ?? null;
    },
    archives(name) {
      return box.stored((store) => {
        const held = store._db.prepare('SELECT path FROM profile_paths WHERE session_id = ? AND segment = ?');
        return store.getProfileSegments(name).map(({ segment, archiveSource, totalTokensRead }) => ({
          segment, source: archiveSource, totalTokensRead, paths: held.all(name, segment).map(row => nameOf(row.path)).sort(),
        }));
      });
    },
    async cold(name) {
      const twin = `${name}-cold-${twins += 1}`;
      writeFileSync(box.transcript(twin), readFileSync(box.transcript(name)));
      colds.set(twin, await launch(twin));
      return twin;
    },
    async score(name, file, tier) {
      const res = await ownerOf(name).owner.http('/api/user-overrides', { method: 'POST', body: { scores: { [pathOf(file)]: tier } } });
      assert.equal(res.status, 200, await res.text());
    },
    async prepare(name) {
      const { segment } = await rig.read(name);
      box.stored(store => store.insertHandoff({
        sessionId: name, segment, loadToken: `token-${name}`, createdAt: Date.now(), pathsToKeep: '[]',
        summary: 'The module is read.', nextTask: 'Change it.', summaryTokens: 5, searchTerms: '',
      }));
    },
    lengthen(file) {
      lines[file] = LENGTHENED;
      writeFileSync(pathOf(file), textOf(LENGTHENED));
    },
  };
  return rig;
}

for (const scenario of scenariosOf('cc', LIFECYCLE_SCENARIOS)) {
  test(`${scenario.id}: ${scenario.name}`, async (t) => {
    const box = ownerHome();
    t.after(() => box.close());
    await scenario.run(createRig(box, scenario));
  });
}
