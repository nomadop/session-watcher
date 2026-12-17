// The read guard (`dsh/src/read-guard.js`) over the view the real Surface Projection leaves: which reads it turns into an error, which it lets through, what it records, and how every doubt degrades. The services it reads are stand-ins that answer only what the guard asks of them.
import test, { describe, mock } from 'node:test';
import assert from 'node:assert/strict';

import { createReadGuard, READ_BLOCK_RECORD_TYPE, READ_OVERLAP_RECORD_TYPE, readBlockFeedback } from '../dsh/src/read-guard.js';
import { UNKNOWN_VIEW } from '../lib/surface-projection.js';
import { isReadBlockRecord } from '../lib/inner-seal/read-block-record.js';
import { isReadOverlapRecord } from '../lib/inner-seal/read-overlap-record.js';
import { CWD, readResultText, surfaceViewAfter, treeOf } from './helpers/attribution-fixtures.js';
import { callOf, idOf, item, sessionOf, source, usageAt, wrote } from './helpers/surface-frames.js';

const FILE = `${CWD}/src/a.js`;
const OTHER = `${CWD}/src/b.js`;
const LINES = ['export const alpha = 1;', 'export const beta = 2;', 'export const gamma = 3;', 'export const delta = 4;', 'export const epsilon = 5;'];
const textOf = lines => `${lines.join('\n')}\n`;
const shown = (lines, from = 1) => lines.map((text, index) => ({ number: from + index, text }));
const SESSION_ID = 'session-1';

// The view the live watcher's Surface Projection leaves after the calls in order, over the files: what the guard reads.
const viewAfter = (calls, files = { [FILE]: textOf(LINES), [OTHER]: textOf(LINES) }) => surfaceViewAfter(calls, files);

// The view after the calls in order and then one item that states the sources the surface holds (the carriers and the read message of a load) and the calls whose result a pruner replaced, a seal where `rebase` is set: the proof the guard reads of a chain. `callId` names a call as a replaced result does (`idOf`).
function viewWith(sources, { calls = [], pruned = [], rebase = false, files } = {}) {
  const { feed, view } = sessionOf(files === undefined ? {} : { files });
  if (calls.length > 0) feed(calls.map((call, index) => callOf(call, 2 * index + 1, 2 * index + 2)));
  const last = 2 * calls.length + 1;
  feed([[usageAt(last)]], [item(last, sources, { pruned, rebase })]);
  return view();
}

const READ_A = { name: 'read', args: { file_path: 'src/a.js' }, text: readResultText(FILE, LINES) };
const asAssistant = { step: { turn: 2, step: 3 }, pruned: null };

// The guard with every service a stand-in, each overridable; `appended` collects the records it appends and `options.session` the session the executions run in.
function rig({ mode = 'on', view = viewAfter([READ_A]), facts, nodes = [10], fs, tree, append } = {}) {
  const appended = [];
  const session = { id: SESSION_ID, header: { cwd: CWD }, surface: { nodes } };
  const factsOf = facts === undefined ? new Map(nodes.map(seq => [seq, asAssistant])) : facts;
  const guard = createReadGuard({
    readMode: () => ({ mode }),
    surfaceView: () => view,
    eventFacts: () => factsOf,
    workingTree: tree ?? treeOf({ [FILE]: textOf(LINES), [OTHER]: textOf(LINES) }),
    fsOf: () => fs ?? { processPathFromHostPath: key => key, resolve: async mapped => ({ target: mapped }), processPath: target => target.target },
    appendPluginRecord: append ?? ((owner, type, data) => { appended.push({ owner, type, data }); return appended.length; }),
  });
  return { guard, session, appended };
}

const valueOf = (lines, path = FILE) => ({ path, offset: lines[0]?.number ?? 1, lines, totalLines: LINES.length });
const execOf = (session, overrides = {}) => ({
  name: 'read', callId: 'c1', arguments: { file_path: 'src/a.js' }, agent: { session }, signal: new AbortController().signal, ...overrides,
});
const successOf = (lines, overrides = {}) => ({ isError: false, value: valueOf(lines), content: [{ type: 'text', text: 'file text' }], ...overrides });
const ACCEPT = { kind: 'accept' };
const blockOf = async (guard, exec, result, decision = ACCEPT) => guard.postExecute(exec, result, async () => decision);

function diagnostics() {
  const lines = [];
  mock.method(console, 'error', (line) => { lines.push(String(line)); });
  return lines;
}

