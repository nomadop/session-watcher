// dsh/src/client/monitor-view.js — the monitor's toolbar, event list and drawer, which can also show the current settlement or file tiers without a selected row.
import React from 'react';
import { ACTIVE_STATUSES } from './monitor-store.js';
import { CallDetail, SlotDetail, HandoffDetail, ScoreDetail, GateDetail, TurnDetail, SettlementDetail, CurrentSettlementDetail, CurrentFilesDetail, DetailBody, SLOTS_ENDPOINT } from './monitor-drawer.js';
import { Notice, useResult } from './monitor-handle.js';
import {
  createViewState, reduceView, flattenRows, visibleGroups, isOpen, hasSlotWarnings, isScoreWarned, isGateWarned, isWalletAlertWarned, FILTER_CATEGORIES, LEAVES_LOADING, LEAVES_FAILED, slotTitleOf, displaySegmentOf, NOT_AVAILABLE, PART_SEPARATOR, DRAWER_MIN_WIDTH, DRAWER_MAX_WIDTH, DRAWER_KEY_STEP,
} from './monitor-state.js';
import { ordinalsOf } from '../../../lib/compaction-display.js';
import { settlementViewOf } from './monitor-recall-model.js';
import { parentMetaParts, handoffMetaParts, handoffTitle, settlementMetaParts, scoreMetaParts, gateMetaParts, walletAlertMetaParts } from './monitor-model.js';

const h = React.createElement;

/** The period of the display clock, which the running times follow while an attempt is in progress, in milliseconds. */
const CLOCK_TICK_MS = 1000;

const ROW_LEVELS = { attempt: 1, call: 2, slot: 2, handoff: 1, settlement: 1, score: 1, gate: 1, 'wallet-alert': 1, content: 2, turn: 2, placeholder: 2 };

function gateTitle(position, t) {
  const { epoch, ordinal } = position ?? { epoch: NOT_AVAILABLE, ordinal: NOT_AVAILABLE };
  return t('monitor.object.gate', { epoch, ordinal });
}

function scoreTitle(position, t) {
  const { epoch, ordinal } = position ?? { epoch: NOT_AVAILABLE, ordinal: NOT_AVAILABLE };
  return t('monitor.object.score', { epoch, ordinal });
}

function titleOf(row, t) {
  switch (row.kind) {
    case 'attempt': return t('monitor.object.attempt', { epoch: row.epoch, ordinal: row.ordinal });
    case 'call': return t('monitor.object.call');
    case 'handoff': return handoffTitle(row.handoff, t);
    case 'settlement': return t('monitor.object.settlement', { epoch: row.settlement.epoch });
    case 'score': return scoreTitle(row, t);
    case 'gate': return gateTitle(row, t);
    case 'wallet-alert': return t('monitor.object.walletAlert', { epoch: row.epoch, ordinal: row.ordinal });
    case 'content': return t('monitor.object.handoffContent');
    case 'turn': return t('monitor.object.handoffTurn', { n: row.at + 1 });
    default: return slotTitleOf(row.slot, t);
  }
}

// The neutral marker a row's right side shows in place of text it has none of: a slot's empty C string, and a block's empty note.
function emptyMarkerOf(row, t) {
  if (row.kind === 'slot' && row.slot.output === '') return t('monitor.slot.empty');
  if (row.kind === 'turn' && row.turn.note === '') return t('monitor.slot.empty');
  return null;
}

// A slot's input and its C string, or a call's response alone, on one line, nothing where there is no text to show; a slot's empty C string, which has no text to preview, shows the neutral empty marker in its place.
function Preview({ preview: { input, output }, empty }) {
  const shown = empty ?? output;
  if (input === undefined && shown === null) return null;
  const paired = input !== undefined;
  return h('div', { className: 'sw-mon-preview', title: paired ? (shown === null ? input : `${input} → ${shown}`) : shown },
    paired ? h('span', { className: 'sw-mon-in' }, input) : null,
    paired && shown !== null ? h('span', { className: 'sw-mon-arrow', 'aria-hidden': 'true' }, '→') : null,
    shown === null ? null : h('span', empty === null ? { className: 'sw-mon-out' } : { className: 'sw-mon-out sw-mon-empty', 'data-sw-empty': '' }, shown));
}

