// test/helpers/attribution-fixtures.js — what a test assembles to run tool evidence end to end over a working
// tree it authors: the in-memory tree (and `writeFilesUnder`, the same files on disk, for a composition that reads
// the real tree), the matcher over it, the interpreter, the Surface Projection that carries it, the Measurement Projection
// that prices what the surface completes (`paired`, the two driven as the SessionWatcher drives them), and
// the session log a composed watcher is fed. The DSH half comes first and the Claude Code half after it; the tree,
// the limits, the models and the Engine are shared. Every path and line a test puts in a tree or a log is authored;
// nothing here reads a session log, a home directory or a real working tree.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { createMemoryWorkingTree } from '../../lib/working-tree.js';
import { createResourceAttribution } from '../../lib/resource-attribution.js';
import { createToolEvidenceInterpreter } from '../../lib/tool-evidence.js';
import { createSurfaceProjection } from '../../lib/surface-projection.js';
import { createFileValues } from '../../lib/file-valuation.js';
import { dshToolEvidenceProfile } from '../../lib/harness/dsh/tool-evidence-profile.js';
import { claudeCodeToolEvidenceProfile } from '../../lib/harness/claude-code/tool-evidence-profile.js';
import { createDshMeasurementProjection } from '../../lib/harness/dsh/measurement-projection.js';
import { createClaudeCodeMeasurementProjection } from '../../lib/harness/claude-code/measurement-projection.js';
import { createMeasurementEngine } from '../../lib/measurement/engine.js';
import { reduceDshEvent } from '../../lib/harness/dsh/transcript-observation.js';
import {
  assistantMessage, sessionLog, stepEnd, stepStart, toolResult, turnEnd, turnStart, userMessage,
} from './dsh-events.js';
import * as transcript from './transcript-fixtures.js';

/** The session directory a relative path resolves against. */
export const CWD = '/repo';

export const MODEL = 'model-a';
export const OTHER_MODEL = 'model-b';
// Divisors that are powers of two, so every token count a test computes is exact and no sum depends on its order.
export const CTP_BY_MODEL = new Map([
  [MODEL, { ascii: 4, cjk: 2 }],
  [OTHER_MODEL, { ascii: 2, cjk: 0.5 }],
]);
const FALLBACK_CTP = { ascii: 8, cjk: 8 };

/** The model policy resolver of a Projection context: a distinct CTP per model. */
export const resolveModelPolicy = modelId => ({ ctp: CTP_BY_MODEL.get(modelId) ?? FALLBACK_CTP });

/** The text of a file whose lines are `lines`: each ends in a line terminator, the last one included. */
export const linesText = lines => `${lines.join('\n')}\n`;

/** The files of a tree from `{ <path relative to root>: lines }`: `{ <root>/<path>: text }`. */
export const filesUnder = (root, linesByPath) => Object.fromEntries(
  Object.entries(linesByPath).map(([relative, lines]) => [`${root}/${relative}`, linesText(lines)]),
);

/** The files `filesUnder` describes, written under the directory `root`, with the directories between. */
export function writeFilesUnder(root, linesByPath) {
  for (const [file, text] of Object.entries(filesUnder(root, linesByPath))) {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, text);
  }
}

/** The limits a test builds the matcher and the interpreter with; the constant `ATTRIBUTION_LIMITS` is never read. */
export const LIMITS = {
  candidates: 8,
  fileBytes: 10_000,
  sideChars: 100_000,
  decodeDepth: 4,
  alignCells: 100_000,
  evidenceFloor: 2,
};

/** The home directory of the Claude Code namespace the memory trees below stand in for. */
export const CC_HOME = '/home/dev';

/**
 * A memory working tree over POSIX paths. With no `homeDir` it is the DSH namespace, where `~` is an ordinary
 * directory name; given one, the Claude Code namespace, where `~` is that directory.
 */
export const treeOf = (files, homeDir = null) => createMemoryWorkingTree({ files, path: path.posix, homeDir });

/**
 * A working tree whose files a test replaces between calls, as an edit on disk would: `set(files)` swaps the whole
 * file set, and what the tree answers afterwards is the new set.
 * @param {Object<string, string>} files absolute path → text
 * @param {string|null} [homeDir] the namespace's home directory, as `treeOf` takes it
 * @returns {{ workingTree: object, set: function }}
 */
