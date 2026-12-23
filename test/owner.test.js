// The owner of `owner.js`, a real process spoken to over its pipe: the handshake, the switch of session and its lock, the transcript it locates,
// and the end it comes to.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { appendFileSync, chmodSync, existsSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';

import { OWNER_EXIT } from '../lib/harness/claude-code/owner-rpc.js';
import { acquireOwnerLock, isOwnerLockHeld, ownerLockPath } from '../lib/owner-lock.js';
import { createTransport } from '../public/lib/transport.js';
import { assistantToolUse, toolResult, ts, usage } from './helpers/transcript-fixtures.js';
import { FAST_POLL, ownerHome, until, watchStream } from './helpers/owner-pipe.js';

const DIST_OWNER = fileURLToPath(new URL('../dist/owner.js', import.meta.url));
const OLD_NODE = fileURLToPath(new URL('./helpers/old-node.js', import.meta.url));
const HOLD_RATE_LAMP_WRITES = fileURLToPath(new URL('./helpers/hold-rate-lamp-writes.js', import.meta.url));

const jsonl = rows => rows.map(row => `${JSON.stringify(row)}\n`).join('');

// One session's log, grown a run of measured calls at a time, each call a Read of one of the project's files.
function logOf(project, { cacheRead = 40_000, growth = 1_000 } = {}) {
  let parent = null;
  let step = 0;
  return (count) => {
    const rows = [];
    for (let i = 0; i < count; i += 1) {
      step += 1;
      rows.push(assistantToolUse({
        uuid: `a${step}`, parentUuid: parent, messageId: `m${step}`, toolUseId: `t${step}`, name: 'Read',
        input: { file_path: join(project, 'f.js') }, timestamp: ts(step % 60),
        usage: usage({ input: 2, output: 40, cacheRead: cacheRead + step * growth, cacheWrite: growth }),
      }), toolResult({ uuid: `r${step}`, parentUuid: `a${step}`, toolUseId: `t${step}`, content: '1\tconst one = 1;' }));
      parent = `r${step}`;
    }
    return jsonl(rows);
  };
}

function home(t) {
  const box = ownerHome();
  t.after(() => box.close());
  writeFileSync(join(box.project, 'f.js'), 'const one = 1;\n');
  return box;
}

// A session with `count` calls in its transcript.
function session(box, sessionId, count, options) {
  const log = logOf(box.project, options);
  const path = box.transcript(sessionId);
  writeFileSync(path, log(count));
  return { path, grow: n => appendFileSync(path, log(n)), log };
}

async function serving(box, sessionId, options) {
  const owner = box.start(sessionId, options);
  await owner.ready();
  return owner;
}

const apiCalls = async owner => (await owner.json('/api/status')).apiCalls;
const reaches = (owner, count) => until(async () => (await apiCalls(owner)) === count, `apiCalls ${count}`);
const boundTo = async owner => (await owner.json('/api/buckets')).session_id;
const archivesOf = (box, sessionId) => box.stored(store => store.getProfileSegments(sessionId)
  .map(({ segment, archiveSource, totalTokensRead }) => ({ segment, archiveSource, totalTokensRead })));
const ledgerOf = (box, sessionId) => box.stored(store => store.load(sessionId, 'ledger'));

test('the owner pushes hello, publishes no discovery record, and answers each request by its id', async (t) => {
  const box = home(t);
  session(box, 'A', 1);
  const owner = box.start('A');
  const hello = await owner.ready();
  assert.equal(hello.pid, owner.child.pid);
  assert.equal(hello.sessionId, 'A');
  assert.equal(typeof hello.boot, 'string');
  assert.ok(hello.port > 0);

  const [noop, stale, unknown] = await Promise.all([
    owner.request('bind', { sessionId: 'A' }),
    owner.request('step', { sessionId: 'B' }),
    owner.request('nope', { sessionId: 'A' }),
  ]);
  assert.deepEqual(noop.result, { ok: true, noop: true });
  assert.deepEqual(stale.result, { state: 'unknown' }, 'a request of a session the owner is not bound to does nothing');
  assert.equal(unknown.error.code, 'unknown_method');
  assert.match(unknown.error.message, /nope/);
  assert.equal(await boundTo(owner), 'A');

  const large = 'x'.repeat(1 << 20);
  assert.equal((await owner.request(large, { sessionId: 'A' })).error.message, `unknown method: ${large}`);
  assert.ok(!existsSync(join(box.stateDir, 'A.json')));
});

