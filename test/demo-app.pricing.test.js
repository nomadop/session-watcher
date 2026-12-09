// The static demo's `/api/pricing`: `public/demo-app.js` replaces the page's fetch at import, and the demo has no Store to keep a price in.
// The entry is imported as the page loads it, over a page whose own fetch answers nothing the demo asks of it.
import test from 'node:test';
import assert from 'node:assert/strict';

const POST_BODY = JSON.stringify({ readPrice: 0.3, writePrice: 3.75, presetId: null });

/** The page the entry loads into: `window` is the global scope, its fetch is the one the entry wraps, and `snapshots.json` is absent so the entry stops after its fetch is in place. */
async function demoFetch(t) {
  const saved = ['window', 'document', 'fetch', 'location'].map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)]);
  t.after(() => {
    for (const [name, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    }
  });
  globalThis.window = globalThis;
  globalThis.document = { body: {} };
  globalThis.location = { search: '' };
  globalThis.fetch = async () => ({ ok: false });
  await import('../public/demo-app.js');
  await new Promise(resolve => setImmediate(resolve));
  return globalThis.fetch;
}

test('the demo refuses a price write and a reset with demo_readonly and its pricing read is unchanged', async (t) => {
  const demoApi = await demoFetch(t);
  const before = await (await demoApi('/api/pricing')).json();
  assert.equal(before.effective.source, 'table');
  assert.equal(before.saved, null);
  for (const init of [{ method: 'POST', body: POST_BODY }, { method: 'DELETE' }]) {
    const response = await demoApi('/api/pricing', init);
    assert.equal(response.status, 409, init.method);
    assert.equal((await response.json()).error, 'demo_readonly', init.method);
    assert.deepEqual(await (await demoApi('/api/pricing')).json(), before, `${init.method} left the read as it was`);
  }
});