function RowHead({ title, open, status, parts = [], placeholder, t }) {
  const leading = open === undefined ? { className: 'sw-mon-leading' }
    : { type: 'button', className: 'sw-mon-leading sw-mon-toggle', 'aria-expanded': open };
  const icon = open !== undefined ? 'sw-mon-chevron' : placeholder === 'loading' ? 'sw-mon-spinner' : null;
  return h('div', { className: 'sw-mon-head' },
    h(open === undefined ? 'span' : 'button', leading,
      icon === null ? null : h('span', { className: icon, 'aria-hidden': 'true' }),
      h('span', { className: 'sw-mon-title', 'data-part': placeholder === undefined ? 'title' : 'text', title }, title)),
    status === undefined ? null : h('span', { className: 'sw-mon-status', 'data-part': 'status', 'data-status': status }, t(`monitor.status.${status}`)),
    parts.map(({ part, text, title, attention, type, zone, badge }) => h('span', { key: part, className: 'sw-mon-meta-item', 'data-part': part, 'data-sw-attention': attention ? '' : undefined, 'data-type': type, 'data-zone': zone, title },
      text,
      badge === undefined ? null : h('span', { className: 'sw-mon-badge', role: 'img', title: badge.title, 'aria-label': badge.title }, badge.text))));
}

// A parent row only toggles its group; a selectable row also selects from the keyboard.
function MonitorRow({ row, selected, now, dispatch, t }) {
  const { kind, attempt, handoff, score, gate } = row;
  const props = { className: 'sw-mon-row', role: 'treeitem', 'data-sw-row': kind, 'data-identity': row.identity, 'aria-level': ROW_LEVELS[kind] };
  if (kind === 'placeholder') {
    const what = t(handoff === undefined ? 'monitor.leaves.summaries' : 'monitor.leaves.turns');
    return h('div', { ...props, 'data-sw-placeholder': row.state },
      h(RowHead, { title: t(`monitor.leaves.${row.state}`, { what }), placeholder: row.state, t }));
  }
  const title = titleOf(row, t);
  if (kind === 'wallet-alert') {
    if (isWalletAlertWarned(row.walletAlert)) props['data-sw-attention'] = '';
    return h('div', props, h(RowHead, { title, parts: walletAlertMetaParts(row.walletAlert, t), t }));
  }
  const preview = row.preview === undefined ? null : h(Preview, { preview: row.preview, empty: emptyMarkerOf(row, t) });
  if (kind === 'attempt') {
    props['aria-expanded'] = row.open;
    props.onClick = () => dispatch({ type: 'toggle', attemptId: attempt.id, open: row.open });
    const parts = parentMetaParts(attempt, now, t, row.missWarned);
    if (hasSlotWarnings(attempt) || parts.some(({ attention }) => attention)) props['data-sw-attention'] = '';
    return h('div', props,
      h(RowHead, { title, open: row.open, status: row.shownStatus, parts, t }),
      row.open ? null : preview);
  }
  if (kind === 'handoff') {
    props['aria-expanded'] = row.open;
    props.onClick = () => dispatch({ type: 'toggle', handoffId: handoff.id, open: row.open });
    return h('div', props, h(RowHead, { title, open: row.open, parts: handoffMetaParts(handoff, t), t }), row.open ? null : preview);
  }
  const warningKeys = kind === 'slot' ? attempt.slotWarnings?.[row.slot.key]?.map(warning => `monitor.warning.${warning}`) : row.warningKeys;
  if (warningKeys?.length > 0) {
    props['data-sw-attention'] = '';
    props.title = props['aria-description'] = warningKeys.map(key => t(key)).join(PART_SEPARATOR);
  }
  const address = gate !== undefined ? { gateId: gate.id }
    : score !== undefined ? { scoreId: score.id }
    : handoff !== undefined ? { handoffId: handoff.id, turn: row.at }
    : { attemptId: attempt.id, slotKey: row.slot?.key };
  const select = () => dispatch({ type: 'select', kind, ...address });
  props['aria-selected'] = selected;
  props.tabIndex = 0;
  props.onClick = select;
  props.onKeyDown = (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    select();
  };
  if (kind === 'settlement') return h('div', props, h(RowHead, { title, parts: settlementMetaParts(row.settlement, t), t }));
  if (kind === 'score') {
    if (isScoreWarned(score)) props['data-sw-attention'] = '';
    return h('div', props, h(RowHead, { title, status: score.status, parts: scoreMetaParts(score, now, t), t }));
  }
  if (kind === 'gate') {
    if (isGateWarned(gate)) props['data-sw-attention'] = '';
    return h('div', props, h(RowHead, { title, status: gate.status, parts: gateMetaParts(gate, now, t), t }));
  }
  return h('div', props, h(RowHead, { title, t }), preview);
}

