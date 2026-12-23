// public/elements/bucketPanel.js — Bucket panel element (v3): the Resource Score of each file and skill (`CONTEXT.md` Resource
// Score) as a tier control per row, a draft of the tiers the user means to change that only Apply delivers, and the readings of
// the formal baseline beside what each row attributes; a file row opens the drawer of the lines the session holds of it.
// The rows are the formal data, the draft is laid over their tiers for the controls alone, and a preview folds the draft apart
// from both. Element contract: mount(root, ctx) → { update(snapshot), destroy() }

import { OTHERS_DRIFT_WARN_PCT, DONUT_CIRCUMFERENCE } from '../lib/uiConstants.js';
import { churnTier, maxChildTier } from '../lib/churnTier.js';
import { redactCmd } from '../lib/redaction.js';
import { createFileDrawer } from './fileDrawer.js';
export { redactCmd };

const SUBTITLE = 'rebuild cost · click a tier to score';

// What each tier of a resource counts in the rebuild baseline (`CONTEXT.md` Resource Score), for the control's hint.
const TIER_WORDS = {
  file: { A: 'all of it', N: 'nothing', R: 'its outline', S: 'its outline with the opening of each part', B: 'its code without the comments' },
  skill: { A: 'its whole text', N: 'not counted' },
};

// ─── buildTree helpers ────────────────────────────────────────────────────────


// foldPaths: convert flat path list into a collapsible tree grouped by directory.
// Uses recursive grouping by path segments. Single-child intermediate dirs collapse
// (e.g. workspace/lib with only one sub-group shows as one label "lib" not nested).
// Max display depth: 3 levels of nesting.
function foldPaths(paths) {
  if (!paths || paths.length === 0) return [];

  // Drop bare directory entries (trailing '/').
  const files = paths.filter(p => !p.path.endsWith('/'));
  if (files.length === 0) return [];

  function makeFileLeaf(p, name, indent) {
    const waste = (p.totalSpent ?? p.tokens ?? 0) - (p.tokens ?? 0);
    const tier = churnTier({ churn: p.churn ?? null, waste, pureRereads: p.pureRereads ?? 0 });
    return {
      id: 'file:' + p.path,
      group: 'paths',
      kind: 'file',
      name,
      label: p.path,
      displayName: name,
      detail: undefined,
      tool: undefined,
      tokens: p.tokens ?? 0,
      totalSpent: p.totalSpent ?? p.tokens ?? 0,
      churn: p.churn ?? null,
      pureRereads: p.pureRereads ?? 0,
      readCount: p.readCount ?? 0,
      editCount: p.editCount ?? 0,
      efficiency: p.efficiency ?? null,
      touchSeqs: p.touchSeqs ?? null,
      churnTier: tier,
      lastTurn: p.lastTurn ?? null,
      lastCallSeq: p.lastCallSeq ?? null,
      locked: false,
      scorable: true,
      tier: p.tier ?? 'A',
      contribution: p.bContribution ?? null,
      children: null,
      indent,
    };
  }

  function makeDirNode(label, children, indent, fullPrefix) {
    const tokens = children.reduce((s, c) => s + (c.tokens ?? 0), 0);
    // Dir tier = max child tier (coral only propagates from WASTE_FLOOR-passing children,
    // already baked into each child's churnTier value).
    const dirTier = maxChildTier(children);
    return {
      id: 'dir:paths:' + fullPrefix,
      group: 'paths',
      kind: 'dir',
      name: label,
      label,
      displayName: label,
      detail: undefined,
      tool: undefined,
      tokens,
      churnTier: dirTier,
      lastTurn: null,
      locked: false,
      scorable: true,
      children,
      indent,
      collapsed: true,
    };
  }

  // Build tree recursively. `prefix` is the full path prefix already consumed.
  // Each level groups by the next directory segment after prefix.
  // No max-depth cap — mirrors IDE behavior (single-child collapse + user
  // fold/unfold manage visual complexity instead of hard truncation).
  function build(entries, prefix, indent) {

    const groups = new Map(); // nextSeg → [entry...]
    const here = []; // files directly at this prefix (no more '/')
    for (const p of entries) {
      let rest = prefix ? p.path.slice(prefix.length + 1) : p.path;
      if (!prefix && rest.startsWith('/')) rest = rest.slice(1); // skip leading '/' for absolute paths
      const slashIdx = rest.indexOf('/');
      if (slashIdx < 0) {
        here.push(p);
      } else {
        const seg = rest.slice(0, slashIdx);
        if (!groups.has(seg)) groups.set(seg, []);
        groups.get(seg).push(p);
      }
    }

    const result = [];

    // Files at this level — show basename
    for (const p of here) {
      let rest = prefix ? p.path.slice(prefix.length + 1) : p.path;
      if (!prefix && rest.startsWith('/')) rest = rest.slice(1);
      result.push(makeFileLeaf(p, rest, indent));
    }

    // Subdirectories
    for (const [seg, group] of groups) {
      // When prefix is empty and paths are absolute, dirPrefix must include '/' to stay aligned with p.path
      const dirPrefix = prefix ? prefix + '/' + seg
        : (group[0].path.startsWith('/') ? '/' + seg : seg);

      if (group.length === 1) {
        // Lone file — display relative path from current prefix
        const p = group[0];
        let rel = prefix ? p.path.slice(prefix.length + 1) : p.path;
        if (!prefix && rel.startsWith('/')) rel = rel.slice(1);
        result.push(makeFileLeaf(p, rel, indent));
      } else {
        // Collapse single-child intermediate dirs into one label
        let label = seg;
        let curPrefix = dirPrefix;
        let curGroup = group;
        while (true) {
          const sub = new Map();
          const subHere = [];
          for (const p of curGroup) {
            const rest = p.path.slice(curPrefix.length + 1);
            const si = rest.indexOf('/');
            if (si < 0) subHere.push(p);
            else {
              const s = rest.slice(0, si);
              if (!sub.has(s)) sub.set(s, []);
              sub.get(s).push(p);
            }
          }
          if (subHere.length === 0 && sub.size === 1) {
            const [[nextSeg, nextGroup]] = sub;
            label += '/' + nextSeg;
            curPrefix += '/' + nextSeg;
            curGroup = nextGroup;
          } else {
            break;
          }
        }
        const children = build(curGroup, curPrefix, indent + 1);
        result.push(makeDirNode(label, children, indent, curPrefix));
      }
    }

    return result;
  }

  // Find and strip the common absolute-path root (e.g. "/workspace") so the tree
  // doesn't start with a meaningless root dir. Only for absolute paths (all start with '/').
  let commonPrefix = '';
  if (files.length > 1 && files[0].path.startsWith('/') && files.every(p => p.path.startsWith('/'))) {
    const first = files[0].path;
    let end = 0;
    outer: for (let i = 0; i < first.length; i++) {
      for (let j = 1; j < files.length; j++) {
        if (i >= files[j].path.length || files[j].path[i] !== first[i]) break outer;
      }
      if (first[i] === '/') end = i;
    }
    // Only use if it's beyond the root '/'
    if (end > 0) commonPrefix = first.slice(0, end);
  }

  const result = build(files, commonPrefix, 0);
  sortByTokensDesc(result);
  return result;
}

function sortByTokensDesc(nodes) {
  nodes.sort((a, b) => (b.tokens ?? 0) - (a.tokens ?? 0));
  for (const n of nodes) {
    if (n.children) sortByTokensDesc(n.children);
  }
}

