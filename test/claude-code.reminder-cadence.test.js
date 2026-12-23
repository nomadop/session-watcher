// The Claude Code plugin's `reminderCadence` setting: the manifest's words are DSH's, and each option names one cadence of the wallet clock.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { en } from '../dsh/src/client/locales.js';
import { walletCadenceOfLabel } from '../lib/harness/claude-code/reminder-cadence.js';
import { DEFAULT_WALLET_CADENCE, WALLET_CADENCES } from '../lib/wallet-cadence.js';

const { userConfig } = JSON.parse(readFileSync(new URL('../.claude-plugin/plugin.json', import.meta.url), 'utf8'));
const labelOf = id => en[`settings.cadence.${id}`];

test('the reminder cadence setting is DSH\'s in its words, its options the cadences from the most to the least frequent reminders', () => {
  assert.deepEqual(userConfig.reminderCadence, {
    type: 'string',
    title: en['settings.cadence.title'],
    description: en['settings.cadence.description'],
    options: Object.keys(WALLET_CADENCES).map(labelOf),
    default: labelOf(DEFAULT_WALLET_CADENCE),
  });
});

test('each label names its cadence, and any other value or none the default', () => {
  for (const id of Object.keys(WALLET_CADENCES)) assert.equal(walletCadenceOfLabel(labelOf(id)), id, id);
  for (const value of [undefined, '', 'balanced', 'F200', 'toString', 2]) assert.equal(walletCadenceOfLabel(value), DEFAULT_WALLET_CADENCE, String(value));
});
