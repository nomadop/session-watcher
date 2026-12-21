import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, appendFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initStore, closeStoreGlobal, getStore } from '../lib/store.js';

const TMP = mkdtempSync(join(tmpdir(), 'sw-shf-'));
initStore(join(TMP, 't.sqlite'));
process.on('exit', () => { try { closeStoreGlobal(); } catch {} try { rmSync(TMP, { recursive: true, force: true }); } catch {} });

import { createServer } from '../server.js';
import { KEYWORD_REASONS } from '../lib/handoff-keywords.js';
import { bootTestServer, composeForTranscript, writeMeasuredTranscript } from './helpers/server-boot.js';
import { assistantToolUse, skillPayloadRow, toolResult, ts, usage } from './helpers/transcript-fixtures.js';
import { CC_HOME, linesText, treeOf } from './helpers/attribution-fixtures.js';

void createServer;   // wired by the composition helper below

// The files the reads below show, declared once: the results are numbered from these lines and the working tree
// the composition attributes against holds the same files.
const PROJECT_ROOT = '/workspace';
const PARTIAL_LINES = Array.from({ length: 21 }, (unused, i) => `const v${i + 1} = ${i + 1};`);
const FULL_LINES = [1, 2, 3].map(n => `const w${n} = ${n};`);

// Read tool pairs that make one path resident with EXACTLY the given line coverage. A partial read is a
// line-fragment update keyed by source line, so the coverage is what the result's own `N\t` prefixes say —
// which is why these ranges can be asserted as the ranges the Source reports.
function partialReads(path, ranges) {
  const rows = [];
  ranges.forEach(([from, to], i) => {
    const lines = [];
    for (let n = from; n <= to; n++) lines.push(`${n}\t${PARTIAL_LINES[n - 1]}`);
    rows.push(assistantToolUse({
      uuid: `xr${i}`, messageId: `xrm${i}`, toolUseId: `xrt${i}`, name: 'Read',
      input: { file_path: path, offset: from, limit: to - from + 1 }, timestamp: ts(3),
      model: 'deepseek-v4-pro', usage: usage({ input: 40, output: 30, cacheRead: 60000 + i * 500 }),
    }));
    rows.push(toolResult({ uuid: `xrr${i}`, toolUseId: `xrt${i}`, content: lines.join('\n') }));
  });
  return rows;
}

// A WHOLE-content read: no offset, so the resource is marked `fullSnapshot` and its line coverage is
// suppressed by that flag rather than by holding no lines.
function fullRead(path) {
  const lines = FULL_LINES.map((line, i) => `${i + 1}\t${line}`);
  return [
    assistantToolUse({
      uuid: 'xf0', messageId: 'xfm0', toolUseId: 'xft0', name: 'Read',
      input: { file_path: path }, timestamp: ts(3),
      model: 'deepseek-v4-pro', usage: usage({ input: 40, output: 30, cacheRead: 61000 }),
    }),
    toolResult({ uuid: 'xfr0', toolUseId: 'xft0', content: lines.join('\n') }),
  ];
}

// A Markdown document whose top-level headings are the kept symbols, the section appended to it later, and
// the document they make. A read's result carries the file's own numbered lines, so a resource's
// coverage is the lines the read saw, keyed by source line.
const NOTES_LINES = ['# Alpha', '', 'alpha body', '', '# Beta', '', 'beta body'];
const GAMMA_LINES = ['', '# Gamma', '', 'gamma body'];
const GROWN_LINES = [...NOTES_LINES, ...GAMMA_LINES];
const NOTES_DOC = NOTES_LINES.join('\n') + '\n';
const GAMMA_SECTION = GAMMA_LINES.join('\n') + '\n';
const GROWN_DOC = GROWN_LINES.join('\n') + '\n';

// The first source line the overlapping re-read asks for: inside `Beta`, which the first read already saw.
const OVERLAP_FROM = 5;

const numberedFrom = (lines, from) => lines.map((line, index) => `${from + index}\t${line}`).join('\n');

