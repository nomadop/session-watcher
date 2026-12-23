// lib/auto-handoff/capability.js — what a harness declares it can do, and whether the automatic handoff is on under it.
// Each adapter declares `runtime`, what the running host can do: `continue` is `auto` where a session can be switched to the loaded handoff and carried on without the user, `none` where it cannot.
// The automatic handoff is on where the user's switch is on and `runtime.continue` is `auto`. The gate, the entry, the refusal of tools and the continuation all read this one value, so a host that cannot continue never has the model prepare a handoff it would refuse tools for and nothing would load. The calibration reads the effective switch of `calibrationEnabled` alone: it measures and scores, it continues nothing.

/** The values of `runtime.continue`. */
export const CONTINUE = Object.freeze({ AUTO: 'auto', NONE: 'none' });

/** @typedef {{ continue: 'auto'|'none' }} Runtime what the running host can do */

/**
 * Whether the automatic handoff is on.
 * @param {{ autoHandoff?: boolean }|undefined} settings the user's current settings, none where the host reads none
 * @param {Runtime} runtime
 */
export const autoHandoffEnabled = (settings, runtime) => settings?.autoHandoff === true && runtime.continue === CONTINUE.AUTO;
