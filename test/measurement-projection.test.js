// Shared Measurement Projection: the Segment Telemetry sidecar, the pricing of the attribution facts the Surface Projection completes and
// the per-epoch state of the points, under the scope and capture labels a Harness Adapter hands in. The facts here are
// written by hand in the shapes `lib/surface-projection.js` states them, so no matching or pairing is under test.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';

import { createMeasurementProjection } from '../lib/measurement-projection.js';
import { SKILL_FRAMING_TOKENS } from '../lib/constants.js';

const near = (actual, expected, message = '') => assert.ok(Math.abs(actual - expected) < 1e-12, `${message} ${actual} ≈ ${expected}`.trim());

const CTP = { ascii: 4, cjk: 2 };
const SLOW_CTP = { ascii: 2, cjk: 0.5 };
const POLICIES = { 'fake-model': { ctp: CTP }, 'slow-model': { ctp: SLOW_CTP } };
const resolveModelPolicy = model => POLICIES[model] ?? { ctp: { ascii: 1, cjk: 1 } };

function makeProjection(overrides = {}) {
  return createMeasurementProjection({
    scope: 'fake-measurement-projection',
    context: { resolveModelPolicy },
    captureSources: { live: 'fake-live', replay: 'fake-replay' },
    isLoadHandoffTool: name => name.endsWith('load_handoff'),
    ...overrides,
  });
}

// The surface's answers at the position of an observation: whether a `tool-use` is the issue of its call, and the lines held at a usage, resource key to line keys.
const at = ({ issued = true, held = [] } = {}) => ({ issued: () => issued, heldAt: () => new Map(held) });

function toolUse({ toolUseId, messageId, path, name = 'FakeRead', input = { path } }) {
  return {
    type: 'tool-use', messageId, model: 'fake-model', cwd: null, toolUseId, name, input,
    sourceOrdinal: 1, sourceEntryId: `${messageId}:use`, timestamp: 1000, provenance: 'assistant',
  };
}

function toolResult({ toolUseId }) {
  return {
    type: 'tool-result', toolUseId, content: 'fake result', isError: false,
    sourceOrdinal: 2, sourceEntryId: `${toolUseId}:result`, timestamp: 2000, provenance: 'harness',
  };
}

// An entry of a record as the interpreter states it: 20 characters, five tokens at `CTP`.
const entry = (key, extra = {}) => ({ key, chars: 20, cjk: 0, ...extra });

// The completion fact of a call that read `path` whole, as the surface states it.
function completion({
  toolUseId, issuingStepId, path, model = 'fake-model', name = 'FakeRead', isError = false, effectsOnly = false, residual = null,
  effects = [{ access: 'read', impacts: [{ resourceKey: path, kind: 'replace-fragments', entries: [entry(1)] }] }],
  loadToken = null,
}) {
  return {
    kind: 'completion', at: 2, toolUseId, name, issuingStepId, model, isError, effectsOnly,
    resourceKeys: [path], record: { v: 1, effects, residual }, nonFile: null, loadToken,
  };
}

// What `at` and the fact of a call make of a use and its result: the records, in the order the application takes them.
function call(projection, { toolUseId, messageId, path, ...fact }) {
  const use = projection.project(toolUse({ toolUseId, messageId, path }), at());
  projection.project(toolResult({ toolUseId }), at());
  const completed = projection.projectFact(completion({ toolUseId, issuingStepId: messageId, path, ...fact }), at());
  return { records: [...use.records, ...completed.records], diagnostics: [...use.diagnostics, ...completed.diagnostics] };
}

function epochBoundary() {
  return {
    type: 'epoch-boundary', sourceOrdinal: 3, sourceEntryId: 'epoch', timestamp: 3000, provenance: 'harness',
  };
}

// One closed step in the Engine's frozen shape.
function closedStep(id, foldedSeq) {
  return {
    id,
    foldedSeq,
    timestamp: foldedSeq * 1000,
    usage: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4 },
  };
}