/**
 * The rows `flattenRows` lists as a `tree` of compact items: `selected` is the identity of the selected row or null, `now` the display clock the running times read, and `dispatch` takes the view reducer's actions.
 * Parent rows toggle their groups, detail rows select, and wallet alarms and placeholders are read-only.
 */
export function MonitorList({ rows, selected, now, dispatch, t }) {
  return h('div', { className: 'sw-mon-list', role: 'tree' },
    rows.map(row => h(MonitorRow, { key: row.identity, row, selected: row.identity === selected, now, dispatch, t })));
}

// The divider between the list and the drawer, which the pointer drags and the arrow keys step; the drawer lies at the container's right edge, so a wider drawer is a divider moved left.
function ResizeHandle({ width, dispatch, t }) {
  const drag = React.useRef(null);
  return h('div', {
    className: 'sw-mon-handle',
    role: 'separator',
    'aria-orientation': 'vertical',
    'aria-label': t('monitor.drawer.resize'),
    'aria-valuenow': width,
    'aria-valuemin': DRAWER_MIN_WIDTH,
    'aria-valuemax': DRAWER_MAX_WIDTH,
    tabIndex: 0,
    onPointerDown(event) {
      if (event.button !== 0) return;
      const handle = event.currentTarget;
      drag.current = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startWidth: handle.parentElement.getBoundingClientRect().width,
        containerWidth: handle.closest('[data-sw-monitor-split]').getBoundingClientRect().width,
      };
      handle.setPointerCapture(event.pointerId);
      event.preventDefault();
    },
    onPointerMove(event) {
      const current = drag.current;
      if (current === null || current.pointerId !== event.pointerId) return;
      dispatch({ type: 'resize', width: current.startWidth + current.startX - event.clientX, containerWidth: current.containerWidth });
    },
    onPointerUp(event) {
      if (drag.current?.pointerId !== event.pointerId) return;
      drag.current = null;
      event.currentTarget.releasePointerCapture(event.pointerId);
    },
    onPointerCancel() {
      drag.current = null;
    },
    onKeyDown(event) {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      event.preventDefault();
      const containerWidth = event.currentTarget.closest('[data-sw-monitor-split]').getBoundingClientRect().width;
      dispatch({ type: 'resize', width: width + (event.key === 'ArrowLeft' ? DRAWER_KEY_STEP : -DRAWER_KEY_STEP), containerWidth });
    },
  });
}

const CALL_ENDPOINT = 'inner-monitor/call';
const SLOT_ENDPOINT = 'inner-monitor/slot';
const HANDOFF_ENDPOINT = 'inner-monitor/handoff';
const SCORE_ENDPOINT = 'inner-monitor/score';
const GATE_ENDPOINT = 'inner-monitor/gate';

// The body of the call drawer: the handle of the call's detail is looked up from the identity at every render and read through the external store, so another identity reads its own handle and a handle's new result shows without any state copied at mount.
function CallDrawerBody({ monitor, attemptId, payback, now, t }) {
  const result = useResult(monitor.resource({ endpoint: CALL_ENDPOINT, attempt: attemptId }));
  return h(DetailBody, { result, t, render: detail => h(CallDetail, { detail, monitor, attemptId, payback, now, t }) });
}

function SlotDrawerBody({ monitor, attemptId, slotKey, t }) {
  const result = useResult(monitor.resource({ endpoint: SLOT_ENDPOINT, attempt: attemptId, slot: slotKey }));
  return h(DetailBody, { result, t, render: value => h(SlotDetail, { detail: value, t }) });
}

// The body of a handoff's drawer, read through the handoff's resource like the call's.
function HandoffDrawerBody({ monitor, handoffId, t }) {
  const result = useResult(monitor.resource({ endpoint: HANDOFF_ENDPOINT, handoff: handoffId }));
  return h(DetailBody, { result, t, render: detail => h(HandoffDetail, { detail, t }) });
}

