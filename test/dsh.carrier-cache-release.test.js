// The carrier cache bundle's release path over `SW_DSH_CHECKOUT`: working-tree bundles and staged versions go through a loopback registry, pnpm, and the Harness's plugin manager and Loader (`test/helpers/dsh-release-child.js`). The cases skip only without the checkout; a configured checkout must have the built host and pnpm available.
import test from 'node:test';

import { releaseSkip, runReleaseScenario } from './helpers/dsh-release-registry.js';

const CHECKOUT = process.env.SW_DSH_CHECKOUT;
const RELEASE = { skip: releaseSkip(CHECKOUT), timeout: 300_000 };

test('a profile that holds the packed host and no companion is offered the companion at the packed version and installs nothing before the owner confirms: the confirmation installs that registry identity, selects it and serves the route through the adapter the companion carries, the original row off with its provider configuration', RELEASE, (t) => {
  runReleaseScenario(t, 'fresh-settings', CHECKOUT);
});

test('a profile that holds the companion and no Session Watcher package resolves the replacement row from the companion in a process that has loaded neither, with the real host peers, and serves the route, a carrier given the marker once a host answers what a carrier opens with', RELEASE, (t) => {
  runReleaseScenario(t, 'cold-start', CHECKOUT);
});

test('a profile updates RC-compatible staged packages through the plugin manager, companion first: the route stays served even while Session Watcher is absent, and both updates apply without losing the selection or provider configuration', RELEASE, (t) => {
  runReleaseScenario(t, 'migration', CHECKOUT);
});