describe('shared Measurement Projection', () => {
  test('finishSegment stamps the live and replay capture sources it was given', () => {
    const closed = { segment: 1, steps: [closedStep('msg-a', 1)] };
    const projection = makeProjection();
    const stamped = captureMode => projection.finishSegment(closed, { captureMode }).artifact.captureSource;
    assert.equal(stamped('live'), 'fake-live');
    assert.equal(stamped('replay'), 'fake-replay');
  });

  test('an invariant message spells the scope with spaces', () => {
    const projection = makeProjection({ scope: 'x-y' });
    assert.throws(() => projection.project(null), { message: /^x y invariant: / });
    assert.throws(() => projection.projectFact(null), { message: /^x y invariant: / });
  });

  test('it is built with the one harness rule it needs, and refuses to be built without it', () => {
    assert.throws(() => makeProjection({ isLoadHandoffTool: undefined }), { message: /invariant: isLoadHandoffTool must be a function$/ });
  });

  test('a result observation states nothing: the call it completes is the fact the surface answers', () => {
    const projection = makeProjection();
    projection.project(toolUse({ toolUseId: 't1', messageId: 'msg-a', path: 'a.js' }), at());
    assert.deepEqual(projection.project(toolResult({ toolUseId: 't1' }), at()), { records: [], diagnostics: [] });
    assert.deepEqual(projection.project({ type: 'skill-payload', toolUseId: 't1', text: 'body', sourceOrdinal: 3 }, at()), { records: [], diagnostics: [] });
    assert.deepEqual(projection.project({ type: 'text', sourceOrdinal: 4 }, at()), { records: [], diagnostics: [] });
  });

  test('a main-call fact yields no record, and each usage step names the main call it belongs to, counted across epochs and segments', () => {
    const projection = makeProjection();
    const mainCall = { type: 'main-call', sourceOrdinal: 1 };
    const usage = id => ({
      type: 'usage', messageId: id, model: 'fake-model', timestamp: 1000, provenance: 'assistant', sourceOrdinal: 1,
      usage: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4 },
    });
    const ordinalOf = id => projection.project(usage(id)).records[0].mainCallOrdinal;

    assert.deepEqual(projection.project(mainCall), { records: [], diagnostics: [] });
    assert.equal(ordinalOf('msg-a'), 1);
    // The second main call reported no usage, as a withdrawn or a quiet one: it still counts.
    projection.project(mainCall);
    projection.project(mainCall);
    assert.equal(ordinalOf('msg-b'), 3);
    projection.project(epochBoundary());
    projection.project(mainCall);
    assert.equal(ordinalOf('msg-c'), 4, 'an epoch does not restart the count');
    projection.finishSegment({ segment: 1, steps: [closedStep('msg-c', 1)] }, { captureMode: 'live' });
    projection.project(mainCall);
    assert.equal(ordinalOf('msg-d'), 5, 'finishing a segment does not either');

    const other = makeProjection();
    other.project(mainCall);
    assert.equal(other.project(usage('msg-a')).records[0].mainCallOrdinal, 1, 'another Projection counts from its own start');
  });

  test('task-notification is not a shared observation type', () => {
    const notification = {
      type: 'task-notification', text: '<task-notification><task-id>abc</task-id></task-notification>',
      sourceOrdinal: 1, sourceEntryId: 'n1', timestamp: 1000, provenance: 'harness',
    };
    assert.throws(() => makeProjection().project(notification),
      { message: /invariant: unsupported observation type: task-notification$/ });
  });

  test('two Projections share no sidecar', () => {
    const first = makeProjection();
    const second = makeProjection();
    // Both instances close a segment naming both issuing steps, so a fact that crossed instances would
    // surface as a tool call on the other instance's row.
    const closed = { segment: 1, steps: [closedStep('msg-a', 1), closedStep('msg-b', 2)] };

    const firstRecords = call(first, { toolUseId: 't1', messageId: 'msg-a', path: 'a.js' }).records;
    call(second, { toolUseId: 't1', messageId: 'msg-b', path: 'b.js' });
    second.project(epochBoundary());
    assert.deepEqual(firstRecords.map(record => [record.type, record.impacts[0].resourceKey]), [['effect', 'a.js']]);
    const secondPayload = second.finishSegment(closed, { captureMode: 'live' }).artifact.payload;
    const firstPayload = first.finishSegment(closed, { captureMode: 'live' }).artifact.payload;

    assert.deepEqual(firstPayload.steps.map(step => [step.foldedSeq, step.toolCalls]), [[1, 1], [2, 0]]);
    assert.deepEqual(firstPayload.events.map(event => [event.foldedSeq, event.path]), [[1, 'a.js']]);
    assert.deepEqual(secondPayload.steps.map(step => [step.foldedSeq, step.toolCalls]), [[1, 0], [2, 1]]);
    assert.deepEqual(secondPayload.events.map(event => [event.foldedSeq, event.path]), [[2, 'b.js']]);
  });

  describe('what the surface says of a tool use', () => {
    const LOAD = 'mcp__plugin_session-watcher_session-watcher__load_handoff';
    const loadUse = (toolUseId, input) => toolUse({ toolUseId, messageId: 'msg-a', name: LOAD, input });
    const telemetryOf = projection => projection.finishSegment({ segment: 1, steps: [closedStep('msg-a', 1)] }, { captureMode: 'live' }).artifact.payload.steps[0];

    test('a use the surface took as the issue of its call counts as a tool call of its step, one it did not take counts as none', () => {
      const issued = makeProjection();
      issued.project(toolUse({ toolUseId: 't1', messageId: 'msg-a', path: 'a.js' }), at({ issued: true }));
      assert.equal(telemetryOf(issued).toolCalls, 1);
      const refused = makeProjection();
      assert.deepEqual(refused.project(toolUse({ toolUseId: 't1', messageId: 'msg-a', path: 'a.js' }), at({ issued: false })), { records: [], diagnostics: [] });
      assert.equal(telemetryOf(refused).toolCalls, 0, 'a use of a call already completed opens no telemetry');
    });

    test('the load token a load call gave in its input is its step\'s, a token a use that was refused gave is no one\'s, and a second token is a diagnostic', () => {
      const projection = makeProjection();
      assert.deepEqual(projection.project(loadUse('t1', { load_token: 'tk-first' }), at()).diagnostics, []);
      assert.deepEqual(projection.project(loadUse('t2', { load_token: 'tk-ignored' }), at({ issued: false })).diagnostics, []);
      const conflicting = projection.project(loadUse('t3', { load_token: 'tk-second' }), at());
      assert.deepEqual(conflicting.diagnostics.map(({ scope, code }) => [scope, code]), [['fake-measurement-projection', 'multiple_load_tokens']]);
      assert.equal(telemetryOf(projection).loadToken, 'tk-first');
      const other = makeProjection();
      other.project(toolUse({ toolUseId: 't1', messageId: 'msg-a', name: 'FakeRead', input: { load_token: 'not-a-load-tool' } }), at());
      assert.equal(telemetryOf(other).loadToken, null, 'only a call that loads a handoff gives one');
    });
  });

  describe('what a completion fact charges', () => {
    const typesOf = projected => projected.records.map(record => record.type);

    test('every entry is priced from its counts under the policy of the model that issued the call, whatever the policy of the model now', () => {
      const entries = [entry(1), { key: 2, chars: 7, cjk: 3 }];
      const effects = [{ access: 'read', impacts: [{ resourceKey: 'a.js', kind: 'merge-fragments', entries }] }];
      const priced = model => makeProjection().projectFact(completion({ toolUseId: 't1', issuingStepId: 'msg-a', path: 'a.js', model, effects }), at()).records[0];
      // 20 ASCII characters at 4 to the token, and 4 ASCII plus 3 CJK characters at 4 and 2.
      assert.deepEqual(priced('fake-model'), {
        type: 'effect', access: 'read', overheadTokens: 0, spentTokens: 5 + 1 + 1.5,
        impacts: [{ resourceKey: 'a.js', mutation: { kind: 'merge-fragments', fragments: [{ key: 1, tokens: 5 }, { key: 2, tokens: 2.5 }] } }],
      });
      assert.equal(priced('slow-model').impacts[0].mutation.fragments[0].tokens, 10, 'the same entry under the other model');
    });

    test('an entry that moved is held and not spent, and a vacated key is stated as vacated', () => {
      const effects = [{
        access: 'read',
        impacts: [{
          resourceKey: 'a.js',
          kind: 'merge-fragments',
          entries: [{ key: 2, chars: 0, cjk: 0 }, entry(3, { fp: 9, moved: true }), entry(4, { fp: 5 })],
        }],
      }];
      const [effect] = makeProjection().projectFact(completion({ toolUseId: 't1', issuingStepId: 'msg-a', path: 'a.js', effects }), at()).records;
      assert.deepEqual(effect.impacts[0].mutation.fragments, [{ key: 2, tokens: 0, vacate: true }, { key: 3, tokens: 5 }, { key: 4, tokens: 5 }]);
      assert.equal(effect.spentTokens, 5, 'only the entry the call sent is spend');
    });

    test('the residual is the weight the record fixed and the success of the result, and the call\'s name types its path events', () => {
      const residual = { groupKey: 'FakeRead', kind: 'tool', detail: 'd', weight: 7 };
      const failed = makeProjection().projectFact(completion({ toolUseId: 't1', issuingStepId: 'msg-a', path: 'a.js', residual, isError: true }), at());
      assert.deepEqual(typesOf(failed), ['effect', 'residual']);
      assert.deepEqual(failed.records[1], { type: 'residual', groupKey: 'FakeRead', weight: 7, hadError: true, meta: { kind: 'tool', detail: 'd' } });
      assert.equal(makeProjection().projectFact(completion({ toolUseId: 't1', issuingStepId: 'msg-a', path: 'a.js', residual }), at()).records[1].hadError, false);
      assert.deepEqual(typesOf(makeProjection().projectFact(completion({ toolUseId: 't1', issuingStepId: 'msg-a', path: 'a.js' }), at())), ['effect'], 'a record with no residual leaves none');
    });

    test('an effects-only completion keeps its effects and no residual, so what a seal replaced is no longer carried', () => {
      const residual = { groupKey: 'FakeRead', kind: 'tool', detail: '', weight: 7 };
      const projection = makeProjection();
      assert.deepEqual(typesOf(projection.projectFact(completion({ toolUseId: 't1', issuingStepId: 'msg-a', path: 'a.js', residual }), at())), ['effect', 'residual'],
        'control: the same completion charges both');
      const projected = projection.projectFact(completion({ toolUseId: 't2', issuingStepId: 'msg-a', path: 'a.js', residual, effectsOnly: true }), at());
      assert.deepEqual(typesOf(projected), ['effect']);
      assert.equal(projected.records[0].impacts[0].resourceKey, 'a.js');
    });

    test('a resource that is not a file holds its result whole, its framing charged on top; a failed result charges nothing', () => {
      const skill = { ...completion({ toolUseId: 't1', issuingStepId: 'msg-a', path: 'skill:tdd' }), record: null, nonFile: { resourceKey: 'skill:tdd', chars: 40, cjk: 0 } };
      assert.deepEqual(makeProjection().projectFact(skill, at()).records, [{
        type: 'effect', access: 'read', overheadTokens: SKILL_FRAMING_TOKENS, spentTokens: 10 + SKILL_FRAMING_TOKENS,
        impacts: [{ resourceKey: 'skill:tdd', mutation: { kind: 'replace-fragments', fragments: [{ key: 1, tokens: 10 }] } }],
      }]);
      assert.deepEqual(makeProjection().projectFact({ ...skill, nonFile: null, isError: true }, at()), { records: [], diagnostics: [] });
    });

    test('a skill payload restates the skill at its real size and buys nothing further, priced under the model that issued the call', () => {
      const payload = { kind: 'skill-payload', at: 3, toolUseId: 't1', model: 'slow-model', resourceKey: 'skill:tdd', chars: 8, cjk: 0 };
      assert.deepEqual(makeProjection().projectFact(payload, at()).records, [{
        type: 'effect', access: 'read', overheadTokens: SKILL_FRAMING_TOKENS, spentTokens: 0,
        impacts: [{ resourceKey: 'skill:tdd', mutation: { kind: 'replace-fragments', fragments: [{ key: 1, tokens: 4 }] } }],
      }]);
    });

    test('a fact of a kind this Projection does not read states nothing, and changes none of its state', () => {
      const projection = makeProjection({ valueFiles: () => assert.fail('nothing is touched') });
      assert.deepEqual(projection.projectFact({ kind: 'something-else', at: 4, resourceKeys: ['a.js'] }, at()), { records: [], diagnostics: [] });
      assert.deepEqual(projection.projectFact({ kind: 'something-else' }, at()), { records: [], diagnostics: [] });
      const stated = projection.project({
        type: 'usage', messageId: 'msg-a', model: 'fake-model', timestamp: 1000, sourceOrdinal: 5, usage: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4 },
      }, at());
      assert.deepEqual(stated.records.map(record => record.type), ['step'], 'no file was touched');
      assert.deepEqual(projection.finishSegment({ segment: 1, steps: [closedStep('msg-a', 1)] }, { captureMode: 'live' }).artifact.payload.events, []);
    });

    test('its telemetry is the call\'s step, its load token and its path events, merged where the fact is projected', () => {
      const projection = makeProjection();
      projection.projectFact(completion({ toolUseId: 't1', issuingStepId: 'msg-a', path: 'a.js', loadToken: 'tk-resolved' }), at());
      projection.projectFact(completion({
        toolUseId: 't2', issuingStepId: 'msg-a', path: 'b.js', name: 'FakeWrite',
        effects: [
          { access: 'write', impacts: [{ resourceKey: 'b.js', kind: 'merge-fragments', entries: [entry(1)] }] },
          { access: 'read', impacts: [{ resourceKey: 'b.js', kind: 'replace-fragments', entries: [entry(1)] }] },
        ],
      }), at());
      const { payload } = projection.finishSegment({ segment: 1, steps: [closedStep('msg-a', 1)] }, { captureMode: 'live' }).artifact;
      assert.deepEqual(payload.steps.map(step => [step.toolCalls, step.loadToken]), [[2, 'tk-resolved']]);
      assert.deepEqual(payload.events.map(({ path, rawPath, toolType, isFullRead }) => [path, rawPath, toolType, isFullRead]), [
        ['a.js', 'a.js', 'FakeRead', 1], ['b.js', 'b.js', 'FakeWrite', null], ['b.js', 'b.js', 'FakeWrite', 1],
      ]);
    });

    test('a prepared frame stages the telemetry of a fact for its commit and runs it in order, as it does an observation\'s', () => {
      const projection = makeProjection();
      const staged = [];
      const prepared = { ...at(), afterCommit: action => staged.push(action), defer: () => assert.fail('no estimate waits') };
      projection.projectFact(completion({ toolUseId: 't1', issuingStepId: 'msg-a', path: 'a.js' }), prepared);
      const closed = { segment: 1, steps: [closedStep('msg-a', 1)] };
      assert.equal(staged.length, 1);
      assert.equal(projection.finishSegment(closed, { captureMode: 'live' }).artifact.payload.steps[0].toolCalls, 0, 'nothing is merged before the commit');
      staged[0]([]);
      assert.equal(projection.finishSegment(closed, { captureMode: 'live' }).artifact.payload.steps[0].toolCalls, 1);
    });
  });

  describe('the expected recall share', () => {
    // A main call as the Source states it, the usage step of its own request, and what the request is as a recall: a fact stated after the request's own observations, as the Recall Projection places it (`lib/inner-seal/recall-projection.js`).
    const mainCall = seq => ({ type: 'main-call', sourceOrdinal: seq });
    const usage = (id, seq) => ({
      type: 'usage', messageId: id, model: 'fake-model', timestamp: 1000, provenance: 'assistant', sourceOrdinal: seq,
      usage: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4 },
    });
    const said = (seq, verdict, recall = null) => ({ kind: 'recall', seq, recall, verdict });
    // One request: its main call, its usage step unless `id` is null (a call that reported none), and the fact that states it where it has a verdict. The step it answers is read after the previous request was committed and before its own is.
    const request = (projection, seq, verdict, recall, { id = `m${seq}` } = {}) => {
      projection.project(mainCall(seq), at());
      const step = id === null ? undefined : projection.project(usage(id, seq), at()).records[0];
      if (verdict !== undefined) projection.projectFact(said(seq, verdict, recall), at());
      return step;
    };
    // The decay of one classified main call, from the half-life the contract names: a weight halves over 32 of them.
    const alpha = 1 - 2 ** (-1 / 32);

    test('a classified request moves the share the main call after it reads: pure counts 1, other 0, unknown is skipped, from the zero before the first, and no request reads its own', () => {
      const projection = makeProjection();
      const read = [
        request(projection, 1, 'pure'),
        request(projection, 2, 'other'),
        request(projection, 3, 'unknown'),
        request(projection, 4, 'pure'),
        request(projection, 5, 'other'),
      ].map(record => record.p);
      const afterFirst = alpha;
      const afterSecond = (1 - alpha) * afterFirst;
      const afterFourth = (1 - alpha) * afterSecond + alpha;
      assert.equal(read[0], undefined, 'the first request has no classified predecessor, and its own pure is read by none of its points');
      near(read[1], afterFirst);
      near(read[2], afterSecond);
      near(read[3], afterSecond, 'the unknown request leaves the share where it stood');
      near(read[4], afterFourth);
    });

    test('an unknown request before the first classified one leaves the share absent, and a request that classifies other first is read as a share of zero', () => {
      const projection = makeProjection();
      assert.equal(request(projection, 1, 'unknown').p, undefined);
      assert.equal(request(projection, 2, 'other').p, undefined, 'the request that classifies first has no estimate at its own point');
      assert.equal(request(projection, 3, 'pure').p, 0, 'zero is an estimate, not an absence');
    });

    test('the share advances on main calls, not on usage steps: a request that reported none, and a pure request whose bill is unknown, count as they are', () => {
      const projection = makeProjection();
      request(projection, 1, 'pure', { net: null }, { id: null });
      request(projection, 2, 'pure', null, { id: null });
      near(request(projection, 3, 'other').p, alpha + (1 - alpha) * alpha, 'two pure requests, neither with a usage or with a bill');
    });

    test('a Source that classifies no request states no share: nothing is carried until the first verdict, and a request with none moves nothing', () => {
      const projection = makeProjection();
      assert.equal(request(projection, 1).p, undefined);
      assert.equal(request(projection, 2, 'pure').p, undefined);
      near(request(projection, 3).p, alpha, 'a request with no verdict reads the share and leaves it');
      near(request(projection, 4, 'other').p, alpha);
    });

    test('a true epoch restarts the estimate and keeps the count of main calls; finishing a segment alone does not', () => {
      const projection = makeProjection();
      request(projection, 1, 'pure');
      projection.finishSegment({ segment: 1, steps: [closedStep('m1', 1)] }, { captureMode: 'live' });
      near(request(projection, 2, 'pure').p, alpha, 'finishing a segment is no epoch');
      projection.project(epochBoundary());
      const first = request(projection, 3, 'other');
      assert.equal(first.p, undefined, 'a new epoch has no classified request yet');
      assert.equal(first.mainCallOrdinal, 3, 'the count of main calls runs on');
      assert.equal(request(projection, 4, 'pure').p, 0);
    });

    test('two Projections hold two estimates', () => {
      const first = makeProjection();
      const second = makeProjection();
      request(first, 1, 'pure');
      assert.equal(request(second, 1, 'pure').p, undefined);
    });

    test('a request is committed once, as the last thing stated of it when the next main call opens: unknown, pure and then other counts one sample of other, and nothing is carried', () => {
      const projection = makeProjection();
      request(projection, 1, 'pure');
      projection.project(mainCall(2), at());
      projection.project(usage('m2', 2), at());
      for (const fact of [said(2, 'unknown', { net: null }), said(2, 'pure', { net: 7 }), said(2, 'other')]) projection.projectFact(fact, at());
      const next = request(projection, 3, 'other');

      near(next.p, (1 - alpha) * alpha, 'one sample, not one for each thing stated');
      assert.equal('recall' in next, false, 'the bill of a request that ended as no recall is none');
    });

    test('other and then pure counts one sample of pure and carries the bill the request ended with', () => {
      const projection = makeProjection();
      request(projection, 1, 'pure');
      projection.project(mainCall(2), at());
      for (const fact of [said(2, 'other'), said(2, 'pure', { net: 7 })]) projection.projectFact(fact, at());
      const next = request(projection, 3, 'other');

      near(next.p, (1 - alpha) * alpha + alpha);
      assert.deepEqual(next.recall, { priced: 1, net: 7 });
    });

    test('a request carries its bill on the step of the next one that has a usage, with the bills of the requests between that reported none; one with no bill carries none', () => {
      const projection = makeProjection();
      request(projection, 1, 'pure', { net: 3 }, { id: null });
      request(projection, 2, 'pure', { net: 4 }, { id: null });
      request(projection, 3, 'unknown', { net: null }, { id: null });
      const step = request(projection, 4, 'pure', { net: 5 });
      assert.deepEqual(step.recall, { priced: 2, net: 7 });
      assert.deepEqual(request(projection, 5, 'pure', { net: null }).recall, { priced: 1, net: 5 }, 'a request carries its bill on a later step than its own');
      assert.equal('recall' in request(projection, 6, 'other'), false);
    });

    test('a request still unknown when the next main call opens is skipped, and what is stated of it afterwards changes nothing: not the share, not the bill, not the facts of the requests after it', () => {
      const projection = makeProjection();
      request(projection, 1, 'pure');
      request(projection, 2, 'unknown', { net: null });
      const opened = request(projection, 3);
      near(opened.p, alpha, 'the unknown request counts no sample');
      assert.equal('recall' in opened, false);

      assert.deepEqual(projection.projectFact(said(2, 'pure', { net: 9 }), at()), { records: [], diagnostics: [] });
      assert.deepEqual(projection.projectFact(said(2, 'other'), at()), { records: [], diagnostics: [] });
      const later = request(projection, 4);
      near(later.p, alpha, 'the late fact of an old request rewrites nothing');
      assert.equal('recall' in later, false);
      const last = request(projection, 5);
      near(last.p, alpha, 'request 3 stated nothing: it is no sample');
    });

    test('the classification not yet committed goes with the epoch, as the estimate does: the bill of the last request of an epoch is carried by no step', () => {
      const projection = makeProjection();
      request(projection, 1, 'pure', { net: 5 });
      projection.project(epochBoundary());
      const first = request(projection, 2, 'other');
      assert.equal(first.p, undefined);
      assert.equal('recall' in first, false);
      const second = request(projection, 3, 'other');
      assert.equal(second.p, 0, 'the first classified request of the new epoch');
      assert.equal('recall' in second, false);
    });

    test('a rewind of the epoch takes the classification not yet committed and the estimate with it', () => {
      const projection = makeProjection();
      request(projection, 1, 'pure');
      request(projection, 2, 'pure', { net: 5 });
      projection.rewindEpoch();
      const first = request(projection, 3, 'other');
      assert.equal(first.p, undefined);
      assert.equal('recall' in first, false);
    });

    test('finishing a segment alone keeps the classification not yet committed, as it keeps the estimate', () => {
      const projection = makeProjection();
      request(projection, 1, 'pure', { net: 5 });
      projection.finishSegment({ segment: 1, steps: [closedStep('m1', 1)] }, { captureMode: 'live' });
      const next = request(projection, 2, 'other');
      near(next.p, alpha);
      assert.deepEqual(next.recall, { priced: 1, net: 5 });
    });

    test('a fact states no record, and one for a request that was never opened states nothing', () => {
      const projection = makeProjection();
      assert.deepEqual(projection.projectFact(said(1, 'pure', { net: 3 }), at()), { records: [], diagnostics: [] });
      assert.equal(request(projection, 2, 'other').p, undefined, 'the fact before any main call counted no sample');
      assert.equal(request(projection, 3, 'other').p, 0, 'and left only the sample of the request before it');
    });
  });
});