// The body of a calibration's drawer, read through the calibration's resource like the call's.
function ScoreDrawerBody({ monitor, scoreId, now, t }) {
  const result = useResult(monitor.resource({ endpoint: SCORE_ENDPOINT, score: scoreId }));
  return h(DetailBody, { result, t, render: detail => h(ScoreDetail, { detail, now, t }) });
}

function GateDrawerBody({ monitor, gateId, walletAlerts, now, t }) {
  const result = useResult(monitor.resource({ endpoint: GATE_ENDPOINT, gate: gateId }));
  return h(DetailBody, { result, t, render: detail => h(GateDetail, { detail, walletAlerts, now, t }) });
}

// The body of a turn's drawer: the turn is the detail's turn at the place the identity names.
function TurnDrawerBody({ monitor, handoffId, turn, t }) {
  const result = useResult(monitor.resource({ endpoint: HANDOFF_ENDPOINT, handoff: handoffId }));
  return h(DetailBody, { result, t, render: detail => h(TurnDetail, { turn: detail.turns[turn], t }) });
}

// The turn drawer's subtitle: the turn's address once the detail has arrived, nothing for a turn recorded without one.
function TurnSubtitle({ monitor, handoffId, turn }) {
  const result = useResult(monitor.resource({ endpoint: HANDOFF_ENDPOINT, handoff: handoffId }));
  const address = result?.kind === 'ready' ? result.value.turns[turn].address : null;
  return address === null ? null : h('p', { className: 'sw-mon-drawer-sub' }, address);
}

/**
 * The detail drawer of the selected identity, nothing while none is selected.
 * What a call, slot, content or turn drawer shows depends on the identity alone: `monitor.resource` hands the detail of the selected item, so a selection under a collapsed parent keeps its drawer and a selection the rows do not list keeps it too.
 * `ordinals` is `ordinalsOf` over all the attempts: the title names the attempt by its segment and ordinal, the neutral marker for both where it has none, and the raw seq the drawer is addressed by is the id beside it in the header line, as plain text: a call's attempt id, a slot's first event id. `payback` is the host's progress by attempt id (the rows' answer), from which the overview of a call reads its progress and its shown status.
 * A settlement row opens a drawer titled by the segment it settles (`settlements` is the host's list settlement by the id of the handoff that cleared the segment, and the segment reads as the neutral marker where it holds none), with the handoff's id beside it and the page tabs of the settlement: the selected page reads the settlement's resource through `monitor`, and the context page also reads the amber line through `session`, the session's store; another settlement opens at the first page.
 * The current settlement's drawer is titled by the segment and the step of the `base` its answer sent, the neutral title of the toolbar while it has none.
 * A calibration's row opens a drawer titled as the row is, by the segment its row in `scores` (the host's rows) names, the neutral marker where it lists none, with the calibration's id beside the title, and the pages of its detail through `monitor`.
 * A handoff's content row and its turn rows open their own drawers, titled by the handoff's segment, which `handoffs` (the host's rows) names, the neutral marker where it lists no such handoff; the content row's by the handoff's id beside the title, a turn's by the turn's address, once the detail has it.
 * A handoff check's drawer reads its detail by seq and shows the listed reminder its verdict references.
 */