test('after a switch the dashboard reads the new session, answers a write of the old one stale_session, and hears a scan though nothing changed', async (t) => {
  const box = home(t);
  session(box, 'A', 3);
  session(box, 'B', 2);
  const owner = await serving(box, 'A');
  const stream = await owner.stream();
  const write = async (path, body, method = 'POST') => {
    const res = await owner.http(path, { method, body });
    return [res.status, (await res.json()).error ?? null];
  };
  const overrides = sessionId => write('/api/user-overrides', { scores: {}, ...(sessionId && { session_id: sessionId }) });
  const prices = sessionId => write('/api/pricing', { readPrice: 1, writePrice: 2, presetId: null, session_id: sessionId });
  const resetPrices = sessionId => write(`/api/pricing?session_id=${sessionId}`, undefined, 'DELETE');
  const stale = [409, 'stale_session'];

  assert.deepEqual(await overrides('B'), stale);
  assert.deepEqual(await prices('B'), stale);
  assert.deepEqual(await resetPrices('B'), stale);
  assert.deepEqual(await overrides('A'), [200, null]);
  assert.deepEqual(await overrides(null), [200, null]);
  assert.deepEqual(await prices('A'), [200, null]);
  assert.deepEqual(await resetPrices('A'), [200, null]);

  assert.deepEqual(await owner.bind('B'), { ok: true, old_session_id: 'A', new_session_id: 'B' });
  assert.equal(await apiCalls(owner), 2, 'the new session has been read when the switch answers');
  assert.equal(await boundTo(owner), 'B');
  assert.equal((await owner.json('/api/pricing')).session_id, 'B');
  assert.deepEqual(await overrides('A'), stale);
  assert.deepEqual(await prices('A'), stale);
  assert.deepEqual(await overrides('B'), [200, null]);

  // A session with no model request yet changes no reading: the scan is the switch's own. Two ticks first, so
  // the scans of the writes above have arrived.
  await stream.next('tick', 2);
  const scanned = stream.next('scan');
  await owner.bind('C');
  await scanned;
  await stream.next('tick');
  assert.equal(await boundTo(owner), 'C');
});

// The page's `EventSource` over the owner's `/api/stream`, and its `fetch` with the first `/api/buckets` answer held until `release`.
function pageNet(t, port) {
  const realFetch = globalThis.fetch;
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'EventSource');
  const net = { heard: 0, scanned: false };
  globalThis.EventSource = class {
    constructor() {
      watchStream(port).then(({ messages, close }) => {
        this.close = close;
        this.onopen?.();
        const forward = setInterval(() => {
          while (net.heard < messages.length) {
            const message = messages[net.heard++];
            this.onmessage?.({ data: JSON.stringify(message) });
            net.scanned ||= message.type === 'scan';
          }
        }, 10);
        t.after(() => { clearInterval(forward); close(); });
      });
    }
    close() {}
  };
  const held = Promise.withResolvers();
  let buckets = 0;
  net.fetch = async (url, init) => {
    const res = await realFetch(url, init);
    if (String(url).includes('/api/buckets') && (buckets += 1) === 1) await held.promise;
    return res;
  };
  net.release = held.resolve;
  globalThis.fetch = net.fetch;
  t.after(() => {
    globalThis.fetch = realFetch;
    if (previous) Object.defineProperty(globalThis, 'EventSource', previous);
    else delete globalThis.EventSource;
  });
  return net;
}

test('a page still reading the old session when the owner switches ends on the new one, though no model request follows', async (t) => {
  const box = home(t);
  session(box, 'A', 2);
  const owner = await serving(box, 'A');
  const heard = [];
  const net = pageNet(t, owner.hello.port);
  const transport = createTransport({
    statusUrl: owner.url('/api/status'), historyUrl: owner.url('/api/history'), bucketsUrl: owner.url('/api/buckets'), streamUrl: owner.url('/api/stream'),
  });
  t.after(() => transport.destroy());
  transport.onData((_status, _history, _capabilities, bucketData) => heard.push(bucketData?.session_id));
  transport.start();
  await until(() => transport.connectionState === 'sse-live', 'the stream');

  await owner.bind('B');
  await until(() => net.scanned, 'the scan of the switch');
  // Time for a read the scan starts to answer before the held one does.
  await sleep(200);
  net.release();
  await until(() => heard.includes('A') && heard.includes('B'), `both reads, saw ${heard}`, 3_000);
  await sleep(100);
  assert.equal(heard.at(-1), 'B');
});

