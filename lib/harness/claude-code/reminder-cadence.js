// lib/harness/claude-code/reminder-cadence.js — the Claude Code plugin's `reminderCadence` setting. The host shows an option as it stores it, so
// the stored value is the option's label, DSH's English name of the cadence; `.claude-plugin/plugin.json` lists them.
import { walletCadenceIdOf } from '../../wallet-cadence.js';

const CADENCE_OF_LABEL = Object.freeze({
  'Most aggressive': 'F200',
  Aggressive: 'F150',
  Balanced: 'F100',
  Conservative: 'F075',
  'Most conservative': 'F050',
});

/** The id of the cadence the label `label` names; any other value, or none, is the default's. */
export function walletCadenceOfLabel(label) {
  return walletCadenceIdOf(CADENCE_OF_LABEL[label]);
}
