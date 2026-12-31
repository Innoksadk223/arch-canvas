/**
 * 多选批量操作纯函数（无 DOM / 无 React 依赖，可单测）
 *
 * 负责把「选中若干张卡片」翻译成新的节点数组或坐标表，供 store 单次 mutateDoc / pushPast 使用：
 *   - 批量改色：默认 + 6 种低饱和色（移除 / 覆盖隐藏标记 #颜色:<色名>）
 *   - 批量改形态：6 种形态（写回 / 覆盖隐藏标记 #形态:<形态>）
 *   - 批量对齐 / 均匀整理：左对齐、顶对齐、沿当前排版方向等距分布
 */
import { CARD_COLOR_OPTIONS, CARD_FORMS, setCardColor, setFormMarker } from './cardTypes.js';
import { rectForNode } from './nodePlacement.js';
import { resolveCardOverlaps } from './cardRepulsion.js';

function sameTagList(a, b) {
  const x = Array.isArray(a) ? a : [];
  const y = Array.isArray(b) ? b : [];
  return x.length === y.length && x.every((t, i) => t === y[i]);
}

/** 批量更新选中节点的标签：仅对净变化的节点生成新对象，均无变化时返回原数组引用 */
function planTagUpdate(nodes, ids, computeTags) {
  const list = Array.isArray(nodes) ? nodes : [];
  const idSet = new Set(Array.isArray(ids) ? ids : []);
  let changed = false;
  const nextNodes = list.map((n) => {
    if (!idSet.has(n.id)) return n;
    const tags = Array.isArray(n.tags) ? n.tags : [];
    const nextTags = computeTags(tags);
    if (sameTagList(tags, nextTags)) return n;
    changed = true;
    return { ...n, tags: nextTags };
  });
  return { nodes: changed ? nextNodes : list, changed };
}

/**
 * 批量改色（节点级纯函数）
 * @param {Array<object>} nodes 当前全部节点
 * @param {string[]} ids 选中节点 id（其余节点原样保留）
 * @param {string|null} color 颜色 key（pine/mist/apricot/plum/clay/slate）或 'default'/'auto'/null 移除颜色
 * @returns {{ nodes: Array<object>, changed: boolean }}
 */
export function planBatchNodeColor(nodes, ids, color) {
  const list = Array.isArray(nodes) ? nodes : [];
  const target = color === 'default' || color === 'auto' ? null : color || null;
  if (target && !CARD_COLOR_OPTIONS.some((o) => o.key === target)) {
    return { nodes: list, changed: false };
  }
  return planTagUpdate(list, ids, (tags) => setCardColor(tags, target));
}

/**
 * 批量改形态（节点级纯函数）
 * @param {Array<object>} nodes 当前全部节点
 * @param {string[]} ids 选中节点 id
 * @param {string|null} form general/task/decision/question/points/compare/horizontal 或 'auto'/null 移除形态标记
 * @returns {{ nodes: Array<object>, changed: boolean }}
 */
export function planBatchNodeForm(nodes, ids, form) {
  const list = Array.isArray(nodes) ? nodes : [];
  const marker = form === 'auto' || form == null ? null : form;
  if (marker && !CARD_FORMS.includes(marker) && marker !== 'horizontal') {
    return { nodes: list, changed: false };
  }
  return planTagUpdate(list, ids, (tags) => setFormMarker(tags, marker));
}

/**
 * 批量对齐 / 均匀整理（坐标级纯函数）
 *
 * - left：整组卡片左边对齐到最左卡片 x，y 不变
 * - top：整组卡片顶端对齐到最上卡片 y，x 不变
 * - distribute：沿当前排版方向（LR 沿 x / TB 沿 y）把卡片等距分布，保持起止边界与交叉轴坐标不变
 *
 * @param {object} args
 * @param {string[]} args.ids 选中节点 id（至少 2 张）
 * @param {Record<string,{x:number,y:number}>} args.positions 当前坐标表
 * @param {Record<string,{width:number,height:number}>} [args.sizes] 节点真实/估算尺寸
 * @param {'left'|'top'|'distribute'} args.mode
 * @param {'LR'|'TB'} [args.direction] 当前排版方向（仅 distribute 使用）
 * @param {number} [args.overlapGap=0] 对齐后若大于 0，则经磁斥求解保证卡片净距 >= overlapGap
 * @returns {{ positions: Record<string,{x:number,y:number}>, changedIds: string[] } | null}
 */
