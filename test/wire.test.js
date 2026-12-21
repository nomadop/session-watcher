// test/wire.test.js — the payload shapers `lib/wire.js` holds so the Claude Code host and the DSH host share one home for each shape.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import nodePath from 'node:path';
import {
  statusWire, statusWireWithLedger, statusDigest, bucketsPayload, bucketSummaryPayload, bucketSummaryText, scoreCandidatesText, scoreBatchOf, pricingResponse, loadedHandoffPayload, isScoreMap, scoreRejection, expandOthers, INVALID_SCORES_MESSAGE, heldFilePayload,
} from '../lib/wire.js';
import { createMemoryWorkingTree } from '../lib/working-tree.js';
import { FILE_TIERS, SKILL_TIERS } from '../lib/resource-key.js';
import { DEFAULT_CACHE_TTL, SHORT_CACHE_TTL, LONG_CACHE_TTL } from '../lib/constants.js';
import { tiersOfText } from './helpers/resource-list-text.js';
import { formatLine, renderBr, renderU, renderDelta, renderLB, renderMeterV3, renderBackstopProgress } from '../lib/statusline-format.js';
import { stateKeyForStatus } from '../lib/rate-lamp-store.js';
import { lampZone } from '../lib/bill-regret.js';
import { createClaudeCodeDialogueProjection } from '../lib/harness/claude-code/history-turn-rules.js';

test('statusWire renames sourceLocator to transcriptPath and attaches no ledger field', () => {
  const status = { L: 10, B: 20, sourceLocator: '/tmp/session.jsonl', rateLamp: { reliable: false } };
  const bare = statusWire(status);
  assert.equal(bare.transcriptPath, '/tmp/session.jsonl');
  assert.equal('sourceLocator' in bare, false, 'the opaque application field does not reach the wire');
  assert.equal(bare.L, 10, 'every other field passes through');
  assert.deepEqual(bare.rateLamp, { reliable: false }, 'no merge step runs; rateLamp passes through untouched');

  const nullLocator = statusWire({ L: 1, sourceLocator: null, rateLamp: { reliable: false } });
  assert.equal(nullLocator.transcriptPath, null);
});

test('statusWire adds lamp, the zone of a reliable rateLamp and null for an unreliable one, and no other key', () => {
  const rateLamp = { reliable: true, br: 0.15, u: 2, mf: 0.3 };
  const reliable = { L: 10, B: 20, sourceLocator: '/tmp/session.jsonl', rateLamp };
  const wired = statusWire(reliable);
  assert.equal(wired.lamp, lampZone(rateLamp.br, { u: rateLamp.u, mf: rateLamp.mf }));
  assert.equal(wired.lamp, 'amber');
  assert.deepEqual(Object.keys(wired).sort(), ['L', 'B', 'transcriptPath', 'rateLamp', 'lamp'].sort());

  const unreliable = statusWire({ L: 10, sourceLocator: null, rateLamp: { reliable: false, br: 0.3, u: 2, mf: 0.3 } });
  assert.equal(unreliable.lamp, null, 'a measuring status has no zone');
  assert.deepEqual(Object.keys(unreliable).sort(), ['L', 'transcriptPath', 'rateLamp', 'lamp'].sort());
});

test('statusWireWithLedger carries the lamp statusWire stamped', () => {
  const stateKey = stateKeyForStatus({ segment: 3 });
  const ledger = { stateKey, billProgress: 0.5, billCycleCount: 2, currentTurnSeq: 7, walletPhase: 0.1, walletLapCount: 0 };
  const status = { L: 5, segment: 3, sourceLocator: '/x.jsonl', rateLamp: { reliable: true, br: 0.3, u: 2, mf: 0.3, billingCycle: {} } };
  const merged = statusWireWithLedger(status, ledger);
  assert.equal(merged.rateLamp.billProgress, 0.5, 'the ledger merged');
  assert.equal(merged.lamp, statusWire(status).lamp);
  assert.equal(merged.lamp, 'red');
});

test('statusWireWithLedger stamps the wallet defaults on a null ledger and merges only a matching-key ledger', () => {
  const nullLedger = statusWireWithLedger({ L: 1, sourceLocator: '/x.jsonl', rateLamp: { reliable: false } }, null);
  assert.ok('rentMeter' in nullLedger.rateLamp, 'the merge step always runs, even with a null ledger');

  const stateKey = stateKeyForStatus({ segment: 3 });
  const ledger = { stateKey, billProgress: 0.5, billCycleCount: 2, currentTurnSeq: 7, walletPhase: 0.1, walletLapCount: 0 };
  const merged = statusWireWithLedger(
    { L: 5, segment: 3, sourceLocator: '/x.jsonl', rateLamp: { reliable: true, billingCycle: {} } },
    ledger,
  );
  assert.equal(merged.rateLamp.billProgress, 0.5, 'a reliable status with a matching-key ledger merges');

  const unmatchedLedger = { ...ledger, stateKey: 'seg:9' };
  const notMerged = statusWireWithLedger(
    { L: 5, segment: 3, sourceLocator: '/x.jsonl', rateLamp: { reliable: true, billingCycle: {} } },
    unmatchedLedger,
  );
  assert.equal('billProgress' in notMerged.rateLamp, false, 'a stateKey mismatch merges nothing');
});