export function editableTree(files, homeDir = null) {
  let tree = treeOf(files, homeDir);
  return {
    workingTree: {
      resolve: (...args) => tree.resolve(...args),
      stat: (...args) => tree.stat(...args),
      readText: (...args) => tree.readText(...args),
    },
    set: (next) => { tree = treeOf(next, homeDir); },
  };
}

/**
 * An `editableTree` that counts the calls made on it, by port method, so a test can show that nothing was
 * asked of the tree.
 * @param {Object<string, string>} files absolute path → text
 * @param {string|null} [homeDir] the namespace's home directory, as `treeOf` takes it
 * @returns {{ workingTree: object, set: function, calls: { resolve: number, stat: number, readText: number } }}
 */
export function watchedTree(files, homeDir = null) {
  const inner = editableTree(files, homeDir);
  const calls = { resolve: 0, stat: 0, readText: 0 };
  const counted = method => (...args) => {
    calls[method] += 1;
    return inner.workingTree[method](...args);
  };
  return {
    workingTree: { resolve: counted('resolve'), stat: counted('stat'), readText: counted('readText') },
    calls,
    set: inner.set,
  };
}

/**
 * What a rebuild from Attribution Records asks of a `watchedTree`: matching is replayed, so no path is resolved, while the
 * per-point file estimates ask whether each file they fold is there, and read its text where it is.
 * @param {{ resolve: number, stat: number, readText: number }} calls
 * @param {string} message
 * @param {{ text: boolean }} reads whether a file is there to be read
 */
export function assertEstimateReads(calls, message, { text }) {
  assert.equal(calls.resolve, 0, `${message}: no path is matched`);
  assert.ok(calls.stat > 0, `${message}: the estimates ask the tree`);
  assert.equal(calls.readText > 0, text, `${message}: ${text ? 'the files are read' : 'no file is there to read'}`);
}

/**
 * What a rebuild over a tree that values its files otherwise reads of the baseline: the `bDefault` of each point from
 * `valuedFrom`, where a file the calls touched has been valued, and of the bucket, which is the last point's, is not the
 * live run's, and the `bDefault` of each point before it, where no file has been, is. A figure read against the baseline
 * (`x`, `u`, `pp`) is not told apart by this: it moves with the growth the estimates take out of the stock as well.
 * @param {{ bucket: number, history: { bDefault: number }[] }} rebuilt `baselineOf` of the rebuilt watcher
 * @param {{ bucket: number, history: { bDefault: number }[] }} live `baselineOf` of the live run's
 * @param {number} valuedFrom the index of the first point a file is valued at
 * @param {string} message
 */
export function assertValuedApart(rebuilt, live, valuedFrom, message) {
  assert.equal(rebuilt.history.length, live.history.length, `${message}: the same points`);
  assert.ok(valuedFrom < live.history.length, `${message}: a point holds a valued file`);
  live.history.forEach(({ bDefault }, index) => {
    if (index < valuedFrom) assert.equal(rebuilt.history[index].bDefault, bDefault, `${message}: point ${index + 1} has no valued file`);
    else assert.notEqual(rebuilt.history[index].bDefault, bDefault, `${message}: point ${index + 1} values its files`);
  });
  assert.notEqual(rebuilt.bucket, live.bucket, `${message}: the bucket reads the last point`);
}

const rowsOf = bucket => [...bucket.paths, ...bucket.skills];

/**
 * A bucket reading with each resource row's `bContribution` left out and `bDefault` too: what a row contributes to the
 * baseline is the tree's, as `bDefault` is, and `contributionsOf` states it.
 * @param {object} bucket `getBucketData()` of a watcher
 */
export function bucketWithoutBaseline({ bDefault: _bDefault, ...bucket }) {
  const without = ({ bContribution: _contribution, ...row }) => row;
  return { ...bucket, paths: bucket.paths.map(without), skills: bucket.skills.map(without) };
}

/**
 * What each resource row of a bucket reading contributes to its `bDefault`, by the path or the skill name.
 * @param {object} bucket `getBucketData()` of a watcher
 */
export function contributionsOf(bucket) {
  return Object.fromEntries(rowsOf(bucket).map(row => [row.path ?? `skill:${row.name}`, row.bContribution]));
}

