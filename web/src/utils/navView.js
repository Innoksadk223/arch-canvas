import { useSyncExternalStore } from 'react';
import { focusNeighborhood } from './boardNavigation.js';

/**
 * 导航视图态（纯视图，不写入 .arch.md / .layout.json / 撤销栈）：
 * - localFocus: 局部聚焦中心 { centerId } | null
 * - searchHit: 搜索定位后的短暂高亮 { type, id, nonce } | null
 * - hoveredNodeId: 当前悬停卡片 id（用于减弱动态下的静态强调与脉冲调度）
 * - searchOpen: 搜索面板是否展开（聚焦条避让）
 * - minimapOpen: 缩略导航是否展开（默认收起）
 *
 * 所有订阅通过 useSyncExternalStore 暴露；slice 引用只在变化时替换。
 */

const state = {
  localFocus: null,
  searchHit: null,
  hoveredNodeId: null,
  searchOpen: false,
  minimapOpen: false,
};

const listeners = new Set();
let searchHitTimer = null;
let searchHitSeq = 0;

function emit() {
  for (const fn of listeners) fn();
}

function subscribe(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function useSlice(key) {
  return useSyncExternalStore(
    subscribe,
    () => state[key],
    () => state[key],
  );
}

export function getLocalFocus() {
  return state.localFocus;
}

export function setLocalFocusCenter(centerId) {
  const id = centerId ? String(centerId) : '';
  if (!id) {
    clearLocalFocus();
    return;
  }
  if (state.localFocus && state.localFocus.centerId === id) return;
  state.localFocus = { centerId: id };
  emit();
}

export function clearLocalFocus() {
  if (state.localFocus === null) return;
  state.localFocus = null;
  emit();
}

export function useLocalFocus() {
  return useSlice('localFocus');
}

export function getSearchHit() {
  return state.searchHit;
}

/** 给搜索命中的节点/连线一个短暂视觉提示（毫秒后自动清除） */
export function setSearchHighlight(type, id, duration = 1500) {
  const kind = type === 'edge' ? 'edge' : 'node';
  const targetId = String(id ?? '');
  if (!targetId) return;
  if (searchHitTimer) {
    clearTimeout(searchHitTimer);
    searchHitTimer = null;
  }
  const nonce = ++searchHitSeq;
  state.searchHit = { type: kind, id: targetId, nonce };
  emit();
  searchHitTimer = setTimeout(() => {
    searchHitTimer = null;
    if (state.searchHit && state.searchHit.nonce === nonce) {
      state.searchHit = null;
      emit();
    }
  }, Math.max(300, duration));
}

export function clearSearchHighlight() {
  if (searchHitTimer) {
    clearTimeout(searchHitTimer);
    searchHitTimer = null;
  }
  if (state.searchHit === null) return;
  state.searchHit = null;
  emit();
}

export function useSearchHit() {
  return useSlice('searchHit');
}

export function getHoveredNodeId() {
  return state.hoveredNodeId;
}

export function setHoveredNodeId(nodeId) {
  const next = nodeId ? String(nodeId) : null;
  if (state.hoveredNodeId === next) return;
  state.hoveredNodeId = next;
  emit();
}

export function useHoveredNodeId() {
  return useSlice('hoveredNodeId');
}

export function setSearchOpen(open) {
  const next = Boolean(open);
  if (state.searchOpen === next) return;
  state.searchOpen = next;
  emit();
}

export function useSearchOpen() {
  return useSlice('searchOpen');
}

export function setMinimapOpen(open) {
  const next = Boolean(open);
  if (state.minimapOpen === next) return;
  state.minimapOpen = next;
  emit();
}

export function toggleMinimapOpen() {
  setMinimapOpen(!state.minimapOpen);
}

export function useMinimapOpen() {
  return useSlice('minimapOpen');
}

/* ---------- 局部聚焦范围（调用 Foxtrot 的 focusNeighborhood 并做容错归一化） ---------- */

function toIdList(value) {
  if (!value) return [];
  const raw = value instanceof Set ? [...value] : Array.isArray(value) ? value : [];
  const out = [];
  for (const item of raw) {
    let id = item;
    if (item && typeof item === 'object') {
      id = item.id ?? item.nodeId ?? item.edgeId ?? item.target ?? item.source ?? null;
    }
    if (id == null || id === '') continue;
    const text = String(id);
    if (!out.includes(text)) out.push(text);
  }
  return out;
}

function toStatNumber(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.max(0, value);
  if (Array.isArray(value)) return value.length;
  if (value instanceof Set) return value.size;
  if (typeof value === 'string' && /^\d+$/.test(value)) return Number(value);
  return 0;
}

function edgeDirection(e) {
  return e && (e.direction === 'both' || e.direction === 'none') ? e.direction : 'forward';
}

/** 按连线方向（相对中心）归类：上游 / 下游 / 无向（双向与无向归入无向语义） */
function classifyEdge(e, centerId) {
  const dir = edgeDirection(e);
  if (dir !== 'forward') return 'undirected';
  return e.target === centerId ? 'upstream' : 'downstream';
}

function deriveStats(incidentEdges, centerId) {
  const seen = { upstream: new Set(), downstream: new Set(), undirected: new Set() };
  for (const e of incidentEdges) {
    const other = e.source === centerId ? e.target : e.source;
    const role = classifyEdge(e, centerId);
    seen[role].add(other);
  }
  return {
    upstream: seen.upstream.size,
    downstream: seen.downstream.size,
    undirected: seen.undirected.size,
  };
}

/**
 * 计算局部聚焦范围；中心不存在时返回 null。
 * 使用 focusNeighborhood(doc, nodeId) 的结果作为范围依据：
 *  - nodeIds / edgeIds 决定「保持清晰」范围；
 *  - upstream / downstream / undirected 的统计优先采用其返回值；
 *  - 角色（center/upstream/downstream/undirected）用于轻微语义区分。
 */
export function computeFocusScope(doc, centerId) {
  if (!doc || !centerId) return null;
  const nodes = Array.isArray(doc.nodes) ? doc.nodes : [];
  if (!nodes.some((n) => n.id === centerId)) return null;
  const edges = Array.isArray(doc.edges) ? doc.edges : [];
  let raw = null;
  try {
    raw = focusNeighborhood(doc, centerId);
  } catch {
    raw = null;
  }
  const rawObj = raw && typeof raw === 'object' ? raw : {};
  const incidentEdges = edges.filter((e) => e && (e.source === centerId || e.target === centerId));

  const nodeIds = new Set(toIdList(rawObj.nodeIds));
  nodeIds.add(centerId);
  const edgeIds = new Set(toIdList(rawObj.edgeIds));
  if (!edgeIds.size) {
    for (const e of incidentEdges) if (e && e.id != null) edgeIds.add(String(e.id));
  }
  if (nodeIds.size <= 1) {
    for (const e of incidentEdges) {
      if (e.source === centerId && e.target) nodeIds.add(String(e.target));
      if (e.target === centerId && e.source) nodeIds.add(String(e.source));
    }
  }
  // nodeIds 若只含邻接点而未含中心，已补中心；edgeIds 只保留实际存在的连线
  const existingEdgeIds = new Set(edges.map((e) => String(e.id)));
  for (const id of [...edgeIds]) if (!existingEdgeIds.has(id)) edgeIds.delete(id);

  const hasRawGroups = ['upstream', 'downstream', 'undirected'].some((k) => rawObj[k] !== undefined);
  const stats = hasRawGroups
    ? {
        upstream: toStatNumber(rawObj.upstream),
        downstream: toStatNumber(rawObj.downstream),
        undirected: toStatNumber(rawObj.undirected),
      }
    : deriveStats(incidentEdges, centerId);

  const nodeRoles = {};
  const edgeRoles = {};
  for (const e of incidentEdges) {
    if (!e || e.id == null) continue;
    const role = classifyEdge(e, centerId);
    edgeRoles[String(e.id)] = role;
    const other = e.source === centerId ? e.target : e.source;
    if (!other || other === centerId) continue;
    if (!nodeRoles[other] || role !== 'undirected') nodeRoles[other] = role;
  }
  nodeRoles[centerId] = 'center';

  return {
    centerId,
    nodeIds,
    edgeIds,
    stats,
    nodeRoles,
    edgeRoles,
  };
}

/** 切换/进入局部聚焦（组件调用；中心无效时自动清空） */
export function requestLocalFocus(doc, nodeId) {
  if (!doc || !nodeId) return;
  if (!Array.isArray(doc.nodes) || !doc.nodes.some((n) => n.id === nodeId)) {
    clearLocalFocus();
    return;
  }
  setLocalFocusCenter(nodeId);
}

export function toggleLocalFocus(doc, nodeId) {
  const cur = state.localFocus;
  if (cur && cur.centerId === nodeId) {
    clearLocalFocus();
    return;
  }
  requestLocalFocus(doc, nodeId);
}