describe('a read whose every line the context holds', () => {
  test('is blocked as an error whose one text block is the feedback of its lines and its path as the model wrote it, and the block is recorded once it reached the model', async () => {
    const { guard, session, appended } = rig();
    const exec = execOf(session);
    const decision = await blockOf(guard, exec, successOf(shown(LINES)));
    assert.equal(decision.kind, 'block');
    assert.deepEqual(decision.feedback, [{ type: 'text', text: readBlockFeedback({ first: 1, last: 5, path: 'src/a.js' }) }]);
    assert.equal(appended.length, 0, 'nothing is recorded before the result stands');
    guard.observeResult(exec, { isError: true, content: decision.feedback });
    assert.equal(appended.length, 1);
    assert.equal(appended[0].owner, session);
    assert.equal(appended[0].type, READ_BLOCK_RECORD_TYPE);
    assert.deepEqual(appended[0].data, { v: 1, turn: 2, step: 3, callId: 'c1', path: 'src/a.js', first: 1, last: 5 });
    assert.ok(isReadBlockRecord(appended[0].data));
  });

  test('is blocked over the window it returned, and the contexts its decision carried stay with the block', async () => {
    const { guard, session } = rig();
    const contexts = [{ role: 'user', content: [] }];
    const decision = await blockOf(guard, execOf(session), successOf(shown(LINES.slice(1, 4), 2)), { kind: 'accept', additionalContexts: contexts });
    assert.equal(decision.kind, 'block');
    assert.equal(decision.additionalContexts, contexts);
    assert.deepEqual(decision.feedback, [{ type: 'text', text: readBlockFeedback({ first: 2, last: 4, path: 'src/a.js' }) }]);
  });

  test('is blocked when lines of the file come from a `cat` of it, since the view proves those lines whoever showed them', async () => {
    const view = viewAfter([{ name: 'bash', args: { command: 'cat src/a.js' }, text: textOf(LINES) }]);
    const { guard, session } = rig({ view });
    assert.equal((await blockOf(guard, execOf(session), successOf(shown(LINES)))).kind, 'block');
  });

  test('is blocked under the key of a symlink when the execution world prints the real path of it', async () => {
    const LINK = `${CWD}/link.js`;
    const view = viewAfter([{ name: 'read', args: { file_path: 'link.js' }, text: readResultText(LINK, LINES) }], { [LINK]: textOf(LINES) });
    const fs = { processPathFromHostPath: key => key, resolve: async mapped => ({ target: mapped.replace('link.js', 'src/a.js') }), processPath: target => target.target };
    const { guard, session } = rig({ view, fs, tree: treeOf({ [LINK]: textOf(LINES) }) });
    const exec = execOf(session, { arguments: { file_path: 'link.js' } });
    const decision = await blockOf(guard, exec, { ...successOf(shown(LINES)), value: valueOf(shown(LINES), FILE) });
    assert.equal(decision.kind, 'block');
  });
});

describe('a read of a path with spaces', () => {
  const SPACED = `${CWD}/my docs/guide notes.js`;
  const COPY = `${CWD}/copy docs/guide notes.js`;
  const files = { [SPACED]: textOf(LINES), [COPY]: textOf(LINES) };
  const view = () => viewAfter([{ name: 'read', args: { file_path: 'my docs/guide notes.js' }, text: readResultText(SPACED, LINES) }], files);
  const execFor = (session, argument) => execOf(session, { arguments: { file_path: argument } });

  test('is blocked when the original was read before, and the copy of the same text that was never read is let through', async () => {
    const original = rig({ view: view(), tree: treeOf(files) });
    const block = await blockOf(original.guard, execFor(original.session, 'my docs/guide notes.js'), { ...successOf(shown(LINES)), value: valueOf(shown(LINES), SPACED) });
    assert.equal(block.kind, 'block');

    const copy = rig({ view: view(), tree: treeOf(files) });
    const result = { ...successOf(shown(LINES)), value: valueOf(shown(LINES), COPY) };
    assert.equal(await blockOf(copy.guard, execFor(copy.session, 'copy docs/guide notes.js'), result), ACCEPT);
  });

  test('lets through a line the original showed no one but its footer repeated, and blocks the line the window did show', async () => {
    const CUT = [LINES[0], '(Showing lines 1-1 of 2. Use offset=2 to continue.)'];
    const cutFiles = { [SPACED]: textOf(CUT) };
    const cutView = () => viewAfter([{
      name: 'read', args: { file_path: 'my docs/guide notes.js', limit: 1 }, text: readResultText(SPACED, CUT, { from: 1, to: 1 }),
    }], cutFiles);
    const readOf = lines => ({ ...successOf(shown(lines)), value: { ...valueOf(shown(lines), SPACED), totalLines: CUT.length } });

    const whole = rig({ view: cutView(), tree: treeOf(cutFiles) });
    assert.equal(await blockOf(whole.guard, execFor(whole.session, 'my docs/guide notes.js'), readOf(CUT)), ACCEPT);

    const first = rig({ view: cutView(), tree: treeOf(cutFiles) });
    assert.equal((await blockOf(first.guard, execFor(first.session, 'my docs/guide notes.js'), readOf(CUT.slice(0, 1)))).kind, 'block');
  });
});

