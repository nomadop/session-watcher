// The closed-epoch report reads recall evidence without storing a projection or changing the session surface.
import { eventFactOf } from '../../lib/harness/dsh/event-facts.js';
import { stateSameOf } from '../../lib/harness/dsh/carrier-table.js';
import { createRecallEntries, stepKey } from '../../lib/harness/dsh/recall-entries.js';
import { callUsageOf, foldInputOf, isMainCall } from '../../lib/harness/dsh/transcript-observation.js';
import { prunedOf } from '../../lib/inner-seal/carrier-data.js';
import { isCallRecord } from '../../lib/inner-seal/call-record.js';
import { fingerprintOf, normalizeLine } from '../../lib/line-align.js';
import { modelPolicyFor } from '../../lib/model-policy.js';
import { createRecallFeed } from '../../lib/inner-seal/recall-feed.js';
import { callRecallOf, judgeOf } from '../../lib/recall-judge.js';
import { charsToTokens } from '../../lib/token-estimate.js';

// The report counts distinct steps in each committed range, then main calls of the tail. A sample outside those counts must not move a correction to another step.
// `landing` is the step a step key counts as, `sealAt` the step each carrier stands after, and `covered` whether every counted step after the first carrier was placed by a range or the tail that the counts prove.
function reportPositions(seals, samples, tailCalls) {
  const positions = new Map();
  const landing = new Map();
  const sealAt = new Map();
  let offset = 0;
  let proved = true;
  for (const [carrier, { attempt, range }] of seals) {
    const steps = new Map();
    for (const seq of range) {
      const sample = samples.get(seq);
      if (sample?.counted) steps.set(stepKey(sample.event.data), seq);
    }
    const n = attempt.quote?.n ?? 0;
    if (steps.size === n) {
      for (const [key, seq] of steps) {
        positions.set(seq, offset += 1);
        landing.set(key, offset);
      }
    } else {
      offset += n;
      if (sealAt.size > 0) proved = false;
    }
    sealAt.set(carrier, offset);
  }
  const lastCarrier = [...seals.keys()].at(-1);
  const tail = [...samples.values()].filter(({ counted, event }) => counted && event.seq > lastCarrier);
  if (tail.length === tailCalls) {
    for (const { event } of tail) {
      positions.set(event.seq, offset += 1);
      landing.set(stepKey(event.data), offset);
    }
  } else {
    proved = false;
  }
  const firstCarrier = seals.keys().next().value;
  const covered = proved && [...samples.values()].every(({ counted, event }) => !counted || event.seq <= firstCarrier || positions.has(event.seq));
  return { positions, landing, sealAt, covered };
}

// The step an original event stands on: the one that owns it, or the line of the seal whose carrier it is; none where the log gives it neither.
const placeOf = (seq, owners, { landing, sealAt }) => sealAt.get(seq) ?? landing.get(owners.get(seq)) ?? null;

// What a recall call read back of a seal's pruned record, as the judge recorded it at the call's own answer, which a later carrier changes: one `{ request, seal, ... }` for each pruned file fingerprint the answer's Attribution Record returned (`path`, `fingerprint`, `rows`) or the skill the load named (`name`, that of the call `callId` in `skills`, the names the skill loads of the request name by call id), `request` the seq of the main call and `seal` the carrier that last pruned it. A call that is a recall by a block record or by a state read read back none.
function readBackOf(judged, callId, skills) {
  const { call, sample } = judged ?? {};
  if (call === undefined || callRecallOf(call) !== 'recall') return [];
  if (call.kind === 'other') return (call.reads ?? []).map(({ seal, path, fingerprint, rows }) => ({ request: sample.seq, seal, path, fingerprint, rows }));
  return call.kind === 'skill' && call.seal !== undefined && call.seal !== null ? [{ request: sample.seq, seal: call.seal, name: skills.get(callId) }] : [];
}

// The ascending line numbers of each fingerprint among a pruned file's lines `[number, text]`.
function numbersByFingerprint(lines) {
  const numbers = new Map();
  for (const [number, text] of lines) {
    const fingerprint = fingerprintOf(normalizeLine(text));
    if (!numbers.has(fingerprint)) numbers.set(fingerprint, []);
    numbers.get(fingerprint).push(number);
  }
  for (const each of numbers.values()) each.sort((a, b) => a - b);
  return numbers;
}

