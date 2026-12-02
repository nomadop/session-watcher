// The provider wrapper of the carrier cache (`dsh/src/carrier-cache.js`), the pi-ai injection of the carrier point writer (`lib/llm-adapter/carrier-point.js`), driven through its public method, `decorateProfiles`, over a pi-ai provider double that records what `streamSimple` is called with: how a provider is wrapped, the order of the caller's `onPayload` hook, the writer and `observe`, what the hook answers and what `observe` is told. The payload shapes the writers read are `llm-adapter.carrier-point.test.js`'s, and the same writers over the real pi-ai serializers are exercised in `dsh.pi-ai-carrier-cache.test.js`.
import test from 'node:test';
import assert from 'node:assert/strict';

import { createCarrierCache } from '../dsh/src/carrier-cache.js';
import { isCarrierResult } from '../lib/llm-adapter/carrier-results.js';
import { CARRIER_WORDING, assembleCarrierSource, carrierPrefixOf, renderCarrier } from '../lib/inner-seal/carrier.js';
import { CARRIER_TABLE } from '../lib/harness/dsh/carrier-table.js';

const PREFIX = 'These summaries stand in for the earlier turns.';

// A route's pi-ai provider: the members the wrapper must leave alone, and a `streamSimple` that answers its receiver and what it was handed.
function providerDouble() {
  const provider = {
    id: 'openai', name: 'OpenAI', auth: { apiKey: { name: 'fixture' } }, getModels() { return ['gpt-fixture']; },
    streamSimple(...args) { return { receiver: this, args }; },
  };
  return provider;
}

// `carrierPrefix` is what the host answers at each call of the hook, the prefix of `PREFIX` unless a test says otherwise; `responsesBreakpoint` is the owner's switch the wrapper hands the writer, on unless a test says otherwise; `observe` is told each result.
const decorated = (provider, { report = () => {}, observe = () => {}, responsesBreakpoint = () => true, carrierPrefix = () => PREFIX } = {}) => {
  const { decorateProfiles } = createCarrierCache({ carrierPrefix, report, observe, responsesBreakpoint });
  return decorateProfiles(new Map([['openai', { displayName: 'OpenAI', piProvider: provider }], ['bare', { displayName: 'Bare' }]]));
};

const responsesPayload = () => ({
  model: 'gpt-fixture',
  input: [
    { role: 'user', content: [{ type: 'input_text', text: `${PREFIX}\nseq 1: a summary` }] },
    { role: 'assistant', content: [{ type: 'output_text', text: 'a step' }] },
    { role: 'user', content: [{ type: 'input_text', text: 'a follow-up' }] },
  ],
});
const EXPLICIT_MODEL = { api: 'openai-responses', provider: 'openai', id: 'gpt-fixture', baseUrl: 'https://api.openai.com/v1', compat: { supportsExplicitPromptCacheMode: true } };
const KEYED = { apiKey: 'sk-fixture' };

// The request `responsesPayload()` is once its first input item, the carrier, ends in the breakpoint the writer gives it.
const pointed = (extra = {}) => {
  const body = { ...responsesPayload(), ...extra };
  body.input[0].content[0].prompt_cache_breakpoint = { mode: 'explicit' };
  return body;
};

// A Responses request every level of which refuses a write, as a frozen outer body and an input of frozen items may.
const deepFrozen = (value) => {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    Object.values(value).forEach(deepFrozen);
  }
  return value;
};

// A request on which only the carrier cache's own read fails: the serializer's `prompt_cache_retention` is an accessor that throws and is not enumerable, so the wire body written from it is the one without the member, and nothing but the writer asks for it by name.
const unreadableRetention = () => {
  const body = responsesPayload();
  Object.defineProperty(body, 'prompt_cache_retention', { get() { throw new TypeError('the retention is unreadable: sk-leaked-secret'); }, enumerable: false, configurable: true });
  return body;
};

// The hook the wrapped provider hands pi-ai for one request with `options`.
function hookFor(wrapped, options) {
  const { args } = wrapped.streamSimple(EXPLICIT_MODEL, { messages: [] }, options);
  return args[2].onPayload;
}

test('a route that resolved no pi-ai provider keeps its profile, and every other member of a wrapped provider is the original\'s', () => {
  const provider = providerDouble();
  const profiles = decorated(provider);
  assert.deepEqual(profiles.get('bare'), { displayName: 'Bare' });
  const wrapped = profiles.get('openai').piProvider;
  assert.equal(profiles.get('openai').displayName, 'OpenAI');
  assert.equal(wrapped.id, 'openai');
  assert.equal(wrapped.auth, provider.auth);
  assert.deepEqual(wrapped.getModels(), ['gpt-fixture']);
});

