// The deliveries of the Claude Code Mod (`hooks/register.js`): the continuation at a stop point, run where the session reads idle, and
// `/sw-continue` and `/sw-load <token>`, each run by the timer its command sets; and the list a bare `/sw-load` draws above the prompt. The cases drive the Mod through `helpers/cc-mod-host.js` with an owner they speak for; the last ones run the built Mod against the built
// owner over a real pipe and Store.
import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { CONTINUE_REFUSAL, CONTINUE_REFUSAL_TEXT } from '../lib/auto-handoff/delivery.js';
import { LOAD_COMMAND_DESCRIPTION, NOT_FRESH } from '../lib/auto-handoff/load-plan.js';
import { HANDOFF_TASK_PREVIEW_CHARS } from '../lib/constants.js';
import { LOAD_READ_NOTE, MARK_DATA, NOTE_VERSION, PAYLOAD_NOTE } from '../lib/harness/claude-code/markers.js';
import { createLineReader, encodeLine } from '../lib/harness/claude-code/owner-rpc.js';
import { loadedLead, loadedTokenOf } from '../lib/loaded-lead.js';
import { BUILT_MOD, modHost, realChild, settle } from './helpers/cc-mod-host.js';
import { ownerHome, until } from './helpers/owner-pipe.js';
import {
  assistantObservation, assistantToolUse, queuedNote, sentNote, toolResult, ts, usage, userMessage,
} from './helpers/transcript-fixtures.js';

const ON = { autoHandoff: true, bucketScoreCalibration: false };
const OFF = { autoHandoff: false, bucketScoreCalibration: false };
const SW = 'mcp__session-watcher__';

async function serving(t, options = ON, start = {}) {
  const host = modHost();
  t.after(() => host.unload());
  const mod = await host.load(options);
  await host.start(start);
  host.child.hello();
  await settle();
  return { host, mod, owner: host.child };
}

// The next request of `method` the case has not read before.
function asked(owner, method) {
  owner.seen = owner.seen ?? {};
  owner.seen[method] = (owner.seen[method] ?? 0) + 1;
  return owner.received(method, owner.seen[method]);
}

async function reply(owner, method, result) {
  const request = await asked(owner, method);
  owner.answer(request, result);
  return request.params;
}

// The methods of the requests written after `hello`, but for the `guard`s of the calls.
const methodsOf = owner => owner.sent.map(({ method }) => method).filter(method => method !== 'guard');
const notices = host => host.logs.filter(({ to }) => to === 'transcript').map(({ text }) => text);
const debugLog = host => host.logs.filter(({ to }) => to === 'debug').map(({ text }) => text).join('\n');
const kindsOf = events => events.map(event => Object.keys(event)[0]);
const appendsOf = host => host.events.flatMap(event => (event.append === undefined ? [] : [event.append]));

const staged = (token = 'tok', blocks = [{ key: '/p/a.js', text: '/p/a.js\n1: a' }, { key: '/p/b.js', text: '/p/b.js\n1: b' }]) => ({
  token, revision: 3, payload: `{"summary":"s","load_token":"${token}"}`, batch: { blocks, reads: blocks.length },
  followup: { skipped: [{ path: 'gone.js', reason: 'no regular file at this path' }], unread: [], skills: [], empty: false }, rules: 'THE RULES',
});

// One turn of the main loop of one tool call, then its end and the idle in the order `order`; answers the promise of the second.
async function turnEnds(host, owner, { turnId = 'turn', call = 'c1', order = 'complete-first', reason = 'answer' } = {}) {
  await host.turnStart({ turnId });
  await host.state('busy');
  const used = host.toolCall('Read', { id: call });
  owner.answer(await asked(owner, 'guard'), { allow: true });
  await used;
  if (order === 'complete-first') {
    await host.complete({ turnId, reason });
    return { done: host.state('idle') };
  }
  await host.state('idle');
  return { done: host.complete({ turnId, reason }) };
}

// The exchange of a stop point up to the load: the handoff chosen, staged and confirmed.
async function chosen(owner, token = 'tok', answer = staged(token)) {
  await reply(owner, 'stop', { token });
  await reply(owner, 'stage', answer);
  await reply(owner, 'recheck', { ready: true });
}

test('a stop point delivers once both turn.complete and idle are in, in either order: stage, recheck, load, bind, commit, kept reads, follow-up', async (t) => {
  for (const order of ['complete-first', 'idle-first']) {
    const { host, mod, owner } = await serving(t);
    const { done } = await turnEnds(host, owner, { order });
    assert.deepEqual(await reply(owner, 'stop', { token: 'tok' }), { checkpoint: ['c1'], sessionId: 'A' }, order);
    assert.deepEqual(await reply(owner, 'stage', staged()), { token: 'tok', sessionId: 'A' });
    assert.deepEqual(await reply(owner, 'recheck', { ready: true }), { token: 'tok', checkpoint: ['c1'], sessionId: 'A' });
    assert.deepEqual(await reply(owner, 'bind', { ok: true }), { sessionId: 'fresh-1' });
    assert.deepEqual(await reply(owner, 'commit', { committed: true }), { token: 'tok', revision: 3, sessionId: 'fresh-1' });
    await done;

    assert.deepEqual(kindsOf(host.events), ['load', 'append', 'append', 'submit']);
    const [{ load }, , , { submit }] = host.events;
    const place = mod.LOAD_PLACE_TEXT('tok', true);
    assert.deepEqual(load, { messages: [{ role: 'user', text: `${place}\n\n${staged().payload}`, toolUses: [] }] });
    assert.ok(place.startsWith(loadedLead('tok')));
    assert.deepEqual(appendsOf(host), staged().batch.blocks.map(({ key, text }) => (
      { type: 'user', name: LOAD_READ_NOTE, content: [{ type: 'text', text }], data: { v: NOTE_VERSION, path: key } })));
    assert.deepEqual(submit, { text: `${place}\n\nTHE RULES`, wait: false });
    assert.equal(loadedTokenOf(submit.text), 'tok');
    assert.deepEqual(notices(host), [mod.CONTINUED_NOTICE('tok')]);

    // The idle after the switch delivers nothing more.
    await host.state('idle');
    assert.deepEqual(methodsOf(owner), ['stop', 'stage', 'recheck', 'bind', 'commit']);
  }
});

test('a plain idle, a subagent\'s turn end, a turn that did not answer, a turn begun before the idle and a host that cannot continue deliver nothing', async (t) => {
  const { host, owner } = await serving(t);
  await host.state('busy');
  await host.state('idle');
  await host.complete({ agentId: 'sub' });
  await host.state('idle');
  for (const reason of ['aborted', 'error', 'refusal']) {
    await (await turnEnds(host, owner, { call: reason, reason })).done;
  }
  // The stop point of a turn is gone once the next begins.
  await host.turnStart({ turnId: 't1' });
  await host.complete({ turnId: 't1' });
  await host.turnStart({ turnId: 't2' });
  await host.state('idle');
  await settle();
  assert.deepEqual(methodsOf(owner), []);
  // A subagent's turn neither.
  await host.turnStart({ turnId: 't3' });
  await host.complete({ turnId: 't3' });
  await host.turnStart({ turnId: 's', agentId: 'sub' });
  const done = host.state('idle');
  await reply(owner, 'stop', {});
  await done;

  const sdk = await serving(t, ON, { isInteractive: false });
  await (await turnEnds(sdk.host, sdk.owner)).done;
  assert.deepEqual(methodsOf(sdk.owner), []);
});

