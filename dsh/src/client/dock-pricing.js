// dsh/src/client/dock-pricing.js — the dock's price block: the controller that reads the model's pricing and writes a saved price over the channel, and the popover block that shows where the ratio comes from beside the editor.
import React from 'react';
import { resolveActivePresetId, isDriftedFromPreset } from '../../../public/lib/pricingHelpers.js';

const h = React.createElement;

const RATIO_EPSILON = 1e-9;
const PLACEHOLDERS = { read: '0.30', write: '3.75' };

export const formatRatio = ratio => String(Number(ratio.toFixed(2)));

const toPrice = (text) => {
  const value = Number(text.trim());
  return text.trim() !== '' && Number.isFinite(value) && value > 0 ? value : NaN;
};

/** The two prices a draft holds: each a positive number or NaN, `ok` when both are numbers, `bad` when a field holds text that is no such number. */
export function draftOf({ read, write }) {
  const prices = { read: toPrice(read), write: toPrice(write) };
  return {
    ...prices,
    ok: !Number.isNaN(prices.read) && !Number.isNaN(prices.write),
    bad: (read.trim() !== '' && Number.isNaN(prices.read)) || (write.trim() !== '' && Number.isNaN(prices.write)),
  };
}

const sourceOf = data => data.effective.source;
const differsFromTable = data => data.saved !== null && data.modelDefault.source === 'table' && Math.abs(data.effective.ratio - data.modelDefault.ratio) > RATIO_EPSILON;
export const isExpanded = ({ expanded, data }) => expanded ?? (data !== null && sourceOf(data) === 'default');
export const isGuideOpen = ({ guide, data }) => guide ?? (data !== null && sourceOf(data) === 'default');

const INITIAL = { data: null, loadError: null, expanded: null, guide: null, read: '', write: '', presetId: null, error: null, busy: false };

/** The draft a `pricing` payload gives: what is saved, and the preset the saved prices still match. */
const draftFrom = data => ({
  data,
  read: data.saved ? String(data.saved.readPrice) : '',
  write: data.saved ? String(data.saved.writePrice) : '',
  presetId: resolveActivePresetId(sourceOf(data), data.saved?.presetId),
});

/**
 * The price block state of one dock over `request`, the channel's Response-shaped request (`context.js`).
 *
 * `getSnapshot()` is `{ data, loadError, expanded, guide, read, write, presetId, error, busy }` and is replaced at every change, `subscribe(listener)` answers the unsubscribe.
 * `data` is the last `pricing` payload; `read` and `write` are the inputs' text, `presetId` the preset the draft still carries, `expanded` and `guide` the user's choice or null for the source's own, `error` the last write's `{ code, message }`, the code null for a call that never answered.
 * An opening is `open()` to `close()`: both start the state over, so a frame after either holds nothing of the last opening, and whatever an earlier opening left in flight is dropped when it answers. `open()` then reads `pricing` into `data` and the draft; a read that fails keeps the route's message as `loadError` and leaves `data` null.
 * `save()` posts the draft's prices with its preset, and `reset()` deletes the saved price; one ends in the payload the route answered with, which replaces `data` and the draft, or in the route's refusal as `error`, the draft kept. Neither sends before `data` is read or while a write is in flight; `save()` sends nothing for a draft that is no pair of positive prices, `reset()` nothing while nothing is saved.
 * A save leaves the block as open as the user saw it; a reset hands it back to the source's own state.
 *
 * @param {{ request: (path: string, init?: object) => Promise<{ ok: boolean, json: () => Promise<any> }> }} options
 */