export function computeBatchAlignment({ ids, positions, sizes = {}, mode, direction = 'LR', overlapGap = 0 } = {}) {
  const valid = Array.isArray(ids) ? ids : [];
  if (valid.length < 2) return null;
  const srcPositions = positions && typeof positions === 'object' ? positions : {};
  const rects = [];
  for (const id of valid) {
    const r = rectForNode(id, srcPositions, sizes);
    if (r) rects.push(r);
  }
  if (rects.length < 2) return null;
  const next = { ...srcPositions };

  if (mode === 'left') {
    const minX = Math.min(...rects.map((r) => r.x));
    const x = Math.round(minX * 100) / 100;
    for (const r of rects) next[r.id] = { x, y: next[r.id].y };
  } else if (mode === 'top') {
    const minY = Math.min(...rects.map((r) => r.y));
    const y = Math.round(minY * 100) / 100;
    for (const r of rects) next[r.id] = { x: next[r.id].x, y };
  } else if (mode === 'distribute') {
    const axis = direction === 'TB' ? 'y' : 'x';
    const sizeKey = axis === 'y' ? 'height' : 'width';
    const sorted = rects.slice().sort((a, b) => {
      if (Math.abs(a[axis] - b[axis]) > 0.01) return a[axis] - b[axis];
      const crossA = axis === 'x' ? a.y : a.x;
      const crossB = axis === 'x' ? b.y : b.x;
      if (Math.abs(crossA - crossB) > 0.01) return crossA - crossB;
      return a.id < b.id ? -1 : 1;
    });
    const start = Math.min(...sorted.map((r) => r[axis]));
    const end = Math.max(...sorted.map((r) => r[axis] + r[sizeKey]));
    const total = sorted.reduce((sum, r) => sum + r[sizeKey], 0);
    const rawGap = (end - start - total) / (sorted.length - 1);
    const gap = Number.isFinite(rawGap) && rawGap > 0 ? rawGap : 0;
    let cursor = start;
    for (const r of sorted) {
      const coord = Math.round(cursor * 100) / 100;
      if (axis === 'x') next[r.id] = { x: coord, y: next[r.id].y };
      else next[r.id] = { x: next[r.id].x, y: coord };
      cursor += r[sizeKey] + gap;
    }
  } else {
    return null;
  }

  const alignedChanged = [];
  for (const r of rects) {
    const old = srcPositions[r.id];
    const np = next[r.id];
    if (!old || Math.abs(old.x - np.x) > 0.01 || Math.abs(old.y - np.y) > 0.01) alignedChanged.push(r.id);
  }
  // 对齐/分布可能把卡片叠在一起：调用方要求 overlapGap > 0 时经磁斥求解推开，保证真实重叠为零；
  // 未指定时保持纯对齐结果（兼容既有单测与几何语义）
  const gap = Number.isFinite(overlapGap) && overlapGap > 0 ? overlapGap : 0;
  const resolved = gap > 0 ? resolveCardOverlaps(next, sizes, { gap, maxIterations: 400 }) || {} : null;
  const finalPositions = resolved && resolved.positions ? resolved.positions : next;
  const candidates = new Set([
    ...alignedChanged,
    ...(resolved && Array.isArray(resolved.movedIds) ? resolved.movedIds : []),
  ]);
  const changedIds = [];
  for (const id of candidates) {
    const old = srcPositions[id];
    const np = finalPositions[id];
    if (!np) continue;
    if (!old || Math.abs(old.x - np.x) > 0.01 || Math.abs(old.y - np.y) > 0.01) changedIds.push(id);
  }
  return { positions: finalPositions, changedIds };
}
