// test/helpers/cc-mod-host.js — a stand-in for the Claude Code host of the Mod (`hooks/register.js`): each load is a fresh instance of the
// module, its hooks nest as the host nests them, and `$` holds only what the Mod calls, answering in the shapes the plugin declarations give.
// A child the Mod opens is scripted by the case, or with `spawnChild: realChild` a real process.
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { setImmediate as turn } from 'node:timers/promises';
import { createLineReader, encodeLine } from '../../lib/harness/claude-code/owner-rpc.js';
import { PLUGIN_ID } from '../../lib/plugin-id.js';

export const MOD = new URL('../../hooks/register.js', import.meta.url);
export const BUILT_MOD = new URL('../../dist/hooks/register.js', import.meta.url);
export const PLUGIN_ROOT = fileURLToPath(new URL('../..', import.meta.url)).replace(/\/$/, '');

// Who raised an event the engine raised itself; a plugin's `$` call raises it under the plugin's name.
const ENGINE = Object.freeze({ plugin: 'engine', tier: 'core' });

let loads = 0;

const textOf = node => (typeof node === 'string' ? node : [node.children].flat().map(textOf).join(''));

/** Every element of a drawn tree, the root first. */
export const elementsOf = node => (typeof node === 'string' ? [] : [node, ...[node.children].flat().flatMap(elementsOf)]);

/** Runs what is already under way until it waits for something from outside. */
export async function settle() {
  for (let i = 0; i < 5; i += 1) await turn();
}

// The pieces of one child's output in the order written, its exit the last; a read past the exit rejects, the token having ended.
function pieces() {
  const queued = [];
  const waiting = [];
  let ended = false;
  const put = (piece) => {
    if (ended) return;
    ended = piece.exit !== undefined;
    if (waiting.length > 0) waiting.shift().resolve(piece);
    else queued.push(piece);
  };
  const read = () => {
    if (queued.length > 0) return Promise.resolve(queued.shift());
    if (ended) return Promise.reject(new Error('no such child'));
    return new Promise((resolve, reject) => waiting.push({ resolve, reject }));
  };
  return { put, read, ended: () => ended };
}

/** A child the case speaks for: it holds what the Mod wrote, as messages, and writes what the case has it write. */
export function scriptedChild({ argv, env }) {
  const out = pieces();
  const sent = [];
  const take = createLineReader(message => sent.push(message));
  const child = {
    argv, env, sent,
    // Set by the case to have every later write rejected.
    failSend: null,
    write(text) {
      if (child.failSend !== null) return Promise.reject(new Error(child.failSend));
      if (out.ended()) return Promise.reject(new Error('no such child'));
      take(text);
      return Promise.resolve();
    },
    read: out.read,
    push: message => out.put({ stream: 'stdout', text: encodeLine(message) }),
    hello: () => child.push({ push: 'hello', boot: 'b', pid: 1, port: 1, sessionId: argv[argv.indexOf('--session') + 1] }),
    // A reading still measuring draws the notice and the link alone, so `port` names the push.
    statusLine: (sessionId, port, over = {}) => child.push({
      push: 'statusLine', sessionId,
      reading: { reliable: false, model: '', L: 0, B: 0, lamp: null, phase: null, br: null, u: null, gEma: null, alert: null, mf: null, laps: 0, hot: false, port, ...over },
    }),
    exit: (code = 0, signal = null) => out.put({ exit: { code, signal } }),
    kill: () => child.exit(null, 'SIGTERM'),
    requests: method => sent.filter(message => message.method === method),
    // The `n`-th request of `method`, which the Mod has written once what is under way waits.
    async received(method, n = 1) {
      await settle();
      const found = child.requests(method)[n - 1];
      if (found === undefined) throw new Error(`the Mod wrote no ${method} request ${n}`);
      return found;
    },
    answer: (request, result) => child.push({ id: request.id, result }),
    refuse: (request, error) => child.push({ id: request.id, error }),
  };
  return child;
}