test('the original provider runs the call as its own receiver, handed the model, the context and the options it was given besides the hook', () => {
  const provider = providerDouble();
  const wrapped = decorated(provider).get('openai').piProvider;
  const context = { messages: [] };
  const options = { apiKey: 'sk-fixture', cacheRetention: 'short' };
  const { receiver, args } = wrapped.streamSimple(EXPLICIT_MODEL, context, options);
  assert.equal(receiver, provider);
  assert.equal(args[0], EXPLICIT_MODEL);
  assert.equal(args[1], context);
  const { onPayload, ...rest } = args[2];
  assert.equal(typeof onPayload, 'function');
  assert.deepEqual(rest, options);
});

test('a hook the caller set runs first and a replacement it returns is the caller\'s: the hook answers that very value, whatever it holds, with the result `unsupported`, and the writer, the prefix and the Responses switch are not asked', async () => {
  const results = [];
  const reports = [];
  const asked = [];
  const wrapped = decorated(providerDouble(), {
    observe: result => results.push(result), report: message => reports.push(message),
    carrierPrefix: () => { asked.push('prefix'); return PREFIX; }, responsesBreakpoint: () => { asked.push('switch'); return true; },
  }).get('openai').piProvider;
  const seen = [];
  const original = responsesPayload();
  const replacement = responsesPayload();
  const answered = await hookFor(wrapped, { ...KEYED, onPayload: (payload, model) => { seen.push([payload, model]); return replacement; } })(original, EXPLICIT_MODEL);
  assert.equal(answered, replacement);
  assert.deepEqual(seen, [[original, EXPLICIT_MODEL]]);
  assert.deepEqual(replacement, responsesPayload(), 'the replacement holds no point of ours');
  assert.deepEqual(original, responsesPayload());
  // Whatever the caller hands back is handed back untouched, a frozen body and a value that is no payload at all included.
  const frozen = deepFrozen(responsesPayload());
  assert.equal(await hookFor(wrapped, { ...KEYED, onPayload: () => frozen })(original, EXPLICIT_MODEL), frozen);
  for (const value of [null, 0, '', 'a body', false, [], () => {}]) {
    assert.equal(await hookFor(wrapped, { ...KEYED, onPayload: async () => value })(original, EXPLICIT_MODEL), value);
  }
  assert.deepEqual(asked, [], 'no part of the cache point was evaluated');
  assert.deepEqual(reports, [], 'a caller\'s replacement is no failure');
  assert.equal(results.length, 2 + 7);
  assert.ok(results.every(result => isCarrierResult(result) && result.result === 'skipped' && result.reason === 'unsupported'));
});

test('a caller\'s hook that answers nothing leaves the serializer\'s payload to the cache point as it stands then, a change it made in place included, and a request given no hook is the same', async () => {
  const wrapped = decorated(providerDouble()).get('openai').piProvider;
  const original = responsesPayload();
  const answered = await hookFor(wrapped, { ...KEYED, onPayload: async () => undefined })(original, EXPLICIT_MODEL);
  assert.deepEqual(answered, pointed());
  assert.deepEqual(original, responsesPayload(), 'the serializer\'s payload is as it was');
  const edited = responsesPayload();
  const inPlace = await hookFor(wrapped, { ...KEYED, onPayload: (payload) => { payload.input[2].content[0].text = 'edited'; } })(edited, EXPLICIT_MODEL);
  assert.equal(inPlace.input[2].content[0].text, 'edited');
  assert.deepEqual(inPlace.input[0].content[0].prompt_cache_breakpoint, { mode: 'explicit' });
  const none = () => ({ input: [{ role: 'user', content: [{ type: 'input_text', text: 'no carrier here' }] }, { role: 'assistant', content: [] }] });
  assert.equal(await hookFor(wrapped, { ...KEYED, onPayload: () => undefined })(none(), EXPLICIT_MODEL), undefined);
  assert.equal(await hookFor(wrapped, KEYED)(none(), EXPLICIT_MODEL), undefined);
  assert.deepEqual(await hookFor(wrapped, KEYED)(responsesPayload(), EXPLICIT_MODEL), pointed());
});