test('a stop point the owner answers unknown is left, and the next one continues', async (t) => {
  const { host, owner } = await serving(t);
  const first = await turnEnds(host, owner, { turnId: 't1', call: 'c1' });
  await reply(owner, 'stop', { state: 'unknown' });
  await first.done;
  assert.deepEqual(host.events, []);
  assert.deepEqual(notices(host), []);

  const second = await turnEnds(host, owner, { turnId: 't2', call: 'c2' });
  await chosen(owner);
  await reply(owner, 'bind', { ok: true });
  await reply(owner, 'commit', { committed: true });
  await second.done;
  assert.deepEqual(kindsOf(host.events), ['load', 'append', 'append', 'submit']);
});

test('the precheck: a handoff no longer ready, a session switched since the turn, or the automatic handoff off switches and commits nothing', async (t) => {
  const { host, owner } = await serving(t);
  const first = await turnEnds(host, owner, { turnId: 't1', call: 'c1' });
  await reply(owner, 'stop', { token: 'tok' });
  await reply(owner, 'stage', staged());
  await reply(owner, 'recheck', { ready: false });
  await first.done;

  // The id is read again once `recheck` is answered: the stop point of `A` does not load from another session.
  const second = await turnEnds(host, owner, { turnId: 't2', call: 'c2' });
  await reply(owner, 'stop', { token: 'tok' });
  await reply(owner, 'stage', staged());
  const recheck = await asked(owner, 'recheck');
  host.session.id = 'Z';
  owner.answer(recheck, { ready: true });
  await second.done;

  assert.deepEqual(host.events, []);
  assert.deepEqual(methodsOf(owner).filter(method => method === 'commit' || method === 'bind'), []);

  const off = await serving(t, OFF);
  const third = await turnEnds(off.host, off.owner);
  await chosen(off.owner);
  await third.done;
  assert.deepEqual(off.host.events, []);
  assert.deepEqual(methodsOf(off.owner), ['stop', 'stage', 'recheck']);
  assert.equal(off.mod.enabled(), false);
});

test('a load that switches nothing is declined, one that rejects after switching is partial, and neither commits or continues', async (t) => {
  const run = async (core) => {
    const { host, mod, owner } = await serving(t);
    host.core = core(host);
    const { done } = await turnEnds(host, owner);
    await chosen(owner);
    await settle();
    if (owner.requests('bind').length > 0) await reply(owner, 'bind', { ok: true });
    await done;
    assert.deepEqual(kindsOf(host.events), ['load']);
    assert.deepEqual(methodsOf(owner).filter(method => method === 'commit'), []);
    return { host, mod, owner };
  };
  for (const core of [() => async () => ({ skip: 'interrupted' }), () => async () => { throw new Error('a turn is running'); }]) {
    const { host, mod } = await run(core);
    assert.deepEqual(notices(host), [mod.DECLINED_NOTICE('tok')]);
    assert.ok(mod.DECLINED_NOTICE('tok').includes(mod.RELOAD_GUIDANCE('tok')));
  }
  const switched = await run(host => async () => { host.session.id = 'B'; throw new Error('a note was denied'); });
  assert.deepEqual(notices(switched.host), [switched.mod.PARTIAL_NOTICE('tok')]);
  assert.ok(switched.mod.PARTIAL_NOTICE('tok').includes(switched.mod.RELOAD_GUIDANCE('tok')));
  assert.deepEqual(switched.owner.requests('bind').map(({ params }) => params.sessionId), ['B'], 'the owner follows the switch');

  // The id cannot be read after the rejection: nothing is committed or continued, and the failure is logged.
  const lost = await run(host => async () => { host.$.session.id = async () => { throw new Error('no session'); }; throw new Error('gone'); });
  assert.deepEqual(notices(lost.host), [lost.mod.PARTIAL_NOTICE('tok')]);
  assert.match(debugLog(lost.host), /no session|not read/);
});

test('a bind that gets no answer is its own outcome: nothing is committed, appended or continued', async (t) => {
  const { host, mod, owner } = await serving(t);
  const { done } = await turnEnds(host, owner);
  await chosen(owner);
  await asked(owner, 'bind');
  await host.clock.advance(mod.BIND_DEADLINE_MS);
  await done;
  assert.deepEqual(kindsOf(host.events), ['load']);
  assert.deepEqual(methodsOf(owner), ['stop', 'stage', 'recheck', 'bind']);
  assert.deepEqual(notices(host), [mod.BIND_FAILED_NOTICE('tok')]);
  assert.ok(mod.BIND_FAILED_NOTICE('tok').includes(mod.RELOAD_GUIDANCE('tok')));
});

test('a commit refused or unanswered ends the delivery with nothing appended or continued', async (t) => {
  for (const answer of [{ failed: { reason: 'Loading failed: handoff_delivery_unavailable' } }, undefined]) {
    const { host, mod, owner } = await serving(t);
    const { done } = await turnEnds(host, owner);
    await chosen(owner);
    await reply(owner, 'bind', { ok: true });
    const commit = await asked(owner, 'commit');
    if (answer === undefined) await host.clock.advance(mod.REQUEST_DEADLINE_MS);
    else owner.answer(commit, answer);
    await done;
    assert.deepEqual(kindsOf(host.events), ['load']);
    assert.deepEqual(notices(host), [mod.COMMIT_FAILED_NOTICE('tok')]);
    assert.ok(mod.COMMIT_FAILED_NOTICE('tok').includes(mod.RELOAD_GUIDANCE('tok')));
    assert.equal(owner.requests('commit').length, 1, 'sent once');
  }
});

test('after the commit, a kept read that is not appended and a follow-up that does not enter leave the delivery as it stands', async (t) => {
  const run = async (arrange) => {
    const { host, mod, owner } = await serving(t);
    arrange(host);
    const { done } = await turnEnds(host, owner);
    await chosen(owner);
    await reply(owner, 'bind', { ok: true });
    await reply(owner, 'commit', { committed: true });
    await done;
    assert.deepEqual(kindsOf(host.events), ['load', 'append', 'append', 'submit']);
    assert.deepEqual(methodsOf(owner), ['stop', 'stage', 'recheck', 'bind', 'commit']);
    return { host, mod };
  };
  for (const failing of [async () => ({ deny: 'another mod' }), async () => { throw new Error('lost'); }]) {
    const answers = [failing];
    const { host, mod } = await run((host) => { host.append = async args => (answers.shift() ?? (async () => ({ uuid: 'r' })))(args); });
    assert.deepEqual(notices(host), [mod.KEPT_READ_FAILED_NOTICE('tok', ['/p/a.js'])]);
  }
  for (const failing of [async () => ({ drop: 'a Stop stands' }), async () => { throw new Error('refused'); }]) {
    const { host, mod } = await run((host) => { host.submit = failing; });
    assert.deepEqual(notices(host), [mod.FOLLOWUP_FAILED_NOTICE('tok')]);
  }
});

