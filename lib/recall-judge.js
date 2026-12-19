// lib/recall-judge.js — the recall judgement of a main call, shared by every reader of a session log: what its request is as a recall, and which call an event of its dispatch, its block record or its answer belongs to.
// The judge reads neutral entries, one per log event in log order, and knows no host: the adapter of a host translates its events into entries (`lib/harness/dsh/recall-entries.js`), the seal chain (`lib/inner-seal/seal-chain.js`) decides which seal the log shows whole, and the recall feed (`lib/inner-seal/recall-feed.js`) passes that on as the entry's `sealed`. That is the one first-seal gate every reader shares.
// A call recalls when it reads back what the context already holds: what the seals left out of it, or what the state block it carries shows. An event read recalls after the loop dispatched it and did not skip it; a blocked read recalls, though it names no event: it is one more read of what the context already holds. A skill load recalls when it succeeded and the skill's name is pruned. A state read recalls when its answer is the state block's own: a call the dispatch entry names a read of one item of the state block (`dispatch.state`) recalls when its original answer carries the value (`result.state`) the block of its request shows for that item, which the `same` the caller hands in decides; it returns no lines, and only a recall settled through the files an answer returned has `reads`. The call of any other tool recalls when its answer returned lines of files, each with a state for its file in the table and one of them pruned, and sent none: the lines are what the feed read of the call's Attribution Record (`result.evidence`), which the judge sees as `{ wrote, reads }` and nothing of the record.
// The judge holds one carrier state table (`lib/carrier-state-table.js`, which defines the states and what writes them) per Context Epoch and notes each carrier entry into it, with the entry's `seq` as the seal, whether or not the carrier still stands on the surface. The judge also holds the state block of the epoch, the `state` of the latest carrier entry that shows one: the items it can compare are those the carrier shows in full and those it marks unchanged where an earlier carrier of the epoch showed them in full, and the judge compares the value stored, never the carrier's rendering. A request is judged against the block as it stood when it opened. An epoch start clears the table and the block; a seal does not. The judge reads the table when an answer settles a call and keeps what the readers of the call need of it in the call's state: the pruned lines the answer returned (`reads`) and the seal of the skill a load returned (`seal`), as the table stood then.
// An entry holds keys the judge does not read (`toolUseId` and `text` of a `result`, `read` of a `dispatch`'s `state`): they belong to other readers of the same entries.
// A skill load is none at once when its request is issued and its name is not pruned now: its answer is not waited for and changes nothing. A call of another tool or a pruned skill load waits unknown for its answer, which settles it once, the first original answer deciding, against the table as it stands then (a state read, against the block its request opened with); an event read is judged by its dispatch (`callRecallOf`). A request is judged by its calls' states, and the judgement of a request can change until its calls are answered. The judge answers no price and reads no usage.
import { emptyTable, noteCarrier, readOf, skillSealOf, skillStateOf } from './carrier-state-table.js';

// A call reads an event back only after the loop dispatched it and did not skip it.
const isInitiated = ({ target, dispatched, skipped }) => target !== undefined && dispatched && !skipped;

/**
 * What one call is as a recall, read in this order: a block record makes it a `recall`; a settlement, the answer a skill load or the call of another tool was settled by, or the `other` it was at once, is what it is; an unsettled skill load or call of another tool is `unknown`; any other call is an event read: `recall` where the loop initiated it, `other` where it is none (a target outside this epoch or session, a call the loop skipped or answered without starting) and `unknown` where an unanswered one has not been dispatched.
 * @param {{ kind?: 'event'|'skill'|'other', target?: number, dispatched?: boolean, skipped?: boolean, resulted?: boolean, blocked?: boolean, settled?: 'recall'|'other' }} [call] a call as `push` answers it
 * @returns {'recall'|'other'|'unknown'}
 */
export function callRecallOf(call = {}) {
  if (call.blocked === true) return 'recall';
  if (call.settled !== undefined) return call.settled;
  if (call.kind === 'skill' || call.kind === 'other') return 'unknown';
  return isInitiated(call) ? 'recall' : call.target === undefined || call.dispatched || call.resulted ? 'other' : 'unknown';
}