export function createPricing({ request }) {
  let state = INITIAL;
  let opening = 0;
  const listeners = new Set();
  const set = (patch) => {
    state = { ...state, ...patch };
    for (const listener of [...listeners]) listener();
  };
  const restart = () => {
    opening += 1;
    set(INITIAL);
    return opening;
  };

  async function send(path, init) {
    try {
      const response = await request(path, init);
      const body = await response.json();
      return response.ok ? { body } : { error: { code: body.error ?? null, message: body.message } };
    } catch (error) {
      return { error: { code: null, message: String(error?.message ?? error) } };
    }
  }

  async function write(path, init, after) {
    const mine = opening;
    set({ busy: true, error: null });
    const { body, error } = await send(path, init);
    if (mine !== opening) return;
    if (body) set({ ...draftFrom(body), busy: false, ...after });
    else set({ busy: false, error });
  }

  const writable = () => !state.busy && state.data !== null;

  return {
    getSnapshot: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    async open() {
      const mine = restart();
      const { body, error } = await send('/api/pricing');
      if (mine !== opening) return;
      if (body) set({ ...draftFrom(body), loadError: null });
      else set({ loadError: error.message });
    },
    close() { restart(); },
    toggle() { set({ expanded: !isExpanded(state) }); },
    toggleGuide() { set({ guide: !isGuideOpen(state) }); },
    input(field, value) {
      const next = { ...state, [field]: value };
      const preset = state.data?.presets.find(candidate => candidate.id === state.presetId);
      set({ [field]: value, error: null, presetId: state.presetId !== null && !isDriftedFromPreset(next.read, next.write, preset) ? state.presetId : null });
    },
    preset(id) {
      const preset = state.data?.presets.find(candidate => candidate.id === id);
      if (!preset) set({ presetId: null });
      else set({ read: String(preset.readPrice), write: String(preset.writePrice), presetId: preset.id, error: null });
    },
    async save() {
      const draft = draftOf(state);
      if (!writable() || !draft.ok) return;
      await write('/api/pricing', {
        method: 'POST', body: JSON.stringify({ readPrice: draft.read, writePrice: draft.write, presetId: state.presetId }),
      }, { expanded: isExpanded(state) });
    },
    async reset() {
      if (!writable() || !state.data.saved) return;
      await write('/api/pricing', { method: 'DELETE' }, { expanded: null, guide: null });
    },
  };
}

const WARN_PATH = 'M8 1.8 15 14H1z';