test('the owner takes no route that moves a session or delivers a handoff without a checkpoint', async (t) => {
  const box = home(t);
  session(box, 'A', 1);
  const owner = await serving(box, 'A');
  for (const path of ['/api/rotate', '/api/handoff/prepare', '/api/handoff/load']) {
    const res = await owner.http(path, { method: 'POST', body: { session_id: 'B', summary: 'read', load_token: 'x' } });
    assert.equal(res.status, 404, path);
  }
  assert.equal(await boundTo(owner), 'A');
  assert.equal(box.stored(store => store.loadHandoffBySession('A')), null);
});

test('a session switched to before its transcript exists is read once it appears in any project directory', async (t) => {
  const box = home(t);
  session(box, 'A', 1);
  const owner = await serving(box, 'A');
  assert.equal((await owner.bind('B')).ok, true);
  const waiting = await owner.json('/api/status');
  assert.equal(waiting.apiCalls, 0);
  assert.equal(waiting.rateLamp.unavailableReason, 'no_transcript');

  writeFileSync(box.transcript('B', 'elsewhere'), logOf(box.project)(2));
  await reaches(owner, 2);
});

test('a session switched to whose transcript cannot be read yet waits for it, and is read from the start once it can', async (t) => {
  const box = home(t);
  session(box, 'A', 1);
  const b = session(box, 'B', 2);
  chmodSync(b.path, 0o000);
  const owner = await serving(box, 'A');
  assert.equal((await owner.bind('B')).ok, true);
  assert.equal(await apiCalls(owner), 0);
  chmodSync(b.path, 0o644);
  await reaches(owner, 2);
});

test('a switch to a session whose frame cannot be applied answers the cause and ends the owner as fatal', async (t) => {
  const box = home(t);
  const a = session(box, 'A', 2);
  const b = session(box, 'B', 1);
  appendFileSync(b.path, jsonl([{
    type: 'assistant', uuid: 'u-bad', parentUuid: 'r1', isSidechain: false, timestamp: ts(9),
    message: { id: 'm-bad', role: 'assistant', model: 'claude-opus-4-8', content: [], usage: { input_tokens: -5, output_tokens: 1, cache_read_input_tokens: 1, cache_creation_input_tokens: 0 } },
  }]));
  const owner = await serving(box, 'A');
  const reply = await owner.request('bind', { sessionId: 'B' });
  assert.equal(reply.error.code, 'internal');
  assert.equal(await owner.exited, OWNER_EXIT.FATAL);
  assert.match(owner.stderr, /fatal/);
  assert.deepEqual(archivesOf(box, 'B'), []);
  assert.ok(existsSync(a.path));
});

test('a switch that is rejected is the owner\'s last: one asked for behind it does not run', async (t) => {
  const box = home(t);
  session(box, 'A', 2);
  const b = session(box, 'B', 1);
  appendFileSync(b.path, jsonl([{
    type: 'assistant', uuid: 'u-bad', parentUuid: 'r1', isSidechain: false, timestamp: ts(9),
    message: { id: 'm-bad', role: 'assistant', model: 'claude-opus-4-8', content: [], usage: { input_tokens: -5, output_tokens: 1, cache_read_input_tokens: 1, cache_creation_input_tokens: 0 } },
  }]));
  session(box, 'C', 1);
  const owner = await serving(box, 'A');

  // Both requests reach the owner in one write.
  owner.child.stdin.cork();
  const replies = [owner.request('bind', { sessionId: 'B' }), owner.request('bind', { sessionId: 'C' })];
  owner.child.stdin.uncork();
  for (const reply of await Promise.all(replies)) assert.equal(reply.error?.code, 'internal', JSON.stringify(reply));
  assert.equal(await owner.exited, OWNER_EXIT.FATAL);
  assert.equal(existsSync(ownerLockPath(box.stateDir, 'C')), false, 'the lock of C is never taken');
});

// A directory where the lock file goes is a failure of the lock that no wait ends.
test('a session lock that cannot be opened is fatal, at startup and at a switch', async (t) => {
  const box = home(t);
  session(box, 'A', 1);
  session(box, 'B', 1);
  mkdirSync(ownerLockPath(box.stateDir, 'B'), { recursive: true });

  const starting = box.start('B');
  assert.equal(await starting.exited, OWNER_EXIT.FATAL);
  assert.match(starting.stderr, /fatal: owner startup failed/);

  const owner = await serving(box, 'A');
  assert.equal((await owner.request('bind', { sessionId: 'B' })).error?.code, 'internal');
  assert.equal(await owner.exited, OWNER_EXIT.FATAL);
  assert.match(owner.stderr, /\[session-watcher\] fatal:/);
});

