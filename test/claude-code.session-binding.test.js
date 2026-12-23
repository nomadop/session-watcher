// The binding's switches over a table whose composition fails on demand: a rejected switch ends the binding, an unfound transcript does not.
import test from 'node:test';
import assert from 'node:assert/strict';

import { createSessionBinding } from '../lib/harness/claude-code/session-binding.js';

const later = () => new Promise(resolve => setImmediate(resolve));

function bindingOf(failing) {
  const binding = createSessionBinding({
    compose: ({ id }) => {
      if (failing.includes(id)) throw new Error(`cannot compose ${id}`);
      return {};
    },
    createSourceDriver: () => ({ advance: () => null }),
    writeDiagnostics: () => {},
  });
  const heard = [];
  const locked = [];
  binding.onFailure(error => heard.push(error.message));
  binding.start('A', null);
  const to = (id, options) => binding.bind(id, { acquire: async session => { locked.push(session); }, ...options });
  return { binding, to, heard, locked };
}

test('a switch whose new session cannot be opened is told to the failure listener, and no switch asked for behind it runs', async () => {
  const { binding, to, heard, locked } = bindingOf(['B']);
  const toB = to('B');
  const toC = to('C');
  await assert.rejects(toB, /cannot compose B/);
  await assert.rejects(toC, /cannot compose B/);
  await assert.rejects(to('D'), /cannot compose B/);
  await later();
  assert.deepEqual(locked, ['B']);
  assert.ok(heard.length > 0 && heard.every(message => message === 'cannot compose B'), `${heard}`);
  assert.equal(binding.busy(), false);
});

test('a switch that finds no transcript is an answer, and the next one runs', async () => {
  const { to, heard } = bindingOf([]);
  assert.deepEqual(await to('B', { requireTranscript: true }), { ok: false, error: 'transcript_not_found' });
  assert.deepEqual(await to('C'), { ok: true, old_session_id: 'A', new_session_id: 'C' });
  await later();
  assert.deepEqual(heard, []);
});
