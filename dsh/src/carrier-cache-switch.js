// dsh/src/carrier-cache-switch.js — the owner's switch of a companion bundle, which turns the original adapter's row off and mounts the opt-in pi-ai entry in its place (`pi-ai-index.js`): `LOCAL_CARRIER_BUNDLE` where the profile holds it, `OFFICIAL_CARRIER_BUNDLE` (`dsh/carrier-cache/`) otherwise.
// A bundle's patch names its rows statically, and the switch changes no profile to fit a layout, so it selects a bundle on its own only where two things hold. The bundle is the official package this host ships: the fixed name at the install target's exact version and the target's own spec as the manager's `source`, the spec the manager saved for the declaration, not the registry that served it or the installed bytes; the switch reads no package file, and what any other package's patch does the Loader's layout cannot show, so a local, older, linked or substituted package is the owner's to patch and select by hand. And the layout is the one the official patch is written for (`layoutCause`): the original row `llm-pi-ai`, the one row of its package, in the root group of the app boot's own Include, which a replacement with no configuration of its own can inherit, and no entry of this package mounted or under the canonical id yet. A selection the manager reports it saved that does not end in a confirmed takeover is rolled back.
// It acts through the plugin manager the profile mounts and reports what the running composition shows afterwards, never what the manager answered alone.
// It installs one package, once: the official bundle, when the manager's inventory lists neither bundle, the host was given an install target and the owner has confirmed. The identity is fixed here and the version by the target, which only a composition can give (`applyHost`), so no request names a package, a spec, a registry or a script to approve; a profile without the manager, with a damaged or doubled bundle, or without a target has no install. Nothing is ever uninstalled.
// It queues nothing and promises nothing about requests in flight: a request sent while the routes change goes to whichever adapter serves them at the moment it is dispatched, and no deduplication against another manager is promised either.
import { NATIVE_PACKAGE, PI_AI_SERVICE, findNativeRow, hasJsNode, sharesContext } from './pi-ai-integration.js';

/** The profile's own activation of the pi-ai entry, a local package the owner installed beforehand: the switch reads it, observes its selection and deselects it, and never selects it on its own. */
export const LOCAL_CARRIER_BUNDLE = '@local/sw-carrier-cache-web';

/**
 * The official companion bundle (`dsh/carrier-cache/`): the one package the switch may install, named here alone. Its version is its own, independent of the Session Watcher packages, and the install target the host gives names exactly the version of its `package.json` and the one spec it is installed from; a package is this host's own when the manager reports that name, that version and that spec as its `source`.
 */
export const OFFICIAL_CARRIER_BUNDLE = '@nomadop/session-watcher-dsh-carrier-cache';

/** Cordis's `FiberState.ACTIVE`, a cross-package const enum the host's own plugin inventory mirrors the same way. */
const FIBER_ACTIVE = 2;

/** The `reason` an unverified selection answers beside its rollback, by what the manager answered: a selection it applied that the running composition does not confirm, one it saved and left for a restart, or anything else it could not do. */
const REASONS = { applied: 'not-confirmed', 'restart-required': 'restart-required' };

const BUNDLES = [LOCAL_CARRIER_BUNDLE, OFFICIAL_CARRIER_BUNDLE];

/** The id of the original adapter's row in the stock layout, the one the official bundle's patch names. */
const STOCK_ROW_ID = 'llm-pi-ai';

/** The id the official bundle's patch gives the entry it adds: a profile row under it is a collision. */
const CANONICAL_ENTRY_ID = 'llm-pi-ai-carrier-cache';

/** The app boot's own root Include: the row `include` of `cordis:include` it mounts at the root of the Loader, whose root group holds the profile's rows. This id is the contract of this switch with the app boot alone; the pi-ai entry's own discovery of its source never reads it. */
const BOOTSTRAP_INCLUDE_ID = 'include';
const INCLUDE_PLUGIN = 'cordis:include';

/** Why the switch selects nothing, whatever the layout it cannot show: the cause its answer names. */
const LAYOUT_UNSUPPORTED = 'layout-unsupported';

/**
 * The one row of the original adapter's package where it is the stock one, `{ row }`, and `{ cause }` where it is not or there is not one: the discovery the pi-ai entry runs (`findNativeRow`) over the whole Loader, the row's id `llm-pi-ai`, and its group the root group of the app boot's own Include, which is proven from the Loader itself: the row `include` at the root of the Loader is a genuine `cordis:include`, and its own tree's root group is the row's parent. Throws where the Loader has no such row.
 */