test('bucketsPayload spreads bucket data and derives metrics from status', () => {
  const bucketData = {
    paths: [{ path: '/a.js', lastTurn: 4, tokens: 10 }, { path: '/b.js', lastTurn: 9, tokens: 20 }],
    skills: [], residual: { bash: [], mcp: [], agent: [], tool: [] },
    segment: 2, currentTurnSeq: 11, dead: 0, totalB: 100, totalL: 50, totalResidual: 0,
  };
  const status = { br: 0.1, mf: 0.2, pp: 0.3, g: 0.4, B: 500, cRatio: 12 };
  const payload = bucketsPayload({ bucketData, status, sessionId: 'sess-1', now: 1700000000000 });

  assert.deepEqual(payload.skills, bucketData.skills, 'bucket data spreads through');
  assert.deepEqual(payload.residual, bucketData.residual);
  assert.deepEqual(payload.paths, [
    { path: '/a.js', lastTurn: 4, tokens: 10, last_active_turn: 4 },
    { path: '/b.js', lastTurn: 9, tokens: 20, last_active_turn: 9 },
  ], 'each path row keeps its own fields and gains the snake_case turn field');
  assert.equal(payload.session_id, 'sess-1');
  assert.equal(payload.segment, 2);
  assert.equal(payload.current_turn, 11);
  assert.equal(payload.generated_at, 1700000000000);
  assert.deepEqual(payload.metrics, { br: 0.1, mf: 0.2, pp: 0.3, g: 0.4, b_total: 500, c_ratio: 12 });
});

test('bucketSummaryPayload answers the session id, the segment and each file and skill with its rounded token size', () => {
  const row = {
    path: '/a.js', tokens: 1728.1764705882342, lastTurn: 4, lastCallSeq: 9, totalSpent: 1789,
    churn: 1.0351952074611124, efficiency: 97, readCount: 2, editCount: 1, touchSeqs: [{ seq: 1, mode: 'r' }],
    pureRereads: 0, tier: 'A',
  };
  const scored = { ...row, path: '/tmp/brief.md', tokens: 99.5, tier: 'N' };
  const skill = { ...row, name: 'tdd', tokens: 12.4 };
  delete skill.path;
  const bucketData = {
    paths: [row, scored], skills: [skill],
    residual: { bash: [{ name: 'ls', tokens: 1473, touchSeqs: [] }], mcp: [], agent: [], tool: [] },
    dead: 20564, totalB: 43711.49, totalL: 47101, bDefault: 33958.49, totalResidualRaw: 8240.5, totalResidual: 8240.5,
    currentTurnSeq: 1, segment: 2,
  };

  assert.deepEqual(bucketSummaryPayload(bucketData, 'sess-1'), {
    session_id: 'sess-1', segment: 2,
    paths: [{ path: '/a.js', tokens: 1728 }, { path: '/tmp/brief.md', tokens: 100 }],
    skills: [{ name: 'tdd', tokens: 12 }],
  }, 'each file and skill row is a name or path and a whole-token size, at every tier');
});

const PLACES = { cwd: '/r', home: '/Users/x' };

test('bucketSummaryText is the session id and the segment, then the files and skills of bucketSummaryPayload one line each with the rounded size as its bracketed column', () => {
  const bucketData = {
    paths: [
      { path: '/r/lib/a.js', tokens: 1728.18 }, { path: '/Users/x/notes.md', tokens: 99.5 }, { path: '/r/c.md', tokens: 3 }, { path: '/etc/hosts', tokens: 7 },
    ],
    skills: [{ name: 'tdd', tokens: 12.4 }], segment: 2,
  };
  assert.equal(bucketSummaryText(bucketData, 'sess-1', PLACES), [
    'session_id: sess-1', 'segment: 2', '/etc/hosts  [7]', 'c.md  [3]', 'lib/a.js  [1728]', '~/notes.md  [100]', 'skill:tdd  [12]',
  ].join('\n'));
  assert.equal(bucketSummaryText({ paths: [], skills: [], segment: 0 }, 'sess-2', PLACES), ['session_id: sess-2', 'segment: 0'].join('\n'), 'a context holding nothing is the identity alone');
});