// The rows of the pruned files and skills a recall read back: one for each seal's pruned file or skill that has a dot, a read back on a step the axis places. A seal that is no committed one of the segment, a pruned record that fails its shape or does not hold the file or skill, give none.
// The lines of a file row are, for each fingerprint its dots read, the lowest line numbers the seal's record gives it, as many as the largest count any one answer of a dot returned of it.
function prunedRowsOf(readBack, { seals, log, axis }) {
  const records = new Map();
  const recordOf = (carrier) => {
    if (!records.has(carrier)) records.set(carrier, prunedOf(log.get(carrier)?.data));
    return records.get(carrier);
  };
  const rows = new Map();
  for (const { request, seal, path, name, fingerprint, rows: count } of readBack) {
    const at = axis.positions.get(request);
    const record = at === undefined || !seals.has(seal) ? null : recordOf(seal);
    const kind = path === undefined ? 'skill' : 'file';
    const index = record === null ? -1 : kind === 'file' ? record.files.findIndex(file => file.path === path) : record.skills.findIndex(skill => skill.name === name);
    if (index < 0) continue;
    const key = `${seal}:${kind}:${index}`;
    if (!rows.has(key)) {
      rows.set(key, {
        kind, attempt: seals.get(seal).attempt.id, carrier: seal, index, ...(kind === 'file' ? { path } : { name }), at: axis.sealAt.get(seal), landings: new Map(), counts: new Map(),
      });
    }
    const row = rows.get(key);
    row.landings.set(at, { at, seq: request });
    if (kind === 'file') row.counts.set(fingerprint, Math.max(row.counts.get(fingerprint) ?? 0, count));
  }
  return [...rows.values()].sort((a, b) => a.carrier - b.carrier || (a.kind === b.kind ? a.index - b.index : a.kind === 'file' ? -1 : 1)).map(({ landings, counts, ...row }) => {
    const reads = [...landings.values()].sort((a, b) => a.at - b.at);
    if (row.kind === 'skill') return { ...row, reads };
    const numbers = numbersByFingerprint(recordOf(row.carrier).files[row.index].lines);
    const lines = [...counts].flatMap(([fingerprint, rowsRead]) => (numbers.get(fingerprint) ?? []).slice(0, rowsRead)).sort((a, b) => a - b);
    return { ...row, reads, lines };
  });
}

/**
 * What a segment's log shows of recall, as `{ recall?, activity? }`, both absent where the segment holds no committed seal. The cut is the caller's: `events` are the segment's up to it. `recordOf(toolUseId)` answers the Attribution Record of the call that id names, or null where there is none (`dsh/src/attribution-reader.js`): a call that reads an item of the state block is a recall only where its answer shows the value the block of the epoch shows, one that writes an item never is, neither asking a record, and a call of any other tool but an event read, a skill load or a call a Read Block took is a recall only by its record, so where it is not given none is.
 * `recall` is report evidence only: a pure request's usage and recorded ratio, the returned copies in other requests with the part of them each carries for the first time (`fresh`, whose write premium the step owes at the `ratio` of its own seal's quote), and the copies already reflected in each seal's stock delta. A copy first carried by a pure request owes no premium, that request's whole price being its; one the next seal's range takes out before any request carries it owes none either. An unplaceable step, or a first carrying the report cannot count, leaves the report partial.
 * `activity` is `{ covered, judged, pure, targets, pruned? }`: the settlement steps after the first seal that are judged (a request that is a recall or is none, never one still unknown or one the judge publishes no verdict of) and the pure recall ones among them, the share's terms; `covered` whether the counts prove every counted step after the first seal placed. `targets` are the originals the pure requests after the first seal read, ascending by seq (a read the guard blocked, a call of another tool and a skill load read none), `{ seq, type, at, reads }`: `at` the step the original stands on where the log says so, else null, and `reads` the steps that read it, once each, `{ at, seq }` with the request's own seq. A pure request placed on no step still names its targets, with no read.
 * `pruned` is present where there is a row. A row is a file or skill that a seal pruned and a recall call read back, `{ kind: 'file'|'skill', attempt, carrier, index, path | name, at, reads, lines? }`: `attempt` the seal's attempt id, `carrier` the seq of its carrier and `index` the place of the file or skill in the carrier's pruned record (`files` or `skills`), `at` the step the seal stands on, whether or not the counts prove the axis, and `reads` the steps whose calls read it back, once each, `{ at, seq }` with the request's own seq. A call that is a recall draws a read on the row of each file or skill it reads back, whatever its request is judged; a read the guard blocked, an answer that proves nothing (it is no original success, or its call, one of another tool, has no Attribution Record) and a step the axis does not place draw none, and a row has at least one read. The seal a read is attributed to is the one that last pruned the line or skill before the answer, which the judge records at the answer (`reads` and `seal` of the call), never at the end of the log: a line a later carrier wrote has none. `lines`, for a file row alone, are the numbers of the pruned lines its reads read back, ascending: for each text the reads returned, the lowest numbers the seal's record gives that text, as many as the largest count one answer returned of it, so that two reads of one of several same-text lines give one line and a window that holds fewer of them than the record does gives the lowest. Rows are ascending by carrier, files before skills, each by index.
 */