test('a throw or a rejection of the caller\'s hook reaches pi-ai as the very value it threw, with no report and no result', async () => {
  const results = [];
  const reports = [];
  const wrapped = decorated(providerDouble(), { observe: result => results.push(result), report: message => reports.push(message) }).get('openai').piProvider;
  const sentinels = [new Error('the caller\'s hook failed'), { notAnError: true }, null, 'a string'];
  for (const sentinel of sentinels) {
    for (const onPayload of [() => { throw sentinel; }, async () => { throw sentinel; }, () => Promise.reject(sentinel)]) {
      const hook = hookFor(wrapped, { ...KEYED, onPayload });
      let caught;
      let threw = false;
      try { await hook(responsesPayload(), EXPLICIT_MODEL); } catch (error) { caught = error; threw = true; }
      assert.equal(threw, true);
      assert.equal(caught, sentinel);
    }
  }
  assert.deepEqual(results, []);
  assert.deepEqual(reports, []);
});

test('without a caller replacement, `observe` receives the writer\'s closed result and only `added` returns a new payload', async () => {
  const log = [];
  const wrapped = decorated(providerDouble(), { observe: result => log.push(result) }).get('openai').piProvider;
  const earlier = () => { log.push('earlier'); };
  const onlyCarrier = { ...responsesPayload(), input: responsesPayload().input.slice(0, 1) };
  const noCarrier = { ...responsesPayload(), input: responsesPayload().input.slice(1) };
  const added = responsesPayload();
  assert.deepEqual(await hookFor(wrapped, { ...KEYED, onPayload: earlier })(added, EXPLICIT_MODEL), pointed());
  assert.deepEqual(added, responsesPayload());
  assert.equal(await hookFor(wrapped, KEYED)(onlyCarrier, EXPLICIT_MODEL), undefined);
  assert.equal(await hookFor(wrapped, KEYED)(noCarrier, EXPLICIT_MODEL), undefined);
  assert.equal(await hookFor(wrapped, KEYED)(responsesPayload(), { ...EXPLICIT_MODEL, api: 'google-generative-ai' }), undefined);
  assert.deepEqual(log, [
    'earlier', { result: 'added' },
    { result: 'native' },
    { result: 'skipped', reason: 'no-carrier' },
    { result: 'skipped', reason: 'unsupported' },
  ]);
  assert.ok(log.filter(entry => typeof entry === 'object').every(isCarrierResult));
});

test('an `observe` that throws is one report and leaves the request as the writer made it', async () => {
  const reports = [];
  const wrapped = decorated(providerDouble(), { report: message => reports.push(message), observe: () => { throw new Error('the evidence store is gone'); } }).get('openai').piProvider;
  const added = responsesPayload();
  assert.deepEqual(await hookFor(wrapped, KEYED)(added, EXPLICIT_MODEL), pointed());
  assert.equal(reports.length, 1);
  assert.match(reports[0], /cache evidence of a request could not be recorded/);
  const unchanged = responsesPayload();
  assert.equal(await hookFor(wrapped, { ...KEYED, cacheRetention: 'none' })(unchanged, EXPLICIT_MODEL), undefined);
  assert.deepEqual(unchanged, responsesPayload());
  assert.equal(reports.length, 2);
});

test('the owner\'s switch and the diagnostic sink are the writer\'s: an off switch is `responses-off` and an unreadable one is off with one report', async () => {
  const results = [];
  const reports = [];
  const observe = result => results.push(result);
  const report = message => reports.push(message);
  const off = decorated(providerDouble(), { observe, report, responsesBreakpoint: () => false }).get('openai').piProvider;
  const payload = responsesPayload();
  assert.equal(await hookFor(off, KEYED)(payload, EXPLICIT_MODEL), undefined);
  assert.deepEqual(payload, responsesPayload());
  const unreadable = decorated(providerDouble(), { observe, report, responsesBreakpoint: () => { throw new Error('the settings are gone'); } }).get('openai').piProvider;
  assert.equal(await hookFor(unreadable, KEYED)(responsesPayload(), EXPLICIT_MODEL), undefined);
  assert.deepEqual(results, [{ result: 'skipped', reason: 'responses-off' }, { result: 'skipped', reason: 'responses-off' }]);
  assert.equal(reports.length, 1);
  assert.match(reports[0], /Responses breakpoint setting could not be read/);
});