test('scoreCandidatesText is the file and skill tier lines over the candidates one line each with the tier as its bracketed column, and the one word none where none is held', () => {
  const candidates = [
    { key: '/r/lib/a.js', kind: 'file', tier: 'S' }, { key: 'skill:tdd', kind: 'skill', tier: 'N' }, { key: '/r/b.js', kind: 'file', tier: 'A' },
  ];
  const text = scoreCandidatesText(candidates, PLACES);
  const lines = text.split('\n');
  assert.deepEqual(lines.slice(0, 2), [FILE_TIERS, SKILL_TIERS], 'the tier lines are the shared constants');
  assert.deepEqual(lines.slice(-3), ['b.js  [A]', 'lib/a.js  [S]', 'skill:tdd  [N]'], 'the candidates close the text');
  assert.deepEqual(tiersOfText(text, '/r'), { '/r/b.js': 'A', '/r/lib/a.js': 'S', 'skill:tdd': 'N' }, 'no other line reads as a candidate');
  assert.deepEqual(scoreCandidatesText(candidates, {}).split('\n').slice(-3), ['/r/b.js  [A]', '/r/lib/a.js  [S]', 'skill:tdd  [N]'], 'a host with no place writes every key whole');
  assert.equal(scoreCandidatesText([], PLACES), 'none', 'where none is held the reply is that word alone');
});

test('scoreBatchOf lengthens the keys against the candidates before others is laid over them, and the refusal names each key as submitted', () => {
  const candidates = [
    { key: '/r/lib/a.js', kind: 'file', tier: 'A' }, { key: '/r/b.js', kind: 'file', tier: 'S' }, { key: 'skill:tdd', kind: 'skill', tier: 'N' },
  ];
  const choices = { listed: candidates, held: candidates };
  const { batch, refusal } = scoreBatchOf({ 'lib/a.js': 'R', 'skill:tdd': 'A' }, 'N', choices, PLACES);
  assert.deepEqual(batch, { '/r/lib/a.js': 'R', 'skill:tdd': 'A', '/r/b.js': 'N' }, 'the written key counts as the candidate scores names, so others does not set it again');
  const body = refusal([{ code: 'invalid_tier', key: '/r/lib/a.js', value: 'include' }, { code: 'unknown_resource', key: 'nope.js', value: 'N' }]);
  assert.deepEqual(body, scoreRejection([{ code: 'invalid_tier', key: 'lib/a.js', value: 'include' }, { code: 'unknown_resource', key: 'nope.js', value: 'N' }]));
  assert.deepEqual(scoreBatchOf({ 'lib/a.js': 'R' }, undefined, choices, PLACES).batch, { '/r/lib/a.js': 'R' }, 'without others the batch is the lengthened scores alone');
  for (const notMap of [undefined, null, [], 'N']) assert.equal(scoreBatchOf(notMap, 'N', choices, PLACES).batch, notMap, 'a scores the route refuses is left for it to refuse');
  const collided = scoreBatchOf({ 'lib/a.js': 'N', '/r/lib/a.js': 'A' }, undefined, choices, PLACES);
  assert.deepEqual(collided.batch, { 'lib/a.js': 'N', '/r/lib/a.js': 'A' });
});

test('scoreBatchOf hands the keys the resolver it is given, so a symlink alias is the candidate it leads to, others is laid over the rest and the refusal names the key as submitted', () => {
  const candidates = [
    { key: '/link/lib/a.js', kind: 'file', tier: 'A' }, { key: '/link/b.js', kind: 'file', tier: 'S' }, { key: 'skill:tdd', kind: 'skill', tier: 'N' },
  ];
  const choices = { listed: candidates, held: candidates };
  const realOf = (path) => {
    const real = { '/real/lib/a.js': '/real/lib/a.js', '/link/lib/a.js': '/real/lib/a.js', '/link/b.js': '/real/b.js' }[path];
    if (real === undefined) throw new Error(`ENOENT: ${path}`);
    return real;
  };
  const { batch, refusal } = scoreBatchOf({ '/real/lib/a.js': 'R' }, 'N', choices, { cwd: '/link' }, realOf);
  assert.deepEqual(batch, { '/link/lib/a.js': 'R', '/link/b.js': 'N', 'skill:tdd': 'N' }, 'the alias is the candidate scores names, so others does not set it again');
  assert.deepEqual(refusal([{ code: 'invalid_tier', key: '/link/lib/a.js', value: 'include' }]), scoreRejection([{ code: 'invalid_tier', key: '/real/lib/a.js', value: 'include' }]));
  assert.deepEqual(scoreBatchOf({ '/real/lib/a.js': 'R' }, 'N', choices, { cwd: '/link' }).batch, { '/real/lib/a.js': 'R', '/link/lib/a.js': 'N', '/link/b.js': 'N', 'skill:tdd': 'N' }, 'without a resolver the alias is no candidate, and the Engine refuses it');
  const collided = scoreBatchOf({ '/real/lib/a.js': 'N', '/link/lib/a.js': 'A' }, undefined, choices, { cwd: '/link' }, realOf);
  assert.deepEqual(collided.batch, { '/real/lib/a.js': 'N', '/link/lib/a.js': 'A' }, 'a key that also is the candidate literally is refused whole with it');
  for (const notMap of [undefined, null, [], 'N']) assert.equal(scoreBatchOf(notMap, 'N', choices, {}, realOf).batch, notMap);
});

