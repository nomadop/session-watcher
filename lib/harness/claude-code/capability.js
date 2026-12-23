// lib/harness/claude-code/capability.js — what the Claude Code adapter declares it can do (`lib/auto-handoff/capability.js`).
import { CONTINUE } from '../../auto-handoff/capability.js';

/** A session is switched to the loaded handoff and carried on only on an interactive host, the one `session.start` says is `isInteractive`: `session.load` is refused on the others. */
export const ccRuntimeOf = ({ isInteractive }) => ({ continue: isInteractive === true ? CONTINUE.AUTO : CONTINUE.NONE });
