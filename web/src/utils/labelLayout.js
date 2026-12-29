/**
 * 关系标签全局落位（纯函数，便于 Node 单测）：
 * - 胶囊分组元数据：汇合组共用一颗胶囊、选中/编辑态独立显示，与旧逻辑保持一致；
 * - 自动避让：全部可见标签在同一轮确定性求解中依次落位，
 *   硬约束 = 两两不重叠（含 PILL_GAP 间距），软约束 = 尽量不压节点卡片与端口，
 *   排序键 = 离自己连线中点的距离（压到节点额外罚分），因此标签总是贴近自己的线；
 * - 坐标全在流坐标系（flow units），与画布缩放无关：缩放是统一缩放，流坐标不重叠即屏幕不重叠。
 */
import { computeEdgeCenter } from './edgeGeometry.js';
import { estimateNodeSize } from './cardTypes.js';
import { applyPortOffset } from './portFanout.js';

export const PILL_HEIGHT = 26;
export const PILL_GAP = 6;
export const EDITOR_WIDTH = 186;
export const EDITOR_HEIGHT = 34;
export const NODE_PAD = 8;
export const PORT_CLEAR_RADIUS = 18;
export const NODE_PENALTY = 140; // 压住节点卡片的罚分（流坐标像素）
export const SEARCH_RADIUS = 420;
export const FALLBACK_RADIUS = 2800;

/** 粗估胶囊宽度（像素），未实测前的兜底值；与旧版公式一致 */
export function estimatePillWidth(text, groupCount) {
  const s = String(text || '添加关系标签');
  let chars = 0;
  for (const ch of s) {
    chars += ch.charCodeAt(0) > 127 ? 1 : 0.65;
  }
  const badge = groupCount > 1 ? 42 : 0;
  return Math.ceil(chars * 12.2 + 28 + badge);
}

/**
 * 每条连线的胶囊显示元数据，与 ArchEdge 旧内联逻辑逐条对齐：
 * - 同目标 + 同关系标签的多条汇合边：仅在代表边（跨度最短）显示带路数徽标的共用胶囊；
 *   任一同组边处于选中/编辑态时，其余同组边隐藏，选中/编辑边单独显示自己的胶囊。
 */
export function buildPillMeta({ edges, positions, selection, editingEdgeId }) {
  const list = Array.isArray(edges) ? edges : [];
  const pos = positions || {};
  const isSel = (e) => Boolean(selection && selection.type === 'edge' && selection.id === e.id);
  const isEdit = (e) => editingEdgeId === e.id;
  // 一次遍历建组：同一目标 + 同一清理后标签的边归为一组，组内只做一次代表边评选。
  const rows = list.map((edge, idx) => {
    const cleanLabel = String(edge.label || '').trim();
    return { edge, idx, cleanLabel, selected: isSel(edge), editing: isEdit(edge) };
  });
  const groups = new Map();
  for (const row of rows) {
    if (!row.cleanLabel) continue;
    const { edge, cleanLabel } = row;
    let byLabel = groups.get(edge.target);
    if (!byLabel) {
      byLabel = new Map();
      groups.set(edge.target, byLabel);
    }
    let members = byLabel.get(cleanLabel);
    if (!members) {
      members = [];
      byLabel.set(cleanLabel, members);
    }
    members.push(row);
  }
  const resolvedGroups = new Map();
  for (const [target, byLabel] of groups) {
    let resolvedByLabel = null;
    for (const [cleanLabel, members] of byLabel) {
      if (members.length <= 1) continue;
      let anySiblingActive = false;
      for (const m of members) {
        if (m.selected || m.editing) {
          anySiblingActive = true;
          break;
        }
      }
      let representativeId = null;
      if (!anySiblingActive) {
        const scored = members.map((m) => {
          const e = m.edge;
          const sp = pos[e.source] || { x: 0, y: 0 };
          const tp = pos[e.target] || { x: 0, y: 0 };
          const dx = Math.abs((tp.x ?? 0) - (sp.x ?? 0));
          const dy = Math.abs((tp.y ?? 0) - (sp.y ?? 0));
          return { edge: e, span: dx + dy * 0.35, dy, idx: m.idx };
        });
        scored.sort((a, b) => a.span - b.span || a.dy - b.dy || a.idx - b.idx);
        representativeId = scored[0] && scored[0].edge.id;
      }
      if (!resolvedByLabel) {
        resolvedByLabel = new Map();
        resolvedGroups.set(target, resolvedByLabel);
      }
      resolvedByLabel.set(cleanLabel, {
        count: members.length,
        anySiblingActive,
        representativeId,
      });
    }
  }
  const meta = new Map();
  for (const row of rows) {
    const { edge, cleanLabel, selected, editing } = row;
    let groupCount = 1;
    let suppress = false;
    if (cleanLabel && !selected && !editing) {
      const group = resolvedGroups.get(edge.target)?.get(cleanLabel);
      if (group) {
        groupCount = group.count;
        suppress = group.anySiblingActive || group.representativeId !== edge.id;
      }
    }
    const showPill = Boolean((edge.label || selected) && !editing && !suppress);
    const pillKey = groupCount > 1 ? `group:${edge.target}:${cleanLabel}` : `edge:${edge.id}`;
    meta.set(edge.id, {
      cleanLabel,
      selected,
      editing,
      groupCount,
      suppress,
      showPill,
      pillKey,
      editKey: `edit:${edge.id}`,
    });
  }
  return meta;
}

