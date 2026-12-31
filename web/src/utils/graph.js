/** 画布图数据工具：节点 ID、坐标兜底、尺寸感知的 dagre 自动排版与位置冲突避让 */
import dagre from 'dagre';
import { refineTidyLayout } from './tidyLayout.js';
import { makeEdgeId, sanitizeNodeId } from '../../../shared/dsl.mjs';
import { NODE_WIDTH_STD, NODE_HEIGHT_EST, estimateNodeSize, nodeSizesMap } from './cardTypes.js';

/** 与 CSS 里的 --node-width / 预估高度保持一致（用于自动排版估算；覆盖 6 种卡片形态） */
export const NODE_W = NODE_WIDTH_STD;
export const NODE_H = NODE_HEIGHT_EST;

export { estimateNodeSize, nodeSizesMap };

function sizeOf(sizes, id) {
  const s = sizes && sizes[id];
  if (s && Number.isFinite(s.width) && Number.isFinite(s.height)) return s;
  return { width: NODE_W, height: NODE_H };
}

export const DEFAULT_DIR = 'LR';

export function isFinitePos(p) {
  return Boolean(p && typeof p.x === 'number' && typeof p.y === 'number' && Number.isFinite(p.x) && Number.isFinite(p.y));
}

export function clonePositions(positions) {
  const out = {};
  if (!positions || typeof positions !== 'object') return out;
  for (const [id, p] of Object.entries(positions)) {
    if (isFinitePos(p)) out[id] = { x: Math.round(p.x), y: Math.round(p.y) };
  }
  return out;
}

export function cloneNodes(nodes) {
  return (Array.isArray(nodes) ? nodes : []).map((n) => ({
    id: n.id,
    title: n.title ?? '',
    detail: n.detail ?? '',
    details: Array.isArray(n.details) ? n.details.slice() : [],
    tags: Array.isArray(n.tags) ? n.tags.slice() : [],
  }));
}

export function cloneEdges(edges) {
  return (Array.isArray(edges) ? edges : []).map((e) => {
    const edge = {
      id: e.id || makeEdgeId(e.source, e.target),
      source: e.source,
      target: e.target,
      label: e.label ?? '',
    };
    if (e.direction === 'both' || e.direction === 'none') edge.direction = e.direction;
    return edge;
  });
}

/** 复制连线弯折表（只保留有限数值的 dx/dy，两位小数） */
export function cloneEdgeBends(bends) {
  const out = {};
  if (!bends || typeof bends !== 'object') return out;
  for (const [id, b] of Object.entries(bends)) {
    if (!b || typeof b !== 'object') continue;
    const dx = Number(b.dx);
    const dy = Number(b.dy);
    if (!Number.isFinite(dx) || !Number.isFinite(dy)) continue;
    out[id] = { dx: Math.round(dx * 100) / 100, dy: Math.round(dy * 100) / 100 };
  }
  return out;
}

/** 仅保留仍存在的连线对应的弯折（去除已删除连线的僵尸弯折） */
export function pruneEdgeBends(bends, edges) {
  const src = cloneEdgeBends(bends);
  const ids = new Set((edges || []).map((e) => e.id));
  const out = {};
  for (const [id, b] of Object.entries(src)) {
    if (ids.has(id)) out[id] = b;
  }
  return out;
}

/** 仅保留仍存在的节点坐标（去除已删除节点的僵尸坐标） */
export function prunePositions(positions, nodes) {
  const out = {};
  const ids = new Set((nodes || []).map((n) => n.id));
  if (!positions || typeof positions !== 'object') return out;
  for (const [id, p] of Object.entries(positions)) {
    if (ids.has(id) && isFinitePos(p)) out[id] = { x: Math.round(p.x), y: Math.round(p.y) };
  }
  return out;
}

/**
 * 生成下一个不冲突的节点 id：
 * 优先沿用现有节点 id 的「前缀 + 数字」风格（如 a1..a8 → a9，n1..n8 → n9），
 * 空画布或没有规律 id 时从 n1 开始。
 */
