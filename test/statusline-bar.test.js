import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BR_AMBER, BR_RED, uAtBr } from '../lib/bill-regret.js';
import { inlineBar, lightThemeOf, statusLineRuns } from '../lib/statusline-bar.js';

const textOf = runs => runs.map(run => run.text).join('');
const bar = labels => inlineBar({ width: 10, labels, segments: [{ to: 1 }] });

test('a number sits left of its position, else right of it', () => {
  assert.equal(textOf(bar([{ at: 0.7, text: '70%' }])), '    70%   ');
  assert.equal(textOf(bar([{ at: 0.1, text: '10%' }])), ' 10%      ');
});

const reading = (over = {}) => ({
  reliable: true, model: 'm', L: 120_000, B: 40_000, lamp: 'amber', phase: 0.5, br: 0.14, u: 1, gEma: 2100,
  alert: null, mf: 0.3, laps: 0, hot: false, port: 41234, ...over,
});

test('the u bar lights a zone colour exactly from the position where the lamp enters that zone', () => {
  // The bars are the runs that carry a ground: the u bar comes first, then the wallet bar.
  const barsOf = over => statusLineRuns(reading(over), { light: false })[0]
    .reduce((bars, run) => {
      if (run.backgroundColor === undefined) bars.push([]);
      else bars.at(-1).push(run);
      return bars;
    }, [[]])
    .filter(bar => bar.length > 0);
  for (const [lamp, target] of [['amber', BR_AMBER], ['red', BR_RED]]) {
    const zoneColour = barsOf({ lamp })[1][0].backgroundColor;
    const lit = u => barsOf({ lamp, u })[0].some(run => run.backgroundColor === zoneColour);
    assert.equal(lit(uAtBr(0.3, target) * 0.85), false, `${lamp} not yet entered`);
    assert.equal(lit(uAtBr(0.3, target) * 1.15), true, `${lamp} entered`);
  }
});

test('a reading still measuring draws no number, only the notice and the dashboard link', () => {
  const lines = statusLineRuns({ ...reading(), reliable: false, lamp: null, phase: null, br: null, u: null, gEma: null }, { light: false });
  assert.deepEqual(lines.map(textOf), ['measuring… :41234']);
  assert.equal(lines[0].at(-1).href, 'http://127.0.0.1:41234');
});

test('without colour, the level and the zone are drawn in characters, on the plain line with the dashboard URL', () => {
  const lines = statusLineRuns(reading({ alert: 'reminder' }), { light: false, color: false });
  assert.deepEqual(lines.flat().filter(run => run.color !== undefined || run.backgroundColor !== undefined), []);
  const [first, second] = lines.map(textOf);
  assert.match(first, /🟡 ▓+░+50%/);
  assert.match(first, / http:\/\/127\.0\.0\.1:41234$/);
  assert.equal(second, '↻ reminder');
});

test('a light theme reads light, and auto goes by the terminal background', () => {
  assert.equal(lightThemeOf('light-daltonized'), true);
  assert.equal(lightThemeOf('dark', '0;15'), false);
  assert.equal(lightThemeOf('auto', '0;15'), true);
  assert.equal(lightThemeOf('auto', '15;0'), false);
  assert.equal(lightThemeOf('auto', undefined), false);
  assert.equal(lightThemeOf(undefined, '0;15'), false);
});