/**
 * What one request is as a recall, the one reading of its calls: `pure` where each call is a recall, `other` where one is none however the others stand or where it has no call, `unknown` where no call is known to be none yet an unanswered one has not been dispatched or settled, and null where no seal stood when the request was issued: a request before the first seal of its epoch is not judged.
 * @param {{ sealed: boolean, tools: { id: string }[], calls: Map<string, object> }} sample a request as `push` answers it
 * @returns {'pure'|'other'|'unknown'|null}
 */
export function judgeOf({ sealed, tools, calls }) {
  if (!sealed) return null;
  const states = tools.map(({ id }) => callRecallOf(calls.get(id)));
  if (states.includes('other') || states.length === 0) return 'other';
  return states.includes('unknown') ? 'unknown' : 'pure';
}

/**
 * The judge of one Context Epoch's calls, fed one entry per event in log order. `same(key, shown, answered)` is handed in by the caller that knows the state items (the judge knows no host): whether the value the block stores for the item `key` and the value an answer returned are one, the item's own `normalize` and `same` applied; a `same` that throws, or none, leaves a state read no proof. An entry is `{ seq, epochStart?, sealed?, carrier?, request?, dispatch?, block?, result? }`:
 * - `epochStart: true` the event opens the next Context Epoch: the judge clears all it holds of the epoch before it reads the entry, which is then the first event of the new epoch.
 * - `sealed: true` the event commits a seal the log shows whole: a request issued after it is judged, one issued before is not. Only an epoch start clears it.
 * - `carrier: { written: [{ path, lines }], skills, pruned: { files: [{ path, lines }], skills } }` the event is a committed carrier: `path` the resource key, `lines` the text of the lines (the table takes their fingerprints, a written line the carrier leaves out of its text included), `skills` the names of the skills it writes, `pruned` what its seal left out, two lists that are empty where nothing was, `state?: { asOfSeq, items }` the state block it shows, `items` mapping an item key to `{ value, unchanged? }` (`unchanged: true` where the carrier shows the item as unchanged since an earlier carrier showed it, `value` the stored value either way); a carrier with no `state` leaves the block standing, one whose `state` is malformed replaces it with the items that are well formed.
 * - `request: { step, calls: [{ id, event?, skill? }] }` a main call, `step` the key of its step. A call is a read of an event of its own session where it has `event`, the seq of the event it reads back; a load of the skill `skill`; the call of any other tool where it has none.
 * - `dispatch: { step, callId, state? }` the loop dispatched the call, `state: { key, operation }` naming the state item the call stands for and whether it `read` or wrote it, given for a call the host's table identifies as one; `block: { step, callId }` the read guard blocked it, `result: { step, callId, toolUseId, skipped?, ok?, evidence?, state? }` the call was answered, `skipped: true` where the loop answered it without ever dispatching it, `ok: true` where the answer is an original one the host did not mark as an error (the only answer that proves anything), `evidence: { wrote, reads: [{ path, fingerprints }] }` or null what the answer returned of files, `path` the resource key and `fingerprints` those of the lines returned (`null` for a line with none), `wrote` whether the call sent lines of a file too; given only to the answer of a call of another tool, which settles by it; `state: { key, value }` the value the answer reads of the item `key`, or `{ key, proof: false }` where it proves none, a write always, given to the answer of a call the dispatch named a state item.
 *
 * `push(entry)` answers nothing for an entry that touches no request, else `{ sample, call? }`: `sample` the request `{ seq, step, sealed, tools, calls }` the entry is the main call of or the dispatch, block record or answer of one call of (the latest request, where the entry names its step), `call` the state of the call a dispatch, block record or answer names, `{ kind, target, dispatched, skipped, resulted, blocked, settled?, reads?, seal? }`, which the judge keeps current: a reader that keeps the sample reads `judgeOf` at its own cut. A call's `kind` is `event`, `skill` or `other`; its `target` is the event a call of kind `event` reads back, where that event was pushed in this epoch before the request, and none for any other kind; `settled` is `other` where a call of a request issued with no seal before it, or a skill load of a name not pruned, was none at once, and else, for a skill load or the call of another tool, `recall` or `other` as its first answer settled it, an answer after that settling changing nothing: a call the dispatch named a state read is a `recall` where the dispatch says `read`, the answer is original, not skipped and names the same item with a value, the frozen block shows a value for that item and `same` finds the two one, and `other` for any other answer, with no `reads` and no `seal` either way and never judged by the lines of its answer; a call of another tool is `other` where the answer is skipped, not `ok`, has no evidence, sent lines of a file or returned none, and a `recall` where the lines it returned, those of all its `reads` together, each have a state and one is pruned. `reads` is given only with a `recall` settled through the files an answer returned, never with a state read: the pruned lines the answer returned, `[{ seal, path, fingerprint, rows }]` for each pruned fingerprint of each resource in the order its first line was returned, `seal` the seal that last pruned it and `rows` the lines the answer returned of it, as the table stood at the answer; `seal` is given with a settled `recall` of a skill load: the seal that pruned its name then. A request issued with no seal before it is opened but not followed: the entries after it touch nothing and `judgeOf` answers null.
 * `reset()` starts the next epoch as an entry that starts it does: no event before it is a target, the table and the block hold no state, no request is open and no seal stands.
 * `table()` answers the carrier state table of the epoch as it stands after the entries pushed so far (`lib/carrier-state-table.js` reads it); the table is plain data that no later entry changes.
 * @param {{ same?: (key: string, shown: unknown, answered: unknown) => boolean }} [options]
 * @returns {{ push: (entry: object) => ({ sample: object, call?: object }|undefined), reset: () => void, table: () => object }}
 */