test('a load the owner refuses at a stop point is told with its reason and no guidance, the handoff kept', async (t) => {
  const { host, mod, owner } = await serving(t);
  const { done } = await turnEnds(host, owner);
  await reply(owner, 'stop', { token: 'tok' });
  await reply(owner, 'stage', { failed: { reason: 'Loading failed: corrupt_handoff' } });
  await done;
  assert.deepEqual(host.events, []);
  assert.deepEqual(notices(host), [mod.LOAD_FAILED_NOTICE('tok', 'Loading failed: corrupt_handoff')]);
  assert.ok(!notices(host)[0].includes(mod.RELOAD_GUIDANCE('tok')));
});

// ── /sw-continue ──

test('both commands are registered for the terminal alone', async (t) => {
  const { host, mod } = await serving(t);
  assert.deepEqual(host.commands.map(({ name, isTerminalOnly, description }) => [name, isTerminalOnly, description]), [
    ['sw-load', true, LOAD_COMMAND_DESCRIPTION], ['sw-continue', true, mod.CONTINUE_COMMAND_DESCRIPTION],
  ]);
});

// `/name args` typed, and the timer the command set run: what it delivers is then under way.
async function typed(host, name, args = '') {
  await host.command(name, args);
  await host.clock.advance(0);
}

test('/sw-continue only registers, and its timer switches into the latest handoff once, with no session.state, whatever the automatic switch', async (t) => {
  const { host, mod, owner } = await serving(t, OFF);
  await host.command('sw-continue');
  await settle();
  assert.deepEqual(methodsOf(owner), []);
  assert.deepEqual(host.events, []);

  await host.clock.advance(0);
  assert.deepEqual(await reply(owner, 'continuable', { token: 'tok' }), { sessionId: 'A' });
  assert.deepEqual(await reply(owner, 'stage', staged()), { token: 'tok', sessionId: 'A' });
  assert.deepEqual(await reply(owner, 'continuable', { token: 'tok' }), { sessionId: 'A' });
  await reply(owner, 'bind', { ok: true });
  assert.deepEqual(await reply(owner, 'commit', { committed: true }), { token: 'tok', revision: 3, sessionId: 'fresh-1' });
  await settle();
  await host.state('idle');
  assert.deepEqual(kindsOf(host.events), ['load', 'append', 'append', 'submit']);
  assert.deepEqual(methodsOf(owner), ['continuable', 'stage', 'continuable', 'bind', 'commit']);
  assert.deepEqual(notices(host), [mod.CONTINUED_NOTICE('tok')]);
});

// The exchange of a `/sw-continue` after its first `continuable`, `tok` answered to it, to the end of the delivery.
async function continued(owner) {
  await reply(owner, 'stage', staged());
  await reply(owner, 'continuable', { token: 'tok' });
  await reply(owner, 'bind', { ok: true });
  await reply(owner, 'commit', { committed: true });
  await settle();
}

test('a stop point that comes while /sw-continue is in flight waits for it: nothing more once the command has switched', async (t) => {
  const { host, owner } = await serving(t);
  await typed(host, 'sw-continue');
  const first = await asked(owner, 'continuable');
  await (await turnEnds(host, owner)).done;
  await settle();
  assert.deepEqual(methodsOf(owner), ['continuable']);
  owner.answer(first, { token: 'tok' });
  await continued(owner);
  await host.state('idle');
  assert.deepEqual(methodsOf(owner), ['continuable', 'stage', 'continuable', 'bind', 'commit']);
  assert.equal(kindsOf(host.events).filter(kind => kind === 'load').length, 1);
});

test('a stop point left by a refused /sw-continue runs once the session reads idle', async (t) => {
  const { host, owner } = await serving(t);
  await typed(host, 'sw-continue');
  const first = await asked(owner, 'continuable');
  await host.turnStart();
  await host.state('busy');
  await host.complete();
  owner.answer(first, { refusal: 'no-handoff' });
  await settle();
  assert.deepEqual(methodsOf(owner), ['continuable'], 'the session does not read idle');
  const done = host.state('idle');
  assert.deepEqual(await reply(owner, 'stop', {}), { checkpoint: [], sessionId: 'A' });
  await done;
});

test('a command that comes while a stop point is in flight goes ahead of the stop point that comes after it', async (t) => {
  const { host, owner } = await serving(t);
  const first = await turnEnds(host, owner, { turnId: 't1', call: 'c1' });
  const stop = await asked(owner, 'stop');
  await (await turnEnds(host, owner, { turnId: 't2', call: 'c2' })).done;
  await typed(host, 'sw-continue');
  assert.deepEqual(methodsOf(owner), ['stop']);
  owner.answer(stop, {});
  await reply(owner, 'continuable', { refusal: 'no-handoff' });
  assert.deepEqual((await reply(owner, 'stop', {})).checkpoint, ['c2']);
  await first.done;
  assert.deepEqual(methodsOf(owner), ['stop', 'continuable', 'stop']);
});

test('commands typed while a delivery is in flight each run, in the order typed, ahead of the stop point', async (t) => {
  const { host, mod, owner } = await serving(t);
  await typed(host, 'sw-continue');
  const first = await asked(owner, 'continuable');
  await (await turnEnds(host, owner)).done;
  await typed(host, 'sw-load', 'tok');
  await typed(host, 'sw-continue');
  assert.deepEqual(methodsOf(owner), ['continuable']);
  owner.answer(first, { refusal: 'no-handoff' });
  await reply(owner, 'stage', { failed: { reason: NOT_FRESH } });
  await reply(owner, 'continuable', { refusal: 'stale-handoff' });
  await reply(owner, 'stop', {});
  await settle();
  assert.deepEqual(methodsOf(owner), ['continuable', 'stage', 'continuable', 'stop']);
  assert.deepEqual(notices(host), [CONTINUE_REFUSAL_TEXT[CONTINUE_REFUSAL.NO_HANDOFF], NOT_FRESH, CONTINUE_REFUSAL_TEXT[CONTINUE_REFUSAL.STALE_HANDOFF]]);
});

test('a stop point whose delivery a new turn overtakes switches and commits nothing, though the session reads idle again', async (t) => {
  const { host, owner } = await serving(t);
  const { done } = await turnEnds(host, owner, { turnId: 't1', call: 'c1' });
  await reply(owner, 'stop', { token: 'tok' });
  await reply(owner, 'stage', staged());
  const recheck = await asked(owner, 'recheck');
  await (await turnEnds(host, owner, { turnId: 't2', call: 'c2', reason: 'aborted' })).done;
  owner.answer(recheck, { ready: true });
  await settle();
  assert.deepEqual(host.events, []);
  await done;
  assert.deepEqual(methodsOf(owner), ['stop', 'stage', 'recheck']);
  assert.deepEqual(notices(host), []);
});

test('a session switched to under a turn.complete takes no stop point of the turn', async (t) => {
  const { host, owner } = await serving(t);
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  await host.turnStart();
  await host.state('busy');
  const completing = host.emit('turn.complete', { turnId: 'turn', reason: 'answer', answer: '' }, async () => { await held; return { text: '' }; });
  await settle();
  host.session.id = 'B';
  const switched = host.emit('session.load', {}, async () => ({ id: 'B' }));
  await reply(owner, 'bind', { ok: true });
  await switched;
  await host.state('idle');
  release();
  await completing;
  await settle();
  assert.deepEqual(methodsOf(owner), ['bind']);
});

