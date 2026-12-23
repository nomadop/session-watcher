// test/handoff-frame.test.js — the frames both hosts' reducers mark on their observations (`lib/member-rows.js`): a handoff frame
// is where a handoff begins, a replay frame is a call the host wrote back from what a handoff stored. The reducers only mark,
// the measurement reads the observations as before, and `projectDialogue` is where a replay frame stops being dialogue.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { enumerateDialogueEntities, projectDialogue } from '../lib/dialogue-fold.js';
import {
  ENTRY_FRAME_KIND, HANDOFF_FRAME, PREPARE_FRAME_KIND, REPLAY_FRAME, SKELETON_FRAME_KIND,
} from '../lib/member-rows.js';
import { isFactObservation } from '../lib/handoff-facts.js';
import { AUTO_HANDOFF_KIND } from '../lib/harness/dsh/auto-entry.js';
import { foldInputOf, reduceDshEvent, reduceDshSnapshot } from '../lib/harness/dsh/transcript-observation.js';
import { createDshSourceDriver } from '../lib/harness/dsh/source-driver.js';
import { composeWatcher } from '../dsh/src/composition.js';
import { openStore, closeStore } from '../lib/store.js';
import { treeOf } from './helpers/attribution-fixtures.js';
import {
  assistantMessage, header, loadFollowUp, loadPayload, loadReads, sessionLog, stepEnd, stepStart, systemMessage,
  turnEnd, turnStart, userMessage as dshUser,
} from './helpers/dsh-events.js';
import {
  assistantToolUse, chain, observationsOf, toolResult, ts, userMessage,
} from './helpers/transcript-fixtures.js';

const MCP = 'mcp__plugin_session-watcher_session-watcher__';
const toolUses = observations => observations.filter(observation => observation.type === 'tool-use');
const contentOf = observations => observations.filter(observation => !isFactObservation(observation));
const frameOfName = (observations, name) => toolUses(observations).find(observation => observation.name === name)?.frame;

describe('the DSH reducer marks', () => {
  test('a call of get_turn_skeleton or prepare_handoff is a handoff frame, and a call of any other tool is none', () => {
    const event = assistantMessage({
      toolCalls: [{ id: 'k1', name: 'get_turn_skeleton' }, { id: 'k2', name: 'prepare_handoff' }, { id: 'k3', name: 'read' }, { id: 'k4', name: 'submit_turn_notes' }],
    });
    const { observations } = reduceDshEvent(event);
    assert.equal(frameOfName(observations, 'get_turn_skeleton'), HANDOFF_FRAME);
    assert.equal(frameOfName(observations, 'prepare_handoff'), HANDOFF_FRAME);
    assert.equal(frameOfName(observations, 'read'), undefined);
    assert.equal(frameOfName(observations, 'submit_turn_notes'), undefined);
  });

  test('the auto handoff entry is a handoff frame, and a message of any other harness kind is none', () => {
    const entry = contentOf(reduceDshEvent(dshUser({ text: 'prepare the handoff', kind: AUTO_HANDOFF_KIND })).observations);
    assert.deepEqual(entry.map(({ type, role, frame }) => [type, role, frame]), [['text', 'harness', HANDOFF_FRAME]]);
    const other = contentOf(reduceDshEvent(dshUser({ text: 'a skill note', kind: 'skill-injection' })).observations);
    assert.deepEqual(other.map(({ frame }) => frame), [undefined]);
    const human = reduceDshEvent(dshUser({ text: 'hello' })).observations;
    assert.equal(human.some(({ frame }) => frame !== undefined), false);
  });

  test('each handoff frame states which it is: the entry, a skeleton call or a preparation call, and a mark that is none states no kind', () => {
    const event = assistantMessage({
      toolCalls: [{ id: 'k1', name: 'get_turn_skeleton' }, { id: 'k2', name: 'prepare_handoff' }, { id: 'k3', name: 'read' }],
    });
    const { observations } = reduceDshEvent(event);
    const kindOfName = name => toolUses(observations).find(observation => observation.name === name)?.frameKind;
    assert.equal(kindOfName('get_turn_skeleton'), SKELETON_FRAME_KIND);
    assert.equal(kindOfName('prepare_handoff'), PREPARE_FRAME_KIND);
    assert.equal(kindOfName('read'), undefined);
    const entry = contentOf(reduceDshEvent(dshUser({ text: 'prepare the handoff', kind: AUTO_HANDOFF_KIND })).observations);
    assert.deepEqual(entry.map(({ frameKind }) => frameKind), [ENTRY_FRAME_KIND]);
    const other = contentOf(reduceDshEvent(dshUser({ text: 'a skill note', kind: 'skill-injection' })).observations);
    assert.deepEqual(other.map(({ frameKind }) => frameKind), [undefined]);
    for (const load of [loadPayload(), loadReads()]) {
      const uses = toolUses(reduceDshEvent(load).observations);
      assert.deepEqual(uses.map(({ frameKind }) => frameKind), uses.map(() => undefined), 'a replay frame states no kind');
    }
  });

  test('every call of a load message is a replay frame, the payload\'s and the retained reads\' alike, and its results are marked by no one', () => {
    for (const event of [loadPayload(), loadReads()]) {
      const { observations } = reduceDshEvent(event);
      assert.deepEqual(toolUses(observations).map(({ frame }) => frame), toolUses(observations).map(() => REPLAY_FRAME));
      assert.ok(toolUses(observations).length > 0);
      assert.equal(observations.filter(({ type }) => type === 'tool-result').some(({ frame }) => frame !== undefined), false);
    }
  });

  test('the measurement input still holds a load\'s calls and results, the marks riding along', () => {
    const event = loadReads();
    const input = foldInputOf(event).observations;
    assert.deepEqual(input.map(({ type }) => type), contentOf(reduceDshEvent(event).observations).map(({ type }) => type));
    assert.ok(input.some(({ type }) => type === 'tool-use'));
    assert.ok(input.some(({ type }) => type === 'tool-result'));
  });
});

