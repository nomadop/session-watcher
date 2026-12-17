// dsh/src/client/monitor-store.js — per-session access to the monitor's live rows, detail resources and on-demand settlement.
/** The statuses of an attempt still in progress, whose detail moves with its stream. */
export const ACTIVE_STATUSES = ['generating', 'validating'];

const ROWS_ENDPOINT = 'inner-monitor';
const UNAVAILABLE_CODE = 'inner_monitor_unavailable';
const UNAVAILABLE = Object.freeze({ kind: 'unavailable' });
const messageOf = error => String(error?.message ?? error);
// What a detail rests on is the status and revision of its row; a handoff row has no status.
const sameFacts = (a, b) => a === b || (a !== null && b !== null && a.status === b.status && a.revision === b.revision);

// A success is `ready`; the failure envelope naming `inner_monitor_unavailable` is `unavailable`; any other failure envelope is `unreachable` with the host's message.
function fold(reply, ready) {
  if (reply.ok === true) return ready(reply.value);
  return reply.error?.code === UNAVAILABLE_CODE ? UNAVAILABLE : { kind: 'unreachable', message: messageOf(reply.error) };
}

// The rows' success names an attempts list. Other event lists are empty when omitted by the host, and the progress and the settlements the host priced of them are empty objects.
function foldRows(reply) {
  return fold(reply, (value) => {
    if (!Array.isArray(value?.attempts)) throw new Error('the inner monitor answered no attempts');
    return {
      kind: 'ready', attempts: value.attempts, handoffs: value.handoffs ?? [], scores: value.scores ?? [], gates: value.gates ?? [], walletAlerts: value.walletAlerts ?? [], payback: value.payback ?? {}, settlements: value.settlements ?? {},
    };
  });
}

const foldResource = reply => fold(reply, value => ({ kind: 'ready', value }));

// These watcher reads carry a live/stored-state envelope inside the channel reply.
const foldLive = (reply, read) => fold(reply, ({ state, payload }) => state === 'live' ? { kind: 'ready', value: read(payload) } : UNAVAILABLE);

// The answer whole, which both drawers read alike (`settlementViewOf`); one that lacks what a drawer shows and draws from is unreachable like a rejection.
function foldCurrentSettlement(reply) {
  return fold(reply, (value) => {
    const { epoch, calls, base, status } = value ?? {};
    if (!Number.isSafeInteger(epoch) || epoch < 1 || !Array.isArray(calls) || base === undefined || status === undefined) {
      throw new Error('the inner monitor answered an incomplete settlement snapshot');
    }
    return { kind: 'ready', value };
  });
}

// One read as a result: whatever `send` throws or rejects with, and whatever `foldReply` refuses, is `unreachable`.
async function settle(send, foldReply) {
  try {
    return foldReply(await send());
  } catch (error) {
    return { kind: 'unreachable', message: messageOf(error) };
  }
}

// One serialized read loop: a request while a read is in flight marks one more read after it, which runs while `repeat()` holds.
// `reset()` abandons the read in flight: its answer, whenever it comes, applies nothing.
function createReadLoop({ pull, apply, repeat }) {
  let epoch = 0;
  let inflight = false;
  let dirty = false;

  async function run() {
    const mine = epoch;
    inflight = true;
    try {
      do {
        dirty = false;
        const result = await pull();
        if (mine !== epoch) return;
        apply(result);
      } while (dirty && repeat());
    } finally {
      if (mine === epoch) inflight = false;
    }
  }

  return {
    get inflight() { return inflight; },
    request() {
      if (inflight) dirty = true;
      else void run();
    },
    reset() {
      epoch += 1;
      inflight = false;
      dirty = false;
    },
  };
}

/**
 * The reader of the body of the rows a settlement shows, over `read(address)`, which answers a result and never rejects: the text of an event target (the address its seq) or the pruned lines of a file row (the address its carrier and place). It reads nothing until a row is chosen and one read for each choice: a choice made while another is read and a choice of nothing leave the answer of a read no longer wanted nowhere, so that a row left and chosen again is read again. `select(key, address = key)` chooses the row `key` (null for none), read at `address`; `state` is `{ selected, result }`, the chosen key or null and its read as a resource result, null while it is read; the object is replaced at each change, which `subscribe(listener)` calls back and answers the unsubscribe of. It is the page's own, kept nowhere else: another cut or another session is another reader, which an answer of this one never reaches, and a page that is gone leaves it with no listener.
 */