function stockRow(loader) {
  const found = findNativeRow(loader);
  if (found.cause !== undefined) return found;
  const include = loader.resolve(BOOTSTRAP_INCLUDE_ID);
  const atRoot = include.options?.name === INCLUDE_PLUGIN && include.parent === loader.root && include.subtree?.root === found.row.parent;
  return atRoot && found.row.options.id === STOCK_ROW_ID ? found : { cause: LAYOUT_UNSUPPORTED };
}

/**
 * The route keys of a row's profile dictionary where the row writes it as literal data: none for a row with no configuration or no dictionary, and null where the configuration or the dictionary is no record to read (a `!!js` node among them), which proves no route.
 */
function routeKeys(config) {
  const record = value => value !== null && typeof value === 'object' && !Array.isArray(value) && !('__jsExpr' in value);
  if (config === undefined) return [];
  if (!record(config)) return null;
  if (config.providers === undefined) return [];
  return record(config.providers) ? Object.keys(config.providers) : null;
}

const sameRoutes = (left, right) => left.length === right.length && left.every(route => right.includes(route));

/**
 * The switch's reads of the context, each made at the call that needs it, so a remount or an unmount is followed.
 * `native(source, scope)` answers the original adapter's row as the Loader composes it, `{ disabled, mounted, routes }` with `disabled` the row's own `options.disabled` being the literal `true` (the one the opt-in's activation requires, not the Loader's evaluation of an expression), `mounted` its fiber being active and `routes` the keys of the row's profile dictionary, or null where that row cannot be shown or its dictionary is no record whose keys can be read: with `source` and `scope` (`PI_AI_SERVICE`'s, as the entry read them), exactly that Entry, and only while it is still the one row of the package in that very group, the group the entry read it in and not the Entry's live `parent`; without, the stock row (`stockRow`) and no other. Only the keys and the Entry's identity are read, so a change of a value under the same key, nested ones included, is not seen: a replacement still serving its snapshot is `on`, and a mounted original beside the registered keys is the evidence of its restoration, whatever values it resolved. The entry's own startup read of the dictionary is the strict literal guard.
 * `layoutCause()` is the one synchronous check of the layout, the Loader read at the call and nothing else: null where the switch may change it on its own, and why not otherwise (`source-missing`, `source-ambiguous` or `layout-unsupported`). It holds only where the Loader holds exactly one row of the original adapter's package, that row is the stock one (`stockRow`) and one a replacement with no configuration or context of its own inherits (no `!!js` node in its switch-off or configuration, no `inject`, `intercept` or `isolate`, the guard the pi-ai entry runs on its source), no row of the Loader holds the canonical id and no opt-in entry is mounted already; anything it cannot read is `layout-unsupported`.
 * `served()` answers the routes the llm registry holds an adapter for, null where the service is absent.
 * `installTarget()` answers what the host installs the official bundle from, `{ spec, version }` with `spec` the one package spec the plugin manager takes and `version` the exact version it must come out as, or null where the host has none: the composition hands it in (`applyHost`), the plugin face the official bundle's own, and a caller that passes none has no install.
 * @param {{ get: (name: string) => unknown }} ctx
 * @param {{ installTarget?: () => ({ spec: string, version: string }|null) }} [options]
 */
export function carrierCacheDepsOf(ctx, { installTarget = () => null } = {}) {
  return {
    installTarget,
    manager: () => ctx.get('pluginManager'),
    replacement: () => ctx.get(PI_AI_SERVICE),
    layoutCause() {
      try {
        const loader = ctx.get('loader');
        const found = stockRow(loader);
        if (found.cause !== undefined) return found.cause;
        const { row } = found;
        const inherits = !hasJsNode(row.options.disabled) && !hasJsNode(row.options.config) && sharesContext(row, { options: {} });
        const taken = [...loader.entries()].some(entry => entry.options?.id === CANONICAL_ENTRY_ID);
        return inherits && !taken && ctx.get(PI_AI_SERVICE) === undefined ? null : LAYOUT_UNSUPPORTED;
      } catch {
        return LAYOUT_UNSUPPORTED;
      }
    },
    native(source, scope) {
      try {
        const loader = ctx.get('loader');
        const row = source === undefined ? stockRow(loader).row : (findNativeRow(loader, scope).row === source ? source : undefined);
        const routes = row === undefined ? null : routeKeys(row.options?.config);
        if (routes === null) return null;
        return { disabled: row.options?.disabled === true, mounted: row.fiber?.state === FIBER_ACTIVE, routes };
      } catch {
        return null;
      }
    },
    served() {
      try {
        return ctx.llm.listProviders().map(provider => provider.id);
      } catch {
        return null;
      }
    },
  };
}

