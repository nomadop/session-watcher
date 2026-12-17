// test/helpers/ingest-spy.js — what a `SessionWatcher` hands its Engine, in order, across every Engine it builds: the seam the Measurement Projection's records cross.
// The watcher builds a new Engine at each `replace` and `rotate`, so the spy stands on the one it has and on the factory it will build the next from.

/**
 * @param {import('../../lib/session-watcher.js').SessionWatcher} watcher
 * @returns {object[]} the records the Engine has taken so far, which keeps growing
 */
export function spyIngests(watcher) {
  const records = [];
  const wrap = engine => new Proxy(engine, {
    get(target, property) {
      if (property === 'ingest') return (taken) => { records.push(...taken); return target.ingest(taken); };
      const member = target[property];
      return typeof member === 'function' ? member.bind(target) : member;
    },
  });
  watcher._engine = wrap(watcher._engine);
  const create = watcher._createEngine;
  watcher._createEngine = options => wrap(create(options));
  return records;
}
