// test/dsh.history-turn-rules.test.js — the DSH History Turn rules and the Dialogue Adapter that binds them,
// driven through the DSH reducer over synthetic session events.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createDshAskHeadRule,
  createDshDialogueProjection,
  createDshHumanHeadRule,
} from '../lib/harness/dsh/history-turn-rules.js';
import { ABSORB, PASS } from '../lib/turn.js';
import { enumerateDialogueLines } from '../lib/dialogue-fold.js';
import { reduceDshSnapshot } from '../lib/harness/dsh/transcript-observation.js';
import {
  askAborted, askEmptyAnswer, assistantMessage, reusedCallIdAcrossSteps, sessionLog, toolResult, userMessage,
} from './helpers/dsh-events.js';
import { loadedTokenOf } from '../dsh/src/handoff-text.js';
import { SLOT_CUE_CHARS } from '../lib/constants.js';
import { cueText } from '../lib/cue.js';
import { storedUText } from '../lib/turn.js';

const projection = createDshDialogueProjection({ loadedTokenOf });
const linesOf = (events) =>
  enumerateDialogueLines(projection.project(reduceDshSnapshot(events).observations).folds);
const turnsOf = (events) => projection.groupTurns(linesOf(events));

const humanRule = createDshHumanHeadRule();
const askRule = createDshAskHeadRule();
const humanText = (text) => humanRule({ kind: 'visible', message: { role: 'human', text } });

// ── The human rule ─────────────────────────────────────────────────────────────

describe('the DSH human head rule', () => {
  test('a user-kind message heads a turn with its text', () => {
    const events = sessionLog([
      userMessage({ text: '  Where is parse defined?\n' }),
      assistantMessage({ text: 'In lib/parse.js.' }),
    ]);
    const turns = turnsOf(events);
    assert.deepEqual(turns.map(t => [t.classification, t.cleanedU]), [['HEAD', 'Where is parse defined?']]);
    assert.equal(turns[0].sourceOrdinal, events[0].seq);
  });

  test('an empty user text is absorbed', () => {
    assert.deepEqual(humanText(' \n\t'), ABSORB);
    const turns = turnsOf(sessionLog([
      userMessage({ text: 'Review the module.' }),
      assistantMessage({ text: 'Reviewing it now.' }),
      userMessage({ text: '   ' }),
      assistantMessage({ text: 'Still reviewing.' }),
    ]));
    assert.deepEqual(turns.map(t => t.cleanedU), ['Review the module.']);
    assert.equal(turns[0].lines.length, 4);
  });

  test('there is no ACK in DSH', () => {
    for (const text of ['<command-name>/exit</command-name>', '/exit']) {
      assert.deepEqual(humanText(text), { kind: 'HEAD', text });
    }
    const turns = turnsOf(sessionLog([
      userMessage({ text: '<command-name>/exit</command-name>' }),
      assistantMessage({ text: 'No response requested.' }),
    ]));
    assert.equal(turns[0].classification, 'HEAD');
  });
});

// ── The Ask rule ───────────────────────────────────────────────────────────────

const ASK_ARGUMENTS = JSON.stringify({
  questions: [
    { id: 'plan', question: 'Which release plan?', options: [{ label: 'Ship now' }, { label: 'Wait' }] },
    { id: 'notes', question: 'Which notes go out?', options: [{ label: 'Changelog' }, { label: 'Blog post' }],
      multi_select: true },
  ],
});

const answersJson = (answers) => JSON.stringify({ answers });
const askExchange = ({ text, isError, args = ASK_ARGUMENTS }) => sessionLog([
  userMessage({ text: 'Help me pick a release plan.' }),
  assistantMessage({ toolCalls: [{ id: 'call_ask', name: 'ask_user_question', arguments: args }] }),
  toolResult({ callId: 'call_ask', text, isError }),
]);
const askLineOf = (events) => linesOf(events).find(l => l.kind === 'tool');
const askResult = (opts) => askRule(askLineOf(askExchange(opts)));