test('scoreRejection names each rejected entry and carries them as the route\'s error body', () => {
  const rejected = [
    { code: 'unknown_resource', key: '/nope.js', value: 'N' },
    { code: 'invalid_tier', key: 'skill:tdd', value: 'R' },
    { code: 'unknown_resource', key: '__proto__', value: 'A' },
  ];
  const body = scoreRejection(rejected);
  assert.deepEqual(Object.keys(body), ['error', 'message', 'rejected']);
  assert.equal(body.error, 'invalid_scores');
  assert.deepEqual(body.rejected, rejected);
  assert.equal(body.message,
    'The batch was refused whole: unknown_resource "/nope.js" "N"; invalid_tier "skill:tdd" "R"; unknown_resource "__proto__" "A"');
});

test('expandOthers sets every candidate scores leaves out to the tier, and hands scores back untouched otherwise', () => {
  const candidates = [
    { key: '/a.js', kind: 'file', tier: 'A' }, { key: '/b.js', kind: 'file', tier: 'S' }, { key: 'skill:tdd', kind: 'skill', tier: 'N' },
  ];
  const scores = { '/a.js': 'R' };
  assert.deepEqual(expandOthers(scores, 'N', candidates), { '/a.js': 'R', '/b.js': 'N', 'skill:tdd': 'N' });
  assert.deepEqual(expandOthers(scores, 'A', candidates), { '/a.js': 'R', '/b.js': 'A', 'skill:tdd': 'A' });
  for (const tier of ['R', 'S']) assert.deepEqual(expandOthers(scores, tier, candidates), { '/a.js': 'R', '/b.js': tier, 'skill:tdd': tier }, `${tier} is laid over every candidate left out, a skill's included: the formal score reads its effective tier`);
  assert.deepEqual(scores, { '/a.js': 'R' }, 'the caller\'s scores are not written to');
  assert.deepEqual(expandOthers({ '/a.js': 'N', '/b.js': 'N' }, 'A', candidates), { '/a.js': 'N', '/b.js': 'N', 'skill:tdd': 'A' }, 'an N in scores stays N');
  assert.deepEqual(expandOthers({}, 'N', candidates), { '/a.js': 'N', '/b.js': 'N', 'skill:tdd': 'N' });
  assert.deepEqual(expandOthers({}, 'N', []), {});

  assert.equal(expandOthers(scores, undefined, candidates), scores, 'without others the batch is scores itself');
  for (const notMap of [undefined, null, [], 'N']) assert.equal(expandOthers(notMap, 'N', candidates), notMap, 'a scores the route refuses is left for it to refuse');

  // A key of scores that is no candidate stays in the batch for the Engine to reject, an own `__proto__` among them.
  const own = JSON.parse('{"__proto__":"N","/nope.js":"A"}');
  const merged = expandOthers(own, 'N', candidates);
  assert.deepEqual(Object.keys(merged).sort(), ['/a.js', '/b.js', '/nope.js', '__proto__', 'skill:tdd']);
  assert.ok(Object.hasOwn(merged, '__proto__'));
  assert.equal(merged['/nope.js'], 'A');
});

