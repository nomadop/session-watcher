// The shared recall judge (`lib/recall-judge.js`): what a request is as a recall, judged call by call from the neutral entries pushed in log order, each case built from hand-made entries.
// The adapter that translates DSH events into entries is the cases of `test/dsh.recall-entries.test.js`; the settlement and the Source facts that read the judge are those of `test/dsh.inner-monitor-settlement-recall.test.js` and `test/dsh.source-driver.test.js`.
import test from 'node:test';
import assert from 'node:assert/strict';

import { emptyTable, fingerprintsOf, noteCarrier, readOf, shareOf, skillSealOf, skillStateOf } from '../lib/carrier-state-table.js';
import { callRecallOf, createRecallJudge, judgeOf } from '../lib/recall-judge.js';

const STEP = '1:1';
const call = (id, event) => ({ id, ...(event === undefined ? {} : { event }) });
const skillCall = (id, skill) => ({ id, skill });

// What an answer proves of the files it returned lines of: the evidence the feed gives the judge (`{ wrote, reads }`), each read given by the text of its lines.
const returned = (path, ...lines) => ({ path, fingerprints: fingerprintsOf(lines) });
const evidenceOf = (...reads) => ({ wrote: false, reads });

// A log of entries: each builder stamps the next seq, so the entries keep their build order. A `carrier` entry lists the lines it `written` and the lines and skills it `pruned`; the lists it leaves out are empty.
function entriesOf() {
  let next = 0;
  const entry = fields => ({ seq: next++, ...fields });
  return {
    plain: () => entry({}),
    sealed: () => entry({ sealed: true }),
    epochStart: () => entry({ epochStart: true }),
    // A carrier that shows `state` (`{ asOfSeq, items }`) carries it as the entry of the adapter does; one that shows none leaves the field out.
    carrier: ({ written = [], skills = [], pruned = {}, state } = {}, { sealed = false } = {}) => entry({
      ...(sealed ? { sealed: true } : {}), carrier: { written, skills, pruned: { files: [], skills: [], ...pruned }, ...(state === undefined ? {} : { state }) },
    }),
    request: (calls, step = STEP) => entry({ request: { step, calls } }),
    // A dispatch names the state item `state` (`{ key, operation }`) the table matched the call to, where it is a state call.
    dispatch: (callId, step = STEP, state) => entry({ dispatch: { step, callId, ...(state === undefined ? {} : { state }) } }),
    block: (callId, step = STEP) => entry({ block: { step, callId } }),
    // An answer: `ok` for an original answer the host did not mark an error, `evidence` what the feed read of its Attribution Record, `state` what it read of the answer of a state call (`{ key, value }` or `{ key, proof: false }`). Its `toolUseId` is the feed's key and the judge does not read it.
    result: (callId, { step = STEP, skipped, ok, evidence, state } = {}) => entry({
      result: {
        step, callId, toolUseId: `${step}:${callId}`, ...(skipped === undefined ? {} : { skipped }), ...(ok === true ? { ok } : {}), ...(evidence === undefined ? {} : { evidence }), ...(state === undefined ? {} : { state }),
      },
    }),
  };
}

// A judge fed `entries` in order: what each entry answered, the sample of the latest request touched and its verdict after the last entry.
function judged(entries, options) {
  const judge = createRecallJudge(options);
  const answers = entries.map(entry => judge.push(entry));
  const { sample } = answers.findLast(answer => answer !== undefined);
  return { answers, sample, verdict: () => judgeOf(sample) };
}

// The summary of what one push answered, comparable across judges.
const summaryOf = answer => (answer === undefined ? null : {
  sample: { seq: answer.sample.seq, step: answer.sample.step, sealed: answer.sample.sealed, calls: [...answer.sample.calls], verdict: judgeOf(answer.sample) },
  call: answer.call,
});

test('a call that reads an event back is a recall once the loop dispatched it and did not skip it, none once it was answered without a dispatch or skipped, and unknown until it is either', () => {
  const log = entriesOf();
  const ask = log.plain();
  const open = [ask, log.sealed()];
  const request = log.request([call('a', ask.seq)]);
  const dispatch = log.dispatch('a');
  const result = log.result('a');
  const skipped = log.result('a', { skipped: true });

  assert.equal(judged([...open, request]).verdict(), 'unknown', 'not dispatched, not answered');
  assert.equal(judged([...open, request, dispatch]).verdict(), 'pure', 'dispatched');
  assert.equal(judged([...open, request, dispatch, result]).verdict(), 'pure', 'dispatched and answered');
  assert.equal(judged([...open, request, result]).verdict(), 'other', 'answered with no dispatch');
  assert.equal(judged([...open, request, dispatch, skipped]).verdict(), 'other', 'dispatched, but its answer says it was skipped');
  assert.equal(judged([...open, request, skipped]).verdict(), 'other', 'skipped with no dispatch');
});

test('the target of an event read is an event of this epoch pushed before the request: one before the epoch start, the request itself, one after it and one never pushed are none', () => {
  const log = entriesOf();
  const early = log.plain();
  const boundary = log.epochStart();
  const seen = log.plain();
  const sealed = log.sealed();
  const request = log.request([call('boundary', boundary.seq), call('seen', seen.seq), call('early', early.seq)]);
  request.request.calls.push(call('self', request.seq), call('later', request.seq + 1), call('never', 1000));

  const { sample } = judged([early, boundary, seen, sealed, request]);

  assert.deepEqual([...sample.calls].map(([id, state]) => [id, state.target]), [
    ['boundary', boundary.seq], ['seen', seen.seq], ['early', undefined], ['self', undefined], ['later', undefined], ['never', undefined],
  ]);
});

test('a request is pure where each call is a recall, other where one is none however the others stand or where it has no call, and unknown for the rest', () => {
  const log = entriesOf();
  const ask = log.plain();
  const seal = log.sealed();
  const verdictOf = (calls, then = []) => judged([ask, seal, log.request(calls), ...then]).verdict();
  const readA = call('a', ask.seq);
  const readB = call('b', ask.seq);
  const gone = call('gone', 1000);
  const tool = call('tool');

  assert.equal(verdictOf([readA, readB], [log.dispatch('a'), log.dispatch('b')]), 'pure');
  assert.equal(verdictOf([readA, readB], [log.dispatch('a')]), 'unknown', 'one recall and one yet to be dispatched');
  assert.equal(verdictOf([readA, readB]), 'unknown', 'neither dispatched');
  assert.equal(verdictOf([readA, tool], [log.dispatch('a')]), 'unknown', 'a call of another tool waits for its answer');
  assert.equal(verdictOf([readA, tool], [log.dispatch('a'), log.result('tool', { ok: true })]), 'other', 'and is none once answered with nothing attributed to a file');
  assert.equal(verdictOf([readA, gone], [log.dispatch('a')]), 'other', 'an event read of no target');
  assert.equal(verdictOf([readA, readB, gone]), 'other', 'a call that is none beats the calls that may still prove one');
  assert.equal(verdictOf([]), 'other', 'no call');
});