/** A real process for the child, its environment what the Mod passes; `node` in `argv` is this Node. */
export function realChild({ argv, env, cwd }) {
  const out = pieces();
  const [command, ...args] = argv;
  const process_ = spawn(command === 'node' ? process.execPath : command, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });
  for (const stream of ['stdout', 'stderr']) {
    process_[stream].setEncoding('utf8');
    process_[stream].on('data', text => out.put({ stream, text }));
  }
  process_.stdin.on('error', () => {});
  const exited = new Promise(resolve => process_.once('close', (code, signal) => { out.put({ exit: { code, signal } }); resolve(code ?? signal); }));
  return {
    argv, env, exited, pid: process_.pid,
    write: text => new Promise((resolve, reject) => process_.stdin.write(text, error => (error ? reject(error) : resolve()))),
    read: out.read,
    // The end of the pipe, as a host that unloads the module leaves it.
    kill: () => process_.stdin.end(),
  };
}

// Timers the case moves by hand.
function manualClock() {
  let now = 0;
  const timers = new Set();
  return {
    after(ms, fn) {
      const timer = { at: now + ms, fn };
      timers.add(timer);
      return { cancel: () => { timers.delete(timer); } };
    },
    async advance(ms) {
      await settle();
      now += ms;
      for (const timer of [...timers].sort((a, b) => a.at - b.at)) {
        if (timer.at > now) continue;
        timers.delete(timer);
        timer.fn();
      }
      await settle();
    },
  };
}

const realClock = () => ({
  after(ms, fn) {
    const timer = setTimeout(fn, ms);
    return { cancel: () => clearTimeout(timer) };
  },
});

const matches = (matcher, e) => Object.entries(matcher)
  .every(([key, value]) => (Array.isArray(value) ? value.includes(e[key]) : e[key] === value));

/**
 * One host process over session `sessionId`.
 *
 * `load(options)` unloads the instance before it, ending its children, loads a fresh one of `entry` and calls its `register`; `start()` raises
 * `session.start`. `host.session.id` is the bound session. `$.session.load(args)` runs `host.core(args)`, which answers `{ id }` or `{ skip }`,
 * inside this Mod's own `session.load` hook where `host.ownHook` is `entered` and past it where `skipped`; `emit` runs an event of anyone else's
 * through every hook. A host started with `isInteractive: false` has no terminal: its `$.session.load` rejects, and nothing draws its status
 * line.
 *
 * `toolCall` raises one call of a tool, `step` one request of a turn step, `turnStart` and `complete` the two ends of a turn, `state` a change
 * of what the session is doing and `command` a slash command the loaded instance registered; `host.tools` and `host.commands` hold what it
 * registered. `band` draws the band above the prompt, its elements answered as `{ type, ...props }`, and `press` presses one key at the prompt.
 *
 * A step's and a delivery's `$` calls, and `$.prompt.fill`, are answered by `host.fork`, `host.append`, `host.abort`, `host.submit` and
 * `host.fill`, which a case replaces; `host.events` lists those calls, each `$.session.load` and the step's model request in the order they
 * were made.
 */