test('the end of the pipe and SIGTERM archive the open segment and end the owner at once', async (t) => {
  for (const stop of ['end', 'SIGTERM']) {
    const box = home(t);
    const a = session(box, 'A', 1);
    const owner = await serving(box, 'A');
    a.grow(1);
    await reaches(owner, 2);
    const from = performance.now();
    assert.equal(await (stop === 'end' ? owner.end() : owner.kill(stop)), 0, stop);
    assert.ok(performance.now() - from < 2_000, `${stop}: no grace period`);
    assert.deepEqual(archivesOf(box, 'A').map(({ segment, archiveSource }) => ({ segment, archiveSource })), [{ segment: 0, archiveSource: 'live' }], stop);
  }
});

test('a second owner of a session waits for the first to end, and gives up with its own exit code when it never does', async (t) => {
  const box = home(t);
  session(box, 'A', 1);
  const first = await serving(box, 'A');
  const second = box.start('A');
  await sleep(500);
  assert.equal(second.hello, null, 'it waits');
  await first.end();
  await second.ready();

  const third = box.start('A');
  assert.equal(await third.exited, OWNER_EXIT.LOCK_TIMEOUT);
  assert.match(third.stderr, /held by another owner/);
});

test('once the holder of a session is killed, one of the owners waiting for it takes it and the others give up', async (t) => {
  const box = home(t);
  session(box, 'A', 1);
  const holder = await serving(box, 'A');
  const contenders = [box.start('A'), box.start('A'), box.start('A')];
  await sleep(500);
  await holder.kill('SIGKILL');
  const outcomes = await Promise.all(contenders.map(async (owner) => {
    await until(() => owner.hello !== null || owner.child.exitCode !== null, 'served or gave up', 15_000);
    return owner.hello !== null ? 'served' : owner.child.exitCode;
  }));
  assert.deepEqual(outcomes.sort(), [OWNER_EXIT.LOCK_TIMEOUT, OWNER_EXIT.LOCK_TIMEOUT, 'served'].sort());
});

test('a switch takes the new session\'s lock before it gives up the old one, and switches asked for while one waits run after it, in order', async (t) => {
  const box = home(t);
  for (const id of ['A', 'B', 'C']) session(box, id, 1);
  const owner = await serving(box, 'A');
  const held = await acquireOwnerLock(box.stateDir, 'B');
  const toB = owner.request('bind', { sessionId: 'B' });
  const toC = owner.request('bind', { sessionId: 'C' });
  await sleep(300);
  assert.equal(isOwnerLockHeld(box.stateDir, 'A'), true, 'A is not given up while B is waited for');
  assert.equal(await boundTo(owner), 'A');
  held.release();

  assert.deepEqual((await toB).result, { ok: true, old_session_id: 'A', new_session_id: 'B' });
  assert.deepEqual((await toC).result, { ok: true, old_session_id: 'B', new_session_id: 'C' }, 'the second samples what the first bound');
  assert.equal(await boundTo(owner), 'C');
  assert.deepEqual(['A', 'B', 'C'].map(id => isOwnerLockHeld(box.stateDir, id)), [false, false, true]);
  assert.deepEqual(['A', 'B'].map(id => archivesOf(box, id).length), [1, 1]);
  assert.deepEqual(await owner.bind('A'), { ok: true, old_session_id: 'C', new_session_id: 'A' });
});

test('a switch whose session stays locked by another process ends the owner with the lock\'s exit code, the bound session archived', async (t) => {
  const box = home(t);
  session(box, 'A', 1);
  const owner = await serving(box, 'A');
  const held = await acquireOwnerLock(box.stateDir, 'B');
  t.after(() => held.release());
  await assert.rejects(owner.request('bind', { sessionId: 'B' }), /exited/);
  assert.equal(await owner.exited, OWNER_EXIT.LOCK_TIMEOUT);
  assert.equal(archivesOf(box, 'A').length, 1);
});

test('the ledger of a session left is the next owner\'s to write: the owner that left it writes nothing over it, neither by its write-behind nor by its shutdown', async (t) => {
  const box = home(t);
  const a = session(box, 'A', 1);
  const first = await serving(box, 'A', { preload: [FAST_POLL, HOLD_RATE_LAMP_WRITES], env: { SW_TEST_FLUSH_MARK: join(box.home, 'flushed') } });
  a.grow(3);
  await reaches(first, 4);
  await first.bind('B');

  const second = await serving(box, 'A');
  const stream = await second.stream();
  await stream.next('tick');
  a.grow(3);
  await reaches(second, 7);
  await second.end();
  const written = ledgerOf(box, 'A');

  await first.end();
  assert.deepEqual(ledgerOf(box, 'A'), written);
});

