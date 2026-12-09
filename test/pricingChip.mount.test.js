// The pricing chip as mounted, over the host's `pricing` payloads: what its label says once the payload has landed.
// A stand-in DOM holds the elements the chip creates; the payloads are `pricingResponse`'s own, over `modelPolicyFor`.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mount } from '../public/elements/pricingChip.js';
import { pricingResponse } from '../lib/wire.js';
import { modelPolicyFor } from '../lib/model-policy.js';
import { DEFAULT_CACHE_TTL } from '../lib/constants.js';

const LISTED_MODEL = 'claude-opus-5-5';
const UNLISTED_MODEL = 'a-model-nobody-has-heard-of';

/** The element surface the chip touches: `querySelector` answers one stable element per selector, since the chip's popover markup is never parsed here. */
class FakeElement {
  constructor() {
    this.children = [];
    this.style = {};
    this.innerHTML = '';
    this.textContent = '';
    this.queried = new Map();
  }
  setAttribute() {}
  appendChild(child) { this.children.push(child); return child; }
  addEventListener() {}
  remove() {}
  querySelector(selector) {
    if (!this.queried.has(selector)) this.queried.set(selector, new FakeElement());
    return this.queried.get(selector);
  }
}

/** The element of `root`'s subtree that carries `className`: only what the chip attached under the root is found. */
function attached(root, className) {
  if (root.className === className) return root;
  for (const child of root.children) {
    const found = attached(child, className);
    if (found) return found;
  }
  return null;
}

function stubDocument(t) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'document');
  globalThis.document = {
    createElement: () => new FakeElement(),
    addEventListener() {},
    removeEventListener() {},
  };
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'document', previous);
    else delete globalThis.document;
  });
}

const payloadOf = model => pricingResponse({ model, saved: null, policy: modelPolicyFor(model, DEFAULT_CACHE_TTL), cacheTtl: DEFAULT_CACHE_TTL });

/** The chip's label, found under a fresh mount root, once the chip has read `payload` (or never, for `null`) from `/api/pricing`. */
async function mountedLabel(payload) {
  const root = new FakeElement();
  const request = payload ? async () => ({ ok: true, json: async () => payload }) : () => new Promise(() => {});
  const instance = mount(root, { transport: {}, request });
  await new Promise(resolve => setImmediate(resolve));
  const label = attached(root, 'sw-pricing-chip-label');
  instance.destroy();
  assert.ok(label, 'the label is attached under the mount root');
  return label;
}

test('the chip names the model a table row prices and labels a model the table does not list as estimated', async (t) => {
  stubDocument(t);
  const listed = payloadOf(LISTED_MODEL);
  assert.equal(listed.effective.source, 'table', 'the fixture model is a table row');
  assert.ok((await mountedLabel(listed)).innerHTML.endsWith(` write · ${LISTED_MODEL}`));
  const unlisted = payloadOf(UNLISTED_MODEL);
  assert.equal(unlisted.effective.source, 'default', 'the fixture model has no table row');
  assert.ok((await mountedLabel(unlisted)).innerHTML.endsWith(' write · estimated'));
});

test('the chip keeps its placeholder until a payload lands', async (t) => {
  stubDocument(t);
  assert.equal((await mountedLabel(null)).textContent, '…');
});