describe('a rewound epoch', () => {
  const mainCall = seq => ({ type: 'main-call', sourceOrdinal: seq });
  const said = (seq, verdict, recall = null) => ({ kind: 'recall', seq, recall, verdict });
  const usage = (id, seq) => ({
    type: 'usage', messageId: id, model: 'fake-model', timestamp: 1000, provenance: 'assistant', sourceOrdinal: seq,
    usage: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4 },
  });
  // Observations and the facts the surface completes or the Recall Projection states after them, in the order the application projects them.
  const run = (projection, items) => items.flatMap(item => (item.kind === undefined ? projection.project(item, at()) : projection.projectFact(item, at())).records);
  const stepsOf = records => records.filter(record => record.type === 'step');

  // A closed epoch whose last main call is a pure request with a bill that no main call opened behind: the epoch ends with it uncommitted.
  const CLOSED = [mainCall(1), usage('c1', 1), said(1, 'pure'), mainCall(2), usage('c2', 2), said(2, 'other'), mainCall(3), said(3, 'pure', { net: 3 })];
  // The epoch after it: three main calls, the first of which reads, whose first request is pure with a bill.
  const OPEN = [
    mainCall(4), toolUse({ toolUseId: 't1', messageId: 'o1', path: 'a.js' }), toolResult({ toolUseId: 't1' }),
    completion({ toolUseId: 't1', issuingStepId: 'o1', path: 'a.js' }), usage('o1', 4), said(4, 'pure', { net: 3 }),
    mainCall(5), usage('o2', 5), said(5, 'other'),
    mainCall(6), usage('o3', 6),
  ];

  // What a pass states, the count of main calls read as the distance from the pass's first step and the bill owed ahead of the
  // epoch left to the first step, whose frame the position reads neither of.
  function readsOf(records) {
    const first = stepsOf(records)[0];
    return records.map((record) => {
      if (record.type !== 'step') return record;
      const { mainCallOrdinal, recall, ...rest } = record;
      return { ...rest, ordinalFrom: mainCallOrdinal - first.mainCallOrdinal, ...(record === first || recall === undefined ? {} : { recall }) };
    });
  }

  test('the epoch taken again states what it stated the first time: its reads, its estimate, the bills of its calls and the distance between its main calls', () => {
    const projection = makeProjection();
    run(projection, CLOSED);
    projection.project(epochBoundary(), at());
    const first = run(projection, OPEN);
    projection.rewindEpoch();
    const second = run(projection, OPEN);

    assert.deepEqual(readsOf(second), readsOf(first));
    assert.deepEqual(stepsOf(first).map(record => record.mainCallOrdinal), [4, 5, 6], 'control: the first pass counted on from the closed epoch');
    assert.equal('recall' in stepsOf(first)[0], false, 'control: the bill the closed epoch ended on rode no step');
    assert.deepEqual(stepsOf(first)[1].recall, { priced: 1, net: 3 }, 'control: the bill of a request rides the step after it');
    assert.ok(first.some(record => record.type === 'effect'), 'control: the read charged its resource');
    assert.ok(stepsOf(second)[1].p > 0, 'the estimate the first request moved is read by the second');
  });

  test('an epoch that no boundary opened is taken again as a Projection that has taken nothing takes it', () => {
    const projection = makeProjection();
    const first = run(projection, [...CLOSED, ...OPEN]);
    projection.rewindEpoch();
    assert.deepEqual(readsOf(run(projection, [...CLOSED, ...OPEN])), readsOf(first));
  });

  test('the Segment Telemetry of the epoch is collected once: a rewound epoch closes with the facts of one pass', () => {
    const closing = { segment: 1, steps: [closedStep('o1', 1), closedStep('o2', 2)] };
    const once = makeProjection();
    run(once, CLOSED);
    once.project(epochBoundary(), at());
    run(once, OPEN);
    const rewound = makeProjection();
    run(rewound, CLOSED);
    rewound.project(epochBoundary(), at());
    run(rewound, OPEN);
    rewound.rewindEpoch();
    run(rewound, OPEN);

    const payloadOf = projection => projection.finishSegment(closing, { captureMode: 'live' }).artifact.payload;
    assert.deepEqual(payloadOf(rewound), payloadOf(once));
    assert.equal(payloadOf(once).events.length, 0, 'control: the first finish took the facts of the epoch');
  });

  test('the files the epoch touched since its last usage are not carried into the rewound epoch', () => {
    // The surface holds a.js at every usage, so a usage that finds it touched asks for its lines: what is asked says what was carried.
    const held = at({ held: [['a.js', [1]]] });
    const over = (projection, items) => items.flatMap(item => (item.kind === undefined ? projection.project(item, held) : projection.projectFact(item, held)).records);
    const touch = [toolUse({ toolUseId: 't1', messageId: 'o1', path: 'a.js' }), completion({ toolUseId: 't1', issuingStepId: 'o1', path: 'a.js' })];
    const asking = () => {
      const asked = [];
      return { asked, projection: makeProjection({ valueFiles: ({ resources }) => { asked.push(resources); return []; } }) };
    };

    const control = asking();
    over(control.projection, [...CLOSED, ...touch, mainCall(4), usage('o1', 4)]);
    assert.deepEqual(control.asked, [[{ resourceKey: 'a.js', lines: [1] }]], 'control: a usage that follows the read asks for the lines of the file it touched');

    const rewound = asking();
    over(rewound.projection, [...CLOSED]);
    rewound.projection.project(epochBoundary(), held);
    over(rewound.projection, touch);
    rewound.projection.rewindEpoch();
    over(rewound.projection, [mainCall(4), usage('o1', 4)]);
    assert.deepEqual(rewound.asked, [], 'the read of the first pass is gone with it');
  });
});

