// test/history-grep.test.js — the row-level hit engine of `history_grep`: which literals one row of the projected
// log holds, where the first of them sits, and the literal fold the tools share. The pure cases hand the engine
// row entities as `enumerateDialogueEntities` lists them; one case per host drives the real projection over
// synthetic rows, so the entities the engine sees are the ones the projection gives.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { enumerateDialogueEntities, projectDialogue } from '../lib/dialogue-fold.js';
import { distinctLiterals, foldAscii, queryLiteralsOf, rowHitsOf } from '../lib/history-grep.js';
import { isWithinRowCap } from '../lib/history-render.js';
import { HISTORY_QUERY_LITERALS } from '../lib/turn-history-budget.js';
import { reduceDshSnapshot } from '../lib/harness/dsh/transcript-observation.js';
import {
  assistantMessage, loadMessage, sessionLog, toolCall, toolResult as dshToolResult, userMessage as dshUserMessage,
} from './helpers/dsh-events.js';
import {
  assistantObservation, assistantToolUse, chain, observationsOf, skillPayloadRow, toolResult, ts, userMessage,
} from './helpers/transcript-fixtures.js';

// One entity as `enumerateDialogueEntities` lists it, with only the fields the engine may read.
const body = (sourceOrdinal, role, text) => ({ kind: 'body', role, sourceOrdinal, message: { role, text }, tool: null });
const call = (sourceOrdinal, tool) => ({ kind: 'call', role: 'assistant', sourceOrdinal, message: null, tool });
const result = (sourceOrdinal, tool) => ({ kind: 'result', role: 'assistant', sourceOrdinal, message: null, tool });
const pair = (name, input, resultValue) => ({ name, input, result: resultValue });

const slice = (hit) => hit.text.slice(hit.at, hit.at + hit.length);
const shapeOf = hits => hits.map(({ ordinal, kind }) => [ordinal, kind]);

describe('what a literal matches', () => {
  test('ASCII case is not told apart, in either direction', () => {
    const hits = rowHitsOf([body(1, 'assistant', 'Open README.md'), body(2, 'assistant', 'open readme.MD')], ['ReadMe.md']);
    assert.deepEqual(shapeOf(hits), [[1, 'A'], [2, 'A']]);
  });

  test('non-ASCII case is told apart, and İ is not folded', () => {
    assert.deepEqual(rowHitsOf([body(1, 'assistant', 'école')], ['ÉCOLE']), []);
    assert.deepEqual(rowHitsOf([body(1, 'assistant', 'ÉCOLE')], ['école']), []);
    assert.deepEqual(rowHitsOf([body(1, 'assistant', 'İstanbul')], ['istanbul']), []);
    assert.deepEqual(rowHitsOf([body(1, 'assistant', 'istanbul')], ['İSTANBUL']), []);
    assert.equal(rowHitsOf([body(1, 'assistant', 'İstanbul')], ['İstanbul']).length, 1);
  });

  test('a literal is a substring: no word boundary is read', () => {
    const [hit] = rowHitsOf([body(1, 'assistant', 'the README is long')], ['eadm']);
    assert.equal(slice(hit), 'EADM');
  });

  test('whitespace and line breaks are matched as written', () => {
    assert.deepEqual(rowHitsOf([body(1, 'assistant', 'a b')], ['a  b']), []);
    assert.equal(rowHitsOf([body(1, 'assistant', 'a  b')], ['a  b']).length, 1);
    assert.deepEqual(rowHitsOf([body(1, 'assistant', 'a b')], ['a\nb']), []);
    assert.deepEqual(rowHitsOf([body(1, 'assistant', 'a\r\nb')], ['a\nb']), []);
    assert.equal(rowHitsOf([body(1, 'assistant', 'x a\nb y')], ['a\nb']).length, 1);
    assert.deepEqual(rowHitsOf([body(1, 'assistant', 'x\n\ny')], ['x\ny']), []);
  });

  test('a literal’s leading and trailing whitespace is part of it', () => {
    assert.deepEqual(rowHitsOf([body(1, 'assistant', 'needle')], [' needle']), []);
    assert.deepEqual(rowHitsOf([body(1, 'assistant', 'needle')], ['needle ']), []);
    assert.deepEqual(rowHitsOf([body(1, 'assistant', 'needle')], ['needle\n']), []);
    const [lead] = rowHitsOf([body(1, 'assistant', 'x needle')], [' needle']);
    assert.deepEqual([lead.at, lead.length], [1, 7]);
    const [trail] = rowHitsOf([body(1, 'assistant', 'needle \nz')], ['needle \n']);
    assert.deepEqual([trail.at, trail.length], [0, 8]);
  });

  test('foldAscii folds A–Z only and keeps the length', () => {
    assert.equal(foldAscii('AbZ İÉ'), 'abz İÉ');
    assert.equal(foldAscii('İ'.repeat(3)).length, 3);
  });
});

