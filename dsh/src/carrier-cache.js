// dsh/src/carrier-cache.js — the pi-ai injection of the carrier cache point, in the opt-in pi-ai adapter entry (`pi-ai-index.js`): a resolved profile's pi-ai provider whose `streamSimple` has its `onPayload` hook run the carrier point writer (`lib/llm-adapter/carrier-point.js`) over the payload pi-ai's own serializer built.
// It knows no Cordis and imports no DSH or pi-ai package: the carrier's opening text, the Responses switch and the diagnostic sink reach it by parameter, and the writer reads only the payload, the model pi-ai hands the hook and the options the request was made with.
// The caller's hook runs first. SW returns its replacement as-is, or, if it returned none, prepares a copy of the serializer payload only when adding a point. Without a prepared copy, SW leaves the prior chain's payload unchanged.
// After the caller's hook returns, `observe` receives the closed result (`lib/llm-adapter/carrier-results.js`), not the payload or the endpoint's outcome.
import { createCarrierPointWriter } from '../../lib/llm-adapter/carrier-point.js';

// The result of a request whose payload the caller's own hook replaced: it is the caller's, and the cache point looked at none of it.
const UNSUPPORTED = Object.freeze({ result: 'skipped', reason: 'unsupported' });

/**
 * @param {{ carrierPrefix: () => (string|undefined), report: (message: string) => void, observe: (result: object) => void, responsesBreakpoint: () => boolean }} parameters
 *   `carrierPrefix` answers the text every carrier's top-level text starts with. The writer needs it to consider a payload: an answer of `undefined` leaves the request without a point or a report; other answers that are not non-empty text, or a throw, leave it so with a report. `report` and `observe` are telemetry; neither can change the request by throwing.
 *   `responsesBreakpoint` is the owner's Responses switch. The writer reads it when it considers a Responses request and takes it as off unless it answers `true`; one that throws is off, with a diagnostic.
 */
export function createCarrierCache({ carrierPrefix, report: sink, observe, responsesBreakpoint }) {
  // A sink that fails is no reason to change a request.
  const report = (message) => {
    try {
      sink(message);
    } catch { /* telemetry */ }
  };
  const writeCarrierPoint = createCarrierPointWriter({ report, responsesBreakpoint });

  // An observer that cannot record the evidence gets a diagnostic and cannot affect the request.
  const observed = (outcome) => {
    try {
      observe(outcome);
    } catch {
      report('llm-pi-ai carrier cache: the cache evidence of a request could not be recorded');
    }
  };

  // The prefix as the owner answers it now; one it cannot answer is reported here and is none to the writer.
  const prefixNow = () => {
    try {
      return carrierPrefix();
    } catch {
      report('carrier cache: the prefix to tell a carrier by could not be read, so the request is sent without a cache point');
      return undefined;
    }
  };

  // The `onPayload` hook of one request: the hook the caller set, when it did, runs first, and a throw of it is the caller's. A replacement it returns is the caller's too: it is handed back as it is, never inspected, and neither the prefix, the writer nor the Responses switch is asked, so the result is `unsupported`. Only when it answers nothing is the serializer's payload given the point, which the hook answers as a copy for an `added` result and as nothing for any other.
  const hookOf = (earlier, options) => async (payload, model) => {
    const replaced = await earlier?.(payload, model);
    if (replaced !== undefined) {
      observed(UNSUPPORTED);
      return replaced;
    }
    const { evidence, body } = writeCarrierPoint({ prefix: prefixNow(), payload, model, options });
    observed(evidence);
    return body;
  };

  // The provider with its `streamSimple` replaced; every other member, its auth included, is the original's, and the original runs as the receiver of the call.
  const wrapProvider = provider => Object.create(provider, {
    streamSimple: {
      value: (model, context, options) => provider.streamSimple(model, context, { ...options, onPayload: hookOf(options?.onPayload, options) }),
      enumerable: true, writable: true, configurable: true,
    },
  });

  return {
    /** The resolved profiles with each route's pi-ai provider wrapped; a route that resolved none is left as it is. */
    decorateProfiles: profiles => new Map([...profiles].map(([route, profile]) => [
      route, profile.piProvider === undefined ? profile : { ...profile, piProvider: wrapProvider(profile.piProvider) },
    ])),
  };
}
