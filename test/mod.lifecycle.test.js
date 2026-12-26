// What the Claude Code Mod (`hooks/register.js`) does with its owner: start, readiness, the pipe's failures, the switch of sessions, the
// settings and the status line. Each case drives the Mod through `helpers/cc-mod-host.js` with an owner it speaks for; the last runs the built
// Mod against the built owner over a real pipe.
import test from 'node:test';
import assert from 'node:assert/strict';

import { CHECKPOINT_WAIT_MS } from '../lib/constants.js';
import { OWNER_EXIT } from '../lib/harness/claude-code/owner-rpc.js';
import { BUILT_MOD, PLUGIN_ROOT, elementsOf, modHost, realChild, settle } from './helpers/cc-mod-host.js';
import { ownerHome, until } from './helpers/owner-pipe.js';

const UNKNOWN = { state: 'unknown' };
const ON = { autoHandoff: true, bucketScoreCalibration: true };

// A Mod whose owner has said `hello`.
async function serving(t, { options = ON, isInteractive = true, ...rest } = {}) {
  const host = modHost(rest);
  t.after(() => host.unload());
  const mod = await host.load(options);
  await host.start({ isInteractive });
  host.child.hello();
  await settle();
  return { host, mod, owner: host.child };
}

// The answer the Mod yields for one request, the owner answering `result`.
async function asked(host, mod, owner, method, params, result = { fine: true }) {
  const nth = owner.requests(method).length + 1;
  const reply = mod.request(host.$, method, params);
  owner.answer(await owner.received(method, nth), result);
  return reply;
}

const flagsOf = owner => owner.argv.slice(2);
const boundOf = owner => owner.requests('bind').map(request => request.params.sessionId);

// Holds the next call of `host.$[noun][verb]` before it runs, or with `after` before its answer reaches the caller, until released.
function hold(host, noun, verb, { after = false } = {}) {
  const call = host.$[noun][verb];
  const { promise, resolve } = Promise.withResolvers();
  host.$[noun][verb] = async (...args) => {
    host.$[noun][verb] = call;
    if (!after) await promise;
    const answer = await call(...args);
    if (after) await promise;
    return answer;
  };
  return resolve;
}

test('the owner is started with the session, hook environment, settings and continue, and reads unknown until hello', async (t) => {
  const host = modHost({ env: { PATH: '/bin', CLAUDE_PROJECT_DIR: '/p' } });
  t.after(() => host.unload());
  const mod = await host.load(ON);
  assert.deepEqual(await host.start(), { cwd: PLUGIN_ROOT }, 'the start is passed on');
  const owner = host.child;
  assert.deepEqual(owner.argv.slice(0, 2), ['node', `${PLUGIN_ROOT}/dist/owner.js`]);
  assert.deepEqual(flagsOf(owner), ['--session', 'A', '--continue', 'auto', '--auto-handoff', '--bucket-score-calibration']);
  assert.deepEqual(owner.env, { PATH: '/bin', CLAUDE_PROJECT_DIR: '/p' });

  const early = mod.request(host.$, 'guard', { toolName: 'Read' });
  await settle();
  assert.deepEqual(owner.sent, [], 'nothing is sent before hello');
  assert.deepEqual(await early, UNKNOWN);
  assert.equal(mod.enabled(), false);
  assert.equal(await host.statusLine(), 'engine', 'no notice for an owner still starting');

  owner.hello();
  await settle();
  assert.equal(mod.enabled(), true);
  assert.deepEqual(await asked(host, mod, owner, 'guard', { toolName: 'Read' }), { fine: true });
  const [sent] = owner.requests('guard');
  assert.deepEqual(sent.params, { toolName: 'Read', sessionId: 'A' });
});