// The residual families as [kind, nameOf], in the order buildTree emits them.
const RESIDUAL_FAMILIES = [
  ['bash', b => b.name],
  ['mcp', m => m.tool],
  ['agent', a => a.name],
  ['tool', t => t.name],
];
const RESIDUAL_KINDS = new Set(RESIDUAL_FAMILIES.map(([kind]) => kind));

// foldResidual: convert one residual family's list into BucketNode[].
// >1 → dir node + per-feature children; =1 → single inline leaf; 0 → nothing.
function foldResidual(kind, list, nameOf) {
  if (!list || list.length === 0) return [];

  function makeLeaf(item, indent) {
    const name = nameOf(item);
    const isBash = kind === 'bash';
    const id = kind + ':' + name;
    const displayName = isBash ? redactCmd(name) : name;
    return {
      id,
      group: 'output',
      kind,
      name,
      label: name,
      displayName,
      detail: item.detail ?? undefined,
      tool: isBash ? undefined : name,
      tokens: item.tokens ?? 0,
      count: item.count ?? 1,
      lastTurn: item.lastTurn ?? null,
      lastCallSeq: item.lastCallSeq ?? null,
      touchSeqs: item.touchSeqs ?? null,
      locked: false,
      scorable: false,
      children: null,
      indent,
    };
  }

  if (list.length === 1) {
    return [makeLeaf(list[0], 0)];
  }

  // >1 → dir node
  const children = list.map(item => makeLeaf(item, 1));
  const tokens = children.reduce((s, c) => s + (c.tokens ?? 0), 0);
  const dirNode = {
    id: 'dir:output:' + kind,
    group: 'output',
    kind: 'dir',
    name: kind,
    label: kind,
    displayName: kind,
    detail: undefined,
    tool: undefined,
    tokens,
    lastTurn: null,
    locked: false,
    scorable: false,
    children,
    indent: 0,
    collapsed: true,
  };
  return [dirNode];
}

// ─── buildTree ────────────────────────────────────────────────────────────────

/**
 * Convert the §11.3.1 bucketData object into an array of BucketNode for the panel UI.
 * Groups: system / paths / output (the residual families + others).
 * @param {object|null|undefined} bucketData
 * @returns {BucketNode[]}
 */
export function buildTree(bucketData) {
  if (!bucketData) return [];
  const tree = [];

  // ── SYSTEM ──
  tree.push({
    id: 'system:prompt',
    group: 'system',
    kind: 'system',
    name: 'system prompt',
    label: 'system prompt',
    displayName: 'system prompt',
    detail: undefined,
    tool: undefined,
    tokens: bucketData.dead || 0,
    lastTurn: null,
    locked: true,
    scorable: false,
    children: null,
    indent: 0,
  });

  for (const s of (bucketData.skills || [])) {
    tree.push({
      id: 'skill:' + s.name,
      group: 'system',
      kind: 'skill',
      name: s.name,
      label: 'skill:' + s.name,
      displayName: 'skill:' + s.name,
      detail: undefined,
      tool: undefined,
      tokens: s.tokens ?? 0,
      lastTurn: s.lastTurn ?? null,
      lastCallSeq: s.lastCallSeq ?? null,
      locked: false,
      scorable: true,
      tier: s.tier ?? 'N',
      contribution: s.bContribution ?? null,
      children: null,
      indent: 0,
    });
  }

  // ── PATHS (smart fold) ──
  tree.push(...foldPaths(bucketData.paths || []));

  // ── OUTPUT ──
  let sumResidual = 0;
  for (const [kind, nameOf] of RESIDUAL_FAMILIES) {
    const list = bucketData.residual?.[kind] || [];
    tree.push(...foldResidual(kind, list, nameOf));
    sumResidual += list.reduce((s, item) => s + (item.tokens ?? 0), 0);
  }

  // totalResidualRaw rather than the clamped total, so the drift signal survives to the warning below
  const totalRaw = bucketData.totalResidualRaw ?? bucketData.totalResidual ?? 0;
  const othersRaw = totalRaw - sumResidual;

  // Drift-warn: if raw goes deeply negative, something is misaccounted
  if (othersRaw < -(OTHERS_DRIFT_WARN_PCT * (bucketData.totalL || 0))) {
    console.warn('bucket measurement drift');
  }

  // others is always last; locked; tokens clamped to 0 (never negative in the UI)
  tree.push({
    id: 'others',
    group: 'output',
    kind: 'others',
    name: 'others',
    label: 'others',
    displayName: 'others',
    detail: undefined,
    tool: undefined,
    tokens: Math.max(0, othersRaw),
    lastTurn: null,
    locked: true,
    scorable: false,
    children: null,
    indent: 0,
  });

  return tree;
}

// ─── Pure summary helpers ─────────────────────────────────────────────────────

/**
 * Recursively collect all leaf nodes (no children or children: null).
 * Dir nodes (with non-empty children arrays) are excluded from the result
 * but recursed into.
 * @param {BucketNode[]} tree
 * @param {BucketNode[]} out
 * @returns {BucketNode[]}
 */
export function flattenLeaves(tree, out = []) {
  for (const n of tree) {
    if (n.children && n.children.length) flattenLeaves(n.children, out);
    else out.push(n);
  }
  return out;
}

/**
 * Collect all dir nodes (nodes where n.children?.length > 0).
 * Used for collapsedOverrides GC — key space is dir ids, not leaf ids.
 * @param {BucketNode[]} tree
 * @param {BucketNode[]} out
 * @returns {BucketNode[]}
 */
export function flattenDirs(tree, out = []) {
  for (const n of tree) {
    if (n.children && n.children.length) {
      out.push(n);
      flattenDirs(n.children, out);
    }
  }
  return out;
}

// ─── Resource scores ──────────────────────────────────────────────────────────

const FILE_TIER_CYCLE = ['A', 'N', 'R', 'S', 'B'];
const SKILL_TIER_CYCLE = ['A', 'N'];

/**
 * The tier a click on the control of a file or a skill scores it at after `tier`: A, N, R, S, B and A again for a file, A and N
 * for a skill.
 * @param {'file'|'skill'} kind
 * @param {'A'|'N'|'R'|'S'|'B'} tier
 */
export function nextTier(kind, tier) {
  const cycle = kind === 'skill' ? SKILL_TIER_CYCLE : FILE_TIER_CYCLE;
  return cycle[(cycle.indexOf(tier) + 1) % cycle.length];
}

/**
 * The tier a directory's control shows: `'A'` when every file under it is at A, `'N'` when every one is at N, `'mixed'`
 * otherwise. `tierOf` answers a file leaf's tier, the draft laid over the formal one.
 * @param {BucketNode} dir
 * @param {(leaf: BucketNode) => string} tierOf
 * @returns {'A'|'N'|'mixed'}
 */
export function dirTierOf(dir, tierOf) {
  const tiers = new Set(flattenLeaves(dir.children ?? []).map(tierOf));
  if (tiers.size === 1 && tiers.has('A')) return 'A';
  if (tiers.size === 1 && tiers.has('N')) return 'N';
  return 'mixed';
}

/** The tier a click on a directory's control takes every file under it to: N from all A, A from anything else. */
export const dirTargetTier = state => (state === 'A' ? 'N' : 'A');

/**
 * The `{ scores }` Apply and the preview send: every scorable leaf whose draft tier differs from its formal tier, by its
 * resource key. The draft holds no other entry, so a key the user moved and moved back is not among them, and a directory has none.
 * @param {BucketNode[]} tree
 * @param {Map<string, string>} draft resource key → tier
 */
