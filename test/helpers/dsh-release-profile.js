// test/helpers/dsh-release-profile.js — what the release-path scenarios (`dsh-release-child.js`, `dsh-grammar-release-child.js`) read of a profile they booted (`mountComposition`) and the real pnpm adds to it before it boots.
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { waitFor } from './dsh-pi-ai-fixture.js';
import { registryPnpm } from './dsh-release-registry.js';

/** Cordis's `FiberState.ACTIVE`. */
export const FIBER_ACTIVE = 2;

export const rowOf = (ctx, id) => { try { return ctx.loader.resolve(`include:${id}`); } catch { return undefined; } };
export const activeRow = (ctx, id) => rowOf(ctx, id)?.fiber?.state === FIBER_ACTIVE;
export const manifestOfProfile = rig => JSON.parse(readFileSync(join(rig.profileDir, 'package.json'), 'utf8'));
export const packageDir = (rig, name) => join(rig.profileDir, 'node_modules', ...name.split('/'));
export const bundlesOf = rig => manifestOfProfile(rig).dsh.profile.bundles;

/** Waits for the Session Watcher host row of the profile to be mounted. */
export const hostActive = rig => waitFor(() => activeRow(rig.ctx, 'session-watcher'), 30_000);

/** A profile package added by the real pnpm from `registry` before the profile boots. */
export function addFromRegistry(registry, spec) {
  return ({ dir, home }) => new Promise((resolve, reject) => {
    const child = spawn('pnpm', ['add', '--save-exact', spec], { cwd: dir, env: { PATH: process.env.PATH, HOME: process.env.HOME, ...registryPnpm(home, registry.url).env } });
    let log = '';
    child.stdout.on('data', (data) => { log += data; });
    child.stderr.on('data', (data) => { log += data; });
    child.on('close', status => (status === 0 ? resolve() : reject(new Error(`pnpm add ${spec} exited ${status}\n${log}`))));
  });
}