/** A working tree that answers nothing: no path resolves, no file exists. */
export const SILENT_TREE = { resolve: () => null, stat: () => null, readText: () => null };

/**
 * A DSH rig over an in-memory working tree.
 * @param {object} [options]
 * @param {Object<string, string>} [options.files] absolute path → text; the tree the matcher reads. Default empty.
 * @param {object} [options.workingTree] the tree itself, in place of one built from `files`.
 * @param {string|null} [options.cwd] the session directory the Surface Projection resolves a relative path against. Default `CWD`.
 * @param {function} [options.attribute] stands in for the matcher: `attribute({ base, input, output })` answering
 *   the matcher's shape. Default is the real matcher over `files`.
 * @param {object} [options.profile] replaces the DSH profile.
 * @param {object} [options.limits] replaces `LIMITS`.
 * @param {object|null} [options.symbols] the port the rig's `valueFiles` groups S by. Default none.
 * @param {Function} [options.onDiagnostic] what the valuation reports through beside the port. Default none kept.
 * @returns {{ workingTree: object, attribution: object, interpreter: object, interpreters: object, valueFiles: function, lazyValues: ?object,
 *   selectedLinesOf: function, paired: function, projection: object, createSurfaceProjection: function, context: object }} `createSurfaceProjection` is the factory a watcher takes, built over the rig's interpreter and directory; `interpreters` is what a Measurement Projection factory takes of the harness, to spread into
 *   a Projection a test builds itself, `valueFiles` and `lazyValues` what it takes to state per-point file values, which the rig's own
 *   `projection` does not, and `selectedLinesOf` the selection a watcher takes as `selectLines`; `paired(options)` is a Measurement Projection beside the
 *   Surface Projection that feeds it (`pairedOf`), `projection` one with no options; `context` is what the surface's interpreter is handed.
 */
export function dshRig({
  files = {}, workingTree = treeOf(files), cwd = CWD, attribute, profile = dshToolEvidenceProfile, limits = LIMITS,
  symbols = null, onDiagnostic = () => {},
} = {}) {
  const attribution = attribute ? { attribute } : createResourceAttribution({ workingTree, limits });
  const interpreter = createToolEvidenceInterpreter({ attribution, profile, limits });
  const interpreters = { isLoadHandoffTool: profile.isLoadHandoffTool };
  const { valueFiles, lazy, selectedLinesOf } = createFileValues({ tree: workingTree, symbols, limits, onDiagnostic });
  const createSurface = surfaceFactoryOf({ interpreter, skillPayload: null, cwd });
  const paired = pairedOf({
    createSurface,
    createMeasurement: options => createDshMeasurementProjection({ resolveModelPolicy, ...interpreters, ...options }),
  });
  return {
    workingTree, attribution, interpreter, interpreters, valueFiles, lazyValues: lazy, selectedLinesOf, paired, projection: paired(),
    createSurfaceProjection: createSurface,
    context: { sessionCwd: cwd, resolveModelPolicy },
  };
}

/**
 * The tool-use and tool-result observations of one DSH call, reduced from DSH session events the way the host
 * log reduces them.
 * @param {object} call
 * @param {string} call.name the tool name
 * @param {object|string} [call.args] the arguments: a value is sent as its JSON, a string as the raw argument text
 * @param {string} [call.text] the result text
 * @param {boolean} [call.isError]
 * @param {string} [call.model] the model of the issuing step. Default `MODEL`.
 * @param {string} [call.callId]
 */
export function dshObservations({ name, args = {}, text = '', isError = false, model = MODEL, callId = 'call_1' }) {
  const issued = reduceDshEvent(assistantMessage({
    model,
    toolCalls: [{ id: callId, name, arguments: typeof args === 'string' ? args : JSON.stringify(args) }],
  })).observations;
  const answered = reduceDshEvent(toolResult({ callId, text, isError })).observations;
  return { use: issued.find(observation => observation.type === 'tool-use'), result: answered[0] };
}

/**
 * The surface view left by DSH calls fed to a Surface Projection over the real interpreter, one append frame each, in order: a call at
 * index `n` is the use at ordinal `2n + 1` and its result at `2n + 2`. A call that carries `files` finds the tree as it says.
 * @param {object[]} calls the arguments of `dshObservations` per call (its `callId` is set here), and optionally `files`
 * @param {Object<string, string>} [files] absolute path → text, what the tree holds from the first call
 */