export function MonitorDrawer({ state, monitor, session, ordinals, payback, handoffs = [], scores = [], gates = [], walletAlerts = [], settlements, now, dispatch, t }) {
  const { selected, drawerWidth } = state;
  if (selected === null) return null;
  const { kind, identity, attemptId, slotKey, handoffId, turn, scoreId, gateId } = selected;
  let title;
  let subtitle;
  let body;
  if (kind === 'current-settlement') {
    const { base } = selected.result?.kind === 'ready' ? settlementViewOf(null, selected.result) : { base: null };
    title = base === null ? t('monitor.toolbar.currentSettlement') : t('monitor.drawer.settlement', { epoch: base.epoch });
    subtitle = base === null ? null : h('p', { className: 'sw-mon-drawer-sub' }, t('monitor.settlement.current.through', { step: base.steps }));
    body = h(CurrentSettlementDetail, { key: identity, result: selected.result, monitor, t });
  } else if (kind === 'current-files') {
    title = t('monitor.toolbar.currentFiles');
    body = h(CurrentFilesDetail, { key: identity, result: selected.result, t });
  } else if (kind === 'settlement') {
    const settlement = settlements[handoffId];
    title = t('monitor.drawer.settlement', { epoch: settlement === undefined ? NOT_AVAILABLE : settlement.epoch });
    subtitle = h('p', { className: 'sw-mon-drawer-sub' }, t('monitor.drawer.handoffId', { id: handoffId }));
    body = h(SettlementDetail, { key: identity, settlement, handoffId, monitor, session, t });
  } else if (kind === 'score') {
    title = scoreTitle(ordinalsOf(scores)[scoreId], t);
    subtitle = h('p', { className: 'sw-mon-drawer-sub' }, t('monitor.drawer.scoreId', { id: scoreId }));
    body = h(ScoreDrawerBody, { key: identity, monitor, scoreId, now, t });
  } else if (kind === 'gate') {
    title = gateTitle(ordinalsOf(gates)[gateId], t);
    subtitle = h('p', { className: 'sw-mon-drawer-sub' }, t('monitor.overview.seq', { seq: gateId }));
    body = h(GateDrawerBody, { key: identity, monitor, gateId, walletAlerts, now, t });
  } else if (kind === 'content' || kind === 'turn') {
    const listed = handoffs.find(handoff => handoff.id === handoffId);
    title = t(kind === 'turn' ? 'monitor.drawer.handoffTurn' : 'monitor.drawer.handoff', { epoch: listed === undefined ? NOT_AVAILABLE : displaySegmentOf(listed) });
    subtitle = kind === 'turn' ? h(TurnSubtitle, { key: identity, monitor, handoffId, turn }) : h('p', { className: 'sw-mon-drawer-sub' }, t('monitor.drawer.handoffId', { id: handoffId }));
    body = kind === 'turn'
      ? h(TurnDrawerBody, { key: identity, monitor, handoffId, turn, t })
      : h(HandoffDrawerBody, { key: identity, monitor, handoffId, t });
  } else {
    const call = kind === 'call';
    const { epoch, ordinal } = ordinals[attemptId] ?? { epoch: NOT_AVAILABLE, ordinal: NOT_AVAILABLE };
    title = t(call ? 'monitor.drawer.call' : 'monitor.drawer.slot', { epoch, ordinal });
    subtitle = h('p', { className: 'sw-mon-drawer-sub' }, call ? t('monitor.drawer.attemptId', { id: attemptId }) : t('monitor.drawer.slotKey', { id: slotKey }));
    body = call
      ? h(CallDrawerBody, { key: identity, monitor, attemptId, payback, now, t })
      : h(SlotDrawerBody, { key: identity, monitor, attemptId, slotKey, t });
  }
  return h('aside', { className: 'sw-mon-drawer', 'data-sw-monitor-drawer': '', 'data-kind': kind, 'aria-label': t('monitor.drawer.label'), style: { width: drawerWidth } },
    h(ResizeHandle, { width: drawerWidth, dispatch, t }),
    h('div', { className: 'sw-mon-drawer-head' },
      h('h2', { className: 'sw-mon-drawer-title' }, title),
      subtitle,
      h('button', { type: 'button', className: 'sw-mon-close', 'aria-label': t('monitor.drawer.close'), onClick: () => dispatch({ type: 'clear' }) }, '×')),
    h('div', { className: 'sw-mon-drawer-body' }, body));
}

// What a group's leaves stand at for `flattenRows`: the `list` field of a ready answer, `LEAVES_LOADING` while it has no answer and `LEAVES_FAILED` for an answer that is none.
const leavesOf = (result, list) => (result === null ? LEAVES_LOADING : result.kind === 'ready' ? result.value[list] : LEAVES_FAILED);

// The leaves of the groups `ids` as they stand, each group's as `leavesOf` has them from the `list` field of its `endpoint` payload, the resource addressed by `address`: a feed over their resource handles whose subscription holds all of them and whose snapshot is the same object until one handle's result moves.
function listFeed(monitor, { endpoint, address, list }, ids) {
  const handles = ids.map(id => [id, monitor.resource({ endpoint, [address]: id })]);
  let seen = null;
  let lists = null;
  return {
    subscribe(listener) {
      const unsubscribes = handles.map(([, handle]) => handle.subscribe(listener));
      return () => { for (const unsubscribe of unsubscribes) unsubscribe(); };
    },
    snapshot() {
      const results = handles.map(([, handle]) => handle.result);
      if (seen !== null && results.every((result, at) => result === seen[at])) return lists;
      seen = results;
      lists = Object.fromEntries(handles.map(([id], at) => [id, leavesOf(results[at], list)]));
      return lists;
    },
  };
}