export function settlementRecallOf({ events, log, attempts, postByAttempt, tailCalls, sessionId, isNoise, recordOf }) {
  const seals = new Map(attempts.map(attempt => {
    const call = log.get(attempt.call?.seq)?.data;
    return [attempt.carrier.seq, { attempt, range: isCallRecord(call) ? call.range : [] }];
  }));
  if (seals.size === 0) return {};
  const starts = new Set(attempts.map(({ id }) => id));
  const samples = new Map();
  const before = new Map();
  const active = new Map();
  const owners = new Map();
  const readBack = [];
  let ctp;
  let lastMeasured;
  let seal;
  let sample;
  let open = null;
  const entries = createRecallEntries({ sessionId });
  const feed = createRecallFeed({ recordOf, same: stateSameOf });
  // The names of the skills the latest request's skill loads name, by call id: the judge reads a load's seal off its table, and the row names the skill.
  let skillNames = new Map();
  for (const event of events) {
    const { seq, type, data } = event;
    if (starts.has(seq)) before.set(seq, lastMeasured);
    if (seals.has(seq)) {
      seal = seals.get(seq);
      for (const replaced of seal.range) active.delete(replaced);
      lastMeasured = undefined;
    }
    // The step an event is the loop's own is the one its data names; a message admitted after `step/start` and before `step/end` is the step's.
    if (type === 'step/start') open = stepKey(data);
    else if (type === 'step/end') open = null;
    else if (type === 'user/message' && eventFactOf(event).marker === null && open !== null) owners.set(seq, open);
    else if (type === 'assistant/message' || type === 'tool/call' || type === 'tool/result') {
      if (Number.isSafeInteger(data?.turn) && Number.isSafeInteger(data?.step)) owners.set(seq, stepKey(data));
    }
    // The feed's judge publishes the requests issued after the first seal the chain shows and follows their dispatches and answers.
    const { entry } = entries.push(event, foldInputOf(event));
    const { touched: judged } = feed.push(entry);
    if (entry.request !== undefined) skillNames = new Map(entry.request.calls.flatMap(({ id, skill }) => (skill === undefined ? [] : [[id, skill]])));
    // The pruned lines and skills a recall answer reads back are those the judge recorded at the answer: a carrier after it changes the table.
    if (entry.result !== undefined) readBack.push(...readBackOf(judged, entry.result.callId, skillNames));
    if (isMainCall(event)) {
      const usage = callUsageOf(data?.usage);
      if (usage !== null) ctp ??= modelPolicyFor(data?.message?.source?.model).ctp;
      let resident = 0;
      let fresh = 0;
      for (const copy of active.values()) {
        resident += copy.tokens;
        // The first request after the copy returns carries it first, whatever its kind: the verdicts are not known until the log is read, so a pure request's `fresh` is dropped at the end.
        if (!copy.met) fresh += copy.tokens;
        copy.met = true;
      }
      sample = { event, counted: eventFactOf(event).step !== null, usage, resident, fresh, seal: seal?.attempt, request: judged.sample };
      if (!isNoise(event)) lastMeasured = usage === null ? undefined : sample;
      samples.set(seq, sample);
    }
    if (seal === undefined || sample === undefined) continue;
    if (type === 'tool/result') {
      const op = event.surfaceOp;
      // The pruner's replacement of a result still in place carries that result's step, which is not the latest request's, so it takes no call from the judge.
      const original = op?.op === 'replace' && op.startSeq === op.endSeq ? active.get(op.startSeq) : undefined;
      const replaced = original !== undefined && active.delete(op.startSeq);
      // A failed call returns no copy of what it read back, a refusal of a held read included; a call that is a recall of any kind returns one, a file or skill reread too.
      const returned = op === 'append' && data.message?.isError !== true && callRecallOf(judged?.call) === 'recall';
      if (!replaced && !returned) continue;
      const content = data.message?.content;
      const text = Array.isArray(content) ? content.filter(block => block?.type === 'text' && typeof block.text === 'string').map(block => block.text).join('') : '';
      const tokens = charsToTokens(text, ctp ?? modelPolicyFor().ctp);
      // The pruner's shorter text is the same copy, its premium paid or owed as the original's was.
      if (tokens > 0) active.set(seq, { tokens, met: original?.met ?? false });
    }
  }
  // A request is judged once, where the log up to the cut is whole: the dispatches and answers of its calls come after it. Pricing, the copies a seal withdraws, the share and the targets read this verdict alone.
  for (const sample of samples.values()) sample.verdict = judgeOf(sample.request);
  const cuts = attempts.flatMap(({ id }) => {
    const pre = before.get(id);
    // The before reading includes generated output; pure recall output is absent from the baseline.
    const output = pre?.verdict === 'pure' ? pre.usage.output : 0;
    const tokens = (pre?.resident ?? 0) + output - (samples.get(postByAttempt.get(id))?.resident ?? 0);
    return tokens === 0 ? [] : [{ id, tokens }];
  });
  const steps = [];
  let partial = false;
  const axis = reportPositions(seals, samples, tailCalls);
  const { positions } = axis;
  const reads = new Map();
  let judged = 0;
  let pure = 0;
  for (const sample of samples.values()) {
    const { event, counted, usage, resident, fresh, seal: parent, verdict } = sample;
    const { seq } = event;
    const at = positions.get(seq);
    if (counted && parent !== undefined) {
      if (verdict === 'pure') {
        for (const { id } of sample.request.tools) {
          const { target } = sample.request.calls.get(id);
          // A call that reads no event back has no target: a read the guard blocked, a file read, a skill load.
          if (target === undefined) continue;
          const landings = reads.get(target) ?? new Map();
          reads.set(target, landings);
          if (at !== undefined) landings.set(at, { at, seq });
        }
      }
      if (at !== undefined && (verdict === 'pure' || verdict === 'other')) {
        judged += 1;
        if (verdict === 'pure') pure += 1;
      }
    }
    const ratio = parent?.quote?.cRatio ?? null;
    if (!counted) {
      if (verdict !== 'pure' && fresh > 0) partial = true;
      continue;
    }
    if (verdict !== 'pure' && resident === 0) continue;
    if (at === undefined) { partial = true; continue; }
    if (verdict === 'pure') {
      const post = postByAttempt.get(parent?.id) === seq ? parent.id : undefined;
      steps.push({ at, seq, usage, ratio, ...(post === undefined ? {} : { post }) });
    } else {
      steps.push({ at, seq, resident, fresh, ratio });
    }
  }
  const targets = [...reads].sort(([a], [b]) => a - b).map(([seq, landings]) => ({
    seq, type: log.get(seq).type, at: placeOf(seq, owners, axis), reads: [...landings.values()].sort((a, b) => a.at - b.at),
  }));
  const recall = steps.length === 0 && cuts.length === 0 && !partial ? undefined : { steps, cuts, ...(partial ? { partial } : {}) };
  const pruned = prunedRowsOf(readBack, { seals, log, axis });
  return { recall, activity: { covered: axis.covered, judged, pure, targets, ...(pruned.length === 0 ? {} : { pruned }) } };
}