export function surfaceViewAfter(calls, files = {}) {
  const tree = editableTree(files);
  const projection = dshRig({ workingTree: tree.workingTree }).createSurfaceProjection(null, { recall: null });
  calls.forEach((call, index) => {
    if (call.files !== undefined) tree.set(call.files);
    const { use, result } = dshObservations({ ...call, callId: `call_${index + 1}` });
    projection.stage({
      transition: 'append',
      captureMode: 'live',
      batches: [[{ ...use, sourceOrdinal: 2 * index + 1 }, { ...result, sourceOrdinal: 2 * index + 2 }]],
    }).commit();
  });
  return projection.current();
}

/**
 * The factory a `SessionWatcher` takes as `createSurfaceProjection`, over a rig's own interpreter: what a composition builds, with the working tree
 * and the session directory of the rig. `skillPayload` is the profile's counts of a skill payload, null for a harness with none.
 */
export function surfaceFactoryOf({ interpreter, skillPayload, cwd }) {
  return (_locator, { recall } = {}) => createSurfaceProjection({
    scope: 'session-watcher',
    interpreter: { interpretCall: interpreter.interpretCall, completeCall: interpreter.completeCall },
    skillPayload,
    sessionCwd: cwd,
    recall: recall ?? undefined,
  });
}

/**
 * The Segment Telemetry the observations so far gave the step `stepId`, as the archive would hold it: the tool calls it issued, the load token it
 * carries and the path events its calls gave. Reading it ends the segment, which empties the sidecar.
 * @param {object} measurement a Measurement Projection
 * @param {string} stepId
 */
export function sidecarOf(measurement, stepId) {
  const closed = { segment: 1, steps: [{ id: stepId, foldedSeq: 1, timestamp: 1, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }] };
  const { payload } = measurement.finishSegment(closed, { captureMode: 'live' }).artifact;
  return {
    toolCalls: payload.steps[0].toolCalls,
    loadToken: payload.steps[0].loadToken,
    pathEvents: payload.events.map(({ path, rawPath, toolType, isFullRead }) => ({ path, rawPath, toolType, isFullRead })),
  };
}

/**
 * The factory of a Measurement Projection driven beside the Surface Projection that feeds it, as the SessionWatcher drives the two: each
 * observation is a frame of its own, staged on the surface, projected under the surface's answers at its position and followed by the facts
 * the surface completed after it, and the surface commits. `project(observation)` answers `{ records, diagnostics, facts }` of all of it, `facts` the surface's; `rewindEpoch()` takes the
 * open epoch again, the next observation being a `rewind` frame of the surface.
 * `options` are the measurement's (`valueFiles`, `lazyValues`, `readings`, `resolveModelPolicy`), beside the surface's `recall`; with a
 * `remember(toolUseId, record)` the frames are live and each Attribution Record the surface chooses to keep is handed to it, without one the frames are replay's.
 */
export function pairedOf({ createSurface, createMeasurement }) {
  return ({ recall = null, remember = null, ...measurementOptions } = {}) => {
    const measurement = createMeasurement(measurementOptions);
    // A surface keeps no record without a recall, as a watcher binds one to every session: what is kept is offered only where nothing is recalled.
    const surface = createSurface(null, { recall: recall ?? (remember === null ? null : () => null) });
    let rewinding = false;
    return {
      measurement,
      surface,
      project(observation) {
        const plan = surface.stage({
          transition: rewinding ? 'rewind' : 'append',
          captureMode: remember === null ? 'replay' : 'live',
          batches: [[observation]],
        });
        rewinding = false;
        const at = { heldAt: () => plan.heldAt(0, 0), issued: () => plan.issued(0, 0) };
        const projected = measurement.project(observation, at);
        const records = [...projected.records];
        const diagnostics = [...plan.diagnostics, ...projected.diagnostics];
        const facts = plan.after(0, 0);
        for (const fact of facts) {
          const stated = measurement.projectFact(fact, at);
          records.push(...stated.records);
          diagnostics.push(...stated.diagnostics);
        }
        for (const { toolUseId, record } of plan.records) remember?.(toolUseId, record);
        plan.commit();
        return { records, diagnostics, facts };
      },
      finishSegment: (...args) => measurement.finishSegment(...args),
      sidecarOf: stepId => sidecarOf(measurement, stepId),
      rewindEpoch() {
        measurement.rewindEpoch();
        rewinding = true;
      },
    };
  };
}

