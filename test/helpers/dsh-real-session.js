// test/helpers/dsh-real-session.js — a session log read back through the checkout's own session query service.
// The service is `SessionQueryEngine` of `SW_DSH_CHECKOUT` over its own `SessionStore`: `readSession` validates and clones the log of a live session as DSH does, so what a test hands the host is a snapshot DSH produced, not one the test built. Without a checkout the module loads and `realReadSession` rejects.
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { modeKit } from './dsh-mode-kit.js';

const fromCheckout = path => import(pathToFileURL(join(process.env.SW_DSH_CHECKOUT, path)).href);

// The real surface accepts a replacement only over nodes it holds, each cited, while a fixture's carrier names the seq of the call record it cites as its end and a clear names the first event of a range an earlier carrier has replaced: the replacement over the nodes of `surface` that `event` cites between the two seqs it names, `{ from, to }` their places and `op` the surface op that names them.
function replacementOver(surface, event) {
  const { startSeq, endSeq } = event.surfaceOp;
  const inside = seq => seq >= startSeq && seq <= endSeq && event.sourceEventSeqs.includes(seq);
  const from = surface.findIndex(inside);
  const to = surface.findLastIndex(inside);
  if (from < 0) throw new Error(`no surface node of seq ${event.seq} between ${startSeq} and ${endSeq}`);
  return { from, to, op: { op: 'replace', startSeq: surface[from], endSeq: surface[to] } };
}

/**
 * `events` appended to `session` as DSH's own append records them: a plugin record through `appendPluginRecord`, any other event with its surface op, a replacement over the surface nodes it covers.
 * The session numbers its events from zero, so the log must be contiguous and what comes before its first seq is written as records of a plugin no projection reads: every seq the log names, in the events and in the records' data, stays its own.
 */
function appendLog(session, events) {
  const [{ seq: first }] = events;
  if (!events.every((event, index) => event.seq === first + index)) throw new Error('the log is not contiguous');
  for (let seq = 0; seq < first; seq += 1) modeKit.appendPluginRecord(session, 'plugin:session-watcher-test/padding', {});
  const surface = [];
  for (const event of events) {
    if (event.ignorable === true) {
      modeKit.appendPluginRecord(session, event.type, event.data);
      continue;
    }
    let surfaceOp = event.surfaceOp;
    if (surfaceOp?.op === 'replace') {
      const { from, to, op } = replacementOver(surface, event);
      surfaceOp = op;
      surface.splice(from, to - from + 1, event.seq);
    } else if (surfaceOp !== undefined) surface.push(event.seq);
    const appended = session.append(event.type, event.data, {
      ...(surfaceOp === undefined ? {} : { surfaceOp }), ...(event.sourceEventSeqs === undefined ? {} : { sourceEventSeqs: event.sourceEventSeqs }),
    });
    if (appended.seq !== event.seq) throw new Error(`the log's seq ${event.seq} was written as ${appended.seq}`);
  }
}

/**
 * The `readSession` of the checkout's session query service over live sessions that hold `logs`, `{ [sessionId]: { events, cwd? } }`, each `events` a contiguous log of the builders of `dsh-events.js` and `cwd` the directory the session is created in (none where it is left out); `dispose()` ends the context they live in.
 * An id the logs do not name is a session the service neither holds nor lists, which it rejects as it does.
 */
export async function realReadSession(logs) {
  const [{ Context }, { SessionStore }, testkit, { SessionProjectionRegistry }, { SessionQueryEngine }] = await Promise.all([
    'vendor/cordis/lib/index.js', 'packages/core/session-store/lib/index.js', 'packages/test-support/agent-loop-testkit/lib/index.js',
    'packages/session/session-projection/lib/index.js', 'packages/session-query/session-query/lib/index.js',
  ].map(fromCheckout));
  class EmptySearchEngine extends SessionQueryEngine {
    searchSessions() { return Promise.resolve({ items: [] }); }
    async searchEvents(request) { return { session: (await this.readSurface(request.sessionId)).session, items: [] }; }
  }
  const ctx = new Context();
  await ctx.plugin(testkit.MemorySessionDataService);
  await ctx.plugin(SessionStore);
  await ctx.plugin(SessionProjectionRegistry);
  await ctx.plugin(EmptySearchEngine);
  for (const [id, { events, cwd }] of Object.entries(logs)) appendLog(await testkit.createLiveSession(ctx, { id, ...cwd === undefined ? {} : { meta: { cwd } } }), events);
  return { readSession: sessionId => ctx.sessionQuery.readSession(sessionId), dispose: () => ctx.fiber.dispose() };
}
