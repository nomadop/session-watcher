// lib/auto-handoff/reads.js — what the automatic handoff's policy reads off a handoff view in one pass: the epochs the log opened, what each message is as an input, the executions of calls and the answers they were given, and the wallet reminders and verdicts of this plugin's records.
// A view is `{ source, observations, nodes, isOwn, delivered }` (`CONTEXT.md` Automatic Handoff): `observations` is the whole log by `sourceOrdinal` ascending, `nodes` the surface's seqs in model-visible order, `isOwn(seq)` whether the event at `seq` is the session's own and not of a prefix it inherited, `delivered(token)` whether the Store holds the handoff of `token` as delivered, which only `ready.js` asks. Only the neutral observations of `lib/handoff-facts.js` and the two content observations a handoff pairs with (`epoch-boundary`, `tool-result`) are read, so no host is in sight.
// It holds no policy: `phase.js` and `ready.js` decide over what it gathers, and nothing is kept between reads, so a live read and a cold one answer alike.
import { INPUT_SOURCE, SW_RECORD, TOOL_ANSWER, TOOL_EXECUTION } from '../handoff-facts.js';
import { CALL_RECORD, WALLET_ALERT_RECORD } from './record.js';

/**
 * What a handoff view says, gathered in one pass over its observations:
 * `epochs` the seqs that open a Context Epoch, ascending, so their count is the epoch the log has open and the last one where it opened; `inputs` what each message is as an input, `seq → INPUT_SOURCES`; `executions` the host's rows of the calls it started, `seq → tool-execution`; `answers` the `tool-answer`s; `results` the content results, `seq → tool-result`; `alerts` the wallet reminders, `seq → { epoch, lamp }`; and `verdicts` the gate's, `{ seq, alertSeq, decision }`.
 *
 * @param {{ observations: object[] }} view
 * @returns {{ epochs: number[], inputs: Map<number, string>, executions: Map<number, object>, answers: object[], results: Map<number, object>, alerts: Map<number, { epoch: number, lamp: string }>, verdicts: { seq: number, alertSeq: number, decision: string }[] }}
 */
export function factsOf(view) {
  const facts = { epochs: [], inputs: new Map(), executions: new Map(), answers: [], results: new Map(), alerts: new Map(), verdicts: [] };
  for (const observation of view.observations) {
    const seq = observation.sourceOrdinal;
    switch (observation.type) {
      case 'epoch-boundary': facts.epochs.push(seq); break;
      case INPUT_SOURCE: facts.inputs.set(seq, observation.source); break;
      case TOOL_EXECUTION: facts.executions.set(seq, observation); break;
      case TOOL_ANSWER: facts.answers.push(observation); break;
      case 'tool-result': facts.results.set(seq, observation); break;
      case SW_RECORD: {
        const { name, data } = observation.record;
        if (name === WALLET_ALERT_RECORD) facts.alerts.set(seq, { epoch: data.epoch, lamp: data.lamp });
        if (name === CALL_RECORD) facts.verdicts.push({ seq, ...data.gateVerdict });
        break;
      }
      default: break;
    }
  }
  return facts;
}

/**
 * The seqs of the logged executions of the tool `toolName` that the `tool-answer` `answer` answers, in the order the answer cites them: the rows it cites that hold an execution of that tool under the identity the answer carries. It is the one pairing of a call with its answer, the pause's and the ready handoff's alike; a result that cites no row, or a row that is no such execution, answers none, whatever identity it shares with a call.
 *
 * @param {{ executions: Map<number, object> }} facts what `factsOf` gathered
 * @param {{ toolUseId: string, callSeqs: number[] }} answer
 * @param {string} toolName
 * @returns {number[]}
 */
export function executionsAnswered({ executions }, answer, toolName) {
  return answer.callSeqs.filter((callSeq) => {
    const execution = executions.get(callSeq);
    return execution?.name === toolName && execution.toolUseId === answer.toolUseId;
  });
}

/**
 * The `load_token` a `prepare_handoff` result states when it reads as a ready handoff, else null: the tool's reply is the JSON of an object whose `status` is `ready` and whose `load_token` is a non-empty text, and a result marked as an error or any other text states none. Only a text that opens an object is parsed.
 *
 * @param {{ content: string, isError?: boolean }} result a `tool-result` observation
 * @returns {string|null}
 */
export function readyTokenOf(result) {
  if (result.isError === true || !result.content.startsWith('{')) return null;
  try {
    const reply = JSON.parse(result.content);
    return reply.status === 'ready' && typeof reply.load_token === 'string' && reply.load_token !== '' ? reply.load_token : null;
  } catch {
    return null;
  }
}