describe('the DSH Ask head rule', () => {
  test("an answered ask_user_question heads a turn with its selected answers at the answering result's seq", () => {
    const events = askExchange({ text: answersJson([
      { id: 'plan', selected: ['Ship now'], custom: '' },
      { id: 'notes', selected: ['Changelog', 'Blog post'] },
    ]) });
    const asking = events.find(e => e.type === 'assistant/message');
    const answer = events.find(e => e.type === 'tool/result');
    const turns = turnsOf(events);
    assert.deepEqual(turns.map(t => t.cleanedU),
      ['Help me pick a release plan.', '"Which release plan?" → Ship now\n"Which notes go out?" → Changelog · Blog post']);
    const ask = turns[1];
    assert.equal(ask.classification, 'HEAD');
    assert.equal(ask.sourceOrdinal, answer.seq, 'the answering result, which carries the user\'s words');
    assert.notEqual(ask.sourceOrdinal, asking.seq);
    assert.equal(ask.sourceEntryId, String(answer.seq));
    assert.equal(ask.timestamp, answer.time);
    // The head line is still the asking call, on the asking message's own row.
    assert.equal(ask.lines[0].sourceOrdinal, asking.seq);
  });

  test('a custom answer counts as readable, alone or after the selected ones', () => {
    assert.deepEqual(askResult({ text: answersJson([{ id: 'plan', selected: [], custom: 'Ship after the freeze' }]) }),
      { kind: 'HEAD', text: '"Which release plan?" → Ship after the freeze' });
    assert.deepEqual(askResult({ text: answersJson([{ id: 'plan', selected: ['Wait'], custom: 'until the freeze ends' }]) }),
      { kind: 'HEAD', text: '"Which release plan?" → Wait · until the freeze ends' });
    assert.deepEqual(askResult({ text: answersJson([
      { id: 'plan', selected: ['Wait'] },
      { id: 'notes', selected: [], custom: 'Only the changelog' },
    ]) }), { kind: 'HEAD', text: '"Which release plan?" → Wait\n"Which notes go out?" → Only the changelog' });
  });

  test('a single choice and a multiple choice are each one line', () => {
    assert.deepEqual(askResult({ text: answersJson([{ id: 'plan', selected: ['Ship now'] }]) }),
      { kind: 'HEAD', text: '"Which release plan?" → Ship now' });
    assert.deepEqual(askResult({ text: answersJson([{ id: 'notes', selected: ['Changelog', 'Blog post'] }]) }),
      { kind: 'HEAD', text: '"Which notes go out?" → Changelog · Blog post' });
  });

  test('the answers are written in the order of the result, each paired with its question by id', () => {
    assert.deepEqual(askResult({ text: answersJson([
      { id: 'notes', selected: ['Blog post'] },
      { id: 'plan', selected: ['Wait'] },
    ]) }), { kind: 'HEAD', text: '"Which notes go out?" → Blog post\n"Which release plan?" → Wait' });
  });

  test('the label is the header when the question has one, else the question', () => {
    const args = JSON.stringify({ questions: [
      { id: 'plan', header: 'Plan', question: 'Which release plan?' },
      { id: 'notes', question: 'Which notes go out?' },
      { id: 'tone', header: '', question: 'Which tone?' },
    ] });
    assert.deepEqual(askResult({ args, text: answersJson([
      { id: 'plan', selected: ['Wait'] }, { id: 'notes', selected: ['Blog post'] }, { id: 'tone', selected: ['Dry'] },
    ]) }), { kind: 'HEAD', text: '"Plan" → Wait\n"Which notes go out?" → Blog post\n"Which tone?" → Dry' });
  });

  test('an answer whose question the input does not give is written as its answer alone', () => {
    const answers = answersJson([{ id: 'plan', selected: ['Wait'] }, { id: 'notes', selected: ['Blog post', 'Changelog'] }]);
    const only = (questions) => JSON.stringify({ questions });
    for (const [what, args] of [
      ['raw text that is no JSON', 'not json'],
      ['no questions field', JSON.stringify({})],
      ['questions that are no list', only('Which release plan?')],
      ['arguments that are no object', JSON.stringify(['plan'])],
      ['arguments that are null', 'null'],
      ['no id that matches', only([{ id: 'other', header: 'Other', question: 'Which other?' }])],
      ['questions that are no objects', only(['plan', null, 3])],
      ['an id that is no string', only([{ id: 7, question: 'Which release plan?' }])],
      ['a question that has no header and no question text', only([{ id: 'plan' }, { id: 'notes', header: 4, question: 5 }])],
    ]) {
      assert.deepEqual(askResult({ args, text: answers }), { kind: 'HEAD', text: 'Wait\nBlog post · Changelog' }, what);
    }
    // An answer with no id pairs with no question, one that has no id either included.
    assert.deepEqual(askResult({
      args: only([{ header: 'Plan', question: 'Which release plan?' }]), text: JSON.stringify({ answers: [{ selected: ['Wait'] }] }),
    }), { kind: 'HEAD', text: 'Wait' });
    // One answer labelled and the other not: each line is judged on its own.
    assert.deepEqual(askResult({
      args: only([{ id: 'plan', header: 'Plan' }]), text: answers,
    }), { kind: 'HEAD', text: '"Plan" → Wait\nBlog post · Changelog' });
  });

  test('an answer with no words writes no line, and a label alone is never a line', () => {
    assert.deepEqual(askResult({ text: answersJson([{ id: 'plan', selected: [] }, { id: 'notes', selected: ['Changelog'] }]) }),
      { kind: 'HEAD', text: '"Which notes go out?" → Changelog' });
    assert.deepEqual(askResult({ text: answersJson([{ id: 'plan', selected: [], custom: '' }]) }), ABSORB);
    assert.deepEqual(askResult({ text: answersJson([{ id: 'plan', selected: [' '] }]) }), ABSORB, 'words that are blank');
  });

  test('a line break inside a piece of an answer is folded, so an answer stays one line with its label', () => {
    assert.deepEqual(askResult({ text: answersJson([
      { id: 'plan', selected: ['Ship\nnow'], custom: 'line one\nline two\r\n\r\n   line three\n' },
      { id: 'notes', selected: ['Changelog'], custom: '\nfirst\u2028second' },
    ]) }), { kind: 'HEAD', text: '"Which release plan?" → Ship now · line one line two line three\n"Which notes go out?" → Changelog · first\u2028second' });
    // An answer with no readable question is folded the same way.
    assert.deepEqual(askResult({ args: 'not json', text: answersJson([{ id: 'plan', selected: [], custom: 'a\nb' }]) }),
      { kind: 'HEAD', text: 'a b' });
    const { text } = askResult({ text: answersJson([{ id: 'plan', selected: [], custom: 'x\ny\nz' }, { id: 'notes', selected: ['w'] }]) });
    assert.equal(text.split('\n').length, 2, 'one physical line per answer');
  });

  test('blank pieces are judged before anything is written: an answer of blank pieces is no answer, and a blank piece beside words is left out', () => {
    assert.deepEqual(askResult({ text: answersJson([{ id: 'plan', selected: [''], custom: ' ' }]) }), ABSORB);
    assert.deepEqual(askResult({ text: answersJson([{ id: 'plan', selected: ['', ' \n '], custom: '\n' }]) }), ABSORB);
    assert.deepEqual(askResult({ text: answersJson([{ id: 'plan', selected: ['', 'Ship now'], custom: ' ' }]) }),
      { kind: 'HEAD', text: '"Which release plan?" → Ship now' });
    assert.deepEqual(askResult({ text: answersJson([{ id: 'plan', selected: [''], custom: ' ' }, { id: 'notes', selected: ['Blog post'] }]) }),
      { kind: 'HEAD', text: '"Which notes go out?" → Blog post' });
  });

  test('when the labels would push an answer out of the stored words, every answer is written without its label', () => {
    const asked = [
      ['notes', '下个版本的发布说明应该写成什么样子，是只写变更日志，还是同时写博客文章和迁移指南，请给出你的想法'],
      ['tone', 'リリースノートの文体はどうしますか。丁寧な文体にするか、簡潔な箇条書きにするか、方針を教えてください'],
      ['owner', '这一轮发布完成以后，谁来负责跟进用户反馈、整理问题清单，并且把结论同步给所有相关的团队成员'],
      ['window', '发布窗口应该放在工作日白天还是周末的深夜，请综合考虑用户活跃时间、值班人员安排以及回滚所需要的时间'],
    ];
    const args = JSON.stringify({ questions: asked.map(([id, question]) => ({ id, question })) });
    const custom = ['只写日志', '簡潔に', '小李', '周末深夜'];
    const answers = asked.map(([id], at) => ({ id, selected: [], custom: custom[at] }));
    const labelled = asked.map(([, question], at) => `${cueText(question, SLOT_CUE_CHARS)} → ${custom[at]}`).join('\n');
    assert.ok(storedUText(labelled).uText.length < labelled.length, 'fixture self-proof: the labelled head is cut when stored');
    assert.ok(!storedUText(labelled).uText.includes(custom[3]), 'fixture self-proof: the last answer is the one lost');
    const result = askResult({ args, text: answersJson(answers) });
    assert.deepEqual(result, { kind: 'HEAD', text: custom.join('\n') });
    assert.equal(storedUText(result.text).uText, result.text, 'no answer is lost');
    // Labels that fit stay.
    assert.deepEqual(askResult({ args, text: answersJson(answers.slice(0, 3)) }), { kind: 'HEAD', text: labelled.split('\n').slice(0, 3).join('\n') });
  });

  test('a long label is cut to the cue width, so the answer is whole in the words a record stores', () => {
    const long = `${'Where should the release notes for the next version go? '.repeat(200)}END-OF-LABEL`;
    const answer = 'ANSWER-STAYS-WHOLE';
    const stored = (text) => storedUText(text).uText;
    for (const [what, question] of [
      ['a header', { id: 'plan', header: long, question: 'Which release plan?' }],
      ['a question with no header', { id: 'plan', question: long }],
    ]) {
      const args = JSON.stringify({ questions: [question, { id: 'notes', header: long, question: long }] });
      const result = askResult({ args, text: answersJson([
        { id: 'plan', selected: [answer] }, { id: 'notes', selected: ['SECOND-ANSWER'] },
      ]) });
      assert.equal(result.kind, 'HEAD', what);
      assert.equal(result.text, `${cueText(long, SLOT_CUE_CHARS)} → ${answer}\n${cueText(long, SLOT_CUE_CHARS)} → SECOND-ANSWER`, what);
      assert.ok(result.text.length < 4 * SLOT_CUE_CHARS, what);
      assert.equal(stored(result.text), result.text, `${what}: nothing of the words is cut`);
    }
  });

  test('an errored ask is absorbed', () => {
    const aborted = askAborted();
    assert.deepEqual(askRule(askLineOf(aborted)), ABSORB);
    // The abort's text holds no answer either; an error whose text holds one absorbs on the error alone.
    const errored = answersJson([{ id: 'plan', selected: ['Ship now'] }]);
    assert.deepEqual(askResult({ text: errored, isError: true }), ABSORB);
    const turns = turnsOf(aborted);
    assert.deepEqual(turns.map(t => t.cleanedU), ['Help me pick a release plan.']);
    // A labelled question changes none of it: the judgement comes before any writing of a label.
    const labelled = JSON.stringify({ questions: [{ id: 'plan', header: 'Plan', question: 'Which release plan?' }] });
    assert.deepEqual(askResult({ args: labelled, text: errored, isError: true }), ABSORB);
  });

  test('an empty answer set is absorbed', () => {
    assert.deepEqual(askRule(askLineOf(askEmptyAnswer())), ABSORB);
    assert.deepEqual(askResult({ text: answersJson([]) }), ABSORB);
    const labelled = JSON.stringify({ questions: [{ id: 'plan', header: 'Plan', question: 'Which release plan?' }] });
    assert.deepEqual(askResult({ args: labelled, text: answersJson([{ id: 'plan', selected: [] }]) }), ABSORB);
    assert.deepEqual(turnsOf(askEmptyAnswer()).map(t => t.cleanedU), ['Help me pick a release plan.']);
  });

  test('an unparseable answer is absorbed', () => {
    const cut = answersJson([{ id: 'plan', selected: [], custom: 'Ship after the freeze' }]).slice(0, -1);
    for (const text of [cut, 'The answer was stored elsewhere.']) {
      assert.deepEqual(askResult({ text }), ABSORB, text);
    }
    const labelled = JSON.stringify({ questions: [{ id: 'plan', header: 'Plan', question: 'Which release plan?' }] });
    assert.deepEqual(askResult({ args: labelled, text: cut }), ABSORB);
  });

  test('a malformed answer absorbs the whole result, a well-formed answer beside it included', () => {
    const good = { id: 'plan', selected: ['Ship now'] };
    for (const bad of [
      { id: 'notes', selected: ['Changelog', 1] },
      { id: 'notes', selected: ['Changelog'], custom: 3 },
    ]) {
      assert.deepEqual(askResult({ text: answersJson([good, bad]) }), ABSORB, JSON.stringify(bad));
    }
    assert.deepEqual(askResult({ text: JSON.stringify({ answers: 'Ship now' }) }), ABSORB);
    assert.deepEqual(askResult({ text: JSON.stringify({ answers: { id: 'plan', selected: ['Ship now'] } }) }), ABSORB);
  });

  test('a question with no paired result absorbs', () => {
    const line = askLineOf(sessionLog([
      userMessage({ text: 'Help me pick a release plan.' }),
      assistantMessage({ toolCalls: [{ id: 'call_ask', name: 'ask_user_question', arguments: ASK_ARGUMENTS }] }),
    ]));
    assert.equal(line.tool.result, null);
    assert.deepEqual(askRule(line), ABSORB);
  });

  test('the Ask rule passes on an unfamiliar tool and on every visible line', () => {
    const bashLine = askLineOf(sessionLog([
      userMessage({ text: 'List the files.' }),
      assistantMessage({ toolCalls: [{ id: 'call_bash', name: 'bash', arguments: JSON.stringify({ command: 'ls' }) }] }),
      toolResult({ callId: 'call_bash', text: answersJson([{ id: 'plan', selected: ['Ship now'] }]) }),
    ]));
    assert.deepEqual(askRule(bashLine), PASS);
    assert.deepEqual(askRule({ kind: 'visible', message: { role: 'human', text: 'hi' } }), PASS);
  });
});

