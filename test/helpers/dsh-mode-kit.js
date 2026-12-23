// test/helpers/dsh-mode-kit.js — the `dsh-session` values the session mode reaches through the kit (`appendPluginRecord`, `pluginRecordOf`) and the sessions they work on, the `dsh-llm` stream readers the monitor adds, the surface fold and message projections the DSH surface facts take, and the session query service's failure.
// With `SW_DSH_CHECKOUT` naming a built checkout the values are the real package's over its real detached `Session` (`dsh-session-fixture.js`), and a checkout that lacks a built artifact throws where it is loaded; without one a recording double stands in, with the same grammar, envelope and `ignorable` mark, and `SURFACE_KIT` is null.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { SESSION_FIXTURE_LIBS, loadSessionFixture } from './dsh-session-fixture.js';

const CHECKOUT = process.env.SW_DSH_CHECKOUT;
const SESSION_LIB = 'packages/core/session-store/lib/index.js';
const FORK_LIB = 'packages/core/session/lib/index.js';
const QUERY_LIB = 'packages/session-query/session-query/lib/index.js';
const LLM_LIB = 'packages/llm/llm/lib/index.js';
const PROJECTIONS_LIB = 'packages/session/session-format-catalog/lib/types/message-projections.js';

// A configured checkout is a promise of its artifacts: one that is missing is a failure of the environment, never a reason to fall back to the double.
async function artifact(path) {
  if (!CHECKOUT) return null;
  if (!existsSync(join(CHECKOUT, path))) throw new Error(`SW_DSH_CHECKOUT names no built ${path}; build the checkout or unset it`);
  return import(pathToFileURL(join(CHECKOUT, path)).href);
}

const real = await artifact(SESSION_LIB);
const fork = await artifact(FORK_LIB);
for (const path of SESSION_FIXTURE_LIBS) await artifact(path);
const fixture = real === null ? null : await loadSessionFixture(CHECKOUT);
const query = await artifact(QUERY_LIB);
const llm = await artifact(LLM_LIB);
const projections = await artifact(PROJECTIONS_LIB);

/** The compaction settings a deployment that never saved any reads: the Config's own defaults. */
export const DEFAULT_SETTINGS = Object.freeze({ preset: 'M2', fallbackModel: null, inheritInSubagents: false });

/** The settings of a user who asked their subagents to follow the compaction choice. */
export const INHERITING_SETTINGS = Object.freeze({ ...DEFAULT_SETTINGS, inheritInSubagents: true });

/** Whether the kit and its sessions are the checkout's own. */
export const REAL_KIT = real !== null;

/** The checkout's own surface fold and the message projections of its current session format, as the DSH surface facts take them (`createSurfaceFacts`); null without a checkout. */
export const SURFACE_KIT = real === null ? null : Object.freeze({ foldSurface: real.foldSurface, projections: projections.currentSessionMessageProjections });

const PLUGIN_RECORD_TYPE = /^plugin:[a-z0-9][a-z0-9._-]*(?:\/[a-z0-9][a-z0-9._-]*)*$/u;

// A detached log with the members of `Session` the mode reads: `id`, `header`, `firstLiveSeq`, `eventAt`, `snapshotEvents` and `append`, which answers the event it appended as the real method does.
// As the real constructor does, a new session's non-empty log is followed by the end-seed marker unless it ends in one, a seeded one's log by a marker tagged inherited unless its cut already holds one, a stored session's log always by one, and `firstLiveSeq` is the log's length before that marker.
function doubleSession({ id, header, seed, inheritedEventCount = 0, mode }) {
  const log = (seed ?? []).map(event => structuredClone(event));
  const firstLiveSeq = log.length;
  const last = log.at(-1);
  const cut = log[inheritedEventCount];
  const marker = data => log.push({ type: 'session/end-seed', seq: log.length, time: Date.now(), data });
  if (mode === 'restore') {
    if (last?.type !== 'session/end-seed') marker({});
  } else if (header.isSeeded) {
    if (!(cut?.type === 'session/end-seed' && cut.data.inherited === true)) marker({ inherited: true });
  } else if (last !== undefined && last.type !== 'session/end-seed') marker({});
  return {
    id,
    header,
    firstLiveSeq,
    eventAt: seq => log[seq],
    snapshotEvents: () => [...log],
    append(type, data) {
      const event = { type, seq: log.length, time: Date.now(), data: structuredClone(data) };
      log.push(event);
      return event;
    },
  };
}