function wholeMarkdownRead(path, lines = NOTES_LINES, { tag = 'xm', cacheRead = 62000 } = {}) {
  return [
    assistantToolUse({
      uuid: `${tag}0`, messageId: `${tag}m0`, toolUseId: `${tag}t0`, name: 'Read',
      input: { file_path: path }, timestamp: ts(3),
      model: 'deepseek-v4-pro', usage: usage({ input: 40, output: 30, cacheRead }),
    }),
    toolResult({ uuid: `${tag}r0`, toolUseId: `${tag}t0`, content: numberedFrom(lines, 1) }),
  ];
}

// A PARTIAL read: an offset makes the update a line-keyed merge rather than a whole-content replacement.
function partialMarkdownRead(path, lines, from) {
  return [
    assistantToolUse({
      uuid: 'xq0', messageId: 'xqm0', toolUseId: 'xqt0', name: 'Read',
      input: { file_path: path, offset: from, limit: lines.length }, timestamp: ts(4),
      model: 'deepseek-v4-pro', usage: usage({ input: 45, output: 30, cacheRead: 63000 }),
    }),
    toolResult({ uuid: 'xqr0', toolUseId: 'xqt0', content: numberedFrom(lines, from) }),
  ];
}

// `files` (absolute path → text) composes the server over a memory tree that holds them; absent, the composition
// reads the process's own tree.
async function withServer(fn, { extraEntries = [], projectRoot = null, files = null } = {}) {
  const composed = composeForTranscript({
    transcriptPath: writeMeasuredTranscript({ steps: 30, extraEntries }),
    sessionId: 'sid-srv', projectId: 'proj-srv', projectRoot,
    ...(files ? { workingTree: treeOf(files, CC_HOME) } : {}),
  });
  const { server, stopTimers } = composed.handle;
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  try {
    await fn(port, composed.watcher, composed.store, composed.appendRows);
  } finally { stopTimers(); await composed.teardown(); }
}

test('GET /api/buckets is enriched with metrics + session_id + snake_case last_active_turn', async () => {
  await withServer(async (port) => {
    const data = await (await fetch(`http://127.0.0.1:${port}/api/buckets`)).json();
    assert.equal(data.session_id, 'sid-srv');
    assert.equal(typeof data.current_turn, 'number');
    assert.equal(typeof data.generated_at, 'number');
    assert.ok(data.metrics && typeof data.metrics.br !== 'undefined');
    assert.ok('b_total' in data.metrics && 'c_ratio' in data.metrics && 'pp' in data.metrics);
    if (data.paths.length) assert.ok('last_active_turn' in data.paths[0]);
  });
});

const prepareRoute = (port, body) => fetch(`http://127.0.0.1:${port}/api/handoff/prepare`, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
});
const loadRoute = async (port, token) => (await fetch(`http://127.0.0.1:${port}/api/handoff/load?load_token=${token}`)).json();

// A file read in two parts, which the transcript makes resident at the lines the reads saw.
const PARTS = { extraEntries: partialReads('src/injected.js', [[10, 12], [20, 21]]), projectRoot: PROJECT_ROOT, files: { [`${PROJECT_ROOT}/src/injected.js`]: linesText(PARTIAL_LINES) } };

test('POST /api/handoff/prepare → ready + load_token; GET load by token round-trips', async () => {
  await withServer(async (port) => {
    const prep = await (await prepareRoute(port, { summary: 'Refactor auth middleware', next_task: 'fix token refresh' })).json();
    assert.equal(prep.status, 'ready');
    assert.ok(prep.load_token && prep.load_token.split('-').length === 3);
    assert.equal(typeof prep.summary_tokens, 'number');
    assert.deepEqual(Object.keys(prep).sort(), ['instruction', 'kept_paths', 'kept_tokens', 'load_token', 'status', 'summary_tokens']);
    // Same-session no-param load → found:false (auto-match excludes own session)
    const load = await (await fetch(`http://127.0.0.1:${port}/api/handoff/load`)).json();
    assert.equal(load.found, false, 'auto-match excludes own session');
    // Token load still works
    const byTok = await loadRoute(port, prep.load_token);
    assert.equal(byTok.found, true);
    assert.equal(byTok.load_token, prep.load_token);
    assert.strictEqual(byTok.next_task, undefined, 'next_task removed from load response');
    assert.equal(byTok.paths_to_keep[0].path, `${PROJECT_ROOT}/src/injected.js`, 'the file at A, by its resource key');
    assert.strictEqual(byTok.previous_segment, undefined, 'previous_segment should not be exposed in load response');
    assert.equal(byTok.project_dir, 'proj-srv', 'load response includes project_dir from DB record');
  }, PARTS);
});

