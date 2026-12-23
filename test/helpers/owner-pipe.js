// test/helpers/owner-pipe.js — a temporary home for owners of `owner.js` and the Mod's end of their pipe: each owner is a real process, spoken to
// over its stdin and stdout with the codec both ends share, its dashboard read over HTTP and its SSE stream held open.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { createLineReader, encodeLine } from '../../lib/harness/claude-code/owner-rpc.js';
import { openStore, closeStore } from '../../lib/store.js';

export const OWNER_JS = fileURLToPath(new URL('../../owner.js', import.meta.url));
export const FAST_POLL = fileURLToPath(new URL('./fast-poll.js', import.meta.url));

export async function until(predicate, label, timeoutMs = 10_000) {
  const deadline = performance.now() + timeoutMs;
  for (;;) {
    const value = await predicate();
    if (value) return value;
    assert.ok(performance.now() < deadline, `timed out: ${label}`);
    await sleep(20);
  }
}

/** The messages of an owner's `/api/stream`, held open until `close`. */
export async function watchStream(port) {
  const controller = new AbortController();
  const res = await fetch(`http://127.0.0.1:${port}/api/stream`, { signal: controller.signal });
  const messages = [];
  (async () => {
    const decoder = new TextDecoder();
    let buffered = '';
    try {
      for await (const chunk of res.body) {
        const events = (buffered + decoder.decode(chunk, { stream: true })).split('\n\n');
        buffered = events.pop();
        for (const event of events) if (event.startsWith('data: ')) messages.push(JSON.parse(event.slice('data: '.length)));
      }
    } catch { /* closed */ }
  })();
  const count = type => messages.filter(message => message.type === type).length;
  return {
    messages,
    count,
    // The next `n` messages of `type` after this call.
    next: (type, n = 1) => {
      const from = count(type);
      return until(() => count(type) >= from + n, `${n} more ${type}`);
    },
    close: () => controller.abort(),
  };
}

/**
 * A temporary home: the owners it starts share its state directory and Store, run in `project`, and locate transcripts under `projects`.
 * Every owner still running at `close` is killed.
 */
export function ownerHome() {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'sw-owner-')));
  const stateDir = join(home, '.session-watcher');
  const projects = join(home, '.claude', 'projects');
  const project = join(home, 'work');
  mkdirSync(projects, { recursive: true });
  mkdirSync(project, { recursive: true });
  const owners = new Set();

  const transcript = (sessionId, directory = 'p') => {
    mkdirSync(join(projects, directory), { recursive: true });
    return join(projects, directory, `${sessionId}.jsonl`);
  };

  // One read of the Store the owners write, over a connection of its own.
  const stored = (read) => {
    const store = openStore(join(stateDir, 'store.sqlite'));
    try { return read(store); } finally { closeStore(store); }
  };

  const envOf = extra => ({ PATH: process.env.PATH, HOME: home, SW_STATE_DIR: stateDir, SW_NO_OPEN: '1', ...extra });

  function start(sessionId, { preload = [FAST_POLL], nodeArgs = [], entry = OWNER_JS, env = {}, args = [] } = {}) {
    const child = spawn(process.execPath,
      [...nodeArgs, ...preload.flatMap(path => ['--import', pathToFileURL(path).href]), entry, '--session', sessionId, ...args],
      { cwd: project, env: envOf(env), stdio: ['pipe', 'pipe', 'pipe'] });
    const pending = new Map();
    const pushes = [];
    let stderr = '';
    let nextId = 0;
    let hello = null;
    let stream = null;
    const exited = new Promise(resolve => child.once('exit', (code, signal) => resolve(code ?? signal)));
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    const read = createLineReader((message) => {
      if (message.push === 'hello') hello = message;
      else if (message.push !== undefined) pushes.push(message);
      else pending.get(message.id)?.(message);
    });
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', read);
    child.stdin.on('error', () => {});

    const owner = {
      child,
      sessionId,
      exited,
      get stderr() { return stderr; },
      get hello() { return hello; },
      // Every push but `hello`, in the order the owner wrote them.
      pushes,
      // The `hello` push, once the owner serves.
      ready: () => until(() => {
        assert.equal(child.exitCode, null, `the owner exited before hello: ${stderr}`);
        return hello;
      }, 'hello'),
      // The answer to one request, `{ id, result }` or `{ id, error }`; the session id a Mod reads goes with it.
      request: (method, params = {}) => new Promise((resolve, reject) => {
        const id = ++nextId;
        pending.set(id, resolve);
        exited.then(code => reject(new Error(`the owner exited ${code} before answering: ${stderr}`)));
        child.stdin.write(encodeLine({ id, method, params }));
      }),
      async bind(sessionId) {
        const reply = await owner.request('bind', { sessionId });
        assert.equal(reply.error, undefined, reply.error?.message);
        return reply.result;
      },
      url: path => `http://127.0.0.1:${hello.port}${path}`,
      http: (path, { method = 'GET', body } = {}) => fetch(owner.url(path), {
        method, ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
      }),
      json: async path => (await owner.http(path)).json(),
      async stream() {
        stream ??= await watchStream(hello.port);
        return stream;
      },
      // The end of the pipe.
      async end() {
        stream?.close();
        child.stdin.end();
        return exited;
      },
      async kill(signal = 'SIGKILL') {
        stream?.close();
        child.kill(signal);
        return exited;
      },
    };
    owners.add(owner);
    return owner;
  }

  return {
    home, stateDir, projects, project, transcript, stored, start, env: envOf,
    async close() {
      await Promise.all([...owners].map(owner => owner.kill()));
      rmSync(home, { recursive: true, force: true });
    },
  };
}