describe('a read the guard lets through unchanged', () => {
  const passes = async (setup, result, { exec: overrides, decision = ACCEPT } = {}) => {
    const { guard, session, appended } = setup;
    const exec = execOf(session, overrides);
    assert.equal(await blockOf(guard, exec, result, decision), decision, 'the very decision the listeners behind it came to');
    guard.observeResult(exec, result);
    assert.equal(appended.length, 0);
  };

  test('when one line is not held, another has other text, a long line was cut, or the read returned no line', async () => {
    const changed = [LINES[0], 'export const beta = 20;', ...LINES.slice(2)];
    await passes(rig(), successOf(shown([...LINES, 'export const zeta = 6;'])));
    await passes(rig(), successOf(shown(changed)));
    await passes(rig(), successOf(shown([LINES[0], `${LINES[1].slice(0, 8)}... (line truncated to 8 chars)`, ...LINES.slice(2)])));
    await passes(rig(), successOf([]));
  });

  test('when its mode is off or invalid, it is nested in a transport call, it failed, its signal was cancelled or a listener behind it replaced its content, value or decision', async () => {
    const ok = successOf(shown(LINES));
    await passes(rig({ mode: 'off' }), ok);
    await passes(rig({ mode: 'invalid' }), ok);
    await passes(rig(), ok, { exec: { parent: {} } });
    await passes(rig(), { ...ok, isError: true });
    await passes(rig(), ok, { exec: { signal: AbortSignal.abort() } });
    await passes(rig(), ok, { decision: { kind: 'accept', content: [{ type: 'text', text: 'spilled' }] } });
    await passes(rig(), ok, { decision: { kind: 'accept', value: { path: FILE } } });
    await passes(rig(), ok, { decision: { kind: 'block', feedback: [{ type: 'text', text: 'other' }] } });
    await passes(rig(), ok, { exec: { name: 'grep' } });
  });

  test('when the result\'s value is no read value, and no line is written for it', async () => {
    const lines = diagnostics();
    const ok = successOf(shown(LINES));
    await passes(rig(), { ...ok, value: 'not a read value' });
    await passes(rig(), { ...ok, value: { path: FILE, offset: 1, lines: [{ number: 'one', text: 1 }], totalLines: 1 } });
    mock.restoreAll();
    assert.deepEqual(lines, []);
  });

  test('when the file is one the view proves nothing of, whatever it proves of another', async () => {
    await passes(rig(), { ...successOf(shown(LINES)), value: valueOf(shown(LINES), OTHER) }, { exec: { arguments: { file_path: 'src/b.js' } } });
    await passes(rig(), successOf(shown(LINES)), { exec: { arguments: {} } });
  });
});

describe('the lines the view proves are the lines a call showed as they stand', () => {
  const ABOVE = 'export const zero = 0;';
  const inserted = [ABOVE, ...LINES];
  const TAGGED = [...LINES.slice(0, 2), "const closing = '</system-reminder>';", ...LINES.slice(3)];
  const LONG = Array.from({ length: 10 }, (_, index) => `export const item${index + 1} = ${index + 1};`);
  const LONG_TAGGED = LONG.map((text, index) => (index === 4 ? "const closing = '</system-reminder>';" : text));
  const readOf = (lines, window) => ({ name: 'read', args: { file_path: 'src/a.js', ...window?.args }, text: readResultText(FILE, lines, window?.range) });

  test('a line with the reminder\'s closing tag is no line held: a read of it is no block, and where the lines around it are the share it is the overlap of the others', async () => {
    const lines = diagnostics();
    const tagged = rig({ view: viewAfter([readOf(TAGGED)], { [FILE]: textOf(TAGGED) }), tree: treeOf({ [FILE]: textOf(TAGGED) }) });
    const exec = execOf(tagged.session);
    const taggedResult = successOf(shown(TAGGED));
    assert.equal((await blockOf(tagged.guard, exec, taggedResult)).kind, 'accept', 'four of five lines are held');
    tagged.guard.observeResult(exec, { isError: false, value: structuredClone(taggedResult.value), content: structuredClone(taggedResult.content) });
    assert.equal(tagged.appended.length, 0, 'below the share, nothing is recorded once the same result stands');
    const long = rig({ view: viewAfter([readOf(LONG_TAGGED)], { [FILE]: textOf(LONG_TAGGED) }), tree: treeOf({ [FILE]: textOf(LONG_TAGGED) }) });
    const longExec = execOf(long.session);
    const result = successOf(shown(LONG_TAGGED));
    assert.equal(await blockOf(long.guard, longExec, result), ACCEPT, 'nine of ten lines are held: the share, and no block');
    long.guard.observeResult(longExec, { isError: false, value: structuredClone(result.value), content: structuredClone(result.content) });
    assert.deepEqual(long.appended.map(({ type }) => type), [READ_OVERLAP_RECORD_TYPE]);
    mock.restoreAll();
    assert.deepEqual(lines, []);
  });

  test('a line that moved since it was shown is no line held, so a read of the whole file is let through, while the line the touching call showed at its own number is held', async () => {
    const touched = viewAfter([
      READ_A,
      { files: { [FILE]: textOf(inserted) }, ...readOf(inserted, { args: { offset: 1, limit: 1 }, range: { from: 1, to: 1 } }) },
    ], { [FILE]: textOf(LINES) });
    const whole = rig({ view: touched, tree: treeOf({ [FILE]: textOf(inserted) }) });
    assert.equal((await blockOf(whole.guard, execOf(whole.session), successOf(shown(inserted)))).kind, 'accept', 'one of six lines is held');
    const alone = rig({ view: touched, tree: treeOf({ [FILE]: textOf(inserted) }) });
    const decision = await blockOf(alone.guard, execOf(alone.session), { ...successOf(shown([ABOVE])), value: { ...valueOf(shown([ABOVE])), totalLines: inserted.length } });
    assert.equal(decision.kind, 'block');
  });
});