test('POST prepare refuses a name it no longer takes with one reply, and writes nothing', async () => {
  await withServer(async (port, watcher, store) => {
    for (const body of [
      { summary: 'x', paths_to_keep: [{ path: 'src/app.js' }] }, { summary: 'x', skills_to_keep: ['tdd'] }, { summary: 'x', observed_segment: 1 },
      { summary: 'x', paths_to_keep: [], skills_to_keep: [], observed_segment: 1, other: 1 },
    ]) {
      const res = await prepareRoute(port, body);
      assert.equal(res.status, 400, JSON.stringify(body));
      const reply = await res.json();
      assert.equal(reply.error, 'unknown_parameters');
      assert.deepEqual(reply.parameters, Object.keys(body).filter(name => name !== 'summary'));
      assert.match(reply.instruction, /apply_scores/);
    }
    assert.equal(store._db.prepare('SELECT COUNT(*) c FROM handoff').get().c, 0);
  });
});

test('POST prepare takes keywords of any shape and answers a refusal beside a ready handoff, which writes no row of the topic table and leaves its keywords column empty', async () => {
  await withServer(async (port, watcher, store) => {
    const route = await (await prepareRoute(port, { summary: 'with keywords', keywords: 'not an array' })).json();
    assert.equal(route.status, 'ready');
    assert.deepEqual(route.keywords, { added: 0, rejected: [{ reason: KEYWORD_REASONS.notArray }] });
    const nulled = await (await prepareRoute(port, { summary: 'with null keywords', keywords: null })).json();
    assert.deepEqual(nulled.keywords, { added: 0, rejected: [{ reason: KEYWORD_REASONS.notArray }] });
    const bare = await (await prepareRoute(port, { summary: 'with no keywords' })).json();
    assert.equal(bare.keywords, undefined);
    assert.equal(store._db.prepare('SELECT keywords FROM handoff WHERE load_token = ?').get(route.load_token).keywords, null);
    assert.equal(store._db.prepare('SELECT COUNT(*) AS c FROM topic_row').get().c, 0);
  });
});

test('a Claude Code load prints the topics the handoff kept as the section of its page, each title and no literal, and no field of the payload carries the rows or the task', async () => {
  await withServer(async (port, watcher, store) => {
    const prep = await (await prepareRoute(port, { summary: 'kept words', next_task: 'the task of the handoff', keywords: [{ topic: 'the lines read', literals: ['const v10 = 10;', 'never-said'] }] })).json();
    assert.deepEqual(prep.keywords.added, 1);
    assert.equal(store._db.prepare('SELECT keywords FROM handoff WHERE load_token = ?').get(prep.load_token).keywords, null, 'the column is no longer written');
    const loaded = await loadRoute(port, prep.load_token);
    const [, section] = loaded.history_notes.split('\n\n');

    assert.match(section, /^Topics settled in earlier sessions\. .*\nthe lines read$/);
    assert.equal('keywords' in loaded, false);
    assert.equal('next_task' in loaded, false);
  }, PARTS);
});

test('POST prepare rejects an oversized summary and redacts a secret', async () => {
  await withServer(async (port) => {
    const tooLong = await (await prepareRoute(port, { summary: 'x'.repeat(10001) })).json();
    assert.equal(tooLong.error, 'summary_too_long');
    const secret = await (await prepareRoute(port, { summary: 'key sk-ABCDEF0123456789ABCDEF', next_task: 'ghp_ABCDEF0123456789ABCDEFGHIJ' })).json();
    assert.equal(secret.status, 'ready');
    const load = await loadRoute(port, secret.load_token);
    assert.ok(!load.summary.includes('sk-ABCDEF'), 'secret redacted in stored summary');
  });
});

test('prepare keeps the lines the resident coverage holds of a file read in parts, as ranges', async () => {
  await withServer(async (port) => {
    const prep = await (await prepareRoute(port, { summary: 'Lines test' })).json();
    assert.equal(prep.status, 'ready');
    const entry0 = (await loadRoute(port, prep.load_token)).paths_to_keep[0];
    assert.deepEqual(entry0.lines, [[10, 12], [20, 21]], 'the resident lines collapse into ranges');
  }, PARTS);
});