test('a block record makes a call a recall whatever it reads, and the request is pure once each call has one, the record before or after the answers', () => {
  const log = entriesOf();
  const opening = [log.plain(), log.sealed()];
  const request = log.request([call('a'), call('b')]);
  const dispatches = [log.dispatch('a'), log.dispatch('b')];
  const results = [log.result('a'), log.result('b')];
  const records = [log.block('a'), log.block('b')];

  assert.equal(judged([...opening, request, ...dispatches]).verdict(), 'unknown', 'calls that have no record and no answer yet');
  assert.equal(judged([...opening, request, ...dispatches, ...results.slice(0, 1), records[0]]).verdict(), 'unknown', 'one record of two, the other call not answered');
  assert.equal(judged([...opening, request, ...dispatches, ...results, records[0]]).verdict(), 'other', 'one record of two');
  assert.equal(judged([...opening, request, ...dispatches, ...records]).verdict(), 'pure');
  assert.equal(judged([...opening, request, ...dispatches, ...records, ...results]).verdict(), 'pure', 'the records before the answers');
  assert.equal(judged([...opening, request, ...dispatches, ...results, ...records]).verdict(), 'pure', 'the records after the answers');
  assert.equal(judged([...opening, request, ...dispatches, ...results]).verdict(), 'other', 'the answers alone, which attribute nothing to a file');
});

test('a block record rewrites the judgement of the request it follows: the sample the caller kept reads pure after it, and a call of an event read stands beside a blocked one', () => {
  const log = entriesOf();
  const ask = log.plain();
  const judge = createRecallJudge();
  const answers = [ask, log.sealed(), log.request([call('a'), call('b', ask.seq)]), log.dispatch('a'), log.dispatch('b'), log.result('a'), log.result('b')].map(entry => judge.push(entry));
  const { sample } = answers.at(-1);
  assert.equal(judgeOf(sample), 'other', 'precondition: the answer of a call that read nothing back is none');

  judge.push(log.block('a'));

  assert.equal(judgeOf(sample), 'pure');
});

test('a record answers as a touch of the request and the call it names, the way a dispatch does', () => {
  const log = entriesOf();
  const { answers: [, , request, dispatch, block] } = judged([log.plain(), log.sealed(), log.request([call('a')]), log.dispatch('a'), log.block('a')]);

  assert.equal(block.sample, request.sample);
  assert.equal(block.call, dispatch.call, 'the call the dispatch touched');
  assert.deepEqual(block.call, { kind: 'other', target: undefined, dispatched: true, skipped: false, resulted: false, blocked: true });
});

test('an entry that names another step or no request leaves the request as it was, one that names a call no one issued touches the request alone, and an answer of another step still touches it', () => {
  const log = entriesOf();
  const judge = createRecallJudge();
  assert.equal(judge.push(log.block('a')), undefined, 'a record before any request');
  assert.equal(judge.push(log.dispatch('a')), undefined, 'a dispatch before any request');
  assert.equal(judge.push(log.result('a')), undefined, 'an answer before any request');
  judge.push(log.sealed());
  const request = log.request([call('a')]);
  judge.push(request);

  assert.equal(judge.push(log.plain()), undefined, 'an entry of no request fact');
  assert.equal(judge.push(log.dispatch('a', '2:1')), undefined, 'a dispatch of another step');
  assert.equal(judge.push(log.block('a', '1:2')), undefined, 'a record of another step');
  assert.equal(judge.push(log.block('ghost')).call, undefined, 'a record of this step naming a call no one issued');
  assert.equal(judge.push(log.dispatch('ghost')).call, undefined, 'a dispatch of it');
  const stray = judge.push(log.result('a', { step: '2:1' }));
  assert.equal(stray.sample.seq, request.seq, 'an answer of another step answers the request');
  assert.equal(stray.call, undefined);
  assert.equal(judgeOf(stray.sample), 'unknown', 'and leaves the call as it was: of another tool and unanswered');
});

test('a request opened before any seal of the epoch is not judged, its calls are none and the dispatch, block record and answer are not followed, before the seal and after it alike', () => {
  const log = entriesOf();
  const ask = log.plain();
  const request = log.request([call('a', ask.seq), call('f'), skillCall('s', 'tidy')]);
  const answered = () => [log.dispatch('a'), log.block('a'), log.result('a'), log.result('f', { ok: true, evidence: evidenceOf(returned('a.js', 'x')) }), log.result('s', { ok: true })];
  const before = answered();
  const seal = log.sealed();
  const after = answered();
  const next = log.request([call('b', ask.seq)], '1:2');

  const { answers, sample } = judged([ask, request, ...before, seal, ...after, next]);

  assert.deepEqual(answers.map(answer => answer === undefined), [true, false, ...before.map(() => true), true, ...after.map(() => true), false], 'only the two requests answer');
  assert.equal(judgeOf(answers[1].sample), null);
  assert.deepEqual([...answers[1].sample.calls.values()], [
    { kind: 'event', target: ask.seq, dispatched: false, skipped: false, resulted: false, blocked: false, settled: 'other' },
    { kind: 'other', target: undefined, dispatched: false, skipped: false, resulted: false, blocked: false, settled: 'other' },
    { kind: 'skill', target: undefined, dispatched: false, skipped: false, resulted: false, blocked: false, settled: 'other' },
  ]);
  assert.equal(answers[1].sample.sealed, false);
  assert.equal(sample.sealed, true, 'the request after the seal');
  assert.equal(judgeOf(sample), 'unknown');
});

test('a sealed entry alone clears nothing, and an entry that starts an epoch clears the events it saw, the open request and the seal', () => {
  const log = entriesOf();
  const ask = log.plain();
  const seal = log.sealed();
  const again = log.sealed();
  assert.equal(judged([ask, seal, again, log.request([call('a', ask.seq)])]).verdict(), 'unknown', 'a second seal leaves the event a target');

  const old = log.plain();
  const sealedBefore = log.sealed();
  const start = log.epochStart();
  const firstRequest = log.request([call('a', old.seq)]);
  const unsealed = judged([old, sealedBefore, start, firstRequest]);
  assert.equal(judgeOf(unsealed.sample), null, 'the seal of the epoch before it is gone');
  assert.equal(unsealed.sample.calls.get('a').target, undefined, 'and so is the event seen before the start');

  const resealed = judged([old, sealedBefore, start, log.sealed(), log.request([call('b', start.seq)])]);
  assert.equal(resealed.sample.calls.get('b').target, start.seq, 'the entry that starts the epoch is the first event of it');
  assert.equal(resealed.verdict(), 'unknown');

  const judge = createRecallJudge();
  for (const entry of [log.plain(), log.sealed(), log.request([call('c')]), log.epochStart()]) judge.push(entry);
  assert.equal(judge.push(log.dispatch('c')), undefined, 'the request open before the start is followed no more');
  assert.equal(judge.push(log.result('c')), undefined);
});

