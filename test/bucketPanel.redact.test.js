import { test } from 'node:test';
import assert from 'node:assert/strict';
import { redactCmd } from '../public/elements/bucketPanel.js';

test('redactCmd: masks secrets, home dirs, user@ip', () => {
  assert.match(redactCmd('AWS_SECRET=abc123 npm run'), /AWS_SECRET=\*\*\*/);
  assert.match(redactCmd('API_TOKEN=xyz'), /API_TOKEN=\*\*\*/);
  assert.match(redactCmd('cat /home/alice/.ssh/id'), /~\/\.ssh\/id/);
  assert.match(redactCmd('scp user@10.0.0.1:/x .'), /\*\*\*@<ip>/);
});

test('redactCmd: leaves ordinary commands unchanged', () => {
  assert.equal(redactCmd('npm test'), 'npm test');
});