test('/sw-continue tells what it refuses: no handoff, a stale one, one the owner cannot read or that changed, a session switched since', async (t) => {
  const { host, mod, owner } = await serving(t);
  const run = async (...answers) => {
    host.logs.length = 0;
    await typed(host, 'sw-continue');
    for (const [method, answer] of answers) await reply(owner, method, answer);
    await settle();
    return notices(host);
  };
  assert.deepEqual(await run(['continuable', { refusal: 'no-handoff' }]), [CONTINUE_REFUSAL_TEXT[CONTINUE_REFUSAL.NO_HANDOFF]]);
  assert.deepEqual(await run(['continuable', { refusal: 'stale-handoff' }]), [CONTINUE_REFUSAL_TEXT[CONTINUE_REFUSAL.STALE_HANDOFF]]);
  assert.deepEqual(await run(['continuable', { state: 'unknown' }]), [mod.CONTINUE_RETRY_NOTICE]);
  assert.deepEqual(await run(['continuable', { token: 'tok' }], ['stage', staged()], ['continuable', { token: 'newer' }]), [mod.CONTINUE_RETRY_NOTICE]);
  assert.deepEqual(await run(['continuable', { token: 'tok' }], ['stage', { state: 'unknown' }]), [mod.CONTINUE_RETRY_NOTICE]);

  // Switched after the command: every request names the session it was typed in, and nothing is loaded.
  await host.command('sw-continue');
  host.session.id = 'Z';
  await host.clock.advance(0);
  assert.deepEqual(await reply(owner, 'continuable', { token: 'tok' }), { sessionId: 'A' });
  await reply(owner, 'stage', staged());
  await reply(owner, 'continuable', { token: 'tok' });
  await settle();
  assert.deepEqual(host.events, []);

  const sdk = await serving(t, ON, { isInteractive: false });
  const answer = await sdk.host.command('sw-continue');
  assert.equal(answer.text, sdk.mod.CONTINUE_UNSUPPORTED_NOTICE);
  await sdk.host.clock.advance(0);
  assert.deepEqual(methodsOf(sdk.owner), []);
});

// ── /sw-load ──

test('/sw-load only registers, and its timer stages, appends the payload and the kept reads, then commits, with no session.state and no turn', async (t) => {
  const { host, mod, owner } = await serving(t);
  await host.command('sw-load', ' tok ');
  await settle();
  // The command itself asked and appended nothing: what is asked now is the timer's.
  assert.deepEqual(methodsOf(owner), []);
  assert.deepEqual(host.events, []);

  await host.clock.advance(0);
  assert.deepEqual(await reply(owner, 'stage', staged()), { token: 'tok', manual: { turnOpen: false }, sessionId: 'A' });
  assert.deepEqual(await reply(owner, 'commit', { committed: true }), { token: 'tok', revision: 3, sessionId: 'A' });
  await settle();
  const place = mod.LOAD_PLACE_TEXT('tok', true);
  const [payload, ...reads] = appendsOf(host);
  assert.deepEqual(payload, { type: 'user', name: PAYLOAD_NOTE, content: [{ type: 'text', text: `${place}\n\n${staged().payload}\n\nTHE RULES` }], data: MARK_DATA });
  assert.deepEqual(reads.map(({ name, data }) => [name, data.path]), [[LOAD_READ_NOTE, '/p/a.js'], [LOAD_READ_NOTE, '/p/b.js']]);
  assert.deepEqual(kindsOf(host.events), ['append', 'append', 'append']);
  assert.deepEqual(notices(host), [mod.LOADED_NOTICE('tok', { reads: 2, files: 2, skipped: 1 })]);

  await host.state('idle');
  assert.deepEqual(methodsOf(owner), ['stage', 'commit']);
});

test('an idle takes no command: it is the command\'s timer that delivers it', async (t) => {
  const { host, owner } = await serving(t);
  await host.command('sw-load', 'tok');
  await host.command('sw-continue');
  await host.state('busy');
  await host.state('idle');
  await settle();
  assert.deepEqual(methodsOf(owner), []);
  assert.deepEqual(host.events, []);
});

test('/sw-load writes nothing where a turn has begun since the command, whatever the stage answers, but for a session switched since', async (t) => {
  const { host, mod, owner } = await serving(t);
  const run = async (answer, { during = true, switched } = {}) => {
    host.logs.length = 0;
    await host.command('sw-load', 'tok');
    if (!during) await host.turnStart({ turnId: 'early' });
    await host.clock.advance(0);
    const stage = await asked(owner, 'stage');
    assert.equal(stage.params.manual.turnOpen, !during);
    if (during) await host.turnStart({ turnId: 'late' });
    if (switched !== undefined) host.session.id = switched;
    owner.answer(stage, answer);
    await settle();
    assert.deepEqual(host.events, []);
    return notices(host);
  };
  assert.deepEqual(await run(staged(), { during: false }), [NOT_FRESH]);
  for (const answer of [staged(), { failed: { reason: 'several handoffs' } }, { state: 'unknown' }]) {
    assert.deepEqual(await run(answer), [NOT_FRESH]);
  }
  assert.deepEqual(await run({ failed: { reason: 'several handoffs' } }, { switched: 'Z' }), [mod.LOAD_RETRY_NOTICE]);
  assert.deepEqual(owner.requests('commit'), []);
  assert.equal(mod.enabled(), true);
});

test('/sw-load tells a refusal as it is, and asks to run it again where nothing can have been appended', async (t) => {
  const { host, mod, owner } = await serving(t);
  // `switched` is the session the host has bound by the time the stage is answered.
  const run = async (answer, { switched } = {}) => {
    host.logs.length = 0;
    host.events.length = 0;
    await typed(host, 'sw-load', 'tok');
    const stage = await asked(owner, 'stage');
    if (switched !== undefined) host.session.id = switched;
    owner.answer(stage, answer);
    await settle();
    return notices(host);
  };
  assert.deepEqual(await run({ failed: { reason: NOT_FRESH } }), [NOT_FRESH]);
  assert.deepEqual(host.events, []);
  assert.deepEqual(await run({ state: 'unknown' }), [mod.LOAD_RETRY_NOTICE]);
  assert.deepEqual(host.events, []);
  assert.deepEqual(await run(staged(), { switched: 'Z' }), [mod.LOAD_RETRY_NOTICE]);
  assert.deepEqual(host.events, []);
  host.session.id = 'A';
  host.append = async () => ({ deny: 'another mod' });
  const [refused] = await run(staged());
  assert.equal(refused, mod.LOAD_REFUSED_NOTICE('another mod'));
  assert.ok(!refused.includes(mod.RELOAD_GUIDANCE('tok')));
  assert.equal(host.events.length, 1, 'nothing after a refused payload');
  assert.deepEqual(owner.requests('commit'), []);
});