test('pricingResponse names the source of the effective ratio: saved, preset, table or default', () => {
  const presets = [{ id: 'opus-4.8', label: 'Opus 4.8', readPrice: 0.5, writePrice: 6.25 }];
  const policyOf = cRatioSource => ({ cRatio: 8, cRatioSource, pricing: { readPrice: 1, writePrice: 8, presets } });
  const table = policyOf('table');

  const fromTable = pricingResponse({ model: 'm1', saved: null, policy: table });
  assert.equal(fromTable.effective.source, 'table');
  assert.equal(fromTable.effective.ratio, 8);
  assert.equal(fromTable.saved, null);
  assert.deepEqual(fromTable.modelDefault, { model: 'm1', ratio: 8, source: 'table', readPrice: 1, writePrice: 8 });
  assert.equal(fromTable.presets, presets);

  const fromDefault = pricingResponse({ model: 'm1', saved: null, policy: policyOf('default') });
  assert.equal(fromDefault.effective.source, 'default');
  assert.equal(fromDefault.effective.ratio, 8);
  assert.equal(fromDefault.modelDefault.source, 'default');

  // A saved presetId whose prices still match the current preset table → source: 'preset'.
  const matchingPreset = pricingResponse({
    model: 'm1', saved: { ratio: 12.5, readPrice: 0.5, writePrice: 6.25, presetId: 'opus-4.8' }, policy: table,
  });
  assert.equal(matchingPreset.effective.source, 'preset');
  assert.equal(matchingPreset.effective.ratio, 12.5);

  // A saved presetId whose prices have drifted from the current preset table → source stays 'saved'.
  const driftedPreset = pricingResponse({
    model: 'm1', saved: { ratio: 999, readPrice: 999, writePrice: 999, presetId: 'opus-4.8' }, policy: table,
  });
  assert.equal(driftedPreset.effective.source, 'saved');
  assert.equal(driftedPreset.effective.ratio, 999);
  assert.equal(driftedPreset.effective.readPrice, 999);
  assert.equal(driftedPreset.effective.writePrice, 999);

  // The saved value outranks either source of the table's, and the table's own answer stays beside it.
  for (const policy of [table, policyOf('default')]) {
    const saved = pricingResponse({ model: 'm1', saved: { ratio: 12.5, readPrice: 1, writePrice: 12.5 }, policy });
    assert.equal(saved.effective.source, 'saved');
    assert.equal(saved.modelDefault.ratio, 8);
    assert.equal(saved.modelDefault.source, policy.cRatioSource);
  }
});

// `ttl` is the lifetime a reader looks the model's cache-write price up under: the declaration where the table
// knows it as a key, the table's default lifetime otherwise.
test('pricingResponse reports the lifetime to look the price up under', () => {
  const policy = { cRatio: 8, cRatioSource: 'table', pricing: { readPrice: null, writePrice: null, presets: [] } };
  const ttlOf = cacheTtl => pricingResponse({ model: 'm1', saved: null, policy, cacheTtl }).ttl;
  assert.equal(ttlOf(LONG_CACHE_TTL), LONG_CACHE_TTL);
  assert.equal(ttlOf(SHORT_CACHE_TTL), SHORT_CACHE_TTL);
  for (const declaration of [undefined, null, '', 'bogus', '10m', '1H', 'toString', 'constructor', '__proto__']) {
    assert.equal(ttlOf(declaration), DEFAULT_CACHE_TTL, String(declaration));
  }
  assert.notEqual(LONG_CACHE_TTL, DEFAULT_CACHE_TTL, 'the table keys a lifetime other than its default, or the case discriminates nothing');
});

test('loadedHandoffPayload attaches lineage headlines and the page as history_notes, with no cursor field, and names history_notes_unavailable when the page cannot be built', async () => {
  // One delivered handoff heading a one-session lineage whose only stored turn is noted.
  const store = {
    getHandoff: (id) => (id === 7
      ? { handoffId: 7, projectId: 'p', sessionId: 's-a', transcriptPath: '/t/a.jsonl', createdAt: 1 }
      : null),
    findParentDelivery: () => null,
    listTurnNotes: (sid) => (sid === 's-a' ? [{ turnNoteId: 1, uText: 'open the work', note: 'done' }] : []),
  };
  const history = { dialogueSource: { read: async () => ({}) }, dialogueProjection: createClaudeCodeDialogueProjection(), notice: 'notice' };
  const core = { found: true, handoff_id: 7, summary: 's' };
  const page = 'the page\n\nolder: S1-S1:1';
  const built = [];
  const historyNotesBuilder = async (args) => { built.push(args); return page; };

  const loaded = await loadedHandoffPayload(core, { store, historyNotesBuilder, ...history });
  assert.deepEqual(loaded, {
    ...core,
    lineage: [{ label: 'S1', headline: 'open the work' }],
    history_notes: page,
  });
  assert.equal(built.length, 1);
  assert.equal(built[0].store, store);
  assert.deepEqual(built[0].lineage.map(entry => entry.sessionId), ['s-a']);
  assert.equal(built[0].dialogueSource, history.dialogueSource);
  assert.equal(built[0].dialogueProjection, history.dialogueProjection);
  assert.equal(built[0].notice, 'notice');

  const failing = async () => { throw new Error('transcript unreadable'); };
  assert.deepEqual(await loadedHandoffPayload(core, { store, historyNotesBuilder: failing, ...history }),
    { ...core, history_notes_error: 'history_notes_unavailable' });
});

