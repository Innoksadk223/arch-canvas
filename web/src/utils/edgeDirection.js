/**
 * 连线方向纯函数（可在 Node 单测中直接运行，不依赖 Vite 别名）：
 * 切换方向与一键反转，供 store 与单测共用。
 */
import { makeEdgeId, normalizeEdgeDirection } from '../../../shared/dsl.mjs';

/** 切换一条连线的方向（forward 省略字段），返回新边表与是否变化 */
export function setEdgeDirectionInList(edges, edgeId, direction) {
  const list = Array.isArray(edges) ? edges : [];
  const nextDir = normalizeEdgeDirection(direction);
  let changed = false;
  const next = list.map((e) => {
    if (!e || e.id !== edgeId) return e;
    const curDir = normalizeEdgeDirection(e.direction);
    if (curDir === nextDir) return e;
    changed = true;
    const copy = { ...e };
    if (nextDir === 'forward') delete copy.direction;
    else copy.direction = nextDir;
    return copy;
  });
  return { edges: changed ? next : list, changed };
}

/**
 * 反转一条单向连线（端点对调，id 更新）。
 * 双向/无向不可反转；若反向边已存在则拒绝覆盖。
 */
export function reverseEdgeInList(edges, edgeId) {
  const list = Array.isArray(edges) ? edges : [];
  const edge = list.find((e) => e && e.id === edgeId);
  if (!edge) return { ok: false, reason: 'missing' };
  if (normalizeEdgeDirection(edge.direction) !== 'forward') return { ok: false, reason: 'not-forward' };
  const source = edge.target;
  const target = edge.source;
  const newId = makeEdgeId(source, target);
  if (list.some((e) => e && e.id === newId)) {
    return { ok: false, reason: 'duplicate', source, target, newId };
  }
  const next = list.map((e) =>
    e && e.id === edgeId ? { id: newId, source, target, label: e.label ?? '' } : e,
  );
  return { ok: true, edges: next, oldId: edgeId, newId, source, target };
}