test('/sw-load once the payload may be in the session: a failed or unanswered append, a kept read not appended, and a commit refused or unanswered all point elsewhere', async (t) => {
  const run = async ({ append, commit }) => {
    const { host, mod, owner } = await serving(t);
    if (append !== undefined) host.append = append;
    await typed(host, 'sw-load', 'tok');
    await reply(owner, 'stage', staged());
    if (commit !== undefined) {
      const request = await asked(owner, 'commit');
      if (commit === null) await host.clock.advance(mod.REQUEST_DEADLINE_MS);
      else owner.answer(request, commit);
    }
    await settle();
    assert.equal(owner.requests('commit').length, commit === undefined ? 0 : 1);
    const [notice, ...rest] = notices(host);
    assert.deepEqual(rest, []);
    assert.ok(notice.includes(mod.RELOAD_GUIDANCE('tok')), notice);
    return { notice, mod };
  };
  const unknown = await run({ append: async () => { throw new Error('the reply was lost'); } });
  assert.equal(unknown.notice, unknown.mod.LOAD_PARTIAL_NOTICE('tok'));
  for (const failing of [async () => ({ deny: 'another mod' }), async () => { throw new Error('lost'); }]) {
    let n = 0;
    const kept = await run({ append: async args => (++n === 2 ? failing(args) : { uuid: 'r' }) });
    assert.equal(kept.notice, kept.mod.LOAD_PARTIAL_NOTICE('tok'));
  }
  const refused = await run({ commit: { failed: { reason: 'Loading failed: handoff_delivery_unavailable' } } });
  assert.equal(refused.notice, refused.mod.NOT_DELIVERED_NOTICE('tok', 'Loading failed: handoff_delivery_unavailable'));
  const silent = await run({ commit: null });
  assert.equal(silent.notice, silent.mod.DELIVERY_UNKNOWN_NOTICE('tok'));
});

// ── A bare /sw-load ──

const listed = (loadToken, { age = '5 min ago', nextTask = null, deliveredAt = null } = {}) => ({ loadToken, age, nextTask, deliveredAt });

// A bare `/sw-load` answered `answer` by the owner within the command's own dispatch: no timer is run.
async function browse(host, owner, answer) {
  const run = host.command('sw-load', '  ');
  const params = await reply(owner, 'handoffs', answer);
  await run;
  return params;
}

// The lines the band draws, each one element of its column, or null where the Mod's hook passes.
const linesOf = drawn => drawn?.children.map(({ children }) => children) ?? null;
const bandOf = (host, options) => linesOf(host.band(options));
const currentOf = lines => lines.filter(line => line.startsWith('❯ ')).map(line => line.split(' ')[1]);
// The handoffs `t1` to `t<total>`, those past the first `undelivered` delivered.
const many = (total, undelivered) => Array.from({ length: total }, (_, i) => listed(`t${i + 1}`, { deliveredAt: i < undelivered ? null : 5 }));

test('a bare /sw-load asks for the project\'s handoffs and draws them above the prompt within the command, grouped, the first row current', async (t) => {
  const { host, mod, owner } = await serving(t);
  assert.equal(host.band(), null);
  const task = `port the\n\t parser\u0007 ${'x'.repeat(HANDOFF_TASK_PREVIEW_CHARS)}`;
  const items = [listed('amber', { nextTask: task }), listed('birch', { age: '2d ago', deliveredAt: 5 })];
  assert.deepEqual(await browse(host, owner, { items }), { sessionId: 'A' });
  assert.ok(host.invalidations.includes('ui.render'));

  const shown = task.replace(/[\s\u0007]+/g, ' ').slice(0, HANDOFF_TASK_PREVIEW_CHARS);
  assert.deepEqual(bandOf(host, { bodyColumns: 200 }), [
    mod.PICKER_HEADING, mod.PICKER_UNDELIVERED, `❯ amber · 5 min ago · ${shown}`, mod.PICKER_DELIVERED, '  birch · 2d ago', mod.PICKER_POSITION(1, 2),
  ]);
  const [, , amber, , birch] = host.band().children;
  assert.deepEqual([amber.inverse, amber.wrap, birch.inverse, birch.wrap], [true, 'truncate', false, 'truncate']);
  // A narrow band holds the whole heading in more rows.
  const narrow = bandOf(host, { bodyColumns: 40 });
  const head = narrow.slice(0, narrow.indexOf(mod.PICKER_UNDELIVERED));
  assert.ok(head.length > 1 && head.every(line => line.length <= 40), narrow.join('\n'));
  assert.equal(head.join(' '), mod.PICKER_HEADING);
  assert.deepEqual([methodsOf(owner), host.events, notices(host)], [['handoffs'], [], []]);
});

test('while the list is open the arrows move and stop at the ends, Enter fills the load command running nothing, and Esc closes; closed, every key goes on', async (t) => {
  const { host, owner } = await serving(t);
  const all = [['up'], ['down'], ['return'], ['escape'], ['a']];
  const closed = () => all.map(([key]) => host.press(key).passed);
  assert.deepEqual(closed(), all.map(() => true));

  await browse(host, owner, { items: many(3, 1) });
  assert.deepEqual(currentOf(bandOf(host)), ['t1']);
  const move = (key) => {
    const before = host.invalidations.length;
    assert.equal(host.press(key).passed, false);
    assert.equal(host.invalidations.length, before + 1);
    return currentOf(bandOf(host));
  };
  assert.deepEqual([move('up'), move('down'), move('down'), move('down'), move('up')], [['t1'], ['t2'], ['t3'], ['t3'], ['t2']]);
  assert.deepEqual(host.events, []);

  assert.equal(host.press('return').passed, false);
  await settle();
  assert.deepEqual(host.events, [{ fill: { text: '/sw-load t2' } }]);
  assert.equal(host.band(), null);
  assert.deepEqual(closed(), all.map(() => true));

  // Run again, the list opens with the rows of then, at its first.
  await browse(host, owner, { items: many(2, 2) });
  assert.deepEqual(currentOf(bandOf(host)), ['t1']);
  assert.equal(host.press('escape').passed, false);
  assert.equal(host.band(), null);
  assert.deepEqual(closed(), all.map(() => true));
  assert.equal(host.events.length, 1);
  assert.deepEqual(methodsOf(owner), ['handoffs', 'handoffs']);
});

test('any other key, or one with a modifier, closes the list and goes on to the host', async (t) => {
  const { host, owner } = await serving(t);
  for (const [key, modifiers] of [['h'], ['tab'], ['down', { shift: true }], ['up', { meta: true }], ['return', { ctrl: true }], ['escape', { meta: true }]]) {
    await browse(host, owner, { items: many(2, 2) });
    assert.ok(host.band(), key);
    assert.equal(host.press(key, modifiers).passed, true, key);
    assert.equal(host.band(), null, key);
    assert.equal(host.press('down').passed, true, key);
  }
  assert.deepEqual(host.events, []);
});