test('prepare writes ranges for a file read whole as well', async () => {
  const testPath = 'src/full.js';
  await withServer(async (port) => {
    const prep = await (await prepareRoute(port, { summary: 'Full snapshot test' })).json();
    assert.equal(prep.status, 'ready');
    const entry0 = (await loadRoute(port, prep.load_token)).paths_to_keep[0];
    assert.equal(entry0.path, `${PROJECT_ROOT}/${testPath}`);
    assert.deepEqual(entry0.lines, [[1, 3]], 'a whole-file read keeps the whole file');
  }, {
    extraEntries: fullRead(testPath), projectRoot: PROJECT_ROOT,
    files: { [`${PROJECT_ROOT}/${testPath}`]: linesText(FULL_LINES) },
  });
});

test('a file scored at N is left out of the handoff and one scored back at A is kept', async () => {
  await withServer(async (port, watcher) => {
    const path = `${PROJECT_ROOT}/src/injected.js`;
    watcher.applyScores({ [path]: 'N' });
    const out = await (await prepareRoute(port, { summary: 'Scored out' })).json();
    assert.equal(out.kept_paths, 0);
    assert.deepEqual((await loadRoute(port, out.load_token)).paths_to_keep, []);
    watcher.applyScores({ [path]: 'A' });
    const back = await (await prepareRoute(port, { summary: 'Scored back' })).json();
    assert.equal(back.kept_paths, 1);
  }, PARTS);
});

test('prepare reads the file as it is now, so an appended section is kept at A only through the lines the read saw', async () => {
  const projectDir = mkdtempSync(join(tmpdir(), 'sw-shf-grow-'));
  const notesPath = join(projectDir, 'notes.md');
  writeFileSync(notesPath, NOTES_DOC);
  try {
    await withServer(async (unusedPort, watcher, store) => {
      appendFileSync(notesPath, GAMMA_SECTION);
      const prep = await watcher.prepareHandoff({ summary: 'keep the lines the read actually saw' });
      assert.equal(prep.status, 'ready');
      const row = store._db.prepare('SELECT paths_to_keep FROM handoff WHERE load_token = ?').get(prep.load_token);
      const entry = JSON.parse(row.paths_to_keep)[0];
      assert.deepEqual(entry.lines, [[1, 7]], 'the appended Gamma section is no line the read saw');
      assert.equal(entry.symbolRanges, undefined);
      assert.equal(entry.symbols, undefined);
    }, { extraEntries: wholeMarkdownRead(notesPath), projectRoot: projectDir });
  } finally {
    rmSync(projectDir, { recursive: true, force: true });
  }
});

// The whole-then-partial half of the same chain, and the one shape where a source line is observed by more
// than one read: the second read starts at `OVERLAP_FROM`, inside what the first read already saw, and runs
// past the section appended between them. A control resource holding the grown document, read whole in one
// go, is what the belief has to land on — each read is a single-impact read, so both resources carry the same
// overhead, and equal beliefs mean equal fragment unions. The repeated lines are still charged
// in SPEND, where `resource.overhead` is assigned per impact rather than accumulated — which is what
// separates the belief from what it cost. `test/measurement-engine.effects.test.js`
// (`upserts by resource-local natural key`) holds the same upsert at the ledger's own boundary; what this
// case adds is the chain from the numbered lines of a read through prepare into the Store.
test('an overlapping partial read extends the coverage without re-counting the lines it repeats', async () => {
  const projectDir = mkdtempSync(join(tmpdir(), 'sw-shf-grow-'));
  const notesPath = join(projectDir, 'notes.md');
  const controlPath = join(projectDir, 'control.md');
  writeFileSync(notesPath, NOTES_DOC);
  writeFileSync(controlPath, GROWN_DOC);
  const entries = [
    ...wholeMarkdownRead(notesPath),
    ...wholeMarkdownRead(controlPath, GROWN_LINES, { tag: 'xc', cacheRead: 62500 }),
  ];
  try {
    await withServer(async (unusedPort, watcher, store, appendRows) => {
      appendFileSync(notesPath, GAMMA_SECTION);
      // Chained onto the fixture's own leaf: a null-parent row is a topology root, which is a compact epoch,
      // and the epoch would install a fresh ledger where this case's first read never happened.
      appendRows(partialMarkdownRead(notesPath, GROWN_LINES.slice(OVERLAP_FROM - 1), OVERLAP_FROM),
        { parentUuid: entries[entries.length - 1].uuid });

      const bucket = watcher.getBucketData();
      const grown = bucket.paths.find(row => row.path === notesPath);
      const control = bucket.paths.find(row => row.path === controlPath);
      assert.equal(grown.readCount, 2, 'the overlapping read reached the same resource');
      assert.equal(grown.tokens, control.tokens, 'the repeated lines are covered, never counted a second time');
      assert.ok(grown.totalSpent > control.totalSpent, 'and the repeated read is charged in spend');

      const prep = await watcher.prepareHandoff({ summary: 'keep the lines both reads saw' });
      assert.equal(prep.status, 'ready');
      const row = store._db.prepare('SELECT paths_to_keep FROM handoff WHERE load_token = ?').get(prep.load_token);
      const kept = JSON.parse(row.paths_to_keep).find(entry => entry.path === notesPath);
      assert.deepEqual(kept.lines, [[1, 11]]);
    }, { extraEntries: entries, projectRoot: projectDir });
  } finally {
    rmSync(projectDir, { recursive: true, force: true });
  }
});