const doubleKit = {
  appendPluginRecord(session, type, data) {
    if (!PLUGIN_RECORD_TYPE.test(type)) throw new Error(`plugin record type "${type}" is outside the grammar`);
    const event = session.append(type, data);
    event.ignorable = true;
    return event.seq;
  },
  pluginRecordOf(event) {
    if (event.ignorable !== true || !PLUGIN_RECORD_TYPE.test(event.type)) return undefined;
    return { type: event.type, seq: event.seq, time: event.time, data: event.data };
  },
};

/** The failure the session-query service rejects `readSession` with, `code` one of its closed taxonomy: the checkout's own `SessionQueryError` where there is one, else an `Error` of the same name and `code`. */
export function sessionQueryError(message, code) {
  return query === null ? Object.assign(new Error(message), { name: 'SessionQueryError', code }) : new query.SessionQueryError(message, code);
}

/** The kit `createInnerMode…` functions take: `{ appendPluginRecord, pluginRecordOf }`. */
export const modeKit = real === null ? doubleKit : { appendPluginRecord: real.appendPluginRecord, pluginRecordOf: real.pluginRecordOf };

/** The kit the monitor reads, the mode's values and the stream readers of `dsh-llm`; null without a checkout that has them. */
export const monitorKit = llm === null ? null : { ...modeKit, assembleAssistantStream: llm.assembleAssistantStream, lastAssistantStreamChunk: llm.lastAssistantStreamChunk };

/** The compact stream the checkout's accumulator keeps of `chunks`, a tick apart; needs the checkout's `dsh-llm`. */
export function compactStreamOf(chunks) {
  const accumulator = new llm.AssistantStreamAccumulator();
  chunks.forEach((chunk, tick) => accumulator.push({ time: 1_700_000_000_000 + tick, chunk }));
  return accumulator.snapshot();
}

/** `session` as it is under a DSH that has dropped the deprecated `Session.eventAt`: a read of it throws. */
export function withoutEventAt(session) {
  Object.defineProperty(session, 'eventAt', { value() { throw new Error('Session.eventAt is no longer available'); } });
  return session;
}

/** A session header in the log's current shape. */
export const sessionHeader = (id, extra = {}) => ({ version: 4, id, createdAt: 1, isSeeded: false, ...extra });

/**
 * A detached session of `id`; `header` adds to the header (`origin`, `parentSession`, `isSeeded`), `seed` and `inheritedEventCount` seed the log as a fork's child is seeded, and `mode` `restore` makes it a stored session as a resume reads it.
 * `seed` is an array of events whose seqs are their indexes.
 */
export function newSession(id, { header = {}, seed, inheritedEventCount, mode = 'create' } = {}) {
  const full = sessionHeader(id, header);
  if (fixture !== null) return fixture.detachedSession(full, { seed, inheritedEventCount, mode });
  return doubleSession({ id, header: full, seed, inheritedEventCount, mode });
}

/** The inclusive prefix `through` of `session` as a fork's child is seeded with it: the events, the inherited cut and the closers of an open tail. */
export function forkSeedOf(session, through) {
  if (fork !== null) return fork.buildForkSeed(session.snapshotEvents(), through);
  const prefix = session.snapshotEvents().slice(0, through + 1);
  return [...prefix, { type: 'session/end-seed', seq: through + 1, time: prefix[through].time, data: { inherited: true } }];
}

/** The turn boundary `agents.turnBoundaryOf` states for `session`: the last turn started and the open turn's start, null when every started turn has ended. */
export function turnBoundaryOf(session) {
  let openTurnStartSeq = null;
  let lastTurn = 0;
  for (const event of session.snapshotEvents()) {
    if (event.type === 'turn/start') {
      openTurnStartSeq = event.seq;
      lastTurn = event.data.turn;
    } else if (event.type === 'turn/end') openTurnStartSeq = null;
  }
  return { openTurnStartSeq, lastStepStartSeq: null, lastStepBoundary: null, lastTurn };
}

/** An `agents` service answering `turnBoundaryOf` as the real method does, on the service alone. */
export function fakeAgents() {
  const agents = {
    turnBoundaryOf(session) {
      if (this !== agents) throw new TypeError('turnBoundaryOf called without its service');
      return turnBoundaryOf(session);
    },
  };
  return agents;
}