test('reset starts the next epoch as an entry that starts one does', () => {
  const run = (restart) => {
    const log = entriesOf();
    const judge = createRecallJudge();
    const old = log.plain();
    for (const entry of [old, log.sealed(), log.request([call('a')])]) judge.push(entry);
    const answers = [restart(judge, log)];
    const request = log.request([call('b', old.seq)]);
    answers.push(judge.push(request), judge.push(log.dispatch('a')), judge.push(log.sealed()), judge.push(log.request([call('c', request.seq)], '1:2')));
    return answers.map(summaryOf);
  };

  const byEntry = run((judge, log) => judge.push(log.epochStart()));
  const byReset = run((judge, log) => { judge.reset(); return judge.push(log.plain()); });

  assert.deepEqual(byReset.slice(1), byEntry.slice(1));
  assert.equal(byEntry[1].sample.verdict, null, 'the seal before the start is gone');
  assert.equal(byEntry[1].sample.calls[0][1].target, undefined, 'an event before the start is no target');
  assert.equal(byEntry[2], null, 'the request before it is closed');
  assert.equal(byEntry[4].sample.verdict, 'unknown', 'a seal of the new epoch brings the judgement back');
});

test('callRecallOf reads one call: a recall where it was dispatched with a target and not skipped or was blocked, none where it has no target or was answered or skipped otherwise, and unknown where a target waits unanswered', () => {
  const state = fields => ({ target: 3, dispatched: false, skipped: false, resulted: false, blocked: false, ...fields });

  assert.equal(callRecallOf(state({ dispatched: true })), 'recall');
  assert.equal(callRecallOf(state({ dispatched: true, resulted: true })), 'recall');
  assert.equal(callRecallOf(state({ blocked: true, target: undefined })), 'recall');
  assert.equal(callRecallOf(state({ dispatched: true, skipped: true, resulted: true })), 'other');
  assert.equal(callRecallOf(state({ resulted: true })), 'other');
  assert.equal(callRecallOf(state({ target: undefined, dispatched: true })), 'other');
  assert.equal(callRecallOf(state()), 'unknown');
  assert.equal(callRecallOf(undefined), 'other', 'a call that was never opened is none');
});

// ── Calls of a tool but an event read, and of a skill load ───────────────────

const A = 'a.js';
const B = 'b.js';
// The carrier most cases open on: a.js has two lines carried and two pruned, the skill `notes` is carried and `tidy` pruned.
const CARRIED_AND_PRUNED = {
  written: [{ path: A, lines: ['carried one', 'carried two'] }],
  skills: ['notes'],
  pruned: { files: [{ path: A, lines: ['cut one', 'cut two'] }], skills: ['tidy'] },
};
const sealedOn = (log, carrier = CARRIED_AND_PRUNED) => log.carrier(carrier, { sealed: true });
// A call of some tool, dispatched and answered as the entries `answer` say: `ok` and the `evidence` of an original answer.
const answered = (log, answer, id = 'a') => [log.request([call(id)]), log.dispatch(id), log.result(id, answer)];
const proven = (...reads) => ({ ok: true, evidence: evidenceOf(...reads) });

test('a call is a recall where every line its answer returned of the files has a state in the resource\'s table and one of them is pruned, and none for lines the table lacks, carried lines alone or an answer that attributes no line', () => {
  const log = entriesOf();
  const opening = sealedOn(log);
  const verdictOf = lines => judged([opening, ...answered(log, proven(returned(A, ...lines)))]).verdict();

  assert.equal(verdictOf(['cut one', 'carried one']), 'pure', 'lines of both states');
  assert.equal(verdictOf(['cut one']), 'pure', 'one pruned line');
  assert.equal(verdictOf(['cut one', 'cut two', 'carried one', 'carried two']), 'pure');
  assert.equal(verdictOf(['cut one', 'never carried']), 'other', 'a line the table has no state of');
  assert.equal(verdictOf(['carried one', 'carried two']), 'other', 'lines that are carried only');
  assert.equal(verdictOf([]), 'other', 'a read of no line');
  assert.equal(judged([opening, ...answered(log, { ok: true })]).verdict(), 'other', 'an answer with no evidence');
  assert.equal(judged([opening, ...answered(log, { ok: true, evidence: null })]).verdict(), 'other', 'evidence that is null');
  assert.equal(judged([opening, ...answered(log, proven())]).verdict(), 'other', 'evidence that reads no file');
});

test('a line with no fingerprint is a line the call returned that has no state: a read that holds one is none, and it counts against a read of pruned lines', () => {
  const log = entriesOf();
  const opening = sealedOn(log);
  const prints = fingerprintsOf(['cut one']);
  const verdictOf = fingerprints => judged([opening, ...answered(log, proven({ path: A, fingerprints }))]).verdict();

  assert.equal(verdictOf(prints), 'pure');
  assert.equal(verdictOf([...prints, null]), 'other', 'one line with no fingerprint among pruned lines');
  assert.equal(verdictOf([null]), 'other', 'a line with no fingerprint alone');
});

test('a call that sent lines of a file is none, whatever else its answer returned', () => {
  const log = entriesOf();
  const opening = sealedOn(log);
  const verdictOf = wrote => judged([opening, ...answered(log, { ok: true, evidence: { wrote, reads: [returned(A, 'cut one', 'cut two')] } })]).verdict();

  assert.equal(verdictOf(false), 'pure');
  assert.equal(verdictOf(true), 'other');
});

test('only an original answer the host did not mark as an error proves lines: an answer without `ok`, a skipped one and a call answered with no proof are none', () => {
  const log = entriesOf();
  const opening = sealedOn(log);
  const evidence = evidenceOf(returned(A, 'cut one'));

  assert.equal(judged([opening, ...answered(log, { ok: true, evidence })]).verdict(), 'pure');
  assert.equal(judged([opening, ...answered(log, { evidence })]).verdict(), 'other', 'no ok');
  assert.equal(judged([opening, ...answered(log, { ok: true, evidence, skipped: true })]).verdict(), 'other', 'skipped');
  assert.equal(judged([opening, ...answered(log, {})]).verdict(), 'other', 'nothing to prove it');
});