// A skill launched in the session: its resident total is a resource of its own, at N until scored.
function skillLaunch(name, tag = 'xs') {
  return [
    assistantToolUse({
      uuid: `${tag}0`, messageId: `${tag}m0`, toolUseId: `${tag}t0`, name: 'Skill', input: { skill: name }, timestamp: ts(3),
      model: 'deepseek-v4-pro', usage: usage({ input: 40, output: 30, cacheRead: 64000 }),
    }),
    toolResult({ uuid: `${tag}r0`, parentUuid: `${tag}0`, toolUseId: `${tag}t0`, content: `Launching skill: ${name}` }),
    skillPayloadRow({ uuid: `${tag}r1`, parentUuid: `${tag}r0`, sourceToolUseID: `${tag}t0`, text: `Base directory for this skill: /skills/${name}\n\n# ${name}\n\n${'content '.repeat(60)}`, timestamp: ts(3) }),
  ];
}

test('a skill is kept when it is scored at A and not before, and the handoff reads skills_to_keep from the tiers', async () => {
  await withServer(async (port, watcher) => {
    const unscored = await (await prepareRoute(port, { summary: 'Skills test' })).json();
    assert.equal(unscored.status, 'ready');
    assert.strictEqual((await loadRoute(port, unscored.load_token)).skills_to_keep, undefined, 'no skills_to_keep for a skill at N');

    assert.equal(watcher.applyScores({ 'skill:tdd': 'A' }).changed, true);
    const scored = await (await prepareRoute(port, { summary: 'Skills scored' })).json();
    assert.deepEqual((await loadRoute(port, scored.load_token)).skills_to_keep, ['tdd']);
  }, { extraEntries: skillLaunch('tdd') });
});

// Claude Code names a plugin's skill by its plugin: the handoff's own skills are `session-watcher:sw-handoff` and `session-watcher:sw-load` in its log, and another plugin's skill of the same bare name is no skill of the handoff.
test('no handoff keeps the skills of this plugin under their Claude Code names at any tier, nor counts their tokens, while a skill of another plugin of the same bare name is kept', async () => {
  const own = ['session-watcher:sw-handoff', 'session-watcher:sw-load', 'sw-handoff'];
  const kept = ['tdd', 'other-plugin:sw-handoff'];
  await withServer(async (port, watcher) => {
    watcher.applyScores(Object.fromEntries(kept.map(name => [`skill:${name}`, 'A'])));
    const control = await (await prepareRoute(port, { summary: 'Skills the handoff may keep' })).json();
    assert.ok(control.kept_tokens > 0);

    watcher.applyScores(Object.fromEntries(own.map(name => [`skill:${name}`, 'A'])));
    // The exclusion is the rule's alone only while each native candidate stands at A and contributes: a rejected score or a lost or renamed candidate would leave the names out for another reason.
    const rows = new Map(watcher.getBucketData().skills.map(row => [row.name, row]));
    for (const name of own) {
      assert.equal(watcher.scoreCandidates().find(({ key }) => key === `skill:${name}`)?.tier, 'A', name);
      assert.ok(rows.get(name)?.bContribution > 0, name);
    }
    const scored = await (await prepareRoute(port, { summary: 'Skills scored at A' })).json();
    assert.deepEqual((await loadRoute(port, scored.load_token)).skills_to_keep.sort(), [...kept].sort());
    assert.equal(scored.kept_tokens, control.kept_tokens);
  }, { extraEntries: [...own, ...kept].flatMap((name, at) => skillLaunch(name, `xs${at}`)) });
});