describe('the Claude Code reducer marks, by the end of the tool name as isLoadHandoffTool takes it', () => {
  const callOf = (name, second) => assistantToolUse({ uuid: `u${second}`, messageId: `m${second}`, toolUseId: `t${second}`, name, input: {}, timestamp: ts(second) });
  const frames = names => {
    const entries = chain([userMessage({ uuid: 'u0', text: 'go', timestamp: ts(0) }), ...names.map((name, i) => callOf(name, i + 1))]);
    return Object.fromEntries(toolUses(observationsOf(entries)).map(observation => [observation.name, observation.frame]));
  };

  test('an MCP-qualified skeleton or preparation call is a handoff frame, and the bare name too', () => {
    const marked = frames([`${MCP}get_turn_skeleton`, `${MCP}prepare_handoff`, 'prepare_handoff']);
    assert.deepEqual(Object.values(marked), [HANDOFF_FRAME, HANDOFF_FRAME, HANDOFF_FRAME]);
  });

  test('each handoff frame states which it is, by the same end of the name, and a replay frame or no frame states none', () => {
    const entries = chain([
      userMessage({ uuid: 'u0', text: 'go', timestamp: ts(0) }),
      ...[`${MCP}get_turn_skeleton`, `${MCP}prepare_handoff`, 'prepare_handoff', 'get_turn_skeleton', `${MCP}load_handoff`, 'Read'].map((name, i) => callOf(name, i + 1)),
    ]);
    const kinds = Object.fromEntries(toolUses(observationsOf(entries)).map(observation => [observation.name, observation.frameKind]));
    assert.deepEqual(kinds, {
      [`${MCP}get_turn_skeleton`]: SKELETON_FRAME_KIND,
      [`${MCP}prepare_handoff`]: PREPARE_FRAME_KIND,
      prepare_handoff: PREPARE_FRAME_KIND,
      get_turn_skeleton: SKELETON_FRAME_KIND,
      [`${MCP}load_handoff`]: undefined,
      Read: undefined,
    });
  });

  test('a load_handoff call is a replay frame, whatever it asked or found, and a Read or a submission is none', () => {
    const marked = frames([`${MCP}load_handoff`, 'Read', `${MCP}submit_turn_notes`, `${MCP}history_grep`]);
    assert.equal(marked[`${MCP}load_handoff`], REPLAY_FRAME);
    assert.equal(marked.Read, undefined);
    assert.equal(marked[`${MCP}submit_turn_notes`], undefined);
    assert.equal(marked[`${MCP}history_grep`], undefined);
  });

  test('a tool_use with no name yields no mark and no failure', () => {
    const entry = assistantToolUse({ uuid: 'n1', messageId: 'mn', toolUseId: 'tn', name: undefined, input: {}, timestamp: ts(1) });
    assert.doesNotThrow(() => observationsOf(chain([userMessage({ uuid: 'u0', text: 'go', timestamp: ts(0) }), entry])));
  });
});

