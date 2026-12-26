import test from 'node:test';
import assert from 'node:assert/strict';
import { renderLB, renderDelta, renderBackstopProgress, renderU, renderMeterV3 } from '../lib/statusline-format.js';

test('renderLB uses B as denominator label', () => {
  assert.ok(renderLB(142000, 25300).includes('b25')); // L142k/b25.3k form
});

test('renderDelta shows g_ema, no kAvg fallback', () => {
  assert.ok(renderDelta(940).startsWith('Δ'));
  assert.equal(renderDelta(null), 'Δ----');
});

test('renderU prints the stamped u', () => {
  assert.equal(renderU({ u: 1.234 }), 'u1.2');
  assert.equal(renderU({ u: null }), 'u---');
  assert.equal(renderU({ x_display: 2, dhat: 0.5 }), 'u---', 'nothing is derived from the instantaneous read');
});

test('renderBackstopProgress renders the wallet phase as the bar, --% while inactive', () => {
  assert.equal(renderBackstopProgress(null), '░░░░░░░░░░--%');
  assert.equal(renderBackstopProgress(0.37), '▓▓▓░░░░░░░37%');
});