// The topics of the lineage's rows and the next task the delivered core carries are the page's alone: the builder takes them and the reply, the page built or the error, holds no field of either.
test('loadedHandoffPayload hands the topics of the rows of the lineage and the next task the delivered core carries to the page builder and answers no field for them, nor when the page cannot be built', async () => {
  const store = {
    getHandoff: id => (id === 7 ? { handoffId: 7, projectId: 'p', sessionId: 's-a', transcriptPath: '/t/a.jsonl', createdAt: 1 } : null),
    findParentDelivery: () => null,
    listTurnNotes: () => [{ turnNoteId: 1, uText: 'open the work', note: 'done' }],
    topicRowsOfHandoffs: ids => (ids.includes(7) ? [{ seq: 1, handoffId: 7, topicKey: 'figures', topicTitle: 'Figures', literals: ['2.36', '9417.58'] }] : []),
  };
  const history = { dialogueSource: { read: async () => ({}) }, dialogueProjection: createClaudeCodeDialogueProjection(), notice: 'notice' };
  const core = { found: true, handoff_id: 7, summary: 's', next_task: 'the task of the handoff' };
  const built = [];
  const historyNotesBuilder = async (args) => { built.push(args); return 'page'; };

  const loaded = await loadedHandoffPayload(core, { store, historyNotesBuilder, ...history });
  assert.deepEqual(built.map(args => [args.topics, args.nextTask]), [[[{ position: 0, title: 'Figures' }], 'the task of the handoff']]);
  assert.deepEqual(loaded, { found: true, handoff_id: 7, summary: 's', lineage: [{ label: 'S1', headline: 'open the work' }], history_notes: 'page' });

  const failing = async () => { throw new Error('transcript unreadable'); };
  assert.deepEqual(await loadedHandoffPayload(core, { store, historyNotesBuilder: failing, ...history }),
    { found: true, handoff_id: 7, summary: 's', history_notes_error: 'history_notes_unavailable' });
  const unreadable = { ...store, getHandoff: () => { throw new Error('store unavailable'); } };
  assert.deepEqual(await loadedHandoffPayload(core, { store: unreadable, historyNotesBuilder, ...history }),
    { found: true, handoff_id: 7, summary: 's', history_notes_error: 'history_notes_unavailable' });

  built.length = 0;
  await loadedHandoffPayload({ found: true, handoff_id: 7, summary: 's' }, { store, historyNotesBuilder, ...history });
  assert.deepEqual(built.map(args => [args.topics, args.nextTask]), [[[{ position: 0, title: 'Figures' }], null]], 'a core with no task asks the page for the topics and no task');
  built.length = 0;
  await loadedHandoffPayload({ found: true, handoff_id: 7, summary: 's' }, { store: { ...store, topicRowsOfHandoffs: () => [] }, historyNotesBuilder, ...history });
  assert.deepEqual(built.map(args => [args.topics, args.nextTask]), [[[], null]], 'a lineage with no row and no task asks the page for no section');
  built.length = 0;
  await loadedHandoffPayload(core, { store: { ...store, topicRowsOfHandoffs: () => { throw new Error('table unavailable'); } }, historyNotesBuilder, ...history });
  assert.deepEqual(built.map(args => [args.topics, args.nextTask]), [[null, 'the task of the handoff']], 'rows that cannot be read are topics the page cannot list, not a failure of the page');
});

// Three sessions that all hold turn_note rows (a session without rows is a gap, not a member of the
// list), the second and third headlines being the predecessors' next tasks. Two of them no longer fit one
// budget, so only the newest session keeps its headline.
test('loadedHandoffPayload carries the lineage within its budget, the older remainder as an omitted run', async () => {
  const longTask = (tag) => tag + '字'.repeat(1500 - tag.length);
  const row = (id, sessionId, day, nextTask) => ({
    handoffId: id, projectId: 'p', sessionId, transcriptPath: `/t/${sessionId}.jsonl`,
    createdAt: Date.parse(`2026-07-0${day}T00:00:00Z`), nextTask,
  });
  const handoffs = { 5: row(5, 's-a', 1, longTask('二')), 6: row(6, 's-b', 2, longTask('三')), 7: row(7, 's-c', 3, 'unused') };
  const parentOf = { 's-c': handoffs[6], 's-b': handoffs[5] };
  const store = {
    getHandoff: (id) => handoffs[id] ?? null,
    findParentDelivery: (_project, sessionId) => parentOf[sessionId] ?? null,
    listTurnNotes: (sessionId) => [{ turnNoteId: 1, uText: `ask of ${sessionId}`, note: 'done', sourceTimestamp: 1 }],
  };
  const history = { dialogueSource: { read: async () => ({}) }, dialogueProjection: createClaudeCodeDialogueProjection(), notice: 'notice' };
  const historyNotesBuilder = async () => 'page';

  const loaded = await loadedHandoffPayload({ found: true, handoff_id: 7 }, { store, historyNotesBuilder, ...history });
  assert.deepEqual(loaded.lineage, [
    { label: 'S1-S2', omitted: true },
    { label: 'S3', headline: handoffs[6].nextTask },
  ]);

  // The bound is a computation over the list already built, so a fault in either projection still
  // leaves only the shared error.
  const failing = async () => { throw new Error('transcript unreadable'); };
  assert.deepEqual(await loadedHandoffPayload({ found: true, handoff_id: 7 }, { store, historyNotesBuilder: failing, ...history }),
    { found: true, handoff_id: 7, history_notes_error: 'history_notes_unavailable' });
  const unreadable = { ...store, listTurnNotes: () => { throw new Error('store unavailable'); } };
  assert.deepEqual(await loadedHandoffPayload({ found: true, handoff_id: 7 }, { store: unreadable, historyNotesBuilder, ...history }),
    { found: true, handoff_id: 7, history_notes_error: 'history_notes_unavailable' });
});

