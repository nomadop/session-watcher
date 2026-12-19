// lib/inner-seal/recall-feed.js — the recall feed: drives the recall judge from neutral entries and relates each judgement to the main call it belongs to. The one place a harness's entries become the recall verdict of a request.
// The judge (`lib/recall-judge.js`) knows no seal chain and no main call beyond the entries it is fed; the seal chain (`seal-chain.js`) knows no judge. The feed joins them: it asks the chain whether an entry completes a seal, gives the judge the entry marked `sealed` where it does, and keeps the latest main call and its sample.
// The verdict is the judge's alone; a main call states none before the first seal the chain shows whole.
// The feed also gives the judge the evidence a call of another tool that no dispatch named a read or write of a state item is judged by: the answer of such a call the judge can still settle carries what the call's Attribution Record returned of files (`returnedOf` of `lib/tool-evidence.js`), read through `recordOf` by the key the answer names, the record the surface projection fixed when the answer arrived or the one the attribution store holds. The judge sees the evidence and nothing of the record, and none where `recordOf` has none.
// A call the dispatch entry names a read or write of a state item (`dispatch.state: { key, operation, read? }`) is judged by no record: the feed keeps the naming of the latest request's calls and, for the call's first `ok` answer, gives the judge the value the naming's `read` answers on the text of that answer (`result.state: { key, value }`), or `{ key, proof: false }` where the call writes the item, the reading answers none or throws, or the answer has no text. The reading is the host's, the comparison with the block the judge's.
// A reader that reads a log whole and then asks about its requests (`retain`) keeps each main call's sample and the state of each call of the open epoch, by the step and the call id as two keys, so that it has no judge state of its own to keep.
import { createSealChain } from './seal-chain.js';
import { createRecallJudge, judgeOf } from '../recall-judge.js';
import { returnedOf } from '../tool-evidence.js';

/**
 * A feed over one session's entries, fed in log order. An entry is the judge's (`createRecallJudge`) and the chain's (`createSealChain`) entry together, less `sealed`, which the feed adds where the chain says the entry completes a seal.
 * `push(entry)` answers `{ touched?, stated, sealed }`: `touched` the judge's answer for the entry, `{ sample, call? }`, where the entry is a main call or the dispatch, block record or answer of one call of the latest request; `stated` the facts the entry states, `[{ seq, verdict }]` with `verdict` the verdict of the main call at `seq` now, null where no seal precedes it: a main call states its own where it has a verdict, an entry that touches the latest request states what that request is now, and any other entry states nothing; `sealed` the chain's.
 * `verdictOf(seq)` answers, with `retain`, the verdict of the main call at `seq` over the entries read so far, null for a request no seal of the epoch precedes and for a seq that is no main call of the epoch, and always null without it. `callOf(step, callId)` answers, with `retain`, the state of the call the latest request of that step with that call id holds now, `{ kind, target, dispatched, skipped, resulted, blocked, settled? }`, and always undefined without it. An epoch start drops the kept samples.
 * `recordOf(toolUseId)` answers the Attribution Record of the call an answer names, or null where there is none, and is asked for the first `ok` answer of a call of another tool that a seal precedes, that no dispatch named a read or write of a state item and that nothing has settled yet; it is the reader's own: a cold reader gives the one that reads the attribution store, the recall projection the one that answers the completions the frame holds so far.
 * `table()` answers the judge's carrier state table of the open epoch as it stands after the entries pushed so far.
 * `same(key, shown, answered)` is the judge's (`createRecallJudge`): whether the value the state block shows of an item and the value an answer read are one.
 * @param {{ retain?: boolean, recordOf?: (toolUseId: string) => (object|null), same?: (key: string, shown: unknown, answered: unknown) => boolean }} [options]
 * @returns {{ push: (entry: object) => { touched?: { sample: object, call?: object }, stated: { seq: number, verdict: ('pure'|'other'|'unknown'|null) }[], sealed: boolean },
 *   verdictOf: (seq: number) => ('pure'|'other'|'unknown'|null), callOf: (step: string, callId: string) => (object|undefined), table: () => object }}
 */
export function createRecallFeed({ retain = false, recordOf = () => null, same } = {}) {
  const chain = createSealChain();
  const judge = createRecallJudge({ same });
  // The latest main call and its sample, and the state item each call of it was named a read or write of by its dispatch, by call id.
  let latest = null;
  let named = new Map();
  // With `retain`: main call seq → its sample, and step → call id → the call the judge keeps current.
  const samples = new Map();
  const steps = new Map();

  // What the answer `text` shows of the state item a dispatch named: the value its reading answers, none where it answers none, throws or has no text to read, or where the call wrote the item.
  function stateOf({ key, operation, read }, text) {
    if (operation !== 'read' || typeof read !== 'function' || typeof text !== 'string') return { key, proof: false };
    try {
      const value = read(text);
      return value === undefined ? { key, proof: false } : { key, value };
    } catch {
      return { key, proof: false };
    }
  }

  // The entry as the judge reads it: the first `ok` answer of a call of another tool that is not settled carries what the call's reading shows of its state item where its dispatch named one, else what its record returned of files.
  function withEvidence(entry) {
    const { result } = entry;
    if (result?.ok !== true || latest === null || result.step !== latest.sample.step) return entry;
    const call = latest.sample.calls.get(result.callId);
    if (call?.kind !== 'other' || call.settled !== undefined) return entry;
    const naming = named.get(result.callId);
    return { ...entry, result: { ...result, ...(naming === undefined ? { evidence: returnedOf(recordOf(result.toolUseId)) } : { state: stateOf(naming, result.text) }) } };
  }

  function keep(seq, step, sample) {
    samples.set(seq, sample);
    if (!steps.has(step)) steps.set(step, new Map());
    for (const [id, call] of sample.calls) steps.get(step).set(id, call);
  }

  function push(entry) {
    const { sealed } = chain.push(entry);
    if (entry.epochStart === true) {
      latest = null;
      samples.clear();
      steps.clear();
    }
    if (entry.request !== undefined || entry.epochStart === true) named = new Map();
    const touched = judge.push(withEvidence(sealed ? { ...entry, sealed: true } : entry));
    const { dispatch } = entry;
    if (dispatch?.state !== undefined && latest !== null && dispatch.step === latest.sample.step) named.set(dispatch.callId, dispatch.state);
    const result = { ...(touched === undefined ? {} : { touched }), stated: [], sealed };
    if (touched === undefined) return result;
    if (entry.request !== undefined) {
      latest = { seq: entry.seq, sample: touched.sample };
      if (retain) keep(entry.seq, entry.request.step, touched.sample);
      const verdict = judgeOf(touched.sample);
      if (verdict !== null) result.stated = [{ seq: entry.seq, verdict }];
      return result;
    }
    result.stated = [{ seq: latest.seq, verdict: judgeOf(latest.sample) }];
    return result;
  }

  return {
    push,
    verdictOf: seq => (samples.has(seq) ? judgeOf(samples.get(seq)) : null),
    callOf: (step, callId) => steps.get(step)?.get(callId),
    table: () => judge.table(),
  };
}
