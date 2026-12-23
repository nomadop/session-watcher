// dsh/src/capability.js — what the DSH host declares it can do (`lib/auto-handoff/capability.js`).
import { CONTINUE } from '../../lib/auto-handoff/capability.js';

/**
 * What the host can do now: a session continues into a loaded handoff by reading its working directory, so a host with no working directory service cannot.
 * @param {object|undefined} workingDirectory the host's `workingDirectory` service, read at each use
 * @returns {import('../../lib/auto-handoff/capability.js').Runtime}
 */
export const dshRuntimeOf = workingDirectory => ({ continue: workingDirectory === undefined ? CONTINUE.NONE : CONTINUE.AUTO });