test('the settings are the ones register was given, and the automatic handoff is on only on a host that continues', async (t) => {
  for (const [options, isInteractive, flags, on] of [
    [ON, true, ['--continue', 'auto', '--auto-handoff', '--bucket-score-calibration'], true],
    [ON, false, ['--continue', 'none', '--auto-handoff', '--bucket-score-calibration'], false],
    [{ autoHandoff: false, bucketScoreCalibration: false }, true, ['--continue', 'auto'], false],
    [{}, true, ['--continue', 'auto'], false],
    [{ reminderCadence: 'Most aggressive' }, true, ['--continue', 'auto', '--reminder-cadence', 'Most aggressive'], false],
  ]) {
    const { host, mod, owner } = await serving(t, { options, isInteractive });
    assert.deepEqual(flagsOf(owner).slice(2), flags);
    assert.equal(mod.enabled(), on);
    assert.equal(host.patterns.includes('config.set'), false);
  }
});

test('a reload opens a new owner that reads the new settings, and the old read loop ends on the exit', async (t) => {
  const { host, mod: before, owner } = await serving(t, { options: { autoHandoff: false } });
  await host.load({ autoHandoff: true });
  await host.start();
  assert.equal(host.children.length, 2);
  assert.notEqual(host.child, owner);
  assert.ok(flagsOf(host.child).includes('--auto-handoff'));
  assert.deepEqual(await before.request(host.$, 'guard', {}), UNKNOWN);
  assert.deepEqual(owner.sent, [], 'the old pipe is retired');
});

test('an owner that cannot be opened leaves every reading unknown and the session starting', async (t) => {
  const host = modHost();
  t.after(() => host.unload());
  const mod = await host.load(ON);
  host.openError = 'spawn node ENOENT';
  assert.deepEqual(await host.start(), { cwd: PLUGIN_ROOT });
  assert.equal(await host.statusLine(), mod.PIPE_STOPPED_NOTICE);
  assert.deepEqual(host.invalidations, ['ui.render'], 'redrawn with no line cached');
  assert.deepEqual(await mod.request(host.$, 'guard', {}), UNKNOWN);
  assert.deepEqual((await mod.loadSession(host.$, { id: 'A' })).bound, UNKNOWN, 'a load that keeps the id the owner was to start with');
  assert.deepEqual((await mod.loadSession(host.$, { id: 'B' })).bound, UNKNOWN);
  assert.equal(await host.statusLine(), mod.PIPE_STOPPED_NOTICE, 'the notice stays through a switch');
});

for (const [exit, notice] of [
  ['UNSUPPORTED_NODE', 'UNSUPPORTED_NODE_NOTICE'],
  ['LOCK_TIMEOUT', 'LOCK_TIMEOUT_NOTICE'],
  ['FATAL', 'PIPE_STOPPED_NOTICE'],
]) {
  test(`an owner that exits ${exit} before hello has the status line draw ${notice}`, async (t) => {
    const host = modHost();
    t.after(() => host.unload());
    const mod = await host.load(ON);
    await host.start();
    host.child.exit(OWNER_EXIT[exit]);
    await settle();
    assert.equal(await host.statusLine(), mod[notice]);
    assert.deepEqual(host.invalidations, ['ui.render']);
  });
}

test('a switch made while the owner is being opened is bound once the pipe is open', async (t) => {
  const host = modHost();
  t.after(() => host.unload());
  const mod = await host.load(ON);
  const open = hold(host, 'process', 'open');
  const started = host.start();
  await settle();
  const loading = mod.loadSession(host.$, { id: 'B' });
  await settle();
  open();
  await started;

  const request = await host.child.received('bind');
  assert.ok(flagsOf(host.child).join(' ').startsWith('--session A '));
  assert.deepEqual(request.params, { sessionId: 'B' });
  host.child.answer(request, { ok: true });
  assert.deepEqual((await loading).bound, { ok: true });
});

test('a load made before the session has started does not wait for the owner, which starts with the session bound then', async (t) => {
  const host = modHost();
  t.after(() => host.unload());
  const mod = await host.load(ON);
  let loaded;
  void mod.loadSession(host.$, { id: 'B' }).then((answer) => { loaded = answer; });
  await settle();
  assert.deepEqual(loaded, { result: { id: 'B' }, bound: UNKNOWN });
  await host.start();
  assert.ok(flagsOf(host.child).join(' ').startsWith('--session B '));
  assert.deepEqual(host.child.sent, []);
});