const SLOT_LISTS = { endpoint: SLOTS_ENDPOINT, address: 'attempt', list: 'slots' };
const TURN_LISTS = { endpoint: HANDOFF_ENDPOINT, address: 'handoff', list: 'turns' };

// The leaves of `source`, by id, of the groups `ids`, each as `leavesOf` has it. The hook count does not depend on `ids`; a change of the set makes a new feed, so React drops the subscriptions of the old one and takes the new one's.
function useLists(monitor, source, ids) {
  const feed = React.useMemo(() => listFeed(monitor, source, ids), [monitor, source, ids.join()]);
  return React.useSyncExternalStore(feed.subscribe, feed.snapshot, feed.snapshot);
}

export function MonitorToolbar({ filter, dispatch, openCurrent, currentOpen = false, openCurrentFiles, currentFilesOpen = false, t }) {
  const button = (props, text) => h('button', { type: 'button', className: 'sw-mon-fbtn', ...props }, text);
  return h('div', { className: 'sw-mon-toolbar', role: 'toolbar', 'aria-label': t('monitor.toolbar.label') },
    filter === null ? null : h(React.Fragment, null,
      h('div', { className: 'sw-mon-filter', role: 'group', 'aria-label': t('monitor.filter.category') },
        FILTER_CATEGORIES.map(category => button({ key: category, 'aria-pressed': filter.category === category, onClick: () => dispatch({ type: 'category', category }) }, t(`monitor.filter.${category}`)))),
      button({ onClick: () => dispatch({ type: 'collapse' }) }, t('monitor.filter.collapseAll')),
      button({ 'data-act': 'warned', 'aria-pressed': filter.warned, onClick: () => dispatch({ type: 'warned', warned: !filter.warned }) }, t('monitor.filter.warned'))),
    button({ 'aria-expanded': currentOpen, onClick: openCurrent }, t('monitor.toolbar.currentSettlement')),
    button({ 'aria-expanded': currentFilesOpen, onClick: openCurrentFiles }, t('monitor.toolbar.currentFiles')));
}

const hasSelectableEvents = ({ attempts, handoffs, scores, gates }) => attempts.length > 0 || handoffs.length > 0 || scores.length > 0 || gates.length > 0;
const hasAnyEvent = rows => rows.walletAlerts.length > 0 || hasSelectableEvents(rows);

/**
 * The toolbar opens one-shot current reads even when the event pane shows `listNotice`. Row filters need events, and historical drawers need selectable events.
 * The pane scrolls to the tail when its first event list arrives; later commits do not move it. A filter that matches nothing shows a notice instead of rows.
 * A click on the pane's blank space clears the selection.
 * The clock ticks only while an attempt, calibration or handoff check is in progress.
 * The list subscribes to slots only for open, shown, committed attempts. The summaries page uses the same slots handle; an open, shown handoff and its drawers use the handoff handle.
 * `computed` is what the host priced in the rows' answer, `{ payback, settlements }`, which the list and the drawer read alike and nothing here prices again.
 */
