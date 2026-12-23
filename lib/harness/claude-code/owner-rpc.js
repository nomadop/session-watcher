// lib/harness/claude-code/owner-rpc.js — the pipe between the Mod and its owner (`owner.js`): one JSON message per line over the owner's
// stdin and stdout. Both ends share it, so it imports nothing.
//
//   { id, method, params }                Mod → owner, a request. `params.sessionId` is the session id the Mod reads; `bind` takes it as
//                                         the session to switch to.
//   { id, result } or { id, error }       owner → Mod, the answer to the request of that id; `error` is `{ code, message }`.
//   { push, … }                           owner → Mod, unasked: `hello` once the owner serves, `{ boot, pid, port, sessionId }`.

/** The exit codes of the owner that name a cause; an owner that ends at its pipe's end or at a signal exits 0. */
export const OWNER_EXIT = Object.freeze({ FATAL: 1, UNSUPPORTED_NODE: 3, LOCK_TIMEOUT: 4 });

export const encodeLine = message => `${JSON.stringify(message)}\n`;

/** A reader of one end of the pipe: it takes the text of each read, in order, and hands `onMessage` every message whose line has ended. */
export function createLineReader(onMessage) {
  let partial = [];
  return (text) => {
    let start = 0;
    for (let end = text.indexOf('\n'); end !== -1; end = text.indexOf('\n', start)) {
      partial.push(text.slice(start, end));
      const line = partial.join('');
      partial = [];
      start = end + 1;
      onMessage(JSON.parse(line));
    }
    if (start < text.length) partial.push(text.slice(start));
  };
}
