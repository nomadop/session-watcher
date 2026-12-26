// public/lib/compactionSettings.js — the Session Watcher settings form's logic: the shape and validation of its settings and the immediate write of each choice.
// It sees plain data and two capabilities handed in, `settings` (read, subscribe, write) and `models` (list), so a DSH page and a dashboard page can each supply their own: no Cordis, DSH, React or DOM is behind it.

/** The compaction policies, from the most aggressive to the most conservative; the host's presets hold the same ids. */
export const PRESET_IDS = Object.freeze(['E2', 'W2', 'M2', 'S3', 'X3']);

/** The reminder cadences, from the most frequent reminders to the least; `lib/wallet-cadence.js` holds the same ids. */
export const CADENCE_IDS = Object.freeze(['F200', 'F150', 'F100', 'F075', 'F050']);

const isRoute = value => value !== null && typeof value === 'object' && ['provider', 'model'].every(key => typeof value[key] === 'string' && value[key] !== '');

// What each setting accepts; a setting not here does not exist.
const VALID = {
  showCompactionOption: value => typeof value === 'boolean',
  compactionPreset: value => PRESET_IDS.includes(value),
  reminderCadence: value => CADENCE_IDS.includes(value),
  summaryFallbackModel: value => value === null || isRoute(value),
  subagentsInheritCompaction: value => typeof value === 'boolean',
  bucketScoreCalibration: value => typeof value === 'boolean',
  autoHandoff: value => typeof value === 'boolean',
  carrierResponsesBreakpoint: value => typeof value === 'boolean',
};

// The key of a route in a choice list: opaque, looked up and never parsed; it names the pair unambiguously and holds no character a markup attribute cannot.
const routeKey = route => JSON.stringify([route.provider, route.model]);

// A route is its two ids; every other value is its own.
const same = (a, b) => a === b || (isRoute(a) && isRoute(b) && a.provider === b.provider && a.model === b.model);

// The accepted values as the form holds them: a backup model the host leaves out is none, and a breakpoint switch it leaves out is off.
const normalized = values => ({ ...values, summaryFallbackModel: values.summaryFallbackModel ?? null, carrierResponsesBreakpoint: values.carrierResponsesBreakpoint === true });

/**
 * One form over `settings`, `{ read, subscribe, write }`: `read()` answers `{ status: 'loading' | 'ready' | 'unavailable', values, writable }` of what the host accepted, `subscribe(listener)` answers the unsubscribe, and `write(field, value)` settles with whether the host accepted that one field, rejecting where it could not be asked.
 * `models.list()` resolves the catalog, `{ groups: [{ id, name, models: [{ id, name }] }], failures: [{ id, name }] }`, and rejects where it cannot be read.
 * The form answers `getSnapshot()` and `subscribe(listener)` for what a view renders and `set`, `dismiss`, `loadModels`, `invalidateModels` and `reset` for what it does.
 * A snapshot's `values` are what the host accepted under the choices being written, `saving` names the fields being written, and `failed` those whose last write was not accepted.
 * The backup model's choices are the catalog's and nothing else: none is picked for the user, and a saved route the catalog does not list stays what the form shows, marked unavailable once the catalog has answered.
 *
 * @param {{ settings: object, models: { list: () => Promise<{ groups: object[], failures: object[] }> } }} capabilities
 */
export function createSettingsForm({ settings, models }) {
  const listeners = new Set();
  const writing = new Set();
  const failed = new Set();
  // The value chosen for each field written since no write was out. It shows over the mirror until every write has ended, because the mirror does not take in the answer to a write a later one overtook.
  let chosen = {};
  // The catalog: its state, what it answered and the request that stands, so an older answer never replaces a newer one.
  let catalog = { status: 'idle', groups: [], partial: [] };
  let request = 0;
  const changed = () => { for (const listener of [...listeners]) listener(); };
  const unsubscribe = settings.subscribe(changed);

  // The catalog's groups with a key for each model, and the route the form holds where the catalog does not list it.
  function choicesOf(route) {
    const groups = catalog.groups.map(({ id, name, models: listed }) => ({
      id, name, models: listed.map(model => ({ key: routeKey({ provider: id, model: model.id }), provider: id, model: model.id, name: model.name })),
    }));
    const listed = route !== null && groups.some(group => group.models.some(model => model.provider === route.provider && model.model === route.model));
    const saved = route === null || listed ? null : { key: routeKey(route), provider: route.provider, model: route.model, unavailable: catalog.status === 'ready' };
    return { groups, saved };
  }

  function snapshot() {
    const state = settings.read();
    const shown = { status: catalog.status, partial: catalog.partial };
    const writes = { saving: [...writing], failed: [...failed] };
    if (state.status !== 'ready') return { status: state.status, writable: false, values: null, ...writes, catalog: shown, choices: choicesOf(null) };
    const values = { ...normalized(state.values), ...chosen };
    return { status: 'ready', writable: state.writable, values, ...writes, catalog: shown, choices: choicesOf(values.summaryFallbackModel) };
  }

  return {
    getSnapshot: snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    /** Writes the one field at once; resolves whether the host accepted it, false too where nothing was written: the settings are not ready or writable, the field is being written, or it holds the value already. */
    async set(field, value) {
      const { status, writable, values } = snapshot();
      if (status !== 'ready' || !writable || writing.has(field) || !Object.hasOwn(VALID, field) || !VALID[field](value) || same(values[field], value)) return false;
      chosen[field] = value;
      writing.add(field);
      failed.delete(field);
      changed();
      let accepted = false;
      try {
        accepted = (await settings.write(field, value)) === true;
      } catch {
        accepted = false;
      }
      writing.delete(field);
      if (!accepted) {
        delete chosen[field];
        failed.add(field);
      }
      if (writing.size === 0) chosen = {};
      changed();
      return accepted;
    },
    /** Drops the failure marks, as the page does when it is left; writes that are out stand. */
    dismiss() {
      failed.clear();
      changed();
    },
    /** Reads the catalog, superseding a read in flight; a failed read leaves an error state a later call replaces. */
    async loadModels() {
      const mine = ++request;
      catalog = { ...catalog, status: 'loading' };
      changed();
      let next;
      try {
        const { groups, failures } = await models.list();
        next = { status: 'ready', groups, partial: failures.map(failure => failure.name) };
      } catch {
        next = { status: 'error', groups: [], partial: [] };
      }
      if (mine !== request) return;
      catalog = next;
      changed();
    },
    /** A model input changed: a catalog that was asked for is read again, one never asked for stays unread. */
    invalidateModels() {
      if (catalog.status !== 'idle') void this.loadModels();
    },
    /** The connection began again: an earlier failure says nothing of the host now there, and its catalog is read again. */
    reset() {
      this.invalidateModels();
      this.dismiss();
    },
    dispose() { unsubscribe(); },
  };
}