test('the lines of every resource an answer returned are weighed together, each against its own table: one line with no state makes it none and one pruned line makes it a recall, whichever resource holds them', () => {
  const log = entriesOf();
  const opening = sealedOn(log, { written: [{ path: A, lines: ['a carried'] }, { path: B, lines: ['b carried'] }], pruned: { files: [{ path: A, lines: ['a cut'] }, { path: B, lines: ['b cut'] }] } });
  const verdictOf = (...reads) => judged([opening, ...answered(log, proven(...reads))]).verdict();
  const unnamed = returned(A, 'never carried');
  const cut = returned(B, 'b cut');

  assert.equal(verdictOf(returned(A, 'a cut'), cut), 'pure', 'both resources pruned');
  assert.equal(verdictOf(unnamed, cut), 'other', 'the first resource holds a line with no state, the last is all pruned');
  assert.equal(verdictOf(cut, returned(A, 'never carried')), 'other', 'the same, the other way round');
  assert.equal(verdictOf(returned(A, 'a carried'), cut), 'pure', 'the first resource only carried, the last pruned: the lines of both are weighed');
  assert.equal(verdictOf(cut, returned(A, 'a carried')), 'pure', 'the same, the other way round');
  assert.equal(verdictOf(returned(A, 'a carried'), returned(B, 'b carried')), 'other', 'carried lines alone');
  assert.equal(verdictOf(returned(B, 'a cut'), returned(A, 'b cut')), 'other', 'a line is the state of its own resource alone');
  assert.equal(verdictOf(returned(A, 'a cut'), returned(B, 'a cut')), 'other', 'the same text in the other resource has no state');
});

test('a call of a tool that returns files is unknown until its answer, and an answer settles it once: the first original answer decides and a later one rewrites neither a recall nor a none', () => {
  const log = entriesOf();
  const opening = sealedOn(log);
  const ask = [log.request([call('a')]), log.dispatch('a')];
  const verdictOf = (...answers) => judged([opening, ...ask, ...answers]).verdict();
  const recall = log.result('a', proven(returned(A, 'cut one')));
  const none = log.result('a', proven(returned(A, 'carried one')));

  assert.equal(verdictOf(), 'unknown', 'dispatched, not answered');
  assert.equal(judged([opening, log.request([call('a')])]).verdict(), 'unknown', 'not even dispatched');
  assert.equal(verdictOf(recall), 'pure');
  assert.equal(verdictOf(recall, log.result('a', { ok: true })), 'pure', 'a recall, then an answer that proves nothing');
  assert.equal(verdictOf(log.result('a', { ok: true }), log.result('a', proven(returned(A, 'cut one')))), 'other', 'a none, then an answer that would prove a recall');
  assert.equal(verdictOf(none, log.result('a', proven(returned(A, 'cut one')))), 'other', 'a none by its lines, then a recall');
  assert.equal(verdictOf(log.result('a', { ok: false, evidence: evidenceOf(returned(A, 'cut one')) }), recall), 'other', 'a failed answer settles it');
});

test('an answer is read against the table as it stands when it arrives: a carrier between the request and the answer counts, one after it does not', () => {
  const log = entriesOf();
  const opening = sealedOn(log);
  const rewrite = log.carrier({ written: [{ path: A, lines: ['cut one', 'cut two'] }] });
  const request = log.request([call('a')]);
  const answer = log.result('a', proven(returned(A, 'cut one')));

  assert.equal(judged([opening, request, rewrite, answer]).verdict(), 'other', 'both lines are carried by the time of the answer');
  assert.equal(judged([opening, request, answer, rewrite]).verdict(), 'pure', 'a carrier after the answer settles nothing');
});

test('a recall records the hits of its answer as the table stood then, the seal and the rows of each pruned fingerprint of each resource, and a carrier after the answer changes none', () => {
  const log = entriesOf();
  const first = log.carrier({ pruned: { files: [{ path: A, lines: ['x', 'x', 'y'] }, { path: B, lines: ['z'] }] } }, { sealed: true });
  const later = log.carrier({ pruned: { files: [{ path: A, lines: ['x'] }] } });
  const judge = createRecallJudge();
  const [, , , answer] = [first, log.request([call('a')]), log.dispatch('a'), log.result('a', proven(returned(A, 'y', 'x', 'x', 'x'), returned(B, 'z')))].map(entry => judge.push(entry));
  const hits = [
    { seal: first.seq, path: A, fingerprint: fingerprintsOf(['y'])[0], rows: 1 },
    { seal: first.seq, path: A, fingerprint: fingerprintsOf(['x'])[0], rows: 3 },
    { seal: first.seq, path: B, fingerprint: fingerprintsOf(['z'])[0], rows: 1 },
  ];

  assert.equal(answer.call.settled, 'recall');
  assert.deepEqual(answer.call.reads, hits, 'the rows returned, counted as read back or not, of each fingerprint in the order the lines first came');
  judge.push(later);
  assert.deepEqual(answer.call.reads, hits, 'a carrier after the answer prunes x again and moves none of it');
});

test('a call that settled as none records no hits, and nor does a call that was never answered', () => {
  const log = entriesOf();
  const opening = sealedOn(log);

  assert.equal(judged([opening, ...answered(log, proven(returned(A, 'carried one')))]).sample.calls.get('a').reads, undefined);
  assert.equal(judged([opening, ...answered(log, { ok: true })]).sample.calls.get('a').reads, undefined);
  assert.equal(judged([opening, log.request([call('a')])]).sample.calls.get('a').reads, undefined);
});

test('the table of a resource holds that resource\'s lines alone: a line pruned in one file is no state of the same text in another', () => {
  const log = entriesOf();
  const opening = sealedOn(log, { written: [{ path: B, lines: ['shared'] }], pruned: { files: [{ path: A, lines: ['shared'] }] } });
  const lines = path => judged([opening, ...answered(log, proven(returned(path, 'shared')))]).verdict();

  assert.equal(lines(A), 'pure');
  assert.equal(lines(B), 'other', 'carried in b.js, pruned in a.js');
});

test('a line pruned and written again by a later carrier is carried, and one written and pruned by a later one is pruned; a carrier that writes and prunes the same line carries it', () => {
  const log = entriesOf();
  const cut = sealedOn(log, { pruned: { files: [{ path: A, lines: ['x', 'y'] }] } });
  const rewrite = log.carrier({ written: [{ path: A, lines: ['x'] }] });
  const written = sealedOn(log, { written: [{ path: A, lines: ['x'] }] });
  const prune = log.carrier({ pruned: { files: [{ path: A, lines: ['x', 'y'] }] } });
  const both = sealedOn(log, { written: [{ path: A, lines: ['x'] }], pruned: { files: [{ path: A, lines: ['x', 'y'] }] } });
  const verdictOf = (opening, lines) => judged([...opening, ...answered(log, proven(returned(A, ...lines)))]).verdict();

  assert.equal(verdictOf([cut], ['x']), 'pure', 'pruned');
  assert.equal(verdictOf([cut, rewrite], ['x']), 'other', 'pruned, then written: carried');
  assert.equal(verdictOf([cut, rewrite], ['x', 'y']), 'pure', 'and y is still pruned');
  assert.equal(verdictOf([written, prune], ['x']), 'pure', 'written, then pruned');
  assert.equal(verdictOf([written, prune], ['x', 'y']), 'pure');
  assert.equal(verdictOf([both], ['x']), 'other', 'written and pruned by one carrier: carried');
  assert.equal(verdictOf([both], ['x', 'y']), 'pure', 'with y pruned');
});