test('an owner that answers unknown or an error is healthy: the answer is passed on and the pipe stays', async (t) => {
  const { host, mod, owner } = await serving(t);
  host.session.id = 'B';
  assert.deepEqual(await asked(host, mod, owner, 'guard', {}, UNKNOWN), UNKNOWN);
  assert.equal(owner.requests('guard')[0].params.sessionId, 'B', 'the session id the Mod reads now, switched or not');

  const failed = mod.request(host.$, 'step', {});
  owner.refuse(await owner.received('step'), { code: 'internal', message: 'boom' });
  assert.deepEqual(await failed, { state: 'unknown', error: { code: 'internal', message: 'boom' } });

  assert.deepEqual(await asked(host, mod, owner, 'guard', {}), { fine: true });
});

test('the owner\'s exit retires the pipe: unknown, the status line\'s notice, nothing more taken or sent', async (t) => {
  const { host, mod, owner } = await serving(t);
  owner.statusLine('A', 1);
  await settle();
  assert.equal(await host.statusLine(), 'measuring… :1');
  const drawn = host.invalidations.length;
  const pending = mod.request(host.$, 'stop', {});
  await owner.received('stop');
  assert.equal(mod.enabled(), true);

  owner.exit(1);
  await settle();
  assert.deepEqual(await pending, UNKNOWN);
  assert.equal(mod.enabled(), false);
  assert.equal(await host.statusLine(), mod.PIPE_STOPPED_NOTICE);
  assert.equal(host.invalidations.length, drawn + 1);

  const sent = owner.sent.length;
  owner.statusLine('A', 2);
  await settle();
  assert.equal(await host.statusLine(), mod.PIPE_STOPPED_NOTICE);
  let reads = 0;
  const id = host.$.session.id;
  host.$.session.id = () => { reads += 1; return id(); };
  const later = mod.request(host.$, 'guard', {});
  await settle();
  assert.equal(owner.sent.length, sent);
  assert.deepEqual(await later, UNKNOWN);
  assert.equal(reads, 0, 'no host call for a retired pipe');
});

test('a send that fails leaves its own request unknown and the pipe in use', async (t) => {
  const { host, mod, owner } = await serving(t);
  const pending = mod.request(host.$, 'stop', {});
  const stop = await owner.received('stop');
  owner.failSend = 'too much waits on this pipe';
  assert.deepEqual(await mod.request(host.$, 'guard', {}), UNKNOWN);
  owner.failSend = null;
  owner.answer(stop, { fine: true });
  assert.deepEqual(await pending, { fine: true });
  assert.deepEqual(await asked(host, mod, owner, 'guard', {}), { fine: true });
  assert.deepEqual(host.logs.map(({ to }) => to), ['debug']);
});

test('a request waits past the owner\'s checkpoint wait, a stage, a bind and a tool past a request\'s deadline', async (t) => {
  const { host, mod, owner } = await serving(t);
  const guard = mod.request(host.$, 'guard', {});
  const request = await owner.received('guard');
  await host.clock.advance(CHECKPOINT_WAIT_MS);
  owner.answer(request, { allow: false });
  assert.deepEqual(await guard, { allow: false });

  const staged = mod.request(host.$, 'stage', {});
  const stage = await owner.received('stage');
  await host.clock.advance(mod.REQUEST_DEADLINE_MS);
  owner.answer(stage, { token: 't' });
  assert.deepEqual(await staged, { token: 't' });

  const run = mod.request(host.$, 'tool', {});
  const tool = await owner.received('tool');
  await host.clock.advance(mod.TOOL_DEADLINE_MS - 1);
  owner.answer(tool, { result: 'read' });
  assert.deepEqual(await run, { result: 'read' });

  const switched = mod.loadSession(host.$, { id: 'B' });
  const bind = await owner.received('bind');
  await host.clock.advance(mod.REQUEST_DEADLINE_MS);
  owner.answer(bind, { ok: true });
  assert.deepEqual((await switched).bound, { ok: true });
});