test('the prefix is asked of the host at each call of the hook, so a carrier is told by what the host answers then', async () => {
  let prefix = PREFIX;
  const asked = [];
  const wrapped = decorated(providerDouble(), { carrierPrefix: () => { asked.push(prefix); return prefix; } }).get('openai').piProvider;
  const first = responsesPayload();
  assert.deepEqual(await hookFor(wrapped, KEYED)(first, EXPLICIT_MODEL), pointed());
  prefix = 'A reworded opening.';
  const second = responsesPayload();
  assert.equal(await hookFor(wrapped, KEYED)(second, EXPLICIT_MODEL), undefined, 'a carrier the host no longer opens with is none');
  assert.deepEqual(second, responsesPayload());
  const reworded = responsesPayload();
  reworded.input[0].content[0].text = `${prefix}\nseq 1: a summary`;
  const [carrier] = (await hookFor(wrapped, KEYED)(reworded, EXPLICIT_MODEL)).input;
  assert.deepEqual(carrier.content[0].prompt_cache_breakpoint, { mode: 'explicit' });
  assert.deepEqual(asked, [PREFIX, 'A reworded opening.', 'A reworded opening.']);
});

test('a carrier whose user\'s own text follows its reminder is told by its first block and given the point at the end of its message, after that text', async () => {
  const source = assembleCarrierSource({
    slots: [{ seqs: [4], labels: [CARRIER_WORDING.labels.user] }, { seqs: [5], labels: [CARRIER_WORDING.labels.assistant], step: { turn: 1, step: 1 } }], summaries: ['Stop and wait.', 'A note.'], questions: [[], []], attachments: [[], []],
    verbatimSeqs: [4], changes: { paths: [] }, state: null,
  });
  const blocks = renderCarrier(source, CARRIER_TABLE);
  assert.ok(blocks.length > 1, 'the user\'s text is a block of its own');
  const payload = {
    model: 'gpt-fixture',
    input: [
      { role: 'user', content: blocks.map(({ text }) => ({ type: 'input_text', text })) },
      { role: 'assistant', content: [{ type: 'output_text', text: 'a step' }] },
      { role: 'user', content: [{ type: 'input_text', text: 'a follow-up' }] },
    ],
  };
  const results = [];
  const wrapped = decorated(providerDouble(), { carrierPrefix: () => carrierPrefixOf(CARRIER_TABLE), observe: result => results.push(result) }).get('openai').piProvider;
  const answered = await hookFor(wrapped, KEYED)(payload, EXPLICIT_MODEL);
  assert.deepEqual(results, [{ result: 'added' }]);
  assert.deepEqual(answered.input[0].content.map(part => part.prompt_cache_breakpoint !== undefined), blocks.map((_, at) => at === blocks.length - 1), 'the point is on the last block alone');
  assert.equal(payload.input[0].content.some(part => part.prompt_cache_breakpoint !== undefined), false, 'the request the serializer wrote is as it was');
});

// Each result and report of two requests sent through a wrapper whose host answers `carrierPrefix`; the payload of each is the serializer's.
async function twoRequestsOver(carrierPrefix) {
  const results = [];
  const reports = [];
  const wrapped = decorated(providerDouble(), { carrierPrefix, observe: result => results.push(result), report: message => reports.push(message) }).get('openai').piProvider;
  for (let at = 0; at < 2; at += 1) {
    const payload = responsesPayload();
    assert.equal(await hookFor(wrapped, KEYED)(payload, EXPLICIT_MODEL), undefined);
    assert.deepEqual(payload, responsesPayload(), 'the payload is the serializer\'s');
  }
  return { results, reports };
}

test('a host that answers no prefix leaves the request as the serializer wrote it with the result `unsupported` and no report: a service the host does not provide is not a failure', async () => {
  const { results, reports } = await twoRequestsOver(() => undefined);
  assert.deepEqual(results, [{ result: 'skipped', reason: 'unsupported' }, { result: 'skipped', reason: 'unsupported' }]);
  assert.deepEqual(reports, []);
});

test('a host that answers a prefix that is no text, or that throws, leaves the request as the serializer wrote it with the result `unsupported` and one report for each request', async () => {
  const answers = { 'an answer that is no text': () => 42, 'an empty text': () => '', 'a throw': () => { throw new Error('the host is gone'); } };
  for (const [why, carrierPrefix] of Object.entries(answers)) {
    const { results, reports } = await twoRequestsOver(carrierPrefix);
    assert.deepEqual(results, [{ result: 'skipped', reason: 'unsupported' }, { result: 'skipped', reason: 'unsupported' }], why);
    assert.equal(reports.length, 2, `${why}: one report for each request`);
  }
});

