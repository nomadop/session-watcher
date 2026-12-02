// dsh/src/pi-ai-index.js — the opt-in pi-ai adapter entry of the DSH package (`@nomadop/session-watcher-dsh/pi-ai`): the Harness's `llm-pi-ai` plugin, vendored under `dsh/vendor/dsh-llm-pi-ai`, mounted with the carrier cache point (`carrier-cache.js`) added to each route's pi-ai provider.
// The one module besides `index.js` that imports a DSH package, through the vendored bootstrap; the host entry never loads it, and a profile that mounts it disables the original adapter's row (`dsh/README.md`).
// The entry takes no configuration: its routes are the original row's, read once at startup from the Loader's composed entry of the one row of the original adapter's package in the entry's own group (`findNativeRow`), which must say `disabled: true` itself, so the profile holds the dictionary once and an edit of it takes effect at the next start.
import { resolveProfiles } from '../vendor/dsh-llm-pi-ai/src/config.ts';
import { bootstrap, Config, name } from '../vendor/dsh-llm-pi-ai/src/index.ts';
import { createCarrierCache } from './carrier-cache.js';
import { CARRIER_EVIDENCE_SERVICE, CARRIER_PREFIX_SERVICE, CARRIER_SETTINGS_SERVICE, NATIVE_PACKAGE, PI_AI_SERVICE, findNativeRow, hasJsNode, sharesContext } from './pi-ai-integration.js';

export { name };
export const inject = ['llm', 'loader'];

// What each cause is told as, with nothing of the configuration in it.
const FAILURE_LOGS = {
  'source-missing': `llm-pi-ai carrier cache: the entry's group holds no readable row of ${NATIVE_PACKAGE}, so no route is served`,
  'source-ambiguous': `llm-pi-ai carrier cache: the entry's group holds more than one row of ${NATIVE_PACKAGE}, so none is chosen and no route is served`,
  'source-enabled': `llm-pi-ai carrier cache: the row of ${NATIVE_PACKAGE} in the entry's group is not switched off, so the original adapter serves and this entry serves no route`,
  'source-invalid': `llm-pi-ai carrier cache: the configuration of the row of ${NATIVE_PACKAGE} in the entry's group is not a profile dictionary this entry can inherit, so no route is served`,
};

// The validated configuration of the original row, with the Loader entry it was read from, or the cause it cannot be used. The row is read from the Loader without waiting for it: this entry is itself one of the Loader's tasks, and the composed entries exist before any of them applies.
function readSource(ctx) {
  let own;
  let found;
  try {
    own = ctx.loader.resolve(ctx.loader.locate());
    found = findNativeRow(ctx.loader, own.parent);
  } catch {
    return { cause: 'source-missing' };
  }
  if (found.cause !== undefined) return { cause: found.cause };
  const { row } = found;
  // Only the literal `true` the row itself holds is a switch-off the entry can tell; an expression is none.
  if (hasJsNode(row.options.disabled)) return { cause: 'source-invalid' };
  if (row.options.disabled !== true) return { cause: 'source-enabled' };
  try {
    if (!sharesContext(row, own) || hasJsNode(row.options.config)) return { cause: 'source-invalid' };
    const config = Config(structuredClone(row.options.config ?? {}));
    // The adapter's own resolution of the dictionary, so a scalar error is a cause and no throw out of the bootstrap.
    resolveProfiles(structuredClone(config.providers.get()), 'deferred');
    return { config, source: row, scope: row.parent };
  } catch {
    return { cause: 'source-invalid' };
  }
}

export function apply(ctx) {
  const source = readSource(ctx);
  if (source.cause !== undefined) {
    ctx.logger.error(FAILURE_LOGS[source.cause]);
    ctx.provide(PI_AI_SERVICE, { failure: { cause: source.cause } });
    return;
  }
  // The host's services are read at each call: each stands only while the host entry does, and a call with none reports nowhere, finds the Responses switch off and, with no prefix to tell a carrier by, gives no point and says nothing.
  const cache = createCarrierCache({
    carrierPrefix: () => ctx.get(CARRIER_PREFIX_SERVICE)?.carrierPrefix(),
    report: message => ctx.logger.warn(message),
    observe: result => ctx.get(CARRIER_EVIDENCE_SERVICE)?.record(result),
    responsesBreakpoint: () => ctx.get(CARRIER_SETTINGS_SERVICE)?.responsesBreakpoint?.(),
  });
  const registration = bootstrap(ctx, source.config, cache.decorateProfiles);
  ctx.provide(PI_AI_SERVICE, {
    failure: null,
    cacheRetention: route => source.config.providers.get()[route]?.cacheRetention ?? null,
    routes: () => registration.registeredRoutes(),
    source: source.source,
    scope: source.scope,
  });
}