test('isScoreMap accepts a plain object and rejects arrays, null and primitives', () => {
  assert.equal(isScoreMap({}), true);
  assert.equal(isScoreMap({ '/a.js': 'N' }), true);
  for (const value of [[], [['/a.js', 'N']], null, undefined, '', 'scores', 0, 1, true, false]) {
    assert.equal(isScoreMap(value), false, `rejects ${JSON.stringify(value)}`);
  }
  assert.equal(INVALID_SCORES_MESSAGE, 'Body must contain { scores: { key: "N"|"R"|"S"|"B"|"A" } }');
});

// A reliable status the way the hosts hand it to `statusWireWithLedger`: the ledger, keyed to the status's segment, turns the wallet clock on and carries the stop event.
const digestStatus = ({ withBDefault = true, rateLamp = {} } = {}) => ({
  model: 'claude-sonnet-4-5', L: 120000, B: 80000, ...(withBDefault ? { bDefault: 90000 } : {}),
  segment: 3, sourceLocator: '/x.jsonl',
  rateLamp: { reliable: true, br: 0.15, u: 2, mf: 0.3, gEma: 1500, billingCycle: {}, ...rateLamp },
});
const digestLedger = (extra = {}) => ({
  stateKey: stateKeyForStatus({ segment: 3 }), billProgress: 0.5, billCycleCount: 2, currentTurnSeq: 7,
  walletPhase: 0.37, walletLapCount: 0, ...extra,
});

test('statusDigest gives the ten keys of the statusline reading, each the value its renderer draws into the line', () => {
  const ledger = digestLedger({ lastStopEvent: { message: 'ctx is heavy' } });
  const payload = statusWireWithLedger(digestStatus(), ledger);
  const digest = statusDigest(payload);
  const line = formatLine(payload);

  assert.deepEqual(Object.keys(digest).sort(), ['B', 'L', 'alert', 'br', 'gEma', 'lamp', 'model', 'phase', 'reliable', 'u'].sort());
  assert.equal(digest.reliable, true);
  assert.equal(digest.model, payload.model);
  assert.equal(digest.lamp, payload.lamp);
  assert.equal(digest.lamp, 'amber');
  assert.equal(digest.B, payload.bDefault);
  assert.equal(digest.phase, payload.rateLamp.rentMeter.depthProgress);
  assert.equal(digest.phase, 0.37);
  assert.equal(digest.alert, 'ctx is heavy');
  for (const segment of [
    renderBr(digest.br), renderU({ u: digest.u }), renderDelta(digest.gEma), renderLB(digest.L, digest.B), renderMeterV3(digest.phase),
  ]) assert.ok(line.includes(segment), `the line holds ${JSON.stringify(segment)}`);
  assert.ok(line.endsWith(digest.alert), 'the alert is the second line');
});

test('statusDigest reads B from the payload when there is no bDefault', () => {
  const payload = statusWireWithLedger(digestStatus({ withBDefault: false }), digestLedger());
  assert.equal('bDefault' in payload, false);
  const digest = statusDigest(payload);
  assert.equal(digest.B, payload.B);
  assert.ok(formatLine(payload).includes(renderLB(digest.L, digest.B)));
});

test('statusDigest gives a null phase and the empty bar when the wallet clock is inactive, and a null alert without a stop event', () => {
  const payload = statusWireWithLedger(digestStatus(), null);
  assert.equal(payload.rateLamp.rentMeter.depthActive, false);
  const digest = statusDigest(payload);
  assert.equal(digest.phase, null);
  assert.equal(digest.alert, null);
  assert.ok(formatLine(payload).includes(renderBackstopProgress(payload.rateLamp)));
  assert.ok(formatLine(payload).includes('░░░░░░░░░░--%'));
  assert.equal(digest.reliable, true);
  assert.equal(digest.br, payload.rateLamp.br);
});

test('statusDigest of an unreliable payload nulls the measures and keeps model, L and B', () => {
  const payload = statusWireWithLedger(digestStatus({ rateLamp: { reliable: false } }), digestLedger({ lastStopEvent: { message: 'x' } }));
  const digest = statusDigest(payload);
  assert.deepEqual(digest, { reliable: false, model: payload.model, lamp: null, phase: null, br: null, u: null, gEma: null, L: 120000, B: 90000, alert: null });
});

