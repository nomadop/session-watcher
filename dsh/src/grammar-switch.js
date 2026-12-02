// dsh/src/grammar-switch.js — the owner's switch of the optional grammar bundles (`grammar-groups.js`), which the Settings page shows and acts through.
// It acts through the plugin manager the profile mounts and reports what the running composition shows afterwards (`symbol-grammars.js`), never what the manager answered alone: a bundle is `ready` only once its group's grammar has loaded and validated.
// It installs one package per group, once: the one the table names at the version of its `package.json`, when the manager lists no bundle of that name and the owner has confirmed that exact package and version. No request names a package, a spec, a registry or a script to approve; an installed bundle of the name is used as it is, whatever its version, and nothing is ever updated, uninstalled or repaired here: a selection that is saved and not running, or a grammar that fails its validation, is reported and left for the Plugins page.
// What it answers carries codes and names of its own alone, never the manager's or the bundle's text, which may hold a registry log or a path.

// A code the manager gives for a failure, kept only where it is a plain kebab-case word.
const codeOf = value => (typeof value === 'string' && /^[a-z]+(?:-[a-z]+)*$/.test(value) ? value : undefined);

/**
 * `status()` answers `{ groups }`, one `{ id, state, ... }` per group, and for an installed bundle `selected`, what the manager has saved, beside `state`, what the running composition shows (`symbol-grammars.js`), the two independent: `not-installed` (`install` the package and version it would install), `unavailable` (no manager, or `reason` `unreadable` for an inventory that cannot be read and `damaged` for a bundle the manager lists but cannot read), and for an installed one `ready` (mounted and validated: the only state whose files are valued by their tree), `loading` (mounted, the grammar not yet validated), `failed` (mounted, `reason` and, where one file is at fault, its `asset`), `plugin-failed` (selected, and the Loader holds the bundle's declared entry, by id and module name together, enabled but not running: its fiber failed or its import did), `pending` (selected and nothing running, with no evidence of why: a profile without HMR leaves it so until a restart) and `disabled` (not selected, nothing running). A group not selected can still be `ready`, `loading` or `failed`, which is what a profile without HMR runs until its next start.
 * `set(id, enabled, { confirmInstall, version })` answers `{ outcome, ... }` and never throws: `busy` while another change runs, `unavailable`, `install-confirmation-required` (first install without the literal `confirmInstall: true` and the version the page showed; nothing was touched), `install-failed` (`reason` a code of the manager's), `install-unconfirmed` (the inventory, read again, does not list exactly the package at that version, installed and not selected; a package that was installed stays installed), then for a selection `enabled`, `disabled`, `restart-required` (saved, not running), `asset-failed` (selected and mounted, the grammar failed: `reason` and `asset`), `not-confirmed` (the manager applied it and the running composition does not show it) or `failed` (`reason` the manager's answer, or `error`); a first install that went on to a selection answers `installed: true` beside it.
 *
 * @param {{ groups: { id: string, bundle: string, version: string }[],
 *   manager: () => ({ listBundles: () => Promise<object[]>, listPlugins: () => Promise<{ entryId: string, moduleName: string, enabled: boolean, fiberPhase: string|null }[]>, setBundleEnabled: (name: string, enabled: boolean) => Promise<{ application: string }>,
 *     installBundle: (spec: string, options: { enabled: boolean, saveExact: boolean }) => Promise<{ application: string, error?: { code: string }, packageResult?: { kind?: string } }> }|undefined),
 *   grammars: { state: (id: string) => { phase: string, reason?: string, asset?: string }, settled: (id: string) => Promise<void> } }} deps
 */