describe('where the match sits', () => {
  test('at and length cut out the original text, whatever the case folded', () => {
    const [hit] = rowHitsOf([body(1, 'assistant', 'see the ReadMe.MD now')], ['readme.md']);
    assert.equal(slice(hit), 'ReadMe.MD');
    assert.equal(hit.at, 8);
    assert.equal(hit.length, 9);
  });

  test('an İ before the match leaves the offset on the original text', () => {
    const [hit] = rowHitsOf([body(1, 'assistant', 'İİ Foo')], ['foo']);
    assert.equal(slice(hit), 'Foo');
  });

  test('a whole astral-character literal is cut out whole', () => {
    const [hit] = rowHitsOf([body(1, 'assistant', 'a😀b')], ['😀']);
    assert.deepEqual([hit.at, hit.length], [1, 2]);
  });

  test('a match after an astral character is offset in UTF-16 units', () => {
    const [hit] = rowHitsOf([body(1, 'assistant', '😀 Foo')], ['foo']);
    assert.equal(hit.at, 3);
    assert.equal(slice(hit), 'Foo');
  });

  test('the text of a hit is the text the offsets index, unchanged', () => {
    const text = 'Mixed CASE text';
    assert.equal(rowHitsOf([body(1, 'human', text)], ['case'])[0].text, text);
  });
});

describe('one hit a row', () => {
  test('a body and a call on one row make one hit, and its kind is the body’s', () => {
    const hits = rowHitsOf([
      body(7, 'assistant', 'reading needle now'),
      call(7, pair('Read', { path: 'needle.js' })),
    ], ['needle']);
    assert.equal(hits.length, 1);
    assert.equal(hits[0].kind, 'A');
    assert.equal(hits[0].text, 'reading needle now');
  });

  test('the first entity holding any literal is the hit, not the one with the earlier or the listed-first match', () => {
    const [hit] = rowHitsOf([
      body(7, 'assistant', 'later zeta'),
      call(7, pair('Read', { path: 'alpha' })),
    ], ['alpha', 'zeta']);
    assert.equal(hit.kind, 'A');
    assert.equal(slice(hit), 'zeta');
  });

  test('inside one entity the earliest position wins', () => {
    const [hit] = rowHitsOf([body(1, 'assistant', 'x needle y NEEDLE z')], ['needle']);
    assert.equal(hit.at, 2);
  });

  test('inside one entity an earlier position beats an earlier literal', () => {
    const [hit] = rowHitsOf([body(1, 'assistant', 'aa then zz')], ['zz', 'aa']);
    assert.equal(slice(hit), 'aa');
  });

  test('at one position the literal listed first wins', () => {
    const [short] = rowHitsOf([body(1, 'assistant', 'abcd')], ['ab', 'abc']);
    assert.equal(short.length, 2);
    const [long] = rowHitsOf([body(1, 'assistant', 'abcd')], ['abc', 'ab']);
    assert.equal(long.length, 3);
  });

  test('a message’s body row and its result row hit on their own', () => {
    const hits = rowHitsOf([
      body(3, 'assistant', 'the needle is in a.js'),
      call(3, pair('Read', { path: 'a.js' }, 'file with needle')),
      result(4, pair('Read', { path: 'a.js' }, 'file with needle')),
    ], ['needle']);
    assert.deepEqual(shapeOf(hits), [[3, 'A'], [4, 'R']]);
  });

  test('rows with no hit are absent and the hits ascend by row', () => {
    const hits = rowHitsOf([
      body(2, 'human', 'x needle'),
      body(5, 'assistant', 'nothing'),
      body(9, 'assistant', 'needle'),
    ], ['needle']);
    assert.deepEqual(hits.map(hit => hit.ordinal), [2, 9]);
  });

  test('no literal and no entity give no hit', () => {
    assert.deepEqual(rowHitsOf([body(1, 'human', 'a')], []), []);
    assert.deepEqual(rowHitsOf([], ['a']), []);
  });
});