export function createRecallJudge({ same } = {}) {
  const seen = new Set();
  // The carrier state table of the epoch, replaced by each carrier entry (`noteCarrier` copies on write).
  let table = emptyTable();
  // The name of the skill each skill load of the latest request names, by call id.
  let skills = new Map();
  // The state block of the epoch: the value of each item its latest block shows in a form the judge can compare, by item key. A carrier with a state replaces it, so what the latest block lacks is not borrowed from an earlier one.
  let stateBlock = new Map();
  // The items a carrier of the epoch showed in full: an item a block marks unchanged is comparable only where its key is here, the first block of an epoch may point at the tail of an epoch before.
  let shown = new Set();
  // The block the latest request saw when it opened, and the state item the dispatch named for each of its calls, by call id.
  let frozen = stateBlock;
  let named = new Map();
  let first;
  let latest;
  let sealed = false;

  // A call recalls an event of this epoch written before its request.
  const targetOf = (event, requestSeq) => (event !== undefined && event >= first && event < requestSeq && seen.has(event) ? event : undefined);

  // A carrier's `state` becomes the block, whatever shape it has: an item that is no object, has no value or marks itself unchanged by anything but `true` is no proof, and one marked unchanged without a full show of the epoch before it stands for nothing.
  function noteState(state) {
    const items = state?.items !== null && typeof state?.items === 'object' && !Array.isArray(state.items) ? Object.entries(state.items) : [];
    const next = new Map();
    const full = [];
    for (const [key, item] of items) {
      if (item === null || typeof item !== 'object' || item.value === undefined) continue;
      if (item.unchanged === undefined) {
        next.set(key, item.value);
        full.push(key);
      } else if (item.unchanged === true && shown.has(key)) {
        next.set(key, item.value);
      }
    }
    for (const key of full) shown.add(key);
    stateBlock = next;
  }

  function open({ seq, request }) {
    const tools = request.calls.map(({ id }) => ({ id }));
    skills = new Map();
    frozen = stateBlock;
    named = new Map();
    const calls = new Map(request.calls.map(({ id, event, skill }) => {
      const kind = event !== undefined ? 'event' : skill !== undefined ? 'skill' : 'other';
      const call = { kind, target: targetOf(event, seq), dispatched: false, skipped: false, resulted: false, blocked: false };
      if (kind === 'skill') skills.set(id, skill);
      if (!sealed || (kind === 'skill' && skillStateOf(table, skill) !== 'pruned')) call.settled = 'other';
      return [id, call];
    }));
    return { seq, step: request.step, sealed, tools, calls };
  }

  // What the answer of a call of another tool returned of files, read against the table as it stands: the lines of every resource together, a recall where each has a state and one is pruned. The call is none where the answer proves nothing of the kind: it is skipped or not `ok`, sent lines of a file, or returned none.
  function settleReads(call, { skipped, ok, evidence }) {
    call.settled = 'other';
    if (skipped === true || ok !== true || !evidence || evidence.wrote === true) return;
    let returned = 0;
    let pruned = 0;
    let none = 0;
    const reads = [];
    for (const { path, fingerprints } of evidence.reads) {
      const { share, hits } = readOf(table, path, fingerprints);
      returned += share.returned;
      pruned += share.pruned;
      none += share.none;
      reads.push(...hits.map(({ seal, fingerprint, rows }) => ({ seal, path, fingerprint, rows })));
    }
    if (returned === 0 || none > 0 || pruned === 0) return;
    call.settled = 'recall';
    call.reads = reads;
  }

  // The answer of a call the dispatch named a read of a state item: a recall where it is an original answer that carries the value the block of its request shows for that item. Whatever else it is, it is none, and never judged by the files its answer returned.
  function settleState(call, naming, { skipped, ok, state }) {
    const key = naming?.key;
    call.settled = 'other';
    if (naming?.operation !== 'read' || skipped === true || ok !== true) return;
    if (state === null || typeof state !== 'object' || state.key !== key || state.value === undefined || !frozen.has(key)) return;
    try {
      if (same(key, frozen.get(key), state.value) === true) call.settled = 'recall';
    } catch {
      // A value the item refuses, or no `same` handed in, is no proof.
    }
  }

  // The answer settles a skill load or the call of another tool that was not settled at its request, once.
  function settle(call, id, answer) {
    if (call.settled !== undefined) return;
    if (call.kind === 'other') {
      if (named.has(id)) settleState(call, named.get(id), answer);
      else settleReads(call, answer);
    } else if (call.kind === 'skill') {
      const name = skills.get(id);
      const recalls = answer.ok === true && skillStateOf(table, name) === 'pruned';
      call.settled = recalls ? 'recall' : 'other';
      if (recalls) call.seal = skillSealOf(table, name);
    }
  }

  function reset() {
    seen.clear();
    table = emptyTable();
    skills = new Map();
    stateBlock = new Map();
    shown = new Set();
    frozen = stateBlock;
    named = new Map();
    first = undefined;
    latest = undefined;
    sealed = false;
  }

  function push(entry) {
    const { seq, request, dispatch, block, result } = entry;
    if (entry.epochStart === true) reset();
    if (entry.carrier !== undefined) {
      table = noteCarrier(table, { ...entry.carrier, seq });
      if (entry.carrier.state !== undefined) noteState(entry.carrier.state);
    }
    if (entry.sealed === true) sealed = true;
    first ??= seq;
    let touched;
    if (request !== undefined) {
      latest = open(entry);
      touched = { sample: latest };
    } else if (latest?.sealed === true) {
      if (dispatch !== undefined && dispatch.step === latest.step) {
        const call = latest.calls.get(dispatch.callId);
        if (call !== undefined) {
          call.dispatched = true;
          if (call.kind === 'other' && dispatch.state !== undefined) named.set(dispatch.callId, dispatch.state);
        }
        touched = { sample: latest, call };
      } else if (block !== undefined && block.step === latest.step) {
        const call = latest.calls.get(block.callId);
        if (call !== undefined) call.blocked = true;
        touched = { sample: latest, call };
      } else if (result !== undefined) {
        const call = result.step === latest.step ? latest.calls.get(result.callId) : undefined;
        if (call !== undefined) {
          call.resulted = true;
          if (result.skipped === true) call.skipped = true;
          settle(call, result.callId, result);
        }
        touched = { sample: latest, call };
      }
    }
    seen.add(seq);
    return touched;
  }

  return { push, reset, table: () => table };
}