test('the list takes no more rows than the band and half the terminal allow, the current row always among them', async (t) => {
  const { host, mod, owner } = await serving(t);
  const total = 81;
  await browse(host, owner, { items: many(total, 3) });
  for (let at = 1; at <= total; at += 1) {
    for (const [rows, maxRows] of [[40, 15], [20, 5], [40, 100], [9, 100], [100, 6], [100, 4], [100, 3], [100, 2], [100, 1]]) {
      const lines = bandOf(host, { rows, maxRows });
      const budget = Math.min(maxRows, Math.floor(rows / 2));
      const where = `${at} in ${rows}x${maxRows}: ${lines.join(' | ')}`;
      assert.ok(lines.length <= budget, where);
      assert.deepEqual(currentOf(lines), [`t${at}`], where);
      // A budget with room left holds as many handoffs as there are: no row of it stands empty but the one a group name would take alone.
      assert.ok(lines.length >= budget - 1, where);
      // What yields first: the heading, then the position line, then the group name.
      const group = at <= 3 ? mod.PICKER_UNDELIVERED : mod.PICKER_DELIVERED;
      const row = lines.findIndex(line => line.startsWith('❯ '));
      assert.equal(lines.includes(mod.PICKER_HEADING), budget >= 4, where);
      assert.equal(lines.includes(mod.PICKER_POSITION(at, total)), budget >= 3, where);
      assert.equal(lines.slice(0, row).findLast(line => line === mod.PICKER_UNDELIVERED || line === mod.PICKER_DELIVERED), budget >= 2 ? group : undefined, where);
    }
    host.press('down');
  }
});

const KEYS = ['up', 'down', 'return', 'escape'];

test('a key pressed before the list is first drawn closes it and goes on to the host', async (t) => {
  const { host, owner } = await serving(t);
  for (const key of KEYS) {
    await browse(host, owner, { items: many(2, 2) });
    assert.equal(host.press(key).passed, true, key);
    assert.equal(host.band(), null, key);
  }
  assert.deepEqual(host.events, []);
});

// A collapsed band still takes the tree, so the chord that expands it has a row to act on.
const HIDDEN = [['collapsed', { isCollapsed: true }, true], ['held by a survey', { hasSurvey: true }, false],
  ['with no row', { maxRows: 0 }, false], ['on a terminal too short', { rows: 1 }, false]];

test('a list the band cannot show is told once, takes no key, and shows where a later draw has room', async (t) => {
  const { host, mod, owner } = await serving(t);
  for (const [name, hidden, drawn] of HIDDEN) {
    host.logs.length = 0;
    await browse(host, owner, { items: many(3, 3) });
    for (let draw = 0; draw < 3; draw += 1) assert.equal(host.band(hidden) !== null, drawn, name);
    assert.deepEqual(notices(host), [mod.PICKER_HIDDEN_NOTICE], name);

    assert.deepEqual(currentOf(bandOf(host)), ['t1'], name);
    assert.equal(host.press('down').passed, false, name);
    assert.deepEqual(currentOf(bandOf(host)), ['t2'], name);
    // Hidden again, it is told again, and the key that then comes closes it.
    host.band(hidden);
    assert.equal(notices(host).length, 2, name);
    assert.equal(host.press('return').passed, true, name);
    assert.equal(host.band(), null, name);
  }
  for (const key of KEYS) {
    await browse(host, owner, { items: many(2, 2) });
    host.band({ isCollapsed: true });
    assert.equal(host.press(key).passed, true, key);
    assert.equal(host.band(), null, key);
  }
  assert.deepEqual(host.events, []);
});

test('a draw of the band on another surface draws nothing of the list and gives the terminal no key', async (t) => {
  const { host, owner } = await serving(t);
  for (const before of [[], [{ isCollapsed: true }]]) {
    await browse(host, owner, { items: many(2, 2) });
    for (const draw of before) host.band(draw);
    assert.equal(host.band({ surface: 'mobile' }), null);
    assert.equal(host.press('return').passed, true);
  }
  assert.deepEqual(host.events, []);
});

test('a bare /sw-load run again takes the list before it down, whatever it is answered', async (t) => {
  const { host, mod, owner } = await serving(t);
  for (const [answer, notice] of [[{ items: [] }, mod.NO_HANDOFFS_NOTICE], [null, mod.LOAD_RETRY_NOTICE]]) {
    await browse(host, owner, { items: many(2, 2) });
    assert.ok(host.band());
    host.logs.length = 0;
    const run = host.command('sw-load');
    const request = await asked(owner, 'handoffs');
    assert.equal(host.band(), null, 'taken down before the owner answers');
    assert.equal(host.press('return').passed, true);
    if (answer === null) await host.clock.advance(mod.REQUEST_DEADLINE_MS);
    else owner.answer(request, answer);
    await run;
    assert.deepEqual([notices(host), host.band()], [[notice], null]);
  }
});

test('a switch of the session takes the list down', async (t) => {
  const { host, owner } = await serving(t);
  await browse(host, owner, { items: many(2, 2) });
  assert.ok(host.band());
  const switched = host.emit('session.load', {}, host.core);
  await reply(owner, 'bind', { ok: true });
  await switched;
  assert.equal(host.band(), null);
  assert.equal(host.press('return').passed, true);
  assert.deepEqual(host.events, []);
});

test('a bare /sw-load with no handoff or no answer of the owner tells it and draws nothing', async (t) => {
  const { host, mod, owner } = await serving(t);
  const run = async (answer) => {
    host.logs.length = 0;
    await browse(host, owner, answer);
    assert.equal(host.band(), null);
    return notices(host);
  };
  assert.deepEqual(await run({ items: [] }), [mod.NO_HANDOFFS_NOTICE]);
  assert.deepEqual(await run({ state: 'unknown' }), [mod.LOAD_RETRY_NOTICE]);
  // Another plugin may deny the read of the session's id, which every request of the owner starts with.
  host.logs.length = 0;
  host.$.session.id = async () => { throw new Error('identity denied'); };
  await host.command('sw-load');
  assert.deepEqual(notices(host), [mod.LOAD_RETRY_NOTICE]);
  assert.equal(host.band(), null);
});

test('a throw at the call of an append is an unconfirmed append, and of a session read an unread session', async (t) => {
  const unappended = () => { throw new Error('not callable'); };

  const load = await serving(t);
  load.host.$.session.append = unappended;
  await typed(load.host, 'sw-load', 'tok');
  await reply(load.owner, 'stage', staged());
  await settle();
  assert.deepEqual(notices(load.host), [load.mod.LOAD_PARTIAL_NOTICE('tok')]);
  assert.deepEqual(load.owner.requests('commit'), []);

  const kept = await serving(t);
  const appending = kept.host.$.session.append;
  let appends = 0;
  kept.host.$.session.append = args => (++appends === 1 ? unappended() : appending(args));
  const resumed = await turnEnds(kept.host, kept.owner);
  await chosen(kept.owner);
  await reply(kept.owner, 'bind', { ok: true });
  await reply(kept.owner, 'commit', { committed: true });
  await resumed.done;
  assert.deepEqual(kindsOf(kept.host.events), ['load', 'append', 'submit']);
  assert.deepEqual(notices(kept.host), [kept.mod.KEPT_READ_FAILED_NOTICE('tok', ['/p/a.js'])]);

  const lost = await serving(t);
  lost.host.core = async () => {
    lost.host.$.session.id = () => { throw new Error('no session'); };
    throw new Error('gone');
  };
  const rejected = await turnEnds(lost.host, lost.owner);
  await chosen(lost.owner);
  await rejected.done;
  assert.deepEqual(notices(lost.host), [lost.mod.PARTIAL_NOTICE('tok')]);

  const unread = await serving(t);
  unread.host.$.session.id = () => { throw new Error('no session'); };
  await unread.host.turnStart();
  await unread.host.complete();
  await unread.host.state('idle');
  assert.deepEqual(methodsOf(unread.owner), []);
});