/** 节点遮挡矩形 + 端口保护区（流坐标） */
export function buildNodeObstacles({ nodes, positions, nodeSizes, layoutDir }) {
  const rects = [];
  const ports = [];
  for (const n of nodes || []) {
    const p = positions && positions[n.id];
    if (!p) continue;
    const s = (nodeSizes && nodeSizes[n.id]) || estimateNodeSize(n);
    const w = s.width;
    const h = s.height;
    rects.push({ x1: p.x - NODE_PAD, y1: p.y - NODE_PAD, x2: p.x + w + NODE_PAD, y2: p.y + h + NODE_PAD });
    if (layoutDir === 'TB') {
      ports.push({ x: p.x + w / 2, y: p.y });
      ports.push({ x: p.x + w / 2, y: p.y + h });
    } else {
      ports.push({ x: p.x, y: p.y + h / 2 });
      ports.push({ x: p.x + w, y: p.y + h / 2 });
    }
  }
  return { rects, ports };
}

function pickEdgePortOffsets(portOffsets, edgeId) {
  if (!portOffsets || typeof portOffsets !== 'object') return null;
  if ('sourceOffset' in portOffsets || 'targetOffset' in portOffsets) return portOffsets;
  if (edgeId != null && portOffsets[edgeId] && typeof portOffsets[edgeId] === 'object') return portOffsets[edgeId];
  return null;
}

/**
 * 估算某条边在默认/弯折后的曲线中点（流坐标）。
 * 端点按节点矩形边缘的中部估算（与 React Flow 实测手柄坐标相差 ≤ 2px，仅用于落位参考点）。
 * portOffsets 为可选的该边端口偏移（来自 computePortFanout，也兼容按 edgeId 索引的整表）；
 * 省略或为 0 时保持旧结果逐位不变。
 */
export function estimateEdgeAnchor({ edge, nodesById, positions, nodeSizes, layoutDir, bend, portOffsets }) {
  const sNode = nodesById.get(edge.source);
  const tNode = nodesById.get(edge.target);
  const sp = positions[edge.source];
  const tp = positions[edge.target];
  if (!sNode || !tNode || !sp || !tp) return null;
  const sSize = (nodeSizes && nodeSizes[edge.source]) || estimateNodeSize(sNode);
  const tSize = (nodeSizes && nodeSizes[edge.target]) || estimateNodeSize(tNode);
  let endpoints;
  if (layoutDir === 'TB') {
    endpoints = {
      sourceX: sp.x + sSize.width / 2,
      sourceY: sp.y + sSize.height,
      sourcePosition: 'bottom',
      targetX: tp.x + tSize.width / 2,
      targetY: tp.y,
      targetPosition: 'top',
    };
  } else {
    endpoints = {
      sourceX: sp.x + sSize.width,
      sourceY: sp.y + sSize.height / 2,
      sourcePosition: 'right',
      targetX: tp.x,
      targetY: tp.y + tSize.height / 2,
      targetPosition: 'left',
    };
  }
  const resolvedOffsets = pickEdgePortOffsets(portOffsets, edge && edge.id);
  if (resolvedOffsets) {
    const sourceOffset = Number(resolvedOffsets.sourceOffset);
    const targetOffset = Number(resolvedOffsets.targetOffset);
    if (Number.isFinite(sourceOffset) && sourceOffset !== 0) {
      const source = applyPortOffset({ x: endpoints.sourceX, y: endpoints.sourceY }, sourceOffset, endpoints.sourcePosition);
      endpoints.sourceX = source.x;
      endpoints.sourceY = source.y;
    }
    if (Number.isFinite(targetOffset) && targetOffset !== 0) {
      const target = applyPortOffset({ x: endpoints.targetX, y: endpoints.targetY }, targetOffset, endpoints.targetPosition);
      endpoints.targetX = target.x;
      endpoints.targetY = target.y;
    }
  }
  const center = computeEdgeCenter({ ...endpoints, bend });
  return { x: center.centerX, y: center.centerY, ...endpoints };
}