export function modHost({ sessionId = 'A', entry = MOD, spawnChild = scriptedChild, clock = 'manual', env = { PATH: '/bin' }, cwd = PLUGIN_ROOT } = {}) {
  let hooks = [];
  let minted = 0;
  let interactive = true;
  const host = {
    session: { id: sessionId },
    ownHook: 'skipped',
    children: [],
    tools: [],
    commands: [],
    invalidations: [],
    logs: [],
    events: [],
    openError: null,
    theme: 'dark',
    clock: clock === 'manual' ? manualClock() : realClock(),
    // `$.model.fork`, `$.session.append`, `$.turn.abort` and `$.prompt.submit`, each in the shape the declarations give.
    fork: async () => ({ isAnswered: false, reason: 'nothing-to-fork' }),
    append: async ({ message }) => ({ message, uuid: `row-${host.events.length}` }),
    abort: async () => {},
    submit: async ({ text }) => ({ text }),
    // `$.prompt.fill`.
    fill: async ({ text }) => ({ isFilled: true, text, cursor: text.length }),
    // The host's own part of `session.load`: binds the id named, or a fresh one.
    core: async (args) => {
      minted += 1;
      host.session.id = args.id ?? `fresh-${minted}`;
      return { id: host.session.id };
    },
    mod: null,
    get child() { return host.children.at(-1); },
    get patterns() { return hooks.map(hook => hook.pattern); },
  };

  const on = (pattern, matcher, hook) => {
    hooks.push(hook === undefined ? { pattern, matcher: {}, hook: matcher } : { pattern, matcher, hook });
  };

  // Calls nest synchronously, so a hook that answers without waiting does so here as it does in the host.
  function emit(event, e, core = async () => e, origin = ENGINE, signal = new AbortController().signal) {
    const chain = hooks.filter(({ pattern, matcher }) => pattern === event && matches(matcher, e));
    const run = (index, input) => {
      if (index === chain.length) return core(input);
      const next = rewritten => run(index + 1, rewritten);
      next.origin = origin;
      next.signal = signal;
      return chain[index].hook(host.$, input, next);
    };
    return run(0, e);
  }

  const childOf = (token) => {
    const found = host.children.find(child => child.token === token);
    if (found === undefined) throw new Error('no such child');
    return found;
  };

  host.$ = {
    plugin: { root: PLUGIN_ROOT },
    session: {
      id: async () => host.session.id,
      load: async (args) => {
        if (!interactive) throw new Error('this session\'s conversation is its host\'s to swap');
        host.events.push({ load: args });
        return host.ownHook === 'entered' ? emit('session.load', args, host.core) : host.core(args);
      },
      append: async (args) => {
        host.events.push({ append: args.message });
        return host.append(args);
      },
    },
    prompt: {
      fill: async (args) => {
        host.events.push({ fill: args });
        return host.fill(args);
      },
      submit: async (args) => {
        host.events.push({ submit: args });
        return host.submit(args);
      },
    },
    command: {
      register: async (spec) => {
        host.commands.push(spec);
        return { command: spec.name, dispose: async () => {} };
      },
    },
    model: {
      fork: async (request) => {
        host.events.push({ fork: request });
        return host.fork(request);
      },
    },
    turn: {
      abort: async (input) => {
        host.events.push({ abort: input });
        return host.abort(input);
      },
    },
    process: {
      hookEnv: async () => env,
      async open(request) {
        if (host.openError !== null) throw new Error(host.openError);
        const child = spawnChild({ argv: request.argv, env: request.env, cwd });
        child.token = Object.freeze({ child: host.children.length });
        host.children.push(child);
        return { token: child.token, pid: child.pid ?? host.children.length };
      },
      send: async ({ token, text }) => childOf(token).write(text),
      read: async ({ token }) => childOf(token).read(),
    },
    clock: { after: (ms, fn) => host.clock.after(ms, fn) },
    settings: { read: async ({ key }) => (key === 'theme' ? host.theme : undefined) },
    env: { get: async name => env[name] },
    tool: {
      register: async (spec) => {
        host.tools.push(spec);
        return { tool: `mcp__${PLUGIN_ID}__${spec.name}`, dispose: async () => {} };
      },
    },
    ui: {
      resolve: () => Object.fromEntries(['Box', 'Text', 'Link'].map(type => [type, props => ({ type, ...props })])),
      invalidate: (event) => { host.invalidations.push(event); },
      log: (text, options) => { host.logs.push({ text, to: options?.to ?? 'transcript' }); },
    },
  };

  return Object.assign(host, {
    emit,
    async load(options) {
      await host.unload();
      loads += 1;
      host.tools = [];
      host.commands = [];
      host.mod = await import(`${entry.href}?load=${loads}`);
      host.mod.register(on, options);
      return host.mod;
    },
    start({ isInteractive = true } = {}) {
      interactive = isInteractive;
      return emit('session.start', { cwd, surface: isInteractive ? 'terminal' : null, isInteractive }, async () => ({ cwd }));
    },
    // One call of `tool` as the host raises it: the `tool.call` hooks round its execution, which for a tool the instance registered is its
    // `tool.run` hooks and for any other `ran`. `origin` is the plugin whose `$.tool.call` raised it, none for the model's.
    toolCall(tool, { id, agentId, origin, input = {}, ran = async () => ({ result: 'ran' }) } = {}) {
      const e = { tool, tool_use_id: id, ...(agentId === undefined ? {} : { agentId }), ...input };
      const raisedBy = origin === undefined ? ENGINE : { plugin: origin, tier: 'user' };
      const own = host.tools.some(spec => tool === `mcp__${PLUGIN_ID}__${spec.name}`);
      const run = own ? () => emit('tool.run', e, async () => { throw new Error('no hook answered this call'); }, raisedBy) : ran;
      return emit('tool.call', e, run, raisedBy);
    },
    // `turn.step` streams: its hooks are async generators and `next(e)` is the stream beneath, drained here to the step's result.
    // `signal` is the dispatch's: the case aborts it where the host would abandon the step.
    async step({ turnId = 'turn', index = 0, agentId, signal } = {}) {
      const e = { turnId, index, model: 'mock', messageCount: 1, ...(agentId === undefined ? {} : { agentId }) };
      const stream = emit('turn.step', e, async function* () {
        host.events.push({ request: index });
        return { turnId, index, answer: '' };
      }, ENGINE, signal);
      let piece = await stream.next();
      while (!piece.done) piece = await stream.next();
      return piece.value;
    },
    turnStart({ turnId = 'turn', agentId } = {}) {
      const e = { turnId, text: '', ...(agentId === undefined ? {} : { agentId }) };
      return emit('turn.start', e, async () => ({ turnId }));
    },
    complete({ turnId = 'turn', agentId, reason = 'answer' } = {}) {
      const e = { turnId, reason, answer: '', ...(agentId === undefined ? {} : { agentId }) };
      return emit('turn.complete', e, async () => ({ text: '' }));
    },
    state(status) {
      return emit('session.state', { status }, async () => ({ status }));
    },
    // One `/name args` as the host runs a command a plugin registered: no core answers it.
    command(name, args = '') {
      if (!host.commands.some(spec => spec.name === name)) throw new Error(`no such command: ${name}`);
      return emit('command.run', { command: name, args }, async () => { throw new Error('no hook answered this command'); });
    },
    // What the band above the prompt draws of the Mod on `surface`, its screen of `rows` rows, or null where the Mod's hook passes.
    band({ surface = 'terminal', rows = 40, maxRows = 20, bodyColumns = 95, isCollapsed = false, hasSurvey = false } = {}) {
      const e = {
        surface, component: 'AbovePrompt', requestId: 'above-prompt', viewport: { columns: bodyColumns + 5, rows },
        props: { maxRows, bodyColumns, isCollapsed, hasSurvey },
      };
      return emit('ui.render', e, () => null);
    },
    // One key pressed at the prompt: `passed` where it goes on to the host. Nothing is waited for, the host taking no answer past 50 ms.
    press(key, modifiers = {}) {
      let passed = false;
      const answer = emit('ui.key', { component: 'Prompt', requestId: 'site:prompt', key, ...modifiers }, () => { passed = true; return {}; });
      if (answer instanceof Promise) throw new Error(`the hook of ${key} did not answer at once`);
      return { passed };
    },
    async unload() {
      hooks = [];
      for (const child of host.children) child.kill();
      await settle();
    },
    // The element the hook chain answers at the status line site, over the engine's own `text`; `null` where the site is not dispatched.
    async statusTree(text = 'engine') {
      if (!interactive) return null;
      const props = { text, isManaged: false, isWorking: false, maxRows: 5, columns: 80 };
      return emit('ui.render', { surface: 'terminal', component: 'StatusLine', requestId: 'status-line', props },
        async e => ({ type: 'Text', children: e.props.text === null ? [] : [e.props.text] }));
    },
    // What that element reads as.
    async statusLine(text = 'engine') {
      const drawn = await host.statusTree(text);
      return drawn === null ? null : textOf(drawn);
    },
  });
}