// ── Through the built Mod and owner ──

const jsonl = rows => rows.map(row => `${JSON.stringify(row)}\n`).join('');

// The built Mod and owner over session `A`, whose log is `rows(project)`, or none yet where `rows` is null. A load binds `B`, whose transcript the
// host opens with the load's note queued; an append lands in the bound session's transcript, and where there is none the host holds it until a row
// is written out, here the Mod's first transcript notice. `created` states whether a transcript of `A` stood when that notice was written. The
// clock is moved by hand, so no deadline passes on its own.
async function built(t, { options = ON, rows = () => [userMessage({ uuid: 'u1', text: 'go', timestamp: ts(1) })], spawnChild = realChild } = {}) {
  const box = ownerHome();
  const host = modHost({ entry: BUILT_MOD, spawnChild, env: box.env(), cwd: box.project });
  t.after(async () => { await host.unload(); await host.child?.exited; await box.close(); });
  writeFileSync(join(box.project, 'a.js'), 'const a = 1;\n');
  if (rows !== null) writeFileSync(box.transcript('A'), jsonl(rows(box)));
  let n = 0;
  host.core = async () => {
    host.session.id = 'B';
    writeFileSync(box.transcript('B'), jsonl([queuedNote({ rowUuid: 'q1', parentUuid: null, data: undefined, text: 'note', timestamp: ts(5) })]));
    return { id: 'B' };
  };
  const held = [];
  const created = [];
  host.append = async ({ message }) => {
    const uuid = `p${n += 1}`;
    const row = sentNote({ rowUuid: uuid, parentUuid: null, name: message.name, data: message.data, text: message.content[0].text, timestamp: ts(6) });
    if (existsSync(box.transcript(host.session.id))) appendFileSync(box.transcript(host.session.id), jsonl([row]));
    else held.push(row);
    return { message, uuid };
  };
  const { log } = host.$.ui;
  host.$.ui.log = (text, options) => {
    if (options?.to !== 'debug' && held.length > 0) {
      created.push(existsSync(box.transcript(host.session.id)));
      writeFileSync(box.transcript(host.session.id), jsonl(held.splice(0)));
    }
    log(text, options);
  };
  const mod = await host.load(options);
  await host.start();
  await until(() => host.invalidations.length > 0, 'the owner serves');
  const record = token => box.stored(store => store.getHandoffByToken(token));
  return { box, host, mod, delivered: token => record(token).deliveredSessionId ?? null, record, created };
}

// `A` with an entry note, and a handoff it then prepares through the Mod's tool, its call and answer written to the log.
async function preparedReady(t, options = ON, { spawnChild } = {}) {
  const rig = await built(t, {
    options,
    spawnChild,
    rows: box => [
      userMessage({ uuid: 'u1', text: 'go', timestamp: ts(1) }),
      assistantObservation({ uuid: 'a0', parentUuid: 'u1', messageId: 'm0', timestamp: ts(2), blocks: [{ type: 'text', text: 'ok' }] }),
      sentNote({ rowUuid: 'e1', parentUuid: 'a0', name: 'session-watcher.entry', data: MARK_DATA, text: 'entry', timestamp: ts(3) }),
    ],
  });
  const { box, host } = rig;
  await host.turnStart();
  const input = { summary: 'the walnut plan', next_task: 'ship it' };
  const answer = await host.toolCall(`${SW}prepare_handoff`, { id: 'h1', input });
  const use = assistantToolUse({ uuid: 'a1', parentUuid: 'e1', messageId: 'm1', toolUseId: 'h1', name: `${SW}prepare_handoff`, input, timestamp: ts(4), usage: usage({ input: 2, output: 4 }) });
  appendFileSync(box.transcript('A'), jsonl([use, toolResult({ uuid: 'r1', parentUuid: 'a1', toolUseId: 'h1', content: answer.result, timestamp: ts(4) })]));
  return { ...rig, token: JSON.parse(answer.result).load_token };
}

async function stopped(host) {
  await host.complete();
  return host.state('idle');
}

test('through the built Mod and owner, the stop point loads the ready handoff into a new session and records it there', async (t) => {
  const { host, mod, token, delivered } = await preparedReady(t);
  await stopped(host);
  assert.deepEqual(notices(host), [mod.CONTINUED_NOTICE(token)]);
  assert.equal(delivered(token), 'B');
  assert.equal(host.session.id, 'B');
  const [{ load }] = host.events.filter(event => event.load !== undefined);
  assert.match(load.messages[0].text, /the walnut plan/);
  const [{ submit }] = host.events.filter(event => event.submit !== undefined);
  assert.equal(loadedTokenOf(submit.text), token);
  assert.match(submit.text, /continue the task directly/);
});

test('through the built Mod and owner, a load rejected after the switch is partial: the owner follows, nothing is recorded or continued', async (t) => {
  const rig = await preparedReady(t);
  const { host, mod, token, delivered } = rig;
  const opened = host.core;
  host.core = async (args) => { await opened(args); throw new Error('a note was denied'); };
  await stopped(host);
  assert.deepEqual(notices(host), [mod.PARTIAL_NOTICE(token)]);
  assert.equal(delivered(token), null);
  assert.deepEqual(host.events.filter(event => event.submit !== undefined), []);
  assert.deepEqual(await mod.request(host.$, 'continuable', {}), { refusal: 'no-handoff' }, 'the owner is bound to B');
});

test('through the built Mod and owner, a load that switches nothing is declined: nothing is recorded and the ready handoff still refuses tools', async (t) => {
  const { host, mod, token, delivered } = await preparedReady(t);
  host.core = async () => ({ skip: 'interrupted' });
  await stopped(host);
  assert.deepEqual(notices(host), [mod.DECLINED_NOTICE(token)]);
  assert.equal(delivered(token), null);
  assert.equal(host.session.id, 'A');
  assert.ok((await host.toolCall('Read', { id: 'r2' })).deny, 'refused as before the stop point');
});

test('through the built Mod and owner, a bind with no answer in time records and continues nothing', async (t) => {
  const { host, mod, token, delivered } = await preparedReady(t);
  const opened = host.core;
  host.core = async (args) => {
    process.kill(host.child.pid, 'SIGSTOP');
    return opened(args);
  };
  const done = stopped(host);
  await until(() => host.session.id === 'B', 'the load');
  await host.clock.advance(mod.BIND_DEADLINE_MS);
  await done;
  process.kill(host.child.pid, 'SIGCONT');
  assert.deepEqual(notices(host), [mod.BIND_FAILED_NOTICE(token)]);
  assert.equal(delivered(token), null);
  assert.deepEqual(host.events.filter(event => event.submit !== undefined), []);
});

// A real owner whose answers to `method` are lost on the way to the Mod; `lost` takes each one dropped.
function losingAnswersTo(method, lost) {
  return (spawning) => {
    const child = realChild(spawning);
    const { write, read } = child;
    const ids = new Set();
    const pieces = [];
    const asking = createLineReader((message) => { if (message.method === method) ids.add(message.id); });
    const answering = createLineReader((message) => {
      if (ids.has(message.id)) lost.push(message);
      else pieces.push({ stream: 'stdout', text: encodeLine(message) });
    });
    child.write = (text) => { asking(text); return write(text); };
    child.read = async () => {
      while (pieces.length === 0) {
        const piece = await read();
        if (piece.stream !== 'stdout') return piece;
        answering(piece.text);
      }
      return pieces.shift();
    };
    return child;
  };
}

