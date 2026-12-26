// dsh/src/index.js — the Cordis plugin face of the session watcher: the one module that imports a DSH package, declaring the user's compaction settings as the plugin's Config and binding them, the production paths, `defineTool`, the `commandKit` values, the `innerKit` values and the `surfaceKit` values into `applyHost`: the `foldSurface` of `@deepseek-ai/dsh-session-store` and the message projections of `@deepseek-ai/dsh-session-format-catalog/message-projections`, with which the host folds the surface of a log.
import { fileURLToPath } from 'node:url';
import { CompactionId, compactCheckpointSource, toolPairingBalancedAfter, toolPairingBalancedBefore } from '@deepseek-ai/dsh-compaction';
import { AssistantStreamAccumulator, BlockAssembler, HarnessError, assembleAssistantStream, createUserMessage, errorChain, lastAssistantStreamChunk, resolveRetryPolicy } from '@deepseek-ai/dsh-llm';
import { currentSessionMessageProjections } from '@deepseek-ai/dsh-session-format-catalog/message-projections';
import { extractSessionEventText } from '@deepseek-ai/dsh-session-query';
import { appendPluginRecord, foldSurface, pluginRecordOf } from '@deepseek-ai/dsh-session-store';
import { defineTool } from '@deepseek-ai/dsh-tools';
import z from '@deepseek-ai/schemastery';
import { loads } from 'ai-json-repair';

import carrierCachePackage from '../carrier-cache/package.json' with { type: 'json' };
import { defaultDbPath } from '../../lib/store.js';
import { applyHost, HOST_INJECT } from './host.js';
import { OFFICIAL_CARRIER_BUNDLE } from './carrier-cache-switch.js';
import { DSH_TURN_NOTES_ROOT } from './composition.js';
import { KAPPA_PRESETS } from '../../lib/inner-seal/quote.js';
import { PRUNE_ARM_ENV } from '../../lib/inner-seal/prune-arm.js';
import { DEFAULT_WALLET_CADENCE, WALLET_CADENCES } from '../../lib/wallet-cadence.js';
import { SURFACE_TRACE_ENV } from './surface-trace.js'; // SW_SURFACE_TRACE_V1
import { GRAMMAR_GROUPS } from './grammar-groups.js';
import { createSymbolGrammars } from './symbol-grammars.js';

// The official bundle is versioned on its own and released only when it changes, so the install target takes the version of its package.json (inlined at build time), never `PLUGIN_VERSION`.
const CARRIER_INSTALL_TARGET = { spec: `${OFFICIAL_CARRIER_BUNDLE}@${carrierCachePackage.version}`, version: carrierCachePackage.version };

export const name = 'session-watcher';
export const inject = HOST_INJECT;

/**
 * The user's settings, the one authority of their names, values and defaults: every field is volatile, so DSH's settings page and Loader write it in place and the running references answer the saved value at the next read, with no restart.
 * `showCompactionOption` is read by the settings page and the new-session switch alone; the host reads the others.
 * `bucketScoreCalibration` is the global switch of the resource score calibration (`calibrationEnabled` in `lib/auto-handoff/calibration.js`), on until saved off and independent of the inner mode.
 * `autoHandoff` is the switch of the automatic handoff, off until saved on: while it is on the calibration counts as on whatever `bucketScoreCalibration` holds, which the save never rewrites, so the saved calibration value stands again once it is off.
 * A route is exactly `{ provider, model }`, null while none is chosen; a policy is one of the presets the quote prices.
 * `reminderCadence` is one of the cadences of the wallet reminders (`lib/wallet-cadence.js`), balanced until saved otherwise; a save changes the cadence of the Context Epochs that lock one afterwards, and a locked epoch keeps its own.
 * `carrierResponsesBreakpoint` is the owner's switch for the OpenAI Responses breakpoint of the opt-in pi-ai entry (`pi-ai-index.js`), off until saved on; the host hands it to that entry at each request and the Settings page changes it only beside the carrier cache switch.
 */
export const Config = z.object({
  showCompactionOption: z.boolean().default(false).volatile(),
  compactionPreset: z.union(Object.keys(KAPPA_PRESETS).map(id => z.const(id))).default('M2').volatile(),
  reminderCadence: z.union(Object.keys(WALLET_CADENCES).map(id => z.const(id))).default(DEFAULT_WALLET_CADENCE).volatile(),
  summaryFallbackModel: z.object({ provider: z.string().min(1).required(), model: z.string().min(1).required() }).default(null).volatile(),
  subagentsInheritCompaction: z.boolean().default(false).volatile(),
  carrierResponsesBreakpoint: z.boolean().default(false).volatile(),
  bucketScoreCalibration: z.boolean().default(true).volatile(),
  autoHandoff: z.boolean().default(false).volatile(),
});

// Cordis collects `apply`'s return value as an effect and rejects a plain object, so `apply` discards `applyHost`'s table.
export function apply(ctx, config) {
  applyHost(ctx, {
    // The symbol port is the one over the optional grammar bundles: a file of a language is one with no tree until a bundle's grammar of it stands.
    grammars: createSymbolGrammars({ groups: GRAMMAR_GROUPS }),
    defineTool,
    commandKit: { CompactionId, compactCheckpointSource, createUserMessage },
    queryKit: { extractSessionEventText, HarnessError },
    innerKit: {
      appendPluginRecord, pluginRecordOf, AssistantStreamAccumulator, BlockAssembler, assembleAssistantStream, lastAssistantStreamChunk, errorChain,
      createUserMessage, toolPairingBalancedBefore, toolPairingBalancedAfter, loads, resolveRetryPolicy,
    },
    // The host's own fold of a log's surface and the projections of its current session format, which the drivers of the watcher table translate each log's surface facts with.
    surfaceKit: { foldSurface, projections: currentSessionMessageProjections },
    // An unset route reads as undefined: the settings the host reads name no backup model then.
    readSettings: () => ({
      preset: config.compactionPreset.get(),
      reminderCadence: config.reminderCadence.get(),
      fallbackModel: config.summaryFallbackModel.get() ?? null,
      inheritInSubagents: config.subagentsInheritCompaction.get(),
      carrierResponsesBreakpoint: config.carrierResponsesBreakpoint.get(),
      bucketScoreCalibration: config.bucketScoreCalibration.get(),
      autoHandoff: config.autoHandoff.get(),
    }),
    carrierInstallTarget: () => CARRIER_INSTALL_TARGET,
    pruneArmValue: process.env[PRUNE_ARM_ENV],
    surfaceTrace: process.env[SURFACE_TRACE_ENV] === '1', // SW_SURFACE_TRACE_V1
    storePath: defaultDbPath(),
    turnNotesRoot: DSH_TURN_NOTES_ROOT,
    // The build copies `skills/` beside the bundle.
    skillsDir: fileURLToPath(new URL('./skills/', import.meta.url)),
  });
}