/**
 * The switch: `status()` answers `{ state, cause?, reason?, install?, busy? }` and `set(enabled, { confirmInstall })` answers `{ outcome, ... }`; neither throws.
 *
 * The bundle is the one of the two the manager's inventory lists; both listed (`conflict`), one it lists but cannot read (`damaged`) and an inventory it cannot read (`unreadable`) are `unavailable` with that `reason`, and nothing is installed over any of them. `state` is `not-installed` where neither is listed and the host holds an install target, with `install` the name and version it would install; with no target, or no manager (no `reason`), it is `unavailable`. It is `on` where the bundle is selected and the takeover is confirmed. `off` is the bundle not selected with the opt-in entry not mounted, so never a replacement that still serves; `pending` is every other reading: selected with no confirmed takeover (the entry failed, or the Loader's original row no longer matches what the entry registered), or not selected with the entry still mounted, a deselection that waits for a restart. `cause` is the entry's own failure where it names one.
 * The takeover is confirmed when the original row is off with no mounted fiber and the opt-in entry's own registration evidence (`PI_AI_SERVICE`, which stands only while its fiber does) reports no failure and a nonempty set of routes equal to the row's dictionary keys; `failure: null`, the directory and the fiber each stand without a registration. The row is the very Loader entry the evidence names as its source, still the one row of its package in the group the entry read it in (the `scope` it reports, not the Entry's live parent), with readable route keys; an entry that names none is checked against the stock row alone. Only the route keys and the source are read: the entry's configuration is a snapshot of its start, and a live edit of a route's value in the row, under the same key, is not seen.
 * `set(enabled)` takes one request at a time and answers `busy` to any other while one runs. A request to switch on that may select something new reads the manager's inventory and then, in the one synchronous step that goes on to select or install, checks the Loader (`layoutCause`): it is refused before anything is selected or installed, `{ outcome: 'unavailable', cause }`, where that says so: no one row of the original adapter's package (`source-missing`, `source-ambiguous`) or a layout it cannot show to be the stock one it changes (`layout-unsupported`), an entry already mounted included, which is no authority for a selection whether it serves or failed. A bundle that is listed and not selected is a new selection only where it is the official package of this host (`ownOfficial`: the fixed name, the install target's version and its spec as the manager's saved `source`); any other, the local bundle, another version, a linked or substituted artifact, or any bundle where the host has no install target, is `{ outcome: 'unavailable' }` with nothing selected, and nothing is installed over it. A bundle that is selected already is no new selection and is not checked: the request only reports it (`enabled` where the takeover is confirmed, otherwise `failed`, with the entry's `cause` where it names one) and writes nothing, so a saved selection that waits for a restart is not withdrawn by it. Where neither bundle is listed, only a request to switch on with the literal `confirmInstall: true` installs: without it the answer is `install-confirmation-required` and nothing is touched. The install runs `installBundle(target.spec, { enabled: false, saveExact: true })` and nothing else: no registry, no `approvedBuilds`. It ends `install-failed` where it fails, whatever the manager's error was, and `install-unconfirmed` where the inventory, read again, does not list exactly the official package of this host, installed and not selected; a package that was installed stays installed and is never removed here. Otherwise the Loader is checked again in the step that selects it (a refusal leaves the package installed and not selected by the switch, and the answer carries `installed: true`) and it goes on as the selection below, its answer carrying `installed: true`. Selecting the bundle is `enabled` once the manager reports it applied and the takeover is confirmed. Any other end is unverified, a manager that answers `restart-required` included, and what a selection of this call saved is withdrawn. Where the manager's `ChangeResult.changed` is exactly `true` this call saved the selection and it deselects the bundle again; where the result says `false`, says nothing or the call threw, there is no evidence that this request saved anything and it deselects nothing, a saved selection of anyone else's staying, and answers `{ outcome: 'failed', reason, cause? }`. The `reason` (`apply-failed`, `restart-required`, or `not-confirmed`, with the entry's failure `cause` where it names one) accompanies both, and a rollback adds what it verified of the saved selection and of the running composition: `rolled-back` where the entry is withdrawn and the original adapter is proven mounted serving its routes, `withdrawn` where the entry is withdrawn and the original's restoration is not proven, `rollback-failed` where the saved selection is still on or the entry is still mounted.
 * Deselecting the bundle is `disabled` once it is saved off and the entry is withdrawn, with `native` `restored` where the original is proven serving again and `unconfirmed` where it is not; the proof is for the row, and the group, the entry took its source from, captured before the entry is withdrawn, and an entry that reported none is checked against the stock row alone, `restart-required` where the change is saved and waits for a restart (the entry keeps serving until then, so the status is `pending`), and `failed` otherwise.
 *
 * @param {{ manager: () => ({ listBundles: () => Promise<object[]>, setBundleEnabled: (name: string, enabled: boolean) => Promise<{ application: string }>,
 *     installBundle: (spec: string, options: { enabled: boolean, saveExact: boolean }) => Promise<{ application: string, error?: { code: string } }> }|undefined),
 *   installTarget?: () => ({ spec: string, version: string }|null),
 *   replacement: () => ({ failure: ({ cause: string }|null), routes?: () => string[] }|undefined),
 *   native: (source?: object, scope?: object) => ({ disabled: boolean, mounted: boolean, routes: string[] }|null), layoutCause: () => (string|null), served: () => (string[]|null) }} deps
 */
