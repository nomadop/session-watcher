// lib/harness/dsh/carrier-table.js — the DSH wording table of the carrier and the source kinds whose sources carry evidence.
//
// The shared carrier modules (`lib/inner-seal/carrier.js`, `lib/inner-seal/state-block.js`, `lib/carried-evidence.js`) only
// join sentences; the DSH tool names and the sentences that depend on DSH behavior come from `CARRIER_TABLE`.
import { isAbsolute } from 'node:path';

import { INNER_SEAL_KIND } from '../../inner-seal/carrier.js';
import { GIT_STATE_ITEM, gitStateValueOf } from '../../inner-seal/git-state.js';
import { isWideGitRead } from '../../inner-seal/git-state-warning.js';
import { LOAD_MESSAGE_KIND } from './load-message.js';

/**
 * Whether a message `source` carries evidence in the canonical structure `foldCarried` (`lib/carried-evidence.js`) reads: an inner-seal carrier's, or the read message of a load, whose `paths` state the lines its blocks show.
 */
export const carriesEvidence = source => source?.kind === INNER_SEAL_KIND || (source?.kind === LOAD_MESSAGE_KIND && Array.isArray(source.paths));

const isTodoItem = item => item !== null && typeof item === 'object' && typeof item.content === 'string' && typeof item.status === 'string';

/**
 * The items of a todo list `value` as `{ content, status }` in their order: a null and an empty list are the same empty state. A value that is neither is refused with an error, so no text stands in for it.
 */
function todoItemsOf(value) {
  if (value === null) return [];
  if (!Array.isArray(value) || !value.every(isTodoItem)) throw new Error('the todo list is neither null nor a list of items with a content text and a status text');
  return value.map(({ content, status }) => ({ content, status }));
}

// A list of entries each holding the text fields `fields`, copied to those fields alone; anything else is refused with an error.
function textEntriesOf(value, fields, what) {
  if (!Array.isArray(value) || !value.every(entry => entry !== null && typeof entry === 'object' && fields.every(field => typeof entry[field] === 'string'))) {
    throw new Error(`the ${what} is not a list of entries with ${fields.join(' and ')} texts`);
  }
  return value.map(entry => Object.fromEntries(fields.map(field => [field, entry[field]])));
}

const sameEntries = (fields, a, b) => a.length === b.length && a.every((entry, at) => fields.every(field => entry[field] === b[at][field]));

const AGENT_FIELDS = ['id', 'label'];
const TODO_FIELDS = ['content', 'status'];
const entryName = ({ id, name = id }) => name;
const entryList = entries => entries.map(entry => `${entryName(entry)} — ${entry.label}`).join('; ');

function subagentEntriesOf(value) {
  return textEntriesOf(value, AGENT_FIELDS, 'subagent list').map((entry, at) => {
    const { name } = value[at];
    if (name === undefined) return entry;
    if (typeof name !== 'string' || name === '') throw new Error('the subagent name is not a non-empty text');
    return { ...entry, name };
  });
}

// The rows a listing tool renders, one line each, `none` its text for no row; undefined where a line is no row of `row`, which names the `id` and the `label` of the rows it takes: the rows the item's value holds are the whole listing, so a row of another shape (an ended job, an inactive subagent, a diagnostic, the second line of a label) leaves no proof.
function listedRows(text, none, row) {
  if (text === none) return [];
  const matches = text.split('\n').map(line => row.exec(line));
  return matches.every(match => match !== null) ? matches.map(({ groups: { id, label } }) => ({ id, label })) : undefined;
}

const SUBAGENT_ROW = /^(?<id>\S+) \[running\] — (?<label>.*)$/;
const JOB_ROW = /^(?<id>\S+) \[[^\]\s]+\] (?:running|stopping) — (?<label>.*)$/;

// A line of a shell's answer that says the command did not run to its end in the foreground or that the host cut or added to its output (`render.ts` of the bash tool): stderr, truncation, a sandbox notice, a timeout, a stop, a signal, a non-zero exit, a promotion to a background job.
const SHELL_MARKER = /^\[(?:stderr\]|output truncated; |sandbox: |timed out after \d+ms\]|stopped: |killed by signal: |exit code: \d+\]|still running after \d+ms; )/m;

// One state item: its line label is the sentence `label` makes of its tool's name.
const stateItem = ({ tool, label, ...rest }) => Object.freeze({ ...rest, tool, label: label(tool) });

function argumentsOf(call) {
  try {
    return JSON.parse(call.arguments);
  } catch {
    return undefined;
  }
}

/**
 * The DSH wording table the shared carrier modules render under. Each entry carries a required meaning and may be reworded
 * without changing it: `addresses` opens the carrier, stating that the lines below are work done in this session, that the seqs opening each line are the addresses of its events in this session's log, which the session history tools read, and that a line marked user is the user message's full text, word for word; `imageReadTool` is the tool that reads a saved
 * image file back; `stateItems` are the items of the state block in the order the block lists them, each standing for
 * what its tool would show, or git state for which no tool is required. The host owns how it reads each value. `stateCallOf` uses each item's tool or `matchesCall` to identify calls, `operation` overrides the default read classification, and `reading(facts, text)` reads the item's value off the original answer `text` of a call that reads it, where the answer proves one, `facts` the scalar facts of the call that `facts(args)` picks out of its arguments and the reading needs, none where it needs none, so that no part of the parsed arguments outlives the call; an item that has no reading (`todos`, a write) is never a state recall.
 */