test('statusDigest throws on a body that carries no rateLamp, a route error body included', () => {
  assert.throws(() => statusDigest({ error: 'not_found' }), TypeError);
  assert.throws(() => statusDigest({ model: 'm', L: 1, B: 2 }), TypeError);
});

describe('heldFilePayload', () => {
  const FILE_BYTES = 100;
  const FILES = {
    '/repo/nine.txt': Array.from({ length: 9 }, (_, at) => `l${at + 1}`).join('\n') + '\n',
    '/repo/five.txt': 'l1\nl2\nl3\nl4\nl5\n',
    '/repo/binary.dat': 'a\u0000b\n',
    '/repo/over.txt': 'x'.repeat(FILE_BYTES + 1),
  };
  const tree = createMemoryWorkingTree({ files: FILES, path: nodePath.posix, homeDir: null });
  const payloadOf = (path, lineNumbers, over = tree) => heldFilePayload(path, lineNumbers, over, { fileBytes: FILE_BYTES });
  const lines = (...numbers) => numbers.map(number => ({ number, text: `l${number}` }));

  test('the held lines are runs of consecutive numbers, each a window of the file\'s own text, beside its total', () => {
    assert.deepEqual(payloadOf('/repo/nine.txt', [2, 3, 4, 7]), {
      path: '/repo/nine.txt', total: 9, runs: [{ offset: 2, lines: lines(2, 3, 4) }, { offset: 7, lines: lines(7) }],
    });
  });

  test('a held line the file no longer reaches is dropped, a run left with none is no run', () => {
    assert.deepEqual(payloadOf('/repo/five.txt', [2, 8, 9]), { path: '/repo/five.txt', total: 5, runs: [{ offset: 2, lines: lines(2) }] });
    assert.deepEqual(payloadOf('/repo/five.txt', [8, 9]), { path: '/repo/five.txt', total: 5, runs: [] });
  });

  test('a file with no held line answers its total and no run', () => {
    assert.deepEqual(payloadOf('/repo/five.txt', []), { path: '/repo/five.txt', total: 5, runs: [] });
  });

  test('a selection is asked of the one text the windows are read from, and its lines go out beside them', () => {
    const reads = [];
    const counting = { ...tree, readText: key => { reads.push(key); return tree.readText(key); } };
    const asked = [];
    const select = text => { asked.push(text); return [2, 7]; };
    assert.deepEqual(heldFilePayload('/repo/nine.txt', [2, 3, 4, 7], counting, { fileBytes: FILE_BYTES }, select), {
      path: '/repo/nine.txt', total: 9, runs: [{ offset: 2, lines: lines(2, 3, 4) }, { offset: 7, lines: lines(7) }], selectedLines: [2, 7],
    });
    assert.deepEqual(asked, [FILES['/repo/nine.txt']], 'the text the tree gave');
    assert.deepEqual(reads, ['/repo/nine.txt'], 'read once for both');
  });

  test('a selection that answers none leaves the payload as it is, and a file that cannot be read asks for none', () => {
    assert.deepEqual(payloadOf('/repo/five.txt', [2]), { path: '/repo/five.txt', total: 5, runs: [{ offset: 2, lines: lines(2) }] });
    assert.deepEqual(heldFilePayload('/repo/five.txt', [2], tree, { fileBytes: FILE_BYTES }, () => null),
      { path: '/repo/five.txt', total: 5, runs: [{ offset: 2, lines: lines(2) }] });
    const select = () => { throw new Error('there is no text to select from'); };
    assert.deepEqual(heldFilePayload('/repo/absent.txt', [1], tree, { fileBytes: FILE_BYTES }, select), { path: '/repo/absent.txt', reason: 'missing' });
    assert.deepEqual(heldFilePayload('/repo/over.txt', [1], tree, { fileBytes: FILE_BYTES }, select), { path: '/repo/over.txt', reason: 'too-large' });
  });

  test('a file that cannot be read answers its reason and no text', () => {
    assert.deepEqual(payloadOf('/repo/absent.txt', [1]), { path: '/repo/absent.txt', reason: 'missing' });
    assert.deepEqual(payloadOf('/repo', [1]), { path: '/repo', reason: 'not-file' });
    assert.deepEqual(payloadOf('/repo/over.txt', [1]), { path: '/repo/over.txt', reason: 'too-large' });
    assert.deepEqual(payloadOf('/repo/binary.dat', [1]), { path: '/repo/binary.dat', reason: 'binary' });
    const refusing = { ...tree, readText: () => null };
    assert.deepEqual(payloadOf('/repo/five.txt', [1], refusing), { path: '/repo/five.txt', reason: 'unreadable' });
  });
});