describe('the sources of the surface leave a line unproven', () => {
  // A source of the surface that writes the lines of file A as they stand, and the ones that take a line of it away.
  const carrier = (entry = {}) => source(wrote(FILE, LINES, entry));
  const taking = (entry) => source({ path: FILE, displayPath: FILE, ...entry });
  const removal = { ...source(), removed: [FILE] };
  const blocksWith = async (sources, lines = shown(LINES), options = {}) => {
    const { guard, session } = rig({ view: viewWith(sources, options) });
    return (await blockOf(guard, execOf(session), successOf(lines))).kind;
  };

  test('a source that shows every line it writes is a block, and one that left a line out of its body, or withdrew it, is no proof of it', async () => {
    assert.equal(await blocksWith([carrier()]), 'block');
    assert.equal(await blocksWith([carrier({ omit: [3] })]), 'accept');
    assert.equal(await blocksWith([carrier(), taking({ withdraw: [4] })]), 'accept');
    assert.equal(await blocksWith([carrier({ omit: [3] })], shown(LINES.slice(3), 4)), 'block', 'a read of other lines is not in doubt');
  });

  test('the line a source left out of its body is proven by another source that writes it, or by a read that showed it, and by no more', async () => {
    assert.equal(await blocksWith([carrier({ omit: [3] }), source(wrote(FILE, LINES.slice(0, 3)))]), 'block', 'one source omits it, the other writes it');
    assert.equal(await blocksWith([carrier({ omit: [3] })], shown(LINES), { calls: [{ ...READ_A, callId: 'c0' }] }), 'block', 'the read of the file showed it');
    assert.equal(await blocksWith([carrier({ omit: [3] }), carrier({ omit: [3] })]), 'accept', 'every source that writes it omits it');
  });

  test('a file a later source removed, or one the chain carries unreadable or empty, is not judged, and one it carries readable again is', async () => {
    assert.equal(await blocksWith([carrier(), removal]), 'accept');
    assert.equal(await blocksWith([carrier(), taking({ state: 'unreadable', reason: 'missing' })]), 'accept');
    assert.equal(await blocksWith([carrier(), taking({ state: 'empty' })]), 'accept');
    assert.equal(await blocksWith([carrier(), removal, carrier()]), 'block');
  });

  test('a withdrawn line takes the proof of an original read with it, and a read that shows it again gives it back', async () => {
    const calls = [{ ...READ_A, callId: 'c0' }];
    assert.equal(await blocksWith([taking({ withdraw: [2] })], shown(LINES), { calls }), 'accept');
    assert.equal(await blocksWith([taking({ withdraw: [2] })], shown(LINES.slice(2), 3), { calls }), 'block');
  });
});

