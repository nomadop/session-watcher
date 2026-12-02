// dsh/src/pi-ai-integration.js — the seam between the host entry and the opt-in pi-ai entry (`pi-ai-index.js`): the names of the services each provides for the other, the causes the pi-ai entry reports and the one discovery of the original adapter's row that both run.
// It imports no module of the package: the two entries are separate bundles, and a mounted pi-ai entry and the host meet only through services the other reads at each use with `ctx.get`, which leave with their provider's fiber.
import { isDeepStrictEqual } from 'node:util';

/**
 * The service the pi-ai entry provides once it has settled its source: `{ failure: null, cacheRetention, routes, source, scope }` while the entry serves the original adapter's routes, and `{ failure: { cause } }` when it serves none.
 * `routes()` answers the routes the llm registry accepted from the entry's adapter, as of its last registration that returned: the entry's own evidence of what it serves, standing only as long as the entry's fiber does, and `[]` for a dormant entry whose row holds no provider.
 * `cacheRetention(route)` answers the retention (`none`, `short` or `long`) the entry's startup configuration declares for `route`, null for none; a failed entry has no such member, since it holds no authority over a lifetime (with `source-enabled` the original adapter serves, and its profiles are in Settings).
 * `source` is the Loader entry the entry read its configuration from, the one row of the original adapter's package in the entry's own group, and `scope` the group that row was in when the entry read it, the identity of the parent as of then and not the entry's live `parent`; the host confirms and restores against that very entry in that very group. Only an entry that serves has them, and an entry of an earlier release has neither.
 * A context where no such service stands has no pi-ai entry mounted.
 */
export const PI_AI_SERVICE = 'sessionWatcherPiAi';

/**
 * Why the pi-ai entry serves no route, each a cause of its source, the original adapter's row, whose composed configuration the entry reads once at startup:
 * `source-missing` the entry's group holds no row to read, `source-ambiguous` it holds more than one, `source-enabled` the row does not say `disabled: true` itself, so the original adapter serves it, and `source-invalid` the row's configuration or its switch-off is no literal value the entry can inherit, or its context is not the entry's own.
 * `layout-unsupported` is the one cause the switch gives alone, never the entry: the profile is not the stock layout the switch changes on its own, so it selects nothing.
 */
export const SOURCE_FAILURES = ['source-missing', 'source-ambiguous', 'source-enabled', 'source-invalid', 'layout-unsupported'];

/** The package of the Harness's own pi-ai adapter, by which its rows are told: the Loader's `name` of a row, whatever the row's id. */
export const NATIVE_PACKAGE = '@deepseek-ai/dsh-llm-pi-ai';

// A `!!js` node is the object `{ __jsExpr }` until the Loader evaluates it for a running entry; a turned-off row is never evaluated and the Loader offers no evaluation of it, so the node stands for no value to inherit, in its configuration or in its switch-off. Nothing here evaluates one.
export const hasJsNode = value => value instanceof Object && ('__jsExpr' in value || Object.values(value).some(hasJsNode));

// The options that give a row the context its configuration is read in. A dictionary taken over by an entry whose options differ from the row's would resolve its references (a credential among them) elsewhere than under the original adapter. An `isolate` of `true` is a realm private to the entry that says it, so the same value on two entries is no shared realm, while a named realm is. Both the pi-ai entry (against its own options) and the switch (against those of an entry that is inserted with none) ask it of a row.
const CONTEXT_OPTIONS = ['inject', 'intercept', 'isolate'];
export const sharesContext = (row, own) => CONTEXT_OPTIONS.every(key => isDeepStrictEqual(row.options[key] ?? undefined, own.options[key] ?? undefined))
  && !Object.values(row.options.isolate ?? {}).includes(true);

/**
 * The one discovery of the original adapter's row, read-only and made by both the pi-ai entry (its source) and the carrier cache switch (the takeover it checks): the rows, groups excluded, of `NATIVE_PACKAGE` among the entries of `loader`, nested trees included, restricted to the Loader entry group `scope` or, with none, over the whole Loader.
 * Answers `{ row }` for exactly one such row, on or off, and `{ cause: 'source-missing' }` for none and `{ cause: 'source-ambiguous' }` for more: a row is never chosen among several, and none is taken from outside `scope`.
 * It reads `loader.entries()` and each entry's `options` and `parent`, and waits for nothing, so an entry that is itself one of the Loader's tasks may run it.
 */
export function findNativeRow(loader, scope) {
  const rows = [...loader.entries()].filter(entry => entry.options?.name === NATIVE_PACKAGE && !entry.options.group && (scope === undefined || entry.parent === scope));
  if (rows.length === 0) return { cause: 'source-missing' };
  return rows.length === 1 ? { row: rows[0] } : { cause: 'source-ambiguous' };
}

/**
 * The service the host entry provides for the pi-ai entry's wrapped `onPayload` hook to report to: `{ record(result) }`.
 * Each call of the hook reports the closed result it reached (`lib/llm-adapter/carrier-results.js` states the shapes), and the service files it under the summary request whose stream is being iterated, none when the call belongs to no such request.
 * A context where no such service stands has no host mounted, and the hook then reports nothing.
 */
export const CARRIER_EVIDENCE_SERVICE = 'sessionWatcherCarrierEvidence';

/**
 * The service the host entry provides for the pi-ai entry to ask what a carrier opens with: `{ carrierPrefix() }`, the text the first text block of every inner-seal carrier the host writes starts with, asked at each call of the payload hook, so a reworded carrier needs no new release of the entry.
 * A context where no such service stands has no host mounted, or one from before it; the entry then tells no carrier and gives no request a point and reports nothing.
 */
export const CARRIER_PREFIX_SERVICE = 'sessionWatcherCarrierPrefix';

/**
 * The service the host entry provides for the pi-ai entry to ask: `{ responsesBreakpoint() }`, whether the owner's saved switch for the OpenAI Responses breakpoint is on, asked once for each OpenAI Responses request; the entry takes anything but `true`, a service with no such member and one that throws included, as off.
 * A context where no such service stands has no host mounted, and the entry then finds the switch off.
 */
export const CARRIER_SETTINGS_SERVICE = 'sessionWatcherCarrierSettings';