describe('the kind of a row', () => {
  test('U, H, A, C and R, one each', () => {
    const hits = rowHitsOf([
      body(1, 'human', 'needle'),
      body(2, 'harness', 'needle'),
      body(3, 'assistant', 'needle'),
      call(4, pair('needle', {})),
      result(5, pair('Read', {}, 'needle')),
    ], ['needle']);
    assert.deepEqual(shapeOf(hits), [[1, 'U'], [2, 'H'], [3, 'A'], [4, 'C'], [5, 'R']]);
  });
});

describe('a call and a result', () => {
  test('the name is searched', () => {
    const [hit] = rowHitsOf([call(1, pair('mcp__Playwright__click', { target: 'x' }))], ['playwright']);
    assert.equal(hit.kind, 'C');
    assert.equal(hit.text, 'mcp__Playwright__click');
    assert.equal(slice(hit), 'Playwright');
  });

  test('the input is searched as its stable JSON, keys sorted', () => {
    const [hit] = rowHitsOf([call(1, pair('Edit', { path: 'a.js', body: { z: 1, a: [2, 'q'] } }))], ['"a":[2,"q"],"z":1']);
    assert.equal(hit.text, '{"body":{"a":[2,"q"],"z":1},"path":"a.js"}');
    assert.equal(slice(hit), '"a":[2,"q"],"z":1');
  });

  test('the name comes before the input', () => {
    const [hit] = rowHitsOf([call(1, pair('needle_tool', { q: 'needle' }))], ['needle']);
    assert.equal(hit.text, 'needle_tool');
  });

  test('a call without an input or a string name does not throw and is searched on what it has', () => {
    assert.deepEqual(rowHitsOf([call(1, pair('Read', undefined)), call(2, pair(undefined, null))], ['null', 'undefined']), []);
    assert.equal(rowHitsOf([call(1, pair(undefined, { q: 'needle' }))], ['needle']).length, 1);
  });

  test('a result is searched as serializeResult writes it', () => {
    const joined = rowHitsOf([result(1, pair('Read', {}, [{ type: 'text', text: 'one' }, { type: 'text', text: 'two' }]))], ['one\ntwo']);
    assert.equal(joined.length, 1);
    const json = rowHitsOf([result(1, pair('Read', {}, [{ type: 'image', source: 'needle' }]))], ['"source":"needle"']);
    assert.equal(json[0].kind, 'R');
  });

  test('a result with no content is not searched', () => {
    assert.deepEqual(rowHitsOf([result(1, pair('Read', {}, null))], ['null']), []);
  });
});

describe('the literals of a row', () => {
  test('every literal any entity of the row holds, in the array’s order, not only the hit’s', () => {
    const hits = rowHitsOf([
      body(4, 'assistant', 'alpha here'),
      call(4, pair('Read', { path: 'beta.js' })),
      call(4, pair('Grep', { q: 'x' })),
      body(5, 'human', 'gamma'),
      result(6, pair('Read', {}, 'delta')),
    ], ['delta', 'beta', 'alpha', 'missing']);
    assert.deepEqual(hits.map(hit => [hit.ordinal, hit.literals]), [[4, ['beta', 'alpha']], [6, ['delta']]]);
  });

  test('a literal found on a result is counted on the result’s row alone', () => {
    const hits = rowHitsOf([
      body(1, 'assistant', 'alpha'),
      call(1, pair('Read', {})),
      result(2, pair('Read', {}, 'beta')),
    ], ['alpha', 'beta']);
    assert.deepEqual(hits.map(hit => hit.literals), [['alpha'], ['beta']]);
  });
});