function createTargetReader(read) {
  let state = { selected: null, result: null };
  let turn = 0;
  const listeners = new Set();
  const move = (next) => {
    state = next;
    for (const listener of [...listeners]) listener();
  };
  return {
    get state() { return state; },
    select(key, address = key) {
      if (key === state.selected) return;
      turn += 1;
      const mine = turn;
      move({ selected: key, result: null });
      if (key === null) return;
      void read(address).then((result) => {
        if (mine === turn) move({ selected: key, result });
      });
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}

/**
 * One store per session over `call(endpoint, payload)`, the channel-bound RPC call: it carries the session in `payload`, answers the channel's `{ ok: true, value }` or `{ ok: false, error }` and rejects on a transport failure.
 * `stores.for(id)` keeps the session's handles; `stores.signal(id)` signals an existing store and ignores an unknown id; `stores.openAll()` signals every store. No timer runs.
 *
 * `readCurrentSettlement()` returns the current settlement answer or a read failure without retaining it or subscribing to updates. `readCurrentFiles()` likewise reads the effective file tiers and the attributed contents separately, keeping the rest of the list usable if one file read fails.
 * `settlementTarget({ segment, through })` is a new target reader (`createTargetReader`) for the cut a settlement answer named, over `inner-monitor/settlement/target`; the store keeps none. `settlementPruned({ segment, through })` is the same for the pruned lines of a file row of that settlement's activity, over `inner-monitor/settlement/pruned`, chosen by the row's key and read at `{ carrier, file }` (its `carrier` and `index`).
 * `rows.result` is null before the first read, then as the last read of `inner-monitor` answered: `{ kind: 'ready', attempts, handoffs, scores, gates, walletAlerts, payback, settlements }`, `payback` and `settlements` as the host priced them (`{}` where it sent none), `{ kind: 'unavailable' }` for `inner_monitor_unavailable`, or `{ kind: 'unreachable', message }` for any other failure, a rejection or an answer without an attempts list; only a read sets it.
 * A store's signal is ignored without a listener on its session, rows or resource; otherwise it reads the rows at once or, with a read in flight, marks one more read after it, so signals that arrive meanwhile cost one read. `subscribe(listener)` signals and answers the unsubscribe; it never calls `listener` synchronously, so a new subscriber reads `result` first. The listener hears each completed read.
 *
 * `resource({ endpoint, attempt, handoff, score, gate, slot })` reads a detail by endpoint and row id, with `slot` also naming a slot's first seq for `inner-monitor/slot`. One identity has one handle for the page's lifetime. Its `result` is null, `{ kind: 'ready', value }` with the endpoint's whole payload, `{ kind: 'unavailable' }` or `{ kind: 'unreachable', message }`, folded as the rows are.
 * A detail rests on the status and revision of its row in the latest ready rows (ids are seqs of different events), kept for every resource, subscribed or not; a failed rows read leaves them. A subscribed resource reads the rows first while none were ready, and reads nothing for an id the rows do not name.
 * An attempt in progress is read again at every signal, open and subscription, signals during the read costing one more, and its last ready stays the result until the new answer completes. A settled attempt is read until a read succeeds, whatever fields the payload lacks; that snapshot is kept for its facts. A failure or a rejection leaves the facts unobtained and is the result until a later read completes; a re-subscription, a signal or an open reads them again while no read is in flight, and nothing else does.
 * When a rows read moves an attempt's facts, each resource of that attempt takes the new facts, a null result and no read in flight, all before any listener runs; then the rows listeners hear the rows, the resource's listeners hear null, and the new facts are read. The abandoned read's answer applies nothing.
 *
 * @param {{ call: (endpoint: string, payload: object) => Promise<object> }} options
 */
export function createMonitorStores({ call }) {
  const stores = new Map();

  function createStore(sessionId) {
    const rowListeners = new Set();
    const resources = new Map();
    let rowsResult = null;
    // The facts of the latest ready rows by id; null while none were ready.
    let baseline = null;

    const subscribed = () => rowListeners.size > 0 || [...resources.values()].some(entry => entry.listeners.size > 0);
    const isActive = entry => ACTIVE_STATUSES.includes(entry.facts.status);
    const wanted = entry => entry.listeners.size > 0 && entry.facts !== null && (isActive(entry) || !entry.obtained);
    const refresh = (entry) => { if (wanted(entry)) entry.reader.request(); };

    function applyRows(result) {
      rowsResult = result;
      const cleared = [];
      if (result.kind === 'ready') {
        baseline = new Map([...result.attempts, ...result.handoffs, ...result.scores, ...result.gates].map(row => [row.id, { status: row.status, revision: row.revision }]));
        for (const entry of resources.values()) {
          const facts = baseline.get(entry.owner) ?? null;
          if (sameFacts(facts, entry.facts)) continue;
          entry.facts = facts;
          entry.obtained = false;
          entry.reader.reset();
          if (entry.result === null) continue;
          entry.result = null;
          cleared.push(entry);
        }
      }
      for (const listener of [...rowListeners]) listener(result);
      for (const entry of cleared) for (const listener of [...entry.listeners]) listener(null);
      for (const entry of resources.values()) refresh(entry);
    }

    const rowsReader = createReadLoop({
      pull: () => settle(() => call(ROWS_ENDPOINT, { sessionId }), foldRows),
      apply: applyRows,
      repeat: subscribed,
    });

    function signal() {
      if (!subscribed()) return;
      rowsReader.request();
    }

    function createEntry({ endpoint, owner, address }) {
      const payload = { sessionId, ...address };
      const entry = { owner, facts: baseline?.get(owner) ?? null, result: null, obtained: false, listeners: new Set() };
      entry.reader = createReadLoop({
        pull: () => settle(() => call(endpoint, payload), foldResource),
        apply(result) {
          entry.result = result;
          if (result.kind === 'ready') entry.obtained = true;
          for (const listener of [...entry.listeners]) listener(result);
        },
        repeat: () => wanted(entry) && isActive(entry),
      });
      entry.handle = {
        get result() { return entry.result; },
        subscribe(listener) {
          entry.listeners.add(listener);
          // Without ready rows no status is known, and none is guessed: the rows are read first, and a rows read in flight is that read.
          if (baseline === null) {
            if (!rowsReader.inflight) rowsReader.request();
          } else {
            refresh(entry);
          }
          return () => { entry.listeners.delete(listener); };
        },
      };
      return entry;
    }

    async function readCurrentFiles(signal) {
      const current = await settle(() => call('score-candidates', { sessionId }, signal), reply => foldLive(reply, ({ candidates }) => candidates.filter(candidate => candidate.kind === 'file')));
      if (current.kind !== 'ready') return current;
      if (signal?.aborted) return UNAVAILABLE;
      const tiersByPath = Object.fromEntries(current.value.map(({ key, tier }) => [key, tier]));
      const files = await Promise.all(current.value.map(async ({ key: path }) => {
        const result = await settle(() => call('bucket/file', { sessionId, path }, signal), reply => foldLive(reply, (file) => {
          if (typeof file?.reason !== 'string' && (!Number.isFinite(file?.total) || !Array.isArray(file.runs))) throw new Error('the host answered no file contents');
          return file;
        }));
        return result.kind === 'ready' ? result.value : { path, reason: 'unavailable' };
      }));
      return { kind: 'ready', value: { files, tiersByPath } };
    }

    return {
      signal,
      handles: {
        rows: {
          get result() { return rowsResult; },
          subscribe(listener) {
            rowListeners.add(listener);
            signal();
            return () => { rowListeners.delete(listener); };
          },
        },
        readCurrentSettlement() {
          return settle(() => call('inner-monitor/settlement/current', { sessionId }), foldCurrentSettlement);
        },
        readCurrentFiles,
        settlementTarget({ segment, through }) {
          return createTargetReader(seq => settle(() => call('inner-monitor/settlement/target', { sessionId, segment, through, seq }), foldResource));
        },
        settlementPruned({ segment, through }) {
          return createTargetReader(({ carrier, file }) => settle(() => call('inner-monitor/settlement/pruned', { sessionId, segment, through, carrier, file }), foldResource));
        },
        resource({ endpoint, attempt, handoff, score, gate, slot }) {
          const address = gate !== undefined ? { gate } : score !== undefined ? { score } : handoff !== undefined ? { handoff } : slot === undefined ? { attempt } : { attempt, slot };
          const owner = gate ?? score ?? handoff ?? attempt;
          const identity = JSON.stringify([endpoint, owner, slot ?? null]);
          let entry = resources.get(identity);
          if (!entry) {
            entry = createEntry({ endpoint, owner, address });
            resources.set(identity, entry);
          }
          return entry.handle;
        },
      },
    };
  }

  return {
    for(sessionId) {
      let store = stores.get(sessionId);
      if (!store) {
        store = createStore(sessionId);
        stores.set(sessionId, store);
      }
      return store.handles;
    },
    signal(sessionId) {
      stores.get(sessionId)?.signal();
    },
    openAll() {
      for (const store of stores.values()) store.signal();
    },
  };
}