describe('projectDialogue', () => {
  const callsOf = folds => enumerateDialogueEntities(folds).filter(entity => entity.kind === 'call').map(entity => entity.tool.name);
  const resultsOf = folds => enumerateDialogueEntities(folds).filter(entity => entity.kind === 'result').map(entity => entity.tool.name);

  test('leaves a replay call and its paired result out, and keeps the calls beside it', () => {
    const entries = chain([
      userMessage({ uuid: 'u0', text: 'go', timestamp: ts(0) }),
      assistantToolUse({ uuid: 'a1', messageId: 'm1', toolUseId: 'load-1', name: `${MCP}load_handoff`, input: { load_token: 'tok' }, timestamp: ts(1) }),
      toolResult({ uuid: 'r1', toolUseId: 'load-1', content: 'REPLAYED-PAYLOAD', timestamp: ts(2) }),
      assistantToolUse({ uuid: 'a2', messageId: 'm2', toolUseId: 'read-1', name: 'Read', input: { file_path: '/repo/a.js' }, timestamp: ts(3) }),
      toolResult({ uuid: 'r2', toolUseId: 'read-1', content: 'READ-BY-THE-MODEL', timestamp: ts(4) }),
    ]);
    const { folds } = projectDialogue(observationsOf(entries));
    assert.deepEqual(callsOf(folds), ['Read']);
    assert.deepEqual(resultsOf(folds), ['Read']);
    assert.equal(JSON.stringify(folds).includes('REPLAYED-PAYLOAD'), false);
    assert.equal(JSON.stringify(folds).includes('READ-BY-THE-MODEL'), true);
  });

  test('a load message of DSH, its payload and its retained reads, is no row of the dialogue', () => {
    const events = sessionLog([systemMessage(), loadPayload({ text: 'PAYLOAD-LITERAL' }), loadReads(), loadFollowUp(), assistantMessage({ text: 'back to work' })]);
    const { folds } = projectDialogue(reduceDshSnapshot(events).observations);
    const rows = enumerateDialogueEntities(folds).map(entity => [entity.kind, entity.sourceOrdinal]);
    assert.deepEqual(rows, [['body', 3], ['body', 4]], 'the follow-up message and the reply are the only rows');
  });
});

describe('the measurement', () => {
  test('still prices the file a load replayed: the replay frame is read as any call by the ledger', async () => {
    const USAGE = { inputTokens: 3, outputTokens: 40, totalTokens: 9643, cacheWriteTokens: 9600 };
    const events = sessionLog([
      systemMessage(), loadPayload({ paths: ['/repo/src/a.js'] }), loadReads(), loadFollowUp(),
      turnStart({ turn: 1 }), stepStart({ turn: 1, step: 1 }), assistantMessage({ turn: 1, step: 1, text: 'ok', usage: USAGE }),
      stepEnd({ turn: 1, step: 1 }), turnEnd({ turn: 1 }),
    ]);
    const dir = mkdtempSync(join(tmpdir(), 'sw-frame-measure-'));
    const store = openStore(join(dir, 'store.sqlite'));
    try {
      const session = header({ id: 's-frame-measure' });
      const { watcher } = composeWatcher({
        sessionId: session.id, cwd: '/repo', store, turnNotesRoot: join(dir, 'turn-notes'),
        readSession: async () => ({ events }), cacheTtl: () => null, workingTree: treeOf({ '/repo/src/a.js': 'a\nb\n' }),
      });
      const driver = createDshSourceDriver({ sessionId: session.id, onDiagnostics: () => {} });
      watcher.applyHarnessFrame(driver.install(events));
      const row = watcher.getBucketData().paths.find(({ path }) => path === '/repo/src/a.js');
      assert.deepEqual({ readCount: row.readCount, tokens: Math.round(row.tokens * 1000) / 1000, tier: row.tier }, { readCount: 1, tokens: 2.469, tier: 'A' });
    } finally {
      closeStore(store);
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
