import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { bootTestServer } from './helpers/server-boot.js';
import { _seedDeliveredHandoff } from './helpers/handoff-seed.js';
import { writeTranscript, userMessage, assistantObservation, ts } from './helpers/transcript-fixtures.js';
import { ccCallLog, ccReadResultText } from './helpers/attribution-fixtures.js';
import {
  UNUSABLE_POSITIONS_MESSAGE, NO_HANDOFF_MESSAGE, HISTORY_UNREADABLE_MESSAGE, labelOutOfRangeMessage,
} from '../lib/turn-tool-recovery.js';

describe('turn read tools', () => {
  let ctx, loadToken, dir;
  const sessionId = 'sid-read-tools';
  const sourceSessionId = 'session-read-tools-src';

  const seed = (store, opts) => {
    const path = writeTranscript(dir, [
      userMessage({ uuid: opts.uuid, text: opts.literal, timestamp: ts(1) }),
      assistantObservation({ uuid: `a-${opts.uuid}`, parentUuid: opts.uuid, messageId: `m-${opts.uuid}`,
        timestamp: ts(2), blocks: [{ type: 'text', text: 'read tools evidence' }] }),
    ]);
    const id = _seedDeliveredHandoff(store, {
      sessionId, sourceSessionId: opts.sourceSessionId, loadToken: opts.loadToken,
      transcriptPath: path, ...(opts.projectId ? { projectId: opts.projectId } : {}),
    });
    store.upsertTurnNotes([{
      sourceSessionId: opts.sourceSessionId, anchorUuid: opts.uuid,
      uText: opts.literal, uOriginalChars: opts.literal.length,
      note: 'read tools evidence', searchTerms: `${opts.literal} read tools evidence`,
      sourceTimestamp: Date.parse(ts(1)),
    }]);
    return id;
  };

  before(async () => {
    ctx = await bootTestServer({ sessionId });
    dir = mkdtempSync(join(tmpdir(), 'sw-read-tools-'));
    loadToken = 'tok-read-tools';
    seed(ctx.store, { uuid: 'u-rt-0', literal: 'turn9data', sourceSessionId, loadToken });

    // The delivery ROW is what makes the head resolvable without a parameter: findLatestDeliveryInSession
    // joins handoff_load, and only a real load inserts into it. This mirrors production exactly.
    await ctx.request(`/api/handoff/load?load_token=${loadToken}`, {});
  });

  after(async () => {
    await ctx.teardown();
    rmSync(dir, { recursive: true, force: true });
  });

  test('history_grep answers the hits as text, each under the block that covers it with its note', async () => {
    const text = await ctx.turnReadService.historyGrep({ q: ['turn9data'] });
    assert.equal(typeof text, 'string');
    assert.match(text, /^S1  /);
    assert.match(text, /\nS1:1-\d+\nS1:1 U: turn9data\n\| read tools evidence$/);
  });

  test('history_locate answers the block the word reaches as text, whole with its note', async () => {
    const text = await ctx.turnReadService.historyLocate({ q: ['turn9data'] });
    assert.equal(typeof text, 'string');
    assert.match(text, /^S1  /);
    assert.match(text, /\nS1:1-\d+\nS1:1 U: turn9data\n\| read tools evidence$/);
  });

  // Identity, not a phrase: an address the caller supplied is rethrown carrying exactly the sentence the
  // module exports for it, so rewording the sentence moves both sides at once and no phrase is pinned.
  test('a range that names no session of the lineage throws its sentence, not a retry', async () => {
    await assert.rejects(() => ctx.turnReadService.historyNotes({ range: 'S9:999999' }),
      { message: labelOutOfRangeMessage({ label: 'S9', count: 1 }) });
  });

  test('a range of the search that names no session of the lineage throws its sentence too', async () => {
    await assert.rejects(() => ctx.turnReadService.historyGrep({ q: ['turn9data'], range: 'S9:999999' }),
      { message: labelOutOfRangeMessage({ label: 'S9', count: 1 }) });
    await assert.rejects(() => ctx.turnReadService.historyLocate({ q: ['turn9data'], range: 'S9:999999' }),
      { message: labelOutOfRangeMessage({ label: 'S9', count: 1 }) });
  });

  // The service runs over the real store here, so the headline projection's own reads are exercised, not a
  // stand-in for them: the root's headline is its opening, which is the text of the turn the note is on.
  test('lineageHeadlines reads a position of the lineage a load delivered and throws for one it lacks', async () => {
    assert.deepEqual(await ctx.turnReadService.lineageHeadlines({ k: '1' }), {
      lineage: [{ label: 'S1', headline: 'turn9data' }],
    });
    await assert.rejects(() => ctx.turnReadService.lineageHeadlines({ k: '2' }), { message: UNUSABLE_POSITIONS_MESSAGE });
    await assert.rejects(() => ctx.turnReadService.lineageHeadlines({ k: 'S1' }), { message: UNUSABLE_POSITIONS_MESSAGE });
  });

  // The route exists so this equality can be pinned (it has no production caller): the tool's answer is
  // the route's body for the same head and positions, nothing added and nothing bounded.
  test('lineage_headlines equals curling the HTTP route with the resolved head', async () => {
    const head = ctx.store.findLatestDeliveryInSession(sessionId).handoffId;
    for (const k of ['1', '1-1,1']) {
      const viaTool = await ctx.turnReadService.lineageHeadlines({ k });
      const viaHttp = await ctx.request(`/api/lineage/headlines?lineage_head=${head}&k=${k}`, {});
      assert.deepEqual(viaTool, viaHttp, k);
      assert.equal(viaHttp.lineage.length, 1, k);
    }
  });

  test('a bare session label reaches its notes, and a missing one is the label sentence', async () => {
    const viaTool = await ctx.turnReadService.historyNotes({ range: 'S1' });
    assert.ok(viaTool.includes('turn9data'));
    await assert.rejects(() => ctx.turnReadService.historyNotes({ range: 'S9' }),
      { message: labelOutOfRangeMessage({ label: 'S9', count: 1 }) });
  });

  // The delivery lookup carries no project predicate, so a cross-project capability token stays
  // readable through the tools. With a project filter this call would answer no_handoff_loaded about a
  // handoff the session had just loaded, and the load response mints no address at all — these tools
  // are the whole read surface for it.
  test('a cross-project handoff loaded into this session is still readable', async () => {
    const crossToken = 'tok-read-tools-x';
    seed(ctx.store, { uuid: 'u-rt-x', literal: 'crossreadneedle',
      sourceSessionId: 'session-read-tools-x', loadToken: crossToken, projectId: 'project-X' });
    await ctx.request(`/api/handoff/load?load_token=${crossToken}`, {});

    const viaTool = await ctx.turnReadService.historyNotes({});
    assert.ok(viaTool.includes('crossreadneedle'));
  });

  test('a session with no delivered handoff gets no_handoff_loaded from the headlines, and the notes, the search and the locate the sentence for it', async () => {
    const fresh = await bootTestServer({ sessionId: 'sid-no-delivery' });
    try {
      await assert.rejects(() => fresh.turnReadService.historyNotes({}), { message: NO_HANDOFF_MESSAGE });
      await assert.rejects(() => fresh.turnReadService.historyGrep({ q: ['anything'] }), { message: NO_HANDOFF_MESSAGE });
      await assert.rejects(() => fresh.turnReadService.historyLocate({ q: ['anything'] }), { message: NO_HANDOFF_MESSAGE });
      const out = await fresh.turnReadService.lineageHeadlines({ k: '1' });
      assert.equal(out.error, 'no_handoff_loaded');
      assert.match(out.recovery, /history_topics/);
      assert.doesNotMatch(out.recovery, /load_handoff/);
    } finally {
      await fresh.teardown();
    }
  });

  test('a lineage lookup exception maps to the read-failure sentence of the notes, the search and the locate and the fixed availability shape of the headlines', async () => {
    const hadOwn = Object.hasOwn(ctx.store, 'findLatestDeliveryInSession');
    const original = ctx.store.findLatestDeliveryInSession;
    ctx.store.findLatestDeliveryInSession = () => { throw new Error('store unavailable'); };
    try {
      await assert.rejects(() => ctx.turnReadService.historyNotes({}), { message: HISTORY_UNREADABLE_MESSAGE });
      await assert.rejects(() => ctx.turnReadService.historyGrep({ q: ['anything'] }), { message: HISTORY_UNREADABLE_MESSAGE });
      await assert.rejects(() => ctx.turnReadService.historyLocate({ q: ['anything'] }), { message: HISTORY_UNREADABLE_MESSAGE });
      const out = await ctx.turnReadService.lineageHeadlines({ k: '1' });
      assert.equal(out.error, 'lineage_headlines_unavailable');
      assert.equal(typeof out.recovery, 'string');
    } finally {
      if (hadOwn) ctx.store.findLatestDeliveryInSession = original;
      else delete ctx.store.findLatestDeliveryInSession;
    }
  });

  // The literal that sits only in a Read's result is asked after the one in a Bash result, which is the control: a
  // transcript that was never read fails the control first, and a search that leaves out file reads fails the other.
  test('the search tool finds the result of a file read', async () => {
    const searcher = 'sid-file-read-search';
    const fresh = await bootTestServer({ sessionId: searcher });
    try {
      const transcriptPath = writeTranscript(dir, ccCallLog([
        {
          name: 'Read', input: { file_path: join(fresh.cwd, 'source.js') },
          content: ccReadResultText(['export const fileReadLiteral = 1;', 'export const sibling = 2;']),
        },
        { name: 'Bash', input: { command: 'ls' }, content: 'listing-literal\n' },
      ]).entries);
      _seedDeliveredHandoff(fresh.store, {
        sessionId: searcher, sourceSessionId: 'session-file-read-src', loadToken: 'tok-file-read', transcriptPath,
      });
      await fresh.request('/api/handoff/load?load_token=tok-file-read', {});

      for (const q of ['listing-literal', 'fileReadLiteral']) {
        const viaTool = await fresh.turnReadService.historyGrep({ q: [q] });
        assert.ok(viaTool.includes(q), `the tool finds ${q}`);
      }
    } finally {
      await fresh.teardown();
    }
  });
});