// One switch of this Mod's own, its hook skipped by the host or entered: one `bind`, and the caller takes that bind's outcome.
for (const ownHook of ['skipped', 'entered']) {
  for (const [answer, settleBind, outcome] of [
    ['its answer', async (owner, request) => owner.answer(request, { ok: true }), { ok: true }],
    ['its error', async (owner, request) => owner.refuse(request, { code: 'internal' }), { state: 'unknown', error: { code: 'internal' } }],
    ['its deadline', async (owner, request, host, mod) => host.clock.advance(mod.BIND_DEADLINE_MS), UNKNOWN],
  ]) {
    test(`the Mod's own load, its hook ${ownHook}: one bind of the new session, the caller taking ${answer}`, async (t) => {
      const { host, mod, owner } = await serving(t);
      host.ownHook = ownHook;
      const loading = mod.loadSession(host.$, { id: 'B' });
      const request = await owner.received('bind');
      assert.deepEqual(request.params, { sessionId: 'B' });
      await settleBind(owner, request, host, mod);
      await settle();
      assert.equal(owner.requests('bind').length, 1);
      assert.deepEqual(await loading, { result: { id: 'B' }, bound: outcome });
      if (answer === 'its deadline') {
        // The owner reads the bind and switches all the same; its late answer finds no request.
        owner.statusLine('B', 3);
        owner.answer(request, { ok: true });
        assert.deepEqual(await asked(host, mod, owner, 'guard', {}), { fine: true });
        assert.equal(await host.statusLine(), 'measuring… :3');
        assert.equal(owner.requests('bind').length, 1, 'the bind is not sent again');
      }
    });
  }
}

test('a load answered after the session has moved on leaves the owner there and its caller unknown, and a switch back binds', async (t) => {
  const { host, mod, owner } = await serving(t);
  // This Mod's own A→B: the hook binds B, and the host answers the caller only after another switch.
  host.ownHook = 'entered';
  const answerCaller = hold(host, 'session', 'load', { after: true });
  const first = mod.loadSession(host.$, { id: 'B' });
  owner.answer(await owner.received('bind'), { ok: true });
  await settle();
  const other = host.emit('session.load', { id: 'C' }, host.core);
  owner.answer(await owner.received('bind', 2), { ok: true });
  await other;

  answerCaller();
  await settle();
  assert.deepEqual(boundOf(owner), ['B', 'C']);
  assert.deepEqual(await first, { result: { id: 'B' }, bound: UNKNOWN });

  const back = mod.loadSession(host.$, { id: 'B' });
  owner.answer(await owner.received('bind', 3), { ok: true });
  assert.deepEqual((await back).bound, { ok: true });
  assert.deepEqual(boundOf(owner), ['B', 'C', 'B']);
});

test('a reading of the session answered late does not take the owner back from the session switched to meanwhile', async (t) => {
  const { host, mod, owner } = await serving(t);
  const answerRead = hold(host, 'session', 'id', { after: true });
  const first = mod.loadSession(host.$, { id: 'B' });
  await settle();
  const other = host.emit('session.load', { id: 'C' }, host.core);
  await settle();
  answerRead();
  await settle();

  assert.deepEqual(boundOf(owner), ['B', 'C']);
  for (const request of owner.requests('bind')) owner.answer(request, { ok: true });
  assert.deepEqual(await first, { result: { id: 'B' }, bound: UNKNOWN });
  await other;
});

test('a bind answered after the host has switched again, the owner not yet sent that session, leaves its load\'s caller unknown', async (t) => {
  const { host, mod, owner } = await serving(t);
  const first = mod.loadSession(host.$, { id: 'B' });
  const toB = await owner.received('bind');
  const answerRead = hold(host, 'session', 'id', { after: true });
  const other = host.emit('session.load', { id: 'C' }, host.core);
  await settle();
  assert.deepEqual(boundOf(owner), ['B']);

  owner.answer(toB, { ok: true });
  await settle();
  answerRead();
  owner.answer(await owner.received('bind', 2), { ok: true });
  assert.deepEqual(await first, { result: { id: 'B' }, bound: UNKNOWN });
  await other;
  assert.deepEqual(boundOf(owner), ['B', 'C']);
});

