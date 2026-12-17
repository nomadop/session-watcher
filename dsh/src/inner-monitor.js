// dsh/src/inner-monitor.js — the monitor of the auxiliary session calls' attempts, an inner seal's summary requests and a resource score calibration's: the records an attempt leaves around its call and the registry of the attempts still in flight.
// It knows no Cordis and imports no DSH package: the record appender and the publish reach it by parameter.
import { attemptRecordOf } from '../../lib/inner-seal/attempt-record.js';
import { callRecordOf } from '../../lib/inner-seal/call-record.js';
import { endRecordOf } from '../../lib/inner-seal/end-record.js';
import { requestDisplayOf } from './inner-summary.js';
import { INNER_ATTEMPT_RECORD_TYPE, INNER_CALL_RECORD_TYPE, INNER_END_RECORD_TYPE, messageOf } from './inner-seal.js';
import { cancelCauseText } from './session-call.js';
import { hostDiagnostic, writeDiagnostic } from './watcher-table.js';

// Why an end record says the attempt ended: a cancel cause of the loop where the failure exit saw the abort in force, else the text of the error the seal throws.
const reasonOf = (error, { cancelled, cancelReason }) => cancelled ? cancelCauseText(cancelReason, () => messageOf(error)) : messageOf(error);

/**
 * The monitor of the auxiliary calls' attempts.
 * `begin(session, start)` makes the attempt of one request over `session`, each request a seal asks again having its own: `start` is what only the caller states of it, `{ range, quote, pruneRule }` of a seal's summary request over the seqs in `range`, triggered on `quote`, the `innerQuote` snapshot the seal took before the summary (none for a pause's summary, which prices nothing), and `pruneRule`, the name of the rule the seal prunes by while the prune arm experiment is on (none otherwise, a pause's summary included), or `{ score: { calls, rule, clock? } }` of a calibration started after that many main calls of the open Context Epoch by the rule named `rule`, the clock rule's with the clock as it stood at the trigger, or `{ gate: { calls } }` of a handoff check when its starting count is available, or nothing; it, the construction and `live` only allocate and read memory.
 * The attempt is the observer of the call (`streamSessionCall`) and its caller's handle on its end. `dispatch` appends the attempt record, which keeps `quote` and `pruneRule` as they were handed, takes the record's seq as `startSeq` and enters the generating entry; `chunk()` publishes the session's id as the entry's stream grows, and only while the entry is live, so a chunk a provider delivers after the attempt ended publishes nothing; `responded({ endedAt })` makes it validating with the call's end time. The business of the caller closes it: `recordCall(call)` appends the call record the attempt names, the one method that throws, for the caller's own close rests on it; `committed()` takes the entry of a seal that committed; `end({ outcome, reason, change, slots, verbatimSeqs })`, which a pause's summary ends with as `summarized` carrying its slots, and `failed(error, { cancelled, cancelReason })`, which words the end of a failure or a cancel, append the end record and take it; `end` answers the seq of the record it appended, none where it appended none, its attempt having no record to end or the log having refused it. Every change publishes the session's id, a terminal one after the entry is gone.
 * No other method throws: a projection, append or publish that fails is one `inner_monitor_*` line on stderr, never retried, and leaves no entry live. An attempt with no `startSeq`, because it never dispatched or its record could not be appended, has no record to end and writes, takes and publishes nothing at its end.
 * `live(sessionId)` answers a copy of each entry of that session in flight, `{ attempt, phase, endedAt, request, tools, stream }`, `tools` being the request's own array, kept in memory only, and `stream()` the accumulator's snapshot as it stands.
 *
 * @param {{ appendPluginRecord: (session: object, type: string, data: object) => number, publish: (sessionId: string) => void }} options
 */
export function createInnerMonitor({ appendPluginRecord, publish }) {
  // The attempts that dispatched and did not end: the session each belongs to and its entry.
  const active = new Set();

  return {
    begin(session, { range, quote, pruneRule, score, gate } = {}) {
      const sessionId = session.id;
      let owner = null;
      const guard = (code, body) => {
        try {
          body();
        } catch (error) {
          writeDiagnostic(sessionId, hostDiagnostic(code, error));
        }
      };
      const changed = () => guard('inner_monitor_publish_failed', () => publish(sessionId));
      const attempt = {
        startSeq: null,
        dispatch({ options, input, stream }) {
          guard('inner_monitor_start_failed', () => {
            const request = requestDisplayOf(options, input);
            const recorded = range === undefined ? undefined : { first: range[0], last: range.at(-1), count: range.length };
            attempt.startSeq = appendPluginRecord(session, INNER_ATTEMPT_RECORD_TYPE, attemptRecordOf({ range: recorded, request, quote, pruneRule, score, gate }));
            owner = { sessionId, entry: { attempt: attempt.startSeq, phase: 'generating', endedAt: null, request, tools: options.tools, stream } };
            active.add(owner);
          });
          if (owner !== null) changed();
        },
        chunk() {
          // A provider may still deliver after the attempt ended: its owner left the registry then, and nothing a page reads has changed.
          if (active.has(owner)) changed();
        },
        responded({ endedAt }) {
          if (owner === null) return;
          owner.entry.phase = 'validating';
          owner.entry.endedAt = endedAt;
          changed();
        },
        recordCall: call => appendPluginRecord(session, INNER_CALL_RECORD_TYPE, callRecordOf({ ...call, attempt: attempt.startSeq })),
        committed() {
          if (owner === null) return;
          active.delete(owner);
          changed();
        },
        end(fields) {
          if (!active.delete(owner)) return undefined;
          let seq;
          guard('inner_monitor_end_failed', () => {
            seq = appendPluginRecord(session, INNER_END_RECORD_TYPE, endRecordOf({ attempt: attempt.startSeq, ...fields }));
          });
          changed();
          return seq;
        },
        failed(error, circumstances) {
          attempt.end({ outcome: circumstances.cancelled ? 'cancelled' : 'failed', reason: reasonOf(error, circumstances) });
        },
      };
      return attempt;
    },
    live: sessionId => [...active].filter(each => each.sessionId === sessionId).map(({ entry }) => ({ ...entry })),
  };
}
