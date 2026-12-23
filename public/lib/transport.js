// public/lib/transport.js — SSE + poll fallback + connection state + explicit start
import { createBucketStateTracker } from './bucketState.js';

export function createTransport({ statusUrl = '/api/status', historyUrl = '/api/history', streamUrl = '/api/stream', bucketsUrl = '/api/buckets', pollMs = 2000 } = {}) {
  let state = 'connecting';
  const listeners = new Set();
  const stateListeners = new Set();
  const tickListeners = new Set();
  let pollTimer = null;
  let es = null;
  let destroyed = false;
  // One read at a time, so an older answer never lands over a newer one. A scan or a refresh names a change the
  // answer of a read in flight may predate, so one more read follows that one; a poll only asks again, and is skipped.
  let inflight = null;
  let outdated = false;

  // Bucket-state signals for loading UX (States 2a/2b)
  const bucketStateListeners = new Set();
  const bucketTracker = createBucketStateTracker();
  bucketTracker.subscribe((s) => { for (const cb of bucketStateListeners) cb(s); });

  function notify(status, history, capabilities, bucketData) { for (const cb of listeners) cb(status, history, capabilities, bucketData); }
  function notifyTick(uptime) { for (const cb of tickListeners) cb(uptime); }
  function notifyState() { for (const cb of stateListeners) cb(state); }
  function setState(s) { if (state !== s) { state = s; notifyState(); } }

  async function fetchData() {
    bucketTracker.begin();
    try {
      const [sRes, hRes, bRes] = await Promise.all([
        fetch(statusUrl), fetch(historyUrl),
        fetch(bucketsUrl).catch(() => null),  // buckets failure must not sink status/history
      ]);
      if (!sRes.ok || !hRes.ok) { bucketTracker.end(); setState('disconnected'); return; }
      const status = await sRes.json();
      const history = await hRes.json();
      let bucketData = null;
      if (bRes && bRes.ok) {
        try { bucketData = await bRes.json(); } catch { bucketData = null; }
      }
      bucketTracker.end(bucketData !== null);  // a failure covers both HTTP error (bRes.ok=false) and network error (bRes=null)
      if (pollTimer) setState('polling');
      notify(status, history, null, bucketData);  // capabilities computed downstream in app.js
    } catch { bucketTracker.end(false); setState('disconnected'); }
  }

  function read() {
    inflight ??= fetchData().finally(() => {
      inflight = null;
      if (outdated && !destroyed) { outdated = false; read(); }
    });
    return inflight;
  }

  function readChange() {
    if (inflight) outdated = true;
    return read();
  }

  function startPolling() {
    if (pollTimer || destroyed) return;
    setState('polling');
    pollTimer = setInterval(read, pollMs);
  }

  function connect() {
    if (destroyed) return;
    try {
      es = new EventSource(streamUrl);
      es.onopen = () => setState('sse-live');
      es.onmessage = (e) => {
        try {
          const msg = JSON.parse(e.data);
          if (msg.type === 'tick') {
            // Switch connection state label when replay is active
            if (msg.replay) setState('replay');
            else if (state === 'replay') setState('sse-live');
            notifyTick(msg.uptime);
          } else if (msg.type === 'scan') {
            readChange();
          }
        } catch {}
      };
      es.onerror = () => { es.close(); es = null; startPolling(); };
    } catch { startPolling(); }
  }

  return {
    onData(cb) { listeners.add(cb); return () => listeners.delete(cb); },
    onTick(cb) { tickListeners.add(cb); return () => tickListeners.delete(cb); },
    onStateChange(cb) { stateListeners.add(cb); return () => stateListeners.delete(cb); },
    onBucketState(cb) { bucketStateListeners.add(cb); return () => bucketStateListeners.delete(cb); },
    get connectionState() { return state; },
    get bucketState() { return bucketTracker.state; },
    refresh: readChange,
    start() { read(); connect(); },
    destroy() {
      destroyed = true;
      if (es) { es.close(); es = null; }
      if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
      listeners.clear(); stateListeners.clear(); tickListeners.clear(); bucketStateListeners.clear();
    }
  };
}