// ── Arriving messages ──────────────────────────────────────────────────────────

describe('an arriving message in the turn', () => {
  test('is a line of the turn it arrives in: it heads no turn and ends none', () => {
    const events = sessionLog([
      userMessage({ text: 'Run the checks.' }),
      userMessage({ text: 'The subagent reported two failures.', kind: 'subagent-report' }),
      assistantMessage({ text: 'Fixing them.' }),
      userMessage({ text: 'The subagent reported a third failure.', kind: 'subagent-report' }),
    ]);
    const turns = turnsOf(events);
    assert.deepEqual(turns.map(t => t.cleanedU), ['Run the checks.']);
    assert.deepEqual(turns[0].lines.map(line => line.message.role), ['human', 'harness', 'assistant', 'harness']);
  });
});

// ── The bound Dialogue Adapter ─────────────────────────────────────────────────

describe('the DSH Dialogue Adapter', () => {
  test('a provider call id reused across steps pairs each use with its own result', () => {
    const events = reusedCallIdAcrossSteps();
    const tools = linesOf(events).filter(l => l.kind === 'tool');
    const results = events.filter(e => e.type === 'tool/result');
    assert.equal(tools.length, 2);
    assert.notEqual(tools[0].tool.result, tools[1].tool.result);
    assert.deepEqual(tools.map(l => l.tool.result), results.map(e => e.data.message.content[0].text));
    assert.deepEqual(tools.map(l => l.tool.resultSourceOrdinal), results.map(e => e.seq));
  });

  test('project resolves no native target and attaches no key', () => {
    // A tool input that counts its reads: resolving a target (the step that would reach a disk) opens it.
    let reads = 0;
    const observations = reduceDshSnapshot(reusedCallIdAcrossSteps()).observations;
    for (const use of observations.filter(o => o.type === 'tool-use')) {
      use.input = { get file_path() { reads += 1; return 'src/a.js'; } };
    }
    const [first] = observations.filter(o => o.type === 'tool-use');
    assert.equal(first.input.file_path, 'src/a.js');
    assert.equal(reads, 1, 'fixture self-proof: reading the input is counted');
    reads = 0;
    const pairs = projection.project(observations).folds.flatMap(f => f.toolPairs);
    assert.equal(reads, 0);
    assert.deepEqual(pairs.map(p => p.resourceKeys), [[], []]);
  });
});