describe('per-point file values', () => {
  const CTP_A = { ascii: 4, cjk: 2 };
  const CTP_B = { ascii: 2, cjk: 0.5 };
  const POLICIES_BY_MODEL = { 'model-a': { ctp: CTP_A }, 'model-b': { ctp: CTP_B } };
  const policyOf = model => ({ ctp: POLICIES_BY_MODEL[model]?.ctp ?? { ascii: 1, cjk: 1 } });
  // The lines the surface holds at a usage: each file the cases read, and a skill (which no estimate asks about).
  const HELD = [['a.js', [1, 2]], ['b.js', [3]], ['/repo/a.js', [1]], ['skill:react.js', [1]]];

  // A `valueFiles` that records its calls and values each key at the number of calls made so far, so a value says
  // which call produced it.
  function recordingValueFiles({ answer } = {}) {
    const calls = [];
    const valueFiles = (args) => {
      calls.push(args);
      return answer ? answer(args) : args.resources.map(({ resourceKey }) => ({
        resourceKey, R: calls.length, S: calls.length, B: calls.length, A: calls.length,
      }));
    };
    return { calls, valueFiles };
  }

  const projectionWith = (valueFiles, extra = {}) => makeProjection({
    context: { resolveModelPolicy: policyOf }, valueFiles, ...extra,
  });
  const usage = (id, model = 'model-a') => ({
    type: 'usage', messageId: id, model, timestamp: 1000, provenance: 'assistant', sourceOrdinal: 1,
    usage: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4 },
  });
  const state = (projection, observation, held = HELD) => projection.project(observation, at({ held }));
  const read = (projection, toolUseId, path, messageId = 'msg-a') => call(projection, { toolUseId, messageId, path, model: 'model-a' });
  const typesOf = projected => projected.records.map(record => record.type);
  const keysOf = resources => resources.map(({ resourceKey }) => resourceKey);

  test('a new usage is preceded by the values of the files the effects since the last one touched, in the Engine\'s shape', () => {
    const { calls, valueFiles } = recordingValueFiles();
    const projection = projectionWith(valueFiles);
    read(projection, 't1', 'a.js');
    read(projection, 't2', 'b.js');
    read(projection, 't3', 'a.js');
    const projected = state(projection, usage('msg-a'));

    assert.deepEqual(typesOf(projected), ['file-values', 'step']);
    assert.deepEqual(projected.records[0], {
      type: 'file-values', values: [{ resourceKey: 'a.js', R: 1, S: 1, B: 1, A: 1 }, { resourceKey: 'b.js', R: 1, S: 1, B: 1, A: 1 }],
    });
    assert.equal(calls.length, 1);
    assert.deepEqual(keysOf(calls[0].resources), ['a.js', 'b.js']);
    assert.equal(calls[0].ctp, CTP_A);
  });

  test('the values are asked over the lines the surface held at the usage, a file held with no line included, and a file it holds no entry of is not asked', () => {
    const { calls, valueFiles } = recordingValueFiles();
    const projection = projectionWith(valueFiles);
    read(projection, 't1', 'a.js');
    read(projection, 't2', 'b.js');
    read(projection, 't3', 'c.js');
    const projected = state(projection, usage('msg-a'), [['a.js', [2, 5]], ['b.js', []]]);
    assert.deepEqual(calls[0].resources, [{ resourceKey: 'a.js', lines: [2, 5] }, { resourceKey: 'b.js', lines: [] }]);
    assert.deepEqual(projected.records[0].values.map(({ resourceKey }) => resourceKey), ['a.js', 'b.js'], 'c.js has no entry');
  });

  test('a point whose touched files all have their readings asks the surface for no line, and one that lacks a reading asks for the lines of that file alone', () => {
    const readings = new Map();
    const held = [];
    const counting = () => ({ issued: () => true, heldAt: () => { held.push('asked'); return new Map(HELD); } });
    const first = recordingValueFiles();
    const firstPass = projectionWith(first.valueFiles, { readings });
    read(firstPass, 't1', 'a.js');
    firstPass.project(usage('msg-a'), counting());
    assert.deepEqual([held.length, first.calls.length], [1, 1], 'control: a file with no reading is asked for, over the lines the surface held');

    // A Projection built over the same readings takes the reading of the same effect again, and the disk is not read for it.
    const again = recordingValueFiles();
    const rebuilt = projectionWith(again.valueFiles, { readings });
    read(rebuilt, 't1', 'a.js');
    const cached = rebuilt.project(usage('msg-a'), counting());
    assert.equal(held.length, 1, 'no file lacks a reading, so the held lines are not read');
    assert.deepEqual(again.calls, []);
    assert.deepEqual(cached.records[0], { type: 'file-values', values: [{ resourceKey: 'a.js', R: 1, S: 1, B: 1, A: 1 }] });

    read(rebuilt, 't1', 'a.js');
    read(rebuilt, 't2', 'b.js');
    const mixed = rebuilt.project(usage('msg-b'), counting());
    assert.equal(held.length, 2);
    assert.deepEqual(again.calls.map(each => each.resources), [[{ resourceKey: 'b.js', lines: [3] }]]);
    assert.deepEqual(mixed.records[0].values.map(({ resourceKey }) => resourceKey), ['a.js', 'b.js']);
  });

  test('a usage with no file touched since the last one, or a Projection with no valueFiles, states nothing', () => {
    const { calls, valueFiles } = recordingValueFiles();
    const projection = projectionWith(valueFiles);
    assert.deepEqual(typesOf(state(projection, usage('msg-a'))), ['step']);
    read(projection, 't1', 'a.js');
    state(projection, usage('msg-b'));
    assert.deepEqual(typesOf(state(projection, usage('msg-c'))), ['step'], 'the touched set was emptied by msg-b');
    assert.equal(calls.length, 1);

    const bare = makeProjection({ context: { resolveModelPolicy: policyOf } });
    read(bare, 't1', 'a.js');
    assert.deepEqual(typesOf(state(bare, usage('msg-a'))), ['step']);
  });

  test('a valueFiles answer with no entry states no record, and a surface that holds none of the files asks nothing', () => {
    const projection = projectionWith(recordingValueFiles({ answer: () => [] }).valueFiles);
    read(projection, 't1', 'a.js');
    assert.deepEqual(typesOf(state(projection, usage('msg-a'))), ['step']);

    const { calls, valueFiles } = recordingValueFiles();
    const bare = projectionWith(valueFiles);
    read(bare, 't1', 'a.js');
    assert.deepEqual(typesOf(state(bare, usage('msg-a'), [])), ['step']);
    assert.deepEqual(calls, []);
  });

  test('the files of an effects-only result count as touched', () => {
    const { calls, valueFiles } = recordingValueFiles();
    const projection = projectionWith(valueFiles);
    projection.project(toolUse({ toolUseId: 't1', messageId: 'msg-a', path: 'a.js' }), at());
    projection.projectFact(completion({ toolUseId: 't1', issuingStepId: 'msg-a', path: 'a.js', effectsOnly: true }), at());
    state(projection, usage('msg-a'));
    assert.deepEqual(calls.map(each => keysOf(each.resources)), [['a.js']]);
  });

  test('a revision of a usage states nothing and does not empty the touched set', () => {
    const { calls, valueFiles } = recordingValueFiles();
    const projection = projectionWith(valueFiles);
    state(projection, usage('msg-a'));
    read(projection, 't1', 'a.js');
    assert.deepEqual(typesOf(state(projection, usage('msg-a'))), ['step'], 'the same messageId again is a revision');
    assert.equal(calls.length, 0);
    assert.deepEqual(typesOf(state(projection, usage('msg-b'))), ['file-values', 'step']);
    assert.deepEqual(calls.map(each => keysOf(each.resources)), [['a.js']]);
  });

  test('a usage whose stock is zero is a new usage like any other: the Engine, not the Projection, holds its values for the next frame', () => {
    const { valueFiles } = recordingValueFiles();
    const projection = projectionWith(valueFiles);
    read(projection, 't1', 'a.js');
    const empty = { ...usage('msg-a'), usage: { input: 0, output: 2, cacheRead: 0, cacheWrite: 0 } };
    assert.deepEqual(typesOf(state(projection, empty)), ['file-values', 'step']);
  });

  test('the model of the epoch\'s first new usage prices every point of the epoch, a first usage that touched nothing included', () => {
    const { calls, valueFiles } = recordingValueFiles();
    const resolved = [];
    // What a call is priced under is resolved at its fact, from the model of the call; the policy of a point is resolved at its usage.
    const projection = makeProjection({
      context: { resolveModelPolicy: (model) => { if (model !== 'model-a') resolved.push(model); return policyOf(model); } },
      valueFiles,
    });
    state(projection, usage('msg-a', 'model-a'));
    read(projection, 't1', 'a.js');
    state(projection, usage('msg-b', 'model-b'));
    read(projection, 't2', 'b.js');
    state(projection, usage('msg-c', 'model-b'));
    assert.deepEqual(calls.map(each => each.ctp), [CTP_A, CTP_A]);
    assert.deepEqual(resolved, [], 'the policy of the points is resolved once, at the first new usage, which is that of model-a');
  });

  test('an epoch boundary empties the touched set, the usage ids and the epoch model', () => {
    const { calls, valueFiles } = recordingValueFiles();
    const projection = projectionWith(valueFiles);
    state(projection, usage('msg-a', 'model-a'));
    read(projection, 't1', 'a.js');
    projection.project(epochBoundary(), at());
    assert.deepEqual(typesOf(state(projection, usage('msg-a', 'model-b'))), ['step'], 'nothing is touched in the new epoch, and the id is new again');
    read(projection, 't2', 'b.js', 'msg-b');
    state(projection, usage('msg-b', 'model-b'));
    assert.deepEqual(calls.map(each => [keysOf(each.resources), each.ctp]), [[['b.js'], CTP_B]]);
  });

  test('finishSegment empties them as well', () => {
    const { calls, valueFiles } = recordingValueFiles();
    const projection = projectionWith(valueFiles);
    state(projection, usage('msg-a', 'model-a'));
    read(projection, 't1', 'a.js');
    projection.finishSegment({ segment: 1, steps: [closedStep('msg-a', 1)] }, { captureMode: 'live' });
    state(projection, usage('msg-a', 'model-b'));
    read(projection, 't2', 'b.js', 'msg-b');
    state(projection, usage('msg-b', 'model-b'));
    assert.deepEqual(calls.map(each => [keysOf(each.resources), each.ctp]), [[['b.js'], CTP_B]]);
  });

  test('a resource the effects touch warms its grammar when it is a file, and a Skill whose name ends like one asks for none', () => {
    const warmed = [];
    const lazyValues = { warm: key => warmed.push(key), prepare: () => ({ wait: null, settle: () => [] }) };
    const projection = projectionWith(() => [], { lazyValues });
    read(projection, 't1', '/repo/a.js');
    read(projection, 't2', 'skill:react.js');
    assert.deepEqual(warmed, ['/repo/a.js']);
  });

  test('a Skill the effects touched is no file to value: a point after a skill load alone asks the surface for no line, and with a file beside it the lines asked are the file\'s', () => {
    const asked = [];
    // What a surface answers at a usage is files alone: a Skill's text is no line of the scratch.
    const surface = () => ({ issued: () => true, heldAt: () => { asked.push('asked'); return new Map(HELD.filter(([key]) => !key.startsWith('skill:'))); } });
    const { calls, valueFiles } = recordingValueFiles();
    const skillOnly = projectionWith(valueFiles);
    read(skillOnly, 't1', 'skill:react.js');
    const stated = skillOnly.project(usage('msg-a'), surface());
    assert.deepEqual(asked, [], 'a skill has no line to value, so no held set is read for it');
    assert.deepEqual(typesOf(stated), ['step']);
    assert.deepEqual(calls, []);

    const both = projectionWith(valueFiles);
    read(both, 't2', 'skill:react.js');
    read(both, 't3', 'a.js');
    const projected = both.project(usage('msg-a'), surface());
    assert.deepEqual(typesOf(projected), ['file-values', 'step']);
    assert.deepEqual(projected.records[0].values.map(({ resourceKey }) => resourceKey), ['a.js']);
    assert.deepEqual([asked.length, calls.length], [1, 1], 'the file lacking a reading asks the surface once');
    assert.deepEqual(keysOf(calls[0].resources), ['a.js']);
  });

  test('a prepared frame captures the files of its point when the point is projected and states what a late completion cannot change', () => {
    const lazyValues = {
      warm: () => {},
      prepare: request => ({ wait: null, settle: () => request.resources.map(({ resourceKey, lines }) => ({ resourceKey, R: lines.length, S: lines.length, B: lines.length, A: lines.length })) }),
    };
    const projection = projectionWith(() => assert.fail('a prepared frame states through `lazyValues`'), { lazyValues });
    read(projection, 't1', 'a.js');
    const prepared = { ...at({ held: HELD }), afterCommit: () => {}, defer: () => assert.fail('no grammar to wait for') };
    const [fileValues] = projection.project(usage('msg-a'), prepared).records;
    assert.deepEqual(fileValues, { type: 'file-values', values: [{ resourceKey: 'a.js', R: 2, S: 2, B: 2, A: 2 }] });
  });

  // The restatement fact of the surface at a seal's place: `entries` null for a resource it removes, else the lines (a skill's one entry) it holds.
  const restatement = (resources, place = 5) => ({ kind: 'restatement', at: place, baseId: `base:${place}`, resources });
  const resource = (resourceKey, entries) => ({ resourceKey, entries });
  const sized = (key, chars = 20, cjk = 0) => ({ key, chars, cjk });

  describe('a restatement of the held lines', () => {
    test('one restate-resident states every resource in the epoch\'s pricing, a resource held with no line as an empty row and a removed one as removed', () => {
      const projection = projectionWith(recordingValueFiles().valueFiles);
      state(projection, usage('msg-a', 'model-a'));
      const { records, diagnostics } = projection.projectFact(restatement([
        resource('/repo/a.js', [sized(1), sized(3, 8, 4)]), resource('/repo/b.js', []), resource('/repo/c.js', null),
        resource('skill:react.js', [sized(1, 40)]), resource('/repo/d.js', null),
      ]), at());
      assert.deepEqual(diagnostics, []);
      assert.deepEqual(records, [{
        type: 'restate-resident',
        resources: [
          { resourceKey: '/repo/a.js', fragments: [{ key: 1, tokens: 5 }, { key: 3, tokens: 1 + 2 }] },
          { resourceKey: '/repo/b.js', fragments: [] },
          { resourceKey: 'skill:react.js', fragments: [{ key: 1, tokens: 10 }] },
        ],
        removed: ['/repo/c.js', '/repo/d.js'],
      }]);
    });

    test('the pricing is the epoch\'s model: the first new usage fixes it, with or without valueFiles, and until then the policy of no model prices it', () => {
      const run = (extra) => {
        const projection = projectionWith(extra.valueFiles, extra);
        const price = () => projection.projectFact(restatement([resource('/repo/a.js', [sized(1)])]), at()).records[0].resources[0].fragments[0].tokens;
        const beforeUsage = price();
        state(projection, usage('msg-a', 'model-b'));
        const afterUsage = price();
        state(projection, usage('msg-b', 'model-a'));
        return { projection, beforeUsage, afterUsage, laterUsage: price() };
      };
      for (const bare of [true, false]) {
        const { projection, beforeUsage, afterUsage, laterUsage } = run(bare ? { valueFiles: undefined } : { valueFiles: () => [] });
        assert.deepEqual([beforeUsage, afterUsage, laterUsage], [20, 10, 10], bare ? 'an assembly with no valueFiles' : 'an assembly with valueFiles');
        projection.project(epochBoundary(), at());
        assert.equal(projection.projectFact(restatement([resource('/repo/a.js', [sized(1)])]), at()).records[0].resources[0].fragments[0].tokens, 20,
          'a boundary leaves nothing of the old epoch\'s model before the new epoch\'s first usage');
      }
    });

    test('a rewind and a segment closed alone give the pricing back as well', () => {
      for (const reset of [projection => projection.rewindEpoch({}), projection => projection.finishSegment({ segment: 1, steps: [closedStep('msg-a', 1)] }, { captureMode: 'live' })]) {
        const projection = projectionWith(undefined);
        state(projection, usage('msg-a', 'model-b'));
        reset(projection);
        assert.equal(projection.projectFact(restatement([resource('/repo/a.js', [sized(1)])]), at()).records[0].resources[0].fragments[0].tokens, 20);
        state(projection, usage('msg-a', 'model-a'));
        assert.equal(projection.projectFact(restatement([resource('/repo/a.js', [sized(1)])]), at()).records[0].resources[0].fragments[0].tokens, 5,
          'the first new usage of the epoch locks again');
      }
    });

    test('a file is touched under the base id and warmed, a Skill is not touched, and a removed file leaves the touched set', () => {
      const warmed = [];
      const lazyValues = { warm: key => warmed.push(key), prepare: () => ({ wait: null, settle: () => [] }) };
      const { calls, valueFiles } = recordingValueFiles();
      const projection = projectionWith(valueFiles, { lazyValues });
      state(projection, usage('msg-a'));
      read(projection, 't1', '/repo/gone.js');
      read(projection, 't2', '/repo/stays.js');
      warmed.length = 0;
      projection.projectFact(restatement([
        resource('/repo/a.js', [sized(1)]), resource('/repo/empty.js', []), resource('skill:react.js', [sized(1)]), resource('/repo/gone.js', null), resource('skill:other.js', null),
      ]), at());
      assert.deepEqual(warmed, ['/repo/a.js', '/repo/empty.js'], 'the grammar of a held file is warmed, a Skill\'s is not asked');
      state(projection, usage('msg-b'), [['/repo/a.js', [1]], ['/repo/empty.js', []], ['skill:react.js', [1]], ['/repo/gone.js', [1]], ['/repo/stays.js', [1]]]);
      assert.deepEqual(calls.map(each => keysOf(each.resources)), [['/repo/stays.js', '/repo/a.js', '/repo/empty.js']]);
    });

    test('the estimate of a restated file is kept under the base id, taken again by a rebuild of the same base and not by the reading of an earlier effect', () => {
      const readings = new Map();
      const first = recordingValueFiles();
      const projection = projectionWith(first.valueFiles, { readings });
      state(projection, usage('msg-a'));
      read(projection, 't1', '/repo/a.js');
      state(projection, usage('msg-b'), [['/repo/a.js', [1, 2]]]);
      assert.equal(readings.get('t1').get('/repo/a.js').R, 1, 'control: the effect\'s own reading is kept under its tool use id');

      projection.projectFact(restatement([resource('/repo/a.js', [sized(1)])]), at());
      const stated = state(projection, usage('msg-c'), [['/repo/a.js', [1]]]);
      assert.deepEqual(first.calls.map(each => each.resources), [[{ resourceKey: '/repo/a.js', lines: [1, 2] }], [{ resourceKey: '/repo/a.js', lines: [1] }]],
        'the restated file is valued again, over the lines of the new base');
      assert.deepEqual(stated.records[0], { type: 'file-values', values: [{ resourceKey: '/repo/a.js', R: 2, S: 2, B: 2, A: 2 }] });
      assert.deepEqual([...readings.keys()], ['t1', 'base:5']);

      const again = recordingValueFiles();
      const rebuilt = projectionWith(again.valueFiles, { readings });
      state(rebuilt, usage('msg-a'));
      rebuilt.projectFact(restatement([resource('/repo/a.js', [sized(1)])]), at());
      const kept = rebuilt.project(usage('msg-b'), { issued: () => true, heldAt: () => assert.fail('every file has its reading') });
      assert.deepEqual(again.calls, []);
      assert.deepEqual(kept.records[0].values, [{ resourceKey: '/repo/a.js', R: 2, S: 2, B: 2, A: 2 }]);
    });

    test('a file removed before the next usage states no estimate, and held again by a later restatement it is valued over the lines of that base', () => {
      const { calls, valueFiles } = recordingValueFiles();
      const projection = projectionWith(valueFiles);
      state(projection, usage('msg-a'));
      projection.projectFact(restatement([resource('/repo/a.js', [sized(1)])], 5), at());
      projection.projectFact(restatement([resource('/repo/a.js', null)], 6), at());
      assert.deepEqual(typesOf(state(projection, usage('msg-b'))), ['step']);
      projection.projectFact(restatement([resource('/repo/a.js', [sized(2)])], 7), at());
      const stated = state(projection, usage('msg-c'), [['/repo/a.js', [2]]]);
      assert.deepEqual(typesOf(stated), ['file-values', 'step']);
      assert.deepEqual(calls.map(each => each.resources), [[{ resourceKey: '/repo/a.js', lines: [2] }]]);
    });

    test('a Projection with no valueFiles states the restatement and nothing else', () => {
      const projection = projectionWith(undefined);
      const { records } = projection.projectFact(restatement([resource('/repo/a.js', [sized(1)]), resource('/repo/b.js', null)]), at());
      assert.deepEqual(records.map(record => record.type), ['restate-resident']);
      assert.deepEqual(typesOf(state(projection, usage('msg-a'))), ['step']);
    });
  });

  test('a valueFiles that is not a function is refused where the Projection is built', () => {
    assert.throws(() => makeProjection({ valueFiles: {} }), { message: /invariant: valueFiles must be a function$/ });
  });
});