test('a fingerprint is the line\'s text with trailing space cut, whatever its position: lines read back in another order or with other space after them stand where the carrier left them', () => {
  const log = entriesOf();
  const opening = sealedOn(log, { pruned: { files: [{ path: A, lines: ['first  ', 'second\t'] }] } });
  const verdictOf = lines => judged([opening, ...answered(log, proven(returned(A, ...lines)))]).verdict();

  assert.equal(verdictOf(['second', 'first']), 'pure');
  assert.equal(verdictOf(['first ', 'second']), 'pure');
  assert.equal(verdictOf([' first']), 'other', 'space before the line is part of it');
});

test('a skill load is a recall where it succeeded and its name is pruned, none where the name is carried, was never named or the load failed, and none at once where the name is not pruned now', () => {
  const log = entriesOf();
  const opening = sealedOn(log);
  const rewritten = log.carrier({ skills: ['tidy'] });
  const verdictOf = (name, { ok, carriers = [] } = {}) => judged([opening, ...carriers, log.request([skillCall('s', name)]), log.dispatch('s'), log.result('s', { ok })]).verdict();

  assert.equal(verdictOf('tidy', { ok: true }), 'pure');
  assert.equal(verdictOf('tidy'), 'other', 'the load failed');
  assert.equal(verdictOf('notes', { ok: true }), 'other', 'carried');
  assert.equal(verdictOf('unnamed', { ok: true }), 'other', 'named by no carrier');
  assert.equal(verdictOf('tidy', { ok: true, carriers: [rewritten] }), 'other', 'pruned, then carried by a later carrier');
  assert.equal(judged([opening, log.request([skillCall('s', 'tidy')])]).verdict(), 'unknown', 'pruned: waits for the answer');
  assert.equal(judged([opening, log.request([skillCall('s', 'notes')])]).verdict(), 'other', 'carried: none before the answer');
  assert.equal(judged([opening, rewritten, log.request([skillCall('s', 'tidy')])]).verdict(), 'other', 'no longer pruned: none before the answer');
  const reprune = log.carrier({ pruned: { skills: ['notes'] } });
  assert.equal(judged([opening, reprune, log.request([skillCall('s', 'notes')])]).verdict(), 'unknown', 'a carried name pruned by a later carrier');
  const both = sealedOn(log, { skills: ['tidy'], pruned: { skills: ['tidy'] } });
  assert.equal(judged([both, log.request([skillCall('s', 'tidy')])]).verdict(), 'other', 'a carrier that writes and prunes one name carries it');
});

test('a skill load that recalls records the seal that pruned the name as the table stood at its answer, and one that is none records none', () => {
  const log = entriesOf();
  const opening = sealedOn(log);
  const reprune = log.carrier({ pruned: { skills: ['tidy'] } });
  const request = log.request([skillCall('s', 'tidy'), skillCall('n', 'notes')]);
  const judge = createRecallJudge();
  const answers = [opening, request, log.dispatch('s'), log.result('s', { ok: true }), log.result('n', { ok: true })].map(entry => judge.push(entry));

  assert.equal(answers[3].call.settled, 'recall');
  assert.equal(answers[3].call.seal, opening.seq);
  assert.equal(answers[4].call.settled, 'other');
  assert.equal(answers[4].call.seal, undefined);
  judge.push(reprune);
  assert.equal(answers[3].call.seal, opening.seq, 'a carrier after the answer moves none of it');
  assert.equal(skillSealOf(emptyTable(), 'tidy'), null, 'the table answers null where the judge records none');
});

test('a read block makes a call a recall, before its answer or after it and whether its answer is none or still to come, and a skill that was none at its request too', () => {
  const log = entriesOf();
  const opening = sealedOn(log);
  const verdictOf = (steps, calls = [call('a')]) => judged([opening, log.request(calls), log.dispatch('a'), ...steps()]).verdict();

  assert.equal(verdictOf(() => []), 'unknown');
  assert.equal(verdictOf(() => [log.block('a')]), 'pure', 'the record, no answer yet');
  assert.equal(verdictOf(() => [log.result('a'), log.block('a')]), 'pure', 'the record after the answer');
  assert.equal(verdictOf(() => [log.block('a'), log.result('a', proven(returned(A, 'carried one')))]), 'pure', 'the record before an answer that alone is none');
  assert.equal(verdictOf(() => [log.result('a')]), 'other', 'no record');
  assert.equal(verdictOf(() => [log.block('a')], [skillCall('a', 'notes')]), 'pure', 'a skill load that is carried: none at the request, a recall once the guard blocked it');
  assert.equal(verdictOf(() => [log.result('a', { ok: true })], [skillCall('a', 'notes')]), 'other', 'and none without it');
});

test('an answer settles the calls of its own kind alone: an event read ignores the evidence of an answer, a skill load reads ok and no evidence, and another tool\'s call reads evidence and no name', () => {
  const log = entriesOf();
  const ask = log.plain();
  const opening = sealedOn(log);
  const verdictOf = (calls, answers) => judged([ask, opening, log.request(calls), ...calls.map(({ id }) => log.dispatch(id)), ...answers]).verdict();
  const evidence = evidenceOf(returned(A, 'cut one'));

  assert.equal(verdictOf([call('e', ask.seq)], [log.result('e', { ok: true, evidence })]), 'pure', 'an event read stays as the loop dispatched it');
  assert.equal(verdictOf([call('e', ask.seq)], [log.result('e', { ok: true, evidence, skipped: true })]), 'other', 'and as the loop skipped it');
  assert.equal(verdictOf([call('e', 1000)], [log.result('e', { ok: true, evidence })]), 'other', 'an event read of no target is none whatever its evidence says');
  assert.equal(verdictOf([skillCall('s', 'notes')], [log.result('s', { ok: true, evidence })]), 'other', 'a skill load reads the state of its name, not the lines of an answer');
  assert.equal(verdictOf([skillCall('s', 'tidy')], [log.result('s', { ok: true, evidence: evidenceOf(returned(A, 'carried one')) })]), 'pure', 'and the name alone');
  assert.equal(verdictOf([call('o')], [log.result('o', { ok: true, evidence })]), 'pure', 'a call of another tool reads the evidence');
  assert.equal(verdictOf([call('f'), skillCall('s', 'tidy')], [log.result('f', { ok: true, evidence }), log.result('s', { ok: true })]), 'pure', 'a request of one of each');
  assert.equal(verdictOf([call('f'), call('o')], [log.result('f', { ok: true, evidence }), log.result('o', { ok: true })]), 'other', 'a mixed request');
});