// A switch whose session cannot be read: the pipe is retired, and the load's own answer or error is what the caller gets.
for (const [load, run] of [
  ['answered', async (host, mod) => {
    assert.deepEqual(await mod.loadSession(host.$, { id: 'B' }), { result: { id: 'B' }, bound: UNKNOWN });
  }],
  ['rejected', async (host) => {
    const rejects = async () => { host.session.id = 'B'; throw new Error('note refused'); };
    await assert.rejects(host.emit('session.load', {}, rejects), /note refused/);
  }],
]) {
  test(`a session that cannot be read after a load that ${load} retires the pipe`, async (t) => {
    const { host, mod, owner } = await serving(t);
    owner.statusLine('A', 1);
    await settle();
    host.$.session.id = async () => { throw new Error('session.id refused'); };

    await run(host, mod);
    assert.equal(mod.enabled(), false);
    assert.equal(await host.statusLine(), mod.PIPE_STOPPED_NOTICE);
    assert.deepEqual(owner.sent, []);
  });
}

test('a load by anyone else is taken in the hook, once the engine has switched', async (t) => {
  const { host, owner } = await serving(t);
  let swap;
  const loaded = host.emit('session.load', { messages: [] }, () => new Promise((resolve) => { swap = resolve; }));
  await settle();
  assert.equal(owner.requests('bind').length, 0, 'no bind before the engine answers');
  host.session.id = 'C';
  swap({ id: 'C' });
  owner.answer(await owner.received('bind'), { ok: true });
  assert.deepEqual(await loaded, { id: 'C' });
  assert.deepEqual(owner.requests('bind')[0].params, { sessionId: 'C' });
});

test('a skipped load, one that keeps the id, and a session\'s end send no bind', async (t) => {
  const { host, mod, owner } = await serving(t);
  host.core = async () => ({ skip: 'refused' });
  assert.deepEqual(await mod.loadSession(host.$, { id: 'B' }), { result: { skip: 'refused' } });
  assert.deepEqual(await host.emit('session.load', { id: 'B' }, host.core), { skip: 'refused' });
  await host.emit('session.load', { id: 'A' }, async () => ({ id: 'A' }));
  host.session.id = 'B';
  await host.emit('session.end', { reason: 'clear' });
  assert.equal(owner.requests('bind').length, 0);
});

test('a load that rejects after the session switched still switches the owner, and one that did not switch does not', async (t) => {
  for (const byHook of [false, true]) {
    const { host, mod, owner } = await serving(t);
    const load = core => (byHook ? host.emit('session.load', {}, core) : (host.core = core, mod.loadSession(host.$, {})));
    await assert.rejects(load(async () => { throw new Error('refused'); }), /refused/);
    assert.equal(owner.requests('bind').length, 0);

    const rejected = load(async () => { host.session.id = 'B'; throw new Error('note refused'); });
    const failed = assert.rejects(rejected, /note refused/);
    owner.answer(await owner.received('bind'), { ok: true });
    await failed;
    assert.deepEqual(owner.requests('bind').map(request => request.params.sessionId), ['B']);
  }
});

test('the status line draws the pushed reading of the bound session with a clickable dashboard link and asks the owner nothing', async (t) => {
  const { host, owner } = await serving(t);
  assert.equal(await host.statusLine('their command'), 'their command');

  owner.statusLine('A', 1);
  await settle();
  assert.equal(host.invalidations.at(-1), 'ui.render');
  assert.match(await host.statusLine(), /^measuring… :1/);
  const links = elementsOf(await host.statusTree()).filter(node => node.type === 'Link');
  assert.deepEqual(links.map(link => link.href), ['http://127.0.0.1:1']);
  owner.statusLine('Z', 2);
  await settle();
  assert.match(await host.statusLine(), /^measuring… :1/);
  assert.deepEqual(owner.sent, []);
});

