// test/helpers/dsh-session-fixture.js — the real `Session` of the checkout `SW_DSH_CHECKOUT` names, built the way the target DSH builds one: over session data (`@deepseek-ai/dsh-session-data`'s `SessionData`) a non-durable service owns, not by a `Session.create`.
// `detachedSession` is synchronous (the testkit's `MemorySessionDataService.replayDecodedLog` is) and takes the log of a fork's child or a plain session alike.
// A live session reaches `ctx.sessions` through the testkit's `createLiveSession`, which publishes it the way the agent registry does.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

/** The artifacts of the checkout a fixture session needs, relative to it; a caller's skip check names them. */
export const SESSION_FIXTURE_LIBS = Object.freeze([
  'vendor/cordis/lib/index.js',
  'packages/core/session-store/lib/index.js',
  'packages/test-support/agent-loop-testkit/lib/index.js',
]);

/** Why a case over the fixture's session skips, or false when it can run: `checkout` is unset, or lacks an artifact of the fixture's or of `libs`. */
export function sessionFixtureSkip(checkout, ...libs) {
  if (!checkout) return 'SW_DSH_CHECKOUT is unset';
  const missing = [...SESSION_FIXTURE_LIBS, ...libs].find(path => !existsSync(join(checkout, path)));
  return missing === undefined ? false : `SW_DSH_CHECKOUT names no ${missing}`;
}

/**
 * Loads the session fixture of `checkout`: `{ store, testkit, detachedSession }`.
 * `store` is `@deepseek-ai/dsh-session-store`'s module and `testkit` the agent-loop testkit's, for a case that needs more than the builder.
 * The data service lives as long as the process, so a session built here stays readable and writable for the whole test file.
 */
export async function loadSessionFixture(checkout = process.env.SW_DSH_CHECKOUT) {
  const [{ Context }, store, testkit] = await Promise.all(SESSION_FIXTURE_LIBS.map(path => import(pathToFileURL(join(checkout, path)).href)));
  const ctx = new Context();
  await ctx.plugin(testkit.MemorySessionDataService);
  await ctx.plugin(store.SessionStore);
  const service = ctx.sessionData;

  /**
   * A detached session of `header.id` over a copy of `seed`, constructed as the store constructs it: as a new session (`mode` `create`), where a non-empty log ends in an end-seed, tagged inherited where the header is seeded and an empty one stays empty, or as a stored one (`restore`), which always ends in the resume end-seed.
   * `seed` is a contiguous log from seq 0; `inheritedEventCount` is the cut of a fork's child and is 0 otherwise.
   */
  function detachedSession(header, { seed = [], inheritedEventCount = 0, mode = 'create' } = {}) {
    const data = service.replayDecodedLog({ header, events: structuredClone(seed), inheritedEventCount, eventState: 'detached' });
    return store.Session.fromData(data, { mode });
  }

  return { store, testkit, detachedSession };
}