describe('the literal fold', () => {
  test('literals equal once ASCII-folded are one, the first spelling kept', () => {
    assert.deepEqual(distinctLiterals(['Foo', 'bar', 'FOO', 'foo']), ['Foo', 'bar']);
    assert.deepEqual(distinctLiterals(['é', 'É']), ['é', 'É']);
  });

  test('a hit names a literal by its first spelling', () => {
    const [hit] = rowHitsOf([body(1, 'assistant', 'a foo b')], ['Foo', 'FOO', 'bar']);
    assert.deepEqual(hit.literals, ['Foo']);
    assert.equal(slice(hit), 'foo');
  });

  test('literals that fold to one are the single literal', () => {
    const [hit] = rowHitsOf([body(1, 'assistant', 'x FOO')], ['Foo', 'foo']);
    assert.deepEqual(hit.literals, ['Foo']);
    assert.equal(hit.at, 2);
  });

  test('the given array is not changed', () => {
    const literals = ['Foo', 'foo'];
    distinctLiterals(literals);
    rowHitsOf([body(1, 'assistant', 'foo')], literals);
    assert.deepEqual(literals, ['Foo', 'foo']);
  });
});

describe('through the projection', () => {
  const entitiesOfClaude = entries => enumerateDialogueEntities(projectDialogue(observationsOf(entries)).folds);
  const entitiesOfDsh = events => enumerateDialogueEntities(projectDialogue(reduceDshSnapshot(sessionLog(events)).observations).folds);

  test('Claude Code: a question, an answer with a call, the result and the closing text', () => {
    const entities = entitiesOfClaude(chain([
      userMessage({ uuid: 'u1', text: 'where is needle?', timestamp: ts(1) }),
      assistantToolUse({ uuid: 'a1', messageId: 'm1', toolUseId: 'toolu_1', name: 'Grep', input: { pattern: 'needle' }, text: 'searching needle', timestamp: ts(2) }),
      toolResult({ uuid: 'r1', toolUseId: 'toolu_1', content: 'a.js: needle', timestamp: ts(3) }),
      assistantObservation({ uuid: 'a2', messageId: 'm2', blocks: [{ type: 'text', text: 'found needle' }], timestamp: ts(4) }),
    ]));
    const hits = rowHitsOf(entities, ['needle']);
    assert.deepEqual(hits.map(hit => hit.kind), ['U', 'A', 'R', 'A']);
    assert.ok(hits.every(hit => slice(hit) === 'needle'));
    assert.deepEqual(hits.map(hit => hit.ordinal), [...hits.map(hit => hit.ordinal)].sort((a, b) => a - b));
  });

  test('Claude Code: a user text that opens no History Turn is searched', () => {
    const entities = entitiesOfClaude(chain([
      userMessage({ uuid: 'u1', text: 'start', timestamp: ts(1) }),
      assistantObservation({ uuid: 'a1', messageId: 'm1', blocks: [{ type: 'text', text: 'ok' }], timestamp: ts(2) }),
      userMessage({ uuid: 'u2', text: '[Request interrupted by user] needle', timestamp: ts(3) }),
    ]));
    const hits = rowHitsOf(entities, ['needle']);
    assert.deepEqual(hits.map(hit => hit.kind), ['U']);
  });

  test('Claude Code: a user text off a turn boundary is no entity and is not found', () => {
    const entities = entitiesOfClaude(chain([
      userMessage({ uuid: 'u1', text: 'start', timestamp: ts(1) }),
      assistantToolUse({ uuid: 'a1', messageId: 'm1', toolUseId: 'toolu_1', name: 'Skill', input: {}, timestamp: ts(2) }),
      toolResult({ uuid: 'r1', toolUseId: 'toolu_1', content: 'Launching skill', timestamp: ts(3) }),
      skillPayloadRow({ uuid: 's1', sourceToolUseID: 'toolu_1', text: 'payload needle', timestamp: ts(4) }),
    ]));
    assert.deepEqual(rowHitsOf(entities, ['needle']), []);
  });

  test('Claude Code: a thinking block is not found, and a result with no call is no entity', () => {
    const entities = entitiesOfClaude(chain([
      userMessage({ uuid: 'u1', text: 'start', timestamp: ts(1) }),
      assistantObservation({
        uuid: 'a1', messageId: 'm1', timestamp: ts(2),
        blocks: [{ type: 'thinking', thinking: 'needle in thought' }, { type: 'text', text: 'plain' }],
      }),
      toolResult({ uuid: 'r1', toolUseId: 'toolu_orphan', content: 'needle', timestamp: ts(3) }),
    ]));
    assert.deepEqual(rowHitsOf(entities, ['needle']), []);
  });

  test('DSH: a user message, a delivered message, a body with its call, and the result', () => {
    const entities = entitiesOfDsh([
      dshUserMessage({ text: 'find needle' }),
      dshUserMessage({ text: 'subagent saw needle', kind: 'subagent-report' }),
      assistantMessage({ text: 'looking for needle', toolCalls: [{ id: 'call_1', name: 'grep', arguments: '{"pattern":"needle"}' }] }),
      toolCall({ callId: 'call_1', name: 'grep', arguments: '{"pattern":"needle"}' }),
      dshToolResult({ callId: 'call_1', text: 'a.js: needle' }),
    ]);
    const hits = rowHitsOf(entities, ['needle']);
    assert.deepEqual(hits.map(hit => hit.kind), ['U', 'H', 'A', 'R']);
    assert.ok(hits.every(hit => slice(hit) === 'needle'));
  });

  test('DSH: a call with no body on its row is a C hit', () => {
    const entities = entitiesOfDsh([
      dshUserMessage({ text: 'go' }),
      assistantMessage({ toolCalls: [{ id: 'call_1', name: 'grep', arguments: '{"pattern":"needle"}' }] }),
    ]);
    assert.deepEqual(rowHitsOf(entities, ['needle']).map(hit => hit.kind), ['C']);
  });

  test('DSH: a load message is no entity: its call, its payload and the reads it carries are not found', () => {
    const entities = entitiesOfDsh([
      dshUserMessage({ text: 'go' }),
      loadMessage({ calls: [{ id: 'sw-load-1', name: 'load_handoff', arguments: '{}', text: 'handoff payload' }] }),
    ]);
    assert.deepEqual(entities.map(entity => entity.kind), ['body']);
    assert.deepEqual(rowHitsOf(entities, ['payload', 'load_handoff']), []);
  });
});