export function scoresOf(tree, draft) {
  const scores = {};
  for (const leaf of flattenLeaves(tree)) {
    const tier = draft.get(leaf.label);
    if (leaf.scorable && tier !== undefined && tier !== leaf.tier) scores[leaf.label] = tier;
  }
  return scores;
}

/**
 * Compute leaf-only token totals for the donut chart: the fixed item, `selected`, which is what the formal baseline counts
 * beside it, and `discarded`, everything the rows attribute beyond that. Dir aggregate tokens are excluded — only leaf nodes
 * contribute. Without a formal baseline (`bDefault` not positive) there is none to read, and the two are zero.
 * @param {BucketNode[]} tree
 * @param {number} bDefault the formal baseline, the fixed item included
 * @returns {{ fixed: number, selected: number, discarded: number, total: number, available: boolean }}
 */
export function summarize(tree, bDefault) {
  let fixed = 0, attributed = 0;
  for (const leaf of flattenLeaves(tree)) {
    if (leaf.locked && leaf.kind === 'system') fixed += leaf.tokens;
    else attributed += leaf.tokens;
  }
  const available = bDefault > 0;
  const selected = available ? Math.max(0, bDefault - fixed) : 0;
  const discarded = available ? Math.max(0, attributed - selected) : 0;
  return { fixed, selected, discarded, total: fixed + selected + discarded, available };
}

/**
 * Compute SVG dash-array/dashoffset values for the 3-arc donut.
 * system starts at offset 0, selected at -systemLen, discarded at -(systemLen+selectedLen).
 * Guard total === 0 → all zero-length arcs (no NaN).
 * @param {{ fixed: number, selected: number, discarded: number }} param0
 * @returns {{ system: {dasharray: string, dashoffset: number}, selected: {...}, discarded: {...} }}
 */
export function donutSegments({ fixed, selected, discarded }) {
  const total = fixed + selected + discarded;
  const C = DONUT_CIRCUMFERENCE;
  const arc = (v) => total > 0 ? (v / total) * C : 0;
  const sysLen = arc(fixed), selLen = arc(selected), disLen = arc(discarded);
  const seg = (len, offset) => ({ dasharray: `${len.toFixed(1)} ${(C - len).toFixed(1)}`, dashoffset: offset });
  return {
    system: seg(sysLen, 0),
    selected: seg(selLen, -sysLen),
    discarded: seg(disLen, -(sysLen + selLen)),
  };
}

/**
 * The share of the light layer of a row's minibar its solid fill takes: what the formal baseline counts of the row over what the
 * row attributes, no more than all of it. Only the colour is clamped; the readings beside it are not. None where there is
 * nothing counted, or no reading of it.
 */
export function solidShare(contribution, tokens) {
  if (!(contribution > 0) || !(tokens > 0)) return 0;
  return Math.min(1, contribution / tokens);
}

/**
 * The reading of a row: `B/attributed` for a file, B the formal baseline counts of it and attributed what the session holds of
 * it, `—` for B where there is no formal reading; the attributed amount alone for any other row.
 */
export function readingOf(node) {
  if (node.kind !== 'file') return tokenLabel(node.tokens);
  return `${node.contribution === null ? '—' : tokenLabel(node.contribution)}/${tokenLabel(node.tokens)}`;
}

// ─── Private DOM helpers ──────────────────────────────────────────────────────

function tokenLabel(tokens) {
  if (tokens >= 1000) return `${(tokens / 1000).toFixed(1)}k`;
  return String(Math.round(tokens));
}

// Bar color class by node kind/group
function barColorClass(node) {
  if (node.kind === 'system') return 'color-mute';
  if (node.kind === 'skill') return 'color-sky';
  if (node.kind === 'others') return 'color-mute';
  if (node.group === 'output') return 'color-amber';
  // paths: color by churn tier
  const tier = node.churnTier ?? 'mint';
  if (tier === 'coral') return 'color-coral';
  if (tier === 'amber') return 'color-amber';
  return 'color-mint';
}

// Name class for .bucket-name span
function nameClass(node) {
  if (node.kind === 'system') return 'is-system';
  if (node.kind === 'skill') return 'is-skill';
  if (node.kind === 'dir') return 'is-dir-name';
  if (RESIDUAL_KINDS.has(node.kind)) return 'is-special';
  if (node.kind === 'others') return 'is-others';
  return '';
}

// ─── Private tree helpers ─────────────────────────────────────────────────────

function findNodeById(tree, id) {
  for (const n of tree) {
    if (n.id === id) return n;
    if (n.children && n.children.length) {
      const found = findNodeById(n.children, id);
      if (found) return found;
    }
  }
  return null;
}

// ─── Element mount ────────────────────────────────────────────────────────────

/**
 * IDE-style indent guides: one vertical hairline per ancestor level. Written as background
 * longhands rather than the `background` shorthand — the shorthand is an inline style, so it would
 * outrank the stylesheet's `.bucket-row:hover` on every nested row; the stylesheet in turn paints
 * hover through `background-color` alone, so the guides survive the hover.
 */
export function paintIndentGuides(row, indent) {
  const images = [];
  const positions = [];
  for (let i = 0; i < indent; i++) {
    images.push('linear-gradient(var(--edge,#2a2d35),var(--edge,#2a2d35))');
    positions.push(`${i * 18 + 12}px 0`);
  }
  row.style.backgroundImage = images.join(',');
  row.style.backgroundPosition = positions.join(',');
  row.style.backgroundSize = '1px 100%';
  row.style.backgroundRepeat = 'no-repeat';
}

/** Latest-wins gate for preview requests: a response is used only if its token is the newest issued. */
export function latestOnly() {
  let latest = 0;
  return { next() { latest += 1; return latest; }, isLatest(token) { return token === latest; } };
}

// ─── Preview publisher ────────────────────────────────────────────────────────

/**
 * The preview request lifecycle: the latest-wins gate, the content key the live publication stands
 * for, and the withdraw/publish steps around one `/api/preview` fold. Gate and key are per-instance,
 * so `mount` builds one publisher per mount rather than sharing one.
 * `hasSelection` and `scoresOf` stay separate because the clear path keys on the selection, so a
 * selection whose payload folds to an empty map still takes the request path.
 * The clear path publishes before its first suspension point, which is what lets `destroy` withdraw
 * the ghost and drop the card without awaiting.
 * @param {{fetchImpl: Function, emit: Function, hasSelection: Function, scoresOf: Function}} deps
 * @returns {(forceFalse?: boolean) => Promise<void>} dispatchPreview
 */
export function createPreviewPublisher({ fetchImpl, emit, hasSelection, scoresOf }) {
  const previewGate = latestOnly();
  // The score map the current publication describes, compared by content: the tree is rebuilt in token
  // order on every snapshot, so insertion order is not identity. Written only by `publish`, so a request
  // that never publishes moves nothing.
  let shownKey = null;
  const keyOf = (scores) => JSON.stringify(Object.keys(scores).sort().map(k => [k, scores[k]]));
  function publish(detail, key) {
    shownKey = key;
    emit(detail);
  }
  return async function dispatchPreview(forceFalse) {
    if (forceFalse || !hasSelection()) {
      previewGate.next();
      // Withdrawing what is already withdrawn says nothing, and the snapshot path dispatches on every tick, so
      // the emit waits for a publication to retract. The gate token is burned either way, so a response still in
      // flight is no longer latest when it lands.
      if (shownKey !== null) publish({ dirty: false }, null);
      return;
    }
    const token = previewGate.next();
    const scores = scoresOf();
    const key = keyOf(scores);
    // A scenario stands only for the map it was folded for: a changed map withdraws the picture before the
    // request goes out; the same map (a status-update re-post) keeps it until the response lands.
    if (key !== shownKey) publish({ dirty: true, scenario: null }, key);
    try {
      const res = await fetchImpl('/api/preview', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ scores }),
      });
      if (!previewGate.isLatest(token)) return;
      if (!res.ok) { publish({ dirty: true, scenario: null }, key); return; }
      // The body parse is a second suspension point, so the gate is read again on the far side of it.
      const { scenario } = await res.json();
      if (!previewGate.isLatest(token)) return;
      publish({ dirty: true, scenario }, key);
    } catch (e) {
      console.error('[preview]', e);
      if (previewGate.isLatest(token)) publish({ dirty: true, scenario: null }, key);
    }
  };
}

