// The DSH wording table of the carrier and the source kinds whose sources carry evidence.
import test from 'node:test';
import assert from 'node:assert/strict';

import { carriesEvidence, stateCallOf, stateSameOf } from '../lib/harness/dsh/carrier-table.js';
import { INNER_SEAL_KIND } from '../lib/inner-seal/carrier.js';
import { LOAD_MESSAGE_KIND } from '../lib/harness/dsh/load-message.js';

test('carriesEvidence holds for an inner-seal carrier\'s source and for a load\'s read message that states its lines in `paths`, and for no other source', () => {
  assert.equal(carriesEvidence({ kind: INNER_SEAL_KIND, v: 1, slots: [], paths: [] }), true);
  assert.equal(carriesEvidence({ kind: LOAD_MESSAGE_KIND, paths: [] }), true);
  const others = [
    ['a load\'s message with no paths', { kind: LOAD_MESSAGE_KIND }],
    ['a load\'s message whose paths are no list', { kind: LOAD_MESSAGE_KIND, paths: {} }],
    ['a user message', { kind: 'user' }],
    ['a checkpoint', { kind: 'compact-checkpoint', paths: [] }],
    ['no source', undefined],
    ['a null source', null],
  ];
  for (const [why, source] of others) assert.equal(carriesEvidence(source), false, why);
});

// ── The readings of the state items ──────────────────────────────────────────

const callOf = (name, args = {}) => ({ name, arguments: JSON.stringify(args) });
// What the table reads of the original answer `text` of the call `name` with `args`: the item's value, undefined where the answer proves none.
const readOf = (name, args, text) => stateCallOf(callOf(name, args)).read(text);
const GIT_COMMAND = 'git status --short --branch && git log -1 --oneline';
const GIT_OUTPUT = '## main...origin/main\n M a.js\nabc1234 subject\n';

test('S6 workingDirectory: the answer of a `working_directory` call without `cd` is its absolute path as it stands, no trim and no resolve; a path that is not absolute is no proof, and a call with `cd` has no reading', () => {
  assert.equal(readOf('working_directory', {}, '/repo/app'), '/repo/app');
  assert.equal(readOf('working_directory', {}, '/repo/app\n'), '/repo/app\n');
  assert.equal(readOf('working_directory', {}, 'repo/app'), undefined);
  assert.equal(stateCallOf(callOf('working_directory', { cd: '/repo' })).read, undefined);
});

test('S6 subagents: the children listing is the block\'s running rows in order, or the empty sentinel for no row; a row that is inactive, a diagnostic, a continuation line, another shape and another scope are no proof', () => {
  const rows = [{ id: 'agent-1', label: 'review the parser' }, { id: 'agent-2', label: 'port it — twice' }];
  const listing = 'agent-1 [running] — review the parser\nagent-2 [running] — port it — twice';
  assert.deepEqual(readOf('list_agents', {}, listing), rows);
  assert.deepEqual(readOf('list_agents', { scope: 'children' }, listing), rows);
  assert.deepEqual(readOf('list_agents', {}, '(no subagents)'), []);
  const none = [
    ['an inactive row among the running', `${listing}\nagent-3 [inactive] — idle`],
    ['a diagnostic row', `${listing}\nagent-3 [diagnostic: corrupt]`],
    ['a label of two lines', 'agent-1 [running] — review\nthe parser'],
    ['another shape', 'agent-1 is running'],
    ['no text at all', ''],
  ];
  for (const [why, text] of none) assert.equal(readOf('list_agents', {}, text), undefined, why);
  assert.equal(readOf('list_agents', { scope: 'descendants' }, '(no subagents)'), undefined, 'a descendants listing, whatever it shows');
});

test('S6 jobs: the job listing is the block\'s live rows, `{ id, label }` of each running or stopping job, or the empty sentinel; an ended job, a row of another shape and a label of two lines are no proof', () => {
  const rows = [{ id: 'bash-1a2b', label: 'npm run watch' }, { id: 'bash-3c4d', label: 'npm test' }];
  const listing = 'bash-1a2b [bash] running — npm run watch\nbash-3c4d [bash] stopping — npm test';
  assert.deepEqual(readOf('job_list', {}, listing), rows);
  assert.deepEqual(readOf('job_list', {}, '(no background jobs)'), []);
  const none = [
    ['a completed job', `${listing}\nbash-5e6f [bash] completed — npm run build`],
    ['a killed job', `${listing}\nbash-5e6f [bash] killed — npm run build`],
    ['a failed job', `${listing}\nbash-5e6f [bash] failed — npm run build`],
    ['a label of two lines', 'bash-1a2b [bash] running — npm run\nwatch'],
    ['another shape', 'bash-1a2b running'],
  ];
  for (const [why, text] of none) assert.equal(readOf('job_list', {}, text), undefined, why);
});

test('S7 git: the answer of a call the table identifies as a git read is the output as the shared answer rules take it, `pwd` line cut, and the markers of a shell that did not run to its end in the foreground, whatever they say, are no proof', () => {
  const value = '## main...origin/main\n M a.js\nabc1234 subject';
  assert.equal(readOf('bash', { command: GIT_COMMAND }, GIT_OUTPUT), value);
  assert.equal(readOf('bash', { command: `pwd && ${GIT_COMMAND}` }, `/repo\n${GIT_OUTPUT}`), value);
  const markers = [
    ['stderr', `${GIT_OUTPUT}[stderr]\nwarning: refname is ambiguous`],
    ['truncation', `${GIT_OUTPUT}\n[output truncated; full output: /tmp/out.txt]`],
    ['timeout', `${GIT_OUTPUT}[timed out after 5000ms]`],
    ['stop', `${GIT_OUTPUT}[stopped: the user stopped the job]`],
    ['signal', `${GIT_OUTPUT}[killed by signal: SIGTERM]`],
    ['exit', `${GIT_OUTPUT}[exit code: 1]`],
    ['denial', `${GIT_OUTPUT}[sandbox: file access denied under read-only mode]`],
    ['promotion', `${GIT_OUTPUT}[still running after 30000ms; moved to background job bash-1a2b]`],
  ];
  for (const [why, text] of markers) assert.equal(readOf('bash', { command: GIT_COMMAND }, text), undefined, why);
});

test('S5 the comparison handed to the judge is the item\'s own: a value is the same as another by the item\'s `normalize` and `same`, and a value the item refuses or a key it has none of throws', () => {
  assert.equal(stateSameOf('workingDirectory', '/repo', '/repo'), true);
  assert.equal(stateSameOf('workingDirectory', '/repo', '/repo/'), false);
  const agent = { id: 'agent-1', label: 'review' };
  assert.equal(stateSameOf('subagents', [agent], [{ ...agent }]), true);
  assert.equal(stateSameOf('subagents', [agent], [{ id: 'agent-2', label: 'review' }]), false);
  assert.equal(stateSameOf('git', '## main', '## main'), true);
  assert.throws(() => stateSameOf('subagents', [agent], 'agent-1'));
  assert.throws(() => stateSameOf('weather', 'rain', 'rain'));
});