test('a transcript moved between project directories reads on as one that never moved: the unread tail counts, its new path is stored with the next rows, and a session only read back does not archive over its live archive', async (t) => {
  const box = home(t);
  const owners = {};
  const logs = {};
  const paths = {};
  for (const id of ['still', 'moved']) {
    logs[id] = logOf(box.project, { growth: 20_000 });
    paths[id] = box.transcript(id, 'here');
    writeFileSync(paths[id], logs[id](2));
    owners[id] = await serving(box, 'idle-' + id);
    await owners[id].bind(id);
    await owners[id].stream();
  }
  const move = (id, to) => {
    const next = box.transcript(id, to);
    renameSync(paths[id], next);
    paths[id] = next;
  };
  // Rows written while the owner is stopped, then moved before it reads them.
  const growUnread = (id, count, then) => {
    owners[id].child.kill('SIGSTOP');
    appendFileSync(paths[id], logs[id](count));
    then?.();
    owners[id].child.kill('SIGCONT');
  };
  const readings = async (id) => {
    const owner = owners[id];
    const status = await owner.json('/api/status');
    delete status.uptime;
    delete status.cacheTtl;
    delete status.transcriptPath;
    const { generated_at: _at, session_id: _id, ...buckets } = await owner.json('/api/buckets');
    const { ledger } = await owner.json(`/api/debug/rate-lamp/${id}`);
    const records = box.stored(store => Array.from({ length: 30 }, (_, n) => store.recallAttribution(id, `t${n + 1}`)));
    return { status, buckets, ledger, records, history: await owner.json('/api/history') };
  };
  const same = async (label) => assert.deepEqual(await readings('moved'), await readings('still'), label);
  const grow = async (count, total) => {
    growUnread('still', count);
    growUnread('moved', count, total.move);
    for (const id of ['still', 'moved']) await reaches(owners[id], total.calls);
  };

  await grow(20, { calls: 22, move: () => move('moved', 'there') });
  await same('the unread tail counts');
  assert.ok((await readings('still')).ledger.walletLapCount > 0, 'precondition: the tail crossed a reminder');
  const storedPath = async () => (await owners.moved.json('/api/status')).transcriptPath;
  assert.equal(await storedPath(), paths.moved, 'the new path comes with the rows');

  const before = paths.moved;
  move('moved', 'gone-again');
  await (await owners.moved.stream()).next('tick', 2);
  await same('a move alone changes no reading');
  assert.equal(await storedPath(), before, 'and hands the watcher no frame');

  const away = join(box.home, 'away.jsonl');
  renameSync(paths.moved, away);
  await (await owners.moved.stream()).next('tick', 2);
  assert.equal(await apiCalls(owners.moved), 22, 'a transcript found nowhere keeps the state');
  mkdirSync(dirname(paths.moved), { recursive: true });
  renameSync(away, paths.moved);
  await grow(1, { calls: 23 });
  await same('a transcript that comes back reads on');

  for (const id of ['still', 'moved']) await owners[id].bind(`idle-${id}`);
  const live = archivesOf(box, 'moved');
  assert.deepEqual(live, archivesOf(box, 'still'));
  assert.equal(live.at(-1).archiveSource, 'live');
  await owners.moved.bind('moved');
  move('moved', 'last');
  await (await owners.moved.stream()).next('tick', 2);
  await owners.moved.bind('idle-moved');
  assert.deepEqual(archivesOf(box, 'moved'), live);
});

test('the built owner serves, and on a Node below its floor it stops with its own exit code before reaching node:sqlite', async (t) => {
  const box = home(t);
  session(box, 'A', 1);
  const owner = await serving(box, 'A', { entry: DIST_OWNER });
  assert.equal(await boundTo(owner), 'A');
  await owner.end();

  const child = spawn(process.execPath, ['--no-experimental-sqlite', '--import', pathToFileURL(OLD_NODE).href, DIST_OWNER, '--session', 'A'],
    { cwd: box.project, env: box.env(), stdio: ['pipe', 'pipe', 'pipe'] });
  t.after(() => child.kill('SIGKILL'));
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => { stdout += chunk; });
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  assert.equal(await new Promise(resolve => child.once('close', resolve)), OWNER_EXIT.UNSUPPORTED_NODE);
  assert.equal(stdout, '');
  assert.equal(stderr.trim().split('\n').length, 1);
  assert.match(stderr, /Node >=22\.16\.0/);
});