describe('the proof of a line is the chain\'s and not the disk\'s', () => {
  // The model read the file as A; behind it the file became B, the seal's carrier wrote B, and the file became A again.
  const B_LINES = [LINES[0], 'export const beta = 22;', 'export const gamma = 33;', LINES[3], LINES[4]];
  const sealed = () => rig({ view: viewWith([source(wrote(FILE, B_LINES))], { calls: [{ ...READ_A, callId: 'c0' }], rebase: true }) });
  const readOf = async (setup, lines, from = 1) => (await blockOf(setup.guard, execOf(setup.session), successOf(shown(lines, from)))).kind;

  test('a read of A is no block where the carrier wrote B, whatever the disk says, and a line both showed is one', async () => {
    const setup = sealed();
    assert.equal(await readOf(setup, LINES), 'accept', 'the original read is no proof once its result is off the surface');
    assert.equal(await readOf(setup, LINES.slice(1, 3), 2), 'accept', 'the lines of A the carrier wrote otherwise');
    assert.equal(await readOf(setup, LINES.slice(0, 1)), 'block', 'the line both have: the carrier showed it');
    assert.equal(await readOf(setup, B_LINES), 'block', 'and B, which the carrier showed whole');
  });
});

describe('a pruner\'s replacement result on the surface', () => {
  const calls = [{ ...READ_A, callId: 'c0' }, { name: 'read', args: { file_path: 'src/b.js' }, text: readResultText(OTHER, LINES), callId: 'c1' }];
  const readB = successOf(shown(LINES)).value;
  const files = { [FILE]: textOf(LINES), [OTHER]: textOf(LINES) };
  const blocksRead = async (setup, file = 'src/a.js') => {
    const result = file === 'src/a.js' ? successOf(shown(LINES)) : { ...successOf(shown(LINES)), value: { ...readB, path: OTHER } };
    return (await blockOf(setup.guard, execOf(setup.session, { arguments: { file_path: file } }), result)).kind;
  };

  test('lets through the read of a file its call was attributed to, and no other', async () => {
    const setup = rig({ view: viewWith([], { calls, pruned: [idOf('c0')], files }) });
    assert.equal(await blocksRead(setup), 'accept');
    assert.equal(await blocksRead(setup, 'src/b.js'), 'block');
    const none = rig({ view: viewWith([], { calls, pruned: [], files }) });
    assert.equal(await blocksRead(none), 'block', 'a surface that holds no replacement leaves the proof as it was');
  });

  test('lets every read through, with no line written, when a replaced call has no fact in the epoch, and a source of the surface does not change it', async () => {
    const lines = diagnostics();
    const setup = rig({ view: viewWith([source(wrote(FILE, LINES))], { calls, pruned: [idOf('lost')], files }) });
    for (let again = 0; again < 2; again += 1) {
      assert.equal(await blocksRead(setup), 'accept');
      assert.equal(await blocksRead(setup, 'src/b.js'), 'accept');
    }
    mock.restoreAll();
    assert.deepEqual(lines, []);
  });
});

