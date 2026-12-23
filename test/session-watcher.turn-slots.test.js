// test/session-watcher.turn-slots.test.js — the write path of Turn Notes per note slot: what `getTurnSkeleton` and
// `submitTurnNotes` capture, print, validate and store. Every case drives a real `SessionWatcher` over a real Store in
// a temp directory, once per host: Claude Code over the observations of synthetic rows, DSH through the real
// composition over synthetic events. A log is built by the two hosts' rigs from the same steps — a user message,
// a model call with text, a question the user answers — so a case reads the same for both; the segmentation is
// the default one, which cuts a long run at the user messages that bound it and, with none, in the middle.
import { afterEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { SessionWatcher } from '../lib/session-watcher.js';
import { closeStore, openStore } from '../lib/store.js';
import { createBlockReader } from '../lib/history-blocks.js';
import { buildTurnBrowse } from '../lib/turn-browse.js';
import { composeWatcher } from '../dsh/src/composition.js';
import { createClaudeCodeDialogueProjection } from '../lib/harness/claude-code/history-turn-rules.js';
import { TURN_NOTE_PROTOCOL } from '../lib/turn.js';
import {
  assistantObservation, assistantToolUse, chain, observationsOf, toolResult as ccToolResult, topologyRoot, ts, usage,
  userMessage as ccUserMessage,
} from './helpers/transcript-fixtures.js';
import {
  assistantMessage, header, sessionLog, stepEnd, stepStart, toolCall, toolResult as dshToolResult, turnStart,
  userMessage as dshUserMessage,
} from './helpers/dsh-events.js';
import { ccRig } from './helpers/attribution-fixtures.js';

// The factory a watcher takes to project the surface.
const { createSurfaceProjection } = ccRig();

const SESSION = 'sess-slots';
const roots = [];
const disposers = [];
afterEach(() => {
  while (disposers.length > 0) disposers.pop()();
  while (roots.length > 0) rmSync(roots.pop(), { recursive: true, force: true });
});

function scratch() {
  const dir = mkdtempSync(join(tmpdir(), 'sw-turn-slots-'));
  roots.push(dir);
  const store = openStore(join(dir, 'store.sqlite'));
  disposers.push(() => closeStore(store));
  return { dir, store, turnNotesRoot: join(dir, 'turn-notes') };
}

// ── The two rigs ───────────────────────────────────────────────────────────────

// A Source whose next read can be held: `hold()` makes the next read wait for `release()`, and `reading` settles once
// that read has begun, so a case can act in the window between a read's start and its answer.
function readGate() {
  let held = null;
  return {
    hold() {
      let release;
      let began;
      const reading = new Promise((resolve) => { began = resolve; });
      const released = new Promise((resolve) => { release = resolve; });
      held = { began, released };
      return { reading, release };
    },
    async pass() {
      const current = held;
      held = null;
      if (current === null) return;
      current.began();
      await current.released;
    },
  };
}

// The name of the skeleton tool as each host's log writes it.
const SKELETON_TOOL = { claudeCode: 'mcp__plugin_session-watcher_session-watcher__get_turn_skeleton', dsh: 'get_turn_skeleton' };

const ASK_ARGUMENTS = JSON.stringify({
  questions: [{ id: 'plan', question: 'Which release plan?', options: [{ label: 'Ship now' }, { label: 'Wait' }] }],
});

// A Claude Code log: one physical row per step, the row number the ordinal. `ordinal` of a step is the row it wrote.
function claudeCodeRig() {
  const { store, turnNotesRoot } = scratch();
  const entries = [];
  const push = (entry) => { entries.push(entry); return entries.length; };
  const next = () => entries.length + 1;
  const observations = () => observationsOf(chain(entries));
  const gate = readGate();
  const dialogueProjection = createClaudeCodeDialogueProjection();
  const watcher = new SessionWatcher({
    sessionId: SESSION,
    sourceLocator: '/t/a.jsonl',
    projectId: '/work',
    projectRoot: '/work',
    turnNotesRoot,
    handoffComposition: {},
    loaderVersion: '1.0.0',
    store,
    dialogueSource: { read: async () => { await gate.pass(); return { status: 'ok', observations: observations() }; } },
    dialogueProjection,
    createEngine: () => ({}),
    createSurfaceProjection,
    createMeasurementProjection: () => ({}),
    modelPolicyFor: () => ({ ctp: { ascii: 3, cjk: 1, version: 1 }, cRatio: 10, contextCapacity: 1, pricing: {} }),
    now: () => 4242,
  });
  const rig = {
    name: 'claude-code', watcher, store, dialogueProjection, holdNextRead: gate.hold,
    answerWords: 'H → answer q',
    anchorOf: ordinal => entries[ordinal - 1].uuid,
    ask(text) { const n = next(); return push(ccUserMessage({ uuid: `u${n}`, text, timestamp: ts(n) })); },
    say(text) {
      const n = next();
      return push(assistantObservation({
        uuid: `a${n}`, messageId: `m${n}`, timestamp: ts(n), blocks: [{ type: 'text', text }],
        usage: usage({ input: 2, output: 5, cacheRead: 10_000 }),
      }));
    },
    // The call that pulls the skeleton, with its result: the row a capture stops before.
    pull() {
      const n = next();
      const call = push(assistantToolUse({
        uuid: `pull${n}-call`, messageId: `pull${n}-m`, toolUseId: `pull${n}-tu`, name: SKELETON_TOOL.claudeCode, input: {}, timestamp: ts(n),
      }));
      push(ccToolResult({ uuid: `pull${n}-result`, toolUseId: `pull${n}-tu`, content: '{}', timestamp: ts(n + 1) }));
      return call;
    },
    // The asking call, then the answering row: the rows the two steps wrote.
    question(id = 'q') {
      const n = next();
      const call = push(assistantToolUse({
        uuid: `${id}-call`, messageId: `${id}-m`, toolUseId: `${id}-tu`, name: 'AskUserQuestion', input: { questions: [] }, timestamp: ts(n),
      }));
      return { call, answerWith: () => rig.answer(id) };
    },
    answer(id = 'q') {
      const n = next();
      return push(ccToolResult({
        uuid: `${id}-answer`, toolUseId: `${id}-tu`, content: 'envelope', timestamp: ts(n),
        toolUseResult: { questions: [{ question: 'Q', header: 'H' }], answers: { Q: `answer ${id}` } },
      }));
    },
    // Two tools of one message, each written on a row of its own, and their results: the log starts on the call, so
    // the slot it opens is headed by that call and no user message.
    parallelTools() {
      const n = next();
      const use = (id, name, file, at) => push(assistantToolUse({
        uuid: `${id}-call`, messageId: 'pt-m', toolUseId: `${id}-tu`, name, input: { file_path: file }, timestamp: ts(at),
      }));
      const result = (id, at) => push(ccToolResult({ uuid: `${id}-result`, toolUseId: `${id}-tu`, content: 'ok', timestamp: ts(at) }));
      const first = use('pt1', 'read', 'file1', n);
      use('pt2', 'write', 'file2', n + 1);
      result('pt1', n + 2);
      result('pt2', n + 3);
      return first;
    },
    // Two questions asked in one message and answered in the other order.
    parallelQuestions() {
      const n = next();
      push(assistantToolUse({ uuid: 'pq1-call', messageId: 'pq-m', toolUseId: 'pq1-tu', name: 'AskUserQuestion', input: { questions: [] }, timestamp: ts(n) }));
      push(assistantToolUse({ uuid: 'pq2-call', messageId: 'pq-m', toolUseId: 'pq2-tu', name: 'AskUserQuestion', input: { questions: [] }, timestamp: ts(n + 1) }));
      const second = rig.answer('pq2');
      const first = rig.answer('pq1');
      return { first, second };
    },
    // The epoch a compaction opens: the row that opens it is a user message with no parent.
    newEpoch(text) {
      const n = next();
      return push(topologyRoot(ccUserMessage({ uuid: `root${n}`, text, timestamp: ts(n) })));
    },
  };
  return rig;
}

// A DSH log: a user message opens a host turn, each model call is a step of it, an arrival is a harness message.
function dshRig() {
  const { store, turnNotesRoot } = scratch();
  const events = [];
  let turn = 0;
  let step = 0;
  const push = (event) => { events.push(event); return events.length - 1; };
  const session = header({ id: SESSION });
  const gate = readGate();
  const { watcher, dialogueProjection } = composeWatcher({
    sessionId: SESSION, cwd: session.cwd, store, turnNotesRoot,
    readSession: async () => { await gate.pass(); return { session, inheritedEventCount: 0, events: sessionLog(events) }; },
    cacheTtl: () => null,
  });
  const rig = {
    name: 'dsh', watcher, store, dialogueProjection, holdNextRead: gate.hold,
    events,
    answerWords: '"Which release plan?" → answer q',
    anchorOf: ordinal => String(ordinal),
    ask(text) { turn += 1; step = 0; push(turnStart({ turn })); return push(dshUserMessage({ text })); },
    say(text) {
      step += 1;
      push(stepStart({ turn, step }));
      const ordinal = push(assistantMessage({ turn, step, text }));
      push(stepEnd({ turn, step }));
      return ordinal;
    },
    // The call that pulls the skeleton, with its result: the row a capture stops before.
    pull() {
      step += 1;
      const callId = `pull-${step}`;
      push(stepStart({ turn, step }));
      const call = push(assistantMessage({ turn, step, toolCalls: [{ id: callId, name: SKELETON_TOOL.dsh, arguments: '{}' }] }));
      push(toolCall({ turn, step, callId, name: SKELETON_TOOL.dsh, arguments: '{}' }));
      push(dshToolResult({ turn, step, callId, text: '{}' }));
      push(stepEnd({ turn, step }));
      return call;
    },
    question(id = 'q') {
      step += 1;
      push(stepStart({ turn, step }));
      const call = push(assistantMessage({ turn, step, toolCalls: [{ id, name: 'ask_user_question', arguments: ASK_ARGUMENTS }] }));
      push(toolCall({ turn, step, callId: id, name: 'ask_user_question', arguments: ASK_ARGUMENTS }));
      return { call };
    },
    answer(id = 'q') {
      const ordinal = push(dshToolResult({
        turn, step, callId: id, text: JSON.stringify({ answers: [{ id: 'plan', selected: [`answer ${id}`] }] }),
      }));
      push(stepEnd({ turn, step }));
      return ordinal;
    },
    // The answer to `question()` with the answers given as the result's value.
    answerWith(answers, id = 'q') {
      const ordinal = push(dshToolResult({ turn, step, callId: id, text: JSON.stringify({ answers }) }));
      push(stepEnd({ turn, step }));
      return ordinal;
    },
    parallelQuestions() {
      step += 1;
      push(stepStart({ turn, step }));
      push(assistantMessage({ turn, step, toolCalls: [
        { id: 'pq1', name: 'ask_user_question', arguments: ASK_ARGUMENTS },
        { id: 'pq2', name: 'ask_user_question', arguments: ASK_ARGUMENTS },
      ] }));
      push(toolCall({ turn, step, callId: 'pq1', name: 'ask_user_question', arguments: ASK_ARGUMENTS }));
      push(toolCall({ turn, step, callId: 'pq2', name: 'ask_user_question', arguments: ASK_ARGUMENTS }));
      const second = push(dshToolResult({ turn, step, callId: 'pq2', text: JSON.stringify({ answers: [{ id: 'plan', selected: ['answer pq2'] }] }) }));
      const first = push(dshToolResult({ turn, step, callId: 'pq1', text: JSON.stringify({ answers: [{ id: 'plan', selected: ['answer pq1'] }] }) }));
      push(stepEnd({ turn, step }));
      return { first, second };
    },
    // A message the host delivers inside the model's own turn, then the host's next turn.
    arrival(text) {
      push(stepEnd({ turn, step }));
      turn += 1;
      step = 0;
      push(turnStart({ turn }));
      return push(dshUserMessage({ text, kind: 'subagent-settled' }));
    },
  };
  return rig;
}

const RIGS = { 'claude-code': claudeCodeRig, dsh: dshRig };

// ── Reading what a fetch wrote ─────────────────────────────────────────────────

const read = path => readFileSync(path, 'utf8');
const notesKeysOf = fetched => [...read(fetched.notes_path).matchAll(/^## NOTE\[(\d+)\]$/gm)].map(match => Number(match[1]));
const rowsOf = fetched => read(fetched.skeleton_path).split('\n');
const headRowsOf = fetched => rowsOf(fetched).filter(row => /^T +\d+ \| [UHA] {3}:/.test(row));
const writeNotes = (fetched, bodyOf = key => `note ${key}`) => writeFileSync(
  fetched.notes_path, notesKeysOf(fetched).map(key => `## NOTE[${key}]\n\n${bodyOf(key)}\n`).join('\n'));
const storedOf = rig => Object.fromEntries(rig.store.listTurnNotes(SESSION).map(row => [row.anchorUuid, row]));

// The run most cases build on: a user message, a long run of model calls, a second user message, a shorter run, and the
// call that pulls the skeleton (`current`), or with `pulled: false` the message that asks for it, which a capture holds
// with the log to its end. The default segmentation cuts it at the second user message.
function twoAsks(rig, { pulled = true } = {}) {
  const first = rig.ask('first ask');
  for (let i = 0; i < 6; i++) rig.say(`first run ${i}`);
  const second = rig.ask('second ask');
  let lastRow;
  for (let i = 0; i < 5; i++) lastRow = rig.say(`second run ${i}`);
  const current = pulled ? rig.pull() : rig.ask('prepare the handoff');
  return { first, second, current, lastRow };
}

for (const [name, makeRig] of Object.entries(RIGS)) {
  describe(`${name}: the skeleton and the notes file of a capture`, () => {
    test('a block per note slot, headed by the user message that opens it, its notes heading keyed by the head row', async () => {
      const rig = makeRig();
      const { first, second } = twoAsks(rig);
      const fetched = await rig.watcher.getTurnSkeleton();
      assert.deepEqual(Object.keys(fetched).sort(), ['notes_path', 'protocol', 'skeleton_path', 'snapshot_id']);
      assert.equal(fetched.protocol, TURN_NOTE_PROTOCOL);
      assert.equal(rowsOf(fetched)[0], `CONTEXT EPOCH  session ${SESSION}   notes 2`);
      assert.deepEqual(notesKeysOf(fetched), [first, second]);
      assert.deepEqual(headRowsOf(fetched).filter(row => /\| U {3}:/.test(row)).map(row => row.replace(/^T +(\d+) \| U {3}: /, '$1 ')),
        [`${first} first ask`, `${second} second ask`]);
      assert.equal(rowsOf(fetched).filter(row => /\| NOTE\[\d+\]: ____$/.test(row)).length, 2);
      assert.equal(rowsOf(fetched).filter(row => /^ {6}\| A×\d+/.test(row)).length, 2, 'every slot closes with an aggregate row');
    });

    test('the file the producer writes into holds one heading per slot and no body', async () => {
      const rig = makeRig();
      const { first, second } = twoAsks(rig);
      const fetched = await rig.watcher.getTurnSkeleton();
      assert.equal(read(fetched.notes_path), `## NOTE[${first}]\n\n## NOTE[${second}]\n`);
    });

    test('a run no user message bounds is cut in the middle: the slot there opens on a model call and has no user words', async () => {
      const rig = makeRig();
      const first = rig.ask('one long task');
      const calls = [];
      for (let i = 0; i < 30; i++) calls.push(rig.say(`distinct step ${i}`));
      rig.pull();
      const fetched = await rig.watcher.getTurnSkeleton();
      const keys = notesKeysOf(fetched);
      assert.equal(keys.length, 2);
      assert.equal(keys[0], first);
      assert.ok(calls.includes(keys[1]), 'the second slot is keyed by a model call');
      const heads = headRowsOf(fetched).filter(row => row.startsWith(`T ${String(keys[1]).padStart(4)} |`));
      assert.equal(heads.length, 1);
      assert.match(heads[0], /\| A {3}: "distinct step \d+"$/);
      writeNotes(fetched);
      assert.deepEqual(await rig.watcher.submitTurnNotes({ snapshot_id: fetched.snapshot_id }), { committed: true });
      const stored = storedOf(rig);
      const head = stored[rig.anchorOf(keys[1])];
      assert.equal(head.uText, '');
      assert.equal(head.uOriginalChars, 0);
      assert.equal(head.note, `note ${keys[1]}`);
      assert.equal(head.slotEnd, calls.at(-1));
      assert.equal(stored[rig.anchorOf(first)].slotEnd, keys[1] - 1);
    });

    test('a user message inside a slot is a U row of its block, and keeps its words in a record of its own with no note', async () => {
      const rig = makeRig();
      const first = rig.ask('opening ask');
      rig.say('one');
      const inside = rig.ask('a short question in the same slot');
      const last = rig.say('two');
      rig.pull();
      const fetched = await rig.watcher.getTurnSkeleton();
      assert.deepEqual(notesKeysOf(fetched), [first]);
      assert.ok(rowsOf(fetched).includes(`T ${String(inside).padStart(4)} | U   : a short question in the same slot`));
      writeNotes(fetched);
      assert.deepEqual(await rig.watcher.submitTurnNotes({ snapshot_id: fetched.snapshot_id }), { committed: true });
      const stored = storedOf(rig);
      assert.equal(stored[rig.anchorOf(inside)].uText, 'a short question in the same slot');
      assert.equal(stored[rig.anchorOf(inside)].note, null);
      assert.equal(stored[rig.anchorOf(inside)].slotEnd, null);
      assert.equal(stored[rig.anchorOf(first)].uText, 'opening ask');
      assert.equal(stored[rig.anchorOf(first)].slotEnd, last);
    });

    test('a user message nothing answered still gets its record, and the call that pulls the skeleton gets none', async () => {
      const rig = makeRig();
      rig.ask('opening ask');
      rig.say('one');
      const lonely = rig.ask('asks and gets no model call');
      const current = rig.pull();
      const fetched = await rig.watcher.getTurnSkeleton();
      assert.equal(notesKeysOf(fetched).length, 1);
      writeNotes(fetched);
      assert.deepEqual(await rig.watcher.submitTurnNotes({ snapshot_id: fetched.snapshot_id }), { committed: true });
      const stored = storedOf(rig);
      assert.equal(stored[rig.anchorOf(lonely)].uText, 'asks and gets no model call');
      assert.equal(stored[rig.anchorOf(current)], undefined, 'the call is no part of the capture');
    });

    test('the message that asks for the handoff is a row of the last slot, and the work after it up to the call is too', async () => {
      const rig = makeRig();
      const first = rig.ask('opening ask');
      rig.say('one');
      const asking = rig.ask('prepare the handoff');
      const last = rig.say('the work before the call');
      const call = rig.pull();
      rig.say('after the call');
      const fetched = await rig.watcher.getTurnSkeleton();
      assert.deepEqual(notesKeysOf(fetched), [first]);
      assert.ok(rowsOf(fetched).includes(`T ${String(asking).padStart(4)} | U   : prepare the handoff`));
      assert.ok(!rowsOf(fetched).some(row => row.startsWith(`T ${String(call).padStart(4)} |`)));
      writeNotes(fetched);
      assert.deepEqual(await rig.watcher.submitTurnNotes({ snapshot_id: fetched.snapshot_id }), { committed: true });
      const stored = storedOf(rig);
      assert.equal(stored[rig.anchorOf(first)].slotEnd, last, 'the slot ends at the last row before the call');
      assert.equal(stored[rig.anchorOf(asking)].uText, 'prepare the handoff');
      assert.equal(stored[rig.anchorOf(asking)].note, null);
    });

    test('a capture with no model call has no slot and no heading, and commits the user records alone', async () => {
      const rig = makeRig();
      const only = rig.ask('a message nobody answered');
      rig.pull();
      const fetched = await rig.watcher.getTurnSkeleton();
      assert.equal(rowsOf(fetched)[0], `CONTEXT EPOCH  session ${SESSION}   notes 0`);
      assert.equal(read(fetched.notes_path), '');
      assert.deepEqual(await rig.watcher.submitTurnNotes({ snapshot_id: fetched.snapshot_id }), { committed: true });
      assert.deepEqual(Object.keys(storedOf(rig)), [rig.anchorOf(only)]);
      assert.equal(storedOf(rig)[rig.anchorOf(only)].note, null);
    });
  });

  describe(`${name}: the order a capture's records are stored in`, () => {
    // The drawer and the root headline order by the id the Store gave a record, so a capture's records are written in
    // the order of the rows they anchor to, slot heads and the user messages inside slots alike.
    test('a user message inside the first slot is stored before the slots after it', async () => {
      const rig = makeRig();
      const first = rig.ask('opening ask');
      rig.ask('a supplement inside the first slot');
      for (let i = 0; i < 60; i++) rig.say(`distinct step ${i}`);
      rig.pull();
      const fetched = await rig.watcher.getTurnSkeleton();
      const keys = notesKeysOf(fetched);
      assert.ok(keys.length >= 3, 'the run is cut into several slots after the first');
      assert.equal(keys[0], first);
      writeNotes(fetched);
      assert.deepEqual(await rig.watcher.submitTurnNotes({ snapshot_id: fetched.snapshot_id }), { committed: true });
      const lineage = [{ sessionId: SESSION, sourceLocator: null, sourceLabel: null, handoffId: null, window: { after: null, through: Number.MAX_SAFE_INTEGER } }];
      const { sections } = buildTurnBrowse({ store: rig.store, dialogueProjection: rig.dialogueProjection, lineage });
      assert.deepEqual(sections[0].entries.map(entry => entry.u_text),
        ['opening ask', 'a supplement inside the first slot', ...keys.slice(1).map(() => '')]);
    });
  });

  describe(`${name}: the answer to a question the assistant asked`, () => {
    test('is a U row at the row of its result, and the question stays a call of the block it was asked in', async () => {
      const rig = makeRig();
      const first = rig.ask('start');
      rig.say('before the question');
      const { call } = rig.question();
      const answer = rig.answer();
      rig.say('after the answer');
      rig.pull();
      const fetched = await rig.watcher.getTurnSkeleton();
      assert.deepEqual(notesKeysOf(fetched), [first]);
      const answerRow = rowsOf(fetched).find(row => row.startsWith(`T ${String(answer).padStart(4)} |`));
      assert.equal(answerRow, `T ${String(answer).padStart(4)} | U   : ${rig.answerWords}`);
      assert.ok(call < answer);
      assert.ok(!rowsOf(fetched).some(row => row.startsWith(`T ${String(call).padStart(4)} |`) && /\| U /.test(row)));
      assert.match(rowsOf(fetched).find(row => /^ {6}\| A×/.test(row)), /· 1 tools/, 'the question is a tool call of the block');
    });

    test('written in the other order, both answers are heads of the capture', async () => {
      const rig = makeRig();
      const first = rig.ask('start');
      rig.say('before the questions');
      const { first: late, second: early } = rig.parallelQuestions();
      assert.ok(early < late, 'fixture self-proof: the answer to the second question was written first');
      rig.pull();
      const fetched = await rig.watcher.getTurnSkeleton();
      for (const answer of [early, late]) assert.ok(rowsOf(fetched).some(row => row.startsWith(`T ${String(answer).padStart(4)} | U`)));
      writeNotes(fetched);
      assert.deepEqual(await rig.watcher.submitTurnNotes({ snapshot_id: fetched.snapshot_id }), { committed: true });
      assert.deepEqual(Object.keys(storedOf(rig)).sort(), [rig.anchorOf(first), rig.anchorOf(early), rig.anchorOf(late)].sort());
    });
  });

  describe(`${name}: submitting`, () => {
    test('writes the slot head record with the slot\'s last row and its words, and retires both files', async () => {
      const rig = makeRig();
      const { first, second, lastRow } = twoAsks(rig);
      const fetched = await rig.watcher.getTurnSkeleton();
      writeNotes(fetched);
      assert.deepEqual(await rig.watcher.submitTurnNotes({ snapshot_id: fetched.snapshot_id }), { committed: true });
      const stored = storedOf(rig);
      assert.deepEqual(Object.keys(stored).sort(), [rig.anchorOf(first), rig.anchorOf(second)].sort());
      assert.equal(stored[rig.anchorOf(first)].slotEnd, second - 1);
      assert.equal(stored[rig.anchorOf(second)].slotEnd, lastRow);
      assert.equal(stored[rig.anchorOf(first)].note, `note ${first}`);
      assert.equal(stored[rig.anchorOf(first)].uText, 'first ask');
      assert.equal(stored[rig.anchorOf(second)].note, `note ${second}`);
      assert.equal(stored[rig.anchorOf(second)].uText, 'second ask');
      assert.throws(() => readFileSync(fetched.notes_path), { code: 'ENOENT' });
    });

    test('a slot with no note and one whose note is over the limit are issues keyed by the slot\'s key, and the file stays', async () => {
      const rig = makeRig();
      const { first, second } = twoAsks(rig);
      const fetched = await rig.watcher.getTurnSkeleton();
      writeFileSync(fetched.notes_path, `## NOTE[${first}]\n\n${'中'.repeat(801)}\n\n## NOTE[${second}]\n`);
      assert.deepEqual(await rig.watcher.submitTurnNotes({ snapshot_id: fetched.snapshot_id }), {
        committed: false, error: 'invalid_notes',
        issues: [
          { t: first, message: 'note exceeds 800 tokens' },
          { t: second, message: 'missing note for this NOTE slot' },
        ],
      });
      assert.deepEqual(rig.store.listTurnNotes(SESSION), [], 'nothing was written');
      writeFileSync(fetched.notes_path, `## NOTE[${first}]\n\nshort\n\n## NOTE[${second}]\n\nalso short\n`);
      assert.deepEqual(await rig.watcher.submitTurnNotes({ snapshot_id: fetched.snapshot_id }), { committed: true });
    });

    test('a slot stored with a note needs none in the file: the Store pre-fills it, a note in the file replaces it, an empty section keeps it', async () => {
      const rig = makeRig();
      const { first, second } = twoAsks(rig);
      const fetched = await rig.watcher.getTurnSkeleton();
      writeNotes(fetched);
      await rig.watcher.submitTurnNotes({ snapshot_id: fetched.snapshot_id });
      const again = await rig.watcher.getTurnSkeleton();
      assert.equal(read(again.notes_path), `## NOTE[${first}]\n\nnote ${first}\n\n## NOTE[${second}]\n\nnote ${second}\n`);
      writeFileSync(again.notes_path, `## NOTE[${first}]\n\nrewritten\n\n## NOTE[${second}]\n`);
      assert.deepEqual(await rig.watcher.submitTurnNotes({ snapshot_id: again.snapshot_id }), { committed: true });
      assert.equal(storedOf(rig)[rig.anchorOf(first)].note, 'rewritten');
      assert.equal(storedOf(rig)[rig.anchorOf(second)].note, `note ${second}`);
    });
  });

  describe(`${name}: fetching again`, () => {
    test('rewrites the notes file whole: a section of a slot key comes over, the last of two for one key wins, one of a key that is no slot is dropped', async () => {
      const rig = makeRig();
      const { first, second } = twoAsks(rig);
      const fetched = await rig.watcher.getTurnSkeleton();
      writeFileSync(fetched.notes_path, [
        `## NOTE[${first}]\n\nfirst draft`, `## NOTE[${first}]\n\nsecond draft`, '## NOTE[999]\n\nan orphan',
        `## NOTE[${second}]\n\nfor the second\n\nwith a second paragraph`,
      ].join('\n\n'));
      const again = await rig.watcher.getTurnSkeleton();
      assert.equal(again.notes_path, fetched.notes_path);
      assert.equal(read(again.notes_path),
        `## NOTE[${first}]\n\nsecond draft\n\n## NOTE[${second}]\n\nfor the second\n\nwith a second paragraph`, 'the last draft ends where the file did');
    });

    test('keeps a draft over the note the Store holds for the same slot, and pre-fills only a slot the file has no body for', async () => {
      const rig = makeRig();
      const { first, second } = twoAsks(rig);
      const fetched = await rig.watcher.getTurnSkeleton();
      writeNotes(fetched);
      await rig.watcher.submitTurnNotes({ snapshot_id: fetched.snapshot_id });
      const refetched = await rig.watcher.getTurnSkeleton();
      writeFileSync(refetched.notes_path, `## NOTE[${first}]\n\na newer draft\n\n## NOTE[${second}]\n`);
      const again = await rig.watcher.getTurnSkeleton();
      assert.equal(read(again.notes_path), `## NOTE[${first}]\n\na newer draft\n\n## NOTE[${second}]\n\nnote ${second}\n`);
    });

    test('carries a draft over byte for byte, and a submission still reads it normalized and trimmed', async () => {
      const rig = makeRig();
      const { first, second } = twoAsks(rig);
      const fetched = await rig.watcher.getTurnSkeleton();
      const written = `## NOTE[${first}]\r\n\r\n\r\n    an indented first line\r\n  two spaces after  \r\n\r\n\r\n## NOTE[${second}]\n\n  second, indented\t\n\n\n`;
      writeFileSync(fetched.notes_path, written);
      const again = await rig.watcher.getTurnSkeleton();
      assert.equal(read(again.notes_path), written.replace(`## NOTE[${first}]\r\n`, `## NOTE[${first}]\n`), 'only the heading line is the server\'s own');
      assert.deepEqual(await rig.watcher.submitTurnNotes({ snapshot_id: again.snapshot_id }), { committed: true });
      assert.equal(storedOf(rig)[rig.anchorOf(first)].note, 'an indented first line\n  two spaces after');
      assert.equal(storedOf(rig)[rig.anchorOf(second)].note, 'second, indented');
    });

    test('an orphan section in the middle of the file is not absorbed by the section before it', async () => {
      const rig = makeRig();
      const { first, second } = twoAsks(rig);
      const fetched = await rig.watcher.getTurnSkeleton();
      writeFileSync(fetched.notes_path, `## NOTE[${first}]\n\nreal\n\n## NOTE[7777]\n\norphan body\n\n## NOTE[${second}]\n\nalso real\n`);
      const again = await rig.watcher.getTurnSkeleton();
      assert.equal(read(again.notes_path), `## NOTE[${first}]\n\nreal\n\n## NOTE[${second}]\n\nalso real\n`);
    });

    test('adds a heading for a slot the log has grown into and keeps the draft of a slot whose key has not moved', async () => {
      const rig = makeRig();
      const { first, second, current } = twoAsks(rig, { pulled: false });
      const fetched = await rig.watcher.getTurnSkeleton();
      writeFileSync(fetched.notes_path, `## NOTE[${first}]\n\ndraft one\n\n## NOTE[${second}]\n\ndraft two\n`);
      for (let i = 0; i < 7; i++) rig.say(`work after the message ${i}`);
      rig.ask('a new message');
      const again = await rig.watcher.getTurnSkeleton();
      assert.deepEqual(notesKeysOf(again), [first, second, current]);
      const grown = `## NOTE[${first}]\n\ndraft one\n\n## NOTE[${second}]\n\ndraft two\n## NOTE[${current}]\n`;
      assert.equal(read(again.notes_path), grown);
      assert.equal(read((await rig.watcher.getTurnSkeleton()).notes_path), grown, 'another fetch of the same slots changes nothing');
    });
  });

  describe(`${name}: the snapshot`, () => {
    test('is the same at two fetches with no new row and survives the rows written after the call that pulled it', async () => {
      const rig = makeRig();
      twoAsks(rig);
      const one = await rig.watcher.getTurnSkeleton();
      const two = await rig.watcher.getTurnSkeleton();
      assert.equal(two.snapshot_id, one.snapshot_id);
      rig.say('the handoff\'s own work, after the call');
      assert.equal((await rig.watcher.getTurnSkeleton()).snapshot_id, one.snapshot_id);
    });

    test('changes with a new user head, and a submission against the earlier one is stale', async () => {
      const rig = makeRig();
      twoAsks(rig, { pulled: false });
      const fetched = await rig.watcher.getTurnSkeleton();
      writeNotes(fetched);
      rig.say('still the same turn');
      rig.ask('another message');
      assert.deepEqual(await rig.watcher.submitTurnNotes({ snapshot_id: fetched.snapshot_id }), { committed: false, error: 'stale_snapshot' });
      assert.deepEqual(rig.store.listTurnNotes(SESSION), []);
      assert.notEqual((await rig.watcher.getTurnSkeleton()).snapshot_id, fetched.snapshot_id);
    });

    test('changes when the stored boundaries do, and a submission against the earlier one is stale', async () => {
      const rig = makeRig();
      const { first } = twoAsks(rig);
      const fetched = await rig.watcher.getTurnSkeleton();
      writeNotes(fetched);
      // A stored slot of the first key with a shorter run: the cuts after it are chosen anew.
      rig.store.upsertTurnNotes([{
        sourceSessionId: SESSION, anchorUuid: rig.anchorOf(first), uText: 'first ask', uOriginalChars: 9, note: 'stored',
        searchTerms: '', sourceTimestamp: 1, slotEnd: first + 3,
      }]);
      assert.deepEqual(await rig.watcher.submitTurnNotes({ snapshot_id: fetched.snapshot_id }), { committed: false, error: 'stale_snapshot' });
    });
  });

  describe(`${name}: a Store write while the Source is being read`, () => {
    // A stored slot of the first key with a shorter run: the cuts after it are chosen anew.
    const freezeFirst = (rig, first) => rig.store.upsertTurnNotes([{
      sourceSessionId: SESSION, anchorUuid: rig.anchorOf(first), uText: 'first ask', uOriginalChars: 9, note: 'stored',
      searchTerms: '', sourceTimestamp: 1, slotEnd: first + 3,
    }]);

    test('a submission is stale: the boundaries it validates and writes against are the ones stored when the read answered', async () => {
      const rig = makeRig();
      const { first } = twoAsks(rig);
      const fetched = await rig.watcher.getTurnSkeleton();
      writeNotes(fetched);
      const held = rig.holdNextRead();
      const submitting = rig.watcher.submitTurnNotes({ snapshot_id: fetched.snapshot_id });
      await held.reading;
      freezeFirst(rig, first);
      held.release();
      assert.deepEqual(await submitting, { committed: false, error: 'stale_snapshot' });
      assert.equal(rig.store.listTurnNotes(SESSION).length, 1, 'only the record stored meanwhile');
    });

    test('a skeleton is the capture a fetch after the write gives: the same snapshot, the same headings', async () => {
      const rig = makeRig();
      const { first } = twoAsks(rig);
      const held = rig.holdNextRead();
      const fetching = rig.watcher.getTurnSkeleton();
      await held.reading;
      freezeFirst(rig, first);
      held.release();
      const slow = await fetching;
      const slowKeys = notesKeysOf(slow);
      const fresh = await rig.watcher.getTurnSkeleton();
      assert.equal(slow.snapshot_id, fresh.snapshot_id);
      assert.deepEqual(slowKeys, notesKeysOf(fresh));
    });
  });

  describe(`${name}: a fetch after the commit`, () => {
    test('is bounded by the first call that pulled the skeleton: the stored slots are the capture, and the rows after the call move nothing', async () => {
      const rig = makeRig();
      const { first, second } = twoAsks(rig);
      const fetched = await rig.watcher.getTurnSkeleton();
      writeNotes(fetched);
      assert.deepEqual(await rig.watcher.submitTurnNotes({ snapshot_id: fetched.snapshot_id }), { committed: true });
      const before = storedOf(rig);

      rig.ask('a third ask');
      for (let i = 0; i < 6; i++) rig.say(`third run ${i}`);
      rig.pull();
      const again = await rig.watcher.getTurnSkeleton();
      assert.deepEqual(notesKeysOf(again), [first, second]);
      assert.equal(again.snapshot_id, fetched.snapshot_id);
      writeFileSync(again.notes_path, notesKeysOf(again).map(key => `## NOTE[${key}]\n\nnote ${key} again\n`).join('\n'));
      assert.deepEqual(await rig.watcher.submitTurnNotes({ snapshot_id: again.snapshot_id }), { committed: true });
      const after = storedOf(rig);
      assert.deepEqual(Object.keys(after).sort(), Object.keys(before).sort(), 'no record for the rows after the call');
      for (const key of [first, second]) {
        const anchor = rig.anchorOf(key);
        assert.equal(after[anchor].slotEnd, before[anchor].slotEnd, 'a stored slot keeps its last row');
        assert.equal(after[anchor].uText, before[anchor].uText);
        assert.equal(after[anchor].note, `note ${key} again`, 'a note in the file replaces the stored one');
      }
    });
  });

  describe(`${name}: records stored before slots`, () => {
    // A record of the earlier shape: keyed by its turn's head, no last row.
    const oldRecord = (rig, ordinal, over = {}) => ({
      sourceSessionId: SESSION, anchorUuid: rig.anchorOf(ordinal), uText: `old words ${ordinal}`, uOriginalChars: 100 + ordinal,
      note: `old note ${ordinal}`, searchTerms: '', sourceTimestamp: 7_000 + ordinal, slotEnd: null, ...over,
    });

    test('freezes up to the next stored record, one with no note too, or the next History Turn head, whichever is first', async () => {
      const rig = makeRig();
      const a = rig.ask('turn a');
      rig.say('a1 text');
      const a2 = rig.say('a2 text');
      const b = rig.ask('turn b');
      rig.say('b1 text');
      const c = rig.ask('turn c');
      const c1 = rig.say('c1 text');
      for (let i = 0; i < 8; i++) rig.say(`c more ${i}`);
      rig.pull();
      // `a` ends before the stored record with no note on the row `a2`, which freezes nothing itself; `b` ends at the
      // head of `c`, which comes before the stored record with no note on `c1`.
      rig.store.upsertTurnNotes([
        oldRecord(rig, a), oldRecord(rig, a2, { note: null }), oldRecord(rig, b), oldRecord(rig, c1, { note: null }),
      ]);
      const fetched = await rig.watcher.getTurnSkeleton();
      assert.deepEqual(notesKeysOf(fetched), [a, b, c]);
      assert.equal(read(fetched.notes_path).split('\n\n## NOTE[')[0], `## NOTE[${a}]\n\nold note ${a}`);
      const text = read(fetched.skeleton_path);
      assert.ok(text.includes('a1 text') && !text.includes('a2 text'), 'the row a2 is in no slot');
      assert.ok(text.includes('b1 text'));
      writeNotes(fetched, key => `note ${key}`);
      assert.deepEqual(await rig.watcher.submitTurnNotes({ snapshot_id: fetched.snapshot_id }), { committed: true });
      const stored = storedOf(rig);
      assert.equal(stored[rig.anchorOf(a)].slotEnd, null, 'a record of the earlier shape stays so');
      assert.equal(stored[rig.anchorOf(a)].uText, `old words ${a}`);
      assert.equal(stored[rig.anchorOf(a)].sourceTimestamp, 7_000 + a);
      assert.equal(stored[rig.anchorOf(a)].note, `note ${a}`);
      assert.equal(stored[rig.anchorOf(c)].slotEnd !== null, true, 'the new slot after them is of the present shape');
    });

    test('an old ask record keeps the answer it stored when it is written back, and the same log cuts again as it did', async () => {
      const rig = makeRig();
      const first = rig.ask('start');
      rig.say('before the question');
      const { call } = rig.question();
      const answer = rig.answer();
      for (let i = 0; i < 3; i++) rig.say(`after ${i}`);
      rig.pull();
      // The record of the earlier shape sits on the asking row and its words are the answer.
      rig.store.upsertTurnNotes([
        oldRecord(rig, first, { uText: 'start', uOriginalChars: 5 }),
        oldRecord(rig, call, { uText: 'the answer as stored', uOriginalChars: 20 }),
      ]);
      const fetched = await rig.watcher.getTurnSkeleton();
      const keys = notesKeysOf(fetched);
      assert.deepEqual(keys, [first, call, answer], 'the answer the message gives opens a slot of its own by the present rule');
      writeNotes(fetched, key => (key === call ? '' : `note ${key}`));
      assert.deepEqual(await rig.watcher.submitTurnNotes({ snapshot_id: fetched.snapshot_id }), { committed: true });
      const stored = storedOf(rig);
      assert.equal(stored[rig.anchorOf(call)].uText, 'the answer as stored', 'the words of an old ask record are the answer, and stay');
      assert.equal(stored[rig.anchorOf(call)].uOriginalChars, 20);
      assert.equal(stored[rig.anchorOf(call)].note, `old note ${call}`);
      assert.equal(stored[rig.anchorOf(call)].slotEnd, null);
      assert.equal(stored[rig.anchorOf(call)].sourceTimestamp, 7_000 + call);
      assert.match(stored[rig.anchorOf(answer)].uText, /answer q$/);
      assert.equal(stored[rig.anchorOf(answer)].note, `note ${answer}`);
      assert.equal(typeof stored[rig.anchorOf(answer)].slotEnd, 'number');

      const again = await rig.watcher.getTurnSkeleton();
      assert.deepEqual(notesKeysOf(again), keys, 'the old slot is no shorter now that the answer has a record');
      assert.equal(again.snapshot_id, fetched.snapshot_id);
    });
  });
}

// A compaction opens an epoch with a user message that has no parent, a shape of the Claude Code log only, so these cases
// are not run once per host.
describe('claude-code: the epoch of a capture', () => {
  test('a capture of an epoch whose only row is the message that opens it holds that message and nothing of the one before it', async () => {
    const rig = claudeCodeRig();
    rig.ask('before the compaction');
    rig.say('a call with usage');
    const root = rig.newEpoch('the message that opens the epoch');
    rig.pull();
    const fetched = await rig.watcher.getTurnSkeleton();
    assert.equal(rowsOf(fetched)[0], `CONTEXT EPOCH  session ${SESSION}   notes 0`);
    assert.equal(read(fetched.notes_path), '');
    assert.deepEqual(await rig.watcher.submitTurnNotes({ snapshot_id: fetched.snapshot_id }), { committed: true });
    assert.deepEqual(Object.keys(storedOf(rig)), [rig.anchorOf(root)]);
  });

  test('a capture holds the rows of the last epoch only, keyed by their physical rows', async () => {
    const rig = claudeCodeRig();
    rig.ask('before the compaction');
    rig.say('a call with usage');
    const root = rig.newEpoch('first ask of the new epoch');
    rig.say('answer in the new epoch');
    rig.ask('the message that asks');
    rig.pull();
    const fetched = await rig.watcher.getTurnSkeleton();
    assert.deepEqual(notesKeysOf(fetched), [root]);
  });
});

describe('claude-code: the head of a slot opened on a step written on several rows', () => {
  const headOf = (fetched, key) => headRowsOf(fetched).find(row => row.startsWith(`T ${String(key).padStart(4)} |`));

  test('prints the same cue before its record is stored and after, for the unchanged log', async () => {
    const rig = claudeCodeRig();
    const first = rig.parallelTools();
    for (let i = 0; i < 3; i++) rig.say(`afterwards ${i}`);
    rig.pull();
    const before = await rig.watcher.getTurnSkeleton();
    assert.deepEqual(notesKeysOf(before), [first]);
    const head = headOf(before, first);
    assert.match(head, /file1.*file2/, 'the head cue is the whole step\'s');
    writeNotes(before);
    assert.deepEqual(await rig.watcher.submitTurnNotes({ snapshot_id: before.snapshot_id }), { committed: true });
    assert.equal(headOf(await rig.watcher.getTurnSkeleton(), first), head);
  });
});

test('dsh: a note submitted for a delivered first slot reads back at the arrival with no user row', async () => {
  const { dir, store, turnNotesRoot } = scratch();
  const session = header({ id: SESSION, cwd: dir, origin: 'subagent', parentSession: 'parent' });
  const task = dshUserMessage({ text: 'Agent lead sent a message: Check the parser.', kind: 'agent-message', form: 'relay' });
  task.data.source.senderSessionId = session.parentSession;
  const events = sessionLog([turnStart(), stepStart(), task, assistantMessage({ text: 'I found the failing case.' })]);
  const [, , arrival, last] = events;
  const { watcher, dialogueSource, dialogueProjection } = composeWatcher({
    sessionId: SESSION, cwd: dir, store, turnNotesRoot, cacheTtl: () => null,
    readSession: async () => ({ session, inheritedEventCount: 0, events }),
  });

  const fetched = await watcher.getTurnSkeleton();
  const note = 'Located the parser failure.';
  writeFileSync(fetched.notes_path, `## NOTE[${arrival.seq}]\n\n${note}\n`);
  assert.deepEqual(await watcher.submitTurnNotes({ snapshot_id: fetched.snapshot_id }), { committed: true });

  const lineage = [{ sessionId: SESSION, sourceLocator: SESSION, sourceLabel: null, handoffId: null, window: { after: null, through: Number.MAX_SAFE_INTEGER } }];
  const reader = createBlockReader({ store, lineage, dialogueSource, dialogueProjection });
  const { blocks } = await reader.blocksOf(0);
  assert.deepEqual(blocks.map(({ key, end, opening, note, rows }) => ({ key, end, opening, note, rows })), [
    { key: arrival.seq, end: last.seq, opening: { kind: 'delivered' }, note, rows: [] },
  ]);
});

// ── What an ask answer is stored with ──────────────────────────────────────────

describe('dsh: the words an answer to a question is stored with', () => {
  const NEW_WORDS = '"Which release plan?" → answer q';

  // A start, a long run holding the question and its answer, then two more asks with runs between them.
  function askedRun(rig) {
    const first = rig.ask('start');
    rig.say('before the question');
    rig.question();
    const answer = rig.answer();
    for (let i = 0; i < 6; i++) rig.say(`after the answer ${i}`);
    const second = rig.ask('second ask');
    for (let i = 0; i < 5; i++) rig.say(`second run ${i}`);
    rig.pull();
    return { first, answer, second };
  }

  test('the record a submission writes for an answer carries the question, and a later submission of the epoch writes it so again', async () => {
    const rig = dshRig();
    const { answer } = askedRun(rig);
    const fetched = await rig.watcher.getTurnSkeleton();
    writeNotes(fetched);
    assert.deepEqual(await rig.watcher.submitTurnNotes({ snapshot_id: fetched.snapshot_id }), { committed: true });
    const written = storedOf(rig)[rig.anchorOf(answer)];
    assert.equal(written.uText, NEW_WORDS);
    assert.equal(written.uOriginalChars, NEW_WORDS.length);
    assert.equal(written.note, null, 'a user row inside a slot holds no note');

    // A record of an earlier writing, of the answer alone, is replaced when the epoch is submitted again.
    rig.store.upsertTurnNotes([{ ...written, uText: 'answer q', uOriginalChars: 8 }]);
    assert.equal(storedOf(rig)[rig.anchorOf(answer)].uText, 'answer q', 'fixture self-proof: the old words are stored');
    const again = await rig.watcher.getTurnSkeleton();
    writeNotes(again);
    assert.deepEqual(await rig.watcher.submitTurnNotes({ snapshot_id: again.snapshot_id }), { committed: true });
    assert.equal(storedOf(rig)[rig.anchorOf(answer)].uText, NEW_WORDS);
  });

  test('a frozen slot headed by an answer keeps the words it was stored with, and a note in the file still replaces its note', async () => {
    const rig = dshRig();
    const { first, answer, second } = askedRun(rig);
    rig.store.upsertTurnNotes([{
      sourceSessionId: SESSION, anchorUuid: rig.anchorOf(answer), uText: 'answer q', uOriginalChars: 8,
      note: 'the note it was stored with', searchTerms: '', sourceTimestamp: 7_000 + answer, slotEnd: second - 1,
    }]);
    const fetched = await rig.watcher.getTurnSkeleton();
    assert.ok(notesKeysOf(fetched).includes(answer), 'fixture self-proof: the stored answer heads a slot of its own');
    assert.equal(headRowsOf(fetched).find(row => row.startsWith(`T ${String(answer).padStart(4)} |`)),
      `T ${String(answer).padStart(4)} | U   : ${NEW_WORDS}`, 'the skeleton prints the head as the log projects it now, though the record keeps its words');
    assert.equal(read(fetched.notes_path).split(`## NOTE[${answer}]\n\n`)[1].split('\n')[0], 'the note it was stored with');
    writeNotes(fetched, key => `note ${key}`);
    assert.deepEqual(await rig.watcher.submitTurnNotes({ snapshot_id: fetched.snapshot_id }), { committed: true });
    const stored = storedOf(rig);
    assert.equal(stored[rig.anchorOf(answer)].uText, 'answer q');
    assert.equal(stored[rig.anchorOf(answer)].uOriginalChars, 8);
    assert.equal(stored[rig.anchorOf(answer)].sourceTimestamp, 7_000 + answer);
    assert.equal(stored[rig.anchorOf(answer)].note, `note ${answer}`);
    assert.equal(stored[rig.anchorOf(first)].uText, 'start');
  });

  test('an answer of several lines is one row of the skeleton and one line of the stored words, under its label', async () => {
    const rig = dshRig();
    rig.ask('start');
    rig.say('before the question');
    rig.question();
    const answer = rig.answerWith([{ id: 'plan', selected: ['Wait'], custom: 'until the freeze\nends\r\n\r\nnext week' }]);
    for (let i = 0; i < 3; i++) rig.say(`after ${i}`);
    rig.pull();
    const fetched = await rig.watcher.getTurnSkeleton();
    const words = '"Which release plan?" → Wait · until the freeze ends next week';
    assert.deepEqual(rowsOf(fetched).filter(row => row.startsWith(`T ${String(answer).padStart(4)} |`)),
      [`T ${String(answer).padStart(4)} | U   : ${words}`]);
    writeNotes(fetched);
    assert.deepEqual(await rig.watcher.submitTurnNotes({ snapshot_id: fetched.snapshot_id }), { committed: true });
    assert.equal(storedOf(rig)[rig.anchorOf(answer)].uText, words);
  });
});
