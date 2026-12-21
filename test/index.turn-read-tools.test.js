import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { z } from 'zod';
import { registerTurnReadTools } from '../index.js';
import { HISTORY_RANGE_PATTERN, HISTORY_RANGE_WORDS } from '../lib/history-range.js';
import { HISTORY_GREP_WORDS } from '../lib/history-grep.js';
import { HISTORY_LOCATE_WORDS } from '../lib/history-locate.js';
import { HISTORY_NOTES_WORDS } from '../lib/history-notes.js';
import { HISTORY_TOPICS_WORDS } from '../lib/history-topics.js';
import { HISTORY_QUERY_MESSAGE, INVALID_RANGE_MESSAGE, TOPICS_QUERY_MESSAGE, UNUSABLE_POSITIONS_MESSAGE } from '../lib/turn-tool-recovery.js';
import { HISTORY_QUERY_LITERALS } from '../lib/turn-history-budget.js';

const decoded = (result) => JSON.parse(result.content[0].text);

describe('registerTurnReadTools', () => {
  let client;
  let calls;

  before(async () => {
    calls = [];
    const turnReadService = {
      async historyNotes(args) {
        calls.push(['notes', args]);
        if (args.range === 'S9') throw new Error('S9 is not in this lineage; its sessions are S1 to S2.');
        return 'S1  log\n\nS1:1-2\n| notes';
      },
      async historyGrep(args) {
        calls.push(['grep', args]);
        return 'no hit in S1';
      },
      async historyLocate(args) {
        calls.push(['locate', args]);
        return 'no stored note mentions these';
      },
      async historyTopics(args) {
        calls.push(['topics', args]);
        return 'No topic holds these words.';
      },
      async lineageHeadlines(args) {
        calls.push(['headlines', args]);
        return { lineage: [{ label: 'S1', headline: 'first' }] };
      },
    };
    const mcpServer = new McpServer({ name: 'turn-read-test', version: '0.0.0' });
    registerTurnReadTools({
      mcpServer, z, turnReadService,
      reply: (obj) => ({ content: [{ type: 'text', text: JSON.stringify(obj) }] }),
      replyText: (text) => ({ content: [{ type: 'text', text }] }),
    });

    client = new Client({ name: 'turn-read-test-client', version: '0.0.0' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await mcpServer.connect(serverTransport);
    await client.connect(clientTransport);
  });

  after(async () => { await client.close(); });

  test('the real MCP tool list exposes the read schemas', async () => {
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map(({ name }) => name).sort(), ['history_grep', 'history_locate', 'history_notes', 'history_topics', 'lineage_headlines']);
    const notes = tools.find(({ name }) => name === 'history_notes');
    const grepTool = tools.find(({ name }) => name === 'history_grep');
    const locate = tools.find(({ name }) => name === 'history_locate');
    const headlines = tools.find(({ name }) => name === 'lineage_headlines');
    const topics = tools.find(({ name }) => name === 'history_topics');
    assert.deepEqual(Object.keys(topics.inputSchema.properties), ['query', 'folder', 'topic']);
    assert.equal(topics.inputSchema.required, undefined, 'query, folder and topic are each optional, the combination being the service\'s to check');
    assert.equal(topics.inputSchema.properties.folder.type, 'string');
    assert.equal(topics.inputSchema.properties.topic.type, 'string');
    assert.deepEqual(topics.inputSchema.properties.query.anyOf.map(({ type }) => type), ['string', 'array']);
    assert.equal(topics.inputSchema.properties.query.anyOf[1].items.type, 'string');
    assert.deepEqual(Object.keys(notes.inputSchema.properties), ['range']);
    assert.equal(notes.inputSchema.properties.range.pattern, HISTORY_RANGE_PATTERN.source);
    assert.equal(notes.inputSchema.required, undefined, 'the range is optional');
    assert.deepEqual(Object.keys(grepTool.inputSchema.properties), ['q', 'range']);
    assert.equal(grepTool.inputSchema.properties.range.pattern, HISTORY_RANGE_PATTERN.source);
    assert.equal(grepTool.inputSchema.properties.range.description, notes.inputSchema.properties.range.description, 'the one range text');
    assert.deepEqual(grepTool.inputSchema.properties.q.anyOf.map(({ type }) => type), ['string', 'array']);
    assert.equal(grepTool.inputSchema.properties.q.anyOf[1].items.type, 'string');
    assert.deepEqual(grepTool.inputSchema.required, ['q']);
    assert.deepEqual(Object.keys(locate.inputSchema.properties), ['q', 'range']);
    assert.equal(locate.inputSchema.properties.range.pattern, HISTORY_RANGE_PATTERN.source);
    assert.equal(locate.inputSchema.properties.range.description, notes.inputSchema.properties.range.description, 'the one range text');
    assert.deepEqual(locate.inputSchema.properties.q.anyOf.map(({ type }) => type), ['string', 'array']);
    assert.equal(locate.inputSchema.properties.q.anyOf[1].items.type, 'string');
    assert.deepEqual(locate.inputSchema.required, ['q']);
    assert.deepEqual(headlines.inputSchema.required, ['k']);
    assert.deepEqual(Object.keys(headlines.inputSchema.properties), ['k']);
    // Every tool and parameter description is the sole carrier of its own contract, and each one has to
    // survive the schema conversion to reach the client at all — a `.describe()` dropped from the
    // registration leaves every other assertion here green. What a description SAYS is not asserted:
    // this repo takes prose guards out rather than adding them (`.serena/memories/conventions.md`
    // Testing), and a token check reddens when the wording improves while staying green when the
    // guidance behind it is gutted.
    const described = [
      notes.description, grepTool.description, locate.description, headlines.description,
      notes.inputSchema.properties.range.description,
      grepTool.inputSchema.properties.q.description,
      grepTool.inputSchema.properties.range.description,
      topics.description, topics.inputSchema.properties.query.description, topics.inputSchema.properties.folder.description, topics.inputSchema.properties.topic.description,
      locate.inputSchema.properties.q.description,
      locate.inputSchema.properties.range.description,
      headlines.inputSchema.properties.k.description,
    ];
    for (const [i, description] of described.entries()) {
      assert.equal(typeof description, 'string', `described[${i}] never reached the client`);
      assert.ok(description.length > 0, `described[${i}] arrived empty`);
    }
    // The words the client receives are the shared constants' values, which both hosts register from.
    assert.equal(notes.description, HISTORY_NOTES_WORDS.tool);
    assert.equal(notes.inputSchema.properties.range.description, HISTORY_RANGE_WORDS);
    assert.equal(grepTool.description, HISTORY_GREP_WORDS.tool);
    assert.equal(grepTool.inputSchema.properties.q.description, HISTORY_GREP_WORDS.q);
    assert.equal(locate.description, HISTORY_LOCATE_WORDS.tool);
    assert.equal(locate.inputSchema.properties.q.description, HISTORY_LOCATE_WORDS.q);
    assert.equal(topics.description, HISTORY_TOPICS_WORDS.tool);
    assert.equal(topics.inputSchema.properties.query.description, HISTORY_TOPICS_WORDS.query);
    assert.equal(topics.inputSchema.properties.folder.description, HISTORY_TOPICS_WORDS.folder);
    assert.equal(topics.inputSchema.properties.topic.description, HISTORY_TOPICS_WORDS.topic);
    assert.equal(HISTORY_TOPICS_WORDS.tool, 'Find what earlier sessions of this project settled, by topic: list the titles a query matches or a folder holds, or read the rows a topic was settled in.');
    assert.equal(HISTORY_GREP_WORDS.tool, 'Find rows of the log and the notes behind the loaded handoff by literal text, as grep -F -i -n would.');
    assert.equal(HISTORY_TOPICS_WORDS.topic, 'A title as the load page or history_topics prints it; returns the rows it was settled in, newest first.');
    assert.equal(HISTORY_GREP_WORDS.q, 'Literals to find; a row holding any of them is a hit. Give several short fragments you are sure the log holds word for word rather than one long phrase.');
    assert.equal(HISTORY_TOPICS_WORDS.folder, 'A line ending in / as the load page or history_topics prints it.');
    assert.equal(HISTORY_TOPICS_WORDS.query, 'Words of the matter you look for; topics whose title or literals hold them come back, best match first.');
    for (const tool of tools) {
      assert.equal(tool.inputSchema.properties.lineage_head, undefined, tool.name);
      assert.equal(tool.annotations.readOnlyHint, true, tool.name);
    }
  });

  test('successful calls dispatch through the registered handlers without changing arguments', async () => {
    const notes = await client.callTool({ name: 'history_notes', arguments: { range: 'S1:2-S2' } });
    assert.equal(notes.content[0].text, 'S1  log\n\nS1:1-2\n| notes', 'the notes come back as the text they are, not as JSON of it');
    assert.equal(notes.isError, undefined);
    assert.equal((await client.callTool({ name: 'history_grep', arguments: { q: ['literal', 'other'], range: 'S1:2-S2' } })).content[0].text, 'no hit in S1');
    assert.equal((await client.callTool({ name: 'history_locate', arguments: { q: ['term', 'other'], range: 'S1:2-S2' } })).content[0].text, 'no stored note mentions these');
    assert.deepEqual(decoded(await client.callTool({
      name: 'lineage_headlines', arguments: { k: '1,4-6' },
    })), { lineage: [{ label: 'S1', headline: 'first' }] });
    assert.deepEqual(calls, [
      ['notes', { range: 'S1:2-S2' }],
      ['grep', { q: ['literal', 'other'], range: 'S1:2-S2' }],
      ['locate', { q: ['term', 'other'], range: 'S1:2-S2' }],
      ['headlines', { k: '1,4-6' }],
    ]);
  });

  // The whole lineage is asked for with an empty object rather than by omitting `arguments` — the schema
  // has no required field, so `{}` is the entire call, and the handler receiving `{}` is pinned here rather than assumed.
  test('an empty argument object reaches the notes handler as an empty object', async () => {
    const empty = await client.callTool({ name: 'history_notes', arguments: {} });
    assert.equal(empty.content[0].text, 'S1  log\n\nS1:1-2\n| notes');
    assert.deepEqual(calls.at(-1), ['notes', {}]);
  });

  test('every form of range passes the schema, and one that is none is refused with the sentence for it before the service runs', async () => {
    for (const range of ['S2', 'S2:880', 'S2:880-S6:4063', 'S2-S6', 'S2:880-S6', 'S2:880-900']) {
      const count = calls.length;
      assert.equal((await client.callTool({ name: 'history_notes', arguments: { range } })).isError, undefined, range);
      assert.deepEqual(calls.at(-1), ['notes', { range }]);
      assert.equal(calls.length, count + 1);
    }
    const count = calls.length;
    for (const range of ['', 's2', 'S', 'S2:', 'S2-', '-S2', 'S2:1-', 'S2 - S6', ' S2', 'S2:1-2-3', 'S2:-3', 'before', 3]) {
      const result = await client.callTool({ name: 'history_notes', arguments: { range } });
      assert.equal(result.isError, true, JSON.stringify(range));
      assert.ok(result.content[0].text.includes(INVALID_RANGE_MESSAGE) || typeof range !== 'string', JSON.stringify(range));
    }
    assert.equal(calls.length, count);
  });

  test('a q that is no query is refused by the schema of the search and of the locate with the sentence for it, before a service method runs', async () => {
    const count = calls.length;
    const crowd = Array.from({ length: HISTORY_QUERY_LITERALS + 1 }, (_, i) => `lit${i}`);
    for (const name of ['history_grep', 'history_locate']) {
      for (const q of [[], [''], ['   '], ['a', '\n'], crowd, ['x'.repeat(5000)], '   ', [1]]) {
        const result = await client.callTool({ name, arguments: { q } });
        assert.equal(result.isError, true, `${name} ${JSON.stringify(q)?.slice(0, 40)}`);
        assert.ok(result.content[0].text.includes(HISTORY_QUERY_MESSAGE) || !(Array.isArray(q) && q.every(item => typeof item === 'string')), `${name} ${JSON.stringify(q)?.slice(0, 40)}`);
      }
    }
    assert.equal(calls.length, count);
  });

  test('a call without q, a topic alone included, is refused by the schema as a missing argument, not with the sentence of a q that is no query, and no service method runs', async () => {
    const count = calls.length;
    for (const name of ['history_grep', 'history_locate']) {
      for (const args of [{}, { topic: 'a topic' }]) {
        const result = await client.callTool({ name, arguments: args });
        assert.equal(result.isError, true, `${name} ${JSON.stringify(args)}`);
        const [text] = result.content.map(({ text: each }) => each);
        const prefix = `MCP error -32602: Input validation error: Invalid arguments for tool ${name}: `;
        assert.ok(text.startsWith(prefix), text);
        const [issue, ...more] = JSON.parse(text.slice(prefix.length));
        assert.equal(more.length, 0);
        assert.deepEqual(issue.path, ['q']);
        assert.ok(issue.unionErrors.every(({ issues }) => issues.every(({ received, message }) => received === 'undefined' && message === 'Required')), text);
        assert.ok(!text.includes(HISTORY_QUERY_MESSAGE), text);
      }
    }
    assert.equal(calls.length, count);
  });

  test('a topic reaches history_topics as it was written; the exactly-one rule is the service\'s, so a topic with a query reaches it too, and a topic that is no string is refused by the schema before a service method runs', async () => {
    assert.equal((await client.callTool({ name: 'history_topics', arguments: { topic: 'a topic' } })).isError, undefined);
    assert.deepEqual(calls.at(-1), ['topics', { topic: 'a topic' }]);
    assert.equal((await client.callTool({ name: 'history_topics', arguments: { topic: 'a topic', query: ['x'] } })).isError, undefined);
    assert.deepEqual(calls.at(-1), ['topics', { topic: 'a topic', query: ['x'] }]);
    const count = calls.length;
    for (const topic of [1, ['a topic']]) {
      assert.equal((await client.callTool({ name: 'history_topics', arguments: { topic } })).isError, true, JSON.stringify(topic));
    }
    assert.equal(calls.length, count);
  });

  test('a folder, a query or the two together reach history_topics as they were written, and which of the three go together is the service\'s rule; a query that is no query is refused by the schema with its sentence before a service method runs', async () => {
    assert.equal((await client.callTool({ name: 'history_topics', arguments: { folder: 'a folder/' } })).isError, undefined);
    assert.deepEqual(calls.at(-1), ['topics', { folder: 'a folder/' }]);
    assert.equal((await client.callTool({ name: 'history_topics', arguments: { query: ['one', 'two'] } })).isError, undefined);
    assert.deepEqual(calls.at(-1), ['topics', { query: ['one', 'two'] }]);
    assert.equal((await client.callTool({ name: 'history_topics', arguments: { query: 'one string' } })).isError, undefined);
    assert.deepEqual(calls.at(-1), ['topics', { query: 'one string' }]);
    assert.equal((await client.callTool({ name: 'history_topics', arguments: { folder: 'a/', query: ['x'] } })).isError, undefined);
    assert.deepEqual(calls.at(-1), ['topics', { folder: 'a/', query: ['x'] }]);
    assert.equal((await client.callTool({ name: 'history_topics', arguments: {} })).isError, undefined);
    assert.deepEqual(calls.at(-1), ['topics', {}]);
    const count = calls.length;
    const crowd = Array.from({ length: HISTORY_QUERY_LITERALS + 1 }, (_, i) => `word${i}`);
    for (const query of [[], [''], ['   '], ['a', '\n'], crowd, ['x'.repeat(5000)], '   ', [1]]) {
      const result = await client.callTool({ name: 'history_topics', arguments: { query } });
      assert.equal(result.isError, true, JSON.stringify(query)?.slice(0, 40));
      assert.ok(result.content[0].text.includes(TOPICS_QUERY_MESSAGE) || !(Array.isArray(query) && query.every(item => typeof item === 'string')), JSON.stringify(query)?.slice(0, 40));
    }
    assert.equal((await client.callTool({ name: 'history_topics', arguments: { folder: 1 } })).isError, true);
    assert.equal(calls.length, count);
  });

  test('a q given as one string reaches the search and the locate as that string', async () => {
    for (const [name, kind] of [['history_grep', 'grep'], ['history_locate', 'locate']]) {
      assert.equal((await client.callTool({ name, arguments: { q: 'one literal' } })).isError, undefined, name);
      assert.deepEqual(calls.at(-1), [kind, { q: 'one literal' }]);
    }
  });

  test('a range of the grep and of the locate schema is the one grammar of the notes schema', async () => {
    for (const [name, kind] of [['history_grep', 'grep'], ['history_locate', 'locate']]) {
      for (const range of ['S2', 'S2:880-S6:4063', 'S2-S6']) {
        assert.equal((await client.callTool({ name, arguments: { q: ['x'], range } })).isError, undefined, `${name} ${range}`);
        assert.deepEqual(calls.at(-1), [kind, { q: ['x'], range }]);
      }
      const count = calls.length;
      for (const range of ['', 's2', 'S2:', 'S2:1-', 'before']) {
        const result = await client.callTool({ name, arguments: { q: ['x'], range } });
        assert.equal(result.isError, true, `${name} ${JSON.stringify(range)}`);
        assert.ok(result.content[0].text.includes(INVALID_RANGE_MESSAGE), `${name} ${JSON.stringify(range)}`);
      }
      assert.equal(calls.length, count);
    }
  });

  test('a k that breaks the position grammar is refused by the schema with a readable message, and no service method runs', async () => {
    const count = calls.length;
    for (const k of ['', 'S3', '0', '03', '3-2', '1,,2', '1-', '-3', '3,', '1 - 2', ' 3', 'a']) {
      const result = await client.callTool({ name: 'lineage_headlines', arguments: { k } });
      assert.equal(result.isError, true, JSON.stringify(k));
      assert.ok(result.content[0].text.includes(UNUSABLE_POSITIONS_MESSAGE), JSON.stringify(k));
    }
    const missing = await client.callTool({ name: 'lineage_headlines', arguments: {} });
    assert.equal(missing.isError, true);
    assert.equal(calls.length, count);
  });

  test('a thrown sentence reaches the caller as the SDK isError envelope', async () => {
    const result = await client.callTool({ name: 'history_notes', arguments: { range: 'S9' } });
    assert.equal(result.isError, true);
    assert.equal(result.content[0].text, 'S9 is not in this lineage; its sessions are S1 to S2.');
  });
});