export const CARRIER_TABLE = Object.freeze({
  addresses: `Work done in this session. Each line opens with the seq numbers of its events in this session's log, which the session history tools can read for detail a line leaves out. A line marked user: is that message's full text, word for word.`,
  imageReadTool: 'read_image',
  stateItems: Object.freeze([
    // DSH now shows the directory in runtime context; this item interprets earlier carriers and tool calls.
    stateItem({
      key: 'workingDirectory', tool: 'working_directory', label: tool => `Working directory, as ${tool} would show:`,
      operation: call => (typeof argumentsOf(call)?.cd === 'string' ? 'write' : 'read'),
      normalize: (value) => {
        if (typeof value !== 'string' || value === '') throw new Error('the working directory is not a path text');
        return value;
      },
      isEmpty: () => false,
      same: (a, b) => a === b,
      text: value => value,
      reading: (_facts, text) => (isAbsolute(text) ? text : undefined),
    }),
    stateItem({
      key: 'subagents', tool: 'list_agents', label: tool => `Running subagents, as ${tool} would show:`,
      normalize: subagentEntriesOf,
      isEmpty: entries => entries.length === 0,
      same: (a, b) => sameEntries(AGENT_FIELDS, a, b),
      sameShown: (a, b) => sameEntries(AGENT_FIELDS, a, b) && a.every((entry, at) => entryName(entry) === entryName(b[at])),
      text: entryList,
      facts: args => ({ children: args?.scope === undefined || args.scope === 'children' }),
      reading: ({ children }, text) => (children ? listedRows(text, '(no subagents)', SUBAGENT_ROW) : undefined),
    }),
    stateItem({
      key: 'jobs', tool: 'job_list', label: tool => `Running jobs, as ${tool} would show:`,
      normalize: value => textEntriesOf(value, AGENT_FIELDS, 'job list'),
      isEmpty: entries => entries.length === 0,
      same: (a, b) => sameEntries(AGENT_FIELDS, a, b),
      text: entryList,
      reading: (_facts, text) => listedRows(text, '(no background jobs)', JOB_ROW),
    }),
    stateItem({
      key: 'todos', tool: 'todo_write', operation: 'write', label: tool => `Todo list, as ${tool} last left it:`,
      normalize: todoItemsOf,
      isEmpty: items => items.length === 0,
      same: (a, b) => sameEntries(TODO_FIELDS, a, b),
      text: items => JSON.stringify(items),
    }),
    Object.freeze({
      ...GIT_STATE_ITEM,
      matchesCall: call => call.name === 'bash' && isWideGitRead(argumentsOf(call)?.command),
      facts: args => ({ command: args.command }),
      reading: ({ command }, text) => gitStateValueOf(command, { output: text, complete: !SHELL_MARKER.test(text) }) ?? undefined,
    }),
  ]),
});

// The state item a call stands for, none for an unrelated call.
const itemOf = call => CARRIER_TABLE.stateItems.find(item => item.matchesCall?.(call) ?? item.tool === call.name);

// The reading of `item` bound to `facts`, in a scope of its own: what the lane entry of a call keeps alive is this function's two names, never the call or the arguments it was made from.
const readerOf = (item, facts) => text => item.reading(facts, text);

/**
 * The state item a dispatched call stands for, `{ key, operation, read? }`, or undefined for an unrelated call. `read(text)` answers the item's value that the original answer `text` of a call that reads the item shows, or undefined where the answer proves none; a call that writes the item has none. It holds the argument facts the reading needs, and no other part of the call, since the answer's event holds neither the arguments nor the tool's name.
 * @param {{ name: string, arguments: string }} call the data of a `tool/call` event
 * @returns {{ key: string, operation: 'read'|'write', read?: (text: string) => unknown }|undefined}
 */
export function stateCallOf(call) {
  if (typeof call?.name !== 'string') return undefined;
  const item = itemOf(call);
  if (item === undefined) return undefined;
  const operation = typeof item.operation === 'function' ? item.operation(call) : item.operation ?? 'read';
  if (operation !== 'read' || item.reading === undefined) return { key: item.key, operation };
  return { key: item.key, operation, read: readerOf(item, item.facts?.(argumentsOf(call)) ?? {}) };
}

/** The operation a dispatched call performs on a carrier state item, or undefined for unrelated calls. */
export const stateOperationOf = call => stateCallOf(call)?.operation;

/**
 * Whether the value `shown` that a state block holds of the item `key` and the value `answered` that an answer reads of it are one, by the item's own `normalize` and `same`; throws where the item has no such key or refuses a value.
 * @param {string} key
 * @param {unknown} shown
 * @param {unknown} answered
 * @returns {boolean}
 */
export function stateSameOf(key, shown, answered) {
  const item = CARRIER_TABLE.stateItems.find(item => item.key === key);
  if (item === undefined) throw new Error(`the state block has no item ${key}`);
  return item.same(item.normalize(shown), item.normalize(answered));
}