/** A real Engine with fixed policies: a cache ratio of ten, every resource selected by default. */
export function makeEngine() {
  return createMeasurementEngine({
    resolveModelPolicy: () => ({ cRatio: 10, contextCapacity: 1_000_000 }),
  });
}

/** A step record carrying `cacheRead` tokens of stock, which the effects ingested after it are measured against. */
export const stepOf = (id, cacheRead) => ({
  type: 'step', id, model: MODEL, timestamp: 1, usage: { input: 0, output: 0, cacheRead, cacheWrite: 0 },
});

/** The Engine's bucket row of one path, or undefined while the path holds no tokens. */
export const rowOf = (engine, path) => engine.getBucketData().paths.find(row => row.path === path);

// ── Scripted DSH logs ────────────────────────────────────────────────────────

// The prompt grows by `STOCK_GROWTH` a step above a first step that writes `STOCK_BASE`, so every step has a
// stock for the effects ingested after it to be measured against.
const STOCK_BASE = 50_000;
const STOCK_GROWTH = 2_000;

function usageOf(step) {
  const usage = step === 1
    ? { inputTokens: 3, outputTokens: 40, cacheWriteTokens: STOCK_BASE }
    : {
      inputTokens: 2, outputTokens: 40, cacheReadTokens: STOCK_BASE + (step - 2) * STOCK_GROWTH,
      cacheWriteTokens: STOCK_GROWTH,
    };
  return { ...usage, totalTokens: Object.values(usage).reduce((sum, count) => sum + count, 0) };
}

/** The tool-use id the DSH reducer gives the call in step `step` of the first turn of a `dshCallLog`. */
export const toolUseIdOf = step => `1:${step}:call_${step}`;

/**
 * DSH's `read` result for lines `from` to `to` of `lines` (all of them by default) as the model sees it: the
 * envelope, each line numbered, and the footer that says whether the window reached the end of the file.
 */
export function readResultText(filePath, lines, { from = 1, to = lines.length } = {}) {
  const shown = lines.slice(from - 1, to).map((text, index) => `${from + index}: ${text}`);
  const footer = to >= lines.length
    ? `(End of file - total ${lines.length} lines)`
    : `(Showing lines ${from}-${to} of ${lines.length}. Use offset=${to + 1} to continue.)`;
  return `<path>${filePath}</path>\n<type>file</type>\n<content>\n${shown.join('\n')}\n\n${footer}\n</content>`;
}

/**
 * A DSH session log of scripted tool calls: the first turn asks `question`, answers it with one call per step
 * and closes with a text-only step; `pulled` adds a last step that calls `get_turn_skeleton` and has no result yet, the row Turn History
 * stops its capture before.
 * @param {object[]} calls `{ name, args, text, isError, error, meta }` per call; `args` as in `dshObservations`.
 * @param {object} [options]
 * @param {string} [options.question]
 * @param {boolean} [options.pulled]
 * @returns {{ events: object[], cuts: number[] }} `cuts[k - 1]` is the number of events up to and including the
 *   end of call `k`'s step, so `events.slice(0, cuts[k - 1])` is the Source as it stood after that call.
 */
export function dshCallLog(calls, { question = 'Work on the module.', pulled = false } = {}) {
  const events = [turnStart(), userMessage({ text: question })];
  const cuts = [];
  calls.forEach(({ name, args = {}, text = '', isError = false, error, meta }, index) => {
    const step = index + 1;
    const id = `call_${step}`;
    events.push(
      stepStart({ step }),
      assistantMessage({
        step,
        toolCalls: [{ id, name, arguments: typeof args === 'string' ? args : JSON.stringify(args) }],
        usage: usageOf(step),
      }),
      toolResult({ step, callId: id, text, isError, error, meta }),
      stepEnd({ step }),
    );
    cuts.push(events.length);
  });
  const closing = calls.length + 1;
  events.push(
    stepStart({ step: closing }),
    assistantMessage({ step: closing, text: 'That is done.', usage: usageOf(closing) }),
    stepEnd({ step: closing }),
  );
  if (pulled) {
    const step = closing + 1;
    events.push(
      stepStart({ step }),
      assistantMessage({ step, toolCalls: [{ id: `call_${step}`, name: 'get_turn_skeleton', arguments: '{}' }], usage: usageOf(step) }),
      stepEnd({ step }),
    );
  }
  events.push(turnEnd());
  return { events: sessionLog(events), cuts };
}