test('POST prepare with a load_token revises from the tiers and keeps what it is not passed', async () => {
  await withServer(async (port, watcher) => {
    const post = async (body) => {
      const res = await prepareRoute(port, body);
      return { status: res.status, body: await res.json() };
    };
    const created = await post({ summary: 'old summary', next_task: 'old next' });
    assert.equal(created.body.status, 'ready');
    assert.equal(created.body.kept_paths, 1);
    watcher.applyScores({ [`${PROJECT_ROOT}/src/injected.js`]: 'N' });
    const bare = await post({ load_token: created.body.load_token });
    assert.equal(bare.status, 200);
    assert.deepEqual(bare.body.patched, ['paths_to_keep', 'skills_to_keep']);
    assert.equal(bare.body.kept_paths, 0, 'the rescore reaches the handoff with the token alone');
    const patched = await post({ load_token: created.body.load_token, summary: 'new summary' });
    assert.deepEqual(patched.body.patched, ['summary', 'paths_to_keep', 'skills_to_keep']);
    assert.equal(patched.body.load_token, created.body.load_token, 'a revision keeps the token');
    // The load delivers the row and a delivered token is create mode, so it comes after every revision.
    const load = await loadRoute(port, created.body.load_token);
    assert.equal(load.found, true);
    assert.equal(load.summary, 'new summary');
    assert.deepEqual(load.paths_to_keep, []);
  }, PARTS);
});

test('POST prepare answers 400 for a create without a summary', async () => {
  await withServer(async (port) => {
    const noSummary = await prepareRoute(port, {});
    assert.equal(noSummary.status, 400);
    assert.equal((await noSummary.json()).error, 'summary_required');
    const unknown = await prepareRoute(port, { load_token: 'no-such-token', summary: 'x' });
    assert.equal(unknown.status, 404);
    assert.equal((await unknown.json()).error, 'token_not_found');
  });
});

// ── Auto-match (no-params) endpoint tests ───────────────────────────────────

test('GET /api/handoff/load (no params): single pending from other session → auto-match + stamp', async () => {
  await withServer(async (port, watcher, store) => {
    // Insert a handoff from a DIFFERENT session for the same project, into the owner's OWN store.
    store.insertHandoff({
      sessionId: 'other-session-1',
      segment: 0,
      loadToken: 'auto-aaa-bbb',
      createdAt: Date.now(),
      pathsToKeep: JSON.stringify([{ path: 'src/x.js' }]),
      summary: 'Auto-match single test',
      nextTask: 'do the thing',
      summaryTokens: 10,
      projectId: 'proj-srv',
    });

    const resp = await fetch(`http://127.0.0.1:${port}/api/handoff/load`);
    const data = await resp.json();
    assert.equal(data.found, true, 'single pending handoff from other session is auto-matched');
    assert.strictEqual(data.next_task, undefined, 'next_task removed from load response');
    assert.equal(data.load_token, 'auto-aaa-bbb');
    // Verify it was stamped (delivered_at set)
    const recheck = await (await fetch(`http://127.0.0.1:${port}/api/handoff/load`)).json();
    assert.equal(recheck.found, false, 'after delivery stamp, no more pending');
  });
});