export function MonitorSplit({ attempts, handoffs, scores = [], gates = [], walletAlerts = [], computed = { payback: {}, settlements: {} }, listNotice = null, monitor, session, state, dispatch, t }) {
  const paneRef = React.useRef(null);
  const placed = React.useRef(false);
  const groups = { attempts, handoffs, scores, gates, walletAlerts };
  const hasEvents = hasAnyEvent(groups);
  const currentOpen = state.selected?.kind === 'current-settlement';
  const currentFilesOpen = state.selected?.kind === 'current-files';
  async function openCurrent() {
    if (currentOpen) return;
    const request = Symbol();
    dispatch({ type: 'open-current-settlement', request });
    const result = await monitor.readCurrentSettlement();
    dispatch({ type: 'current-settlement-result', request, result });
  }
  async function openCurrentFiles() {
    if (currentFilesOpen) return;
    const request = new AbortController();
    dispatch({ type: 'open-current-files', request });
    const result = await monitor.readCurrentFiles(request.signal);
    if (!request.signal.aborted) dispatch({ type: 'current-files-result', request, result });
  }
  const filesRequest = currentFilesOpen ? state.selected.request : null;
  React.useEffect(() => {
    if (filesRequest !== null) return () => { filesRequest.abort(); };
  }, [filesRequest]);
  const [now, setNow] = React.useState(() => Date.now());
  const running = [...attempts, ...scores, ...gates].some(({ status }) => ACTIVE_STATUSES.includes(status));
  React.useEffect(() => {
    if (!running) return undefined;
    setNow(Date.now());
    const timer = setInterval(() => { setNow(Date.now()); }, CLOCK_TICK_MS);
    return () => { clearInterval(timer); };
  }, [running]);
  React.useLayoutEffect(() => {
    if (!hasEvents || placed.current) return;
    const pane = paneRef.current;
    pane.scrollTop = pane.scrollHeight;
    placed.current = true;
  }, [hasEvents]);
  const shown = visibleGroups(attempts, handoffs, state.filter);
  const expanded = shown.attempts.filter(attempt => isOpen(state, attempt.id) && attempt.status === 'committed' && (!state.filter.warned || hasSlotWarnings(attempt))).map(attempt => attempt.id);
  const expandedHandoffs = shown.handoffs.filter(handoff => isOpen(state, handoff.id)).map(handoff => handoff.id);
  const rows = flattenRows(attempts, useLists(monitor, SLOT_LISTS, expanded), state, handoffs, useLists(monitor, TURN_LISTS, expandedHandoffs), scores, walletAlerts, gates, computed);
  return h(React.Fragment, null,
    h(MonitorToolbar, { filter: hasEvents ? state.filter : null, dispatch, openCurrent, currentOpen, openCurrentFiles, currentFilesOpen, t }),
    h('div', { className: 'sw-mon-split', 'data-sw-monitor-split': '' },
      h('div', {
        className: 'sw-mon-pane',
        ref: paneRef,
        role: 'region',
        'aria-label': t('monitor.region'),
        tabIndex: 0,
        onClick(event) { if (event.target === event.currentTarget) dispatch({ type: 'clear' }); },
      }, listNotice ?? (rows.length === 0
        ? h(Notice, { state: 'filter-empty' }, t('monitor.filter.empty'))
        : h(MonitorList, { rows, selected: state.selected?.identity ?? null, now, dispatch, t }))),
      hasSelectableEvents(groups) || currentOpen || currentFilesOpen
        ? h(MonitorDrawer, { state, monitor, session, ordinals: ordinalsOf(attempts), payback: computed.payback, handoffs, scores, gates, walletAlerts, settlements: computed.settlements, now, dispatch, t })
        : null));
}

function MonitorContent({ monitor, session, t }) {
  const [state, dispatch] = React.useReducer(reduceView, undefined, createViewState);
  const rows = useResult(monitor.rows);
  const { attempts = [], handoffs = [], scores = [], gates = [], walletAlerts = [], payback = {}, settlements = {} } = rows ?? {};
  const groups = { attempts, handoffs, scores, gates, walletAlerts };
  const notice = rows?.kind === 'ready' ? (hasAnyEvent(groups) ? null : 'empty') : rows?.kind ?? 'loading';
  const listNotice = notice === null ? null : h(Notice, { state: `rows-${notice}` }, t(`monitor.rows.${notice}`, notice === 'unreachable' ? { message: rows.message } : undefined));
  return h(MonitorSplit, { ...groups, computed: { payback, settlements }, listNotice, monitor, session, state, dispatch, t });
}

/**
 * The monitor's `conversation.view` entry for every session, whatever its inner mode. `session` is the session's store (`session-store.js`), which the settlement drawer's context page subscribes to for the amber line for as long as that page is shown.
 * The view state lasts while the tab stays mounted for the same session.
 *
 * @param {{ sessionId: string, monitor: { rows: { result: object | null, subscribe: Function } }, session: { result: object | null, subscribe: Function }, t: Function }} props
 */
export function InnerCompactionView({ sessionId, monitor, session, t }) {
  return h('div', { className: 'sw-mon', 'data-sw-monitor': '', 'data-conversation-composer-overlay': '' },
    h(MonitorContent, { key: sessionId, monitor, session, t }));
}
