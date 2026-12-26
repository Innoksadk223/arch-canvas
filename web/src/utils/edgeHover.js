import { useSyncExternalStore } from 'react';

// 全画布共享的「当前悬停连线」。
// 连线路径在 <svg> 的 .react-flow__edge 分组里，而关系标签经 EdgeLabelRenderer
// 渲染到顶层浮层，两者不在同一 DOM 子树，纯 CSS :hover 没法互相点亮；
// 用这个极小的外部 store 做桥：Canvas 的边悬停回调与 ArchEdge 的胶囊指针事件都写它，
// 每条 ArchEdge 用 useSyncExternalStore 订阅，只重渲染连线层，不惊动画布其余部分。
let hoveredEdgeId = null;
const listeners = new Set();

function emit() {
  for (const fn of listeners) fn();
}

export function getHoveredEdgeId() {
  return hoveredEdgeId;
}

export function setHoveredEdgeId(id) {
  if (hoveredEdgeId === id) return;
  hoveredEdgeId = id;
  emit();
}

/** 仅当当前悬停的仍是这条边时才清空，避免离开旧边时误清掉刚进入的新边 */
export function clearHoveredEdgeId(id) {
  if (id != null && hoveredEdgeId !== id) return;
  if (hoveredEdgeId === null) return;
  hoveredEdgeId = null;
  emit();
}

function subscribeEdgeHover(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useHoveredEdgeId() {
  return useSyncExternalStore(subscribeEdgeHover, getHoveredEdgeId, getHoveredEdgeId);
}