test('a request the writer can prepare is answered as a copy, whatever the body refuses: a frozen outer body holding a long retention is left as it was and the answer holds the breakpoint and the lifetime option in the one step', async () => {
  const results = [];
  const wrapped = decorated(providerDouble(), { observe: result => results.push(result) }).get('openai').piProvider;
  const frozen = Object.freeze({ ...responsesPayload(), prompt_cache_retention: '24h' });
  const answered = await hookFor(wrapped, KEYED)(frozen, EXPLICIT_MODEL);
  const { prompt_cache_retention: retention, ...rest } = answered;
  assert.equal(retention, undefined);
  assert.deepEqual(rest, pointed({ prompt_cache_options: { ttl: '30m' } }));
  assert.deepEqual(frozen, { ...responsesPayload(), prompt_cache_retention: '24h' }, 'the request the serializer wrote keeps its retention and its carrier');
  assert.equal(answered.input[1], frozen.input[1], 'what the point does not touch is the serializer\'s own object');
  assert.deepEqual(results, [{ result: 'added' }]);
  // Nothing of the request is writable: the point is still prepared.
  const all = deepFrozen({ ...responsesPayload(), prompt_cache_retention: '24h' });
  assert.deepEqual((await hookFor(wrapped, KEYED)(all, EXPLICIT_MODEL)).input[0].content[0].prompt_cache_breakpoint, { mode: 'explicit' });
});

// What the carrier cache reports when its own preparation of a request fails: a fixed line, whatever was thrown.
const PREPARE_FAILED = 'carrier cache: the cache point of a request could not be prepared, so the request is sent without it';

test('a failure of the writer alone sends the serializer\'s body as it is: it is not rejected, nothing is written, the result is `unsupported` and the one report is a fixed line, whatever was thrown', async () => {
  const results = [];
  const reports = [];
  const wrapped = decorated(providerDouble(), { observe: result => results.push(result), report: message => reports.push(message) }).get('openai').piProvider;
  const serializer = unreadableRetention();
  assert.equal(await hookFor(wrapped, KEYED)(serializer, EXPLICIT_MODEL), undefined, 'the serializer\'s body is the one sent');
  assert.equal(serializer.input[0].content[0].prompt_cache_breakpoint, undefined, 'no point is left behind in it');
  // The caller's hook answered nothing, and the writer fails on what it left.
  const edited = unreadableRetention();
  assert.equal(await hookFor(wrapped, { ...KEYED, onPayload: async () => undefined })(edited, EXPLICIT_MODEL), undefined);
  assert.equal(edited.input[0].content[0].prompt_cache_breakpoint, undefined);
  // A thrown value that cannot be inspected without a second throw, and one that holds a credential in each member.
  const hostile = new Error('sk-leaked-secret');
  Object.defineProperty(hostile, 'name', { get() { throw new Error('the name was read: sk-leaked-secret'); } });
  Object.defineProperty(hostile, 'constructor', { get() { throw new Error('the constructor was read'); } });
  const odd = { get name() { throw new Error('sk-leaked-secret'); }, get message() { throw new Error('sk-leaked-secret'); } };
  for (const thrown of [hostile, odd, 'sk-leaked-secret', null]) {
    const body = responsesPayload();
    Object.defineProperty(body, 'prompt_cache_retention', { get() { throw thrown; }, enumerable: false, configurable: true });
    assert.equal(await hookFor(wrapped, KEYED)(body, EXPLICIT_MODEL), undefined);
    assert.equal(body.input[0].content[0].prompt_cache_breakpoint, undefined);
  }
  assert.deepEqual(results, Array(6).fill({ result: 'skipped', reason: 'unsupported' }));
  assert.deepEqual(reports, Array(6).fill(PREPARE_FAILED));
});

test('the diagnostic sink is telemetry: one that throws changes neither the point written nor the fallback of a request', async () => {
  const wrapped = decorated(providerDouble(), { report: () => { throw new Error('the logger is gone'); }, observe: () => { throw new Error('the evidence store is gone'); } }).get('openai').piProvider;
  assert.deepEqual(await hookFor(wrapped, KEYED)(responsesPayload(), EXPLICIT_MODEL), pointed());
  assert.equal(await hookFor(wrapped, KEYED)(unreadableRetention(), EXPLICIT_MODEL), undefined);
  assert.equal(await hookFor(decorated(providerDouble(), { report: () => { throw new Error('the logger is gone'); }, carrierPrefix: () => 42 }).get('openai').piProvider, KEYED)(responsesPayload(), EXPLICIT_MODEL), undefined);
});