test('a skill load settled by its first answer stays so: a later answer rewrites neither a recall nor a none', () => {
  const log = entriesOf();
  const opening = sealedOn(log);
  const verdictOf = answers => judged([opening, log.request([skillCall('s', 'tidy')]), log.dispatch('s'), ...answers]).verdict();

  assert.equal(verdictOf([log.result('s', { ok: true }), log.result('s')]), 'pure');
  assert.equal(verdictOf([log.result('s'), log.result('s', { ok: true })]), 'other');
});

test('an entry that starts an epoch clears both tables and a sealed entry clears neither, the tables standing before the first seal of the epoch', () => {
  const log = entriesOf();
  const opening = sealedOn(log);
  const again = log.sealed();
  const start = log.epochStart();
  const fresh = log.sealed();
  const file = () => answered(log, proven(returned(A, 'cut one')));
  const skill = () => [log.request([skillCall('s', 'tidy')]), log.dispatch('s'), log.result('s', { ok: true })];

  assert.equal(judged([opening, again, ...file()]).verdict(), 'pure', 'a second seal clears neither');
  assert.equal(judged([opening, again, ...skill()]).verdict(), 'pure');
  assert.equal(judged([opening, start, fresh, ...file()]).verdict(), 'other', 'the file table is empty after the start');
  assert.equal(judged([opening, start, fresh, ...skill()]).verdict(), 'other', 'and the skill table');

  const before = log.carrier(CARRIED_AND_PRUNED);
  const seal = log.sealed();
  assert.equal(judged([before, seal, ...file()]).verdict(), 'pure', 'a carrier before the first seal is read');
  assert.equal(judged([before, start, seal, ...file()]).verdict(), 'other', 'a start between them clears it');
  const judge = createRecallJudge();
  for (const entry of [opening, seal]) judge.push(entry);
  judge.reset();
  assert.equal(judge.push(log.request([call('a')])).sample.sealed, false, 'reset leaves no seal and, with it, no table');
  judge.push(seal);
  for (const entry of file().slice(0, 2)) judge.push(entry);
  assert.equal(judgeOf(judge.push(file()[2]).sample), 'other', 'and the table the reset left is empty');
});

test('callRecallOf reads a call of another tool or a skill load by what settled it: the settlement, a block record before it, and unknown while neither is there', () => {
  const state = fields => ({ kind: 'other', target: undefined, dispatched: true, skipped: false, resulted: false, blocked: false, ...fields });

  for (const kind of ['other', 'skill']) {
    assert.equal(callRecallOf(state({ kind })), 'unknown');
    assert.equal(callRecallOf(state({ kind, resulted: true })), 'unknown', 'answered, not settled');
    assert.equal(callRecallOf(state({ kind, resulted: true, settled: 'recall' })), 'recall');
    assert.equal(callRecallOf(state({ kind, resulted: true, settled: 'other' })), 'other');
    assert.equal(callRecallOf(state({ kind, settled: 'other' })), 'other', 'settled at the request');
    assert.equal(callRecallOf(state({ kind, settled: 'other', blocked: true })), 'recall', 'a block record comes first');
    assert.equal(callRecallOf(state({ kind, blocked: true })), 'recall');
  }
  assert.equal(callRecallOf(state({ kind: 'event', target: 3, dispatched: true })), 'recall', 'an event read is as it was');
  assert.equal(callRecallOf(state({ kind: 'event', target: 3, dispatched: true, settled: 'other' })), 'other', 'a settlement beats the kind\'s own rule');
  assert.equal(callRecallOf(state({ kind: 'event' })), 'other', 'an event read with no target is none');
});

test('the judge reads an answer off the table the carrier state module keeps of the same carriers: a call recalls where `shareOf` finds every returned line named and one pruned, a skill load where `skillStateOf` finds the name pruned', () => {
  const log = entriesOf();
  const carriers = [
    sealedOn(log),
    log.carrier({ written: [{ path: A, lines: ['cut one', 'later'] }, { path: B, lines: ['b carried', 'b both'] }], skills: ['rewritten', 'twice'], pruned: { files: [{ path: B, lines: ['b cut', 'b cut two', 'b both'] }], skills: ['notes', 'twice'] } }),
    log.carrier({ pruned: { files: [{ path: A, lines: ['carried two  '] }], skills: ['rewritten'] } }),
  ];
  const table = carriers.reduce((held, { seq, carrier }) => noteCarrier(held, { ...carrier, seq }), emptyTable());
  const windows = [[], ['cut one'], ['cut two'], ['cut two', 'cut one'], ['carried one', 'cut two'], ['carried one'], ['carried two'], ['later'], ['later', 'never seen'], ['b cut'], ['b cut', 'b carried'], ['b both'], ['b both', 'cut one'], ['never seen'], ['cut two', 'never seen', 'cut two']];
  const reads = [A, B, 'c.js'].flatMap(path => windows.map(lines => ({ path, lines })));
  const loads = ['notes', 'tidy', 'rewritten', 'twice', 'unnamed'];

  const files = reads.map((_, index) => call(`f${index}`));
  const skills = loads.map((name, index) => skillCall(`s${index}`, name));
  const calls = [...files, ...skills];
  const { sample } = judged([
    ...carriers, log.request(calls), ...calls.map(({ id }) => log.dispatch(id)),
    ...reads.map(({ path, lines }, index) => log.result(`f${index}`, proven(returned(path, ...lines)))), ...loads.map((_, index) => log.result(`s${index}`, { ok: true })),
  ]);

  const expectedReads = reads.map(({ path, lines }) => { const { returned: count, pruned, none } = shareOf(table, path, fingerprintsOf(lines)); return count > 0 && none === 0 && pruned > 0 ? 'recall' : 'other'; });
  const expectedLoads = loads.map(name => (skillStateOf(table, name) === 'pruned' ? 'recall' : 'other'));
  assert.ok([...files, ...skills].every(({ id }) => sample.calls.has(id)), 'every call the case made is in the sample');
  assert.deepEqual(reads.map((_, index) => callRecallOf(sample.calls.get(`f${index}`))), expectedReads);
  assert.deepEqual(loads.map((_, index) => callRecallOf(sample.calls.get(`s${index}`))), expectedLoads);
  assert.ok(expectedReads.includes('recall') && expectedReads.includes('other') && expectedLoads.includes('recall') && expectedLoads.includes('other'), 'the cases hold both answers');
});

