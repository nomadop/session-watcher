// lib/inner-seal/recall-feed.js — the recall feed: drives the recall judge from neutral entries, relates each judgement to the main call it belongs to, and prices a recall request. The one place a harness's entries become the recall facts of a request and its bill.
// The judge (`lib/recall-judge.js`) knows no seal chain, no bill and no main call beyond the entries it is fed; the seal chain (`seal-chain.js`) knows no judge. The feed joins them: it asks the chain whether an entry completes a seal, gives the judge the entry marked `sealed` where it does, and keeps the latest main call, its sample, the usage the entry gave it and the seal it was issued under.
// What the judge classifies as a recall (`pure`) is priced whole, at the price ratio the seal it follows recorded, where an ordinary call stands for a slot of the interval's rent. The price is the one the settlement report makes (`lib/request-price.js`) over the usage the entry carries for the request, net of the rebuild premium the first real call behind a seal shares with that seal. The feed notes that first call itself: the first main call after a seal, whatever its usage holds, is the post of that seal, and a later seal has a post of its own.
// The verdict is the judge's alone and independent of the bill, so a recall with no usage or on a seal that recorded no trusted ratio keeps its verdict; a main call states none before the first seal the chain shows whole.
// The feed also gives the judge the evidence a call of another tool is judged by: the answer of such a call the judge can still settle carries what the call's Attribution Record returned of files (`returnedOf` of `lib/tool-evidence.js`), read through `recordOf` by the key the answer names, the record the surface projection fixed when the answer arrived or the one the attribution store holds. The judge sees the evidence and nothing of the record, and none where `recordOf` has none.
// A recall fact is `{ net }`, the request's bill in read-price units, or `{ net: null }` where the bill is not known: the request is a recall whose usage is missing or whose ratio is no trusted number, or its verdict is `unknown`. A request that is none, or that no seal precedes, states no recall fact.
// A reader that reads a log whole and then asks about its requests (`retain`) keeps each main call's sample and the state of each call of the open epoch, by the step and the call id as two keys, so that it has no judge state of its own to keep.
import { createSealChain } from './seal-chain.js';
import { createRecallJudge, judgeOf } from '../recall-judge.js';
import { uncachedOf } from '../measurement/usage.js';
import { rebuildPremiumOf, requestCostOf } from '../request-price.js';
import { returnedOf } from '../tool-evidence.js';

const isTrusted = ratio => Number.isFinite(ratio) && ratio > 0;

/**
 * A feed over one session's entries, fed in log order. An entry is the judge's (`createRecallJudge`) and the chain's (`createSealChain`) entry together, less `sealed`, which the feed adds where the chain says the entry completes a seal; its `request` also holds `usage`, the canonical usage the host's reducer admitted for the main call, `{ input, output, cacheRead, cacheWrite }`, or null where it admitted none.
 * `push(entry)` answers `{ touched?, stated, sealed, seal }`: `touched` the judge's answer for the entry, `{ sample, call? }`, where the entry is a main call or the dispatch, block record or answer of one call of the latest request; `stated` the facts the entry states, `[{ seq, recall, verdict }]` with `recall` the recall fact the main call at `seq` now has, or null where it has none, and `verdict` its verdict, or null where no seal precedes it: a main call states its own where it has a verdict, an entry that touches the latest request states what that request is now, and any other entry states nothing; `sealed` and `seal` the chain's.
 * `verdictOf(seq)` answers, with `retain`, the verdict of the main call at `seq` over the entries read so far, null for a request no seal of the epoch precedes and for a seq that is no main call of the epoch, and always null without it. `callOf(step, callId)` answers, with `retain`, the state of the call the latest request of that step with that call id holds now, `{ kind, target, dispatched, skipped, resulted, blocked, settled? }`, and always undefined without it. An epoch start drops the kept samples.
 * `recordOf(toolUseId)` answers the Attribution Record of the call an answer names, or null where there is none, and is asked for the first `ok` answer of a call of another tool that a seal precedes and that nothing has settled yet; it is the reader's own: a cold reader gives the one that reads the attribution store, the recall projection the one that answers the completions the frame holds so far.
 * @param {{ retain?: boolean, recordOf?: (toolUseId: string) => (object|null) }} [options]
 * @returns {{ push: (entry: object) => { touched?: { sample: object, call?: object }, stated: { seq: number, recall: ({ net: (number|null) }|null), verdict: ('pure'|'other'|'unknown'|null) }[], sealed: boolean, seal: ({ carrier: number, ratio: (number|null) }|null) },
 *   verdictOf: (seq: number) => ('pure'|'other'|'unknown'|null), callOf: (step: string, callId: string) => (object|undefined) }}
 */