describe('every doubt of the guard lets the read through', () => {
  test('a path the execution world does not map to the file the matcher resolved and a missing fs service are one line each, once every line is held', async () => {
    const lines = diagnostics();
    const wrong = rig({ fs: { processPathFromHostPath: key => key, resolve: async mapped => ({ target: mapped }), processPath: () => '/elsewhere/a.js' } });
    assert.equal((await blockOf(wrong.guard, execOf(wrong.session), successOf(shown(LINES)))).kind, 'accept');
    const unmapped = rig({ fs: { processPathFromHostPath: () => undefined, resolve: async () => ({}), processPath: () => FILE } });
    assert.equal((await blockOf(unmapped.guard, execOf(unmapped.session), successOf(shown(LINES)))).kind, 'accept');
    const noFs = createReadGuard({ readMode: () => ({ mode: 'on' }), surfaceView: () => viewAfter([READ_A]), eventFacts: () => new Map([[10, asAssistant]]), workingTree: treeOf({ [FILE]: textOf(LINES) }), fsOf: () => undefined, appendPluginRecord: () => 0 });
    const session = { id: SESSION_ID, header: { cwd: CWD }, surface: { nodes: [10] } };
    assert.equal((await noFs.postExecute(execOf(session), successOf(shown(LINES)), async () => ACCEPT)).kind, 'accept');
    mock.restoreAll();
    assert.equal(lines.length, 3);
    assert.ok(lines.every(line => line.includes('read_guard_unmapped')));
  });

  test('a read the guard would not block is let through with no line, whether or not the execution world maps its path', async () => {
    const lines = diagnostics();
    const changed = [LINES[0], 'export const beta = 20;', ...LINES.slice(2)];
    const wrong = rig({ fs: { processPathFromHostPath: () => undefined, resolve: async () => ({}), processPath: () => '/elsewhere/a.js' } });
    assert.equal((await blockOf(wrong.guard, execOf(wrong.session), successOf(shown(changed)))).kind, 'accept');
    assert.equal((await blockOf(wrong.guard, execOf(wrong.session), successOf([]))).kind, 'accept');
    const nowhere = rig({ tree: treeOf({}) });
    const exec = execOf(nowhere.session, { arguments: { file_path: 'missing.js' } });
    assert.equal((await blockOf(nowhere.guard, exec, successOf(shown(LINES)))).kind, 'accept');
    const noCwd = rig();
    noCwd.session.header = {};
    assert.equal((await blockOf(noCwd.guard, execOf(noCwd.session), successOf(shown(LINES)))).kind, 'accept');
    mock.restoreAll();
    assert.deepEqual(lines, []);
  });

  test('a watcher that is not live, or one whose facts are missing, lets the read through with no line, the entry\'s own failure being the table\'s to report', async () => {
    const lines = diagnostics();
    for (const setup of [rig({ view: null }), rig({ facts: null })]) {
      for (let again = 0; again < 3; again += 1) assert.equal((await blockOf(setup.guard, execOf(setup.session), successOf(shown(LINES)))).kind, 'accept');
    }
    mock.restoreAll();
    assert.deepEqual(lines, []);
  });

  test('a view that cannot be read, the watcher\'s own unknown one, lets the read through with no line', async () => {
    const lines = diagnostics();
    const unknown = rig({ view: UNKNOWN_VIEW });
    for (let again = 0; again < 2; again += 1) assert.equal((await blockOf(unknown.guard, execOf(unknown.session), successOf(shown(LINES)))).kind, 'accept');
    mock.restoreAll();
    assert.deepEqual(lines, []);
  });

  test('a surface with no counted step is one line a read', async () => {
    const lines = diagnostics();
    const noStep = rig({ facts: new Map([[10, { step: null, pruned: null }]]) });
    for (let again = 0; again < 2; again += 1) assert.equal((await blockOf(noStep.guard, execOf(noStep.session), successOf(shown(LINES)))).kind, 'accept');
    mock.restoreAll();
    assert.equal(lines.length, 2);
    assert.ok(lines.every(line => line.includes('read_guard_unavailable')));
  });

  test('a service that throws is one line each time and the read stands', async () => {
    const lines = diagnostics();
    const guard = createReadGuard({
      readMode: () => ({ mode: 'on' }), surfaceView: () => { throw new Error('view is gone'); }, eventFacts: () => new Map(),
      workingTree: treeOf({ [FILE]: textOf(LINES) }), fsOf: () => ({ processPathFromHostPath: key => key, resolve: async mapped => ({ target: mapped }), processPath: target => target.target }), appendPluginRecord: () => 0,
    });
    const session = { id: SESSION_ID, header: { cwd: CWD }, surface: { nodes: [] } };
    for (let again = 0; again < 2; again += 1) assert.equal((await blockOf(guard, execOf(session), successOf(shown(LINES)))).kind, 'accept');
    mock.restoreAll();
    assert.equal(lines.length, 2);
    assert.ok(lines.every(line => line.includes('read_guard_failed') && line.includes('view is gone')));
  });
});

describe('the step a block is recorded under', () => {
  test('is the one the latest counted assistant message of the surface completes, whatever results and earlier steps stand around it', async () => {
    const counted = (turn, step) => ({ step: { turn, step }, pruned: null });
    const facts = new Map([[10, counted(1, 1)], [11, { step: null, pruned: null }], [12, counted(2, 4)], [13, { step: null, pruned: null }]]);
    const { guard, session, appended } = rig({ nodes: [10, 11, 12, 13], facts });
    const exec = execOf(session);
    const decision = await blockOf(guard, exec, successOf(shown(LINES)));
    guard.observeResult(exec, { isError: true, content: decision.feedback });
    assert.deepEqual(appended[0].data, { v: 1, turn: 2, step: 4, callId: 'c1', path: 'src/a.js', first: 1, last: 5 });
  });
});

describe('the record of a block', () => {
  const blocked = async (setup = rig()) => {
    const exec = execOf(setup.session);
    const decision = await blockOf(setup.guard, exec, successOf(shown(LINES)));
    return { ...setup, exec, decision };
  };

  test('is left by no result another listener changed, and a result the guard never blocked has none', async () => {
    const one = await blocked();
    one.guard.observeResult(one.exec, { isError: false, content: [{ type: 'text', text: 'file text' }] });
    const two = await blocked();
    two.guard.observeResult(two.exec, { isError: true, content: [{ type: 'text', text: 'Error: another listener said so' }] });
    const stranger = rig();
    stranger.guard.observeResult(execOf(stranger.session), { isError: true, content: one.decision.feedback });
    assert.equal(one.appended.length + two.appended.length + stranger.appended.length, 0);
  });

  test('is written once, and a record that cannot be appended is one line and no throw', async () => {
    const lines = diagnostics();
    const failing = await blocked(rig({ append: () => { throw new Error('log is closed'); } }));
    failing.guard.observeResult(failing.exec, { isError: true, content: failing.decision.feedback });
    const twice = await blocked();
    twice.guard.observeResult(twice.exec, { isError: true, content: twice.decision.feedback });
    twice.guard.observeResult(twice.exec, { isError: true, content: twice.decision.feedback });
    mock.restoreAll();
    assert.equal(twice.appended.length, 1);
    assert.equal(lines.length, 1);
    assert.match(lines[0], /read_guard_record_failed.*log is closed/);
  });
});