function rectsOverlap(a, b) {
  return a.x1 < b.x2 && a.x2 > b.x1 && a.y1 < b.y2 && a.y2 > b.y1;
}

function boxAt(cx, cy, w, h) {
  return { x1: cx - w / 2, y1: cy - h / 2, x2: cx + w / 2, y2: cy + h / 2 };
}

const GRID_CELL = 128;
const GRID_COL_OFFSET = 1048576;
const GRID_COLS = 2097152;

function cellKey(cx, cy) {
  return cy * GRID_COLS + (cx + GRID_COL_OFFSET);
}

/** 轻量网格索引：插入矩形、查询与给定区域相交的候选，仅用于加速精确相交判断 */
function createBoxGrid(cellSize) {
  const cells = new Map();
  return {
    insert(box) {
      const cx1 = Math.floor(box.x1 / cellSize);
      const cx2 = Math.floor(box.x2 / cellSize);
      const cy1 = Math.floor(box.y1 / cellSize);
      const cy2 = Math.floor(box.y2 / cellSize);
      for (let cy = cy1; cy <= cy2; cy += 1) {
        for (let cx = cx1; cx <= cx2; cx += 1) {
          const key = cellKey(cx, cy);
          let bucket = cells.get(key);
          if (!bucket) {
            bucket = [];
            cells.set(key, bucket);
          }
          bucket.push(box);
        }
      }
    },
    hits(x1, y1, x2, y2, test) {
      const cx1 = Math.floor(x1 / cellSize);
      const cx2 = Math.floor(x2 / cellSize);
      const cy1 = Math.floor(y1 / cellSize);
      const cy2 = Math.floor(y2 / cellSize);
      for (let cy = cy1; cy <= cy2; cy += 1) {
        for (let cx = cx1; cx <= cx2; cx += 1) {
          const bucket = cells.get(cellKey(cx, cy));
          if (!bucket) continue;
          for (const box of bucket) {
            if (test(box)) return true;
          }
        }
      }
      return false;
    },
  };
}

function hitsPlaced(box, placedGrid, gap) {
  return placedGrid.hits(
    box.x1 - gap,
    box.y1 - gap,
    box.x2 + gap,
    box.y2 + gap,
    (p) => box.x1 < p.x2 + gap && box.x2 > p.x1 - gap && box.y1 < p.y2 + gap && box.y2 > p.y1 - gap,
  );
}

function hitsSoft(box, softGrid) {
  return softGrid.hits(box.x1, box.y1, box.x2, box.y2, (r) => rectsOverlap(box, r));
}

/** 生成围绕原点的候选偏移（按距离升序、确定性去重） */
function buildCandidates(maxRadius, step, dirs) {
  const seen = new Set();
  const out = [];
  const push = (dx, dy) => {
    const k = `${dx},${dy}`;
    if (seen.has(k)) return;
    seen.add(k);
    const r2 = dx * dx + dy * dy;
    out.push({ dx, dy, r2, dist: Math.sqrt(r2) });
  };
  push(0, 0);
  for (let r = step; r <= maxRadius; r += step) {
    for (let k = 0; k < dirs; k += 1) {
      const ang = (Math.PI * 2 * k) / dirs;
      push(Math.round(r * Math.cos(ang)), Math.round(r * Math.sin(ang)));
    }
  }
  out.sort((a, b) => a.r2 - b.r2 || a.dy - b.dy || a.dx - b.dx);
  return out;
}

const NEAR_CANDIDATES = buildCandidates(SEARCH_RADIUS, 10, 24);
const WIDE_CANDIDATES = buildCandidates(FALLBACK_RADIUS, 16, 16);

/**
 * 全局确定性避让落位。
 * @param {object} params
 * @param {Array<{key:string,width:number,height:number,anchorX:number,anchorY:number}>} params.items 依边顺序排列
 * @param {{rects:Array, ports:Array}} params.obstacles 节点矩形与端口
 * @returns {Map<string,{x:number,y:number,shifted:boolean,leaderDist:number}>}
 */