export function createRecallFeed({ retain = false, recordOf = () => null } = {}) {
  const chain = createSealChain();
  const judge = createRecallJudge();
  // The seals whose first main call has been seen: a seal is an object of its own, so a request finds its post by the seal it was issued under.
  const posted = new WeakSet();
  // The latest main call, with what its fact rests on besides the judge's reading.
  let latest = null;
  // With `retain`: main call seq → its sample, and step → call id → the call the judge keeps current.
  const samples = new Map();
  const steps = new Map();

  // The entry as the judge reads it: the first `ok` answer of a call of another tool that is not settled carries what its record returned of files.
  function withEvidence(entry) {
    const { result } = entry;
    if (result?.ok !== true || latest === null || result.step !== latest.sample.step) return entry;
    const call = latest.sample.calls.get(result.callId);
    return call?.kind === 'other' && call.settled === undefined ? { ...entry, result: { ...result, evidence: returnedOf(recordOf(result.toolUseId)) } } : entry;
  }

  function recallOf({ usage, seal, post }, verdict) {
    if (verdict === 'unknown') return { net: null };
    if (verdict !== 'pure') return null;
    if (usage === null || !isTrusted(seal.ratio)) return { net: null };
    const cost = requestCostOf(usage, seal.ratio);
    const net = post ? cost - rebuildPremiumOf(uncachedOf(usage), seal.ratio) : cost;
    return Number.isFinite(net) && net >= 0 ? { net } : { net: null };
  }

  // What the call is as a recall behind its seal, and what it cost: none of either where the judge publishes none, before the first seal.
  function factOf(call) {
    const verdict = judgeOf(call.sample);
    return verdict === null ? { recall: null, verdict: null } : { recall: recallOf(call, verdict), verdict };
  }

  function keep(seq, step, sample) {
    samples.set(seq, sample);
    if (!steps.has(step)) steps.set(step, new Map());
    for (const [id, call] of sample.calls) steps.get(step).set(id, call);
  }

  function push(entry) {
    const { sealed, seal } = chain.push(entry);
    if (entry.epochStart === true) {
      latest = null;
      samples.clear();
      steps.clear();
    }
    const touched = judge.push(withEvidence(sealed ? { ...entry, sealed: true } : entry));
    const result = { ...(touched === undefined ? {} : { touched }), stated: [], sealed, seal };
    if (touched === undefined) return result;
    if (entry.request !== undefined) {
      const post = seal !== null && !posted.has(seal);
      if (seal !== null) posted.add(seal);
      latest = { seq: entry.seq, sample: touched.sample, usage: entry.request.usage ?? null, seal, post };
      if (retain) keep(entry.seq, entry.request.step, touched.sample);
      const fact = factOf(latest);
      if (fact.verdict !== null) result.stated = [{ seq: entry.seq, ...fact }];
      return result;
    }
    result.stated = [{ seq: latest.seq, ...factOf(latest) }];
    return result;
  }

  return {
    push,
    verdictOf: seq => (samples.has(seq) ? judgeOf(samples.get(seq)) : null),
    callOf: (step, callId) => steps.get(step)?.get(callId),
  };
}