export function createGrammarSwitch({ groups, manager, grammars }) {
  const byId = new Map(groups.map(group => [group.id, group]));
  let busy = false;

  // What the manager's inventory holds, or why it cannot be read.
  async function inventory() {
    const held = manager();
    if (held === undefined) return { kind: 'no-manager' };
    try {
      return { kind: 'listed', manager: held, listed: await held.listBundles() };
    } catch {
      return { kind: 'unreadable' };
    }
  }
  const bundleOf = (found, group) => (found.kind === 'listed' ? found.listed.find(each => each.name === group.bundle) : undefined);
  const damaged = bundle => bundle.availability === 'missing' || bundle.error !== undefined;

  // Whether the Loader holds a declared entry of a selected bundle enabled and not running: its fiber failed, or its import did and left none, the two facts `app-boot` reads as a failed activation. The entry belongs to the bundle only as the declared entry id and the module name the declaration names together: the Plugin Manager associates the live entry by the declared row id, and a profile can insert another module under that id. Anything else, no entry listed included, a row that names no module and an inventory that cannot be read are no evidence of one.
  async function entryFailed(held, bundle) {
    if (bundle.rows.length === 0) return false;
    try {
      return (await held.listPlugins()).some(entry => bundle.rows.some(row => row.entryId === entry.entryId && row.moduleName === entry.moduleName) && entry.enabled === true && (entry.fiberPhase === 'failed' || entry.fiberPhase === null));
    } catch {
      return false;
    }
  }

  async function describe(group, found, bundle) {
    const { id } = group;
    if (found.kind !== 'listed') return { id, state: 'unavailable', ...(found.kind === 'unreadable' ? { reason: 'unreadable' } : {}) };
    if (bundle === undefined) return { id, state: 'not-installed', install: { name: group.bundle, version: group.version } };
    if (damaged(bundle)) return { id, state: 'unavailable', reason: 'damaged' };
    const selected = bundle.enabled === true;
    const { phase, reason, asset } = grammars.state(id);
    if (phase === 'absent') {
      if (!selected) return { id, selected, state: 'disabled' };
      return { id, selected, state: await entryFailed(found.manager, bundle) ? 'plugin-failed' : 'pending' };
    }
    return { id, selected, state: phase, ...(phase === 'failed' ? { reason, ...(asset === undefined ? {} : { asset }) } : {}) };
  }

  // The manager's own answer to one selection, then what the running composition shows of it.
  async function select(held, group, enabled) {
    let application;
    try {
      ({ application } = await held.setBundleEnabled(group.bundle, enabled));
    } catch {
      application = 'error';
    }
    if (application === 'restart-required') return { outcome: 'restart-required' };
    if (application !== 'applied') return { outcome: 'failed', reason: codeOf(application) ?? 'error' };
    if (!enabled) return { outcome: grammars.state(group.id).phase === 'absent' ? 'disabled' : 'not-confirmed' };
    await grammars.settled(group.id);
    const { phase, reason, asset } = grammars.state(group.id);
    if (phase === 'ready') return { outcome: 'enabled' };
    if (phase === 'failed') return { outcome: 'asset-failed', reason, ...(asset === undefined ? {} : { asset }) };
    return { outcome: 'not-confirmed' };
  }

  // The first install, selected nowhere: the manager's answer is not the proof, the inventory read again is. Only an exactly named package at the target's version, readable and not selected, goes on to the one selection.
  async function installAndEnable(held, group) {
    let result;
    try {
      result = await held.installBundle(`${group.bundle}@${group.version}`, { enabled: false, saveExact: true });
    } catch {
      return { outcome: 'install-failed' };
    }
    if (result.application === 'failed' || result.application === 'cancelled' || result.error !== undefined) {
      const reason = codeOf(result.packageResult?.kind) ?? codeOf(result.error?.code);
      return { outcome: 'install-failed', ...(reason === undefined ? {} : { reason }) };
    }
    const found = await inventory();
    const bundle = bundleOf(found, group);
    if (bundle === undefined || damaged(bundle) || bundle.enabled !== false || bundle.version !== group.version) return { outcome: 'install-unconfirmed' };
    return { ...await select(found.manager, group, true), installed: true };
  }

  return {
    has: id => byId.has(id),
    async status() {
      const found = await inventory();
      return { groups: await Promise.all(groups.map(group => describe(group, found, bundleOf(found, group)))) };
    },
    async set(id, enabled, { confirmInstall = false, version } = {}) {
      if (busy) return { outcome: 'busy' };
      busy = true;
      try {
        const group = byId.get(id);
        const found = await inventory();
        if (found.kind !== 'listed') return { outcome: 'unavailable' };
        const bundle = bundleOf(found, group);
        if (bundle === undefined) {
          if (!enabled) return { outcome: 'unavailable' };
          if (confirmInstall !== true || version !== group.version) return { outcome: 'install-confirmation-required' };
          return await installAndEnable(found.manager, group);
        }
        return damaged(bundle) ? { outcome: 'unavailable' } : await select(found.manager, group, enabled);
      } finally {
        busy = false;
      }
    },
  };
}