// ── Claude Code ──────────────────────────────────────────────────────────────

/**
 * A Claude Code rig over an in-memory working tree in the Claude Code namespace: the DSH rig's pieces with this
 * harness's profile, whose Surface Projection also reads the skill payload and whose Measurement Projection answers the task
 * notification.
 * @param {object} [options]
 * @param {Object<string, string>} [options.files] absolute path → text; the tree the matcher reads. Default empty.
 * @param {object} [options.workingTree] the tree itself, in place of one built from `files`.
 * @param {string|null} [options.cwd] the session directory the Surface Projection resolves a relative path against. Default `CWD`.
 * @param {function} [options.attribute] stands in for the matcher: `attribute({ base, input, output })` answering
 *   the matcher's shape. Default is the real matcher over `files`.
 * @param {object} [options.profile] replaces the Claude Code profile.
 * @param {object} [options.limits] replaces `LIMITS`.
 * @param {object|null} [options.symbols] the port the rig's `valueFiles` groups S by. Default none.
 * @param {Function} [options.onDiagnostic] what the valuation reports through beside the port. Default none kept.
 * @returns {{ workingTree: object, attribution: object, interpreter: object, interpreters: object, valueFiles: function, lazyValues: ?object,
 *   selectedLinesOf: function, paired: function, projection: object, createSurfaceProjection: function, context: object }} as `dshRig` answers, with `interpreters` also holding the task notification the Claude Code Projection answers itself.
 */
export function ccRig({
  files = {}, workingTree = treeOf(files, CC_HOME), cwd = CWD, attribute, profile = claudeCodeToolEvidenceProfile,
  limits = LIMITS, symbols = null, onDiagnostic = () => {},
} = {}) {
  const attribution = attribute ? { attribute } : createResourceAttribution({ workingTree, limits });
  const interpreter = createToolEvidenceInterpreter({ attribution, profile, limits });
  const interpreters = {
    isLoadHandoffTool: profile.isLoadHandoffTool,
    interpretTaskNotification: profile.interpretTaskNotification,
  };
  const { valueFiles, lazy, selectedLinesOf } = createFileValues({ tree: workingTree, symbols, limits, onDiagnostic });
  const createSurface = surfaceFactoryOf({ interpreter, skillPayload: profile.skillPayloadCounts, cwd });
  const paired = pairedOf({
    createSurface,
    createMeasurement: options => createClaudeCodeMeasurementProjection({ resolveModelPolicy, ...interpreters, ...options }),
  });
  return {
    workingTree, attribution, interpreter, interpreters, valueFiles, lazyValues: lazy, selectedLinesOf, paired, projection: paired(),
    createSurfaceProjection: createSurface,
    context: { sessionCwd: cwd, resolveModelPolicy },
  };
}

/**
 * The tool-use, tool-result and skill-payload observations of one Claude Code call, reduced from transcript rows
 * the way the Source reduces them.
 * @param {object} call
 * @param {string} [call.name] the tool name; omitted, the row names none
 * @param {object} [call.input]
 * @param {*} [call.content] the result: a string, or an array of content blocks
 * @param {boolean} [call.isError]
 * @param {string} [call.model] the model of the issuing step. Default `MODEL`.
 * @param {string} [call.toolUseId]
 * @param {string} [call.cwd] the working directory the call's row names; omitted, the row names none
 * @param {string} [call.payload] the text of the harness row a Skill result promises; omitted, there is no such row
 * @returns {{ use: object, result: object, payload: (object|undefined) }}
 */