test('the seal of a hit is the seq of the carrier entry that last pruned the line, a line a later carrier wrote has none, and an epoch start leaves no table to hit', () => {
  const log = entriesOf();
  const first = log.carrier({ pruned: { files: [{ path: A, lines: ['cut one', 'cut two'] }], skills: ['tidy'] } }, { sealed: true });
  const plain = log.plain();
  const second = log.carrier({ written: [{ path: A, lines: ['cut two'] }], pruned: { files: [{ path: B, lines: ['b cut'] }], skills: ['notes'] } });
  const settled = (...entries) => {
    const judge = createRecallJudge();
    const answers = [...entries, ...answered(log, proven(returned(A, 'cut one', 'cut two'), returned(B, 'b cut')))].map(entry => judge.push(entry));
    return { judge, call: answers.at(-1).call };
  };
  const sealsOf = call => (call.reads ?? []).map(({ seal, path, rows }) => [seal, path, rows]);

  const later = settled(first, plain, second).call;
  assert.deepEqual(sealsOf(later), [[first.seq, A, 1], [second.seq, B, 1]], 'cut two was written by the later carrier: no hit, and each seal is the seq of the carrier entry that pruned the line');
  assert.equal(later.settled, 'recall', 'a carried line has a state and does not make the read none');
  const both = log.carrier({ pruned: { files: [{ path: B, lines: ['b cut'] }] } });
  assert.deepEqual(sealsOf(settled(first, both).call), [[first.seq, A, 1], [first.seq, A, 1], [both.seq, B, 1]], 'each pruned line of the read, a seal for each');
  const start = log.epochStart();
  assert.equal(settled(first, both, start, log.sealed()).call.settled, 'other', 'an epoch start');
});

// A call that reads a state item of the block (S1, S9, S11). The state block of an epoch is what the latest carrier that shows `state` shows of each item; a request sees the block as it stood when the request opened, and a state call is a recall where it was dispatched as a read of an item, was answered by an original answer and carries the value the block shows for the item.
const WD = 'workingDirectory';
const GIT = 'git';
const stateOf = (items, asOfSeq = 0) => ({ asOfSeq, items });
const valued = value => ({ value });
const read = key => ({ key, operation: 'read' });
// The `same` the caller hands the judge, as the table's items give it: an item refuses what is no text, and compares two texts by equality.
const textOf = value => {
  if (typeof value !== 'string' || value === '') throw new Error('the value is no text');
  return value;
};
const same = (key, a, b) => textOf(a) === textOf(b);

// A sealed carrier that shows `block`, and the request of one call named a state read of `key`, its dispatch and its answer carrying `value`, each built where the log has it.
const shows = (log, block) => log.carrier({ state: block }, { sealed: true });
const askOf = (log, key, value, { operation = 'read', answer } = {}) => [
  log.request([call('s')]), log.dispatch('s', STEP, { key, operation }), log.result('s', { ok: true, state: { key, value }, ...answer }),
];
// The verdict of the log `build` writes, judged by `given` as the `same` the caller hands in.
const verdictOf = (build, given = same) => judged(build(entriesOf()), { same: given }).verdict();

test('a call dispatched as a read of a state item and answered with the value the block of its request shows for the item is a recall: pure, of kind other and with no target, reads or seal (S1)', () => {
  const log = entriesOf();
  const { answers, verdict } = judged([shows(log, stateOf({ [WD]: valued('/ws') })), ...askOf(log, WD, '/ws')], { same });
  const { call: settled } = answers.at(-1);

  assert.equal(verdict(), 'pure');
  assert.equal(settled.settled, 'recall');
  assert.equal(settled.kind, 'other');
  for (const field of ['target', 'reads', 'seal']) assert.equal(settled[field], undefined, field);
});

test('the comparison is the `same` handed in, asked with the item\'s key, the value the block stores and the value the answer returned (S5)', () => {
  const asymmetric = (key, shown, answered) => key === WD && shown === 'in block' && answered === 'in answer';

  assert.equal(verdictOf(log => [shows(log, stateOf({ [WD]: valued('in block') })), ...askOf(log, WD, 'in answer')], asymmetric), 'pure');
  assert.equal(verdictOf(log => [shows(log, stateOf({ [WD]: valued('in answer') })), ...askOf(log, WD, 'in block')], asymmetric), 'other', 'the two values the other way round');
});

test('a state call is a recall only where an original answer carries the value of the block for the item the call stands for, and only for a read: another value, the value of another item, an answer that is no original success and a write that returns the same value are none (S1, S4)', () => {
  const block = stateOf({ [WD]: valued('/ws'), [GIT]: valued('## main') });
  const verdictWith = (value, spec) => verdictOf(log => [shows(log, block), ...askOf(log, WD, value, spec)]);

  assert.equal(verdictWith('/ws'), 'pure', 'the case that proves');
  assert.equal(verdictWith('/other'), 'other', 'another value');
  assert.equal(verdictWith('/ws', { answer: { state: { key: GIT, value: '/ws' } } }), 'other', 'the item\'s value, answered as another item\'s');
  assert.equal(verdictWith('/ws', { answer: { ok: false } }), 'other', 'an answer that is no original success');
  assert.equal(verdictWith('/ws', { operation: 'write' }), 'other', 'a write');
});

test('a call named a state read that proves nothing is none, whatever else its answer holds: the pruned lines it returned make it no recall of files, and a comparison that refuses its values throws nothing (S11)', () => {
  const block = stateOf({ [WD]: valued('/ws') });
  const refusing = () => { throw new Error('the value is no text'); };
  const withFiles = (dispatch, answer) => verdictOf(log => [
    log.carrier({ ...CARRIED_AND_PRUNED, state: block }, { sealed: true }),
    log.request([call('s')]), dispatch(log), log.result('s', { ok: true, evidence: evidenceOf(returned(A, 'cut one')), ...answer }),
  ]);

  assert.equal(withFiles(log => log.dispatch('s'), {}), 'pure', 'the control: the same lines recall a call no dispatch named');
  assert.equal(withFiles(log => log.dispatch('s', STEP, read(WD)), { state: { key: WD, proof: false } }), 'other');
  assert.equal(verdictOf(log => [shows(log, block), ...askOf(log, WD, '/ws')], refusing), 'other');
});

test('a state call is unknown until its answer, and the first answer settles it: a later one rewrites neither a recall nor a none (S11)', () => {
  const block = stateOf({ [WD]: valued('/ws') });
  const later = (log, value) => log.result('s', { ok: true, state: { key: WD, value } });

  assert.equal(verdictOf(log => [shows(log, block), ...askOf(log, WD, '/ws').slice(0, 2)]), 'unknown');
  assert.equal(verdictOf(log => [shows(log, block), ...askOf(log, WD, '/ws'), later(log, '/other')]), 'pure');
  assert.equal(verdictOf(log => [shows(log, block), ...askOf(log, WD, '/other'), later(log, '/ws')]), 'other');
});

test('a step with an equal state call and an ordinary call is other unless the ordinary call recalls too (S1)', () => {
  const stepOf = (log, ordinary) => {
    const ask = log.plain();
    const opening = shows(log, stateOf({ [WD]: valued('/ws') }));
    return [ask, opening, log.request([call('s'), ordinary(ask)]), log.dispatch('s', STEP, read(WD)), log.result('s', { ok: true, state: { key: WD, value: '/ws' } })];
  };

  assert.equal(verdictOf(log => [...stepOf(log, () => call('f')), log.dispatch('f'), log.result('f', { ok: true })]), 'other', 'an ordinary call that returned no lines');
  assert.equal(verdictOf(log => [...stepOf(log, ask => call('e', ask.seq)), log.dispatch('e')]), 'pure', 'an event read the loop dispatched');
});

