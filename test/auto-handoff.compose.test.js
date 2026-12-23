// The request of an auxiliary call (`lib/auto-handoff/compose.js`): its cut is where the policy's own start of a handoff in its pause is, and the rest is what the caller gave. Where that start is is `dsh.handoff-gate.test.js`'s, over its facts.
import test from 'node:test';
import assert from 'node:assert/strict';

import { compose } from '../lib/auto-handoff/compose.js';
import { startOf } from '../lib/auto-handoff/phase.js';
import { TURN_SKELETON_TOOL } from '../lib/member-rows.js';
import { alertAt, exchangeAt, inputAt, viewOfFacts } from './helpers/handoff-scenarios.js';

const CALL = { purpose: 'a-purpose', tail: 'the tail', selection: { provider: 'p', model: 'm', reasoningEffort: 'high' } };

test('a session with no handoff in its pause is asked over its whole surface: no cut', () => {
  assert.deepEqual(compose(viewOfFacts([alertAt(1)], [1]), CALL), { ...CALL, cut: null });
});

test('a session whose handoff is in its pause is asked over the surface ahead of the handoff\'s start, whatever else the caller gave', () => {
  const view = viewOfFacts([inputAt(1, 'entry'), ...exchangeAt(5, 6, TURN_SKELETON_TOOL, { toolUseId: '1:1:k' })], [1, 4]);
  const request = compose(view, CALL);
  assert.notEqual(startOf(view), null);
  assert.equal(request.cut, startOf(view));
  assert.deepEqual({ ...request, cut: null }, { ...CALL, cut: null });
});