describe('the literals a query may carry', () => {
  const widest = (() => {
    let literal = 'x';
    while (isWithinRowCap(literal + 'x')) literal += 'x';
    return literal;
  })();

  test('one to HISTORY_QUERY_LITERALS non-blank strings pass, as the distinct literals they are', () => {
    assert.deepEqual(queryLiteralsOf(['a']), ['a']);
    assert.deepEqual(queryLiteralsOf(['Foo', 'bar', 'FOO']), ['Foo', 'bar']);
    const most = Array.from({ length: HISTORY_QUERY_LITERALS }, (_, i) => `lit${i}`);
    assert.deepEqual(queryLiteralsOf(most), most);
  });

  test('a string is the query of that one literal', () => {
    assert.deepEqual(queryLiteralsOf('Foo bar'), ['Foo bar']);
    assert.equal(queryLiteralsOf('   '), null);
    assert.equal(queryLiteralsOf(`${widest}x`), null);
  });

  test('none, more than the limit, and anything but a string or an array of strings are refused', () => {
    assert.equal(queryLiteralsOf([]), null);
    assert.equal(queryLiteralsOf(Array.from({ length: HISTORY_QUERY_LITERALS + 1 }, (_, i) => `lit${i}`)), null);
    for (const bad of [undefined, null, 3, {}, [1], ['a', null], [['a']]]) assert.equal(queryLiteralsOf(bad), null, JSON.stringify(bad));
  });

  test('the limit counts literals once folded', () => {
    const crowd = Array.from({ length: HISTORY_QUERY_LITERALS + 3 }, (_, i) => (i % 2 === 0 ? 'A' : 'a'));
    assert.deepEqual(queryLiteralsOf(crowd), ['A']);
  });

  test('a blank literal, whatever its whitespace, is refused, and a literal with whitespace inside or around text is not', () => {
    for (const blank of ['', ' ', '   ', '\n', '\t \r\n', '\u3000']) assert.equal(queryLiteralsOf(['ok', blank]), null, JSON.stringify(blank));
    assert.deepEqual(queryLiteralsOf([' a ', 'b\nc']), [' a ', 'b\nc']);
  });

  test('a literal that does not print whole on one row is refused, the widest that does is not', () => {
    assert.deepEqual(queryLiteralsOf([widest]), [widest]);
    assert.equal(queryLiteralsOf([`${widest}x`]), null);
    assert.equal(queryLiteralsOf(['ok', `${widest}x`]), null);
  });
});