test('while the automatic handoff is off the first of the drawn lines ends with its mark, the host\'s text and the notice with none', async (t) => {
  const reminded = { reliable: true, L: 120_000, B: 40_000, lamp: 'amber', phase: 0.5, br: 0.14, u: 2.5, gEma: 2100, mf: 0.3, alert: 'reminder' };
  // Whatever the calibration's switch.
  for (const options of [{ bucketScoreCalibration: true }, { autoHandoff: false, bucketScoreCalibration: false }]) {
    const { host, mod, owner } = await serving(t, { options });
    assert.equal(await host.statusLine(), 'engine');
    owner.statusLine('A', 1, reminded);
    await settle();
    const [first, second] = (await host.statusLine()).split('\n');
    assert.ok(first.endsWith(`:1 ${mod.AUTO_HANDOFF_OFF_MARK}`), JSON.stringify(options));
    assert.equal(second, '↻ reminder');
    owner.exit(1);
    await settle();
    assert.equal(await host.statusLine(), mod.PIPE_STOPPED_NOTICE);
  }
});

test('a light theme, or `auto` over a light terminal background, draws the status line in other colours than a dark one', async (t) => {
  const coloursUnder = async (theme, env) => {
    const { host, owner } = await serving(t, { env });
    host.theme = theme;
    owner.statusLine('A', 1);
    await settle();
    return elementsOf(await host.statusTree()).map(node => node.color).filter(Boolean);
  };
  const dark = await coloursUnder('dark', { PATH: '/bin' });
  const light = await coloursUnder('light', { PATH: '/bin' });
  assert.notDeepEqual(light, dark);
  assert.deepEqual(await coloursUnder('auto', { PATH: '/bin', COLORFGBG: '0;15' }), light);
  assert.deepEqual(await coloursUnder('auto', { PATH: '/bin' }), dark);
});

test('under a non-empty NO_COLOR the status line is drawn with no colour', async (t) => {
  for (const [noColor, plain] of [['1', true], ['', false]]) {
    const { host, owner } = await serving(t, { env: { PATH: '/bin', NO_COLOR: noColor } });
    owner.statusLine('A', 1);
    await settle();
    const coloured = elementsOf(await host.statusTree()).some(node => node.color !== undefined || node.backgroundColor !== undefined);
    assert.equal(coloured, !plain, JSON.stringify(noColor));
  }
});

test('a switch clears the status line at once and takes no push of the session it left', async (t) => {
  const { host, mod, owner } = await serving(t);
  owner.statusLine('A', 1);
  await settle();
  const drawn = host.invalidations.length;

  const loading = mod.loadSession(host.$, { id: 'B' });
  const request = await owner.received('bind');
  assert.equal(await host.statusLine(), 'engine');
  assert.equal(host.invalidations.length, drawn + 1);
  owner.statusLine('A', 2);
  await settle();
  assert.equal(await host.statusLine(), 'engine');
  owner.statusLine('B', 3);
  await settle();
  assert.equal(await host.statusLine(), 'measuring… :3');
  owner.answer(request, { ok: true });
  await loading;
  assert.equal(await host.statusLine(), 'measuring… :3', 'the switch pushes no line of its own to wait for');
});

test('the built Mod opens the built owner, switches it and draws its status line', async (t) => {
  const box = ownerHome();
  const host = modHost({ entry: BUILT_MOD, spawnChild: realChild, clock: 'real', env: box.env(), cwd: box.project });
  t.after(async () => { await host.unload(); await host.child?.exited; await box.close(); });
  const mod = await host.load(ON);
  await host.start();
  // Sent before `hello`: the owner reads it once it serves.
  const { bound } = await mod.loadSession(host.$, { id: 'B' });
  assert.deepEqual(bound, { ok: true, old_session_id: 'A', new_session_id: 'B' });

  await until(async () => (await host.statusLine()) !== 'engine', 'the status line of B');
  const hrefs = elementsOf(await host.statusTree()).filter(node => node.type === 'Link').map(link => link.href);
  assert.match(hrefs.join(), /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.deepEqual(await mod.request(host.$, 'guard', { toolName: 'Read' }), { allow: true });

  await host.unload();
  assert.equal(await host.child.exited, 0);
});