export function mount(root, ctx) {
  // ── Closure state ──────────────────────────────────────────────────────────
  const state = {
    tree: [],
    draft: new Map(),                // resource key → tier: the tiers the user means to change, which only Apply delivers
    collapsedOverrides: new Map(),   // dir id → bool (user fold toggles)
    sectionCollapsed: { system: false, paths: false, output: true }, // section-level fold
    prevSegment: null,
    prevSession: null,
    bDefault: 0,                     // the formal baseline of the data the tree was built from
    lastGoodBucketData: null,        // last non-null bd — fallback for transient failures
    _bodyTips: [],                   // tooltip elements appended to ctx.overlayRoot (for cleanup)
  };

  /** A leaf's tier as the controls show it: the draft's, else the formal one. */
  const tierOf = leaf => state.draft.get(leaf.label) ?? leaf.tier;

  /** Sets the draft tier of a leaf; a tier equal to the formal one is no change and leaves no entry. */
  function setDraft(leaf, tier) {
    if (tier === leaf.tier) state.draft.delete(leaf.label);
    else state.draft.set(leaf.label, tier);
  }

  // ── Card structure (outer shell, rebuilt once) ─────────────────────────────
  const card = document.createElement('div');
  card.className = 'bucket-card';

  // Header
  const header = document.createElement('div');
  header.className = 'bucket-header';

  const donutWrap = document.createElement('div');
  donutWrap.className = 'header-donut';

  const SVG_NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 36 36');
  svg.setAttribute('aria-hidden', 'true');

  // 4 circles: track + system + selected + discarded
  const circleTrack = document.createElementNS(SVG_NS, 'circle');
  circleTrack.setAttribute('cx', '18'); circleTrack.setAttribute('cy', '18'); circleTrack.setAttribute('r', '14');
  circleTrack.setAttribute('fill', 'none'); circleTrack.style.stroke = 'var(--sw-hairline, rgba(255,255,255,0.04))';
  circleTrack.setAttribute('stroke-width', '4.5');

  const circleSystem = document.createElementNS(SVG_NS, 'circle');
  circleSystem.setAttribute('cx', '18'); circleSystem.setAttribute('cy', '18'); circleSystem.setAttribute('r', '14');
  circleSystem.setAttribute('fill', 'none'); circleSystem.style.stroke = 'var(--sw-faint, #5a6a75)';
  circleSystem.setAttribute('stroke-width', '4.5');
  circleSystem.className.baseVal = 'donut-system';

  const circleSelected = document.createElementNS(SVG_NS, 'circle');
  circleSelected.setAttribute('cx', '18'); circleSelected.setAttribute('cy', '18'); circleSelected.setAttribute('r', '14');
  circleSelected.setAttribute('fill', 'none'); circleSelected.style.stroke = 'var(--sw-ok, #4fe0b0)';
  circleSelected.setAttribute('stroke-width', '4.5');
  circleSelected.className.baseVal = 'donut-selected';

  const circleDiscarded = document.createElementNS(SVG_NS, 'circle');
  circleDiscarded.setAttribute('cx', '18'); circleDiscarded.setAttribute('cy', '18'); circleDiscarded.setAttribute('r', '14');
  circleDiscarded.setAttribute('fill', 'none'); circleDiscarded.style.stroke = 'var(--sw-bad, #ff7566)';
  circleDiscarded.setAttribute('stroke-width', '4.5'); circleDiscarded.setAttribute('opacity', '0.7');
  circleDiscarded.className.baseVal = 'donut-discarded';

  svg.appendChild(circleTrack);
  svg.appendChild(circleSystem);
  svg.appendChild(circleSelected);
  svg.appendChild(circleDiscarded);
  donutWrap.appendChild(svg);

  const headerInfo = document.createElement('div');
  headerInfo.className = 'header-info';
  const h3 = document.createElement('h3');
  h3.textContent = 'Context buckets';
  const subtitle = document.createElement('div');
  subtitle.className = 'subtitle';
  subtitle.textContent = SUBTITLE;
  headerInfo.appendChild(h3);
  headerInfo.appendChild(subtitle);

  const headerStats = document.createElement('div');
  headerStats.className = 'header-stats';
  const statSelectedEl = document.createElement('div');
  const statSelectedSpan = document.createElement('span');
  statSelectedSpan.className = 'val-selected stat-selected';
  statSelectedEl.appendChild(statSelectedSpan);
  const statDiscardedEl = document.createElement('div');
  const statDiscardedSpan = document.createElement('span');
  statDiscardedSpan.className = 'val-discarded stat-discarded';
  statDiscardedEl.appendChild(statDiscardedSpan);
  headerStats.appendChild(statSelectedEl);
  headerStats.appendChild(statDiscardedEl);

  header.appendChild(donutWrap);
  header.appendChild(headerInfo);
  header.appendChild(headerStats);

  // Status bar (syncing / stale chip) — hidden by default
  const statusBar = document.createElement('div');
  statusBar.className = 'panel-status-bar';
  statusBar.style.display = 'none';

  // Sweep line (syncing animation)
  const sweepTrack = document.createElement('div');
  sweepTrack.className = 'sync-sweep-track';
  sweepTrack.setAttribute('aria-hidden', 'true');
  sweepTrack.style.display = 'none';

  // Tree
  const treeEl = document.createElement('div');
  treeEl.className = 'bucket-tree';

  // Footer
  const footer = document.createElement('div');
  footer.className = 'bucket-footer';

  const discardBtn = document.createElement('button');
  discardBtn.className = 'bucket-discard-btn';
  discardBtn.textContent = 'Discard draft';
  discardBtn.type = 'button';
  discardBtn.hidden = true;

  const applyBtn = document.createElement('button');
  applyBtn.className = 'bucket-apply-btn';
  applyBtn.textContent = 'Apply';
  applyBtn.type = 'button';
  applyBtn.disabled = true;

  footer.appendChild(discardBtn);
  footer.appendChild(applyBtn);

  card.appendChild(sweepTrack);
  card.appendChild(header);
  card.appendChild(statusBar);
  card.appendChild(treeEl);
  card.appendChild(footer);
  root.appendChild(card);

  // ── Stale-label interval ───────────────────────────────────────────────────
  let staleInterval = null;

  function clearStaleInterval() {
    if (staleInterval) { clearInterval(staleInterval); staleInterval = null; }
  }

  // ── Event dispatchers ──────────────────────────────────────────────────────
  const dispatchPreview = createPreviewPublisher({
    fetchImpl: ctx.request,
    emit: (detail) => ctx.bus.dispatchEvent(new CustomEvent('sw-bucket-preview', { detail })),
    hasSelection: () => state.draft.size > 0,
    scoresOf: () => scoresOf(state.tree, state.draft),
  });

  let _hoveredNodeId = null; // track currently hovered row across re-renders

  // A file row opens the drawer of the lines the session holds of it. The tree is rebuilt on each poll, so the
  // drawer is told how to find the row again when it closes, not which element it was.
  const fileDrawer = createFileDrawer(ctx);
  function openFile(node) {
    fileDrawer.open(node.label, () => [...treeEl.querySelectorAll('.bucket-row')].find(row => row.dataset.id === node.id) ?? null);
  }

  function dispatchHover(detail) {
    ctx.bus.dispatchEvent(new CustomEvent('sw-bucket-hover', { detail }));
  }

  // ── Render helpers ─────────────────────────────────────────────────────────

  // The tier control of a row: a file's or a skill's own tier, a directory's as its files stand together, and for a row that is
  // no scoring object an empty spacer that keeps the names in line.
  function makeControl(node) {
    const control = document.createElement('span');
    control.className = 'bucket-tier';
    if (!node.scorable) {
      control.classList.add('is-none');
      control.setAttribute('aria-hidden', 'true');
      return control;
    }
    if (node.kind === 'dir') {
      const stand = dirTierOf(node, tierOf);
      control.dataset.state = stand;
      const files = stand === 'A' ? 'Every file is at A' : stand === 'N' ? 'Every file is at N' : 'The files are at different tiers';
      control.title = `${files}. Click to score them all ${dirTargetTier(stand)}.`;
    } else {
      const tier = tierOf(node);
      control.dataset.tier = tier;
      control.textContent = tier;
      control.title = `Tier ${tier}: ${TIER_WORDS[node.kind][tier]}. Click for ${nextTier(node.kind, tier)}.`;
    }
    control.setAttribute('aria-label', control.title);
    return control;
  }

  function makeRow(node, maxLeafTokens) {
    const row = document.createElement('div');
    row.className = 'bucket-row';
    if (node.kind === 'dir') row.classList.add('is-dir');
    if (node.kind === 'file') row.classList.add('is-file');
    if (node.indent) {
      row.dataset.indent = String(node.indent);
      row.style.setProperty('--indent', String(node.indent));
      paintIndentGuides(row, node.indent);
    }
    row.dataset.id = node.id;
    row.dataset.tokens = String(node.tokens);
    if (node.lastCallSeq != null) row.dataset.lastCallSeq = String(node.lastCallSeq);
    row.setAttribute('tabindex', '0');
    row.setAttribute('role', 'option');
    // A row stands out only while it holds a tier not yet delivered: the formal tier colours and dims nothing.
    if (node.scorable && node.kind !== 'dir' && state.draft.has(node.label)) row.classList.add('is-pending');

    row.appendChild(makeControl(node));

    // Expand arrow (dirs only) — SVG chevron-right, rotated via CSS
    if (node.kind === 'dir') {
      const expand = document.createElement('span');
      expand.className = 'bucket-expand';
      if (node.collapsed) expand.classList.add('collapsed');
      expand.innerHTML = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M6 4l4 4-4 4"/></svg>';
      row.appendChild(expand);
    }

    // Name + optional count badge
    const nameWrap = document.createElement('span');
    nameWrap.className = 'bucket-name-wrap';
    const nameEl = document.createElement('span');
    nameEl.className = 'bucket-name';
    const nc = nameClass(node);
    if (nc) nameEl.classList.add(nc);
    // Apply churn tier class to path/dir name elements
    if (node.group === 'paths' || (node.kind === 'dir' && node.group === 'paths')) {
      const tier = node.churnTier ?? 'mint';
      if (tier === 'amber') nameEl.classList.add('churn-med');
      else if (tier === 'coral') nameEl.classList.add('churn-high');
    }
    nameEl.textContent = node.displayName;
    nameWrap.appendChild(nameEl);

    if (node.count > 1 && RESIDUAL_KINDS.has(node.kind)) {
      const badge = document.createElement('span');
      badge.className = 'bucket-count';
      badge.textContent = String(node.count);
      nameWrap.appendChild(badge);
    }
    row.appendChild(nameWrap);

    // Right cluster: token reading + mini-bar. The readings are the formal data's, never the draft's.
    const right = document.createElement('span');
    right.className = 'bucket-right';

    const tokEl = document.createElement('span');
    tokEl.className = 'bucket-tokens';
    tokEl.textContent = readingOf(node);
    if (node.kind === 'file') {
      tokEl.title = node.contribution === null
        ? `No baseline is read yet. ${tokenLabel(node.tokens)} attributed to the file.`
        : `${tokenLabel(node.contribution)} counted in the baseline at tier ${node.tier}, of ${tokenLabel(node.tokens)} attributed to the file.`;
    } else if (node.kind === 'skill') {
      tokEl.title = `${tokenLabel(node.tokens)} held by the skill.`;
    }
    right.appendChild(tokEl);

    const barWrap = document.createElement('span');
    barWrap.className = 'bucket-bar-wrap';
    const bar = document.createElement('span');
    bar.className = 'bucket-bar ' + barColorClass(node);
    // sqrt scale: preserves ratio perception while expanding small-value resolution. The width is what the row attributes,
    // whatever the baseline counts of it, and the axis is the largest of those.
    const pct = maxLeafTokens > 0
      ? (Math.sqrt(node.tokens) / Math.sqrt(maxLeafTokens)) * 100
      : 0;
    bar.style.width = `${Math.max(0, Math.min(100, pct)).toFixed(1)}%`;
    // A file or a skill draws what the baseline counts of it as a solid fill within that width; the rows the baseline reads
    // no tier of keep the one solid bar they had.
    if (node.scorable && node.kind !== 'dir') {
      bar.classList.add('is-layered');
      const share = solidShare(node.contribution, node.tokens);
      if (share > 0) {
        const fill = document.createElement('span');
        fill.className = 'bucket-fill';
        fill.style.width = `${(share * 100).toFixed(1)}%`;
        bar.appendChild(fill);
      }
    }
    barWrap.appendChild(bar);
    right.appendChild(barWrap);

    row.appendChild(right);

    // Structured tooltip for path rows (file/dir in paths group)
    if (node.group === 'paths' && node.kind === 'file') {
      const tip = document.createElement('div');
      tip.className = 'sw-bucket-tip';
      // position: fixed — anchored to row side (flip + shift)
      row.addEventListener('mouseenter', () => {
        tip.style.display = 'block';
        const rect = row.getBoundingClientRect();
        const tipH = tip.offsetHeight;
        const tipW = tip.offsetWidth;
        const offset = 8;
        // X: prefer right of row; flip left if overflows viewport
        const spaceRight = window.innerWidth - rect.right;
        if (spaceRight >= tipW + offset) {
          tip.style.left = (rect.right + offset) + 'px';
        } else {
          tip.style.left = (rect.left - tipW - offset) + 'px';
        }
        // Y: vertically centered on row, shifted to stay in viewport
        const rowMid = rect.top + rect.height / 2;
        const idealY = rowMid - tipH / 2;
        tip.style.top = Math.max(8, Math.min(idealY, window.innerHeight - tipH - 8)) + 'px';
      });
      row.addEventListener('mouseleave', () => {
        tip.style.display = 'none';
        tip.style.left = '';
      });
      const rows = [
        ['tier', node.tier],
        ['attributed', tokenLabel(node.tokens)],
        ['total spent', tokenLabel(node.totalSpent ?? node.tokens)],
        ['ops', `${node.readCount ?? 0}R · ${node.editCount ?? 0}E`],
      ];
      if ((node.pureRereads ?? 0) > 0) rows.push(['pure rereads', String(node.pureRereads)]);
      for (const [label, val] of rows) {
        const tr = document.createElement('div');
        tr.className = 'tooltip-row';
        tr.textContent = `${label}: ${val}`;
        tip.appendChild(tr);
      }
      if (node.efficiency != null) {
        const effRow = document.createElement('div');
        effRow.className = 'tooltip-eff';
        const effLabel = document.createElement('span');
        effLabel.textContent = `eff ${Math.round(node.efficiency)}%`;
        const effBar = document.createElement('span');
        effBar.className = 'tooltip-eff-bar';
        const tier = node.churnTier ?? 'mint';
        const effFill = document.createElement('span');
        effFill.className = `tooltip-eff-fill color-${tier}`;
        effFill.style.width = `${Math.max(0, Math.min(100, node.efficiency ?? 0)).toFixed(1)}%`;
        effBar.appendChild(effFill);
        effRow.appendChild(effLabel);
        effRow.appendChild(effBar);
        tip.appendChild(effRow);
      }
      ctx.overlayRoot.appendChild(tip);
      state._bodyTips.push(tip);
    }

    // The uncontrollable 'others' residual stays dim, as it was.
    if (node.kind === 'others') row.style.opacity = '0.5';

    return row;
  }

  function renderNodeTree(nodes, maxLeafTokens, fragment) {
    for (const node of nodes) {
      const row = makeRow(node, maxLeafTokens);
      fragment.appendChild(row);
      if (node.kind === 'dir' && node.children && node.children.length) {
        // Render children; hide them if collapsed
        const childFrag = document.createDocumentFragment();
        renderNodeTree(node.children, maxLeafTokens, childFrag);
        // Wrap children in a container so we can hide them as a unit
        const childWrap = document.createElement('div');
        childWrap.className = 'bucket-dir-children';
        childWrap.dataset.parentId = node.id;
        if (node.collapsed) childWrap.style.display = 'none';
        childWrap.appendChild(childFrag);
        fragment.appendChild(childWrap);
      }
    }
  }

  function render() {
    // The tree is drawn again from scratch on every change, which would drop the focus of the row a key press just changed.
    const focused = treeEl.contains(document.activeElement) ? document.activeElement.closest('.bucket-row')?.dataset.id : null;
    // Clear + rebuild — bucket list can change between polls
    for (const t of state._bodyTips) t.remove();
    state._bodyTips.length = 0;
    treeEl.innerHTML = '';

    const allLeaves = flattenLeaves(state.tree);
    // others + system don't participate in max — their bars are clamped to 100%
    const maxLeafTokens = allLeaves.reduce((m, n) => (n.kind === 'others' || n.kind === 'system') ? m : Math.max(m, n.tokens), 0);

    // ── Group into system / paths / output ──
    const systemNodes = state.tree.filter(n => n.group === 'system');
    const pathNodes = state.tree.filter(n => n.group === 'paths');
    const outputNodes = state.tree.filter(n => n.group === 'output');

    const frag = document.createDocumentFragment();

    function makeSection(label, nodes, isFirst) {
      if (!nodes.length) return;
      if (!isFirst) {
        const sep = document.createElement('hr');
        sep.className = 'bucket-sep';
        frag.appendChild(sep);
      }
      const lbl = document.createElement('div');
      lbl.className = 'section-label';
      if (state.sectionCollapsed[label]) lbl.classList.add('collapsed');
      lbl.dataset.section = label;

      // SVG chevron (IDE-style)
      const chevron = document.createElement('span');
      chevron.className = 'section-chevron';
      chevron.innerHTML = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M6 4l4 4-4 4"/></svg>';
      lbl.appendChild(chevron);

      // Label text
      const displayLabel = label === 'output' ? 'tools' : label;
      lbl.appendChild(document.createTextNode(displayLabel));

      // Token summary (shown when collapsed)
      const sectionTokens = nodes.reduce((s, n) => s + (n.tokens ?? 0), 0);
      const summary = document.createElement('span');
      summary.className = 'section-summary';
      summary.textContent = tokenLabel(sectionTokens);
      lbl.appendChild(summary);

      frag.appendChild(lbl);

      const group = document.createElement('div');
      group.className = 'section-group';
      group.dataset.section = label;
      if (state.sectionCollapsed[label]) group.classList.add('collapsed');
      renderNodeTree(nodes, maxLeafTokens, group);
      frag.appendChild(group);
    }

    makeSection('system', systemNodes, true);
    makeSection('paths', pathNodes, !systemNodes.length);
    makeSection('output', outputNodes, !systemNodes.length && !pathNodes.length);

    treeEl.appendChild(frag);
    if (focused != null) [...treeEl.querySelectorAll('.bucket-row')].find(row => row.dataset.id === focused)?.focus({ preventScroll: true });

    // ── Update donut ──
    const sums = summarize(state.tree, state.bDefault);
    const segs = donutSegments(sums);
    circleSystem.setAttribute('stroke-dasharray', segs.system.dasharray);
    circleSystem.setAttribute('stroke-dashoffset', String(segs.system.dashoffset));
    circleSelected.setAttribute('stroke-dasharray', segs.selected.dasharray);
    circleSelected.setAttribute('stroke-dashoffset', String(segs.selected.dashoffset));
    circleDiscarded.setAttribute('stroke-dasharray', segs.discarded.dasharray);
    circleDiscarded.setAttribute('stroke-dashoffset', String(segs.discarded.dashoffset));

    // ── Update stats ──
    // Without a formal baseline there is nothing to say of what is counted and what is not, and the two stay unsaid.
    statSelectedSpan.textContent = sums.available ? `selected ${tokenLabel(sums.selected)}` : 'selected —';
    statDiscardedSpan.textContent = sums.available ? `discarded ${tokenLabel(sums.discarded)}` : 'discarded —';

    // The draft is what Apply sends, and it is there to be sent or dropped.
    const hasDraft = state.draft.size > 0;
    applyBtn.disabled = !hasDraft;
    discardBtn.hidden = !hasDraft;
  }

  function renderSkeleton() {
    treeEl.innerHTML = '';
    subtitle.textContent = 'loading…';
    statSelectedSpan.textContent = '';
    statDiscardedSpan.textContent = '';

    // Indeterminate donut
    circleSystem.setAttribute('stroke-dasharray', '26 62');
    circleSystem.setAttribute('stroke-dashoffset', '0');
    circleSelected.setAttribute('stroke-dasharray', '0 88');
    circleSelected.setAttribute('stroke-dashoffset', '0');
    circleDiscarded.setAttribute('stroke-dasharray', '0 88');
    circleDiscarded.setAttribute('stroke-dashoffset', '0');

    // Shimmer stat bars
    const statsShimmer = document.createDocumentFragment();
    [82, 70].forEach(w => {
      const s = document.createElement('span');
      s.className = 'skel';
      s.style.cssText = `width:${w}px;height:10px;display:block;margin-bottom:3px;`;
      statsShimmer.appendChild(s);
    });
    headerStats.innerHTML = '';
    headerStats.appendChild(statsShimmer);

    // Skeleton rows — preserve structural orientation
    const skelGroups = [
      { label: 'system', rows: [
        { widths: [130], hasIcon: true },
        { widths: [112], hasIcon: true },
        { widths: [80], hasIcon: true },
      ]},
      { label: 'paths', rows: [
        { widths: [118], hasExpand: true },
        { widths: [90], indent: 1 },
        { widths: [110], indent: 1 },
        { widths: [148] },
        { widths: [60], hasExpand: true },
        { widths: [94], indent: 1 },
        { widths: [78], indent: 1 },
        { widths: [162] },
      ]},
      { label: 'tools', rows: [
        { widths: [46], hasExpand: true },
        { widths: [40] },
        { widths: [58] },
      ]},
    ];

    const frag = document.createDocumentFragment();
    let firstGroup = true;
    for (const grp of skelGroups) {
      if (!firstGroup) {
        const sep = document.createElement('hr');
        sep.className = 'bucket-sep';
        frag.appendChild(sep);
      }
      firstGroup = false;

      const lbl = document.createElement('div');
      lbl.className = 'section-label skel-label';
      lbl.textContent = grp.label;
      frag.appendChild(lbl);

      for (const rowDef of grp.rows) {
        const rowEl = document.createElement('div');
        rowEl.className = 'skel-row' + (rowDef.indent ? ` indent-${rowDef.indent}` : '');

        const cbSkel = document.createElement('span');
        cbSkel.className = 'skel skel-cb';
        rowEl.appendChild(cbSkel);

        if (rowDef.hasIcon) {
          const iconSkel = document.createElement('span');
          iconSkel.className = 'skel skel-icon';
          rowEl.appendChild(iconSkel);
        }
        if (rowDef.hasExpand) {
          const expandSkel = document.createElement('span');
          expandSkel.className = 'skel skel-expand';
          rowEl.appendChild(expandSkel);
        }

        const nameSkel = document.createElement('span');
        nameSkel.className = 'skel skel-name';
        nameSkel.style.maxWidth = `${rowDef.widths[0]}px`;
        rowEl.appendChild(nameSkel);

        const rightDiv = document.createElement('div');
        rightDiv.className = 'bucket-right';
        const tokSkel = document.createElement('span');
        tokSkel.className = 'skel skel-tokens';
        const barSkel = document.createElement('span');
        barSkel.className = 'skel skel-barwrap';
        rightDiv.appendChild(tokSkel);
        rightDiv.appendChild(barSkel);
        rowEl.appendChild(rightDiv);

        frag.appendChild(rowEl);
      }
    }
    treeEl.appendChild(frag);

  }

  function updateSyncState() {
    const transport = ctx?.transport;
    const bs = transport?.bucketState ?? {};
    const isFetching = bs.isFetching ?? false;
    const consecutiveFailures = bs.consecutiveFailures ?? 0;
    const lastSuccessAt = bs.lastSuccessAt ?? null;

    clearStaleInterval();

    // Reset styles first
    sweepTrack.style.display = 'none';
    statusBar.style.display = 'none';
    statusBar.innerHTML = '';
    card.removeAttribute('data-state');
    donutWrap.classList.remove('donut-syncing');

    if (!state.lastGoodBucketData) return; // skeleton — no sync state

    if (isFetching) {
      // State 2a: syncing
      card.dataset.state = 'syncing';
      sweepTrack.style.display = '';
      donutWrap.classList.add('donut-syncing');
      statusBar.style.display = '';
      const chip = document.createElement('span');
      chip.className = 'status-chip chip-syncing';
      chip.setAttribute('role', 'status');
      chip.setAttribute('aria-live', 'polite');
      chip.setAttribute('aria-label', 'Syncing bucket data');
      const dot = document.createElement('span');
      dot.className = 'status-dot';
      dot.setAttribute('aria-hidden', 'true');
      chip.appendChild(dot);
      chip.appendChild(document.createTextNode(' syncing…'));
      statusBar.appendChild(chip);
    } else if (consecutiveFailures >= 1 && lastSuccessAt) {
      // State 2b: stale
      card.dataset.state = 'stale';
      statusBar.style.display = '';
      const chip = document.createElement('span');
      chip.className = 'status-chip chip-stale';
      chip.setAttribute('role', 'status');
      chip.setAttribute('aria-live', 'polite');

      const dot = document.createElement('span');
      dot.className = 'status-dot';
      dot.setAttribute('aria-hidden', 'true');
      chip.appendChild(dot);

      const chipText = document.createTextNode('');
      chip.appendChild(chipText);

      function updateStaleText() {
        const elapsed = Math.round((Date.now() - lastSuccessAt) / 1000);
        chipText.textContent = ` last updated ${elapsed}s ago · retrying`;
        chip.setAttribute('aria-label', `Data may be stale — last updated ${elapsed} seconds ago, retrying`);
      }
      updateStaleText();
      staleInterval = setInterval(updateStaleText, 1000);

      statusBar.appendChild(chip);
    }
  }

  // ── update(snapshot) ──────────────────────────────────────────────────────
  function update(snapshot) {
    // 1. Last-good preservation + 3-state UX
    let bd = snapshot?.bucketData;
    if (!bd) bd = state.lastGoodBucketData;
    if (!bd) {
      // Restore stats area to shimmer form if we had replaced it
      if (!headerStats.querySelector('.stat-selected')) {
        // Stats area was replaced by skeleton shimmer; restore structure
        headerStats.innerHTML = '';
        headerStats.appendChild(statSelectedEl);
        headerStats.appendChild(statDiscardedEl);
      }
      renderSkeleton();
      return;
    }

    // First successful bucket data — write-once
    if (!state.lastGoodBucketData) {
      // Gate: keep skeleton until actual token data arrives.
      if ((bd.totalB ?? 0) <= 0 && (bd.dead ?? 0) <= 0) {
        subtitle.textContent = 'connected · awaiting data';
        return;
      }
      state.lastGoodBucketData = bd;
      subtitle.textContent = SUBTITLE;
      // Restore stats area
      headerStats.innerHTML = '';
      headerStats.appendChild(statSelectedEl);
      headerStats.appendChild(statDiscardedEl);
    } else if (bd !== state.lastGoodBucketData) {
      state.lastGoodBucketData = bd;
    }

    // 2. Segment or session change GC: a draft is of one segment of one session.
    const currentSegment = snapshot?.status?.segment ?? bd.segment ?? null;
    const currentSession = bd.session_id ?? null;
    if (currentSegment !== state.prevSegment || currentSession !== state.prevSession) {
      state.draft.clear();
      state.collapsedOverrides.clear();
      state.prevSegment = currentSegment;
      state.prevSession = currentSession;
      dispatchPreview(true); // clear ghost
    }

    // 4. Build tree. The formal baseline is the data's own, the fixed item included.
    state.tree = buildTree(bd);
    state.bDefault = bd.bDefault ?? 0;

    // 6. Collapse reapply
    for (const dirNode of flattenDirs(state.tree)) {
      if (state.collapsedOverrides.has(dirNode.id)) {
        dirNode.collapsed = state.collapsedOverrides.get(dirNode.id);
      }
    }

    // 7. Draft GC: a key the data no longer holds, or the formal tier of which is now the one drafted, is no change to deliver.
    const formalTiers = new Map(flattenLeaves(state.tree).filter(n => n.scorable).map(n => [n.label, n.tier]));
    for (const [key, tier] of state.draft) {
      if (formalTiers.get(key) === undefined || formalTiers.get(key) === tier) state.draft.delete(key);
    }
    const liveDirIds = new Set(flattenDirs(state.tree).map(n => n.id));
    for (const k of state.collapsedOverrides.keys()) {
      if (!liveDirIds.has(k)) state.collapsedOverrides.delete(k);
    }

    // 8. Render tree + donut + stats + footer (hover restored after if still active)
    render();

    // 8b. Restore hover if a row was hovered before re-render
    if (_hoveredNodeId) {
      const node = findNodeById(state.tree, _hoveredNodeId);
      if (node && node.lastCallSeq != null) {
        const touchSeqs = node.touchSeqs ?? null;
        const tier = node.churnTier ?? 'mint';
        const group = node.group ?? 'paths';
        const name = node.displayName ?? node.name ?? '';
        dispatchHover({ lastCallSeq: Number(node.lastCallSeq), name, touchSeqs, tier, group });
      } else {
        _hoveredNodeId = null;
        dispatchHover(null);
      }
    }

    // 9b. Update sync state chip/sweep
    updateSyncState();

    // 10. The ghost stands for the draft. An empty draft is a withdrawal, including when step 7's own collection emptied
    // it, and the publisher is silent when there is nothing published to withdraw.
    dispatchPreview();
  }

  // ── refreshDerived: update visuals after a selection change ──────────────
  function refreshDerived() {
    render();
    dispatchPreview();
  }


  // ── Scoring ────────────────────────────────────────────────────────────────

  // A click or a Space on a row takes its resource to the next tier, or every file under a directory to the one tier the
  // directory's standing calls for. The rows are the formal data, so only the draft moves.
  function scoreNode(node) {
    if (!node.scorable) return;
    if (node.kind === 'dir') {
      const target = dirTargetTier(dirTierOf(node, tierOf));
      for (const leaf of flattenLeaves(node.children)) setDraft(leaf, target);
    } else {
      setDraft(node, nextTier(node.kind, tierOf(node)));
    }
    refreshDerived();
  }

  function toggleFold(node, row) {
    node.collapsed = !node.collapsed;
    state.collapsedOverrides.set(node.id, node.collapsed);

    // Toggle visibility of children container
    const childrenContainer = row.nextElementSibling;
    if (childrenContainer?.classList.contains('bucket-dir-children')) {
      childrenContainer.style.display = node.collapsed ? 'none' : '';
    }
    // Toggle expand glyph class
    const expand = row.querySelector('.bucket-expand');
    if (expand) expand.classList.toggle('collapsed', node.collapsed);
  }

  // The control scores, the rest of a row acts as it always did: a directory folds, a file opens its drawer.
  treeEl.addEventListener('click', (e) => {
    const row = e.target.closest('.bucket-row');
    if (!row) return;
    const node = findNodeById(state.tree, row.dataset.id);
    if (!node) return;
    if (e.target.closest('.bucket-tier')) { scoreNode(node); return; }
    if (node.kind === 'file') { openFile(node); return; }
    if (node.kind === 'dir') toggleFold(node, row);
  });

  // ── Section-level fold (click section label) ───────────────────────────────
  treeEl.addEventListener('click', (e) => {
    const lbl = e.target.closest('.section-label');
    if (!lbl) return;
    const section = lbl.dataset.section;
    if (!section) return;
    state.sectionCollapsed[section] = !state.sectionCollapsed[section];
    lbl.classList.toggle('collapsed', state.sectionCollapsed[section]);
    const group = lbl.nextElementSibling;
    if (group?.classList.contains('section-group')) {
      group.classList.toggle('collapsed', state.sectionCollapsed[section]);
    }
  });

  // ── Apply ─────────────────────────────────────────────────────────────────
  // Only what the draft really changes goes out, and only here. A refusal is no success: the draft stays as it was, the user is told,
  // and nothing of it is sent again in another shape. What Apply changed shows when the data next arrives.
  let _applyNoticeTimeout = null;
  applyBtn.addEventListener('click', async () => {
    if (applyBtn.disabled) return;
    const scores = scoresOf(state.tree, state.draft);
    const session = state.prevSession;
    applyBtn.disabled = true;
    applyBtn.textContent = 'Applying…';
    let applied = false;
    try {
      const res = await ctx.request('/api/user-overrides', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ scores, ...(session !== null && { session_id: session }) }),
      });
      applied = res.ok;
    } catch (e) {
      console.error('[score apply]', e);
    }
    if (!applied) {
      showApplyNotice('Scores were not applied');
    } else if (session === state.prevSession) {
      // A success that comes after the panel has left the session says nothing of the draft it holds now.
      state.draft.clear();
      dispatchPreview(true);
    }
    applyBtn.textContent = 'Apply';
    render();
  });

  function showApplyNotice(msg) {
    if (_applyNoticeTimeout) clearTimeout(_applyNoticeTimeout);
    let notice = footer.querySelector('.bucket-apply-notice');
    if (!notice) {
      notice = document.createElement('span');
      notice.className = 'bucket-apply-notice';
      footer.insertBefore(notice, footer.firstChild);
    }
    notice.textContent = msg;
    notice.style.display = '';
    _applyNoticeTimeout = setTimeout(() => {
      notice.style.display = 'none';
      _applyNoticeTimeout = null;
    }, 4000);
  }

  // ── Discard ────────────────────────────────────────────────────────────────
  // The draft goes and its preview with it; nothing is written and no formal reading moves.
  discardBtn.addEventListener('click', () => {
    state.draft.clear();
    render();
    dispatchPreview(true);
  });

  // ── Hover linkage ──────────────────────────────────────────────────────────
  treeEl.addEventListener('mouseover', (e) => {
    const row = e.target.closest('.bucket-row');
    if (!row) return;
    // Guard: if we're moving between child elements of the same row, ignore
    if (row.contains(e.relatedTarget)) return;
    const lastCallSeq = row.dataset.lastCallSeq;
    if (lastCallSeq != null) {
      const name = row.querySelector('.bucket-name')?.textContent || '';
      const id = row.dataset.id;
      const node = findNodeById(state.tree, id);
      const touchSeqs = node?.touchSeqs ?? null;
      const tier = node?.churnTier ?? 'mint';
      const group = node?.group ?? 'paths';
      _hoveredNodeId = id;
      dispatchHover({ lastCallSeq: Number(lastCallSeq), name, touchSeqs, tier, group });
    }
  });

  treeEl.addEventListener('mouseout', (e) => {
    const row = e.target.closest('.bucket-row');
    if (!row) return;
    // Guard: if we're moving to a child element of the same row, ignore
    if (row.contains(e.relatedTarget)) return;
    _hoveredNodeId = null;
    dispatchHover({ lastCallSeq: null });
  });

  // ── Keyboard a11y ──────────────────────────────────────────────────────────
  // Space scores the row; Enter opens a file's drawer and folds a directory, as a click on the rest of the row does.
  treeEl.addEventListener('keydown', (e) => {
    if (e.key !== ' ' && e.key !== 'Enter') return;
    const row = e.target.closest('.bucket-row');
    if (!row) return;
    const node = findNodeById(state.tree, row.dataset.id);
    if (!node) return;
    if (e.key === ' ') {
      if (!node.scorable) return;
      e.preventDefault();
      scoreNode(node);
      return;
    }
    if (node.kind === 'file') { e.preventDefault(); openFile(node); return; }
    if (node.kind === 'dir') { e.preventDefault(); toggleFold(node, row); }
  });

  // ── destroy() ─────────────────────────────────────────────────────────────
  function destroy() {
    clearStaleInterval();
    if (_applyNoticeTimeout) { clearTimeout(_applyNoticeTimeout); _applyNoticeTimeout = null; }
    for (const t of state._bodyTips) t.remove();
    state._bodyTips.length = 0;
    if (unsubBucketState) unsubBucketState();
    dispatchHover(null);
    dispatchPreview(true);
    fileDrawer.destroy();
    card.remove();
  }

  // Subscribe to bucket-state changes for reactive sync chip updates
  const unsubBucketState = ctx?.transport?.onBucketState?.(() => {
    if (state.lastGoodBucketData) updateSyncState();
  });

  // Render skeleton on mount (before first update)
  renderSkeleton();

  return { update, destroy };
}
