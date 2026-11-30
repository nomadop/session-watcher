// test/helpers/dsh-grammar-host.js — the host's `/session-watcher` channel over the real symbol grammars and a fake plugin manager, for the cases that stand for the real manager (`test/dsh.grammar-switch.test.js`, `test/e2e/grammar-settings.spec.js`): the real Plugin Manager and Loader run in `test/dsh.grammar-release.test.js`.
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { applyHost } from '../../dsh/src/host.js';
import { GRAMMAR_GROUPS } from '../../dsh/src/grammar-groups.js';
import { createSymbolGrammars } from '../../dsh/src/symbol-grammars.js';
import { createFakeContext } from './dsh-fake-context.js';
import { groupProvider } from './grammar-assets.js';

const SKILLS_DIR = fileURLToPath(new URL('../../skills/', import.meta.url));
export const JAVASCRIPT = GRAMMAR_GROUPS.find(group => group.id === 'javascript');

// The plugin manager the way the profile's HMR behaves: a bundle of a group of the table that is selected has its provider mounted on the context, one that is not has none, and the manager's answer is `applied`, or `restart-required` where `hmr` is false and the selection is saved only; `provider(group)` is the provider a selected bundle mounts, by default over this repository's own grammar files; `mounts` false is a manager that answers `applied` and changes nothing that runs; `plugins()` is the Loader's entries `listPlugins` reads.
export function fakeManager(ctx, { listed = [], hmr = true, mounts = true, provider = groupProvider, install = () => ({ application: 'applied' }), plugins = () => [] } = {}) {
  const touched = [];
  const find = name => listed.find(each => each.name === name);
  const mount = (bundle) => {
    const group = GRAMMAR_GROUPS.find(each => each.bundle === bundle.name);
    if (group === undefined || !hmr || !mounts) return;
    if (bundle.enabled) ctx.provide(group.service, provider(group)); else ctx.unprovide(group.service);
  };
  return {
    touched, listed,
    async listBundles() { touched.push('list'); return listed.map(each => ({ ...each })); },
    async listPlugins() { return plugins(); },
    async installBundle(spec, options) {
      touched.push(['install', spec, options]);
      const answer = await install(spec, options);
      const reply = answer.result ?? answer;
      if (answer.install !== false && reply.application !== 'failed' && reply.application !== 'cancelled') {
        const [name, version] = [spec.slice(0, spec.lastIndexOf('@')), spec.slice(spec.lastIndexOf('@') + 1)];
        listed.push({ name, version, availability: 'profile', enabled: options.enabled, installed: true, rows: [], overrides: [], ...answer.bundle });
        if (options.enabled) mount(find(name));
      }
      return reply;
    },
    async setBundleEnabled(name, enabled) {
      touched.push(['select', name, enabled]);
      find(name).enabled = enabled;
      mount(find(name));
      return { application: hmr ? 'applied' : 'restart-required' };
    },
  };
}

// The host over a fake context with a connection and the real symbol grammars, the plugin manager `build(ctx)` answers when one is given.
export function mountHost({ dir, build } = {}) {
  const handled = [];
  const connection = { rpc: { handle(channel, handler) { handled.push({ channel, handler }); return async () => {}; } }, fetch: { register() { return async () => {}; } } };
  const holder = { manager: undefined };
  const ctx = createFakeContext({ connection, webServer: {}, readSession: async () => ({ session: {}, inheritedEventCount: 0, events: [] }), pluginManager: undefined });
  const grammars = createSymbolGrammars({ groups: GRAMMAR_GROUPS });
  if (build !== undefined) { holder.manager = build(ctx); ctx.provide('pluginManager', holder.manager); }
  applyHost(ctx, { defineTool: definition => definition, storePath: join(dir, 'store.sqlite'), turnNotesRoot: join(dir, 'turn-notes'), skillsDir: SKILLS_DIR, grammars });
  return { ctx, grammars, manager: holder.manager, handler: handled[0].handler };
}