export function findNextNodeId(nodes) {
  const list = Array.isArray(nodes) ? nodes : [];
  const used = new Set(list.map((n) => n.id));
  const counts = new Map();
  const maxByPrefix = new Map();
  let firstPrefix = null;
  for (const n of list) {
    const m = /^([A-Za-z_\u4e00-\u9fa5-]*)(\d+)$/.exec(String(n.id || ''));
    if (!m) continue;
    const prefix = m[1];
    if (firstPrefix === null) firstPrefix = prefix;
    counts.set(prefix, (counts.get(prefix) || 0) + 1);
    const num = Number(m[2]);
    maxByPrefix.set(prefix, Math.max(maxByPrefix.get(prefix) || 0, num));
  }
  let prefix = 'n';
  if (counts.size) {
    let best = -1;
    for (const [p, c] of counts) {
      if (c > best) {
        best = c;
        prefix = p;
      }
    }
    if (firstPrefix !== null && counts.get(firstPrefix) === best) prefix = firstPrefix;
  }
  let k = (maxByPrefix.get(prefix) || 0) + 1;
  while (used.has(`${prefix}${k}`)) k += 1;
  const candidate = sanitizeNodeId(`${prefix}${k}`);
  if (candidate && !used.has(candidate)) return candidate;
  let i = 1;
  while (used.has(`n${i}`)) i += 1;
  return `n${i}`;
}

/** 创建一张空白节点（域模型，不含坐标；无简介无细节，自动判定为紧凑通用卡 232px） */
export function createNode(id, overrides = {}) {
  return {
    id,
    title: '新节点',
    detail: '',
    details: [],
    tags: [],
    ...overrides,
  };
}

/** 比较两张节点内容是否一致（用于外部同步时高亮变化卡片） */
export function sameNodeContent(a, b) {
  if (!a || !b) return false;
  if (a.title !== b.title || (a.detail || '') !== (b.detail || '')) return false;
  const ad = a.details || [];
  const bd = b.details || [];
  if (ad.length !== bd.length) return false;
  for (let i = 0; i < ad.length; i += 1) if (ad[i] !== bd[i]) return false;
  const at = a.tags || [];
  const bt = b.tags || [];
  if (at.length !== bt.length) return false;
  for (let i = 0; i < at.length; i += 1) if (at[i] !== bt[i]) return false;
  return true;
}

/**
 * 判断候选位置是否与已有卡片重叠（含安全间距）。
 * sizes 为已有节点尺寸表；size 为候选卡片自身尺寸（缺省按 232×122）。
 * 兼容旧调用：不传尺寸时与原先的等尺寸避让结果一致。
 */
export function collides(pos, positions, excludeId = null, padX = 26, padY = 24, sizes = null, size = null) {
  const own = size && Number.isFinite(size.width) && Number.isFinite(size.height) ? size : { width: NODE_W, height: NODE_H };
  for (const [id, p] of Object.entries(positions || {})) {
    if (id === excludeId || !isFinitePos(p)) continue;
    const other = sizeOf(sizes, id);
    const hitX = pos.x < p.x + other.width + padX && pos.x + own.width + padX > p.x;
    const hitY = pos.y < p.y + other.height + padY && pos.y + own.height + padY > p.y;
    if (hitX && hitY) return true;
  }
  return false;
}

/**
 * 从候选位置出发寻找一个不重叠的位置。
 * 冲突时沿 step（默认按候选卡片高度向下）平移多格，最多尝试 40 次。
 * sizes 为已有节点尺寸表；size 为候选卡片自身尺寸。
 */
export function findFreePosition(base, positions, excludeId = null, step = null, sizes = null, size = null) {
  const own = size && Number.isFinite(size.width) && Number.isFinite(size.height) ? size : { width: NODE_W, height: NODE_H };
  const dx = step?.dx ?? 0;
  const dy = step?.dy ?? Math.round(own.height * 0.72);
  let pos = { x: Math.round(base.x), y: Math.round(base.y) };
  if (!dx && !dy) return pos;
  for (let i = 0; i < 40; i += 1) {
    if (!collides(pos, positions, excludeId, 26, 24, sizes, own)) return pos;
    pos = { x: pos.x + dx, y: pos.y + dy };
  }
  return pos;
}