export function ccObservations({
  name, input = {}, content = '', isError, model = MODEL, toolUseId = 'toolu_1', cwd, payload,
} = {}) {
  const use = transcript.assistantToolUse({
    uuid: 'a-1', parentUuid: 'u-1', messageId: 'm-1', toolUseId, name, input, timestamp: transcript.ts(2), model,
  });
  if (cwd !== undefined) use.cwd = cwd;
  const rows = [
    transcript.userMessage({ uuid: 'u-1', text: 'Work on the module.', timestamp: transcript.ts(1) }),
    use,
    transcript.toolResult({ uuid: 'r-1', parentUuid: 'a-1', toolUseId, content, isError, timestamp: transcript.ts(3) }),
  ];
  if (payload !== undefined) {
    rows.push(transcript.skillPayloadRow({
      uuid: 'p-1', parentUuid: 'r-1', sourceToolUseID: toolUseId, text: payload, timestamp: transcript.ts(4),
    }));
  }
  const observations = transcript.observationsOf(transcript.chain(rows));
  const find = type => observations.find(observation => observation.type === type);
  return { use: find('tool-use'), result: find('tool-result'), payload: find('skill-payload') };
}

/** The tool-use id of the call in step `step` of a `ccCallLog`. */
export const ccToolUseIdOf = step => `toolu_${step}`;

const ccUsageOf = step => (step === 1
  ? transcript.usage({ input: 3, output: 40, cacheWrite: STOCK_BASE })
  : transcript.usage({
    input: 2, output: 40, cacheRead: STOCK_BASE + (step - 2) * STOCK_GROWTH, cacheWrite: STOCK_GROWTH,
  }));

/** Claude Code's `Read` result for `lines` as the model sees it: each line numbered from `from`, a tab after the number. */
export const ccReadResultText = (lines, from = 1) => lines.map((text, index) => `${from + index}\t${text}`).join('\n');

/**
 * A Claude Code transcript of scripted tool calls: the first turn asks `question`, answers it with one call per step
 * and closes with a text-only step; `pulled` adds a last call of the Turn skeleton, the row Turn History stops its
 * capture before. A step's usage is the DSH log's, so the stock grows the same way.
 * @param {object[]} calls `{ name, input, content, isError, cwd, payload }` per call; `payload` is the text of the
 *   harness row a Skill result promises, written after the result.
 * @param {object} [options]
 * @param {string} [options.question]
 * @param {boolean} [options.pulled]
 * @returns {{ entries: object[], cuts: number[] }} `cuts[k - 1]` is the number of rows up to and including the end of
 *   call `k`, so `entries.slice(0, cuts[k - 1])` is the Source as it stood after that call.
 */
export function ccCallLog(calls, { question = 'Work on the module.', pulled = false } = {}) {
  let second = 0;
  const stamp = () => transcript.ts(++second);
  const entries = [transcript.userMessage({ uuid: 'u-q', text: question, timestamp: stamp() })];
  const cuts = [];
  let last = 'u-q';
  const push = (entry) => {
    entries.push(entry);
    last = entry.uuid;
  };
  calls.forEach(({ name, input = {}, content = '', isError, cwd, payload }, index) => {
    const step = index + 1;
    const use = transcript.assistantToolUse({
      uuid: `a-${step}`, parentUuid: last, messageId: `m-${step}`, toolUseId: ccToolUseIdOf(step), name, input,
      timestamp: stamp(), usage: ccUsageOf(step),
    });
    if (cwd !== undefined) use.cwd = cwd;
    push(use);
    push(transcript.toolResult({
      uuid: `r-${step}`, parentUuid: last, toolUseId: ccToolUseIdOf(step), content, isError, timestamp: stamp(),
    }));
    if (payload !== undefined) {
      push(transcript.skillPayloadRow({
        uuid: `p-${step}`, parentUuid: last, sourceToolUseID: ccToolUseIdOf(step), text: payload, timestamp: stamp(),
      }));
    }
    cuts.push(entries.length);
  });
  const closing = calls.length + 1;
  push(transcript.assistantObservation({
    uuid: `a-${closing}`, parentUuid: last, messageId: `m-${closing}`, blocks: [{ type: 'text', text: 'That is done.' }],
    timestamp: stamp(), usage: ccUsageOf(closing),
  }));
  if (pulled) {
    push(transcript.assistantToolUse({
      uuid: `a-${closing + 1}`, parentUuid: last, messageId: `m-${closing + 1}`, toolUseId: ccToolUseIdOf(closing + 1),
      name: 'mcp__plugin_session-watcher_session-watcher__get_turn_skeleton', input: {}, timestamp: stamp(), usage: ccUsageOf(closing + 1),
    }));
  }
  return { entries, cuts };
}