test('through the built Mod and owner, a commit written whose answer is lost is told as unknown: nothing is appended, submitted or switched after it', async (t) => {
  const lost = [];
  const { host, mod, token, delivered } = await preparedReady(t, ON, { spawnChild: losingAnswersTo('commit', lost) });
  const done = stopped(host);
  await until(() => lost.length > 0, 'the commit answered');
  assert.equal(delivered(token), 'B');
  await host.clock.advance(mod.REQUEST_DEADLINE_MS);
  await done;
  await host.state('idle');
  assert.deepEqual(lost.map(({ result }) => result), [{ committed: true }]);
  assert.deepEqual(notices(host), [mod.COMMIT_FAILED_NOTICE(token)]);
  assert.deepEqual(kindsOf(host.events), ['load']);
});

test('through the built Mod and owner, a kept read refused after the commit and a follow-up that does not enter keep the delivery', async (t) => {
  const rig = await preparedReady(t);
  const { host, mod, token, delivered } = rig;
  // The prepared handoff keeps `a.js`, read in this session.
  host.append = async () => ({ deny: 'another mod' });
  host.submit = async () => ({ drop: 'a Stop stands' });
  rig.box.stored(store => store._db.prepare('UPDATE handoff SET paths_to_keep = ? WHERE load_token = ?')
    .run(JSON.stringify({ paths: [{ path: join(rig.box.project, 'a.js'), lines: [[1, 1]] }], skills: [] }), token));
  await stopped(host);
  assert.deepEqual(notices(host), [mod.KEPT_READ_FAILED_NOTICE(token, [join(rig.box.project, 'a.js')]), mod.FOLLOWUP_FAILED_NOTICE(token)]);
  assert.equal(delivered(token), 'B');
});

test('through the built Mod and owner, /sw-continue switches once into a handoff prepared by hand, the automatic switch off and no model turn', async (t) => {
  const { box, host, mod, delivered } = await built(t, { options: OFF });
  const { result } = await host.toolCall(`${SW}prepare_handoff`, { id: 'h1', input: { summary: 'the walnut plan' } });
  const token = JSON.parse(result).load_token;
  assert.ok(token, result);
  await typed(host, 'sw-continue');
  await until(() => notices(host).length > 0, 'the delivery');
  await host.state('idle');
  assert.deepEqual(notices(host), [mod.CONTINUED_NOTICE(token)]);
  assert.equal(delivered(token), 'B');
  assert.equal(host.events.filter(event => event.load !== undefined).length, 1);
  assert.equal(host.events.filter(event => event.fork !== undefined).length, 0);
  assert.ok(box);
});

// A handoff of another session in the Store.
function seeded(box, token, { pathsToKeep = '[]' } = {}) {
  box.stored(store => store.insertHandoff({
    sessionId: 'source', segment: 0, loadToken: token, createdAt: Date.now(), pathsToKeep, summary: `the ${token} plan`, summaryTokens: 1,
    projectId: null, transcriptPath: box.transcript('source'),
  }));
}

const localCommand = () => [userMessage({ uuid: 'c1', text: '<command-name>/config</command-name>', timestamp: ts(1) })];

async function loadTyped(host, token) {
  const before = notices(host).length;
  await typed(host, 'sw-load', token);
  await until(() => notices(host).length > before, 'the load');
}

test('through the built Mod and owner, /sw-load loads a session that has run a local command alone, and refuses it once a turn has worked', async (t) => {
  const { box, host, mod, delivered } = await built(t, { rows: localCommand });
  seeded(box, 'alpha', { pathsToKeep: JSON.stringify({ paths: [{ path: join(box.project, 'a.js'), lines: [[1, 1]] }], skills: [] }) });
  seeded(box, 'beta');
  await loadTyped(host, 'alpha');
  assert.deepEqual(notices(host), [mod.LOADED_NOTICE('alpha', { reads: 1, files: 1, skipped: 0 })]);
  assert.equal(delivered('alpha'), 'A');
  assert.match(appendsOf(host)[1].content[0].text, /1: const a = 1;/);

  // The user submits, and the model answers.
  await host.turnStart({ turnId: 'u' });
  appendFileSync(box.transcript('A'), jsonl([
    userMessage({ uuid: 'u2', parentUuid: 'p2', text: 'carry on', timestamp: ts(7) }),
    assistantObservation({ uuid: 'a2', parentUuid: 'u2', messageId: 'm2', timestamp: ts(8), blocks: [{ type: 'text', text: 'done' }] }),
  ]));
  await host.complete({ turnId: 'u' });
  await host.state('idle');
  host.logs.length = 0;
  host.events.length = 0;
  await loadTyped(host, 'beta');
  assert.deepEqual(notices(host), [NOT_FRESH]);
  assert.deepEqual(host.events, []);
  assert.equal(delivered('beta'), null);
});

test('through the built Mod and owner, /sw-load loads a brand-new session and records it there, though no transcript of it stands at the commit', async (t) => {
  const { box, host, mod, delivered, created } = await built(t, { rows: null });
  seeded(box, 'alpha', { pathsToKeep: JSON.stringify({ paths: [{ path: join(box.project, 'a.js'), lines: [[1, 1]] }], skills: [] }) });
  assert.equal(existsSync(box.transcript('A')), false);
  await loadTyped(host, 'alpha');
  assert.deepEqual(notices(host), [mod.LOADED_NOTICE('alpha', { reads: 1, files: 1, skipped: 0 })]);
  assert.equal(delivered('alpha'), 'A');
  assert.deepEqual(created, [false], 'the notice is the first row written out');
  assert.match(appendsOf(host)[0].content[0].text, /the alpha plan/);
  assert.match(appendsOf(host)[1].content[0].text, /1: const a = 1;/);
});

test('through the built Mod and owner, a /sw-load whose commit is refused points to another session and records nothing', async (t) => {
  const { box, host, mod, delivered } = await built(t, { rows: localCommand });
  seeded(box, 'alpha');
  const appended = host.append;
  host.append = async (args) => {
    // Revised after the stage: the commit of the staged version is refused.
    box.stored(store => store._db.prepare('UPDATE handoff SET revision = revision + 1 WHERE load_token = ?').run('alpha'));
    return appended(args);
  };
  await loadTyped(host, 'alpha');
  assert.deepEqual(notices(host), [mod.NOT_DELIVERED_NOTICE('alpha', 'Loading failed: handoff_delivery_unavailable')]);
  assert.equal(delivered('alpha'), null);
});

test('through the built Mod and owner, a bare /sw-load lists the project\'s handoffs from the Store and Enter fills the load command of one', async (t) => {
  const { host, token, delivered } = await preparedReady(t, OFF);
  await host.command('sw-load');
  const row = bandOf(host).find(line => line.startsWith('❯ '));
  assert.ok(row.includes(token) && row.includes('ship it'), row);
  host.press('return');
  await settle();
  assert.deepEqual(host.events.at(-1), { fill: { text: `/sw-load ${token}` } });
  assert.equal(delivered(token), null);
});