/** The warning triangle, the pill's marker and the block's title mark: an outline in the current colour with a faint fill and an exclamation. */
export function warnGlyph(props) {
  return h('svg', { viewBox: '0 0 16 16', 'aria-hidden': 'true', ...props },
    h('path', { d: WARN_PATH, fill: 'currentColor', fillOpacity: 0.16, stroke: 'currentColor', strokeWidth: 1.3, strokeLinejoin: 'round' }),
    h('path', { d: 'M8 6.3v3.5', stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round' }),
    h('circle', { cx: 8, cy: 11.8, r: 0.85, fill: 'currentColor' }));
}

const chevron = open => h('svg', { className: 'sw-pv-chev', 'data-open': open ? '' : undefined, viewBox: '0 0 16 16', 'aria-hidden': 'true' },
  h('path', { d: 'm6 3.5 4.5 4.5L6 12.5' }));

/** A locale text whose `**…**` spans are set bold. */
const withBold = text => text.split('**').map((part, index) => (index % 2 === 1 ? h('b', { key: index }, part) : part));

function priceField(kind, snapshot, draft, pricing, t, { locked, noteId, refused, errorId }) {
  const bad = (snapshot[kind].trim() !== '' && Number.isNaN(draft[kind])) || refused;
  return h('label', { key: kind, className: 'sw-pv-field' },
    h('span', { className: 'sw-pv-label' }, t(`dock.price.${kind}`)),
    h('span', { className: 'sw-pv-in', 'data-bad': bad ? '' : undefined },
      h('b', null, '$'),
      h('input', {
        type: 'text', inputMode: 'decimal', value: snapshot[kind], placeholder: PLACEHOLDERS[kind], disabled: locked,
        'aria-invalid': bad ? 'true' : undefined, 'aria-describedby': bad ? (refused ? errorId : noteId) : undefined,
        [`data-sw-price-${kind}`]: '', onChange: event => pricing.input(kind, event.target.value),
      }),
      h('span', null, '/1M')));
}

/** The reference under the editor: the table's answer, and beside it what is in use when a price is saved; two cells where the saved ratio differs from a row the table has. */
function reference(data, t) {
  const tier = t(`dock.price.tier.${data.ttl}`);
  const times = ratio => t('dock.price.times', { n: formatRatio(ratio) });
  const tableRatio = times(data.modelDefault.ratio);
  const listed = data.modelDefault.source === 'table';
  if (!data.saved) {
    return h('p', { className: 'sw-pv-ref' }, listed ? t('dock.price.tableOnly', { tier, times: tableRatio }) : t('dock.price.unlistedOnly', { times: tableRatio }));
  }
  const inUse = times(data.effective.ratio);
  const savedLabel = t('dock.price.source.saved');
  if (differsFromTable(data)) {
    return h('div', { className: 'sw-pv-ref' },
      h('div', { className: 'sw-pv-cmp' },
        h('div', { className: 'sw-pv-cell' }, h('small', null, t('dock.price.cellInUse', { source: savedLabel })), h('b', null, inUse)),
        h('span', { className: 'sw-pv-op' }, '≠'),
        h('div', { className: 'sw-pv-cell', 'data-diff': '' }, h('small', null, t('dock.price.tableRow', { tier })), h('b', null, tableRatio))),
      h('p', { className: 'sw-pv-differs' }, t('dock.price.differs')));
  }
  return h('dl', { className: 'sw-pv-ref' },
    h('dt', null, t('dock.price.inUse')), h('dd', null, t('dock.price.valueFrom', { times: inUse, source: savedLabel })),
    h('dt', null, t('dock.price.tableRow', { tier })),
    h('dd', null, listed ? t('dock.price.valueFrom', { times: tableRatio, source: t('dock.price.source.table') }) : t('dock.price.unlisted', { times: tableRatio })));
}

function guide(data, t) {
  const tier = t(`dock.price.tier.${data.ttl}`);
  return h('div', { className: 'sw-pv-guide' },
    h('p', null, withBold(t('dock.price.guideLookup', { tier, ttl: data.ttl }))),
    h('p', null, t('dock.price.guidePlain')));
}

/** The line a refused write prints: the dock's own text for the codes it knows, else the route's message. */
const ERROR_KEYS = { no_model: 'dock.price.noModel', invalid_input: 'dock.price.invalidInput' };
const errorText = ({ code, message }, t) => (ERROR_KEYS[code] ? t(ERROR_KEYS[code]) : message);

function body(snapshot, pricing, t, noteId, errorId) {
  const { data } = snapshot;
  const draft = draftOf(snapshot);
  const kind = sourceOf(data);
  const locked = snapshot.busy;
  const derived = draft.bad ? t('dock.price.invalid')
    : draft.ok ? t('dock.price.derived', { n: formatRatio(draft.write / draft.read) }) : null;
  const guideOpen = isGuideOpen(snapshot);
  const refused = snapshot.error?.code === 'invalid_input';
  const field = { locked, noteId, refused, errorId };
  return h('div', { className: 'sw-pv-body' },
    h('p', { className: 'sw-pv-model' }, t('dock.price.model', { model: data.modelDefault.model, tier: t(`dock.price.tier.${data.ttl}`) })),
    kind === 'default' ? h('p', { className: 'sw-pv-note' }, t('dock.price.defaultNote')) : null,
    h('div', { className: 'sw-pv-fields' }, priceField('read', snapshot, draft, pricing, t, field), priceField('write', snapshot, draft, pricing, t, field)),
    derived ? h('p', { id: noteId, className: 'sw-pv-derived', 'data-bad': draft.bad ? '' : undefined }, derived) : null,
    h('div', { className: 'sw-pv-actions' },
      h('select', {
        className: 'sw-pv-preset', 'data-sw-price-preset': '', 'aria-label': t('dock.price.preset'), value: snapshot.presetId ?? '', disabled: locked,
        onChange: event => pricing.preset(event.target.value),
      }, h('option', { value: '' }, t('dock.price.preset')), data.presets.map(preset => h('option', { key: preset.id, value: preset.id }, preset.label))),
      data.saved ? h('button', { type: 'button', className: 'sw-pv-button', 'data-sw-price-reset': '', disabled: locked, onClick: () => { void pricing.reset(); } }, t('dock.price.reset')) : null,
      h('button', { type: 'button', className: 'sw-pv-button sw-pv-primary', 'data-sw-price-save': '', disabled: locked || !draft.ok, onClick: () => { void pricing.save(); } }, t('dock.price.save'))),
    snapshot.error ? h('p', { id: errorId, className: 'sw-pv-error', role: 'alert' }, errorText(snapshot.error, t)) : null,
    reference(data, t),
    h('button', { type: 'button', className: 'sw-pv-link', 'data-sw-price-guide': '', 'aria-expanded': guideOpen, onClick: () => { pricing.toggleGuide(); } }, t('dock.price.guideHow'), chevron(guideOpen)),
    guideOpen ? guide(data, t) : null);
}

/**
 * The popover's price block under the readings: a row of the title, a `≠` where a saved ratio differs from a row the fixed table has, and the source's label (a preset's name beside the saved label); the editor, the reference and the lookup guide below it while open.
 * It is open by itself and wears the warning under the default. Before the first read of `pricing` the row shows the status's own source, with no ratio and nothing below it.
 * While the status names no model, `waiting`, the block is a static row of the status's source and a line saying the model is not known yet: no toggle, no editor, and nothing the controller holds is shown.
 * The static row stands wherever there is no payload to show, before the read answers and after it failed as well, because a toggle there would reveal nothing.
 *
 * @param {{ pricing: ReturnType<typeof createPricing>, source: string, waiting: boolean, t: (key: string, params?: object) => string }} props `source` is the status's `cRatioSource`, `waiting` that the status has no model
 */
export function PricingBlock({ pricing, source, waiting = false, t }) {
  const snapshot = React.useSyncExternalStore(pricing.subscribe, pricing.getSnapshot, pricing.getSnapshot);
  const noteId = React.useId();
  const errorId = `${noteId}-error`;
  const data = waiting ? null : snapshot.data;
  const kind = data ? sourceOf(data) : source;
  const chip = kind === 'preset' ? 'saved' : kind;
  const presetName = kind === 'preset' ? (data.presets.find(preset => preset.id === data.saved.presetId)?.label ?? data.saved.presetId) : null;
  const expanded = data !== null && isExpanded(snapshot);
  const label = [
    kind === 'default' ? warnGlyph({ className: 'sw-mark' }) : null,
    t('dock.price.title'),
  ];
  const summary = data === null
    ? h('div', { className: 'sw-pv-sum', 'data-static': '' },
      h('span', { className: 'sw-pv-title' }, ...label),
      h('span', { className: 'sw-chip', 'data-s': chip }, t(`dock.price.source.${chip}`)))
    : h('button', { type: 'button', className: 'sw-pv-sum', 'data-sw-price-toggle': '', 'aria-expanded': expanded, onClick: () => { pricing.toggle(); } },
      chevron(expanded),
      h('span', { className: 'sw-pv-title' }, ...label),
      data !== null && differsFromTable(data) ? h('span', { className: 'sw-pv-ne', title: t('dock.price.mismatchTitle') }, '≠') : null,
      h('span', { className: 'sw-chip', 'data-s': chip }, t(`dock.price.source.${chip}`)),
      presetName ? h('span', { className: 'sw-pv-preset-name' }, presetName) : null);
  return h('div', { 'data-sw-price': '', className: kind === 'default' ? 'sw-pv sw-pv-warn' : 'sw-pv' },
    summary,
    waiting ? h('p', { className: 'sw-pv-note' }, t('dock.price.noModel')) : null,
    !waiting && snapshot.loadError ? h('p', { className: 'sw-pv-error', role: 'alert' }, t('dock.price.unavailable', { message: snapshot.loadError })) : null,
    expanded ? body(snapshot, pricing, t, noteId, errorId) : null);
}