export function createCarrierCacheSwitch({ manager, replacement, native, served, installTarget = () => null, layoutCause }) {
  let busy = false;

  // What the plugin manager's inventory holds of the two bundles the switch knows: `ready` the one that is listed and readable, `missing` neither (the only reading an install may follow), and otherwise why the switch cannot act: no manager, an inventory it could not read, a listed bundle it cannot read, or both bundles at once.
  async function inventory() {
    const held = manager();
    if (held === undefined) return { kind: 'no-manager' };
    let found;
    try {
      found = (await held.listBundles()).filter(each => BUNDLES.includes(each.name));
    } catch {
      return { kind: 'unreadable' };
    }
    if (found.length === 0) return { kind: 'missing', manager: held };
    if (found.length > 1) return { kind: 'conflict' };
    const [bundle] = found;
    return bundle.availability === 'missing' || bundle.error !== undefined ? { kind: 'damaged' } : { kind: 'ready', manager: held, bundle };
  }

  // The official package of this host as the manager reports it: the fixed name, the install target's exact version and the target's own spec as its `source`, which is what a package installed from that target is. Any other, a local, older, linked or substituted package, is not read by the switch, whatever its patch holds.
  function ownOfficial(bundle) {
    const target = installTarget();
    return target !== null && bundle.name === OFFICIAL_CARRIER_BUNDLE && bundle.version === target.version && bundle.source === target.spec;
  }

  function takeoverConfirmed() {
    const service = replacement();
    const row = native(service?.source, service?.scope);
    const routes = service?.failure === null ? service.routes?.() : undefined;
    return Array.isArray(routes) && routes.length > 0 && row !== null && row.disabled && !row.mounted && sameRoutes(routes, row.routes);
  }

  // The original adapter is mounted under its own row and the registry holds an adapter for each route its dictionary names; the identity is the Loader row's, never what the route list suggests. `source` and `scope` are the row the withdrawn entry took and the group it took it in, which only the entry's service names, so they are captured before the entry goes.
  function nativeRestored(source, scope) {
    const row = native(source, scope);
    const listed = served();
    return row !== null && !row.disabled && row.mounted && listed !== null && row.routes.every(route => listed.includes(route));
  }

  // The manager's own answer to one selection, `{ application, changed }`: `changed` is its measure of whether this very call wrote the profile, the one evidence a selection is this request's to withdraw. A throw is the failure it ends as, with no evidence of a write.
  async function select(held, name, enabled) {
    try {
      const { application, changed } = await held.setBundleEnabled(name, enabled);
      return { application, changed };
    } catch {
      return { application: 'failed' };
    }
  }

  // The saved selection, read again from the manager's own list.
  const savedOff = async (name) => {
    const found = await inventory();
    return found.kind === 'ready' && found.bundle.name === name && found.bundle.enabled === false;
  };

  // The rollback of a selection that did not end in a confirmed takeover: the selection undone, then the saved selection and the running composition read, whatever the manager answered.
  async function rollBack(held, name) {
    const { source, scope } = replacement() ?? {};
    await select(held, name, false);
    if (!await savedOff(name) || replacement() !== undefined) return { outcome: 'rollback-failed' };
    return { outcome: nativeRestored(source, scope) ? 'rolled-back' : 'withdrawn' };
  }

  // A bundle that is selected already is the owner's own selection or a manual one, and a request to switch it on is only a report of it: `enabled` where the takeover is confirmed, `failed` where it is not (the entry's own cause beside it where it names one), and nothing is selected, reloaded or withdrawn either way. A saved selection that waits for a restart or whose entry failed stays as it was, and the status says why it is pending.
  function observed() {
    if (takeoverConfirmed()) return { outcome: 'enabled' };
    const cause = replacement()?.failure?.cause;
    return { outcome: 'failed', ...(cause === undefined ? {} : { cause }) };
  }

  // Selecting a bundle ends `enabled` where the manager applied it and the takeover is confirmed. Any other end is withdrawn by deselecting the bundle only where the manager's own result says this call wrote the selection (`changed: true`); a result that says it did not or says nothing is no evidence that this request saved anything, so the saved selection, whoever made it, stays and the answer is `failed` with the reason and no claim of a rollback.
  async function enable(held, name) {
    const { application, changed } = await select(held, name, true);
    if (application === 'applied' && takeoverConfirmed()) return { outcome: 'enabled' };
    const cause = replacement()?.failure?.cause;
    const tail = { reason: REASONS[application] ?? 'apply-failed', ...(cause === undefined ? {} : { cause }) };
    return changed === true ? { ...await rollBack(held, name), ...tail } : { outcome: 'failed', ...tail };
  }

  // The one new selection the switch writes: the Loader is read in the same synchronous step that goes on to select, after whatever was awaited before it (the inventory read, the install), so a layout that stopped being supported meanwhile is refused with nothing selected.
  async function selectChecked(held, name) {
    const cause = layoutCause();
    return cause === null ? await enable(held, name) : { outcome: 'unavailable', cause };
  }

  // The first install of the official bundle, disabled, through the manager. The manager's answer is not the proof: the package is accepted only when the inventory, read again, lists the official package of this host (`ownOfficial`), readable, not selected. Only then does the one selection that follows go through `enable`, with its own confirmation of the takeover and its own rollback; a package that stays installed after a failure is never removed here.
  // No spec but the target's, no registry, no `approvedBuilds`: a package script is never approved here, and the manager then fails the install and saves no dependency, so it ends as `install-failed`.
  async function installAndEnable(held, target) {
    let result;
    try {
      result = await held.installBundle(target.spec, { enabled: false, saveExact: true });
    } catch {
      return { outcome: 'install-failed' };
    }
    if (result.application === 'failed' || result.application === 'cancelled' || result.error !== undefined) {
      return { outcome: 'install-failed' };
    }
    const found = await inventory();
    const { bundle } = found;
    if (found.kind !== 'ready' || bundle.enabled !== false || !ownOfficial(bundle)) return { outcome: 'install-unconfirmed' };
    return { ...await selectChecked(found.manager, OFFICIAL_CARRIER_BUNDLE), installed: true };
  }

  async function disable(held, name) {
    const { source, scope } = replacement() ?? {};
    const { application } = await select(held, name, false);
    if (application === 'restart-required') return { outcome: 'restart-required' };
    if (application === 'applied' && await savedOff(name) && replacement() === undefined) return { outcome: 'disabled', native: nativeRestored(source, scope) ? 'restored' : 'unconfirmed' };
    return { outcome: 'failed' };
  }

  return {
    async status() {
      const found = await inventory();
      const busyNow = busy ? { busy: true } : {};
      if (found.kind === 'missing') {
        const target = installTarget();
        return target === null ? { state: 'unavailable', ...busyNow } : { state: 'not-installed', install: { name: OFFICIAL_CARRIER_BUNDLE, version: target.version }, ...busyNow };
      }
      if (found.kind !== 'ready') return { state: 'unavailable', ...(found.kind === 'no-manager' ? {} : { reason: found.kind }), ...busyNow };
      if (found.bundle.enabled && takeoverConfirmed()) return { state: 'on', ...busyNow };
      if (!found.bundle.enabled && replacement() === undefined) return { state: 'off', ...busyNow };
      const cause = replacement()?.failure?.cause;
      return { state: 'pending', ...(cause === undefined ? {} : { cause }), ...busyNow };
    },
    async set(enabled, { confirmInstall = false } = {}) {
      if (busy) return { outcome: 'busy' };
      busy = true;
      try {
        const found = await inventory();
        if (found.kind === 'ready') {
          if (!enabled) return await disable(found.manager, found.bundle.name);
          // A bundle already selected is no new selection: the entry it mounted is what the layout check would find in its way.
          if (found.bundle.enabled) return observed();
          if (!ownOfficial(found.bundle)) return { outcome: 'unavailable' };
          return await selectChecked(found.manager, found.bundle.name);
        }
        const target = found.kind === 'missing' && enabled ? installTarget() : null;
        if (target === null) return { outcome: 'unavailable' };
        // The only request that may install: it names no package, and it is answered with the need for the owner's own confirmation, the literal `true`, before anything is touched.
        const cause = layoutCause();
        if (cause !== null) return { outcome: 'unavailable', cause };
        return confirmInstall === true ? await installAndEnable(found.manager, target) : { outcome: 'install-confirmation-required' };
      } finally {
        busy = false;
      }
    },
  };
}