test('GET /api/handoff/load (no params): multiple pending → ambiguous response with candidates', async () => {
  await withServer(async (port, watcher, store) => {
    // Insert TWO handoffs from different sessions for same project
    store.insertHandoff({
      sessionId: 'other-session-2',
      segment: 0,
      loadToken: 'amb-aaa-111',
      createdAt: Date.now() - 1000,
      pathsToKeep: JSON.stringify([{ path: 'src/a.js' }]),
      summary: 'First ambiguous',
      nextTask: 'task alpha',
      summaryTokens: 5,
      projectId: 'proj-srv',
    });
    store.insertHandoff({
      sessionId: 'other-session-3',
      segment: 0,
      loadToken: 'amb-bbb-222',
      createdAt: Date.now(),
      pathsToKeep: JSON.stringify([{ path: 'src/b.js' }]),
      summary: 'Second ambiguous',
      nextTask: 'task beta',
      summaryTokens: 5,
      projectId: 'proj-srv',
    });

    const resp = await fetch(`http://127.0.0.1:${port}/api/handoff/load`);
    const data = await resp.json();
    assert.equal(data.found, false, 'ambiguous case returns found:false');
    assert.equal(data.ambiguous, true);
    assert.ok(Array.isArray(data.candidates));
    assert.ok(data.candidates.length >= 2, 'at least 2 candidates');
    // Candidates should have load_token and next_task_preview
    const tokens = data.candidates.map(c => c.load_token);
    assert.ok(tokens.includes('amb-aaa-111') || tokens.includes('amb-bbb-222'));
    assert.ok(data.candidates[0].next_task_preview);
  });
});

test('GET /api/handoff/load (no params): null projectId → found:false', async () => {
  // With no project identity there is nothing to scope an auto-match to, so delivery returns without a read.
  const composed = composeForTranscript({
    transcriptPath: writeMeasuredTranscript({ steps: 30 }), sessionId: 'sid-noproj', projectId: null,
  });
  const { server, stopTimers } = composed.handle;
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  try {
    const data = await (await fetch(`http://127.0.0.1:${port}/api/handoff/load`)).json();
    assert.equal(data.found, false, 'null projectId means no auto-match possible');
  } finally { stopTimers(); await composed.teardown(); }
});

test('GET /api/handoff/load (no params): expired handoff (beyond TTL) → found:false', async () => {
  // An isolated projectId so no earlier test's rows can produce a false-positive pass.
  const composed = composeForTranscript({
    transcriptPath: writeMeasuredTranscript({ steps: 30 }),
    sessionId: 'sid-ttl', projectId: 'proj-ttl-isolated',
  });
  const { server, stopTimers } = composed.handle;
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  try {
    composed.store.insertHandoff({
      sessionId: 'other-session-expired',
      segment: 0,
      loadToken: 'exp-aaa-zzz',
      createdAt: Date.now() - (8 * 24 * 3600 * 1000),   // older than HANDOFF_HOOK_TTL_DAYS
      pathsToKeep: JSON.stringify([{ path: 'src/old.js' }]),
      summary: 'Expired handoff',
      nextTask: 'stale task',
      summaryTokens: 5,
      projectId: 'proj-ttl-isolated',
    });
    const data = await (await fetch(`http://127.0.0.1:${port}/api/handoff/load`)).json();
    assert.equal(data.found, false, 'expired handoff must not be auto-matched');
  } finally { stopTimers(); await composed.teardown(); }
});


// Delivery is one transaction: the row read, the first primary binding and the load attempt all commit
// together, so a failed attempt write publishes no content at all — not a partial response with the
// summary and the notes page in it.
test('delivery write failure: an explicit token and an auto-match both answer a contentless 503', async (t) => {
  const ctx = await bootTestServer({ sessionId: 'sid-deliver-fail', projectId: 'proj-deliver-fail' });
  t.after(() => ctx.teardown());
  const loadToken = 'tok-deliver-fail';
  ctx.store.insertHandoff({
    sessionId: 'session-df-src', segment: 0, loadToken,
    createdAt: Date.now(), pathsToKeep: '[]', summary: 'delivery failure test',
    summaryTokens: 10, projectId: 'proj-deliver-fail',
  });
  const original = ctx.store._stmts.insertHandoffLoad;
  ctx.store._stmts.insertHandoffLoad = { run() { throw new Error('injected delivery failure'); } };
  try {
    for (const url of [`/api/handoff/load?load_token=${loadToken}`, '/api/handoff/load']) {
      const res = await ctx.requestRaw(url);
      assert.equal(res.status, 503, url);
      // The exact body is the assertion: it proves no content field — summary, paths, notes page —
      // reached the response.
      assert.deepEqual(await res.json(), { error: 'handoff_delivery_unavailable', retryable: true }, url);
    }
  } finally {
    ctx.store._stmts.insertHandoffLoad = original;
  }
});