export function computeLabelPlacements({ items, obstacles, gap = PILL_GAP, protectCards = false }) {
  const softGrid = createBoxGrid(GRID_CELL);
  for (const r of (obstacles && obstacles.rects) || []) softGrid.insert(r);
  for (const p of (obstacles && obstacles.ports) || []) {
    softGrid.insert({
      x1: p.x - PORT_CLEAR_RADIUS,
      y1: p.y - PORT_CLEAR_RADIUS,
      x2: p.x + PORT_CLEAR_RADIUS,
      y2: p.y + PORT_CLEAR_RADIUS,
    });
  }
  const placedGrid = createBoxGrid(GRID_CELL);
  const result = new Map();

  for (const item of items || []) {
    const { key, width, height, anchorX, anchorY } = item;
    let chosen = null;
    // 主搜索：距离 + 压节点罚分最小，且绝不与已放标签重叠
    let best = null;
    for (const c of NEAR_CANDIDATES) {
      // 候选按距离升序：剩余候选的分数不可能低于当前最优时提前收束
      if (best && c.dist >= best.score - 1e-9) break;
      const cx = anchorX + c.dx;
      const cy = anchorY + c.dy;
      const box = boxAt(cx, cy, width, height);
      if (hitsPlaced(box, placedGrid, gap)) continue;
      const soft = hitsSoft(box, softGrid);
      // 分栏时，锚点可能落在大卡中央。沿用原搜索次序，但不再让距离罚分压过正文避让。
      if (protectCards && soft) continue;
      const score = c.dist + (soft ? NODE_PENALTY : 0);
      if (!best || score < best.score - 1e-9) {
        best = { score, x: cx, y: cy, box };
      }
    }
    if (best) {
      chosen = best;
    } else {
      // 极端兜底：扩大搜索半径，只保证标签两两不重叠
      for (const c of WIDE_CANDIDATES) {
        const cx = anchorX + c.dx;
        const cy = anchorY + c.dy;
        const box = boxAt(cx, cy, width, height);
        if (hitsPlaced(box, placedGrid, gap) || (protectCards && hitsSoft(box, softGrid))) continue;
        chosen = { x: cx, y: cy, box };
        break;
      }
    }
    if (!chosen) chosen = { x: anchorX, y: anchorY + FALLBACK_RADIUS + 200, box: boxAt(anchorX, anchorY + FALLBACK_RADIUS + 200, width, height) };
    placedGrid.insert(chosen.box);
    const dist = Math.hypot(chosen.x - anchorX, chosen.y - anchorY);
    result.set(key, {
      x: Math.round(chosen.x * 100) / 100,
      y: Math.round(chosen.y * 100) / 100,
      shifted: dist > 2,
      leaderDist: dist,
    });
  }
  return result;
}

/**
 * 画布一侧的整合计算：给定边、节点、坐标、实测尺寸 → 可见胶囊清单 + 落位结果。
 * @returns {{ meta: Map, placements: Map, items: Array }}
 */
export function computeBoardLabelLayout({
  edges,
  nodes,
  positions,
  nodeSizes,
  layoutDir,
  edgeBends,
  selection,
  editingEdgeId,
  pillSizes,
  portFanout,
  portOffsets,
  protectCards = false,
}) {
  const fanoutMap = portFanout || portOffsets || null;
  const meta = buildPillMeta({ edges, positions, selection, editingEdgeId });
  const nodesById = new Map((nodes || []).map((n) => [n.id, n]));
  const obstacles = buildNodeObstacles({ nodes, positions, nodeSizes, layoutDir });
  const items = [];
  const seenKeys = new Set();
  for (const edge of edges || []) {
    const m = meta.get(edge.id);
    if (!m) continue;
    if (!m.showPill && !m.editing) continue;
    const anchor = estimateEdgeAnchor({
      edge,
      nodesById,
      positions,
      nodeSizes,
      layoutDir,
      bend: edgeBends ? edgeBends[edge.id] : null,
      portOffsets: fanoutMap && fanoutMap[edge.id] ? fanoutMap[edge.id] : null,
    });
    if (!anchor) continue;
    if (m.editing) {
      const key = m.editKey;
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      items.push({
        key,
        width: EDITOR_WIDTH,
        height: EDITOR_HEIGHT,
        anchorX: anchor.x,
        anchorY: anchor.y,
        edgeId: edge.id,
      });
      continue;
    }
    const key = m.pillKey;
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    const measured = pillSizes && pillSizes[key];
    items.push({
      key,
      width: (measured && measured.w) || estimatePillWidth(edge.label, m.groupCount),
      height: (measured && measured.h) || PILL_HEIGHT,
      anchorX: anchor.x,
      anchorY: anchor.y,
      edgeId: edge.id,
    });
  }
  const placements = computeLabelPlacements({ items, obstacles, protectCards });
  return { meta, placements, items };
}