/** 无连线时的网格排版（按每列最大宽 / 每行最大高留出间距） */
function gridLayout(nodes, providedSizes = null) {
  const out = {};
  const n = nodes.length;
  if (!n) return out;
  const cols = Math.ceil(Math.sqrt(n));
  const rows = Math.ceil(n / cols);
  const sizes = providedSizes || nodeSizesMap(nodes);
  const gapX = 48;
  const gapY = 44;
  const colW = new Array(cols).fill(0);
  const rowH = new Array(rows).fill(0);
  nodes.forEach((node, i) => {
    const s = sizeOf(sizes, node.id);
    const col = i % cols;
    const row = Math.floor(i / cols);
    if (s.width > colW[col]) colW[col] = s.width;
    if (s.height > rowH[row]) rowH[row] = s.height;
  });
  const colX = [];
  let accX = 0;
  for (let c = 0; c < cols; c += 1) {
    colX.push(accX);
    accX += colW[c] + gapX;
  }
  const rowY = [];
  let accY = 0;
  for (let r = 0; r < rows; r += 1) {
    rowY.push(accY);
    accY += rowH[r] + gapY;
  }
  nodes.forEach((node, i) => {
    const col = i % cols;
    const row = Math.floor(i / cols);
    out[node.id] = { x: Math.round(colX[col]), y: Math.round(rowY[row]) };
  });
  return out;
}

/**
 * 使用 dagre 计算整张图的位置（返回节点左上角坐标，适配 React Flow）。
 * direction: 'LR'（左→右）| 'TB'（上→下）
 */
function rectsOverlap(aPos, aSize, bPos, bSize, gap = 0) {
  return (
    aPos.x < bPos.x + bSize.width + gap &&
    aPos.x + aSize.width + gap > bPos.x &&
    aPos.y < bPos.y + bSize.height + gap &&
    aPos.y + aSize.height + gap > bPos.y
  );
}

/** 消除矩形之间的重叠：按排版方向顺序落位，冲突时沿另一轴推开并重新检查（接受实测尺寸，缺失回退估算） */
function resolveEstimatedOverlaps(nodes, positions, direction, providedSizes = null) {
  const sizes = providedSizes || nodeSizesMap(nodes);
  const order = nodes
    .filter((n) => isFinitePos(positions[n.id]))
    .slice()
    .sort((a, b) => {
      const pa = positions[a.id];
      const pb = positions[b.id];
      return direction === 'TB' ? pa.y - pb.y || pa.x - pb.x : pa.x - pb.x || pa.y - pb.y;
    });
  const placed = [];
  const out = {};
  const gap = 16;
  for (const n of order) {
    const own = sizeOf(sizes, n.id);
    let pos = { x: Math.round(positions[n.id].x), y: Math.round(positions[n.id].y) };
    for (let guard = 0; guard < nodes.length * 8 + 16; guard += 1) {
      const hit = placed.find((q) => rectsOverlap(pos, own, q.pos, q.size, gap));
      if (!hit) break;
      if (direction === 'TB') {
        pos = { x: Math.round(hit.pos.x + hit.size.width + gap), y: pos.y };
      } else {
        pos = { x: pos.x, y: Math.round(hit.pos.y + hit.size.height + gap) };
      }
    }
    out[n.id] = pos;
    placed.push({ pos, size: own });
  }
  return out;
}

/**
 * 一键整理：严格沿用调用方指定的当前排版方向（LR 左→右 / TB 上→下），
 * 以 Dagre 为基线，按可见曲线优化同层顺序，不切换方向。
 * @param {Array} nodes
 * @param {Array} edges
 * @param {'LR'|'TB'|{direction?: 'LR'|'TB', preferredDir?: 'LR'|'TB'}} [options]
 * @returns {{direction: 'LR'|'TB', positions: Record<string,{x:number,y:number}>}}
 */
export function computeTidyLayout(nodes, edges, options = {}) {
  const list = Array.isArray(nodes) ? nodes : [];
  const requested =
    typeof options === 'string'
      ? options
      : options && typeof options === 'object'
        ? options.direction ?? options.preferredDir
        : 'LR';
  const direction = requested === 'TB' ? 'TB' : 'LR';
  if (!list.length) return { direction, positions: {} };
  const providedSizes = options && typeof options === 'object' ? options.sizes || null : null;
  const positions = resolveEstimatedOverlaps(
    list,
    computeDagreLayout(list, edges, direction, providedSizes),
    direction,
    providedSizes,
  );
  const sizes = providedSizes || nodeSizesMap(list);
  const nodeSizes = Object.fromEntries(list.map(({ id }) => [id, sizeOf(sizes, id)]));
  const valid = (Array.isArray(edges) ? edges : []).filter(
    e => e && e.source !== e.target && Object.hasOwn(positions, e.source) && Object.hasOwn(positions, e.target),
  );
  const input = { nodes: list, edges: valid, nodeSizes, layoutDir: direction, edgeBends: options?.edgeBends };
  return { direction, positions: refineTidyLayout(input, positions) };
}