describe('a read whose lines the context holds in large part', () => {
  const LONG = Array.from({ length: 10 }, (_, index) => `export const item${index + 1} = ${index + 1};`);
  const longView = () => viewAfter([{ name: 'read', args: { file_path: 'src/a.js' }, text: readResultText(FILE, LONG) }], { [FILE]: textOf(LONG) });
  const longRig = (options = {}) => rig({ view: longView(), tree: treeOf({ [FILE]: textOf(LONG) }), ...options });
  // The read of `LONG` with the lines at `numbers` (1-based) changed.
  const changedAt = (...numbers) => LONG.map((text, index) => (numbers.includes(index + 1) ? `${text} // changed` : text));
  // The result the loop hands `tools/result`: its own objects, equal in structure to the candidate's.
  const finalOf = result => ({ isError: false, value: structuredClone(result.value), content: structuredClone(result.content) });
  const warned = async (setup, lines, { exec: overrides, final = finalOf } = {}) => {
    const exec = execOf(setup.session, overrides);
    const result = successOf(shown(lines));
    const decision = await blockOf(setup.guard, exec, result);
    setup.guard.observeResult(exec, final(result));
    return decision;
  };

  test('is recorded, once its final result stands, as the call alone, and the result goes on as it was, at exactly the share the threshold names', async () => {
    const setup = longRig();
    const exec = execOf(setup.session);
    const result = successOf(shown(changedAt(4)));
    assert.equal(await blockOf(setup.guard, exec, result), ACCEPT, 'the very decision the listeners behind it came to');
    assert.equal(setup.appended.length, 0, 'nothing is recorded before the result stands');
    setup.guard.observeResult(exec, finalOf(result));
    assert.equal(setup.appended.length, 1);
    assert.equal(setup.appended[0].owner, setup.session);
    assert.equal(setup.appended[0].type, READ_OVERLAP_RECORD_TYPE);
    assert.deepEqual(setup.appended[0].data, { v: 1, turn: 2, step: 3, callId: 'c1' });
    assert.ok(isReadOverlapRecord(setup.appended[0].data));
    setup.guard.observeResult(exec, finalOf(result));
    assert.equal(setup.appended.length, 1, 'a result is observed once');
  });

  test('is not recorded below the threshold, and no execution world is asked for a path then', async () => {
    const lines = diagnostics();
    const asked = [];
    const fs = { processPathFromHostPath: (key) => { asked.push(key); return key; }, resolve: async mapped => ({ target: mapped }), processPath: target => target.target };
    const below = longRig({ fs });
    assert.equal((await warned(below, changedAt(4, 7))).kind, 'accept');
    assert.deepEqual(asked, []);
    assert.equal(below.appended.length, 0);
    const at = longRig({ fs });
    await warned(at, changedAt(4));
    assert.equal(asked.length, 1, 'the share reached asks for the file once');
    assert.equal(at.appended.length, 1);
    mock.restoreAll();
    assert.deepEqual(lines, []);
  });

  test('is a block only where every line is held, and a block leaves no overlap record', async () => {
    const setup = longRig();
    const exec = execOf(setup.session);
    const decision = await blockOf(setup.guard, exec, successOf(shown(LONG)));
    assert.equal(decision.kind, 'block');
    setup.guard.observeResult(exec, { isError: true, content: decision.feedback });
    assert.deepEqual(setup.appended.map(({ type }) => type), [READ_BLOCK_RECORD_TYPE]);
  });

  test('counts a line a carrier omitted or withdrew as no hit, and a read held throughout but for such a line is let through with the warning', async () => {
    const carrier = (entry = {}) => source(wrote(FILE, LONG, entry));
    const taking = entry => source({ path: FILE, displayPath: FILE, ...entry });
    const one = longRig({ view: viewWith([carrier({ omit: [3] })]) });
    assert.equal((await warned(one, LONG)).kind, 'accept', 'every line held, one of them in doubt: no block');
    assert.deepEqual(one.appended.map(({ type }) => type), [READ_OVERLAP_RECORD_TYPE]);
    const withdrawn = longRig({ view: viewWith([carrier(), taking({ withdraw: [3] })]) });
    await warned(withdrawn, LONG);
    assert.equal(withdrawn.appended.length, 1);
    const two = longRig({ view: viewWith([carrier({ omit: [3] }), taking({ withdraw: [5] })]) });
    await warned(two, LONG);
    assert.equal(two.appended.length, 0, 'two of ten are in doubt');
  });

  test('is not recorded where the file is in doubt: a carrier chain that no longer carries it, a pruner\'s result that may have cut it, or a mapping, a step or a fact the guard lacks', async () => {
    const lines = diagnostics();
    const removal = { ...source(), removed: [FILE] };
    const gone = longRig({ view: viewWith([source(wrote(FILE, LONG)), removal]) });
    await warned(gone, changedAt(4));
    const cut = longRig({ view: viewWith([], { calls: [{ name: 'read', args: { file_path: 'src/a.js' }, text: readResultText(FILE, LONG), callId: 'c0' }], pruned: [idOf('c0')], files: { [FILE]: textOf(LONG) } }) });
    await warned(cut, changedAt(4));
    const noStep = longRig({ facts: new Map([[10, { step: null, pruned: null }]]) });
    await warned(noStep, changedAt(4));
    const noFact = longRig({ view: viewWith([source(wrote(FILE, LONG))], { pruned: [idOf('lost')] }) });
    await warned(noFact, changedAt(4));
    const unmapped = longRig({ fs: { processPathFromHostPath: key => key, resolve: async mapped => ({ target: mapped }), processPath: () => '/elsewhere/a.js' } });
    await warned(unmapped, changedAt(4));
    for (const setup of [gone, cut, noStep, noFact, unmapped]) assert.equal(setup.appended.length, 0);
    mock.restoreAll();
    assert.deepEqual(lines.map(line => /read_guard_\w+/.exec(line)[0]), ['read_guard_unavailable', 'read_guard_unmapped'], 'one line a degraded candidate that a step or a mapping decided; a carrier chain, a pruned file and a replaced result with no fact are no degradation');
  });

  test('is not recorded for a read that failed, was cancelled, was rewritten by a listener or whose final result is another read', async () => {
    const base = longRig();
    const result = successOf(shown(changedAt(4)));
    const finals = {
      failed: { ...finalOf(result), isError: true },
      'another text': { ...finalOf(result), content: [{ type: 'text', text: 'rewritten' }] },
      'another value': { ...finalOf(result), value: valueOf(shown(changedAt(4, 5))) },
      'another path': { ...finalOf(result), value: valueOf(shown(changedAt(4)), OTHER) },
      'one line less': { ...finalOf(result), value: valueOf(shown(changedAt(4)).slice(1)) },
      'no value': { isError: false, content: result.content },
    };
    for (const [name, final] of Object.entries(finals)) {
      const setup = longRig();
      const exec = execOf(setup.session);
      await blockOf(setup.guard, exec, result);
      setup.guard.observeResult(exec, final);
      assert.equal(setup.appended.length, 0, name);
    }
    for (const [name, overrides, decision] of [
      ['cancelled', { signal: AbortSignal.abort() }, ACCEPT],
      ['content replaced', {}, { kind: 'accept', content: [{ type: 'text', text: 'spilled' }] }],
      ['value replaced', {}, { kind: 'accept', value: { path: FILE } }],
      ['blocked behind', {}, { kind: 'block', feedback: [{ type: 'text', text: 'other' }] }],
      ['nested', { parent: {} }, ACCEPT],
      ['another tool', { name: 'grep' }, ACCEPT],
    ]) {
      const setup = longRig();
      const exec = execOf(setup.session, overrides);
      await blockOf(setup.guard, exec, result, decision);
      setup.guard.observeResult(exec, finalOf(result));
      assert.equal(setup.appended.length, 0, name);
    }
    for (const mode of ['off', 'invalid']) {
      const setup = longRig({ mode });
      await warned(setup, changedAt(4));
      assert.equal(setup.appended.length, 0, mode);
    }
    const stranger = longRig();
    stranger.guard.observeResult(execOf(stranger.session), finalOf(result));
    assert.equal(base.appended.length + stranger.appended.length, 0, 'a result the guard never judged has none');
  });

  test('is one line and no throw when the record cannot be appended, and nothing when the watcher is not live', async () => {
    const lines = diagnostics();
    await warned(longRig({ append: () => { throw new Error('log is closed'); } }), changedAt(4));
    for (const setup of [longRig({ view: null }), longRig({ facts: null })]) {
      await warned(setup, changedAt(4));
      assert.equal(setup.appended.length, 0);
    }
    mock.restoreAll();
    assert.equal(lines.length, 1);
    assert.match(lines[0], /read_guard_record_failed.*log is closed/);
  });
});