test('the block a request sees is the state of the latest carrier of the epoch that shows one: a later block replaces the earlier, a carrier with no state leaves it standing, and an item the latest block lacks is not taken from an earlier one (S9)', () => {
  const answerOf = (carriers, key, value) => verdictOf(log => [
    shows(log, stateOf({ [WD]: valued('/a'), [GIT]: valued('## one') })), ...carriers.map(carrier => carrier(log)), ...askOf(log, key, value),
  ]);
  const later = log => log.carrier({ state: stateOf({ [GIT]: valued('## two') }, 5) });
  const bare = log => log.carrier({ written: [{ path: A, lines: ['x'] }] });

  assert.equal(answerOf([], WD, '/a'), 'pure');
  assert.equal(answerOf([later], GIT, '## two'), 'pure', 'the later block');
  assert.equal(answerOf([later], GIT, '## one'), 'other', 'the earlier block is replaced');
  assert.equal(answerOf([later], WD, '/a'), 'other', 'the item the latest block lacks is not borrowed');
  assert.equal(answerOf([later, bare], GIT, '## two'), 'pure', 'a carrier with no state leaves the block');
  assert.equal(answerOf([bare], WD, '/a'), 'pure');
});

test('a request keeps the block it saw when it opened: a carrier committed after the request changes what its answers are compared with in no way (S9)', () => {
  const answerOf = (value, blockAfter) => verdictOf((log) => {
    const opening = shows(log, stateOf({ [WD]: valued('/a') }));
    const request = log.request([call('s')]);
    const after = log.carrier({ state: blockAfter });
    const dispatch = log.dispatch('s', STEP, read(WD));
    return [opening, request, after, dispatch, log.result('s', { ok: true, state: { key: WD, value } })];
  });

  assert.equal(answerOf('/a', stateOf({ [WD]: valued('/b') })), 'pure');
  assert.equal(answerOf('/b', stateOf({ [WD]: valued('/b') })), 'other');
  assert.equal(answerOf('/a', stateOf({ [GIT]: valued('## main') })), 'pure', 'a later block that lacks the item takes nothing from the request');
});

test('an item the block marks unchanged is a recall only where a carrier of the same epoch showed the item in full before; the value compared is the stored one (S9)', () => {
  const full = (log, extra = {}) => log.carrier({ state: stateOf({ [WD]: valued('/a') }) }, extra);
  const unchanged = (log, extra = {}) => log.carrier({ state: stateOf({ [WD]: { value: '/a', unchanged: true } }) }, extra);
  const elsewhere = log => log.carrier({ state: stateOf({ [GIT]: valued('## main') }) });
  const answerOf = (carriers, value = '/a') => verdictOf(log => [...carriers.map(carrier => carrier(log)), ...askOf(log, WD, value)]);

  assert.equal(answerOf([log => full(log, { sealed: true }), unchanged]), 'pure', 'shown in full before');
  assert.equal(answerOf([log => full(log, { sealed: true }), unchanged, unchanged]), 'pure', 'a chain of marks that stands on one full show');
  assert.equal(answerOf([log => full(log, { sealed: true }), elsewhere, unchanged]), 'pure', 'other carriers between do not matter');
  assert.equal(answerOf([log => unchanged(log, { sealed: true })]), 'other', 'the first block of the epoch marks it unchanged: what it points to is no part of this epoch');
  assert.equal(answerOf([log => full(log, { sealed: true }), unchanged], '/b'), 'other', 'the stored value still decides');
  assert.equal(answerOf([log => unchanged(log, { sealed: true }), full]), 'pure', 'a full show after: the latest block is the explicit one');
});

test('an entry that starts an epoch clears the block and what was shown in full: the first request after it sees none, and a mark that points before the epoch proves nothing (S1, S9)', () => {
  const log = entriesOf();
  const explicit = log.carrier({ state: stateOf({ [WD]: valued('/a') }) }, { sealed: true });
  const restart = log.epochStart();
  const sealed = log.sealed();
  const unchanged = log.carrier({ state: stateOf({ [WD]: { value: '/a', unchanged: true } }) });
  const ask = [log.request([call('s')]), log.dispatch('s', STEP, read(WD)), log.result('s', { ok: true, state: { key: WD, value: '/a' } })];

  assert.equal(judged([explicit, ...ask], { same }).verdict(), 'pure');
  assert.equal(judged([explicit, restart, sealed, ...ask], { same }).verdict(), 'other', 'the block of the epoch before is gone');
  assert.equal(judged([explicit, restart, sealed, unchanged, ...ask], { same }).verdict(), 'other', 'a full show of the epoch before is no earlier show');
});

test('a request before the first seal of its epoch is not judged, and a block shown before the seal is the block the first request after it sees (S1)', () => {
  const verdictOfSeal = sealed => verdictOf((log) => {
    const block = log.carrier({ state: stateOf({ [WD]: valued('/a') }) });
    return [block, ...(sealed ? [log.sealed()] : []), ...askOf(log, WD, '/a')];
  });

  assert.equal(verdictOfSeal(false), null);
  assert.equal(verdictOfSeal(true), 'pure');
});

test('a carrier whose state is malformed replaces the earlier block and proves nothing of what it holds badly, and an item that is well formed beside a malformed one still proves (S9)', () => {
  const log = entriesOf();
  const good = log.carrier({ state: stateOf({ [WD]: valued('/a'), [GIT]: valued('## main') }) }, { sealed: true });
  const verdictOf = (state, key = WD, value = '/a') => judged([good, log.carrier({ state }), log.request([call('s')]), log.dispatch('s', STEP, read(key)), log.result('s', { ok: true, state: { key, value } })], { same }).verdict();

  assert.equal(verdictOf(stateOf({ [WD]: valued('/a') })), 'pure', 'the case that proves');
  assert.equal(verdictOf('oops'), 'other', 'no object: the earlier block is not borrowed');
  assert.equal(verdictOf(null), 'other');
  assert.equal(verdictOf({ asOfSeq: 1, items: ['/a'] }), 'other');
  assert.equal(verdictOf(stateOf({ [WD]: '/a' })), 'other', 'an item that is no object');
  assert.equal(verdictOf(stateOf({ [WD]: { unchanged: true } })), 'other', 'an item with no value');
  assert.equal(verdictOf(stateOf({ [WD]: { value: '/a', unchanged: 'yes' } })), 'other', 'a mark that is no mark');
  assert.equal(verdictOf(stateOf({ [WD]: '/b', [GIT]: valued('## main') }), GIT, '## main'), 'pure', 'the other item is well formed');
});