export function computeDagreLayout(nodes, edges, direction = 'LR', providedSizes = null) {
  const list = Array.isArray(nodes) ? nodes : [];
  const out = {};
  if (!list.length) return out;
  const validEdges = (Array.isArray(edges) ? edges : []).filter((e) => e && e.source && e.target && e.source !== e.target);
  const sizes = providedSizes || nodeSizesMap(list);
  if (!validEdges.length) return gridLayout(list, sizes);

  const ids = new Set(list.map((n) => n.id));
  const g = new dagre.graphlib.Graph();
  g.setDefaultEdgeLabel(() => ({}));
  const dir = direction === 'TB' ? 'TB' : 'LR';
  g.setGraph({
    rankdir: dir,
    ranksep: dir === 'TB' ? 78 : 104,
    nodesep: dir === 'TB' ? 46 : 44,
    marginx: 24,
    marginy: 24,
    align: undefined,
  });
  for (const n of list) {
    const s = sizeOf(sizes, n.id);
    g.setNode(n.id, { width: s.width, height: s.height });
  }
  const seenPairs = new Set();
  for (const e of validEdges) {
    if (!ids.has(e.source) || !ids.has(e.target)) continue;
    const key = `${e.source}->${e.target}`;
    if (seenPairs.has(key)) continue;
    seenPairs.add(key);
    g.setEdge(e.source, e.target);
  }
  try {
    dagre.layout(g);
  } catch {
    return gridLayout(list, sizes);
  }
  const fallback = gridLayout(list, sizes);
  for (const n of list) {
    const p = g.node(n.id);
    const s = sizeOf(sizes, n.id);
    if (p && Number.isFinite(p.x) && Number.isFinite(p.y)) {
      out[n.id] = { x: Math.round(p.x - s.width / 2), y: Math.round(p.y - s.height / 2) };
    } else {
      out[n.id] = fallback[n.id];
    }
  }
  return out;
}

/**
 * 为缺少坐标的节点补齐位置：优先采用 dagre 给出的理想位置，若与已有卡片重叠则向下避让。
 * 返回新坐标表与是否发生了补齐（changed）。
 */
export function fillMissingPositions(nodes, edges, positions, direction = 'LR') {
  const list = Array.isArray(nodes) ? nodes : [];
  const sizes = nodeSizesMap(list);
  const filled = prunePositions(positions, list);
  const missing = list.filter((n) => !isFinitePos(filled[n.id]));
  if (!missing.length) return { positions: filled, changed: false };
  const ideal = computeDagreLayout(list, edges, direction);
  for (const n of missing) {
    const own = sizeOf(sizes, n.id);
    const base = ideal[n.id] || { x: 0, y: 0 };
    filled[n.id] = findFreePosition(base, filled, n.id, null, sizes, own);
  }
  return { positions: filled, changed: true };
}

/**
 * 把服务器/文件的坐标与本地坐标合并：
 * - 服务器有坐标 → 用服务器的
 * - 服务器没有但本地已有（节点仍然存在）→ 保留本地位置，避免视觉跳动
 * - 其余缺失 → dagre 兜底 + 避让
 */
export function reconcilePositions(nodes, edges, serverPositions, prevPositions, direction = 'LR') {
  const list = Array.isArray(nodes) ? nodes : [];
  const prev = prevPositions && typeof prevPositions === 'object' ? prevPositions : {};
  const server = serverPositions && typeof serverPositions === 'object' ? serverPositions : {};
  const partial = {};
  for (const n of list) {
    const sp = server[n.id];
    if (isFinitePos(sp)) {
      partial[n.id] = { x: Math.round(sp.x), y: Math.round(sp.y) };
    } else if (isFinitePos(prev[n.id])) {
      partial[n.id] = { x: Math.round(prev[n.id].x), y: Math.round(prev[n.id].y) };
    }
  }
  return fillMissingPositions(list, edges, partial, direction);
}

/** 校验并规范化连线对象（同时兜底重复/自环） */
export function normalizeConnection(connection, existingEdges) {
  const source = sanitizeNodeId(connection?.source);
  const target = sanitizeNodeId(connection?.target);
  if (!source || !target) return { error: '连线缺少起点或终点' };
  if (source === target) return { error: '不能把卡片连到自己' };
  const id = makeEdgeId(source, target);
  if ((existingEdges || []).some((e) => e.id === id || (e.source === source && e.target === target))) {
    return { error: '这两张卡片之间已经存在连线' };
  }
  return { edge: { id, source, target, label: '' } };
}
